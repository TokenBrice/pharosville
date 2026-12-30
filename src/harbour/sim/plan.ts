/**
 * The sailing plan: a static, conflict-free timetable for every hull over one CYCLE (6 h, aligned to
 * UTC midnight). Every period divides the cycle, so the whole harbour repeats exactly every 6 h and
 * berth allocation is a one-off circular-arc colouring at build time: no history, no per-frame
 * search, and the same answer for every viewer. Dock time at each stop = its supply share (D10).
 */
import { bySupply } from "../model/supply";
import { u01 } from "../model/classify";
import { isTokenizedFund, type Boat, type HarbourModel, type HullClass } from "../model/types";
import { addRaftSlot, blockedHops, CLASS_ORDER, profileFor, routeNodesAvoiding, slotConflictsFor, slotsOverlap, type HullFootprint, type SimLayout } from "./layout-graph";
import { ACCEL, cruiseSpeed, legTiming, newLegTiming, type LegTiming, type PathRec } from "./path";
import { OFFSHORE_VARIANTS, outingMetres, outingTrack, outingVariants, scenicExtraMetres, trackClearOf } from "./outings";
import { buildLegPath } from "./routes";
import { hypot } from "./math";
import { footprint, isTitanBoat, slotFootprint } from "./footprint";
import { hullClearance } from "./obstacles";
import { inZone, pathZoneRanges, polylineInZones, polylineUnderBridges } from "./bridges";
import { buildPlanLegPath, pathKey, ROUTE_AVOID_ZONES } from "./plan-paths";

export const CYCLE_S = 6 * 3600;
/** Divisors of the cycle, minutes. */
const ALLOWED_PERIODS_MIN = [18, 20, 24, 30, 36, 40, 45, 60, 72, 90, 120, 180, 360];
/** Calm tuning, not data: big ships move rarely, the mid-fleet carries the motion. */
export const PERIOD_MIN: Record<HullClass, number> = { flagship: 24, large: 30, medium: 40, small: 60, boat: 60, skiff: 60 };
/**
 * Harbour outings (D22, DECLARED-DECORATIVE, outings.ts): a single-chain hull sails a loop out of her
 * harbour and back to her own berth at most once per this many minutes (divisors of the cycle; a long
 * offshore sail, a busy gate or a full track make it rarer). Tuning, not data: the small fry go out
 * most, the big ships seldom.
 */
export const OUTING_PERIOD_MIN: Record<HullClass, number> = { flagship: 180, large: 120, medium: 40, small: 20, boat: 20, skiff: 18 };
/** Hulls berthed in a basin (not on a mooring or in the Far Ports) go out this many times less often. */
const OUTING_BERTH_FACTOR = 2.5;
/** An outing hull is out at most this share of her period: a long (offshore) loop stretches the period. */
export const OUTING_MAX_FRAC = 0.75;
/** Share of single-chain hulls that ever go out (hash-picked by id): the rest lie still all day. */
export const OUTING_SHARE = 0.95;
/** Harbour cruising speed by class (m/s; ×OPEN_WATER_MAX offshore): ~3 m/s for a 13 m hull, ∝ √LOA. */
export const SPEED: Record<HullClass, number> = { flagship: cruiseSpeed(26), large: cruiseSpeed(18), medium: cruiseSpeed(13), small: cruiseSpeed(10), boat: cruiseSpeed(7.5), skiff: cruiseSpeed(5) };
/** A hull spends at most this share of its circuit under way; long circuits stretch the period. */
export const MAX_SAIL_FRAC = 0.56;
/**
 * Scenic legs (D22): this share of the mid-size and smaller circuit hulls sail legs of their round by
 * their departure gate's offshore loop (still bound for the next chain: the loop is on the way there),
 * when their period has the slack, up to SCENIC_SAIL_FRAC of it under way. Dock time at each stop stays
 * ∝ its share. Tuning, not data; the big ships keep to the lanes.
 */
export const SCENIC_SHARE = 0.85;
export const SCENIC_SAIL_FRAC = 0.8;
const SCENIC_CLASSES: ReadonlySet<HullClass> = new Set<HullClass>(["medium", "small", "boat", "skiff"]);
/** Offshore a hull makes up to OPEN_WATER_MAX × her harbour speed: a scenic loop's metres count at this pace. */
const SCENIC_PACE = 1.35;
/** Unberthing (astern + pivot) and berthing, on top of the lane distance. */
export const MANOEUVRE_S = 55;
/** A berth is reserved this long before arrival and after departure (approach/exit fairway). */
export const RESERVE_IN_S = 30;
export const RESERVE_OUT_S = 50;
/** Arrivals/departures at one harbour are kept ≥ one bucket apart (no contested gate). */
const GATE_BUCKET_S = 20;
const OFFSET_TRIES = 72;
/** Above this many hulls under way in a minute, phase offsets that add more are penalised. */
const UNDER_WAY_SOFT_CAP = 84;
/** Outings: above this many on outings in a minute, phase offsets that add more are penalised. */
const OUTING_SOFT_CAP = 120;
const OUTING_OFFSET_TRIES = 48;
/** An outing hull at a busy gate tries this many periods (each the next longer divisor of the cycle). */
const OUTING_PERIOD_TRIES = 4;
/** An outing track's loops keep this far (m) from the plan's rafts (a large hull rafted, plus water). */
export const RAFT_CLEAR = 16;
/** Outings spread along a track: at most one hull out per this many metres of the water it covers. */
const TRACK_SPACING = 80;
/** Share of an outing hull's casts-off and berthings that may contest her gate (else a longer period, or she stays in). */
const OUTING_CONTEST = 0.6;
/**
 * v3 conflict zones (narrow fairways, the span beneath the Heptastadion arch): each zone-crossing leg
 * reserves the exact interval her hull (± half a length) is inside, ± ZONE_PAD_S, atomically for every
 * zone the leg crosses. A clash is retimed by holding at the departure berth (outside every zone) or
 * casting off early, in ZONE_STEP_S steps while both docks keep MIN_ZONE_DOCK_S; failing that the leg
 * routes round the zones. No hull ever waits inside a zone, so no wait-while-holding cycle can form.
 */
export const ZONE_PAD_S = 8;
const ZONE_STEP_S = 20;
/** The furthest a zone-crossing leg is retimed (either way) before it routes round the zones instead. */
const ZONE_SHIFT_MAX_S = 900;
const MIN_ZONE_DOCK_S = RESERVE_IN_S + RESERVE_OUT_S + 60;

export const SEG_DOCK = 0, SEG_LEG = 1;

const REP_LEGS = new WeakMap<SimLayout, Map<string, { travel: number; manoeuvre: number } | null>>();
const TIMING = newLegTiming();

export interface BoatPlan {
  id: string;
  cls: HullClass;
  loa: number;
  beam: number;
  /** "circuit" sails; "static" holds one slot for the whole cycle; "none" (wrecked) is not planned. */
  kind: "circuit" | "static" | "none";
  /** Circuit period (s) and phase offset (s); boat-local time u = (t + offset) mod CYCLE. */
  period: number;
  offset: number;
  /** Segments tiling [0, CYCLE) in boat-local time. */
  segStart: Float64Array;
  segEnd: Float64Array;
  segKind: Uint8Array;
  /** Dock: the slot. Leg: destination slot. */
  segSlot: Int32Array;
  /** Leg: departure slot (dock: same as segSlot). */
  segFrom: Int32Array;
  /** Leg: 0, or 1 + the loop variant it sails (an outing's loop; a scenic leg's offshore loop out of her departure gate). */
  segLoop: Uint8Array;
  staticSlot: number;
  /** A static hull with harbour outings: her legs run from staticSlot round a loop back to it (decorative). */
  outing: boolean;
  /** Dock seconds per where over one period (for the dwell ∝ share check). */
  dwell: Map<string, number>;
  legSeconds: number;
}

