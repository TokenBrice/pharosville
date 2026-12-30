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
 *
 * WoodblockStormVeil / WoodblockStarBand (camera-card overlays) are retained only as GLSL contracts; the runtime no
 * longer creates them: everything they printed is painted natively and seamlessly by the dome.
 */
import * as THREE from "three";
import { BACKDROP_VERT } from "./backdrop-glsl";
import { DAWN_HORIZON_ROSE, HORIZON_PAPER, NIGHT_LUMINANCE_LADDER, PEG_CLOTH_PALETTE, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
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
 * The four receding *shakkei* ranges, far to near: distance (m, parallax), mean height (rad), ridge amplitude (rad),
 * aerial mix toward the horizon paper, ink share, the pigment's hue (sRGB; its luminance always comes from the mood,
 * so a night range never glows), its crag share (P1-07: ridged spires, softest on the far range, crispest on the
 * near coast), its valley-mist reach (share of its crest's relief above the common apparent sea edge the One Horizon
 * haze climbs: far ranges stand in more air), the valley fade's minimum angular width `fade` (rad: a low crest never
 * collapses the mist into an ink stripe on the sea) and the relief `taper` (rad) over which a near layer's alpha eases
 * in (0: none), so a ridge barely clearing the sea edge prints as air, never as a dark wedge. The far range carries
 * the twin sanctuary peak.
 */
export const WASHES = [
  { dist: 9000, h: 0.018, amp: 0.012, air: 0.6, ink: 0, tint: "#e9dcc0", crag: 0.35, mist: 0.78, fade: 0.0025, taper: 0, name: "sunlit parchment" },
  { dist: 6600, h: 0.013, amp: 0.010, air: 0.44, ink: 0, tint: "#8fb5a6", crag: 0.55, mist: 0.76, fade: 0.003, taper: 0, name: "pale celadon" },
  { dist: 5000, h: 0.009, amp: 0.008, air: 0.28, ink: 0.1, tint: "#5d6484", crag: 0.8, mist: 0.74, fade: 0.0045, taper: 0.003, name: "misty violet-slate" },
  { dist: 3800, h: 0.0055, amp: 0.0065, air: 0.1, ink: 0.4, tint: "#1f3a5c", crag: 1, mist: 0.72, fade: 0.0065, taper: 0.006, name: "deep Prussian-indigo" },
] as const;
/**
 * The common apparent sea edge (m) every range's valley mist is anchored to: where the projected-grid sea ends (its
 * horizon distance, at least 3600 m, × 1.05; a farther sea edge only lengthens the full-haze band under it). The ranges'
 * feet ride their own anchored parallax (RANGE_HORIZON_ANCHOR: the near foot at a ~5100 m depression, the far at
 * 9000 m), so measuring each valley from its own foot left the sea-side base of a low near crest un-misted, a dark
 * Prussian stripe between the sea and the mountains; the mist now always reaches the sea's edge fully and climbs
 * over the crest's whole relief above it.
 */
export const SHAKKEI_SEA_EDGE_M = 3600 * 1.05;
/**
 * P1-07 tier detail (uWbDetail: 0 Low, 0.5 Medium, 1 High): the crags scale with it (Low keeps the smooth ridges), and
 * below LOW_RANGES_DETAIL the dome prints only the far and the near range (a crisp two-plane Low print).
 */
export const LOW_RANGES_DETAIL = 0.25;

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

/** Mean of 1 − |sin|: the crag noise is centred on it, so the crags notch as much as they rise. */
export const CRAG_MEAN = 1 - 2 / Math.PI;
/**
 * P1-07 ridged crags in azimuth: 1 − |sin| harmonics (sharp spires, rounded cols; integer harmonics, so seamless),
 * zero-mean, within [−CRAG_MEAN, 1 − CRAG_MEAN]. CPU mirror of the shader's crag().
 */
