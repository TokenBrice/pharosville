// @vitest-environment jsdom
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRUTH_NOW } from "../__fixtures__/projection";
import prodLayout from "../data/layout.json";
import { CameraRig, type CameraPreset } from "../engine/camera-rig";
import type { Engine } from "../engine/engine";
import { CameraInput } from "../engine/input";
import type { EngineContext, WorldSystem } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import { fitPresetToAspect, footPoints, heroPoints } from "../layout/framing";
import { toCameraPreset } from "../layout/layout-system";
import type { HarbourLayout } from "../layout/types";
import { PH_DOCKED } from "../sim/sim";
import { panelFixture } from "./__fixtures__/store";
import { preloadDetails } from "./details";
import { buildPlaceIndex, HARBOUR_FOCUS_RANGE } from "./place-index";
import { HarbourUIStore, VESSEL_DISTANCE, WATER_ZOOM } from "./store";
import { eightViews, LIGHT_FIELD, VANTAGES, type WatchStop } from "./watch";

const cleanups: Array<() => void> = [];
function fixture() {
  const canvas = document.createElement("canvas"), camera = new THREE.PerspectiveCamera(25, 1.6), rig = new CameraRig(camera);
  Object.defineProperties(canvas, { clientHeight: { value: 1000 }, clientWidth: { value: 1600 } });
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, height: 1000 }) as DOMRect;
  const ctx = { camera, rig, scene: new THREE.Scene(), uniforms: createWorldUniforms(), services: new Map(), renderer: { domElement: canvas } } as unknown as EngineContext;
  rig.applyPreset({ target: [0, 0, 0], distance: 300, fovDeg: 25, pitchDeg: 26, yawDeg: 0 }, true);
  let system!: WorldSystem;
  const engine = { ctx, add: (s: WorldSystem) => { system = s; } } as unknown as Engine;
  const store = new HarbourUIStore(engine), input = new CameraInput(canvas, rig, store.motion);
  cleanups.push(() => { input.dispose(); store.dispose(); store.motion.dispose(); });
  const hit = { kind: "boat" as const, id: "coin" };
  const pick = vi.spyOn(store.picking, "pick").mockReturnValue(hit);
  vi.spyOn(store.picking, "setHover").mockImplementation(() => {});
  vi.spyOn(store.picking, "setSelected").mockImplementation(() => {});
  vi.spyOn(store.picking, "choices").mockReturnValue([]);
  const pointer = (type: string, x = 100, id = 1, pointerType = "touch") => canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: id, pointerType, button: 0, clientX: x, clientY: 100 }));
  const frame = (dt = 1 / 60) => system.update({ delta: dt, elapsed: 1, nowMs: Date.now() }, ctx);
  return { store, input, rig, hit, pick, pointer, frame, canvas };
}
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("selection shares gesture commitment", () => {
  it("holds at 480ms, treats 10px jitter as a tap, and never selects a committed drag", () => {
    const f = fixture(); f.pointer("pointerdown"); f.pointer("pointermove", 110);
    vi.advanceTimersByTime(479); expect(f.store.getSnapshot().hover).toBeNull();
    vi.advanceTimersByTime(1); expect(f.store.getSnapshot().hover).toEqual(f.hit);
    f.pointer("pointerup", 110); expect(f.store.getSnapshot().selected).toBeNull();
    f.pointer("pointerdown"); f.pointer("pointermove", 110); f.pointer("pointerup", 110);
    expect(f.store.getSnapshot().selected).toEqual(f.hit);
    f.store.select(null); f.pointer("pointerdown"); f.pointer("pointermove", 111); f.pointer("pointerup", 111);
    expect(f.store.getSnapshot().selected).toBeNull();
  });

  it("suppresses taps through 1→2→1 and a third contact until every contact lifts", () => {
    const f = fixture();
    f.pointer("pointerdown"); f.pointer("pointerdown", 110, 2); f.pointer("pointerdown", 120, 3);
    f.pointer("pointerup", 120, 3); f.pointer("pointerup", 110, 2); f.pointer("pointerup");
    expect(f.store.getSnapshot().selected).toBeNull();
    f.pointer("pointerdown"); f.pointer("pointerup"); expect(f.store.getSnapshot().selected).toEqual(f.hit);
  });

  it.each(["pointercancel", "lostpointercapture"])("%s cancels the pending tap and hold", (type) => {
    const f = fixture(); f.pointer("pointerdown"); f.pointer(type); vi.advanceTimersByTime(1000); f.pointer("pointerup");
    expect(f.store.getSnapshot()).toMatchObject({ selected: null, hover: null });
  });

  it("suspends an old hybrid cursor until new hover-capable motion", () => {
    const f = fixture(); f.pointer("pointermove", 100, 1, "mouse"); f.pointer("pointermove", 110, 1, "mouse"); f.frame();
    expect(f.store.getSnapshot().hover).toEqual(f.hit);
    f.pointer("pointerdown"); f.pick.mockClear(); f.frame();
    expect(f.pick).not.toHaveBeenCalled(); expect(f.store.getSnapshot().hover).toBeNull();
    f.pointer("pointerup"); f.store.dismissHover(); f.pick.mockClear(); f.frame(); expect(f.pick).not.toHaveBeenCalled();
    f.pointer("pointermove", 120, 1, "pen"); f.pointer("pointermove", 130, 1, "pen"); f.frame();
    expect(f.pick).toHaveBeenCalled();
  });

  it("opens choices for expanded touch and pen targets, and selection clears them", () => {
    const f = fixture(), choices = [f.hit, { kind: "boat" as const, id: "other" }];
    vi.mocked(f.store.picking.choices!).mockReturnValue(choices);
    for (const pointerType of ["touch", "pen"]) {
      f.pointer("pointerdown", 100, 1, pointerType); f.pointer("pointerup", 100, 1, pointerType);
      expect(f.store.getSnapshot().shipChoices).toEqual(choices);
      f.store.select(f.hit); expect(f.store.getSnapshot().shipChoices).toEqual([]);
    }
  });
});

