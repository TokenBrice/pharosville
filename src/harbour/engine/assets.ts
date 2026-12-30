import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { readAssetPack, type AssetPack } from "./asset-pack";
import { abortable, transport } from "./transport";
import { BootFailure, isAbort } from "./failure";
import type { SdfImage } from "../ocean/sdf-image";

interface ModelTransport { url: string; entry?: string }
interface AssetRegistry { urls: Record<string, string>; models: Record<string, ModelTransport> }
// Generated once by the Vite preload/asset plugin; absent in tests and unbuilt development.
declare const __PV_ASSET_REGISTRY__: AssetRegistry;
const registry: AssetRegistry = typeof __PV_ASSET_REGISTRY__ === "undefined" ? { urls: {}, models: {} } : __PV_ASSET_REGISTRY__;
export function assetUrl(url: string): string { return registry.urls[url] ?? url; }

/** Per-engine caches. Production Brotli is decoded by HTTP, never JavaScript. Dev retains gzip. */
export class AssetStore {
  /** Engine opens this frontier after a complete fleet render or a bounded boatless wait. */
  decorationsReady = false;
  /**
   * Frontier 2, after decorationsReady: opened by the engine once the deferred life/identity systems settled and the
   * governor's quality ladder calibrated, so late optional work queues behind a harbour that already runs steadily.
   */
  vigilReady = false;
  private readonly gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  private readonly textureLoader = new THREE.TextureLoader();
  /** Reference-counted so one consumer's release can never dispose resources another caller still uses. */
  private readonly gltfs = new Map<string, { promise: Promise<GLTF>; refs: number }>();
  private readonly textures = new Map<string, Promise<THREE.Texture>>();
  private readonly jsons = new Map<string, Promise<unknown>>();
  readonly sdfImages = new Map<string, Promise<SdfImage | null>>();
  private readonly prefetched = new Map<string, Promise<ArrayBuffer | null>>();
  private readonly packs = new Map<string, Promise<AssetPack>>();
  private readonly packRemaining = new Map<string, Set<string>>();
  private disposed = false;
  private readonly resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>();

  private readonly lifetime = new AbortController();
  readonly signal: AbortSignal;

  constructor(signal?: AbortSignal) {
    this.signal = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
  }

  private static gz(url: string): boolean {
    return url.startsWith("/harbour/") && url.endsWith(".glb") && typeof DecompressionStream === "function";
  }

  /** One immutable JSON fetch/parse per engine, including prefetch and consumers. */
  json<T>(url: string): Promise<T> {
    if (this.disposed || this.signal.aborted) return Promise.reject(this.signal.reason ?? new DOMException("AssetStore disposed", "AbortError"));
    url = assetUrl(url);
    let p = this.jsons.get(url);
    if (!p) {
      const pending = transport(this.signal, async (signal) => {
        const res = await fetch(url, { signal });
        if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
        return res.json() as Promise<unknown>;
      }).catch((cause: unknown) => {
        if (this.jsons.get(url) === pending) this.jsons.delete(url);
        throw isAbort(cause) ? cause : new BootFailure("loading", { cause }, cause instanceof Error ? cause.message : "loading");
      });
      p = pending;
      this.jsons.set(url, p);
    }
    return p as Promise<T>;
  }

