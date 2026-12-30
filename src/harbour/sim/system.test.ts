import type { Services } from "../engine/services";
import { deferred } from "../engine/deferred";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { EngineContext, FrameState } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import { FleetPreparation, fleetPreparation, workerPlanFingerprint, type PreparedFleet } from "../fleet/preparation";
import { DataSystem } from "./system";
import { loadSdfCoast } from "../ocean/sdf-image";

type Payloads = Record<string, { data: { count: number } | null; fetchedAtMs: number; error?: string }>;
interface Model { boats: unknown[]; hasFleet: boolean; planKey: string; truth: { stablecoins: { state: string } }; readings: Record<string, number | null> }
interface Feed { payloads: Payloads; publish(key: string, count?: number | null): void }
interface Sim { model: Model; plan: { key: string }; pose: { count: number }; setModel: Mock; poseAt: Mock }
interface Warm { done: Promise<void>; prepare: Mock; paths?: Mock; stop: Mock }
const state = vi.hoisted(() => ({ feed: null as Feed | null, warm: null as Warm | null, sims: [] as Sim[], simFields: [] as unknown[], buildError: false, builds: 0, fail: null as ((error: Error) => void) | null }));
vi.mock("../data/fetch", () => ({ HarbourFeed: class {
  payloads: Payloads = {};
  listener: (payloads: Payloads, key: string) => void = () => {};
  constructor() { state.feed = this; }
  subscribe(fn: (payloads: Payloads, key: string) => void) { this.listener = fn; }
  start() { return new Promise<void>(() => {}); }
  stop() {}
  publish(key: string, count: number | null = 2) {
    this.payloads[key] = { data: count === null ? null : { count }, fetchedAtMs: Date.now(), ...(count === null ? { error: "unavailable" } : {}) };
    this.listener(this.payloads, key);
  }
} }));
vi.mock("../model/build", () => ({ buildHarbourModel: (payloads: Payloads, nowMs: number): Model => {
  if (state.buildError) throw new Error("bad model");
  state.builds++;
  const reading = (key: string) => payloads[key]?.data?.count ?? null;
  // A safety-grade count of 1 models a dynamic tokenized-fund row moving a coin to Reserve Anchorage.
  const fundReclass = payloads.safetyGrades?.data?.count === 1;
  const fleetCount = payloads.stablecoins?.data?.count ?? 0;
  return ({
  boats: Array.from({ length: fleetCount }),
  planKey: `${fleetCount}${fundReclass ? "#reserve" : ""}`,
  hasFleet: !!payloads.stablecoins?.data,
  truth: { stablecoins: { state: !payloads.stablecoins?.data ? "unavailable" : nowMs - payloads.stablecoins.fetchedAtMs > 40_000 ? "stale" : "current" } },
  readings: { stress: reading("stress"), mintBurn: reading("mintBurn"), safetyGrades: reading("safetyGrades") },
}); } }));
vi.mock("../model/truth", () => ({ allTruth: (payloads: Payloads, nowMs: number) => ({ stablecoins: { state: !payloads.stablecoins?.data ? "unavailable" : nowMs - payloads.stablecoins.fetchedAtMs > 40_000 ? "stale" : "current" } }) }));
vi.mock("../ocean/sdf-image", () => ({ loadSdfImage: vi.fn(), loadSdfCoast: vi.fn() }));
vi.mock("../engine/motion", () => ({ ensureMotionService: () => ({ reduced: false, subscribe: () => () => {} }) }));
vi.mock("./debug-markers", () => ({ SimDebugMarkers: class {} }));
vi.mock("./warm-legs", () => ({ warmLegsOffThread: (_layout: unknown, _coast: unknown, onError: (error: Error) => void) => {
  state.fail = onError;
  return state.warm;
} }));
vi.mock("./sim", () => ({ PH_APPROACHING: 3, PH_DOCKED: 0, PH_MOORED: 4, HarbourSim: class {
  model: Model;
  pose = { count: 0 };
  plan: { key: string };
  setModel = vi.fn((model: Model) => { this.model = model; this.plan = { key: model.planKey }; this.pose.count = model.boats.length; });
  setStale = vi.fn();
  transaction(apply: () => void) {
    const { model, plan } = this;
    try { apply(); } catch (error) { this.model = model; this.plan = plan; this.pose.count = model.boats.length; throw error; }
    return () => {};
  }
  poseAt = vi.fn(() => this.pose);
  constructor(model: Model, _layout?: unknown, _nowMs?: number, _coast?: unknown, _planner?: unknown, fields?: unknown) {
    this.model = model; this.plan = { key: model.planKey }; state.sims.push(this); state.simFields.push(fields);
  }
  knownPlainPaths() { return []; }
  adoptionRequests() { return []; }
  resumeOpacity = 1;
  planRevision = 1;
  seedPaths = vi.fn();
  pathRequests = vi.fn(() => ({ now: [], soon: [] }));
  resetHistory = vi.fn();
  settleMotion() {}
  resumeMotion() {}
} }));

