/**
 * Immutable exact triangle BVH for archipelago solid occlusion (terrain, crags, bridge piers & arch decks, roofs).
 * Shared between UI/fleet picking (allowing rays cleanly *through* open arches while blocking behind solid cliffs)
 * and CameraRig swept-sphere collision. Zero runtime Three.js dependency so offline Node compilers and Vitest
 * can construct, serialize, and test the exact same binary structure.
 */

export interface BVHNode {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
  /** Non-negative: first child node index (second child is leftOrFirst + 1). Negative: -(firstTri + 1). */
  leftOrFirst: number;
  /** 0 for internal nodes; triangle count (>0) for leaves. */
  count: number;
}

export interface OcclusionBVH {
  /** Flat triangle positions: 9 floats per triangle (ax,ay,az, bx,by,bz, cx,cy,cz). */
  readonly triangles: Float32Array;
  /** Flat node array packed as 8 floats/ints per node (6 AABB floats + leftOrFirst + count). */
  readonly nodes: readonly BVHNode[];
  readonly triangleCount: number;
  /** v2 binaries only: the quantisation frame they were decoded from (re-serialising reuses it, byte-identically). */
  readonly quantization?: QuantizationFrame;
}

/** The v2 global quantisation frame: float32 origin and float32 step per axis. */
export interface QuantizationFrame { readonly min: readonly [number, number, number]; readonly scale: readonly [number, number, number] }

export interface RayHit {
  distance: number;
  triangleIndex: number;
}

const EPS = 1e-6;
export const MAX_LEAF_TRIS = 8;
const MAGIC = 0x48564250; // "PBVH"
/** Current serialized format: 2 (quantised). `deserializeOcclusionBVH` also reads 1 (raw float32). */
export const FORMAT_VERSION = 2;

/** Build a median-split longest-axis BVH from a flat non-indexed triangle array (length = 9 * N). */
export function buildOcclusionBVH(rawTriangles: Float32Array): OcclusionBVH {
  const n = Math.floor(rawTriangles.length / 9);
  if (n === 0) return { triangles: new Float32Array(0), nodes: [], triangleCount: 0 };

  const order = new Uint32Array(n);
  const cx = new Float32Array(n);
  const cy = new Float32Array(n);
  const cz = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    order[i] = i;
    const o = i * 9;
    cx[i] = (rawTriangles[o] + rawTriangles[o + 3] + rawTriangles[o + 6]) / 3;
    cy[i] = (rawTriangles[o + 1] + rawTriangles[o + 4] + rawTriangles[o + 7]) / 3;
    cz[i] = (rawTriangles[o + 2] + rawTriangles[o + 5] + rawTriangles[o + 8]) / 3;
  }

  const nodes: BVHNode[] = [];

  const build = (start: number, count: number): number => {
    const idx = nodes.length;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = start; i < start + count; i++) {
      const o = order[i] * 9;
      for (let v = 0; v < 9; v += 3) {
        const x = rawTriangles[o + v], y = rawTriangles[o + v + 1], z = rawTriangles[o + v + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }

    const node: BVHNode = { minX, minY, minZ, maxX, maxY, maxZ, leftOrFirst: -(start + 1), count };
    nodes.push(node);
    if (count <= MAX_LEAF_TRIS) return idx;

    const ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
    const centroids = ex >= ey && ex >= ez ? cx : ey >= ez ? cy : cz;
    const slice = order.subarray(start, start + count);
    slice.sort((a, b) => centroids[a] - centroids[b]);

    const mid = count >> 1;
    if (mid <= 0 || mid >= count) return idx;

    node.count = 0;
    const leftIdx = nodes.length;
    node.leftOrFirst = leftIdx;
    // Reserve both child slots contiguously so right child === leftIdx + 1
    nodes.push(
      { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, leftOrFirst: 0, count: 0 },
      { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, leftOrFirst: 0, count: 0 },
    );
    fillSubtree(leftIdx, start, mid);
    fillSubtree(leftIdx + 1, start + mid, count - mid);
    return idx;
  };

  const fillSubtree = (slot: number, start: number, count: number): void => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = start; i < start + count; i++) {
      const o = order[i] * 9;
      for (let v = 0; v < 9; v += 3) {
        const x = rawTriangles[o + v], y = rawTriangles[o + v + 1], z = rawTriangles[o + v + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
    const node = nodes[slot];
    node.minX = minX; node.minY = minY; node.minZ = minZ;
    node.maxX = maxX; node.maxY = maxY; node.maxZ = maxZ;

    if (count <= MAX_LEAF_TRIS) {
      node.leftOrFirst = -(start + 1);
      node.count = count;
      return;
    }

    const ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
    const centroids = ex >= ey && ex >= ez ? cx : ey >= ez ? cy : cz;
    const slice = order.subarray(start, start + count);
    slice.sort((a, b) => centroids[a] - centroids[b]);

    const mid = count >> 1;
    node.count = 0;
    const leftIdx = nodes.length;
    node.leftOrFirst = leftIdx;
    nodes.push(
      { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, leftOrFirst: 0, count: 0 },
      { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, leftOrFirst: 0, count: 0 },
    );
    fillSubtree(leftIdx, start, mid);
    fillSubtree(leftIdx + 1, start + mid, count - mid);
  };

  build(0, n);

  const reordered = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const src = order[i] * 9;
    const dst = i * 9;
    for (let k = 0; k < 9; k++) reordered[dst + k] = rawTriangles[src + k];
  }
  return { triangles: reordered, nodes, triangleCount: n };
}

