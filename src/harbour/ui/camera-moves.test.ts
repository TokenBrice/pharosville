import { describe, expect, it } from "vitest";
import { FOLLOW_OMEGA, springStep } from "./store";

describe("follow spring", () => {
  it("trails a steadily sailing boat by about 1.2 s, without overshoot on arrival", () => {
    const p = { x: 0, z: 0, vx: 0, vz: 0 };
    const v = 4, dt = 1 / 60;
    for (let t = 0; t < 20; t += dt) springStep(p, v * t, 0, FOLLOW_OMEGA, dt);
    const lagS = (v * 20 - p.x) / v;
    expect(lagS).toBeGreaterThan(1.0);
    expect(lagS).toBeLessThan(1.4);
    // the boat stops: the view settles onto her without swinging past
    const goal = v * 20;
    let max = p.x;
    for (let t = 0; t < 10; t += dt) { springStep(p, goal, 0, FOLLOW_OMEGA, dt); max = Math.max(max, p.x); }
    expect(max).toBeLessThanOrEqual(goal + 0.05);
    expect(p.x).toBeCloseTo(goal, 1);
  });
});

it("integrates follow identically at 15/30/60/120/144Hz for fixed targets", () => {
  const ends = [15, 30, 60, 120, 144].map((hz) => {
    const p = { x: 0, z: 0, vx: 0, vz: 0 };
    for (let i = 0; i < hz * 3; i++) springStep(p, 20, -10, FOLLOW_OMEGA, 1 / hz);
    return p;
  });
  for (const p of ends) for (const key of ["x", "z", "vx", "vz"] as const) expect(p[key]).toBeCloseTo(ends[0][key], 10);
});

it("keeps a sailing follow endpoint within 1 CSS pixel across refresh rates", () => {
  const endpoints = [15, 30, 60, 120, 144].map((hz) => {
    const p = { x: 0, z: 0, vx: 0, vz: 0 };
    for (let i = 0; i < hz * 20; i++) springStep(p, 4 * (i + 1) / hz, 0, FOLLOW_OMEGA, 1 / hz);
    return p.x;
  });
  const metresPerPixel = 2 * 300 * Math.tan(30 * Math.PI / 360) / 1000;
  for (const x of endpoints) expect(Math.abs(x - endpoints[0]) / metresPerPixel).toBeLessThan(1);
});

import * as THREE from "three";
import { CameraRig } from "../engine/camera-rig";
import type { HarbourLayout } from "../layout/types";
import { moveToView, footprintBounds, frameSubject, usableSpace } from "./camera-moves";

describe("measured selection framing", () => {
  it.each([[1600, 1000], [900, 720], [834, 1112], [1112, 834], [720, 600]])("fits the full Pharos with 24px padding at %s×%s", (width, height) => {
    const overlays = width < 900 ? [{ left: 0, right: width, top: height / 2, bottom: height }]
      : [{ left: width - 378, right: width - 14, top: 14, bottom: height - 14 }];
    const space = usableSpace(width, height, overlays);
    const subject = { center: [30, 45, -20] as [number, number, number], radius: 62 };
    const pose = frameSubject(subject, space, width, height, { target: [0, 0, 0], distance: 300, fovDeg: 25, pitchDeg: 26, yawDeg: 30 });
    const camera = new THREE.PerspectiveCamera(25, width / height), rig = new CameraRig(camera);
    rig.applyPreset(pose, true); camera.updateMatrixWorld();
    for (let i = 0; i <= 18; i++) for (let j = 0; j < 36; j++) {
      const theta = i * Math.PI / 18, phi = j * Math.PI / 18;
      const p = new THREE.Vector3(30 + 62 * Math.sin(theta) * Math.cos(phi), 45 + 62 * Math.cos(theta), -20 + 62 * Math.sin(theta) * Math.sin(phi)).project(camera);
      const x = (p.x + 1) * width / 2, y = (1 - p.y) * height / 2;
      expect(x).toBeGreaterThanOrEqual(space.left); expect(x).toBeLessThanOrEqual(space.right);
      expect(y).toBeGreaterThanOrEqual(space.top); expect(y).toBeLessThanOrEqual(space.bottom);
    }
  });
  it("keeps simultaneous panes outside the usable rectangle", () => {
    expect(usableSpace(1600, 1000, [{ left: 14, right: 714, top: 14, bottom: 986 }, { left: 1222, right: 1586, top: 14, bottom: 986 }])).toEqual({ left: 738, right: 1198, top: 24, bottom: 976 });
  });
});