describe("camera ownership and keyboard", () => {
  it("accumulates rapid 1.25× steps with a 150ms chase and cuts under reduction", () => {
    const f = fixture(); f.store.keyZoom(1); f.store.keyZoom(1);
    expect(f.rig.pendingDistance).toBeCloseTo(192); expect(f.rig.gliding).toBe(false);
    f.rig.update(0.15); expect(f.rig.distance).toBeCloseTo(192 + (300 - 192) / Math.E);
    f.store.motion.setStill(true); f.store.keyZoom(-1); expect(f.rig.distance).toBeCloseTo(f.rig.pendingDistance);
  });

  it("Home and Stop end watch/follow/glide, and reduction also stops the damped chase", () => {
    const f = fixture();
    const preset = { target: [100, 0, 100] as [number, number, number], distance: 240, fovDeg: 25, pitchDeg: 26, yawDeg: 0 };
    f.store.set({ watch: { symbol: "X", line: "test" }, follow: "coin" });
    f.rig.glideTo(preset); f.store.goHome();
    expect(f.store.getSnapshot()).toMatchObject({ watch: null, follow: null });
    f.store.stopAutomation(); expect(f.rig.gliding).toBe(false);
    f.rig.pan(100, 20); f.rig.update(0.1); f.store.motion.setStill(true);
    const at = f.rig.target.clone(); f.rig.update(10); expect(f.rig.target).toEqual(at);
  });

  it("normalizes diagonal pan to 520px/s and integrates the same displacement across refresh rates", () => {
    const travel = (hz: number, diagonal: boolean) => {
      const f = fixture(), drag = vi.spyOn(f.rig, "dragToWorld").mockImplementation((x, y) => [x, y]);
      f.store.keyPan("up", true); if (diagonal) f.store.keyPan("left", true);
      for (let i = 0; i < hz; i++) f.frame(1 / hz);
      const x = drag.mock.calls.reduce((n, [x]) => n + x, 0), y = drag.mock.calls.reduce((n, [, y]) => n + y, 0);
      return Math.hypot(x, y);
    };
    const baseline = travel(60, false);
    for (const hz of [15, 30, 60, 120, 144]) expect(travel(hz, true)).toBeCloseTo(baseline, 8);
    expect(baseline).toBeCloseTo(520 * (1 - (1 - Math.exp(-8)) / 8));
  });
});

it("a manual wheel/pan takeover ends Watch without discarding the visitor's pending movement", () => {
  const f = fixture();
  Object.assign(f.store, { watchRun: { stops: [], i: 0, dwell: 0, epoch: f.rig.inputEpoch, spring: { x: 0, z: 0, vx: 0, vz: 0 } } });
  f.store.set({ watch: { symbol: "X", line: "test" } });
  f.rig.zoom(0.8); f.rig.update(1 / 60); f.frame();
  expect(f.store.getSnapshot().watch).toBeNull();
  expect(f.rig.pendingDistance).toBe(240);
});


it("keeps a pointer-hovered tag and suppresses Escape until its world trigger is exited", () => {
  const f = fixture();
  f.pointer("pointermove", 100, 1, "mouse"); f.pointer("pointermove", 110, 1, "mouse"); f.frame();
  expect(f.store.getSnapshot().hover).toEqual(f.hit);
  const tag = document.createElement("div"); tag.className = "hb-tag-anchor";
  f.canvas.dispatchEvent(Object.assign(new Event("pointerleave"), { pointerType: "mouse", relatedTarget: tag }));
  f.store.holdHover(true); f.pick.mockReturnValue(null); f.frame();
  expect(f.store.getSnapshot().hover).toEqual(f.hit);
  expect(f.store.dismissHover()).toBe(true);
  f.pick.mockReturnValue(f.hit); f.pointer("pointermove", 120, 1, "mouse"); f.pointer("pointermove", 130, 1, "mouse"); f.frame();
  expect(f.store.getSnapshot().hover).toBeNull();
  f.pick.mockReturnValue(null); f.pointer("pointermove", 140, 1, "mouse"); f.frame();
  f.pick.mockReturnValue(f.hit); f.pointer("pointermove", 150, 1, "mouse"); f.frame();
  expect(f.store.getSnapshot().hover).toEqual(f.hit);
});

