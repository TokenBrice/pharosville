import * as THREE from "three";
import { WB_FINISHED_BEACON } from "../../world/woodblock-palette";
import { woodblockGlobals } from "../../world/shaders/woodblock";

/**
 * P2-09 THE INK RIBBON (v3 woodblock press): one calligraphic smoke stroke, one WebGLProgram, shared by the Pharos plume
 * and the Burn / Mint smoke (it retires the separate v3 plume program and the civic puff program on the press: −1 program).
 * The v2 cotton-ball plume and the v2 civic puffs are untouched.
 *
 * Geometry: a camera-facing strip (x across −1..1, y along the spine 0..1), one instance per stroke (`aOrigin` the flue,
 * `aSeed.x` 0 on the leading stroke, > 0 on a thinner companion). The spine is evaluated in the vertex stage from the
 * uniforms: a rise that the crosswind lays over into a long arc, and one Hiroshige S rolling up the stroke.
 *
 * Fragment: a carved silhouette (scalloped cloud lobes riding the flow, fwidth-antialiased, never a gaussian) printed in
 * three flat tones on a wavy terminator (sunlit crest, belly, a narrow shadow core), dry-brush edge darkening capped at
 * INK_RIBBON_EDGE_INK_MAX (0.35, never an anime outline), the tail tearing into lengthwise dry-brush hairs, and on the
 * Pharos only (uKarakusa > 0; 0 on the Burn and the Mint, a uniform, never a #define) a carved karakusa spiral scroll.
 * By day warm ivory over pale sumi, at dusk a warm soot-amber, by night a deep quiet cool sumi held on 0.16 × uWbLadderRef.
 * Every derivative is taken before the one discard, in uniform control flow. The flow clock is integrated on the CPU
 * (InkRibbonClock) and eases to a halt under reduced motion: the sculpted pose holds.
 */
