import type { Vec3 } from "../../../src/harbour/layout/types";
import { noise } from "./world";

/**
 * PharosVille 2.1 sculpted botany kit: carved, overlapping Hiroshige / Hasui tree silhouettes for the archipelago cells.
 *
 * Every tree is a gnarled 4-sided tapering cedar trunk with forked primary limbs reaching into compound multi-lobe
 * clouds (`sculptedCloud`): 1-3 overlapping, asymmetrically offset scalloped domes, each with a rounded crown, a
 * deeply shaded hanging belly, a ruffled rim, outward dome normals and authored per-vertex AO in [AO_MIN, 1]. Bough
 * clusters stand apart on their limbs, so sky, sea and architecture show through the holes between them.
 *
 * The kit only needs `as()` and `tri()` from its mesher (`mesh-gen.ts`'s `Mesher` satisfies `BotanyMesher` verbatim)
 * and is deterministic in its seeds. Coordinates are world metres (Y up, +X east, +Z south); bearings are world XZ
 * radians (0 = east, PI / 2 = south), like `HERO_BEARINGS`.
 */

// ------------------------------------------------------------------ contract

export interface BotanyMesher {
  as(kind: "terrain" | "arch" | "foliage" | "emissive"): unknown;
  tri(a: Vec3, b: Vec3, c: Vec3, color: string | string[], normals?: Vec3[], shades?: number[]): void;
}
export type BotanyTree = { x: number; y: number; z: number; h: number; kind: "niwaki" | "almond" | "cypress" | "autumn" | "olive" | "palm"; seed: number };
/** Projected canopy discs [x, z, r] (coverage bookkeeping, never shipped). */
export type BotanyCanopy = Array<[number, number, number]>;
/** A hero pine: trunk seat (x, y, z), height h, lean bearing `dir` (rad), spread `scale` x a common pine's, `framing` for Passage framing pines. */
export interface HeroNiwakiSpec { x: number; y: number; z: number; h: number; dir: number; scale: number; seed: number; framing?: boolean }

/** Authored per-vertex AO floor (deep bellies and inner limbs) and ceiling (sunlit crowns). */
export const AO_MIN = 0.55;
/** Triangle budget per standard tree and per hero niwaki (rich silhouettes inside the 900 KB cell GLB budget). */
export const TREE_TRIANGLES: [number, number] = [45, 95];
export const HERO_TRIANGLES: [number, number] = [120, 160];
/** Share of raw lattice candidates `selectFukinseiGrove` keeps, and the canopy share of raw island ground it targets. */
export const GROVE_KEEP: [number, number] = [0.6, 0.72];
export const CANOPY_TARGET: [number, number] = [0.38, 0.46];
/** Height range (m) per archetype for lattice planting. */
export const BOTANY_HEIGHT: Record<BotanyTree["kind"], [number, number]> = {
  niwaki: [6, 14], almond: [3.5, 5.5], cypress: [8, 14], autumn: [1.8, 3.4], olive: [3.5, 4.5], palm: [7, 11],
};

/**
 * Pigments (sRGB): [underside / shadow, mid, lit crown]. Every one stays outside the One Scarlet alarm band
 * (`isAlarmScarlet`); the tests prove it.
 */
export const BOTANY_PIGMENTS = {
  /** dark cedar crotch, cedar bark, sunlit bark */
  bark: ["#2e241d", "#4c3a2d", "#6b5441"],
  niwaki: ["#0c3035", "#1d5146", "#4d8859"],
  almond: ["#c49488", "#e3b5ab", "#f5dcd0"],
  cypress: ["#0f2d28", "#1f4b3c", "#33684c"],
  olive: ["#3a4838", "#5d6d54", "#8d9b7c"],
  autumn: ["#6e4724", "#93602d", "#c28844"],
  palm: ["#2c4c33", "#4b7a45", "#7da05a"],
  /** ringed date-palm trunk: leaf-scar ring, weathered fibre */
  palmTrunk: ["#5a4636", "#7f6850"],
} as const;
type Palette = readonly [string, string, string];

