import type { HullClass } from "../layout/types";
import { addRaftSlot, AnchorageUnavailable, profileFor, type SimLayout, type Slot } from "./layout-graph";
import { pathUnderBridges, pathZoneRanges, polylineUnderBridges } from "./bridges";
import { domainDistance } from "./archipelago";
import { clearance, hullClearance } from "./obstacles";
import { buildOutingPath, buildScenicPath, scenicClearOf } from "./outings";
import type { PathRec } from "./path";
import { boatLocalTime, findSegment, CYCLE_S, RAFT_CLEAR, SEG_DOCK, type BoatPlan, type PlanData } from "./plan-core";
import { buildLegPath } from "./routes";

export const PREFETCH_S = 240;
/**
 * v3: plan.segLoop flag for a plain leg the planner routed round every conflict zone (its reserved
 * window there was taken). Never set on a loop (scenic/outing) leg.
 */
export const ROUTE_AVOID_ZONES = 0x80;
/** Endpoint/class/loop identity, with the rendered length and beam when owned by a boat. */
export function pathKey(fromSlot: number, toSlot: number, cls: HullClass, loop: number, loa?: number, beam?: number): string {
  return fromSlot + ">" + toSlot + ">" + cls + (loop ? ">s" + loop : "") + (loa === undefined ? "" : `>h${loa},${beam}`);
}

/** A plan leg to build: from slot, to slot, hull class, loop (plan.segLoop). */
export type PathRequest = [number, number, HullClass, number, number?, number?];

export interface PreparedPlan {
  plan: PlanData;
  rafts: Slot[];
  paths: Array<[string, PathRec, boolean]>;
  holds?: Array<[string, Slot]>;
}

/** A rejected circuit outlives its berth window: reserve exclusive water, never its old berth. */
export function reservePlanHolds(L: SimLayout, plans: Iterable<BoatPlan>, paths: ReadonlyArray<[string, PathRec, boolean]>): Array<[string, Slot]> {
  const bad = new Set(paths.filter(([, , bad]) => bad).map(([key]) => key));
  if (!bad.size) return [];
  const holds: Array<[string, Slot]> = [], fits = new Map<string, boolean>();
  for (const p of plans) {
    if (p.kind !== "circuit" || p.outing) continue;
    const seg = p.segKind.findIndex((kind, i) => kind !== SEG_DOCK && bad.has(pathKey(p.segFrom[i], p.segSlot[i], p.cls, p.segLoop[i], p.loa, p.beam)));
    if (seg < 0) continue;
    const id = `hold/${p.id}`;
    let slot = L.slots.find((s) => s.id === id);
    if (!slot) {
      try { slot = addRaftSlot(L, L.slots[p.segFrom[seg]].where, L.slots.length, p.loa, p.beam, fits); }
      // With no reachable water, retain the existing last-safe-pose fallback.
      catch (error) { if (error instanceof AnchorageUnavailable) continue; throw error; }
      slot.id = id;
    }
    holds.push([p.id, slot]);
  }
  return holds;
}

/** Transfer each owned path buffer once; the live coast/layout are never part of a reply. */
export function pathBuffers(paths: PreparedPlan["paths"]): Set<ArrayBufferLike> {
  const buffers = new Set<ArrayBufferLike>();
  for (const [, p] of paths) for (const a of [p.pts, p.hdg, p.vrel, p.q, p.sOfQ, p.w0, p.w1, p.rev?.pts, p.rev?.hdg]) if (a) buffers.add(a.buffer);
  return buffers;
}

/**
 * The whole hull stays clear of land and decks all along a path (and its astern prefix). v3: the
 * route exists for her at all, and wherever she reaches under a bridge deck she is beneath a span that
 * clears her measured air draft across her corridor (checked on the final, smoothed path).
 */