export const INK_RIBBON_VERT = /* glsl */ `
attribute vec3 aOrigin;      // the flue / vent (world)
attribute vec4 aSeed;        // x stroke (0 the lead, > 0 a companion), y, z, w rand
uniform vec2 uRibbonFlow;    // x ribbon lengths travelled (the S rolls at half of it), y metres travelled (the grain's scroll)
uniform vec4 uWind;          // xy downwind (x, z), z strength 0..1
uniform vec4 uRibbonShape;   // x rise (m), y downwind drift (m), z early lean, w S-sway (m)
uniform vec4 uRibbonWidth;   // x root half-width (m), y crown half-width (m), z companion spread (m), w eastward crosswind bias
uniform float uRibbonGrain;  // metres per carved lobe (a per-site constant)
uniform float uKarakusa;     // > 0.5 the Pharos; below it the civic smoke (its own steadier stroke, same program)
varying vec2 vUv;            // x across (-1..1), y along the strip (0 the flue .. 1 its own tail, the companion's too)
varying float vLit;          // across, signed toward the lit (screen-up) edge
varying float vFlow;         // along the stroke (m), scrolling up with the flow
varying float vHalfW;        // the stroke's half-width here (m)
varying vec4 vSeed;
varying vec3 vWp;
// the unswayed arc: a rise the crosswind lays over into a long arc. The civic smoke (civ 1) keeps climbing late (its rise
// half linear) and each flue rises and drifts a little its own way (by seed), so neighbouring flues never run as rulers.
vec3 inkRibbonArc(float s, vec2 dir, float civ) {
  float w = uWind.z;
  float ease = (1.0 - exp(-2.3 * s)) / (1.0 - exp(-2.3));
  float riseK = 1.0 + civ * 0.16 * (aSeed.y - 0.5);
  float driftK = 1.0 + civ * 0.3 * (aSeed.w - 0.5);
  float rise = uRibbonShape.x * riseK * (1.0 - 0.35 * w) * mix(ease, s, 0.45 * civ);
  float drift = uRibbonShape.y * driftK * ((0.25 + w) * s * s + (0.08 + uRibbonShape.z) * s);
  return aOrigin + vec3(dir.x * drift, rise, dir.y * drift);
}
vec3 inkRibbonSpine(float s, vec2 dir, vec2 side, float lead, float civ) {
  // the Hiroshige S: opposed lobes rolling up the stroke (at half the flow), swelling with height
  float ph = 6.2831 * (1.1 * s - 0.5 * uRibbonFlow.x + aSeed.y);
  float sway = uRibbonShape.w * (0.15 + s) * (sin(ph) + 0.3 * sin(0.47 * ph + 6.2831 * aSeed.w)) * (aSeed.w < 0.5 ? -1.0 : 1.0);
  // a companion leans off the lead as it climbs
  sway += (1.0 - lead) * (aSeed.z - 0.5) * 2.0 * uRibbonWidth.z * s;
  return inkRibbonArc(s, dir, civ) + vec3(side.x, 0.0, side.y) * sway;
}
void main() {
  float lead = step(aSeed.x, 0.001);
  float civ = 1.0 - step(0.5, uKarakusa);
  // a companion is thinner and ends lower than the lead (s places it; position.y still runs 0..1 along its own strip)
  float s = position.y * mix(0.66 + 0.22 * aSeed.z, 1.0, lead);
  vec2 dir = normalize(uWind.xy + vec2(uRibbonWidth.w, 0.0) + vec2(1e-4, 0.0));
  // each civic flue's drift heading turns a few degrees its own way
  float yaw = civ * 0.24 * (aSeed.y - 0.5);
  dir = vec2(dir.x * cos(yaw) - dir.y * sin(yaw), dir.x * sin(yaw) + dir.y * cos(yaw));
  vec2 side = vec2(-dir.y, dir.x);
  vec3 p = inkRibbonSpine(s, dir, side, lead, civ);
  vec3 tng = inkRibbonSpine(s + 0.02, dir, side, lead, civ) - p;
  vec3 toCam = cameraPosition - p;
  vec3 acr = cross(tng, toCam);
  acr /= max(length(acr), 1e-4);
  float len = uRibbonShape.x + 0.5 * uRibbonShape.y;
  vFlow = s * len - uRibbonFlow.y;
  float hw = mix(uRibbonWidth.x, uRibbonWidth.y, pow(s, 0.85)) * mix(0.52 + 0.14 * aSeed.z, 1.0, lead);
  // soft billows riding the flow (the carved lobes sit on them); the root pinches into the flue
  hw *= (1.0 + 0.16 * sin(6.2831 * vFlow / (2.4 * uRibbonGrain) + 6.2831 * aSeed.z)) * (0.3 + 0.7 * smoothstep(0.0, 0.14, s));
  // where the stroke turns end-on to the eye the across vector spins: taper the strip there so it never fans or folds
  float endOn = abs(dot(tng / max(length(tng), 1e-5), toCam / max(length(toCam), 1e-3)));
  hw *= 1.0 - 0.85 * smoothstep(0.72, 0.96, endOn);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  float lit = clamp((dot(acr, camUp) + 0.3 * dot(acr, camRight)) * 3.0, -1.0, 1.0);
  // the civic smoke's light is a stable signed gradient across the stroke: one lit edge for the whole strip (the edge
  // on the outside of its upper arc, screen-up), never a sign that flips with the local slope (no ladder of tones)
  vec3 a0 = inkRibbonArc(0.5, dir, civ), a1 = inkRibbonArc(1.0, dir, civ);
  vec3 acrU = cross(a1 - a0, cameraPosition - 0.5 * (a0 + a1));
  float edge = dot(acrU, camUp) + 0.3 * dot(acrU, camRight) >= 0.0 ? 1.0 : -1.0;
  vLit = position.x * mix(lit, edge * (0.6 + 0.3 * abs(lit)), civ);
  vec3 wp = p + acr * position.x * hw;
  vUv = vec2(position.x, position.y);
  vHalfW = hw;
  vSeed = aSeed;
  vWp = wp;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

export const INK_RIBBON_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform vec3 uRibbonLit;     // the sunlit crest (finished pigment)
uniform vec3 uRibbonShade;   // the belly
uniform vec3 uRibbonInk;     // dry-brush edge and karakusa ink
uniform vec3 uRibbonUnder;   // firelight in the young belly (× exposure = finished)
uniform float uOpacity;
uniform float uKarakusa;     // the karakusa scroll: > 0 on the Pharos only
uniform float uEdgeInk;      // dry-brush edge darkening, held under 0.35 here
uniform float uRibbonGrain;
uniform vec2 uRibbonCap;     // x the day ceiling (finished Y), y the night share 0..1
uniform float uWbExposure;
uniform float uWbLadderRef;
uniform vec3 uBeamPos;
uniform float uBeamAngle;
uniform vec3 uBeamLight;
varying vec2 vUv;
varying float vLit;
varying float vFlow;
varying float vHalfW;
varying vec4 vSeed;
varying vec3 vWp;
// the beam lights the stroke as it swings under it (night only: uBeamLight is 0 by day and off the Pharos)
float inkRibbonBeam(vec3 p) {
  vec2 rel = p.xz - uBeamPos.xz;
  vec2 bd = vec2(cos(uBeamAngle), sin(uBeamAngle));
  float along = dot(rel, bd);
  float lat = abs(rel.x * bd.y - rel.y * bd.x);
  float w = 5.2 + max(along, 0.0) * 0.12;
  return exp(-lat * lat / (w * w)) * smoothstep(-2.0, 10.0, along) * exp(-max(p.y - uBeamPos.y, 0.0) / 48.0);
}
void main() {
  float x = vUv.x, s = vUv.y;
  float tail = smoothstep(0.55, 1.0, s);
  // ---- the carved silhouette: a chain of round cloud lobes along each edge riding the flow, slow grain on top,
  // the tail narrowing as the smoke thins
  float sc = vFlow / uRibbonGrain;
  float up = smoothstep(-0.35, 0.35, x);
  float qU = 2.0 * fract(sc + vSeed.y) - 1.0, qL = 2.0 * fract(sc * 0.83 + vSeed.z) - 1.0;
  float lobe = sqrt(max(mix(1.0 - qL * qL, 1.0 - qU * qU, up), 0.0));
  float nU = texture2D(uNoise, vec2(vFlow * 0.031 + vSeed.y, vSeed.w)).r;
  float nL = texture2D(uNoise, vec2(vFlow * 0.027 + vSeed.z, vSeed.w + 0.5)).r;
  float n = mix(nL, nU, up);
  float d = 0.74 + 0.2 * lobe + (n - 0.5) * 0.2 - tail * (0.3 + 0.35 * n) - abs(x);
  float aaD = fwidth(d) + 1e-3;
  // dry-brush hairs: the tail tears into lengthwise strands
  float dry = texture2D(uNoise, vec2(x * 0.6 + vSeed.x * 3.7 + vSeed.y, vFlow * 0.011)).g + 0.12 - 0.7 * tail;
  float aaH = fwidth(dry) + 1e-3;
  // ---- three flat tones on a wavy terminator: the sunlit crest, the belly, a narrow shadow core along the lower edge
  // (the civic smoke, uKarakusa < 0.5: a gentler periodic swing, so the terminator wavers instead of switching whole lobes)
  float term = vLit + 0.12 + mix(0.07, 0.2, step(0.5, uKarakusa)) * sin(6.2831 * (sc * 0.37 + vSeed.w)) + (n - 0.5) * mix(0.2, 0.3, step(0.5, uKarakusa));
  float aaT = fwidth(term) + 1e-3;
  float crest = smoothstep(-aaT, aaT, term);
  float core = 1.0 - smoothstep(-0.58 - aaT, -0.58 + aaT, term);
  // ---- dry-brush edge darkening: a broken ink line just inside the silhouette
  float bw = max(0.14, 1.5 * aaD);
  float rim = 1.0 - smoothstep(bw - aaD, bw + aaD, d);
  float brush = texture2D(uNoise, vec2(vFlow * 0.09 + vSeed.z, x * 0.2 + vSeed.y)).b;
  float aaB = fwidth(brush) + 1e-3;
  float hairs = smoothstep(0.4 - aaB, 0.4 + aaB, brush);
  // ---- the karakusa scroll (uKarakusa: the Pharos only): a carved spiral curling on the crest every few lobes
  float per = 2.6 * uRibbonGrain;
  float cell = floor(vFlow / per);
  float hk = fract(sin(cell * 127.1 + vSeed.x * 311.7 + vSeed.y * 74.7) * 43758.5453);
  float rad = clamp(0.5 * vHalfW, 0.3, 0.4 * per);
  vec2 cq = vec2((vLit - 0.42) * vHalfW, (fract(vFlow / per) - 0.5) * per) / rad + vec2(1e-4);
  float cr = length(cq);
  float aaK = fwidth(cr * 1.7) + 1e-3;
  float arm = fract(cr * 1.7 - atan(cq.y, cq.x) * 0.15915);
  float curl = (1.0 - smoothstep(0.1 - aaK, 0.1 + aaK, abs(arm - 0.5))) * smoothstep(0.08, 0.22, cr) * (1.0 - smoothstep(0.7, 1.0, cr))
    * step(0.38, hk) * smoothstep(0.1, 0.22, s) * (1.0 - smoothstep(0.62, 0.84, s));
  // (every derivative above, in uniform control flow)
  vec3 col = mix(uRibbonShade, uRibbonLit, crest);
  col = mix(col, mix(uRibbonShade, uRibbonInk, 0.4), core * (1.0 - tail));
  // the ink lifts as the smoke rises and thins
  float inkK = 1.0 - smoothstep(0.3, 0.92, s);
  col = mix(col, uRibbonInk, curl * crest * clamp(uKarakusa, 0.0, 1.0) * 0.3 * inkK);
  col = mix(col, uRibbonInk, rim * hairs * inkK * clamp(uEdgeInk, 0.0, 0.35));
  // the fire breathes into the young belly; the beam swings under the column
  vec3 light = uRibbonUnder * (1.0 - smoothstep(0.0, 0.3, s)) * (1.0 - 0.7 * crest);
  if (dot(uBeamLight, vec3(1.0)) > 1e-4) light += uBeamLight * inkRibbonBeam(vWp) * 0.35;
  col += light * uWbExposure;
  // Law 4: under its ceiling by day; by night a deep quiet sumi on 0.16 B (never a glowing grey puff)
  float cap = mix(uRibbonCap.x, 0.16 * uWbLadderRef, uRibbonCap.y);
  col *= min(1.0, cap / max(dot(col, vec3(0.2126, 0.7152, 0.0722)), 1e-4));
  float a = smoothstep(-aaD, aaD, d) * smoothstep(-aaH, aaH, dry) * smoothstep(0.0, 0.06, s) * (1.0 - smoothstep(0.78, 1.0, s));
  a *= uOpacity * (vSeed.x < 0.001 ? 1.0 : 0.72);
  if (a < 0.004) discard;
  gl_FragColor = vec4(col / max(uWbExposure, 1e-3), a);
}`;

