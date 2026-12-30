/**
 * DataSystem: feed → model → sim. Registers the 'model' (HarbourModel) and 'sim' (HarbourSim)
 * services and advances the sim once per frame, before the fleet reads `sim.pose`.
 *
 * Dev only (never in production builds): `?sim=1` logs the under-way count every 10 s;
 * `?simspeed=N` runs the sim clock N×; `?simdebug=1` draws plain hull markers from the poses;
 * `?simat=<epoch ms>` starts the sim clock there; the 'simclock' service shifts it (gate captures).
 * `?simevent=tow|shoals|launch[:<coin id>]` stages one snapshot diff ~6 s after the data lands (lane MOTION
 * captures of 07-M6/M7/M12): a coin under way dies (towed to Wreck Cove) or depegs (adrift to the Shoals), or
 * a medium coin missing from the first snapshot appears (launched down the ways).
 *
 * Reduced motion (the 'motion' service: prefers-reduced-motion or ?motion=reduce) HOLDS the sim clock:
 * every boat lies still at the pose she had (no sailing, no swinging to her mooring). When it turns off
 * the clock runs on from where it was held (it then lags wall time by the pause), so nothing jumps.
 * The model and its freshness always read the real clock.
 */
import { fleetPreparation, workerPlanFingerprint, type PreparedFleet } from "../fleet/preparation";
import { isAbort } from "../engine/failure";
import type { EngineContext, FrameState, ReadinessState, SimulationStatus, WorldSystem } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import { HarbourFeed } from "../data/fetch";
import { buildHarbourModel } from "../model/build";
import { harbourChains } from "./archipelago";
import { allTruth } from "../model/truth";
import type { HarbourModel, HarbourPayloads } from "../model/types";
import { HarbourSim, PH_SAILING } from "./sim";
import type { CoastGrid } from "./obstacles";
import { SimDebugMarkers } from "./debug-markers";
import { warmLegsOffThread, type WarmLegs } from "./warm-legs";
import { loadSdfCoast } from "../ocean/sdf-image";
import { ensureMotionService } from "../engine/motion";
import type { PharosVilleApiEndpointKey } from "@shared/types/pharosville-endpoint-keys";

/** Re-evaluate freshness this often even without new payloads (a silent feed must turn stale). */
const TRUTH_RECHECK_MS = 30_000;
/** Match the published partial-fleet reveal deadline so deferred content is not stranded forever. */
const FLEET_WAIT_MS = 3_000;
/** Only these arrivals change the fleet's structure/plan; the other five are content refreshments. */
const STRUCTURAL_ENDPOINTS: ReadonlySet<PharosVilleApiEndpointKey> = new Set(["stablecoins", "pegSummary"]);

/** Waits before the first, second and third retry of a lost worker, or of a fleet that would not install (ms). */
const RETRY_MS = [1000, 5000, 15000];

/** `partialRevision`: that installed revision has shown fewer boats than it holds for FLEET_WAIT_MS; what waits for the whole fleet may go on. */
export interface FleetReadiness extends ReadinessState { partialRevision?: number }

const SPENT = "Fleet updates paused. Retry fleet updates.";

export interface SimulationClock { shift(ms: number): void; now(): number }

/** The sea SDF's coast channel (R), rows from minZ, or null (the sim then uses the layout's coast outline). */
async function loadCoast(ctx: EngineContext, layout: HarbourLayout): Promise<CoastGrid | null> {
  const url = layout.sea?.sdf, bounds = layout.sea?.bounds as [number, number, number, number] | undefined;
  if (!url || !bounds) return null;
  const img = await loadSdfCoast(ctx, url);
  if (!img || img.width !== img.height) return null;
  return { data: img.coast, size: img.width, bounds };
}

