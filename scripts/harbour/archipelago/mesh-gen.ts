import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Document, Logger, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { meshopt, quantize, weld } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";
import { Color, ShapeUtils, Vector2 } from "three";
import type { CivicPlot } from "../../../src/harbour/identity/types";
import type { BridgeV3, Vec2, Vec3 } from "../../../src/harbour/layout/types";
import {
  buildOcclusionBVH, raycastOcclusionBVH, serializeOcclusionBVH, type OcclusionBVH,
} from "../../../src/harbour/engine/bvh";
import { WOODBLOCK_TOKENS as ink } from "../../../src/harbour/world/woodblock-palette";
import {
  axis, box, cells, heptaDeck, KEEPERSLOG, local, marinas, noise, PHAROS, PHAROS_PLATEAU, SHIPYARD, SLIP_INLET,
  starRadius, TERRACE, type Landmark, type World,
} from "./world";

// ------------------------------------------------------------------ contract

export type WoodblockKind = "terrain" | "arch" | "foliage" | "emissive";
/** One named node + mesh per woodblock kind per cell (`${cell}${suffix}`, extras `{ woodblock: kind }`). */
export const KINDS: Array<{ kind: WoodblockKind; suffix: string }> = [
  { kind: "terrain", suffix: "_terrain" },
  { kind: "arch", suffix: "_arch" },
  { kind: "foliage", suffix: "_foliage" },
  { kind: "emissive", suffix: "_lantern_emissive" },
];
/** The three cell GLBs together (meshopt-compressed, uncompressed .glb bytes). */
export const GLB_BUDGET = 900 * 1024;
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
  bengara: ink.bengaraOchre, bengaraLit: ink.bengaraOchreLit, gold: LANTERN_GOLD,
  sand: "#d8bd8b", sandWet: "#b9a172", earth: "#9a8462", moss: "#829261", mossDeep: "#6c7d50", lawn: "#77905a",
  jade: ink.seaJadeDay, dock: "#5e6f66",
  pine: [ink.pineDark, ink.pineMid, ink.pineLit], almond: ["#f5dcd0", "#dfa7a0"], cypress: ["#163a33", "#24503f", "#2f5e47"],
  lotusPad: "#3f6b4a", lotus: [ink.nileLotusBlue, "#e8e2d2"], papyrus: "#7d9a4f", papyrusTuft: "#a9b860",
};
const BASALT = ["#35444b", "#566465", "#485354", "#687371", "#424c55"];
const pick = (list: string[], i: number) => list[((i % list.length) + list.length) % list.length];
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
const octagon = (c: Vec2, r: number, phase = Math.PI / 8): Vec2[] =>
  Array.from({ length: 8 }, (_, i) => [c[0] + r * Math.cos(phase + i * Math.PI / 4), c[1] + r * Math.sin(phase + i * Math.PI / 4)]);

// ------------------------------------------------------------------ the mesher

class Bucket {
  p: number[] = [];
  n: number[] = [];
  c: number[] = [];
  o: number[] = [];
  /** per-vertex AO multiplier authored with the geometry (cloud-pad undersides) */
  s: number[] = [];
}

type Color3 = string | ((i: number) => string);
const paint = (c: Color3, i: number) => typeof c === "string" ? c : c(i);

/**
 * Flat-faceted woodblock triangle soup per cell and kind. Every authored object gets one constant `_OBJECTID`
 * in [8, 250] (a stride permutation keeps neighbouring objects far apart in the ink-wobble hash).
 */
class Mesher {
  readonly cells = cells.map(() => Object.fromEntries(KINDS.map(k => [k.kind, new Bucket()])) as Record<WoodblockKind, Bucket>);
  private serial = 0;
  cell = 0;
  kind: WoodblockKind = "terrain";
  id = 8;
  shade = 1;

  begin(cell: number, kind: WoodblockKind) {
    this.cell = cell;
    this.kind = kind;
    this.id = 8 + (this.serial++ * 89) % 243;
    return this;
  }

  as(kind: WoodblockKind) {
    this.kind = kind;
    return this;
  }

