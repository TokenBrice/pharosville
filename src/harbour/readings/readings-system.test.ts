import * as THREE from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReadingsSystem, type ReadingsService } from "./readings-system";
import { buildHarbourModel } from "../model/build";
import { createWorldUniforms } from "../engine/uniforms";
import { ensureMotionService } from "../engine/motion";
import type { EngineContext } from "../engine/types";
import type { HarbourPayloads } from "../model/types";

beforeEach(() => {
  const doc = new EventTarget() as EventTarget & { hidden: boolean };
  doc.hidden = false;
  const loc = { search: "" };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("location", loc);
  vi.stubGlobal("history", {
    replaceState: (_s: unknown, _t: string, url?: string | URL | null) => { loc.search = url ? new URL(String(url), "http://localhost").search : ""; },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

it("holds fog/cone decoration while source ages and installed readings keep updating", async () => {
  const now = 1_790_000_000_000, camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 100, 200); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const services = new Map<string, unknown>([["fx:textures", { refs: 1, noise: new THREE.Texture(), release() {} }]]);
  const ctx = { camera, services, scene: new THREE.Scene(), uniforms: createWorldUniforms(), composer: { addPass: vi.fn(), removePass: vi.fn() } } as unknown as EngineContext;
  const motion = ensureMotionService(ctx); motion.setStill(true);
  const readings = new ReadingsSystem(); await readings.init(ctx);
  const payloads: HarbourPayloads = { stability: { data: { current: { score: 91, band: "BEDROCK" } }, meta: { updatedAt: now / 1000 - 60, ageSeconds: 60, status: "fresh" }, fetchedAtMs: now } };
  const update = (time: number) => {
    services.set("model", buildHarbourModel(payloads, time));
    readings.update({ delta: 1, elapsed: (time - now) / 1000, nowMs: time }, ctx);
  };
  update(now);
  const svc = services.get("readings") as ReadingsService;
  expect(svc.psi.score).toBe(91);
  const before = svc.landmarks.pharos.ageSec;
  update(now + 60_000);
  expect(svc.landmarks.pharos.ageSec).toBe((before ?? 0) + 60);
  payloads.stability = { ...payloads.stability!, data: { current: { score: 75, band: "STEADY" } } };
  update(now + 61_000);
  expect(svc.psi.score).toBe(75); expect(svc.asOfMs).toBe(now + 61_000);
  const h = readings as unknown as { decorativeTime: THREE.Uniform<number> };
  expect(h.decorativeTime.value).toBe(0);
  readings.dispose(ctx); motion.dispose();
});

it("flies the storm signal's first installed reading at once, on a fresh load and after a tab return, and hauls live changes", async () => {
  const now = 1_790_000_000_000, camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 100, 200); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const rig = { slots: [[0, 12, 0], [0, 9, 0], [0, 6, 0], [0, 3, 0]], foot: [0, 1, 0], masthead: [0, 14, 0] };
  const station = { kind: "stormstation", root: new THREE.Group(), anchors: { signal: rig } };
  const services = new Map<string, unknown>([
    ["fx:textures", { refs: 1, noise: new THREE.Texture(), release() {} }],
    ["civic", { plots: new Map([["stormstation", station]]) }],
  ]);
  const ctx = { camera, services, scene: new THREE.Scene(), uniforms: createWorldUniforms(), composer: { addPass: vi.fn(), removePass: vi.fn() } } as unknown as EngineContext;
  const motion = ensureMotionService(ctx); // live motion (not reduced): only an installed reading may skip the haul
  history.replaceState(null, "", "/?dews=DANGER");
  let tabHidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => tabHidden });
  const readings = new ReadingsSystem();
  try {
    await readings.init(ctx);
    const payloads: HarbourPayloads = { stability: { data: { current: { score: 91, band: "BEDROCK" } }, meta: { updatedAt: now / 1000 - 60, ageSeconds: 60, status: "fresh" }, fetchedAtMs: now } };
    let time = now;
    const frame = (model = false) => {
      if (model) services.set("model", buildHarbourModel(payloads, time));
      time += 1000 / 60;
      readings.update({ delta: 1 / 60, elapsed: (time - now) / 1000, nowMs: time }, ctx);
    };
    const q = (readings as unknown as { q: URLSearchParams }).q;
    const lanterns = () => (station.root.getObjectByName("storm_signal_lanterns") as THREE.InstancedMesh).count;
    const p = () => Array.from((readings as unknown as { cones: { p: Float32Array } }).cones.p);
    // a fresh load reading Danger: the first frame flies all four shapes and their lanterns, not a lone hauled cone
    frame(true);
    expect((services.get("readings") as ReadingsService).cones).toBe(4);
    expect(lanterns()).toBe(4);
    expect(p()).toEqual([1, 1, 1, 1]);
    // a live change in view (Alert) hauls the struck drums down, dark at once
    q.set("dews", "ALERT");
    frame(true);
    expect(lanterns()).toBe(2);
    expect(p()[3]).toBeGreaterThan(0.9);
    // the tab hides; the reading moves on unseen (Warning); on its return the signal flies it at once
    tabHidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    q.set("dews", "WARNING");
    tabHidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    frame(true);
    expect(lanterns()).toBe(3);
    expect(p()).toEqual([1, 1, 1, 0]);
    // and live again afterwards: Danger hauls its last drum up
    q.set("dews", "DANGER");
    frame(true);
    expect(p()[3]).toBeLessThan(0.1);
  } finally {
    readings.dispose(ctx); motion.dispose();
    delete (document as { hidden?: boolean }).hidden; // back to the prototype's
    history.replaceState(null, "", "/");
  }
});