describe("2.1 navigation: place keys, the focus stack and landings", () => {
  const nav = () => {
    const f = panelFixture();
    cleanups.push(f.dispose);
    const canvas = f.ctx.renderer.domElement;
    const press = (key: string, extra: KeyboardEventInit = {}) => dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
    const touch = () => canvas.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 9, pointerType: "mouse", button: 0, isPrimary: true, clientX: 10, clientY: 10 }));
    const pose = (hit: Parameters<typeof f.store.select>[0]) => (f.store as unknown as { selectionPose(h: unknown, d?: number): CameraPreset | null }).selectionPose(hit);
    return { ...f, canvas, press, touch, pose };
  };
  const index = buildPlaceIndex(prodLayout as unknown as HarbourLayout);

  it("keeps Tab and Shift+Tab native after pressing the canvas", () => {
    const f = nav();
    f.touch();
    for (const shiftKey of [false, true]) {
      const tab = new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true });
      dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(false);
      expect(f.store.getSnapshot().selected).toBeNull();
    }
  });

  it("Backspace and Escape climb the focus stack to the archipelago; 0 rises to it from anywhere", () => {
    const f = nav();
    f.store.select(index[0].subject);
    expect(f.store.getSnapshot().focusTrail?.map((c) => c.level)).toEqual(["archipelago", "island"]);
    f.touch(); f.press("Backspace");
    expect(f.store.getSnapshot().selected).toBeNull();
    f.store.select({ kind: "landmark", id: "stroll-garden" });
    f.press("Escape");
    expect(f.store.getSnapshot().selected).toBeNull();
    f.store.select({ kind: "landmark", id: "shoals" });
    f.press("0");
    expect(f.store.getSnapshot().selected).toBeNull();
    expect(f.rig.gliding || f.rig.distance > 1000).toBe(true);
  });

  it("N turns back to the layout's north by the short way, keeping the zoom", () => {
    const f = nav();
    f.rig.orbit(0.5); f.frame(2);
    const base = f.rig.yaw - f.rig.yawOffset, d = f.rig.pendingDistance;
    f.press("n");
    for (let i = 0; i < 240; i++) f.frame();
    expect(f.rig.yaw).toBeCloseTo(base, 3);
    expect(f.rig.distance).toBeCloseTo(d, 0);
    expect(f.store.getSnapshot().announce).toBe("Facing north.");
  });

  it("lands a harbour on its island at the harbour-facing heading the rig allows (free orbit: the true heading)", () => {
    const f = nav(), base = index.find((e) => e.chain === "Base")!;
    const clamped = f.pose(base.subject)!;
    expect(Math.abs(clamped.yawDeg)).toBeCloseTo(f.rig.yawRange * 180 / Math.PI, 3);
    Object.defineProperty(f.rig, "yawRange", { get: () => Math.PI });
    const free = f.pose(base.subject)!;
    expect(free.yawDeg).toBeCloseTo(base.harbourFacingYawRad * 180 / Math.PI, 3);
    expect(free.distance).toBeGreaterThanOrEqual(Math.min(base.focusDistance, f.rig.maxDistance) - 1);
  });

  it("frames a vessel close in, by hull class", () => {
    const f = nav(), b = f.model.boats[0];
    const p = f.pose({ kind: "boat", id: b.id })!;
    expect(p.distance).toBeGreaterThanOrEqual(Math.max(f.rig.minDistance, VESSEL_DISTANCE.skiff) - 1);
    expect(p.distance).toBeLessThanOrEqual(160);
  });

  it("double-click on open water zooms ×2.2 toward the point (Shift: out); on a subject it opens it", () => {
    const f = nav();
    vi.spyOn(f.store.picking, "pick").mockReturnValue(null);
    (f.store.picking as unknown as { groundAt: () => [number, number, number] }).groundAt = () => [40, 0, 40];
    const d0 = f.rig.distance;
    f.canvas.dispatchEvent(Object.assign(new MouseEvent("dblclick", { clientX: 900, clientY: 400 })));
    expect(f.rig.pendingDistance).toBeCloseTo(Math.max(f.rig.minDistance, d0 / WATER_ZOOM), 3);
    f.rig.applyPreset({ target: [0, 0, 0], distance: 300, fovDeg: 25, pitchDeg: 26, yawDeg: 0 }, true);
    f.canvas.dispatchEvent(Object.assign(new MouseEvent("dblclick", { clientX: 900, clientY: 400, shiftKey: true })));
    expect(f.rig.pendingDistance).toBeCloseTo(300 * WATER_ZOOM, 3);
    vi.mocked(f.store.picking.pick).mockReturnValue({ kind: "landmark", id: "shoals" });
    f.canvas.dispatchEvent(new MouseEvent("dblclick", { clientX: 900, clientY: 400 }));
    expect(f.store.getSnapshot().selected).toEqual({ kind: "landmark", id: "shoals" });
  });

  it("Show voyage frames the vessel's whole circuit and says how many ports", () => {
    const f = nav(), b = f.model.boats.find((x) => x.circuit.length > 0) ?? f.model.boats[0];
    expect(f.store.showVesselVoyage(b.id)).toBe(true);
    expect(f.store.getSnapshot()).toMatchObject({ selected: { kind: "boat", id: b.id }, voyage: b.id });
    expect(f.store.getSnapshot().announce).toMatch(/voyage: \d+ ports?\./);
    expect(f.store.showVesselVoyage("no-such-coin")).toBe(false);
  });
});

