/**
 * The woodblock sky dome's CPU side (woodblock-sky.ts prints it): the palettes, tables and rungs its GLSL interpolates,
 * and the CPU mirrors of its ranges, clouds, moon, storm decks, front and star band. No shader text lives here.
 */
import * as THREE from "three";
import { DAWN_HORIZON_ROSE, NIGHT_LUMINANCE_LADDER, PEG_CLOTH_PALETTE } from "../world/woodblock-palette";
import { linearOf } from "../world/shaders/woodblock";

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

/** Rec. 709 luminance weights (linear light). */
export const LUMA_REC709 = [0.2126, 0.7152, 0.0722] as const;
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
/** GLSL smoothstep(e0, e1, x) (argument order as in the shaders). */
export const glslSmooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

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
/** World directions of the Subaru members (arcmin east / north of Alcyone × SUBARU.scale): the shader's const table. */
export function subaruDirs(): THREE.Vector3[] {
  const az0 = SUBARU.azDeg * D2R_SKY, el0 = SUBARU.elDeg * D2R_SKY;
  return SUBARU.stars.map(([e, n]) => skyDir(az0 + ((e / 60) * SUBARU.scale * D2R_SKY) / Math.cos(el0), el0 + (n / 60) * SUBARU.scale * D2R_SKY));
}
/** Canopus's world direction (low in the south). */
export function canopusDir(): THREE.Vector3 { return skyDir(CANOPUS.azDeg * D2R_SKY, CANOPUS.elDeg * D2R_SKY); }
