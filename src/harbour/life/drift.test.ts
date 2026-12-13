import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import { SeasonalDrift } from "./drift";

afterEach(() => vi.unstubAllGlobals());

function garden() {
  vi.stubGlobal("window", { innerHeight: 1000 });
  const world = createWorldUniforms(), camera = new THREE.PerspectiveCamera(25), target = new THREE.Vector3();
  const ao = { uAOTex: { value: new THREE.Texture() }, uAOBounds: { value: new THREE.Vector4() } };
  const drift = new SeasonalDrift(ao);
  return { drift, step: (autumn: number, spring: number, moving = true, fire = 0) => {
    drift.update(.1, moving, autumn, spring, 1, camera, target, 95, world, fire);
    return drift.mesh.visible;
  } };
}

it.each([[0, 1], [1, 0]])("rests between sparse leaf and blossom groups in autumn %i, spring %i", (autumn, spring) => {
  const { drift, step } = garden();
  let visible = 0, groups = 0, previous = false;
  for (let i = 0; i < 1200; i++) {
    const shown = step(autumn, spring);
    if (shown && !previous) groups++;
    if (shown) visible++;
    previous = shown;
  }
  expect(groups).toBeGreaterThan(2);
  expect(visible).toBeLessThan(600);
  expect(drift.uniforms.uShare.value.length()).toBeLessThan(.05);
  const t = drift.uniforms.uDriftT.value;
  expect(step(autumn, spring, false)).toBe(false);
  expect(drift.uniforms.uDriftT.value).toBe(t);
  drift.dispose();
});

it("leaves summer fireflies independent of the falling blossom clock", () => {
  const { drift, step } = garden();
  expect(step(0, 0, true, 1)).toBe(true);
  expect(drift.uniforms.uShed.value).toBe(0);
  expect(step(0, 0, false, 1)).toBe(false);
  expect(step(0, 0)).toBe(false);
  drift.dispose();
});
