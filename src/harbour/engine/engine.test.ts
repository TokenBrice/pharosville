import type { ServiceMap, Services } from "./services";
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { FrameProfile } from "./frame-profile";

// Real-driver capability probes are covered by graphics.test.ts; the frame/lifecycle harness has no GL context.
vi.mock("./graphics", async (importOriginal) => ({ ...(await importOriginal<typeof import("./graphics")>()), probeGraphics: vi.fn() }));
import { Engine } from "./engine";
import { CameraRig } from "./camera-rig";
import { TimeOfDay } from "./time-of-day";
import { createWorldUniforms } from "./uniforms";
import type { EngineContext, HarbourStats, RenderedFleetState, WorldSystem } from "./types";
import { ProgramPreparation } from "./prepare";
import { deferred } from "./deferred";
import { GraphicsValidity } from "./graphics";
import { BootFailure, type HarbourLifecycle } from "./failure";
import { TIERS } from "./quality";
import { QualityGovernor } from "./governor";
import type { QualitySettings } from "./quality";
import type { PreparedPrograms } from "./prepare";
import { getHarbourMaterials } from "../world/materials";
import type { FleetReadiness } from "../sim/system";
import { resetShadowSpokes, shadowSpokeUniforms } from "../beam/spokes";
import { createFleetMaterials } from "../fleet/fleet-material";
import { assembleShader } from "./shader-recipes";
import { chainedKitMaterial } from "../life/figure-kit";

interface EngineHarness {
  ctx: EngineContext;
  graphics: GraphicsValidity;
  lifecycle: HarbourLifecycle;
  lifecycleListeners: Set<(state: HarbourLifecycle) => void>;
  onLifecycle(cb: (state: HarbourLifecycle) => void): () => void;
  onContextLost(event: Event): void;
  onContextRestored(): void;
  abort(): void;
  stop(): void;
  failedFrames: number;
  stats: HarbourStats;
  firstFrameMs: number | null;
  systems: WorldSystem[];
  ready: Set<WorldSystem>;
  profile: FrameProfile | null;
  later: WorldSystem[];
  begun: Set<WorldSystem>;
  disposed: boolean;
  aborted: boolean;
  preparation: { queue: { setBooting: Mock }; prepareGroup: Mock; invalidate: Mock; invalidateWorld: Mock; prepareWorld: Mock; generation: number };
  qualityPreparation: Map<QualitySettings["tier"], Promise<void>>;
  qualityPromotion: Map<QualitySettings["tier"], { priority: string; key: string; promote(): void }>;
  qualityPrograms: Map<QualitySettings["tier"], { key: string; batch: PreparedPrograms }>;
  governor: { endQuery: Mock; end: Mock; pause: Mock; resume: Mock; reconcileDisplay: Mock; resetTiming: Mock; publish: Mock; setDeferredReady: Mock; dpr: number };
  booted: boolean;
  requestedRunning: boolean;
  running: boolean;
  clock: { last: number; elapsed: number };
  frameState: { delta: number };
  container: { clientWidth: number; clientHeight: number };
  onResize: () => void;
  start(): void;
  reconcileRunning(): void;
  init(): Promise<void>;
  post: { preparationEntries: Mock };
  prepareQuality(settings: QualitySettings, signal?: AbortSignal, priority?: "visible" | "background"): Promise<void>;
  qualityIdentity(settings: QualitySettings): string;
  warmQuality: Mock;
  initLater(): Promise<void>;
  frame(now: number): void;
  profiledFrame(now: number): void;
  printFrom: Engine["printFrom"];
  onRendered(cb: (state: RenderedFleetState) => void): () => void;
  resize(forceSystems?: boolean): void;
  dispose(): void;
}

function frameEngine() {
  const camera = new THREE.PerspectiveCamera();
  const renderer = {
    info: { reset: vi.fn(), render: { calls: 12, triangles: 34 }, memory: { textures: 3 }, programs: [{}] },
    getPixelRatio: () => 1, setDrawingBufferSize: vi.fn(),
  };
  const composer = { render: vi.fn(), setSize: vi.fn() };
  const ctx = {
    camera, renderer, composer, rig: new CameraRig(camera), timeOfDay: new TimeOfDay(),
    scene: new THREE.Scene(),
    assets: { decorationsReady: false },
    uniforms: createWorldUniforms(), services: new Map() as Services,
  } as unknown as EngineContext;
  const engine = Object.assign(Object.create(Engine.prototype), {
    ctx, container: { clientWidth: 1000, clientHeight: 700 }, width: 0, height: 0, pixelRatio: 0,
    graphics: new GraphicsValidity(), lifecycle: { state: "BOOTING", code: null }, lifecycleListeners: new Set(), failedFrames: 0, stage: "", loggedFrameErrors: new Set(), loggedListeners: new WeakSet(),
    lifetime: new AbortController(), stop: vi.fn(),
    firstFrameMs: null, startMs: 0, profile: null, clock: { last: 0, elapsed: 0 },
    frameState: { elapsed: 0, delta: 0, nowMs: 0 }, rendered: { revision: 0, boats: 0 },
    renderedListeners: new Set(), systems: [], ready: new Set(), later: [], begun: new Set(),
    disposed: false, aborted: false, preparation: { queue: { setBooting: vi.fn() }, prepareGroup: vi.fn(async () => {}), invalidate: vi.fn(), invalidateWorld: vi.fn(), prepare: vi.fn(), prepareWorld: vi.fn(), generation: 0 },
    qualityPreparation: new Map(), qualityPromotion: new Map(), qualityPrograms: new Map(), qualityWarmScheduled: false, warmQuality: vi.fn(),
    backingLimits: { width: 8192, height: 8192 }, resolutionDpr: 0,
    booted: false, requestedRunning: false, running: false, raf: 0,
    stats: { backend: "webgl2", drawCalls: 0, triangles: 0, textures: 0, programs: 0, hour: 0, systems: [], firstFrameMs: null, firstFleetFrameMs: null, renderedRevision: 0, renderedBoats: 0 },
    input: { update: vi.fn() }, post: { update: vi.fn() },
    governor: { begin: vi.fn(), endQuery: vi.fn(), end: vi.fn(), pause: vi.fn(), resume: vi.fn(), reconcileDisplay: vi.fn(() => false), resetTiming: vi.fn(), publish: vi.fn(), setDeferredReady: vi.fn(), dpr: 1, tier: "high", gpuMs: 2, gpuP50Ms: 3, gpuSamples: 30, gpuCompletedSamples: 50, gpuPendingQueries: 1, gpuDisjointSamples: 2, gpuSkippedQueries: 0 },
  }) as EngineHarness;
  engine.onResize = () => engine.resize();
  return { engine, ctx, renderer, composer };
}

const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const completeBatch = (): PreparedPrograms => ({ status: "complete", sources: new Set<THREE.Material>(), dispose: vi.fn() });
function primeBoot(engine: EngineHarness, postExtra: Record<string, unknown> = {}, prepExtra: Record<string, unknown> = {}) {
  Object.assign(engine.post, { seal: vi.fn(), preparationEntries: () => ({ entries: [], dispose: vi.fn() }), ...postExtra });
  Object.assign(engine.preparation, { stageTextures: vi.fn(), prepareWorld: vi.fn(async () => completeBatch()), adopt: vi.fn(), ...prepExtra });
}
const worldSystem = (name: string, extra: Partial<WorldSystem> = {}): WorldSystem => ({ name, init() {}, update() {}, dispose: vi.fn(), ...extra });