const frame = { nowMs: 100, elapsed: 0, delta: 0 } as FrameState;
let system: DataSystem, ctx: EngineContext;
let warm: { promise: Promise<void>; resolve(value: void): void; reject(error: Error): void };
let paths: { promise: Promise<object>; resolve(value: object): void; reject(error: Error): void };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal("navigator", { onLine: true });
  state.sims.length = 0;
  state.simFields.length = 0;
  vi.mocked(loadSdfCoast).mockReset();
  state.fail = null;
  state.buildError = false;
  warm = deferred<void>(); paths = deferred<object>();
  state.warm = { done: warm.promise, prepare: vi.fn(() => paths.promise), stop: vi.fn() };
  system = new DataSystem();
  ctx = { services: new Map([["layout", { piers: [] }]]) as unknown as Services } as unknown as EngineContext;
  fleetPreparation(ctx).register(async (_model, _plan, revision) => ({ revision, commit() {}, dispose() {} }));
});
afterEach(() => { system.dispose(ctx); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function begin() {
  await system.init(ctx);
  state.feed!.publish("stablecoins"); state.feed!.publish("pegSummary");
}
async function flush() { for (let i = 0; i < 16; i++) await Promise.resolve(); }
async function settle() { await vi.runOnlyPendingTimersAsync(); await flush(); }
async function startPreparation() { warm.resolve(); await flush(); await vi.runOnlyPendingTimersAsync(); }
async function ready() { await begin(); await startPreparation(); paths.resolve({}); await flush(); }
function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("single-owner prepared adoption", () => {
  it("builds the sim locally on boot without awaiting the background worker's layout or fields", async () => {
    await system.init(ctx); // the worker's done promise stays pending throughout init
    expect(state.sims).toHaveLength(1);
    expect(state.simFields).toEqual([undefined]);
    expect(ctx.services.get("sim")).toBe(state.sims[0]);
    expect(state.warm!.prepare).not.toHaveBeenCalled();
  });

  it("starts the coast SDF decode in prepareResources and shares it with init", async () => {
    const layout = {
      piers: [], sea: { sdf: "/harbour/sea-sdf.bin.br", bounds: [0, 0, 10, 10] as [number, number, number, number] },
    } as unknown as HarbourLayout;
    ctx.services.set("layout", layout);
    const coast = deferred<{ coast: Uint8Array; width: number; height: number } | null>();
    vi.mocked(loadSdfCoast).mockReturnValue(coast.promise);
    const resources = system.prepareResources!(ctx);
    expect(loadSdfCoast).toHaveBeenCalledExactlyOnceWith(ctx, "/harbour/sea-sdf.bin.br");
    coast.resolve({ coast: Uint8Array.of(1, 2, 3, 4), width: 2, height: 2 });
    await resources;
    await system.init(ctx);
    expect(loadSdfCoast).toHaveBeenCalledOnce();
    expect(state.sims).toHaveLength(1);
    expect(ctx.services.get("sim")).toBe(state.sims[0]);
  });

  it("publishes an unavailable empty model when no layout can start the simulation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    ctx.services.delete("layout");
    await system.init(ctx);
    expect(ctx.services.get("model")).toMatchObject({ boats: [], hasFleet: false });
    expect(ctx.services.get("simulation-status")).toMatchObject({ unavailable: true });
    expect(ctx.services.get("readiness")).toEqual({ revision: 0, boats: 0, prepared: false });
    expect(ctx.services.has("feed")).toBe(false); expect(ctx.services.has("sim")).toBe(false);
    system.update(frame, ctx);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("never installs or poses dirty data in a frame before warmup or while required paths are pending", async () => {
    await begin();
    const sim = ctx.services.get("sim")!;
    const readiness = ctx.services.get("readiness");
    system.update(frame, ctx);
    expect(sim.setModel).not.toHaveBeenCalled(); expect(sim.poseAt).not.toHaveBeenCalled();
    expect(readiness).toEqual({ revision: 0, boats: 0, prepared: false });
    await startPreparation();
    expect(state.warm!.prepare).toHaveBeenCalledOnce();
    system.update(frame, ctx);
    expect(sim.setModel).not.toHaveBeenCalled();
    expect(ctx.services.get("model")).toMatchObject({ boats: [] });
    paths.resolve({}); await flush();
    expect(sim.setModel).toHaveBeenCalledOnce();
    expect(ctx.services.get("model")).toBe(sim.model);
    expect(ctx.services.get("readiness")).toBe(readiness);
    expect(readiness).toEqual({ revision: 1, boats: 2, prepared: true });
    const poses = vi.mocked(sim.poseAt).mock.calls.length;
    system.update(frame, ctx);
    expect(sim.poseAt).toHaveBeenCalledTimes(poses);
  });

  it("requires both essential settlements but not the other five endpoints", async () => {
    await system.init(ctx); state.feed!.publish("stablecoins");
    await startPreparation(); expect(state.warm!.prepare).not.toHaveBeenCalled();
    state.feed!.publish("pegSummary", null); await vi.runOnlyPendingTimersAsync();
    expect(state.warm!.prepare).toHaveBeenCalledOnce();
    paths.resolve({}); await flush();
    expect(system.readiness.prepared).toBe(true);
  });

  it("publishes an honest prepared empty/error revision", async () => {
    await system.init(ctx); state.feed!.publish("stablecoins", null); state.feed!.publish("pegSummary", null);
    await startPreparation();
    expect(system.readiness).toEqual({ revision: 1, boats: 0, prepared: true });
    expect(state.warm!.prepare).not.toHaveBeenCalled();
  });

  it("coalesces delayed optional snapshots during the worker wait into one plan and one first revision", async () => {
    const commits: number[] = [];
    const bridge = new FleetPreparation();
    ctx.services.set("fleet-preparation", bridge);
    bridge.register(async (_model, _plan, revision) => ({ revision, commit() { commits.push(revision); }, dispose() {} }));
    await begin(); await startPreparation();
    state.feed!.publish("safetyGrades", 3);
    state.feed!.publish("stress", 4);
    state.feed!.publish("mintBurn", 5);
    expect(state.warm!.prepare).toHaveBeenCalledOnce();
    paths.resolve({}); await flush();
    await settle();
    expect(state.warm!.prepare).toHaveBeenCalledOnce();
    expect(commits).toEqual([1]);
    expect(system.readiness).toEqual({ revision: 1, boats: 2, prepared: true });
    expect(ctx.services.get("model")).toMatchObject({ readings: { safetyGrades: 3, stress: 4, mintBurn: 5 } });
  });

  it("keeps a waiting candidate immutable on optional snapshots and releases the content refresh after first render", async () => {
    const commits: number[] = [];
    const bridge = new FleetPreparation();
    ctx.services.set("fleet-preparation", bridge);
    await ready();
    expect(state.warm!.prepare).toHaveBeenCalledOnce();
    state.feed!.publish("safetyGrades", 3);
    state.feed!.publish("stress", 4);
    state.feed!.publish("mintBurn", 5);
    await settle();
    expect(system.readiness.prepared).toBe(false);

    const staging = deferred<void>();
    let calls = 0;
    bridge.register(async (_model, _plan, revision) => {
      calls++;
      if (calls === 1) await staging.promise;
      return { revision, commit() { commits.push(revision); }, dispose() {} };
    });
    await flush();
    expect(calls).toBe(1);
    state.feed!.publish("stress", 6);
    await settle();
    expect(system.readiness.prepared).toBe(false);
    expect(state.warm!.prepare).toHaveBeenCalledOnce();

    staging.resolve(); await flush();
    expect(commits).toEqual([1]);
    expect(system.readiness).toEqual({ revision: 1, boats: 2, prepared: true });
    expect(ctx.services.get("model")).toMatchObject({ readings: { safetyGrades: null, stress: null, mintBurn: null } });
    const snapshot = ctx.services.get("model-payloads")!;
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(snapshot.stress).toBeUndefined();
    await settle();
    expect(system.readiness.revision).toBe(1);
    expect(commits).toEqual([1]);
    expect(state.warm!.prepare).toHaveBeenCalledOnce();

    ctx.services.set("fleet-frame", { revision: 1, boats: 2, drawn: 2 });
    system.update(frame, ctx);
    await settle();
    expect(state.warm!.prepare).toHaveBeenCalledOnce();
    expect(commits).toEqual([1, 2]);
    expect(system.readiness).toEqual({ revision: 2, boats: 2, prepared: true });
    expect(ctx.services.get("model")).toMatchObject({ readings: { safetyGrades: 3, stress: 6, mintBurn: 5 } });
    expect(ctx.services.get("model-payloads")?.stress).toBe(state.feed!.payloads.stress);
    expect(snapshot.stress).toBeUndefined();
  });

  it("releases content-deferred updates after the 3s partial-fleet wait once the committed revision renders", async () => {
    await ready();
    expect(system.readiness).toEqual({ revision: 1, boats: 2, prepared: true });
    state.feed!.publish("safetyGrades", 3);
    await settle();
    expect(system.readiness.revision).toBe(1);
    expect(state.warm!.prepare).toHaveBeenCalledOnce();

    ctx.services.set("fleet-frame", { revision: 1, boats: 2, drawn: 1 });
    system.update({ ...frame, nowMs: 100 }, ctx);
    await settle();
    expect(system.readiness.revision).toBe(1);

    system.update({ ...frame, nowMs: 3_100 }, ctx);
    await settle();
    expect(system.readiness.revision).toBe(1);

    system.update({ ...frame, nowMs: 3_101 }, ctx);
    await settle();
    expect(system.readiness).toEqual({ revision: 2, boats: 2, prepared: true });
    expect(ctx.services.get("model")).toMatchObject({ readings: { safetyGrades: 3 } });
    expect(state.warm!.prepare).toHaveBeenCalledOnce();
  });

  it("re-checks truth freshness while content updates wait for first render", async () => {
    await ready();
    expect(system.readiness).toEqual({ revision: 1, boats: 2, prepared: true });
    state.feed!.publish("safetyGrades", 3);
    await settle();
    expect(system.readiness.revision).toBe(1);

    const later = Date.now() + 50_000;
    vi.setSystemTime(later);
    system.update({ ...frame, nowMs: later }, ctx);
    await settle();
    expect(system.readiness.revision).toBe(2);
    expect(ctx.services.get("model")).toMatchObject({ truth: { stablecoins: { state: "stale" } }, readings: { safetyGrades: 3 } });
  });

  it("treats a late tokenized-fund safety grade as structural even before first render", async () => {
    const commits: number[] = [];
    const bridge = new FleetPreparation();
    ctx.services.set("fleet-preparation", bridge);
    bridge.register(async (_model, _plan, revision) => ({ revision, commit() { commits.push(revision); }, dispose() {} }));
    await ready();
    expect(system.readiness).toEqual({ revision: 1, boats: 2, prepared: true });
    expect(commits).toEqual([1]);
    expect(state.warm!.prepare).toHaveBeenCalledOnce();

    state.feed!.publish("safetyGrades", 1);
    await settle();
    expect(state.warm!.prepare).toHaveBeenCalledTimes(2);
    expect(commits).toEqual([1, 2]);
    expect(system.readiness).toEqual({ revision: 2, boats: 2, prepared: true });
    expect(state.sims[0].plan.key).toBe("2#reserve");
    expect(ctx.services.get("model")).toMatchObject({ readings: { safetyGrades: 1 } });
  });

  it("discards a staged candidate when a delayed tokenized-fund safety grade changes the plan", async () => {
    const commits: number[] = [];
    const staging = deferred<void>();
    let calls = 0;
    const bridge = new FleetPreparation();
    ctx.services.set("fleet-preparation", bridge);
    bridge.register(async (_model, _plan, revision) => {
      calls++;
      if (calls === 2) await staging.promise;
      return { revision, commit() { commits.push(revision); }, dispose() {} };
    });
    await ready();
    expect(commits).toEqual([1]);
    ctx.services.set("fleet-frame", { revision: 1, boats: 2, drawn: 2 });
    system.update({ ...frame, nowMs: 100 }, ctx);

    state.feed!.publish("stress", 4);
    await settle();
    expect(calls).toBe(2);
    expect(system.readiness.revision).toBe(1);

    state.feed!.publish("safetyGrades", 1);
    await flush();
    staging.resolve();
    await flush();
    await settle();
    expect(commits).toEqual([1, 2]);
    expect(system.readiness).toEqual({ revision: 2, boats: 2, prepared: true });
    expect(ctx.services.get("model")).toMatchObject({ readings: { stress: 4, safetyGrades: 1 } });
    expect(state.sims[0].plan.key).toBe("2#reserve");
    expect(state.warm!.prepare).toHaveBeenCalledTimes(2);
  });

  it("discards a superseded structural candidate and only publishes the latest fleet", async () => {
    await begin(); await startPreparation();
    const next = deferred<object>(); state.warm!.prepare.mockImplementationOnce(() => next.promise);
    state.feed!.publish("stablecoins", 3);
    paths.resolve({}); await flush();
    expect(system.readiness.prepared).toBe(false);
    expect(state.sims[0].setModel).not.toHaveBeenCalled();
    await vi.runOnlyPendingTimersAsync(); next.resolve({}); await flush();
    expect(state.sims[0].setModel).toHaveBeenCalledOnce();
    expect(system.readiness).toEqual({ revision: 1, boats: 3, prepared: true });
  });

  it("does not plan again for a nonstructural refresh and increments only installed revisions", async () => {
    await ready();
    ctx.services.set("fleet-frame", { revision: 1, boats: 2, drawn: 2 });
    system.update(frame, ctx);
    state.feed!.publish("stress"); system.update(frame, ctx);
    expect(system.readiness.revision).toBe(1);
    await vi.runOnlyPendingTimersAsync();
    expect(state.warm!.prepare).toHaveBeenCalledOnce();
    expect(system.readiness.revision).toBe(2);
  });

  it("builds a refresh's model once unless a worker wait could let newer readings in (p-hitch2)", async () => {
    await begin(); await startPreparation();
    const planned = state.builds;
    paths.resolve({}); await flush();
    expect(state.builds - planned).toBe(1); // after the worker's wait, the latest readings are built again
    ctx.services.set("fleet-frame", { revision: 1, boats: 2, drawn: 2 });
    system.update(frame, ctx);
    state.feed!.publish("stress"); system.update(frame, ctx);
    const refresh = state.builds;
    await vi.runOnlyPendingTimersAsync();
    expect(state.warm!.prepare).toHaveBeenCalledOnce();
    expect(system.readiness.revision).toBe(2);
    expect(state.builds - refresh).toBe(1);
  });

  it("does not publish late worker results after disposal", async () => {
    await begin(); await startPreparation(); system.dispose(ctx);
    paths.resolve({}); await flush();
    expect(ctx.services.has("sim")).toBe(false);
    expect(ctx.services.has("model")).toBe(false);
    expect(ctx.services.has("readiness")).toBe(false);
    expect(state.sims[0].setModel).not.toHaveBeenCalled();
  });

  it("keeps an old cancelled job from changing a remounted preparation owner", async () => {
    await begin(); await startPreparation();
    const old = paths;
    system.dispose(ctx);
    const next = deferred<object>();
    state.warm = { done: Promise.resolve(), prepare: vi.fn(() => next.promise), stop: vi.fn() };
    await system.init(ctx);
    state.feed!.publish("stablecoins", 3); state.feed!.publish("pegSummary");
    await flush(); await vi.runOnlyPendingTimersAsync();
    old.resolve({}); await flush();
    expect(system.readiness).toEqual({ revision: 0, boats: 0, prepared: false });
    expect(state.sims[1].setModel).not.toHaveBeenCalled();
    next.resolve({}); await flush();
    expect(system.readiness).toEqual({ revision: 1, boats: 3, prepared: true });
    expect(state.sims[1].setModel).toHaveBeenCalledOnce();
  });

  it("ages saved readings during recovery and installs the freshest feed after a restart", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await ready();
    state.fail!(new Error("worker crashed"));
    expect(system.status).toMatchObject({ phase: "recovering", unavailable: false, attempt: 0, reason: "crash", message: "Fleet updates paused. Showing saved readings." });
    state.feed!.publish("stablecoins", 3);
    setHidden(true);
    await vi.advanceTimersByTimeAsync(50_000);
    system.update({ ...frame, nowMs: Date.now() }, ctx);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.sims[0].model.truth.stablecoins.state).toBe("stale");
    expect(system.readiness.boats).toBe(2);
    const recovered = deferred<object>();
    state.warm = { done: Promise.resolve(), prepare: vi.fn(() => recovered.promise), stop: vi.fn() };
    setHidden(false);
    await vi.advanceTimersByTimeAsync(1001);
    state.feed!.publish("stablecoins", 4);
    recovered.resolve({}); await flush();
    await vi.advanceTimersByTimeAsync(1); await flush();
    expect(system.readiness.boats).toBe(4);
    expect(system.status).toMatchObject({ phase: "ready", unavailable: false, attempt: 0, reason: null, nextRetryAtMs: null });
  });

  it("surfaces worker failure without frame-owned fallback or false readiness", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await begin(); await startPreparation(); paths.reject(new Error("CSP refused worker")); await flush();
    system.update(frame, ctx);
    expect(warn).toHaveBeenCalledOnce();
    expect(state.sims[0].setModel).not.toHaveBeenCalled();
    expect(system.readiness.prepared).toBe(false);
    expect(ctx.services.get("simulation-status")).toMatchObject({ unavailable: true });
  });

  it("terminates failed worker startup honestly even when stablecoins succeeded", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await begin();
    const error = new Error("worker module blocked");
    state.fail!(error); warm.reject(error); await flush();
    expect(ctx.services.get("simulation-status")).toMatchObject({ unavailable: true });
    await vi.runOnlyPendingTimersAsync();
    system.update(frame, ctx);
    state.feed!.publish("stress"); await vi.runOnlyPendingTimersAsync();
    expect(warn).toHaveBeenCalledOnce();
    expect(state.warm!.prepare).not.toHaveBeenCalled();
    expect(state.sims[0].setModel).not.toHaveBeenCalled();
    expect(system.readiness).toEqual({ revision: 0, boats: 0, prepared: false });
    expect(ctx.services.get("model")).toMatchObject({ boats: [], hasFleet: false });
  });

  it("exposes the timeout reason and initial recovery copy without false fleet readiness", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await begin();
    state.fail!(Object.assign(new Error("warmup timed out"), { reason: "timeout" }));
    expect(system.status).toMatchObject({ phase: "recovering", reason: "timeout", attempt: 0, unavailable: true, message: "Fleet planning unavailable. Trying again." });
    expect(system.status.nextRetryAtMs).toBe(Date.now() + 1000);
    expect(system.readiness.prepared).toBe(false);
  });

  it("bounds each episode to three restarts at 1/5/15 seconds and permits one named manual episode", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await begin();
    const first = state.warm!;
    state.fail!(new Error("crash")); warm.reject(new Error("crash")); await flush();
    for (const [i, delay] of [1000, 5000, 15000].entries()) {
      state.warm = { done: new Promise(() => {}), prepare: vi.fn(), stop: vi.fn() };
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(system.status.attempt).toBe(i);
      await vi.advanceTimersByTimeAsync(1);
      expect(system.status.attempt).toBe(i + 1);
      state.fail!(new Error("crash"));
    }
    expect(first.stop).toHaveBeenCalled();
    expect(system.status).toMatchObject({ phase: "unavailable", attempt: 3, nextRetryAtMs: null, message: "Fleet updates paused. Retry fleet updates." });
    state.feed!.publish("stablecoins", 3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(system.status.attempt).toBe(3);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    window.dispatchEvent(new Event("offline"));
    system.status.retry(); system.status.retry();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(system.status).toMatchObject({ phase: "recovering", attempt: 0, nextRetryAtMs: null, message: "Fleet planning unavailable. Trying again." });
    state.warm = { done: new Promise(() => {}), prepare: vi.fn(), stop: vi.fn() };
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true }); window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(1);
    expect(system.status.attempt).toBe(0); // A manual episode starts with a fresh initial attempt.
    state.fail!(new Error("manual attempt failed"));
    expect(system.status.nextRetryAtMs).toBe(Date.now() + 1000);
    state.warm = { done: Promise.resolve(), prepare: vi.fn(async () => ({})), stop: vi.fn() };
    await vi.advanceTimersByTimeAsync(1001);
    expect(system.readiness.boats).toBe(3);
    expect(system.status.phase).toBe("ready");
  });

  it("does not start another owner on visibility/connectivity events during worker recovery", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await begin();
    state.fail!(new Error("crash")); warm.reject(new Error("crash")); await flush();
    const next = deferred<void>();
    state.warm = { done: next.promise, prepare: vi.fn(async () => ({})), stop: vi.fn() };
    await vi.advanceTimersByTimeAsync(1000);
    const owner = state.warm;
    window.dispatchEvent(new Event("online")); document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(system.status.attempt).toBe(1); expect(owner.stop).not.toHaveBeenCalled();
    next.resolve(); await flush(); await vi.advanceTimersByTimeAsync(1);
    expect(system.status.phase).toBe("ready");
  });

  it("ignores a superseded generation's late preparation and failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await begin(); await startPreparation();
    const oldFailure = state.fail!;
    oldFailure(new Error("lost worker"));
    state.feed!.publish("stablecoins", 3);
    const next = deferred<object>();
    state.warm = { done: Promise.resolve(), prepare: vi.fn(() => next.promise), stop: vi.fn() };
    await vi.advanceTimersByTimeAsync(1001);
    paths.resolve({}); oldFailure(new Error("late crash")); await flush();
    expect(system.readiness.prepared).toBe(false);
    next.resolve({}); await flush();
    expect(system.readiness.boats).toBe(3);
    expect(system.status.phase).toBe("ready");
    system.dispose(ctx);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ctx.services.has("simulation-status")).toBe(false);
  });
});


