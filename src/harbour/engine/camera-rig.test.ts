import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildOcclusionBVH, deserializeOcclusionBVH, pointInsideOcclusionBVH, sphereIntersectsOcclusionBVH } from "./bvh";
import * as THREE from "three";
import layoutJson from "../data/layout.json";
import { waterlineRail } from "../layout/framing";
import type { HarbourLayout } from "../layout/types";
import { describe, expect, it, vi } from "vitest";
import {
  altitudeAt, CameraRig, CHASE_BEARING, CHASE_PHASE_FRAME, CHASE_SHOULDER, craneLift, criticalSpring, flightSeconds, flightYawShare, glidePose,
  glideSeconds, minJerk, shortestArc, TILT_DECAY, vanWijkPath, wrapAngle, type ChaseSample, type WaterlineRailSpec,
} from "./camera-rig";

const preset = (x: number, z: number, d: number) => ({ target: [x, 0, z] as [number, number, number], distance: d, fovDeg: 30, pitchDeg: 35, yawDeg: 45 });

describe("minimum-jerk glide", () => {
  it("eases from rest to rest", () => {
    expect(minJerk(0)).toBe(0);
    expect(minJerk(1)).toBe(1);
    expect(minJerk(0.5)).toBeCloseTo(0.5);
    // zero velocity at the ends: a tiny step barely moves
    expect(minJerk(0.01)).toBeLessThan(1e-4);
    expect(1 - minJerk(0.99)).toBeLessThan(1e-4);
    // monotone
    let prev = 0;
    for (let u = 0.01; u <= 1; u += 0.01) { const s = minJerk(u); expect(s).toBeGreaterThanOrEqual(prev); prev = s; }
  });
  it("takes longer for longer hops, within 0.9–2.4 s", () => {
    expect(glideSeconds(0)).toBe(0.9);
    expect(glideSeconds(300)).toBeCloseTo(1.44);
    expect(glideSeconds(5000)).toBe(2.4);
  });
  it("lifts the crane only on long hops, at most 12 %", () => {
    expect(craneLift(200)).toBe(0);
    expect(craneLift(500)).toBeGreaterThan(0);
    expect(craneLift(2000)).toBeCloseTo(0.12);
  });
  it("starts and ends exactly on the poses, with the lift peaking mid-flight", () => {
    const a = { x: 0, y: 0, z: 0, d: 200 }, b = { x: 400, y: 0, z: -100, d: 400 };
    const o = { x: 0, y: 0, z: 0, d: 0 };
    glidePose(a, b, 0, 0.1, o);
    expect(o.x).toBe(0); expect(o.d).toBeCloseTo(200);
    glidePose(a, b, 1, 0.1, o);
    expect(o.x).toBeCloseTo(400); expect(o.z).toBeCloseTo(-100); expect(o.d).toBeCloseTo(400);
    glidePose(a, b, 0.5, 0.1, o);
    expect(o.d).toBeCloseTo(Math.sqrt(200 * 400) * 1.1);
  });
});

describe("CameraRig.glideTo", () => {
  const rig = () => { const r = new CameraRig(new THREE.PerspectiveCamera(30, 1.6, 1, 10000)); r.applyPreset(preset(0, 0, 300), true); return r; };
  it("arrives at the goal and reads isAt from the start", () => {
    const r = rig();
    r.glideTo(preset(200, 50, 250));
    expect(r.isAt(preset(200, 50, 250))).toBe(true);
    for (let i = 0; i < 300; i++) r.update(1 / 60);
    expect(r.gliding).toBe(false);
    expect(r.target.x).toBeCloseTo(200); expect(r.distance).toBeCloseTo(250);
  });
  it("is cancelled by a pan, where it stands", () => {
    const r = rig();
    r.glideTo(preset(400, 0, 300));
    for (let i = 0; i < 30; i++) r.update(1 / 60);
    const x = r.target.x;
    const epoch = r.inputEpoch;
    r.pan(0, 0);
    expect(r.gliding).toBe(false);
    expect(r.inputEpoch).toBe(epoch + 1);
    for (let i = 0; i < 300; i++) r.update(1 / 60);
    expect(r.target.x).toBeCloseTo(x, 0);
  });
  it("a negative lift on the spot is a push-in and return", () => {
    const r = rig();
    r.glideTo(preset(0, 0, 300), { ms: 1600, lift: -0.04 });
    let min = 300;
    for (let i = 0; i < 120; i++) { r.update(1 / 60); min = Math.min(min, r.distance); }
    expect(min).toBeCloseTo(288, 0);
    expect(r.distance).toBeCloseTo(300);
  });
});

describe("camera rig exact dirty state", () => {
  it("does not resync an unchanged camera or rebuild projection for a pan", () => {
    const camera = new THREE.PerspectiveCamera(25, 1, 5, 9000);
    const rig = new CameraRig(camera);
    rig.update(0);
    const projection = vi.spyOn(camera, "updateProjectionMatrix");
    const look = vi.spyOn(camera, "lookAt");
    const before = camera.matrixWorld.clone();
    rig.update(0.016);
    expect(look).not.toHaveBeenCalled();
    expect(projection).not.toHaveBeenCalled();
    expect(camera.matrixWorld.equals(before)).toBe(true);
    rig.pan(10, 5);
    rig.update(0.016);
    expect(look).toHaveBeenCalledTimes(1);
    expect(projection).not.toHaveBeenCalled();
    rig.zoom(0.9);
    rig.update(0.016);
    expect(projection).toHaveBeenCalledTimes(1);
    expect(camera.near).toBe(Math.max(1, rig.distance * 0.05));
    expect(camera.far).toBe(rig.distance * 12);
  });

  it("retains the exact damped motion arithmetic, including zero delta", () => {
    const camera = new THREE.PerspectiveCamera();
    const rig = new CameraRig(camera);
    rig.pan(13, -7);
    rig.zoom(0.8);
    const target = new THREE.Vector3(), goal = new THREE.Vector3(13, 0, -7);
    let distance = 720;
    for (const delta of [0, 0.016, 0.1, 0.05, 0]) {
      const k = 1 - Math.exp(-delta * 6);
      target.lerp(goal, k);
      distance += (720 * 0.8 - distance) * k;
      rig.update(delta);
      expect(rig.target.equals(target)).toBe(true);
      expect(rig.distance).toBe(distance);
      const cp = Math.cos(rig.pitch);
      const offset = new THREE.Vector3(Math.sin(rig.yaw) * cp, Math.sin(rig.pitch), Math.cos(rig.yaw) * cp).multiplyScalar(distance);
      expect(camera.position.equals(target.clone().add(offset))).toBe(true);
    }
  });
});

