/**
 * Per-file plan memoization and sweep-only plain-leg priming for sim tests.
 * Kept separate from test-fixtures.ts so UI tests do not pull in plan.ts.
 */
import { expect } from "vitest";
import type { HarbourModel } from "../model/types";
import type { SimLayout, Slot } from "./layout-graph";
import type { PathRec } from "./path";
import { buildPlan, hydratePlan } from "./plan";
import type { Plan, PlanData } from "./plan-core";
import { pathKey, planPathRequests, type PreparedPlan } from "./plan-paths";
import type { HarbourSim } from "./sim";

export type PlannedPathMap = Map<string, { path: PathRec; bad: boolean }>;

interface MemoEntry {
  data: PlanData;
  rafts: Slot[];
  base: number;
}

const cache = new Map<string, MemoEntry>();

/**
 * Memoized wrapper around buildPlan keyed by `${tag}|${L.slots.length}|${model.planKey}`.
 * Each hit clones and hydrates so every sim owns fresh plan arrays and raft slots.
 * NEVER use the same tag across two arms of a parity test, and NEVER wrap an arm whose
 * own planning is under test.
 */
export function memoPlanner(tag: string, outPaths?: PlannedPathMap): (model: HarbourModel, L: SimLayout) => Plan {
  return (model, L) => {
    const base = L.slots.length;
    const key = `${tag}|${base}|${model.planKey}`;
    const hit = cache.get(key);
    if (!hit) {
      const plan = buildPlan(model, L, outPaths);
      cache.set(key, structuredClone({ data: { key: plan.key, boats: plan.boats, stats: plan.stats }, rafts: L.slots.slice(base), base }));
      return plan;
    }
    expect(L.slots.length).toBe(hit.base);
    const copy = structuredClone(hit);
    L.slots.push(...copy.rafts);
    return hydratePlan(copy.data, L);
  };
}

/**
 * E2-13: seed a sweep-only sim's path cache with plain/zone-avoiding legs ((loop & 0x7f) === 0)
 * already built during buildPlan(model, L, outPaths), mirroring warm-legs.worker.ts.
 * Inserts in chronological order up to the sim's 1,500-entry cache cap and skips rejected legs
 * so hold-slot reservation order stays identical. NEVER apply to the direct arm of a parity test.
 */
export function primePlainPaths(sim: HarbourSim, planned: ReadonlyMap<string, { path: PathRec; bad: boolean }>, startMs: number, durationS: number, stepS = 180): number {
  if (!planned.size) return 0;
  const entries: PreparedPlan["paths"] = [];
  const seen = new Set<string>();
  const MAX = 1500;
  for (let s = 0; s <= durationS && entries.length < MAX; s += stepS) {
    const req = planPathRequests(sim.plan.boats, startMs + s * 1000, (k) => seen.has(k));
    for (const r of [...req.now, ...req.soon]) {
      if (entries.length >= MAX) break;
      if ((r[3] & 0x7f) !== 0) continue;
      const k = pathKey(...r);
      if (seen.has(k)) continue;
      const hit = planned.get(k);
      if (!hit || hit.bad) continue;
      seen.add(k);
      entries.push([k, hit.path, hit.bad]);
    }
  }
  if (entries.length) sim.seedPaths(sim.plan, entries);
  return entries.length;
}
