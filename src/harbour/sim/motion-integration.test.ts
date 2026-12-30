import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineContext, FrameState } from "../engine/types";
import type { Services } from "../engine/services";
import type { HarbourPayloads } from "../model/types";
import { PHAROSVILLE_ENDPOINT_REGISTRY } from "@shared/lib/pharosville-endpoint-registry";
import { FRESHNESS_RATIOS } from "@shared/lib/status-thresholds";
import DEAD_STABLECOINS from "virtual:pharosville-cemetery";
import { fleetPreparation, type PreparedFleet } from "../fleet/preparation";
import { parseApiMeta } from "../../lib/api";
import { projectedFixtures, TRUTH_COIN_ID, TRUTH_NOW, upstreamFixtures } from "../__fixtures__/projection";
import { buildHarbourModel } from "../model/build";
import { deriveTargets } from "../readings/bind";
import { allTruth } from "../model/truth";
import { DataSystem } from "./system";
import { buildSimLayout } from "./layout-graph";
import { buildPlan } from "./plan";
import { buildPlanLegPath, pathKey, planPathRequests } from "./plan-paths";
import { HarbourSim, type PoseBuffer } from "./sim";
import { makeCoins, makeLayout, makePayloads, PIERED, T0_MS } from "./test-fixtures";

