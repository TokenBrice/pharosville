/**
 * Native Woodblock Renderer v1 — the GLSL3 surface press (v3 archipelago only).
 *
 * Four standalone `ShaderMaterial` programs replace the PBR kit port on the archipelago cells:
 *   hb_wb_arch      Alexandrian stone, plaster, slate and cedar (crest/eave gold rim eligible)
 *   hb_wb_terrain   cliffs, terraces, beaches (strata hatching, no rim)
 *   hb_wb_foliage   umbrella pines, almond blossom, lotus/papyrus massing (thin: no double-sided ink boxing)
 *   hb_wb_emissive  windows, lanterns and civic data fires, capped by NIGHT_LUMINANCE_LADDER
 *
 * No MeshStandardMaterial, no Cook-Torrance/GGX and no biplanar splatting: a 4-band mineral tonal ramp
 * (thresholds WOODBLOCK_BANDS, fwidth-stabilised), the key light's real shadow map, the drifting cloud shadow,
 * baked vertex AO (COLOR_0.a), quantised 2-step amber lantern pools from the shared pool texture, a sun-facing
 * cream-gold rim on eligible crests and the DEWS aizuri-e contraction toward Prussian indigo (uAizuriSat).
 *
 * FULL tiers write two attachments (WoodblockMRTPass): location 0 = scene-linear colour (RT0 RGBA16F),
 * location 1 = ink (RT1 RGBA8: rg octahedral view normal, b object id, a packed ink weight + thin + gold + valid).
 * HB_LITE (Low tier) declares the colour attachment only and the composite inks from depth alone.
 *
 * Exposure: post multiplies scene colour by the time-of-day exposure before the woodblock softclip, so these
 * programs divide their pigment by uWbExposure. A lit pigment therefore lands on screen as its authored hex
 * (the softclip is 1:1 below 0.85).
 */
import * as THREE from "three";
import { CLOUD_SHADOW_GLSL } from "../../sky/cloud-shadow";
import { WOODBLOCK_TOKENS, NIGHT_LUMINANCE_LADDER } from "../woodblock-palette";

export type WoodblockKind = "arch" | "terrain" | "foliage" | "emissive";

export const WOODBLOCK_KINDS: readonly WoodblockKind[] = ["arch", "terrain", "foliage", "emissive"];

/** The 4-band mineral ramp's light thresholds (shadow core | shade | lit | paper highlight). */
export const WOODBLOCK_BANDS = [0.24, 0.52, 0.86] as const;

/**
 * Tonal drama of the ramp: how much of the mood's Prussian ink pools into the shadow core, the sun plane's gain,
 * how much paper the highlight band takes, and the sun-facing #ffe7ab gold-rim catchlight on crests, eaves, arches.
 */
export const WB_RAMP = { coreInk: 0.3, litGain: 0.96, paperMix: 0.3, rim: 0.48 } as const;

/**
 * Golden-dusk Alexandrian limestone (hb_wb_arch only): sunlit and sun-facing ashlar warms toward this parchment-ochre at
 * its own value (lifted a touch), never the shadow core, which keeps the mood's cool Prussian indigo.
 */
export const WB_DUSK_PARCHMENT = "#e8d8b8";
export const WB_DUSK_PARCHMENT_MIX = 0.7;
export const WB_DUSK_PARCHMENT_LIFT = 1.06;

/** Program names (material.name and customProgramCacheKey prefix). */
export const WOODBLOCK_PROGRAMS: Record<WoodblockKind, string> = {
  arch: "hb_wb_arch",
  terrain: "hb_wb_terrain",
  foliage: "hb_wb_foliage",
  emissive: "hb_wb_emissive",
};

/** Reserved ink object ids (RT1.b × 255). Cells hash into [OBJECT_ID_FIRST, OBJECT_ID_LAST]. */
export const WOODBLOCK_OBJECT_IDS = {
  none: 0,
  sea: 1,
  sky: 2,
  fleet: 3,
  waterfall: 4,
  pharos: 254,
} as const;
export const OBJECT_ID_FIRST = 8;
export const OBJECT_ID_LAST = 250;

