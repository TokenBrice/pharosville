import { describe, expect, it, vi } from "vitest";
import LISTING_POLICY from "virtual:pharosville-listing-policy";
import realLayoutJson from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { buildHarbourModel } from "../model/build";
import { slotFootprint } from "./footprint";
import { buildSimLayout, slotsOverlap } from "./layout-graph";
import { hullClearance } from "./obstacles";
import type { PathRec } from "./path";
import { buildPlan } from "./plan";
import { buildPlanLegPath, pathKey, type PathRequest } from "./plan-paths";
import { HarbourSim, PH_ANCHORED, PH_DOCKED, PH_MOORED, type PoseBuffer } from "./sim";
import { loadCoast } from "./test-coast";
import { makeCoins, makeLayout, makePayloads, PIERED, T0_MS } from "./test-fixtures";
import { memoPlanner } from "./test-planner";

const opts = { pieredChains: PIERED, dead: [] };
const layout = makeLayout();
const model = buildHarbourModel(makePayloads(), T0_MS, opts);
const fixturePlan = memoPlanner("ring-worker");

const still = (ph: number) => ph === PH_DOCKED || ph === PH_MOORED || ph === PH_ANCHORED;

/** Slots holding more than one stationary hull. */
function doubleBooked(p: PoseBuffer): number {
  const seen = new Set<number>();
  let dup = 0;
  for (let i = 0; i < p.count; i++) {
    if (!still(p.phase[i]) || p.slot[i] < 0) continue;
    if (seen.has(p.slot[i])) dup++;
    seen.add(p.slot[i]);
  }
  return dup;
}

describe("boot work off the main thread (sim/warm-legs)", () => {
  /** What a warm-legs worker does, on its own copy of the layout (structuredClone stands in for postMessage). */
  const workerPaths = (sim: HarbourSim, reqs: PathRequest[]): Array<[string, PathRec, boolean]> => {
    const L = buildSimLayout(layout), base = L.slots.length;
    L.slots.push(...structuredClone(sim.rafts()));
    return structuredClone(reqs.map(([f, t, c, l, loa, beam]): [string, PathRec, boolean] => { const b = buildPlanLegPath(L, base, f, t, c, l, loa, beam); return [pathKey(f, t, c, l, loa, beam), b.path, b.bad]; }));
  };

  it("builds every plan leg the first poses need bit for bit as the main thread does", () => {
    const sim = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    const { now, soon } = sim.pathRequests(T0_MS);
    expect(now.length).toBeGreaterThan(20);
    expect(soon.length).toBeGreaterThan(5);
    const reqs = [...now, ...soon], base = sim.layout.slots.length - sim.rafts().length;
    const fromWorker = workerPaths(sim, reqs);
    reqs.forEach(([f, t, c, l, loa, beam], k) => {
      const main = buildPlanLegPath(sim.layout, base, f, t, c, l, loa, beam);
      expect(fromWorker[k][2]).toBe(main.bad);
      expect(fromWorker[k][1]).toStrictEqual(main.path); // typed arrays element by element (Object.is): the same bits
    });
  });

  it("poses a sim seeded with worker-built legs exactly as one that builds its own, and asks for nothing it then builds", () => {
    const a = new HarbourSim(model, layout, T0_MS, null, fixturePlan), b = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    const { now, soon } = b.pathRequests(T0_MS + 1_000);
    b.seedPaths(b.plan, workerPaths(b, [...now, ...soon]));
    expect(b.pathRequests(T0_MS + 1_000)).toEqual({ now: [], soon: [] });
    for (let k = 0; k < 200; k++) {
      const t = T0_MS + 1_000 + k * 7_000, pa = a.poseAt(t), pb = b.poseAt(t);
      expect(pb.position).toStrictEqual(pa.position);
      expect(pb.heading).toStrictEqual(pa.heading);
      expect(pb.phase).toStrictEqual(pa.phase);
    }
  });

  it("ignores legs built for another plan", () => {
    const a = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    const plan = a.plan, built = workerPaths(a, a.pathRequests(T0_MS).now);
    a.setModel(buildHarbourModel(makePayloads({ n: 300 }), T0_MS, opts), T0_MS);
    expect(a.plan).not.toBe(plan);
    const before = a.pathRequests(T0_MS);
    a.seedPaths(plan, built);
    expect(a.pathRequests(T0_MS)).toEqual(before);
  });
});

