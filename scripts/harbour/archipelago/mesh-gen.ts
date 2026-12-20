import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Document, Logger, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { meshopt, quantize, weld } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";
import { Color, ShapeUtils, Vector2 } from "three";
import type { CivicPlot } from "../../../src/harbour/identity/types";
import type { BridgeV3, PortMonumentAnchorV3, Vec2, Vec3 } from "../../../src/harbour/layout/types";
import {
  buildOcclusionBVH, raycastOcclusionBVH, serializeOcclusionBVH, type OcclusionBVH,
} from "../../../src/harbour/engine/bvh";
import { WOODBLOCK_TOKENS as ink } from "../../../src/harbour/world/woodblock-palette";
import {
  ARCH_RIBS, axis, box, cells, strip, coveRecess, GARDEN_FALL, GARDEN_TIERS, heptaDeck, local, marinas, noise, PHAROS, PHAROS_FORECOURT, PHAROS_PLATEAU,
  REEF_STACKS, reefStackOutline, SHIPYARD, SLIP_INLET, starRadius, TERRACE, type World,
  bannerMasts, CANOPUS, GARDEN_LAMPS, MAST_HEIGHT, outerLand, PLAZA_STEP, plazaCourse, RETIRED_MASTS, type Archetype,
} from "./world";
import { COVE_PINE_POCKETS, COVE_POCKET_Y, coveAt, coveBoulders, coveMesh, inPinePocket, propFootprint, slotFootprint, type CoveProp, type CoveSlotSpec } from "./cove";
import { encodeHBGC, GROUNDCOVER_FILE, scatterGroundCover, Surface, type ScatterResult } from "./groundcover";
import {
  buildHeroNiwaki, buildTree, encodeFlora, floraInstance, PASSAGE_FRAMING_HERO_PINES, selectFukinseiGrove, type BotanyTree, type FloraInstance,
} from "./botany";

// ------------------------------------------------------------------ contract

export type WoodblockKind = "terrain" | "arch" | "foliage" | "emissive";
/**
 * Mesher buckets. Beyond the four woodblock kinds: `ornament` is arch-shaded carved detail (balustrades, lantern cages,
 * voussoir rings, medallions, colonnades) kept out of the occlusion BVH like foliage and lanterns, and `window` is the
 * lit window bays, emissive but on their own node so the renderer's `emissiveRoleOf` reads them as inhabited windows
 * (Law 4's 0.35 rung), never as decorative lanterns. `relief` is terrain-shaded ground outside the occlusion BVH
 * (underwater shelves and drowned skirts nobody picks or collides with); the runtime ground service still reads it.
 */
export type BucketKey = WoodblockKind | "ornament" | "window" | "relief";
/** One named node + mesh per bucket per cell (`${cell}${suffix}`, extras `{ woodblock: kind }`); `solid` buckets form the BVH. */
export const KINDS: Array<{ key: BucketKey; kind: WoodblockKind; suffix: string; solid: boolean }> = [
  { key: "terrain", kind: "terrain", suffix: "_terrain", solid: true },
  { key: "arch", kind: "arch", suffix: "_arch", solid: true },
  { key: "foliage", kind: "foliage", suffix: "_foliage", solid: false },
  { key: "emissive", kind: "emissive", suffix: "_lantern_emissive", solid: false },
  { key: "ornament", kind: "arch", suffix: "_ornament", solid: false },
  { key: "window", kind: "emissive", suffix: "_window_emissive", solid: false },
  // terrain-shaded relief kept out of the BVH (its budget): Wreck Cove's submerged shelf and drowned skirts
  { key: "relief", kind: "terrain", suffix: "_relief", solid: false },
];
/** The three cell GLBs together (meshopt-compressed, uncompressed .glb bytes). */
export const GLB_BUDGET = 900 * 1024;
/** The cell GLBs keep at least this much of GLB_BUDGET free (Wave 2-3 headroom for new land and sculpted terrain). */
export const GLB_HEADROOM = 120_000;
/** Instanced archipelago flora (HBVG v1 over vegetation.glb's 18 prototypes), staged beside the cells. */
export const FLORA_FILE = "archipelago-flora.bin";
/** Shipyard plot-local slip notch: u in [notch[0], notch[1]], t >= notch[2] (open basin under the kit's slip ramps). */
export const SLIP_NOTCH: [number, number, number] = [-73, 0, 2];
/** Lantern glass emissive factor (paper-rim gold). */
export const LANTERN_GOLD = "#ffe7ab";
/**
 * Vertex quantisation: `quantize()` snaps POSITION (16 bit, per-mesh volume: ~1 cm across the 1.2 km outer cell) and linear COLOR_0 (10 bit). `meshopt()`
 * then runs its own quantize pass at full storage width, which leaves those attributes as they are (no double rounding)
 * and adds the octahedral NORMAL filter. `_OBJECTID` stays raw unnormalized UNSIGNED_BYTE throughout.
 */
const QUANTIZE = { quantizePosition: 16, quantizeColor: 10, quantizationVolume: "mesh" as const };
const MESHOPT = { quantizePosition: 16, quantizeColor: 16, quantizationVolume: "mesh" as const };

// ------------------------------------------------------------------ pigments (sRGB; COLOR_0 stores them linear)

const P = {
  lime: "#ebe2cf", limeShade: "#c7bb9e", paving: "#d9cfb4", ashlar: "#b3a68a", ashlarDeep: "#9c8d74",
  plaster: ink.plasterWarm, slate: "#212b3a", slateLit: "#3e4c5d", cedar: "#564133", cedarLit: ink.cedarTimber,
  /** the finger wharves' sun-weathered cedar planking (H 28°, S 0.27: inside the One Warm-Hue rule) */
  cedarDeck: "#8a6b50",
  bengara: ink.bengaraOchre, bengaraLit: ink.bengaraOchreLit, bengaraDark: "#6e3b2d", gold: LANTERN_GOLD,
  /** warm ochre voussoirs alternating with the limestone (ablaq) and the lanterns' brass (ochre H 38.6°, S 0.46: clear
   * of the One Warm-Hue guard's 36° edge even after linear COLOR_0 quantization) */
  ochre: "#c39f5e", ochreSoft: "#cfae78", brass: "#c9a056", brassLit: "#d8b36a",
  /** the main archivolt's ablaq course: the limestone itself, warmed by a faint ochre wash (~22% toward ochreSoft) */
  limeOchre: "#e4d6bb",
  /** mossy garden-terrace stone */
  mossStone: "#8d8c6c",
  sand: "#d8bd8b", sandWet: "#b9a172", earth: "#9a8462", moss: "#829261", mossDeep: "#6c7d50", lawn: "#77905a",
  jade: ink.seaJadeDay, dock: "#5e6f66",
  /** niwaki umbrella-pine cloud pads: underside, waist, crown */
  pine: ["#1d3a31", "#2b5446", "#47715a"], almond: ["#c49488", "#dfa7a0", "#f5dcd0"], cypress: ["#163a33", "#24503f", "#2f5e47"],
  autumn: ["#6f4824", "#8d5c2c", "#b57a3c"],
  /** silvery Alexandrian olive clouds: underside, waist, crown */
  olive: ["#3f4c3b", "#5f6e55", "#8b9878"],
  /** the Acropolis reflecting basin's glazed water tile, and the planters' tilled earth */
  basin: "#3a7e8a", soil: "#6e5a42",
  lotusPad: "#3f6b4a", lotus: [ink.nileLotusBlue, "#e8e2d2"], papyrus: "#7d9a4f", papyrusTuft: "#a9b860",
};
/** Deep-slate-indigo basalt, graded by height (sea toe, cliff, sunlit crest): never alternated facet by facet. */
const BAS = { deep: "#263642", mid: "#324450", lit: "#3f525d" };
/** Dark charcoal reef basalt of the Shoals stacks (wave-scoured shaft, weathered crest). */
const REEF = { shaft: "#25323b", crest: "#384852" };
const linear = new Map<string, Color>();
const rgb = (hex: string) => {
  let c = linear.get(hex);
  if (!c) linear.set(hex, c = new Color(hex));
  return c;
};

// ------------------------------------------------------------------ maths

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const v3 = ([x, z]: Vec2, y: number): Vec3 => [x, y, z];
function signedArea(p: Vec2[]) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length];
    s += ax * bz - bx * az;
  }
  return s / 2;
}
/** Positive orientation (increasing angle about an interior point): wall quads (lo_i, hi_i, hi_j, lo_j) face outward. */
const orient = (p: Vec2[]) => signedArea(p) < 0 ? [...p].reverse() : p;
function densify(p: Vec2[], max: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / max);
    for (let k = 0; k < n; k++) out.push([lerp(a[0], b[0], k / n), lerp(a[1], b[1], k / n)]);
  }
  return out;
}
function byAngle(p: Vec2[], [cx, cz]: Vec2) {
  return [...p].sort((a, b) => Math.atan2(a[1] - cz, a[0] - cx) - Math.atan2(b[1] - cz, b[0] - cx));
}
function inside(poly: Vec2[], [x, z]: Vec2) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
  }
  return c;
}
const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const centroid = (p: Vec2[]): Vec2 => [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
const octagon = (c: Vec2, r: number, phase = Math.PI / 8): Vec2[] =>
  Array.from({ length: 8 }, (_, i) => [c[0] + r * Math.cos(phase + i * Math.PI / 4), c[1] + r * Math.sin(phase + i * Math.PI / 4)]);

/**
 * Closed spline resample of paired rings (chord-scaled Hermite, the Catmull-Rom family): segment i -> i + 1 is cut into
 * ceil(len / step) pieces (the longest of the rings' matching segments) and every ring is evaluated at the same (i, t),
 * so a foot and its lip stay paired. Original vertices are kept, the curve is tangent-continuous through them and stays
 * within a fraction of a metre of the polyline (`tension` < 1 keeps the bulge shy of a full arc). `attrs` (one value
 * per vertex) interpolate linearly; `seg` records each new station's source segment and parameter.
 */
export function splineRings(rings: Vec2[][], step: number, attrs: number[][] = [], tension = 0.75, multiple = 1) {
  const n = rings[0].length, out = rings.map(() => [] as Vec2[]), at = attrs.map(() => [] as number[]), seg: Array<[number, number]> = [];
  const tangent = (r: Vec2[], i: number): Vec2 => {
    const a = r[(i - 1 + n) % n], b = r[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  const len = (i: number) => Math.max(...rings.map(r => Math.hypot(r[(i + 1) % n][0] - r[i][0], r[(i + 1) % n][1] - r[i][1])));
  const cuts = Array.from({ length: n }, (_, i) => Math.max(1, Math.ceil(len(i) / step - 1e-9)));
  // a station count divisible by `multiple` (strided rings): split the longest pieces further
  while (cuts.reduce((a, b) => a + b, 0) % multiple) {
    let best = 0;
    for (let i = 1; i < n; i++) if (len(i) / cuts[i] > len(best) / cuts[best]) best = i;
    cuts[best]++;
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, pieces = cuts[i];
    for (let k = 0; k < pieces; k++) {
      const t = k / pieces, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      for (const [q, r] of rings.entries()) {
        const p0 = r[i], p1 = r[j], L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * tension, m0 = tangent(r, i), m1 = tangent(r, j);
        out[q].push([h00 * p0[0] + h10 * m0[0] * L + h01 * p1[0] + h11 * m1[0] * L, h00 * p0[1] + h10 * m0[1] * L + h01 * p1[1] + h11 * m1[1] * L]);
      }
      for (const [q, a] of attrs.entries()) at[q].push(lerp(a[i], a[j], t));
      seg.push([i, t]);
    }
  }
  return { rings: out, attrs: at, seg };
}
/** One closed ring resampled by `splineRings`. */
export const spline = (ring: Vec2[], step: number, tension = 0.75, multiple = 1) => splineRings([ring], step, [], tension, multiple).rings[0];

/** A pigment between two (linear mix, quantised to sixteenths so the colour cache stays small). */
const mixCache = new Map<string, string>();
function mixHex(a: string, b: string, t: number) {
  const q = Math.round(clamp01(t) * 16);
  if (q === 0) return a;
  if (q === 16) return b;
  const key = a + b + q;
  let hex = mixCache.get(key);
  if (!hex) mixCache.set(key, hex = "#" + rgb(a).clone().lerp(rgb(b), q / 16).getHexString());
  return hex;
}
/** Least distance from p to a polyline (closed: ring). */
function lineDist([px, pz]: Vec2, poly: Vec2[], closed = true) {
  let best = Infinity;
  for (let i = 0; i < (closed ? poly.length : poly.length - 1); i++) {
    const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % poly.length], ex = bx - ax, ez = bz - az;
    const u = clamp01(((px - ax) * ex + (pz - az) * ez) / (ex * ex + ez * ez || 1));
    best = Math.min(best, Math.hypot(px - ax - u * ex, pz - az - u * ez));
  }
  return best;
}
/** Smooth deterministic undulation in [-1, 1] (two crossed sine ridges): rolling mounds and swales, never facet noise. */
const roll = (x: number, z: number, seed = 0) =>
  0.55 * Math.sin(x * 0.121 + seed + 1.6 * Math.sin(z * 0.047 + 0.7 * seed)) + 0.45 * Math.sin(z * 0.109 - 0.6 * seed - 1.2 * Math.sin(x * 0.063 + seed));

/**
 * Lawson Delaunay edge flips on an index triangulation of 2D points (any winding): long earcut slivers between Steiner
 * stations become near-equilateral facets, so a rolling lawn shades as a surface rather than as shards.
 */
function delaunayFlip(pts: Vec2[], tris: number[][]) {
  const cross = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (const t of tris) if (cross(pts[t[0]], pts[t[1]], pts[t[2]]) < 0) [t[1], t[2]] = [t[2], t[1]];
  const inCircle = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) => {
    const adx = a[0] - d[0], ady = a[1] - d[1], bdx = b[0] - d[0], bdy = b[1] - d[1], cdx = c[0] - d[0], cdy = c[1] - d[1];
    return (adx * adx + ady * ady) * (bdx * cdy - cdx * bdy) - (bdx * bdx + bdy * bdy) * (adx * cdy - cdx * ady) + (cdx * cdx + cdy * cdy) * (adx * bdy - bdx * ady);
  };
  for (let pass = 0; pass < 40; pass++) {
    const edges = new Map<string, Array<[number, number]>>();
    for (const [ti, t] of tris.entries()) for (let e = 0; e < 3; e++) {
      const a = t[e], b = t[(e + 1) % 3], key = a < b ? a + ":" + b : b + ":" + a;
      let list = edges.get(key);
      if (!list) edges.set(key, list = []);
      list.push([ti, e]);
    }
    const touched = new Set<number>();
    let flips = 0;
    for (const list of edges.values()) {
      if (list.length !== 2) continue;
      const [[t1, e1], [t2, e2]] = list;
      if (touched.has(t1) || touched.has(t2)) continue;
      const A = tris[t1], B = tris[t2], a = A[e1], b = A[(e1 + 1) % 3], c = A[(e1 + 2) % 3], d = B[(e2 + 2) % 3];
      if (B[e2] !== b || B[(e2 + 1) % 3] !== a) continue;
      if (inCircle(pts[a], pts[b], pts[c], pts[d]) <= 1e-9) continue;
      if (cross(pts[c], pts[a], pts[d]) <= 1e-6 || cross(pts[c], pts[d], pts[b]) <= 1e-6) continue;
      tris[t1] = [c, a, d];
      tris[t2] = [c, d, b];
      touched.add(t1).add(t2);
      flips++;
    }
    if (!flips) break;
  }
  return tris;
}

// ------------------------------------------------------------------ the mesher

class Bucket {
  p: number[] = [];
  n: number[] = [];
  c: number[] = [];
  o: number[] = [];
  /** per-vertex AO multiplier authored with the geometry (cloud-pad undersides) */
  s: number[] = [];
  /** per-vertex smoothing flag: 1 joins the crease-angle normal average (`smoothNormals`), 0 keeps the facet normal */
  f: number[] = [];
}

/**
 * Crease-angle normal smoothing: every flagged vertex takes the area-weighted mean of the face normals of the flagged
 * triangles of its own object (same `_OBJECTID`) that share its position and turn less than the crease from its own
 * face. Curved walls, slopes, beaches and the cove's headland read as continuous surfaces, while coping lips, risers,
 * treads and wall/cap junctions (turning ~90 degrees) stay crisp. Identical normals also let `weld()` share vertices.
 */
export function smoothNormals(b: Pick<Bucket, "p" | "n" | "o" | "f">, crease = SMOOTH_CREASE) {
  const cos = Math.cos(crease), groups = new Map<string, number[]>(), face: number[] = [];
  for (let t = 0; t * 3 < b.o.length; t++) {
    const i = 9 * t, P = b.p;
    const ux = P[i + 3] - P[i], uy = P[i + 4] - P[i + 1], uz = P[i + 5] - P[i + 2];
    const vx = P[i + 6] - P[i], vy = P[i + 7] - P[i + 1], vz = P[i + 8] - P[i + 2];
    // area-weighted face normal (twice the area)
    face.push(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  for (let v = 0; v < b.o.length; v++) {
    if (!b.f[v]) continue;
    const key = b.o[v] + ":" + Math.round(b.p[3 * v] * 200) + ":" + Math.round(b.p[3 * v + 1] * 200) + ":" + Math.round(b.p[3 * v + 2] * 200);
    let g = groups.get(key);
    if (!g) groups.set(key, g = []);
    g.push(v);
  }
  const unit = (t: number) => {
    const x = face[3 * t], y = face[3 * t + 1], z = face[3 * t + 2], l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };
  const out = b.n.slice();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const v of g) {
      const own = unit(Math.floor(v / 3));
      let x = 0, y = 0, z = 0;
      for (const u of g) {
        const t = Math.floor(u / 3), n = unit(t);
        if (n[0] * own[0] + n[1] * own[1] + n[2] * own[2] < cos) continue;
        x += face[3 * t]; y += face[3 * t + 1]; z += face[3 * t + 2];
      }
      const l = Math.hypot(x, y, z);
      if (l < 1e-9) continue;
      out[3 * v] = x / l; out[3 * v + 1] = y / l; out[3 * v + 2] = z / l;
    }
  }
  for (let i = 0; i < out.length; i++) b.n[i] = out[i];
}
/** Faces turning more than this (rad) from each other keep a crisp crease (coping lips, steps, wall feet). */
export const SMOOTH_CREASE = 0.92;

type Color3 = string | ((i: number, x: number, z: number) => string);
const paint = (c: Color3, i: number, x = 0, z = 0) => typeof c === "string" ? c : c(i, x, z);

/**
 * Flat-faceted woodblock triangle soup per cell and kind. Every authored object gets one constant `_OBJECTID`
 * in [8, 179] (a stride permutation keeps neighbouring objects far apart in the ink-wobble hash, leaving 180..249 to the fleet).
 */
export class Mesher {
  readonly cells = cells.map(() => Object.fromEntries(KINDS.map(k => [k.key, new Bucket()])) as Record<BucketKey, Bucket>);
  private serial = 0;
  cell = 0;
  kind: BucketKey = "terrain";
  id = 8;
  shade = 1;
  /** Triangles emitted while set join the crease-angle normal smoothing (`smoothNormals`). */
  smooth = false;

  begin(cell: number, kind: BucketKey) {
    this.cell = cell;
    this.kind = kind;
    this.id = 8 + (this.serial++ * 89) % 172;
    this.smooth = false;
    return this;
  }

  /** Smooth (crease-angle averaged) normals for what follows, until the next `begin` or `flat()`. */
  smoothed(on = true) {
    this.smooth = on;
    return this;
  }

  as(kind: BucketKey) {
    this.kind = kind;
    return this;
  }

  tri(a: Vec3, b: Vec3, c: Vec3, color: string | string[], normals?: Vec3[], shades?: number[]) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 2e-5) return;
    nx /= l; ny /= l; nz /= l;
    const k = this.cells[this.cell][this.kind];
    for (let i = 0; i < 3; i++) {
      const p = i === 0 ? a : i === 1 ? b : c, n = normals?.[i], { r, g, b: blue } = rgb(typeof color === "string" ? color : color[i]);
      k.p.push(p[0], p[1], p[2]);
      if (n) k.n.push(n[0], n[1], n[2]);
      else k.n.push(nx, ny, nz);
      k.c.push(r, g, blue, 1);
      k.o.push(this.id);
      k.s.push(shades?.[i] ?? this.shade);
      k.f.push(this.smooth && !n ? 1 : 0);
    }
  }

  /** A planar quad, wound so its face normal agrees with `hint`. */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: string, hint?: Vec3) {
    if (hint) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const dot = (uy * vz - uz * vy) * hint[0] + (uz * vx - ux * vz) * hint[1] + (ux * vy - uy * vx) * hint[2];
      if (dot < 0) [b, d] = [d, b];
    }
    this.tri(a, b, c, color);
    this.tri(a, c, d, color);
  }

  /**
   * The part of triangle (a, b, c) at or above y = `cut`, lowered `drop` m (winding kept): a solid core face lying
   * exactly `drop` under a skin face, ending at `cut - drop`.
   */
  clipTri(a: Vec3, b: Vec3, c: Vec3, cut: number, drop: number, color: string) {
    const poly: Vec3[] = [], P3 = [a, b, c];
    for (let i = 0; i < 3; i++) {
      const p = P3[i], q = P3[(i + 1) % 3];
      if (p[1] >= cut) poly.push(p);
      if ((p[1] >= cut) !== (q[1] >= cut)) {
        const t = (cut - p[1]) / (q[1] - p[1]);
        poly.push([lerp(p[0], q[0], t), cut, lerp(p[2], q[2], t)]);
      }
    }
    const low = poly.map((p): Vec3 => [p[0], p[1] - drop, p[2]]);
    for (let i = 1; i + 1 < low.length; i++) this.tri(low[0], low[i], low[i + 1], color);
  }

  /** Closed band between two rings (same count, positive orientation); `inward` faces the ring centre. */
  band(lo: Vec3[], hi: Vec3[], color: Color3, inward = false) {
    for (let i = 0; i < lo.length; i++) {
      const j = (i + 1) % lo.length, c = paint(color, i);
      if (inward) this.quad(lo[i], lo[j], hi[j], hi[i], c);
      else this.quad(lo[i], hi[i], hi[j], lo[j], c);
    }
  }

  /** Triangulated cap of a ring (any heights), wound upward. Holes are rings too. */
  cap(ring: Vec3[], color: Color3, holes: Vec3[][] = []) {
    const flat = (r: Vec3[]) => r.map(p => new Vector2(p[0], p[2]));
    const all = [ring, ...holes].flat();
    for (const [i, [a, b, c]] of ShapeUtils.triangulateShape(flat(ring), holes.map(flat)).entries()) {
      const A = all[a], B = all[b], C = all[c], col = paint(color, i, (A[0] + B[0] + C[0]) / 3, (A[2] + B[2] + C[2]) / 3);
      const up = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
      if (up >= 0) this.tri(A, B, C, col);
      else this.tri(A, C, B, col);
    }
  }

  /**
   * A subdivided ground cap: the ring (minus holes) with interior Steiner stations on a staggered `pitch` grid wherever
   * `open(x, z)` allows (never hard against an edge), Delaunay-flipped. Ring and hole vertices keep their own heights;
   * stations take `y(x, z)`. Colours are per vertex (`color(x, z, y)`), so swards blend across facets, not by shard.
   */
  lawn(ring: Vec3[], holes: Vec3[][], pitch: number, open: (x: number, z: number) => boolean, y: (x: number, z: number) => number,
    color: (x: number, z: number, y: number) => string) {
    const flat2 = (r: Vec3[]) => r.map((p): Vec2 => [p[0], p[2]]);
    const outer = flat2(ring), inners = holes.map(flat2);
    const xs = outer.map(p => p[0]), zs = outer.map(p => p[1]), row = pitch * 0.866, steiner: Vec3[] = [];
    for (let j = 0, z = Math.min(...zs) + row / 2; z < Math.max(...zs); z += row, j++)
      for (let x = Math.min(...xs) + (j % 2 ? pitch / 2 : 0); x < Math.max(...xs); x += pitch) {
        const q: Vec2 = [x + 0.18 * pitch * Math.sin(1.7 * z + 0.3 * x), z + 0.18 * pitch * Math.sin(1.3 * x - 0.2 * z)];
        if (!inside(outer, q) || inners.some(h => inside(h, q)) || !open(q[0], q[1])) continue;
        if (lineDist(q, outer) < 0.55 * pitch || inners.some(h => lineDist(q, h) < 0.55 * pitch)) continue;
        steiner.push([q[0], y(q[0], q[1]), q[1]]);
      }
    const all = [...ring, ...holes.flat(), ...steiner];
    const faces = ShapeUtils.triangulateShape(outer.map(p => new Vector2(p[0], p[1])),
      [...inners.map(h => h.map(p => new Vector2(p[0], p[1]))), ...steiner.map(p => [new Vector2(p[0], p[2])])]);
    for (const [a, b, c] of delaunayFlip(all.map((p): Vec2 => [p[0], p[2]]), faces.map(f => [...f]))) {
      const A = all[a], B = all[b], C = all[c], col = [A, B, C].map(p => color(p[0], p[2], p[1]));
      const up = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
      if (up >= 0) this.tri(A, B, C, col);
      else this.tri(A, C, B, [col[0], col[2], col[1]]);
    }
    return steiner.length;
  }

  /**
   * An outward band (as `band`) between rings whose station counts differ by an integer factor: the denser ring keeps
   * every station, the sparser one fans over them. `color(loI, loJ, hiI, hiJ, i)` sees the denser ring's segment i and
   * the sparser ring's matching (interpolated) points, so `band` colour rules carry over unchanged.
   */
  bandStrided(lo: Vec3[], hi: Vec3[], color: (a: Vec3, b: Vec3, c: Vec3, d: Vec3, i: number) => string) {
    const loDense = lo.length >= hi.length, dense = loDense ? lo : hi, sparse = loDense ? hi : lo, r = dense.length / sparse.length;
    if (!Number.isInteger(r)) throw Error(`bandStrided: ${lo.length} vs ${hi.length} stations`);
    const n = dense.length, mid = Math.floor(r / 2), mix3 = (a: Vec3, b: Vec3, t: number): Vec3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
    for (let s = 0; s < sparse.length; s++) {
      const S0 = sparse[s], S1 = sparse[(s + 1) % sparse.length], virt = (k: number) => mix3(S0, S1, k / r);
      const col = (k: number) => {
        const i = s * r + k, D0 = dense[i], D1 = dense[(i + 1) % n], V0 = virt(k), V1 = virt(k + 1);
        return loDense ? color(D0, D1, V0, V1, i) : color(V0, V1, D0, D1, i);
      };
      if (r === 1) {
        const D0 = dense[s], D1 = dense[(s + 1) % n], c = col(0);
        this.tri(D0, S0, S1, c);
        this.tri(D0, S1, D1, c);
        continue;
      }
      for (let k = 0; k < r; k++) {
        const D0 = dense[s * r + k], D1 = dense[(s * r + k + 1) % n], S = k < mid ? S0 : S1;
        if (loDense) this.tri(D0, S, D1, col(k));
        else this.tri(S, D0, D1, col(k));
      }
      {
        const D = dense[s * r + mid];
        if (loDense) this.tri(D, S0, S1, col(mid));
        else this.tri(S0, D, S1, col(mid));
      }
    }
  }

  /** Vertical prism without a bottom; `coping` paints a lighter top course of that height. */
  prism(poly: Vec2[], lo: number, hi: number, side: Color3, top: Color3 | null, coping?: { height: number; color: string }) {
    const p = orient(poly), cut = coping ? hi - coping.height : hi;
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      this.quad(v3(a, lo), v3(a, cut), v3(b, cut), v3(b, lo), paint(side, i));
      if (coping) this.quad(v3(a, cut), v3(a, hi), v3(b, hi), v3(b, cut), coping.color);
    }
    if (top) this.cap(p.map(q => v3(q, hi)), top);
  }

  /** Oriented box (centre, yaw: local +Z -> world (sin, cos)) without a bottom face. */
  box(c: Vec2, yaw: number, w: number, d: number, lo: number, hi: number, side: Color3, top: Color3 | null = side) {
    this.prism(box(c, yaw, w, d), lo, hi, side, top);
  }

  /** Square pyramid roof over an oriented rectangle. */
  pyramid(c: Vec2, yaw: number, w: number, d: number, y: number, apex: number, color: Color3) {
    const ring = orient(box(c, yaw, w, d)).map(p => v3(p, y)), top = v3(c, apex);
    for (let i = 0; i < 4; i++) this.tri(ring[i], top, ring[(i + 1) % 4], paint(color, i));
    this.quad(ring[0], ring[1], ring[2], ring[3], P.cedar, [0, -1, 0]);
  }

  /** A triangle wound so its face normal agrees with `hint`. */
  triH(a: Vec3, b: Vec3, c: Vec3, color: string, hint: Vec3) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const dot = (uy * vz - uz * vy) * hint[0] + (uz * vx - ux * vz) * hint[1] + (ux * vy - uy * vx) * hint[2];
    if (dot < 0) this.tri(a, c, b, color);
    else this.tri(a, b, c, color);
  }

  /** Solid triangles (terrain + arch) of every cell, in authoring order. */
  solids(kinds: BucketKey[] = KINDS.filter(k => k.solid).map(k => k.key)) {
    const parts = this.cells.flatMap(c => kinds.map(k => c[k].p));
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

// ------------------------------------------------------------------ ground queries

export class Ground {
  constructor(private readonly terrain: OcclusionBVH, private readonly solid: OcclusionBVH, private readonly skinned: OcclusionBVH) {}
  static from(m: Mesher) {
    return new Ground(buildOcclusionBVH(m.solids(["terrain"])), buildOcclusionBVH(m.solids()), buildOcclusionBVH(m.solids(["terrain", "relief"])));
  }
  /** The visible ground: terrain and its relief skin (rolling lawns, beaches, the cove's skin, the lagoon's rim). */
  skin(x: number, z: number) { return this.hit(this.skinned, x, z); }
  private hit(bvh: OcclusionBVH, x: number, z: number) {
    const h = raycastOcclusionBVH(bvh, x, 200, z, 0, -1, 0, 260);
    return h ? 200 - h.distance : -Infinity;
  }
  /** Top of the solid world (terrain, terraces, podiums, bridges). */
  top(x: number, z: number) { return this.hit(this.solid, x, z); }
  /** Bare ground: terrain only, and nothing built above it. */
  bare(x: number, z: number) {
    const t = this.hit(this.terrain, x, z);
    return this.hit(this.solid, x, z) > t + 0.05 ? -Infinity : t;
  }
  /**
   * Where to seat something on bare ground: the visible skin (the rolling lawn, the slope skin, the beach) over bare
   * terrain, -Infinity where something is built (`bare` only gates; the core under the skin is never the seat).
   */
  seat(x: number, z: number) {
    return Number.isFinite(this.bare(x, z)) ? this.skin(x, z) : -Infinity;
  }
}

// ------------------------------------------------------------------ terrain rings

interface RingSpec { f: number; y: (t: number, p: Vec2, i: number) => number; jitter?: number }
/** Rings interpolated radially from the coast (f = 0) toward `inner(t)` (f = 1) about centre c. */
function rings(c: Vec2, coast: Vec2[], inner: (t: number) => number, specs: RingSpec[], seed: number): Vec3[][] {
  return specs.map(({ f, y, jitter = 0 }, k) => coast.map((q, i) => {
    const dx = q[0] - c[0], dz = q[1] - c[1], t = Math.atan2(dz, dx), r0 = Math.hypot(dx, dz);
    const r = lerp(r0, inner(t), f) + (f > 0 && f < 1 ? jitter * noise(seed + k, i) : 0);
    const p: Vec2 = [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
    return v3(p, y(t, p, i));
  }));
}
const skirt = (c: Vec2, coast: Vec2[], out: number, y: number) => coast.map(q => {
  const dx = q[0] - c[0], dz = q[1] - c[1], l = Math.hypot(dx, dz);
  return [q[0] + dx / l * out, y, q[1] + dz / l * out] as Vec3;
});
// ------------------------------------------------------------------ the Pharos crag

/** Octagon-chamfered square about c: half-size h, corners cut back k (|dx| + |dz| <= 2h - k). */
export const chamfered = (c: Vec2, h: number, k: number): Vec2[] => [
  [c[0] - h + k, c[1] - h], [c[0] + h - k, c[1] - h], [c[0] + h, c[1] - h + k], [c[0] + h, c[1] + h - k],
  [c[0] + h - k, c[1] + h], [c[0] - h + k, c[1] + h], [c[0] - h, c[1] + h - k], [c[0] - h, c[1] - h + k]];

/** The crown's lowest course: the basalt rings close on it. */
const CROWN = [{ h: 35, k: 14, y: 21.5 }, { h: 31, k: 10, y: 24 }];
/** The Keeper's Log rock shelf (top at 13 m) and the stair down to it from the forecourt tongue. */
const KEEPER_LEDGE: Vec2[] = [
  [-123, -40], [-119, -45.2], [-112, -45], [-100, -45.2], [-91, -46], [-85.5, -51.2], [-79, -50.6], [-76.4, -44],
  [-79.4, -35], [-86, -27.6], [-96, -25], [-108, -24.6], [-118, -27.4], [-123.4, -33],
];
const LEDGE_Y = 13;

/** Columnar basalt cliff benches of the crag, per compass face: [toe, first cliff, bench 1, second cliff, bench 2, third cliff, crown foot]. */
export const CRAG_BENCHES = {
  E: [0.3, 8.6, 9.2, 13.8, 14.4, 18.2, 19.2], N: [0.3, 7.4, 8, 12, 12.6, 16.6, 17.8],
  W: [0.3, 2.4, 2.8, 4.4, 4.8, 6.6, 8], S: [0.3, 5, 5.6, 8.4, 9, 11.2, 12.2],
};
/** The dark sea-notch cave at the waterline of the south-west face: bearing (rad about the Pharos), half-width (rad), depth (m), lintel (m). */
export const SEA_NOTCH = { bearing: 2.2, width: 0.16, depth: 3.6, lintel: 2.2 };
/** The stepped limestone landing jetty off the crag's east face toward the Red Passage: centre z, root x, three treads. */
export const CRAG_JETTY = { z: -106, x: -57.5, treads: [[4.5, 2.1], [8.5, 1.5], [12, 0.9]] as Vec2[], width: 7 };

/**
 * The Pharos Crag: three irregular stepped columnar-basalt cliff benches (rising on the east and north toward the Red
 * Passage, kept low on the west under the Shoals sightlines), each cliff a run of vertical faceted columns stepping
 * back on a ~7 m vertex rhythm with buttress spurs, each bench a narrow ledge (mossy in sheltered runs), graded
 * deep-slate-indigo by height; a dark recessed sea-notch at the south-west waterline and a stepped limestone landing
 * jetty on the east face. The cliffs close on a tight stepped, octagon-chamfered warm limestone crown: two chamfered
 * courses gripped by battered limestone buttresses, and the 52 m square seat flat at 26 m. A forecourt tongue receives
 * the Pharos v3 grand stair (foot at +33.2 m); a stone flight runs down the crown's south wall to the Keeper's Log shelf.
 */
function pharosCrag(m: Mesher, w: World) {
  const island = w.islands.find(i => i.id === "pharos-crag")!, c: Vec2 = [PHAROS[0], PHAROS[2]];
  const coast = densify(byAngle(island.land[0].outer, c), 7.5);
  const foot = chamfered(c, CROWN[0].h + 0.4, CROWN[0].k);
  const inner = (t: number) => starRadius(foot, c, t);
  const profile = CRAG_BENCHES;
  const height = (k: number) => (t: number) => {
    const wE = Math.max(0, Math.cos(t)) ** 2, wW = Math.max(0, -Math.cos(t)) ** 2;
    const wS = Math.max(0, Math.sin(t)) ** 2, wN = Math.max(0, -Math.sin(t)) ** 2;
    const h = wE * profile.E[k] + wW * profile.W[k] + wS * profile.S[k] + wN * profile.N[k];
    // broad spurs and gullies (whole buttresses of rock), never on the low west bench
    return k ? h + (0.9 * Math.sin(3 * t + 0.8) + 0.4 * Math.sin(7 * t + 2.1)) * (1 - wW) * Math.min(1, k / 3) : h;
  };
  const notch = (t: number) => Math.max(0, 1 - Math.abs(Math.atan2(Math.sin(t - SEA_NOTCH.bearing), Math.cos(t - SEA_NOTCH.bearing))) / SEA_NOTCH.width);
  // columnar cleavage: each cliff's stations step back irregularly (0, 0.8 or 1.6 m) and every fifth juts as a buttress;
  // a cliff's foot and top share their plan point, so every column face is a vertical planar quad
  const plan = (f: number, i: number, jitter: number): Vec2 => {
    const q = coast[i], dx = q[0] - c[0], dz = q[1] - c[1], t = Math.atan2(dz, dx), r0 = Math.hypot(dx, dz);
    const step = i % 5 === 0 ? -0.9 : [0, 0.8, 0.3, 1.6][i % 4];
    const r = lerp(r0, inner(t), f) + (f > 0 ? jitter * noise(23 + Math.round(f * 50), i) : 0) - step;
    return [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
  };
  const ring = (xz: Vec2[], k: number) => xz.map((p): Vec3 => {
    const t = Math.atan2(p[1] - c[1], p[0] - c[0]);
    return [p[0], height(k)(t), p[1]];
  });
  const sea = coast.map((_, i) => plan(0, i, 0)), b1 = coast.map((_, i) => plan(0.13, i, 1.4)), b2 = coast.map((_, i) => plan(0.36, i, 2.2));
  const crownFoot = coast.map((q): Vec2 => {
    const t = Math.atan2(q[1] - c[1], q[0] - c[0]);
    return [c[0] + inner(t) * Math.cos(t), c[1] + inner(t) * Math.sin(t)];
  });
  // the sea notch: the toe and its lintel recess inward under an overhang
  const recess = (p: Vec2, d: number): Vec2 => {
    const t = Math.atan2(p[1] - c[1], p[0] - c[0]), k = notch(t) * d;
    return [p[0] - k * Math.cos(t), p[1] - k * Math.sin(t)];
  };
  m.begin(0, "terrain");
  const toe = ring(sea.map(p => recess(p, SEA_NOTCH.depth)), 0);
  // outside the notch the lintel ring is the sea-cliff top itself (its overhang band then has no area)
  const lintel = sea.map(p => recess(p, SEA_NOTCH.depth)).map((p): Vec3 => {
    const t = Math.atan2(p[1] - c[1], p[0] - c[0]), top = height(1)(t);
    return [p[0], notch(t) > 0 ? Math.min(top, SEA_NOTCH.lintel) : top, p[1]];
  });
  const c1 = ring(sea, 1), l1 = ring(b1, 2), c2 = ring(b1, 3), l2 = ring(b2, 4), c3 = ring(b2, 5), top = ring(crownFoot, 6);
  const mossy = (i: number) => {
    const q = coast[i % coast.length], t = Math.atan2(q[1] - c[1], q[0] - c[0]);
    return Math.sin(2.3 * t + 0.6) + 0.5 * Math.sin(5 * t) > 0.45;
  };
  const dark = (i: number) => notch(Math.atan2(coast[i][1] - c[1], coast[i][0] - c[0])) > 0 || notch(Math.atan2(coast[(i + 1) % coast.length][1] - c[1], coast[(i + 1) % coast.length][0] - c[0])) > 0;
  m.as("relief").smoothed().band(skirt(c, coast, 3, -5), toe, BAS.deep);
  m.as("terrain").smoothed(false);
  m.band(toe, lintel, i => dark(i) ? REEF.shaft : BAS.deep);
  m.band(lintel, c1, i => dark(i) ? REEF.shaft : BAS.mid);
  m.band(c1, l1, i => mossy(i) ? P.mossDeep : BAS.lit);
  m.band(l1, c2, i => i % 3 ? BAS.mid : BAS.deep);
  m.band(c2, l2, i => mossy(i + 2) ? P.moss : BAS.lit);
  m.band(l2, c3, i => i % 3 === 1 ? BAS.lit : BAS.mid);
  m.band(c3, top, i => mossy(i + 5) ? P.moss : BAS.lit);
  // the stepped limestone landing jetty off the east face, three treads stepping down to the Red Passage
  m.begin(0, "arch");
  const J = CRAG_JETTY;
  for (const [k, [reach, y]] of J.treads.entries()) {
    const x0 = J.x - (k ? J.treads[k - 1][0] : -6), x1 = J.x - reach;
    m.prism(rect(x1, J.z - J.width / 2 + k * 0.4, x0, J.z + J.width / 2 - k * 0.4), -2, y, k % 2 ? P.limeShade : P.ashlar, k % 2 ? P.paving : P.lime);
  }
  m.box([J.x - J.treads[2][0] + 0.9, J.z - J.width / 2 + 1.2], 0, 0.7, 0.7, 0.9, 1.9, BAS.deep, P.brass);

  // the crown: two chamfered courses and the 52 m seat, warm limestone stepping in
  m.begin(0, "arch");
  const [A, B] = CROWN, half = PHAROS_PLATEAU / 2 + 0.1;
  const a = orient(chamfered(c, A.h, A.k)), b = orient(chamfered(c, B.h, B.k)), seat = orient(rect(c[0] - half, c[1] - half, c[0] + half, c[1] + half));
  m.prism(a, 5, 15, P.ashlar, null);
  m.prism(a, 15, A.y, P.limeShade, null, { height: 0.7, color: P.lime });
  m.cap(a.map(p => v3(p, A.y)), P.paving, [b.map(p => v3(p, A.y))]);
  m.prism(b, A.y, B.y, P.limeShade, null, { height: 0.6, color: P.lime });
  m.cap(b.map(p => v3(p, B.y)), P.paving, [seat.map(p => v3(p, B.y))]);
  m.prism(seat, B.y, PHAROS[1], P.lime, P.lime);
  // battered buttresses gripping the basalt: N, NE, E, NW, W (the south carries the forecourt and the flight)
  for (const [bx, bz] of [[0, -1], [1, -1], [1, 0], [-1, -1], [-1, 0], [1, 1]] as Vec2[]) {
    const l = Math.hypot(bx, bz), dx = bx / l, dz = bz / l, face = starRadius(a, c, Math.atan2(dz, dx));
    const at = (s: number, u: number): Vec2 => [c[0] + dx * s + dz * u, c[1] + dz * s - dx * u];
    const top = A.y - 1.2, low = 4, reach = 8;
    const q = [at(face - 0.5, -2.6), at(face - 0.5, 2.6), at(face + reach, 2.6), at(face + reach, -2.6)];
    const hi = [v3(q[0], top), v3(q[1], top), v3(q[2], low + 3), v3(q[3], low + 3)];
    m.quad(hi[0], hi[1], hi[2], hi[3], P.limeShade, [dx, 1, dz]);
    m.quad(v3(q[1], low), v3(q[2], low), hi[2], hi[1], P.ashlar, [-dz, 0, dx]);
    m.quad(v3(q[3], low), v3(q[0], low), hi[0], hi[3], P.ashlar, [dz, 0, -dx]);
    m.quad(v3(q[2], low), v3(q[3], low), hi[3], hi[2], P.ashlarDeep, [dx, 0, dz]);
  }
  // the forecourt tongue under the grand stair's foot, flush with the seat
  const F = PHAROS_FORECOURT, tongue = orient(rect(c[0] - F.half, c[1] + F.from - 0.5, c[0] + F.half, c[1] + F.to));
  m.prism(tongue, LEDGE_Y - 1, 19, P.ashlar, null);
  m.prism(tongue, 19, PHAROS[1], P.limeShade, P.paving, { height: 0.6, color: P.lime });
  // the Keeper's Log rock shelf: a mossy basalt ledge on the south face
  m.begin(0, "terrain");
  const ledge = orient(KEEPER_LEDGE);
  m.prism(ledge, 3, LEDGE_Y, BAS.deep, (_i, x, z) => patch(x, z) > 0 ? P.moss : P.mossDeep, { height: 3.6, color: BAS.mid });
  // a stone flight down the crown's south wall, forecourt (26 m) to the shelf (13 m)
  m.begin(0, "arch");
  flight(m, [c[0] + F.half, c[1] + 37.5], [1, 0], 4, 10, 1.3, 1.6, LEDGE_Y - 0.5);
}

/**
 * A straight flight of `n` steps climbing from `bottom`... built top-down: step k (0 at the top) descends along `dir`.
 * `vary` (a seed) gives the garden's weathered stone: each tread a little wider or narrower, its stone a shade apart.
 */
function flight(m: Mesher, top: Vec2, dir: Vec2, width: number, n: number, rise: number, tread: number, base: number, vary = 0) {
  const px = -dir[1], pz = dir[0];
  const at = (s: number, side: number): Vec2 => [top[0] + dir[0] * s + px * side, top[1] + dir[1] * s + pz * side];
  const y0 = base + n * rise;
  for (let k = 0; k < n; k++) {
    const s0 = k * tread, s1 = s0 + tread, y = y0 - k * rise, hw = width / 2 * (vary ? 1 + 0.045 * noise(vary, k) : 1);
    const stone = vary ? [P.paving, P.lime, mixHex(P.lime, P.mossStone, 0.4), P.limeShade][(k + vary) % 4] : k % 2 ? P.paving : P.lime;
    // tread, riser (facing down the flight) and both stringer faces
    m.quad(v3(at(s0, -hw), y), v3(at(s1, -hw), y), v3(at(s1, hw), y), v3(at(s0, hw), y), stone, [0, 1, 0]);
    m.quad(v3(at(s1, -hw), y - rise), v3(at(s1, hw), y - rise), v3(at(s1, hw), y), v3(at(s1, -hw), y), P.limeShade, [dir[0], 0, dir[1]]);
    for (const sd of [-1, 1])
      m.quad(v3(at(s0, sd * hw), base), v3(at(s1, sd * hw), base), v3(at(s1, sd * hw), y), v3(at(s0, sd * hw), y), P.ashlar, [px * sd, 0, pz * sd]);
  }
}

/** A straight flight of `n` steps from `bottom` climbing along unit `dir`. */
function stair(m: Mesher, bottom: Vec2, dir: Vec2, width: number, n: number, rise: number, tread: number, base: number, vary = 0) {
  flight(m, [bottom[0] + dir[0] * n * tread, bottom[1] + dir[1] * n * tread], [-dir[0], -dir[1]], width, n, rise, tread, base, vary);
}

// ------------------------------------------------------------------ the Stroll Garden

const KOI_C: Vec2 = [-160, 80];
/** Koi Lagoon rim stations (matching the smooth ~4 m terrace splines). */
const KOI_SEGMENTS = 56;
const koiR = (t: number) => 1 / Math.sqrt((Math.cos(t) / 18) ** 2 + (Math.sin(t) / 12) ** 2);
const koiAt = (t: number, s: number): Vec2 => [KOI_C[0] + koiR(t) * s * Math.cos(t), KOI_C[1] + koiR(t) * s * Math.sin(t)];
/** Lagoon bank-top scale: a narrow rock shelf under the north cliffs, broad suhama sand beaches to the south. */
const bankScale = (t: number) => 1.1 + 0.22 * smooth((Math.sin(t) + 0.35) / 0.6);
const [LAWN, T1, T2, T3] = GARDEN_TIERS;
/** The north bank arc (lagoon angles, east to west): the first terrace's cliff; stations 3..7 also carry the second's. */
const GARDEN_ARC = [-0.62, -0.8, -0.98, -1.15, -1.33, -Math.PI / 2, -1.81, -1.99, -2.16, -2.34, -2.52];
const FALL_STATION = 5;
/** Cliff lean along the arc: foot scale at -3 m, lip scales at the first and second terrace (rugged, overhanging). */
const arcAt = (k: number, y: number): Vec2 => {
  const t = GARDEN_ARC[k], j = k === FALL_STATION ? 0 : 0.035 * noise(41, k), f0 = bankScale(t) + 0.07 + j;
  return koiAt(t, f0 - 0.09 * (y + 3) / 14 - (k % 2 ? 0.02 : 0));
};
/** First terrace (6 m): a crescent wrapping the lagoon's north from the west lawn to the Heptastadion abutment. */
const T1_RIM: Vec2[] = [
  [-186, 72], [-198, 80], [-210, 80], [-219, 72], [-220, 60], [-212, 50], [-200, 42.5], [-186, 37], [-170, 34.5],
  [-152, 35], [-136, 39.5], [-123, 47], [-113, 57], [-106.5, 69], [-102, 81], [-98.5, 92], [-96, 99.5], [-93.5, 108],
  [-96, 113.5], [-102, 112], [-108, 108], [-114, 100], [-119.5, 91], [-125, 83], [-131, 76], [-138, 72],
];
/** Second terrace (11 m): the north ridge over the waterfall cliff and the east ridge up to the bridge. */
const T2_RIM: Vec2[] = [
  [-176, 63], [-188, 64.5], [-200, 66], [-208, 60], [-206, 51], [-196, 45.5], [-181, 41], [-166, 39.5], [-150, 40.5],
  [-136, 45], [-125, 53], [-117.5, 63], [-112, 75], [-107.5, 87], [-103.5, 97], [-99.5, 104], [-96.5, 110.5],
  [-104, 106], [-110, 97], [-115, 88], [-120, 78], [-127, 69], [-136, 63.5], [-146, 62],
];
/** The summit crag (15 m) in the north-west. */
const T3_RIM: Vec2[] = [[-201, 60], [-200, 52], [-191, 47.5], [-179, 45.5], [-170, 47], [-168, 53.5], [-175, 58.5], [-188, 61]];
/**
 * The summit's curated set: a windswept hero niwaki on the west shoulder leaning out north-west over the cliff, and a
 * stepped basalt-and-limestone boulder outcrop east of it (well west of the summit flight's landing). Both sit far
 * south-west of every passage-camera sightline to the Pharos and the Shoals.
 */
export const SUMMIT_HERO = { x: -193, z: 55, h: 10.6, dir: -2.45, scale: 1.8, seed: 9371 };
export const SUMMIT_OUTCROP = { c: [-181.5, 51.5] as Vec2, clear: 4.6 };
/** Stair landings kept clear of planting, and the lagoon pavilion's seat on the south-east bank. */
const GARDEN_STAIRS: Vec2[][] = [rect(-207, 78, -201, 86), rect(-198, 63, -190, 73), rect(-170, 46, -162, 55)];
const PAVILION = koiAt(1.0, 1.1);
/** The lawn flight up to the Heptastadion's west abutment (12 m), along the bridge axis: foot and direction. */
const GARDEN_BRIDGE_STAIR = { foot: [-110.3, 111.9] as Vec2, dir: [0.936, -0.351] as Vec2 };
const GARDEN_PATH_KNOTS: Vec2[] = [[-184, 81], [-187.5, 90], [-182, 100.5], [-170, 106.5], [-158, 104.5], [-149, 100], [-140.5, 98],
  [-135, 91.5], [-135.5, 83], [-136.6, 81]];
/**
 * An open polyline resampled on a chord-scaled Hermite spline (~`step` m stations, every knot kept); `t0` (unit) pins
 * the first tangent.
 */
export function openSpline(pts: Vec2[], step: number, t0?: Vec2, tension = 0.75): Vec2[] {
  const n = pts.length, out: Vec2[] = [];
  const tan = (i: number): Vec2 => {
    if (i === 0 && t0) return t0;
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  for (let i = 0; i + 1 < n; i++) {
    const p0 = pts[i], p1 = pts[i + 1], d = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), L = d * tension, m0 = tan(i), m1 = tan(i + 1);
    const pieces = Math.max(1, Math.ceil(d / step - 1e-9));
    for (let k = 0; k < pieces; k++) {
      const t = k / pieces, t2 = t * t, t3 = t2 * t, h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      out.push([h00 * p0[0] + h10 * m0[0] * L + h01 * p1[0] + h11 * m1[0] * L, h00 * p0[1] + h10 * m0[1] * L + h01 * p1[1] + h11 * m1[1] * L]);
    }
  }
  out.push(pts[n - 1]);
  return out;
}
/** The stroll path's spline, and the fork north of the lagoon's east landing peeling off it tangentially toward the abutment. */
const GARDEN_MAIN = openSpline(GARDEN_PATH_KNOTS, 1.8);
const GARDEN_FORK = (() => {
  const k = GARDEN_MAIN.reduce((best, p, i) => Math.hypot(p[0] + 135.3, p[1] - 87.5) < Math.hypot(GARDEN_MAIN[best][0] + 135.3, GARDEN_MAIN[best][1] - 87.5) ? i : best, 0);
  const a = GARDEN_MAIN[k], b = GARDEN_MAIN[k - 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return openSpline([a, [-133.4, 95], [-129, 103], [-120, 111], [-111.5, 112.6]], 1.8, [(b[0] - a[0]) / l, (b[1] - a[1]) / l]);
})();
/**
 * The winding pale-gravel stroll path on the lawn (2.5 m): from the koi footbridge's west landing round the south
 * shore past the water pavilion to its east landing, and its fork on to the foot of the abutment flight (~1.8 m stations).
 */
export const GARDEN_PATHS: Vec2[][] = [GARDEN_MAIN, GARDEN_FORK];
const GRAVEL = "#d3c9ae", PATH_WIDTH = 2.2;

/** Nearest point of an open polyline to q. */
function nearestOn(q: Vec2, poly: Vec2[]): { p: Vec2; d: number } {
  let best = { p: poly[0], d: Infinity };
  for (let i = 0; i + 1 < poly.length; i++) {
    const [ax, az] = poly[i], [bx, bz] = poly[i + 1], ex = bx - ax, ez = bz - az;
    const u = clamp01(((q[0] - ax) * ex + (q[1] - az) * ez) / (ex * ex + ez * ez || 1)), p: Vec2 = [ax + u * ex, az + u * ez];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < best.d) best = { p, d };
  }
  return best;
}
/**
 * Drape the gravel paths on the bare lawn (spline stations, a mitred strip); a station off bare lawn breaks the strip.
 * The fork's strip is blended into the main path: its corners inside the main strip slide out to the main strip's edge
 * (so the two never overlap and the crotch closes cleanly), and quads that collapse there are dropped.
 */
function gardenPaths(m: Mesher, g: Ground) {
  m.begin(0, "terrain");
  const half = PATH_WIDTH / 2;
  for (const [k, pts] of GARDEN_PATHS.entries()) {
    const blend = (q: Vec2): Vec2 => {
      if (!k) return q;
      const { p, d } = nearestOn(q, GARDEN_MAIN);
      return d >= half ? q : d < 1e-6 ? q : [p[0] + (q[0] - p[0]) / d * (half + 0.01), p[1] + (q[1] - p[1]) / d * (half + 0.01)];
    };
    const side = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = -(b[1] - a[1]) / l * half, nz = (b[0] - a[0]) / l * half, y = Math.max(g.bare(p[0] - nx, p[1] - nz), g.bare(p[0] + nx, p[1] + nz));
      const L = blend([p[0] - nx, p[1] - nz]), R = blend([p[0] + nx, p[1] + nz]);
      return { l: [L[0], y + 0.22, L[1]] as Vec3, r: [R[0], y + 0.22, R[1]] as Vec3, ok: Math.abs(y - LAWN) < 0.4 };
    });
    const area = (a: Vec3, b: Vec3, c: Vec3) => Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0])) / 2;
    for (let i = 1; i < side.length; i++) {
      const A = side[i - 1], B = side[i];
      if (!A.ok || !B.ok || area(A.l, A.r, B.r) + area(A.l, B.r, B.l) < 0.05) continue;
      m.quad(A.l, A.r, B.r, B.l, (i >> 2) % 3 ? GRAVEL : P.paving, [0, 1, 0]);
    }
  }
}

