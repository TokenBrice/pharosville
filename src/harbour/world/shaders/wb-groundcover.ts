import { STRAW } from "../ground-year";
import { f, linearOf, lumaOf, smoothstep } from "./wb-ink";

/**
 * Wave 3B woodblock ground cover (hb_wb_groundcover: the WB_GC variant of hb_wb_foliage over groundcover-kit.ts ×
 * archipelago-groundcover.bin). Shin-hanga pigments per archetype (sRGB; index = GROUNDCOVER_ARCHETYPES order), every
 * one — and every seasonal blend of them — outside ALARM_SCARLET_BAND:
 *   grass       painterly sward olive-moss (root → sunlit tip)
 *   understory  shaded fern moss over a warm pine-duff collar (part 0)
 *   maquis      clipped karikomi deep pine / moss green
 *   flowers     green stems (part 0) under soft spring cherry / plum blossom pastel cups (part 1)
 *   rocks       warm Alexandrian limestone ↔ cool basalt grey-ochre, chosen per instance (rigid: no sway)
 *   coastal     lagoon reed / iris blue-green
 *   urban       muted terracotta pot or curb stone (part 0) under a rosemary puff with soft plum bougainvillea
 */
export const WB_GC_PIGMENTS = {
  grass: { root: "#4a5a2e", tip: "#8f9a55" },
  understory: { root: "#33452c", tip: "#5f7a4a", duff: "#6a5640" },
  maquis: { root: "#1f3a2a", tip: "#3e6441" },
  flowers: { root: "#40552f", tip: "#5f7a44", cherry: "#eed4dc", plum: "#e0c4dc" },
  rocks: { root: "#c2b59a", tip: "#7f7c72" },
  coastal: { root: "#2f5550", tip: "#6f958a" },
  urban: { root: "#3c5a3e", tip: "#b48aa8", pot: "#9a7058", curb: "#a89c84" },
} as const;
/**
 * Seasonal shifts (luminance-preserving, plants only): autumn ochre, winter umber roots → frost-sage tips. The evergreen
 * archetypes (maquis karikomi hedges, coastal reeds) take only a subtle cool frost wash (evergreenWinterMix), so the
 * clipped hedges stay rich pine / moss in winter, in step with the evergreen trees' WB_VEG_SEASON.winterCool.
 */
export const WB_GC_SEASON = {
  autumn: "#a08a48", umber: "#6a5a46", frost: "#9aa592", autumnMix: 0.45, winterMix: 0.6, evergreenWinterMix: 0.14, springLift: 0.06,
  /** P2-04 summer (uFoliage.y): the sward's tips cure toward ground-year's STRAW at their own value (grass only) */
  summerStraw: 0.28,
} as const;
/** Archetype indices (GROUNDCOVER_ARCHETYPES order) that stay evergreen through winter. */
export const WB_GC_EVERGREEN = [2, 5] as const;
/**
 * Ground tint: the baked terrain colour under each instance (aInstGround.rgb, sRGB u8) is blended into the pigment, a
 * bounded share at the value of the pigment for plant roots (fading out up the blade), and a stronger share for rocks
 * at the ground's own value (bounded by `rockY`), so Wreck Cove stones print in dark basalt tones while limestone island
 * stones stay warm pale stone.
 */
export const WB_GC_GROUND = { root: 0.35, rock: 0.55, rockY: [0.03, 0.5] as const } as const;
/** Per-archetype wind stiffness (0 rigid), terrain tilt follow and camera fade [start, end] m (GROUNDCOVER_FADE twin). */
export const WB_GC_STIFFNESS = [1.0, 0.65, 0.28, 0.95, 0.0, 0.12, 0.0] as const;
export const WB_GC_FOLLOW = [0.15, 0.6, 0.35, 0.15, 0.85, 0.35, 0.0] as const;
export const WB_GC_FADE = [[290, 520], [330, 580], [440, 790], [240, 440], [480, 880], [400, 720], [420, 780]] as const;
/** Ink weight of ground-cover silhouettes (thin: the composite never boxes them). */
export const WB_GC_INK = 0.22;
/** Ground AO at a plant tuft's root (vWbColor.a floor; Gate 3 lifted it from 0.55 so lawn tufts never read as dark specks). */
export const WB_GC_ROOT_AO = 0.68;
/** Law 4: the unlit ground cover never prints above this finished linear Y at full night (lantern pools aside). */
export const WB_GC_NIGHT_Y = 0.15;
export const WB_GC_PROGRAM = "hb_wb_groundcover";

