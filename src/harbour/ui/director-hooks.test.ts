// @vitest-environment jsdom
/**
 * P2-C the director hooks on the UI store: the 5-second arrival's anchors, the Reader's Loupe (Alt or the brass button,
 * the press uniform and its notes), the Chart Lens / press proof / vigil hand-offs, the watch's pause, progress, Long
 * Watch and dwell drift, the incident print, and "Resume following" after a pan.
 */
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARRIVAL_EVENT } from "../app/wake";
import { CameraRig } from "../engine/camera-rig";
import type { Engine } from "../engine/engine";
import type { EngineContext, WorldSystem } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import { buildHarbourModel } from "../model/build";
import type { HarbourPayloads } from "../model/types";
import { ARRIVAL_EVENT_NAME, HarbourUIStore, RESUME_FOLLOW_MS } from "./store";
import { LOUPE_RADIUS_PX } from "./store-loupe";
import {
  arrivalAnchors, incidentPoseFor, INCIDENT_POSE, LONG_WATCH_DWELL_S, OUTER_PORTS, outerPortOfDay, outerPortTitle, watchBreath, WATCH_BREATH_K, WATCH_DWELL_S, eightViews,
} from "./watch";

const NOW = Date.UTC(2026, 10, 8, 12);
const row = (id: string, supply: number) => ({
  id, name: id, symbol: id.toUpperCase(), circulating: { peggedUSD: supply }, circulatingPrevDay: { peggedUSD: supply }, circulatingPrevWeek: { peggedUSD: supply },
  circulatingPrevMonth: { peggedUSD: supply }, pegType: "peggedUSD", chains: [], chainCirculating: {},
});
const snap = <T,>(data: T) => ({ data, fetchedAtMs: NOW, meta: { updatedAt: NOW / 1000, ageSeconds: 0, status: "fresh" as const } });
const model = (peg = true) => buildHarbourModel({
  stablecoins: snap({ peggedAssets: [row("small", 1e8), row("big", 9e9)] }),
  ...(peg ? { pegSummary: snap({ coins: [] }) } : {}),
} as HarbourPayloads, NOW, { dead: [] });

