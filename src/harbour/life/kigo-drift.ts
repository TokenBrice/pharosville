import * as THREE from "three";
import type { QualityTier } from "../engine/quality";
import type { PreparationEntry } from "../engine/types";
import type { BridgeV3, HarbourLayout } from "../layout/types";
import type { Freshness } from "../model/types";
import { linearOf, WB_PROXIMITY, WB_SCARLET_GUARD_GLSL, woodblockGlobals } from "../world/shaders/woodblock";
import { lagoonFrom, type KoiLagoon } from "./koi";
import { rng } from "./rng";

/**
 * KIGO DRIFT (P3-01) — declared decorative: the season words of a haiku drifting through the archipelago, in ONE
 * instanced Pass-B draw (`hb_wb_kigo_drift`, one program, no defines): almond petals in spring, *hotaru* fireflies over
 * the Koi Lagoon on summer nights, ginkgo and ochre leaves in autumn, and the archipelago's single decorative *kasumi*
 * owner, ≤ KIGO_MIST.cards soft horizontal suyari-gasumi cards (under the Heptastadion's central arch, at each inland
 * waterfall foot) that retire the old arch sea-mist volume and the falls' own mist cards. Winter is deliberately EMPTY:
 * its snow is DEWS precipitation (sky/precip.ts) and stillness, never a kigo particle.
 *
 * Honesty: petals, fireflies and leaves need a CURRENT reading of a CALM sea (kigoCalm: a DEWS level, the shown AND
 * the raw current reading's CALM band, current stress truth, no stale fog, motion allowed); a missing, stale or stormy
 * reading shows none, and a live front shuts them the frame its reading lands. The kasumi claims nothing (neutral air): it thins under fog and the storm deck, fades by the Atlas, holds still under reduced motion and
 * keeps Law 4 at night (alpha <= KIGO_MIST.nightAlpha, paper <= KIGO_MIST.nightRung B), so over a plunge foot (<= 0.16 B)
 * the composite never lifts it.
 *
 * Budget: <= 64 live instances on High, <= 32 on Medium, nothing on Low; `instanceCount` 0 (and the mesh hidden) when
 * nothing is out, the common case. One premultiplied blend for three looks (petals, leaves and kasumi cover; the hotaru
 * add pure light with alpha 0), the scene's alpha kept. The CPU owns every position (≤ 64 × 8 floats a frame).
 */

/** Live instances (particles + kasumi cards) per tier: one draw, nothing on Low. */
export const KIGO_BUDGET: Readonly<Record<QualityTier, number>> = { high: 64, medium: 32, low: 0 };
/** The most of each season's particles on High (Medium halves them), under the tier budget. */
export const KIGO_KIND_CAP = { petal: 48, firefly: 16, leaf: 32 } as const;
/** The per-instance kind (aK.x). There is no winter kind. */
export const KIGO_KIND = { petal: 0, firefly: 1, leaf: 2, kasumi: 3 } as const;
/**
 * The arch kasumi's aK.x (a kasumi card, > 2.5, laid along the bridge's span instead of turned toward the eye); its
 * aK.y carries the span axis's heading (turns, atan2(z, x) / 2π), which also seeds its drift.
 */
export const KIGO_KASUMI_ARCH = 4;
/**
 * The pigments (sRGB), every one outside the One Warm-Hue guard (H >= 36° or S <= 0.44): pale almond cream and blush
 * (never a neon sakura or a scarlet), golden ginkgo and ochre (never a red maple), the hotaru's pale yellow-green (68°,
 * never amber), and the kasumi's day celadon, dusk pearl and night indigo.
 */
export const KIGO_PIGMENTS = {
  petal: ["#f2ebe5", "#ead7d0"],
  leaf: ["#d9a640", "#c99a44"],
  firefly: "#d4e08a",
  mistDay: "#b8d4d6",
  mistDusk: "#efe3cf",
  mistNight: "#2b3450",
} as const;
/**
 * Hotaru: Law 4 night rung (× uWbLadderRef), the breath's period range (s: always under 0.25 Hz) and duty, and the
 * wind above which they stay in the reeds.
 */
export const KIGO_FIREFLY = {
  rung: 0.07, periodS: [4.6, 6.2] as const, duty: 0.35, wind: 0.25,
  /**
   * The close-view coverage floor: a sub-pixel speck (grown to its pixel floor) keeps at least `closeFloor` of its
   * coverage inside `closeM[0]` m of the eye (the Stroll Garden close view, ~115 m), gone by `closeM[1]`; coverage
   * stays <= 1, so the light never passes rung × B.
   */
  closeFloor: 0.3, closeM: [150, 220] as const,
} as const;
/** The golden-ratio stagger of the hotaru's breaths across their slots (their phase never follows their period). */
const GOLDEN = 0.6180339887;
/**
 * Kasumi: at most `cards` a frame; peak alpha `dayAlpha` at dawn / dusk, `middayAlpha` by full day, `nightAlpha` at night;
 * the paper's night ceiling `nightRung` B; gone by `atlasOff` uAtlasMix. The arch card sits strictly inside the
 * Heptastadion's central span (`insetM` off the piers) with its top under `topM` (the Waterline rail's 6.5 m eye
 * stays above it).
 */