describe("Wave 1 gate: the director, the Eight Views, double-click and the Red Passage", () => {
  const L = prodLayout as unknown as HarbourLayout;
  const gate = () => {
    const f = panelFixture();
    cleanups.push(f.dispose);
    const canvas = f.ctx.renderer.domElement;
    const pose = (hit: Parameters<typeof f.store.select>[0]) => (f.store as unknown as { selectionPose(h: unknown, d?: number): CameraPreset | null }).selectionPose(hit);
    /** The rig as the shipped v3 layout configures it (LayoutSystem). */
    const archipelago = () => {
      f.rig.configure(L.camera); f.rig.seaLevel = L.seaLevel;
      f.rig.bounds.min.set(...L.camera.panClamp.min); f.rig.bounds.max.set(...L.camera.panClamp.max);
    };
    return { ...f, canvas, pose, archipelago };
  };
  const dockedSim = (id: string, heading = 0.4) => ({
    pose: { count: 1, ids: [id], phase: new Uint8Array([PH_DOCKED]), slot: new Int32Array([0]), position: new Float32Array([30, 0, -20]),
      heading: new Float32Array([heading]), speed: new Float32Array([0]) },
    layout: { slots: [], pierChains: new Map() }, model: { boats: [] }, tugs: { count: 0 },
  });

  it("Follow is the rig's CHASE: it survives orbit, tilt and a zoom held at its clamp, and lets go on a pan drag", () => {
    const f = gate(), id = f.model.boats[0].id;
    f.ctx.services.set("sim", dockedSim(id) as never);
    f.store.select({ kind: "boat", id }, { fly: false });
    f.store.setFollow(id);
    expect(f.rig.mode).toBe("chase");
    const pans = f.rig.panEpoch;
    for (let i = 0; i < 120; i++) { f.rig.update(1 / 60); f.frame(); }
    f.rig.orbit(0.3); f.rig.tilt(0.04); f.frame();
    // zoom out until the chase's 400 m clamp holds, then once more against it
    for (let i = 0; i < 12; i++) { f.store.keyZoom(-1); f.frame(); }
    expect(f.rig.pendingDistance).toBe(400);
    f.store.keyZoom(-1); f.frame();
    for (let i = 0; i < 60; i++) { f.rig.update(1 / 60); f.frame(); }
    expect(f.rig.panEpoch).toBe(pans);
    expect(f.store.getSnapshot().follow).toBe(id);
    expect(f.rig.mode).toBe("chase");
    // a real pointer drag pans: Follow lets go at once
    const input = new CameraInput(f.canvas, f.rig, f.store.motion);
    cleanups.push(() => input.dispose());
    const ev = (type: string, x: number) => f.canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: 4, pointerType: "mouse", button: 0, isPrimary: true, clientX: x, clientY: 500 }));
    ev("pointerdown", 800); ev("pointermove", 840); ev("pointermove", 880); ev("pointerup", 880);
    f.frame();
    expect(f.rig.panEpoch).toBeGreaterThan(pans);
    expect(f.store.getSnapshot().follow).toBeNull();
    expect(f.rig.mode).not.toBe("chase");
  });

  it("an arrow-key pan lets Follow go too (orbit, tilt and zoom never bump the pan counter)", () => {
    const f = gate(), id = f.model.boats[0].id;
    f.ctx.services.set("sim", dockedSim(id) as never);
    f.store.select({ kind: "boat", id }, { fly: false });
    f.store.setFollow(id);
    const pans = f.rig.panEpoch;
    f.rig.orbit(-0.2); f.rig.tilt(-0.03); f.rig.zoom(0.8); f.rig.zoomAt(1.2, 100, 50, 1000);
    expect(f.rig.panEpoch).toBe(pans);
    f.store.keyPan("left", true); f.frame(); f.store.keyPan("left", false);
    expect(f.store.getSnapshot().follow).toBeNull();
  });

  it("walks every stop of the Eight Views (named views and the v3 set pieces), passing by one it cannot frame", () => {
    const f = gate();
    vi.mocked(f.store.picking.worldPosition).mockRestore();
    const stops = VANTAGES.slice(0, 8).map((v) => ({ ...v.stop, reason: "vantage", line: `${v.stop.id} today`, hakkeiTitle: v.title })) as WatchStop[];
    const tour = [...stops.slice(0, 4), { id: "no-such-place", kind: "landmark", reason: "vantage", line: "gone", name: "Nowhere" } as WatchStop, ...stops.slice(4)];
    (f.store as unknown as { watchStops(): WatchStop[] }).watchStops = () => tour;
    f.store.startWatch();
    expect(f.rig.mode === "watch" || f.rig.mode === "fly" || f.rig.mode === "rail").toBe(true);
    const seen = [f.store.getSnapshot().watch?.symbol];
    for (let k = 1; k < stops.length; k++) { f.store.watchNext(); seen.push(f.store.getSnapshot().watch?.symbol); }
    expect(seen).toEqual(stops.map((s) => s.name));
    expect(seen).toContain("Heptastadion Arch");
    expect(seen).toContain("Stroll Garden");
    // round again to the first
    f.store.watchNext();
    expect(f.store.getSnapshot().watch?.symbol).toBe(stops[0].name);
    f.store.stopWatch();
    expect(f.rig.mode).not.toBe("watch");
  });

  it("P3-06 a print lands on its HAKKEI_POSE (Still Water in Stroll Garden), not the stray orbit", () => {
    const f = gate();
    f.archipelago();
    vi.mocked(f.store.picking.worldPosition).mockRestore();
    const v = VANTAGES.find((x) => x.stop.id === "stroll-garden")!;
    (f.store as unknown as { watchStops(): WatchStop[] }).watchStops = () => [{ ...v.stop, reason: "vantage", line: "still water", hakkeiTitle: v.title } as WatchStop];
    f.rig.orbit(1.1);
    f.store.startWatch();
    expect(f.store.getSnapshot().watchTitle).toBe("Still Water in Stroll Garden");
    expect(f.rig.isAt({ target: [-158, 6, 70], distance: 125, pitchDeg: 18, yawDeg: -12, fovDeg: 40 })).toBe(true);
    f.store.stopWatch();
  });

  it("P3-06 eightViews → watchGo: ranked Shoals and Storm Mast stops land on their place's print, not the bare selection", () => {
    const f = gate();
    f.archipelago();
    vi.mocked(f.store.picking.worldPosition).mockRestore();
    // a live peg wobble (two boats off peg) and hoisted shapes: the Shoals and the Storm Mast are ranked conditions
    f.model.readings.shoals = [{ id: "a", bps: -140, supply: 1e8 }, { id: "b", bps: -90, supply: 1e8 }];
    f.model.readings.weather.band = "ALERT";
    const views = eightViews(f.model, TRUTH_NOW);
    expect(views).toHaveLength(8);
    const shoals = views.find((v) => v.reason === "shoals")!, mast = views.find((v) => v.reason === "station")!;
    expect(shoals).toMatchObject({ id: "shoals", hakkeiTitle: "Reefed Canvas on The Shoals" });
    expect(mast).toMatchObject({ id: "storm-mast", hakkeiTitle: "Squall Warning at The Storm Mast" });
    const s = f.store as unknown as { watchGo(stop: WatchStop): boolean; moveTo(p: CameraPreset): void };
    const moves = vi.spyOn(s, "moveTo").mockImplementation(() => {});
    const land = (stop: WatchStop) => { moves.mockClear(); expect(s.watchGo(stop)).toBe(true); return moves.mock.calls[0][0]; };
    // every view of the tour is framed
    for (const v of views) if (!v.view) land(v);
    const twin = (title: string) => { const v = VANTAGES.find((x) => x.title === title)!; return { ...v.stop, reason: "vantage", line: "", hakkeiTitle: title } as WatchStop; };
    const reefed = land(shoals), geese = land(twin("Wild Geese over The Shoals"));
    expect(reefed).toEqual(geese);
    expect(reefed).toMatchObject({ pitchDeg: 6, fovDeg: 46 });
    const plain = f.pose({ kind: "landmark", id: "shoals" })!;
    expect(reefed.fovDeg).not.toBe(plain.fovDeg);
    expect(land(mast)).toEqual(land(twin("Clearing Weather at The Storm Mast")));
    expect(land(mast)).not.toEqual(f.pose({ kind: "landmark", id: "storm-mast" }));
  });

  it("P3-06 Autumn Moon over Reserve Anchorage faces the PAINTED moon on the night key, not the shadow key", () => {
    const f = gate();
    f.archipelago();
    vi.mocked(f.store.picking.worldPosition).mockRestore();
    const r = Math.PI / 180, dir = (azDeg: number, elDeg: number) =>
      new THREE.Vector3(Math.sin(azDeg * r) * Math.cos(elDeg * r), Math.sin(elDeg * r), -Math.cos(azDeg * r) * Math.cos(elDeg * r));
    // solar 22: the shadow key stands at −50°, the painted moon disc at −6.1°, 11° up
    f.ctx.uniforms.uSunDir.value.copy(dir(-50, 30));
    const moon = dir(-6.1, 11);
    f.ctx.services.set("sky", { shared: { uGlintDir: { value: moon } } } as never);
    const v = VANTAGES.find((x) => x.title === "Autumn Moon over Reserve Anchorage")!;
    const s = f.store as unknown as { watchGo(stop: WatchStop): boolean; moveTo(p: CameraPreset): void };
    const moves = vi.spyOn(s, "moveTo").mockImplementation(() => {});
    expect(s.watchGo({ ...v.stop, reason: "vantage", line: "moored", hakkeiTitle: v.title } as WatchStop)).toBe(true);
    const p = moves.mock.calls[0][0];
    // the lens looks along −(sin yaw, cos yaw): toward the painted moon's bearing (the rig's yaw range permitting)
    const want = Math.atan2(-moon.x, -moon.z), got = p.yawDeg * r;
    const permitted = (f.store as unknown as { landingYaw(y: number): number }).landingYaw(want);
    expect(got).toBeCloseTo(permitted, 6);
    if (Math.abs(Math.atan2(Math.sin(permitted - want), Math.cos(permitted - want))) < 1e-6) {
      const bearing = Math.atan2(-Math.sin(got), Math.cos(got)) / r;
      expect(bearing).toBeCloseTo(-6.1, 3);
    }
    // and the disc stands inside the upper field: elevation + pitch within LIGHT_FIELD of the half-field
    expect(11 + p.pitchDeg).toBeLessThanOrEqual(LIGHT_FIELD * (p.fovDeg / 2) + 1e-6);
    // without the sky service the shadow key is the fallback
    f.ctx.services.delete("sky");
    moves.mockClear();
    s.watchGo({ ...v.stop, reason: "vantage", line: "moored", hakkeiTitle: v.title } as WatchStop);
    expect(moves.mock.calls[0][0].yawDeg).not.toBeCloseTo(p.yawDeg, 3);
  });

  it("double-click in the Atlas keeps the clicked water under the pointer once landed, though pitch and lens change", () => {
    const f = gate();
    f.archipelago();
    f.rig.applyPreset(fitPresetToAspect(toCameraPreset(L.camera.presets.atlas), 1.6, heroPoints(L), footPoints(L)), true);
    vi.spyOn(f.store.picking, "pick").mockReturnValue(null);
    const ray = new THREE.Raycaster(), sea = new THREE.Plane(new THREE.Vector3(0, 1, 0), -L.seaLevel);
    const ground = (x: number, y: number) => {
      f.ctx.camera.updateMatrixWorld();
      ray.setFromCamera(new THREE.Vector2(x / 800 - 1, 1 - y / 500), f.ctx.camera);
      const p = ray.ray.intersectPlane(sea, new THREE.Vector3());
      return p ? [p.x, p.y, p.z] as [number, number, number] : null;
    };
    (f.store.picking as unknown as { groundAt: typeof ground }).groundAt = ground;
    const P = new THREE.Vector3(...ground(1200, 650)!), pitch0 = f.rig.pitch, fov0 = f.ctx.camera.fov;
    f.canvas.dispatchEvent(new MouseEvent("dblclick", { clientX: 1200, clientY: 650 }));
    for (let i = 0; i < 120; i++) f.rig.update(1 / 60);
    expect(f.rig.gliding).toBe(false);
    expect(Math.abs(f.rig.pitch - pitch0)).toBeGreaterThan(0.05);
    expect(Math.abs(f.ctx.camera.fov - fov0)).toBeGreaterThan(0.5);
    f.ctx.camera.updateMatrixWorld();
    const s = P.clone().project(f.ctx.camera);
    expect(Math.hypot((s.x + 1) * 800 - 1200, (1 - s.y) * 500 - 650)).toBeLessThan(1);
  });

  it("lands every chain harbour as an intimate harbour view: 22–28° down, never in the Atlas tier", () => {
    const f = gate();
    f.archipelago();
    const harbours = buildPlaceIndex(L).filter((e) => e.kind === "harbour");
    expect(harbours).toHaveLength(8);
    for (const e of harbours) {
      const p = f.pose(e.subject)!;
      expect(p.distance).toBeLessThanOrEqual(HARBOUR_FOCUS_RANGE[1] + 1e-6);
      expect(p.pitchDeg).toBeGreaterThanOrEqual(22);
      expect(p.pitchDeg).toBeLessThanOrEqual(28);
      const landed = new CameraRig(new THREE.PerspectiveCamera(p.fovDeg, 1.6), L.camera);
      landed.applyPreset(p, true);
      expect(landed.atlasMix).toBeLessThan(0.15);
    }
  });

  it("a selection flight takes up FOCUS on a place (never on a ship), and deselecting lets it go", () => {
    const f = gate();
    f.store.select({ kind: "landmark", id: "stroll-garden" });
    expect(f.rig.focus?.fitDistance).toBeGreaterThan(0);
    f.store.select({ kind: "boat", id: f.model.boats[0].id });
    expect(f.rig.focus).toBeNull();
    f.store.select({ kind: "harbour", id: "Solana" });
    expect(f.rig.focus?.minDistance).toBe(f.rig.minDistance);
    f.store.select(null);
    expect(f.rig.focus).toBeNull();
  });

  it("opens the Red Passage's anchor as the-roads, and a ?place=passage link resolves to it", async () => {
    vi.useRealTimers();
    const f = gate();
    f.store.select({ kind: "landmark", id: "passage" });
    expect(f.store.getSnapshot().selected).toEqual({ kind: "landmark", id: "the-roads" });
    expect(f.store.isOpenable({ kind: "landmark", id: "passage" })).toBe(true);
    expect(new URL(location.href).searchParams.get("sel")).toBe("place.the-roads");
    history.replaceState(null, "", "/?place=passage");
    const linked = panelFixture(1600, 1000, { restore: true });
    cleanups.push(linked.dispose);
    await vi.waitFor(() => { linked.frame(); expect(linked.store.getSnapshot().selected).toEqual({ kind: "landmark", id: "the-roads" }); }, { timeout: 5000 });
    expect(linked.store.getSnapshot().linkNotice ?? null).toBeNull();
  });
});

