import * as THREE from "three";
import { EffectComposer, type BloomEffect, type ToneMappingEffect } from "postprocessing";
import { FrameProfile } from "./frame-profile";
import { AssetStore } from "./assets";
import { QualityGovernor } from "./governor";
import type { GpuPassProfiler } from "./gpu-passes";
import { PostChain, type PostPreparation } from "./post";
import { extraEnabled } from "./extras";
import { prefetchHarbour } from "./prefetch";
import { CameraRig, type CameraPreset } from "./camera-rig";
import { CameraInput } from "./input";
import { ensureMotionService } from "../ui/services";
import { TimeOfDay } from "./time-of-day";
import { createWorldUniforms } from "./uniforms";
import type { EngineContext, HarbourStats, RenderedFleetState, TierPreparationScope, WorldSystem } from "./types";
import { isPreparationAbort, preparationConsumer, prepareDetached, ProgramPreparation, type PreparedPrograms } from "./prepare";
import type { PreparationPriority } from "./preparation-queue";
import { backingDpr, backingLimitsFor, TIERS, type BackingLimits, type QualitySettings } from "./quality";
import { BootFailure, failureCode, type HarbourLifecycle } from "./failure";
import { GraphicsValidity, probeGraphics } from "./graphics";
import { getHarbourMaterials, shaderFeatureKey } from "../world/materials";
import { releaseWorldPlaceholderTextures } from "../world/sun-shadow";
import { releaseSpokePlaceholder } from "../beam/spokes";
import { releaseFleetPlaceholder } from "../fleet/fleet-material";
import { abortable } from "./transport";
import type { FleetReadiness } from "../sim/system";

/**
 * Systems nothing else needs at init and the first frame can do without (overlays and decoration):
 * they init right after the first frame. Every reader of their services tolerates their absence.
 */
const DEFERRED: ReadonlySet<string> = new Set(["life", "identity"]);
/** Keep the boot allowance at full speed until the complete fleet renders (bounded for offline/empty harbours). */
const BOOTING_FALLBACK_MS = 5_000;
/** Deferred overlays (life + identity) start after the fleet is on screen, or after this offline fallback. */
const DEFERRED_INIT_FALLBACK_MS = 8_000;
/** Vigil cadence: input that wakes the harbour to the full rate, and the lightning flash level that counts as activity. */
const VIGIL_WAKE_EVENTS = ["pointerdown", "pointermove", "wheel", "keydown"] as const;
const VIGIL_FLASH = 0.01;

/** Distinct failed-frame causes logged per engine. */
const FRAME_ERROR_CAP = 16;

/** One bounded line for the console: a driver message can carry a whole shader source, which is never logged. */
function errorSummary(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  const message = error instanceof Error ? error.message : String(error);
  return `${name}: ${message.split("\n", 1)[0].slice(0, 160)}`;
}

/** `?prof=1` stage tags, built once per stage name (a profiled frame laps ~25 stages). */
const STAGE_TAGS = new Map<string, string>();

/** Dev profiling (`?prof=1`): per-system update() cost, summed since the last reset (window.__harbourProf). */
const PROF = typeof location !== "undefined" && new URLSearchParams(location.search).get("prof") === "1";
const GPU_PROF = typeof location !== "undefined" && new URLSearchParams(location.search).get("prof") === "gpu";

declare global { interface Window { __harbourStats?: HarbourStats; __harbour?: Engine; __harbourProf?: FrameProfile } }

/**
 * The Harbour runtime: one WebGLRenderer, one scene, one perspective camera on a bounded rig,
 * a pmndrs post chain, and an ordered list of WorldSystems. No React here; the UI layer subscribes.
 */
export class Engine {
  readonly ctx: EngineContext & { rig: CameraRig };
  private printView?: { pose: CameraPreset; aspect: number } | undefined;
  private readonly graphics = new GraphicsValidity();
  private lifecycle: HarbourLifecycle = { state: "BOOTING", code: null };
  private readonly lifecycleListeners = new Set<(state: HarbourLifecycle) => void>();
  private failedFrames = 0;
  /** What the current frame is running (a system or stage name), for the failed-frame log. */
  private stage = "";
  private readonly loggedFrameErrors = new Set<string>();
  private readonly loggedListeners = new WeakSet<(state: RenderedFleetState) => void>();
  private firstRenderedAt: number | undefined;
  private restorationTimer = 0;
  private bootingReleased = false;
  private bootingFallbackTimer: ReturnType<typeof setTimeout> | undefined;
  private deferredStarted = false;
  private deferredFallbackTimer: ReturnType<typeof setTimeout> | undefined;
  /** Deferred life/identity init settled (or there was none): one of the vigil frontier's conditions. */
  private deferredSettled = false;
  private vigilListening = false;
  /** Input is activity: the vigil cadence returns to the full rate (passive, capture: never consumes the event). */
  private vigilWake: (() => void) | undefined;

  get canPublish(): boolean {
    if (this.aborted || this.disposed || this.lifecycle.state === "RECOVERING" || this.lifecycle.state === "FAILED") return false;
    try { this.graphics.assertValid(); return true; } catch { return false; }
  }

  onLifecycle(cb: (state: HarbourLifecycle) => void): () => void {
    this.lifecycleListeners.add(cb); cb(this.lifecycle);
    return () => this.lifecycleListeners.delete(cb);
  }

  private transition(state: HarbourLifecycle["state"], code: HarbourLifecycle["code"]): void {
    const lifecycle = this.lifecycle = { state, code };
    // an observer's failure must not interrupt recovery, teardown or the other observers
    for (const cb of this.lifecycleListeners) {
      try { cb(lifecycle); } catch (error) { console.error("[harbour] lifecycle observer failed", error); }
    }
  }

