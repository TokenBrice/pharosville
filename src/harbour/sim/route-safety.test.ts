import { makeArchipelagoLayout, makeArchipelagoPayloads } from "./archipelago-fixture";
import { harbourChains } from "./archipelago";
import { inZone } from "./bridges";
import { describe, expect, it } from "vitest";
import { buildHarbourModel } from "../model/build";
import { buildSimLayout, slotsOverlap } from "./layout-graph";
import { buildPath } from "./path";
import { buildPlan } from "./plan";
import { buildPlanLegPath, pathClear, ROUTE_AVOID_ZONES } from "./plan-paths";
import { HarbourSim } from "./sim";
import { makeLayout, makePayloads, PIERED, T0_MS } from "./test-fixtures";

describe("terminal routing safety", () => {
  it("rejects ordinary, zone-avoiding and outing paths when repair cannot clear blocked slips", () => {
    const L = buildSimLayout(makeLayout({ berthsPerClass: 1 }));
    const slots = [...L.pools.values()].map((pool) => pool.get("medium")![0]);
    L.hard = () => -10; L.field = null;
    for (const [from, to, loop] of [[slots[0], slots[1], 0], [slots[0], slots[1], ROUTE_AVOID_ZONES], [slots[0], slots[0], 1]]) {
      expect(buildPlanLegPath(L, from, to, "medium", loop).bad).toBe(true);
    }
  });

  it("rejects a disconnected lane route across a blocked channel", () => {
    const L = buildSimLayout(makeLayout({ berthsPerClass: 1 }));
    const slots = [...L.pools.values()].map((pool) => pool.get("medium")![0]);
    const a = L.slots[slots[0]], b = L.slots[slots[1]], dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
    L.graph.next.fill(-1); L.graph.dist.fill(Infinity); L.field = null;
    L.hard = (x, z) => Math.abs((x - (a.x + b.x) / 2) * dx + (z - (a.z + b.z) / 2) * dz) / length - 20;
    expect(buildPlanLegPath(L, a.index, b.index, "medium", 0).bad).toBe(true);
  });

  it("sweeps between samples and checks both warp endpoints", () => {
    const L = buildSimLayout(makeLayout({ berthsPerClass: 1 }));
    L.field = null;
    const path = buildPath([[0, 0], [0, 100]], 5);
    L.hard = (_x, z) => Math.abs(z - 50) - 0.25;
    expect(pathClear(L, path, 5, 1)).toBe(false);
    L.hard = (x) => 10 - x;
    path.w1 = new Float32Array([15, 0, 0]);
    expect(pathClear(L, path, 5, 1)).toBe(false);
  });

  it("retains the last safe pose when an event route is impossible and exposes the local failure", () => {
    const layout = makeLayout(), opts = { pieredChains: PIERED, dead: [] };
    const first = buildHarbourModel(makePayloads({ n: 2 }), T0_MS, opts);
    const sim = new HarbourSim(first, layout, T0_MS, null, buildPlan);
    const before = structuredClone(sim.poseAt(T0_MS));
    sim.pose.heel[0] = 0.2;
    sim.layout.hard = () => -10; sim.layout.field = null;
    const id = first.boats[0].id;
    sim.setModel({ ...first, boats: first.boats.map((b, i) => i === 0 ? { ...b, state: "shoals" } : b) }, T0_MS);
    for (const dt of [0, 1000, 60_000]) {
      const p = sim.poseAt(T0_MS + dt);
      expect(p.position[0]).toBe(before.position[0]); expect(p.position[2]).toBe(before.position[2]);
      expect(p.slot[0]).toBe(-1); expect(p.speed[0]).toBe(0); expect(p.heel[0]).toBe(0);
    }
    expect(sim.routeUnavailable.has(id)).toBe(true);
  });

  it("never selects an undersized or conflicting stale berth when suitable berths are exhausted", () => {
    const layout = makeLayout({ berthsPerClass: 1 }), L = buildSimLayout(layout);
    const first = buildHarbourModel(makePayloads({ n: 1 }), T0_MS, { pieredChains: PIERED, dead: [] });
    const sim = new HarbourSim(first, L, T0_MS, null, buildPlan);
    const pool = L.pools.values().next().value!, large = pool.get("large")![0], skiff = pool.get("skiff")![0];
    const taken = new Set(L.slots.map((s) => s.index)); taken.delete(skiff);
    const internals = sim as unknown as { freeSlotNear(slot: number, r: { cls: string; loa: number }, taken: Set<number>): number };
    expect(internals.freeSlotNear(large, { cls: "large", loa: L.loa.large }, taken)).toBe(-1);
    taken.delete(large); L.slots[large].conflicts.push(pool.get("medium")![0]);
    expect(internals.freeSlotNear(large, { cls: "large", loa: L.loa.large }, taken)).toBe(-1);
  });
});

