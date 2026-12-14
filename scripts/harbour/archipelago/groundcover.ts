import type { Vec2, Vec3 } from "../../../src/harbour/layout/types";

/**
 * The archipelago's ground cover (HBGC v1, `archipelago-groundcover.bin`): the offline scatter of the runtime's
 * instanced grass tufts, understory ferns, karikomi / maquis mounds, pastel wildflowers, scree, coastal reeds and urban
 * planters over the v3 islands. Byte-compatible with `decodeGroundCover` (src/harbour/world/groundcover-system.ts) and
 * with the reference encoder `encode_hbgc_v1` (scripts/harbour/blender/island/hb_groundcover.py).
 *
 * The scatter reads the compiled ground itself: a 0.5 m top-surface grid stamped from every cell's terrain and relief
 * triangles (height, smooth normal, the vertex COLOR_0 and its baked AO), with the carved and built buckets stamped
 * as blockers. Feature anchors come first (maquis hugging the Stroll Garden's battered wall feet and the boulders'
 * bases, ferns round trunks and stair cheeks, scree at wall corners and path edges, iris and reeds round the Koi
 * Lagoon), then a jittered fill keyed by the ground's own colour (sward: grass and sparse flowers; earth: maquis,
 * scree and grass; sand: coastal tufts; basalt: scree), each archetype capped and thinned by score.
 */

export const GROUNDCOVER_FILE = "archipelago-groundcover.bin";
export const GC_ARCHETYPES = ["grass", "understory", "maquis", "flowers", "rocks", "coastal", "urban"] as const;
export type GcArchetype = typeof GC_ARCHETYPES[number];
export const HBGC_MIN_SCALE = 0.65, HBGC_MAX_SCALE = 1.45;
/** Stratum fractions [rescue, low, medium, high] per archetype (the reference encoder's). */
export const GC_STRATA: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0.30, 0.62, 1], [0, 0.35, 0.66, 1], [0.22, 0.45, 0.72, 1], [0, 0.25, 0.60, 1], [0.45, 0.65, 0.82, 1], [0, 0.35, 0.68, 1], [0.38, 0.58, 0.78, 1],
];
/** Anchor caps per archetype (≈ 6,000 anchors, ≈ 10,000 instances once the clusters expand). */
export const GC_CAPS: Record<GcArchetype, number> = { grass: 2560, understory: 820, maquis: 1050, flowers: 520, rocks: 640, coastal: 620, urban: 0 };
/**
 * Flower variants that never draw the runtime's poppy cup (`instVar < 0.28`, variant ≤ 4): broom, rockrose and thyme
 * only — the Rule of One Scarlet. Each entry is [variant, clusterCount]; cluster sub-instances step variant by +5 mod 16.
 */
export const FLOWER_VARIANTS: ReadonlyArray<readonly [number, 1 | 2 | 3]> = [[9, 1], [10, 1], [11, 1], [12, 1], [13, 1], [6, 1], [9, 2], [10, 2], [7, 2], [5, 3]];
export const flowerVariantsOf = (v: number, cl: number) => Array.from({ length: cl }, (_, k) => (v + 5 * k) & 15);

export interface GcAnchor {
  x: number; y: number; z: number;
  /** linear ground RGB under the anchor (AO folded in) */
  r: number; g: number; b: number;
  nx: number; nz: number;
  yaw: number; scale: number; variant: number; cluster: 1 | 2 | 3;
  score: number;
}

// ------------------------------------------------------------------ the encoder

const zz16 = (d: number) => { const s = ((d + 32768) & 0xffff) - 32768; return ((s << 1) ^ (s >> 15)) & 0xffff; };
const zz8 = (d: number) => { const s = ((d + 128) & 0xff) - 128; return ((s << 1) ^ (s >> 7)) & 0xff; };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
function spread16(v: number) {
  v &= 0xffff;
  v = (v | (v << 8)) & 0x00ff00ff;
  v = (v | (v << 4)) & 0x0f0f0f0f;
  v = (v | (v << 2)) & 0x33333333;
  v = (v | (v << 1)) & 0x55555555;
  return v >>> 0;
}
const morton = (x: number, z: number) => (spread16(x) | (spread16(z) << 1)) >>> 0;
const rgb565 = (r: number, g: number, b: number) =>
  (Math.round(clamp(r, 0, 1) * 31) << 11) | (Math.round(clamp(g, 0, 1) * 63) << 5) | Math.round(clamp(b, 0, 1) * 31);