export interface PlanStats {
  /** v3 conflict zones: legs retimed (held at the berth / cast off early), routed round, and left clashing. */
  zoneHolds?: number;
  zoneAvoided?: number;
  zoneConflicts?: number;
  circuitBoats: number;
  staticBoats: number;
  /** Static hulls that take harbour outings (decorative), and the share of the time they are out. */
  outingBoats: number;
  expectedOutings: number;
  expectedUnderWay: number;
  expectedDockingsPerMin: number;
  overflow: number;
  periodsMin: Record<string, number>;
}

/** v3: one atomic conflict-zone reservation (cycle seconds, UTC-aligned; b may pass the cycle end). */
export interface ZoneReservation { zone: string; boat: string; seg: number; a: number; b: number }

export interface Plan {
  key: string;
  boats: BoatPlan[];
  byId: Map<string, BoatPlan>;
  stats: PlanStats;
  /** v3: every conflict-zone reservation the plan made (diagnostics and tests; not transferred). */
  zones?: ZoneReservation[];
  /** Nominal leg seconds where → where for a class (used by voyages). */
  legSeconds(from: string, to: string, cls: HullClass): number;
  /** Lane metres where → where, at harbour speed (open-water stretches count less). */
  laneMetres(from: string, to: string): number;
}

/** Cloneable plan data; methods are reconstructed against the receiving realm's identical layout. */
export type PlanData = Pick<Plan, "key" | "boats" | "stats">;

export function hydratePlan(data: PlanData, L: SimLayout): Plan {
  return { ...data, byId: new Map(data.boats.map((b) => [b.id, b])), ...planTiming(L) };
}

export function emptyPlan(key: string, L: SimLayout): Plan {
  return hydratePlan({ key, boats: [], stats: { circuitBoats: 0, staticBoats: 0, outingBoats: 0, expectedOutings: 0, expectedUnderWay: 0, expectedDockingsPerMin: 0, overflow: 0, periodsMin: {} } }, L);
}

function planTiming(L: SimLayout): Pick<Plan, "legSeconds" | "laneMetres"> {
  // Leg length between harbours: between the mean and the longest gate-to-gate lane run, plus a long
  // (p75) approach each end, so hulls on short approaches ease off rather than any hull racing.
  const approachLong = new Map<string, number>();
  const gateNodes = new Map<string, { ins: number[]; outs: number[] }>();
  for (const [where, byCls] of L.pools) {
    const lens: number[] = [];
    const ins = new Set<number>(), outs = new Set<number>();
    for (const list of byCls.values()) for (const i of list) {
      const sl = L.slots[i], a = sl.approach;
      let len = 0;
      for (let k = 1; k < a.length; k++) len += hypot(a[k][0] - a[k - 1][0], a[k][1] - a[k - 1][1]);
      lens.push(len);
      if (sl.inNode >= 0) ins.add(sl.inNode);
      if (sl.outNode >= 0) outs.add(sl.outNode);
    }
    lens.sort((x, y) => x - y);
    approachLong.set(where, lens.length ? lens[Math.min(lens.length - 1, Math.floor(lens.length * 0.75))] : 40);
    gateNodes.set(where, { ins: [...ins], outs: [...outs] });
  }
  const laneCache = new Map<string, number>();
  const laneMetres = (from: string, to: string): number => {
    const k = from + ">" + to;
    let v = laneCache.get(k);
    if (v != null) return v;
    const a = gateNodes.get(from), b = gateNodes.get(to), ga = L.gates.get(from), gb = L.gates.get(to);
    let sum = 0, cnt = 0, mx = 0;
    if (a && b) for (const o of a.outs) for (const i of b.ins) {
      const d = L.graph.tdist[o * L.graph.n + i];
      if (Number.isFinite(d)) { sum += d; cnt++; mx = Math.max(mx, d); }
    }
    v = cnt ? (sum / cnt + mx) / 2 : -1;
    if (v < 0) v = ga && gb ? hypot(gb.x - ga.x, gb.z - ga.z) * 1.3 : 400;
    laneCache.set(k, v);
    return v;
  };
  const repLeg = (from: string, to: string) => representativeLeg(L, from, to);
  const legSeconds = (from: string, to: string, cls: HullClass): number => {
    const r = repLeg(from, to);
    if (!r) return (laneMetres(from, to) + (approachLong.get(from) ?? 40) + (approachLong.get(to) ?? 40)) / SPEED[cls] + MANOEUVRE_S;
    const v = SPEED[cls];
    return r.travel / v + v / ACCEL + r.manoeuvre * Math.sqrt(L.loa[cls] / L.loa.medium) + 10;
  };
  return { legSeconds, laneMetres };
}

/** Whether [a0, b0) and [a1, b1) meet on the cycle circle. */
function cyclicOverlap(a0: number, b0: number, a1: number, b1: number): boolean {
  const d = (((a1 - a0) % CYCLE_S) + CYCLE_S) % CYCLE_S; // the second starts d after the first
  return d < b0 - a0 || CYCLE_S - d < b1 - a1;
}

/** Interval set on the cycle circle, per slot. */
class Timeline {
  private s: number[] = [];
  private e: number[] = [];
  full = false;
  isFree(a: number, b: number): boolean {
    if (this.full) return false;
    if (b - a >= CYCLE_S) return this.s.length === 0;
    const a0 = ((a % CYCLE_S) + CYCLE_S) % CYCLE_S, b0 = a0 + (b - a);
    if (b0 > CYCLE_S) return this.freeRaw(a0, CYCLE_S) && this.freeRaw(0, b0 - CYCLE_S);
    return this.freeRaw(a0, b0);
  }
  add(a: number, b: number): void {
    if (b - a >= CYCLE_S) { this.full = true; return; }
    const a0 = ((a % CYCLE_S) + CYCLE_S) % CYCLE_S, b0 = a0 + (b - a);
    if (b0 > CYCLE_S) { this.s.push(a0, 0); this.e.push(CYCLE_S, b0 - CYCLE_S); }
    else { this.s.push(a0); this.e.push(b0); }
  }
  get empty(): boolean { return !this.full && this.s.length === 0; }
  private freeRaw(a: number, b: number): boolean {
    for (let i = 0; i < this.s.length; i++) if (a < this.e[i] && this.s[i] < b) return false;
    return true;
  }
}

/**
 * Seconds into a leg's forward part (legTiming's trapezoid in effort units q, as evalLeg runs it) at
 * which the hull reaches effort coordinate q.
 */
export function forwardClock(tm: LegTiming, q: number): number {
  q = Math.min(tm.lf, Math.max(0, q));
  if (q <= tm.aD) {
    // s = v0 t + (v - v0) t² / (2 t1)
    const A = tm.t1 > 0 ? (tm.v - tm.v0) / (2 * tm.t1) : 0, B = tm.v0;
    if (Math.abs(A) < 1e-12) return B > 0 ? q / B : 0;
    return (-B + Math.sqrt(Math.max(0, B * B + 4 * A * q))) / (2 * A);
  }
  if (q <= tm.lf - tm.dD) return tm.t1 + (q - tm.aD) / Math.max(1e-9, tm.v);
  return tm.tf - tm.t3 * Math.sqrt(Math.max(0, (tm.lf - q) / Math.max(1e-9, tm.dD)));
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs.slice()];
  const out: T[][] = [];
  xs.forEach((x, i) => { for (const p of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) out.push([x, ...p]); });
  return out;
}