describe("ground-anchored zoom", () => {
  it.each([30, 60, 120])("settles within 1 CSS px at %sHz, across positions, pending events and target heights", (hz) => {
    for (const y of [0, 45]) for (const [xPx, yPx] of [[-500, -200], [400, 300], [0, 0]]) {
      const camera = new THREE.PerspectiveCamera(25, 1.6, 1, 10000), rig = new CameraRig(camera);
      rig.applyPreset({ ...preset(0, 0, 400), target: [0, y, 0], pitchDeg: 26 }, true);
      camera.updateMatrixWorld();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(xPx / 800, -yPx / 500), camera);
      const anchor = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3())!;
      rig.zoomAt(0.8, xPx, yPx, 1000); rig.zoomAt(0.8, xPx, yPx, 1000);
      for (let i = 0; i < hz * 6; i++) rig.update(1 / hz);
      camera.updateMatrixWorld(); const screen = anchor.clone().project(camera);
      expect(Math.hypot(screen.x * 800 - xPx, -screen.y * 500 - yPx)).toBeLessThan(1);
    }
  });

  it("keeps finite bounded poses at zoom/pan limits and skips upward ground rays", () => {
    const rig = new CameraRig(new THREE.PerspectiveCamera(25, 1.6));
    rig.applyPreset(preset(599, 599, 300), true);
    rig.zoomAt(1e6, 700, 450, 1000); rig.update(10);
    expect(rig.distance).toBe(rig.maxDistance);
    expect(rig.bounds.containsPoint(new THREE.Vector2(rig.target.x, rig.target.z))).toBe(true);
    rig.zoomAt(0.001, 0, -100000, 1000); rig.update(10);
    expect(rig.distance).toBe(rig.minDistance);
    expect(rig.target.toArray().every(Number.isFinite)).toBe(true);
  });
});

const altitudeKnots = [
  { distance: 95, pitchDeg: 6, fovDeg: 43 }, { distance: 170, pitchDeg: 10, fovDeg: 40 },
  { distance: 410, pitchDeg: 15, fovDeg: 37 }, { distance: 1280, pitchDeg: 58, fovDeg: 44 },
];
const passage = { ...preset(0, 0, 410), ...altitudeKnots[2], yawDeg: 0 };
const rad = THREE.MathUtils.degToRad;
function archipelago() {
  const rig = new CameraRig(new THREE.PerspectiveCamera(37, 1.6), { altitudeKnots });
  rig.applyPreset(passage, true);
  return rig;
}

describe("continuous altitude", () => {
  it("interpolates each log interval without overshoot through the FOV minimum", () => {
    for (let i = 1; i < altitudeKnots.length; i++) {
      const a = altitudeKnots[i-1], b = altitudeKnots[i];
      let prev = a;
      for (let j = 1; j <= 100; j++) {
        const next = altitudeAt(altitudeKnots, a.distance * (b.distance / a.distance) ** (j / 100));
        expect(next.pitchDeg).toBeGreaterThanOrEqual(prev.pitchDeg);
        expect((next.fovDeg - prev.fovDeg) * (b.fovDeg - a.fovDeg)).toBeGreaterThanOrEqual(0);
        prev = next;
      }
      expect(prev.pitchDeg).toBeCloseTo(b.pitchDeg, 10);
      expect(prev.fovDeg).toBeCloseTo(b.fovDeg, 10);
    }
  });

  it("decouples zoom on request and resumes at the clamped knot, 3° per input at most", () => {
    const r = archipelago();
    r.setAltitudeCoupling(false);
    r.zoom(2, 6, true);
    expect(r.pitch).toBe(rad(15));
    r.setAltitudeCoupling(true);
    let prev = r.pendingPitch;
    for (let i = 0; i < 40; i++) {
      r.zoom(2, 6, true);
      if (i) expect(Math.abs(r.pendingPitch - prev)).toBeLessThanOrEqual(rad(3) + 1e-9);
      prev = r.pendingPitch;
    }
    expect(r.pitch).toBeCloseTo(rad(58), 12);
    expect(r.camera.fov).toBeCloseTo(44, 12);
    expect(r.atlasMix).toBe(1);
    for (let i = 0; i < 80; i++) r.zoom(0.01, 6, true);
    expect(r.atlasMix).toBe(0);
    // P2-C a continuous quintic fade: no slope at either end of the Atlas ramp
    const held = r.pitch, mixAt = (p: number) => { r.pitch = p; const m = r.atlasMix; r.pitch = held; return m; };
    expect(mixAt(0.45 + 1e-3)).toBeLessThan(1e-6);
    expect(1 - mixAt(0.86 - 1e-3)).toBeLessThan(1e-6);
    expect(mixAt((0.45 + 0.86) / 2)).toBeCloseTo(0.5, 12);
    expect(r.pitch).toBeCloseTo(rad(6), 12);
  });

  it.each([-1,1])("bounded (legacy) rigs resist the last six degrees and release immediately (%i)", sign => {
    const r = new CameraRig(new THREE.PerspectiveCamera(37, 1.6), { altitudeKnots, freeOrbit: false });
    r.applyPreset(passage, true);
    r.orbit(sign * rad(34));
    expect(r.pendingYaw).toBeCloseTo(sign * rad(34));
    r.orbit(sign * rad(6));
    expect(Math.abs(r.pendingYaw)).toBeLessThan(rad(40));
    expect(Math.abs(r.pendingYaw)).toBeGreaterThan(rad(34));
    r.orbit(sign * 10);
    expect(r.pendingYaw).toBeCloseTo(sign * rad(40));
    r.orbit(-sign * rad(4));
    expect(r.pendingYaw).toBeCloseTo(sign * rad(36));
  });

  it("glides all channels without changing the first frame and cuts for reduced motion", () => {
    const r = archipelago(), before = r.camera.position.clone();
    const end = { ...passage, ...altitudeKnots[3], yawDeg: -28 };
    r.glideTo(end, { ms: 1000, lift: 0, arc: [32, 20, 0] });
    r.update(0);
    expect(r.camera.position.equals(before)).toBe(true);
    expect([r.camera.fov, r.pitch, r.yaw]).toEqual([37, rad(15), 0]);
    r.update(0.5);
    expect(r.target.toArray()).toEqual([16,10,0]);
    expect(r.pitch).toBeCloseTo(rad(36.5));
    expect(r.yaw).toBeCloseTo(rad(-14));
    expect(r.camera.fov).toBeCloseTo(40.5);
    expect(r.distance).toBeCloseTo(Math.sqrt(410*1280));
    r.update(0.5);
    expect(r.isAt(end)).toBe(true);
    r.glideTo(passage, { reducedMotion: true });
    expect(r.gliding).toBe(false);
    expect(r.camera.position.equals(before)).toBe(true);
  });

  it("keeps the camera eye clear of a cliff it touches, then extends gradually once clear", () => {
    const r = archipelago();
    // Sheer cliff taller than the eye escape lift directly at the eye's z ≈ 396
    const wall = buildOcclusionBVH(new Float32Array([-40, 0, 396, 40, 0, 396, 40, 340, 396, -40, 0, 396, 40, 340, 396, -40, 340, 396]));
    r.setOcclusionBVH(wall);
    expect(r.camera.position.z).toBeLessThan(393);
    expect(r.camera.position.z).toBeGreaterThan(386);
    expect(sphereIntersectsOcclusionBVH(wall, r.camera.position.x, r.camera.position.y, r.camera.position.z, 3.4)).toBe(false);
    r.orbit(rad(45));
    r.update(0.1);
    expect(r.camera.position.length()).toBeLessThan(410);
    r.update(3);
    expect(r.camera.position.length()).toBeCloseTo(410);
    expect(r.distance).toBe(410);
  });

  it("anchors the drawn point under the cursor through a pending orbit and zoom over a raised sea, avoiding sky-ray jumps", () => {
    const r = archipelago();
    r.seaLevel = 4;
    r.orbit(rad(10));
    // the anchor is what the visitor sees under the cursor: the drawn pose (the orbit is still pending)
    const reference = archipelago();
    reference.camera.updateMatrixWorld();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(0.15, -0.2), reference.camera);
    const a = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0), -4), new THREE.Vector3())!;
    r.zoomAt(1.1, 120, 100, 1000);
    r.update(10);
    r.camera.updateMatrixWorld();
    a.project(r.camera);
    expect(a.x).toBeCloseTo(0.15);
    expect(a.y).toBeCloseTo(-0.2);
    expect(r.yaw).toBeCloseTo(rad(10));
    // the Waterline's low pitch: a vertical drag no longer dies on the sky ray, it moves along the heading
    r.applyPreset({ ...passage, pitchDeg: 2 }, true);
    const [mx, mz] = r.dragToWorld(0, -400, 1000);
    expect(mx).toBeCloseTo(0);
    expect(mz).toBeGreaterThan(0);
    expect(Number.isFinite(mz)).toBe(true);
  });
});