/** One program for every ink-ribbon material (the Pharos plume and the civic smoke compile once). */
export const INK_RIBBON_CACHE_KEY = "hb_wb_ink_ribbon";
/** Dry-brush edge darkening ceiling (Anti-Cliché ban 4: never the 0.70 anime smoke outline). */
export const INK_RIBBON_EDGE_INK_MAX = 0.35;
/** Law 4: the stroke's night ceiling as a ratio of the finished beacon (the shader multiplies it by uWbLadderRef). */
export const INK_RIBBON_NIGHT_RUNG = 0.16;
/** The day ceiling (finished linear Y): pale paper smoke, never near the beam. */
export const INK_RIBBON_DAY_CAP = 0.85;
export const INK_RIBBON_SEGMENTS = 28;

/**
 * The three tones by mood (each: lit crest, belly, ink). Day warm ivory over a pale sumi-celadon belly, dusk a warm
 * soot-amber over slate, night a deep quiet cool sumi. Every warm pigment holds the One Warm-Hue rule (H >= 36° or S <= 0.44).
 */
export const INK_RIBBON_TONES = {
  day: { lit: "#f2ead6", shade: "#aebcc4", ink: "#6c7e8c" },
  dusk: { lit: "#e9d6b4", shade: "#5e5a6a", ink: "#2c2a3a" },
  night: { lit: "#2f3a52", shade: "#1d2436", ink: "#0e1322" },
} as const;
/** The firelight pigment in the young belly: the coal amber (#f0b860, H 36.7°), never the One Scarlet. */
export const INK_RIBBON_UNDER = "#f0b860";

