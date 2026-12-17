/**
 * v3 archipelago geometry for the sim (multi-island layouts, `layout.version === 3` with `islands`).
 * Everything here is a pure function of the layout, so every viewer and every worker sees the same water.
 *
 *  - Solids: every island's land (outer rings minus holes) and every bridge's water-level piers. Bridge
 *    SPANS are never solid here: they are overhead and are checked by air draft (bridges.ts).
 *  - HardEdgeIndex: the solids' exact edges bucketed on a coarse grid, giving an exact signed distance
 *    near any shoreline or pier (negative inside a solid) where the 2 m ObstacleField and the baked
 *    sea SDF only approximate it. Final hull clearance checks read it through SimLayout.hard.
 *  - The navigation domain (the sea SDF's bounds, else the layout's): outside it nothing navigates.
 *
 * v1/v2 layouts never reach this module's hot paths: `isArchipelagoV3` gates every caller.
 */
import type { HarbourLayout, IslandV3, PolygonV3, Vec2 } from "../layout/types";
import { hypot } from "./math";

/** True for a v3 multi-island layout (the only kind the archipelago paths run for). */
export function isArchipelagoV3(layout: Pick<HarbourLayout, "version" | "islands"> | null | undefined): boolean {
  return !!layout && layout.version === 3 && Array.isArray(layout.islands) && layout.islands.length > 0;
}

const isRing = (r: unknown): r is Vec2[] => Array.isArray(r) && r.length >= 3 && r.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));

function cleanPolygon(p: PolygonV3 | null | undefined): PolygonV3 | null {
  if (!p || !isRing(p.outer)) return null;
  return { outer: p.outer, holes: (p.holes ?? []).filter(isRing) };
}

/** Every island's land polygons (outer minus holes), in layout order. */
export function landPolygons(layout: HarbourLayout): PolygonV3[] {
  const out: PolygonV3[] = [];
  for (const isl of layout.islands ?? []) for (const p of isl.land ?? []) { const c = cleanPolygon(p); if (c) out.push(c); }
  return out;
}

/** Every bridge's water-level solid piers/abutments (never its spans). */
export function bridgePierPolygons(layout: HarbourLayout): PolygonV3[] {
  const out: PolygonV3[] = [];
  for (const b of layout.bridges ?? []) for (const p of b.piers ?? []) { const c = cleanPolygon(p); if (c) out.push(c); }
  return out;
}

/** The solids hulls must keep off: land, then bridge piers. */
export function hardSolids(layout: HarbourLayout): PolygonV3[] {
  return [...landPolygons(layout), ...bridgePierPolygons(layout)];
}

/** [minX, minZ, maxX, maxZ] of the navigable world: the sea SDF's bounds, else the layout's. */
export function navDomain(layout: HarbourLayout): [number, number, number, number] | null {
  const sb = layout.sea?.bounds;
  if (Array.isArray(sb) && sb.length === 4 && sb.every(Number.isFinite)) return [sb[0], sb[1], sb[2], sb[3]];
  const b = layout.bounds;
  return b ? [b.min[0], b.min[2], b.max[0], b.max[2]] : null;
}

/** Signed distance (m) inside the domain to its edge: < 0 outside it. */
export function domainDistance(d: readonly number[], x: number, z: number): number {
  return Math.min(x - d[0], d[2] - x, z - d[1], d[3] - z);
}

/** Even-odd point in ring. */
export function inRing(ring: readonly Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const pi = ring[i], pj = ring[j];
    if ((pi[1] > z) !== (pj[1] > z) && x < ((pj[0] - pi[0]) * (z - pi[1])) / (pj[1] - pi[1]) + pi[0]) inside = !inside;
  }
  return inside;
}

/** Point in a polygon with holes (outer minus holes). */
export function inPolygonV3(p: PolygonV3, x: number, z: number): boolean {
  if (!inRing(p.outer, x, z)) return false;
  for (const h of p.holes) if (inRing(h, x, z)) return false;
  return true;
}