it("keeps unobstructed zoom exact with a BVH and bounds the sky-ray anchor", () => {
  const r = archipelago();
  r.setOcclusionBVH(buildOcclusionBVH(new Float32Array([100,0,80, 130,0,80, 110,100,80])));
  r.zoomAt(1.25, 1e6, -1e6, 1000);
  r.update(10);
  expect(r.camera.position.distanceTo(r.target)).toBeCloseTo(r.distance);
  expect(r.target.z).toBe(0);
  expect(Math.abs(r.target.x)).toBeLessThan(100);
  expect(r.target.x).toBeLessThan(0);
});

// ------------------------------------------------------------------------------------------ Wave 1 · camera director

const deg = THREE.MathUtils.radToDeg;
/** Project a world point with the rig's camera into px from the centre of a 1600 × 1000 viewport. */
function screenPx(r: CameraRig, p: THREE.Vector3): [number, number] {
  r.camera.updateMatrixWorld();
  const v = p.clone().project(r.camera);
  return [v.x * 800, -v.y * 500];
}
function groundUnder(r: CameraRig, x: number, y: number, sea = 0): THREE.Vector3 {
  r.camera.updateMatrixWorld();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(x / 800, -y / 500), r.camera);
  return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -sea), new THREE.Vector3())!;
}

describe("360° free orbit and shortest-arc yaw", () => {
  it("archipelago rigs orbit through every harbour bearing; legacy rigs stay bounded", () => {
    const r = archipelago();
    expect(r.freeOrbit).toBe(true);
    expect(r.yawRange).toBe(Math.PI);
    r.orbit(rad(177));
    expect(deg(r.pendingYaw)).toBeCloseTo(177);
    r.orbit(rad(20));
    expect(deg(r.pendingYaw)).toBeCloseTo(-163);
    for (const bearing of [177, -135, 139, -116, -89, 82, 47, -41]) {
      r.applyPreset({ ...passage, yawDeg: bearing }, true);
      expect(deg(r.yaw)).toBeCloseTo(bearing);
      expect(r.isAt({ ...passage, yawDeg: bearing + 360 })).toBe(true);
    }
    const legacy = new CameraRig(new THREE.PerspectiveCamera(37, 1.6));
    expect(legacy.freeOrbit).toBe(false);
  });

  it("chases a goal across ±π by the short way round, never through the home heading", () => {
    const r = archipelago();
    r.applyPreset({ ...passage, yawDeg: 170 }, true);
    r.orbit(rad(20));
    for (let i = 0; i < 120; i++) {
      r.update(1 / 60);
      expect(Math.abs(r.yaw)).toBeGreaterThanOrEqual(rad(170) - 1e-9);
    }
    expect(deg(r.yaw)).toBeCloseTo(-170, 3);
    expect(Math.abs(wrapAngle(3 * Math.PI))).toBeCloseTo(Math.PI);
    expect(shortestArc(rad(170), rad(-170))).toBeCloseTo(rad(20));
  });

  it("wraps the yaw offset from the home heading to ±π", () => {
    const r = archipelago();
    r.applyPreset({ ...passage, yawDeg: 30 }, true);
    expect(deg(r.yawOffset)).toBeCloseTo(30);
    r.applyPreset({ ...passage, yawDeg: 177 }, true);
    expect(deg(r.yawOffset)).toBeCloseTo(177);
    r.applyPreset({ ...passage, yawDeg: 190 }, true);
    expect(deg(r.yawOffset)).toBeCloseTo(-170);
  });
});

describe("glued manipulation", () => {
  it("has zero frames of drag lag while grabbed, and the usual chase once released", () => {
    const r = archipelago();
    r.setGrab(true);
    r.pan(12, -7);
    expect(r.target.x).toBe(12);
    expect(r.target.z).toBe(-7);
    r.update(1 / 60);
    expect(r.target.toArray()).toEqual([12, 0, -7]);
    r.setGrab(false);
    r.pan(10, 0);
    r.update(1 / 60);
    expect(r.target.x).toBeLessThan(22);
    expect(r.target.x).toBeGreaterThan(12);
  });

  it("casts grabbed drags from the drawn pose, so the ground under the cursor stays under it", () => {
    const r = archipelago();
    r.zoom(1.2);   // the goal is ahead of the drawn pose
    r.update(1 / 60);
    r.setGrab(true);
    const before = groundUnder(r, 100, 120);
    const [wx, wz] = r.dragToWorld(40, 25, 1000, 100, 120);
    r.pan(wx, wz);
    r.update(0);
    const [sx, sy] = screenPx(r, before);
    expect(Math.hypot(sx - 140, sy - 145)).toBeLessThan(1);
  });

  it("re-pivots an orbit on the point pressed without moving the eye, keeping it under the pointer", () => {
    const r = archipelago();
    r.update(0);
    const eye = r.camera.position.clone();
    r.setGrab(true);
    expect(r.setOrbitPivot(200, 150, 1000)).toBe(true);
    const pivot = groundUnder(r, 200, 150);
    r.orbit(0);
    r.update(0);
    expect(r.camera.position.distanceTo(eye)).toBeLessThan(1e-9);
    r.orbit(rad(30));
    r.update(0);
    const [sx, sy] = screenPx(r, pivot);
    expect(Math.hypot(sx - 200, sy - 150)).toBeLessThan(1);
    expect(deg(r.yaw)).toBeCloseTo(30);
  });
});

describe("every-frame cursor-anchored zoom", () => {
  it.each([30, 60, 144])("holds the ground under the cursor within 1 px on every frame while the curve swings pitch (%sHz)", (hz) => {
    const r = archipelago();
    r.update(0);
    const x = 300, y = 200, anchor = groundUnder(r, x, y);
    let worst = 0, notches = 0;
    for (let i = 0; i < hz * 4; i++) {
      if (i % Math.round(hz / 10) === 0 && notches < 20) { r.zoomAt(1.12, x, y, 1000); notches++; }
      r.update(1 / hz);
      const [sx, sy] = screenPx(r, anchor);
      worst = Math.max(worst, Math.hypot(sx - x, sy - y));
    }
    expect(r.distance).toBeGreaterThan(600);
    expect(deg(r.pitch)).toBeGreaterThan(25);
    expect(worst).toBeLessThan(1);
  });
});

