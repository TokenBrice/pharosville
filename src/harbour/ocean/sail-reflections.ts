/**
 * Smeared sail reflections (v3 woodblock sea): ONE InstancedMesh of at most MAX_SAIL_REFLECTIONS flat water-plane
 * streaks. Each streak is anchored under its hull and runs along the horizontal camera-to-boat vector toward the
 * viewer, as long as the mirrored mast would reach on the water from this camera height (D·h / (H + h)). The press
 * prints the hull end of that mirror as a painterly water mirror: a tapered stack of 7–10 crisp horizontal woodblock
 * bars alternating Prussian ink (#031934) and the live sail pigment, smeared over ~1.72 masts of the hull and fading
 * toward the viewer, so a boat hidden behind an island never leaves a stack floating on open water. The bars break on
 * the sea's one world-anchored crest phase (wbCrestPhase, the same clock as the water highlights and the mirrored
 * arch): they breathe and shear sideways in place, never travel — a moored hull keeps its dark waterline contact
 * shadow (row 0) and no fake wake.
 *
 * Sea state: every vertex of the (subdivided) streak rides the same swell the ocean surface was displaced by
 * (ocean-disp.ts hbOceanDisp: Gerstner waves, coastal damping and shoaling, plus the Kelvin wake height on Full tiers),
 * REFLECTION_SURFACE_BIAS proud of it, so in sea state 3 the mirror follows the swells instead of being cut into
 * horizontal strips by every crest that rises through a flat plane. The sea uniforms are the ocean's own (bindSea).
 *
 * Camera alignment: the instance matrix keeps the hull → camera axis (z) and the hull's projected width (x) in the
 * water plane. The vertex shader lays every oval row along the camera's own horizontal right, so the rows print
 * level on screen however obliquely the boat is seen, while the stack itself follows the mirrored mast (the same
 * nadir-converging line as the mast above it): it never shears sideways off the hull.
 *
 * MRT: the material is a woodblock MRT writer (userData.wbMrt) whose HB_LITE program is chosen at draw time from
 * the bound render target (one colour attachment = WoodblockMRTPass.lite = HB_LITE; two = full RT0 + RT1), so a
 * quality-tier change that reaches the ocean before (or after) the post chain can never draw a one-output program
 * into the two-attachment FBO ("Active draw buffers with missing fragment shader outputs").
 */
import * as THREE from "three";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { PREPARATION_DEFINES, TIER_PREPARATION_OWNER, type TierPreparationScope } from "../engine/types";
import { FLEET_DATA_TEXELS, FLEET_PAINT_TEXELS, fleetUniformsOf } from "../fleet/fleet-material";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { duskParchment } from "../world/woodblock-materials";
import { WB_CREST_PHASE_GLSL, WB_NIGHT_REFLECTION_CAP } from "./shaders/surface";
import { OCEAN_DISP_GLSL } from "./shaders/ocean-disp";
import { SWELL_PHASE_GLSL } from "./waves";
import { GUST_GLSL } from "../weather/gust";

export const MAX_SAIL_REFLECTIONS = 160;
/** Ink of the dark ovals between the sail-coloured ones (Prussian ink). */
export const REFLECTION_INK = "#031934";
/**
 * Height above mean sea level of the instance frame (m): the reference the mirror length is measured from. The vertex
 * shader replaces it per vertex with the displaced sea surface + REFLECTION_SURFACE_BIAS.
 */
export const REFLECTION_Y = 0.32;
/** How far (m) the streak rides above the displaced sea surface: clear of the ocean mesh's chord error, under every hull. */
export const REFLECTION_SURFACE_BIAS = 0.06;
/** Streak subdivisions (across, along): fine enough that the swell's chord sag stays under the surface bias. */
export const REFLECTION_SEGMENTS: readonly [number, number] = [4, 24];
/**
 * The ocean uniforms the streak reads: its vertex displacement (OceanService.shared + the Kelvin wake height) and the
 * v3 sea's Shoals disc (uWbShoals: centre xz, radius; radius 0 until bound), which the night mask reads.
 */
export const SAIL_REFLECTION_SEA_UNIFORMS = ["uSea", "uSdf", "uSdfBounds", "uSceneCenter", "uMainlandFade", "uWakeLive", "uLiveBounds", "uRibbonsOn", "uWbShoals", "uGust"] as const;
export type SailReflectionSeaUniforms = Partial<Record<(typeof SAIL_REFLECTION_SEA_UNIFORMS)[number], THREE.IUniform>>;
/** The printed stack ends this many mast heights from the hull (the rest of the mirror is left to the sea). */
export const REFLECTION_PRINT_MASTS = 1.72;
/** Bars per stack: 7 … 10 by seed. */
export const REFLECTION_OVALS: readonly [number, number] = [7, 10];
/** How far a bar row breathes along the stack (share of a row) and shears across it (share of the hull width) on the crest. */
export const REFLECTION_CREST_SWAY: readonly [number, number] = [0.12, 0.05];
/**
 * Inside a gust's cat's-paw (the sea's own uGust, bound with the sea: frozen under reduced motion) the mirrored bars
 * lean and sway across by up to this share of the hull width, in lockstep with the wind that ruffles the water.
 */
