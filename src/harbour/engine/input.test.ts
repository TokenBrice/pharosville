// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { CameraInput, classifyWheel, PINCH_GAIN, WHEEL_GAIN } from "./input";
import { CameraRig } from "./camera-rig";
import { ensureMotionService } from "../ui/services";
import type { EngineContext } from "./types";

let now = 0;
const inputs: CameraInput[] = [];
function fixture() {
  const el = document.createElement("canvas");
  Object.defineProperties(el, { clientWidth: { value: 1600 }, clientHeight: { value: 1000 } });
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, height: 1000 }) as DOMRect;
  const rig = new CameraRig(new THREE.PerspectiveCamera(25, 1.6));
  rig.applyPreset({ target: [0, 0, 0], distance: 300, fovDeg: 25, pitchDeg: 26, yawDeg: 0 }, true);
  const motion = ensureMotionService({ services: new Map() } as unknown as EngineContext);
  const input = new CameraInput(el, rig, motion); inputs.push(input);
  const pan = vi.spyOn(rig, "pan");
  const pointer = (type: string, x: number, y = 0, id = 1, pointerType = "touch", button = 0, shiftKey = false) => {
    now += 20;
    el.dispatchEvent(Object.assign(new Event(type), { pointerId: id, pointerType, button, shiftKey, clientX: x, clientY: y }));
  };
  const wheel = (deltaY = 100, deltaMode = 0, ctrlKey = false, deltaX = 0, altKey = false) =>
    el.dispatchEvent(Object.assign(new Event("wheel", { cancelable: true }), { deltaX, deltaY, deltaMode, ctrlKey, altKey, clientX: 800, clientY: 500 }));
  return { el, rig, motion, input, pointer, wheel, pan };
}
beforeEach(() => { now = 0; vi.spyOn(performance, "now").mockImplementation(() => now); });
afterEach(() => { for (const input of inputs.splice(0)) input.dispose(); vi.restoreAllMocks(); });

describe("shared touch commitment", () => {
  it("keeps jitter still and consumes the accumulated drag once at 10px", () => {
    const f = fixture(); f.pointer("pointerdown", 0);
    f.pointer("pointermove", 5); f.pointer("pointermove", 10);
    expect(f.rig.inputEpoch).toBe(0); expect(f.pan).not.toHaveBeenCalled();
    f.pointer("pointermove", 11);
    expect(f.pan).toHaveBeenCalledTimes(1);
    expect(f.pan.mock.calls[0]).toEqual(f.rig.dragToWorld(11, 0, 1000));
    f.pointer("pointermove", 13);
    expect(f.pan.mock.calls[1]).toEqual(f.rig.dragToWorld(2, 0, 1000));
  });

  it("rebases 1→2→1 and a third contact without camera jumps", () => {
    const f = fixture(); f.pointer("pointerdown", 0); f.pointer("pointerdown", 30, 0, 2);
    f.pointer("pointermove", 5); expect(f.pan).not.toHaveBeenCalled();
    f.pointer("pointermove", 15); expect(f.pan).toHaveBeenCalledTimes(1);
    f.pointer("pointerdown", 90, 0, 3); f.pointer("pointermove", 100, 0, 3);
    expect(f.pan).toHaveBeenCalledTimes(1);
    f.pointer("pointerup", 100, 0, 3); f.pointer("pointermove", 16);
    expect(f.pan).toHaveBeenCalledTimes(2);
    f.pointer("pointerup", 30, 0, 2); f.pointer("pointermove", 17);
    expect(f.pan.mock.calls.at(-1)).toEqual(f.rig.dragToWorld(1, 0, 1000));
  });

  it.each(["pointercancel", "lostpointercapture", "blur", "wheel", "reduction", "stop"])("%s clears an active fling", (cancel) => {
    const f = fixture(); f.pointer("pointerdown", 0); f.pointer("pointermove", 50); f.pointer("pointerup", 50);
    f.input.update(1 / 60); expect(f.pan.mock.calls.length).toBeGreaterThan(1);
    if (cancel === "blur") window.dispatchEvent(new Event("blur"));
    else if (cancel === "wheel") f.wheel();
    else if (cancel === "reduction") f.motion.setStill(true);
    else if (cancel === "stop") f.rig.stop();
    else { f.pointer("pointerdown", 0); f.pointer(cancel, 0); }
    f.pan.mockClear(); f.input.update(0.1); expect(f.pan).not.toHaveBeenCalled();
    f.motion.dispose();
  });

  it.each(["pointercancel", "lostpointercapture"])("%s during contact never flings", (type) => {
    const f = fixture(); f.pointer("pointerdown", 0); f.pointer("pointermove", 50); f.pointer(type, 50); f.pointer("pointerup", 50);
    f.pan.mockClear(); f.input.update(1); expect(f.pan).not.toHaveBeenCalled();
  });

  it("accepts primary mouse/pen only, flings them like a finger, and never flings reduced touches", () => {
    for (const type of ["mouse", "pen"]) {
      const f = fixture(); f.pointer("pointerdown", 0, 0, 1, type, 2); f.pointer("pointermove", 50, 0, 1, type, 2);
      expect(f.pan).not.toHaveBeenCalled();
      f.pointer("pointerdown", 0, 0, 2, type); f.pointer("pointermove", 50, 0, 2, type); f.pointer("pointerup", 50, 0, 2, type);
      expect(f.pan).toHaveBeenCalledTimes(1); f.pan.mockClear(); f.input.update(1 / 60); expect(f.pan).toHaveBeenCalled();
    }
    const f = fixture(); f.motion.setStill(true); f.pointer("pointerdown", 0); f.pointer("pointermove", 50); f.pointer("pointerup", 50);
    f.pan.mockClear(); f.input.update(1); expect(f.pan).not.toHaveBeenCalled();
  });
});