function rayHitsAabb(
  ox: number, oy: number, oz: number,
  invX: number, invY: number, invZ: number,
  n: BVHNode,
  maxDist: number,
): boolean {
  const tx1 = (n.minX - ox) * invX, tx2 = (n.maxX - ox) * invX;
  let tmin = tx1 < tx2 ? tx1 : tx2;
  let tmax = tx1 > tx2 ? tx1 : tx2;

  const ty1 = (n.minY - oy) * invY, ty2 = (n.maxY - oy) * invY;
  const tyMin = ty1 < ty2 ? ty1 : ty2;
  const tyMax = ty1 > ty2 ? ty1 : ty2;
  if (tyMin > tmin) tmin = tyMin;
  if (tyMax < tmax) tmax = tyMax;

  const tz1 = (n.minZ - oz) * invZ, tz2 = (n.maxZ - oz) * invZ;
  const tzMin = tz1 < tz2 ? tz1 : tz2;
  const tzMax = tz1 > tz2 ? tz1 : tz2;
  if (tzMin > tmin) tmin = tzMin;
  if (tzMax < tmax) tmax = tzMax;

  return tmax >= Math.max(0, tmin) && tmin <= maxDist;
}

/** Möller–Trumbore double-sided triangle intersection; returns hit distance or -1. */
function rayHitsTriangle(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  tris: Float32Array,
  triIndex: number,
  maxDist: number,
): number {
  const o = triIndex * 9;
  const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
  const e1x = tris[o + 3] - ax, e1y = tris[o + 4] - ay, e1z = tris[o + 5] - az;
  const e2x = tris[o + 6] - ax, e2y = tris[o + 7] - ay, e2z = tris[o + 8] - az;

  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < EPS) return -1;
  const invDet = 1 / det;

  const tx = ox - ax, ty = oy - ay, tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -EPS || u > 1 + EPS) return -1;

  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -EPS || u + v > 1 + EPS) return -1;

  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > EPS && t <= maxDist ? t : -1;
}

// Reused traversal stacks and swept-sphere offsets: camera collision runs these hundreds of times per frame.
let rayStack: Int32Array = new Int32Array(64);
let sphereStack: Int32Array = new Int32Array(64);
const sweepOffsets = new Float64Array(15);

function growStack(current: Int32Array, needed: number): Int32Array {
  let cap = current.length;
  while (cap < needed) cap *= 2;
  const next = new Int32Array(cap);
  next.set(current);
  return next;
}

/**
 * Closest solid hit along unit ray `(ox,oy,oz) + t*(dx,dy,dz)` within `maxDist`.
 * Returns null if unobstructed (e.g. passing cleanly beneath an arch span).
 */