function trackedPanelFixture(...args: Parameters<typeof panelFixture>) {
  const f = panelFixture(...args);
  cleanups.push(f.dispose);
  return f;
}

describe("selection owns layout framing only until camera input", () => {
  beforeEach(() => { vi.setSystemTime(TRUTH_NOW); });

  it("reframes measured panel/sheet changes across 900px, cuts in still mode, and protects a manual pan", () => {
    const f = trackedPanelFixture(), panel = document.createElement("aside");
    let width = 364, height = 700;
    Object.defineProperties(panel, { offsetWidth: { get: () => width }, offsetHeight: { get: () => height } });
    f.store.measurePanel("panel", panel);
    const fly = vi.spyOn(f.store, "flyTo");
    f.store.select({ kind: "landmark", id: "pharos" }); f.frame();
    fly.mockClear(); width = 834; height = 500; f.resize(834, 1112); f.frame(); expect(fly).toHaveBeenCalledOnce();
    f.store.motion.setStill(true); f.resize(1112, 834); f.frame(); expect(f.rig.gliding).toBe(false);
    f.rig.pan(20, 10); fly.mockClear(); f.resize(1600, 1000); f.frame(); expect(fly).not.toHaveBeenCalled();
  });

  it("reading a record preserves the camera while Locate hides the ledger first", () => {
    const f = trackedPanelFixture(), hit = { kind: "boat" as const, id: f.model.boats[0].id }, fly = vi.spyOn(f.store, "flyTo");
    f.store.updateLedger({ tab: "Coins" }); f.store.set({ ledgerOpen: true });
    f.store.readLedger(hit); expect(fly).not.toHaveBeenCalled(); expect(f.store.getSnapshot().ledgerOpen).toBe(true);
    f.store.returnToLedger(); expect(f.store.getSnapshot().ledger!.views.Coins.row).toBe(hit.id);
    f.store.readLedger(hit, true); expect(fly).toHaveBeenCalledOnce(); expect(f.store.getSnapshot().ledgerOpen).toBe(false);
  });

  it("restores only identifiers after a new current installed model, discarding missing selections", async () => {
    const f = trackedPanelFixture(); f.store.updateLedger({ tab: "Coins" }); f.store.updateLedgerView("Coins", { query: "USDC", scroll: 88, row: "gone" });
    f.store.set({ ledgerOpen: true }); f.store.select({ kind: "boat", id: "gone" }, { fly: false }); f.dispose(); cleanups.splice(cleanups.indexOf(f.dispose), 1);
    // New runtime starts with an unverified source: no saved selection is shown.
    const next = trackedPanelFixture(1600, 1000, { restore: true, current: false });
    expect(next.store.getSnapshot().selected).toBeNull();
    expect(next.store.getSnapshot().ledger!.views.Coins.query).toBe("USDC");
    next.model.truth.stablecoins.state = "current"; next.frame();
    await preloadDetails(); next.frame();
    expect(next.store.getSnapshot()).toMatchObject({ selected: null, ledgerOpen: true });
  });
});

