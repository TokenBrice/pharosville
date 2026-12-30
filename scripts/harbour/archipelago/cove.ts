import type { HullClass, Vec2, Vec3 } from "../../../src/harbour/layout/types";
import { buildOcclusionBVH, raycastOcclusionBVH, type OcclusionBVH } from "../../../src/harbour/engine/bvh";
import {
  CAUSE_FAMILIES, formsPlan, HERO_SPREAD, ITEM_LOA, KIT_PLAN, planCorners, slotForms, TIER_SPREAD,
} from "../../../src/harbour/fleet/wreck-forms";
import { causeFamily } from "../../../src/harbour/model/cemetery-classify";
import { mergeCemeteryEntries, type RuntimeSlimRow } from "../../../src/harbour/model/static-data";
import deadStablecoinAsset from "../../../shared/data/dead-stablecoins.json";
import runtimeSlimAsset from "../../../shared/data/stablecoins/runtime-slim.json";
import type { DeadStablecoin } from "../../../shared/types/market";
import kitManifest from "../../../public/harbour/kit/manifest.json";

/**
 * WRECK COVE (Wave 2): a dark-basalt horseshoe headland in archipelago-west, its bay opening east toward the Shoals.
 * A curving pale strand round the back of the bay rises over the wrack line to a dry ridge (the memorial arc, the
 * warden's hut, the lifeboat station), then to the basalt crest; the horns rise to two bluff jaws flanked by sea
 * stacks. Under the bay a submerged sand shelf (-1.5 m) holds the half-sunk hulks and a ring of drowned ribs.
 *
 * Polar frame about COVE.center: psi = 0 due west (the back of the bay), psi > 0 the north arm, psi = +-pi the
 * mouth; `d` is metres inland from the waterline (negative: out over the shelf). Everything here is pure: the
 * mesher (mesh-gen.ts) emits these exact triangles and the layout (world.ts) reads their exact heights.
 */
export const COVE = {
  center: [-480, -55] as Vec2,
  /** waterline radius at the back of the bay (m) */
  rIn: 100,
  /** the horns' tips (rad either side of due west) */
  psiMax: 2.1,
  /** the strand: pale sand for |psi| <= strand, basalt shore by strand + 0.4 */
  strand: 1.25,
  /** the collision core's seed columns from tip to tip (the BVH budget; `coreColumns` adds more where the skin needs them) */
  cols: 40,
  /** visible-skin columns per core column span (the skin has (cols - 1) * dense + 1 columns: ~4 m at the waterline) */
  dense: 3,
};
/** The solid collision core lies this far (m) under the visible skin at its own stations. */
export const CORE_DROP = 0.4;
/**
 * Between its stations the core keeps at least CORE_CLEAR (m) under the skin (it never shows through) and never lies
 * more than CORE_SINK (m) under it (picking and the camera meet the visible ground).
 */
export const CORE_CLEAR = 0.05, CORE_SINK = 0.8;
/** Terrain rings as fractions of the headland's width W(psi): waterline, beach, wrack, ridge, crest, outer cliff toe. */
export const COVE_RINGS = [0, 0.06, 0.17, 0.29, 0.42, 0.56, 0.64, 0.8, 0.9, 1];
/** Shelf rings (d, m inland of the waterline; negative over the bay). */
const SHELF_D = [0, -3, -9, -30, -55, -72];

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const round4 = (v: number) => {
  const s = v * 1e4, f = Math.floor(s);
  return Math.abs(s - f - 0.5) < 1e-6 ? +v.toFixed(4) : Math.round(s) / 1e4;
};
function hash(seed: number, i: number) {
  const x = Math.sin(seed * 127.1 + i * 311.7) * 43758.5453;
  return 2 * (x - Math.floor(x)) - 1;
}

/** Strand weight: 1 on the sand, 0 on the basalt shore. */
export const strandAt = (psi: number) => 1 - smooth(COVE.strand, COVE.strand + 0.4, Math.abs(psi));
/**
 * P4-07 the crescent's low-order asymmetry: an odd first harmonic and a phased second one in the bearing, zero due
 * west (the strand's axis), so the north arm swings a little fuller, broader and higher than the south. Amplitudes (m)
 * of the two harmonics for the waterline, the width and the crest.
 */
export const COVE_LEAN = { shore: [2.4, 0.9], width: [2.2, 0.8], crest: [0.8, 0.35] } as const;
const lean = (psi: number, [a, b]: readonly [number, number]) => a * Math.sin(psi) + b * (Math.sin(2 * psi + 0.5) - Math.sin(0.5));
/** How far (m) the waterline at bearing psi leans out past Wave 2's crescent. */
export const coveLean = (psi: number) => lean(psi, COVE_LEAN.shore);
/** Waterline radius: the horns flare out a little; the basalt shore is jagged. */
export function shoreAt(psi: number) {
  const rock = 1 - strandAt(psi);
  return COVE.rIn * (1 + 0.1 * smooth(1.3, COVE.psiMax, Math.abs(psi))) + lean(psi, COVE_LEAN.shore)
    + rock * (1.8 * Math.sin(7.3 * psi + 0.4) + 1.1 * Math.sin(13.1 * psi + 1.7));
}
/** Headland width (waterline to outer cliff toe): broad behind the strand, tapering to the horns. */
export const widthAt = (psi: number) => 12 + 32 * (1 - smooth(0.95, COVE.psiMax, Math.abs(psi))) + 2.5 * Math.sin(5.3 * psi + 0.8) + lean(psi, COVE_LEAN.width);
/** Crest height: ~9.5 m, rising to the bluff jaws at the horns. */
const crestAt = (psi: number) => 9.5 + 1.2 * Math.sin(4.1 * psi + 0.3) + 0.8 * Math.sin(9.7 * psi) + 3.2 * smooth(1.45, 1.95, Math.abs(psi)) + lean(psi, COVE_LEAN.crest);
/** The horns' last metres fall to the sea (the tip column stands at the toe). */
const taperAt = (psi: number) => 1 - smooth(COVE.psiMax - 0.12, COVE.psiMax, Math.abs(psi));

/** Ground direction from the centre at psi (psi = 0: west; > 0: north). */
export const dirAt = (psi: number): Vec2 => [-Math.cos(psi), -Math.sin(psi)];
/** World XZ at (psi, d). */
export function coveAt(psi: number, d: number): Vec2 {
  const [ux, uz] = dirAt(psi), r = shoreAt(psi) + d;
  return [COVE.center[0] + ux * r, COVE.center[1] + uz * r];
}
/** (psi, d) of a world point. */
export function coveFrame([x, z]: Vec2): [number, number] {
  const dx = x - COVE.center[0], dz = z - COVE.center[1], psi = Math.atan2(-dz, -dx);
  return [psi, Math.hypot(dx, dz) - shoreAt(psi)];
}
/** Heading whose kit +x runs along the shore toward +psi (so its +z front faces the bay). */
export const alongShore = (psi: number) => Math.atan2(Math.sin(psi), -Math.cos(psi));
/** Heading of a post / prop whose +z front faces `f` (fleet-system: kit +z -> (-cos h, sin h)). */
export const facing = ([fx, fz]: Vec2) => Math.atan2(fz, -fx);

const STRAND_Y = [0, 0.35, 0.8, 1.3, 2.3, 2.55, 2.65];
const ROCK_Y = [0.3, 2.2, 4.6, 6.4, 7.6, 8.5, 9.0];
/** Visible-skin columns, and the bearing of skin column j. */
const SKIN_COLS = (COVE.cols - 1) * COVE.dense + 1;
const psiOf = (j: number) => -COVE.psiMax + 2 * COVE.psiMax * j / (SKIN_COLS - 1);
/** The horn tips round off: over their last ~0.14 rad the rings draw in toward the middle of the headland's width. */
const roundAt = (psi: number) => 1 - 0.82 * smooth(COVE.psiMax - 0.14, COVE.psiMax, Math.abs(psi)) ** 1.6;
/** Ring k's distance inland at psi: its share of the width, drawn in at the rounded horn tips, with a slow rocky sway. */
function ringD(psi: number, k: number) {
  const f = COVE_RINGS[k], W = widthAt(psi), inner = k > 0 && k < COVE_RINGS.length - 1, rock = 1 - strandAt(psi);
  const sway = inner ? rock * 0.7 * Math.sin(4.3 * psi + 1.7 * k) * Math.cos(2.9 * psi - 0.9 * k) : 0;
  return W / 2 + (f * W + sway - W / 2) * roundAt(psi);
}
/** Uneven swells in [0, 1] along the bearing: broad ledges between narrower notches (each wider than two core columns). */
const swell = (psi: number, a: number, b: number) => (0.5 + 0.5 * Math.sin(a * psi + b)) ** 2;
/**
 * The crag line between the memorial ridge (ring 6) and the crest (ring 7): how far up the radial segment it sits, and
 * how far (m) it stands over the straight slope there: jutting basalt ledges (to ~1.7 m) and shallow notches, so the
 * back slope breaks into irregular steps (a ledge, then a short cliff to the crest) instead of one uniform embankment.
 */
