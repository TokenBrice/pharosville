import type { EngineContext } from "../engine/types";
import type { HarbourLayout, Vec2, Vec3 } from "../layout/types";
import type { KoiRipple } from "../life/koi";
import { anniversaryToday, worldToday } from "../model/anniversary";
import { TITANS } from "../fleet/titans";
import { FRONT_HERE, FRONT_MIN, targetsForLevel } from "../weather/director";
import { lampSweepBin, lampSweepDelay, lampWaveUniforms } from "../lights/lamp-wave";
import { BREATH_PEAK, NEUTRAL_SEA, type Ambience, type AmbienceInputs } from "./ambience";
import type { ActiveCue, ActiveCues, CueStatus } from "./controller";
import { SHIP_CLASS_HZ, type ShipClass } from "./engine/ui-foley";
import {
  buildLampAnchors, LampWaveTracker, type LampAnchor, type LampEvent, type LampWaveParams,
} from "./lamp-wave";

/**
 * World → sound, loaded lazily with the ambience (none of this is in the main chunk): every 250 ms the
 * Feeder reads the engine's services (layout, camera, weather, season, civic, lighthouse, model) into the
 * ambience's inputs, places the sources, answers lightning with thunder, the beam's passing and the
 * anniversary bell. Every service is read structurally and optional: the sound never depends on one.
 */

/** P6 layout additions read here, all optional (older layouts simply have no Mint / no pharos block). */
interface CivicLayout { pharos?: { position: Vec3 }; civic?: Array<{ kind: string; position: Vec3 }> }
/** Lights in the layout: the town's windows say where its roofs and quays are. */
interface LitLayout { lights?: Array<{ kind: string; position: Vec3 }> }

/**
 * The 'weather' service (src/harbour/weather), read structurally and every field optional: the sound
 * must never depend on it being there. DEWS level 0..4 (continuous), eased by the director.
 */
export interface WeatherLike {
  readonly state?: {
    readonly front?: FrontLike | null; readonly level?: number | null; readonly wind?: number; readonly windNow?: number;
    readonly rain?: number; readonly snow?: number; readonly wetness?: number;
    readonly recovery?: { readonly fromBand: string; readonly atSec: number } | null;
  };
  readonly band?: string | null;
  readonly precip?: { readonly rain?: number; readonly snow?: number };
  /** Live recovery banner: non-null during the 210 s window, null once it expires. */
  readonly recoveryLine?: string | null;
  onLightning?(cb: (e: StrikeLike) => void): (() => void) | void;
}
/** The weather director's W01 front (sky lane): from/to DEWS levels and its sweep 0 (upwind horizon) … 1. */
export interface FrontLike { readonly from: number; readonly to: number; readonly progress: number }
export interface StrikeLike { distanceKm?: number; thunderDelaySec?: number; intensity?: number; azimuth?: number }
/** The 'season' service (calendar): weights in contract order spring, summer, autumn, winter. */
export interface SeasonLike { readonly weights?: readonly number[]; readonly snowCover?: number }
/** The 'sim' service: its events (dockings) and the poses (positions, speeds, phases), read structurally. */
export interface SimLike {
  onEvent?(cb: (e: { id: string; kind: string; x: number; z: number }) => void): () => void;
  indexOf?(id: string): number;
  readonly pose?: {
    readonly count: number; readonly ids?: ReadonlyArray<string>;
    readonly position: Float32Array; readonly heading: Float32Array; readonly speed: Float32Array; readonly phase: Uint8Array;
  };
}

/** Controller callbacks the Feeder can forward (optional: older callers keep the direct ambience path). */
export interface FeederHooks {
  /** Whether the music is loaded and playing (the Kentō and the Pharos cadence are the music's). */
  musicOn?(): boolean;
  onLampNote?(ev: LampEvent): void;
  onCivicRipple?(kind: "mint" | "burn", pan: number, level: number): void;
  onRecovery?(): void;
  onBonsho?(level: number, pan: number): void;
}

const BAND_LEVEL: Record<string, number> = { CALM: 0, WATCH: 1, ALERT: 2, WARNING: 3, DANGER: 4 };
const clamp01 = (x: number) => (x > 0 ? (x < 1 ? x : 1) : 0);
const smoothstep = (x: number, lo: number, hi: number) => {
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
};

const finite = (v: number | null | undefined, or: number): number => (Number.isFinite(v) ? v! : or);

/** Weather and season → the ambience's weather inputs. Absent services read as fair weather, no season colour. */
export function weatherInputs(w: WeatherLike | undefined, s: SeasonLike | undefined, fallbackWind: number, fallbackWet: number): Partial<AmbienceInputs> {
  const st = w?.state;
  // a reading that is not a number is no reading: never "known", never calm by accident
  const level = Number.isFinite(st?.level) ? st!.level : w?.band ? BAND_LEVEL[w.band.toUpperCase()] : undefined;
  const storm = level == null ? 0 : clamp01(level / 4);
  const wt = s?.weights;
  const rain = clamp01(finite(w?.precip?.rain, finite(st?.rain, 0)));
  const snow = clamp01(finite(w?.precip?.snow, finite(st?.snow, 0)));
  return {
    storm,
    // the director's gust amplitude grows with the band (0.04 + 0.11 · level): 0..1 here
    gust: level == null ? 0.2 : clamp01((0.04 + 0.11 * level) / 0.48),
    // the eased, gusting wind the scene shows (windNow); older mocks only carry the mean wind
    wind: clamp01(finite(st?.windNow, finite(st?.wind, fallbackWind))),
    rain, snow,
    wet: clamp01(finite(st?.wetness, fallbackWet)),
    spring: clamp01(wt?.[0] ?? 0), summer: clamp01(wt?.[1] ?? 0), autumn: clamp01(wt?.[2] ?? 0), winter: clamp01(wt?.[3] ?? 0),
    snowCover: clamp01(s?.snowCover ?? 0),
    precipGate: smoothstep(rain + snow * 0.6, 0.05, 0.25),
    recovery: w?.recoveryLine != null && (level == null || level <= 1.5),
    dewsKnown: level != null,
  };
}

/** One land polygon of an island: its outer ring and any holes (the Stroll Garden's lagoon). */
interface LandPart { outer: Vec2[]; holes: Vec2[][] }
/** Where the sound sources sit, gathered once per layout. */
interface Sources {
  land: LandPart[];
  berths: Vec2[];
  reef: Vec2 | null;
  /** fallback lantern position when the lighthouse service is absent (live lanternPosition wins) */
  fire: Vec3 | null;
  mint: Vec3 | null;
  burn: Vec3 | null;
  ship: Vec3 | null;
  cove: Vec2 | null;
  town: Vec2[];
  trees: Vec2[];
  waterfall: Vec3[];
  garden: Vec2 | null;
  reserve: Vec2 | null;
  monument: Vec3[];
  /** each monument's tint, 0 ashlar stone … 1 timber (by its port archetype), in `monument`'s order */
  tint: number[];
  /** the Heptastadion arch's hanging lanterns (its soffit), the genius loci's stone vault */
  arches: Vec3[];
}

/** Port archetype → the monument's voice in the wind: 0 ashlar stone … 1 timber (unknown archetypes are stone). */
export const MONUMENT_TINT: Readonly<Record<string, number>> = {
  "zakros-minoan": 1, "canopus-canal": 0.8, "carthage-cothon": 0.6, "rhodes-mandraki": 0.25,
};

const centroid = (pts: ReadonlyArray<Vec2>): Vec2 | null => {
  if (!pts.length) return null;
  let x = 0, z = 0;
  for (const p of pts) { x += p[0]; z += p[1]; }
  return [x / pts.length, z / pts.length];
};
const vec3Of = (v: unknown): Vec3 | null => {
  if (!v) return null;
  if (Array.isArray(v)) {
    return v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]) ? [v[0], v[1], v[2]] : null;
  }
  const o = v as { x?: unknown; y?: unknown; z?: unknown };
  return typeof o.x === "number" && Number.isFinite(o.x) && typeof o.y === "number" && Number.isFinite(o.y)
    && typeof o.z === "number" && Number.isFinite(o.z) ? [o.x, o.y, o.z] : null;
};

