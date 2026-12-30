/** Shared woodblock pigment math and the RT1 contract for writers and the composite. */
import * as THREE from "three";

export type WoodblockKind = "arch" | "terrain" | "foliage" | "emissive";

export const WOODBLOCK_KINDS: readonly WoodblockKind[] = ["arch", "terrain", "foliage", "emissive"];

/** Rec. 709 luminance weights. */
export const LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

/** sRGB hex → linear RGB triple. */
export function linearOf(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

/** A compact GLSL float literal, and a vec3 of them (woodblock-programs.ts prints with the same two). */
export const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : v.toPrecision(6).replace(/0+$/, "").replace(/\.$/, ".0"));
export const v3 = (c: readonly number[]) => `vec3(${f(c[0])}, ${f(c[1])}, ${f(c[2])})`;
const glslVec4 = (c: readonly number[]) => `vec4(${c.map(f).join(", ")})`;

export const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const lumaOf = (c: readonly number[]) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];

/** Reserved ink object ids (RT1.b × 255). Cells hash into [OBJECT_ID_FIRST, OBJECT_ID_LAST]. */
export const WOODBLOCK_OBJECT_IDS = {
  none: 0,
  sea: 1,
  sky: 2,
  fleet: 3,
  waterfall: 4,
  /** Every woodblock ground-cover tuft shares one id: neighbouring tufts never ink against each other. */
  groundcover: 5,
  /** P2-02 the Stroll Garden's opaque koi-lagoon surface disc. */
  koiLagoon: 6,
  pharos: 254,
} as const;
export const OBJECT_ID_FIRST = 8;
/** Named cells hash into [OBJECT_ID_FIRST, OBJECT_ID_LAST]; the fleet's per-slot ids sit above it (WB_FLEET_OBJECT_IDS). */
export const OBJECT_ID_LAST = 179;
/**
 * P1-A per-slot fleet ink ids (RT1.b): each hull prints its own id, so two overlapping ships keyline against each other
 * instead of merging into one silhouette. Slots fold into [first, last] (70 ids, `fleetObjectId` mirrors the fleet's
 * GLSL); 250..253 stay free and 254 is the Pharos.
 */
export const WB_FLEET_OBJECT_IDS = { first: 180, last: 249 } as const;
/** CPU twin of the fleet's wbFleetObjectId: a slot (wrecks and hulks are negative) folded into WB_FLEET_OBJECT_IDS. */
export function fleetObjectId(slot: number): number {
  const n = WB_FLEET_OBJECT_IDS.last - WB_FLEET_OBJECT_IDS.first + 1;
  const s = Math.floor(slot + 0.5);
  return WB_FLEET_OBJECT_IDS.first + (((s % n) + n) % n);
}
/** GLSL twin of fleetObjectId (a floored-mod, robust to float division at multiples of the range). */
export const WB_FLEET_OBJECT_ID_GLSL = /* glsl */ `
float wbFleetObjectId(float slot) {
  return ${WB_FLEET_OBJECT_IDS.first.toFixed(1)} + floor(mod(floor(slot + 0.5) + 0.5, ${(WB_FLEET_OBJECT_IDS.last - WB_FLEET_OBJECT_IDS.first + 1).toFixed(1)}));
}`;

/** Per-kind ink flags packed into RT1.a. */
export const WOODBLOCK_KIND_FLAGS: Record<WoodblockKind, { ink: number; thin: 0 | 1; gold: 0 | 1 }> = {
  arch: { ink: 1, thin: 0, gold: 1 },
  terrain: { ink: 0.72, thin: 0, gold: 0 },
  foliage: { ink: 0.55, thin: 1, gold: 0 },
  emissive: { ink: 0.35, thin: 0, gold: 0 },
};

// ----------------------------------------------------------------------------------------------- ink packing

/**
 * P1-02 RT1.a layout (v2): b7 valid · b6 gold-rim eligible · b5 thin/foliage · b4 inShadow (cast key shadow) · b3-0 an
 * index into WB_INK_LUT. v1 spent 5 bits on a linear ink weight (and had no shadow bit); a v1-packed texel misdecodes under
 * v2, so every writer moved in one change and the GLSL `wbInkTexel` grew a 6th argument (a stale 5-argument call site no
 * longer compiles).
 */
export const WB_RT1_LAYOUT_VERSION = 2;
/**
 * The 16 ink weights RT1 can carry. Every authored weight is an exact entry (0 sky / sea, 0.22 ground cover, 0.35
 * emissive, 0.55 foliage / waterfalls, 0.6 fleet sails / crest flags, 0.72 terrain — the composite's terrain band — 0.85
 * solid kit, 0.9 fleet hulls, 1 arch); the rest are evenly spaced fill so the fleet's continuous far-ink fade quantises
 * finely. A weight packs to the nearest entry (midpoint thresholds).
 */
export const WB_INK_LUT = [0, 0.12, 0.22, 0.29, 0.35, 0.42, 0.48, 0.55, 0.6, 0.66, 0.72, 0.8, 0.85, 0.9, 0.95, 1] as const;
const WB_INK_MIDS = WB_INK_LUT.slice(1).map((v, i) => 0.5 * (WB_INK_LUT[i] + v));

/** CPU twin of wbInkIndex: the nearest WB_INK_LUT entry's index (0..15) for an ink weight. */
export function inkLutIndex(ink: number): number {
  const k = Math.min(1, Math.max(0, Number.isFinite(ink) ? ink : 0));
  let idx = 0;
  for (const m of WB_INK_MIDS) if (k >= m) idx++;
  return idx;
}

