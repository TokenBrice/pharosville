/**
 * WRECK FORMS: the pure, dependency-free half of Wreck Cove's composition, shared by the runtime (wreck-cove.ts) and
 * the offline world compiler (scripts/harbour/archipelago/world.ts), which lays out the island's authored cove so
 * that whatever form a dead coin takes on her slot, she never lies across a neighbour.
 *
 * WRECK FORM = CAUSE FAMILY (research/04 §3). Each family has one form, at every size: a death spiral lies
 * capsized, an exploit burned to her bilges, a counterparty failure broken in two, a coin drained of its liquidity
 * swallowed by the sand to her mast, a wind-down left to rot to her ribs, and a coin killed by decree laid up whole
 * (the great hulk). Where the slot is a small boat's (the long tail), the turned-over and the left-to-rot forms
 * take the small boats' own models (the dinghy keel-up, the skiff stove in and sanded up); in the shallows a
 * drained coin is the merchantman gone down there. The size stays the slot's (the peak-cap rank).
 *
 * THE HERO MULTI-BILLION RULE: a collapse that once held $1B or more (peak market cap >= HERO_CAP) lies as a great
 * hulk whatever its cause, monumental, sized by its peak cap on one fixed log scale across all heroes.
 */

/** The kit's lengths (m, manifest loa_m): a slot's footprint is its authored kit's length × scale. */
export const ITEM_LOA: Record<string, number> = {
  wreck_great_hulk: 26, wreck_merchant_sunk: 18, wreck_stern_section: 8.5, wreck_capsized: 13, wreck_burned: 15, wreck_rib_cage: 16,
  wreck_mast_stump: 14, wreck_skiff: 5, wreck_dinghy: 3.4,
};

/**
 * Each wreck kit's plan bounds at scale 1 (m, glTF local: +x along the keel to the bow, +z to port), every node
 * included (the heeled spars and rags lying on the sand, the epitaph post): [xMin, xMax, zMin, zMax]. Measured from
 * public/harbour/kit/*.glb (archipelago.test.ts proves them current).
 */
export const KIT_PLAN: Record<string, [number, number, number, number]> = {
  wreck_great_hulk: [-16.17, 20.25, -15.16, 9.24], wreck_merchant_sunk: [-5.44, 11.58, -7.76, 7.47],
  wreck_stern_section: [-11, 3.49, -4.49, 6], wreck_capsized: [-7.17, 9.05, -3.59, 6.1], wreck_burned: [-9.53, 10.23, -5.73, 6.9],
  wreck_rib_cage: [-8.94, 11.06, -2.47, 6.43], wreck_mast_stump: [-7.26, 7.26, -4.53, 4.51], wreck_skiff: [-3.02, 4.47, -3.13, 3.22],
  wreck_dinghy: [-1.84, 3.25, -1.57, 1.72],
  wreck_cove_driftwood: [-4.1, 3.42, -2.61, 2.49], wreck_cove_lobster_pots: [-1.62, 3.4, -1.72, 0.85],
  wreck_cove_warden_hut: [-3.38, 2.99, -1.95, 3.54], wreck_cove_lifeboat_station: [-2.8, 2.8, -8.3, 15.01],
  wreck_cove_tidepool: [-3.23, 2.99, -2.7, 2.47], wreck_cove_anchor: [-2.88, 2.39, -4.19, 0.95], wreck_cove_flotsam: [-2.33, 2.08, -1.56, 2.23],
  wreck_cove_bell: [-1.25, 1.52, -0.66, 0.96], wreck_cove_pennants: [-2.08, 3.49, -1.81, 1.71], wreck_cove_gull_perches: [-2.52, 2.71, -0.53, 1.95],
  wreck_cove_epitaph: [-0.54, 0.56, -0.26, 0.29],
};

export const FAMILY_KIT: Record<string, string> = {
  spiral: "wreck_capsized", exploit: "wreck_burned", counterparty: "wreck_stern_section",
  run: "wreck_mast_stump", "wind-down": "wreck_rib_cage", decree: "wreck_great_hulk",
};
/** Every cause family (model/obituary.ts), in the obituary's order. */
export const CAUSE_FAMILIES = ["spiral", "exploit", "counterparty", "run", "wind-down", "decree"] as const;
const SMALL_KIT: Record<string, string> = { spiral: "wreck_dinghy", "wind-down": "wreck_skiff" };
/** A slot whose authored wreck is shorter than this (m) is a small boat's. */
const SMALL_SLOT_M = 3.5;
/** The least scale a form may shrink to (its nameboard and its shape still read). */
const FORM_FLOOR: Record<string, number> = {
  wreck_great_hulk: 0.3, wreck_merchant_sunk: 0.4, wreck_stern_section: 0.36, wreck_capsized: 0.22, wreck_burned: 0.26,
  wreck_rib_cage: 0.2, wreck_mast_stump: 0.3, wreck_skiff: 0.3, wreck_dinghy: 0.3,
};
/** …and the most it may grow to (a stern section stood on end looms like a house past this). */
const FORM_CEIL: Record<string, number> = { wreck_stern_section: 1.3, wreck_mast_stump: 1.4 };

