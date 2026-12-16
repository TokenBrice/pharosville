import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chartClearance, DOME_MOON_CLEAR_DEG, DOME_MOON_SWING_DEG, domeMoonStationAz, DOME_SUN_PATH, domeSunPaintedDir, publishHorizonHaze, SkySystem,
  WOODBLOCK_MOON_EAST_DEG,
} from "./sky-system";
import { LIGHT_PREVIEW_HOURS } from "../engine/time-of-day";
import { rangeFootDepression, rangeTop, SUN_RADIUS, type WoodblockSkyDome } from "./woodblock-sky";
import { woodblockGlobals } from "../world/shaders/woodblock";
import layoutJson from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { TimeOfDay } from "../engine/time-of-day";
import { TIER_PREPARATION_OWNER, type EngineContext } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import * as textures from "../ocean/textures";
import * as clouds from "./clouds";
import { NOMINAL_LATITUDE, solarDay } from "../season/calendar";
import { antiSolarTh, isDusk, sunElevationDeg, twilightSunAzimuth, twilightWindow } from "./twilight";

describe("E22 twilight: the real sun's angle opens the wedge (calendar only)", () => {
  const days = [20, 115, 196, 293, 313];

  it("puts the sun on the horizon at sunrise and sunset, and at the calendar's noon height at noon", () => {
    for (const doy of days) for (const lat of [NOMINAL_LATITUDE, -NOMINAL_LATITUDE]) {
      const d = solarDay(doy, lat, 0);
      expect(Math.abs(sunElevationDeg(d.sunrise, d.sunrise, d.sunset, lat))).toBeLessThan(1e-6);
      expect(Math.abs(sunElevationDeg(d.sunset, d.sunrise, d.sunset, lat))).toBeLessThan(1e-6);
      expect(sunElevationDeg((d.sunrise + d.sunset) / 2, d.sunrise, d.sunset, lat)).toBeCloseTo(d.noonElevation, 6);
    }
  });

  it("is open only while the sun stands between +3° and −9°, fullest from sunset into the blue hour", () => {
    for (let el = 3; el <= 60; el += 0.5) expect(twilightWindow(el).k).toBe(0);
    for (let el = -9; el >= -40; el -= 0.5) expect(twilightWindow(el).k).toBe(0);
    for (let el = -4.5; el <= 1.5; el += 0.25) expect(twilightWindow(el).k).toBeCloseTo(1, 6);
    for (let el = -8.9; el < 2.9; el += 0.1) expect(twilightWindow(el).k).toBeGreaterThan(0);
  });

  it("raises the Earth's shadow as the sun sinks", () => {
    let last = -Infinity;
    for (let el = 2; el >= -7; el -= 0.25) {
      const top = twilightWindow(el).shadowTop;
      expect(top).toBeGreaterThan(last);
      last = top;
    }
    // it clears the far hills and the horizon haze (≈ 0.6°) at sunset and stays inside the ~5° band
    expect(twilightWindow(3).shadowTop).toBeLessThan(0.65);
    expect(twilightWindow(-9).shadowTop).toBeLessThan(2.7);
  });

  it("frames the H/N hours of a November day: dawn, sunset and blue hour in, golden, day and night out", () => {
    const d = solarDay(313, NOMINAL_LATITUDE, 0);
    const k = (t: number) => twilightWindow(sunElevationDeg(t, d.sunrise, d.sunset, NOMINAL_LATITUDE)).k;
    for (const t of [9, 11, 16.4, 22, 3]) expect(k(t)).toBe(0);
    for (const t of [6.9, 17.1, 17.6]) expect(k(t)).toBeGreaterThan(0.5);
    expect(isDusk(17.6, d.sunrise, d.sunset)).toBe(true);
    expect(isDusk(6.9, d.sunrise, d.sunset)).toBe(false);
  });

  it("faces the wedge away from the scene's sun (its own sunrise/sunset keys, never a moved disc)", () => {
    for (const th of [-170, -90, -30, 0, 30, 90, 170]) {
      const anti = antiSolarTh(th);
      expect(anti).toBeGreaterThanOrEqual(-180);
      expect(anti).toBeLessThan(180);
      expect(Math.abs(Math.cos(((anti - th) * Math.PI) / 180) + 1)).toBeLessThan(1e-9);
    }
    // the TimeOfDay keys: sunset west of the noon key, sunrise east of it; a short day swings both toward noon
    expect(twilightSunAzimuth(true, 6, 19.85)).toBeCloseTo(298, 6);
    expect(twilightSunAzimuth(false, 6, 19.85)).toBeCloseTo(60, 6);
    expect(twilightSunAzimuth(true, 6.8, 17.2)).toBeLessThan(298);
    expect(twilightSunAzimuth(false, 6.8, 17.2)).toBeGreaterThan(60);
  });
});


