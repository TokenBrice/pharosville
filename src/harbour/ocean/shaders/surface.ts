import { LAMP_WAVE_GLSL } from "../../lights/lamp-wave";
import { MAX_NIGHT_GLINTS } from "../../lights/dyn-pool";
import { CLOUD_SHADOW_GLSL } from "../../sky/cloud-shadow";
import { GUST_GLSL } from "../../weather/gust";
import { SWASH_GLSL } from "../../world/runup";
import { SUN_SHADOW_GLSL } from "../../world/sun-shadow";
import { SEA_HELIO_GLSL } from "../sea-helio";
import { SWELL_DIR, swellPhase, wavesGLSL } from "../waves";
import { linearOf, WB_INK_GLSL, WB_TONE_GLSL } from "../../world/shaders/woodblock";
import { NIGHT_LUMINANCE_LADDER } from "../../world/woodblock-palette";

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
 * Woodblock night Shoals: the shelf value at full night (Law 4: under Phase 3's 0.3 — a luminous moonlit silver-
 * celadon, never a backlit pool). By moonlight each tier's value is first pulled SHOALS_NIGHT_PLATE of the way toward
 * the ivory sandbar's (one moonlit plate), so the dark distressed hulls moored on it keep >= 3:1 (Law 5).
 */
export const SHOALS_NIGHT_VALUE = 0.20;
export const SHOALS_NIGHT_PLATE = 0.90;
/**
 * Shelf coverage over the sea, by day and by night: whatever the weather (a storm dims the shelf's value, never its
 * coverage), so dark distressed hulls keep >= 3.2:1 on the reef even in a full night storm (Law 5).
 */
export const SHOALS_DAY_COVER = 0.9;
export const SHOALS_NIGHT_COVER = 0.94;
/** The moonlit silver-celadon the night shelf settles into (at its own value). */
export const SHOALS_MOON_SILVER = "#b9d3c9";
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
 * ARCH_LAMP_SHEAR m on a crest, and holds a finished linear luminance of ARCH_LAMP_CAP — well inside Law 4 (<= 0.165,
 * a quarter of the finished beacon) and under the ladder's decorative lantern.
 */
export const ARCH_LAMP_AMBER = "#ffc27a";
export const ARCH_LAMP_CAP = 0.15;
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
const DEG = Math.PI / 180;