function props(a: GcAnchor) {
  const tau = 2 * Math.PI, yaw = ((a.yaw % tau) + tau) % tau;
  const yq = Math.round(yaw / tau * 64) & 0x3f, sq = clamp(Math.round((a.scale - HBGC_MIN_SCALE) / (HBGC_MAX_SCALE - HBGC_MIN_SCALE) * 15), 0, 15);
  return yq | (sq << 6) | ((clamp(a.variant, 0, 15) & 15) << 10) | ((clamp(a.cluster, 1, 3) & 3) << 14);
}

/** Encode HBGC v1: per archetype sorted by score into the [rescue, low, medium, high] strata, Morton order within each. */
export function encodeHBGC(byArch: GcAnchor[][]): Uint8Array {
  if (byArch.length !== GC_ARCHETYPES.length) throw new Error(`HBGC wants ${GC_ARCHETYPES.length} archetype lists`);
  const all = byArch.flat();
  const lo = all.length ? [Math.min(...all.map(a => a.x)), Math.min(...all.map(a => a.y)), Math.min(...all.map(a => a.z))] : [0, 0, 0];
  const hi = all.length ? [Math.max(...all.map(a => a.x)), Math.max(...all.map(a => a.y)), Math.max(...all.map(a => a.z))] : [1, 1, 1];
  // the f32 header round-trips the bounds the decoder will use
  const f32 = (v: number) => Math.fround(v), min = lo.map(f32), scale = hi.map((h, i) => f32(Math.max(h - min[i], 1e-3)));
  const q16 = (v: number, i: number) => clamp(Math.round((v - min[i]) / scale[i] * 65535), 0, 65535);
  const total = all.length, out = new Uint8Array(32 + byArch.length * 8 + total * 12), view = new DataView(out.buffer);
  out.set([0x48, 0x42, 0x47, 0x43]); // "HBGC"
  view.setUint16(4, 1, true);
  view.setUint16(6, byArch.length, true);
  for (let i = 0; i < 3; i++) { view.setFloat32(8 + 4 * i, min[i], true); view.setFloat32(20 + 4 * i, scale[i], true); }
  let off = 32 + byArch.length * 8;
  for (const [ai, list] of byArch.entries()) {
    const sorted = [...list].sort((a, b) => b.score - a.score), n = sorted.length, [f0, f1, f2] = GC_STRATA[ai];
    const c0 = Math.round(n * f0), c1 = Math.max(c0, Math.round(n * f1)), c2 = Math.max(c1, Math.round(n * f2));
    [c0, c1, c2, n].forEach((c, k) => view.setUint16(32 + ai * 8 + k * 2, c, true));
    const rows = [sorted.slice(0, c0), sorted.slice(c0, c1), sorted.slice(c1, c2), sorted.slice(c2)].flatMap(sl => sl.map(a => {
      const qx = q16(a.x, 0), qy = q16(a.y, 1), qz = q16(a.z, 2);
      return { m: morton(qx, qz), qx, qy, qz, c: rgb565(a.r, a.g, a.b), nx: clamp(Math.round(a.nx * 127), -127, 127) & 0xff,
        nz: clamp(Math.round(a.nz * 127), -127, 127) & 0xff, p: props(a) };
    }).sort((a, b) => a.m - b.m));
    if (!n) continue;
    const s = Array.from({ length: 12 }, (_, k) => off + k * n);
    let px = 0, py = 0, pz = 0, pc = 0, pnx = 0, pnz = 0;
    for (const [i, r] of rows.entries()) {
      const dx = zz16(r.qx - px), dz = zz16(r.qz - pz), dy = zz16(r.qy - py), dc = zz16(r.c - pc);
      out[s[0] + i] = dx & 0xff; out[s[1] + i] = dx >> 8;
      out[s[2] + i] = dz & 0xff; out[s[3] + i] = dz >> 8;
      out[s[4] + i] = dy & 0xff; out[s[5] + i] = dy >> 8;
      out[s[6] + i] = dc & 0xff; out[s[7] + i] = dc >> 8;
      out[s[8] + i] = zz8(r.nx - pnx); out[s[9] + i] = zz8(r.nz - pnz);
      out[s[10] + i] = r.p & 0xff; out[s[11] + i] = r.p >> 8;
      px = r.qx; py = r.qy; pz = r.qz; pc = r.c; pnx = r.nx; pnz = r.nz;
    }
    off += 12 * n;
  }
  return out;
}