describe("consistent wheel and fling", () => {
  it("normalizes mouse lines/pages to pixels and caps each event", () => {
    const px = fixture(), line = fixture(), page = fixture();
    px.wheel(96); line.wheel(6, 1); page.wheel(0.096, 2);
    expect(px.rig.pendingDistance).toBeCloseTo(300 * Math.exp(96 * WHEEL_GAIN));
    for (const f of [line, page]) expect(f.rig.pendingDistance).toBeCloseTo(px.rig.pendingDistance);
    const repeated = fixture(); repeated.wheel(100); repeated.wheel(100);
    expect(repeated.rig.pendingDistance).toBeCloseTo(300 * Math.exp(200 * WHEEL_GAIN));
    const f = fixture(); f.wheel(1e6); expect(f.rig.pendingDistance).toBe(375);
    f.wheel(-1e6); expect(f.rig.pendingDistance).toBe(300);
  });

  it("integrates equal fling travel at 15/30/60/120/144Hz, including the stop threshold", () => {
    const travels = [15, 30, 60, 120, 144].map((hz) => {
      const f = fixture(); f.pointer("pointerdown", 0); f.pointer("pointermove", 50); f.pointer("pointerup", 50); f.pan.mockClear();
      for (let i = 0; i < hz * 5; i++) f.input.update(1 / hz);
      return f.pan.mock.calls.reduce((sum, [x]) => sum + x, 0);
    });
    for (const travel of travels) expect(travel).toBeCloseTo(travels[0], 9);
  });
});

describe("sculptural orbit", () => {
  it.each([0, 2])("orbits with %i button without panning", button => {
    const f = fixture();
    f.pointer("pointerdown", 300, 100, 1, "mouse", button, !button);
    f.pointer("pointermove", 350, 100, 1, "mouse", button);
    expect(f.rig.pendingYaw).toBeLessThan(0);
    expect(f.pan).not.toHaveBeenCalled();
    if (button === 2) expect(f.el.dispatchEvent(new Event("contextmenu", { cancelable: true }))).toBe(false);
  });

  it("filters pinch jitter then accumulates twist across small moves", () => {
    const f = fixture();
    f.pointer("pointerdown", 300, 200);
    f.pointer("pointerdown", 600, 200, 2);
    f.pointer("pointermove", 620, 205, 2);
    expect(f.rig.pendingYaw).toBe(0);
    for (let y = 210; y <= 240; y += 5) f.pointer("pointermove", 620, y, 2);
    expect(f.rig.pendingYaw).toBeCloseTo(Math.atan2(40,320));
    expect(f.rig.pendingDistance).toBeLessThan(300);
    expect(f.pan).toHaveBeenCalled();
  });

  it("handles Q/E in the chart but leaves text fields alone", () => {
    const f = fixture();
    f.rig.configure({ altitudeKnots: [{ distance: 300, pitchDeg: 26, fovDeg: 25 }] });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "q" }));
    expect(f.rig.pendingYaw).toBeLessThan(0);
    const input = document.body.appendChild(document.createElement("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "e", bubbles: true }));
    input.remove();
    expect(f.rig.pendingYaw).toBeLessThan(0);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "E" }));
    expect(f.rig.pendingYaw).toBeCloseTo(0);
  });
});

