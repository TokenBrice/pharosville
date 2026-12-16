import { afterEach, describe, expect, it, vi } from "vitest";
import { AssetStore } from "./assets";
import { deferred } from "./deferred";
import { consumeBinary, GROUNDCOVER_URL, prefetchHarbour, VEGETATION_INSTANCES_URL, VEGETATION_URL } from "./prefetch";
import layoutUrl from "../data/layout.json?url";
import { CIVIC_BASE } from "../civic/assemble";
import { KIT_BASE } from "../fleet/hull-kit";
import { ISLAND_URL, TERRAIN_SPLAT_URL, TERRAIN_TOPO_URL } from "../world/island-system";
import { LIGHTHOUSE_URL } from "../world/lighthouse-system";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function fixture() {
  const island = deferred(), layout = deferred<Response>();
  const fetcher = vi.fn(async (url: string) => url === layoutUrl ? layout.promise
    : url === VEGETATION_INSTANCES_URL ? new Response(new Uint8Array([0x48, 0x42, 0x56, 0x47]), { status: 200, headers: { "content-type": "application/octet-stream" } })
    : url === GROUNDCOVER_URL ? new Response(new Uint8Array([0x48, 0x42, 0x47, 0x43]), { status: 200, headers: { "content-type": "application/octet-stream" } })
    : Response.json(url.startsWith(CIVIC_BASE)
      ? { kinds: { mint: { file: "mint.glb" }, duplicate: { file: "mint.glb" }, "office-works": { file: "office-works.glb" }, "hull-stages": { file: "hull-stages.glb" } } }
      : { hulls: [{ file: "hull.glb", lod: "hull-lod.glb" }], props: [{ file: "prop.glb" }] }));
  vi.stubGlobal("fetch", fetcher);
  const assets = new AssetStore();
  const prefetch = vi.spyOn(assets, "prefetch").mockImplementation((url) => url === ISLAND_URL ? island.promise : Promise.resolve());
  const texture = vi.spyOn(assets, "texture").mockImplementation(() => Promise.resolve({} as never));
  return { assets, prefetch, texture, fetcher, island, layout };
}

