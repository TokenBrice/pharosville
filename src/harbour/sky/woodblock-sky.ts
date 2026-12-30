/**
 * World-azimuth woodblock sky dome: the v3 archipelago's ONE sky (SkySystem never attaches the legacy camera card on v3).
 *
 * One fullscreen triangle at the far plane (renderOrder 50, depthFunc LessEqual, no depth write): every pixel the
 * islands or the sea already covered is rejected by early-Z. Its fragment recovers the world ray through
 * inverse(projection) and the camera's world matrix, so the sky is a function of WORLD azimuth and elevation:
 * it turns truthfully under the free 360° orbit, stars never swim, and as the camera pitches toward the Atlas the
 * horizon band, washes and clouds dissolve into the deep Atlas sea tone (HORIZON_FADE_DEG), so the top-down Atlas
 * carries no horizon bar.
 *
 * Painted content, back to front:
 *  - a hand-wiped bokashi grade (mixed in a perceptual square-root space, so cerulean never greys into the parchment
 *    horizon), a paper-highlight wipe at the horizon, apricot sun-side warmth at dawn / dusk and, by night, a velvet
 *    Prussian-indigo zenith over a soft celadon-indigo horizon mist (never a black void, never a seam);
 *  - the bokashi star band (*Ama-no-Gawa*) and a three-magnitude organic starfield (domain-warped, jittered world cells
 *    whose star points sit on the sky shell, never clipped by a cell wall: sparse cream-gold first magnitudes, crisp
 *    silver seconds, fine blue-silver dust on High), with Subaru and Canopus on High; every star held on the star rung
 *    (≤ STAR_RUNG × the finished beacon), hushed round the moon;
 *  - a rayless graded apricot-gold sun disc (#fce2b8 → #f7dcb0 → #e1bd86 → #dbba84: every stop outside One Scarlet and
 *    inside the One Warm-Hue rule, H >= 36°),
 *    veiled under cover and storm; the real calendar moon, 2.2× hero scale, its lit face held on the moon rung
 *    (≤ MOON_LIT_RUNG × the finished beacon) and its dark limb a faint indigo earthshine, in a shin-hanga celadon-ivory
 *    aureole;
 *  - sculpted *kumogata* cloud banks drifting in world azimuth (P1-08: flat-shelved Edo cloud scrolls of round crown
 *    lobes, warm lit crowns and cool shaded bellies, a sumi hairline under the shelf; indigo-silver veils by night),
 *    thickening with cover; the high scrolls print on High only, the season (uSeasonSky) only reshapes them;
 *  - under DEWS stress the aizuri-e storm sky (WB_STORM_SKY_GLSL: decks, mist horizon and soft rain curtains, never
 *    comb-teeth needles; snow never draws rain) with the strike's flash back-lighting the deck along its azimuth
 *    (Decision #8: the dome paints NO bolt of its own; the one bolt is the weather's branching mesh,
 *    weather/lightning.ts, and both read the same flash envelope, uLightning); falling snow greys it into a quiet
 *    pearl *yukizora*;
 *  - four receding craggy *shakkei* ranges round the whole horizon (sunlit parchment far range carrying the asymmetric
 *    twin sanctuary peak — never a cone — then pale celadon, misty violet-slate and deep Prussian-indigo coastal
 *    ridges), each with a sunlit ridgeline at low sun and a valley-mist bokashi that dissolves its foot into the ONE
 *    horizon haze (woodblockGlobals.uWbHorizonHaze: the sea's far fade and the fog read the same pigment).
 * It paints NO seabirds: every bird in the sky is the life layer's one gull draw (<= 6 at once, W3-01 M10).
 */