/** The island whose land holds (x, z), or null (water, or a non-v3 layout). */
export function islandAt(layout: HarbourLayout | null, x: number, z: number): IslandV3 | null {
  if (!layout || !isArchipelagoV3(layout)) return null;
  for (const isl of layout.islands!) {
    const b = isl.bounds;
    if (b && (x < b.min[0] || x > b.max[0] || z < b.min[2] || z > b.max[2])) continue;
    for (const p of isl.land ?? []) { const c = cleanPolygon(p); if (c && inPolygonV3(c, x, z)) return isl; }
  }
  return null;
}

/**
 * Chains with a harbour, discovered from the layout (no fixed count): every pier's chain in layout order,
 * then any v3 island chain whose harbours name a pier. Order-stable and de-duplicated.
 */
export function harbourChains(layout: HarbourLayout): string[] {
  const seen = new Set<string>(), out: string[] = [];
  const add = (c: string | null | undefined) => { if (c && !seen.has(c)) { seen.add(c); out.push(c); } };
  for (const p of layout.piers ?? []) add(p.chain);
  if (isArchipelagoV3(layout)) {
    const pierIds = new Set((layout.piers ?? []).map((p) => p.id));
    for (const isl of layout.islands!) if (isl.chain && (isl.harbourIds ?? []).some((h) => pierIds.has(h))) add(isl.chain);
  }
  return out;
}

// ------------------------------------------------------------------ exact hard-edge index

/**
 * Exact edges of the hard solids, bucketed on a grid: every edge within `range` metres of a cell is in
 * that cell's bucket, so the distance to the nearest edge is exact below `range` (beyond it, it only reads
 * as "at least that far"). Inside/outside comes from each cell centre's precomputed parity per solid,
 * flipped by the edges the short centre→point segment crosses (all of which are in the bucket).
 */
export interface HardEdgeIndex {
  cell: number;
  range: number;
  minX: number;
  minZ: number;
  nx: number;
  nz: number;
  /** Per edge: ax, az, bx, bz. */
  seg: Float64Array;
  /** Per edge: the solid it bounds. */
  solid: Int32Array;
  /** Per cell: its edges (null when none lies within range). */
  edges: Array<Int32Array | null>;
  /** Per cell with edges: the distinct solids among them, and whether the cell centre is inside each. */
  solids: Array<Int32Array | null>;
  centreIn: Array<Uint8Array | null>;
  /**
   * Per cell: 1 when the whole cell lies at least `range` inside a solid none of whose edges is near it
   * (a cell without edges inside a solid, or one holding only the edges of another solid overlapping it:
   * an island's spur running into its interior).
   */
  deep: Uint8Array;
  readonly count: number;
}

const segDistSq = (px: number, pz: number, ax: number, az: number, bx: number, bz: number): number => {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  const ex = px - ax - dx * t, ez = pz - az - dz * t;
  return ex * ex + ez * ez;
};

