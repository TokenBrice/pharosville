/**
 * Runtime fallback for public/harbour/sea-sdf.webp (lossless copy of the baked assets/harbour/sea-sdf.png) (pure, renderer-free, unit-tested).
 * Encoding (P2 brief), RGBA8 over bounds [minX, minZ, maxX, maxZ]; in memory row 0 = minZ, column 0 = minX
 * (the baked PNG stores the top row = maxZ, three's flipY convention; the loader flips it):
 *   R = clamp(0.5 + coastSignedDistance / 128)   (> 0.5 = sea)
 *   G = clamp(depthMetres / 40)                  (stylised bathymetry)
 *   B = clamp(distanceToStructure / 16)          (piles, quay walls, breakwater faces)
 *   A = 1
 */
import type { HarbourLayout, Vec2 } from "../layout/types";

export type Bounds4 = [number, number, number, number];

export interface SeaSdfInput {
  bounds: Bounds4;
  size: number;
  /** Land polygons (x, z). */
  land: Vec2[][];
  /** Water polygons carved out of land (bays). */
  water: Vec2[][];
  /** Solid polylines that count as land (breakwaters, moles): points + full width. */
  solids: Array<{ points: Vec2[]; width: number }>;
  /** Structure footprints for the B channel: solid segments and pile rows. */
  structures: Array<{ a: Vec2; b: Vec2; width: number; piles: boolean }>;
}

export const SDF_COAST_RANGE = 128;
export const SDF_DEPTH_RANGE = 40;
export const SDF_STRUCT_RANGE = 16;

/**
 * E02: the baked SDF still holds the retired mainland polygon (until the next bake drops it). Its land begins
 * 604.7 m from the layout-bounds centre (592.9 m with its shore band) and every island coast ends by 436 m, so
 * between these radii the coast (R) and depth (G) fade to the SDF's own open-water encoding (1, 1): the sea knows
 * only the island's coasts, and no ring appears where the fade ends. Structures and buoys (B) and the zones are
 * untouched: the far ports' buoys lie out to 578 m. CPU (ocean-system coastAt / dampAt); the ocean shaders carry the
 * same radii as literals (pinned to these by sea-sdf.test.ts).
 */
export const SDF_ISLAND_RADII: readonly [number, number] = [470, 560];
/** The mainland fade at (x, z) about the layout-bounds centre (cx, cz): 0 within the island's coasts, 1 beyond. */
export function sdfMainlandFade(x: number, z: number, cx: number, cz: number): number {
  const dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz, [r0, r1] = SDF_ISLAND_RADII;
  if (d2 <= r0 * r0) return 0;
  const t = Math.min(1, (Math.sqrt(d2) - r0) / (r1 - r0));
  return t * t * (3 - 2 * t);
}

/** Default sea bounds when the layout has no `sea` block: layout bounds padded to open water. */
export function defaultSeaBounds(layout: HarbourLayout, pad = 260): Bounds4 {
  const { min, max } = layout.bounds;
  return [min[0] - pad, min[2] - pad, max[0] + pad, max[2] + pad];
}

export function seaSdfInputFromLayout(layout: HarbourLayout, bounds: Bounds4, size: number): SeaSdfInput {
  const asPolys = (v: unknown): Vec2[][] => {
    if (!Array.isArray(v) || v.length === 0) return [];
    return Array.isArray((v as unknown[][])[0]?.[0]) ? (v as Vec2[][]) : [v as Vec2[]];
  };
  const isl = layout.island;
  const solids: SeaSdfInput["solids"] = [];
  for (const line of [isl.breakwater, isl.mole]) if (Array.isArray(line) && line.length > 1) solids.push({ points: line, width: 9 });
  const structures: SeaSdfInput["structures"] = [];
  for (const pier of layout.piers ?? []) {
    for (const s of pier.segments) {
      const solid = s.kind === "breakwater" || s.kind === "mole" || s.kind === "quay" || s.kind === "wall";
      structures.push({ a: s.a, b: s.b, width: Math.max(0.6, s.width), piles: !solid });
    }
  }
  for (const sl of solids) for (let i = 1; i < sl.points.length; i++) structures.push({ a: sl.points[i - 1], b: sl.points[i], width: sl.width, piles: false });
  return { bounds, size, land: asPolys(isl.coast), water: asPolys(isl.bay), solids, structures };
}

// ------------------------------------------------------------------ rasterisation

