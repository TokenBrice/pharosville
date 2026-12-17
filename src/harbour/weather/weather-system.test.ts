import { describe, expect, it } from "vitest";
import { RAIN_WB_STORM_VALUE, rainAmbientGrade } from "./weather-system";
import { WB_STORM_VALUE } from "../world/woodblock-materials";

describe("S41 rain / splash ambient follows the sky's storm grade and gloom", () => {
  it("mirrors the woodblock storm print value", () => {
    expect(RAIN_WB_STORM_VALUE).toBe(WB_STORM_VALUE);
  });

  it("keeps calm weather and the v2 grade unchanged", () => {
    expect(rainAmbientGrade(0, 0, 0, true)).toBe(1);
    expect(rainAmbientGrade(0, 0, 1, true)).toBe(1);
    for (const g of [0, 0.4, 1]) expect(rainAmbientGrade(1, g, 0, false)).toBeCloseTo(1 - 0.3 * g, 12);
  });

  it("prints v3 DANGER drops 1.5–2× darker than the pre-grade ambient, day and night, monotone in storm and gloom", () => {
    for (const night of [0, 1]) {
      const ratio = rainAmbientGrade(1, 1, night, false) / rainAmbientGrade(1, 1, night, true);
      expect(ratio).toBeGreaterThanOrEqual(1.5);
      expect(ratio).toBeLessThanOrEqual(2.05);
    }
    let last = 2;
    for (let s = 0; s <= 1.0001; s += 0.1) {
      const k = rainAmbientGrade(s, s, 0.5, true);
      expect(k).toBeLessThanOrEqual(last);
      expect(k).toBeGreaterThan(0.25);
      last = k;
    }
    expect(rainAmbientGrade(2, 3, -1, true)).toBe(rainAmbientGrade(1, 1, 0, true));
  });
});

import * as THREE from "three";
import { hexToHsl, inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER, WB_FINISHED_BEACON, WOODBLOCK_MOODS } from "../world/woodblock-palette";
import { clearVeilY, Rainbow, RAINBOW_BANDS, RAINBOW_CLEAR_RUNG, RAINBOW_FRAG, RAINBOW_VERT, rainbowBandLight } from "./rainbow";

const hexOf = (rgb: readonly number[]) => `#${new THREE.Color(...(rgb.map((v) => Math.min(1, Math.max(0, v))) as [number, number, number])).getHexString()}`;

