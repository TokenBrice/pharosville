import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { isAlarmScarlet } from "../../world/woodblock-palette";
import { WB_NIGHT_VALUE, woodblockValue } from "../../world/woodblock-materials";
import { aizuri } from "../../world/shaders/woodblock";
import {
  OCEAN_SURFACE, OCEAN_SURFACE_WOODBLOCK, SHOALS_BULGE, SHOALS_CRESCENT, SHOALS_CURL_RANK, SHOALS_CURLS, SHOALS_DAY_COVER, SHOALS_DROP_OFF,
  SHOALS_LIP_LINEAR, SHOALS_MOON_SILVER, SHOALS_NIGHT_COVER, SHOALS_NIGHT_PLATE, SHOALS_NIGHT_VALUE, SHOALS_PIGMENTS, SHOALS_SCALLOP, SHOALS_SPIT,
  SHOALS_STORM_AQUA, SHOALS_STORM_VALUE, SHOALS_TIERS, WB_SEA_NIGHT, WB_SEA_STORM,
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
    for (const hull of ["#14191d", "#2b3238"].map((h) => luminance(new THREE.Color(h)))) {
      for (const t of [sand!, glass!, lip!]) expect(contrast(t * 0.9, hull)).toBeGreaterThanOrEqual(3);
      // by moonlight each tier's value is pulled toward the sandbar's, then dimmed to the night value
      for (const t of [sand!, glass!]) {
        const plate = t + (sand! - t) * SHOALS_NIGHT_PLATE;
        expect(contrast(plate * 0.9 * SHOALS_NIGHT_VALUE, hull * SHOALS_NIGHT_VALUE)).toBeGreaterThanOrEqual(3);
      }
    }
    // L* ~80 by day for the reef the hulls sit on; Law 4: the night shelf never brighter than a decorative lantern
    const lStar = (v: number) => (v > 216 / 24389 ? 116 * Math.cbrt(v) - 16 : (24389 / 27) * v);
    expect(lStar(glass!)).toBeGreaterThan(75);
    expect(sand! * SHOALS_NIGHT_VALUE).toBeLessThanOrEqual(0.25);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`mix(1.0, ${SHOALS_NIGHT_VALUE.toFixed(2)}, uNight)`);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`${SHOALS_NIGHT_PLATE.toFixed(2)}), uNight)`);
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
    /** CPU twin of the shader's shelf composite for a tier of value tierY (night share n, storm s) over sea seaY. */
    const composed = (tierY: number, n: number, s: number, seaY: number) => {
      const plateY = tierY + (sand! - tierY) * SHOALS_NIGHT_PLATE * n;
      const shelfY = plateY * (1 + (SHOALS_NIGHT_VALUE - 1) * n) * (1 + (SHOALS_STORM_VALUE - 1) * s * (1 - n));
      const cover = SHOALS_DAY_COVER + (SHOALS_NIGHT_COVER - SHOALS_DAY_COVER) * n;
      return seaY + (shelfY - seaY) * cover;
    };
    expect(Math.min(SHOALS_DAY_COVER, SHOALS_NIGHT_COVER)).toBeGreaterThanOrEqual(0.9);
    // the underlying sea: the darkest night band (worst case for a pale plate), the storm slate by day
    const nightSea = Math.min(y(WB_SEA_NIGHT.deep), y(WB_SEA_NIGHT.coast)), daySea = y(WB_SEA_STORM);
    // keylines are hairlines: past 1.2 px from a tier edge they no longer touch the reef a hull sits on
    const keyline = (d: number, px: number) => 1 - Math.min(1, Math.max(0, (Math.abs(d) - 0.35 * px) / (0.85 * px)));
    expect(keyline(1.2, 1)).toBe(0);
    for (const hullHex of ["#14191d", "#2b3238"]) {
      for (const [n, s, seaY] of [[1, 0, nightSea], [1, 1, nightSea], [0, 1, daySea], [0, 0, daySea]] as const) {
        const hull = y(hullHex) * woodblockValue(n, s);
        for (const tier of [glass!, sand!]) expect(contrast(composed(tier, n, s, seaY), hull)).toBeGreaterThanOrEqual(3.2);
        // the bows reach onto the jade lip: >= 3:1 there too
        expect(contrast(composed(lip, n, s, seaY), hull)).toBeGreaterThanOrEqual(3);
      }
    }
    // Law 4: the night shelf stays a moonlit plate, never a lamp
    expect(sand! * SHOALS_NIGHT_VALUE).toBeLessThanOrEqual(0.17);
    expect(WB_NIGHT_VALUE).toBeGreaterThan(SHOALS_NIGHT_VALUE);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float shelfK = inLip;");   // no storm cut of the coverage
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`shelfK * mix(${SHOALS_DAY_COVER.toFixed(2)}, ${SHOALS_NIGHT_COVER.toFixed(2)}, uNight)`);
  });
});