const cragT = (psi: number) => 0.5 + 0.12 * Math.sin(4.7 * psi + 0.4) + 0.05 * Math.sin(7.9 * psi + 1.9);
const cragLift = (psi: number) => 1.25 * swell(psi, 3.9, 0.9) * (0.7 + 0.3 * Math.sin(2.1 * psi + 0.3)) + 0.55 * swell(psi, 6.7, 2.2) - 0.25;
/** Skin rings per column: COVE_RINGS with the crag line between rings 6 and 7; `SKIN_RING` maps them back. */
export const SKIN_RING = [0, 1, 2, 3, 4, 5, 6, 6.5, 7, 8, 9];

/**
 * The visible terrain skin: [column][ring] vertices (world x, y, z), ~4 m columns at the waterline, every rock sway and
 * height a smooth function of the bearing (no column-to-column facet noise). Every `COVE.dense`-th column is a column of
 * the coarse solid core (`coreGrid`).
 */
export function coveGrid(): Vec3[][] {
  return Array.from({ length: SKIN_COLS }, (_, j) => {
    const psi = psiOf(j), b = strandAt(psi), H = crestAt(psi), e = taperAt(psi), toe = lerp(0.3, 0, b);
    return COVE_RINGS.map((_f, k): Vec3 => {
      const rock = 1 - b;
      const [x, z] = coveAt(psi, ringD(psi, k));
      // (the crest itself ragged: broken basalt teeth along its line)
      let y = k <= 6 ? lerp(ROCK_Y[k] * H / 9.5, STRAND_Y[k], b) : k === 7 ? H + 0.7 * (swell(psi, 5.9, 1.1) - 0.3) : k === 8 ? 0.62 * H : 0.35;
      if (k === 0) y = toe;
      // (the smooth sway never drops an inland ring under the waterline: nothing solid under the sea)
      else if (k < 9) y = Math.max(-0.08, toe + e * (y - toe) + (rock + 0.25 * (k >= 6 ? 1 : 0)) * 0.35 * Math.sin(3.7 * psi + 2.3 * k + 0.5));
      return [+x.toFixed(3), +y.toFixed(3), +z.toFixed(3)];
    });
  });
}
/** The skin's columns: each grid column with the crag line (SKIN_RING 6.5) between rings 6 and 7. */
export function skinGrid(grid = coveGrid()): Vec3[][] {
  return grid.map((col, j) => {
    const psi = psiOf(j), t = cragT(psi), a = col[6], b = col[7];
    const y = lerp(a[1], b[1], t) + taperAt(psi) * cragLift(psi);
    const crag: Vec3 = [+lerp(a[0], b[0], t).toFixed(3), +Math.max(-0.08, y).toFixed(3), +lerp(a[2], b[2], t).toFixed(3)];
    return [...col.slice(0, 7), crag, ...col.slice(7)];
  });
}
/** A skin station's core station: CORE_DROP under it, but never below the waterline (-0.05): nothing solid under the sea. */
const coreAt = (p: Vec3): Vec3 => [p[0], +Math.max(p[1] - CORE_DROP, Math.min(p[1], -0.05)).toFixed(3), p[2]];
/**
 * Barycentric samples of a skin triangle: (just inside) its corners and edge midpoints, its centroid and three inner
 * points; nudged 2% to the centroid so no ray grazes the shared edge of two core quads.
 */
const SAMPLES = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [1 / 3, 1 / 3, 1 / 3], [0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6]]
  .map(w => w.map(v => 0.98 * v + 0.02 / 3));
/**
 * The collision core's columns: every `COVE.dense`-th skin column and both tips, then, wherever the core's coarse quads
 * would poke through the skin (closer than CORE_CLEAR) or sink more than CORE_SINK under it above the sea (the curved
 * horns, the steep cliffs and the crag line), the offending skin column too, until every sample holds.
 */
export function coreColumns(skin = skinGrid()): number[] {
  const n = skin.length, R = skin[0].length, kept = new Set<number>([n - 1]);
  for (let j = 0; j < n; j += COVE.dense) kept.add(j);
  for (let pass = 0; pass < n; pass++) {
    const cols = [...kept].sort((a, b) => a - b);
    let added = false;
    for (let c = 0; c + 1 < cols.length; c++) {
      const a = cols[c], b = cols[c + 1];
      if (b - a < 2) continue;
      const tris: number[] = [];
      for (let k = 0; k + 1 < R; k++) {
        const A = coreAt(skin[a][k]), B = coreAt(skin[b][k]), C = coreAt(skin[b][k + 1]), D = coreAt(skin[a][k + 1]);
        tris.push(...A, ...B, ...C, ...A, ...C, ...D);
      }
      const bvh = buildOcclusionBVH(Float32Array.from(tris));
      let worst = 0, at = -1;
      for (let j = a; j < b; j++) for (let k = 0; k + 1 < R; k++) {
        const A = skin[j][k], B = skin[j + 1][k], C = skin[j + 1][k + 1], D = skin[j][k + 1];
        for (const T of [[A, B, C], [A, C, D]]) for (const w of SAMPLES) {
          const [x, y, z] = [0, 1, 2].map(i => w[0] * T[0][i] + w[1] * T[1][i] + w[2] * T[2][i]);
          const h = raycastOcclusionBVH(bvh, x, 60, z, 0, -1, 0, 80), core = h ? 60 - h.distance : -Infinity;
          // the sea's own margin (the waterline clamp) and the shore's low skin need no core
          const e = core === -Infinity ? (y > 0.8 ? 1 : 0) : Math.max(core - Math.max(y - CORE_CLEAR, -0.05), y > 0.25 ? y - core - CORE_SINK : 0);
          if (e > Math.max(worst, 0.01)) { worst = e; at = w[0] + w[2] > 0.5 ? j : j + 1; }
        }
      }
      if (worst > 0) {
        kept.add(at === a ? a + 1 : at === b ? b - 1 : at);
        added = true;
      }
    }
    if (!added) break;
  }
  return [...kept].sort((a, b) => a - b);
}

/** The headland's land outline: the waterline from horn to horn, then the outer cliff toe back. */
export function coveOutline(grid = coveGrid()): Vec2[] {
  const n = COVE_RINGS.length - 1;
  return [...grid.map(c => [c[0][0], c[0][2]] as Vec2), ...[...grid].reverse().map(c => [c[n][0], c[n][2]] as Vec2)];
}

/**
 * Basalt sea stacks round the cove: [psi, d (m from the waterline; beyond the horns or off the outer cliffs),
 * radius (m), height (m)]. Two bluff jaws flank the mouth, two lesser stacks stand inside it and two off the
 * western cliffs. Land in the coast SDF (the sea laps them); their rock above the toe is solid terrain (the BVH:
 * camera collision, picking and CoveGround all meet it), their drowned skirt relief.
 */
export const COVE_STACKS: Array<[psi: number, d: number, radius: number, height: number]> = [
  [2.27, 4, 6.2, 12.5], [-2.29, 3, 6.8, 13], [2.0, -17, 4.2, 7.4], [-1.93, -15, 3.8, 7],
  [0.62, 62, 5.2, 9.5], [-0.38, 60, 4.4, 8.2],
];
/**
 * A sea stack's centre (world XZ). The jaw and mouth stacks stand off the crescent's horns as they lean (P4-07); the
 * western pair, out in open sea off the outer cliffs, keep their charted water (the lean moves the shore, not them).
 */
export function coveStackCentre(k: number): Vec2 {
  const [psi, d] = COVE_STACKS[k];
  return coveAt(psi, d > 30 ? d - lean(psi, COVE_LEAN.shore) : d);
}
export function coveStackOutline(k: number): Vec2[] {
  const [, , r] = COVE_STACKS[k], c = coveStackCentre(k);
  return Array.from({ length: 7 }, (_, i): Vec2 => {
    const t = i * 2 * Math.PI / 7 + 1.3 * k, q = r * (0.8 + 0.28 * Math.abs(hash(53 + k, i)));
    return [+(c[0] + q * Math.cos(t)).toFixed(3), +(c[1] + q * 0.86 * Math.sin(t)).toFixed(3)];
  });
}