export class DataSystem implements WorldSystem {
  readonly name = "data";
  private feed: HarbourFeed | null = null;
  private sim: HarbourSim | null = null;
  private layout: HarbourLayout | null = null;
  private dirty = false;
  private truthSig = "";
  private lastBuild = 0;
  private logEvery = 0;
  private lastLog = 0;
  private arrivals = 0;
  private lastDockings = 0;
  private speed = 1;
  private markers: SimDebugMarkers | null = null;
  private t0 = 0;
  /** Dev only: sim clock offset (ms) from wall time. */
  private offset = 0;
  /** Reduced motion: the sim time (ms) the clock is held at, else null; and the lag accrued by past holds. */
  private heldAt: number | null = null;
  private motionLag = 0;
  private unsubMotion: (() => void) | null = null;
  private warm: WarmLegs | null = null;
  /** Coast SDF decode started in prepareResources; init reuses this same promise. */
  private coastJob: Promise<CoastGrid | null> | null = null;
  /** Dev: a staged snapshot diff (?simevent): kind, coin (chosen when it fires), when (ms, wall) it fires. */
  private devEvent: { kind: string; id: string | null; at: number; fired: boolean } | null = null;
  /** One task owns preparation; frames only consume an already installed coherent revision. */
  private queued: number | undefined;
  private preparing = false;
  private fleetAbort: AbortController | null = null;
  private warmed = false;
  private workerFailed = false;
  private restartWarm: (() => void) | null = null;
  private generation = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryRemaining = 0;
  private retryPending = false;
  private restartAttempt = true;
  /** What the pending retry does: restart the worker, or only install the fleet again. */
  private retryAction: (() => void) | null = null;
  /** The present inputs would not install: no further try before the retry timer, newer inputs or a manual retry. */
  private adoptionHeld = false;
  private unsubscribeRecovery: (() => void) | null = null;
  readonly status: SimulationStatus = { unavailable: false, phase: "starting", reason: null, attempt: 0, nextRetryAtMs: null, message: "", retry: () => {} };
  /** Last installed snapshots retain their original ages if the worker becomes unavailable. */
  private installedPayloads: HarbourPayloads | null = null;
  private structuralRevision = 0;
  private contentRevision = 0;
  private appliedStructuralRevision = 0;
  private appliedContentRevision = 0;
  private consumedStructuralRevision = 0;
  private installedFingerprint = "";
  private candidateFingerprint: string | null = null;
  private firstRendered = false;
  private partialSince: number | null = null;
  private partialRevision = 0;
  private preparedPose = false;
  private refilling = false;
  private nextRefill = 0;
  private workerPlanKey = "";
  private returning = false;
  private returnFadeAt: number | null = null;
  private returnReconciled = false;
  readonly readiness: FleetReadiness = { revision: 0, boats: 0, prepared: false };

  /** Start the sea SDF fetch/level-0 decode as soon as layout resolves, overlapping other boot work. */
  async prepareResources(ctx: EngineContext): Promise<void> {
    const layout = ctx.services.get("layout");
    if (!layout) return;
    this.coastJob ??= loadCoast(ctx, layout);
    await this.coastJob;
  }