describe("soft user tilt δ and the 3° input law", () => {
  it("keeps δ within [−6°, +20°], at most 3° per input, and decays it on zoom", () => {
    const r = archipelago();
    r.tilt(rad(10));
    expect(r.tiltDeg).toBeCloseTo(3);
    for (let i = 0; i < 20; i++) r.tilt(rad(3));
    expect(r.tiltDeg).toBeCloseTo(20);
    for (let i = 0; i < 20; i++) r.tilt(rad(-3));
    expect(r.tiltDeg).toBeCloseTo(-6);
    r.tilt(rad(12));
    expect(r.tiltDeg).toBeCloseTo(-3);
    const before = r.tiltDeg, d0 = r.pendingDistance;
    r.zoom(0.95);
    expect(r.tiltDeg).toBeCloseTo(before * Math.exp(-Math.abs(Math.log(r.pendingDistance / d0)) / TILT_DECAY));
  });

  it("never swings pitch or lens more than 3° on one wheel notch, even from an off-curve landing", () => {
    for (const start of [
      { ...passage },                                                  // on the curve
      { ...passage, distance: 210, pitchDeg: 58, fovDeg: 44 },        // a selection made from the Atlas
      { target: [-49.2, 46.26, -10.4] as [number, number, number], distance: 136, pitchDeg: -17, yawDeg: 21, fovDeg: 58 }, // the Waterline
    ]) {
      const r = archipelago();
      r.applyPreset(start, true);
      for (const f of [1.25, 1.25, 0.8, 1.25, 1.25, 1.25, 0.8, 0.8]) {
        const p = r.pendingPitch, fov = r.pendingFov;
        r.zoom(f);
        expect(Math.abs(r.pendingPitch - p)).toBeLessThanOrEqual(rad(3) + 1e-9);
        expect(Math.abs(r.pendingFov - fov)).toBeLessThanOrEqual(3 + 1e-9);
      }
    }
  });

  it("returns every programmatic landing toward the curve gradually instead of snapping", () => {
    const r = archipelago();
    r.applyPreset({ ...passage, distance: 210, pitchDeg: 58, fovDeg: 44 }, true);
    const onCurve = r.curvePose({ ...passage, distance: 210, pitchDeg: 58, fovDeg: 44 }, 4);
    expect(onCurve.pitchDeg).toBeCloseTo(altitudeAt(altitudeKnots, 210).pitchDeg + 4);
    for (let i = 0; i < 60; i++) r.zoom(i % 2 ? 1.1 : 1 / 1.1);
    expect(Math.abs(r.tiltDeg)).toBeLessThan(25);
  });
});

describe("Van Wijk–Nuij flights", () => {
  it("solves the optimal path: exact ends, a rise between distant poses, a pure zoom without travel", () => {
    const o = { u: 0, w: 0 };
    const p = vanWijkPath(300, 300, 900);
    expect(p.at(0, o)).toEqual({ u: 0, w: 300 });
    p.at(p.S, o);
    expect(o.u).toBeCloseTo(900, 6);
    expect(o.w).toBeCloseTo(300, 6);
    p.at(p.S / 2, o);
    expect(o.w).toBeGreaterThan(300);
    const z = vanWijkPath(200, 800, 0);
    expect(z.S).toBeCloseTo(Math.log(4) / 1.3);
    expect(z.at(z.S, o).w).toBeCloseTo(800);
    expect(flightSeconds(0)).toBe(1.1);
    expect(flightSeconds(100)).toBe(2.6);
  });

  it("swoops up toward the Atlas between distant harbours and lands exactly, yaw the short way, mostly early", () => {
    const r = archipelago();
    r.applyPreset({ ...passage, yawDeg: 170 }, true);
    const end = { ...passage, target: [438, 16, 390] as [number, number, number], yawDeg: -135 };
    r.flyTo(end);
    expect(r.mode).toBe("fly");
    expect(r.isAt(end)).toBe(true);
    let peak = 0, frames = 0;
    const total = shortestArc(rad(170), rad(-135));
    while (r.gliding && frames < 600) {
      r.update(1 / 60); frames++;
      peak = Math.max(peak, r.distance);
      expect(Math.abs(shortestArc(rad(170), r.yaw))).toBeLessThanOrEqual(Math.abs(total) + 1e-9);
    }
    expect(frames / 60).toBeGreaterThanOrEqual(1.1 - 1 / 60);
    expect(frames / 60).toBeLessThanOrEqual(2.6 + 1 / 60);
    expect(peak).toBeGreaterThan(600);
    expect(r.target.toArray()).toEqual([438, 16, 390]);
    expect(deg(r.yaw)).toBeCloseTo(-135);
    expect(deg(r.pitch)).toBeCloseTo(15);
    // P2-C Pharos sightline: this ~590 m flight spends part of its turn along the swoop (no early spin into empty water)
    const s = archipelago();
    s.applyPreset({ ...passage, yawDeg: 170 }, true);
    s.flyTo(end, { ms: 1000 });
    for (let i = 0; i < 24; i++) s.update(1 / 60);
    const yawAt40 = shortestArc(rad(170), s.yaw) / total;
    expect(yawAt40).toBeGreaterThan(0.35);
    expect(yawAt40).toBeLessThan(0.75);
    // a short hop still turns mostly early
    const h = archipelago();
    h.applyPreset({ ...passage, yawDeg: 170 }, true);
    h.flyTo({ ...end, target: [120, 16, 90] }, { ms: 1000 });
    for (let i = 0; i < 24; i++) h.update(1 / 60);
    expect(shortestArc(rad(170), h.yaw) / total).toBeGreaterThan(0.75);
  });

  it("P2-C flightYawShare: rest to rest, monotone, early for hops, along the swoop for long flights", () => {
    for (const sep of [0, 200, 480, 900]) {
      expect(flightYawShare(0, 0, sep)).toBe(0);
      expect(flightYawShare(1, 1, sep)).toBeCloseTo(1, 12);
      let prev = 0;
      for (let i = 1; i <= 100; i++) { const t = i / 100, v = flightYawShare(t, minJerk(t), sep); expect(v).toBeGreaterThanOrEqual(prev - 1e-12); prev = v; }
    }
    expect(flightYawShare(0.4, minJerk(0.4), 100)).toBeGreaterThan(0.8);
    expect(flightYawShare(0.4, minJerk(0.4), 900)).toBeLessThan(flightYawShare(0.4, minJerk(0.4), 100) - 0.2);
  });

  it("tracks the altitude curve in flight (the pitch rises with the swoop) and cuts under reduced motion", () => {
    const r = archipelago();
    r.flyTo({ ...passage, target: [600, 16, 300] });
    let maxPitch = 0;
    while (r.gliding) { r.update(1 / 60); maxPitch = Math.max(maxPitch, r.pitch); }
    expect(deg(maxPitch)).toBeGreaterThan(25);
    const c = archipelago(), before = c.camera.position.clone();
    c.flyTo({ ...passage, target: [600, 16, 300] }, { reducedMotion: true });
    expect(c.gliding).toBe(false);
    expect(c.target.x).toBe(600);
    expect(c.camera.position.equals(before)).toBe(false);
    const still = archipelago();
    still.reducedMotion = true;
    expect(still.mode).toBe("still");
    still.glideTo({ ...passage, target: [100, 16, 0] });
    expect(still.gliding).toBe(false);
  });

  it("lifts the flight's pitch smoothly over stone on the path instead of dollying through it", () => {
    const r = archipelago();
    // a 60 m sea wall across the boom's path, south of the route between the two harbours
    r.setOcclusionBVH(buildOcclusionBVH(new Float32Array([150, 0, 60, 280, 0, 60, 280, 60, 60, 150, 0, 60, 280, 60, 60, 150, 60, 60])));
    r.flyTo({ ...passage, target: [420, 16, -60] });
    let maxLift = 0;
    let last = r.pitch;
    let worstStep = 0;
    while (r.gliding) { r.update(1 / 60); maxLift = Math.max(maxLift, r.pitch - altitudeAt(altitudeKnots, r.distance).pitchDeg * Math.PI / 180); worstStep = Math.max(worstStep, Math.abs(r.pitch - last)); last = r.pitch; }
    expect(deg(maxLift)).toBeGreaterThan(2);
    expect(deg(maxLift)).toBeLessThanOrEqual(15 + 1e-6);
    expect(worstStep).toBeLessThan(rad(3));
    expect(deg(r.pitch)).toBeCloseTo(15);
  });

  it("routes free-orbit glides without explicit timing through flyTo", () => {
    const r = archipelago();
    r.glideTo({ ...passage, target: [300, 16, 0] });
    r.update(0.5);
    expect(r.gliding).toBe(true);
  });
});