/** Per-kind ink flags packed into RT1.a. */
export const WOODBLOCK_KIND_FLAGS: Record<WoodblockKind, { ink: number; thin: 0 | 1; gold: 0 | 1 }> = {
  arch: { ink: 1, thin: 0, gold: 1 },
  terrain: { ink: 0.72, thin: 0, gold: 0 },
  foliage: { ink: 0.55, thin: 1, gold: 0 },
  emissive: { ink: 0.35, thin: 0, gold: 0 },
};

/** Emissive roles and their NIGHT_LUMINANCE_LADDER caps (relative to the PSI beam lamp = 1.0, display-referred). */
export const EMISSIVE_ROLES = { window: 0, lantern: 1, civic: 2 } as const;
export type EmissiveRole = keyof typeof EMISSIVE_ROLES;
export const EMISSIVE_CAPS: readonly [number, number, number] = [
  NIGHT_LUMINANCE_LADDER.inhabitedWindow,
  NIGHT_LUMINANCE_LADDER.decorativeLanternMax,
  NIGHT_LUMINANCE_LADDER.civicDataFire,
];

const LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

/**
 * Module-level woodblock uniforms shared by every woodblock writer (surfaces, sea, sky, fleet, waterfalls, post):
 *   uWbExposure  2^exposure applied by post before the softclip (post writes it; programs divide pigment by it)
 *   uAizuriSat   DEWS aizuri-e decorative saturation (WoodblockMaterials writes it from the weather band)
 *   uAtlasMix    0 at Passage … 1 at Atlas altitude (post writes it from the rig distance)
 *   uWbLadderRef display luminance of the PSI beam lamp (the night ladder's 1.0)
 */
export const woodblockGlobals = {
  uWbExposure: { value: 1 } as THREE.IUniform<number>,
  uAizuriSat: { value: 1 } as THREE.IUniform<number>,
  uAtlasMix: { value: 0 } as THREE.IUniform<number>,
  uWbLadderRef: { value: 1 } as THREE.IUniform<number>,
};

/** Atlas mix from the rig's zoom distance: 0 at or below Passage (410 m) … 1 at Atlas (1,280 m). */
export function atlasMixFor(distance: number, passage = 410, atlas = 1280): number {
  const t = Math.min(1, Math.max(0, (distance - passage) / Math.max(1, atlas - passage)));
  return t * t * (3 - 2 * t);
}

/** The rig fields the Atlas mix reads (CameraRig satisfies it). */
export interface AtlasMixRig { readonly hasAltitudeCurve: boolean; readonly atlasMix: number; readonly distance: number }

/**
 * uAtlasMix for the live rig. With altitude knots (v3) it is the rig's own semantic altitude (its pitch, which the
 * knots drive from distance / fitScale): a portrait kakemono backs the camera out (fitScale > 1) while staying in
 * the Passage, so the raw distance would leak the Atlas suhama, PSI arc and suyari-gasumi into the Passage.
 * Knot-less rigs keep the distance ramp.
 */
export function woodblockAtlasMix(rig: AtlasMixRig): number {
  return rig.hasAltitudeCurve ? rig.atlasMix : atlasMixFor(rig.distance);
}

/** sRGB hex → linear RGB triple. */
export function linearOf(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : v.toPrecision(6).replace(/0+$/, "").replace(/\.$/, ".0"));
const v3 = (c: readonly number[]) => `vec3(${f(c[0])}, ${f(c[1])}, ${f(c[2])})`;

/** Prussian indigo (#264863) as a luminance-normalised hue: the aizuri-e pull direction. */
export const PRUSSIAN_HUE: [number, number, number] = (() => {
  const p = linearOf("#264863");
  const y = p[0] * LUMA[0] + p[1] * LUMA[1] + p[2] * LUMA[2];
  return [p[0] / y, p[1] / y, p[2] / y];
})();