  async init(ctx: EngineContext): Promise<void> {
    fleetPreparation(ctx);
    ctx.services.set("readiness", this.readiness);
    ctx.services.set("simulation-status", this.status);
    const layout = ctx.services.get("layout");
    const initial = Object.freeze({});
    if (!layout) {
      // Publish a terminal empty world too: reveal must never wait for a service this path cannot install.
      ctx.services.set("model-payloads", initial);
      ctx.services.set("model", buildHarbourModel(initial, Date.now()));
      Object.assign(this.status, { unavailable: true, phase: "unavailable", message: SPENT });
      console.warn("[harbour] data: no layout service; the fleet stays empty");
      return;
    }
    this.layout = layout;
    const q = new URLSearchParams(location.search);
    if (import.meta.env.DEV) {
      if (q.get("sim") === "1") this.logEvery = 10_000;
      const s = Number(q.get("simspeed"));
      if (Number.isFinite(s) && s > 0) this.speed = s;
      if (q.get("simdebug") === "1") this.markers = new SimDebugMarkers(ctx.scene);
      const at = Number(q.get("simat"));
      if (q.has("simat") && Number.isFinite(at)) this.offset = at - Date.now();
      ctx.services.set("simclock", { shift: (ms: number) => { if (Number.isFinite(ms)) this.offset += ms; }, now: () => this.simClock(Date.now()) });
      const ev = q.get("simevent");
      if (ev) { const [kind, id] = ev.split(":"); this.devEvent = { kind, id: id ?? null, at: Infinity, fired: false }; }
    }
    this.t0 = Date.now();
    const motion = ensureMotionService(ctx);
    const hold = (reduced: boolean) => {
      const wall = this.simNow(Date.now()) - this.motionLag;
      if (reduced && this.heldAt === null) { this.heldAt = wall; this.sim?.settleMotion(wall); }
      else if (!reduced && this.heldAt !== null) { this.motionLag += wall - this.heldAt; this.heldAt = null; this.sim?.resumeMotion(this.simClock(Date.now())); }
    };
    hold(motion.reduced);
    this.unsubMotion = motion.subscribe(hold);
    // the payloads are asked for first: the round trip overlaps the worker warmup and everything after it
    const feed = this.feed = new HarbourFeed();
    feed.subscribe((_payloads, key) => {
      // Unknown keys from older callers are structural: never soften cancellation by guessing.
      if (key === undefined || STRUCTURAL_ENDPOINTS.has(key) || (key === "safetyGrades" && this.safetyGradesChangesPlan())) {
        this.structuralRevision++;
        this.fleetAbort?.abort();
      } else {
        this.contentRevision++;
      }
      this.dirty = true;
      this.releaseAdoption();
      this.queuePreparation(ctx);
    });
    ctx.services.set("feed", feed);
    void feed.start();
    // the island's real coastline, from the baked sea SDF (prefetched in prepareResources when available)
    const coasting = this.coastJob ?? (this.coastJob = loadCoast(ctx, layout));
    // One persistent owner starts alongside the coast/API requests; no partial public installs.
    const startWarm = this.restartWarm = () => {
      this.fleetAbort?.abort();
      const generation = ++this.generation;
      this.structuralRevision++;
      this.warm?.stop();
      this.adoptionHeld = false;
      this.warmed = false; this.workerFailed = false; this.preparing = false; this.refilling = false; this.nextRefill = 0; this.workerPlanKey = ""; this.candidateFingerprint = null; this.dirty = true;
      const current = () => this.feed === feed && this.generation === generation;
      const warm = this.warm = warmLegsOffThread(layout, coasting,
        (error) => { if (current()) this.workerUnavailable(ctx, feed, error); });
      void warm.done.then(() => {
        if (this.feed !== feed || this.warm !== warm) return;
        this.warmed = true; this.queuePreparation(ctx);
      }, () => { if (this.feed === feed && this.warm === warm) this.warmed = false; });
    };
    this.status.retry = () => {
      if (this.feed !== feed || this.status.phase !== "unavailable") return;
      this.status.attempt = 0;
      this.status.phase = "recovering";
      this.status.message = this.waiting();
      this.scheduleRetry(feed, 0, false, this.adoptionHeld && !this.workerFailed ? () => this.retryAdoption(ctx) : this.restartWarm);
    };
    const resume = () => this.resumeRetry(feed);
    const visibility = () => {
      resume();
      if (document.hidden) { this.returning = true; this.returnFadeAt = null; this.returnReconciled = false; if (this.sim) { this.sim.resumeHolding = true; this.sim.resumeOpacity = 1; } }
      else if (this.returning) { this.nextRefill = 0; this.refillPaths(ctx, this.simClock(Date.now())); }
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", resume);
    window.addEventListener("offline", resume);
    this.unsubscribeRecovery = () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", resume);
    };
    startWarm();
    const coast = await coasting;
    if (this.feed !== feed) return; // disposed meanwhile
    const now = this.simNow(Date.now());
    // AWAITING DATA: an empty, unavailable model until the first payloads land — never a fixture fleet
    const empty = buildHarbourModel(initial, now, { pieredChains: harbourChains(layout) });
    // Build the fast single-buffer obstacle field locally (~25–35 ms); the worker warms routes/legs
    // asynchronously and its 30 s deadline no longer stalls serial boot.
    this.sim = new HarbourSim(empty, layout, this.simClock(Date.now()), coast);
    ctx.services.set("model-payloads", initial);
    ctx.services.set("model", empty);
    ctx.services.set("sim", this.sim);
    this.queuePreparation(ctx);
  }