// ------------------------------------------------------------------ the sampled ground

const ORIGIN = 768, RES = 2, N = 2 * ORIGIN * RES;
export interface SurfaceBucket { p: number[]; n: number[]; c: number[] }
export interface SurfaceSample { y: number; r: number; g: number; b: number; ao: number; nx: number; ny: number; nz: number; blocked: number }

/**
 * The top surface of the visible ground at 0.5 m: height, smooth normal, COLOR_0 and baked AO interpolated from the
 * highest terrain / relief triangle over each cell centre; `blockers` (built and carved buckets) stamp their highest
 * point, so an anchor never sprouts inside a wall, a boulder or a hall.
 */
export class Surface {
  readonly y = new Float32Array(N * N).fill(-Infinity);
  readonly col = new Uint8Array(N * N * 4);
  readonly nrm = new Int8Array(N * N * 3);
  readonly block = new Float32Array(N * N).fill(-Infinity);
  constructor(ground: SurfaceBucket[], blockers: SurfaceBucket[]) {
    for (const b of ground) this.stamp(b, true);
    for (const b of blockers) this.stamp(b, false);
  }
  private stamp(b: SurfaceBucket, ground: boolean) {
    const p = b.p, cellOf = (v: number) => Math.floor((v + ORIGIN) * RES);
    for (let i = 0; i + 8 < p.length; i += 9) {
      const x = p[i], z = p[i + 2], ax = p[i + 3] - x, az = p[i + 5] - z, bx = p[i + 6] - x, bz = p[i + 8] - z;
      const det = ax * bz - az * bx, v0 = i / 3;
      if (Math.abs(det) < 1e-6) {
        if (ground) continue;
        const top = Math.max(p[i + 1], p[i + 4], p[i + 7]), ex = Math.abs(ax) > Math.abs(bx) ? ax : bx, ez = Math.abs(ax) > Math.abs(bx) ? az : bz;
        const steps = Math.ceil(2 * RES * Math.hypot(ex, ez)) + 1;
        for (let k = 0; k <= steps; k++) {
          const u = cellOf(x + ex * k / steps), t = cellOf(z + ez * k / steps);
          if (u >= 0 && t >= 0 && u < N && t < N) this.block[t * N + u] = Math.max(this.block[t * N + u], top);
        }
        continue;
      }
      const u0 = Math.max(0, cellOf(x + Math.min(0, ax, bx))), u1 = Math.min(N - 1, cellOf(x + Math.max(0, ax, bx)));
      const t0 = Math.max(0, cellOf(z + Math.min(0, az, bz))), t1 = Math.min(N - 1, cellOf(z + Math.max(0, az, bz)));
      for (let u = u0; u <= u1; u++) for (let t = t0; t <= t1; t++) {
        const px = (u + 0.5) / RES - ORIGIN - x, pz = (t + 0.5) / RES - ORIGIN - z;
        const s = (px * bz - pz * bx) / det, f = (pz * ax - px * az) / det;
        if (s < -1e-6 || f < -1e-6 || s + f > 1 + 1e-6) continue;
        const k = t * N + u, w0 = 1 - s - f, y = w0 * p[i + 1] + s * p[i + 4] + f * p[i + 7];
        if (!ground) { if (y > this.block[k]) this.block[k] = y; continue; }
        if (y <= this.y[k]) continue;
        this.y[k] = y;
        for (let c = 0; c < 4; c++) this.col[4 * k + c] = Math.round(255 * clamp(w0 * b.c[4 * v0 + c] + s * b.c[4 * v0 + 4 + c] + f * b.c[4 * v0 + 8 + c], 0, 1));
        let nx = w0 * b.n[3 * v0] + s * b.n[3 * v0 + 3] + f * b.n[3 * v0 + 6], ny = w0 * b.n[3 * v0 + 1] + s * b.n[3 * v0 + 4] + f * b.n[3 * v0 + 7];
        let nz = w0 * b.n[3 * v0 + 2] + s * b.n[3 * v0 + 5] + f * b.n[3 * v0 + 8];
        if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
        const l = Math.hypot(nx, ny, nz) || 1;
        this.nrm[3 * k] = Math.round(127 * nx / l); this.nrm[3 * k + 1] = Math.round(127 * ny / l); this.nrm[3 * k + 2] = Math.round(127 * nz / l);
      }
    }
  }
  at(x: number, z: number): SurfaceSample | null {
    const u = Math.floor((x + ORIGIN) * RES), t = Math.floor((z + ORIGIN) * RES);
    if (u < 0 || t < 0 || u >= N || t >= N) return null;
    const k = t * N + u, y = this.y[k];
    if (!Number.isFinite(y)) return null;
    let blocked = -Infinity;
    for (let dt = -1; dt <= 1; dt++) for (let du = -1; du <= 1; du++) {
      const uu = u + du, tt = t + dt;
      if (uu >= 0 && tt >= 0 && uu < N && tt < N) blocked = Math.max(blocked, this.block[tt * N + uu]);
    }
    return { y, r: this.col[4 * k] / 255, g: this.col[4 * k + 1] / 255, b: this.col[4 * k + 2] / 255, ao: this.col[4 * k + 3] / 255,
      nx: this.nrm[3 * k] / 127, ny: this.nrm[3 * k + 1] / 127, nz: this.nrm[3 * k + 2] / 127, blocked: blocked - y };
  }
}