function snapPeriod(minSec: number): number {
  for (const m of ALLOWED_PERIODS_MIN) if (m * 60 >= minSec - 1e-6) return m * 60;
  return CYCLE_S;
}

/** Larger berths a hull may take when its own class is full (never more than two sizes up). */
const LADDERS = Object.fromEntries(CLASS_ORDER.map((cls, i) => [cls, [cls, ...CLASS_ORDER.slice(Math.max(0, i - 2), i).reverse()]])) as Record<HullClass, HullClass[]>;
const LADDERS_REV = Object.fromEntries(CLASS_ORDER.map((cls) => [cls, [...LADDERS[cls]].reverse()])) as Record<HullClass, HullClass[]>;

export function buildPlan(model: HarbourModel, L: SimLayout, outPaths?: Map<string, { path: PathRec; bad: boolean }>): Plan {
  const timelines: Timeline[] = [];
  const titanBlocks: Timeline[] = [];
  const titanBookings = new Map<string, { slot: number; foot: HullFootprint; tl: Timeline }>();
  const titanConflictCache = new Map<string, number[]>();
  const feet = new Map(model.boats.map((b) => [b.id, footprint(b, L)]));
  const heroes = new Set(model.boats.filter((b) => isTitanBoat(b.id)).map((b) => b.id));
  const fits = new Map<string, boolean>();
  const capacities = new Map(CLASS_ORDER.map((cls) => [cls, slotFootprint(cls, L)]));
  const tl = (slot: number) => (timelines[slot] ??= new Timeline());
  const blockedTl = (slot: number) => (titanBlocks[slot] ??= new Timeline());
  const titanConf = (slot: number, foot: HullFootprint): number[] => {
    const key = `${slot}>${foot.loa},${foot.beam}`;
    let cf = titanConflictCache.get(key);
    if (!cf) { cf = slotConflictsFor(L, slot, foot); titanConflictCache.set(key, cf); }
    return cf;
  };
  const commitSlot = (slot: number, a: number, b: number, foot: HullFootprint, isHero: boolean): void => {
    tl(slot).add(a, b);
    if (!isHero || L.slots[slot].kind === "raft") return;
    for (const c of titanConf(slot, foot)) blockedTl(c).add(a, b);
    const key = `${slot}>${foot.loa},${foot.beam}`;
    let booking = titanBookings.get(key);
    if (!booking) { booking = { slot, foot, tl: new Timeline() }; titanBookings.set(key, booking); }
    booking.tl.add(a, b);
  };
  const raftFits = new Map<string, boolean>();
  const rafts = new Map<string, number[]>(); // where → raft slots
  let overflow = 0;
  const { legSeconds, laneMetres } = planTiming(L);


  // a scenic leg's time: the plain leg's, plus the loop's extra metres at an offshore pace (-1: none)
  const scenicSeconds = (from: string, to: string, cls: HullClass, v: number): number => {
    const ga = L.gates.get(from), gb = L.gates.get(to);
    const m = ga && gb ? scenicExtraMetres(L, ga.outNode, gb.inNode, v) : -1;
    return m < 0 ? -1 : legSeconds(from, to, cls) + m / (SPEED[cls] * SCENIC_PACE);
  };

  const whereOfStop = (chain: string | null) => {
    const w = L.whereOf(chain);
    return L.pools.has(w) ? w : "far";
  };

  const takeRaft = (where: string, a: number, b: number, foot: HullFootprint): number => {
    let list = rafts.get(where);
    if (!list) rafts.set(where, (list = []));
    for (const s of list) if (L.slots[s].loa! >= foot.loa && L.slots[s].beam! >= foot.beam && tl(s).isFree(a, b)) return s;
    const slot = addRaftSlot(L, where, list.length, foot.loa, foot.beam, raftFits);
    list.push(slot.index);
    return slot.index;
  };

  // ---- v3 conflict zones: exact, atomic interval reservations (see ZONE_PAD_S)
  const zones = L.zones ?? [];
  const zoned = !!L.v3 && zones.length > 0;
  const zoneTl = zones.map(() => new Timeline());
  const zoneLog: ZoneReservation[] = [];
  let zoneHolds = 0, zoneAvoided = 0, zoneConflicts = 0;
  const baseSlots = L.slots.length;
  const legPaths = outPaths ?? new Map<string, { path: PathRec; bad: boolean }>();
  const zoneTm = newLegTiming();
  const slotNearZone = new Uint8Array(baseSlots);
  if (zoned) {
    for (let s = 0; s < baseSlots; s++) {
      const sl = L.slots[s];
      let near = zones.some((zn) => inZone(zn, sl.x, sl.z, 24));
      if (!near && sl.approach?.length) near = polylineInZones(zones, sl.approach, 24);
      if (near) slotNearZone[s] = 1;
    }
  }
  const gateZoneCache = new Map<string, boolean>();
  const gateRouteNearZone = (fi: number, ti: number, cls: HullClass, foot: HullFootprint): boolean => {
    const key = `${fi}>${ti}|${cls}|${Math.round(foot.loa * 10)}|${Math.round(foot.beam * 10)}`;
    const hit = gateZoneCache.get(key);
    if (hit !== undefined) return hit;
    const g = L.graph;
    if (fi < 0 || ti < 0 || fi >= g.n || ti >= g.n) { gateZoneCache.set(key, true); return true; }
    const hull = profileFor(L, foot.loa, foot.beam, cls);
    const seq = routeNodesAvoiding(g, fi, ti, blockedHops(L, hull, false));
    if (!seq.length) { gateZoneCache.set(key, false); return false; }
    const pts: Array<[number, number]> = seq.map((idx) => [g.x[idx], g.z[idx]]);
    const res = polylineInZones(zones, pts, foot.loa / 2 + 16);
    gateZoneCache.set(key, res);
    return res;
  };
  const legPath = (from: number, to: number, cls: HullClass, loop: number, foot: HullFootprint) => {
    const k = pathKey(from, to, cls, loop, foot.loa, foot.beam);
    let r = legPaths.get(k);
    if (!r) legPaths.set(k, (r = buildPlanLegPath(L, baseSlots, from, to, cls, loop, foot.loa, foot.beam)));
    return r;
  };
  type Seg = { kind: number; a: number; e: number; slot: number; from: number; scenic: number };
  /**
   * The exact boat-local intervals the hull of leg `i` spends in each zone, as the sim will sail it
   * (sim.ensureLeg's early/late borrowing and legTiming's holds included).
   */
  const legWindows = (segs: Seg[], i: number, path: PathRec, loa: number, ranges: ReadonlyArray<{ zone: number; i0: number; i1: number }>, minD: number): Array<{ zone: number; a: number; b: number }> => {
    const nS = segs.length, sg = segs[i], pd = segs[(i - 1 + nS) % nS], nd = segs[(i + 1) % nS];
    const from = L.slots[sg.from], to = L.slots[sg.slot], D = sg.e - sg.a;
    const extra = Math.max(0, minD - D);
    const capE = 0.25 * (pd.e - pd.a), capL = 0.25 * (nd.e - nd.a);
    const late0 = Math.min(capL, extra / 2), early = Math.min(capE, extra - late0), late = Math.min(capL, extra - early);
    const legD = D + early + late;
    legTiming(path, legD, loa, zoneTm, from.heading, to.heading);
    const pre = zoneTm.tHold + zoneTm.tW0 + zoneTm.tTurn + (path.rev ? zoneTm.tAstern : 0);
    const t0 = sg.a - early;
    return ranges.map((r) => ({
      zone: r.zone,
      a: t0 + (r.i0 === 0 ? 0 : pre + forwardClock(zoneTm, path.q[r.i0])) - ZONE_PAD_S,
      b: t0 + (r.i1 === path.n - 1 ? legD : pre + forwardClock(zoneTm, path.q[r.i1])) + ZONE_PAD_S,
    }));
  };
  const windowsFree = (w: ReadonlyArray<{ zone: number; a: number; b: number }>, offset: number) => {
    for (let wi = 0; wi < w.length; wi++) if (!zoneTl[w[wi].zone].isFree(w[wi].a - offset, w[wi].b - offset)) return false;
    return true;
  };
  /** A dock window of this hull grows by [a, b) (boat-local): its slot and conflicting neighbours must be free then. */
  const dockGrows = (slot: number, a: number, b: number, offset: number, foot: HullFootprint, isHero: boolean): boolean => {
    if (b <= a) return true;
    const ga = a - offset, gb = b - offset;
    if (!tl(slot).isFree(ga, gb) || (titanBlocks[slot] && !titanBlocks[slot].isFree(ga, gb))) return false;
    const cf = isHero ? titanConf(slot, foot) : L.slots[slot].conflicts;
    for (let ci = 0; ci < cf.length; ci++) if (!tl(cf[ci]).isFree(ga, gb)) return false;
    // (a Titan reaches past her slot's class: another Titan's own footprint decides, as in findSlot)
    if (isHero) for (const tb of titanBookings.values()) if (!tb.tl.isFree(ga, gb) && slotsOverlap(L.slots[slot], foot, L.slots[tb.slot], tb.foot)) return false;
    return true;
  };
  type Windows = ReadonlyArray<{ zone: number; a: number; b: number }>;
  type Pending = { path: PathRec; ranges: ReadonlyArray<{ zone: number; i0: number; i1: number }>; minD: number; w: Windows };
  /** Reserves the zone windows of a circuit's legs, retiming them where they clash; true when any was retimed. */
  const reserveZones = (id: string, cls: HullClass, segs: Seg[], offset: number, foot: HullFootprint, isHero: boolean): boolean => {
    const nS = segs.length;
    // her windows stay pending until every leg is timed: retiming one leg moves the end of the leg before it
    const pending = new Map<number, Pending>(), clashing = new Map<number, Windows>();
    let retimed = false;
    const free = (w: Windows, seg: number): boolean => {
      if (!windowsFree(w, offset)) return false;
      for (const [other, p] of pending) if (other !== seg) for (const x of w) for (const y of p.w) if (x.zone === y.zone && cyclicOverlap(x.a, x.b, y.a, y.b)) return false;
      return true;
    };
    for (let i = 0; i < nS; i++) {
      const sg = segs[i];
      if (sg.kind !== SEG_LEG || sg.from < 0 || sg.slot < 0) continue;
      if (!sg.scenic && sg.from < baseSlots && sg.slot < baseSlots && !slotNearZone[sg.from] && !slotNearZone[sg.slot]
        && !gateRouteNearZone(L.slots[sg.from].outNode, L.slots[sg.slot].inNode, cls, foot)) continue;
      const leg = legPath(sg.from, sg.slot, cls, sg.scenic, foot);
      if (leg.bad) continue; // never sailed: the sim holds her clear (reservePlanHolds)
      const ranges = pathZoneRanges(zones, leg.path.pts, leg.path.n, foot.loa / 2 + 1);
      if (!ranges.length) continue;
      const minD = legTiming(leg.path, 1e9, foot.loa, zoneTm, L.slots[sg.from].heading, L.slots[sg.slot].heading).minD;
      let w = legWindows(segs, i, leg.path, foot.loa, ranges, minD);
      if (free(w, i)) { pending.set(i, { path: leg.path, ranges, minD, w }); continue; }
      const pd = segs[i - 1], nd = segs[(i + 1) % nS];
      let done = false;
      // retime: hold at the departure berth (+) or cast off early (-), so she waits outside every zone.
      // The cycle's last leg ends where the first dock begins (the seam): there only her departure moves,
      // and the leg itself takes the difference (stretched, or at most 40 % shorter).
      const wrap = i === nS - 1, D0 = sg.e - sg.a;
      if (pd && nd !== sg) {
        for (let k = 1; Math.ceil(k / 2) * ZONE_STEP_S <= ZONE_SHIFT_MAX_S; k++) {
          const dt = Math.ceil(k / 2) * ZONE_STEP_S * (k % 2 ? 1 : -1);
          const later = dt > 0;
          if (later ? (wrap ? D0 - dt < 0.6 * D0 : nd.e - nd.a - dt < MIN_ZONE_DOCK_S) : pd.e - pd.a + dt < MIN_ZONE_DOCK_S) continue;
          // the dock that grows keeps its berth for the extra time
          if (later ? !dockGrows(pd.slot, pd.e + RESERVE_OUT_S, pd.e + dt + RESERVE_OUT_S, offset, foot, isHero) : !wrap && !dockGrows(nd.slot, nd.a + dt - RESERVE_IN_S, nd.a - RESERVE_IN_S, offset, foot, isHero)) continue;
          pd.e += dt; sg.a += dt;
          if (!wrap) { sg.e += dt; nd.a += dt; }
          const w2 = legWindows(segs, i, leg.path, foot.loa, ranges, minD);
          // the leg into the departure berth borrows from that dock window, so its own zone times may move with it
          const prev = pending.get(i - 2), prevW = prev && legWindows(segs, i - 2, prev.path, foot.loa, prev.ranges, prev.minD);
          const kept = prev?.w;
          if (prev) prev.w = prevW!;
          if (free(w2, i) && (!prev || free(prevW!, i - 2))) {
            retimed = true;
            if (later) commitSlot(pd.slot, pd.e - dt + RESERVE_OUT_S - offset, pd.e + RESERVE_OUT_S - offset, foot, isHero);
            else if (!wrap) commitSlot(nd.slot, nd.a - RESERVE_IN_S - offset, nd.a - dt - RESERVE_IN_S - offset, foot, isHero);
            w = w2; done = true; zoneHolds++;
            break;
          }
          if (prev) prev.w = kept!;
          pd.e -= dt; sg.a -= dt;
          if (!wrap) { sg.e -= dt; nd.a -= dt; }
        }
      }
      if (!done && !sg.scenic) {
        // round every conflict zone instead (her window there is taken)
        const alt = legPath(sg.from, sg.slot, cls, ROUTE_AVOID_ZONES, foot);
        if (!alt.bad && !pathZoneRanges(zones, alt.path.pts, alt.path.n, foot.loa / 2 + 1).length) { sg.scenic = ROUTE_AVOID_ZONES; zoneAvoided++; continue; }
      }
      if (done) { pending.set(i, { path: leg.path, ranges, minD, w }); continue; }
      // nothing fits: logged, never reserved. The sim finds the clash and holds her in open water (saturatedHolds)
      zoneConflicts++;
      clashing.set(i, w);
    }
    for (let i = 0; i < nS; i++) {
      const p = pending.get(i), c = clashing.get(i);
      if (p) commitZones(id, i, p.w, offset, true);
      else if (c) commitZones(id, i, c, offset, false);
    }
    return retimed;
  };
  const commitZones = (id: string, seg: number, w: Windows, offset: number, reserve: boolean) => {
    for (const x of w) {
      if (reserve) zoneTl[x.zone].add(x.a - offset, x.b - offset);
      const a = (((x.a - offset) % CYCLE_S) + CYCLE_S) % CYCLE_S;
      zoneLog.push({ zone: zones[x.zone].id, boat: id, seg, a, b: a + (x.b - x.a) });
    }
  };

  /** First free slot for [a, b) at `where`, walking the class ladder from a hash-rotated start. */
  const findSlot = (where: string, cls: HullClass, a: number, b: number, seed: string, avoid: ReadonlyArray<[number, number, number]>, foot: HullFootprint, isHero: boolean): number => {
    const byCls = L.pools.get(where);
    if (!byCls) return -1;
    let blocked: Set<number> | null = null;
    for (let ai = 0; ai < avoid.length; ai++) {
      const av = avoid[ai];
      if (av[0] >= 0 && a < av[2] && av[1] < b) {
        if (!blocked) blocked = new Set<number>();
        blocked.add(av[0]);
      }
    }
    const classes = isHero && b - a < CYCLE_S && foot.loa > capacities.get(cls)!.loa ? LADDERS_REV[cls] : LADDERS[cls];
    for (let ki = 0; ki < classes.length; ki++) {
      const k = classes[ki];
      const capacity = capacities.get(k)!;
      if (!isHero && (capacity.loa < foot.loa || capacity.beam < foot.beam)) continue;
      const list = byCls.get(k);
      if (!list || list.length === 0) continue;
      const start = Math.floor(u01(seed + k) * list.length);
      for (let j = 0; j < list.length; j++) {
        const s = list[(start + j) % list.length];
        if (!tl(s).isFree(a, b)) continue;
        if (titanBlocks[s] && !titanBlocks[s].isFree(a, b)) continue;
        if (blocked && blocked.has(s)) continue;
        // a neighbour whose hull would overlap this one's is busy then: skip
        const cf = isHero ? titanConf(s, foot) : L.slots[s].conflicts;
        let cfBusy = false;
        for (let ci = 0; ci < cf.length; ci++) {
          const c = cf[ci];
          if (!tl(c).isFree(a, b) || (blocked && blocked.has(c))) { cfBusy = true; break; }
        }
        if (cfBusy) continue;
        if (isHero) {
          let titanOverlap = false;
          if (blocked) for (const av of blocked) if (slotsOverlap(L.slots[s], foot, L.slots[av], foot)) { titanOverlap = true; break; }
          if (!titanOverlap) for (const tb of titanBookings.values()) {
            if (!tb.tl.isFree(a, b) && slotsOverlap(L.slots[s], foot, L.slots[tb.slot], tb.foot)) { titanOverlap = true; break; }
          }
          if (titanOverlap) continue;
        }
        const key = `${s}>${foot.loa},${foot.beam}`;
        let fit = fits.get(key);
        if (fit === undefined) {
          const slot = L.slots[s], h = slot.heading;
          fit = hullClearance(L.hard, slot.x - Math.sin(h) * slot.swing, slot.z - Math.cos(h) * slot.swing, h, foot.loa, foot.beam, undefined, -0.15) >= -0.15;
          fits.set(key, fit);
        }
        if (!fit) continue;
        return s;
      }
    }
    return -1;
  };

  const ordered = model.boats.map((b, i) => ({ b, i })).sort((x, y) =>
    CLASS_ORDER.indexOf(x.b.hullClass) - CLASS_ORDER.indexOf(y.b.hullClass) || bySupply(x.b, y.b) || (x.b.id < y.b.id ? -1 : 1));

  const plans = new Map<string, BoatPlan>();
  const empty = (b: Boat, kind: BoatPlan["kind"]): BoatPlan => ({
    id: b.id, cls: b.hullClass, ...footprint(b, L), kind, period: CYCLE_S, offset: 0,
    segStart: new Float64Array(0), segEnd: new Float64Array(0), segKind: new Uint8Array(0), segSlot: new Int32Array(0), segFrom: new Int32Array(0), segLoop: new Uint8Array(0),
    staticSlot: -1, outing: false, dwell: new Map(), legSeconds: 0,
  });

  // 1. static hulls hold one slot for the whole cycle
  for (const { b } of ordered) {
    if (b.state === "wrecked" || isTokenizedFund(b)) { plans.set(b.id, empty(b, "none")); continue; }
    if (b.circuit.length !== 1) continue;
    const where = whereOfStop(b.circuit[0].chain);
    const foot = feet.get(b.id)!, isHero = heroes.has(b.id);
    let slot = findSlot(where, b.hullClass, 0, CYCLE_S, b.id, [], foot, isHero);
    if (slot < 0) { slot = takeRaft(where, 0, CYCLE_S, foot); overflow++; }
    commitSlot(slot, 0, CYCLE_S, foot, isHero);
    const p = empty(b, "static");
    p.staticSlot = slot;
    p.segStart = Float64Array.of(0); p.segEnd = Float64Array.of(CYCLE_S); p.segKind = Uint8Array.of(SEG_DOCK);
    p.segSlot = Int32Array.of(slot); p.segFrom = Int32Array.of(slot);
    p.dwell.set(where, CYCLE_S);
    plans.set(b.id, p);
  }

  // 2. circuit hulls: choose a phase offset whose arrivals/departures never contest a gate and whose
  //    every dock window finds a free berth; colour the windows.
  const gateBuckets = new Map<string, Uint8Array>();
  // the same per lane node (a harbour can have several gates): circuits fill it, outings consult it
  const nodeBuckets = new Map<number, Uint8Array>();
  const buckets = (where: string) => { let g = gateBuckets.get(where); if (!g) gateBuckets.set(where, (g = new Uint8Array(CYCLE_S / GATE_BUCKET_S))); return g; };
  const NB = CYCLE_S / GATE_BUCKET_S;
  const nodeB = (node: number) => { let g = nodeBuckets.get(node); if (!g) nodeBuckets.set(node, (g = new Uint8Array(NB))); return g; };
  const bucketOf = (g: number) => Math.floor((((g % CYCLE_S) + CYCLE_S) % CYCLE_S) / GATE_BUCKET_S) % NB;
  // departures per lane node: an outing leaves at least a bucket after/before any other departure from
  // her gate (two off together would sail out as twins, and a scenic leg sails the same loops)
  const outDep = new Map<number, Uint8Array>();
  const depB = (node: number) => { let d = outDep.get(node); if (!d) outDep.set(node, (d = new Uint8Array(NB))); return d; };

  // hulls under way per cycle minute, so phase offsets can spread the traffic evenly
  const uwMin = new Uint16Array(CYCLE_S / 60);
  let uwMax = 0;
  const overload = (offset: number, T: number, reps: number, legsLocal: Array<{ a: number; e: number }>): number => {
    if (uwMax < UNDER_WAY_SOFT_CAP) return 0;
    let over = 0;
    for (let r = 0; r < reps; r++) for (let li = 0; li < legsLocal.length; li++) {
      const lg = legsLocal[li];
      for (let t = lg.a; t < lg.e; t += 60) {
        const m = Math.floor((((r * T + t - offset) % CYCLE_S) + CYCLE_S) % CYCLE_S / 60);
        if (uwMin[m] >= UNDER_WAY_SOFT_CAP) over++;
      }
    }
    return over;
  };
  let expUnderWay = 0, expDock = 0, nCircuit = 0, nStatic = 0;
  const periods: Record<string, number> = {};
  for (const { b } of ordered) {
    if (plans.has(b.id)) { if (plans.get(b.id)!.kind === "static") nStatic++; continue; }
    const stops = b.circuit.map((s) => ({ where: whereOfStop(s.chain), share: s.share }));
    // merge stops that fold onto the same where (e.g. two un-piered chains)
    const merged: Array<{ where: string; share: number }> = [];
    for (const s of stops) { const m = merged.find((x) => x.where === s.where); if (m) m.share += s.share; else merged.push({ ...s }); }
    if (merged.length === 1) { // degenerate circuit → static
      const where = merged[0].where;
      const foot = feet.get(b.id)!, isHero = heroes.has(b.id);
      let slot = findSlot(where, b.hullClass, 0, CYCLE_S, b.id, [], foot, isHero);
      if (slot < 0) { slot = takeRaft(where, 0, CYCLE_S, foot); overflow++; }
      commitSlot(slot, 0, CYCLE_S, foot, isHero);
      const p = empty(b, "static");
      p.staticSlot = slot;
      p.segStart = Float64Array.of(0); p.segEnd = Float64Array.of(CYCLE_S); p.segKind = Uint8Array.of(SEG_DOCK);
      p.segSlot = Int32Array.of(slot); p.segFrom = Int32Array.of(slot); p.dwell.set(where, CYCLE_S);
      plans.set(b.id, p); nStatic++;
      continue;
    }
    // sail the stops in the order that makes the shortest round (one-way lanes make it asymmetric);
    // the largest stop stays first so the order is stable
    if (merged.length > 2) {
      const rest = merged.slice(1);
      let bestOrder = rest, bestSail = Infinity;
      for (const perm of permutations(rest)) {
        const seq = [merged[0], ...perm];
        let t = 0;
        for (let i = 0; i < seq.length; i++) t += legSeconds(seq[i].where, seq[(i + 1) % seq.length].where, b.hullClass);
        if (t < bestSail - 1e-6) { bestSail = t; bestOrder = perm; }
      }
      merged.splice(1, merged.length - 1, ...bestOrder);
    }
    const n = merged.length;
    const legs = merged.map((s, i) => legSeconds(s.where, merged[(i + 1) % n].where, b.hullClass));
    let sail = legs.reduce((a, v) => a + v, 0);
    const T = snapPeriod(Math.max(PERIOD_MIN[b.hullClass] * 60, sail / MAX_SAIL_FRAC));
    // scenic legs, first out of the stop she lies at longest, while the period has room for them
    const scenic = new Uint8Array(n);
    // (v3 conflict zones: a scenic loop is never reserved through them, so circuits keep to the plain legs)
    if (!zoned && SCENIC_CLASSES.has(b.hullClass) && u01(b.id + "#scenic") < SCENIC_SHARE) {
      const v = Math.floor(u01(b.id + "#scenic-v") * OFFSHORE_VARIANTS);
      const order = merged.map((_, i) => i).sort((x, y) => merged[y].share - merged[x].share || x - y);
      for (const i of order) {
        const sc = scenicSeconds(merged[i].where, merged[(i + 1) % n].where, b.hullClass, v);
        if (sc > legs[i] && sail + sc - legs[i] <= SCENIC_SAIL_FRAC * T) { sail += sc - legs[i]; legs[i] = sc; scenic[i] = v + 1; }
      }
    }
    const dockTotal = T - sail;
    const dwell = merged.map((s) => s.share * dockTotal);
    const reps = CYCLE_S / T;
    // boat-local segment times for one period
    const local: Array<{ kind: number; stop: number; a: number; e: number }> = [];
    let u = 0;
    for (let i = 0; i < n; i++) {
      local.push({ kind: SEG_DOCK, stop: i, a: u, e: u + dwell[i] }); u += dwell[i];
      local.push({ kind: SEG_LEG, stop: i, a: u, e: u + legs[i] }); u += legs[i];
    }
    const base = u01(b.id + "#phase") * T;
    const legsLocal = local.filter((x) => x.kind === SEG_LEG);
    const docksLocal = local.filter((x) => x.kind === SEG_DOCK);
    const stopBuckets = merged.map((m) => buckets(m.where));
    const foot = feet.get(b.id)!, isHero = heroes.has(b.id);
    let best: { offset: number; slots: number[]; score: number } | null = null;
    for (let k = 0; k < OFFSET_TRIES; k++) {
      const offset = (base + k * (T / OFFSET_TRIES) + (k ? u01(b.id + "#j" + k) * 7 : 0)) % T;
      // contested gates: arrivals/departures closer than a bucket to another hull's at that harbour
      let gateBad = 0;
      for (let r = 0; r < reps; r++) for (let di = 0; di < docksLocal.length; di++) {
        const sgm = docksLocal[di], bk = stopBuckets[sgm.stop];
        const ia = bucketOf(r * T + sgm.a - offset);
        if (bk[ia] !== 0 || bk[(ia + 1) % NB] !== 0 || bk[(ia + NB - 1) % NB] !== 0) gateBad++;
        const ie = bucketOf(r * T + sgm.e - offset);
        if (bk[ie] !== 0 || bk[(ie + 1) % NB] !== 0 || bk[(ie + NB - 1) % NB] !== 0) gateBad++;
      }
      const over = overload(offset, T, reps, legsLocal);
      if (best && gateBad + over * 0.25 >= best.score) continue;
      const chosen: number[] = [];
      const avoid: Array<[number, number, number]> = [];
      let fails = 0;
      for (let r = 0; r < reps; r++) for (let di = 0; di < docksLocal.length; di++) {
        const sgm = docksLocal[di];
        const w = merged[sgm.stop].where;
        const a = r * T + sgm.a - offset - RESERVE_IN_S, e = r * T + sgm.e - offset + RESERVE_OUT_S;
        const s = findSlot(w, b.hullClass, a, e, `${b.id}#${r}#${sgm.stop}`, avoid, foot, isHero);
        if (s < 0) fails++;
        chosen.push(s);
        avoid.push([s, a, e]);
      }
      // an overflowed window costs far more than a shared gate bucket
      const score = fails * 100 + gateBad + over * 0.25;
      if (!best || score < best.score) best = { offset, slots: chosen, score };
      if (score === 0) break;
    }
    const { offset } = best!;
    const slots = best!.slots;
    // commit: reservations, gate events, overflow rafts
    let si = 0;
    const segs: Array<{ kind: number; a: number; e: number; slot: number; from: number; scenic: number }> = [];
    for (let r = 0; r < reps; r++) for (const sgm of local) {
      if (sgm.kind !== SEG_DOCK) { segs.push({ kind: SEG_LEG, a: r * T + sgm.a, e: r * T + sgm.e, slot: -1, from: -1, scenic: scenic[sgm.stop] }); continue; }
      const w = merged[sgm.stop].where;
      const a = r * T + sgm.a - offset - RESERVE_IN_S, e = r * T + sgm.e - offset + RESERVE_OUT_S;
      let s = slots[si++];
      if (s < 0) { s = takeRaft(w, a, e, foot); overflow++; }
      commitSlot(s, a, e, foot, isHero);
      buckets(w)[bucketOf(r * T + sgm.a - offset)] = 1;
      buckets(w)[bucketOf(r * T + sgm.e - offset)] = 1;
      if (L.slots[s].inNode >= 0) nodeB(L.slots[s].inNode)[bucketOf(r * T + sgm.a - offset)]++;
      if (L.slots[s].outNode >= 0) { nodeB(L.slots[s].outNode)[bucketOf(r * T + sgm.e - offset)]++; depB(L.slots[s].outNode)[bucketOf(r * T + sgm.e - offset)]++; }
      segs.push({ kind: SEG_DOCK, a: r * T + sgm.a, e: r * T + sgm.e, slot: s, from: s, scenic: 0 });
    }
    for (let r = 0; r < reps; r++) for (const lg of legsLocal) for (let t = lg.a; t < lg.e; t += 60) {
      const mi = Math.floor((((r * T + t - offset) % CYCLE_S) + CYCLE_S) % CYCLE_S / 60);
      const nv = ++uwMin[mi];
      if (nv > uwMax) uwMax = nv;
    }
    for (let i = 0; i < segs.length; i++) {
      if (segs[i].kind !== SEG_LEG) continue;
      segs[i].from = segs[i - 1].slot;
      segs[i].slot = segs[(i + 1) % segs.length].slot;
    }
    const retimed = zoned && reserveZones(b.id, b.hullClass, segs, offset, foot, isHero);
    const p = empty(b, "circuit");
    p.period = T; p.offset = offset; p.legSeconds = sail;
    p.segStart = Float64Array.from(segs, (s) => s.a);
    p.segEnd = Float64Array.from(segs, (s) => s.e);
    p.segKind = Uint8Array.from(segs, (s) => s.kind);
    p.segSlot = Int32Array.from(segs, (s) => s.slot);
    p.segFrom = Int32Array.from(segs, (s) => s.from);
    p.segLoop = Uint8Array.from(segs, (s) => s.scenic);
    // (dock seconds as retimed for the zones, if they were)
    merged.forEach((s, i) => p.dwell.set(s.where, retimed ? segs.reduce((sum, g, k) => (g.kind === SEG_DOCK && k % (2 * n) === 2 * i ? sum + g.e - g.a : sum), 0) / reps : dwell[i]));
    plans.set(b.id, p);
    nCircuit++;
    expUnderWay += sail / T;
    expDock += n / (T / 60);
    periods[b.hullClass] = Math.max(periods[b.hullClass] ?? 0, T / 60);
  }

  // 3. harbour outings (D22, decorative): a single-chain hull casts off, sails a loop and comes back to
  //    the berth she holds all cycle (no reservation to make). Phase offsets keep departures and
  //    arrivals at one gate apart and spread the outings over the cycle.
  let nOuting = 0, expOuting = 0, owMax = 0;
  const owMin = new Uint16Array(CYCLE_S / 60);
  const trackMin = new Map<unknown, Uint16Array>();
  const trackMax = new Map<unknown, number>();
  // the plan's overflow rafts lie off the gates in open water: a track whose loops run through them is not sailed
  const raftSlots = L.slots.filter((sl) => sl.kind === "raft");
  const raftFree = new Map<unknown, boolean>();
  // (an outing keeps a bucket clear of other events at a basin's gate, hulls ~60 m apart in its
  // fairway; a mooring field's or the Far Ports' lane node lies in open water and takes two)
  for (const { b } of ordered) {
    const p = plans.get(b.id)!;
    if (p.kind !== "static" || p.staticSlot < 0) continue;
    const slot = L.slots[p.staticSlot];
    if (slot.kind === "raft" || u01(b.id + "#outing") >= OUTING_SHARE) continue;
    const where = slot.where, outN = slot.outNode, inN = slot.inNode, cap = slot.kind === "berth" ? 1 : 2;
    const outNb = outN >= 0 ? nodeB(outN) : null, outDb = outN >= 0 ? depB(outN) : null, inNb = inN >= 0 ? nodeB(inN) : null;
    const owHasFull = owMax >= OUTING_SOFT_CAP;
    // her gate's tracks, the least sailed first: hulls out on one track at once, about one per
    // TRACK_SPACING metres of the water it covers
    const tracks = outingVariants(L, p.staticSlot).filter((v) => {
      const tr = outingTrack(L, p.staticSlot, v)!;
      let ok = raftFree.get(tr.track);
      // (v3: an outing is never reserved through a conflict zone or under a bridge deck)
      if (ok == null) raftFree.set(tr.track, (ok = trackClearOf(tr.track, raftSlots, RAFT_CLEAR) && !(L.v3 && ((L.zones?.length && polylineInZones(L.zones, tr.track, L.loa.large / 2)) || (L.bridges?.length && polylineUnderBridges(L.bridges, tr.track, L.loa.large / 2))))));
      return ok;
    }).map((v) => {
      const tr = outingTrack(L, p.staticSlot, v)!;
      let on = trackMin.get(tr.track);
      if (!on) trackMin.set(tr.track, (on = new Uint16Array(CYCLE_S / 60)));
      let load = 0;
      for (let k = 0; k < on.length; k++) load += on[k];
      const full = Math.max(2, Math.floor(tr.metres / TRACK_SPACING));
      return { v, track: tr.track, on, full, load: load / full };
    }).sort((a, b) => a.load - b.load || a.v - b.v);
    // a gate takes one event (out or home, circuit or outing) at a time: when most of her outings would
    // contest one whatever the phase, she goes out less often (a busy gate's later hulls take longer
    // periods) or on another track, and failing that stays in (a busy basin's fairway never fills up)
    // (the outings are spread over the cycle too: each rep's share of minutes already at the soft cap)
    let pick: { v: number; track: unknown; on: Uint16Array; T: number; D: number; offset: number } | null = null;
    const phaseHash = u01(b.id + "#outing-phase");
    for (const tk of tracks) {
      const m = outingMetres(L, p.staticSlot, b.hullClass, tk.v);
      if (m < 0) continue;
      const D = Math.round(m / SPEED[b.hullClass] + MANOEUVRE_S * Math.sqrt(L.loa[b.hullClass] / L.loa.medium) + 20);
      const stepGate = 60 / D, tkOn = tk.on, tkFull = tk.full;
      const scanMins = owHasFull || (trackMax.get(tk.track) ?? 0) >= tkFull;
      // (a basin's fairway is shared with the circuits that berth there: its hulls go out less often)
      const T0 = snapPeriod(Math.max(OUTING_PERIOD_MIN[b.hullClass] * 60 * (slot.kind === "berth" ? OUTING_BERTH_FACTOR : 1), D / OUTING_MAX_FRAC));
      for (let pi = ALLOWED_PERIODS_MIN.indexOf(T0 / 60), tries = 0; pi >= 0 && pi < ALLOWED_PERIODS_MIN.length && tries < OUTING_PERIOD_TRIES; pi++, tries++) {
        const T = ALLOWED_PERIODS_MIN[pi] * 60, dock = T - D, reps = CYCLE_S / T;
        const base = phaseHash * T;
        let bestOffset = base, bestScore = Infinity, bestGate = Infinity;
        for (let k = 0; k < OUTING_OFFSET_TRIES && bestScore > 0; k++) {
          const offset = (base + (k * T) / OUTING_OFFSET_TRIES) % T;
          let gate = 0, over = 0;
          for (let r = 0; r < reps && gate + (over * 60) / D < bestScore; r++) {
            const dep = r * T + dock - offset, arr = r * T + T - offset;
            if (outNb) {
              const di = bucketOf(dep);
              if (outNb[di] >= cap || outDb![di] !== 0 || outDb![(di + 1) % NB] !== 0 || outDb![(di + NB - 1) % NB] !== 0) gate += 1;
            }
            if (inNb && inNb[bucketOf(arr)] >= cap) gate += 1;
            if (scanMins) {
              for (let t = dep; t < arr; t += 60) {
                const mi = Math.floor((((t % CYCLE_S) + CYCLE_S) % CYCLE_S) / 60);
                if (owMin[mi] >= OUTING_SOFT_CAP) over++;
                // a full track counts as a contested gate, by the share of the outing spent on it
                if (tkOn[mi] >= tkFull) gate += stepGate;
              }
            }
          }
          const score = gate + (over * 60) / D;
          if (score < bestScore) { bestOffset = offset; bestScore = score; bestGate = gate; }
        }
        if (bestGate <= reps * OUTING_CONTEST + 0.5) { pick = { v: tk.v, track: tk.track, on: tk.on, T, D, offset: bestOffset }; break; }
      }
      if (pick) break;
    }
    if (!pick) continue;
    const { T, D, offset } = pick, dock = T - D, reps = CYCLE_S / T;
    const segs: Array<{ kind: number; a: number; e: number }> = [];
    let curTkMax = trackMax.get(pick.track) ?? 0;
    for (let r = 0; r < reps; r++) {
      segs.push({ kind: SEG_DOCK, a: r * T, e: r * T + dock }, { kind: SEG_LEG, a: r * T + dock, e: (r + 1) * T });
      const dep = r * T + dock - offset, arr = r * T + T - offset;
      if (outNb) { outNb[bucketOf(dep)]++; outDb![bucketOf(dep)]++; }
      if (inNb) inNb[bucketOf(arr)]++;
      for (let t = dep; t < arr; t += 60) {
        const mi = Math.floor((((t % CYCLE_S) + CYCLE_S) % CYCLE_S) / 60);
        const no = ++owMin[mi]; if (no > owMax) owMax = no;
        const nt = ++pick.on[mi]; if (nt > curTkMax) curTkMax = nt;
      }
    }
    trackMax.set(pick.track, curTkMax);
    p.outing = true; p.period = T; p.offset = offset; p.legSeconds = D;
    p.segStart = Float64Array.from(segs, (q) => q.a);
    p.segEnd = Float64Array.from(segs, (q) => q.e);
    p.segKind = Uint8Array.from(segs, (q) => q.kind);
    p.segSlot = new Int32Array(segs.length).fill(p.staticSlot);
    p.segFrom = new Int32Array(segs.length).fill(p.staticSlot);
    p.segLoop = Uint8Array.from(segs, (q) => (q.kind === SEG_LEG ? pick.v + 1 : 0));
    p.dwell.set(where, dock * reps);
    nOuting++;
    expOuting += D / T;
    expDock += 1 / (T / 60);
  }

  const boats = model.boats.map((b) => plans.get(b.id)!);
  const stats: PlanStats = { circuitBoats: nCircuit, staticBoats: nStatic, outingBoats: nOuting, expectedOutings: expOuting, expectedUnderWay: expUnderWay + expOuting, expectedDockingsPerMin: expDock, overflow, periodsMin: periods };
  if (!zoned) return { key: model.planKey, boats, byId: plans, stats, legSeconds, laneMetres };
  stats.zoneHolds = zoneHolds; stats.zoneAvoided = zoneAvoided; stats.zoneConflicts = zoneConflicts;
  return { key: model.planKey, boats, byId: plans, stats, zones: zoneLog, legSeconds, laneMetres };
}

