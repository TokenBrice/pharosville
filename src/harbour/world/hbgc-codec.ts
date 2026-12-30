/**
 * `HBGC` ground-cover codec: the wire constants and decoder shared by the runtime (groundcover-system.ts) and the
 * offline archipelago compiler (scripts/harbour/archipelago). The compiler hashes every file it imports into the
 * published world manifest, so this module must stay a leaf: no Three.js and no runtime system imports.
 *
 * Binary format `HBGC` v1 (little-endian, glTF Y-up coordinates):
 * - Header (32 B):
 *     magic "HBGC" (4 B) | version u16 (1) | archetypeCount u16 (7)
 *     minX, minY, minZ, scaleX, scaleY, scaleZ (6 × f32 = 24 B)
 * - Archetype table (7 × 4 × u16 = 56 B):
 *     cumulative anchor counts [cumRescue, cumLow, cumMedium, cumHigh] per archetype
 * - Per-archetype Morton-sorted planar SoA streams (12 B/anchor):
 *     dx_lo, dx_hi, dz_lo, dz_hi, dy_lo, dy_hi (delta-coded u16)
 *     rgb565_lo, rgb565_hi                     (delta-coded u16 linear terrain RGB565)
 *     nx, nz                                   (delta-coded i8 mod 256, glTF Y-up normal)
 *     props_lo, props_hi                       (u16: yaw 6b | scale 4b | variant 4b | clusterCount 2b)
 */

/** Archetypes in wire order (the index is the archetype id). */
export const GROUNDCOVER_ARCHETYPES = [
  "grass",
  "understory",
  "maquis",
  "flowers",
  "rocks",
  "coastal",
  "urban",
] as const;

export type GroundCoverArchetype = (typeof GROUNDCOVER_ARCHETYPES)[number];
export const ARCHETYPE_COUNT = GROUNDCOVER_ARCHETYPES.length;

export const HBGC_MAGIC = "HBGC";
export const HBGC_VERSION = 1;
export const HBGC_HEADER_BYTES = 32;
export const HBGC_MIN_SCALE = 0.65;
export const HBGC_MAX_SCALE = 1.45;

/** Progressive importance stratum index: 0=rescue, 1=low, 2=medium, 3=high. */
export type StratumBand = 0 | 1 | 2 | 3;

export interface GroundCoverBounds {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
}

export interface GroundCoverAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Linear terrain RGB sampled beneath the anchor (0..1 each). */
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** Terrain surface normal in glTF Y-up space (`ny >= 0`). */
  readonly nx: number;
  readonly nz: number;
  /** Yaw in radians [0, 2*PI). */
  readonly yaw: number;
  /** Uniform scale multiplier in [0.65, 1.45]. */
  readonly scale: number;
  /** Variant index 0..15. */
  readonly variant: number;
  /** Micro-cluster sub-instance count: 1, 2, or 3. */
  readonly clusterCount: 1 | 2 | 3;
  /** Importance stratum band 0=rescue, 1=low, 2=medium, 3=high. */
  readonly stratum: StratumBand;
}

export interface DecodedArchetypeInstances {
  readonly archetype: GroundCoverArchetype;
  readonly archetypeIndex: number;
  readonly anchorCount: number;
  readonly instanceCount: number;
  /** Exact cumulative expanded instance counts for `[rescue, low, medium, high]`. */
  readonly stratumPrefix: readonly [number, number, number, number];
  /** Packed `vec4(x, y, z, yaw)` float32 (16 B/inst). */
  readonly aInstPos: Float32Array;
  /** Packed `vec4(r, g, b, scaleNorm)` u8norm (4 B/inst). */
  readonly aInstGround: Uint8Array;
  /** Packed `vec4(normX, normZ, variantNorm, archAndPhase)` u8norm (4 B/inst). */
  readonly aInstMeta: Uint8Array;
}

export interface DecodedGroundCover {
  readonly version: number;
  readonly bounds: GroundCoverBounds;
  readonly totalAnchors: number;
  readonly totalInstances: number;
  readonly archetypes: readonly DecodedArchetypeInstances[];
}