describe("arrival request frontier", () => {
  it("shares layout JSON, stages v2 terrain/flora/civic/kit payloads behind island bytes, and leaves later owners alone", async () => {
    const f = fixture();
    prefetchHarbour(f.assets);
    const consumer = f.assets.json(layoutUrl);
    // Before layout settles, only lighthouse GLB starts (never eagerly fetching dead v2 island.glb on v3)
    expect(f.prefetch.mock.calls.flat()).toEqual([LIGHTHOUSE_URL]);
    expect(f.texture.mock.calls).toEqual([]);
    f.layout.resolve(Response.json({ version: 2, civic: [{ kind: "mint" }, { kind: "duplicate" }, { kind: "missing" }] }));
    await consumer;
    await vi.waitFor(() => expect(f.prefetch).toHaveBeenCalledWith(ISLAND_URL));
    expect(f.prefetch.mock.calls.flat()).toEqual([LIGHTHOUSE_URL, ISLAND_URL]);
    f.island.resolve();
    await vi.waitFor(() => expect(f.prefetch).toHaveBeenCalledWith(CIVIC_BASE + "mint.glb"));
    expect(f.texture.mock.calls).toEqual([[TERRAIN_SPLAT_URL, false], [TERRAIN_TOPO_URL, false]]);
    expect(f.prefetch.mock.calls.flat()).toEqual(expect.arrayContaining([VEGETATION_URL, KIT_BASE + "hull-lod.glb", KIT_BASE + "prop.glb"]));
    expect(f.prefetch.mock.calls.flat()).not.toContain(KIT_BASE + "hull.glb");
    expect(f.prefetch.mock.calls.flat().filter((url) => url.startsWith(CIVIC_BASE))).toEqual([CIVIC_BASE + "mint.glb"]);
    const bin = await consumeBinary(f.assets, VEGETATION_INSTANCES_URL);
    expect(bin?.byteLength).toBe(4);
    expect(f.fetcher.mock.calls.filter(([url]) => url === VEGETATION_INSTANCES_URL)).toHaveLength(1);
    const gcBin = await consumeBinary(f.assets, GROUNDCOVER_URL);
    expect(gcBin?.byteLength).toBe(4);
    expect(f.fetcher.mock.calls.filter(([url]) => url === GROUNDCOVER_URL)).toHaveLength(1);
    expect(f.fetcher.mock.calls.filter(([url]) => url === layoutUrl)).toHaveLength(1);
    f.assets.dispose();
  });

  it("on v3 archipelago layouts, prefetches cells + civic + kit directly and never fetches retired v2 island/terrain/flora assets", async () => {
    const f = fixture();
    prefetchHarbour(f.assets);
    f.layout.resolve(Response.json({
      version: 3,
      civic: [{ kind: "mint" }, { kind: "warehouse" }],
      archipelago: { cells: ["/harbour/archipelago-west.glb", "/harbour/archipelago-east.glb"], occlusionBvh: "/harbour/occlusion.bvh" },
    }));
    await vi.waitFor(() => expect(f.prefetch).toHaveBeenCalledWith(KIT_BASE + "hull-lod.glb"));
    await vi.waitFor(() => expect(f.prefetch).toHaveBeenCalledWith(CIVIC_BASE + "mint.glb"));
    const prefetched = f.prefetch.mock.calls.flat();
    expect(prefetched).toEqual(expect.arrayContaining([
      LIGHTHOUSE_URL, "/harbour/archipelago-west.glb", "/harbour/archipelago-east.glb", CIVIC_BASE + "mint.glb", KIT_BASE + "hull-lod.glb", KIT_BASE + "prop.glb",
    ]));
    // Full hulls are deferred: the first frame prefetches only the eager LOD kit pack.
    expect(prefetched).not.toContain(KIT_BASE + "hull.glb");
    expect(prefetched).not.toContain(ISLAND_URL);
    expect(prefetched).not.toContain(VEGETATION_URL);
    expect(f.texture).not.toHaveBeenCalled();
    expect(f.fetcher.mock.calls.map(([u]) => u)).not.toContain(VEGETATION_INSTANCES_URL);
    expect(f.fetcher.mock.calls.map(([u]) => u)).not.toContain(GROUNDCOVER_URL);
    f.assets.dispose();
  });

  it("checks cancellation after manifest/layout awaits and never starts an obsolete frontier", async () => {
    const f = fixture();
    prefetchHarbour(f.assets); f.island.resolve(); f.assets.dispose();
    f.layout.resolve(Response.json({ version: 2, civic: [{ kind: "mint" }] }));
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(3));
    await Promise.resolve();
    expect(f.prefetch.mock.calls.flat()).toEqual([LIGHTHOUSE_URL]);
    expect(f.texture).not.toHaveBeenCalled();
    prefetchHarbour(f.assets);
    expect(f.prefetch).toHaveBeenCalledTimes(1);
    expect(f.texture).toHaveBeenCalledTimes(0);
  });

  it("only prefetches spray on tiers that draw it (v2)", async () => {
    vi.resetModules();
    const spray = vi.fn(() => ({}));
    vi.doMock("../ocean/spray-system", spray);
    try {
      const f = fixture();
      f.layout.resolve(Response.json({ version: 2, civic: [] }));
      f.island.resolve();
      prefetchHarbour(f.assets, "low");
      await vi.dynamicImportSettled();
      expect(spray).not.toHaveBeenCalled();
      prefetchHarbour(f.assets, "medium");
      await vi.dynamicImportSettled();
      expect(spray).toHaveBeenCalledOnce();
      f.assets.dispose();
    } finally {
      vi.doUnmock("../ocean/spray-system");
      vi.resetModules();
    }
  });

  it("prefetches the eager v3 dynamic modules and preserves Low-tier exclusions", async () => {
    vi.resetModules();
    const mods = {
      surface: vi.fn(() => ({})),
      collars: vi.fn(() => ({})),
      grid: vi.fn(() => ({})),
      ribbons: vi.fn(() => ({})),
      spray: vi.fn(() => ({})),
      monuments: vi.fn(() => ({})),
    };
    vi.doMock("../ocean/shaders/surface", mods.surface);
    vi.doMock("../ocean/wake-collars", mods.collars);
    vi.doMock("../ocean/projected-grid", mods.grid);
    vi.doMock("../ocean/wake-ribbons", mods.ribbons);
    vi.doMock("../ocean/spray-system", mods.spray);
    vi.doMock("../world/port-monuments", mods.monuments);
    try {
      const f = fixture();
      f.layout.resolve(Response.json({ version: 3, civic: [{ kind: "mint" }], archipelago: { cells: [], occlusionBvh: "/harbour/occlusion.bvh" } }));
      prefetchHarbour(f.assets, "low");
      await vi.waitFor(() => expect(f.prefetch).toHaveBeenCalledWith(KIT_BASE + "hull-lod.glb"));
      await vi.dynamicImportSettled();
      expect(mods.surface).toHaveBeenCalled();
      expect(mods.collars).toHaveBeenCalled();
      expect(mods.monuments).toHaveBeenCalled();
      expect(mods.grid).not.toHaveBeenCalled();
      expect(mods.ribbons).not.toHaveBeenCalled();
      expect(mods.spray).not.toHaveBeenCalled();

      const high = fixture();
      high.layout.resolve(Response.json({ version: 3, civic: [{ kind: "mint" }], archipelago: { cells: [], occlusionBvh: "/harbour/occlusion.bvh" } }));
      prefetchHarbour(high.assets, "high");
      await vi.waitFor(() => expect(high.prefetch).toHaveBeenCalledWith(KIT_BASE + "hull-lod.glb"));
      await vi.dynamicImportSettled();
      expect(mods.grid).toHaveBeenCalled();
      expect(mods.ribbons).toHaveBeenCalled();
      expect(mods.spray).toHaveBeenCalled();
      f.assets.dispose(); high.assets.dispose();
    } finally {
      for (const path of ["../ocean/shaders/surface", "../ocean/wake-collars", "../ocean/projected-grid", "../ocean/wake-ribbons", "../ocean/spray-system", "../world/port-monuments"]) vi.doUnmock(path);
      vi.resetModules();
    }
  });
});