describe("collision: a smooth pitch lift before any retraction", () => {
  it("lifts the eye over a low wall and extends it again, leaving the semantic pitch alone", () => {
    const r = archipelago();
    // A ledge right where the eye stands (z ≈ 396, y ≈ 106), rising to y = 122 so a small pitch lift clears it
    const wall = buildOcclusionBVH(new Float32Array([-60, 0, 396, 60, 0, 396, 60, 122, 396, -60, 0, 396, 60, 122, 396, -60, 122, 396]));
    r.setOcclusionBVH(wall);
    expect(r.camera.position.z).toBeLessThan(394);
    let prev = r.camera.position.clone(), worst = 0;
    for (let i = 0; i < 180; i++) { r.update(1 / 60); worst = Math.max(worst, r.camera.position.distanceTo(prev)); prev = r.camera.position.clone(); }
    expect(r.collisionLift).toBeGreaterThan(0);
    expect(r.collisionLift).toBeLessThanOrEqual(rad(15) + 1e-9);
    expect(r.camera.position.length()).toBeCloseTo(410, 0);
    expect(r.pitch).toBe(rad(15));
    expect(worst).toBeLessThan(15);
  });
});

describe("Waterline rail", () => {
  const spec: WaterlineRailSpec = {
    points: [[-2.6, 6.5, 111], [-3.8, 6, 84.7], [-16.8, 5.5, 50.1], [-32.6, 5, 8]],
    fovDeg: 58, handoffDistance: 136, lookYawDeg: 21, lookPitchDeg: -17,
  };

  it("rides the spline under the arch, looks about the eye within its limits, and hands off to FREE without a jump", () => {
    const r = archipelago();
    r.enterWaterlineRail(spec, { reducedMotion: true });
    expect(r.mode).toBe("rail");
    expect(r.camera.position.distanceTo(new THREE.Vector3(-2.6, 6.5, 111))).toBeLessThan(1e-6);
    expect(deg(r.pitch)).toBeCloseTo(-17);
    expect(r.camera.fov).toBe(58);
    r.setGrab(true);
    r.orbit(rad(200));
    r.tilt(rad(-90));
    r.setGrab(false);
    r.update(1);
    expect(deg(r.pitch)).toBeCloseTo(-25);
    r.orbit(rad(-400));
    r.tilt(rad(90));
    for (let i = 0; i < 60; i++) r.update(1 / 60);
    expect(deg(r.pitch)).toBeCloseTo(12, 0);
    r.zoom(0.7);
    for (let i = 0; i < 240; i++) r.update(1 / 60);
    expect(r.railProgress!).toBeGreaterThan(0.2);
    expect(r.camera.position.y).toBeLessThan(7);
    // out along the rail: the first step back, then one that would pass s = 0 stops there
    for (let i = 0; i < 2; i++) { r.zoom(1.3); for (let j = 0; j < 240; j++) r.update(1 / 60); }
    expect(r.mode).toBe("rail");
    expect(r.railProgress).toBe(0);
    r.update(0);
    const eye = r.camera.position.clone(), pitch = r.pitch, fov = r.camera.fov;
    r.zoom(1.3);
    expect(r.mode).toBe("free");
    r.update(0);
    expect(r.camera.position.distanceTo(eye)).toBeLessThan(1e-6);
    expect(r.pitch).toBe(pitch);
    expect(r.camera.fov).toBe(fov);
    r.update(1 / 60);
    expect(r.camera.position.distanceTo(eye)).toBeLessThan(1);
    expect(Math.abs(r.pendingPitch - pitch)).toBeLessThanOrEqual(rad(3) + 1e-9);
    expect(Math.abs(r.pendingFov - fov)).toBeLessThanOrEqual(3 + 1e-9);
  });

  it("blends into the rail from the current view, and a pan leaves it", () => {
    const r = archipelago();
    r.update(0);
    const from = r.camera.position.clone();
    r.enterWaterlineRail(spec);
    expect(r.camera.position.distanceTo(from)).toBeLessThan(1e-6);
    for (let i = 0; i < 90; i++) r.update(1 / 60);
    expect(r.camera.position.distanceTo(new THREE.Vector3(-2.6, 6.5, 111))).toBeLessThan(1e-3);
    r.pan(5, 0);
    expect(r.mode).toBe("free");
  });
});