export function cragNoise(az: number, seed: number): number {
  const r = (k: number, s: number) => 1 - Math.abs(Math.sin(k * az + s));
  return 0.55 * r(5, seed) + 0.3 * r(11, 1.3 * seed) + 0.15 * r(23, 2.1 * seed) - CRAG_MEAN;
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

/** A range crest's projected relief (rad) above the common apparent sea edge, for its top over its own foot. */
export function rangeRelief(i: number, top: number, camY: number): number {
  return top - (rangeFootDepression(i, camY) - camY / SHAKKEI_SEA_EDGE_M);
}

/**
 * CPU mirror of a range's valley mist (0..1 weight of the One Horizon haze over its pigment) at elevation `el` (rad,
 * true horizon) for its crest `top` (over its own foot) and camera height `camY`: 1 at and under the common apparent
 * sea edge, easing to 0 at `mist` of the crest's relief above it (never over less than the range's `fade`).
 */
export function rangeValleyMist(i: number, el: number, top: number, camY: number): number {
  const w = WASHES[i]!, elE = el + camY / SHAKKEI_SEA_EDGE_M;
  const v = 1 - glslSmooth(0, Math.max(rangeRelief(i, top, camY) * w.mist, w.fade), elE);
  return v * (0.55 + 0.45 * v);
}

/** CPU mirror of a near layer's relief taper (its alpha share, 0..1): a crest barely over the sea edge prints as air. */
export function rangeReliefTaper(i: number, top: number, camY: number): number {
  const w = WASHES[i]!;
  return w.taper > 0 ? glslSmooth(0, w.taper, rangeRelief(i, top, camY)) : 1;
}

/**
 * Silhouette top (rad above the range's own horizon) of wash `i` at world azimuth `az`, for a camera at (x, z) and a
 * tier detail (uWbDetail; 1 = High, the tallest crags): the CPU mirror of the dome's ranges (parallax shift, crags,
 * azimuth envelope, the twin peak on the far range only).
 */
export function rangeTop(i: number, az: number, camX = 0, camZ = 0, saddleAz = 0, detail = 1): number {
  const w = WASHES[i]!;
  const shift = (camX * Math.cos(az) + camZ * Math.sin(az)) / w.dist;
  const a = az + shift, seed = i * 2.7 + 1;
  let top = (w.h + w.amp * (ridgeNoise(a, seed) + w.crag * detail * cragNoise(a, seed))) * ridgeEnvelope(a, saddleAz);
  if (i === 0) {
    const a = Math.atan2(Math.sin(az + shift - saddleAz), Math.cos(az + shift - saddleAz));
    top = Math.max(top, twinPeakProfile(a) + 0.0016 * ridgeNoise(a * 9, 2.3));
  }
  return top;
}

// ------------------------------------------------------------------------------------------------ sun, moon, birds

/**
 * The rayless graded apricot-gold sun disc, centre → rim (sRGB). Every stop stays outside the One Scarlet band and inside
 * the One Warm-Hue rule (H >= 36°: the old #f0b78a / #f0a878 edge and rim sat at 26.5° / 24° with S 0.77 / 0.8).
 */
export const SUN_DISC_RAMP = { highlight: "#fce2b8", core: "#f7dcb0", edge: "#e1bd86", rim: "#dbba84" } as const;
/** Sun disc angular radius (rad). */
export const SUN_RADIUS = 0.028;
/** The hero moon: 2.2× the former 0.02 rad disc, with a shin-hanga celadon-ivory aureole. */
export const MOON_SCALE = 2.2;
export const MOON_RADIUS = 0.02 * MOON_SCALE;
export const MOON_AUREOLE = "#cfe3d2";
/** The moon's lit pigment (sRGB): its hue only; its value is held on the moon rung. */
export const MOON_TINT = "#f3ead2";
/**
 * P1-11 Law 4 celestial rungs, × the finished beacon B (woodblockGlobals.uWbLadderRef): the lit moon face never prints
 * brighter than 0.55 B (it was 1.09 B: brighter than the Pharos), every star at most 0.20 B, so the beacon, the
 * selected ship and then the moon lead the night. The dome writes pigment ÷ uWbExposure and the composite multiplies
 * by the same exposure before the softclip (1:1 below its knee), so the pigment IS the finished display-linear value.
 */
export const MOON_LIT_RUNG = 0.55;
/**
 * The moon shader's own ceiling (× uWbLadderRef): MOON_LIT_RUNG less ~0.04 B (0.034 Y) of headroom for the post-FXAA
 * washi tooth (≤ +5 %) and the ±1/255 dither, which lifted the old 0.55 B cap to a finished 0.4703 Y (> 0.4675 =
 * 0.55 B) in the Waterline night. The finished pixel after the paper stays strictly under the 0.55 B rung.
 */
export const MOON_SHADER_CAP = 0.51;
export const STAR_RUNG = 0.2;
/**
 * The dark limb: the sky and aureole behind the disc (minus the stars it occludes) × EARTHSHINE.keep, plus a faint
 * indigo earthshine (strongest on a thin crescent), never the opaque grey disc the old `+ 0.028 × moon` printed.
 */
export const EARTHSHINE = { tint: "#2a3a5e", keep: 0.97, base: 0.006, crescent: 0.012 } as const;
/**
 * Phase 3 retired the dome's painted horizon seabirds: the life layer's Gulls draw owns the sky's one bird budget
 * (<= 6 at once, the geese included), so the dome adds none on any tier.
 */
export const SEABIRDS = { count: 0 } as const;

const LUMA_REC709 = [0.2126, 0.7152, 0.0722] as const;
/** Linear luminance of an sRGB hex. */
export function lumaOf(hex: string): number {
  const c = linearOf(hex);
  return LUMA_REC709[0] * c[0] + LUMA_REC709[1] * c[1] + LUMA_REC709[2] * c[2];
}
/**
 * CPU mirror of the dome's moon rung: the finished display-linear luminance of the brightest lit-moon pixel (maria
 * and limb both peak at 1) for a ladder reference (uWbLadderRef), before the washi (held at MOON_SHADER_CAP, under the
 * MOON_LIT_RUNG ladder rung by the paper's headroom).
 */
export function moonLitPeakY(ladderRef: number): number {
  const y = lumaOf(MOON_TINT);
  return y * Math.min(1, (MOON_SHADER_CAP * ladderRef) / y);
}

// ------------------------------------------------------------------------------------------------ clouds

/**
 * P1-08 the two sculpted *kumogata* planes: `cells` banks round the circle (an integer, so the wrap at ±π is seamless),
 * flat-shelf lip elevation `base` (+ up to `baseVar`), the bank's half-width as a share of its cell (`span`), its
 * width ÷ height (`aspect`, before the season's area-kept stretch), drift gain, and presence on a calm day / at full
 * cover (fraction of cells holding a bank). Each bank is a flat-bottomed Edo cloud scroll (KUMOGATA): 3–5 crown lobes
 * whose heights swell toward an off-centre crown and ease down to low, long, flattened end shoulders, overlapping and
 * joined by a smooth union (no cusp, no normal snap at a join) and cut by one flat underside shelf, ~6.5:1 / ~7:1 wide,
 * never the old ~17.5:1 surfboard nor a row of equal half-disc igloos. P1 remediation: the mid plane (17 smaller banks,
 * shelf 0.020–0.026 rad) holds its whole sculpted silhouette, even as the summer's taller cumulus (stretch 0.85), under
 * the top of the Heart / Passage sky slice (~0.061 rad: MID_CLOUD_TOP), where the old 11-cell banks (crowns to 0.11 rad)
 * printed as cropped trapezoids. The high scrolls print on High only (uWbDetail > CLOUD_HIGH_DETAIL); Medium and Low
 * keep the one mid plane.
 */
export const CLOUD_LAYERS = [
  { name: "high kumogata scrolls", cells: 14, base: 0.1, baseVar: 0.3, span: 0.25, aspect: 7, drift: 0.55, calm: 0.55, full: 0.88 },
  { name: "mid kumogata banks", cells: 17, base: 0.02, baseVar: 0.006, span: 0.2, aspect: 6.5, drift: 1, calm: 0.45, full: 0.92 },
] as const;
/** The Heart / Passage sky slice's top (rad above the horizon): every mid bank's crown, summer included, sits under it. */
export const MID_CLOUD_TOP = 0.058;
/**
 * The Edo *kumogata* scroll's sculpture (shares of the bank): lobe half-width as a share of the lobe spacing (`lobeW`),
 * the crown envelope's fall toward the ends (`envK`: 1 − envK·d² over the bank, d from the off-centre crown, which is
 * displaced by up to ±`skew`/2, normalised on each side so both shoulders fall to the same low floor: an asymmetric
 * scroll, a steeper side and a longer side, never one shoulder raised to the crown), the end shoulders' height floor (`top0` of the crown), the lobes' vertical radius as a
 * share of their top (`ryF`, deepening by `ryEnd` at the ends so a shoulder meets the shelf at a shallow taper), the
 * end shoulders' extra width (`endW`: longer, flatter), and the smooth union's width (`blend` × the crown height).
 */
export const KUMOGATA = { lobeW: 0.62, envK: 0.45, top0: 0.5, ryF: 0.85, ryEnd: 0.5, endW: 0.6, blend: 0.1, skew: 0.5 } as const;
/** uWbDetail above which the high scrolls (and the mackerel scales, the interior lobe keylines) print: High only. */
export const CLOUD_HIGH_DETAIL = 0.75;
/** The most crown lobes a bank holds (3 + a hashed 0..2). */
export const CLOUD_LOBES = 5;
/** A cloud eases in over this share of presence as cover rises (never a whole cloud switched on in one frame). */
export const CLOUD_EASE = 0.14;
/** Night cloud opacity: soft indigo-silver mist veils, never dark scratches. */
export const CLOUD_NIGHT_ALPHA = 0.35;
/** Cloud pigments (sRGB): cream-ivory crowns by day, indigo-silver veils by night. */
export const CLOUD_TONES = { ivory: "#f6ecd6", nightSilver: "#b8c9e8" } as const;
/** Autumn *urokogumo*: mackerel scales round the circle (an integer: seamless) and their rows' height ratio. */
export const MACKEREL = { cells: 220, rows: 1.7, radius: 0.34 } as const;

/** Cloud cell (0..cells-1) and position across it (0..1) at world azimuth `az`: seamless round the circle. */
export function cloudCell(az: number, drift: number, cells: number): { cell: number; u: number } {
  const x = ((az + drift) * cells) / (2 * Math.PI);
  const fl = Math.floor(x);
  return { cell: ((fl % cells) + cells) % cells, u: x - fl };
}

/** One crown lobe: centre (x, y above the shelf), vertical radius r, horizontal flattening fx (rx = r·fx), union width k. */
export interface KumogataLobe { x: number; y: number; r: number; fx: number; k: number }

/**
 * A bank's crown lobes at the season-neutral shape (centre x across the cell from its middle, centre y above the
 * shelf, vertical radius, flattening; all rad) for a layer, the cell's hashes `j` (0..1: x, y lobe jitter and crown
 * offset, z lobe count) and the presence ease `fade` (0..1: a bank swells from a small wisp). CPU mirror of the
 * shader's lobe loop; the season stretch is applied by kumogataSdf.
 */
export function kumogataLobes(layer: number, j: { x: number; y: number; z: number }, fade = 1): KumogataLobe[] {
  const l = CLOUD_LAYERS[layer]!, K = KUMOGATA;
  const cellRad = (2 * Math.PI) / l.cells;
  const W = l.span * cellRad * (0.55 + 0.45 * fade);
  const H = (2 * W) / l.aspect;
  const n = 3 + Math.floor(j.z * 2.999);
  const s = (2 * W) / (n - 1 + 2 * K.lobeW * (1 + K.endW * K.envK));
  const rxEnd = K.lobeW * s * (1 + K.endW * K.envK);
  const u0 = (j.y - 0.5) * K.skew;
  const fract = (v: number) => v - Math.floor(v);
  const lobes: KumogataLobe[] = [];
  for (let k = 0; k < n; k++) {
    const u = (2 * k) / (n - 1) - 1;
    const d = (u - u0) / (1 - u0 * Math.sign(u - u0));
    const env = 1 - K.envK * d * d;
    const top = H * (K.top0 + (1 - K.top0) * env) * (0.92 + 0.16 * fract(j.x * (k + 1) * 7.31 + j.y * 3.17));
    const ry = top * (K.ryF + (K.ryEnd * (1 - env)) / K.envK);
    const rx = K.lobeW * s * (1 + K.endW * (1 - env));
    lobes.push({ x: u * (W - rxEnd) + (fract(j.y * (k + 2) * 5.17) - 0.5) * 0.25 * s, y: top - ry, r: ry, fx: rx / ry, k: K.blend * H });
  }
  return lobes;
}

/**
 * Signed distance (rad; > 0 inside) of a point (x across the bank's middle, y above its shelf) to a bank's outline,
 * under the season `stretch` s: the neutral bank read at (x ÷ s, y × s), so it is s wider and s lower with its area
 * kept exactly; each elliptical lobe's distance is divided by its gradient (the stretch and its flattening), so the
 * edge stays one true pixel, and the lobes join in a smooth union (log-sum-exp over k), never a cusp.
 */
export function kumogataSdf(x: number, y: number, lobes: readonly KumogataLobe[], stretch = 1): number {
  const qx = x / stretch, qy = y * stretch;
  let eMax = -1e4, sw = 0;
  const k = lobes[0]?.k ?? 1;
  for (const l of lobes) {
    const sx = (qx - l.x) / l.fx, sy = qy - l.y, dl = Math.max(Math.hypot(sx, sy), 1e-9);
    const e = (l.r - dl) / Math.hypot(sx / dl / (l.fx * stretch), (sy / dl) * stretch);
    const m2 = Math.max(eMax, e);
    sw = sw * Math.exp((eMax - m2) / k) + Math.exp((e - m2) / k);
    eMax = m2;
  }
  return Math.min(eMax + k * Math.log(Math.max(sw, 1e-30)), y);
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
 * (px), brightness and pigment (sRGB). Sparse cream-gold firsts, crisp silver-white seconds, fine blue-silver dust
 * (High only). P1-11: each star's point sits on the sky shell, so a lit cell always shows its star (the old 3D point
 * printed ~1 in 7); the shares are thinned to keep the sky as quiet as before.
 */
export const STAR_LAYERS = [
  { scale: 38, share: 0.03, sizePx: 1.55, gain: 1.0, tint: "#ffe6b0" },
  { scale: 92, share: 0.028, sizePx: 1.1, gain: 0.62, tint: "#e8eef6" },
  { scale: 210, share: 0.02, sizePx: 0.8, gain: 0.3, tint: "#b8c9e8" },
] as const;
/** Brightest first-magnitude star before the rung (its pigment × gain): the dome scales every star by rung ÷ this. */
export const STAR_PEAK = lumaOf(STAR_LAYERS[0].tint) * STAR_LAYERS[0].gain;
/**
 * P1-11 High-only celestial extras (world-fixed, deg: azimuth east of north, elevation): *Subaru* (the Pleiades, 2.2×
 * like the hero moon, NW over the Waterline's left sky) and Canopus, low in the south as Alexandria saw it (~6° at
 * its culmination: Posidonius measured the Earth by it). Gains are shares of the first-magnitude peak; never
 * constellation lines, never meteors.
 */
export const SUBARU = {
  azDeg: -38, elDeg: 17, scale: 2.2, sizePx: 1.15, tint: "#dfe8f4",
  // Alcyone, Atlas, Electra, Maia, Merope, Taygeta, Pleione: (east, north) arcmin from Alcyone, and the rung share
  stars: [[0, 0, 0.8], [22.8, -3, 0.6], [-35.8, 1, 0.6], [-22.8, 16, 0.55], [-16, -9, 0.5], [-31.3, 22, 0.45], [23.3, 9, 0.35]],
} as const;
export const CANOPUS = { azDeg: 180, elDeg: 6, sizePx: 1.6, gain: 0.9, tint: "#f6eedc" } as const;
/** The Milky Way's faint silver core lane over the indigo band (High only), and its gain. */
export const MILKY_SILVER = { tint: "#d4dcea", gain: 0.012 } as const;
/**
 * Night sky lift: the velvet Prussian-indigo zenith floor and the celadon-indigo horizon mist (sRGB). P1-07: the mist
 * is a soft indigo-celadon close to the night horizon (#1b3f66), no longer the cyan-teal #3e7a86 that re-lit the
 * retired #2175a1 bar.
 */
export const NIGHT_SKY = { velvet: "#0d1d44", mist: "#2f5878" } as const;
/** The night horizon mist in linear light (the fragment's WB_SKY_MIST), for the CPU horizon-haze mirror. */
const SKY_MIST_LINEAR = new THREE.Color().setRGB(...linearOf(NIGHT_SKY.mist));
/** GLSL smoothstep(e0, e1, x) (argument order as in the shaders). */
const glslSmooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/**
 * P1-09 falling snow (uSnow, the weather's W.uPrecip.y) never draws rain or wet-rain shading: it takes the rain's share
 * away (rain ← rain × (1 − snowK)) and greys the sky toward a quiet cool pearl *yukizora* (desaturated `keep`, cool
 * `tint`, up to `mix` of the way).
 */
export const YUKIZORA = { snow: [0.02, 0.35], keep: 0.4, mix: 0.45, tint: [0.97, 1.0, 1.05] } as const;
/** CPU mirror of the dome's snow share (0..1) from the snow intensity. */
export function snowSkyK(snow: number): number { return glslSmooth(YUKIZORA.snow[0], YUKIZORA.snow[1], snow); }

/**
 * W01 / W09 world-locked weather on the dome: a ray's point under the cloud base (`baseM` above the sea, at most
 * `reachM` away) carries the front's side and the squall's cell. The front's line runs along the wind from
 * -`lineK` × reachM (the upwind horizon, progress 0) to +`lineK` × reachM (downwind, progress 1), feathered over
 * `featherM` (+ 4 % of the range); both fade back to the global storm below `horizonEl` rad, so the horizon pigment
 * (One Horizon, horizonHaze) never reads them. The squall's sky cell is `squallM` across.
 */
export const SKY_FRONT = { baseM: 1500, reachM: 20000, lineK: 1.15, featherM: 400, horizonEl: 0.012, squallM: 420 } as const;
/** The front's line (m along its travel) at a sweep progress 0..1. */
export function skyFrontLine(progress: number): number {
  const reach = SKY_FRONT.lineK * SKY_FRONT.reachM;
  return -reach + 2 * reach * Math.min(1, Math.max(0, progress));
}
/**
 * CPU twin of the dome's front (WOODBLOCK_SKY_FRAG): how far a world direction, seen from `cam`, still shows the old sky
 * (1 ahead of the line, 0 behind it, in the weather the front brings). `windX`, `windZ`: its unit travel.
 */
export function skyFrontAhead(dir: THREE.Vector3, cam: THREE.Vector3, windX: number, windZ: number, progress: number): number {
  const el = Math.asin(Math.min(1, Math.max(-1, dir.y))), h = Math.max(Math.hypot(dir.x, dir.z), 1e-4);
  const reach = Math.min(Math.max(SKY_FRONT.baseM - cam.y, 50) / Math.max(Math.tan(Math.max(el, 1e-3)), 1e-3), SKY_FRONT.reachM);
  const px = (dir.x / h) * reach, pz = (dir.z / h) * reach, w = SKY_FRONT.featherM + 0.04 * Math.hypot(px, pz);
  return THREE.MathUtils.smoothstep((cam.x + px) * windX + (cam.z + pz) * windZ - skyFrontLine(progress), -w, w);
}
/**
 * E22 the anti-solar twilight arch (M+ and the twilight extra; Low publishes none): the Earth's shadow, a Prussian
 * bokashi under its top (twilightWindow's band deg × `scale`, rising as the sun sinks), at `shadowValue` of the sky's
 * own value, and the Belt of Venus above it to `belt` × that top, in dawn's rose-pearl at the sky's own value. Both
 * value-relative (never brighter), weighted by the anti-solar bearing, 0 at the horizon (pinned under `pinEl` rad):
 * never meteors, never constellation lines.
 */
export const TWILIGHT_ARCH = { scale: 2.5, pinEl: 0.006, belt: 3.0, shadowValue: 0.82, shadowMix: 0.55, beltMix: 0.4, earthShadow: "#3b4a78", rose: DAWN_HORIZON_ROSE } as const;
/**
 * The PSI beam on the storm deck (Alert+ nights only: the storm share `storm`): where the turning beam meets the deck's
 * underside (`baseM` above the sea, within `reachM`) it lifts the cloud in two flat carved tones (the lamp's value,
 * never its hue: an ivory-silver), held under the decorative-lantern rung × the finished beacon (Law 4). It turns with
 * the beam and holds with it under reduced motion.
 */
export const BEAM_DECK = { storm: [0.45, 0.65] as const, baseM: 700, reachM: 6000, gain: 0.06, tint: "#e6e2d4", rung: NIGHT_LUMINANCE_LADDER.decorativeLanternMax } as const;

/** Every decorative sky pigment (for the One Scarlet firewall tests). */
export const SKY_DECORATIVE_HEXES: readonly string[] = [
  ...Object.values(SUN_DISC_RAMP), MOON_AUREOLE, MOON_TINT, EARTHSHINE.tint, ...Object.values(CLOUD_TONES), ...STAR_LAYERS.map((l) => l.tint),
  SUBARU.tint, CANOPUS.tint, MILKY_SILVER.tint, ...Object.values(NIGHT_SKY), ...WASHES.map((w) => w.tint),
  TWILIGHT_ARCH.earthShadow, TWILIGHT_ARCH.rose, BEAM_DECK.tint,
];

/**
 * Storm decks: lower-lip elevation (rad above the painted horizon) of the four tiers, bottom to top. The first deck
 * descends into the mountain-mist band, so the storm sky meets the sea without a pale stripe between them.
 */
export const STORM_TIERS = [0.016, 0.058, 0.104, 0.17] as const;
/**
 * The luminous breaks under each storm deck's lip open where cos(3 (1 + i) a + φ) passes through this feathered window
 * (whole harmonics: seamless round the circle; open ~60 % of the azimuth, as the retired fract() ≥ 0.38 gate was, but
 * eased over ~0.04–0.07 rad at both ends instead of toggled in one pixel). CPU mirror: stormBreak().
 */
export const STORM_BREAK = { open: [-0.55, -0.15] } as const;
/** CPU mirror of the storm break's azimuth window for deck `i` at azimuth `a` (rad, drift included). */
export function stormBreak(i: number, a: number): number {
  return glslSmooth(STORM_BREAK.open[0], STORM_BREAK.open[1], Math.cos(a * 3 * (1 + i) + i * 2.3248));
}
/** Heavy storm (DEWS WARNING+ deck): above this grade the mist horizon deepens toward the slate. */
export const STORM_HEAVY = 0.65;
/** How far the mist horizon deepens toward the slate under a full heavy storm. */
export const STORM_MIST_SLATE = 0.42;
/**
 * P1-09 the sky's rain: soft *murasame* curtains hanging from the decks show above this RAIN share only (never the
 * storm grade, so a snow storm draws none). The old periodic comb-teeth needles are retired: the drops themselves are
 * the weather's full-height Hiroshige rain sheets (weather/precip.ts). `cells` curtains round the circle (an integer:
 * seamless), leaning `slant` rad of azimuth per rad of elevation, reaching `top` rad above the horizon at `gain`.
 */
export const RAIN_NEEDLES = { rain: 0.15 } as const;
export const RAIN_CURTAINS = { cells: 60, slant: 0.12, top: 0.3, gain: 0.45 } as const;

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

/** World directions of the Subaru members (arcmin east / north of Alcyone × SUBARU.scale): the shader's const table. */
export function subaruDirs(): THREE.Vector3[] {
  const az0 = SUBARU.azDeg * D2R_SKY, el0 = SUBARU.elDeg * D2R_SKY;
  return SUBARU.stars.map(([e, n]) => skyDir(az0 + ((e / 60) * SUBARU.scale * D2R_SKY) / Math.cos(el0), el0 + (n / 60) * SUBARU.scale * D2R_SKY));
}
/** Canopus's world direction (low in the south). */
export function canopusDir(): THREE.Vector3 { return skyDir(CANOPUS.azDeg * D2R_SKY, CANOPUS.elDeg * D2R_SKY); }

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
  // fine star dust thickening in the band's core (world-locked cells, one crisp point each); the pixel footprint's
  // fwidth is hoisted above the per-cell branch (uniform control flow: every derivative defined across the 2×2 quad)
  vec3 q = dir * 300.0, cell = floor(q);
  float px = length(fwidth(q)) + 1e-4;
  float h = wbBandHash(cell);
  if (b.y > 0.02 && h > 0.988 - 0.05 * b.y) {
    vec3 sp = cell + 0.2 + 0.6 * vec3(wbBandHash(cell + 3.1), wbBandHash(cell + 8.4), wbBandHash(cell + 5.5));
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
