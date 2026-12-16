import { CIVIC_BASE, type CivicManifest } from "../civic/assemble";
import { KIT_BASE, type KitManifest } from "../fleet/hull-kit";
import { ISLAND_URL, TERRAIN_SPLAT_URL, TERRAIN_TOPO_URL } from "../world/island-system";
import { LIGHTHOUSE_URL } from "../world/lighthouse-system";
import layoutUrl from "../data/layout.json?url";
import type { HarbourLayout } from "../layout/types";
import { assetUrl, type AssetStore } from "./assets";
import { extraEnabled } from "./extras";
import { isAbort } from "./failure";
import type { QualityTier } from "./quality";
import { transport } from "./transport";

export const VEGETATION_URL = "/harbour/flora/vegetation.glb";
export const VEGETATION_INSTANCES_URL = "/harbour/flora/vegetation-instances.bin";
/**
 * v3 archipelago lattice trees (HBVG v1 over vegetation.glb's 18 prototypes, compiled by scripts/harbour/archipelago).
 * Never part of the first-frame preload: the woodblock VegetationSystem fetches it once the decorations frontier opens.
 */
export const ARCHIPELAGO_FLORA_URL = "/harbour/archipelago-flora.bin";
export const GROUNDCOVER_URL = "/harbour/groundcover.bin";
/**
 * v3 archipelago ground cover (HBGC v1 over groundcover-kit.ts's 7 archetypes, compiled by scripts/harbour/archipelago).
 * Never part of the first-frame preload: the lazy GroundCoverSystem fetches it once the decorations frontier opens
 * (after the first fleet frame); a missing / 404 / empty bin skips the woodblock ground cover quietly.
 */
export const ARCHIPELAGO_GROUNDCOVER_URL = "/harbour/archipelago-groundcover.bin";

const prefetchedBins = new WeakMap<AssetStore, Map<string, Promise<ArrayBuffer | null>>>();

/** Fetch a same-origin binary payload once per AssetStore; missing/404 resolves to null. */
export function prefetchBinary(assets: AssetStore, url: string): Promise<ArrayBuffer | null> {
  if (assets.signal.aborted) return Promise.resolve(null);
  let map = prefetchedBins.get(assets);
  if (!map) prefetchedBins.set(assets, (map = new Map()));
  let p = map.get(url);
  if (!p) {
    const resolved = assetUrl(url);
    p = transport(assets.signal, async (signal) => {
      const res = await fetch(resolved, { signal });
      if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html")) return null;
      return res.arrayBuffer();
    }).catch((cause: unknown) => {
      if (isAbort(cause) || assets.signal.aborted) throw cause;
      return null;
    });
    map.set(url, p);
  }
  return p;
}

/** Consume a prefetched binary payload (or fetch it now) and release the cache entry once taken. */
export async function consumeBinary(assets: AssetStore, url: string): Promise<ArrayBuffer | null> {
  assets.signal.throwIfAborted();
  const map = prefetchedBins.get(assets);
  const p = map?.get(url) ?? prefetchBinary(assets, url);
  map?.delete(url);
  return p;
}

/**
 * Start every GLB and terrain/flora/ground-cover data payload the first frame needs (island, terrain splat/topo maps,
 * vegetation prototypes + instance table, ground-cover instances, lighthouse, the civic plots, the hull kit) at engine creation,
 * instead of system by system as each init reaches it. Bytes only for GLBs: parsing stays in each system's
 * init. The terrain maps, flora/ground-cover payloads, their lazy runtime chunks, and the civic/kit GLBs follow the
 * island's bytes: the island parses first, so it should land first without competing for HTTP/1.1 slots, and the
 * follow-up payloads download while it parses. Runs inside the Engine, so blocked viewports (which never construct one)
 * fetch nothing.
 */
