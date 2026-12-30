/**
 * Standalone GLSL3 surface programs for the v3 woodblock press (loaded lazily with WoodblockMaterials).
 * Kept separate from shaders/woodblock.ts so shared constants and uniforms never pull 60 KiB of surface
 * shader strings into the eager harbour-app chunk.
 */
import * as THREE from "three";
import { LAMP_WAVE_GLSL } from "../../lights/lamp-wave";
import { WOODBLOCK_TOKENS, WB_FINISHED_BEACON } from "../woodblock-palette";
import { BEAM_LIGHT_GLSL } from "../../beam/beam-light-glsl";
import { SWAY_VERTEX_DECL } from "../sway";
import { runupUniforms, WB_SWASH_GLSL } from "../runup";
import { DRY_SEASON_GLSL, SPRING_TURF_GLSL, STRAW, STRAW_GLSL } from "../ground-year";
import {
  WOODBLOCK_BANDS, WB_RAMP, WB_SHADOW_WASH, WB_ARCH_WRAP, WB_BERO_AI, WB_AERIAL, WB_DUSK_PARCHMENT, WB_DUSK_PARCHMENT_MIX, WB_DUSK_PARCHMENT_LIFT, WB_DUSK_TOP_BOUNCE, WB_LANTERN_HONEY, WB_LANTERN_HONEY_PULL, WB_CARVE, WB_CAUSTIC, WB_MIZU_AKARI, WB_PROXIMITY, WB_INK_IN, WB_PAVING, WB_CLIFF, WB_SNOW, WB_SOFFIT_LANTERN, KIT_PATTERNS, WB_KIRA, WB_BEAM_PRINT, WOODBLOCK_PROGRAMS, WOODBLOCK_OBJECT_IDS, OBJECT_ID_FIRST, OBJECT_ID_LAST, WOODBLOCK_KIND_FLAGS, WB_DECOR_RUNG, WB_WINDOW_TINT, WB_WINDOW_TINT_FLOOR, WB_WINDOW_PANE, EMISSIVE_ROLES, EMISSIVE_CAPS, WB_DUSK_BLOSSOM_SAT, WB_PASTEL_HUE, woodblockGlobals, WB_LIGHTNING, linearOf, WB_INK_GLSL, WB_TONE_GLSL, WB_SURFACE_PARS_GLSL, WB_CARVE_GLSL, WB_SCARLET_GUARD_GLSL, WB_ALARM_LIGHT_GLSL, WB_METAL_GLSL, WB_FOLIAGE_LIGHT_CAP, WB_VEG_LEAF, WB_VEG_SEASON, WB_VEG_PROTO, WB_EVERGREEN_SEASON, WB_PINE_TIERS, WB_TERRAIN_CRAFT, WB_LAWN_YEAR, WB_NIGHT_PALE, WB_GC_PIGMENTS, WB_GC_SEASON, WB_GC_GROUND, WB_GC_STIFFNESS, WB_GC_FADE, WB_GC_EVERGREEN, WB_GC_INK, WB_GC_ROOT_AO, WB_GC_NIGHT_Y, WB_GC_PROGRAM, WB_GC_POSE_GLSL,
  type WoodblockKind, type EmissiveRole, type WoodblockProgramOptions,
} from "./woodblock";

const LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];
const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : v.toPrecision(6).replace(/0+$/, "").replace(/\.$/, ".0"));
const GC_ORDER = ["grass", "understory", "maquis", "flowers", "rocks", "coastal", "urban"] as const;
const gcVec3s = (keyOf: (i: number) => string) => GC_ORDER.map((_, i) => v3(linearOf(keyOf(i)))).join(", ");
const v3 = (c: readonly number[]) => `vec3(${f(c[0])}, ${f(c[1])}, ${f(c[2])})`;

/** WB_GC vertex declarations: instance attributes, pigments, seasons, fade and the flower scale. */
const WB_GC_VERT_DECL = /* glsl */ `
in float aBladeT;
in float aPart;
in vec4 aInstPos;
in vec4 aInstGround;
in vec4 aInstMeta;
uniform vec4 uFoliage;
uniform float uWbFlowerScale;
out vec3 vWbGc;
${WB_GC_POSE_GLSL}
const vec2 WB_GC_FADE[7] = vec2[7](${WB_GC_FADE.map((d) => `vec2(${f(d[0])}, ${f(d[1])})`).join(", ")});
const float WB_GC_STIFF[7] = float[7](${WB_GC_STIFFNESS.map(f).join(", ")});
const vec3 WB_GC_ROOT[7] = vec3[7](${gcVec3s((i) => WB_GC_PIGMENTS[GC_ORDER[i]].root)});
const vec3 WB_GC_TIP[7] = vec3[7](${gcVec3s((i) => WB_GC_PIGMENTS[GC_ORDER[i]].tip)});
const vec3 WB_GC_DUFF = ${v3(linearOf(WB_GC_PIGMENTS.understory.duff))};
const vec3 WB_GC_CHERRY = ${v3(linearOf(WB_GC_PIGMENTS.flowers.cherry))};
const vec3 WB_GC_PLUM = ${v3(linearOf(WB_GC_PIGMENTS.flowers.plum))};
const vec3 WB_GC_POT = ${v3(linearOf(WB_GC_PIGMENTS.urban.pot))};
const vec3 WB_GC_CURB = ${v3(linearOf(WB_GC_PIGMENTS.urban.curb))};
const vec3 WB_GC_AUTUMN = ${v3(linearOf(WB_GC_SEASON.autumn))};
const vec3 WB_GC_UMBER = ${v3(linearOf(WB_GC_SEASON.umber))};
const vec3 WB_GC_FROST = ${v3(linearOf(WB_GC_SEASON.frost))};
float wbGcLuma(vec3 c) { return dot(c, ${v3(LUMA)}); }
vec3 wbGcAt(vec3 c, float y) { return c * (max(y, 0.02) / wbGcLuma(c)); }
// the baked ground under the instance (linear, AO folded): rocks take its tone at its own (bounded) value, plant roots a
// bounded share at a value pulled halfway toward the ground (lighter, never detached dark specks)
vec3 wbGcGround(vec3 c, vec3 g, float w, bool rock) {
  float gy = wbGcLuma(g);
  if (gy < 1e-3 || w <= 0.0) return c;
  float yc = wbGcLuma(c);
  float y = rock ? clamp(gy, ${f(WB_GC_GROUND.rockY[0])}, ${f(WB_GC_GROUND.rockY[1])}) : clamp(0.5 * (yc + gy), yc * 0.8, yc * 1.35);
  return mix(c, g * (y / gy), w);
}
// groundCoverPigment twin: shin-hanga pigment by archetype / part / height, cohesive luminance-preserving seasons
vec3 wbGcPigment(int a, float part, float bt, float v, vec3 g) {
  float t = smoothstep(0.05, 0.95, bt);
  vec3 c = mix(WB_GC_ROOT[a], WB_GC_TIP[a], t);
  float plant = 1.0;
  if (a == 4) { c = mix(WB_GC_ROOT[4], WB_GC_TIP[4], smoothstep(0.35, 0.75, v)); plant = 0.0; }
  else if (a == 1 && part < 0.5) c = WB_GC_DUFF;
  else if (a == 3 && part > 0.5) c = mix(WB_GC_CHERRY, WB_GC_PLUM, smoothstep(0.3, 0.7, v));
  else if (a == 6 && part < 0.5) { c = v > 0.78 ? WB_GC_CURB : WB_GC_POT; plant = 0.0; }
  else if (a == 6) c = mix(WB_GC_ROOT[6], WB_GC_TIP[6], step(0.46, v) * smoothstep(0.52, 0.9, bt));
  if (a == 4) c = wbGcGround(c, g, ${f(WB_GC_GROUND.rock)}, true);
  else if (plant > 0.5 && !(a == 3 && part > 0.5)) c = wbGcGround(c, g, ${f(WB_GC_GROUND.root)} * (1.0 - t), false);
  if (plant > 0.5) {
    c *= 1.0 + ${f(WB_GC_SEASON.springLift)} * uFoliage.x;
    float y0 = wbGcLuma(c);
    // P2-04 summer: the sward's tips cure toward the meadow straw (ground-year STRAW) at their own value
    if (a == 0) c = mix(c, wbGcAt(${STRAW_GLSL}, y0), uFoliage.y * ${f(WB_GC_SEASON.summerStraw)} * t);
    c = mix(c, wbGcAt(WB_GC_AUTUMN, y0), uFoliage.z * ${f(WB_GC_SEASON.autumnMix)});
    // evergreen maquis karikomi and coastal reeds: only a subtle cool frost wash (never the dormant umber)
    bool evergreen = ${WB_GC_EVERGREEN.map((i) => `a == ${i}`).join(" || ")};
    vec3 winter = evergreen ? wbGcAt(WB_GC_FROST, y0) : mix(wbGcAt(WB_GC_UMBER, y0), wbGcAt(WB_GC_FROST, y0), t);
    c = mix(c, winter, uFoliage.w * (evergreen ? ${f(WB_GC_SEASON.evergreenWinterMix)} : ${f(WB_GC_SEASON.winterMix)}));
  }
  return c * (0.92 + 0.16 * v);
}
`;

/** WB_GC vertex body: replaces the instanced/local transform with the HBGC instance frame, gust sway and fade. */
const WB_GC_VERT_MAIN = /* glsl */ `
  float gcArchF = wbGcArch(aInstMeta);
  int gcA = int(clamp(gcArchF, 0.0, 6.0));
  float gcVar = aInstMeta.z;
  float gcPhase = fract(floor(aInstMeta.w * 255.0 + 0.5) * 0.03125);
  vec3 gcTn = wbGcTerrainN(aInstMeta);
  float gcDist = length(cameraPosition - aInstPos.xyz);
  float gcVis = (1.0 - smoothstep(WB_GC_FADE[gcA].x, WB_GC_FADE[gcA].y, gcDist)) * (gcA == 3 ? uWbFlowerScale : 1.0);
  // rocks keep a static pose (no viewer-distance shrink / sink): their key-shadow depth twin poses them identically
  // (createWoodblockRockDepthMaterial) and the CPU far cull hides them past HBGC_FAR_CULL_ALL_DISTANCE
  if (gcA == 4) gcVis = 1.0;
  mat3 gcM = wbGcFrame(aInstPos.w, (0.4 + aInstGround.w * 1.2) * max(gcVis, 1e-3), gcTn, WB_GC_FOLLOW[gcA]);
  vec4 world = modelMatrix * vec4(aInstPos.xyz + gcM * position - vec3(0.0, (1.0 - gcVis) * 0.14, 0.0), 1.0);
  // gust sway on the plant archetypes only (rocks, pots and curbs stay rigid), tip-weighted, each tuft on its own phase
  float gcSway = WB_GC_STIFF[gcA] * aBladeT * aBladeT * (0.75 + 0.5 * gcPhase);
  if (gcSway > 1e-3) world.xyz += hbSway(world.xyz, gcSway);
  // roots inherit the terrain normal (no crease ink where a tuft meets its lawn); tips tilt toward their own geometry
  vec3 gcGeomN = wbGcNormal(gcM, n);
  float gcNormMix = (gcA == 0 || gcA == 3) ? smoothstep(0.12, 0.95, aBladeT) * 0.62
    : gcA == 1 ? (aPart < 0.5 ? 0.25 : smoothstep(0.08, 0.92, aBladeT) * 0.68)
    : (gcA == 2 || gcA == 5) ? mix(0.18, 0.85, smoothstep(0.0, 0.75, aBladeT)) : 0.92;
  n = normalize(mix(gcTn, gcGeomN, gcNormMix));
  float gcRigid = (gcA == 4 || (gcA == 6 && aPart < 0.5)) ? 1.0 : 0.0;
  // ground AO: tuft roots and rock feet sink into the lawn's cool shade
  float gcAo = gcRigid > 0.5 ? mix(0.6, 1.0, smoothstep(-0.08, 0.12, position.y)) : mix(${f(WB_GC_ROOT_AO)}, 1.0, smoothstep(0.0, 0.7, aBladeT));
  vWbColor = vec4(wbGcPigment(gcA, aPart, aBladeT, gcVar, aInstGround.rgb), gcAo);
  vWbGc = vec3(aBladeT, gcRigid, gcVar);
`;