/** The ground's material read from its linear COLOR_0: sward, earth, sand, basalt or dressed stone (paving, lime, ashlar). */
export type GroundClass = "sward" | "earth" | "sand" | "basalt" | "stone";
export function classify(r: number, g: number, b: number): GroundClass {
  const s = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const R = s(r), G = s(g), B = s(b), mx = Math.max(R, G, B), mn = Math.min(R, G, B), l = (mx + mn) / 2, d = mx - mn;
  const sat = d < 1e-4 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let hue = 0;
  if (d > 1e-4) hue = mx === R ? 60 * (((G - B) / d) % 6) : mx === G ? 60 * ((B - R) / d + 2) : 60 * ((R - G) / d + 4);
  if (hue < 0) hue += 360;
  if (l > 0.68 && sat < 0.45) return "stone";
  // dark ground: moss (a green hue even at low chroma, e.g. Polygon's #3e4f3c) is sward, the blue-grey rock basalt
  if (l < 0.3) return (sat > 0.18 && hue > 55 && hue < 160) || (sat > 0.1 && hue > 75 && hue < 150) ? "sward" : "basalt";
  if (sat > 0.1 && hue >= 58 && hue < 170) return "sward";
  if (sat > 0.28 && hue >= 25 && hue < 58 && l > 0.5) return "sand";
  // a mid-grey shingle strand (Polygon's lilac #8e8b94) is a beach, not dressed stone: coastal tufts take it
  if (sat < 0.1 && l > 0.53 && l < 0.6) return "sand";
  if (sat < 0.1) return l > 0.55 ? "stone" : "basalt";
  return "earth";
}

