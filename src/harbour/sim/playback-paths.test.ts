import { describe, expect, it, vi } from "vitest";
import layoutJson from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { buildHarbourModel } from "../model/build";
import { buildSimLayout } from "./layout-graph";
import { buildPlan } from "./plan";
import { boatLocalTime, findSegment, SEG_DOCK } from "./plan-core";
import { buildPlanLegPath, pathKey, planPathRequests, type PathRequest, type PreparedPlan } from "./plan-paths";
import * as paths from "./plan-paths";
import { HarbourSim, PH_MOORED, PH_SAILING } from "./sim";
import { makeLayout, makePayloads, PIERED, T0_MS } from "./test-fixtures";

function prepared(real = false) {
  const layout = real ? layoutJson as unknown as HarbourLayout : makeLayout({ berthsPerClass: 3 });
  const opts = { pieredChains: real ? layout.piers.map((p) => p.chain) : PIERED, dead: [] };
  const model = buildHarbourModel(makePayloads({ n: 40 }), T0_MS, opts);
  const L = buildSimLayout(layout), base = L.slots.length, plan = buildPlan(model, L);
  const build = (rs: PathRequest[]): PreparedPlan["paths"] => rs.map((r) => { const p = buildPlanLegPath(L, base, ...r); return [pathKey(...r), p.path, p.bad]; });
  const req = planPathRequests(plan.boats, T0_MS, () => false);
  const value: PreparedPlan = { plan: { key: plan.key, boats: plan.boats, stats: plan.stats }, rafts: L.slots.slice(base), paths: build([...req.now, ...req.soon]) };
  const sim = new HarbourSim(buildHarbourModel({}, T0_MS, opts), layout, T0_MS);
  sim.setModel(model, T0_MS, value);
  return { sim, L, base, build };
}