describe("prepared plans and held poses", () => {
  it("hydrates a transferred plan and every pose field exactly without a main-thread planner", () => {
    // The transfer oracle plans for real, never starting hydrated from an earlier test's cached boats.
    const worker = new HarbourSim(model, layout, T0_MS, null, buildPlan);
    const { now, soon } = worker.pathRequests(T0_MS);
    const base = worker.layout.slots.length - worker.rafts().length;
    const paths = [...now, ...soon].map(([from, to, cls, loop, loa, beam]): [string, PathRec, boolean] => {
      const { path, bad } = buildPlanLegPath(worker.layout, base, from, to, cls, loop, loa, beam);
      return [pathKey(from, to, cls, loop, loa, beam), path, bad];
    });
    worker.seedPaths(worker.plan, paths);
    const main = new HarbourSim(buildHarbourModel({}, T0_MS, opts), layout, T0_MS);
    main.setModel(model, T0_MS, structuredClone({ plan: { key: worker.plan.key, boats: worker.plan.boats, stats: worker.plan.stats }, rafts: worker.rafts().filter((s) => s.kind === "raft"), paths }));
    expect(main.plan.boats).toStrictEqual(worker.plan.boats);
    expect(main.plan.stats).toStrictEqual(worker.plan.stats);
    for (let i = 0; i < 20; i++) {
      const nowMs = T0_MS + i * 1000, req = main.pathRequests(nowMs);
      main.seedPaths(main.plan, [...req.now, ...req.soon].map((r) => { const result = buildPlanLegPath(worker.layout, base, ...r); return [pathKey(...r), result.path, result.bad]; }));
      expect(main.poseAt(nowMs)).toStrictEqual(worker.poseAt(nowMs));
    }
  });

  it("retains runtime objects for identical/nonstructural refreshes", () => {
    const sim = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    sim.poseAt(T0_MS);
    const internals = sim as unknown as { rt: object[] };
    const runtimes = internals.rt;
    const before = structuredClone(sim.pose);
    const next = buildHarbourModel(makePayloads(), T0_MS, opts);
    sim.setModel(next, T0_MS);
    expect(internals.rt).toBe(runtimes);
    expect(sim.model).toBe(next);
    expect(sim.poseAt(T0_MS)).toStrictEqual(before);
  });

  it("reuses complete held poses while draining lookahead and invalidates on wind/model changes", () => {
    const sim = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    const internals = sim as unknown as { separation: { separate(t: number): void }; drainLookahead(): void; prefetch: unknown[] };
    const separate = vi.spyOn(internals.separation, "separate"), drain = vi.spyOn(internals, "drainLookahead");
    // Drain the initial independent lookahead, including version changes from seeded paths.
    sim.poseAt(T0_MS);
    while (internals.prefetch.length) sim.poseAt(T0_MS);
    sim.poseAt(T0_MS);
    separate.mockClear(); drain.mockClear();
    const held = structuredClone(sim.pose);
    for (let i = 0; i < 5; i++) expect(sim.poseAt(T0_MS)).toStrictEqual(held);
    expect(separate).not.toHaveBeenCalled();
    expect(drain).toHaveBeenCalledTimes(5);
    sim.wind.strength += 0.01;
    sim.poseAt(T0_MS);
    expect(separate).toHaveBeenCalledOnce();
    sim.setModel(buildHarbourModel(makePayloads(), T0_MS, opts), T0_MS);
    sim.poseAt(T0_MS);
    expect(separate).toHaveBeenCalledTimes(2);
    separate.mockRestore(); drain.mockRestore();
  });

  it("keeps plain authored paths across real replans but drops scenic and raft-dependent paths", () => {
    const sim = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    const base = sim.layout.slots.length - sim.rafts().length;
    const plain = sim.pathRequests(T0_MS).now.find(([from, to, , loop]) => !loop && from < base && to < base)!;
    expect(plain).toBeDefined();
    const [from, to, cls, , loa, beam] = plain;
    const { path } = buildPlanLegPath(sim.layout, base, from, to, cls, 0, loa, beam);
    const key = pathKey(from, to, cls, 0, loa, beam), scenic = pathKey(from, to, cls, 1, loa, beam), raft = pathKey(base, to, cls, 0, loa, beam);
    sim.seedPaths(sim.plan, [[key, path, true], [scenic, path, false], [raft, path, false]]);
    expect(sim.knownPlainPaths()).not.toContain(key);
    sim.setModel(buildHarbourModel(makePayloads({ n: 300 }), T0_MS, opts), T0_MS);
    // Test-only access to verify cache object identity, not just numerically equal routes.
    const internals = sim as unknown as { pathCache: Map<string, PathRec>; badOuting: Set<string> };
    const cache = internals.pathCache;
    expect(cache.get(key)).toBe(path);
    expect(internals.badOuting.has(key)).toBe(true);
    expect(cache.get(scenic)).not.toBe(path);
    expect(cache.get(raft)).not.toBe(path);
  });
});