describe("model-build failure containment", () => {
  it("releases preparation and accepts a good refresh without declaring the worker broken", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await ready();
    const installed = ctx.services.get("model");
    const poses = state.sims[0].poseAt.mock.calls.length;
    ctx.services.set("fleet-frame", { revision: 1, boats: 2, drawn: 2 });
    system.update(frame, ctx);
    state.buildError = true;
    state.feed!.publish("stress"); await vi.runOnlyPendingTimersAsync();
    expect(ctx.services.get("model")).toBe(installed);
    expect(state.sims[0].poseAt).toHaveBeenCalledTimes(poses);
    expect(warn).toHaveBeenCalledWith("[harbour] model-build unavailable", expect.any(Error));
    state.buildError = false;
    state.feed!.publish("stablecoins", 3); await settle();
    expect(state.warm!.prepare).toHaveBeenCalledTimes(2);
    expect(state.sims[0].model.boats).toHaveLength(3);
    expect(system.readiness.prepared).toBe(true);
  });
});

describe("fleet publication barrier", () => {
  it("waits for rendering preparation before installing model/sim/readiness together", async () => {
    const bridge = new FleetPreparation(), rendering = deferred<PreparedFleet>(), commit = vi.fn(), dispose = vi.fn();
    ctx.services.set("fleet-preparation", bridge);
    bridge.register(async () => rendering.promise);
    await ready();
    expect(state.sims[0].setModel).not.toHaveBeenCalled(); expect(system.readiness.prepared).toBe(false);
    rendering.resolve({ revision: 1, commit, dispose }); await flush();
    expect(state.sims[0].setModel).toHaveBeenCalledOnce(); expect(commit).toHaveBeenCalledOnce(); expect(dispose).toHaveBeenCalledOnce();
    expect(system.readiness).toEqual({ revision: 1, boats: 2, prepared: true });
  });

  it("disposes a superseded render delta without publishing that revision", async () => {
    const bridge = new FleetPreparation(), rendering = deferred<PreparedFleet>(), commit = vi.fn(), dispose = vi.fn();
    ctx.services.set("fleet-preparation", bridge);
    bridge.register(async () => rendering.promise);
    await ready();
    state.feed!.publish("stablecoins", 3);
    rendering.resolve({ revision: 1, commit, dispose }); await flush();
    expect(state.sims[0].setModel).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); expect(dispose).toHaveBeenCalledOnce();
    expect(system.readiness.prepared).toBe(false);
  });
});