export const REFLECTION_GUST_SWAY = 0.06;

export interface SailReflectionInput {
  x: number;
  z: number;
  /** Rig height above the waterline (m). */
  mast: number;
  /** Sail spread across (m): the hull's fore-and-aft extent when the heading below is known. */
  width: number;
  /** Optional bow direction on the water (unit-ish); with `beam` the streak spans the hull's projected width. */
  fx?: number; fz?: number;
  /** Optional athwartships extent (m): beam or yard, whichever is wider. */
  beam?: number;
  /** Linear sail colour. */
  r: number; g: number; b: number;
  /** Sail set 0 (struck) … 1 (full). */
  set: number;
  seed: number;
}

type StreakShape = Pick<SailReflectionInput, "x" | "z" | "mast" | "width"> & Partial<Pick<SailReflectionInput, "fx" | "fz" | "beam">>;

/** Length on the water (m) of a mast of height h mirrored at horizontal distance d from a camera at height H. */
export function reflectionLength(h: number, d: number, camHeight: number): number {
  const H = Math.max(1, camHeight);
  return Math.max(0, (d * h) / (H + h));
}

/** Fraction (0, 1] of a streak of `len` that the press prints: at most REFLECTION_PRINT_MASTS masts from the hull. */
export function printedFraction(len: number, mast: number): number {
  if (!(len > 0)) return 1;
  return Math.min(1, Math.max(0.05, (mast * REFLECTION_PRINT_MASTS) / len));
}

/** Woodblock harmony under the hero sails: a confident print at Passage and Waterline (2.1: up from 0.72). */
export const REFLECTION_STRENGTH = 0.84;
/** Dusk: the mirrored cloth warms toward this parchment gold (its own value kept); night: it settles into Prussian ink. */
export const REFLECTION_DUSK = "#efd29c";
export const REFLECTION_NIGHT = "#28445c";
/** uAtlasMix over which the stack fades out (gone by the Atlas: the swollen glyphs print without a mirror). */
export const REFLECTION_ATLAS_FADE: readonly [number, number] = [0.2, 0.8];
/** Opacity scale at night (the reflections sit back under the night ladder's lamps and windows). */
export const REFLECTION_NIGHT_ALPHA = 0.7;
/** Night: a warm lamp accent on the first cloth bar under each hull (its stern lantern's mirror), under Law 4. */
export const REFLECTION_LAMP = "#ffc27a";
export const REFLECTION_LAMP_CAP = WB_NIGHT_REFLECTION_CAP;
/**
 * Law 4 headroom: by night (REFLECTION_NIGHT_CAP_RAMP of the night share) no mirrored bar prints brighter than this
 * finished linear luminance × uWbLadderRef — P1-14's one night-reflection cap, shared with the sea's moon path, lamp
 * glints and arch bars: a quarter of the finished beacon once P1-12 sets the ladder, under the decorative lantern.
 */
export const REFLECTION_NIGHT_CAP = WB_NIGHT_REFLECTION_CAP;
export const REFLECTION_NIGHT_CAP_RAMP: readonly [number, number] = [0.25, 0.7];
/** The night ladder's decorative-lantern rung both caps sit under. */
export const REFLECTION_LADDER_MAX = NIGHT_LUMINANCE_LADDER.decorativeLanternMax;
/**
 * Law 5: by moonlight no mirrored bar lies across the Shoals' moonlit plate (the dark hulls moored on it keep their
 * 3:1): the stack fades out inside this share of the Shoals radius (full mask .. clear), over the night cap's ramp.
 */
export const REFLECTION_SHOALS_MASK: readonly [number, number] = [1.3, 1.5];
/**
 * Phase 4 Waterline / Passage print: the stack's contrast against the sea at low altitude (×1.7: crisp Prussian ink
 * and warm sail-pigment bands), easing back to 1 over the same Atlas range the stack fades out on. The boost is split
 * between opacity (capped at REFLECTION_MAX_ALPHA) and the sail band's pigment value.
 */