describe("worker-only ordinary playback", () => {
  it("holds the complete last pose on a miss, counts it once, and resumes at exact UTC without frame construction", () => {
    const { sim, build } = prepared();
    sim.poseAt(T0_MS);
    const before = structuredClone(sim.pose), spy = vi.spyOn(paths, "buildPlanLegPath");
    const future = T0_MS + 3_600_000;
    sim.poseAt(future);
    expect(sim.stats.pathMisses).toBeGreaterThan(0);
    const misses = sim.stats.pathMisses;
    sim.poseAt(future + 1);
    expect(sim.stats.pathMisses).toBe(misses);
    const p = sim.plan.boats.findIndex((p) => {
      const c = findSegment(p, boatLocalTime(p, future / 1000));
      return p.kind === "circuit" && p.segKind[c] !== SEG_DOCK && sim.pose.position[sim.indexOf(p.id) * 3] === before.position[sim.indexOf(p.id) * 3];
    });
    expect(p).toBeGreaterThanOrEqual(0);
    expect(sim.pose.position.slice(p * 3, p * 3 + 3)).toEqual(before.position.slice(p * 3, p * 3 + 3));
    expect(spy).not.toHaveBeenCalled(); spy.mockRestore();
    const req = sim.pathRequests(future); sim.seedPaths(sim.plan, build([...req.now, ...req.soon]));
    sim.poseAt(future);
    expect(sim.pose.position.slice(p * 3, p * 3 + 3)).not.toEqual(before.position.slice(p * 3, p * 3 + 3));
  });

  it("prioritizes the selected missing leg, caches the route and invalidates on arrival", () => {
    const { sim, build } = prepared();
    const plan = sim.plan.boats.find((p) => p.kind === "circuit")!, id = plan.id;
    const midDock = (c: number) => T0_MS + ((plan.segStart[c] + plan.segEnd[c]) / 2 - boatLocalTime(plan, T0_MS / 1000)) * 1000;
    const now = midDock(0);
    sim.poseAt(now);
    const key = pathKey(plan.segFrom[1], plan.segSlot[1], plan.cls, plan.segLoop[1], plan.loa, plan.beam);
    (sim as unknown as { pathCache: Map<string, unknown> }).pathCache.delete(key);
    const spy = vi.spyOn(paths, "buildPlanLegPath");
    const before = sim.circuitOrderOf(id)!;
    expect(sim.itineraryOf(id)).toBeNull(); expect(spy).not.toHaveBeenCalled(); spy.mockRestore();
    const req = sim.pathRequests(now);
    expect(new Set([...req.now, ...req.soon].map((r) => pathKey(...r))).size).toBe(req.now.length + req.soon.length);
    const selected = [...req.now, ...req.soon].filter((r) => pathKey(...r) === key);
    expect(selected).toHaveLength(1);
    sim.seedPaths(sim.plan, build(selected));
    const a = sim.itineraryOf(id)!;
    expect(a.legs[0].current).toBe(true);
    expect(a.legs.slice(1).every((l) => !l.current)).toBe(true);
    expect(sim.itineraryOf(id)).toBe(a);
    sim.settleMotion(now); expect(sim.itineraryOf(id)).toBe(a); sim.resumeMotion(now);
    sim.poseAt(midDock(2));
    expect(sim.circuitOrderOf(id)?.[0]).toBe(before[1]);
    expect(sim.itineraryOf(id)).not.toBe(a);
  });

  it("rotates the optimized round at a mooring and keeps the chart on the posed leg", () => {
    const layout = makeLayout({ berthsPerClass: 3 });
    const coins = [{ id: "round", symbol: "R", name: "Round", chains: ["Ethereum", "Minor", "Solana", "Tron"], pegType: "peggedUSD", circulating: { peggedUSD: 1e8 },
      chainCirculating: { Ethereum: { current: 4e7 }, Minor: { current: 3e7 }, Solana: { current: 2e7 }, Tron: { current: 1e7 } } }];
    const model = buildHarbourModel(makePayloads({ coins }), T0_MS, { pieredChains: PIERED });
    const sim = new HarbourSim(model, layout, T0_MS, null, buildPlan);
    const plan = sim.plan.boats[0];
    const time = (seg: number) => T0_MS + ((plan.segStart[seg] + plan.segEnd[seg]) / 2 - boatLocalTime(plan, T0_MS / 1000)) * 1000;
    const order = [...plan.dwell.keys()].map((where) => sim.layout.pierChains.get(where) ?? null);
    expect(order).not.toEqual(model.boats[0].circuit.map((s) => s.chain));
    const far = order.indexOf(null), dock = 2 * far;
    sim.poseAt(time(dock));
    expect(sim.pose.phase[0]).toBe(PH_MOORED);
    const calls = [...order.slice(far), ...order.slice(0, far)];
    expect(sim.circuitOrderOf("round")).toEqual(calls);
    sim.poseAt(time(dock + 1));
    expect(sim.pose.slot[0]).toBe(plan.segSlot[dock + 1]);
    expect(sim.circuitOrderOf("round")).toEqual(calls);
    const requests: PathRequest[] = calls.map((_, k) => {
      const s = (dock + 1 + k * 2) % plan.segKind.length;
      return [plan.segFrom[s], plan.segSlot[s], plan.cls, plan.segLoop[s], plan.loa, plan.beam];
    });
    const cache = (sim as unknown as { pathCache: Map<string, unknown> }).pathCache;
    const late = pathKey(...requests[1]);
    cache.delete(late);
    const a = sim.itineraryOf("round")!;
    expect(a.legs[0].current).toBe(true);
    expect(a.ports).toEqual(requests.map(([index]) => {
      const { x, z } = sim.layout.slots[index];
      return [x, z];
    }));
    const built = requests.map((r): PreparedPlan["paths"][number] => {
      const p = buildPlanLegPath(sim.layout, sim.layout.slots.length, ...r);
      return [pathKey(...r), p.path, p.bad];
    });
    sim.seedPaths(sim.plan, built);
    const complete = sim.itineraryOf("round")!;
    expect(complete).not.toBe(a);
    expect(complete.legs.map((l) => l.current)).toEqual([true, false, false, false]);
    expect(complete.legs.map((l) => l.pts)).toEqual(built.map(([, p]) => p.pts.subarray(0, p.n * 2)));
    sim.setStale(true, time(dock + 1));
    expect(sim.itineraryOf("round")).toBeNull();
    expect(sim.circuitOrderOf("round")).toBeNull();
    expect(sim.circuitOrderOf("unknown")).toBeNull();
  });

  it("holds one unsafe circuit leg on the authored harbour while every other sailing boat continues", () => {
    const { sim, build } = prepared(true);
    const req = sim.pathRequests(T0_MS);
    const entries = build([...req.now, ...req.soon]); sim.seedPaths(sim.plan, entries);
    const target = sim.plan.boats.find((p) => {
      const c = findSegment(p, boatLocalTime(p, T0_MS / 1000));
      return p.kind === "circuit" && p.segKind[c] !== SEG_DOCK;
    })!;
    const c = findSegment(target, boatLocalTime(target, T0_MS / 1000));
    const key = pathKey(target.segFrom[c], target.segSlot[c], target.cls, target.segLoop[c], target.loa, target.beam);
    const internals = sim as unknown as { badOuting: Set<string> };
    internals.badOuting.add(key);
    const before = structuredClone(sim.poseAt(T0_MS));
    const targetIndex = sim.indexOf(target.id);
    // Invalidate the leg timing by crossing a fresh simulation boundary with the same exact paths.
    const main = new HarbourSim(sim.model, sim.layout, T0_MS, null, () => sim.plan);
    const all = planPathRequests(sim.plan.boats, T0_MS, () => false);
    const seeded = build([...all.now, ...all.soon]).map(([k, p, bad]): [string, typeof p, boolean] => [k, p, bad || k === key]);
    main.seedPaths(main.plan, seeded);
    main.poseAt(T0_MS);
    expect(main.routeUnavailable.has(target.id)).toBe(true);
    expect(main.circuitOrderOf(target.id)).toBeNull();
    expect(main.itineraryOf(target.id)).toBeNull();
    expect(main.pose.speed[targetIndex]).toBe(0);
    for (let i = 0; i < main.pose.count; i++) if (i !== targetIndex && before.phase[i] === PH_SAILING) {
      expect(main.routeUnavailable.has(main.pose.ids[i])).toBe(false);
      expect(main.pose.speed[i]).toBeGreaterThan(0);
    }
  });
});