export const KIGO_MIST = {
  cards: 3, dayAlpha: 0.24, middayAlpha: 0.16, nightAlpha: 0.1, nightRung: 0.15, atlasOff: 0.25, topM: 5.5, insetM: 4,
  /**
   * The arch card alone: its alpha `archK` of the cards' (never past `archMax`: <= 0.10 by day, <= 0.05 at night),
   * thinned away as its projected span grows from `archWide[0]` to `archWide[1]` of the screen (the Waterline close-up).
   */
  archK: 0.5, archMax: 0.1, archWide: [0.5, 1.0] as const,
} as const;

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** The raw (un-eased) DEWS reading as the model holds it: its level, band and staleness. */
export interface KigoReading {
  level: number | null | undefined;
  band: string | null | undefined;
  stale?: boolean | null | undefined;
}

/**
 * The raw current reading is CALM right now: a level, the CALM band, not stale. The eased weather band lags a live
 * front by tens of seconds (CALM → DANGER still shows CALM while the front sweeps in); this never does.
 */
export function freshCalmReading(r: KigoReading | null | undefined): boolean {
  return r != null && r.level != null && r.band === "CALM" && r.stale !== true;
}

/** The strict honesty gate's inputs: the shown DEWS weather, the raw reading, the stress truth, the stale fog, motion. */
export interface KigoTruth {
  /** the eased weather being shown (weather.state) */
  level: number | null | undefined;
  band: string | null | undefined;
  /** the raw current DEWS reading (model.readings.weather): must be CALM too */
  reading: KigoReading | null | undefined;
  stress: Freshness | null | undefined;
  fog: number | null | undefined;
  reduced: boolean;
}

/**
 * Petals, fireflies and leaves only while BOTH the shown weather and the raw current reading are CALM, with current
 * stress truth, no fog and motion allowed (missing = none).
 */
export function kigoCalm(t: KigoTruth): boolean {
  return t.level != null && t.band === "CALM" && freshCalmReading(t.reading) && t.stress === "current" && t.fog === 0 && !t.reduced;
}

/** Season weights in contract order: spring, summer, autumn, winter. */
export type KigoSeason = readonly [number, number, number, number];
export interface KigoWeights { petal: number; firefly: number; leaf: number }
const NONE: KigoWeights = { petal: 0, firefly: 0, leaf: 0 };

/**
 * Winter dominates: the season service's own `season === "winter"` when given, else winter's weight is the largest
 * (a tie counts as winter). Winter draws no petal, hotaru or leaf at all, even on the cross-fade days either side.
 */
export function kigoWinter(season: KigoSeason | null, name?: string | null): boolean {
  if (name != null) return name === "winter";
  return !!season && season[3] >= Math.max(season[0], season[1], season[2]);
}

/**
 * Each kind's share 0..1 from the calendar (decorative), the night share and the wind: petals in spring by day and
 * dusk in light air, hotaru on summer nights in near-still air, leaves in autumn by day and dusk. Winter (dominant,
 * kigoWinter) weighs nothing.
 */
export function kigoWeights(season: KigoSeason | null, night: number, wind: number, winter = kigoWinter(season)): KigoWeights {
  if (!season || winter) return NONE;
  const day = 1 - smooth(0.45, 0.8, night);
  return {
    petal: smooth(0.3, 0.6, season[0]) * day * (1 - smooth(0.35, 0.45, wind)),
    firefly: smooth(0.4, 0.7, season[1]) * smooth(0.3, 0.65, night) * (1 - smooth(0.15, KIGO_FIREFLY.wind, wind)),
    leaf: smooth(0.3, 0.6, season[2]) * day,
  };
}

/** How many of each particle a tier draws beside `cards` kasumi cards: never past the tier's budget. */
export function kigoCounts(tier: QualityTier, w: KigoWeights, cards: number): KigoWeights {
  const budget = KIGO_BUDGET[tier];
  if (!budget) return { ...NONE };
  const k = budget / KIGO_BUDGET.high, cap = KIGO_KIND_CAP;
  let petal = Math.round(clamp01(w.petal) * cap.petal * k), firefly = Math.round(clamp01(w.firefly) * cap.firefly * k);
  let leaf = Math.round(clamp01(w.leaf) * cap.leaf * k);
  const room = Math.max(0, budget - cards), sum = petal + firefly + leaf;
  if (sum > room) { const s = room / sum; petal = Math.floor(petal * s); firefly = Math.floor(firefly * s); leaf = Math.floor(leaf * s); }
  return { petal, firefly, leaf };
}