/** Low-frequency moss / lawn / earth patches (never facet-by-facet). */
const patch = (x: number, z: number) => Math.sin(x * 0.11 + 1.3 * Math.sin(z * 0.07)) + Math.sin(z * 0.13 - 0.8 * Math.sin(x * 0.05));
const sward = (_i: number, x: number, z: number) => { const v = patch(x, z); return v > 0.7 ? P.moss : v < -0.9 ? P.mossDeep : P.lawn; };
function segDist([px, pz]: Vec2, poly: Vec2[]) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % poly.length], ex = bx - ax, ez = bz - az;
    const u = clamp01(((px - ax) * ex + (pz - az) * ez) / (ex * ex + ez * ez || 1));
    best = Math.min(best, Math.hypot(px - ax - u * ex, pz - az - u * ez));
  }
  return best;
}

/**
 * A terrace or crag: walls from a buried foot ring (`lo`) up to its lip (two courses split at `split`; the foot and lip
 * rings may differ for overhangs), and a flat cap at each lip vertex's own height.
 */
function tier(m: Mesher, foot: Vec2[], lip: Vec2[], top: number[], lo: number, split: number,
  course: (a: Vec2, b: Vec2) => [string, string], cap: Color3, coping?: (a: Vec2, b: Vec2) => string | null) {
  tierDraw(m, tierPlan(foot, lip, top, lo, { coping }), split, course, coping, ring => m.cap(ring, cap));
}

/** A planned terrace: resampled, positively oriented foot / lip rings, lip heights, per-vertex foot level and batter. */
interface TierPlan {
  F: Vec2[]; L: Vec2[]; Y: number[]; lo: number[];
  /** outward unit normal at each lip vertex, and how far (m) the wall's foot stands out at the visible base */
  nrm: Vec2[]; batter: number[]; base: number;
  /** whether the run from lip vertex i to i + 1 is dressed (coped ashlar) rather than natural basalt */
  dressed: boolean[];
}
interface TierOpts {
  /** spline station pitch (m); none: the authored stations */
  step?: number;
  /** leading stations that are natural cliff (overhanging foot of their own; never battered or sunk) */
  arc?: number;
  /** batter (m out at `base`) of dressed and of natural rim walls */
  batter?: [dressed: number, natural: number];
  /** the visible foot level (the ground the wall stands on) */
  base?: number;
  /** rim walls sink this far below `lo`, into a rolling cap below */
  sink?: number;
  coping?: ((a: Vec2, b: Vec2) => string | null) | undefined;
}
function tierPlan(foot: Vec2[], lip: Vec2[], top: number[], lo: number, o: TierOpts = {}): TierPlan {
  const arcN = o.arc ?? 0, arcFlag: number[] = lip.map((_, i) => i < arcN ? 1 : 0);
  let F = foot, L = lip, Y = top, A = arcFlag;
  if (o.step) ({ rings: [F, L], attrs: [Y, A] } = splineRings([F, L], o.step, [Y, A]));
  if (signedArea(L) < 0) { F = [...F].reverse(); L = [...L].reverse(); Y = [...Y].reverse(); A = [...A].reverse(); }
  const n = L.length, base = o.base ?? lo;
  const nrm = L.map((_, i): Vec2 => {
    const a = L[(i - 1 + n) % n], b = L[(i + 1) % n], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    return [dz / l, -dx / l];
  });
  const dressed = (i: number) => !!o.coping?.(L[i], L[(i + 1) % n]);
  const batter = L.map((_, i) => {
    if (!o.batter) return 0;
    const [d, nat] = o.batter, w = dressed(i) || dressed((i - 1 + n) % n) ? d : nat;
    // 0.6-1.1 m of organic variation along a dressed run
    return (1 - A[i]) * w * (1 + 0.18 * Math.sin(L[i][0] * 0.31 + L[i][1] * 0.17));
  });
  const lows = A.map(a => lerp(lo - (o.sink ?? 0), lo, a));
  // the battered foot: out along the normal, on the line through the lip and the base offset
  const feet = F.map((f, i): Vec2 => {
    if (!batter[i]) return f;
    const k = batter[i] * (Y[i] - lows[i]) / Math.max(0.5, Y[i] - base);
    return [f[0] + nrm[i][0] * k, f[1] + nrm[i][1] * k];
  });
  return { F: feet, L, Y, lo: lows, nrm, batter, base, dressed: L.map((_, i) => dressed(i)) };
}

/**
 * Walls from each vertex's buried foot up to its lip (two courses split at `split`; the foot and lip rings may differ
 * for overhangs and batters) and the cap. A dressed run (`coping` gives it a pigment) ends in a beveled moss shoulder
 * under a projecting limestone coping curb (ornament: carved stone, never in the BVH).
 */
function tierDraw(m: Mesher, t: TierPlan, split: number, course: (a: Vec2, b: Vec2) => [string, string],
  coping: ((a: Vec2, b: Vec2) => string | null) | undefined, capper: (ring: Vec3[]) => void, ornamentCurb = false,
  gap: (p: Vec2) => boolean = () => false) {
  const { F, L, Y, lo, nrm } = t, n = L.length, id = m.id, cell = m.cell, kind = m.kind, smoothOn = m.smooth;
  const at = (i: number, y: number): Vec3 => {
    const f = (y - lo[i]) / (Y[i] - lo[i]);
    return [lerp(F[i][0], L[i][0], f), y, lerp(F[i][1], L[i][1], f)];
  };
  const out = (i: number, d: number, y: number): Vec3 => [L[i][0] + nrm[i][0] * d, y, L[i][1] + nrm[i][1] * d];
  const curbs: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, [lower, upper] = course(L[i], L[j]), cop = coping?.(L[i], L[j]);
    if (cop && ornamentCurb) {
      // battered ashlar body, then the moss shoulder beveling back under the curb
      const yi = Y[i] - 0.95, yj = Y[j] - 0.95;
      m.quad(at(i, lo[i]), at(i, split), at(j, split), at(j, lo[j]), lower);
      m.quad(at(i, split), at(i, yi), at(j, yj), at(j, split), upper);
      m.quad(at(i, yi), out(i, 0.06, Y[i] - 0.45), out(j, 0.06, Y[j] - 0.45), at(j, yj), P.mossDeep);
      curbs.push(i);
      continue;
    }
    // a dressed limestone curb: the top 0.5 m of the wall in a lighter coping course
    const yi = cop ? Y[i] - 0.5 : Y[i], yj = cop ? Y[j] - 0.5 : Y[j];
    if (cop) m.quad(at(i, yi), at(i, Y[i]), at(j, Y[j]), at(j, yj), cop);
    if (lower === upper) { m.quad(at(i, lo[i]), at(i, yi), at(j, yj), at(j, lo[j]), upper); continue; }
    m.quad(at(i, lo[i]), at(i, split), at(j, split), at(j, lo[j]), lower);
    m.quad(at(i, split), at(i, yi), at(j, yj), at(j, split), upper);
  }
  capper(L.map((p, i) => v3(p, Y[i])));
  if (!curbs.length) return;
  // the projecting coping curb: soffit, face, top (lapping 0.22 m onto the cap) and back, warm limestone; it stops
  // short of every `gap` (a flight's landing) and each run ends in a dressed end stone (its profile capped)
  m.begin(cell, "ornament");
  const runs = new Map<number, Array<[number, number]>>();
  for (const i of curbs) {
    const j = (i + 1) % n, keep: Array<[number, number]> = [], S = 32;
    let start = -1;
    for (let k = 0; k <= S; k++) {
      const u = k / S, open = !gap([lerp(L[i][0], L[j][0], u), lerp(L[i][1], L[j][1], u)]);
      if (open && start < 0) start = u;
      if ((!open || k === S) && start >= 0) {
        const end = open ? 1 : (k - 0.5) / S;
        if (end - start > 0.04) keep.push([start > 0 ? start - 0.5 / S : 0, end]);
        start = -1;
      }
    }
    runs.set(i, keep);
  }
  for (const [i, keep] of runs) {
    const j = (i + 1) % n, c = coping!(L[i], L[j])!;
    const nr = (u: number): Vec2 => { const x = lerp(nrm[i][0], nrm[j][0], u), z = lerp(nrm[i][1], nrm[j][1], u), l = Math.hypot(x, z) || 1; return [x / l, z / l]; };
    const O = (u: number, d: number, dy: number): Vec3 => {
      const q = nr(u);
      return [lerp(L[i][0], L[j][0], u) + q[0] * d, lerp(Y[i], Y[j], u) + dy, lerp(L[i][1], L[j][1], u) + q[1] * d];
    };
    const tng: Vec3 = [L[j][0] - L[i][0], 0, L[j][1] - L[i][1]];
    const profile = (u: number) => [O(u, 0.04, -0.45), O(u, 0.3, -0.45), O(u, 0.3, 0.07), O(u, -0.22, 0.07), O(u, -0.22, -0.02)];
    const cap = (u: number, sign: number) => {
      const q = profile(u), hint: Vec3 = [tng[0] * sign, 0, tng[2] * sign];
      for (let k = 1; k + 1 < q.length; k++) m.triH(q[0], q[k], q[k + 1], P.limeShade, hint);
    };
    const prev = runs.get((i - 1 + n) % n), next = runs.get(j);
    for (const [u0, u1] of keep) {
      const nu = nr((u0 + u1) / 2), face: Vec3 = [nu[0], 0, nu[1]];
      m.quad(O(u0, 0.04, -0.45), O(u1, 0.04, -0.45), O(u1, 0.3, -0.45), O(u0, 0.3, -0.45), P.limeShade, [0, -1, 0]);
      m.quad(O(u0, 0.3, -0.45), O(u1, 0.3, -0.45), O(u1, 0.3, 0.07), O(u0, 0.3, 0.07), c, face);
      m.quad(O(u0, 0.3, 0.07), O(u1, 0.3, 0.07), O(u1, -0.22, 0.07), O(u0, -0.22, 0.07), c === P.lime ? P.paving : c, [0, 1, 0]);
      m.quad(O(u0, -0.22, -0.02), O(u1, -0.22, -0.02), O(u1, -0.22, 0.07), O(u0, -0.22, 0.07), P.limeShade, [-face[0], 0, -face[2]]);
      // run ends: where the run starts or stops inside this segment, or the neighbouring segment carries no curb there
      if (u0 > 0 || !prev?.some(([, e]) => e >= 1)) cap(u0, -1);
      if (u1 < 1 || !next?.some(([b]) => b <= 0)) cap(u1, 1);
    }
  }
  m.begin(cell, kind).smoothed(smoothOn);
  m.id = id;
}

/**
 * The Stroll Garden: asymmetric curving garden cliffs and mossy stone terraces (2.5 -> 6 -> 11 -> 15 m) wrapping the
 * Koi Lagoon's north under rugged basalt overhangs; the second terrace's lip drops a rock-shelf notch into the lagoon
 * (waterfalls[0]); suhama sand beaches, a curved cedar footbridge and a waterside viewing pavilion to the south.
 */
/** Outer islands: waterline spline pitch (m), and how many waterline stations each inland ring station spans. */
export const OUTER_STEP = 4.4, OUTER_STRIDE = 3;
/** Station pitch (m) of the spline-resampled Stroll Garden coast and terrace rims. */
export const GARDEN_STEP = 4.2;
/** Lawn Steiner pitch (m) and the rolling mounds' amplitude (m) per ground: lawn, first, second terrace, summit. */
export const LAWN_PITCH = 5.6;
const ROLL_AMP = [0.62, 0.52, 0.46, 0.36];
/** The visible lawn's stations stand this far over the rim height (the flat collision core lies LAWN_LIFT + 5 cm under it). */
const LAWN_LIFT = 0.06;
/** Continuous sward: lawn green easing into moss and deep moss by the low-frequency patches, swales a shade mossier. */
const swardAt = (x: number, z: number, lift = 0) => {
  const v = patch(x, z);
  const c = v > 0 ? mixHex(P.lawn, P.moss, smooth((v - 0.25) / 0.75)) : mixHex(P.lawn, P.mossDeep, smooth((-v - 0.45) / 0.75));
  return lift < -0.02 ? mixHex(c, P.mossDeep, clamp01(-lift / 0.35)) : lift > 0.3 ? mixHex(c, P.moss, clamp01((lift - 0.3) / 0.5) * 0.5) : c;
};
/** The garden's stone flights: [top, dir, width, steps, tread, lower ground, upper ground]. */
const GARDEN_FLIGHTS: Array<[Vec2, Vec2, number, number, number, number, number]> = [
  [[-204, 80.4], [0, 1], 3.6, 4, 1.05, 0, 1], [[-194, 65.6], [0.124, 0.992], 3.5, 5, 1.1, 1, 2], [[-168.8, 50.3], [0.956, -0.294], 3.1, 4, 1, 2, 3],
];
/** The ishi boulders and the plunge rocks either side of the fall: [x, z, radius, height]. */
const GARDEN_BOULDERS: Array<[number, number, number, number]> = [[-165.5, 68.6, 1.8, 2.2], [-154.8, 68.9, 1.5, 1.6], [-198, 106, 2.2, 2.4],
  [-122, 104, 1.8, 2], [-176, 112, 1.6, 1.7]];

/** P4-02 the waterfall's iwakura shoulders: centre offset (m) either side of the sheet's axis, and slab size (m). */
export const FALL_SHOULDER = { dx: 3.4, size: 1.45 };

/** What the Stroll Garden leaves for the dressing passes: its tiers, lawn ring and lagoon bank. */
export interface GardenPlan { tiers: TierPlan[]; lawn: Vec2[]; bank: Vec2[]; clear: (x: number, z: number, walls?: boolean) => number }

/**
 * The Stroll Garden: asymmetric curving garden cliffs and mossy stone terraces (2.5 -> 6 -> 11 -> 15 m) wrapping the
 * Koi Lagoon's north under rugged basalt overhangs; the second terrace's lip drops a rock-shelf notch into the lagoon
 * (waterfalls[0]); suhama sand beaches, a curved cedar footbridge and a waterside viewing pavilion to the south.
 * Coast and rims are spline-resampled to ~4 m stations with smooth normals; dressed rims are battered ishigaki walls
 * (0.6-1.1 m out at the foot) with a moss shoulder under a projecting limestone coping; every lawn is a subdivided
 * Steiner cap rolling in gentle mounds and swales that fade to its rims, paths, stairs, lamps and stones.
 */