describe("ongoing paths and tab return", () => {
  it("discards a late path reply after a newer plan is installed", async () => {
    await ready();
    const sim = ctx.services.get("sim")!;
    const reply = deferred<{ planRevision: number; layoutKey: string; paths: [] }>();
    state.warm!.paths = vi.fn(() => reply.promise);
    vi.mocked(sim.pathRequests).mockReturnValue({ now: [[0, 1, "medium", 0]], soon: [] });
    system.update(frame, ctx);
    expect(state.warm!.paths).toHaveBeenCalledOnce();
    state.feed!.publish("stablecoins", 3); await settle();
    reply.resolve({ planRevision: 1, layoutKey: "2", paths: [] }); await flush();
    expect(sim.seedPaths).not.toHaveBeenCalled();
  });

  it.each([1000, 21_600_000])("conceals a %i ms UTC catch-up with a 250 ms fade and one history reset", async (hiddenMs) => {
    await ready();
    const sim = ctx.services.get("sim")!;
    setHidden(true);
    vi.setSystemTime(Date.now() + hiddenMs);
    setHidden(false);
    const at = Date.now(), before = vi.mocked(sim.poseAt).mock.calls.length;
    const captured = ctx.services.get("model-payloads");
    system.update({ ...frame, nowMs: at }, ctx);
    system.update({ ...frame, nowMs: at + 100 }, ctx);
    if (hiddenMs > 40_000) {
      expect(sim.setStale).toHaveBeenCalledWith(true, at);
      expect(ctx.services.get("model-payloads")).toBe(captured);
    }
    expect(sim.poseAt).toHaveBeenCalledTimes(before);
    expect(sim.resumeOpacity).toBeCloseTo(0.2);
    vi.mocked(sim.pathRequests).mockReturnValue({ now: [[0, 1, "medium", 0]], soon: [] });
    system.update({ ...frame, nowMs: at + 125 }, ctx);
    expect(sim.resetHistory).toHaveBeenCalledOnce(); expect(sim.resumeOpacity).toBe(0);
    expect(sim.poseAt).toHaveBeenLastCalledWith(at + 125);
    system.update({ ...frame, nowMs: at + 250 }, ctx);
    expect(sim.resumeOpacity).toBe(1); expect(sim.resetHistory).toHaveBeenCalledOnce();
  });
});

