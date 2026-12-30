import { describe, expect, it } from "vitest";
import { buildHarbourModel } from "../model/build";
import { harbourChains } from "./archipelago";
import { makeArchipelagoLayout, makeArchipelagoPayloads, T0_MS } from "./archipelago-fixture";
import { pathZoneRanges } from "./bridges";
import { buildSimLayout, slotsOverlap } from "./layout-graph";
import { newLegTiming } from "./path";
import { buildPlan } from "./plan";
import { CYCLE_S, forwardClock, SEG_DOCK, ZONE_PAD_S, type BoatPlan, type ZoneReservation } from "./plan-core";
import { pathKey, type buildPlanLegPath } from "./plan-paths";
import { HarbourSim } from "./sim";

/** `crowded`: every lane out of the Ethereum hub shares one conflict zone, far more traffic than it can take. */
function planned(crowded: boolean, n = 121, multi = 0.7) {
  const layout = makeArchipelagoLayout();
  if (crowded) for (const e of layout.lanesV3!) if (e.from === "H6" || e.to === "H6") e.conflictIds = ["hub"];
  const model = buildHarbourModel(makeArchipelagoPayloads(n, T0_MS, multi), T0_MS, { pieredChains: harbourChains(layout) });
  const L = buildSimLayout(layout, null), paths = new Map<string, ReturnType<typeof buildPlanLegPath>>();
  return { model, L, paths, plan: buildPlan(model, L, paths) };
}
const meet = (a: ZoneReservation, b: ZoneReservation) => (a.a < b.b && b.a < a.b) || a.b > b.a + CYCLE_S || b.b > a.a + CYCLE_S;

describe.each([["a busy fleet", false], ["a saturated hub", true]] as const)("conflict-zone reservations of %s", (_, crowded) => {
  const { model, L, paths, plan } = planned(crowded);
  const circuits = plan.boats.filter((p) => p.kind === "circuit");

  it("logs the windows each hull really sails, after every retiming", () => {
    // (a retimed leg moves the end of the leg before it: that one's windows must have moved too)
    const sim = new HarbourSim(model, L, T0_MS, null, () => plan);
    const inner = sim as unknown as { rt: Array<{ id: string; plan: BoatPlan }>; timeLeg(r: object, seg: number, path: object): void };
    let checked = 0;
    for (const p of circuits) for (let seg = 0; seg < p.segKind.length; seg++) {
      if (p.segKind[seg] === SEG_DOCK) continue;
      const leg = paths.get(pathKey(p.segFrom[seg], p.segSlot[seg], p.cls, p.segLoop[seg], p.loa, p.beam));
      const logged = plan.zones!.filter((z) => z.boat === p.id && z.seg === seg);
      if (!leg || leg.bad) { expect(logged).toEqual([]); continue; }
      const path = leg.path, ranges = pathZoneRanges(L.zones!, path.pts, path.n, p.loa / 2 + 1);
      expect(logged.length, `${p.id} ${seg}`).toBe(ranges.length);
      const probe = { ...inner.rt.find((r) => r.id === p.id)!, legTm: newLegTiming(), legEarly: 0, legD: 0 };
      inner.timeLeg(probe, seg, path);
      const tm = probe.legTm, pre = tm.tHold + tm.tW0 + tm.tTurn + (path.rev ? tm.tAstern : 0), start = p.segStart[seg] - probe.legEarly - p.offset;
      ranges.forEach(({ i0, i1 }, k) => {
        const from = (i0 ? pre + forwardClock(tm, path.q[i0]) : 0) - ZONE_PAD_S, to = (i1 === path.n - 1 ? probe.legD : pre + forwardClock(tm, path.q[i1])) + ZONE_PAD_S;
        const a = (((start + from) % CYCLE_S) + CYCLE_S) % CYCLE_S, off = Math.abs(a - logged[k].a);
        expect(Math.min(off, CYCLE_S - off), `${p.id} ${seg} in`).toBeLessThan(1e-3);
        expect(logged[k].b - logged[k].a, `${p.id} ${seg} long`).toBeCloseTo(to - from, 3);
        checked++;
      });
    }
    expect(checked).toBeGreaterThan(5);
  });

  it("counts dock seconds as retimed, and leaves no gap in anyone's cycle", () => {
    if (crowded) expect(plan.stats.zoneHolds).toBeGreaterThan(0);
    for (const p of circuits) {
      let docked = 0;
      for (let seg = 0; seg < p.segKind.length; seg++) {
        if (seg) expect(p.segStart[seg]).toBeCloseTo(p.segEnd[seg - 1], 6);
        if (p.segKind[seg] === SEG_DOCK) docked += p.segEnd[seg] - p.segStart[seg];
      }
      const total = [...p.dwell.values()].reduce((a, v) => a + v, 0);
      expect(total * (CYCLE_S / p.period), p.id).toBeCloseTo(docked, 4);
    }
  });

  it("reserves no clash: only a hull the sim holds clear in open water is ever left with one", () => {
    const sim = new HarbourSim(model, L, T0_MS, null, () => plan);
    sim.poseAt(T0_MS);
    const left = plan.zones!.filter((z) => !sim.routeUnavailable.has(z.boat));
    if (crowded) expect(plan.stats.zoneConflicts).toBeGreaterThan(0);
    else { expect(plan.stats.zoneConflicts).toBe(0); expect(left).toHaveLength(plan.zones!.length); }
    expect(left.length).toBeGreaterThan(0);
    for (let i = 0; i < left.length; i++) for (let j = 0; j < i; j++) if (left[i].zone === left[j].zone && left[i].boat !== left[j].boat)
      expect(meet(left[i], left[j]), `${left[i].boat} ${left[j].boat} in ${left[i].zone}`).toBe(false);
  });

  it("never berths two hulls on each other, retimed or not", () => {
    // (reservations as committed: docks, whose windows a retimed neighbour may have grown)
    const docks = circuits.flatMap((p) => Array.from(p.segKind, (k, i) => (k === SEG_DOCK ? { p, slot: L.slots[p.segSlot[i]], a: p.segStart[i] - p.offset, b: p.segEnd[i] - p.offset } : null)).filter((d) => d !== null));
    const at = (d: (typeof docks)[number]) => { const a = ((d.a % CYCLE_S) + CYCLE_S) % CYCLE_S; return { zone: "", boat: d.p.id, seg: 0, a, b: a + d.b - d.a }; };
    for (let i = 0; i < docks.length; i++) for (let j = 0; j < i; j++) {
      const s = docks[i], t = docks[j];
      if (s.p === t.p || s.slot.where !== t.slot.where || !meet(at(s), at(t))) continue;
      expect(slotsOverlap(s.slot, s.p, t.slot, t.p), `${s.p.id} ${t.p.id} at ${s.slot.id}`).toBe(false);
    }
  });
});