it("leaves space above the disc for both chart layouts and keeps the full desktop sky", () => {
  expect(chartClearance(600, 720) * 720).toBeCloseTo(80);
  expect(chartClearance(720, 600) * 600).toBeCloseTo(56);
  expect(chartClearance(1600, 1000)).toBe(0);
  expect(chartClearance(780, 1200)).toBeLessThan(chartClearance(720, 600));
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function skyFixture(version: number) {
  vi.stubGlobal("location", { search: "?skyT0=0", hash: "" });
  const release = vi.fn();
  const acquire = vi.spyOn(textures, "acquireFxTextures").mockResolvedValue({ noise: new THREE.Texture(), release });
  const bake = vi.spyOn(clouds, "bakeCloudAtlas").mockResolvedValue(new THREE.WebGLRenderTarget());
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(37, 1.6, 1, 20000);
  const target = new THREE.Vector3(-8, 16, -50);
  const layout = { version, landmarks: [{ id: "pharos", position: [-20, 0, -120] }] };
  const weather = { state: { breaks: 0, wind: 0.3, windNow: 0.3 }, flash: { azimuth: 0.4, elevation: 10 }, gloom: 0 };
  const services = new Map<string, unknown>([["motion", { reduced: false }], ["quality", { tier: "high" }], ["weather", weather], ["layout", layout]]);
  const timeOfDay = new TimeOfDay(), uniforms = createWorldUniforms(), sky = new SkySystem();
  const ctx = { scene, camera, rig: { target, distance: 410 }, uniforms, services, timeOfDay } as unknown as EngineContext;
  await sky.init(ctx);
  const at = (hour: number, pitchDeg: number, yawDeg = 0) => {
    const p = THREE.MathUtils.degToRad(pitchDeg), y = THREE.MathUtils.degToRad(yawDeg);
    camera.position.set(target.x + Math.sin(y) * Math.cos(p) * 410, target.y + Math.sin(p) * 410, target.z + Math.cos(y) * Math.cos(p) * 410);
    camera.lookAt(target); camera.updateMatrixWorld();
    timeOfDay.setHour(hour);
    timeOfDay.update(0, 0, uniforms);
    sky.update({ elapsed: 0, nowMs: 0, delta: 0.1 }, ctx);
  };
  return { scene, at, service: ctx.services.get("sky")!, uniforms, acquire, bake, release, dispose: () => sky.dispose(ctx) };
}

describe("v3: the legacy sky card is gone; the woodblock dome is the only sky", () => {
  it("never attaches the card, its storm veil or its star band, at any hour, pitch, yaw or weather", async () => {
    const f = await skyFixture(3);
    expect(f.scene.getObjectByName("sky-woodblock-dome")).toBeDefined();
    for (const cover of [0.1, 0.5, 0.9]) {
      f.service.setCloudCover(cover, true);
      for (const hour of [6, 12, 15, 18, 22]) for (const [pitch, yaw] of [[15, 0], [-12, 90], [7, 180], [64, -40]] as const) {
        f.at(hour, pitch, yaw);
        for (const name of ["sky-backdrop", "sky-storm-veil", "sky-star-band"]) expect(f.scene.getObjectByName(name), name).toBeUndefined();
      }
    }
    // the horizon geometry stays live for the sea
    expect(f.service.horizonDistance()).toBeGreaterThanOrEqual(3600);
    f.dispose();
    expect(f.scene.getObjectByName("sky-woodblock-dome")).toBeUndefined();
  });

  it("lays the glint and the dome disc on one painted solar path, keeping the physical key light for shadows", async () => {
    const f = await skyFixture(3);
    f.service.setCloudCover(0.1, true);
    const dome = f.scene.getObjectByName("sky-woodblock-dome") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    for (const hour of [LIGHT_PREVIEW_HOURS.dawn, LIGHT_PREVIEW_HOURS.noon, LIGHT_PREVIEW_HOURS.dusk]) {
      f.at(hour, 15);
      const g = f.service.shared.uGlintDir.value, phys = f.uniforms.uSunDir.value;
      const painted = domeSunPaintedDir(hour, phys.y);
      expect(g.distanceTo(painted)).toBeLessThan(1e-6);
      expect((dome.material.uniforms.uSunDir!.value as THREE.Vector3).distanceTo(painted)).toBeLessThan(1e-6);
      expect(dome.material.uniforms.uSunY!.value).toBeCloseTo(phys.y, 9);
      // the shadow light is never bent onto the painted station
      expect(phys.distanceTo(painted)).toBeGreaterThan(0.2);
    }
    f.dispose();
  });

  it("keeps the v1/v2 card attached exactly as before", async () => {
    const f = await skyFixture(2);
    expect(f.bake).toHaveBeenCalledOnce();
    expect(f.scene.getObjectByName("sky-backdrop")).toBeDefined();
    expect(f.scene.getObjectByName("sky-woodblock-dome")).toBeUndefined();
    f.at(12, 15);
    expect(f.scene.getObjectByName("sky-backdrop")!.visible).toBe(true);
    f.dispose();
  });

  it("skips the dead cloud-atlas bake and legacy card on v3 while keeping the shared noise texture live", async () => {
    const f = await skyFixture(3);
    expect(f.bake).not.toHaveBeenCalled();
    expect(f.acquire).toHaveBeenCalledOnce();
    expect(f.scene.getObjectByName("sky-backdrop")).toBeUndefined();
    expect(f.scene.getObjectByName("sky-woodblock-dome")).toBeDefined();
    f.service.setCloudCover(0.5, true);
    expect(() => f.at(12, 15)).not.toThrow();
    f.dispose();
    expect(f.release).toHaveBeenCalledOnce();
  });

  it("dispose is safe after a partial init: fx acquisition fails or the v2 atlas bake throws", async () => {
    vi.stubGlobal("location", { search: "?skyT0=0", hash: "" });
    const ctxFor = (version: number) => {
      const camera = new THREE.PerspectiveCamera(37, 1.6, 1, 20000);
      const services = new Map<string, unknown>([["layout", { version, landmarks: [] }]]);
      return {
        scene: new THREE.Scene(), camera, rig: { target: new THREE.Vector3(), distance: 410 },
        uniforms: createWorldUniforms(), services, timeOfDay: new TimeOfDay(),
      } as unknown as EngineContext;
    };
    const acquireFail = vi.spyOn(textures, "acquireFxTextures").mockRejectedValue(new Error("aborted"));
    const sky = new SkySystem(), ctx = ctxFor(3);
    await expect(sky.init(ctx)).rejects.toThrow("aborted");
    expect(() => sky.dispose(ctx)).not.toThrow();
    expect(() => new SkySystem().dispose(ctx)).not.toThrow();
    expect(acquireFail).toHaveBeenCalledOnce();

    const release = vi.fn();
    vi.restoreAllMocks();
    vi.stubGlobal("location", { search: "?skyT0=0", hash: "" });
    vi.spyOn(textures, "acquireFxTextures").mockResolvedValue({ noise: new THREE.Texture(), release });
    vi.spyOn(clouds, "bakeCloudAtlas").mockRejectedValue(new Error("bake failed"));
    const v2Ctx = ctxFor(2), sky2 = new SkySystem();
    await expect(sky2.init(v2Ctx)).rejects.toThrow("bake failed");
    expect(release).toHaveBeenCalledOnce();
    expect(() => sky2.dispose(v2Ctx)).not.toThrow();
    expect(release).toHaveBeenCalledOnce(); // the failed init already released fx; dispose does not double-release
  });
});

describe("v3 dome hero moon station", () => {
  it("floats at least WOODBLOCK_MOON_EAST_DEG east of the Pharos lantern from the Waterline, at every hour", () => {
    const layout = layoutJson as unknown as HarbourLayout;
    const station = domeMoonStationAz(layout)!;
    expect(station).not.toBeNull();
    const wl = layout.camera.presets.waterline!, pharos = layout.landmarks.find((l) => l.id === "pharos")!.position;
    const p = THREE.MathUtils.degToRad(wl.pitchDeg), y = THREE.MathUtils.degToRad(wl.yawDeg);
    const cx = wl.target[0] + Math.sin(y) * Math.cos(p) * wl.distance, cz = wl.target[2] + Math.cos(y) * Math.cos(p) * wl.distance;
    const lanternAz = Math.atan2(pharos[0] - cx, -(pharos[2] - cz));
    for (let hour = 0; hour < 24; hour += 0.5) {
      const az = station + THREE.MathUtils.degToRad(DOME_MOON_SWING_DEG) * Math.sin((hour * Math.PI) / 12);
      const east = THREE.MathUtils.radToDeg(Math.atan2(Math.sin(az - lanternAz), Math.cos(az - lanternAz)));
      expect(east).toBeGreaterThanOrEqual(WOODBLOCK_MOON_EAST_DEG);
    }
    expect(DOME_MOON_CLEAR_DEG - DOME_MOON_SWING_DEG).toBeGreaterThanOrEqual(WOODBLOCK_MOON_EAST_DEG);
    // no Waterline preset (v1/v2): the legacy painted-station offset applies instead
    expect(domeMoonStationAz({ ...layout, camera: { ...layout.camera, presets: {} } } as HarbourLayout)).toBeNull();
  });
});

describe("v3 dome painted solar path", () => {
  const D = Math.PI / 180;
  // the Passage preset camera (layout.json: target (-6, 16, -56), distance 410, pitch 15°, yaw 0, fov 37°)
  const cam = { x: -6, y: 16 + Math.sin(15 * D) * 410, z: -56 + Math.cos(15 * D) * 410 };
  const topRay = (-15 + 37 / 2) * D;

  it("sets the low sun in the open saddle NE of the Pharos, and lifts midday sun cleanly above the Passage ceiling", () => {
    for (let hour = DOME_SUN_PATH.rise; hour <= DOME_SUN_PATH.set; hour += 0.25) for (const sunY of [0.02, 0.12]) {
      const d = domeSunPaintedDir(hour, sunY);
      const az = Math.atan2(d.x, -d.z), el = Math.asin(d.y);
      expect(az / D).toBeGreaterThanOrEqual(8);
      expect(az / D).toBeLessThanOrEqual(16);
      expect(el).toBeGreaterThanOrEqual(0.025);
      expect(el).toBeLessThanOrEqual(0.048);
      // the low disc centre stands clear above every range (the twin peak included) as the Passage sees it
      let ridge = -Infinity;
      for (let i = 0; i < 4; i++) ridge = Math.max(ridge, rangeTop(i, az, cam.x, cam.z) - rangeFootDepression(i, cam.y));
      expect(el - ridge).toBeGreaterThan(SUN_RADIUS * 0.4);
    }
    // midday sun (sunY >= 0.38): lifts cleanly above Passage's top ray so noon skies have zero clipped sunset ball
    const noon = domeSunPaintedDir(12, 0.48);
    expect(Math.asin(noon.y) - SUN_RADIUS).toBeGreaterThan(topRay);
    // golden dusk: low, and its whole centre + most of the disc under the Passage's top ray
    const dusk = domeSunPaintedDir(LIGHT_PREVIEW_HOURS.dusk, Math.sin(7 * D));
    expect(Math.asin(dusk.y)).toBeLessThan(0.03);
    expect(Math.asin(dusk.y) + SUN_RADIUS).toBeLessThan(topRay);
    // dawn rises east of where dusk sets (the path slides east → west across the day)
    const dawn = domeSunPaintedDir(LIGHT_PREVIEW_HOURS.dawn, 0.06);
    expect(Math.atan2(dawn.x, -dawn.z)).toBeGreaterThan(Math.atan2(dusk.x, -dusk.z));
  });
});

describe("D3-04 one horizon: the dome publishes its horizon haze to the surfaces and the sea", () => {
  afterEach(() => { woodblockGlobals.uWbExposure.value = 1; });

  it("writes the dome's horizon pigment to uWbHorizonHaze and the same ÷ exposure into the world haze, calm and storm", async () => {
    const f = await skyFixture(3);
    const domeMesh = f.scene.getObjectByName("sky-woodblock-dome") as THREE.Mesh;
    const dome = (domeMesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER] as WoodblockSkyDome;
    const want = new THREE.Color();
    for (const [cover, hour, exposure] of [[0.1, 12, 1], [0.95, 23, 2 ** 0.42], [0.6, 18, 1.2]] as const) {
      woodblockGlobals.uWbExposure.value = exposure;
      f.service.setCloudCover(cover, true);
      f.at(hour, 15);
      dome.horizonHaze(want, THREE.MathUtils.degToRad(15));
      const pig = woodblockGlobals.uWbHorizonHaze.value;
      expect(pig.r).toBeCloseTo(want.r, 4); expect(pig.g).toBeCloseTo(want.g, 4); expect(pig.b).toBeCloseTo(want.b, 4);
      const air = f.uniforms.uHaze.value;
      expect(air.r * exposure).toBeCloseTo(pig.r, 6); expect(air.g * exposure).toBeCloseTo(pig.g, 6); expect(air.b * exposure).toBeCloseTo(pig.b, 6);
    }
    f.dispose();
  });

  it("publishHorizonHaze divides by the live exposure", () => {
    woodblockGlobals.uWbExposure.value = 2;
    const world = new THREE.Color();
    publishHorizonHaze({ horizonHaze: (out: THREE.Color) => out.setRGB(0.4, 0.2, 0.1) }, 0, world);
    expect(world.toArray()).toEqual([0.2, 0.1, 0.05]);
    expect(woodblockGlobals.uWbHorizonHaze.value.toArray()).toEqual([0.4, 0.2, 0.1]);
  });

  it("leaves the v2 world haze to the sky card's grade", async () => {
    const f = await skyFixture(2);
    woodblockGlobals.uWbHorizonHaze.value.setRGB(9, 9, 9);
    f.at(12, 15);
    expect(f.uniforms.uHaze.value.r).toBeLessThan(2);
    f.dispose();
  });
});
