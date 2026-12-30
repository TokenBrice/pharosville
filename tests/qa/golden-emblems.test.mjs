import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freezeCapture, verifyEmblemTile } from "../../scripts/perf/golden-controls.mjs";
import { createWorldUniforms } from "../../src/harbour/engine/uniforms";
import { OceanSystem } from "../../src/harbour/ocean/ocean-system";

vi.mock("../../src/harbour/ocean/textures", () => ({ acquireFxTextures: async () => ({ noise: new THREE.Texture(), release() {} }) }));
vi.mock("../../src/harbour/ocean/sdf-image", () => ({ loadSdfImage: async () => ({ width: 1, height: 1, data: new Uint8Array(4), coast: new Uint8Array(1) }) }));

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

describe("golden wake reset", () => {
  const ELAPSED = 42, EPOCH = 1_760_000_000_000;
  beforeEach(() => { vi.stubGlobal("location", { search: "", hash: "" }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  /** Renderer state as three keeps it (getClearColor copies out), and what each target was cleared with. */
  function makeRenderer(target) {
    const state = { target, color: new THREE.Color(0x336699), alpha: 1 }, cleared = new Map();
    return {
      state, cleared, shadowMap: {},
      getRenderTarget: () => state.target, setRenderTarget: (rt) => { state.target = rt; },
      getClearColor: (out) => out.copy(state.color), getClearAlpha: () => state.alpha,
      setClearColor: (color, alpha) => { state.color.set(color); state.alpha = alpha; },
      clear: () => { cleared.set(state.target, [state.color.getHex(), state.alpha]); },
      getPixelRatio: () => 1,
    };
  }

  /** The real ocean and its registered wake service; everything round them is the least freezeCapture reads. */
  async function capture(tier, adapt = () => {}) {
    const target = { name: "caller target" }, renderer = makeRenderer(target);
    const services = new Map([
      ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-500, -500, 500, 500] } }],
      ["quality", { tier, onChange: () => () => {} }],
      ["readiness", { prepared: true }], ["feed", { payloads: Array(7).fill({}), stop: vi.fn() }],
      ["weather", { band: "calm", state: {} }], ["season", {}],
    ]);
    const vector = () => ({ copy: vi.fn() });
    const ctx = {
      scene: new THREE.Scene(), uniforms: createWorldUniforms(), renderer, services,
      rig: { target: vector(), goalTarget: {}, update: vi.fn() }, timeOfDay: { update: vi.fn() }, composer: { render: vi.fn() },
    };
    const ocean = new OceanSystem();
    await ocean.init(ctx);
    ocean.clock ??= { step: () => 0, live: 0, time: 0 };
    const atlas = { logos: "loaded", meta: { cols: 1, ids: { coin: 0 } }, texture: { image: { getContext: vi.fn() } } };
    const systems = [
      { name: "data" }, { name: "fleet", atlas, update: vi.fn() }, ocean, { name: "sky", clock: {}, cover: 0, wind: 0 },
      { name: "weather", director: { state: {}, snap: vi.fn() }, update: vi.fn() }, { name: "season", update: vi.fn() },
      { name: "identity", system: { dresser: { complete: true }, flags: { flags: { count: 1 } } } },
    ];
    vi.stubGlobal("window", { __harbour: { systems, ready: new Set(systems), ctx, clock: {}, stop: vi.fn(), frame: vi.fn() }, __harbourStats: {} });
    vi.stubGlobal("document", { fonts: { ready: Promise.resolve() } });
    vi.stubGlobal("fetch", async (url) => url === "/asset-registry.json" ? Response.json({}) :
      new Response("image", { headers: { "content-type": "image/avif" } }));
    vi.stubGlobal("createImageBitmap", async () => ({ close: vi.fn() }));
    const { wake } = ocean;
    // the registered facade publishes none of the field's internals: reading them there is what broke every capture
    for (const key of ["hist", "liveRT", "count"]) expect(services.get("wake")).not.toHaveProperty(key);
    services.get("wake").stamp(0, 0, 3, 0, 4, 1);
    expect(wake.count).toBe(1);
    adapt(services);
    const run = () => freezeCapture({ elapsed: ELAPSED, epoch: EPOCH, band: "calm" }, vi.fn());
    return { ocean, wake, renderer, target, run, dispose: () => ocean.dispose(ctx) };
  }

  function expectReset({ wake, renderer, target }, targets) {
    for (const rt of targets) expect(renderer.cleared.get(rt), rt.texture.name).toEqual([0x000000, 0]);
    expect(renderer.cleared.size).toBe(targets.length);
    expect(wake.count).toBe(0);
    expect(renderer.state.target).toBe(target);
    expect(renderer.state.color.getHex()).toBe(0x336699);
    expect(renderer.state.alpha).toBe(1);
  }

  it.each(["low", "medium", "high"])("clears every %s wake target through the registered service", async (tier) => {
    const fixture = await capture(tier), { ocean, wake } = fixture;
    expect(wake.hist).toHaveLength(2);
    await expect(fixture.run()).resolves.toMatchObject({ elapsed: ELAPSED, oceanTime: ELAPSED });
    expectReset(fixture, [...wake.hist, wake.liveRT, ocean.wakeRibbons?.rt].filter(Boolean));
    fixture.dispose();
  });

  it.each(["low", "high"])("falls back to the ocean's own %s field when the service has no clear()", async (tier) => {
    const fixture = await capture(tier, (services) => services.set("wake", {})), { wake } = fixture;
    await fixture.run();
    expectReset(fixture, [...wake.hist, wake.liveRT].filter(Boolean));
    fixture.dispose();
  });

  it("refuses a capture when neither wake contract is present", async () => {
    const fixture = await capture("low", (services) => services.set("wake", {}));
    fixture.ocean.wake = { ...fixture.wake, hist: undefined };
    await expect(fixture.run()).rejects.toThrow("Golden wake contract changed");
    expect(fixture.renderer.state.alpha).toBe(1);
    fixture.ocean.wake = fixture.wake;
    fixture.dispose();
  });
});