function strollGarden(m: Mesher, w: World): GardenPlan {
  const island = w.islands.find(i => i.id === "stroll-garden")!, c = KOI_C;
  const coast = spline(byAngle(island.land[0].outer, c), GARDEN_STEP);
  m.begin(0, "terrain").smoothed();
  // suhama coves: pale sand beaches stepping up to the lawn
  const r = rings(c, coast, koiR, [
    { f: 0, y: (t) => 0.45 + 0.2 * Math.sin(3 * t + 0.6) * Math.sin(7 * t + 1.9) },
    { f: 0.12, y: () => LAWN },
  ], 7);
  // the drowned skirt and the beach are the visible skin (relief): the collision core starts at the lawn
  m.as("relief").band(skirt(c, coast, 2.5, -4), r[0], P.sandWet);
  const beach = (_i: number, x: number, z: number) => patch(x, z) > 0.4 ? P.sandWet : P.sand;
  m.band(r[0], r[1], beach);
  // the solid shore: the beach's own quads under it, meeting the lawn's flat core (LAWN_LIFT + 5 cm under the rim)
  const sunk = (ring: Vec3[]) => ring.map((p): Vec3 => [p[0], p[1] - LAWN_LIFT - 0.05, p[2]]);
  m.as("terrain").band(sunk(r[0]), sunk(r[1]), beach);
  // the Koi Lagoon bank (a hole in the coast: sea water at 0 m): rock shelf north, sand beach south
  const koi = (scale: (t: number) => number, y: number) => Array.from({ length: KOI_SEGMENTS }, (_, i): Vec3 => {
    const t = -Math.PI + (i + 0.5) * 2 * Math.PI / KOI_SEGMENTS;
    return v3(koiAt(t, scale(t)), y);
  });
  const bankTop = koi(bankScale, LAWN), edge = koi(() => 1, 0.3), under = koi(() => 0.88, -2.5);
  // the stepped stone basin rim: two dressed courses round the lagoon (natural basalt under the north cliffs), the
  // tread feathered per vertex into moss and pale gravel shelves
  const mid = (t: number) => lerp(1, bankScale(t), 0.45), riser = koi(() => 1, 1.4), tread = koi(mid, 1.4), upper = koi(mid, LAWN);
  const northAt = (p: Vec3) => (p[2] - c[1]) / 12 < -0.3;
  const shelf = (p: Vec3) => {
    const v = patch(p[0] * 1.7, p[2] * 1.7);
    return northAt(p) ? (v > 0.2 ? mixHex(BAS.lit, P.mossDeep, 0.6) : BAS.lit) : v > 0.5 ? P.moss : v < -0.6 ? GRAVEL : mixHex(P.lime, GRAVEL, 0.5);
  };
  const bandV = (lo: Vec3[], hi: Vec3[], col: (p: Vec3) => string) => {
    for (let i = 0; i < lo.length; i++) {
      const j = (i + 1) % lo.length;
      m.tri(lo[i], hi[j], hi[i], [col(lo[i]), col(hi[j]), col(hi[i])]);
      m.tri(lo[i], lo[j], hi[j], [col(lo[i]), col(lo[j]), col(hi[j])]);
    }
  };
  // (the low rim is skin: relief, out of the BVH)
  m.as("relief").smoothed(false);
  const northSeg = (i: number) => Math.sin(-Math.PI + (i + 1) * 2 * Math.PI / KOI_SEGMENTS) < -0.3;
  m.band(edge, riser, i => northSeg(i) ? BAS.mid : P.limeShade, true);
  bandV(riser, tread, shelf);
  m.band(tread, upper, i => northSeg(i) ? BAS.mid : P.ashlar, true);
  bandV(upper, bankTop, p => northAt(p) ? BAS.lit : patch(p[0], p[2]) > 0.3 ? mixHex(P.paving, P.moss, 0.55) : P.paving);
  m.smoothed().band(under, edge, P.sandWet, true);
  // its solid core: the same two courses 10 cm lower, their faces set ~0.6% of the radius back into the bank, so
  // picking and the camera meet the rim from the water's edge up (never the lagoon floor)
  m.as("terrain").smoothed(false);
  const back = () => 1.006, cE = koi(back, 0.2), cR = koi(back, 1.3), cT = koi(t => mid(t) + 0.006, 1.3), cU = koi(t => mid(t) + 0.006, LAWN - 0.11);
  m.band(cE, cR, BAS.mid, true);
  bandV(cR, cT, () => BAS.lit);
  m.band(cT, cU, BAS.mid, true);
  bandV(cU, sunk(bankTop), () => P.paving);
  m.smoothed();

  // the terraces: T1 crescent, T2 ridges, T3 summit crag; the north arc is one rugged cliff from the lagoon to 11 m
  const near = (a: Vec2, b: Vec2, d: number) => {
    const q: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], t = Math.atan2(q[1] - c[1], q[0] - c[0]);
    return segDist(q, island.land[0].outer) < d || Math.hypot(q[0] - c[0], q[1] - c[1]) < koiR(t) * 1.45;
  };
  const arc = (y: number, from = 0, to = GARDEN_ARC.length - 1) =>
    Array.from({ length: to - from + 1 }, (_, k) => arcAt(from + k, y));
  const curb = (a: Vec2, b: Vec2) => near(a, b, 10) ? null : P.lime;
  const t2Lip = [...arc(T2, 3, 7), ...T2_RIM];
  const plans = [
    tierPlan([...arc(-3), ...T1_RIM], [...arc(T1), ...T1_RIM], [...arc(T1), ...T1_RIM].map(() => T1), -3,
      { step: GARDEN_STEP, arc: GARDEN_ARC.length, batter: [0.85, 0], base: LAWN, coping: curb }),
    // the waterfall notch: the lip dips 0.4 m where the stream leaves the second terrace
    tierPlan([...arc(T1, 3, 7), ...T2_RIM], t2Lip, t2Lip.map((_, i) => i === FALL_STATION - 3 ? GARDEN_FALL.top[1] : T2), T1,
      { step: GARDEN_STEP, arc: 5, batter: [0.8, 0.3], base: T1, sink: 0.7, coping: curb }),
    tierPlan(T3_RIM, T3_RIM, T3_RIM.map(() => T3), T2, { step: GARDEN_STEP, batter: [0.6, 0.6], base: T2, sink: 0.7 }),
  ];

  // what the rolling lawns keep level against: rims, wall feet, beach, bank, paths, stairs, lamps, stones, the pavilion
  const lawnRing = r[1].map((p): Vec2 => [p[0], p[2]]), bank = bankTop.map((p): Vec2 => [p[0], p[2]]);
  const flightRects = GARDEN_FLIGHTS.map(([top, dir, wd, n, tr]) => strip(top, [top[0] + dir[0] * n * tr, top[1] + dir[1] * n * tr], wd + 2.4).outer);
  const bridgeStair = strip(GARDEN_BRIDGE_STAIR.foot, [GARDEN_BRIDGE_STAIR.foot[0] + 16 * GARDEN_BRIDGE_STAIR.dir[0], GARDEN_BRIDGE_STAIR.foot[1] + 16 * GARDEN_BRIDGE_STAIR.dir[1]], 5).outer;
  const rects = [...GARDEN_STAIRS, ...flightRects, bridgeStair];
  const spots: Vec3[] = [
    ...GARDEN_LAMPS.map(([x, , z]): Vec3 => [x, z, 1.8]), ...GARDEN_BOULDERS.map(([x, z, rr]): Vec3 => [x, z, rr + 1.2]),
    [SUMMIT_OUTCROP.c[0], SUMMIT_OUTCROP.c[1], SUMMIT_OUTCROP.clear], [PAVILION[0], PAVILION[1], 6], [GARDEN_FALL.top[0], GARDEN_FALL.top[2], 6.5],
  ];
  const clear = (x: number, z: number, walls = true) => {
    const q: Vec2 = [x, z];
    let d = walls ? Math.min(lineDist(q, lawnRing), lineDist(q, bank)) : Infinity;
    if (walls) for (const t of plans) d = Math.min(d, lineDist(q, t.L) - 1.3);
    for (const path of GARDEN_PATHS) d = Math.min(d, lineDist(q, path, false) - PATH_WIDTH / 2 - 0.6);
    for (const rc of rects) d = Math.min(d, inside(rc, q) ? 0 : lineDist(q, rc));
    for (const [sx, sz, sr] of spots) d = Math.min(d, Math.hypot(x - sx, z - sz) - sr);
    return Math.max(0, d);
  };
  // rolling mounds over the swales between them (never below the hidden flat core), faded level at every edge
  const rollAt = (amp: number) => (x: number, z: number) => LAWN_LIFT + amp * (0.5 + 0.5 * roll(x, z, 2.1)) * smooth((clear(x, z) - 0.8) / 7);
  /**
   * A cap in two layers: the flat collision core (terrain, BVH) LAWN_LIFT below the rim, and over it the visible rolling
   * Steiner lawn (relief: out of the BVH), whose stations rise LAWN_LIFT plus the mounds over the rim height.
   */
  const capTwice = (ring: Vec3[], holes: Vec3[][], open: (x: number, z: number) => boolean, ground: number, amp: number, tone: (x: number, z: number, y: number) => string) => {
    const down = (r: Vec3[]) => r.map((p): Vec3 => [p[0], p[1] - LAWN_LIFT - 0.05, p[2]]);
    m.as("terrain").cap(down(ring), (_i, x, z) => tone(x, z, ground), holes.map(down));
    m.as("relief").lawn(ring, holes, LAWN_PITCH, open, (x, z) => ground + rollAt(amp)(x, z), tone);
    m.as("terrain");
  };
  // the lawn: one rolling cap round the lagoon (its stations only where no terrace stands over it)
  m.begin(0, "terrain").smoothed();
  capTwice(r[1], [bankTop], (x, z) => !inside(plans[0].L, [x, z]), LAWN, ROLL_AMP[0], (x, z, y) => swardAt(x, z, y - LAWN - LAWN_LIFT - 0.25));
  const tierCourses = [
    (a: Vec2, b: Vec2): [string, string] => near(a, b, 10) ? [BAS.deep, BAS.mid] : [P.ashlarDeep, P.ashlar],
    (a: Vec2, b: Vec2): [string, string] => near(a, b, 10) ? [BAS.mid, BAS.lit] : [P.ashlar, P.limeShade],
    (): [string, string] => [BAS.mid, BAS.lit],
  ];
  const splits = [LAWN + 0.2, T1 + 2.4, T2 + 2];
  // the flights' landings (treads and both cheeks, a little beyond the top step): no coping curb runs across them
  const landings = GARDEN_FLIGHTS.map(([top, dir, wd, n, tr]) => strip([top[0] - dir[0] * 1.6, top[1] - dir[1] * 1.6],
    [top[0] + dir[0] * n * tr, top[1] + dir[1] * n * tr], wd + 1.7).outer);
  for (const [k, t] of plans.entries()) {
    const ground = [T1, T2, T3][k], above = plans[k + 1]?.L;
    m.begin(0, "terrain").smoothed();
    tierDraw(m, t, splits[k], tierCourses[k], k < 2 ? curb : undefined, ring =>
      capTwice(ring, [], (x, z) => !above || !inside(above, [x, z]), ground, ROLL_AMP[k + 1],
        (x, z, y) => k === 2 ? mixHex(swardAt(x, z, y - ground - LAWN_LIFT - 0.2), P.mossDeep, 0.35) : swardAt(x, z, y - ground - LAWN_LIFT - 0.22)), true,
      q => landings.some(r => inside(r, q)));
  }

  // the plunge rocks either side of the fall (P4-02: stratified mossy-basalt iwakura standing out of the pool), and ishi
  // boulders set in the lawn
  for (const [k, [x, z, rr, ht]] of GARDEN_BOULDERS.entries()) {
    const plunge = x > -170 && x < -150 && z < 70;
    if (plunge) {
      iwakura(m, 0, [x, z], 0.3, rr, Math.PI / 2 + 0.4 * Math.sign(x - GARDEN_FALL.top[0]), 23 + 3.1 * k, 3, false);
      continue;
    }
    m.begin(0, "ornament");
    const y0 = LAWN - 0.3;
    const lo = Array.from({ length: 5 }, (_, i): Vec3 => {
      const a = i * 1.2566 + k, q = rr * (1 + 0.2 * noise(81 + k, i));
      return [x + q * Math.cos(a), y0, z + q * 0.8 * Math.sin(a)];
    });
    const hi = lo.map((p, i): Vec3 => [lerp(p[0], x, 0.45), y0 + 0.3 + ht * (0.8 + 0.2 * noise(91 + k, i)), lerp(p[2], z, 0.45)]);
    m.band(lo, hi, BAS.deep);
    m.cap(hi, BAS.lit);
  }

  // the summit outcrop: three stepped, irregular stones (two dark basalt courses, a pale limestone cap stone)
  for (const [k, [ox, oz, rr, lo, hi, side, top]] of ([
    [0, 0, 3.4, T3 - 0.4, T3 + 1.3, BAS.mid, BAS.lit], [-0.9, 0.5, 2.3, T3 + 1.1, T3 + 2.7, BAS.deep, BAS.lit],
    [0.5, -0.2, 1.3, T3 + 2.5, T3 + 3.6, P.limeShade, P.lime],
  ] as Array<[number, number, number, number, number, string, string]>).entries()) {
    m.begin(0, "ornament");
    const [x, z] = [SUMMIT_OUTCROP.c[0] + ox, SUMMIT_OUTCROP.c[1] + oz];
    const ring = Array.from({ length: 6 }, (_, i): Vec2 => {
      const a = i * Math.PI / 3 + 0.4 * k, q = rr * (1 + 0.18 * noise(121 + k, i));
      return [x + q * Math.cos(a), z + q * 0.78 * Math.sin(a)];
    });
    const base = ring.map(p => v3(p, lo)), crown = ring.map((p, i) => v3([lerp(p[0], x, 0.22), lerp(p[1], z, 0.22)], hi + 0.25 * noise(131 + k, i)));
    m.band(base, crown, side);
    m.cap(crown, top);
  }

  // stone flights between the tiers: lawn -> T1 (west), T1 -> T2 (north-west), T2 -> summit (east face): wide, subtly
  // varied treads between sloping stone cheeks
  const grounds = [LAWN, T1, T2, T3];
  for (const [k, [top, dir, wd, n, tr, g0, g1]] of GARDEN_FLIGHTS.entries()) {
    m.begin(0, "arch");
    flight(m, top, dir, wd, n, (grounds[g1] - grounds[g0]) / n, tr, grounds[g0] - 0.2, 61 + k);
    cheeks(m, top, dir, wd, n * tr, grounds[g1] - 0.05, grounds[g0] + 0.15);
  }

  // the carved dark-basalt waterfall ledge: a sill flush with the notch behind the sheet (its iwakura shoulders are
  // seated with the other outcrops, `placeIwakura`)
  m.begin(0, "arch");
  const [fx, fy, fz] = GARDEN_FALL.top;
  m.box([fx, fz - 0.9], 0, 4.4, 1.8, fy - 0.9, fy, BAS.deep, REEF.shaft);
  // the stone flight from the lawn up the Heptastadion's west abutment
  stair(m, GARDEN_BRIDGE_STAIR.foot, GARDEN_BRIDGE_STAIR.dir, 3.2, 12, (12 - LAWN) / 12, 1.3, LAWN - 0.2, 67);
  cheeks(m, [GARDEN_BRIDGE_STAIR.foot[0] + 12 * 1.3 * GARDEN_BRIDGE_STAIR.dir[0], GARDEN_BRIDGE_STAIR.foot[1] + 12 * 1.3 * GARDEN_BRIDGE_STAIR.dir[1]],
    [-GARDEN_BRIDGE_STAIR.dir[0], -GARDEN_BRIDGE_STAIR.dir[1]], 3.2, 12 * 1.3, 11.8, LAWN + 0.15);

  // the waterside cedar viewing pavilion, on piles over the south-east bank, facing the lagoon
  m.begin(0, "arch");
  pavilion(m, PAVILION, Math.atan2(c[0] - PAVILION[0], c[1] - PAVILION[1]), LAWN + 0.6, 6.4, -1.2, true);
  return { tiers: plans, lawn: lawnRing, bank, clear };
}

/**
 * Iwakura: a stratified outcrop of 2-3 split slabs stepping up and back (after `slab()` in world/garden/grove.ts): each
 * slab a sunk foot, a weathered belt and a domed cap, the strata low and parallel, dark basalt under a limestone or
 * mossy crown. Ornament: carved stone with zero BVH cost.
 */
/** Plan facets per iwakura slab (P4-02: six, funding the garden's grouped stones and shoulders within the west cell). */
export const IWAKURA_FACETS = 6;
function iwakura(m: Mesher, cell: number, [x, z]: Vec2, y: number, size: number, yaw: number, seed: number, tiers = 3, warm = true) {
  m.begin(cell, "ornament").smoothed();
  const dx = Math.cos(yaw), dz = Math.sin(yaw);
  let top = y;
  for (let t = 0; t < tiers; t++) {
    const w = size * (1 - 0.24 * t), d = size * 0.64 * (1 - 0.2 * t), h = size * (0.4 - 0.07 * t), sd = seed + 7.3 * t;
    const cx = x - dx * size * 0.24 * t + dz * size * 0.08 * Math.sin(sd), cz = z - dz * size * 0.24 * t - dx * size * 0.08 * Math.sin(sd);
    top += h * (t ? 0.82 : 0.7);
    const n = IWAKURA_FACETS, foot: Vec3[] = [], belt: Vec3[] = [], cap: Vec3[] = [];
    for (let i = 0; i < n; i++) {
      const a = (i + 0.25 * Math.sin(sd + i)) * 2 * Math.PI / n;
      const u = w * Math.cos(a) * (0.92 + 0.14 * Math.sin(7 * a + sd)), v = d * Math.sin(a) * (0.92 + 0.12 * Math.cos(3 * a - sd));
      const pt = (r: number, rise: number): Vec3 => [cx + (dx * u - dz * v) * r, top + rise, cz + (dz * u + dx * v) * r];
      foot.push(pt(0.88, -h - 0.4));
      belt.push(pt(1, -h * (0.35 + 0.17 * Math.sin(sd + i * 1.7))));
      cap.push(pt(0.7 + 0.12 * Math.sin(sd - i), -h * 0.11 * Math.cos(a)));
    }
    const last = t === tiers - 1, mossy = patch(cx * 3, cz * 3) > 0.2;
    m.band(foot, belt, t ? BAS.mid : BAS.deep);
    m.band(belt, cap, last && warm ? P.limeShade : t ? BAS.lit : BAS.mid);
    m.cap(cap, last && warm ? (mossy ? P.mossStone : P.lime) : mossy ? P.mossDeep : BAS.lit);
  }
}

/**
 * Seat the iwakura outcrops on the visible ground: the Stroll Garden's terrace corners, the flights' cheeks, the
 * waterfall's flanks and the Koi Lagoon's north bank, and a pair on every outer island's headland. Returns their seats
 * (planting keep-outs) and contact discs (the AO bake's short-range shade).
 */
function placeIwakura(m: Mesher, g: Ground, w: World, garden: GardenPlan, harbours: ReturnType<typeof marinas>, built: (q: Vec2) => boolean) {
  const out: Array<{ p: Vec2; r: number }> = [];
  let seed = 3;
  const put = (cell: number, p: Vec2, size: number, yaw: number, tiers: number, warm: boolean, ground: (y: number) => boolean, tol = 0.6) => {
    const y = g.skin(p[0], p[1]);
    if (!Number.isFinite(y) || !ground(y) || out.some(o => Math.hypot(o.p[0] - p[0], o.p[1] - p[1]) < o.r + size + 1)) return false;
    // a stone may lean into rising ground (a wall foot, a bank) but must not overhang a drop: the slab's sunk foot
    // covers up to `tol` of fall across it
    const ys = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([u, t]) => g.skin(p[0] + u * size, p[1] + t * size));
    if (ys.some(v => !Number.isFinite(v) || y - v > tol)) return false;
    iwakura(m, cell, p, Math.min(y, ...ys.filter(v => v < y + 0.5)) - 0.05, size, yaw, seed += 1.37, tiers, warm);
    out.push({ p, r: size });
    return true;
  };
  const free = (p: Vec2, r: number) => garden.clear(p[0], p[1], false) > r + 0.4;
  // terrace corners: the sharpest turns of each rim, just off the battered foot on the ground below
  const grounds = [LAWN, T1, T2];
  for (const [k, t] of garden.tiers.entries()) {
    const n = t.L.length, turn = (i: number) => {
      const a = t.L[(i - 2 + n) % n], b = t.L[i], c = t.L[(i + 2) % n];
      const u = Math.atan2(b[1] - a[1], b[0] - a[0]), v = Math.atan2(c[1] - b[1], c[0] - b[0]);
      return Math.abs(Math.atan2(Math.sin(v - u), Math.cos(v - u)));
    };
    const corners = t.L.map((_, i) => i).filter(i => t.batter[i] > 0 && turn(i) > 0.45).sort((a, b) => turn(b) - turn(a));
    let placed = 0;
    const used: Vec2[] = [];
    for (const i of corners) {
      if (placed >= 4) break;
      if (used.some(u => Math.hypot(u[0] - t.L[i][0], u[1] - t.L[i][1]) < 16)) continue;
      const size = 1.5 + 0.5 * (noise(41 + k, i) + 1) / 2, p: Vec2 = [t.L[i][0] + t.nrm[i][0] * (t.batter[i] + size + 0.5), t.L[i][1] + t.nrm[i][1] * (t.batter[i] + size + 0.5)];
      if (!free(p, size)) continue;
      if (put(0, p, size, Math.atan2(t.nrm[i][1], t.nrm[i][0]) + Math.PI / 2, k === 2 ? 2 : 3, true, y => Math.abs(y - grounds[k]) < 0.9)) { placed++; used.push(t.L[i]); }
    }
  }
  // where a dressed ashlar run meets natural basalt, a flanking stone at the wall foot covers the change of masonry
  for (const [k, t] of garden.tiers.entries()) {
    const n = t.L.length;
    for (let i = 0; i < n; i++) {
      if (t.dressed[i] === t.dressed[(i - 1 + n) % n]) continue;
      for (const [size, reach] of [[1.6, 0.4], [1.3, 0.9], [1.1, 1.6]]) {
        const p: Vec2 = [t.L[i][0] + t.nrm[i][0] * (t.batter[i] + size + reach), t.L[i][1] + t.nrm[i][1] * (t.batter[i] + size + reach)];
        if (free(p, size) && put(0, p, size, Math.atan2(t.nrm[i][1], t.nrm[i][0]) + Math.PI / 2, 2, k < 1, y => Math.abs(y - grounds[k]) < 0.9, 0.9)) break;
      }
    }
  }
  // the flights' cheeks: a stone either side of each foot and one beside the top landing
  for (const [top, dir, wd, n, tr, g0, g1] of GARDEN_FLIGHTS) {
    const foot: Vec2 = [top[0] + dir[0] * n * tr, top[1] + dir[1] * n * tr], px = -dir[1], pz = dir[0];
    for (const sd of [-1, 1]) {
      const p: Vec2 = [foot[0] + px * sd * (wd / 2 + 2.1) - dir[0] * 0.8, foot[1] + pz * sd * (wd / 2 + 2.1) - dir[1] * 0.8];
      put(0, p, 1.2, Math.atan2(dir[1], dir[0]), 2, true, y => Math.abs(y - [LAWN, T1, T2, T3][g0]) < 0.9);
    }
    const q: Vec2 = [top[0] + px * (wd / 2 + 2.2) - dir[0] * 1.6, top[1] + pz * (wd / 2 + 2.2) - dir[1] * 1.6];
    put(0, q, 1.1, Math.atan2(dir[1], dir[0]), 2, true, y => Math.abs(y - [LAWN, T1, T2, T3][g1]) < 0.9);
  }
  // the waterfall's flanks on the second terrace, and the Koi Lagoon's north bank under the cliffs
  const [fx, , fz] = GARDEN_FALL.top;
  for (const f of [-1, 1]) put(0, [fx + f * 6.2, fz - 2.6], 1.5, 0.3 * f, 3, false, y => y > T2 - 1.2);
  for (const t of [-2.45, -2.1, -1.05, -0.75]) put(0, koiAt(t, (1 + bankScale(t)) / 2 + 0.02), 0.95, t + Math.PI / 2, 2, false, y => y > 1 && y < LAWN + 0.6, 1.25);
  // P4-02 grouped, not strewn: a low companion slab beside each north-bank stone (one tier, sunk in the moss shelf)
  for (const [t, dt] of [[-2.45, 0.21], [-2.1, -0.21], [-1.05, 0.21], [-0.75, -0.21]])
    put(0, koiAt(t + dt, (1 + bankScale(t + dt)) / 2 + 0.03), 0.62, t + dt + Math.PI / 2, 1, false, y => y > 1 && y < LAWN + 0.6, 1.25);
  // P4-02 the fall's shoulders: stepped mossy-basalt iwakura either side of the notch on the lip, stepping back from the
  // sheet (ornament; they replace the old solid cheek boxes), the fall's flank stones beyond them
  for (const f of [-1, 1]) {
    const p: Vec2 = [fx + f * FALL_SHOULDER.dx, fz - 0.3];
    iwakura(m, 0, p, GARDEN_FALL.top[1] - 0.4, FALL_SHOULDER.size, Math.PI / 2 + 0.25 * f, 17 + 2 * f, 2, false);
    out.push({ p, r: FALL_SHOULDER.size });
  }
  // the outer islands' headlands: a basalt pair either side of the headland bearing, a few metres in from the sea
  for (const h of harbours.slice(1)) {
    const island = w.islands.find(i => i.chain === h.port.chain);
    if (!island || !h.port.isle) continue;
    const coast = island.land[0].outer, c = island.center, side = h.port.isle.headland, f = h.frame;
    const tip = coast.reduce((a, b) => side * f.toLocal(b)[0] > side * f.toLocal(a)[0] ? b : a), b = Math.atan2(tip[1] - c[1], tip[0] - c[0]) - side * 0.18;
    const r = starRadius(coast, c, b), cell = cells.indexOf(island.cellIds[0]);
    let placed = 0;
    for (let d = 6; d <= 22 && placed < 2; d += 2) for (const lat of [-7, 7]) {
      if (placed >= 2) break;
      const p: Vec2 = [c[0] + Math.cos(b) * (r - d) - Math.sin(b) * lat, c[1] + Math.sin(b) * (r - d) + Math.cos(b) * lat];
      if (built(p) || out.some(o => Math.hypot(o.p[0] - p[0], o.p[1] - p[1]) < 9)) continue;
      if (put(cell, p, 1.8 + 0.4 * placed, b, 3, false, y => y > 2)) placed++;
    }
  }
  return out;
}

/**
 * Sloping stone cheeks flanking a flight (ornament): a dressed block either side from the top landing down to the
 * foot, its top following the pitch, so the treads sit nestled between them.
 */
function cheeks(m: Mesher, top: Vec2, dir: Vec2, width: number, run: number, yTop: number, yFoot: number) {
  const px = -dir[1], pz = dir[0];
  m.begin(0, "ornament");
  for (const sd of [-1, 1]) {
    const at = (s: number, side: number, y: number): Vec3 => [top[0] + dir[0] * s + px * side * sd, y, top[1] + dir[1] * s + pz * side * sd];
    const i0 = width / 2 + 0.02, i1 = width / 2 + 0.72, hTop = yTop + 0.45, hFoot = yFoot + 0.4;
    m.quad(at(-0.3, i0, hTop), at(run + 0.35, i0, hFoot), at(run + 0.35, i1, hFoot), at(-0.3, i1, hTop), P.limeShade, [0, 1, 0]);
    m.quad(at(-0.3, i1, hTop), at(run + 0.35, i1, hFoot), at(run + 0.35, i1, yFoot - 0.6), at(-0.3, i1, yTop - 0.8), P.ashlar, [px * sd, 0, pz * sd]);
    m.quad(at(-0.3, i0, hTop), at(run + 0.35, i0, hFoot), at(run + 0.35, i0, yFoot - 0.6), at(-0.3, i0, yTop - 0.8), P.ashlarDeep, [-px * sd, 0, -pz * sd]);
    m.quad(at(run + 0.35, i0, hFoot), at(run + 0.35, i1, hFoot), at(run + 0.35, i1, yFoot - 0.6), at(run + 0.35, i0, yFoot - 0.6), P.ashlarDeep, [dir[0], 0, dir[1]]);
    // the top end stone, facing up the landing
    m.quad(at(-0.3, i0, hTop), at(-0.3, i1, hTop), at(-0.3, i1, yTop - 0.8), at(-0.3, i0, yTop - 0.8), P.ashlar, [-dir[0], 0, -dir[1]]);
  }
}

// ------------------------------------------------------------------ the Civic Acropolis

/** Lower (10), upper (20) and crown (33) terrace floors; plots stand 1 m higher on their own plinths. */
const L_TERRACE: Vec2[] = [
  [65.6, 34], [67.4, 0], [65.6, -40], [67.4, -80], [65.6, -116], [65.6, -136], [69.5, -148],
  [75.5, -161], [93, -172.5], [120, -178.3], [150, -180.3], [180, -172.8], [207, -165], [226, -165.5], [231, -152],
  [224, -146], [220, -110], [217, -84], [214, -60], [216, -24], [214, 9.6],
  [91, 9.6], [91, 60], [84, 68.5], [71.5, 56],
];
const U_TERRACE: Vec2[] = [
  [92.5, -144], [218, -144], [220, -110], [217, -84], [214, -60], [216, -24], [214, 9.6],
  [103, 9.6], [103, -60], [92.5, -66],
];
const C_TERRACE: Vec2[] = [[126, -104], [130, -108], [170, -108], [174, -104], [174, -52.5], [170, -48.5], [130, -48.5], [126, -52.5]];
const FLOOR = { quay: 1.6, lower: 10, upper: 20, crown: 33 };
/** The Ethereum harbour district: garden terraces stepping up behind the curved coves (4.4 m, then 6.4 m). */
const DISTRICT_A: Vec2[] = [
  [296, -150], [312, -147], [330, -146], [348, -149], [366, -146], [386, -144.5], [404, -145], [422, -146.5], [434, -149],
  [430, -154], [416, -158], [404, -162.5], [388, -167], [370, -172], [348, -174], [326, -170], [306, -166], [295, -160],
];
const DISTRICT_B: Vec2[] = [
  [318, -153], [340, -153.5], [358, -152], [376, -151], [396, -151.5], [410, -153], [404, -158], [388, -162], [368, -166.5],
  [348, -168], [328, -164.5], [316, -159],
];

/**
 * A cedar viewing pavilion on piles: four piles rising into posts, a deck, a frieze, a straight hipped slate roof, a
 * lantern. In the Stroll Garden (`garden`, P4-02) the frieze is plain cedar (no lacquer) and the lantern hangs inside
 * under the roof on a bronze rod, low enough to show under the straight eaves (never upturned sori): a cedar hood and a
 * small warm paper core (PAVILION_LANTERN).
 */
export const PAVILION_LANTERN = { core: 0.38, lo: 1.55, hi: 2.05 };
function pavilion(m: Mesher, c: Vec2, yaw: number, deckY: number, size: number, pileFoot = -1.2, garden = false) {
  const h = size / 2 - 0.6, at = (u: number, t: number) => local(c, yaw, [u, t]);
  for (const [u, t] of [[-h, -h], [h, -h], [h, h], [-h, h]]) m.box(at(u, t), yaw, 0.42, 0.42, pileFoot, deckY + 2.9, P.cedar, null);
  m.box(c, yaw, size, size, deckY - 0.3, deckY, P.cedar, P.cedarLit);
  m.box(c, yaw, size + 0.2, size + 0.2, deckY + 2.9, deckY + 3.25, garden ? P.cedarLit : P.bengara, null);
  m.pyramid(c, yaw, size + 1.6, size + 1.6, deckY + 3.25, deckY + 3.25 + 0.36 * size, i => i % 2 ? P.slate : P.slateLit);
  if (!garden) {
    m.as("emissive").box(c, yaw, 0.5, 0.5, deckY + 2.2, deckY + 2.8, P.gold);
    m.as("arch");
    return;
  }
  const { core, lo, hi } = PAVILION_LANTERN;
  m.as("ornament");
  m.box(c, yaw, 0.08, 0.08, deckY + hi + 0.2, deckY + 3.25, P.brass, null);
  m.pyramid(c, yaw, core + 0.22, core + 0.22, deckY + hi, deckY + hi + 0.26, P.cedar);
  m.box(c, yaw, core + 0.12, core + 0.12, deckY + lo - 0.08, deckY + lo, P.cedar, null);
  const sole = orient(box(c, yaw, core + 0.12, core + 0.12)).map(q => v3(q, deckY + lo - 0.08));
  m.quad(sole[0], sole[1], sole[2], sole[3], P.cedar, [0, -1, 0]);
  m.as("emissive").box(c, yaw, core, core, deckY + lo, deckY + hi, P.gold, null);
  m.as("arch");
}

/**
 * The Acropolis forum: the open upper terrace east of the Customs crown, between the Registry and the Mint. Plan
 * rects [x0, z0, x1, z1] (world m) of its stepped ashlar court, reflecting basin, garden walls, stoa and planters,
 * every one clear of the civic plinths (`validate.ts` proves it). Trees: [x, z, kind] on the planter beds.
 */
export const FORUM = {
  steps: [[179, -136, 211, -56], [181.5, -133.5, 208.5, -58.5], [183.5, -131.5, 206.5, -60.5]] as Rect4[],
  stepTops: [20.25, 20.5, 20.75],
  coping: [[188, -113, 202, -79], [189, -112, 201, -80]] as Rect4[],
  water: [190.2, -110.8, 199.8, -81.2] as Rect4,
  walls: [[209.6, -134, 210.6, -101], [209.6, -91, 210.6, -58], [182, -135.4, 191, -134.4], [199, -135.4, 208, -134.4],
    [182, -57.6, 191, -56.6], [199, -57.6, 208, -56.6]] as Rect4[],
  stoa: { x: 181.2, z0: -130, z1: -62, n: 9 },
  beds: [[186, -127], [204, -127], [186, -114], [204, -114], [186, -78], [204, -78], [186, -65], [204, -65],
    [194, -28], [208, -28], [194, -2], [208, -2]] as Vec2[],
  /** the Mint garden: a lawn parterre in an ochre-banded limestone kerb, east of the Mint's plinth */
  parterre: [190, -34, 212, 4] as Rect4,
  bed: 3.2,
};
type Rect4 = [number, number, number, number];
const FORUM_Y = 20.75;

/**
 * Alexandrian forum stonework: three concentric stepped ashlar courses (ochre border band, limestone band, paved
 * court), a sunken reflecting basin of glazed water tile under stepped limestone coping, low garden parapets with
 * gateways on the processional axis, a slender stoa toward the Customs crown and stone planter beds.
 */