/** Defines that select a kind's branch; HB_LITE is added by the material owner per tier. */
export function woodblockDefines(kind: WoodblockKind, opts: WoodblockProgramOptions = {}): Record<string, string> {
  const d: Record<string, string> = { [`WB_${kind.toUpperCase()}`]: "" };
  if (opts.objectAttr) d.WB_OBJECT_ATTR = "";
  if (opts.map) d.WB_MAP = "";
  if (opts.alphaCut) d.WB_ALPHA_CUT = "";
  if (opts.patternAttr && kind === "arch") d.WB_PATTERN_ATTR = "";
  if (opts.gc && kind === "foliage") d.WB_GC = "";
  else if (opts.veg && kind === "foliage") d.WB_VEG = "";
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
#ifdef WB_EMISSIVE
// P1-13 window panes (prepareWindowGeometry): hbWin = (u, v, width m, height m), hbWinC = the pane centre; lanterns and
// civic glass have neither (defaultAttributeValues zero them, so vWbPane.w = 0 there)
in vec4 hbWin;
in vec3 hbWinC;
out vec4 vWbPane;
#endif
#ifdef WB_VEG
in vec4 aVegMeta;
in float _wbleaf;
out vec4 vWbVeg;
#endif
#if defined(WB_VEG) || defined(WB_GC)
${SWAY_VERTEX_DECL}
#endif
#ifdef WB_GC
${WB_GC_VERT_DECL}
#endif
void main() {
  vec4 local = vec4(position, 1.0);
  vec3 n = normal;
#ifdef WB_GC
${WB_GC_VERT_MAIN}
#else
#ifdef USE_INSTANCING
  local = instanceMatrix * local;
  // exact inverse-transpose of an orthogonal TRS (sway.ts twin): a non-uniform scaleXZ / scaleY never bends the normal
  vec3 ic0 = instanceMatrix[0].xyz, ic1 = instanceMatrix[1].xyz, ic2 = instanceMatrix[2].xyz;
  n = normalize(ic0 * (n.x / max(dot(ic0, ic0), 1e-6)) + ic1 * (n.y / max(dot(ic1, ic1), 1e-6)) + ic2 * (n.z / max(dot(ic2, ic2), 1e-6)));
#endif
  vec4 world = modelMatrix * local;
#endif
#ifdef WB_VEG
  // the gust sway bends the crown downwind (the default depth pass casts it still, by contract)
  if (_sway > 0.5) world.xyz += hbSway(world.xyz, _sway * 0.01 * aVegMeta.z);
  // x leaf class, y record luma, z seed, w the HBVG prototype id (species: WB_VEG_PROTO)
  vWbVeg = vec4(_wbleaf, aVegMeta.y, fract(aVegMeta.x), floor(aVegMeta.x));
#endif
  vWbWorld = world.xyz;
  vWbNormal = normalize(mat3(modelMatrix) * n);
  vWbViewNormal = normalize(mat3(viewMatrix) * vWbNormal);
#if defined(WB_GC)
  // (vWbColor: the pigment and ground AO written by the instance frame above)
#elif defined(USE_COLOR_ALPHA)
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
  // Remap any attribute past OBJECT_ID_LAST into [OBJECT_ID_FIRST, OBJECT_ID_LAST] so baked scenery never overlaps fleet IDs
  vWbObject = _objectid > ${f(OBJECT_ID_LAST + 0.5)}
    ? ${f(OBJECT_ID_FIRST)} + mod(floor(_objectid + 0.5) - ${f(OBJECT_ID_FIRST)}, ${f(OBJECT_ID_LAST - OBJECT_ID_FIRST + 1)})
    : _objectid;
#else
  vWbObject = -1.0;
#endif
#ifdef WB_PATTERN_ATTR
  vWbPattern = _wbpattern;
#endif
#ifdef WB_EMISSIVE
  // the pane's own hash (windowPaneHash twin): every vertex of a pane shares hbWinC, so the whole pane takes one value
  vec3 ph = fract(hbWinC * vec3(0.1031, 0.1030, 0.0973));
  ph += dot(ph, ph.yzx + 33.33);
  vWbPane = vec4(hbWin.xy, fract((ph.x + ph.y) * ph.z), step(1e-4, hbWin.z));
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
in vec4 vWbPane;
const vec3 WB_LANTERN_HONEY = ${v3(linearOf(WB_LANTERN_HONEY))};
#endif
uniform float uWbLadderRef;
uniform float uWbDetail;
// P1-A the motion gate (1 full, 0 reduced) and the kira-zuri clock it drives (frozen under reduced motion)
uniform float uWbMotion, uWbKiraT;
// P2-05 yukigesho: the snow lying, 0..1 (woodblockGlobals.uSnowCover, SeasonSystem); read only as a uniform branch
uniform float uSnowCover;
const vec3 WB_SNOW_MANTLE = ${v3(linearOf(WB_SNOW.mantle))};
const vec3 WB_SNOW_LAWN = ${v3(linearOf(WB_SNOW.lawn))};
#ifdef WB_PATTERN_ATTR
in float vWbPattern;
#endif
#if defined(WB_FOLIAGE) || defined(WB_TERRAIN)
// season weights (spring, summer, autumn, winter) and the calendar phase: every crown's year (the baked hero niwaki on
// the base program included) and the terrain lawns' year
uniform vec4 uFoliage;
uniform float uSeasonPhase;
#endif
#ifdef WB_FOLIAGE
const vec3 WB_EVG_SHOOT = ${v3(linearOf(WB_EVERGREEN_SEASON.shoot))};
const vec3 WB_EVG_JADE = ${v3(linearOf(WB_EVERGREEN_SEASON.jade))};
const vec3 WB_EVG_MATSU = ${v3(linearOf(WB_EVERGREEN_SEASON.matsu))};
const vec3 WB_EVG_BRONZE = ${v3(linearOf(WB_EVERGREEN_SEASON.bronze))};
#endif
#ifdef WB_VEG
in vec4 vWbVeg;
const vec3 WB_VEG_GINKGO = ${v3(linearOf(WB_VEG_SEASON.ginkgo))};
const vec3 WB_VEG_ALMOND_LEAF = ${v3(linearOf(WB_VEG_SEASON.almondLeaf))};
const vec3 WB_VEG_AUTUMN = ${v3(linearOf(WB_VEG_SEASON.autumn))};
const vec3 WB_VEG_AUTUMN_DARK = ${v3(linearOf(WB_VEG_SEASON.autumnDark))};
const vec3 WB_VEG_BLOSSOM = ${v3(linearOf(WB_VEG_SEASON.blossom))};
const vec3 WB_VEG_WINTER = ${v3(linearOf(WB_VEG_SEASON.winter))};
const vec3 WB_VEG_FROST = ${v3(linearOf(WB_VEG_SEASON.frost))};
// the kit's hbLeafFall: full winter, and the last weeks of autumn
float wbVegFall() { return clamp(uFoliage.w + uFoliage.z * smoothstep(0.84, 0.93, uSeasonPhase) * 0.55, 0.0, 1.0); }
#endif
#ifdef WB_GC
in vec3 vWbGc;   // x bladeT, y rigid (rock / pot / curb), z per-instance variation
#endif
#if defined(WB_VEG) || defined(WB_GC)
// P3-04 bokashi ink-in: 0 unprinted … 1 printed (the flora / ground-cover owner eases it as its lazy meshes attach)
uniform float uWbInkIn;
#endif
#ifdef WB_TERRAIN
const vec3 WB_LAWN_AUTUMN = ${v3(linearOf(WB_LAWN_YEAR.autumn))};
${DRY_SEASON_GLSL}
#endif
uniform float uAtlasMix;
${WB_INK_GLSL}
${WB_TONE_GLSL}
${LAMP_WAVE_GLSL}
${WB_SURFACE_PARS_GLSL}
${WB_CARVE_GLSL}
#if defined(WB_TERRAIN) || defined(WB_ARCH)
${WB_SWASH_GLSL}
#endif
#ifdef WB_FOLIAGE
// gamma-space HSL saturation of red-led pixels capped at ${WB_DUSK_BLOSSOM_SAT} (pastelCap mirrors it at k = 1)
vec3 wbPastelCap(vec3 c, float k) {
  if (k <= 0.0) return c;
  vec3 g = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
  float mx = max(g.r, max(g.g, g.b)), mn = min(g.r, min(g.g, g.b));
  float l = 0.5 * (mx + mn);
  float s = (mx - mn) / max(1.0 - abs(2.0 * l - 1.0), 1e-4);
  float warm = smoothstep(0.02, 0.08, g.r - max(g.g, g.b));
  // P2-04 blossom hues only (WB_PASTEL_HUE): golden ginkgo, ochre and straw (H >= 36°) keep their chroma at dusk
  float hDeg = mod((g.g - g.b) / max(mx - mn, 1e-6) * 60.0 + 360.0, 360.0);
  warm *= hDeg > 180.0 ? step(${f(WB_PASTEL_HUE.roseDeg)}, hDeg) : 1.0 - smoothstep(${f(WB_PASTEL_HUE.hueDeg[0])}, ${f(WB_PASTEL_HUE.hueDeg[1])}, hDeg);
  if (s <= ${f(WB_DUSK_BLOSSOM_SAT)} || warm <= 0.0) return c;
  vec3 capped = pow(vec3(l) + (g - vec3(l)) * (${f(WB_DUSK_BLOSSOM_SAT)} / s), vec3(2.2));
  return mix(c, capped, warm * k);
}
#endif
#ifndef WB_EMISSIVE
${WB_SCARLET_GUARD_GLSL}
// P1-A the Pharos beam's light on the stone (the Pharos lens glass, an emissive, patches its own copy in); uBeamCol, the
// PSI lamp's own colour, tells the alarm's scarlet from any other beam light
${BEAM_LIGHT_GLSL}
uniform vec3 uBeamCol;
${WB_ALARM_LIGHT_GLSL}
#endif
#ifdef WB_ARCH
${WB_METAL_GLSL}
#endif
// P1-01: the ramp's cool shade band (wbRamp at min(light, ${f(WB_SHADOW_WASH.shadeLight)}), same core and shade pigments): what a cast key
// shadow or a cloud shadow prints over a lit face, reached through the continuous shadow wash, never a band step
vec3 wbRampShade(vec3 albedo, float light, vec3 inkShadow, vec3 coolShadow, float w) {
  vec3 core = mix(albedo * 0.26 * wbHue(coolShadow, 0.7), inkShadow, ${f(WB_RAMP.coreInk)});
  vec3 shade = albedo * 0.54 * wbHue(coolShadow, 0.48);
  return mix(core, shade, wbStepW(min(light, ${f(WB_SHADOW_WASH.shadeLight)}), ${f(WOODBLOCK_BANDS[0])}, w));
}
// P1-06 bero-ai storm curve (beroAi mirrors it): the DEWS contraction pulls the darks almost wholly into Prussian indigo
// (${f(WB_BERO_AI.dark)}) and the pale stone less (${f(WB_BERO_AI.pale)}), luminance-weighted, instead of a flat 40 % neutral grey
vec3 wbBeroAi(vec3 c, float sat) {
  float y = wbLuma(c);
  vec3 toward = mix(vec3(y), y * WB_PRUSSIAN_HUE, mix(${f(WB_BERO_AI.dark)}, ${f(WB_BERO_AI.pale)}, smoothstep(${f(WB_BERO_AI.y[0])}, ${f(WB_BERO_AI.y[1])}, y)));
  return mix(toward, c, clamp(sat, 0.0, 1.0));
}
void main() {
  vec4 base = vec4(uWbBase, 1.0) * vec4(vWbColor.rgb, 1.0);
#ifdef WB_MAP
  base *= texture(uWbMap, vWbUv);
#endif
  // (the WB_ALPHA_CUT cut-out runs at the very end, after the last fwidth: derivatives stay defined across every 2×2 quad)
  vec3 n = normalize(vWbNormal);
  vec3 vn = normalize(vWbViewNormal);
#ifdef WB_FOLIAGE
  if (!gl_FrontFacing) { n = -n; vn = -vn; }
#endif
  vec3 V = normalize(cameraPosition - vWbWorld);
  vec3 L = normalize(uSunDir);
  float ndl = dot(n, L);
#ifdef WB_FOLIAGE
  // massed crowns read as one silhouette: half-Lambert wrap capped under band 3 (like WB_TERRAIN_CRAFT.lawnCap)
  float lambert = min(clamp(ndl * 0.5 + 0.5, 0.0, 1.0) * 0.92, ${f(WB_FOLIAGE_LIGHT_CAP)});
#ifdef WB_GC
  // ground-cover rocks, pots and curbs are solid: a near-Lambert with a touch of wrap
  lambert = mix(lambert, clamp((ndl + 0.1) / 1.1, 0.0, 1.0), vWbGc.y);
#endif
#elif defined(WB_TERRAIN)
  // a soft diffuse wrap on the steep faces only: smooth spline-sculpted slopes glide across the 4-band ramp instead of
  // snapping band to band, while the flat up-facing lawns keep a plain Lambert capped under band 3 (terrainLambert
  // mirrors it), so 12:00 grass prints rich woodblock green, never chalky paper-highlight putty
  float tWrap = ${f(WB_TERRAIN_CRAFT.wrap)} * smoothstep(${f(WB_TERRAIN_CRAFT.wrapSteep[0])}, ${f(WB_TERRAIN_CRAFT.wrapSteep[1])}, 1.0 - abs(n.y));
  float lambert = min(clamp((ndl + tWrap) / (1.0 + tWrap), 0.0, 1.0), mix(1.0, ${f(WB_TERRAIN_CRAFT.lawnCap)}, smoothstep(0.7, 0.85, n.y)));
#elif defined(WB_ARCH)
  // P1-01 noon arch wrap (archLambert mirrors it): a high sun grazes the walls (cos 58° = 0.53, a hair over band 2's
  // ${f(WOODBLOCK_BANDS[1])}), so a gently curved course split between sun plane and shade; under a high sun a wrap of up to
  // ${f(WB_ARCH_WRAP.k)} lifts every sun-facing wall clear of the edge (a low sun keeps its plain Lambert drama)
  float aWrap = ${f(WB_ARCH_WRAP.k)} * smoothstep(${f(WB_ARCH_WRAP.sunY[0])}, ${f(WB_ARCH_WRAP.sunY[1])}, L.y);
  float lambert = clamp((ndl + aWrap) / (1.0 + aWrap), 0.0, 1.0);
#else
  float lambert = max(ndl, 0.0);
#endif
  // P1-01: the crisp band steps (wbStep) see the geometric form light only; the cast key shadow and the drifting cloud
  // shadow wash over the printed ramp continuously afterwards (shadowWash), so a PCF penumbra or a 100 m-soft cloud
  // edge never snaps into a 1-px band cliff or a vertical seam down a bridge course
  float keyShadow = wbKeyShadow(vWbWorld, n);
  float shadow = keyShadow * hbCloudShadow(vWbWorld.xz);
  float shadowWash = smoothstep(${f(WB_SHADOW_WASH.s[0])}, ${f(WB_SHADOW_WASH.s[1])}, shadow);
  // RT1 inShadow bit: the cast key shadow alone (a drifting cloud edge never flips the keyline weight)
  float inShadow = 1.0 - step(${f(WB_SHADOW_WASH.inShadow)}, keyShadow);
  float light = lambert;
  // First-order screen width on unmodified geometric light, before fwidth-faded carving (tuftFade/under/strata) runs.
  float lightW = max(fwidth(light) * 0.75, 1e-3);
  vec3 albedo = base.rgb;
  vec3 wp = vWbWorld;
  // P2-05 this fragment's snow-mantle share (0 on the emissive glass; the fleet, sea and sky never read uSnowCover)
  float snowK = 0.0;
#ifdef WB_ARCH
  // P1-A kira-zuri metals (WB_METAL_KINDS) from the pre-ramp pigment, the gilt share and the mica cells on the face
  float metalKind = 0.0, metalK = 0.0, giltK = 0.0;
#endif
#ifdef WB_VEG
  float leafK = floor(vWbVeg.x + 0.5);
  float leaf = step(0.5, leafK);
  float deciduous = leaf * (1.0 - step(abs(leafK - ${f(WB_VEG_LEAF.evergreen)}), 0.25));
  float seed = vWbVeg.z;
  // P2-04 species from the prototype id (WB_VEG_PROTO, read in-shader: flora.bin untouched, 0 B)
  float pine = 1.0 - step(${f(WB_VEG_PROTO.pine[1] + 0.5)}, vWbVeg.w);
  float cypress = step(${f(WB_VEG_PROTO.cypress[0] - 0.5)}, vWbVeg.w) * (1.0 - step(${f(WB_VEG_PROTO.cypress[1] + 0.5)}, vWbVeg.w));
  albedo *= vWbVeg.y * mix(vec3(1.0), vec3(1.0) + 0.07 * (seed - 0.5) * vec3(1.0, 0.35, -0.7), leaf);
  float lum0 = wbLuma(albedo);
  // spring: the almond blossom pales toward a warm paper white
  float blossom = step(abs(leafK - ${f(WB_VEG_LEAF.blossom)}), 0.25);
  float fall = wbVegFall() * deciduous;
  albedo = mix(albedo, WB_VEG_BLOSSOM * max(lum0, 0.02) / wbLuma(WB_VEG_BLOSSOM) * 1.15, blossom * uFoliage.x * 0.55);
  // P2-04 spring: tender green shoots on the deciduous crowns (the almonds keep their blossom)
  albedo = mix(albedo, WB_EVG_SHOOT * max(lum0, 0.02) / wbLuma(WB_EVG_SHOOT) * 1.06, deciduous * (1.0 - blossom) * uFoliage.x * 0.45);
  // P2-04 summer: the almonds trade the blossom pink for an olive-sage leaf (an explicit stop at the record's value)
  albedo = mix(albedo, WB_VEG_ALMOND_LEAF * clamp(vWbVeg.y, 0.72, 1.15), blossom * uFoliage.y * ${f(WB_VEG_SEASON.almondLeafMix)});
  // autumn: explicit ochre-amber stops per seed (no lum0 scaling, so pale pink almonds never bleach to dull cream). P2-04
  // uniform CDF: the seed walks the three stops linearly (burnished ochre, amber, golden ginkgo; all H >= 36°), so each
  // is equally common instead of piling up at the two ends
  vec3 autumnStop = mix(mix(WB_VEG_AUTUMN_DARK, WB_VEG_AUTUMN, clamp(seed * 2.0, 0.0, 1.0)), WB_VEG_GINKGO, clamp(seed * 2.0 - 1.0, 0.0, 1.0))
    * clamp(vWbVeg.y, 0.72, 1.15);
  albedo = mix(albedo, autumnStop, deciduous * uFoliage.z * (0.65 + 0.3 * seed));
  // late autumn / winter: no leaf drops out (the crown stays one cohesive block, true to its depth shadow); the
  // deciduous crowns re-print in a dormant umber and the almonds in a pale frost-sage, each at the pigment's own value
  vec3 dormant = mix(WB_VEG_WINTER / wbLuma(WB_VEG_WINTER), WB_VEG_FROST / wbLuma(WB_VEG_FROST), blossom) * max(lum0, 0.02);
  albedo = mix(albedo, dormant, fall * ${f(WB_VEG_SEASON.dormant)});
  // winter: evergreen needles cool a touch toward the mood's shade
  albedo = mix(albedo, albedo * wbHue(uWbCoolShadow, 0.6), leaf * (1.0 - deciduous) * uFoliage.w * ${f(WB_VEG_SEASON.winterCool)});
#endif
#ifdef WB_FOLIAGE
  // P2-04 the evergreen four-season plate on every green crown, at the needles' own value: spring candle tips on the
  // upper crown, summer deep jade (uFoliage.y), an autumn winter-prep darkening with warm bronze tips, winter matsu.
  // The baked hero niwaki take it here on the base program: they stay off WB_VEG (its unbound aVegMeta.y would zero them)
  float evg = smoothstep(0.005, 0.04, albedo.g - max(albedo.r, albedo.b));
  float bronzeK = 0.35;
  float accent = 1.0;
#ifdef WB_VEG
  evg *= leaf * (1.0 - deciduous);
  // the uniform-CDF accent pines (seed < ${WB_EVERGREEN_SEASON.accentShare}) carry the strongest turn; the cypress take the bronze tips
  float accentPine = pine * (1.0 - step(${f(WB_EVERGREEN_SEASON.accentShare)}, seed));
  accent += 0.6 * accentPine;
  bronzeK = max(cypress, accentPine);
#endif
#ifdef WB_GC
  evg = 0.0;   // ground cover keeps its own year (wbGcPigment)
#endif
  float evgY = max(wbLuma(albedo), 0.005);
  float tipK = smoothstep(0.3, 0.8, n.y);
  albedo = mix(albedo, WB_EVG_SHOOT * (evgY / wbLuma(WB_EVG_SHOOT)) * 1.1, evg * uFoliage.x * tipK * min(${f(WB_EVERGREEN_SEASON.springTip)} * accent, 1.0));
  albedo = mix(albedo, WB_EVG_JADE * (evgY / wbLuma(WB_EVG_JADE)) * 0.94, evg * uFoliage.y * ${f(WB_EVERGREEN_SEASON.summer)});
  albedo *= 1.0 - evg * uFoliage.z * ${f(WB_EVERGREEN_SEASON.autumnDim)};
  albedo = mix(albedo, WB_EVG_BRONZE * (evgY / wbLuma(WB_EVG_BRONZE)), evg * uFoliage.z * tipK * bronzeK * ${f(WB_EVERGREEN_SEASON.autumnBronze)});
  albedo = mix(albedo, WB_EVG_MATSU * (evgY / wbLuma(WB_EVG_MATSU)) * 0.9, evg * uFoliage.w * ${f(WB_EVERGREEN_SEASON.winter)});
  // carved needle-fan tufts: the mid / lit band edges are cut into clustered fans (light nudged ±0.09), so a crown
  // reads as a hand-cut foliage block, never a smooth blob; fades with its period
  vec3 tq = wp * vec3(0.9, 1.15, 0.9);
  float fan = sin(tq.x * 2.1 + 1.7 * sin(tq.z * 1.3)) * sin(tq.z * 1.9 + 1.4 * sin(tq.y * 1.6)) * sin(tq.y * 2.6 + 0.8 * tq.x);
  float tuftFade = wbCarveFade(fwidth(tq.x * 0.33) + fwidth(tq.y * 0.42));
#ifdef WB_GC
  tuftFade *= 1.0 - vWbGc.y;
#endif
  float fanMask = smoothstep(0.22, 0.5, light) * (1.0 - smoothstep(0.60, 0.78, light));
#ifdef WB_GC
  float fCap = mix(${f(WB_FOLIAGE_LIGHT_CAP)}, 1.0, vWbGc.y);
#else
  float fCap = ${f(WB_FOLIAGE_LIGHT_CAP)};
#endif
  light = clamp(light + 0.09 * fan * tuftFade * fanMask, 0.0, fCap);
  // P2-06 High only (a uniform branch, a handful of live temporaries): layered needle tiers (the crown cut into stacked
  // cloud-pruned pads ${f(WB_PINE_TIERS.padM)} m tall, each pad's underside a step lower) and a delicate sunlit backlit rim on the upper
  // crown edges against the sun; the light stays capped under band 3 (fCap: no mint-grey blotches)
  if (uWbDetail > 0.75) {
    float padY = wp.y / ${f(WB_PINE_TIERS.padM)} + 0.3 * sin(wp.x * 0.55 + 1.3 * sin(wp.z * 0.43));
    float under = (1.0 - smoothstep(0.0, 0.28, fract(padY))) * wbCarveFade(fwidth(padY)) * evg;
    float rimK = pow(max(1.0 - abs(dot(n, V)), 0.0), 3.0) * smoothstep(0.1, 0.6, dot(-V, L)) * smoothstep(-0.1, 0.4, n.y)
      * smoothstep(0.02, 0.15, L.y) * (1.0 - uNight) * smoothstep(0.5, 0.92, uAizuriSat) * shadowWash * evg;
    light = clamp(light - ${f(WB_PINE_TIERS.shade)} * under + ${f(WB_PINE_TIERS.rim)} * rimK, 0.0, fCap);
    albedo *= mix(vec3(1.0), wbHue(uWbSunTint, 0.6) * 1.04, rimK * ${f(WB_PINE_TIERS.rimTint)});
  }
  // P2-05 yukigesho: crisp snow caps on the upper crowns (n.y past ${f(WB_SNOW.foliageNy)} at full cover, the needle fan cutting their
  // fwidth-sharp edge) over dark Prussian undersides; they print on the lit band under fCap, never band 3's chalk.
  // The fan only RAISES the threshold (it carves the cap, never extends it) and the edge's lower knee is clamped to the
  // ${f(WB_SNOW.foliageNy)} floor, so an unperturbed n.y under ${f(WB_SNOW.foliageNy)} never takes snow; the width reads fwidth(n.y) alone
  // (first order: the fan's tuftFade is itself fwidth-derived)
  float snowT = ${f(WB_SNOW.foliageNy)} + ${f(WB_SNOW.give)} * (1.0 - uSnowCover) + 0.08 * max(-fan, 0.0) * tuftFade;
  float snowW = max(fwidth(n.y) * 0.75, 1e-3);
  if (uSnowCover > 0.002) {
    snowK = smoothstep(max(snowT - snowW, ${f(WB_SNOW.foliageNy)}), snowT + snowW, n.y) * smoothstep(0.0, 0.3, uSnowCover);
    vec3 snowPig = WB_SNOW_MANTLE;
#ifdef WB_VEG
    snowK *= leaf;   // bark stays dark under the mantle
#endif
#ifdef WB_GC
    // flat ground cover is frosted, snow-dusted ivory-slate; its rocks take the full mantle
    snowPig = mix(WB_SNOW_LAWN, WB_SNOW_MANTLE, vWbGc.y);
    snowK *= mix(${f(WB_SNOW.lawnMix)}, 1.0, vWbGc.y);
#endif
    albedo = mix(albedo, snowPig, snowK);
  }
#endif
#if defined(WB_TERRAIN) || defined(WB_ARCH)
  float steep = smoothstep(0.35, 0.8, 1.0 - abs(n.y));
  float wallUp = 1.0 - smoothstep(0.55, 0.9, n.y);
  vec2 fuv = wbFaceUv(wp, n);
  // P2-01 proximity reveal (Law 4's ma gate): ONE fine micro-pattern per surface, and only near (1 - smoothstep(${f(WB_PROXIMITY.near)},
  // ${f(WB_PROXIMITY.far)} m)), High only. Each pattern takes its derivatives first, in uniform control flow; the reveal multiplies after
  float prox = (1.0 - smoothstep(${f(WB_PROXIMITY.near)}, ${f(WB_PROXIMITY.far)}, length(wp - cameraPosition))) * (1.0 - uAtlasMix);
  float nearK = prox * step(0.75, uWbDetail);
  // the active carving mask (set by the terrain / arch block below, every derivative already taken)
  float carveK = 0.0;
#endif
#ifdef WB_TERRAIN
  // limestone / basalt strata: a crisp seam every ${f(WB_CARVE.strataM)} m of (gently undulating) elevation, and vertical
  // cleavage joints, staggered per stratum, on the steep dark basalt faces; both fade to mean pigment with distance
  float sh = (wp.y + 0.7 * sin(wp.x * 0.045 + wp.z * 0.031) + 0.45 * sin(wp.z * 0.07 - wp.x * 0.02)) / ${f(WB_CARVE.strataM)};
  float strata = wbSeam(sh, 0.04);
  float basalt = 1.0 - smoothstep(0.06, 0.2, wbLuma(albedo));
  // battered garden walls / dressed limestone (steep light stone, never the dark basalt cleavage): the geological strata
  // step aside there (× (1 − masonry)), so a ${f(WB_CARVE.strataM)} m seam never cuts across the ${f(WB_TERRAIN_CRAFT.courseM)} m ashlar courses
  // P2-01 (VIS-STONE-A1): only warm limestone dresses into courses; grey slate and obsidian rock keep their strata
  float masonry = smoothstep(0.55, 0.85, 1.0 - abs(n.y)) * (1.0 - basalt) * smoothstep(0.12, 0.22, wbLuma(albedo))
    * smoothstep(${f(WB_CLIFF.limestoneWarmth[0])}, ${f(WB_CLIFF.limestoneWarmth[1])}, albedo.r / max(albedo.b, 1e-3));
  float ju = fuv.x / ${f(WB_CARVE.jointM)};
  // P2-01: the fine vertical cleavage is near-only on High (nearK multiplies after the seam took its fwidth)
  float joint = wbSeamW(ju + wbHash12(vec2(floor(sh), 3.7)), fwidth(ju), 0.035) * nearK;
  albedo *= 1.0 - steep * (0.2 * strata * (1.0 - masonry) + 0.14 * joint * basalt);
  // P2-01 crisp horizontal strata bands on the outer-port grey / obsidian cliffs: each stratum its own warm or cool layer
  // (strata may show at the Heart, cleavage may not); on dark basalt the seam is a band shift the ramp prints, not an
  // albedo multiply crushed inside one band
  float layer = (wbHash12(vec2(floor(sh), 9.1)) - 0.5) * steep * (1.0 - masonry);
  albedo *= (1.0 + ${f(WB_CLIFF.layerVar)} * layer) * vec3(1.0 + 0.12 * layer, 1.0, 1.0 - 0.12 * layer);
  light = max(light - ${f(WB_CLIFF.bandShift)} * strata * basalt * steep, 0.0);
  // shin-hanga bokashi on the up-facing lawns: a low-frequency world-XZ tonal wash (±${Math.round(WB_TERRAIN_CRAFT.washValue * 100)} % value and a warm/cool
  // hue drift) laid like a hand-wiped block, then a fine dry-brush moss stipple that fades to its mean with its period
  float lawn = smoothstep(0.7, 0.85, n.y);
  vec2 wq = wp.xz / ${f(WB_TERRAIN_CRAFT.washM)};
  float wash = sin(wq.x * 1.7 + 1.3 * sin(wq.y * 1.1)) * sin(wq.y * 1.4 - 0.9 * sin(wq.x * 0.8 + 0.6));
  albedo *= 1.0 + ${f(WB_TERRAIN_CRAFT.washValue)} * wash * lawn;
  albedo *= mix(vec3(1.0), vec3(1.0 + ${f(WB_TERRAIN_CRAFT.washHue)} * wash, 1.0, 1.0 - ${f(WB_TERRAIN_CRAFT.washHue)} * wash), lawn);
  // winter: the green lawns cool toward a muted frost-olive at their own value, cohesive with the winter crowns and the
  // ground cover (sand, stone and basalt are not green and keep their pigment)
  const vec3 WB_LAWN_FROST = ${v3(linearOf(WB_TERRAIN_CRAFT.winterLawn))};
  float green = smoothstep(0.005, 0.04, albedo.g - max(albedo.r, albedo.b));
  albedo = mix(albedo, WB_LAWN_FROST * (wbLuma(albedo) / wbLuma(WB_LAWN_FROST)), lawn * green * uFoliage.w * ${f(WB_TERRAIN_CRAFT.winterLawnMix)});
  // P2-04 the lawns' Mediterranean year (ground-year.ts, one source): spring young-moss turf; summer straw on the bokashi
  // crests only, the baked-AO hollows keeping their olive green (hbDrySeason); an autumn russet-olive meadow. Green
  // lawns only, each at the lawn's own value
  float lawnG = lawn * green;
  albedo *= mix(vec3(1.0), ${SPRING_TURF_GLSL} * ${f(WB_LAWN_YEAR.springLift)}, lawnG * uFoliage.x * ${f(WB_LAWN_YEAR.spring)});
  float dryK = hbDrySeason() * smoothstep(-0.1, 0.5, wash) * smoothstep(0.55, 0.85, vWbColor.a);
  albedo = mix(albedo, ${STRAW_GLSL} * (wbLuma(albedo) / ${f(STRAW[0] * LUMA[0] + STRAW[1] * LUMA[1] + STRAW[2] * LUMA[2])}), lawnG * dryK * ${f(WB_LAWN_YEAR.dry)});
  albedo = mix(albedo, WB_LAWN_AUTUMN * (wbLuma(albedo) / wbLuma(WB_LAWN_AUTUMN)), lawnG * uFoliage.z * ${f(WB_LAWN_YEAR.autumnMix)});
  vec2 sq = wp.xz / ${f(WB_TERRAIN_CRAFT.stippleM)};
  float brushS = sin(sq.x * 6.2831853 + 2.1 * sin(sq.y * 2.3)) * sin(sq.y * 10.681415 + 1.6 * sin(sq.x * 1.3));
  float stipple = brushS * (0.75 + 0.5 * sin(sq.x * 0.37 + 1.9 * sin(sq.y * 0.29)));
  albedo *= 1.0 + ${f(WB_TERRAIN_CRAFT.stipple)} * stipple * lawn * wbCarveFade(fwidth(sq.x) + fwidth(sq.y));
  // damp moss at terrace, boulder and tree feet (baked AO < ${f(WB_TERRAIN_CRAFT.mossAo)}): darker, cooler, greener
  const vec3 WB_MOSS = ${v3(linearOf(WB_TERRAIN_CRAFT.moss))};
  float damp = 1.0 - smoothstep(0.4, ${f(WB_TERRAIN_CRAFT.mossAo)}, clamp(vWbColor.a, 0.0, 1.0));
  albedo = mix(albedo, albedo * 0.8 * wbHue(WB_MOSS, 0.55), damp * ${f(WB_TERRAIN_CRAFT.mossMix)} * (1.0 - steep));
  // battered garden walls / dressed limestone: staggered ${f(WB_TERRAIN_CRAFT.courseM)} m stone courses with faint mortar and a per-block
  // pillowed relief on the face (wbFaceUv), only on the masonry mask above
  float crow = fuv.y / ${f(WB_TERRAIN_CRAFT.courseM)};
  float ccol = fuv.x / ${f(WB_TERRAIN_CRAFT.blockM)} + 0.5 * mod(floor(crow), 2.0);
  float cFw = fwidth(fuv.x / ${f(WB_TERRAIN_CRAFT.blockM)});
  float cFade = wbCarveFade(cFw) * masonry;
  float cMortar = max(wbSeam(crow, 0.035), wbSeamW(ccol, cFw, 0.02));
  vec2 cell = fract(vec2(ccol, crow)) - 0.5;
  float pillow = 1.0 - 4.0 * max(cell.x * cell.x, cell.y * cell.y);
  albedo *= 1.0 + ${f(WB_TERRAIN_CRAFT.relief)} * (pillow - 0.5 + 0.6 * (wbHash12(floor(vec2(ccol, crow))) - 0.5)) * cFade;
  albedo = mix(albedo, albedo * 0.55 * wbHue(uWbInkShadow, 0.6), cMortar * masonry * ${f(WB_TERRAIN_CRAFT.mortar)});
  // the one micro-pattern this face already prints (garden-wall courses, the near basalt cleavage, the lawn stipple):
  // the deep-shadow hatching steps aside under it (Law 4's ma: <= 1 pattern per surface)
  carveK = max(max(cFade, nearK * basalt * steep * wbCarveFade(fwidth(ju))), lawn * wbCarveFade(fwidth(sq.x) + fwidth(sq.y)));
  // P2-05 yukigesho on the land: frosted, snow-dusted lawns (cool ivory-slate, never blinding chalk: lawnCap holds them
  // under band 3) and snow on the ledges, patchy with the lawn's bokashi wash, melting dark in the AO hollows and at the
  // tree feet (Hasui's rhythm of dark and white), a crisp fwidth edge; the tide line stays bare
  if (uSnowCover > 0.002) {
    float drift = 0.1 * wash - 0.22 * (1.0 - smoothstep(0.45, 0.85, vWbColor.a));
    snowK = wbStep(n.y + drift, ${f(WB_SNOW.ny)} + ${f(WB_SNOW.give)} * (1.0 - uSnowCover)) * smoothstep(0.0, 0.3, uSnowCover) * smoothstep(0.8, 1.8, wp.y);
    albedo = mix(albedo, mix(WB_SNOW_MANTLE, WB_SNOW_LAWN, lawn), snowK * mix(1.0, ${f(WB_SNOW.lawnMix)}, lawn));
  }
#endif
#ifdef WB_ARCH
  // procedural architectural carving, by recovered kit pattern (Blender Pharos / civic kit) or by pigment + attitude
  float lum = wbLuma(albedo), warmth = albedo.r / max(albedo.b, 1e-3);
#ifdef WB_PATTERN_ATTR
  float pid = floor(vWbPattern + 0.5);
  // P1-A KIT_PATTERNS.metal (and the gilt window on plain / tiles / strakes): classified on the pre-ramp pigment, pulled
  // toward its woodblock metal (WB_METAL) at the share the kit's metal port pulls it; metals take no stone carving
  metalKind = wbMetalKind(pid, albedo);
  metalK = step(0.5, metalKind);
  giltK = metalK * (1.0 - step(1.5, metalKind));
  if (metalK > 0.5) {
    int mi = int(clamp(metalKind - 1.0, 0.0, 3.0));
    albedo = mix(metalKind > 2.5 && metalKind < 3.5 ? albedo * vec3(0.86, 0.95, 0.92) : albedo, WB_METAL_PIG[mi], WB_METAL_PULL[mi]);
  }
  // P2-01 KIT_PATTERNS.rock (polygon.glb's pedestal) joins the stone path as Hellenistic polygonal masonry
  float isRock = step(abs(pid - ${f(KIT_PATTERNS.rock)}), 0.25);
  float isStone = (step(abs(pid - ${f(KIT_PATTERNS.ashlar)}), 0.25) + 0.35 * step(abs(pid - ${f(KIT_PATTERNS.plain)}), 0.25) + isRock) * (1.0 - metalK);
  float isRoof = step(abs(pid - ${f(KIT_PATTERNS.tiles)}), 0.25) + step(abs(pid - ${f(KIT_PATTERNS.slate)}), 0.25);
  float isTimber = step(abs(pid - ${f(KIT_PATTERNS.boards)}), 0.25) + step(abs(pid - ${f(KIT_PATTERNS.planks_x)}), 0.25)
    + step(abs(pid - ${f(KIT_PATTERNS.planks_y)}), 0.25) + step(abs(pid - ${f(KIT_PATTERNS.strakes)}), 0.25);
  // the flat tops of dressed stone take the flagstone paving below instead of wall courses: the courses fade out on
  // exactly the paving's own ${f(WB_PAVING.ny[0])}–${f(WB_PAVING.ny[1])} knees, so the two weights crossfade to one (never both whole at once)
  float paveBase = min(isStone, 1.0);
  isStone *= 1.0 - smoothstep(${f(WB_PAVING.ny[0])}, ${f(WB_PAVING.ny[1])}, abs(n.y));
#else
  float isRock = 0.0;
  float isStone = (1.0 - smoothstep(0.35, 0.6, abs(n.y))) * smoothstep(0.15, 0.3, lum);
  float isRoof = smoothstep(0.3, 0.55, n.y) * (1.0 - smoothstep(0.92, 0.98, n.y)) * (1.0 - smoothstep(0.06, 0.14, lum)) * (1.0 - step(1.3, warmth));
  float isTimber = smoothstep(1.8, 2.6, warmth) * (1.0 - smoothstep(0.1, 0.2, lum)) * (1.0 - isRoof);
  float paveBase = smoothstep(0.12, 0.3, lum) * (1.0 - isTimber);
#endif
  // P2-01 tangent-aligned ashlar: on a planar facet (a bridge pier, a cutwater, a span face) the courses run along the
  // facet's own horizontal tangent in true metres (exactly wbFaceUv's axis on a box face, never the 45° axis blend's
  // stretch); where the wall curves the projection's metric error (curvature × lever arm) would grow, so curved walls
  // and round towers keep wbFaceUv. Derivatives in uniform control flow.
  vec2 tH = normalize(vec2(-n.z, n.x) + vec2(1e-5, 0.0));
  float kappa = length(fwidth(n)) / max(length(fwidth(wp)), 1e-4);
  float planar = (1.0 - smoothstep(0.05, 0.2, kappa * abs(dot(wp.xz, n.xz)))) * (1.0 - smoothstep(0.55, 0.7, abs(n.y)));
  vec2 auv = vec2(mix(fuv.x, dot(wp.xz, tH), planar), fuv.y);
  // first-order widths only: planar is itself fwidth-derived, so the blended coordinate is never differentiated; the
  // raw face and tangent coordinates take their own fwidth and the WIDTHS blend with planar
  float tU = dot(wp.xz, tH);
  float fuFw = fwidth(fuv.x), tuFw = fwidth(tU);
  // staggered ${f(WB_CARVE.courseM)} m ashlar courses: faint sumi mortar ticks and ±${Math.round(WB_CARVE.blockVar * 100)} % warm mineral block variation
  float row = auv.y / ${f(WB_CARVE.courseM)};
  float colu = auv.x / ${f(WB_CARVE.blockM)};
  // P2-01 polygonal masonry (isRock): each course's joints lean their own way, trapezoidal Hellenistic blocks
  float colm = colu + 0.5 * mod(floor(row), 2.0) + isRock * (wbHash12(vec2(floor(row), 5.3)) - 0.5) * 0.9 * (fract(row) - 0.5);
  float colFw = mix(fuFw, tuFw, planar) / ${f(WB_CARVE.blockM)};
  float mortar = max(wbSeam(row, 0.03), wbSeamW(colm, colFw, 0.016));
  float blockK = wbCarveFade(colFw) * isStone;
  albedo *= 1.0 + ${f(2 * WB_CARVE.blockVar)} * (wbHash12(floor(vec2(row, colm))) - 0.5) * blockK * vec3(1.0, 0.97, 0.92);
  albedo = mix(albedo, albedo * 0.55 * wbHue(uWbInkShadow, 0.6), mortar * isStone * 0.42);
  // P2-01 Alexandrian flagstones on the flat dressed stone (Acropolis and Heptastadion terraces, plazas): a ${f(WB_PAVING.stoneM[0])} × ${f(WB_PAVING.stoneM[1])} m
  // running bond. At the Heart one calm plane with only the faint kerb course every ${WB_PAVING.kerbEvery}th course (${f(WB_PAVING.kerb)}, every tier: Medium
  // keeps this tint alone); the slab joints and each slab's mineral bias reveal under ${f(WB_PROXIMITY.far)} m, High only (nearK)
  vec2 pq = wp.xz / vec2(${f(WB_PAVING.stoneM[0])}, ${f(WB_PAVING.stoneM[1])});
  vec2 pFw = fwidth(pq);
  float pCol = pq.x + 0.5 * mod(floor(pq.y), 2.0);
  float flagJ = max(wbSeamW(pq.y, pFw.y, 0.022), wbSeamW(pCol, pFw.x, 0.016));
  float kerbJ = wbSeamW(pq.y / ${f(WB_PAVING.kerbEvery)}, pFw.y / ${f(WB_PAVING.kerbEvery)}, 0.035);
  float paveK = paveBase * smoothstep(${f(WB_PAVING.ny[0])}, ${f(WB_PAVING.ny[1])}, n.y) * (1.0 - min(isRoof, 1.0)) * (1.0 - uAtlasMix);
  float flagK = paveK * nearK;
  albedo *= 1.0 + ${f(WB_PAVING.slabVar)} * (wbHash12(floor(vec2(pCol, pq.y)) + 17.0) - 0.5) * flagK * wbCarveFade(pFw.x);
  albedo = mix(albedo, albedo * 0.55 * wbHue(uWbInkShadow, 0.6), max(paveK * ${f(WB_PAVING.kerb)} * kerbJ, flagK * ${f(WB_PAVING.joint)} * flagJ));
  // slate / tile roofs: rhythmic fluted ribs down the pitch, faint tile courses across it
  vec2 rt = normalize(vec2(-n.z, n.x) + vec2(1e-4, 0.0));
  float rib = dot(wp.xz, rt) / ${f(WB_CARVE.ribM)};
  float flute = (0.5 + 0.5 * cos(6.2831853 * rib)) * wbCarveFade(fwidth(rib));
  albedo *= 1.0 - isRoof * (0.16 * flute + 0.1 * wbSeam(wp.y / 0.36, 0.05));
  // cedar / Bengara timber: elongated mokume grain along the beam (horizontal on walls)
  float gv = auv.y / ${f(WB_CARVE.grainM)} + 0.35 * sin(auv.x * 0.7) + 0.2 * sin(auv.x * 1.9 + auv.y * 3.0);
  float gvF = auv.y / ${f(WB_CARVE.grainM)} + 0.35 * sin(fuv.x * 0.7) + 0.2 * sin(fuv.x * 1.9 + auv.y * 3.0);
  float gvT = auv.y / ${f(WB_CARVE.grainM)} + 0.35 * sin(tU * 0.7) + 0.2 * sin(tU * 1.9 + auv.y * 3.0);
  float gvFw = mix(fwidth(gvF), fwidth(gvT), planar);
  // centred on 0: as the grain fades with distance the cedar returns to its mean pigment, never a dark bias
  float grain = 0.5 * sin(6.2831853 * gv) * wbCarveFade(gvFw);
  albedo *= 1.0 + isTimber * 0.14 * grain;
  // the one micro-pattern this face already prints (ashlar courses, the flagstone plane, roof flutes, mokume): the
  // deep-shadow hatching steps aside under it (Law 4's ma: <= 1 pattern per surface)
  carveK = max(max(min(isStone, 1.0) * wbCarveFade(colFw), paveK), max(min(isRoof, 1.0) * wbCarveFade(fwidth(rib)), min(isTimber, 1.0) * wbCarveFade(gvFw)));
  // P1-A the kira-zuri mica cells on the face (${f(WB_KIRA.cellsPerM)} per metre), their period fade taken here in uniform control flow;
  // a metal prints its glints as its one micro-pattern (the deep-shadow hatching steps aside)
  vec2 kq = fuv * ${f(WB_KIRA.cellsPerM)};
  float kiraFade = wbCarveFade(fwidth(kq.x) + fwidth(kq.y));
  vec2 kiraCell = floor(kq);
  carveK = max(carveK, metalK);
  // P2-05 a crisp bright snow blanket on the roofs (the tile ribs faint through it) and the flat stone tops; the eaves,
  // fascias and walls stay dark below the fwidth-sharp line, so every white roof keeps a dark eaves margin
  if (uSnowCover > 0.002) {
    float drift = 0.05 * sin(wp.x * 0.21 + 1.3 * sin(wp.z * 0.17)) * sin(wp.z * 0.19 - 0.8 * sin(wp.x * 0.13));
    snowK = wbStep(n.y + drift, ${f(WB_SNOW.ny)} + ${f(WB_SNOW.give)} * (1.0 - uSnowCover)) * smoothstep(0.0, 0.3, uSnowCover);
    albedo = mix(albedo, WB_SNOW_MANTLE * (1.0 - 0.06 * flute * min(isRoof, 1.0)), snowK);
  }
#endif
#if defined(WB_TERRAIN) || defined(WB_ARCH)
  // vertical sea-to-crest bokashi: a wet salt-darkened Prussian-indigo toe at the waterline rising into sunlit ivory
  float toe = (1.0 - smoothstep(0.3, ${f(WB_CARVE.tideTop)}, wp.y)) * wallUp;
  float crestK = smoothstep(${f(WB_CARVE.tideTop * 2)}, ${f(WB_CARVE.crestY)}, wp.y) * (1.0 - uNight);
  albedo = mix(albedo, albedo * 0.58 * wbHue(WB_TIDE, 0.75), toe * 0.55);
  albedo = mix(albedo, albedo * 1.06 * wbHue(WB_IVORY, 0.6), crestK * 0.45);
  // P2-01 the crisp wet waterline toe on coastal cliffs and walls: a salt-dark Prussian immersion band to ${f(WB_CLIFF.wetTopM)} m under a
  // fwidth-sharp top edge (every tier). P2-06 High only: the incoming swash's damp sheet (uRunup, the live sea clock:
  // still under reduced motion) darkens it a little further as each wave runs up; darken-only (Law 4 untouched)
  float wetToe = (1.0 - wbStep(wp.y, ${f(WB_CLIFF.wetTopM)})) * smoothstep(-0.8, -0.2, wp.y);
  vec2 swWet = vec2(0.0);
  if (uWbDetail > 0.75) swWet = hbStoneWet(hbSwash(wp.xz), wp.y);
  float wetK = wallUp * (${f(WB_CLIFF.wet)} * wetToe + ${f(WB_CLIFF.swash)} * swWet.y);
  albedo = mix(albedo, albedo * wbHue(WB_TIDE, 0.6), wetK) * (1.0 - wetK);
#endif
  vec3 col = wbRamp(albedo, light, uWbInkShadow, uWbCoolShadow, uWbSunTint, uWbPaperHi, lightW);
  col = mix(wbRampShade(albedo, light, uWbInkShadow, uWbCoolShadow, lightW), col, shadowWash);
#if defined(WB_TERRAIN) || defined(WB_ARCH)
  // 45° sumi chisel hatching inside the deep shadow cores (band 0): world-stabilised on the face, thinning out with
  // distance and gone at Atlas altitude, so near shadows print as carved inked block, never flat grey
  vec2 hq = fuv / ${f(WB_CARVE.hatchM)};
  float hx = hq.x + hq.y;
  float hatch = wbSeam(hx, 0.13) * wbCarveFade(fwidth(hx) * 1.3) * (1.0 - clamp(carveK, 0.0, 1.0));
  float coreK = 1.0 - wbStepW(light, ${f(WOODBLOCK_BANDS[0])} * 0.8, lightW) * shadowWash;
  col = mix(col, uWbInkShadow * 0.85, hatch * coreK * 0.32 * (1.0 - uAtlasMix) * (1.0 - 0.6 * uNight));
#endif
  // Golden-dusk bounced sky-glow: backlit limestone & cliffs catch warm parchment sunset light instead of cool mint-sage
  float clearSky = smoothstep(0.50, 0.92, uAizuriSat);
  float duskBounce = (1.0 - uNight) * clearSky * (1.0 - smoothstep(0.14, 0.45, uSunDir.y));
#if defined(WB_ARCH) || defined(WB_TERRAIN)
  float bounceW = duskBounce * smoothstep(-0.3, 0.75, n.y + 0.35) * mix(0.75, 0.35, wbStepW(light, ${f(WOODBLOCK_BANDS[1])}, lightW) * shadowWash);
  vec3 warmStone = albedo * mix(0.84, 1.06, wbStepW(light, ${f(WOODBLOCK_BANDS[0])}, lightW) * shadowWash) * wbHue(uWbSunTint, 0.82);
  col = mix(col, warmStone, bounceW * ${f(0.58)});
  // low-sun upward warm bounce (WB_DUSK_TOP_BOUNCE): sunlit horizontal tops at a low clear sun lift off the shadow core
  // in the warm sun tint; walls (n.y), cast and cloud shadows (shadowWash) and the lit bands keep their own ramp
  float topBounce = smoothstep(0.55, 0.9, n.y) * max(duskBounce, uWbDusk * clearSky) * shadowWash * (1.0 - wbStepW(light, ${f(WOODBLOCK_BANDS[1])}, lightW));
  col += albedo * wbHue(uWbSunTint, 0.85) * (topBounce * ${f(WB_DUSK_TOP_BOUNCE)});
#endif
#ifdef WB_ARCH
  // Alexandrian parchment-ochre at golden dusk: the sunlit and sun-facing ashlar (Pharos, Heptastadion, Acropolis)
  // warms toward ${WB_DUSK_PARCHMENT} at its own value, a touch lifted; the shadow core keeps its cool indigo
  // (uWbDusk is the long evening, from a late-afternoon sun down: the sun-height dusk bounce opens too late for it)
  // (a sunlit top under band 0 at a low sun takes it through its upward bounce: topBounce)
  float parchK = max(max(duskBounce, uWbDusk * clearSky) * wbStepW(light, ${f(WOODBLOCK_BANDS[0])}, lightW) * mix(0.75, 1.0, wbStepW(light, ${f(WOODBLOCK_BANDS[1])}, lightW))
    * smoothstep(-0.1, 0.45, ndl) * shadowWash, 0.75 * topBounce);
  vec3 parchment = WB_PARCHMENT * (wbLuma(col) / wbLuma(WB_PARCHMENT)) * ${f(WB_DUSK_PARCHMENT_LIFT)};
  col = mix(col, parchment, parchK * ${f(WB_DUSK_PARCHMENT_MIX)});
  // P2-13 mizu-akari: ONE sea-bounce term (W3-01: a single caustic owner). By clear day the downward-facing soffits
  // (n.y < -${f(WB_MIZU_AKARI.soffitNy)}: the Heptastadion cedar coffers, arch undersides, low eaves) print a flat two-band celadon plate,
  // the shallows' band (under ${f(WB_MIZU_AKARI.bandM)} m) strongest just above the water and a crisp step softer above it, leaning toward
  // the hue-safe soffit gold at dusk; the Waterline caustic filaments ride on that same light, and the lower fluted
  // piers take the filaments alone in the wet splash zone. Exactly 0 at night (Law 4) and under a storm deck.
  float soffit = smoothstep(${f(WB_MIZU_AKARI.soffitNy)}, 0.6, -n.y);
  float dayK = (1.0 - uNight) * smoothstep(-0.05, 0.25, uSunDir.y);
  float wallC = steep * exp(-max(wp.y, 0.0) / ${f(WB_CAUSTIC.wallFoldM)}) * (1.0 - smoothstep(${f(WB_CAUSTIC.wallTopM - 8)}, ${f(WB_CAUSTIC.wallTopM)}, wp.y));
  float softC = soffit * (1.0 - smoothstep(${f(WB_CAUSTIC.softHeightM - 10)}, ${f(WB_CAUSTIC.softHeightM)}, wp.y)) * mix(1.0, 0.68, smoothstep(10.0, 22.0, wp.y));
  float causticK = max(softC, wallC) * dayK * clearSky * (1.0 - uAtlasMix);
  float plateK = softC * dayK * clearSky * (1.0 - uAtlasMix) * mix(${f(WB_MIZU_AKARI.high)}, ${f(WB_MIZU_AKARI.low)}, 1.0 - wbStep(wp.y, ${f(WB_MIZU_AKARI.bandM)}));
  // a uniform branch (sun, night, sky and altitude only): dark nights and the Atlas skip the filaments; fwidth stays defined
  vec2 cq = vec2(0.0, 0.5);
  if (dayK * clearSky * (1.0 - uAtlasMix) > 0.002) cq = wbCaustic(abs(n.y) > 0.5 ? wp.xz : fuv, uTime);
  vec3 mizu = albedo * wbHue(mix(mix(WB_SOFFIT_TURQ, WB_SOFFIT_GOLD, smoothstep(0.35, 0.65, cq.y)), WB_SOFFIT_GOLD, ${f(WB_MIZU_AKARI.dusk)} * uWbDusk), 0.65);
  col = mix(col, mizu * 0.6, plateK) + mizu * (cq.x * causticK * ${f(WB_CAUSTIC.gain)});
#endif
  // baked vertex AO (COLOR_0.a): a cool woodblock tint, never a black multiply
  float ao = clamp(vWbColor.a, 0.0, 1.0);
#ifdef WB_TERRAIN
  // terrain: a firmer ramp, so wall bases and tree feet ground in cool Prussian shadow
  col *= mix(${f(WB_TERRAIN_CRAFT.aoFloor)} * wbHue(mix(uWbCoolShadow, WB_TIDE, 0.35), 0.6), vec3(1.0), smoothstep(${f(WB_TERRAIN_CRAFT.aoRamp[0])}, ${f(WB_TERRAIN_CRAFT.aoRamp[1])}, ao));
#else
  col *= mix(0.62 * wbHue(uWbCoolShadow, 0.5), vec3(1.0), smoothstep(0.15, 0.85, ao));
#endif
  col *= uWbValue;
  // the Law 4 pale share the last-word night ceiling also holds (0 on the ground cover and the emissive glass)
  float paleCapK = 0.0;
#ifdef WB_GC
  // Law 4: the unlit ground cover sinks under ${f(WB_GC_NIGHT_Y)} finished linear Y at night (groundCoverNight mirrors it)
  col *= mix(1.0, min(1.0, ${f(WB_GC_NIGHT_Y)} / max(wbLuma(col), 1e-4)), smoothstep(0.3, 0.9, uNight));
#elif !defined(WB_EMISSIVE)
  // Law 4 pale ceiling: unlit pale albedos (limestone ornament / coping curbs, pale terrain, WB_VEG blossom crowns) sink
  // under ${f(WB_NIGHT_PALE.y)} finished linear Y as the night closes, so the warm amber lanterns lead (paleNightCeiling mirrors it)
  float paleK = smoothstep(${f(WB_NIGHT_PALE.pale[0])}, ${f(WB_NIGHT_PALE.pale[1])}, wbLuma(albedo));
#ifdef WB_VEG
  paleK = max(paleK, blossom);
#endif
  col *= mix(1.0, min(1.0, ${f(WB_NIGHT_PALE.y)} / max(wbLuma(col), 1e-4)), smoothstep(${f(WB_NIGHT_PALE.night[0])}, ${f(WB_NIGHT_PALE.night[1])}, uNight) * paleK);
  paleCapK = paleK;
#endif
  float flashY = 0.0;
#ifndef WB_EMISSIVE
  // Decision #8 sheet lightning: the one strike's flash (uLightning) catches masonry and roofs in a cold lift of their
  // own pigment, most on up-facing and strike-facing faces; a uniform branch, skipped between strikes
  if (uLightning > 0.002) {
    float flashFace = ${f(WB_LIGHTNING.floor)} + ${f(1 - WB_LIGHTNING.floor)} * max(max(n.y, 0.0), max(dot(n, normalize(uWbFlashDir)), 0.0));
    vec3 flash = albedo * ${v3(linearOf(WB_LIGHTNING.tint))} * (uLightning * ${f(WB_LIGHTNING.gain)} * flashFace * ao);
    col += flash;
    flashY = wbLuma(flash);
  }
#endif
  // sun-facing cream-gold rim on eligible crests, eaves and arches (shadowed faces & storms never catch it)
  float crest = smoothstep(0.05, 0.55, n.y + 0.35);
  float goldK = uWbGold * crest;
#ifdef WB_ARCH
  // P1-A a sunlit gilt facet carries the RT1 gold bit (b6): the press breaks its keyline open into antique gold leaf
  float giltSun = shadowWash * smoothstep(0.0, 0.3, ndl) * (1.0 - uNight) * clearSky;
  goldK = max(goldK, giltK * step(0.5, giltSun));
#endif
  float rim = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0) * smoothstep(0.0, 0.3, ndl) * shadow * goldK * (1.0 - smoothstep(0.15, 0.7, uNight)) * clearSky;
  col += uWbRim * rim * ${f(WB_RAMP.rim)};
#ifdef WB_ARCH
  // P1-A kira-zuri: the metals catch the light as burnished mica / leaf, printed as flat stepped shapes, never a PBR
  // lobe. By day the facet's own catch (Medium / High) and, on High, sparse mica cells on tilted micro-facets twinkling
  // on the motion-gated clock (uWbKiraT freezes and uWbMotion fades the twinkle under reduced motion); every glint is held
  // under the bloom threshold (${f(WB_KIRA.bloomCap)} finished Y). By night a cool moonlight sheen, held at or under the water
  // reflection rung (${f(WB_KIRA.moonRung)} B). A per-pixel branch: no derivatives inside (kiraFade was taken above)
  if (metalK > 0.5) {
    int ki = int(clamp(metalKind - 1.0, 0.0, 3.0));
    vec3 R = reflect(-V, n);
    float facet = smoothstep(${f(WB_KIRA.facet[0])}, ${f(WB_KIRA.facet[1])}, pow(max(dot(R, L), 0.0), ${f(WB_KIRA.power)})) * step(0.25, uWbDetail);
    vec3 kh = vec3(wbHash12(kiraCell + 31.7), wbHash12(kiraCell + 57.3), wbHash12(kiraCell + 11.9));
    float pick = step(1.0 - ${f(WB_KIRA.share)}, kh.x) * step(0.75, uWbDetail) * kiraFade;
    float mica = smoothstep(${f(WB_KIRA.facet[0])}, ${f(WB_KIRA.facet[1])}, pow(max(dot(reflect(-V, normalize(n + (kh - 0.5) * ${f(WB_KIRA.tilt)})), L), 0.0), ${f(WB_KIRA.micaPower)}));
    float twinkle = 1.0 - ${f(WB_KIRA.twinkle)} * uWbMotion * (0.5 + 0.5 * sin(uWbKiraT * ${f(WB_KIRA.rate)} + kh.y * 6.2831853));
    vec3 kira = WB_KIRA_GLINT[ki] * max(facet, mica * pick * twinkle) * giltSun * ${f(WB_KIRA.gain)};
    kira *= min(1.0, max(${f(WB_KIRA.bloomCap)} - wbLuma(col), 0.0) / max(wbLuma(kira), 1e-5));
    // the cool moonlight sheen (the key light is the moon by night): a grazing catch and a soft reflection
    float moonK = smoothstep(0.3, 0.8, uNight) * smoothstep(0.02, 0.15, L.y);
    vec3 sheen = WB_KIRA_MOON * mix(albedo, vec3(1.0), 0.4) * (0.25 * pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0) + 0.45 * pow(max(dot(R, L), 0.0), 22.0))
      * moonK * shadowWash * ${f(WB_KIRA.moonGain)};
    sheen *= min(1.0, max(${f(WB_KIRA.moonRung)} * uWbLadderRef - wbLuma(col), 0.0) / max(wbLuma(sheen), 1e-5));
    // combine kira + sheen under one active ceiling AFTER gilt hue lift so twilight faces never breach bloom or night rungs
    vec3 metalBase = giltK > 0.5 ? wbGiltHue(col) : col;
    vec3 metalLit = giltK > 0.5 ? wbGiltHue(col + kira + sheen) : (col + kira + sheen);
    float metalCeil = mix(${f(WB_KIRA.bloomCap)}, max(${f(WB_KIRA.moonRung)} * uWbLadderRef, wbLuma(metalBase)), smoothstep(0.55, 0.85, uNight));
    float metalBaseY = wbLuma(metalBase);
    float metalLitY = wbLuma(metalLit);
    col = metalLitY > metalCeil && metalLitY > metalBaseY + 1e-5
      ? mix(metalBase, metalLit, max(metalCeil - metalBaseY, 0.0) / max(metalLitY - metalBaseY, 1e-5))
      : metalLit;
  }
#endif
  // lantern pools: up-facing ground and, under hanging arch lamps, the down-facing coffers; at night bound the pool
  // addition on non-emissive brass/stone/pavilion faces under Law 4 (<= 0.21 B, the housing rung) so no fixture trim
  // or shore pavilion pediment flares past the decorative lamp rung
  float poolFace = max(smoothstep(0.1, 0.6, n.y + 0.4), ${f(WB_SOFFIT_LANTERN)} * smoothstep(0.15, 0.6, -n.y));
  vec3 poolAdd = wbLanternPool(vWbWorld) * poolFace * ao;
  float poolRoom = max(${f(WB_DECOR_RUNG.housing)} * uWbLadderRef - wbLuma(col), 0.0);
  col += mix(poolAdd, poolAdd * min(1.0, poolRoom / max(wbLuma(poolAdd), 1e-4)), smoothstep(0.2, 0.7, uNight));
#ifdef WB_EMISSIVE
  // windows, lanterns, civic fires: decorative lanterns follow the lamp wave (uLampArrive / hbLampGlow) so housings,
  // sprites and water bars ignite together; capped on the night ladder (display-referred)
  // P1-13 windows (a prepared pane: vWbPane.w = 1; lanterns and civic glass carry none): each pane leans toward the
  // floor tint by its own hash and keeps a share of the rung, with the lamp low in the pane; the rung clamp comes first
  // so the brightest pane sits ON the window rung and the facade varies below it, never above. P3-05: a prepared pane
  // joins the wave at its own pane-seeded rank (the Pharos tower's windows top-down first); beacons stay on the clock
  float pane = vWbPane.w * (1.0 - uWbIsLantern);
  // a tower pane (inside uLampWaveR.x of the Pharos axis) ranks on its world height alone (no jitter), so a higher
  // floor always catches strictly before a lower one; vWbPane.z still varies its pigment and dimming below
  float towerPane = step(uLampWaveR.x, length(vWbWorld.xz - uLampWave.xy));
  float waveG = hbLampGlow(uWindowGlow, hbLampRank(vWbWorld, pane > 0.5 ? vWbPane.z * towerPane : hbLampJitter(vWbWorld.xz)));
  float glow = smoothstep(0.02, 0.6, uWbIsLantern > 0.5 || pane > 0.5 ? waveG : uWindowGlow);
  float paneWarm = fract(vWbPane.z * 7.31) * ${f(WB_WINDOW_PANE.warm)};
  // decorative lantern glass takes the honey amber (WB_LANTERN_HONEY) at its own luminance: a black lens stays black
  vec3 lampTint = mix(uWbEmissive, WB_LANTERN_HONEY * (wbLuma(uWbEmissive) / wbLuma(WB_LANTERN_HONEY)), ${f(WB_LANTERN_HONEY_PULL)} * uWbIsLantern);
  vec3 e = mix(lampTint, ${v3(linearOf(WB_WINDOW_TINT_FLOOR))}, paneWarm * pane) * glow;
  float el = wbLuma(e) * uWbExposure;
  e *= min(1.0, uWbEmissiveCap * uWbLadderRef / max(el, 1e-4));
  e *= mix(1.0, (${f(WB_WINDOW_PANE.dim)} + ${f(1 - WB_WINDOW_PANE.dim)} * vWbPane.z) * (1.0 - ${f(WB_WINDOW_PANE.lowLamp)} * smoothstep(0.25, 1.0, vWbPane.y)), pane);
  col = mix(col, col * 0.35, glow) + e * uWbExposure;
#endif
#ifndef WB_EMISSIVE
  // P1-A the live PSI beacon sweeps woodblock light over the Pharos, the monuments and the cliffs: the beam's scattered
  // swath, the day heliograph coin and the fire down its own tower (the kit's hbBeamLight + hbPharosFire, albedo ×
  // light, exposed), printed in ${WB_BEAM_PRINT.steps} flat bokashi plates. Law 4: the increment never passes the civic rung (${f(WB_BEAM_PRINT.rung)} B) and by
  // night nor does the lit pixel; the bero-ai grade and the snow / pale ceilings below still hold it. Only the PSI
  // alarm's own lamp colour may print scarlet: any other beam light is One-Scarlet guarded where it lands
  float beamRef = wbLuma(uBeamLight) + wbLuma(uBeamSun.rgb) + wbLuma(uPharosFire.rgb) * uPharosFire.w;
  if (beamRef > 1e-5) {
    vec3 beamL = hbBeamLight(vWbWorld, n) + hbPharosFire(vWbWorld, n);
    float bt = clamp(wbLuma(beamL) / beamRef, 0.0, 1.0);
    float bq = (floor(bt * ${f(WB_BEAM_PRINT.steps)}) + smoothstep(0.35, 0.65, fract(bt * ${f(WB_BEAM_PRINT.steps)}))) / ${f(WB_BEAM_PRINT.steps)};
    vec3 beamAdd = albedo * beamL * (bq / max(bt, 1e-4)) * ao * uWbExposure * ${f(WB_BEAM_PRINT.gain)};
    float beamCap = ${f(WB_BEAM_PRINT.rung)} * uWbLadderRef;
    beamAdd *= min(1.0, beamCap / max(wbLuma(beamAdd), 1e-5));
    beamAdd = mix(beamAdd, beamAdd * min(1.0, max(beamCap - wbLuma(col), 0.0) / max(wbLuma(beamAdd), 1e-5)), smoothstep(0.2, 0.7, uNight));
    vec3 beamLit = col + beamAdd;
    float isAlarmBeam = max(wbAlarmLight(uBeamCol) * step(1e-5, wbLuma(uBeamLight)), wbAlarmLight(uPharosFire.rgb) * step(1e-3, uPharosFire.w));
    col = mix(beamLit, wbScarletGuard(beamLit), (1.0 - isAlarmBeam) * smoothstep(0.0, 0.01, wbLuma(beamAdd)));
  }
#endif
#ifdef WB_EMISSIVE
  // P1-06 shelter warmth: a lit shoji or lantern keeps ~70 % of its amber through a DANGER storm (glow-weighted), the
  // cold contraction falls on the stone around it
  col = wbBeroAi(col, mix(uAizuriSat, 1.0, ${f(WB_BERO_AI.shelter)} * glow));
#else
  col = wbBeroAi(col, uAizuriSat);
#endif
  // bokashi: the air graded in flat planes toward the horizon (warm apricot air at golden dusk, never clinical mint).
  // P1-06 one air (hbAerial's density): it thins with height (exp(-y / ${f(WB_AERIAL.heightM)} m)), so low coasts settle into the
  // haze while the crags, towers and the Pharos stay crisp
  float dist = length(vWbWorld - cameraPosition);
  float air = 1.0 - exp(-dist * uWbFog * exp(-max(vWbWorld.y, 0.0) / ${f(WB_AERIAL.heightM)}));
  air = (floor(air * 4.0) + smoothstep(0.35, 0.65, fract(air * 4.0))) * 0.25;
  // D3-04: uWbHaze is the dome's horizon pigment (before its aizuri-e): contracted here as the dome contracts it
  vec3 hazeCol = wbAizuri(mix(uWbHaze, uWbSunTint * 0.92, duskBounce * 0.55), uAizuriSat);
  // High only (uWbDetail, a uniform branch: Medium keeps the height decay alone): hbAerial's sun-side Mie forward
  // scatter warms the air when looking toward a low clear sun (0 at night and in a storm)
  if (uWbDetail > 0.75) {
    float mieW = smoothstep(-0.02, 0.08, L.y) * (${f(WB_AERIAL.mie[0])} + ${f(WB_AERIAL.mie[1])} * (1.0 - smoothstep(0.08, 0.55, L.y))) * (1.0 - uNight) * clearSky;
    float mie = pow(max(dot(-V, L), 0.0), 6.0) * mieW;
    hazeCol += uWbHaze * ${v3(WB_AERIAL.mieTint)} * mie;
  }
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
#if defined(WB_FOLIAGE) || defined(WB_TERRAIN)
  // One Scarlet firewall (the One Warm-Hue rule: [335°, 36°), S <= 0.44) applied after dusk tint, band 3 and haze
  col = wbScarletGuard(col);
#endif
#ifndef WB_EMISSIVE
  // P2-05 Law 4 rank 12, the LAST word on a snow mantle: after the ordinary lighting, the lantern pools and the haze it
  // never prints above min(${f(WB_SNOW.shaderY)}, ${f(WB_SNOW.shaderRatio)} B) display-linear Y at night, ${f(WB_SNOW.washi)} under the finished
  // min(${f(WB_SNOW.nightY)}, ${f(WB_SNOW.nightRatio)} B) rung so the post-FXAA washi grain stays under it too (snowShaderCap mirrors it), strictly
  // under the Shoals plate's 0.145 floor. A partial mantle edge is held as firmly (snowCapWeight); only the deliberate
  // lightning flash (its veiled share) rides above the ceiling. Phase 3: the same last word holds the unlit PALE
  // surfaces (paleK: limestone, pale roofs and sand), whose WB_NIGHT_PALE ceiling came before the pools and the haze
  float snowCeil = min(${f(WB_SNOW.shaderY)}, ${f(WB_SNOW.shaderRatio)} * uWbLadderRef) + flashY * (1.0 - hazeK);
  col *= mix(1.0, min(1.0, snowCeil / max(wbLuma(col), 1e-4)), smoothstep(${f(WB_NIGHT_PALE.night[0])}, ${f(WB_NIGHT_PALE.night[1])}, uNight) * max(clamp(snowK * 10.0, 0.0, 1.0), paleCapK));
#endif
#ifdef WB_ALPHA_CUT
  if (base.a < uWbAlphaCut) discard;
#endif
#if defined(WB_VEG) || defined(WB_GC)
  // P3-04 bokashi ink-in, beside the alpha cut (after the last derivative): an interleaved-gradient-noise dissolve whose
  // front prints a crisp sumi band first; a uniform branch, skipped once printed
  if (uWbInkIn < 0.999) {
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (ign > uWbInkIn) discard;
    col *= mix(1.0, ${f(WB_INK_IN.ink)}, 1.0 - smoothstep(0.0, ${f(WB_INK_IN.edge)}, uWbInkIn - ign));
  }
#endif
  gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);
