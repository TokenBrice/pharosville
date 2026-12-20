import { LAMP_WAVE_GLSL } from "../../lights/lamp-wave";
import { MAX_NIGHT_GLINTS } from "../../lights/dyn-pool";
import { SPOKES_GLSL } from "../../beam/spokes";
import { CLOUD_SHADOW_GLSL } from "../../sky/cloud-shadow";
import { GUST_GLSL } from "../../weather/gust";
import { SWASH_GLSL } from "../../world/runup";
import { SUN_SHADOW_GLSL } from "../../world/sun-shadow";
import { SEA_HELIO_GLSL } from "../sea-helio";
import { WB_WAKE_INK, WB_WAKE_INK_GLSL } from "../wake";
import { SWELL_DIR, swellPhase, WAVES, wavesGLSL } from "../waves";
import { linearOf, WB_INK_GLSL, WB_TONE_GLSL } from "../../world/shaders/woodblock";
import { DEWS_AIZURI_SAT, NIGHT_LUMINANCE_LADDER } from "../../world/woodblock-palette";

/** Suhama ring distances from the coast (m, within the SDF's ±64 m coast range): three razor-fine woodcut contours. */
export const SUHAMA_RINGS_M = [4, 13, 26] as const;
/** Suhama line weight per ring (outer rings fainter) and the feathered jade bokashi each casts seaward. */
export const SUHAMA_WEIGHTS = [0.9, 0.62, 0.4] as const;
/** How far the suhama rings fade round thin finger piers (1 = gone). */
export const SUHAMA_PIER_HUSH = 0.8;
/** Thin-land probe (m): land a step this far across from its nearest shore is a finger pier, not an island. */
export const SUHAMA_THIN_LAND_M = 7;
/**
 * Atlas calligraphic sea-stream contours: past the three razor suhama rings, three more nested wave-stream lines (m
 * from the coast, inside the SDF's 64 m range) — six continuous contours in all, jade and parchment-cream in turn —
 * whose brush pressure swells and thins along static world-anchored strokes. They merge along the channels between
 * islands and part at every harbour mouth (the static fairway map). Law 2: no clock, no direction, ever.
 */
export const SEA_STREAM_CONTOURS_M = [37, 47, 56] as const;
export const SEA_STREAM_WEIGHTS = [0.5, 0.4, 0.3] as const;
/** Harbour-mouth opening: the stream contours part within this distance (m) of a fairway axis. */
export const SEA_STREAM_MOUTH_M = 20;

/**
 * The woodblock sea's four mineral pigment bands (sRGB), offshore to shore, driven by bathymetry and the coast SDF:
 * deep Prussian ultramarine, rich Hiroshige teal, luminous coastal jade, warm sunlit turquoise shallows. Night grades
 * them into velvet indigo-teal (offshore … coast) and a DEWS / storm sea into aizuri slate.
 */
export const WB_SEA_BANDS = { deep: "#093654", teal: "#126378", jade: "#25969c", shallows: "#5cbfae" } as const;
export const WB_SEA_NIGHT = { deep: "#06182c", coast: "#0b2e3b" } as const;
export const WB_SEA_STORM = "#2a4452";
/** Band edges on the shore weight (0 offshore … 1 at the waterline): teal, jade, shallows. */
export const WB_SEA_BAND_EDGES = [0.28, 0.58, 0.84] as const;
/**
 * The shore weight's shelf: bathymetry, coast-distance and shallow-stone shares (they sum to 1, so the weight never
 * saturates into a neon halo) and the reach (m) over which each fades — a coastal gradation, not an over-wide glow.
 */
export const WB_SHORE_WEIGHTS = { depth: 0.45, coast: 0.35, shallow: 0.2 } as const;
export const WB_SHORE_REACH_M = { depth: 22, coast: 34 } as const;
/**
 * Wave 3B: midday sun-glint damping in shallow sheltered water (woodblock sea only). Where the coastal pigment weight
 * wbShore runs high (Wreck Cove, the sheltered shallows) the wbRibbons glint column loses up to `damp` of its contrast
 * under a high sun (sunY `sunLo`..`sunHi`), so half-submerged wrecks and ribs stay crystal clear; open water keeps its
 * full wave sparkle and the low-sun gold path is untouched.
 */
export const WB_COVE_GLINT = { damp: 0.7, shoreLo: 0.6, shoreHi: 0.88, sunLo: 0.3, sunHi: 0.6 } as const;
/**
 * Heptastadion bridge piers (bridge frame, m): each pier standing just outside a springing is a cutwater hexagon,
 * covered by a capsule centred this far outside the span, its axis across the bridge (±halfSpan) and this radius.
 * The piers are land in the coast SDF (contact foam and the PSI mask keep that); the shallow-water pigment ignores
 * them, so no turquoise bullseye rings the Passage.
 */
export const ARCH_PIER = { offset: 5, halfSpan: 8.5, radius: 5 } as const;
/**
 * Calligraphic swell strokes: two world-anchored octaves of tapered carved wave planes laid across the main swell
 * (spacing in m along it), each a dark leading trough cut under a paper-lit lip with quiet breathing intervals. A
 * stroke retires once its period nears STROKE_RETIRE_PX screen pixels, long before it could alias.
 */
export const WB_SWELL_STROKES_M = [11, 29] as const;
export const WB_STROKE_RETIRE_PX = 6;
/**
 * P1-15 broken swells: each stroke octave runs at its own cross-angle off the main swell (rad), both octaves' rows are
 * domain-warped sideways (m: a slow sine plus the coarse noise field) and the dashes are short and chisel-slanted, so
 * the gouges never comb into parallel rails. On High only (uWbDetail, a uniform weight) the rows refract round the
 * shallows: up to WB_SWELL_REFRACT_M of phase lag fading out over WB_SWELL_REFRACT_REACH_M of coast distance.
 */
export const WB_SWELL_CROSS_RAD = [0.21, -0.14] as const;
export const WB_SWELL_WARP_M = { sine: 6, noise: 14 } as const;
export const WB_SWELL_REFRACT_M = 18;
export const WB_SWELL_REFRACT_REACH_M = 36;
/**
 * Quiet *ma*: whole patches of water carry no gouge at all wherever the coarse field's G channel (pfbm base 8) runs
 * under the threshold, from `calm` at a flat sea to `rough` at sea state 3 (± `soft`). >= 35% of the Heart's water
 * stays open at every sea state; nothing reads the season (stroke density is never cut in winter).
 */
export const WB_SWELL_MA = { calm: 0.49, rough: 0.475, soft: 0.04 } as const;
/**
 * Quiet *ma* far out on a calm sea (a Hiroshige bokashi): past `near` m from the camera the gouge strokes' contrast
 * fades smoothly, by `hush` at `far` m and beyond, so the distant calm sea lies broad and serene. Only on a calm sea
 * (uSea.x under `calmAmp[0]`, gone by `calmAmp[1]`: sea states 2 and 3 keep every stroke) and never under a storm;
 * the near and middle sea keep their strokes, and nothing reads the season (no winter thinning: data honesty).
 */
export const WB_SWELL_FAR_MA = { near: 320, far: 650, hush: 0.85, calmAmp: [0.24, 0.5] as const } as const;
/**
 * Dusk *ma* (P2-v2 real-GPU: the fitted dusk Heart held 28.3 % quiet tiles to noon's 34.5 % and the 35 % aim): under a
 * low sun (the dusk gold's own `1 - smoothstep(0.10, 0.36, sunY)`, by day only) on a calm sea, the mid/far gouges'
 * contrast softens by up to `hush` and the calm glint column by up to `glint`, from `near` m out to `far` m. The near
 * sea, the gold path and sea states 2+ / storms keep every stroke; nothing reads the season.
 */
export const WB_DUSK_MA = { near: 200, far: 480, hush: 0.4, glint: 0.35 } as const;
/**
 * p3 dusk *ma* (the fitted calm dusk Heart still under the 35 % quiet-tile aim): on a calm sea the low sun's gold path
 * keeps its luminous core (|side| <= `core` × half-width, full strength) and draws its outer shoulders in by up to
 * `shoulder` of the half-width. The moon path, sea states 2+ and storms keep the full path; swell and season untouched.
 */
export const WB_DUSK_GOLD = { core: 0.35, shoulder: 0.2 } as const;
/** CPU twin of the gold path's lateral profile (0 … 1) at |side| for a half-width, sea amplitude, storm and moon share. */
export function duskGoldPath(side: number, halfW: number, seaAmp: number, storm = 0, moon = 0): number {
  const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const F = WB_SWELL_FAR_MA, cl = (v: number) => Math.min(1, Math.max(0, v));
  const calm = (1 - ss(F.calmAmp[0], F.calmAmp[1], seaAmp)) * (1 - cl(storm)) * (1 - cl(moon));
  return 1 - ss(halfW * WB_DUSK_GOLD.core, halfW * (1 - WB_DUSK_GOLD.shoulder * calm), Math.abs(side));
}
/** CPU twin of the dusk hush weight (0 … 1): low sun × day × calm sea × no storm × mid/far distance. */
export function duskMaWeight(d: number, seaAmp: number, sunY: number, night: number, storm = 0): number {
  const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const F = WB_SWELL_FAR_MA, cl = (v: number) => Math.min(1, Math.max(0, v));
  return (1 - ss(0.10, 0.36, sunY)) * (1 - cl(night)) * (1 - ss(F.calmAmp[0], F.calmAmp[1], seaAmp)) * (1 - cl(storm)) * ss(WB_DUSK_MA.near, WB_DUSK_MA.far, d);
}
/** CPU twin of the far calm hush: the stroke-contrast multiplier at distance d (m), sea amplitude and storm share. */
export function swellFarHush(d: number, seaAmp: number, storm = 0): number {
  const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const F = WB_SWELL_FAR_MA, calm = (1 - ss(F.calmAmp[0], F.calmAmp[1], seaAmp)) * (1 - Math.min(1, Math.max(0, storm)));
  return 1 - F.hush * calm * ss(F.near, F.far, d);
}
/**
 * P1-15 calligraphic storm crests (woodblock only; they replace the un-exposed legacy caps). On every crest of the one
 * crest clock, cells WB_CREST_CELL_M long across the swell may each carry one lipped cream spine (half-width
 * WB_CREST_SPINE_M at its belly, spanning WB_CREST_LEN of the cell) over a dark Prussian lee trough
 * (WB_CREST_TROUGH_M). Zoomed in past the Heart (the rig's distance, uWbRigDist, under WB_CREST_CLAW_M: never at
 * the Heart's 410 m) on High only, at most two subtle curled claws fall from a lip. A spine finishes at most WB_CREST_DAY_CAP by day and
 * WB_CREST_NIGHT_CAP × uWbLadderRef by night (display-linear Y).
 */
export const WB_CREST_CELL_M = 24;
export const WB_CREST_LEN = 0.78;
export const WB_CREST_SPINE_M = 0.9;
export const WB_CREST_TROUGH_M = 2.2;
export const WB_CREST_CLAW_M = 260;
export const WB_CREST_CLAWS = 2;
export const WB_CREST_DAY_CAP = 0.7;
export const WB_CREST_NIGHT_CAP = 0.08;
export const WB_CREST_NIGHT = "#7d99a8";
/**
 * Live-crest share: per unit of uSea.x past the flat sea, at most `max`. The broad cream breakers are the realized-
 * depeg swell's own mark (the sea-state reading); the weather's storm prints its own fine wind-torn chop instead.
 */
export const WB_CREST_DENSITY = { flat: 0.1, perAmp: 0.6, max: 0.55 } as const;
/**
 * CPU twin of the shader's live-crest share: strictly rising with the sea state's amplitude (uSea.x: the realized-
 * depeg sea-state step), never with the storm or the season, and 0 while the reading is unknown or withheld
 * (`known` = uWbSeaKnown: no analytical swell accent then). Reduced motion freezes uTime, so the crests hold still.
 */
export function crestDensity(seaAmp: number, known = 1): number {
  const d = WB_CREST_DENSITY;
  return Math.min(d.max, Math.max(0, seaAmp - d.flat) * d.perAmp) * (known > 0.5 ? 1 : 0);
}
/**
 * Storm chop (woodblock only): fine wind-torn indigo strokes laid along the wind, `cellM` m long by `rowM` m apart,
 * printed by the DEWS storm and the wind (uWeatherSea.y) and roughened inside the gusts' cat's-paws; never by the
 * sea-state reading. At most `max` of the ink's weight; reduced motion freezes uTime and the gust, so it holds still.
 */
export const WB_STORM_CHOP = { cellM: 7, rowM: 1.6, drift: 0.9, max: 0.42 } as const;
/** CPU twin of the chop weight: the storm share (wind-scaled) plus the gust, 0..1. */
export function stormChopWeight(storm: number, wind: number, gust = 0): number {
  const cl = (v: number) => Math.min(1, Math.max(0, v));
  return cl(cl(storm) * (0.45 + 0.55 * cl(wind)) + 0.7 * cl(gust));
}
/**
 * DEWS lightning mirror (woodblock only): each Warning / Danger strike lays a silver-indigo brush-ribbon path down the
 * water toward its azimuth, the Pharos tower a dark notch in it. It finishes at most the one night-reflection cap
 * (WB_NIGHT_REFLECTION_CAP × uWbLadderRef) by night and `dayCap` × uWbLadderRef by day (display-linear Y); between
 * strikes (uLightning <= 0.002) the branch never runs, and reduced motion zeroes every flash.
 */
export const WB_FLASH_PATH = { deep: "#6f7fb3", pale: "#d6def0", dayCap: 0.35 } as const;
/**
 * The beam's calligraphic reach on the water: brush-ribbons synced with the one crest clock along the analytical
 * beam, ending in a crisp tapered brushmark exactly at the reach L = uBeamShape.x (`markM` m deep, tapering over the
 * beam's width), never past it. The PSI 24 h average's reach (uPsiAvgR) is a static engraved dashed hairline
 * (`dashM` m on / off), hidden while the average is unknown, retiring once one pixel spans `retirePx` m.
 */
export const WB_BEAM_REACH = { markM: 2.4, rowM: 7, dashM: 3.5, retirePx: [4, 10] as const } as const;
/** Rainbow feet: the recovery bow's mirrored legs print in the water only this close (deg) under the horizon. */
export const WB_BOW_FEET_DEG = 7;
/** The recovery bow's three mineral bands (sRGB, outside → in), the same pigments as weather/rainbow.ts RAINBOW_BANDS. */
export const WB_BOW_BANDS = ["#e8c27a", "#9bc4b0", "#7e8ab8"] as const;
/**
 * Upper bound on the share of the water a crest field prints (cream spines, their lee troughs and the claws): every
 * live cell's mark at full belly width along its whole span, over one swell wavelength per crest row.
 */