function courtyard(m: Mesher) {
  const R = ([x0, z0, x1, z1]: Rect4) => orient(rect(x0, z0, x1, z1));
  const [s0, s1, s2] = FORUM.steps.map(R), tops = [...FORUM.stepTops], band = [P.ochre, P.limeShade];
  m.begin(1, "arch");
  for (const [k, ring] of [s0, s1, s2].entries()) m.prism(ring, k ? tops[k - 1] - 0.05 : FLOOR.upper - 0.1, tops[k], k ? P.limeShade : P.ashlar, null);
  m.cap(s0.map(p => v3(p, tops[0])), band[0], [s1.map(p => v3(p, tops[0]))]);
  m.cap(s1.map(p => v3(p, tops[1])), band[1], [s2.map(p => v3(p, tops[1]))]);
  const [c0, c1] = FORUM.coping.map(R), water = R(FORUM.water);
  m.cap(s2.map(p => v3(p, FORUM_Y)), P.paving, [c0.map(p => v3(p, FORUM_Y))]);
  // the reflecting basin: two stepped limestone copings round a sunken glazed water tile
  m.prism(c0, FORUM_Y - 0.1, 20.95, P.limeShade, null);
  m.cap(c0.map(p => v3(p, 20.95)), P.limeShade, [c1.map(p => v3(p, 20.95))]);
  m.prism(c1, 20.9, 21.2, P.lime, null);
  m.cap(c1.map(p => v3(p, 21.2)), P.lime, [water.map(p => v3(p, 21.2))]);
  m.band(water.map(p => v3(p, 20.55)), water.map(p => v3(p, 21.2)), P.limeShade, true);
  m.cap(water.map(p => v3(p, 20.55)), P.basin);
  // low garden parapets with a lime coping
  for (const r of FORUM.walls) m.prism(R(r), FORUM_Y - 0.1, 21.9, P.ashlar, P.lime, { height: 0.22, color: P.lime });
  // the stoa: a colonnade under an architrave and an ochre frieze, facing the court
  const { x, z0, z1, n } = FORUM.stoa;
  for (let k = 0; k < n; k++) m.box([x, z0 + (z1 - z0) * k / (n - 1)], 0, 0.9, 0.9, FORUM_Y - 0.1, 24.2, P.lime, null);
  m.prism(R([x - 0.75, z0 - 0.75, x + 0.75, z1 + 0.75]), 24.2, 24.75, P.limeShade, null);
  m.prism(R([x - 0.8, z0 - 0.8, x + 0.8, z1 + 0.8]), 24.75, 25.1, P.ochre, P.lime);
  // the Mint garden parterre: an ochre-banded kerb round a raised lawn
  const pt = R(FORUM.parterre), [px0, pz0, px1, pz1] = FORUM.parterre, lawn = R([px0 + 1.2, pz0 + 1.2, px1 - 1.2, pz1 - 1.2]);
  m.prism(pt, FLOOR.upper - 0.1, 20.4, P.ashlar, null);
  m.cap(pt.map(p => v3(p, 20.4)), P.ochre, [lawn.map(p => v3(p, 20.4))]);
  m.cap(lawn.map(p => v3(p, 20.4)), P.lawn);
  // stone planter beds of tilled earth
  for (const c of FORUM.beds) m.box(c, 0, FORUM.bed, FORUM.bed, FLOOR.upper - 0.1, FORUM_Y + 0.7, i => i % 2 ? P.ashlar : P.ashlarDeep, P.soil);
}

/**
 * P4-05 the Acropolis' western forecourt, the Alexandrian courtyard on the upper terrace between the Pylon and the
 * Harbourmaster: a dark basalt processional runner from the lower stair's head north to the Pylon's axis and east
 * through its gate to the grand stair; south of the Pylon a square limestone reflecting basin holding Eratosthenes'
 * bronze gnomon on its dial island; two low moss parterres in limestone kerbs either side of it; the rest of the court
 * open paving (at least 65 %). Plan rects [x0, z0, x1, z1] (world m), every one clear of the civic plinths, the Pylon's
 * towers and the grand stair. Carved stone (ornament): zero BVH cost.
 */
export const FORECOURT = {
  /** the court the basin and parterres dress (the open-stone share is taken over it) */
  court: [93.5, -105, 125, -91.5] as Rect4,
  runner: [[93.5, -101, 97, -76], [97, -80, 109.6, -76]] as Rect4[],
  basin: { c: [110.5, -98] as Vec2, size: 8, lip: 0.55, top: 20.4, water: 20.28 },
  /** the dial island and its bronze gnomon (Eratosthenes' Alexandria: the shadow measures the sun) */
  dial: { size: 2.2, top: 20.55, lines: 5 },
  gnomon: { foot: 0.32, head: 0.16, top: 23.4, apex: 23.75 },
  parterres: [[99.5, -101.5, 104.5, -94.5], [116.5, -101.5, 121.5, -94.5]] as Rect4[],
  kerb: { width: 0.35, top: 20.25 },
};
/** The forecourt's dressing on the upper terrace's paving (FLOOR.upper), as carved ornament in the east cell. */
function westForecourt(m: Mesher) {
  const R = ([x0, z0, x1, z1]: Rect4) => orient(rect(x0, z0, x1, z1)), at = (r: Vec2[], y: number) => r.map(p => v3(p, y));
  const lo = FLOOR.upper - 0.05;
  m.begin(1, "ornament");
  // the processional runner: dark basalt slabs laid flush with the paving, a hand's breadth proud
  for (const [x0, z0, x1, z1] of FORECOURT.runner) m.box([(x0 + x1) / 2, (z0 + z1) / 2], 0, x1 - x0, z1 - z0, lo, FLOOR.upper + 0.05, BAS.deep, BAS.mid);
  // the reflecting basin: a raised limestone coping round a still water tile
  const { c, size, lip, top, water } = FORECOURT.basin, [bx, bz] = c;
  const outer = R([bx - size / 2, bz - size / 2, bx + size / 2, bz + size / 2]), inner = R([bx - size / 2 + lip, bz - size / 2 + lip, bx + size / 2 - lip, bz + size / 2 - lip]);
  m.prism(outer, lo, top, P.limeShade, null);
  m.cap(at(outer, top), P.lime, [at(inner, top)]);
  m.band(at(inner, water), at(inner, top), P.limeShade, true);
  m.cap(at(inner, water), P.basin);
  // the dial island, its bronze hour lines fanning north of the gnomon, and the gnomon: a tapered bronze shaft under a
  // pyramidion
  const { size: ds, top: dt, lines } = FORECOURT.dial, { foot, head, top: gt, apex } = FORECOURT.gnomon;
  m.box(c, 0, ds, ds, water - 0.08, dt, P.limeShade, P.lime);
  for (let k = 0; k < lines; k++) {
    const a = -Math.PI / 2 + (k - (lines - 1) / 2) * 0.42, u: Vec2 = [Math.cos(a), Math.sin(a)], n: Vec2 = [-u[1] * 0.035, u[0] * 0.035];
    const p = (r: number, s: number): Vec3 => [bx + u[0] * r + n[0] * s, dt + 0.012, bz + u[1] * r + n[1] * s];
    m.quad(p(0.3, -1), p(ds / 2 - 0.12, -1), p(ds / 2 - 0.12, 1), p(0.3, 1), P.brass, [0, 1, 0]);
  }
  const sq = (w: number, y: number) => at(orient(box(c, 0, w, w)), y), crown = sq(head, gt), tip = v3(c, apex);
  m.band(sq(foot, dt), crown, i => i % 2 ? P.brass : P.brassLit);
  for (let i = 0; i < 4; i++) m.triH(crown[i], crown[(i + 1) % 4], tip, P.brassLit, [crown[i][0] + crown[(i + 1) % 4][0] - 2 * bx, 0.5, crown[i][2] + crown[(i + 1) % 4][2] - 2 * bz]);
  // the two low moss parterres: limestone kerbs round a flush bed of moss
  const { width: kw, top: kt } = FORECOURT.kerb;
  for (const [x0, z0, x1, z1] of FORECOURT.parterres) {
    const ring = R([x0, z0, x1, z1]), bed = R([x0 + kw, z0 + kw, x1 - kw, z1 - kw]);
    m.prism(ring, lo, kt, P.limeShade, null);
    m.cap(at(ring, kt), P.lime, [at(bed, kt)]);
    m.cap(at(bed, kt), (i: number) => i % 2 ? P.moss : P.mossDeep);
  }
}

/** Warm shoji paper of the lit window bays (window emissive bucket). */
const SHOJI = "#f4d9a6";
/** Overhanging cedar stilt pavilions off the lower terrace over the Red Passage's eastern quay: [centre z, deck x0, x1, depth]. */
export const STILT_PAVILIONS: Array<[number, number, number, number]> = [[-121, 57.5, 68.5, 9], [-74, 55.5, 69, 12], [-6, 56.5, 69, 11]];
/** The papyrus-capital stoa against the upper terrace's west wall, on the lower terrace: x0, x1, z0, z1. */
export const STOA: Rect4 = [96.6, 103, -18.5, 8];
/** The Graeco-Egyptian pylon gateway on the upper terrace before the grand stair: twin battered towers and a cedar lintel. */
export const PYLON = { x: 106, z: -78, gap: 7, tower: [7, 6] as Vec2, top: 31 };

/**
 * A blind arcade of window bays on a retaining-wall face from `a` to `b` (outward normal `n`) between `y0` and `y1`:
 * proud limestone pilasters, a carved archivolt over each bay (limestone and soft-ochre voussoirs, ochre keystone) and a
 * tall timber-mullioned shoji window, lit warm (window emissive) or a dark cedar-and-slate bay, chosen organically.
 */
function blindArcade(m: Mesher, a: Vec2, b: Vec2, n: Vec2, y0: number, y1: number, seed: number, skip: (p: Vec2) => boolean, pitch = 8) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), u: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], count = Math.floor(len / pitch);
  if (count < 1) return 0;
  const P2 = (s: number, o: number, y: number): Vec3 => [a[0] + u[0] * s + n[0] * o, y, a[1] + u[1] * s + n[1] * o];
  const nv: Vec3 = [n[0], 0, n[1]], uv = (f: number): Vec3 => [u[0] * f, 0, u[1] * f];
  const step = len / count, pw = 1.1, bw = step - pw, h = y1 - y0, r = Math.min(bw / 2 - 0.3, h * 0.28), spring = y1 - 0.6 - r - 0.7;
  const keep = Array.from({ length: count }, (_, k) => !skip([a[0] + u[0] * (k + 0.5) * step, a[1] + u[1] * (k + 0.5) * step]));
  let lit = 0;
  m.as("ornament");
  for (let k = 0; k <= count; k++) {
    if (!keep[k - 1] && !keep[k]) continue;
    const s = Math.min(len - pw / 2 - 0.05, Math.max(pw / 2 + 0.05, k * step)), o = 0.45, top = y1 - 0.3;
    m.quad(P2(s - pw / 2, o, y0), P2(s + pw / 2, o, y0), P2(s + pw / 2, o, top), P2(s - pw / 2, o, top), P.lime, nv);
    for (const f of [-1, 1]) m.quad(P2(s + f * pw / 2, 0, y0), P2(s + f * pw / 2, o, y0), P2(s + f * pw / 2, o, top), P2(s + f * pw / 2, 0, top), P.limeShade, uv(f));
  }
  for (let k = 0; k < count; k++) {
    if (!keep[k]) continue;
    const c = (k + 0.5) * step, ww = Math.min(0.58 * bw, 4.2), w0 = y0 + Math.max(1.2, 0.16 * h), w1 = spring + 0.2;
    m.as("ornament");
    for (let i = 0; i < 3; i++) {
      const t0 = Math.PI * (1 - i / 3), t1 = Math.PI * (1 - (i + 1) / 3), rr = (t: number, q: number): Vec3 => P2(c + q * Math.cos(t), 0.3, spring + q * Math.sin(t));
      m.quad(rr(t0, r), rr(t1, r), rr(t1, r + (i === 1 ? 1.1 : 0.75)), rr(t0, r + (i === 1 ? 1.1 : 0.75)), i === 1 ? P.ochre : i ? P.ochreSoft : P.lime, nv);
    }
    const on = noise(seed, k) + 0.35 * Math.sin(k * 1.7 + seed) > 0.26;
    m.as(on ? "window" : "ornament");
    m.quad(P2(c - ww / 2, 0.12, w0), P2(c + ww / 2, 0.12, w0), P2(c + ww / 2, 0.12, w1), P2(c - ww / 2, 0.12, w1), on ? SHOJI : P.slate, nv);
    lit += on ? 1 : 0;
    // stout 0.28 m timber mullions and a transom over the paper (or the dark slate shutters)
    m.as("ornament");
    for (const f of [-1 / 6, 1 / 6]) m.quad(P2(c + f * ww - 0.14, 0.18, w0), P2(c + f * ww + 0.14, 0.18, w0), P2(c + f * ww + 0.14, 0.18, w1), P2(c + f * ww - 0.14, 0.18, w1), P.cedar, nv);
    const tm = (w0 + w1) / 2;
    m.quad(P2(c - ww / 2, 0.18, tm - 0.14), P2(c + ww / 2, 0.18, tm - 0.14), P2(c + ww / 2, 0.18, tm + 0.14), P2(c - ww / 2, 0.18, tm + 0.14), P.cedar, nv);
  }
  m.as("arch");
  return lit;
}

/**
 * An overhanging cedar stilt pavilion off the lower terrace's lip over the Red Passage: tall cedar piles braced by nuki
 * tie-beams, a deck flush with the terrace, a hall of cedar posts and shoji screens (lit toward the water), a Bengara
 * frieze and a dark-slate hipped roof whose eaves turn up at the corners.
 */
function stiltPavilion(m: Mesher, [zc, x0, x1, depth]: [number, number, number, number], deckY: number, edge: number) {
  const z0 = zc - depth / 2, z1 = zc + depth / 2;
  m.begin(1, "arch");
  m.prism(rect(x0, z0, x1, z1), deckY - 0.45, deckY + 0.05, P.cedar, P.cedarLit);
  const xs = [x0 + 0.6, (x0 + Math.min(edge, x1)) / 2, Math.min(edge - 1.2, x1 - 0.6)], zs = [z0 + 0.6, z1 - 0.6];
  for (const x of xs) for (const z of zs) m.box([x, z], 0, 0.62, 0.62, -1.6, deckY - 0.45, P.cedar, null);
  m.as("ornament");
  for (const y of [3.6, 7.2]) for (const z of zs) m.box([(xs[0] + xs[2]) / 2, z], Math.PI / 2, xs[2] - xs[0] + 1.2, 0.3, y, y + 0.42, P.cedarLit, P.cedarLit);
  // the hall: posts, shoji screens (lit toward the Passage and the south), a Bengara frieze
  const hx0 = x0 + 1.2, hx1 = x1 - 1.6, hz0 = z0 + 1.2, hz1 = z1 - 1.2, top = deckY + 3.4;
  for (const [x, z] of [[hx0, hz0], [hx1, hz0], [hx1, hz1], [hx0, hz1]]) m.box([x, z], 0, 0.34, 0.34, deckY + 0.05, top, P.cedar, null);
  // each wall is a shoji grid: 0.24 m cedar posts every ~1.8 m and a mid transom; on the waterfront walls the panels
  // alternate warm lit paper with dark cedar shutters (~40% lit), the landward walls stay shuttered
  const sy0 = deckY + 0.5, sy1 = top - 0.4, sym = (sy0 + sy1) / 2;
  const screen = (p0: Vec2, p1: Vec2, n: Vec3, waterfront: boolean, phase: number) => {
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), count = Math.max(1, Math.round(len / 1.8));
    const P2 = (f: number, y: number): Vec3 => v3([lerp(p0[0], p1[0], f), lerp(p0[1], p1[1], f)], y);
    const push = (f: number, y: number, by: number): Vec3 => [lerp(p0[0], p1[0], f) + n[0] * by, y, lerp(p0[1], p1[1], f) + n[2] * by];
    m.as("ornament");
    if (!waterfront) m.quad(P2(0, sy0), P2(1, sy0), P2(1, sy1), P2(0, sy1), P.cedar, n);
    else for (let k = 0; k < count; k++) for (const [y0, y1, r] of [[sy0, sym, 0], [sym, sy1, 1]]) {
      const on = (k + 2 * r + phase) % 5 < 2;
      m.as(on ? "window" : "ornament");
      m.quad(P2(k / count, y0), P2((k + 1) / count, y0), P2((k + 1) / count, y1), P2(k / count, y1), on ? SHOJI : P.cedar, n);
    }
    m.as("ornament");
    const hw = 0.12 / len;
    for (let k = 1; k < count; k++) {
      const f = k / count;
      m.quad(push(f - hw, sy0, 0.06), push(f + hw, sy0, 0.06), push(f + hw, sy1, 0.06), push(f - hw, sy1, 0.06), P.cedarLit, n);
    }
    m.quad(push(0, sym - 0.12, 0.06), push(1, sym - 0.12, 0.06), push(1, sym + 0.12, 0.06), push(0, sym + 0.12, 0.06), P.cedarLit, n);
  };
  screen([hx0, hz0], [hx0, hz1], [-1, 0, 0], true, 0);
  screen([hx0, hz1], [hx1, hz1], [0, 0, 1], true, 3);
  screen([hx1, hz0], [hx1, hz1], [1, 0, 0], false, 0);
  screen([hx0, hz0], [hx1, hz0], [0, 0, -1], false, 0);
  m.as("ornament").prism(rect(hx0 - 0.15, hz0 - 0.15, hx1 + 0.15, hz1 + 0.15), top - 0.4, top, P.bengara, null);
  // the hipped slate roof: upturned eave corners over a broad skirt, then a steep hip to the ridge point
  m.as("arch");
  const cx = (hx0 + hx1) / 2, eave = orient(rect(hx0 - 2, hz0 - 2, hx1 + 2, hz1 + 2)), mid = orient(rect(hx0 - 0.4, hz0 - 0.4, hx1 + 0.4, hz1 + 0.4));
  const lo = eave.map((q): Vec3 => [q[0], top + 0.7, q[1]]), hi = mid.map(q => v3(q, top + 1.5));
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4, e0 = lo[i], e1 = lo[j], m0: Vec3 = [(e0[0] + e1[0]) / 2, top + 0.15, (e0[2] + e1[2]) / 2];
    m.triH(e0, m0, hi[i], P.slate, [0, 1, 0]);
    m.triH(m0, e1, hi[j], P.slate, [0, 1, 0]);
    m.triH(m0, hi[j], hi[i], P.slateLit, [0, 1, 0]);
    m.triH(e0, e1, m0, P.cedar, [0, -1, 0]);
  }
  const apex: Vec3 = [cx, top + 4.2, (hz0 + hz1) / 2];
  for (let i = 0; i < 4; i++) m.triH(hi[i], hi[(i + 1) % 4], apex, i % 2 ? P.slate : P.slateLit, [0, 1, 0]);
  m.quad(hi[0], hi[1], hi[2], hi[3], P.cedar, [0, -1, 0]);
  m.as("emissive").box([cx, z1 - 0.3], 0, 0.45, 0.45, top - 1.1, top - 0.5, P.gold);
  m.as("arch");
}

/** Returns the number of lit window bays. */
function acropolis(m: Mesher, w: World, eth: ReturnType<typeof marinas>[number]) {
  const island = w.islands.find(i => i.id === "civic-acropolis")!;
  // the mesh base widens the land inlet to the full slip notch (a wet slip apron rims the basin)
  const [yx, , yz] = SHIPYARD.position;
  const nx0 = yx + SLIP_NOTCH[0], nx1 = yx + SLIP_NOTCH[1], nz0 = yz + SLIP_NOTCH[2];
  const base = island.land[0].outer.map(([x, z]): Vec2 =>
    x === SLIP_INLET.x0 ? [nx0, z === SLIP_INLET.z0 ? nz0 : z] : x === SLIP_INLET.x1 ? [nx1, z === SLIP_INLET.z0 ? nz0 : z] : [x, z]);
  const rocky = (p: Vec2[], built: string) => (i: number) => {
    const a = p[i], b = p[(i + 1) % p.length], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
    // outward normal of a positive ring is (dz, -dx): the north and west faces are natural basalt
    return dz / l < -0.55 || -dx / l < -0.55 ? BAS.mid : built;
  };
  m.begin(1, "terrain");
  const b = orient(base), district = (x: number, z: number) => x > 236 && z < -128;
  m.prism(b, -5, FLOOR.quay, i => rocky(b, P.ashlar)(i) === BAS.mid ? BAS.deep : P.ashlar,
    (_i, x, z) => district(x, z) ? (z > -138 && x > 248 ? P.paving : sward(0, x, z)) : P.limeShade);
  // the slip basin: flooded floor and a wet apron rim under the kit's slip ramps
  m.prism(rect(nx0, nz0, nx1, 92), -5, -1.2, P.dock, P.dock);
  for (const r of [rect(nx0, nz0, SLIP_INLET.x0, 92), rect(nx0, nz0, nx1, SLIP_INLET.z0), rect(SLIP_INLET.x1, nz0, nx1, 92)])
    m.prism(r, -5, 0.2, P.ashlarDeep, P.sandWet);

  const L = orient(L_TERRACE), U = orient(U_TERRACE), C = orient(C_TERRACE);
  // terrace gardens on the lower rim; the paved upper terrace and the limestone crown are built masonry
  const north = (p: Vec2[]) => (i: number) => {
    const a = p[i], b = p[(i + 1) % p.length];
    return -(b[0] - a[0]) / Math.hypot(b[0] - a[0], b[1] - a[1]) < -0.55 ? BAS.mid : P.ashlar;
  };
  m.prism(L, FLOOR.quay, FLOOR.lower, north(L), sward, { height: 0.8, color: P.lime });
  m.begin(1, "arch");
  m.prism(U, FLOOR.lower, FLOOR.upper, P.ashlar, P.paving, { height: 0.8, color: P.lime });
  m.prism(C, FLOOR.upper, FLOOR.crown - 1.4, P.ashlar, null);
  m.prism(C, FLOOR.crown - 1.4, FLOOR.crown, P.bengara, P.paving, { height: 0.8, color: P.lime });
  // grand stair: upper terrace to the Customs crown (west face), and lower to upper terrace
  stair(m, [110, -78], [1, 0], 12, 13, 1, 1.23, FLOOR.upper);
  stair(m, [80.5, -86], [1, 0], 8, 10, 1, 1.2, FLOOR.lower);
  // the Customs fountain: spout on the crown lip, basin on the upper terrace
  m.box([160, -47.9], 0, 5, 1.4, FLOOR.crown - 1.2, 33.6, P.lime);
  const pool = octagon([160, -42.5], 5), water = octagon([160, -42.5], 4.2);
  m.prism(pool, FLOOR.upper - 0.5, 21, P.limeShade, null);
  m.band(pool.map(p => v3(p, 21)), water.map(p => v3(p, 21)), P.lime);
  m.band(water.map(p => v3(p, 20.9)), water.map(p => v3(p, 21)), P.limeShade, true);
  m.cap(water.map(p => v3(p, 20.9)), P.jade);
  courtyard(m);

  // the pylon gateway before the grand stair: twin battered limestone towers, cavetto cornices, a warm cedar lintel
  const { x: gx, z: gz, gap, tower: [tw, td], top } = PYLON;
  for (const f of [-1, 1]) {
    const c: Vec2 = [gx, gz + f * (gap + td / 2)], sq = (w: number, d: number, y: number) => orient(box(c, 0, w, d)).map(q => v3(q, y));
    m.band(sq(tw, td, FLOOR.upper - 0.1), sq(tw - 1.6, td - 1.4, top - 1.4), i => i % 2 ? P.lime : P.limeShade);
    m.band(sq(tw - 1.6, td - 1.4, top - 1.4), sq(tw - 1.6, td - 1.4, top - 0.9), P.bengara);
    m.band(sq(tw - 1.6, td - 1.4, top - 0.9), sq(tw - 0.4, td - 0.2, top), P.limeShade);
    m.cap(sq(tw - 0.4, td - 0.2, top), P.lime);
  }
  m.box([gx, gz], 0, 3.4, 2 * gap + 2.4, top - 4.4, top - 2.9, P.cedarLit, P.cedar);
  m.box([gx, gz], 0, 3.8, 2 * gap + 3, top - 2.9, top - 2.5, P.bengara, P.limeShade);

  // the papyrus-capital stoa on the lower terrace against the upper terrace's west wall
  const [sx0, sx1, sz0, sz1] = STOA, ncol = 9;
  m.as("ornament");
  for (let k = 0; k < ncol; k++) {
    const c: Vec2 = [sx0 + 0.9, sz0 + 0.8 + (sz1 - sz0 - 1.6) * k / (ncol - 1)], sq = (w: number, y: number) => orient(box(c, 0, w, w)).map(q => v3(q, y));
    m.box(c, 0, 1.2, 1.2, FLOOR.lower - 0.1, FLOOR.lower + 0.5, P.ashlar, P.limeShade);
    m.band(sq(0.85, FLOOR.lower + 0.5), sq(0.7, 16.6), P.lime);
    m.band(sq(0.7, 16.6), sq(1.5, 17.5), i => i % 2 ? P.ochreSoft : P.ochre);
  }
  m.as("arch");
  m.prism(rect(sx0, sz0, sx1, sz1), 17.5, 18.4, i => i === 3 ? P.bengara : P.limeShade, null);
  m.quad(v3([sx0 - 0.6, sz0 - 0.4], 18.4), v3([sx0 - 0.6, sz1 + 0.4], 18.4), v3([sx1, sz1 + 0.4], 19.4), v3([sx1, sz0 - 0.4], 19.4), P.slate, [-0.3, 1, 0]);
  m.quad(v3([sx0 - 0.6, sz0 - 0.4], 18.4), v3([sx0 - 0.6, sz1 + 0.4], 18.4), v3([sx1, sz1 + 0.4], 18.4), v3([sx1, sz0 - 0.4], 18.4), P.cedar, [0, -1, 0]);

  // blind arcades and shoji window bays on every west- and south-facing retaining wall of the three stories
  const skips = [rect(79, -92, 94, -80), rect(108, -87, 128, -69), rect(150, -54, 170, -40), rect(94, -20, 104.5, 9.5),
    ...STILT_PAVILIONS.map(([zc, , , d]) => rect(60, zc - d / 2 - 2, 72, zc + d / 2 + 2))];
  let lit = 0;
  for (const [k, [ring, y0, y1]] of ([[L, FLOOR.quay, FLOOR.lower - 0.8], [U, FLOOR.lower, FLOOR.upper - 0.8], [C, FLOOR.upper, FLOOR.crown - 1.4]] as Array<[Vec2[], number, number]>).entries())
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]), n: Vec2 = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
      if (l >= 7 && (n[0] < -0.6 || n[1] > 0.6)) lit += blindArcade(m, a, b, n, y0, y1, 50 + 17 * k + i, p => skips.some(r => inside(r, p)));
    }
  for (const pav of STILT_PAVILIONS) stiltPavilion(m, pav, FLOOR.lower + 0.2, 66);
  m.begin(1, "arch");
  westForecourt(m);

  // the Ethereum district: garden terraces behind the coves, cedar piling pavilions at each cove's head
  m.begin(1, "terrain");
  tier(m, DISTRICT_A, DISTRICT_A, DISTRICT_A.map(() => 4.4), FLOOR.quay - 0.5, 3.8, () => [P.ashlar, P.ashlar], sward);
  tier(m, DISTRICT_B, DISTRICT_B, DISTRICT_B.map(() => 6.4), 4.4, 5.8, () => [P.mossStone, P.mossStone], sward);
  const { shape, frame: f } = eth;
  for (let k = 1; k < shape.landings.length; k++) {
    const u = (shape.landings[k - 1][1] + shape.landings[k][0]) / 2, b0 = -1.5 - coveRecess(shape, u);
    m.begin(1, "arch");
    pavilion(m, f.at(u, b0 + 1.6), 0, 2.7, 6.2);
  }
  return lit;
}

// ------------------------------------------------------------------ outer chain islands

/** Seaward feature polygons (moles, horns, Canopus' rear islet) that follow an outer island's main outline in `land`. */
function featureCount(chain: string | null) {
  const h = chain ? marinas().find(x => x.port.chain === chain && x.port.isle) : undefined;
  return h ? outerLand(h.port, h.shape, h.origin).features.length : 0;
}

/**
 * Mineral and botanical signature of each Mediterranean port archetype (sRGB): beach, sea cliff (toe), mid slope,
 * upper slope / riser, crest, moss and lawn, plus its built stone (`wall`, `top`, `trim`) for moles, plazas and
 * parapets. Every pigment passes `!isAlarmScarlet()` (`validate.ts` and the tests prove it).
 */
export interface PortPalette { beach: string; toe: string; mid: string; upper: string; crest: string; moss: string; lawn: string;
  wall: string; wallShade: string; top: string; trim: string }
export const PORT_PALETTE: Record<Archetype, PortPalette> = {
  "alexandria-mouseion": { beach: P.sand, toe: BAS.deep, mid: BAS.mid, upper: P.moss, crest: P.lawn, moss: P.mossDeep, lawn: P.lawn,
    wall: P.lime, wallShade: P.limeShade, top: P.paving, trim: P.brassLit },
  "carthage-cothon": { beach: P.sand, toe: "#7d4d3f", mid: "#9e6b58", upper: "#8a6a4e", crest: P.lawn, moss: P.mossDeep, lawn: P.moss,
    wall: "#9e6b58", wallShade: "#7d4d3f", top: "#b98d74", trim: ink.bengaraOchre },
  "rhodes-mandraki": { beach: "#e2cb9c", toe: "#b89862", mid: "#d9be8c", upper: "#c4a774", crest: P.lawn, moss: P.moss, lawn: "#8a9a5e",
    wall: "#d9be8c", wallShade: "#b89862", top: "#e6d2a6", trim: P.brass },
  "thera-caldera": { beach: "#4a4a50", toe: "#2a2b31", mid: "#3b3a41", upper: "#efeae0", crest: "#5b5148", moss: "#56603f", lawn: "#6c7347",
    wall: "#efeae0", wallShade: "#d6cfc1", top: "#e6e0d4", trim: "#224d73" },
  "canopus-canal": { beach: "#ddd6c8", toe: "#a9a399", mid: "#cfc8be", upper: "#b9b2a7", crest: "#4f8a5c", moss: "#3f7a52", lawn: "#5d9461",
    wall: "#cfc8be", wallShade: "#a9a399", top: "#e2dcd2", trim: P.cedarLit },
  "zakros-minoan": { beach: "#dcc391", toe: "#a68246", mid: "#d4b06a", upper: "#c2a06a", crest: "#b8a072", moss: "#7f8a5a", lawn: "#949a63",
    wall: "#d4b06a", wallShade: "#a68246", top: "#dcc28c", trim: P.cedar },
  "samothrace-obelisk": { beach: "#8e8b94", toe: "#555566", mid: "#7a7888", upper: "#6a6878", crest: "#5d6650", moss: "#3e4f3c", lawn: "#55664a",
    wall: "#7a7888", wallShade: "#555566", top: "#9b98a6", trim: P.brassLit },
  "ortygia-bastion": { beach: "#3a4249", toe: "#2e3740", mid: "#3a444e", upper: "#46525b", crest: P.moss, moss: P.mossDeep, lawn: P.lawn,
    wall: "#dfd5c0", wallShade: "#c4b9a2", top: "#e8dfcc", trim: ink.seaJadeDay },
};

/**
 * Cove-frame waterfront lines (b, m) every archetype's terrain rings land on (quay -1.5 implied): the apron's back
 * (-6), the office terrace back (-25.5) and the archetype's own risers (pairs 0.6-0.7 m apart stand as vertical walls).
 */
const FRONTS: Partial<Record<Archetype, number[]>> = {
  "thera-caldera": [-6, -25.5, -26.2, -33, -33.7, -40.5, -41.2],
  "zakros-minoan": [-6, -25.5, -26.2, -31.3, -32],
  "samothrace-obelisk": [-6, -25.5, -26.2],
};
/**
 * P4-04 Samothrace's Hellenistic polygonal-masonry terraces: from the first tread's outer edge (`scales[0]`, where it
 * meets the cone) each further scale is a riser (a ring pair `gap` apart standing as a vertical polygonal-masonry wall)
 * lifting the next flat tread `riser` m (never more than 2.4 m), the last tread under the plaza's own apron.
 */
export const POLY_TERRACE = { scales: [0.6, 0.524, 0.451, 0.379, 0.307], gap: 0.004, riser: 2.4 };
/**
 * P4-04 Ortygia's stepped bastion: the obsidian sea cliff climbs to its parapets at `cliff` (ring scale), then a
 * narrow bench runs in to `bench` before the slope resumes toward the crown.
 */
export const ORTYGIA_BENCH = { cliff: 0.925, bench: 0.899, rise: 0.1 };
/** Extra inner ring scales (toward the ring centre) after the waterfront lines. */
const INNER: Partial<Record<Archetype, number[]>> = {
  "samothrace-obelisk": [POLY_TERRACE.scales[0], ...POLY_TERRACE.scales.slice(1).flatMap(t => [t + POLY_TERRACE.gap, t - POLY_TERRACE.gap])],
  "ortygia-bastion": [ORTYGIA_BENCH.cliff, 0.86],
  "canopus-canal": [],
};
/**
 * P4-04 the outer cliffs' flat-faceted cleavage: steep natural slope quads subdivide at least CLEAVE.n and their new
 * stations stand on oblique cleavage planes `lo..hi` m over the collision core (so the skin never sinks under it and
 * never lifts past OUTER_BUMP over its own plane), biased up (asymmetric: ledges, not pits). `steep`: rise / run.
 */
export const CLEAVE = { n: 2, steep: 1.05, lo: 0.04, hi: 0.55 };
const cleave = (x: number, z: number) => {
  const t = 0.5 + 0.5 * Math.sin(0.83 * x - 0.57 * z + 2.1 * Math.sin(0.19 * x + 0.23 * z));
  return CLEAVE.lo + (CLEAVE.hi - CLEAVE.lo) * t ** 0.6;
};
/** Thera's caldera terraces and Zakros' palace benches: waterfront height (m) behind cove-frame line b. */
function terraceFront(arch: Archetype, b: number, E: number) {
  if (arch === "thera-caldera") return b > -26.1 ? 2.2 : b > -33.35 ? 8.6 : b > -40.85 ? 15.4 : E;
  if (arch === "zakros-minoan") return b > -26.1 ? 2.2 : b > -31.65 ? 9.6 : E;
  return null;
}

/** Outer-island terrain clamps: the harbour office terrace, and the monument plaza levelled into the hill. */
function plazaClamp(plaza: PortMonumentAnchorV3, [x, z]: Vec2) {
  const c = Math.cos(plaza.yawRad), s = Math.sin(plaza.yawRad), dx = x - plaza.position[0], dz = z - plaza.position[2];
  const u = dx * c - dz * s, t = dx * s + dz * c, [W, D] = plaza.footprint;
  const d = Math.hypot(Math.max(0, Math.abs(u) - W / 2 - PLAZA_STEP), Math.max(0, Math.abs(t) - D / 2 - PLAZA_STEP));
  return plaza.position[1] - 2 + Math.max(0, d - 10) * 0.9;
}
/**
 * The ground a monument plaza is bedded on: a level apron 2 m under its top within PLAZA_FILL[0] of the outer course,
 * then a battered embankment falling PLAZA_FILL[1] m per metre into the hillside (so no plaza stands on a sheer box).
 */