export const REFLECTION_CONTRAST = 1.7;
export const REFLECTION_MAX_ALPHA = 0.96;
/** Share of the contrast boost carried by the sail band's pigment value (the rest by opacity). */
export const REFLECTION_SAIL_LIFT = 0.45;

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/**
 * The press's one solar dusk (uDuskK): the sea's liquid-gold ribbons (a low sun, surface.ts goldK's sun share) or the
 * stone's evening parchment (duskParchment), whichever is warmer — so the mirrored cloth warms in lockstep with both,
 * from a low golden sun, long before the night share moves.
 */
export function solarDusk(s: { night: number; sunY: number; hour: number }): number {
  const day = 1 - Math.min(1, Math.max(0, s.night));
  const lowSun = (1 - smooth(0.13, 0.68, s.sunY)) * day;
  return Math.max(smooth(0.1, 0.4, lowSun), duskParchment(s));
}
/** CPU twin of the shader's dusk weight: the solar dusk, handing over to the twilight (0 by day and deep night). */
export function reflectionDusk(night: number, solar = 0): number {
  return Math.max(Math.min(1, Math.max(0, solar)), smooth(0.05, 0.4, night) * (1 - smooth(0.55, 0.9, night)));
}
/** CPU twin of the low-altitude contrast boost: REFLECTION_CONTRAST at Passage / Waterline … 1 at the Atlas. */
export function reflectionContrast(atlasMix: number): number {
  return 1 + (REFLECTION_CONTRAST - 1) * (1 - smooth(REFLECTION_ATLAS_FADE[0], REFLECTION_ATLAS_FADE[1], atlasMix));
}
/** CPU twin of the stack's opacity scale (before the oval, keep and taper terms): strength × boost × night × Atlas fade. */
export function reflectionOpacity(atlasMix: number, night: number, strength = REFLECTION_STRENGTH): number {
  const a = strength * reflectionContrast(atlasMix) * (1 + (REFLECTION_NIGHT_ALPHA - 1) * Math.min(1, Math.max(0, night)));
  return Math.min(REFLECTION_MAX_ALPHA, a) * (1 - smooth(REFLECTION_ATLAS_FADE[0], REFLECTION_ATLAS_FADE[1], atlasMix));
}
/** Oval count for a seed in [0, 1). */
export function ovalCount(seed: number): number {
  const [lo, hi] = REFLECTION_OVALS;
  const s = seed - Math.floor(seed);
  return Math.min(hi, lo + Math.floor(s * (hi - lo + 1)));
}

/** A 1×1 stand-in until bindSea hands over the ocean's own texture (no sea: a flat, undamped plane). */
const standIn = (rgba: readonly number[]) => Object.assign(new THREE.DataTexture(new Uint8Array(rgba), 1, 1), { needsUpdate: true });

const toward = new THREE.Vector3(), across = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), origin = new THREE.Vector3();

/**
 * Instance matrix of one streak: local quad x ∈ [-0.5, 0.5] spans the hull's width across the view, local z ∈ [0, 1]
 * runs `length` from the hull toward the camera, y is the water plane. Returns the length used.
 */
export function sailReflectionMatrix(out: THREE.Matrix4, s: StreakShape, cam: THREE.Vector3, y = REFLECTION_Y): number {
  let dx = cam.x - s.x, dz = cam.z - s.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-3) { dx = 0; dz = 1; } else { dx /= d; dz /= d; }
  const len = Math.min(reflectionLength(s.mast, d, cam.y - y), s.mast * 3.2, Math.max(0, d - 2));
  // the hull's extent across the view and along it (a bow-on hull is narrow and deep, a broadside one wide)
  let width = s.width, depth = s.width * 0.3;
  const fl = s.fx !== undefined && s.fz !== undefined ? Math.hypot(s.fx, s.fz) : 0;
  if (fl > 1e-6 && s.beam !== undefined) {
    const bx = s.fx! / fl, bz = s.fz! / fl;
    const alongBow = Math.abs(bx * dx + bz * dz), acrossBow = Math.abs(bx * dz - bz * dx);
    width = Math.max(1, acrossBow * s.width + alongBow * s.beam);
    depth = alongBow * s.width + acrossBow * s.beam;
  }
  toward.set(dx, 0, dz);
  across.set(dz, 0, -dx);   // right of the streak as seen from the camera
  // start just inside the hull's near waterline, so the first (ink) oval tucks under the hull
  const lead = depth * 0.25;
  origin.set(s.x + dx * lead, y, s.z + dz * lead);
  out.makeBasis(across.multiplyScalar(width), up, toward.multiplyScalar(Math.max(len, 1e-3)));
  out.setPosition(origin);
  return len;
}