export function raycastOcclusionBVH(
  bvh: OcclusionBVH,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  maxDist: number,
): RayHit | null {
  if (!bvh.nodes.length || maxDist <= 0) return null;
  const invX = Math.abs(dx) > EPS ? 1 / dx : 1e30;
  const invY = Math.abs(dy) > EPS ? 1 / dy : 1e30;
  const invZ = Math.abs(dz) > EPS ? 1 / dz : 1e30;

  let bestDist = maxDist;
  let bestTri = -1;
  let top = 0;
  rayStack[top++] = 0;

  while (top > 0) {
    const idx = rayStack[--top]!;
    const node = bvh.nodes[idx];
    if (!rayHitsAabb(ox, oy, oz, invX, invY, invZ, node, bestDist)) continue;
    if (node.count > 0) {
      const first = -(node.leftOrFirst + 1);
      for (let i = 0; i < node.count; i++) {
        const hit = rayHitsTriangle(ox, oy, oz, dx, dy, dz, bvh.triangles, first + i, bestDist);
        if (hit >= 0 && hit < bestDist) {
          bestDist = hit;
          bestTri = first + i;
        }
      }
    } else {
      if (top + 2 > rayStack.length) rayStack = growStack(rayStack, top + 2);
      rayStack[top++] = node.leftOrFirst;
      rayStack[top++] = node.leftOrFirst + 1;
    }
  }
  return bestTri >= 0 ? { distance: bestDist, triangleIndex: bestTri } : null;
}

/**
 * Segment occlusion helper: true when any solid triangle blocks the segment A→B before `length - tolerance`.
 * Default 5 cm tolerance matches `MASTER_PLAN.md` §5.3 picking rules.
 */
export function segmentOccludedByBVH(
  bvh: OcclusionBVH,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  tolerance = 0.05,
): boolean {
  const vx = bx - ax, vy = by - ay, vz = bz - az;
  const len = Math.hypot(vx, vy, vz);
  if (len <= tolerance) return false;
  const inv = 1 / len;
  return raycastOcclusionBVH(bvh, ax, ay, az, vx * inv, vy * inv, vz * inv, len - tolerance) !== null;
}

/**
 * Conservative swept-sphere clearance along camera arm target→eye: returns earliest safe fraction [0..1]
 * using 5 offset rays (center + ±radius vertical/lateral).
 */
export function sweepSphereOcclusionBVH(
  bvh: OcclusionBVH,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  radius: number,
): number {
  const vx = bx - ax, vy = by - ay, vz = bz - az;
  const len = Math.hypot(vx, vy, vz);
  if (len <= EPS || !bvh.nodes.length) return 1;
  const dx = vx / len, dy = vy / len, dz = vz / len;
  // Lateral perpendicular in XZ
  const hLen = Math.hypot(dx, dz);
  const rx = hLen > EPS ? -dz / hLen : 1;
  const rz = hLen > EPS ? dx / hLen : 0;

  let minT = 1;
  const off = sweepOffsets;
  off[0] = 0; off[1] = 0; off[2] = 0;
  off[3] = rx * radius; off[4] = 0; off[5] = rz * radius;
  off[6] = -rx * radius; off[7] = 0; off[8] = -rz * radius;
  off[9] = 0; off[10] = radius; off[11] = 0;
  off[12] = 0; off[13] = -radius; off[14] = 0;
  for (let k = 0; k < 5; k++) {
    const o = k * 3;
    const hit = raycastOcclusionBVH(bvh, ax + off[o]!, ay + off[o + 1]!, az + off[o + 2]!, dx, dy, dz, len);
    if (hit) {
      const safe = Math.max(0, (hit.distance - radius) / len);
      if (safe < minT) minT = safe;
    }
  }
  return minT;
}

/** Squared distance from point P to triangle ABC (Ericson, Real-Time Collision Detection §5.1.5). */
function sqDistPointTriangle(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = apx - v * abx, dy = apy - v * aby, dz = apz - v * abz;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = apx - w * acx, dy = apy - w * acy, dz = apz - w * acz;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const dx = bpx - w * (cx - bx), dy = bpy - w * (cy - by), dz = bpz - w * (cz - bz);
    return dx * dx + dy * dy + dz * dz;
  }

  const sum = va + vb + vc;
  if (sum <= 0) return apx * apx + apy * apy + apz * apz;
  const denom = 1 / sum;
  const v = vb * denom, w = vc * denom;
  const dx = apx - abx * v - acx * w, dy = apy - aby * v - acy * w, dz = apz - abz * v - acz * w;
  return dx * dx + dy * dy + dz * dz;
}

