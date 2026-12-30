import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DAWN_DUSK_SUN_SPLIT, DAWN_KEY_COLORS, DAY_AIR, DEFAULT_KEYFRAMES, dawnDuskSunOffsetDeg, LIGHT_PREVIEW_HOURS, LIGHT_PREVIEW_LABEL, MORNING_AIR, styleCDirection, TimeOfDay,
  seasonalKeyHour, type LightPreset,
} from "./time-of-day";
import { createWorldUniforms } from "./uniforms";
import { hexToHsl, inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";

describe("time of day", () => {
  it("keyframes are ordered and wrap 0 → 24", () => {
    const hours = DEFAULT_KEYFRAMES.map((k) => k.hour);
    expect(hours[0]).toBe(0);
    expect(hours[hours.length - 1]).toBe(24);
    for (let i = 1; i < hours.length; i++) expect(hours[i]).toBeGreaterThan(hours[i - 1]);
  });

  it("style C light angles keep their relation to the camera (Blender cam az 225° ↔ runtime yaw 45°)", () => {
    // a light at the camera's own azimuth must point back toward the runtime camera (+x, +z)
    const d = styleCDirection(225, 0);
    expect(d.x).toBeCloseTo(Math.SQRT1_2, 5);
    expect(d.z).toBeCloseTo(Math.SQRT1_2, 5);
    // golden sun (az 288°, el 9°) sits 63° off the camera azimuth
    const g = styleCDirection(288, 9);
    const ang = Math.acos((g.x * Math.SQRT1_2 + g.z * Math.SQRT1_2) / Math.hypot(g.x, g.z)) * 180 / Math.PI;
    expect(ang).toBeCloseTo(63, 3);
    expect(Math.asin(g.y) * 180 / Math.PI).toBeCloseTo(9, 3);
  });
});

describe("local hour cache", () => {
  beforeEach(() => vi.stubGlobal("location", { search: "", hash: "" }));
  afterEach(() => vi.unstubAllGlobals());

  it("starts without a location (server or worker)", () => {
    vi.stubGlobal("location", undefined);
    expect(() => new TimeOfDay()).not.toThrow();
  });

  it("derives local time only once per wall-clock second, including backwards clock jumps", () => {
    const tod = new TimeOfDay(), u = createWorldUniforms();
    const getHours = vi.spyOn(Date.prototype, "getHours");
    const now = new Date(2026, 9, 19, 12, 34, 56, 100).getTime();
    tod.update(now, 0, u);
    tod.update(now + 100, 0.1, u);
    expect(getHours).toHaveBeenCalledTimes(1);
    expect(tod.clockHour).toBe(12 + 34 / 60 + 56 / 3600);
    tod.update(now + 1000, 1, u);
    expect(getHours).toHaveBeenCalledTimes(2);
    expect(tod.clockHour).toBe(12 + 34 / 60 + 57 / 3600);
    tod.update(now - 1000, 2, u);
    expect(getHours).toHaveBeenCalledTimes(3);
    expect(tod.clockHour).toBe(12 + 34 / 60 + 55 / 3600);
    getHours.mockRestore();
  });

  it("always resets uniforms and grade even when the local hour stays cached or pinned", () => {
    const tod = new TimeOfDay(), u = createWorldUniforms();
    const now = new Date(2026, 9, 19, 12, 0, 0, 100).getTime();
    tod.update(now, 0, u);
    const sun = u.uSunColor.value.clone(), saturation = tod.grade.saturation;
    u.uSunColor.value.setRGB(0, 0, 0);
    tod.grade.saturation = -10;
    tod.update(now + 10, 0.01, u);
    expect(u.uSunColor.value.equals(sun)).toBe(true);
    expect(tod.grade.saturation).toBe(saturation);
    tod.setHour(12);
    tod.update(now, 0, u);
    tod.grade.saturation = -10;
    tod.update(now, 0, u);
    expect(tod.grade.saturation).toBe(saturation);
    tod.setHour(null);
    tod.speed = 2;
    tod.update(now, 3600, u);
    expect(tod.clockHour).toBe(13);
  });

  it("wraps slowed clocks into [0, 24) and keeps seasonalKeyHour anchors stable without per-frame arrays", () => {
    const tod = new TimeOfDay(), u = createWorldUniforms();
    const midnight = new Date(2026, 9, 19, 0, 0, 0, 0).getTime();
    tod.speed = 0.25;
    tod.update(midnight, 4 * 3600, u);
    expect(tod.clockHour).toBeGreaterThanOrEqual(0);
    expect(tod.clockHour).toBeLessThan(24);
    expect(tod.clockHour).toBeCloseTo(21, 6);
    tod.speed = 0.5;
    tod.update(midnight, 2 * 3600, u);
    expect(tod.clockHour).toBeGreaterThanOrEqual(0);
    expect(tod.clockHour).toBeLessThan(24);
    expect(tod.clockHour).toBeCloseTo(23, 6);

    expect(seasonalKeyHour(6, 6, 19.85)).toBeCloseTo(6, 6);
    expect(seasonalKeyHour(19.85, 6, 19.85)).toBeCloseTo(19.85, 6);
    expect(seasonalKeyHour(-1, 6, 19.85)).toBe(seasonalKeyHour(23, 6, 19.85));
    for (const h of [-48, -1, 0, 6, 12, 19.85, 24, 48]) {
      const k = seasonalKeyHour(h, 8.5, 16.9);
      expect(k).toBeGreaterThanOrEqual(0);
      expect(k).toBeLessThan(24);
    }
  });
});

describe("E03a hero value lock", () => {
  const key = (hour: number) => DEFAULT_KEYFRAMES.find((k) => k.hour === hour)!;
  const close = (hex: string, authored: string, k = DAY_AIR) => {
    const a = new THREE.Color(hex), b = new THREE.Color(authored).multiplyScalar(k);
    for (const c of ["r", "g", "b"] as const) expect(a[c]).toBeCloseTo(b[c], 2);
  };

  it("sets the day keys' horizon and haze DAY_AIR below their authored colours (linear), one air for sky, sea and fog", () => {
    expect(DAY_AIR).toBeLessThanOrEqual(0.85);
    close(key(12).horizon, "#E8F1F4"); close(key(12).haze, "#BCD3DF");
    close(key(16).horizon, "#F1E6D4"); close(key(16).haze, "#C9C6C8");
  });

  it("clears the back-lit morning's air a step below noon's and lifts its key no higher than the afternoon's", () => {
    expect(MORNING_AIR).toBeLessThan(1);
    expect(MORNING_AIR).toBeGreaterThanOrEqual(0.8);
    close(key(8.5).horizon, "#E6EEF0", DAY_AIR * MORNING_AIR); close(key(8.5).haze, "#C2D3DC", DAY_AIR * MORNING_AIR);
    expect(key(8.5).sunIntensity).toBeLessThanOrEqual(key(16).sunIntensity);
    expect(key(8.5).sunIntensity).toBeGreaterThan(key(6.4).sunIntensity);
  });

  it("leaves the dawn, golden and night keys their own light", () => {
    expect(key(6.4).horizon).toBe("#E5CEBD");
    expect(key(18.5).horizon).toBe("#FFD99C");
    expect(key(22).horizon).toBe("#1D2740");
    expect(key(22).haze).toBe("#151C30");
  });

  it("P1-05 splits dawn from dusk: opposite sun azimuths, a pearl-rose dawn key vs an amber dusk, the same key luminance", () => {
    const dawnKeys = [key(5.5), key(6.4)], duskKeys = [key(18.5), key(19.2), key(19.7)];
    const NOON_AZ = key(12).sunAz!;
    const side = (az: number) => Math.sign(((az - NOON_AZ + 540) % 360) - 180);
    // the physical key rises on one side of the noon azimuth and sets on the other, well apart
    for (const d of dawnKeys) for (const e of duskKeys) {
      expect(side(d.sunAz!)).toBe(-1);
      expect(side(e.sunAz!)).toBe(1);
      expect(Math.abs(((e.sunAz! - d.sunAz! + 540) % 360) - 180)).toBeGreaterThan(90);
    }
    // the painted sun's station: +30° east of the Pharos at dawn, −20° west at dusk (Wave 2 D6-A)
    expect(DAWN_DUSK_SUN_SPLIT.dawnDeg).toBe(30);
    expect(DAWN_DUSK_SUN_SPLIT.duskDeg).toBe(-20);
    expect(dawnDuskSunOffsetDeg(LIGHT_PREVIEW_HOURS.dawn)).toBeGreaterThan(25);
    expect(dawnDuskSunOffsetDeg(LIGHT_PREVIEW_HOURS.dusk)).toBeLessThan(-15);
    expect(dawnDuskSunOffsetDeg(4)).toBe(30);
    expect(dawnDuskSunOffsetDeg(21)).toBe(-20);
    // the ribbons' light: dawn's key is a lower-chroma, rosier hue than dusk's amber gold
    const hsl = (hex: string) => new THREE.Color(hex).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
    const chroma = (hex: string) => { const c = new THREE.Color(hex).convertLinearToSRGB(); return Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b); };
    expect(key(5.5).sunColor).toBe(DAWN_KEY_COLORS.firstLight);
    expect(key(6.4).sunColor).toBe(DAWN_KEY_COLORS.dawn);
    for (const d of dawnKeys) for (const e of duskKeys) expect(chroma(d.sunColor)).toBeLessThan(chroma(e.sunColor));
    // …and rosier than the golden hold's gold (the 19.7 sunset key is the deepest, darkest gold)
    for (const d of dawnKeys) for (const e of [key(18.5), key(19.2)]) expect(hsl(d.sunColor).h).toBeLessThan(hsl(e.sunColor).h);
    // re-solved intensities keep the dawn keys' luminance (Y × intensity) where the old amber keys had it
    const Y = (hex: string) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
    expect(Y(key(5.5).sunColor) * key(5.5).sunIntensity).toBeCloseTo(Y("#FF875A") * 1.7, 2);
    expect(Y(key(6.4).sunColor) * key(6.4).sunIntensity).toBeCloseTo(Y("#FFA470") * 4.3, 2);
  });

});