it("bounds path storage while pinning current and next routes through cache churn", () => {
  const { sim } = prepared();
  sim.pathRequests(T0_MS);
  const internals = sim as unknown as { pathCache: Map<string, paths.PreparedPlan["paths"][number][1]>; pathPins: Set<string> };
  const [key, path] = [...internals.pathCache].find(([key]) => internals.pathPins.has(key))!;
  sim.seedPaths(sim.plan, Array.from({ length: 1700 }, (_, i) => [`eviction-${i}`, path, false] as [string, typeof path, boolean]));
  expect(internals.pathCache.size).toBeLessThanOrEqual(1500);
  expect(internals.pathCache.get(key)).toBe(path);
});

it("adopts refill paths from a replacement worker without replacing an unchanged plan", () => {
  const { sim, build } = prepared();
  const internal = sim as unknown as { pathCache: Map<string, unknown> }; internal.pathCache.clear();
  const req = sim.pathRequests(T0_MS), plan = sim.plan;
  sim.setModel(sim.model, T0_MS, { plan: { key: plan.key, boats: plan.boats, stats: plan.stats }, rafts: [], paths: build([...req.now, ...req.soon]) });
  expect(sim.plan).toBe(plan); expect(sim.pathRequests(T0_MS)).toEqual({ now: [], soon: [] });
});

it("unfreezes without teleporting to an uncached UTC leg on refill", () => {
  const { sim, build } = prepared();
  sim.setStale(true, T0_MS);
  const t = T0_MS + 3_600_000;
  const before = sim.poseAt(t).position.slice();
  sim.setStale(false, t);
  const requests = sim.pathRequests(t);
  sim.seedPaths(sim.plan, build([...requests.now, ...requests.soon]));
  const after = sim.poseAt(t + 16).position;
  for (let i = 0; i < after.length; i += 3) {
    expect(Math.hypot(after[i] - before[i], after[i + 2] - before[i + 2])).toBeLessThan(5);
  }
});

it("never freezes an unposed row at the origin on a cold worker miss", () => {
  const { sim } = prepared();
  const stale = buildHarbourModel(makePayloads({ n: 40, stale: true }), T0_MS, { pieredChains: PIERED, dead: [] });
  const cold = new HarbourSim(buildHarbourModel({}, T0_MS), makeLayout({ berthsPerClass: 3 }), T0_MS);
  cold.setModel(stale, T0_MS, { plan: sim.plan, rafts: sim.rafts(), paths: [] });
  const p = cold.poseAt(T0_MS);
  expect(cold.frozen).toBe(true);
  expect(cold.stats.pathMisses).toBeGreaterThan(0);
  for (let i = 0; i < p.count; i++) {
    expect(Math.hypot(p.position[3 * i], p.position[3 * i + 2])).toBeGreaterThan(1);
    expect(p.slot[i]).toBeGreaterThanOrEqual(0);
  }
});