describe("engine preparation and rendered readiness", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { search: "", hash: "" });
    vi.stubGlobal("window", {});
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("document", { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it.each([true, false])("scopes a postcard camera to the whole frame and restores the live rig (render fails: %s)", (fail) => {
    const { engine, ctx, composer } = frameEngine();
    const { camera, rig } = ctx;
    rig.applyPreset({ target: [10, 4, -20], distance: 310, pitchDeg: 28, yawDeg: 38, fovDeg: 25 }, true);
    rig.pan(6, 4); rig.zoom(0.8);
    camera.updateMatrixWorld();
    const saved = camera.clone();
    const shot = { target: [-163, 33, -108] as [number, number, number], distance: 127, pitchDeg: 1.7, yawDeg: 40, fovDeg: 56 };
    const cancel = engine.printFrom(shot, 1.6);
    const rendered = vi.fn();
    composer.render.mockImplementationOnce(() => {
      rendered(ctx.rig.isAt(shot), camera.aspect, camera.fov, ctx.uniforms.uCameraPos.value.equals(camera.position));
      if (fail) throw new Error("render failed");
    });
    engine.frame(16);
    expect(rendered).toHaveBeenCalledWith(true, 1.6, 56, true);
    expect(engine.failedFrames).toBe(fail ? 1 : 0);
    expect(ctx.rig).toBe(rig); expect(ctx.camera).toBe(camera);
    expect(camera.matrixWorld.equals(saved.matrixWorld)).toBe(true);
    expect(camera.projectionMatrix.equals(saved.projectionMatrix)).toBe(true);
    expect(ctx.uniforms.uCameraPos.value.equals(camera.position)).toBe(true);
    expect(rig.pendingDistance).toBe(248);
    cancel();
    engine.frame(32);
    expect(camera.fov).toBe(25); expect(rig.target.x).toBeGreaterThan(10);
  });

  it("publishes terminal boot failures and cancels the lifetime before rejecting", async () => {
    const { engine } = frameEngine(), states = vi.fn(), error = new BootFailure("loading");
    Object.assign(engine, { initialize: async () => { throw error; } });
    engine.onLifecycle(states);
    await expect(engine.init()).rejects.toBe(error);
    expect(engine.preparation.queue.setBooting.mock.calls).toEqual([[true], [false]]);
    expect(engine.aborted).toBe(true);
    expect(states).toHaveBeenLastCalledWith({ state: "FAILED", code: "loading" });
  });

  it("prepares the complete target tier once, sharing idle and explicit requests and retaining their programs", async () => {
    const { engine } = frameEngine();
    engine.post.preparationEntries = vi.fn();
    const completion = deferred<PreparedPrograms>();
    const batch = completeBatch();
    engine.preparation.prepareWorld.mockReturnValue(completion.promise);
    const first = engine.prepareQuality(TIERS.low);
    expect(engine.prepareQuality(TIERS.low)).toBe(first);
    expect(engine.preparation.prepareWorld).toHaveBeenCalledExactlyOnceWith(expect.any(Function), "visible");
    expect(engine.preparation.invalidate).not.toHaveBeenCalled();
    completion.resolve(batch);
    await first;
    await engine.prepareQuality(TIERS.low);
    expect(engine.preparation.prepareWorld).toHaveBeenCalledTimes(1);
    getHarbourMaterials(engine.ctx).setLite(true);
    engine.ctx.uniforms.uFoliage.value.set(1, 0, 0, 0); // No shader change when only spring/summer weights change.
    await engine.prepareQuality(TIERS.low);
    expect(engine.preparation.prepareWorld).toHaveBeenCalledTimes(1);
    expect(engine.qualityPrograms.get("low")?.batch).toBe(batch);
    expect(batch.dispose).not.toHaveBeenCalled();
    expect(engine.post.preparationEntries).not.toHaveBeenCalled();
  });

  it("defers post-reveal warming until decoration opens and warms only distinct program identities", async () => {
    const { engine } = frameEngine();
    engine.preparation.prepareWorld.mockResolvedValue(completeBatch());
    const prepareTier = vi.fn();
    engine.ctx.services.set("ocean", { prepareTier, preparationScope: () => () => {} } as never);
    Object.assign(engine.governor, { tier: "low", auto: true, settings: TIERS.low });
    // Restore real warmQuality so first-fleet-frame recordRendered() exercises the actual production warm-up
    const realWarm = (Engine.prototype as unknown as { warmQuality: () => void }).warmQuality;
    (engine as unknown as { warmQuality: () => void }).warmQuality = realWarm;
    engine.ctx.services.set("fleet-frame", { revision: 1, boats: 10, drawn: 10 } as never);
    (engine as unknown as { recordRendered: () => void }).recordRendered();
    await Promise.resolve();
    expect(prepareTier).not.toHaveBeenCalled(); // reveal happened before decorations opened
    engine.ctx.assets.decorationsReady = true;
    (engine as unknown as { recordRendered: () => void }).recordRendered();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(prepareTier).toHaveBeenCalledWith("low");
    expect(prepareTier).not.toHaveBeenCalledWith("medium");
    expect(prepareTier).not.toHaveBeenCalledWith("high");
  });

  it("warms one full-tier batch at High (skipping Medium's identical identity) and schedules idle work", async () => {
    const { engine, ctx } = frameEngine();
    engine.preparation.prepareWorld.mockResolvedValue(completeBatch());
    const submit = vi.fn((work: () => void, options?: { priority?: string }) => { expect(options?.priority).toBe("background"); work(); return Promise.resolve(); });
    Object.assign(engine.preparation, { submit });
    Object.assign(engine.governor, { tier: "high", auto: true, settings: TIERS.high });
    const realWarm = (Engine.prototype as unknown as { warmQuality: () => void }).warmQuality;
    (engine as unknown as { warmQuality: () => void }).warmQuality = realWarm;
    ctx.assets.decorationsReady = true;
    (engine as unknown as { recordRendered: () => void }).recordRendered();
    (engine as unknown as { recordRendered: () => void }).recordRendered();
    expect(submit).toHaveBeenCalledOnce();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(engine.preparation.prepareWorld).toHaveBeenCalledTimes(2); // High (full) and Low (lite); Medium reuses High
    expect(engine.qualityPrograms.has("high")).toBe(true);
    expect(engine.qualityPrograms.has("low")).toBe(true);
    expect(engine.qualityPrograms.has("medium")).toBe(false);
  });

  it("promotes a pending background tier batch to visible when the governor requests it", async () => {
    const { engine } = frameEngine();
    const completion = deferred<PreparedPrograms>();
    let priority: unknown;
    engine.preparation.prepareWorld.mockImplementation((_scope: unknown, requestPriority: unknown) => {
      priority = requestPriority; return completion.promise;
    });
    const background = engine.prepareQuality(TIERS.low, undefined, "background");
    expect(typeof priority).toBe("function");
    expect((priority as () => string)()).toBe("background");
    const visible = engine.prepareQuality(TIERS.low);
    expect(visible).toBe(background);
    expect((priority as () => string)()).toBe("visible");
    completion.resolve(completeBatch());
    await background;
    expect(engine.qualityPrograms.get("low")?.key).toBe(engine.qualityIdentity(TIERS.low));
  });

  it("shares a pending High background batch as Medium's identical identity and promotes it visibly", async () => {
    const { engine } = frameEngine();
    const completion = deferred<PreparedPrograms>();
    let priority: unknown;
    engine.preparation.prepareWorld.mockImplementation((_scope: unknown, requestPriority: unknown) => {
      priority = requestPriority; return completion.promise;
    });
    const background = engine.prepareQuality(TIERS.high, undefined, "background");
    expect((priority as () => string)()).toBe("background");
    const medium = engine.prepareQuality(TIERS.medium);
    expect(medium).toBe(background);
    expect((priority as () => string)()).toBe("visible");
    expect(engine.preparation.prepareWorld).toHaveBeenCalledOnce();
    completion.resolve(completeBatch());
    await medium;
    expect(engine.qualityPrograms.get("medium")).toBeUndefined();
    expect(engine.qualityPrograms.get("high")?.key).toBe(engine.qualityIdentity(TIERS.medium));
  });

  it("scopes every registered v3 tier owner and invalidates on its membership generation", async () => {
    const { engine, ctx } = frameEngine();
    const calls: string[] = [];
    const owner = { preparationScope: vi.fn((lite: boolean) => { calls.push(`owner:${lite}`); return () => calls.push(`owner-restore:${lite}`); }), generation: 1 };
    const other = { preparationScope: vi.fn((lite: boolean) => { calls.push(`other:${lite}`); return () => calls.push(`other-restore:${lite}`); }) };
    Object.assign(ctx, { tierScopes: new Set([owner, other]) });
    engine.preparation.prepareWorld.mockImplementation(async (scope?: () => () => void) => {
      const restore = scope?.();
      restore?.();
      return completeBatch();
    });
    await engine.prepareQuality(TIERS.low);
    expect(calls).toEqual(["owner:true", "other:true", "other-restore:true", "owner-restore:true"]);
    owner.generation = 2;
    await engine.prepareQuality(TIERS.low);
    expect(engine.preparation.prepareWorld).toHaveBeenCalledTimes(2);
    expect(engine.qualityPrograms.get("low")?.key).toBe(engine.qualityIdentity(TIERS.low));
  });

  it("retries superseded world preparations but releases late completion after teardown", async () => {
    const { engine } = frameEngine();
    const completion = deferred<PreparedPrograms>();
    const batch = completeBatch();
    engine.preparation.prepareWorld
      .mockRejectedValueOnce(new DOMException("Season superseded", "AbortError"))
      .mockReturnValueOnce(completion.promise);
    const pending = engine.prepareQuality(TIERS.medium);
    await Promise.resolve();
    expect(engine.preparation.prepareWorld).toHaveBeenCalledTimes(2);
    engine.disposed = true;
    completion.resolve(batch);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(batch.dispose).toHaveBeenCalledOnce();
    expect(engine.qualityPrograms.size).toBe(0);
    expect(engine.qualityPreparation.size).toBe(0);
  });

  it("rejects timed-out tiers and rebuilds readiness for late materials and season generations", async () => {
    const { engine, ctx } = frameEngine();
    const partial: PreparedPrograms = { status: "timed-out", sources: new Set(), dispose: vi.fn() };
    engine.preparation.prepareWorld.mockResolvedValueOnce(partial);
    await expect(engine.prepareQuality(TIERS.low)).rejects.toThrow("timed out");
    expect(partial.dispose).toHaveBeenCalledOnce(); expect(engine.qualityPrograms.size).toBe(0);
    const complete: PreparedPrograms[] = [];
    engine.preparation.prepareWorld.mockImplementation(async () => {
      const batch = completeBatch();
      complete.push(batch);
      return batch;
    });
    await engine.prepareQuality(TIERS.low);
    const mats = getHarbourMaterials(ctx), life = chainedKitMaterial(mats, "late", { vertexHead: "", vertexPose: "", uniforms: {} });
    await engine.prepareQuality(TIERS.low);
    ctx.uniforms.uSeasonPhase.value = 0.1;
    await engine.prepareQuality(TIERS.low);
    engine.preparation.generation++;
    await engine.prepareQuality(TIERS.low);
    expect(engine.preparation.prepareWorld).toHaveBeenCalledTimes(5);
    expect(engine.qualityPrograms.size).toBe(1);
    expect(engine.qualityPrograms.get("low")?.batch).toBe(complete[3]);
    for (const batch of complete.slice(0, 3)) expect(batch.dispose).toHaveBeenCalledOnce();
    expect(complete[3].dispose).not.toHaveBeenCalled();
    life.dispose(); mats.dispose();
  });

  it("reuses all tiers across resize and DPR changes and bounds resident batches through repeated rebuilds", async () => {
    const { engine, ctx } = frameEngine();
    const batches: PreparedPrograms[] = [];
    engine.preparation.prepareWorld.mockImplementation(async () => {
      const batch = completeBatch();
      batches.push(batch);
      return batch;
    });
    const tiers = Object.values(TIERS);
    for (let i = 0; i < 60; i++) {
      const target = tiers[i % tiers.length];
      engine.container.clientWidth += 5;
      engine.container.clientHeight += 1;
      engine.governor.dpr = i % 2 ? 1 : 1.5;
      engine.resize();
      getHarbourMaterials(ctx).setLite(target.tier === "low");
      if (i % 12 === 0) engine.preparation.generation++;
      await engine.prepareQuality(target);
      expect(engine.qualityPreparation.size).toBe(0);
      expect(engine.qualityPrograms.size).toBeLessThanOrEqual(3);
    }
    expect(engine.preparation.invalidate).not.toHaveBeenCalled();
    expect(batches).toHaveLength(10); // High and Low per generation cycle; Medium reuses High's full-tier identity.
    for (const batch of batches.slice(0, -2)) expect(batch.dispose).toHaveBeenCalledOnce();
    expect(engine.qualityPrograms.get("high")?.batch).toBe(batches.at(-2));
    expect(engine.qualityPrograms.get("low")?.batch).toBe(batches.at(-1));
    expect(engine.qualityPrograms.has("medium")).toBe(false);
    for (const batch of batches.slice(-2)) expect(batch.dispose).not.toHaveBeenCalled();
  });

  it("shares a superseded tier retry and keeps the old batch until a current replacement succeeds", async () => {
    const { engine, ctx } = frameEngine();
    const old = completeBatch(), stale = completeBatch(), replacement = completeBatch(), finish = deferred<PreparedPrograms>();
    engine.preparation.prepareWorld.mockResolvedValueOnce(old)
      .mockResolvedValueOnce({ ...completeBatch(), status: "timed-out" })
      .mockResolvedValueOnce(stale).mockReturnValueOnce(finish.promise);
    await engine.prepareQuality(TIERS.high);
    engine.preparation.generation++;
    await expect(engine.prepareQuality(TIERS.high)).rejects.toThrow("timed out");
    const pending = engine.prepareQuality(TIERS.high);
    ctx.uniforms.uFoliage.value.set(0, 0, 0, 1);
    expect(engine.prepareQuality(TIERS.high)).toBe(pending);
    await Promise.resolve();
    expect(stale.dispose).toHaveBeenCalledOnce();
    expect(engine.qualityPrograms.get("high")?.batch).toBe(old);
    expect(old.dispose).not.toHaveBeenCalled();
    finish.resolve(replacement);
    await pending;
    expect(old.dispose).toHaveBeenCalledOnce();
    expect(engine.qualityPrograms.get("high")?.batch).toBe(replacement);
    expect(replacement.dispose).not.toHaveBeenCalled();
  });

  it("cancels an individual tier consumer without destroying shared preparation", async () => {
    const { engine } = frameEngine();
    const completion = deferred<PreparedPrograms>(), controller = new AbortController();
    const batch: PreparedPrograms = { status: "complete", sources: new Set(), dispose: vi.fn() };
    engine.preparation.prepareWorld.mockReturnValue(completion.promise);
    const cancelled = engine.prepareQuality(TIERS.medium, controller.signal), shared = engine.prepareQuality(TIERS.medium);
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    completion.resolve(batch); await shared;
    expect(engine.preparation.prepareWorld).toHaveBeenCalledOnce(); expect(batch.dispose).not.toHaveBeenCalled();
  });

  it("blocks rendered readiness when Three reports a link failure without throwing", () => {
    const { engine, ctx, renderer, composer } = frameEngine();
    const debug = { checkShaderErrors: false, onShaderError: null as THREE.WebGLRenderer["debug"]["onShaderError"] };
    Object.assign(renderer, { debug });
    const uninstall = engine.graphics.install(ctx.renderer), rendered = vi.fn();
    engine.onRendered(rendered);
    ctx.services.set("fleet-frame", { revision: 1, boats: 12 });
    composer.render.mockImplementationOnce(() => debug.onShaderError?.({} as WebGLRenderingContext, {} as Parameters<NonNullable<typeof debug.onShaderError>>[1], {} as WebGLShader, {} as WebGLShader));
    const states: HarbourLifecycle[] = [];
    engine.onLifecycle((state) => states.push(state));
    engine.frame(16); // boot's frame policy catches the latched link failure and enters recovery
    expect(states.at(-1)).toMatchObject({ state: "RECOVERING", code: "shader" });
    expect(engine.stats.renderedRevision).toBe(0); expect(rendered).not.toHaveBeenCalled();
    uninstall();
  });

  it.each([0, 12])("opens decoration only after the prepared revision's complete %i-boat render", (boats) => {
    const { engine, ctx, composer } = frameEngine();
    ctx.services.set("model", { hasFleet: true, boats: Array(boats).fill({}) } as ServiceMap["model"]);
    const readiness = { revision: 2, boats, prepared: false }, posed = { revision: 1, boats };
    ctx.services.set("readiness", readiness); ctx.services.set("fleet-frame", posed);
    engine.frame(16);
    expect(ctx.assets.decorationsReady).toBe(false);
    posed.revision = 2; engine.frame(32);
    expect(ctx.assets.decorationsReady).toBe(false);
    readiness.prepared = true;
    composer.render.mockImplementationOnce(() => expect(ctx.assets.decorationsReady).toBe(false));
    engine.profile = new FrameProfile(); engine.profiledFrame(48);
    expect(ctx.assets.decorationsReady).toBe(true);
  });

  it.each(["pending", "unavailable", "worker-unavailable"])("opens %s decoration two seconds after the first successful base frame", (state) => {
    vi.useFakeTimers();
    const { engine, ctx, composer } = frameEngine();
    ctx.services.set("model", { hasFleet: false, boats: [] } as unknown as ServiceMap["model"]);
    ctx.services.set("feed", { payloads: state === "unavailable" ? { stablecoins: { data: null } } : {} } as ServiceMap["feed"]);
    if (state === "worker-unavailable") {
      ctx.services.set("feed", { payloads: { stablecoins: { data: {} } } } as ServiceMap["feed"]);
      ctx.services.set("simulation-status", { unavailable: true } as ServiceMap["simulation-status"]);
    }
    vi.advanceTimersByTime(10_000);
    composer.render.mockImplementationOnce(() => { throw new Error("no base frame yet"); });
    engine.frame(16);
    vi.advanceTimersByTime(3000);
    engine.frame(32);
    vi.advanceTimersByTime(1999); engine.frame(48);
    expect(ctx.assets.decorationsReady).toBe(false);
    vi.advanceTimersByTime(1); engine.frame(64);
    expect(ctx.assets.decorationsReady).toBe(true);
  });

  it("keeps successful but unprepared or mismatched fleets ahead of decoration after the escape time", () => {
    vi.useFakeTimers();
    const { engine, ctx } = frameEngine();
    ctx.services.set("model", { hasFleet: false, boats: [] } as unknown as ServiceMap["model"]);
    ctx.services.set("feed", { payloads: { stablecoins: { data: {} } } } as ServiceMap["feed"]);
    engine.frame(16);
    vi.advanceTimersByTime(3000); engine.frame(32);
    expect(ctx.assets.decorationsReady).toBe(false);
    ctx.services.set("model", { hasFleet: true, boats: [{}] } as ServiceMap["model"]);
    ctx.services.set("readiness", { revision: 2, boats: 1, prepared: true });
    ctx.services.set("fleet-frame", { revision: 1, boats: 1 });
    engine.frame(48);
    expect(ctx.assets.decorationsReady).toBe(false);
    ctx.services.set("fleet-frame", { revision: 2, boats: 0 }); engine.frame(64);
    expect(ctx.assets.decorationsReady).toBe(false);
  });

  it("opens decoration for a prepared revision that stays partial, never for an unprepared, mismatched or superseded one (A09)", () => {
    const { engine, ctx } = frameEngine();
    ctx.services.set("model", { hasFleet: true, boats: [{}, {}, {}] } as ServiceMap["model"]);
    const readiness: FleetReadiness = { revision: 2, boats: 3, prepared: true }, posed = { revision: 2, boats: 2, drawn: 2 };
    ctx.services.set("readiness", readiness); ctx.services.set("fleet-frame", posed);
    const opens = () => { engine.frame(16); return ctx.assets.decorationsReady; };
    expect(opens()).toBe(false); // still within its wait
    readiness.partialRevision = 2; readiness.revision = 3;
    expect(opens()).toBe(false); // superseded: the old revision's wait does not count
    posed.revision = 3;
    expect(opens()).toBe(false);
    readiness.partialRevision = 3; posed.revision = 2;
    expect(opens()).toBe(false); // not the revision on screen
    posed.revision = 3; readiness.prepared = false;
    expect(opens()).toBe(false);
    readiness.prepared = true;
    expect(opens()).toBe(true);
  });

  it("publishes only composer-completed revisions, marks first fleet once, and shares the profiled path", () => {
    const { engine, ctx, composer } = frameEngine();
    const mark = vi.spyOn(performance, "mark");
    const readiness = { revision: 0, boats: 0, prepared: false };
    ctx.services.set("readiness", readiness);
    const posed = { revision: 0, boats: 0 };
    ctx.services.set("fleet-frame", posed);
    const completed: RenderedFleetState[] = [];
    const off = engine.onRendered((state) => completed.push({ ...state }));
    engine.frame(16);
    expect(completed).toEqual([{ revision: 0, boats: 0, drawn: 0 }]);
    expect(engine.stats.firstFleetFrameMs).toBeNull();
    Object.assign(readiness, { revision: 1, boats: 12, prepared: true });
    Object.assign(posed, { revision: 1, boats: 11 });
    composer.render.mockImplementationOnce(() => {
      expect(engine.stats.renderedRevision).toBe(0);
      expect(completed).toHaveLength(1);
    });
    engine.frame(32);
    expect(completed[1]).toEqual({ revision: 1, boats: 11, drawn: 11 }); // Desired readiness must not invent a posed boat.
    expect(engine.stats.firstFleetFrameMs).not.toBeNull();
    Object.assign(readiness, { revision: 2, boats: 14 });
    Object.assign(posed, { revision: 1, boats: 12 }); // New readiness was not posed yet.
    engine.profile = new FrameProfile();
    engine.profiledFrame(48);
    expect(completed[2]).toEqual({ revision: 1, boats: 12, drawn: 12 });
    expect(engine.stats).toMatchObject({ renderedRevision: 1, renderedBoats: 12, programs: 1, textures: 3, gpuMs: 2, gpuP10Ms: 2, gpuP50Ms: 3, gpuSamples: 30, gpuCompletedSamples: 50 });
    expect(mark.mock.calls.filter(([name]) => name === "pv:first-frame")).toHaveLength(1);
    expect(mark.mock.calls.filter(([name]) => name === "pv:first-fleet-frame")).toHaveLength(1);
    expect(engine.warmQuality).not.toHaveBeenCalled(); // deferred until decoration opens
    // View culling on later frames lowers fleet-frame.boats but drawn retains the revision's full proven count.
    Object.assign(posed, { revision: 1, boats: 5, drawn: 12 });
    engine.frame(60);
    expect(engine.stats.renderedBoats).toBe(12);
    off();
    engine.profiledFrame(64);
    expect(completed).toHaveLength(4);
  });

  it.each(["frame", "profiledFrame"] as const)("flushes the sea's post-fleet draws after the last system and before the render (%s)", (path) => {
    const { engine, ctx, composer } = frameEngine();
    const order: string[] = [];
    const log = (name: string) => () => { order.push(name); };
    const systems = ["ocean", "fleet", "beam"].map((name) => worldSystem(name, { update: log(name) }));
    Object.assign(engine, { systems, ready: new Set(systems), profile: new FrameProfile() });
    Object.assign(engine.post, { update: log("post") });
    ctx.services.set("ocean", { flushPostFleet: log("post-fleet") } as unknown as NonNullable<ReturnType<typeof ctx.services.get<"ocean">>>);
    composer.render.mockImplementationOnce(log("render"));
    engine[path](16);
    expect(order).toEqual(["ocean", "fleet", "beam", "post", "post-fleet", "render"]);
  });

  it("never publishes a failed composer draw", () => {
    const { engine, ctx, composer } = frameEngine();
    ctx.services.set("fleet-frame", { revision: 1, boats: 12 });
    const completed = vi.fn();
    engine.onRendered(completed);
    composer.render.mockImplementationOnce(() => { throw new Error("render failed"); });
    expect(() => engine.frame(16)).not.toThrow();
    expect(engine.failedFrames).toBe(1);
    expect(engine.stats.renderedRevision).toBe(0);
    expect(completed).not.toHaveBeenCalled();
  });

  it.each([false, true])("balances frame queries, resets the failure streak, and stops after three failures (profile=%s)", (profile) => {
    const { engine, composer } = frameEngine();
    const governor = (engine as unknown as { governor: { begin: Mock; end: Mock } }).governor;
    if (profile) { engine.firstFrameMs = 1; engine.profile = new FrameProfile(); }
    const states: HarbourLifecycle[] = [];
    engine.onLifecycle((state) => states.push(state));
    composer.render.mockImplementationOnce(() => { throw new Error("draw"); });
    engine.frame(16); expect(engine.failedFrames).toBe(1);
    engine.frame(32); expect(engine.failedFrames).toBe(0);
    composer.render.mockImplementation(() => { throw new Error("draw"); });
    for (const time of [48, 64, 80, 96]) engine.frame(time);
    expect(states.at(-1)).toEqual({ state: "FAILED", code: "frames" });
    expect(engine.aborted).toBe(true);
    expect(governor.begin).toHaveBeenCalledTimes(5);
    expect(governor.end).toHaveBeenCalledTimes(5);
  });

  it("never publishes a shader diagnostic even when composer.render returns normally", () => {
    const { engine, composer } = frameEngine(), published = vi.fn(), states = vi.fn();
    engine.onRendered(published); engine.onLifecycle(states);
    composer.render.mockImplementation(() => engine.graphics.onShaderError());
    engine.frame(16);
    expect(published).not.toHaveBeenCalled();
    expect(states).toHaveBeenLastCalledWith({ state: "RECOVERING", code: "shader" });
    expect(engine.stats.firstFleetFrameMs).toBeNull();
  });

  it("holds the context owner until restoration or the deadline and cancels feed/audio immediately", async () => {
    vi.useFakeTimers(); vi.stubGlobal("window", globalThis);
    const { engine, ctx } = frameEngine(), states = vi.fn(), data = { name: "data", init() {}, update() {}, dispose: vi.fn() };
    const sound = { dispose: vi.fn() }; ctx.services.set("sound", sound as unknown as ServiceMap["sound"]); engine.begun.add(data);
    const off = engine.onLifecycle(states), event = new Event("webglcontextlost", { cancelable: true });
    engine.onContextLost(event);
    expect(event.defaultPrevented).toBe(true); expect(engine.aborted).toBe(true);
    expect(data.dispose).toHaveBeenCalledOnce(); expect(sound.dispose).toHaveBeenCalledOnce();
    expect(states).toHaveBeenLastCalledWith({ state: "RECOVERING", code: "context-lost" });
    engine.onContextRestored();
    expect(states).toHaveBeenLastCalledWith({ state: "BOOTING", code: "context-lost" });
    await vi.advanceTimersByTimeAsync(30000);
    expect(states).not.toHaveBeenCalledWith({ state: "FAILED", code: "context-lost" });
    off(); engine.onContextRestored();
    expect(states).toHaveBeenCalledTimes(3);

    const exhausted = frameEngine().engine, terminal = vi.fn(); exhausted.onLifecycle(terminal);
    exhausted.onContextLost(new Event("webglcontextlost"));
    await vi.advanceTimersByTimeAsync(30000);
    expect(terminal).toHaveBeenLastCalledWith({ state: "FAILED", code: "context-lost" });
    exhausted.onContextRestored();
    expect(terminal).toHaveBeenCalledTimes(3);
  });

  it("waits for the interrupted system to settle when the context is lost during boot", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const { engine } = frameEngine(), releaseWorld = vi.fn();
    let finish!: () => void;
    Object.assign(engine, { releaseWorld, initialize: () => new Promise<void>((resolve) => { finish = resolve; }) });
    const boot = engine.init();
    engine.onContextLost(new Event("webglcontextlost"));
    expect(releaseWorld).not.toHaveBeenCalled();
    finish();
    await boot;
    expect(releaseWorld).toHaveBeenCalledOnce();
    engine.onContextRestored();
  });

  it("releases live GPU handles before restoration but retains the canvas until the remount", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("removeEventListener", vi.fn());
    const { engine, ctx, renderer, composer } = frameEngine();
    const canvas = { remove: vi.fn(), removeEventListener: vi.fn() };
    const release = vi.fn(), states = vi.fn();
    Object.assign(renderer, { domElement: canvas, dispose: release });
    Object.assign(composer, { dispose: vi.fn() });
    Object.assign(ctx.assets, { dispose: vi.fn() });
    Object.assign(engine, { input: { dispose: vi.fn() } });
    for (const owner of [engine.post, engine.governor, engine.preparation]) {
      Object.assign(owner, { dispose: vi.fn() });
    }
    engine.booted = true;
    engine.onLifecycle(states);
    engine.onContextLost(new Event("webglcontextlost", { cancelable: true }));
    expect(release).toHaveBeenCalledOnce();
    expect(canvas.remove).not.toHaveBeenCalled();
    expect(canvas.removeEventListener).not.toHaveBeenCalled();
    engine.onContextRestored();
    expect(states).toHaveBeenLastCalledWith({ state: "BOOTING", code: "context-lost" });
    engine.dispose();
    expect(release).toHaveBeenCalledOnce();
    expect(canvas.remove).toHaveBeenCalledOnce();
  });

  it("skips unchanged resize fanout but initializes newly ready systems on the boot resize", () => {
    const { engine, renderer, composer } = frameEngine();
    const system = { name: "test", init() {}, update() {}, dispose() {}, resize: vi.fn() };
    engine.systems.push(system); engine.ready.add(system);
    engine.resize();
    engine.resize();
    expect(renderer.setDrawingBufferSize).toHaveBeenCalledTimes(1);
    expect(composer.setSize).toHaveBeenCalledTimes(1);
    expect(system.resize).toHaveBeenCalledTimes(1);
    engine.resize(true);
    expect(renderer.setDrawingBufferSize).toHaveBeenCalledTimes(1);
    expect(system.resize).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("passes raw visible timing separately from animation's clamp (profiled=%s)", (profiled) => {
    const { engine, composer } = frameEngine();
    if (profiled) engine.profile = new FrameProfile();
    engine.firstFrameMs = 1;
    engine.frame(250);
    expect(engine.frameState.delta).toBe(0.1);
    expect(engine.clock.elapsed).toBe(0.1);
    expect(composer.render).toHaveBeenCalledWith(0.1);
    expect(engine.governor.end).toHaveBeenCalledWith(0.25);
  });

  it.each([60, 120, 144])("integrates equal animation time at %i Hz", (hz) => {
    const { engine } = frameEngine();
    for (let i = 1; i <= hz; i++) engine.frame(i * 1000 / hz);
    expect(engine.clock.elapsed).toBeCloseTo(1, 8);
  });

  it("reconciles display DPR at unchanged CSS size and publishes actual allocation everywhere", () => {
    const { engine, ctx, renderer, composer } = frameEngine();
    const gl = { RENDERER: 1, getExtension: () => null, getParameter: () => "NVIDIA RTX 4070" } as unknown as WebGL2RenderingContext;
    vi.stubGlobal("devicePixelRatio", 2);
    const governor = new QualityGovernor(gl, () => engine.resize());
    Object.assign(engine, { governor });
    const changed = vi.fn(); governor.onChange(changed);
    engine.resize();
    expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(1000, 700, 2);
    vi.stubGlobal("devicePixelRatio", 1);
    engine.resize();
    expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(1000, 700, 1);
    expect(ctx.uniforms.uResolution.value.toArray()).toEqual([1000, 700]);
    expect(engine.stats.dpr).toBe(1);
    expect(governor.dpr).toBe(1);
    expect(changed).toHaveBeenCalledExactlyOnceWith(TIERS.high, 1);
    engine.resize();
    expect(composer.setSize).toHaveBeenCalledTimes(2);
    vi.stubGlobal("devicePixelRatio", 2);
    engine.resize();
    expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(1000, 700, 1.5);
    expect(governor.ladder.at(-1)?.dpr).toBe(2);
  });

  it("changes rescue backing size without invalidating shader preparation or logical framing", () => {
    const { engine, ctx, renderer, composer } = frameEngine();
    engine.resize();
    const aspect = ctx.camera.aspect;
    engine.preparation.invalidate.mockClear();
    engine.governor.dpr = 0.67; engine.resize();
    expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(1000, 700, 0.67);
    expect(composer.setSize).toHaveBeenLastCalledWith(1000, 700);
    expect(ctx.uniforms.uResolution.value.toArray()).toEqual([670, 469]);
    expect(ctx.camera.aspect).toBe(aspect);
    expect(engine.preparation.invalidate).not.toHaveBeenCalled();
  });

  it("enforces 4 MP on a 4K CSS viewport while retaining CSS camera and composer dimensions", () => {
    const { engine, ctx, renderer, composer } = frameEngine();
    vi.stubGlobal("devicePixelRatio", 2);
    const gl = { RENDERER: 1, getExtension: () => null, getParameter: () => "NVIDIA RTX 4070" } as unknown as WebGL2RenderingContext;
    const governor = new QualityGovernor(gl, () => engine.resize());
    Object.assign(engine, { governor });
    engine.container.clientWidth = 3840; engine.container.clientHeight = 2160;
    engine.resize();
    const dpr = Math.sqrt(4_000_000 / (3840 * 2160));
    expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(3840, 2160, dpr);
    expect(composer.setSize).toHaveBeenLastCalledWith(3840, 2160);
    expect(ctx.camera.aspect).toBe(3840 / 2160);
    expect(governor.dpr).toBe(dpr); expect(engine.stats.dpr).toBe(dpr);
  });

  it("renews the resolution listener for zoom without a CSS resize and removes the old listener", () => {
    const queries: { addEventListener: Mock; removeEventListener: Mock }[] = [];
    const media = vi.fn(() => {
      const query = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
      queries.push(query); return query;
    });
    vi.stubGlobal("matchMedia", media);
    const { engine } = frameEngine();
    engine.resize();
    const listener = queries[0].addEventListener.mock.calls[0][1] as () => void;
    vi.stubGlobal("devicePixelRatio", 1.25);
    listener();
    expect(queries[0].removeEventListener).toHaveBeenCalledWith("change", listener);
    expect(media).toHaveBeenLastCalledWith("(resolution: 1.25dppx)");
    expect(engine.governor.reconcileDisplay).toHaveBeenLastCalledWith(1.25, 2);
    engine.resize();
    expect(queries).toHaveLength(2);
  });

  it("applies hard limits before a combined size/DPR allocation, including explicit overrides", () => {
    vi.stubGlobal("location", { search: "?dpr=2&quality=high", hash: "" });
    const { engine, ctx, renderer } = frameEngine();
    const gl = { RENDERER: 1, getExtension: () => null, getParameter: () => "NVIDIA RTX 4070" } as unknown as WebGL2RenderingContext;
    const governor = new QualityGovernor(gl, () => engine.resize());
    Object.assign(engine, { governor, backingLimits: { width: 2000, height: 1000 } });
    engine.container.clientWidth = 4000; engine.container.clientHeight = 2000;
    engine.resize();
    expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(4000, 2000, 0.5);
    expect(ctx.camera.aspect).toBe(2);
    expect(ctx.uniforms.uResolution.value.toArray()).toEqual([2000, 1000]);
    expect(engine.stats.dpr).toBe(0.5);
    engine.container.clientWidth = 1000; engine.container.clientHeight = 500;
    engine.resize();
    expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(1000, 500, 2);
    expect(governor.dpr).toBe(2);
  });

  it("does not schedule before boot, or on hidden boot completion, and resumes once visible", async () => {
    const visibility = { hidden: false };
    vi.stubGlobal("document", visibility);
    const { engine } = frameEngine();
    const ready = deferred<PreparedPrograms>();
    primeBoot(engine, {}, { prepareWorld: () => ready.promise });
    engine.start();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    const boot = engine.init();
    visibility.hidden = true;
    engine.reconcileRunning();
    ready.resolve(completeBatch());
    await boot;
    engine.start(); // Production also requests start after init resolves.
    // The boot allowance stays at full speed until the complete fleet renders (or the first-frame fallback).
    expect(engine.preparation.queue.setBooting.mock.calls).toEqual([[true]]);
    expect(engine.booted).toBe(true);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    visibility.hidden = false;
    engine.reconcileRunning(); engine.start();
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(engine.governor.resume).toHaveBeenCalledOnce();
  });

  it("preserves intentional stop across visibility changes and boot completion", async () => {
    const visibility = { hidden: false };
    vi.stubGlobal("document", visibility);
    const { engine } = frameEngine();
    delete (engine as { stop?: unknown }).stop; // the harness stubs stop() for abort tests; this case needs the real one
    const ready = deferred<PreparedPrograms>();
    primeBoot(engine, {}, { prepareWorld: () => ready.promise });
    engine.start();
    const boot = engine.init();
    engine.stop();
    ready.resolve(completeBatch()); await boot;
    visibility.hidden = true; engine.reconcileRunning();
    visibility.hidden = false; engine.reconcileRunning();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    engine.start(); engine.stop();
    engine.reconcileRunning();
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(engine.running).toBe(false);
  });

  it("resets timing on resume, ignores hidden time and guards a queued hidden callback", () => {
    const visibility = { hidden: false };
    vi.stubGlobal("document", visibility);
    const { engine } = frameEngine(); engine.booted = true;
    vi.spyOn(performance, "now").mockReturnValue(1000);
    engine.start();
    const firstTick = vi.mocked(requestAnimationFrame).mock.calls[0][0];
    visibility.hidden = true;
    firstTick(2000); // Visibility event need not have arrived yet.
    expect(engine.governor.end).not.toHaveBeenCalled();
    expect(engine.running).toBe(false);
    expect(engine.governor.pause).toHaveBeenCalledOnce();
    vi.spyOn(performance, "now").mockReturnValue(100_000);
    visibility.hidden = false; engine.reconcileRunning();
    const resumedTick = vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0];
    resumedTick(100_016.7);
    expect(engine.governor.end.mock.calls[0][0]).toBeCloseTo(0.0167);
    expect(engine.governor.resume).toHaveBeenCalledTimes(2);
  });

  it.each(["aborted", "disposed"])("never schedules after %s", (flag) => {
    const { engine } = frameEngine();
    Object.assign(engine, { booted: true, [flag]: true });
    engine.start(); engine.reconcileRunning();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(engine.running).toBe(false);
  });

  it("does not turn installed readiness into render evidence without a posed fleet service", () => {
    const { engine, ctx } = frameEngine();
    ctx.services.set("readiness", { revision: 7, boats: 99, prepared: true });
    const completed: RenderedFleetState[] = [];
    engine.onRendered((state) => completed.push({ ...state }));
    engine.frame(16);
    expect(completed).toEqual([{ revision: 0, boats: 0, drawn: 0 }]);
    expect(engine.stats.firstFleetFrameMs).toBeNull();
  });

  it("retries deferred preparation aborts without disposing life or losing original visibility", async () => {
    const { engine, ctx } = frameEngine();
    const visible = new THREE.Group(), hidden = new THREE.Group(); hidden.visible = false;
    const system = { name: "life", init: vi.fn(() => { ctx.scene.add(visible, hidden); }), update() {}, dispose: vi.fn() };
    engine.later.push(system);
    engine.preparation.prepareGroup
      .mockImplementationOnce(async () => {
        expect(visible.visible).toBe(false); expect(hidden.visible).toBe(false);
        throw new DOMException("Live material disposed", "AbortError");
      });
    await engine.initLater();
    expect(system.init).toHaveBeenCalledOnce();
    expect(engine.preparation.prepareGroup).toHaveBeenCalledTimes(3); // Retry first root, then prepare hidden root.
    expect(system.dispose).not.toHaveBeenCalled();
    expect(engine.ready.has(system)).toBe(true);
    expect(visible.visible).toBe(true); expect(hidden.visible).toBe(false);
    expect(engine.governor.setDeferredReady).toHaveBeenCalledOnce();
  });

  it("bounds repeated preparation aborts, warns and retains the deferred scenery", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { engine, ctx } = frameEngine();
    const root = new THREE.Group();
    const system = { name: "identity", init: () => { ctx.scene.add(root); }, update() {}, dispose: vi.fn() };
    engine.later.push(system);
    engine.preparation.prepareGroup.mockRejectedValue(new DOMException("Live material disposed", "AbortError"));
    await engine.initLater();
    expect(engine.preparation.prepareGroup).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledOnce();
    expect(system.dispose).not.toHaveBeenCalled();
    expect(engine.ready.has(system)).toBe(true);
    expect(root.visible).toBe(true);
  });

  it("commits deferred scenery after actual preparation deadlines without disposing either system", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("requestIdleCallback", undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { engine, ctx, renderer } = frameEngine();
    Object.assign(renderer, {
      getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      setRenderTarget: vi.fn(), extensions: { has: () => true },
      compile: vi.fn(), initTexture: vi.fn(),
      properties: { get: () => ({ programs: new Map([[0, { isReady: () => false }]]) }) },
    });
    const preparation = new ProgramPreparation(ctx);
    engine.preparation.prepareGroup.mockImplementation((root: THREE.Object3D) => preparation.prepareGroup(root));
    const roots = [new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()),
      new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())];
    const systems = roots.map((root, index) => ({
      name: index ? "identity" : "life", init: () => { ctx.scene.add(root); }, update() {}, dispose: vi.fn(),
    }));
    engine.later.push(...systems);
    const pending = engine.initLater();
    await vi.advanceTimersByTimeAsync(60001);
    await pending;
    for (const system of systems) {
      expect(engine.ready.has(system)).toBe(true);
      expect(system.dispose).not.toHaveBeenCalled();
    }
    for (const root of roots) { expect(root.visible).toBe(true); expect(root.parent).toBe(ctx.scene); }
    expect(warn).toHaveBeenCalledOnce();
    preparation.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("logs real deferred errors and restores visibility even when init fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { engine, ctx } = frameEngine();
    const root = new THREE.Group(), failure = new Error("shader failed");
    const system = { name: "life", init: () => { ctx.scene.add(root); }, update() {}, dispose: vi.fn() };
    engine.later.push(system);
    engine.preparation.prepareGroup.mockRejectedValue(failure);
    await engine.initLater();
    expect(error).toHaveBeenCalledWith("[harbour] life init failed", failure);
    expect(system.dispose).toHaveBeenCalledOnce();
    expect(engine.ready.has(system)).toBe(false);
    expect(root.visible).toBe(true);
    const laterRoot = new THREE.Group(); ctx.scene.add(laterRoot);
    expect(laterRoot.visible).toBe(true); // The temporary hiding listener was removed.
  });

  it("does not retry deferred preparation after teardown and still restores visibility", async () => {
    const { engine, ctx } = frameEngine();
    const root = new THREE.Group();
    const system = { name: "life", init: () => { ctx.scene.add(root); }, update() {}, dispose: vi.fn() };
    engine.later.push(system);
    engine.preparation.prepareGroup.mockImplementationOnce(async () => {
      engine.aborted = true;
      throw new DOMException("Engine aborted", "AbortError");
    });
    await engine.initLater();
    expect(engine.preparation.prepareGroup).toHaveBeenCalledOnce();
    expect(system.dispose).toHaveBeenCalledOnce();
    expect(root.visible).toBe(true);
    expect(engine.ready.has(system)).toBe(false);
  });

  it("releases the shared DFG LUT's renderer listener once per remount before material teardown", () => {
    vi.stubGlobal("removeEventListener", vi.fn());
    vi.stubGlobal("document", { removeEventListener: vi.fn() });
    const lut = new THREE.DataTexture();
    lut.name = "DFG_LUT";
    const disposed = vi.spyOn(lut, "dispose");
    let retainedRenderers = 0;
    for (let cycle = 0; cycle < 3; cycle++) {
      const { engine, ctx, renderer, composer } = frameEngine();
      const basic = new THREE.MeshBasicMaterial(), physical = new THREE.MeshStandardMaterial();
      const geometry = new THREE.BufferGeometry();
      ctx.scene.add(new THREE.Mesh(geometry, [basic, physical]), new THREE.Mesh(geometry, physical));
      const onTextureDispose = () => {
        lut.removeEventListener("dispose", onTextureDispose);
        retainedRenderers--;
      };
      lut.addEventListener("dispose", onTextureDispose);
      retainedRenderers++;
      const properties = new Map<THREE.Material, unknown>([
        [basic, { uniforms: {} }], [physical, { uniforms: { dfgLUT: { value: lut } } }],
      ]);
      Object.assign(renderer, {
        properties: { get: (material: THREE.Material) => properties.get(material) },
        dispose: vi.fn(() => { expect(retainedRenderers).toBe(0); properties.clear(); }),
        domElement: { remove: vi.fn(), removeEventListener: vi.fn() },
      });
      Object.assign(composer, { dispose: vi.fn() });
      Object.assign(ctx, { assets: { dispose: vi.fn() } });
      Object.assign(engine, {
        abort: vi.fn(), stop: vi.fn(), input: { dispose: vi.fn() },
        post: { dispose: vi.fn() }, governor: { dispose: vi.fn() },
      });
      const resolution = { removeEventListener: vi.fn() };
      Object.assign(engine, { resolution });
      Object.assign(engine.preparation, { dispose: vi.fn() });
      const system: WorldSystem = {
        name: "physical", init() {}, update() {},
        dispose() {
          expect(retainedRenderers).toBe(0);
          properties.clear(); basic.dispose(); physical.dispose(); geometry.dispose();
        },
      };
      engine.systems.push(system); engine.ready.add(system);
      engine.dispose();
      engine.dispose();
      expect(resolution.removeEventListener).toHaveBeenCalledExactlyOnceWith("change", engine.onResize);
      expect(disposed).toHaveBeenCalledTimes(cycle + 1);
      expect(retainedRenderers).toBe(0);
    }
  });

  it("binds post preparation instead of baking the legacy grade LUT on woodblock boot", async () => {
    const { engine, ctx } = frameEngine();
    const bindPreparation = vi.fn(), ensureLegacy = vi.fn(async () => {});
    const batch = completeBatch();
    primeBoot(engine, {
      woodblock: { mrt: {}, composite: {}, finish: {}, main: {}, paper: {}, keyline: {}, signals: {} },
      bindPreparation, ensureLegacy,
    }, { prepareWorld: vi.fn(async () => batch) });
    await engine.init();
    expect(bindPreparation).toHaveBeenCalledWith(ctx);
    expect(ensureLegacy).not.toHaveBeenCalled(); // the v3 press never loads the legacy grade chunk
    expect(engine.booted).toBe(true);
  });

  it("installs the lazy legacy grade before sealing a v1/v2 chain, and stops quietly when aborted meanwhile", async () => {
    const { engine, ctx } = frameEngine();
    const order: string[] = [];
    const ensureLegacy = vi.fn(async () => { order.push("legacy"); });
    primeBoot(engine, { ensureLegacy, seal: vi.fn(() => order.push("seal")) });
    await engine.init();
    expect(ensureLegacy).toHaveBeenCalledExactlyOnceWith(ctx.signal);
    expect(order).toEqual(["legacy", "seal"]);
    expect(engine.booted).toBe(true);

    const aborted = frameEngine().engine;
    const gate = deferred<void>();
    primeBoot(aborted, { ensureLegacy: vi.fn(() => gate.promise) });
    const boot = aborted.init();
    await flush();
    aborted.abort();
    gate.reject(new DOMException("aborted", "AbortError"));
    await expect(boot).resolves.toBeUndefined();
    expect((aborted.post as unknown as { seal: Mock }).seal).not.toHaveBeenCalled();
    expect(aborted.booted).toBe(false);
  });

  it("opens the vigil frontier after decoration, settled deferred work and a calibrated ladder", () => {
    const { engine, ctx } = frameEngine();
    const mark = vi.spyOn(performance, "mark");
    const governor = engine.governor as unknown as { settled: boolean };
    governor.settled = true;
    engine.frame(16);
    engine.frame(32);
    expect(ctx.assets.vigilReady).toBeFalsy();     // decoration still closed
    ctx.assets.decorationsReady = true;
    governor.settled = false;
    engine.frame(48);
    engine.frame(64);
    expect(engine.governor.setDeferredReady).toHaveBeenCalledOnce();
    expect(ctx.assets.vigilReady).toBeFalsy();     // ladder still calibrating
    governor.settled = true;
    engine.frame(80);
    expect(ctx.assets.vigilReady).toBe(true);
    engine.frame(96);
    expect(mark.mock.calls.filter(([name]) => name === "pv:vigil-ready")).toHaveLength(1);
  });

  it("holds the vigil frontier while deferred life/identity still initialize", async () => {
    const { engine, ctx } = frameEngine();
    primeBoot(engine);
    const life = deferred<void>();
    engine.later.push({ name: "life", init: () => life.promise, update() {}, dispose: vi.fn() });
    await engine.init();
    ctx.assets.decorationsReady = true;
    engine.frame(16); engine.frame(32);
    await flush();
    engine.frame(48);
    expect(ctx.assets.vigilReady).toBeFalsy();
    life.resolve();
    await flush();
    engine.frame(64);
    expect(ctx.assets.vigilReady).toBe(true);
    engine.abort();
  });

  it("paces idle frames at 30 Hz under the opt-in vigil cadence and wakes on input, lightning and staged moments", () => {
    const add = vi.fn(), remove = vi.fn();
    vi.stubGlobal("addEventListener", add);
    vi.stubGlobal("removeEventListener", remove);
    const { engine, ctx, composer } = frameEngine();
    const gl = { RENDERER: 0x1f01, getExtension: () => null, getParameter: () => "Apple M1" } as unknown as WebGL2RenderingContext;
    const governor = new QualityGovernor(gl, () => {});
    Object.assign(engine, { governor, booted: true });
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const live = engine as unknown as Engine;
    expect(live.vigilMode).toBe(false);
    live.setVigilMode(true);
    expect(live.vigilMode).toBe(true);
    const types = add.mock.calls.map(([type]) => type);
    expect(types).toEqual(["pointerdown", "pointermove", "wheel", "keydown"]);
    for (const [, , options] of add.mock.calls) expect(options).toEqual({ capture: true, passive: true });
    engine.start();
    const tick = vi.mocked(requestAnimationFrame).mock.calls[0][0];
    let t = 0;
    const drive = (seconds: number): number => {
      const before = composer.render.mock.calls.length;
      for (const end = t + seconds * 1000; t < end;) { t += 1000 / 60; tick(t); }
      return composer.render.mock.calls.length - before;
    };
    expect(drive(2.9)).toBeGreaterThanOrEqual(173);   // enabling is a wake: the full rate first
    drive(0.2);
    expect(drive(2)).toBeLessThanOrEqual(61);         // idle: 30 Hz
    now.mockReturnValue(t);
    add.mock.calls[0][1]();                            // pointer input
    expect(drive(2.9)).toBeGreaterThanOrEqual(173);
    drive(0.2);
    expect(drive(1)).toBeLessThanOrEqual(31);
    ctx.uniforms.uLightning.value = 0.6;               // a lightning flash
    expect(drive(1)).toBeGreaterThanOrEqual(59);
    ctx.uniforms.uLightning.value = 0;
    drive(3.1);
    expect(drive(1)).toBeLessThanOrEqual(31);
    ctx.services.set("events", { current: { id: "moment" } } as unknown as ServiceMap["events"]); // a staged moment
    expect(drive(1)).toBeGreaterThanOrEqual(59);
    ctx.services.delete("events");
    drive(3.1);
    expect(drive(1)).toBeLessThanOrEqual(31);
    live.setVigilMode(false);
    expect(live.vigilMode).toBe(false);
    expect(remove.mock.calls.map(([type, fn, options]) => [type, fn === add.mock.calls[0][1], options]))
      .toEqual(types.map((type) => [type, true, { capture: true }]));
    expect(drive(1)).toBeGreaterThanOrEqual(59);
  });

  it("launches prepareResources concurrently right after layout resolves and awaits each system before its init", async () => {
    const { engine } = frameEngine();
    const order: string[] = [];
    const resourcesGate = deferred<void>();
    const layout = worldSystem("layout", { init() { order.push("layout"); } });
    const data = worldSystem("data", { init() { order.push("data:init"); } });
    const arch = worldSystem("arch", {
      prepareResources: vi.fn(() => { order.push("arch:prepare"); return resourcesGate.promise; }),
      init: vi.fn(() => { order.push("arch:init"); }),
    });
    engine.systems.push(layout, data, arch);
    primeBoot(engine);
    const boot = engine.init();
    await flush();
    expect(order).toEqual(["layout", "arch:prepare", "data:init"]);
    expect(arch.init).not.toHaveBeenCalled();
    resourcesGate.resolve();
    await boot;
    expect(order).toEqual(["layout", "arch:prepare", "data:init", "arch:init"]);
    expect(engine.governor.setDeferredReady).not.toHaveBeenCalled();
  });

  it("surfaces prepareResources failures before init and disposes begun systems without unhandled rejections", async () => {
    const { engine } = frameEngine();
    const failure = new Error("resources failed");
    const layout = worldSystem("layout");
    const data = worldSystem("data", { init() { throw new Error("data failed"); } });
    const arch = worldSystem("arch", { prepareResources: vi.fn(async () => { throw failure; }), init: vi.fn() });
    engine.systems.push(layout, data, arch);
    primeBoot(engine, { dispose: vi.fn() }, { dispose: vi.fn() });
    await expect(engine.init()).rejects.toThrow("data failed");
    await flush();
    expect(arch.init).not.toHaveBeenCalled();
    expect(engine.begun.has(arch)).toBe(true);
    Object.assign(engine.ctx.renderer, {
      domElement: { remove: vi.fn(), removeEventListener: vi.fn() }, dispose: vi.fn(),
      properties: { get: () => ({}) },
    });
    Object.assign(engine.ctx.composer, { dispose: vi.fn() });
    Object.assign(engine.ctx.assets, { dispose: vi.fn() });
    Object.assign(engine.governor, { dispose: vi.fn() });
    Object.assign(engine, { input: { dispose: vi.fn() } });
    vi.stubGlobal("removeEventListener", vi.fn());
    engine.dispose();
    expect(arch.dispose).toHaveBeenCalledOnce();
  });

  it("includes prepareResources wait in boot[system] timing", async () => {
    const { engine } = frameEngine();
    let now = 100;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
    const gate = deferred<void>();
    const layout = worldSystem("layout");
    const arch = worldSystem("arch", {
      prepareResources: vi.fn(() => gate.promise),
      init: vi.fn(() => { now += 25; }),
    });
    engine.systems.push(layout, arch);
    primeBoot(engine);
    const boot = engine.init();
    await flush();
    expect(arch.prepareResources).toHaveBeenCalledOnce();
    expect(arch.init).not.toHaveBeenCalled();
    now += 10;
    gate.resolve();
    await boot;
    expect(engine.stats.boot?.arch).toBe(35);
    nowSpy.mockRestore();
  });

  it("holds the boot allowance and deferred life/identity until decoration opens", async () => {
    const { engine, ctx } = frameEngine();
    primeBoot(engine);
    const life = { name: "life", init: vi.fn(), update() {}, dispose: vi.fn() };
    const identity = { name: "identity", init: vi.fn(), update() {}, dispose: vi.fn() };
    engine.later.push(life, identity);
    await engine.init();
    expect(engine.preparation.queue.setBooting.mock.calls).toEqual([[true]]);
    engine.frame(16);
    expect(life.init).not.toHaveBeenCalled(); expect(identity.init).not.toHaveBeenCalled();
    expect(engine.preparation.queue.setBooting.mock.calls).toEqual([[true]]);
    ctx.assets.decorationsReady = true;
    engine.frame(32);
    await flush();
    expect(life.init).toHaveBeenCalledOnce(); expect(identity.init).toHaveBeenCalledOnce();
    expect(life.init.mock.invocationCallOrder[0]).toBeLessThan(identity.init.mock.invocationCallOrder[0]);
    expect(engine.preparation.queue.setBooting.mock.calls).toEqual([[true], [false]]);
    expect(engine.governor.setDeferredReady).toHaveBeenCalledOnce();
  });

  it("releases the boot allowance at 5 s and deferred life/identity at 8 s when no fleet arrives", async () => {
    vi.useFakeTimers();
    const { engine } = frameEngine();
    primeBoot(engine);
    const life = { name: "life", init: vi.fn(), update() {}, dispose: vi.fn() };
    engine.later.push(life);
    await engine.init();
    engine.frame(16);
    expect(engine.preparation.queue.setBooting.mock.calls).toEqual([[true]]);
    expect(life.init).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(engine.preparation.queue.setBooting.mock.calls).toEqual([[true]]);
    expect(life.init).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(engine.preparation.queue.setBooting.mock.calls).toEqual([[true], [false]]);
    expect(life.init).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(life.init).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(life.init).toHaveBeenCalledOnce();
    expect(engine.governor.setDeferredReady).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(life.init).toHaveBeenCalledOnce();
  });

  it("preserves ?defer=0 eager boot for life/identity and marks deferred ready on the first frame", async () => {
    vi.stubGlobal("location", { search: "?defer=0", hash: "" });
    const { engine } = frameEngine();
    primeBoot(engine);
    const life = { name: "life", init: vi.fn(), update() {}, dispose: vi.fn() };
    const identity = { name: "identity", init: vi.fn(), update() {}, dispose: vi.fn() };
    engine.systems.push(life, identity);
    await engine.init();
    expect(life.init).toHaveBeenCalledOnce(); expect(identity.init).toHaveBeenCalledOnce();
    expect(engine.later).toEqual([]);
    expect(engine.governor.setDeferredReady).not.toHaveBeenCalled();
    engine.frame(16);
    expect(engine.governor.setDeferredReady).toHaveBeenCalledOnce();
    expect(life.init).toHaveBeenCalledOnce(); expect(identity.init).toHaveBeenCalledOnce();
    engine.abort();
  });

  it("completes teardown and releases every owner when a system or earlier step throws", () => {
    const { engine, ctx, renderer, composer } = frameEngine();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const removeGlobal = vi.fn(), docRemove = vi.fn();
    vi.stubGlobal("removeEventListener", removeGlobal);
    vi.stubGlobal("document", { hidden: false, removeEventListener: docRemove });
    const canvas = { remove: vi.fn(), removeEventListener: vi.fn() };
    const properties = new Map<THREE.Material, unknown>();
    const rendererDispose = vi.fn();
    Object.assign(renderer, {
      domElement: canvas, dispose: rendererDispose,
      properties: { get: (material: THREE.Material) => properties.get(material) },
    });
    const composerDispose = vi.fn();
    Object.assign(composer, { dispose: composerDispose });
    Object.assign(ctx.assets, { dispose: vi.fn() });
    const inputDispose = vi.fn();
    Object.assign(engine, { input: { dispose: inputDispose }, resolution: { removeEventListener: vi.fn() } });
    const soundDispose = vi.fn(), motionDispose = vi.fn(), materialsDispose = vi.fn();
    ctx.services.set("sound", { dispose: soundDispose } as never);
    ctx.services.set("motion", { dispose: motionDispose } as never);
    ctx.services.set("materials", { dispose: materialsDispose } as never);
    const prepDispose = vi.fn(() => { throw new Error("prep failed"); });
    Object.assign(engine.preparation, { dispose: prepDispose });
    const postDispose = vi.fn(), governorDispose = vi.fn();
    Object.assign(engine.post, { dispose: postDispose });
    Object.assign(engine.governor, { dispose: governorDispose });
    const otherDispose = vi.fn();
    const broken: WorldSystem = { name: "broken", init() {}, update() {}, dispose() { throw new Error("boom"); } };
    const other: WorldSystem = { name: "other", init() {}, update() {}, dispose: otherDispose };
    engine.systems.push(broken, other); engine.ready.add(broken); engine.ready.add(other);
    const vigilWake = vi.fn();
    Object.assign(engine, { vigilListening: true, vigilWake });

    // F-06: the module-owned stand-ins let go of this renderer before it goes
    resetShadowSpokes();
    const kit = getHarbourMaterials(frameEngine().ctx), none = { value: new THREE.DataTexture(null, 1, 1) };
    const ship = createFleetMaterials(kit, createWorldUniforms(), {
      uFleetData: none, uFleetPaint: none, uEmblems: none, uBoards: none, uEmblemGrid: { value: new THREE.Vector4() }, uBoardGrid: { value: new THREE.Vector4() }, uWind: { value: 0 }, uFleetTime: { value: 0 },
    });
    const standIns = [shadowSpokeUniforms.uSpokes.value, assembleShader(ship.material).uniforms.uHullSdf!.value as THREE.Texture];
    const freed = standIns.map(() => vi.fn(() => expect(rendererDispose).not.toHaveBeenCalled())), versions = standIns.map((t) => t.version);
    standIns.forEach((t, i) => t.addEventListener("dispose", freed[i]!));

    expect(() => engine.dispose()).not.toThrow();
    standIns.forEach((t, i) => { expect(freed[i]).toHaveBeenCalledOnce(); expect(t.version).toBeGreaterThan(versions[i]!); t.removeEventListener("dispose", freed[i]!); });
    ship.material.dispose(); ship.depth.dispose(); kit.dispose();
    expect(warn).toHaveBeenCalledWith("[harbour] broken dispose failed", expect.any(Error));
    expect(warn).toHaveBeenCalledWith("[harbour] preparation failed during teardown", expect.any(Error));
    expect(otherDispose).toHaveBeenCalledOnce();
    expect(soundDispose).toHaveBeenCalled();
    expect(motionDispose).toHaveBeenCalledOnce();
    expect(materialsDispose).toHaveBeenCalledOnce();
    expect(inputDispose).toHaveBeenCalledOnce();
    expect(ctx.assets.dispose).toHaveBeenCalledOnce();
    expect(postDispose).toHaveBeenCalledOnce();
    expect(governorDispose).toHaveBeenCalledOnce();
    expect(composerDispose).toHaveBeenCalledOnce();
    expect(rendererDispose).toHaveBeenCalledOnce();
    expect(canvas.removeEventListener).toHaveBeenCalledWith("webglcontextlost", engine.onContextLost);
    expect(canvas.removeEventListener).toHaveBeenCalledWith("webglcontextrestored", engine.onContextRestored);
    expect(removeGlobal).toHaveBeenCalledWith("resize", engine.onResize);
    for (const type of ["pointerdown", "pointermove", "wheel", "keydown"]) expect(removeGlobal).toHaveBeenCalledWith(type, vigilWake, { capture: true });
    const visibility = (engine as unknown as { onVisibility: () => void }).onVisibility;
    expect(docRemove).toHaveBeenCalledWith("visibilitychange", visibility);
    const resolution = (engine as unknown as { resolution: { removeEventListener: Mock } }).resolution;
    expect(resolution.removeEventListener).toHaveBeenCalledWith("change", engine.onResize);
    expect(canvas.remove).toHaveBeenCalledOnce();
    expect(ctx.services.size).toBe(0);
    expect(() => engine.dispose()).not.toThrow();
    expect(canvas.remove).toHaveBeenCalledOnce();
  });

  it("does no CPU profiling when disabled and records revision/stage tags when enabled", () => {
    const { engine, ctx } = frameEngine();
    engine.frame(16);
    expect(window.__harbourProf).toBeUndefined();
    expect(engine.profile).toBeNull();
    engine.profile = new FrameProfile();
    ctx.services.set("fleet-frame", { revision: 4, boats: 2 });
    engine.frame(32);
    expect(engine.profile.snapshot().samples[0]).toMatchObject({ frame: 1, revision: 4, tier: "high", dpr: 1, rafGapMs: 16 });
    expect(engine.profile.snapshot().samples[0].tags).toEqual(expect.arrayContaining(["revision:install", "stage:render", "stage:TOTAL"]));
  });

  it("rejects a candidate shader during live preparation without recovery, then latches an active draw", async () => {
    const { engine, ctx, renderer, composer } = frameEngine(), states: HarbourLifecycle[] = [];
    const debug = { checkShaderErrors: false, onShaderError: null as (() => void) | null };
    Object.assign(renderer, { debug });
    engine.graphics.install(ctx.renderer);
    engine.onLifecycle((state) => states.push(state));
    engine.frame(16);
    expect(() => engine.graphics.checkPreparation(() => debug.onShaderError!())).toThrowError("shader");
    expect((engine as unknown as Engine).canPublish).toBe(true);
    const published = vi.fn(); engine.onRendered(published);
    engine.frame(32);
    expect(published).toHaveBeenCalledOnce(); expect(states.at(-1)).toEqual({ state: "READY", code: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    composer.render.mockImplementationOnce(() => debug.onShaderError!());
    engine.frame(48);
    expect(states.at(-1)).toEqual({ state: "RECOVERING", code: "shader" });
  });

  it("captures only a deferred system's synchronous roots: scenery another system adds meanwhile stays visible", async () => {
    const { engine, ctx } = frameEngine(), gate = deferred<void>();
    const own = new THREE.Group(), foreign = new THREE.Group(), duringPreparation = new THREE.Group();
    foreign.visible = false; // a lazy system hides its own root while it prepares it
    engine.preparation.prepareGroup.mockImplementation(async () => { ctx.scene.add(duringPreparation); expect(duringPreparation.visible).toBe(true); });
    engine.later.push(worldSystem("life", { init: async () => { ctx.scene.add(own); await gate.promise; } }));
    const pending = engine.initLater();
    expect(own.visible).toBe(false);
    ctx.scene.add(foreign); foreign.visible = true; // its owner publishes it before life settles
    gate.resolve(); await pending;
    expect(engine.preparation.prepareGroup.mock.calls).toEqual([[own]]);
    expect([own.visible, foreign.visible, duringPreparation.visible]).toEqual([true, true, true]);
  });

  it("isolates throwing lifecycle observers and rendered listeners, logging each listener once", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { engine } = frameEngine(), later = vi.fn(), rendered = vi.fn();
    engine.lifecycleListeners.add(() => { throw new Error("observer"); }); engine.onLifecycle(later);
    engine.onRendered(() => { throw new Error("postcard"); }); engine.onRendered(rendered);
    for (const time of [16, 32, 48, 64]) engine.frame(time);
    expect(later).toHaveBeenLastCalledWith({ state: "READY", code: null });
    expect(rendered).toHaveBeenCalledTimes(4);
    expect([engine.failedFrames, engine.aborted]).toEqual([0, false]);
    expect(error.mock.calls.map(([label]) => label)).toEqual(["[harbour] lifecycle observer failed", "[harbour] rendered-frame listener failed"]);
  });

  it("logs each failed-frame cause once with its stage and never the shader source", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { engine, composer } = frameEngine();
    const broken = worldSystem("sea", { update: vi.fn().mockImplementationOnce(() => { throw new TypeError("no wake"); }) });
    engine.systems.push(broken); engine.ready.add(broken);
    engine.frame(16); engine.frame(32);
    for (const time of [48, 64]) {
      composer.render.mockImplementationOnce(() => { throw new Error(`link failed\nvoid main() { secret(); }${"x".repeat(500)}`); });
      engine.frame(time);
    }
    expect(error.mock.calls).toEqual([["[harbour] frame failed in sea: TypeError: no wake"], ["[harbour] frame failed in render: Error: link failed"]]);
  });

  it.each([false, true])("lets rendered readers copy the frame before the governor may resize it (profile=%s)", (profile) => {
    const { engine, composer } = frameEngine(), order: string[] = [];
    if (profile) { engine.firstFrameMs = 1; engine.profile = new FrameProfile(); }
    composer.render.mockImplementation(() => order.push("draw"));
    engine.governor.endQuery.mockImplementation(() => order.push("query"));
    engine.governor.end.mockImplementation(() => { order.push("decide"); engine.governor.dpr = 0.5; });
    engine.onRendered(() => order.push("copy"));
    engine.frame(16);
    expect(order).toEqual(["draw", "query", "copy", "decide"]);
    if (profile) expect(engine.profile!.snapshot().samples[0].dpr).toBe(1);
  });

  it("retries a resize that failed part-way instead of caching its dimensions, and never publishes a zero resolution", () => {
    const { engine, ctx, composer } = frameEngine();
    composer.setSize.mockImplementationOnce(() => { throw new Error("out of memory"); });
    expect(() => engine.resize()).toThrow("out of memory");
    engine.governor.dpr = 0.0001;
    engine.resize();
    expect(composer.setSize).toHaveBeenCalledTimes(2);
    expect(ctx.uniforms.uResolution.value.toArray()).toEqual([1, 1]);
    engine.resize(); expect(composer.setSize).toHaveBeenCalledTimes(2);
  });

  it("loads FSR only once boot has completed", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const { engine } = frameEngine(), ensureFsr = vi.fn(async () => false);
    Object.assign(engine.post, { ensureFsr });
    engine.resize(); expect(ensureFsr).not.toHaveBeenCalled();
    engine.booted = true; engine.resize();
    expect(ensureFsr).toHaveBeenCalledExactlyOnceWith(undefined, true);
  });

  it("disposes a late system whose init outlives the world and refuses new ones after teardown", async () => {
    const { engine } = frameEngine(), gate = deferred<void>(), add = (s: WorldSystem) => (engine as unknown as Engine).add(s);
    vi.spyOn(console, "error").mockImplementation(() => {});
    engine.booted = true;
    const ready = worldSystem("hook"), failed = worldSystem("bad", { init() { throw new Error("no"); } });
    const slow = worldSystem("slow", { init: () => gate.promise });
    add(ready); add(failed); add(slow); await flush();
    expect(engine.ready.has(ready)).toBe(true); expect(failed.dispose).toHaveBeenCalledOnce();
    Object.assign(engine, { worldReleased: true });
    gate.resolve(); await flush();
    expect(slow.dispose).toHaveBeenCalledOnce(); expect(engine.ready.has(slow)).toBe(false);
    const refused = worldSystem("refused", { init: vi.fn() }); add(refused);
    expect(refused.init).not.toHaveBeenCalled(); expect(engine.systems).not.toContain(refused);
  });

  it.each(["disposes", "throws"])("leaves no recovery deadline behind when a context-loss observer %s", (mode) => {
    vi.useFakeTimers(); vi.stubGlobal("window", globalThis);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { engine } = frameEngine(), releaseWorld = vi.fn();
    Object.assign(engine, { booted: true, releaseWorld });
    Object.assign(engine.ctx.renderer, { domElement: { removeEventListener: vi.fn(), remove: vi.fn() } });
    engine.lifecycleListeners.add((state) => {
      if (state.state !== "RECOVERING") return;
      if (mode === "disposes") engine.dispose(); else throw new Error("observer");
    });
    engine.onContextLost(new Event("webglcontextlost", { cancelable: true }));
    expect(releaseWorld).toHaveBeenCalledOnce();
    if (mode === "throws") { expect(vi.getTimerCount()).toBe(1); engine.dispose(); }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("supersedes only world batches for new scenery, and everything when it brings a light", () => {
    const { engine } = frameEngine();
    engine.booted = true;
    const changed = (child: THREE.Object3D) => (engine as unknown as { onSceneAddition(root: THREE.Object3D): void }).onSceneAddition(child);
    changed(new THREE.Group()); expect(engine.preparation.invalidate).not.toHaveBeenCalled(); expect(engine.preparation.invalidateWorld).toHaveBeenCalledOnce();
    changed(new THREE.Group().add(new THREE.PointLight())); expect(engine.preparation.invalidate).toHaveBeenCalledOnce();
  });
});