/**
 * Nearest-first selection of at most `max` candidates by squared horizontal distance to the camera, written to `out`
 * (which may be `items` itself: the frame path selects in place, without allocating).
 */
export function nearestReflections<T extends { x: number; z: number }>(items: readonly T[], cam: THREE.Vector3, max = MAX_SAIL_REFLECTIONS, out: T[] = []): T[] {
  if (out !== items) { out.length = 0; for (const it of items) out.push(it); }
  if (out.length <= max) return out;
  const { x, z } = cam;
  out.sort((a, b) => (a.x - x) ** 2 + (a.z - z) ** 2 - ((b.x - x) ** 2 + (b.z - z) ** 2));
  out.length = max;
  return out;
}

export const SAIL_REFLECTION_VERT = /* glsl */ `
in vec4 aSail;   // x sail set, y seed, z printed fraction of the streak, w oval count
#ifndef HB_LITE
uniform sampler2D uWakeLive;
uniform vec4 uLiveBounds;
uniform float uRibbonsOn;
#endif
uniform float uSeaRide;   // 1 once the ocean's own sea is bound; 0 keeps the legacy flat REFLECTION_Y plane
${OCEAN_DISP_GLSL}
out vec2 vUv;
out vec2 vXz;
out vec3 vSail;
out vec4 vSet;
void main() {
  vUv = vec2(position.x + 0.5, position.z);
#ifdef USE_INSTANCING_COLOR
  vSail = instanceColor;
#else
  vSail = vec3(0.8, 0.76, 0.66);
#endif
  vSet = aSail;
  mat4 m = modelMatrix * instanceMatrix;
  vec3 axisX = m[0].xyz;       // the hull's width across the view
  vec3 along = m[2].xyz;       // hull -> camera on the water, full streak length
  // oval rows lie along the camera's horizontal right: level on screen at every obliquity
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  right.y = 0.0;
  float rl = length(right);
  vec3 side = rl > 1e-4 ? right / rl : normalize(axisX);
  side *= dot(side, axisX) < 0.0 ? -1.0 : 1.0;
  vec3 world = m[3].xyz + side * (position.x * length(axisX)) + along * position.z;
  // ride the sea: the ocean surface's own displacement at this point (same swell, damping, shoaling and camera fade as
  // surface-vertex.ts), a hair proud of it, so a crest never cuts the mirror into strips
  float coast, damp;
  float camD = length(world.xz - cameraPosition.xz);
  float sea = hbOceanDisp(world.xz, camD, coast, damp);
#ifndef HB_LITE
  if (uRibbonsOn > 0.5) {
    vec2 ruv = (world.xz - uLiveBounds.xy) / max(uLiveBounds.zw - uLiveBounds.xy, vec2(1.0));
    vec2 re = min(ruv, 1.0 - ruv);
    float rIn = smoothstep(0.0, 0.04, min(re.x, re.y));
    if (rIn > 0.001) sea += clamp(textureLod(uWakeLive, clamp(ruv, 0.0, 1.0), 0.0).a, -0.45, 0.55) * rIn * (1.0 - smoothstep(260.0, 720.0, camD));
  }
#endif
  world.y += uSeaRide * (sea - ${REFLECTION_Y.toFixed(2)} + ${REFLECTION_SURFACE_BIAS.toFixed(2)});
  vXz = world.xz;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

export const SAIL_REFLECTION_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
#ifndef HB_LITE
layout(location = 1) out vec4 gInk;
#endif
in vec2 vUv;
in vec2 vXz;
in vec3 vSail;
in vec4 vSet;
uniform vec3 uInk, uDusk, uNightInk, uLamp;
uniform float uWbExposure, uStrength, uNight, uAtlasMix, uTime, uDuskK, uWbLadderRef;
uniform vec4 uWbShoals;
uniform vec4 uGust;
${SWELL_PHASE_GLSL}
${WB_CREST_PHASE_GLSL}
${GUST_GLSL}
float wbHash(vec2 p) { return fract(sin(dot(p, vec2(41.37, 289.11))) * 43758.5453); }
void main() {
  // the sea's one crest clock at this point of the mirror: the bars breathe and shear on it, in place
  float crest = wbCrestPhase(vXz, uTime);
  // v: 0 at the hull's waterline ... 1 where the printed stack ends
  float v = vUv.y / max(vSet.z, 1e-3);
  float u = vUv.x - 0.5;
  float n = vSet.w;
  float vk = v * n;
  float k0 = floor(vk);
  vk += ${REFLECTION_CREST_SWAY[0].toFixed(2)} * sin(crest + k0 * 1.7) * step(0.5, k0);   // row 0 (the contact shadow) holds still
  float k = floor(vk), f = fract(vk) - 0.5;
  float t = (k + 0.5) / n;                         // the row's centre: one clean bar per row
  float taper = mix(0.5, 0.22, t);                 // widest under the hull, thinning toward the viewer
  float jitter = (wbHash(vec2(k, vSet.y)) - 0.5) * 0.05 * t + ${REFLECTION_CREST_SWAY[1].toFixed(2)} * t * sin(crest + 2.3 * k);
  // the gusts' cat's-paws: the bars lean and sway on the same wind that ruffles the water round them
  jitter += ${REFLECTION_GUST_SWAY.toFixed(3)} * t * hbGust(vXz, uGust.w, uGust.xy) * uGust.z * (0.6 + 0.4 * sin(crest + 1.3 * k));
  // a crisp woodblock bar (superellipse): square-shouldered, its ends cut soft
  vec2 b = abs(vec2((u - jitter) / taper, f * 2.2));
  b *= b;
  float o = sqrt(sqrt(dot(b, b)));
  float aa = fwidth(o) * 0.75 + 1e-3;
  float oval = (1.0 - smoothstep(0.86 - aa, 0.86 + aa, o)) * step(v, 1.0) * step(0.0, k);
  float keep = k < 2.0 ? 1.0 : step(0.2, wbHash(vec2(k + 7.0, vSet.y)));
  float ink = 1.0 - mod(k, 2.0);                  // row 0 is ink: the waterline shadow that ties the stack to its hull
  // Waterline / Passage contrast boost (×${REFLECTION_CONTRAST.toFixed(1)}), easing back to 1 toward the Atlas
  float atlas = 1.0 - smoothstep(${REFLECTION_ATLAS_FADE[0].toFixed(2)}, ${REFLECTION_ATLAS_FADE[1].toFixed(2)}, uAtlasMix);
  float boost = 1.0 + ${(REFLECTION_CONTRAST - 1).toFixed(2)} * atlas;
  // the mirrored cloth at its own value (lifted by the boost): a parchment-gold warmth through dusk, Prussian ink by night
  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
  vec3 sail = vSail * mix(0.56, 0.3, uNight) * (1.0 + ${REFLECTION_SAIL_LIFT.toFixed(2)} * (boost - 1.0));
  float sl = dot(sail, LUMA);
  // one solar dusk with the stone and the sea's gold ribbons (uDuskK), handing over to the twilight
  float dusk = max(uDuskK, smoothstep(0.05, 0.4, uNight) * (1.0 - smoothstep(0.55, 0.9, uNight)));
  sail = mix(sail, uDusk * (sl / max(dot(uDusk, LUMA), 1e-4)), 0.5 * dusk);
  sail = mix(sail, uNightInk * (0.7 * sl / max(dot(uNightInk, LUMA), 1e-4)), 0.55 * smoothstep(0.5, 1.0, uNight));
  // night: the first cloth bar carries a warm lamp accent (the stern lantern's mirror), at the ladder's cap
  float lampK = smoothstep(0.5, 1.0, uNight) * (1.0 - step(1.5, k)) * (1.0 - ink) * (1.0 - smoothstep(0.1, 0.45, abs(u - jitter) / taper));
  sail = mix(sail, uLamp * (${REFLECTION_LAMP_CAP.toFixed(2)} * uWbLadderRef / max(dot(uLamp, LUMA), 1e-4)), 0.45 * lampK);
  vec3 col = mix(sail, uInk * mix(1.0, 0.6, uNight), ink);
  // Law 4 / P1-14: by night no mirrored bar prints brighter than the one night-reflection cap, ${REFLECTION_NIGHT_CAP.toFixed(2)} * uWbLadderRef
  // (finished linear luminance), the very cap the sea's moon path, lamp glints and arch bars hold
  float nightCap = smoothstep(${REFLECTION_NIGHT_CAP_RAMP[0].toFixed(2)}, ${REFLECTION_NIGHT_CAP_RAMP[1].toFixed(2)}, uNight);
  float capY = mix(16.0, ${REFLECTION_NIGHT_CAP.toFixed(2)} * uWbLadderRef, nightCap);
  col *= min(1.0, capY / max(dot(col, LUMA), 1e-4));
  float fade = 1.0 - smoothstep(0.35, 1.0, t);
  float a = oval * keep * fade * vSet.x * mix(1.0, 0.82 + 0.18 * sin(crest), step(0.5, k)) * min(${REFLECTION_MAX_ALPHA.toFixed(2)}, uStrength * boost * mix(1.0, ${REFLECTION_NIGHT_ALPHA.toFixed(2)}, clamp(uNight, 0.0, 1.0))) * atlas;
  // Law 5: by moonlight the stack fades out over the Shoals' plate (uWbShoals radius 0 until the v3 sea is bound)
  float shoalsR = length(vXz - uWbShoals.xy) / max(uWbShoals.z, 1.0);
  a *= 1.0 - step(0.5, uWbShoals.z) * nightCap * (1.0 - smoothstep(${REFLECTION_SHOALS_MASK[0].toFixed(2)}, ${REFLECTION_SHOALS_MASK[1].toFixed(2)}, shoalsR));
  if (a < 0.004 || v >= 1.0) discard;
  gColor = vec4(col / max(uWbExposure, 1e-3), a);
#ifndef HB_LITE
  // alpha 0: NormalBlending leaves the sea's RT1 texel exactly as written (0 * src + 1 * dst)
  gInk = vec4(0.0);
#endif
}
`;