describe("P1 remediation: the One Warm-Hue rule across every time-of-day key", () => {
  it("prints every warm key, horizon, haze and fill hex at H >= 36° or S <= 0.44, never One Scarlet", () => {
    let warm = 0;
    for (const k of DEFAULT_KEYFRAMES) for (const [name, v] of Object.entries(k)) {
      if (typeof v !== "string" || !v.startsWith("#")) continue;
      const { hDeg, s } = hexToHsl(v);
      if (hDeg < 60 || hDeg >= 300) warm++;
      expect(isAlarmScarlet(v), `${k.hour} ${name} ${v}`).toBe(false);
      expect(inWarmHueGuard(v), `${k.hour} ${name} ${v} (H ${hDeg.toFixed(1)}°, S ${s.toFixed(2)}) breaks the warm-hue rule`).toBe(false);
    }
    expect(warm).toBeGreaterThan(15);
    // the dawn keys hold their pearl-rose hue at pearl chroma (S <= 0.44); the retired keys broke the rule
    for (const hex of Object.values(DAWN_KEY_COLORS)) {
      expect(hexToHsl(hex).hDeg).toBeLessThan(36);
      expect(hexToHsl(hex).s).toBeLessThanOrEqual(0.44);
    }
    for (const old of ["#F4A88E", "#FFBE9C", "#FF6E40", "#FFAE64", "#F09A78"]) expect(inWarmHueGuard(old), old).toBe(true);
  });
});