const GC_ORDER = ["grass", "understory", "maquis", "flowers", "rocks", "coastal", "urban"] as const;
const mix3 = (a: readonly number[], b: readonly number[], t: number): [number, number, number] => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as [number, number, number];
const atLuma = (hex: string, y: number) => { const c = linearOf(hex), k = Math.max(y, 0.02) / lumaOf(c); return c.map((v) => v * k); };

/** WB_GC ground tint weights and bounds (CPU mirror of wbGcGround): `rock` / `root` share and the bounded ground. */
function groundTint(c: [number, number, number], ground: readonly number[] | undefined, w: number, rock: boolean): [number, number, number] {
  if (!ground || w <= 0) return c;
  const gy = lumaOf(ground);
  if (gy < 1e-3) return c;
  const yc = lumaOf(c);
  const y = rock
    ? Math.min(WB_GC_GROUND.rockY[1], Math.max(WB_GC_GROUND.rockY[0], gy))
    : Math.min(yc * 1.35, Math.max(yc * 0.8, 0.5 * (yc + gy)));
  const g = ground.map((v) => (v * y) / gy);
  return mix3(c, g, w);
}

/**
 * CPU mirror of wbGcPigment (linear RGB): archetype index, part (0 stem/pot/duff, 1 foliage/petal), bladeT, the
 * per-instance variation (0..1), the season weights uFoliage (spring, summer, autumn, winter) and the linear ground
 * colour under the instance (aInstGround.rgb; omitted = no ground tint).
 */
export function groundCoverPigment(
  arch: number, part: number, bladeT: number, instVar: number, foliage: readonly [number, number, number, number],
  ground?: readonly [number, number, number],
): [number, number, number] {
  const P = WB_GC_PIGMENTS;
  const key = GC_ORDER[Math.min(6, Math.max(0, Math.round(arch)))];
  const t = smoothstep(0.05, 0.95, bladeT);
  let c: [number, number, number];
  let plant = 1;
  if (key === "rocks") { c = mix3(linearOf(P.rocks.root), linearOf(P.rocks.tip), smoothstep(0.35, 0.75, instVar)); plant = 0; }
  else if (key === "understory" && part < 0.5) c = linearOf(P.understory.duff);
  else if (key === "flowers" && part > 0.5) c = mix3(linearOf(P.flowers.cherry), linearOf(P.flowers.plum), smoothstep(0.3, 0.7, instVar));
  else if (key === "urban" && part < 0.5) { c = instVar > 0.78 ? linearOf(P.urban.curb) : linearOf(P.urban.pot); plant = 0; }
  else if (key === "urban") c = mix3(linearOf(P.urban.root), linearOf(P.urban.tip), step(0.46, instVar) * smoothstep(0.52, 0.9, bladeT));
  else c = mix3(linearOf(P[key].root), linearOf(P[key].tip), t);
  const a = Math.min(6, Math.max(0, Math.round(arch)));
  if (key === "rocks") c = groundTint(c, ground, WB_GC_GROUND.rock, true);
  else if (plant > 0 && !(key === "flowers" && part > 0.5)) c = groundTint(c, ground, WB_GC_GROUND.root * (1 - t), false);
  const [sp, su, au, wi] = foliage;
  if (plant > 0) {
    c = c.map((v) => v * (1 + WB_GC_SEASON.springLift * sp)) as [number, number, number];
    const y0 = lumaOf(c);
    if (a === 0) c = mix3(c, STRAW.map((v) => (v * Math.max(y0, 0.02)) / lumaOf(STRAW)), su * WB_GC_SEASON.summerStraw * t);
    c = mix3(c, atLuma(WB_GC_SEASON.autumn, y0), au * WB_GC_SEASON.autumnMix);
    const evergreen = (WB_GC_EVERGREEN as readonly number[]).includes(a);
    const winter = evergreen ? atLuma(WB_GC_SEASON.frost, y0) : mix3(atLuma(WB_GC_SEASON.umber, y0), atLuma(WB_GC_SEASON.frost, y0), t);
    c = mix3(c, winter, wi * (evergreen ? WB_GC_SEASON.evergreenWinterMix : WB_GC_SEASON.winterMix));
  }
  return c.map((v) => v * (0.92 + 0.16 * instVar)) as [number, number, number];
}
function step(edge: number, x: number): number { return x < edge ? 0 : 1; }

