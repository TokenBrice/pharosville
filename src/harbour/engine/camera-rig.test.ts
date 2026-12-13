import { buildOcclusionBVH } from "./bvh";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { altitudeAt, CameraRig, craneLift, glidePose, glideSeconds, minJerk } from "./camera-rig";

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
  it.each([15, 30, 60, 120, 144])("settles within 1 CSS px at %sHz, across positions, pending events and target heights", (hz) => {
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

  it("decouples zoom on request and resumes at the clamped knot", () => {
    const r = archipelago();
    r.setAltitudeCoupling(false);
    r.zoom(2, 6, true);
    expect(r.pitch).toBe(rad(15));
    r.setAltitudeCoupling(true);
    r.zoom(2, 6, true);
    expect(r.pitch).toBe(rad(58));
    expect(r.camera.fov).toBe(44);
    expect(r.atlasMix).toBe(1);
    r.zoom(0.01, 6, true);
    expect(r.atlasMix).toBe(0);
    expect(r.pitch).toBe(rad(6));
  });

  it.each([-1,1])("resists the last six degrees and releases immediately (%i)", sign => {
    const r = archipelago();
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

  it("keeps the swept eye clear of a cliff, then extends gradually", () => {
    const r = archipelago();
    const wall = buildOcclusionBVH(new Float32Array([-30,0,80, 30,0,80, 0,100,80]));
    r.setOcclusionBVH(wall);
    expect(r.camera.position.z).toBeLessThan(78);
    expect(r.camera.position.z).toBeGreaterThan(70);
    r.orbit(10);
    r.update(0.2);
    expect(r.camera.position.length()).toBeLessThan(410);
    r.update(3);
    expect(r.camera.position.length()).toBeCloseTo(410);
    expect(r.distance).toBe(410);
  });

  it("anchors a pending orbit and zoom over a raised sea, avoiding sky-ray jumps", () => {
    const r = archipelago();
    r.seaLevel = 4;
    r.orbit(rad(10));
    const reference = archipelago();
    reference.applyPreset({ ...passage, yawDeg: 10 }, true);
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
    r.applyPreset({ ...passage, pitchDeg: 2 }, true);
    expect(r.dragToWorld(0, -400, 1000)[1]).toBeCloseTo(0);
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
