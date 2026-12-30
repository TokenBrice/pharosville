import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DOME_MOON_CLEAR_DEG, DOME_MOON_SWING_DEG, domeMoonStationAz, DOME_SUN_DAY, DOME_SUN_PATH, domeSunAzDeg, domeSunPaintedDir, publishHorizonHaze,
  SkySystem, WOODBLOCK_MOON_EAST_DEG,
} from "./sky-system";
import { DAWN_DUSK_SUN_SPLIT, dawnDuskSunOffsetDeg, LIGHT_PREVIEW_HOURS, TimeOfDay } from "../engine/time-of-day";
import { CLOUD_SHADOW_GLSL, cloudShadowUniforms } from "./cloud-shadow";
import {
  CLOUD_LAYERS, rangeFootDepression, rangeTop, SKY_FRONT, skyFrontAhead, SUN_RADIUS, WOODBLOCK_SKY_FRAG, type WoodblockSkyDome,
} from "./woodblock-sky";
import { seasonSkyUniform } from "./season-sky";
import { fitPresetToAspect, footPoints, heroPoints } from "../layout/framing";
import { blueHourShare } from "../world/woodblock-materials";
import { HORIZON_PAPER, WOODBLOCK_MOODS } from "../world/woodblock-palette";
import { woodblockGlobals } from "../world/shaders/woodblock";
import layoutJson from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { TIER_PREPARATION_OWNER, type EngineContext } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import * as textures from "../ocean/textures";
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

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function skyFixture(season?: { weights: [number, number, number, number] }) {
  vi.stubGlobal("location", { search: "", hash: "" });
  const release = vi.fn();
  const acquire = vi.spyOn(textures, "acquireFxTextures").mockResolvedValue({ noise: new THREE.Texture(), release });
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(37, 1.6, 1, 20000);
  const target = new THREE.Vector3(-8, 16, -50);
  const layout = { version: 3, landmarks: [{ id: "pharos", position: [-20, 0, -120] }] };
  const weather = { state: { breaks: 0, wind: 0.3, windNow: 0.3 }, flash: { azimuth: 0.4, elevation: 10 }, gloom: 0 };
  const services = new Map<string, unknown>([["motion", { reduced: false }], ["quality", { tier: "high" }], ["weather", weather], ["layout", layout]]);
  if (season) services.set("season", { southern: false, ...season });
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
  const dome = () => scene.getObjectByName("sky-woodblock-dome") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  return { scene, camera, timeOfDay, sky, at, dome, service: ctx.services.get("sky")!, uniforms, acquire, release, dispose: () => sky.dispose(ctx) };
}

