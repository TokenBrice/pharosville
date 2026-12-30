import { afterEach, describe, expect, it, vi } from "vitest";
import { freezeCapture, verifyEmblemTile } from "../../scripts/perf/golden-controls.mjs";

function makeTileFixture({ slot, last = 95, cols = 32, runtimeSize = 96, expected = [30, 80, 150, 255], actual = expected }) {
  const rows = Math.ceil((last + 1) / cols);
  const logoCount = rows * cols;
  const meta = { slot: 128, width: cols * 128, height: rows * 128, cols, ids: { canary: slot, last } };
  const referenceContext = { drawImage: vi.fn(), getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(expected) })) };
  const atlasContext = { getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(actual) })) };
  const reference = { getContext: () => referenceContext };
  // Spare monogram rows must not influence the source-to-logo-row scaling.
  const canvas = { width: cols * runtimeSize, height: (rows + 3) * runtimeSize, getContext: () => atlasContext };
  const image = { id: "decoded-atlas" };
  const run = () => verifyEmblemTile({ image, meta, logoCount, canvas, createCanvas: () => reference });
  return { run, image, reference, referenceContext, atlasContext };
}

describe("golden decoded emblem verification", () => {
  it.each([0, 31, 32, 35, 65])("compares source row and runtime tile for slot %i", (slot) => {
    const result = makeTileFixture({ slot });
    expect(() => result.run()).not.toThrow();
    const x = slot % 32 * 96, row = Math.floor(slot / 32);
    expect(result.reference).toMatchObject({ width: 3072, height: 96 });
    expect(result.referenceContext.drawImage).toHaveBeenCalledWith(result.image, 0, row * 128, 4096, 128, 0, 0, 3072, 96);
    expect(result.referenceContext.getImageData).toHaveBeenCalledWith(x, 0, 96, 96);
    expect(result.atlasContext.getImageData).toHaveBeenCalledWith(x, row * 96, 96, 96);
  });
  it.each([96, 128])("uses the canvas slot width with a partial last row at %i px", (runtimeSize) => {
    const result = makeTileFixture({ slot: 5, last: 9, cols: 4, runtimeSize });
    expect(() => result.run()).not.toThrow();
    expect(result.referenceContext.drawImage).toHaveBeenCalledWith(result.image, 0, 128, 512, 128, 0, 0, 4 * runtimeSize, runtimeSize);
    expect(result.atlasContext.getImageData).toHaveBeenCalledWith(runtimeSize, runtimeSize, runtimeSize, runtimeSize);
  });
  it.each([
    { actual: [31, 80, 150, 255] },
    { actual: [255, 255, 255, 255] },
    { expected: [0, 0, 0, 0], actual: [0, 0, 0, 0] },
  ])("still rejects differing/fallback or empty tiles: %j", (pixels) => {
    const result = makeTileFixture({ slot: 35, ...pixels });
    expect(() => result.run()).toThrow("Golden atlas does not contain the decoded logo tile");
  });
});

describe("golden emblem readiness", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function freeze(logos) {
    const atlas = { logos, meta: { cols: 1, ids: { coin: 0 } }, texture: { image: { getContext: vi.fn() } } };
    const systems = [{ name: "data" }, { name: "fleet", atlas },
      { name: "identity", system: { dresser: { complete: true }, flags: { flags: { count: 1 } } } }];
    const services = new Map([["readiness", { prepared: true }], ["feed", { payloads: Array(7).fill({}) }]]);
    vi.stubGlobal("window", { __harbour: { systems, ready: new Set(systems), ctx: { services } } });
    vi.stubGlobal("fetch", vi.fn(async url => url === "/asset-registry.json" ? Response.json({}) :
      new Response("image", { headers: { "content-type": "image/avif" } })));
    vi.stubGlobal("createImageBitmap", async () => ({ close: vi.fn() }));
    // Stop at tile verification, before the renderer and private clocks are needed.
    const verify = vi.fn(() => { throw new Error("reached tile verification"); });
    const result = freezeCapture({}, verify);
    return { atlas, verify, result };
  }

  it("waits for pending logos to load", async () => {
    vi.useFakeTimers();
    const { atlas, verify, result } = freeze("pending");
    const checked = expect(result).rejects.toThrow("reached tile verification");
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).not.toHaveBeenCalled();
    atlas.logos = "loaded";
    await vi.advanceTimersByTimeAsync(100);
    await checked;
    expect(verify).toHaveBeenCalledOnce();
  });

  it("fails immediately on failed logos", async () => {
    vi.useFakeTimers();
    await expect(freeze("failed").result).rejects.toThrow(/emblem atlas failed/);
    expect(vi.getTimerCount()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("still verifies a legacy done atlas", async () => {
    const { verify, result } = freeze("done");
    await expect(result).rejects.toThrow("reached tile verification");
    expect(verify).toHaveBeenCalledOnce();
  });
});