import * as THREE from "three";
import { HORIZON_PAPER, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import { linearOf, WB_INK_GLSL, WB_TONE_GLSL, WOODBLOCK_OBJECT_IDS, woodblockGlobals } from "../world/shaders/woodblock";
import { PREPARATION_DEFINES, TIER_PREPARATION_OWNER, type TierPreparationScope } from "../engine/types";
import {
  BEAM_DECK, CANOPUS, canopusDir, CLOUD_EASE, CLOUD_HIGH_DETAIL, CLOUD_LAYERS, CLOUD_LOBES, CLOUD_NIGHT_ALPHA,
  CLOUD_TONES, cloudPresence, COASTAL_RIDGE, CRAG_MEAN, EARTHSHINE, glslSmooth, HORIZON_FADE_DEG, horizonFade, KUMOGATA,
  LOW_RANGES_DETAIL, LUMA_REC709, MACKEREL, MILKY_SILVER, MOON_AUREOLE, MOON_RADIUS, MOON_SHADER_CAP, MOON_TINT,
  NIGHT_SKY, RAIN_CURTAINS, RAIN_NEEDLES, RANGE_HORIZON_ANCHOR, SHAKKEI_SEA_EDGE_M, SKY_FRONT, SKY_GRADE,
  skyFrontLine, snowSkyK, STAR_BAND, STAR_BAND_GAIN, STAR_BAND_INDIGO, STAR_LAYERS, STAR_PEAK, STAR_RUNG, starBandFrame,
  STORM_BREAK, STORM_HEAVY, STORM_MIST_SLATE, STORM_TIERS, SUBARU, subaruDirs, SUN_DISC_RAMP, SUN_RADIUS, TWILIGHT_ARCH,
  TWIN_PEAK, WASHES, YUKIZORA,
} from "./woodblock-sky-math";

// The public palettes and CPU mirrors keep their home here: importers read them through this module.
export * from "./woodblock-sky-math";

const f = (v: number) => v.toFixed(4);
/** The night horizon mist in linear light (the fragment's WB_SKY_MIST), for the CPU horizon-haze mirror. */
const SKY_MIST_LINEAR = new THREE.Color().setRGB(...linearOf(NIGHT_SKY.mist));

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
    // (a soft luminous band, never a hairline silver wire). Its azimuth window is one smooth periodic cosine of
    // 3 (1 + i) whole harmonics round the circle, feathered at both of its ends (never a binary fract() gate, whose
    // toggle cut a vertical seam through the break), and its top eases in at the lip itself (no step at under = 0)
    float brk = smoothstep(${f(STORM_BREAK.open[0])}, ${f(STORM_BREAK.open[1])}, cos(a * 3.0 * (1.0 + fi) + fi * 2.3248));
    float gap = smoothstep(-aa, aa, under) * (1.0 - smoothstep(aa, aa + 0.018, under)) * brk;
    c = mix(c, silver, gap * open * 0.4);
    c = mix(c, deck, m);
  }
  // the soft mist horizon: decks, distant peaks and sea dissolve smoothly without a pale bar
  float mistK = 1.0 - smoothstep(-0.006, 0.042, el);
  c = mix(c, mix(slate * 0.88, hMist, 0.45), mistK * 0.46);
  // soft murasame rain curtains (rain only: snow never draws rain): non-periodic hashed sheets round the circle,
  // leaning with the fall, hanging from the decks and dissolving into the mist horizon (0 at el 0: no line there)
  float rainK = smoothstep(${RAIN_NEEDLES.rain.toFixed(2)}, 0.5, rain);
  if (rainK > 0.001) {
    float cu = (az + el * ${f(RAIN_CURTAINS.slant)} + t * 0.0009) * ${f(RAIN_CURTAINS.cells / (2 * Math.PI))};
    float ci = floor(cu), cf = fract(cu);
    float sheet = mix(wbStormHash(mod(ci, ${RAIN_CURTAINS.cells.toFixed(1)}) + 3.1), wbStormHash(mod(ci + 1.0, ${RAIN_CURTAINS.cells.toFixed(1)}) + 3.1), cf * cf * (3.0 - 2.0 * cf));
    sheet = smoothstep(0.45, 0.9, sheet) * smoothstep(0.0, 0.05, el) * (1.0 - smoothstep(0.1, ${f(RAIN_CURTAINS.top)}, el));
    c = mix(c, mix(c, slate * 0.82, 0.6), sheet * rainK * ${f(RAIN_CURTAINS.gain)});
  }
  float cover = smoothstep(0.08, 0.5, s);
  return vec4(c, cover);
}
`;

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

const L = (hex: string) => vec3Of(linearOf(hex));
const CL = CLOUD_LAYERS, SL = STAR_LAYERS;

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
uniform vec4 uCloud;    // cover 0..1, drift (rad), high-band presence, mid-cloud presence
uniform vec4 uSeasonSky; // P1-08 season shape only: mid stretch, high stretch, autumn mackerel, winter share
uniform float uNight, uTime, uSaddleAz, uWbExposure, uStars, uBand;
uniform float uSnow;     // P1-09 snow intensity (the weather's W.uPrecip.y): never rain over a snowfall
uniform float uSunY;     // the physical sun's height (uSunDir is the painted solar path's direction)
uniform float uWbDetail;    // tier detail: 0 Low, 0.5 Medium, 1 High (uniform gating, zero #defines)
uniform float uWbLadderRef; // the finished beacon B (Law 4 rungs are shares of it)
uniform vec3 uWbHorizonHaze; // P1-07 One Horizon: the air the sea's far fade, the surfaces and the fog all read
uniform vec3 uZenith, uHorizon, uHaze, uInkShadow, uCoolShadow, uPaper, uSunTint, uSea;
uniform vec3 uSunHi, uSunCore, uSunEdge, uSunRim, uMoonCol, uStormZen, uStormHor;
uniform vec4 uFront;       // W01: the front's travel (downwind x, z), its line (m along it) and weight
uniform vec2 uFrontStorm;  // the storm share ahead of the line (the old sky) and behind it (the weather it brings)
uniform vec4 uSquall;      // W09: the squall cell's ground point (x, z), 1 / radius (m), strength
uniform vec4 uTwilight;    // E22: strength, the Earth shadow's top (rad), the anti-solar world azimuth (rad), -
uniform vec3 uBeamPos;     // the PSI beam (BeamSystem's shared uniforms: bindBeam)
uniform float uBeamAngle;
uniform vec3 uBeamCol;
uniform vec4 uBeamShape;
${WB_INK_GLSL}
${WB_TONE_GLSL}
${WB_STORM_SKY_GLSL}
${WB_STAR_BAND_GLSL}
const vec3 WB_SKY_VELVET = ${L(NIGHT_SKY.velvet)};
const vec3 WB_SKY_MIST = ${L(NIGHT_SKY.mist)};
const vec3 WB_MOON_AUREOLE = ${L(MOON_AUREOLE)};
const vec3 WB_EARTHSHINE = ${L(EARTHSHINE.tint)};
const vec3 WB_CLOUD_IVORY = ${L(CLOUD_TONES.ivory)};
const vec3 WB_CLOUD_SILVER = ${L(CLOUD_TONES.nightSilver)};
const vec3 WB_STAR_TINT0 = ${L(SL[0].tint)};
const vec3 WB_STAR_TINT1 = ${L(SL[1].tint)};
const vec3 WB_STAR_TINT2 = ${L(SL[2].tint)};
const vec3 WB_YUKI_TINT = ${vec3Of(YUKIZORA.tint)};
#ifndef HB_LITE
const vec3 WB_SUBARU[7] = vec3[7](${subaruDirs().map(vec3Of).join(", ")});
const float WB_SUBARU_K[7] = float[7](${SUBARU.stars.map((s) => f(s[2])).join(", ")});
const vec3 WB_SUBARU_TINT = ${L(SUBARU.tint)};
const vec3 WB_CANOPUS = ${vec3Of(canopusDir())};
const vec3 WB_CANOPUS_TINT = ${L(CANOPUS.tint)};
const vec3 WB_MILKY_SILVER = ${L(MILKY_SILVER.tint)};
#endif
const vec3 WB_EARTH_SHADOW = ${L(TWILIGHT_ARCH.earthShadow)};
const vec3 WB_BELT_ROSE = ${L(TWILIGHT_ARCH.rose)};
const vec3 WB_BEAM_DECK = ${L(BEAM_DECK.tint)};
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
float wbSq(float x) { return x * x; }
float wrapA(float a) { return atan(sin(a), cos(a)); }
// periodic ridge noise in azimuth (integer harmonics: seamless around the full circle)
float ridge(float az, float seed) {
  return 0.5 * sin(3.0 * az + seed) + 0.27 * sin(7.0 * az + 1.7 * seed) + 0.15 * sin(13.0 * az + 2.9 * seed) + 0.08 * sin(29.0 * az + 4.1 * seed);
}
// P1-07 ridged crags: 1 - |sin| harmonics (sharp spires, rounded cols; integer harmonics: seamless), zero-mean
float crag(float az, float seed) {
  return 0.55 * (1.0 - abs(sin(5.0 * az + seed))) + 0.3 * (1.0 - abs(sin(11.0 * az + 1.3 * seed))) + 0.15 * (1.0 - abs(sin(23.0 * az + 2.1 * seed))) - ${f(CRAG_MEAN)};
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
// a hard-edged print silhouette: one pixel of anti-aliasing at its crest (aa from the hoisted fwidth(el): every
// derivative stays in uniform control flow, outside the range loop)
float wash(float el, float top, float aa, out float body) {
  float m = 1.0 - smoothstep(top - aa, top + aa, el);
  body = clamp((top - el) / max(top + 0.02, 1e-3), 0.0, 1.0);
  return m;
}
// one star magnitude: domain-warped, jittered world cells (the lattice bends, so no row or grid ever reads). P1-11:
// the cell's star point is projected onto the warped sky shell (|q|), so every lit cell can show its star, and only a
// star whose whole disc lies inside its own cell prints (never a half disc clipped by a cell wall)
float wbStarLayer(vec3 dir, float scale, float share, float seed, float sizePx, float pxDir, out float h) {
  vec3 q = dir * scale + 0.45 * sin(dir.yzx * (scale * 0.17) + seed);
  vec3 cell = floor(q);
  h = hash13(cell + seed);
  vec3 sp = normalize(cell + 0.15 + 0.7 * hash33(cell + seed * 1.37)) * length(q);
  float px = pxDir * scale, rad = 1.25 * sizePx * px;
  vec3 fp = sp - cell, gp = 1.0 - fp;
  float inside = step(rad, min(min(min(fp.x, fp.y), fp.z), min(min(gp.x, gp.y), gp.z)));
  return (1.0 - smoothstep(0.45 * sizePx * px, rad, length(q - sp))) * step(1.0 - share, h) * inside;
}
// P1-08 one sculpted kumogata plane: integer cells round the circle (seamless at ±π), each a flat-bottomed Edo cloud
// scroll (KUMOGATA) of 3..5 elliptical crown lobes swelling toward an off-centre crown and easing down to low, long,
// flattened end shoulders, cut by one flat shelf, built as a signed distance in radians (aa = one pixel, no
// derivatives here). The lobes join in a smooth union (log-sum-exp over kS) and their normals blend by the same
// softmax weights, so a lobe join never creases nor snaps the lighting. stretch: the season's width ×s / height ÷s,
// the neutral bank read at (x ÷ s, y × s) so its area is kept exactly, each lobe's distance divided by its gradient.
// Returns x coverage, y the lit share (lit from above and from the low sun's side sunL, bellies cool), z the sumi
// hairline under the shelf, w the interior lobe keylines (only where an arc lies well inside the bank).
vec4 wbKumogata(float az, float el, float cells, float drift, float base, float baseVar, float span, float aspect,
                float present, float seed, float stretch, float aa, vec2 sunL, float scales) {
  float x = (az + drift) * (cells / 6.28318531);
  float fl = floor(x);
  float cell = mod(fl, cells);
  vec3 r = hash33(vec3(cell * 7.13 + seed, seed * 3.7, cell + 11.0));
  vec3 j = hash33(vec3(cell * 3.31 + seed, cell + 5.0, seed * 1.9));
  // presence eases each bank in (it swells from a small wisp as cover rises): never a whole cloud switched on
  float fade = smoothstep(r.x - ${f(CLOUD_EASE)}, r.x, present);
  float cellRad = 6.28318531 / cells;
  float W = span * cellRad * (0.55 + 0.45 * fade);
  float H = 2.0 * W / aspect;
  float n = 3.0 + floor(r.z * 2.999);
  // lobe spacing, the end shoulders' half-width, the crown's offset and the smooth union's width (KUMOGATA)
  float sp = 2.0 * W / (n - 1.0 + ${f(2 * KUMOGATA.lobeW * (1 + KUMOGATA.endW * KUMOGATA.envK))});
  float rxEnd = ${f(KUMOGATA.lobeW * (1 + KUMOGATA.endW * KUMOGATA.envK))} * sp;
  float u0 = (j.y - 0.5) * ${f(KUMOGATA.skew)};
  float kS = ${f(KUMOGATA.blend)} * H;
  vec2 p = vec2((x - fl - 0.5 - (j.z - 0.5) * 0.12) * cellRad, el - (base + baseVar * r.y));
  vec2 q = vec2(p.x / stretch, p.y * stretch);
  float eMax = -1e4, sw = 0.0, lines = 0.0;
  vec2 nAcc = vec2(0.0);
  for (int k = 0; k < ${CLOUD_LOBES}; k++) {
    float fk = float(k);
    if (fk >= n) break;
    float u = 2.0 * fk / (n - 1.0) - 1.0;
    float dc = (u - u0) / (1.0 - u0 * sign(u - u0));
    float env = 1.0 - ${f(KUMOGATA.envK)} * dc * dc;
    float top = H * (${f(KUMOGATA.top0)} + ${f(1 - KUMOGATA.top0)} * env) * (0.92 + 0.16 * fract(j.x * (fk + 1.0) * 7.31 + j.y * 3.17));
    float ry = top * (${f(KUMOGATA.ryF)} + ${f(KUMOGATA.ryEnd / KUMOGATA.envK)} * (1.0 - env));
    float fx = ${f(KUMOGATA.lobeW)} * sp * (1.0 + ${f(KUMOGATA.endW)} * (1.0 - env)) / ry;
    vec2 c = vec2(u * (W - rxEnd) + (fract(j.y * (fk + 2.0) * 5.17) - 0.5) * 0.25 * sp, top - ry);
    vec2 d = (q - c) / vec2(fx, 1.0);
    float dl = max(length(d), 1e-6);
    vec2 g = vec2(d.x / (fx * stretch), d.y * stretch) / dl;
    float gl = length(g);
    float e = (ry - dl) / gl;
    // smooth union (online log-sum-exp) and the softmax-blended outward normal: no crease, no snap at a lobe join
    float m2 = max(eMax, e);
    float sc = exp((eMax - m2) / kS), w = exp((e - m2) / kS);
    sw = sw * sc + w;
    nAcc = nAcc * sc + w * (g / gl);
    eMax = m2;
    lines = max(lines, (1.0 - smoothstep(0.5 * aa, 1.5 * aa, abs(e))) * step(c.y, q.y));
  }
  float best = eMax + kS * log(max(sw, 1e-30));
  vec2 nrm = normalize(nAcc + vec2(0.0, 1e-6));
  float sdf = min(best, p.y);
  float m = smoothstep(-aa, aa, sdf) * fade;
  if (scales > 0.001) {
    // autumn urokogumo: the high scrolls break into staggered mackerel scales (integer cells round the circle)
    vec2 g = vec2((az + drift) * ${f(MACKEREL.cells / (2 * Math.PI))}, el * ${f((MACKEREL.cells * MACKEREL.rows) / (2 * Math.PI))});
    g.x += 0.5 * mod(floor(g.y), 2.0);
    float sa = aa * ${f(MACKEREL.cells / (2 * Math.PI))};
    float sc = 1.0 - smoothstep(${f(MACKEREL.radius)} - sa, ${f(MACKEREL.radius)} + sa, length(fract(g) - 0.5));
    m *= mix(1.0, 0.2 + 0.8 * sc, scales);
  }
  float lit = smoothstep(0.3, 0.7, 0.5 + 0.5 * dot(nrm, sunL) + 0.35 * (q.y / max(H, 1e-4) - 0.5));
  return vec4(m, lit, 1.0 - smoothstep(0.8 * aa, 2.2 * aa, p.y), lines * step(2.0 * aa, sdf));
}
void main() {
  vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(mat3(uCamWorld) * (v.xyz / v.w));
  float az = atan(dir.x, -dir.z);
  float el = asin(clamp(dir.y, -1.0, 1.0));
  float pxDir = length(fwidth(dir)) + 1e-6;   // one pixel, in radians of world direction
  float aaEl = fwidth(el) * 1.2 + 1e-5;       // the ranges' crest anti-aliasing (hoisted: uniform control flow)
  // the camera's own pitch (positive looking down): horizon, ranges and clouds dissolve toward the Atlas
  vec3 camFwd = -normalize(uCamWorld[2].xyz);
  float camPitch = asin(clamp(-camFwd.y, -1.0, 1.0));
  float horizonK = 1.0 - smoothstep(radians(${HORIZON_FADE_DEG[0].toFixed(1)}), radians(${HORIZON_FADE_DEG[1].toFixed(1)}), camPitch);
  float storm = uWeather.x, night = uNight, day = 1.0 - uNight, clearK = 1.0 - storm;
  // ---- W01 the front's storm shelf crosses the dome, world-locked: this bearing's point under the cloud base, along the
  //      wind (behind the line the weather it brings, ahead the old sky); W09 the squall's cell walks along it. Both
  //      fade back to the global storm by el ${f(SKY_FRONT.horizonEl)}, so the horizon pigment never reads them (One Horizon)
  float skyElK = smoothstep(0.0, ${f(SKY_FRONT.horizonEl)}, el);
  vec2 skyDirH = dir.xz / max(length(dir.xz), 1e-4);
  float skyTan = max(tan(max(el, 1e-3)), 1e-3);
  vec2 skyP = uCam.xz + skyDirH * min(max(${f(SKY_FRONT.baseM)} - uCam.y, 50.0) / skyTan, ${f(SKY_FRONT.reachM)});
  float frontW = ${f(SKY_FRONT.featherM)} + 0.04 * length(skyP - uCam.xz);
  float frontS = mix(uFrontStorm.y, uFrontStorm.x, smoothstep(-frontW, frontW, dot(skyP, uFront.xy) - uFront.z));
  storm = mix(storm, frontS, uFront.w * skyElK);
  vec2 squallQ = (skyP - uSquall.xy) * uSquall.z;
  storm = mix(storm, max(storm, 1.0), uSquall.w * exp(-dot(squallQ, squallQ)) * skyElK);
  clearK = 1.0 - storm;
  // a uniform bound on this frame's storm (the storm sky's branch, which takes derivatives, stays uniform control flow)
  float stormMax = max(uWeather.x, max(max(uFrontStorm.x, uFrontStorm.y) * step(0.001, uFront.w), uSquall.w));
  // P1-09: falling snow takes the rain's share, so a snowfall never prints rain curtains or wet-rain shading
  float snowK = smoothstep(${f(YUKIZORA.snow[0])}, ${f(YUKIZORA.snow[1])}, uSnow);
  float rain = uWeather.y * (1.0 - snowK);
  // High-only extras (uWbDetail is a uniform: no #define, no divergent branch)
  float hiK = step(${f(CLOUD_HIGH_DETAIL)}, uWbDetail);
  // the light clock: the low sun's warmth (dawn / dusk), and which side of the sky faces it
  float lowSun = (1.0 - smoothstep(0.06, 0.4, uSunY)) * smoothstep(-0.16, 0.0, uSunY) * day;
  vec2 sunH = normalize(uSunDir.xz + vec2(1e-5, 0.0)), dirH = normalize(dir.xz + vec2(1e-5, 0.0));
  float side = 0.5 + 0.5 * dot(sunH, dirH);
  // hand-wiped bokashi: horizon paper → zenith pigment, mixed in square-root space (cerulean never greys toward the
  // parchment); by night a velvet Prussian-indigo floor keeps the zenith from a black void
  vec3 zen = mix(uZenith, uStormZen, storm), hor = mix(uHorizon, uStormHor, storm);
  zen = max(zen, WB_SKY_VELVET * night * clearK);
  // the grade's reach follows the pitch: the Waterline keeps the tall sweep, the Passage's thin strip (top edge ~3.5°
  // above level) still climbs from warm parchment into Prussian cerulean
  float passK = smoothstep(${f(SKY_GRADE.pitch[0])}, ${f(SKY_GRADE.pitch[1])}, camPitch);
  float span = mix(${f(SKY_GRADE.span[0])}, ${f(SKY_GRADE.span[1])}, passK);
  float footW = mix(${f(SKY_GRADE.foot[0])}, ${f(SKY_GRADE.foot[1])}, passK);
  float t = clamp(el / span, 0.0, 1.0);
  vec3 col = mix(sqrt(hor), sqrt(zen), pow(t, 0.62));
  col *= col;
  float foot = 1.0 - smoothstep(0.0, footW, el);
  col = mix(col, mix(hor, uPaper, 0.45), foot * foot * ${f(HORIZON_PAPER.foot)} * day * clearK);
  col = mix(col, mix(hor, uSunTint, 0.6), lowSun * side * side * (1.0 - smoothstep(0.0, mix(${f(SKY_GRADE.warm[0])}, ${f(SKY_GRADE.warm[1])}, passK), el)) * 0.5 * clearK);
  col = mix(col, mix(hor, WB_SKY_MIST, 0.55), night * exp(-wbSq(el / mix(0.075, 0.03, passK))) * 0.45 * clearK);
  col = mix(col, mix(hor, uHaze, 0.5), (1.0 - smoothstep(0.0, mix(${f(SKY_GRADE.haze[0])}, ${f(SKY_GRADE.haze[1])}, passK), el)) * 0.55 * horizonK);
  // ---- E22 the anti-solar twilight arch: the Earth's shadow (a Prussian bokashi under its rising top) and the Belt of
  //      Venus (dawn's rose-pearl) above it, at the sky's own value (never brighter), pinned to the horizon pigment at
  //      el 0 (One Horizon). A still bokashi: nothing streaks, nothing joins the stars
  if (uTwilight.x > 0.001) {
    float aw = 0.5 + 0.5 * cos(az - uTwilight.z);
    float arch = aw * aw * uTwilight.x * smoothstep(0.0, ${f(TWILIGHT_ARCH.pinEl)}, el) * clearK * horizonK;
    float top = uTwilight.y, soft = max(aaEl * 2.0, top * 0.18);
    float earth = 1.0 - smoothstep(top - soft, top + soft, el);
    float belt = smoothstep(top - soft, top + soft, el) * (1.0 - smoothstep(top * ${f(TWILIGHT_ARCH.belt)}, top * ${f(TWILIGHT_ARCH.belt)} + 3.0 * soft, el));
    float twY = wbLuma(col);
    col = mix(col, WB_EARTH_SHADOW * (twY * ${f(TWILIGHT_ARCH.shadowValue)} / wbLuma(WB_EARTH_SHADOW)), earth * arch * ${f(TWILIGHT_ARCH.shadowMix)});
    twY = wbLuma(col);
    col = mix(col, WB_BELT_ROSE * (twY / wbLuma(WB_BELT_ROSE)), belt * arch * ${f(TWILIGHT_ARCH.beltMix)});
  }
  // the bokashi star band (Ama-no-Gawa): a wide soft Prussian-indigo arch on clear dark nights (world-locked, up and
  // east); on High a faint silver core lane rides it
  vec2 band = vec2(0.0);
  if (uBand > 0.001) {
    band = wbStarBand(dir, el) * uBand * clearK;
    col += WB_BAND_INDIGO * band.x * ${STAR_BAND_GAIN.toFixed(2)};
#ifndef HB_LITE
    col += WB_MILKY_SILVER * band.x * band.y * ${f(MILKY_SILVER.gain)} * hiK;
#endif
  }
  vec3 md = normalize(uMoonDir);
  float moonD = acos(clamp(dot(dir, md), -1.0, 1.0));
  // three star magnitudes, clumped into soft star clouds, hushed round the moon's aureole
  vec3 starCol = vec3(0.0);
  float starK = uStars * smoothstep(0.02, 0.12, el) * clearK * mix(1.0, smoothstep(uMoon.y * 2.0, uMoon.y * 8.0, moonD), uMoon.x);
  if (starK > 0.001) {
    float clump = 0.6 + 0.4 * sin(dot(dir, vec3(4.1, 2.3, -3.7)) + 1.3) * sin(dot(dir, vec3(-2.2, 5.3, 1.9)));
    float h;
    float s = wbStarLayer(dir, ${f(SL[0].scale)}, ${f(SL[0].share)}, 1.7, ${f(SL[0].sizePx)}, pxDir, h);
    vec3 stars = WB_STAR_TINT0 * s * ${f(SL[0].gain)} * (0.7 + 0.3 * fract(h * 57.3)) * (0.82 + 0.18 * sin(uTime * (1.1 + 2.3 * fract(h * 31.1)) + h * 40.0));
    s = wbStarLayer(dir, ${f(SL[1].scale)}, ${f(SL[1].share)} * (0.7 + 0.6 * clump), 5.3, ${f(SL[1].sizePx)}, pxDir, h);
    stars += WB_STAR_TINT1 * s * ${f(SL[1].gain)} * (0.6 + 0.4 * fract(h * 57.3)) * (0.85 + 0.15 * sin(uTime * (1.7 + 2.9 * fract(h * 17.7)) + h * 63.0));
#ifndef HB_LITE
    if (uWbDetail > ${f(CLOUD_HIGH_DETAIL)}) {
      // High only: the fine dust (gathering in the band's core), Subaru and Canopus low in the south
      s = wbStarLayer(dir, ${f(SL[2].scale)}, (${f(SL[2].share * 0.7)} + 0.03 * band.y) * clump, 9.1, ${f(SL[2].sizePx)}, pxDir, h);
      stars += WB_STAR_TINT2 * s * ${f(SL[2].gain)} * (0.5 + 0.5 * fract(h * 57.3));
      float sr = ${f(SUBARU.sizePx)} * pxDir;
      for (int i = 0; i < 7; i++) stars += WB_SUBARU_TINT * WB_SUBARU_K[i] * (1.0 - smoothstep(0.45 * sr, 1.25 * sr, length(dir - WB_SUBARU[i])));
      float cr = ${f(CANOPUS.sizePx)} * pxDir;
      stars += WB_CANOPUS_TINT * ${f(CANOPUS.gain)} * (1.0 - smoothstep(0.45 * cr, 1.25 * cr, length(dir - WB_CANOPUS)));
    }
#endif
    // P1-11 Law 4: the first magnitudes print on the star rung (STAR_RUNG × the finished beacon), the rest below it,
    // and no star pixel ever passes the rung over the sky behind it (always dimmer than the moon)
    starCol = stars * (starK * ${f(STAR_RUNG / STAR_PEAK)} * uWbLadderRef);
    starCol *= min(1.0, max(${f(STAR_RUNG)} * uWbLadderRef - wbLuma(col), 0.0) / max(wbLuma(starCol), 1e-5));
    col += starCol;
  }
  // sun: a rayless graded apricot disc (highlight → core → edge → rim), paling into the veil under cover and storm
  if (uSun.x > 0.001) {
    float d = acos(clamp(dot(dir, normalize(uSunDir)), -1.0, 1.0)), r = uSun.y;
    float aa = pxDir * 1.2 + 1e-5;
    float disc = 1.0 - smoothstep(r - aa, r + aa, d);
    float q = d / r;
    vec3 sc = mix(uSunHi, uSunCore, smoothstep(0.0, 0.45, q));
    sc = mix(sc, uSunEdge, smoothstep(0.35, 0.82, q));
    sc = mix(sc, uSunRim, smoothstep(0.78, 1.0, q));
    float veil = max(storm, smoothstep(0.4, 0.85, uCloud.x)) * 0.7;
    col = mix(col, mix(sc * 1.25, mix(col, sc, 0.5), veil), disc * uSun.x);
    col += uSunEdge * 0.14 * uSun.x * exp(-max(d - r, 0.0) * 22.0) * (1.0 - veil);
  }
  // moon: the hero disc (the calendar's phase) inside a shin-hanga celadon-ivory aureole
  if (uMoon.x > 0.001) {
    float r = uMoon.y;
    vec3 right = normalize(cross(md, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(right, md);
    // the aureole leans toward the lit limb (more as the phase thins), so the crescent glows, not the dark face
    vec3 aurDir = normalize(md + right * (uMoon.w * r * 0.45 * (1.0 - uMoon.z)));
    float aurD = acos(clamp(dot(dir, aurDir), -1.0, 1.0));
    float aur = (0.16 * exp(-wbSq(aurD / (r * 2.4))) + 0.07 * exp(-aurD / (r * 7.0))) * (0.35 + 0.65 * uMoon.z) * clearK;
    col += WB_MOON_AUREOLE * aur * uMoon.x;
    vec2 p = vec2(dot(dir, right), dot(dir, up)) / r;
    float rr = length(p);
    if (dot(dir, md) > 0.0 && rr < 1.2) {
      float aa = pxDir / r + 1e-4;
      float disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, rr);
      float term = (1.0 - 2.0 * uMoon.z) * sqrt(max(0.0, 1.0 - p.y * p.y));
      float lit = smoothstep(term - 0.06, term + 0.06, p.x * uMoon.w);
      // P1-11 the lit face under its moon rung (MOON_LIT_RUNG × the finished beacon: the pigment is the finished
      // value), capped at MOON_SHADER_CAP so the post-FXAA washi and dither never lift a pixel past the rung; soft
      // maria and a gentle limb darkening, both peaking at 1 so no pixel passes the cap
      float maria = 0.9 + 0.1 * sin(p.x * 5.1 + 1.3) * sin(p.y * 4.3 - 0.6);
      float limb = 0.82 + 0.18 * pow(max(1.0 - rr * rr, 0.0), 0.22);
      vec3 litCol = uMoonCol * (maria * limb * min(1.0, ${f(MOON_SHADER_CAP)} * uWbLadderRef / max(wbLuma(uMoonCol), 1e-4)));
      // the dark limb: the sky and aureole behind it (minus the stars it occludes) with a faint indigo earthshine,
      // strongest on a thin crescent: never the opaque grey disc of old
      vec3 dark = (col - starCol) * ${f(EARTHSHINE.keep)} + WB_EARTHSHINE * (${f(EARTHSHINE.base)} + ${f(EARTHSHINE.crescent)} * (1.0 - uMoon.z));
      col = mix(col, mix(dark, litCol, lit), disc * uMoon.x);
    }
  }
  // P1-08 sculpted kumogata drifting in world azimuth: lit crowns warm ivory (taking the low sun's warmth at dawn and
  // dusk), shaded bellies cool, a sumi hairline under the shelf; indigo-silver veils by night, slate under the storm;
  // the winter share greys them toward pearl stratus (the season shapes the banks, never the cover)
  vec3 crownDay = mix(mix(uPaper, WB_CLOUD_IVORY, 0.4), hor, 0.18);
  crownDay = mix(crownDay, mix(uSunTint, uPaper, 0.35), 0.45 * lowSun);
  vec3 bellyDay = mix(crownDay, mix(zen, uCoolShadow, 0.35), 0.4);
  crownDay = mix(crownDay, vec3(wbLuma(crownDay)) * WB_YUKI_TINT, 0.3 * uSeasonSky.w);
  bellyDay = mix(bellyDay, vec3(wbLuma(bellyDay)) * WB_YUKI_TINT, 0.3 * uSeasonSky.w);
  // night veils only ever lighten the sky (additive indigo-silver over the velvet zenith): never dark scratches
  vec3 crownNight = zen + WB_CLOUD_SILVER * (0.03 + 0.05 * uMoon.z * uMoon.x);
  vec3 underNight = zen + WB_CLOUD_SILVER * 0.014;
  vec3 sSlate = mix(uCoolShadow, uStormHor, 0.45);
  vec3 crown = mix(mix(crownDay, crownNight, night), mix(sSlate, hor, 0.3), storm);
  vec3 under = mix(mix(bellyDay, underNight, night), mix(sSlate, uInkShadow, 0.4), storm);
  vec3 keyCol = mix(mix(crown, mix(zen, uCoolShadow, 0.5), 0.5), crownNight + WB_CLOUD_SILVER * 0.02, night * clearK);
  float cloudA = mix(0.94, ${f(CLOUD_NIGHT_ALPHA)}, night);
  // the low sun burns through the cloud that crosses it (fair weather only): the disc is never lost behind a lip
  float sunD = acos(clamp(dot(dir, normalize(uSunDir)), -1.0, 1.0));
  float sunGap = uSun.x * clearK * (1.0 - smoothstep(0.4, 0.85, uCloud.x)) * (1.0 - smoothstep(uSun.y * 1.1, uSun.y * 2.6, sunD));
  cloudA *= 1.0 - 0.8 * sunGap;
  // each lobe is lit from above and from the low sun's side (the painted sun's azimuth against this bearing)
  vec2 sunL = normalize(vec2(0.6 * lowSun * sin(atan(uSunDir.x, -uSunDir.z) - az), 1.0));
  vec4 cl;
  vec3 cTone;
#ifndef HB_LITE
  if (uWbDetail > ${f(CLOUD_HIGH_DETAIL)}) {
    // High only: the high scrolls (autumn breaks them into urokogumo scales)
    cl = wbKumogata(az, el, ${f(CL[0].cells)}, uCloud.y * ${f(CL[0].drift)}, ${f(CL[0].base)}, ${f(CL[0].baseVar)}, ${f(CL[0].span)}, ${f(CL[0].aspect)}, uCloud.z, 3.1, uSeasonSky.y, pxDir, sunL, uSeasonSky.z);
    cTone = mix(mix(under, crown, cl.y), keyCol, max(cl.z * 0.3, cl.w * 0.25));
    cTone = mix(cTone, max(cTone, col), night * clearK);
    col = mix(col, cTone, cl.x * cloudA * 0.9);
  }
#endif
  cl = wbKumogata(az, el, ${f(CL[1].cells)}, uCloud.y * ${f(CL[1].drift)}, ${f(CL[1].base)}, ${f(CL[1].baseVar)}, ${f(CL[1].span)}, ${f(CL[1].aspect)}, uCloud.w, 7.9, uSeasonSky.x, pxDir, sunL, 0.0);
  cTone = mix(mix(under, crown, cl.y), keyCol, max(cl.z * 0.45, cl.w * 0.3 * hiK));
  cTone = mix(cTone, max(cTone, col), night * clearK);
  col = mix(col, cTone, cl.x * cloudA);
  // DEWS aizuri-e storm sky: tiered Prussian-indigo / slate bokashi decks, mist horizon, soft rain curtains (rain only)
  // Painted BEFORE the distant mountain washes so silhouettes loom gently through the storm mist instead of disappearing behind a flat stripe
  if (stormMax > 0.001 || rain > 0.001) {
    vec3 sInk = mix(uInkShadow, uStormZen, 0.5), sMist = mix(uStormHor, uHaze, 0.55);
    vec4 st = wbStormSky(az, el, storm, rain, uTime, sInk, sSlate, sMist);
    col = mix(col, st.rgb, max(st.a, smoothstep(0.15, 0.5, rain) * 0.35));
  }
  // P1-09 falling snow: a quiet cool pearl yukizora (greyed and softened, never wet-rain shading)
  if (snowK > 0.001) col = mix(col, mix(vec3(wbLuma(col)), col, ${f(YUKIZORA.keep)}) * WB_YUKI_TINT, snowK * ${f(YUKIZORA.mix)});
  // ---- the PSI beam on the storm deck (Alert+ nights): where the turning beam meets the deck's underside it lifts the
  //      cloud in two flat carved tones, the lamp's value never its hue, under the decorative-lantern rung (Law 4)
  float deckK = smoothstep(${f(BEAM_DECK.storm[0])}, ${f(BEAM_DECK.storm[1])}, storm) * smoothstep(0.35, 0.8, night) * step(-100.0, uBeamPos.y) * skyElK * horizonK;
  if (deckK > 0.001 && uCam.y < ${f(BEAM_DECK.baseM)}) {
    vec2 dq = uCam.xz + skyDirH * min((${f(BEAM_DECK.baseM)} - uCam.y) / skyTan, ${f(BEAM_DECK.reachM)}) - uBeamPos.xz;
    vec2 bdir = vec2(cos(uBeamAngle), sin(uBeamAngle));
    float bAlong = dot(dq, bdir), bLat = dot(dq, vec2(-bdir.y, bdir.x));
    float wedge = 1.0 - smoothstep(0.6, 1.0, abs(bLat) / (40.0 + max(bAlong, 0.0) * tan(uBeamShape.y) * 2.5));
    float field = wedge * exp(-max(bAlong, 0.0) / max(uBeamShape.x * 1.6, 1.0)) * smoothstep(0.0, 120.0, bAlong);
    float tone = 0.5 * smoothstep(0.18, 0.24, field) + 0.5 * smoothstep(0.5, 0.56, field);
    vec3 lift = WB_BEAM_DECK * (tone * deckK * min(wbLuma(uBeamCol), 1.0) * ${f(BEAM_DECK.gain)});
    lift *= min(1.0, max(${f(BEAM_DECK.rung)} * uWbLadderRef - wbLuma(col), 0.0) / max(wbLuma(lift), 1e-5));
    col += lift;
  }
  // P1-07 four receding craggy shakkei ranges round the whole horizon (far parchment carrying the twin sanctuary
  // peak → pale celadon → misty violet-slate → deep Prussian-indigo coastal ridges): crisp crests, a sunlit ridgeline
  // at low sun, winter snow on the far summits, and a valley mist that dissolves each foot into the ONE horizon haze
  float dists[4], hs[4], amps[4], airs[4], inks[4], crags[4], mists[4], fades[4], tapers[4];
  vec3 tints[4];
${WASHES.map((w, i) => `  dists[${i}] = ${f(w.dist)}; hs[${i}] = ${f(w.h)}; amps[${i}] = ${f(w.amp)}; airs[${i}] = ${f(w.air)}; inks[${i}] = ${f(w.ink)}; crags[${i}] = ${f(w.crag)}; mists[${i}] = ${f(w.mist)}; fades[${i}] = ${f(w.fade)}; tapers[${i}] = ${f(w.taper)}; tints[${i}] = ${L(w.tint)};`).join("\n")}
  vec2 lateral = vec2(cos(az), sin(az));
  // the common apparent sea edge (SHAKKEI_SEA_EDGE_M): every valley mist is anchored to it, not to a range's own foot
  float elE = el + uCam.y / ${f(SHAKKEI_SEA_EDGE_M)};
  float cragK = clamp(uWbDetail, 0.0, 1.0);
  for (int i = 0; i < 4; i++) {
    // Low: a crisp two-plane print, the far and the near range only (a uniform skip)
    if (uWbDetail < ${f(LOW_RANGES_DETAIL)} && (i == 1 || i == 2)) continue;
    float fi = float(i);
    float shift = dot(uCam.xz, lateral) / dists[i];
    // the far range keeps its true parallax; nearer feet ride toward the perceived horizon (RANGE_HORIZON_ANCHOR)
    float elI = el + mix(uCam.y / dists[i], uCam.y / dists[0], i == 0 ? 0.0 : ${f(RANGE_HORIZON_ANCHOR)});
    float seed = fi * 2.7 + 1.0;
    float top = (hs[i] + amps[i] * (ridge(az + shift, seed) + crags[i] * cragK * crag(az + shift, seed))) * ridgeEnvelope(az + shift);
    if (i == 0) top = max(top, twinPeak(wrapA(az + shift - uSaddleAz)));
    float body;
    float m = wash(elI, top, aaEl, body);
    // the crest's projected relief above the common sea edge (a near foot sinks under the sea's edge; crest parallax kept)
    float relief = top - (elI - elE);
    // a low crest carries less Prussian ink (never a dark sliver where a ridge barely clears the sea)
    vec3 c = mix(mix(uCoolShadow, hor, airs[i]) * wbHue(tints[i], 0.55), uInkShadow, inks[i] * smoothstep(0.0, hs[i], top));
    if (i == 0) c = mix(c, mix(uCoolShadow, uInkShadow, 0.2), 0.25 * smoothstep(0.03, 0.06, top) * body);
    float rim = 1.0 - smoothstep(0.0, 0.0035 + 0.001 * fi, top - elI);
    c = mix(c, mix(c, uSunTint, 0.7), rim * lowSun * (0.35 + 0.65 * side) * (1.0 - 0.2 * fi) * clearK);
    // winter: snow above a ragged snowline on the far summits (decoration; the mood sets its value, so night snow
    // is a pale indigo, dusk snow takes the gold)
    if (i < 2) {
      float snowLine = hs[i] * 1.2 + 0.0015 * sin(37.0 * (az + shift) + seed);
      c = mix(c, mix(hor, uPaper, 0.5 * day), uSeasonSky.w * smoothstep(snowLine - 2.0 * aaEl, snowLine + 2.0 * aaEl, elI) * 0.7);
    }
    // valley mist: the range dissolves fully into the ONE horizon haze (the sea's far fade and the fog print the same
    // air) at the common sea edge, climbing a share of its crest's relief above it (never over less than its minimum
    // fade); farther ranges stand in more air, every crest stays crisp ink
    float valley = 1.0 - smoothstep(0.0, max(relief * mists[i], fades[i]), elE);
    c = mix(c, uWbHorizonHaze, valley * mix(0.55, 1.0, valley));
    // In storms the ridges recede into soft indigo mist silhouettes rather than vanishing behind a hard horizontal bar;
    // a near layer eases in with its relief (a crest barely clearing the sea edge prints as air, never a dark wedge)
    float taper = tapers[i] > 0.0 ? smoothstep(0.0, max(tapers[i], 1e-4), relief) : 1.0;
    float ridgeAlpha = m * taper * (1.0 - 0.52 * uWeather.x) * horizonK;
    col = mix(col, c, ridgeAlpha);
  }
  // (no painted seabirds: the sky's birds are the life layer's one gull draw, <= 6 at once on every tier, W3-01 M10)
  // lightning (Decision #8: ONE synchronized strike): no painted fissure here — the weather's branching mesh bolt is
  // the only bolt; the dome lights the cloud sheet along the strike's azimuth on the same flash envelope
  if (uWeather.z > 0.001) {
    float da = wrapA(az - uWeather.w);
    float back = exp(-abs(da) * 4.5) * smoothstep(-0.01, 0.06, el) * (1.0 - smoothstep(0.12, 0.5, el));
    col += vec3(0.85, 0.9, 1.0) * (0.25 * exp(-abs(da) * 6.0) + 0.3 * back) * uWeather.z;
  }
  // the Floating Atlas: everything dissolves into the deep sea tone, so no horizon bar survives from above
  col = mix(mix(uSea, hor, 0.18), col, horizonK);
  col = wbAizuri(col, uAizuriSat);
  gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);
#ifndef HB_LITE
  gInk = wbInkTexel(vec3(0.0, 0.0, 1.0), ${WOODBLOCK_OBJECT_IDS.sky.toFixed(1)}, 0.0, 0.0, 0.0, 0.0);
#endif
}
`;

