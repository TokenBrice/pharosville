import type { EngineContext } from "../engine/types";
import { assetUrl } from "../engine/assets";
import { abortable, transport } from "../engine/transport";
import { isAbort } from "../engine/failure";
import { buildSdfMipChain, decodeSdfBytes, type SdfMipLevel } from "./sdf-codec";

/** The baked sea SDF image, rows from minZ: RGBA bytes, and its R (coast distance) channel alone. */
export interface SdfImage {
  readonly data: Uint8Array;
  readonly coast: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** Full deterministic mip chain, level 0 = `data` (present for every real decode; optional for fixtures). */
  readonly mipmaps?: readonly SdfMipLevel[];
}

/** Level-0 coast channel as soon as NSD1 exists, before the worker builds the GPU mip chain. */
export interface SdfCoast {
  readonly coast: Uint8Array;
  readonly width: number;
  readonly height: number;
}

interface SdfDecodeReply {
  id: number;
  phase?: "coast" | "mips";
  error?: string;
  data?: Uint8Array;
  coast?: Uint8Array;
  width?: number;
  height?: number;
  mips?: SdfMipLevel[];
}

interface DecodeJob {
  readonly image: Promise<SdfImage | null>;
  readonly coast: Promise<SdfCoast | null>;
}

/** Side table for the early coast promise shared with the cached full image promise. */
const COAST_JOBS = new WeakMap<Promise<SdfImage | null>, Promise<SdfCoast | null>>();

function coastOf(image: SdfImage): SdfCoast {
  return { coast: image.coast, width: image.width, height: image.height };
}

function decodeSdfSync(buffer: ArrayBuffer): SdfImage {
  const decoded = decodeSdfBytes(buffer);
  return { ...decoded, mipmaps: buildSdfMipChain(decoded.data, decoded.width, decoded.height) };
}

/**
 * NSD1 decode + mip chain in the shared decode worker; one-shot so no idle worker outlives boot.
 * If the worker fails after the encoded buffer was transferred, recover by decoding synchronously
 * from a fresh fetch (or the still-live buffer) instead of silently returning null.
 */
function decodeSdfInWorker(
  buffer: ArrayBuffer,
  signal: AbortSignal,
  fallback: () => Promise<SdfImage | null>,
  onCoast: (coast: SdfCoast) => void,
): Promise<SdfImage | null> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./sdf-decode.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return Promise.resolve().then(() => decodeSdfSync(buffer));
  }
  return new Promise<SdfImage | null>((resolve, reject) => {
    const id = 1;
    let settled = false;
    let recovering = false;
    let coast: SdfCoast | null = null;
    const finish = (error: Error | null, image: SdfImage | null) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
      if (error) reject(error); else resolve(image);
    };
    const abortError = () => (signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
    const recover = () => {
      if (settled || recovering) return;
      recovering = true;
      if (signal.aborted) { finish(abortError(), null); return; }
      void fallback().then((image) => {
        if (settled) return;
        // keep the array the sim already reads, but only while it is this image's own field (a refetch may differ)
        const same = image && coast && coast.width === image.width && coast.height === image.height
          && coast.coast.every((v, i) => v === image.coast[i]);
        finish(null, same ? { ...image, coast: coast!.coast } : image);
      }, (error: unknown) => {
        if (settled) return;
        finish(signal.aborted ? abortError() : error instanceof Error ? error : new Error(String(error)), null);
      });
    };
    const onAbort = () => finish(abortError(), null);
    worker.onmessage = (event: MessageEvent<SdfDecodeReply>) => {
      if (settled) return;
      const reply = event.data;
      if (!reply || reply.id !== id) return;
      if (reply.error) { recover(); return; }
      if (reply.phase === "coast") {
        if (!reply.coast || reply.width == null || reply.height == null) { recover(); return; }
        coast = { coast: reply.coast, width: reply.width, height: reply.height };
        onCoast(coast);
        return;
      }
      if (reply.phase === "mips") {
        const { data, mips, width, height } = reply;
        if (!coast || !data || !mips || width == null || height == null) { recover(); return; }
        finish(null, { data, coast: coast.coast, width, height, mipmaps: [{ data, width, height }, ...mips] });
        return;
      }
      recover();
    };
    worker.onerror = (event) => { event.preventDefault(); recover(); };
    worker.onmessageerror = () => recover();
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener("abort", onAbort, { once: true });
    try { worker.postMessage({ id, buffer }, [buffer]); }
    catch { recover(); }
  });
}