  tri(a: Vec3, b: Vec3, c: Vec3, color: string, normals?: Vec3[], shades?: number[]) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 2e-5) return;
    nx /= l; ny /= l; nz /= l;
    const k = this.cells[this.cell][this.kind], { r, g, b: blue } = rgb(color);
    for (let i = 0; i < 3; i++) {
      const p = i === 0 ? a : i === 1 ? b : c, n = normals?.[i];
      k.p.push(p[0], p[1], p[2]);
      if (n) k.n.push(n[0], n[1], n[2]);
      else k.n.push(nx, ny, nz);
      k.c.push(r, g, blue, 1);
      k.o.push(this.id);
      k.s.push(shades?.[i] ?? this.shade);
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
      const A = all[a], B = all[b], C = all[c];
      const up = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
      if (up >= 0) this.tri(A, B, C, paint(color, i));
      else this.tri(A, C, B, paint(color, i));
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
  solids(kinds: WoodblockKind[] = ["terrain", "arch"]) {
    const parts = this.cells.flatMap(c => kinds.map(k => c[k].p));
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

// ------------------------------------------------------------------ ground queries

class Ground {
  constructor(private readonly terrain: OcclusionBVH, private readonly solid: OcclusionBVH) {}
  static from(m: Mesher) {
    return new Ground(buildOcclusionBVH(m.solids(["terrain"])), buildOcclusionBVH(m.solids()));
  }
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
/** Insert the coast points at given angles (exact on the outline) so inner squares keep their corners. */
function withAngles(coast: Vec2[], c: Vec2, angles: number[]) {
  const pts = [...coast];
  for (const t of angles) {
    const r = starRadius(coast, c, t);
    pts.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
  }
  return byAngle(pts, c);
}

// ------------------------------------------------------------------ the Pharos crag

/** Steep, asymmetric basalt crag; the 72 m limestone bastion seats the Pharos GLB flush at 26 m. */
function pharosCrag(m: Mesher, w: World) {
  const island = w.islands.find(i => i.id === "pharos-crag")!, c: Vec2 = [PHAROS[0], PHAROS[2]];
  const foot = 38, corners = [-3, -1, 1, 3].map(k => k * Math.PI / 4);
  const coast = withAngles(densify(byAngle(island.land[0].outer, c), 12), c, corners);
  const square = (t: number) => foot / Math.max(Math.abs(Math.cos(t)), Math.abs(Math.sin(t)));
  // Sheer cliffs toward the Red Passage (east) and the open north; a low basalt bench under the Shoals sightlines (west).
  const profile = {
    E: [1.6, 15.5, 20.5, 22.4, 23.4], N: [1.3, 13.5, 18.5, 21.2, 22.8],
    W: [0.6, 2.6, 5.4, 8.2, 10.2], S: [0.9, 4.2, 7.8, 10.6, 12.2],
  };
  const height = (k: number) => (t: number, _p: Vec2, i: number) => {
    const wE = Math.max(0, Math.cos(t)) ** 2, wW = Math.max(0, -Math.cos(t)) ** 2;
    const wS = Math.max(0, Math.sin(t)) ** 2, wN = Math.max(0, -Math.sin(t)) ** 2;
    const h = wE * profile.E[k] + wW * profile.W[k] + wS * profile.S[k] + wN * profile.N[k];
    // radial spurs and gullies on the high flanks; the west bench stays under the Shoals sightlines
    const spur = 2.4 * Math.sin(5 * t + 0.7) * (1 - wW) * (1 - wS * 0.6);
    return k > 0 && k < 4 ? h + spur + 1.5 * noise(41 + k, i) : h;
  };
  m.begin(0, "terrain");
  const r = rings(c, coast, square, [0, 0.12, 0.32, 0.6, 1].map((f, k) => ({ f, y: height(k), jitter: 2.6 })), 21);
  m.band(skirt(c, coast, 3, -5), r[0], i => pick(BASALT, i + 2));
  m.band(r[0], r[1], i => pick(BASALT, i));
  m.band(r[1], r[2], i => pick(BASALT, i * 3 + 1));
  m.band(r[2], r[3], i => i % 4 === 3 ? P.mossDeep : pick(BASALT, i * 2 + 3));
  m.band(r[3], r[4], i => i % 3 ? pick(BASALT, i + 4) : P.moss);

  // the bastion: three ashlar courses, the top one exactly the 72.2 m plateau at 26 m
  m.begin(0, "arch");
  const sq = (h: number) => rect(c[0] - h, c[1] - h, c[0] + h, c[1] + h);
  m.prism(sq(foot), 6, 24, i => i % 2 ? P.ashlar : P.ashlarDeep, P.paving, { height: 0.8, color: P.limeShade });
  m.prism(sq(37.1), 24, 25.4, P.ashlar, P.limeShade);
  m.prism(sq(PHAROS_PLATEAU / 2 + 0.1), 25.4, PHAROS[1], P.lime, P.lime);

  // the Keeper's Log shelf, cut into the south flank clear of the 68.6 m courtyard, with a stair to the plateau
  const [kx, , kz] = KEEPERSLOG.position;
  m.prism([[kx - 13, kz - 12.5], [kx + 13, kz - 12.5], [kx + 14, kz + 6], [kx + 9, kz + 10.5], [kx - 9, kz + 10.5], [kx - 14, kz + 5]],
    4, 13, i => i % 2 ? P.ashlar : P.ashlarDeep, P.paving, { height: 0.7, color: P.limeShade });
  stair(m, [kx + 13, kz - 10], [1, 0], 4.2, 13, 1, 1.36, 9);
  m.box([c[0] + 33.4, kz - 10], 0, 5, 6, 9, PHAROS[1], P.ashlar, P.paving);
}

/** A straight flight of `n` steps from `bottom` climbing along unit `dir`, each a box from `base`. */
function stair(m: Mesher, bottom: Vec2, dir: Vec2, width: number, n: number, rise: number, tread: number, base: number) {
  const yaw = Math.atan2(dir[0], dir[1]);
  for (let k = 0; k < n; k++) {
    const s = (k + 0.5) * tread;
    m.box([bottom[0] + dir[0] * s, bottom[1] + dir[1] * s], yaw, width, tread, base, base + (k + 1) * rise,
      k % 2 ? P.limeShade : P.ashlar, P.lime);
  }
}

// ------------------------------------------------------------------ the Stroll Garden

const KOI_C: Vec2 = [-160, 80];
const koiR = (t: number) => 1 / Math.sqrt((Math.cos(t) / 18) ** 2 + (Math.sin(t) / 12) ** 2);
const LAWN = 2.9;

function strollGarden(m: Mesher, w: World) {
  const island = w.islands.find(i => i.id === "stroll-garden")!, c = KOI_C;
  const coast = densify(byAngle(island.land[0].outer, c), 13);
  m.begin(0, "terrain");
  // suhama coves: pale sand beaches stepping up to the moss lawn
  const r = rings(c, coast, koiR, [
    { f: 0, y: (_t, _p, i) => 0.45 + 0.2 * noise(5, i) },
    { f: 0.06, y: (_t, _p, i) => 1.55 + 0.35 * noise(6, i), jitter: 1.2 },
    { f: 0.14, y: () => LAWN },
  ], 7);
  m.band(skirt(c, coast, 2.5, -4), r[0], P.sandWet);
  m.band(r[0], r[1], i => i % 4 ? P.sand : P.sandWet);
  m.band(r[1], r[2], i => i % 3 ? P.lawn : P.moss);
  // the Koi Lagoon bank (a hole in the coast: sea water at 0 m)
  const koi = (scale: number, y: number) => Array.from({ length: 24 }, (_, i): Vec3 => {
    const t = -Math.PI + (i + 0.5) * Math.PI / 12;
    return [c[0] + koiR(t) * scale * Math.cos(t), y, c[1] + koiR(t) * scale * Math.sin(t)];
  });
  const bankTop = koi(1.3, LAWN), edge = koi(1, 0.3), under = koi(0.88, -2.5);
  m.cap(r[2], i => i % 5 ? P.lawn : P.moss, [bankTop]);
  m.band(edge, bankTop, i => i % 3 ? P.sand : P.earth, true);
  m.band(under, edge, P.sandWet, true);

  // the rock hill north of the lagoon: the garden waterfall leaves its south lip at 11.5 m
  const h: Vec2 = [-160, 44], n = 18;
  const hill = (rx: number, rn: number, rs: number, dx: number, y: (t: number, i: number) => number, j = 0) =>
    Array.from({ length: n }, (_, i): Vec3 => {
      const t = i * 2 * Math.PI / n, s = Math.sin(t), rz = s > 0 ? rs : rn, k = i === 4 ? 1 : 1 + j * noise(61 + rx, i);
      return [h[0] + dx + rx * k * Math.cos(t), y(t, i), h[1] + rz * k * s];
    });
  const base = hill(28, 15, 19.5, 0, () => LAWN - 0.4, 0.14);
  const shoulder = hill(19, 9, 12.5, -3, (t, i) => 7.6 + 1.6 * noise(71, i) + 1.2 * Math.cos(2 * t), 0.12);
  // a twin-peaked ridge (east and west summits), the waterfall lip in its southern saddle at 11.5 m
  const crest = hill(12, 4.5, 11, 0, (t, i) => i === 4 ? 11.6 : 12.2 + 1.5 * Math.cos(2 * t) + 0.4 * noise(73, i), 0.08);
  m.band(base, shoulder, i => pick(BASALT, i));
  m.band(shoulder, crest, i => i % 3 ? pick(BASALT, i + 3) : P.mossDeep);
  m.cap(crest, i => i % 2 ? P.moss : P.mossDeep);
  // ishi: faceted garden boulders set in the moss
  for (const [k, [x, z, r, ht]] of [[-198, 64, 2.2, 2.6], [-194, 70, 1.4, 1.6], [-122, 70, 1.9, 2.2], [-136, 104, 1.6, 1.8], [-178, 104, 2.4, 2.4], [-142, 60, 1.3, 1.4]].entries()) {
    const lo = Array.from({ length: 5 }, (_, i): Vec3 => {
      const a = i * 1.2566 + k, q = r * (1 + 0.2 * noise(81 + k, i));
      return [x + q * Math.cos(a), LAWN - 0.3, z + q * 0.8 * Math.sin(a)];
    });
    const hi = lo.map((p, i): Vec3 => [lerp(p[0], x, 0.45), LAWN + ht * (0.8 + 0.2 * noise(91 + k, i)), lerp(p[2], z, 0.45)]);
    m.band(lo, hi, i => pick(BASALT, i + k));
    m.cap(hi, pick(BASALT, k + 2));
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

function acropolis(m: Mesher, w: World) {
  const island = w.islands.find(i => i.id === "civic-acropolis")!;
  // the mesh base widens the land inlet to the full slip notch (a wet slip apron rims the basin)
  const [yx, , yz] = SHIPYARD.position;
  const nx0 = yx + SLIP_NOTCH[0], nx1 = yx + SLIP_NOTCH[1], nz0 = yz + SLIP_NOTCH[2];
  const base = island.land[0].outer.map(([x, z]): Vec2 =>
    x === SLIP_INLET.x0 ? [nx0, z === SLIP_INLET.z0 ? nz0 : z] : x === SLIP_INLET.x1 ? [nx1, z === SLIP_INLET.z0 ? nz0 : z] : [x, z]);
  const rocky = (p: Vec2[]) => (i: number) => {
    const a = p[i], b = p[(i + 1) % p.length], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
    // outward normal of a positive ring is (dz, -dx)
    return dz / l < -0.55 || -dx / l < -0.55 ? pick(BASALT, i) : i % 2 ? P.ashlar : P.ashlarDeep;
  };
  m.begin(1, "terrain");
  const b = orient(base);
  m.prism(b, -5, FLOOR.quay, rocky(b), i => i % 3 ? P.limeShade : P.ashlar, { height: 0.7, color: P.lime });
  // the slip basin: flooded floor and a wet apron rim under the kit's slip ramps
  m.prism(rect(nx0, nz0, nx1, 92), -5, -1.2, P.dock, P.dock);
  for (const r of [rect(nx0, nz0, SLIP_INLET.x0, 92), rect(nx0, nz0, nx1, SLIP_INLET.z0), rect(SLIP_INLET.x1, nz0, nx1, 92)])
    m.prism(r, -5, 0.2, P.ashlarDeep, P.sandWet);

  const L = orient(L_TERRACE), U = orient(U_TERRACE), C = orient(C_TERRACE);
  // terrace gardens on the lower rim, paved upper terrace, bright limestone crown
  m.prism(L, FLOOR.quay, FLOOR.lower, rocky(L), i => i % 4 ? P.lawn : P.moss, { height: 0.8, color: P.lime });
  m.prism(U, FLOOR.lower, FLOOR.upper, i => i % 2 ? P.ashlar : P.ashlarDeep, i => i % 3 ? P.paving : P.limeShade, { height: 0.8, color: P.lime });
  m.prism(C, FLOOR.upper, FLOOR.crown - 1.4, i => i % 2 ? P.ashlar : P.ashlarDeep, null);
  m.prism(C, FLOOR.crown - 1.4, FLOOR.crown, P.bengara, P.paving, { height: 0.8, color: P.lime });

  m.begin(1, "arch");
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
}

// ------------------------------------------------------------------ outer chain islands

function outerIsland(m: Mesher, w: World, port: ReturnType<typeof marinas>[number]) {
  const { port: spec, shape, frame: f } = port, isle = spec.isle!, E = spec.elevation;
  const island = w.islands.find(i => i.chain === spec.chain)!;
  const coast = byAngle(island.land[0].outer, island.center);
  // Scale rings about a point set back from the island centre: the crown peaks inland, the waterfront stays a terrace.
  const [ca, cb] = f.toLocal(island.center), back = 0.24 * isle.rn;
  let c = f.at(ca - isle.headland * 0.08 * isle.ru, cb - back);
  const sweep = coast.map(q => Math.atan2(q[1] - c[1], q[0] - c[0]));
  if (sweep.some((t, i) => i && t < sweep[i - 1])) c = island.center;
  const cbb = f.toLocal(c)[1];
  // rings land on exact cove-frame lines along the waterfront: quay, -6, -14, -25.5 (terrace back)
  const scales = [-6, -14, -25.5].map(b => (b - cbb) / (-1.5 - cbb));
  const office = w.civic.find(p => p.kind === "harbour-office:" + island.id.slice(7))!;
  const [ox, , oz] = office.position, oc = Math.cos(office.rotationY), os = Math.sin(office.rotationY);
  const front = (p: Vec2) => {
    const [a, b] = f.toLocal(p);
    return { a, b, wA: clamp01((a - (shape.aLo - 26)) / 8) * clamp01((shape.aHi + 26 - a) / 8) * (b > -40 ? 1 : 0) };
  };
  const H = (p: Vec2, s: number, i: number) => {
    const { b, wA } = front(p), t = Math.atan2(p[1] - c[1], p[0] - c[0]);
    // multi-ridge crown: two or three spurs and saddles about the peak, rising inland
    const ridge = 0.55 + 0.25 * Math.cos(2 * t + 1.3 * isle.seed) + 0.2 * Math.cos(3 * t + 2.1 * isle.seed);
    const crown = E * Math.min(1, 0.45 + 0.55 * (1 - s) ** 0.6 * (0.6 + 0.4 * ridge)) * (1 + 0.05 * noise(isle.seed * 13, i));
    const nat = 0.7 + (Math.min(E, crown) - 0.7) * smooth((1 - s) / 0.3) ** 0.8;
    const cap = b > -26 ? 2.2 : lerp(2.2, E, clamp01((-26 - b) / 7));
    const h = lerp(nat, cap, wA);
    // the harbour office terrace: ground within reach of its plinth stays on the quay apron
    const dx = p[0] - ox, dz = p[1] - oz, u = dx * oc - dz * os, tt = dx * os + dz * oc;
    const d = Math.hypot(Math.max(0, Math.abs(u) - office.footprint[0] / 2), Math.max(0, Math.abs(tt) - office.footprint[1] / 2));
    return Math.min(h, 2.2 + Math.max(0, d - 17) * 1.2);
  };
  const ring = (s: number) => coast.map((q, i): Vec3 => {
    const j = s < 0.99 && s > 0.2 ? 1 + 0.03 * noise(isle.seed * 5 + s * 9, i) : 1;
    const p: Vec2 = [c[0] + (q[0] - c[0]) * s * j, c[1] + (q[1] - c[1]) * s * j];
    return v3(p, s === 0.97 ? Math.max(1.25, H(p, s, i)) : H(p, s, i));
  });
  m.begin(2, "terrain");
  const rs = [1, 0.97, ...scales, 0.14].map(ring);
  // waterfront bands are quay apron paving; elsewhere suhama sand coves under faceted basalt and moss
  const quay = (r: Vec3[]) => (i: number) => front([r[i][0], r[i][2]]).wA > 0.5 && r[i][1] < 2.3;
  m.band(skirt(c, coast, 2.6, -4.5), rs[0], P.sandWet);
  m.band(rs[0], rs[1], i => quay(rs[1])(i) ? P.limeShade : i % 4 ? P.sand : P.sandWet);
  m.band(rs[1], rs[2], i => quay(rs[2])(i) ? P.paving : pick(BASALT, i + isle.seed));
  m.band(rs[2], rs[3], i => quay(rs[3])(i) ? P.paving : i % 4 === 1 ? P.earth : pick(BASALT, 2 * i + isle.seed));
  m.band(rs[3], rs[4], i => quay(rs[4])(i) ? P.limeShade : i % 3 ? P.mossDeep : pick(BASALT, i));
  m.band(rs[4], rs[5], i => i % 3 === 2 ? pick(BASALT, i) : i % 2 ? P.moss : P.mossDeep);
  m.cap(rs[5], i => i % 3 ? P.moss : P.lawn);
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

function heptastadion(m: Mesher, b: BridgeV3, lanterns: Vec3[]) {
  m.begin(0, "arch");
  const { length: len, point } = axis(b), mid = len / 2, half = b.width / 2, span = b.spans[0];
  const dx = (b.b[0] - b.a[0]) / len, dz = (b.b[1] - b.a[1]) / len, perp: Vec3 = [-dz, 0, dx];
  const deck = (s: number) => heptaDeck(s, len);
  const out = (side: number): Vec3 => [perp[0] * side, 0, perp[2] * side];
  const side = (s0: number, s1: number) => {
    const cc = (s0 + s1) / 2, r = (s1 - s0) / 2;
    return (s: number) => 7 + Math.sqrt(Math.max(0, r * r - (s - cc) ** 2));
  };
  // stations: [s, soffit] per region
  type Region = { kind: "pier" | "side" | "main"; st: Vec2[] };
  const sample = (s0: number, s1: number, n: number, y: (s: number) => number): Vec2[] =>
    Array.from({ length: n + 1 }, (_, i) => [s0 + (s1 - s0) * i / n, y(s0 + (s1 - s0) * i / n)]);
  const west = side(6, mid - 50), east = side(mid + 50, len - 6);
  const regions: Region[] = [
    { kind: "pier", st: [[0, 12], [6, 12]] },
    { kind: "side", st: sample(6, mid - 50, 6, west) },
    { kind: "pier", st: [[mid - 50, 26], [mid - 40, 26]] },
    { kind: "main", st: span.underside.map(([s, y]) => [s, y] as Vec2) },
    { kind: "pier", st: [[mid + 40, 26], [mid + 50, 26]] },
    { kind: "side", st: sample(mid + 50, len - 6, 6, east) },
    { kind: "pier", st: [[len - 6, 12], [len, 12]] },
  ];
  const at = (s: number, off: number, y: number) => v3(point(s, off), y);
  let post = 0;
  for (const { kind, st } of regions) for (let i = 1; i < st.length; i++) {
    const [s0, y0] = st[i - 1], [s1, y1] = st[i], d0 = deck(s0), d1 = deck(s1);
    // closed box section: soffit (the certified underside over the arch), deck and two spandrel walls
    m.quad(at(s0, -half, d0), at(s1, -half, d1), at(s1, half, d1), at(s0, half, d0), P.paving, [0, 1, 0]);
    if (kind === "main") {
      const cut = s0 + 1.2, yc = y0 + (y1 - y0) * 1.2 / (s1 - s0);
      m.quad(at(s0, -half, y0), at(cut, -half, yc), at(cut, half, yc), at(s0, half, y0), P.cedar, [0, -1, 0]);
      m.quad(at(cut, -half, yc), at(s1, -half, y1), at(s1, half, y1), at(cut, half, yc), P.limeShade, [0, -1, 0]);
    } else if (kind === "side") m.quad(at(s0, -half, y0), at(s1, -half, y1), at(s1, half, y1), at(s0, half, y0), P.limeShade, [0, -1, 0]);
    for (const sd of [-1, 1]) {
      const o = sd * half;
      m.quad(at(s0, o, y0), at(s1, o, y1), at(s1, o, d1), at(s0, o, d0), i % 2 ? P.lime : P.limeShade, out(sd));
      if (kind !== "pier") {
        // projecting voussoir ring (never below the certified soffit); a Bengara keystone at the crown
        const depth = kind === "main" ? 2.4 : 1.5, ro = sd * (half + 0.45);
        const key = kind === "main" && Math.abs((s0 + s1) / 2 - mid) < 4;
        const col = key ? P.bengara : i % 2 ? P.lime : P.limeShade;
        m.quad(at(s0, ro, y0), at(s1, ro, y1), at(s1, ro, y1 + depth), at(s0, ro, y0 + depth), col, out(sd));
        m.quad(at(s0, o, y0), at(s1, o, y1), at(s1, ro, y1), at(s0, ro, y0), col, [0, -1, 0]);
        m.quad(at(s0, o, y0 + depth), at(s1, o, y1 + depth), at(s1, ro, y1 + depth), at(s0, ro, y0 + depth), col, [0, 1, 0]);
      }
      // carved Bengara balustrade: rail on posts at every other station
      const ri = sd * (half - 0.55), ro2 = sd * (half - 0.08);
      m.quad(at(s0, ri, d0 + 1.3), at(s1, ri, d1 + 1.3), at(s1, ro2, d1 + 1.3), at(s0, ro2, d0 + 1.3), P.bengaraLit, [0, 1, 0]);
      m.quad(at(s0, ro2, d0 + 0.95), at(s1, ro2, d1 + 0.95), at(s1, ro2, d1 + 1.3), at(s0, ro2, d0 + 1.3), P.bengara, out(sd));
      m.quad(at(s0, ri, d0 + 0.95), at(s1, ri, d1 + 0.95), at(s1, ri, d1 + 1.3), at(s0, ri, d0 + 1.3), P.bengara, out(-sd));
      m.quad(at(s0, ro2, d0), at(s1, ro2, d1), at(s1, ro2, d1 + 0.3), at(s0, ro2, d0 + 0.3), P.limeShade, out(sd));
    }
    if (post++ % 2 === 0) for (const sd of [-1, 1])
      m.box(point(s0, sd * (half - 0.32)), Math.atan2(dx, dz), 0.42, 0.42, d0, d0 + 0.95, P.bengara, null);
  }
  // stepped ashlar piers and abutments
  for (const [i, pier] of b.piers.entries()) {
    const big = i === 1 || i === 2, top = big ? 26 : 12, p = orient(pier.outer);
    const [cx, cz] = p.reduce((a, q) => [a[0] + q[0] / p.length, a[1] + q[1] / p.length], [0, 0]);
    const grow = (d: number) => p.map(([x, z]): Vec2 => {
      const l = Math.hypot(x - cx, z - cz);
      return [x + (x - cx) / l * d, z + (z - cz) / l * d];
    });
    m.prism(grow(1.6), -4, big ? 4 : 2.5, pick(BASALT, i), P.ashlarDeep);
    m.prism(grow(0.8), big ? 4 : 2.5, big ? 15 : 7, P.ashlar, P.limeShade);
    m.prism(p, big ? 15 : 7, top, i => i % 2 ? P.lime : P.limeShade, P.paving);
  }
  // hanging lanterns: cedar bracket over the rail, rod, slate cap, warm glass core
  for (const L of lanterns) {
    const s = (L[0] - b.a[0]) * dx + (L[2] - b.a[1]) * dz, off = (L[2] - b.a[1]) * dx - (L[0] - b.a[0]) * dz;
    const sd = Math.sign(off), d = deck(s), yaw = Math.atan2(dx, dz);
    m.as("arch");
    m.box(point(s, sd * (half + 0.4)), yaw, 1.9, 0.3, d + 1.3, d + 1.55, P.cedar);
    m.box(point(s, off), yaw, 0.16, 0.16, L[1] + 0.75, d + 1.3, P.cedar, null);
    m.box(point(s, off), yaw, 0.95, 0.95, L[1] + 0.45, L[1] + 0.75, P.slate);
    m.as("emissive");
    m.box(point(s, off), yaw, 0.62, 0.62, L[1] - 0.45, L[1] + 0.45, P.gold);
    m.as("arch");
    m.box(point(s, off), yaw, 0.8, 0.8, L[1] - 0.62, L[1] - 0.45, P.bengara);
  }
}

function koiBridge(m: Mesher, b: BridgeV3) {
  m.begin(0, "arch");
  const { length: len, point } = axis(b), half = b.width / 2, n = 6;
  const deck = (s: number) => 1.3 + 2.1 * Math.sin(Math.PI * s / len);
  const dx = (b.b[0] - b.a[0]) / len, dz = (b.b[1] - b.a[1]) / len, perp: Vec3 = [-dz, 0, dx];
  const at = (s: number, off: number, y: number) => v3(point(s, off), y);
  for (let i = 0; i < n; i++) {
    const s0 = len * i / n, s1 = len * (i + 1) / n, d0 = deck(s0), d1 = deck(s1);
    m.quad(at(s0, -half, d0), at(s1, -half, d1), at(s1, half, d1), at(s0, half, d0), P.cedarLit, [0, 1, 0]);
    m.quad(at(s0, -half, d0 - 0.5), at(s1, -half, d1 - 0.5), at(s1, half, d1 - 0.5), at(s0, half, d0 - 0.5), P.cedar, [0, -1, 0]);
    for (const sd of [-1, 1]) {
      const o: Vec3 = [perp[0] * sd, 0, perp[2] * sd];
      m.quad(at(s0, sd * half, d0 - 0.5), at(s1, sd * half, d1 - 0.5), at(s1, sd * half, d1), at(s0, sd * half, d0), P.cedar, o);
      m.quad(at(s0, sd * (half - 0.3), d0 + 0.9), at(s1, sd * (half - 0.3), d1 + 0.9), at(s1, sd * half, d1 + 0.9),
        at(s0, sd * half, d0 + 0.9), P.bengaraLit, [0, 1, 0]);
      m.quad(at(s0, sd * half, d0 + 0.7), at(s1, sd * half, d1 + 0.7), at(s1, sd * half, d1 + 0.9), at(s0, sd * half, d0 + 0.9), P.bengara, o);
      m.box(point(s0, sd * (half - 0.15)), Math.atan2(dx, dz), 0.25, 0.25, d0, d0 + 0.9, P.bengara, null);
    }
  }
  for (const pier of b.piers) m.prism(pier.outer, -2, 1.1, P.ashlar, P.limeShade);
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
      else m.box(c, yaw, s.width, l, 0.35, w.deckY, P.cedar, P.cedarLit);
    }
  }
}

// ------------------------------------------------------------------ outer landmarks

/** Seat an object of radius r on the ground: [min, max] ground under it, or null if any sample is off land. */
function footing(g: Ground, c: Vec2, yaw: number, w: number, d: number) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    const [x, z] = local(c, yaw, [(w + 2) * (i / 4 - 0.5), (d + 2) * (j / 4 - 0.5)]), y = g.bare(x, z);
    if (y < 0.5) return null;
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  return { lo, hi };
}

function landmark(m: Mesher, g: Ground, w: World, port: ReturnType<typeof marinas>[number], keepOut: Vec2[][]) {
  const { port: spec, shape, frame: f } = port, isle = spec.isle!, kind: Landmark = isle.landmark;
  const c = w.islands.find(i => i.chain === spec.chain)!.center, [ca, cb] = f.toLocal(c), yaw = spec.facing;
  // waterside landmarks stand on the far waterfront shoulder, well clear of the harbour office at the arm-0 end
  const tip = f.at(shape.aHi + 7, -10);
  const crown = f.at(ca + isle.headland * 0.22 * isle.ru, cb - 0.22 * isle.rn);
  const size: Record<Landmark, Vec2> = {
    towers: [6, 6], drum: [12, 12], stoa: [32, 10], belvedere: [8, 8], pavilion: [11, 11], exedra: [20, 12], obelisk: [8, 8],
  };
  const [sw, sd] = size[kind], waterside = kind === "towers" || kind === "pavilion" || kind === "belvedere";
  const along = (fr: number): Vec2 => waterside ? [lerp(c[0], tip[0], fr), lerp(c[1], tip[1], fr)] : [lerp(crown[0], c[0], 1 - fr), lerp(crown[1], c[1], 1 - fr)];
  let seat: { p: Vec2; lo: number; hi: number } | null = null;
  for (let fr = 1; fr >= 0.3 && !seat; fr -= 0.03) {
    const p = along(fr), foot = footing(g, p, yaw, sw, sd);
    if (foot && !keepOut.some(k => inside(k, p))) seat = { p, ...foot };
  }
  if (!seat) throw Error("No seat for the " + kind + " on " + spec.chain);
  const { p, lo, hi } = seat, at = (u: number, t: number) => local(p, yaw, [u, t]);
  m.begin(2, "arch");
  const y = hi + 0.4;
  if (kind !== "pavilion") {
    m.box(p, yaw, sw + 2, sd + 2, lo - 1, y - 0.5, i => i % 2 ? P.ashlar : P.ashlarDeep, P.limeShade);
    m.box(p, yaw, sw + 1, sd + 1, y - 0.5, y, P.lime, P.paving);
  }
  if (kind === "towers") towerPair(m, p, yaw, y); else if (kind === "drum") {
    const ring = (r: number) => octagon(p, r, yaw);
    m.prism(ring(5.2), y, y + 11, i => i % 2 ? P.lime : P.limeShade, null, { height: 0.6, color: P.bengara });
    m.prism(ring(5.9), y + 11, y + 11.8, P.limeShade, P.slateLit);
    const cone = ring(5.6).map(q => v3(q, y + 11.8)), apex = v3(p, y + 16.2);
    for (let i = 0; i < 8; i++) m.tri(cone[i], apex, cone[(i + 1) % 8], i % 2 ? P.slate : P.slateLit);
    m.box(p, yaw, 0.7, 0.7, y + 15.6, y + 17.4, P.gold);
  } else if (kind === "stoa") {
    m.box(at(0, -3.4), yaw, 30, 1.2, y, y + 6.8, P.plaster, null);
    for (let k = 0; k < 9; k++) m.box(at(-14 + 3.5 * k, 3), yaw, 0.85, 0.85, y, y + 6.2, P.lime, null);
    m.box(at(0, 0), yaw, 30.8, 8.6, y + 6.2, y + 7.2, P.limeShade, P.slateLit);
    m.box(at(0, 3.9), yaw, 30.8, 0.4, y + 6.4, y + 7.0, P.bengara, null);
    const r0 = [at(-15.6, 4.6), at(15.6, 4.6)].map(q => v3(q, y + 7.2)), r1 = [at(-15.6, -4.6), at(15.6, -4.6)].map(q => v3(q, y + 9.6));
    m.quad(r0[0], r0[1], r1[1], r1[0], P.slate, [0, 1, 0]);
    const dir = (u: number): Vec3 => { const q = at(u, 0); return [q[0] - p[0], 0, q[1] - p[1]]; };
    m.triH(r0[0], r1[0], v3(at(-15.6, -4.6), y + 7.2), P.limeShade, dir(-1));
    m.triH(r0[1], v3(at(15.6, -4.6), y + 7.2), r1[1], P.limeShade, dir(1));
  } else if (kind === "pavilion") {
    // waterside piling pavilion: cedar piles to the rock, deck, four posts, hipped slate roof, four warm lanterns
    const deckY = Math.max(lo + 2.2, 2.6);
    for (const u of [-4.4, 0, 4.4]) for (const t of [-4.4, 0, 4.4]) m.box(at(u, t), yaw, 0.55, 0.55, lo - 1.5, deckY - 0.4, P.cedar, null);
    m.box(p, yaw, 10.4, 10.4, deckY - 0.4, deckY, P.cedar, P.cedarLit);
    for (const [u, t] of [[-4.6, -4.6], [4.6, -4.6], [4.6, 4.6], [-4.6, 4.6]]) m.box(at(u, t), yaw, 0.5, 0.5, deckY, deckY + 3.6, P.cedar, null);
    m.box(p, yaw, 10.6, 10.6, deckY + 3.6, deckY + 4.0, P.bengara, null);
    m.pyramid(p, yaw, 12.4, 12.4, deckY + 4.0, deckY + 7.2, i => i % 2 ? P.slate : P.slateLit);
    m.box(p, yaw, 0.5, 0.5, deckY + 7.0, deckY + 7.8, P.gold);
    for (const [u, t] of [[-4.6, -4.6], [4.6, -4.6], [4.6, 4.6], [-4.6, 4.6]]) {
      m.as("arch").box(at(u * 1.08, t * 1.08), yaw, 0.12, 0.12, deckY + 2.9, deckY + 3.6, P.cedar, null);
      m.as("emissive").box(at(u * 1.08, t * 1.08), yaw, 0.5, 0.5, deckY + 2.3, deckY + 2.9, P.gold);
    }
    m.as("arch");
  } else if (kind === "exedra") {
    // semicircular colonnaded exedra opening to the sea
    const arc = (r: number) => Array.from({ length: 9 }, (_, i) => local(p, yaw, [r * Math.cos(Math.PI * i / 8), -r * Math.sin(Math.PI * i / 8) + 4]));
    const outer = arc(9.6), innerA = arc(8.6), o = local(p, yaw, [0, 4]);
    const away = (q: Vec2, k = 1): Vec3 => [(q[0] - o[0]) * k, 0, (q[1] - o[1]) * k];
    for (let i = 0; i < 8; i++) {
      m.quad(v3(outer[i], y), v3(outer[i + 1], y), v3(outer[i + 1], y + 5.6), v3(outer[i], y + 5.6), i % 2 ? P.plaster : P.lime, away(outer[i]));
      m.quad(v3(innerA[i + 1], y), v3(innerA[i], y), v3(innerA[i], y + 5.6), v3(innerA[i + 1], y + 5.6), P.limeShade, away(innerA[i], -1));
      m.quad(v3(outer[i], y + 5.6), v3(outer[i + 1], y + 5.6), v3(innerA[i + 1], y + 5.6), v3(innerA[i], y + 5.6), P.limeShade, [0, 1, 0]);
    }
    const cols = arc(6.6);
    for (const q of cols) m.box(q, yaw, 0.8, 0.8, y, y + 5.2, P.lime, null);
    const ent = arc(7.4), entIn = arc(5.8);
    for (let i = 0; i < 8; i++) {
      m.quad(v3(ent[i], y + 6.2), v3(ent[i + 1], y + 6.2), v3(entIn[i + 1], y + 6.2), v3(entIn[i], y + 6.2), P.slateLit, [0, 1, 0]);
      m.quad(v3(ent[i], y + 5.2), v3(ent[i + 1], y + 5.2), v3(ent[i + 1], y + 6.2), v3(ent[i], y + 6.2), i % 2 ? P.bengara : P.limeShade, away(ent[i]));
      m.quad(v3(entIn[i], y + 5.2), v3(entIn[i + 1], y + 5.2), v3(ent[i + 1], y + 5.2), v3(ent[i], y + 5.2), P.cedar, [0, -1, 0]);
    }
  } else if (kind === "belvedere") {
    // cedar signal belvedere and mast with a Bengara pennant
    m.box(p, yaw, 6, 6, y, y + 3, P.ashlar, P.limeShade);
    for (const [u, t] of [[-2.6, -2.6], [2.6, -2.6], [2.6, 2.6], [-2.6, 2.6]]) m.box(at(u, t), yaw, 0.45, 0.45, y + 3, y + 8.6, P.cedar, null);
    m.box(p, yaw, 6.6, 6.6, y + 6, y + 6.4, P.cedarLit);
    m.pyramid(p, yaw, 7.4, 7.4, y + 8.6, y + 10.6, i => i % 2 ? P.slate : P.slateLit);
    m.box(p, yaw, 0.5, 0.5, y + 10.4, y + 22, P.cedar);
    m.box(p, yaw + Math.PI / 2, 0.3, 7.2, y + 19, y + 19.3, P.cedarLit);
    const q0 = v3(p, y + 21.6), q1 = v3(p, y + 20.2), q2 = v3(at(3.2, 0), y + 20.9);
    m.tri(q0, q1, q2, P.bengaraLit);
    m.tri(q0, q2, q1, P.bengara);
  } else {
    // a granite obelisk with an electrum pyramidion
    m.box(p, yaw, 6.2, 6.2, y, y + 0.8, P.ashlar, P.limeShade);
    m.box(p, yaw, 4.6, 4.6, y + 0.8, y + 1.6, P.lime, P.limeShade);
    const b0 = orient(box(p, yaw, 2.4, 2.4)).map(q => v3(q, y + 1.6)), b1 = orient(box(p, yaw, 1.5, 1.5)).map(q => v3(q, y + 17));
    m.band(b0, b1, i => i % 2 ? "#8a7a68" : "#a08f7b");
    const apex = v3(p, y + 19);
    for (let i = 0; i < 4; i++) m.tri(b1[i], apex, b1[(i + 1) % 4], P.gold);
  }
  return { p, r: Math.hypot(sw, sd) / 2 + 2 };
}

/** Twin breakwater towers on a shared plinth, flanking the headland neck. */
function towerPair(m: Mesher, p: Vec2, yaw: number, y: number) {
  for (const u of [-1.9, 1.9]) {
    const q = local(p, yaw, [u, 0]);
    const s = 2.4;
    m.box(q, yaw, s, s, y, y + 9.5, P.ashlar, null);
    m.box(q, yaw, s, s, y + 9.5, y + 15.2, P.lime, null);
    m.box(q, yaw, s + 0.5, s + 0.5, y + 15.2, y + 15.9, P.bengara, P.slateLit);
    m.pyramid(q, yaw, s + 0.6, s + 0.6, y + 15.9, y + 18.6, i => i % 2 ? P.slate : P.slateLit);
  }
}

// ------------------------------------------------------------------ foliage

interface Tree { kind: "pine" | "almond" | "cypress"; x: number; y: number; z: number; h: number; seed: number }

/** Organic niwaki umbrella pine: a curving cedar trunk and 3-5 asymmetric cloud pads with dome-projected normals. */
function niwaki(m: Mesher, t: Tree) {
  const { x, y, z, h, seed } = t, lean = noise(seed, 1) * Math.PI, bend = 0.6 + 0.5 * noise(seed, 2);
  const spine: Vec3[] = [0, 0.35, 0.7, 1].map((k, i) => [
    x + Math.cos(lean) * bend * (k * 2.4 - 1.6 * k * k) + (i === 3 ? 0.3 * noise(seed, 9) : 0),
    y - 0.4 + k * h,
    z + Math.sin(lean) * bend * (k * 2.4 - 1.6 * k * k),
  ]);
  trunk(m, spine, [0.42, 0.3, 0.22, 0.15], seed);
  const pads = 3 + Math.floor((noise(seed, 3) + 1) * 1.01);
  for (let k = 0; k < pads; k++) {
    const level = k === pads - 1 ? 1 : 0.5 + 0.45 * k / (pads - 1), a = lean + 2.2 * k + 0.7 * noise(seed, 10 + k);
    const reach = k === pads - 1 ? 0.4 : 1.6 + 1.1 * (1 - level) + 0.5 * noise(seed, 20 + k);
    const sp = spine[Math.min(3, Math.round(level * 3))];
    const center: Vec3 = [sp[0] + Math.cos(a) * reach, y + h * level + 0.35, sp[2] + Math.sin(a) * reach];
    if (k < pads - 1) trunk(m, [[sp[0], center[1] - 0.6, sp[2]], [center[0], center[1] - 0.2, center[2]]], [0.13, 0.08], seed + k);
    const r = (k === pads - 1 ? 1.9 : 1.5 + 0.5 * (1 - level)) * (1 + 0.15 * noise(seed, 30 + k));
    cloud(m, center, r, r * 0.78, 0.55 + 0.25 * (1 - level), a, [ink.pineDark, ink.pineMid, ink.pineLit], seed + k);
  }
}

function trunk(m: Mesher, spine: Vec3[], radii: number[], seed: number) {
  m.as("foliage");
  const rings = spine.map((p, i) => Array.from({ length: 4 }, (_, k): Vec3 => {
    const a = (k + 0.5) * Math.PI / 2 + 0.4 * i + seed;
    return [p[0] + radii[i] * Math.cos(a), p[1], p[2] + radii[i] * Math.sin(a)];
  }));
  for (let i = 1; i < rings.length; i++) m.band(rings[i - 1], rings[i], i % 2 ? P.cedar : P.cedarLit);
}

/** A flattened cloud pad (7-gon dome): underside, waist and crown with outward dome-projected normals. */
function cloud(m: Mesher, c: Vec3, rx: number, rz: number, thick: number, phase: number, colors: string[], seed: number) {
  const n = 7, o: Vec3 = [c[0], c[1] - Math.max(rx, rz) * 0.9, c[2]];
  const norm = (p: Vec3): Vec3 => {
    const d: Vec3 = [p[0] - o[0], p[1] - o[1], p[2] - o[2]], l = Math.hypot(...d);
    return [d[0] / l, d[1] / l, d[2] / l];
  };
  const ring = (s: number, dy: number) => Array.from({ length: n }, (_, i): Vec3 => {
    const a = phase + i * 2 * Math.PI / n, k = 1 + 0.14 * noise(seed, i);
    return [c[0] + rx * s * k * Math.cos(a), c[1] + dy, c[2] + rz * s * k * Math.sin(a)];
  });
  const under = ring(0.72, -thick * 0.45), waist = ring(1, 0), top: Vec3 = [c[0], c[1] + thick, c[2]], bottom: Vec3 = [c[0], c[1] - thick * 0.5, c[2]];
  m.as("foliage");
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    m.tri(top, waist[j], waist[i], colors[2], [norm(top), norm(waist[j]), norm(waist[i])]);
    m.tri(waist[i], waist[j], under[j], colors[1], [norm(waist[i]), norm(waist[j]), norm(under[j])]);
    m.tri(waist[i], under[j], under[i], colors[1], [norm(waist[i]), norm(under[j]), norm(under[i])]);
    m.tri(under[i], under[j], bottom, colors[0], [norm(under[i]), norm(under[j]), norm(bottom)], [0.82, 0.82, 0.7]);
  }
}

function almond(m: Mesher, t: Tree) {
  const { x, y, z, h, seed } = t, lean = noise(seed, 4) * Math.PI;
  const spine: Vec3[] = [[x, y - 0.3, z], [x + 0.5 * Math.cos(lean), y + h * 0.45, z + 0.5 * Math.sin(lean)],
    [x + 0.3 * Math.cos(lean + 1), y + h * 0.75, z + 0.3 * Math.sin(lean + 1)]];
  trunk(m, spine, [0.3, 0.2, 0.12], seed);
  for (let k = 0; k < 3; k++) {
    const a = lean + k * 2.1, r = 1.4 + 0.4 * noise(seed, 40 + k);
    const center: Vec3 = [x + Math.cos(a) * 1.1, y + h * (0.72 + 0.12 * k), z + Math.sin(a) * 1.1];
    cloud(m, center, r, r * 0.9, 1.0, a, k === 1 ? ["#c49488", P.almond[1], P.almond[0]] : ["#c49488", P.almond[0], P.almond[0]], seed + k);
  }
}

function cypress(m: Mesher, t: Tree) {
  const { x, y, z, h, seed } = t, n = 6;
  const ring = (r: number, dy: number) => Array.from({ length: n }, (_, i): Vec3 => {
    const a = i * Math.PI * 2 / n + seed;
    return [x + r * Math.cos(a), y + dy, z + r * Math.sin(a)];
  });
  const base = ring(0.6, 0.6), waist = ring(1.15 + 0.15 * noise(seed, 1), h * 0.32), apex: Vec3 = [x + 0.15 * noise(seed, 2), y + h, z];
  const norm = (p: Vec3): Vec3 => {
    const d: Vec3 = [p[0] - x, 0.55 * (p[1] - y - h * 0.3), p[2] - z], l = Math.hypot(...d) || 1;
    return [d[0] / l, d[1] / l, d[2] / l];
  };
  m.as("foliage");
  trunk(m, [[x, y - 0.3, z], [x, y + 0.8, z]], [0.2, 0.16], seed);
  m.as("foliage");
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    m.tri(base[i], waist[i], waist[j], P.cypress[0], [norm(base[i]), norm(waist[i]), norm(waist[j])], [0.75, 0.9, 0.9]);
    m.tri(base[i], waist[j], base[j], P.cypress[0], [norm(base[i]), norm(waist[j]), norm(base[j])], [0.75, 0.9, 0.75]);
    m.tri(waist[i], apex, waist[j], i % 2 ? P.cypress[1] : P.cypress[2], [norm(waist[i]), [0, 1, 0], norm(waist[j])]);
  }
}

function papyrus(m: Mesher, c: Vec3, seed: number) {
  m.as("foliage");
  for (let k = 0; k < 6; k++) {
    const a = seed + k * 1.05, r = 0.5 + 0.4 * noise(seed, k), h = 2.2 + 0.9 * noise(seed, 10 + k);
    const base: Vec3 = [c[0] + r * Math.cos(a), c[1], c[2] + r * Math.sin(a)];
    const tip: Vec3 = [base[0] + 0.5 * Math.cos(a), c[1] + h, base[2] + 0.5 * Math.sin(a)];
    const side: Vec3 = [base[0] + 0.12 * Math.sin(a), c[1], base[2] - 0.12 * Math.cos(a)];
    m.tri(base, side, tip, P.papyrus);
    for (let i = 0; i < 5; i++) {
      const b = a + i * 1.256;
      m.tri(tip, [tip[0] + 0.8 * Math.cos(b), tip[1] + 0.25, tip[2] + 0.8 * Math.sin(b)],
        [tip[0] + 0.8 * Math.cos(b + 0.5), tip[1] + 0.1, tip[2] + 0.8 * Math.sin(b + 0.5)], P.papyrusTuft);
    }
  }
}

function lotus(m: Mesher, c: Vec2, seed: number) {
  m.as("foliage");
  const r = 0.9 + 0.35 * noise(seed, 1), y = 0.07, hex = Array.from({ length: 6 }, (_, i): Vec3 =>
    [c[0] + r * Math.cos(seed + i * Math.PI / 3), y, c[1] + r * Math.sin(seed + i * Math.PI / 3)]);
  const mid = v3(c, y + 0.02);
  for (let i = 1; i < 6; i++) m.tri(mid, hex[(i + 1) % 6], hex[i], P.lotusPad, undefined, [0.85, 0.85, 0.85]);
  if (noise(seed, 2) > 0.1) {
    const top = v3(c, 0.75);
    for (let i = 0; i < 5; i++) {
      const a = seed + i * 1.2566;
      m.tri([c[0] + 0.32 * Math.cos(a), 0.12, c[1] + 0.32 * Math.sin(a)], top,
        [c[0] + 0.32 * Math.cos(a + 1.2566), 0.12, c[1] + 0.32 * Math.sin(a + 1.2566)], pick(P.lotus, Math.round(seed)));
    }
  }
}

interface Grove { cell: number; c: Vec2; r: number; n: number; kinds: Tree["kind"][]; h: [number, number] }

function plantGroves(m: Mesher, g: Ground, groves: Grove[], keepOut: Array<(p: Vec2) => boolean>) {
  const planted: Vec2[] = [];
  let seed = 1;
  for (const grove of groves) {
    let placed = 0;
    for (let k = 0; k < grove.n * 6 && placed < grove.n; k++) {
      seed++;
      const a = k * 2.39996 + grove.c[0] * 0.01, rr = grove.r * Math.sqrt((k % grove.n + 0.5) / grove.n) * (0.8 + 0.2 * noise(seed, 1));
      const p: Vec2 = [grove.c[0] + rr * Math.cos(a), grove.c[1] + rr * Math.sin(a)];
      if (keepOut.some(f => f(p)) || planted.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < 3.6)) continue;
      const y = g.bare(p[0], p[1]);
      if (!(y > 1.2)) continue;
      const slope = Math.max(...[[1.6, 0], [-1.6, 0], [0, 1.6], [0, -1.6]].map(([u, t]) => Math.abs(g.bare(p[0] + u, p[1] + t) - y)));
      if (!(slope < 2.2)) continue;
      const kind = grove.kinds[placed % grove.kinds.length];
      const tree: Tree = { kind, x: p[0], y, z: p[1], h: lerp(grove.h[0], grove.h[1], (noise(seed, 5) + 1) / 2), seed };
      m.begin(grove.cell, "foliage");
      if (kind === "pine") niwaki(m, tree);
      else if (kind === "almond") almond(m, tree);
      else cypress(m, { ...tree, h: tree.h * 1.45 });
      planted.push(p);
      placed++;
    }
  }
  return planted.length;
}