describe("device-correct sticky wheel", () => {
  it("classifies pinch, mouse notch and trackpad scroll", () => {
    expect(classifyWheel({ ctrlKey: true, deltaMode: 0, deltaY: 3.5 })).toBe("pinch");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 1, deltaY: 3 })).toBe("wheel");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 0, deltaY: 100, deltaX: 0 })).toBe("wheel");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 0, deltaY: -120 })).toBe("wheel");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 0, deltaY: 100, deltaX: 3 })).toBe("pan");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 0, deltaY: 12.5, deltaX: 0 })).toBe("pan");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 0, deltaY: 30, deltaX: 0 })).toBe("pan");
    // sticky: a scroll's notch-like peak stays a pan; a pinch always wins
    expect(classifyWheel({ ctrlKey: false, deltaMode: 0, deltaY: 100, deltaX: 0 }, "pan")).toBe("pan");
    expect(classifyWheel({ ctrlKey: true, deltaMode: 0, deltaY: 2 }, "pan")).toBe("pinch");
  });

  it("pans on a two-finger scroll with both axes, glued, and never zooms", () => {
    const f = fixture();
    f.wheel(-30, 0, false, 40);
    expect(f.rig.pendingDistance).toBe(300);
    expect(f.pan).toHaveBeenCalledTimes(1);
    const [wx, wz] = f.pan.mock.calls[0];
    const [ex, ez] = f.rig.dragToWorld(-40, 30, 1000);
    expect(wx).toBeCloseTo(ex); expect(wz).toBeCloseTo(ez);
    expect(f.rig.target.x).toBe(wx);
  });

  it("keeps a gesture's class for 300 ms and re-classifies after a pause", () => {
    const f = fixture();
    f.wheel(12.5); now += 16; f.wheel(100); // still the scroll: pans
    expect(f.rig.pendingDistance).toBe(300);
    expect(f.pan).toHaveBeenCalledTimes(2);
    now += 400; f.wheel(100);               // a fresh notch after a pause: zooms
    expect(f.rig.pendingDistance).toBeCloseTo(300 * Math.exp(100 * WHEEL_GAIN));
  });

  it("gears a trackpad pinch ~8× above the old gain", () => {
    const f = fixture();
    f.wheel(6, 0, true);
    expect(f.rig.pendingDistance).toBeCloseTo(300 * Math.exp(6 * PINCH_GAIN));
  });

  it("orbits and tilts with Alt + scroll", () => {
    const f = fixture();
    f.rig.configure({ altitudeKnots: [{ distance: 100, pitchDeg: 10, fovDeg: 25 }, { distance: 600, pitchDeg: 40, fovDeg: 25 }] });
    f.rig.applyPreset({ target: [0, 0, 0], distance: 300, fovDeg: 25, pitchDeg: 26, yawDeg: 0 }, true);
    const pitch = f.rig.pendingPitch;
    f.wheel(20, 0, false, 30, true);
    expect(f.rig.pendingYaw).toBeLessThan(0);
    expect(f.rig.pendingPitch).toBeGreaterThan(pitch);
    expect(f.rig.pendingPitch - pitch).toBeLessThanOrEqual(Math.PI / 60 + 1e-9);
    expect(f.pan).not.toHaveBeenCalled();
  });

  it("orbits with Safari's rotate gesture", () => {
    const f = fixture();
    const g = (type: string, rotation: number, scale = 1) => f.el.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { rotation, scale, clientX: 800, clientY: 500 }));
    g("gesturestart", 0); g("gesturechange", 10); g("gestureend", 10);
    expect(f.rig.pendingYaw).toBeCloseTo(THREE.MathUtils.degToRad(10));
  });
});

