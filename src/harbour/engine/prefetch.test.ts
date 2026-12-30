import { afterEach, describe, expect, it, vi } from "vitest";
import { AssetStore } from "./assets";
import { deferred } from "./deferred";
import { ARCHIPELAGO_FLORA_URL, ARCHIPELAGO_GROUNDCOVER_URL, consumeBinary, prefetchBinary, prefetchHarbour } from "./prefetch";
import layoutUrl from "../data/layout.json?url";
import { CIVIC_BASE } from "../civic/assemble";
import { KIT_BASE } from "../fleet/hull-kit";
import { LIGHTHOUSE_URL } from "../world/lighthouse-system";

afterEach(async () => { await vi.dynamicImportSettled(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function fixture() {
  const layout = deferred<Response>();
  const fetcher = vi.fn(async (url: string) => url === layoutUrl ? layout.promise
    : url.endsWith(".bin") || url.endsWith(".bvh") ? new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "application/octet-stream" } })
    : url.startsWith(CIVIC_BASE)
      ? Response.json({ kinds: { mint: { file: "mint.glb" }, duplicate: { file: "mint.glb" }, "office-works": { file: "office-works.glb" }, "hull-stages": { file: "hull-stages.glb" } } })
      : url.startsWith(KIT_BASE)
        ? Response.json({ hulls: [{ file: "hull.glb", lod: "hull-lod.glb" }], props: [{ file: "prop.glb" }] })
        : new Response(new ArrayBuffer(4), { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  const assets = new AssetStore();
  const prefetch = vi.spyOn(assets, "prefetch").mockResolvedValue();
  const texture = vi.spyOn(assets, "texture").mockResolvedValue({} as never);
  return { assets, prefetch, texture, fetcher, layout };
}

describe("arrival request frontier", () => {
  it("shares layout JSON, stages v3 archipelago/civic/kit payloads, and leaves later owners alone", async () => {
    const f = fixture();
    prefetchHarbour(f.assets);
    const consumer = f.assets.json(layoutUrl);
    // Before layout settles, only lighthouse GLB starts (never eagerly fetching retired v2 assets)
    expect(f.prefetch.mock.calls.flat()).toEqual([LIGHTHOUSE_URL]);
    expect(f.texture.mock.calls).toEqual([]);
    f.layout.resolve(Response.json({
      version: 3,
      civic: [{ kind: "mint" }, { kind: "duplicate" }, { kind: "missing" }],
      archipelago: { cells: ["/harbour/archipelago-west.glb"], occlusionBvh: "/harbour/occlusion.bvh" },
    }));
    await consumer;
    await vi.waitFor(() => expect(f.prefetch).toHaveBeenCalledWith("/harbour/archipelago-west.glb"));
    await vi.waitFor(() => expect(f.prefetch).toHaveBeenCalledWith(CIVIC_BASE + "mint.glb"));
    expect(f.prefetch.mock.calls.flat()).toEqual(expect.arrayContaining([LIGHTHOUSE_URL, "/harbour/archipelago-west.glb", KIT_BASE + "hull-lod.glb", KIT_BASE + "prop.glb"]));
    expect(f.prefetch.mock.calls.flat()).not.toContain(KIT_BASE + "hull.glb");
    expect(f.prefetch.mock.calls.flat().filter((url) => url.startsWith(CIVIC_BASE))).toEqual([CIVIC_BASE + "mint.glb"]);
    // Retired v2 island/terrain/flora assets are never fetched on v3.
    const prefetched = f.prefetch.mock.calls.flat();
    expect(prefetched).not.toContain("/harbour/island.glb");
    expect(prefetched).not.toContain("/harbour/flora/vegetation.glb");
    expect(f.texture).not.toHaveBeenCalled();
    const fetched = f.fetcher.mock.calls.map(([u]) => u);
    expect(fetched).not.toContain("/harbour/flora/vegetation-instances.bin");
    expect(fetched).not.toContain("/harbour/groundcover.bin");
    expect(fetched).not.toContain("/harbour/terrain-splat.webp");
    expect(fetched).not.toContain("/harbour/terrain-topo.webp");
    // Flora and ground-cover payloads stay off the first frame; consumeBinary still fetches and consumes them once.
    expect(fetched).not.toContain(ARCHIPELAGO_FLORA_URL);
    expect(fetched).not.toContain(ARCHIPELAGO_GROUNDCOVER_URL);
    const flora = await consumeBinary(f.assets, ARCHIPELAGO_FLORA_URL);
    expect(flora?.byteLength).toBe(4);
    expect(f.fetcher.mock.calls.filter(([url]) => url === ARCHIPELAGO_FLORA_URL)).toHaveLength(1);
    const gc = await consumeBinary(f.assets, ARCHIPELAGO_GROUNDCOVER_URL);
    expect(gc?.byteLength).toBe(4);
    expect(f.fetcher.mock.calls.filter(([url]) => url === ARCHIPELAGO_GROUNDCOVER_URL)).toHaveLength(1);
    expect(f.fetcher.mock.calls.filter(([url]) => url === layoutUrl)).toHaveLength(1);
    expect(f.fetcher.mock.calls.filter(([url]) => url === "/harbour/occlusion.bvh")).toHaveLength(1);
    f.assets.dispose();
  });

  it("checks cancellation after manifest/layout awaits and never starts an obsolete frontier", async () => {
    const f = fixture();
    prefetchHarbour(f.assets); f.assets.dispose();
    f.layout.resolve(Response.json({ version: 3, civic: [{ kind: "mint" }], archipelago: { cells: ["/harbour/archipelago-west.glb"] } }));
    await Promise.resolve();
    expect(f.prefetch.mock.calls.flat()).toEqual([LIGHTHOUSE_URL]);
    expect(f.texture).not.toHaveBeenCalled();
    prefetchHarbour(f.assets);
    expect(f.prefetch).toHaveBeenCalledTimes(1);
    expect(f.texture).toHaveBeenCalledTimes(0);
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
    const extraPaths = [
      "../engine/woodblock-post",
      "../world/woodblock-materials",
      "../world/waterfalls",
      "../sky/woodblock-sky",
      "../ocean/ocean-material",
      "../ocean/sail-reflections",
      "../weather/precip",
      "../weather/lightning",
      "../weather/rainbow",
    ];
    vi.doMock("../ocean/shaders/surface", mods.surface);
    vi.doMock("../ocean/wake-collars", mods.collars);
    vi.doMock("../ocean/projected-grid", mods.grid);
    vi.doMock("../ocean/wake-ribbons", mods.ribbons);
    vi.doMock("../ocean/spray-system", mods.spray);
    vi.doMock("../world/port-monuments", mods.monuments);
    for (const path of extraPaths) vi.doMock(path, () => ({}));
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
      for (const path of ["../ocean/shaders/surface", "../ocean/wake-collars", "../ocean/projected-grid", "../ocean/wake-ribbons", "../ocean/spray-system", "../world/port-monuments", ...extraPaths]) vi.doUnmock(path);
      vi.resetModules();
    }
  });
});

describe("binary payload ownership", () => {
  const URL_A = "/harbour/a.bin";
  function bins(...replies: Array<number | null>) {
    let n = 0;
    const fetcher = vi.fn(async () => { const size = replies[Math.min(n++, replies.length - 1)]; return size === null ? new Response(null, { status: 404 }) : new Response(new ArrayBuffer(size), { status: 200 }); });
    vi.stubGlobal("fetch", fetcher);
    return { assets: new AssetStore(), fetcher };
  }

  it("keeps nothing for the first owner of a cold store, nor for the next", async () => {
    const { assets, fetcher } = bins(4, 8, 16);
    expect((await consumeBinary(assets, URL_A))?.byteLength).toBe(4);
    // a kept buffer would come back here instead of a new one
    expect((await consumeBinary(assets, URL_A))?.byteLength).toBe(8);
    expect((await prefetchBinary(assets, URL_A))?.byteLength).toBe(16);
    expect(fetcher).toHaveBeenCalledTimes(3);
    assets.dispose();
  });

  it("asks again after a failure, whoever met it", async () => {
    const { assets, fetcher } = bins(null, 4, null, 8);
    expect(await consumeBinary(assets, URL_A)).toBeNull();
    expect((await consumeBinary(assets, URL_A))?.byteLength).toBe(4);
    expect(await prefetchBinary(assets, URL_A)).toBeNull();
    expect((await consumeBinary(assets, URL_A))?.byteLength).toBe(8);
    expect(fetcher).toHaveBeenCalledTimes(4);
    assets.dispose();
  });

  it("hands a prewarmed payload over once, without touching a newer one for the same address", async () => {
    const { assets, fetcher } = bins(4, 8);
    const warm = prefetchBinary(assets, URL_A);
    expect(prefetchBinary(assets, URL_A)).toBe(warm);
    const taken = consumeBinary(assets, URL_A), next = prefetchBinary(assets, URL_A);
    expect(next).not.toBe(warm);
    expect((await taken)?.byteLength).toBe(4);
    expect(prefetchBinary(assets, URL_A)).toBe(next);
    expect((await consumeBinary(assets, URL_A))?.byteLength).toBe(8);
    expect(fetcher).toHaveBeenCalledTimes(2);
    assets.dispose();
  });
});