const smoothK = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);
/** Day / dusk / night weights (sum 1) the tones blend by. */
export function ribbonMoodWeights(night: number): { day: number; dusk: number; night: number } {
  const n = smoothK(0.5, 0.9, night), dusk = smoothK(0.05, 0.4, night) * (1 - n);
  return { day: Math.max(0, 1 - dusk - n), dusk, night: n };
}
/** The night share of the ceiling (uRibbonCap.y). */
export function ribbonNightK(night: number): number { return smoothK(0.2, 0.85, night); }
/** CPU twin of the shader's ceiling (finished linear Y) at a night share, on ladder reference `ref` (= uWbLadderRef). */
export function ribbonCap(night: number, ref = WB_FINISHED_BEACON): number {
  return THREE.MathUtils.lerp(INK_RIBBON_DAY_CAP, INK_RIBBON_NIGHT_RUNG * ref, ribbonNightK(night));
}

export interface RibbonTone { lit: THREE.Color; shade: THREE.Color; ink: THREE.Color }
const tc = new THREE.Color();
/** The tones at a night share, darkened toward coal soot by `soot` 0..1 (the Burn's dark smoke, the Mint's kilns). */
export function inkRibbonTones(out: RibbonTone, night: number, soot = 0): RibbonTone {
  const w = ribbonMoodWeights(night), T = INK_RIBBON_TONES;
  for (const key of ["lit", "shade", "ink"] as const) {
    out[key].set(T.day[key]).multiplyScalar(w.day).add(tc.set(T.dusk[key]).multiplyScalar(w.dusk)).add(tc.set(T.night[key]).multiplyScalar(w.night));
  }
  const d = THREE.MathUtils.clamp(soot, 0, 1);
  out.lit.multiplyScalar(1 - 0.45 * d);
  out.shade.multiplyScalar(1 - 0.5 * d);
  return out;
}