/** CPU mirror of wbAizuri: chroma contracts toward Prussian indigo at constant luminance as sat falls. */
export function aizuri(rgb: readonly [number, number, number], sat: number): [number, number, number] {
  const y = rgb[0] * LUMA[0] + rgb[1] * LUMA[1] + rgb[2] * LUMA[2];
  const s = Math.min(1, Math.max(0, sat));
  return [0, 1, 2].map((i) => {
    const toward = y * (1 - 0.6) + y * PRUSSIAN_HUE[i] * 0.6;
    return toward + (rgb[i] - toward) * s;
  }) as [number, number, number];
}

// ----------------------------------------------------------------------------------------------- ink packing

/** RT1.a bit layout: bit 7 valid, bit 6 gold-rim eligible, bit 5 thin/foliage, bits 0-4 ink weight (0..31). */
export function packInkFlags(ink: number, thin: boolean, gold: boolean): number {
  const w = Math.floor(Math.min(1, Math.max(0, ink)) * 31 + 0.5);
  return (128 + (gold ? 64 : 0) + (thin ? 32 : 0) + w) / 255;
}

export function unpackInkFlags(a: number): { valid: boolean; gold: boolean; thin: boolean; ink: number } {
  let b = Math.floor(a * 255 + 0.5);
  const valid = b >= 128; if (valid) b -= 128;
  const gold = b >= 64; if (gold) b -= 64;
  const thin = b >= 32; if (thin) b -= 32;
  return { valid, gold, thin, ink: b / 31 };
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

/** CPU mirror of the fwidth-free ramp: which band (0..3) a light value falls in. */
export function woodblockBand(light: number): 0 | 1 | 2 | 3 {
  return (light >= WOODBLOCK_BANDS[2] ? 3 : light >= WOODBLOCK_BANDS[1] ? 2 : light >= WOODBLOCK_BANDS[0] ? 1 : 0);
}

/**
 * Shared GLSL (any GLSL3 or three-converted program): ink attachment packing, used by the surfaces, the woodblock
 * sea, the sky dome, the fleet and the waterfalls so every writer agrees on RT1.
 */
export const WB_INK_GLSL = /* glsl */ `
vec2 wbOctEncode(vec3 n) {
  n /= max(abs(n.x) + abs(n.y) + abs(n.z), 1e-5);
  vec2 e = n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return e * 0.5 + 0.5;
}
float wbPackInkFlags(float ink, float thin, float gold) {
  return (128.0 + 64.0 * step(0.5, gold) + 32.0 * step(0.5, thin) + floor(clamp(ink, 0.0, 1.0) * 31.0 + 0.5)) / 255.0;
}
vec4 wbInkTexel(vec3 viewNormal, float objectId, float ink, float thin, float gold) {
  return vec4(wbOctEncode(normalize(viewNormal)), clamp(objectId, 0.0, 255.0) / 255.0, wbPackInkFlags(ink, thin, gold));
}
`;

/** Shared GLSL: luminance, the fwidth-stabilised band step, the 4-band ramp and the aizuri-e contraction. */
export const WB_TONE_GLSL = /* glsl */ `
const vec3 WB_LUMA = ${v3(LUMA)};
const vec3 WB_PRUSSIAN_HUE = ${v3(PRUSSIAN_HUE)};
float wbLuma(vec3 c) { return dot(c, WB_LUMA); }
vec3 wbHue(vec3 c, float k) { return mix(vec3(1.0), min(c / max(wbLuma(c), 1e-3), vec3(3.0)), k); }
// A band edge stays one pixel wide however far the surface lies: the step widens with the screen derivative.
float wbStep(float x, float t) { float w = max(fwidth(x) * 0.75, 1e-3); return smoothstep(t - w, t + w, x); }
// 4-band mineral ramp: shadow core | cool shade | sun plane | paper highlight (thresholds ${WOODBLOCK_BANDS.join(" / ")}).
// The press prints with drama: a deep Prussian-indigo core, a crisp blue-slate shade, a luminous warm limestone /
// ochre sun plane and a crisp warm-cream paper highlight (never a timid overcast putty grey).
vec3 wbRamp(vec3 albedo, float light, vec3 inkShadow, vec3 coolShadow, vec3 sunTint, vec3 paperHi) {
  float b1 = wbStep(light, ${f(WOODBLOCK_BANDS[0])});
  float b2 = wbStep(light, ${f(WOODBLOCK_BANDS[1])});
  float b3 = wbStep(light, ${f(WOODBLOCK_BANDS[2])});
  vec3 core = mix(albedo * 0.26 * wbHue(coolShadow, 0.7), inkShadow, ${f(WB_RAMP.coreInk)});
  vec3 shade = albedo * 0.54 * wbHue(coolShadow, 0.48);
  vec3 lit = albedo * 1.04 * wbHue(sunTint, 0.72);
  vec3 hi = mix(albedo * 1.08 * wbHue(sunTint, 0.74), paperHi, ${f(WB_RAMP.paperMix)});
  return mix(mix(mix(core, shade, b1), lit, b2), hi, b3);
}
uniform float uAizuriSat;
// DEWS aizuri-e: decorative chroma contracts toward Prussian indigo at constant luminance as stress rises.
vec3 wbAizuri(vec3 c, float sat) {
  float y = wbLuma(c);
  vec3 toward = mix(vec3(y), y * WB_PRUSSIAN_HUE, 0.6);
  return mix(toward, c, clamp(sat, 0.0, 1.0));
}
`;

/** Woodblock mood + world uniforms shared by every surface program. */
export const WB_SURFACE_PARS_GLSL = /* glsl */ `
uniform vec3 uSunDir, uWbInkShadow, uWbCoolShadow, uWbSunTint, uWbPaperHi, uWbRim, uWbHaze;
uniform float uNight, uWindowGlow, uWbExposure, uWbValue, uWbFog, uTime, uWbDusk;
uniform vec4 uPoolBounds;
uniform sampler2D uPoolTex;
uniform float uLampFar;
uniform highp sampler2DShadow uWbShadow;
uniform mat4 uWbShadowMat;
uniform vec4 uWbShadowP;   // x enabled, y PCF radius (uv), z -, w strength
${CLOUD_SHADOW_GLSL}
float wbKeyShadow(vec3 wp, vec3 n) {
  if (uWbShadowP.x < 0.5) return 1.0;
  vec3 c = (uWbShadowMat * vec4(wp + n * 0.35, 1.0)).xyz;
  vec2 m = min(c.xy, 1.0 - c.xy);
  float fade = smoothstep(0.0, 0.04, min(m.x, m.y));
  if (fade <= 0.0 || c.z >= 1.0) return 1.0;
  float z = c.z - 0.0008;
  vec2 d = vec2(0.7071, 0.7071) * uWbShadowP.y, e = vec2(-d.y, d.x);
  float s = 0.25 * (texture(uWbShadow, vec3(c.xy + d, z)) + texture(uWbShadow, vec3(c.xy - d, z))
    + texture(uWbShadow, vec3(c.xy + e, z)) + texture(uWbShadow, vec3(c.xy - e, z)));
  return mix(1.0, s, fade * uWbShadowP.w);
}
// Quantised 2-step amber lantern pool (no point lights): the shared pool texture, gated by dusk/night,
// capped at the decorative-lantern rung of the night ladder.
const vec3 WB_AMBER = ${v3(linearOf("#f2b468"))};
const vec3 WB_PARCHMENT = ${v3(linearOf(WB_DUSK_PARCHMENT))};
vec3 wbLanternPool(vec3 wp) {
  float glow = uWindowGlow * smoothstep(0.2, 0.85, uNight);
  if (glow < 0.015) return vec3(0.0);
  vec2 q = (wp.xz - uPoolBounds.xy) * uPoolBounds.zw;
  if (any(lessThan(q, vec2(0.0))) || any(greaterThan(q, vec2(1.0)))) return vec3(0.0);
  vec4 pool = texture(uPoolTex, q);
  float p = wbLuma(pool.rgb) * glow * uLampFar;
  float steps = 0.25 * smoothstep(0.08, 0.22, p) + 0.45 * wbStep(p, 0.36);
  return WB_AMBER * steps * 0.55 * (${f(NIGHT_LUMINANCE_LADDER.decorativeLanternMax)} / max(wbLuma(WB_AMBER), 1e-3));
}
`;

export interface WoodblockProgramOptions {
  /** Instanced geometry (cells may instance repeated kit). Three defines USE_INSTANCING itself; recorded for keys. */
  objectAttr?: boolean | undefined;
  map?: boolean | undefined;
  alphaCut?: boolean | undefined;
}

/** Defines that select a kind's branch; HB_LITE is added by the material owner per tier. */
export function woodblockDefines(kind: WoodblockKind, opts: WoodblockProgramOptions = {}): Record<string, string> {
  const d: Record<string, string> = { [`WB_${kind.toUpperCase()}`]: "" };
  if (opts.objectAttr) d.WB_OBJECT_ATTR = "";
  if (opts.map) d.WB_MAP = "";
  if (opts.alphaCut) d.WB_ALPHA_CUT = "";
  return d;
}

export const WOODBLOCK_VERT = /* glsl */ `
out vec3 vWbWorld;
out vec3 vWbNormal;
out vec3 vWbViewNormal;
out vec4 vWbColor;
out vec2 vWbUv;
out float vWbObject;
#ifdef WB_OBJECT_ATTR
in float _objectid;
#endif
void main() {
  vec4 local = vec4(position, 1.0);
  vec3 n = normal;
#ifdef USE_INSTANCING
  local = instanceMatrix * local;
  n = mat3(instanceMatrix) * n;
#endif
  vec4 world = modelMatrix * local;
  vWbWorld = world.xyz;
  vWbNormal = normalize(mat3(modelMatrix) * n);
  vWbViewNormal = normalize(mat3(viewMatrix) * vWbNormal);
#if defined(USE_COLOR_ALPHA)
  vWbColor = color;
#elif defined(USE_COLOR)
  vWbColor = vec4(color, 1.0);
#else
  vWbColor = vec4(1.0);
#endif
  vWbUv = uv;
#ifdef WB_OBJECT_ATTR
  vWbObject = _objectid;
#else
  vWbObject = -1.0;
#endif
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const WOODBLOCK_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
#ifndef HB_LITE
layout(location = 1) out vec4 gInk;
#endif
in vec3 vWbWorld;
in vec3 vWbNormal;
in vec3 vWbViewNormal;
in vec4 vWbColor;
in vec2 vWbUv;
in float vWbObject;
uniform vec3 uWbBase;
uniform float uWbObjectId, uWbInk, uWbThin, uWbGold;
#ifdef WB_MAP
uniform sampler2D uWbMap;
#endif
#ifdef WB_ALPHA_CUT
uniform float uWbAlphaCut;
#endif
#ifdef WB_EMISSIVE
uniform vec3 uWbEmissive;
uniform float uWbEmissiveCap;
uniform float uWbLadderRef;
#endif
${WB_INK_GLSL}
${WB_TONE_GLSL}
${WB_SURFACE_PARS_GLSL}
void main() {
  vec4 base = vec4(uWbBase, 1.0) * vec4(vWbColor.rgb, 1.0);
#ifdef WB_MAP
  base *= texture(uWbMap, vWbUv);
#endif
#ifdef WB_ALPHA_CUT
  if (base.a < uWbAlphaCut) discard;
#endif
  vec3 n = normalize(vWbNormal);
  vec3 vn = normalize(vWbViewNormal);
#ifdef WB_FOLIAGE
  if (!gl_FrontFacing) { n = -n; vn = -vn; }
#endif
  vec3 V = normalize(cameraPosition - vWbWorld);
  vec3 L = normalize(uSunDir);
  float ndl = dot(n, L);
#ifdef WB_FOLIAGE
  // massed crowns read as one silhouette: half-Lambert wrap, a little light through the canopy
  float lambert = clamp(ndl * 0.5 + 0.5, 0.0, 1.0) * 0.92;
#else
  float lambert = max(ndl, 0.0);
#endif
  float shadow = wbKeyShadow(vWbWorld, n) * hbCloudShadow(vWbWorld.xz);
  float light = lambert * shadow;
  vec3 albedo = base.rgb;
#ifdef WB_TERRAIN
  // mineral strata: faint contour hatching every 6 m of elevation, one pixel at any distance
  float h = vWbWorld.y / 6.0;
  float strata = 1.0 - smoothstep(0.0, max(fwidth(h) * 1.2, 1e-3), abs(fract(h) - 0.5) * 2.0 - 0.94);
  albedo *= 1.0 - 0.10 * strata * smoothstep(0.35, 0.8, 1.0 - abs(n.y));
#endif
  vec3 col = wbRamp(albedo, light, uWbInkShadow, uWbCoolShadow, uWbSunTint, uWbPaperHi);
  // Golden-dusk bounced sky-glow: backlit limestone & cliffs catch warm parchment sunset light instead of cool mint-sage
  float clearSky = smoothstep(0.50, 0.92, uAizuriSat);
  float duskBounce = (1.0 - uNight) * clearSky * (1.0 - smoothstep(0.18, 0.58, uSunDir.y));
#if defined(WB_ARCH) || defined(WB_TERRAIN)
  float bounceW = duskBounce * smoothstep(-0.3, 0.75, n.y + 0.35) * mix(0.75, 0.35, wbStep(light, ${f(WOODBLOCK_BANDS[1])}));
  vec3 warmStone = albedo * mix(0.84, 1.06, wbStep(light, ${f(WOODBLOCK_BANDS[0])})) * wbHue(uWbSunTint, 0.82);
  col = mix(col, warmStone, bounceW * ${f(0.58)});
#endif
#ifdef WB_ARCH
  // Alexandrian parchment-ochre at golden dusk: the sunlit and sun-facing ashlar (Pharos, Heptastadion, Acropolis)
  // warms toward ${WB_DUSK_PARCHMENT} at its own value, a touch lifted; the shadow core keeps its cool indigo
  // (uWbDusk is the long evening, from a late-afternoon sun down: the sun-height dusk bounce opens too late for it)
  float parchK = max(duskBounce, uWbDusk * clearSky) * wbStep(light, ${f(WOODBLOCK_BANDS[0])}) * mix(0.75, 1.0, wbStep(light, ${f(WOODBLOCK_BANDS[1])}))
    * smoothstep(-0.1, 0.45, ndl);
  vec3 parchment = WB_PARCHMENT * (wbLuma(col) / wbLuma(WB_PARCHMENT)) * ${f(WB_DUSK_PARCHMENT_LIFT)};
  col = mix(col, parchment, parchK * ${f(WB_DUSK_PARCHMENT_MIX)});
#endif
  // baked vertex AO (COLOR_0.a): a cool woodblock tint, never a black multiply
  float ao = clamp(vWbColor.a, 0.0, 1.0);
  col *= mix(0.62 * wbHue(uWbCoolShadow, 0.5), vec3(1.0), smoothstep(0.15, 0.85, ao));
  col *= uWbValue;
  // sun-facing cream-gold rim on eligible crests, eaves and arches (shadowed faces & storms never catch it)
  float crest = smoothstep(0.05, 0.55, n.y + 0.35);
  float goldK = uWbGold * crest;
  float rim = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0) * smoothstep(0.0, 0.3, ndl) * shadow * goldK * (1.0 - 0.7 * uNight) * clearSky;
  col += uWbRim * rim * ${f(WB_RAMP.rim)};
  col += wbLanternPool(vWbWorld) * smoothstep(0.1, 0.6, n.y + 0.4) * ao;
#ifdef WB_EMISSIVE
  // windows, lanterns, civic fires: lit with the town, capped on the night ladder (display-referred)
  float glow = smoothstep(0.02, 0.6, uWindowGlow);
  vec3 e = uWbEmissive * glow;
  float el = wbLuma(e) * uWbExposure;
  e *= min(1.0, uWbEmissiveCap * uWbLadderRef / max(el, 1e-4));
  col = mix(col, col * 0.35, glow) + e * uWbExposure;
  // Law 4: the rung bounds the printed pixel, not only the glow term, so the lit housing (white body, its own
  // lantern pool) under a lamp cannot carry it past the rung (a hanging Heptastadion lamp printed 0.48 on a 0.25 cap)
  col *= mix(1.0, min(1.0, uWbEmissiveCap * uWbLadderRef / max(wbLuma(col), 1e-4)), glow);
#endif
  col = wbAizuri(col, uAizuriSat);
  // bokashi: the air graded in flat planes toward the horizon (warm apricot air at golden dusk, never clinical mint)
  float dist = length(vWbWorld - cameraPosition);
  float air = 1.0 - exp(-dist * uWbFog);
  air = (floor(air * 4.0) + smoothstep(0.35, 0.65, fract(air * 4.0))) * 0.25;
  vec3 hazeCol = mix(uWbHaze, uWbSunTint * 0.92, duskBounce * 0.55);
  col = mix(col, hazeCol, air * 0.55);
  gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);
#ifndef HB_LITE
  float oid = vWbObject >= 0.0 ? vWbObject : uWbObjectId;
  gInk = wbInkTexel(vn, oid, uWbInk, uWbThin, goldK > 0.5 ? 1.0 : 0.0);
#endif
}
`;

/** Uniform values a woodblock surface program reads (shared objects; see WoodblockMaterials). */
export type WoodblockUniforms = Record<string, THREE.IUniform>;

export interface WoodblockSurfaceParams {
  kind: WoodblockKind;
  /** Shared uniform objects (same references across programs, so one write updates all). */
  shared: WoodblockUniforms;
  base?: THREE.Color | undefined;
  objectId?: number | undefined;
  emissive?: { color: THREE.Color; role: EmissiveRole } | undefined;
  map?: THREE.Texture | null | undefined;
  alphaCut?: number | undefined;
  objectAttr?: boolean | undefined;
  lite?: boolean | undefined;
  side?: THREE.Side | undefined;
}

/** Builds one woodblock surface program (GLSL3). Per-material uniforms are fresh; world/mood uniforms are shared. */
export function createWoodblockSurface(p: WoodblockSurfaceParams): THREE.ShaderMaterial {
  const flags = WOODBLOCK_KIND_FLAGS[p.kind];
  const opts: WoodblockProgramOptions = { objectAttr: p.objectAttr, map: !!p.map, alphaCut: p.alphaCut !== undefined };
  const defines = woodblockDefines(p.kind, opts);
  if (p.lite) defines.HB_LITE = "";
  const uniforms: WoodblockUniforms = {
    uWbDusk: { value: 0 },
    ...p.shared,
    uWbBase: { value: (p.base ?? new THREE.Color(1, 1, 1)).clone() },
    uWbObjectId: { value: p.objectId ?? WOODBLOCK_OBJECT_IDS.none },
    uWbInk: { value: flags.ink },
    uWbThin: { value: flags.thin },
    uWbGold: { value: flags.gold },
  };
  if (p.map) uniforms.uWbMap = { value: p.map };
  if (p.alphaCut !== undefined) uniforms.uWbAlphaCut = { value: p.alphaCut };
  if (p.kind === "emissive") {
    const role = p.emissive?.role ?? "window";
    uniforms.uWbEmissive = { value: (p.emissive?.color ?? new THREE.Color(WOODBLOCK_TOKENS.paperRim)).clone() };
    uniforms.uWbEmissiveCap = { value: EMISSIVE_CAPS[EMISSIVE_ROLES[role]] };
    uniforms.uWbLadderRef ??= { value: 1 };
  }
  const m = new THREE.ShaderMaterial({
    name: WOODBLOCK_PROGRAMS[p.kind],
    glslVersion: THREE.GLSL3,
    vertexShader: WOODBLOCK_VERT,
    fragmentShader: WOODBLOCK_FRAG,
    uniforms,
    defines,
    vertexColors: true,
    side: p.side ?? (p.kind === "foliage" ? THREE.DoubleSide : THREE.FrontSide),
    fog: false,
    lights: false,
    toneMapped: false,
  });
  m.customProgramCacheKey = () => `${WOODBLOCK_PROGRAMS[p.kind]}_v1_${Object.keys(m.defines ?? {}).sort().join(".")}`;
  m.userData.wbMrt = true;
  return m;
}