describe("v3: the woodblock dome is the only sky", () => {
  it("never attaches the legacy card, its storm veil or its star band, at any hour, pitch, yaw or weather", async () => {
    const f = await skyFixture();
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
    const f = await skyFixture();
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

  it("acquires the shared noise texture, skips the dead cloud-atlas bake, and releases it on dispose", async () => {
    const f = await skyFixture();
    expect(f.acquire).toHaveBeenCalledOnce();
    expect(f.scene.getObjectByName("sky-backdrop")).toBeUndefined();
    expect(f.scene.getObjectByName("sky-woodblock-dome")).toBeDefined();
    f.service.setCloudCover(0.5, true);
    expect(() => f.at(12, 15)).not.toThrow();
    f.dispose();
    expect(f.release).toHaveBeenCalledOnce();
  });

  it("dispose is safe after a partial init: fx acquisition fails", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const camera = new THREE.PerspectiveCamera(37, 1.6, 1, 20000);
    const services = new Map<string, unknown>([["layout", { version: 3, landmarks: [] }]]);
    const ctx = {
      scene: new THREE.Scene(), camera, rig: { target: new THREE.Vector3(), distance: 410 },
      uniforms: createWorldUniforms(), services, timeOfDay: new TimeOfDay(),
    } as unknown as EngineContext;
    const acquireFail = vi.spyOn(textures, "acquireFxTextures").mockRejectedValue(new Error("aborted"));
    const sky = new SkySystem();
    await expect(sky.init(ctx)).rejects.toThrow("aborted");
    expect(() => sky.dispose(ctx)).not.toThrow();
    expect(() => new SkySystem().dispose(ctx)).not.toThrow();
    expect(acquireFail).toHaveBeenCalledOnce();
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
    // no Waterline preset: the legacy painted-station offset applies instead
    expect(domeMoonStationAz({ ...layout, camera: { ...layout.camera, presets: {} } } as HarbourLayout)).toBeNull();
  });
});

describe("v3 dome painted solar path (P1-05 dawn / dusk split)", () => {
  const D = Math.PI / 180;
  const layout = layoutJson as unknown as HarbourLayout;
  const pharos = layout.landmarks.find((l) => l.id === "pharos")!.position;
  /** A preset camera's position and its Passage-strip top ray (rad above level) at an aspect. */
  const camOf = (aspect: number | null) => {
    const base = layout.camera.presets.heart!;
    const q = aspect === null ? base : fitPresetToAspect(base, aspect, heroPoints(layout), footPoints(layout));
    const p = q.pitchDeg * D, y = q.yawDeg * D;
    return {
      x: q.target[0] + Math.sin(y) * Math.cos(p) * q.distance, y: q.target[1] + Math.sin(p) * q.distance,
      z: q.target[2] + Math.cos(y) * Math.cos(p) * q.distance, topRay: (-q.pitchDeg + q.fovDeg / 2) * D,
      halfH: Math.atan(Math.tan((q.fovDeg / 2) * D) * (aspect ?? 1.6)) / D,
    };
  };
  const passage = camOf(null), fitted = camOf(1.6);

  it("anchors the split on the Pharos as the fitted 16:10 Heart frames it: dawn 30° east of it, dusk 20° west", () => {
    const pharosAz = Math.atan2(pharos[0] - fitted.x, -(pharos[2] - fitted.z)) / D;
    expect(Math.abs(DOME_SUN_PATH.pharosAzDeg - pharosAz)).toBeLessThan(0.5);
    expect(domeSunAzDeg(DOME_SUN_DAY.rise)).toBeCloseTo(DOME_SUN_PATH.pharosAzDeg + DAWN_DUSK_SUN_SPLIT.dawnDeg, 9);
    expect(domeSunAzDeg(DOME_SUN_DAY.set)).toBeCloseTo(DOME_SUN_PATH.pharosAzDeg + DAWN_DUSK_SUN_SPLIT.duskDeg, 9);
    for (let hour = 0; hour < 24; hour += 0.25) expect(domeSunAzDeg(hour)).toBeCloseTo(DOME_SUN_PATH.pharosAzDeg + dawnDuskSunOffsetDeg(hour), 9);
    // the golden hours rise and set on opposite sides of the tower, both discs inside the fitted Heart's 16:10 field
    const dawn = domeSunPaintedDir(LIGHT_PREVIEW_HOURS.dawn, 0.06), dusk = domeSunPaintedDir(LIGHT_PREVIEW_HOURS.dusk, Math.sin(7 * D));
    const azOf = (d: THREE.Vector3) => Math.atan2(d.x, -d.z) / D;
    expect(azOf(dawn)).toBeGreaterThan(DOME_SUN_PATH.pharosAzDeg + 20);
    expect(azOf(dusk)).toBeLessThan(DOME_SUN_PATH.pharosAzDeg - 15);
    for (const hour of [DOME_SUN_DAY.rise, LIGHT_PREVIEW_HOURS.dawn, LIGHT_PREVIEW_HOURS.dusk, DOME_SUN_DAY.set]) {
      expect(Math.abs(domeSunAzDeg(hour)) + SUN_RADIUS / D).toBeLessThan(fitted.halfH);
    }
  });

  it("keeps the low painted sun clear above every craggy range all day, from the Passage preset and the fitted Heart", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const tod = new TimeOfDay(), u = createWorldUniforms();
    let lowHours = 0;
    for (let hour = 4.5; hour <= 21.5; hour += 0.05) {
      tod.setHour(hour); tod.update(0, 0, u);
      const sunY = u.uSunDir.value.y, sunEl = Math.asin(sunY);
      // the disc only shows while the sun is up (sky-system's sunVis)
      if (THREE.MathUtils.smoothstep(sunEl, -0.06, 0.04) * (1 - THREE.MathUtils.smoothstep(u.uNight.value, 0.35, 0.7)) <= 0) continue;
      const d = domeSunPaintedDir(hour, sunY);
      const az = Math.atan2(d.x, -d.z), el = Math.asin(d.y);
      expect(el).toBeGreaterThanOrEqual(DOME_SUN_PATH.lowEl - 1e-9);
      if (el - SUN_RADIUS > passage.topRay) continue;
      lowHours++;
      for (const cam of [passage, fitted]) {
        let ridge = -Infinity;
        for (let i = 0; i < 4; i++) ridge = Math.max(ridge, rangeTop(i, az, cam.x, cam.z) - rangeFootDepression(i, cam.y));
        expect(el - ridge, `hour ${hour.toFixed(2)}`).toBeGreaterThan(SUN_RADIUS * 0.4);
      }
    }
    expect(lowHours).toBeGreaterThan(20);
    // midday sun (sunY >= 0.38): lifts cleanly above Passage's top ray so noon skies have zero clipped sunset ball
    const noon = domeSunPaintedDir(12, 0.48);
    expect(Math.asin(noon.y) - SUN_RADIUS).toBeGreaterThan(passage.topRay);
    // golden dusk: low, and its whole centre + most of the disc under the Passage's top ray
    const dusk = domeSunPaintedDir(LIGHT_PREVIEW_HOURS.dusk, Math.sin(7 * D));
    expect(Math.asin(dusk.y)).toBeLessThan(0.03);
    expect(Math.asin(dusk.y) + SUN_RADIUS).toBeLessThan(passage.topRay);
    // dawn rises east of where dusk sets (the path slides east → west across the day)
    const dawn = domeSunPaintedDir(LIGHT_PREVIEW_HOURS.dawn, 0.06);
    expect(Math.atan2(dawn.x, -dawn.z)).toBeGreaterThan(Math.atan2(dusk.x, -dusk.z));
  });

  it("splits the dome's sun-side glow with the disc: the uniform follows the painted dawn and dusk stations", async () => {
    const f = await skyFixture();
    f.service.setCloudCover(0.1, true);
    const u = f.dome().material.uniforms;
    f.at(LIGHT_PREVIEW_HOURS.dawn, 15);
    const dawnAz = Math.atan2((u.uSunDir!.value as THREE.Vector3).x, -(u.uSunDir!.value as THREE.Vector3).z);
    f.at(LIGHT_PREVIEW_HOURS.dusk, 15);
    const duskAz = Math.atan2((u.uSunDir!.value as THREE.Vector3).x, -(u.uSunDir!.value as THREE.Vector3).z);
    expect(dawnAz / D).toBeGreaterThan(DOME_SUN_PATH.pharosAzDeg);
    expect(duskAz / D).toBeLessThan(DOME_SUN_PATH.pharosAzDeg);
    expect((dawnAz - duskAz) / D).toBeGreaterThan(40);
    f.dispose();
  });
});