it("fits the whole selected pier footprint and ignores an absent footprint", () => {
  expect(footprintBounds([], 16)).toBeNull();
  expect(footprintBounds([[-80, -20], [120, 60]], 16)).toEqual({ center: [20, 8, 20], radius: Math.hypot(100, 8, 40) });
});

it("resolves both preset vocabularies and cuts directly to waterline", () => {
  const passage = { target: [-8,16,-50], pitchDeg: 15, yawDeg: 0, distance: 410, fovDeg: 37 };
  const atlas = { ...passage, pitchDeg: 58, distance: 1280, fovDeg: 44 };
  const waterline = { ...passage, pitchDeg: 7.5, yawDeg: -28, distance: 135, fovDeg: 42 };
  const layout = { version: 3, camera: { presets: { passage, atlas, waterline } }, landmarks: [], seaLevel: 0 } as unknown as HarbourLayout;
  const r = new CameraRig(new THREE.PerspectiveCamera(37,1.6));
  for (const view of ["overview","heart","atlas","passage","waterline"] as const) {
    expect(moveToView(r, layout, view, true)).toBe(true);
    expect(r.gliding).toBe(false);
    expect(THREE.MathUtils.radToDeg(r.pitch)).toBeCloseTo(
      view === "waterline" ? 7.5 : view === "overview" || view === "atlas" ? 58 : 15);
  }
});

import { vi } from "vitest";
import { altitudeAt } from "../engine/camera-rig";
import { KEY_ORBIT_NUDGE, KEY_ORBIT_RAD_S, onCurvePose, orbitKey, releaseKeyOrbit, shortestYaw, stepKeyOrbit } from "./camera-moves";