// ------------------------------------------------------------------ AO: one shared global height grid

const GRID = 1536, ORIGIN = 768;

/**
 * Horizon AO from ONE global max-height grid of every cell's solid triangles (strictly clamped to [0, n - 1]):
 * the Heptastadion (west cell) shades the Acropolis (east cell) and the Garden alike.
 */
export type AOBucket = Pick<Bucket, "p" | "c" | "o" | "s">;
export function bakeAO(solid: Float32Array, buckets: Array<{ bucket: AOBucket; kind: WoodblockKind }>) {
  const n = GRID, heights = new Float32Array(n * n).fill(-8);
  const cellOf = (v: number) => Math.min(n - 1, Math.max(0, Math.floor(v + ORIGIN)));
  for (let i = 0; i < solid.length; i += 9) {
    const x = solid[i], z = solid[i + 2], ax = solid[i + 3] - x, az = solid[i + 5] - z, bx = solid[i + 6] - x, bz = solid[i + 8] - z;
    const det = ax * bz - az * bx;
    if (Math.abs(det) < 1e-6) {
      // vertical facet: stamp its top along the footprint segment it stands on
      const top = Math.max(solid[i + 1], solid[i + 4], solid[i + 7]);
      const ex = Math.abs(ax) > Math.abs(bx) ? ax : bx, ez = Math.abs(ax) > Math.abs(bx) ? az : bz;
      const steps = Math.ceil(2 * Math.hypot(ex, ez)) + 1;
      for (let k = 0; k <= steps; k++) {
        const c = cellOf(z + ez * k / steps) * n + cellOf(x + ex * k / steps);
        heights[c] = Math.max(heights[c], top);
      }
      continue;
    }
    const u0 = cellOf(x + Math.min(0, ax, bx)), u1 = cellOf(x + Math.max(0, ax, bx));
    const t0 = cellOf(z + Math.min(0, az, bz)), t1 = cellOf(z + Math.max(0, az, bz));
    for (let u = u0; u <= u1; u++) for (let t = t0; t <= t1; t++) {
      const px = u + 0.5 - ORIGIN - x, pz = t + 0.5 - ORIGIN - z;
      const s = (px * bz - pz * bx) / det, f = (pz * ax - px * az) / det;
      if (s < -1e-6 || f < -1e-6 || s + f > 1 + 1e-6) continue;
      const k = t * n + u, y = (1 - s - f) * solid[i + 1] + s * solid[i + 4] + f * solid[i + 7];
      if (y > heights[k]) heights[k] = y;
    }
  }
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const radii = [1, 3, 7, 15];
  const h = (u: number, t: number) => heights[Math.min(n - 1, Math.max(0, t)) * n + Math.min(n - 1, Math.max(0, u))];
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
    b.c[4 * v + 3] = Math.max(0.3, Math.min(1, (1 - occluded * 0.085) * over * b.s[v]));
  }
}