// ------------------------------------------------------------------ the scatter

export interface ScatterInput {
  surface: Surface;
  /** exact visible ground height (terrain + relief) */
  skin: (x: number, z: number) => number;
  /** hard keep-outs: plinths, plazas, quays, paths, stairs, civic footprints, lamps, masts, the crown, the cove's wrecks */
  hard: (q: Vec2) => boolean;
  /** open water inland (the Koi Lagoon), and the sea: anything not at least a metre inside an island's coast */
  water: (q: Vec2) => boolean;
  /** battered wall feet: a station on the foot, its outward normal, the wall's coping height */
  walls: Array<{ p: Vec2; out: Vec2; top: number }>;
  /** wall corners (scree), boulder and iwakura bases [x, z, radius], trunks [x, z, radius], stair cheeks, path edges, Koi rim */
  corners: Vec2[]; stones: Vec3[]; trunks: Vec3[]; cheeks: Vec2[]; pathEdges: Vec2[]; reeds: Vec2[];
  /** distance (m) inland from the nearest coast, and the fill's regional weight (the hero garden over the civic lawns) */
  shore: (q: Vec2) => number;
  weight: (q: Vec2) => number;
  /** the fill's jittered lattice pitch (m) */
  pitch?: number;
  /** a per-place veto on an archetype (no wildflowers in the cove's graveyard, the garden's strand tufts on the turf verge) */
  allow?: (arch: GcArchetype, q: Vec2, cls: GroundClass) => boolean;
}