/**
 * A hotaru's breath phase (0..1) from its slot and seed: a golden-ratio stagger across the slots plus a hash of the
 * seed, independent of the period (which the seed alone sets), so the swarm never goes dark together.
 */
export function fireflyPhase(slot: number, seed: number): number {
  const h = Math.sin(seed * 91.7 + 3.1) * 43758.5453;
  return (slot * GOLDEN + 0.5 * (h - Math.floor(h))) % 1;
}

/** A hotaru's breath 0..1 at time t: one soft pulse a period (>= 4.6 s, so under 0.25 Hz) lit for KIGO_FIREFLY.duty of it. */
export function fireflyBreath(t: number, period: number, phase: number): number {
  const u = (((t / Math.max(period, KIGO_FIREFLY.periodS[0]) + phase) % 1) + 1) % 1;
  return smooth(0, 0.12, u) * (1 - smooth(0.22, KIGO_FIREFLY.duty, u));
}

/** The kasumi's strength 0..1 at an Atlas share (gone by KIGO_MIST.atlasOff). */
export function archMistPresence(atlasMix: number): number {
  return 1 - smooth(0.05, KIGO_MIST.atlasOff, atlasMix);
}

/**
 * A kasumi card's peak alpha: dayAlpha at dawn / dusk, middayAlpha by full day, nightAlpha at night; thinned by the Atlas,
 * the stale fog and the storm deck (0..1), never a calm claim either way.
 */
export function kasumiAlpha(night: number, atlasMix: number, fog = 0, storm = 0): number {
  const n = smooth(0.5, 0.9, night), twilight = smooth(0.02, 0.25, night) * (1 - smooth(0.45, 0.8, night));
  const day = KIGO_MIST.middayAlpha + (KIGO_MIST.dayAlpha - KIGO_MIST.middayAlpha) * twilight;
  return (day + (KIGO_MIST.nightAlpha - day) * n) * archMistPresence(atlasMix) * (1 - smooth(0, 0.25, fog)) * (1 - clamp01(storm));
}

/** CPU twin of the kasumi paper's display ceiling (linear Y) at night share n: nightRung B at full night. */
export function kasumiNightCap(night: number, ladderRef = woodblockGlobals.uWbLadderRef.value): number {
  const n = clamp01(night);
  return (KIGO_MIST.nightRung * ladderRef) / Math.max(n * n, 1e-3);
}

export interface ArchMistFrame {
  /** Footprint centre (world x, z) and the bridge axis (unit x, z). */
  center: [number, number];
  axis: [number, number];
  /** Half length along the axis, half width across it, top above the sea (m). */
  halfLength: number;
  halfWidth: number;
  top: number;
}

/** The arch kasumi's footprint under a bridge's central span (its first span), or null when the bridge has no arch. */
export function archMistFrame(bridge: BridgeV3 | undefined, seaLevel = 0): ArchMistFrame | null {
  const span = bridge?.spans?.[0];
  if (!bridge || !span) return null;
  const dx = bridge.b[0] - bridge.a[0], dz = bridge.b[1] - bridge.a[1], len = Math.hypot(dx, dz);
  if (!(len > 0)) return null;
  const ux = dx / len, uz = dz / len, mid = (span.startM + span.endM) / 2;
  const halfLength = (span.endM - span.startM) / 2 - KIGO_MIST.insetM;
  if (!(halfLength > 0)) return null;
  return {
    center: [bridge.a[0] + ux * mid, bridge.a[1] + uz * mid], axis: [ux, uz],
    halfLength, halfWidth: bridge.width / 2, top: seaLevel + KIGO_MIST.topM,
  };
}

/** The arch card's strength 0..1 at its projected span (share of the screen width): gone as it fills the view. */
export function archMistWidthFade(screenShare: number): number {
  return 1 - smooth(KIGO_MIST.archWide[0], KIGO_MIST.archWide[1], screenShare);
}

/** The arch card's alpha from the cards' kasumiAlpha: halved, never past KIGO_MIST.archMax. */
export function archMistAlpha(cardAlpha: number): number {
  return Math.min(cardAlpha * KIGO_MIST.archK, KIGO_MIST.archMax);
}

/**
 * A kasumi card: centre (world), half width and half height (m). `axis` (unit x, z) lays it along a horizontal world
 * tangent (the arch's span) instead of turning it toward the eye.
 */
export interface KasumiCard { x: number; y: number; z: number; hw: number; hh: number; axis?: readonly [number, number]; fall?: boolean }

/** P2-B seasonal hydrology: a waterfall foot's kasumi follows its fall's volume (half the haze at no flow at all). */
export function fallMistAlpha(alpha: number, flow: number | undefined): number {
  const v = flow == null || !Number.isFinite(flow) ? 1 : Math.min(1, Math.max(0, flow));
  return alpha * (0.5 + 0.5 * v);
}