#ifndef HB_LITE
  float oid = vWbObject >= 0.0 ? vWbObject : uWbObjectId;
  gInk = wbInkTexel(vn, oid, uWbInk, uWbThin, goldK > 0.5 ? 1.0 : 0.0, inShadow);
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
  /**
   * WB_VEG instanced flora: the world uniforms it adds (uSwayWind, uSwayTime, uSwayK, uSwayGust, uFoliage, uSeasonPhase).
   * hb_wb_terrain takes only its uFoliage (the winter lawn cooling).
   */
  veg?: WoodblockUniforms | undefined;
  /**
   * WB_GC instanced ground cover (foliage kind only, with `veg` for the sway / season uniforms): its own uniforms
   * (uWbFlowerScale). The program is hb_wb_groundcover: thin silhouette ink at WB_GC_INK under one shared object id.
   */
  gc?: WoodblockUniforms | undefined;
  /**
   * P2-04 the world season (uFoliage, uSeasonPhase) for hb_wb_terrain and EVERY hb_wb_foliage: the base program too, so
   * the baked hero niwaki take the year without the WB_VEG variant (never `veg` for them: WB_VEG reads aVegMeta, which
   * their cell geometry lacks, and an unbound vec4 would zero their albedo).
   */
  season?: WoodblockUniforms | undefined;
}