const cleanups: Array<() => void> = [];
function fixture(m = model()) {
  const canvas = document.createElement("canvas"), camera = new THREE.PerspectiveCamera(25, 1.6), rig = new CameraRig(camera);
  Object.defineProperties(canvas, { clientHeight: { value: 1000 }, clientWidth: { value: 1600 } });
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, height: 1000 }) as DOMRect;
  const services = new Map<string, unknown>([["model", m]]);
  const ctx = { camera, rig, scene: new THREE.Scene(), uniforms: createWorldUniforms(), services, renderer: { domElement: canvas } } as unknown as EngineContext;
  rig.applyPreset({ target: [0, 0, 0], distance: 300, fovDeg: 25, pitchDeg: 26, yawDeg: 0 }, true);
  let system!: WorldSystem;
  const woodblock = { setLoupe: vi.fn(), setProofLens: vi.fn(), setSuriProgress: vi.fn(), setPrintTile: vi.fn() };
  const engine = { ctx, add: (s: WorldSystem) => { system = s; }, post: { woodblock }, setVigilMode: vi.fn(), vigilMode: false } as unknown as Engine;
  const store = new HarbourUIStore(engine);
  cleanups.push(() => { store.dispose(); store.motion.dispose(); });
  vi.spyOn(store.picking, "setHover").mockImplementation(() => {});
  const frame = (dt = 1 / 60, nowMs = Date.now()) => system.update({ delta: dt, elapsed: 1, nowMs }, ctx);
  return { store, rig, frame, canvas, woodblock, engine: engine as unknown as { setVigilMode: ReturnType<typeof vi.fn> } };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { for (const c of cleanups.splice(0)) c(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("P2-C the 5-second arrival", () => {
  it("the overlay and the arrival agree on the event's name", () => expect(ARRIVAL_EVENT_NAME).toBe(ARRIVAL_EVENT));

  it("anchors the Pharos, the largest live flagship and the clear garden (the Shoals without current peg readings)", () => {
    const m = model();
    const a = arrivalAnchors(m, NOW);
    expect(a.map((x) => x.hit)).toEqual([{ kind: "landmark", id: "pharos" }, { kind: "boat", id: "big" }, { kind: "landmark", id: expect.any(String) }]);
    expect(a[0]!.line).toBe("market stability");
    const noPeg = arrivalAnchors(model(false), NOW);
    expect(noPeg.at(-1)!.hit).toEqual({ kind: "landmark", id: "shoals" });
    const stale = model(); stale.truth.stablecoins.state = "stale";
    expect(arrivalAnchors(stale, NOW)).toEqual([]);
    expect(arrivalAnchors(null, NOW)).toEqual([]);
  });

  it("tags each step on the hover tag, says it once, and lets go at −1; a visitor already pointing is left alone", () => {
    const f = fixture();
    f.frame();
    dispatchEvent(new CustomEvent(ARRIVAL_EVENT, { detail: { step: 0 } }));
    expect(f.store.getSnapshot().hover).toEqual({ kind: "landmark", id: "pharos" });
    expect(f.store.getSnapshot().announce).toContain("market stability");
    dispatchEvent(new CustomEvent(ARRIVAL_EVENT, { detail: { step: 1 } }));
    expect(f.store.getSnapshot().hover).toEqual({ kind: "boat", id: "big" });
    dispatchEvent(new CustomEvent(ARRIVAL_EVENT, { detail: { step: -1 } }));
    expect(f.store.getSnapshot().hover).toBeNull();
    f.store.select({ kind: "boat", id: "small" }, { fly: false, history: "none" });
    dispatchEvent(new CustomEvent(ARRIVAL_EVENT, { detail: { step: 0 } }));
    expect(f.store.getSnapshot().hover).not.toEqual({ kind: "landmark", id: "pharos" });
  });
});

describe("P2-C the Reader's Loupe", () => {
  it("the brass button opens it at the chart's centre, drives the press uniform and letters what lies inside", () => {
    const f = fixture();
    vi.spyOn(f.store.picking, "screenPosition").mockImplementation((hit, out = { x: 0, y: 0, visible: false }) => {
      if (hit.kind !== "boat") return null;
      Object.assign(out, hit.id === "big" ? { x: 810, y: 505, visible: true } : { x: 1500, y: 900, visible: true });
      return out;
    });
    const bounds = vi.spyOn(f.canvas, "getBoundingClientRect");
    f.store.toggleLoupe();
    expect(f.store.loupeGeometry()).toEqual({ x: 800, y: 500, r: LOUPE_RADIUS_PX });
    f.frame(1 / 60, 10_000);
    expect(f.store.loupeGeometry(true)).toEqual({ x: 800, y: 500, r: LOUPE_RADIUS_PX });
    expect(bounds).toHaveBeenCalledOnce();
    expect(f.woodblock.setLoupe).toHaveBeenLastCalledWith(800, 500, LOUPE_RADIUS_PX, 1);
    const notes = f.store.getSnapshot().loupeNotes!;
    expect(notes.map((n) => n.label)).toEqual(["BIG"]);
    expect(notes[0]!.detail).toMatch(/supply/);
    f.store.toggleLoupe();
    f.frame(1 / 60, 10_500);
    expect(f.woodblock.setLoupe).toHaveBeenLastCalledWith(0, 0, 0, 0);
    expect(f.store.getSnapshot().loupeNotes).toEqual([]);
  });

  it("says a ship's reading is not current rather than filling one in", () => {
    const m = model(); m.truth.stablecoins.state = "stale";
    const f = fixture(m);
    vi.spyOn(f.store.picking, "screenPosition").mockImplementation((hit, out = { x: 0, y: 0, visible: false }) =>
      hit.kind === "boat" && hit.id === "big" ? Object.assign(out, { x: 800, y: 500, visible: true }) : null);
    f.store.toggleLoupe(true);
    f.frame(1 / 60, 10_000);
    expect(f.store.getSnapshot().loupeNotes![0]!.detail).toBe("fleet readings not current");
  });

  it("Alt held over the canvas (a mouse) holds it, and letting go or a blur releases it", () => {
    const f = fixture();
    const move = (x: number) => f.canvas.dispatchEvent(Object.assign(new Event("pointermove"), { pointerId: 1, pointerType: "mouse", clientX: x, clientY: 200 }));
    move(300); move(320);
    dispatchEvent(new KeyboardEvent("keydown", { key: "Alt" }));
    expect(f.store.loupeGeometry()).toEqual({ x: 320, y: 200, r: LOUPE_RADIUS_PX });
    dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
    expect(f.store.loupeGeometry()).toBeNull();
    dispatchEvent(new KeyboardEvent("keydown", { key: "Alt" }));
    dispatchEvent(new Event("blur"));
    expect(f.store.loupeGeometry()).toBeNull();
  });
});

describe("P2-C lenses, the press proof and the vigil", () => {
  it("hands each choice to its owner and says it on the polite line", () => {
    const f = fixture();
    const lens = vi.fn();
    (f.store.picking as unknown as { setChartLens: typeof lens }).setChartLens = lens;
    f.store.setChartLens("safety");
    expect(lens).toHaveBeenCalledWith("safety");
    expect(f.store.getSnapshot()).toMatchObject({ chartLens: "safety", announce: "Chart lens: Safety Grade." });
    f.store.setProofLens("aizuri");
    expect(f.woodblock.setProofLens).toHaveBeenCalledWith("aizuri");
    expect(f.store.getSnapshot()).toMatchObject({ proofLens: "aizuri", announce: "Press proof: Aizuri-e." });
    f.store.setVigil(true);
    expect(f.engine.setVigilMode).toHaveBeenCalledWith(true);
    expect(f.store.getSnapshot().vigil).toBe(true);
  });
});

describe("P2-C the living watch", () => {
  it("breathes gently on a vantage (eased in, never past ±1.2 %), slower on a Long Watch", () => {
    const out = { k: 0, dx: 0, dz: 0 };
    expect(watchBreath(0, out)).toEqual({ k: 0, dx: 0, dz: 0 });
    let max = 0;
    for (let t = 0; t < 120; t += 0.25) max = Math.max(max, Math.abs(watchBreath(t, out).k));
    expect(max).toBeLessThanOrEqual(WATCH_BREATH_K + 1e-12);
    expect(Math.abs(watchBreath(0.05, out).k)).toBeLessThan(1e-4);
    expect(watchBreath(6, { k: 0, dx: 0, dz: 0 }, true).k).not.toBeCloseTo(watchBreath(6, { k: 0, dx: 0, dz: 0 }).k, 6);
    expect(LONG_WATCH_DWELL_S).toBeGreaterThan(WATCH_DWELL_S);
  });

  it("frames an observed depeg as its incident print; every other stop keeps its own framing", () => {
    expect(incidentPoseFor({ kind: "boat", reason: "depeg" })).toBe(INCIDENT_POSE);
    expect(incidentPoseFor({ kind: "boat", reason: "mover" })).toBeUndefined();
    expect(incidentPoseFor({ kind: "landmark", reason: "depeg" })).toBeUndefined();
  });

  it("rotates the outer port across the seven monuments a day at a time, only for a harbour the model carries", () => {
    const seen = new Set<string>();
    for (let d = 0; d < 7; d++) seen.add(outerPortOfDay(new Date(2026, 10, 8 + d, 12)));
    expect([...seen].sort()).toEqual([...OUTER_PORTS].sort());
    expect(outerPortOfDay(new Date(2026, 10, 8, 1))).toBe(outerPortOfDay(new Date(2026, 10, 8, 23)));
    const m = model(), port = outerPortOfDay(new Date(2026, 10, 8, 12));
    expect(eightViews(m, NOW, new Date(2026, 10, 8, 12), 12).some((v) => v.hakkeiTitle === outerPortTitle(port))).toBe(false);
  });

  it("pauses and resumes the dwell, and reports its progress", () => {
    const f = fixture();
    expect(f.store.watchProgress()).toBeNull();
    // a stop the rig can frame without a layout: the Pharos as a ranked condition is not needed, a ship stop is
    vi.spyOn(f.store.picking, "worldPosition").mockReturnValue([10, 0, 10]);
    f.store.startWatch();
    expect(f.store.getSnapshot().watch).not.toBeNull();
    f.rig.stop();
    f.frame(5);
    const p = f.store.watchProgress()!;
    expect(p).toBeGreaterThan(0);
    f.store.toggleWatchPause();
    f.frame(5);
    expect(f.store.watchProgress()).toBe(p);
    f.store.toggleLongWatch();
    expect(f.store.watchProgress()!).toBeLessThan(p);
  });
});

describe("P2-C Resume following after a pan", () => {
  it("offers her back after a pan (never after other exits), resumes on request and leaves by itself", () => {
    const f = fixture();
    const sim = { pose: { ids: ["big"], position: new Float32Array([0, 0, 0]), heading: new Float32Array([0]), speed: new Float32Array([0]), phase: new Uint8Array([0]) } };
    (f.store.ctx.services as Map<string, unknown>).set("sim", sim);
    f.store.setFollow("big");
    expect(f.store.getSnapshot().follow).toBe("big");
    f.rig.pan(20, 0);
    f.frame();
    expect(f.store.getSnapshot().follow).toBeNull();
    expect(f.store.getSnapshot().resumeFollow).toEqual({ id: "big", symbol: "BIG" });
    f.store.resumeFollowing();
    expect(f.store.getSnapshot()).toMatchObject({ follow: "big", resumeFollow: null });
    f.rig.pan(20, 0); f.frame();
    vi.advanceTimersByTime(RESUME_FOLLOW_MS + 1);
    expect(f.store.getSnapshot().resumeFollow).toBeNull();
    // Stop (not a pan) offers nothing
    f.store.setFollow("big");
    f.store.setFollow(null);
    expect(f.store.getSnapshot().resumeFollow).toBeNull();
  });
});