export const PLAZA_FILL: [number, number] = [2, 0.72];
function plazaFill(plaza: PortMonumentAnchorV3, [x, z]: Vec2) {
  const c = Math.cos(plaza.yawRad), s = Math.sin(plaza.yawRad), dx = x - plaza.position[0], dz = z - plaza.position[2];
  const u = dx * c - dz * s, t = dx * s + dz * c, [W, D] = plaza.footprint;
  const d = Math.hypot(Math.max(0, Math.abs(u) - W / 2 - PLAZA_STEP), Math.max(0, Math.abs(t) - D / 2 - PLAZA_STEP));
  return plaza.position[1] - 2 - Math.max(0, d - PLAZA_FILL[0]) * PLAZA_FILL[1];
}
/** The outer islands' crown ring scale, and how far (m) their collision core lies under the visible skin. */
const CROWN_SCALE = 0.14, OUTER_DROP = 0.12;
/** The visible slope skin keeps 4 cm to OUTER_BUMP m over the plane of the core triangle it subdivides. */
const OUTER_BUMP = 0.55;
const dot3 = (w: number[], v: number[]) => w[0] * v[0] + w[1] * v[1] + w[2] * v[2];
/**
 * A skin over one core triangle (corners at skin height): subdivided n x n, each new station at `height(x, z, plane,
 * weights)` (the caller holds it over the parent's plane), coloured per vertex; stations on `straight` edges (edge e
 * runs corner e to corner e + 1) stay on the plane so a coarser neighbour never cracks. Winding follows the parent.
 */
function subdivide(m: Mesher, P3: Vec3[], n: number, straight: boolean[], height: (x: number, z: number, plane: number, w: number[]) => number,
  color: (x: number, z: number, y: number, w: number[]) => string) {
  const grid: Array<Array<{ p: Vec3; c: string }>> = [];
  for (let a = 0; a <= n; a++) {
    grid.push([]);
    for (let b = 0; a + b <= n; b++) {
      const w = [a / n, b / n, (n - a - b) / n], x = dot3(w, P3.map(p => p[0])), z = dot3(w, P3.map(p => p[2])), plane = dot3(w, P3.map(p => p[1]));
      const corner = a === n || b === n || a + b === 0, flat = corner || (a + b === n && straight[0]) || (a === 0 && straight[1]) || (b === 0 && straight[2]);
      const y = flat ? plane : height(x, z, plane, w);
      grid[a].push({ p: [x, y, z], c: color(x, z, y, w) });
    }
  }
  // (V(a, b), V(a + 1, b), V(a, b + 1)) keeps the parent's winding (corner 0 at a = n, corner 1 at b = n)
  for (let a = 0; a < n; a++) for (let b = 0; a + b < n; b++) {
    const A = grid[a][b], B = grid[a + 1][b], C = grid[a][b + 1];
    m.tri(C.p, A.p, B.p, [C.c, A.c, B.c]);
    if (a + b + 1 < n) { const D = grid[a + 1][b + 1]; m.tri(B.p, D.p, C.p, [B.c, D.c, C.c]); }
  }
}

/**
 * P4-04 a Hellenistic polygonal-masonry riser face (never ishigaki): the course's quad broken on a bent joint into two
 * irregular blocks round an off-centre point set `POLY_PROUD` m proud of the face (rusticated, so the relief never
 * lies in the plane of the collision core behind it), the blocks in two of the archetype's stones.
 */
export const POLY_PROUD = 0.14;
function polygonalCourse(m: Mesher, A: Vec3, B: Vec3, C: Vec3, D: Vec3, centre: Vec2, pal: PortPalette, seed: number) {
  const u = 0.38 + 0.24 * (noise(seed, 1) + 1) / 2, v = 0.3 + 0.4 * (noise(seed, 2) + 1) / 2;
  const at = (i: number) => lerp(lerp(A[i], D[i], u), lerp(B[i], C[i], u), v);
  const ox = at(0) - centre[0], oz = at(2) - centre[1], l = Math.hypot(ox, oz) || 1;
  const P: Vec3 = [at(0) + ox / l * POLY_PROUD, at(1), at(2) + oz / l * POLY_PROUD], out: Vec3 = [ox / l, 0, oz / l];
  const [t0, t1] = seed % 2 ? [pal.wall, pal.mid] : [pal.wallShade, pal.wall];
  for (const [k, [p, q]] of ([[A, B], [B, C], [C, D], [D, A]] as Array<[Vec3, Vec3]>).entries()) m.triH(p, q, P, k < 2 ? t0 : t1, out);
}

function outerIsland(m: Mesher, w: World, port: ReturnType<typeof marinas>[number]) {
  const { port: spec, shape, frame: f } = port, isle = spec.isle!, E = spec.elevation, arch = isle.archetype, pal = PORT_PALETTE[arch];
  const island = w.islands.find(i => i.chain === spec.chain)!, plaza = w.archipelago.portMonuments!.find(p => p.chain === spec.chain)!;
  const coast0 = byAngle(island.land[0].outer, island.center);
  // the waterline: a ~4 m spline (OUTER_STRIDE times the stations of the inland rings, which keep the authored pitch)
  const dense = splineRings([coast0], OUTER_STEP, [], 0.75, OUTER_STRIDE).rings[0], coast = dense.filter((_, i) => i % OUTER_STRIDE === 0);
  // Scale rings about a point set back from the island centre: the crown peaks inland, the waterfront stays a terrace.
  // Samothrace's cone rises about its summit plaza instead.
  const [ca, cb] = f.toLocal(island.center), back = 0.24 * isle.rn;
  let c = arch === "samothrace-obelisk" ? [plaza.position[0], plaza.position[2]] as Vec2 : f.at(ca - isle.headland * 0.08 * isle.ru, cb - back);
  const sweep = coast0.map(q => Math.atan2(q[1] - c[1], q[0] - c[0]));
  if (sweep.some((t, i) => i && t < sweep[i - 1])) c = island.center;
  const cbb = f.toLocal(c)[1];
  // rings land on exact cove-frame lines along the waterfront: quay, -6 (apron), -25.5 (terrace back), archetype risers
  // (and the extra inner rings), sorted strictly inward so no ring folds back over the one before it; lines that fall
  // inside the crown's own ring are left to the crown
  const fronts = FRONTS[arch] ?? [-6, -25.5];
  const scales = [1, ...[0.97, ...fronts.map(b => (b - cbb) / (-1.5 - cbb)), ...(INNER[arch] ?? [])]
    .filter(s => s < 0.995 && s > CROWN_SCALE + 0.03).sort((a, b) => b - a).filter((s, i, a) => !i || a[i - 1] - s > 0.004), CROWN_SCALE];
  const office = w.civic.find(p => p.kind === "harbour-office:" + island.id.slice(7))!;
  const [ox, , oz] = office.position, oc = Math.cos(office.rotationY), os = Math.sin(office.rotationY);
  const front = (p: Vec2) => {
    const [a, b] = f.toLocal(p);
    return { a, b, wA: clamp01((a - (shape.aLo - 26)) / 8) * clamp01((shape.aHi + 26 - a) / 8) * (b > -40 ? 1 : 0) };
  };
  /** Natural (non-waterfront) height of ring k at scale s. */
  const natural = (p: Vec2, s: number, k: number, i: number) => {
    const t = Math.atan2(p[1] - c[1], p[0] - c[0]);
    if (arch === "thera-caldera") {
      // a steep dark volcanic outer rim to the caldera crest, the crown dipping a little behind it
      return 0.7 + (E - 0.7) * smooth((1 - s) / 0.2) ** 0.7 * (s < 0.3 ? 0.94 : 1);
    }
    if (arch === "zakros-minoan") return [0.7, 1.25, 4.8, 4.8, 9.6, 9.6, E, E][Math.min(k, 7)];
    if (arch === "samothrace-obelisk") {
      // polygonal-masonry cone: straight facets to the first terrace, alternate courses kicked out into zig-zag retaining
      // steps; above it (P4-04) flat treads behind POLY_TERRACE risers
      const cone = (q: number) => 0.7 + (E - 0.6 - 0.7) * clamp01((1 - q) / 0.8) ** 1.05, [s0, ...risers] = POLY_TERRACE.scales;
      if (s > s0) return 0.7 + (cone(s) - 0.7) * (k % 2 ? 1.04 : 0.97);
      // each tread level with the plaza's embankment at its inner lip (so the embankment never rounds it off), each
      // riser at most POLY_TERRACE.riser; the innermost tread beds the plaza at its apron
      const fillAt = (t: number) => plazaFill(plaza, [c[0] + (p[0] - c[0]) * t / s, c[1] + (p[1] - c[1]) * t / s]);
      let T = -Infinity;
      for (const t of risers) {
        const lip = fillAt(t + POLY_TERRACE.gap);
        T = T === -Infinity ? lip : Math.min(lip, T + POLY_TERRACE.riser);
        if (s > t) return T;
      }
      return Math.min(T + POLY_TERRACE.riser, plaza.position[1] - 2);
    }
    if (arch === "ortygia-bastion") {
      // (P4-04) the bench: the cliff reaches the bench's height at ORTYGIA_BENCH.cliff, which rises only `rise` of the
      // way on to ORTYGIA_BENCH.bench, the slope resuming beyond it
      const { cliff, bench, rise } = ORTYGIA_BENCH, u = 1 - s, uc = 1 - cliff, ub = 1 - bench;
      const v = u < uc ? u * ub / uc : u < ub ? ub + (u - uc) * rise : u + (ub - uc) * rise;
      return 0.7 + (E - 0.7) * smooth(v / 0.13) ** 0.55 * (0.92 + 0.08 * v);
    }
    // multi-ridge crown: two or three spurs and saddles about the peak, rising inland (Carthage's rounder dome)
    const amp = arch === "carthage-cothon" ? 0.4 : 1;
    const ridge = 0.55 + amp * (0.25 * Math.cos(2 * t + 1.3 * isle.seed) + 0.2 * Math.cos(3 * t + 2.1 * isle.seed)) + (1 - amp) * 0.25;
    const crown = E * Math.min(1, 0.45 + 0.55 * (1 - s) ** 0.6 * (0.6 + 0.4 * ridge)) * (1 + 0.05 * Math.sin(5 * t + 13 * isle.seed + 0 * i));
    return 0.7 + (Math.min(E, crown) - 0.7) * smooth((1 - s) / 0.3) ** 0.8;
  };
  // (the plaza's embankment never reaches the sea cliff: it fades out over the outer rings)
  const H = (p: Vec2, s: number, k: number, i: number) => {
    const { b, wA } = front(p), nat = natural(p, s, k, i);
    const stepped = terraceFront(arch, b, E);
    const cap = stepped ?? (arch === "samothrace-obelisk" ? (b > -26.1 ? 2.2 : nat) : b > -26 ? 2.2 : lerp(2.2, E, clamp01((-26 - b) / 7)));
    const h = lerp(nat, cap, wA);
    // the harbour office terrace: ground within reach of its plinth stays on the quay apron
    const dx = p[0] - ox, dz = p[1] - oz, u = dx * oc - dz * os, tt = dx * os + dz * oc;
    const d = Math.hypot(Math.max(0, Math.abs(u) - office.footprint[0] / 2), Math.max(0, Math.abs(tt) - office.footprint[1] / 2));
    return Math.min(Math.max(h, plazaFill(plaza, p) - 120 * Math.max(0, s - 0.86)), 2.2 + Math.max(0, d - (stepped === null ? 17 : 10)) * 1.2, plazaClamp(plaza, p));
  };
  /** H between rings: fractional ring index kf blends the archetype's per-ring rules (Zakros' benches, Samothrace's courses). */
  const Hf = (p: Vec2, s: number, kf: number) => {
    const k0 = Math.floor(kf + 1e-9), t = kf - k0;
    return t < 1e-6 ? H(p, s, k0, 0) : lerp(H(p, s, k0, 0), H(p, s, k0 + 1, 0), t);
  };
  // Samothrace's facets: alternate courses turn a few degrees about the summit (zig-zag retaining facets)
  // (a riser pair, scales under 0.03 apart, turns together: rings turned apart would cross)
  const course = scales.map((_, k) => scales.slice(1, k + 1).filter((s, i) => scales[i] - s >= 0.03).length);
  // (P4-04: the narrower terraces' treads turn less, so the closer rings never cross)
  const twist = (k: number) => arch === "samothrace-obelisk" && k >= 4 ? (course[k] % 2 ? 1 : -1) * (scales[k] < POLY_TERRACE.scales[0] ? 0.012 : 0.03) : 0;
  // radial jitter as a smooth function of bearing alone (rolling spurs, never station-to-station facet noise), the same
  // factor on every inland ring so no ring ever crosses its neighbour (a fold would bury the skin under its own core)
  const ring = (s: number, k: number, from = coast) => from.map((q, i): Vec3 => {
    const tq = Math.atan2(q[1] - c[1], q[0] - c[0]);
    const j = s < 0.99 && s > 0.2 && arch !== "zakros-minoan" ? 1 + 0.028 * (0.6 * Math.sin(4 * tq + 5 * isle.seed) + 0.4 * Math.sin(9 * tq + 2 * isle.seed)) : 1;
    let dx = (q[0] - c[0]) * s * j, dz = (q[1] - c[1]) * s * j;
    const r = twist(k);
    if (r) [dx, dz] = [dx * Math.cos(r) - dz * Math.sin(r), dx * Math.sin(r) + dz * Math.cos(r)];
    const p: Vec2 = [c[0] + dx, c[1] + dz];
    return v3(p, s === 0.97 ? Math.max(1.25, H(p, s, k, i)) : H(p, s, k, i));
  });
  m.begin(2, "terrain").smoothed();
  const rs = scales.map((s, k) => ring(s, k)), toe = ring(1, 0, dense), drop = (r: Vec3[]) => r.map((p): Vec3 => [p[0], p[1] - OUTER_DROP, p[2]]);
  // waterfront bands are quay apron paving; elsewhere the archetype's beach, sea cliff, slopes, risers and crown
  const quayAt = (p: Vec3) => front([p[0], p[2]]).wA > 0.5 && p[1] < 2.3;
  const quay = (r: Vec3[]) => (i: number) => quayAt(r[i]);
  // the drowned skirt and the beach on the ~4 m waterline are the visible skin (relief); the solid shore under the
  // beach is the skin's own fan OUTER_DROP lower, so picking and the camera meet the shore from the toe up
  const beach = (a: Vec3, _b: Vec3, hi: Vec3) => quayAt(hi) ? P.limeShade : patch(a[0], a[2]) > 0.5 ? P.sandWet : pal.beach;
  m.as("relief");
  const sk = skirt(c, dense, 2.6, -4.5), skirtInk = arch === "thera-caldera" || arch === "ortygia-bastion" ? pal.toe : P.sandWet;
  m.band(sk, toe, skirtInk);
  // where the toe stands high (a quay edge, a caldera or bastion sea cliff) the skirt's face above the sea is solid too
  m.as("terrain");
  for (let i = 0; i < toe.length; i++) {
    const j = (i + 1) % toe.length;
    if (Math.max(toe[i][1], toe[j][1]) < 1) continue;
    m.clipTri(sk[i], toe[i], toe[j], OUTER_DROP - 0.05, OUTER_DROP, skirtInk);
    m.clipTri(sk[i], toe[j], sk[j], OUTER_DROP - 0.05, OUTER_DROP, skirtInk);
  }
  m.as("relief");
  m.bandStrided(toe, rs[1], beach);
  m.as("terrain").bandStrided(drop(toe), drop(rs[1]), beach);
  // the rings nest: every band quad keeps the first one's winding (a fold would bury the skin under its own core)
  const orient3 = (p: Vec3, q: Vec3, r: Vec3) => (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]);
  const sense = Math.sign(orient3(rs[1][0], rs[2][0], rs[2][1]));
  for (let k = 0; k + 1 < rs.length; k++) for (let i = 0; i < rs[k].length; i++) {
    const j = (i + 1) % rs[k].length, A = rs[k][i], B = rs[k + 1][i], C = rs[k + 1][j], D = rs[k][j];
    if (orient3(A, B, C) * sense < 0 || orient3(A, C, D) * sense < 0) throw Error(`Folded terrain ring ${k} at station ${i} on ${spec.chain}`);
  }
  /** Masonry, risers and quay paving keep crisp per-face pigments; null for natural slope (per-vertex tone). */
  const built = (k: number, loI: Vec3, loJ: Vec3, hiI: Vec3, hiJ: Vec3, i: number): string | null => {
    const rise = (hiI[1] + hiJ[1] - loI[1] - loJ[1]) / 2, run = Math.hypot(hiI[0] - loI[0], hiI[2] - loI[2]), y = (loI[1] + hiI[1]) / 2;
    if (quayAt(hiI)) return k === 1 ? P.paving : P.limeShade;
    // whitewashed Cycladic terrace walls with Prussian-blue doors; Minoan ashlar benches; polygonal masonry courses;
    // the bastion's obsidian cliff faces
    if (arch === "thera-caldera" && rise > 2.4 && run < 4 && y > 3) return i % 7 === 3 ? pal.trim : pal.upper;
    if (arch === "zakros-minoan" && rise > 2.4) return i % 2 ? pal.wallShade : pal.mid;
    if (arch === "samothrace-obelisk" && k > 2 && rise / Math.max(0.5, run) > 1.1) return (i + k) % 2 ? pal.mid : pal.toe;
    // (Ortygia's obsidian cliffs are natural ground since P4-04: subdivided and cleaved like every outer sea cliff)
    return null;
  };
  /**
   * Natural ground, per vertex: a vegetated tone (lawn, moss and the archetype's earth by low-frequency patches) easing
   * into the archetype's rock with steepness and toward the sea cliff, never a per-facet flip.
   */
  const tone = (x: number, z: number, y: number, steep: number, kf: number) => {
    const v = patch(x + 37 * isle.seed, z), rock = smooth((steep - 0.6) / 0.75), shore = smooth((2.3 - kf) / 1.1);
    const greens = (wet: string, dry: string, k0: number) => mixHex(dry, wet, smooth((v - k0) / 0.7));
    const green = arch === "thera-caldera" ? (y > E - 3 ? greens(pal.moss, pal.crest, 0.2) : greens(pal.lawn, pal.wallShade, -0.2))
      : arch === "zakros-minoan" ? greens(pal.lawn, pal.crest, 0.1)
        : arch === "samothrace-obelisk" ? greens(pal.moss, pal.upper, 0.3)
          : mixHex(greens(pal.moss, pal.lawn, -0.3), pal.upper, smooth((-v - 1.2) / 0.5) * 0.7);
    const stone = arch === "zakros-minoan" || arch === "thera-caldera" ? pal.mid : mixHex(pal.mid, P.earth, smooth((v - 0.9) / 0.5) * 0.6);
    return mixHex(green, mixHex(stone, pal.toe, shore), Math.max(rock, 0.85 * shore));
  };
  const steepAt = (p: Vec2, s: number, kf: number) => {
    const d = 0.025, at = (t: number): Vec2 => [c[0] + (p[0] - c[0]) * t / s, c[1] + (p[1] - c[1]) * t / s];
    const run = Math.hypot(p[0] - c[0], p[1] - c[1]) * 2 * d / Math.max(s, 0.05);
    return Math.abs(Hf(at(s + d), s + d, Math.max(0, kf - 0.3)) - Hf(at(Math.max(0.01, s - d)), Math.max(0.01, s - d), kf + 0.3)) / Math.max(0.5, run);
  };
  /**
   * The slope skin over one core triangle (corners at skin height, their ring scale and index): subdivided n x n, each
   * new station at the archetype's own height between the rings, held 4 cm to OUTER_BUMP m over the core triangle's
   * plane (so the core never shows through and never lies more than OUTER_BUMP + OUTER_DROP under the skin); stations
   * on `straight` edges (ring edges, and edges shared with masonry) stay on the plane, so neighbours never crack.
   */
  const skinTri = (P3: Vec3[], S: number[], K: number[], n: number, straight: boolean[], cleft = false) => subdivide(m, P3, n, straight,
    (x, z, plane, w) => Math.min(plane + OUTER_BUMP, Math.max(plane - OUTER_DROP + 0.04, cleft ? plane - OUTER_DROP + cleave(x, z) : Hf([x, z], dot3(w, S), dot3(w, K)))),
    (x, z, y, w) => tone(x, z, y, steepAt([x, z], dot3(w, S), dot3(w, K)), dot3(w, K)));
  // the slopes: a coarse solid core (terrain, BVH) OUTER_DROP under a subdivided relief skin with per-vertex tones;
  // masonry walls, risers and quay paving are the same quad in both, crisp per face
  for (let k = 1; k < rs.length - 1; k++) {
    const lo = rs[k], hi = rs[k + 1], N = lo.length;
    const width = [...lo.keys()].map(i => Math.hypot(hi[i][0] - lo[i][0], hi[i][2] - lo[i][2])).sort((a, b) => a - b)[N >> 1];
    const n = Math.max(1, Math.min(3, Math.round(width / 8.5)));
    const kinds = [...lo.keys()].map(i => built(k, lo[i], lo[(i + 1) % N], hi[i], hi[(i + 1) % N], i));
    // P4-04 steep natural quads (the sea cliffs) subdivide at least CLEAVE.n and cleave into flat facets
    const cleft = [...lo.keys()].map(i => {
      const j = (i + 1) % N, rise = Math.abs(hi[i][1] + hi[j][1] - lo[i][1] - lo[j][1]) / 2, run = Math.hypot(hi[i][0] - lo[i][0], hi[i][2] - lo[i][2]);
      return !kinds[i] && rise / Math.max(0.5, run) > CLEAVE.steep;
    });
    const nOf = (i: number) => cleft[i] ? Math.max(n, CLEAVE.n) : n;
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N, kind = kinds[i], ids = [lo[i], hi[i], hi[j], lo[j]];
      const [A, B, C, D] = ids, [a, b, cc, d] = drop(ids);
      // core: the band's quad as (lo_i, hi_i, hi_j) + (lo_i, hi_j, lo_j)
      const coreTone = kind ?? tone((A[0] + C[0]) / 2, (A[2] + C[2]) / 2, (A[1] + C[1]) / 2, Math.abs(C[1] - A[1]) / Math.max(0.5, Math.hypot(C[0] - A[0], C[2] - A[2])), k + 0.5);
      m.as("terrain");
      m.tri(a, b, cc, coreTone);
      m.tri(a, cc, d, coreTone);
      m.as("relief");
      if (kind && arch === "samothrace-obelisk" && k > 2 && (i + k) % 2 === 0 && !quayAt(B)) { polygonalCourse(m, A, B, C, D, c, pal, i + 7 * k); continue; }
      if (kind) { m.quad(A, B, C, D, kind); continue; }
      // radial edges stay straight against masonry, and wherever the neighbour subdivides or cleaves differently
      const h = (o: number) => !!kinds[o] || nOf(o) !== nOf(i) || cleft[o] !== cleft[i], edgeI = h((i - 1 + N) % N), edgeJ = h(j);
      skinTri([A, B, C], [scales[k], scales[k + 1], scales[k + 1]], [k, k + 1, k + 1], nOf(i), [edgeI, true, false], cleft[i]);
      skinTri([A, C, D], [scales[k], scales[k + 1], scales[k]], [k, k + 1, k], nOf(i), [false, edgeJ, true], cleft[i]);
    }
  }
  m.as("terrain");
  // the crown: a flat collision core under a rolling relief lawn (stations over the core's own surface), level at the
  // harbour office, the monument plaza and the banner mast
  const crown = rs[rs.length - 1], crownTone = (x: number, z: number) => mixHex(pal.moss, pal.lawn, smooth((patch(x + 37 * isle.seed, z) + 0.1) / 0.8));
  const mast = bannerMasts(w).find(b => b.chain === spec.chain)?.position, plazaRing = plazaCourse(plaza, 4);
  const officeRing = box([ox, oz], office.rotationY, office.footprint[0] + 12, office.footprint[1] + 12);
  const level = (x: number, z: number) => Math.min(lineDist([x, z], crown.map((p): Vec2 => [p[0], p[2]])),
    inside(plazaRing, [x, z]) ? 0 : lineDist([x, z], plazaRing), inside(officeRing, [x, z]) ? 0 : lineDist([x, z], officeRing),
    mast ? Math.hypot(x - mast[0], z - mast[1]) - 5 : Infinity);
  // the core cap (OUTER_DROP under the ring) and the lawn are the same Delaunay triangles: the lawn subdivides each one,
  // its stations rolling 6-56 cm over the cap's own plane, so the core never shows through on a sloping crown
  const flatCrown = crown.map((p): Vec2 => [p[0], p[2]]);
  const capTris = delaunayFlip(flatCrown, ShapeUtils.triangulateShape(flatCrown.map(p => new Vector2(p[0], p[1])), []).map(t => [...t]));
  const edgeOf = (a: number, b: number) => Math.abs(a - b) === 1 || Math.abs(a - b) === crown.length - 1;
  for (const t of capTris) {
    const [A, B, C] = t.map(i => crown[i]), up = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]), ids = up >= 0 ? t : [t[0], t[2], t[1]];
    const P3 = ids.map(i => crown[i]);
    m.as("terrain").tri(...drop(P3) as [Vec3, Vec3, Vec3], P3.map(p => crownTone(p[0], p[2])) as [string, string, string]);
    m.as("relief");
    subdivide(m, P3, 3, [edgeOf(ids[0], ids[1]), edgeOf(ids[1], ids[2]), edgeOf(ids[2], ids[0])],
      (x, z, plane) => plane + 0.06 + 0.5 * (0.5 + 0.5 * roll(x, z, isle.seed)) * smooth((level(x, z) - 0.8) / 7), (x, z) => crownTone(x, z));
  }
  m.as("terrain");
  if (arch === "ortygia-bastion") {
    // pale limestone bastion parapets crowning the obsidian cliff tops, a jade trim along their copings (ornament)
    const r = rs[2], mid = (q: Vec3, o: Vec3): Vec2 => [(q[0] + o[0]) / 2, (q[2] + o[2]) / 2];
    m.as("ornament");
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length];
      if (quay(r)(i) || quay(r)((i + 1) % r.length) || Math.min(a[1], b[1]) < 8 || front(mid(a, b)).wA > 0.2) continue;
      const out: Vec3 = [mid(a, b)[0] - c[0], 0, mid(a, b)[1] - c[1]];
      m.quad([a[0], a[1] - 0.6, a[2]], [b[0], b[1] - 0.6, b[2]], [b[0], b[1] + 1.2, b[2]], [a[0], a[1] + 1.2, a[2]], i % 2 ? pal.wall : pal.wallShade, out);
      m.quad([a[0], a[1] + 1.2, a[2]], [b[0], b[1] + 1.2, b[2]], [b[0], b[1] + 1.5, b[2]], [a[0], a[1] + 1.5, a[2]], pal.trim, out);
    }
    m.as("terrain");
  }
}

/**
 * Thera's cascading Cycladic village: whitewashed cube houses on the caldera terraces above the quay, Prussian-blue
 * doors and a few blue domes (ornament), seated on the built ground and clear of the plaza and the office terrace.
 */
function cycladicHouses(m: Mesher, g: Ground, port: ReturnType<typeof marinas>[number], keep: (q: Vec2) => boolean) {
  const { port: spec, shape, frame: f } = port, pal = PORT_PALETTE["thera-caldera"], out: Array<{ p: Vec2; r: number }> = [];
  m.begin(2, "ornament");
  let k = 0;
  for (const b of [-29.6, -37.1, -44.5]) for (let a = shape.aLo - 16; a <= shape.aHi + 16; a += 7.5) {
    const p = f.at(a + 2 * noise(31, k), b), y = g.seat(p[0], p[1]);
    k++;
    if (!(y > 4) || keep(p)) continue;
    const ys = [[-2.6, -2.2], [2.6, -2.2], [2.6, 2.2], [-2.6, 2.2]].map(([u, t]) => g.seat(...local(p, spec.facing, [u, t]))).concat(y);
    if (Math.max(...ys) - Math.min(...ys) > 0.9) continue;
    const wd = 4.2 + 1.2 * ((k * 7) % 3) / 2, h = 3 + 0.8 * ((k * 5) % 3) / 2, y0 = Math.min(...ys) - 0.4;
    m.box(p, spec.facing, wd, 4, y0, y0 + 0.4 + h, k % 3 ? pal.wall : pal.wallShade, pal.top);
    const door = (u: number, t: number, hh: number) => v3(local(p, spec.facing, [u, t]), y0 + 0.4 + hh);
    m.quad(door(-0.55, 2.03, 0), door(0.55, 2.03, 0), door(0.55, 2.03, 2), door(-0.55, 2.03, 2), pal.trim, [Math.sin(spec.facing), 0, Math.cos(spec.facing)]);
    if (k % 4 === 1) {
      const top = y0 + 0.4 + h, ring = octagon(p, 1.5, spec.facing).map(q => v3(q, top)), apex = v3(p, top + 1.4);
      for (let i = 0; i < 8; i++) m.tri(ring[i], apex, ring[(i + 1) % 8], i % 2 ? pal.trim : "#2b5b85");
    }
    out.push({ p, r: Math.hypot(wd, 4) / 2 + 1 });
  }
  return out;
}

/** Cross-section ribbon along a spine: `profile` rows of [offset across (-1 left .. 1 right, of the half width), y]. */
function ribbonMesh(m: Mesher, f: ReturnType<typeof marinas>[number]["frame"], spine: Vec2[], widths: number[],
  profile: (i: number) => Vec2[], color: (band: number, i: number) => string) {
  const pts = spine.map(([a, b]) => f.at(a, b)), rows: Vec3[][] = [];
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[Math.min(pts.length - 1, i + 1)];
    const dx = p1[0] - p0[0], dz = p1[1] - p0[1], l = Math.hypot(dx, dz), h = widths[i] / 2;
    rows.push(profile(i).map(([o, y]): Vec3 => [pts[i][0] - dz / l * h * o, y, pts[i][1] + dx / l * h * o]));
  }
  for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j + 1 < rows[i].length; j++)
    m.quad(rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j], color(j, i), [0, 1, 0]);
  // the seaward tip: a fan from the last row to its point
  const k = pts.length - 1, a = pts[k - 1], b = pts[k], l = Math.hypot(b[0] - a[0], b[1] - a[1]), reach = widths[k] * 0.55;
  const last = rows[k], tip = last.reduce((t, q) => Math.max(t, q[1]), -9) * 0.5;
  const apex: Vec3 = [b[0] + (b[0] - a[0]) / l * reach, Math.max(-3.5, Math.min(tip, last[0][1])), b[1] + (b[1] - a[1]) / l * reach];
  for (let j = 0; j + 1 < last.length; j++) m.triH(last[j], last[j + 1], apex, color(j, k), [b[0] - a[0], 1, b[1] - a[1]]);
  return rows;
}

/**
 * The outer islands' seaward landforms: cothon and Mandraki moles (dressed stone, arch bucket, tops at quay height) and
 * Thera's volcanic caldera horns (terrain ridges, the crest stepping down to the sea); Canopus' rear islet over its
 * canal with an intra-island marble foot-arch (never a bridge to another chain).
 */
function outerFeatures(m: Mesher, port: ReturnType<typeof marinas>[number]) {
  const { port: spec, shape, origin, frame: f } = port, arch = spec.isle!.archetype, pal = PORT_PALETTE[arch];
  const { features } = outerLand(spec, shape, origin);
  for (const x of features) {
    if (x.kind === "mole") {
      const top = arch === "carthage-cothon" ? 2.6 : 3;
      m.begin(2, "arch");
      ribbonMesh(m, f, x.spine, x.widths, () => [[-1, -3.5], [-1, top], [1, top], [1, -3.5]],
        (band, i) => band === 1 ? pal.top : (band + i) % 2 ? pal.wall : pal.wallShade);
    } else if (x.kind === "horn") {
      const n = x.spine.length, crest = (i: number) => lerp(spec.elevation * 0.82, 4.2, (i / (n - 1)) ** 1.3);
      m.begin(2, "terrain");
      ribbonMesh(m, f, x.spine, x.widths, i => [[-1.25, -3.5], [-1, 0.6], [-0.45, crest(i) * 0.62], [0, crest(i)], [0.5, crest(i) * 0.55], [1, 0.6], [1.25, -3.5]],
        (band, i) => band === 0 || band === 5 ? pal.toe : band === 2 || band === 3 ? (i % 2 ? pal.crest : pal.mid) : pal.toe);
    } else {
      // Canopus' rear islet: pale marble sea cliffs under an emerald mossy crown of umbrella pines
      const ring0 = orient(x.outer), cc = centroid(ring0), seed = spec.isle!.seed;
      const at = (s: number, y: (i: number) => number) => ring0.map((p, i) => v3([lerp(cc[0], p[0], s), lerp(cc[1], p[1], s)], y(i)));
      m.begin(2, "terrain");
      const toe = at(1, () => 0.7), cliff = at(0.86, i => 7.5 + 0.8 * noise(seed + 3, i)), shoulder = at(0.55, i => 12.5 + noise(seed + 5, i)), top = at(0.22, () => 14.5);
      m.as("relief").band(skirt(cc, ring0, 2.4, -4), toe, pal.beach);
      m.as("terrain").smoothed();
      m.band(toe, cliff, i => i % 3 ? pal.mid : pal.toe);
      m.band(cliff, shoulder, i => patch(cliff[i][0], cliff[i][2]) > 0.2 ? pal.moss : pal.upper);
      m.band(shoulder, top, i => patch(top[i][0], top[i][2]) > -0.4 ? pal.lawn : pal.moss);
      m.cap(top, pal.crest);
    }
  }
}

/** The Canopus foot-arch: a pale marble span across the canal between the island's own two halves (ornament). */
function canopusArch(m: Mesher, g: Ground, port: ReturnType<typeof marinas>[number]) {
  const { port: spec, frame: f } = port, pal = PORT_PALETTE["canopus-canal"];
  {
    const a0 = f.toLocal(spec.at!)[0] + CANOPUS.arch, lineB = CANOPUS.b0 + CANOPUS.slope * CANOPUS.arch;
    const feet = [f.at(a0, lineB + CANOPUS.half + 3.5), f.at(a0, lineB - CANOPUS.half - 3.5)];
    const ys = feet.map(([x, z]) => g.seat(x, z));
    if (!(ys[0] > 0.5 && ys[1] > 0.5)) throw Error("Canopus foot-arch has no footing: " + ys.join(", "));
    const yaw = Math.atan2(feet[1][0] - feet[0][0], feet[1][1] - feet[0][1]), crown = Math.max(...ys) + 2.6, n = 8;
    m.begin(2, "ornament");
    const pt = (k: number): Vec3 => {
      const t = k / n, q: Vec2 = [lerp(feet[0][0], feet[1][0], t), lerp(feet[0][1], feet[1][1], t)];
      return v3(q, lerp(ys[0], ys[1], t) + (crown - lerp(ys[0], ys[1], 0.5)) * Math.sin(Math.PI * t) + 0.6);
    };
    for (let k = 0; k < n; k++) {
      const a = pt(k), b = pt(k + 1), side = (p: Vec3, o: number): Vec3 => [p[0] + Math.cos(yaw) * o, p[1], p[2] - Math.sin(yaw) * o];
      m.quad(side(a, -1.6), side(b, -1.6), side(b, 1.6), side(a, 1.6), pal.top, [0, 1, 0]);
      for (const o of [-1.6, 1.6]) {
        m.quad(side(a, o), side(b, o), [side(b, o)[0], b[1] - 1.1, side(b, o)[2]], [side(a, o)[0], a[1] - 1.1, side(a, o)[2]], pal.wallShade, [Math.cos(yaw) * o, 0, -Math.sin(yaw) * o]);
        m.quad(side(a, o), side(b, o), [side(b, o)[0], b[1] + 0.9, side(b, o)[2]], [side(a, o)[0], a[1] + 0.9, side(a, o)[2]], k % 2 ? pal.wall : pal.trim, [Math.cos(yaw) * o, 0, -Math.sin(yaw) * o]);
      }
    }
  }
}