describe("decorative light preview", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("holds dawn / noon / dusk / night and returns to the clock on live", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const tod = new TimeOfDay(), u = createWorldUniforms();
    const now = new Date(2026, 9, 19, 9, 30, 0, 0).getTime();
    expect(tod.getLightPreview()).toBe("live");
    for (const [preset, hour] of [["dawn", 6.33], ["noon", 12], ["dusk", 18.8], ["night", 22]] as const) {
      tod.setLightPreview(preset);
      tod.update(now, 1, u);
      expect(tod.getLightPreview()).toBe(preset);
      expect(tod.hour).toBe(hour);
      expect(tod.clockHour).toBe(hour);
      expect(LIGHT_PREVIEW_HOURS[preset]).toBe(hour);
    }
    expect(u.uNight.value).toBe(1);
    tod.setLightPreview("live");
    tod.update(now, 2, u);
    expect(tod.clockHour).toBeCloseTo(9.5);
    expect(u.uNight.value).toBe(0);
    tod.setLightPreview("sunrise" as LightPreset);
    expect(tod.getLightPreview()).toBe("live");
    expect(LIGHT_PREVIEW_LABEL).toBe("Decorative light preview — live market signals unchanged");
  });

  it("keeps the pinned ?t= underneath a preview, and ignores the season remap while previewing", () => {
    vi.stubGlobal("location", { search: "?t=20.7", hash: "" });
    const tod = new TimeOfDay(), u = createWorldUniforms();
    tod.season = { sunrise: 8.5, sunset: 16.9, noonElevation: 20, sunTint: new THREE.Color(1, 1, 1), saturation: 1, skyPale: 0 };
    tod.setLightPreview("noon");
    tod.update(0, 0, u);
    expect(tod.hour).toBe(12);
    expect(tod.pinned).toBeCloseTo(20.7, 9);
    tod.setLightPreview("live");
    tod.update(0, 0, u);
    expect(tod.clockHour).toBeCloseTo(20.7, 9);
    expect(Math.abs(tod.hour - 20.7)).toBeGreaterThan(0.01); // the season remaps the live (pinned) hour as before
  });
});