it("binds v3 landmarks immediately and drives the v3 Pharos lens through the lighthouse service without scene scans", async () => {
  const now = 1_790_000_000_000, camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 100, 200); camera.lookAt(0, 90, 0); camera.updateMatrixWorld();
  const scene = new THREE.Scene();
  const getByName = vi.spyOn(scene, "getObjectByName");
  const lensCalls: Array<[unknown, unknown, unknown, unknown]> = [];
  const lh = {
    period: 12, sweepAngle: () => 0, lanternPosition: new THREE.Vector3(0, 90, 0),
    setSweep: vi.fn(), setLitLevel: vi.fn(), setLampColor: vi.fn(), hold: vi.fn(),
    setLens: (...args: unknown[]) => { lensCalls.push(args as [unknown, unknown, unknown, unknown]); },
  };
  const payloads: HarbourPayloads = {
    stability: {
      data: { current: { score: 55, band: "TREMOR" } },
      meta: { updatedAt: now / 1000 - 60, ageSeconds: 60, status: "fresh" },
      fetchedAtMs: now,
    },
  };
  const services = new Map<string, unknown>([
    ["fx:textures", { refs: 1, noise: new THREE.Texture(), release() {} }],
    ["layout", { version: 3 }],
    ["lighthouse", lh],
    ["feed", { payloads }],
  ]);
  const ctx = { camera, services, scene, uniforms: createWorldUniforms(), composer: { addPass: vi.fn(), removePass: vi.fn() } } as unknown as EngineContext;
  const motion = ensureMotionService(ctx); motion.setStill(true);
  const readings = new ReadingsSystem(); await readings.init(ctx);
  const update = (dt: number, time: number) => {
    services.set("model", buildHarbourModel(payloads, time));
    readings.update({ delta: dt, elapsed: (time - now) / 1000, nowMs: time }, ctx);
  };
  try {
    for (let i = 0; i < 12; i++) update(0.5, now + i * 500);
    expect(getByName).not.toHaveBeenCalled();
    const live = lensCalls.at(-1)!;
    expect(live[0]).toBe("#FFB04A");                       // TREMOR → amber band colour
    expect(Number(live[1])).toBeGreaterThan(0.99);         // eased lit level
    expect(Number(live[2])).toBeGreaterThan(0.9);          // day caution share
    expect(Number(live[3])).toBeGreaterThan(0.9);          // sweep-facing day flash
    // a stale stability reading fades the lens dark
    (payloads.stability as unknown as { meta: { updatedAt: number; ageSeconds: number; status: string } }).meta = {
      updatedAt: now / 1000 - 7200, ageSeconds: 7200, status: "stale",
    };
    for (let i = 0; i < 10; i++) update(0.5, now + 20_000 + i * 500);
    expect(getByName).not.toHaveBeenCalled();
    expect(Number(lensCalls.at(-1)![1])).toBeLessThan(0.01);
  } finally {
    readings.dispose(ctx); motion.dispose();
  }
});