const signedArea = (p: Vec2[]) => p.reduce((s, [ax, az], i) => { const [bx, bz] = p[(i + 1) % p.length]; return s + ax * bz - bx * az; }, 0) / 2;
/**
 * A sea stack's rings (world): the drowned skirt (-3.5 m, 2.4 m out), the toe at the waterline, the leaning crest,
 * and the crest cap's apex. Positive orientation: wall quads (lo_i, hi_i, hi_j, lo_j) face outward.
 */
export function coveStackRings(k: number) {
  const h = COVE_STACKS[k][3], o = coveStackOutline(k), ring = signedArea(o) < 0 ? [...o].reverse() : o;
  const c: Vec2 = [ring.reduce((s, q) => s + q[0], 0) / ring.length, ring.reduce((s, q) => s + q[1], 0) / ring.length];
  const lean: Vec2 = [0.08 * h * hash(97, k), 0.08 * h * hash(101, k)];
  const at = (p: Vec2, f: number, y: number, s: number): Vec3 => [lerp(p[0], c[0], f) + lean[0] * s, y, lerp(p[1], c[1], f) + lean[1] * s];
  const skirt = ring.map((q): Vec3 => { const dx = q[0] - c[0], dz = q[1] - c[1], l = Math.hypot(dx, dz); return [q[0] + dx / l * 2.4, -3.5, q[1] + dz / l * 2.4]; });
  const toe = ring.map((p, i): Vec3 => [p[0], 0.2 + 0.25 * hash(k + 131, i), p[1]]);
  const crest = ring.map((p, i) => at(p, 0.36 + 0.2 * Math.abs(hash(k + 149, i)), h * (0.86 + 0.14 * hash(k + 151, i)), 1));
  const apex: Vec3 = [c[0] + lean[0], crest.reduce((s, q) => s + q[1], 0) / crest.length, c[1] + lean[1]];
  return { skirt, toe, crest, apex };
}

// ------------------------------------------------------------------ the mesh (pure triangles)

/** Cove pigments (sRGB): dark basalt graded by height, the pale strand, its wrack and the dry ridge turf. */
export const COVE_INK = {
  sandWet: "#a8956c", sand: "#cdb68a", wrack: "#a99674", ridge: "#7c7a5e", turf: "#6c704f",
  toe: "#1f2a33", cliff: "#28343e", upper: "#34424c", crest: "#3e4c55", shelf: "#9c8b66", deep: "#4c5a58",
  // the sea stacks (the Shoals' reef-stack basalt)
  stackDeep: "#263642", stackShaft: "#25323b", stackCrest: "#384852", stackLit: "#3f525d",
};
const patch = (x: number, z: number) => Math.sin(x * 0.11 + 1.3 * Math.sin(z * 0.07)) + Math.sin(z * 0.13 - 0.8 * Math.sin(x * 0.05));
/** `part`: 0 the headland and shelf, k + 1 sea stack k (each its own object for the ink outlines). Colour: one, or per vertex. */
export type CoveEmit = (bucket: "solid" | "relief", a: Vec3, b: Vec3, c: Vec3, color: string | [string, string, string], part?: number) => void;

/** Emit a triangle wound upward (heightfield faces). */
function up(emit: CoveEmit, bucket: "solid" | "relief", a: Vec3, b: Vec3, c: Vec3, color: string | [string, string, string], part = 0) {
  const n = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
  if (n >= 0) emit(bucket, a, b, c, color, part);
  else emit(bucket, a, c, b, typeof color === "string" ? color : [color[0], color[2], color[1]], part);
}
/** sRGB pigment mix (hex in, hex out), for the per-vertex sand-to-basalt grading. */
function mixInk(a: string, b: string, t: number) {
  const q = Math.round(Math.max(0, Math.min(1, t)) * 16) / 16;
  if (q <= 0) return a;
  if (q >= 1) return b;
  const ch = (h: string, i: number) => parseInt(h.slice(1 + 2 * i, 3 + 2 * i), 16);
  return "#" + [0, 1, 2].map(i => Math.round(lerp(ch(a, i), ch(b, i), q)).toString(16).padStart(2, "0")).join("");
}
/** The skin's ink at a vertex: basalt graded by height, the strand's bands by ring, blended by the strand weight. */
function skinInk(j: number, k: number, y: number, steep: boolean) {
  const psi = psiOf(j), w = smooth(0.25, 0.8, strandAt(psi));
  const rock = y < 4.1 ? mixInk(COVE_INK.toe, COVE_INK.cliff, smooth(1.2, 2.2, y)) : mixInk(COVE_INK.cliff, steep ? COVE_INK.upper : COVE_INK.crest, smooth(4.1, 5.4, y));
  if (k > 5 || w <= 0) return rock;
  const turf = mixInk(COVE_INK.ridge, COVE_INK.turf, smooth(-0.4, 0.6, patch(...coveAt(psi, 0) as [number, number])));
  const sand = k === 0 ? COVE_INK.sandWet : k === 1 ? mixInk(COVE_INK.sandWet, COVE_INK.sand, 0.6) : k === 2 ? COVE_INK.sand : k === 3 ? COVE_INK.wrack : turf;
  return mixInk(rock, sand, w);
}
function quad(emit: CoveEmit, bucket: "solid" | "relief", a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: string) {
  up(emit, bucket, a, b, c, color);
  up(emit, bucket, a, c, d, color);
}

/** An outward wall between two rings (positive orientation). */
function wall(emit: CoveEmit, bucket: "solid" | "relief", lo: Vec3[], hi: Vec3[], color: (i: number) => string, part: number) {
  for (let i = 0; i < lo.length; i++) {
    const j = (i + 1) % lo.length, c = color(i);
    emit(bucket, lo[i], hi[i], hi[j], c, part);
    emit(bucket, lo[i], hi[j], lo[j], c, part);
  }
}

/**
 * Solid headland (coarse: it is BVH budget) and the sea stacks' rock above their toes (solid); the submerged shelf,
 * the outer and horn skirts and the stacks' drowned skirts (relief, non-solid).
 */