  gltf(url: string): Promise<GLTF> {
    if (this.disposed || this.signal.aborted) return Promise.reject(this.signal.reason ?? new DOMException("AssetStore disposed", "AbortError"));
    let cached = this.gltfs.get(url);
    if (!cached) {
      const transport = registry.models[url];
      const loaded = transport ? this.gltfTransport(url, transport)
        : AssetStore.gz(url) ? this.gltfGz(url) : this.fetchBytes(url).then((bytes) => this.parse(bytes, url));
      const record: { promise: Promise<GLTF>; refs: number } = { promise: null as unknown as Promise<GLTF>, refs: 0 };
      const entry = loaded.then((gltf) => {
        if (this.signal.aborted) {
          for (const resource of this.gltfResources(gltf)) resource.dispose();
          this.signal.throwIfAborted();
        }
        for (const resource of this.gltfResources(gltf)) this.resources.add(resource);
        return gltf;
      }).catch((cause: unknown) => {
        // A failed parse or transport must not poison this URL for a later retry (S14-3).
        // Only evict this exact entry: a stale rejection must not remove a newer retry's entry.
        if (this.gltfs.get(url) === record) this.gltfs.delete(url);
        throw isAbort(cause) ? cause : new BootFailure("loading", { cause }, cause instanceof Error ? cause.message : "loading");
      });
      record.promise = entry;
      cached = record;
      this.gltfs.set(url, record);
    }
    cached.refs++;
    return cached.promise;
  }

  /**
   * Release one consumer's claim on a parsed GLTF. Resources are disposed and the cache entry evicted only after
   * every caller that acquired this URL has released it, so a shared GLTF is never disposed under another caller.
   */
  async releaseGltf(url: string): Promise<void> {
    const entry = this.gltfs.get(url);
    if (!entry) return;
    if (entry.refs > 0) entry.refs--;
    if (entry.refs > 0) return;
    if (this.gltfs.get(url) === entry) this.gltfs.delete(url);
    let gltf: GLTF;
    try { gltf = await entry.promise; } catch { return; }
    for (const resource of this.gltfResources(gltf)) {
      if (this.resources.delete(resource)) resource.dispose();
    }
  }

  /** Fetch bytes only, preserving the island→scoped-pack frontier and parser scheduling. */
  prefetch(url: string): Promise<void> {
    if (this.disposed || this.signal.aborted) return Promise.resolve();
    if (this.gltfs.has(url)) return Promise.resolve();
    const transport = registry.models[url];
    if (transport?.entry) return this.pack(transport.url).then(() => {}, () => {});
    if ((!transport && !AssetStore.gz(url)) || this.prefetched.has(url)) return Promise.resolve();
    const p = transport ? this.fetchBytes(transport.url) : this.fetchGz(url);
    this.prefetched.set(url, p);
    void p.catch(() => { if (this.prefetched.get(url) === p) this.prefetched.delete(url); });
    return p.then(() => {}, () => {});
  }

  private fetchBytes(url: string): Promise<ArrayBuffer> {
    return transport(this.signal, async (signal) => {
      const res = await fetch(url, { signal });
      if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html")) throw new Error(`${url}: HTTP ${res.status}`);
      return res.arrayBuffer();
    });
  }