  private onContextLost(event: Event): void {
    event.preventDefault();
    if (this.disposed || this.aborted) return;
    this.abort();
    // Armed before observers hear of the loss: one of them may dispose this engine synchronously.
    this.restorationTimer = window.setTimeout(() => {
      if (!this.disposed && this.lifecycle.state === "RECOVERING") this.transition("FAILED", "context-lost");
    }, 30000);
    this.transition("RECOVERING", "context-lost");
    // Retire old handles while the context is lost. The canvas still owns the restoration listener.
    if (this.booted && !this.disposed) this.releaseWorld();
  }
  private onSceneAddition(root: THREE.Object3D): void {
    if (!this.booted) return;
    let lights = false;
    root.traverse((object) => { lights ||= (object as THREE.Light).isLight === true; });
    // A light changes every lit program; anything else only outdates batches covering the whole world.
    if (lights) this.preparation.invalidate(); else this.preparation.invalidateWorld();
  }
  private onContextRestored(): void {
    if (this.disposed || this.lifecycle.state !== "RECOVERING") return;
    clearTimeout(this.restorationTimer);
    // The app disposes this owner before mounting a fresh Engine; GPU-only bakes never survive.
    this.transition("BOOTING", "context-lost");
  }
  private readonly systems: WorldSystem[] = [];
  /** Systems whose init has completed (only these update / resize). */
  private readonly ready = new Set<WorldSystem>();
  private readonly later: WorldSystem[] = [];
  private disposed = false;
  private worldReleased = false;
  private readonly lifetime = new AbortController();
  /** abort(): init stops before the next system (a mount torn down mid-boot, e.g. React's dev double-mount). */
  private aborted = false;
  /** Systems whose init has started (dispose tears down only these). */
  private readonly begun = new Set<WorldSystem>();
  /** init() has finished: systems added from now on init themselves. */
  private booted = false;
  private readonly clock = { last: 0, elapsed: 0 };
  private raf = 0;
  private running = false;
  private requestedRunning = false;
  private firstFrameMs: number | null = null;
  private readonly rendered = { revision: 0, boats: 0, drawn: 0 };
  private readonly renderedListeners = new Set<(state: RenderedFleetState) => void>();
  private gpuPasses: GpuPassProfiler | null = null;
  private readonly preparation: ProgramPreparation;
  private postPreparation: PostPreparation | undefined;
  private readonly qualityPreparation = new Map<QualitySettings["tier"], Promise<void>>();
  private readonly qualityPromotion = new Map<QualitySettings["tier"], { priority: PreparationPriority; key: string; promote(): void }>();
  private readonly qualityPrograms = new Map<QualitySettings["tier"], { key: string; batch: PreparedPrograms }>();
  private qualityWarmScheduled = false;
  private readonly backingLimits: BackingLimits;
  private resolution: MediaQueryList | undefined;
  private resolutionDpr = 0;
  private width = 0;
  private height = 0;
  private pixelRatio = 0;
  private displayPixelRatio = 0;
  private fsrScaled = false;
  /** Reused every frame (no per-frame allocation). */
  private readonly frameState: { elapsed: number; delta: number; nowMs: number } = { elapsed: 0, delta: 0, nowMs: 0 };
  private readonly stats: HarbourStats = {
    backend: "webgl2", drawCalls: 0, triangles: 0, textures: 0, programs: 0, hour: 0, systems: [], firstFrameMs: null, firstFleetFrameMs: null, renderedRevision: 0, renderedBoats: 0, dpr: 1, gpuMs: null, quality: "high",
  };
  private readonly startMs = performance.now();
  private readonly profile: FrameProfile | null = PROF ? new FrameProfile() : null;
  private lap(key: string, since: number): number {
    const now = performance.now(), p = this.profile!, d = now - since;
    let tag = STAGE_TAGS.get(key);
    if (tag === undefined) { tag = `stage:${key}`; STAGE_TAGS.set(key, tag); }
    p.tag(tag);
    p.ms[key] = (p.ms[key] ?? 0) + d;
    if (d > (p.max[key] ?? 0)) p.max[key] = d;
    return now;
  }
  readonly bloom: BloomEffect;
  readonly post: PostChain;
  readonly governor: QualityGovernor;
  private readonly input: CameraInput;
  private readonly onResize = () => this.resize();
  private readonly onVisibility = () => this.reconcileRunning();
  private readonly onSceneChild = (event: { child: THREE.Object3D }) => this.onSceneAddition(event.child);