const state = vi.hoisted(() => ({ feed: null as null | { payloads: HarbourPayloads; publish(p: HarbourPayloads): void }, motion: null as null | ((v: boolean) => void), reduced: true }));
vi.mock("../data/fetch", () => ({ HarbourFeed: class {
  payloads: HarbourPayloads = {};
  listener = () => {};
  constructor() { state.feed = this; }
  subscribe(fn: () => void) { this.listener = fn; }
  start() {}
  stop() {}
  publish(p: HarbourPayloads) { this.payloads = p; this.listener(); }
} }));
vi.mock("../engine/motion", () => ({ ensureMotionService: () => ({ reduced: state.reduced, subscribe: (fn: (v: boolean) => void) => { state.motion = fn; return () => {}; } }) }));
vi.mock("./warm-legs", () => ({ warmLegsOffThread: (layout: ReturnType<typeof makeLayout>) => {
  const L = buildSimLayout(layout), base = L.slots.length;
  return {
    done: Promise.resolve(), stop() {},
    async prepare(model: Parameters<typeof buildPlan>[0], nowMs: number) {
      L.slots.length = base;
      const plan = buildPlan(model, L), req = planPathRequests(plan.boats, nowMs, () => false);
      return { plan: { key: plan.key, boats: plan.boats, stats: plan.stats }, rafts: L.slots.slice(base), paths: [...req.now, ...req.soon].map((r) => { const result = buildPlanLegPath(L, base, ...r); return [pathKey(...r), result.path, result.bad]; }) };
    },
    async paths(planRevision: number, layoutKey: string) { return { planRevision, layoutKey, paths: [] }; },
  };
} }));
describe("DataSystem reduced-motion and truth aging", () => {
let system: DataSystem, ctx: EngineContext;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(T0_MS);
  state.reduced = true;
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal("navigator", { onLine: true });
  system = new DataSystem();
  ctx = { services: new Map([["layout", makeLayout({ berthsPerClass: 3 })]]) as unknown as Services } as EngineContext;
  fleetPreparation(ctx).register(async (_model, _plan, revision) => ({ revision, commit() {}, dispose() {} })); // p-main publication barrier
});
afterEach(() => { system.dispose(ctx); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function publish(p: HarbourPayloads) {
  state.feed!.publish(p);
  for (let i = 0; i < 4; i++) { await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); }
  system.update({ nowMs: Date.now(), delta: 0, elapsed: 0 } as FrameState, ctx);
}

it("runs real DataSystem/model/sim reduced-motion changes on the held clock with current truth", async () => {
  await system.init(ctx);
  const coins = makeCoins({ n: 4 });
  await publish(makePayloads({ coins }));
  const sim = ctx.services.get("sim")!, id = sim.model.boats[0].id;
  const events = vi.fn(); sim.onEvent(events);
  await publish(makePayloads({ coins, depegIds: [id] }));
  expect(sim.slotOf(sim.indexOf(id))?.kind).toBe("shoals");
  expect([...sim.pose.event]).toEqual([0, 0, 0, 0]);
  await publish(makePayloads({ coins }));
  expect(sim.slotOf(sim.indexOf(id))?.kind).not.toBe("shoals");
  const newCoin = { ...coins[1], id: "fresh-coin", symbol: "NEW" };
  const dead = { ...coins[2], id: DEAD_STABLECOINS[0].id, symbol: "DEAD" };
  await publish(makePayloads({ coins: [...coins, newCoin, dead] }));
  expect(sim.slotOf(sim.indexOf(dead.id))?.kind).toBe("wreck");
  expect(sim.pose.speed[sim.indexOf(newCoin.id)]).toBe(0);
  const held = structuredClone(sim.pose.position);
  Object.defineProperty(document, "hidden", { configurable: true, value: true }); document.dispatchEvent(new Event("visibilitychange"));
  vi.setSystemTime(T0_MS + 1000);
  Object.defineProperty(document, "hidden", { configurable: true, value: false }); document.dispatchEvent(new Event("visibilitychange"));
  system.update({ nowMs: Date.now(), delta: 0, elapsed: 0 } as FrameState, ctx);
  expect(sim.resumeOpacity).toBe(1); expect(sim.pose.position).toEqual(held);
  await publish(makePayloads({ coins: [...coins, newCoin, dead], stale: true }));
  expect(sim.frozen).toBe(true); expect([...sim.pose.event]).toEqual(Array(6).fill(0));
  expect(events).not.toHaveBeenCalled();
});

it.each([[false, false], [false, true], [true, false], [true, true]])("ages installed truth on the first returned frame while fleet preparation is pending (reduced=%s, refreshed=%s)", async (reduced, refreshed) => {
  state.reduced = reduced;
  vi.setSystemTime(TRUTH_NOW);
  await system.init(ctx);
  const input = upstreamFixtures();
  input.stress.signals = { [TRUTH_COIN_ID]: { score: 90, band: "DANGER" } };
  for (const key of ["stability", "mintBurn"] as const) {
    const age = PHAROSVILLE_ENDPOINT_REGISTRY[key].metaMaxAgeSec * FRESHNESS_RATIOS.DEGRADED - 60;
    input[key]._meta = { updatedAt: TRUTH_NOW / 1000 - age, ageSeconds: age, status: "fresh" };
  }
  const payloads = Object.fromEntries(Object.entries(projectedFixtures(input)).map(([key, body]) => {
    const { _meta, ...data } = body as Record<string, unknown>;
    return [key, { data, meta: parseApiMeta(_meta), fetchedAtMs: Date.now() }];
  })) as HarbourPayloads;
  await publish(payloads);
  const sim = ctx.services.get("sim")!, installed = ctx.services.get("model")!;
  expect(installed.truth.stablecoins.state).toBe("current");
  expect(installed.readings.psi.lit).toBe(true);
  expect(installed.readings.stormFlags).toHaveLength(1);
  vi.spyOn(sim, "pathRequests").mockReturnValue({ now: [], soon: [] }); // cached paths cannot guard freshness
  const reset = vi.spyOn(sim, "resetHistory");
  const pose = structuredClone(sim.pose.position), revision = system.readiness.revision;
  const hide = (hidden: boolean) => { Object.defineProperty(document, "hidden", { configurable: true, value: hidden }); document.dispatchEvent(new Event("visibilitychange")); };
  hide(true);
  let complete!: (fleet: PreparedFleet) => void;
  const preparing = vi.spyOn(fleetPreparation(ctx), "prepareFleet").mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  state.feed!.publish(payloads);
  await vi.advanceTimersByTimeAsync(0);
  expect(preparing).toHaveBeenCalledOnce();
  vi.setSystemTime(TRUTH_NOW + 6 * 3600_000);
  if (refreshed) {
    state.feed!.publish(Object.fromEntries(Object.entries(payloads).map(([key, snap]) => [key, {
      ...snap, fetchedAtMs: Date.now(), meta: { updatedAt: Date.now() / 1000 - 60, ageSeconds: 60, status: "fresh" },
    }])) as HarbourPayloads);
    expect(allTruth(state.feed!.payloads, Date.now()).stablecoins.state).toBe("current");
  }
  hide(false);
  const at = Date.now();
  system.update({ nowMs: at, delta: 0, elapsed: 0 } as FrameState, ctx);
  const aged = ctx.services.get("model")!;
  expect(aged.truth).toEqual(allTruth(payloads, at));
  expect(aged.truth.stablecoins.state).toBe("stale");
  expect(sim.model).toBe(aged);
  expect(system.readiness.revision).toBe(revision);
  expect(deriveTargets({ model: aged, stablecoinsAttempted: true, chainsChange7d: payloads.chains?.data?.globalChange7dPct })).toMatchObject({
    fog: true, psi: { lit: false }, sea: null, weather: null, cones: null, stormFlags: [], tide: { pct: null }, flows: { available: false },
  });
  expect(aged.readings.psi.lit).toBe(false);
  expect(aged.readings.flows.stale).toBe(true);
  expect(aged.boats[0].stormSignal).toBeNull();
  expect(sim.pose.position).toEqual(pose);
  if (!reduced) system.update({ nowMs: at + 125, delta: 0, elapsed: 0 } as FrameState, ctx);
  system.update({ nowMs: at + 250, delta: 0, elapsed: 0 } as FrameState, ctx);
  expect(sim.resumeOpacity).toBe(1);
  expect(sim.resumeHolding).toBe(false);
  expect(reset).toHaveBeenCalledOnce();
  const commit = vi.fn();
  complete({ revision: revision + 1, commit, dispose() {} });
  for (let i = 0; i < 16; i++) await Promise.resolve();
  expect(commit).not.toHaveBeenCalled(); // an old in-flight candidate cannot resurrect current truth
  expect(ctx.services.get("model")!.truth.stablecoins.state).toBe("stale");
});
});

