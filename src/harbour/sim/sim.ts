/**
 * HarbourSim: boat poses at wall-clock time t.
 *
 * Normal sailing is a pure function of (model, layout, UTC): the static Plan (plan.ts) says where
 * every hull is at every second of the 6-hour cycle, so every viewer sees the same harbour. On top
 * of it, one-off voyages play only for real snapshot diffs (depeg → Shoals, recovery → resume,
 * new coin → Slipway launch, death → tow to Wreck Cove, portfolio change → re-route) and for
 * stale data (finish the leg, then hold). poseAt() writes preallocated typed arrays: no per-frame
 * allocation.
 */
import { HullStations, HULL_STATION_OFFSETS as SEP_K } from "./hull-clearance";
import type { HarbourLayout, HullClass } from "../layout/types";
import { u01 } from "../model/classify";
import { isTokenizedFund, type BoatState, type HarbourModel } from "../model/types";
import { buildSimLayout, nearestNode, slotsOverlap, CLASS_ORDER, PREVAILING_WIND_FROM, type SimLayout, type Slot } from "./layout-graph";
import { clearance, hullClearance, type CoastGrid, type PrecomputedObstacleFields } from "./obstacles";
import { seedOutings, type OutingSeed } from "./outings";
import { legControlPoints } from "./routes";
import { ACCEL, buildPath, evalLeg, hullMargin, IO_LANE, IO_LOA, IO_S, IO_SEP, IO_T, legTiming, samplePath, LEG_APPROACH, LEG_CAST_OFF, LEG_HOLD, LEG_HOLD_END, LEG_TURN, newLegTiming, type LegTiming, type PathRec } from "./path";
import { boatLocalTime, emptyPlan, hydratePlan, seedLegTimes, CYCLE_S, findSegment, MANOEUVRE_S, SEG_DOCK, SPEED, forwardClock, ZONE_PAD_S, type BoatPlan, type Plan, type RepLeg, type ZoneReservation } from "./plan";
import { hypot } from "./math";
import { snapshotStill, writeStill, type StillPose } from "./still-pose";
import { slotFootprint, isTitanBoat } from "./footprint";
import { inZone, pathZoneRanges, polylineUnderBridges } from "./bridges";
import { pathClear, buildPlanLegPath, pathKey, PREFETCH_S, reservePlanHolds, sailSetAt, type PathRequest, type PreparedPlan } from "./plan-paths";

const { min, max, sin, cos, PI, sqrt, abs, round, atan2 } = Math;

export const PHASES = ["docked", "casting-off", "sailing", "approaching", "moored", "anchored"] as const;
export type Phase = (typeof PHASES)[number];
export const PH_DOCKED = 0, PH_CASTING_OFF = 1, PH_SAILING = 2, PH_APPROACHING = 3, PH_MOORED = 4, PH_ANCHORED = 5;

/** Why a hull is on a one-off voyage (0 = following the plan). */
export const EV_NONE = 0, EV_TO_SHOALS = 1, EV_REJOIN = 2, EV_LAUNCH = 3, EV_TOW = 4, EV_STALE = 5;

export interface PoseBuffer {
  count: number;
  /** Boat ids in model.boats order (index i ↔ model.boats[i]). */
  ids: readonly string[];
  /** x, y, z per boat (y = sea level; the renderer adds swell). */
  position: Float32Array;
  heading: Float32Array;
  heel: Float32Array;
  /** 0 = furled … 1 = set. */
  sailState: Float32Array;
  /** m/s along the path. */
  speed: Float32Array;
  /** Index into PHASES. */
  phase: Uint8Array;
  /** Slot (berth/mooring/raft/shoals/wreck) index while at one, else the destination; -1 none. */
  slot: Int32Array;
  /** EV_* code of the voyage being sailed. */
  event: Uint8Array;
  /**
   * Mooring lines out, 0..1: 0 under way; after arrival they are thrown and made fast (bow line, then
   * stern line, then the spring: 1 = all fast); before casting off they are let go and hauled aboard.
   */
  lines: Float32Array;
  /**
   * 1 while she is out on a harbour outing (D22): DECLARED-DECORATIVE, a loop out of her harbour and
   * back to her own berth that carries no data ("out for a sail", never "sailing to <chain>").
   */
  outing: Uint8Array;
  /**
   * The lane offset + give-way shove applied this frame (x, z per boat, m; 0 when none): the renderer yaws the
   * hull into its rate of change so she steers round a neighbour instead of crabbing sideways (07-M8).
   */
  drift: Float32Array;
  /**
   * Extra pitch (rad, + bow up), and position y: 1 while she is on the launching ways (the renderer seats her
   * keel on the ground there), else 0. 07-M12: the slide down the ways and the rebound after the splash.
   */
  pitch: Float32Array;
}

/**
 * 07-M6: DECLARED-DECORATIVE harbour tugs (a rowed lighter, hover "harbour tug"; they carry no data). One leads
 * each dying hull (EV_TOW) to Wreck Cove on a towline, casts off a couple of hull lengths short of the strand,
 * turns and rows home along the tow's path (offset to her starboard) and is gone at its start. A pure function
 * of the tow voyage (its path, timing and start).
 */
export const MAX_TUGS = 4;
export interface TugBuffer {
  count: number;
  x: Float32Array;
  z: Float32Array;
  heading: Float32Array;
  /** Index of the hull she tows, while the towline is fast (else -1: rowing home). */
  of: Int32Array;
}
/** Tug: towline length beyond the dying hull's bow (m, + 1.5 LOA), rowing speed home (m/s), turning radius (m). */
const TUG_LINE = 6, TUG_V = 1.6, TUG_R = 6;
/**
 * 07-M7 adrift: a depegged hull drifts to the Shoals at this share of her pace, her canvas half loose and
 * flogging, her head wandering (±ADRIFT_YAW rad about the path), listing more as she goes; on recovery she
 * sheets home over SHEET_HOME_S and comes upright.
 */
const ADRIFT_PACE = 0.6, ADRIFT_YAW = 0.2, SHEET_HOME_S = 30;
/** 07-M12: the slide down the ways (s), and the splash: pitch rebound amplitude (rad), decay (s), period (s). */
const SLIDE_S = 7, SPLASH_PITCH = 0.09, SPLASH_DECAY = 1.8, SPLASH_T = 2.8;

/** A sim event for listeners (audio, moments): the coin, what happened, where (world x, z). */
export type SimEventKind = "launch" | "tow" | "to-shoals" | "rejoin" | "docking";
export interface SimEvent {
  id: string; kind: SimEventKind; x: number; z: number;
  /** P2-A: a "rejoin" names the state she returns from (the Shoals: a recovery, saluted home by her berth neighbours). */
  from?: BoatState;
}
const EV_KIND: Record<number, SimEventKind | undefined> = { [EV_LAUNCH]: "launch", [EV_TOW]: "tow", [EV_TO_SHOALS]: "to-shoals" };

interface Tow { path: PathRec; tm: LegTiming; t0: number; loa: number; ahead: number; tRel: number; sEnd: number; tEnd: number }

const MODE_PLAN = 0, MODE_VOYAGE = 1, MODE_HOLD = 2;
const END_HOLD = 0, END_PLAN = 1;
const SETTLE_S = 25;
/** Lines: thrown and made fast over this many seconds after arrival; let go over this many before casting off. */
const LINES_IN_S = 7, LINES_OUT_S = 4;
/** The fender bump: she carries a little way into the fenders, rebounds, settles (s, rad/s, m). */
const BUMP_T0 = 0.8, BUMP_W = (2 * PI) / 4, BUMP_DECAY = 1.6, BUMP_END = 7, BUMP_A = 0.2;
const SHOALS_RING = 14;
/** Hulls under way spread across a lane this wide (± metres): by the speed they make, slow to starboard. */
const LANE_HALF = 7;
/** Leg cruise speed (m/s) at the lane's centre line, and the speed spread that spans its half-width. */
const LANE_V_MID = 3.0, LANE_V_SPAN = 1.6;
/** Own lane jitter (± m, by id), so hulls making the same speed do not stack exactly. */
const LANE_JITTER = 1.2;
/** Give-way passes per second solved (the second settles shoves the first one caused). */
const SEP_PASSES = 2;
/** Then the centres: how far off an encounter counts (m), the water kept past touching beams (m), passes, neighbours. */
const ENCOUNTER_M = 34, CENTRE_GAP = 1, SETTLE_PASSES = 3, PART_PASSES = 3, MAX_PAIRS = 48;
/** The most those pushes may move her in all, past half her beam (m): what a blended second can ask of one frame. */
const SETTLE_MOST = 16;
/** Within this many seconds of a berth she holds her own line, and bigger hulls keep off her instead. */
const FIRM_S = 6;
/** Shore kept by a settled push beyond a path's own margin (m), for the frames between two seconds. */
const SETTLE_SHORE = 0.3;
/** The last parting of the shown centres: water kept past touching beams, and the least shore it leaves (m). */
const SHOWN_GAP = 0.15, SHOWN_SHORE = 0.2;
/**
 * The shove and the mooring sheer are solved at whole seconds of UTC and blended between them (quadratic B-spline:
 * three seconds of support, C1, inside the hull of its samples). Whatever a crowded instant asks for, no hull is
 * moved faster than her solution changes in a second, and a cold seek reads the very same seconds.
 */
const KNOT_S = 1;
/**
 * A Titan's way round hulls at rest and bigger Titans: how near counts and the five-station gap she keeps (m), the
 * easing in and out and the longest leg planned either way (s), the seconds between nodes, the sweeps that pull the
 * line taut and those that finish it, and how dear a turn is beside a move (her length times this, per radian).
 */
const DETOUR_NEAR = 1.2, DETOUR_GAP = 0.5, DETOUR_EASE = 26, DETOUR_MAX = 900, DETOUR_STEP = 4, DETOUR_SWEEPS = 24, DETOUR_FINISH = 6, DETOUR_LEVER = 0.3;
/** Seconds looked ahead and behind for the closest point of an encounter: it settles which side she passes on. */
const LOOK_S = 12;
const CELL = 48, G = 34, O = CELL * G / 2;
const DOCK_HORIZON = SETTLE_S + LINES_IN_S;
/** A voyage begun under way (re-plan, depeg, recovery) eases her give-way shove in over this long (s). */
const PUSH_FADE_S = 12;
/** The most a moored hull sheers round her buoy away from a hull passing close (rad). */
const MOORED_SHEER = 0.45;
/** She sheers in full while at least this much water (m) is left to a still neighbour, checked in this many steps. */
const SHEER_ROOM = 1, SHEER_STEPS = 8;
/** Water kept between hulls by the separation pass (m), and the most it may shove a hull sideways. */
const SEP_GAP = 1.2;
/** The shove eases in over this many metres before the gap is reached (no sudden sidesteps). */
const SEP_RAMP = 6;
/** Extra tie-break toward each side for hulls dead level in one lane at one pace (twins off one plan). */
const TWIN_TIE = 1.0;
/** Mooring yaw periods (s): each divides the 6 h cycle, so the whole harbour still repeats exactly. */
const YAW_PERIODS = [40, 45, 48, 50, 54, 60, 72, 75, 80, 90, 96, 100, 108, 120, 135, 144, 150];

/**
 * 07-M5: a slow decorative veer of the wind (rad, ±~13°; periods 1350 s and 540 s divide the 6 h cycle, so the
 * harbour still repeats exactly). It turns the swinging hulls (each a little behind, by her own lag: the
 * anchorage wheels as one, raggedly) and the render wind (flags, gusts); paths and plan keep
 * the layout wind. Decorative only: never data.
 */
export function windVeer(t: number): number {
  const TAU = 2 * PI;
  return 0.17 * sin((TAU * t) / 1350 + 0.7) + 0.06 * sin((TAU * t) / 540 + 2.1);
}

interface Voyage {
  path: PathRec;
  tm: LegTiming;
  t0: number;
  D: number;
  endSlot: number;
  endMode: number;
  endPhase: number;
  kind: number;
  startHeading: number;
  /** She was aground on the Shoals when this voyage began (a recovery: canvas sheeted home, she comes upright). */
  fromShoals?: boolean;
  /** 07-M12 a launch: the ways she slides down first, stern first, over SLIDE_S (top x, z → foot x, z, heading down). */
  launch?: [number, number, number, number, number];
}

/** A whole second worked out ahead of the clock: what it was worked out from, so a changed plan or a late path redoes it. */
interface Solved { k: number; version: number; paths: number; pending: boolean; wind: number }
/** The fleet at that second: places, headings, the first give-way offset (lane and shove, m) and the sheer round the buoy (rad). */
interface Second extends Solved {
  x: Float32Array; z: Float32Array; h: Float32Array; lx: Float32Array; lz: Float32Array; ox: Float32Array; oz: Float32Array;
  /** Swing round the buoy of a moored hull; extra heading of a Titan on a detour (rad). */
  sheer: Float32Array;
  /** As this.under and this.free (under 0 too while her route is still on its way); moving = 1 under way this second. */
  under: Float32Array; free: Float32Array; moving: Uint8Array;
  /** How far (0..1) a Titan's planned detour replaces the give-way rules. */
  detour: Float32Array;
}
/** One Titan's way round the others over the whole seconds a..b: her offset (m) and extra heading (rad) at each. */
interface Detour { a: number; b: number; x: Float64Array; z: Float64Array; turn: Float64Array; pending: boolean; paths: number;
  /** She lies at a berth at that end, and the Titans under way she rounds. */
  atA: boolean; atB: boolean; others: number[] }
/** The shove finally taken at that second (m), off the lane. */
interface Knot extends Solved { x: Float32Array; z: Float32Array; sheer: Float32Array; detour: Float32Array }

interface BoatRt {
  id: string;
  cls: HullClass;
  loa: number;
  plan: BoatPlan;
  mode: number;
  cursor: number;
  legSeg: number;
  legPath: PathRec | null;
  legTm: LegTiming;
  /** The current leg casts off this much before its slot in the plan / arrives this much after. */
  legEarly: number;
  legLate: number;
  /** Last evaluated leg-local time and the leg's effective duration (for stale freezes). */
  legLocal: number;
  legD: number;
  /** Next leg already queued for look-ahead path building. */
  prefetchSeg: number;
  /** The current path failed clearance: outings stay berthed; circuit boats hold their last safe pose. */
  legStay: boolean;
  /** That leg was timed while solving a second ahead of the clock. */
  legAhead: boolean;
  voyage: Voyage | null;
  holdSlot: number;
  holdPhase: number;
  /** When a voyage put her in the slot she holds (s, sim clock; -1e9 = she has always been there). */
  holdSince: number;
  heelBase: number;
  lag: number;
  phi: number;
  /** Own yaw at a swinging mooring: amplitude (rad) and two periods (s); lane offset (m). */
  yawA: number;
  yawP: number;
  yawP2: number;
  laneOff: number;
  beam: number;
  shoals: boolean;
  wrecked: boolean;
  reserve: boolean;
  /** Per-hull constants, hashed and derived once per model: the side she lists / rolls to (±1), her wreck list (0..1), surge and fender-bump scales. */
  side: number;
  list: number;
  surge: number;
  bumpK: number;
  /** 07-M6: her last voyage under tow (kept until the tug is home). */
  tow: Tow | null;
  reducedPlan: boolean;
  reducedStill: boolean;
  safePose: { x: number; z: number; h: number; still?: StillPose; slot?: number; speed?: number } | undefined;
}

const f32 = (n = 0): Float32Array<ArrayBuffer> => new Float32Array(n);
const f64 = (n: number): Float64Array<ArrayBuffer> => new Float64Array(n);
const newTiming = (): LegTiming => newLegTiming();
const newPose = (): PoseBuffer => ({ count: 0, ids: [], position: f32(), heading: f32(), heel: f32(), sailState: f32(), speed: f32(), phase: new Uint8Array(0), slot: new Int32Array(0), event: new Uint8Array(0), lines: f32(), outing: new Uint8Array(0), drift: f32(), pitch: f32() });
const cellOf = (v: number): number => min(G - 1, max(0, Math.floor((v + O) / CELL)));
const clamp01 = (u: number): number => min(1, max(0, u));
const smooth01 = (u: number): number => { const v = clamp01(u); return v * v * (3 - 2 * v); };
const underWay = (ph: number): boolean => ph === PH_CASTING_OFF || ph === PH_SAILING || ph === PH_APPROACHING;

/** Where hull i lies in that pose. */
const lyingAt = (p: PoseBuffer, i: number) => ({ x: p.position[i * 3], z: p.position[i * 3 + 2], h: p.heading[i] });

/** Leg-local time at which the hull comes to rest at the far end (before any spare time spent there). */
function arrivalT(tm: LegTiming, path: PathRec): number {
  return tm.tHold + tm.tW0 + tm.tTurn + (path.rev ? tm.tAstern : 0) + tm.tf + tm.tW1;
}

export interface SimStats {
  underWay: number;
  docked: number;
  moored: number;
  anchored: number;
  voyages: number;
  overflow: number;
  /** Of those under way, hulls out on a decorative harbour outing (D22). */
  outings: number;
  /** Arrivals (berth or mooring made) counted since the sim started, over the frames it was posed. */
  dockings: number;
  pathMisses: number;
  /** The plan's expectation: hulls under way on average, and arrivals per minute (circuits + outings). */
  expectedUnderWay: number;
  expectedDockingsPerMin: number;
}

export class HarbourSim {
  readonly layout: SimLayout;
  plan!: Plan;
  model!: HarbourModel;
  readonly pose: PoseBuffer;
  /** Wind the hulls lie to: bow heading into the wind (radians) and 0..1 strength (DEWS weather). */
  readonly wind = { fromRad: PREVAILING_WIND_FROM, strength: 0.35, /** decorative veer now (07-M5, rad): render wind only */ veer: 0, get displayFromRad() { return this.fromRad + this.veer; } };
  /** 07-M6 harbour tugs this frame (decorative). */
  readonly tugs: TugBuffer = { count: 0, x: f32(MAX_TUGS), z: f32(MAX_TUGS), heading: f32(MAX_TUGS), of: new Int32Array(MAX_TUGS) };
  private listeners = new Set<(e: SimEvent) => void>();
  /** A launch is being routed (its rejoin voyage is a launch). */
  private launching = false;
  readonly stats: SimStats = { underWay: 0, docked: 0, moored: 0, anchored: 0, voyages: 0, overflow: 0, outings: 0, dockings: 0, pathMisses: 0, expectedUnderWay: 0, expectedDockingsPerMin: 0 };
  frozen = false;