describe("prepared refresh parity", () => {
  it("preserves real replan voyages and poses exactly when allocation arrives from a worker", () => {
    // The direct arm's replan for `next` is the oracle: plan it for real rather than hydrate a cached plan.
    const direct = new HarbourSim(model, layout, T0_MS, null, buildPlan);
    const prepared = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    const at = T0_MS + 60_000;
    direct.poseAt(at); prepared.poseAt(at);
    const next = buildHarbourModel(makePayloads({ n: 300 }), T0_MS, opts);
    // Keep real buildPlan on the worker arm: its own planning for the refreshed model is under test.
    const worker = new HarbourSim(next, layout, at, null, buildPlan);
    const requests = worker.pathRequests(at), base = worker.layout.slots.length - worker.rafts().length;
    const paths = [...requests.now, ...requests.soon].map(([from, to, cls, loop, loa, beam]): [string, PathRec, boolean] => {
      const result = buildPlanLegPath(worker.layout, base, from, to, cls, loop, loa, beam);
      return [pathKey(from, to, cls, loop, loa, beam), result.path, result.bad];
    });
    worker.seedPaths(worker.plan, paths);
    direct.setModel(next, at);
    prepared.setModel(next, at, structuredClone({ plan: { key: worker.plan.key, boats: worker.plan.boats, stats: worker.plan.stats }, rafts: worker.rafts().filter((s) => s.kind === "raft"), paths }));
    expect(prepared.plan.boats).toStrictEqual(direct.plan.boats);
    for (const delta of [0, 16, 1000, 12_000, 60_000, 300_000]) {
      expect(prepared.poseAt(at + delta)).toStrictEqual(direct.poseAt(at + delta));
    }
  }, 60_000);
});