it("reads the payloads its model was built from, not a newer poll the feed already holds (BUG-23)", async () => {
  const now = 1_790_000_000_000, camera = new THREE.PerspectiveCamera();
  const meta = (at: number) => ({ updatedAt: at / 1000 - 60, ageSeconds: 60, status: "fresh" as const });
  const poll = (at: number, band: string, change7d: number) => ({
    stability: { data: { current: { score: band === "BEDROCK" ? 91 : 55, band }, history: [] }, meta: meta(at), fetchedAtMs: at },
    chains: { data: { chains: [], globalChange7dPct: change7d }, meta: meta(at), fetchedAtMs: at },
  }) as unknown as HarbourPayloads;
  const services = new Map<string, unknown>([["layout", { version: 3 }]]);
  const ctx = { camera, services, scene: new THREE.Scene(), uniforms: createWorldUniforms(), composer: { addPass: vi.fn(), removePass: vi.fn() } } as unknown as EngineContext;
  const motion = ensureMotionService(ctx); motion.setStill(true);
  const readings = new ReadingsSystem(); await readings.init(ctx);
  const hub = services.get("events") as { observe(...args: unknown[]): void };
  const observe = vi.spyOn(hub, "observe");
  try {
    const old = poll(now, "BEDROCK", 1.5), newer = poll(now + 1000, "TREMOR", -8);
    services.set("feed", { payloads: newer });
    services.set("model", buildHarbourModel(old, now));
    services.set("model-payloads", old);
    readings.update({ delta: 1, elapsed: 0, nowMs: now + 1000 } as never, ctx);
    expect(observe.mock.calls[0][1]).toBe(old);
    const targets = () => (readings as unknown as { targets: { tide: unknown } }).targets.tide;
    const paired = targets();
    // the same model reads the same tide with no feed at all: nothing of the newer poll was in it
    services.delete("feed");
    services.set("model", buildHarbourModel(old, now));
    readings.update({ delta: 1, elapsed: 1, nowMs: now + 1000 } as never, ctx);
    expect(targets()).toEqual(paired);
    // v3 has no fog pass, so it takes no reference on the FX textures
    expect(services.has("fx:textures")).toBe(false);
  } finally { readings.dispose(ctx); motion.dispose(); }
});

it("keeps the Pharos in its boot state until a model built with the PSI is installed, then puts it out if that PSI is unavailable (A15)", async () => {
  const now = 1_790_000_000_000, camera = new THREE.PerspectiveCamera();
  const psi = { stability: { data: { current: { score: 91, band: "BEDROCK" } }, meta: { updatedAt: now / 1000 - 60, ageSeconds: 60, status: "fresh" }, fetchedAtMs: now } } as unknown as HarbourPayloads;
  const lost = { stability: { data: null, meta: null, fetchedAtMs: null, error: "HTTP 503" } } as unknown as HarbourPayloads;
  const lh = { period: 12, sweepAngle: () => 0, lanternPosition: new THREE.Vector3(0, 90, 0), setSweep: vi.fn(), setLitLevel: vi.fn(), setLampColor: vi.fn(), hold: vi.fn(), setLens: vi.fn() };
  const beam = { setColor: vi.fn(), setReach: vi.fn(), setQualified: vi.fn(), setDayPresence: vi.fn() };
  const run = async (installed: HarbourPayloads) => {
    for (const fn of [...Object.values(lh), ...Object.values(beam)]) if (vi.isMockFunction(fn)) fn.mockClear();
    const services = new Map<string, unknown>([["layout", { version: 3 }], ["lighthouse", lh], ["beam", beam]]);
    const ctx = { camera, services, scene: new THREE.Scene(), uniforms: createWorldUniforms(), composer: { addPass: vi.fn(), removePass: vi.fn() } } as unknown as EngineContext;
    const motion = ensureMotionService(ctx);
    const readings = new ReadingsSystem(); await readings.init(ctx);
    let at = now;
    const frames = () => { for (let i = 0; i < 12; i++) readings.update({ delta: 0.5, elapsed: (at - now) / 1000, nowMs: (at += 500) }, ctx); };
    const install = (payloads: HarbourPayloads) => { services.set("model-payloads", payloads); services.set("model", buildHarbourModel(payloads, now)); };
    try {
      // the feed has its first PSI answer; the model on show was built before it
      install({}); services.set("feed", { payloads: installed });
      frames();
      for (const fn of [lh.setLitLevel, lh.setLens, beam.setColor, beam.setReach]) expect(fn).not.toHaveBeenCalled();
      install(installed);
      frames();
    } finally { readings.dispose(ctx); motion.dispose(); }
  };
  await run(psi);
  expect(lh.setLitLevel.mock.calls.every(([v]) => v === 1)).toBe(true); // straight on from the boot state: no dip
  expect(lh.setLitLevel).toHaveBeenCalled();
  expect(beam.setColor.mock.calls.flat()).not.toContain("#000000");
  await run(lost);
  expect(lh.setLitLevel.mock.calls.at(-1)![0]).toBe(0);
  expect(beam.setColor).toHaveBeenLastCalledWith("#000000");
});