it("allows authored flagship berths for Titans and keeps their Shoals footprints separate", () => {
  const L = buildSimLayout(makeLayout());
  const model = buildHarbourModel(makePayloads({ n: 2 }), T0_MS, { pieredChains: PIERED, dead: [] });
  const boats = model.boats.map((b, i) => ({ ...b, id: i ? "usdc-circle" : "usdt-tether", hullClass: "flagship" as const }));
  const sim = new HarbourSim({ ...model, boats }, L, T0_MS, null, buildPlan);
  const internal = sim as unknown as { rt: typeof sim.plan.boats; freeSlotNear(i: number, r: unknown, taken: Set<number>): number };
  for (const r of internal.rt) {
    expect(internal.freeSlotNear(-1, r, new Set())).toBe(-1);
    const berth = L.pools.values().next().value!.get("flagship")![0];
    expect(internal.freeSlotNear(berth, r, new Set())).toBeGreaterThanOrEqual(0);
  }
  L.shoals.length = 1;
  const aground = { ...model, boats: boats.map((b) => ({ ...b, state: "shoals" as const })) };
  sim.poseAt(T0_MS);
  let size = 0;
  for (let i = 0; i < 5; i++) {
    sim.setModel(aground, T0_MS, undefined, true);
    sim.poseAt(T0_MS);
    expect(slotsOverlap(sim.slotOf(0)!, internal.rt[0], sim.slotOf(1)!, internal.rt[1])).toBe(false);
    if (!i) size = L.slots.length;
    expect(L.slots.length).toBe(size);
    sim.setModel({ ...model, boats }, T0_MS, undefined, true);
    sim.poseAt(T0_MS);
    expect(sim.routeUnavailable.size).toBe(0);
  }
});

it("holds the later cyclic reservation outside the saturated zone", () => {
  const layout = makeArchipelagoLayout(), L = buildSimLayout(layout);
  const model = buildHarbourModel(makeArchipelagoPayloads(40, T0_MS, 0.7), T0_MS, { pieredChains: harbourChains(layout) });
  const plan = buildPlan(model, L);
  const [first, second] = plan.boats.filter((p) => p.kind === "circuit");
  const zone = L.zones![0].id;
  plan.stats.zoneConflicts = 1;
  plan.zones = [
    { zone, boat: first.id, a: 21_590, b: 21_610, seg: 1 },
    { zone, boat: second.id, a: 5, b: 20, seg: 1 },
  ];
  const sim = new HarbourSim(model, L, T0_MS, null, () => plan);
  const i = sim.indexOf(second.id);
  for (const dt of [0, 5_000, 21_595_000]) {
    const p = sim.poseAt(T0_MS + dt);
    expect(sim.routeUnavailable.has(second.id)).toBe(true);
    expect(p.speed[i]).toBe(0);
    expect(L.zones!.some((z) => inZone(z, p.position[i * 3], p.position[i * 3 + 2], second.loa / 2))).toBe(false);
  }
});