function fillPolygon(mask: Uint8Array, n: number, poly: Vec2[], toPx: (p: Vec2) => [number, number], value: number): void {
  if (poly.length < 3) return;
  const pts = poly.map(toPx);
  let y0 = Infinity, y1 = -Infinity;
  for (const [, y] of pts) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const xs: number[] = [];
  for (let j = Math.max(0, Math.floor(y0)); j <= Math.min(n - 1, Math.ceil(y1)); j++) {
    const yc = j + 0.5;
    xs.length = 0;
    for (let k = 0; k < pts.length; k++) {
      const [ax, ay] = pts[k], [bx, by] = pts[(k + 1) % pts.length];
      if ((ay <= yc && by > yc) || (by <= yc && ay > yc)) xs.push(ax + ((yc - ay) / (by - ay)) * (bx - ax));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil(xs[k] - 0.5)), i1 = Math.min(n - 1, Math.floor(xs[k + 1] - 0.5));
      for (let i = i0; i <= i1; i++) mask[j * n + i] = value;
    }
  }
}

function stampCapsule(mask: Uint8Array, n: number, a: [number, number], b: [number, number], r: number, value: number): void {
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - r - 1)), x1 = Math.min(n - 1, Math.ceil(Math.max(a[0], b[0]) + r + 1));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - r - 1)), y1 = Math.min(n - 1, Math.ceil(Math.max(a[1], b[1]) + r + 1));
  const bax = b[0] - a[0], bay = b[1] - a[1], L2 = bax * bax + bay * bay || 1e-9;
  for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
    const px = i + 0.5 - a[0], py = j + 0.5 - a[1];
    const t = Math.min(1, Math.max(0, (px * bax + py * bay) / L2));
    const dx = px - bax * t, dy = py - bay * t;
    if (dx * dx + dy * dy <= r * r) mask[j * n + i] = value;
  }
}

// ------------------------------------------------------------------ exact Euclidean distance transform (Felzenszwalb)

function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0; v[0] = 0; z[0] = -1e20; z[1] = 1e20;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = 1e20;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
}

/** Distance (texels) from each texel to the nearest texel where mask === on. */
export function distanceTransform(mask: Uint8Array, n: number, on = 1): Float32Array {
  const INF = 1e20, g = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) g[i] = mask[i] === on ? 0 : INF;
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < n; x++) { for (let y = 0; y < n; y++) f[y] = g[y * n + x]; edt1d(f, n, d, v, z); for (let y = 0; y < n; y++) g[y * n + x] = d[y]; }
  const out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) { for (let x = 0; x < n; x++) f[x] = g[y * n + x]; edt1d(f, n, d, v, z); for (let x = 0; x < n; x++) out[y * n + x] = Math.sqrt(d[x]); }
  return out;
}