function sphereHitsAabb(cx: number, cy: number, cz: number, r2: number, node: BVHNode): boolean {
  let d2 = 0;
  if (cx < node.minX) { const t = node.minX - cx; d2 += t * t; } else if (cx > node.maxX) { const t = cx - node.maxX; d2 += t * t; }
  if (cy < node.minY) { const t = node.minY - cy; d2 += t * t; } else if (cy > node.maxY) { const t = cy - node.maxY; d2 += t * t; }
  if (cz < node.minZ) { const t = node.minZ - cz; d2 += t * t; } else if (cz > node.maxZ) { const t = cz - node.maxZ; d2 += t * t; }
  return d2 <= r2;
}

/** True when any solid triangle in the BVH comes within `radius` metres of `(cx, cy, cz)`. */
export function sphereIntersectsOcclusionBVH(
  bvh: OcclusionBVH,
  cx: number, cy: number, cz: number,
  radius: number,
): boolean {
  if (!bvh.nodes.length || !(radius >= 0)) return false;
  const r2 = radius * radius;
  const tris = bvh.triangles;
  let top = 0;
  sphereStack[top++] = 0;
  while (top > 0) {
    const node = bvh.nodes[sphereStack[--top]!];
    if (!sphereHitsAabb(cx, cy, cz, r2, node)) continue;
    if (node.count > 0) {
      const first = -(node.leftOrFirst + 1);
      for (let i = 0; i < node.count; i++) {
        const o = (first + i) * 9;
        if (sqDistPointTriangle(
          cx, cy, cz,
          tris[o], tris[o + 1], tris[o + 2],
          tris[o + 3], tris[o + 4], tris[o + 5],
          tris[o + 6], tris[o + 7], tris[o + 8],
        ) <= r2) return true;
      }
    } else {
      if (top + 2 > sphereStack.length) sphereStack = growStack(sphereStack, top + 2);
      sphereStack[top++] = node.leftOrFirst;
      sphereStack[top++] = node.leftOrFirst + 1;
    }
  }
  return false;
}

/**
 * Returns the roof Y above `(x, y, z)` when the point lies inside a closed outward-wound solid shell
 * (closest upward ray hit is an upward-facing roof triangle seen from beneath), or null in open air
 * (including cleanly beneath an arch soffit whose outward normal faces downward).
 */
export function pointInsideOcclusionBVH(
  bvh: OcclusionBVH,
  x: number, y: number, z: number,
  maxHeight = 250,
): number | null {
  const hit = raycastOcclusionBVH(bvh, x, y, z, 0, 1, 0, maxHeight);
  if (!hit) return null;
  const o = hit.triangleIndex * 9, t = bvh.triangles;
  const e1x = t[o + 3] - t[o], e1y = t[o + 4] - t[o + 1], e1z = t[o + 5] - t[o + 2];
  const e2x = t[o + 6] - t[o], e2y = t[o + 7] - t[o + 1], e2z = t[o + 8] - t[o + 2];
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  return len > EPS && ny > len * 0.01 ? y + hit.distance : null;
}

/** Binary header bytes of format v1 (magic, version, nodeCount, triCount). */
const V1_HEADER = 16;
/** v2 header: v1's 16 bytes + the global quantisation frame (minX, minY, minZ, scaleX, scaleY, scaleZ as float32). */
export const BVH_V2_HEADER_BYTES = 40;
/** v2 node: 3x u16 floored min, 3x u16 ceiled max, i32 leftOrFirst, u16 count, u16 pad. */
export const BVH_V2_NODE_BYTES = 20;
/** v2 triangle: 9x u16 positions rounded inside the global frame. */
export const BVH_V2_TRI_BYTES = 18;
const Q = 65535;

/**
 * The v2 quantisation frame: a float32 origin at or below every coordinate and a float32 step per axis such that
 * origin + 65535 * step reaches every coordinate (so floor / ceil / round in [0, 65535] never clamp a real value).
 * A zero span keeps a tiny positive step.
 */