// ------------------------------------------------------------------ maths

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const ao = (s: number) => clamp(s, AO_MIN, 1);
const hash01 = (seed: number, i: number) => (noise(seed, i) + 1) / 2;
function unit(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Piecewise-linear point at fraction f along a spine. */
function along(spine: Vec3[], f: number): Vec3 {
  const s = clamp(f, 0, 1) * (spine.length - 1), i = Math.min(spine.length - 2, Math.floor(s)), k = s - i, a = spine[i], b = spine[i + 1];
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
}

// ------------------------------------------------------------------ primitives

/**
 * A gnarled cedar trunk: 4-sided rings along a spine, twisting a little ring to ring, with smooth radial normals shared
 * between segments. A last radius of 0 closes the trunk in an apex (hidden in the crown). Dark root flare, lit crown.
 */
export function trunk(m: BotanyMesher, spine: Vec3[], radii: number[], seed: number, colors: readonly string[] = BOTANY_PIGMENTS.bark) {
  m.as("foliage");
  const ring = (i: number) => Array.from({ length: 4 }, (_, k): Vec3 => {
    const a = (k + 0.5) * Math.PI / 2 + seed + 0.35 * i;
    return [Math.cos(a), 0, Math.sin(a)];
  });
  const dirs = spine.map((_, i) => ring(i));
  const pts = spine.map((p, i) => dirs[i].map((d): Vec3 => [p[0] + radii[i] * d[0], p[1], p[2] + radii[i] * d[2]]));
  const col = (i: number) => i === 0 ? colors[0] : i === spine.length - 1 ? colors[2] ?? colors[1] : colors[1];
  const shade = (i: number) => ao(0.62 + 0.38 * i / (spine.length - 1));
  for (let i = 1; i < spine.length; i++) for (let k = 0; k < 4; k++) {
    const j = (k + 1) % 4, lo = pts[i - 1], hi = pts[i], dl = dirs[i - 1], dh = dirs[i];
    const cl = col(i - 1), ch = col(i), sl = shade(i - 1), sh = shade(i);
    if (radii[i] <= 0) {
      m.tri(lo[k], spine[i], lo[j], [cl, ch, cl], [dl[k], unit([0, 1, 0]), dl[j]], [sl, sh, sl]);
      continue;
    }
    m.tri(lo[k], hi[k], hi[j], [cl, ch, ch], [dl[k], dh[k], dh[j]], [sl, sh, sh]);
    m.tri(lo[k], hi[j], lo[j], [cl, ch, cl], [dl[k], dh[j], dl[j]], [sl, sh, sl]);
  }
}

/** A forked primary limb: a 3-sided tapering cedar cone from a dark crotch at `a` out to its cloud at `b`. */
export function limb(m: BotanyMesher, a: Vec3, b: Vec3, w: number, seed: number, colors: readonly string[] = BOTANY_PIGMENTS.bark) {
  m.as("foliage");
  const d = unit(sub(b, a)), up: Vec3 = Math.abs(d[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0], u = unit(cross(d, up)), v = cross(u, d);
  const dirs = Array.from({ length: 3 }, (_, k): Vec3 => {
    const t = seed + k * 2 * Math.PI / 3, c = Math.cos(t), s = Math.sin(t);
    return unit([u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s]);
  });
  const base = dirs.map((n): Vec3 => [a[0] + w * n[0], a[1] + w * n[1], a[2] + w * n[2]]);
  for (let k = 0; k < 3; k++) {
    const j = (k + 1) % 3;
    m.tri(base[k], b, base[j], [colors[0], colors[1], colors[0]], [dirs[k], d, dirs[j]], [ao(0.6), ao(0.9), ao(0.6)]);
  }
}

export interface CloudOptions {
  /** rim vertex count of each sub-lobe (first = the main lobe); 1-4 lobes of 4-7 rim vertices */
  lobes: number[];
  /** canopy depth: scales the cluster's AO (inner and lower clusters sit in shade) */
  depth?: number;
  /** top colour of the domes: the lit crown (true) or the mid tone (false) */
  lit?: boolean;
}

/**
 * A compound sculpted cloud cluster: overlapping, asymmetrically offset scalloped domes about `c` (plan radii rx, rz,
 * total thickness `height`), oriented by `heading`. Each lobe is a ruffled rim ring with a domed crown fan above and a
 * hanging belly fan below (they share the rim, so they weld); normals radiate from a centre under the dome, AO grades
 * from the sunlit crown through the rim into the shadowed belly. Returns the cluster's triangle count and Y extent.
 */
export function sculptedCloud(m: BotanyMesher, c: Vec3, rx: number, rz: number, height: number, heading: number, palette: Palette,
  seed: number, opts: CloudOptions) {
  m.as("foliage");
  const { lobes, depth = 1, lit = true } = opts, ch = Math.cos(heading), sh = Math.sin(heading);
  let tris = 0, yMin = Infinity, yMax = -Infinity;
  for (const [k, n] of lobes.entries()) {
    // lobe 0 sits on the cluster centre; the others hang off it at uneven angles, raised or dropped, smaller
    const a = k === 0 ? 0 : 0.6 + k * 2.3 + 0.7 * noise(seed, 70 + k), off = k === 0 ? 0.08 : 0.46 + 0.14 * hash01(seed, 80 + k);
    const lu = off * rx * Math.cos(a), lt = off * rz * Math.sin(a);
    const s = k === 0 ? 1 : 0.62 + 0.14 * hash01(seed, 90 + k);
    const lc: Vec3 = [c[0] + lu * ch - lt * sh, c[1] + (k === 0 ? 0 : height * 0.2 * noise(seed, 100 + k)), c[2] + lu * sh + lt * ch];
    const lrx = rx * s * (k === 0 ? 0.94 : 1.1), lrz = rz * s * (k === 0 ? 0.94 : 1.1), lh = height * (k === 0 ? 1 : 0.78) * (0.9 + 0.1 * s);
    const o: Vec3 = [lc[0], lc[1] - Math.max(lrx, lrz) * 0.7, lc[2]];
    const rim = Array.from({ length: n }, (_, i): Vec3 => {
      const t = heading + a + (i + 0.25 * noise(seed + k, i)) * 2 * Math.PI / n, q = 1 + 0.17 * noise(seed + k, 10 + i);
      const u = lrx * q * Math.cos(t), v = lrz * q * Math.sin(t);
      return [lc[0] + u * ch - v * sh, lc[1] + lh * 0.1 * noise(seed + k, 20 + i), lc[2] + u * sh + v * ch];
    });
    const top: Vec3 = [lc[0] + 0.12 * lrx * noise(seed + k, 30), lc[1] + lh * 0.62, lc[2] + 0.12 * lrz * noise(seed + k, 31)];
    const low: Vec3 = [lc[0], lc[1] - lh * 0.38, lc[2]];
    const rn = rim.map(p => unit(sub(p, o))), tn = unit(sub(top, o)), bn = unit([0, -1, 0]);
    const lobeDepth = depth * (k === 0 ? 1 : 0.95);
    const sTop = ao(lobeDepth), sRim = ao(0.86 * lobeDepth), sLow = ao(0.58 * lobeDepth);
    const crown = lit && k < 2 ? palette[2] : palette[1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      m.tri(top, rim[j], rim[i], [crown, palette[1], palette[1]], [tn, rn[j], rn[i]], [sTop, sRim, sRim]);
      m.tri(low, rim[i], rim[j], [palette[0], palette[1], palette[1]], [bn, rn[i], rn[j]], [sLow, sRim, sRim]);
      tris += 2;
    }
    yMin = Math.min(yMin, low[1], ...rim.map(p => p[1]));
    yMax = Math.max(yMax, top[1], ...rim.map(p => p[1]));
  }
  return { tris, yMin, yMax };
}

// ------------------------------------------------------------------ the archetypes

/**
 * Umbrella stone pine (niwaki): a forked, S-bent wind-trained trunk under a three-lobe crown cluster, with two (three on
 * tall pines, the lowest a tucked skirt) two-lobe bough clusters on their own limbs at uneven bearings and heights, so
 * sky holes open between the crown and every bough. 76-95 triangles.
 */
export function buildNiwaki(m: BotanyMesher, t: BotanyTree, canopy: BotanyCanopy) {
  const { x, y, z, h, seed } = t, lean = noise(seed, 1) * Math.PI, bend = 0.35 + 0.07 * h * (0.7 + 0.3 * hash01(seed, 2));
  const lx = Math.cos(lean), lz = Math.sin(lean);
  // S-bend: the trunk first kicks back against the wind, then leans out under its crown
  const spine: Vec3[] = [
    [x, y - 0.4, z],
    [x - lx * bend * 0.35, y + h * 0.45, z - lz * bend * 0.35],
    [x + lx * bend, y + h * 0.86, z + lz * bend],
  ];
  const r0 = 0.24 + 0.035 * h;
  trunk(m, spine, [r0, r0 * 0.62, 0], seed);
  const P = BOTANY_PIGMENTS.niwaki, top = spine[2], crownR = Math.min(6.4, 3.8 + 0.21 * h);
  sculptedCloud(m, [top[0], y + h * 0.92, top[2]], crownR, crownR * (0.8 + 0.1 * noise(seed, 40)), 1.3 + 0.06 * h, lean, P, seed,
    { lobes: [5, 4, 4] });
  canopy.push([top[0], top[2], crownR * 1.1]);
  const boughs = h >= 9 ? 3 : 2;
  const bearing = [1.9, -1.7, 3.1], level = [0.62, 0.48, 0.36];
  for (let k = 0; k < boughs; k++) {
    const a = lean + bearing[k] + 0.3 * noise(seed, 10 + k), r = crownR * (0.72 + 0.1 * hash01(seed, 30 + k));
    const reach = crownR * (1.05 + 0.15 * noise(seed, 20 + k)) * (k === 2 ? 0.72 : 1), from = along(spine, level[k] / 0.86 - 0.08);
    const center: Vec3 = [from[0] + Math.cos(a) * reach, y + h * level[k], from[2] + Math.sin(a) * reach];
    limb(m, from, [center[0], center[1] - 0.3, center[2]], 0.12 + 0.012 * h, seed + k);
    sculptedCloud(m, center, r, r * (0.74 + 0.12 * hash01(seed, 50 + k)), 1.1 + 0.05 * h, a, P, seed + 7 * (k + 1),
      { lobes: [4, 4], depth: 0.94 - 0.08 * k, lit: k === 0 });
    canopy.push([center[0], center[2], r * 1.05]);
  }
}

/**
 * A hero niwaki: a grand wind-trained cliff pine. Its S-curved trunk kinks back, then reaches out over the rock edge
 * toward `dir`, and its needle clouds stack in wide windswept shelves alternating left and right down the trunk (the
 * lowest reaching furthest out), with crisp sky holes between them. Framing pines reach further out. 130-149 triangles.
 */
export function buildHeroNiwaki(m: BotanyMesher, hero: HeroNiwakiSpec, canopy: BotanyCanopy) {
  const { x, y, z, h, dir, scale, seed, framing = false } = hero;
  const d = [Math.cos(dir), Math.sin(dir)], side = [-d[1], d[0]], out = h * (framing ? 0.78 : 0.62);
  const spine: Vec3[] = [0, 0.25, 0.5, 0.75, 1].map(k => {
    const reach = out * (1.15 * k * k - 0.22 * Math.sin(Math.PI * k)), wob = 0.9 * Math.sin(2.6 * k * Math.PI + seed) * k;
    return [x + d[0] * reach + side[0] * wob, y - 0.4 + h * k * (1 - 0.18 * k), z + d[1] * reach + side[1] * wob];
  });
  const r0 = (0.3 + 0.045 * h) * (0.85 + 0.3 * (scale - 1));
  trunk(m, spine, [r0, r0 * 0.8, r0 * 0.62, r0 * 0.46, 0], seed);
  const P = BOTANY_PIGMENTS.niwaki, spread = Math.min(4.6, 2.6 + 0.15 * h) * scale, top = spine[4];
  sculptedCloud(m, [top[0], top[1] + 0.4, top[2]], spread * 0.85, spread * 0.66, 1.4 + 0.05 * h, dir, P, seed, { lobes: [5, 4, 4] });
  canopy.push([top[0], top[2], spread * 0.95]);
  const shelves = h >= 9.5 ? 5 : 4;
  for (let k = 0; k < shelves; k++) {
    const level = 0.3 + 0.5 * k / (shelves - 1), sp = along(spine, level), sign = k % 2 ? 1 : -1;
    const r = spread * (0.5 + 0.22 * (1 - level)) * (1 + 0.08 * noise(seed, 30 + k));
    const seaward = spread * (0.62 - 0.36 * level), lateral = spread * (0.6 + 0.1 * noise(seed, 40 + k)) * sign;
    const center: Vec3 = [sp[0] + d[0] * seaward + side[0] * lateral, sp[1] + 0.6, sp[2] + d[1] * seaward + side[1] * lateral];
    limb(m, [sp[0], sp[1] - 0.2, sp[2]], [center[0], center[1] - 0.35, center[2]], 0.16 + 0.014 * h, seed + k);
    sculptedCloud(m, center, r, r * 0.64, 1.0 + 0.04 * h, dir + 0.6 * sign, P, seed + 11 * (k + 1),
      { lobes: [4, 4], depth: 0.8 + 0.18 * level, lit: level > 0.55 });
    canopy.push([center[0], center[2], r * 0.95]);
  }
}

/**
 * Almond in blossom: a crooked dark cedar fork whose 4-6 limbs carry small airy puffs of pale blush-ivory blossom at
 * their tips, dark wood visible between them. 64-90 triangles.
 */
export function buildAlmond(m: BotanyMesher, t: BotanyTree, canopy: BotanyCanopy) {
  const { x, y, z, h, seed } = t, lean = noise(seed, 4) * Math.PI, lx = Math.cos(lean), lz = Math.sin(lean);
  const spine: Vec3[] = [[x, y - 0.3, z], [x + 0.35 * lx, y + h * 0.42, z + 0.35 * lz], [x - 0.15 * lx, y + h * 0.62, z - 0.15 * lz]];
  trunk(m, spine, [0.2 + 0.02 * h, 0.13, 0], seed);
  const P = BOTANY_PIGMENTS.almond, puffs = 4 + (h > 4.5 ? 1 : 0) + (noise(seed, 5) > 0.3 ? 1 : 0);
  for (let k = 0; k < puffs; k++) {
    const a = lean + k * 2 * Math.PI / puffs + 0.5 * noise(seed, 10 + k), reach = (1.3 + 0.25 * h) * (0.8 + 0.3 * hash01(seed, 20 + k));
    const from = along(spine, 0.55 + 0.4 * hash01(seed, 25 + k)), r = 0.85 + 0.1 * h * (0.8 + 0.3 * hash01(seed, 30 + k));
    const tip: Vec3 = [x + Math.cos(a) * reach, y + h * (0.72 + 0.26 * hash01(seed, 35 + k)), z + Math.sin(a) * reach];
    limb(m, from, [tip[0], tip[1] - 0.25, tip[2]], 0.08, seed + k);
    sculptedCloud(m, tip, r, r * (0.78 + 0.15 * hash01(seed, 40 + k)), 0.95 + 0.06 * h, a, P, seed + 5 * (k + 1),
      { lobes: [5], depth: 0.92 + 0.08 * hash01(seed, 45 + k) });
    canopy.push([tip[0], tip[2], r]);
  }
}

/**
 * Mediterranean cypress: a slender tapered fluted flame of three stacked tiers twisting helically, its two recessed
 * shadow flutes spiralling round it, on a short dark stem. 57 triangles.
 */
export function buildCypress(m: BotanyMesher, t: BotanyTree, canopy: BotanyCanopy) {
  const { x, y, z, h, seed } = t, n = 7, P = BOTANY_PIGMENTS.cypress, rw = 0.85 + 0.06 * h + 0.12 * noise(seed, 1);
  const lean: Vec3 = [0.18 * noise(seed, 2), 0, 0.18 * noise(seed, 3)];
  const levels = [[0.08, 0.7], [0.34, 1], [0.6, 0.8], [0.82, 0.46]] as const;
  trunk(m, [[x, y - 0.3, z], [x, y + h * 0.08 + 0.1, z]], [rw * 0.22, rw * 0.18], seed);
  m.as("foliage");
  const flute = (i: number, r: number) => (i - r + 2 * n) % n === 0 || (i - r + 2 * n) % n === 3;
  const rings = levels.map(([f, s], r) => Array.from({ length: n }, (_, i) => {
    const a = seed + i * 2 * Math.PI / n + 0.42 * r, q = rw * s * (flute(i, r) ? 0.72 : 1) * (1 + 0.06 * noise(seed, 10 * r + i));
    const p: Vec3 = [x + q * Math.cos(a) + lean[0] * f * h, y + h * f, z + q * Math.sin(a) + lean[2] * f * h];
    const nrm = unit([Math.cos(a), 0.3 + 0.25 * r, Math.sin(a)]);
    const color = flute(i, r) ? P[0] : r >= 2 ? P[2] : P[1], shade = ao(flute(i, r) ? 0.62 : 0.74 + 0.08 * r);
    return { p, nrm, color, shade };
  }));
  const apex: Vec3 = [x + lean[0] * h, y + h, z + lean[2] * h], up = unit([0, 1, 0]);
  for (let r = 1; r < rings.length; r++) for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, A = rings[r - 1][i], B = rings[r - 1][j], C = rings[r][j], D = rings[r][i];
    m.tri(A.p, D.p, C.p, [A.color, D.color, C.color], [A.nrm, D.nrm, C.nrm], [A.shade, D.shade, C.shade]);
    m.tri(A.p, C.p, B.p, [A.color, C.color, B.color], [A.nrm, C.nrm, B.nrm], [A.shade, C.shade, B.shade]);
  }
  const last = rings[rings.length - 1];
  for (let i = 0; i < n; i++) {
    const A = last[i], B = last[(i + 1) % n];
    m.tri(A.p, apex, B.p, [A.color, P[2], B.color], [A.nrm, up, B.nrm], [A.shade, 1, B.shade]);
  }
  canopy.push([x, z, rw * 0.9]);
}

/** Alexandrian olive: a gnarled split twin trunk carrying four ruffled silvery-sage two-lobe crown puffs. 94 triangles. */
export function buildOlive(m: BotanyMesher, t: BotanyTree, canopy: BotanyCanopy) {
  const { x, y, z, h, seed } = t, lean = noise(seed, 7) * Math.PI, P = BOTANY_PIGMENTS.olive;
  const r = 1.5 + 0.22 * h, sx = -Math.sin(lean), sz = Math.cos(lean);
  for (const [k, sign] of [1, -1].entries()) {
    const tall = k === 0 ? 0.82 : 0.68, spread = 0.9 + 0.2 * hash01(seed, 3 + k);
    const spine: Vec3[] = [
      [x + sign * 0.12 * sx, y - 0.2, z + sign * 0.12 * sz],
      [x + sign * 0.45 * spread * sx, y + h * 0.4 * tall, z + sign * 0.45 * spread * sz],
      [x + sign * spread * 1.3 * sx, y + h * tall, z + sign * spread * 1.3 * sz],
    ];
    trunk(m, spine, [0.24 + 0.015 * h, 0.15, 0], seed + k);
    // a puff on the trunk's tip, and one on a limb reaching out from its waist
    const tip: Vec3 = [spine[2][0], spine[2][1] + 0.3, spine[2][2]];
    sculptedCloud(m, tip, r, r * 0.84, 1.1 + 0.08 * h, lean + k, P, seed + 3 * k, { lobes: [4, 4], depth: 1 - 0.05 * k });
    canopy.push([tip[0], tip[2], r]);
    const a = lean + sign * 1.1 + 0.3 * noise(seed, 20 + k), reach = r * 1.25;
    const out: Vec3 = [spine[1][0] + Math.cos(a) * reach, y + h * (0.66 + 0.1 * k), spine[1][2] + Math.sin(a) * reach];
    limb(m, spine[1], [out[0], out[1] - 0.25, out[2]], 0.1, seed + k);
    sculptedCloud(m, out, r * 0.82, r * 0.7, 1.0 + 0.07 * h, a, P, seed + 9 + k, { lobes: [4, 4], depth: 0.9, lit: k === 0 });
    canopy.push([out[0], out[2], r * 0.85]);
  }
}

/** Warm ochre pomegranate and vine thicket: a low stem under three low sculpted two-lobe burnt-ochre clusters. 66 triangles. */
export function buildAutumn(m: BotanyMesher, t: BotanyTree, canopy: BotanyCanopy) {
  const { x, y, z, h, seed } = t, lean = noise(seed, 6) * Math.PI, P = BOTANY_PIGMENTS.autumn;
  trunk(m, [[x, y - 0.2, z], [x + 0.2 * Math.cos(lean), y + h * 0.35, z + 0.2 * Math.sin(lean)],
    [x + 0.35 * Math.cos(lean), y + h * 0.62, z + 0.35 * Math.sin(lean)]], [0.16, 0.1, 0], seed);
  for (let k = 0; k < 3; k++) {
    const a = lean + k * 2.3 + 0.4 * noise(seed, 20 + k), r = (1.4 + 0.35 * h) * (k ? 0.72 + 0.1 * hash01(seed, 30 + k) : 1);
    const off = k ? r * 0.95 : 0.25, center: Vec3 = [x + Math.cos(a) * off, y + h * (k ? 0.5 : 0.72), z + Math.sin(a) * off];
    sculptedCloud(m, center, r, r * 0.8, 0.9 + 0.2 * h, a, P, seed + 4 * k, { lobes: [5, 4], depth: k ? 0.88 : 1, lit: k < 2 });
    canopy.push([center[0], center[2], r]);
  }
}

/** Alexandrian date palm: a curved ringed trunk crowned by 7-8 arching, tapered fronds drooping outward. 68-72 triangles. */
export function buildPalm(m: BotanyMesher, t: BotanyTree, canopy: BotanyCanopy) {
  const { x, y, z, h, seed } = t, lean = noise(seed, 8) * Math.PI, curve = 0.12 * h * (0.6 + 0.4 * hash01(seed, 9));
  const lx = Math.cos(lean), lz = Math.sin(lean), T = BOTANY_PIGMENTS.palmTrunk, P = BOTANY_PIGMENTS.palm;
  const spine: Vec3[] = [0, 0.25, 0.5, 0.75, 1].map(k => [x + lx * curve * k * k, y - 0.3 + h * k, z + lz * curve * k * k]);
  const r0 = 0.26 + 0.012 * h;
  // ringed: leaf-scar rings alternate with weathered fibre, ring by ring
  m.as("foliage");
  const ringDirs = spine.map((_, i) => Array.from({ length: 4 }, (_, k): Vec3 => {
    const a = (k + 0.5) * Math.PI / 2 + seed + 0.2 * i;
    return [Math.cos(a), 0, Math.sin(a)];
  }));
  const radii = [r0 * 1.3, r0, r0 * 0.92, r0 * 0.86, r0 * 0.8];
  const ring = spine.map((p, i) => ringDirs[i].map((d): Vec3 => [p[0] + radii[i] * d[0], p[1], p[2] + radii[i] * d[2]]));
  for (let i = 1; i < spine.length; i++) for (let k = 0; k < 4; k++) {
    const j = (k + 1) % 4, cl = T[(i - 1) % 2], ch = T[i % 2], sl = ao(0.66 + 0.08 * i), sh = ao(0.66 + 0.08 * (i + 1));
    const dl = ringDirs[i - 1], dh = ringDirs[i], lo = ring[i - 1], hi = ring[i];
    m.tri(lo[k], hi[k], hi[j], [cl, ch, ch], [dl[k], dh[k], dh[j]], [sl, sh, sh]);
    m.tri(lo[k], hi[j], lo[j], [cl, ch, cl], [dl[k], dh[j], dl[j]], [sl, sh, sl]);
  }
  const top = spine[4];
  sculptedCloud(m, [top[0], top[1] + 0.1, top[2]], 0.75, 0.7, 0.9, lean, P, seed, { lobes: [4], depth: 0.85, lit: false });
  const fronds = 7 + (noise(seed, 11) > 0 ? 1 : 0), L = 2.6 + 0.25 * h;
  m.as("foliage");
  for (let k = 0; k < fronds; k++) {
    const a = seed + k * 2 * Math.PI / fronds + 0.25 * noise(seed, 12 + k), dx = Math.cos(a), dz = Math.sin(a);
    const lift = 0.35 + 0.25 * hash01(seed, 13 + k), droop = 1.1 + 0.6 * hash01(seed, 14 + k), w = 0.42 + 0.04 * h;
    const at = (f: number, rise: number, half: number, s: number): Vec3 =>
      [top[0] + dx * L * f + s * -dz * half, top[1] + 0.2 + rise, top[2] + dz * L * f + s * dx * half];
    const base = at(0, 0, 0, 0), aL = at(0.35, lift, w, -1), aR = at(0.35, lift, w, 1);
    const bL = at(0.7, lift * 0.4 - 0.25 * droop, w * 0.6, -1), bR = at(0.7, lift * 0.4 - 0.25 * droop, w * 0.6, 1);
    const tip = at(1, -droop, 0, 0);
    const n0 = unit([dx * 0.25, 1, dz * 0.25]), n1 = unit([dx * 0.45, 1, dz * 0.45]), n2 = unit([dx * 0.9, 0.7, dz * 0.9]);
    m.tri(base, aR, aL, [P[0], P[1], P[1]], [n0, n1, n1], [ao(0.7), ao(0.88), ao(0.88)]);
    m.tri(aL, aR, bR, [P[1], P[1], P[2]], [n1, n1, n2], [ao(0.88), ao(0.88), 1]);
    m.tri(aL, bR, bL, [P[1], P[2], P[2]], [n1, n2, n2], [ao(0.88), 1, 1]);
    m.tri(bL, bR, tip, [P[2], P[2], P[1]], [n2, n2, n2], [1, 1, ao(0.9)]);
  }
  canopy.push([top[0], top[2], L * 0.8]);
}

/** Build any archetype (`niwaki` is the umbrella stone pine). */
export function buildTree(m: BotanyMesher, t: BotanyTree, canopy: BotanyCanopy) {
  switch (t.kind) {
    case "niwaki": return buildNiwaki(m, t, canopy);
    case "almond": return buildAlmond(m, t, canopy);
    case "cypress": return buildCypress(m, t, canopy);
    case "olive": return buildOlive(m, t, canopy);
    case "autumn": return buildAutumn(m, t, canopy);
    case "palm": return buildPalm(m, t, canopy);
  }
}

// ------------------------------------------------------------------ Passage framing pines

/**
 * Miegakure foreground framing: dramatic leaning hero niwaki on real solid land that frame the Passage preset in true
 * 3D (parallax, rain in front, night lighting), replacing the DOM corner proscenium. `y` is the nominal seat (the Stroll
 * Garden lawn tier and the Acropolis lower terrace); `mesh-gen.ts` reseats each on `Ground.bare` before building.
 *  - Stroll Garden south lawn bluff, leaning out over the suhama beach toward the camera: the Passage's bottom-left.
 *  - Acropolis south-west rocky spur, on the lower terrace west of the Shipyard, leaning south away from the
 *    Heptastadion's landing and the Red Passage channel: the Passage's right of centre.
 * `botany.test.ts` proves none of them touches the Pharos lantern sightlines, the Shoals sightline cone, the Red
 * Passage channel or the Heptastadion deck, piers and arch clearance.
 */
export const PASSAGE_FRAMING_HERO_PINES: HeroNiwakiSpec[] = [
  { x: -124, y: 2.5, z: 117, h: 11.2, dir: 0.62, scale: 1.75, seed: 9301, framing: true },
  { x: -136, y: 2.5, z: 124, h: 9.6, dir: 0.45, scale: 1.5, seed: 9317, framing: true },
  { x: 79, y: 10, z: 61, h: 10.4, dir: 1.2, scale: 1.6, seed: 9343, framing: true },
];

// ------------------------------------------------------------------ fukinsei grove clustering

export interface GroveCandidate {
  x: number;
  z: number;
  /** affinity 0..1 for rims, bluffs and stairs: groves hug them */
  rim?: number;
}
export interface FukinseiOptions {
  /** share of candidates kept (clamped to GROVE_KEEP) */
  keep?: number;
  seed?: number;
  /** mean grove radius (m) */
  groveRadius?: number;
}

/**
 * Asymmetric fukinsei grove clustering: keeps ~60-72% of raw planting-lattice candidates, massed into an odd number of
 * unequal overlapping groves that hug rims, bluffs and stairs, and opens the rest as sunlit ma clearings (instead of a
 * uniform polka-dot lattice). Deterministic; returns the kept candidates in their input order.
 */
export function selectFukinseiGrove<T extends GroveCandidate>(candidates: readonly T[], opts: FukinseiOptions = {}): T[] {
  const n = candidates.length;
  if (n === 0) return [];
  const keep = clamp(opts.keep ?? 0.66, GROVE_KEEP[0], GROVE_KEEP[1]), seed = opts.seed ?? 7, R = opts.groveRadius ?? 26;
  let groves = Math.max(1, Math.round(n / 12));
  if (groves % 2 === 0) groves++;
  groves = Math.min(groves, n);
  const order = candidates.map((_, i) => i).sort((a, b) => noise(seed, a) - noise(seed, b));
  const centres: Array<{ x: number; z: number; r: number; w: number }> = [];
  const add = (i: number) => centres.push({
    x: candidates[i].x, z: candidates[i].z, r: R * (0.55 + 0.9 * hash01(seed + 1, i)), w: 0.5 + 0.5 * hash01(seed + 2, i),
  });
  for (const i of order) {
    if (centres.length >= groves) break;
    if (centres.every(c => Math.hypot(c.x - candidates[i].x, c.z - candidates[i].z) >= R * 1.2)) add(i);
  }
  for (const i of order) {
    if (centres.length >= groves) break;
    if (!centres.some(c => c.x === candidates[i].x && c.z === candidates[i].z)) add(i);
  }
  const score = candidates.map((p, i) => {
    let blob = 0;
    for (const c of centres) blob = Math.max(blob, c.w * Math.exp(-((Math.hypot(p.x - c.x, p.z - c.z) / c.r) ** 2)));
    return 0.62 * blob + 0.28 * clamp(p.rim ?? 0, 0, 1) + 0.1 * hash01(seed + 3, i);
  });
  const kept = new Set([...score.keys()].sort((a, b) => score[b] - score[a] || a - b).slice(0, Math.round(keep * n)));
  return candidates.filter((_, i) => kept.has(i));
}