export interface InkRibbonUniforms {
  [key: string]: THREE.IUniform;
  uRibbonFlow: THREE.IUniform<THREE.Vector2>;
  uWind: THREE.IUniform<THREE.Vector4>;
  uRibbonShape: THREE.IUniform<THREE.Vector4>;
  uRibbonWidth: THREE.IUniform<THREE.Vector4>;
  uRibbonGrain: THREE.IUniform<number>;
  uNoise: THREE.IUniform<THREE.Texture | null>;
  uRibbonLit: THREE.IUniform<THREE.Color>;
  uRibbonShade: THREE.IUniform<THREE.Color>;
  uRibbonInk: THREE.IUniform<THREE.Color>;
  uRibbonUnder: THREE.IUniform<THREE.Color>;
  uOpacity: THREE.IUniform<number>;
  uKarakusa: THREE.IUniform<number>;
  uEdgeInk: THREE.IUniform<number>;
  uRibbonCap: THREE.IUniform<THREE.Vector2>;
  uWbExposure: THREE.IUniform<number>;
  uWbLadderRef: THREE.IUniform<number>;
  uBeamPos: THREE.IUniform<THREE.Vector3>;
  uBeamAngle: THREE.IUniform<number>;
  uBeamLight: THREE.IUniform<THREE.Color>;
}

/**
 * A fresh uniform map for one ink-ribbon material; `share` hands in uniforms the caller already owns (its wind, noise,
 * opacity or under-light), so both maps drive the same objects. Beam placeholders keep the stroke unlit by the beam
 * until a caller binds the live beam (the Pharos does; the civic smoke never does).
 */
