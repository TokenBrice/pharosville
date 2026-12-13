/**
 * World-azimuth woodblock sky dome (v3 archipelago; SkySystem swaps it in for the camera-attached backdrop card).
 *
 * One fullscreen triangle at the far plane (renderOrder 50, depthFunc LessEqual, no depth write): every pixel the
 * islands or the sea already covered is rejected by early-Z. Its fragment recovers the world ray through
 * inverse(projection) and the camera's world matrix, so the sky is a function of WORLD azimuth and elevation:
 * it turns truthfully under the free 360° orbit, stars never swim, and as the camera pitches toward the Atlas the
 * horizon band and the mountain washes fade out (HORIZON_FADE_DEG), so the top-down Atlas carries no horizon bar.
 *
 * Painted content: the bokashi zenith→horizon grade; three parallax mountain washes wrapping the whole horizon (full
 * height in the north behind the Passage, settling into softer, lower coastal ridges east, south and west, so a 360°
 * orbit never meets a seam or a blank sea-line); the asymmetric twin sanctuary peak in the Passage saddle (two unequal rounded summits on unequal flanks, never a cone); a rayless graded apricot
 * sun disc (#f7dcb0 → #f0b78a); the real calendar moon with its phase; a crisp world-locked starfield; and under
 * DEWS stress the aizuri-e storm sky (WB_STORM_SKY_GLSL): tiered calligraphic Prussian-indigo and slate bokashi
 * decks with luminous breaks, a soft mist horizon and delicate etched diagonal rain needles, plus lightning fissures.
 *
 * WoodblockStormVeil paints the same storm sky over the art-directed painted horizon card (the card the camera frame
 * keeps as the composition's backdrop), blended in with the storm grade, so DEWS stress prints as Law 3 aizuri-e.
 *
 * On clear dark nights a wide, soft Prussian-indigo bokashi star band (WB_STAR_BAND_GLSL, a world-locked great circle
 * rising from the east-north-east, up and east of the Waterline masthead) replaces the card's narrow diagonal river:
 * the dome prints it wherever the card is not, and WoodblockStarBand lays it over the card's band.
 */
