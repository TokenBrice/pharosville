import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { WB_SHOALS_INK_MAX_Y } from "../../fleet/shaders/woodblock-fleet";
import { WOODBLOCK_SHOALS_INVERSION } from "../../fleet/livery";
import { isAlarmScarlet, nightRungY, WB_FINISHED_BEACON, WOODBLOCK_MOODS } from "../../world/woodblock-palette";
import { WB_NIGHT_VALUE } from "../../world/woodblock-materials";
import { aizuri } from "../../world/shaders/woodblock";
import {
  OCEAN_SURFACE, OCEAN_SURFACE_WOODBLOCK, SHOALS_BULGE, SHOALS_CRESCENT, SHOALS_CURL_RANK, SHOALS_CURLS, SHOALS_DAY_COVER, SHOALS_DROP_OFF,
  SHOALS_KEY_NIGHT_Y, SHOALS_LIP_LINEAR, SHOALS_MOON_BOKASHI, SHOALS_MOON_SILVER, SHOALS_MOON_SILVER_MIX, SHOALS_NIGHT_COVER, SHOALS_NIGHT_FLOOR,
  SHOALS_NIGHT_KNEE, SHOALS_NIGHT_PLATE, SHOALS_NIGHT_VALUE, SHOALS_PIGMENTS, shoalsNightShoulder, SHOALS_SCALLOP, SHOALS_SPIT, SHOALS_STORM_AQUA, SHOALS_STORM_VALUE, SHOALS_TIERS,
  WB_SEA_NIGHT, WB_SEA_STORM,
} from "./surface";

type Tier = keyof typeof SHOALS_TIERS;
/** CPU twin of the shader's scallop term (before the world grain). */
const scallop = ([amp, h1, h2]: readonly number[], a: number) =>
  amp! * (0.62 * Math.sin(h1! * a + 0.7 * h2!) + 0.38 * Math.sin(h2! * a + 1.9)) - amp! * 0.9 * Math.abs(Math.sin(0.5 * h2! * a + 0.4));
/** CPU twin of `wbReefEdge` for a tier (share of the Shoals radius at world bearing a = atan2(dz, dx)). */
const edge = (tier: Tier, a: number) => {
  const nw = Math.cos(a - SHOALS_SPIT.bearing);
  return SHOALS_TIERS[tier] + scallop(SHOALS_SCALLOP[tier], a) + SHOALS_BULGE[tier] * Math.max(nw, 0) + SHOALS_SPIT[tier] * Math.exp(SHOALS_SPIT.sharp * (nw - 1));
};
/** CPU twin of `wbSandbar` (< 0 on the ivory crescent). */
const sandbar = (x: number, z: number, grain = 0) => {
  const a = Math.atan2(z, x), cut = scallop(SHOALS_SCALLOP.core, a) + grain;
  const [ox, oz, or] = SHOALS_CRESCENT.outer, [hx, hz, hr] = SHOALS_CRESCENT.hollow;
  return Math.max(Math.hypot(x - ox, z - oz) - or - cut, hr - Math.hypot(x - hx, z - hz) + 0.5 * cut);
};
/** The slow world grain's reach (coarse noise in [0, 1]) per tier. */
const GRAIN = 0.07 * 0.5 + 0.035 * 0.5;
const grainOf = { core: 1.6, reef: 1, lip: 0.7 } as const;
const range = (tier: Tier) => {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 20000; i++) {
    const e = edge(tier, (i / 20000) * 2 * Math.PI - Math.PI);
    lo = Math.min(lo, e);
    hi = Math.max(hi, e);
  }
  return [lo - GRAIN * grainOf[tier], hi + GRAIN * grainOf[tier]] as const;
};
/** The sandbar's farthest reach from the Shoals centre (with the strongest grain). */
const sandbarReach = () => {
  let far = 0;
  for (let i = 0; i <= 200; i++) for (let j = 0; j <= 200; j++) {
    const x = -1.2 + (2.4 * i) / 200, z = -1.2 + (2.4 * j) / 200;
    if (sandbar(x, z, GRAIN * grainOf.core) < 0) far = Math.max(far, Math.hypot(x, z));
  }
  return far;
};
const luminance = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

