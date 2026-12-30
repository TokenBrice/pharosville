import * as THREE from "three";
import type { ServiceMap, Services } from "../engine/services";
import { describe, expect, it, vi } from "vitest";
import type { EngineContext, FrameState } from "../engine/types";
import type { Vec2 } from "../layout/types";
import { CivicSystem } from "../civic/civic-system";
import { civicFlows, workLevels } from "../civic/flows";
import { LifeSystem } from "../life/life-system";
import { SEA_STATES } from "../ocean/waves";
import { NEUTRAL_SEA, type Ambience } from "./ambience";
import { lampWaveUniforms } from "../lights/lamp-wave";
import { TITANS } from "../fleet/titans";
import { BEAM_LOOKAHEAD_SEC, DEATH_BONSHO_GAP_SEC, Feeder, weatherInputs, type FeederHooks, type FeederVisitState } from "./feed";
import { cueStatuses, FOLLOW_RADIUS } from "./feed";
import { ANNIVERSARY_MA_SEC } from "./engine/mix";
import { SHIP_CLASS_HZ } from "./engine/ui-foley";
import { DATA_CUE_CLAUSES } from "./legend";

const CAM = { minDistance: 90, maxDistance: 1150 };
const rect = (cx: number, cz: number, hx: number, hz: number): Vec2[] => [
  [cx - hx, cz - hz], [cx + hx, cz - hz], [cx + hx, cz + hz], [cx - hx, cz + hz],
];
const anniversaryDate = (): string => {
  const today = new Date();
  return `${today.getFullYear() - 2}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
};

function world(layout?: unknown, hooks?: FeederHooks, visit?: FeederVisitState) {
  const services = new Map<string, unknown>() as Services;
  const ctx = {
    services,
    rig: { distance: 100, target: { x: 0, y: 0, z: 0 }, camera: { position: { x: 0, y: 10, z: 10 }, matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } } },
    uniforms: { uNight: { value: 0 } }, timeOfDay: { hour: 12, clockHour: 12 },
  } as unknown as EngineContext;
  services.set("layout", (layout ?? { camera: CAM, civic: [{ kind: "mint", position: [0, 0, 0] }] }) as unknown as ServiceMap["layout"]);
  const set = vi.fn();
  const cancelBeam = vi.fn(), anniversary = vi.fn(), passing = vi.fn(), prepare = vi.fn(), thunder = vi.fn();
  const coveBell = vi.fn(), launchBell = vi.fn(), conch = vi.fn(), beamPass = vi.fn();
  const cameraGlide = vi.fn(), lampChime = vi.fn(), oneThird = vi.fn();
  const amb = {
    set, cancelBeam, anniversary, passing, prepare, thunder, coveBell, launchBell, conch, beamPass,
    cameraGlide, lampChime, oneThird, ac: { currentTime: 0 },
  } as unknown as Ambience;
  const feeder = new Feeder(ctx, amb, hooks, visit);
  return { services, feeder, set, ctx, amb, spies: { cancelBeam, anniversary, passing, prepare, thunder, coveBell, launchBell, conch, beamPass, cameraGlide, lampChime, oneThird } };
}

/** Put the listener (45% of the camera ray from target) exactly at (x, y, z) by collapsing target and camera. */
function place(ctx: EngineContext, x: number, y: number, z: number): void {
  const rig = ctx.rig as unknown as { target: { x: number; y: number; z: number }; camera: { position: { x: number; y: number; z: number } } };
  rig.target.x = x; rig.target.y = y; rig.target.z = z;
  rig.camera.position.x = x; rig.camera.position.y = y; rig.camera.position.z = z;
}

type TestMoment = { event: { id?: string; kind: string; coinId: string | null } };
function momentEvents(current: TestMoment | null = null) {
  let listener: ((m: TestMoment) => void) | null = null;
  const events = {
    current,
    onMoment(fn: (m: TestMoment) => void) {
      listener = fn;
      if (current) fn(current);
      return () => { listener = null; };
    },
  } as unknown as ServiceMap["events"];
  return { events, fire: (m: TestMoment) => listener!(m) };
}

function fakeNow(start: number, autoStep = 0) {
  let now = start;
  const spy = vi.spyOn(performance, "now").mockImplementation(() => (autoStep ? (now += autoStep) : now));
  return { get: () => now, add: (ms: number) => { now += ms; }, spy };
}

function age(feeder: Feeder, now = performance.now(), ms = 13_000): void {
  (feeder as unknown as { startedAt: number }).startedAt = now - ms;
}

describe("sound feed: independent sea and weather truth", () => {
  it("seeds live koi rings silently and consumes resets, repeats and suppressed rings without replay", () => {
    const { feeder, services, amb, ctx } = world();
    place(ctx, 0, 10, 0);
    const ripple = vi.fn();
    amb.triggerKoiRipple = ripple;
    const motion = { reduced: false };
    services.set("motion", motion as unknown as ServiceMap["motion"]);
    const tick = (at: number, ...births: number[]) => {
      (amb.ac as { currentTime: number }).currentTime = at;
      const koiRipples = births.map((t0) => ({ t0, x: 40, z: 0, pigment: 0 }));
      services.set("life", { koiRipples } as unknown as ServiceMap["life"]);
      feeder.feed(0);
    };
    // First defined list with live rings seeds silently without replaying.
    tick(0, 4, 2);
    tick(1, 4);
    expect(ripple).not.toHaveBeenCalled();
    tick(3, 18);
    expect(ripple).toHaveBeenCalledWith(0.5);
    tick(4);
    tick(9.49, 26);
    tick(10, 26);
    motion.reduced = true;
    tick(18, 34);
    motion.reduced = false;
    tick(19, 34);
    tick(20, 2);
    expect(ripple).toHaveBeenCalledTimes(1);
    tick(21, 11);
    expect(ripple).toHaveBeenCalledTimes(2);
    // An initially-empty list seeds at -Infinity so the first new ring after sound-on still sounds.
    const empty = world();
    const r2 = vi.fn();
    empty.amb.triggerKoiRipple = r2;
    (empty.amb.ac as { currentTime: number }).currentTime = 0;
    empty.services.set("life", { koiRipples: [] } as unknown as ServiceMap["life"]);
    empty.feeder.feed(0);
    (empty.amb.ac as { currentTime: number }).currentTime = 1;
    empty.services.set("life", { koiRipples: [{ t0: 5, x: 0, z: 0, pigment: 0 }] } as unknown as ServiceMap["life"]);
    empty.feeder.feed(0);
    expect(r2).toHaveBeenCalledTimes(1);
    empty.feeder.dispose();
    feeder.dispose();
  });

  it("feeds both idle attention tiers: 3–4 min and 10–20 min", () => {
    const { feeder } = world();
    expect(feeder.feed(0)).toMatchObject({ attention: 1, deepAttention: 1 });
    expect(feeder.feed(210)).toMatchObject({ attention: expect.closeTo(0.5, 9), deepAttention: 1 });
    expect(feeder.feed(900)).toMatchObject({ attention: 0, deepAttention: expect.closeTo(0.5, 9) });
    expect(feeder.feed(1200)).toMatchObject({ attention: 0, deepAttention: 0 });
    feeder.dispose();
  });

  it.each(SEA_STATES)("passes the eased sea vector for amplitude $amp at every DEWS band", (state) => {
    const { services, feeder, set } = world();
    services.set("model", { readings: { seaState: { step: SEA_STATES.indexOf(state) } }, truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } } } as unknown as ServiceMap["model"]);
    // Deliberately between targets: the sound must read the eased uniform, not reconstruct a step.
    const eased = { x: state.amp * 0.9, y: state.chop, z: state.caps * 0.8, w: state.bands };
    services.set("ocean", { shared: { uSea: { value: eased } } } as unknown as ServiceMap["ocean"]);
    for (let level = 0; level <= 4; level++) {
      services.set("weather", { state: { level, wind: level / 4 }, precip: { rain: level / 4 } } as unknown as ServiceMap["weather"]);
      const inputs = feeder.feed(0);
      expect(inputs).toMatchObject({ sea: Object.values(eased), seaAvailable: true, storm: level / 4, wind: level / 4, rain: level / 4 });
      expect(set).toHaveBeenLastCalledWith(inputs);
    }
    eased.x = 0.37;
    expect(feeder.feed(0).sea?.[0]).toBe(0.37);
    feeder.dispose();
  });

  it("neutralises stale, unavailable, missing and invalid sea inputs, then recovers", () => {
    const { services, feeder } = world();
    const model = { readings: { seaState: { step: 3 as number | null, stale: false } }, truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } } };
    const sea = { x: 0.85, y: 1, z: 1, w: 1.35 };
    services.set("model", model as unknown as ServiceMap["model"]);
    services.set("ocean", { shared: { uSea: { value: sea } } } as unknown as ServiceMap["ocean"]);
    expect(feeder.feed(0).seaAvailable).toBe(true);
    for (const state of ["stale", "unavailable"]) {
      model.truth.stablecoins.state = state;
      expect(feeder.feed(0)).toMatchObject({ seaAvailable: false, sea: NEUTRAL_SEA });
    }
    model.truth.stablecoins.state = "current";
    model.readings.seaState.stale = true;
    expect(feeder.feed(0)).toMatchObject({ seaAvailable: false, sea: NEUTRAL_SEA });
    model.readings.seaState.stale = false;
    model.readings.seaState.step = null;
    expect(feeder.feed(0).seaAvailable).toBe(false);
    model.readings.seaState.step = 3;
    sea.x = Number.NaN;
    expect(feeder.feed(0)).toMatchObject({ seaAvailable: false, sea: NEUTRAL_SEA });
    sea.x = 0.85;
    expect(feeder.feed(0).seaAvailable).toBe(true);
    services.delete("ocean");
    expect(feeder.feed(0).seaAvailable).toBe(false);
    services.set("ocean", { shared: { uSea: { value: sea } } } as unknown as ServiceMap["ocean"]);
    services.delete("model");
    expect(feeder.feed(0).seaAvailable).toBe(false);
    feeder.dispose();
  });
});

describe("sound feed: Mint availability", () => {
  it.each([
    ["fresh idle", { banked: false, mintRate: 0 }, true, 0],
    ["fresh active", { banked: false, mintRate: 0.7 }, true, 0.7],
    ["banked", { banked: true, mintRate: 0.7 }, false, 0.7],
    ["missing rate", { banked: false }, false, 0],
    ["invalid rate", { banked: false, mintRate: Number.NaN }, false, 0],
    ["missing service", undefined, false, 0],
  ])("%s", (_label, civic, mintAvailable, mintRate) => {
    const { services, feeder } = world();
    services.set("civic", civic as unknown as ServiceMap["civic"]);
    expect(feeder.feed(0)).toMatchObject({ mintAvailable, mintRate });
    feeder.dispose();
  });

  it("clears availability when the civic service or Mint disappears and restores it on return", () => {
    const { services, feeder } = world();
    const civic = { banked: false, mintRate: 0 };
    services.set("civic", civic as unknown as ServiceMap["civic"]);
    expect(feeder.feed(0).mintAvailable).toBe(true);
    services.delete("civic");
    expect(feeder.feed(0)).toMatchObject({ mintAvailable: false, mintRate: 0 });
    services.set("civic", civic as unknown as ServiceMap["civic"]);
    services.set("layout", { camera: { minDistance: 90, maxDistance: 1150 } } as unknown as ServiceMap["layout"]);
    expect(feeder.feed(0)).toMatchObject({ mintAvailable: false, mint: 0 });
    feeder.dispose();
  });
});

describe("sound feed: v3 archipelago coast and land", () => {
  it("gathers all 11 islands' land polygons (7 cove parts) and the Stroll Garden's lagoon hole", () => {
    const islands: unknown[] = [];
    const centers: Vec2[] = [];
    for (let i = 0; i < 8; i++) {
      const cx = -700 + i * 200, cz = 500;
      islands.push({ id: `island-${i}`, center: [cx, cz], land: [{ outer: rect(cx, cz, 25, 25), holes: [] }] });
      centers.push([cx, cz]);
    }
    islands.push({ id: "stroll-garden", center: [0, 0], land: [{ outer: rect(0, 0, 220, 220), holes: [rect(0, 0, 20, 20)] }] });
    islands.push({ id: "pharos-crag", center: [400, 0], land: [{ outer: rect(400, 0, 20, 20), holes: [] }] });
    const parts = Array.from({ length: 7 }, (_, i) => ({ outer: rect(800 + i * 100, -300, 20, 20), holes: [] }));
    islands.push({ id: "wreck-cove", center: [1100, -300], land: parts });
    expect(islands).toHaveLength(11);
    const { feeder, ctx } = world({ camera: CAM, islands });
    try {
      for (const [x, z] of centers) {
        place(ctx, x, 0, z);
        const inputs = feeder.feed(0);
        expect(inputs.land, `island at ${x}`).toBeGreaterThan(0.99);
        expect(inputs.shore, `island shore at ${x}`).toBeGreaterThan(0.99);
      }
      // The lagoon is water, but the nearest ocean shore is still 201 units away.
      place(ctx, 40, 0, 0);
      expect(feeder.feed(0).land).toBeGreaterThan(0.99);
      place(ctx, 19, 0, 0);
      const lagoon = feeder.feed(0);
      expect(lagoon.land).toBeLessThan(0.5);
      expect(lagoon.garden).toBe(1);
      expect(lagoon.shore).toBeCloseTo(150 ** 2 / (201 ** 2 + 1), 6);
      // every one of Wreck Cove's seven land parts is land
      for (let k = 0; k < 7; k++) {
        place(ctx, 800 + k * 100, 0, -300);
        const inputs = feeder.feed(0);
        expect(inputs.land, `cove part ${k}`).toBeGreaterThan(0.99);
        expect(inputs.shore, `cove part ${k}`).toBeGreaterThan(0.99);
      }
    } finally { feeder.dispose(); }
  });

  it("falls back to L.island.coast only when L.islands is absent", () => {
    const fallback = world({ camera: CAM, island: { coast: rect(0, 0, 30, 30) } });
    place(fallback.ctx, 0, 0, 0);
    expect(fallback.feeder.feed(0)).toMatchObject({ land: 1 });
    expect(fallback.feeder.feed(0).shore).toBeGreaterThan(0.99);
    fallback.feeder.dispose();

    const empty = world({ camera: CAM, islands: [], island: { coast: rect(0, 0, 30, 30) } });
    place(empty.ctx, 0, 0, 0);
    expect(empty.feeder.feed(0).land).toBeLessThan(0.5);
    empty.feeder.dispose();
  });
});

describe("sound feed: v3 landmarks and grounded trees", () => {
  it("feeds waterfalls from mistOrigin with bottom/top fallbacks, and picks the nearest", () => {
    const layout = {
      camera: CAM,
      waterfalls: [
        { id: "all", top: [0, 200, 0], bottom: [0, 0, 200], mistOrigin: [0, 0, 0], widthM: 4 },
        { id: "bottom", bottom: [400, 0, 0], widthM: 4 },
        { id: "top", top: [-400, 0, 0], widthM: 4 },
      ],
    };
    const { feeder, ctx } = world(layout);
    try {
      place(ctx, 0, 0, 0);
      let inputs = feeder.feed(0);
      expect(inputs.waterfall).toBeGreaterThan(0.99);
      expect(inputs.waterfallPan).toBeCloseTo(0, 5);
      place(ctx, 400, 0, 0);
      inputs = feeder.feed(0);
      expect(inputs.waterfall).toBeGreaterThan(0.99);
      place(ctx, -400, 0, 0);
      inputs = feeder.feed(0);
      expect(inputs.waterfall).toBeGreaterThan(0.99);
    } finally { feeder.dispose(); }
  });

  it("gathers the garden lagoon, reserve centroid, memorial arc and port monuments", () => {
    const layout = {
      camera: CAM,
      islands: [
        { id: "stroll-garden", center: [100, 0], land: [{ outer: rect(100, 0, 80, 80), holes: [rect(60, 0, 10, 10)] }] },
      ],
      zones: {
        wreckCove: {
          polygon: rect(-800, 0, 30, 30),
          slots: [],
          memorialArc: [{ rank: 1, position: [200, 2, 10], headingRad: 0 }, { rank: 2, position: [220, 2, 10], headingRad: 0 }],
        },
        reserveAnchorage: { polygon: rect(300, 0, 20, 20), slots: [] },
      },
      archipelago: { portMonuments: [{ position: [400, 5, 0] }, { position: [-600, 5, 0] }] },
    };
    const { feeder, ctx } = world(layout);
    try {
      // the lagoon hole centroid (60, 0), not the island centre (100, 0)
      place(ctx, 60, 0, 0);
      let inputs = feeder.feed(0);
      expect(inputs.garden).toBeGreaterThan(0.99);
      expect(inputs.gardenPan).toBeCloseTo(0, 5);
      place(ctx, 300, 0, 0);
      inputs = feeder.feed(0);
      expect(inputs.reserve).toBeGreaterThan(0.99);
      expect(inputs.reservePan).toBeCloseTo(0, 5);
      // the memorial arc centre (210, 10), not the cove polygon centroid (-800, 0)
      place(ctx, 210, 0, 10);
      inputs = feeder.feed(0);
      expect(inputs.cove).toBeGreaterThan(0.99);
      expect(inputs.covePan).toBeCloseTo(0, 5);
      // live port monuments
      place(ctx, 400, 0, 0);
      inputs = feeder.feed(0);
      expect(inputs.monument).toBeGreaterThan(0.99);
      place(ctx, -600, 0, 0);
      inputs = feeder.feed(0);
      expect(inputs.monument).toBeGreaterThan(0.99);
      place(ctx, 350, 0, 0);
      expect(feeder.feed(0).monumentPan).toBeGreaterThan(0.3);
    } finally { feeder.dispose(); }
  });

  it("falls back to the cove centroid when no memorial arc is authored", () => {
    const { feeder, ctx } = world({ camera: CAM, zones: { wreckCove: { polygon: rect(-800, 0, 30, 30), slots: [] } } });
    try {
      place(ctx, -800, 0, 0);
      const inputs = feeder.feed(0);
      expect(inputs.cove).toBeGreaterThan(0.99);
      expect(inputs.covePan).toBeCloseTo(0, 5);
    } finally { feeder.dispose(); }
  });

  it("grounds trees on the garden and forested islands, never on the crag/cove or a 0.6 * land fake", () => {
    const layout = {
      camera: CAM,
      islands: [
        { id: "stroll-garden", center: [-600, 0], land: [{ outer: rect(-600, 0, 40, 40), holes: [] }] },
        { id: "island-base", center: [600, 0], land: [{ outer: rect(600, 0, 40, 40), holes: [] }] },
        { id: "pharos-crag", center: [0, 300], land: [{ outer: rect(0, 300, 20, 20), holes: [] }] },
        { id: "wreck-cove", center: [0, -400], land: [{ outer: rect(0, -400, 20, 20), holes: [] }] },
      ],
    };
    const { feeder, ctx } = world(layout);
    try {
      place(ctx, -600, 0, 0);
      expect(feeder.feed(0).trees).toBeGreaterThan(0.99);
      place(ctx, 600, 0, 0);
      expect(feeder.feed(0).trees).toBeGreaterThan(0.99);
      // on the bare crag and the cove: land, but almost no tree source (never 0.6 * land)
      place(ctx, 0, 0, 300);
      const crag = feeder.feed(0);
      expect(crag.land).toBeGreaterThan(0.99);
      expect(crag.trees).toBeLessThan(0.1);
      place(ctx, 0, 0, -400);
      const cove = feeder.feed(0);
      expect(cove.land).toBeGreaterThan(0.99);
      expect(cove.trees).toBeLessThan(0.1);
      place(ctx, 550, 0, 0);
      expect(feeder.feed(0).treesPan).toBeGreaterThan(0.3);
    } finally { feeder.dispose(); }
  });

  it("anchors multi-part island trees at the centroid of the largest land part, not the raw island center", () => {
    const layout = {
      camera: CAM,
      islands: [
        {
          id: "island-tron", center: [-700, 200],
          land: [
            { outer: rect(-700, 200, 12, 12), holes: [] },
            { outer: rect(200, -40, 60, 40), holes: [] },
            { outer: rect(-300, 120, 8, 8), holes: [] },
          ],
        },
        {
          id: "island-base", center: [600, 600],
          land: [
            { outer: rect(600, 600, 10, 10), holes: [] },
            { outer: rect(-300, -400, 50, 30), holes: [] },
          ],
        },
      ],
    };
    const { feeder, ctx } = world(layout);
    try {
      // the largest part's area centroid (200, -40), not the raw center (-700, 200) or a small part
      place(ctx, 200, 0, -40);
      let inputs = feeder.feed(0);
      expect(inputs.trees).toBeGreaterThan(0.99);
      expect(inputs.treesPan).toBeCloseTo(0, 5);
      // raw centers sit in open water: almost no tree voice there
      place(ctx, -700, 0, 200);
      expect(feeder.feed(0).trees).toBeLessThan(0.1);
      place(ctx, 600, 0, 600);
      expect(feeder.feed(0).trees).toBeLessThan(0.1);
      // the second island's largest part centroid (-300, -400)
      place(ctx, -300, 0, -400);
      inputs = feeder.feed(0);
      expect(inputs.trees).toBeGreaterThan(0.99);
      expect(inputs.treesPan).toBeCloseTo(0, 5);
    } finally { feeder.dispose(); }
  });
});

describe("sound feed: the Pharos fire truth", () => {
  it("tracks the live lighthouse lanternPosition, not the layout's fixed height", () => {
    const { services, feeder, ctx } = world({ camera: CAM, pharos: { position: [0, 0, 0], rotationY: 0 } });
    const lighthouse = { lanternPosition: { x: 100, y: 50, z: 0 }, lit: true };
    services.set("lighthouse", lighthouse as unknown as ServiceMap["lighthouse"]);
    services.set("readings", { psi: { lit: true, reach: 0.5 }, fog: 0 } as unknown as ServiceMap["readings"]);
    try {
      place(ctx, 100, 50, 0);
      expect(feeder.feed(0).fire).toBeGreaterThan(0.99);
      lighthouse.lanternPosition.x = 300;
      place(ctx, 300, 50, 0);
      expect(feeder.feed(0).fire).toBeGreaterThan(0.99);
    } finally { feeder.dispose(); }
  });

  it("strictly gates fire on psiLit and fog < 0.85, and exposes psiLit", () => {
    const { services, feeder, ctx } = world({ camera: CAM, pharos: { position: [0, 0, 0], rotationY: 0 } });
    const lighthouse = { lanternPosition: { x: 0, y: 82, z: 0 }, lit: true };
    const readings = { psi: { lit: true, reach: 0.5 }, fog: 0 };
    services.set("lighthouse", lighthouse as unknown as ServiceMap["lighthouse"]);
    services.set("readings", readings as unknown as ServiceMap["readings"]);
    place(ctx, 0, 82, 0);
    try {
      expect(feeder.feed(0)).toMatchObject({ psiLit: true });
      expect(feeder.feed(0).fire).toBeGreaterThan(0.99);
      readings.psi.lit = false;
      expect(feeder.feed(0)).toMatchObject({ psiLit: false, fire: 0 });
      readings.psi.lit = true; lighthouse.lit = false;
      expect(feeder.feed(0)).toMatchObject({ psiLit: false, fire: 0 });
      lighthouse.lit = true; readings.fog = 0.85;
      expect(feeder.feed(0).fire).toBe(0);
      readings.fog = 0.84;
      expect(feeder.feed(0).fire).toBeGreaterThan(0);
      services.delete("readings");
      expect(feeder.feed(0)).toMatchObject({ psiLit: false, fire: 0 });
    } finally { feeder.dispose(); }
  });

  it("falls back to the layout pharos lantern when the lighthouse service is absent", () => {
    const { services, feeder, ctx } = world({ camera: CAM, pharos: { position: [0, 0, 0], rotationY: 0 } });
    services.set("readings", { psi: { lit: true, reach: 0.5 }, fog: 0 } as unknown as ServiceMap["readings"]);
    place(ctx, 0, 82, 0);
    try {
      expect(feeder.feed(0)).toMatchObject({ psiLit: true });
      expect(feeder.feed(0).fire).toBeGreaterThan(0.99);
    } finally { feeder.dispose(); }
  });

  it("scales fire smoothly with litLevel and stale fog while keeping the strict gate", () => {
    const { services, feeder, ctx } = world({ camera: CAM, pharos: { position: [0, 0, 0], rotationY: 0 } });
    const lighthouse = { lanternPosition: { x: 0, y: 82, z: 0 }, lit: true, litLevel: 1 };
    const readings = { psi: { lit: true, reach: 0.5 }, fog: 0 };
    services.set("lighthouse", lighthouse as unknown as ServiceMap["lighthouse"]);
    services.set("readings", readings as unknown as ServiceMap["readings"]);
    place(ctx, 0, 82, 0);
    try {
      const clear = feeder.feed(0).fire ?? 0;
      expect(clear).toBeGreaterThan(0.99);
      readings.fog = 0.7;
      const fading = feeder.feed(0).fire ?? 0;
      expect(fading).toBeGreaterThan(0);
      expect(fading).toBeLessThan(clear);
      readings.fog = 0;
      lighthouse.litLevel = 0.5;
      expect(feeder.feed(0).fire).toBeCloseTo(0.5 * clear, 5);
      lighthouse.litLevel = 1;
      readings.fog = 0.85;
      expect(feeder.feed(0).fire).toBe(0);
    } finally { feeder.dispose(); }
  });
});

describe("sound feed: displayed civic levels and plot gating", () => {
  const civicLayout = {
    camera: CAM,
    civic: [
      { kind: "mint", position: [100, 10, 0] },
      { kind: "burn", position: [-100, 10, 0] },
      { kind: "shipyard", position: [0, 10, 0] },
    ],
  };
  const plots = (...kinds: string[]) => new Map(kinds.map((kind, i) => [`p${i}`, { kind }]));

  it("reads the displayed work levels before the raw activities", () => {
    const { services, feeder, ctx } = world(civicLayout);
    services.set("civic", {
      banked: false, mintRate: 0.1, burnRate: 0.2, levels: { mint: 0.85, burn: 0.65 },
      plots: plots("mint", "burn", "shipyard"), yard: { coins: [], hullPosition: () => null },
    } as unknown as ServiceMap["civic"]);
    place(ctx, 0, 10, 0);
    try {
      const inputs = feeder.feed(0);
      expect(inputs).toMatchObject({ mintRate: 0.85, burnRate: 0.65, mintAvailable: true });
      expect(inputs.ship).toBeGreaterThan(0.99);
    } finally { feeder.dispose(); }
  });

  it("gates mintAvailable, burnRate and ship on the exposed plot map (including an empty one)", () => {
    const { services, feeder, ctx } = world(civicLayout);
    place(ctx, 0, 10, 0);
    try {
      services.set("civic", {
        banked: false, mintRate: 0.9, burnRate: 0.8, levels: { mint: 0.9, burn: 0.8 },
        plots: plots("customs"), yard: undefined,
      } as unknown as ServiceMap["civic"]);
      expect(feeder.feed(0)).toMatchObject({ mintAvailable: false, burnRate: 0, ship: 0 });

      services.set("civic", {
        banked: false, mintRate: 0.9, burnRate: 0.8, levels: { mint: 0.9, burn: 0.8 },
        plots: plots("mint"), yard: undefined,
      } as unknown as ServiceMap["civic"]);
      expect(feeder.feed(0)).toMatchObject({ mintAvailable: true, burnRate: 0, ship: 0 });

      services.set("civic", {
        banked: false, mintRate: 0.9, burnRate: 0.8, levels: { mint: 0.9, burn: 0.8 },
        plots: plots("burn"), yard: undefined,
      } as unknown as ServiceMap["civic"]);
      expect(feeder.feed(0)).toMatchObject({ mintAvailable: false, burnRate: 0.8, ship: 0 });

      services.set("civic", {
        banked: false, mintRate: 0.9, burnRate: 0.8, plots: new Map(), yard: undefined,
      } as unknown as ServiceMap["civic"]);
      expect(feeder.feed(0)).toMatchObject({ mintAvailable: false, burnRate: 0, ship: 0 });
    } finally { feeder.dispose(); }
  });

  it("gates ship on civic.yard once plots are exposed, while legacy stubs keep layout presence", () => {
    const { services, feeder, ctx } = world(civicLayout);
    place(ctx, 0, 10, 0);
    try {
      const civic: Record<string, unknown> = {
        banked: false, mintRate: 0.5, burnRate: 0.5,
        plots: plots("mint", "burn", "shipyard"),
      };
      services.set("civic", civic as unknown as ServiceMap["civic"]);
      expect(feeder.feed(0).ship).toBe(0);
      civic.yard = { coins: [], hullPosition: () => null };
      expect(feeder.feed(0).ship).toBeGreaterThan(0.99);

      services.set("civic", { banked: false, mintRate: 0.5, burnRate: 0.5 } as unknown as ServiceMap["civic"]);
      expect(feeder.feed(0).ship).toBeGreaterThan(0.99);
    } finally { feeder.dispose(); }
  });
});

describe("sound feed: explicit weather and truth flags", () => {
  it("prefers windNow, and exposes dewsKnown, recovery, precipGate, pegCurrent, seaAvailable and psiLit", () => {
    const { services, feeder } = world();
    services.set("life", { wind: 0.42 } as unknown as ServiceMap["life"]);
    try {
      let inputs = feeder.feed(0);
      expect(inputs).toMatchObject({
        wind: 0.42, dewsKnown: false, recovery: false, precipGate: 0, pegCurrent: false, seaAvailable: false, psiLit: false,
      });
      services.set("model", {
        readings: { seaState: { step: 2, stale: false } }, truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } },
      } as unknown as ServiceMap["model"]);
      services.set("ocean", { shared: { uSea: { value: { x: 0.4, y: 0.5, z: 0.2, w: 0.6 } } } } as unknown as ServiceMap["ocean"]);
      services.set("weather", {
        state: { level: 1, wind: 0.2, windNow: 0.77, recovery: { fromBand: "WARNING", atSec: 100 } },
        recoveryLine: "Recovered from Warning just now",
        precip: { rain: 0.15, snow: 0 },
      } as unknown as ServiceMap["weather"]);
      inputs = feeder.feed(0);
      expect(inputs).toMatchObject({ wind: 0.77, dewsKnown: true, recovery: true, pegCurrent: true, seaAvailable: true });
      expect(inputs.precipGate).toBeCloseTo(0.5, 6);
      services.set("weather", {
        state: { level: null, wind: 0.2, recovery: null }, precip: { rain: 0.5, snow: 0 },
      } as unknown as ServiceMap["weather"]);
      inputs = feeder.feed(0);
      expect(inputs).toMatchObject({ wind: 0.2, dewsKnown: false, recovery: false, precipGate: 1 });
      services.set("weather", { state: { level: 1 } } as unknown as ServiceMap["weather"]);
      expect(feeder.feed(0).wind).toBe(0.42);
      const truth = (services.get("model") as { truth: { stablecoins: { state: string }; pegSummary: { state: string } } }).truth;
      truth.stablecoins.state = "stale";
      expect(feeder.feed(0)).toMatchObject({ pegCurrent: false, seaAvailable: false });
      // the peg reading itself must be current too (dispatch.ts liveFeed): the fleet alone does not vouch for it
      truth.stablecoins.state = "current"; truth.pegSummary.state = "stale";
      expect(feeder.feed(0)).toMatchObject({ pegCurrent: false, seaAvailable: false });
    } finally { feeder.dispose(); }
  });

  it("clears recovery when the 210 s recoveryLine expires or a new storm rises", () => {
    const { services, feeder } = world();
    const line = "Recovered from Warning just now";
    try {
      services.set("weather", {
        state: { level: 0.8, recovery: { fromBand: "WARNING", atSec: 10 } }, recoveryLine: line,
      } as unknown as ServiceMap["weather"]);
      expect(feeder.feed(0).recovery).toBe(true);
      // expired window while state.recovery still lingers
      services.set("weather", {
        state: { level: 0.8, recovery: { fromBand: "WARNING", atSec: 10 } }, recoveryLine: null,
      } as unknown as ServiceMap["weather"]);
      expect(feeder.feed(0).recovery).toBe(false);
      // a new storm (level > 1.5) rises during the line's window
      services.set("weather", {
        state: { level: 2, recovery: { fromBand: "WARNING", atSec: 10 } }, recoveryLine: line,
      } as unknown as ServiceMap["weather"]);
      expect(feeder.feed(0).recovery).toBe(false);
      services.set("weather", { state: { level: 1.5 }, recoveryLine: line } as unknown as ServiceMap["weather"]);
      expect(feeder.feed(0).recovery).toBe(true);
      services.set("weather", { state: { level: null }, recoveryLine: line } as unknown as ServiceMap["weather"]);
      expect(feeder.feed(0).recovery).toBe(true);
    } finally { feeder.dispose(); }
  });
});

describe("sound feed: the music's truth (true staleness, the foreseen beam, a calm PSI)", () => {
  it("reads stale only from the fog (≥ 0.35) or stale truth, never from data not loaded yet", () => {
    const { services, feeder, set } = world();
    try {
      // first boot: nothing loaded — awaiting readings, not stale
      expect(feeder.feed(0)).toMatchObject({ stale: false, dewsKnown: false, psiLit: false, seaAvailable: false, pegCurrent: false });
      const readings = { psi: { lit: true, reach: 0.5, band: "STEADY" }, fog: 0.34 };
      services.set("readings", readings as unknown as ServiceMap["readings"]);
      expect(feeder.feed(0).stale).toBe(false);
      readings.fog = 0.35;
      expect(feeder.feed(0).stale).toBe(true);
      readings.fog = 0;
      const model = { truth: { stablecoins: { state: "unknown" } } };
      services.set("model", model as unknown as ServiceMap["model"]);
      expect(feeder.feed(0).stale).toBe(false);
      model.truth.stablecoins.state = "stale";
      expect(feeder.feed(0).stale).toBe(true);
      expect(set.mock.calls.at(-1)![0]).toMatchObject({ stale: true });
    } finally { feeder.dispose(); }
  });

  it("calls the PSI calm only when lit, in BEDROCK or STEADY, and motion is not reduced", () => {
    const { services, feeder } = world();
    const readings = { psi: { lit: true, reach: 0.5, band: "BEDROCK" as string | null }, fog: 0 };
    const motion = { reduced: false };
    services.set("readings", readings as unknown as ServiceMap["readings"]);
    services.set("motion", motion as unknown as ServiceMap["motion"]);
    const clock = fakeNow(1000, 250);
    try {
      feeder.feed(0);                                                          // the first pose seeds the camera's speed
      expect(feeder.feed(0).calmPsi).toBe(true);
      readings.psi.band = "STEADY";
      expect(feeder.feed(0).calmPsi).toBe(true);
      readings.psi.band = "TREMOR";
      expect(feeder.feed(0).calmPsi).toBe(false);
      readings.psi.band = null;
      expect(feeder.feed(0).calmPsi).toBe(false);
      readings.psi.band = "STEADY"; readings.psi.lit = false;
      expect(feeder.feed(0).calmPsi).toBe(false);
      readings.psi.lit = true; motion.reduced = true;
      expect(feeder.feed(0).calmPsi).toBe(false);
    } finally { clock.spy.mockRestore(); feeder.dispose(); }
  });

  it("passes the foreseen beam crossing when it is still ahead of the audio clock, else null", () => {
    const { feeder, set } = world();
    const f = feeder as unknown as { beamAt: number; beam: () => void };
    let next = -Infinity;
    vi.spyOn(f, "beam").mockImplementation(() => { f.beamAt = next; });
    try {
      expect(feeder.feed(0).nextBeamAt).toBeNull();
      next = 3.25;
      expect(feeder.feed(0).nextBeamAt).toBe(3.25);
      expect(set.mock.calls.at(-1)![0]).toMatchObject({ nextBeamAt: 3.25 });
      next = 0;                                                              // the clock is at 0: already crossed
      expect(feeder.feed(0).nextBeamAt).toBeNull();
      next = Number.NaN;
      expect(feeder.feed(0).nextBeamAt).toBeNull();
    } finally { feeder.dispose(); }
  });
});

describe("sound feed: Wreck Cove's anniversary bell follows the live lanterns", () => {
  it("rings 1:1 with LifeService.toro, and only filters model wrecks by live ids in the fallback", () => {
    try {
      // toro present and lit: rings even without any model wrecks
      let w = world();
      age(w.feeder);
      w.services.set("life", { toro: { count: 2, clock: 1, checked: true } } as unknown as ServiceMap["life"]);
      w.feeder.feed(0);
      expect(w.spies.anniversary).toHaveBeenCalledTimes(1);
      w.feeder.feed(0);
      expect(w.spies.anniversary).toHaveBeenCalledTimes(1);
      w.feeder.dispose();

      // toro present and dark: silent even when a dead wreck's anniversary is in the model
      w = world();
      age(w.feeder);
      w.services.set("life", { toro: { count: 0, clock: 1, checked: true } } as unknown as ServiceMap["life"]);
      w.services.set("model", { boats: [], readings: { wrecks: [{ id: "gone", deathDate: anniversaryDate() }] } } as unknown as ServiceMap["model"]);
      w.feeder.feed(0);
      expect(w.spies.anniversary).not.toHaveBeenCalled();
      w.feeder.dispose();

      // fallback (no toro): a dead wreck's anniversary rings
      w = world();
      age(w.feeder);
      w.services.set("model", { boats: [], readings: { wrecks: [{ id: "gone", deathDate: anniversaryDate() }] } } as unknown as ServiceMap["model"]);
      w.feeder.feed(0);
      expect(w.spies.anniversary).toHaveBeenCalledTimes(1);
      w.feeder.dispose();

      // fallback filters out wrecks whose id is still a live boat
      w = world();
      age(w.feeder);
      w.services.set("model", { boats: [{ id: "gone" }], readings: { wrecks: [{ id: "gone", deathDate: anniversaryDate() }] } } as unknown as ServiceMap["model"]);
      w.feeder.feed(0);
      expect(w.spies.anniversary).not.toHaveBeenCalled();
      w.feeder.dispose();
    } finally { /* feeders disposed per case */ }
  });

  it("waits for toro.checked and stays armed while dark, ringing once a later clock bump brings lanterns", () => {
    const { services, feeder, spies } = world();
    age(feeder);
    const toro = { count: 0, clock: 0, checked: false };
    services.set("life", { toro } as unknown as ServiceMap["life"]);
    try {
      // 12 s already passed, but the model read has not landed yet
      feeder.feed(0);
      expect(spies.anniversary).not.toHaveBeenCalled();
      // an unchecked count is not truth yet
      toro.count = 3;
      feeder.feed(0);
      expect(spies.anniversary).not.toHaveBeenCalled();
      // first checked read is dark: keep watching (never latch rang)
      toro.count = 0; toro.clock = 1; toro.checked = true;
      feeder.feed(0);
      expect(spies.anniversary).not.toHaveBeenCalled();
      // a later recheck bumps the clock and brings the anniversary lanterns
      toro.count = 3; toro.clock = 2;
      feeder.feed(0);
      expect(spies.anniversary).toHaveBeenCalledTimes(1);
      feeder.feed(0);
      expect(spies.anniversary).toHaveBeenCalledTimes(1);
    } finally { feeder.dispose(); }
  });
});

describe("sound feed: late subscriber and passing hulls", () => {
  it("does not replay the moment already on stage when subscribing to events late", () => {
    const { services, feeder, spies } = world();
    const { events, fire } = momentEvents({ event: { id: "m1", kind: "death", coinId: "gone" } });
    services.set("events", events);
    try {
      feeder.feed(0);
      expect(spies.coveBell).not.toHaveBeenCalled();
      fire({ event: { id: "m2", kind: "death", coinId: "gone" } });
      expect(spies.coveBell).toHaveBeenCalledTimes(1);
    } finally { feeder.dispose(); }
  });

  function withSim(ids?: string[], n = ids?.length ?? 1) {
    const w = world();
    place(w.ctx, 0, 0, 0);
    const pose: { count: number; ids?: string[]; position: Float32Array; heading: Float32Array; speed: Float32Array; phase: Uint8Array } = {
      count: n, ...(ids ? { ids } : {}),
      position: new Float32Array(n * 3), heading: new Float32Array(n), speed: new Float32Array(n), phase: new Uint8Array(n),
    };
    w.services.set("sim", { pose } as unknown as ServiceMap["sim"]);
    return { ...w, pose };
  }

  it("seeds newly seen hulls at their current distance: already inside PASS_RADIUS never falsely passes", () => {
    const { feeder, spies, pose } = withSim(["a"]);
    pose.phase[0] = 2; pose.speed[0] = 2;
    try {
      pose.position[0] = 30;
      feeder.feed(0);
      expect(spies.passing).not.toHaveBeenCalled();
      expect(spies.prepare).toHaveBeenCalledWith("swish");
      pose.position[0] = 100;
      feeder.feed(0);
      expect(spies.passing).not.toHaveBeenCalled();
      pose.position[0] = 30;
      feeder.feed(0);
      expect(spies.passing).toHaveBeenCalledTimes(1);
    } finally { feeder.dispose(); }
  });

  it("keys hull distances by id (so a roster change at the same index is not a crossing)", () => {
    const { feeder, spies, pose } = withSim(["a"]);
    pose.phase[0] = 2; pose.speed[0] = 2;
    try {
      pose.position[0] = 100;
      feeder.feed(0);
      pose.ids = ["b"];
      pose.position[0] = 30;
      feeder.feed(0);
      expect(spies.passing).not.toHaveBeenCalled();
      pose.position[0] = 100;
      feeder.feed(0);
      pose.position[0] = 30;
      feeder.feed(0);
      expect(spies.passing).toHaveBeenCalledTimes(1);
    } finally { feeder.dispose(); }
  });

  it("uses index keys when pose ids are absent", () => {
    const { feeder, spies, pose } = withSim();
    pose.phase[0] = 2; pose.speed[0] = 2;
    try {
      pose.position[0] = 100;
      feeder.feed(0);
      pose.position[0] = 30;
      feeder.feed(0);
      expect(spies.passing).toHaveBeenCalledTimes(1);
    } finally { feeder.dispose(); }
  });

  it("prunes hulls that leave the pose, so their return seeds a fresh distance instead of a false crossing", () => {
    const { feeder, spies, pose } = withSim(["a", "b"]);
    pose.phase[0] = 2; pose.speed[0] = 2;
    pose.phase[1] = 2; pose.speed[1] = 2;
    const maps = feeder as unknown as { passD: Map<string, number>; passGenMap: Map<string, number> };
    try {
      // seed both hulls outside the passing radius
      pose.position[0] = 100; pose.position[3] = 100;
      feeder.feed(0);
      expect(spies.passing).not.toHaveBeenCalled();
      expect(maps.passD.size).toBe(2);
      // b leaves the pose: its cached distance and generation are pruned in place
      pose.count = 1;
      feeder.feed(0);
      feeder.feed(0);
      expect(maps.passD.has("b")).toBe(false);
      expect(maps.passGenMap.has("b")).toBe(false);
      expect(maps.passD.size).toBe(1);
      expect(spies.passing).not.toHaveBeenCalled();
      // b returns already inside PASS_RADIUS: seeded anew, never a false crossing from its old 100 m reading
      pose.count = 2; pose.position[3] = 30;
      feeder.feed(0);
      feeder.feed(0);
      expect(spies.passing).not.toHaveBeenCalled();
      // after an outside reading it crosses genuinely once
      pose.position[3] = 100;
      feeder.feed(0);
      expect(spies.passing).not.toHaveBeenCalled();
      pose.position[3] = 30;
      feeder.feed(0);
      expect(spies.passing).toHaveBeenCalledTimes(1);
    } finally { feeder.dispose(); }
  });
});

describe("sound feed: reduced-motion guards", () => {
  it("suppresses front thunder and its rumble preparation under reduced motion, resuming when cleared", () => {
    const { services, feeder, spies } = world();
    const motion = { reduced: true };
    services.set("motion", motion as unknown as ServiceMap["motion"]);
    services.set("weather", {
      state: { level: 3, front: { from: 1, to: 3, progress: 0.25 } },
    } as unknown as ServiceMap["weather"]);
    try {
      feeder.feed(0);
      expect(spies.thunder).not.toHaveBeenCalled();
      expect(spies.prepare).not.toHaveBeenCalled();
      motion.reduced = false;
      feeder.feed(0);
      expect(spies.thunder).toHaveBeenCalledTimes(1);
      expect(spies.prepare).toHaveBeenCalledWith("rumble");
    } finally { feeder.dispose(); }
  });

  it("suppresses staged moment sounds under reduced motion", () => {
    const { services, feeder, spies } = world();
    const motion = { reduced: true };
    services.set("motion", motion as unknown as ServiceMap["motion"]);
    const { events, fire } = momentEvents();
    services.set("events", events);
    try {
      feeder.feed(0);
      fire({ event: { kind: "death", coinId: "gone" } });
      expect(spies.coveBell).not.toHaveBeenCalled();
      motion.reduced = false;
      feeder.feed(0);
      fire({ event: { kind: "death", coinId: "gone" } });
      expect(spies.coveBell).toHaveBeenCalledTimes(1);
    } finally { feeder.dispose(); }
  });
});

describe("sound feed: Phase 3B rituals", () => {
  it("calls the PSI calm only while the camera is still (camSpeed < 2 m/s)", () => {
    const { services, feeder, ctx } = world();
    services.set("readings", { psi: { lit: true, reach: 0.5, band: "BEDROCK" }, fog: 0 } as unknown as ServiceMap["readings"]);
    services.set("motion", { reduced: false } as unknown as ServiceMap["motion"]);
    const clock = fakeNow(1000);
    try {
      expect(feeder.feed(0).calmPsi).toBe(false);                              // no earlier pose: speed unknown, not still
      clock.add(250);
      expect(feeder.feed(0).calmPsi).toBe(true);
      clock.add(250);
      ctx.rig.camera.position.x = 10;                                          // 40 m/s: moving
      expect(feeder.feed(0).calmPsi).toBe(false);
      clock.add(250);
      expect(feeder.feed(0).calmPsi).toBe(true);                               // stopped
      clock.add(250);
      ctx.rig.camera.position.x = 10.25;                                       // 1 m/s: still calm
      expect(feeder.feed(0).calmPsi).toBe(true);
      clock.add(5000);                                                         // a long pause: speed unknown again
      expect(feeder.feed(0).calmPsi).toBe(false);
      clock.add(250);
      expect(feeder.feed(0).calmPsi).toBe(true);
    } finally { clock.spy.mockRestore(); feeder.dispose(); }
  });

  it.each([1, -1])("foresees a crossing 6 s ahead for Awakening and kyū without booking a breath (direction %i)", (direction) => {
    const { services, feeder, amb, spies } = world();
    const clock = amb.ac as { currentTime: number };
    services.set("readings", { psi: { lit: true, reach: 0.8 }, fog: 0 } as unknown as ServiceMap["readings"]);
    services.set("lighthouse", {
      lanternPosition: { x: 0, y: 80, z: 0 }, lit: true,
      sweepAngle: () => direction * (clock.currentTime - 13) * 0.25,
    } as unknown as ServiceMap["lighthouse"]);
    try {
      expect(BEAM_LOOKAHEAD_SEC).toBe(12);
      for (let tick = 0; tick <= 28; tick++) {
        clock.currentTime = tick / 4;
        const next = feeder.feed(0).nextBeamAt;
        if (clock.currentTime < 1) expect(next).toBeNull();
        else expect(next).toBeCloseTo(13, 6);
      }
      expect(spies.beamPass).not.toHaveBeenCalled();
    } finally { feeder.dispose(); }
  });

  it("schedules a breath only within 0.5 s, and reports null when held, unlit or reduced", () => {
    const { services, feeder, amb, spies } = world();
    const lh = { lanternPosition: { x: 0, y: 80, z: 0 }, lit: true, sweepAngle: () => angle };
    const readings = { psi: { lit: true, reach: 0.8 } as { lit: boolean; reach: number }, fog: 0 };
    let angle = -1.5;
    services.set("lighthouse", lh as unknown as ServiceMap["lighthouse"]);
    services.set("readings", readings as unknown as ServiceMap["readings"]);
    services.set("beam", { reach: () => 0.8 } as unknown as ServiceMap["beam"]);
    const at = (t: number, a: number) => {
      angle = a; (amb as unknown as { ac: { currentTime: number } }).ac.currentTime = t;
      return feeder.feed(0);
    };
    try {
      expect(at(10, -1.5).nextBeamAt).toBeNull();
      expect(at(10.25, -1.25).nextBeamAt).toBeCloseTo(11.5, 6);                // the second reading already times the turn
      expect(at(10.5, -1.0).nextBeamAt).toBeCloseTo(11.5, 6);
      expect(at(10.75, -0.75).nextBeamAt).toBeCloseTo(11.5, 6);
      expect(spies.beamPass).not.toHaveBeenCalled();                           // BEAM_AHEAD 0.5 still gates scheduling
      expect(at(11.0, -0.5).nextBeamAt).toBeCloseTo(11.5, 6);
      expect(spies.beamPass).toHaveBeenCalledTimes(1);
      expect(spies.beamPass.mock.calls[0]![3]).toBeCloseTo(11.5, 6);
      // held beam: null
      expect(at(11.25, -0.5).nextBeamAt).toBeNull();
      // reduced motion: null
      services.set("motion", { reduced: true } as unknown as ServiceMap["motion"]);
      expect(at(11.5, -0.5).nextBeamAt).toBeNull();
      services.set("motion", { reduced: false } as unknown as ServiceMap["motion"]);
      // a held beam that turns again locks on at the next reading, not one later
      expect(at(11.75, -0.5).nextBeamAt).toBeNull();
      expect(at(12, -0.25).nextBeamAt).toBeCloseTo(12.25, 6);
      // unlit PSI lamp: null
      readings.psi.lit = false;
      expect(at(12.25, 0).nextBeamAt).toBeNull();
    } finally { feeder.dispose(); }
  });

  it("latches the One Third to the recovery rising edge: the first reading seeds it and never fires on load", () => {
    const onRecovery = vi.fn();
    const { services, feeder, spies, ctx } = world(undefined, { onRecovery });
    const line = "Recovered from Warning just now";
    try {
      services.set("weather", { state: { level: 0.8 }, recoveryLine: line } as unknown as ServiceMap["weather"]);
      expect(feeder.feed(0).recovery).toBe(true);                              // already recovered on page load
      expect(onRecovery).not.toHaveBeenCalled();
      feeder.feed(0);
      expect(onRecovery).not.toHaveBeenCalled();
      services.set("weather", { state: { level: 0 }, recoveryLine: null } as unknown as ServiceMap["weather"]);
      expect(feeder.feed(0).recovery).toBe(false);
      services.set("weather", { state: { level: 0.8 }, recoveryLine: line } as unknown as ServiceMap["weather"]);
      expect(feeder.feed(0).recovery).toBe(true);
      expect(onRecovery).toHaveBeenCalledTimes(1);
      feeder.feed(0);
      expect(onRecovery).toHaveBeenCalledTimes(1);
      // a second recovery edge fires again, at night too
      services.set("weather", { state: { level: 0 }, recoveryLine: null } as unknown as ServiceMap["weather"]);
      feeder.feed(0);
      ctx.uniforms.uNight.value = 1;
      services.set("weather", { state: { level: 0.8 }, recoveryLine: line } as unknown as ServiceMap["weather"]);
      feeder.feed(0);
      expect(onRecovery).toHaveBeenCalledTimes(2);
      expect(spies.oneThird).not.toHaveBeenCalled();
    } finally { feeder.dispose(); }

    // without a controller hook the ambience's own oneThird answers
    const plain = world();
    try {
      plain.services.set("weather", { state: { level: 0 }, recoveryLine: null } as unknown as ServiceMap["weather"]);
      plain.feeder.feed(0);
      plain.services.set("weather", { state: { level: 0.8 }, recoveryLine: line } as unknown as ServiceMap["weather"]);
      plain.feeder.feed(0);
      expect(plain.spies.oneThird).toHaveBeenCalledTimes(1);
    } finally { plain.feeder.dispose(); }
  });

  it("coalesces death bonshō to at most 1/h, never letting DEWS DANGER or a second death ring it", () => {
    const { services, feeder, spies } = world();
    const clock = fakeNow(50_000);
    const { events, fire } = momentEvents();
    services.set("events", events);
    try {
      services.set("weather", { state: { level: 4, wind: 1 }, precip: { rain: 1 } } as unknown as ServiceMap["weather"]);
      feeder.feed(0);
      expect(spies.coveBell).not.toHaveBeenCalled();                           // DEWS DANGER never rings the death bell
      expect(DEATH_BONSHO_GAP_SEC).toBe(3600);
      fire({ event: { kind: "death", coinId: "gone" } });
      expect(spies.coveBell).toHaveBeenCalledTimes(1);
      clock.add(1000);
      fire({ event: { kind: "death", coinId: "gone-again" } });
      expect(spies.coveBell).toHaveBeenCalledTimes(1);
      fire({ event: { kind: "dews-band", coinId: null } });
      expect(spies.coveBell).toHaveBeenCalledTimes(1);
      clock.add(DEATH_BONSHO_GAP_SEC * 1000 - 1000);                           // exactly one hour since the first death
      fire({ event: { kind: "death", coinId: "gone-third" } });
      expect(spies.coveBell).toHaveBeenCalledTimes(2);
    } finally { clock.spy.mockRestore(); feeder.dispose(); }
  });

  it("prefers the Phase 3A bonshō when present for a death moment", () => {
    const { services, feeder, amb, spies } = world();
    const bonsho = vi.fn();
    (amb as unknown as { bonsho: typeof bonsho }).bonsho = bonsho;
    const { events, fire } = momentEvents();
    services.set("events", events);
    try {
      feeder.feed(0);
      fire({ event: { kind: "death", coinId: "gone" } });
      expect(bonsho).toHaveBeenCalledTimes(1);
      expect(spies.coveBell).not.toHaveBeenCalled();
    } finally { feeder.dispose(); }
  });

  it("rings the anniversary with the 9 s ma and defers it past a recent death bonshō", () => {
    expect(ANNIVERSARY_MA_SEC).toBe(9);
    const clock = fakeNow(50_000);
    const first = world();
    try {
      age(first.feeder, clock.get());
      first.services.set("life", { toro: { count: 2, clock: 1, checked: true } } as unknown as ServiceMap["life"]);
      first.feeder.feed(0);
      expect(first.spies.anniversary).toHaveBeenCalledTimes(1);
      expect(first.spies.anniversary).toHaveBeenLastCalledWith(expect.any(Number), expect.any(Number), ANNIVERSARY_MA_SEC);

      const w = world();
      age(w.feeder, clock.get());
      const { events, fire } = momentEvents();
      w.services.set("events", events);
      const toro = { count: 0, clock: 1, checked: true };
      w.services.set("life", { toro } as unknown as ServiceMap["life"]);
      w.feeder.feed(0);
      expect(w.spies.anniversary).not.toHaveBeenCalled();
      fire({ event: { kind: "death", coinId: "gone" } });
      expect(w.spies.coveBell).toHaveBeenCalledTimes(1);
      toro.count = 2; toro.clock = 2;
      w.feeder.feed(0);
      expect(w.spies.anniversary).not.toHaveBeenCalled();                     // within 30 s of death: deferred
      clock.add(29_000);
      w.feeder.feed(0);
      expect(w.spies.anniversary).not.toHaveBeenCalled();
      clock.add(1_000);
      w.feeder.feed(0);
      expect(w.spies.anniversary).toHaveBeenCalledTimes(1);
      expect(w.spies.anniversary).toHaveBeenLastCalledWith(expect.any(Number), expect.any(Number), ANNIVERSARY_MA_SEC);
      w.feeder.dispose();
    } finally { first.feeder.dispose(); clock.spy.mockRestore(); }
  });

  it("alternates mint and burn ripples when both qualify (the burn is never starved), else the ambience's own chime", () => {
    const both = { mintAvailable: true, mintRate: 0.5, mint: 0.5, mintPan: 0.2, burnRate: 0.6, burn: 0.6, burnPan: -0.2 };
    const hooked = vi.fn();
    const a = world(undefined, { onCivicRipple: hooked });
    const civic = (f: Feeder) => (f as unknown as { civicRipples(i: object, t: number): void }).civicRipples.bind(f);
    for (let t = 100; t < 160; t += 20) civic(a.feeder)(both, t);
    expect(hooked.mock.calls).toEqual([["mint", 0.2, 0.5], ["burn", -0.2, 0.6], ["mint", 0.2, 0.5]]);
    const b = world();
    const own = vi.fn();
    (b.amb as unknown as { civicRipple: typeof own }).civicRipple = own;
    civic(b.feeder)({ ...both, mintAvailable: false }, 100);
    expect(own).toHaveBeenCalledWith("burn", -0.2, 0.6);
    a.feeder.dispose(); b.feeder.dispose();
  });

  it("cues received while the ambience is soft-stopped or hidden never burn the death or conch cooldowns", () => {
    const { services, feeder, amb, spies } = world();
    const state = amb as unknown as { active: boolean };
    state.active = false;
    const { events, fire: moment } = momentEvents();
    let docking: ((e: { kind: string; id: string; x: number; z: number }) => void) | null = null;
    services.set("events", events);
    services.set("sim", {
      onEvent(fn: (e: { kind: string; id: string; x: number; z: number }) => void) { docking = fn; return () => { docking = null; }; },
    } as unknown as ServiceMap["sim"]);
    const titan = Object.keys(TITANS)[0]!;
    try {
      feeder.feed(0);
      moment!({ event: { kind: "death", coinId: "gone" } });
      docking!({ kind: "docking", id: titan, x: 0, z: 0 });
      expect(spies.coveBell).not.toHaveBeenCalled();
      expect(spies.conch).not.toHaveBeenCalled();
      state.active = true;
      moment!({ event: { kind: "death", coinId: "gone" } });
      docking!({ kind: "docking", id: titan, x: 0, z: 0 });
      expect(spies.coveBell).toHaveBeenCalledTimes(1);
      expect(spies.conch).toHaveBeenCalledTimes(1);
    } finally { feeder.dispose(); }
  });

  it("a death never tolls inside the anniversary's ma (and its first 3 s of ring)", () => {
    const clock = fakeNow(50_000);
    const { services, feeder, spies } = world();
    const { events, fire } = momentEvents();
    try {
      age(feeder, clock.get());
      services.set("events", events);
      services.set("life", { toro: { count: 2, clock: 1, checked: true } } as unknown as ServiceMap["life"]);
      feeder.feed(0);
      expect(spies.anniversary).toHaveBeenCalledTimes(1);
      clock.add((ANNIVERSARY_MA_SEC + 2) * 1000);
      fire({ event: { kind: "death", coinId: "gone" } });
      expect(spies.coveBell).not.toHaveBeenCalled();
      clock.add(1_500);
      fire({ event: { kind: "death", coinId: "gone" } });
      expect(spies.coveBell).toHaveBeenCalledTimes(1);
    } finally { clock.spy.mockRestore(); feeder.dispose(); }
  });

  it("fires sparse Mint/Burn ripples only while displayed activity is near and not banked/reduced", () => {
    const ripples = vi.fn();
    const layout = {
      camera: CAM,
      civic: [{ kind: "mint", position: [100, 10, 0] }, { kind: "burn", position: [-100, 10, 0] }],
    };
    const { services, feeder, ctx } = world(layout, { onCivicRipple: ripples });
    const civic = {
      banked: false, mintRate: 0.5, burnRate: 0.6, levels: { mint: 0.5, burn: 0.6 },
      plots: new Map([["p0", { kind: "mint" }], ["p1", { kind: "burn" }]]), yard: undefined,
    };
    services.set("civic", civic as unknown as ServiceMap["civic"]);
    const clock = fakeNow(100_000);
    try {
      place(ctx, 100, 10, 0);
      feeder.feed(0);
      expect(ripples).toHaveBeenCalledTimes(1);
      expect(ripples).toHaveBeenLastCalledWith("mint", expect.any(Number), 0.5);
      feeder.feed(0);
      expect(ripples).toHaveBeenCalledTimes(1);
      clock.add(20_000);
      civic.banked = true;
      feeder.feed(0);
      expect(ripples).toHaveBeenCalledTimes(1);                                // banked: silent
      civic.banked = false;
      civic.plots = new Map([["p0", { kind: "customs" }]]);
      place(ctx, -100, 10, 0);
      clock.add(20_000);
      feeder.feed(0);
      expect(ripples).toHaveBeenCalledTimes(1);                                // unrendered: silent
      civic.plots = new Map([["p1", { kind: "burn" }]]);
      clock.add(20_000);
      feeder.feed(0);
      expect(ripples).toHaveBeenCalledTimes(2);
      expect(ripples).toHaveBeenLastCalledWith("burn", expect.any(Number), 0.6);
      feeder.feed(0);
      expect(ripples).toHaveBeenCalledTimes(2);                                // sparse after a quiet gap
      services.set("motion", { reduced: true } as unknown as ServiceMap["motion"]);
      clock.add(20_000);
      feeder.feed(0);
      expect(ripples).toHaveBeenCalledTimes(2);                                // reduced motion: silent
    } finally { clock.spy.mockRestore(); feeder.dispose(); }
  });

  it("calls cameraGlide only when moving fast and motion is not reduced", () => {
    const { services, feeder, ctx, spies } = world();
    const clock = fakeNow(1000);
    try {
      feeder.feed(0);
      expect(spies.cameraGlide).not.toHaveBeenCalled();
      clock.add(250);
      ctx.rig.camera.position.x = 10;                                          // 40 m/s
      services.set("motion", { reduced: true } as unknown as ServiceMap["motion"]);
      feeder.feed(0);
      expect(spies.cameraGlide).not.toHaveBeenCalled();
      services.set("motion", { reduced: false } as unknown as ServiceMap["motion"]);
      clock.add(250);
      ctx.rig.camera.position.x = 20;
      feeder.feed(0);
      expect(spies.cameraGlide).toHaveBeenCalledTimes(1);
      expect(spies.cameraGlide.mock.calls[0]![0]).toBeCloseTo(Math.min(1, (40 - 20) / 140), 5);
    } finally { clock.spy.mockRestore(); feeder.dispose(); }
  });

  it("polls the lamp wave on feed(): the first poll seeds silently and dusk punctuation dispatches chimes", () => {
    const layout = {
      camera: CAM,
      pharos: { position: [0, 0, 0], rotationY: 0 },
      archipelago: {
        portMonuments: Array.from({ length: 7 }, (_, i) => ({
          id: `m${i}`, slug: `m${i}`, position: [(i + 1) * 60, 4, 20] as [number, number, number], url: "", chain: "", archetype: "", yawRad: 0, footprint: [10, 10],
        })),
      },
      civic: [
        { kind: "mint", position: [100, 0, 20] as [number, number, number] },
        { kind: "burn", position: [-100, 0, 20] as [number, number, number] },
        { kind: "shipyard", position: [50, 0, -80] as [number, number, number] },
      ],
    };
    const wave = { x: 0, z: 0, footY: 0, rMin: 20, rMax: 400, hTop: 92, spread: 0.4, fromEdge: 0 };
    const notes: unknown[] = [];
    const w = world(layout, { onLampNote: (ev) => notes.push(ev) });
    const prevArrive = lampWaveUniforms.uLampArrive.value;
    lampWaveUniforms.uLampArrive.value = 1;
    try {
      w.services.set("lights", { wave } as unknown as ServiceMap["lights"]);
      const u = w.ctx.uniforms as unknown as { uWindowGlow?: { value: number } };
      u.uWindowGlow = { value: 0.44 };
      w.feeder.feed(0);
      expect(notes).toHaveLength(0);                                           // first poll never dumps chimes
      u.uWindowGlow.value = 0.56;
      (w.amb as unknown as { ac: { currentTime: number } }).ac.currentTime = 1;
      w.feeder.feed(0);
      expect(notes.length).toBeGreaterThanOrEqual(1);
      expect(notes[0]).toMatchObject({ kind: "wall" });
      expect(w.spies.lampChime).not.toHaveBeenCalled();                        // hook takes precedence

      const w2 = world(layout);
      w2.services.set("lights", { wave } as unknown as ServiceMap["lights"]);
      const u2 = w2.ctx.uniforms as unknown as { uWindowGlow: { value: number } };
      u2.uWindowGlow = { value: 0.44 };
      const before = w2.feeder.feed(0);
      expect(before).toBeTruthy();
      u2.uWindowGlow.value = 0.56;
      w2.feeder.feed(0);
      expect(w2.spies.lampChime).toHaveBeenCalledTimes(1);
      expect(typeof w2.spies.lampChime.mock.calls[0]![0]).toBe("number");
      w2.feeder.dispose();

      // the Kindling: with every bearing still waiting for the beam, no lamp has caught at this glow yet
      const bins = lampWaveUniforms.uLampSweep.value;
      const w3 = world(layout);
      try {
        for (const v of bins) v.set(0.9, 0.9, 0.9, 0.9);
        w3.services.set("lights", { wave } as unknown as ServiceMap["lights"]);
        const u3 = w3.ctx.uniforms as unknown as { uWindowGlow: { value: number } };
        u3.uWindowGlow = { value: 0.5 };
        w3.feeder.feed(0);
        u3.uWindowGlow.value = 0.56;
        w3.feeder.feed(0);
        expect(w3.spies.lampChime).not.toHaveBeenCalled();
      } finally { for (const v of bins) v.set(0, 0, 0, 0); w3.feeder.dispose(); }
    } finally { lampWaveUniforms.uLampArrive.value = prevArrive; w.feeder.dispose(); }
  });

  it("reads a weather level that is not a number as no reading, and answers a malformed strike with finite thunder", () => {
    for (const bad of [NaN, Infinity]) {
      const inputs = weatherInputs({ state: { level: bad, rain: bad, snow: bad, wind: bad, windNow: bad, wetness: bad } } as never, undefined, 0.3, 0.2);
      expect(inputs.dewsKnown).toBe(false);
      for (const [k, v] of Object.entries(inputs)) if (typeof v === "number") expect(Number.isFinite(v), k).toBe(true);
      const w = world();
      (w.feeder as unknown as { strike(e: object): void }).strike({ azimuth: bad, distanceKm: bad, intensity: bad, thunderDelaySec: bad });
      expect(w.spies.thunder.mock.calls[0]!.every(Number.isFinite)).toBe(true);
      w.feeder.dispose();
    }
  });

  it("the anniversary rings once per visit, also for the feeder built after the audio was released", () => {
    const visit: FeederVisitState = { rang: false, conchAt: -Infinity, lastDeathAt: -Infinity };
    let rings = 0;
    for (let k = 0; k < 2; k++) {
      const w = world(undefined, undefined, visit);
      w.services.set("model", { boats: [], readings: { wrecks: [{ id: "gone", deathDate: anniversaryDate() }] } } as unknown as ServiceMap["model"]);
      age(w.feeder);
      w.feeder.feed(0);
      rings += w.spies.anniversary.mock.calls.length;
      w.feeder.dispose();
    }
    expect(rings).toBe(1);
    expect(visit.rang).toBe(true);
  });
});

describe("thin service exposures for audio", () => {
  it("LifeService.toro is a live getter with a monotonic clock bumped when the lantern count changes", async () => {
    vi.stubGlobal("location", { search: "" });
    try {
      const mats = { kit: () => new THREE.MeshStandardMaterial(), track: () => undefined };
      const services = new Map<string, unknown>([
        ["materials", mats],
        ["motion", { reduced: false, onChange: () => () => undefined }],
        ["quality", { tier: "high", onChange: () => () => undefined }],
        ["model", { boats: [], readings: { wrecks: [] as Array<{ id: string; deathDate: string }> } }],
      ]);
      const layout = {
        seaLevel: 0,
        camera: CAM,
        lights: [],
        landmarks: [],
        islands: [
          { id: "stroll-garden", chain: null, center: [-100, 0], land: [{ outer: rect(-100, 0, 30, 30), holes: [rect(-100, 0, 10, 10)] }], bounds: { min: [-130, -5, -30], max: [-70, 15, 30] }, maxElevation: 10, harbourIds: [], cellIds: [] },
          { id: "pharos-crag", chain: null, center: [100, 0], land: [{ outer: rect(100, 0, 30, 30), holes: [] }], bounds: { min: [70, -5, -30], max: [130, 15, 30] }, maxElevation: 10, harbourIds: [], cellIds: [] },
        ],
        zones: { wreckCove: { polygon: rect(-400, -50, 40, 40), bay: rect(-400, -50, 30, 30), slots: [] } },
      };
      services.set("layout", layout as unknown as ServiceMap["layout"]);
      const scene = new THREE.Scene();
      const ctx = {
        services, scene, assets: { json: vi.fn(), gltf: vi.fn() },
        uniforms: { uNight: { value: 1 } }, timeOfDay: { hour: 22, clockHour: 22 },
      } as unknown as EngineContext;
      const sys = new LifeSystem();
      await sys.init(ctx);
      const life = services.get("life") as { readonly toro?: { readonly count: number; readonly clock: number; readonly checked: boolean } };
      expect(life.toro).toEqual({ count: 0, clock: 0, checked: false });
      expect(life.toro).toBe(life.toro);
      const model = services.get("model") as { readings: { wrecks: Array<{ id: string; deathDate: string }> } };
      model.readings.wrecks = [{ id: "gone", deathDate: anniversaryDate() }];
      sys.update({ delta: 1 / 60 } as FrameState, ctx);
      expect(life.toro).toEqual({ count: 3, clock: 1, checked: true });
      // rechecking without a change does not bump the clock
      sys.update({ delta: 21 } as FrameState, ctx);
      expect(life.toro).toEqual({ count: 3, clock: 1, checked: true });
      model.readings.wrecks = [];
      sys.update({ delta: 21 } as FrameState, ctx);
      expect(life.toro).toEqual({ count: 0, clock: 2, checked: true });
      sys.dispose(ctx);
    } finally { vi.unstubAllGlobals(); }
  });

  it("CivicService.levels is a stable live getter reflecting workLevels(flows)", async () => {
    vi.stubGlobal("location", { search: "" });
    try {
      const services = new Map<string, unknown>();
      const ctx = { services, uniforms: {}, scene: new THREE.Scene() } as unknown as EngineContext;
      const sys = new CivicSystem();
      await sys.init(ctx);
      const civic = services.get("civic") as { readonly levels?: { readonly mint: number; readonly burn: number } };
      expect(civic.levels).toEqual({ mint: 0, burn: 0 });
      expect(civic.levels).toBe(civic.levels);
      const hourly = Array.from({ length: 24 }, (_, i) => ({
        hourTs: i * 3600, netUsd: 120e6, mintUsd: 160e6, burnUsd: 40e6, valuation: "complete" as const,
      }));
      const flows = { hourly, net24hUsd: 24 * 120e6, scope: ["ethereum", "base", "arbitrum"], stale: false, available: true };
      services.set("model", { readings: { flows }, truth: { mintBurn: { state: "current" } } });
      const readings = { version: 1, flows: { stale: false } };
      services.set("readings", readings);
      sys.update({ delta: 1 / 60 } as FrameState, ctx);
      const expected = workLevels(civicFlows(flows as unknown as Parameters<typeof civicFlows>[0]));
      expect(civic.levels).toEqual(expected);
      expect(expected.mint).toBeGreaterThan(0);
      // a stale reading banks the displayed levels
      readings.version = 2; readings.flows.stale = true;
      sys.update({ delta: 1 / 60 } as FrameState, ctx);
      expect(civic.levels).toEqual({ mint: 0, burn: 0 });
      sys.dispose(ctx);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("sound feed: on deck and the live By ear field guide (P1-C)", () => {
  function chase(ids: string[]) {
    const w = world();
    place(w.ctx, 0, 0, 0);
    const n = ids.length;
    const pose = { count: n, ids, position: new Float32Array(n * 3), heading: new Float32Array(n), speed: new Float32Array(n), phase: new Uint8Array(n) };
    w.services.set("sim", { pose } as unknown as ServiceMap["sim"]);
    return { ...w, pose, rig: w.ctx.rig as unknown as { mode?: string | undefined } };
  }

  it("follows the chased hull on deck (easing in and out), with her class creak, and she never passes herself", () => {
    const clock = fakeNow(10_000);
    const { feeder, spies, pose, rig } = chase(["a"]);
    pose.phase[0] = 2; pose.speed[0] = 3; pose.position[0] = 100;
    try {
      rig.mode = "chase";
      let i = feeder.feed(0);
      expect(i.deck ?? 0).toBe(0);
      // the chase target sits on her: on deck within FOLLOW_RADIUS
      pose.position[0] = 5;
      for (let k = 0; k < 6; k++) { clock.add(1000); i = feeder.feed(0); }
      expect(i.deck).toBeGreaterThan(0.9);
      expect(i.deckHz).toBe(SHIP_CLASS_HZ.skiff);
      expect(i.deckSpeed).toBeCloseTo(0.5, 6);
      expect(spies.passing).not.toHaveBeenCalled();
      // the chase ends: the deck eases out (her way falls still), never snapping back
      rig.mode = undefined;
      clock.add(500); i = feeder.feed(0);
      expect(i.deck).toBeGreaterThan(0.5);
      expect(i.deckSpeed).toBe(0);
      for (let k = 0; k < 12; k++) { clock.add(1000); i = feeder.feed(0); }
      expect(i.deck ?? 0).toBe(0);
    } finally { feeder.dispose(); clock.spy.mockRestore(); }
  });

  it("is never on deck under reduced motion", () => {
    const clock = fakeNow(10_000);
    const { services, feeder, pose, rig } = chase(["a"]);
    services.set("motion", { reduced: true } as unknown as ServiceMap["motion"]);
    rig.mode = "chase"; pose.position[0] = 2;
    try {
      let i = feeder.feed(0);
      for (let k = 0; k < 4; k++) { clock.add(1000); i = feeder.feed(0); }
      expect(i.deck ?? 0).toBe(0);
    } finally { feeder.dispose(); clock.spy.mockRestore(); }
  });

  it("pitches her creak by the model's hull class, and follows only within FOLLOW_RADIUS of the chase target", () => {
    expect(FOLLOW_RADIUS).toBe(30);
    const clock = fakeNow(10_000);
    const { services, feeder, pose, rig } = chase(["a"]);
    services.set("model", { boats: [{ id: "a", hullClass: "large" }] } as unknown as ServiceMap["model"]);
    rig.mode = "chase"; pose.position[0] = 5;
    try {
      let i = feeder.feed(0);
      clock.add(1000); i = feeder.feed(0);
      expect(i.deckHz).toBe(SHIP_CLASS_HZ.large);
    } finally { feeder.dispose(); clock.spy.mockRestore(); }
    const far = chase(["b"]);
    far.rig.mode = "chase"; far.pose.position[0] = 31;
    try {
      far.feeder.feed(0); clock.add(1000);
      expect(far.feeder.feed(0).deck ?? 0).toBe(0);
    } finally { far.feeder.dispose(); }
  });

  it("hears the Heptastadion arch from its hanging lanterns, and the Waterline rail rides beneath it", () => {
    const layout = { camera: CAM, civic: [], lights: [{ kind: "arch_lamp", position: [0, 38, 0] }, { kind: "window", position: [400, 5, 400] }] };
    const { ctx, feeder } = world(layout);
    try {
      place(ctx, 0, 0, 0);
      expect(feeder.feed(0).arch).toBeGreaterThan(0.9);
      place(ctx, 600, 0, 600);
      expect(feeder.feed(0).arch).toBeLessThan(0.05);
      (ctx.rig as unknown as { mode: string }).mode = "rail";
      expect(feeder.feed(0).arch).toBe(1);
    } finally { feeder.dispose(); }
  });

  const live = {
    seaAvailable: true, dewsKnown: true, psiLit: true, mintAvailable: true, pegCurrent: true, stale: false,
    sea: [0.5, 0, 0, 0] as [number, number, number, number], reef: 0, storm: 0.1, rain: 0, precipGate: 1, fire: 0.2, mintRate: 0.3, burnRate: 0,
  };

  it("reads each data cue's live status from its own evidence, and missing evidence is never calm", () => {
    const truth = { stablecoins: { state: "current", ageSec: 40 }, pegSummary: { state: "current", ageSec: 100 }, stress: { state: "current", ageSec: 30 }, stability: { state: "current", ageSec: 10 }, mintBurn: { state: "current", ageSec: 5 } };
    const c = cueStatuses({ ...live, burnAvailable: true, burnRate: 0 }, truth, { civic: true, music: false });
    expect(Object.keys(c).sort()).toEqual(Object.keys(DATA_CUE_CLAUSES).sort());
    expect(c.surf).toEqual({ status: "sounding", ageSec: 100 });
    expect(c.shoals!.status).toBe("quiet-calm");
    expect(c.mint!.status).toBe("sounding");
    expect(c.burn!.status).toBe("quiet-calm");
    expect(c["cove-death"]!.status).toBe("quiet-calm");
    expect(c.thunder!.status).toBe("quiet-calm");
    expect(c["stale-veil"]!.status).toBe("quiet-calm");
    expect(c["stale-veil"]!.ageSec).toBe(100);
    // unknown or unavailable stablecoin truth never reads as calm for Cove cues
    expect(cueStatuses(live, { ...truth, stablecoins: { state: "unknown", ageSec: null } }, { civic: true, music: false })["cove-death"]!.status).toBe("silent-unavailable");
    expect(cueStatuses(live, { ...truth, stablecoins: { state: "unavailable", ageSec: null } }, { civic: true, music: false })["cove-anniversary"]!.status).toBe("silent-unavailable");
    // stale: every evidence-read cue goes silent-stale, and the veil and the horn speak
    const s = cueStatuses({ ...live, stale: true, seaAvailable: false }, truth, { civic: true, music: true });
    expect(s.surf!.status).toBe("silent-stale");
    expect(cueStatuses({ ...live, mintAvailable: false, burnAvailable: false }, { ...truth, mintBurn: { state: "stale", ageSec: 9000 } }, { civic: false, music: false }).burn)
      .toEqual({ status: "silent-stale", ageSec: 9000 });
    expect(cueStatuses({ ...live, mintAvailable: false }, { ...truth, mintBurn: { state: "stale", ageSec: 9000 } }, { civic: true, music: false }).mint)
      .toEqual({ status: "silent-stale", ageSec: 9000 });
    expect(s.foghorn!.status).toBe("sounding");
    expect(s.kento!.status).toBe("sounding");
    // missing: silent-unavailable, never quiet-calm; no truth → no age
    const u = cueStatuses({ ...live, seaAvailable: false, mintAvailable: false, burnAvailable: false }, undefined, { civic: false, music: false });
    expect(u.surf).toEqual({ status: "silent-unavailable", ageSec: null });
    expect(u.mint!.status).toBe("silent-unavailable");
    expect(u.burn!.status).toBe("silent-unavailable");
    expect(u["cove-death"]!.status).toBe("silent-unavailable");
    // reduced motion: the Kentō drift stays quiet
    expect(cueStatuses({ ...live, stale: true, reduced: true }, truth, { civic: true, music: true }).kento!.status).toBe("quiet-calm");
  });

  it("follows the exact chaseId even with an offset pivot and adjacent hull, and clears deck on reduced motion", () => {
    const { feeder, ctx } = world();
    try {
      const pose = {
        count: 2,
        ids: ["neighbour", "chased"],
        position: new Float32Array([10, 0, 10, 45, 0, 10]),
        heading: new Float32Array([0, 0]),
        speed: new Float32Array([4, 3]),
        phase: new Uint8Array([1, 1]),
      };
      ctx.services.set("sim", { pose } as never);
      ctx.services.set("model", { boats: [{ id: "neighbour", hullClass: "skiff" }, { id: "chased", hullClass: "flagship" }] } as never);
      Object.assign(ctx.rig, { mode: "chase", chaseId: "chased", target: { x: 10, y: 0, z: 10 } });
      const first = feeder.feed(0);
      expect(first.deck).toBeGreaterThanOrEqual(0);
      vi.spyOn(performance, "now").mockReturnValueOnce(performance.now() + 500);
      const second = feeder.feed(0);
      expect(second.deck).toBeGreaterThan(0);
      expect(second.deckHz).toBeCloseTo(146.83, 1); // flagship pitch (D3), not neighbour skiff (D5)
      ctx.services.set("motion", { reduced: true } as never);
      const calm = feeder.feed(0);
      expect(calm.deck).toBe(0);
      expect(calm.deckSpeed).toBe(0);
    } finally { feeder.dispose(); }
  });

  it("publishes the field guide on every feed", () => {
    const { feeder } = world();
    try {
      feeder.feed(0);
      expect(Object.keys(feeder.cues).sort()).toEqual(Object.keys(DATA_CUE_CLAUSES).sort());
      expect(feeder.cues.surf!.status).not.toBe("quiet-calm");
    } finally { feeder.dispose(); }
  });
});