/**
 * The form a dead coin takes in a slot authored for `kit` at `scale`: [kit, scale], the slot's footprint (its
 * authored length) kept. An unknown family keeps the authored wreck.
 */
export function formFor(family: string | undefined, kit: string, scale: number, water: boolean): [string, number] {
  const want = family && FAMILY_KIT[family];
  if (!want || !ITEM_LOA[kit]) return [kit, scale];
  const len = ITEM_LOA[kit] * scale;
  const item = water && family === "run" ? "wreck_merchant_sunk" : (len < SMALL_SLOT_M && SMALL_KIT[family!]) || want;
  if (item === kit) return [kit, scale];
  return [item, Math.min(FORM_CEIL[item] ?? 2.2, Math.max(FORM_FLOOR[item] ?? 0.2, len / ITEM_LOA[item]))];
}

/** Peak market cap (USD) from which a collapse is a hero: a monumental great hulk, whatever its cause. */
export const HERO_CAP = 1e9;
export const isHero = (peakMcap: number | null | undefined) => (peakMcap ?? 0) >= HERO_CAP;
/** A hero in a slot authored for `kit` at `scale`: the great hulk, at the slot's scale (or its length, floored). */
export function heroForm(kit: string, scale: number): [string, number] {
  if (kit === "wreck_great_hulk" || !ITEM_LOA[kit]) return ["wreck_great_hulk", scale];
  return ["wreck_great_hulk", Math.max(FORM_FLOOR.wreck_great_hulk, ITEM_LOA[kit] * scale / ITEM_LOA.wreck_great_hulk)];
}
/** Heroes grow with log10 peak cap from $1B (×HERO_SPREAD[0]) to $30B+ (×HERO_SPREAD[1]) on one fixed scale. */
export const HERO_SPREAD: readonly [number, number] = [0.9, 1.2];
export function heroSpread(peakMcap: number | null | undefined): number {
  const t = Math.min(1, Math.max(0, (Math.log10(Math.max(HERO_CAP, peakMcap ?? HERO_CAP)) - 9) / (Math.log10(3e10) - 9)));
  return HERO_SPREAD[0] + (HERO_SPREAD[1] - HERO_SPREAD[0]) * t;
}
/** Within a tier, a wreck's slot scale is spread by its log peak cap over this range (smallest … biggest). */
export const TIER_SPREAD: readonly [number, number] = [0.8, 1.15];

/**
 * Every form a coin of the given family set may take in an authored slot, at its largest spread: [kit, scale]. A
 * layout that keeps these clear of each other keeps every wreck individually readable whatever the register holds.
 */
export function slotForms(kit: string, scale: number, water: boolean, families: readonly (string | undefined)[], hero: boolean): Array<[string, number]> {
  const out: Array<[string, number]> = families.map((f) => {
    const [item, s] = formFor(f, kit, scale, water);
    return [item, s * TIER_SPREAD[1]] as [string, number];
  });
  if (hero) {
    const [item, s] = heroForm(kit, scale);
    out.push([item, s * HERO_SPREAD[1]]);
  }
  return out;
}

/** The union of `forms`' plan bounds in the slot's own frame: [xMin, xMax, zMin, zMax] (m). */
export function formsPlan(forms: ReadonlyArray<[string, number]>): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [item, s] of forms) {
    const p = KIT_PLAN[item];
    if (!p) continue;
    b[0] = Math.min(b[0], p[0] * s); b[1] = Math.max(b[1], p[1] * s); b[2] = Math.min(b[2], p[2] * s); b[3] = Math.max(b[3], p[3] * s);
  }
  return b;
}

/**
 * World corners of a plan box [xMin, xMax, zMin, zMax] placed at (x, z) with heading h: the kit's +x runs along
 * (sin h, cos h) and its +z along (-cos h, sin h) (fleet-system stageWreck: rotation h − π/2 about +y).
 */
export function planCorners(x: number, z: number, h: number, [x0, x1, z0, z1]: readonly number[], pad = 0): Array<[number, number]> {
  const ax = Math.sin(h), az = Math.cos(h), bx = -Math.cos(h), bz = Math.sin(h);
  return ([[x0 - pad, z0 - pad], [x1 + pad, z0 - pad], [x1 + pad, z1 + pad], [x0 - pad, z1 + pad]] as Array<[number, number]>)
    .map(([u, v]) => [x + u * ax + v * bx, z + u * az + v * bz]);
}
