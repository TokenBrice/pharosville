/**
 * The sailing plan's timetable vocabulary: its scalar constants, plain-data shapes and pure clock lookups. A leaf both
 * the planner (plan.ts) and the plan's leg paths (plan-paths.ts) read, so neither imports the other for them.
 */
import type { HullClass } from "../layout/types";
import { LOA } from "../model/classify";
import { cruiseSpeed, type LegTiming } from "./path";

export const CYCLE_S = 6 * 3600;
/** Harbour cruising speed by class (m/s; ×OPEN_WATER_MAX offshore): ~3 m/s for a 13 m hull, ∝ √LOA. */
export const SPEED: Record<HullClass, number> = { flagship: cruiseSpeed(LOA.flagship), large: cruiseSpeed(LOA.large), medium: cruiseSpeed(LOA.medium), small: cruiseSpeed(LOA.small), boat: cruiseSpeed(LOA.boat), skiff: cruiseSpeed(LOA.skiff) };
/** Unberthing (astern + pivot) and berthing, on top of the lane distance. */
export const MANOEUVRE_S = 55;
/** An outing track's loops keep this far (m) from the plan's rafts (a large hull rafted, plus water). */
export const RAFT_CLEAR = 16;
/** A hull's conflict-zone reservation is padded this long either side (plan.ts reserveZones). */
export const ZONE_PAD_S = 8;

export const SEG_DOCK = 0, SEG_LEG = 1;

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

export type RepLeg = { travel: number; manoeuvre: number } | null;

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