export interface WoodblockSkyState {
  /** the painted sun's world direction (v3: the art-directed solar path, sky-system domeSunPaintedDir) */
  sunDir: THREE.Vector3;
  /** the physical sun's height (uSunDir.y: the light clock's low-sun warmth); sunDir.y when omitted */
  sunY?: number | undefined;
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
  /** P1-09 snow intensity (the weather's W.uPrecip.y): snow takes the rain's share and greys the sky; 0 when omitted */
  snow?: number | undefined;
  /** P1-08 live season shape (season-sky seasonSkyUniform: mid stretch, high stretch, mackerel, winter); neutral when omitted */
  season?: readonly [number, number, number, number] | undefined;
  /** smoothed DEWS cloud cover (0..1) and the clouds' accumulated world-azimuth drift (rad); 0.3 / 0 when omitted */
  cover?: number | undefined;
  cloudDrift?: number | undefined;
  time: number;
  zenith: THREE.Color;
  horizon: THREE.Color;
  haze: THREE.Color;
  /** mood ink / cool shadow (linear); the frozen keyline and slate when omitted */
  ink?: THREE.Color | undefined;
  cool?: THREE.Color | undefined;
  /** mood paper highlight, sun-plane tint and deep sea (linear); the noon mood's when omitted */
  paper?: THREE.Color | undefined;
  sunTint?: THREE.Color | undefined;
  sea?: THREE.Color | undefined;
  /** W01 the front crossing the dome (SkySystem): downwind travel (x, z), progress 0..1, the storm shares ahead / behind, weight; none when omitted */
  front?: Readonly<{ dirX: number; dirZ: number; progress: number; stormFrom: number; stormTo: number; k: number }> | null | undefined;
  /** W09 the squall cell's ground point (x, z) and strength; none when omitted */
  squall?: Readonly<{ x: number; z: number; k: number }> | null | undefined;
  /** E22 twilight: strength, the Earth shadow's top (band deg: twilightWindow) and the anti-solar world azimuth (rad); none when omitted */
  twilight?: Readonly<{ k: number; shadowTopDeg: number; antiAz: number }> | null | undefined;
}