it.each(["revision", "layout", "valid"])("checks %s identity before adopting a route refill", async (kind) => {
  await ready();
  const sim = ctx.services.get("sim")!;
  state.warm!.paths = vi.fn(async () => ({ planRevision: kind === "revision" ? 999 : sim.planRevision, layoutKey: kind === "layout" ? "wrong" : sim.plan.key, paths: [] }));
  vi.mocked(sim.pathRequests).mockReturnValue({ now: [[0, 1, "medium", 0]], soon: [] });
  system.update(frame, ctx); await flush();
  expect(sim.seedPaths).toHaveBeenCalledTimes(kind === "valid" ? 1 : 0);
});

it("gives a restarted worker the installed plan even when the feed has not changed", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await ready();
  state.fail!(new Error("lost worker"));
  const prepare = vi.fn(async () => ({}));
  state.warm = { done: Promise.resolve(), prepare, stop: vi.fn() };
  await vi.advanceTimersByTimeAsync(1001); await flush();
  expect(prepare).toHaveBeenCalledOnce();
  expect(system.status.phase).toBe("ready"); expect(system.readiness.boats).toBe(2);
});

it("restores full presence when hidden again during a return fade", async () => {
  await ready();
  const sim = ctx.services.get("sim")!;
  setHidden(true); setHidden(false);
  const now = Date.now(); system.update({ ...frame, nowMs: now }, ctx); system.update({ ...frame, nowMs: now + 100 }, ctx);
  expect(sim.resumeOpacity).toBeCloseTo(0.2);
  setHidden(true); expect(sim.resumeOpacity).toBe(1);
});