// The shipped Shoals: radius 44 m, outer slot ring at 43.7 m, medium hulls 13 m long.
const SHOALS_R = 44, OUTER = 43.7 / SHOALS_R, INNER = 23.5 / SHOALS_R, BOW = (43.7 + 6.5) / SHOALS_R;
const NW = Math.atan2(-1, -1), SE = Math.atan2(1, 1);
/** The two Shoals inversion tones as the fleet prints them (display Y): capped at WB_SHOALS_INK_MAX_Y, at most 1x. */
const inverted = [WOODBLOCK_SHOALS_INVERSION.canvas, WOODBLOCK_SHOALS_INVERSION.hull]
  .map((h) => Math.min(luminance(new THREE.Color(h)), WB_SHOALS_INK_MAX_Y));
/** Full-night plate (display Y) for a tier of value tierY: pulled toward the sandbar, the night value, the moon bokashi side b (-1 … 1). */
const nightPlate = (tierY: number, b: number) => {
  const sand = luminance(new THREE.Color(SHOALS_PIGMENTS.sandbar));
  return (tierY + (sand - tierY) * SHOALS_NIGHT_PLATE) * SHOALS_NIGHT_VALUE * (1 + SHOALS_MOON_BOKASHI * b);
};

describe("woodblock Shoals reef", () => {
  it("leaves the v2 sea untouched and paints the reef only in woodblock mode", () => {
    for (const token of ["wbReefEdge", "wbSandbar", "dLip", "keyline", "uWbShoals"]) expect(OCEAN_SURFACE).not.toContain(token);
    // definition + sandbar rim + reef + lip
    expect(OCEAN_SURFACE_WOODBLOCK.match(/wbReefEdge\(/g)).toHaveLength(4);
    for (const tier of ["reef", "lip"] as const) expect(OCEAN_SURFACE_WOODBLOCK).toContain(`wbReefEdge(${SHOALS_TIERS[tier].toFixed(3)}, vec3(`);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(SHOALS_LIP_LINEAR.map((v) => v.toFixed(4)).join(", "));
    expect(OCEAN_SURFACE_WOODBLOCK).toContain((SHOALS_CURLS / (2 * Math.PI)).toFixed(4));
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(SHOALS_CURL_RANK.toFixed(3));
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(SHOALS_SPIT.bearing.toFixed(3));
    // the scallops are periodic round the rim: integer harmonics, half-integer |sin| cusps
    for (const [, h1, h2] of Object.values(SHOALS_SCALLOP)) expect(Number.isInteger(h1) && Number.isInteger(h2)).toBe(true);
    for (const tier of ["reef", "lip"] as const) expect(Math.abs(edge(tier, Math.PI) - edge(tier, -Math.PI))).toBeLessThan(1e-9);
    expect(Number.isInteger(SHOALS_CURLS)).toBe(true);
    // no radioactive cyan pool: the v2 reef zone's neon tint is not the woodblock shelf
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("smoothstep(0.06, 0.84, zones.r) * 0.5");
  });

  it("is an organic asymmetric shelf, not a bullseye: an elongated north-west spit and a crescent sandbar", () => {
    for (const tier of ["reef", "lip"] as const) {
      const [lo, hi] = range(tier);
      expect(hi - lo).toBeGreaterThan(0.25);
      // the spit reaches north-west, far past the south-east rim
      expect(edge(tier, NW) - edge(tier, SE)).toBeGreaterThan(0.25);
    }
    expect(edge("lip", NW)).toBeGreaterThan(1.6);
    // the ivory bar is a crescent: solid to the north-west, open (a sea-glass lagoon) at the centre and south-east
    expect(sandbar(-0.4, -0.4)).toBeLessThan(0);
    expect(sandbar(0.15, 0.15)).toBeGreaterThan(0);
    expect(sandbar(0.42, 0.42)).toBeGreaterThan(0);
    expect(SHOALS_TIERS.reef).toBeLessThan(SHOALS_TIERS.lip);
  });

  it("holds every anchored hull on the pale reef: centres inside the sea-glass tier, bows inside the jade lip", () => {
    expect(range("reef")[0]).toBeGreaterThan(OUTER);
    expect(range("lip")[0]).toBeGreaterThan(BOW);
    expect(sandbarReach()).toBeLessThan(range("reef")[0]);
    expect(INNER).toBeLessThan(range("reef")[0]);
  });

  it("grades ivory sandbar → sea-glass → jade lip → mineral drop-off, outside the One Scarlet band", () => {
    const y = (hex: string) => luminance(new THREE.Color(hex));
    expect(y(SHOALS_PIGMENTS.sandbar)).toBeGreaterThan(y(SHOALS_PIGMENTS.seaGlass));
    expect(y(SHOALS_PIGMENTS.seaGlass)).toBeGreaterThan(y(SHOALS_PIGMENTS.lip));
    expect(y(SHOALS_PIGMENTS.lip)).toBeGreaterThan(y(SHOALS_PIGMENTS.dropOff));
    expect(new THREE.Color(SHOALS_PIGMENTS.lip).r).toBeCloseTo(SHOALS_LIP_LINEAR[0], 3);
    for (const hex of Object.values(SHOALS_PIGMENTS)) expect(isAlarmScarlet(hex)).toBe(false);
    expect(SHOALS_DROP_OFF).toBeGreaterThan(0);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(SHOALS_DROP_OFF.toFixed(3));
  });

  it("keeps dark reefed hulls at >= 3:1 against every tier by day, and against the moonlit plate by night (Law 5)", () => {
    const [sand, glass, lip] = [SHOALS_PIGMENTS.sandbar, SHOALS_PIGMENTS.seaGlass, SHOALS_PIGMENTS.lip].map((h) => luminance(new THREE.Color(h)));
    for (const hull of inverted) {
      for (const t of [sand!, glass!, lip!]) expect(contrast(t * 0.9, hull)).toBeGreaterThanOrEqual(3);
      // by moonlight each tier's value is pulled toward the sandbar's, dimmed to the night value, on the bokashi's dim side
      for (const t of [sand!, glass!, lip!]) expect(contrast(nightPlate(t, -1), hull)).toBeGreaterThanOrEqual(3);
    }
    // L* ~80 by day for the reef the hulls sit on; Law 4: the night shelf's bright side never outshines a decorative lantern
    const lStar = (v: number) => (v > 216 / 24389 ? 116 * Math.cbrt(v) - 16 : (24389 / 27) * v);
    expect(lStar(glass!)).toBeGreaterThan(75);
    // (absolute Y against the rung's absolute ceiling, 0.235 × B: the bright side runs past it, the shoulder holds it)
    expect(shoalsNightShoulder(nightPlate(sand!, 1), WB_FINISHED_BEACON)).toBeLessThanOrEqual(nightRungY("decorativeLanternMax"));
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`mix(1.0, ${SHOALS_NIGHT_VALUE.toFixed(2)}, uNight)`);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`${SHOALS_NIGHT_PLATE.toFixed(2)}), uNight)`);
  });

  it("holds the moonlit plate's worst-case trough >= 0.145 Y and >= 3:1 behind every hull at the bow (r = 43.7 m + 6.5 m)", () => {
    // the bows (BOW = 1.141 of the radius) sit on the jade lip whatever the scallop, spit and grain: the plate holds there
    expect(BOW).toBeCloseTo(1.141, 3);
    expect(range("lip")[0]).toBeGreaterThan(BOW);
    // the lip is the plate's darkest tier (its inner bokashi only lifts it); the moon bokashi's dim side is the trough
    const lip = SHOALS_LIP_LINEAR[0] * 0.2126 + SHOALS_LIP_LINEAR[1] * 0.7152 + SHOALS_LIP_LINEAR[2] * 0.0722;
    const base = nightPlate(lip, 0), trough = nightPlate(lip, -1);
    expect(base).toBeGreaterThanOrEqual(SHOALS_NIGHT_FLOOR / (1 - SHOALS_MOON_BOKASHI));   // >= 0.177 before the bokashi
    expect(trough).toBeGreaterThanOrEqual(SHOALS_NIGHT_FLOOR);
    expect(SHOALS_NIGHT_FLOOR).toBeGreaterThanOrEqual(0.145);
    expect(SHOALS_MOON_BOKASHI).toBeCloseTo(0.18, 9);
    // both inverted Shoals tones print at <= 0.015 Y (the fleet's cap), so all 20 slots keep >= 3.0:1 on the trough
    expect(WB_SHOALS_INK_MAX_Y).toBeLessThanOrEqual(0.015);
    for (const hull of inverted) {
      expect(hull).toBeLessThanOrEqual(0.015);
      expect(contrast(trough, hull)).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(SHOALS_NIGHT_FLOOR, WB_SHOALS_INK_MAX_Y)).toBeGreaterThanOrEqual(3 - 1e-9);
    // nothing inside the lip prints under the floor by night: full cover, pale keylines, the reef-stack curls
    expect(SHOALS_NIGHT_COVER).toBe(1);
    expect(SHOALS_KEY_NIGHT_Y).toBeGreaterThanOrEqual(SHOALS_NIGHT_FLOOR);
    expect(luminance(new THREE.Color(WOODBLOCK_MOODS.night.contourCream)) * 0.35).toBeGreaterThanOrEqual(SHOALS_NIGHT_FLOOR);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`moonSilver * (${SHOALS_KEY_NIGHT_Y.toFixed(3)} / wbLuma(moonSilver)), uNight)`);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`shelf *= 1.0 + ${SHOALS_MOON_BOKASHI.toFixed(2)} * clamp(dot(sh, ray), -1.0, 1.0) * uNight;`);
    // the silver settles 0.85 of the way; the old additive night rim is gone (it lifted only the lip's edge)
    expect(SHOALS_MOON_SILVER_MIX).toBeCloseTo(0.85, 9);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`(plateY / wbLuma(moonSilver)), ${SHOALS_MOON_SILVER_MIX.toFixed(2)} * uNight)`);
    expect(OCEAN_SURFACE_WOODBLOCK).not.toContain("0.07 * uNight");
    // the drop-off and its halo feather strictly outside the lip
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float inDrop = (1.0 - inLip)");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float halo = (1.0 - inLip)");
  });

  it("Law 4: a soft shoulder holds the night plate's bright side (and its keylines, curls) under the lantern rung", () => {
    const B = WB_FINISHED_BEACON, ceil = nightRungY("decorativeLanternMax");
    expect(ceil).toBeCloseTo(0.235 * 0.85, 9);   // 0.19975
    const sand = luminance(new THREE.Color(SHOALS_PIGMENTS.sandbar)), glass = luminance(new THREE.Color(SHOALS_PIGMENTS.seaGlass));
    const lip = SHOALS_LIP_LINEAR[0] * 0.2126 + SHOALS_LIP_LINEAR[1] * 0.7152 + SHOALS_LIP_LINEAR[2] * 0.0722;
    // the raw bright side, the 0.20 pale keyline and the night curls all ran over the rung before the shoulder
    const curlY = luminance(new THREE.Color(WOODBLOCK_MOODS.night.contourCream)) * 0.35;
    expect(nightPlate(sand, 1)).toBeGreaterThan(ceil);
    expect(SHOALS_KEY_NIGHT_Y).toBeGreaterThan(ceil);
    for (const y of [nightPlate(sand, 1), SHOALS_KEY_NIGHT_Y, curlY, 0.3, 1, 10]) expect(shoalsNightShoulder(y, B)).toBeLessThanOrEqual(ceil);
    // smooth and monotonic: no flat clip, no fold
    let prev = 0, monotone = true, maxStep = 0;
    for (let y = 0; y <= 0.5; y += 1e-4) {
      const v = shoalsNightShoulder(y, B);
      if (!(v >= prev)) monotone = false;
      const step = v - prev;
      if (!Number.isNaN(maxStep) && !(step <= maxStep)) maxStep = step;
      prev = v;
    }
    expect(monotone).toBe(true);
    expect(maxStep).toBeLessThanOrEqual(1e-4 + 1e-12);
    // the trough (>= 0.145), the sea-glass plate (~0.158) and everything up to the knee print untouched
    const trough = nightPlate(lip, -1), glassNight = nightPlate(glass, -1);
    expect(trough).toBeGreaterThanOrEqual(SHOALS_NIGHT_FLOOR);
    for (const y of [SHOALS_NIGHT_FLOOR, trough, glassNight, SHOALS_NIGHT_KNEE * ceil]) {
      expect(y).toBeLessThanOrEqual(SHOALS_NIGHT_KNEE * ceil);
      expect(shoalsNightShoulder(y, B)).toBe(y);
    }
    // so every inverted hull keeps >= 3.2:1 on the glass and >= 3:1 on the trough, with the bright side <= the rung
    for (const hull of inverted) {
      expect(contrast(glassNight, hull)).toBeGreaterThanOrEqual(3.2);
      expect(contrast(trough, hull)).toBeGreaterThanOrEqual(3);
      expect(contrast(shoalsNightShoulder(nightPlate(sand, 1), B), hull)).toBeGreaterThanOrEqual(3.2);
    }
    // the shader: after the curls, inside the lip, by night, on display Y (× exposure) against 0.235 × uWbLadderRef
    const w = OCEAN_SURFACE_WOODBLOCK;
    const at = w.indexOf("float shCap = 0.235 * uWbLadderRef");
    expect(at).toBeGreaterThan(w.indexOf("col = mix(col, uWbContourCream * mix(1.0, 0.35, uNight) / uWbExposure, curl"));
    expect(w).toContain(`shKnee = ${SHOALS_NIGHT_KNEE.toFixed(3)} * shCap`);
    expect(w).toContain("float shY = wbLuma(col) * uWbExposure;");
    expect(w).toContain("col *= mix(1.0, min(shY, shTo) / max(shY, 1e-5), inLip * uNight);");
    expect(OCEAN_SURFACE).not.toContain("shCap");
  });

  it("keeps dark distressed hulls >= 3.2:1 on the composed reef, by night and in a full night storm (Law 5)", () => {
    const y = (hex: string) => luminance(new THREE.Color(hex));
    const [sand, glass] = [y(SHOALS_PIGMENTS.sandbar), y(SHOALS_PIGMENTS.seaGlass)];
    const lip = SHOALS_LIP_LINEAR[0] * 0.2126 + SHOALS_LIP_LINEAR[1] * 0.7152 + SHOALS_LIP_LINEAR[2] * 0.0722;
    // the moonlit / storm hue shifts keep the plate's value (aizuri-e contracts chroma at constant luminance)
    for (const hex of [SHOALS_MOON_SILVER, SHOALS_STORM_AQUA]) {
      const c = new THREE.Color(hex), a = aizuri([c.r, c.g, c.b], 0.55);
      expect(a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722).toBeCloseTo(luminance(c), 6);
    }
    /** CPU twin of the shader's shelf composite (display Y): tier value tierY, night n, storm s, bokashi side b, over sea seaY. */
    const composed = (tierY: number, n: number, s: number, seaY: number, b = -1) => {
      const plateY = tierY + (sand! - tierY) * SHOALS_NIGHT_PLATE * n;
      const shelfY = plateY * (1 + (SHOALS_NIGHT_VALUE - 1) * n) * (1 + (SHOALS_STORM_VALUE - 1) * s * (1 - n)) * (1 + SHOALS_MOON_BOKASHI * b * n);
      const cover = SHOALS_DAY_COVER + (SHOALS_NIGHT_COVER - SHOALS_DAY_COVER) * n;
      return seaY + (shelfY - seaY) * cover;
    };
    expect(Math.min(SHOALS_DAY_COVER, SHOALS_NIGHT_COVER)).toBeGreaterThanOrEqual(0.9);
    // the underlying sea: the darkest night band (worst case for a pale plate), the storm slate by day
    const nightSea = Math.min(y(WB_SEA_NIGHT.deep), y(WB_SEA_NIGHT.coast)), daySea = y(WB_SEA_STORM);
    // keylines are hairlines: past 1.2 px from a tier edge they no longer touch the reef a hull sits on
    const keyline = (d: number, px: number) => 1 - Math.min(1, Math.max(0, (Math.abs(d) - 0.35 * px) / (0.85 * px)));
    expect(keyline(1.2, 1)).toBe(0);
    // the fleet's inversion prints absolute tones (display Y, at most 1x the capped pigment) whatever the weather
    for (const hull of inverted) {
      for (const [n, s, seaY] of [[1, 0, nightSea], [1, 1, nightSea], [0, 1, daySea], [0, 0, daySea]] as const) {
        for (const tier of [glass!, sand!]) expect(contrast(composed(tier, n, s, seaY), hull)).toBeGreaterThanOrEqual(3.2);
        // the bows reach onto the jade lip: >= 3:1 there too
        expect(contrast(composed(lip, n, s, seaY), hull)).toBeGreaterThanOrEqual(3);
      }
    }
    // Law 4: the night shelf stays a moonlit plate, never a lamp (its bright side included)
    expect(sand! * SHOALS_NIGHT_VALUE * (1 + SHOALS_MOON_BOKASHI)).toBeLessThanOrEqual(0.25);
    expect(WB_NIGHT_VALUE).toBeGreaterThan(SHOALS_NIGHT_VALUE);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float shelfK = inLip;");   // no storm cut of the coverage
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`shelfK * mix(${SHOALS_DAY_COVER.toFixed(2)}, ${SHOALS_NIGHT_COVER.toFixed(2)}, uNight)`);
  });
});