/** Where the kigo drift: blossom and leaf zones (x, z, r), the Koi Lagoon (hotaru) and the kasumi cards. */
export interface KigoSites {
  blossom: ReadonlyArray<readonly [number, number, number]>;
  leaves: ReadonlyArray<readonly [number, number, number]>;
  lagoon: KoiLagoon | null;
  mist: readonly KasumiCard[];
  /** ground fallback (m) where no height field answers */
  seaLevel: number;
}

/**
 * The sites from the v3 layout: almonds over the Stroll Garden and the Pharos Crag, leaves over the garden and the
 * Acropolis terraces, hotaru over the Koi Lagoon, kasumi under the Heptastadion's arch and at each waterfall foot.
 */
export function kigoSites(layout: Pick<HarbourLayout, "islands" | "bridges" | "waterfalls" | "seaLevel">): KigoSites {
  const sea = layout.seaLevel ?? 0;
  const at = (id: string, r: number): [number, number, number] | null => {
    const c = layout.islands?.find((i) => i.id === id)?.center;
    return c ? [c[0], c[1], r] : null;
  };
  const garden = at("stroll-garden", 34);
  const blossom = [garden, at("pharos-crag", 26)].filter((z): z is [number, number, number] => !!z);
  const leaves = [garden, at("civic-acropolis", 40)].filter((z): z is [number, number, number] => !!z);
  const hole = layout.islands?.find((i) => i.id === "stroll-garden")?.land[0]?.holes[0];
  const mist: KasumiCard[] = [];
  const arch = archMistFrame(layout.bridges?.[0], sea);
  if (arch) mist.push({ x: arch.center[0], y: sea + 2, z: arch.center[1], hw: arch.halfLength, hh: (arch.top - sea) * 0.4, axis: arch.axis });
  for (const f of layout.waterfalls ?? []) {
    mist.push({ x: f.mistOrigin[0], y: f.mistOrigin[1] + f.widthM * 0.55, z: f.mistOrigin[2], hw: f.widthM * 2.2, hh: f.widthM * 0.6, fall: true });
  }
  return { blossom, leaves, lagoon: hole ? lagoonFrom(hole, sea) : null, mist: mist.slice(0, KIGO_MIST.cards), seaLevel: sea };
}

const glsl = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
const vec3Of = (hex: string) => `vec3(${linearOf(hex).map((c) => c.toFixed(5)).join(", ")})`;

export const KIGO_DRIFT_VERT = /* glsl */ `
in vec4 aP;   // world x, y, z; w half size (m), a kasumi card's half width
in vec4 aK;   // x kind (0 petal, 1 hotaru, 2 leaf, 3 kasumi), y seed, z alpha, w pigment mix (a card's half height)
uniform float uTime, uViewH;
out vec2 vQ;
out vec4 vK;
void main() {
  vec2 q = position.xy;
  vQ = q;
  vK = aK;
  vec4 mv;
  if (aK.x > 3.5) {
    // the arch kasumi: laid along the bridge's span (a horizontal world tangent, never turned toward the eye), thinned
    // away as its projected span fills the screen (the Waterline close-up), or with an end behind the eye
    float th = aK.y * 6.2831853;
    vec3 ax = vec3(cos(th), 0.0, sin(th)) * aP.w;
    vec4 c0 = projectionMatrix * viewMatrix * vec4(aP.xyz - ax, 1.0);
    vec4 c1 = projectionMatrix * viewMatrix * vec4(aP.xyz + ax, 1.0);
    float wide = c0.w > 0.05 && c1.w > 0.05 ? 0.5 * length(c1.xy / c1.w - c0.xy / c0.w) : 4.0;
    vK.z = aK.z * (1.0 - smoothstep(${glsl(KIGO_MIST.archWide[0])}, ${glsl(KIGO_MIST.archWide[1])}, wide));
    mv = viewMatrix * vec4(aP.xyz + ax * q.x + vec3(0.0, q.y * aK.w, 0.0), 1.0);
  } else if (aK.x > 2.5) {
    // kasumi: a horizontal card turned about the vertical toward the eye
    vec2 to = cameraPosition.xz - aP.xz;
    vec2 f = dot(to, to) > 1e-6 ? normalize(to) : vec2(0.0, 1.0);
    mv = viewMatrix * vec4(aP.xyz + vec3(f.y, 0.0, -f.x) * (q.x * aP.w) + vec3(0.0, q.y * aK.w, 0.0), 1.0);
  } else {
    mv = viewMatrix * vec4(aP.xyz, 1.0);
    float depth = max(-mv.z, 0.1);
    // a pixel floor (2 px hotaru, 2.2 px petals and leaves): a sub-floor speck grows and fades to its own coverage
    float px = aP.w * projectionMatrix[1][1] * uViewH * 0.5 / depth;
    bool hotaru = aK.x > 0.5 && aK.x < 1.5;
    float grow = max((hotaru ? 1.0 : 1.1) / max(px, 1e-4), 1.0);
    // the hotaru's close-view floor (the garden view): a grown speck keeps a share of its coverage, never past 1
    float floorK = hotaru ? ${glsl(KIGO_FIREFLY.closeFloor)} * (1.0 - smoothstep(${glsl(KIGO_FIREFLY.closeM[0])}, ${glsl(KIGO_FIREFLY.closeM[1])}, depth)) : 0.0;
    vK.z = aK.z * max(1.0 / (grow * grow), floorK);
    // the tumble: a spin in the view plane, one axis squashed as a petal or a leaf turns edge-on
    float rate = aK.x > 1.5 ? 0.6 + 0.8 * aK.y : 0.25 + 0.3 * aK.y;
    float ang = (uTime * rate + aK.y) * 6.2831853;
    float c = cos(ang), s = sin(ang);
    vec2 r = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
    if (aK.x < 0.5 || aK.x > 1.5) r.y *= 0.35 + 0.65 * abs(cos(ang * 0.7 + aK.y * 3.0));
    mv.xy += r * aP.w * grow;
    // proximity: the season's specks are gone well before the Heart
    vK.z *= 1.0 - smoothstep(${glsl(WB_PROXIMITY.near)}, ${glsl(WB_PROXIMITY.far)}, depth);
  }
  gl_Position = projectionMatrix * mv;
}
`;

