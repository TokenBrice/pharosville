/**
 * Native Woodblock Renderer v1 — the GLSL3 surface press (v3 archipelago only).
 *
 * Four standalone `ShaderMaterial` programs replace the PBR kit port on the archipelago cells:
 *   hb_wb_arch      Alexandrian stone, plaster, slate and cedar (crest/eave gold rim eligible)
 *   hb_wb_terrain   cliffs, terraces, beaches (strata hatching, no rim)
 *   hb_wb_foliage   umbrella pines, almond blossom, lotus/papyrus massing (thin: no double-sided ink boxing); its
 *                   WB_VEG variant prints the instanced lattice flora (vegetation.glb × archipelago-flora.bin)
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
import { LAMP_WAVE_GLSL } from "../../lights/lamp-wave";
import { WOODBLOCK_TOKENS, NIGHT_LUMINANCE_LADDER } from "../woodblock-palette";
import { SWAY_VERTEX_DECL } from "../sway";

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

/**
 * Wave 2 mokuhanga surface craft (hb_wb_arch / hb_wb_terrain / hb_wb_foliage): analytic, fwidth-antialiased carving that
 * fades to its mean pigment once a period spans too few pixels (no textures, no aliasing).
 *   strataM / jointM   limestone-basalt strata seams and vertical basalt cleavage joints on steep rock
 *   courseM / blockM   staggered ashlar courses and block length on limestone walls (±blockVar warm mineral variation)
 *   ribM               fluted tile-rib pitch on slate roofs; grainM: mokume period across cedar / Bengara timber
 *   hatchM             45° sumi chisel hatching pitch inside deep shadow cores (Atlas never hatches)
 *   tideTop / crestY   sea-to-crest bokashi: wet salt-dark Prussian toe below tideTop, sunlit ivory toward crestY
 */
export const WB_CARVE = {
  strataM: 4.2, jointM: 1.7, courseM: 1.2, blockM: 2.1, blockVar: 0.05, ribM: 0.42, grainM: 0.16, hatchM: 0.7,
  tideTop: 5, crestY: 34,
} as const;
/** Wet, salt-darkened sea-level toe and the sunlit crest ivory of the vertical bokashi wash. */
export const WB_TIDE_INDIGO = "#1d3d52";
export const WB_CREST_IVORY = "#faf0d7";
/** Daytime water-bounce skylight on downward-facing soffits: warm turquoise sea light and gold glints. */
export const WB_SOFFIT_TURQUOISE = "#7fc9c0";
export const WB_SOFFIT_GOLD = "#f2cf8a";
/**
 * Waterline sun caustics on soffits and the lower piers (day only, 0 at night: Law 4): the light the Red Passage throws
 * up as fine shimmering turquoise-and-gold filaments. Soffits overhead catch them to softHeightM; walls and piers only
 * in the wet splash zone (e-folding wallFoldM, gone by wallTopM, faded from wallTopM − 8 m); pitchM is the ripple pitch,
 * gain the share over the soffit bounce, lineW the filament half-width in the summed wave field.
 */
export const WB_CAUSTIC = { pitchM: 1.6, softHeightM: 44, wallTopM: 14, wallFoldM: 4.5, gain: 0.24, lineW: 0.14 } as const;
/** Soffit lantern glow share at night (of the decorative pool, itself capped under the 0.25 lantern rung). */
export const WB_SOFFIT_LANTERN = 0.7;
/** Kit pattern ids (scripts/harbour/blender/hulls/hb_lib.py PATTERN) the recovered WB_PATTERN_ATTR carries. */
export const KIT_PATTERNS = { plain: 0, boards: 1, ashlar: 2, planks_x: 3, strakes: 9, tiles: 7, planks_y: 11, metal: 12, slate: 13 } as const;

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

/**
 * Law 4 calibration against the FINISHED frame. The Pharos beacon is the brightest thing the press prints, but the
 * hue-preserving softclip holds its warm max channel under 1.0, so its finished linear luminance peaks near
 * WB_FINISHED_BEACON (measured 0.6845 on waterline-night), not at the ladder's nominal 1.0. Every decorative lamp
 * (glass housing, its bead sprite, its pillar) is calibrated in finished linear Y against that peak:
 *   finished  the ceiling of a decorative lamp pixel, all passes stacked (<= 23.5 % of the finished beacon)
 *   housing   Pass A: the emissive glass (hb_wb_emissive lantern role), clamped AFTER the bokashi haze
 *   sprite    Pass B: the MAX-blended amber bead over it (housing + sprite <= finished even if they added)
 *   reflection  a decorative lamp's water pillar (additive over the dark night sea)
 */
export const WB_FINISHED_BEACON = 0.685;
export const WB_DECOR_RUNG = { finished: 0.16, housing: 0.11, sprite: 0.05, reflection: 0.09 } as const;
/**
 * Law 4 inhabited and civic rungs, in finished linear Y against the calibrated finished beacon (~0.654 measured on the
 * Passage / Waterline / Acropolis nights) with post-process headroom, NOT the ladder's nominal 1.0:
 *   window  inhabited windows (~31 % of the beacon; Law 4 allows <= 33 %)
 *   civic   civic data fires: the Burn & Mint coal beds, flame cards and sparks, civic emissive glass (~40 %; <= 42 %)
 */