describe("worker plan fingerprint", () => {
  it("includes shoals eligibility that planKey deliberately keeps stable", () => {
    const fingerprint = (states: string[]) => workerPlanFingerprint({ planKey: "same", boats: states.map((state) => ({ state })) } as never);
    expect(fingerprint(["circuit", "circuit"])).not.toBe(fingerprint(["circuit", "shoals"]));
    expect(fingerprint(["shoals", "circuit"])).not.toBe(fingerprint(["circuit", "shoals"]));
  });
});

it("rejects superseded fleet candidates and resyncs a throwing commit without publishing a split revision", async () => {
  const bridge = new FleetPreparation();
  ctx.services.set("fleet-preparation", bridge);
  const commit = vi.fn().mockImplementationOnce(() => { throw new Error("lost fleet"); });
  let attempts = 0;
  bridge.register(async (_model, _plan, revision) => ({ revision, canCommit: () => ++attempts > 1, commit, dispose() {} }));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await ready();
  expect(state.sims[0].setModel).not.toHaveBeenCalled();
  const initial = ctx.services.get("model");
  await settle();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(system.readiness.revision).toBe(0);
  expect(state.sims[0].model).toBe(initial);
  expect(ctx.services.get("model")).toBe(initial);
  expect(ctx.services.get("model-payloads")).toEqual({});
  await settle();
  expect(commit).toHaveBeenCalledTimes(2);
  expect(system.readiness.revision).toBe(1);
  expect(ctx.services.get("model")).toBe(state.sims[0].model);
});