/** RT1.a (layout v2): bit 7 valid, bit 6 gold-rim eligible, bit 5 thin/foliage, bit 4 in cast shadow, bits 0-3 ink LUT index. */
export function packInkFlags(ink: number, thin: boolean, gold: boolean, inShadow: boolean): number {
  return (128 + (gold ? 64 : 0) + (thin ? 32 : 0) + (inShadow ? 16 : 0) + inkLutIndex(ink)) / 255;
}

export function unpackInkFlags(a: number): { valid: boolean; gold: boolean; thin: boolean; inShadow: boolean; index: number; ink: number } {
  let b = Math.floor(a * 255 + 0.5);
  const valid = b >= 128; if (valid) b -= 128;
  const gold = b >= 64; if (gold) b -= 64;
  const thin = b >= 32; if (thin) b -= 32;
  const inShadow = b >= 16; if (inShadow) b -= 16;
  const index = Math.min(15, Math.max(0, b));
  return { valid, gold, thin, inShadow, index, ink: WB_INK_LUT[index] };
}

/** Octahedral unit-vector encode into [0, 1]² (CPU mirror of wbOctEncode). */
export function octEncode(n: readonly [number, number, number]): [number, number] {
  const s = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]) || 1;
  let x = n[0] / s, y = n[1] / s;
  if (n[2] < 0) {
    const ox = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1), oy = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
    x = ox; y = oy;
  }
  return [x * 0.5 + 0.5, y * 0.5 + 0.5];
}

export function octDecode(e: readonly [number, number]): [number, number, number] {
  const x = e[0] * 2 - 1, y = e[1] * 2 - 1;
  let z = 1 - Math.abs(x) - Math.abs(y), nx = x, ny = y;
  if (z < 0) {
    nx = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
    ny = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
  }
  const len = Math.hypot(nx, ny, z) || 1;
  z /= len;
  return [nx / len, ny / len, z];
}

/** Stable object id for a named node: hashed into the cell id range, Pharos reserved. */
export function woodblockObjectId(name: string): number {
  if (/pharos/i.test(name)) return WOODBLOCK_OBJECT_IDS.pharos;
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15;
  return OBJECT_ID_FIRST + ((h >>> 0) % (OBJECT_ID_LAST - OBJECT_ID_FIRST + 1));
}

/**
 * Shared GLSL (any GLSL3 or three-converted program): ink attachment packing, used by the surfaces, the woodblock
 * sea, the sky dome, the fleet and the waterfalls so every writer agrees on RT1.
 */
export const WB_INK_GLSL = /* glsl */ `
// RT1 layout v${WB_RT1_LAYOUT_VERSION}: rg octahedral view normal, b object id, a = b7 valid | b6 gold | b5 thin | b4 inShadow | b3-0 ink LUT16
const int WB_RT1_LAYOUT = ${WB_RT1_LAYOUT_VERSION};
vec2 wbOctEncode(vec3 n) {
  n /= max(abs(n.x) + abs(n.y) + abs(n.z), 1e-5);
  vec2 e = n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return e * 0.5 + 0.5;
}
// the nearest WB_INK_LUT entry: count the midpoints at or below the weight (branchless)
float wbInkIndex(float ink) {
  vec4 k = vec4(clamp(ink, 0.0, 1.0));
  return dot(step(${glslVec4(WB_INK_MIDS.slice(0, 4))}, k) + step(${glslVec4(WB_INK_MIDS.slice(4, 8))}, k)
    + step(${glslVec4(WB_INK_MIDS.slice(8, 12))}, k) + step(${glslVec4([...WB_INK_MIDS.slice(12, 15), 2])}, k), vec4(1.0));
}
float wbPackInkFlags(float ink, float thin, float gold, float inShadow) {
  return (128.0 + 64.0 * step(0.5, gold) + 32.0 * step(0.5, thin) + 16.0 * step(0.5, inShadow) + wbInkIndex(ink)) / 255.0;
}
vec4 wbInkTexel(vec3 viewNormal, float objectId, float ink, float thin, float gold, float inShadow) {
  return vec4(wbOctEncode(normalize(viewNormal)), clamp(objectId, 0.0, 255.0) / 255.0, wbPackInkFlags(ink, thin, gold, inShadow));
}
`;

/** Shared GLSL (the composite, the RT1 reader): unpacks RT1.a layout v2 (unpackInkFlags mirrors it). */
export const WB_INK_DECODE_GLSL = /* glsl */ `
const float WB_INK_LUT[16] = float[16](${WB_INK_LUT.map(f).join(", ")});
// RT1.a layout v${WB_RT1_LAYOUT_VERSION}: x valid, y gold, z thin, w the ink weight (LUT16); inShadow = bit 4 (cast key shadow)
vec4 wbFlags(float a, out float inShadow) {
  float b = floor(a * 255.0 + 0.5);
  float valid = step(128.0, b); b -= 128.0 * valid;
  float gold = step(64.0, b); b -= 64.0 * gold;
  float thin = step(32.0, b); b -= 32.0 * thin;
  inShadow = step(16.0, b); b -= 16.0 * inShadow;
  return vec4(valid, gold, thin, WB_INK_LUT[int(clamp(b, 0.0, 15.0))]);
}
`;