export const WB_LIVED_RUNG = { window: 0.205, civic: 0.265 } as const;
/** Inhabited windows print a warm lamplit amber (not the paper-rim cream, which read as a cold white bulb). */
export const WB_WINDOW_TINT = "#e6a452";

/** Emissive roles and their display-referred caps (the night ladder; the lantern role on the finished Law 4 rung). */
export const EMISSIVE_ROLES = { window: 0, lantern: 1, civic: 2 } as const;
export type EmissiveRole = keyof typeof EMISSIVE_ROLES;
export const EMISSIVE_CAPS: readonly [number, number, number] = [
  WB_LIVED_RUNG.window,
  WB_DECOR_RUNG.housing,
  WB_LIVED_RUNG.civic,
];

/**
 * CPU twin of the emissive Law 4 clamp, applied AFTER the bokashi haze: the haze veil (hazeCol × hazeK) is kept, and
 * only the lamp's own body is scaled into the room left under the rung, so haze can never lift a lamp above it (and a
 * lamp inside a bright dusk veil never prints darker than the veil itself).
 */
export function emissiveAfterHaze(
  body: readonly [number, number, number], hazeCol: readonly [number, number, number], hazeK: number, cap: number, glow = 1,
): [number, number, number] {
  const luma = (c: readonly number[]) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
  const b = body.map((v) => v * (1 - hazeK));
  const veil = hazeCol.map((v) => v * hazeK);
  const room = Math.max(cap - luma(veil), 0);
  const k = 1 + (Math.min(1, room / Math.max(luma(b), 1e-4)) - 1) * Math.min(1, Math.max(0, glow));
  return [b[0] * k + veil[0], b[1] * k + veil[1], b[2] * k + veil[2]];
}

/** Golden-dusk foliage ceiling: warm (red-led) blossom never passes this HSL saturation (pastel peach, Law 3). */
export const WB_DUSK_BLOSSOM_SAT = 0.46;

/** CPU twin of wbPastelCap at full strength: HSL saturation of a red-led display colour capped in gamma space. */
export function pastelCap(rgb: readonly [number, number, number], sMax = WB_DUSK_BLOSSOM_SAT): [number, number, number] {
  const g = rgb.map((v) => Math.pow(Math.min(1, Math.max(0, v)), 1 / 2.2));
  const mx = Math.max(...g), mn = Math.min(...g), l = 0.5 * (mx + mn), d = mx - mn;
  const s = d / Math.max(1 - Math.abs(2 * l - 1), 1e-4);
  const warm = Math.min(1, Math.max(0, (g[0] - Math.max(g[1], g[2]) - 0.02) / 0.06));
  const wk = warm * warm * (3 - 2 * warm);
  const f = s > sMax ? sMax / s : 1;
  const capped = g.map((v) => Math.pow(l + (v - l) * f, 2.2));
  return [0, 1, 2].map((i) => rgb[i] + (capped[i] - rgb[i]) * wk) as [number, number, number];
}

const LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

/**
 * Module-level woodblock uniforms shared by every woodblock writer (surfaces, sea, sky, fleet, waterfalls, post):
 *   uWbExposure  2^exposure applied by post before the softclip (post writes it; programs divide pigment by it)
 *   uAizuriSat   DEWS aizuri-e decorative saturation (WoodblockMaterials writes it from the weather band)
 *   uAtlasMix    0 at Passage … 1 at Atlas altitude (post writes it from the rig distance)
 *   uWbLadderRef display luminance of the PSI beam lamp (the night ladder's 1.0)
 *   uWbArchPool  the Heptastadion arch lamps' own pool (+ uWbArchPoolB bounds), see below
 */