export const KIGO_DRIFT_FRAG = /* glsl */ `
layout(location = 0) out vec4 kColor;
in vec2 vQ;
in vec4 vK;
uniform float uTime, uNight, uLight, uWbExposure, uWbLadderRef;
uniform vec3 uMist;
const vec3 KIGO_PETAL_A = ${vec3Of(KIGO_PIGMENTS.petal[0])};
const vec3 KIGO_PETAL_B = ${vec3Of(KIGO_PIGMENTS.petal[1])};
const vec3 KIGO_LEAF_A = ${vec3Of(KIGO_PIGMENTS.leaf[0])};
const vec3 KIGO_LEAF_B = ${vec3Of(KIGO_PIGMENTS.leaf[1])};
const vec3 KIGO_HOTARU = ${vec3Of(KIGO_PIGMENTS.firefly)};
${WB_SCARLET_GUARD_GLSL}
float kLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  vec2 q = vQ;
  float kind = vK.x, cov;
  vec3 col;
  if (kind > 3.5) {
    // the arch kasumi: two unequal, offset wisps tapering softly to points, the centre broken between them; smooth
    // coverage (no plateaus), drifting slowly along the span (held under reduced motion)
    float drift = 0.5 + 0.5 * sin(q.x * 3.7 + uTime * 0.17 + vK.y * 6.2831853);
    float ta = (q.x + 0.46) / 0.46, tb = (q.x - 0.44) / 0.34;
    float da = (q.y + 0.18) / (0.30 * max(1.0 - 0.55 * ta * ta, 0.0) + 0.02);
    float db = (q.y - 0.24) / (0.22 * max(1.0 - 0.55 * tb * tb, 0.0) + 0.02);
    float wa = (1.0 - smoothstep(0.3, 1.0, abs(ta))) * exp(-da * da);
    float wb = 0.7 * (1.0 - smoothstep(0.25, 1.0, abs(tb))) * exp(-db * db);
    cov = max(wa, wb) * (0.75 + 0.25 * drift) * (1.0 - smoothstep(0.7, 1.0, abs(q.y)));
    col = uMist * min(1.0, ${glsl(KIGO_MIST.nightRung)} * uWbLadderRef / max(uNight * uNight, 1e-3) / max(kLuma(uMist), 1e-4));
  } else if (kind > 2.5) {
    // suyari-gasumi: a soft horizontal band in flat bokashi steps, drifting slowly sideways (held under reduced motion)
    float v = q.y * 0.5 + 0.5;
    float body = smoothstep(0.0, 0.45, v) * (1.0 - smoothstep(0.55, 1.0, v)) * (1.0 - smoothstep(0.5, 1.0, abs(q.x)));
    float drift = 0.5 + 0.5 * sin(q.x * 5.1 + uTime * 0.22 + vK.y * 6.2831853) * sin(q.x * 2.3 - uTime * 0.13 + v * 2.0);
    float b = body * (0.6 + 0.4 * drift) * 3.0;
    cov = (floor(b) + smoothstep(0.3, 0.7, fract(b))) / 3.0;
    // Law 4 night: the paper never above ${glsl(KIGO_MIST.nightRung)} B (ratio × uWbLadderRef), opening as night² falls away
    col = uMist * min(1.0, ${glsl(KIGO_MIST.nightRung)} * uWbLadderRef / max(uNight * uNight, 1e-3) / max(kLuma(uMist), 1e-4));
  } else if (kind > 0.5 && kind < 1.5) {
    // hotaru: a tight pale yellow-green point, no halo, no bloom, its light never above ${glsl(KIGO_FIREFLY.rung)} B
    cov = 1.0 - smoothstep(0.35, 1.0, length(q));
    col = KIGO_HOTARU * (${glsl(KIGO_FIREFLY.rung)} * uWbLadderRef / kLuma(KIGO_HOTARU));
  } else {
    if (kind > 1.5) {
      // a ginkgo fan on its stem, notched at the crown
      vec2 p = q - vec2(0.0, -0.9);
      float r = length(p), ang = abs(atan(p.x, p.y));
      cov = (1.0 - smoothstep(1.6, 1.8, r)) * (1.0 - smoothstep(0.75, 0.9, ang)) * smoothstep(0.08, 0.2, r);
      cov *= 1.0 - (1.0 - smoothstep(0.03, 0.08, abs(p.x))) * smoothstep(1.2, 1.4, r);
      col = mix(KIGO_LEAF_A, KIGO_LEAF_B, vK.w);
    } else {
      // an almond petal, narrower at its base, its tip nicked
      float d = length(vec2(q.x * 1.6 / (1.15 - 0.35 * q.y), q.y));
      cov = (1.0 - smoothstep(0.75, 0.95, d)) * (1.0 - (1.0 - smoothstep(0.0, 0.12, abs(q.x))) * smoothstep(0.7, 0.85, q.y));
      col = mix(KIGO_PETAL_A, KIGO_PETAL_B, vK.w);
    }
    // One Warm-Hue firewall after the light: never a neon sakura, a scarlet or a red maple
    col = wbScarletGuard(col * uLight);
  }
  float a = clamp(cov * vK.z, 0.0, 1.0);
  if (a < 0.002) discard;
  // one premultiplied blend: petals, leaves and kasumi cover; the hotaru add pure light (alpha 0)
  kColor = vec4(col * (a / max(uWbExposure, 1e-3)), kind > 0.5 && kind < 1.5 ? 0.0 : a);
}
`;