  private rt: BoatRt[] = [];
  private index = new Map<string, number>();
  private pathCache = new Map<string, PathRec>();
  /** Synchronous reference-planner lookahead (tests only); production requests the persistent worker. */
  private prefetch: Array<[number, number, number, number]> = [];
  private prefetchKeys = new Set<string>();
  private builtThisFrame = 0;
  private missingPaths = new Set<string>();
  private itineraryCache = new Map<string, { segment: number; value: { legs: Array<{ pts: Float32Array; current: boolean }>; ports: Array<[number, number]> } }>();
  private itineraryId: string | null = null;
  private itineraryRequests = new Map<string, PathRequest>();
  private pathPins = new Set<string>();
  planRevision = 0;
  resumeRevision = 0;
  resumeOpacity = 1;
  resumeHolding = false;
  private spareExtras = new Set<number>();
  private shoalsOf = new Map<string, number>();
  private wreckOf = new Map<string, number>();
  private reserveOf = new Map<string, number>();
  /** Slots authored by the layout; rafts and extra anchorages are appended after them. */
  private baseSlots = 0;
  private posed = false;
  private hasPose = new Uint8Array(0);
  private displayWind = PREVAILING_WIND_FROM;
  private readonly legKeys = new WeakMap<BoatPlan, string[]>();
  private readonly tmp = f64(16);
  private readonly hullStations = new HullStations();
  /** Per hull, this frame: lane weight (0..1) of the leg being sailed, and the separation scratch. */
  private laneW = f32();
  private sepW = f32();
  private sepX = f32();
  private sepZ = f32();
  /** The give-way shove alone (excluding lane offsets), so re-plans start voyages from the unshoved pose. */
  private pushX = f32();
  private pushZ = f32();
  /** Lane offset alone (before any give-way shove), and the cruise speed of the leg being sailed. */
  private laneX = f32();
  private laneZ = f32();
  private legV = f32();
  /** Give-way weight 0..1: a voyage begun from where she was shown eases its shove in (no jump). */
  private pushF = f32();
  /** After a model install: the offset (lane + shove) each hull was shown with, eased out over PUSH_FADE_S. */
  private carryX = f32();
  private carryZ = f32();
  private carryT0 = -1e9;
  /** How far a hull at rest has settled on her mooring (restPose blend): her sheer from passers scales by it. */
  private settled = f32();
  private cellHead = new Int32Array(G * G);
  /** Rejected plan-path keys: these routes are never sailed, including across plain-path cache reuse. */
  private badOuting = new Set<string>();
  private zoneHolds = new Map<string, number>();
  private holdSlots = new Map<string, number>();
  /** Last frame's phase per hull (255 = not yet posed): arrivals are counted from it. */
  private prevPhase = new Uint8Array(0);
  private cellNext = new Int32Array(0);
  private close = new Int32Array(0);
  private movingIndices = new Int32Array(0);
  private readonly pairs = f64(MAX_PAIRS * 6);
  private pendingBoat = new Uint8Array(0);
  /** Hot-path doubles live in fields, not arguments: a double passed to a non-inlined call is boxed. */
  private t = 0;
  private cycleTime = 0;
  private blend = 1;
  private legT = 0;
  /** Seconds since she arrived at the slot she lies at / until she casts off from it (1e9: long ago / not soon). */
  private dockT = 1e9;
  private castT = 1e9;
  /** Seconds since her stay at the slot began by the plan (0: no stay to refer to, she has always lain there). */
  private stayT = 0;
  /** The voyage being written (EV_*, 0 = a plan leg) and whether she began it aground on the Shoals. */
  private vKind = 0;
  private vFromShoals = false;
  /** The buffer evalBoat writes: the shown pose, or the scratch one while a whole second is being solved. */
  private out!: PoseBuffer;
  private probe!: PoseBuffer;
  private probing = false;
  private seconds: Second[] = [];
  private knots: Knot[] = [];
  /** The seconds round the one being settled (2 LOOK_S + 1), and the fleet's order of right of way (bigger first). */
  private readonly around: Second[] = [];
  /** The Titans in order of right of way, and what writes their detours at a whole second (titanWays). */
  private titans: number[] = [];
  private ways: (k: number, at: Second) => void = () => {};
  private readonly worst = f64(2);
  private order: number[] = [];
  /** 0 = lying still (settled), 1 = under way: how far the give-way rules still treat her as a sailing hull. */
  private under = f32();
  /** 0 = at her berth or as good as, 1 = free to be moved off her line. */
  private free = f32();
  /** Slot arrivals by path: a second solved while a path was missing is solved again once it lands. */
  private pathVersion = 0;
  private poseVersion = 0;
  private posedVersion = -1;
  private posedAt = NaN;
  private posedWindFrom = NaN;
  private posedWindStrength = NaN;

  /**
   * @param coast the baked sea SDF's coast channel: hulls then keep off the island's real coastline
   * @param fields worker-precomputed obstacle distance grids injected into layout construction
   */
  constructor(model: HarbourModel, layout: HarbourLayout | SimLayout, nowMs = Date.now(), coast: CoastGrid | null = null, private readonly planner?: (model: HarbourModel, layout: SimLayout) => Plan, fields?: PrecomputedObstacleFields | null) {
    this.layout = "graph" in layout ? layout : buildSimLayout(layout, coast, fields);
    this.slotSet = f64(this.layout.slots.length).fill(NaN);
    this.baseSlots = this.layout.slots.length;
    this.wind.fromRad = this.layout.windFrom;
    this.pose = this.out = newPose(); this.probe = newPose();
    this.install(model, nowMs, true);
  }

  /** Exact immutable timing answers used by hydrated plan methods, not a main-thread allocator. */
  seedLegTimes(entries: ReadonlyArray<[string, RepLeg]>): void { seedLegTimes(this.layout, entries); this.poseVersion++; }

  /** The layout-only outing and scenic answers (gate loops, metres), warmed off the main thread likewise (outings.outingSeed). */
  seedOutings(seed: OutingSeed): void { seedOutings(this.layout, seed); this.poseVersion++; }

  /** Use the posed leg, including early departures, late arrivals and spare time at either dock. */
  private circuitLeg(id: string) {
    const i = this.indexOf(id), r = this.rt[i];
    if (!this.posed || !r || r.plan.kind !== "circuit" || (r.mode !== MODE_PLAN && !r.reducedPlan) ||
      r.shoals || r.wrecked || r.reserve || this.frozen || this.routeUnavailable.has(id) || (this.pendingBoat[i] && !r.reducedPlan)) return null;
    const { plan, cursor } = r, phase = this.pose.phase[i], slot = this.pose.slot[i];
    const sailing = phase >= PH_CASTING_OFF && phase <= PH_APPROACHING;
    let seg = r.legSeg;
    if (!sailing) {
      if (phase !== PH_DOCKED && phase !== PH_MOORED) return null;
      const step = plan.segKind[cursor] === SEG_DOCK ? 1 : plan.segSlot[cursor] === slot ? 2 : 0;
      seg = (cursor + step) % plan.segKind.length;
    }
    if (seg < 0 || slot !== (sailing ? plan.segSlot[seg] : plan.segFrom[seg])) return null;
    const request: PathRequest = [plan.segFrom[seg], plan.segSlot[seg], r.cls, plan.segLoop[seg], r.loa, r.beam];
    const key = pathKey(...request);
    return this.badOuting.has(key) ? null : { plan, seg, request, key };
  }

  /** One round in sailing order, starting at the departure port. Independent of geometry loading. */
  circuitOrderOf(id: string): Array<string | null> | null {
    const leg = this.circuitLeg(id);
    if (!leg) return null;
    const { plan, seg } = leg;
    const order: Array<string | null> = [];
    for (let k = 0; k < plan.dwell.size; k++) {
      const where = this.layout.slots[plan.segFrom[(seg + 2 * k) % plan.segKind.length]].where;
      const chain = this.layout.pierChains.get(where);
      if (!chain && where !== "far") return null;
      order.push(chain ?? null);
    }
    return order;
  }

  /** Chart the active leg first, then later legs in sailing order as worker paths arrive. */
  itineraryOf(id: string): { legs: Array<{ pts: Float32Array; current: boolean }>; ports: Array<[number, number]> } | null {
    if (this.itineraryId !== id) { this.itineraryId = id; this.itineraryCache.clear(); this.itineraryRequests.clear(); }
    const leg = this.circuitLeg(id);
    if (!leg) return null;
    const { plan, seg, request, key } = leg;
    const cached = this.itineraryCache.get(id);
    if (cached?.segment === seg) return cached.value;
    const legs: Array<{ pts: Float32Array; current: boolean }> = [];
    const ports: Array<[number, number]> = [];
    for (let k = 0; k < plan.dwell.size; k++) {
      const s = (seg + 2 * k) % plan.segKind.length;
      const from = this.layout.slots[plan.segFrom[s]];
      ports.push([from.x, from.z]);
      const next: PathRequest = k === 0 ? request : [plan.segFrom[s], plan.segSlot[s], plan.cls, plan.segLoop[s], plan.loa, plan.beam];
      const pathId = k === 0 ? key : pathKey(...next);
      if (this.badOuting.has(pathId)) continue;
      const path = this.pathCache.get(pathId);
      if (!path) { this.itineraryRequests.set(pathId, next); continue; }
      legs.push({ pts: path.pts.subarray(0, path.n * 2), current: k === 0 });
    }
    // Never promote a later leg while the actual departure is pending.
    if (!legs[0]?.current) return null;
    const value = { legs, ports };
    this.itineraryCache.set(id, { segment: seg, value });
    return value;
  }

  /** The plan's overflow rafts (the slots past the authored ones): a worker adds them to its own layout before building legs. */
  rafts(): Slot[] { return this.layout.slots.slice(this.baseSlots); }


  knownPlainPaths(): string[] {
    return [...this.pathCache.keys()].filter((key) => {
      const [from, to, , loop] = key.split(">");
      return !this.badOuting.has(key) && !loop?.startsWith("s") && +from < this.baseSlots && +to < this.baseSlots;
    });
  }

  /**
   * Current and upcoming plan legs for the persistent worker. A late reply holds the last coherent pose.
   */
  pathRequests(nowMs: number): { now: PathRequest[]; soon: PathRequest[] } {
    const now = new Map<string, PathRequest>(), soon = new Map<string, PathRequest>();
    const request = (plan: BoatPlan, seg: number, urgent: boolean, fetch = true) => {
      const key = this.legKey(plan, seg);
      this.pathPins.add(key);
      if (!fetch || this.pathCache.has(key) || now.has(key)) return;
      if (urgent) soon.delete(key);
      else if (soon.has(key)) return;
      (urgent ? now : soon).set(key, [plan.segFrom[seg], plan.segSlot[seg], plan.cls, plan.segLoop[seg], plan.loa, plan.beam]);
    };
    this.pathPins.clear();
    for (const r of this.rt) {
      const plan = r.plan, n = plan.segStart.length;
      if (r.mode !== MODE_PLAN || n < 2) continue;
      const u = boatLocalTime(plan, nowMs / 1000), c = findSegment(plan, u);
      const docked = plan.segKind[c] === SEG_DOCK;
      const next = (c + (docked ? 1 : 2)) % n, dock = (next + n - 1) % n;
      const cap = (plan.segEnd[dock] - plan.segStart[dock]) * 0.25;
      const until = (plan.segStart[next] - u + CYCLE_S) % CYCLE_S;
      if (!docked) request(plan, c, true);
      else if (u - plan.segStart[c] < cap + DOCK_HORIZON) request(plan, (c + n - 1) % n, true);
      request(plan, next, docked && until < cap + DOCK_HORIZON, until < cap + max(PREFETCH_S, DOCK_HORIZON));
    }
    // the Titans plan their way round each other a whole leg ahead
    for (const i of this.titans) {
      const r = this.rt[i];
      if (r.mode === MODE_PLAN) for (let seg = 0; seg < r.plan.segKind.length; seg++) if (r.plan.segKind[seg] !== SEG_DOCK) request(r.plan, seg, false);
    }
    for (const [key, leg] of this.itineraryRequests) {
      this.pathPins.add(key);
      if (!this.pathCache.has(key) && !now.has(key)) soon.set(key, leg);
    }
    return { now: [...now.values()], soon: [...soon.values()] };
  }

  private legKey(plan: BoatPlan, seg: number): string {
    let keys = this.legKeys.get(plan);
    if (!keys) this.legKeys.set(plan, keys = []);
    return keys[seg] ??= pathKey(plan.segFrom[seg], plan.segSlot[seg], plan.cls, plan.segLoop[seg], plan.loa, plan.beam);
  }

  /** The allocation worker's initial list predates the extended settling horizon. Ask
   * for missing dock approaches before publication. Only an overbooked plan needs the
   * entire circuit to reconstruct reservations (the worker omits its diagnostic log). */
  adoptionRequests(prepared: PreparedPlan, model: HarbourModel, nowMs: number): PathRequest[] {
    const known = new Set(this.knownPlainPaths());
    for (const [key] of prepared.paths) known.add(key);
    const requests: PathRequest[] = [];
    const add = (p: BoatPlan, seg: number) => {
      const key = this.legKey(p, seg);
      if (known.has(key)) return;
      known.add(key);
      requests.push([p.segFrom[seg], p.segSlot[seg], p.cls, p.segLoop[seg], p.loa, p.beam]);
    };
    for (const [i, p] of prepared.plan.boats.entries()) {
      const n = p.segStart.length;
      if (n < 2) continue;
      if (prepared.plan.stats.zoneConflicts && p.kind === "circuit") {
        for (let j = 0; j < n; j++) if (p.segKind[j] !== SEG_DOCK) add(p, j);
        continue;
      }
      const boat = model.boats[i];
      if (boat.state === "shoals" || boat.state === "wrecked") continue;
      const u = boatLocalTime(p, nowMs / 1000), c = findSegment(p, u);
      if (p.segKind[c] !== SEG_DOCK) { add(p, c); continue; }
      const horizon = (p.segEnd[c] - p.segStart[c]) / 4 + DOCK_HORIZON;
      if (u - p.segStart[c] < horizon) add(p, (c + n - 1) % n);
      if (p.segEnd[c] - u < horizon) add(p, (c + 1) % n);
    }
    return requests;
  }

  /** Plan leg paths built elsewhere for this very plan (sim/warm-legs): the same values legPathFor would build. */
  seedPaths(plan: Plan, entries: ReadonlyArray<[string, PathRec, boolean]>, holds: PreparedPlan["holds"] = []): void {
    if (plan !== this.plan) return;
    for (const [id, slot] of holds) {
      let index = this.layout.slots.findIndex((s) => s.id === slot.id);
      if (index < 0) { index = this.layout.slots.length; this.layout.slots.push({ ...slot, index }); }
      this.holdSlots.set(id, index);
    }
    for (const [k, p, bad] of entries) {
      if (this.pathCache.has(k)) continue;
      if (bad) this.badOuting.add(k);
      this.missingPaths.delete(k);
      if (this.itineraryRequests.delete(k)) this.itineraryCache.clear();
      if (this.pathCache.size >= 1500) {
        for (const key of this.pathCache.keys()) if (!this.pathPins.has(key)) { this.pathCache.delete(key); this.badOuting.delete(key); break; }
      }
      this.pathCache.set(k, p);
      this.poseVersion++; this.pathVersion++;
    }
  }

  indexOf(id: string): number { return this.index.get(id) ?? -1; }