export function quantizationFrame(bvh: OcclusionBVH): QuantizationFrame {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const t = bvh.triangles;
  for (let i = 0; i < bvh.triangleCount * 9; i++) {
    const a = i % 3, v = t[i];
    if (v < lo[a]) lo[a] = v;
    if (v > hi[a]) hi[a] = v;
  }
  for (const n of bvh.nodes) {
    lo[0] = Math.min(lo[0], n.minX); lo[1] = Math.min(lo[1], n.minY); lo[2] = Math.min(lo[2], n.minZ);
    hi[0] = Math.max(hi[0], n.maxX); hi[1] = Math.max(hi[1], n.maxY); hi[2] = Math.max(hi[2], n.maxZ);
  }
  const min: [number, number, number] = [0, 0, 0], scale: [number, number, number] = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    if (!Number.isFinite(lo[a])) { lo[a] = 0; hi[a] = 0; }
    // float32 origin at or below the true minimum
    let o = Math.fround(lo[a]);
    while (o > lo[a]) o = Math.fround(o - Math.max(Math.abs(o) * 1.2e-7, 1e-30));
    const span = Math.max(hi[a] - o, 1e-6);
    let s = Math.fround(span / Q);
    while (o + Q * s < hi[a]) s = Math.fround(s * (1 + 1.2e-7) + 1e-30);
    min[a] = o;
    scale[a] = s;
  }
  return { min, scale };
}

/**
 * Compact deterministic binary encoding for offline compiler → browser asset loading.
 *
 * Version 2 (default, ~48% smaller than v1): a 40-byte header carries a global float32 frame (origin + step per axis);
 * node AABBs are u16 floored (min) / ceiled (max) inside it from the UNSNAPPED source bounds: a min takes the highest
 * grid line whose float32 decode is still <= the source value, a max the lowest whose decode is >= it, so every decoded
 * box contains its exact source box (no inward shrink, not even sub-millimetre) and its decoded triangles, and raycasts
 * never false-miss; triangle corners are u16 rounded (<= half a step: ~1.2 cm XZ over a 1.5 km world). A decoded line
 * is its own floor and ceiling, so a decoded v2 BVH (which carries its frame) re-serialises to its source bytes exactly.
 * `version: 1` keeps the raw float32 layout (16-byte header, 32-byte nodes, 36-byte triangles).
 */
export function serializeOcclusionBVH(bvh: OcclusionBVH, version: 1 | 2 = 2): Uint8Array {
  const nodeCount = bvh.nodes.length;
  const triCount = bvh.triangleCount;
  if (version === 1) {
    const buf = new ArrayBuffer(V1_HEADER + nodeCount * 32 + triCount * 36);
    const view = new DataView(buf);
    view.setUint32(0, MAGIC, true);
    view.setUint32(4, 1, true);
    view.setUint32(8, nodeCount, true);
    view.setUint32(12, triCount, true);
    let off = V1_HEADER;
    for (const n of bvh.nodes) {
      view.setFloat32(off, n.minX, true);
      view.setFloat32(off + 4, n.minY, true);
      view.setFloat32(off + 8, n.minZ, true);
      view.setFloat32(off + 12, n.maxX, true);
      view.setFloat32(off + 16, n.maxY, true);
      view.setFloat32(off + 20, n.maxZ, true);
      view.setInt32(off + 24, n.leftOrFirst, true);
      view.setInt32(off + 28, n.count, true);
      off += 32;
    }
    const tris = new DataView(buf, off, triCount * 36);
    for (let i = 0; i < triCount * 9; i++) tris.setFloat32(i * 4, bvh.triangles[i], true);
    return new Uint8Array(buf);
  }

  const { min, scale } = bvh.quantization ?? quantizationFrame(bvh);
  const buf = new ArrayBuffer(BVH_V2_HEADER_BYTES + nodeCount * BVH_V2_NODE_BYTES + triCount * BVH_V2_TRI_BYTES);
  const view = new DataView(buf);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, FORMAT_VERSION, true);
  view.setUint32(8, nodeCount, true);
  view.setUint32(12, triCount, true);
  for (let a = 0; a < 3; a++) {
    view.setFloat32(16 + a * 4, min[a], true);
    view.setFloat32(28 + a * 4, scale[a], true);
  }
  const clampQ = (q: number) => (q < 0 ? 0 : q > Q ? Q : q);
  // decoded grid line q on axis a, exactly as deserializeOcclusionBVH reads it back
  const line = (q: number, a: number) => Math.fround(min[a] + q * scale[a]);
  // floor / ceil in decoded space: the highest line at or below v, the lowest at or above it (lines are strictly
  // increasing in q, so these are unique; a value already on a line maps to that line, keeping re-emission exact).
  // Triangles round to the nearest line, which (by monotonicity) always lies between their boxes' floor and ceiling.
  const lo = (v: number, a: number) => {
    let q = clampQ(Math.floor((v - min[a]) / scale[a]));
    while (q < Q && line(q + 1, a) <= v) q++;
    while (q > 0 && line(q, a) > v) q--;
    return q;
  };
  const hi = (v: number, a: number) => {
    let q = clampQ(Math.ceil((v - min[a]) / scale[a]));
    while (q > 0 && line(q - 1, a) >= v) q--;
    while (q < Q && line(q, a) < v) q++;
    return q;
  };
  const near = (v: number, a: number) => clampQ(Math.round((v - min[a]) / scale[a]));
  let off = BVH_V2_HEADER_BYTES;
  for (const n of bvh.nodes) {
    if (n.count < 0 || n.count > 0xffff) throw new Error(`OcclusionBVH v2 leaf count out of range: ${n.count}`);
    view.setUint16(off, lo(n.minX, 0), true);
    view.setUint16(off + 2, lo(n.minY, 1), true);
    view.setUint16(off + 4, lo(n.minZ, 2), true);
    view.setUint16(off + 6, hi(n.maxX, 0), true);
    view.setUint16(off + 8, hi(n.maxY, 1), true);
    view.setUint16(off + 10, hi(n.maxZ, 2), true);
    view.setInt32(off + 12, n.leftOrFirst, true);
    view.setUint16(off + 16, n.count, true);
    view.setUint16(off + 18, 0, true);
    off += BVH_V2_NODE_BYTES;
  }
  const t = bvh.triangles;
  for (let i = 0; i < triCount * 9; i++) view.setUint16(off + i * 2, near(t[i], i % 3), true);
  return new Uint8Array(buf);
}