/** The one kigo program (shader recipes / preparation): instanced, Pass B, premultiplied, the scene's alpha kept. */
export function createKigoDriftMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: "hb_wb_kigo_drift", glslVersion: THREE.GLSL3, vertexShader: KIGO_DRIFT_VERT, fragmentShader: KIGO_DRIFT_FRAG,
    uniforms: {
      uTime: { value: 0 }, uViewH: { value: 1080 }, uNight: { value: 0 }, uLight: { value: 1 },
      uMist: { value: new THREE.Color(KIGO_PIGMENTS.mistDay) },
      uWbExposure: woodblockGlobals.uWbExposure, uWbLadderRef: woodblockGlobals.uWbLadderRef,
    },
    transparent: true, depthWrite: false, depthTest: true, fog: false, toneMapped: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
}

/** One frame of the world as the drift reads it. */
export interface KigoFrame {
  tier: QualityTier;
  /** kigoCalm: the strict honesty gate for petals, fireflies and leaves */
  calm: boolean;
  /** false under reduced motion: the kasumi holds still (and the gate is already closed) */
  moving: boolean;
  night: number;
  wind: number;
  windTo: readonly [number, number];
  season: KigoSeason | null;
  /** the season service's dominant season is winter (`season === "winter"`); absent: kigoWinter on the weights */
  winter?: boolean | undefined;
  /** stale fog 0..1 and the storm deck 0..1 (the kasumi thins under either) */
  fog: number;
  storm: number;
  atlasMix: number;
  /** drawing-buffer height (px), for the specks' pixel floor */
  viewH?: number | undefined;
  /** ground height (m) where a petal or a leaf settles */
  heightAt?: ((x: number, z: number) => number) | undefined;
  /** P2-B the falls' seasonal volume (waterfalls.ts waterfallFlow; absent = full) */
  flow?: number | undefined;
}

const CAP = KIGO_BUDGET.high;
const OFF = -1;

export class KigoDrift {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  readonly material: THREE.ShaderMaterial;
  /** what is out this frame (tests, captures) */
  readonly live = { petal: 0, firefly: 0, leaf: 0, kasumi: 0 };
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly aP: THREE.InstancedBufferAttribute;
  private readonly aK: THREE.InstancedBufferAttribute;
  private readonly prepCamera = new THREE.PerspectiveCamera();
  private readonly kind = new Int8Array(CAP).fill(OFF);
  private readonly px = new Float32Array(CAP);
  private readonly py = new Float32Array(CAP);
  private readonly pz = new Float32Array(CAP);
  private readonly age = new Float32Array(CAP);
  private readonly life = new Float32Array(CAP);
  private readonly seed = new Float32Array(CAP);
  private readonly ground = new Float32Array(CAP);
  private readonly r: () => number;
  private readonly tones = { day: new THREE.Color(KIGO_PIGMENTS.mistDay), dusk: new THREE.Color(KIGO_PIGMENTS.mistDusk), night: new THREE.Color(KIGO_PIGMENTS.mistNight) };
  private time = 0;

