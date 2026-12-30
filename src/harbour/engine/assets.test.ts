import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssetStore } from "./assets";
import { deferred } from "./deferred";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("owned asset transport", () => {
  it("deduplicates JSON and bounds a stalled body by the transport deadline", async () => {
    const body = deferred();
    const fetcher = vi.fn(async () => ({ ok: true, json: () => body.promise }));
    vi.stubGlobal("fetch", fetcher);
    const assets = new AssetStore();
    const pending = assets.json("/layout.json");
    expect(assets.json("/layout.json")).toBe(pending);
    const failed = expect(pending).rejects.toMatchObject({ code: "loading" });
    await vi.advanceTimersByTimeAsync(30000); await failed;
    expect(fetcher.mock.calls).toHaveLength(1);
    assets.dispose(); expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels stalled gzip bodies without starting a plain fallback, then admits a fresh owner", async () => {
    const fetcher = vi.fn(async () => ({ ok: true, headers: new Headers(), arrayBuffer: () => new Promise<ArrayBuffer>(() => {}) }));
    vi.stubGlobal("fetch", fetcher);
    const lifetime = new AbortController(), old = new AssetStore(lifetime.signal);
    const pending = old.gltf("/harbour/archipelago-west.glb");
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    lifetime.abort(); await cancelled;
    await old.prefetch("/harbour/later.glb");
    expect(fetcher.mock.calls).toHaveLength(1);
    old.dispose();
    const next = new AssetStore();
    const fresh = next.json("/layout.json");
    const rejected = expect(fresh).rejects.toMatchObject({ name: "AbortError" });
    next.dispose(); await rejected;
    expect(fetcher.mock.calls).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("settles cancelled parsing and releases late GLTF geometry, materials and textures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ArrayBuffer(4))));
    const decoded = deferred<GLTF>();
    const parse = vi.spyOn(GLTFLoader.prototype, "parseAsync").mockReturnValue(decoded.promise);
    const assets = new AssetStore();
    const pending = assets.gltf("/model.glb");
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    expect(parse).toHaveBeenCalledOnce();
    assets.dispose(); await cancelled;
    const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial({ map: new THREE.Texture() });
    const release = [geometry, material, material.map!].map((resource) => vi.spyOn(resource, "dispose"));
    const scene = new THREE.Group(); scene.add(new THREE.Mesh(geometry, material));
    decoded.resolve({ scene, scenes: [scene] } as GLTF);
    await vi.advanceTimersByTimeAsync(0);
    for (const dispose of release) expect(dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("settles texture cancellation and disposes a late native decode", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["image"]) })));
    const decoded = deferred<THREE.Texture<HTMLImageElement>>();
    const load = vi.spyOn(THREE.TextureLoader.prototype, "loadAsync").mockReturnValue(decoded.promise);
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const assets = new AssetStore(), pending = assets.texture("/texture.webp");
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledOnce();
    assets.dispose(); await cancelled;
    const texture = new THREE.Texture<HTMLImageElement>(), dispose = vi.spyOn(texture, "dispose");
    decoded.resolve(texture); await vi.advanceTimersByTimeAsync(0);
    expect(dispose).toHaveBeenCalledOnce(); expect(revoke).toHaveBeenCalledOnce();
  });

  it("releases consumed GLTF resources once and evicts the cache entry so a later parse succeeds", async () => {
    const fetcher = vi.fn(async () => new Response(new ArrayBuffer(4)));
    vi.stubGlobal("fetch", fetcher);
    const make = () => {
      const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial({ map: new THREE.Texture() });
      const scene = new THREE.Group(); scene.add(new THREE.Mesh(geometry, material));
      return {
        gltf: { scene, scenes: [scene] } as GLTF,
        dispose: [geometry, material, material.map!].map((resource) => vi.spyOn(resource, "dispose")),
      };
    };
    const first = make(), second = make();
    const parse = vi.spyOn(GLTFLoader.prototype, "parseAsync").mockResolvedValueOnce(first.gltf).mockResolvedValueOnce(second.gltf);
    const assets = new AssetStore();
    expect((await assets.gltf("/model.glb")).scene).toBe(first.gltf.scene);
    await assets.releaseGltf("/model.glb");
    for (const dispose of first.dispose) expect(dispose).toHaveBeenCalledOnce();
    expect((await assets.gltf("/model.glb")).scene).toBe(second.gltf.scene);
    expect(parse).toHaveBeenCalledTimes(2); expect(fetcher).toHaveBeenCalledTimes(2);
    await assets.releaseGltf("/missing.glb");
    assets.dispose();
    for (const dispose of first.dispose) expect(dispose).toHaveBeenCalledOnce();
    for (const dispose of second.dispose) expect(dispose).toHaveBeenCalledOnce();
  });

  it("evicts a rejected gltf promise so a later owner can retry the same URL", async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response(new ArrayBuffer(4)));
    vi.stubGlobal("fetch", fetcher);
    const scene = new THREE.Group();
    const parse = vi.spyOn(GLTFLoader.prototype, "parseAsync").mockResolvedValue({ scene, scenes: [scene] } as GLTF);
    const assets = new AssetStore();
    await expect(assets.gltf("/model.glb")).rejects.toMatchObject({ code: "loading" });
    expect((await assets.gltf("/model.glb")).scene).toBe(scene);
    expect(parse).toHaveBeenCalledOnce(); expect(fetcher).toHaveBeenCalledTimes(2);
    assets.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reference-counts shared GLTF releases so one caller never disposes another's resources", async () => {
    const fetcher = vi.fn(async () => new Response(new ArrayBuffer(4)));
    vi.stubGlobal("fetch", fetcher);
    const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial({ map: new THREE.Texture() });
    const scene = new THREE.Group(); scene.add(new THREE.Mesh(geometry, material));
    const gltf = { scene, scenes: [scene] } as GLTF;
    const dispose = [geometry, material, material.map!].map((resource) => vi.spyOn(resource, "dispose"));
    const parse = vi.spyOn(GLTFLoader.prototype, "parseAsync").mockResolvedValue(gltf);
    const assets = new AssetStore();
    const [a, b] = await Promise.all([assets.gltf("/shared.glb"), assets.gltf("/shared.glb")]);
    expect(a).toBe(b); expect(parse).toHaveBeenCalledOnce(); expect(fetcher).toHaveBeenCalledOnce();
    await assets.releaseGltf("/shared.glb");
    for (const fn of dispose) expect(fn).not.toHaveBeenCalled();
    expect(await assets.gltf("/shared.glb")).toBe(a);
    expect(parse).toHaveBeenCalledOnce();
    await assets.releaseGltf("/shared.glb");
    await assets.releaseGltf("/shared.glb");
    for (const fn of dispose) expect(fn).toHaveBeenCalledOnce();
    assets.dispose();
    for (const fn of dispose) expect(fn).toHaveBeenCalledOnce();
  });

  it("only evicts the stale gltf entry when an older pending rejection settles after a retry", async () => {
    const first = deferred<Response>();
    const fetcher = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(new Response(new ArrayBuffer(4)));
    vi.stubGlobal("fetch", fetcher);
    const scene = new THREE.Group();
    const parse = vi.spyOn(GLTFLoader.prototype, "parseAsync").mockResolvedValue({ scene, scenes: [scene] } as GLTF);
    const assets = new AssetStore();
    const stale = assets.gltf("/stale.glb");
    const staleRejected = expect(stale).rejects.toMatchObject({ code: "loading" });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    void assets.releaseGltf("/stale.glb");
    const retry = assets.gltf("/stale.glb");
    await vi.advanceTimersByTimeAsync(0);
    first.reject(new Error("offline"));
    await staleRejected;
    expect((await retry).scene).toBe(scene);
    expect((await assets.gltf("/stale.glb")).scene).toBe(scene);
    expect(parse).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledTimes(2);
    assets.dispose();
  });

  it("evicts a rejected texture promise so a later owner can retry the same URL", async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true, blob: async () => new Blob(["image"]) });
    vi.stubGlobal("fetch", fetcher);
    const decoded = new THREE.Texture<HTMLImageElement>();
    const load = vi.spyOn(THREE.TextureLoader.prototype, "loadAsync").mockResolvedValue(decoded);
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const assets = new AssetStore();
    await expect(assets.texture("/texture.webp")).rejects.toMatchObject({ code: "loading" });
    expect(await assets.texture("/texture.webp")).toBe(decoded);
    expect(load).toHaveBeenCalledOnce(); expect(revoke).toHaveBeenCalledOnce();
    assets.dispose(); decoded.dispose();
  });

  it("only evicts the stale texture entry when an older pending rejection settles after a retry", async () => {
    const first = deferred<Response>();
    const fetcher = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({ ok: true, blob: async () => new Blob(["image"]) });
    vi.stubGlobal("fetch", fetcher);
    const decoded = new THREE.Texture<HTMLImageElement>();
    const load = vi.spyOn(THREE.TextureLoader.prototype, "loadAsync").mockResolvedValue(decoded);
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const assets = new AssetStore();
    const stale = assets.texture("/stale-texture.webp");
    const staleRejected = expect(stale).rejects.toMatchObject({ code: "loading" });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    (assets as unknown as { textures: Map<string, Promise<THREE.Texture>> }).textures.delete("/stale-texture.webp");
    const retry = assets.texture("/stale-texture.webp");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    first.reject(new Error("offline"));
    await staleRejected;
    expect(await retry).toBe(decoded);
    expect(await assets.texture("/stale-texture.webp")).toBe(decoded);
    expect(load).toHaveBeenCalledOnce(); expect(revoke).toHaveBeenCalledOnce();
    assets.dispose(); decoded.dispose();
  });

  it("keeps one texture per colour space, whichever is asked for first", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, headers: new Headers(), blob: async () => new Blob() })));
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1, height: 1, close: vi.fn() })));
    const assets = new AssetStore();
    const linear = assets.texture("/data.webp", false), srgb = assets.texture("/data.webp");
    expect(linear).not.toBe(srgb);
    expect(assets.texture("/data.webp", false)).toBe(linear);
    linear.catch(() => {}); srgb.catch(() => {});
    assets.dispose();
  });
});