import * as THREE from "three";
import { BACKDROP_VERT } from "./backdrop-glsl";
import { PEG_CLOTH_PALETTE, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import { linearOf, WB_INK_GLSL, WB_TONE_GLSL, WOODBLOCK_OBJECT_IDS, woodblockGlobals } from "../world/shaders/woodblock";

// ------------------------------------------------------------------------------------------------ CPU mirrors

/** World ray (unit) through an NDC point at the far plane, as the dome's fragment computes it. */
export function worldRayFromNdc(ndcX: number, ndcY: number, invProj: THREE.Matrix4, camWorld: THREE.Matrix4, out = new THREE.Vector3()): THREE.Vector3 {
  const v = new THREE.Vector4(ndcX, ndcY, 1, 1).applyMatrix4(invProj);
  out.set(v.x / v.w, v.y / v.w, v.z / v.w).transformDirection(camWorld);
  return out;
}

/** (azimuth rad: 0 = north/-z, +π/2 = east/+x; elevation rad) of a world direction. */
export function rayAzEl(d: THREE.Vector3): { az: number; el: number } {
  return { az: Math.atan2(d.x, -d.z), el: Math.asin(Math.min(1, Math.max(-1, d.y))) };
}

/**
 * The twin sanctuary peak's elevation (rad) at azimuth `a` relative to the saddle: the west summit is taller with a
 * steep inner (east) face and a long outer flank; the east summit is lower and broader; a low saddle joins them.
 */
export const TWIN_PEAK = {
  west: { at: -0.11, h: 0.062, inner: 0.05, outer: 0.1 },
  east: { at: 0.095, h: 0.046, inner: 0.06, outer: 0.135 },
  /** a concave ridge floor strung between the summits (lowest mid-way), fading just outside them */
  saddle: { h: 0.024, rise: 0.15, fall: 0.04 },
} as const;

export function twinPeakProfile(a: number): number {
  const lobe = (x: number, p: { at: number; h: number; inner: number; outer: number }, westward: boolean) => {
    const d = x - p.at, outerSide = westward ? d < 0 : d > 0;
    const w = outerSide ? p.outer : p.inner;
    return p.h * Math.exp(-((d / w) ** 2));
  };
  const west = lobe(a, TWIN_PEAK.west, true), east = lobe(a, TWIN_PEAK.east, false);
  const { h, rise, fall } = TWIN_PEAK.saddle;
  const u = Math.min(1, Math.max(0, (a - TWIN_PEAK.west.at) / (TWIN_PEAK.east.at - TWIN_PEAK.west.at)));
  const outside = Math.max(TWIN_PEAK.west.at - a, a - TWIN_PEAK.east.at, 0);
  const saddle = h * (1 - rise + rise * (2 * u - 1) ** 2) * Math.exp(-((outside / fall) ** 2));
  return Math.max(west, east, saddle);
}

/** Lit test of a point on the unit moon disc (x toward the sun side when waxing), CPU mirror of the shader. */
export function moonLit(x: number, y: number, illum: number, waxing: boolean): boolean {
  if (x * x + y * y > 1) return false;
  const t = (1 - 2 * illum) * Math.sqrt(Math.max(0, 1 - y * y));
  return (waxing ? x : -x) > t;
}

/** Mountain wash layers: distance (m, parallax), mean height (rad), ridge amplitude (rad), aerial mix toward haze. */
export const WASHES = [
  { dist: 9000, h: 0.018, amp: 0.012, air: 0.72 },
  { dist: 6000, h: 0.012, amp: 0.010, air: 0.5 },
  { dist: 3800, h: 0.007, amp: 0.008, air: 0.3 },
] as const;

const f = (v: number) => v.toFixed(4);

/**
 * The washes' azimuth envelope: full height toward the saddle (the north, behind the Passage), easing to the soft
 * coastal ridges' share opposite it. A single cosine harmonic: seamless around the whole horizon.
 */
export const COASTAL_RIDGE = 0.55;
export function ridgeEnvelope(az: number, saddleAz = 0): number {
  return COASTAL_RIDGE + (1 - COASTAL_RIDGE) * (0.5 + 0.5 * Math.cos(az - saddleAz));
}

/** The horizon band and the washes fade out as the camera pitches down toward the Atlas (degrees below level). */
export const HORIZON_FADE_DEG = [50, 62] as const;
/** CPU mirror of the dome's fade: 1 at Passage pitch, 0 by the Atlas (pitch in radians, positive looking down). */
export function horizonFade(pitchRad: number): number {
  const a = (HORIZON_FADE_DEG[0] * Math.PI) / 180, b = (HORIZON_FADE_DEG[1] * Math.PI) / 180;
  const t = Math.min(1, Math.max(0, (pitchRad - a) / (b - a)));
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Storm decks: lower-lip elevation (rad above the painted horizon) of the four tiers, bottom to top. The first deck
 * descends into the mountain-mist band, so the storm sky meets the sea without a pale stripe between them.
 */
export const STORM_TIERS = [0.016, 0.058, 0.104, 0.17] as const;
/** Heavy storm (DEWS WARNING+ deck): above this grade the mist horizon deepens toward the slate. */
export const STORM_HEAVY = 0.65;
/** How far the mist horizon deepens toward the slate under a full heavy storm. */
export const STORM_MIST_SLATE = 0.42;
/** Rain needles show above this rain share, or above this storm grade (DEWS WARNING+ squalls). */
export const RAIN_NEEDLES = { rain: 0.15, storm: 0.55 } as const;

/** CPU mirror of the storm sky's coverage: 0 in fair weather, rising with the storm grade (the veil's alpha). */
export function stormSkyCover(storm: number): number {
  const t = Math.min(1, Math.max(0, (storm - 0.08) / 0.42));
  return t * t * (3 - 2 * t);
}

/**
 * Shared GLSL (needs WB_TONE_GLSL): the aizuri-e storm sky. az = world azimuth (rad), el = elevation above the
 * horizon (rad). Returns the pigment and its coverage. No screen coordinates: decks and needles are world-locked.
 */
export const WB_STORM_SKY_GLSL = /* glsl */ `
float wbStormHash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
vec4 wbStormSky(float az, float el, float storm, float rain, float t, vec3 ink, vec3 slate, vec3 mist) {
  float s = clamp(storm, 0.0, 1.0);
  // heavy storm: the mist horizon deepens toward the slate, so no pale band parts the decks from the sea
  float heavy = smoothstep(${STORM_HEAVY.toFixed(2)}, 0.95, s);
  mist = mix(mist, slate, ${STORM_MIST_SLATE.toFixed(2)} * heavy);
  float aa = fwidth(el) * 1.2 + 1e-5;
  // Deepen horizon mist into slate-indigo under heavy storms so dark clouds meet the storm sea without a pale stripe
  vec3 hMist = mix(mist, slate * 0.84, smoothstep(0.45, 0.92, s) * 0.58);
  vec3 c = mix(hMist, mix(slate, ink, 0.48), smoothstep(-0.005, 0.18, el));
  // luminous breaks between the decks close as the storm deepens (DANGER seals them shut)
  float open = 1.0 - smoothstep(0.6, 0.97, s);
  vec3 silver = mix(mist, vec3(wbLuma(mist)) * 1.2, 0.45) * 1.12;
  float tiers[4];
  tiers[0] = ${f(STORM_TIERS[0])}; tiers[1] = ${f(STORM_TIERS[1])}; tiers[2] = ${f(STORM_TIERS[2])}; tiers[3] = ${f(STORM_TIERS[3])};
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float a = az + t * (0.0016 + 0.0007 * fi);
    // a calligraphic lower lip: swelling and thinning with azimuth (integer harmonics, seamless round the circle)
    float lip = tiers[i] + (0.008 + 0.005 * fi) * (0.55 * sin(3.0 * a + fi * 1.9) + 0.3 * sin(7.0 * a + fi * 4.1) + 0.15 * sin(17.0 * a + fi * 2.3));
    float lipBlur = i == 0 ? max(aa * 4.0, 0.011) : aa * 1.5;
    float m = smoothstep(lip - lipBlur, lip + lipBlur, el);
    // bokashi inside each deck: pale slate at the lip, deepening into Prussian ink above
    float within = clamp((el - lip) / (0.045 + 0.03 * fi), 0.0, 1.0);
    vec3 deck = mix(mix(slate * 1.18, slate, fi / 3.0), mix(slate, ink, 0.48 + 0.17 * fi), pow(within, 0.7));
    // a thin luminous break just under the lip, broken along the azimuth
    float under = lip - el;
    float gap = step(0.0, under) * (1.0 - smoothstep(aa, aa + 0.0045, under)) * step(0.38, fract(a * (1.0 + fi) * 0.4775 + fi * 0.37));
    c = mix(c, silver, gap * open * 0.55);
    c = mix(c, deck, m);
  }
  // the soft mist horizon: decks, distant peaks and sea dissolve smoothly without a pale bar
  float mistK = 1.0 - smoothstep(-0.006, 0.042, el);
  c = mix(c, mix(slate * 0.88, hMist, 0.45), mistK * 0.46);
  // delicate etched diagonal rain needles: razor lines, broken into dashes, falling
  float rainK = max(smoothstep(${RAIN_NEEDLES.rain.toFixed(2)}, 0.5, rain), smoothstep(${RAIN_NEEDLES.storm.toFixed(2)}, 0.85, s));
  if (rainK > 0.001) {
    float qd = az * 260.0 + el * 95.0 + t * 2.2;
    float w = fwidth(qd) + 1e-4;
    float needle = 1.0 - smoothstep(0.3 * w, 1.05 * w, abs(fract(qd) - 0.5));
    float cell = floor(qd);
    float dash = step(0.5, wbStormHash(cell + floor(el * 70.0 + wbStormHash(cell) * 5.0) * 0.37));
    float ground = smoothstep(0.35, 0.85, wbLuma(c) / max(wbLuma(mist), 1e-4));
    vec3 needleCol = mix(silver, mix(ink, slate, 0.3), ground);
    c = mix(c, needleCol, needle * dash * rainK * 0.42 * (1.0 - 0.6 * mistK));
  }
  float cover = smoothstep(0.08, 0.5, s);
  return vec4(c, cover);
}
`;

// ------------------------------------------------------------------------------------------------ star band

/**
 * The v3 bokashi star band: a great circle in world space crossing the horizon at `nodeAzDeg` (world azimuth, east of
 * north) and climbing westward at `inclinationDeg`; a wide soft halo (Gaussian width `haloDeg`) round a narrower core.
 * Placed up and east of the Waterline masthead: in the Waterline frame it fills the upper-right corner; in the Passage
 * it glows only at the eastern edge of the sky band.
 */
export const STAR_BAND = { nodeAzDeg: 30, inclinationDeg: 58, coreDeg: 4.5, haloDeg: 12 } as const;
/** The band's pigment (Prussian indigo, the eur peg cloth) and its gain over the night sky. */
export const STAR_BAND_INDIGO = PEG_CLOTH_PALETTE.eur;
export const STAR_BAND_GAIN = 0.62;

const D2R_SKY = Math.PI / 180;
/** Unit world direction of (azimuth rad: 0 = north/-z, +π/2 = east/+x; elevation rad). */
export function skyDir(az: number, el: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
}
/** The band's frame: horizon node, its summit direction (in plane) and the great circle's normal. */
export function starBandFrame(): { node: THREE.Vector3; up: THREE.Vector3; normal: THREE.Vector3 } {
  const a0 = STAR_BAND.nodeAzDeg * D2R_SKY, inc = STAR_BAND.inclinationDeg * D2R_SKY;
  const node = skyDir(a0, 0);
  const up = skyDir(a0 - Math.PI / 2, inc);
  const normal = new THREE.Vector3().crossVectors(node, up).normalize();
  return { node, up: new THREE.Vector3().crossVectors(normal, node).normalize(), normal };
}
/** Angular distance (deg) of a world direction from the band's axis (CPU mirror of the shader's `off`). */
export function starBandOffsetDeg(dir: THREE.Vector3): number {
  const { normal } = starBandFrame();
  return Math.asin(Math.min(1, Math.max(-1, dir.dot(normal)))) / D2R_SKY;
}
/** Elevation (deg) of the band's axis at world azimuth `azDeg` (NaN where it runs below the horizon). */
export function starBandAxisElevationDeg(azDeg: number): number {
  const d = ((STAR_BAND.nodeAzDeg - azDeg) % 360 + 360) % 360;
  const t = Math.tan(STAR_BAND.inclinationDeg * D2R_SKY) * Math.sin(d * D2R_SKY);
  return t > 0 ? Math.atan(t) / D2R_SKY : NaN;
}

const STAR_FRAME = starBandFrame();
const vec3Of = (v: THREE.Vector3 | readonly number[]) => {
  const a = v instanceof THREE.Vector3 ? [v.x, v.y, v.z] : v;
  return `vec3(${a.map((x) => x.toFixed(5)).join(", ")})`;
};

/**
 * Shared GLSL: the bokashi star band at a world direction. Returns x = the printed bokashi weight (0..1, a soft halo
 * round a narrower core, gently stepped into three planes, with a faint dust rift and clumped star clouds), y = the core
 * share (where star dust gathers). World-locked: it never swims under the yaw orbit.
 */
export const WB_STAR_BAND_GLSL = /* glsl */ `
const vec3 WB_BAND_N = ${vec3Of(STAR_FRAME.normal)};
const vec3 WB_BAND_NODE = ${vec3Of(STAR_FRAME.node)};
const vec3 WB_BAND_UP = ${vec3Of(STAR_FRAME.up)};
const vec3 WB_BAND_INDIGO = ${vec3Of(linearOf(STAR_BAND_INDIGO))};
vec2 wbStarBand(vec3 dir, float el) {
  float off = degrees(asin(clamp(dot(dir, WB_BAND_N), -1.0, 1.0)));
  float along = atan(dot(dir, WB_BAND_UP), dot(dir, WB_BAND_NODE));
  float wid = 1.0 + 0.18 * sin(along * 3.0 + 0.4) + 0.1 * sin(along * 7.0 + 2.1);
  float h = off / (${STAR_BAND.haloDeg.toFixed(1)} * wid);
  float k = (off + 0.8 * sin(along * 5.0)) / (${STAR_BAND.coreDeg.toFixed(1)} * wid);
  float core = exp(-k * k);
  float prof = 0.55 * exp(-h * h) + 0.45 * core;
  // printed bokashi: the gradation gently stepped into three planes (never an airbrushed streak)
  float q = prof * 3.0;
  prof = mix(prof, (floor(q) + smoothstep(0.3, 0.7, fract(q))) / 3.0, 0.6);
  // a faint dust rift down one flank, and star clouds clumped along the arc
  float rk = (off - ${(0.55 * STAR_BAND.coreDeg).toFixed(3)}) / ${(0.4 * STAR_BAND.coreDeg).toFixed(3)};
  prof *= (1.0 - 0.32 * exp(-rk * rk) * (0.5 + 0.5 * sin(along * 6.0 + 1.1))) * (0.85 + 0.15 * sin(along * 11.0 + 0.7));
  float horizon = smoothstep(0.0, 0.1, el);
  return vec2(prof, core) * horizon;
}
`;

// ------------------------------------------------------------------------------------------------ shader

export const WOODBLOCK_SKY_VERT = /* glsl */ `
out vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }
`;

export const WOODBLOCK_SKY_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
#ifndef HB_LITE
layout(location = 1) out vec4 gInk;
#endif
in vec2 vNdc;
uniform mat4 uInvProj, uCamWorld;
uniform vec3 uCam;
uniform vec3 uSunDir, uMoonDir;
uniform vec4 uSun;      // vis, radius rad, -, -
uniform vec4 uMoon;     // vis, radius rad, illum 0..1, waxing ±1
uniform vec4 uWeather;  // storm, rain, lightning, flash azimuth (rad)
uniform float uNight, uTime, uSaddleAz, uWbExposure, uStars, uBand;
uniform vec3 uZenith, uHorizon, uHaze, uInkShadow, uCoolShadow, uSunCore, uSunEdge, uMoonCol, uStormZen, uStormHor;
${WB_INK_GLSL}
${WB_TONE_GLSL}
${WB_STORM_SKY_GLSL}
${WB_STAR_BAND_GLSL}
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
float wrapA(float a) { return atan(sin(a), cos(a)); }
// periodic ridge noise in azimuth (integer harmonics: seamless around the full circle)
float ridge(float az, float seed) {
  return 0.5 * sin(3.0 * az + seed) + 0.27 * sin(7.0 * az + 1.7 * seed) + 0.15 * sin(13.0 * az + 2.9 * seed) + 0.08 * sin(29.0 * az + 4.1 * seed);
}
float lobe(float d, float h, float wIn, float wOut, bool westward) {
  float w = (westward ? d < 0.0 : d > 0.0) ? wOut : wIn;
  return h * exp(-(d / w) * (d / w));
}
float twinPeak(float a) {
  float west = lobe(a - (${f(TWIN_PEAK.west.at)}), ${f(TWIN_PEAK.west.h)}, ${f(TWIN_PEAK.west.inner)}, ${f(TWIN_PEAK.west.outer)}, true);
  float east = lobe(a - (${f(TWIN_PEAK.east.at)}), ${f(TWIN_PEAK.east.h)}, ${f(TWIN_PEAK.east.inner)}, ${f(TWIN_PEAK.east.outer)}, false);
  float u = clamp((a - (${f(TWIN_PEAK.west.at)})) / ${f(TWIN_PEAK.east.at - TWIN_PEAK.west.at)}, 0.0, 1.0);
  float outside = max(max((${f(TWIN_PEAK.west.at)}) - a, a - (${f(TWIN_PEAK.east.at)})), 0.0) / ${f(TWIN_PEAK.saddle.fall)};
  float saddle = ${f(TWIN_PEAK.saddle.h)} * (${f(1 - TWIN_PEAK.saddle.rise)} + ${f(TWIN_PEAK.saddle.rise)} * (2.0 * u - 1.0) * (2.0 * u - 1.0)) * exp(-outside * outside);
  return max(max(west, east), saddle) + 0.0016 * ridge(a * 9.0, 2.3);
}
// full height toward the saddle, the soft coastal ridges' share opposite it (seamless: one cosine harmonic)
float ridgeEnvelope(float az) { return ${f(COASTAL_RIDGE)} + ${f(1 - COASTAL_RIDGE)} * (0.5 + 0.5 * cos(az - uSaddleAz)); }
// a hard-edged print silhouette with a bokashi fade toward its foot
float wash(float el, float top, out float body) {
  float aa = fwidth(el) * 1.2 + 1e-5;
  float m = 1.0 - smoothstep(top - aa, top + aa, el);
  body = clamp((top - el) / max(top + 0.02, 1e-3), 0.0, 1.0);
  return m;
}
void main() {
  vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(mat3(uCamWorld) * (v.xyz / v.w));
  float az = atan(dir.x, -dir.z);
  float el = asin(clamp(dir.y, -1.0, 1.0));
  // the camera's own pitch (positive looking down): the horizon band and washes fade out toward the Atlas
  vec3 camFwd = -normalize(uCamWorld[2].xyz);
  float camPitch = asin(clamp(-camFwd.y, -1.0, 1.0));
  float horizonK = 1.0 - smoothstep(radians(${HORIZON_FADE_DEG[0].toFixed(1)}), radians(${HORIZON_FADE_DEG[1].toFixed(1)}), camPitch);
  // bokashi grade: horizon paper → zenith pigment, storm slate under DEWS stress
  float t = clamp(el / 0.65, 0.0, 1.0);
  vec3 zen = mix(uZenith, uStormZen, uWeather.x), hor = mix(uHorizon, uStormHor, uWeather.x);
  vec3 col = mix(hor, zen, pow(t, 0.62));
  col = mix(col, mix(hor, uHaze, 0.5), (1.0 - smoothstep(0.0, 0.05, el)) * 0.55 * horizonK);
  // the bokashi star band: a wide soft Prussian-indigo arch on clear dark nights (world-locked, up and east)
  vec2 band = vec2(0.0);
  if (uBand > 0.001) {
    band = wbStarBand(dir, el) * uBand * (1.0 - uWeather.x);
    col += WB_BAND_INDIGO * band.x * ${STAR_BAND_GAIN.toFixed(2)};
  }
  // stars: world-locked cells, one crisp point each, only by clear night (star dust gathers in the band's core)
  float starK = uStars * smoothstep(0.02, 0.12, el) * (1.0 - uWeather.x);
  if (starK > 0.001) {
    vec3 q = dir * 260.0, cell = floor(q);
    float h = hash13(cell);
    if (h > 0.982 - 0.02 * band.y) {
      vec3 sp = cell + 0.2 + 0.6 * hash33(cell);
      float px = length(fwidth(q)) + 1e-4;
      float s = 1.0 - smoothstep(0.55 * px, 1.35 * px, length(q - sp));
      col += vec3(0.85, 0.9, 1.0) * s * starK * (0.35 + 0.65 * fract(h * 57.3));
    }
  }
  // sun: a rayless graded apricot disc
  if (uSun.x > 0.001) {
    float d = acos(clamp(dot(dir, normalize(uSunDir)), -1.0, 1.0)), r = uSun.y;
    float aa = fwidth(d) + 1e-5;
    float disc = 1.0 - smoothstep(r - aa, r + aa, d);
    vec3 sc = mix(uSunCore, uSunEdge, smoothstep(0.0, 1.0, (d / r) * (d / r)));
    col = mix(col, sc * 1.25, disc * uSun.x);
    col += uSunEdge * 0.14 * uSun.x * exp(-max(d - r, 0.0) * 22.0) * (1.0 - uWeather.x);
  }
  // moon: the calendar's phase on a crisp disc
  if (uMoon.x > 0.001) {
    vec3 md = normalize(uMoonDir);
    vec3 right = normalize(cross(md, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(right, md);
    vec2 p = vec2(dot(dir, right), dot(dir, up)) / uMoon.y;
    float rr = length(p);
    if (dot(dir, md) > 0.0 && rr < 1.2) {
      float aa = fwidth(rr) + 1e-4;
      float disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, rr);
      float term = (1.0 - 2.0 * uMoon.z) * sqrt(max(0.0, 1.0 - p.y * p.y));
      float lit = smoothstep(term - 0.04, term + 0.04, p.x * uMoon.w);
      vec3 dark = mix(zen, uInkShadow, 0.35);
      col = mix(col, mix(dark, uMoonCol, lit), disc * uMoon.x);
    }
  }
  // DEWS aizuri-e storm sky: tiered Prussian-indigo / slate bokashi decks, mist horizon, etched rain needles
  // Painted BEFORE the distant mountain washes so silhouettes loom gently through the storm mist instead of disappearing behind a flat stripe
  if (uWeather.x > 0.001 || uWeather.y > 0.001) {
    vec3 sInk = mix(uInkShadow, uStormZen, 0.5), sSlate = mix(uCoolShadow, uStormHor, 0.45), sMist = mix(uStormHor, uHaze, 0.55);
    vec4 st = wbStormSky(az, el, uWeather.x, uWeather.y, uTime, sInk, sSlate, sMist);
    col = mix(col, st.rgb, max(st.a, smoothstep(0.15, 0.5, uWeather.y) * 0.35));
  }
  // three parallax mountain washes round the whole horizon, then the twin sanctuary peak in the Passage saddle
  vec3 ridgeCol[3];
  ridgeCol[0] = mix(uCoolShadow, hor, ${f(WASHES[0].air)});
  ridgeCol[1] = mix(uCoolShadow, hor, ${f(WASHES[1].air)});
  ridgeCol[2] = mix(mix(uCoolShadow, uInkShadow, 0.35), hor, ${f(WASHES[2].air)});
  float dists[3]; dists[0] = ${f(WASHES[0].dist)}; dists[1] = ${f(WASHES[1].dist)}; dists[2] = ${f(WASHES[2].dist)};
  float hs[3]; hs[0] = ${f(WASHES[0].h)}; hs[1] = ${f(WASHES[1].h)}; hs[2] = ${f(WASHES[2].h)};
  float amps[3]; amps[0] = ${f(WASHES[0].amp)}; amps[1] = ${f(WASHES[1].amp)}; amps[2] = ${f(WASHES[2].amp)};
  vec2 lateral = vec2(cos(az), sin(az));
  for (int i = 0; i < 3; i++) {
    float shift = dot(uCam.xz, lateral) / dists[i];
    float elI = el + uCam.y / dists[i];
    float top = (hs[i] + amps[i] * ridge(az + shift, float(i) * 2.7 + 1.0)) * ridgeEnvelope(az + shift);
    if (i == 0) top = max(top, twinPeak(wrapA(az + shift - uSaddleAz)));
    float body;
    float m = wash(elI, top, body);
    vec3 c = mix(ridgeCol[i], mix(hor, uHaze, 0.5), (1.0 - body) * 0.45);
    if (i == 0) c = mix(c, mix(uCoolShadow, uInkShadow, 0.2), 0.35 * smoothstep(0.03, 0.06, top) * body);
    // In storms the ridges recede into soft indigo mist silhouettes rather than vanishing behind a hard horizontal bar
    float ridgeAlpha = m * (1.0 - 0.52 * uWeather.x) * horizonK;
    col = mix(col, c, ridgeAlpha);
  }
  // lightning fissures from the strike's azimuth
  if (uWeather.z > 0.001) {
    float da = wrapA(az - uWeather.w);
    float jag = 0.012 * sin(el * 140.0 + 1.3) + 0.006 * sin(el * 410.0 + 0.4) + 0.003 * sin(el * 1100.0);
    float aa = fwidth(da) * 1.5 + 1e-5;
    float bolt = (1.0 - smoothstep(aa, 2.5 * aa, abs(da - jag))) * step(0.0, el) * (1.0 - smoothstep(0.1, 0.35, el));
    col += vec3(0.85, 0.9, 1.0) * (bolt * 2.0 + 0.25 * exp(-abs(da) * 6.0)) * uWeather.z;
  }
  col = wbAizuri(col, uAizuriSat);
  gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);
#ifndef HB_LITE
  gInk = wbInkTexel(vec3(0.0, 0.0, 1.0), ${WOODBLOCK_OBJECT_IDS.sky.toFixed(1)}, 0.0, 0.0, 0.0);
#endif
}
`;

export interface WoodblockSkyState {
  sunDir: THREE.Vector3;
  sunVis: number;
  moonDir: THREE.Vector3;
  moonVis: number;
  moonIllum: number;
  waxing: boolean;
  night: number;
  storm: number;
  rain: number;
  lightning: number;
  flashAz: number;
  stars: number;
  /** v3 bokashi star band strength (0..1: clear dark night, moon and season); 0 when omitted */
  band?: number | undefined;
  time: number;
  zenith: THREE.Color;
  horizon: THREE.Color;
  haze: THREE.Color;
  /** mood ink / cool shadow (linear); the frozen keyline and slate when omitted */
  ink?: THREE.Color | undefined;
  cool?: THREE.Color | undefined;
}

export class WoodblockSkyDome {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;

  constructor(saddleAzRad = 0) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.material = new THREE.ShaderMaterial({
      name: "hb_wb_sky", glslVersion: THREE.GLSL3, vertexShader: WOODBLOCK_SKY_VERT, fragmentShader: WOODBLOCK_SKY_FRAG,
      uniforms: {
        uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3(0, 0.3, -1) }, uMoonDir: { value: new THREE.Vector3(0.6, 0.4, -0.7) },
        uSun: { value: new THREE.Vector4(0, 0.028, 0, 0) }, uMoon: { value: new THREE.Vector4(0, 0.02, 1, 1) },
        uWeather: { value: new THREE.Vector4() },
        uNight: { value: 0 }, uTime: { value: 0 }, uSaddleAz: { value: saddleAzRad }, uStars: { value: 0 }, uBand: { value: 0 },
        uWbExposure: woodblockGlobals.uWbExposure, uAizuriSat: woodblockGlobals.uAizuriSat,
        uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uHaze: { value: new THREE.Color() },
        uInkShadow: { value: new THREE.Color(WOODBLOCK_TOKENS.inkKeyline) }, uCoolShadow: { value: new THREE.Color(WOODBLOCK_TOKENS.slateRoofDeep) },
        uSunCore: { value: new THREE.Color(WOODBLOCK_TOKENS.sunDiscCore) }, uSunEdge: { value: new THREE.Color(WOODBLOCK_TOKENS.sunDiscEdge) },
        uMoonCol: { value: new THREE.Color("#f3ead2") },
        uStormZen: { value: new THREE.Color("#0f1f30") }, uStormHor: { value: new THREE.Color("#475f6e") },
      },
      depthTest: true, depthWrite: false, depthFunc: THREE.LessEqualDepth, side: THREE.DoubleSide,
      fog: false, toneMapped: false,
    });
    this.material.customProgramCacheKey = () => `hb_wb_sky_${"HB_LITE" in (this.material.defines ?? {}) ? 1 : 0}`;
    this.material.userData.wbMrt = true;
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 50;   // after every opaque: early-Z rejects the covered sky
    this.mesh.name = "sky-woodblock-dome";
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    // whichever camera renders it (live rig, print, preparation) defines the rays
    this.mesh.onBeforeRender = (_r, _s, camera) => {
      const u = this.material.uniforms;
      (u.uInvProj.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
      (u.uCamWorld.value as THREE.Matrix4).copy(camera.matrixWorld);
      (u.uCam.value as THREE.Vector3).setFromMatrixPosition(camera.matrixWorld);
    };
  }

  setLite(lite: boolean): void {
    const has = "HB_LITE" in (this.material.defines ?? {});
    if (has === lite) return;
    const d = { ...this.material.defines };
    if (lite) d.HB_LITE = ""; else delete d.HB_LITE;
    this.material.defines = d;
    this.material.needsUpdate = true;
  }

  update(s: WoodblockSkyState): void {
    const u = this.material.uniforms;
    (u.uSunDir.value as THREE.Vector3).copy(s.sunDir);
    (u.uMoonDir.value as THREE.Vector3).copy(s.moonDir);
    (u.uSun.value as THREE.Vector4).x = s.sunVis;
    const moon = u.uMoon.value as THREE.Vector4;
    moon.x = s.moonVis; moon.z = s.moonIllum; moon.w = s.waxing ? 1 : -1;
    (u.uWeather.value as THREE.Vector4).set(s.storm, s.rain, s.lightning, s.flashAz);
    u.uNight.value = s.night;
    u.uStars.value = s.stars;
    u.uBand.value = s.band ?? 0;
    u.uTime.value = s.time;
    (u.uZenith.value as THREE.Color).copy(s.zenith);
    (u.uHorizon.value as THREE.Color).copy(s.horizon);
    (u.uHaze.value as THREE.Color).copy(s.haze);
    if (s.ink) (u.uInkShadow.value as THREE.Color).copy(s.ink);
    if (s.cool) (u.uCoolShadow.value as THREE.Color).copy(s.cool);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

// ------------------------------------------------------------------------------------------------ storm veil

/** The storm veil's fragment: the card's own (azimuth, elevation above the painted horizon) through the storm sky. */
export const WOODBLOCK_STORM_VEIL_FRAG = /* glsl */ `
uniform vec3 uCam, uHaze, uStormInk, uStormSlate;
uniform float uR, uFwdAzV, uTime, uWbExposure, uVeil;
uniform vec4 uWeather;  // storm, rain, lightning, flash azimuth (rad)
varying float vTh;
varying float vY;
${WB_TONE_GLSL}
${WB_STORM_SKY_GLSL}
void main() {
  float el = atan((vY - uCam.y) / uR) - atan(-uCam.y / uR);
  float az = uFwdAzV + radians(vTh);
  // the mist is the sea's own storm haze (scene-linear), lifted into pigment space with the decks
  vec3 mist = uHaze * uWbExposure;
  vec4 st = wbStormSky(az, el, uWeather.x, uWeather.y, uTime, uStormInk, uStormSlate, mist);
  vec3 c = st.rgb;
  if (uWeather.z > 0.001) {
    float da = atan(sin(az - uWeather.w), cos(az - uWeather.w));
    c += vec3(0.85, 0.9, 1.0) * 0.3 * uWeather.z * exp(-abs(da) * 5.0) * smoothstep(0.0, 0.06, el);
  }
  c = wbAizuri(c, uAizuriSat);
  // Soften the horizon skirt of the storm veil so distant painted mountains and sea haze merge smoothly; under a heavy
  // storm it holds more of the card's pale horizon under the deepened mist (no residual stripe)
  float heavy = smoothstep(${STORM_HEAVY.toFixed(2)}, 0.95, uWeather.x);
  float horizonFade = mix(mix(0.45, 0.82, heavy), 1.0, smoothstep(-0.004, 0.038, el));
  float a = st.a * uVeil * horizonFade;
  if (a < 0.003) discard;
  gl_FragColor = vec4(c / max(uWbExposure, 1e-3), a);
}`;

/** The card uniforms the veil shares (same objects, so it rides exactly on the card the camera frame placed). */
export type StormVeilCardUniforms = Record<"uCam" | "uFwdAzV" | "uR" | "uSpan" | "uYBot" | "uYTop", THREE.IUniform>;

/**
 * The aizuri-e storm sky over the painted horizon card (v3): the card's geometry and vertex placement pulled a hair
 * toward the camera, blended over the card's band with the storm grade, never over the sea or the islands in front.
 * A single-output overlay (no MRT ink), drawn after the card.
 */
export class WoodblockStormVeil {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;

  constructor(geometry: THREE.BufferGeometry, card: StormVeilCardUniforms, haze: THREE.IUniform<THREE.Color>, maxAlpha = 0.96) {
    this.material = new THREE.ShaderMaterial({
      name: "hb_wb_storm_veil", vertexShader: BACKDROP_VERT, fragmentShader: WOODBLOCK_STORM_VEIL_FRAG,
      uniforms: {
        uCam: card.uCam, uFwdAzV: card.uFwdAzV, uR: card.uR, uSpan: card.uSpan, uYBot: card.uYBot, uYTop: card.uYTop,
        uHaze: haze,
        uWeather: { value: new THREE.Vector4() }, uTime: { value: 0 }, uVeil: { value: maxAlpha },
        uStormInk: { value: new THREE.Color(WOODBLOCK_MOODS.storm.skyZenith).lerp(new THREE.Color("#264863"), 0.35) },
        uStormSlate: { value: new THREE.Color(WOODBLOCK_MOODS.storm.skyHorizon).lerp(new THREE.Color(WOODBLOCK_MOODS.storm.coolShadow), 0.3) },
        uWbExposure: woodblockGlobals.uWbExposure, uAizuriSat: woodblockGlobals.uAizuriSat,
      },
      transparent: true, depthTest: true, depthWrite: false, depthFunc: THREE.LessEqualDepth,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
      side: THREE.DoubleSide, fog: false, toneMapped: false,
    });
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 51;   // right after the card (renderOrder 50)
    this.mesh.name = "sky-storm-veil";
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    this.mesh.visible = false;
  }

  /** Storm grade, rain share, lightning flash and its azimuth; shown only over a visible card and under a storm. */
  update(s: { storm: number; rain: number; lightning: number; flashAz: number; time: number }, cardVisible: boolean): void {
    const u = this.material.uniforms;
    (u.uWeather.value as THREE.Vector4).set(s.storm, s.rain, s.lightning, s.flashAz);
    u.uTime.value = s.time;
    this.mesh.visible = cardVisible && stormSkyCover(s.storm) * (u.uVeil.value as number) > 0.003;
  }

  dispose(): void { this.material.dispose(); }
}

// ------------------------------------------------------------------------------------------------ star band overlay

/** The star band over the painted card: the card's own (azimuth, elevation above the painted horizon), additive. */
export const WOODBLOCK_STAR_BAND_FRAG = /* glsl */ `
uniform vec3 uCam;
uniform float uR, uFwdAzV, uBand, uWbExposure;
varying float vTh;
varying float vY;
${WB_STAR_BAND_GLSL}
float wbBandHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
void main() {
  float el = atan((vY - uCam.y) / uR) - atan(-uCam.y / uR);
  float az = uFwdAzV + radians(vTh);
  vec3 dir = vec3(sin(az) * cos(el), sin(el), -cos(az) * cos(el));
  vec2 b = wbStarBand(dir, el) * uBand;
  vec3 c = WB_BAND_INDIGO * b.x * ${STAR_BAND_GAIN.toFixed(2)};
  // fine star dust thickening in the band's core (world-locked cells, one crisp point each)
  vec3 q = dir * 300.0, cell = floor(q);
  float h = wbBandHash(cell);
  if (b.y > 0.02 && h > 0.988 - 0.05 * b.y) {
    vec3 sp = cell + 0.2 + 0.6 * vec3(wbBandHash(cell + 3.1), wbBandHash(cell + 8.4), wbBandHash(cell + 5.5));
    float px = length(fwidth(q)) + 1e-4;
    float s = 1.0 - smoothstep(0.5 * px, 1.3 * px, length(q - sp));
    c += vec3(0.85, 0.9, 1.0) * s * b.y * 0.5;
  }
  if (c.r + c.g + c.b < 1e-4) discard;
  gl_FragColor = vec4(c / max(uWbExposure, 1e-3), 1.0);
}`;

/**
 * The bokashi star band laid over the painted horizon card (v3): the card's geometry and vertex placement, additive
 * (it only ever adds indigo light: never veils the moon or the clouds), drawn right after the card. A single-output
 * overlay (no MRT ink). The card's own narrow E23 river is switched off on the woodblock press (SkySystem).
 */
export class WoodblockStarBand {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;

  constructor(geometry: THREE.BufferGeometry, card: StormVeilCardUniforms) {
    this.material = new THREE.ShaderMaterial({
      name: "hb_wb_star_band", vertexShader: BACKDROP_VERT, fragmentShader: WOODBLOCK_STAR_BAND_FRAG,
      uniforms: {
        uCam: card.uCam, uFwdAzV: card.uFwdAzV, uR: card.uR, uSpan: card.uSpan, uYBot: card.uYBot, uYTop: card.uYTop,
        uBand: { value: 0 }, uWbExposure: woodblockGlobals.uWbExposure,
      },
      transparent: true, depthTest: true, depthWrite: false, depthFunc: THREE.LessEqualDepth,
      blending: THREE.AdditiveBlending,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
      side: THREE.DoubleSide, fog: false, toneMapped: false,
    });
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 51;   // right after the card (renderOrder 50)
    this.mesh.name = "sky-star-band";
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    this.mesh.visible = false;
  }

  /** Band strength (0..1); shown only over a visible card on a night that has one. */
  update(band: number, cardVisible: boolean): void {
    this.material.uniforms.uBand.value = band;
    this.mesh.visible = cardVisible && band > 0.003;
  }

  dispose(): void { this.material.dispose(); }
}