/**
 * Carthage's vaulted ship-sheds on the cothon moles' inner faces: a sloping slip apron under a barrel-vaulted roof per
 * bay, open to the basin (ornament: never in the BVH).
 */
function shipSheds(m: Mesher, port: ReturnType<typeof marinas>[number]) {
  const { port: spec, shape, origin, frame: f } = port, pal = PORT_PALETTE["carthage-cothon"];
  const { features } = outerLand(spec, shape, origin);
  m.begin(2, "ornament");
  for (const [k, x] of features.entries()) for (let i = 2; i + 1 < x.spine.length - (k ? 0 : 1); i++) {
    const [a0, b0] = x.spine[i], [a1, b1] = x.spine[i + 1], mid: Vec2 = [(a0 + a1) / 2, (b0 + b1) / 2];
    const c = f.at(mid[0], mid[1]), e0 = f.at(a0, b0), e1 = f.at(a1, b1), yaw = Math.atan2(e1[0] - e0[0], e1[1] - e0[1]);
    // the inner (basin) side of the spine
    const basin = f.at(30, 40), side = Math.sign((basin[0] - c[0]) * Math.cos(yaw) - (basin[1] - c[1]) * Math.sin(yaw)) || 1;
    const shed = local(c, yaw, [side * (x.widths[i] / 2 - 2.2), 0]), len = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) * 0.7;
    const at = (u: number, t: number, y: number): Vec3 => v3(local(shed, yaw, [u, t]), y);
    const arc = [[-2.2, 2.6], [-1.6, 4.2], [0, 4.9], [1.6, 4.2], [2.2, 2.6]] as Vec2[];
    for (let j = 0; j + 1 < arc.length; j++)
      m.quad(at(arc[j][0], -len / 2, arc[j][1]), at(arc[j + 1][0], -len / 2, arc[j + 1][1]), at(arc[j + 1][0], len / 2, arc[j + 1][1]),
        at(arc[j][0], len / 2, arc[j][1]), j % 2 ? pal.wallShade : ink.slateRoofRidge, [0, 1, 0]);
    for (const u of [-2.2, 2.2]) m.box(local(shed, yaw, [u, 0]), yaw, 0.5, len, 2.5, 2.7, pal.wall, null);
    m.quad(at(-1.9, -len / 2, 2.62), at(1.9, -len / 2, 2.62), at(1.9, len / 2, 2.62), at(-1.9, len / 2, 2.62), pal.top, [0, 1, 0]);
  }
}

/** Rocky islets off the outer islands' back shores: basalt skerries graded by height under mossy crowns. */
function islets(m: Mesher, w: World) {
  for (const island of w.islands.filter(i => i.id !== "wreck-cove")) for (const [k, l] of island.land.slice(1 + featureCount(island.chain)).entries()) {
    const ring = orient(l.outer), c = centroid(ring), r = Math.max(...ring.map(p => Math.hypot(p[0] - c[0], p[1] - c[1])));
    const h = (1.8 + 0.45 * r) * (0.85 + 0.15 * noise(k + 5, Math.round(c[0])));
    m.begin(2, "relief").smoothed();
    const toe = ring.map((p, i) => v3(p, 0.35 + 0.25 * noise(k + 9, i)));
    const crest = ring.map((p, i): Vec3 => [lerp(p[0], c[0], 0.55), h * (0.92 + 0.08 * noise(k + 13, i)), lerp(p[1], c[1], 0.55)]);
    m.band(skirt(c, ring, 2.2, -3.5), toe, BAS.deep);
    m.as("terrain");
    m.band(toe, crest, i => noise(k + 15, i) > 0.3 ? BAS.deep : BAS.mid);
    m.cap(crest, (_i, x, z) => patch(x, z) > -0.4 ? P.mossDeep : BAS.lit);
  }
}

/**
 * The Shoals' reef stacks: low, angular dark-basalt sea-rocks framing the anchorage's far rim. A drowned toe, a jagged
 * cleaved shaft leaning seaward off the reef (away from the anchored hulls) and a broken crest, graded charcoal shaft
 * to weathered crest; the coast SDF laps every base with swash foam. Solid terrain (in the BVH), never on a sightline.
 */
function reefStacks(m: Mesher) {
  for (const [k, [bearing, , , h]] of REEF_STACKS.entries()) {
    const ring = orient(reefStackOutline(k)), c = centroid(ring), b = bearing * Math.PI / 180;
    const lean: Vec2 = [Math.cos(b) * 0.22 * h, Math.sin(b) * 0.22 * h];
    const at = (p: Vec2, f: number, y: number, s: number): Vec3 =>
      [lerp(p[0], c[0], f) + lean[0] * s, y, lerp(p[1], c[1], f) + lean[1] * s];
    m.begin(0, "terrain");
    const toe = ring.map((p, i) => v3(p, 0.15 + 0.2 * noise(k + 61, i)));
    const waist = ring.map((p, i) => at(p, 0.16 + 0.1 * Math.abs(noise(k + 67, i)), h * (0.5 + 0.14 * noise(k + 71, i)), 0.5));
    const crest = ring.map((p, i) => at(p, 0.42 + 0.2 * Math.abs(noise(k + 73, i)), h * (0.84 + 0.16 * noise(k + 79, i)), 1));
    m.as("relief").band(skirt(c, ring, 1.8, -3.2), toe, BAS.deep);
    m.as("terrain").band(toe, waist, i => noise(k + 83, i) > 0.35 ? BAS.deep : REEF.shaft);
    m.band(waist, crest, i => noise(k + 89, i) > 0.1 ? REEF.crest : REEF.shaft);
    m.cap(crest, (_i, x, z) => patch(x, z) > 0.4 ? BAS.lit : REEF.crest);
  }
}

/**
 * Wreck Cove (cove.ts): the basalt horseshoe as one coarse solid heightfield (strand, wrack, memorial ridge, crest,
 * outer cliffs) and its sea stacks (the Shoals' reef-stack form, taller: 7-13 m) solid from the toe up, so camera
 * collision and picking meet them; the submerged shelf and every drowned skirt are relief. cove.ts emits the exact
 * triangles (CoveGround reads the same ones).
 */
function wreckCove(m: Mesher) {
  let at = -1;
  coveMesh((bucket, a, b, c, color, part = 0) => {
    const kind = bucket === "solid" ? "terrain" : "relief";
    // the headland and shelf (part 0) shade as one smooth surface; the stacks keep their cleaved basalt facets
    if (part !== at) { m.begin(0, kind).smoothed(part === 0); at = part; }
    m.as(kind).tri(a, b, c, color);
  });
}

// ------------------------------------------------------------------ civic plinths

/** A generous two-course ashlar plinth: the top course is the plot's seat (1 cm under the GLB origin). */
function plinth(m: Mesher, plot: CivicPlot, floor: number) {
  const [x, y, z] = plot.position, [fw, fd] = plot.footprint, c: Vec2 = [x, z], yaw = plot.rotationY;
  if (plot.kind === "shipyard") {
    // U-shaped seat around the slip notch, flush with the strand's sea wall at the front
    const outline: Vec2[] = [[-77, -42], [77, -42], [77, 40], [SLIP_NOTCH[1], 40], [SLIP_NOTCH[1], SLIP_NOTCH[2]],
      [SLIP_NOTCH[0], SLIP_NOTCH[2]], [SLIP_NOTCH[0], 40], [-77, 40]];
    m.prism(outline.map(p => local(c, yaw, p)), floor - 0.4, y - 0.01, i => i % 2 ? P.limeShade : P.ashlar, P.paving,
      { height: 0.3, color: P.lime });
    return;
  }
  m.box(c, yaw, fw + 4, fd + 4, floor - 0.5, y - 0.42, i => i % 2 ? P.ashlar : P.ashlarDeep, P.limeShade);
  m.box(c, yaw, fw + 2, fd + 2, y - 0.42, y - 0.01, P.lime, P.paving);
}

// ------------------------------------------------------------------ the Bonded Warehouse

/** Alexandrian colonnaded stone-and-slate warehouse hall on the north-east arm (not a kit GLB). */
function warehouse(m: Mesher, plot: CivicPlot) {
  const [x, y, z] = plot.position, c: Vec2 = [x, z], yaw = plot.rotationY, at = (u: number, t: number) => local(c, yaw, [u, t]);
  const top = y - 0.01;
  m.prism([at(-21, -8.4), at(21, -8.4), at(21, 3.2), at(-21, 3.2)], top, 11, i => i % 2 ? P.plaster : P.lime, null,
    { height: 0.9, color: P.limeShade });
  for (let k = 0; k < 12; k++) m.box(at(-21 + 42 * k / 11, 7.3), yaw, 1, 1, top, 10, P.lime, null);
  m.box(at(0, 7.3), yaw, 44.6, 1.6, 10, 11, P.bengara, P.limeShade);
  m.box(at(0, 5.1), yaw, 44.6, 2.8, 10.4, 11, P.limeShade, null);
  // hipped slate roof
  const e = [at(-22.8, -8.8), at(22.8, -8.8), at(22.8, 8.8), at(-22.8, 8.8)].map(p => v3(p, 11));
  const ridge = [v3(at(-14, 0), 15.6), v3(at(14, 0), 15.6)];
  m.quad(e[0], e[1], ridge[1], ridge[0], P.slate, [0, 1, 0]);
  m.quad(e[2], e[3], ridge[0], ridge[1], P.slateLit, [0, 1, 0]);
  const end = (u: number): Vec3 => { const q = at(u, 0), o = at(0, 0); return [q[0] - o[0], 30, q[1] - o[1]]; };
  m.triH(e[1], e[2], ridge[1], P.slate, end(1));
  m.triH(e[3], e[0], ridge[0], P.slateLit, end(-1));
  m.quad(e[0], e[3], e[2], e[1], P.cedar, [0, -1, 0]);
  m.box(at(0, 0), yaw, 28.4, 0.7, 15.4, 15.9, P.slateLit);
}

// ------------------------------------------------------------------ the Heptastadion

/** Shore arcade: arches per approach, intermediate pier width, and the half-piers against the abutment and cutwater (m). */
export const ARCADE = { bays: 3, pier: 2.6, edge: 1.2, base: -1.5, course: [13, 13.6] as Vec2, sill: 14.2 };
/** The colonnaded balustrade: height over the cornice, post pitch (m). */
export const BALUSTRADE = { height: 2.2, pitch: 2.2 };
/** Hanging brass lantern cage height (m). */
export const LANTERN_CAGE = 1.35;
/**
 * P4-03 Heptastadion stonework: the projecting limestone belt course (proud of the spandrel face, from `lo` up to `hi`
 * under the deck, under the 0.42 m cornice), the main archivolt's extrados cap under the deck (the belt crowns it), the
 * voussoirs' alternate step in and out of the course's mean face, and the balustrade's newel rhythm (a solid four-sided
 * limestone newel under a bronze pigna pine-cone finial every NEWEL_EVERY posts).
 */
export const BELT = { proud: 0.28, lo: 2.0, hi: 1.72 };
export const ARCHIVOLT_CAP = 2.05, VOUSSOIR_STEP = 0.06, NEWEL_EVERY = 3;
/** The hanging lanterns' square brass suspension rod (m). */
export const LANTERN_ROD = 0.1;
/** Points along a round arch from its left springing over the crown to its right springing, in the (s, y) plane. */
const arcPts = (c: number, spring: number, r: number, n: number): Vec2[] =>
  Array.from({ length: n + 1 }, (_, k) => [c + r * Math.cos(Math.PI * (1 - k / n)), spring + r * Math.sin(Math.PI * (1 - k / n))]);

/**
 * The Grand Heptastadion: a two-tier Ptolemaic aqueduct arcade of seven arches. The certified basket-handle main arch
 * (coffered limestone ribs set exactly on the certified underside, deep cedar coffers between them) springs from two
 * battered, faceted cutwater piers (pointed prows to the north and south current, salt-darkened stepped plinth toes,
 * ashlar string-courses and a flared lotus capital under each springing, with carved corbels); each shore approach
 * carries three smaller round arches whose springings step up toward the span, a string-course, and an upper tier of
 * openings stepping with the deck. Archivolts alternate warm limestone and soft ochre voussoirs; roundel medallions
 * sit in the spandrels over the cutwater piers. P4-03: a projecting limestone belt course crowns the main archivolt
 * (its voussoirs stepped in and out for crisp radial joints) under the cornice; a 2.2 m open colonnaded cedar
 * balustrade (double handrails, balusters every 2.2 m, a solid limestone newel under a bronze pigna pine-cone finial
 * every third post) runs the full length of both parapets between proud entrance pylons, and scalloped brass lantern
 * cages hang outboard under every rib from braced cedar corbels on slender rods.
 */
function heptastadion(m: Mesher, b: BridgeV3, lanterns: Vec3[]) {
  m.begin(0, "arch");
  const { length: len, point } = axis(b), mid = len / 2, half = b.width / 2, span = b.spans[0];
  const dx = (b.b[0] - b.a[0]) / len, dz = (b.b[1] - b.a[1]) / len, yaw = Math.atan2(dx, dz);
  const deck = (s: number) => heptaDeck(s, len);
  const out = (side: number): Vec3 => [-dz * side, 0, dx * side];
  const at = (s: number, off: number, y: number) => v3(point(s, off), y);
  const along = (k: number): Vec3 => [dx * k, 0, dz * k];
  const toward = (s: number, y: number, cs: number, cy: number): Vec3 => [dx * (cs - s), cy - y, dz * (cs - s)];
  const U = (s: number) => {
    const u = span.underside;
    for (let i = 1; i < u.length; i++) if (s <= u[i][0]) return lerp(u[i - 1][1], u[i][1], (s - u[i - 1][0]) / (u[i][0] - u[i - 1][0]));
    return u[u.length - 1][1];
  };
  const range = (s0: number, s1: number, n: number) => Array.from({ length: n + 1 }, (_, i) => s0 + (s1 - s0) * i / n);
  /** A vertical face in the bridge's (s, y) plane at offset `off` (earcut, holes allowed), facing `hint`. */
  const face = (outline: Vec2[], holes: Vec2[][], off: number, color: string, hint: Vec3) => {
    const all = [outline, ...holes].flat(), v = (p: Vec2[]) => p.map(([s, y]) => new Vector2(s, y));
    for (const [i, j, k] of ShapeUtils.triangulateShape(v(outline), holes.map(v)))
      m.triH(at(all[i][0], off, all[i][1]), at(all[j][0], off, all[j][1]), at(all[k][0], off, all[k][1]), color, hint);
  };
  // a continuous projecting ring of voussoirs round an arch on both faces (ornament): alternating limestone and soft ochre
  const archivolt = (pts: Vec2[], c: number, spring: number, depth: number, proud: number) => {
    m.as("ornament");
    const n = pts.length - 1;
    for (const sd of [-1, 1]) for (let i = 0; i < n; i++) {
      const key = i === (n - 1) / 2, dep = key ? depth + 0.6 : depth, col = key || i % 2 ? P.ochreSoft : P.lime;
      const [p0, p1] = [pts[i], pts[i + 1]], e = (p: Vec2): Vec2 => {
        const l = Math.hypot(p[0] - c, p[1] - spring) || 1;
        return [p[0] + (p[0] - c) / l * dep, p[1] + (p[1] - spring) / l * dep];
      };
      const [e0, e1] = [e(p0), e(p1)], o = sd * (half + proud);
      m.quad(at(p0[0], o, p0[1]), at(p1[0], o, p1[1]), at(e1[0], o, e1[1]), at(e0[0], o, e0[1]), col, out(sd));
      m.quad(at(e0[0], sd * half, e0[1]), at(e1[0], sd * half, e1[1]), at(e1[0], o, e1[1]), at(e0[0], o, e0[1]), col, toward(c, spring, e0[0], e0[1]));
      m.quad(at(p0[0], sd * half, p0[1]), at(p1[0], sd * half, p1[1]), at(p1[0], o, p1[1]), at(p0[0], o, p0[1]), P.limeShade, toward(p0[0], p0[1], c, spring));
    }
    m.as("arch");
  };

  // stations: abutments, shore arcades, cutwater piers and the certified main span
  const W0 = 6, W1 = mid - 50, E0 = mid + 50, E1 = len - 6;
  const main = span.underside.map(p => p[0]);
  const stations = [0, ...range(W0, W1, 6), mid - 40, ...main.slice(1), mid + 50, ...range(E0, E1, 6).slice(1), len];
  // the deck: warm paving along every station
  for (let i = 1; i < stations.length; i++) {
    const s0 = stations[i - 1], s1 = stations[i];
    m.quad(at(s0, -half, deck(s0)), at(s1, -half, deck(s1)), at(s1, half, deck(s1)), at(s0, half, deck(s0)), P.paving, [0, 1, 0]);
  }
  // spandrel walls over the abutments (from 12 m), the cutwater piers (from the 26 m springing) and the main arch
  const spandrel = (s0: number, s1: number, y0: (s: number) => number, color: string, n = 1) => {
    const ss = range(s0, s1, n);
    for (const sd of [-1, 1]) for (let i = 1; i < ss.length; i++) {
      const a = ss[i - 1], c = ss[i];
      m.quad(at(a, sd * half, y0(a)), at(c, sd * half, y0(c)), at(c, sd * half, deck(c) - 1.65), at(a, sd * half, deck(a) - 1.65), color, out(sd));
    }
  };
  spandrel(0, W0, () => 12, P.limeShade);
  spandrel(E1, len, () => 12, P.limeShade);
  spandrel(W1, mid - 40, () => 26, P.limeShade);
  spandrel(mid + 40, E0, () => 26, P.limeShade);
  for (let i = 1; i < main.length; i++) spandrel(main[i - 1], main[i], U, P.lime);
  // the main archivolt on the certified soffit: one limestone course whose alternate 4 m voussoirs take only a faint
  // ochre wash (limeOchre: no abrupt lime / ochre banding across faces that share a normal), the strong ochre
  // pigment reserved for the keystone. P4-03: the voussoirs step VOUSSOIR_STEP in and out of the course's mean face
  // (the keystone proud), each step closed by a radial joint face, so the ink pass draws crisp radial joints
  const mainPts = span.underside.map(([s, y]): Vec2 => [s, y]);
  m.as("ornament");
  const isKey = (i: number) => Math.abs((mainPts[i - 1][0] + mainPts[i][0]) / 2 - mid) < 4, depthOf = (i: number) => isKey(i) ? 2.2 : 1.8;
  // (symmetric about the crown: the keystone pair proud, flanked by recessed voussoirs, then alternating to the springings)
  const proudOf = (i: number) => 0.32 + (isKey(i) || Math.min(i, mainPts.length - i) % 2 === 0 ? VOUSSOIR_STEP : -VOUSSOIR_STEP);
  for (const sd of [-1, 1]) for (let i = 1; i < mainPts.length; i++) {
    const [s0, y0] = mainPts[i - 1], [s1, y1] = mainPts[i], ro = sd * (half + proudOf(i)), key = isKey(i);
    const depth = depthOf(i), col = key ? P.ochre : i % 2 ? P.limeOchre : P.lime;
    const nrm = (k: number): Vec2 => {
      const a = mainPts[Math.max(0, k - 1)], c = mainPts[Math.min(mainPts.length - 1, k + 1)], ts = c[0] - a[0], ty = c[1] - a[1], l = Math.hypot(ts, ty);
      return [-ty / l, ts / l];
    };
    // the extrados tucks under the belt course (ARCHIVOLT_CAP under the deck) so the belt crowns the arch cleanly and
    // the white limestone cornice runs unbroken over it
    const n0 = nrm(i - 1), n1 = nrm(i), cap = (s: number, y: number) => Math.min(y, deck(s) - ARCHIVOLT_CAP);
    const e0: Vec2 = [s0 + n0[0] * depth, 0], e1: Vec2 = [s1 + n1[0] * depth, 0];
    e0[1] = cap(e0[0], y0 + n0[1] * depth);
    e1[1] = cap(e1[0], y1 + n1[1] * depth);
    m.quad(at(s0, ro, y0), at(s1, ro, y1), at(e1[0], ro, e1[1]), at(e0[0], ro, e0[1]), col, out(sd));
    m.quad(at(e0[0], sd * half, e0[1]), at(e1[0], sd * half, e1[1]), at(e1[0], ro, e1[1]), at(e0[0], ro, e0[1]), col, [0, 1, 0]);
    // the radial joint where this voussoir steps out past its predecessor (the recessed neighbour's side shows it)
    if (i > 1 && proudOf(i) !== proudOf(i - 1)) {
      const lo = sd * (half + Math.min(proudOf(i), proudOf(i - 1))), hi = sd * (half + Math.max(proudOf(i), proudOf(i - 1)));
      const mine = proudOf(i) > proudOf(i - 1), d = mine ? depth : depthOf(i - 1);
      const ej: Vec2 = [s0 + n0[0] * d, cap(s0 + n0[0] * d, y0 + n0[1] * d)];
      m.quad(at(s0, lo, y0), at(s0, hi, y0), at(ej[0], hi, ej[1]), at(ej[0], lo, ej[1]), P.limeShade, mine ? along(-1) : along(1));
    }
  }
  // P4-03 the projecting limestone belt course (BELT.proud out of the spandrel) over the cutwater piers and the main
  // span: it caps the archivolt's extrados and steps under the cornice, closing the seam between them
  const beltAt = [W1, mid - 40, ...main.filter((_, k) => k % 2 === 0).slice(1), mid + 50];
  for (const sd of [-1, 1]) {
    const o = sd * (half + BELT.proud);
    for (let i = 1; i < beltAt.length; i++) {
      const a = beltAt[i - 1], c = beltAt[i], lo = (s: number) => deck(s) - BELT.lo, hi = (s: number) => deck(s) - BELT.hi;
      m.quad(at(a, o, lo(a)), at(c, o, lo(c)), at(c, o, hi(c)), at(a, o, hi(a)), P.lime, out(sd));
      m.quad(at(a, sd * half, lo(a)), at(c, sd * half, lo(c)), at(c, o, lo(c)), at(a, o, lo(a)), P.limeShade, [0, -1, 0]);
    }
    for (const [s, f] of [[beltAt[0], -1], [beltAt[beltAt.length - 1], 1]] as Vec2[])
      m.quad(at(s, sd * half, deck(s) - BELT.lo), at(s, o, deck(s) - BELT.lo), at(s, o, deck(s) - BELT.hi), at(s, sd * half, deck(s) - BELT.hi), P.limeShade, along(f));
  }
  m.as("arch");

  // the shore arcades: three round arches per approach, stepping up toward the span, an ashlar string-course and an
  // upper tier of arched openings stepping with the deck
  for (const west of [true, false]) {
    const s0 = west ? W0 : E0, s1 = west ? W1 : E1, A = ARCADE;
    const bw = (s1 - s0 - 2 * A.edge - (A.bays - 1) * A.pier) / A.bays, r = bw / 2;
    const bays = Array.from({ length: A.bays }, (_, k) => {
      const d0 = A.edge + k * (bw + A.pier), c = west ? s0 + d0 + r : s1 - d0 - r, springL = 4.4 + 1.1 * k;
      const ru = Math.min(2.9, r - 1.2), springU = deck(c) - 1.65 - 2.2 - ru, sill = Math.max(A.sill, springU - 2.2 * ru);
      return { c, a: c - r, b: c + r, springL, ru, springU, sill, lower: arcPts(c, springL, r, 7), upper: arcPts(c, springU, ru, 5) };
    }).sort((p, q) => p.c - q.c);
    const tops = range(s0, s1, 6);
    const outline: Vec2[] = [[s0, A.base]];
    for (const bay of bays) outline.push([bay.a, A.base], ...bay.lower, [bay.b, A.base]);
    outline.push([s1, A.base], ...tops.map((s): Vec2 => [s, deck(s) - 1.65]).reverse());
    const holes = bays.filter(bay => bay.springU - bay.sill > 0.8)
      .map(bay => [[bay.c - bay.ru, bay.sill], [bay.c + bay.ru, bay.sill], ...[...bay.upper].reverse()] as Vec2[]);
    for (const sd of [-1, 1]) face(outline, holes, sd * half, P.limeShade, out(sd));
    for (const bay of bays) {
      // jambs, then the intrados across the full width of the deck
      for (const [s, f] of [[bay.a, 1], [bay.b, -1]]) {
        m.quad(at(s, -half, A.base), at(s, half, A.base), at(s, half, bay.springL), at(s, -half, bay.springL), P.ashlar, along(f));
        if (bay.springU - bay.sill > 0.8) {
          const u = bay.c - f * bay.ru;
          m.quad(at(u, -half, bay.sill), at(u, half, bay.sill), at(u, half, bay.springU), at(u, -half, bay.springU), P.limeShade, along(f));
        }
      }
      for (const [pts, spring] of [[bay.lower, bay.springL], [bay.upper, bay.springU]] as Array<[Vec2[], number]>) {
        if (pts === bay.upper && bay.springU - bay.sill <= 0.8) continue;
        for (let i = 1; i < pts.length; i++) {
          const [p0, p1] = [pts[i - 1], pts[i]];
          m.quad(at(p0[0], -half, p0[1]), at(p1[0], -half, p1[1]), at(p1[0], half, p1[1]), at(p0[0], half, p0[1]), P.limeShade,
            toward((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, bay.c, spring));
        }
      }
      if (bay.springU - bay.sill > 0.8) {
        const a = bay.c - bay.ru, c = bay.c + bay.ru;
        m.quad(at(a, -half, bay.sill), at(c, -half, bay.sill), at(c, half, bay.sill), at(a, half, bay.sill), P.paving, [0, 1, 0]);
      }
      archivolt(bay.lower, bay.c, bay.springL, 1.1, 0.32);
    }
    // the ashlar string-course between the tiers, and salt-darkened cutwater toes under the intermediate piers
    const [c0, c1] = A.course;
    for (const sd of [-1, 1]) {
      const o = sd * (half + 0.4);
      m.quad(at(s0, o, c0), at(s1, o, c0), at(s1, o, c1), at(s0, o, c1), P.lime, out(sd));
      m.quad(at(s0, sd * half, c1), at(s1, sd * half, c1), at(s1, o, c1), at(s0, o, c1), P.limeShade, [0, 1, 0]);
      m.quad(at(s0, sd * half, c0), at(s1, sd * half, c0), at(s1, o, c0), at(s0, o, c0), P.ashlarDeep, [0, -1, 0]);
    }
    for (let k = 1; k < bays.length; k++) {
      const pa = bays[k - 1].b - 0.4, pb = bays[k].a + 0.4, pc = (pa + pb) / 2, w = half + 0.4;
      const toe = [point(pa, -w), point(pc, -w - 2.6), point(pb, -w), point(pb, w), point(pc, w + 2.6), point(pa, w)];
      m.prism(toe, -4, 3, BAS.deep, P.limeShade, { height: 0.8, color: P.ashlarDeep });
    }
  }

  // the main soffit: warm limestone ribs on the certified underside, deep cedar coffers recessed between them, the whole
  // grid framed by carved ochre trim bands (the longitudinal margins) and shadowed ashlar coffer reveals (P4-03: no
  // lacquer on the causeway)
  const ribEdges = ARCH_RIBS.flatMap(r => [mid + r - 0.8, mid + r + 0.8]);
  const cuts = [...new Set([...span.underside.map(p => p[0]), ...ribEdges].map(s => +s.toFixed(4)))].sort((a, c) => a - c);
  const inRib = (s: number) => ARCH_RIBS.some(r => Math.abs(s - mid - r) <= 0.8 + 1e-6) || Math.abs(s - mid) > ARCH_RIBS[ARCH_RIBS.length - 1] + 0.8;
  const ci = half - 1.3, deep = 1.25;
  for (let i = 1; i < cuts.length; i++) {
    const s0 = cuts[i - 1], s1 = cuts[i], u0 = U(s0), u1 = U(s1);
    for (const sd of [-1, 1]) m.quad(at(s0, sd * ci, u0), at(s1, sd * ci, u1), at(s1, sd * half, u1), at(s0, sd * half, u0), P.ochre, [0, -1, 0]);
    if (inRib((s0 + s1) / 2)) {
      m.quad(at(s0, -ci, u0), at(s1, -ci, u1), at(s1, ci, u1), at(s0, ci, u0), P.lime, [0, -1, 0]);
      continue;
    }
    m.quad(at(s0, -ci, u0 + deep), at(s1, -ci, u1 + deep), at(s1, ci, u1 + deep), at(s0, ci, u0 + deep), P.cedar, [0, -1, 0]);
    for (const sd of [-1, 1])
      m.quad(at(s0, sd * ci, u0), at(s1, sd * ci, u1), at(s1, sd * ci, u1 + deep), at(s0, sd * ci, u0 + deep), P.ashlarDeep, out(-sd));
    for (const [e, u, f] of [[s0, u0, 1], [s1, u1, -1]] as Vec3[]) if (inRib(e - f * 0.01))
      m.quad(at(e, -ci, u), at(e, ci, u), at(e, ci, u + deep), at(e, -ci, u + deep), P.ashlarDeep, along(f));
  }

  // the cutwater piers: salt-darkened stepped plinth toes, a battered faceted shaft, an ashlar string-course and a flared
  // lotus capital under the 26 m springing; the abutments: stepped plinths and an ashlar block up to the 12 m landing
  for (const [i, pier] of b.piers.entries()) {
    const big = i === 1 || i === 2, p = orient(pier.outer);
    const [cx, cz] = p.reduce((a, q) => [a[0] + q[0] / p.length, a[1] + q[1] / p.length], [0, 0]);
    const grow = (d: number) => p.map(([x, z]): Vec2 => {
      const l = Math.hypot(x - cx, z - cz);
      return [x + (x - cx) / l * d, z + (z - cz) / l * d];
    });
    if (big) {
      const ring = (d: number, y: number) => grow(d).map(q => v3(q, y));
      m.prism(grow(2.4), -4, 1.2, BAS.deep, P.ashlarDeep);
      m.prism(grow(1.5), 1.2, 2.6, BAS.mid, P.limeShade);
      m.band(ring(0.9, 2.6), ring(0, 15), P.ashlar);
      m.prism(grow(0.35), 15, 15.8, P.lime, P.limeShade);
      m.band(ring(0, 15.8), ring(0, 23.4), P.limeShade);
      m.band(ring(0, 23.4), ring(0.75, 25.2), P.ochreSoft);
      m.prism(grow(0.75), 25.2, 26, P.lime, P.paving);
    } else {
      m.prism(grow(1.6), -4, 2.5, BAS.deep, P.ashlarDeep);
      m.prism(grow(0.6), 2.5, 11.4, P.ashlar, null, { height: 0.6, color: P.lime });
      m.cap(p.map(q => v3(q, 12)), P.paving);
      m.prism(p, 11.4, 12, P.limeShade, null);
    }
  }
  // carved lotus corbels under the main archivolt's springings, and roundel medallions in the spandrels over the piers
  m.as("ornament");
  for (const [sc, f] of [[mid - 40, -1], [mid + 40, 1]]) for (const sd of [-1, 1]) {
    const lo = orient(box(point(sc + f * 0.9, sd * (half + 0.3)), yaw, 0.7, 1.6)).map(q => v3(q, 23.6));
    const hi = orient(box(point(sc + f * 0.9, sd * (half + 0.55)), yaw, 1.9, 2.4)).map(q => v3(q, 26));
    for (let k = 0; k < 4; k++) {
      const j = (k + 1) % 4, offOf = (q: Vec3) => (q[2] - b.a[1]) * dx - (q[0] - b.a[0]) * dz;
      // (its inboard face, inside the parapet line, is buried in the cutwater pier's capital: no face)
      if (Math.abs(offOf(lo[k])) < half && Math.abs(offOf(lo[j])) < half) continue;
      m.quad(lo[k], hi[k], hi[j], lo[j], P.ochreSoft);
    }
    m.quad(lo[0], lo[1], lo[2], lo[3], P.ochre, [0, -1, 0]);
    const med = mid + f * 45, mc = 30.8, ring = (r: number, o: number) => Array.from({ length: 9 }, (_, k): Vec3 =>
      at(med + r * Math.cos(k * Math.PI / 4), sd * o, mc + r * Math.sin(k * Math.PI / 4)));
    const outer = ring(2.7, half + 0.3), inner = ring(1.9, half + 0.3), disc = ring(1.9, half + 0.08);
    const centre = at(med, sd * (half + 0.08), mc);
    for (let k = 0; k < 8; k++) {
      const t = (k + 0.5) * Math.PI / 4;
      m.quad(inner[k], outer[k], outer[k + 1], inner[k + 1], k % 2 ? P.ochreSoft : P.lime, out(sd));
      m.quad(disc[k], inner[k], inner[k + 1], disc[k + 1], P.limeShade, toward(med + Math.cos(t), mc + Math.sin(t), med, mc));
      m.triH(centre, disc[k], disc[k + 1], P.brass, out(sd));
    }
  }
  m.as("arch");
  // proud entrance pylons on both abutments: battered limestone, an ochre band, a flared cavetto cornice, a brass finial
  for (const s of [-1.8, len + 1.8]) for (const sd of [-1, 1]) {
    const c = point(s, sd * (half + 2.2)), y = 12, sq = (w: number, h: number) => orient(box(c, yaw, w, w)).map(q => v3(q, h));
    m.band(sq(3.9, y - 0.4), sq(2.9, y + 9.4), P.lime);
    m.band(sq(2.9, y + 9.4), sq(2.9, y + 10.1), P.ochre);
    m.band(sq(2.9, y + 10.1), sq(4.0, y + 10.9), P.limeShade);
    m.cap(sq(4.0, y + 10.9), P.lime);
    // (the lamp's head is buried under the finial's base: no top face)
    m.as("emissive").box(c, yaw, 0.85, 0.85, y + 10.9, y + 11.9, P.gold, null);
    m.as("arch").pyramid(c, yaw, 1.4, 1.4, y + 11.9, y + 12.9, P.brassLit);
  }

  // the cornice and the 2.2 m open colonnaded cedar balustrade on both parapets (ornament): a limestone cornice
  // course, double continuous cedar handrails, cedar balusters every 2.2 m and, every NEWEL_EVERY posts, a solid
  // four-sided limestone newel under a bronze pigna
  m.as("ornament");
  const rails = [0, ...range(W0, W1, 6), mid - 40, ...main.filter((_, k) => k % 2 === 0).slice(1), mid + 50, ...range(E0, E1, 6).slice(1), len];
  const rc = half + 0.42, H = BALUSTRADE.height, rail = (y0: number, y1: number, o0: number, o1: number, sd: number, col: string, lit: string) => {
    for (let i = 1; i < rails.length; i++) {
      const a = rails[i - 1], c = rails[i], da = deck(a), dc = deck(c);
      m.quad(at(a, sd * o1, da + y0), at(c, sd * o1, dc + y0), at(c, sd * o1, dc + y1), at(a, sd * o1, da + y1), col, out(sd));
      m.quad(at(a, sd * o0, da + y0), at(c, sd * o0, dc + y0), at(c, sd * o0, dc + y1), at(a, sd * o0, da + y1), col, out(-sd));
      m.quad(at(a, sd * o0, da + y1), at(c, sd * o0, dc + y1), at(c, sd * o1, dc + y1), at(a, sd * o1, da + y1), lit, [0, 1, 0]);
    }
  };
  for (const sd of [-1, 1]) {
    for (let i = 1; i < rails.length; i++) {
      const a = rails[i - 1], c = rails[i], da = deck(a), dc = deck(c);
      m.quad(at(a, sd * rc, da - 1.65), at(c, sd * rc, dc - 1.65), at(c, sd * rc, dc + 0.12), at(a, sd * rc, da + 0.12), P.lime, out(sd));
      m.quad(at(a, sd * half, da - 1.65), at(c, sd * half, dc - 1.65), at(c, sd * rc, dc - 1.65), at(a, sd * rc, da - 1.65), P.limeShade, [0, -1, 0]);
      m.quad(at(a, sd * (half - 0.4), da + 0.12), at(c, sd * (half - 0.4), dc + 0.12), at(c, sd * rc, dc + 0.12), at(a, sd * rc, da + 0.12), P.limeShade, [0, 1, 0]);
    }
    // (P4-03: oiled cedar rails and balusters, no lacquer on the causeway)
    rail(0.95, 1.15, half - 0.2, half + 0.12, sd, P.cedarLit, P.cedarDeck);
    rail(H - 0.24, H, half - 0.26, half + 0.18, sd, P.cedarLit, P.cedarDeck);
    const n = Math.round(len / BALUSTRADE.pitch);
    for (let k = 0; k <= n; k++) {
      const s = len * k / n, d = deck(s);
      if (k % NEWEL_EVERY) {
        // a cedar baluster, its head housed in the top rail
        const o0 = sd * (half - 0.16), o1 = sd * (half + 0.08);
        for (const [o, f] of [[o1, sd], [o0, -sd]]) m.quad(at(s - 0.13, o, d + 0.12), at(s + 0.13, o, d + 0.12), at(s + 0.13, o, d + H), at(s - 0.13, o, d + H), P.cedarLit, out(f));
        continue;
      }
      // a solid four-sided limestone newel standing proud of both rails, crowned by a bronze pigna (pine cone): a
      // diamond-set bipyramid, its lower cone sunk into the newel's head
      const o0 = sd * (half - 0.22), o1 = sd * (half + 0.16), w = 0.17, top = d + H + 0.18;
      for (const [o, f] of [[o1, sd], [o0, -sd]]) m.quad(at(s - w, o, d + 0.12), at(s + w, o, d + 0.12), at(s + w, o, top), at(s - w, o, top), f === sd ? P.lime : P.limeShade, out(f));
      for (const f of [-1, 1]) m.quad(at(s + f * w, o0, d + 0.12), at(s + f * w, o1, d + 0.12), at(s + f * w, o1, top), at(s + f * w, o0, top), P.limeShade, along(f));
      // the newel's closed limestone head, the pigna's seat sunk 0.02 m into it (no deck showing between cone and rim)
      m.quad(at(s - w, o0, top), at(s + w, o0, top), at(s + w, o1, top), at(s - w, o1, top), P.lime, [0, 1, 0]);
      // (one bronze, rounded by radial vertex normals: its six corners are shared by all eight faces)
      const oc = (o0 + o1) / 2, r = 0.2, belly = top + 0.16, cone: Vec3[] = [at(s - r, oc, belly), at(s, oc + r, belly), at(s + r, oc, belly), at(s, oc - r, belly)];
      const tip = at(s, oc, top + 0.56), seat = at(s, oc, top - 0.02), ctr = at(s, oc, belly);
      const radial = (p: Vec3): Vec3 => { const x = p[0] - ctr[0], z = p[2] - ctr[2], l = Math.hypot(x, z); return [x / l, 0, z / l]; };
      for (let q = 0; q < 4; q++) {
        const A = cone[q], B = cone[(q + 1) % 4];
        for (const [apex, n] of [[tip, [0, 1, 0]], [seat, [0, -1, 0]]] as Array<[Vec3, Vec3]>) {
          // (wound so the face normal's y agrees with its apex normal: up the cone, down the sunk seat)
          const ux = B[0] - A[0], uz = B[2] - A[2], vx = apex[0] - A[0], vz = apex[2] - A[2];
          if ((uz * vx - ux * vz) * n[1] > 0) m.tri(A, B, apex, P.brass, [radial(A), radial(B), n]);
          else m.tri(B, A, apex, P.brass, [radial(B), radial(A), n]);
        }
      }
    }
  }

  // scalloped Alexandrian brass lantern cages, 1.35 m, hanging outboard under every rib: a cedar bracket off the cornice,
  // a brass rod, a flared scalloped crown and finial, corner bars and a pointed foot round a warm glass core
  for (const L of lanterns) {
    const s = (L[0] - b.a[0]) * dx + (L[2] - b.a[1]) * dz, off = (L[2] - b.a[1]) * dx - (L[0] - b.a[0]) * dz;
    const sd = Math.sign(off), d = deck(s), c = point(s, off), y = L[1], g = LANTERN_CAGE / 2;
    const sq = (w: number, h: number) => orient(box(c, yaw, w, w)).map(q => v3(q, h));
    m.as("ornament");
    // a solid 0.32 x 0.28 m cedar corbel from the parapet face out over the lantern (closed soffit: it reads from the
    // Waterline below), braced back to the parapet by a raking cedar strut under it, and a solid LANTERN_ROD m square
    // brass suspension rod from its soffit down into the scalloped crown
    const reach = Math.abs(off - sd * half), arm = point(s, (off + sd * half) / 2);
    const corbel = orient(box(arm, yaw, reach + 0.16, 0.32)), offOf = (q: Vec2) => (q[1] - b.a[1]) * dx - (q[0] - b.a[0]) * dz;
    for (let k = 0; k < 4; k++) {
      const p = corbel[k], q = corbel[(k + 1) % 4];
      // (its inboard end, 0.08 m inside the parapet face, is buried in the cornice block: no face)
      if (Math.abs(offOf(p) - offOf(q)) < 1e-6 && Math.abs(offOf(p)) < Math.abs(off)) continue;
      m.quad(v3(p, d - 1.05), v3(p, d - 0.77), v3(q, d - 0.77), v3(q, d - 1.05), P.cedar);
    }
    m.cap(corbel.map(q => v3(q, d - 0.77)), P.cedarLit);
    const soffit = corbel.map(q => v3(q, d - 1.05));
    m.quad(soffit[0], soffit[1], soffit[2], soffit[3], P.cedar, [0, -1, 0]);
    {
      // (its foot set into the belt course's face, its head under the corbel 0.45 m short of the rod)
      const foot = sd * (half + BELT.proud - 0.01), head = off - sd * 0.45, t = 0.07, lo = d - BELT.lo + 0.02, hi = d - 1.05;
      for (const f of [-1, 1]) m.quad(at(s + f * t, foot, lo), at(s + f * t, head, hi), at(s + f * t, head - sd * 0.3, hi), at(s + f * t, foot, lo + 0.22), P.cedar, along(f));
      m.quad(at(s - t, foot, lo), at(s + t, foot, lo), at(s + t, head, hi), at(s - t, head, hi), P.cedarLit, [out(sd)[0], -1, out(sd)[2]]);
    }
    m.box(c, yaw, LANTERN_ROD, LANTERN_ROD, y + g + 0.2, d - 1.05, P.brass, null);
    m.band(sq(1.2, y + g - 0.2), sq(0.86, y + g), i => i % 2 ? P.brass : P.brassLit);
    const crown = sq(0.86, y + g), tip = v3(c, y + g + 0.36);
    for (let k = 0; k < 4; k++) m.tri(crown[k], tip, crown[(k + 1) % 4], k % 2 ? P.brassLit : P.brass);
    const foot = sq(0.96, y - g + 0.2), toe = v3(c, y - g - 0.25);
    for (let k = 0; k < 4; k++) m.tri(foot[k], foot[(k + 1) % 4], toe, P.brass);
    for (const q of orient(box(c, yaw, 0.84, 0.84))) {
      const r: Vec3 = [q[0] - c[0], 0, q[1] - c[1]], l = Math.hypot(r[0], r[2]), t: Vec2 = [-r[2] / l * 0.06, r[0] / l * 0.06];
      m.quad(v3([q[0] - t[0], q[1] - t[1]], y - g + 0.2), v3([q[0] + t[0], q[1] + t[1]], y - g + 0.2), v3([q[0] + t[0], q[1] + t[1]], y + g - 0.2),
        v3([q[0] - t[0], q[1] - t[1]], y + g - 0.2), P.brassLit, r);
    }
    // (the glass core's ends are sealed by the wider crown above and pointed foot below, so it carries no end faces)
    m.as("emissive").box(c, yaw, 0.74, 0.74, y - g + 0.2, y + g - 0.2, P.gold, null);
    m.as("arch");
  }
}

/**
 * P4-02 The Koi Lagoon's ishibashi: a low slab bridge in limestone and cedar (never a red arched taiko-bashi, no
 * lacquered rails): ISHIBASHI.spans straight cedar-plank slabs, each on its own bearing along a gentle plan bow, rising
 * only ISHIBASHI.rise over mid-lagoon, resting on quiet dressed limestone piers standing out of the water and landing on
 * the lawn at both tips over the bank footings.
 */
export const ISHIBASHI = { spans: 5, rise: 0.5, bow: 1.4, slab: 0.34 };
function koiBridge(m: Mesher, b: BridgeV3) {
  m.begin(0, "arch");
  const { length: len, point } = axis(b), half = b.width / 2, n = ISHIBASHI.spans, ext = 5.6, total = len + 2 * ext;
  const dx = (b.b[0] - b.a[0]) / len, dz = (b.b[1] - b.a[1]) / len, yaw = Math.atan2(dx, dz);
  const f = (i: number) => i / n, s = (i: number) => -ext + total * f(i);
  const bow = (i: number) => ISHIBASHI.bow * Math.sin(Math.PI * f(i)), deck = (i: number) => LAWN + 0.05 + ISHIBASHI.rise * Math.sin(Math.PI * f(i));
  const at = (i: number, off: number, y: number) => v3(point(s(i), bow(i) + off), y);
  const th = ISHIBASHI.slab;
  for (let i = 0; i < n; i++) {
    const j = i + 1, d0 = deck(i), d1 = deck(j);
    m.quad(at(i, -half, d0), at(j, -half, d1), at(j, half, d1), at(i, half, d0), P.cedarDeck, [0, 1, 0]);
    m.quad(at(i, -half, d0 - th), at(j, -half, d1 - th), at(j, half, d1 - th), at(i, half, d0 - th), P.cedar, [0, -1, 0]);
    for (const sd of [-1, 1])
      m.quad(at(i, sd * half, d0 - th), at(j, sd * half, d1 - th), at(j, sd * half, d1), at(i, sd * half, d0), P.cedar, [-dz * sd, 0, dx * sd]);
  }
  // the dressed limestone piers under every slab joint over the water, and the stone footings on the banks
  for (let i = 1; i < n; i++) m.box(point(s(i), bow(i)), yaw, b.width + 0.5, 0.9, -1.2, deck(i) - th, k => k % 2 ? P.lime : P.limeShade, null);
  for (const pier of b.piers) m.prism(pier.outer, -2, 1.6, P.ashlar, P.limeShade);
}

// ------------------------------------------------------------------ piers

function piers(m: Mesher, w: World) {
  for (const p of w.piers) {
    const cell = p.chain === "Ethereum" ? 1 : 2;
    m.begin(cell, "arch");
    for (const s of p.segments) {
      const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1], l = Math.hypot(dx, dz), yaw = Math.atan2(dx, dz);
      const c: Vec2 = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2];
      if (s.kind === "quay") m.box(c, yaw, s.width, l, -4, 2.39, i => i % 2 ? P.ashlar : P.ashlarDeep, P.paving);
      // (P2-12 cedar wharves: a sun-weathered plank deck over dark cedar sides; the runtime PierMarks stands the fingers
      // on instanced cedar pilings with a twin dolphin pair off each tip and seats the pierhead light on a post)
      else m.box(c, yaw, s.width, l, 0.35, w.deckY, P.cedar, P.cedarDeck);
    }
  }
}

