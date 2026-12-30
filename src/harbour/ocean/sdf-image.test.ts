import { afterEach, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import { deferred } from "../engine/deferred";
import { AssetStore } from "../engine/assets";
import { loadSdfCoast, loadSdfImage } from "./sdf-image";
import { buildSdfMipChain, decodeSdfBytes } from "./sdf-codec";

function encode(data: Uint8Array, width: number, height: number): ArrayBuffer {
  const buffer = new ArrayBuffer(12 + width * height * 3), header = new DataView(buffer);
  header.setUint32(0, 0x3144534e, true); header.setUint32(4, width, true); header.setUint32(8, height, true);
  const bytes = new Uint8Array(buffer, 12), count = width * height;
  for (let c = 0; c < 3; c++) for (let y = 0; y < height; y++) {
    let previous = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x, value = data[i * 4 + c];
      bytes[c * count + i] = (value - previous) & 255; previous = value;
    }
  }
  return buffer;
}

interface FakeWorker {
  url: URL;
  options: WorkerOptions;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null;
  onmessageerror: (() => void) | null;
  terminate: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
}

function fakeWorker(onPost?: (worker: FakeWorker, message: { id: number; buffer: ArrayBuffer }, transfer: Transferable[]) => void) {
  const instances: FakeWorker[] = [];
  class WorkerDouble implements FakeWorker {
    onmessage: FakeWorker["onmessage"] = null;
    onerror: FakeWorker["onerror"] = null;
    onmessageerror: FakeWorker["onmessageerror"] = null;
    terminate = vi.fn();
    postMessage = vi.fn((message: { id: number; buffer: ArrayBuffer }, transfer: Transferable[]) => {
      onPost?.(this, message, transfer);
    });
    constructor(readonly url: URL, readonly options: WorkerOptions) { instances.push(this); }
  }
  vi.stubGlobal("Worker", WorkerDouble);
  return instances;
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("caches each URL and null result with its asset owner, then clears the cache on disposal", async () => {
  const fetcher = vi.fn(async () => ({ ok: false }));
  vi.stubGlobal("fetch", fetcher);
  const assets = new AssetStore(), other = new AssetStore();
  const ctx = { assets } as EngineContext, next = { assets: other } as EngineContext;
  const pending = loadSdfImage(ctx, "/sdf.webp");
  expect(loadSdfImage(ctx, "/sdf.webp")).toBe(pending);
  expect(loadSdfImage({ ...ctx, services: new Map() }, "/sdf.webp")).toBe(pending);
  expect(loadSdfImage(ctx, "/other.webp")).not.toBe(pending);
  const fresh = loadSdfImage(next, "/sdf.webp");
  expect(fresh).not.toBe(pending);
  await expect(pending).resolves.toBeNull(); await fresh;
  expect(loadSdfImage(ctx, "/sdf.webp")).toBe(pending);
  expect(fetcher).toHaveBeenCalledTimes(3);
  assets.dispose(); other.dispose();
  expect(assets.sdfImages.size).toBe(0); expect(other.sdfImages.size).toBe(0);
});

it("shares the same decoded pixels between consumers", async () => {
  const assets = new AssetStore(), ctx = { assets } as EngineContext;
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, headers: new Headers({ "content-type": "image/webp" }), blob: async () => new Blob() })));
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1, height: 1, close })));
  vi.stubGlobal("OffscreenCanvas", class {
    getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray([1, 2, 3, 4]) }) }; }
  });
  const image = await loadSdfImage(ctx, "/sdf.webp");
  const expected = { data: new Uint8Array([1, 2, 3, 4]), coast: new Uint8Array([1]), width: 1, height: 1 };
  expect(image).toEqual({ ...expected, mipmaps: [{ data: expected.data, width: 1, height: 1 }] });
  expect(await loadSdfImage(ctx, "/sdf.webp")).toBe(image);
  expect(createImageBitmap).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  assets.dispose();
});