  private workerUnavailable(ctx: EngineContext, feed: HarbourFeed, error: unknown): void {
    if (this.feed !== feed || this.workerFailed) return;
    this.warmed = false; this.workerFailed = true; this.adoptionHeld = false; this.dirty = true; this.structuralRevision++; this.candidateFingerprint = null; this.fleetAbort?.abort();
    this.warm?.stop();
    this.status.unavailable = this.installedPayloads === null;
    this.status.reason = error instanceof Error && "reason" in error && error.reason === "timeout" ? "timeout" : "crash";
    this.status.phase = this.status.attempt >= 3 ? "unavailable" : "recovering";
    this.status.message = this.status.phase === "unavailable" ? SPENT : this.waiting();
    console.warn("[harbour] simulation preparation unavailable", error);
    if (this.status.phase === "recovering") this.scheduleRetry(feed, RETRY_MS[this.status.attempt]);
    this.queuePreparation(ctx);
  }

  /**
   * The fleet was prepared but would not install (a renderer commit threw). The last coherent revision stays; the
   * same inputs are tried again after RETRY_MS, then only on newer ones or by hand.
   */
  private adoptionFailed(ctx: EngineContext, feed: HarbourFeed): void {
    this.adoptionHeld = true;
    if (this.workerFailed) return; // the lost worker's own retries go on, and start afresh
    this.status.unavailable = this.installedPayloads === null;
    this.status.reason = null;
    const spent = this.status.attempt >= RETRY_MS.length;
    this.status.phase = spent ? "unavailable" : "recovering";
    this.status.message = spent ? SPENT : this.waiting();
    if (!spent) this.scheduleRetry(feed, RETRY_MS[this.status.attempt], true, () => this.retryAdoption(ctx));
  }

  private retryAdoption(ctx: EngineContext): void {
    this.adoptionHeld = false; this.dirty = true;
    clearTimeout(this.queued); this.queued = undefined;
    void this.prepare(ctx);
  }

  /** Newer inputs: they are tried at once, with a full set of retries of their own. */
  private releaseAdoption(): void {
    if (!this.adoptionHeld) return;
    this.adoptionHeld = false;
    if (this.workerFailed) return;
    clearTimeout(this.retryTimer); this.retryTimer = undefined; this.retryPending = false;
    Object.assign(this.status, { phase: "recovering", attempt: 0, nextRetryAtMs: null, message: this.waiting() });
  }

  /** What the status says while a retry is on its way. */
  private waiting(): string {
    return this.installedPayloads ? "Fleet updates paused. Showing saved readings." : "Fleet planning unavailable. Trying again.";
  }