export function buildHardEdgeIndex(solids: readonly PolygonV3[], cell = 16, range = 16): HardEdgeIndex | null {
  const segs: number[] = [], owner: number[] = [];
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  solids.forEach((p, s) => {
    for (const ring of [p.outer, ...p.holes]) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j], b = ring[i];
        if (a[0] === b[0] && a[1] === b[1]) continue;
        segs.push(a[0], a[1], b[0], b[1]); owner.push(s);
        minX = Math.min(minX, a[0]); maxX = Math.max(maxX, a[0]); minZ = Math.min(minZ, a[1]); maxZ = Math.max(maxZ, a[1]);
      }
    }
  });
  if (!owner.length) return null;
  minX -= range + cell; minZ -= range + cell; maxX += range + cell; maxZ += range + cell;
  const nx = Math.ceil((maxX - minX) / cell), nz = Math.ceil((maxZ - minZ) / cell);
  const seg = Float64Array.from(segs), solid = Int32Array.from(owner), m = owner.length;
  const lists: Array<number[] | null> = new Array(nx * nz).fill(null);
  const halfDiag = cell * Math.SQRT1_2, reach = range + halfDiag, reach2 = reach * reach;
  for (let k = 0; k < m; k++) {
    const ax = seg[k * 4], az = seg[k * 4 + 1], bx = seg[k * 4 + 2], bz = seg[k * 4 + 3];
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - minX) / cell)), i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx) + reach - minX) / cell));
    const j0 = Math.max(0, Math.floor((Math.min(az, bz) - reach - minZ) / cell)), j1 = Math.min(nz - 1, Math.floor((Math.max(az, bz) + reach - minZ) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (segDistSq(minX + (i + 0.5) * cell, minZ + (j + 0.5) * cell, ax, az, bx, bz) > reach2) continue;
      const c = j * nx + i;
      (lists[c] ??= []).push(k);
    }
  }
  // cell-centre parity per solid, row by row (half-open crossing rule, as inRing)
  const nS = solids.length;
  const centreInside = new Uint8Array(nx * nz * Math.max(1, nS));
  const xs: number[][] = Array.from({ length: nS }, () => []);
  for (let j = 0; j < nz; j++) {
    const zc = minZ + (j + 0.5) * cell;
    for (const arr of xs) arr.length = 0;
    for (let k = 0; k < m; k++) {
      const az = seg[k * 4 + 1], bz = seg[k * 4 + 3];
      if ((az > zc) === (bz > zc)) continue;
      const ax = seg[k * 4], bx = seg[k * 4 + 2];
      xs[solid[k]].push(ax + ((zc - az) * (bx - ax)) / (bz - az));
    }
    for (let s = 0; s < nS; s++) {
      const arr = xs[s];
      if (!arr.length) continue;
      arr.sort((p, q) => p - q);
      // centre inside ⇔ an odd number of crossings lie to its right (x < crossing)
      for (let i = 0, ptr = 0; i < nx; i++) {
        const xc = minX + (i + 0.5) * cell;
        while (ptr < arr.length && arr[ptr] <= xc) ptr++;
        if ((arr.length - ptr) % 2 === 1) centreInside[(j * nx + i) * nS + s] = 1;
      }
    }
  }
  const edges: Array<Int32Array | null> = new Array(nx * nz).fill(null);
  const solidsOf: Array<Int32Array | null> = new Array(nx * nz).fill(null);
  const centreIn: Array<Uint8Array | null> = new Array(nx * nz).fill(null);
  const deep = new Uint8Array(nx * nz);
  for (let c = 0; c < nx * nz; c++) {
    const list = lists[c];
    if (!list) {
      for (let s = 0; s < nS; s++) if (centreInside[c * nS + s]) { deep[c] = 1; break; }
      continue;
    }
    edges[c] = Int32Array.from(list);
    const ids = [...new Set(list.map((k) => solid[k]))].sort((p, q) => p - q);
    for (let s = 0; s < nS; s++) if (centreInside[c * nS + s] && !ids.includes(s)) { deep[c] = 1; break; }
    solidsOf[c] = Int32Array.from(ids);
    centreIn[c] = Uint8Array.from(ids.map((s) => centreInside[c * nS + s]));
  }
  return { cell, range, minX, minZ, nx, nz, seg, solid, edges, solids: solidsOf, centreIn, deep, count: m };
}

/** Proper crossing of p→q with edge a→b (half-open at the edge's ends, so a shared vertex counts once). */
function crosses(px: number, pz: number, qx: number, qz: number, ax: number, az: number, bx: number, bz: number): boolean {
  // the edge straddles the segment's line...
  const d1 = (qx - px) * (az - pz) - (qz - pz) * (ax - px), d2 = (qx - px) * (bz - pz) - (qz - pz) * (bx - px);
  if ((d1 > 0) === (d2 > 0)) return false;
  // ...and the segment straddles the edge's line
  const d3 = (bx - ax) * (pz - az) - (bz - az) * (px - ax), d4 = (bx - ax) * (qz - az) - (bz - az) * (qx - ax);
  return (d3 > 0) !== (d4 > 0);
}