/** A renderer that will not take the fleet while `fails` says so. */
function commitWith(fails: () => boolean) {
  const bridge = new FleetPreparation(), commit = vi.fn(() => { if (fails()) throw new Error("no fleet program"); });
  ctx.services.set("fleet-preparation", bridge);
  bridge.register(async (_model, _plan, revision) => ({ revision, commit, dispose() {} }));
  return commit;
}

describe("bounded adoption retries (A08)", () => {
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); });

  it("retries a commit that always throws after 1, 5 and 15 s, then waits for newer inputs or a manual retry", async () => {
    const commit = commitWith(() => true);
    await begin(); await startPreparation(); paths.resolve({}); await flush();
    expect(commit).toHaveBeenCalledTimes(1);
    for (const [i, delay] of [1000, 5000, 15000].entries()) {
      expect(system.status).toMatchObject({ phase: "recovering", reason: null, attempt: i, nextRetryAtMs: Date.now() + delay, unavailable: true, message: "Fleet planning unavailable. Trying again." });
      await vi.advanceTimersByTimeAsync(delay - 1);
      for (let k = 0; k < 5; k++) system.update({ ...frame, nowMs: Date.now() }, ctx); // frames ask for no extra tries
      expect(commit).toHaveBeenCalledTimes(i + 1);
      await vi.advanceTimersByTimeAsync(1); await flush();
      expect(commit).toHaveBeenCalledTimes(i + 2);
    }
    expect(system.status).toMatchObject({ phase: "unavailable", attempt: 3, nextRetryAtMs: null, message: "Fleet updates paused. Retry fleet updates." });
    await vi.advanceTimersByTimeAsync(600_000);
    system.update({ ...frame, nowMs: Date.now() }, ctx);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(commit).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
    expect(system.readiness).toEqual({ revision: 0, boats: 0, prepared: false });
    // newer inputs are tried at once, with their own retries
    state.feed!.publish("stablecoins", 3);
    expect(system.status).toMatchObject({ phase: "recovering", attempt: 0, nextRetryAtMs: null });
    await vi.advanceTimersByTimeAsync(0); await flush();
    expect(commit).toHaveBeenCalledTimes(5);
    expect(system.status).toMatchObject({ phase: "recovering", attempt: 0, nextRetryAtMs: Date.now() + 1000 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commit).toHaveBeenCalledTimes(8);
    expect(system.status.phase).toBe("unavailable");
    // and by hand, without another worker
    const owner = state.warm!;
    system.status.retry();
    expect(system.status).toMatchObject({ phase: "recovering", attempt: 0 });
    await vi.advanceTimersByTimeAsync(0); await flush();
    expect(commit).toHaveBeenCalledTimes(9);
    expect(owner.stop).not.toHaveBeenCalled();
  });

  it("keeps the installed revision while a newer one fails, and is ready again once it installs", async () => {
    let broken = false;
    const commit = commitWith(() => broken);
    await ready();
    const model = ctx.services.get("model"), payloads = ctx.services.get("model-payloads");
    expect(system.readiness.revision).toBe(1);
    broken = true;
    state.feed!.publish("stablecoins", 3);
    await vi.advanceTimersByTimeAsync(0); await flush();
    expect(commit).toHaveBeenCalledTimes(2);
    expect(system.status).toMatchObject({ phase: "recovering", unavailable: false, message: "Fleet updates paused. Showing saved readings." });
    expect(ctx.services.get("model")).toBe(model);
    expect(ctx.services.get("model-payloads")).toBe(payloads);
    expect(state.sims[0].model).toBe(model);
    expect(system.readiness).toEqual({ revision: 1, boats: 2, prepared: true });
    broken = false;
    await vi.advanceTimersByTimeAsync(1000); await flush();
    expect(system.readiness).toEqual({ revision: 2, boats: 3, prepared: true });
    expect(system.status).toMatchObject({ phase: "ready", attempt: 0, nextRetryAtMs: null, message: "" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commit).toHaveBeenCalledTimes(3);
  });

  it("holds the retry while hidden, and drops it on disposal", async () => {
    const commit = commitWith(() => true);
    await begin(); await startPreparation(); paths.resolve({}); await flush();
    setHidden(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commit).toHaveBeenCalledTimes(1);
    setHidden(false);
    await vi.advanceTimersByTimeAsync(1000); await flush();
    expect(commit).toHaveBeenCalledTimes(2);
    system.dispose(ctx);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commit).toHaveBeenCalledTimes(2);
  });
});

it("names the revision that stays partial for 3 s, and forgets it when a newer one is installed (A09)", async () => {
  Object.assign(ctx, { assets: { decorationsReady: false } });
  await ready();
  const posed = { revision: 0, boats: 1, drawn: 1 };
  ctx.services.set("fleet-frame", posed);
  const at = (nowMs: number) => { system.update({ ...frame, nowMs }, ctx); return system.readiness.partialRevision; };
  expect(at(0)).toBeUndefined(); expect(at(5_000)).toBeUndefined(); // another revision's frames never count
  posed.revision = 1;
  expect(at(6_000)).toBeUndefined(); expect(at(9_000)).toBeUndefined();
  expect(at(9_001)).toBe(1);
  state.feed!.publish("stablecoins", 3);
  await vi.advanceTimersByTimeAsync(0); await flush();
  expect(system.readiness.revision).toBe(2);
  expect(system.readiness.partialRevision).toBeUndefined();
  expect(at(9_017)).toBeUndefined();
  posed.revision = 2;
  expect(at(10_000)).toBeUndefined(); expect(at(13_001)).toBe(2); // each revision waits its own 3 s
  posed.drawn = 3;
  expect(at(13_017)).toBeUndefined();
});
