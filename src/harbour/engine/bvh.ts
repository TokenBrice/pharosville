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
}

export interface RayHit {
  distance: number;
  triangleIndex: number;
}

const EPS = 1e-6;
const MAX_LEAF_TRIS = 6;
const MAGIC = 0x48564250; // "PBVH"
const FORMAT_VERSION = 1;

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
  const stack: number[] = [0];

  while (stack.length > 0) {
    const idx = stack.pop()!;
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
      stack.push(node.leftOrFirst, node.leftOrFirst + 1);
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
  const offsets: Array<[number, number, number]> = [
    [0, 0, 0],
    [rx * radius, 0, rz * radius],
    [-rx * radius, 0, -rz * radius],
    [0, radius, 0],
    [0, -radius, 0],
  ];
  for (const [ox, oy, oz] of offsets) {
    const hit = raycastOcclusionBVH(bvh, ax + ox, ay + oy, az + oz, dx, dy, dz, len);
    if (hit) {
      const safe = Math.max(0, (hit.distance - radius) / len);
      if (safe < minT) minT = safe;
    }
  }
  return minT;
}

/** Compact deterministic binary encoding for offline compiler → browser asset loading. */
export function serializeOcclusionBVH(bvh: OcclusionBVH): Uint8Array {
  const nodeCount = bvh.nodes.length;
  const triCount = bvh.triangleCount;
  const headerBytes = 16;
  const nodeBytes = nodeCount * 32; // 6 float32 + 2 int32
  const triBytes = triCount * 36;   // 9 float32
  const buf = new ArrayBuffer(headerBytes + nodeBytes + triBytes);
  const view = new DataView(buf);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, FORMAT_VERSION, true);
  view.setUint32(8, nodeCount, true);
  view.setUint32(12, triCount, true);

  let off = headerBytes;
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
  new Float32Array(buf, off, triCount * 9).set(bvh.triangles);
  return new Uint8Array(buf);
}

export function deserializeOcclusionBVH(bytes: Uint8Array): OcclusionBVH {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 16 || view.getUint32(0, true) !== MAGIC || view.getUint32(4, true) !== FORMAT_VERSION) {
    throw new Error("Invalid OcclusionBVH binary header");
  }
  const nodeCount = view.getUint32(8, true);
  const triCount = view.getUint32(12, true);
  const expected = 16 + nodeCount * 32 + triCount * 36;
  if (bytes.byteLength < expected) throw new Error(`Truncated OcclusionBVH buffer (${bytes.byteLength} < ${expected})`);

  const nodes: BVHNode[] = new Array(nodeCount);
  let off = 16;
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
  const triangles = new Float32Array(triCount * 9);
  for (let i = 0; i < triCount * 9; i++) {
    triangles[i] = view.getFloat32(off + i * 4, true);
  }
  return { triangles, nodes, triangleCount: triCount };
}