describe("Reserve Anchorage simulation", () => {
  const realLayout = realLayoutJson as unknown as HarbourLayout;
  const realPiered = realLayout.piers.map((p) => p.chain);

  it("authors 20 conflict-free Reserve Anchorage slots outside core pools and anchors all 13 real funds (and up to 20 funds) cleanly", async () => {
    const coast = await loadCoast(realLayout);
    const L = buildSimLayout(realLayout, coast);
    expect(L.reserve).toHaveLength(20);
    const reservePoly = realLayout.seaZones!.find((z) => z.id === "reserve-anchorage")!.polygon;
    expect(reservePoly.length).toBeGreaterThanOrEqual(3);
    const insidePolygon = (x: number, z: number, poly: ReadonlyArray<readonly [number, number]>): boolean => {
      let hit = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, zi] = poly[i], [xj, zj] = poly[j];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
      }
      return hit;
    };
    // Reserve Anchorage slots never enter core pools
    const poolSlots = new Set([...L.pools.values()].flatMap((m) => [...m.values()].flat()));
    const largeFoot = slotFootprint("large", L);
    for (const idx of L.reserve) {
      const s = L.slots[idx];
      expect(s.kind).toBe("reserve");
      expect(s.mode).toBe("anchor");
      expect(s.swing).toBe(2.5);
      expect(poolSlots.has(idx)).toBe(false);
      expect(s.conflicts).toEqual([]);
      // inside v3's Reserve Anchorage (the NE outer quadrant), its authored sea-zone polygon, not a hard-coded box
      expect(insidePolygon(s.x, s.z, reservePoly), `reserve slot ${idx} at ${s.x.toFixed(1)}, ${s.z.toFixed(1)}`).toBe(true);
    }
    for (let i = 0; i < L.reserve.length; i++) {
      for (let j = i + 1; j < L.reserve.length; j++) {
        expect(slotsOverlap(L.slots[L.reserve[i]], largeFoot, L.slots[L.reserve[j]], largeFoot)).toBe(false);
      }
    }

    const coreCoins = makeCoins({ n: 80 });
    const fundRows13 = LISTING_POLICY.fundIds.map((id, k) => ({
      id,
      name: `Fund ${k}`,
      symbol: `F${k}`,
      pegType: "peggedUSD",
      circulating: { peggedUSD: (20 - k) * 1e8 },
      chainCirculating: { Ethereum: { current: (20 - k) * 1e8 } },
      chains: ["Ethereum"],
    }));
    const extra7 = Array.from({ length: 7 }, (_, k) => ({
      id: `extra-tokenized-fund-${k}`,
      name: `Extra Fund ${k}`,
      symbol: `EF${k}`,
      pegType: "peggedUSD",
      circulating: { peggedUSD: (7 - k) * 1e8 },
      chainCirculating: { Ethereum: { current: (7 - k) * 1e8 } },
      chains: ["Ethereum"],
    }));
    const extraGrades = extra7.map((c) => ({ id: c.id, grade: "NR" as const, ratingStatus: "not-rated", notRatedReason: "tokenized-fund-not-graded" }));

    // 1. All 13 real funds alongside core fleet
    const p13 = makePayloads({ coins: [...coreCoins, ...fundRows13] });
    const m13 = buildHarbourModel(p13, T0_MS, { pieredChains: realPiered, dead: [] });
    expect(m13.reserveCount).toBe(13);
    const sim13 = new HarbourSim(m13, realLayout, T0_MS, coast, buildPlan);
    for (const f of fundRows13) {
      expect(sim13.plan.byId.get(f.id)?.kind).toBe("none");
      expect(sim13.plan.byId.get(f.id)?.outing).toBe(false);
    }

    const p0 = sim13.poseAt(T0_MS);
    const headings0 = new Map<string, number>();
    for (let k = 0; k < fundRows13.length; k++) {
      const id = fundRows13[k].id;
      const i = sim13.indexOf(id);
      const slot = sim13.slotOf(i)!;
      expect(slot.id).toBe(`reserve/${String(k + 1).padStart(2, "0")}`);
      expect(p0.phase[i]).toBe(PH_ANCHORED);
      expect(p0.sailState[i]).toBe(0);
      expect(p0.heel[i]).toBe(0);
      expect(p0.speed[i]).toBe(0);
      expect(p0.lines[i]).toBe(1);
      expect(p0.event[i]).toBe(0);
      expect(p0.outing[i]).toBe(0);
      headings0.set(id, p0.heading[i]);
    }

    // 2. Late-arriving 7 more funds (20 total) settle directly into reserve/14..20 without Slipway launch
    const p20 = makePayloads({ coins: [...coreCoins, ...fundRows13, ...extra7], nowMs: T0_MS + 60_000 });
    p20.safetyGrades!.data!.grades.push(...extraGrades);
    const m20 = buildHarbourModel(p20, T0_MS + 60_000, { pieredChains: realPiered, dead: [] });
    expect(m20.reserveCount).toBe(20);
    sim13.setModel(m20, T0_MS + 60_000);

    const allFundIds = [...fundRows13, ...extra7].map((c) => c.id);
    let swung = 0;
    for (const dt of [0, 1000, 120_000, 600_000]) {
      const p = sim13.poseAt(T0_MS + 60_000 + dt);
      const fundIndices = allFundIds.map((id) => sim13.indexOf(id));
      for (const i of fundIndices) {
        const slot = sim13.slotOf(i)!;
        expect(slot.kind).toBe("reserve");
        expect(p.phase[i]).toBe(PH_ANCHORED);
        expect(p.sailState[i]).toBe(0);
        expect(p.heel[i]).toBe(0);
        expect(p.speed[i]).toBe(0);
        expect(p.lines[i]).toBe(1);
        expect(p.event[i]).toBe(0);
        expect(p.outing[i]).toBe(0);
        const x = p.position[i * 3], z = p.position[i * 3 + 2];
        expect(Math.abs(Math.hypot(x - slot.x, z - slot.z) - slot.swing)).toBeLessThanOrEqual(0.31);
        expect(hullClearance(sim13.layout.hard, x, z, p.heading[i], largeFoot.loa, largeFoot.beam)).toBeGreaterThan(1);
        const h0 = headings0.get(p.ids[i]);
        if (dt === 600_000 && h0 != null && Math.abs(p.heading[i] - h0) > 0.005) swung++;
      }
      // Zero overlap between any two anchored reserve hulls
      for (let a = 0; a < fundIndices.length; a++) {
        for (let b = a + 1; b < fundIndices.length; b++) {
          const ia = fundIndices[a], ib = fundIndices[b];
          const d = Math.hypot(p.position[ia * 3] - p.position[ib * 3], p.position[ia * 3 + 2] - p.position[ib * 3 + 2]);
          expect(d).toBeGreaterThan(largeFoot.loa);
        }
      }
    }
    expect(swung).toBeGreaterThan(8);
    expect(doubleBooked(sim13.poseAt(T0_MS + 660_000))).toBe(0);

    // 3. Overflow beyond 20 authored slots (28 total funds): validated open-water anchors inside panClamp, zero land/slot overlap
    const overflow8 = Array.from({ length: 8 }, (_, k) => ({
      id: `overflow-tokenized-fund-${k}`,
      name: `Overflow Fund ${k}`,
      symbol: `OF${k}`,
      pegType: "peggedUSD",
      circulating: { peggedUSD: (8 - k) * 5e7 },
      chainCirculating: { Ethereum: { current: (8 - k) * 5e7 } },
      chains: ["Ethereum"],
    }));
    const p28 = makePayloads({ coins: [...coreCoins, ...fundRows13, ...extra7, ...overflow8], nowMs: T0_MS + 120_000 });
    p28.safetyGrades!.data!.grades.push(
      ...extraGrades,
      ...overflow8.map((c) => ({ id: c.id, grade: "NR" as const, ratingStatus: "not-rated", notRatedReason: "tokenized-fund-not-graded" })),
    );
    const m28 = buildHarbourModel(p28, T0_MS + 120_000, { pieredChains: realPiered, dead: [] });
    expect(m28.reserveCount).toBe(28);
    sim13.setModel(m28, T0_MS + 120_000);
    const pOver = sim13.poseAt(T0_MS + 120_000);
    const all28 = [...allFundIds, ...overflow8.map((c) => c.id)].map((id) => sim13.indexOf(id));
    const view = sim13.layout.view!;
    for (const i of all28) {
      const slot = sim13.slotOf(i)!;
      expect(slot.kind).toBe("reserve");
      expect(slot.x).toBeGreaterThanOrEqual(view[0]);
      expect(slot.x).toBeLessThanOrEqual(view[2]);
      expect(slot.z).toBeGreaterThanOrEqual(view[1]);
      expect(slot.z).toBeLessThanOrEqual(view[3]);
      const x = pOver.position[i * 3], z = pOver.position[i * 3 + 2];
      expect(hullClearance(sim13.layout.hard, x, z, pOver.heading[i], largeFoot.loa, largeFoot.beam)).toBeGreaterThan(1);
    }
    for (let a = 0; a < all28.length; a++) {
      for (let b = a + 1; b < all28.length; b++) {
        const ia = all28[a], ib = all28[b];
        const d = Math.hypot(pOver.position[ia * 3] - pOver.position[ib * 3], pOver.position[ia * 3 + 2] - pOver.position[ib * 3 + 2]);
        expect(d).toBeGreaterThan(largeFoot.loa);
      }
    }
    expect(doubleBooked(pOver)).toBe(0);
  }, 60_000);
});