/** v3 woodblock sea: pars (static fairways, suhama rings, sea streams, PSI arc, brush-ribbons, arch mirror) + ink. */
const WOODBLOCK_SEA_PARS = /* glsl */ `
#ifndef HB_LITE
layout(location = 1) out highp vec4 gInk;
#endif
uniform float uAtlasMix, uWbExposure, uFairwaysOn, uPsiOn, uHorizonDepr, uWbArchRail;
uniform vec2 uPsiSector;
uniform vec4 uWbShoals, uWbArch, uWbArchSpan, uWbArchProf, uWbArchLamp;
uniform vec3 uWbContourCream, uWbContourJade, uWbInk, uWbShelfA, uWbShelfB, uWbGoldDeep, uWbGoldPale;
uniform sampler2D uFairways;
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
  float storm = max(smoothstep(0.25, 0.84, uWeatherSea.x), uPrecip.x);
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
  vec2 gr = vec2(texture2D(uSdf, clamp(uv + vec2(3.0, 0.0) * su, 0.0, 1.0)).r,
                 texture2D(uSdf, clamp(uv + vec2(0.0, 3.0) * su, 0.0, 1.0)).r) * 128.0 - 64.0 - c0;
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
  jade = mix(jade, ${glslVec3(WB_SEA_STORM)}, storm * 0.76);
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
  float wbAl = dot(xz, vec2(${f3(SWELL_DIR[0])}, ${f3(SWELL_DIR[1])})), wbAc = dot(xz, vec2(${f3(-SWELL_DIR[1])}, ${f3(SWELL_DIR[0])}));
  vec2 wbCarve = vec2(0.0);
${WB_SWELL_STROKES_M.map((m, o) => `  {
    float q = wbAl / ${f1(m)} + 0.35 * sin(wbAc / ${f1(m * 2.7)} + ${f1(1.3 * o)}) + 0.05 * sin(crestPh);
    float qa = fwidth(q), row = floor(q), fq = fract(q);
    float hq = fract(sin(row * 37.71 + ${f1(5.3 * o)}) * 43758.5453);
    float seg = wbAc / (${f1(m)} * mix(3.0, 6.0, hq)) + hq * 11.0;
    float taper = sin(3.14159 * fract(seg)) * step(0.35, fract(sin(floor(seg) * 17.13 + row) * 43758.5453));
    float tw = 0.07 * taper, wq = min(qa, 0.08) + 1e-3;
    float fade = (1.0 - smoothstep(${f3(0.5 / WB_STROKE_RETIRE_PX)}, ${f3(1 / WB_STROKE_RETIRE_PX)}, qa)) * ${o === 0 ? "0.65" : "1.0"};
    wbCarve += vec2(1.0 - smoothstep(tw, tw + wq, abs(fq - 0.42)), 1.0 - smoothstep(0.6 * tw, 0.6 * tw + wq, abs(fq - 0.45 - tw - wq))) * fade;
  }`).join("\n")}
  float wbStrokeK = mix(1.0, 0.4, uNight) * (1.0 - 0.7 * storm) * (1.0 - 0.76 * slick) * (1.0 - 0.58 * zones.a) * (1.0 - 0.6 * smoothstep(0.3, 0.8, uAtlasMix));
  col *= 1.0 - 0.3 * min(wbCarve.x, 1.0) * wbStrokeK;
  col = mix(col, col * 1.35 + uWbContourCream * 0.03 * daylight / uWbExposure, min(wbCarve.y, 1.0) * 0.5 * wbStrokeK);` : "col += vec3(0.053, 0.144, 0.136) * stroke * (0.39 + 0.23 * shallow + 0.42 * distanceTint) * daylight;"}
  float cloud = hbCloudShadow(xz);
  col *= mix(1.0, cloud, 0.45 * daylight);${wb ? "" : `
  col = mix(col, mix(vec3(0.36, 0.54, 0.49), vec3(0.82, 0.45, 0.26), lowSun) * daylight, smoothstep(0.942, 1.0, farK) * 0.46 * (1.0 - storm));`}

  // The stone film and first broken contour rise on the same crest.
  ${SWASH_GLSL}
  float lip = stone + 0.43 * (sw - 0.5) + 0.46 * (fleck.g - 0.5);
  float ring = min(abs(lip - 1.34), abs(lip - 3.5) + 0.09);
  float surf = (1.0 - smoothstep(0.01, 0.19 + min(fwidth(lip), 1.0) * 0.36, ring))
    * smoothstep(0.28, 0.6, coarse.r) * 0.36 * uSea.w * (1.0 - smoothstep(0.85, 3.0, fp));
  float caps = uSea.z * smoothstep(0.39, 0.82, crest + 0.56 * (fleck.r - 0.54)) * smoothstep(9.0, 50.0, coast);
  float reef = zones.r * smoothstep(0.68, 0.86, cos(swPhase + 0.37 * coast)) * smoothstep(0.42, 0.65, fleck.r) * 0.69;
  float fKel = smoothstep(0.16, 0.52, live.r * (0.55 + 0.9 * fleck.r)) * 0.75 * (1.0 - 0.45 * smoothstep(1.0, 2.5, fp));
  float wake = max(fKel, smoothstep(0.05, 0.56, trail * 0.86 + 0.46 * live.g + 0.62 * history.g) * (0.52 + 0.48 * fleck.g));
  float foam = max(max(surf, caps), max(reef, wake)) * (1.0 - smoothstep(0.83, 0.99, farK));
  col += vec3(0.035, 0.085, 0.072) * min(1.0, live.r + trail) * daylight;
  col = mix(col, vec3(0.72, 0.91, 0.75) * (0.87 - 0.71 * uNight), clamp(foam, 0.0, 1.0));${wb ? `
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
    * (1.0 - ${f3(WB_COVE_GLINT.damp)} * smoothstep(${f3(WB_COVE_GLINT.shoreLo)}, ${f3(WB_COVE_GLINT.shoreHi)}, wbShore) * smoothstep(${f3(WB_COVE_GLINT.sunLo)}, ${f3(WB_COVE_GLINT.sunHi)}, uSunDir.y) * (1.0 - uNight))` : ""};${wb ? `
  // ---- woodblock dusk: generous liquid gold down the passage under the low painted sun (aligned to LOW_SUN_TOP 0.36
  //      and masked out in top-down Atlas so midday stays crisp sapphire sea and Atlas stays glare-free)
  float atlasGlare = 1.0 - smoothstep(0.25, 0.65, uAtlasMix);
  float duskLowSun = (1.0 - smoothstep(0.10, 0.36, uSunDir.y)) * (1.0 - uNight);
  float goldK = smoothstep(0.08, 0.35, duskLowSun) * smoothstep(0.05, 0.4, wbLuma(uGlintCol)) * (1.0 - storm) * (1.0 - zones.a) * atlasGlare;
  float goldSide = dot(view / d, vec2(-ray.y, ray.x));
  vec2 goldQ = vec2(goldSide * 12.0 + 0.4 * ripple, max(uCameraPos.y, 1.0) / d * 150.0 + 0.55 * ripple + 0.2 * (fleck.g - 0.5));
  float goldAa = fwidth(goldQ.y);
  if (goldK > 0.001 && dot(view, ray) > 0.0) {
    float halfW = mix(0.44, 0.05, pow(clamp(farV, 0.0, 1.0), 0.7));
    float path = 1.0 - smoothstep(halfW * 0.35, halfW, abs(goldSide + 0.05 * ripple + 0.012 * (fleck.r - 0.5)));
    vec3 rib = wbRibbons(goldQ, crestPh, goldAa);
    float brk = 0.6 + 0.4 * smoothstep(0.3, 0.7, dapple.g + 0.3 * (fleck.b - 0.5));
    vec3 goldC = mix(uWbGoldDeep, uWbGoldPale, clamp(0.8 * rib.y + 0.2 * smoothstep(0.5, 0.95, farV), 0.0, 1.0));
    float gw = path * brk * goldK * mix(0.5, 1.0, shade) * mix(1.0, cloud, 0.6) * smoothstep(0.02, 0.12, farV);
    col = mix(col, goldC / uWbExposure, clamp(rib.x * gw, 0.0, 1.0) * 0.86);
    col = mix(col, uWbInk / uWbExposure, clamp(rib.z * gw, 0.0, 1.0) * 0.55);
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
      float reach = min(pos.w * 0.3, 3.0 + min(pos.y, 10.0) * length(stepV) * 0.6);
      float halfW = pos.w / 18.0 * (0.75 + 0.35 * clamp(along / max(reach, 1.0), 0.0, 1.0));
      float colK = (1.0 - smoothstep(0.5, 1.0, abs(across) / max(halfW, 0.5)))
        * smoothstep(-2.5, 0.5, along) * (1.0 - smoothstep(0.3 * reach, reach, along));
      light += uNightGlintCol[i].rgb * colK;` : `
      vec2 offset = (xz + bend + stepV * pos.y - pos.xz) / max(pos.w, 1.0);
      vec2 brush = vec2(dot(offset, right) * 18.0, dot(offset, front) * 4.0);
      light += uNightGlintCol[i].rgb * (1.0 - smoothstep(0.0, 1.0, dot(brush, brush)));`}
    }
    col += ${wb ? "min(light / (1.0 + light), vec3(0.55))" : "light / (1.0 + light)"} * ${wb ? "(0.015 + 0.2 * wbRibbons(vec2(p.x * 0.075, (p.y + drift) * 0.9), crestPh, fwidth((p.y + drift) * 0.9)).x)" : "(0.014 + 0.17 * stroke + 0.093 * smoothstep(0.48, 0.74, dapple.g))"} * uWindowGlow;
  }