describe("glued drag, tilt keys and the rail", () => {
  it("moves the drawn target with the cursor in the same frame (0-frame lag)", () => {
    const f = fixture();
    f.pointer("pointerdown", 0, 0, 1, "mouse");
    f.pointer("pointermove", 40, 0, 1, "mouse");
    const [wx] = f.pan.mock.calls[0];
    expect(f.rig.target.x).toBe(wx);
    f.pointer("pointermove", 80, 0, 1, "mouse");
    expect(f.rig.target.x).toBeCloseTo(2 * wx);
    f.rig.update(1 / 60);
    expect(f.rig.target.x).toBeCloseTo(2 * wx);
  });

  it("tilts with PgUp / PgDn but leaves text fields alone", () => {
    const f = fixture();
    f.rig.configure({ altitudeKnots: [{ distance: 100, pitchDeg: 10, fovDeg: 25 }, { distance: 600, pitchDeg: 40, fovDeg: 25 }] });
    f.rig.applyPreset({ target: [0, 0, 0], distance: 300, fovDeg: 25, pitchDeg: 26, yawDeg: 0 }, true);
    const p = f.rig.pendingPitch;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown" }));
    expect(f.rig.pendingPitch).toBeCloseTo(p + Math.PI / 60);
    const input = document.body.appendChild(document.createElement("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }));
    input.remove();
    expect(f.rig.pendingPitch).toBeCloseTo(p + Math.PI / 60);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" }));
    expect(f.rig.pendingPitch).toBeCloseTo(p);
  });

  it("looks about the rail eye on a drag, without panning or flinging", () => {
    const f = fixture();
    f.rig.configure({ altitudeKnots: [{ distance: 100, pitchDeg: 10, fovDeg: 25 }, { distance: 600, pitchDeg: 40, fovDeg: 25 }] });
    f.rig.enterWaterlineRail({ points: [[0, 6, 100], [0, 6, 0]], fovDeg: 58, handoffDistance: 136 }, { reducedMotion: true });
    const yaw = f.rig.yaw;
    f.pointer("pointerdown", 0, 0, 1, "mouse");
    f.pointer("pointermove", 60, 0, 1, "mouse");
    f.pointer("pointerup", 60, 0, 1, "mouse");
    f.rig.update(0);
    expect(f.pan).not.toHaveBeenCalled();
    expect(f.rig.mode).toBe("rail");
    expect(f.rig.yaw).toBeGreaterThan(yaw);
    f.input.update(1);
    expect(f.pan).not.toHaveBeenCalled();
  });
});

describe("input lifecycle and director hand-over", () => {
  const curve = { altitudeKnots: [{ distance: 100, pitchDeg: 10, fovDeg: 25 }, { distance: 600, pitchDeg: 40, fovDeg: 25 }] };
  const moves: Array<[string, (rig: CameraRig) => void]> = [
    ["flight", (rig) => rig.flyTo({ target: [200, 0, 50], distance: 250, fovDeg: 25, pitchDeg: 20, yawDeg: 0 })],
    ["chase", (rig) => rig.setChaseTarget(() => ({ x: 0, y: 2, z: 0, vx: 0, vz: 0, heading: 0, berthed: false }), "ship")],
    ["rail", (rig) => rig.enterWaterlineRail({ points: [[0, 6, 100], [0, 6, 0]], fovDeg: 58, handoffDistance: 136 })],
  ];
  it.each(moves)("a coasting fling lets a new %s keep the camera", (_name, move) => {
    const f = fixture(); f.rig.configure(curve);
    f.pointer("pointerdown", 0); f.pointer("pointermove", 50); f.pointer("pointerup", 50);
    f.input.update(1 / 60); expect(f.pan.mock.calls.length).toBeGreaterThan(1);
    f.pan.mockClear(); move(f.rig);
    const mode = f.rig.mode, gliding = f.rig.gliding;
    f.input.update(1 / 60);
    expect(f.pan).not.toHaveBeenCalled();
    expect([f.rig.mode, f.rig.gliding]).toEqual([mode, gliding]);
  });

  it("removes the held-key listeners when disposed mid-press", () => {
    const f = fixture(); f.rig.configure(curve);
    const added = vi.spyOn(window, "addEventListener"), removed = vi.spyOn(window, "removeEventListener");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "e" }));
    const held = added.mock.calls.filter(([type]) => type === "keyup" || type === "blur");
    expect(held.length).toBeGreaterThan(0);
    f.input.dispose();
    for (const [type, listener] of held) expect(removed.mock.calls.some(([t, l]) => t === type && l === listener)).toBe(true);
  });

  it("leaves Q/E and PgUp/PgDn to an open modal wherever focus is", () => {
    const f = fixture(); f.rig.configure(curve);
    const yaw = f.rig.pendingYaw, pitch = f.rig.pendingPitch;
    const dialog = document.body.appendChild(document.createElement("dialog"));
    dialog.setAttribute("open", "");
    for (const key of ["q", "PageDown"]) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key }));
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    }
    expect([f.rig.pendingYaw, f.rig.pendingPitch]).toEqual([yaw, pitch]);
    dialog.remove();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "q" }));
    expect(f.rig.pendingYaw).toBeLessThan(yaw);
  });

  it("drops a pointer that can no longer be captured", () => {
    const f = fixture();
    f.el.setPointerCapture = () => { throw new DOMException("gone", "NotFoundError"); };
    expect(() => f.pointer("pointerdown", 0)).not.toThrow();
    f.pointer("pointermove", 50);
    expect(f.pan).not.toHaveBeenCalled();
  });
});