export function crestCoverage(density: number, wavelengthM: number): number {
  const band = 2 * WB_CREST_SPINE_M + 0.15 + WB_CREST_TROUGH_M + WB_CREST_CLAWS * 0.5;
  return density * WB_CREST_LEN * band / wavelengthM;
}
/**
 * P1-14 one night-reflection cap: the moon path, the arch lamps' water bars, the lantern glints and the sail mirror
 * all finish at or under WB_NIGHT_REFLECTION_CAP × uWbLadderRef (display-linear Y; the shaders divide by uWbExposure),
 * and a lamp's glint column reaches at most WB_GLINT_REACH_M down the water.
 */
export const WB_NIGHT_REFLECTION_CAP = 0.18;
export const WB_GLINT_REACH_M = 85;
/** The moon path's silver (sRGB): deeper on the near water, paler toward the horizon. */
export const WB_MOON_PATH = { deep: "#8fb4cc", pale: "#cbe0eb" } as const;
/**
 * P1-07 One Horizon: calm or storm, the far sea dissolves into the dome's own horizon pigment (uWbHorizonHaze) on a
 * squared smoothstep of the radial share d / uHorizonDist from `start` (the outer third: the daytime sea's upper frame
 * keeps its pigment — at 0.15 the fade washed ~30% paper in by 0.6 and ~74% by 0.8), landing on exactly 1 at
 * uHorizonDist (Low's 7 km static grid merges into the air), and fading out over the top-down Atlas `atlas` range.
 */
export const WB_ONE_HORIZON = { start: 0.68, atlas: [0.35, 0.8] as const } as const;
/** CPU twin of the One Horizon haze weight at radial share farK = d / uHorizonDist (Atlas mix 0). */
export function oneHorizonHaze(farK: number, atlasMix = 0): number {
  const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const k = ss(WB_ONE_HORIZON.start, 1, farK) * (1 - ss(WB_ONE_HORIZON.atlas[0], WB_ONE_HORIZON.atlas[1], atlasMix));
  return k * k;
}

/**
 * Woodblock night Shoals: the shelf value at full night (Law 4: under Phase 3's 0.3 — a luminous moonlit silver-
 * celadon, never a backlit pool). By moonlight each tier's value is first pulled SHOALS_NIGHT_PLATE of the way toward
 * the ivory sandbar's (one moonlit plate), so the dark distressed hulls moored on it keep >= 3:1 (Law 5): the jade lip
 * the bows reach prints >= SHOALS_NIGHT_FLOOR display Y even on the plate's dim side, after the ±SHOALS_MOON_BOKASHI.
 */
export const SHOALS_NIGHT_VALUE = 0.26;
export const SHOALS_NIGHT_PLATE = 0.94;
export const SHOALS_NIGHT_FLOOR = 0.145;
/**
 * Law 4 bright-side soft shoulder: by night, after the bokashi, keylines and curls, everything inside the lip is held
 * under the decorative-lantern rung (0.235 × uWbLadderRef, display-linear Y) by a smooth exponential shoulder opening
 * at SHOALS_NIGHT_KNEE of that ceiling — the 0.145 trough and the ~0.158 sea-glass floor lie under the knee, untouched.
 */
export const SHOALS_NIGHT_KNEE = 0.85;
/** CPU twin of the shoulder: display Y in, display Y out (B = the finished beacon, uWbLadderRef). */
export function shoalsNightShoulder(y: number, beacon: number): number {
  const cap = NIGHT_LUMINANCE_LADDER.decorativeLanternMax * beacon, knee = SHOALS_NIGHT_KNEE * cap, room = cap - knee;
  return y <= knee ? y : Math.min(y, knee + room * (1 - Math.exp(-(y - knee) / room)));
}
/** Law 5 moon bokashi: by moonlight the plate brightens toward the moon and dims away from it, by this share. */
export const SHOALS_MOON_BOKASHI = 0.18;
/**
 * Shelf coverage over the sea, by day and by night: whatever the weather (a storm dims the shelf's value, never its
 * coverage), so dark distressed hulls keep >= 3.2:1 on the reef by day; by night the plate covers the sea whole, so
 * no night water bleeds through under the hulls (Law 5).
 */
export const SHOALS_DAY_COVER = 0.9;
export const SHOALS_NIGHT_COVER = 1.0;
/** The moonlit silver-celadon the night shelf settles into (at its own value), and how far it settles. */
export const SHOALS_MOON_SILVER = "#b9d3c9";
export const SHOALS_MOON_SILVER_MIX = 0.85;
/** By moonlight the tier keylines inside the lip are cut pale (moon-silver at this display Y), never dark (Law 5). */
export const SHOALS_KEY_NIGHT_Y = 0.2;
/**
 * Storm Shoals: under a full storm deck by day the shelf contracts into moody aizuri-e slate-aqua at this value (the
 * night is already dim: the storm takes no further value at night, so the moonlit shelf keeps its 3:1).
 */
export const SHOALS_STORM_VALUE = 0.62;
export const SHOALS_STORM_AQUA = "#6f9497";
const glslVec3 = (hex: string) => `vec3(${linearOf(hex).map((v) => v.toFixed(4)).join(", ")})`;
/**
 * Woodblock Shoals pigments (sRGB): a warm sunlit ivory sandbar, the pale sea-glass reef every anchored hull sits on,
 * the jade shoal lip and the stepped mineral jade drop-off seaward of it.
 */
export const SHOALS_PIGMENTS = { sandbar: "#e6e3cc", seaGlass: "#7fc9be", lip: "#3da8a6", dropOff: "#287f82" } as const;
/**
 * Woodblock Shoals reef: the outer edge of the reef and lip tiers as a share of the Shoals radius, each hand-cut
 * along its own scalloped suhama edge (`SHOALS_SCALLOP`: amplitude, then bearing harmonics), swelling into a broad
 * north-west bulge and an elongated north-west shoal spit (`SHOALS_SPIT`, a von Mises lobe on the world bearing
 * atan2(dz, dx): +x east, +z south) along the reef stacks' arc. The reef tier holds every anchored hull (outer slot
 * ring + half a hull length).
 */
export const SHOALS_TIERS = { reef: 1.15, lip: 1.29 } as const;
export const SHOALS_SCALLOP = { core: [0.05, 3, 5], reef: [0.045, 7, 11], lip: [0.035, 9, 14] } as const;
export const SHOALS_SPIT = { bearing: -2.36, sharp: 10, reef: 0.24, lip: 0.42 } as const;
export const SHOALS_BULGE = { reef: 0.06, lip: 0.1 } as const;
/**
 * The ivory crescent sandbar (share of the Shoals radius): an outer disc [x, z, r] less a hollow disc offset south-
 * east, so the bar arcs round the north-west like the reef stacks and its horns open toward the anchorage (the
 * hollow is a sea-glass lagoon). Its rim takes the core scallop.
 */
export const SHOALS_CRESCENT = { outer: [-0.06, -0.06, 0.64], hollow: [0.17, 0.15, 0.5] } as const;
/** The jade shoal lip (#3da8a6) in linear RGB. */
export const SHOALS_LIP_LINEAR = [0.0467, 0.3916, 0.3813] as const;
/** The stepped drop-off band seaward of the lip (share of the Shoals radius). */
export const SHOALS_DROP_OFF = 0.09;
/** Foam-crest curls round the reef lip: count round the rim, and the second, fainter rank's offset (share of radius). */
export const SHOALS_CURLS = 28;
export const SHOALS_CURL_RANK = 0.075;

/**
 * Fairway map encoding (scripts/harbour/archipelago/sdf-gen.ts `fairways`): R = distance to the fairway axis over
 * FAIRWAY_RANGE_M, G = a 12 m repeating phase (never a strength), B = strength (1 - d / FAIRWAY_RANGE_M)². Image row 0
 * is +Z (the ocean uploads it flipped, like the sea SDF). Rake line spacing (m), and the strength over which the
 * outermost rakes fade in (soft, so no polygonal kink at a lane's joints prints).
 */
export const FAIRWAY_RANGE_M = 48;
export const FAIRWAY_RAKE_M = 5;
export const FAIRWAY_RAKE_FADE: readonly [number, number] = [0.35, 0.85];
/**
 * PSI light-sector arc, engraved like a portolan chart: compass degree ticks every PSI_ARC_TICK_DEG (long every
 * PSI_ARC_MAJOR_DEG), the Atlas mix at which it starts to show, and the coast distances (m) over which it fades in
 * from the land, so it never crosses an island.
 */
export const PSI_ARC_TICK_DEG = 5;
export const PSI_ARC_MAJOR_DEG = 30;
export const PSI_ARC_ATLAS = 0.35;
export const PSI_ARC_LAND_M: readonly [number, number] = [6, 26];

/**
 * Mirrored Heptastadion: perpendicular reach (m) of the water that may carry the arch's reflection, and the indigo the
 * mirrored stone darkens the sea by (a multiplier).
 */
export const ARCH_MIRROR_REACH_M = 260;
export const ARCH_MIRROR_INDIGO = [0.34, 0.42, 0.6] as const;
/**
 * The arch lamps' water reflections: short crisp horizontal woodblock bars in warm amber (sRGB), each lamp mirrored in
 * its own rail's vertical plane (never collapsed onto the axis). A bar stack spans ARCH_LAMP_SPAN_M of mirrored height
 * (crisp core, soft limit) round the lamp, prints only within ARCH_LAMP_REACH_M of the bridge, shears at most
 * ARCH_LAMP_SHEAR m on a crest, and holds a finished linear luminance of ARCH_LAMP_CAP × uWbLadderRef — the one
 * night-reflection cap (P1-14) the moon path, the lantern glints and the sail mirror share: inside Law 4 (<= 0.165, a
 * quarter of the finished beacon, once P1-12 sets the ladder) and under the ladder's decorative lantern.
 */
export const ARCH_LAMP_AMBER = "#ffc27a";
export const ARCH_LAMP_CAP = WB_NIGHT_REFLECTION_CAP;
export const ARCH_LAMP_SPAN_M: readonly [number, number] = [4, 6];
export const ARCH_LAMP_REACH_M = 48;
export const ARCH_LAMP_SHEAR = 0.3;
/** Arch-lamp reflections ignite with the lamps themselves: night share, then window glow (none by day or unlit dusk). */
export const ARCH_LAMP_NIGHT: readonly [number, number] = [0.25, 0.7];
export const ARCH_LAMP_GLOW: readonly [number, number] = [0.02, 0.6];
/** The night ladder's decorative-lantern rung the arch-lamp water bars must sit under. */
export const ARCH_LAMP_LADDER_MAX = NIGHT_LUMINANCE_LADDER.decorativeLanternMax;

/**
 * The press's ONE crest clock (world-anchored): the main 62 m swell the hulls ride (hbSwellPhase), warped by a slow
 * cross train so the crests never comb. Water highlights, sail reflections and the mirrored arch all break on it, so
 * every reflection dances in the same wave field. Needs hbSwellPhase (SWELL_PHASE_GLSL) in scope.
 */
export const WB_CREST_PHASE_GLSL = /* glsl */ `
float wbCrestPhase(vec2 p, float t) { return hbSwellPhase(p, t) + 0.8 * sin(0.021 * p.x - 0.017 * p.y + 0.37 * t); }
`;
/** CPU twin of wbCrestPhase (sea time t). */
export function crestPhase(x: number, z: number, t: number): number {
  return swellPhase(x, z, t) + 0.8 * Math.sin(0.021 * x - 0.017 * z + 0.37 * t);
}

const f1 = (v: number) => v.toFixed(1);
const f3 = (v: number) => v.toFixed(3);
const v3 = (c: readonly number[]) => `vec3(${c.map((x) => x.toFixed(4)).join(", ")})`;
/** The shared wake ink's linear pigments (WB_WAKE_INK, the collars' and spray's own), for the sea's V-wake. */
export const WB_WAKE_DAY_LIN = linearOf(WB_WAKE_INK.day);
export const WB_WAKE_NIGHT_LIN = linearOf(WB_WAKE_INK.night);
const DEG = Math.PI / 180;
/**
 * P2 koi hole: the woodblock sea discards inside the Koi Lagoon's ellipse (OceanSystem.setKoiLagoon, uWbKoiHole =
 * centre x, z, 1/rx, 1/rz; 1/rx = 0 disables) so no damped swell crest ever pokes through the flat printed lagoon
 * disc (+0.04 m, under the lotus pads). The hole is inset to this normalised radius, inside the disc's rim polygon
 * (the bank's 56 stations: its chord midpoints reach no lower than ~0.9965 of the ellipse on the shipped lagoon), so
 * the sea still overlaps the disc's edge and no 1-px gap ever opens along the stone bank.
 */
export const WB_KOI_HOLE_INSET = 0.995;