function decodeNsd1(
  buffer: ArrayBuffer,
  signal: AbortSignal,
  refetch: () => Promise<ArrayBuffer | null>,
  onCoast: (coast: SdfCoast) => void,
): Promise<SdfImage | null> {
  if (typeof Worker === "undefined") {
    return Promise.resolve().then(() => {
      const image = decodeSdfSync(buffer);
      onCoast(coastOf(image));
      return image;
    });
  }
  return decodeSdfInWorker(buffer, signal, async () => {
    const bytes = buffer.byteLength > 0 ? buffer : await refetch();
    return bytes ? decodeSdfSync(bytes) : null;
  }, onCoast);
}

function startDecode(ctx: EngineContext, url: string): DecodeJob {
  let settled = false;
  let resolveCoast!: (value: SdfCoast | null) => void;
  let rejectCoast!: (error: unknown) => void;
  const coast = new Promise<SdfCoast | null>((resolve, reject) => { resolveCoast = resolve; rejectCoast = reject; });
  const settle = (error: unknown, value: SdfCoast | null) => {
    if (settled) return;
    settled = true;
    if (error !== undefined) rejectCoast(error); else resolveCoast(value);
  };
  const image = decode(url, ctx.signal, (value) => settle(undefined, value)).then((result) => {
    settle(undefined, result ? coastOf(result) : null);
    return result;
  }, (error: unknown) => {
    settle(error, null);
    throw error;
  });
  // Callers may consume only the coast (sim) or only the full image (ocean); aborts reject both.
  void image.catch(() => {});
  void coast.catch(() => {});
  ctx.assets.sdfImages.set(url, image);
  COAST_JOBS.set(image, coast);
  return { image, coast };
}

/**
 * The exact baked sea field decoded ONCE per engine: the sim reads coast, the ocean uploads RGBA.
 * Production NSD1 reconstructs into the final arrays (12 MiB encoded + 20 MiB output maximum).
 * Development retains the authored lossless WebP. Callers only read the shared result.
 */
export function loadSdfImage(ctx: EngineContext, url: string): Promise<SdfImage | null> {
  return ctx.assets.sdfImages.get(url) ?? startDecode(ctx, url).image;
}

/** Coast channel alone, resolving as soon as level-0 NSD1 decode exists (before GPU mips). */
export function loadSdfCoast(ctx: EngineContext, url: string): Promise<SdfCoast | null> {
  const cached = ctx.assets.sdfImages.get(url);
  if (!cached) return startDecode(ctx, url).coast;
  const coast = COAST_JOBS.get(cached);
  if (coast) return coast;
  return cached.then((image) => (image ? coastOf(image) : null));
}

async function decode(url: string, lifetime: AbortSignal | undefined, onCoast: (coast: SdfCoast) => void): Promise<SdfImage | null> {
  try {
    return await transport(lifetime, async (signal) => {
      url = assetUrl(url);
      const res = await fetch(url, { signal });
      if (!res.ok) return null;
      if (url.endsWith(".bin.br")) {
        const refetch = async (): Promise<ArrayBuffer | null> => {
          const next = await fetch(url, { signal });
          return next.ok ? next.arrayBuffer() : null;
        };
        const image = await decodeNsd1(await res.arrayBuffer(), signal, refetch, onCoast);
        if (image) onCoast(coastOf(image));
        return image;
      }
      if (!(res.headers.get("content-type") ?? "").includes("image")) return null;
      const blob = await res.blob();
      signal.throwIfAborted();
      const bmp = await abortable(createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" }), signal, (image) => image.close());
      try {
        signal.throwIfAborted();
        const w = bmp.width, h = bmp.height;
        const c2 = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
        if (!c2) return null;
        c2.drawImage(bmp, 0, 0);
        const px = c2.getImageData(0, 0, w, h).data;
        // the image's top row is z = maxZ (three's flipY convention); runtime rows run from minZ
        const row = w * 4, data = new Uint8Array(w * h * 4), coast = new Uint8Array(w * h);
        for (let j = 0; j < h; j++) data.set(px.subarray((h - 1 - j) * row, (h - j) * row), j * row);
        for (let i = 0; i < coast.length; i++) coast[i] = data[i * 4];
        onCoast({ coast, width: w, height: h });
        // Yield so coast consumers can proceed before the synchronous development mip build.
        await Promise.resolve();
        signal.throwIfAborted();
        return { data, coast, width: w, height: h, mipmaps: buildSdfMipChain(data, w, h) };
      } finally { bmp.close(); }
    });
  } catch (error) {
    if (isAbort(error) || lifetime?.aborted) throw error;
    return null;
  }
}