/** Decodes format v1 (raw float32) and v2 (quantised) into the same in-memory structure. */
export function deserializeOcclusionBVH(bytes: Uint8Array): OcclusionBVH {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < V1_HEADER || view.getUint32(0, true) !== MAGIC) throw new Error("Invalid OcclusionBVH binary header");
  const version = view.getUint32(4, true);
  if (version !== 1 && version !== 2) throw new Error("Invalid OcclusionBVH binary header");
  const nodeCount = view.getUint32(8, true);
  const triCount = view.getUint32(12, true);
  const v2 = version === 2;
  const header = v2 ? BVH_V2_HEADER_BYTES : V1_HEADER;
  const expected = header + nodeCount * (v2 ? BVH_V2_NODE_BYTES : 32) + triCount * (v2 ? BVH_V2_TRI_BYTES : 36);
  if (bytes.byteLength < expected) throw new Error(`Truncated OcclusionBVH buffer (${bytes.byteLength} < ${expected})`);

  const nodes: BVHNode[] = new Array(nodeCount);
  const triangles = new Float32Array(triCount * 9);
  let off = header;
  if (!v2) {
    for (let i = 0; i < nodeCount; i++) {
      nodes[i] = {
        minX: view.getFloat32(off, true),
        minY: view.getFloat32(off + 4, true),
        minZ: view.getFloat32(off + 8, true),
        maxX: view.getFloat32(off + 12, true),
        maxY: view.getFloat32(off + 16, true),
        maxZ: view.getFloat32(off + 20, true),
        leftOrFirst: view.getInt32(off + 24, true),
        count: view.getInt32(off + 28, true),
      };
      off += 32;
    }
    for (let i = 0; i < triCount * 9; i++) triangles[i] = view.getFloat32(off + i * 4, true);
    validateOcclusionBVH(nodes, triangles, triCount);
    return { triangles, nodes, triangleCount: triCount };
  }

  const mx = view.getFloat32(16, true), my = view.getFloat32(20, true), mz = view.getFloat32(24, true);
  const sx = view.getFloat32(28, true), sy = view.getFloat32(32, true), sz = view.getFloat32(36, true);
  for (const o of [mx, my, mz]) if (!Number.isFinite(o)) throw new Error("Invalid OcclusionBVH v2 frame origin");
  for (const st of [sx, sy, sz]) if (!Number.isFinite(st) || !(st > 0)) throw new Error("Invalid OcclusionBVH v2 frame step");
  // Node bounds and triangle corners decode through the same float32 rounding, so floor <= round <= ceil survives
  // decoding and every box still contains its triangles exactly.
  const f = Math.fround;
  for (let i = 0; i < nodeCount; i++) {
    nodes[i] = {
      minX: f(mx + view.getUint16(off, true) * sx),
      minY: f(my + view.getUint16(off + 2, true) * sy),
      minZ: f(mz + view.getUint16(off + 4, true) * sz),
      maxX: f(mx + view.getUint16(off + 6, true) * sx),
      maxY: f(my + view.getUint16(off + 8, true) * sy),
      maxZ: f(mz + view.getUint16(off + 10, true) * sz),
      leftOrFirst: view.getInt32(off + 12, true),
      count: view.getUint16(off + 16, true),
    };
    off += BVH_V2_NODE_BYTES;
  }
  for (let i = 0; i < triCount * 9; i += 3) {
    const o = off + i * 2;
    triangles[i] = mx + view.getUint16(o, true) * sx;
    triangles[i + 1] = my + view.getUint16(o + 2, true) * sy;
    triangles[i + 2] = mz + view.getUint16(o + 4, true) * sz;
  }
  validateOcclusionBVH(nodes, triangles, triCount);
  return { triangles, nodes, triangleCount: triCount, quantization: { min: [mx, my, mz], scale: [sx, sy, sz] } };
}