  /**
   * Listen for sim events (for audio / moments lanes): one-off voyages as they begin (launch, tow, to-shoals,
   * rejoin: real snapshot diffs only, never on first load) and arrivals at a berth or mooring. Returns an
   * unsubscribe. Called synchronously from setModel / poseAt; keep handlers cheap.
   */
  onEvent(cb: (e: SimEvent) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  private emit(id: string, kind: SimEventKind, x: number, z: number, from?: BoatState): void {
    if (this.listeners.size) for (const cb of this.listeners) cb(from ? { id, kind, x, z, from } : { id, kind, x, z });
  }
  slotOf(i: number): Slot | null { const s = this.pose.slot[i]; return s >= 0 ? this.layout.slots[s] ?? null : null; }
  berthId(i: number): string | null { return this.slotOf(i)?.id ?? null; }

  /** Synchronous adoption only. Keep the installed sim identity and immutable paths, but
   * roll back mutable playback state on failure. Listeners run after services are published. */
  transaction(apply: () => void): () => void {
    const events: SimEvent[] = [], listeners = this.listeners;
    const before = { ...this };
    const slots = this.layout.slots.slice(), pose = structuredClone(this.pose), tugs = structuredClone(this.tugs);
    const stats = { ...this.stats }, wind = { strength: this.wind.strength, veer: this.wind.veer };
    const unavailable = new Set(this.routeUnavailable);
    this.prefetch = this.prefetch.slice(); this.prefetchKeys = new Set(this.prefetchKeys);
    this.listeners = new Set([(event) => events.push(event)]);
    this.rt = this.rt.map((r) => ({ ...r, legTm: { ...r.legTm }, voyage: r.voyage && { ...r.voyage } }));
    this.pathCache = new Map(this.pathCache); this.badOuting = new Set(this.badOuting);
    this.pathPins = new Set(this.pathPins); this.missingPaths = new Set(this.missingPaths);
    this.holdSlots = new Map(this.holdSlots); this.shoalsOf = new Map(this.shoalsOf);
    this.wreckOf = new Map(this.wreckOf); this.reserveOf = new Map(this.reserveOf);
    this.itineraryRequests = new Map(this.itineraryRequests); this.itineraryCache = new Map(this.itineraryCache);
    this.prevPhase = this.prevPhase.slice(); this.hasPose = this.hasPose.slice();
    this.carryX = this.carryX.slice(); this.carryZ = this.carryZ.slice();
    this.sepX = this.sepX.slice(); this.sepZ = this.sepZ.slice();
    try { apply(); }
    catch (error) {
      Object.assign(this, before);
      Object.assign(this.pose, pose); Object.assign(this.tugs, tugs);
      Object.assign(this.stats, stats); Object.assign(this.wind, wind);
      this.layout.slots.splice(0, this.layout.slots.length, ...slots);
      this.routeUnavailable.clear();
      for (const id of unavailable) this.routeUnavailable.add(id);
      this.poseVersion++;
      throw error;
    } finally { this.listeners = listeners; }
    return () => { for (const event of events) for (const cb of listeners) cb(event); };
  }

  /** New snapshot. Diffs against the previous model start one-off voyages; first load never does. */
  setModel(model: HarbourModel, nowMs: number, prepared?: PreparedPlan, reduced = false): void {
    this.install(model, nowMs, false, prepared, reduced);
  }

  /** Data freshness switch (also driven by model.truth.stablecoins in setModel). */
  setStale(stale: boolean, nowMs: number): void {
    const t = nowMs / 1000;
    if (stale === this.frozen) return;
    this.poseAt(nowMs);
    if (stale) this.freeze(t); else this.unfreeze(t);
  }

  // ------------------------------------------------------------------ model install & diffs

  readonly routeUnavailable = new Set<string>();

  private install(model: HarbourModel, nowMs: number, first: boolean, prepared?: PreparedPlan, reduced = false): void {
    if (prepared && prepared.plan.key !== model.planKey) throw new Error("Prepared plan/model mismatch");
    if (prepared && this.plan?.key === prepared.plan.key) this.seedPaths(this.plan, prepared.paths, prepared.holds);
    const t = nowMs / 1000;
    const prev = this.model;
    const prevRt = this.rt;
    const prevIndex = this.index;
    // Enricher/identical refreshes keep cursor, timing, voyage and separation state intact.
    // Shoals/death/freshness changes still take the ordinary transition path below.
    if (!first && this.plan.key === model.planKey && prev.boats.length === model.boats.length &&
      model.boats.every((b, i) => b.id === prev.boats[i].id && b.hullClass === prev.boats[i].hullClass && b.state === prev.boats[i].state) &&
      (model.truth.stablecoins.state !== "current" && model.hasFleet) === this.frozen) {
      this.model = model;
      this.wind.strength = model.readings.weather.wind ?? 0.35;
      for (let i = 0; i < this.rt.length; i++) this.rt[i].heelBase = min(0.27, 0.13 + 0.035 * Math.log(1 + abs(model.boats[i].pegDeviationBps ?? 0) / 50));
      this.poseVersion++;
      return;
    }
    if (!first && this.posed) this.poseAt(nowMs); // current poses under the old model
    const oldPose = first ? null : this.snapshotPose(true);
    const oldSlots = reduced ? new Map([...(oldPose ?? [])].map(([id, at]) => [id, this.layout.slots[at.slot]])) : new Map<string, Slot>();
    const voyageSlots = new Map(prevRt.filter((r) => r.voyage && r.voyage.endSlot >= this.baseSlots).map((r) => [r.id, this.layout.slots[r.voyage!.endSlot]]));
    const replan = first || !this.plan || this.plan.key !== model.planKey;
    this.model = model;
    this.poseVersion++;
    if (replan) {
      this.spareExtras = new Set();
      for (const id of this.zoneHolds.keys()) this.routeUnavailable.delete(id);
      this.holdSlots.clear();
      this.planRevision++; this.itineraryCache.clear(); this.itineraryRequests.clear(); this.missingPaths.clear(); this.pathPins.clear();
      // drop rafts and extra anchorages made for the previous plan (and forget who was on them)
      this.layout.slots.length = this.baseSlots;
      for (const m of [this.shoalsOf, this.wreckOf, this.reserveOf]) for (const [id, sl] of [...m]) if (sl >= this.baseSlots) m.delete(id);
      if (prepared) {
        this.layout.slots.push(...prepared.rafts);
        this.plan = hydratePlan(prepared.plan, this.layout);
      } else if (this.planner) this.plan = this.planner(model, this.layout);
      else if (!model.boats.length) this.plan = emptyPlan(model.planKey, this.layout);
      else throw new Error("A populated simulation requires a prepared plan");
      // Authored plain legs depend only on this immutable layout and their endpoint/class content.
      // Raft endpoints and scenic choices depend on the new plan's complete raft-clearance set.
      for (const k of this.pathCache.keys()) {
        const [from, to, , loop] = k.split(">");
        if (+from >= this.baseSlots || +to >= this.baseSlots || loop?.startsWith("s")) this.pathCache.delete(k);
      }
      for (const key of this.badOuting) if (!this.pathCache.has(key)) this.badOuting.delete(key);
      if (prepared) this.seedPaths(this.plan, prepared.paths, prepared.holds);
      this.prefetch.length = 0; this.prefetchKeys.clear();
    }
    this.stats.overflow = this.plan.stats.overflow;
    this.stats.expectedUnderWay = this.plan.stats.expectedUnderWay;
    this.stats.expectedDockingsPerMin = this.plan.stats.expectedDockingsPerMin;
    const w = model.readings.weather.wind;
    this.wind.strength = w == null ? 0.35 : w;

    const n = model.boats.length;
    this.index = new Map(model.boats.map((b, i) => [b.id, i]));
    for (const id of this.routeUnavailable) if (!this.index.has(id)) this.routeUnavailable.delete(id);
    this.rt = model.boats.map((b, i) => {
      const old = prevIndex.get(b.id);
      const o = old != null ? prevRt[old] : null;
      const plan = this.plan.boats[i];
      const keepVoyage = o?.voyage ? { ...o.voyage } : null;
      if (replan && this.frozen && keepVoyage && b.state !== "shoals" && b.state !== "wrecked") keepVoyage.endMode = END_PLAN;
      const destination = voyageSlots.get(b.id);
      if (keepVoyage && replan && destination) {
        const existing = this.layout.slots.findIndex((slot) => slot.id === destination.id && slot.x === destination.x && slot.z === destination.z && slot.heading === destination.heading);
        keepVoyage.endSlot = existing >= 0 ? existing : this.layout.slots.length;
        if (existing < 0) this.layout.slots.push({ ...destination, index: keepVoyage.endSlot });
      }
      return {
        id: b.id, cls: b.hullClass, loa: plan.loa, plan,
        mode: keepVoyage ? MODE_VOYAGE : o && !replan ? o.mode : MODE_PLAN, cursor: !replan && o ? o.cursor : 0, legSeg: reduced && !replan && o ? o.legSeg : -1, legPath: null, legTm: newTiming(), legEarly: 0.5, legLate: 0.5, legLocal: 0.5, legD: 0.5, // doubles from the start: keeps the fields unboxed
        prefetchSeg: -1, legStay: false, legAhead: false,
        voyage: keepVoyage, holdSlot: o && !replan ? o.holdSlot : -1, holdPhase: o && !replan ? o.holdPhase : PH_DOCKED, holdSince: o && !replan ? o.holdSince : -1e9,
        // on the Shoals: 8-15° of list, more the further off peg
        heelBase: min(0.27, 0.13 + 0.035 * Math.log(1 + abs(b.pegDeviationBps ?? 0) / 50)), lag: u01(b.id + "#lag") * 40, phi: u01(b.id + "#phi") * PI * 2,
        yawA: 0.24 + 0.18 * u01(b.id + "#yaw"), yawP: YAW_PERIODS[Math.floor(u01(b.id + "#yp") * YAW_PERIODS.length)], yawP2: YAW_PERIODS[Math.floor(u01(b.id + "#yp2") * YAW_PERIODS.length)],
        laneOff: (u01(b.id + "#lane") * 2 - 1) * LANE_JITTER, beam: plan.beam,
        shoals: b.state === "shoals", wrecked: b.state === "wrecked", reserve: isTokenizedFund(b),
        side: u01(b.id + "#side") < 0.5 ? 1 : -1, list: u01(b.id + "#list"), surge: 0.16 + 0.004 * plan.loa, bumpK: BUMP_A * sqrt(plan.loa / 13),
        tow: isTokenizedFund(b) ? null : (o?.tow ?? null), safePose: o?.safePose, reducedPlan: reduced && !replan && (o?.reducedPlan || o?.mode === MODE_PLAN) || false, reducedStill: false,
      };
    });
    const phases = this.prevPhase;
    this.resizePose(n);
    this.hasPose = new Uint8Array(n);
    this.prevPhase = new Uint8Array(n).fill(255);
    for (let i = 0; i < n; i++) {
      const id = this.rt[i].id, at = oldPose?.get(id);
      if (!at?.still) continue;
      writeStill(this.pose, i, at.still);
      this.hasPose[i] = 1;
      this.prevPhase[i] = phases[prevIndex.get(id)!];
    }
    if (replan) this.zoneHolds = this.saturatedHolds(prepared);
    this.assignShoalsAndWrecks();
    for (const r of this.rt) if (r.voyage && !r.reserve) {
      if (r.voyage.kind === EV_TOW) this.wreckOf.set(r.id, r.voyage.endSlot);
      if (r.voyage.kind === EV_TO_SHOALS) this.shoalsOf.set(r.id, r.voyage.endSlot);
    }

    const stale = model.truth.stablecoins.state !== "current" && model.hasFleet;
    if (first || !prev || !prev.hasFleet) {
      // first load: everything simply is where it is; no events replay
      for (let i = 0; i < n; i++) this.placeStatic(i);
      this.frozen = false;
      if (stale) { this.poseAt(nowMs); this.freeze(t); }
      return;
    }

    if (reduced) {
      const affected: number[] = [];
      for (let i = 0; i < n; i++) {
        const r = this.rt[i], before = prev.boats[prevIndex.get(r.id) ?? -1], boat = model.boats[i];
        r.voyage = null; r.tow = null;
        if (r.shoals || r.wrecked || r.reserve) { this.placeStatic(i); continue; }
        const at = oldPose?.get(r.id);
        if (at && !prevRt[prevIndex.get(r.id) ?? -1]?.voyage && before?.state === boat.state && before.hullClass === boat.hullClass && before.rig === boat.rig &&
          before.circuit.length === boat.circuit.length && before.circuit.every((stop, k) => stop.where === boat.circuit[k].where && stop.share === boat.circuit[k].share) &&
          hullClearance(this.layout.hard, at.x, at.z, at.h, r.loa, r.beam) >= -0.15) {
          const oldSlot = oldSlots.get(r.id);
          const slot = at.slot < this.baseSlots || !replan ? at.slot : oldSlot ? this.layout.slots.findIndex((s) => s.id === oldSlot.id && s.x === oldSlot.x && s.z === oldSlot.z && s.heading === oldSlot.heading) : -1;
          r.mode = MODE_HOLD; r.holdSlot = !at.moving ? slot : -1; r.safePose = { ...at, slot }; r.reducedStill = true;
        } else affected.push(i);
      }
      for (const i of affected) this.restAtPlanSlot(i, t);
      this.prevPhase.fill(255);
      this.frozen = stale;
      return;
    }
    // On a new plan resync from the displayed holds exactly once, then apply its own freshness.
    if (replan) this.frozen = false;
    const prevById = new Map(prev.boats.map((b) => [b.id, b]));
    for (let i = 0; i < n; i++) {
      const b = model.boats[i];
      const r = this.rt[i];
      const pb = prevById.get(b.id);
      const at = oldPose?.get(b.id) ?? null;
      if (r.wrecked) {
        if (pb && pb.state !== "wrecked" && at) this.voyageTo(i, t, at, this.wreckOf.get(b.id)!, EV_TOW, END_HOLD, PH_ANCHORED, null);
        else if (!r.voyage) this.placeStatic(i);
        continue;
      }
      if (r.reserve) {
        this.placeStatic(i);
        continue;
      }
      if (!pb) {
        if (this.layout.launchPath && !r.shoals) this.launch(i, t);
        else this.placeStatic(i);
        continue;
      }
      if (r.shoals) {
        if (pb.state !== "shoals" && at) this.voyageTo(i, t, at, this.shoalsOf.get(b.id)!, EV_TO_SHOALS, END_HOLD, PH_ANCHORED, null);
        else if (!r.voyage && (!at || replan)) this.placeStatic(i);
        continue;
      }
      if (pb.state === "shoals" || pb.state === "wrecked" || pb.state === "reserve") {
        if (at) { this.rejoin(i, t, at); this.emit(b.id, "rejoin", at.x, at.z, pb.state); } else this.placeStatic(i);
        continue;
      }
      if (replan && at && !r.voyage) this.resyncFrom(i, t, at);
    }
    // hulls carrying on under the plan ease from the offset they were shown with; voyages start from it
    this.carryT0 = t;
    for (let i = 0; i < n; i++) {
      const o = oldPose?.get(model.boats[i].id);
      const keep = !!o && this.rt[i].mode === MODE_PLAN;
      this.carryX[i] = keep ? o.px : 0; this.carryZ[i] = keep ? o.pz : 0;
    }
    if (stale && !this.frozen) { this.poseAt(nowMs); this.freeze(t); }
    else if (!stale && this.frozen) { this.poseAt(nowMs); this.unfreeze(t); }
  }

  /** Data events under reduced motion settle immediately; skipped ceremonies are never replayed. */
  settleMotion(nowMs: number): void {
    this.poseAt(nowMs);
    const at = this.snapshotPose(true);
    for (let i = 0; i < this.rt.length; i++) {
      const r = this.rt[i];
      r.tow = null;
      if (r.shoals || r.wrecked || r.reserve) this.placeStatic(i);
      else if (r.voyage) this.restAtPlanSlot(i, nowMs / 1000);
      else { const pose = at.get(r.id)!; r.reducedPlan = r.mode === MODE_PLAN; r.reducedStill = true; r.mode = MODE_HOLD; r.holdSlot = pose.moving ? -1 : pose.slot; r.safePose = pose; }
    }
    this.prevPhase.fill(255); this.poseVersion++;
  }

  /** A tab-return boundary discards visual history, never interpolating a UTC jump across land. */
  resetHistory(): void {
    this.carryX.fill(0); this.carryZ.fill(0); this.sepX.fill(0); this.sepZ.fill(0);
    this.pushX.fill(0); this.pushZ.fill(0); this.prevPhase.fill(255);
    this.resumeRevision++; this.poseVersion++;
  }

  resumeMotion(nowMs: number): void {
    const at = this.snapshotPose();
    for (const r of this.rt) r.reducedStill = false;
    this.poseVersion++;
    if (this.frozen) return;
    for (let i = 0; i < this.rt.length; i++) {
      const r = this.rt[i];
      if (r.shoals || r.wrecked || r.reserve || r.mode !== MODE_HOLD || this.routeUnavailable.has(r.id)) continue;
      if (r.reducedPlan) { r.reducedPlan = false; r.mode = MODE_PLAN; }
      else this.rejoin(i, nowMs / 1000, at.get(r.id)!);
    }
  }

  private restAtPlanSlot(i: number, t: number): void {
    const r = this.rt[i], plan = r.plan;
    const seg = plan.segStart.length ? findSegment(plan, boatLocalTime(plan, t)) : -1;
    const wanted = plan.staticSlot >= 0 ? plan.staticSlot : seg >= 0 ? plan.segSlot[seg] : -1;
    const slot = wanted >= 0 ? this.freeSlotNear(wanted, r) : -1;
    const s = this.layout.slots[slot];
    r.voyage = null; r.reducedPlan = false; r.reducedStill = false; r.mode = MODE_HOLD; r.holdPhase = PH_DOCKED;
    if (s && this.afloat(i, s.x - sin(s.heading) * s.swing, s.z - cos(s.heading) * s.swing, s.heading) >= -0.15) {
      r.holdSlot = slot; this.routeUnavailable.delete(r.id);
    } else {
      r.holdSlot = -1; this.routeUnavailable.add(r.id);
      r.safePose ??= lyingAt(this.pose, i);
    }
  }

  private resizePose(n: number): void {
    const ids = this.model.boats.map((b) => b.id);
    for (const p of [this.pose, this.probe]) {
      p.count = n;
      p.ids = ids;
      if (p.heading.length === n) continue;
      p.position = f32(n * 3); p.heading = f32(n); p.heel = f32(n);
      p.sailState = f32(n); p.speed = f32(n); p.phase = new Uint8Array(n);
      p.slot = new Int32Array(n).fill(-1); p.event = new Uint8Array(n); p.lines = f32(n); p.outing = new Uint8Array(n); p.drift = f32(n * 2); p.pitch = f32(n);
    }
    if (this.laneW.length !== n) {
      this.pendingBoat = new Uint8Array(n);
      this.cellNext = new Int32Array(n); this.close = new Int32Array(n); this.movingIndices = new Int32Array(n);
      for (const v of ["laneW", "sepW", "sepX", "sepZ", "pushX", "pushZ", "laneX", "laneZ", "legV", "pushF", "carryX", "carryZ", "settled", "under", "free"] as const) this[v] = f32(n);
    }
    this.knots.length = 0; this.seconds.length = 0;
    this.order = this.rt.map((_, i) => i).sort((a, b) => this.rt[b].loa - this.rt[a].loa || a - b);
    this.titans = this.order.filter((i) => !this.rt[i].reserve && isTitanBoat(this.rt[i].id) && this.rt[i].loa >= 26);
    this.ways = this.titanWays();
  }

  /** Where every hull is shown now (x, z include lane and give-way offsets px, pz: a voyage starts from there). */
  private snapshotPose(still = false): Map<string, { x: number; z: number; px: number; pz: number; h: number; speed: number; slot: number; phase: number; moving: boolean; still?: StillPose }> {
    const m = new Map<string, { x: number; z: number; px: number; pz: number; h: number; speed: number; slot: number; phase: number; moving: boolean; still?: StillPose }>();
    const p = this.pose;
    for (let i = 0; i < p.count; i++) {
      const ph = p.phase[i];
      if (!this.hasPose[i]) continue;
      const r = this.rt[i], v = r.voyage;
      const tm = v?.tm ?? r.legTm, path = v?.path ?? r.legPath, local = v ? this.t - v.t0 : r.legLocal;
      const astern = !!path?.rev && local >= tm.tHold + tm.tW0 + tm.tTurn && local < tm.tHold + tm.tW0 + tm.tTurn + tm.tAstern;
      m.set(p.ids[i], { ...lyingAt(p, i), px: p.drift[i * 2], pz: p.drift[i * 2 + 1], speed: r.reducedStill ? r.safePose?.speed ?? p.speed[i] : p.speed[i] * (astern ? -1 : 1), ...(still ? { still: snapshotStill(p, i) } : {}), slot: p.slot[i], phase: ph, moving: underWay(ph) });
    }
    return m;
  }

  /** Never sail a clashing reservation. Keep the first booking in fleet order and
   * give each displaced circuit exclusive water, even after its berth window ends. */
  private saturatedHolds(prepared?: PreparedPlan): Map<string, number> {
    const holds = new Map<string, number>(), zones = this.layout.zones;
    if (!this.plan.stats.zoneConflicts || !zones?.length) return holds;
    const windows: ZoneReservation[] = this.plan.zones ?? [];
    if (!this.plan.zones) {
      const paths = new Map(prepared?.paths.map(([key, path]) => [key, path]));
      for (const r of this.rt) {
        const p = r.plan;
        if (p.kind !== "circuit") continue;
        const probe = { ...r, legTm: newTiming() };
        for (let seg = 0; seg < p.segKind.length; seg++) {
          if (p.segKind[seg] === SEG_DOCK) continue;
          const key = this.legKey(p, seg), path = paths.get(key) ?? this.pathCache.get(key);
          if (!path) throw new Error("Incomplete saturated plan");
          const ranges = pathZoneRanges(zones, path.pts, path.n, p.loa / 2 + 1);
          if (!ranges.length) continue;
          this.timeLeg(probe, seg, path);
          const tm = probe.legTm, pre = tm.tHold + tm.tW0 + tm.tTurn + (path.rev ? tm.tAstern : 0);
          const start = p.segStart[seg] - probe.legEarly - p.offset;
          for (const { zone, i0, i1 } of ranges) {
            const from = (i0 ? pre + forwardClock(tm, path.q[i0]) : 0) - ZONE_PAD_S;
            const to = (i1 === path.n - 1 ? probe.legD : pre + forwardClock(tm, path.q[i1])) + ZONE_PAD_S;
            const a = ((start + from) % CYCLE_S + CYCLE_S) % CYCLE_S;
            windows.push({ zone: zones[zone].id, boat: r.id, seg, a, b: a + to - from });
          }
        }
      }
    }
    const booked = new Map<string, ZoneReservation[]>();
    for (const w of windows) {
      if (holds.has(w.boat)) continue;
      const list = booked.get(w.zone) ?? [];
      if (!list.some((v) => v.boat !== w.boat && (v.a < w.b && w.a < v.b || v.b > w.a + CYCLE_S || w.b > v.a + CYCLE_S))) {
        list.push(w); booked.set(w.zone, list); continue;
      }
      const r = this.rt[this.indexOf(w.boat)], from = this.layout.slots[r.plan.segFrom[w.seg]];
      const index = this.openWaterSlot("reserve", holds.size, from.x, from.z, r);
      const slot = this.layout.slots[index];
      slot.id = `hold/zone/${r.id}`;
      holds.set(r.id, index);
    }
    return holds;
  }

  /** Shoals berths by supply (biggest nearest the reef's heart); wreck slots by id. */
  private assignShoalsAndWrecks(): void {
    const L = this.layout;
    this.spareExtras = new Set(L.slots.filter((s) => s.index >= this.baseSlots && s.id.includes("/extra/")).map((s) => s.index));
    for (const r of this.rt) {
      if (r.voyage) this.spareExtras.delete(r.voyage.endSlot);
      const slot = (r.shoals ? this.shoalsOf : r.wrecked ? this.wreckOf : r.reserve ? this.reserveOf : null)?.get(r.id);
      if (slot !== undefined) this.spareExtras.delete(slot);
    }
    const keep = new Map<string, number>(), used = new Map<number, BoatRt>();
    const clear = (index: number, r: BoatRt) => {
      const s = L.slots[index];
      if (!s || used.has(index) || s.conflicts.some((c) => used.has(c))) return false;
      for (const [other, hull] of used) if (slotsOverlap(s, r, L.slots[other], hull)) return false;
      return true;
    };
    for (const r of this.rt) if (r.shoals) {
      const prev = r.voyage?.kind === EV_TO_SHOALS ? r.voyage.endSlot : this.shoalsOf.get(r.id);
      if (prev !== undefined && clear(prev, r)) { keep.set(r.id, prev); used.set(prev, r); }
    }
    for (const r of this.rt) {
      if (!r.shoals || keep.has(r.id)) continue;
      const s = L.shoals.find((index) => clear(index, r)) ?? this.ringSlot("shoals", keep.size, r);
      keep.set(r.id, s); used.set(s, r);
    }
    this.shoalsOf = keep;
    const wk = new Map<string, number>();
    const usedW = new Set<number>();
    // payload coins that died take the authored hulks' strand first (biggest hulls the biggest slots)
    const order = [...L.wrecks].sort((a, b) => L.loa[L.slots[b].cls] - L.loa[L.slots[a].cls] || a - b);
    const dead = this.rt.filter((r) => r.wrecked).sort((a, b) => b.loa - a.loa || (a.id < b.id ? -1 : 1));
    for (const r of dead) {
      const prev = this.wreckOf.get(r.id);
      let s = prev != null && prev < L.slots.length && !usedW.has(prev) ? prev : order.find((w) => !usedW.has(w));
      if (s == null) s = this.ringSlot("wreck", wk.size, r);
      wk.set(r.id, s); usedW.add(s);
    }
    this.wreckOf = wk;
    // Reserve Anchorage: largest AUM funds take the prime foreground slots first, keeping their slot across refreshes
    const res = new Map<string, number>();
    const usedR = new Set<number>();
    for (const r of this.rt) if (r.reserve && this.reserveOf.has(r.id)) {
      const s = this.reserveOf.get(r.id)!;
      if (s < L.slots.length && !usedR.has(s)) { res.set(r.id, s); usedR.add(s); }
    }
    const freeR = L.reserve.filter((s) => !usedR.has(s));
    const pendingR = this.rt
      .map((r, i) => [r, this.model.boats[i]?.supply ?? -1] as const)
      .filter(([r]) => r.reserve && !res.has(r.id))
      .sort((a, b) => b[1] - a[1] || (a[0].id < b[0].id ? -1 : 1));
    for (const [r] of pendingR) {
      let k = freeR.findIndex((s) => !L.slots[s].conflicts.some((c) => usedR.has(c)));
      if (k < 0) k = 0;
      let s = freeR.splice(k, 1)[0];
      if (s == null) s = this.ringSlot("reserve", res.size, r);
      res.set(r.id, s); usedR.add(s);
    }
    this.reserveOf = res;
  }

  private storeExtra(slot: Slot): number {
    const index = this.spareExtras.values().next().value ?? this.layout.slots.length;
    this.spareExtras.delete(index);
    slot.index = index;
    if (this.layout.slots.some((s) => s.index !== index && s.id === slot.id)) slot.id += `/${index}`;
    this.layout.slots[index] = slot;
    return index;
  }

  /** Extra anchorage around a zone's centroid when its authored slots run out. */
  private ringSlot(zone: "shoals" | "wreck" | "reserve", k: number, hull?: { loa: number; beam: number }): number {
    const L = this.layout;
    const src = zone === "shoals" ? L.shoals : zone === "reserve" ? L.reserve : L.wrecks;
    let cx = 0, cz = 0;
    for (const s of src) { cx += L.slots[s].x; cz += L.slots[s].z; }
    if (src.length) { cx /= src.length; cz /= src.length; }
    let x = cx, z = cz;
    if (L.v3 || zone === "shoals") return this.openWaterSlot(zone, k, cx, cz, hull);
    if (zone === "reserve") {
      const foot = slotFootprint("large", L), reach = foot.loa * 0.5 + 2.5, g = L.graph;
      const v = L.view;
      const laneClear = (px: number, pz: number): boolean => {
        for (let i = 0; i < g.n; i++) {
          const ax = g.x[i], az = g.z[i];
          if (hypot(px - ax, pz - az) < 25) return false;
          for (let j = 0; j < g.n; j++) {
            if (i === j || g.next[i * g.n + j] !== j || !Number.isFinite(g.dist[i * g.n + j])) continue;
            const dx = g.x[j] - ax, dz = g.z[j] - az, l2 = dx * dx + dz * dz;
            const u = l2 > 0 ? max(0, min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
            if (hypot(px - (ax + dx * u), pz - (az + dz * u)) < 25) return false;
          }
        }
        return true;
      };
      const ok = (px: number, pz: number): boolean => {
        if (v && (px < v[0] + 15 || px > v[2] - 15 || pz < v[1] + 15 || pz > v[3] - 15)) return false;
        if (L.hard(px, pz) < 14) return false;
        for (let d = 0; d < 8; d++) {
          const h = L.windFrom + d * (PI / 4);
          if (hullClearance(L.hard, px - sin(h) * 2.5, pz - cos(h) * 2.5, h, foot.loa, foot.beam) <= 1.5) return false;
        }
        for (const s of L.slots) {
          if (this.spareExtras.has(s.index)) continue;
          const other = (s.loa ?? L.loa[s.cls]) * 0.5 + s.swing;
          if (hypot(px - s.x, pz - s.z) < reach + other + 5) return false;
        }
        return laneClear(px, pz);
      };
      let found = false;
      for (let rad = 28; rad <= 380 && !found; rad += 14) {
        const steps = max(16, round(rad * 0.6));
        for (let s = 0; s < steps; s++) {
          const off = s === 0 ? 0 : (s % 2 === 1 ? 1 : -1) * Math.ceil(s / 2);
          const ang = -PI / 4 + (off / steps) * PI * 2;
          const px = cx + cos(ang) * rad, pz = cz + sin(ang) * rad;
          if (ok(px, pz)) { x = px; z = pz; found = true; break; }
        }
      }
      if (!found) {
        const a = k * 2.399963, r = 90 + 12 * sqrt(k + 1);
        x = cx + cos(a) * r; z = cz + sin(a) * r;
      }
    } else {
      const a = k * 2.399963, r = SHOALS_RING + 6 * sqrt(k + 1);
      x = cx + cos(a) * r; z = cz + sin(a) * r;
    }
    const node = nearestNode(L.graph, x, z);
    const slot: Slot = {
      index: L.slots.length, id: `${zone}/extra/${k + 1}`, where: zone, cls: zone === "reserve" ? "large" : "medium", kind: zone,
      x, z, heading: L.windFrom, swing: zone === "reserve" ? 2.5 : 0, inNode: node, outNode: node,
      approach: node >= 0 ? [[L.graph.x[node], L.graph.z[node]], [x, z]] : [[x, z]], astern: false,
      mode: zone === "wreck" ? "beached" : "anchor", warp: null, line: null, conflicts: [],
    };
    return this.storeExtra(slot);
  }

  /**
   * v3 overflow (replaces the centroid ring, which could land a hull on an island or under a deck): the
   * nearest open water to the zone's centroid where the hull, swinging through every heading (or lying
   * to the wind, beached), clears every coast, pier and bridge pier by the SDF, keeps off bridge decks,
   * conflict zones and the other slots' swing circles, and (when it can) the lanes. Deterministic in
   * (layout, zone, k); a hull is never placed aground.
   */
  private openWaterSlot(zone: "shoals" | "wreck" | "reserve", k: number, cx: number, cz: number, hull?: { loa: number; beam: number }): number {
    const L = this.layout, g = L.graph, v = L.view;
    const base = slotFootprint(zone === "reserve" ? "large" : "medium", L);
    const loa = max(base.loa, hull?.loa ?? 0), beam = max(base.beam, hull?.beam ?? 0);
    const swing = zone === "shoals" ? 3 : zone === "reserve" ? 2.5 : 0;
    const reach = loa * 0.5 + swing;
    const lanes: number[] = [];
    for (let i = 0; i < g.n; i++) for (let j = 0; j < g.n; j++) {
      if (i === j || g.next[i * g.n + j] !== j || !Number.isFinite(g.dist[i * g.n + j])) continue;
      lanes.push(g.x[i], g.z[i], g.x[j], g.z[j]);
    }
    const laneGap = max(25, reach + 8);
    const laneClear = (px: number, pz: number): boolean => {
      for (let i = 0; i < lanes.length; i += 4) {
        const ax = lanes[i], az = lanes[i + 1], dx = lanes[i + 2] - ax, dz = lanes[i + 3] - az, l2 = dx * dx + dz * dz;
        const u = l2 > 0 ? max(0, min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
        if (hypot(px - (ax + dx * u), pz - (az + dz * u)) < laneGap) return false;
      }
      return true;
    };
    const ok = (px: number, pz: number, strict: boolean): boolean => {
      if (v && (px < v[0] + 15 || px > v[2] - 15 || pz < v[1] + 15 || pz > v[3] - 15)) return false;
      if (L.hard(px, pz) < reach + 4) return false;
      const turns = swing > 0 ? 8 : 1;
      for (let d = 0; d < turns; d++) {
        const h = L.windFrom + d * (PI / 4);
        if (hullClearance(L.hard, px - sin(h) * swing, pz - cos(h) * swing, h, loa, beam) <= 1.5) return false;
      }
      for (const s of L.slots) {
        if (this.spareExtras.has(s.index)) continue;
        const other = (s.loa ?? L.loa[s.cls]) * 0.5 + s.swing;
        if (hypot(px - s.x, pz - s.z) < reach + other + 5) return false;
      }
      if (L.bridges?.length && polylineUnderBridges(L.bridges, [[px, pz]], reach + 6)) return false;
      if (L.zones?.length && L.zones.some((zn) => inZone(zn, px, pz, reach + 6))) return false;
      return !strict || laneClear(px, pz);
    };
    let x = NaN, z = NaN;
    search: for (const strict of [true, false]) {
      for (let rad = 20; rad <= 760; rad += 12) {
        const steps = max(16, round(rad * 0.6));
        // start the turn at a per-k golden angle so consecutive extras fan out round the zone
        const a0 = -PI / 4 + k * 2.399963;
        for (let s = 0; s < steps; s++) {
          const off = s === 0 ? 0 : (s % 2 === 1 ? 1 : -1) * Math.ceil(s / 2);
          const ang = a0 + (off / steps) * PI * 2;
          const px = cx + cos(ang) * rad, pz = cz + sin(ang) * rad;
          if (ok(px, pz, strict)) { x = px; z = pz; break search; }
        }
      }
    }
    if (!Number.isFinite(x)) throw new Error(`No safe overflow anchorage for ${zone}`);
    const node = nearestNode(L.graph, x, z);
    const slot: Slot = {
      index: L.slots.length, id: `${zone}/extra/${k + 1}`, where: zone, cls: zone === "reserve" ? "large" : "medium", kind: zone,
      x, z, heading: L.windFrom, swing, inNode: node, outNode: node,
      approach: node >= 0 ? [[L.graph.x[node], L.graph.z[node]], [x, z]] : [[x, z]], astern: false,
      mode: zone === "wreck" ? "beached" : "anchor", warp: null, line: null, conflicts: [], loa, beam,
    };
    return this.storeExtra(slot);
  }

  /** No voyage: the hull is wherever its state says right now. */
  private placeStatic(i: number): void {
    const r = this.rt[i];
    r.voyage = null; r.tow = null; r.reducedPlan = false; r.reducedStill = false;
    if (r.wrecked) { r.mode = MODE_HOLD; r.holdSlot = this.wreckOf.get(r.id)!; r.holdPhase = PH_ANCHORED; return; }
    if (r.shoals) { r.mode = MODE_HOLD; r.holdSlot = this.shoalsOf.get(r.id)!; r.holdPhase = PH_ANCHORED; return; }
    if (r.reserve) { r.mode = MODE_HOLD; r.holdSlot = this.reserveOf.get(r.id)!; r.holdPhase = PH_ANCHORED; r.holdSince = -1e9; return; }
    r.mode = r.plan.kind === "none" ? MODE_HOLD : MODE_PLAN;
  }

  // ------------------------------------------------------------------ voyages

  /** `loop`: 0, or 1 + the loop variant the leg sails (plan.segLoop: an outing's loop, or a scenic leg's offshore loop). */
  private legPathFor(fromSlot: number, toSlot: number, r: BoatRt, loop = 0, key = pathKey(fromSlot, toSlot, r.cls, loop, r.loa, r.beam)): PathRec | null {
    let p = this.pathCache.get(key);
    // The injected planner is the synchronous, test-only reference implementation.
    if (!p && this.planner) {
      const b = buildPlanLegPath(this.layout, this.baseSlots, fromSlot, toSlot, r.cls, loop, r.loa, r.beam);
      const entries: PreparedPlan["paths"] = [[key, b.path, b.bad]];
      this.seedPaths(this.plan, entries, reservePlanHolds(this.layout, this.plan.boats, entries)); p = b.path;
      this.builtThisFrame++;
    }
    if (!p && !this.missingPaths.has(key)) { this.missingPaths.add(key); this.stats.pathMisses++; }
    return p ?? null;
  }

  private voyageTo(i: number, t: number, at: { x: number; z: number; h: number; speed?: number; slot: number; moving: boolean }, toSlot: number, kind: number, endMode: number, endPhase: number, arriveAt: number | null): void {
    const r = this.rt[i];
    const L = this.layout;
    // (a slot index from before a re-plan may name a raft that no longer exists)
    const from = !at.moving && at.slot >= 0 && at.slot < this.baseSlots ? L.slots[at.slot] : null;
    if (toSlot < 0) {
      this.routeUnavailable.add(r.id);
      r.mode = MODE_HOLD; r.voyage = null; r.holdSlot = -1; r.safePose = at;
      return;
    }
    const speed = at.moving ? at.speed ?? 0 : 0;
    const run = speed < 0 ? speed * speed / (2 * ACCEL) : 0;
    const cusp = run ? { ...at, x: at.x - sin(at.h) * run, z: at.z - cos(at.h) * run } : at;
    const c = legControlPoints(L, from, cusp, L.slots[toSlot], r.loa, r.beam);
    if (run) c.extras.rev = [[at.x, at.z], [cusp.x, cusp.z]];
    if (from && from.swing > 0) c.pts[0] = [at.x, at.z];
    const path = buildPath(c.pts, r.loa, c.tail, L.field, r.beam, c.extras);
    path.underway = at.moving;
    // (v3: no lane route for her between these islands: she never sails straight across one)
    if (c.unreachable) path.unreachable = true;
    if (!pathClear(L, path, r.loa, r.beam)) {
      this.routeUnavailable.add(r.id);
      r.mode = MODE_HOLD; r.voyage = null; r.holdSlot = -1; r.safePose = at;
      r.tow = null;
      return;
    }
    this.routeUnavailable.delete(r.id);
    path.setFrom = sailSetAt(from ?? undefined); path.setTo = sailSetAt(L.slots[toSlot]);
    const startH = from ? (from.swing > 0 ? at.h : from.heading) : at.h;
    const nom = legTiming(path, 1e9, r.loa, newTiming(), startH, L.slots[toSlot].heading, false, speed);
    // under tow, slow; adrift to the Shoals (07-M7), at ~0.6 of her pace
    let D = kind === EV_TOW ? nom.tNom * 1.8 : kind === EV_TO_SHOALS ? nom.tNom / ADRIFT_PACE : nom.tNom;
    if (arriveAt != null) D = max(nom.minD, arriveAt - t);
    const tm = legTiming(path, D, r.loa, newTiming(), startH, L.slots[toSlot].heading, false, speed);
    if (this.launching) kind = EV_LAUNCH;
    D = max(D, arrivalT(tm, path));
    r.voyage = { path, tm, t0: t, D, endSlot: toSlot, endMode, endPhase, kind, startHeading: at.h, fromShoals: from?.kind === "shoals" };
    r.mode = MODE_VOYAGE;
    if (kind === EV_TOW) r.tow = this.makeTow(r, path, tm, t);
    const ev = EV_KIND[kind];
    if (ev) this.emit(r.id, ev, at.x, at.z);
  }

  /** 07-M12: on the ways, u 0..1 of the slide: stern first, gathering speed, canvas not yet bent on. */
  private slide(i: number, w: [number, number, number, number, number], u: number, dest: number): void {
    const p = this.out, e = max(0, min(1, u)) ** 2;
    p.position[i * 3] = w[0] + (w[2] - w[0]) * e; p.position[i * 3 + 1] = 1; p.position[i * 3 + 2] = w[1] + (w[3] - w[1]) * e;
    p.heading[i] = w[4] + PI; p.speed[i] = (2 * max(0, u) * Math.hypot(w[2] - w[0], w[3] - w[1])) / SLIDE_S;
    p.sailState[i] = 0; p.heel[i] = 0; p.lines[i] = 0; p.phase[i] = PH_CASTING_OFF; p.slot[i] = dest;
    this.laneW[i] = 0; this.sepW[i] = 0; this.under[i] = 1;
  }

  /** 07-M6: the tug's schedule for a tow: when she casts off (the hull's bow a hull length short of the end). */
  private makeTow(r: BoatRt, path: PathRec, tm: LegTiming, t0: number): Tow {
    const ahead = 1.5 * r.loa + TUG_LINE;
    const sRel = max(0, path.length - r.loa - ahead);
    let lo = 0, hi = tm.tHold + tm.tW0 + tm.tTurn + (path.rev ? tm.tAstern : 0) + tm.tf;
    for (let k = 0; k < 32; k++) { const m = (lo + hi) / 2; if (this.towS(path, tm, r.loa, m) < sRel) lo = m; else hi = m; }
    const tRel = t0 + hi, sEnd = sRel + ahead;
    return { path, tm, t0, loa: r.loa, ahead, tRel, sEnd, tEnd: tRel + (PI * TUG_R) / TUG_V + sEnd / TUG_V };
  }

  /** Arc length along the tow path's main run of the towed hull at leg time lt (0 before it starts). */
  private towS(path: PathRec, tm: LegTiming, loa: number, lt: number): number {
    const o = this.tmp;
    o[IO_T] = lt; o[IO_LOA] = loa;
    evalLeg(path, tm, o);
    return lt < tm.tHold + tm.tW0 + tm.tTurn + (path.rev ? tm.tAstern : 0) ? 0 : o[IO_S];
  }

  /** Tug poses at this.t (after the hulls). */
  private poseTugs(): void {
    const T = this.tugs, t = this.t, o = this.tmp, L = this.layout;
    T.count = 0;
    for (let i = 0; i < this.rt.length && T.count < MAX_TUGS; i++) {
      const tw = this.rt[i].tow;
      if (!tw) continue;
      if (t >= tw.tEnd || t < tw.t0) { if (t >= tw.tEnd) this.rt[i].tow = null; continue; }
      const k = T.count++;
      const p = tw.path;
      if (t < tw.tRel) {
        o[IO_S] = min(tw.sEnd, this.towS(p, tw.tm, tw.loa, t - tw.t0) + tw.ahead); samplePath(p, o);
        T.x[k] = o[0]; T.z[k] = o[1]; T.heading[k] = o[2]; T.of[k] = i;
        continue;
      }
      T.of[k] = -1;
      // cast off: a U-turn to starboard, then home along the tow's path, standing off to her starboard
      const u = t - tw.tRel, tTurn = (PI * TUG_R) / TUG_V;
      o[IO_S] = u < tTurn ? tw.sEnd : max(0, tw.sEnd - TUG_V * (u - tTurn)); samplePath(p, o);
      const h = o[2], fx = sin(h), fz = cos(h), sx = -fz, sz = fx;
      if (u < tTurn) {
        const a = (PI * u) / tTurn, cx = o[0] + sx * TUG_R, cz = o[1] + sz * TUG_R;
        T.x[k] = cx - sx * TUG_R * cos(a) + fx * TUG_R * sin(a); T.z[k] = cz - sz * TUG_R * cos(a) + fz * TUG_R * sin(a);
        T.heading[k] = h - a;
      } else {
        // (closer in where the water is narrow)
        const room = L.field ? min(1, max(0.3, (clearance(L.field, o[0], o[1]) - 4) / 10)) : 1;
        T.x[k] = o[0] + sx * 2 * TUG_R * room; T.z[k] = o[1] + sz * 2 * TUG_R * room; T.heading[k] = h + PI;
      }
    }
  }

  /** Back into the plan at its next dock window that a voyage from here can still make. */
  private rejoin(i: number, t: number, at: { x: number; z: number; h: number; speed?: number; slot: number; moving: boolean }): void {
    const r = this.rt[i];
    const p = r.plan;
    if (this.zoneHolds.has(r.id)) { this.placeStatic(i); return; }
    if (p.kind === "none") { this.placeStatic(i); return; }
    if (this.frozen) { this.voyageTo(i, t, at, this.freeSlotNear(p.staticSlot >= 0 ? p.staticSlot : p.segSlot[0], r), EV_REJOIN, END_HOLD, PH_DOCKED, null); return; }
    if (p.kind === "static" && !p.outing) { this.voyageTo(i, t, at, p.staticSlot, EV_REJOIN, END_PLAN, PH_DOCKED, null); return; }
    const u = boatLocalTime(p, t);
    const nSeg = p.segStart.length;
    let k = findSegment(p, u);
    const L = this.layout;
    for (let tries = 0; tries < nSeg; tries++, k = (k + 1) % nSeg) {
      if (p.segKind[k] !== SEG_DOCK) continue;
      // global time of this window, unwrapped to be ≥ now - one cycle
      let start = t + (p.segStart[k] - u), end = t + (p.segEnd[k] - u);
      if (end < t) { start += CYCLE_S; end += CYCLE_S; }
      const slot = L.slots[p.segSlot[k]];
      const dist = hypot(slot.x - at.x, slot.z - at.z) * 1.4 + 60;
      const minD = dist / SPEED[r.cls] + MANOEUVRE_S;
      if (end - 45 < t + minD) continue;
      this.voyageTo(i, t, at, p.segSlot[k], EV_REJOIN, END_PLAN, PH_DOCKED, max(start, t + minD));
      return;
    }
    // No reachable window in this cycle. Keep the shown pose instead of snapping to UTC.
    this.voyageTo(i, t, at, -1, EV_REJOIN, END_HOLD, PH_ANCHORED, null);
  }

  private launch(i: number, t: number): void {
    const lp = this.layout.launchPath!;
    const a = lp[0], b = lp[1];
    const h = atan2(b[0] - a[0], b[1] - a[1]);
    // 07-M12: she slides stern first down the ways (lp[0] → lp[1]), then swings round in the water and sails
    this.launching = true;
    this.rejoin(i, t, { x: b[0], z: b[1], h: h + PI, slot: -1, moving: true });
    this.launching = false;
    const v = this.rt[i].voyage;
    if (v && v.kind === EV_LAUNCH) { v.t0 += SLIDE_S; v.launch = [a[0], a[1], b[0], b[1], h]; }
  }

  /** After a re-plan: hulls whose planned place changed sail there; the rest just carry on. */
  private resyncFrom(i: number, t: number, at: { x: number; z: number; px?: number; pz?: number; h: number; speed?: number; slot: number; moving: boolean }): void {
    const r = this.rt[i];
    r.mode = MODE_PLAN; r.voyage = null;
    this.setPoseTime(t);
    if (!this.evalBoat(i)) { this.rejoin(i, t, at); return; }
    const p = this.pose;
    // (a raft index from the old plan can name a different raft now: same slot means same place)
    const same = !at.moving && p.slot[i] === at.slot && at.slot < this.baseSlots && (p.phase[i] === PH_DOCKED || p.phase[i] === PH_MOORED);
    const close = hypot(p.position[i * 3] - (at.x - (at.px ?? 0)), p.position[i * 3 + 2] - (at.z - (at.pz ?? 0))) < 0.01;
    if (same || close || this.zoneHolds.has(r.id)) return;
    this.rejoin(i, t, at);
  }

  // ------------------------------------------------------------------ stale data

  private freeSlotNear(slotIdx: number, r: BoatRt, taken?: Set<number>): number {
    const L = this.layout;
    const want = L.slots[slotIdx];
    if (!want) return -1;
    const held = taken ?? this.heldSlots(), hero = isTitanBoat(r.id);
    const free = (i: number) => {
      const s = L.slots[i];
      if (!s || held.has(i) || s.conflicts.some((c) => held.has(c))) return false;
      const h = s.heading, capacity = slotFootprint(s.cls, L), beam = r.beam ?? L.beam[r.cls];
      if (hero && i < this.baseSlots) {
        const step = CLASS_ORDER.indexOf(r.cls) - CLASS_ORDER.indexOf(s.cls);
        if (step < 0 || step > 2) return false;
      } else if ((s.loa ?? capacity.loa) < r.loa || (s.beam ?? capacity.beam) < beam || (s.loa ?? L.loa[s.cls]) < L.loa[r.cls]) return false;
      for (const other of this.rt) {
        if (other === r) continue;
        const at = other.mode === MODE_HOLD ? other.holdSlot : other.voyage?.endSlot ?? -1;
        if (at >= 0 && held.has(at) && slotsOverlap(s, r, L.slots[at], other)) return false;
      }
      return hullClearance(L.hard, s.x - sin(h) * s.swing, s.z - cos(h) * s.swing, h, r.loa, beam) >= -0.15;
    };
    if (free(slotIdx)) return slotIdx;
    const pool = L.pools.get(want.where);
    for (const list of pool ? [pool.get(r.cls) ?? [], ...[...pool.values()]] : []) for (const s of list) if (free(s)) return s;
    return -1;
  }

  private heldSlots(): Set<number> {
    const s = new Set<number>();
    for (const r of this.rt) {
      if (r.mode === MODE_HOLD && r.holdSlot >= 0) s.add(r.holdSlot);
      else if (r.mode === MODE_VOYAGE && r.voyage && r.voyage.endMode === END_HOLD) s.add(r.voyage.endSlot);
    }
    return s;
  }

  /** Stale: nobody casts off; hulls under way finish their leg (or divert to a free berth) and hold. */
  private freeze(t: number): void {
    this.poseVersion++;
    this.frozen = true;
    const p = this.pose;
    const at = this.snapshotPose();
    const held = this.heldSlots();
    const moving: number[] = [];
    for (let i = 0; i < this.rt.length; i++) {
      const r = this.rt[i];
      if (r.mode === MODE_HOLD) { if (r.holdSlot >= 0) held.add(r.holdSlot); continue; }
      if (r.mode === MODE_PLAN) {
        const ph = p.phase[i];
        if (ph === PH_DOCKED || ph === PH_MOORED || ph === PH_ANCHORED) { r.mode = MODE_HOLD; r.holdSlot = p.slot[i]; r.holdPhase = ph; held.add(p.slot[i]); continue; }
      }
      moving.push(i);
    }
    for (const i of moving) {
      const r = this.rt[i];
      if (r.mode === MODE_VOYAGE && r.voyage) {
        if (r.voyage.endMode === END_HOLD) { held.add(r.voyage.endSlot); continue; }
        if (this.freeSlotNear(r.voyage.endSlot, r, held) === r.voyage.endSlot) { r.voyage.endMode = END_HOLD; held.add(r.voyage.endSlot); continue; }
      }
      // under way on a plan leg: keep sailing it if its berth is free, else divert
      const dest = p.slot[i];
      if (r.mode === MODE_PLAN && r.legPath && !r.legStay && dest >= 0 && this.freeSlotNear(dest, r, held) === dest) {
        // no waiting at the far end: the berth is only ours on arrival
        const tm = { ...r.legTm, tHoldEnd: 0 };
        r.voyage = { path: r.legPath, tm, t0: t - r.legLocal, D: r.legD - r.legTm.tHoldEnd, endSlot: dest, endMode: END_HOLD, endPhase: PH_DOCKED, kind: EV_STALE, startHeading: 0 };
        r.mode = MODE_VOYAGE;
        held.add(dest);
        continue;
      }
      const target = this.freeSlotNear(dest >= 0 ? dest : (r.plan.staticSlot >= 0 ? r.plan.staticSlot : r.plan.segSlot[0] ?? 0), r, held);
      held.add(target);
      this.voyageTo(i, t, { ...lyingAt(p, i), speed: at.get(r.id)?.speed ?? 0, slot: -1, moving: true }, target, EV_STALE, END_HOLD, PH_ANCHORED, null);
    }
  }

  private unfreeze(t: number): void {
    this.poseVersion++;
    this.frozen = false;
    const at = this.snapshotPose();
    for (let i = 0; i < this.rt.length; i++) {
      const r = this.rt[i];
      if (r.shoals || r.wrecked || r.reserve || r.plan.kind === "none") continue;
      if (r.mode === MODE_VOYAGE && r.voyage) { r.voyage.endMode = END_PLAN; continue; }
      if (r.mode === MODE_HOLD) this.resyncFrom(i, t, at.get(r.id)!);
    }
  }

  // ------------------------------------------------------------------ poses

  /**
   * Bow heading for a hull lying at a swinging slot, written to tmp[10] (no boxed return): into the
   * wind, turned by a tidal set that varies across the bay and slowly sweeps it, plus the hull's own
   * yaw (±14-24°, its own periods). Neighbours lie alike but never in lockstep.
   */
  private swingHeading(r: BoatRt, s: Slot): void {
    const t = this.t, TAU = 2 * PI;
    // the set's fixed part across the bay (per authored slot: replans re-use the indices past them) and the bay-wide
    // sweep (per instant) are taken once, not per hull
    const authored = s.index < this.slotSet.length;
    let set = authored ? this.slotSet[s.index] : NaN;
    if (set !== set) {
      set = 0.22 * sin(s.x / 95 + 0.4) + 0.16 * cos(s.z / 70 - s.x / 160);
      if (authored) this.slotSet[s.index] = set;
    }
    if (t !== this.sweepT) { this.sweepT = t; this.sweep = 0.1 * sin((TAU * t) / 432); }
    const tide = set + 0.24 * sin((TAU * t) / 1800 + s.x / 130 + s.z / 170);
    this.tmp[10] = this.wind.fromRad + windVeer(t - r.lag) + tide + this.sweep
      + r.yawA * sin((TAU * t) / r.yawP + r.phi) + 0.07 * sin((TAU * t) / r.yawP2 + r.phi * 2.3);
  }
  /** swingHeading's fixed set per authored slot (NaN: not yet taken) and its per-instant sweep. */
  private readonly slotSet: Float64Array;
  private sweepT = NaN;
  private sweep = 0;

  /**
   * The fender bump, `tau` seconds after arrival (negative: just before): she carries a little way into
   * the fenders, springs back, and settles on her lines. Writes the offset to tmp[13..14] and the roll
   * it gives an alongside hull to tmp[15]. Bow-in slips and pontoons: along the bow; alongside: toward
   * the quay; swinging slots: none.
   */
  private bumpAt(s: Slot, r: BoatRt, tau: number): void {
    const o = this.tmp;
    o[13] = 0; o[14] = 0; o[15] = 0;
    const u = tau + BUMP_T0;
    if (s.swing > 0 || !(u > 0 && u < BUMP_END)) return;
    const win = 1 - (u / BUMP_END) ** 4;
    const b = r.bumpK * sin(BUMP_W * u) * Math.exp(-u / BUMP_DECAY) * win;
    let dx = sin(s.heading), dz = cos(s.heading);
    if (s.mode === "alongside" && s.warp) {
      const wl = hypot(s.warp[0], s.warp[1]) || 1;
      dx = -s.warp[0] / wl; dz = -s.warp[1] / wl;
      o[15] = (b / BUMP_A) * 0.035 * r.side;
    }
    o[13] = dx * b; o[14] = dz * b;
  }

  /** Rest pose; this.blend (0..1) blends from the nominal (path end) pose to the living one. */
  private restPose(i: number, r: BoatRt, s: Slot, phase: number): void {
    const p = this.out, t = this.t, w = this.blend, TAU = 2 * PI;
    let x = s.x, z = s.z, h = s.heading;
    if (s.swing > 0) {
      // Which way she turns from her slot's heading to the wind is chosen once, by the wind when she picked the
      // mooring up. The wind angle itself never wraps, so she follows it on that branch through the antipode.
      this.t = t - this.stayT;
      this.swingHeading(r, s);
      const turns = round((this.tmp[10] - s.heading) / TAU);
      this.t = t;
      this.swingHeading(r, s);
      const hh = s.heading + (this.tmp[10] - s.heading - turns * TAU) * w;
      // the bow surges on its buoy / snubs at its anchor
      const sw = s.swing + w * 0.3 * sin((TAU * t) / r.yawP2 + r.phi * 1.7);
      x = s.x - sin(hh) * sw; z = s.z - cos(hh) * sw; h = hh;
    } else if (s.kind !== "wreck") {
      // alongside / in a slip: a little surge and yaw, held by the lines (they take up once made fast)
      const held = 0.35 + 0.65 * clamp01(this.dockT / LINES_IN_S);
      const su = w * held * r.surge * sin((TAU * t) / 24 + r.phi);
      x += sin(h) * su; z += cos(h) * su;
      h += w * (s.mode === "pontoon" ? 0.04 : 0.012) * sin((TAU * t) / r.yawP + r.phi * 0.7);
      this.bumpAt(s, r, this.dockT);
      x += this.tmp[13]; z += this.tmp[14];
    }
    p.position[i * 3] = x; p.position[i * 3 + 1] = 0; p.position[i * 3 + 2] = z;
    p.heading[i] = h; p.speed[i] = 0; p.sailState[i] = sailSetAt(s) ? 1 : 0;
    this.settled[i] = w;
    this.under[i] = 1 - smooth01(min(this.dockT, this.castT) / SETTLE_S);
    p.phase[i] = phase === PH_DOCKED && s.swing > 0 ? (s.kind === "shoals" || s.kind === "reserve" ? PH_ANCHORED : PH_MOORED) : phase;
    p.slot[i] = s.index;
    // lines: made fast after arrival, let go before casting off (anchor rodes and wrecks: none to throw)
    const inL = clamp01(this.dockT / LINES_IN_S), outL = clamp01((this.castT - 0.5) / LINES_OUT_S);
    p.lines[i] = s.kind === "wreck" ? 0 : min(inL, outL);
    let heel = 0;
    if (r.shoals && s.kind === "shoals") {
      // aground and pounding: an irregular roll on top of the list, the loose sail flogging
      const side = -r.side;
      heel = side * (r.heelBase + 0.045 * sin((TAU * t) / 7.2 + r.phi) + 0.025 * sin((TAU * t) / 3.6 + r.phi * 2) + 0.015 * sin((TAU * t) / 2.4 + r.phi * 3));
      p.sailState[i] = 0.22 + 0.08 * sin((TAU * t) / 2.4 + r.phi);
    } else if (r.wrecked) heel = -r.side * (0.36 + 0.24 * r.list) + 0.012 * sin((TAU * t) / 12 + r.phi);
    else if (s.mode === "alongside") heel = this.tmp[15]; // the fender touch rolls her off the quay a little
    p.heel[i] = heel;
    this.laneW[i] = 0;
  }

  /** Leg pose at leg-local time this.legT. */
  private writeLeg(i: number, r: BoatRt, path: PathRec, tm: LegTiming, dest: number, from = -1): void {
    const o = this.tmp;
    o[IO_T] = this.legT; o[IO_LOA] = r.loa;
    evalLeg(path, tm, o);
    const p = this.out;
    const code = o[5];
    const tau = this.legT - arrivalT(tm, path);
    if ((code === LEG_HOLD && from >= 0) || code === LEG_HOLD_END) {
      // spare time before casting off / once in: at the berth, which is ours meanwhile
      this.blend = 0;
      if (code === LEG_HOLD) { this.castT = tm.tHold - this.legT; this.dockT = 1e9; } else { this.dockT = tau; this.castT = 1e9; }
      this.restPose(i, r, this.layout.slots[code === LEG_HOLD_END ? dest : from], PH_DOCKED);
      return;
    }
    // During the first and last seconds on a planned leg the berth still
    // constrains the hull. Bring in separation smoothly after the lines slip.
    if (from >= 0) {
      this.pushF[i] = smooth01(min(this.legT - tm.tHold, -tau) / 2);
    }
    p.lines[i] = 0;
    if (tau > -BUMP_T0 && dest >= 0) {
      // the last moment of the glide in: she touches the fenders
      this.bumpAt(this.layout.slots[dest], r, tau);
      o[0] += o[13]; o[1] += o[14];
    }
    p.position[i * 3] = o[0]; p.position[i * 3 + 1] = 0; p.position[i * 3 + 2] = o[1];
    p.heading[i] = o[2]; p.speed[i] = o[3]; p.sailState[i] = o[4];
    this.laneW[i] = o[IO_LANE]; this.sepW[i] = o[IO_SEP]; this.legV[i] = tm.v; this.under[i] = 1;
    this.free[i] = smooth01(min(from >= 0 ? this.legT - tm.tHold : this.legT, -tau) / FIRM_S);
    p.phase[i] = code === LEG_CAST_OFF || code === LEG_TURN || code === LEG_HOLD ? PH_CASTING_OFF : code === LEG_APPROACH ? PH_APPROACHING : PH_SAILING;
    p.slot[i] = dest;
    // heel to leeward with the sail drawing (decorative; wind strength follows DEWS weather), by the point of
    // sail (07-M1): ∝ sin²θ, most on a beam reach, upright head to wind and on a dead run (and so continuous
    // through a tack or a gybe: no snap from one side to the other)
    const sa = sin(this.displayWind - o[2]);
    p.heel[i] = sa * abs(sa) * o[4] * (0.05 + 0.1 * this.wind.strength);
    if (this.vKind === EV_TO_SHOALS) {
      // adrift (07-M7): sail half loose and flogging, her head wandering, the list of the Shoals coming on
      const TAU = 2 * PI, t = this.t, rem = o[6];
      const prog = clamp01(this.legT / max(1, arrivalT(tm, path)));
      const wander = min(1, this.legT / 20) * clamp01(rem / (r.loa * 2));
      p.heading[i] += ADRIFT_YAW * wander * (0.7 * sin((TAU * t) / 23 + r.phi) + 0.3 * sin((TAU * t) / 9.5 + r.phi * 1.7));
      p.sailState[i] = min(p.sailState[i], 0.25 + 0.08 * sin((TAU * t) / 2.4 + r.phi));
      p.heel[i] = -r.side * r.heelBase * prog * prog * (3 - 2 * prog) + 0.03 * sin((TAU * t) / 6.5 + r.phi);
    } else if (this.vFromShoals) {
      // recovered (07-M7): her canvas sheeted home, she comes upright
      const k = smooth01(this.legT / SHEET_HOME_S);
      p.sailState[i] = min(p.sailState[i], 0.25 + 0.75 * k);
      p.heel[i] = p.heel[i] * k - r.side * r.heelBase * (1 - k);
    }
    if (r.wrecked) {
      // her last voyage (07-M6): canvas struck, under tow, a list growing as she goes
      p.sailState[i] = 0;
      const prog = clamp01(this.legT / max(1, arrivalT(tm, path)));
      p.heel[i] = -r.side * (0.03 + 0.12 * prog * prog);
    }
  }

  private setPoseTime(t: number): void {
    this.t = t;
    this.cycleTime = ((t % CYCLE_S) + CYCLE_S) % CYCLE_S;
  }

  private evalBoat(i: number): boolean {
    const t = this.t;
    const r = this.rt[i];
    const p = this.out;
    const L = this.layout;
    if (r.mode === MODE_HOLD && r.reducedStill && r.safePose?.still) {
      writeStill(p, i, r.safePose.still);
      p.slot[i] = r.safePose.slot ?? p.slot[i];
      this.pendingBoat[i] = 1; this.laneW[i] = 0; this.sepW[i] = 0; this.settled[i] = 0;
      return true;
    }
    p.event[i] = EV_NONE;
    p.outing[i] = 0;
    this.laneW[i] = 0;
    this.dockT = 1e9; this.castT = 1e9; this.stayT = 0; this.pushF[i] = 1;
    p.pitch[i] = 0; p.position[i * 3 + 1] = 0;
    if (r.mode === MODE_VOYAGE && r.voyage) {
      const v = r.voyage;
      // (a second solved ahead of the clock never ends the voyage: it only reads her last pose)
      const tl = min(this.probing ? v.D - 1e-6 : Infinity, max(v.launch ? -SLIDE_S : 0, t - v.t0));
      if (tl < 0 && v.launch) { this.slide(i, v.launch, 1 + tl / SLIDE_S, v.endSlot); p.event[i] = EV_LAUNCH; return true; }
      if (tl < v.D) {
        this.legT = tl; this.vKind = v.kind; this.vFromShoals = !!v.fromShoals;
        this.writeLeg(i, r, v.path, v.tm, v.endSlot); p.event[i] = v.kind;
        this.vKind = 0; this.vFromShoals = false;
        // the splash: stern first into the water, her bow pitching up and settling (07-M12)
        if (v.launch && tl < 5 * SPLASH_DECAY) p.pitch[i] = SPLASH_PITCH * Math.exp(-tl / SPLASH_DECAY) * cos((2 * PI * tl) / SPLASH_T);
        // and her canvas is bent on and hoisted only once she has swung round, afloat
        if (v.launch) p.sailState[i] = min(p.sailState[i], smooth01((tl - 10) / 20));
        this.pushF[i] = smooth01(tl / PUSH_FADE_S);
        return true;
      }
      r.voyage = null;
      if (v.endMode === END_HOLD || this.frozen) { r.mode = MODE_HOLD; r.holdSlot = v.endSlot; r.holdPhase = v.endPhase; r.holdSince = v.t0 + arrivalT(v.tm, v.path); }
      else {
        r.mode = MODE_PLAN;
        if (!this.evalBoat(i) || p.slot[i] !== v.endSlot || (p.phase[i] !== PH_DOCKED && p.phase[i] !== PH_MOORED && p.phase[i] !== PH_ANCHORED)) {
          // the window moved on while we sailed: resync from where the voyage ended
          const s = L.slots[v.endSlot];
          r.mode = MODE_HOLD; r.holdSlot = v.endSlot; r.holdPhase = PH_DOCKED;
          this.blend = 0;
          this.restPose(i, r, s, PH_DOCKED);
          this.rejoin(i, t, { ...lyingAt(p, i), slot: v.endSlot, moving: false });
          // that berth is someone else's now: she is already leaving it, not lying in it
          const nv = r.voyage as Voyage | null;
          if (r.mode === MODE_VOYAGE && nv) { this.legT = 0; this.writeLeg(i, r, nv.path, nv.tm, nv.endSlot); p.event[i] = nv.kind; }
        }
        return true;
      }
    }
    if (r.mode === MODE_HOLD) {
      if (r.holdSlot < 0) { if (r.safePose) { p.position[i * 3] = r.safePose.x; p.position[i * 3 + 2] = r.safePose.z; p.heading[i] = r.safePose.h; } p.slot[i] = -1; p.speed[i] = 0; p.heel[i] = 0; p.sailState[i] = 1; p.phase[i] = PH_ANCHORED; p.lines[i] = 0; return true; }
      this.dockT = this.stayT = max(0, t - r.holdSince);
      this.blend = smooth01(this.dockT / SETTLE_S);
      this.restPose(i, r, L.slots[r.holdSlot], r.holdPhase);
      return true;
    }
    // MODE_PLAN
    const held = this.zoneHolds.get(r.id);
    if (held !== undefined) {
      if (!this.probing) this.routeUnavailable.add(r.id);
      this.blend = 1;
      this.restPose(i, r, L.slots[held], PH_ANCHORED);
      return true;
    }
    const plan = r.plan;
    if (plan.kind === "static" && !plan.outing) { this.blend = 1; this.restPose(i, r, L.slots[plan.staticSlot], PH_DOCKED); return true; }
    if (plan.kind === "none") { p.speed[i] = 0; p.phase[i] = PH_ANCHORED; p.slot[i] = -1; p.lines[i] = 0; return true; }
    const u = (this.cycleTime + plan.offset) % CYCLE_S; // boatLocalTime, inlined
    let c = r.cursor;
    if (!(plan.segStart[c] <= u && u < plan.segEnd[c])) {
      const nx = (c + 1) % plan.segStart.length;
      c = plan.segStart[nx] <= u && u < plan.segEnd[nx] ? nx : findSegment(plan, u);
      r.cursor = c;
    }
    const nSeg = plan.segStart.length;
    if (plan.segKind[c] === SEG_DOCK) {
      const s = L.slots[plan.segSlot[c]];
      const into = u - plan.segStart[c], toEnd = plan.segEnd[c] - u;
      const cap = 0.25 * (plan.segEnd[c] - plan.segStart[c]);
      let lateOff = 0, earlyOff = 0;
      if (nSeg > 1) {
        const prv = (c - 1 + nSeg) % nSeg, nxt = (c + 1) % nSeg;
        // Borrowed dock time shifts the entire settling interval, including lines and bump.
        if (into < cap + DOCK_HORIZON) {
          if (!this.ensureLeg(r, prv)) { if (into < cap) return false; }
          else if (!r.legStay) {
            lateOff = r.legLate;
            if (into < lateOff) { this.legT = plan.segEnd[prv] - plan.segStart[prv] + r.legEarly + into; this.planLeg(i, r, prv); return true; }
            this.dockT = into - lateOff + r.legTm.tHoldEnd; this.legV[i] = r.legTm.v;
          }
        }
        if (toEnd < cap + DOCK_HORIZON) {
          if (!this.ensureLeg(r, nxt)) { if (toEnd < cap) return false; }
          else if (!r.legStay) {
            earlyOff = r.legEarly;
            if (toEnd < earlyOff) { this.legT = earlyOff - toEnd; this.planLeg(i, r, nxt); return true; }
            this.castT = toEnd - earlyOff + r.legTm.tHold; if (toEnd < into) this.legV[i] = r.legTm.v;
          }
        }
      }
      if (this.planner && !this.probing && toEnd < PREFETCH_S && nSeg > 1 && r.prefetchSeg !== (c + 1) % nSeg) {
        const nxt = (c + 1) % nSeg, sc = plan.segLoop[nxt], key = pathKey(plan.segFrom[nxt], plan.segSlot[nxt], r.cls, sc, r.loa, r.beam);
        r.prefetchSeg = nxt;
        if (!this.pathCache.has(key) && !this.prefetchKeys.has(key)) { this.prefetchKeys.add(key); this.prefetch.push([i, plan.segFrom[nxt], plan.segSlot[nxt], sc]); }
      }
      this.blend = s.swing > 0 ? smooth01(min(into - lateOff, toEnd - earlyOff) / SETTLE_S) : 1; this.stayT = nSeg > 1 ? into : 0;
      this.restPose(i, r, s, PH_DOCKED);
      return true;
    }
    if (!this.ensureLeg(r, c)) return false;
    if (r.legStay) {
      const from = L.slots[plan.segFrom[c]];
      if (!this.probing && !plan.outing) {
        r.safePose = this.hasPose[i] ? lyingAt(p, i) : { x: from.x, z: from.z, h: from.heading };
        r.mode = MODE_HOLD; r.holdSlot = this.holdSlots.get(r.id) ?? -1; r.holdPhase = PH_ANCHORED;
        this.evalBoat(i);
      } else { this.blend = 1; this.restPose(i, r, from, PH_DOCKED); }
      return true;
    }
    this.legT = u - plan.segStart[c] + r.legEarly;
    this.planLeg(i, r, c);
    return true;
  }

  /**
   * Path + timing for plan leg `seg`. When the path needs longer than the plan allows at a sane top
   * speed (~1.3× class speed), the leg borrows up to a quarter of each neighbouring dock window:
   * berths stay reserved, dwell barely moves, and nobody races.
   */
  private ensureLeg(r: BoatRt, seg: number): boolean {
    if (r.legSeg === seg && r.legPath) {
      if (!this.probing && r.legAhead) this.routeLeg(r);
      return true;
    }
    const plan = r.plan;
    const key = this.legKey(plan, seg);
    if (this.missingPaths.has(key)) return false;
    const path = this.probing && !this.planner ? this.pathCache.get(key) : this.legPathFor(plan.segFrom[seg], plan.segSlot[seg], r, plan.segLoop[seg], key);
    if (!path) return false;
    this.timeLeg(r, seg, path);
    r.legPath = path; r.legSeg = seg;
    r.legStay = this.badOuting.has(key);
    if (this.probing) r.legAhead = true; else this.routeLeg(r);
    return true;
  }

  /** The leg she is shown on settles whether her route is available; one only looked ahead at does not. */
  private routeLeg(r: BoatRt): void {
    r.legAhead = false;
    if (r.legStay && !r.plan.outing) this.routeUnavailable.add(r.id);
    else this.routeUnavailable.delete(r.id);
  }

  private timeLeg(r: BoatRt, seg: number, path: PathRec): void {
    const L = this.layout, plan = r.plan, nSeg = plan.segStart.length;
    const from = L.slots[plan.segFrom[seg]], to = L.slots[plan.segSlot[seg]];
    const D = plan.segEnd[seg] - plan.segStart[seg];
    const tm = legTiming(path, 1e9, r.loa, r.legTm, from.heading, to.heading);
    // shortcut: representative budgets distort effective dock shares; restore exact retiming once it meets the cold preparation budget.
    const extra = max(0, tm.minD - D);
    const pd = (seg - 1 + nSeg) % nSeg, nd = (seg + 1) % nSeg;
    const capE = 0.25 * (plan.segEnd[pd] - plan.segStart[pd]), capL = 0.25 * (plan.segEnd[nd] - plan.segStart[nd]);
    const late = min(capL, extra / 2);
    const early = min(capE, extra - late);
    r.legEarly = early; r.legLate = min(capL, extra - early);
    r.legD = D + r.legEarly + r.legLate;
    legTiming(path, r.legD, r.loa, r.legTm, from.heading, to.heading);
  }

  private planLeg(i: number, r: BoatRt, seg: number): void {
    r.legLocal = this.legT;
    this.writeLeg(i, r, r.legPath!, r.legTm, r.plan.segSlot[seg], r.plan.segFrom[seg]);
    const ph = this.out.phase[i];
    this.out.outing[i] = r.plan.outing && underWay(ph) ? 1 : 0;
  }

  /**
   * Hulls under way keep to their lane and give way: a pure function of UTC (deterministic, history-free).
   * The give-way itself is solved at whole seconds (solveSeconds) and blended between them here, over her own
   * lane offset at this very instant.
   */
  private separate(knots: readonly Knot[]): void {
    const { pose: p, sepX: sx, sepZ: sz, laneX: lx, laneZ: lz, pushX, pushZ, carryX, carryZ } = this, n = p.count, drift = p.drift;
    const u = this.t / KNOT_S - knots[1].k, a = 0.5 * (0.5 - u) ** 2, b = 0.75 - u * u, c = 0.5 * (0.5 + u) ** 2;
    const [ka, kb, kc] = knots, slots = this.layout.slots;
    const mix = (v: "x" | "z" | "sheer" | "detour", i: number): number => ka[v][i] * a + kb[v][i] * b + kc[v][i] * c;
    const cw = smooth01((this.t - this.carryT0) / PUSH_FADE_S), carry = 1 - cw;
    for (let i = 0; i < n; i++) {
      sx[i] = 0; sz[i] = 0; lx[i] = 0; lz[i] = 0; pushX[i] = 0; pushZ[i] = 0;
      // (a hull whose route is still on its way stays exactly as she was last shown)
      if (this.pendingBoat[i]) continue;
      drift[i * 2] = 0; drift[i * 2 + 1] = 0;
      if (underWay(p.phase[i])) {
        this.laneOffset(i);
        const f = this.pushF[i];
        pushX[i] = mix("x", i) * f; pushZ[i] = mix("z", i) * f;
        sx[i] = lx[i] + pushX[i]; sz[i] = lz[i] + pushZ[i];
        p.heading[i] += mix("sheer", i) * f;
        if (carry > 0 && (carryX[i] !== 0 || carryZ[i] !== 0)) {
          sx[i] += (carryX[i] - sx[i]) * carry; sz[i] += (carryZ[i] - sz[i]) * carry;
        }
        this.sepW[i] = mix("detour", i);
      } else if (p.phase[i] === PH_MOORED) {
        const da = mix("sheer", i) * this.settled[i];
        if (da !== 0) this.sheerBy(i, slots[p.slot[i]], da);
      }
    }
    this.partShown();
  }

  /**
   * Between two solved seconds a crossing can still graze: the shown centres are parted the short way, by less the
   * nearer they are to meeting (so the way out never flips). Bigger hulls first.
   */
  private partShown(): void {
    const { pose: p, rt, sepX: sx, sepZ: sz, close, pushX, pushZ, free } = this, pos = p.position, drift = p.drift;
    this.cellHead.fill(-1);
    for (let i = 0; i < p.count; i++) this.file(i, pos[i * 3], pos[i * 3 + 2]);
    for (const i of this.order) {
      if (this.pendingBoat[i] || !underWay(p.phase[i])) continue;
      const r = rt[i], own = (1 - this.sepW[i]) * this.pushF[i] * free[i], X = pos[i * 3], Z = pos[i * 3 + 2];
      let px = 0, pz = 0;
      for (let m = this.near(X, Z); m-- > 0;) {
        const j = close[m];
        if (j === i) continue;
        const other = rt[j], want = (r.beam + other.beam) / 2 + SHOWN_GAP, dx = X + sx[i] - pos[j * 3], dz = Z + sz[i] - pos[j * 3 + 2], d2 = dx * dx + dz * dz;
        if (d2 >= want * want) continue;
        const yields = r.loa > other.loa || r.loa === other.loa && i < j ? 1 - this.under[j] * free[j] : 1;
        const d = sqrt(d2) || 1, k = ((want - d) / d) * smooth01((2 * d) / want) * yields * own;
        px += dx * k; pz += dz * k;
      }
      if (px !== 0 || pz !== 0) {
        // only as far as there is water: the solved seconds keep the full margin already
        const f = smooth01((this.afloat(i, X + sx[i] + px, Z + sz[i] + pz, p.heading[i]) - SHOWN_SHORE) / 0.6);
        sx[i] += px * f; sz[i] += pz * f;
        pushX[i] += px * f; pushZ[i] += pz * f;
      }
      pos[i * 3] += sx[i]; pos[i * 3 + 2] += sz[i];
      drift[i * 2] = sx[i]; drift[i * 2 + 1] = sz[i];
    }
  }

  /** Hull i's own clearance (m) from land and decks, lying at (x, z, h). */
  private afloat(i: number, x: number, z: number, h: number): number {
    const r = this.rt[i];
    return hullClearance(this.layout.hard, x, z, h, r.loa, r.beam);
  }

  /** File hull i in the neighbour grid at (x, z). */
  private file(i: number, x: number, z: number): void {
    const c = cellOf(x) * G + cellOf(z);
    this.cellNext[i] = this.cellHead[c]; this.cellHead[c] = i;
  }

  /** How many hulls are filed in the nine cells round (x, z): they are listed in this.close. */
  private near(x: number, z: number): number {
    const ci = cellOf(x), cj = cellOf(z);
    let count = 0;
    for (let a = max(0, ci - 1); a <= min(G - 1, ci + 1); a++) for (let b = max(0, cj - 1); b <= min(G - 1, cj + 1); b++) {
      for (let j = this.cellHead[a * G + b]; j >= 0; j = this.cellNext[j]) this.close[count++] = j;
    }
    return count;
  }

  /** Swing a moored hull by `da` round her buoy, on the same rode. */
  private sheerBy(i: number, s: Slot, da: number): void {
    const p = this.out, pos = p.position, rx = pos[i * 3] - s.x, rz = pos[i * 3 + 2] - s.z, c = cos(da), sn = sin(da);
    pos[i * 3] = s.x + rx * c - rz * sn; pos[i * 3 + 2] = s.z + rx * sn + rz * c;
    p.heading[i] -= da;
  }

  /** The solved second k from `list`, or the arrays of the one furthest from `mid` (outside `keep`) to work it out in. */
  private recall<T extends Solved>(list: T[], k: number, mid: number, cap: number, fresh: () => Omit<T, keyof Solved>): { at: T; ready: boolean } {
    const version = this.poseVersion - this.pathVersion, wind = this.wind.fromRad;
    let worst = -1;
    for (let j = 0; j < list.length; j++) {
      const q = list[j];
      if (q.k === k) {
        if (q.version === version && q.wind === wind && (!q.pending || q.paths === this.pathVersion)) return { at: q, ready: true };
        worst = j; break;
      }
      if (list.length >= cap && (worst < 0 || abs(q.k - mid) > abs(list[worst].k - mid))) worst = j;
    }
    let at: T;
    if (worst >= 0) at = list[worst]; else list.push(at = fresh() as T);
    at.k = k; at.version = version; at.wind = wind; at.paths = 0; at.pending = false;
    return { at, ready: false };
  }

  /** The three whole seconds round this.t, solved now if they are not to hand. Runs before the shown pose is written. */
  private solveSeconds(): [Knot, Knot, Knot] {
    const t = this.t, mid = round(t / KNOT_S), n = this.pose.count, out: Knot[] = [];
    for (let k = mid - 1; k <= mid + 1; k++) {
      const { at, ready } = this.recall(this.knots, k, mid, 3, () => ({ x: f32(n), z: f32(n), sheer: f32(n), detour: f32(n) }));
      if (!ready) {
        for (let q = -LOOK_S; q <= LOOK_S; q++) {
          const second = this.around[q + LOOK_S] = this.secondAt(k + q, k);
          at.pending ||= second.pending;
        }
        this.settleSecond(at);
        at.paths = this.pathVersion;
      }
      out.push(at);
    }
    this.setPoseTime(t);
    return out as [Knot, Knot, Knot];
  }

  private secondAt(k: number, mid: number): Second {
    const n = this.pose.count, f = () => f32(n);
    const { at, ready } = this.recall(this.seconds, k, mid, 2 * LOOK_S + 2, () => ({ x: f(), z: f(), h: f(), lx: f(), lz: f(), ox: f(), oz: f(), sheer: f(), under: f(), free: f(), moving: new Uint8Array(n), detour: f() }));
    if (ready) return at;
    const p = this.probe, shown = this.pose;
    this.probing = true; this.out = p;
    at.detour.fill(0);
    this.ways(k, at);
    this.setPoseTime(k * KNOT_S);
    this.pendingBoat.fill(0);
    // a hull whose route is still on its way lies where she is shown
    p.position.set(shown.position); p.heading.set(shown.heading); p.phase.set(shown.phase); p.slot.set(shown.slot);
    for (let i = 0; i < n; i++) if (!this.evalBoat(i)) {
      at.pending = true; this.pendingBoat[i] = 1; this.under[i] = 0;
      if (!this.hasPose[i]) this.restUnrouted(i);
    }
    this.shoveSecond(at);
    for (let i = 0; i < n; i++) {
      at.x[i] = p.position[i * 3]; at.z[i] = p.position[i * 3 + 2]; at.h[i] = p.heading[i];
      at.under[i] = this.pendingBoat[i] ? 0 : this.under[i]; at.free[i] = this.free[i];
    }
    at.lx.set(this.laneX); at.lz.set(this.laneZ); at.ox.set(this.sepX); at.oz.set(this.sepZ);
    at.paths = this.pathVersion;
    this.probing = false; this.out = shown;
    return at;
  }

  /**
   * Summed give-way forces can squeeze a smaller hull between larger neighbours, or stack her on one. Bigger hulls
   * first, each then clears the centres of every still hull and bigger one, by a push square to their relative
   * course: one direction and one side for the whole encounter, taken at its closest point (LOOK_S either way), so
   * she never changes her mind as the centres cross, and the push rises and falls with the distance still to run.
   */
  private settleSecond(at: Knot): void {
    const { rt, sepX: sx, sepZ: sz, close, pairs } = this, S = this.around[LOOK_S], n = this.pose.count;
    sx.set(S.ox); sz.set(S.oz); at.sheer.set(S.sheer); at.detour.set(S.detour); at.x.fill(0); at.z.fill(0);
    this.cellHead.fill(-1);
    for (let i = 0; i < n; i++) this.file(i, S.x[i], S.z[i]);
    for (const i of this.order) {
      if (!S.moving[i]) continue;
      const own = (1 - S.detour[i]) * S.free[i];
      const r = rt[i];
      let count = 0;
      for (let m = this.near(S.x[i], S.z[i]); m-- > 0;) {
        const j = close[m];
        if (j === i) continue;
        const other = rt[j], yields = r.loa > other.loa || r.loa === other.loa && i < j ? 1 - S.under[j] * S.free[j] : 1;
        if (yields * own <= 0) continue;
        const dx = S.x[i] + S.ox[i] - S.x[j] - sx[j], dz = S.z[i] + S.oz[i] - S.z[j] - sz[j];
        if (dx * dx + dz * dz > ENCOUNTER_M * ENCOUNTER_M) continue;
        this.encounter(i, j, pairs, count * 6);
        pairs[count * 6 + 4] = j; pairs[count * 6 + 5] = yields * own;
        if (++count === MAX_PAIRS) break;
      }
      if (count) {
        for (let pass = 0; pass < SETTLE_PASSES; pass++) for (let c = 0; c < count; c++) {
          const o = c * 6, nx = pairs[o], nz = pairs[o + 1], v = pairs[o + 2], j = pairs[o + 4];
          const dx = S.x[i] + sx[i] - S.x[j] - sx[j], dz = S.z[i] + sz[i] - S.z[j] - sz[j];
          const want = (r.beam + rt[j].beam) / 2 + CENTRE_GAP, short = want - dx * nx - dz * nz;
          if (short <= 0) continue;
          // in full while the centres can still touch within a second, gone a few seconds' run further off
          const along = abs(dx * nz - dz * nx), full = want + v * 0.75, ease = max(5, v * 2);
          const push = short * (1 - smooth01((along - full) / ease)) * pairs[o + 5];
          sx[i] += nx * push; sz[i] += nz * push;
        }
        // In a crowd those sides can contradict each other: whatever still touches is parted the short way.
        for (let pass = 0; pass < PART_PASSES; pass++) for (let c = 0; c < count; c++) {
          const o = c * 6, j = pairs[o + 4];
          let dx = S.x[i] + sx[i] - S.x[j] - sx[j], dz = S.z[i] + sz[i] - S.z[j] - sz[j];
          const want = (r.beam + rt[j].beam) / 2 + CENTRE_GAP * 0.75, d2 = dx * dx + dz * dz;
          if (d2 >= want * want) continue;
          // (lean to her settled side where the centres all but meet)
          dx += pairs[o] * 0.5; dz += pairs[o + 1] * 0.5;
          const d = sqrt(dx * dx + dz * dz) || 1, push = ((want - sqrt(d2)) / d) * pairs[o + 5];
          sx[i] += dx * push; sz[i] += dz * push;
        }
        const ex = sx[i] - S.ox[i], ez = sz[i] - S.oz[i], most = r.beam / 2 + SETTLE_MOST, far = hypot(ex, ez);
        if (far > most) { sx[i] = S.ox[i] + ex * most / far; sz[i] = S.oz[i] + ez * most / far; }
        this.keepOffHard(i, S.x[i], S.z[i], S.h[i], S.detour[i], SETTLE_SHORE);
      }
      at.x[i] = sx[i] - S.lx[i]; at.z[i] = sz[i] - S.lz[i];
    }
  }

  /** The side hull i passes hull j on, to out[o..o+2]: the unit push direction and their relative speed (m/s). */
  private encounter(i: number, j: number, out: Float64Array, o: number): void {
    const A = this.around, r = this.rt[i], other = this.rt[j];
    let best = Infinity, q = LOOK_S, dx = 0, dz = 0;
    for (let k = 0; k < A.length; k++) {
      const s = A[k], ex = s.x[i] + s.ox[i] - s.x[j] - s.ox[j], ez = s.z[i] + s.oz[i] - s.z[j] - s.oz[j], d2 = ex * ex + ez * ez;
      if (d2 < best) { best = d2; q = k; dx = ex; dz = ez; }
    }
    const s = A[q], a = A[max(0, q - 1)], b = A[min(A.length - 1, q + 1)];
    const run = (b.k - a.k) * KNOT_S, vx = (b.x[i] - b.x[j] - a.x[i] + a.x[j]) / run, vz = (b.z[i] - b.z[j] - a.z[i] + a.z[j]) / run;
    const v = hypot(vx, vz);
    let nx: number, nz: number;
    if (v > 0.2) { nx = -vz / v; nz = vx / v; } else { nx = -cos(s.h[i]); nz = sin(s.h[i]); }
    let c = dx * nx + dz * nz;
    if (c < 0) { nx = -nx; nz = -nz; c = -c; }
    // the other side when only that one has water for her
    const L = this.layout, want = (r.beam + other.beam) / 2 + CENTRE_GAP, x = s.x[i] + s.ox[i], z = s.z[i] + s.oz[i];
    if (c < want && !(L.field && clearance(L.field, x, z) > r.loa / 2 + 2 * want + 3)) {
      const need = min(this.afloat(i, s.x[i], s.z[i], s.h[i]), hullMargin(r.loa) * 0.8);
      const near = min(need, this.afloat(i, x + nx * (want - c), z + nz * (want - c), s.h[i]));
      if (near < need && min(need, this.afloat(i, x - nx * (want + c), z - nz * (want + c), s.h[i])) > near + 0.2) { nx = -nx; nz = -nz; }
    }
    out[o] = nx; out[o + 1] = nz; out[o + 2] = v;
  }

  // ------------------------------------------------------------------ the Titans' way round

  /**
   * The Titans' way round each other: ways(k, at) writes each one's detour offset and heading at second k, and how
   * far it replaces the give-way rules. (One closure, so that its many small steps share plain locals.)
   */
  private titanWays(): (k: number, at: Second) => void {
    const { rt, layout: L, titans, wind, laneX, laneZ, worst } = this, contact = f64(4);
    // where each lies second by second (x, z, heading, state), her detours, and what both were worked out from
    const seconds = new Map<number, number[][]>();
    let ways: Detour[][] = [], key0 = "";

    /** Each Titan's detour offset at second k, to at.x/at.z, and how far it replaces the give-way rules. */
    const planDetours = (k: number, at: Second): void => {
      at.x.fill(0); at.z.fill(0); at.sheer.fill(0);
      if (titans.length < 2) return;
      const key = `${this.poseVersion - this.pathVersion}|${wind.fromRad}`;
      if (key !== key0) { key0 = key; seconds.clear(); ways = titans.map(() => []); }
      for (let q = 0; q < titans.length; q++) {
        const way = detourAt(q, k);
        if (!way) continue;
        const i = titans[q], share = smooth01((2 * min(way.atA ? 1e9 : k - way.a, way.atB ? 1e9 : way.b - k)) / DETOUR_EASE);
        at.x[i] = way.x[k - way.a]; at.z[i] = way.z[k - way.a]; at.sheer[i] = way.turn[k - way.a];
        // the one she rounds holds her own course meanwhile
        for (const o of [q, ...way.others]) at.detour[titans[o]] = max(at.detour[titans[o]], share);
        if (way.pending) at.pending = true;
      }
    };

    /** Titan q's detour covering second k, if she needs one: solved once for the whole run of close seconds round it, whoever asks. */
    const detourAt = (q: number, k: number): Detour | null => {
      const list = ways[q], known = list.findIndex((d) => d.a <= k && k <= d.b);
      if (known >= 0) {
        if (!list[known].pending || list[known].paths === this.pathVersion) return list[known];
        list.splice(known, 1);
      }
      if (titanState(q, k) !== 1) return null;
      let seed = NaN;
      for (const dir of [1, -1]) for (let e = 0; e <= DETOUR_EASE && titanState(q, k + dir * e) === 1; e++) if (titanClose(q, k + dir * e)) { seed = k + dir * e; break; }
      if (Number.isNaN(seed)) return null;
      /** The run's end that way: every close second up to two easings on belongs to it, but never past a stay at a berth. */
      const reach = (dir: number): number => {
        let end = seed;
        for (let at = end + dir; abs(at - end) <= 2 * DETOUR_EASE && abs(at - k) < DETOUR_MAX && titanState(q, at) === 1; at += dir) if (titanClose(q, at)) end = at;
        for (let e = 0; e < DETOUR_EASE && titanState(q, end) === 1; e++) end += dir;
        return end;
      };
      const a = reach(-1), b = reach(1);
      const way = solveDetour(q, a, b);
      way.atA = titanState(q, a) !== 1; way.atB = titanState(q, b) !== 1;
      list.push(way);
      if (list.length > 3) list.shift();
      return way;
    };

    /**
     * The five-station gap of a hull `loa` long at (x, z, h) to an obstacle, with the way out and her own arm
     * there in `contact`; 2 when it is further off than that.
     */
    const gapTo = (loa: number, x: number, z: number, h: number, [ox, oz, gx, gz, touch]: readonly number[]): number => {
      const dx = x - ox, dz = z - oz;
      if (hypot(dx, dz) > (loa + hypot(gx, gz)) * SEP_K[4] + touch + 2) return 2;
      const fx = sin(h) * loa, fz = cos(h) * loa;
      let m2 = Infinity;
      for (const u of SEP_K) for (const v of SEP_K) {
        const X = dx + fx * u - gx * v, Z = dz + fz * u - gz * v, d2 = X * X + Z * Z;
        if (d2 < m2) { m2 = d2; contact[0] = X; contact[1] = Z; contact[2] = fx * u; contact[3] = fz * u; }
      }
      const d = sqrt(m2) || 1e-6;
      contact[0] /= d; contact[1] /= d;
      return d - touch;
    };

    /**
     * The Titans that Titan q keeps off at second k (any at rest, any bigger), appended to `out`, each as x, z,
     * bow vector times length, the distance that touches, and 1 + her rank. `detoured`: each on her own detour.
     */
    const rivals = (q: number, k: number, out: number[][], detoured: boolean): number[][] => {
      const at = titansAt(k);
      for (let o = 0; o < titans.length; o++) {
        const [x, z, own, state] = at[o], { loa, beam } = rt[titans[o]];
        if (o === q || state === 2 || (state === 1 && o > q)) continue;
        const way = detoured && state === 1 && detourAt(o, k), j = way ? k - way.a : 0, h = own + (way ? way.turn[j] : 0);
        out.push([x + (way ? way.x[j] : 0), z + (way ? way.z[j] : 0), sin(h) * loa, cos(h) * loa, (rt[titans[q]].beam + beam) / 2, o + 1]);
      }
      return out;
    };

    /** Does Titan q's own course at second k nearly touch one of them? */
    const titanClose = (q: number, k: number): boolean => {
      const [x, z, h] = titansAt(k)[q];
      return rivals(q, k, [], false).some((o) => gapTo(rt[titans[q]].loa, x, z, h, o) < DETOUR_NEAR);
    };

    /**
     * Each Titan at second k: x, z (lane offset included), heading, state (0 at rest or barely off, 1 under way, 2 not
     * known); last, the paths known when one was missing (or -1), so that it is read again once more have landed.
     */
    const titansAt = (k: number): number[][] => {
      let at = seconds.get(k);
      const read = at?.[titans.length][0] ?? NaN;
      if (at && (read < 0 || read === this.pathVersion)) return at;
      if (seconds.size > 4 * DETOUR_MAX) seconds.clear();
      let missing = -1;
      this.setPoseTime(k * KNOT_S);
      const p = this.out;
      at = titans.map((i) => {
        const ok = this.evalBoat(i), moving = ok && underWay(p.phase[i]);
        laneX[i] = 0; laneZ[i] = 0;
        if (moving) this.laneOffset(i);
        if (!ok) missing = this.pathVersion;
        return [p.position[i * 3] + laneX[i], p.position[i * 3 + 2] + laneZ[i], p.heading[i], !ok ? 2 : moving && this.pushF[i] >= 1 ? 1 : 0];
      });
      at.push([missing]);
      seconds.set(k, at);
      return at;
    };
    const titanState = (q: number, k: number): number => titansAt(k)[q][3];

    /**
     * All that Titan q must keep off at second k: her rivals, and any other hull at rest (rank 0). Those lie where the
     * plan alone says, so a path still on its way changes nothing.
     */
    const obstaclesFor = (q: number, k: number, boats: readonly number[]): number[][] => {
      const out: number[][] = [], [X, Z] = titansAt(k)[q], me = rt[titans[q]], near = me.loa * SEP_K[4] + 24;
      const p = this.out;
      this.setPoseTime(k * KNOT_S);
      for (const j of boats) {
        const r = rt[j], plan = r.plan, reach = near + r.loa * SEP_K[4] + 8;
        let slot = r.mode === MODE_HOLD ? r.holdSlot : plan.staticSlot, into = 1e9, left = 1e9;
        if (r.mode === MODE_PLAN && (plan.kind !== "static" || plan.outing) && plan.segStart.length) {
          const u = boatLocalTime(plan, this.t), c = findSegment(plan, u);
          if (plan.segKind[c] !== SEG_DOCK) continue;
          slot = plan.segSlot[c]; into = u - plan.segStart[c]; left = plan.segEnd[c] - u;
        }
        const s = L.slots[slot];
        if (!s || abs(s.x - X) > reach || abs(s.z - Z) > reach) continue;
        this.dockT = into; this.castT = left; this.stayT = into < 1e9 ? into : 0;
        this.blend = s.swing > 0 ? smooth01(min(into, left) / SETTLE_S) : 1;
        this.restPose(j, r, s, PH_DOCKED);
        out.push([p.position[j * 3], p.position[j * 3 + 2], sin(p.heading[j]) * r.loa, cos(p.heading[j]) * r.loa, (me.beam + r.beam) / 2, 0]);
      }
      return rivals(q, k, out, true);
    };

    /**
     * Her offsets (place and heading) over the seconds a..b: a taut line in time from her own course back to it, that
     * keeps her stations off the Titans she gives way to, keeps her in the water and, where there is room, off the
     * other hulls at rest. A docked Titan can fill the whole fairway for a hull lying across it, so the line may turn
     * her too: she holds her heading down the fairway, or swings to it early, and rounds the other end on. For each
     * run through a Titan both sides and those ways to turn are tried and the best kept; hanging back until the way
     * is clear is the same line. Solved on every DETOUR_STEP'th second, then finished second by second. Pure in
     * (plan, a, b), so a cold seek into the middle finds the same detour.
     */
    const solveDetour = (q: number, a: number, b: number): Detour => {
      const n = b - a + 1, r = rt[titans[q]], hard = L.hard;
      const lever = r.loa * DETOUR_LEVER, twist = 1 / (lever * lever);
      const way: Detour = { a, b, x: f64(n), z: f64(n), turn: f64(n), pending: false, paths: this.pathVersion, atA: false, atB: false, others: [] };
      for (let o = 0; o < q; o++) if (titanState(o, a + (n >> 1)) === 1) way.others.push(o);
      const boats = rt.map((_, j) => j).filter((j) => !titans.includes(j) && rt[j].mode !== MODE_VOYAGE), obstacles: number[][][] = [], need = f64(n);
      // her own course, second by second: x, z, heading
      const own: number[][] = [];
      for (let j = 0; j < n; j++) {
        const at = titansAt(a + j), [x, z, h] = own[j] = at[q];
        if (at[titans.length][0] >= 0) way.pending = true;
        obstacles.push(obstaclesFor(q, a + j, boats));
        need[j] = min(this.afloat(titans[q], x, z, h), hullMargin(r.loa) * 0.8) + 0.1;
      }
      const wrap = (d: number) => atan2(sin(d), cos(d));
      interface Run { from: number; to: number; x: number; z: number; far: number; b0: number; turn: number }
      const runs: Run[] = [];
      titans.forEach((_, rank) => {
        let run: Run | null = null;
        own.forEach(([x, z, h], j) => {
          const o = obstacles[j].find((v) => v[5] === rank + 1);
          if (!o || gapTo(r.loa, x, z, h, o) >= DETOUR_GAP) { run = null; return; }
          const bearing = atan2(x - o[0], z - o[1]);
          if (!run) runs.push(run = { from: j, to: j, x: 0, z: 0, far: 0, b0: bearing, turn: 0 });
          run.to = j; run.x = o[0]; run.z = o[1]; run.far = (r.loa / 2 + hypot(o[2], o[3])) * SEP_K[4] + o[4];
          run.turn = wrap(bearing - run.b0);
        });
      });
      if (!runs.length) return way;
      let short = 0;
      /** Push the line at index c (second j) clear, sharing each push between moving her and turning her. */
      const clear = (j: number, c: number, x: Float64Array, z: Float64Array, t: Float64Array, room: number): void => {
        const [X, Z, H] = own[j];
        const shove = (by: number, nx: number, nz: number, ax: number, az: number) => {
          // (heading 0 is +z, growing toward +x: turning by d moves the arm (ax, az) by d·(az, −ax))
          const lean = az * nx - ax * nz, k = by / (1 + lean * lean * twist);
          x[c] += nx * k; z[c] += nz * k; t[c] += lean * twist * k;
        };
        const off = (titans: boolean) => {
          for (const o of obstacles[j]) {
            if (o[5] > 0 !== titans) continue;
            const want = titans ? DETOUR_GAP + room : DETOUR_GAP / 2, gap = gapTo(r.loa, X + x[c], Z + z[c], H + t[c], o);
            if (gap < want) { shove(want - gap, contact[0], contact[1], contact[2], contact[3]); short += (want - gap) * (titans ? 4 : 0.5); }
          }
        };
        off(false);
        if (!(L.field && clearance(L.field, X + x[c], Z + z[c]) > r.loa / 2 + 4)) {
          const h = H + t[c], w = hullClearance(hard, X + x[c], Z + z[c], h, r.loa, r.beam, worst);
          if (w < need[j]) {
            const wx = worst[0], wz = worst[1], e = 0.5, gx = hard(wx + e, wz) - hard(wx - e, wz), gz = hard(wx, wz + e) - hard(wx, wz - e), g = hypot(gx, gz);
            if (g > 1e-3) shove(min(2, need[j] - w), gx / g, gz / g, wx - X - x[c], wz - Z - z[c]);
            short += (need[j] - w) * 3;
          }
        }
        off(true);
      };
      /** Pull the line's inner points taut and push each clear again, to and fro; the last sweep only pushes. */
      const relax = (sweeps: number, count: number, line: Float64Array[], room: number, second: (c: number) => number): void => {
        for (let sweep = 0; sweep <= sweeps; sweep++) {
          short = 0;
          for (let m = 1; m < count - 1; m++) {
            const c = sweep % 2 ? count - 1 - m : m;
            if (sweep < sweeps) for (const v of line) v[c] = (v[c - 1] + v[c + 1]) / 2;
            clear(second(c), c, line[0], line[1], line[2], room);
          }
        }
      };
      const nodes: number[] = [];
      for (let j = 0; j < n - 1; j += DETOUR_STEP) nodes.push(j);
      nodes.push(n - 1);
      const N = nodes.length, x = f64(N), z = f64(N), t = f64(N), line = [x, z, t];
      let bestCost = Infinity, best = line.map((v) => v.slice());
      const attempt = (way1: ReadonlyArray<readonly [number, number]>): boolean => {
        for (const v of line) v.fill(0);
        runs.forEach((run, e) => {
          const [side, swing] = way1[e], turn = side > 0 ? run.turn : run.turn - Math.sign(run.turn || 1) * 2 * PI, span = max(1, run.to - run.from);
          const held = own[max(0, run.from - DETOUR_EASE / 2)][2], coming = own[min(n - 1, run.to + DETOUR_EASE / 2)][2];
          for (let c = 0; c < N; c++) {
            const j = nodes[c];
            if (j < run.from || j > run.to) continue;
            const u = (j - run.from) / span, w = run.b0 + turn * u, [X, Z, H] = own[j];
            x[c] = run.x + sin(w) * run.far - X; z[c] = run.z + cos(w) * run.far - Z;
            // hold the heading she came with till she is nearly round, or swing at once to the one she leaves with
            t[c] = swing > 0 ? wrap(held - H) * (1 - smooth01((u - 0.4) / 0.4)) : swing < 0 ? wrap(coming - H) * smooth01((u - 0.2) / 0.4) : 0;
          }
        });
        relax(DETOUR_SWEEPS, N, line, 0.2, (c) => nodes[c]);
        let cost = short * 20;
        for (let c = 1; c < N; c++) {
          const v2 = ((x[c] - x[c - 1]) ** 2 + (z[c] - z[c - 1]) ** 2 + (lever * (t[c] - t[c - 1])) ** 2) / DETOUR_STEP ** 2;
          cost += v2 * DETOUR_STEP + 4 * max(0, v2 - 4);
        }
        if (cost >= bestCost) return false;
        bestCost = cost; best = line.map((v) => v.slice());
        return true;
      };
      let kept: Array<readonly [number, number]> = runs.map(() => [1, 0] as const);
      attempt(kept);
      for (let e = 0; e < runs.length && e < 3 && bestCost > 20; e++) for (const pick of [[1, 1], [1, -1], [-1, 0], [-1, 1], [-1, -1]] as const) {
        const next = kept.map((v, m) => (m === e ? pick : v));
        if (attempt(next)) kept = next;
      }
      // finish: every second between the nodes, smoothed and pushed clear once more
      const fine = [way.x, way.z, way.turn];
      for (let c = 1; c < N; c++) for (let j = nodes[c - 1]; j <= nodes[c]; j++) {
        const u = (j - nodes[c - 1]) / (nodes[c] - nodes[c - 1] || 1);
        fine.forEach((v, f) => { v[j] = best[f][c - 1] + (best[f][c] - best[f][c - 1]) * u; });
      }
      relax(DETOUR_FINISH, n, fine, 0.1, (c) => c);
      return way;
    };
    return planDetours;
  }

  /** Her lane offset at the pose just written, to laneX/laneZ. */
  private laneOffset(i: number): void {
    const lw = this.laneW[i];
    this.laneX[i] = 0; this.laneZ[i] = 0;
    if (!(lw > 0)) return;
    const L = this.layout, p = this.out, pos = p.position, r = this.rt[i], fx = sin(p.heading[i]), fz = cos(p.heading[i]);
    // starboard (+) for the slow, port (-) for the fast, plus a little of her own
    const k = min(1, max(-1, (LANE_V_MID - this.legV[i]) / LANE_V_SPAN));
    let o = (k * LANE_HALF + r.laneOff) * lw;
    // the lane is narrower past moorings and the reef, and where it runs near a quay or the shore
    const ko = L.keepOff;
    if (ko && o !== 0) {
      const ox = pos[i * 3] - fz * o, oz = pos[i * 3 + 2] + fx * o;
      let c = clearance(ko, ox, oz) / 14;
      if (L.field) c = min(c, (clearance(L.field, ox, oz) - r.beam / 2) / 8);
      o *= smooth01(c - r.beam / 28);
    }
    this.laneX[i] = -fz * o; this.laneZ[i] = fx * o;
  }

  /**
   * One whole second of give-way. Lane discipline first: across the lane by the speed she is making
   * (slow hulls keep to starboard, fast ones overtake to port), so a faster hull passes beside a slower
   * one rather than through it. Then a give-way pass shoves each hull under way sideways out of any
   * other hull's water: still hulls never move, an overtaking hull keeps clear, and the smaller hull
   * yields to the bigger one. Which side to give is chosen from the lane positions alone (never from
   * this second's shoves), so it cannot flip-flop from one second to the next.
   */
  private shoveSecond(at: Second): void {
    const { out: p, rt, layout: L, sepX: sx, sepZ: sz, laneX: lx, laneZ: lz, under, close } = this, n = p.count, pos = p.position;
    this.cellHead.fill(-1);
    at.moving.fill(0);
    // Keep fleet order for both separation passes. Still and pending hulls remain in the neighbour grid.
    const movingIndices = this.movingIndices;
    let movers = 0;
    for (let i = 0; i < n; i++) {
      const under = !this.pendingBoat[i] && underWay(p.phase[i]);
      if (under) this.laneOffset(i);
      // (at.x, at.z and at.sheer hold a Titan's detour until this second is written)
      p.heading[i] += under ? at.sheer[i] : 0;
      this.hullStations.update(i, p.heading[i], rt[i].loa, n);
      this.file(i, pos[i * 3], pos[i * 3 + 2]);
      sx[i] = 0; sz[i] = 0;
      if (!under) { lx[i] = 0; lz[i] = 0; at.sheer[i] = 0; continue; }
      movingIndices[movers++] = i; at.moving[i] = 1;
      sx[i] = lx[i] + at.x[i]; sz[i] = lz[i] + at.z[i];
    }
    if (!movers) return;
    const stations = this.hullStations.data;
    for (let pass = 0; pass < SEP_PASSES; pass++) {
      for (let m = 0; m < movers; m++) {
        const i = movingIndices[m], r = rt[i];
        // berthing / leaving a berth: slips and fairways are laid out with room; only true overlaps count
        const sw = this.sepW[i];
        const ramp = 1 + (SEP_RAMP - 1) * sw, gap = 0.4 + (SEP_GAP - 0.4) * sw;
        const oi = i * HullStations.stride, fx = stations[oi + 10], fz = stations[oi + 11], stx = -fz, stz = fx;
        // each pass shoves her afresh from her lane position, against the others' latest
        const x0 = pos[i * 3] + lx[i], z0 = pos[i * 3 + 2] + lz[i];
        let push = 0;
        for (let m = this.near(pos[i * 3], pos[i * 3 + 2]); m-- > 0;) {
          const j = close[m];
          if (j === i) continue;
          const rj = rt[j];
          const xj = pos[j * 3] + sx[j], zj = pos[j * 3 + 2] + sz[j];
          const dx = x0 - xj, dz = z0 - zj;
          const reach = (r.loa + rj.loa) * SEP_K[4] + (r.beam + rj.beam) / 2 + gap + ramp;
          if (dx * dx + dz * dz > reach * reach) continue;
          const oj = j * HullStations.stride, gx = stations[oj + 10], gz = stations[oj + 11];
          // deepest overlap of the stations: the nearest pair (one square root, not 25: the same value)
          let m2 = Infinity;
          for (let u = 0; u < 5; u++) for (let v = 0; v < 5; v++) {
            const ex = dx + stations[oi + u] - stations[oj + v], ez = dz + stations[oi + u + 5] - stations[oj + v + 5];
            const d2 = ex * ex + ez * ez;
            if (d2 < m2) m2 = d2;
          }
          let pen = (r.beam + rj.beam) / 2 + gap + ramp - sqrt(m2);
          if (pen <= 0) continue;
          pen = pen < ramp ? (pen * pen) / (2 * ramp) : pen - ramp / 2;
          // (a hull that has just made fast, or is about to slip, still counts partly as sailing)
          const uj = under[j];
          // the side, from the lane positions only (stable): she keeps to the side of the other she is
          // already on; dead level, the lower index goes to starboard
          const lat0 = (x0 - pos[j * 3] - lx[j]) * stx + (z0 - pos[j * 3 + 2] - lz[j]) * stz;
          // (a still hull: decisively off the side she is on, never half a shove)
          let sgn = Math.tanh(lat0 / 1.5 + (i < j ? 0.3 : -0.3));
          // running together, the faster hull passes to port of the slower (a side that holds while the
          // paths converge or cross at a shallow angle; the lane order only breaks a tie). Twins (off one
          // plan: the same lane line at the same pace) break it decisively, or they run on stacked.
          // Instantaneous speed steps at path samples. Cruise speed is fixed for the leg.
          const dv = this.legV[j] - this.legV[i];
          const tie = 0.2 + TWIN_TIE * max(0, 1 - abs(lat0) / 1.5) * max(0, 1 - abs(dv) / 0.3);
          const sPar = Math.tanh(dv / 0.35 + lat0 / 3 + (i < j ? tie : -tie));
          const cosd = fx * gx + fz * gz;
          // bigger hull, right of way: the yield share by size (squared, so a skiff gives nearly all of it)
          const li = r.loa * r.loa, lj = rj.loa * rj.loa;
          const sizeW = lj / (li + lj);
          let w = 1;
          if (uj > 0) {
            const wPar = clamp01((cosd - 0.45) / 0.4), wHead = clamp01((-cosd - 0.15) / 0.8);
            // head-on, both to starboard; crossing, aim astern of the other (stable through the crossing)
            const sCross = Math.tanh(-4 * (stx * gx + stz * gz));
            sgn += (wPar * sPar + wHead + (1 - wPar - wHead) * sCross - sgn) * uj;
            // the overtaking hull (the other ahead) keeps clear; a big one overtaking a small one, the small also steps aside
            const ahead = 0.5 + 0.5 * Math.tanh(-(dx * fx + dz * fz) / 4);
            const mine = wPar * max(0.15 + 0.85 * ahead, sizeW) + (1 - wPar) * sizeW;
            // both give way, so each shoves against the other's shove and the pair settles short of clear
            // water (two equal hulls: ~2/3 of the way): share the whole of it instead
            const wj = wPar * max(0.15 + 0.85 * (1 - ahead), 1 - sizeW) + (1 - wPar) * (1 - sizeW);
            w += (mine / min(1, mine + wj - mine * wj) - w) * uj;
          }
          push += sgn * pen * w;
        }
        const own = 1 - at.detour[i], wayX = at.x[i], wayZ = at.z[i];
        if (push === 0) { sx[i] = lx[i] + wayX; sz[i] = lz[i] + wayZ; continue; }
        const cap = max(r.beam + 2.5, 5);
        push = max(-cap, min(cap, push));
        let ox = lx[i] + stx * push, oz = lz[i] + stz * push;
        // never into a quay, pier or the shore (eased, so the shove never snaps)
        if (L.field) {
          const c = clearance(L.field, pos[i * 3] + ox, pos[i * 3 + 2] + oz), lo = r.beam / 2 + 0.3;
          const f = smooth01((c - lo) / 5);
          ox = lx[i] + (ox - lx[i]) * f; oz = lz[i] + (oz - lz[i]) * f;
        }
        sx[i] = lx[i] + (ox - lx[i]) * own + wayX; sz[i] = lz[i] + (oz - lz[i]) * own + wayZ;
      }
    }
    for (let m = 0; m < movers; m++) {
      const i = movingIndices[m];
      if (sx[i] !== 0 || sz[i] !== 0) this.keepOffHard(i, pos[i * 3], pos[i * 3 + 2], p.heading[i], at.detour[i]);
    }
    this.mooredYield(at);
  }

  /**
   * The lane offset and the give-way shove never put any part of the hull (bow, stern, either side)
   * on land or over a deck, nor closer to them than her path already runs: the offset is scaled back
   * to the last safe point along the offset, by bisection. A Titan's detour (0..1) is already laid clear of both.
   */
  private keepOffHard(i: number, x: number, z: number, h: number, detour: number, extra = 0): void {
    if (detour >= 1) return;
    const safe = this.safeShare(i, x, z, h, extra), f = safe + (1 - safe) * detour;
    this.sepX[i] *= f; this.sepZ[i] *= f;
  }

  /** How much (0..1) of her offset sepX/sepZ hull i can take from (x, z), lying at h. */
  private safeShare(i: number, x: number, z: number, h: number, extra: number): number {
    const L = this.layout, r = this.rt[i];
    const ox = this.sepX[i], oz = this.sepZ[i], ol = hypot(ox, oz);
    if (L.field && clearance(L.field, x, z) > r.loa / 2 + ol + 3) return 1;
    const c0 = this.afloat(i, x, z, h);
    const want = min(c0, hullMargin(r.loa) * 0.8 + extra);
    const c1 = this.afloat(i, x + ox, z + oz, h);
    if (c1 >= want) return 1;
    let f = 0, hi = 1;
    for (let k = 0; k < 9; k++) {
      const mid = (f + hi) / 2;
      if (this.afloat(i, x + ox * mid, z + oz * mid, h) >= want) f = mid;
      else hi = mid;
    }
    return f;
  }

  /**
   * A hull on a swinging mooring sheers away from a hull passing close: she swings round her buoy (on
   * the same rode, so she never drags), never more than MOORED_SHEER radians. Pure, like the give-way.
   */
  private mooredYield(at: Second): void {
    const { out: p, rt, layout: L, close } = this, n = p.count, pos = p.position, stations = this.hullStations.data;
    for (let i = 0; i < n; i++) {
      if (this.pendingBoat[i]) continue;
      if (p.phase[i] !== PH_MOORED) continue;
      const s = L.slots[p.slot[i]];
      if (!s || s.swing <= 0) continue;
      const r = rt[i], oi = i * HullStations.stride;
      const xi = pos[i * 3], zi = pos[i * 3 + 2];
      let px = 0, pz = 0;
      for (let m = this.near(xi, zi); m-- > 0;) {
        const j = close[m];
        if (!underWay(p.phase[j])) continue;
        const rj = rt[j];
        const dx = xi - pos[j * 3] - this.sepX[j], dz = zi - pos[j * 3 + 2] - this.sepZ[j];
        const reach = (r.loa + rj.loa) * SEP_K[4] + (r.beam + rj.beam) / 2 + 0.8;
        if (dx * dx + dz * dz > reach * reach) continue;
        const oj = j * HullStations.stride;
        // All contacting stations contribute. A soft core avoids a normal flip
        // as a station passes directly through another station's centre.
        const reachQ = (r.beam + rj.beam) / 2 + 0.8;
        let weight = 0, nx = 0, nz = 0;
        for (let u = 0; u < 5; u++) for (let v = 0; v < 5; v++) {
          const ex = dx + stations[oi + u] - stations[oj + v], ez = dz + stations[oi + u + 5] - stations[oj + v + 5];
          const d2 = ex * ex + ez * ez;
          if (d2 >= reachQ * reachQ) continue;
          const q = reachQ - sqrt(d2), w = q * q, f = w * q / sqrt(d2 + 1);
          nx += f * ex; nz += f * ez; weight += w;
        }
        px += nx / (1 + weight); pz += nz / (1 + weight);
      }
      if (px === 0 && pz === 0) continue;
      // swing round the buoy: the tangential part of the shove, as an angle on her rode
      const bx = s.x, bz = s.z, rx = xi - bx, rz = zi - bz, rl = hypot(rx, rz);
      if (rl < 0.5) continue;
      const tx = -rz / rl, tz = rx / rl;
      let da = max(-MOORED_SHEER, min(MOORED_SHEER, (px * tx + pz * tz) / rl));
      if (da === 0) continue;
      // Never sheer into a still neighbour (one swung the other way on her own mooring): each eighth of the swing
      // counts only by the water left at the tightest point up to it, so she eases off as the gap closes.
      let room = 1, share = 0;
      for (let k = 1; k <= SHEER_STEPS && room > 0; k++) {
        room = min(room, this.sheerRoom(i, bx, bz, rx, rz, (da * k) / SHEER_STEPS) / SHEER_ROOM);
        share += max(0, room) / SHEER_STEPS;
      }
      da *= share;
      if (da === 0) continue;
      // (one about to slip her mooring, or just picked it up, lies as her leg begins / ended: no sheer)
      at.sheer[i] = da;
      this.sheerBy(i, s, da * this.settled[i]);
      this.hullStations.update(i, p.heading[i], r.loa, n);
    }
  }

  /** Water left (m, at most SHEER_ROOM) between hull i, sheered by `da` round her buoy (bx, bz) from rode (rx, rz), and any still hull. */
  private sheerRoom(i: number, bx: number, bz: number, rx: number, rz: number, da: number): number {
    const { out: p, rt, close } = this, pos = p.position, stations = this.hullStations.data;
    const c = cos(da), sn = sin(da), nrx = rx * c - rz * sn, nrz = rx * sn + rz * c;
    const xi = bx + nrx, zi = bz + nrz, hi = atan2(-nrx, -nrz), fx = sin(hi), fz = cos(hi), r = rt[i];
    let room = SHEER_ROOM;
    for (let m = this.near(bx + rx, bz + rz); m-- > 0;) {
      const j = close[m];
      if (j === i || underWay(p.phase[j])) continue;
      const rj = rt[j], dx = xi - pos[j * 3], dz = zi - pos[j * 3 + 2], reach = (r.loa + rj.loa) / 2 + 1 + SHEER_ROOM;
      if (dx * dx + dz * dz > reach * reach) continue;
      const oj = j * HullStations.stride, gap = (r.beam + rj.beam) / 2 + 0.3;
      let near = (gap + room) ** 2;
      for (let u = 0; u < 5; u++) for (let v = 0; v < 5; v++) {
        const ex = dx + fx * r.loa * SEP_K[u] - stations[oj + v], ez = dz + fz * r.loa * SEP_K[u] - stations[oj + v + 5];
        near = min(near, ex * ex + ez * ez);
      }
      room = min(room, sqrt(near) - gap);
    }
    return room;
  }

  /** Poses for every boat at wall-clock nowMs. Returns the shared buffer (overwritten each call). */
  poseAt(nowMs: number): PoseBuffer {
    if (!Number.isFinite(nowMs)) return this.pose;
    if (nowMs === this.posedAt && this.posedVersion === this.poseVersion &&
      this.posedWindFrom === this.wind.fromRad && this.posedWindStrength === this.wind.strength) {
      this.builtThisFrame = 0;
      this.drainLookahead();
      return this.pose;
    }
    const t = nowMs / 1000;
    const n = this.rt.length, p = this.pose;
    const st = this.stats;
    this.builtThisFrame = 0;
    st.underWay = 0; st.docked = 0; st.moored = 0; st.anchored = 0; st.voyages = 0; st.outings = 0;
    const prev = this.prevPhase;
    this.setPoseTime(t);
    const seconds = this.solveSeconds();
    this.pendingBoat.fill(0);
    this.wind.veer = windVeer(t);
    this.displayWind = this.wind.displayFromRad;
    for (let i = 0; i < n; i++) {
      if (!this.evalBoat(i)) {
        if (!this.hasPose[i]) this.restUnrouted(i);
        this.pendingBoat[i] = 1;
      }
      this.hasPose[i] = 1;
      const ph = p.phase[i];
      if (underWay(ph)) { st.underWay++; if (p.outing[i]) st.outings++; }
      else if (ph === PH_DOCKED) st.docked++;
      else if (ph === PH_MOORED) st.moored++;
      else st.anchored++;
      if (prev[i] === PH_APPROACHING && (ph === PH_DOCKED || ph === PH_MOORED)) { st.dockings++; this.emit(this.rt[i].id, "docking", p.position[i * 3], p.position[i * 3 + 2]); }
      prev[i] = ph;
      if (p.event[i] !== EV_NONE) st.voyages++;
    }
    this.separate(seconds);
    this.poseTugs();
    this.drainLookahead();
    this.posedAt = nowMs;
    this.posedVersion = this.poseVersion;
    this.posedWindFrom = this.wind.fromRad;
    this.posedWindStrength = this.wind.strength;
    this.posed = true;
    return this.pose;
  }

  /** First seen while her route is still on its way: she lies at the berth her leg starts from. */
  private restUnrouted(i: number): void {
    const r = this.rt[i], plan = r.plan, c = r.cursor;
    this.blend = 1;
    this.restPose(i, r, this.layout.slots[plan.segKind[c] === SEG_DOCK ? plan.segSlot[c] : plan.segFrom[c]], PH_DOCKED);
  }

  /** Independent of pose caching: held clocks must not starve queued paths. */
  private drainLookahead(): void {
    if (!this.planner) return;
    while (this.builtThisFrame === 0 && this.prefetch.length) {
      const [bi, from, to, sc] = this.prefetch.shift()!;
      const r = this.rt[bi];
      this.prefetchKeys.delete(r ? pathKey(from, to, r.cls, sc, r.loa, r.beam) : "");
      if (r && from < this.layout.slots.length && to < this.layout.slots.length) this.legPathFor(from, to, r, sc);
    }
  }
}