/** An island's grounded centre: its layout anchor, else the centre of its land bounds. */
function islandCentre(isl: NonNullable<HarbourLayout["islands"]>[number]): Vec2 | null {
  if (isl.center && Number.isFinite(isl.center[0]) && Number.isFinite(isl.center[1])) return [isl.center[0], isl.center[1]];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of isl.land ?? []) for (const [x, z] of p.outer ?? []) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  return Number.isFinite(x0) && Number.isFinite(x1) && Number.isFinite(z0) && Number.isFinite(z1) ? [(x0 + x1) / 2, (z0 + z1) / 2] : null;
}

/** Signed area (shoelace) of a land ring. */
function ringArea(ring: ReadonlyArray<Vec2>): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return a / 2;
}

/** Area centroid of a land ring (falls back to the vertex average for degenerate rings). */
function ringCentroid(ring: ReadonlyArray<Vec2>): Vec2 | null {
  if (ring.length < 3) return centroid(ring);
  let a = 0, x = 0, z = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const cross = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += cross;
    x += (ring[j][0] + ring[i][0]) * cross;
    z += (ring[j][1] + ring[i][1]) * cross;
  }
  return Math.abs(a) > 1e-9 ? [x / (3 * a), z / (3 * a)] : centroid(ring);
}

/** Forest anchor: the centroid of the island's largest land part, not the raw center (open water on 5-part islands). */
function islandTreeAnchor(isl: NonNullable<HarbourLayout["islands"]>[number]): Vec2 | null {
  let best: Vec2[] | null = null, bestArea = -1;
  for (const part of isl.land ?? []) {
    const outer = part.outer ?? [];
    if (!outer.length) continue;
    const area = Math.abs(ringArea(outer));
    if (area > bestArea) { bestArea = area; best = outer; }
  }
  return (best ? ringCentroid(best) : null) ?? islandCentre(isl);
}

function gatherSources(L: HarbourLayout & CivicLayout & LitLayout): Sources {
  const shoals = L.zones?.shoals?.polygon, wc = L.zones?.wreckCove?.polygon;
  const reef = centroid(shoals ?? []);
  const ph = L.pharos?.position ?? L.landmarks?.find((l) => l.id === "pharos")?.position;
  // the fire burns in the lantern near the top of the ~100 m tower
  const fire: Vec3 | null = ph ? [ph[0], ph[1] + (L.pharos ? 82 : 30), ph[2]] : null;
  const m = L.civic?.find((c) => c.kind === "mint")?.position ?? null;
  const y = L.civic?.find((c) => c.kind === "shipyard")?.position ?? null;
  const bu = L.civic?.find((c) => c.kind === "burn")?.position ?? null;
  // every island's land polygons (outer + holes): v3's 11 islands, incl. the lagoon hole and the cove's land parts
  const land: LandPart[] = L.islands
    ? L.islands.flatMap((i) => (i.land ?? []).map((p) => ({ outer: p.outer ?? [], holes: p.holes ?? [] })))
    : (L.island?.coast?.length ? [{ outer: L.island.coast, holes: [] }] : []);
  // the cove's sound follows the memorial arc (its posts are the cove's centre of attention), else the zone centroid
  const arc = L.zones?.wreckCove?.memorialArc ?? [];
  const arcCentre = (): Vec2 | null => {
    if (!arc.length) return centroid(wc ?? []);
    let x = 0, z = 0;
    for (const p of arc) { x += p.position[0]; z += p.position[2]; }
    return [x / arc.length, z / arc.length];
  };
  const cove = arcCentre();
  // the Stroll Garden's trees sit at its island centre (fallback: its land bounds)
  const islands = L.islands ?? [];
  const gardenIsland = islands.find((i) => i.id === "stroll-garden");
  const trees: Vec2[] = [];
  if (gardenIsland) {
    const c = islandTreeAnchor(gardenIsland);
    if (c) trees.push(c);
  }
  // forested islands: every island interior except the bare Pharos crag and the wreck-strewn cove
  for (const isl of islands) {
    if (isl === gardenIsland || isl.id === "pharos-crag" || isl.id === "wreck-cove") continue;
    const c = islandTreeAnchor(isl);
    if (c) trees.push(c);
  }
  // the garden's voice: the lagoon hole centroid, else the island centre
  const gardenHole = gardenIsland?.land?.flatMap((p) => p.holes ?? []).find((h) => h.length >= 3);
  const garden = (gardenHole ? centroid(gardenHole) : null) ?? (gardenIsland ? islandCentre(gardenIsland) : null);
  // waterfalls: the mist pool (fallback: the foot, then the lip)
  const waterfall: Vec3[] = [];
  for (const w of L.waterfalls ?? []) {
    const p = vec3Of(w.mistOrigin) ?? vec3Of(w.bottom) ?? vec3Of(w.top);
    if (p) waterfall.push(p);
  }
  // the seven outer islands' port monuments
  const monument: Vec3[] = [], tint: number[] = [];
  for (const p of L.archipelago?.portMonuments ?? []) {
    const v = vec3Of(p.position);
    if (v) { monument.push(v); tint.push(MONUMENT_TINT[p.archetype] ?? 0); }
  }
  const reserve = centroid(L.zones?.reserveAnchorage?.polygon ?? []);
  return {
    land,
    berths: (L.piers ?? []).flatMap((p) => p.berths.map((b) => [b.position[0], b.position[2]] as Vec2)),
    cove, reef, fire, mint: m ? [m[0], m[1] + 12, m[2]] : null, ship: y ? [y[0], y[1] + 4, y[2]] : null, burn: bu ? [bu[0], bu[1] + 8, bu[2]] : null,
    town: (L.lights ?? []).filter((l) => l.kind === "window").map((l) => [l.position[0], l.position[2]] as Vec2),
    trees, waterfall, garden, reserve, monument, tint,
    // the Heptastadion's central arch, marked by the lanterns hung beneath it
    arches: (L.lights ?? []).filter((l) => l.kind === "arch_lamp").map((l) => l.position as Vec3),
  };
}

/** Distance from (px, pz) to the segment ab; the closest point is left in `hit`. */
const hit: Vec2 = [0, 0];
function segDist(px: number, pz: number, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1], l = dx * dx + dz * dz;
  const t = l ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / l)) : 0;
  hit[0] = a[0] + t * dx; hit[1] = a[1] + t * dz;
  return Math.hypot(px - hit[0], pz - hit[1]);
}