/** Tangent-plane micro-cluster expansion radius (metres) per archetype index 0..6. */
export const CLUSTER_RADIUS: readonly number[] = [0.55, 0.72, 0.82, 0.48, 0.75, 0.65, 0.45];

/** Deterministic integer hash (0..0xffffffff) for reproducible tangent-plane cluster expansion. */
function hashU32(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1442695041)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function zigzagDecode16(zz: number): number {
  return (zz >>> 1) ^ -(zz & 1);
}

function zigzagDecode8(zz: number): number {
  return (zz >>> 1) ^ -(zz & 1);
}

function packScaleNorm(scale: number): number {
  return Math.max(0, Math.min(255, Math.round(((scale - 0.4) / 1.2) * 255)));
}

/**
 * Decode an `HBGC` v1 binary buffer and expand multi-instance clusters (`clusterCount ∈ {2, 3}`)
 * deterministically inside each anchor's local tangent plane `(T, B)` into 24 B/inst typed arrays.
 */
export function decodeGroundCover(buf: ArrayBuffer, exclude?: (x: number, z: number) => boolean): DecodedGroundCover {
  if (buf.byteLength < HBGC_HEADER_BYTES) {
    throw new Error(`HBGC buffer too short (${buf.byteLength} B)`);
  }
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== HBGC_MAGIC) {
    throw new Error(`Invalid HBGC magic: "${magic}"`);
  }
  const version = view.getUint16(4, true);
  if (version !== HBGC_VERSION) {
    throw new Error(`Unsupported HBGC version: ${version}`);
  }
  const archetypeCount = view.getUint16(6, true);
  if (archetypeCount !== ARCHETYPE_COUNT) {
    throw new Error(`Unexpected HBGC archetypeCount: ${archetypeCount} (expected ${ARCHETYPE_COUNT})`);
  }

  const bounds: GroundCoverBounds = {
    minX: view.getFloat32(8, true),
    minY: view.getFloat32(12, true),
    minZ: view.getFloat32(16, true),
    scaleX: view.getFloat32(20, true),
    scaleY: view.getFloat32(24, true),
    scaleZ: view.getFloat32(28, true),
  };

  const tableBytes = archetypeCount * 4 * 2;
  if (buf.byteLength < HBGC_HEADER_BYTES + tableBytes) {
    throw new Error("HBGC buffer truncated in archetype table");
  }

  const cumCounts: Array<[number, number, number, number]> = [];
  let off = HBGC_HEADER_BYTES;
  let totalAnchors = 0;
  for (let ai = 0; ai < archetypeCount; ai++) {
    const c0 = view.getUint16(off, true);
    const c1 = view.getUint16(off + 2, true);
    const c2 = view.getUint16(off + 4, true);
    const c3 = view.getUint16(off + 6, true);
    off += 8;
    if (!(c0 <= c1 && c1 <= c2 && c2 <= c3)) {
      throw new Error(`Non-monotonic HBGC strata for archetype ${ai}: [${c0}, ${c1}, ${c2}, ${c3}]`);
    }
    cumCounts.push([c0, c1, c2, c3]);
    totalAnchors += c3;
  }

  const expectedBytes = HBGC_HEADER_BYTES + tableBytes + totalAnchors * 12;
  if (buf.byteLength < expectedBytes) {
    throw new Error(`HBGC buffer truncated: got ${buf.byteLength} B, need ${expectedBytes} B`);
  }

  const inv65535 = 1 / 65535;
  const archetypes: DecodedArchetypeInstances[] = [];
  let totalInstances = 0;

  for (let ai = 0; ai < archetypeCount; ai++) {
    const [c0, c1, c2, c3] = cumCounts[ai];
    const n = c3;
    if (n === 0) {
      archetypes.push({
        archetype: GROUNDCOVER_ARCHETYPES[ai],
        archetypeIndex: ai,
        anchorCount: 0,
        instanceCount: 0,
        stratumPrefix: [0, 0, 0, 0],
        aInstPos: new Float32Array(0),
        aInstGround: new Uint8Array(0),
        aInstMeta: new Uint8Array(0),
      });
      continue;
    }

    const dxLo = bytes.subarray(off, off + n); off += n;
    const dxHi = bytes.subarray(off, off + n); off += n;
    const dzLo = bytes.subarray(off, off + n); off += n;
    const dzHi = bytes.subarray(off, off + n); off += n;
    const dyLo = bytes.subarray(off, off + n); off += n;
    const dyHi = bytes.subarray(off, off + n); off += n;
    const rgbLo = bytes.subarray(off, off + n); off += n;
    const rgbHi = bytes.subarray(off, off + n); off += n;
    const nxS = bytes.subarray(off, off + n); off += n;
    const nzS = bytes.subarray(off, off + n); off += n;
    const prLo = bytes.subarray(off, off + n); off += n;
    const prHi = bytes.subarray(off, off + n); off += n;

    // Allocate once, then compact kept anchors in progressive order as the deltas are decoded.
    let instTotal = 0;
    for (let i = 0; i < n; i++) {
      const clCode = (prHi[i] >>> 6) & 0x03;
      const cl = clCode < 1 ? 1 : clCode > 3 ? 3 : clCode;
      instTotal += cl;
    }

    const aInstPos = new Float32Array(instTotal * 4);
    const aInstGround = new Uint8Array(instTotal * 4);
    const aInstMeta = new Uint8Array(instTotal * 4);

    // Pass 2: decode deltas and expand clusters in each anchor's local tangent plane (T, B)
    let qx = 0, qz = 0, qy = 0, rgb565 = 0, nxAcc = 0, nzAcc = 0;
    let outIdx = 0, kept = 0;
    const stratumPrefix: [number, number, number, number] = [0, 0, 0, 0];
    const clusterRad = CLUSTER_RADIUS[ai] ?? 0.55;
    const archBits = (ai & 0x07) << 5;

    for (let i = 0; i < n; i++) {
      qx = (qx + zigzagDecode16(dxLo[i] | (dxHi[i] << 8))) & 0xffff;
      qz = (qz + zigzagDecode16(dzLo[i] | (dzHi[i] << 8))) & 0xffff;
      qy = (qy + zigzagDecode16(dyLo[i] | (dyHi[i] << 8))) & 0xffff;
      rgb565 = (rgb565 + zigzagDecode16(rgbLo[i] | (rgbHi[i] << 8))) & 0xffff;
      nxAcc = (nxAcc + zigzagDecode8(nxS[i])) & 0xff;
      nzAcc = (nzAcc + zigzagDecode8(nzS[i])) & 0xff;

      const props = prLo[i] | (prHi[i] << 8);
      const yaw0 = ((props & 0x3f) / 64) * Math.PI * 2;
      const scale0 = HBGC_MIN_SCALE + (((props >>> 6) & 0x0f) / 15) * (HBGC_MAX_SCALE - HBGC_MIN_SCALE);
      const var0 = (props >>> 10) & 0x0f;
      const clCode = (props >>> 14) & 0x03;
      const cl = clCode < 1 ? 1 : clCode > 3 ? 3 : clCode;

      const ax = bounds.minX + qx * inv65535 * bounds.scaleX;
      const ay = bounds.minY + qy * inv65535 * bounds.scaleY;
      const az = bounds.minZ + qz * inv65535 * bounds.scaleZ;
      if (exclude?.(ax, az)) continue;
      kept++;

      const nxSigned = nxAcc >= 128 ? nxAcc - 256 : nxAcc;
      const nzSigned = nzAcc >= 128 ? nzAcc - 256 : nzAcc;
      let nx = Math.max(-1, Math.min(1, nxSigned / 127));
      let nz = Math.max(-1, Math.min(1, nzSigned / 127));
      const xz2 = nx * nx + nz * nz;
      if (xz2 > 0.995) {
        const inv = Math.sqrt(0.995 / xz2);
        nx *= inv;
        nz *= inv;
      }
      const ny = Math.sqrt(Math.max(0, 1 - nx * nx - nz * nz));

      const r8 = Math.round((((rgb565 >>> 11) & 31) * 255) / 31);
      const g8 = Math.round((((rgb565 >>> 5) & 63) * 255) / 63);
      const b8 = Math.round(((rgb565 & 31) * 255) / 31);
      const nxU8 = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      const nzU8 = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));

      // Orthonormal tangent basis (T, B) perpendicular to N = (nx, ny, nz)
      // For near-flat terrain N ≈ (0, 1, 0), T ≈ (1, 0, 0), B ≈ (0, 0, -1).
      let tx: number, ty: number, tz: number;
      const tLen = Math.hypot(ny, nx);
      if (tLen > 1e-4) {
        tx = ny / tLen;
        ty = -nx / tLen;
        tz = 0;
      } else {
        tx = 1;
        ty = 0;
        tz = 0;
      }
      // B = N × T (guaranteed unit length & perpendicular to both N and T)
      const bx = ny * tz - nz * ty;
      const by = nz * tx - nx * tz;
      const bz = nx * ty - ny * tx;

      for (let k = 0; k < cl; k++) {
        const h = hashU32(ai * 100003 + i, k + 1, qx ^ (qz << 16));
        let px = ax, py = ay, pz = az;
        let yaw = yaw0;
        let sc = scale0;
        let variant = var0;

        if (k > 0) {
          const u0 = (h & 0xffff) / 65536;
          const u1 = ((h >>> 16) & 0xff) / 256;
          const u2 = ((h >>> 24) & 0xff) / 256;
          const theta = yaw0 + (k * Math.PI * 2) / cl + (u0 - 0.5) * 0.9;
          const rad = clusterRad * scale0 * (0.62 + 0.38 * u1);
          const ox = Math.cos(theta) * rad;
          const oz = Math.sin(theta) * rad;
          px = ax + tx * ox + bx * oz;
          py = ay + ty * ox + by * oz;
          pz = az + tz * ox + bz * oz;
          sc = Math.max(0.55, Math.min(1.45, scale0 * (0.72 + 0.24 * u2)));
          yaw = (yaw0 + 2.3999632 * k + (u0 - 0.5) * 1.1) % (Math.PI * 2);
          if (yaw < 0) yaw += Math.PI * 2;
          variant = (var0 + k * 5) & 0x0f;
        }

        const p4 = outIdx * 4;
        aInstPos[p4] = px;
        aInstPos[p4 + 1] = py;
        aInstPos[p4 + 2] = pz;
        aInstPos[p4 + 3] = yaw;

        aInstGround[p4] = r8;
        aInstGround[p4 + 1] = g8;
        aInstGround[p4 + 2] = b8;
        aInstGround[p4 + 3] = packScaleNorm(sc);

        aInstMeta[p4] = nxU8;
        aInstMeta[p4 + 1] = nzU8;
        aInstMeta[p4 + 2] = Math.round((variant / 15) * 255);
        aInstMeta[p4 + 3] = archBits | ((h >>> 3) & 0x1f);

        outIdx++;
      }
      if (i < c0) stratumPrefix[0] = outIdx;
      if (i < c1) stratumPrefix[1] = outIdx;
      if (i < c2) stratumPrefix[2] = outIdx;
    }

    stratumPrefix[3] = outIdx;
    archetypes.push({
      archetype: GROUNDCOVER_ARCHETYPES[ai],
      archetypeIndex: ai,
      anchorCount: kept,
      instanceCount: outIdx,
      stratumPrefix,
      aInstPos: aInstPos.subarray(0, 4 * outIdx),
      aInstGround: aInstGround.subarray(0, 4 * outIdx),
      aInstMeta: aInstMeta.subarray(0, 4 * outIdx),
    });
    totalAnchors -= n - kept;
    totalInstances += outIdx;
  }

  return { version, bounds, totalAnchors, totalInstances, archetypes };
}