export class SailReflectionSystem implements TierPreparationScope {
  readonly mesh: THREE.InstancedMesh;
  readonly material: THREE.ShaderMaterial;
  private preparationLite: boolean | null = null;
  private seaBound = false;
  /** Drawn frames left to look for the ocean by name (a scene without one is never walked every frame). */
  private seaTries = 120;
  private readonly sail: THREE.InstancedBufferAttribute;
  private readonly m = new THREE.Matrix4();
  private readonly c = new THREE.Color();
  /** Owned per system: a module-lifetime texture would keep a dispose listener (and its renderer) for every mount. */
  private readonly standIns = [standIn([255, 0, 0, 255]), standIn([0, 0, 0, 0])] as const;

  /** `seaTime`: the ocean's sea clock (the crest phase's t); a private still clock when absent. */
  constructor(max = MAX_SAIL_REFLECTIONS, seaTime: THREE.IUniform<number> = { value: 0 }) {
    const geo = new THREE.PlaneGeometry(1, 1, REFLECTION_SEGMENTS[0], REFLECTION_SEGMENTS[1]);
    geo.rotateX(-Math.PI / 2);      // x across, z along (from -0.5 … 0.5)
    geo.translate(0, 0, 0.5);       // z ∈ [0, 1]: from the hull toward the viewer
    this.sail = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    this.sail.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aSail", this.sail);
    this.material = new THREE.ShaderMaterial({
      name: "hb_wb_sail_reflection", glslVersion: THREE.GLSL3, vertexShader: SAIL_REFLECTION_VERT, fragmentShader: SAIL_REFLECTION_FRAG,
      uniforms: {
        uInk: { value: new THREE.Color(REFLECTION_INK) },
        uWbExposure: woodblockGlobals.uWbExposure,
        uAtlasMix: woodblockGlobals.uAtlasMix,
        uWbLadderRef: woodblockGlobals.uWbLadderRef,
        uDusk: { value: new THREE.Color(REFLECTION_DUSK) },
        uNightInk: { value: new THREE.Color(REFLECTION_NIGHT) },
        uStrength: { value: REFLECTION_STRENGTH },
        uNight: { value: 0 },
        uDuskK: { value: 0 },
        uLamp: { value: new THREE.Color(REFLECTION_LAMP) },
        uTime: seaTime,
        // the sea (bindSea: the ocean's shared uniforms); the legacy flat plane until then
        uSeaRide: { value: 0 },
        uSea: { value: new THREE.Vector4(0, 0, 0, 0) },
        uSdf: { value: this.standIns[0] as THREE.Texture },
        uSdfBounds: { value: new THREE.Vector4(0, 0, 0, 0) },
        uSceneCenter: { value: new THREE.Vector2(0, 0) },
        uMainlandFade: { value: 0 },
        uWakeLive: { value: this.standIns[1] as THREE.Texture },
        uLiveBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRibbonsOn: { value: 0 },
        uWbShoals: { value: new THREE.Vector4(0, 0, 0, 0) },
        // the sea's gust (bindSea); still air until bound
        uGust: { value: new THREE.Vector4(0.6, 0.8, 0, 0) },
      },
      defines: {},
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.NormalBlending, toneMapped: false, fog: false,
    });
    (this.material as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES] = () => this.variantDefines();
    this.material.customProgramCacheKey = () => `hb_wb_sail_reflection_v5_${this.targetLite() ? 1 : 0}`;
    // always an MRT writer: WoodblockMRTPass draws it in Pass A only (RT0 + RT1, or RT0 alone when lite)
    this.material.userData.wbMrt = true;
    this.mesh = new THREE.InstancedMesh(geo, this.material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -9;     // right after the sea (-10), before every other transparent
    this.mesh.name = "sail-reflections";
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    (this.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER] = this;
    // the bound target is the truth: its colour-attachment count picks the program before the draw; the first drawn
    // frame also finds the ocean (named "ocean", ocean-system.ts) and rides its own sea uniforms from then on
    this.mesh.onBeforeRender = (renderer, scene) => {
      if (!this.seaBound) this.bindSeaFrom(scene);
      this.matchTarget(renderer.getRenderTarget());
    };
  }

  /** True once the streaks ride the ocean's own sea uniforms. */
  get seaBoundToOcean(): boolean { return this.seaBound; }

  /**
   * Shares the ocean's sea uniforms (OceanService.shared and the ocean material's Kelvin wake inputs) by reference, so
   * the streaks displace with the very swell the surface was drawn with. Keys were declared at construction (the
   * program's uniform list never misses one); only the IUniform objects are swapped.
   */
  bindSea(sea: SailReflectionSeaUniforms): void {
    const u = this.material.uniforms;
    let bound = 0;
    for (const k of SAIL_REFLECTION_SEA_UNIFORMS) {
      const src = sea[k];
      if (src) { u[k] = src; bound++; }
    }
    if (sea.uSea && sea.uSdf) { this.seaBound = true; u.uSeaRide!.value = 1; }
    if (bound) this.material.uniformsNeedUpdate = true;
  }

  private bindSeaFrom(scene: THREE.Object3D): void {
    if (this.mesh.count === 0 || this.seaTries <= 0) return;
    this.seaTries--;
    const ocean = scene.getObjectByName("ocean") as THREE.Mesh | undefined;
    const mat = ocean && !Array.isArray(ocean.material) ? ocean.material as THREE.ShaderMaterial : undefined;
    if (mat?.uniforms?.uSea && mat.uniforms.uSdf) this.bindSea(mat.uniforms as SailReflectionSeaUniforms);
  }

  get capacity(): number { return this.mesh.instanceMatrix.count; }

  /** True while the HB_LITE (single colour output) program is selected. */
  get lite(): boolean { return "HB_LITE" in (this.material.defines ?? {}); }

  private targetLite(): boolean { return this.preparationLite ?? this.lite; }

  private variantDefines(): Record<string, string> {
    const defines = { ...(this.material.defines as Record<string, string>) };
    if (this.targetLite()) defines.HB_LITE = ""; else delete defines.HB_LITE;
    return defines;
  }

  /** Tier hint (the draw-time target match below has the last word). */
  setLite(lite: boolean): void {
    if (this.lite === lite) return;
    const d = { ...this.material.defines };
    if (lite) d.HB_LITE = ""; else delete d.HB_LITE;
    this.material.defines = d;
    this.material.needsUpdate = true;
  }

  /** Synchronously select a target tier variant for preparation; live defines stay untouched. */
  preparationScope(lite: boolean): () => void {
    const previous = this.preparationLite;
    this.preparationLite = lite;
    return () => { this.preparationLite = previous; };
  }

  /**
   * HB_LITE exactly when the bound target has fewer than two colour attachments (WoodblockMRTPass.lite, or any
   * single-output target); two attachments always get the gInk program. Returns the lite state now selected.
   */
  matchTarget(target: THREE.WebGLRenderTarget | null): boolean {
    const mrt = (target?.textures?.length ?? 0) > 1;
    this.setLite(!mrt);
    return !mrt;
  }

  /** Bound helper so ocean-system can keep `sail-reflections` lazy-split (type-only import). */
  readonly solarDusk = solarDusk;

  /** This frame's streaks (scratch: rewritten by every update). */
  private readonly chosen: SailReflectionInput[] = [];

  /**
   * Writes the nearest sails (≤ capacity) for this camera. Returns the instance count. `dusk`: the shared solar dusk
   * (solarDusk), 0 when absent.
   */
  update(items: readonly SailReflectionInput[], cam: THREE.Vector3, night: number, dusk = 0): number {
    const chosen = this.chosen;
    chosen.length = 0;
    for (const s of items) if (s.set > 0.05 && s.mast > 0.5) chosen.push(s);
    nearestReflections(chosen, cam, this.capacity, chosen);
    const sail = this.sail.array as Float32Array;
    let n = 0;
    for (const s of chosen) {
      const len = sailReflectionMatrix(this.m, s, cam);
      if (len < 0.5) continue;
      this.mesh.setMatrixAt(n, this.m);
      this.mesh.setColorAt(n, this.c.setRGB(s.r, s.g, s.b));
      sail[n * 4] = s.set; sail[n * 4 + 1] = s.seed;
      sail[n * 4 + 2] = printedFraction(len, s.mast); sail[n * 4 + 3] = ovalCount(s.seed);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.sail.needsUpdate = true;
    this.material.uniforms.uNight.value = night;
    this.material.uniforms.uDuskK.value = Math.min(1, Math.max(0, dusk));
    return n;
  }

  dispose(): void {
    delete (this.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER];
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
    for (const tex of this.standIns) tex.dispose();
  }
}

/** Reads sail state off the fleet's BatchedMesh (pose matrices) and its paint/data textures (no fleet coupling). */
export interface FleetSailTextures { paint: THREE.DataTexture; data: THREE.DataTexture; paintTexels: number; dataTexels: number }

const box = new THREE.Box3(), pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3(), bow = new THREE.Vector3();

const readMatrix = new THREE.Matrix4();

/** Sail records a shorter frame let go, kept for the next longer one. */
const spareSails: SailReflectionInput[] = [];
function trimSails(out: SailReflectionInput[], n: number): SailReflectionInput[] {
  while (out.length > n) spareSails.push(out.pop()!);
  return out;
}

/** Pooled: `out` entries are reused frame to frame (no per-sail allocation once the fleet is seen). */
export function readFleetSails(mesh: THREE.BatchedMesh, tex: FleetSailTextures, out: SailReflectionInput[] = []): SailReflectionInput[] {
  let n = 0;
  const info = (mesh as unknown as { _instanceInfo?: Array<{ active: boolean; visible: boolean; geometryIndex: number }> })._instanceInfo ?? [];
  const paint = tex.paint.image.data as Float32Array, data = tex.data.image.data as Float32Array;
  const m = readMatrix;
  for (let i = 0; i < info.length; i++) {
    const inst = info[i];
    if (!inst?.active || !inst.visible) continue;
    const d0 = i * tex.dataTexels * 4, d1 = d0 + 4;
    if (d1 + 3 >= data.length) break;
    const slot = data[d1 + 3];
    if (slot < -1.5) continue;                 // hulks and wreck-kit pieces carry no live sail
    const set = 1 - Math.min(1, Math.max(0, data[d0]));
    if (set <= 0.05) continue;
    mesh.getMatrixAt(i, m);
    m.decompose(pos, quat, scl);
    mesh.getBoundingBoxAt(inst.geometryIndex, box);
    const mast = Math.max(0, box.max.y * scl.y);
    // hull kits sail bow-first along local +x: fore-and-aft extent, athwartships extent (beam or yard) and heading
    const width = Math.max(1, (box.max.x - box.min.x) * Math.abs(scl.x) * 0.9);
    const beam = Math.max(1, (box.max.z - box.min.z) * Math.abs(scl.z) * 0.9);
    bow.set(1, 0, 0).applyQuaternion(quat);
    const p = (i * tex.paintTexels + 4) * 4;
    const mode = paint[p + 3];
    const r = mode > 0.5 ? paint[p] : 0.78, g = mode > 0.5 ? paint[p + 1] : 0.72, b = mode > 0.5 ? paint[p + 2] : 0.6;
    const e = out[n] ?? (out[n] = spareSails.pop() ?? { x: 0, z: 0, mast: 0, width: 0, fx: 1, fz: 0, beam: 1, r: 0, g: 0, b: 0, set: 0, seed: 0 });
    e.x = pos.x; e.z = pos.z; e.mast = mast; e.width = width; e.fx = bow.x; e.fz = bow.z; e.beam = beam;
    e.r = r; e.g = g; e.b = b; e.set = set; e.seed = (i * 0.6180339) % 1;
    n++;
  }
  return trimSails(out, n);
}

/** The fleet's BatchedMesh name (fleet-system.ts). */
export const FLEET_MESH_NAME = "harbour-fleet";
const fleetMeshes = new WeakMap<THREE.Scene, THREE.BatchedMesh>();

/** Finds the live fleet (cached per scene, re-found when it leaves) and reads its sails; [] before the fleet lands. */
export function readSceneFleetSails(scene: THREE.Scene, out: SailReflectionInput[] = []): SailReflectionInput[] {
  let mesh = fleetMeshes.get(scene);
  if (!mesh || !mesh.parent) {
    mesh = scene.getObjectByName(FLEET_MESH_NAME) as THREE.BatchedMesh | undefined;
    if (mesh) fleetMeshes.set(scene, mesh); else fleetMeshes.delete(scene);
  }
  const uniforms = mesh?.isBatchedMesh ? fleetUniformsOf(mesh.material) : undefined;
  if (!mesh || !uniforms) return trimSails(out, 0);
  return readFleetSails(mesh, { paint: uniforms.uFleetPaint.value, data: uniforms.uFleetData.value, paintTexels: FLEET_PAINT_TEXELS, dataTexels: FLEET_DATA_TEXELS }, out);
}