/** Even-odd point in polygon. */
function inside(px: number, pz: number, poly: Vec2[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > pz) !== (b[1] > pz) && px < ((b[0] - a[0]) * (pz - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/** Nearest of `pts` to (x, z): its distance, the point left in `hit`. */
function nearest(x: number, z: number, pts: Vec2[]): number {
  let d = Infinity;
  for (const p of pts) {
    const e = Math.hypot(p[0] - x, p[1] - z);
    if (e < d) { d = e; hit[0] = p[0]; hit[1] = p[1]; }
  }
  return d;
}

type PlotMap = ReadonlyMap<string, { readonly kind?: string }>;
/** Does the loaded civic quarter contain a plot of this kind? */
function hasPlotKind(plots: PlotMap | undefined, kind: string): boolean {
  if (!plots) return false;
  for (const p of plots.values()) if (p?.kind === kind) return true;
  return false;
}
/**
 * The Burn's activity for the furnace's voice: 0 when the civic layer is absent, banked or stale, or when the
 * civic service exposes a plot map without the Burn plot. Legacy unit-test stubs without `plots`
 * keep the layout-presence fallback.
 */
export function burnRateOf(c: {
  burnRate?: number; banked?: boolean; levels?: { readonly mint?: number; readonly burn?: number }; plots?: PlotMap;
} | undefined): number {
  const rate = c?.levels?.burn ?? c?.burnRate;
  if (!c || c.banked || !Number.isFinite(rate)) return 0;
  if (c.plots !== undefined && !hasPlotKind(c.plots, "burn")) return 0;
  return clamp01(rate ?? 0);
}

/**
 * The beam's passing: the peak gain (before the master) of the Pharos's breath when the sweep crosses the
 * camera. Follows the beam's reach (PSI, the beam's own signal: no new mapping, no pitch), fuller at night,
 * nothing when the lamp is unlit or its reading unavailable or stale, and muted as stale fog shows (stale data
 * owns the voice: the foghorn). Never above BREATH_PEAK.
 */
export function beamBreathPeak(reach: number, lit: boolean, night: number, fog: number): number {
  if (!lit || !Number.isFinite(reach)) return 0;
  const c = (x: number) => Math.max(0, Math.min(1, x));
  return BREATH_PEAK * (0.35 + 0.65 * c(reach)) * (0.7 + 0.3 * c(night)) * (1 - c(fog * 2.5));
}

const wrapPi = (a: number) => a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));
/** The breath foresees a crossing this far (s) ahead: two 4 Hz readings, so one late reading misses none. */
const BEAM_AHEAD = 0.5;
/** The music can align a phrase with a crossing well before the breath itself is due. */
export const BEAM_LOOKAHEAD_SEC = 12;
/** Stale-data fog at or above this is TRUE staleness (the music's stale veil). */
export const STALE_FOG = 0.35;
/** Below this turn across the camera (rad/s) the beam is held (reduced motion): no crossing, no breath. */
const BEAM_TURNING = 0.05;

/**
 * The sweep crossed the camera's bearing between two readings: the signed angle beam − bearing changed sign
 * while small (a jump through ±π is the far side, not a crossing).
 */
export function beamCrossed(prev: number, now: number): boolean {
  return Math.abs(prev) < 1 && Math.abs(now) < 1 && (prev < 0) !== (now < 0);
}

/** How far behind a look along (fx, fz) the offset (dx, dz) lies: 0 ahead or beside … →1 straight behind (soft near the listener). */
export function behindOf(dx: number, dz: number, fx: number, fz: number): number {
  return Math.max(0, Math.min(1, -(dx * fx + dz * fz) / (Math.hypot(dx, dz) + 40)));
}

/** Where in a rising front's sweep its far thunder rolls: two, while it is still out over the upwind sea. */
export const FRONT_ROLLS = [0.07, 0.21] as const;

/**
 * Thunder ahead of a storm front: how many far rolls are due by now (0..2), or -1 when there are none to come
 * — no front, an easing (clearing) front, a jump under FRONT_MIN, a front that brings no lightning (below
 * Warning: the same `strikesPerMin` the sky's lightning uses), or one already overhead (the local storm then
 * speaks for itself). The director never sends a front on the first reading or under reduced motion.
 */
export function frontThunderDue(f: FrontLike | null | undefined): number {
  if (!f || !(f.to - f.from >= FRONT_MIN) || !(targetsForLevel(f.to).strikesPerMin > 0) || !(f.progress < FRONT_HERE[0])) return -1;
  return FRONT_ROLLS.filter((p) => f.progress >= p).length;
}

/** The titans' conch: at most one per this many seconds, whatever the dockings. */
export const CONCH_GAP_SEC = 180;
/** Wreck Cove's `death` bonshō coalesces to at most one per hour. */
export const DEATH_BONSHO_GAP_SEC = 3600;
/** The anniversary bell's *ma*: the silence after which the answer rin/ping lands (s). */
export const ANNIVERSARY_MA_SEC = 9;
const ANNIVERSARY_DEATH_GUARD_SEC = 30;

/** The staged-moment kinds the harbour answers by ear (depeg and recovery deliberately none: never alarming). */
export type MomentCue = "launch-bell" | "cove-bell" | null;
export function momentCue(kind: string): MomentCue {
  return kind === "launch" ? "launch-bell" : kind === "death" ? "cove-bell" : null;
}

/** D-5: all ten live Titans sound the conch. */
export const CONCH_TITANS: ReadonlySet<string> = new Set(Object.keys(TITANS));

/**
 * A titan home at her berth (sim docking of one of the ten CONCH_TITANS): the conch sounds unless one sounded in
 * the last CONCH_GAP_SEC, a staged moment holds the stage (the scheduler's moment is never talked over), or stale
 * fog owns the voice.
 */
export function conchDue(id: string, nowSec: number, lastSec: number, staging: boolean, fog = 0): boolean {
  return CONCH_TITANS.has(id) && !staging && fog < STALE_FOG && !(nowSec - lastSec < CONCH_GAP_SEC);
}

/** A ship passes the listener within this (m, on the water), under way at least PASS_MIN_SPEED (m/s). */
export const PASS_RADIUS = 60, PASS_MIN_SPEED = 0.6;
/** At most PASS_MAX passing-hull sounds in any PASS_WINDOW_SEC. */
export const PASS_MAX = 2, PASS_WINDOW_SEC = 10;

/** Rate limit of the passing hulls: may one sound at `nowSec`, given the recent ones (pruned in place)? */
export function passAllowed(recent: number[], nowSec: number): boolean {
  while (recent.length && nowSec - recent[0] >= PASS_WINDOW_SEC) recent.shift();
  return recent.length < PASS_MAX;
}

/** The visitor's attention from the seconds since their last input: 1 for 3 min, then down to 0 over 60 s. */
export function attentionFor(idleSec: number): number {
  return idleSec < 180 ? 1 : Math.max(0, 1 - (idleSec - 180) / 60);
}

/** The deeper attention tier: 1 for 10 min, then down to 0 over the next 10 min (20 min total). */
export function deepAttentionFor(idleSec: number): number {
  return idleSec < 600 ? 1 : Math.max(0, 1 - (idleSec - 600) / 600);
}

/** The followed hull is the pose within this many metres of the chase target; the deck blend's ease (s). */
export const FOLLOW_RADIUS = 30, DECK_TAU_SEC = 1.5;

type TruthMap = Partial<Record<string, { readonly state?: string; readonly ageSec?: number | null }>>;
/** The endpoints a By ear cue reads, by letter (its source age is the oldest of them). */
const CUE_SOURCE: Readonly<Record<string, string>> = { p: "pegSummary", c: "stablecoins", s: "stress", b: "stability", m: "mintBurn" };

/**
 * The live By ear field guide: each data cue's status from the inputs the sound itself follows (never louder
 * than its evidence). `sounding`: its voice is in the mix now (or armed for its event); `quiet-calm`: the reading
 * is current and calls for quiet; `silent-stale` / `silent-unavailable`: its evidence is stale or missing, so it is
 * silent (the fog's voices then speak). Ages are the oldest source reading (s), null when unknown.
 */
export function cueStatuses(i: Partial<AmbienceInputs>, truth: TruthMap | undefined, o: { civic: boolean; music: boolean }): ActiveCues {
  const fog = !!i.stale || !i.dewsKnown || !i.psiLit || !i.seaAvailable, still = !!i.reduced, storm = i.storm ?? 0;
  const sea = i.seaAvailable, dews = i.dewsKnown, psi = i.psiLit, coins = truth?.stablecoins?.state;
  const kept = coins === "current", burn = i.burnRate ?? 0;
  const burnOk = i.burnAvailable ?? (o.civic && Number.isFinite(i.burnRate) && burn > 0);
  // id → [its evidence is current, its voice is in the mix, its sources]
  const table: Record<string, [unknown, unknown, string]> = {
    surf: [sea, (i.sea?.[0] ?? 0) > 0.12, "pc"], shoals: [sea, (i.reef ?? 0) > 0.05, "pc"],
    wind: [dews, 1, "s"], rain: [dews, (i.rain ?? 0) * (i.precipGate ?? 0) > 0.05, "s"], thunder: [dews, storm >= 0.6, "s"],
    "storm-weight": [dews, storm > 0.2, "s"], "recovery-one-third": [dews, i.recovery, "s"],
    "stale-veil": [1, fog, "cpsb"], foghorn: [1, fog, "cpsb"], kento: [1, fog && o.music && !still, "cpsb"],
    "pharos-breath": [psi, !still, "b"], "pharos-fire": [psi, (i.fire ?? 0) > 0.03, "b"], "pharos-cadence": [psi, i.calmPsi && o.music, "b"],
    mint: [i.mintAvailable, (i.mintRate ?? 0) > 0.08, "m"], burn: [burnOk, burn > 0.08, "m"],
    "ship-depeg-sawari": [i.pegCurrent && i.pegObserved !== false, !!i.selectedDepeg, "pc"], "cove-death": [kept, 0, "c"], "cove-anniversary": [kept, 0, "c"],
  };
  const out: Record<string, ActiveCue> = {};
  for (const [id, [ok, on, src]] of Object.entries(table)) {
    let ageSec: number | null = null, srcStale = false, srcMissing = false;
    for (const k of src) {
      const r = truth?.[CUE_SOURCE[k]!], a = r?.ageSec;
      if (a != null && Number.isFinite(a)) ageSec = Math.max(ageSec ?? 0, Math.round(a));
      if (r?.state === "stale") srcStale = true;
      else if (r?.state === "unavailable" || r?.state === "unknown") srcMissing = true;
    }
    const old = srcStale || (!!i.stale && !srcMissing && truth !== undefined);
    // a silent cue whose own evidence (or the whole harbour's truth) is stale says so; otherwise it is missing
    const status: CueStatus = ok ? (on ? "sounding" : "quiet-calm") : old ? "silent-stale" : "silent-unavailable";
    out[id] = { status, ageSec };
  }
  return out;
}

/** What happens at most once (or once an hour) per VISIT: it outlives the audio, which is released after ten minutes off. */
export interface FeederVisitState {
  /** the anniversary bell has rung */
  rang: boolean;
  /** the last conch and the last `death` bonshō (wall seconds; the latter coalesced to one per hour) */
  conchAt: number;
  lastDeathAt: number;
}

export class Feeder {
  private src: Sources | null = null;
  private srcFor: unknown = null;
  private unsubStrike: (() => void) | null = null;
  /** the beam's heading minus the camera's bearing from the tower and its audio time, last reading; the last breath's crossing */
  private beamDelta = Number.NaN;
  private beamAngle = Number.NaN;
  private beamTime = 0;
  private beamAt = -Infinity;
  /** the toro clock last observed while the lanterns were dark: watches for the anniversary count to arrive */
  private lastToroClock = -1;
  private readonly startedAt = performance.now();
  /** the rising front being heard, and how many of its far rolls have sounded */
  private front: FrontLike | null = null;
  private frontRolled = 0;
  /** the camera's right on the ground, kept for placing thunder */
  private readonly right: Vec2 = [1, 0];
  /** the listener (on the camera ray) and the last inputs, for placing the event cues between readings */
  private readonly ear: Vec3 = [0, 0, 0];
  private last: Partial<AmbienceInputs> = {};
  private unsubMoment: (() => void) | null = null;
  private unsubSim: (() => void) | null = null;
  /** lamp-wave chimes: tracker, cached anchors and the layout/wave key they were ranked for */
  private readonly lampWave = new LampWaveTracker();
  private lampAnchors: readonly LampAnchor[] = [];
  private lampFor: unknown = null;
  private lampWaveKey = "";
  /** camera motion: previous position and wall timestamp for the calm cadence and the glide voice */
  private prevCam: { x: number; y: number; z: number } | null = null;
  private prevCamAt = 0;
  /** the next beam crossing foreseen for the music */
  private nextBeamSec: number | null = null;
  /** the One Third recovery edge latch: the first reading only seeds it */
  private prevRecovery: boolean | null = null;
  /** when the anniversary's rin is due (wall seconds): a death bonshō never lands inside its ma */
  private anniversaryAt = -Infinity;
  /** the last civic ripple's kind: when both qualify they alternate, so the burn is never starved */
  private lastCivicKind: "mint" | "burn" = "burn";
  /** the next sparse Mint/Burn ripple (wall seconds) */
  private nextCivicAt = 0;
  private lastKoiRippleT0 = -Infinity;
  private koiSeeded = false;
  private nextKoiAt = -Infinity;
  /** each hull's last distance from the listener (passing hulls), its last-seen generation, and the recent passes' times */
  private passD = new Map<string, number>();
  private readonly passGenMap = new Map<string, number>();
  private passGen = 0;
  private passes: number[] = [];
  /** follow mode: the followed hull's id, the deck blend 0..1 and its last wall time */
  private followId: string | null = null;
  private deck = 0;
  private deckAt = 0;
  private readonly deckPose = { x: 0, y: 0, z: 0, hz: SHIP_CLASS_HZ.medium, speed: 0 };
  /** The By ear field guide's live statuses (the controller's snapshot reads them). */
  cues: ActiveCues = {};

  constructor(private readonly ctx: EngineContext, private readonly amb: Ambience, private readonly hooks: FeederHooks = {},
    private readonly visit: FeederVisitState = { rang: false, conchAt: -Infinity, lastDeathAt: -Infinity }) {}

  /**
   * World → sound: zoom, wind (DEWS), stale fog, night, and where the sources lie. The listener sits on the
   * camera ray, 45% of the way out from the target: nearness falls with the square of the distance to it,
   * and a source's pan is its bearing across the screen.
   */
  feed(idleSec: number): Partial<AmbienceInputs> {
    const { ctx, amb } = this;
    const nowMs = performance.now();
    const camPos = ctx.rig.camera?.position;
    let camSpeed = 0, dt = 0;
    if (camPos) {
      if (this.prevCam) {
        dt = (nowMs - this.prevCamAt) / 1000;
        if (dt > 1e-4) camSpeed = Math.hypot(camPos.x - this.prevCam.x, camPos.y - this.prevCam.y, camPos.z - this.prevCam.z) / dt;
      }
      this.prevCam = { x: camPos.x, y: camPos.y, z: camPos.z };
      this.prevCamAt = nowMs;
    }
    // unknown speed (no earlier pose, or a gap over 1 s) is not still
    const cameraStill = dt > 0 && dt <= 1 && camSpeed < 2.0;
    const L = ctx.services.get("layout");
    const lo = L?.camera.minDistance ?? 90, hi = L?.camera.maxDistance ?? 1150;
    const zoom = Math.max(0, Math.min(1, (ctx.rig.distance - lo) / (hi - lo)));
    const fog = ctx.services.get("readings")?.fog ?? 0;
    const life = ctx.services.get("life");
    const wind = life?.wind ?? 0.35;
    const weather = ctx.services.get("weather");
    const wetU = (ctx.uniforms as unknown as { uWetness?: { value: number } }).uWetness?.value ?? 0;
    const model = ctx.services.get("model");
    const lh = ctx.services.get("lighthouse");
    const psi = ctx.services.get("readings")?.psi;
    const psiLit = (lh?.lit ?? true) && psi?.lit === true;
    // a peg reading is current only while it AND the fleet it is joined to are (dispatch.ts liveFeed)
    const pegCurrent = model?.truth?.pegSummary?.state === "current" && model?.truth?.stablecoins?.state === "current";
    const pegObserved = (model?.boats ?? []).some((b) => b.state !== "wrecked" && (!b.nullPeg || b.activeDepeg));
    const selId = ctx.services.get("post")?.keylineTargets?.selected ?? null;
    const selBoat = selId ? (model?.boats ?? []).find((b) => b.id === selId) : null;
    const selectedDepeg = pegCurrent && !!selBoat?.activeDepeg;
    const sea = ctx.services.get("ocean")?.shared?.uSea?.value;
    const seaAvailable = pegCurrent && model?.readings?.seaState?.step != null && !model.readings.seaState.stale
      && !!sea && [sea.x, sea.y, sea.z, sea.w].every(Number.isFinite);
    const civic = ctx.services.get("civic");
    const civicPlots = (civic as { plots?: PlotMap } | undefined)?.plots;
    const mintRaw = civic?.levels?.mint ?? civic?.mintRate;
    const burnRaw = civic?.levels?.burn ?? civic?.burnRate;
    const reduced = !!ctx.services.get("motion")?.reduced;
    // TRUE staleness only (the fog has risen or the truth says stale): data not loaded yet is not "stale"
    const stale = fog >= STALE_FOG || model?.truth?.stablecoins?.state === "stale";
    const calmPsi = psiLit && !reduced && cameraStill && (psi?.band === "BEDROCK" || psi?.band === "STEADY");
    const inputs: Partial<AmbienceInputs> = {
      zoom: Math.sqrt(zoom), fog, night: ctx.uniforms.uNight.value, hour: ctx.timeOfDay.hour, clock: ctx.timeOfDay.clockHour,
      sea: seaAvailable && sea ? [sea.x, sea.y, sea.z, sea.w] : NEUTRAL_SEA, seaAvailable,
      pegCurrent, pegObserved, selectedDepeg, psiLit, stale, calmPsi,
      mintRate: clamp01(mintRaw ?? 0), mintAvailable: false,
      burn: 0, burnPan: 0, burnBack: 0, burnRate: burnRateOf(civic), burnAvailable: false,
      fire: 0, firePan: 0,
      waterfall: 0, waterfallPan: 0, garden: 0, gardenPan: 0, reserve: 0, reservePan: 0, monument: 0, monumentPan: 0,
      ...weatherInputs(weather, ctx.services.get("season"), wind, wetU),
      reduced,
      lean: ctx.services.get("quality")?.tier === "low",
      attention: attentionFor(idleSec),
      deepAttention: deepAttentionFor(idleSec),
    };
    // thunder answers the weather's lightning (subscribed once the service is there)
    if (!this.unsubStrike && weather?.onLightning) this.unsubStrike = weather.onLightning((e) => this.strike(e)) ?? (() => undefined);
    if (L) {
      if (this.srcFor !== L) { this.src = gatherSources(L); this.srcFor = L; }
      const S = this.src!;
      const t = ctx.rig.target, cam = ctx.rig.camera.position, e = ctx.rig.camera.matrixWorld.elements;
      const lx = t.x + (cam.x - t.x) * 0.45, ly = t.y + (cam.y - t.y) * 0.45, lz = t.z + (cam.z - t.z) * 0.45;
      const rl = Math.hypot(e[0], e[2]) || 1, rx = e[0] / rl, rz = e[2] / rl;   // the camera's right, on the ground
      this.right[0] = rx; this.right[1] = rz;
      this.ear[0] = lx; this.ear[1] = ly; this.ear[2] = lz;
      const near = (dg: number, h: number, ref: number) => Math.min(1, (ref * ref) / (dg * dg + h * h + 1));
      const panFrom = (ox: number, oz: number) => (x: number, z: number) => { const dx = x - ox, dz = z - oz; return Math.max(-1, Math.min(1, (dx * rx + dz * rz) / (Math.hypot(dx, dz) + 40))); };
      const pan = panFrom(lx, lz);
      // the camera looks down its -z: its forward on the ground; how far behind the listener's look a source lies
      const fl = Math.hypot(e[8], e[10]) || 1, fx = -e[8] / fl, fz = -e[10] / fl;
      const back = (x: number, z: number) => behindOf(x - lx, z - lz, fx, fz);
      // Ocean surf follows outer coasts. The koi lagoon has its own garden proximity.
      let dc = Infinity, cx = lx, cz = lz;
      const scanRing = (ring: Vec2[]) => {
        for (let i = 0, n = ring.length; i < n; i++) {
          const d = segDist(lx, lz, ring[i], ring[(i + 1) % n]);
          if (d < dc) { dc = d; cx = hit[0]; cz = hit[1]; }
        }
      };
      for (const part of S.land) scanRing(part.outer);
      let db = Infinity;
      for (const b of S.berths) db = Math.min(db, Math.hypot(b[0] - lx, b[1] - lz));
      inputs.shore = Number.isFinite(dc) ? near(dc, ly, 150) : 0.4;
      inputs.shorePan = pan(cx, cz); inputs.shoreBack = back(cx, cz);
      inputs.harbour = S.berths.length ? near(db, ly, 120) : 0.3;
      if (S.reef) { inputs.reef = near(Math.hypot(S.reef[0] - lx, S.reef[1] - lz), ly, 160); inputs.reefPan = pan(S.reef[0], S.reef[1]); inputs.reefBack = back(S.reef[0], S.reef[1]); }
      // the Pharos fire follows the live lantern, lit only by a current PSI lamp and out of the stale fog
      const firePos = vec3Of(lh?.lanternPosition) ?? S.fire;
      if (firePos) {
        inputs.fire = psiLit && fog < 0.85
          ? near(Math.hypot(firePos[0] - lx, firePos[2] - lz), ly - firePos[1], 70) * (lh?.litLevel ?? 1) * smoothstep(fog, 0.85, 0.55)
          : 0;
        inputs.firePan = pan(firePos[0], firePos[2]);
      }
      if (S.mint) {
        inputs.mint = near(Math.hypot(S.mint[0] - lx, S.mint[2] - lz), ly - S.mint[1], 80);
        inputs.mintPan = pan(S.mint[0], S.mint[2]); inputs.mintBack = back(S.mint[0], S.mint[2]);
        inputs.mintAvailable = civic?.banked === false && Number.isFinite(mintRaw)
          && (civicPlots === undefined || hasPlotKind(civicPlots, "mint"));
      } else inputs.mint = 0;
      // the Burn's furnace answers the Mint: its roar follows the burn activity, and it is silent (embers drawn
      // apart) whenever the mint-burn reading is stale or missing: never a faked fire
      if (S.burn) {
        inputs.burn = near(Math.hypot(S.burn[0] - lx, S.burn[2] - lz), ly - S.burn[1], 70);
        inputs.burnPan = pan(S.burn[0], S.burn[2]); inputs.burnBack = back(S.burn[0], S.burn[2]);
        inputs.burnRate = burnRateOf(civic);
        inputs.burnAvailable = civic?.banked === false && Number.isFinite(burnRaw)
          && (civicPlots === undefined || hasPlotKind(civicPlots, "burn"));
      } else inputs.burn = 0;
      // the wind's gusts are the shared cat's-paws (the ones that heel the fleet), felt where the listener is
      const g = ctx.services.get("gust");
      const paw = g?.at?.(lx, lz);
      inputs.paw = paw != null && Number.isFinite(paw) ? Math.max(0, Math.min(1, paw)) : -1;
      if (S.cove) { inputs.cove = near(Math.hypot(S.cove[0] - lx, S.cove[1] - lz), ly, 120); inputs.covePan = pan(S.cove[0], S.cove[1]); }
      this.knell(amb, inputs);
      if (S.ship) {
        // a service exposing its plot map has a Shipyard only once the deferred yard has built
        const shipReady = civicPlots === undefined || !!(civic as { yard?: unknown } | undefined)?.yard;
        inputs.ship = shipReady ? near(Math.hypot(S.ship[0] - lx, S.ship[2] - lz), ly - S.ship[1], 80) : 0;
        inputs.shipPan = pan(S.ship[0], S.ship[2]); inputs.shipBack = back(S.ship[0], S.ship[2]);
      } else inputs.ship = 0;
      if (S.town.length) { inputs.town = near(nearest(lx, lz, S.town), ly, 120); inputs.townPan = pan(hit[0], hit[1]); inputs.townBack = back(hit[0], hit[1]); }
      const onLand = S.land.some((p) => p.outer.length > 2 && inside(lx, lz, p.outer)
        && !p.holes.some((h) => h.length > 2 && inside(lx, lz, h)));
      inputs.land = onLand ? near(0, ly, 170) : 0.4 * (inputs.shore ?? 0);
      // on deck (follow mode) the DECORATIVE listener eases toward the followed hull: the trees, the falls, the
      // monuments and the arches are heard from her deck; every analytical voice stays camera-referenced
      const deck = this.onDeck(inputs, nowMs, !!inputs.reduced);
      const dk = deck ? this.deck : 0, hx = deck?.x ?? lx, hz = deck?.z ?? lz;
      const dx0 = lx + (hx - lx) * dk, dy0 = ly + ((deck?.y ?? ly) + 4 - ly) * dk, dz0 = lz + (hz - lz) * dk;
      const dnear = (x: number, z: number, h: number, ref: number) => near(Math.hypot(x - dx0, z - dz0), dy0 - h, ref);
      const dpan = panFrom(dx0, dz0);
      if (S.trees.length) {
        inputs.trees = near(nearest(dx0, dz0, S.trees), dy0, 140);
        inputs.treesPan = dpan(hit[0], hit[1]);
      } else {
        inputs.trees = 0; inputs.treesPan = 0;
      }
      // the waterways and the outer islands' landmarks
      const nearest3 = (pts: Vec3[], ref: number) => {
        let best = -1, bd = Infinity;
        for (const [k, p] of pts.entries()) {
          const dd = Math.hypot(p[0] - dx0, p[2] - dz0);
          if (dd < bd) { bd = dd; best = k; }
        }
        const p = pts[best];
        return p ? { near: dnear(p[0], p[2], p[1], ref), pan: dpan(p[0], p[2]), k: best } : null;
      };
      // the two falls: each Taki read follows its own fall (the nearer leads), sharing power by nearness
      const wf = S.waterfall.length ? nearest3(S.waterfall, 140) : null;
      if (wf) {
        inputs.waterfall = wf.near; inputs.waterfallPan = wf.pan;
        const other = S.waterfall.length > 1 ? S.waterfall[wf.k === 0 ? 1 : 0]! : null;
        if (other) {
          const n2 = dnear(other[0], other[2], other[1], 140);
          inputs.waterfallPan2 = dpan(other[0], other[2]);
          inputs.waterfallBalance = wf.near + n2 > 1e-6 ? wf.near / (wf.near + n2) : 0.5;
        }
      }
      if (S.garden) { inputs.garden = near(Math.hypot(S.garden[0] - lx, S.garden[1] - lz), ly, 120); inputs.gardenPan = pan(S.garden[0], S.garden[1]); }
      if (S.reserve) { inputs.reserve = near(Math.hypot(S.reserve[0] - lx, S.reserve[1] - lz), ly, 160); inputs.reservePan = pan(S.reserve[0], S.reserve[1]); }
      const m3 = S.monument.length ? nearest3(S.monument, 140) : null;
      if (m3) { inputs.monument = m3.near; inputs.monumentPan = m3.pan; inputs.monumentTint = S.tint[m3.k] ?? 0; }
      // the Heptastadion's arches (the genius loci's stone): near a span, or riding the Waterline rail beneath it
      const a3 = S.arches.length ? nearest3(S.arches, 60) : null;
      inputs.arch = Math.max(a3?.near ?? 0, (ctx.rig as { mode?: string }).mode === "rail" ? 1 : 0);
      // the lamps' dusk/dawn wave and arrival cascade chime softly (decorative, quiet at night)
      const wave = (ctx.services.get("lights") as { wave?: LampWaveParams } | undefined)?.wave;
      if (wave) {
        const key = `${wave.x}|${wave.z}|${wave.footY}|${wave.rMin}|${wave.rMax}|${wave.hTop}|${wave.fromEdge}`;
        if (this.lampFor !== L || this.lampWaveKey !== key) {
          this.lampFor = L; this.lampWaveKey = key;
          this.lampAnchors = buildLampAnchors(L, wave);
        }
        const events = this.lampWave.step({
          nowSec: amb.ac.currentTime,
          windowGlow: ctx.uniforms.uWindowGlow?.value ?? 0,
          lampArrive: lampWaveUniforms.uLampArrive.value,
          wave, reduced: !!inputs.reduced, anchors: this.lampAnchors, panOf: pan,
          sweepDelay: (x, z) => lampSweepDelay(lampSweepBin(x, z, wave.x, wave.z)),
        });
        for (const ev of events) this.lampNote(amb, ev);
      }
    }
    this.civicRipples(inputs, nowMs / 1000);
    const rec = !!inputs.recovery;
    if (this.prevRecovery === null) this.prevRecovery = rec;
    else {
      if (!this.prevRecovery && rec) {
        if (this.hooks.onRecovery) this.hooks.onRecovery();
        else amb.oneThird();
      }
      this.prevRecovery = rec;
    }
    if (!inputs.reduced && camSpeed > 28) {
      amb.cameraGlide?.(Math.min(1, (camSpeed - 20) / 140));
    }
    this.beam(amb, inputs);
    // the foreseen beam crossing (the music's kyū and its Awakening may land on it)
    const now = amb.ac.currentTime;
    inputs.nextBeamAt = this.nextBeamSec ?? (Number.isFinite(this.beamAt) && this.beamAt > now ? this.beamAt : null);
    amb.set(inputs);
    this.last = inputs;
    // The swim clock can restart. Seed silently on the first defined list (so an initially-empty list
    // does not swallow the first new ring) and consume repeats, resets and suppressed rings without replay.
    const rings = life?.koiRipples;
    if (!rings) {
      this.koiSeeded = false;
      this.lastKoiRippleT0 = -Infinity;
    } else {
      let newest: KoiRipple | undefined;
      for (const ring of rings) {
        if (Number.isFinite(ring.t0) && (!newest || ring.t0 > newest.t0)) newest = ring;
      }
      if (!this.koiSeeded) {
        this.koiSeeded = true;
        this.lastKoiRippleT0 = newest ? newest.t0 : -Infinity;
      } else if (newest) {
        const previous = this.lastKoiRippleT0;
        this.lastKoiRippleT0 = newest.t0;
        if (newest.t0 > previous && !reduced && amb.active !== false && now >= this.nextKoiAt) {
          this.nextKoiAt = now + 6.5;
          amb.triggerKoiRipple?.(L ? this.place(newest.x, newest.z, 120).pan : 0);
        }
      }
    }
    this.listen();
    if (L) this.passing(amb, !!inputs.reduced);
    this.frontThunder(amb, weather?.state?.front, !!inputs.reduced);
    this.cues = cueStatuses(inputs, model?.truth, { civic: !!civic && civic.banked === false, music: this.hooks.musicOn?.() ?? false });
    return inputs;
  }

  /**
   * Follow mode, read structurally: the camera's CHASE director holds its target on a hull, so the followed vessel
   * is the sim pose nearest the chase target (within FOLLOW_RADIUS m). The deck blend eases in over ~1.5 s and out
   * as the chase ends; the inputs gain the hull's class pitch and her way. Never under reduced motion (no chase).
   */
  private onDeck(inputs: Partial<AmbienceInputs>, nowMs: number, reduced: boolean): { x: number; y: number; z: number } | null {
    const { ctx } = this, rig = ctx.rig as { mode?: string; chaseId?: string | null; target?: { x: number; z: number } };
    const pose = ctx.services.get("sim")?.pose;
    let found = -1;
    if (reduced) {
      this.deck = 0; this.followId = null; this.deckAt = nowMs;
      inputs.deck = 0; inputs.deckSpeed = 0;
      return null;
    }
    if (rig.mode === "chase" && pose) {
      if (rig.chaseId != null) {
        found = pose.ids ? pose.ids.indexOf(rig.chaseId) : -1;
      } else if (rig.target) {
        let bd = FOLLOW_RADIUS;
        for (let i = 0; i < pose.count; i++) {
          const d = Math.hypot(pose.position[i * 3] - rig.target.x, pose.position[i * 3 + 2] - rig.target.z);
          if (d < bd) { bd = d; found = i; }
        }
      }
    }
    const dt = this.deckAt ? Math.min(1, (nowMs - this.deckAt) / 1000) : 0;
    this.deckAt = nowMs;
    this.deck += ((found >= 0 ? 1 : 0) - this.deck) * (1 - Math.exp(-dt / DECK_TAU_SEC));
    if (this.deck < 1e-3) this.deck = 0;
    const D = this.deckPose;
    if (found >= 0 && pose) {
      const id = pose.ids?.[found] ?? `#${found}`;
      if (id !== this.followId) {
        // her class pitch (the model's hull class; a "boat" or an unknown hull is a skiff)
        const boat = ctx.services.get("model")?.boats?.find((b) => b.id === id);
        D.hz = SHIP_CLASS_HZ[boat?.hullClass as ShipClass] ?? SHIP_CLASS_HZ.skiff;
      }
      this.followId = id;
      D.x = pose.position[found * 3]; D.y = pose.position[found * 3 + 1]; D.z = pose.position[found * 3 + 2];
      D.speed = clamp01((pose.speed[found] ?? 0) / 6);
    } else this.followId = null;
    if (!(this.deck > 0)) {
      inputs.deck = 0; inputs.deckSpeed = 0;
      return null;
    }
    // the chase ended: the listener eases back to the camera from where the deck last was (her way falls still)
    inputs.deck = this.deck; inputs.deckHz = D.hz; inputs.deckSpeed = this.followId ? D.speed : 0;
    return D;
  }

  /** Pan and nearness (0..1, `ref` m) of a world point for the listener. */
  private place(x: number, z: number, ref: number): { pan: number; near: number } {
    const [lx, ly, lz] = this.ear, dx = x - lx, dz = z - lz;
    return {
      pan: Math.max(-1, Math.min(1, (dx * this.right[0] + dz * this.right[1]) / (Math.hypot(dx, dz) + 40))),
      near: Math.min(1, (ref * ref) / (dx * dx + dz * dz + ly * ly + 1)),
    };
  }

  /** Subscribe (once each service is there) to the staged moments and to the sim's dockings. */
  private listen(): void {
    const { ctx } = this;
    const ev = ctx.services.get("events");
    const sim = ctx.services.get("sim");
    if (!this.unsubMoment && ev?.onMoment) {
      // a late subscriber is handed the moment already on stage synchronously: never replay its sound
      const skipInitial = ev.current;
      let subscribing = true;
      this.unsubMoment = ev.onMoment((m) => {
        const replay = skipInitial != null && (m === skipInitial || (m?.event?.id != null && m.event.id === skipInitial.event.id));
        if (subscribing && replay) return;
        this.moment(m.event.kind, m.event.coinId);
      });
      subscribing = false;
    }
    if (!this.unsubSim && sim?.onEvent) {
      this.unsubSim = sim.onEvent((e) => {
        if (e.kind !== "docking" || this.amb.active === false) return;
        const t = performance.now() / 1000;
        if (!conchDue(e.id, t, this.visit.conchAt, !!ctx.services.get("events")?.current, this.last.fog ?? 0)) return;
        this.visit.conchAt = t;
        const p = this.place(e.x, e.z, 160);
        this.amb.conch(0.45 + 0.4 * p.near, p.pan * 0.7);
      });
    }
  }

  /**
   * Ships under way passing the listener (a decorative mirror of the sim's motion): one crossing into
   * PASS_RADIUS at a time, at most PASS_MAX per PASS_WINDOW_SEC, none under reduced motion or from high up.
   */
  private passing(amb: Ambience, reduced: boolean): void {
    const pose = this.ctx.services.get("sim")?.pose;
    if (!pose) { this.passD.clear(); this.passGenMap.clear(); return; }
    const n = pose.count, [lx, ly, lz] = this.ear;
    const high = ly > 140, t = performance.now() / 1000;
    let warm = false;
    const gen = ++this.passGen;
    for (let i = 0; i < n; i++) {
      const id = pose.ids?.[i] ?? `#${i}`;
      this.passGenMap.set(id, gen);
      // the followed hull is the listener's own deck: she never passes herself
      if (id === this.followId) { this.passD.delete(id); continue; }
      const ph = pose.phase[i], v = pose.speed[i];
      const x = pose.position[i * 3], z = pose.position[i * 3 + 2];
      const d = Math.hypot(x - lx, z - lz), was = this.passD.get(id);
      this.passD.set(id, d);
      // under way: casting off, sailing, approaching (sim PHASES 1..3)
      if (ph < 1 || ph > 3 || !(v > PASS_MIN_SPEED) || reduced || high) continue;
      if (d < 3 * PASS_RADIUS) warm = true;
      // first sighting only seeds the hull's current distance: already inside the radius is not a crossing
      if (was === undefined) continue;
      if (!(d <= PASS_RADIUS && was > PASS_RADIUS) || !passAllowed(this.passes, t)) continue;
      this.passes.push(t);
      const h = pose.heading[i], ahead = Math.min(18, v * 2.4);
      const a = this.place(x, z, 45), b = this.place(x + Math.sin(h) * ahead, z + Math.cos(h) * ahead, 45);
      amb.passing(0.35 + 0.65 * a.near, a.pan * 0.8, b.pan * 0.8);
    }
    for (const [id, seen] of this.passGenMap) {
      if (seen !== gen) { this.passGenMap.delete(id); this.passD.delete(id); }
    }
    if (warm) { amb.prepare("swish"); amb.prepare("flap"); }
  }

  /** A staged moment (the scheduler's: rare, budgeted, nothing under reduced motion): its sound, if any. */
  private moment(kind: string, coinId: string | null): void {
    // soft-stopped or hidden: nothing sounds, so no cooldown is spent
    if (this.last.reduced || this.amb.active === false) return;
    const cue = momentCue(kind), I = this.last;
    if (cue === "cove-bell") {
      // a `death` is coalesced to at most one bonshō per hour; weather/DANGER never triggers it
      const nowWall = performance.now() / 1000;
      if (nowWall - this.visit.lastDeathAt < DEATH_BONSHO_GAP_SEC || nowWall < this.anniversaryAt + 3) return;
      this.visit.lastDeathAt = nowWall;
      const lvl = 0.45 + 0.4 * (I.cove ?? 0), pan = (I.covePan ?? 0) * 0.6;
      if (this.hooks.onBonsho) this.hooks.onBonsho(lvl, pan);
      else {
        // structural fakes may omit the Phase 3A method; a real Ambience always carries it
        if (typeof this.amb.bonsho === "function") this.amb.bonsho(lvl, pan);
        else this.amb.coveBell(lvl, pan);
      }
    } else if (cue === "launch-bell") {
      const sim = this.ctx.services.get("sim");
      const i = coinId && sim?.indexOf ? sim.indexOf(coinId) : -1, pos = sim?.pose?.position;
      this.amb.launchBell(i >= 0 && pos ? this.place(pos[i * 3], pos[i * 3 + 2], 160).pan * 0.6 : (I.shipPan ?? 0) * 0.6);
    }
  }

  /** A storm front rising over the upwind horizon: two far, low rolls from that side before its rain arrives. */
  private frontThunder(amb: Ambience, f: FrontLike | null | undefined, reduced = !!this.last.reduced): void {
    if (reduced) { this.front = null; return; }
    const due = frontThunderDue(f);
    if (due < 0 || !f) { this.front = null; return; }
    // a new front (the director's object): heard from now on, at most one roll at once if it is already under way
    if (f !== this.front) { this.front = f; this.frontRolled = Math.max(0, due - 1); amb.prepare("rumble"); }
    if (due <= this.frontRolled) return;
    this.frontRolled = due;
    // from upwind: against the gust field's downwind direction, across the camera's right
    const g = this.ctx.services.get("gust");
    const ux = -(g?.dirX ?? 0), uz = -(g?.dirZ ?? 0);
    const pan = Math.max(-1, Math.min(1, ux * this.right[0] + uz * this.right[1]));
    amb.thunder(20 + 8 * due, 0.3, pan * 0.8, 0.4, true);
  }

  /** A dead coin's anniversary today (the panel's "anniversary today"): the cove's bell, once per visit. */
  private knell(amb: Ambience, inputs: Partial<AmbienceInputs>): void {
    if (this.visit.rang) return;
    const nowWall = performance.now() / 1000;
    const toro = this.ctx.services.get("life")?.toro;
    if (toro) {
      // wait for the visuals' first model read, then stay armed while the lanterns are dark: a later count bump rings
      if (!toro.checked || performance.now() - this.startedAt < 12_000) return;
      if (toro.count <= 0) { this.lastToroClock = toro.clock; return; }
      // after a dark checked read, only a newer clock (a fresh recheck) may bring the lanterns
      if (toro.clock <= this.lastToroClock) return;
      if (nowWall - this.visit.lastDeathAt < ANNIVERSARY_DEATH_GUARD_SEC) return;
      this.lastToroClock = toro.clock;
      // the visuals' anniversary lanterns are the one truth: ring iff lanterns are adrift
      this.visit.rang = true;
      this.ringAnniversary(amb, inputs);
      return;
    }
    if (performance.now() - this.startedAt < 12_000) return;
    const model = this.ctx.services.get("model");
    const wrecks = model?.readings?.wrecks;
    if (!wrecks?.length) return;
    const liveIds = new Set(model?.boats?.map((b) => b.id) ?? []);
    const today = worldToday();
    if (nowWall - this.visit.lastDeathAt < ANNIVERSARY_DEATH_GUARD_SEC) return;
    this.visit.rang = true;
    if (!wrecks.some((w) => !liveIds.has(w.id) && anniversaryToday(w.deathDate, today))) return;
    this.ringAnniversary(amb, inputs);
  }

  private ringAnniversary(amb: Ambience, inputs: Partial<AmbienceInputs>): void {
    const lvl = 0.55 + 0.45 * (inputs.cove ?? 0), pan = (inputs.covePan ?? 0) * 0.6;
    this.anniversaryAt = performance.now() / 1000 + ANNIVERSARY_MA_SEC;
    amb.anniversary(lvl, pan, ANNIVERSARY_MA_SEC);
  }

  /** Sparse Mint/Burn ripples: at most one every 10–17 s, only while displayed activity is near and audible. */
  private civicRipples(inputs: Partial<AmbienceInputs>, nowWall: number): void {
    if (inputs.reduced) return;
    if (this.nextCivicAt === 0) this.nextCivicAt = nowWall;
    if (nowWall < this.nextCivicAt) return;
    const mint = !!inputs.mintAvailable && (inputs.mintRate ?? 0) > 0.08 && (inputs.mint ?? 0) > 0.12;
    const burn = (inputs.burnRate ?? 0) > 0.08 && (inputs.burn ?? 0) > 0.12;
    if (!mint && !burn) return;
    this.nextCivicAt = Math.max(this.nextCivicAt + 10 + (nowWall % 8), nowWall + 10);
    const kind = mint && burn ? (this.lastCivicKind === "mint" ? "burn" : "mint") : mint ? "mint" : "burn";
    this.lastCivicKind = kind;
    const pan = (kind === "mint" ? inputs.mintPan : inputs.burnPan) ?? 0, lvl = (kind === "mint" ? inputs.mintRate : inputs.burnRate) ?? 0;
    if (this.hooks.onCivicRipple) this.hooks.onCivicRipple(kind, pan, lvl);
    else this.amb.civicRipple?.(kind, pan, lvl);
  }

  /** Dispatch one lamp-wave chime: the controller/music route first, else the ambience's own chime. */
  private lampNote(amb: Ambience, ev: LampEvent): void {
    if (this.hooks.onLampNote) { this.hooks.onLampNote(ev); return; }
    amb.lampChime(ev.freqHz, ev.pan, ev.vel, amb.ac.currentTime + ev.atOffsetSec);
  }

  /**
   * The beam's passing (E33): one breath each time the sweep crosses the camera. The sweep's own turn across
   * the camera, read four times a second, foresees the next crossing, and its breath is scheduled once on the
   * audio clock (a 1.2 s sweep is neither aliased nor doubled); a crossing a late reading missed breathes at
   * once. Never while the beam is held (reduced motion); silent when the PSI reading is unavailable or stale.
   */
  private beam(amb: Ambience, inputs: Partial<AmbienceInputs>): void {
    const { ctx } = this;
    const lh = ctx.services.get("lighthouse");
    const lp = lh?.lanternPosition;
    const psi = ctx.services.get("readings")?.psi;
    const reach = ctx.services.get("beam")?.reach?.() ?? psi?.reach ?? 0;
    const lit = (lh?.lit ?? true) && psi?.lit === true;
    const peak = beamBreathPeak(reach, lit, inputs.night ?? 0, inputs.fog ?? 0);
    if (inputs.reduced || !lh?.sweepAngle || !lp || !(peak > 1e-4)) {
      this.beamDelta = this.beamAngle = Number.NaN; this.beamAt = -Infinity;
      this.nextBeamSec = null;
      amb.cancelBeam();
      return;
    }
    const cam = ctx.rig.camera.position, now = amb.ac.currentTime;
    const angle = lh.sweepAngle(), d = wrapPi(angle - Math.atan2(cam.x - lp.x, cam.z - lp.z));
    const prev = this.beamDelta, dt = now - this.beamTime;
    const turning = dt > 0 && dt < 0.6 && Math.abs(wrapPi(angle - this.beamAngle) / dt) >= BEAM_TURNING;
    this.beamAngle = angle;
    this.beamDelta = d; this.beamTime = now;
    if (!turning) {
      // (this reading is kept: the next one already measures the turn from it)
      this.beamAt = -Infinity;
      this.nextBeamSec = null;
      amb.cancelBeam();
      return;
    }
    // the sweep's turn across the camera since the last reading (rad/s), ~0 while held; after a gap, start afresh
    const omega = wrapPi(d - prev) / dt, speed = Math.abs(omega);
    if (!(speed >= BEAM_TURNING)) { this.beamAt = -Infinity; this.nextBeamSec = null; return; }
    const phase = d * Math.sign(omega);
    const period = (2 * Math.PI) / speed, next = (phase < 0 ? -phase : 2 * Math.PI - phase) / speed;
    const at = next <= BEAM_AHEAD ? now + next : beamCrossed(prev, d) ? now : Number.NaN;
    // (that crossing already has its breath)
    if (at >= this.beamAt + 0.5 * period) {
      this.beamAt = at;
      amb.beamPass(peak, (inputs.firePan ?? 0) * 0.5, period, at);
    }
    this.nextBeamSec = next <= BEAM_LOOKAHEAD_SEC ? now + next
      : Number.isFinite(this.beamAt) && this.beamAt > now ? this.beamAt : null;
  }

  /** A lightning strike: its thunder, delayed by its distance, from where it struck (azimuth 0 = -z, +π/2 = +x). */
  private strike(e: StrikeLike): void {
    const { amb } = this;
    const az = finite(e.azimuth, 0), dx = Math.sin(az), dz = -Math.cos(az);
    const pan = Math.max(-1, Math.min(1, dx * this.right[0] + dz * this.right[1]));
    const km = finite(e.distanceKm, 10);
    amb.thunder(km, finite(e.intensity, 0.6), pan * 0.8, finite(e.thunderDelaySec, (km * 1000) / 343));
  }

  dispose(): void {
    this.unsubStrike?.(); this.unsubStrike = null;
    this.unsubMoment?.(); this.unsubMoment = null;
    this.unsubSim?.(); this.unsubSim = null;
    this.lampWave.reset();
  }
}