describe("spring-damped chase", () => {
  const ship = (t: number, berthed = false): ChaseSample => berthed
    ? { x: 100, y: 2, z: 50, vx: 0, vz: 0, heading: 0, berthed: true }
    : { x: 100 + 6 * t, y: 2, z: 50, vx: 6, vz: 0, heading: Math.PI / 2, berthed: false };

  it("settles on the ship's look-ahead and a three-quarter stern bearing, keeping the user's orbit and zoom", () => {
    const r = archipelago();
    let t = 0;
    r.setChaseTarget(() => ship(t));
    expect(r.mode).toBe("chase");
    for (let i = 0; i < 60 * 12; i++) { t += 1 / 60; r.update(1 / 60); }
    const s = ship(t);
    // the 0.6 s look-ahead cancels most of the critically damped spring's 2v/ω ramp lag: the hull stays centred
    expect(Math.abs(r.target.x - s.x)).toBeLessThan(1);
    expect(r.target.z).toBeCloseTo(50, 1);
    expect(Math.abs(shortestArc(r.yaw, s.heading + CHASE_BEARING))).toBeLessThan(rad(2));
    r.orbit(rad(30));
    r.zoom(0.5);
    for (let i = 0; i < 60 * 12; i++) { t += 1 / 60; r.update(1 / 60); }
    expect(r.mode).toBe("chase");
    expect(Math.abs(shortestArc(r.yaw, ship(t).heading + CHASE_BEARING + rad(30)))).toBeLessThan(rad(2));
    expect(r.pendingDistance).toBeGreaterThanOrEqual(40);
    const epoch = r.chaseDetachEpoch;
    r.pan(10, 0);
    expect(r.mode).toBe("free");
    expect(r.chaseDetachEpoch).toBe(epoch + 1);
  });

  it("idles round a berthed ship at 2°/s, never under reduced motion", () => {
    for (const reduced of [false, true]) {
      const r = archipelago();
      r.reducedMotion = reduced;
      r.setChaseTarget(() => ship(0, true));
      for (let i = 0; i < 60 * 20; i++) r.update(1 / 60);
      const y0 = r.yaw;
      for (let i = 0; i < 60 * 10; i++) r.update(1 / 60);
      const turned = deg(shortestArc(y0, r.yaw));
      if (reduced) expect(Math.abs(turned)).toBeLessThan(0.05);
      else expect(turned).toBeCloseTo(20, 0);
    }
  });

  it("P2-C frames by voyage phase: abeam casting off, astern at the berth, eased (never a cut)", () => {
    const at = (phase: NonNullable<ChaseSample["phase"]>) => {
      const r = archipelago();
      r.setChaseTarget(() => ({ x: 100, y: 2, z: 50, vx: 0, vz: 0, heading: 0, berthed: phase === "berthed", phase }));
      let worst = 0, last = r.yaw;
      for (let i = 0; i < 60 * 20; i++) { r.update(1 / 60); if (i > 60 * 3) worst = Math.max(worst, Math.abs(shortestArc(last, r.yaw))); last = r.yaw; }
      return { r, worst };
    };
    const casting = at("casting-off"), sailing = at("sailing");
    expect(Math.abs(shortestArc(casting.r.yaw, CHASE_BEARING + CHASE_PHASE_FRAME["casting-off"].bearing))).toBeLessThan(rad(1));
    expect(Math.abs(shortestArc(sailing.r.yaw, CHASE_BEARING))).toBeLessThan(rad(1));
    expect(casting.worst).toBeLessThan(rad(1));
    expect(CHASE_PHASE_FRAME.berthed.ahead).toBe(0);
  });

  it("P2-C shoulders round stone between the eye and the hull (the clear side), and stays calm under reduced motion", () => {
    for (const reduced of [false, true]) {
      const r = archipelago();
      r.reducedMotion = reduced;
      const ship = (): ChaseSample => ({ x: 100, y: 2, z: 50, vx: 0, vz: 0, heading: 0, berthed: false, phase: "sailing" });
      r.setChaseTarget(ship);
      for (let i = 0; i < 60 * 10; i++) r.update(1 / 60);
      expect(r.chaseShoulder).toBe(0);
      // a narrow tall pillar halfway along the sightline
      const e = r.camera.position, sx = 100, sy = 6, sz = 50;
      const mx = (e.x + sx) / 2, mz = (e.z + sz) / 2, hx = e.x - sx, hz = e.z - sz, hl = Math.hypot(hx, hz);
      const nx = (-hz / hl) * 6, nz = (hx / hl) * 6, top = Math.max(e.y, sy) + 60;
      const a = [mx - nx, -5, mz - nz], b = [mx + nx, -5, mz + nz], c = [mx + nx, top, mz + nz], d = [mx - nx, top, mz - nz];
      r.setOcclusionBVH(buildOcclusionBVH(new Float32Array([...a, ...b, ...c, ...a, ...c, ...d])));
      let last = r.yaw, worst = 0;
      for (let i = 0; i < 60 * 8; i++) { r.update(1 / 60); worst = Math.max(worst, Math.abs(shortestArc(last, r.yaw))); last = r.yaw; }
      if (reduced) expect(r.chaseShoulder).toBe(0);
      else {
        expect(Math.abs(r.chaseShoulder)).toBeGreaterThan(CHASE_SHOULDER * 0.9);
        expect(worst).toBeLessThan(rad(0.6));
      }
    }
  });

  it("damps critically: no overshoot of a step", () => {
    const s = { x: 0, v: 0 };
    let max = 0;
    for (let i = 0; i < 600; i++) { criticalSpring(s, 1, 3, 1 / 60); max = Math.max(max, s.x); }
    expect(max).toBeLessThanOrEqual(1);
    expect(s.x).toBeCloseTo(1, 6);
  });
});

describe("director modes", () => {
  it("labels free, focus, watch and still, with focus clamping zoom and letting go on a long pan", () => {
    const r = archipelago();
    expect(r.mode).toBe("free");
    r.focusOn({ center: [0, 16, -56], radius: 100, fitDistance: 300 });
    expect(r.mode).toBe("focus");
    for (let i = 0; i < 40; i++) r.zoom(0.5);
    expect(r.pendingDistance).toBeGreaterThanOrEqual(120 - 1e-9);
    r.setWatch(true);
    expect(r.mode).toBe("watch");
    r.setWatch(false);
    r.pan(80, 0);
    expect(r.mode).toBe("free");
  });
});

// ------------------------------------------------------------------------------------------ Wave 1 review gate

const SHIPPED_LAYOUT = layoutJson as unknown as HarbourLayout;
let cachedOcclusion: ReturnType<typeof deserializeOcclusionBVH> | null = null;
const shippedOcclusion = () => (cachedOcclusion ??= deserializeOcclusionBVH(new Uint8Array(readFileSync(fileURLToPath(new URL("../../../public/harbour/occlusion.bvh", import.meta.url))))));
function shippedRig(rail = false) {
  const camera = new THREE.PerspectiveCamera(40, 1.6, 1, 20000), r = new CameraRig(camera, SHIPPED_LAYOUT.camera);
  r.seaLevel = SHIPPED_LAYOUT.seaLevel;
  r.bounds.min.set(...SHIPPED_LAYOUT.camera.panClamp.min); r.bounds.max.set(...SHIPPED_LAYOUT.camera.panClamp.max);
  r.setOcclusionBVH(shippedOcclusion());
  if (rail) r.enterWaterlineRail(waterlineRail(SHIPPED_LAYOUT)!, { reducedMotion: true });
  return r;
}

describe("Wave 1 gate: the Waterline rail hand-off over the shipped archipelago", () => {
  const L = SHIPPED_LAYOUT;
  const shipped = () => shippedRig(true);

  // Astra's case is (+60°, +12° absolute look pitch): the eye fell 65 m, to y = −5.87, on the first 60 Hz frame
  it.each([[60, 12], [0, 12], [-60, 12], [60, -5], [-60, -25]])("turn %s°, pitch %s°, zoom out ×1.1: never under the sea, no jump", (turn, pitch) => {
    const r = shipped();
    r.setGrab(true);
    r.orbit(rad(turn));
    r.tilt(rad(pitch) - rad(L.camera.presets.waterline.pitchDeg));
    r.setGrab(false);
    r.update(1 / 60);
    expect(r.mode).toBe("rail");
    expect(deg(r.pitch)).toBeCloseTo(pitch, 6);
    const eye = r.camera.position.clone(), wl = L.camera.presets.waterline;
    expect(eye.y).toBeCloseTo(wl.target[1] + wl.distance * Math.sin(rad(wl.pitchDeg)), 1);
    r.zoom(1.1);
    expect(r.mode).toBe("free");
    // the free pivot is on (or above) the water, ahead of the drawn eye
    expect(r.target.y).toBeGreaterThanOrEqual(L.seaLevel - 1e-9);
    let prev = eye.clone();
    for (let k = 0; k < 8; k++) {
      if (k) r.zoom(1.25);
      for (let i = 0; i < 60; i++) {
        r.update(1 / 60);
        const p = r.camera.position;
        expect(p.y).toBeGreaterThan(2);
        if (k === 0 && i === 0) expect(p.distanceTo(eye)).toBeLessThan(2);
        // a zoom moves the eye smoothly: no frame jumps more than a few percent of the boom
        expect(p.distanceTo(prev)).toBeLessThan(0.05 * Math.max(20, r.distance));
        prev = p.clone();
      }
    }
  });
});