// ------------------------------------------------------------------ monument plazas, banner masts, Alexandria's obelisks

/** Ground under an oriented footprint (with 1 m to spare): [min, max] bare ground, or null if any sample is off land. */
function footing(g: Ground, c: Vec2, yaw: number, w: number, d: number) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) {
    const [x, z] = local(c, yaw, [(w + 2) * (i / 6 - 0.5), (d + 2) * (j / 6 - 0.5)]), y = g.bare(x, z);
    if (y < 0.5) return null;
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  return { lo, hi };
}

/**
 * A levelled monument plaza: three stepped ashlar courses in the archetype's stone (the outermost PLAZA_STEP m beyond
 * the [W, D] seat, down to the ground), the paved top 1 cm under the monument GLB's origin.
 */
function monumentPlaza(m: Mesher, g: Ground, plaza: PortMonumentAnchorV3) {
  const c: Vec2 = [plaza.position[0], plaza.position[2]], yaw = plaza.yawRad, [W, D] = plaza.footprint, y = plaza.position[1];
  const foot = footing(g, c, yaw, W + 2 * PLAZA_STEP, D + 2 * PLAZA_STEP);
  if (!foot) throw Error("Monument plaza off land on " + plaza.chain);
  // the outer courses may bed into the cut hillside; the paved seat itself stands clear of the ground
  const seat = footing(g, c, yaw, W, D)!;
  if (seat.hi > y - 0.45) throw Error(`Monument plaza on ${plaza.chain} buried: ground ${seat.hi.toFixed(2)} vs top ${y}`);
  const pal = PORT_PALETTE[plaza.archetype as Archetype];
  m.begin(2, "arch");
  // the outer course steps down into its embankment: up to three battered 1.1 m courses, each 0.5 m wider than the one
  // above, over a battered ashlar glacis (falling 1 m in 0.55 m) bedded into the hillside, never one sheer box
  const OW = W + 2 * PLAZA_STEP, OD = D + 2 * PLAZA_STEP, top = y - 1.1, base = foot.lo - 1.2, h = 1.1;
  const courses = Math.max(1, Math.min(3, Math.ceil((top - base) / h - 1e-6)));
  const ring = (grow: number, at: number) => orient(box(c, yaw, OW + 2 * grow, OD + 2 * grow)).map(q => v3(q, at));
  for (let k = courses - 1; k >= 0; k--) {
    const hi = top - k * h, lo = k === courses - 1 && top - courses * h <= base ? base : hi - h - 0.05;
    m.band(ring(0.5 * k + 0.18, lo), ring(0.5 * k, hi), i => (i + k) % 2 ? pal.wall : pal.wallShade);
    m.cap(ring(0.5 * k, hi), pal.wallShade);
  }
  const glacis = top - courses * h;
  if (glacis > base) {
    const grow = 0.5 * courses;
    m.band(ring(grow + 0.55 * (glacis - base), base), ring(grow, glacis), i => i % 2 ? pal.wallShade : pal.wall);
    m.cap(ring(grow, glacis), pal.wallShade);
  }
  m.box(c, yaw, W + 2 * PLAZA_STEP - 3, D + 2 * PLAZA_STEP - 3, y - 1.1, y - 0.42, i => i % 2 ? P.ashlar : P.ashlarDeep, P.limeShade);
  m.box(c, yaw, W + 2, D + 2, y - 0.42, y - 0.01, P.lime, P.paving);
  return { ...foot, seat };
}

/**
 * P4-04 the processional stair from each outer port's harbour office up to its monument plaza: a straight 3 m flight
 * from just off the office plinth to the plaza's top course (PLAZA_STAIR), its treads draped on the hillside (each at
 * least `clear` m over the skin under it, never descending, risers at most `riser` m and treads at least `tread` m;
 * where the slope outruns the flight it rises early). One sawtooth ribbon (ornament): every step's nose and heel are
 * shared rows, the nose lit limestone and the heel shaded ashlar, so the risers read without doubling the vertices.
 * Returns its plan strip (a planting keep-out), or null where no flight fits.
 */
export const PLAZA_STAIR = { width: 3, riser: 0.45, tread: 0.28, clear: 0.04, from: 0.5 };
/** The stair's line: `at(s, o)` is s m up the flight (0 its foot, L its head at the plaza's top course), o m to the left. */
export function plazaStairPath(office: Pick<CivicPlot, "position" | "rotationY" | "footprint">, plaza: Pick<PortMonumentAnchorV3, "position" | "yawRad" | "footprint">) {
  const O: Vec2 = [office.position[0], office.position[2]], C: Vec2 = [plaza.position[0], plaza.position[2]];
  const L0 = Math.hypot(C[0] - O[0], C[1] - O[1]), u: Vec2 = [(C[0] - O[0]) / L0, (C[1] - O[1]) / L0], v: Vec2 = [-u[1], u[0]];
  const reach = (yaw: number, W: number, D: number) => Math.abs(u[0] * Math.cos(yaw) - u[1] * Math.sin(yaw)) * W / 2 + Math.abs(u[0] * Math.sin(yaw) + u[1] * Math.cos(yaw)) * D / 2;
  const a = reach(office.rotationY, office.footprint[0], office.footprint[1]) + PLAZA_STAIR.from;
  const L = L0 - a - reach(plaza.yawRad, plaza.footprint[0] + 2 * PLAZA_STEP, plaza.footprint[1] + 2 * PLAZA_STEP);
  return { u, v, L, at: (s: number, o: number): Vec2 => [O[0] + u[0] * (a + s) + v[0] * o, O[1] + u[1] * (a + s) + v[1] * o] };
}
function plazaStair(m: Mesher, g: Ground, office: CivicPlot, plaza: PortMonumentAnchorV3) {
  const { width, riser, tread, clear, from } = PLAZA_STAIR, { u, L, at } = plazaStairPath(office, plaza);
  const ground = (s: number) => Math.max(...[-width / 2, 0, width / 2].map(o => g.skin(...at(s, o))));
  const top = plaza.position[1] - 1.1, foot = ground(0);
  const N = Math.ceil((top - foot) / riser - 1e-9), n = Math.floor(L / tread);
  if (!(L > 2) || !Number.isFinite(foot) || N < 1 || n < N) return null;
  // the lowest step each tread slot may take: over the ground under it, then never descending, then (backwards) never
  // more than one riser under the next slot's, so a jump in the hill is climbed by the treads before it
  const rise = (top - foot) / N, need = Array.from({ length: n }, (_, i) => {
    const y = Math.max(ground(i * L / n), ground((i + 0.5) * L / n), ground((i + 1) * L / n)) + clear;
    return Math.max(1, Math.min(N, Math.ceil((y - foot) / rise - 1e-9)));
  });
  need[n - 1] = N;
  for (let i = 1; i < n; i++) need[i] = Math.max(need[i], need[i - 1]);
  for (let i = n - 2; i >= 0; i--) need[i] = Math.max(need[i], need[i + 1] - 1);
  // rows along the flight: each riser's heel (shaded, facing down the flight) then its nose (lit, facing up)
  const pal = PORT_PALETTE[plaza.archetype as Archetype], fl = Math.hypot(1, 0.45), fwd: Vec3 = [-u[0] / fl, 0.45 / fl, -u[1] / fl];
  const rows: Array<{ s: number; y: number; c: string; n: Vec3 }> = [{ s: 0, y: foot - 0.3, c: pal.wallShade, n: fwd }];
  for (let i = 0; i < n; i++) if (!i || need[i] !== need[i - 1]) {
    const s = i * L / n, y = foot + need[i] * rise;
    if (i) rows.push({ s, y: foot + need[i - 1] * rise, c: pal.wallShade, n: fwd });
    rows.push({ s, y, c: P.paving, n: [0, 1, 0] });
  }
  rows.push({ s: L, y: top, c: pal.wallShade, n: fwd });
  m.begin(2, "ornament");
  const edge = (r: (typeof rows)[number], o: number) => v3(at(r.s, o), r.y);
  for (let k = 0; k + 1 < rows.length; k++) {
    const p = rows[k], q = rows[k + 1], A = edge(p, -width / 2), B = edge(p, width / 2), Cq = edge(q, width / 2), D = edge(q, -width / 2);
    // (wound so the face looks up the hill's open side: up for a tread, down the flight for a riser)
    const hint: Vec3 = q.s > p.s ? [0, 1, 0] : [-u[0], 0, -u[1]];
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = Cq[0] - A[0], vy = Cq[1] - A[1], vz = Cq[2] - A[2];
    const flip = (uy * vz - uz * vy) * hint[0] + (uz * vx - ux * vz) * hint[1] + (ux * vy - uy * vx) * hint[2] < 0;
    const tri = (x: Vec3, y: Vec3, z: Vec3, cx: string[], nx: Vec3[]) => flip ? m.tri(x, z, y, [cx[0], cx[2], cx[1]], [nx[0], nx[2], nx[1]]) : m.tri(x, y, z, cx, nx);
    tri(A, B, Cq, [p.c, p.c, q.c], [p.n, p.n, q.n]);
    tri(A, Cq, D, [p.c, q.c, q.c], [p.n, q.n, q.n]);
  }
  return strip(at(-from, 0), at(L, 0), width + 2).outer;
}

/**
 * P2-12 herm-pillar beacon (Mediterranean, never a miotsukushi or a tōrō): an ashlar footing and limestone plinth, a
 * square tapered limestone shaft bound by bronze collars, a moulded limestone abacus, a bronze lamp seat, one tiny amber
 * lantern (emissive: Law 4's decorative-lantern rung) under a hooded bronze cap, and a bronze finial. No cloth: the
 * office's animated crest flag is the port's one heraldic flag.
 */
function hermBeacon(m: Mesher, g: Ground, cell: number, at: Vec2, yaw: number) {
  const y = g.top(at[0], at[1]);
  if (!(y > 0.5)) throw Error("Herm beacon off land at " + at.join(","));
  const top = y + MAST_HEIGHT, neck = top - 2.1;
  m.begin(cell, "ornament");
  m.box(at, yaw, 2.6, 2.6, y - 0.8, y + 0.7, i => i % 2 ? P.ashlar : P.ashlarDeep, P.limeShade);
  m.box(at, yaw, 1.7, 1.7, y + 0.7, y + 1.5, P.lime, P.paving);
  const lo = orient(box(at, yaw, 0.96, 0.96)).map(q => v3(q, y + 1.5)), hi = orient(box(at, yaw, 0.6, 0.6)).map(q => v3(q, neck));
  m.band(lo, hi, i => i % 2 ? P.lime : P.limeShade);
  for (const h of [y + 1.5, neck - 0.45]) { const k = 1.04 - (h - y) * 0.031; m.box(at, yaw, k, k, h, h + 0.28, P.brass, null); }
  m.box(at, yaw, 1.08, 1.08, neck, neck + 0.42, P.limeShade, P.paving);
  m.box(at, yaw, 0.62, 0.62, neck + 0.42, neck + 0.8, P.brass, P.brassLit);
  m.as("emissive").box(at, yaw, 0.42, 0.42, neck + 0.8, neck + 1.28, P.gold);
  m.as("ornament");
  m.pyramid(at, yaw, 0.98, 0.98, neck + 1.28, top - 0.32, P.brassLit);
  m.pyramid(at, yaw, 0.22, 0.22, top - 0.36, top + 0.02, P.brass);
  return { p: at, r: 3.5 };
}

/**
 * Alexandria's twin 16 m limestone-and-gilt harbour obelisks framing the grand marina's arm-0 mouth: a two-step
 * pedestal, a tapering limestone shaft and a gilded pyramidion (ornament: never in the BVH).
 */
export const OBELISK_HEIGHT = 16;
function harbourObelisks(m: Mesher, g: Ground, eth: ReturnType<typeof marinas>[number]) {
  const out: Array<{ p: Vec2; r: number }> = [];
  for (const u of [-8.5, 8.5]) {
    const p = eth.frame.at(u, -5.5), y = g.top(p[0], p[1]);
    if (!(y > 1.5)) throw Error("Obelisk off the quay at " + p.join(","));
    m.begin(1, "ornament");
    m.box(p, 0, 3.4, 3.4, y - 0.5, y + 0.8, i => i % 2 ? P.ashlar : P.ashlarDeep, P.limeShade);
    m.box(p, 0, 2.5, 2.5, y + 0.8, y + 1.8, P.lime, P.paving);
    const b0 = orient(box(p, 0, 1.7, 1.7)).map(q => v3(q, y + 1.8)), b1 = orient(box(p, 0, 1.05, 1.05)).map(q => v3(q, y + OBELISK_HEIGHT - 1.4));
    m.band(b0, b1, i => i % 2 ? P.lime : P.limeShade);
    const apex = v3(p, y + OBELISK_HEIGHT);
    for (let i = 0; i < 4; i++) m.tri(b1[i], apex, b1[(i + 1) % 4], i % 2 ? P.brassLit : P.brass);
    out.push({ p, r: 3 });
  }
  return out;
}

// ------------------------------------------------------------------ foliage (wired to sculpted botany.ts)

type Species = "pine" | "almond" | "cypress" | "autumn" | "olive" | "palm";
type BotanyKind = BotanyTree["kind"];
const toBotanyKind = (k: Species): BotanyKind => (k === "pine" ? "niwaki" : k);
/** Projected canopy discs [x, z, r] of every planted tree (coverage bookkeeping, never shipped). */
type Canopy = Vec3[];

/** Niwaki cloud volume constants (kept exported for compiler test parity; sculpted geometry lives in botany.ts). */
export const NIWAKI_DOME = 1.6, NIWAKI_BELLY = 0.42, NIWAKI_TRUNK = 1.35;

/** Papyrus clump: tall culms crowned with pale umbels. */
function papyrus(m: Mesher, c: Vec3, seed: number) {
  m.as("foliage");
  for (let k = 0; k < 7; k++) {
    const a = seed + k * 0.9, r = 0.5 + 0.5 * noise(seed, k), h = 2.6 + 1.1 * noise(seed, 10 + k);
    const base: Vec3 = [c[0] + r * Math.cos(a), c[1], c[2] + r * Math.sin(a)];
    const tip: Vec3 = [base[0] + 0.6 * Math.cos(a), c[1] + h, base[2] + 0.6 * Math.sin(a)];
    const side: Vec3 = [base[0] + 0.14 * Math.sin(a), c[1], base[2] - 0.14 * Math.cos(a)];
    m.tri(base, side, tip, P.papyrus);
    for (let i = 0; i < 4; i++) {
      const b = a + i * 1.571;
      m.tri(tip, [tip[0] + 0.9 * Math.cos(b), tip[1] + 0.3, tip[2] + 0.9 * Math.sin(b)],
        [tip[0] + 0.9 * Math.cos(b + 0.6), tip[1] + 0.1, tip[2] + 0.9 * Math.sin(b + 0.6)], P.papyrusTuft);
    }
  }
}

/** Blue Nile lotus: a floating pad, and a blue or pale bloom on most. */
function lotus(m: Mesher, c: Vec2, seed: number) {
  m.as("foliage");
  const r = 1.0 + 0.4 * noise(seed, 1), y = 0.07, hex = Array.from({ length: 6 }, (_, i): Vec3 =>
    [c[0] + r * Math.cos(seed + i * Math.PI / 3), y, c[1] + r * Math.sin(seed + i * Math.PI / 3)]);
  const mid = v3(c, y + 0.02);
  for (let i = 1; i < 6; i++) m.tri(mid, hex[(i + 1) % 6], hex[i], P.lotusPad, undefined, [0.85, 0.85, 0.85]);
  if (noise(seed, 2) > -0.2) {
    const top = v3(c, 0.8);
    for (let i = 0; i < 5; i++) {
      const a = seed + i * 1.2566;
      m.tri([c[0] + 0.36 * Math.cos(a), 0.12, c[1] + 0.36 * Math.sin(a)], top,
        [c[0] + 0.36 * Math.cos(a + 1.2566), 0.12, c[1] + 0.36 * Math.sin(a + 1.2566)], noise(seed, 3) > -0.3 ? P.lotus[0] : P.lotus[1]);
    }
  }
}

/** Species mix per island: [species, weight]. */
const FLORA: Record<string, Array<[Species, number]>> = {
  "pharos-crag": [["pine", 7], ["almond", 2], ["cypress", 0.5]],
  "stroll-garden": [["pine", 6], ["almond", 2.2], ["autumn", 1.4], ["cypress", 0.5]],
  "civic-acropolis": [["pine", 6], ["cypress", 0.9], ["almond", 1.5], ["autumn", 1.4]],
  outer: [["pine", 7.5], ["autumn", 1.4], ["almond", 1.2], ["cypress", 0.5]],
  // the eight ports' botanical signatures: cypress and autumn-ochre pomegranate at Carthage, leaning palms and almond
  // blossom at Rhodes, dark cypress on Thera, umbrella pines over Canopus' moss, silver olive terraces at Zakros, holm
  // oak and cypress on Samothrace, coastal pines on Ortygia
  "island-tron": [["pine", 6], ["cypress", 1.6], ["autumn", 2]],
  "island-solana": [["pine", 6.5], ["palm", 1.2], ["almond", 2]],
  "island-base": [["pine", 6], ["cypress", 2.2]],
  "island-arbitrum": [["pine", 8.5], ["almond", 0.8], ["cypress", 0.4]],
  "island-bsc": [["olive", 4.2], ["pine", 4.8], ["cypress", 0.5]],
  "island-polygon": [["pine", 5.6], ["cypress", 2.4]],
  "island-hyperliquid-l1": [["pine", 8], ["cypress", 0.8]],
  "wreck-cove": [["pine", 5], ["cypress", 2.5]],
};
const HEIGHT: Record<Species, [number, number]> = { pine: [6, 15], almond: [3.5, 5.5], cypress: [8, 14], autumn: [1.8, 3.4], olive: [3.5, 4.5], palm: [7.5, 11] };

/**
 * Asymmetric fukinsei grove planting: builds a jittered candidate lattice over bare island ground, groups candidates
 * into overlapping cliff-hugging groves via `selectFukinseiGrove` (leaving breathing architectural ma clearings), and
 * fits every kept tree to an instanced `vegetation.glb` prototype (`floraInstance`, shipped in archipelago-flora.bin);
 * only date palms are still sculpted into `_foliage` via `botany.ts`.
 */
function plantIslands(m: Mesher, g: Ground, w: World, keepOut: (p: Vec2) => boolean, spacing: number, flora: FloraInstance[]) {
  const canopy: Canopy = [];
  let seed = 11, trees = 0;
  for (let idx = 0; idx < w.islands.length; idx++) {
    const island = w.islands[idx], coast = island.land[0].outer, c = island.center;
    const cell = cells.indexOf(island.cellIds[0]), mix = FLORA[island.id] ?? FLORA.outer;
    const total = mix.reduce((s, [, k]) => s + k, 0), { min, max } = island.bounds;
    const S = island.id === "pharos-crag" ? spacing * 0.85 : island.cellIds[0] === "archipelago-outer" ? spacing * 1.0 : spacing, row = S * 0.866;
    const cands: Array<{ x: number; y: number; z: number; h: number; kind: Species; seed: number; rim: number }> = [];
    for (let j = 0, z = min[2]; z <= max[2]; z += row, j++) for (let x = min[0] + (j % 2) * S / 2; x <= max[0]; x += S) {
      seed++;
      const p: Vec2 = [x + 0.3 * S * noise(seed, 1), z + 0.3 * S * noise(seed, 2)];
      if (!island.land.some(l => inside(l.outer, p) && !l.holes.some(h => inside(h, p))) || keepOut(p)) continue;
      // bare ground gates; the tree stands on the visible skin over it
      const y = g.seat(p[0], p[1]);
      if (!(y > 0.9)) continue;
      // Wreck Cove: a few wind-bent trees on the basalt crest only (the strand, the wrack and the memorial stay bare; its
      // two rocky pine pockets are planted by hand, `covePocketPines`)
      if (island.id === "wreck-cove" && (!(y > 5) || inPinePocket(p))) continue;
      const slope = Math.max(...[[1.6, 0], [-1.6, 0], [0, 1.6], [0, -1.6]].map(([u, t]) => Math.abs(g.skin(p[0] + u, p[1] + t) - y)));
      if (!(slope < 3.4)) continue;
      let pickv = ((patch(p[0] * 1.9 + 31, p[1] * 1.9 - 17) + 2) / 4 * 0.75 + 0.25 * (noise(seed, 3) + 1) / 2) * total, kind = mix[0][0];
      for (const [k, wgt] of mix) { if (pickv < wgt) { kind = k; break; } pickv -= wgt; }
      const [h0, h1] = HEIGHT[kind];
      const ang = Math.atan2(p[1] - c[1], p[0] - c[0]), rEdge = Math.max(8, starRadius(coast, c, ang));
      const rim = clamp01(Math.hypot(p[0] - c[0], p[1] - c[1]) / rEdge);
      cands.push({ kind, x: p[0], y, z: p[1], h: lerp(h0, h1, (noise(seed, 5) + 1) / 2), seed, rim });
    }
    const kept = selectFukinseiGrove(cands, { keep: 0.7, seed: 7 + idx * 17 });
    for (const t of kept) {
      const tree = { kind: toBotanyKind(t.kind), x: t.x, y: t.y, z: t.z, h: t.h, seed: t.seed };
      trees++;
      // date palms have no sculpted prototype: they stay baked; everything else joins the instanced flora
      if (tree.kind === "palm") {
        m.begin(cell, "foliage");
        buildTree(m, tree, canopy);
      } else flora.push(floraInstance({ ...tree, kind: tree.kind }));
    }
  }
  return { trees, canopy };
}

/**
 * Hero niwaki bearings (deg about the island centre, world XZ: 0 = east, 90 = south). The crag's stand on its east and
 * north cliff ledges (clear of the waterline frame to the south and of the Shoals sightlines over its low west bench);
 * the Stroll Garden's on its promontories. Each outer chain island takes one on its headland.
 */
export const HERO_BEARINGS: Record<string, number[]> = {
  "pharos-crag": [-8, -38, -66, -97],
  "stroll-garden": [180, -145, 132, 78, -32],
};
/** Hero niwaki spread over a common pine's, and their height range (m). */
export const HERO_SCALE: [number, number] = [1.4, 1.85];
const HERO_HEIGHT: [number, number] = [7.5, 11.5];
/** The lattice keeps this far (m) from a hero's trunk, so its silhouette reads clear of the grove. */
const HERO_CLEAR = 7.5;

/**
 * Seat the hero pines on the first bare, gently sloping ledge 4-20 m in from the coast along each bearing (clear of
 * every keep-out), leaning seaward over the wall, each with a spring almond in blossom (instanced flora) tucked in behind it.
 */