/** Representative slot of a harbour: the median-approach medium berth (else any class). */
function repSlot(L: SimLayout, where: string): number {
  const byCls = L.pools.get(where);
  const list = (byCls?.get("medium")?.length ? byCls.get("medium")! : [...(byCls?.values() ?? [])].flat()).filter((i) => L.slots[i].kind !== "raft");
  if (!list.length) return -1;
  const len = (i: number) => { const a = L.slots[i].approach; let t = 0; for (let k = 1; k < a.length; k++) t += hypot(a[k][0] - a[k - 1][0], a[k][1] - a[k - 1][1]); return t; };
  const sorted = [...list].sort((x, y) => len(x) - len(y) || (L.slots[x].id < L.slots[y].id ? -1 : 1));
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Leg time from a real representative path (median-approach slot each end), so the plan's legs
 * already include detours, slow turns and the faster open-water stretches. Cached per layout.
 */
function representativeLeg(L: SimLayout, from: string, to: string): { travel: number; manoeuvre: number } | null {
  let reps = REP_LEGS.get(L);
  if (!reps) REP_LEGS.set(L, (reps = new Map()));
  const key = from + ">" + to;
  if (reps.has(key)) return reps.get(key)!;
  const a = repSlot(L, from), b = repSlot(L, to);
  let v: { travel: number; manoeuvre: number } | null = null;
  if (a >= 0 && b >= 0) {
    const path = buildLegPath(L, a, b, "medium");
    const tm = legTiming(path, 1e9, L.loa.medium, TIMING, L.slots[a].heading, L.slots[b].heading);
    v = { travel: tm.lf, manoeuvre: tm.tW0 + tm.tW1 + tm.tAstern + tm.tTurn };
  }
  reps.set(key, v);
  return v;
}

/** Build every harbour-to-harbour representative leg now, on this thread (boot uses sim/warm-legs instead). */
export function warmLegTimes(L: SimLayout): void { legTimes(L); }

export type RepLeg = { travel: number; manoeuvre: number } | null;

/**
 * The harbour-to-harbour representative legs as plain data, built now: share w of n (round-robin), so n
 * workers can each warm their own copy of the layout off the main thread (seedLegTimes adopts them).
 */
export function legTimes(L: SimLayout, w = 0, n = 1): Array<[string, RepLeg]> {
  const wheres = [...L.pools.keys()], out: Array<[string, RepLeg]> = [];
  let k = 0;
  for (const a of wheres) for (const b of wheres) if (a !== b && k++ % n === w) out.push([a + ">" + b, representativeLeg(L, a, b)]);
  return out;
}

/** Adopt leg times built on an identical layout elsewhere (a worker); keys already built here are kept. */
export function seedLegTimes(L: SimLayout, entries: ReadonlyArray<[string, RepLeg]>): void {
  let reps = REP_LEGS.get(L);
  if (!reps) REP_LEGS.set(L, (reps = new Map()));
  for (const [k, v] of entries) if (!reps.has(k)) reps.set(k, v);
}

/** Segment index containing boat-local time u (binary search). */
export function findSegment(p: BoatPlan, u: number): number {
  let lo = 0, hi = p.segStart.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (p.segStart[mid] <= u) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function boatLocalTime(p: BoatPlan, tSec: number): number {
  const g = ((tSec % CYCLE_S) + CYCLE_S) % CYCLE_S;
  return (g + p.offset) % CYCLE_S;
}
