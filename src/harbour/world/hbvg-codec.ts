/**
 * `HBVG` instanced-flora codec: the wire constants and parser shared by the runtime (vegetation-system.ts) and the
 * offline archipelago compiler (scripts/harbour/archipelago). The compiler hashes every file it imports into the
 * published world manifest, so this module must stay a leaf: no Three.js and no runtime system imports.
 */

/** Fixed 18 prototype names matching `protoId` 0..17 in `HBVG` v1 and GLB node names in `vegetation.glb`. */
export const VEG_PROTOTYPE_NAMES = [
  "pine_broad",
  "pine_tiered",
  "pine_sheared",
  "pine_young",
  "cypress_tall",
  "cypress_column",
  "cypress_sanctuary",
  "olive_ancient",
  "olive_terrace",
  "olive_young",
  "plane_tall",
  "plane_broad",
  "almond_spread",
  "almond_young",
  "fig_broad",
  "pomegranate_multi",
  "vine_row_short",
  "vine_row_long",
] as const;

export type VegPrototypeName = (typeof VEG_PROTOTYPE_NAMES)[number];

export const HBVG_MAGIC = "HBVG";
export const HBVG_VERSION = 1;
export const HBVG_HEADER_BYTES = 16;
export const HBVG_RECORD_BYTES = 20;

export interface VegetationInstance {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly scaleXZ: number;
  readonly scaleY: number;
  readonly protoId: number;
  readonly seed: number;
  readonly luma: number;
  readonly swayGain: number;
  readonly patternOffset: number;
}

export interface ParsedVegetationInstances {
  readonly version: number;
  readonly protoCount: number;
  readonly flags: number;
  readonly count: number;
  readonly buckets: ReadonlyArray<readonly VegetationInstance[]>;
}

export function decodeYawU16(v: number): number {
  return (v / 65536) * Math.PI * 2;
}

export function decodeScaleByte(v: number): number {
  return 0.35 + (v / 255) * 1.45;
}

export function decodeLumaByte(v: number): number {
  return 0.86 + (v / 255) * 0.28;
}

export function decodeSwayGainByte(v: number): number {
  return 0.50 + (v / 255) * 1.00;
}

/** Deterministic per-instance pattern phase offset in [0, 1), uncorrelated with `seed`. */
export function patternOffsetOf(seedByte: number, yawU16: number, lumaByte: number): number {
  const h = Math.imul((seedByte << 16) ^ yawU16 ^ (lumaByte << 8) ^ 0x9e3779b9, 2654435761) >>> 0;
  return h / 4294967296;
}

/**
 * Decode an `HBVG` v1 binary vegetation instance table (16 B header + N × 20 B little-endian records)
 * into per-prototype buckets (`0..17`).
 */
export function parseVegetationInstances(buffer: ArrayBuffer): ParsedVegetationInstances {
  if (buffer.byteLength < HBVG_HEADER_BYTES) {
    throw new Error(`Invalid HBVG vegetation buffer: too short (${buffer.byteLength} B)`);
  }
  const bytes = new Uint8Array(buffer);
  if (bytes[0] !== 0x48 || bytes[1] !== 0x42 || bytes[2] !== 0x56 || bytes[3] !== 0x47) {
    throw new Error("Invalid HBVG vegetation buffer: bad magic");
  }
  const view = new DataView(buffer);
  const version = view.getUint16(4, true);
  if (version !== HBVG_VERSION) {
    throw new Error(`Unsupported HBVG vegetation version: ${version}`);
  }
  const protoCount = view.getUint16(6, true);
  if (protoCount < 1 || protoCount > VEG_PROTOTYPE_NAMES.length) {
    throw new Error(`Invalid HBVG prototype count: ${protoCount}`);
  }
  const instanceCount = view.getUint32(8, true);
  const flags = view.getUint32(12, true);
  const required = HBVG_HEADER_BYTES + instanceCount * HBVG_RECORD_BYTES;
  if (buffer.byteLength < required) {
    throw new Error(`Truncated HBVG vegetation buffer: need ${required} B, got ${buffer.byteLength} B`);
  }

  const buckets: VegetationInstance[][] = Array.from({ length: VEG_PROTOTYPE_NAMES.length }, () => []);
  let accepted = 0;
  for (let i = 0; i < instanceCount; i++) {
    const off = HBVG_HEADER_BYTES + i * HBVG_RECORD_BYTES;
    const x = view.getFloat32(off, true);
    const y = view.getFloat32(off + 4, true);
    const z = view.getFloat32(off + 8, true);
    const yawU16 = view.getUint16(off + 12, true);
    const scaleXZByte = view.getUint8(off + 14);
    const scaleYByte = view.getUint8(off + 15);
    const protoId = view.getUint8(off + 16);
    const seedByte = view.getUint8(off + 17);
    const lumaByte = view.getUint8(off + 18);
    const swayGainByte = view.getUint8(off + 19);
    if (protoId >= protoCount || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    buckets[protoId]!.push({
      x,
      y,
      z,
      yaw: decodeYawU16(yawU16),
      scaleXZ: decodeScaleByte(scaleXZByte),
      scaleY: decodeScaleByte(scaleYByte),
      protoId,
      seed: seedByte / 255,
      luma: decodeLumaByte(lumaByte),
      swayGain: decodeSwayGainByte(swayGainByte),
      patternOffset: patternOffsetOf(seedByte, yawU16, lumaByte),
    });
    accepted++;
  }
  return { version, protoCount, flags, count: accepted, buckets };
}