export const woodblockGlobals = {
  uWbExposure: { value: 1 } as THREE.IUniform<number>,
  uAizuriSat: { value: 1 } as THREE.IUniform<number>,
  uAtlasMix: { value: 0 } as THREE.IUniform<number>,
  uWbLadderRef: { value: 1 } as THREE.IUniform<number>,
  /**
   * v3 only (LightsSystem writes them): the elevated Heptastadion arch lamps' own top-down pool, kept OUT of the shared
   * pool texture the sea samples (wbArchMirror owns their one water reflection), so the bridge's cedar coffers and deck
   * keep their warm lantern pools. uWbArchPoolB = (minX, minZ, 1/width, 1/depth); z = 0 means no arch pool.
   */
  uWbArchPool: { value: Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { needsUpdate: true }) } as THREE.IUniform<THREE.Texture>,
  uWbArchPoolB: { value: new THREE.Vector4(0, 0, 0, 0) } as THREE.IUniform<THREE.Vector4>,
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
uniform sampler2D uWbArchPool;
uniform vec4 uWbArchPoolB;
uniform highp sampler2DShadow uWbShadow;
uniform mat4 uWbShadowMat;
uniform vec4 uWbShadowP;   // x enabled, y PCF radius (uv), z -, w strength
uniform vec4 uWbShadowK;   // x world metres per shadow texel (SunRig fit), y taps (8 High | 4 Medium / Lite)
${CLOUD_SHADOW_GLSL}
// Bounded receiver bias: the normal offset grows with the fit's world texel and the receiver's slope to the sun (a
// grazing crag face needs more than a sunlit terrace), clamped so thin trunks and eaves never detach from their shadow.
float wbKeyShadow(vec3 wp, vec3 n) {
  if (uWbShadowP.x < 0.5) return 1.0;
  float cosL = clamp(dot(n, normalize(uSunDir)), 0.0, 1.0);
  float slope = sqrt(1.0 - cosL * cosL);
  float off = clamp(max(uWbShadowK.x, 0.02) * (1.2 + 1.8 * slope), 0.1, 0.6);
  vec3 c = (uWbShadowMat * vec4(wp + n * off, 1.0)).xyz;
  vec2 m = min(c.xy, 1.0 - c.xy);
  float fade = smoothstep(0.0, 0.04, min(m.x, m.y));
  if (fade <= 0.0 || c.z >= 1.0) return 1.0;
  float z = c.z - mix(0.0005, 0.0011, slope);
  float r = uWbShadowP.y;
  float s;
  if (uWbShadowK.y > 6.0) {
    // 8-tap Poisson disc, rotated per pixel (interleaved gradient noise): blocky crag / tree stair-steps dissolve
    float a = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec2 cs = vec2(cos(a), sin(a)) * r * 1.25;
    mat2 R = mat2(cs.x, cs.y, -cs.y, cs.x);
    s = texture(uWbShadow, vec3(c.xy + R * vec2(-0.613, 0.617), z)) + texture(uWbShadow, vec3(c.xy + R * vec2(0.170, -0.040), z))
      + texture(uWbShadow, vec3(c.xy + R * vec2(-0.299, -0.792), z)) + texture(uWbShadow, vec3(c.xy + R * vec2(0.645, 0.493), z))
      + texture(uWbShadow, vec3(c.xy + R * vec2(-0.651, -0.118), z)) + texture(uWbShadow, vec3(c.xy + R * vec2(0.422, -0.776), z))
      + texture(uWbShadow, vec3(c.xy + R * vec2(-0.039, 0.861), z)) + texture(uWbShadow, vec3(c.xy + R * vec2(0.902, -0.198), z));
    s *= 0.125;
  } else {
    vec2 d = vec2(0.7071, 0.7071) * r, e = vec2(-d.y, d.x);
    s = 0.25 * (texture(uWbShadow, vec3(c.xy + d, z)) + texture(uWbShadow, vec3(c.xy - d, z))
      + texture(uWbShadow, vec3(c.xy + e, z)) + texture(uWbShadow, vec3(c.xy - e, z)));
  }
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
  // the arch lamps light their coffers and deck from their own pool (never the sea's: Law 4, one bridge reflection)
  if (uWbArchPoolB.z > 0.0) {
    vec2 qa = (wp.xz - uWbArchPoolB.xy) * uWbArchPoolB.zw;
    if (all(greaterThanEqual(qa, vec2(0.0))) && all(lessThanEqual(qa, vec2(1.0)))) pool.rgb += texture(uWbArchPool, qa).rgb;
  }
  float p = wbLuma(pool.rgb) * glow * uLampFar;
  float steps = 0.25 * smoothstep(0.08, 0.22, p) + 0.45 * wbStep(p, 0.36);
  return WB_AMBER * steps * 0.55 * (${f(NIGHT_LUMINANCE_LADDER.decorativeLanternMax)} / max(wbLuma(WB_AMBER), 1e-3));
}
`;

/**
 * Shared GLSL: the mokuhanga carving primitives. wbSeam is a fwidth-antialiased seam on integer boundaries of x whose
 * contrast fades to its mean coverage as the period shrinks under ~3 px; wbCarveFade is that fade on its own.
 */
export const WB_CARVE_GLSL = /* glsl */ `
const vec3 WB_TIDE = ${v3(linearOf(WB_TIDE_INDIGO))};
const vec3 WB_IVORY = ${v3(linearOf(WB_CREST_IVORY))};
const vec3 WB_SOFFIT_TURQ = ${v3(linearOf(WB_SOFFIT_TURQUOISE))};
const vec3 WB_SOFFIT_GOLD = ${v3(linearOf(WB_SOFFIT_GOLD))};
float wbHash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float wbCarveFade(float fw) { return 1.0 - smoothstep(0.2, 0.45, fw); }
// fw is the screen derivative of the CONTINUOUS coordinate: a staggered course adds a discrete offset per row, and its
// fwidth would spike across every course seam (a bright/dark tick down each joint)
float wbSeamW(float x, float fw, float w) {
  fw = max(fw, 1e-4);
  float d = abs(fract(x + 0.5) - 0.5);
  float l = 1.0 - smoothstep(w - 0.5 * fw, w + 0.5 * fw, d);
  return mix(min(2.0 * w, 1.0), l, wbCarveFade(fw));
}
float wbSeam(float x, float w) { return wbSeamW(x, fwidth(x), w); }
// Woodblock water caustics: three drifting wave trains interfere; their summed field's zero crossings are the bright
// ripple lines, cut crisp (fwidth-antialiased) and fading to a faint mean as the pitch drops under a few pixels.
// x: line mask 0..1, y: a slow turquoise→gold tone selector. Zero textures.
vec2 wbCaustic(vec2 p, float t) {
  p /= ${f(WB_CAUSTIC.pitchM)};
  float a = sin(dot(p, vec2(0.94, 0.34)) * 2.1 + t * 1.15);
  float b = sin(dot(p, vec2(-0.41, 0.91)) * 2.5 - t * 0.95);
  float c = sin(dot(p, vec2(0.28, -0.96)) * 1.7 + t * 0.7 + 1.3 * a);
  float s = a + b + c;
  float fw = fwidth(s) + 1e-3;
  float line = 1.0 - smoothstep(${f(WB_CAUSTIC.lineW)} - fw, ${f(WB_CAUSTIC.lineW)} + fw, abs(s));
  float fade = wbCarveFade(fwidth(p.x) * 0.5);
  return vec2(mix(0.18, line, fade), 0.5 + 0.5 * sin(p.x * 0.6 - p.y * 0.4 + t * 0.3));
}
// A face's in-plane coordinates: u runs along the dominant horizontal axis (stable on boxes, a joint on round towers),
// v is world height (walls). Horizontal surfaces use world xz.
vec2 wbFaceUv(vec3 wp, vec3 n) {
  float u = abs(n.x) > abs(n.z) ? wp.z : wp.x;
  return abs(n.y) > 0.7 ? wp.xz : vec2(u, wp.y);
}
`;

export interface WoodblockProgramOptions {
  /** Instanced geometry (cells may instance repeated kit). Three defines USE_INSTANCING itself; recorded for keys. */
  objectAttr?: boolean | undefined;
  map?: boolean | undefined;
  alphaCut?: boolean | undefined;
  /** The geometry carries recovered kit pattern ids (`_wbpattern`); hb_wb_arch only. */
  patternAttr?: boolean | undefined;
  /** Instanced HBVG flora (`aVegMeta`, `_sway`, `_wbleaf`); hb_wb_foliage only. */
  veg?: boolean | undefined;
}

/**
 * WB_VEG — the instanced woodblock flora (hb_wb_foliage over vegetation.glb prototypes × archipelago-flora.bin):
 *   leaf     `_wbleaf` per vertex: bark (warm cedar, never leafless), deciduous, evergreen, blossom (the almonds)
 *   season   uFoliage / uSeasonPhase: almond blossom pales toward WB_VEG_SEASON.blossom in spring, deciduous crowns turn
 *            toward the ochre WB_VEG_SEASON.autumn (never the alarm scarlet), evergreens cool a touch in winter, and
 *            in late autumn / winter (hbLeafFall timing) deciduous crowns re-print in a dormant umber (WB_VEG_SEASON.winter)
 *            and the almonds in a pale frost-sage (WB_VEG_SEASON.frost), each at its own value: whole silhouettes, never
 *            a discarded fragment, so the crown always matches the default-depth key shadow it casts
 *   sway     the kit's gust sway (sway.ts hbSway) in world space, scaled by the record's swayGain (aVegMeta.z)
 *   tint     the record's luma (aVegMeta.y: ground AO × ±14 % individuality) and a small per-seed hue drift
 *   ink      one object id per tree (protoId × seed) so neighbouring crowns ink their silhouettes; thin like all foliage
 */
export const WB_VEG_LEAF = { bark: 0, deciduous: 1, evergreen: 2, blossom: 3 } as const;
export const WB_VEG_SEASON = { autumn: "#b8862f", blossom: "#f4e1d8", winter: "#7d6a50", frost: "#a9b29b", winterCool: 0.14, dormant: 0.72 } as const;

/** Defines that select a kind's branch; HB_LITE is added by the material owner per tier. */
export function woodblockDefines(kind: WoodblockKind, opts: WoodblockProgramOptions = {}): Record<string, string> {
  const d: Record<string, string> = { [`WB_${kind.toUpperCase()}`]: "" };
  if (opts.objectAttr) d.WB_OBJECT_ATTR = "";
  if (opts.map) d.WB_MAP = "";
  if (opts.alphaCut) d.WB_ALPHA_CUT = "";
  if (opts.patternAttr && kind === "arch") d.WB_PATTERN_ATTR = "";
  if (opts.veg && kind === "foliage") d.WB_VEG = "";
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
#ifdef WB_PATTERN_ATTR
in float _wbpattern;
out float vWbPattern;
#endif
#ifdef WB_VEG
in vec4 aVegMeta;
in float _wbleaf;
out vec3 vWbVeg;
${SWAY_VERTEX_DECL}
#endif
void main() {
  vec4 local = vec4(position, 1.0);
  vec3 n = normal;
#ifdef USE_INSTANCING
  local = instanceMatrix * local;
  // exact inverse-transpose of an orthogonal TRS (sway.ts twin): a non-uniform scaleXZ / scaleY never bends the normal
  vec3 ic0 = instanceMatrix[0].xyz, ic1 = instanceMatrix[1].xyz, ic2 = instanceMatrix[2].xyz;
  n = normalize(ic0 * (n.x / max(dot(ic0, ic0), 1e-6)) + ic1 * (n.y / max(dot(ic1, ic1), 1e-6)) + ic2 * (n.z / max(dot(ic2, ic2), 1e-6)));
#endif
  vec4 world = modelMatrix * local;
#ifdef WB_VEG
  // the gust sway bends the crown downwind (the default depth pass casts it still, by contract)
  if (_sway > 0.5) world.xyz += hbSway(world.xyz, _sway * 0.01 * aVegMeta.z);
  vWbVeg = vec3(_wbleaf, aVegMeta.y, fract(aVegMeta.x));
#endif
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
#if defined(WB_VEG)
  // one ink object per tree: protoId × seed byte hashed into the cell id range
  vWbObject = ${f(OBJECT_ID_FIRST)} + mod(floor(aVegMeta.x * 256.0) * 7.0, ${f(OBJECT_ID_LAST - OBJECT_ID_FIRST + 1)});
#elif defined(WB_OBJECT_ATTR)
  vWbObject = _objectid;
#else
  vWbObject = -1.0;
#endif
#ifdef WB_PATTERN_ATTR
  vWbPattern = _wbpattern;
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
uniform float uWbIsLantern;
#endif
uniform float uWbLadderRef;
#ifdef WB_PATTERN_ATTR
in float vWbPattern;
#endif
#ifdef WB_VEG
in vec3 vWbVeg;
uniform vec4 uFoliage;
uniform float uSeasonPhase;
const vec3 WB_VEG_AUTUMN = ${v3(linearOf(WB_VEG_SEASON.autumn))};
const vec3 WB_VEG_BLOSSOM = ${v3(linearOf(WB_VEG_SEASON.blossom))};
const vec3 WB_VEG_WINTER = ${v3(linearOf(WB_VEG_SEASON.winter))};
const vec3 WB_VEG_FROST = ${v3(linearOf(WB_VEG_SEASON.frost))};
// the kit's hbLeafFall: full winter, and the last weeks of autumn
float wbVegFall() { return clamp(uFoliage.w + uFoliage.z * smoothstep(0.84, 0.93, uSeasonPhase) * 0.55, 0.0, 1.0); }
#endif
uniform float uAtlasMix;
${WB_INK_GLSL}
${WB_TONE_GLSL}
${WB_SURFACE_PARS_GLSL}
${LAMP_WAVE_GLSL}
${WB_CARVE_GLSL}
#ifdef WB_FOLIAGE
// gamma-space HSL saturation of red-led pixels capped at ${WB_DUSK_BLOSSOM_SAT} (pastelCap mirrors it at k = 1)
vec3 wbPastelCap(vec3 c, float k) {
  if (k <= 0.0) return c;
  vec3 g = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
  float mx = max(g.r, max(g.g, g.b)), mn = min(g.r, min(g.g, g.b));
  float l = 0.5 * (mx + mn);
  float s = (mx - mn) / max(1.0 - abs(2.0 * l - 1.0), 1e-4);
  float warm = smoothstep(0.02, 0.08, g.r - max(g.g, g.b));
  if (s <= ${f(WB_DUSK_BLOSSOM_SAT)} || warm <= 0.0) return c;
  vec3 capped = pow(vec3(l) + (g - vec3(l)) * (${f(WB_DUSK_BLOSSOM_SAT)} / s), vec3(2.2));
  return mix(c, capped, warm * k);
}
#endif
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
  vec3 wp = vWbWorld;
#ifdef WB_VEG
  float leafK = floor(vWbVeg.x + 0.5);
  float leaf = step(0.5, leafK);
  float deciduous = leaf * (1.0 - step(abs(leafK - ${f(WB_VEG_LEAF.evergreen)}), 0.25));
  float seed = vWbVeg.z;
  albedo *= vWbVeg.y * mix(vec3(1.0), vec3(1.0) + 0.07 * (seed - 0.5) * vec3(1.0, 0.35, -0.7), leaf);
  float lum0 = wbLuma(albedo);
  // spring: the almond blossom pales toward a warm paper white
  float blossom = step(abs(leafK - ${f(WB_VEG_LEAF.blossom)}), 0.25);
  float fall = wbVegFall() * deciduous;
  albedo = mix(albedo, WB_VEG_BLOSSOM * max(lum0, 0.02) / wbLuma(WB_VEG_BLOSSOM) * 1.15, blossom * uFoliage.x * 0.55);
  // autumn: deciduous crowns turn ochre-amber at their own value, each tree at its own pace
  albedo = mix(albedo, WB_VEG_AUTUMN * max(lum0, 0.02) / wbLuma(WB_VEG_AUTUMN) * 1.08, deciduous * uFoliage.z * (0.45 + 0.5 * seed));
  // late autumn / winter: no leaf drops out (the crown stays one cohesive block, true to its depth shadow); the
  // deciduous crowns re-print in a dormant umber and the almonds in a pale frost-sage, each at the pigment's own value
  vec3 dormant = mix(WB_VEG_WINTER / wbLuma(WB_VEG_WINTER), WB_VEG_FROST / wbLuma(WB_VEG_FROST), blossom) * max(lum0, 0.02);
  albedo = mix(albedo, dormant, fall * ${f(WB_VEG_SEASON.dormant)});
  // winter: evergreen needles cool a touch toward the mood's shade
  albedo = mix(albedo, albedo * wbHue(uWbCoolShadow, 0.6), leaf * (1.0 - deciduous) * uFoliage.w * ${f(WB_VEG_SEASON.winterCool)});
#endif
#ifdef WB_FOLIAGE
  // carved needle-fan tufts: the mid / lit band edges are cut into clustered fans (light nudged ±0.09), so a crown
  // reads as a hand-cut foliage block, never a smooth blob; fades with its period
  vec3 tq = wp * vec3(0.9, 1.15, 0.9);
  float fan = sin(tq.x * 2.1 + 1.7 * sin(tq.z * 1.3)) * sin(tq.z * 1.9 + 1.4 * sin(tq.y * 1.6)) * sin(tq.y * 2.6 + 0.8 * tq.x);
  float tuftFade = wbCarveFade(fwidth(tq.x * 0.33) + fwidth(tq.y * 0.42));
  light = clamp(light + 0.09 * fan * tuftFade * smoothstep(0.22, 0.5, light), 0.0, 1.0);
#endif
#if defined(WB_TERRAIN) || defined(WB_ARCH)
  float steep = smoothstep(0.35, 0.8, 1.0 - abs(n.y));
  float wallUp = 1.0 - smoothstep(0.55, 0.9, n.y);
  vec2 fuv = wbFaceUv(wp, n);
#endif
#ifdef WB_TERRAIN
  // limestone / basalt strata: a crisp seam every ${f(WB_CARVE.strataM)} m of (gently undulating) elevation, and vertical
  // cleavage joints, staggered per stratum, on the steep dark basalt faces; both fade to mean pigment with distance
  float sh = (wp.y + 0.7 * sin(wp.x * 0.045 + wp.z * 0.031) + 0.45 * sin(wp.z * 0.07 - wp.x * 0.02)) / ${f(WB_CARVE.strataM)};
  float strata = wbSeam(sh, 0.04);
  float basalt = 1.0 - smoothstep(0.06, 0.2, wbLuma(albedo));
  float ju = fuv.x / ${f(WB_CARVE.jointM)};
  float joint = wbSeamW(ju + wbHash12(vec2(floor(sh), 3.7)), fwidth(ju), 0.035);
  albedo *= 1.0 - steep * (0.2 * strata + 0.14 * joint * basalt);
#endif
#ifdef WB_ARCH
  // procedural architectural carving, by recovered kit pattern (Blender Pharos / civic kit) or by pigment + attitude
  float lum = wbLuma(albedo), warmth = albedo.r / max(albedo.b, 1e-3);
#ifdef WB_PATTERN_ATTR
  float pid = floor(vWbPattern + 0.5);
  float isStone = step(abs(pid - ${f(KIT_PATTERNS.ashlar)}), 0.25) + 0.35 * step(abs(pid - ${f(KIT_PATTERNS.plain)}), 0.25);
  float isRoof = step(abs(pid - ${f(KIT_PATTERNS.tiles)}), 0.25) + step(abs(pid - ${f(KIT_PATTERNS.slate)}), 0.25);
  float isTimber = step(abs(pid - ${f(KIT_PATTERNS.boards)}), 0.25) + step(abs(pid - ${f(KIT_PATTERNS.planks_x)}), 0.25)
    + step(abs(pid - ${f(KIT_PATTERNS.planks_y)}), 0.25) + step(abs(pid - ${f(KIT_PATTERNS.strakes)}), 0.25);
  isStone *= 1.0 - smoothstep(0.7, 0.95, abs(n.y));
#else
  float isStone = (1.0 - smoothstep(0.35, 0.6, abs(n.y))) * smoothstep(0.15, 0.3, lum);
  float isRoof = smoothstep(0.3, 0.55, n.y) * (1.0 - smoothstep(0.92, 0.98, n.y)) * (1.0 - smoothstep(0.06, 0.14, lum)) * (1.0 - step(1.3, warmth));
  float isTimber = smoothstep(1.8, 2.6, warmth) * (1.0 - smoothstep(0.1, 0.2, lum)) * (1.0 - isRoof);
#endif
  // staggered ${f(WB_CARVE.courseM)} m ashlar courses: faint sumi mortar ticks and ±${Math.round(WB_CARVE.blockVar * 100)} % warm mineral block variation
  float row = fuv.y / ${f(WB_CARVE.courseM)};
  float colu = fuv.x / ${f(WB_CARVE.blockM)};
  float colm = colu + 0.5 * mod(floor(row), 2.0);
  float colFw = fwidth(colu);
  float mortar = max(wbSeam(row, 0.03), wbSeamW(colm, colFw, 0.016));
  float blockK = wbCarveFade(colFw) * isStone;
  albedo *= 1.0 + ${f(2 * WB_CARVE.blockVar)} * (wbHash12(floor(vec2(row, colm))) - 0.5) * blockK * vec3(1.0, 0.97, 0.92);
  albedo = mix(albedo, albedo * 0.55 * wbHue(uWbInkShadow, 0.6), mortar * isStone * 0.42);
  // slate / tile roofs: rhythmic fluted ribs down the pitch, faint tile courses across it
  vec2 rt = normalize(vec2(-n.z, n.x) + vec2(1e-4, 0.0));
  float rib = dot(wp.xz, rt) / ${f(WB_CARVE.ribM)};
  float flute = (0.5 + 0.5 * cos(6.2831853 * rib)) * wbCarveFade(fwidth(rib));
  albedo *= 1.0 - isRoof * (0.16 * flute + 0.1 * wbSeam(wp.y / 0.36, 0.05));
  // cedar / Bengara timber: elongated mokume grain along the beam (horizontal on walls)
  float gv = fuv.y / ${f(WB_CARVE.grainM)} + 0.35 * sin(fuv.x * 0.7) + 0.2 * sin(fuv.x * 1.9 + fuv.y * 3.0);
  // centred on 0: as the grain fades with distance the cedar returns to its mean pigment, never a dark bias
  float grain = 0.5 * sin(6.2831853 * gv) * wbCarveFade(fwidth(gv));
  albedo *= 1.0 + isTimber * 0.14 * grain;
#endif
#if defined(WB_TERRAIN) || defined(WB_ARCH)
  // vertical sea-to-crest bokashi: a wet salt-darkened Prussian-indigo toe at the waterline rising into sunlit ivory
  float toe = (1.0 - smoothstep(0.3, ${f(WB_CARVE.tideTop)}, wp.y)) * wallUp;
  float crestK = smoothstep(${f(WB_CARVE.tideTop * 2)}, ${f(WB_CARVE.crestY)}, wp.y) * (1.0 - uNight);
  albedo = mix(albedo, albedo * 0.58 * wbHue(WB_TIDE, 0.75), toe * 0.55);
  albedo = mix(albedo, albedo * 1.06 * wbHue(WB_IVORY, 0.6), crestK * 0.45);
#endif
  vec3 col = wbRamp(albedo, light, uWbInkShadow, uWbCoolShadow, uWbSunTint, uWbPaperHi);
#if defined(WB_TERRAIN) || defined(WB_ARCH)
  // 45° sumi chisel hatching inside the deep shadow cores (band 0): world-stabilised on the face, thinning out with
  // distance and gone at Atlas altitude, so near shadows print as carved inked block, never flat grey
  vec2 hq = fuv / ${f(WB_CARVE.hatchM)};
  float hx = hq.x + hq.y;
  float hatch = wbSeam(hx, 0.13) * wbCarveFade(fwidth(hx) * 1.3);
  float coreK = 1.0 - wbStep(light, ${f(WOODBLOCK_BANDS[0])} * 0.8);
  col = mix(col, uWbInkShadow * 0.85, hatch * coreK * 0.32 * (1.0 - uAtlasMix) * (1.0 - 0.6 * uNight));
#endif
  // Golden-dusk bounced sky-glow: backlit limestone & cliffs catch warm parchment sunset light instead of cool mint-sage
  float clearSky = smoothstep(0.50, 0.92, uAizuriSat);
  float duskBounce = (1.0 - uNight) * clearSky * (1.0 - smoothstep(0.14, 0.45, uSunDir.y));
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
  // luminous soffits: downward faces (Heptastadion cedar coffers, arch undersides, eaves) catch the sea's warm
  // turquoise-and-gold bounce by day instead of printing a black ceiling (strongest just above the water)
  float soffit = smoothstep(0.15, 0.6, -n.y);
  float dayK = (1.0 - uNight) * smoothstep(-0.05, 0.25, uSunDir.y);
  float glint = 0.5 + 0.5 * sin(wp.x * 0.8 + uTime * 1.3) * sin(wp.z * 0.7 - uTime * 1.1);
  vec3 bounce = albedo * 0.6 * wbHue(mix(WB_SOFFIT_TURQ, WB_SOFFIT_GOLD, glint * 0.6), 0.65);
  col = mix(col, bounce, soffit * dayK * mix(0.45, 0.8, 1.0 - smoothstep(4.0, 24.0, wp.y)));
  // animated Waterline caustics dancing on the cedar coffers and the lower fluted piers (day only, clear sky; Law 4:
  // exactly 0 at night), the soffit's to its height cap, the walls' close above the water
  float wallC = steep * exp(-max(wp.y, 0.0) / ${f(WB_CAUSTIC.wallFoldM)}) * (1.0 - smoothstep(${f(WB_CAUSTIC.wallTopM - 8)}, ${f(WB_CAUSTIC.wallTopM)}, wp.y));
  float softC = soffit * (1.0 - smoothstep(${f(WB_CAUSTIC.softHeightM - 10)}, ${f(WB_CAUSTIC.softHeightM)}, wp.y)) * mix(1.0, 0.68, smoothstep(10.0, 22.0, wp.y));
  float causticK = max(softC, wallC) * dayK * clearSky * (1.0 - uAtlasMix);
  // a uniform branch (sun, night, sky and altitude only): dark nights and the Atlas skip it; fwidth stays defined
  if (dayK * clearSky * (1.0 - uAtlasMix) > 0.002) {
    vec2 cq = wbCaustic(abs(n.y) > 0.5 ? wp.xz : fuv, uTime);
    vec3 cTint = mix(WB_SOFFIT_TURQ, WB_SOFFIT_GOLD, smoothstep(0.35, 0.65, cq.y));
    col += albedo * wbHue(cTint, 0.7) * cq.x * causticK * ${f(WB_CAUSTIC.gain)};
  }
#endif
  // baked vertex AO (COLOR_0.a): a cool woodblock tint, never a black multiply
  float ao = clamp(vWbColor.a, 0.0, 1.0);
  col *= mix(0.62 * wbHue(uWbCoolShadow, 0.5), vec3(1.0), smoothstep(0.15, 0.85, ao));
  col *= uWbValue;
  // sun-facing cream-gold rim on eligible crests, eaves and arches (shadowed faces & storms never catch it)
  float crest = smoothstep(0.05, 0.55, n.y + 0.35);
  float goldK = uWbGold * crest;
  float rim = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0) * smoothstep(0.0, 0.3, ndl) * shadow * goldK * (1.0 - smoothstep(0.15, 0.7, uNight)) * clearSky;
  col += uWbRim * rim * ${f(WB_RAMP.rim)};
  // lantern pools: up-facing ground and, under hanging arch lamps, the down-facing coffers; at night bound the pool
  // addition on non-emissive brass/stone/pavilion faces under Law 4 (<= 0.21 * finished beacon) so no fixture trim
  // or shore pavilion pediment flares past the decorative lamp rung
  float poolFace = max(smoothstep(0.1, 0.6, n.y + 0.4), ${f(WB_SOFFIT_LANTERN)} * smoothstep(0.15, 0.6, -n.y));
  vec3 poolAdd = wbLanternPool(vWbWorld) * poolFace * ao;
  float poolRoom = max(0.21 * uWbLadderRef - wbLuma(col), 0.0);
  col += mix(poolAdd, poolAdd * min(1.0, poolRoom / max(wbLuma(poolAdd), 1e-4)), smoothstep(0.2, 0.7, uNight));
#ifdef WB_EMISSIVE
  // windows, lanterns, civic fires: decorative lanterns follow the lamp wave (uLampArrive / hbLampGlow) so housings,
  // sprites and water bars ignite together; capped on the night ladder (display-referred)
  float waveG = hbLampGlow(uWindowGlow, hbLampRank(vWbWorld, hbLampJitter(vWbWorld.xz)));
  float glow = smoothstep(0.02, 0.6, uWbIsLantern > 0.5 ? waveG : uWindowGlow);
  vec3 e = uWbEmissive * glow;
  float el = wbLuma(e) * uWbExposure;
  e *= min(1.0, uWbEmissiveCap * uWbLadderRef / max(el, 1e-4));
  col = mix(col, col * 0.35, glow) + e * uWbExposure;
#endif
  col = wbAizuri(col, uAizuriSat);
  // bokashi: the air graded in flat planes toward the horizon (warm apricot air at golden dusk, never clinical mint)
  float dist = length(vWbWorld - cameraPosition);
  float air = 1.0 - exp(-dist * uWbFog);
  air = (floor(air * 4.0) + smoothstep(0.35, 0.65, fract(air * 4.0))) * 0.25;
  vec3 hazeCol = mix(uWbHaze, uWbSunTint * 0.92, duskBounce * 0.55);
  float hazeK = air * 0.55;
#ifdef WB_EMISSIVE
  // Law 4, after the haze: the rung bounds the finished pixel (lit housing, its own lantern pool AND the veil), so
  // neither the white body nor a warm dusk veil carries a lamp past it. Only the lamp's body is scaled into the room
  // the veil leaves under the rung (emissiveAfterHaze mirrors it); a lamp in a bright veil never prints darker than it.
  vec3 veil = hazeCol * hazeK;
  vec3 body = col * (1.0 - hazeK);
  float room = max(uWbEmissiveCap * uWbLadderRef - wbLuma(veil), 0.0);
  col = body * mix(1.0, min(1.0, room / max(wbLuma(body), 1e-4)), glow) + veil;
#else
  col = mix(col, hazeCol, hazeK);
#endif
#ifdef WB_FOLIAGE
  // Law 3 at golden dusk: the warm sun plane and apricot air never push almond blossom out of pastel peach
  col = wbPastelCap(col, smoothstep(0.02, 0.2, max(duskBounce, uWbDusk * clearSky)));
#endif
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
  patternAttr?: boolean | undefined;
  /** WB_VEG instanced flora: the world uniforms it adds (uSwayWind, uSwayTime, uSwayK, uSwayGust, uFoliage, uSeasonPhase). */
  veg?: WoodblockUniforms | undefined;
}

/** Builds one woodblock surface program (GLSL3). Per-material uniforms are fresh; world/mood uniforms are shared. */
export function createWoodblockSurface(p: WoodblockSurfaceParams): THREE.ShaderMaterial {
  const flags = WOODBLOCK_KIND_FLAGS[p.kind];
  const opts: WoodblockProgramOptions = {
    objectAttr: p.objectAttr, map: !!p.map, alphaCut: p.alphaCut !== undefined, patternAttr: p.patternAttr, veg: !!p.veg && p.kind === "foliage",
  };
  const defines = woodblockDefines(p.kind, opts);
  if (p.lite) defines.HB_LITE = "";
  const uniforms: WoodblockUniforms = {
    uWbDusk: { value: 0 },
    uWbShadowK: { value: new THREE.Vector4(0.2, 4, 0, 0) },
    uAtlasMix: woodblockGlobals.uAtlasMix,
    uWbLadderRef: woodblockGlobals.uWbLadderRef,
    ...p.shared,
    ...(opts.veg ? p.veg : {}),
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
    const fallback = role === "window" ? WB_WINDOW_TINT : WOODBLOCK_TOKENS.paperRim;
    uniforms.uWbEmissive = { value: (p.emissive?.color ?? new THREE.Color(fallback)).clone() };
    uniforms.uWbEmissiveCap = { value: EMISSIVE_CAPS[EMISSIVE_ROLES[role]] };
    // the lamp-wave role is explicit: a calibrated window cap must never be mistaken for a lantern's
    uniforms.uWbIsLantern = { value: role === "lantern" ? 1 : 0 };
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