describe("Wave 1 gate: a flight or a chase leaving the rail keeps the drawn eye", () => {
  const L = SHIPPED_LAYOUT;
  it.each([[60, 29], [-60, 10]])("from a look turned %s° and tilted %s°: no first-frame jump, never under the sea", (turn, tilt) => {
    for (const leave of ["glide", "fly", "chase"] as const) {
      const r = shippedRig(true), camera = r.camera;
      r.setGrab(true); r.orbit(rad(turn)); r.tilt(rad(tilt)); r.setGrab(false);
      r.update(1 / 60);
      const eye = camera.position.clone();
      const passagePose = { ...L.camera.presets.passage!, target: [...L.camera.presets.passage!.target] as [number, number, number] };
      if (leave === "glide") r.glideTo(passagePose, { ms: 1500 });
      else if (leave === "fly") r.flyTo(passagePose);
      else r.setChaseTarget(() => ({ x: -40, y: 2, z: 60, vx: 0, vz: 0, heading: 0, berthed: false }));
      expect(r.mode).not.toBe("rail");
      for (let i = 0; i < 90; i++) {
        r.update(1 / 60);
        if (i === 0) expect(camera.position.distanceTo(eye)).toBeLessThan(2);
        expect(camera.position.y).toBeGreaterThan(2);
      }
    }
  });
});

describe("Wave 1 gate: the director's counters and modes", () => {
  it("counts pans apart from orbit, tilt and zoom (even a zoom held at its clamp)", () => {
    const r = archipelago();
    const pans = r.panEpoch, inputs = r.inputEpoch;
    r.orbit(rad(20)); r.tilt(rad(2)); r.zoom(0.8); r.zoomAt(1.2, 100, 50, 1000);
    for (let i = 0; i < 40; i++) r.zoom(4);
    expect(r.pendingDistance).toBe(r.maxDistance);
    r.zoom(4);
    expect(r.panEpoch).toBe(pans);
    expect(r.inputEpoch).toBeGreaterThan(inputs);
    r.pan(5, 0);
    expect(r.panEpoch).toBe(pans + 1);
    r.setGrab(true); r.pan(1, 1); r.setGrab(false);
    expect(r.panEpoch).toBe(pans + 2);
  });

  it("chases within a bounded (v1/v2) rig's orbit, and only idles round a berth under free orbit", () => {
    const bounded = new CameraRig(new THREE.PerspectiveCamera(30, 1.6));
    bounded.applyPreset(preset(0, 0, 300), true);
    const base = bounded.yaw - bounded.yawOffset;
    // her stern view would sit 150° round from her bow: far outside ±40°
    bounded.setChaseTarget(() => ({ x: 20, y: 2, z: 10, vx: 0, vz: 0, heading: Math.PI, berthed: true }));
    for (let i = 0; i < 60 * 20; i++) bounded.update(1 / 60);
    expect(Math.abs(shortestArc(base, bounded.yaw))).toBeLessThanOrEqual(bounded.yawRange + 1e-6);
    const y0 = bounded.yaw;
    for (let i = 0; i < 60 * 5; i++) bounded.update(1 / 60);
    expect(bounded.yaw).toBeCloseTo(y0, 4);
    expect(bounded.mode).toBe("chase");
  });

  it("lets a focus go when the zoom pulls well out past its framing, and keeps an area's own closest zoom", () => {
    const r = archipelago();
    r.focusOn({ center: [0, 16, -56], radius: 100, fitDistance: 300, minDistance: 95 });
    for (let i = 0; i < 40; i++) r.zoom(0.5);
    expect(r.pendingDistance).toBeCloseTo(95, 6);
    expect(r.mode).toBe("focus");
    // each notch is pitch-limited on the curve, so it takes a few to stand back past 3 × the framing
    for (let i = 0; i < 40 && r.focus; i++) r.zoom(1.6);
    expect(r.pendingDistance).toBeGreaterThan(300 * 1.6);
    expect(r.mode).toBe("free");
    expect(r.focus).toBeNull();
  });
});

describe("Wave 1 gate: the cursor anchor holds on the drawn, collision-lifted pose", () => {
  /** A broad plateau under the eye at −120° orbit, just tall enough to hold the eye up 12.5°. */
  const lifted = () => {
    const r = archipelago();
    r.orbit(rad(-120));
    r.update(10);
    const ux = Math.sin(r.yaw), uz = Math.cos(r.yaw), vx = uz, vz = -ux, H = 176, W = 200;
    const d0 = 300, d1 = 430;
    // Outward +Y plateau roof from d = 300..430 along the -120 deg orbit ray (eye sits over d ≈ 364..396)
    const a = [d0 * ux - W * vx, H, d0 * uz - W * vz], b = [d0 * ux + W * vx, H, d0 * uz + W * vz];
    const c = [d1 * ux + W * vx, H, d1 * uz + W * vz], d = [d1 * ux - W * vx, H, d1 * uz - W * vz];
    r.setOcclusionBVH(buildOcclusionBVH(new Float32Array([...a, ...c, ...b, ...a, ...d, ...c])));
    for (let i = 0; i < 300; i++) r.update(1 / 60);
    return r;
  };

  it("keeps the ground under the cursor within 1 px on every frame of a ×0.88 wheel zoom at −120° with 12.5° of lift", () => {
    for (const [x, y] of [[300, 150], [-400, 250], [-150, -60]]) {
      const r = lifted();
      expect(deg(r.collisionLift)).toBeCloseTo(12.5, 6);
      const A = groundUnder(r, x, y);
      r.zoomAt(0.88, x, y, 1000);
      for (let i = 0; i < 240; i++) {
        r.update(1 / 60);
        const [px, py] = screenPx(r, A);
        expect(Math.hypot(px - x, py - y)).toBeLessThan(1);
      }
      // and it stays put once the zoom (and the boom's lift) has settled
      r.update(1);
      const [px, py] = screenPx(r, A);
      expect(Math.hypot(px - x, py - y)).toBeLessThan(1);
    }
  });
});