export function pathClear(L: SimLayout, p: PathRec, loa: number, beam: number): boolean {
  if (L.v3) {
    if (p.unreachable) return false;
    if (L.bridges?.length) {
      const hull = profileFor(L, loa, beam), sea = L.seaLevel ?? 0;
      if (!pathUnderBridges(L.bridges, p.pts, p.n, hull, sea, p.hdg).ok) return false;
      if (p.rev && !pathUnderBridges(L.bridges, p.rev.pts, p.rev.n, hull, sea, undefined).ok) return false;
    }
  }
  const field = L.field, dom = field?.domain, hard = L.hard, safeR = loa / 2 + 4;
  const hcFn = hullClearance;
  // the coarse field reads open water past its raster, so past the navigable domain only `hard` can clear her
  const openWater = (x: number, z: number) => !!field && !(dom && domainDistance(dom, x, z) < safeR) && clearance(field, x, z) > safeR;
  const checkPart = (part: { pts: Float32Array; hdg: Float32Array; n: number; ds: number }, reverse: number): boolean => {
    const pts = part.pts, hdg = part.hdg, steps = Math.max(1, Math.ceil(part.ds));
    for (let k = 0; k < part.n; k++) {
      const prev = k > 0 ? k - 1 : 0;
      const x0 = pts[prev * 2], z0 = pts[prev * 2 + 1];
      const dx = pts[k * 2] - x0, dz = pts[k * 2 + 1] - z0;
      let hReady = false, h0 = 0, dh = 0;
      for (let j = 1; j <= steps; j++) {
        const u = j / steps;
        const x = x0 + dx * u, z = z0 + dz * u;
        if (openWater(x, z)) continue;
        if (!hReady) { h0 = hdg[prev]; dh = Math.atan2(Math.sin(hdg[k] - h0), Math.cos(hdg[k] - h0)); hReady = true; }
        if (hcFn(hard, x, z, h0 + dh * u + reverse, loa, beam, undefined, -0.15) < -0.15) return false;
      }
    }
    return true;
  };
  if (!checkPart(p, 0)) return false;
  if (p.rev && !checkPart(p.rev, Math.PI)) return false;
  const checkWarp = (wx: number, wz: number, wdx: number, wdz: number, wh: number): boolean => {
    const steps = Math.max(1, Math.ceil(Math.hypot(wdx, wdz)));
    for (let k = 0; k <= steps; k++) {
      const x = wx + wdx * k / steps, z = wz + wdz * k / steps;
      if (!openWater(x, z) && hcFn(hard, x, z, wh, loa, beam, undefined, -0.15) < -0.15) return false;
    }
    return true;
  };
  if (p.w0 && !checkWarp(p.w0[0], p.w0[1], p.w0[2], p.w0[3], p.w0[4])) return false;
  if (p.w1 && !checkWarp(p.pts[(p.n - 1) * 2], p.pts[(p.n - 1) * 2 + 1], p.w1[0], p.w1[1], p.w1[2])) return false;
  return true;
}

/**
 * The path of a plan leg on layout L, whose slots past `baseSlots` are the plan's rafts. `loop`: 0, or 1 +
 * the loop variant the leg sails (plan.segLoop: an outing's loop, or a scenic leg's offshore loop). `bad`:
 * any route whose hull would touch land or a deck after repair is rejected. A pure function of (layout, rafts, leg): sim/warm-legs workers build the same.
 */
export function buildPlanLegPath(L: SimLayout, baseSlots: number, fromSlot: number, toSlot: number, cls: HullClass, loop: number, loa = L.loa[cls], beam = L.beam[cls]): { path: PathRec; bad: boolean } {
  // v3: a plain leg the planner sent round the conflict zones
  const avoidZones = !!L.v3 && (loop & ROUTE_AVOID_ZONES) !== 0;
  if (avoidZones) loop &= ~ROUTE_AVOID_ZONES;
  // from a slot back to itself: a harbour outing's loop
  const out = fromSlot === toSlot && loop ? buildOutingPath(L, fromSlot, cls, loop - 1, loa, beam) : null;
  // a scenic leg by the departure gate's offshore loop (one that would touch land or a deck sails the plain leg)
  // (nor one whose loop runs through the plan's overflow rafts)
  const scenic = loop > 0 && fromSlot !== toSlot && scenicClearOf(L, fromSlot, toSlot, loop - 1, L.slots.slice(baseSlots).filter((s) => s.kind === "raft"), RAFT_CLEAR);
  let sc = scenic ? buildScenicPath(L, fromSlot, toSlot, cls, loop - 1, loa, beam) : null;
  if (sc && (!pathClear(L, sc, loa, beam) || unreservedCrossing(L, sc, loa))) sc = null;
  const path = out ?? sc ?? buildLegPath(L, fromSlot, toSlot, cls, loa, beam, avoidZones);
  path.setFrom = sailSetAt(L.slots[fromSlot]); path.setTo = sailSetAt(L.slots[toSlot]);
  // v3: an outing's loop is never reserved through a conflict zone or under a bridge: it is not sailed
  return { path, bad: !pathClear(L, path, loa, beam) || (!!out && unreservedCrossing(L, out, loa)) || (avoidZones && unreservedCrossing(L, path, loa)) };
}