  private gltfResources(gltf: GLTF): Set<THREE.BufferGeometry | THREE.Material | THREE.Texture> {
    const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>();
    for (const scene of gltf.scenes) scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      resources.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        resources.add(material);
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) resources.add(value);
      }
    });
    return resources;
  }

  private parse(bytes: ArrayBuffer, url: string): Promise<GLTF> {
    const release = (gltf: GLTF) => { for (const resource of this.gltfResources(gltf)) resource.dispose(); };
    return transport(this.signal, (signal) => abortable(
      this.gltfLoader.parseAsync(bytes, url.slice(0, url.lastIndexOf("/") + 1)), signal, release,
    ), release);
  }

  private pack(url: string): Promise<AssetPack> {
    let p = this.packs.get(url);
    if (!p) {
      const pending = this.fetchBytes(url).then((bytes) => {
        if (this.disposed) throw new Error("AssetStore disposed");
        const pack = readAssetPack(bytes);
        this.packRemaining.set(url, new Set(Object.keys(pack.entries)));
        return pack;
      }).catch((error: unknown) => { if (this.packs.get(url) === pending) this.packs.delete(url); throw error; });
      p = pending;
      this.packs.set(url, p);
    }
    return p;
  }

  private async gltfTransport(original: string, transport: ModelTransport): Promise<GLTF> {
    if (transport.entry) {
      const pack = await this.pack(transport.url), bounds = pack.entries[transport.entry];
      if (!bounds) throw new Error(`Missing packed model ${transport.entry}`);
      try {
        // GLTFLoader needs an entry-owned ArrayBuffer; it cannot accept a view into a container.
        return await this.parse(pack.bytes.slice(bounds[0], bounds[0] + bounds[1]), original);
      } finally {
        const remaining = this.packRemaining.get(transport.url);
        remaining?.delete(transport.entry);
        if (!remaining?.size) { this.packRemaining.delete(transport.url); this.packs.delete(transport.url); }
      }
    }
    const early = this.prefetched.get(original);
    this.prefetched.delete(original);
    const bytes = await (early ?? this.fetchBytes(transport.url));
    if (!bytes) throw new Error(`Missing model ${original}`);
    return this.parse(bytes, original);
  }

  private fetchGz(url: string): Promise<ArrayBuffer | null> {
    return transport(this.signal, async (signal) => {
      const res = await fetch(`${url}.gz`, { signal });
      return res.ok && !(res.headers.get("content-type") ?? "").includes("text/html") ? res.arrayBuffer() : null;
    });
  }

  private async gltfGz(url: string): Promise<GLTF> {
    let glb: ArrayBuffer | null = null;
    const early = this.prefetched.get(url);
    this.prefetched.delete(url);
    try {
      const buf = await (early ?? this.fetchGz(url));
      if (buf) {
        const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
        // Legacy gzip objects lack Content-Encoding; already HTTP-decoded GLBs bypass inflation.
        glb = b[0] === 0x1f && b[1] === 0x8b
          ? await transport(this.signal, () => new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()) : buf;
      }
    } catch (e) { if (isAbort(e) || this.signal.aborted || e instanceof BootFailure) throw e; console.warn(`[harbour] ${url}.gz unavailable, loading the plain GLB`, e); }
    this.signal.throwIfAborted();
    return this.parse(glb ?? await this.fetchBytes(url), url);
  }

  texture(url: string, srgb = true): Promise<THREE.Texture> {
    if (this.disposed || this.signal.aborted) return Promise.reject(this.signal.reason ?? new DOMException("AssetStore disposed", "AbortError"));
    url = assetUrl(url);
    // one texture per colour space: the first caller's must not decide the other's
    const key = srgb ? url : `${url}|linear`;
    let p = this.textures.get(key);
    if (!p) {
      const loaded = transport(this.signal, async (signal) => {
        const res = await fetch(url, { signal });
        if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
        const blob = await res.blob();
        signal.throwIfAborted();
        const objectUrl = URL.createObjectURL(blob);
        try {
          return await abortable(this.textureLoader.loadAsync(objectUrl), signal, (t) => t.dispose());
        } finally { URL.revokeObjectURL(objectUrl); }
      }, (t) => t.dispose()).then((t) => {
        if (this.signal.aborted) { t.dispose(); this.signal.throwIfAborted(); }
        if (srgb) t.colorSpace = THREE.SRGBColorSpace;
        this.resources.add(t);
        return t;
      });
      const entry: Promise<THREE.Texture> = loaded.catch((cause: unknown) => {
        // Evict a rejected decode so a later owner can retry the same URL (S14-3).
        // Only evict this exact promise: a stale rejection must not remove a newer retry's entry.
        if (this.textures.get(key) === entry) this.textures.delete(key);
        throw isAbort(cause) ? cause : new BootFailure("loading", { cause }, cause instanceof Error ? cause.message : "loading");
      });
      p = entry;
      this.textures.set(key, entry);
    }
    return p;
  }

  /** Called after systems release their clones/consumers. Pending resolutions cannot repopulate caches. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lifetime.abort();
    this.gltfs.clear(); this.textures.clear(); this.jsons.clear(); this.sdfImages.clear(); this.prefetched.clear();
    this.packs.clear(); this.packRemaining.clear();
    for (const resource of this.resources) resource.dispose();
    this.resources.clear();
  }
}