describe("Heptastadion Arch & landmark smoothness (shipped occlusion BVH)", () => {
  const L = SHIPPED_LAYOUT;
  const br = L.bridges![0];
  const archCenter: [number, number, number] = [(br.a[0] + br.b[0]) / 2, 12, (br.a[1] + br.b[1]) / 2];

  function runPath(start: Parameters<CameraRig["applyPreset"]>[0], step: (r: CameraRig, i: number) => void, steps: number) {
    const occlusion = shippedOcclusion();
    const rig = shippedRig(), cam = rig.camera;
    rig.applyPreset(start, true);
    rig.update(1 / 60);
    let prev = cam.position.clone(), worst = 0, clips = 0;
    for (let i = 0; i < steps; i++) {
      step(rig, i);
      rig.update(1 / 60);
      worst = Math.max(worst, cam.position.distanceTo(prev));
      if (sphereIntersectsOcclusionBVH(occlusion, cam.position.x, cam.position.y, cam.position.z, 0.8)
        || pointInsideOcclusionBVH(occlusion, cam.position.x, cam.position.y, cam.position.z) !== null) clips++;
      prev = cam.position.clone();
    }
    return { worst, clips };
  }

  it("never jumps when panning south, east-west, or wheel-zooming across the Heptastadion Arch from Heart", () => {
    const heart = { ...L.camera.presets.heart!, target: [...L.camera.presets.heart!.target] as [number, number, number] };
    expect(runPath(heart, (r) => { r.setGrab(true); r.pan(0, 2); }, 180)).toEqual({ worst: expect.any(Number), clips: 0 });
    expect(runPath(heart, (r) => { r.setGrab(true); r.pan(0, 2); }, 180).worst).toBeLessThan(5);
    expect(runPath({ target: [-120, 12, 20], distance: 220, pitchDeg: 16, yawDeg: 0, fovDeg: 40 }, (r) => { r.setGrab(true); r.pan(2, 0); }, 160).worst).toBeLessThan(5);
    const zoomRes = runPath(heart, (r, i) => { if (i % 6 === 0 && i < 90) r.zoomAt(0.88, 100, 150, 1000); }, 120);
    expect(zoomRes.clips).toBe(0);
    expect(zoomRes.worst).toBeLessThan(10);
  });

  it("orbits smoothly 360° around the Heptastadion Arch, Acropolis, and Pharos without jumps or stone clipping", () => {
    const cases: Array<[Parameters<CameraRig["applyPreset"]>[0], number]> = [
      [{ target: archCenter, distance: 180, pitchDeg: 18, yawDeg: 0, fovDeg: 40 }, 8],
      [{ target: archCenter, distance: 90, pitchDeg: 8, yawDeg: 0, fovDeg: 44 }, 8],
      [{ target: [130, 16, -70], distance: 220, pitchDeg: 16, yawDeg: 0, fovDeg: 40 }, 8],
      [{ target: [130, 14, -70], distance: 95, pitchDeg: 8, yawDeg: 0, fovDeg: 44 }, 8],
      [{ target: [-125, 16, -120], distance: 220, pitchDeg: 15, yawDeg: 0, fovDeg: 40 }, 8],
      [{ target: [-125, 16, -120], distance: 80, pitchDeg: 8, yawDeg: 0, fovDeg: 44 }, 8],
    ];
    for (const [start, cap] of cases) {
      const { worst, clips } = runPath(start, (r) => { r.setGrab(true); r.orbit(rad(1.5)); }, 240);
      expect(clips).toBe(0);
      expect(worst).toBeLessThan(cap);
    }
  });
});

describe("bounded ground anchors", () => {
  const presets = SHIPPED_LAYOUT.camera.presets;
  const at = (name: keyof typeof presets) => { const p = presets[name]!; return { ...p, target: [...p.target] as [number, number, number] }; };

  it("never throws the target toward the horizon on an ordinary wheel notch, on any cursor row", () => {
    let worst = 0;
    for (const name of ["heart", "passage", "atlas"] as const) for (const factor of [1.13, 1 / 1.13]) for (let y = -480; y <= 480; y += 20) {
      const r = shippedRig(); r.applyPreset(at(name), true); r.update(0);
      const goal = (r as unknown as { goalTarget: THREE.Vector3 }).goalTarget, from = goal.clone();
      r.zoomAt(factor, 300, y, 1000);
      worst = Math.max(worst, goal.distanceTo(from));
    }
    expect(worst).toBeLessThan(100);
  });

  it("stays finite on a canvas with no height", () => {
    const r = archipelago();
    r.zoomAt(0.9, 0, 0, 0);
    expect(r.dragToWorld(0, 0, 0).every(Number.isFinite)).toBe(true);
    r.update(1);
    expect(r.camera.position.toArray().every(Number.isFinite)).toBe(true);
  });
});

describe("director hand-overs without a snap", () => {
  it("eases the Atlas pitch down over a chase's zooms, 3° a notch at most", () => {
    const r = archipelago();
    r.applyPreset({ ...preset(0, 0, 1280), pitchDeg: 58, fovDeg: 44, yawDeg: 0 }, true);
    r.setChaseTarget(() => ({ x: 0, y: 2, z: 0, vx: 0, vz: 0, heading: 0, berthed: false }));
    const pitch = r.pendingPitch;
    r.zoom(0.95);
    expect(Math.abs(deg(r.pendingPitch - pitch))).toBeLessThanOrEqual(3 + 1e-9);
  });

  it("stop() ends a chase where it is drawn", () => {
    const r = archipelago();
    r.setChaseTarget(() => ({ x: 80, y: 2, z: 0, vx: 0, vz: 0, heading: 0, berthed: false }));
    for (let i = 0; i < 20; i++) r.update(1 / 60);
    r.stop();
    expect(r.mode).not.toBe("chase");
    r.update(0);
    const eye = r.camera.position.clone();
    for (let i = 0; i < 60; i++) r.update(1 / 60);
    expect(r.camera.position.distanceTo(eye)).toBeLessThan(1e-6);
  });
});

describe("Waterline entry over the shipped archipelago", () => {
  const L = SHIPPED_LAYOUT, spec = waterlineRail(L)!;
  const inStone = (p: THREE.Vector3) => pointInsideOcclusionBVH(shippedOcclusion(), p.x, p.y, p.z) !== null;
  const from = (x: number, z: number, distance: number, yawDeg: number) => {
    const r = shippedRig();
    r.applyPreset({ target: [x, 8, z], distance, yawDeg, pitchDeg: 14, fovDeg: 38 }, true);
    for (let i = 0; i < 30; i++) r.update(1 / 60);
    return r;
  };
  const starts = [-120, 0, 120].flatMap((x) => [-120, 0, 120].flatMap((z) => [0, 90, 180, 270].map((yaw) => [x, z, 180, yaw] as const)));

  it("starts at the drawn eye and never crosses stone, bowing round it where the straight path would", () => {
    let arced = 0;
    for (const start of starts) {
      const r = from(...start), eye = r.camera.position.clone();
      r.enterWaterlineRail(spec);
      const blend = (r as unknown as { rail: { blend: { arc: number[] } | null } }).rail.blend;
      if (!blend) continue; // a clean cut: nothing is crossed
      if (blend.arc.some((v) => v !== 0)) arced++;
      r.update(0);
      expect(r.camera.position.distanceTo(eye)).toBeLessThan(0.01);
      for (let i = 0; i < 75; i++) { r.update(1 / 60); expect(inStone(r.camera.position)).toBe(false); }
    }
    expect(arced).toBeGreaterThan(0);
  });

  it("cuts when no path clears", () => {
    const r = archipelago();
    (r as unknown as { eyeClearAt(): boolean }).eyeClearAt = () => false;
    r.setOcclusionBVH(shippedOcclusion());
    r.enterWaterlineRail(spec);
    r.update(0);
    expect(r.camera.position.distanceTo(new THREE.Vector3(...spec.points[0]))).toBeLessThan(0.01);
  });

  it.each(["stop", "reduced motion"])("holds still after %s in mid-entry", (how) => {
    for (const start of starts.slice(0, 12)) for (const frames of [15, 40]) {
      const r = from(...start);
      r.enterWaterlineRail(spec);
      for (let i = 0; i < frames; i++) r.update(1 / 60);
      if (how === "stop") r.stop(); else r.reducedMotion = true;
      r.update(0);
      const eye = r.camera.position.clone();
      for (let i = 0; i < 90; i++) r.update(1 / 60);
      expect(r.camera.position.distanceTo(eye)).toBeLessThan(0.01);
    }
  });
});