/** The beam uniforms the dome reads (BeamSystem's shared IUniform objects, bound by reference). */
export interface SkyBeamUniforms {
  uBeamPos: THREE.IUniform<THREE.Vector3>;
  uBeamAngle: THREE.IUniform<number>;
  uBeamCol: THREE.IUniform<THREE.Color>;
  uBeamShape: THREE.IUniform<THREE.Vector4>;
}

const NEUTRAL_SEASON = [1, 1, 0, 0] as const;

export class WoodblockSkyDome implements TierPreparationScope {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  private liveLite = false;
  private preparationLite: boolean | null = null;
  /** scratch colours of horizonHaze() */
  private readonly hzHor = new THREE.Color();
  private readonly hzTmp = new THREE.Color();
  private readonly hzSlate = new THREE.Color();
  private readonly hzMist = new THREE.Color();
  private readonly hzDeck = new THREE.Color();
  private readonly hzInk = new THREE.Color();

  constructor(saddleAzRad = 0) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const noon = WOODBLOCK_MOODS.noon;
    this.material = new THREE.ShaderMaterial({
      name: "hb_wb_sky", glslVersion: THREE.GLSL3, vertexShader: WOODBLOCK_SKY_VERT, fragmentShader: WOODBLOCK_SKY_FRAG,
      uniforms: {
        uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3(0, 0.3, -1) }, uMoonDir: { value: new THREE.Vector3(0.6, 0.4, -0.7) },
        uSun: { value: new THREE.Vector4(0, SUN_RADIUS, 0, 0) }, uMoon: { value: new THREE.Vector4(0, MOON_RADIUS, 1, 1) },
        uWeather: { value: new THREE.Vector4() },
        uCloud: { value: new THREE.Vector4(0.3, 0, cloudPresence(0, 0.3), cloudPresence(1, 0.3)) },
        uSeasonSky: { value: new THREE.Vector4(1, 1, 0, 0) }, uSnow: { value: 0 },
        uNight: { value: 0 }, uTime: { value: 0 }, uSunY: { value: 0.3 }, uSaddleAz: { value: saddleAzRad }, uStars: { value: 0 }, uBand: { value: 0 },
        uWbExposure: woodblockGlobals.uWbExposure, uAizuriSat: woodblockGlobals.uAizuriSat,
        uWbDetail: woodblockGlobals.uWbDetail, uWbLadderRef: woodblockGlobals.uWbLadderRef, uWbHorizonHaze: woodblockGlobals.uWbHorizonHaze,
        uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uHaze: { value: new THREE.Color() },
        uInkShadow: { value: new THREE.Color(WOODBLOCK_TOKENS.inkKeyline) }, uCoolShadow: { value: new THREE.Color(WOODBLOCK_TOKENS.slateRoofDeep) },
        uPaper: { value: new THREE.Color(noon.paperHighlight) }, uSunTint: { value: new THREE.Color(noon.sunPlaneTint) },
        uSea: { value: new THREE.Color(noon.seaDeep) },
        uSunHi: { value: new THREE.Color(SUN_DISC_RAMP.highlight) },
        uSunCore: { value: new THREE.Color(WOODBLOCK_TOKENS.sunDiscCore) }, uSunEdge: { value: new THREE.Color(WOODBLOCK_TOKENS.sunDiscEdge) },
        uSunRim: { value: new THREE.Color(SUN_DISC_RAMP.rim) },
        uMoonCol: { value: new THREE.Color(MOON_TINT) },
        uStormZen: { value: new THREE.Color("#0f1f30") }, uStormHor: { value: new THREE.Color("#475f6e") },
        uFront: { value: new THREE.Vector4(1, 0, 0, 0) }, uFrontStorm: { value: new THREE.Vector2(0, 0) },
        uSquall: { value: new THREE.Vector4(0, 0, 1 / SKY_FRONT.squallM, 0) }, uTwilight: { value: new THREE.Vector4(0, 0, 0, 0) },
        // the beam (bindBeam): unlit stand-ins until then
        uBeamPos: { value: new THREE.Vector3(0, -1000, 0) }, uBeamAngle: { value: 0 },
        uBeamCol: { value: new THREE.Color(0, 0, 0) }, uBeamShape: { value: new THREE.Vector4(520, 0.07, 0.03, 0) },
      },
      depthTest: true, depthWrite: false, depthFunc: THREE.LessEqualDepth, side: THREE.DoubleSide,
      fog: false, toneMapped: false,
    });
    (this.material as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES] = () => this.variantDefines();
    this.material.customProgramCacheKey = () => `hb_wb_sky_${this.targetLite() ? 1 : 0}`;
    this.material.userData.wbMrt = true;
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 50;   // after every opaque: early-Z rejects the covered sky
    this.mesh.name = "sky-woodblock-dome";
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    (this.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER] = this;
    // whichever camera renders it (live rig, print, preparation) defines the rays
    this.mesh.onBeforeRender = (_r, _s, camera) => {
      const u = this.material.uniforms;
      (u.uInvProj.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
      (u.uCamWorld.value as THREE.Matrix4).copy(camera.matrixWorld);
      (u.uCam.value as THREE.Vector3).setFromMatrixPosition(camera.matrixWorld);
    };
  }

  setLite(lite: boolean): void {
    this.liveLite = lite;
    const has = "HB_LITE" in (this.material.defines ?? {});
    if (has === lite) return;
    const d = { ...this.material.defines };
    if (lite) d.HB_LITE = ""; else delete d.HB_LITE;
    this.material.defines = d;
    this.material.needsUpdate = true;
  }

  private targetLite(): boolean { return this.preparationLite ?? this.liveLite; }

  private variantDefines(): Record<string, string> {
    const defines = { ...(this.material.defines as Record<string, string>) };
    if (this.targetLite()) defines.HB_LITE = ""; else delete defines.HB_LITE;
    return defines;
  }

  /** Synchronously select a target tier variant for preparation; live defines stay untouched. */
  preparationScope(lite: boolean): () => void {
    const previous = this.preparationLite;
    this.preparationLite = lite;
    return () => { this.preparationLite = previous; };
  }

  /** Share the beam's own uniforms (by reference) so the storm deck reads the live sweep. */
  bindBeam(beam: SkyBeamUniforms): void {
    const u = this.material.uniforms;
    u.uBeamPos = beam.uBeamPos; u.uBeamAngle = beam.uBeamAngle; u.uBeamCol = beam.uBeamCol; u.uBeamShape = beam.uBeamShape;
    this.material.uniformsNeedUpdate = true;
  }

  update(s: WoodblockSkyState): void {
    const u = this.material.uniforms;
    const fr = s.front, fv = u.uFront.value as THREE.Vector4;
    if (fr && fr.k > 0) {
      const n = Math.hypot(fr.dirX, fr.dirZ) || 1;
      fv.set(fr.dirX / n, fr.dirZ / n, skyFrontLine(fr.progress), Math.min(1, fr.k));
      (u.uFrontStorm.value as THREE.Vector2).set(fr.stormFrom, fr.stormTo);
    } else fv.w = 0;
    const sq = s.squall, sv = u.uSquall.value as THREE.Vector4;
    sv.set(sq?.x ?? 0, sq?.z ?? 0, 1 / SKY_FRONT.squallM, sq ? Math.min(1, Math.max(0, sq.k)) : 0);
    const tw = s.twilight;
    (u.uTwilight.value as THREE.Vector4).set(tw ? Math.min(1, Math.max(0, tw.k)) : 0, tw ? THREE.MathUtils.degToRad(tw.shadowTopDeg * TWILIGHT_ARCH.scale) : 0, tw?.antiAz ?? 0, 0);
    (u.uSunDir.value as THREE.Vector3).copy(s.sunDir);
    (u.uMoonDir.value as THREE.Vector3).copy(s.moonDir);
    u.uSunY.value = s.sunY ?? s.sunDir.y;
    (u.uSun.value as THREE.Vector4).x = s.sunVis;
    const moon = u.uMoon.value as THREE.Vector4;
    moon.x = s.moonVis; moon.z = s.moonIllum; moon.w = s.waxing ? 1 : -1;
    (u.uWeather.value as THREE.Vector4).set(s.storm, s.rain, s.lightning, s.flashAz);
    const cover = s.cover ?? 0.3;
    (u.uCloud.value as THREE.Vector4).set(cover, s.cloudDrift ?? 0, cloudPresence(0, cover), cloudPresence(1, cover));
    u.uNight.value = s.night;
    u.uStars.value = s.stars;
    u.uBand.value = s.band ?? 0;
    u.uSnow.value = s.snow ?? 0;
    const season = s.season ?? NEUTRAL_SEASON;
    (u.uSeasonSky.value as THREE.Vector4).set(season[0], season[1], season[2], season[3]);
    u.uTime.value = s.time;
    (u.uZenith.value as THREE.Color).copy(s.zenith);
    (u.uHorizon.value as THREE.Color).copy(s.horizon);
    (u.uHaze.value as THREE.Color).copy(s.haze);
    if (s.ink) (u.uInkShadow.value as THREE.Color).copy(s.ink);
    if (s.cool) (u.uCoolShadow.value as THREE.Color).copy(s.cool);
    if (s.paper) (u.uPaper.value as THREE.Color).copy(s.paper);
    if (s.sunTint) (u.uSunTint.value as THREE.Color).copy(s.sunTint);
    if (s.sea) (u.uSea.value as THREE.Color).copy(s.sea);
  }

  /**
   * D3-04 / P1-07 one horizon: the linear pigment this dome prints at the horizon (elevation 0, before its aizuri-e)
   * for the uniforms of the last update() and a camera pitch (rad, + looking down): the hand-wiped grade's foot, the
   * paper wipe, the night mist, the haze band, the storm sky's mist horizon (rain only: snow takes the rain's share),
   * the snow's pearl yukizora and the Atlas dissolve, as WOODBLOCK_SKY_FRAG mixes them (the sun-side warmth, clouds and
   * the strike's glow are local, not the air). SkySystem publishes it as woodblockGlobals.uWbHorizonHaze: the
   * surfaces' and the sea's one horizon haze, and the air every range's valley mist dissolves into.
   */
  horizonHaze(out: THREE.Color, pitchRad = 0): THREE.Color {
    const u = this.material.uniforms;
    const w = u.uWeather.value as THREE.Vector4;
    const snowK = snowSkyK(u.uSnow.value as number);
    const storm = w.x, rain = w.y * (1 - snowK), night = u.uNight.value as number, day = 1 - night, clearK = 1 - storm;
    const c = (k: string) => u[k]!.value as THREE.Color;
    const hor = this.hzHor.copy(c("uHorizon")).lerp(c("uStormHor"), storm);
    const haze = c("uHaze");
    const t = this.hzTmp;
    out.copy(hor);
    out.lerp(t.copy(hor).lerp(c("uPaper"), 0.45), HORIZON_PAPER.foot * day * clearK);
    out.lerp(t.copy(hor).lerp(SKY_MIST_LINEAR, 0.55), night * 0.45 * clearK);
    const horizonK = horizonFade(pitchRad);
    out.lerp(t.copy(hor).lerp(haze, 0.5), 0.55 * horizonK);
    if (storm > 0.001 || rain > 0.001) {
      // wbStormSky at el = 0 (sMist / sSlate as the fragment builds them; the decks' lips all stand above 0)
      const s = Math.min(1, Math.max(0, storm));
      const slate = this.hzSlate.copy(c("uCoolShadow")).lerp(c("uStormHor"), 0.45);
      const mist = this.hzMist.copy(c("uStormHor")).lerp(haze, 0.55).lerp(slate, STORM_MIST_SLATE * glslSmooth(STORM_HEAVY, 0.95, s));
      const hMist = mist.lerp(t.copy(slate).multiplyScalar(0.84), glslSmooth(0.45, 0.92, s) * 0.58);
      const deck = this.hzDeck.copy(slate).lerp(this.hzInk.copy(c("uInkShadow")).lerp(c("uStormZen"), 0.5), 0.48);
      const st = t.copy(hMist).lerp(deck, glslSmooth(-0.005, 0.18, 0));
      const mistK = 1 - glslSmooth(-0.006, 0.042, 0);
      st.lerp(this.hzDeck.copy(slate).multiplyScalar(0.88).lerp(hMist, 0.45), mistK * 0.46);
      out.lerp(st, Math.max(glslSmooth(0.08, 0.5, s), glslSmooth(0.15, 0.5, rain) * 0.35));
    }
    if (snowK > 0.001) {
      // the pearl yukizora: mix(vec3(luma), col, keep) × tint, snowK × mix of the way
      const y = LUMA_REC709[0] * out.r + LUMA_REC709[1] * out.g + LUMA_REC709[2] * out.b, k = YUKIZORA.keep, [tr, tg, tb] = YUKIZORA.tint;
      out.lerp(t.setRGB((y + (out.r - y) * k) * tr, (y + (out.g - y) * k) * tg, (y + (out.b - y) * k) * tb), snowK * YUKIZORA.mix);
    }
    // the Floating Atlas dissolve toward the deep sea tone
    return out.lerp(t.copy(c("uSea")).lerp(hor, 0.18), 1 - horizonK);
  }

  dispose(): void {
    delete (this.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER];
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