/** Builds one woodblock surface program (GLSL3). Per-material uniforms are fresh; world/mood uniforms are shared. */
export function createWoodblockSurface(p: WoodblockSurfaceParams): THREE.ShaderMaterial {
  const flags = WOODBLOCK_KIND_FLAGS[p.kind];
  const gc = !!p.gc && p.kind === "foliage";
  const opts: WoodblockProgramOptions = {
    objectAttr: p.objectAttr, map: !!p.map, alphaCut: p.alphaCut !== undefined, patternAttr: p.patternAttr, veg: !!p.veg && p.kind === "foliage", gc,
  };
  const name = gc ? WB_GC_PROGRAM : WOODBLOCK_PROGRAMS[p.kind];
  const defines = woodblockDefines(p.kind, opts);
  if (p.lite) defines.HB_LITE = "";
  const uniforms: WoodblockUniforms = {
    uWbDusk: { value: 0 },
    uWbShadowK: { value: new THREE.Vector4(0.2, 4, 0, 0) },
    uLightning: { value: 0 },
    uWbFlashDir: { value: new THREE.Vector3(0, 1, 0) },
    uAtlasMix: woodblockGlobals.uAtlasMix,
    uWbLadderRef: woodblockGlobals.uWbLadderRef,
    uWbDetail: woodblockGlobals.uWbDetail,
    uWbMotion: woodblockGlobals.uWbMotion,
    uWbKiraT: woodblockGlobals.uWbKiraT,
    uSnowCover: woodblockGlobals.uSnowCover,
    uRunup: runupUniforms.uRunup,
    ...p.shared,
    ...(opts.veg || gc ? p.veg : {}),
    ...(gc ? p.gc : {}),
    ...(p.kind === "terrain" && p.veg?.uFoliage ? { uFoliage: p.veg.uFoliage } : {}),
    ...((p.kind === "terrain" || p.kind === "foliage") && p.season?.uFoliage ? { uFoliage: p.season.uFoliage } : {}),
    ...((p.kind === "terrain" || p.kind === "foliage") && p.season?.uSeasonPhase ? { uSeasonPhase: p.season.uSeasonPhase } : {}),
    uWbBase: { value: (p.base ?? new THREE.Color(1, 1, 1)).clone() },
    uWbObjectId: { value: p.objectId ?? (gc ? WOODBLOCK_OBJECT_IDS.groundcover : WOODBLOCK_OBJECT_IDS.none) },
    uWbInk: { value: gc ? WB_GC_INK : flags.ink },
    uWbThin: { value: flags.thin },
    uWbGold: { value: flags.gold },
    // P3-04: the flora / ground-cover program's own ink-in (printed by default; its owner eases it on attach)
    ...(opts.veg || gc ? { uWbInkIn: { value: 1 } } : {}),
  };
  // hb_wb_terrain and every hb_wb_foliage read the season (P2-04): the world's when the owner shares it, else midsummer
  if (p.kind === "terrain" || p.kind === "foliage") {
    uniforms.uFoliage ??= { value: new THREE.Vector4(0, 1, 0, 0) };
    uniforms.uSeasonPhase ??= { value: 0.5 };
  }
  if (p.map) uniforms.uWbMap = { value: p.map };
  if (p.alphaCut !== undefined) uniforms.uWbAlphaCut = { value: p.alphaCut };
  if (p.kind === "emissive") {
    const role = p.emissive?.role ?? "window";
    const fallback = role === "window" ? WB_WINDOW_TINT : WOODBLOCK_TOKENS.paperRim;
    uniforms.uWbEmissive = { value: (p.emissive?.color ?? new THREE.Color(fallback)).clone() };
    uniforms.uWbEmissiveCap = { value: EMISSIVE_CAPS[EMISSIVE_ROLES[role]] };
    // the lamp-wave role is explicit: a calibrated window cap must never be mistaken for a lantern's
    uniforms.uWbIsLantern = { value: role === "lantern" ? 1 : 0 };
    uniforms.uWbLadderRef ??= { value: WB_FINISHED_BEACON };
  }
  const m = new THREE.ShaderMaterial({
    name,
    glslVersion: THREE.GLSL3,
    vertexShader: WOODBLOCK_VERT,
    fragmentShader: WOODBLOCK_FRAG,
    uniforms,
    defines,
    // WB_GC writes its own pigment and ground AO (the HBGC geometry carries no COLOR_0)
    vertexColors: !gc,
    side: p.side ?? (p.kind === "foliage" ? THREE.DoubleSide : THREE.FrontSide),
    fog: false,
    lights: false,
    toneMapped: false,
  });
  m.customProgramCacheKey = () => `${name}_v1_${Object.keys(m.defines ?? {}).sort().join(".")}`;
  // P1-13: lantern / civic glass carries no pane attributes; pin them to zero (never a stale generic attribute value)
  if (p.kind === "emissive") Object.assign(m.defaultAttributeValues as Record<string, number[]>, { hbWin: [0, 0, 0, 0], hbWinC: [0, 0, 0] });
  m.userData.wbMrt = true;
  return m;
}