export function coveMesh(emit: CoveEmit) {
  const grid = coveGrid(), n = grid.length, R = COVE_RINGS.length, skin = skinGrid(grid), S = skin[0].length, coreCols = coreColumns(skin);
  // the solid collision core (coarse: it is BVH budget), from the waterline up, CORE_DROP under the skin at the columns
  // `coreColumns` keeps (so it never shows through and never sinks more than CORE_SINK under the skin)
  for (let c = 0; c + 1 < coreCols.length; c++) for (let k = 0; k + 1 < S; k++) {
    const [a, b, cc, d] = [skin[coreCols[c]][k], skin[coreCols[c + 1]][k], skin[coreCols[c + 1]][k + 1], skin[coreCols[c]][k + 1]].map(coreAt), y = (a[1] + b[1] + cc[1] + d[1]) / 4;
    quad(emit, "solid", a, b, cc, d, y < 1.6 ? COVE_INK.toe : y < 4.5 ? COVE_INK.cliff : COVE_INK.crest);
  }
  // the visible skin (relief): ~4 m columns, smooth normals, the pale strand graded per vertex into the basalt (the
  // strand pale to the wrack line, the wrack, then the memorial ridge's dry turf), never a hard seam; the crag line's
  // ledges in the upper basalt
  const steepAt = (j: number, k: number) => SKIN_RING[k] >= 6 && SKIN_RING[k] <= 8 && Math.abs(skin[j][Math.min(S - 1, k + 1)][1] - skin[j][Math.max(0, k - 1)][1]) > (SKIN_RING[k] === 6.5 ? 3.2 : 6.4);
  const ink = (j: number, k: number) => skinInk(j, SKIN_RING[k], skin[j][k][1], steepAt(j, k));
  for (let j = 0; j + 1 < n; j++) for (let k = 0; k + 1 < S; k++) {
    const a = skin[j][k], b = skin[j + 1][k], c = skin[j + 1][k + 1], d = skin[j][k + 1];
    up(emit, "relief", a, b, c, [ink(j, k), ink(j + 1, k), ink(j + 1, k + 1)]);
    up(emit, "relief", a, c, d, [ink(j, k), ink(j + 1, k + 1), ink(j, k + 1)]);
  }
  // the outer skirt: from the cliff toe down to -3.5 m, 8 m out
  const outer = grid.map((_col, j): Vec3 => {
    const [x, z] = coveAt(psiOf(j), ringD(psiOf(j), R - 1) + 8);
    return [x, -3.5, z];
  });
  for (let j = 0; j + 1 < n; j++) quad(emit, "relief", grid[j][R - 1], grid[j + 1][R - 1], outer[j + 1], outer[j], COVE_INK.toe);
  // the horns' skirts: each tip column (crag line included) down to -3.5 m a little beyond it
  for (const [j, sgn] of [[0, -1], [n - 1, 1]] as const) {
    const psi = psiOf(j) + sgn * 0.07, ring = COVE_RINGS.map((_f, k): Vec3 => { const [x, z] = coveAt(psi, ringD(psi, k)); return [x, -3.5, z]; });
    const t = cragT(psiOf(j)), skirt = [...ring.slice(0, 7), [lerp(ring[6][0], ring[7][0], t), -3.5, lerp(ring[6][2], ring[7][2], t)] as Vec3, ...ring.slice(7)];
    for (let k = 0; k + 1 < S; k++) quad(emit, "relief", skin[j][k], skin[j][k + 1], skirt[k + 1], skirt[k], COVE_INK.toe);
    up(emit, "relief", skin[j][S - 1], outer[j], skirt[S - 1], COVE_INK.toe);
  }
  // the shelf: under the bay from the waterline out, then the mouth (open to the east) down to the sea floor
  const mouth = 12, span = 2 * Math.PI - 2 * COVE.psiMax;
  const cols = [...Array.from({ length: n }, (_, j) => psiOf(j)), ...Array.from({ length: mouth }, (_, i) => COVE.psiMax + span * (i + 1) / (mouth + 1))];
  const shelfY = (psi: number, d: number, j: number) => {
    const b = strandAt(psi), m = smooth(COVE.psiMax - 0.05, COVE.psiMax + 0.35, Math.abs(Math.atan2(Math.sin(psi), Math.cos(psi))));
    if (d === 0 && j < n) return grid[j][0][1];
    const y = d === 0 ? -4.5 : d === -3 ? lerp(-1.4, -0.45, b) : d >= -30 ? -1.5 : d === -55 ? -1.7 : -3.8;
    return lerp(y, -4.5, m);
  };
  const ring = (d: number) => cols.map((psi, j): Vec3 => {
    if (d === 0 && j < n) return grid[j][0];
    const r = (j < n ? shoreAt(psi) : shoreAt(COVE.psiMax)) + d, [ux, uz] = dirAt(psi);
    return [COVE.center[0] + ux * r, shelfY(psi, d, j), COVE.center[1] + uz * r];
  });
  const rings = SHELF_D.map(ring), mid: Vec3 = [COVE.center[0], -4.2, COVE.center[1]];
  for (let k = 0; k + 1 < rings.length; k++) for (let j = 0; j < cols.length; j++) {
    const i = (j + 1) % cols.length, y = (rings[k][j][1] + rings[k + 1][i][1]) / 2;
    quad(emit, "relief", rings[k][j], rings[k][i], rings[k + 1][i], rings[k + 1][j], y > -1 ? COVE_INK.sandWet : y > -2.5 ? COVE_INK.shelf : COVE_INK.deep);
  }
  const last = rings[rings.length - 1];
  for (let j = 0; j < cols.length; j++) up(emit, "relief", last[j], last[(j + 1) % cols.length], mid, COVE_INK.deep);
  // the sea stacks: drowned skirt (relief), then solid rock from the toe to the crest cap
  for (let k = 0; k < COVE_STACKS.length; k++) {
    const { skirt, toe, crest, apex } = coveStackRings(k);
    wall(emit, "relief", skirt, toe, () => COVE_INK.stackDeep, k + 1);
    // one solid band toe to crest (it is BVH budget), inked two-tone: dark basalt low, the lit crest high
    for (let i = 0; i < toe.length; i++) {
      const j = (i + 1) % toe.length;
      emit("solid", toe[i], crest[i], crest[j], hash(k + 163, i) > 0.1 ? COVE_INK.stackCrest : COVE_INK.stackShaft, k + 1);
      emit("solid", toe[i], crest[j], toe[j], hash(k + 157, i) > 0.3 ? COVE_INK.stackDeep : COVE_INK.stackShaft, k + 1);
    }
    for (let i = 0; i < crest.length; i++) {
      const a = crest[i], b = crest[(i + 1) % crest.length];
      up(emit, "solid", a, b, apex, patch((a[0] + b[0] + apex[0]) / 3, (a[2] + b[2] + apex[2]) / 3) > 0.4 ? COVE_INK.stackLit : COVE_INK.stackCrest, k + 1);
    }
  }
  // the boulder outcrops: a foot sunk 0.5 m under the lowest skin round it, a cleaved belt and a broken crest (solid)
  const skinTris: number[] = [];
  for (let j = 0; j + 1 < n; j++) for (let k = 0; k + 1 < S; k++)
    skinTris.push(...skin[j][k], ...skin[j + 1][k], ...skin[j + 1][k + 1], ...skin[j][k], ...skin[j + 1][k + 1], ...skin[j][k + 1]);
  const ground = buildOcclusionBVH(Float32Array.from(skinTris)), at = (x: number, z: number) => {
    const h = raycastOcclusionBVH(ground, x, 60, z, 0, -1, 0, 80);
    return h ? 60 - h.distance : 0;
  };
  for (const [k, { c, outline }] of coveBoulders(skin).entries()) {
    const ht = COVE_BOULDERS[k][3], ring = signedArea(outline) < 0 ? [...outline].reverse() : outline;
    const base = Math.min(at(c[0], c[1]), ...ring.map(([x, z]) => at(x, z)));
    const foot = ring.map(([x, z]): Vec3 => [x, base - 0.5, z]);
    const belt = ring.map(([x, z], i): Vec3 => [lerp(x, c[0], 0.08), base + ht * (0.55 + 0.12 * hash(181 + k, i)), lerp(z, c[1], 0.08)]);
    const crest = ring.map(([x, z], i): Vec3 => [lerp(x, c[0], 0.45), base + ht * (0.9 + 0.1 * hash(191 + k, i)), lerp(z, c[1], 0.45)]);
    const apex: Vec3 = [c[0] + 0.2 * hash(197, k), base + ht + 0.12, c[1] + 0.2 * hash(199, k)];
    wall(emit, "solid", foot, belt, i => hash(201 + k, i) > 0.2 ? COVE_INK.toe : COVE_INK.cliff, 20 + k);
    wall(emit, "solid", belt, crest, i => hash(211 + k, i) > 0.4 ? COVE_INK.upper : COVE_INK.cliff, 20 + k);
    for (let i = 0; i < crest.length; i++) up(emit, "solid", crest[i], crest[(i + 1) % crest.length], apex, i % 2 ? COVE_INK.crest : COVE_INK.upper, 20 + k);
  }
}

/**
 * Basalt boulder outcrops on the back slope (solid: picking and the camera meet them), in the band between the crag
 * line and the crest: [psi, t (0 the crag line .. 1 the crest; negative: that far again down the bay side below the
 * crag line), radius (m), height (m)]. Clear of the warden's hut, the memorial arc and the strand. P4-07: the last four
 * are the horn boulders crowning the bluff jaws and one stone at the crag foot of each rocky pine pocket.
 */
export const COVE_BOULDERS: Array<[psi: number, t: number, radius: number, height: number]> = [
  [-1.62, 0.45, 2.1, 1.7], [-1.18, 0.5, 2.6, 2.1], [-0.93, 0.35, 1.7, 1.3], [-0.55, 0.55, 2.4, 1.9], [-0.18, 0.42, 1.9, 1.5],
  [0.21, 0.5, 2.5, 2.2], [0.47, 0.38, 1.6, 1.2], [1.12, 0.5, 2.3, 1.8], [1.38, 0.42, 1.8, 1.4], [1.66, 0.48, 2.0, 1.6],
  [1.9, -0.5, 2.2, 2.4], [-1.88, -0.6, 2.1, 2.5], [1.28, -0.7, 1.8, 1.5], [-1.24, -0.7, 1.7, 1.4],
];
/**
 * P4-07 the rocky pine pockets: two hollows on the dry ridge at the crag foot, where the basalt breaks the wind, the
 * only cove ground under the crest that takes trees (above COVE_POCKET_Y): [psi, d (m inland), radius (m)]. Clear of
 * the memorial arc, the warden's hut, the props and every wreck.
 */
export const COVE_PINE_POCKETS: Array<[psi: number, d: number, radius: number]> = [[1.24, 27, 7], [-1.2, 24, 7]];
export const COVE_POCKET_Y = 2.6;
/** Whether a world point lies in one of the rocky pine pockets. */
export const inPinePocket = ([x, z]: Vec2) => COVE_PINE_POCKETS.some(([psi, d, r]) => {
  const [cx, cz] = coveAt(psi, d);
  return Math.hypot(x - cx, z - cz) < r;
});
/** Each boulder's footing: centre (world XZ), reach (m) and its five-sided outline at the foot. */
export function coveBoulders(skin = skinGrid()) {
  return COVE_BOULDERS.map(([psi, t, r], k) => {
    const j = Math.round((psi + COVE.psiMax) / (2 * COVE.psiMax) * (SKIN_COLS - 1)), a = skin[j][7], b = skin[j][8];
    const c: Vec2 = [lerp(a[0], b[0], t), lerp(a[2], b[2], t)];
    const outline = Array.from({ length: 5 }, (_, i): Vec2 => {
      const q = i * 2 * Math.PI / 5 + 0.9 * k, rr = r * (0.82 + 0.3 * Math.abs(hash(173 + k, i)));
      return [c[0] + rr * Math.cos(q), c[1] + rr * 0.8 * Math.sin(q)];
    });
    return { c, r: r * 1.15, outline };
  });
}