/** CPU mirror of the WB_GC night clamp: above WB_GC_NIGHT_Y the unlit body is scaled down as the night closes. */
export function groundCoverNight(rgb: readonly [number, number, number], night: number): [number, number, number] {
  const k = smoothstep(0.3, 0.9, night), y = lumaOf(rgb);
  const f = 1 + (Math.min(1, WB_GC_NIGHT_Y / Math.max(y, 1e-4)) - 1) * k;
  return rgb.map((v) => v * f) as [number, number, number];
}

/**
 * WB_GC instance frame (shared by hb_wb_groundcover and its rock depth twin): HBGC aInstPos (x, y, z, yaw), aInstGround
 * (rgb, scaleNorm) and aInstMeta (normal xz, variant, arch | phase) → an orthogonal TRS whose rotation tilts up toward
 * the terrain normal by the archetype's follow. Normals use the exact inverse-transpose of that orthogonal TRS (never
 * mat3 of a matrix applied raw to a normal).
 */
export const WB_GC_POSE_GLSL = /* glsl */ `
const float WB_GC_FOLLOW[7] = float[7](${WB_GC_FOLLOW.map(f).join(", ")});
float wbGcArch(vec4 meta) { return floor(floor(meta.w * 255.0 + 0.5) * 0.03125); }
vec3 wbGcTerrainN(vec4 meta) {
  vec2 t = meta.xy * 2.0 - 1.0;
  float l2 = dot(t, t);
  if (l2 > 0.99) t *= inversesqrt(l2) * 0.995;
  return normalize(vec3(t.x, sqrt(max(0.0, 1.0 - dot(t, t))), t.y));
}
// Rodrigues rotation taking +Y onto b (b.y > 0), composed with the yaw spin and a uniform scale: columns stay orthogonal
mat3 wbGcFrame(float yaw, float scale, vec3 tn, float follow) {
  vec3 b = normalize(mix(vec3(0.0, 1.0, 0.0), tn, follow));
  float k = 1.0 / (1.0 + b.y);
  mat3 tilt = mat3(vec3(1.0 - b.x * b.x * k, -b.x, -b.x * b.z * k), b, vec3(-b.x * b.z * k, -b.z, 1.0 - b.z * b.z * k));
  float cy = cos(yaw), sy = sin(yaw);
  mat3 spin = mat3(vec3(cy, 0.0, -sy), vec3(0.0, 1.0, 0.0), vec3(sy, 0.0, cy));
  return tilt * spin * scale;
}
// exact inverse-transpose of an orthogonal TRS: each column divided by its squared length
vec3 wbGcNormal(mat3 m, vec3 n) {
  vec3 c0 = m[0], c1 = m[1], c2 = m[2];
  return normalize(c0 * (n.x / max(dot(c0, c0), 1e-6)) + c1 * (n.y / max(dot(c1, c1), 1e-6)) + c2 * (n.z / max(dot(c2, c2), 1e-6)));
}
`;