/** v3 woodblock sea: pars (static fairways, suhama rings, sea streams, PSI arc, brush-ribbons, arch mirror) + ink. */
const WOODBLOCK_SEA_PARS = /* glsl */ `
#ifndef HB_LITE
layout(location = 1) out highp vec4 gInk;
#endif
uniform float uAtlasMix, uWbExposure, uFairwaysOn, uPsiOn, uHorizonDepr, uWbArchRail;
uniform float uWbLadderRef, uWbDetail, uWbRigDist;
uniform vec3 uWbHorizonHaze;
uniform vec2 uPsiSector;
uniform vec4 uWbShoals, uWbArch, uWbArchSpan, uWbArchProf, uWbArchLamp, uWbKoiHole;
uniform vec3 uWbContourCream, uWbContourJade, uWbInk, uWbShelfA, uWbShelfB, uWbGoldDeep, uWbGoldPale, uWbRibbonDeep;
uniform sampler2D uFairways;
// v3 Scope 2: the strike (uLightning, uWbFlashAz world azimuth), the sea-state reading's honesty (uWbSeaKnown: 0 while
// unknown or withheld), yesterday's reach (uPsiAvgR: radius m, on), the recovery bow (uWbBow: centre dir, radius deg;
// uWbBowK: strength, moon silver) and the Alexandrian shadow spokes (uSpokes / uSpokesOn)
uniform float uLightning, uWbFlashAz, uWbSeaKnown;
uniform vec2 uPsiAvgR, uWbBowK;
uniform vec4 uWbBow;
uniform sampler2D uSpokes;
uniform float uSpokesOn;
${SPOKES_GLSL}
${WB_WAKE_INK_GLSL}
${WB_INK_GLSL}
${WB_TONE_GLSL}
${WB_CREST_PHASE_GLSL}
// broad overlapping horizontal woodblock brush-ribbons (sun / moon / lantern / beam strokes): staggered rows of long
// strokes tapered at both ends, a crisp Prussian-ink trough cut under every other one, quiet gaps between; each row
// breathes sideways on the shared crest phase. aa = fwidth(q.y), taken by the caller in uniform control flow.
// x: stroke, y: pigment (0 apricot gold, 1 bright parchment), z: ink trough
vec3 wbRibbons(vec2 q, float crest, float aa) {
  float row = floor(q.y);
  float hr = fract(sin(row * 91.17 + 3.1) * 43758.5453);
  q.x += hr * 7.3 + 0.16 * sin(crest + hr * 6.2832);
  vec2 f = fract(q) - 0.5;
  float h = fract(sin(dot(vec2(floor(q.x), row), vec2(12.9898, 78.233))) * 43758.5453);
  float len = mix(0.3, 0.47, fract(h * 3.7));
  float tx = clamp(abs(f.x) / len, 0.0, 1.0);
  float thick = 0.24 * (1.0 - 0.75 * tx * tx);
  float y = f.y + 0.07 * sin(6.2832 * f.x + h * 6.0);
  float w = min(aa, 0.2) + 1e-3;
  float along = (1.0 - smoothstep(len - 0.06, len, abs(f.x))) * step(0.2, h);
  float body = (1.0 - smoothstep(thick - w, thick + w, abs(y))) * along;
  float trough = (1.0 - smoothstep(0.035, 0.035 + w, abs(y - thick - 0.08))) * along * step(0.5, fract(h * 7.0));
  float far = smoothstep(0.25, 0.55, aa);
  return vec3(mix(body, 0.28, far), step(0.5, fract(h * 13.0)), trough * (1.0 - body) * (1.0 - far));
}
// storm chop: fine wind-torn strokes (q.x along the wind, q.y across it), short, tapered at the head and torn into a
// ragged tail; aa = fwidth(q.y), from the caller in uniform control flow
float wbChop(vec2 q, float aa) {
  float row = floor(q.y);
  float hr = fract(sin(row * 57.31 + 1.7) * 43758.5453);
  q.x += hr * 5.1;
  float h = fract(sin(dot(vec2(floor(q.x), row), vec2(27.619, 57.583))) * 43758.5453);
  vec2 f = fract(q) - 0.5;
  float len = mix(0.2, 0.44, h);
  float tx = clamp((f.x + len) / (2.0 * len), 0.0, 1.0);
  float thick = 0.13 * (1.0 - tx) * (0.4 + 0.6 * smoothstep(0.0, 0.25, tx));
  float y = f.y - 0.22 * f.x * (h - 0.3);
  float w = min(aa, 0.25) + 1e-3;
  float along = (1.0 - smoothstep(len - 0.04, len, abs(f.x))) * step(0.42, h);
  return (1.0 - smoothstep(thick - w, thick + w, abs(y))) * along * (1.0 - smoothstep(0.2, 0.45, aa));
}
// suhama: three razor-fine feathered woodcut contour rings from the coast SDF (sub-pixel cream line, a soft jade
// bokashi fading seaward), outer rings fainter; thin timber finger piers (pier = structure proximity) only whisper
vec2 wbSuhama(float coast, float pier) {
  float px = max(fwidth(coast), 1e-3), cream = 0.0, jade = 0.0, d = 0.0, w = 0.0;
${SUHAMA_RINGS_M.map((r, i) => `  d = coast - ${r.toFixed(1)};
  w = ${SUHAMA_WEIGHTS[i]!.toFixed(2)} * (1.0 - ${SUHAMA_PIER_HUSH.toFixed(2)} * pier);
  cream = max(cream, (1.0 - smoothstep(0.35 * px, 1.1 * px, abs(d))) * w);
  jade = max(jade, smoothstep(-0.5 * px, 0.8 * px, d) * (1.0 - smoothstep(0.8 * px, 5.0 * px, d)) * w * 0.55);`).join("\n")}
  return vec2(cream, jade);
}
// Atlas calligraphic sea-stream contours past the suhama rings, jade and parchment-cream in turn: continuous nested
// lines whose brush pressure swells and thins along static world-anchored strokes, parting at the harbour mouths
// (mouth) and hushed round the finger piers. Static and undirected (Law 2): no clock. x: cream, y: jade
vec2 wbSeaStreams(float coast, float pier, float mouth, vec2 xz) {
  float px = max(fwidth(coast), 1e-3), cream = 0.0, jade = 0.0, d = 0.0, w = 0.0;
  float open = (1.0 - mouth) * (1.0 - ${SUHAMA_PIER_HUSH.toFixed(2)} * pier);
${SEA_STREAM_CONTOURS_M.map((r, i) => `  d = coast - ${r.toFixed(1)};
  w = 0.5 + 0.5 * sin(${(0.019 + 0.004 * i).toFixed(3)} * xz.x - ${(0.013 - 0.003 * i).toFixed(3)} * xz.y + ${(1.7 * i).toFixed(2)});
  ${i % 2 === 0 ? "jade = max(jade" : "cream = max(cream"}, (1.0 - smoothstep(mix(0.3, 0.9, w) * px, mix(0.9, 1.7, w) * px, abs(d))) * ${SEA_STREAM_WEIGHTS[i]!.toFixed(2)} * mix(0.55, 1.0, w) * open);`).join("\n")}
  return vec2(cream, jade);
}
// the harbour mouths: near a fairway axis the sea-stream contours part, opening the way in (fw: R distance, B strength)
float wbMouth(vec2 uv) {
  if (uFairwaysOn < 0.5) return 0.0;
  vec2 fw = texture2D(uFairways, clamp(uv, 0.0, 1.0)).rb;
  return smoothstep(0.0, 0.08, fw.y) * (1.0 - smoothstep(${f3((SEA_STREAM_MOUTH_M * 0.7) / FAIRWAY_RANGE_M)}, ${f3(SEA_STREAM_MOUTH_M / FAIRWAY_RANGE_M)}, fw.x));
}
// the Shoals reef: a tier's scalloped suhama edge (share of the Shoals radius) at bearing a, swelling into the broad
// north-west bulge (spit.x) and the elongated north-west shoal spit (spit.y), broken by slow world grain
float wbReefEdge(float r0, vec3 k, vec2 spit, float a, float grain) {
  float nw = cos(a - ${SHOALS_SPIT.bearing.toFixed(3)});
  return r0 + k.x * (0.62 * sin(k.y * a + 0.7 * k.z) + 0.38 * sin(k.z * a + 1.9)) - k.x * 0.9 * abs(sin(0.5 * k.z * a + 0.4))
    + spit.x * max(nw, 0.0) + spit.y * exp(${SHOALS_SPIT.sharp.toFixed(1)} * (nw - 1.0)) + grain;
}
// the ivory crescent sandbar: the outer disc less a hollow disc offset south-east, its rim hand-cut (< 0 on the bar)
float wbSandbar(vec2 sh, float a, float grain) {
  float cut = wbReefEdge(0.0, vec3(${SHOALS_SCALLOP.core.map(f3).join(", ")}), vec2(0.0), a, grain);
  float outer = length(sh - vec2(${f3(SHOALS_CRESCENT.outer[0])}, ${f3(SHOALS_CRESCENT.outer[1])})) - ${f3(SHOALS_CRESCENT.outer[2])} - cut;
  float hollow = ${f3(SHOALS_CRESCENT.hollow[2])} - length(sh - vec2(${f3(SHOALS_CRESCENT.hollow[0])}, ${f3(SHOALS_CRESCENT.hollow[1])})) + 0.5 * cut;
  return max(outer, hollow);
}
// static undirected raked-sand fairway lines: no clock, no direction, only the distance to the fairway axis
float wbFairway(vec2 uv) {
  if (uFairwaysOn < 0.5) return 0.0;
  vec2 fw = texture2D(uFairways, clamp(uv, 0.0, 1.0)).rb;
  float q = fw.x * ${FAIRWAY_RANGE_M.toFixed(1)} / ${FAIRWAY_RAKE_M.toFixed(1)};
  float e = abs(fract(q + 0.5) - 0.5), w = fwidth(q) * 1.2 + 0.02;
  return (1.0 - smoothstep(0.07, 0.07 + w, e)) * smoothstep(${f3(FAIRWAY_RAKE_FADE[0])}, ${f3(FAIRWAY_RAKE_FADE[1])}, fw.y);
}
// Atlas PSI light-sector arc, engraved like a portolan chart: a fine Prussian-ink hairline at the beam's real reach
// round the Pharos lantern, a warm-gold twin just inside it (gold) and compass degree ticks outward (every
// ${PSI_ARC_TICK_DEG}°, long every ${PSI_ARC_MAJOR_DEG}°), fading out wherever the circle nears or crosses land (coast SDF)
float wbPsiArc(vec2 xz, float coast, out float gold) {
  vec2 rp = xz - uBeamPos.xz;
  float rr = length(rp), wpx = max(fwidth(rr), 1e-3);
  gold = 0.0;
  float live = step(-100.0, uBeamPos.y) * uPsiOn * smoothstep(${PSI_ARC_ATLAS.toFixed(2)}, ${(PSI_ARC_ATLAS + 0.15).toFixed(2)}, uAtlasMix)
    * smoothstep(${f1(PSI_ARC_LAND_M[0])}, ${f1(PSI_ARC_LAND_M[1])}, coast);
  if (live <= 0.001) return 0.0;
  float ang = atan(rp.x, -rp.y);
  float sector = uPsiSector.y >= 6.28 ? 1.0 : step(abs(atan(sin(ang - uPsiSector.x), cos(ang - uPsiSector.x))), uPsiSector.y * 0.5);
  float dr = rr - uBeamShape.x;
  float ink = 1.0 - smoothstep(0.45 * wpx, 1.15 * wpx, abs(dr));
  gold = (1.0 - smoothstep(0.4 * wpx, 1.0 * wpx, abs(dr + max(2.4, 3.5 * wpx)))) * sector * live;
  float st = ${(PSI_ARC_TICK_DEG * DEG).toFixed(6)}, arc = st * rr;
  float dt = abs(fract(ang / st + 0.5) - 0.5) * arc;
  float major = 1.0 - step(0.5 * arc, abs(fract(ang / ${(PSI_ARC_MAJOR_DEG * DEG).toFixed(6)} + 0.5) - 0.5) * ${(PSI_ARC_MAJOR_DEG / PSI_ARC_TICK_DEG).toFixed(1)} * arc);
  float len = max(mix(4.0, 10.0, major), 4.0 * wpx);
  float tick = (1.0 - smoothstep(0.4 * wpx, 1.1 * wpx, dt)) * step(0.0, dr) * (1.0 - smoothstep(len - wpx, len, dr))
    * smoothstep(4.0, 9.0, arc / wpx);
  return max(ink, 0.8 * tick) * sector * live;
}
// one rail's arch-lamp reflection: the eye ray reflected at this water point meets that rail's own vertical plane at
// (s along the bridge, h above the sea), t along the ray. Under the nearest lamp station a short stack of crisp
// horizontal woodblock bars (wbRibbons on the shared crest phase) spans ${ARCH_LAMP_SPAN_M[0]}..${ARCH_LAMP_SPAN_M[1]} m of mirrored height round the lamp:
// anchored where the lamp's own image lies on the water, never a long wavy column. aa = fwidth(h-row), from the caller.
#ifdef HB_LITE
${LAMP_WAVE_GLSL}
#endif
float wbArchLampBar(vec2 xz, vec2 r, float t, float h, float crest, float shear, float aa, vec2 n, float railOff) {
  if (t <= 0.0) return 0.0;
  float s = dot(xz + r * t - uWbArch.xy, uWbArch.zw) + shear;
  float k = clamp(floor((s - uWbArchLamp.x) / uWbArchLamp.y + 0.5), 0.0, uWbArchLamp.z - 1.0);
  float sk = uWbArchLamp.x + k * uWbArchLamp.y, dk = sk - uWbArchProf.x;
  float lampY = uWbArchProf.w + 1.2 - uWbArchLamp.w * dk * dk;
  float dh = h - lampY;
  float colW = 0.7 + 0.004 * length(r);
  float stack = 1.0 - smoothstep(${f1(ARCH_LAMP_SPAN_M[0] / 2)}, ${f1(ARCH_LAMP_SPAN_M[1] / 2)}, abs(dh));
  float column = 1.0 - smoothstep(colW, 1.5 * colW, abs(s - sk));
  if (stack * column <= 0.0) return 0.0;
  vec2 lpXZ = uWbArch.xy + uWbArch.zw * sk + n * railOff;
  vec3 lp = vec3(lpXZ.x, lampY, lpXZ.y);
  float lit = smoothstep(${f3(ARCH_LAMP_GLOW[0])}, ${f3(ARCH_LAMP_GLOW[1])}, hbLampGlow(uWindowGlow, hbLampRank(lp, hbLampJitter(lp.xz))));
  return stack * column * lit * wbRibbons(vec2((s - sk) / (3.0 * colW) + 0.37 * k, dh * 0.9), crest, aa).x;
}
// mirrored Heptastadion: the eye ray reflected at this water point meets the bridge's vertical plane at (s along the
// bridge, h above the sea); the arch body (spandrels and parapet over the soffit; the causeways down to the quay)
// darkens the sea there, broken horizontally by the shared crest phase. x: arch body, y: the lamps' bars (both rails)
vec2 wbArchMirror(vec2 xz, float crest, float ripple) {
  vec2 n = vec2(-uWbArch.w, uWbArch.z);
  float dp = dot(xz - uWbArch.xy, n);
  vec2 r = xz - uCameraPos.xz;
  float rn = dot(r, n);
  float rnS = abs(rn) > 1e-3 ? rn : 1e-3;
  float camY = max(uCameraPos.y, 1.0);
  // each rail's lamps mirror in their own plane, offset +-uWbArchRail from the axis (derivatives in uniform flow)
  float tA = -(dp - uWbArchRail) / rnS, tB = -(dp + uWbArchRail) / rnS;
  float hA = camY * tA, hB = camY * tB;
  float aaA = fwidth(hA * 0.9), aaB = fwidth(hB * 0.9);
  float tt = -dp / rnS;
  if (uWbArchSpan.w < 0.5 || abs(dp) > ${f1(ARCH_MIRROR_REACH_M)}) return vec2(0.0);
  // every crest lifts or drops the mirror's band and nudges it sideways (at most ${ARCH_LAMP_SHEAR} m): horizontal woodblock breaks
  float band = sin(2.0 * crest + 0.9 * ripple);
  float shear = ${ARCH_LAMP_SHEAR.toFixed(2)} * band;
  float body = 0.0;
  if (tt > 0.0) {
    float h = camY * tt * (1.0 + 0.06 * band);
    float s = dot(xz + r * tt - uWbArch.xy, uWbArch.zw) + shear;
    float soft = 0.5 + 0.004 * length(r);
    float ds = s - uWbArchProf.x;
    float topSpan = uWbArchProf.w - uWbArchLamp.w * ds * ds;
    float underSpan = min(uWbArchProf.y - uWbArchProf.z * ds * ds, topSpan - 2.5);
    // the causeways either side of the open arch ramp from the quay up to the span's springing
    float e0 = uWbArchProf.x - uWbArchSpan.x, e1 = uWbArchSpan.y - uWbArchProf.x;
    float top = s < uWbArchSpan.x ? mix(2.4, uWbArchProf.w - uWbArchLamp.w * e0 * e0, clamp(s / max(uWbArchSpan.x, 1.0), 0.0, 1.0))
      : s > uWbArchSpan.y ? mix(2.4, uWbArchProf.w - uWbArchLamp.w * e1 * e1, clamp((uWbArchSpan.z - s) / max(uWbArchSpan.z - uWbArchSpan.y, 1.0), 0.0, 1.0))
      : topSpan;
    float under = (s > uWbArchSpan.x && s < uWbArchSpan.y) ? underSpan : -1.0;
    body = (1.0 - smoothstep(top - soft, top + soft, h)) * smoothstep(under - soft, under + soft, h)
      * smoothstep(-soft, soft, s) * (1.0 - smoothstep(uWbArchSpan.z - soft, uWbArchSpan.z + soft, s));
  }
  // the lamps' bars: only close under the bridge (<= ${ARCH_LAMP_REACH_M} m), near rail crisp & far rail softly attenuated
  float lamp = 0.0;
  if (uWbArchLamp.z > 0.5 && abs(dp) <= ${f1(ARCH_LAMP_REACH_M)}) {
    float reachK = 1.0 - smoothstep(18.0, ${f1(ARCH_LAMP_REACH_M)}, abs(dp));
    float barA = wbArchLampBar(xz, r, tA, hA, crest, shear, aaA, n, uWbArchRail);
    float barB = wbArchLampBar(xz, r, tB, hB, crest, shear, aaB, n, -uWbArchRail);
    float wA = abs(dp - uWbArchRail) <= abs(dp + uWbArchRail) ? 1.0 : 0.42;
    float wB = abs(dp + uWbArchRail) < abs(dp - uWbArchRail) ? 1.0 : 0.42;
    lamp = max(barA * wA, barB * wB) * reachK;
  }
  return vec2(body, lamp);
}`;