// ------------------------------------------------------------------ GLB output

async function writeCell(name: string, buckets: Record<WoodblockKind, Bucket>, dir: string) {
  const doc = new Document().setLogger(new Logger(Logger.Verbosity.WARN)), buffer = doc.createBuffer(), scene = doc.createScene(name);
  const gold = rgb(LANTERN_GOLD);
  for (const { kind, suffix } of KINDS) {
    const b = buckets[kind];
    if (!b.o.length) continue;
    const accessor = (type: "VEC3" | "VEC4", array: Float32Array<ArrayBuffer>) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
    const material = doc.createMaterial(name + suffix).setBaseColorFactor([1, 1, 1, 1]).setMetallicFactor(0).setRoughnessFactor(1)
      .setDoubleSided(kind === "foliage");
    if (kind === "emissive") material.setEmissiveFactor([gold.r, gold.g, gold.b]);
    const prim = doc.createPrimitive().setMaterial(material)
      .setAttribute("POSITION", accessor("VEC3", Float32Array.from(b.p)))
      .setAttribute("NORMAL", accessor("VEC3", Float32Array.from(b.n)))
      .setAttribute("COLOR_0", accessor("VEC4", Float32Array.from(b.c)))
      // unnormalized object ids in [8, 250]; the woodblock shader divides by 255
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

export async function generateMeshes(w: World, dir: string) {
  const m = new Mesher(), harbours = marinas();
  // 1. ground, terraces, plinths, bridges, piers
  pharosCrag(m, w);
  strollGarden(m, w);
  acropolis(m, w);
  for (const h of harbours.slice(1)) outerIsland(m, w, h);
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
  const hanging = w.lights.filter(l => l.kind === "lamp" && l.position[1] > 20).map(l => l.position);
  heptastadion(m, grand, hanging);
  koiBridge(m, koi);
  piers(m, w);

  // 2. seat the garden lamps and outer landmarks on the built ground
  let g = Ground.from(m);
  for (const l of w.lights.filter(l => l.kind === "lamp" && l.position[1] < 20)) {
    const [x, y, z] = l.position, c: Vec2 = [x, z], ground = g.bare(x, z);
    m.begin(0, "arch");
    m.box(c, 0.3, 1.3, 1.3, ground - 0.6, ground + 0.35, P.ashlar, P.limeShade);
    m.box(c, 0.3, 0.5, 0.5, ground + 0.35, y - 0.5, P.lime, null);
    m.box(c, 0.3, 1.25, 1.25, y + 0.5, y + 0.7, P.slate);
    m.pyramid(c, 0.3, 1.25, 1.25, y + 0.7, y + 1.3, P.slateLit);
    m.as("emissive").box(c, 0.3, 0.7, 0.7, y - 0.5, y + 0.5, P.gold);
  }
  const officeBoxes = w.civic.map(p => box([p.position[0], p.position[2]], p.rotationY, p.footprint[0] + 8, p.footprint[1] + 8));
  const seats = harbours.slice(1).map(h => landmark(m, g, w, h, officeBoxes));

  // 3. the groves, on bare ground only
  g = Ground.from(m);
  const keep: Array<(p: Vec2) => boolean> = [
    ...w.civic.map(p => {
      const poly = box([p.position[0], p.position[2]], p.rotationY, p.footprint[0] + 6, p.footprint[1] + 6);
      return (q: Vec2) => inside(poly, q);
    }),
    (q: Vec2) => Math.abs(q[0] - PHAROS[0]) < 41 && Math.abs(q[1] - PHAROS[2]) < 41,
    ...seats.map(s => (q: Vec2) => Math.hypot(q[0] - s.p[0], q[1] - s.p[1]) < s.r + 1.5),
    ...w.piers.flatMap(p => p.segments).map(s => {
      const poly = box([(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2], Math.atan2(s.b[0] - s.a[0], s.b[1] - s.a[1]),
        s.width + 6, Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) + 6);
      return (q: Vec2) => inside(poly, q);
    }),
    (q: Vec2) => Math.hypot(q[0] - KOI_C[0], (q[1] - KOI_C[1]) * 1.5) < 25,
  ];
  const groves: Grove[] = [
    // Stroll Garden: niwaki pines about the lagoon, almond blossom by the lamps, cypress on the coves
    { cell: 0, c: [-196, 78], r: 14, n: 5, kinds: ["pine", "almond"], h: [5, 7] },
    { cell: 0, c: [-124, 82], r: 13, n: 5, kinds: ["pine", "almond", "pine"], h: [5, 7.5] },
    { cell: 0, c: [-160, 112], r: 16, n: 6, kinds: ["almond", "pine", "cypress"], h: [4.5, 6.5] },
    { cell: 0, c: [-206, 104], r: 12, n: 4, kinds: ["cypress", "pine"], h: [6, 8] },
    { cell: 0, c: [-110, 112], r: 10, n: 3, kinds: ["cypress"], h: [6, 8] },
    { cell: 0, c: [-188, 40], r: 9, n: 3, kinds: ["pine", "cypress"], h: [5, 7] },
    { cell: 0, c: [-130, 40], r: 9, n: 3, kinds: ["almond", "pine"], h: [5, 7] },
    // Pharos crag: wind-sculpted pines on the west bench, cypress by the Keeper's Log
    { cell: 0, c: [-156, -104], r: 9, n: 3, kinds: ["pine"], h: [4.5, 6] },
    { cell: 0, c: [-152, -70], r: 7, n: 2, kinds: ["pine"], h: [4.5, 6] },
    { cell: 0, c: [-124, -34], r: 8, n: 3, kinds: ["cypress", "pine"], h: [5, 6.5] },
    // Civic Acropolis: cypress avenues on the terraces, pines on the north rim, almonds by the Mint
    { cell: 1, c: [82, -72], r: 10, n: 4, kinds: ["cypress"], h: [6, 7.5] },
    { cell: 1, c: [80, 30], r: 9, n: 4, kinds: ["cypress", "pine"], h: [5.5, 7] },
    { cell: 1, c: [140, -168], r: 18, n: 6, kinds: ["pine", "cypress"], h: [5.5, 7.5] },
    { cell: 1, c: [200, -152], r: 10, n: 3, kinds: ["pine", "almond"], h: [5, 7] },
    { cell: 1, c: [196, -40], r: 12, n: 5, kinds: ["almond", "cypress"], h: [5, 7] },
    { cell: 1, c: [116, -48], r: 9, n: 3, kinds: ["cypress", "almond"], h: [6, 7.5] },
    { cell: 1, c: [192, -100], r: 12, n: 4, kinds: ["cypress", "pine"], h: [6, 7.5] },
    // outer islands: a niwaki grove on each crown, cypress on the shoulders
    ...harbours.slice(1).flatMap(({ port: p, frame: f }): Grove[] => {
      const c = w.islands.find(i => i.chain === p.chain)!.center, [ca, cb] = f.toLocal(c), isle = p.isle!;
      return [
        { cell: 2, c: f.at(ca - isle.headland * 0.28 * isle.ru, cb - 0.12 * isle.rn), r: 13, n: 5, kinds: ["pine", "pine", "almond"], h: [5, 7.5] },
        { cell: 2, c: f.at(ca + isle.headland * 0.1 * isle.ru, cb - 0.5 * isle.rn), r: 12, n: 4, kinds: ["cypress", "pine"], h: [5.5, 7.5] },
      ];
    }),
  ];
  const trees = plantGroves(m, g, groves, keep);
  // the Koi Lagoon: blue Nile lotus on the water, papyrus on the banks
  m.begin(0, "foliage");
  for (let i = 0; i < 26; i++) {
    const a = i * 2.39996, r = Math.sqrt((i + 0.5) / 26) * 0.86, p: Vec2 = [KOI_C[0] + 18 * r * Math.cos(a), KOI_C[1] + 12 * r * Math.sin(a)];
    if (Math.abs(p[1] - 80) < 3.4) continue;
    lotus(m, p, 3 + i * 0.77);
  }
  for (let i = 0; i < 12; i++) {
    const t = i * Math.PI / 6 + 0.25;
    if (Math.abs(Math.cos(t)) > 0.93) continue;
    const r = koiR(t) * 1.08, x = KOI_C[0] + r * Math.cos(t), z = KOI_C[1] + r * Math.sin(t);
    m.begin(0, "foliage");
    papyrus(m, [x, Math.max(0.3, g.bare(x, z)), z], 7 + i);
  }

  // 4. occlusion BVH from solid triangles only, then the shared AO bake, then the cells
  const solid = m.solids();
  const bvh = buildOcclusionBVH(solid);
  await writeFile(join(dir, "occlusion.bvh"), serializeOcclusionBVH(bvh));
  bakeAO(solid, m.cells.flatMap(c => KINDS.map(({ kind }) => ({ bucket: c[kind], kind }))));
  const bytes: Record<string, number> = {};
  for (const [i, name] of cells.entries()) bytes[name] = await writeCell(name, m.cells[i], dir);
  return { triangles: bvh.triangleCount, trees, bytes };
}