  constructor(readonly container: HTMLElement) {
    // Cold-start telemetry: navigation start -> Engine construction. Idempotent: a remount never moves this mark.
    if (!performance?.getEntriesByName?.("pv:engine-start")?.length) performance?.mark?.("pv:engine-start");
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: false, stencil: false, depth: true, powerPreference: "high-performance" }); }
    catch (cause) { throw new BootFailure("graphics-buffers", { cause }); }
    // A failure from here on would strand a live context, its canvas and global listeners with no owner to dispose them.
    const undo: Array<() => void> = [() => renderer.dispose()];
    try {
      undo.push(this.graphics.install(renderer));
      this.onContextLost = this.onContextLost.bind(this);
      this.onContextRestored = this.onContextRestored.bind(this);
      renderer.domElement.addEventListener("webglcontextlost", this.onContextLost);
      renderer.domElement.addEventListener("webglcontextrestored", this.onContextRestored);
      undo.push(() => {
        renderer.domElement.removeEventListener("webglcontextlost", this.onContextLost);
        renderer.domElement.removeEventListener("webglcontextrestored", this.onContextRestored);
        renderer.domElement.remove();
      });
      const gl = renderer.getContext() as WebGL2RenderingContext;
      this.backingLimits = backingLimitsFor(gl);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping; // tone mapping happens in post
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap; // r186: soft PCF = PCFShadowMap + shadow.radius (Vogel disk)
      renderer.info.autoReset = false;
      container.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(25, 1, 5, 9000);
      const rig = new CameraRig(camera);
      const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
      undo.push(() => composer.dispose());
      const post = this.post = new PostChain(renderer, composer, scene, camera);
      undo.push(() => post.dispose());
      this.bloom = this.post.bloom;
      const governor = this.governor = new QualityGovernor(gl, (settings) => {
        this.post.setQuality(settings);
        if (this.ctx) this.resize();
      }, !GPU_PROF); // Pass profiling owns elapsed queries: WebGL forbids nesting them.
      undo.push(() => governor.dispose());
      // the layout system tunes the tilt-shift range from its presets

      const assets = new AssetStore(this.lifetime.signal), services: EngineContext["services"] = new Map();
      undo.push(() => {
        try { services.get("motion")?.dispose(); services.get("materials")?.dispose(); }
        finally { this.lifetime.abort(); assets.dispose(); services.clear(); }
      });
      this.ctx = { renderer, scene, camera, rig, composer, uniforms: createWorldUniforms(), timeOfDay: new TimeOfDay(), assets, services, tierScopes: new Set<TierPreparationScope>(), signal: this.lifetime.signal };
      this.ctx.services.set("graphics-validity", this.graphics);
      this.ctx.services.set("post", this.post);
      this.ctx.services.set("quality", this.governor);
      const preparation = this.preparation = new ProgramPreparation(this.ctx);
      undo.push(() => preparation.dispose());
      this.ctx.services.set("preparation", this.preparation);
      this.post.installDepthPrepass(this.ctx);
      scene.addEventListener("childadded", this.onSceneChild);
      this.governor.setPreparation((settings, signal) => this.prepareQuality(settings, signal), (settings) => this.hasPreparedQuality(settings));
      undo.push(() => this.resolution?.removeEventListener("change", this.onResize)); // (publishing resizes)
      this.governor.publish();
      const input = this.input = new CameraInput(renderer.domElement, rig, ensureMotionService(this.ctx));
      undo.push(() => input.dispose(), () => {
        removeEventListener("resize", this.onResize);
        document.removeEventListener("visibilitychange", this.onVisibility);
      });
      addEventListener("resize", this.onResize);
      document.addEventListener("visibilitychange", this.onVisibility);
      this.resize();
      window.__harbour = this;
      undo.push(() => {
        if (window.__harbour === this) delete window.__harbour;
        if (window.__harbourProf === this.profile) delete window.__harbourProf;
        this.profile?.dispose();
      });
      if (this.profile) {
        window.__harbourProf = this.profile;
        this.profile.trackUploads(renderer.getContext());
        const upload = renderer.initTexture.bind(renderer);
        renderer.initTexture = (texture) => { this.profile!.tag("upload:texture"); return upload(texture); };
        const prepare = this.preparation.prepare.bind(this.preparation);
        this.preparation.prepare = (...args) => {
          this.profile!.tag("preparation:start");
          return prepare(...args).finally(() => this.profile?.tag("preparation:end"));
        };
      }
      prefetchHarbour(this.ctx.assets, this.governor.tier);
    } catch (error) {
      for (const release of undo.reverse()) {
        try { release(); } catch (failure) { console.warn("[harbour] constructor rollback failed", failure); }
      }
      throw error;
    }
  }

  /** v1/v2 only: the legacy grade's AgX tone mapping (null on the v3 woodblock press, which never loads it). */
  get toneMapping(): ToneMappingEffect | null { return this.post.toneMapping; }

  /** Register a system; order of registration is update order. One added after boot (the UI's frame hook) runs once its init settles. */
  add(system: WorldSystem): this {
    if (this.retired) return this;
    this.systems.push(system);
    if (this.booted) void this.initAdded(system);
    return this;
  }

  private get retired(): boolean { return this.disposed || this.aborted || this.worldReleased; }

  /** A post-boot system belongs to releaseWorld() only once its init settles; one that outlives the world disposes itself. */
  private async initAdded(system: WorldSystem): Promise<void> {
    try {
      await system.init(this.ctx);
      if (this.retired) { this.disposeSystem(system); return; }
      this.begun.add(system); this.ready.add(system);
    } catch (error) {
      if (!this.retired) console.error(`[harbour] ${system.name} init failed`, error);
      this.disposeSystem(system);
    }
  }

  /**
   * Boot: every system's init in registration order, except the DEFERRED ones, which init right after the
   * first frame (their update() is skipped until then). Then the scene's programs are compiled before the
   * first frame (in parallel where KHR_parallel_shader_compile exists; elsewhere the GPU process compiles
   * them while the main thread finishes the frame's CPU work). `?defer=0` boots everything first (A/B).
   */
  async init(): Promise<void> {
    this.preparation.queue.setBooting(true);
    try { await this.initialize(); }
    catch (error) {
      if (this.aborted) return;
      this.abort(); this.transition("FAILED", failureCode(error));
      throw error;
    } finally {
      // A successful boot keeps the full-speed boot allowance until the first complete fleet frame
      // (or the bounded first-frame fallback) so fleet preparation is not throttled to 2 ms/frame.
      if (this.aborted || this.lifecycle.state === "FAILED") this.releaseBooting();
      // A system that was loading when the context was lost must settle before teardown.
      if (this.lifecycle.state === "RECOVERING" && this.lifecycle.code === "context-lost") this.releaseWorld();
    }
  }

  private async initialize(): Promise<void> {
    probeGraphics(this.ctx.renderer);
    this.graphics.assertValid();
    const boot: Record<string, number> = {};
    this.stats.boot = boot;
    const defer = new URLSearchParams(location.search).get("defer") !== "0";
    const eager = this.systems.filter((s) => !(defer && DEFERRED.has(s.name)));
    const resourceJobs = new Map<WorldSystem, Promise<void>>();
    const resourceErrors = new Map<WorldSystem, unknown>();
    let resourcesLaunched = false;
    const launchResources = () => {
      if (resourcesLaunched) return;
      resourcesLaunched = true;
      for (const system of eager) {
        const prepare = system.prepareResources;
        if (!prepare || this.ready.has(system) || resourceJobs.has(system)) continue;
        // Resource preparation belongs to the system's eventual teardown even if init() is never reached.
        this.begun.add(system);
        let started: Promise<void>;
        try { started = Promise.resolve(prepare.call(system, this.ctx)); }
        catch (error) { started = Promise.reject(error); }
        const job = (async () => {
          try {
            await abortable(started, this.ctx.signal);
          } catch (error) {
            resourceErrors.set(system, error);
          }
        })();
        resourceJobs.set(system, job);
      }
    };
    if (!eager.some((s) => s.name === "layout")) launchResources();
    for (const s of this.systems) {
      if (this.aborted) return;
      if (defer && DEFERRED.has(s.name)) { this.later.push(s); continue; }
      const t = performance.now();
      const resources = resourceJobs.get(s);
      if (resources) {
        await resources;
        if (this.aborted) return;
        if (resourceErrors.has(s)) throw resourceErrors.get(s);
      }
      this.begun.add(s);
      try { await s.init(this.ctx); }
      catch (error) { if (this.aborted) return; throw error; }
      if (this.aborted || this.disposed) return;
      this.graphics.assertValid();
      this.preparation.stageTextures(this.ctx.scene);
      if (this.aborted || this.disposed) return;
      boot[s.name] = Math.round(performance.now() - t);
      this.ready.add(s);
      // Systems read the layout service: start concurrent resource work as soon as it is attached.
      if (!resourcesLaunched && s.name === "layout") launchResources();
    }
    if (this.aborted) return;
    // v1/v2 layouts only: the legacy grade (tilt-shift, AgX, vignette) is its own chunk, never loaded by the v3 press
    const legacy = this.post.woodblock ? undefined : this.post.ensureLegacy?.(this.ctx.signal);
    if (legacy) {
      try { await legacy; } catch (error) { if (this.aborted) return; throw error; }
      if (this.aborted || this.disposed) return;
    }
    this.post.seal();
    this.resize(true);
    this.ctx.timeOfDay.update(Date.now(), 0, this.ctx.uniforms);
    // The v3 woodblock press replaces AgX + the 3D grade LUT: only bind the preparation service (FSR still needs it).
    this.post.bindPreparation?.(this.ctx);
    const t = performance.now();
    this.postPreparation = this.post.preparationEntries();
    for (const entry of this.postPreparation.entries) this.preparation.register(entry);
    const wake = this.ctx.services.get("wake");
    for (const entry of wake?.preparationEntries() ?? []) this.preparation.register(entry);
    const sun = this.ctx.services.get("sun");
    if (sun) this.preparation.register(sun.preparationEntry());
    while (!this.aborted && !this.disposed) {
      try {
        const batch = await this.preparation.prepareWorld();
        if (this.aborted || this.disposed) { batch.dispose(); return; }
        try { this.graphics.assertValid(); } catch (error) { batch.dispose(); throw error; }
        this.preparation.adopt(batch); break;
      }
      catch (error) { if (!isPreparationAbort(error)) throw error; }
    }
    if (this.aborted || this.disposed) return;
    // The first ordinary composer render is already behind the poster and provides real pose/depth
    // coverage. Do not add a second, pre-update render to the serial startup frontier.
    boot.compile = Math.round(performance.now() - t);
    if (GPU_PROF && !this.aborted && !this.disposed) {
      // `?prof=gpu` measurement tooling: its own chunk, never part of an ordinary harbour-app load
      const { installGpuPassProfiler } = await abortable(import("./gpu-passes"), this.ctx.signal);
      if (this.aborted || this.disposed) return;
      this.gpuPasses = installGpuPassProfiler(this.ctx.renderer, this.ctx.composer);
      window.__gpuPasses = this.gpuPasses;
    }
    this.booted = true;
    this.reconcileRunning();
  }


  /** Called after successful composer renders, with a reused read-only state (copy it to retain it). */
  onRendered(cb: (state: RenderedFleetState) => void): () => void {
    this.renderedListeners.add(cb);
    return () => this.renderedListeners.delete(cb);
  }

  /** Use the composer’s camera for the whole shot, including culling, sky and depth passes.
   * Never lend the live rig (its pan/zoom goals, breath or glide) to the print. */
  printFrom(pose: CameraPreset, aspect: number): () => void {
    const view = this.printView = { pose, aspect };
    return () => { if (this.printView === view) this.printView = undefined; };
  }

  private renderPrint(now: number, view: NonNullable<Engine["printView"]>): void {
    const { camera, rig, uniforms } = this.ctx, saved = camera.clone();
    try {
      this.ctx.rig = new CameraRig(camera);
      camera.aspect = view.aspect;
      camera.updateProjectionMatrix();
      this.ctx.rig.applyPreset(view.pose, true);
      camera.updateMatrixWorld();
      this.renderFrame(now);
    } finally {
      this.ctx.rig = rig;
      camera.copy(saved);
      uniforms.uCameraPos.value.copy(camera.position);
    }
  }

  /** Stop booting: init() returns before the next system's init (the caller then disposes). */
  abort(): void {
    if (this.aborted) return;
    this.aborted = true; this.lifetime.abort(); this.stop(); this.preparation.invalidate();
    this.releaseBooting();
    this.clearDeferredTimer();
    // The app waits for boot to settle before dispose; do not leave the data worker/feed alive meanwhile.
    try { this.ctx.services.get("sound")?.dispose(); }
    catch (error) { console.warn("[harbour] sound dispose failed", error); }
    for (const system of this.begun) if (system.name === "data") {
      this.disposeSystem(system); this.begun.delete(system); this.ready.delete(system);
    }
  }

  private disposeSystem(system: WorldSystem): void {
    try { system.dispose(this.ctx); }
    catch (error) { console.warn(`[harbour] ${system.name} dispose failed`, error); }
  }

  /** The deferred systems, one after another in registration order, once the first frame is out. */
  private async initLater(): Promise<void> {
    this.deferredStarted = true;
    this.clearDeferredTimer();
    const boot = this.stats.boot ?? {};
    try {
      for (const s of this.later) {
        if (this.disposed || this.aborted) return;
        const t = performance.now();
        this.begun.add(s);
        const additions = new Map<THREE.Object3D, boolean>();
        const hide = (event: { child: THREE.Object3D }) => {
          additions.set(event.child, event.child.visible); event.child.visible = false;
        };
        try {
          // Only the synchronous part of init is attributable: across an await any system may add to the scene.
          let init: void | Promise<void>;
          this.ctx.scene.addEventListener("childadded", hide);
          try { init = s.init(this.ctx); } finally { this.ctx.scene.removeEventListener("childadded", hide); }
          await init;
          if (this.disposed || this.aborted) { this.disposeSystem(s); return; }
          const w = this.container.clientWidth || innerWidth, h = this.container.clientHeight || innerHeight;
          s.resize?.(w, h, this.ctx);
          for (const root of additions.keys()) {
            await prepareDetached(this.preparation, root, s.name, () => this.disposed || this.aborted);
          }
          if (this.disposed || this.aborted) { this.disposeSystem(s); return; }
          this.ready.add(s);
          boot[s.name] = Math.round(performance.now() - t);
        } catch (error) {
          if (!this.disposed && !this.aborted) console.error(`[harbour] ${s.name} init failed`, error);
          this.disposeSystem(s);
        } finally {
          for (const [root, visible] of additions) root.visible = visible;
        }
      }
    } finally {
      if (!this.disposed) this.markDeferredReady();
    }
  }

  private markDeferredReady(): void {
    this.deferredSettled = true;
    (this.governor as { setDeferredReady?: () => void }).setDeferredReady?.();
  }

  /** Opt-in 30 Hz idle cadence (QualityGovernor.vigilTick); default off. */
  get vigilMode(): boolean { return (this.governor as { vigilMode?: boolean }).vigilMode ?? false; }

  /**
   * Opt in to (or out of) the vigil cadence: while visible and idle the harbour renders at a steady 30 Hz; pointer,
   * wheel or keyboard input, a lightning flash or a staged moment restores the full rate for three seconds.
   */
  setVigilMode(enabled: boolean): void {
    if (this.disposed) return;
    if (enabled && this.aborted) return;
    this.governor.setVigilMode(enabled, performance.now());
    if (enabled === this.vigilListening) return;
    this.vigilListening = enabled;
    const wake = this.vigilWake ??= () => { this.governor.wakeVigil(performance.now()); };
    for (const type of VIGIL_WAKE_EVENTS) {
      if (enabled) addEventListener(type, wake, { capture: true, passive: true });
      else removeEventListener(type, wake, { capture: true });
    }
  }

  /** rAF gate under the vigil cadence: active lightning and live staged moments play at full rate; idle frames pace at 30 Hz. */
  private vigilFrame(now: number): boolean {
    const { ctx } = this;
    const reduced = ctx.services.get("motion")?.reduced === true;
    const moment = ctx.services.get("events")?.current;
    const liveMoment = !reduced && moment != null && (typeof moment.endMs !== "number" || moment.endMs > Date.now());
    const liveFlash = !reduced && !document.hidden && ctx.uniforms.uLightning.value > VIGIL_FLASH;
    if (liveFlash || liveMoment) this.governor.wakeVigil(now);
    return this.governor.vigilTick(now);
  }

  /** Release the boot preparation allowance once, cancelling its first-frame fallback. */
  private releaseBooting(): void {
    if (this.bootingFallbackTimer !== undefined) { clearTimeout(this.bootingFallbackTimer); this.bootingFallbackTimer = undefined; }
    if (this.bootingReleased) return;
    this.bootingReleased = true;
    this.preparation.queue.setBooting(false);
  }

  private clearDeferredTimer(): void {
    if (this.deferredFallbackTimer !== undefined) { clearTimeout(this.deferredFallbackTimer); this.deferredFallbackTimer = undefined; }
  }

  /** Start deferred overlays once: after the complete fleet opens decoration, or the bounded fallback. */
  private openDeferred(): void {
    if (this.deferredStarted || this.disposed || this.aborted) return;
    this.deferredStarted = true;
    this.clearDeferredTimer();
    if (this.later.length) void this.initLater();
    else this.markDeferredReady();
  }

  /** First composer frame: schedule bounded fallbacks while waiting for the complete fleet. */
  private onFirstFrame(): void {
    if (!this.bootingReleased) {
      this.bootingFallbackTimer = setTimeout(() => this.releaseBooting(), BOOTING_FALLBACK_MS);
    }
    if (this.deferredStarted) return;
    if (this.ctx.assets.decorationsReady) this.openDeferred();
    else if (this.later.length) {
      this.deferredFallbackTimer = setTimeout(() => this.openDeferred(), DEFERRED_INIT_FALLBACK_MS);
    } else this.openDeferred();
  }

  start(): void {
    this.requestedRunning = true;
    this.reconcileRunning();
  }

  private reconcileRunning(): void {
    const shouldRun = this.booted && this.requestedRunning && !document.hidden && !this.disposed && !this.aborted;
    if (!shouldRun) {
      if (this.running) this.governor.pause();
      this.running = false; cancelAnimationFrame(this.raf); this.raf = 0;
      return;
    }
    if (this.running) return;
    this.resize();
    this.governor.resume();
    this.running = true;
    this.clock.last = performance.now();
    const tick = (now: number) => {
      if (!this.running || document.hidden || this.disposed || this.aborted) { this.reconcileRunning(); return; }
      this.raf = requestAnimationFrame(tick);
      if (this.vigilListening && !this.vigilFrame(now)) return;
      this.frame(now);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop(): void { this.requestedRunning = false; this.reconcileRunning(); }

  private frame(now: number): void {
    if (this.aborted || this.disposed) return;
    try {
      this.graphics.assertValid();
      if (this.printView) this.renderPrint(now, this.printView);
      else this.renderFrame(now);
      this.failedFrames = 0;
    } catch (error) {
      if (this.aborted || this.disposed) return;
      this.logFrameError(error);
      if (failureCode(error) === "shader") {
        this.abort(); this.transition("RECOVERING", "shader");
      } else if (++this.failedFrames >= 3) {
        this.abort(); this.transition("FAILED", "frames");
      }
    }
  }

  /** The first occurrence of each cause (a repeating frame error would otherwise flood the console). */
  private logFrameError(error: unknown): void {
    const summary = `frame failed in ${this.stage || "setup"}: ${errorSummary(error)}`;
    if (this.loggedFrameErrors.has(summary) || this.loggedFrameErrors.size >= FRAME_ERROR_CAP) return;
    this.loggedFrameErrors.add(summary);
    console.error(`[harbour] ${summary}`);
  }

  private renderFrame(now: number): void {
    if (this.profile && this.firstFrameMs !== null) { this.profiledFrame(now); return; }
    const { ctx } = this;
    const t0 = this.firstFrameMs === null ? performance.now() : 0;
    const rawDelta = Math.max(0, (now - this.clock.last) / 1000);
    const delta = Math.min(0.1, rawDelta);
    this.stage = "setup";
    this.clock.last = now;
    this.clock.elapsed += delta;
    const frame = this.frameState;
    frame.elapsed = this.clock.elapsed; frame.delta = delta; frame.nowMs = Date.now();
    ctx.uniforms.uTime.value = frame.elapsed;
    ctx.timeOfDay.update(frame.nowMs, frame.elapsed, ctx.uniforms);
    this.input.update(delta);
    ctx.rig.update(delta);
    ctx.uniforms.uCameraPos.value.copy(ctx.camera.position);
    ctx.renderer.info.reset();
    this.governor.begin();
    // The governor decides last: a new rung resizes (and clears) the canvas that this frame's readers may still copy.
    try {
      try {
        const prof = this.firstFrameMs === null ? this.stats.boot : undefined;
        for (const s of this.systems) if (this.ready.has(s)) {
          const ts = prof ? performance.now() : 0;
          this.stage = s.name;
          s.update(frame, ctx);
          if (prof) prof[`u:${s.name}`] = Math.round(performance.now() - ts);
        }
        this.stage = "post";
        this.post.update(delta, ctx.timeOfDay, ctx.rig, ctx.services.get("sky"), ctx.uniforms, ctx.services.get("motion")?.reduced ?? false);
        ctx.services.get("spray")?.flush?.();
        ctx.services.get("ocean")?.flushPostFleet?.();
        const tr = prof ? performance.now() : 0;
        this.stage = "render";
        ctx.composer.render(delta);
        this.graphics.assertValid();
        if (this.aborted || this.disposed) return;
        this.recordRendered();
        if (prof) prof["u:render"] = Math.round(performance.now() - tr);
      } finally { this.governor.endQuery(); }
      this.stage = "publish";
      if (this.firstFrameMs === null) {
        this.firstFrameMs = performance.now() - this.startMs;
        if (this.stats.boot) this.stats.boot.firstRender = Math.round(performance.now() - t0);
        for (const system of this.ready) if (system.prepareIdle) {
          void system.prepareIdle(ctx).catch((error: unknown) => {
            if (!isPreparationAbort(error)) console.error(`[harbour] ${system.name} idle preparation failed`, error);
          });
        }
        this.onFirstFrame();
      }
      this.publishStats();
    } finally { this.governor.end(rawDelta); }
  }

  /** frame() with a lap around each stage (`?prof=1` only; same order, same work). */
  private profiledFrame(now: number): void {
    const { ctx } = this;
    const p = this.profile!;
    p.frames++;
    const start = performance.now();
    const rafGapMs = Math.max(0, now - this.clock.last);
    const revision = this.rendered.revision;
    const textures = ctx.renderer.info.memory.textures;
    const readiness = ctx.services.get("readiness");
    if (readiness && !readiness.prepared) p.tag("route:pending");
    let t = start;
    const rawDelta = Math.max(0, (now - this.clock.last) / 1000);
    const delta = Math.min(0.1, rawDelta);
    this.stage = "setup";
    this.clock.last = now;
    this.clock.elapsed += delta;
    const frame = this.frameState;
    frame.elapsed = this.clock.elapsed; frame.delta = delta; frame.nowMs = Date.now();
    ctx.uniforms.uTime.value = frame.elapsed;
    ctx.timeOfDay.update(frame.nowMs, frame.elapsed, ctx.uniforms);
    this.input.update(delta);
    ctx.rig.update(delta);
    ctx.uniforms.uCameraPos.value.copy(ctx.camera.position);
    ctx.renderer.info.reset();
    this.governor.begin();
    try {
      try {
        t = this.lap("pre", t);
        for (const s of this.systems) if (this.ready.has(s)) { this.stage = s.name; s.update(frame, ctx); t = this.lap(s.name, t); }
        this.stage = "post";
        this.post.update(delta, ctx.timeOfDay, ctx.rig, ctx.services.get("sky"), ctx.uniforms, ctx.services.get("motion")?.reduced ?? false);
        t = this.lap("post.update", t);
        ctx.services.get("spray")?.flush?.();
        ctx.services.get("ocean")?.flushPostFleet?.();
        t = this.lap("spray", t);
        this.stage = "render";
        ctx.composer.render(delta);
        this.graphics.assertValid();
        if (this.aborted || this.disposed) return;
        this.recordRendered();
        t = this.lap("render", t);
      } finally { this.governor.endQuery(); }
      this.stage = "publish";
      this.publishStats();
      this.lap("tail", t);
      const end = this.lap("TOTAL", start);
      if (revision !== this.rendered.revision) p.tag("revision:install");
      if (textures !== ctx.renderer.info.memory.textures) p.tag("upload:texture-allocation");
      // recorded before the governor decides: the rung this frame was drawn at
      p.record({ frame: p.frames, revision: this.rendered.revision, tier: this.governor.tier,
        dpr: this.governor.dpr, cpuMs: end - start, rafGapMs });
    } finally { this.governor.end(rawDelta); }
  }

  /** One tier's complete program identity: Low/full feature, preparation/material generations and compile features. */
  private qualityIdentity(settings: QualitySettings): string {
    const materials = getHarbourMaterials(this.ctx);
    const lite = settings.tier === "low";
    const scopes = this.ctx.tierScopes ? [...this.ctx.tierScopes] : [];
    const scopeKey = `${scopes.length}:${scopes.map((scope) => scope.generation ?? 0).join(".")}`;
    return `${lite ? "lite" : "full"}:${this.preparation.generation}:${materials.generation}:${shaderFeatureKey(materials.featureIdentity(0, lite))}:${scopeKey}`;
  }

  /** True when any resident tier batch already holds the target tier's exact program identity. */
  private hasPreparedQuality(settings: QualitySettings): boolean {
    const key = this.qualityIdentity(settings);
    for (const entry of this.qualityPrograms.values()) if (entry.key === key) return true;
    return false;
  }

  /** Synchronous scopes for every v3 program owner plus the legacy materials and ocean. */
  private qualityScope(settings: QualitySettings): () => void {
    const materials = getHarbourMaterials(this.ctx);
    const lite = settings.tier === "low";
    const restores: Array<() => void> = [];
    try {
      restores.push(materials.preparationScope(lite));
      const restoreOcean = this.ctx.services.get("ocean")?.preparationScope(settings.tier);
      if (restoreOcean) restores.push(restoreOcean);
      for (const owner of this.ctx.tierScopes ?? []) restores.push(owner.preparationScope(lite));
    } catch (error) {
      for (let i = restores.length - 1; i >= 0; i--) restores[i]();
      throw error;
    }
    return () => { for (let i = restores.length - 1; i >= 0; i--) restores[i](); };
  }

  /** One resident batch per tier. Share retries across invalidations and retire only after a complete replacement. */
  private prepareQuality(settings: QualitySettings, signal?: AbortSignal, priority: PreparationPriority = "visible"): Promise<void> {
    const identity = () => this.qualityIdentity(settings);
    const targetKey = identity();
    let cached = this.qualityPreparation.get(settings.tier);
    if (cached) {
      if (priority === "visible") this.qualityPromotion.get(settings.tier)?.promote();
      return preparationConsumer(cached, signal);
    }
    // A background batch for a tier with the same program identity (e.g. High/Medium) satisfies this request.
    for (const [tier, state] of this.qualityPromotion) {
      const pending = this.qualityPreparation.get(tier);
      if (pending && state.key === targetKey) {
        cached = pending;
        if (priority === "visible") state.promote();
        return preparationConsumer(cached, signal);
      }
    }
    if (this.hasPreparedQuality(settings)) return preparationConsumer(Promise.resolve(), signal);
    const state: { priority: PreparationPriority; key: string; promote(): void } = {
      priority, key: targetKey,
      promote: () => { state.priority = "visible"; },
    };
    this.qualityPromotion.set(settings.tier, state);
    const pending = (async () => {
      const prepareOcean = this.ctx.services.get("ocean")?.prepareTier?.(settings.tier);
      if (prepareOcean) await prepareOcean;
      while (!this.disposed && !this.aborted) {
        const key = identity();
        state.key = key;
        try {
          const requestPriority = state.priority === "visible" ? "visible" : () => state.priority;
          const batch = await this.preparation.prepareWorld(() => this.qualityScope(settings), requestPriority);
          if (this.disposed || this.aborted) { batch.dispose(); break; }
          if (key !== identity()) { batch.dispose(); continue; }
          if (batch.status !== "complete") { batch.dispose(); throw new Error("Target tier preparation timed out"); }
          const previous = this.qualityPrograms.get(settings.tier);
          this.qualityPrograms.set(settings.tier, { key, batch });
          previous?.batch.dispose();
          return;
        } catch (error) { if (!isPreparationAbort(error) || this.disposed || this.aborted) throw error; }
      }
      throw new DOMException("Engine disposed", "AbortError");
    })().finally(() => {
      this.qualityPreparation.delete(settings.tier);
      this.qualityPromotion.delete(settings.tier);
    });
    this.qualityPreparation.set(settings.tier, pending);
    return preparationConsumer(pending, signal);
  }

  private warmQuality(): void {
    // Post-reveal idle: submissions yield to bounded idle tasks and warm one batch per distinct program identity.
    // Retain every tier at or below the starting tier until teardown; never eagerly construct upper-tier systems on Low.
    const rankOf = (t: QualitySettings["tier"]) => (t === "high" ? 2 : t === "medium" ? 1 : 0);
    const startRank = rankOf(this.governor.tier);
    const targets = this.governor.auto
      ? Object.values(TIERS).filter((s) => rankOf(s.tier) <= startRank)
      : [this.governor.settings];
    const seen = new Set<string>();
    for (const settings of targets) {
      const key = this.qualityIdentity(settings);
      if (seen.has(key) || this.hasPreparedQuality(settings)) continue;
      seen.add(key);
      void this.prepareQuality(settings, undefined, "background").catch((error: unknown) => {
        if (!isPreparationAbort(error)) console.error("[harbour] quality idle preparation failed", error);
      });
    }
  }

  /** Queue post-reveal warming behind the current frame; tests without a preparation service run it inline. */
  private scheduleWarmQuality(): void {
    if (this.qualityWarmScheduled) return;
    this.qualityWarmScheduled = true;
    const run = () => { if (!this.disposed && !this.aborted) this.warmQuality(); };
    const submit = (this.preparation as {
      submit?: (work: () => void, options?: { priority?: PreparationPriority; signal?: AbortSignal }) => Promise<unknown>;
    }).submit;
    if (typeof submit === "function") {
      void submit.call(this.preparation, run, { priority: "background" }).catch((error: unknown) => {
        if (!isPreparationAbort(error)) console.error("[harbour] quality idle preparation failed", error);
      });
    } else run();
  }

  private recordRendered(): void {
    if (!this.canPublish) return;
    if (this.lifecycle.state === "BOOTING") this.transition("READY", null);
    const fleet = this.ctx.services.get("fleet-frame");
    this.rendered.revision = fleet?.revision ?? 0;
    this.rendered.boats = fleet?.boats ?? 0;
    this.rendered.drawn = fleet?.drawn ?? this.rendered.boats;
    this.stats.renderedRevision = this.rendered.revision;
    this.stats.renderedBoats = this.rendered.drawn;
    if (!this.ctx.assets.decorationsReady) {
      const now = performance.now();
      this.firstRenderedAt ??= now;
      const readiness: FleetReadiness | undefined = this.ctx.services.get("readiness"), model = this.ctx.services.get("model");
      const complete = model?.hasFleet && readiness?.prepared && readiness.revision > 0
        && this.rendered.revision === readiness.revision
        // (or as many of its boats as will ever draw: DataSystem gives a persistently partial fleet 3 s)
        && (this.rendered.drawn === readiness.boats || readiness.partialRevision === readiness.revision);
      const snapshot = this.ctx.services.get("feed")?.payloads.stablecoins;
      const boatless = model?.boats.length === 0 && this.rendered.drawn === 0;
      const waiting = snapshot === undefined || snapshot.data === null || this.ctx.services.get("simulation-status")?.unavailable;
      this.ctx.assets.decorationsReady = !!complete || (!!boatless && !!waiting && now - this.firstRenderedAt >= 2000);
      if (this.ctx.assets.decorationsReady) performance.mark("pv:decorations-enabled");
    }
    if (this.firstFrameMs === null) performance.mark("pv:first-frame");
    if (this.stats.firstFleetFrameMs === null && this.rendered.drawn > 0) {
      this.stats.firstFleetFrameMs = Math.round(performance.now() - this.startMs);
      performance.mark("pv:first-fleet-frame");
    }
    if (this.ctx.assets.decorationsReady) {
      this.releaseBooting();
      if (this.firstFrameMs !== null) this.openDeferred();
      this.scheduleWarmQuality();
      // frontier 2: decorations open, deferred systems settled and the ladder calibrated
      if (!this.ctx.assets.vigilReady && this.deferredSettled && ((this.governor as { settled?: boolean }).settled ?? true)) {
        this.ctx.assets.vigilReady = true;
        performance.mark("pv:vigil-ready");
      }
    }
  }

  /** One publication path keeps ordinary and ?prof=1 rendering/statistics coherent. */
  private publishStats(): void {
    const st = this.stats, info = this.ctx.renderer.info, g = this.governor;
    st.drawCalls = info.render.calls;
    st.triangles = info.render.triangles;
    st.textures = info.memory.textures;
    st.programs = info.programs?.length ?? 0;
    st.hour = Math.round(this.ctx.timeOfDay.hour * 100) / 100;
    if (st.systems.length !== this.systems.length) st.systems = this.systems.map((s) => s.name);
    st.firstFrameMs = this.firstFrameMs === null ? null : Math.round(this.firstFrameMs);
    st.dpr = g.dpr;
    st.gpuMs = g.gpuMs === null ? null : Math.round(g.gpuMs * 100) / 100;
    st.gpuP10Ms = st.gpuMs;
    st.gpuP50Ms = g.gpuP50Ms === null ? null : Math.round(g.gpuP50Ms * 100) / 100;
    st.gpuSamples = g.gpuSamples;
    st.gpuCompletedSamples = g.gpuCompletedSamples;
    st.gpuPendingQueries = g.gpuPendingQueries;
    st.gpuDisjointSamples = g.gpuDisjointSamples;
    st.gpuSkippedQueries = g.gpuSkippedQueries;
    st.quality = g.tier;
    window.__harbourStats = st;
    for (const cb of this.renderedListeners) {
      try { cb(this.rendered); }
      catch (error) {
        if (this.loggedListeners.has(cb)) continue;
        this.loggedListeners.add(cb);
        console.error("[harbour] rendered-frame listener failed", error);
      }
    }
  }

  resize(forceSystems = false): void {
    if (this.disposed || this.aborted) return;
    const w = this.container.clientWidth || innerWidth, h = this.container.clientHeight || innerHeight;
    const { renderer, camera, composer, uniforms } = this.ctx;
    if (this.resolutionDpr !== devicePixelRatio) {
      this.resolution?.removeEventListener("change", this.onResize);
      this.resolutionDpr = devicePixelRatio;
      this.resolution = typeof matchMedia === "function" ? matchMedia(`(resolution: ${devicePixelRatio}dppx)`) : undefined;
      this.resolution?.addEventListener("change", this.onResize);
    }
    const displayCap = backingDpr(w, h, 2, this.backingLimits);
    const displayChanged = this.governor.reconcileDisplay(devicePixelRatio, displayCap);
    const dpr = this.governor.dpr;
    const displayDpr = Math.max(dpr, Math.min(2, devicePixelRatio, displayCap));
    const wantFsr = extraEnabled("fsr") && dpr < displayDpr * 0.92;
    const canFsr = wantFsr && Boolean(this.post.isFsrReady?.());
    const changed = w !== this.width || h !== this.height || dpr !== this.pixelRatio || displayDpr !== this.displayPixelRatio || canFsr !== this.fsrScaled;
    if (changed || (forceSystems && canFsr)) {
      // The shader targets resolve at submission time. A size change leaves their formats and features intact.
      this.governor.resetTiming();
      const scaled = canFsr && Boolean(this.post.applyDisplayScaling?.(w, h, dpr, displayDpr));
      if (!scaled) {
        this.post.disableFsr?.();
        renderer.setDrawingBufferSize(w, h, dpr);
        composer.setSize(w, h);
      }
      if (camera.aspect !== w / h) { camera.aspect = w / h; camera.updateProjectionMatrix(); }
      uniforms.uResolution.value.set(Math.max(1, Math.floor(w * dpr)), Math.max(1, Math.floor(h * dpr)));
      this.stats.dpr = dpr;
      // Committed only once everything took the new size, so a failed resize is retried by the next one.
      this.width = w; this.height = h; this.pixelRatio = dpr; this.displayPixelRatio = displayDpr; this.fsrScaled = scaled;
    }
    // Never before boot completes: registering FSR's passes would supersede the boot preparation in flight.
    if (this.booted && wantFsr && !canFsr && !this.post.isFsrLoadingOrLoaded?.()) {
      void this.post.ensureFsr?.(this.ctx.signal, true).then((ready) => {
        if (ready && !this.disposed && !this.aborted && this.post.isFsrReady?.()) this.resize(true);
      });
    }
    if (changed || forceSystems) for (const s of this.systems) if (this.ready.has(s)) s.resize?.(w, h, this.ctx);
    if (displayChanged) this.governor.publish();
  }

  dispose(): void {
    if (this.disposed) return;
    try {
      this.abort();
    } finally {
      this.disposed = true;
      clearTimeout(this.restorationTimer);
      const canvas = this.ctx.renderer.domElement;
      try {
        canvas.removeEventListener("webglcontextlost", this.onContextLost);
        canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
        this.lifecycleListeners.clear();
      } finally {
        try { this.releaseWorld(); }
        finally { canvas.remove(); }
      }
    }
  }

  private releaseWorld(): void {
    if (this.worldReleased) return;
    this.worldReleased = true;
    const guard = (label: string, work: () => void) => {
      try { work(); }
      catch (error) { console.warn(`[harbour] ${label} failed during teardown`, error); }
    };
    try {
      guard("stop", () => this.stop());
      guard("preparation", () => this.preparation.dispose());
      guard("quality programs", () => {
        for (const { batch } of [...this.qualityPrograms.values()]) guard("quality batch", () => batch.dispose());
      });
      this.qualityPrograms.clear();
      this.qualityPreparation.clear();
      this.qualityPromotion.clear();
      this.clearDeferredTimer();
      this.releaseBooting();
      guard("input", () => this.input.dispose());
      // Three r186's module-owned DFG LUT keeps a texture-dispose listener per renderer.
      // Release it while material uniforms still exist, before renderer.dispose clears properties.
      // Read the actual uniform: importing Three's src helper would use a different singleton.
      guard("DFG LUT", () => {
        let dfgLut: THREE.Texture | undefined;
        const findLut = (material: THREE.Material) => {
          const { uniforms } = this.ctx.renderer.properties.get(material) as { uniforms?: { dfgLUT?: { value: THREE.Texture | null } } };
          dfgLut = uniforms?.dfgLUT?.value ?? undefined;
        };
        this.ctx.scene.traverse((object) => {
          if (dfgLut) return;
          const material = (object as THREE.Mesh).material;
          if (Array.isArray(material)) {
            for (const item of material) { findLut(item); if (dfgLut) break; }
          } else if (material) findLut(material);
        });
        dfgLut?.dispose();
      });
      // a deferred system still initialising disposes itself when its init settles (initLater)
      for (const s of [...this.systems].reverse()) {
        if (this.ready.has(s) || (this.begun.has(s) && !this.later.includes(s))) this.disposeSystem(s);
      }
    } finally {
      // Shared owners, listeners and GPU handles always release even when a system or earlier step threw.
      guard("resize listener", () => removeEventListener("resize", this.onResize));
      guard("visibility listener", () => document.removeEventListener("visibilitychange", this.onVisibility));
      guard("vigil listeners", () => {
        if (!this.vigilListening || !this.vigilWake) return;
        this.vigilListening = false;
        for (const type of VIGIL_WAKE_EVENTS) removeEventListener(type, this.vigilWake, { capture: true });
      });
      guard("resolution listener", () => this.resolution?.removeEventListener("change", this.onResize));
      guard("scene listener", () => this.ctx.scene.removeEventListener("childadded", this.onSceneChild));
      guard("sound", () => this.ctx.services.get("sound")?.dispose());
      guard("motion", () => this.ctx.services.get("motion")?.dispose());
      guard("materials", () => this.ctx.services.get("materials")?.dispose());
      guard("assets", () => this.ctx.assets.dispose());
      guard("services", () => this.ctx.services.clear());
      guard("post preparation", () => this.postPreparation?.dispose());
      if (window.__harbour === this) delete window.__harbour;
      if (window.__harbourStats === this.stats) delete window.__harbourStats;
      if (window.__harbourProf === this.profile) delete window.__harbourProf;
      guard("profile", () => this.profile?.dispose());
      guard("gpu passes", () => this.gpuPasses?.dispose());
      if (window.__gpuPasses === this.gpuPasses) delete window.__gpuPasses;
      guard("governor", () => this.governor.dispose());
      this.renderedListeners.clear();
      guard("post", () => this.post.dispose());
      guard("composer", () => this.ctx.composer.dispose());
      // Module-owned textures outlive every engine: drop this renderer's listeners while it can still free their handles.
      for (const release of [releaseWorldPlaceholderTextures, releaseSpokePlaceholder, releaseFleetPlaceholder]) guard("placeholder textures", release);
      guard("renderer", () => this.ctx.renderer.dispose());
    }
  }
}
