import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { TimeOfDay } from "../engine/time-of-day";
import type { EngineContext } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import * as textures from "../ocean/textures";
import { CLOUD_SHADOW_GLSL, cloudShadowUniforms as cs, SUNBREAK_GLSL } from "./cloud-shadow";
import { SkySystem } from "./sky-system";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function fixture(reduced: boolean) {
  vi.stubGlobal("location", { search: "?t=12&skyT0=0", hash: "" });
  const noise = new THREE.Texture();
  vi.spyOn(textures, "acquireFxTextures").mockResolvedValue({ noise, release() {} });
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(25, 1.6, 1, 10000);
  const target = new THREE.Vector3(18, 0, 49);
  camera.position.set(450, 360, 610); camera.lookAt(target);
  const quality = { tier: "high" }, weather = { state: { breaks: 1, wind: 0.3, windNow: 0.3, squall: { pos: 0.3, k: 0.6 } }, flash: { azimuth: 0, elevation: 0 }, gloom: 0 };
  const services = new Map<string, unknown>([["motion", { reduced }], ["quality", quality], ["weather", weather], ["layout", { version: 3, landmarks: [] }]]);
  const timeOfDay = new TimeOfDay(), uniforms = createWorldUniforms(), sky = new SkySystem();
  const ctx = { scene, camera, rig: { target }, uniforms, services, timeOfDay } as unknown as EngineContext;
  await sky.init(ctx);
  const tick = () => {
    timeOfDay.update(0, 0, uniforms);
    sky.update({ elapsed: 0, nowMs: 0, delta: 0.1 }, ctx);
  };
  return { tick, camera, quality, weather, timeOfDay, service: ctx.services.get("sky")!, noise, dispose: () => sky.dispose(ctx) };
}

it("keeps the glint on the painted dome disc across local hours and closes it under a storm", async () => {
  const { tick, service, timeOfDay, dispose } = await fixture(true);
  const { uGlintDir, uGlintCol, uSunScreen } = service.shared;
  for (const hour of [6.5, 12, 15.5, 18.5, 22]) {
    service.setCloudCover(0.15, true);
    timeOfDay.setHour(hour);
    tick();
    expect(uGlintCol.value.r).toBeGreaterThan(0);
    service.setCloudCover(0.81, true);
    tick();
    expect(uGlintCol.value.getHex()).toBe(0);
    expect(uSunScreen.value.z).toBe(0);
  }
  timeOfDay.setHour(12);
  for (const progress of [0, 1]) {
    service.setFront({ coverFrom: 0.81, coverTo: 0.15, rainTo: 0, progress });
    tick();
    expect(uGlintCol.value.r > 0).toBe(progress === 1);
  }
  // the glint lies under the dome's painted sun (never a retired card station)
  expect(Math.abs(uGlintDir.value.length() - 1)).toBeLessThan(1e-6);
  dispose();
});

it("projects one wind-driven gap and sunbreak into the cloud-shadow uniforms", async () => {
  expect(CLOUD_SHADOW_GLSL).toContain(SUNBREAK_GLSL);
  const { tick, camera, quality, noise, dispose } = await fixture(false);
  for (const tier of ["high", "medium"]) {
    quality.tier = tier;
    if (tier === "medium") {
      camera.position.set(-420, 110, 510);
      camera.lookAt(0, 0, 0);
    }
    tick();
    expect(cs.uCloudShadowTex.value).toBe(noise);
    expect(cs.uCloudShadowG.value.z).toBeGreaterThan(0.5);
    expect(cs.uCloudShadowS.value.w).toBeGreaterThan(0);
    const initial = cs.uCloudShadow.value.clone();
    tick();
    expect(cs.uCloudShadow.value.x).toBeLessThan(initial.x);
    expect(cs.uCloudShadow.value.y).toBeGreaterThan(initial.y);
  }
  dispose();
});

it("freezes the projected gap under reduced motion and clears it at night or after a break", async () => {
  const { tick, weather, timeOfDay, dispose } = await fixture(true);
  tick();
  const initial = cs.uCloudShadow.value.clone();
  expect(cs.uCloudShadowG.value.z).toBeGreaterThan(0.5);
  expect(cs.uCloudShadowS.value.w).toBeGreaterThan(0);
  tick();
  expect(cs.uCloudShadow.value).toEqual(initial);
  const squallDay = cs.uCloudShadowS.value.w;
  timeOfDay.setHour(0);
  tick();
  expect(cs.uCloudShadowG.value.z).toBe(0);
  expect(cs.uCloudShadowS.value.w).toBeLessThan(squallDay);
  timeOfDay.setHour(12);
  weather.state.breaks = 0;
  tick();
  expect(cs.uCloudShadowG.value.z).toBe(0);
  dispose();
});
