import * as THREE from "three";
import { expect, it } from "vitest";
import type { EngineContext } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import { createWorldUniforms } from "../engine/uniforms";
import { SkyCameraFrame } from "./camera-frame";

it("keeps the horizon beyond visible land and invalidates camera geometry only for its inputs", () => {
  const camera = new THREE.PerspectiveCamera(40, 1.6, 1, 10000);
  camera.position.set(0, 100, 100); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const uniforms = createWorldUniforms(), target = new THREE.Vector3();
  const layout = { island: { coast: [[0, -1000]], islets: [[[0, -1200]]] } } as unknown as HarbourLayout;
  const services = new Map<string, unknown>([["layout", layout]]);
  const ctx = { camera, uniforms, services, rig: { target } } as unknown as EngineContext;
  const frame = new SkyCameraFrame();
  expect(frame.update(ctx)).toBe(true);
  expect(frame.geometry.R).toBe(1314);
  expect(frame.update(ctx)).toBe(false);
  uniforms.uNight.value = 1; expect(frame.update(ctx)).toBe(false);
  target.x = 50; expect(frame.update(ctx)).toBe(true);
  expect(frame.geometry.lateralDeg).toBeCloseTo(50 * 180 / Math.PI);
  uniforms.uResolution.value.y = 700; expect(frame.update(ctx)).toBe(true);
  const edge = 1300 * Math.tan(frame.geometry.halfH + 0.25);
  for (const dx of [-0.1, 0.1]) {
    camera.position.x = target.x = edge + dx;
    frame.update(ctx);
    expect(frame.geometry.R).toBeCloseTo(1314, 2);
  }
  services.set("layout", undefined); expect(frame.update(ctx)).toBe(true);
  expect(frame.geometry.R).toBeLessThan(1314);
});
