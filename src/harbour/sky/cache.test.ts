import * as THREE from "three";
import { expect, it } from "vitest";
import type { EngineContext } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import { createWorldUniforms } from "../engine/uniforms";
import { SkyCameraFrame } from "./camera-frame";

it("covers the upper frame even above horizontal, keeping the overview and heart sky near 23%", () => {
  const camera = new THREE.PerspectiveCamera(25, 1.6, 1, 10000);
  const target = new THREE.Vector3(), mesh = new THREE.Mesh(), frame = new SkyCameraFrame();
  const ctx = { camera, uniforms: createWorldUniforms(), services: new Map(), rig: { target } } as unknown as EngineContext;
  const bd = { uCam: { value: new THREE.Vector3() }, uFwdAzV: { value: 0 }, uR: { value: 0 }, uSpan: { value: 0 },
    uYBot: { value: 0 }, uYTop: { value: 0 }, uPxDeg: { value: 0 } };
  for (const pitch of [5, 10, 12.5, 13, 26, 30]) {
    const angle = THREE.MathUtils.degToRad(pitch);
    camera.position.set(0, 650 * Math.sin(angle), 650 * Math.cos(angle));
    camera.lookAt(target);
    frame.update(ctx, mesh, bd, { value: new THREE.Vector4() });
    const top = new THREE.Vector3(0, bd.uYTop.value, camera.position.z - bd.uR.value).project(camera);
    expect(mesh.visible).toBe(true);
    expect(top.y).toBeGreaterThan(1);
    expect(top.z).toBeLessThan(1);
    if (pitch >= 26) {
      const horizon = new THREE.Vector3(0, 0, camera.position.z - bd.uR.value).project(camera);
      expect((1 - horizon.y) / 2).toBeCloseTo(0.23, 1);
      const oldTop = camera.position.y - bd.uR.value * Math.tan(Math.max(0.02, angle - frame.geometry.vfov / 2 - 0.06));
      expect(bd.uYTop.value).toBeCloseTo(oldTop, 8);
    }
  }
});

it("keeps the horizon beyond visible land and invalidates camera geometry only for its inputs", () => {
  const camera = new THREE.PerspectiveCamera(40, 1.6, 1, 10000);
  camera.position.set(0, 100, 100); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const uniforms = createWorldUniforms(), target = new THREE.Vector3();
  const layout = { island: { coast: [[0, -1000]], islets: [[[0, -1200]]] } } as unknown as HarbourLayout;
  const services = new Map<string, unknown>([["layout", layout]]);
  const ctx = { camera, uniforms, services, rig: { target } } as unknown as EngineContext;
  const frame = new SkyCameraFrame(), mesh = new THREE.Mesh();
  const bd = { uCam: { value: new THREE.Vector3() }, uFwdAzV: { value: 0 }, uR: { value: 0 }, uSpan: { value: 0 },
    uYBot: { value: 0 }, uYTop: { value: 0 }, uPxDeg: { value: 0 } };
  const parallax = { value: new THREE.Vector4() };
  expect(frame.update(ctx, mesh, bd, parallax)).toBe(true);
  expect(frame.geometry.R).toBe(1314); expect(bd.uR.value).toBe(1314);
  expect(frame.update(ctx, mesh, bd, parallax)).toBe(false);
  uniforms.uNight.value = 1; expect(frame.update(ctx, mesh, bd, parallax)).toBe(false);
  target.x = 50; expect(frame.update(ctx, mesh, bd, parallax)).toBe(true);
  expect(parallax.value.x).toBeCloseTo(50 / 9000 * 180 / Math.PI);
  uniforms.uResolution.value.y = 700; expect(frame.update(ctx, mesh, bd, parallax)).toBe(true);
  expect(bd.uPxDeg.value).toBe(40 / 700);
  const edge = 1300 * Math.tan(bd.uSpan.value);
  for (const dx of [-0.1, 0.1]) {
    camera.position.x = target.x = edge + dx;
    frame.update(ctx, mesh, bd, parallax);
    expect(frame.geometry.R).toBeCloseTo(1314, 2);
  }
  services.set("layout", undefined); expect(frame.update(ctx, mesh, bd, parallax)).toBe(true);
  expect(frame.geometry.R).toBeLessThan(1314);
});

it("never shows the legacy sky card on a v3 archipelago at any pitch, and keeps v1/v2 exactly as before", () => {
  const bd = { uCam: { value: new THREE.Vector3() }, uFwdAzV: { value: 0 }, uR: { value: 0 }, uSpan: { value: 0 },
    uYBot: { value: 0 }, uYTop: { value: 0 }, uPxDeg: { value: 0 } };
  const frameAt = (pitchDeg: number, version?: number) => {
    const camera = new THREE.PerspectiveCamera(44, 1.6, 1, 20000), target = new THREE.Vector3();
    const layout = (version ? { version } : {}) as unknown as HarbourLayout;
    const ctx = { camera, uniforms: createWorldUniforms(), services: new Map<string, unknown>([["layout", layout]]), rig: { target } } as unknown as EngineContext;
    const angle = THREE.MathUtils.degToRad(pitchDeg), mesh = new THREE.Mesh();
    camera.position.set(0, 1200 * Math.sin(angle), 1200 * Math.cos(angle));
    camera.lookAt(target); camera.updateMatrixWorld();
    const frame = new SkyCameraFrame();
    frame.update(ctx, mesh, bd, { value: new THREE.Vector4() });
    return { visible: mesh.visible, band: frame.geometry.bandInFrame, R: frame.geometry.R };
  };
  // v3: the card never comes back on — not at Waterline / Passage pitches, not at the Atlas, not looking up
  for (const pitch of [-20, -5, 5, 15, 26, 40, 62, 64, 70, 80]) expect(frameAt(pitch, 3).visible).toBe(false);
  // …while the horizon geometry stays live for the sea and horizonDistance()
  for (const pitch of [15, 26, 40]) {
    const v3 = frameAt(pitch, 3), v2 = frameAt(pitch);
    expect(v3.band).toBe(true);
    expect(v3.R).toBeCloseTo(v2.R, 6);
  }
  // a legacy (v1/v2) harbour keeps its card wherever its top edge still shows
  for (const pitch of [15, 26, 40, 64]) expect(frameAt(pitch).visible).toBe(true);
});