#endif
  float along = dot(rel, bd);
  float spread = dot(rel, vec2(-bd.y, bd.x)) / (3.5 + max(0.0, along) * tan(uBeamShape.y) * 2.0);
  vec3 beam = uBeamCol * smoothstep(12.0, 74.0, along) * exp(-spread * spread - max(0.0, along) / max(2.0, uBeamShape.x * 0.55)) * (0.014 + 0.072 * stroke + 0.025 * sparkle);
  col = max(col + beam + glint, vec3(0.0)) * (1.0 - 0.68 * contact);
  // Rain erases the distant waterline into the same air as the bottom of the sky card.
  col = mix(col, uHaze, storm * 0.93 * smoothstep(0.88, 1.0, farK));${wb ? `
  // ---- mirrored Heptastadion: the arch and its piers darken the open water beneath the span in Prussian indigo,
  //      clipped to the water and broken by the shared crest phase; once the arch lamps are actually lit (night and
  //      window glow: never by day or at an unlit dusk) each hangs short crisp amber bars at a finished linear
  //      luminance of ${ARCH_LAMP_CAP.toFixed(2)} (Law 4)
  vec2 archM = wbArchMirror(xz, crestPh, ripple) * smoothstep(0.5, 3.0, coast) * (1.0 - smoothstep(0.35, 0.8, uAtlasMix)) * (1.0 - 0.6 * contact);
  col = mix(col, col * vec3(${ARCH_MIRROR_INDIGO.map(f3).join(", ")}), archM.x * mix(0.55, 0.4, uNight) * (1.0 - 0.5 * storm));
  vec3 archAmber = ${glslVec3(ARCH_LAMP_AMBER)};
  float archLit = smoothstep(${f3(ARCH_LAMP_NIGHT[0])}, ${f3(ARCH_LAMP_NIGHT[1])}, uNight);
  col = mix(col, archAmber * (${ARCH_LAMP_CAP.toFixed(3)} / wbLuma(archAmber)) / uWbExposure, clamp(archM.y, 0.0, 1.0) * 0.7 * archLit * (1.0 - 0.6 * storm));
  // storm: the sea dissolves into the same mist the painted storm sky starts from (no knife-edge seam). D3-04: on v3
  // uHaze IS the dome's horizon pigment ÷ uWbExposure (SkySystem publishHorizonHaze), so this scene-linear sea meets
  // the sky 1:1 after the composite's exposure, night storms included
  col = mix(col, uHaze, storm * 0.9 * smoothstep(0.5, 1.0, farV));
  // P0-10: fade smoothly into the exposure-matched horizon haze beyond uHorizonDist (eliminates the Low staticGeo khaki bar)
  col = mix(col, uHaze, smoothstep(0.94, 1.05, farK));
  // DEWS aizuri-e on the decorative sea; then the analytical layers it must never touch
  col = wbAizuri(col, uAizuriSat);
  // the engraved PSI compass arc: warm-gold twin hairline, then the Prussian-ink hairline and its degree ticks
  float psiGold;
  float psiInk = wbPsiArc(xz, coast, psiGold);
  col = mix(col, uWbGoldDeep * mix(1.0, 0.45, uNight) / uWbExposure, psiGold * 0.7);
  col = mix(col, uWbInk / uWbExposure, psiInk * 0.78);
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
  shelf = mix(shelf, moonSilver * (plateY / wbLuma(moonSilver)), 0.5 * uNight);
  shelf = mix(shelf, wbAizuri(stormAqua * (plateY / wbLuma(stormAqua)), 0.55), 0.7 * storm);
  float shoalsNight = mix(1.0, ${SHOALS_NIGHT_VALUE.toFixed(2)}, uNight);
  shelf *= shoalsNight;
  float shoalsStorm = mix(1.0, ${SHOALS_STORM_VALUE.toFixed(2)}, storm * (1.0 - uNight));
  shelf *= shoalsStorm;
  // the shelf holds >= ${SHOALS_DAY_COVER} cover in any weather (a storm dims it, never thins it): distressed hulls keep 3.2:1
  float shelfK = inLip;
  // seaward of the lip: one stepped mineral jade drop-off band, then a soft bokashi into the Prussian sea
  float inDrop = (1.0 - inLip) * (1.0 - smoothstep(${f3(SHOALS_DROP_OFF)} - rpx, ${f3(SHOALS_DROP_OFF)} + rpx, dLip));
  float halo = (1.0 - inLip) * (1.0 - smoothstep(0.0, ${f3(SHOALS_DROP_OFF + 0.16)}, dLip)) * (1.0 - storm * 0.5);
  col = mix(col, dropC * shoalsNight * shoalsStorm / uWbExposure, max(halo * 0.35, inDrop * 0.75 * (1.0 - storm * 0.4)));
  col = mix(col, shelf / uWbExposure, shelfK * mix(${SHOALS_DAY_COVER.toFixed(2)}, ${SHOALS_NIGHT_COVER.toFixed(2)}, uNight));
  // crisp carved suhama keylines where the tiers meet (and at the drop-off's foot)
  float keyline = (1.0 - smoothstep(0.35 * rpx, 1.2 * rpx, abs(dReef))) * 0.55 + (1.0 - smoothstep(0.35 * rpx, 1.2 * rpx, abs(dCore))) * 0.4
    + (1.0 - smoothstep(0.35 * rpx, 1.2 * rpx, abs(dLip - ${f3(SHOALS_DROP_OFF)}))) * 0.35;
  col = mix(col, lipC * 0.5 * shoalsNight * shoalsStorm / uWbExposure, min(keyline, 1.0) * (1.0 - storm * 0.5));
  // Hokusai foam-crest curls: two ranks breaking round the lip, and hooked arcs curling round the reef stacks
  float ph = fract(shA * ${(SHOALS_CURLS / (2 * Math.PI)).toFixed(4)} + 0.35 * coarse.r);
  float ph2 = fract(ph + 0.5 + 0.2 * coarse.g);
  float curl = (1.0 - smoothstep(0.35 * rpx, 1.3 * rpx, abs(dLip - 0.012 - 0.05 * ph * ph))) * step(ph, 0.8);
  curl = max(curl, 0.6 * (1.0 - smoothstep(0.35 * rpx, 1.3 * rpx, abs(dLip - ${SHOALS_CURL_RANK.toFixed(3)} - 0.04 * ph2 * ph2))) * step(ph2, 0.7));
  float sPh = fract(shA * ${((SHOALS_CURLS * 1.5) / (2 * Math.PI)).toFixed(4)} + 0.18 * coast + 0.3 * coarse.b);
  curl = max(curl, (1.0 - smoothstep(0.4 * cpx, 1.4 * cpx, abs(coast - 1.8 - 3.0 * sPh * sPh))) * step(sPh, 0.72) * inLip * (1.0 - smoothstep(6.0, 9.0, coast)));
  col = mix(col, uWbContourCream * mix(1.0, 0.35, uNight) / uWbExposure, curl * 0.85 * (1.0 - storm * 0.6) * smoothstep(0.0, 0.35, uAtlasMix + 0.25));
  col += uWbShelfB * (1.0 - smoothstep(0.0, 2.5 * rpx, abs(dLip))) * 0.07 * uNight * (1.0 - storm) / uWbExposure;` : ""}
  if (uDebug == 1.0) col = vec3(trail, live.r, live.g);
  if (uDebug == 2.0) col = sdf;
  if (uDebug == 3.0) col = jade;
  if (uDebug == 5.0) col = vec3(surf, reef, foam);
  if (uDebug == 6.0) col = glint + beam;
  if (uDebug == 7.0) col = vec3(slick, contact, zones.a);
  if (uDebug == 8.0) col = vec3(shade);
  gl_FragColor = vec4(col, 1.0);${wb ? `
#ifndef HB_LITE
  gInk = wbInkTexel(mat3(viewMatrix) * N, 1.0, 0.0, 0.0, 0.0);
#endif` : ""}
}`;
}

export const OCEAN_SURFACE = oceanSurface();
export const OCEAN_SURFACE_WOODBLOCK = oceanSurface(true);