const staticOpts = { pieredChains: PIERED, dead: [] };
function boatPose(p: PoseBuffer, i: number) {
  return Object.fromEntries(Object.entries(p).filter(([, v]) => ArrayBuffer.isView(v)).map(([k, v]) => {
    const values = v as Float32Array, stride = values.length / p.count;
    return [k, [...values.slice(i * stride, (i + 1) * stride)]];
  }));
}
describe("truthful static snapshot changes", () => {
  it("settles depeg, recovery, launch, death and stale updates without voyages or replayed ceremonies", () => {
    const layout = makeLayout({ berthsPerClass: 3 }), coins = makeCoins({ n: 6 });
    const model = buildHarbourModel(makePayloads({ coins }), T0_MS, staticOpts);
    const sim = new HarbourSim(model, layout, T0_MS, null, buildPlan);
    const events = vi.fn(); sim.onEvent(events);
    const before = structuredClone(sim.poseAt(T0_MS));
    sim.settleMotion(T0_MS);
    const id = model.boats[0].id;
    const depeg = buildHarbourModel(makePayloads({ coins, depegIds: [id] }), T0_MS, staticOpts);
    sim.setModel(depeg, T0_MS, undefined, true); sim.poseAt(T0_MS);
    expect(sim.slotOf(sim.indexOf(id))?.kind).toBe("shoals");
    expect([...sim.pose.event]).toEqual(Array(6).fill(0));
    for (let i = 1; i < sim.pose.count; i++) expect(boatPose(sim.pose, i)).toEqual(boatPose(before, i));
    sim.setModel(model, T0_MS, undefined, true); sim.poseAt(T0_MS);
    expect(sim.slotOf(sim.indexOf(id))?.kind).not.toBe("shoals");
    const fresh = { ...coins[2], id: "new-coin", symbol: "NEW" };
    const launch = buildHarbourModel(makePayloads({ coins: [...coins, fresh] }), T0_MS, staticOpts);
    sim.setModel(launch, T0_MS, undefined, true); sim.poseAt(T0_MS);
    expect(sim.pose.event[sim.indexOf(fresh.id)]).toBe(0);
    expect(sim.pose.speed[sim.indexOf(fresh.id)]).toBe(0);
    const dead = { ...launch, planKey: launch.planKey + "#death", boats: launch.boats.map((b) => b.id === id ? { ...b, state: "wrecked" as const } : b) };
    sim.setModel(dead, T0_MS, undefined, true); sim.poseAt(T0_MS);
    expect(sim.slotOf(sim.indexOf(id))?.kind).toBe("wreck");
    const stale = { ...dead, truth: { ...dead.truth, stablecoins: { ...dead.truth.stablecoins, state: "stale" as const } } };
    sim.setModel(stale, T0_MS, undefined, true); sim.poseAt(T0_MS);
    expect(sim.frozen).toBe(true);
    expect([...sim.pose.event]).toEqual(Array(7).fill(0));
    expect(events).not.toHaveBeenCalled();
  });

  it("resumes unchanged ordinary poses on the held clock without constructing rejoin voyages", () => {
    const model = buildHarbourModel(makePayloads({ n: 6 }), T0_MS, staticOpts);
    const sim = new HarbourSim(model, makeLayout({ berthsPerClass: 3 }), T0_MS, null, buildPlan);
    const before = structuredClone(sim.poseAt(T0_MS));
    sim.settleMotion(T0_MS);
    expect(sim.poseAt(T0_MS)).toEqual(before);
    sim.resumeMotion(T0_MS);
    expect(sim.poseAt(T0_MS)).toEqual(before);
    expect(sim.stats.voyages).toBe(0);
  });

  it("settles a changed circuit while preserving every unaffected held pose", () => {
    const model = buildHarbourModel(makePayloads({ n: 6 }), T0_MS, staticOpts);
    const sim = new HarbourSim(model, makeLayout({ berthsPerClass: 3 }), T0_MS, null, buildPlan);
    const before = structuredClone(sim.poseAt(T0_MS));
    const victim = model.boats.findIndex((b) => b.state === "circuit");
    expect(victim).toBeGreaterThanOrEqual(0);
    const changed = { ...model, planKey: model.planKey + "#circuit", boats: model.boats.map((b, i) => i === victim ? { ...b, circuit: [...b.circuit].reverse() } : b) };
    sim.settleMotion(T0_MS); sim.setModel(changed, T0_MS, undefined, true); sim.poseAt(T0_MS);
    expect(sim.pose.speed[victim]).toBe(0); expect(sim.pose.event[victim]).toBe(0);
    for (let i = 0; i < sim.pose.count; i++) if (i !== victim) expect(boatPose(sim.pose, i)).toEqual(boatPose(before, i));
    const occupied = [...sim.pose.slot].filter((slot) => slot >= 0);
    expect(new Set(occupied).size).toBe(occupied.length);
  });
});