function heroPines(m: Mesher, g: Ground, w: World, keep: (p: Vec2) => boolean, harbours: ReturnType<typeof marinas>, flora: FloraInstance[]) {
  const canopy: Canopy = [], sites: Vec3[] = [];
  let seed = 9001, heroes = 0;
  for (const island of w.islands) {
    const coast = island.land[0].outer, c = island.center, cell = cells.indexOf(island.cellIds[0]);
    let bearings = HERO_BEARINGS[island.id]?.map(b => b * Math.PI / 180);
    if (!bearings) {
      const port = harbours.find(h => h.port.chain === island.chain && h.port.isle);
      if (!port) continue;
      const f = port.frame, side = port.port.isle!.headland;
      const tip = coast.reduce((a, b) => side * f.toLocal(b)[0] > side * f.toLocal(a)[0] ? b : a);
      // a little back from the very tip, toward the island's spine, so the pine stands on rock rather than the quay apron
      bearings = [Math.atan2(tip[1] - c[1], tip[0] - c[0]) - side * 0.18];
    }
    for (const t of bearings) {
      const dir: Vec2 = [Math.cos(t), Math.sin(t)], r = starRadius(coast, c, t);
      seed += 7;
      for (let d = 4; d <= 20; d++) {
        const p: Vec2 = [c[0] + dir[0] * (r - d), c[1] + dir[1] * (r - d)];
        if (keep(p) || sites.some(s => Math.hypot(s[0] - p[0], s[1] - p[1]) < 9)) continue;
        const y = g.seat(p[0], p[1]);
        if (!(y > 2.2)) continue;
        const slope = Math.max(...[[1.6, 0], [-1.6, 0], [0, 1.6], [0, -1.6]].map(([u, v]) => Math.abs(g.skin(p[0] + u, p[1] + v) - y)));
        if (!(slope < 4.5)) continue;
        const h = lerp(HERO_HEIGHT[0], HERO_HEIGHT[1], (noise(seed, 1) + 1) / 2);
        const scale = lerp(HERO_SCALE[0], HERO_SCALE[1], (noise(seed, 2) + 1) / 2);
        m.begin(cell, "foliage");
        buildHeroNiwaki(m, { x: p[0], y, z: p[1], h, dir: Math.atan2(dir[1], dir[0]), scale, seed }, canopy);
        sites.push([p[0], p[1], HERO_CLEAR]);
        heroes++;
        // a spring almond in blossom behind the hero, on its landward flank
        const q: Vec2 = [p[0] - dir[0] * 6 - dir[1] * 4, p[1] - dir[1] * 6 + dir[0] * 4], qy = g.seat(q[0], q[1]);
        if (!keep(q) && qy > 1.5 && Math.abs(qy - y) < 4) {
          flora.push(floraInstance({ kind: "almond", x: q[0], y: qy, z: q[1], h: 4 + noise(seed, 3) * 0.6, seed: seed + 3 }));
          sites.push([q[0], q[1], 3.5]);
        }
        break;
      }
    }
  }
  // the Stroll Garden summit's windswept hero, beside its boulder outcrop
  const sy = g.seat(SUMMIT_HERO.x, SUMMIT_HERO.z);
  if (sy > T3 - 0.5 && !keep([SUMMIT_HERO.x, SUMMIT_HERO.z])) {
    m.begin(0, "foliage");
    buildHeroNiwaki(m, { ...SUMMIT_HERO, y: sy }, canopy);
    sites.push([SUMMIT_HERO.x, SUMMIT_HERO.z, HERO_CLEAR]);
    heroes++;
  }
  sites.push([SUMMIT_OUTCROP.c[0], SUMMIT_OUTCROP.c[1], SUMMIT_OUTCROP.clear]);
  // 3D miegakure Passage-framing hero pines (real parallax, rain-in-front, night lighting — replaces deleted DOM SVG stickers)
  for (const fp of PASSAGE_FRAMING_HERO_PINES) {
    const fy = g.seat(fp.x, fp.z);
    if (!(fy > 0.5)) continue;
    m.begin(fp.x < 0 ? 0 : 1, "foliage");
    buildHeroNiwaki(m, { ...fp, y: fy }, canopy);
    sites.push([fp.x, fp.z, HERO_CLEAR]);
    heroes++;
  }
  return { canopy, sites, heroes };
}

/** The forum's planter beds: sanctuary cypress flames on the axis and at alternate beds, terrace olives between (instanced). */
/** P4-07 pines per rocky pocket in Wreck Cove. */
export const POCKET_PINES = 3;
/**
 * P4-07 Wreck Cove's two rocky pine pockets: a close knot of POCKET_PINES wind-bent pines in each hollow at the crag
 * foot, round its stone, on dry ground above COVE_POCKET_Y (the trained-pine prototypes, like the crest's).
 */
function covePocketPines(g: Ground, keep: (p: Vec2) => boolean, flora: FloraInstance[]) {
  let planted = 0;
  for (const [k, [psi, d, r]] of COVE_PINE_POCKETS.entries()) {
    const [cx, cz] = coveAt(psi, d), mine: Vec2[] = [];
    for (let i = 0; i < 24 && mine.length < POCKET_PINES; i++) {
      const a = 2.39996 * i + 1.1 * k, q = r * Math.sqrt((i + 0.5) / 24), p: Vec2 = [cx + q * Math.cos(a), cz + q * Math.sin(a)], y = g.seat(p[0], p[1]);
      if (keep(p) || !(y > COVE_POCKET_Y) || [...mine, ...flora.map((f): Vec2 => [f.x, f.z])].some(o => Math.hypot(o[0] - p[0], o[1] - p[1]) < 3.6)) continue;
      if (!(Math.max(...[[1.6, 0], [-1.6, 0], [0, 1.6], [0, -1.6]].map(([u, t]) => Math.abs(g.skin(p[0] + u, p[1] + t) - y))) < 3.4)) continue;
      const seed = 911 + 7 * k + i;
      flora.push(floraInstance({ kind: "niwaki", x: p[0], y, z: p[1], h: 7 + 3.5 * (noise(seed, 1) + 1) / 2, seed }));
      mine.push(p);
    }
    planted += mine.length;
  }
  return planted;
}

function forumTrees(flora: FloraInstance[]) {
  for (const [k, [x, z]] of FORUM.beds.entries()) {
    const seed = 701 + k * 13;
    if (k % 3 === 0) flora.push(floraInstance({ kind: "cypress", x, y: FORUM_Y + 0.7, z, h: 7 + 1.5 * (noise(seed, 1) + 1) / 2, seed }, ["cypress_sanctuary"]));
    else flora.push(floraInstance({ kind: "olive", x, y: FORUM_Y + 0.7, z, h: 3.6 + 0.8 * (noise(seed, 1) + 1) / 2, seed }, ["olive_terrace"]));
  }
}

/**
 * The foliage hook: every `_foliage` triangle and every instanced flora record of the archipelago is planted here and
 * nowhere else, on bare ground only
 * (`keep` holds the plinths, the Pharos crown and forecourt, quays, landmark seats, lamps, stairs, paths, the civic
 * dressing, the lagoon and the bridges). Hero niwaki first on the cliff ledges, promontories and headlands, then the
 * lattice round them, the forum's planters and the Koi Lagoon's lotus and papyrus. The bespoke hero niwaki, date palms,
 * lotus and papyrus are baked into `_foliage`; the lattice, the forum planters and the heroes' almonds are fitted to the
 * sculpted `vegetation.glb` prototypes and returned as `flora` (archipelago-flora.bin). Returns the planted tree count,
 * the hero count, the projected canopy discs of the baked heroes and the flora records.
 */
export function emitFoliage(m: Mesher, g: Ground, w: World, keep: (p: Vec2) => boolean, harbours: ReturnType<typeof marinas>) {
  // hero niwaki on the cliff ledges, promontories and headlands first; the lattice then plants round them
  const flora: FloraInstance[] = [];
  const hero = heroPines(m, g, w, keep, harbours, flora);
  const planted = plantIslands(m, g, w, q => keep(q) || hero.sites.some(s => Math.hypot(q[0] - s[0], q[1] - s[1]) < s[2]), TREE_SPACING, flora);
  const canopy = [...hero.canopy, ...planted.canopy];
  forumTrees(flora);
  const trees = planted.trees + hero.sites.length + FORUM.beds.length + covePocketPines(g, keep, flora);
  // the Koi Lagoon: blue Nile lotus on the water, tall papyrus on the banks
  m.begin(0, "foliage");
  for (let i = 0; i < 34; i++) {
    const a = i * 2.39996, r = Math.sqrt((i + 0.5) / 34) * 0.88, p: Vec2 = [KOI_C[0] + 18 * r * Math.cos(a), KOI_C[1] + 12 * r * Math.sin(a)];
    if (Math.abs(p[1] - 80 - 2.6 * Math.sin(Math.PI * (p[0] + 183.6) / 47.2)) < 3.2 || (Math.abs(p[0] + 160) < 4 && p[1] < 74)) continue;
    lotus(m, p, 3 + i * 0.77);
  }
  for (let i = 0; i < 18; i++) {
    const t = i * Math.PI / 9 + 0.17;
    if (Math.abs(Math.cos(t)) > 0.9 || Math.hypot(...koiAt(t, 1.1).map((v, k) => v - PAVILION[k]) as [number, number]) < 6) continue;
    const [x, z] = koiAt(t, Math.sin(t) < 0 ? 1.04 : 1.12);
    m.begin(0, "foliage");
    papyrus(m, [x, Math.max(0.3, g.skin(x, z)), z], 7 + i);
  }

  return { trees, heroes: hero.heroes, canopy, flora, sites: hero.sites };
}

// ------------------------------------------------------------------ AO: one shared global height grid

const GRID = 1536, ORIGIN = 768;

/**
 * Horizon AO from ONE global max-height grid of every cell's solid triangles (strictly clamped to [0, n - 1]):
 * the Heptastadion (west cell) shades the Acropolis (east cell) and the Garden alike.
 */
export type AOBucket = Pick<Bucket, "p" | "c" | "o" | "s">;
/** A vertical contact for the short-range AO: a trunk or post [x, z, radius, top]. */
export type AOContact = [number, number, number, number];
export function bakeAO(solid: Float32Array, buckets: Array<{ bucket: AOBucket; kind: WoodblockKind }>, near?: Float32Array, contacts: AOContact[] = []) {
  const n = GRID, heights = stampHeights(solid, n, 1);
  const cellOf = (v: number) => Math.min(n - 1, Math.max(0, Math.floor(v + ORIGIN)));
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const radii = [1, 3, 7, 15];
  const h = (u: number, t: number) => heights[Math.min(n - 1, Math.max(0, t)) * n + Math.min(n - 1, Math.max(0, u))];
  // the contact grid: 0.5 m cells over the visible skin and the carved stone too (relief, ornament), plus trunk discs
  const cn = 2 * GRID, close = near ? stampHeights(near, cn, 2) : undefined;
  const cOf = (v: number) => Math.min(cn - 1, Math.max(0, Math.floor((v + ORIGIN) * 2)));
  if (close) for (const [x, z, r, top] of contacts) {
    for (let u = cOf(x - r); u <= cOf(x + r); u++) for (let t = cOf(z - r); t <= cOf(z + r); t++) {
      if (Math.hypot((u + 0.5) / 2 - ORIGIN - x, (t + 0.5) / 2 - ORIGIN - z) > r) continue;
      close[t * cn + u] = Math.max(close[t * cn + u], top);
    }
  }
  const ch = (u: number, t: number) => close![Math.min(cn - 1, Math.max(0, t)) * cn + Math.min(cn - 1, Math.max(0, u))];
  for (const { bucket: b, kind } of buckets) for (let v = 0; v < b.o.length; v++) {
    if (kind === "emissive") { b.c[4 * v + 3] = 1; continue; }
    const x = b.p[3 * v], y = b.p[3 * v + 1] + 0.3, z = b.p[3 * v + 2];
    const u = cellOf(x), t = cellOf(z);
    let occluded = 0;
    for (const [du, dt] of dirs) {
      const step = Math.hypot(du, dt);
      let best = 0;
      for (const r of radii) best = Math.max(best, (h(u + du * r, t + dt * r) - y) / (r * step));
      occluded += best / (1 + best);
    }
    // overhead: anything solid well above this vertex (bridge decks, roofs, terrace lips)
    const over = h(u, t) - y > 3 ? 0.82 : 1;
    // contact: 0.5-2.5 m of rising stone, wall or trunk right beside the vertex darkens its foot (a wall's base course,
    // a stair's inner corner, a boulder's crevice, the turf round a trunk); gentle slopes stay open (a 0.45 rise allowance)
    let contact = 1;
    if (close && kind !== "foliage") {
      const cu = cOf(x), ct = cOf(z), y0 = b.p[3 * v + 1] + 0.45;
      let shade = 0;
      for (const [du, dt] of dirs) {
        const step = Math.hypot(du, dt) * 0.5;
        let best = 0;
        for (const r of [1, 2, 3, 5]) best = Math.max(best, (ch(cu + du * r, ct + dt * r) - y0 - 0.12 * r * step) / (r * step));
        shade += Math.min(1, best) / 8;
      }
      contact = 1 - 0.34 * shade;
    }
    b.c[4 * v + 3] = Math.max(0.3, Math.min(1, (1 - occluded * 0.085) * over * contact * b.s[v]));
  }
}

/** A max-height grid (`n` cells a side, `res` cells a metre about ORIGIN) of the triangles' surface, walls stamped by their top. */
function stampHeights(solid: Float32Array, n: number, res: number) {
  const heights = new Float32Array(n * n).fill(-8);
  const cellOf = (v: number) => Math.min(n - 1, Math.max(0, Math.floor((v + ORIGIN) * res)));
  for (let i = 0; i < solid.length; i += 9) {
    const x = solid[i], z = solid[i + 2], ax = solid[i + 3] - x, az = solid[i + 5] - z, bx = solid[i + 6] - x, bz = solid[i + 8] - z;
    const det = ax * bz - az * bx;
    if (Math.abs(det) < 1e-6) {
      // vertical facet: stamp its top along the footprint segment it stands on
      const top = Math.max(solid[i + 1], solid[i + 4], solid[i + 7]);
      const ex = Math.abs(ax) > Math.abs(bx) ? ax : bx, ez = Math.abs(ax) > Math.abs(bx) ? az : bz;
      const steps = Math.ceil(2 * res * Math.hypot(ex, ez)) + 1;
      for (let k = 0; k <= steps; k++) {
        const c = cellOf(z + ez * k / steps) * n + cellOf(x + ex * k / steps);
        heights[c] = Math.max(heights[c], top);
      }
      continue;
    }
    const u0 = cellOf(x + Math.min(0, ax, bx)), u1 = cellOf(x + Math.max(0, ax, bx));
    const t0 = cellOf(z + Math.min(0, az, bz)), t1 = cellOf(z + Math.max(0, az, bz));
    for (let u = u0; u <= u1; u++) for (let t = t0; t <= t1; t++) {
      const px = (u + 0.5) / res - ORIGIN - x, pz = (t + 0.5) / res - ORIGIN - z;
      const s = (px * bz - pz * bx) / det, f = (pz * ax - px * az) / det;
      if (s < -1e-6 || f < -1e-6 || s + f > 1 + 1e-6) continue;
      const k = t * n + u, y = (1 - s - f) * solid[i + 1] + s * solid[i + 4] + f * solid[i + 7];
      if (y > heights[k]) heights[k] = y;
    }
  }
  return heights;
}

// ------------------------------------------------------------------ GLB output

async function writeCell(name: string, buckets: Record<BucketKey, Bucket>, dir: string) {
  const doc = new Document().setLogger(new Logger(Logger.Verbosity.WARN)), buffer = doc.createBuffer(), scene = doc.createScene(name);
  const gold = rgb(LANTERN_GOLD);
  for (const { key, kind, suffix } of KINDS) {
    const b = buckets[key];
    if (!b.o.length) continue;
    const accessor = (type: "VEC3" | "VEC4", array: Float32Array<ArrayBuffer>) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
    const material = doc.createMaterial(name + suffix).setBaseColorFactor([1, 1, 1, 1]).setMetallicFactor(0).setRoughnessFactor(1)
      .setDoubleSided(kind === "foliage");
    if (kind === "emissive") material.setEmissiveFactor([gold.r, gold.g, gold.b]);
    const prim = doc.createPrimitive().setMaterial(material)
      .setAttribute("POSITION", accessor("VEC3", Float32Array.from(b.p)))
      .setAttribute("NORMAL", accessor("VEC3", Float32Array.from(b.n)))
      .setAttribute("COLOR_0", accessor("VEC4", Float32Array.from(b.c)))
      // unnormalized object ids in [8, 179]; the woodblock shader divides by 255
      .setAttribute("_OBJECTID", doc.createAccessor().setType("SCALAR").setArray(Uint8Array.from(b.o)).setNormalized(false).setBuffer(buffer));
    const mesh = doc.createMesh(name + suffix).addPrimitive(prim).setExtras({ woodblock: kind });
    scene.addChild(doc.createNode(name + suffix).setMesh(mesh).setExtras({ woodblock: kind }));
  }
  await MeshoptEncoder.ready;
  await doc.transform(
    weld(),
    quantize({ ...QUANTIZE, pattern: /^(POSITION|COLOR_0)$/ }),
    meshopt({ encoder: MeshoptEncoder, level: "high", ...MESHOPT }),
  );
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder });
  const glb = await io.writeBinary(doc);
  const path = join(dir, name + ".glb");
  await Promise.all([writeFile(path, glb), writeFile(path + ".gz", gzipSync(glb, { level: 9 }))]);
  return glb.byteLength;
}

// ------------------------------------------------------------------ the archipelago

/**
 * Planting lattice pitch (m): an open grove with architectural ma clearings (canopy over at least `CANOPY_MIN` of the raw
 * island ground). The lattice ships as 20-byte instanced flora records, not cell triangles, so the pitch is set by the
 * canopy the sculpted prototypes throw (a trained pine at full HBVG scale shades about half a baked v3 umbrella pine).
 */
export const TREE_SPACING = 10;
/** Wreck Cove's boulder outcrops (cove.ts): no tree or ground cover on them. */
const COVE_ROCKS = coveBoulders();

export async function generateMeshes(w: World, dir: string) {
  const m = new Mesher(), harbours = marinas();
  // 1. ground, terraces, plinths, bridges, piers
  pharosCrag(m, w);
  const garden = strollGarden(m, w);
  const windows = acropolis(m, w, harbours[0]);
  for (const h of harbours.slice(1)) {
    outerIsland(m, w, h);
    outerFeatures(m, h);
  }
  islets(m, w);
  reefStacks(m);
  wreckCove(m);
  const floorOf = (p: CivicPlot) => p.id === "keeperslog" ? 13 : p.id.startsWith("harbour-office-") && p.id !== "harbour-office-ethereum" ? 2.2
    : p.position[1] === TERRACE.crown ? FLOOR.crown : p.position[1] === TERRACE.upper ? FLOOR.upper
      : p.position[1] === TERRACE.lower ? FLOOR.lower : FLOOR.quay;
  for (const plot of w.civic) {
    const cell = plot.id === "keeperslog" ? 0 : plot.id.startsWith("harbour-office-") && plot.id !== "harbour-office-ethereum" ? 2 : 1;
    m.begin(cell, "arch");
    plinth(m, plot, floorOf(plot));
    if (plot.kind === "warehouse") {
      m.begin(cell, "arch");
      warehouse(m, plot);
    }
  }
  const [grand, koi] = w.bridges;
  const hanging = w.lights.filter(l => l.kind === "arch_lamp").map(l => l.position);
  heptastadion(m, grand, hanging);
  koiBridge(m, koi);
  piers(m, w);

  // 2. seat the garden lantern walk, the monument plazas, the herm-pillar beacons and the obelisks on the built ground
  let g = Ground.from(m);
  gardenPaths(m, g);
  for (const l of w.lights.filter(l => l.kind === "lamp" && l.position[1] < 20)) {
    // (the pedestal stands on the visible lawn, its foot sunk into it)
    const [x, y, z] = l.position, c: Vec2 = [x, z], ground = g.seat(x, z);
    m.begin(0, "ornament");
    m.box(c, 0.3, 1.3, 1.3, ground - 0.6, ground + 0.35, P.ashlar, P.limeShade);
    m.box(c, 0.3, 0.5, 0.5, ground + 0.35, y - 0.5, P.lime, null);
    m.pyramid(c, 0.3, 1.35, 1.35, y + 0.5, y + 1.2, P.slateLit);
    m.as("emissive").box(c, 0.3, 0.7, 0.7, y - 0.5, y + 0.5, P.gold);
  }
  const plazas = w.archipelago.portMonuments!.map(p => {
    monumentPlaza(m, g, p);
    return plazaCourse(p, 3);
  });
  // P4-04 every outer office's processional stair up to its monument (Hyperliquid's too)
  for (const p of w.archipelago.portMonuments!) {
    const island = w.islands.find(i => i.chain === p.chain)!, office = w.civic.find(c => c.kind === "harbour-office:" + island.id.slice(7));
    const flight = office && plazaStair(m, g, office, p);
    if (!flight) throw Error("No processional stair fits on " + p.chain);
    plazas.push(flight);
  }
  for (const h of harbours.slice(1)) {
    if (h.port.isle!.archetype === "carthage-cothon") shipSheds(m, h);
    if (h.port.isle!.archetype === "canopus-canal") canopusArch(m, g, h);
  }
  const seats = [
    // (a retired seat keeps its footprint: the crown and the planting stay as authored around it)
    ...bannerMasts(w).map(b => RETIRED_MASTS.has(b.chain) ? { p: b.position, r: 3.5 }
      : hermBeacon(m, g, b.chain === "Ethereum" ? 1 : 2, b.position, harbours.find(h => h.port.chain === b.chain)!.port.facing)),
    ...harbourObelisks(m, g, harbours[0]),
  ];
  const nearBuilt = (q: Vec2) => plazas.some(p => inside(p, q)) || seats.some(s => Math.hypot(q[0] - s.p[0], q[1] - s.p[1]) < s.r + 3)
    || w.civic.some(p => inside(box([p.position[0], p.position[2]], p.rotationY, p.footprint[0] + 10, p.footprint[1] + 10), q));
  for (const h of harbours.slice(1)) if (h.port.isle!.archetype === "thera-caldera") seats.push(...cycladicHouses(m, g, h, nearBuilt));
  const stones = placeIwakura(m, g, w, garden, harbours, nearBuilt);
  const builtSeats = [...seats];
  seats.push(...stones.map(s => ({ p: s.p, r: s.r + 0.6 })));

  // 3. lush planting on bare ground only: clear of plinths, the crown, quays, seats, stairs, the lagoon and the bridges
  g = Ground.from(m);
  const c: Vec2 = [PHAROS[0], PHAROS[2]], F = PHAROS_FORECOURT;
  const polys: Vec2[][] = [
    ...w.civic.map(p => box([p.position[0], p.position[2]], p.rotationY, p.footprint[0] + 6, p.footprint[1] + 6)),
    chamfered(c, CROWN[0].h + 2, CROWN[0].k), rect(c[0] - F.half - 2, c[1], c[0] + F.half + 8, c[1] + F.to + 2),
    ...w.piers.flatMap(p => p.segments).map(s => box([(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2],
      Math.atan2(s.b[0] - s.a[0], s.b[1] - s.a[1]), s.width + (s.kind === "quay" ? 12 : 6), Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) + 8)),
    ...w.bridges.flatMap(b => b.piers.map(p => box(centroid(p.outer), Math.atan2(b.b[0] - b.a[0], b.b[1] - b.a[1]), 26, 16))),
    rect(-188, 76, -132, 86), ...GARDEN_STAIRS, ...GARDEN_PATHS.flatMap(path => path.slice(1).map((b, i) => strip(path[i], b, PATH_WIDTH + 3).outer)),
    strip(GARDEN_BRIDGE_STAIR.foot, [GARDEN_BRIDGE_STAIR.foot[0] + 16 * GARDEN_BRIDGE_STAIR.dir[0], GARDEN_BRIDGE_STAIR.foot[1] + 16 * GARDEN_BRIDGE_STAIR.dir[1]], 6).outer,
    // the civic dressing: the stoa, the pylon gateway and the stilt pavilions
    rect(STOA[0] - 2, STOA[2] - 2, STOA[1] + 1, STOA[3] + 2), rect(PYLON.x - 6, PYLON.z - 18, PYLON.x + 6, PYLON.z + 18),
    ...STILT_PAVILIONS.map(([zc, x0, x1, d]) => rect(x0 - 2, zc - d / 2 - 3, x1 + 4, zc + d / 2 + 3)),
    // the monument plazas (with 3 m of ma round their stepped courses)
    ...plazas,
  ];
  const keep = (q: Vec2) => polys.some(p => inside(p, q))
    || seats.some(s => Math.hypot(q[0] - s.p[0], q[1] - s.p[1]) < s.r + 1.5)
    || w.lights.some(l => (l.kind === "lamp" || l.kind === "arch_lamp") && Math.hypot(q[0] - l.position[0], q[1] - l.position[2]) < 3)
    || Math.hypot(q[0] - KOI_C[0], (q[1] - KOI_C[1]) * 1.5) < 23.5 || Math.hypot(q[0] - PAVILION[0], q[1] - PAVILION[1]) < 7
    || GARDEN_BOULDERS.some(([x, z, r]) => Math.hypot(q[0] - x, q[1] - z) < r + 1.5)
    || COVE_ROCKS.some(({ c, r }) => Math.hypot(q[0] - c[0], q[1] - c[1]) < r + 1.5);
  // date palms along Alexandria's quay terrace, behind every landing quay of the grand marina
  const eth = harbours[0];
  for (const [k, [lo, hi]] of eth.shape.landings.entries()) for (const a of [lo + 4, hi - 4]) {
    const q = eth.frame.at(a, -11.5), y = g.seat(q[0], q[1]);
    if (keep(q) || !(y > 1.5) || seats.some(s => Math.hypot(q[0] - s.p[0], q[1] - s.p[1]) < s.r + 3)) continue;
    m.begin(1, "foliage");
    buildTree(m, { kind: "palm", x: q[0], y, z: q[1], h: 8.5 + 1.5 * noise(77 + k, a), seed: 4001 + k * 7 + Math.round(a) }, []);
    seats.push({ p: q, r: 3 });
  }
  const { trees, heroes, canopy, flora, sites } = emitFoliage(m, g, w, keep, harbours);

  // 4. occlusion BVH from solid triangles only, then the shared AO bake (cells and the flora seats), then the cells
  const solid = m.solids();
  const bvh = buildOcclusionBVH(solid);
  await writeFile(join(dir, "occlusion.bvh"), serializeOcclusionBVH(bvh));
  const floraSeats: AOBucket = { p: flora.flatMap(f => [f.x, f.y, f.z]), c: flora.flatMap(() => [1, 1, 1, 1]), o: flora.map(() => 8), s: flora.map(() => 1) };
  const trunks: AOContact[] = [...flora.map(f => [f.x, f.z, 0.5, f.y + 2.5] as AOContact), ...sites.map(([x, z]) => [x, z, 0.6, g.skin(x, z) + 3] as AOContact)];
  bakeAO(solid, [...m.cells.flatMap(c => KINDS.map(({ key, kind }) => ({ bucket: c[key], kind }))), { bucket: floraSeats, kind: "foliage" }],
    m.solids(["terrain", "arch", "relief", "ornament"]), trunks);
  for (const [i, f] of flora.entries()) f.ao = floraSeats.c[4 * i + 3];
  await writeFile(join(dir, FLORA_FILE), encodeFlora(flora));
  for (const c of m.cells) for (const { key } of KINDS) smoothNormals(c[key]);
  // 5. the ground cover (HBGC v1): read off the finished ground, its colours and its baked AO
  const cover = groundCover(m, w, g, garden, polys, [...builtSeats, ...seats.filter(s => !stones.some(t => t.p === s.p) && !builtSeats.includes(s))],
    stones, [...flora.map((f): Vec3 => [f.x, f.z, 0.5]), ...sites.map(([x, z]): Vec3 => [x, z, 0.8])]);
  // the Stroll Garden's karikomi: clipped mounds hug at least half of the battered wall feet
  if (!(cover.wallHug >= 0.5)) throw new Error(`Ground cover hugs ${(100 * cover.wallHug).toFixed(0)}% of the garden's wall feet (< 50%)`);
  await writeFile(join(dir, GROUNDCOVER_FILE), encodeHBGC(cover.anchors));
  const bytes: Record<string, number> = {};
  for (const [i, name] of cells.entries()) bytes[name] = await writeCell(name, m.cells[i], dir);
  return { triangles: bvh.triangleCount, trees, heroes, windows, reefStacks: REEF_STACKS.length, canopy, bytes, flora: flora.length,
    groundcover: { anchors: cover.anchors.map(a => a.length), wallHug: +cover.wallHug.toFixed(3), stoneHug: +cover.stoneHug.toFixed(3) } };
}

/**
 * Feed the ground-cover scatter: the visible ground (terrain + relief) and its blockers (built, carved and lantern
 * buckets), the hard keep-outs (the planting polygons, the built seats, lamps, the Stroll Garden's flights, waterfall
 * and pavilion, the Wreck Cove's wrecks, boards and props) and the features it hugs.
 */
function groundCover(m: Mesher, w: World, g: Ground, garden: GardenPlan, polys: Vec2[][], built: Array<{ p: Vec2; r: number }>,
  stones: Array<{ p: Vec2; r: number }>, trunks: Vec3[]): ScatterResult {
  const surface = new Surface(m.cells.flatMap(c => [c.terrain, c.relief]), m.cells.flatMap(c => [c.arch, c.ornament, c.emissive, c.window]));
  const cove = w.zones.wreckCove! as unknown as { slots: CoveSlotSpec[]; memorialArc: Array<{ position: Vec3 }>; props: CoveProp[] };
  const coveFeet = [...cove.slots.map(s => slotFootprint(s, 2)), ...cove.props.map(p => propFootprint(p, 1.5))];
  const flights = GARDEN_FLIGHTS.map(([top, dir, wd, n, tr]) => strip(top, [top[0] + dir[0] * n * tr, top[1] + dir[1] * n * tr], wd + 1.6).outer);
  const hard = (q: Vec2) => polys.some(p => inside(p, q)) || flights.some(p => inside(p, q))
    || built.some(s => Math.hypot(q[0] - s.p[0], q[1] - s.p[1]) < s.r + 0.5)
    || w.lights.some(l => (l.kind === "lamp" || l.kind === "arch_lamp") && Math.hypot(q[0] - l.position[0], q[1] - l.position[2]) < 2)
    || Math.hypot(q[0] - PAVILION[0], q[1] - PAVILION[1]) < 6.5 || Math.hypot(q[0] - GARDEN_FALL.top[0], q[1] - 69) < 4.5
    || coveFeet.some(p => inside(p, q)) || cove.memorialArc.some(a => Math.hypot(q[0] - a.position[0], q[1] - a.position[2]) < 2.5)
    || COVE_ROCKS.some(({ c, r }) => Math.hypot(q[0] - c[0], q[1] - c[1]) < r + 0.4);
  const coasts = w.islands.flatMap(i => i.land.map(l => {
    const xs = l.outer.map(p => p[0]), zs = l.outer.map(p => p[1]);
    return { ring: l.outer, box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] };
  }));
  const ashore = (q: Vec2) => coasts.some(({ ring, box: [x0, z0, x1, z1] }) =>
    q[0] > x0 && q[0] < x1 && q[1] > z0 && q[1] < z1 && inside(ring, q) && lineDist(q, ring) > 1.2);
  const water = (q: Vec2) => Math.hypot((q[0] - KOI_C[0]) / 18, (q[1] - KOI_C[1]) / 12) < 1.01 || !ashore(q);
  // the battered wall feet, every ~2 m, and the rims' sharp turns
  const walls: Array<{ p: Vec2; out: Vec2; top: number }> = [], corners: Vec2[] = [];
  for (const t of garden.tiers) {
    const n = t.F.length;
    for (let i = 0; i < n; i++) {
      const a = t.F[i], b = t.F[(i + 1) % n], k = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2));
      for (let j = 0; j < k; j++) {
        const f = j / k, o = [t.nrm[i][0] * (1 - f) + t.nrm[(i + 1) % n][0] * f, t.nrm[i][1] * (1 - f) + t.nrm[(i + 1) % n][1] * f], l = Math.hypot(o[0], o[1]) || 1;
        walls.push({ p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], out: [o[0] / l, o[1] / l], top: t.Y[i] * (1 - f) + t.Y[(i + 1) % n] * f });
      }
      const u = t.L[(i - 2 + n) % n], v = t.L[i], x = t.L[(i + 2) % n];
      const turn = Math.abs(Math.atan2(Math.sin(Math.atan2(x[1] - v[1], x[0] - v[0]) - Math.atan2(v[1] - u[1], v[0] - u[0])),
        Math.cos(Math.atan2(x[1] - v[1], x[0] - v[0]) - Math.atan2(v[1] - u[1], v[0] - u[0]))));
      if (turn > 0.35) corners.push([t.F[i][0] + t.nrm[i][0] * 1.2, t.F[i][1] + t.nrm[i][1] * 1.2]);
    }
  }
  const cheeks: Vec2[] = GARDEN_FLIGHTS.flatMap(([top, dir, wd, n, tr]) => {
    const px = -dir[1], pz = dir[0], foot: Vec2 = [top[0] + dir[0] * n * tr, top[1] + dir[1] * n * tr];
    return [-1, 1].flatMap(sd => [foot, top].map((e): Vec2 => [e[0] + px * sd * (wd / 2 + 1.9), e[1] + pz * sd * (wd / 2 + 1.9)]));
  });
  // every ~4 m along each (spline) path, alternating sides
  const pathEdges: Vec2[] = GARDEN_PATHS.flatMap(path => {
    const out: Vec2[] = [], off = PATH_WIDTH / 2 + 1.7;
    let at = 2;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      for (; at <= len; at += 4) {
        const sd = out.length % 2 ? 1 : -1;
        out.push([a[0] + ux * at - uz * sd * off, a[1] + uz * at + ux * sd * off]);
      }
      at -= len;
    }
    return out;
  });
  const reeds: Vec2[] = [];
  for (let i = 0; i < 90; i++) {
    const t = i * 2 * Math.PI / 90 + 0.03 * Math.sin(i * 7.1);
    if (Math.abs(Math.cos(t)) > 0.93) continue; // the bridge landings
    reeds.push(koiAt(t, 1.05 + 0.05 * ((i * 7) % 3)));
  }
  return scatterGroundCover({
    surface, skin: (x, z) => g.skin(x, z), hard, water, walls,
    shore: q => Math.min(...coasts.filter(({ box: [x0, z0, x1, z1] }) => q[0] > x0 - 8 && q[0] < x1 + 8 && q[1] > z0 - 8 && q[1] < z1 + 8)
      .map(({ ring }) => lineDist(q, ring))),
    allow: (arch, q, cls) => {
      if (arch !== "flowers" && arch !== "coastal") return true;
      const id = w.islands.find(i => i.land.some(l => inside(l.outer, q)))?.id;
      // the cove is a graveyard of wrecks and epitaph boards: scree, maquis and grass, never wildflowers
      if (arch === "flowers") return id !== "wreck-cove";
      // the Stroll Garden's suhama strands stay clean raked sand: its sea-sage only on the turf verge above them (and
      // the iris round the Koi Lagoon)
      if (id !== "stroll-garden") return true;
      if (Math.hypot((q[0] - KOI_C[0]) / 18, (q[1] - KOI_C[1]) / 12) < 1.4) return true;
      return cls === "sward" && inside(garden.lawn, q) && lineDist(q, garden.lawn) < 2.8;
    },
    weight: q => {
      const id = w.islands.find(i => i.land.some(l => inside(l.outer, q)))?.id;
      return id === "stroll-garden" ? 1.45 : id === "civic-acropolis" ? 0.8 : id === "pharos-crag" ? 0.9 : 0.95;
    }, corners, cheeks, pathEdges, reeds, trunks,
    stones: [...GARDEN_BOULDERS.map(([x, z, r]): Vec3 => [x, z, r]), ...stones.map(s => [s.p[0], s.p[1], s.r] as Vec3)],
  });
}