function hash2(ix: number, iy: number): number {
  let h = (ix * 374761393 + iy * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** The bathymetry profile: depth at the waterline (m), the drop below it to the deep (m) and its mean reach (m). */
export const DEPTH_SHELF_M = 1.2, DEPTH_DROP_M = 38, DEPTH_REACH_M = 55;

/**
 * The baked depth taper (m): every shader consumer of the depth channel (WB_SHORE_REACH_M.depth 22 m, clarity 21 m)
 * saturates by 22 m, so past `from` m the v3 bake's depth eases (smoothstep over `span` m of untapered depth, C1 at
 * both ends, monotonic) onto the open-water floor (DEPTH_SHELF_M + DEPTH_DROP_M) and the deep sea compresses cleanly
 * in NSD1 Brotli. Measured bound on the v3 bake (804108e7): over the 91,394 samples with coast < 56 m the Shoals /
 * shore weight moves by at most ΔshoalK = 0.000194, and only 10 mip-5 texels (whose box filter mixes in tapered deep
 * water) read below 22 m differently. Never applied to the v2 runtime fallback ({@link buildSeaSdf}).
 */
export const DEPTH_TAPER_M = { from: 24, span: 8 } as const;

/** The depth taper on an untapered depth (m): identity up to DEPTH_TAPER_M.from, the open-water floor by from + span. */
export function taperDepth(raw: number): number {
  const T = DEPTH_TAPER_M;
  if (!(raw > T.from)) return raw;
  const t = Math.min(1, (raw - T.from) / T.span), s = t * t * (3 - 2 * t);
  return T.from + (DEPTH_SHELF_M + DEPTH_DROP_M - T.from) * s;
}

/**
 * Stylised bathymetry (m) from coast distance (m, + over sea), world position and the shore's enclosure (-1 an
 * exposed headland or islet, 0 a straight shore, +1 a cove: {@link shoreEnclosure}), untapered. The profile keeps the
 * shelf a ship's pilot reads (1.2 m at the waterline, ~39 m in the deep, rising monotonically off the shore), but its
 * reach is no longer a pure function of coast distance: a low-frequency, domain-warped value-noise field and the
 * enclosure stretch it (wide sandy shelves in coves) or pinch it (steep drops off headlands and islets), so the
 * depth contours stop printing as concentric rings round convex shores (the Hyperliquid bullseye). Deterministic,
 * and exactly 0 on land (coastDist <= 0). The v2 runtime fallback ({@link buildSeaSdf}) bakes this directly.
 */
export function untaperedDepth(coastDist: number, x: number, z: number, enclosure = 0): number {
  if (!(coastDist > 0)) return 0;
  // domain warp (±40 m at a ~250 m wavelength), then two smooth octaves (~140 m and ~60 m) set a log-normal reach
  // (x0.52..x1.92 of the mean): the isobaths wander by ~40% round an islet, yet the reach changes slowly enough
  // (|grad ln reach| < ~0.04 /m) that depth keeps rising seaward through the navigable shelf
  const qx = x + 80 * (vnoise(x * 0.004 + 3.7, z * 0.004 - 9.1) - 0.5);
  const qz = z + 80 * (vnoise(x * 0.004 - 6.3, z * 0.004 + 1.9) - 0.5);
  const n = vnoise(qx * 0.007, qz * 0.007) * 0.6 + vnoise(qx * 0.016 + 17, qz * 0.016 - 4) * 0.4;
  const e = Math.max(-1, Math.min(1, enclosure));
  // the 1.06 gain keeps the mean shelf (over the v3 bake) where the radial profile had it
  const reach = DEPTH_REACH_M * 1.06 * Math.exp(1.3 * (n - 0.5)) * (1 + 0.45 * e);
  return DEPTH_SHELF_M + DEPTH_DROP_M * (1 - Math.exp(-coastDist / reach));
}

/** The v3 bake's stylised bathymetry (m): {@link untaperedDepth} under the Brotli depth taper ({@link taperDepth}). */
export function stylisedDepth(coastDist: number, x: number, z: number, enclosure = 0): number {
  return taperDepth(untaperedDepth(coastDist, x, z, enclosure));
}

/** Gaussian-blur radius (m) of the land fraction that measures a shore's enclosure. */
export const ENCLOSURE_SIGMA_M = 30;

// Φ(-t): the land fraction a straight shore leaves under an isotropic Gaussian at t sigmas seaward.
function straightShoreFraction(t: number): number {
  const u = Math.abs(t) / Math.SQRT2, k = 1 / (1 + 0.3275911 * u);
  const erf = 1 - (((((1.061405429 * k - 1.453152027) * k) + 1.421413741) * k - 0.284496736) * k + 0.254829592) * k * Math.exp(-u * u);
  return t >= 0 ? 0.5 * (1 - erf) : 0.5 * (1 + erf);
}

/** Box blur, radius r texels, in place along rows (stride 1) or columns (stride n), from a prefix sum. */
function boxPass(src: Float32Array, n: number, r: number, rows: boolean, tmp: Float64Array): void {
  for (let line = 0; line < n; line++) {
    const at = (k: number) => rows ? line * n + k : k * n + line;
    tmp[0] = 0;
    for (let k = 0; k < n; k++) tmp[k + 1] = tmp[k] + src[at(k)];
    for (let k = 0; k < n; k++) {
      const lo = Math.max(0, k - r), hi = Math.min(n, k + r + 1);
      src[at(k)] = (tmp[hi] - tmp[lo]) / (hi - lo);
    }
  }
}

/**
 * The archipelago's typical shore is a convex island coast: under the enclosure Gaussian it leaves about this share
 * of what a straight shore would (measured over the v3 bake), so enclosure is centred on it, not on a straight coast,
 * and the bathymetry's mean shelf width stays where the sea's pigment bands were tuned.
 */
const TYPICAL_SHORE = 0.7, ENCLOSURE_SPAN = 0.15;

/**
 * How enclosed each sea texel's shore is, in [-1, 1]: the land fraction under a Gaussian (three box passes, sigma
 * {@link ENCLOSURE_SIGMA_M}) less what a typical island shore at the same coast distance would leave. Positive in
 * coves and embayments, negative off headlands and small islets, ~0 along an ordinary island shore and in open
 * water. O(N).
 */
export function shoreEnclosure(land: Uint8Array, n: number, coastDistM: Float32Array, cellM: number): Float32Array {
  const sigma = ENCLOSURE_SIGMA_M / cellM, b = Math.max(1, Math.round((Math.sqrt(1 + 4 * sigma * sigma) - 1) / 2));
  const frac = new Float32Array(n * n), tmp = new Float64Array(n + 1);
  for (let i = 0; i < n * n; i++) frac[i] = land[i] ? 1 : 0;
  for (let pass = 0; pass < 3; pass++) { boxPass(frac, n, b, true, tmp); boxPass(frac, n, b, false, tmp); }
  const s = Math.sqrt(b * (b + 1)) * cellM;
  for (let i = 0; i < n * n; i++) frac[i] = Math.max(-1, Math.min(1, (frac[i] - TYPICAL_SHORE * straightShoreFraction(coastDistM[i] / s)) / ENCLOSURE_SPAN));
  return frac;
}

export interface HeightField {
  heights: Float32Array;
  size: number;
  /** [minX, minZ, maxX, maxZ]; row 0 = world z max (the island 'ground' service layout). */
  bounds: Bounds4;
}

/**
 * Land mask from the rendered island height field (exactly matches the meshes): land where the top
 * surface stands above the sea, except pier decks on piles (those stay water with pile foam).
 */
export function landMaskFromHeights(input: SeaSdfInput, ground: HeightField, deckY: number): Uint8Array {
  const { bounds: [minX, minZ, maxX, maxZ], size: n } = input;
  const sx = (maxX - minX) / n, sz = (maxZ - minZ) / n;
  const [gx0, gz0, gx1, gz1] = ground.bounds, gn = ground.size;
  const toPx = (p: Vec2): [number, number] => [(p[0] - minX) / sx, (p[1] - minZ) / sz];
  const piers = new Uint8Array(n * n);
  const cell = Math.sqrt(sx * sz);
  for (const st of input.structures) if (st.piles) stampCapsule(piers, n, toPx(st.a), toPx(st.b), (st.width / 2 + 0.8) / cell, 1);
  const land = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    const z = minZ + (j + 0.5) * sz;
    const gv = (gz1 - z) / (gz1 - gz0);
    if (gv < 0 || gv >= 1) continue;
    const gj = Math.min(gn - 1, Math.floor(gv * gn));
    for (let i = 0; i < n; i++) {
      const x = minX + (i + 0.5) * sx;
      const gu = (x - gx0) / (gx1 - gx0);
      if (gu < 0 || gu >= 1) continue;
      const h = ground.heights[gj * gn + Math.min(gn - 1, Math.floor(gu * gn))];
      const k = j * n + i;
      land[k] = h > 0.25 && !(piers[k] && h < deckY + 0.45) ? 1 : 0;
    }
  }
  return land;
}

export function buildSeaSdf(input: SeaSdfInput, landOverride?: Uint8Array): Uint8Array {
  const { bounds: [minX, minZ, maxX, maxZ], size: n } = input;
  const sx = (maxX - minX) / n, sz = (maxZ - minZ) / n;
  const cell = Math.sqrt(sx * sz);
  const toPx = (p: Vec2): [number, number] => [(p[0] - minX) / sx, (p[1] - minZ) / sz];
  let land = landOverride;
  if (!land) {
    land = new Uint8Array(n * n);
    for (const poly of input.land) fillPolygon(land, n, poly, toPx, 1);
    for (const poly of input.water) fillPolygon(land, n, poly, toPx, 0);
    for (const s of input.solids) for (let i = 1; i < s.points.length; i++) stampCapsule(land, n, toPx(s.points[i - 1]), toPx(s.points[i]), s.width / 2 / cell, 1);
  }

  const struct = new Uint8Array(n * n);
  for (const s of input.structures) {
    const a = toPx(s.a), b = toPx(s.b);
    if (!s.piles) { stampCapsule(struct, n, a, b, s.width / 2 / cell, 1); continue; }
    // pile rows along both long edges, every ~3.5 m
    const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1], len = Math.hypot(dx, dz) || 1e-6;
    const nx = -dz / len, nz = dx / len, steps = Math.max(1, Math.round(len / 3.5));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      for (const side of [-1, 1]) {
        const off = side * (s.width / 2 - 0.2);
        const p = toPx([s.a[0] + dx * t + nx * off, s.a[1] + dz * t + nz * off]);
        stampCapsule(struct, n, p, p, Math.max(0.6, 0.35 / cell), 1);
      }
    }
  }

  const toLand = distanceTransform(land, n, 1);   // for sea texels: distance to land
  const toSea = distanceTransform(land, n, 0);    // for land texels: distance to sea
  const toStruct = distanceTransform(struct, n, 1);
  const out = new Uint8Array(n * n * 4);
  const c01 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  const signed = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) signed[k] = land[k] ? -(toSea[k] - 0.5) * cell : (toLand[k] - 0.5) * cell;
  const enclosure = shoreEnclosure(land, n, signed, cell);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    const sd = signed[k];
    const x = minX + (i + 0.5) * sx, z = minZ + (j + 0.5) * sz;
    out[k * 4] = c01(0.5 + sd / SDF_COAST_RANGE);
    // the v2 runtime fallback keeps the original untapered profile (the taper is the v3 bake's Brotli budget only)
    out[k * 4 + 1] = c01(untaperedDepth(sd, x, z, enclosure[k]) / SDF_DEPTH_RANGE);
    out[k * 4 + 2] = c01((toStruct[k] * cell) / SDF_STRUCT_RANGE);
    out[k * 4 + 3] = 255;
  }
  return out;
}