describe("P1-05 / P1-07 / P1-08 / P1-09 the dome reads the live plates, season and precipitation", () => {
  it("prints the blue-hour plate on the dome and keeps the night horizon haze free of the day's paper lift", async () => {
    const f = await skyFixture();
    f.service.setCloudCover(0.1, true);
    const u = f.dome().material.uniforms;
    f.at(20.7, 15);
    const night = f.uniforms.uNight.value;
    expect(blueHourShare(night)).toBeGreaterThan(0.99);
    const want = new THREE.Color(WOODBLOCK_MOODS.blueHour.skyHorizon);
    const hor = u.uHorizon!.value as THREE.Color, haze = u.uHaze!.value as THREE.Color;
    expect(hor.r).toBeCloseTo(want.r, 3); expect(hor.g).toBeCloseTo(want.g, 3); expect(hor.b).toBeCloseTo(want.b, 3);
    // the paper lift is a day haze: by night the air is the plate's own horizon
    const paper = new THREE.Color(WOODBLOCK_MOODS.blueHour.paperHighlight);
    const lifted = want.clone().lerp(paper, HORIZON_PAPER.haze * (1 - night));
    expect(haze.r).toBeCloseTo(lifted.r, 3); expect(haze.b).toBeCloseTo(lifted.b, 3);
    f.at(23, 15);
    const deep = new THREE.Color(WOODBLOCK_MOODS.night.skyHorizon);
    expect(haze.r).toBeCloseTo(deep.r, 3); expect(haze.g).toBeCloseTo(deep.g, 3); expect(haze.b).toBeCloseTo(deep.b, 3);
    f.dispose();
  });

  it("wires the weather's snow (W.uPrecip.y) next to its rain", async () => {
    const f = await skyFixture();
    const u = f.dome().material.uniforms;
    f.uniforms.uPrecip.value.set(0.4, 0.75);
    f.at(12, 15);
    expect((u.uWeather!.value as THREE.Vector4).y).toBeCloseTo(0.4, 9);
    expect(u.uSnow!.value).toBeCloseTo(0.75, 9);
    f.uniforms.uPrecip.value.set(0, 0);
    f.at(12, 15);
    expect(u.uSnow!.value).toBe(0);
    f.dispose();
  });

  it("wires the live season (season-sky.ts) into the dome's uSeasonSky: shape only, the cover stays DEWS", async () => {
    for (const weights of [[0, 1, 0, 0], [0, 0, 0, 1], [0, 0, 1, 0], [1, 0, 0, 0]] as [number, number, number, number][]) {
      const f = await skyFixture({ weights });
      f.service.setCloudCover(0.3, true);
      f.at(12, 15);
      const u = f.dome().material.uniforms;
      const calm = 1 - THREE.MathUtils.smoothstep(0.3, 0.2, 0.55);
      const want = seasonSkyUniform(weights, calm);
      expect((u.uSeasonSky!.value as THREE.Vector4).toArray().map((v) => +v.toFixed(9))).toEqual(want.map((v) => +v.toFixed(9)));
      // the cover (and so every bank's presence) is the same in every season
      expect((u.uCloud!.value as THREE.Vector4).x).toBeCloseTo(0.3, 9);
      f.dispose();
    }
  });
});