export function createInkRibbonUniforms(noise: THREE.Texture | null, share: Partial<InkRibbonUniforms> = {}): InkRibbonUniforms {
  const tone = INK_RIBBON_TONES.day;
  return {
    uRibbonFlow: { value: new THREE.Vector2() },
    uWind: { value: new THREE.Vector4(0.8, -0.5, 0.3, 0) },
    uRibbonShape: { value: new THREE.Vector4(24, 30, 0, 2) },
    uRibbonWidth: { value: new THREE.Vector4(1, 5, 2, 0) },
    uRibbonGrain: { value: 2 },
    uNoise: { value: noise },
    uRibbonLit: { value: new THREE.Color(tone.lit) },
    uRibbonShade: { value: new THREE.Color(tone.shade) },
    uRibbonInk: { value: new THREE.Color(tone.ink) },
    uRibbonUnder: { value: new THREE.Color(0, 0, 0) },
    uOpacity: { value: 0 },
    uKarakusa: { value: 0 },
    uEdgeInk: { value: 0.28 },
    uRibbonCap: { value: new THREE.Vector2(INK_RIBBON_DAY_CAP, 0) },
    uWbExposure: woodblockGlobals.uWbExposure,
    uWbLadderRef: woodblockGlobals.uWbLadderRef,
    uBeamPos: { value: new THREE.Vector3(0, -1000, 0) },
    uBeamAngle: { value: 0 },
    uBeamLight: { value: new THREE.Color(0, 0, 0) },
    ...share,
  } as InkRibbonUniforms;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
}

/**
 * The strip (segments × 2 triangles) instanced once per stroke: `strands` strokes per origin, the lead first (instance
 * e × strands), so `instanceCount = 1` keeps only the first origin's lead.
 */
export function createInkRibbonGeometry(origins: readonly THREE.Vector3[], strands: number, seed: number, segments = INK_RIBBON_SEGMENTS): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= segments; i++) pos.push(-1, i / segments, 0, 1, i / segments, 0);
  for (let i = 0; i < segments; i++) { const a = i * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const k = Math.max(1, Math.floor(strands)), n = origins.length * k;
  const o = new Float32Array(n * 3), sd = new Float32Array(n * 4);
  const r = rng(seed);
  origins.forEach((p, e) => {
    for (let j = 0; j < k; j++) {
      const i = e * k + j;
      o.set([p.x, p.y, p.z], i * 3);
      sd.set([j / k, r(), r(), r()], i * 4);
    }
  });
  g.setAttribute("aOrigin", new THREE.InstancedBufferAttribute(o, 3));
  g.setAttribute("aSeed", new THREE.InstancedBufferAttribute(sd, 4));
  g.instanceCount = n;
  return g;
}

/** An ink-ribbon material: the one shared program (cache key INK_RIBBON_CACHE_KEY), alpha-blended, never writing depth. */
export function createInkRibbonMaterial(uniforms: InkRibbonUniforms, name: string): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    vertexShader: INK_RIBBON_VERT, fragmentShader: INK_RIBBON_FRAG, uniforms,
    transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  m.name = name;
  m.customProgramCacheKey = () => INK_RIBBON_CACHE_KEY;
  return m;
}

/** Seconds the flow takes to ease to a halt (or back) when reduced motion toggles. */
export const INK_RIBBON_EASE_S = 0.45;
const FLOW_WRAP = 1024, METRE_WRAP = 65536;

/**
 * The ribbon's flow clock, integrated here so a rate or a length that changes with the live level never jumps the
 * stroke: x ribbon lengths travelled, y metres. Under reduced motion it eases to a halt (from the first frame: still).
 */
export class InkRibbonClock {
  readonly flow = new THREE.Vector2();
  private speed = -1;

  advance(dt: number, moving: boolean, rate: number, lengthM: number): THREE.Vector2 {
    const target = moving ? 1 : 0, step = Math.max(0, Number.isFinite(dt) ? dt : 0);
    this.speed = this.speed < 0 ? target : this.speed + (target - this.speed) * (1 - Math.exp(-step / INK_RIBBON_EASE_S));
    if (this.speed < 1e-3 && !moving) this.speed = 0;
    const d = step * this.speed * Math.max(0, rate);
    this.flow.x = (this.flow.x + d) % FLOW_WRAP;
    this.flow.y = (this.flow.y + d * Math.max(0, lengthM)) % METRE_WRAP;
    return this.flow;
  }

  /** 0 frozen … 1 flowing (eased). */
  get motion(): number { return Math.max(0, this.speed); }
}
