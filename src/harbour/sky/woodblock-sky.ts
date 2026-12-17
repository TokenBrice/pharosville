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
 *  - the bokashi star band and a three-magnitude organic starfield (domain-warped, jittered world cells: sparse
 *    cream-gold first magnitudes, crisp silver seconds, fine blue-silver dust; twinkling, hushed round the moon);
 *  - a rayless graded apricot sun disc (#fce2b8 → #f7dcb0 → #f0b78a → #f0a878: every stop outside One Scarlet),
 *    veiled under cover and storm; the real calendar moon, 2.2× hero scale, with a shin-hanga celadon-ivory aureole;
 *  - two depth planes of flat-bottomed scalloped ukiyo-e clouds drifting in world azimuth (high cream scroll bands,
 *    mid scalloped clouds with warm bokashi undersides; indigo-silver veils by night), thickening with cover;
 *  - under DEWS stress the aizuri-e storm sky (WB_STORM_SKY_GLSL) with the strike's flash back-lighting the deck along
 *    its azimuth (Decision #8: the dome paints NO bolt of its own; the one bolt is the weather's branching mesh,
 *    weather/lightning.ts, and both read the same flash envelope, uLightning);
 *  - four receding ink-wash ranges round the whole horizon (sunlit parchment far range carrying the asymmetric twin
 *    sanctuary peak — never a cone — then pale celadon, misty violet-slate and deep Prussian-indigo coastal ridges),
 *    each with a sunlit ridgeline at low sun and a mist bokashi at its foot;
 *  - a few distant harbour seabirds gliding by day near the horizon.
 *
 * WoodblockStormVeil / WoodblockStarBand (camera-card overlays) are retained only as GLSL contracts; the runtime no
 * longer creates them: everything they printed is painted natively and seamlessly by the dome.
 */
import * as THREE from "three";
import { BACKDROP_VERT } from "./backdrop-glsl";
import { PEG_CLOTH_PALETTE, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import { linearOf, WB_INK_GLSL, WB_TONE_GLSL, WOODBLOCK_OBJECT_IDS, woodblockGlobals } from "../world/shaders/woodblock";
import { PREPARATION_DEFINES, TIER_PREPARATION_OWNER, type TierPreparationScope } from "../engine/types";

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
 * Held low enough (west 0.044 rad) that the Passage's narrow sky strip still breathes above the summits, and the
 * east flank falls away by +8°..+16° so the painted low sun sets in the open saddle beyond it.
 */
export const TWIN_PEAK = {
  west: { at: -0.11, h: 0.044, inner: 0.05, outer: 0.1 },
  east: { at: 0.095, h: 0.034, inner: 0.06, outer: 0.135 },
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

/**
 * The four receding ink-wash ranges, far to near: distance (m, parallax), mean height (rad), ridge amplitude (rad),
 * aerial mix toward the horizon paper, and the pigment's hue (sRGB; its luminance always comes from the mood, so a
 * night range never glows). The far range carries the twin sanctuary peak.
 */
export const WASHES = [
  { dist: 9000, h: 0.018, amp: 0.012, air: 0.6, ink: 0, tint: "#e9dcc0", name: "sunlit parchment" },
  { dist: 6600, h: 0.013, amp: 0.010, air: 0.44, ink: 0, tint: "#8fb5a6", name: "pale celadon" },
  { dist: 5000, h: 0.009, amp: 0.008, air: 0.28, ink: 0.1, tint: "#5d6484", name: "misty violet-slate" },
  { dist: 3800, h: 0.0055, amp: 0.0065, air: 0.1, ink: 0.4, tint: "#1f3a5c", name: "deep Prussian-indigo" },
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
export const HORIZON_FADE_DEG = [52, 62] as const;
/** CPU mirror of the dome's fade: 1 at Passage pitch, 0 by the Atlas (pitch in radians, positive looking down). */
export function horizonFade(pitchRad: number): number {
  const a = (HORIZON_FADE_DEG[0] * Math.PI) / 180, b = (HORIZON_FADE_DEG[1] * Math.PI) / 180;
  const t = Math.min(1, Math.max(0, (pitchRad - a) / (b - a)));
  return 1 - t * t * (3 - 2 * t);
}

/**
 * The bokashi grade's vertical reach adapts to the camera's pitch: the Waterline (looking up, pitch <= 0.05 rad) keeps
 * the tall 0.62 rad sweep; as the camera pitches down toward the Passage (whose top ray sits only ~3.5° above level)
 * the grade tightens to 0.12 rad and the warm horizon foot to 0.032 rad, so the narrow sky strip still climbs from warm
 * parchment into Prussian cerulean instead of holding only the horizon beige.
 */
export const SKY_GRADE = { pitch: [0.05, 0.24], span: [0.62, 0.12], foot: [0.14, 0.032], haze: [0.05, 0.016], warm: [0.32, 0.1] } as const;
/** CPU mirror of the dome's pitch adaptation: 0 at the Waterline, 1 from the Passage pitch down. */
export function skyGradePassage(pitchRad: number): number {
  const [a, b] = SKY_GRADE.pitch;
  const t = Math.min(1, Math.max(0, (pitchRad - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Periodic ridge noise in azimuth (integer harmonics: seamless round the full circle). CPU mirror of the shader. */
export function ridgeNoise(az: number, seed: number): number {
  return 0.5 * Math.sin(3 * az + seed) + 0.27 * Math.sin(7 * az + 1.7 * seed) + 0.15 * Math.sin(13 * az + 2.9 * seed) + 0.08 * Math.sin(29 * az + 4.1 * seed);
}

/**
 * The ranges' feet ride the perceived horizon: wash i > 0 is depressed below level by only part of its own parallax
 * (camY / dist), pulled this far toward the far range's foot, so a high Passage camera sees all four ranges stack
 * above the sea line (the deep coastal ridge no longer sinks under the sea's edge into a flat grey-blue bar) while the
 * near-level Waterline keeps its true parallax.
 */
export const RANGE_HORIZON_ANCHOR = 0.45;
/** Depression (rad below level) of wash `i`'s foot, seen from camera height `camY` (m): CPU mirror of the shader. */
export function rangeFootDepression(i: number, camY: number): number {
  const own = camY / WASHES[i]!.dist, far = camY / WASHES[0].dist;
  return i === 0 ? own : own + (far - own) * RANGE_HORIZON_ANCHOR;
}

/**
 * Silhouette top (rad above the range's own horizon) of wash `i` at world azimuth `az`, for a camera at (x, z): the
 * CPU mirror of the dome's ranges (parallax shift, azimuth envelope, the twin peak on the far range only).
 */
export function rangeTop(i: number, az: number, camX = 0, camZ = 0, saddleAz = 0): number {
  const w = WASHES[i]!;
  const shift = (camX * Math.cos(az) + camZ * Math.sin(az)) / w.dist;
  let top = (w.h + w.amp * ridgeNoise(az + shift, i * 2.7 + 1)) * ridgeEnvelope(az + shift, saddleAz);
  if (i === 0) {
    const a = Math.atan2(Math.sin(az + shift - saddleAz), Math.cos(az + shift - saddleAz));
    top = Math.max(top, twinPeakProfile(a) + 0.0016 * ridgeNoise(a * 9, 2.3));
  }
  return top;
}

// ------------------------------------------------------------------------------------------------ sun, moon, birds

/** The rayless graded apricot sun disc, centre → rim (sRGB). Every stop stays outside the One Scarlet band. */
export const SUN_DISC_RAMP = { highlight: "#fce2b8", core: "#f7dcb0", edge: "#f0b78a", rim: "#f0a878" } as const;
/** Sun disc angular radius (rad). */
export const SUN_RADIUS = 0.028;
/** The hero moon: 2.2× the former 0.02 rad disc, with a shin-hanga celadon-ivory aureole. */
export const MOON_SCALE = 2.2;
export const MOON_RADIUS = 0.02 * MOON_SCALE;
export const MOON_AUREOLE = "#cfe3d2";
/** Distant harbour seabirds: the flock's world azimuth (rad, east of the saddle), base elevation (rad), half span (rad). */
export const SEABIRDS = { az: 0.34, el: 0.046, span: 0.0036, count: 4 } as const;

// ------------------------------------------------------------------------------------------------ clouds

/**
 * The two calligraphic cloud planes: `cells` clouds round the circle (an integer, so the wrap at ±π is seamless),
 * lower-lip elevation `base` (+ up to `baseVar`), crown height `h` (rad), drift gain, and presence on a calm day / at
 * full cover (fraction of cells holding a cloud). Sculpted flat-bottomed ukiyo-e clouds (never contrail slivers); the
 * mid plane's lip rides low enough (0.022 rad) to grace the Passage's narrow sky as well as the Waterline's.
 */
export const CLOUD_LAYERS = [
  { name: "high scroll bands", cells: 10, base: 0.1, baseVar: 0.3, h: 0.028, drift: 0.55, calm: 0.55, full: 0.88 },
  { name: "mid scalloped clouds", cells: 7, base: 0.022, baseVar: 0.022, h: 0.048, drift: 1, calm: 0.45, full: 0.92 },
] as const;
/** A cloud eases in over this share of presence as cover rises (never a whole cloud switched on in one frame). */
export const CLOUD_EASE = 0.14;
/** Night cloud opacity: soft indigo-silver mist veils, never dark scratches. */
export const CLOUD_NIGHT_ALPHA = 0.35;
/** Cloud pigments (sRGB): cream-ivory crowns by day, indigo-silver veils by night. */
export const CLOUD_TONES = { ivory: "#f6ecd6", nightSilver: "#b8c9e8" } as const;

/** Cloud cell (0..cells-1) and position across it (0..1) at world azimuth `az`: seamless round the circle. */
export function cloudCell(az: number, drift: number, cells: number): { cell: number; u: number } {
  const x = ((az + drift) * cells) / (2 * Math.PI);
  const fl = Math.floor(x);
  return { cell: ((fl % cells) + cells) % cells, u: x - fl };
}

/**
 * A cloud's crown height above its flat lower lip at `u` (0..1 across its cell): four full, overlapping rounded
 * scallops of unequal width and height (a sculpted ukiyo-e cloud, never a contrail), their spans jittered by
 * `jitter` / `size` (0..1); 0 at both cell edges. CPU mirror of the shader.
 */
export function cloudCrown(u: number, h: number, jitter: number, size: number): number {
  const sq = (x: number) => x * x;
  const sh = jitter - 0.5;
  const l1 = 1 - sq((u - 0.26 - 0.05 * sh) / 0.2);
  const l2 = 1 - sq((u - 0.45 + 0.04 * sh) / (0.2 + 0.05 * size));
  const l3 = 1 - sq((u - 0.62 - 0.04 * sh) / 0.18);
  const l4 = 1 - sq((u - 0.78 + 0.03 * sh) / 0.13);
  const r = (l: number) => Math.sqrt(Math.max(l, 0));
  return Math.max(0.68 * r(l1), r(l2), 0.82 * r(l3), 0.5 * r(l4)) * h * (0.7 + 0.6 * size);
}

/** How far (0..1) a cloud whose cell hash is `hash` has eased in at a layer presence: CPU mirror of the shader. */
export function cloudFade(hash: number, present: number): number {
  const t = Math.min(1, Math.max(0, (present - hash + CLOUD_EASE) / CLOUD_EASE));
  return t * t * (3 - 2 * t);
}

/** Cloud presence (share of cells holding a cloud) for a layer at a cloud cover (0..1). */
export function cloudPresence(layer: number, cover: number): number {
  const l = CLOUD_LAYERS[layer]!;
  const t = Math.min(1, Math.max(0, (cover - 0.1) / 0.55));
  return l.calm + (l.full - l.calm) * t * t * (3 - 2 * t);
}

// ------------------------------------------------------------------------------------------------ stars

/**
 * The three star magnitudes: world-cell scale (cells per radian, warped), share of cells holding a star, point radius
 * (px), brightness and pigment (sRGB). Sparse cream-gold firsts, crisp silver-white seconds, fine blue-silver dust.
 */
export const STAR_LAYERS = [
  { scale: 38, share: 0.1, sizePx: 1.55, gain: 1.0, tint: "#ffe6b0" },
  { scale: 92, share: 0.065, sizePx: 1.1, gain: 0.62, tint: "#e8eef6" },
  { scale: 210, share: 0.05, sizePx: 0.8, gain: 0.3, tint: "#b8c9e8" },
] as const;
/** Night sky lift: the velvet Prussian-indigo zenith floor and the celadon-indigo horizon mist (sRGB). */
export const NIGHT_SKY = { velvet: "#0d1d44", mist: "#3e7a86" } as const;
/** The night horizon mist in linear light (the fragment's WB_SKY_MIST), for the CPU horizon-haze mirror. */
const SKY_MIST_LINEAR = new THREE.Color().setRGB(...linearOf(NIGHT_SKY.mist));
/** GLSL smoothstep(e0, e1, x) (argument order as in the shaders). */
const glslSmooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/** Every decorative sky pigment (for the One Scarlet firewall tests). */
export const SKY_DECORATIVE_HEXES: readonly string[] = [
  ...Object.values(SUN_DISC_RAMP), MOON_AUREOLE, ...Object.values(CLOUD_TONES), ...STAR_LAYERS.map((l) => l.tint),
  ...Object.values(NIGHT_SKY), ...WASHES.map((w) => w.tint),
];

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
uniform float uNight, uTime, uSaddleAz, uWbExposure, uStars, uBand;
uniform float uSunY;     // the physical sun's height (uSunDir is the painted solar path's direction)
uniform vec3 uZenith, uHorizon, uHaze, uInkShadow, uCoolShadow, uPaper, uSunTint, uSea;
uniform vec3 uSunHi, uSunCore, uSunEdge, uSunRim, uMoonCol, uStormZen, uStormHor;
${WB_INK_GLSL}
${WB_TONE_GLSL}
${WB_STORM_SKY_GLSL}
${WB_STAR_BAND_GLSL}
const vec3 WB_SKY_VELVET = ${L(NIGHT_SKY.velvet)};
const vec3 WB_SKY_MIST = ${L(NIGHT_SKY.mist)};
const vec3 WB_MOON_AUREOLE = ${L(MOON_AUREOLE)};
const vec3 WB_CLOUD_IVORY = ${L(CLOUD_TONES.ivory)};
const vec3 WB_CLOUD_SILVER = ${L(CLOUD_TONES.nightSilver)};
const vec3 WB_STAR_TINT0 = ${L(SL[0].tint)};
const vec3 WB_STAR_TINT1 = ${L(SL[1].tint)};
const vec3 WB_STAR_TINT2 = ${L(SL[2].tint)};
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
// a hard-edged print silhouette (one pixel of anti-aliasing at its crest)
float wash(float el, float top, out float body) {
  float aa = fwidth(el) * 1.2 + 1e-5;
  float m = 1.0 - smoothstep(top - aa, top + aa, el);
  body = clamp((top - el) / max(top + 0.02, 1e-3), 0.0, 1.0);
  return m;
}
// one star magnitude: domain-warped, jittered world cells (the lattice bends, so no row or grid ever reads)
float wbStarLayer(vec3 dir, float scale, float share, float seed, float sizePx, float pxDir, out float h) {
  vec3 q = dir * scale + 0.45 * sin(dir.yzx * (scale * 0.17) + seed);
  vec3 cell = floor(q);
  h = hash13(cell + seed);
  vec3 sp = cell + 0.15 + 0.7 * hash33(cell + seed * 1.37);
  float px = pxDir * scale;
  return (1.0 - smoothstep(0.45 * sizePx * px, 1.25 * sizePx * px, length(q - sp))) * step(1.0 - share, h);
}
// one calligraphic cloud plane: integer cells round the circle (seamless at ±π), each a flat-bottomed cloud whose
// crown is three unequal rounded scallops. x = coverage, y = height share above the flat lip, z = crown keyline.
vec3 wbCloudLayer(float az, float el, float cells, float drift, float base, float baseVar, float h, float present, float seed) {
  float x = (az + drift) * (cells / 6.28318531);
  float fl = floor(x);
  float u = x - fl;
  float cell = mod(fl, cells);
  vec3 r = hash33(vec3(cell * 7.13 + seed, seed * 3.7, cell + 11.0));
  float sh = fract(r.x * 13.7) - 0.5;
  float l1 = 1.0 - wbSq((u - 0.26 - 0.05 * sh) / 0.2);
  float l2 = 1.0 - wbSq((u - 0.45 + 0.04 * sh) / (0.2 + 0.05 * r.z));
  float l3 = 1.0 - wbSq((u - 0.62 - 0.04 * sh) / 0.18);
  float l4 = 1.0 - wbSq((u - 0.78 + 0.03 * sh) / 0.13);
  // presence eases each cloud in (it swells from a low wisp as cover rises): never a whole cloud switched on
  float fade = smoothstep(r.x - ${f(CLOUD_EASE)}, r.x, present);
  float crown = max(max(0.68 * sqrt(max(l1, 0.0)), sqrt(max(l2, 0.0))), max(0.82 * sqrt(max(l3, 0.0)), 0.5 * sqrt(max(l4, 0.0))))
    * h * (0.7 + 0.6 * r.z) * (0.55 + 0.45 * fade);
  float y = el - (base + baseVar * r.y);
  float d = crown - y;
  // by night the lip and crown soften into mist edges
  float aaY = fwidth(el) + 1e-5 + uNight * 0.0025, aaD = fwidth(d) + 1e-5 + uNight * 0.004;
  // feathered endpoints: where the crown thins under a few pixels (each end of the cloud, and between scallops where
  // it falls to 0) the cloud melts away, so no faint hairline of lip ever prints along the bare cell
  float tip = smoothstep(1.5 * aaY, 5.0 * aaY, crown);
  float m = smoothstep(-aaY, aaY, y) * smoothstep(-aaD, aaD, d) * fade * tip;
  return vec3(m, clamp(y / max(crown, 1e-4), 0.0, 1.0), 1.0 - smoothstep(aaD, 2.5 * aaD, d));
}
void main() {
  vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(mat3(uCamWorld) * (v.xyz / v.w));
  float az = atan(dir.x, -dir.z);
  float el = asin(clamp(dir.y, -1.0, 1.0));
  float pxDir = length(fwidth(dir)) + 1e-6;   // one pixel, in radians of world direction
  // the camera's own pitch (positive looking down): horizon, ranges and clouds dissolve toward the Atlas
  vec3 camFwd = -normalize(uCamWorld[2].xyz);
  float camPitch = asin(clamp(-camFwd.y, -1.0, 1.0));
  float horizonK = 1.0 - smoothstep(radians(${HORIZON_FADE_DEG[0].toFixed(1)}), radians(${HORIZON_FADE_DEG[1].toFixed(1)}), camPitch);
  float storm = uWeather.x, night = uNight, day = 1.0 - uNight, clearK = 1.0 - storm;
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
  col = mix(col, mix(hor, uPaper, 0.45), foot * foot * 0.32 * day * clearK);
  col = mix(col, mix(hor, uSunTint, 0.6), lowSun * side * side * (1.0 - smoothstep(0.0, mix(${f(SKY_GRADE.warm[0])}, ${f(SKY_GRADE.warm[1])}, passK), el)) * 0.5 * clearK);
  col = mix(col, mix(hor, WB_SKY_MIST, 0.55), night * exp(-wbSq(el / mix(0.075, 0.03, passK))) * 0.45 * clearK);
  col = mix(col, mix(hor, uHaze, 0.5), (1.0 - smoothstep(0.0, mix(${f(SKY_GRADE.haze[0])}, ${f(SKY_GRADE.haze[1])}, passK), el)) * 0.55 * horizonK);
  // the bokashi star band: a wide soft Prussian-indigo arch on clear dark nights (world-locked, up and east)
  vec2 band = vec2(0.0);
  if (uBand > 0.001) {
    band = wbStarBand(dir, el) * uBand * clearK;
    col += WB_BAND_INDIGO * band.x * ${STAR_BAND_GAIN.toFixed(2)};
  }
  vec3 md = normalize(uMoonDir);
  float moonD = acos(clamp(dot(dir, md), -1.0, 1.0));
  // three star magnitudes, clumped into soft star clouds, hushed round the moon's aureole
  float starK = uStars * smoothstep(0.02, 0.12, el) * clearK * mix(1.0, smoothstep(uMoon.y * 2.0, uMoon.y * 8.0, moonD), uMoon.x);
  if (starK > 0.001) {
    float clump = 0.6 + 0.4 * sin(dot(dir, vec3(4.1, 2.3, -3.7)) + 1.3) * sin(dot(dir, vec3(-2.2, 5.3, 1.9)));
    float h;
    float s = wbStarLayer(dir, ${f(SL[0].scale)}, ${f(SL[0].share)}, 1.7, ${f(SL[0].sizePx)}, pxDir, h);
    vec3 stars = WB_STAR_TINT0 * s * ${f(SL[0].gain)} * (0.7 + 0.3 * fract(h * 57.3)) * (0.82 + 0.18 * sin(uTime * (1.1 + 2.3 * fract(h * 31.1)) + h * 40.0));
    s = wbStarLayer(dir, ${f(SL[1].scale)}, ${f(SL[1].share)} * (0.7 + 0.6 * clump), 5.3, ${f(SL[1].sizePx)}, pxDir, h);
    stars += WB_STAR_TINT1 * s * ${f(SL[1].gain)} * (0.6 + 0.4 * fract(h * 57.3)) * (0.85 + 0.15 * sin(uTime * (1.7 + 2.9 * fract(h * 17.7)) + h * 63.0));
#ifndef HB_LITE
    s = wbStarLayer(dir, ${f(SL[2].scale)}, (${f(SL[2].share * 0.7)} + 0.06 * band.y) * clump, 9.1, ${f(SL[2].sizePx)}, pxDir, h);
    stars += WB_STAR_TINT2 * s * ${f(SL[2].gain)} * (0.5 + 0.5 * fract(h * 57.3));
#endif
    col += stars * starK;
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
      float lit = smoothstep(term - 0.035, term + 0.035, p.x * uMoon.w);
      // a soft maria wash on the lit face; the dark limb is additive earthshine over the sky and aureole behind it
      // (never an opaque disc darker than the night it sits in)
      float maria = 0.9 + 0.1 * sin(p.x * 5.1 + 1.3) * sin(p.y * 4.3 - 0.6);
      vec3 dark = col + uMoonCol * 0.028;
      col = mix(col, mix(dark, uMoonCol * maria, lit), disc * uMoon.x);
    }
  }
  // two planes of flat-bottomed scalloped clouds drifting in world azimuth: cream-ivory crowns with warm bokashi
  // undersides by day and dusk, indigo-silver veils by night, slate under the storm
  vec3 crownDay = mix(mix(uPaper, WB_CLOUD_IVORY, 0.4), hor, 0.18);
  // the underside: a cool zenith-tinted bokashi by day, warming to apricot as the sun lowers
  vec3 underDay = mix(mix(crownDay, mix(zen, hor, 0.55), 0.4), mix(uSunTint, hor, 0.35), 0.15 + 0.6 * lowSun);
  // night veils only ever lighten the sky (additive indigo-silver over the velvet zenith): never dark scratches
  vec3 crownNight = zen + WB_CLOUD_SILVER * (0.03 + 0.05 * uMoon.z * uMoon.x);
  vec3 underNight = zen + WB_CLOUD_SILVER * 0.014;
  vec3 sSlate = mix(uCoolShadow, uStormHor, 0.45);
  vec3 crown = mix(mix(crownDay, crownNight, night), mix(sSlate, hor, 0.3), storm);
  vec3 under = mix(mix(underDay, underNight, night), mix(sSlate, uInkShadow, 0.4), storm);
  vec3 keyCol = mix(mix(crown, mix(zen, uCoolShadow, 0.5), 0.5), crownNight + WB_CLOUD_SILVER * 0.02, night * clearK);
  float cloudA = mix(0.94, ${f(CLOUD_NIGHT_ALPHA)}, night);
  // the low sun burns through the cloud that crosses it (fair weather only): the disc is never lost behind a lip
  float sunD = acos(clamp(dot(dir, normalize(uSunDir)), -1.0, 1.0));
  float sunGap = uSun.x * clearK * (1.0 - smoothstep(0.4, 0.85, uCloud.x)) * (1.0 - smoothstep(uSun.y * 1.1, uSun.y * 2.6, sunD));
  cloudA *= 1.0 - 0.8 * sunGap;
  vec3 cTone;
#ifndef HB_LITE
  vec3 cl = wbCloudLayer(az, el, ${f(CL[0].cells)}, uCloud.y * ${f(CL[0].drift)}, ${f(CL[0].base)}, ${f(CL[0].baseVar)}, ${f(CL[0].h)}, uCloud.z, 3.1);
  cTone = mix(mix(under, crown, smoothstep(0.0, 0.75, cl.y)), keyCol, cl.z * 0.3);
  cTone = mix(cTone, max(cTone, col), night * clearK);
  col = mix(col, cTone, cl.x * cloudA * 0.9);
#else
  vec3 cl;
#endif
  cl = wbCloudLayer(az, el, ${f(CL[1].cells)}, uCloud.y * ${f(CL[1].drift)}, ${f(CL[1].base)}, ${f(CL[1].baseVar)}, ${f(CL[1].h)}, uCloud.w, 7.9);
  cTone = mix(mix(under, crown, smoothstep(0.0, 0.75, cl.y)), keyCol, cl.z * 0.45);
  cTone = mix(cTone, max(cTone, col), night * clearK);
  col = mix(col, cTone, cl.x * cloudA);
  // DEWS aizuri-e storm sky: tiered Prussian-indigo / slate bokashi decks, mist horizon, etched rain needles
  // Painted BEFORE the distant mountain washes so silhouettes loom gently through the storm mist instead of disappearing behind a flat stripe
  if (storm > 0.001 || uWeather.y > 0.001) {
    vec3 sInk = mix(uInkShadow, uStormZen, 0.5), sMist = mix(uStormHor, uHaze, 0.55);
    vec4 st = wbStormSky(az, el, storm, uWeather.y, uTime, sInk, sSlate, sMist);
    col = mix(col, st.rgb, max(st.a, smoothstep(0.15, 0.5, uWeather.y) * 0.35));
  }
  // four receding ink-wash ranges round the whole horizon (far parchment carrying the twin sanctuary peak → pale
  // celadon → misty violet-slate → deep Prussian-indigo coastal ridges): crisp crests, a sunlit ridgeline at low sun,
  // and a mist bokashi at each range's foot
  float dists[4], hs[4], amps[4], airs[4], inks[4];
  vec3 tints[4];
${WASHES.map((w, i) => `  dists[${i}] = ${f(w.dist)}; hs[${i}] = ${f(w.h)}; amps[${i}] = ${f(w.amp)}; airs[${i}] = ${f(w.air)}; inks[${i}] = ${f(w.ink)}; tints[${i}] = ${L(w.tint)};`).join("\n")}
  vec2 lateral = vec2(cos(az), sin(az));
  vec3 footMistCol = mix(hor, uHaze, 0.5);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float shift = dot(uCam.xz, lateral) / dists[i];
    // the far range keeps its true parallax; nearer feet ride toward the perceived horizon (RANGE_HORIZON_ANCHOR)
    float elI = el + mix(uCam.y / dists[i], uCam.y / dists[0], i == 0 ? 0.0 : ${f(RANGE_HORIZON_ANCHOR)});
    float top = (hs[i] + amps[i] * ridge(az + shift, fi * 2.7 + 1.0)) * ridgeEnvelope(az + shift);
    if (i == 0) top = max(top, twinPeak(wrapA(az + shift - uSaddleAz)));
    float body;
    float m = wash(elI, top, body);
    vec3 c = mix(mix(uCoolShadow, hor, airs[i]) * wbHue(tints[i], 0.55), uInkShadow, inks[i]);
    if (i == 0) c = mix(c, mix(uCoolShadow, uInkShadow, 0.2), 0.25 * smoothstep(0.03, 0.06, top) * body);
    float rim = 1.0 - smoothstep(0.0, 0.0035 + 0.001 * fi, top - elI);
    c = mix(c, mix(c, uSunTint, 0.7), rim * lowSun * (0.35 + 0.65 * side) * (1.0 - 0.2 * fi) * clearK);
    // the foot mist is a bokashi that keeps grading below the range's own horizon (never a flat band)
    float mist = 1.0 - smoothstep(-0.012, max(top, 0.004) * 0.75, elI);
    c = mix(c, footMistCol, mist * (0.5 - 0.08 * fi));
    // In storms the ridges recede into soft indigo mist silhouettes rather than vanishing behind a hard horizontal bar
    float ridgeAlpha = m * (1.0 - 0.52 * uWeather.x) * horizonK;
    col = mix(col, c, ridgeAlpha);
  }
  // a few distant harbour seabirds gliding near the horizon by day (gone at night, in a storm and toward the Atlas)
  float birdK = day * (1.0 - smoothstep(0.08, 0.35, storm)) * (1.0 - smoothstep(0.55, 0.85, uCloud.x)) * horizonK;
  float bda = wrapA(az - ${f(SEABIRDS.az)});
  if (birdK > 0.001 && abs(bda) < 0.06 && el > 0.0 && el < 0.11) {
    float ink = 0.0;
    for (int i = 0; i < ${SEABIRDS.count}; i++) {
      float fi = float(i);
      vec2 o = vec2(0.016 * sin(fi * 2.4 + 0.7) + 0.004 * sin(uTime * 0.05 + fi), 0.009 * fract(fi * 0.618 + 0.21) + 0.0015 * sin(uTime * 0.13 + fi * 1.9));
      vec2 p = vec2(bda, el - ${f(SEABIRDS.el)}) - o;
      float s = ${f(SEABIRDS.span)} * (0.75 + 0.25 * fract(fi * 0.43 + 0.1));
      float ax = abs(p.x) / s;
      // a gull's shallow M: the wings lift from the body, then droop toward the tips, breathing slowly as it glides
      float wing = s * (0.95 * ax - (0.75 + 0.18 * sin(uTime * 0.9 + fi * 2.1)) * ax * ax);
      ink = max(ink, (1.0 - smoothstep(0.45 * pxDir, 1.15 * pxDir, abs(p.y - wing))) * step(ax, 1.0));
    }
    col = mix(col, mix(uInkShadow, hor, 0.38), ink * birdK * 0.85);
  }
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
}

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
        uNight: { value: 0 }, uTime: { value: 0 }, uSunY: { value: 0.3 }, uSaddleAz: { value: saddleAzRad }, uStars: { value: 0 }, uBand: { value: 0 },
        uWbExposure: woodblockGlobals.uWbExposure, uAizuriSat: woodblockGlobals.uAizuriSat,
        uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uHaze: { value: new THREE.Color() },
        uInkShadow: { value: new THREE.Color(WOODBLOCK_TOKENS.inkKeyline) }, uCoolShadow: { value: new THREE.Color(WOODBLOCK_TOKENS.slateRoofDeep) },
        uPaper: { value: new THREE.Color(noon.paperHighlight) }, uSunTint: { value: new THREE.Color(noon.sunPlaneTint) },
        uSea: { value: new THREE.Color(noon.seaDeep) },
        uSunHi: { value: new THREE.Color(SUN_DISC_RAMP.highlight) },
        uSunCore: { value: new THREE.Color(WOODBLOCK_TOKENS.sunDiscCore) }, uSunEdge: { value: new THREE.Color(WOODBLOCK_TOKENS.sunDiscEdge) },
        uSunRim: { value: new THREE.Color(SUN_DISC_RAMP.rim) },
        uMoonCol: { value: new THREE.Color("#f3ead2") },
        uStormZen: { value: new THREE.Color("#0f1f30") }, uStormHor: { value: new THREE.Color("#475f6e") },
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

  update(s: WoodblockSkyState): void {
    const u = this.material.uniforms;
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
   * D3-04 one horizon: the linear pigment this dome prints at the horizon (elevation 0, before its aizuri-e) for the
   * uniforms of the last update() and a camera pitch (rad, + looking down): the hand-wiped grade's foot, the paper
   * wipe, the night mist, the haze band, the storm sky's mist horizon and the Atlas dissolve, as WOODBLOCK_SKY_FRAG
   * mixes them (the sun-side warmth, clouds, ranges and the strike's glow are local, not the air). SkySystem publishes
   * it as the surfaces' and the sea's one horizon haze.
   */
  horizonHaze(out: THREE.Color, pitchRad = 0): THREE.Color {
    const u = this.material.uniforms;
    const w = u.uWeather.value as THREE.Vector4;
    const storm = w.x, rain = w.y, night = u.uNight.value as number, day = 1 - night, clearK = 1 - storm;
    const c = (k: string) => u[k]!.value as THREE.Color;
    const hor = this.hzHor.copy(c("uHorizon")).lerp(c("uStormHor"), storm);
    const haze = c("uHaze");
    const t = this.hzTmp;
    out.copy(hor);
    out.lerp(t.copy(hor).lerp(c("uPaper"), 0.45), 0.32 * day * clearK);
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
    // the Floating Atlas dissolve toward the deep sea tone
    return out.lerp(t.copy(c("uSea")).lerp(hor, 0.18), 1 - horizonK);
  }

  dispose(): void {
    delete (this.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER];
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
 * @deprecated Retired from the runtime (SkySystem no longer creates it: the v3 dome paints the storm natively and the
 * legacy card never shows on v3). Kept as a GLSL contract for the shared storm sky.
 *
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
 * @deprecated Retired from the runtime (SkySystem no longer creates it: the v3 dome paints the band natively).
 *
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