const PARITY = new Uint8Array(64);
const BEST = new Float64Array(64);

/**
 * Signed distance (m) from (x, z) to the hard solids: exact within `range` of an edge (negative inside a
 * solid); -range deep inside one; +Infinity in open water further than `range` from every edge.
 */
export function hardEdgeDistance(idx: HardEdgeIndex, x: number, z: number): number {
  const i = Math.floor((x - idx.minX) / idx.cell), j = Math.floor((z - idx.minZ) / idx.cell);
  if (i < 0 || j < 0 || i >= idx.nx || j >= idx.nz) return Infinity;
  const c = j * idx.nx + i, list = idx.edges[c];
  if (idx.deep[c]) return -idx.range;
  if (!list) return Infinity;
  const ids = idx.solids[c]!, cin = idx.centreIn[c]!, nS = ids.length;
  const cx = idx.minX + (i + 0.5) * idx.cell, cz = idx.minZ + (j + 0.5) * idx.cell, seg = idx.seg;
  if (nS === 1) {
    let parity = cin[0], best = Infinity;
    for (let n = 0; n < list.length; n++) {
      const o = list[n] * 4;
      const ax = seg[o], az = seg[o + 1], bx = seg[o + 2], bz = seg[o + 3];
      const d2 = segDistSq(x, z, ax, az, bx, bz);
      if (d2 < best) best = d2;
      if (crosses(cx, cz, x, z, ax, az, bx, bz)) parity ^= 1;
    }
    const d = Math.sqrt(best);
    if (parity) return d > 0 ? -(d < idx.range ? d : idx.range) : -0;
    return d <= idx.range ? d : Infinity;
  }
  const parity = nS <= 64 ? PARITY : new Uint8Array(nS), best = nS <= 64 ? BEST : new Float64Array(nS);
  for (let s = 0; s < nS; s++) { parity[s] = cin[s]; best[s] = Infinity; }
  for (let n = 0; n < list.length; n++) {
    const k = list[n], o = k * 4;
    const ax = seg[o], az = seg[o + 1], bx = seg[o + 2], bz = seg[o + 3];
    // which of this cell's solids the edge bounds (few: a linear scan)
    let s = 0;
    while (ids[s] !== idx.solid[k]) s++;
    const d2 = segDistSq(x, z, ax, az, bx, bz);
    if (d2 < best[s]) best[s] = d2;
    if (crosses(cx, cz, x, z, ax, az, bx, bz)) parity[s] ^= 1;
  }
  let outside = Infinity, inside = 0;
  for (let s = 0; s < nS; s++) {
    const d = Math.sqrt(best[s]);
    if (parity[s]) inside = Math.max(inside, Math.min(d, idx.range));
    else if (d < outside) outside = d;
  }
  if (inside > 0) return -inside;
  for (let s = 0; s < nS; s++) if (parity[s]) return -0; // on the boundary of a solid it is inside
  return outside <= idx.range ? outside : Infinity;
}

/** Exact distance (m) from (x, z) to a closed polyline set (used by tests and diagnostics). */
export function ringDistance(ring: readonly Vec2[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) best = Math.min(best, segDistSq(x, z, ring[j][0], ring[j][1], ring[i][0], ring[i][1]));
  return Math.sqrt(best);
}

/** Centroid of a ring (area-weighted; the vertex mean for a degenerate ring). */
export function ringCentroid(ring: readonly Vec2[]): Vec2 {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f; cx += (ring[j][0] + ring[i][0]) * f; cz += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) {
    let sx = 0, sz = 0;
    for (const p of ring) { sx += p[0]; sz += p[1]; }
    return [sx / ring.length, sz / ring.length];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

export const dist2 = (a: Vec2, b: Vec2): number => hypot(a[0] - b[0], a[1] - b[1]);