/**
 * v3: a loop (scenic/outing) leg or a zone-avoiding leg is not in the planner's conflict reservations, so
 * it may neither enter a conflict zone nor pass under a bridge deck.
 */
export function unreservedCrossing(L: SimLayout, p: PathRec, loa: number): boolean {
  if (!L.v3) return false;
  if (L.zones?.length && pathZoneRanges(L.zones, p.pts, p.n, loa / 2).length) return true;
  if (L.bridges?.length) {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < p.n; i += 2) pts.push([p.pts[i * 2], p.pts[i * 2 + 1]]);
    pts.push([p.pts[(p.n - 1) * 2], p.pts[(p.n - 1) * 2 + 1]]);
    if (polylineUnderBridges(L.bridges, pts, loa / 2)) return true;
  }
  return false;
}

/** Sails are furled only when docked (berth, pontoon): at a swinging mooring or in a raft she lies with them set. */
export function sailSetAt(s: Slot | undefined): boolean {
  return s?.mode === "swing" || s?.mode === "raft";
}

/** Canonical request selection, shared by playback and the allocation-only worker. */
export function planPathRequests(plans: Iterable<BoatPlan>, nowMs: number, hasPath: (key: string) => boolean): { now: PathRequest[]; soon: PathRequest[] } {
  const t = nowMs / 1000, now = new Map<string, PathRequest>(), soon = new Map<string, PathRequest>();
  const want = (m: Map<string, PathRequest>, plan: BoatPlan, seg: number) => {
    const k = pathKey(plan.segFrom[seg], plan.segSlot[seg], plan.cls, plan.segLoop[seg], plan.loa, plan.beam);
    if (!hasPath(k) && !now.has(k)) m.set(k, [plan.segFrom[seg], plan.segSlot[seg], plan.cls, plan.segLoop[seg], plan.loa, plan.beam]);
  };
  for (const plan of plans) {
    if (plan.kind === "none" || (plan.kind === "static" && !plan.outing)) continue;
    const nSeg = plan.segStart.length, u = boatLocalTime(plan, t), c = findSegment(plan, u);
    // Pin and fetch the next leg even while she is still sailing the current one.
    for (let k = 1; k < nSeg; k++) {
      const next = (c + k) % nSeg;
      if (plan.segKind[next] !== SEG_DOCK) {
        const until = (plan.segStart[next] - u + CYCLE_S) % CYCLE_S;
        const dock = (next - 1 + nSeg) % nSeg, cap = 0.25 * (plan.segEnd[dock] - plan.segStart[dock]);
        if (until < cap + PREFETCH_S) want(soon, plan, next);
        break;
      }
    }
    if (plan.segKind[c] !== SEG_DOCK) { want(now, plan, c); continue; }
    if (nSeg < 2) continue;
    const into = u - plan.segStart[c], toEnd = plan.segEnd[c] - u, cap = 0.25 * (plan.segEnd[c] - plan.segStart[c]);
    if (into < cap) want(now, plan, (c - 1 + nSeg) % nSeg);
    else if (toEnd < cap) want(now, plan, (c + 1) % nSeg);
    if (toEnd < cap + PREFETCH_S) want(soon, plan, (c + 1) % nSeg);
  }
  for (const k of now.keys()) soon.delete(k);
  return { now: [...now.values()], soon: [...soon.values()] };
}