describe("D3-04 one horizon: the dome publishes its horizon haze to the surfaces and the sea", () => {
  afterEach(() => { woodblockGlobals.uWbExposure.value = 1; });

  it("writes the dome's horizon pigment to uWbHorizonHaze and the same ÷ exposure into the world haze, calm and storm", async () => {
    const f = await skyFixture();
    const domeMesh = f.scene.getObjectByName("sky-woodblock-dome") as THREE.Mesh;
    const dome = (domeMesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER] as WoodblockSkyDome;
    const want = new THREE.Color();
    for (const [cover, hour] of [[0.1, 12], [0.95, 23], [0.6, 18]] as const) {
      // the press writes this frame's exposure after the sky: the haze must not read last frame's
      woodblockGlobals.uWbExposure.value = 7;
      f.service.setCloudCover(cover, true);
      f.at(hour, 15);
      const exposure = 2 ** f.timeOfDay.exposure;
      dome.horizonHaze(want, THREE.MathUtils.degToRad(15));
      const pig = woodblockGlobals.uWbHorizonHaze.value;
      expect(pig.r).toBeCloseTo(want.r, 4); expect(pig.g).toBeCloseTo(want.g, 4); expect(pig.b).toBeCloseTo(want.b, 4);
      const air = f.uniforms.uHaze.value;
      expect(air.r * exposure).toBeCloseTo(pig.r, 6); expect(air.g * exposure).toBeCloseTo(pig.g, 6); expect(air.b * exposure).toBeCloseTo(pig.b, 6);
    }
    f.dispose();
  });

  it("publishHorizonHaze divides by the exposure given, or the press's current one", () => {
    const given = new THREE.Color();
    publishHorizonHaze({ horizonHaze: (out: THREE.Color) => out.setRGB(0.4, 0.2, 0.1) }, 0, given, 4);
    expect(given.toArray()).toEqual([0.1, 0.05, 0.025]);
    woodblockGlobals.uWbExposure.value = 2;
    const world = new THREE.Color();
    publishHorizonHaze({ horizonHaze: (out: THREE.Color) => out.setRGB(0.4, 0.2, 0.1) }, 0, world);
    expect(world.toArray()).toEqual([0.2, 0.1, 0.05]);
    expect(woodblockGlobals.uWbHorizonHaze.value.toArray()).toEqual([0.4, 0.2, 0.1]);
  });
});