export function prefetchHarbour(assets: AssetStore, initialTier: QualityTier = "high"): void {
  if (assets.signal.aborted) return;
  void assets.prefetch(LIGHTHOUSE_URL);
  const civic = assets.json<CivicManifest>(`${CIVIC_BASE}manifest.json`).catch(() => null);
  const kit = assets.json<KitManifest>(`${KIT_BASE}manifest.json`).catch(() => null);
  const layoutP = assets.json<HarbourLayout>(layoutUrl).catch(() => null);
  const prefetchCivicAndKit = (gate: Promise<unknown>, layout: HarbourLayout | null, lodOnly = false) => {
    void Promise.all([gate, civic]).then(([, manifest]) => {
      if (assets.signal.aborted) return;
      const files = new Set(layout?.civic?.map((plot) => manifest?.kinds[plot.kind]?.file));
      for (const file of files) if (file) void assets.prefetch(CIVIC_BASE + file);
    });
    void Promise.all([gate, kit]).then(([, manifest]) => {
      if (assets.signal.aborted) return;
      for (const h of manifest?.hulls ?? []) {
        if (!lodOnly) void assets.prefetch(KIT_BASE + h.file);
        if (h.lod) void assets.prefetch(KIT_BASE + h.lod);
      }
      for (const p of manifest?.props ?? []) if (p.id !== "dinghy") void assets.prefetch(KIT_BASE + p.file);
    });
  };
  void layoutP.then((layout) => {
    if (assets.signal.aborted) return;
    if (layout?.version === 3) {
      const cells = layout.archipelago?.cells ?? [];
      const worldReady = Promise.all(cells.map((url) => assets.prefetch(url)));
      if (layout.archipelago?.occlusionBvh) void prefetchBinary(assets, layout.archipelago.occlusionBvh).catch(() => {});
      void import("../engine/woodblock-post").catch(() => {});
      void import("../world/woodblock-materials").catch(() => {});
      void import("../world/waterfalls").catch(() => {});
      void import("../sky/woodblock-sky").catch(() => {});
      void import("../ocean/ocean-material").catch(() => {});
      void import("../ocean/shaders/surface").catch(() => {});
      void import("../ocean/wake-collars").catch(() => {});
      if (initialTier !== "low") {
        void import("../ocean/projected-grid").catch(() => {});
        void import("../ocean/wake-ribbons").catch(() => {});
        if (extraEnabled("spray")) void import("../ocean/spray-system").catch(() => {});
      }
      void import("../ocean/sail-reflections").catch(() => {});
      void import("../world/port-monuments").catch(() => {});
      void import("../weather/precip").catch(() => {});
      void import("../weather/lightning").catch(() => {});
      void import("../weather/rainbow").catch(() => {});
      // On v3 the cell GLBs are ~550 KB total (vs 1.63 MB v2 island), so civic/kit packs can start immediately.
      // Only the eager LOD pack is prefetched here: full hulls are deferred until after reveal / a close view.
      prefetchCivicAndKit(Promise.resolve(), layout, true);
      void worldReady;
      return;
    }
    const island = assets.prefetch(ISLAND_URL);
    void island.then(() => {
      if (assets.signal.aborted) return;
      for (const u of [TERRAIN_SPLAT_URL, TERRAIN_TOPO_URL]) void assets.texture(u, false).catch(() => {});
      void assets.prefetch(VEGETATION_URL);
      void prefetchBinary(assets, VEGETATION_INSTANCES_URL).catch(() => {});
      void prefetchBinary(assets, GROUNDCOVER_URL).catch(() => {});
      void import("../world/shaders/terrain").catch(() => {});
      void import("../ocean/ocean-material").catch(() => {});
      void import("../world/vegetation-system").catch(() => {});
      void import("../world/groundcover-system").catch(() => {});
      void import("../ocean/wake-collars").catch(() => {});
      if (initialTier !== "low") {
        void import("../ocean/projected-grid").catch(() => {});
        void import("../ocean/wake-ribbons").catch(() => {});
        if (extraEnabled("spray")) void import("../ocean/spray-system").catch(() => {});
      }
      void import("../weather/precip").catch(() => {});
      void import("../weather/lightning").catch(() => {});
      void import("../weather/rainbow").catch(() => {});
    });
    prefetchCivicAndKit(island, layout, true);
  });
}