/** GLSL arguments (edge, vec3(amplitude, harmonics), vec2(bulge, spit)) of one Shoals reef tier's scalloped edge. */
const reefEdge = (tier: keyof typeof SHOALS_TIERS) =>
  `${SHOALS_TIERS[tier].toFixed(3)}, vec3(${SHOALS_SCALLOP[tier].map(f3).join(", ")}), vec2(${f3(SHOALS_BULGE[tier])}, ${f3(SHOALS_SPIT[tier])})`;

/** The painted sea. `woodblock` (v3 only) adds the woodblock sea; the legacy source is unchanged byte for byte. */
export function oceanSurface(woodblock = false): string {
  const wb = woodblock;
  return /* glsl */ `
uniform float uTime, uNight, uFwdAz, uHorizonDist, uWakeRgba, uRibbonsOn, uWindowGlow, uDebug;
uniform vec3 uCameraPos, uHaze, uGlintDir, uGlintCol, uSunDir, uSunColor, uBeamPos, uBeamCol;
uniform float uBeamAngle;
uniform vec4 uSdfBounds, uSea, uWakeBounds, uLiveBounds, uWeatherSea, uGust, uBeamShape, uBeamSun;
uniform vec2 uSceneCenter, uPrecip;
uniform sampler2D uSdf, uNoise, uZones, uWake, uWakeLive;
#ifndef HB_LITE
${LAMP_WAVE_GLSL}
uniform float uLampFar;
uniform vec4 uPoolBounds, uDynPool, uDynPoolBounds;
uniform sampler2D uPoolTex, uDynPoolTex;
uniform vec4 uNightGlintPos[${MAX_NIGHT_GLINTS}], uNightGlintCol[${MAX_NIGHT_GLINTS}];
uniform float uNightGlintCount;
#endif
varying vec3 vWorld;
varying float vDamp;
${wavesGLSL()}
${GUST_GLSL}
${SUN_SHADOW_GLSL}
${CLOUD_SHADOW_GLSL}
${SEA_HELIO_GLSL}${wb ? "\n" + WOODBLOCK_SEA_PARS : ""}

float inside(vec2 uv) {
  vec2 m = min(uv, 1.0 - uv);
  return smoothstep(0.0, 0.017, min(m.x, m.y));
}

// Stagger short, tapered strokes in chart space and retire them before they alias.
float dash(vec2 p, float t, float aa) {
  p.x += fract(floor(p.y) * 0.6180339) * 9.0 + t * 0.013;
  vec3 seed = fract(vec3(floor(p).xyx) * vec3(0.1031, 0.1030, 0.0973));
  seed += dot(seed, seed.yzx + 33.33);
  seed = fract((seed.xxy + seed.yzz) * seed.zyx);
  vec2 b = fract(p) - 0.5 + (seed.xy - 0.5) * vec2(0.19, 0.39);
  float ink = abs(b.y + (seed.y - 0.5) * b.x * b.x) + b.x * b.x * (0.89 + 3.1 * seed.x);
  float width = min(0.23, aa);
  return (1.0 - smoothstep(0.067 - width, 0.083 + width, ink)) *
    smoothstep(0.36, 0.91, seed.z) * (1.0 - smoothstep(0.12, 0.49, aa));
}

void main() {
  vec2 xz = vWorld.xz;
  vec2 view = xz - uCameraPos.xz;
  float d = max(length(view), 1.0);
  vec2 front = vec2(sin(uFwdAz), -cos(uFwdAz)), right = vec2(-front.y, front.x);
  vec2 p = vec2(dot(right, xz), dot(front, xz));
  float farK = ${wb ? "d" : "dot(front, view)"} / uHorizonDist;${wb ? `
  // the share of the way to the painted horizon (R = camY / tan(depression)): the edge the eye actually sees. Both
  // shares are RADIAL on the woodblock sea (the sea-plane horizon is a circle round the camera), so the horizon band
  // and the storm mist reach the 16:9 frame's edges instead of thinning out past ~±26° of the view axis
  float farV = clamp(d * tan(uHorizonDepr) / max(uCameraPos.y, 1.0), 0.0, 1.2);` : ""}
  float t = uTime;
  float fp = length(fwidth(xz));
  vec2 uv = (xz - uSdfBounds.xy) / (uSdfBounds.zw - uSdfBounds.xy);
  vec3 sdf = texture2D(uSdf, clamp(uv, 0.0, 1.0)).rgb;
  vec4 zones = texture2D(uZones, clamp(uv, 0.0, 1.0)) * inside(uv);
  float local = ${wb ? "inside(uv)" : "inside(uv) * (1.0 - smoothstep(470.0, 560.0, length(xz - uSceneCenter)))"};
  float coast = mix(100.0, (sdf.r - 0.5) * 128.0, local);
  float depth = mix(40.0, sdf.g * 40.0, local);
  float stone = min(coast, sdf.b * 16.0 + smoothstep(10.0, 22.0, coast) * 24.0);

  vec2 wu = (xz - uWakeBounds.xy) / (uWakeBounds.zw - uWakeBounds.xy);
  vec4 history = texture2D(uWake, clamp(wu, 0.0, 1.0)) * inside(wu);
  vec2 lu = mix(wu, (xz - uLiveBounds.xy) / max(uLiveBounds.zw - uLiveBounds.xy, vec2(1.0)), uRibbonsOn);
  vec4 live = texture2D(uWakeLive, clamp(lu, 0.0, 1.0)) * inside(lu);
  float contact = clamp(max(live.b, history.a * uWakeRgba), 0.0, 1.0);
  float slick = mix(live.a, history.b, uWakeRgba);
  float trail = min(history.r, 1.0);

  vec3 g;
  float crest;
  gerstnerSums(xz, t, g, crest);
  vec3 N = gerstnerNormalOf(g, uSea.x * vDamp);
  float swPhase = hbSwellPhase(xz, t);
  float storm = max(smoothstep(0.25, 0.84, uWeatherSea.x), uPrecip.x);${wb ? `
  // W01 the front on the woodblock sea: the cloud deck's own side (deck.y = that side's stormOf(cover)) carries the
  // storm slate across the bay with the front line, fading in and out at the sweep's ends (no pop); the aizuri-e
  // contraction crosses with it below. W03 sunbreaks: a sunlit patch on a dark sea restores the Hiroshige chroma
  vec2 wbDeck;
  float wbCloud = hbCloudShadow(xz, xz, wbDeck);
  float wbFrontP = clamp((uCloudShadowF.z + 1100.0) / 2200.0, 0.0, 1.0);
  float wbFrontW = step(0.5, uCloudShadowF.w) * smoothstep(0.0, 0.1, wbFrontP) * (1.0 - smoothstep(0.85, 1.0, wbFrontP));
  float wbDeckStorm = max(wbDeck.y, uPrecip.x);
  storm = mix(storm, wbDeckStorm, wbFrontW);` : ""}
  float lowSun = (1.0 - smoothstep(0.13, 0.68, uSunDir.y)) * (1.0 - uNight);
  vec3 coarse = texture2D(uNoise, xz * 0.0034).rgb;
  vec3 fleck = texture2D(uNoise, xz * 0.041 + 0.018 * N.xz).rgb;
  float gust = hbGust(xz, uGust.w, uGust.xy) * uGust.z;
  float drift = 0.47 * sin(0.098 * p.x + 0.12 * p.y + 0.36 * t) + 3.1 * (coarse.g - 0.5);
  float stroke = dash(vec2(p.x * 0.059, (p.y + drift) * 0.27), t, 0.17 * fwidth(p.y));
  stroke *= (1.0 - 0.76 * slick) * (1.0 - 0.58 * zones.a) * (0.73 + 0.41 * uSea.y + 0.32 * gust);
  // Stretch two octaves across the swell so reflected light breaks up before the horizon.
  vec3 dapple = texture2D(uNoise, vec2(p.x * 0.0027, (p.y + drift) * 0.019 - t * 0.008)).rgb;
  float broad = (dapple.r - 0.5) * 3.2;

  // Quiet the wash behind chart lettering without changing the reef colour.
  float distanceTint = smoothstep(0.6, 1.0, farK);
  float shallow = 1.0 - smoothstep(0.7, 22.0, stone + 1.4 * (coarse.b - 0.5));
  float clarity = 1.0 - smoothstep(2.0, 21.0, depth);${wb ? `
  // timber finger piers stand on stilts over deep water: no shallow jade glove wrapped round every finger. At every
  // pitch the probe steps from this sea texel across its nearest land: a finger pier or jetty is crossed (sea again
  // within a few metres), an island is not — so the shelf and the suhama rings only whisper round the piers
  vec2 su = 1.0 / (uSdfBounds.zw - uSdfBounds.xy);
  float c0 = (sdf.r - 0.5) * 128.0;
  // the seaward normal: a clean 2-sided (central) difference of the coast SDF, ±3 m on each axis, fetched in uniform
  // control flow (no one-sided bias toward +x / +z round a finger pier's tip)
  vec2 gr = vec2(texture2D(uSdf, clamp(uv + vec2(3.0, 0.0) * su, 0.0, 1.0)).r - texture2D(uSdf, clamp(uv - vec2(3.0, 0.0) * su, 0.0, 1.0)).r,
                 texture2D(uSdf, clamp(uv + vec2(0.0, 3.0) * su, 0.0, 1.0)).r - texture2D(uSdf, clamp(uv - vec2(0.0, 3.0) * su, 0.0, 1.0)).r) * ${f3(128 / 6)};
  vec2 seaward = gr / max(length(gr), 1e-3);
  float across = (texture2D(uSdf, clamp(uv - seaward * (max(c0, 0.0) + ${SUHAMA_THIN_LAND_M.toFixed(1)}) * su, 0.0, 1.0)).r - 0.5) * 128.0;
  float thinK = smoothstep(-3.0, 0.5, across) * step(0.0, c0) * local;
  float pierK = max(1.0 - smoothstep(1.5, 10.0, sdf.b * 16.0), thinK);
  // the Heptastadion's stone piers stand in the Passage: land for the contact foam and the PSI arc (coast), but the
  // shallow-water pigment ignores them wherever a pier is the nearest land (no turquoise bullseye round each pier)
  float archPierX = 0.0;
  if (uWbArchSpan.w > 0.5) {
    vec2 bq = xz - uWbArch.xy;
    vec2 bl = vec2(dot(bq, uWbArch.zw), dot(bq, vec2(-uWbArch.w, uWbArch.z)));
    float pl = max(abs(bl.y) - ${f1(ARCH_PIER.halfSpan)}, 0.0);
    float dPier = min(length(vec2(bl.x - uWbArchSpan.x + ${f1(ARCH_PIER.offset)}, pl)), length(vec2(bl.x - uWbArchSpan.y - ${f1(ARCH_PIER.offset)}, pl))) - ${f1(ARCH_PIER.radius)};
    archPierX = (1.0 - smoothstep(coast + 2.0, coast + 8.0, dPier)) * local;
  }
  float coastPig = mix(coast, 100.0, archPierX), depthPig = mix(depth, 40.0, archPierX);
  shallow *= 1.0 - 0.75 * pierK;
  clarity *= 1.0 - 0.75 * pierK;` : ""}
  vec3 jade = mix(vec3(0.009, 0.063, 0.103), vec3(0.021, 0.201, 0.196), clarity * 0.63 + shallow * 0.37);
  jade = mix(jade, vec3(0.096, 0.276, 0.273), distanceTint);
  jade = mix(jade, vec3(0.033, 0.080, 0.138) + vec3(0.012, 0.072, 0.053) * shallow, lowSun * 0.71);
  jade *= 1.0 - 0.09 * zones.g;
  jade += vec3(0.0, 0.014, 0.009) * zones.b;
  jade = mix(jade, vec3(0.17, 0.77, 0.595), smoothstep(0.06, 0.84, zones.r));
  jade = mix(jade, vec3(0.012, 0.038, 0.053), storm * 0.76);
  jade = mix(jade, vec3(0.002, 0.009, 0.026) + vec3(0.002, 0.021, 0.024) * shallow + zones.r * vec3(0.009, 0.054, 0.069), uNight);${wb ? `
  // ---- woodblock: four mineral pigment bands from the bathymetry and the coast SDF (no murky noise wash): deep
  //      Prussian ultramarine offshore, rich Hiroshige teal, luminous coastal jade, warm sunlit turquoise shallows,
  //      each step a soft bokashi edge; night grades them into velvet indigo-teal, a storm into aizuri slate
  // W03 sunbreaks (a uniform branch: no taps while the deck is whole) on a dark sea
  float wbBreak = 0.0;
  if (uCloudShadowG.z > 0.001) wbBreak = hbSunbreak(uCloudShadowTex, (xz + uCloudShadow.xy) * uCloudShadow.z) * uCloudShadowG.z;
  wbBreak *= smoothstep(0.15, 0.6, max(storm, uWeatherSea.x));
  float wbShore = ${f3(WB_SHORE_WEIGHTS.depth)} * (1.0 - smoothstep(1.5, ${f1(WB_SHORE_REACH_M.depth)}, depthPig))
    + ${f3(WB_SHORE_WEIGHTS.coast)} * (1.0 - smoothstep(3.0, ${f1(WB_SHORE_REACH_M.coast)}, coastPig))
    + ${f3(WB_SHORE_WEIGHTS.shallow)} * shallow * (1.0 - archPierX) + 0.03 * (coarse.g - 0.5);
  wbShore = clamp(wbShore, 0.0, 1.0) * (1.0 - 0.6 * pierK);
  float wbBw = 0.05 + fwidth(wbShore);
  jade = mix(${glslVec3(WB_SEA_BANDS.deep)}, ${glslVec3(WB_SEA_BANDS.teal)}, smoothstep(${f3(WB_SEA_BAND_EDGES[0])} - wbBw, ${f3(WB_SEA_BAND_EDGES[0])} + wbBw, wbShore));
  jade = mix(jade, ${glslVec3(WB_SEA_BANDS.jade)}, smoothstep(${f3(WB_SEA_BAND_EDGES[1])} - wbBw, ${f3(WB_SEA_BAND_EDGES[1])} + wbBw, wbShore));
  jade = mix(jade, ${glslVec3(WB_SEA_BANDS.shallows)}, smoothstep(${f3(WB_SEA_BAND_EDGES[2])} - wbBw, ${f3(WB_SEA_BAND_EDGES[2])} + wbBw, wbShore));
  // Hiroshige's bokashi toward the horizon, and a cooler body under the low sun so the gold path sings
  jade = mix(jade, mix(jade, ${glslVec3(WB_SEA_BANDS.teal)}, 0.5) * 1.25, distanceTint * 0.45);
  jade *= mix(vec3(1.0), vec3(0.8, 0.88, 1.06), lowSun * 0.5);
  jade *= 1.0 - 0.09 * zones.g;
  jade = mix(jade, ${glslVec3(SHOALS_PIGMENTS.dropOff)}, smoothstep(0.06, 0.84, zones.r) * 0.5);
  vec3 wbClearJade = jade;
  jade = mix(jade, ${glslVec3(WB_SEA_STORM)}, storm * 0.76);
  // W03: inside a sunbreak the dark sea's own turquoise returns (a touch lifted toward the shallows' pigment)
  jade = mix(jade, mix(wbClearJade, ${glslVec3(WB_SEA_BANDS.shallows)}, 0.18) * 1.06, wbBreak * 0.7);
  jade = mix(jade, mix(${glslVec3(WB_SEA_NIGHT.deep)}, ${glslVec3(WB_SEA_NIGHT.coast)}, smoothstep(0.2, 0.85, wbShore)), uNight);
  jade /= max(uWbExposure, 1e-3);` : ""}
  float ripple = dot(N.xz, front);
  float pigment = 0.93 + 0.15 * coarse.g + 0.048 * broad + 0.72 * ripple + crest * uSea.x * 0.34 - 0.14 * gust;
  float wash = smoothstep(0.56, 0.74, dapple.g) * smoothstep(0.44, 0.78, coarse.r) * (1.0 - zones.a);
  float shade = hbSeaSunShadow(vec3(xz.x, 0.0, xz.y));
  float daylight = 1.0 - 0.84 * uNight;
  vec3 col = jade * ${wb ? "(0.95 + 0.05 * coarse.g + 0.55 * ripple + crest * uSea.x * 0.3 - 0.1 * gust)" : "(pigment + 0.12 * wash)"} * mix(0.38, 1.0, shade) * mix(0.47, 1.0, smoothstep(0.05, 2.7, stone));
  ${wb ? `// ---- woodblock: broad calligraphic swell strokes, carved wave planes laid across the main swell — a dark
  //      leading trough cut under a paper-lit lip, tapered at both ends, quiet breathing intervals between, two
  //      world-anchored octaves compressing toward the horizon by perspective alone; an octave retires before its
  //      period nears ${WB_STROKE_RETIRE_PX} px. They breathe on the shared crest phase, never travel.
  float crestPh = wbCrestPhase(xz, t);
  // P1-14: the one night-reflection cap (display-linear Y) the moon path, the lamp glints and the arch bars finish under
  float wbReflCap = ${f3(WB_NIGHT_REFLECTION_CAP)} * uWbLadderRef;
  float wbAl = dot(xz, vec2(${f3(SWELL_DIR[0])}, ${f3(SWELL_DIR[1])})), wbAc = dot(xz, vec2(${f3(-SWELL_DIR[1])}, ${f3(SWELL_DIR[0])}));
  // P1-15 broken swells: one slow sideways domain warp (m: a sine and the coarse field) both octaves share
  float wbWarp = ${f1(WB_SWELL_WARP_M.sine)} * sin(wbAc / 53.0 + 0.4 * sin(wbAl / 71.0)) + ${f1(WB_SWELL_WARP_M.noise)} * (coarse.r - 0.5);
  // High only (uWbDetail, a uniform weight: Medium keeps the tint alone, no refraction, no extra octave): the rows
  // refract round the shallows, lagging into the coast contours
  float wbRefr = 1.0 - smoothstep(0.0, ${f1(WB_SWELL_REFRACT_REACH_M)}, coastPig);
  wbRefr = step(0.75, uWbDetail) * ${f1(WB_SWELL_REFRACT_M)} * wbRefr * wbRefr;
  // quiet ma: whole patches of open water carry no gouge at all (the coarse field's G under the sea state's
  // threshold); density follows the sea alone, never the season
  float wbMaT = mix(${f3(WB_SWELL_MA.calm)}, ${f3(WB_SWELL_MA.rough)}, smoothstep(0.1, 0.85, uSea.x));
  float wbOpen = smoothstep(wbMaT - ${f3(WB_SWELL_MA.soft)}, wbMaT + ${f3(WB_SWELL_MA.soft)}, coarse.g);
  vec2 wbCarve = vec2(0.0);
${WB_SWELL_STROKES_M.map((m, o) => {
    const ca = Math.cos(WB_SWELL_CROSS_RAD[o]!), sa = Math.sin(WB_SWELL_CROSS_RAD[o]!);
    return `  {
    // octave ${o}: its own cross-angle (${WB_SWELL_CROSS_RAD[o]!.toFixed(2)} rad) off the main swell
    float oAl = ${f3(ca)} * wbAl + ${f3(sa)} * wbAc, oAc = ${f3(ca)} * wbAc - ${f3(sa)} * wbAl;
    float q = (oAl + wbWarp + wbRefr) / ${f1(m)} + 0.35 * sin(oAc / ${f1(m * 2.7)} + ${f1(1.3 * o)}) + 0.05 * sin(crestPh);
    float qa = fwidth(q), row = floor(q), fq = fract(q);
    float hq = fract(sin(row * 37.71 + ${f1(5.3 * o)}) * 43758.5453);
    // short chisel dashes, their ends cut on a slant (the segment leans with the row's own fraction)
    float seg = oAc / (${f1(m)} * mix(1.6, 3.2, hq)) + hq * 11.0 + 0.6 * fq;
    float taper = sin(3.14159 * fract(seg)) * step(0.45, fract(sin(floor(seg) * 17.13 + row) * 43758.5453));
    float tw = 0.07 * taper, wq = min(qa, 0.08) + 1e-3;
    float fade = (1.0 - smoothstep(${f3(0.5 / WB_STROKE_RETIRE_PX)}, ${f3(1 / WB_STROKE_RETIRE_PX)}, qa)) * ${o === 0 ? "0.65" : "1.0"};
    wbCarve += vec2(1.0 - smoothstep(tw, tw + wq, abs(fq - 0.42)), 1.0 - smoothstep(0.6 * tw, 0.6 * tw + wq, abs(fq - 0.45 - tw - wq))) * fade;
  }`;
  }).join("\n")}
  wbCarve *= wbOpen;
  // quiet ma far out on a calm sea: the gouges' contrast fades past ${f1(WB_SWELL_FAR_MA.near)} m (by ${f3(WB_SWELL_FAR_MA.hush)} at ${f1(WB_SWELL_FAR_MA.far)} m), never at
  // sea state 2+ or under a storm, never by season
  float wbFarMa = 1.0 - ${f3(WB_SWELL_FAR_MA.hush)} * (1.0 - smoothstep(${f3(WB_SWELL_FAR_MA.calmAmp[0])}, ${f3(WB_SWELL_FAR_MA.calmAmp[1])}, uSea.x)) * (1.0 - storm)
    * smoothstep(${f1(WB_SWELL_FAR_MA.near)}, ${f1(WB_SWELL_FAR_MA.far)}, d);
  // dusk ma: under a low sun on a calm sea the mid/far gouges (and below, the calm glint) broaden into quiet water
  float wbDuskMa = (1.0 - smoothstep(0.10, 0.36, uSunDir.y)) * (1.0 - uNight) * (1.0 - smoothstep(${f3(WB_SWELL_FAR_MA.calmAmp[0])}, ${f3(WB_SWELL_FAR_MA.calmAmp[1])}, uSea.x))
    * (1.0 - storm) * smoothstep(${f1(WB_DUSK_MA.near)}, ${f1(WB_DUSK_MA.far)}, d);
  float wbStrokeK = wbFarMa * (1.0 - ${f3(WB_DUSK_MA.hush)} * wbDuskMa) * mix(1.0, 0.4, uNight) * (1.0 - 0.7 * storm) * (1.0 - 0.76 * slick) * (1.0 - 0.58 * zones.a) * (1.0 - 0.6 * smoothstep(0.3, 0.8, uAtlasMix));
  col *= 1.0 - 0.3 * min(wbCarve.x, 1.0) * wbStrokeK;
  col = mix(col, col * 1.35 + uWbContourCream * 0.03 * daylight / uWbExposure, min(wbCarve.y, 1.0) * 0.5 * wbStrokeK);
  // ---- storm chop (the DEWS storm and its wind, roughened inside the gusts' cat's-paws; never the sea-state
  //      reading, whose broad cream breakers print below): fine wind-torn indigo strokes laid along the wind and
  //      drifting down it on the sea clock (reduced motion freezes it). Derivatives first (uniform control flow)
  vec2 wbWd = uGust.xy / max(length(uGust.xy), 1e-3);
  vec2 wbCq = vec2((dot(xz, wbWd) - ${f1(WB_STORM_CHOP.drift)} * t) / ${f1(WB_STORM_CHOP.cellM)}, dot(xz, vec2(-wbWd.y, wbWd.x)) / ${f1(WB_STORM_CHOP.rowM)});
  float wbCqAa = fwidth(wbCq.y);
  float wbChopK = clamp(storm * (0.45 + 0.55 * clamp(uWeatherSea.y, 0.0, 1.0)) + 0.7 * clamp(gust, 0.0, 1.0), 0.0, 1.0)
    * (1.0 - zones.a) * (1.0 - 0.76 * slick) * smoothstep(6.0, 24.0, coast) * (1.0 - smoothstep(0.83, 0.99, farK)) * (1.0 - smoothstep(0.3, 0.8, uAtlasMix));
  if (wbChopK > 0.002) {
    float chop = wbChop(wbCq, wbCqAa) + 0.6 * wbChop(wbCq * vec2(1.7, 1.9) + vec2(0.37, 0.61), wbCqAa * 1.9);
    col = mix(col, uWbInk * mix(1.0, 0.6, uNight) / max(uWbExposure, 1e-3), clamp(chop, 0.0, 1.0) * wbChopK * ${f3(WB_STORM_CHOP.max)});
  }` : "col += vec3(0.053, 0.144, 0.136) * stroke * (0.39 + 0.23 * shallow + 0.42 * distanceTint) * daylight;"}
  float cloud = ${wb ? "wbCloud" : "hbCloudShadow(xz)"};
  col *= mix(1.0, cloud, 0.45 * daylight);${wb ? "" : `
  col = mix(col, mix(vec3(0.36, 0.54, 0.49), vec3(0.82, 0.45, 0.26), lowSun) * daylight, smoothstep(0.942, 1.0, farK) * 0.46 * (1.0 - storm));`}

  // The stone film and first broken contour rise on the same crest.
  ${SWASH_GLSL}
  float lip = stone + 0.43 * (sw - 0.5) + 0.46 * (fleck.g - 0.5);
  float ring = min(abs(lip - 1.34), abs(lip - 3.5) + 0.09);
  float surf = (1.0 - smoothstep(0.01, 0.19 + min(fwidth(lip), 1.0) * 0.36, ring))
    * smoothstep(0.28, 0.6, coarse.r) * 0.36 * uSea.w * (1.0 - smoothstep(0.85, 3.0, fp));
  float caps = ${wb ? "0.0" : "uSea.z * smoothstep(0.39, 0.82, crest + 0.56 * (fleck.r - 0.54)) * smoothstep(9.0, 50.0, coast)"};
  float reef = zones.r * smoothstep(0.68, 0.86, cos(swPhase + 0.37 * coast)) * smoothstep(0.42, 0.65, fleck.r) * 0.69;
  float fKel = smoothstep(0.16, 0.52, live.r * (0.55 + 0.9 * fleck.r)) * 0.75 * (1.0 - 0.45 * smoothstep(1.0, 2.5, fp));
  float wake = max(fKel, smoothstep(0.05, 0.56, trail * 0.86 + 0.46 * live.g + 0.62 * history.g) * (0.52 + 0.48 * fleck.g));
  float foam = max(max(surf, caps), ${wb ? "reef" : "max(reef, wake)"}) * (1.0 - smoothstep(0.83, 0.99, farK));
  col += vec3(0.035, 0.085, 0.072) * min(1.0, live.r + trail) * daylight;
  col = mix(col, vec3(0.72, 0.91, 0.75) * (0.87 - 0.71 * uNight), clamp(foam, 0.0, 1.0));${wb ? `
  // P2-08 the V-wake prints apart from the surf and reef foam, in the shared wake ink (WB_WAKE_INK: washi cream by day,
  // moon grey-blue by night) ÷ exposure, held under ${WB_WAKE_INK.nightCap} × uWbLadderRef display luminance by night (Law 4)
  float wbWakeK = wake * (1.0 - smoothstep(0.83, 0.99, farK));
  col = mix(col, wbWakeInk(mix(${v3(WB_WAKE_DAY_LIN)}, ${v3(WB_WAKE_NIGHT_LIN)}, clamp(uNight, 0.0, 1.0))), clamp(wbWakeK, 0.0, 1.0));
  // ---- woodblock storm crests (P1-15; they replace the un-exposed legacy caps): on every crest of the one crest
  //      clock, cells ${WB_CREST_CELL_M} m across the swell may each carry a lipped cream spine over a dark Prussian lee trough.
  //      The live share rises strictly with the sea-state reading (uSea.x: realized depegs), never the storm or the
  //      season, and none prints while that reading is unknown or withheld (uWbSeaKnown);
  //      reduced motion freezes uTime, so the field holds still. Derivatives first (uniform control flow)
  float crRow = crestPh * ${(1 / (2 * Math.PI)).toFixed(6)} - 0.25;   // an integer on every crest (height = amp * sin)
  float crCell = wbAc / ${f1(WB_CREST_CELL_M)};
  float crAa = fwidth(crRow), crAaC = fwidth(crCell);
  float crDen = min(${f3(WB_CREST_DENSITY.max)}, max(uSea.x - ${f3(WB_CREST_DENSITY.flat)}, 0.0) * ${f3(WB_CREST_DENSITY.perAmp)}) * step(0.5, uWbSeaKnown);
  if (crDen > 0.001) {
    float crI = floor(crRow + 0.5), cI = floor(crCell);
    float crV = (crRow - crI) * ${f1(WAVES[0]!.length)};   // m from the crest line, + toward the lee (the travelling face)
    float crH = fract(sin(crI * 12.9898 + cI * 78.233) * 43758.5453);
    float crH2 = fract(crH * 7.13 + 0.31), crH3 = fract(crH * 13.7 + 0.57);
    float crS = (fract(crCell) - 0.5 - 0.2 * (crH2 - 0.5)) / ${f3(WB_CREST_LEN / 2)};   // -1 … 1 along the spine
    float crTaper = sqrt(max(1.0 - crS * crS, 0.0));
    float crPx = max(crAa * ${f1(WAVES[0]!.length)}, 1e-3);       // m per pixel across the crest
    // the lip pitches forward at its belly and leans a touch along its length
    float crBow = mix(0.8, 1.8, crH3), crLean = 1.2 * (crH2 - 0.5);
    float crVc = crBow * (1.0 - crS * crS) + crLean * crS;
    float crW = max(${f3(WB_CREST_SPINE_M)} * crTaper, 0.6 * crPx * step(0.05, crTaper));
    float crSpine = (1.0 - smoothstep(crW - 0.5 * crPx, crW + 0.5 * crPx, abs(crV - crVc))) * step(0.05, crTaper);
    float crTW = ${f3(WB_CREST_TROUGH_M / 2)} * crTaper, crTc = crVc + crW + 0.15 + crTW;
    float crTrough = (1.0 - smoothstep(crTW - 0.5 * crPx, crTW + 0.5 * crPx + 0.4, abs(crV - crTc))) * crTaper;
    float crClaw = 0.0;
    float crNear = 1.0 - smoothstep(${f1(WB_CREST_CLAW_M * 0.8)}, ${f1(WB_CREST_CLAW_M)}, uWbRigDist);
    if (uWbDetail > 0.75 && crNear > 0.0) {
      // High only, zoomed in past the Heart (rig distance < ${f1(WB_CREST_CLAW_M)} m; a uniform branch): at most ${WB_CREST_CLAWS} subtle curled
      // claws fall forward from the lip, the second on about half the crests
      for (int k = 0; k < ${WB_CREST_CLAWS}; k++) {
        float ck = (float(k) - 0.5) * 0.9 + 0.12 * (crH3 - 0.5);
        vec2 cp = vec2((crS - ck) * ${f3((WB_CREST_CELL_M * WB_CREST_LEN) / 2)},
          crV - crBow * (1.0 - ck * ck) - crLean * ck - ${f3(WB_CREST_SPINE_M)} * sqrt(1.0 - ck * ck) - 0.55);
        float ring = abs(length(cp) - 0.55) - 0.12;
        float hook = step(cp.y, 0.15) * step(-0.35, cp.x * sign(ck)) * step(float(k) * 0.5, crH2);
        crClaw = max(crClaw, (1.0 - smoothstep(-0.5 * crPx, 0.5 * crPx, ring)) * hook);
      }
      crClaw *= crNear;
    }
    // retire before the rows or cells alias; off the shallows, the lettering, slicks, the far mist and the Atlas
    float crK = step(crH, crDen) * step(abs(crS), 1.0) * smoothstep(9.0, 50.0, coast) * (1.0 - zones.a) * (1.0 - zones.r)
      * (1.0 - 0.76 * slick) * (1.0 - smoothstep(${f3(1 / 14)}, ${f3(1 / 8)}, crAa)) * (1.0 - smoothstep(0.1, 0.2, crAaC))
      * (1.0 - smoothstep(0.83, 0.99, farK)) * (1.0 - smoothstep(0.3, 0.8, uAtlasMix));
    // cream by day (<= ${WB_CREST_DAY_CAP}), moon-grey by night (<= ${WB_CREST_NIGHT_CAP} * uWbLadderRef), display-linear ÷ exposure
    vec3 crC = mix(uWbContourCream, ${glslVec3(WB_CREST_NIGHT)}, uNight);
    crC *= min(1.0, mix(${f3(WB_CREST_DAY_CAP)}, ${f3(WB_CREST_NIGHT_CAP)} * uWbLadderRef, uNight) / max(wbLuma(crC), 1e-4));
    col = mix(col, uWbInk / max(uWbExposure, 1e-3), clamp(crTrough * 0.5 * crK, 0.0, 1.0));
    col = mix(col, crC / max(uWbExposure, 1e-3), clamp(max(crSpine, crClaw) * 0.9 * crK, 0.0, 1.0));
  }
  // ---- woodblock sea: suhama rings at Atlas pitch hand over to the shore swash; static raked fairways. A uniform
  //      branch: every term is 0 at or below uAtlasMix 0.05, so the Passage / Waterline sea never evaluates them
  if (uAtlasMix > 0.05) {
    vec2 suhama = wbSuhama(coastPig, pierK) * smoothstep(0.05, 0.6, uAtlasMix) * (1.0 - zones.r) * daylight * (1.0 - 0.6 * contact);
    col = mix(col, uWbContourJade / uWbExposure, suhama.y * 0.45);
    col = mix(col, uWbContourCream / uWbExposure, suhama.x * 0.8);
    // Atlas calligraphic sea-stream contours: static, undirected, parting at the harbour mouths
    vec2 streams = wbSeaStreams(coastPig, pierK, wbMouth(uv), xz) * smoothstep(0.05, 0.6, uAtlasMix) * (1.0 - zones.r) * daylight * (1.0 - 0.6 * contact);
    col = mix(col, uWbContourJade / uWbExposure, streams.y * 0.6);
    col = mix(col, uWbContourCream / uWbExposure, streams.x * 0.7);
    float rake = wbFairway(uv) * smoothstep(0.15, 0.7, uAtlasMix) * (1.0 - zones.r);
    col = mix(col, col * 1.22 + uWbContourCream * 0.035 / uWbExposure, rake * 0.55);
  }` : ""}

  // Broken glint follows the painted disc. The beacon has its own reach and extinction.
  vec2 ray = uGlintDir.xz / max(length(uGlintDir.xz), 0.001);
  float lat = abs(dot(view / d, vec2(-ray.y, ray.x)) + 0.24 * ripple + 0.014 * (fleck.r - 0.5));
  float column = (1.0 - smoothstep(0.008, 0.085, lat)) * smoothstep(0.57, 0.83, farK) * (1.0 - zones.a);
  float sparkle = smoothstep(0.585, 0.735, 0.59 * dapple.b + 0.41 * dapple.g);
  float flash = ${wb ? "wbRibbons(vec2(p.x * 0.045, (p.y + drift) * 0.6), crestPh, fwidth((p.y + drift) * 0.6)).x * (0.8 + 0.4 * dapple.r)" : "0.64 * stroke * stroke + sparkle * (0.17 + 0.36 * dapple.r)"};
  vec2 rel = xz - uBeamPos.xz, bd = vec2(cos(uBeamAngle), sin(uBeamAngle));
  vec3 glint = uGlintCol * mix(vec3(0.81, 0.63, 0.41), vec3(0.46, 0.59, 0.76), uNight)
    * (column * (0.21 + 0.72 * lowSun) + 0.19 * hbHelioCoin(rel)) * flash * shade * cloud * (1.0 - storm)${wb ? ` * (1.0 - smoothstep(0.25, 0.65, uAtlasMix))
    // sheltered shallows (Wreck Cove): the midday glint hushes so the wrecks and ribs read through clear water
    * (1.0 - ${f3(WB_COVE_GLINT.damp)} * smoothstep(${f3(WB_COVE_GLINT.shoreLo)}, ${f3(WB_COVE_GLINT.shoreHi)}, wbShore) * smoothstep(${f3(WB_COVE_GLINT.sunLo)}, ${f3(WB_COVE_GLINT.sunHi)}, uSunDir.y) * (1.0 - uNight))
    // P1-14: by moonlight the crisp moon path below takes this soft column over, under the one reflection cap
    * (1.0 - smoothstep(0.35, 0.8, uNight)) * (1.0 - ${f3(WB_DUSK_MA.glint)} * wbDuskMa)` : ""};${wb ? `
  // W03 sunbreaks: inside a sunlit patch on a dark sea the brush-ribbon glint returns in warm gold
  glint += mix(uWbGoldPale, uWbContourCream, 0.4) * (wbBreak * flash * (0.3 + 0.7 * column) * 0.16 * shade
    * (1.0 - smoothstep(0.25, 0.65, uAtlasMix))) / max(uWbExposure, 1e-3);
  // ---- woodblock dusk: generous liquid gold down the passage under the low painted sun (aligned to LOW_SUN_TOP 0.36
  //      and masked out in top-down Atlas so midday stays crisp sapphire sea and Atlas stays glare-free)
  float atlasGlare = 1.0 - smoothstep(0.25, 0.65, uAtlasMix);
  float duskLowSun = (1.0 - smoothstep(0.10, 0.36, uSunDir.y)) * (1.0 - uNight);
  float goldK = smoothstep(0.08, 0.35, duskLowSun) * smoothstep(0.05, 0.4, wbLuma(uGlintCol)) * (1.0 - storm) * (1.0 - zones.a) * atlasGlare;
  // P1-14 the moon path: the same broken horizontal brush-ribbons by moonlight, in silver, under the one cap
  float moonMix = smoothstep(0.35, 0.8, uNight);
  float moonK = moonMix * smoothstep(0.02, 0.2, wbLuma(uGlintCol)) * (1.0 - storm) * (1.0 - zones.a) * atlasGlare;
  float pathK = max(goldK, moonK);
  float goldSide = dot(view / d, vec2(-ray.y, ray.x));
  vec2 goldQ = vec2(goldSide * 12.0 + 0.4 * ripple, max(uCameraPos.y, 1.0) / d * 150.0 + 0.55 * ripple + 0.2 * (fleck.g - 0.5));
  // the gusts' cat's-paws shear the ribbons sideways along the wind (frozen with the gust under reduced motion)
  goldQ.x += 0.9 * gust * dot(uGust.xy, vec2(-ray.y, ray.x));
  float goldAa = fwidth(goldQ.y);
  if (pathK > 0.001 && dot(view, ray) > 0.0) {
    float halfW = mix(0.44, 0.05, pow(clamp(farV, 0.0, 1.0), 0.7));
    // p3 dusk ma: a calm sea draws the gold's outer shoulders in (the core, the moon path and rough seas keep theirs)
    float goldCalm = (1.0 - smoothstep(${f3(WB_SWELL_FAR_MA.calmAmp[0])}, ${f3(WB_SWELL_FAR_MA.calmAmp[1])}, uSea.x)) * (1.0 - storm) * (1.0 - moonMix);
    float path = 1.0 - smoothstep(halfW * ${f3(WB_DUSK_GOLD.core)}, halfW * (1.0 - ${f3(WB_DUSK_GOLD.shoulder)} * goldCalm), abs(goldSide + 0.05 * ripple + 0.012 * (fleck.r - 0.5)));
    vec3 rib = wbRibbons(goldQ, crestPh, goldAa);
    float brk = 0.6 + 0.4 * smoothstep(0.3, 0.7, dapple.g + 0.3 * (fleck.b - 0.5));
    float paleK = clamp(0.8 * rib.y + 0.2 * smoothstep(0.5, 0.95, farV), 0.0, 1.0);
    // the solar ribbon's own pigments (OceanSystem: dusk gold, dawn's rose-pearl by the dawn plate's weight); the PSI
    // arc's gold twin keeps uWbGoldDeep
    vec3 goldC = mix(uWbRibbonDeep, uWbGoldPale, paleK);
    vec3 moonC = mix(${glslVec3(WB_MOON_PATH.deep)}, ${glslVec3(WB_MOON_PATH.pale)}, paleK);
    goldC = mix(goldC, moonC * (wbReflCap / wbLuma(moonC)), moonMix);
    float gw = path * brk * pathK * mix(0.5, 1.0, shade) * mix(1.0, cloud, 0.6) * smoothstep(0.02, 0.12, farV);
    col = mix(col, goldC / uWbExposure, clamp(rib.x * gw, 0.0, 1.0) * 0.86);
    col = mix(col, uWbInk / uWbExposure, clamp(rib.z * gw, 0.0, 1.0) * 0.55);
  }
  // ---- DEWS lightning mirror: a Warning / Danger strike lays a silver-indigo brush-ribbon path down the water toward
  //      its azimuth (the gold path's own rows and derivative), the crests facing it licked silver, the Pharos tower a
  //      dark notch; capped at the one night-reflection cap by night, ${WB_FLASH_PATH.dayCap} x the ladder by day. A uniform branch:
  //      it never runs between strikes, and reduced motion zeroes uLightning
  if (uLightning > 0.002) {
    vec2 flD = vec2(sin(uWbFlashAz), -cos(uWbFlashAz));
    float flSide = dot(view / d, vec2(-flD.y, flD.x));
    float flHalf = mix(0.5, 0.07, pow(clamp(farV, 0.0, 1.0), 0.7));
    float flPath = (1.0 - smoothstep(flHalf * 0.3, flHalf, abs(flSide + 0.05 * ripple))) * step(0.0, dot(view, flD));
    vec3 flRib = wbRibbons(vec2(flSide * 10.0 + 0.4 * ripple + 3.1, goldQ.y), crestPh + 1.7, goldAa);
    // the Pharos stands between the eye and the strike: the water beyond its foot, along its bearing, stays dark
    vec2 toP = uBeamPos.xz - uCameraPos.xz;
    float dP = max(length(toP), 1.0);
    float pSide = dot(view / d - toP / dP, vec2(-flD.y, flD.x));
    float flNotch = 1.0 - (1.0 - smoothstep(9.0 / dP, 16.0 / dP, abs(pSide))) * smoothstep(dP * 0.97, dP * 1.03, d) * step(-100.0, uBeamPos.y);
    float flCap = mix(${f3(WB_FLASH_PATH.dayCap)}, ${f3(WB_NIGHT_REFLECTION_CAP)}, smoothstep(0.35, 0.8, uNight)) * uWbLadderRef;
    vec3 flC = mix(${glslVec3(WB_FLASH_PATH.deep)}, ${glslVec3(WB_FLASH_PATH.pale)}, clamp(0.75 * flRib.y + 0.25 * smoothstep(0.5, 0.95, farV), 0.0, 1.0));
    flC *= flCap / wbLuma(flC);
    float flK = clamp(uLightning, 0.0, 1.0) * flNotch * (1.0 - zones.a) * atlasGlare * smoothstep(0.02, 0.12, farV);
    col = mix(col, flC / max(uWbExposure, 1e-3), clamp(flRib.x * flPath * flK, 0.0, 1.0) * 0.82);
    float flCrest = smoothstep(0.5, 0.9, crest) * max(dot(N.xz, -flD) * 4.0, 0.0) * (1.0 - smoothstep(flHalf, flHalf * 2.2, abs(flSide)));
    col = mix(col, flC / max(uWbExposure, 1e-3), clamp(flCrest * flK, 0.0, 1.0) * 0.45);
  }
  // ---- recovery rainbow feet: a genuine DEWS recovery bow's legs (Rainbow: centre uWbBow.xyz, radius uWbBow.w deg)
  //      mirror into the water just under the horizon as broken three-band mineral ribbons (the gold path's rows), never
  //      past ${WB_BOW_FEET_DEG} deg down; the moonbow goes silver, under the one night-reflection cap
  if (uWbBowK.x > 0.003) {
    vec3 vd = normalize(vec3(view.x, -max(uCameraPos.y, 1.0), view.y));
    vec3 rd = vec3(vd.x, -vd.y, vd.z);
    float bowR = degrees(acos(clamp(dot(rd, uWbBow.xyz), -1.0, 1.0))) / max(uWbBow.w, 1.0);
    float bx = (1.0 - bowR) / 0.085;
    float bowEdge = smoothstep(-0.06, 0.06, bx) * (1.0 - smoothstep(0.94, 1.06, bx));
    vec3 bowC = mix(mix(${glslVec3(WB_BOW_BANDS[0])}, ${glslVec3(WB_BOW_BANDS[1])}, smoothstep(0.2933, 0.3733, bx)), ${glslVec3(WB_BOW_BANDS[2])}, smoothstep(0.6267, 0.7067, bx));
    bowC = mix(bowC, vec3(wbLuma(bowC)) * vec3(0.92, 0.97, 1.08), uWbBowK.y * 0.82);
    float feet = 1.0 - smoothstep(${f3(Math.sin((WB_BOW_FEET_DEG * 0.4) * DEG))}, ${f3(Math.sin(WB_BOW_FEET_DEG * DEG))}, rd.y);
    vec3 bowRib = wbRibbons(vec2(goldSide * 9.0 + 0.4 * ripple + 7.7, goldQ.y), crestPh + 0.9, goldAa);
    float bowK = clamp(uWbBowK.x, 0.0, 1.0) * bowEdge * feet * (0.35 + 0.65 * bowRib.x) * (1.0 - zones.a) * atlasGlare * smoothstep(0.02, 0.1, farV);
    vec3 bowLit = bowC * mix(0.42, ${f3(WB_NIGHT_REFLECTION_CAP)} * uWbLadderRef / max(wbLuma(bowC), 1e-3), smoothstep(0.35, 0.8, uNight));
    col = mix(col, bowLit / max(uWbExposure, 1e-3), clamp(bowK, 0.0, 1.0) * 0.5);
  }` : ""}
#ifndef HB_LITE
  if (uWindowGlow > 0.015) {
    vec2 stepV = view / max(20.0, uCameraPos.y);
    vec2 bend = right * ((fleck.b - 0.5) * 0.91 + 1.8 * ripple);
    vec3 light = vec3(0.0);
    for (int j = 0; j < 3; j++) {
      vec2 hit = xz + stepV * ${wb ? "(0.4 + float(j) * 0.5) + bend * 0.5" : "(0.76 + float(j) * 2.3) + bend"};
      vec2 q = (hit - uPoolBounds.xy) * uPoolBounds.zw;
      // The pool texture holds daytime anchors too. Use the same ignition as the receiving stone.
      vec4 pool = texture2D(uPoolTex, clamp(q, 0.0, 1.0));
      float rank = hbLampRank(vec3(hit.x, pool.a, hit.y), 0.5);
      float lit = smoothstep(0.02, 0.55, hbLampGlow(uWindowGlow, rank));
      light += pool.rgb * inside(q) * lit * uLampFar${wb ? " * (1.0 - 0.3 * float(j))" : ""};
      if (uDynPool.x > 0.001) {
        vec2 v = (xz + stepV * ${wb ? "(0.35 + float(j) * 0.45) + bend * 0.5" : "(0.66 + float(j) * 1.22) + bend"} - uDynPoolBounds.xy) / (uDynPoolBounds.zw - uDynPoolBounds.xy);
        light += texture2D(uDynPoolTex, clamp(v, 0.0, 1.0)).rgb * inside(v) * uDynPool.x;
      }
    }
    for (int i = 0; i < ${MAX_NIGHT_GLINTS}; i++) {
      if (float(i) >= uNightGlintCount) break;
      vec4 pos = uNightGlintPos[i];${wb ? `
      // woodblock: a short column of bars hugging the water right below the lamp, running toward the viewer (a
      // screen-vertical line through the lamp's foot), fading fast with distance from it: never a detached oval
      vec2 toCam = uCameraPos.xz - pos.xz;
      vec2 cdir = toCam / max(length(toCam), 1.0);
      vec2 rl = xz + bend * 0.35 - pos.xz;
      float along = dot(rl, cdir), across = dot(rl, vec2(-cdir.y, cdir.x));
      float reach = min(min(pos.w, ${f1(WB_GLINT_REACH_M)}), 3.0 + min(pos.y, 10.0) * length(stepV) * 0.6);
      float halfW = pos.w / 18.0 * (0.75 + 0.35 * clamp(along / max(reach, 1.0), 0.0, 1.0));
      float colK = (1.0 - smoothstep(0.5, 1.0, abs(across) / max(halfW, 0.5)))
        * smoothstep(-2.5, 0.5, along) * (1.0 - smoothstep(0.3 * reach, reach, along));
      light += uNightGlintCol[i].rgb * colK;` : `
      vec2 offset = (xz + bend + stepV * pos.y - pos.xz) / max(pos.w, 1.0);
      vec2 brush = vec2(dot(offset, right) * 18.0, dot(offset, front) * 4.0);
      light += uNightGlintCol[i].rgb * (1.0 - smoothstep(0.0, 1.0, dot(brush, brush)));`}
    }
    ${wb ? "vec3 wbGl = " : "col += "}${wb ? "min(light / (1.0 + light), vec3(0.55))" : "light / (1.0 + light)"} * ${wb ? "(0.006 + 0.2 * wbRibbons(vec2(p.x * 0.075, (p.y + drift) * 0.9), crestPh, fwidth((p.y + drift) * 0.9)).x)" : "(0.014 + 0.17 * stroke + 0.093 * smoothstep(0.48, 0.74, dapple.g))"} * uWindowGlow;${wb ? `
    // P1-14: the lantern glints lift the water they land on to at most the one night-reflection cap (display Y)
    wbGl *= min(1.0, max(wbReflCap / max(uWbExposure, 1e-3) - wbLuma(col), 0.0) / max(wbLuma(wbGl), 1e-5));
    col += wbGl;` : ""}
  }
#endif
  float along = dot(rel, bd);
  float spread = dot(rel, vec2(-bd.y, bd.x)) / (3.5 + max(0.0, along) * tan(uBeamShape.y) * 2.0);
  vec3 beam = uBeamCol * smoothstep(12.0, 74.0, along) * exp(-spread * spread - max(0.0, along) / max(2.0, uBeamShape.x * 0.55)) * (0.014 + 0.072 * stroke + 0.025 * sparkle);${wb ? `
  // ---- the beam's calligraphic reach on the water (analytical: never occluded): brush-ribbons across the beam on the
  //      one crest clock, ending in a crisp tapered brushmark at exactly L = uBeamShape.x, nothing past it. By night
  //      the reflection lifts the water to at most the one night-reflection cap. Derivatives first (uniform control flow)
  float bmL = uBeamShape.x, bmPx = max(fwidth(along), 1e-3);
  vec2 bmQ = vec2(dot(rel, vec2(-bd.y, bd.x)) / 6.0, along / ${f1(WB_BEAM_REACH.rowM)});
  float bmAa = fwidth(bmQ.y);
  // a uniform branch: an unlit (or withheld) beam prints nothing on the water
  if (wbLuma(uBeamCol) > 1e-5) {
    vec3 bmRib = wbRibbons(bmQ, crestPh, bmAa);
    float bmWedge = exp(-spread * spread);
    float bmEnv = smoothstep(12.0, 74.0, along) * bmWedge * mix(1.0, 0.5, clamp(along / max(bmL, 1.0), 0.0, 1.0))
      * (1.0 - smoothstep(bmL - ${f3(WB_BEAM_REACH.markM * 2)} - bmPx, bmL - ${f3(WB_BEAM_REACH.markM * 2)} + bmPx, along));
    float bmTaper = 1.0 - smoothstep(0.55, 1.25, abs(spread));
    float bmW = ${f3(WB_BEAM_REACH.markM / 2)} * (0.35 + 0.65 * bmTaper);
    float bmMark = (1.0 - smoothstep(bmW - bmPx, bmW + bmPx, abs(along - bmL + ${f3(WB_BEAM_REACH.markM / 2)}))) * step(0.02, bmTaper) * bmTaper;
    beam = uBeamCol * (bmEnv * (0.012 + 0.07 * bmRib.x) + 0.09 * bmMark) * (1.0 - 0.6 * bmRib.z);
    // ---- Alexandrian shadow spokes: the fire's 360-degree spill on the night water past the gallery floor's shadow,
    //      carved by the eight tholos columns (razor-crisp, static masonry) and cut off in the lee of the major islands;
    //      it swells toward the loom's bearing, so the spokes wheel with the beam (reduced motion holds the sweep). A
    //      uniform branch: no map taps by day, in the Atlas, or before the beam has baked the map
    if (uSpokesOn > 0.5 && uNight > 0.35 && uAtlasMix < 0.8 && uBeamPos.y > -100.0) {
      vec3 bmRel = vec3(rel.x, -max(uBeamPos.y, 1.0), rel.y);
      float bmR = length(rel);
      float bmLobe = 0.35 + 0.65 * pow(max(dot(rel / max(bmR, 1.0), bd), 0.0), 3.0);
      float bmFan = hbSpokeVis(bmRel) * hbSpokeLee(rel, bmR) * bmLobe
        * exp(-max(bmR - 200.0, 0.0) / 260.0) * smoothstep(0.35, 0.8, uNight) * (1.0 - smoothstep(0.35, 0.8, uAtlasMix));
      beam += uBeamCol * 0.022 * bmFan * (0.6 + 0.4 * bmRib.x);
    }
  } else beam = vec3(0.0);
  beam *= mix(1.0, min(1.0, max(wbReflCap / max(uWbExposure, 1e-3) - wbLuma(col), 0.0) / max(wbLuma(beam), 1e-5)), smoothstep(0.35, 0.8, uNight));` : ""}
  col = max(col + beam + glint, vec3(0.0)) * (1.0 - 0.68 * contact);
  // Rain erases the distant waterline into the same air as the bottom of the sky card.
  col = mix(col, uHaze, storm * 0.93 * smoothstep(0.88, 1.0, farK));${wb ? `
  // ---- mirrored Heptastadion: the arch and its piers darken the open water beneath the span in Prussian indigo,
  //      clipped to the water and broken by the shared crest phase; once the arch lamps are actually lit (night and
  //      window glow: never by day or at an unlit dusk) each hangs short crisp amber bars at the one night-reflection
  //      cap, ${ARCH_LAMP_CAP.toFixed(2)} * uWbLadderRef finished linear luminance (Law 4)
  vec2 archM = wbArchMirror(xz, crestPh, ripple) * smoothstep(0.5, 3.0, coast) * (1.0 - smoothstep(0.35, 0.8, uAtlasMix)) * (1.0 - 0.6 * contact);
  col = mix(col, col * vec3(${ARCH_MIRROR_INDIGO.map(f3).join(", ")}), archM.x * mix(0.55, 0.4, uNight) * (1.0 - 0.5 * storm));
  vec3 archAmber = ${glslVec3(ARCH_LAMP_AMBER)};
  float archLit = smoothstep(${f3(ARCH_LAMP_NIGHT[0])}, ${f3(ARCH_LAMP_NIGHT[1])}, uNight);
  col = mix(col, archAmber * (wbReflCap / wbLuma(archAmber)) / max(uWbExposure, 1e-3), clamp(archM.y, 0.0, 1.0) * 0.7 * archLit * (1.0 - 0.6 * storm));
  // storm: the sea dissolves into the same mist the painted storm sky starts from (no knife-edge seam). D3-04: on v3
  // uHaze IS the dome's horizon pigment ÷ uWbExposure (SkySystem publishHorizonHaze), so this scene-linear sea meets
  // the sky 1:1 after the composite's exposure, night storms included
  col = mix(col, uHaze, storm * 0.9 * smoothstep(0.5, 1.0, farV));
  // P1-07 One Horizon: calm or storm, the far sea dissolves into the very pigment the dome's horizon starts from
  // (display-linear, so ÷ exposure; before the aizuri-e, like the dome) on a wide perspective-graceful fade landing on
  // exactly 1 at uHorizonDist, where Low's static grid ends: no strip, no seam; never across the top-down Atlas chart
  float hzK = smoothstep(${f3(WB_ONE_HORIZON.start)}, 1.0, farK) * (1.0 - smoothstep(${f3(WB_ONE_HORIZON.atlas[0])}, ${f3(WB_ONE_HORIZON.atlas[1])}, uAtlasMix));
  col = mix(col, uWbHorizonHaze / max(uWbExposure, 1e-3), hzK * hzK);
  // DEWS aizuri-e on the decorative sea; then the analytical layers it must never touch
  float wbSat = mix(uAizuriSat, 1.0 - ${f3(1 - DEWS_AIZURI_SAT.WARNING)} * wbDeckStorm, wbFrontW);
  col = wbAizuri(col, mix(wbSat, 1.0, 0.75 * wbBreak));
  // the engraved PSI compass arc: warm-gold twin hairline, then the Prussian-ink hairline and its degree ticks
  float psiGold;
  float psiInk = wbPsiArc(xz, coast, psiGold);
  col = mix(col, uWbGoldDeep * mix(1.0, 0.45, uNight) / uWbExposure, psiGold * 0.7);
  col = mix(col, uWbInk / uWbExposure, psiInk * 0.78);
  // yesterday's reach: a static engraved dashed hairline at the PSI 24 h average's reach (uPsiAvgR.x m; hidden while
  // that average is unknown), lit where the beam passes over it and whole in the Atlas; it retires as one pixel comes
  // to span ${WB_BEAM_REACH.retirePx[0]}..${WB_BEAM_REACH.retirePx[1]} m (fwidth) and fades near land, like the arc
  float avR = length(xz - uBeamPos.xz), avPx = max(fwidth(avR), 1e-3);
  float avA = atan(xz.x - uBeamPos.x, -(xz.y - uBeamPos.z)) * uPsiAvgR.x / ${f1(WB_BEAM_REACH.dashM)};
  float avDash = 1.0 - smoothstep(0.42, 0.58, abs(fract(avA) - 0.5) * 2.0);
  float avOn = uPsiAvgR.y * uPsiOn * step(-100.0, uBeamPos.y) * smoothstep(${f1(PSI_ARC_LAND_M[0])}, ${f1(PSI_ARC_LAND_M[1])}, coast)
    * (1.0 - smoothstep(${f1(WB_BEAM_REACH.retirePx[0])}, ${f1(WB_BEAM_REACH.retirePx[1])}, avPx))
    * max(0.75 * smoothstep(${PSI_ARC_ATLAS.toFixed(2)}, ${(PSI_ARC_ATLAS + 0.15).toFixed(2)}, uAtlasMix), 0.5 * exp(-spread * spread) * step(0.0, along));
  float avLine = (1.0 - smoothstep(0.35 * avPx, 1.1 * avPx, abs(avR - uPsiAvgR.x))) * avDash * avOn;
  col = mix(col, mix(uWbInk, uWbContourCream * 0.35, uNight) / uWbExposure, avLine);
  // the Shoals reef, cut like a woodblock (never a geometric bullseye): an organic asymmetric shelf — hand-cut
  // scalloped suhama edges swelling into a broad north-west bulge and an elongated north-west shoal spit along the
  // reef stacks' arc — steps from a warm sunlit ivory crescent sandbar (its hollow a sea-glass lagoon) through the pale
  // sea-glass reef holding every anchored hull and the jade lip, down a stepped mineral jade drop-off to the Prussian
  // sea, crisp carved keylines at every step; Hokusai ivory foam-crest curls break round the lip and the reef stacks
  // (coast SDF). By night one moonlit celadon plate, under a storm aizuri slate: >= 3:1 behind the dark hulls (Law 5)
  vec2 sh = (xz - uWbShoals.xy) / max(uWbShoals.z, 1.0);
  float shR = length(sh), shA = atan(sh.y, sh.x), grain = 0.07 * (coarse.g - 0.5) + 0.035 * (coarse.b - 0.5);
  float dCore = wbSandbar(sh, shA, 1.6 * grain);
  float dReef = shR - wbReefEdge(${reefEdge("reef")}, shA, grain);
  float dLip = shR - wbReefEdge(${reefEdge("lip")}, shA, 0.7 * grain);
  float rpx = max(fwidth(shR), 1e-4), cpx = max(fwidth(coast), 1e-3);
  float inLip = 1.0 - smoothstep(-rpx, rpx, dLip), inReef = 1.0 - smoothstep(-rpx, rpx, dReef), inCore = 1.0 - smoothstep(-rpx, rpx, dCore);
  vec3 lipC = vec3(${SHOALS_LIP_LINEAR.map((v) => v.toFixed(4)).join(", ")}), dropC = ${glslVec3(SHOALS_PIGMENTS.dropOff)};
  // each tier grades a touch paler toward the sandbar (bokashi within the block); the reef mottles into sand on the flats
  vec3 shelf = lipC * (1.0 + 0.12 * (1.0 - smoothstep(0.0, 0.08, -dLip)));
  shelf = mix(shelf, mix(uWbShelfA, uWbShelfB, 0.2 * smoothstep(0.55, 0.85, fleck.g + 0.2 * reef) + 0.18 * (1.0 - smoothstep(0.0, 0.3, -dReef - 0.25))), inReef);
  shelf = mix(shelf, uWbShelfB, inCore);
  // Law 4 / 5: by moonlight each tier's value is pulled toward the sandbar's (one moonlit plate) and settles into
  // silver-celadon, dimmed; under a storm deck it contracts into aizuri-e slate-aqua (hue only), dimmed by day
  float shelfY = wbLuma(shelf);
  float plateY = mix(shelfY, mix(shelfY, wbLuma(uWbShelfB), ${SHOALS_NIGHT_PLATE.toFixed(2)}), uNight);
  shelf *= plateY / max(shelfY, 1e-4);
  vec3 moonSilver = ${glslVec3(SHOALS_MOON_SILVER)}, stormAqua = ${glslVec3(SHOALS_STORM_AQUA)};
  shelf = mix(shelf, moonSilver * (plateY / wbLuma(moonSilver)), ${SHOALS_MOON_SILVER_MIX.toFixed(2)} * uNight);
  shelf = mix(shelf, wbAizuri(stormAqua * (plateY / wbLuma(stormAqua)), 0.55), 0.7 * storm);
  float shoalsNight = mix(1.0, ${SHOALS_NIGHT_VALUE.toFixed(2)}, uNight);
  shelf *= shoalsNight;
  // Law 5 moon bokashi: by moonlight the plate brightens toward the moon and dims away from it (±${SHOALS_MOON_BOKASHI.toFixed(2)}); its dim
  // side still prints >= ${SHOALS_NIGHT_FLOOR} display Y on the jade lip the bows reach
  shelf *= 1.0 + ${SHOALS_MOON_BOKASHI.toFixed(2)} * clamp(dot(sh, ray), -1.0, 1.0) * uNight;
  float shoalsStorm = mix(1.0, ${SHOALS_STORM_VALUE.toFixed(2)}, storm * (1.0 - uNight));
  shelf *= shoalsStorm;
  // the shelf holds >= ${SHOALS_DAY_COVER} cover in any weather (a storm dims it, never thins it): distressed hulls keep 3.2:1
  float shelfK = inLip;
  // seaward of the lip: one stepped mineral jade drop-off band, then a soft bokashi into the Prussian sea
  float inDrop = (1.0 - inLip) * (1.0 - smoothstep(${f3(SHOALS_DROP_OFF)} - rpx, ${f3(SHOALS_DROP_OFF)} + rpx, dLip));
  float halo = (1.0 - inLip) * (1.0 - smoothstep(0.0, ${f3(SHOALS_DROP_OFF + 0.16)}, dLip)) * (1.0 - storm * 0.5);
  col = mix(col, dropC * shoalsNight * shoalsStorm / uWbExposure, max(halo * 0.35, inDrop * 0.75 * (1.0 - storm * 0.4)));
  col = mix(col, shelf / uWbExposure, shelfK * mix(${SHOALS_DAY_COVER.toFixed(2)}, ${SHOALS_NIGHT_COVER.toFixed(2)}, uNight));
  // crisp carved suhama keylines where the tiers meet (and at the drop-off's foot). Law 5: by moonlight the tier
  // keylines inside the lip are cut pale (moon-silver), never dark, so the plate floor holds round every hull
  float keyline = (1.0 - smoothstep(0.35 * rpx, 1.2 * rpx, abs(dReef))) * 0.55 + (1.0 - smoothstep(0.35 * rpx, 1.2 * rpx, abs(dCore))) * 0.4;
  float keyFoot = (1.0 - smoothstep(0.35 * rpx, 1.2 * rpx, abs(dLip - ${f3(SHOALS_DROP_OFF)}))) * 0.35;
  vec3 keyInk = lipC * 0.5 * shoalsNight * shoalsStorm;
  col = mix(col, mix(keyInk, moonSilver * (${SHOALS_KEY_NIGHT_Y.toFixed(3)} / wbLuma(moonSilver)), uNight) / uWbExposure, min(keyline, 1.0) * (1.0 - storm * 0.5));
  col = mix(col, keyInk / uWbExposure, min(keyFoot, 1.0) * (1.0 - storm * 0.5));
  // Hokusai foam-crest curls: two ranks breaking round the lip, and hooked arcs curling round the reef stacks
  float ph = fract(shA * ${(SHOALS_CURLS / (2 * Math.PI)).toFixed(4)} + 0.35 * coarse.r);
  float ph2 = fract(ph + 0.5 + 0.2 * coarse.g);
  float curl = (1.0 - smoothstep(0.35 * rpx, 1.3 * rpx, abs(dLip - 0.012 - 0.05 * ph * ph))) * step(ph, 0.8);
  curl = max(curl, 0.6 * (1.0 - smoothstep(0.35 * rpx, 1.3 * rpx, abs(dLip - ${SHOALS_CURL_RANK.toFixed(3)} - 0.04 * ph2 * ph2))) * step(ph2, 0.7));
  float sPh = fract(shA * ${((SHOALS_CURLS * 1.5) / (2 * Math.PI)).toFixed(4)} + 0.18 * coast + 0.3 * coarse.b);
  curl = max(curl, (1.0 - smoothstep(0.4 * cpx, 1.4 * cpx, abs(coast - 1.8 - 3.0 * sPh * sPh))) * step(sPh, 0.72) * inLip * (1.0 - smoothstep(6.0, 9.0, coast)));
  col = mix(col, uWbContourCream * mix(1.0, 0.35, uNight) / uWbExposure, curl * 0.85 * (1.0 - storm * 0.6) * smoothstep(0.0, 0.35, uAtlasMix + 0.25));
  // Law 4 bright-side soft shoulder (after the bokashi, keylines and curls): by night nothing inside the lip prints
  // over the decorative-lantern rung; an exponential shoulder from ${SHOALS_NIGHT_KNEE} of it, the trough and glass floor untouched
  float shCap = ${f3(NIGHT_LUMINANCE_LADDER.decorativeLanternMax)} * uWbLadderRef, shKnee = ${f3(SHOALS_NIGHT_KNEE)} * shCap, shRoom = shCap - shKnee;
  float shY = wbLuma(col) * uWbExposure;
  float shTo = shKnee + shRoom * (1.0 - exp(-max(shY - shKnee, 0.0) / max(shRoom, 1e-4)));
  col *= mix(1.0, min(shY, shTo) / max(shY, 1e-5), inLip * uNight);` : ""}
  if (uDebug == 1.0) col = vec3(trail, live.r, live.g);
  if (uDebug == 2.0) col = sdf;
  if (uDebug == 3.0) col = jade;
  if (uDebug == 5.0) col = vec3(surf, reef, foam);
  if (uDebug == 6.0) col = glint + beam;
  if (uDebug == 7.0) col = vec3(slick, contact, zones.a);
  if (uDebug == 8.0) col = vec3(shade);${wb ? `
  // the Koi Lagoon's printed disc owns its water: every derivative and implicit tap above has run (uniform control
  // flow), so the hole discards last, just before the outputs
  if (uWbKoiHole.z > 0.0 && length((vWorld.xz - uWbKoiHole.xy) * uWbKoiHole.zw) < ${WB_KOI_HOLE_INSET.toFixed(3)}) discard;` : ""}
  gl_FragColor = vec4(col, 1.0);${wb ? `
#ifndef HB_LITE
  gInk = wbInkTexel(mat3(viewMatrix) * N, 1.0, 0.0, 0.0, 0.0, 0.0);
#endif` : ""}
}`;
}

export const OCEAN_SURFACE = oceanSurface();
export const OCEAN_SURFACE_WOODBLOCK = oceanSurface(true);