it("settles an aborted SDF decode, releases a late bitmap and never publishes its pixels", async () => {
  vi.useFakeTimers();
  const decoded = deferred<ImageBitmap>(), controller = new AbortController();
  const ctx = { assets: new AssetStore(controller.signal), signal: controller.signal } as unknown as EngineContext;
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, headers: new Headers({ "content-type": "image/webp" }), blob: async () => new Blob() })));
  vi.stubGlobal("createImageBitmap", vi.fn(() => decoded.promise));
  const canvas = vi.fn(); vi.stubGlobal("OffscreenCanvas", canvas);
  const pending = loadSdfImage(ctx, "/sdf.webp");
  expect(loadSdfImage(ctx, "/sdf.webp")).toBe(pending);
  const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(0);
  expect(createImageBitmap).toHaveBeenCalledOnce();
  controller.abort(); await cancelled;
  const close = vi.fn(); decoded.resolve({ close } as unknown as ImageBitmap);
  await vi.advanceTimersByTimeAsync(0);
  expect(close).toHaveBeenCalledOnce(); expect(canvas).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("decodes NSD1 and its exact mip chain synchronously when Worker is unavailable", async () => {
  const rgba = new Uint8Array([255, 0, 10, 255, 1, 200, 30, 255, 2, 40, 250, 255, 3, 5, 6, 255]);
  const encoded = encode(rgba, 2, 2);
  const assets = new AssetStore(), ctx = { assets } as EngineContext;
  vi.stubGlobal("Worker", undefined);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => encoded })));
  const image = await loadSdfImage(ctx, "/harbour/sea-sdf.bin.br");
  const decoded = decodeSdfBytes(encoded);
  expect(image).toEqual({ ...decoded, mipmaps: buildSdfMipChain(decoded.data, 2, 2) });
  expect(image!.mipmaps![0]!.data).toBe(image!.data);
  expect(image!.mipmaps!.map((m) => m.width)).toEqual([2, 1]);
  assets.dispose();
});

it("runs NSD1 decode + mip chain in the worker, transfers the encoded buffer once and terminates the worker", async () => {
  const rgba = new Uint8Array([255, 0, 10, 255, 1, 200, 30, 255, 2, 40, 250, 255, 3, 5, 6, 255]);
  const inst = fakeWorker((w, message, transfer) => {
    const decoded = decodeSdfBytes(message.buffer), mips = buildSdfMipChain(decoded.data, decoded.width, decoded.height).slice(1);
    expect(transfer).toEqual([message.buffer]);
    structuredClone({ id: message.id, buffer: message.buffer }, { transfer }); // model the real transfer detaching the buffer
    void Promise.resolve().then(() => w.onmessage?.({ data: { id: message.id, phase: "coast", coast: decoded.coast, width: decoded.width, height: decoded.height } }));
    void Promise.resolve().then(() => w.onmessage?.({ data: { id: message.id, phase: "mips", data: decoded.data, width: decoded.width, height: decoded.height, mips } }));
  });
  const assets = new AssetStore(), ctx = { assets } as EngineContext;
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => encode(rgba, 2, 2) })));
  const image = await loadSdfImage(ctx, "/harbour/sea-sdf.bin.br");
  expect(inst).toHaveLength(1);
  expect(inst[0]!.url.pathname).toContain("sdf-decode.worker.ts");
  expect(inst[0]!.options).toEqual({ type: "module" });
  expect(inst[0]!.postMessage).toHaveBeenCalledOnce();
  expect(inst[0]!.terminate).toHaveBeenCalledOnce();
  const decoded = decodeSdfBytes(encode(rgba, 2, 2));
  expect(image!.data).toEqual(decoded.data);
  expect(image!.coast).toEqual(decoded.coast);
  expect(image!.mipmaps).toEqual(buildSdfMipChain(decoded.data, 2, 2));
  expect(image!.mipmaps![0]!.data).toBe(image!.data);
  expect(await loadSdfImage(ctx, "/harbour/sea-sdf.bin.br")).toBe(image);
  expect(inst).toHaveLength(1);
  assets.dispose();
});

it("resolves coast on the level-0 worker reply while the mip chain is still building, sharing one decode job", async () => {
  const rgba = new Uint8Array([255, 0, 10, 255, 1, 200, 30, 255, 2, 40, 250, 255, 3, 5, 6, 255]);
  const gate = deferred<void>();
  const inst = fakeWorker((w, message, transfer) => {
    const decoded = decodeSdfBytes(message.buffer);
    structuredClone({ buffer: message.buffer }, { transfer });
    void Promise.resolve().then(() => w.onmessage?.({ data: { id: message.id, phase: "coast", coast: decoded.coast, width: decoded.width, height: decoded.height } }));
    void gate.promise.then(() => {
      const mips = buildSdfMipChain(decoded.data, decoded.width, decoded.height).slice(1);
      w.onmessage?.({ data: { id: message.id, phase: "mips", data: decoded.data, width: decoded.width, height: decoded.height, mips } });
    });
  });
  const fetcher = vi.fn(async () => ({ ok: true, arrayBuffer: async () => encode(rgba, 2, 2) }));
  vi.stubGlobal("fetch", fetcher);
  const assets = new AssetStore(), ctx = { assets } as EngineContext;
  const coastPromise = loadSdfCoast(ctx, "/harbour/sea-sdf.bin.br");
  const imagePromise = loadSdfImage(ctx, "/harbour/sea-sdf.bin.br");
  const expected = decodeSdfBytes(encode(rgba, 2, 2));
  await expect(coastPromise).resolves.toEqual({ coast: expected.coast, width: 2, height: 2 });
  expect(inst[0]!.terminate).not.toHaveBeenCalled();
  let imageSettled = false;
  void imagePromise.then(() => { imageSettled = true; });
  await Promise.resolve(); await Promise.resolve();
  expect(imageSettled).toBe(false);
  gate.resolve();
  const image = await imagePromise;
  expect(image!.mipmaps).toEqual(buildSdfMipChain(expected.data, 2, 2));
  expect(image!.mipmaps![0]!.data).toBe(image!.data);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(inst).toHaveLength(1);
  expect(inst[0]!.terminate).toHaveBeenCalledOnce();
  assets.dispose();
});

