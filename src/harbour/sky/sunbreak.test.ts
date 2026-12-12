import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { TimeOfDay } from "../engine/time-of-day";
import type { EngineContext } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import { FullscreenPass } from "../ocean/gpu-bake";
import * as textures from "../ocean/textures";
import { CLOUD_SHADOW_GLSL, cloudShadowUniforms as cs, SUNBREAK_GLSL } from "./cloud-shadow";
import * as clouds from "./clouds";
import { BACKDROP_FRAG, BAND_FRAG, SkySystem } from "./sky-system";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function fixture(reduced: boolean) {
  vi.stubGlobal("location", { search: "?t=12&skyT0=0", hash: "" });
  vi.spyOn(textures, "acquireFxTextures").mockResolvedValue({ noise: new THREE.Texture(), ripple: new THREE.Texture(), release() {} });
  vi.spyOn(clouds, "bakeCloudAtlas").mockResolvedValue(new THREE.WebGLRenderTarget());
  const draw = vi.spyOn(FullscreenPass.prototype, "render").mockImplementation(() => {});
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(25, 1.6, 1, 10000);
  const target = new THREE.Vector3(18, 0, 49);
  camera.position.set(450, 360, 610); camera.lookAt(target);
  const quality = { tier: "high" }, weather = { state: { breaks: 1, wind: 0.3, windNow: 0.3 }, flash: { azimuth: 0, elevation: 0 }, gloom: 0 };
  const services = new Map<string, unknown>([["motion", { reduced }], ["quality", quality], ["weather", weather]]);
  const timeOfDay = new TimeOfDay(), uniforms = createWorldUniforms(), sky = new SkySystem();
  const ctx = { scene, camera, rig: { target }, uniforms, services, timeOfDay } as unknown as EngineContext;
  await sky.init(ctx);
  const tick = () => {
    timeOfDay.update(0, 0, uniforms);
    sky.update({ elapsed: 0, nowMs: 0, delta: 0.1 }, ctx);
  };
  const mesh = scene.getObjectByName("sky-backdrop") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  return { tick, camera, quality, weather, timeOfDay, draw, u: mesh.material.uniforms, dispose: () => sky.dispose(ctx) };
}

it("projects one wind-driven gap into the backdrop and reflected band above the same sea point", async () => {
  const { tick, camera, quality, draw, u, dispose } = await fixture(false);
  for (const shader of [BACKDROP_FRAG, BAND_FRAG, CLOUD_SHADOW_GLSL]) expect(shader).toContain(SUNBREAK_GLSL);
  for (const tier of ["high", "medium"]) {
    quality.tier = tier;
    if (tier === "medium") {
      camera.position.set(-420, 110, 510);
      camera.lookAt(0, 0, 0);
    }
    tick();
    const band = (draw.mock.contexts[0] as FullscreenPass).material.uniforms;
    for (const name of ["uSquall", "uLight", "uFwdAz", "uHorizonDepr", "uSkyNoise"]) expect(band[name]).toBe(u[name]);
    expect(u.uSkyNoise.value).toBe(cs.uCloudShadowTex.value);
    expect(u.uSquall.value.z).toBe(cs.uCloudShadowG.value.z);
    const s = cs.uCloudShadow.value;
    for (const p of [new THREE.Vector3(-50, 0, 20), new THREE.Vector3(140, 0, -80)]) {
      const ray = p.clone().sub(camera.position).normalize();
      const th = Math.atan2(ray.x, -ray.z) - u.uFwdAz.value, e = Math.asin(-ray.y) - u.uHorizonDepr.value;
      const az = u.uFwdAz.value + th, d = u.uSquall.value.w / Math.tan(u.uHorizonDepr.value + e);
      expect(u.uLight.value.z + Math.sin(az) * d).toBeCloseTo((p.x + s.x) * s.z, 8);
      expect(u.uLight.value.w - Math.cos(az) * d).toBeCloseTo((p.z + s.y) * s.z, 8);
    }
    const initial = s.clone();
    tick();
    expect(s.x).toBeLessThan(initial.x);
    expect(s.y).toBeGreaterThan(initial.y);
  }
  expect(draw).toHaveBeenCalledTimes(4);
  dispose();
});

it("freezes the projected gap under reduced motion and clears it on Low, at night or after a break", async () => {
  const { tick, quality, weather, timeOfDay, draw, u, dispose } = await fixture(true);
  tick();
  const initial = cs.uCloudShadow.value.clone();
  expect(u.uSquall.value.w).toBeGreaterThan(0);
  tick();
  expect(cs.uCloudShadow.value).toEqual(initial);
  expect(draw).toHaveBeenCalledTimes(1);
  quality.tier = "low";
  tick();
  expect(u.uSquall.value.w).toBe(0);
  expect(u.uSquall.value.z).toBe(1);
  expect(cs.uCloudShadowG.value.z).toBe(1);
  expect(draw).toHaveBeenCalledTimes(2);
  quality.tier = "medium";
  tick();
  expect(u.uSquall.value.w).toBeGreaterThan(0);
  timeOfDay.setHour(0);
  tick();
  expect(cs.uCloudShadowG.value.z).toBe(0);
  expect(u.uSquall.value.w).toBe(0);
  timeOfDay.setHour(12);
  weather.state.breaks = 0;
  tick();
  expect(u.uSquall.value.w).toBe(0);
  expect([u.uLight.value.z, u.uLight.value.w]).toEqual([0, 0]);
  dispose();
});