describe("visitor-paced current Watch", () => {
  beforeEach(() => { vi.setSystemTime(TRUTH_NOW); });
  const ranked = () => {
    const f = trackedPanelFixture(), base = f.model.boats[0];
    f.model.boats = [{ ...base, id: "mover", symbol: "M", supplyPrevDay: base.supply! - 2e6 }, { ...base, id: "depeg", symbol: "D", activeDepeg: true, pegDeviationBps: 300, supplyPrevDay: base.supply }];
    f.ctx.services.set("model", { ...f.model }); f.frame(); return f;
  };

  it("keeps Long Watch on blur and holds a paused subject through a pace change", () => {
    const f = ranked();
    f.store.startWatch();
    f.rig.stop();
    f.store.toggleLongWatch();
    f.frame(21);
    dispatchEvent(new Event("blur"));
    expect(f.store.getSnapshot().watch?.symbol).toBe("M");
    f.store.toggleWatchPause();
    f.store.toggleLongWatch();
    const steer = vi.spyOn(f.rig, "steer");
    f.frame();
    expect(steer).not.toHaveBeenCalled();
    expect(f.store.getSnapshot().watch?.symbol).toBe("M");
    f.store.toggleWatchPause();
    f.frame();
    expect(f.store.getSnapshot().watch?.symbol).toBe("D");
  });

  it("holds for 60s under reduced motion and uses Previous/Next/Inspect explicitly", () => {
    const f = ranked(); f.store.motion.setStill(true); f.store.startWatch();
    const at = f.rig.target.clone(); expect(f.store.getSnapshot().watch!.symbol).toBe("M");
    for (let i = 0; i < 60; i++) f.frame(1);
    expect(f.store.getSnapshot().watch!.symbol).toBe("M"); expect(f.rig.target).toEqual(at);
    f.store.watchNext(); expect(f.store.getSnapshot().watch!.symbol).toBe("D");
    f.store.watchPrevious(); expect(f.store.getSnapshot().watch!.symbol).toBe("M");
    f.store.inspectWatch(); expect(f.store.getSnapshot()).toMatchObject({ watch: null, selected: { kind: "boat", id: "mover" } });
  });

  it("keeps the 20s normal dwell and stops unsupported recovered or stale reasons", () => {
    const f = ranked(); f.store.startWatch(); f.rig.stop(); f.frame(19); expect(f.store.getSnapshot().watch!.symbol).toBe("M");
    f.frame(1); expect(f.store.getSnapshot().watch!.symbol).toBe("D");
    f.store.motion.setStill(true); f.model.boats[1].activeDepeg = false; f.ctx.services.set("model", { ...f.model }); f.frame(); f.frame();
    expect(f.store.getSnapshot().watch).toBeNull();
    f.store.startWatch(); f.model.truth.stablecoins.state = "stale"; f.ctx.services.set("model", { ...f.model }); f.frame(); f.frame();
    expect(f.store.getSnapshot()).toMatchObject({ watch: null, announce: "The watch is waiting for current readings." });
  });
});