export interface ScatterResult {
  anchors: GcAnchor[][];
  /** share of the Stroll Garden's wall-foot stations with a maquis mound within 2 m */
  wallHug: number;
  /** share of boulder / iwakura bases with at least two maquis or fern mounds round them */
  stoneHug: number;
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The runtime's tangent-plane cluster radius (m) per archetype index (`CLUSTER_RADIUS` in groundcover-system.ts). */
const CLUSTER_RADIUS = [0.55, 0.72, 0.82, 0.48, 0.75, 0.65, 0.45];
/** Minimum spacing (m) between two anchors of one archetype (others keep 0.8 m). */
const SPACING: Record<GcArchetype, number> = { grass: 1.5, understory: 1.5, maquis: 1.5, flowers: 2.2, rocks: 1.4, coastal: 1.1, urban: 2 };
/** Steepest ground (normal y) an archetype grows on. */
const MIN_NY: Record<GcArchetype, number> = { grass: 0.86, understory: 0.8, maquis: 0.78, flowers: 0.9, rocks: 0.62, coastal: 0.8, urban: 0.95 };

export function scatterGroundCover(input: ScatterInput, seed = 0x5eed3a): ScatterResult {
  const rnd = mulberry(seed), { surface, skin, hard, water } = input;
  const picked: GcAnchor[][] = GC_ARCHETYPES.map(() => []);
  const hash = new Map<number, Array<[number, number, number]>>();
  const key = (u: number, t: number) => (u + 2048) * 4096 + (t + 2048);
  const crowded = (x: number, z: number, ai: number) => {
    const u = Math.floor(x / 2), t = Math.floor(z / 2), sp = SPACING[GC_ARCHETYPES[ai]];
    for (let du = -1; du <= 1; du++) for (let dt = -1; dt <= 1; dt++) for (const [px, pz, a] of hash.get(key(u + du, t + dt)) ?? [])
      if (Math.hypot(px - x, pz - z) < (a === ai ? sp : 0.8)) return true;
    return false;
  };
  const record = (x: number, z: number, ai: number) => {
    const k = key(Math.floor(x / 2), Math.floor(z / 2));
    (hash.get(k) ?? hash.set(k, []).get(k)!).push([x, z, ai]);
  };
  /** Try one anchor: ground, slope, keep-outs, blockers, spacing; returns it (pushed) or null. */
  const tryPut = (arch: GcArchetype, x: number, z: number, score: number, opts: { classes?: GroundClass[]; below?: number; big?: boolean } = {}) => {
    const ai = GC_ARCHETYPES.indexOf(arch);
    if (picked[ai].length >= GC_CAPS[arch]) return null;
    const q: Vec2 = [x, z], s = surface.at(x, z);
    if (!s || s.ny < MIN_NY[arch] || s.blocked > 0.15 || hard(q) || water(q)) return null;
    const y = skin(x, z);
    if (!Number.isFinite(y) || y < 0.55 || Math.abs(y - s.y) > 0.35 || (opts.below !== undefined && y > opts.below)) return null;
    const cls = classify(s.r, s.g, s.b);
    if (cls === "stone" || (opts.classes && !opts.classes.includes(cls)) || (input.allow && !input.allow(arch, q, cls))) return null;
    if (crowded(x, z, ai)) return null;
    const ao = 0.55 + 0.45 * s.ao;
    let variant = Math.floor(rnd() * 16), cluster: 1 | 2 | 3 = 1;
    if (arch === "flowers") [variant, cluster] = FLOWER_VARIANTS[Math.floor(rnd() * FLOWER_VARIANTS.length)];
    else if (arch === "grass") cluster = rnd() < 0.42 ? 3 : rnd() < 0.7 ? 2 : 1;
    else if (arch === "understory" || arch === "coastal") cluster = rnd() < 0.5 ? 2 : 1;
    else if (arch === "maquis") cluster = opts.big ? 1 : rnd() < 0.3 ? 2 : 1;
    const base = arch === "rocks" ? 0.7 + 0.5 * rnd() : opts.big ? 1.05 + 0.35 * rnd() : 0.78 + 0.45 * rnd();
    // the runtime spreads a cluster over the anchor's tangent plane: only where the ground stays on that plane
    if (cluster > 1) {
      const rad = CLUSTER_RADIUS[ai] * base;
      for (let k = 0; k < 6 && cluster > 1; k++) {
        const ox = Math.cos(k * Math.PI / 3) * rad, oz = Math.sin(k * Math.PI / 3) * rad, gy = skin(x + ox, z + oz);
        const free = !hard([x + ox, z + oz]) && !water([x + ox, z + oz]) && (surface.at(x + ox, z + oz)?.blocked ?? 1) <= 0.15;
        if (!free || !(Math.abs(gy - (y - (s.nx * ox + s.nz * oz) / Math.max(0.5, s.ny))) < 0.22)) cluster = 1;
      }
      if (cluster === 1 && arch === "flowers") variant = 9;
    }
    const a: GcAnchor = { x, y, z, r: s.r * ao, g: s.g * ao, b: s.b * ao, nx: s.nx, nz: s.nz, yaw: rnd() * 2 * Math.PI,
      scale: clamp(base, HBGC_MIN_SCALE, HBGC_MAX_SCALE), variant, cluster, score };
    picked[ai].push(a);
    record(x, z, ai);
    return a;
  };
  const around = (x: number, z: number, r: number, k: number, fn: (x: number, z: number) => unknown) => {
    const a0 = rnd() * 2 * Math.PI;
    for (let i = 0; i < k; i++) {
      const a = a0 + i * 2 * Math.PI / k + (rnd() - 0.5) * 0.6, rr = r * (0.9 + 0.25 * rnd());
      fn(x + Math.cos(a) * rr, z + Math.sin(a) * rr);
    }
  };

  // 1. karikomi: clipped maquis mounds hugging the battered wall feet (two tries a station: out from the foot, then further)
  for (const w of input.walls) for (const d of [0.95, 1.5, 2.1]) {
    const x = w.p[0] + w.out[0] * d, z = w.p[1] + w.out[1] * d;
    if (tryPut("maquis", x, z, 4 + rnd(), { below: w.top - 0.9, big: true })) break;
  }
  // ... and the boulders' and outcrops' bases (maquis and fern pockets round each stone)
  for (const [x, z, r] of input.stones) {
    around(x, z, r + 0.75, 4, (px, pz) => tryPut("maquis", px, pz, 3.6 + rnd(), { big: true }));
    around(x, z, r + 1.3, 3, (px, pz) => tryPut("understory", px, pz, 3.2 + rnd()));
    around(x, z, r + 0.4, 2, (px, pz) => tryPut("rocks", px, pz, 3 + rnd()));
  }
  // 2. iris and reeds round the Koi Lagoon
  for (const [x, z] of input.reeds) tryPut("coastal", x, z, 4 + rnd());
  // 3. fern pockets under the trees and beside the stair cheeks
  for (const [x, z] of input.cheeks) around(x, z, 0.9, 2, (px, pz) => tryPut("understory", px, pz, 3.4 + rnd()));
  for (const [x, z, r] of input.trunks) around(x, z, r + 0.9 + 0.8 * rnd(), 2, (px, pz) => tryPut("understory", px, pz, 2.2 + rnd()));
  // 4. scree at the wall corners and along the path edges
  for (const [x, z] of input.corners) around(x, z, 1.1, 3, (px, pz) => tryPut("rocks", px, pz, 3.4 + rnd()));
  for (const [x, z] of input.pathEdges) if (rnd() < 0.45) tryPut("rocks", x, z, 2.4 + rnd());

  // 5. the fill: a jittered lattice over every island, its archetype chosen by the ground's colour and slope
  const pitch = input.pitch ?? 2.1, fill: Array<{ arch: GcArchetype; x: number; z: number; score: number; classes: GroundClass[] }> = [];
  for (let z = -ORIGIN + pitch / 2; z < ORIGIN; z += pitch) for (let x = -ORIGIN + pitch / 2; x < ORIGIN; x += pitch) {
    const px = x + (rnd() - 0.5) * pitch * 0.9, pz = z + (rnd() - 0.5) * pitch * 0.9, s = surface.at(px, pz);
    if (!s || s.y < 0.55 || s.blocked > 0.15) continue;
    const cls = classify(s.r, s.g, s.b), u = rnd(), sc = rnd() * input.weight([px, pz]);
    let arch: GcArchetype | null = null;
    // sea-sage and agave rosettes on the first few metres above every strand
    if (cls !== "basalt" && s.y < 7 && u < 0.5 && input.shore([px, pz]) < 6) arch = "coastal";
    else if (cls === "sward") arch = s.ny < 0.9 ? (u < 0.5 ? "maquis" : u < 0.7 ? "rocks" : "grass") : u < 0.8 ? "grass" : u < 0.92 ? "flowers" : u < 0.97 ? "maquis" : "understory";
    else if (cls === "earth") arch = u < 0.38 ? "maquis" : u < 0.6 ? "rocks" : u < 0.94 ? "grass" : "flowers";
    else if (cls === "sand") arch = s.y < 4.5 && u < 0.3 ? "coastal" : null;
    else if (cls === "basalt") arch = u < 0.18 ? "rocks" : u < 0.24 ? "maquis" : null;
    if (arch) fill.push({ arch, x: px, z: pz, score: sc * 2, classes: [cls] });
  }
  fill.sort((a, b) => b.score - a.score);
  for (const f of fill) tryPut(f.arch, f.x, f.z, f.score, { classes: f.classes });

  // the measured hugs
  const maquis = picked[GC_ARCHETYPES.indexOf("maquis")], understory = picked[GC_ARCHETYPES.indexOf("understory")];
  const near = (list: GcAnchor[], x: number, z: number, r: number) => list.filter(a => Math.hypot(a.x - x, a.z - z) < r).length;
  const wallHug = input.walls.length ? input.walls.filter(w => near(maquis, w.p[0] + w.out[0], w.p[1] + w.out[1], 2) > 0).length / input.walls.length : 1;
  const stoneHug = input.stones.length
    ? input.stones.filter(([x, z, r]) => near(maquis, x, z, r + 2) + near(understory, x, z, r + 2) >= 2).length / input.stones.length : 1;
  return { anchors: picked, wallHug, stoneHug };
}