describe("W01 the front hides the painted sun and moon where the dome paints it", () => {
  it("closes the glint by the disc's own world bearing, whichever way the camera faces", async () => {
    const f = await skyFixture();
    f.uniforms.uWindVec.value.set(0, -0.5);   // travelling north, toward the painted noon sun: its far sky turns last
    f.at(12, 15);
    const clear = f.service.shared.uGlintCol.value.r, decks = new Set<number>();
    expect(clear).toBeGreaterThan(0);
    for (const progress of [0, 0.3, 0.55, 0.6, 1]) {
      const lit: number[] = [];
      for (const yaw of [0, 90, 180, -90]) {
        f.service.setFront({ coverFrom: 0.15, coverTo: 0.9, rainTo: 1, progress });
        f.at(12, 15, yaw);
        const sun = domeSunPaintedDir(12, f.uniforms.uSunDir.value.y), wind = f.service.shared.uWeatherSea.value;
        const ahead = skyFrontAhead(sun, f.camera.position, wind.z, wind.w, progress);
        const deck = 1 - THREE.MathUtils.smoothstep(THREE.MathUtils.lerp(0.9, 0.15, ahead), 0.38, 0.72);
        expect(f.service.shared.uGlintCol.value.r / clear, `${progress} ${yaw}`).toBeCloseTo(deck, 5);
        decks.add(deck);
        lit.push(deck);
      }
      if (progress === 0) expect(Math.min(...lit)).toBe(1);
      if (progress === 1) expect(Math.max(...lit)).toBe(0);
    }
    expect([...decks].some((k) => k > 0.01 && k < 0.99)).toBe(true);
    f.dispose();
  });

  it("matches the dome's own feather: half and half on the line, whole beyond it either side", () => {
    const cam = new THREE.Vector3(0, 300, 0), el = 0.2, dir = new THREE.Vector3(Math.cos(el), Math.sin(el), 0);
    const reach = (SKY_FRONT.baseM - 300) / Math.tan(el), span = SKY_FRONT.lineK * SKY_FRONT.reachM;
    const at = (line: number) => skyFrontAhead(dir, cam, 1, 0, (line + span) / (2 * span));
    const feather = SKY_FRONT.featherM + 0.04 * reach;
    expect(at(reach)).toBeCloseTo(0.5, 6);
    expect(at(reach - feather * 1.01)).toBe(1);
    expect(at(reach + feather * 1.01)).toBe(0);
    expect(WOODBLOCK_SKY_FRAG).toContain("smoothstep(-frontW, frontW, dot(skyP, uFront.xy) - uFront.z)");
  });
});

describe("the sky's shared state", () => {
  it("wraps the cloud drift on a whole turn of every bank, so no scroll jumps cells", async () => {
    const f = await skyFixture();
    const clouds = f.sky as unknown as { domeCloudDrift: number }, wrap = 40 * Math.PI;
    for (const c of CLOUD_LAYERS) expect(Math.abs((wrap * c.drift) / (2 * Math.PI) - Math.round((wrap * c.drift) / (2 * Math.PI)))).toBeLessThan(1e-9);
    clouds.domeCloudDrift = 2 * Math.PI - 1e-6;
    f.at(12, 15);
    expect(clouds.domeCloudDrift).toBeGreaterThan(2 * Math.PI);
    clouds.domeCloudDrift = wrap - 1e-6;
    f.at(12, 15);
    expect(clouds.domeCloudDrift).toBeLessThan(0.01);
    f.dispose();
  });

  it("hands the cloud shadows back clear on unmount, and leaves another sky's noise alone", async () => {
    const cs = cloudShadowUniforms;
    for (const foreign of [null, new THREE.Texture()]) {
      const f = await skyFixture();
      f.service.setCloudCover(0.8, true);
      f.service.setFront({ coverFrom: 0.5, coverTo: 0.9, rainTo: 1, progress: 0.5 });
      f.at(12, 15);
      expect(cs.uCloudShadow.value.w).toBeGreaterThan(0);
      if (foreign) cs.uCloudShadowTex.value = foreign;
      f.dispose();
      expect(cs.uCloudShadowTex.value).toBe(foreign);
      expect([cs.uCloudShadow.value.w, cs.uCloudShadowF.value.w, cs.uCloudShadowG.value.y, cs.uCloudShadowG.value.z, cs.uCloudShadowS.value.w]).toEqual([0, 0, 0, 0, 0]);
    }
    cs.uCloudShadowTex.value = null;
  });

  it("samples the cloud field under a uniform gate, never the per-fragment strength", () => {
    expect(CLOUD_SHADOW_GLSL).toContain("if (uCloudShadow.w > 0.001 || (uCloudShadowF.w > 0.5 && uCloudShadowG.y > 0.001)) {");
    expect(CLOUD_SHADOW_GLSL).not.toMatch(/if \(w > /);
  });
});