/** Exact ground heights of the cove mesh (solid + relief): -Infinity off it. */
export class CoveGround {
  private readonly bvh: OcclusionBVH;
  constructor() {
    const tris: number[] = [];
    coveMesh((_b, a, b, c) => tris.push(...a, ...b, ...c));
    this.bvh = buildOcclusionBVH(Float32Array.from(tris));
  }
  at(x: number, z: number) {
    const h = raycastOcclusionBVH(this.bvh, x, 60, z, 0, -1, 0, 80);
    return h ? 60 - h.distance : -Infinity;
  }
}

// ------------------------------------------------------------------ the cove's authored composition

export interface CoveSlotSpec {
  id: string; class: HullClass; position: Vec3; headingRad: number;
  rank: number; kit: string; scale: number; sits: "sand" | "water";
}
export interface CovePost { rank: number; position: Vec3; headingRad: number; scale: number }
export interface CoveProp { kind: string; position: Vec3; headingRad: number; scale: number; lit?: boolean }

/** The deepest ground (m) a water wreck's footprint may lie over: the shelf and its fall to the floor, never off the mesh. */
export const SHELF_FLOOR = -6;
/** The complete merged register (92 dead + 43 frozen), shared with the runtime's virtual cemetery. */
export const COVE_REGISTER = mergeCemeteryEntries(deadStablecoinAsset as unknown as DeadStablecoin[], runtimeSlimAsset as unknown as RuntimeSlimRow[]);
/** Peak-cap rank order (missing caps as 0, ties id asc), the order Wreck Cove assigns to its slots. */
export const COVE_RANKED = [...COVE_REGISTER].sort((a, b) =>
  (b.peakMcap ?? 0) - (a.peakMcap ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
/** Ranks whose dead coin died by decree (regulatory): [1, 13, 45, 52, 56, 79] in today's merged register. */
export const DECREE_RANKS: ReadonlySet<number> = new Set(
  COVE_RANKED.flatMap((d, i) => causeFamily(d) === "decree" ? [i + 1] : []));
/** Least slots the cove authors, however short the register. */
export const COVE_SLOTS_MIN = 135;
/** Slots the cove authors: every merged-register coin, so a weekly data sync that adds a dead coin gets her a berth. */
export const COVE_SLOTS = Math.max(COVE_SLOTS_MIN, COVE_REGISTER.length);
export const COVE_POSTS = 20;
const POST_GAP = 5.2, POST_D = 25, POST_SCALE = 2.2;
/** Least gap (m) between two slots' footprints (every form either may take, at its largest spread). */
export const COVE_GAP = 0.6;
/** Ranks from which no decree (regulatory) coin is expected unless it holds a merged-register decree rank. */
export const TAIL_RANK = 22;

const KIT_CLASS: Record<string, HullClass> = {
  wreck_great_hulk: "flagship", wreck_merchant_sunk: "large", wreck_stern_section: "large", wreck_capsized: "medium",
  wreck_burned: "medium", wreck_rib_cage: "medium", wreck_mast_stump: "small", wreck_skiff: "boat", wreck_dinghy: "skiff",
};
/**
 * Ranks that may hold a hero ($1B+ peak: a great hulk whatever the slot). The merged register has five
 * (BUSD, UST, MIM, FEI, USDN).
 */
export const HERO_SLOTS = 5;
/** The families a slot of this rank may hold (the tail only where the merged register has a decree coin). */
export const familiesFor = (rank: number) =>
  rank > TAIL_RANK && !DECREE_RANKS.has(rank) ? CAUSE_FAMILIES.filter(f => f !== "decree") : [...CAUSE_FAMILIES];
/** Every form a slot may take: its footprint (slot frame) and the lengths its ends are sampled at. */
export function slotEnvelope(s: Pick<CoveSlotSpec, "rank" | "kit" | "scale" | "sits">) {
  const forms = slotForms(s.kit, s.scale, s.sits === "water", familiesFor(s.rank), s.rank <= HERO_SLOTS);
  // the authored kit itself (an unknown family keeps it)
  forms.push([s.kit, s.scale * (s.rank <= 4 ? HERO_SPREAD[1] : 1.15)]);
  return { plan: formsPlan(forms), lengths: forms.map(([item, sc]) => (ITEM_LOA[item] ?? 6) * sc) };
}

type Poly = Vec2[];
interface TakenPoly {
  cx: number; cz: number; r: number;
  px: number[]; pz: number[];
  /** Precomputed [nx, nz, a0, a1] for each edge of `poly`. */
  axes: number[];
}
function quadSep(
  px: number[], pz: number[], nx: number, nz: number,
  p0x: number, p0z: number, p1x: number, p1z: number, p2x: number, p2z: number, p3x: number, p3z: number,
) {
  const t0 = p0x * nx + p0z * nz, t1 = p1x * nx + p1z * nz, t2 = p2x * nx + p2z * nz, t3 = p3x * nx + p3z * nz;
  let b0 = t0 < t1 ? t0 : t1, b1 = t0 > t1 ? t0 : t1;
  if (t2 < b0) b0 = t2; else if (t2 > b1) b1 = t2;
  if (t3 < b0) b0 = t3; else if (t3 > b1) b1 = t3;
  let a0 = Infinity, a1 = -Infinity;
  for (let k = 0; k < px.length; k++) {
    const v = px[k] * nx + pz[k] * nz;
    if (v < a0) a0 = v;
    if (v > a1) a1 = v;
  }
  return a1 < b0 || b1 < a0;
}
/** Allocation-free separating-axis overlap of a precomputed convex polygon and a candidate quad. */
function overlapsQuad(
  t: TakenPoly,
  p0x: number, p0z: number, p1x: number, p1z: number, p2x: number, p2z: number, p3x: number, p3z: number,
) {
  const { axes, px, pz } = t;
  for (let i = 0; i < axes.length; i += 4) {
    const nx = axes[i], nz = axes[i + 1], a0 = axes[i + 2], a1 = axes[i + 3];
    const t0 = p0x * nx + p0z * nz, t1 = p1x * nx + p1z * nz, t2 = p2x * nx + p2z * nz, t3 = p3x * nx + p3z * nz;
    let b0 = t0 < t1 ? t0 : t1, b1 = t0 > t1 ? t0 : t1;
    if (t2 < b0) b0 = t2; else if (t2 > b1) b1 = t2;
    if (t3 < b0) b0 = t3; else if (t3 > b1) b1 = t3;
    if (a1 < b0 || b1 < a0) return false;
  }
  return !quadSep(px, pz, p1z - p0z, p0x - p1x, p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z)
    && !quadSep(px, pz, p2z - p1z, p1x - p2x, p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z)
    && !quadSep(px, pz, p3z - p2z, p2x - p3x, p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z)
    && !quadSep(px, pz, p0z - p3z, p3x - p0x, p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z);
}
const reach = (p: Poly) => {
  const cx = p.reduce((s, q) => s + q[0], 0) / p.length, cz = p.reduce((s, q) => s + q[1], 0) / p.length;
  return { c: [cx, cz] as Vec2, r: Math.max(...p.map(q => Math.hypot(q[0] - cx, q[1] - cz))) };
};

/** A slot's footprint corners (world), padded by half the gap. */
export function slotFootprint(s: Pick<CoveSlotSpec, "rank" | "kit" | "scale" | "sits" | "position" | "headingRad">, pad = COVE_GAP / 2): Vec2[] {
  return planCorners(s.position[0], s.position[2], s.headingRad, slotEnvelope(s).plan, pad);
}
/** A prop's footprint corners (world). */
export function propFootprint(p: CoveProp, pad = 0.6): Vec2[] {
  const b = KIT_PLAN[p.kind].map(v => v * p.scale);
  return planCorners(p.position[0], p.position[2], p.headingRad, b, pad);
}

/**
 * The runtime's resting height for a sand wreck of length L (fleet-system stageCove): the lowest of her middle and
 * the mean of her ends (0.32 L either side along the keel), less 5 cm.
 */
export function restY(g: (x: number, z: number) => number, x: number, z: number, h: number, L: number) {
  const fx = Math.sin(h) * L * 0.32, fz = Math.cos(h) * L * 0.32;
  return Math.min(g(x, z), (g(x + fx, z + fz) + g(x - fx, z - fz)) / 2) - 0.05;
}

// ------------------------------------------------------------------ the wrecks' own epitaph posts

type KitItem = { id: string; loa_m?: number; sits?: string; nodes?: Array<{ name: string; origin: number[] }> };
const KIT = new Map((kitManifest.wreck_kit.items as KitItem[]).map(it => [it.id, it]));
/**
 * The nameboard on every epitaph post (post-local, scale 1; measured from public/harbour/kit/*.glb, every post the
 * same 1.1 x 0.34 m board): x across it, y its bottom and top edges, z its face.
 */
export const EPITAPH_BOARD = { x: [-0.55, 0.56], y: [1.12, 1.52], z: 0.125 } as const;
/** Least clearance (m) of the board's edges and of the lantern's centre over the cove's ground. */
export const BOARD_CLEAR = 0.05, LAMP_CLEAR = 0.15;

/**
 * The runtime's height for a cove piece (fleet-system stageCove): a water kit on the sea, a sand kit in the shallows
 * awash (0.8 x scale down), a sand kit on the sand at restY.
 */
export function pieceY(g: (x: number, z: number) => number, item: string, x: number, z: number, h: number, scale: number, water: boolean) {
  const it = KIT.get(item);
  if (it?.sits === "water") return 0;
  if (water) return -0.8 * scale;
  return restY(g, x, z, h, (it?.loa_m ?? ITEM_LOA[item] ?? 2) * scale);
}
/**
 * A piece's own epitaph post at its runtime pose (kit +x along (sin h, cos h), +z along (-cos h, sin h); scaled):
 * the board's corners (bottom pair, then top pair) and bottom-edge middle, and the lantern's centre. Null: no post.
 */
export function epitaphPose(item: string, scale: number, x: number, y: number, z: number, h: number) {
  const nodes = KIT.get(item)?.nodes ?? [], post = nodes.find(n => n.name === "epitaph")?.origin, light = nodes.find(n => n.name === "epitaph_light")?.origin;
  if (!post || !light) return null;
  const ax = Math.sin(h), az = Math.cos(h), bx = -Math.cos(h), bz = Math.sin(h);
  const at = (u: number, v: number, w: number): Vec3 => {
    const U = (post[0] + u) * scale, W = (post[2] + w) * scale;
    return [x + U * ax + W * bx, y + (post[1] + v) * scale, z + U * az + W * bz];
  };
  const { x: [x0, x1], y: [y0, y1], z: bz0 } = EPITAPH_BOARD;
  return {
    board: [at(x0, y0, bz0), at(x1, y0, bz0), at(x1, y1, bz0), at(x0, y1, bz0), at((x0 + x1) / 2, y0, bz0)],
    lamp: at(light[0], light[1], light[2]),
  };
}
/** Least clearances (m) over the ground of a post's board and lantern ({ Infinity, Infinity }: no post). */
export function postClearance(g: (x: number, z: number) => number, item: string, scale: number, x: number, y: number, z: number, h: number) {
  const pose = epitaphPose(item, scale, x, y, z, h);
  if (!pose) return { board: Infinity, lamp: Infinity };
  return {
    board: Math.min(...pose.board.map(p => p[1] - g(p[0], p[2]))),
    lamp: pose.lamp[1] - g(pose.lamp[0], pose.lamp[2]),
  };
}
/** The spreads a slot's forms are sampled at (x the largest): the tier's smallest to its biggest. */
const SPREADS = [TIER_SPREAD[0] / TIER_SPREAD[1], 0.85, 1];
/**
 * Every form a slot past the memorial may take (cause family, hero, spread) keeps its own post's board and lantern
 * clear of the ground; a memorial rank (<= COVE_POSTS) wears no post. Returns the least margin over BOARD_CLEAR /
 * LAMP_CLEAR (>= 0: clear).
 */
export function slotPostMargin(g: (x: number, z: number) => number, s: Pick<CoveSlotSpec, "rank" | "kit" | "scale" | "sits" | "position" | "headingRad">) {
  if (s.rank <= COVE_POSTS) return Infinity;
  const forms = slotForms(s.kit, s.scale, s.sits === "water", familiesFor(s.rank), s.rank <= HERO_SLOTS);
  forms.push([s.kit, s.scale * (s.rank <= 4 ? HERO_SPREAD[1] : TIER_SPREAD[1])]);
  const [x, , z] = s.position, h = s.headingRad;
  let m = Infinity;
  for (const [item, top] of forms) for (const f of SPREADS) {
    const sc = top * f, y = pieceY(g, item, x, z, h, sc, s.sits === "water"), c = postClearance(g, item, sc, x, y, z, h);
    m = Math.min(m, c.board - BOARD_CLEAR, c.lamp - LAMP_CLEAR);
  }
  return m;
}

/** The drowned ring of ribs out on the shelf: centre and radius. */
const RING_C = coveAt(0, -60), RING_R = 19;
interface Region { psi: [number, number]; d: [number, number]; sits: "sand" | "water"; seed: Vec2; ring?: { c: Vec2; r: number } }

/** Compose the cove with `count` wreck slots (`missing` lists the ranks no region could take). */
export function composeCove(ground = new CoveGround(), count = COVE_SLOTS) {
  const g = (x: number, z: number) => { const y = ground.at(x, z); return y === -Infinity ? -8 : y; };
  const taken: TakenPoly[] = [];
  const take = (poly: Poly) => {
    const { c, r } = reach(poly);
    const n = poly.length, px = new Array<number>(n), pz = new Array<number>(n), axes: number[] = [];
    for (let i = 0; i < n; i++) { px[i] = poly[i][0]; pz[i] = poly[i][1]; }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, nx = pz[j] - pz[i], nz = px[i] - px[j];
      let a0 = Infinity, a1 = -Infinity;
      for (let k = 0; k < n; k++) {
        const t = px[k] * nx + pz[k] * nz;
        if (t < a0) a0 = t;
        if (t > a1) a1 = t;
      }
      axes.push(nx, nz, a0, a1);
    }
    taken.push({ cx: c[0], cz: c[1], r, px, pz, axes });
  };
  let lastBlocker = 0;
  const hitsTaken = (
    t: TakenPoly, cx: number, cz: number, r: number,
    p0x: number, p0z: number, p1x: number, p1z: number, p2x: number, p2z: number, p3x: number, p3z: number,
  ) => {
    const dx = t.cx - cx, dz = t.cz - cz, rr = t.r + r, d2 = dx * dx + dz * dz, hi = rr + 1e-9;
    if (d2 > hi * hi) return false;
    const lo = rr - 1e-9;
    if (lo > 0 && d2 >= lo * lo && Math.hypot(dx, dz) > rr) return false;
    return overlapsQuad(t, p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z);
  };
  const freeQuad = (
    cx: number, cz: number, r: number,
    p0x: number, p0z: number, p1x: number, p1z: number, p2x: number, p2z: number, p3x: number, p3z: number,
  ) => {
    const n = taken.length;
    if (n === 0) return true;
    const lb = lastBlocker < n ? lastBlocker : 0;
    if (hitsTaken(taken[lb], cx, cz, r, p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z)) return false;
    for (let i = 0; i < n; i++) {
      if (i === lb) continue;
      if (hitsTaken(taken[i], cx, cz, r, p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z)) { lastBlocker = i; return false; }
    }
    return true;
  };
  const toBay = (psi: number): Vec2 => { const [ux, uz] = dirAt(psi); return [-ux, -uz]; };
  const face = (psi: number) => {
    const [bx, bz] = toBay(psi), fx = 0.72 * bx, fz = 0.72 * bz + 0.28, l = Math.hypot(fx, fz);
    return facing([fx / l, fz / l]);
  };
  // the sea stacks are no-go
  for (let k = 0; k < COVE_STACKS.length; k++) take(coveStackOutline(k).map(([x, z]) => [x, z] as Vec2));

  // 1. the memorial arc: 20 posts on the ridge either side of the bell, ranks alternating outward
  const postPsi = (s: number) => s * POST_GAP / (shoreAt(0) + POST_D);
  const memorialArc: CovePost[] = [];
  for (let rank = 1; rank <= COVE_POSTS; rank++) {
    // (organic spacing and set-back: a post a little off the line, never a ruled row)
    const s = rank % 2 ? (rank + 1) / 2 : -rank / 2, psi = postPsi(s + 0.16 * hash(67, rank)), [x, z] = coveAt(psi, POST_D + 0.85 * hash(71, rank));
    const post: CovePost = { rank, position: [+x.toFixed(2), +g(x, z).toFixed(2), +z.toFixed(2)], headingRad: +(face(psi) + 0.06 * hash(61, rank)).toFixed(4), scale: POST_SCALE };
    memorialArc.push(post);
    take(propFootprint({ kind: "wreck_cove_epitaph", position: post.position, headingRad: post.headingRad, scale: POST_SCALE }, 0.8));
  }
  // 2. the memorial furniture and the cove's working props
  const props: CoveProp[] = [];
  const prop = (kind: string, psi: number, d: number, scale = 1, h = face(psi), lit?: boolean) => {
    const [x, z] = coveAt(psi, d), p: CoveProp = { kind, position: [+x.toFixed(2), +g(x, z).toFixed(2), +z.toFixed(2)], headingRad: +h.toFixed(4), scale };
    if (lit) p.lit = true;
    props.push(p);
    take(propFootprint(p));
  };
  prop("wreck_cove_bell", 0, POST_D, 1.2);
  prop("wreck_cove_pennants", postPsi(10.6), POST_D, 1.15);
  prop("wreck_cove_pennants", postPsi(-10.6), POST_D, 1.15);
  prop("wreck_cove_warden_hut", 0.8, 27, 1, face(0.8), true);
  // the lifeboat station's slip runs down the strand (its +z) into the bay
  prop("wreck_cove_lifeboat_station", -0.84, 9.5, 1, facing(toBay(-0.84)), true);
  prop("wreck_cove_lobster_pots", -0.66, 16.5);
  prop("wreck_cove_anchor", 0.06, 17.5, 1, face(0.06) + 0.9);
  prop("wreck_cove_driftwood", -0.36, 18.5, 1, alongShore(-0.36) + 0.3);
  prop("wreck_cove_driftwood", 1.02, 15, 1, alongShore(1.02) - 0.4);
  prop("wreck_cove_flotsam", 0.6, 17.5, 1, face(0.6) - 0.5);
  // P2-11 storm wrack: a driftwood tangle and flotsam thrown up to the back-slope foot under the basalt boulders, on the
  // level terrace behind the strand (d >= 24: clear of every wreck slot, the memorial arc and its pennants)
  prop("wreck_cove_driftwood", -0.78, 26, 1, alongShore(-0.78) + 0.7);
  prop("wreck_cove_flotsam", 1.04, 24.5, 1, face(1.04) + 0.4);
  prop("wreck_cove_tidepool", 1.42, 1.2, 1, face(1.42));
  prop("wreck_cove_gull_perches", -1.46, 1.4, 1, face(-1.46));

  // 3. the wrecks, rank by rank: heroes, the strand's mid ranks, then the boneyard clusters
  const kitPlan = (rank: number): [string, number] => {
    if (rank <= 4) return ["wreck_great_hulk", 0.8];
    if (rank === HERO_SLOTS) return ["wreck_merchant_sunk", 0.8];
    if (rank <= 10) return [["wreck_capsized", "wreck_burned", "wreck_rib_cage"][rank % 3], 0.85];
    if (rank <= TAIL_RANK) return [["wreck_capsized", "wreck_mast_stump", "wreck_burned", "wreck_rib_cage"][rank % 4], 0.6];
    // The 25 slots added past the original 110: replace the 2-mod-6 mast-stump slot with a small dinghy so
    // ranks 134-135 fit clear of every neighbour (Astra 3's validated compiler layout).
    if (rank > 110 && rank % 6 === 2) return ["wreck_dinghy", 0.58];
    return [["wreck_skiff", "wreck_dinghy", "wreck_mast_stump", "wreck_skiff", "wreck_dinghy", "wreck_skiff"][rank % 6], rank % 6 === 2 ? 0.42 : 0.58];
  };
  const strandSand: Region = { psi: [-1.3, 1.3], d: [-1.5, 14], sits: "sand", seed: coveAt(0, 3) };
  const regions: Record<string, Region> = {
    heroSand: { psi: [-0.7, 0.7], d: [-1, 5], sits: "sand", seed: coveAt(0, 2) },
    heroWater: { psi: [-1.1, 1.1], d: [-34, -12], sits: "water", seed: coveAt(0, -20) },
    midSand: strandSand,
    midWater: { psi: [-1.6, 1.6], d: [-40, -5], sits: "water", seed: coveAt(0, -12) },
    // the boneyards: the north and south strand ends (up to the wrack), the drowned bar on the south shelf, and a
    // ring of ribs half-sunk out on the middle of the shelf
    north: { psi: [0.45, 1.8], d: [-1.5, 19], sits: "sand", seed: coveAt(1.1, 5) },
    south: { psi: [-1.8, -0.45], d: [-1.5, 19], sits: "sand", seed: coveAt(-1.1, 5) },
    bar: { psi: [-1.95, -0.5], d: [-40, -4], sits: "water", seed: coveAt(-1.35, -12) },
    // overflow: anywhere on the shelf, out to the jaws
    shelf: { psi: [-2.3, 2.3], d: [-90, -4], sits: "water", seed: coveAt(0.9, -30) },
    ring: { psi: [-0.6, 0.6], d: [-76, -34], sits: "water", seed: RING_C, ring: { c: RING_C, r: RING_R } },
    // last resort, unused today: a longer register outgrows the shelf (it holds 136, fewer when the newly dead outrank
    // the small wrecks), so any later rank may take the open water between the horns, from the bay's middle outward
    mouth: { psi: [2.3, 2 * Math.PI - 2.3], d: [-96, -14], sits: "water", seed: coveAt(Math.PI, -96) },
  };
  /** Ring members: the first RING_N of every third tail rank. */
  const RING_N = 6;
  const order = (rank: number): string[] => {
    if (rank <= 2) return ["heroSand"];
    if (rank <= 4) return ["heroWater"];
    if (rank === HERO_SLOTS) return ["heroWater", "midWater"];
    if (rank <= TAIL_RANK) return rank % 3 === 1 ? ["midWater", "midSand", "shelf", "mouth"] : ["midSand", "midWater", "shelf", "mouth"];
    const k = rank - TAIL_RANK - 1;
    if (k < 3 * RING_N && k % 3 === 2) return ["ring", "bar", "north", "south", "mouth"];
    return [["north", "south", "bar"][k % 3], "south", "north", "bar", "shelf", "mouth"];
  };
  const slots: CoveSlotSpec[] = [], missing: number[] = [];
  const fits = (s: CoveSlotSpec, poly: Poly, lengths: number[]) => {
    const ys = poly.map(([x, z]) => g(x, z));
    if (s.sits === "water") {
      if (!ys.every(y => y <= -0.35 && y > SHELF_FLOOR) || g(s.position[0], s.position[2]) > -0.6) return false;
    } else {
      if (Math.max(...ys) > 3.1 || Math.min(...ys) < -2.2) return false;
      if (!lengths.every(L => restY(g, s.position[0], s.position[2], s.headingRad, L) >= -0.9)) return false;
    }
    // its own epitaph post (every form, every spread) stands with its board and lantern above the ground
    return slotPostMargin(g, s) >= 0;
  };
  interface GridCell { idx: number; x: number; z: number; i: number; t: number; baseDist: number }
  interface Cand { x: number; z: number; h: number; score: number; order: number }
  const gridCache = new Map<string, GridCell[]>();
  const getGrid = (key: string, reg: Region, step: number) => {
    const ck = `${key}:${step}:${reg.seed[0]},${reg.seed[1]}`;
    let grid = gridCache.get(ck);
    if (grid) return grid;
    grid = [];
    let idx = 0;
    const r0 = shoreAt(0);
    for (let d = reg.d[0]; d <= reg.d[1]; d += step) {
      const dpsi = step / Math.max(20, r0 + d);
      for (let psi = reg.psi[0]; psi <= reg.psi[1]; psi += dpsi) {
        if (reg.sits === "sand" && d > 0.45 * widthAt(psi) - 1) continue;
        const [x, z] = coveAt(psi, d), i = Math.round(psi * 1000) * 7 + Math.round(d * 10);
        // the drowned ring keeps its own water
        if (Math.hypot(x - RING_C[0], z - RING_C[1]) < RING_R + 10) continue;
        grid.push({ idx: idx++, x, z, i, t: alongShore(psi), baseDist: Math.hypot(x - reg.seed[0], z - reg.seed[1]) });
      }
    }
    // Sort by baseDist ascending so progressive score-band extraction exits early;
    // `idx` keeps exact original (d, psi) iteration order for tie-breaking.
    grid.sort((a, b) => a.baseDist - b.baseDist || a.idx - b.idx);
    gridCache.set(ck, grid);
    return grid;
  };
  const rcx = RING_C[0], rcz = RING_C[1], ringClear = RING_R + 8, ringLim2 = (ringClear + 1e-9) ** 2;
  const nearRing = (px: number, pz: number) => {
    const dx = px - rcx, dz = pz - rcz;
    return dx * dx + dz * dz <= ringLim2 && Math.hypot(dx, dz) < ringClear;
  };
  for (let rank = 1; rank <= count; rank++) {
    let placed: CoveSlotSpec | null = null;
    for (const key of order(rank)) {
      const [kit, scale]: [string, number] = key === "ring" ? ["wreck_rib_cage", 0.42] : kitPlan(rank);
      const reg = rank === 3 || rank === 4 ? { ...regions.heroWater, seed: coveAt(rank === 3 ? 0.72 : -0.72, -20) } : regions[key];
      const env = slotEnvelope({ rank, kit, scale, sits: reg.sits });
      const pad = COVE_GAP / 2, u0 = env.plan[0] - pad, u1 = env.plan[1] + pad, v0 = env.plan[2] - pad, v1 = env.plan[3] + pad;
      const isRing = !!reg.ring;
      const tryCand = (c: Cand): CoveSlotSpec | null => {
        const { x, z } = c;
        const headingRad = round4(Math.atan2(Math.sin(c.h), Math.cos(c.h)));
        const ax = Math.sin(headingRad), az = Math.cos(headingRad), bx = -Math.cos(headingRad), bz = Math.sin(headingRad);
        const p0x = x + u0 * ax + v0 * bx, p0z = z + u0 * az + v0 * bz;
        const p1x = x + u1 * ax + v0 * bx, p1z = z + u1 * az + v0 * bz;
        const p2x = x + u1 * ax + v1 * bx, p2z = z + u1 * az + v1 * bz;
        const p3x = x + u0 * ax + v1 * bx, p3z = z + u0 * az + v1 * bz;
        if (!isRing && (nearRing(p0x, p0z) || nearRing(p1x, p1z) || nearRing(p2x, p2z) || nearRing(p3x, p3z))) return null;
        const cx = (p0x + p1x + p2x + p3x) / 4, cz = (p0z + p1z + p2z + p3z) / 4;
        const d0 = (p0x - cx) ** 2 + (p0z - cz) ** 2, d1 = (p1x - cx) ** 2 + (p1z - cz) ** 2;
        const d2 = (p2x - cx) ** 2 + (p2z - cz) ** 2, d3 = (p3x - cx) ** 2 + (p3z - cz) ** 2;
        const r = Math.sqrt(Math.max(d0, d1, d2, d3));
        if (!freeQuad(cx, cz, r, p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z)) return null;
        const poly: Poly = [[p0x, p0z], [p1x, p1z], [p2x, p2z], [p3x, p3z]];
        const s: CoveSlotSpec = {
          id: "wreck-" + rank, class: KIT_CLASS[kit], position: [+x.toFixed(2), 0, +z.toFixed(2)],
          headingRad, rank, kit, scale, sits: reg.sits,
        };
        if (!fits(s, poly, env.lengths)) return null;
        if (s.sits === "sand") s.position[1] = +Math.min(...env.lengths.map(L => restY(g, x, z, headingRad, L))).toFixed(2);
        else s.position[1] = kit === "wreck_merchant_sunk" ? 0 : +(-0.8 * scale).toFixed(2);
        take(poly);
        return s;
      };
      if (reg.ring) {
        // the drowned ring: RING_N stations round its circle (each nudged a little), keels along the circle
        const ringK = Math.floor((rank - TAIL_RANK - 1) / 3);
        const cands: Cand[] = [];
        for (let q = 0; q < 24; q++) {
          const th = 0.4 + 2 * Math.PI * (ringK + (q % 3 - 1) * 0.06) / RING_N + 0.02 * Math.floor(q / 3), rr = RING_R + 0.6 * (Math.floor(q / 3) % 4);
          const x = reg.ring.c[0] + rr * Math.cos(th), z = reg.ring.c[1] + rr * Math.sin(th);
          cands.push({ x, z, h: Math.atan2(-Math.sin(th), Math.cos(th)) + 0.15 * hash(rank, q), score: q, order: q });
        }
        cands.sort((a, b) => a.score - b.score || a.order - b.order);
        for (const c of cands) { placed = tryCand(c); if (placed) break; }
      } else {
        const step = rank <= 4 ? 1.5 : 1.1, grid = getGrid(key, reg, step);
        if (grid.length) {
          const hero = rank <= 4, water = reg.sits === "water", heroFlip = rank % 2 ? 0 : Math.PI;
          const maxOff = hero ? 1.2 : water ? 1.8 : 2.4;
          const maxScore = grid[grid.length - 1].baseDist + 4 + maxOff + 1;
          let lo = -Infinity, width = 20, start = 0;
          const band: Cand[] = [];
          while (!placed) {
            const hi = lo === -Infinity ? grid[0].baseDist + width : lo + width;
            while (start < grid.length && grid[start].baseDist + 4.01 + maxOff < lo) start++;
            band.length = 0;
            const push = (cell: GridCell, m: number, h: number, s: number) => {
              if (s >= lo && s < hi) band.push({ x: cell.x, z: cell.z, h, score: s, order: cell.idx * 8 + m });
            };
            for (let gi = start; gi < grid.length; gi++) {
              const cell = grid[gi];
              if (cell.baseDist - 4.01 >= hi) break;
              const score = cell.baseDist + 4 * hash(rank + 71, cell.i);
              if (score >= hi || score + maxOff < lo) continue;
              if (hero) {
                const j = hash(rank + 83, cell.i), t = cell.t;
                push(cell, 0, t + 0.22 * j + heroFlip, score);
                push(cell, 1, t + 0.4 + 0.2 * j, score + 0.6);
                push(cell, 2, t - 0.4 + 0.2 * j, score + 1.2);
              } else if (water) {
                for (let q = 0; q < 4; q++) push(cell, q, Math.PI * (hash(rank + 89 + q, cell.i) + 1), score + 0.6 * q);
              } else {
                // (the last: her own post (+z) turned square to the bay, off a rising strand)
                const j = hash(rank + 83, cell.i), t = cell.t;
                push(cell, 0, t + 0.45 * j + (j > 0 ? Math.PI : 0), score);
                push(cell, 1, t + 0.7 + 0.3 * j, score + 0.6);
                push(cell, 2, t - 0.7 + 0.3 * j, score + 1.2);
                push(cell, 3, t + Math.PI / 2 + 0.5 * j, score + 1.8);
                push(cell, 4, t + 0.15 * j, score + 2.4);
              }
            }
            if (band.length) {
              band.sort((a, b) => a.score - b.score || a.order - b.order);
              for (const c of band) { placed = tryCand(c); if (placed) break; }
            }
            if (hi > maxScore) break;
            lo = hi;
            width *= 2;
          }
        }
      }
      if (placed) break;
    }
    if (placed) slots.push(placed);
    else missing.push(rank);
  }
  return { slots, memorialArc, props, missing };
}

/** The cove's zone envelope (land, bay, stacks) and its bay (open water inside the horns), world XZ. */
export function coveZone() {
  // 10 m off the outer cliff toe, swelling round the stacks off the western cliffs (each enclosed by 8 m of sea)
  const n = 28, stackOut = (psi: number) => Math.max(0, ...COVE_STACKS.map(([p, d, r]) => (d + r + 8) * (1 - smooth(0.2, 0.35, Math.abs(psi - p)))));
  const rOut = (psi: number) => shoreAt(psi) + Math.max(widthAt(psi) + 10, stackOut(psi));
  const polygon: Vec2[] = Array.from({ length: n }, (_, i) => {
    const psi = -COVE.psiMax - 0.25 + (2 * COVE.psiMax + 0.5) * i / (n - 1), [x, z] = coveAt(psi, rOut(psi) - shoreAt(psi));
    return [+x.toFixed(1), +z.toFixed(1)] as Vec2;
  });
  // closed by an apron of open water off the mouth (the cove's lettering sits there), clear of the Hyperliquid fairway
  polygon.push(...COVE_APRON);
  const bay: Vec2[] = Array.from({ length: 24 }, (_, i) => {
    const psi = -COVE.psiMax + 2 * COVE.psiMax * i / 23, [x, z] = coveAt(psi, -6);
    return [+x.toFixed(1), +z.toFixed(1)] as Vec2;
  });
  return { polygon, bay };
}

/**
 * The cove's water off its mouth, east of the horns' jaws (north to south corners), kept >= 16 m off the Hyperliquid
 * and narrows fairways: the cove's lettering (~200 m long at its 14 m cap) lies across the mouth onto it.
 */
const COVE_APRON: Vec2[] = [[-372, -126], [-322, -96], [-322, 4], [-372, 32]];
/** The cove label: centred on the mouth, its east half over the open water of the apron (clear of the wrecks' bay). */
export const COVE_LABEL: Vec2 = [-421, -50];
