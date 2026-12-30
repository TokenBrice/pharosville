/**
 * The woodblock sea's CPU spec (surface.ts prints it): the pigments, tiers, spacings and caps its GLSL interpolates, and
 * the CPU twins of its hushes, crests, haze and night shoulder. No shader text lives here.
 */
import { NIGHT_LUMINANCE_LADDER } from "../../world/woodblock-palette";
import { linearOf } from "../../world/shaders/woodblock";
import { WB_WAKE_INK } from "../wake";
import { swellPhase } from "../waves";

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

/** CPU twin of wbCrestPhase (sea time t). */
export function crestPhase(x: number, z: number, t: number): number {
  return swellPhase(x, z, t) + 0.8 * Math.sin(0.021 * x - 0.017 * z + 0.37 * t);
}

/** The shared wake ink's linear pigments (WB_WAKE_INK, the collars' and spray's own), for the sea's V-wake. */
export const WB_WAKE_DAY_LIN = linearOf(WB_WAKE_INK.day);
export const WB_WAKE_NIGHT_LIN = linearOf(WB_WAKE_INK.night);
/**
 * P2 koi hole: the woodblock sea discards inside the Koi Lagoon's ellipse (OceanSystem.setKoiLagoon, uWbKoiHole =
 * centre x, z, 1/rx, 1/rz; 1/rx = 0 disables) so no damped swell crest ever pokes through the flat printed lagoon
 * disc (+0.04 m, under the lotus pads). The hole is inset to this normalised radius, inside the disc's rim polygon
 * (the bank's 56 stations: its chord midpoints reach no lower than ~0.9965 of the ellipse on the shipped lagoon), so
 * the sea still overlaps the disc's edge and no 1-px gap ever opens along the stone bank.
 */
export const WB_KOI_HOLE_INSET = 0.995;