describe("on-curve landings", () => {
  const knots = [{ distance: 95, pitchDeg: 6, fovDeg: 43 }, { distance: 170, pitchDeg: 10, fovDeg: 40 },
    { distance: 410, pitchDeg: 15, fovDeg: 37 }, { distance: 1280, pitchDeg: 58, fovDeg: 44 }];
  const space = { left: 0, top: 0, right: 1600, bottom: 900 };

  it("lands with the curve's own pitch and fov at the final distance, never a copied preset tilt", () => {
    for (const r of [8, 40, 120, 260]) {
      const p = onCurvePose({ center: [10, 4, -20], radius: r }, space, 1600, 900, { distance: 95, yawDeg: 30, pitchDeg: -17, fovDeg: 25 }, knots, { min: 95, max: 1280 });
      const a = altitudeAt(knots, p.distance);
      expect(p.pitchDeg).toBeCloseTo(a.pitchDeg, 6);
      expect(p.fovDeg).toBeCloseTo(a.fovDeg, 6);
      expect(p.distance).toBeGreaterThanOrEqual(95);
      expect(p.distance).toBeLessThanOrEqual(1280);
      expect(p.yawDeg).toBe(30);
    }
  });

  it("keeps the base pose's tilt on a curveless (v1/v2) layout", () => {
    const p = onCurvePose({ center: [0, 0, 0], radius: 10 }, space, 1600, 900, { distance: 120, yawDeg: 0, pitchDeg: 22, fovDeg: 30 }, null, { min: 50, max: 900 });
    expect(p.pitchDeg).toBe(22);
    expect(p.fovDeg).toBe(30);
  });

  it("caps the fit at the range's far end, centring the subject for the distance actually flown, with a soft tilt", () => {
    const panel = { left: 24, top: 24, right: 1180, bottom: 876 };
    const p = onCurvePose({ center: [40, 8, -30], radius: 150 }, panel, 1600, 900, { distance: 400, yawDeg: 20, pitchDeg: 15, fovDeg: 37 }, knots, { min: 95, max: 520 }, 4);
    expect(p.distance).toBe(520);
    expect(p.pitchDeg).toBeCloseTo(altitudeAt(knots, 520).pitchDeg + 4, 6);
    expect(p.fovDeg).toBeCloseTo(altitudeAt(knots, 520).fovDeg, 6);
    // the subject's centre lands at the free area's centre at THAT distance
    const camera = new THREE.PerspectiveCamera(p.fovDeg, 1600 / 900), rig = new CameraRig(camera);
    rig.applyPreset(p, true); camera.updateMatrixWorld();
    const c = new THREE.Vector3(40, 8, -30).project(camera);
    expect((c.x + 1) * 800).toBeCloseTo((panel.left + panel.right) / 2, 0);
    expect((1 - c.y) * 450).toBeCloseTo((panel.top + panel.bottom) / 2, 0);
    // no tilt on a curveless layout
    expect(onCurvePose({ center: [0, 0, 0], radius: 10 }, space, 1600, 900, { distance: 120, yawDeg: 0, pitchDeg: 22, fovDeg: 30 }, null, { min: 50, max: 900 }, 4).pitchDeg).toBe(22);
  });

  it("turns the short way round", () => {
    const tau = 2 * Math.PI;
    expect(shortestYaw(0, 3 * Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 9);
    expect(shortestYaw(4 * Math.PI, 0.1)).toBeCloseTo(4 * Math.PI + 0.1, 9);
    expect(Math.abs(shortestYaw(-3, 3) - -3)).toBeLessThanOrEqual(Math.PI);
    expect(shortestYaw(1, 1 + tau)).toBeCloseTo(1, 9);
  });
});

describe("held Q / E orbit", () => {
  const key = (k: string, extra: Partial<KeyboardEvent> = {}) =>
    ({ key: k, repeat: false, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false,
      defaultPrevented: false, target: null, preventDefault() {}, ...extra }) as unknown as KeyboardEvent;
  const stubRig = () => { const turns: number[] = []; return { rig: { orbit: (r: number) => turns.push(r) } as unknown as CameraRig, turns }; };

  it("nudges on the press, then eases to a steady speed independent of frame rate", () => {
    const ends = [30, 60, 144].map((hz) => {
      const { rig, turns } = stubRig();
      orbitKey(rig, key("e"));
      expect(turns[0]).toBeCloseTo(KEY_ORBIT_NUDGE, 9);
      orbitKey(rig, key("e", { repeat: true }));
      expect(turns).toHaveLength(1); // auto-repeat adds nothing: the speed carries the hold
      let total = 0;
      for (let i = 0; i < hz * 2; i++) total += stepKeyOrbit(rig, 1 / hz);
      releaseKeyOrbit(rig);
      expect(stepKeyOrbit(rig, 1 / hz)).toBe(0);
      return total;
    });
    // 2 s held: just under 2 × speed (the ease-in costs ~1/response s)
    expect(ends[0]).toBeGreaterThan(KEY_ORBIT_RAD_S * 1.8);
    expect(ends[0]).toBeLessThan(KEY_ORBIT_RAD_S * 2);
    for (const t of ends) expect(t).toBeCloseTo(ends[0], 6);
  });

  it("turns Q the other way, and is direct under reduced motion", () => {
    const { rig, turns } = stubRig();
    orbitKey(rig, key("q"));
    expect(turns[0]).toBeLessThan(0);
    expect(stepKeyOrbit(rig, 0.1, true)).toBeCloseTo(-KEY_ORBIT_RAD_S * 0.1, 9);
    releaseKeyOrbit(rig);
  });

  it("honours the character-shortcut toggle for Q / E but always answers Shift+arrows", () => {
    vi.stubGlobal("localStorage", { getItem: () => "false", setItem() {} });
    try {
      const { rig, turns } = stubRig();
      orbitKey(rig, key("e"));
      expect(turns).toHaveLength(0);
      orbitKey(rig, key("ArrowRight", { shiftKey: true }));
      expect(turns).toEqual([KEY_ORBIT_NUDGE]);
      releaseKeyOrbit(rig);
    } finally { vi.unstubAllGlobals(); }
  });
});