  private scheduleRetry(feed: HarbourFeed, delay: number, restartAttempt = true, action = this.restartWarm): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retryRemaining = delay;
    this.restartAttempt = restartAttempt;
    this.retryAction = action;
    this.retryPending = true;
    this.status.nextRetryAtMs = Date.now() + delay;
    this.resumeRetry(feed);
  }

  private resumeRetry(feed: HarbourFeed): void {
    if (this.feed !== feed || this.status.phase !== "recovering" || !this.retryPending) return;
    if (document.hidden || navigator.onLine === false) {
      if (this.status.nextRetryAtMs !== null) this.retryRemaining = Math.max(0, this.status.nextRetryAtMs - Date.now());
      clearTimeout(this.retryTimer); this.retryTimer = undefined;
      this.status.nextRetryAtMs = null;
      return;
    }
    if (this.retryTimer !== undefined) return;
    this.status.nextRetryAtMs = Date.now() + this.retryRemaining;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.status.nextRetryAtMs = null;
      if (document.hidden || navigator.onLine === false) return;
      this.retryPending = false;
      if (this.restartAttempt) this.status.attempt++;
      this.retryAction?.();
    }, this.retryRemaining);
  }

  private buildModel(payloads: HarbourPayloads, stageDev = true): HarbourModel {
    const layout = this.layout;
    if (!layout) throw new Error("data system has no layout");
    const now = Date.now();
    const model = buildHarbourModel(payloads, this.simNow(now), { pieredChains: harbourChains(layout), truthNowMs: now });
    return stageDev && import.meta.env.DEV && this.devEvent ? this.stageDevEvent(model) : model;
  }

  /**
   * `build.ts` classifies dynamic tokenized funds from `safetyGrades`; only a changed
   * planning fingerprint is structural, so ordinary grade refreshes stay coalesced.
   */
  private safetyGradesChangesPlan(): boolean {
    const baseline = this.candidateFingerprint ?? this.installedFingerprint;
    if (!baseline || !this.feed || !this.layout || !this.sim) return false;
    const effective = this.buildModel({ ...this.feed.payloads }, false);
    return workerPlanFingerprint(effective) !== baseline;
  }

  private queuePreparation(ctx: EngineContext): void {
    if (!this.sim || !this.feed || (!this.warmed && !this.workerFailed) || this.preparing || this.adoptionHeld || this.queued !== undefined || !this.dirty) return;
    // Only eligibility + depeg state gate the first fleet. Error snapshots count as settled.
    if (!this.feed.payloads.stablecoins || !this.feed.payloads.pegSummary) return;
    // Content-only refreshes must not race the first committed fleet before it has rendered:
    // structural rebuilds and worker recovery still run immediately.
    if (!this.firstRendered && this.structuralRevision === this.appliedStructuralRevision
      && this.contentRevision !== this.appliedContentRevision) return;
    this.queued = window.setTimeout(() => {
      this.queued = undefined;
      void this.prepare(ctx);
    }, 0);
  }

  private async prepare(ctx: EngineContext): Promise<void> {
    const sim = this.sim, feed = this.feed, layout = this.layout, warm = this.warm;
    if (!sim || !feed || !layout || !warm || this.preparing) return;
    if (this.workerFailed && !this.installedPayloads) { this.dirty = false; return; }
    const generation = this.generation;
    const recovering = this.workerFailed;
    this.preparing = true;
    this.dirty = false;
    let structural = this.structuralRevision;
    let content = this.contentRevision;
    // Worker loss holds the last coherent fleet, but its original snapshots must still age.
    // This is freshness-only playback, never a replacement main-thread planning fallback.
    const snapshotPayloads = (): HarbourPayloads => Object.freeze({ ...(this.workerFailed ? this.installedPayloads : feed.payloads) });
    let payloads = snapshotPayloads();
    const modelAt = (captured: HarbourPayloads) => this.buildModel(captured);
    let fleet: PreparedFleet | undefined;
    let controller: AbortController | undefined;
    let phase: "model-build" | "worker" | "fleet" = "model-build";
    let rejected = false;
    try {
      let model = modelAt(payloads);
      const fingerprint = workerPlanFingerprint(model);
      this.candidateFingerprint = fingerprint;
      phase = "worker";
      const planning = !recovering && model.boats.length > 0 && (model.planKey !== sim.plan.key || this.workerPlanKey !== fingerprint);
      const prepared = planning ? await warm.prepare(model, this.simClock(Date.now()), sim.knownPlainPaths()) : undefined;
      if (this.feed !== feed || this.sim !== sim || this.generation !== generation || this.workerFailed !== recovering || structural < this.consumedStructuralRevision) return;
      if (prepared) {
        const additional = sim.adoptionRequests(prepared, model, this.simClock(Date.now()));
        if (additional.length) {
          const revision = sim.planRevision + (sim.plan.key === prepared.plan.key ? 0 : 1);
          const reply = await warm.paths(revision, prepared.plan.key, additional);
          if (this.feed !== feed || this.generation !== generation || this.workerFailed !== recovering) return;
          if (reply.planRevision !== revision || reply.layoutKey !== prepared.plan.key) { this.dirty = true; return; }
          prepared.paths.push(...reply.paths);
          if (reply.holds) (prepared.holds ??= []).push(...reply.holds);
        }
        this.workerPlanKey = fingerprint;
      }
      // Never publish an unseen intermediate structural model or replay its transitions.
      // Optional arrivals with identical planning inputs coalesce without restarting allocation.
      // (Only the worker's wait lets newer payloads arrive: without it the first build is already the latest.)
      if (planning) {
        phase = "model-build";
        const latestSnapshot = snapshotPayloads();
        const latest = modelAt(latestSnapshot);
        const latestFingerprint = workerPlanFingerprint(latest);
        if (latestFingerprint !== fingerprint) { this.dirty = true; return; }
        model = latest; payloads = latestSnapshot;
        this.candidateFingerprint = latestFingerprint;
        structural = this.structuralRevision;
        content = this.contentRevision;
      }
      phase = "fleet";
      controller = this.fleetAbort = new AbortController();
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
      fleet = await fleetPreparation(ctx).prepareFleet(model, prepared, this.readiness.revision + 1, signal);
      if (signal.aborted || this.feed !== feed || this.generation !== generation || structural !== this.structuralRevision || this.workerFailed !== recovering) { this.dirty = true; return; }
      if (this.contentRevision !== content) {
        const latestSnapshot = snapshotPayloads();
        const latest = modelAt(latestSnapshot);
        if (workerPlanFingerprint(latest) !== workerPlanFingerprint(model)) {
          this.dirty = true;
          this.structuralRevision++;
          return;
        }
      }
      const newerContent = this.contentRevision !== content;
      if (fleet.canCommit && !fleet.canCommit()) { this.dirty = true; return; }
      const now = this.simClock(Date.now()), candidate = fleet;
      let publishEvents: () => void;
      try {
        publishEvents = sim.transaction(() => {
          sim.setModel(model, now, prepared, this.heldAt !== null);
          sim.poseAt(now);
          candidate.commit();
        });
      } catch (error) {
        this.dirty = true;
        this.structuralRevision++;
        this.workerPlanKey = "";
        // (readings that came in meanwhile are a new candidate: tried at once)
        rejected = !newerContent;
        throw error;
      }
      this.preparedPose = true;
      this.consumedStructuralRevision = structural;
      this.appliedStructuralRevision = structural;
      this.appliedContentRevision = content;
      this.dirty = newerContent;
      this.installedPayloads = payloads;
      this.installedFingerprint = workerPlanFingerprint(model);
      this.lastBuild = Date.now();
      this.truthSig = Object.values(model.truth).map((t) => t.state).join();
      ctx.services.set("model-payloads", payloads);
      ctx.services.set("model", model);
      this.readiness.revision++;
      delete this.readiness.partialRevision;
      this.readiness.boats = model.boats.length;
      this.readiness.prepared = true;
      if (!recovering) Object.assign(this.status, { unavailable: false, phase: "ready", reason: null, attempt: 0, nextRetryAtMs: null, message: "" });
      publishEvents();
    } catch (error) {
      if (this.generation !== generation || isAbort(error)) { /* a newer preparation owns the outcome */ }
      else if (phase === "worker") this.workerUnavailable(ctx, feed, error);
      else {
        this.status.unavailable = this.installedPayloads === null;
        console.warn(`[harbour] ${phase} unavailable`, error);
        if (rejected) this.adoptionFailed(ctx, feed);
      }
    } finally {
      fleet?.dispose();
      if (this.fleetAbort === controller) this.fleetAbort = null;
      if (this.feed === feed && this.generation === generation) {
        this.preparing = false;
        this.candidateFingerprint = null;
        this.queuePreparation(ctx);
      }
    }
  }

  private refillPaths(ctx: EngineContext, nowMs: number): void {
    const sim = this.sim, warm = this.warm, feed = this.feed;
    if (!sim || !warm || !feed || !this.warmed || this.workerFailed || this.preparing || this.refilling) return;
    const requests = sim.pathRequests(nowMs), legs = [...requests.now, ...requests.soon];
    if (!legs.length) return;
    const plan = sim.plan, revision = sim.planRevision, generation = this.generation;
    this.refilling = true;
    void warm.paths(revision, plan.key, legs).then((reply) => {
      if (this.sim !== sim || this.generation !== generation || sim.plan !== plan || reply.planRevision !== revision || reply.layoutKey !== plan.key) return;
      sim.seedPaths(plan, reply.paths, reply.holds);
    }, (error: unknown) => {
      if (this.sim === sim && this.generation === generation) this.workerUnavailable(ctx, feed, error);
    }).finally(() => { if (this.generation === generation) this.refilling = false; });
  }

  /** The model's clock: wall time (dev: scaled / offset). */
  private simNow(nowMs: number): number {
    return (this.speed === 1 ? nowMs : this.t0 + (nowMs - this.t0) * this.speed) + this.offset;
  }

  /** The sim's clock: the model's, held under reduced motion and lagging by the time it was held. */
  private simClock(nowMs: number): number {
    return this.heldAt ?? this.simNow(nowMs) - this.motionLag;
  }

  // Fleet/pose installation deliberately has no animation-frame entry point.

  /** Returning tabs must age the installed readings before paths or fleet preparation can release the hold. */
  private recheckReturnTruth(ctx: EngineContext, nowMs: number): void {
    if (!this.sim || !this.installedPayloads || !this.layout) return;
    const sig = Object.values(allTruth(this.installedPayloads, nowMs)).map((t) => t.state).join();
    if (sig === this.truthSig) return;
    const model = buildHarbourModel(this.installedPayloads, this.simNow(nowMs), { pieredChains: harbourChains(this.layout), truthNowMs: nowMs });
    this.sim.model = import.meta.env.DEV && this.devEvent ? this.stageDevEvent(model) : model;
    this.sim.setStale(model.truth.stablecoins.state !== "current" && model.hasFleet, this.simClock(nowMs));
    ctx.services.set("model-payloads", this.installedPayloads);
    ctx.services.set("model", this.sim.model);
    this.truthSig = sig;
    this.dirty = true; this.structuralRevision++;
    this.fleetAbort?.abort(); // an older render candidate must not republish unaged readings
  }

  /** Dev (?simevent): before it fires, a launch's coin is left out; once fired, the coin dies / depegs / is back. */
  private stageDevEvent(model: HarbourModel): HarbourModel {
    const ev = this.devEvent!;
    if (!model.hasFleet) return model;
    if (ev.at === Infinity) ev.at = Date.now() + 6000;
    if (ev.kind === "launch") {
      ev.id ??= model.boats.find((b) => b.state === "circuit" && b.hullClass === "medium")?.id ?? null;
      // (a fleet without her is a different plan, as a real new coin's is)
      return ev.fired ? model : { ...model, planKey: `${model.planKey}#without-${ev.id}`, boats: model.boats.filter((b) => b.id !== ev.id) };
    }
    if (!ev.fired) return model;
    if (!ev.id && this.sim) {
      // a coin under way, the biggest in sight of the harbour's heart
      const p = this.sim.pose;
      let best = -1;
      for (let i = 0; i < p.count; i++) if (p.phase[i] === PH_SAILING && model.boats[i]?.state === "circuit" && (best < 0 || this.sim.layout.loa[model.boats[i].hullClass] > this.sim.layout.loa[model.boats[best].hullClass])) best = i;
      ev.id = best >= 0 ? p.ids[best] : null;
    }
    const state = ev.kind === "tow" ? "wrecked" : ev.kind === "shoals" ? "shoals" : null;
    return state ? { ...model, boats: model.boats.map((b) => (b.id === ev.id ? { ...b, state } : b)) } : model;
  }

  update(frame: FrameState, ctx: EngineContext): void {
    const sim = this.sim;
    if (!sim) return;
    // (until the engine has opened the decoration too: a revision it missed must not leave that shut)
    if (!this.firstRendered || ctx.assets?.decorationsReady === false) {
      if (!this.readiness.prepared) {
        this.partialSince = null;
        this.partialRevision = 0;
      } else {
        const rendered = ctx.services.get("fleet-frame");
        if (rendered?.revision === this.readiness.revision) {
          const drawn = rendered.drawn ?? rendered.boats;
          if (drawn === this.readiness.boats) {
            this.firstRendered = true;
            this.partialSince = null;
            delete this.readiness.partialRevision;
          } else if (this.partialRevision !== this.readiness.revision || this.partialSince === null) {
            this.partialRevision = this.readiness.revision;
            this.partialSince = frame.nowMs;
          } else if (this.partialSince != null && frame.nowMs - this.partialSince > FLEET_WAIT_MS) {
            // The UI reveals a persistently incomplete fleet after the same wait; release
            // deferred content refreshes (and, by partialRevision, the engine's decoration) instead of
            // stranding them forever.
            this.firstRendered = true;
            this.readiness.partialRevision = this.readiness.revision;
          }
        } else {
          this.partialSince = null;
          this.partialRevision = 0;
          delete this.readiness.partialRevision;
        }
      }
    }
    if (this.returning && !document.hidden) this.recheckReturnTruth(ctx, frame.nowMs);
    if (this.devEvent && !this.devEvent.fired && Date.now() >= this.devEvent.at) { this.devEvent.fired = true; this.dirty = true; this.structuralRevision++; }
    if (this.readiness.prepared && frame.nowMs - this.lastBuild > TRUTH_RECHECK_MS && this.feed) {
      // a silent feed must still age into stale: re-check freshness (cheap), rebuild only on a change
      this.lastBuild = frame.nowMs;
      const payloads = this.workerFailed ? this.installedPayloads ?? this.feed.payloads : this.feed.payloads;
      const sig = Object.values(allTruth(payloads, frame.nowMs)).map((t) => t.state).join(); // freshness uses wall time
      if (sig !== this.truthSig) { this.dirty = true; this.structuralRevision++; }
    }
    if (this.dirty) this.queuePreparation(ctx);
    let holdReturn = this.returning;
    if (this.returning && !document.hidden) {
      const reduced = this.heldAt !== null;
      if (this.returnFadeAt !== null || reduced || this.workerFailed || !sim.pathRequests(this.simClock(frame.nowMs)).now.length) {
        this.returnFadeAt ??= frame.nowMs;
        const u = reduced ? 1 : Math.min(1, (frame.nowMs - this.returnFadeAt) / 250);
        sim.resumeOpacity = Math.abs(1 - 2 * u);
        if (u >= 0.5 && !this.returnReconciled) { sim.resetHistory(); this.returnReconciled = true; }
        holdReturn = u < 0.5;
        if (u === 1) { this.returning = false; this.returnFadeAt = null; }
      }
    }
    sim.resumeHolding = holdReturn;
    const pose = !this.readiness.prepared || this.preparedPose || holdReturn ? sim.pose : sim.poseAt(this.simClock(frame.nowMs));
    this.preparedPose = false;
    if (frame.nowMs >= this.nextRefill) { this.nextRefill = frame.nowMs + 1000; this.refillPaths(ctx, this.simClock(frame.nowMs)); }
    this.markers?.update(sim);
    if (this.logEvery) {
      this.arrivals += sim.stats.dockings - this.lastDockings;
      this.lastDockings = sim.stats.dockings;
      if (frame.nowMs - this.lastLog >= this.logEvery) {
        const dt = (frame.nowMs - this.lastLog) / 60_000;
        if (this.lastLog) {
          const s = sim.stats;
          console.info(`[harbour sim] under way ${s.underWay} · docked ${s.docked} · moored ${s.moored} · anchored ${s.anchored} · voyages ${s.voyages} · dockings/min ${(this.arrivals / (dt * this.speed)).toFixed(1)} · boats ${pose.count}${sim.frozen ? " · STALE (holding)" : ""}`);
        }
        this.arrivals = 0;
        this.lastLog = frame.nowMs;
      }
    }
  }

  dispose(ctx: EngineContext): void {
    this.fleetAbort?.abort();
    this.generation++;
    clearTimeout(this.retryTimer); this.retryTimer = undefined; this.retryPending = false;
    this.unsubscribeRecovery?.(); this.unsubscribeRecovery = null;
    clearTimeout(this.queued);
    this.queued = undefined;
    this.feed?.stop();
    this.warm?.stop(); this.warm = null;
    this.unsubMotion?.(); this.unsubMotion = null;
    this.markers?.dispose();
    this.feed = null;
    this.sim = null;
    this.coastJob = null;
    this.warmed = false; this.preparing = false; this.dirty = false; this.preparedPose = false;
    this.workerFailed = false; this.installedPayloads = null;
    this.restartWarm = null; this.retryAction = null; this.adoptionHeld = false;
    this.returning = false; this.returnFadeAt = null; this.returnReconciled = false;
    Object.assign(this.status, { unavailable: false, phase: "starting", reason: null, attempt: 0, nextRetryAtMs: null, message: "", retry: () => {} });
    this.readiness.prepared = false; this.readiness.boats = 0; this.readiness.revision = 0; delete this.readiness.partialRevision;
    this.structuralRevision = 0; this.contentRevision = 0;
    this.appliedStructuralRevision = 0; this.appliedContentRevision = 0; this.consumedStructuralRevision = 0;
    this.installedFingerprint = ""; this.candidateFingerprint = null;
    this.firstRendered = false; this.lastDockings = 0;
    this.partialSince = null; this.partialRevision = 0;
    ctx.services.delete("feed");
    ctx.services.delete("sim");
    ctx.services.delete("model-payloads");
    ctx.services.delete("model");
    ctx.services.delete("simclock");
    ctx.services.delete("readiness");
    ctx.services.delete("simulation-status");
  }
}