it("falls back to synchronous decode from a fresh fetch when the worker fails after the buffer transfer", async () => {
  const rgba = new Uint8Array([255, 0, 10, 255, 1, 200, 30, 255, 2, 40, 250, 255, 3, 5, 6, 255]);
  const fetcher = vi.fn(async () => ({ ok: true, arrayBuffer: async () => encode(rgba, 2, 2) }));
  vi.stubGlobal("fetch", fetcher);
  const inst = fakeWorker((w, message, transfer) => {
    structuredClone({ id: message.id, buffer: message.buffer }, { transfer });
    void Promise.resolve().then(() => w.onerror?.({ message: "worker crashed", preventDefault() {} }));
  });
  const assets = new AssetStore(), ctx = { assets } as EngineContext;
  const image = await loadSdfImage(ctx, "/harbour/sea-sdf.bin.br");
  const decoded = decodeSdfBytes(encode(rgba, 2, 2));
  expect(image).toEqual({ ...decoded, mipmaps: buildSdfMipChain(decoded.data, 2, 2) });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(inst[0]!.terminate).toHaveBeenCalledOnce();
  assets.dispose();
});

it("falls back to synchronous decode when worker construction throws and cancels an in-flight worker decode", async () => {
  const rgba = new Uint8Array([255, 0, 10, 255, 1, 200, 30, 255, 2, 40, 250, 255, 3, 5, 6, 255]);
  const encoded = encode(rgba, 2, 2);
  const fetchOk = vi.fn(async () => ({ ok: true, arrayBuffer: async () => encoded }));
  vi.stubGlobal("fetch", fetchOk);
  vi.stubGlobal("Worker", class { constructor() { throw new Error("no worker"); } });
  const assets = new AssetStore(), ctx = { assets } as EngineContext;
  const image = await loadSdfImage(ctx, "/harbour/sea-sdf.bin.br");
  expect(image!.data).toEqual(decodeSdfBytes(encoded).data);
  assets.dispose();

  const pending = fakeWorker();
  const controller = new AbortController();
  const abortedCtx = { assets: new AssetStore(controller.signal), signal: controller.signal } as unknown as EngineContext;
  const job = loadSdfImage(abortedCtx, "/harbour/sea-sdf.bin.br");
  const cancelled = expect(job).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  controller.abort();
  await cancelled;
  expect(pending[0]!.terminate).toHaveBeenCalledOnce();
  pending[0]!.onmessage?.({ data: { id: 1, error: "late" } });
  abortedCtx.assets.dispose();
});

it("turns a worker decode error into the missing-SDF null fallback", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) })));
  fakeWorker((w, message) => { void Promise.resolve().then(() => w.onmessage?.({ data: { id: message.id, error: "Truncated sea data" } })); });
  const assets = new AssetStore(), ctx = { assets } as EngineContext;
  await expect(loadSdfImage(ctx, "/harbour/sea-sdf.bin.br")).resolves.toBeNull();
  assets.dispose();
});

it.each([["size", 1, 1], ["bytes", 2, 2]])("drops the early coast when the refetched map differs in %s", async (_, w, h) => {
  const rgba = new Uint8Array([255, 0, 10, 255, 1, 200, 30, 255, 2, 40, 250, 255, 3, 5, 6, 255]);
  const other = new Uint8Array([9, 8, 7, 255, 6, 5, 4, 255, 3, 2, 1, 255, 0, 1, 2, 255]).slice(0, w * h * 4);
  const bodies = [encode(rgba, 2, 2), encode(other, w, h)];
  vi.stubGlobal("fetch", vi.fn(async () => { const body = bodies.shift()!; return { ok: true, arrayBuffer: async () => body }; }));
  fakeWorker((worker, message, transfer) => {
    const decoded = decodeSdfBytes(message.buffer);
    structuredClone({ buffer: message.buffer }, { transfer });
    void Promise.resolve().then(() => {
      worker.onmessage?.({ data: { id: message.id, phase: "coast", coast: decoded.coast, width: 2, height: 2 } });
      worker.onerror?.({ message: "worker crashed", preventDefault() {} });
    });
  });
  const assets = new AssetStore(), ctx = { assets } as EngineContext;
  const image = await loadSdfImage(ctx, "/harbour/sea-sdf.bin.br"), decoded = decodeSdfBytes(encode(other, w, h));
  expect(image).toEqual({ ...decoded, mipmaps: buildSdfMipChain(decoded.data, w, h) });
  assets.dispose();
});