describe("the watch at a landmark, and the moment slip's Look (O7-I4)", () => {
  beforeEach(() => { vi.setSystemTime(TRUTH_NOW); });
  const stressed = () => {
    const f = trackedPanelFixture(), now = Date.now();
    const fresh = { state: "current" as const, ageSec: 0, sourceUpdatedAtMs: now, serverStatus: null };
    f.model.truth = { ...f.model.truth, stability: { ...fresh }, stablecoins: { ...f.model.truth.stablecoins, ...fresh }, pegSummary: { ...f.model.truth.pegSummary, ...fresh } };
    f.model.readings = { ...f.model.readings, psi: { ...f.model.readings.psi, lit: true, stale: false, score: 61, band: "FRACTURE", lamp: "red" } };
    f.ctx.services.set("model", { ...f.model }); f.frame(); return f;
  };

  it("frames the Pharos as its selection would, holds it still, and inspects its panel", () => {
    const f = stressed(), steer = vi.spyOn(f.rig, "steer");
    f.store.startWatch();
    expect(f.store.getSnapshot().watch).toEqual({ symbol: "The Pharos", line: "PSI 61.0 · Fracture" });
    expect(f.store.getSnapshot().announce).toBe("Watch: The Pharos, PSI 61.0 · Fracture.");
    expect(f.rig.gliding).toBe(true);
    f.rig.stop(); f.frame(1); f.frame(1);
    expect(steer).not.toHaveBeenCalled();
    f.store.inspectWatch();
    expect(f.store.getSnapshot()).toMatchObject({ watch: null, selected: { kind: "landmark", id: "pharos" } });
  });

  it("Look glides only to a subject out of view, and shows its tag either way", () => {
    const f = trackedPanelFixture(), move = vi.spyOn(f.store, "moveTo"), hit = { kind: "boat" as const, id: f.model.boats[0].id };
    f.store.look(hit); // worldPosition is the rig's own target here: in view
    expect(move).not.toHaveBeenCalled();
    expect(f.store.getSnapshot().hover).toEqual(hit);
    vi.mocked(f.store.picking.worldPosition).mockReturnValue([2000, 0, 2000]);
    f.store.look({ kind: "landmark", id: "pharos" });
    expect(move).toHaveBeenCalledOnce();
    expect(f.store.getSnapshot().hover).toEqual({ kind: "landmark", id: "pharos" });
    expect(f.store.getSnapshot().selected).toBeNull();
  });
});

it("aborts delayed captures and leaves subsequent engine frames untouched on teardown", async () => {
  const f = fixture();
  const begin = vi.spyOn(f.store.picking, "beginFrame");
  const capture = f.store.captureFrame();
  f.store.dispose();
  f.frame();
  expect(begin).not.toHaveBeenCalled();
  vi.advanceTimersByTime(321);
  await expect(capture).rejects.toMatchObject({ name: "AbortError" });
  await expect(f.store.captureFrame()).rejects.toMatchObject({ name: "AbortError" });
});