/**
 * Rejects a decoded BVH whose traversal could misbehave: non-finite or inverted boxes, non-finite triangle corners,
 * internal nodes whose child pair runs past the node array (or points back at the root), leaf triangle ranges past the
 * triangle array, and any topology other than a tree (a node reached twice, i.e. a cycle or a shared child, or a node
 * never reached from the root). Throws; never returns a structure the raycasts could loop on or read past.
 */
function validateOcclusionBVH(nodes: readonly BVHNode[], triangles: Float32Array, triCount: number): void {
  const nodeCount = nodes.length;
  for (let i = 0; i < triangles.length; i++) {
    if (!Number.isFinite(triangles[i])) throw new Error(`Invalid OcclusionBVH triangle corner (triangle ${Math.floor(i / 9)})`);
  }
  if (nodeCount === 0) {
    if (triCount !== 0) throw new Error("Invalid OcclusionBVH: triangles without nodes");
    return;
  }
  for (let i = 0; i < nodeCount; i++) {
    const n = nodes[i];
    const b = [n.minX, n.minY, n.minZ, n.maxX, n.maxY, n.maxZ];
    if (!b.every(Number.isFinite) || n.minX > n.maxX || n.minY > n.maxY || n.minZ > n.maxZ) {
      throw new Error(`Invalid OcclusionBVH node ${i}: non-finite or inverted box`);
    }
    if (!Number.isInteger(n.count) || !Number.isInteger(n.leftOrFirst) || n.count < 0) throw new Error(`Invalid OcclusionBVH node ${i}: count`);
    if (n.count > 0) {
      const first = -(n.leftOrFirst + 1);
      if (n.leftOrFirst >= 0 || first + n.count > triCount) throw new Error(`Invalid OcclusionBVH leaf ${i}: triangle range`);
    } else if (n.leftOrFirst < 1 || n.leftOrFirst + 1 >= nodeCount) {
      throw new Error(`Invalid OcclusionBVH node ${i}: child pair out of range`);
    }
  }
  // single-parent, acyclic, fully reachable from the root
  const seen = new Uint8Array(nodeCount);
  const stack = [0];
  let reached = 0;
  while (stack.length > 0) {
    const i = stack.pop()!;
    if (seen[i]) throw new Error(`Invalid OcclusionBVH topology: node ${i} reached twice`);
    seen[i] = 1;
    reached++;
    const n = nodes[i];
    if (n.count === 0) stack.push(n.leftOrFirst, n.leftOrFirst + 1);
  }
  if (reached !== nodeCount) throw new Error(`Invalid OcclusionBVH topology: ${nodeCount - reached} unreachable node(s)`);
}
