import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { WOODBLOCK_TOKENS } from "../../world/woodblock-palette";
import {
  OCEAN_SURFACE, OCEAN_SURFACE_WOODBLOCK, SHOALS_CURL_RANK, SHOALS_CURLS, SHOALS_LIP_LINEAR, SHOALS_NIGHT_VALUE, SHOALS_SCALLOP, SHOALS_TIERS,
} from "./surface";

/** CPU twin of the shader's `wbReefEdge` (share of the Shoals radius at bearing a, before the world grain). */
const edge = (tier: keyof typeof SHOALS_TIERS, a: number) => {
  const [amp, h1, h2] = SHOALS_SCALLOP[tier];
  return SHOALS_TIERS[tier] + amp * (0.62 * Math.sin(h1 * a + 0.7 * h2) + 0.38 * Math.sin(h2 * a + 1.9)) - amp * 0.9 * Math.abs(Math.sin(0.5 * h2 * a + 0.4));
};
/** The slow world grain's reach (coarse noise in [0, 1]) per tier. */
const GRAIN = 0.07 * 0.5 + 0.035 * 0.5;
const grainOf = { core: 1.6, reef: 1, lip: 0.7 } as const;
const range = (tier: keyof typeof SHOALS_TIERS) => {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 20000; i++) {
    const e = edge(tier, (i / 20000) * 2 * Math.PI - Math.PI);
    lo = Math.min(lo, e);
    hi = Math.max(hi, e);
  }
  return [lo - GRAIN * grainOf[tier], hi + GRAIN * grainOf[tier]];
};
const luminance = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

// The shipped Shoals: radius 44 m, outer slot ring at 43.7 m, medium hulls 13 m long.
const SHOALS_R = 44, OUTER = 43.7 / SHOALS_R, INNER = 23.5 / SHOALS_R, BOW = (43.7 + 6.5) / SHOALS_R;

describe("woodblock Shoals reef", () => {
  it("leaves the v2 sea untouched and paints the reef only in woodblock mode", () => {
    for (const token of ["wbReefEdge", "dLip", "keyline", "uWbShoals"]) expect(OCEAN_SURFACE).not.toContain(token);
    expect(OCEAN_SURFACE_WOODBLOCK.match(/wbReefEdge\(/g)).toHaveLength(4);
    for (const tier of ["core", "reef", "lip"] as const) expect(OCEAN_SURFACE_WOODBLOCK).toContain(`wbReefEdge(${SHOALS_TIERS[tier].toFixed(3)}, vec3(`);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(SHOALS_LIP_LINEAR.map((v) => v.toFixed(4)).join(", "));
    expect(OCEAN_SURFACE_WOODBLOCK).toContain((SHOALS_CURLS / (2 * Math.PI)).toFixed(4));
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(SHOALS_CURL_RANK.toFixed(3));
    // the scallops are periodic round the rim: integer harmonics, half-integer |sin| cusps
    for (const [, h1, h2] of Object.values(SHOALS_SCALLOP)) {
      expect(Number.isInteger(h1) && Number.isInteger(h2)).toBe(true);
      expect(Math.abs(edge("lip", Math.PI) - edge("lip", -Math.PI))).toBeLessThan(1e-9);
    }
    expect(Number.isInteger(SHOALS_CURLS)).toBe(true);
  });

  it("is a scalloped sandbar, not a geometric ellipse, stepping core < reef < lip", () => {
    for (const tier of ["core", "reef", "lip"] as const) {
      const [lo, hi] = range(tier);
      expect(hi - lo).toBeGreaterThan(0.08);
    }
    expect(SHOALS_TIERS.core).toBeLessThan(SHOALS_TIERS.reef);
    expect(SHOALS_TIERS.reef).toBeLessThan(SHOALS_TIERS.lip);
  });

  it("holds every anchored hull on the pale reef: centres inside the turquoise tier, bows inside the jade lip", () => {
    expect(range("reef")[0]).toBeGreaterThan(OUTER);
    expect(range("lip")[0]).toBeGreaterThan(BOW);
    expect(range("core")[1]).toBeLessThan(range("reef")[0]);
    expect(INNER).toBeLessThan(range("reef")[0]);
  });

  it("keeps dark reefed hulls at >= 3:1 against every tier by day, and against the core and reef by moonlight", () => {
    const tiers = [new THREE.Color(WOODBLOCK_TOKENS.shoalsReefIvory), new THREE.Color(WOODBLOCK_TOKENS.shoalsReefTurquoise), new THREE.Color(...SHOALS_LIP_LINEAR)];
    expect(new THREE.Color("#3da8a6").r).toBeCloseTo(SHOALS_LIP_LINEAR[0], 3);
    expect(new THREE.Color(WOODBLOCK_TOKENS.shoalsReefTurquoise).getHexString()).toBe("8ce8d8");
    expect(new THREE.Color(WOODBLOCK_TOKENS.shoalsReefIvory).getHexString()).toBe("d9f7ee");
    for (const hull of ["#14191d", "#2b3238"].map((h) => luminance(new THREE.Color(h)))) {
      for (const t of tiers) expect(contrast(luminance(t) * 0.9, hull)).toBeGreaterThanOrEqual(3);
      for (const t of tiers.slice(0, 2)) expect(contrast(luminance(t) * 0.9 * SHOALS_NIGHT_VALUE, hull * SHOALS_NIGHT_VALUE)).toBeGreaterThanOrEqual(3);
    }
    // L* ~80+ by day for the reef the hulls sit on
    const lStar = (y: number) => (y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y);
    expect(lStar(luminance(tiers[1]))).toBeGreaterThan(80);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`mix(1.0, ${SHOALS_NIGHT_VALUE.toFixed(2)}, uNight)`);
  });
});