describe("P3-03 the 3-band flat woodblock recovery rainbow", () => {
  it("prints three flat mineral bands, the warm gold lead first, none in the One Scarlet or the warm-hue guard", () => {
    expect(RAINBOW_BANDS).toEqual(["#e8c27a", "#9bc4b0", "#7e8ab8"]);
    expect(hexToHsl(RAINBOW_BANDS[0]).hDeg).toBeCloseTo(39.3, 1);
    for (const hex of RAINBOW_BANDS) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), hex).toBe(false);
    }
    // the old Gaussian spectrum (its red lobe) is gone; no new #define axis
    expect(RAINBOW_FRAG).not.toMatch(/1\.0, 0\.16, 0\.10/);
    expect(RAINBOW_FRAG + RAINBOW_VERT).not.toMatch(/#define|#ifdef|fwidth|dFd/);
  });

  it("keeps every band's emitted light out of the guard after the sun's scalar and the moonbow's silver", () => {
    for (const band of [0, 1, 2] as const) for (const sun of [0.2, 0.6, 1]) for (const silver of [0, 1]) for (const k of [0.05, 0.3, 1]) {
      const light = rainbowBandLight(band, sun, silver, k);
      const peak = Math.max(...light), hex = hexOf(light.map((v) => v / peak));
      expect(isAlarmScarlet(hexOf(light)), `${band} ${sun} ${silver} ${k}`).toBe(false);
      expect(inWarmHueGuard(hexOf(light)) && inWarmHueGuard(hex), `${band} ${sun} ${silver} ${k}`).toBe(false);
    }
  });

  it("composites out of the guard over the antisolar day plates (sun up) and, silvered, over the night plates", () => {
    const lin = (hex: string) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
    const M = WOODBLOCK_MOODS;
    // the bow hangs opposite the sun with the sun up (sunUp >= 0.15): the zeniths and the noon / storm horizons; the
    // low sun-side warm horizons (dusk gold, dawn rose) are where the bow never stands
    const day = [M.dawn.skyZenith, M.noon.skyZenith, M.dusk.skyZenith, M.storm.skyZenith, M.noon.skyHorizon, M.storm.skyHorizon];
    const night = [M.night.skyZenith, M.night.skyHorizon, M.blueHour.skyZenith, M.blueHour.skyHorizon];
    for (const band of [0, 1, 2] as const) for (const k of [0.1, 0.5, 1]) {
      for (const [plates, silver] of [[day, 0], [night, 1]] as const) for (const plate of plates) {
        const light = rainbowBandLight(band, 1, silver, k), sky = lin(plate);
        const hex = hexOf(sky.map((v, i) => v + light[i]));
        expect(inWarmHueGuard(hex), `${band} ${k} ${plate}`).toBe(false);
      }
      // and never the One Scarlet over any plate at all
      for (const mood of Object.values(M)) for (const plate of [mood.skyZenith, mood.skyHorizon]) {
        const light = rainbowBandLight(band, 1, 0, k), sky = lin(plate);
        expect(isAlarmScarlet(hexOf(sky.map((v, i) => v + light[i]))), `${band} ${k} ${plate}`).toBe(false);
      }
    }
  });

  it("caps the new-moon clearing veil at RAINBOW_CLEAR_RUNG × B (Law 4: at most 0.12 B, under the outer ports)", () => {
    expect(RAINBOW_CLEAR_RUNG).toBeLessThanOrEqual(0.12);
    expect(RAINBOW_CLEAR_RUNG).toBeLessThan(NIGHT_LUMINANCE_LADDER.outerPort);
    for (const k of [0, 0.5, 1]) for (const clear of [0, 0.5, 1]) {
      expect(clearVeilY(k, clear, WB_FINISHED_BEACON)).toBeLessThanOrEqual(0.12 * WB_FINISHED_BEACON + 1e-9);
    }
    expect(clearVeilY(1, 1, WB_FINISHED_BEACON)).toBeGreaterThan(0.06 * WB_FINISHED_BEACON);
    expect(clearVeilY(1, 0, WB_FINISHED_BEACON)).toBe(0);
    // it reads the press's exposure and ladder reference (÷ exposure: the composite multiplies it back)
    expect(RAINBOW_FRAG).toMatch(/uClear \* 0\.0800 \* uWbLadderRef \/ max\(uWbExposure, 1e-3\)/);
  });

  it("publishes its crown (rainbowApex) on the bow's azimuth, near the top of the frame, only while shown", () => {
    const bow = new Rainbow(), cam = new THREE.PerspectiveCamera(40, 1.6, 1, 5000);
    cam.position.set(0, 20, 300); cam.lookAt(0, 30, 0); cam.updateMatrixWorld();
    const sun = new THREE.Vector3(0.6, 0.5, 0.6).normalize();
    bow.update(0, cam, sun, new THREE.Color(1, 1, 1), 400, 3000);
    expect(bow.apex.visible).toBe(false);
    bow.update(0.8, cam, sun, new THREE.Color(1, 1, 1), 400, 3000);
    expect(bow.apex.visible).toBe(true);
    expect(bow.apex.y).toBeGreaterThan(0.6);
    expect(bow.apex.y).toBeLessThan(1);
    expect(Math.abs(bow.apex.x)).toBeLessThan(0.6);
    // the sun stands to the right (+x), so the antisolar bow leans left
    expect(bow.apex.x).toBeLessThan(0);
    bow.update(0.8, cam, sun, new THREE.Color(1, 1, 1), 400, 3000, 1, 1);
    expect((bow.mesh.material as THREE.ShaderMaterial).uniforms.uClear.value).toBe(1);
    bow.dispose();
  });
});

import { WeatherDirector, type DirectorInput } from "./director";

describe("P3-03 the bow (and its rainbowApex) is gone one frame after the readings turn stale or go missing", () => {
  const input = (level: number | null, extra: Partial<DirectorInput> = {}): DirectorInput =>
    ({ level, band: null, snowShare: 0, sunUp: 1, time: 0, still: true, ...extra });
  const recovered = () => {
    const d = new WeatherDirector();
    for (let t = 0; t < 60; t += 0.1) d.step(0.1, input(3, { time: t }));
    for (let t = 60; t < 180; t += 0.1) d.step(0.1, input(1, { time: t }));
    return d;
  };
  // the weather system feeds director.state.rainbow to Rainbow.update; rainbowApex reads apex.visible
  const apexOf = (bow: Rainbow, strength: number) => {
    const cam = new THREE.PerspectiveCamera(40, 1.6, 1, 5000);
    cam.position.set(0, 20, 300); cam.lookAt(0, 30, 0); cam.updateMatrixWorld();
    bow.update(strength, cam, new THREE.Vector3(0.6, 0.5, 0.6).normalize(), new THREE.Color(1, 1, 1), 400, 3000);
    return bow.apex.visible ? bow.apex : null;
  };

  for (const [name, invalid] of [["stale", input(1, { stale: true, time: 180 })], ["null", input(null, { time: 180 })]] as const) {
    it(`${name}: a strong bow drops to 0 and rainbowApex to null on the very next frame`, () => {
      const d = recovered(), bow = new Rainbow();
      expect(d.state.rainbow).toBeGreaterThan(0.5);
      expect(apexOf(bow, d.state.rainbow)).not.toBeNull();
      d.step(0.1, { ...invalid, forceRainbow: true });
      expect(d.state.rainbow).toBe(0);
      expect(apexOf(bow, d.state.rainbow)).toBeNull();
      expect(bow.mesh.visible).toBe(false);
      bow.dispose();
    });
  }
});