  constructor(private readonly sites: KigoSites, seed = 97) {
    this.r = rng(seed);
    this.geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3));
    this.geo.setIndex([0, 1, 2, 2, 1, 3]);
    this.aP = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aK = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute("aP", this.aP);
    this.geo.setAttribute("aK", this.aK);
    this.geo.instanceCount = 0;
    this.material = createKigoDriftMaterial();
    this.mesh = new THREE.Mesh(this.geo, this.material);
    this.mesh.name = "life-kigo-drift";
    this.mesh.frustumCulled = false;   // placed per instance in the vertex shader
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    this.mesh.renderOrder = 62;
    this.mesh.visible = false;
  }

  /** Begin a particle of `kind` in slot j (its zone, height, life and seed). */
  private spawn(j: number, kind: number, f: KigoFrame): void {
    const r = this.r, S = this.sites;
    this.kind[j] = kind; this.age[j] = 0; this.seed[j] = r();
    if (kind === KIGO_KIND.firefly) {
      this.life[j] = 24 + r() * 16;
      return;
    }
    const zones = kind === KIGO_KIND.petal ? S.blossom : S.leaves;
    const z = zones[Math.floor(r() * zones.length)];
    if (!z) { this.kind[j] = OFF; return; }
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * z[2];
    const x = z[0] + Math.cos(a) * d, zz = z[1] + Math.sin(a) * d;
    const g = f.heightAt?.(x, zz);
    this.ground[j] = Number.isFinite(g) ? (g as number) : S.seaLevel + 4;
    this.px[j] = x; this.pz[j] = zz; this.py[j] = this.ground[j] + 3 + r() * 5;
    this.life[j] = kind === KIGO_KIND.petal ? 6 + r() * 3 : 5 + r() * 3;
  }

  /** One particle's drift for dt (petals float down 0.35 m/s, leaves 0.6 m/s; the hotaru wander their lagoon). */
  private step(j: number, dt: number, f: KigoFrame): void {
    const k = this.kind[j], s = this.seed[j], t = this.age[j];
    if (k === KIGO_KIND.firefly) {
      const L = this.sites.lagoon;
      if (!L) { this.kind[j] = OFF; return; }
      // a slow curl round the reeds: the ellipse grown to ~26 × 18 m, 0.4–3 m over the still water
      const T = this.time, p = s * 6.2831853;
      this.px[j] = L.x + (L.rx + 4) * 0.8 * Math.sin(T * 0.011 + p) + 0.6 * Math.sin(T * 0.37 + 3 * p);
      this.pz[j] = L.z + (L.rz + 3) * 0.8 * Math.sin(T * 0.013 + 2 * p) + 0.6 * Math.cos(T * 0.31 + p);
      this.py[j] = L.y + 0.4 + 2.6 * (0.5 + 0.5 * Math.sin(T * 0.09 + 5 * p));
      return;
    }
    if (this.py[j] <= this.ground[j] + 0.03) return;   // settled: it fades where it lies
    const fall = k === KIGO_KIND.petal ? 0.35 : 0.6, drift = (k === KIGO_KIND.petal ? 0.25 : 0.3) + 0.8 * f.wind;
    // two-harmonic flutter across the drift
    const flutter = 0.35 * Math.sin(1.7 * t + 6.3 * s) + 0.18 * Math.sin(3.9 * t + 2.1 * s);
    this.px[j] += (f.windTo[0] * drift - f.windTo[1] * flutter) * dt;
    this.pz[j] += (f.windTo[1] * drift + f.windTo[0] * flutter) * dt;
    this.py[j] -= fall * (1 + 0.3 * Math.sin(2.3 * t + 4 * s)) * dt;
    if (this.py[j] <= this.ground[j] + 0.03) { this.py[j] = this.ground[j] + 0.03; this.life[j] = Math.min(this.life[j], t + 1); }
  }

  update(dt: number, f: KigoFrame): void {
    if (f.moving) this.time += dt;
    const u = this.material.uniforms, night = clamp01(f.night);
    u.uTime!.value = this.time;
    u.uNight!.value = night;
    u.uViewH!.value = f.viewH && f.viewH > 0 ? f.viewH : 1080;
    u.uLight!.value = 1 - 0.66 * night;
    const budget = KIGO_BUDGET[f.tier];
    // the kasumi: neutral air, never a calm claim (fog, the storm deck and the Atlas thin it; still under reduced motion)
    const cards = Math.min(this.sites.mist.length, KIGO_MIST.cards, budget);
    const mistA = cards ? kasumiAlpha(night, f.atlasMix, f.fog, f.storm) : 0;
    if (mistA > 0.002) this.mistTone(night, u.uMist!.value as THREE.Color);
    // the season's particles: only through the strict gate (a current CALM reading, no fog, motion allowed)
    // winter (dominant) draws none, and clears every slot the frame it begins (no petal lives its life out into it)
    const winter = f.winter ?? kigoWinter(f.season);
    const open = f.calm && !winter;
    const want = kigoCounts(f.tier, open ? kigoWeights(f.season, night, f.wind, false) : NONE, cards);
    const room = Math.max(0, budget - cards), leafEnd = want.petal + want.leaf, flyEnd = leafEnd + want.firefly;
    for (let j = 0; j < CAP; j++) {
      if (!open || j >= room) { this.kind[j] = OFF; continue; }
      const desired = j < want.petal ? KIGO_KIND.petal : j < leafEnd ? KIGO_KIND.leaf : j < flyEnd ? KIGO_KIND.firefly : OFF;
      if (this.kind[j] === OFF) { if (desired !== OFF) this.spawn(j, desired, f); }
      else {
        // out of its season or hour (dawn for the hotaru): it fades within a second rather than living its life out
        if (desired !== this.kind[j] && this.life[j] > this.age[j] + 1) this.life[j] = this.age[j] + 1;
        if ((this.age[j] += dt) >= this.life[j]) { if (desired === OFF) this.kind[j] = OFF; else this.spawn(j, desired, f); }
      }
      if (this.kind[j] !== OFF) this.step(j, dt, f);
    }
    // pack the live instances: the cards first, then the specks
    const P = this.aP.array as Float32Array, K = this.aK.array as Float32Array, L = this.live;
    L.petal = L.firefly = L.leaf = L.kasumi = 0;
    let n = 0;
    if (mistA > 0.002) {
      for (let c = 0; c < cards; c++, n++) {
        const m = this.sites.mist[c]!, o = n * 4;
        P[o] = m.x; P[o + 1] = m.y; P[o + 2] = m.z; P[o + 3] = m.hw;
        if (m.axis) {
          // the arch card: laid along its span (the heading in turns), at half the cards' alpha
          const turns = Math.atan2(m.axis[1], m.axis[0]) / (2 * Math.PI);
          K[o] = KIGO_KASUMI_ARCH; K[o + 1] = turns - Math.floor(turns); K[o + 2] = archMistAlpha(mistA);
        } else { K[o] = KIGO_KIND.kasumi; K[o + 1] = c * 0.37; K[o + 2] = m.fall ? fallMistAlpha(mistA, f.flow) : mistA; }
        K[o + 3] = m.hh;
        L.kasumi++;
      }
    }
    for (let j = 0; j < room && n < budget; j++) {
      const k = this.kind[j];
      if (k === OFF) continue;
      const s = this.seed[j], t = this.age[j], life = this.life[j], o = n * 4;
      let a = smooth(0, 0.8, t) * (1 - smooth(life - 1, life, t));
      if (k === KIGO_KIND.firefly) {
        const [p0, p1] = KIGO_FIREFLY.periodS;
        a *= fireflyBreath(this.time, p0 + (p1 - p0) * s, fireflyPhase(j, s));
        L.firefly++;
      } else if (k === KIGO_KIND.petal) L.petal++; else L.leaf++;
      P[o] = this.px[j]; P[o + 1] = this.py[j]; P[o + 2] = this.pz[j];
      // half sizes: petals 9–12 cm, leaves 14–18 cm, the hotaru a 2 px point
      P[o + 3] = k === KIGO_KIND.petal ? 0.045 + 0.015 * s : k === KIGO_KIND.leaf ? 0.07 + 0.02 * s : 0.02;
      K[o] = k; K[o + 1] = s; K[o + 2] = a; K[o + 3] = (s * 7.31) % 1;
      n++;
    }
    this.geo.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n) {
      this.aP.clearUpdateRanges(); this.aP.addUpdateRange(0, n * 4); this.aP.needsUpdate = true;
      this.aK.clearUpdateRanges(); this.aK.addUpdateRange(0, n * 4); this.aK.needsUpdate = true;
    }
  }

  /** Day celadon, dusk pearl, night indigo (the paper's Law 4 ceiling is the shader's). */
  private mistTone(night: number, out: THREE.Color): void {
    const n = smooth(0.5, 0.9, night), dusk = smooth(0.05, 0.4, night) * (1 - n), day = Math.max(0, 1 - dusk - n), t = this.tones;
    out.setRGB(
      t.day.r * day + t.dusk.r * dusk + t.night.r * n,
      t.day.g * day + t.dusk.g * dusk + t.night.g * n,
      t.day.b * day + t.dusk.b * dusk + t.night.b * n,
    );
  }

  /** Its program for the idle preparation queue (compiled before the first spring, summer night or autumn). */
  preparationEntries(): PreparationEntry[] {
    return [{ root: this.mesh, camera: this.prepCamera, target: () => null }];
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geo.dispose();
    this.material.dispose();
  }
}
