import type * as THREE from "three";
import type { EffectComposer } from "postprocessing";
import type { CameraRig } from "./camera-rig";
import type { WorldUniforms } from "./uniforms";
import type { TimeOfDay } from "./time-of-day";
import type { AssetStore } from "./assets";
import type { PreparedPrograms } from "./prepare";
import type { SubmissionOptions } from "./preparation-queue";
import type { Services } from "./services";

/** Symbols carried by objects/materials that participate in tier-variant preparation. */
export const TIER_PREPARATION_OWNER = Symbol.for("pharosville.tierPreparationOwner");
export const PREPARATION_DEFINES = Symbol.for("pharosville.preparationDefines");

/**
 * A material owner whose programs have a Low (`HB_LITE`) variant selected for preparation through a
 * synchronous scope. `generation` tracks membership/feature changes (never tier scopes) so resident
 * quality batches invalidate when the set of programs changes.
 */
export interface TierPreparationScope {
  preparationScope(lite: boolean): () => void;
  readonly generation?: number;
}

/** Everything a world system may touch. Owned by the Engine; systems never create their own renderer/loop. */
export interface EngineContext {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly rig: CameraRig;
  readonly composer: EffectComposer;
  /** Shared GLSL uniforms (time, sun, sky palette, night factor, fog...). Systems read; TimeOfDay writes. */
  readonly uniforms: WorldUniforms;
  readonly timeOfDay: TimeOfDay;
  readonly assets: AssetStore;
  /** Publisher-owned services, read lazily as systems initialize or replace them. */
  readonly services: Services;
  /** v3 owners whose Low/full program variants the Engine toggles while preparing a tier. */
  readonly tierScopes?: Set<TierPreparationScope>;
  /** Engine lifetime; optional for standalone system fixtures. */
  readonly signal?: AbortSignal;
}

export interface FrameState {
  /** Seconds since engine start (monotonic, pauses when hidden). */
  readonly elapsed: number;
  /** Frame delta in seconds, clamped to [0, 0.1]. */
  readonly delta: number;
  /** Wall-clock UTC ms (for deterministic data-driven schedules). */
  readonly nowMs: number;
}

/**
 * A world system: ocean, sky, terrain, fleet, lighthouse, labels...
 * init() may await assets. update() is called once per frame before render, in registration order.
 * Systems that render to offscreen targets (wake) do so in update().
 */
export interface WorldSystem {
  readonly name: string;
  /**
   * Optional concurrent resource preparation, launched once layout is available and awaited before this
   * system's init(). Must not mutate the scene or publish services; init() remains the serial attach stage.
   */
  prepareResources?(ctx: EngineContext): Promise<void>;
  init(ctx: EngineContext): Promise<void> | void;
  update(frame: FrameState, ctx: EngineContext): void;
  /** Called after the camera rig resized/moved; optional. */
  resize?(width: number, height: number, ctx: EngineContext): void;
  /** Noncritical future-state programs, prepared in idle turns after the first completed frame. */
  prepareIdle?(ctx: EngineContext): Promise<void>;
  dispose(ctx: EngineContext): void;
}

/** Explicit private-pass preparation; target is resolved at issuance (resize may replace it). */
export interface PreparationEntry {
  readonly root: THREE.Object3D;
  readonly camera: THREE.Camera;
  readonly target: () => THREE.WebGLRenderTarget | null;
  readonly scene?: THREE.Scene;
}

export interface PreparationService {
  register(entry: PreparationEntry): () => void;
  /** Detached additions must await this before publication. Rejects on engine disposal. */
  prepareGroup(root: THREE.Object3D): Promise<void>;
  /** Prepare a calendar classification before publishing colour/depth versions and uniforms. */
  prepareSeason(scope: () => () => void, commit: () => void): Promise<void>;
  /** Shared frame allowance for uploads; render-target attachments are never uploaded as CPU textures. */
  stageTextures(root: THREE.Object3D): void;
  submit<T>(work: (deadline: number) => T, options?: SubmissionOptions): Promise<T>;
  stageTexture(texture: THREE.Texture, options?: SubmissionOptions): Promise<void>;
  /** A canvas texture's upload in bands of `rows` canvas rows, one band per submission (same texels). */
  stageTextureRows(texture: THREE.Texture, rows: number, options?: SubmissionOptions): Promise<void>;
  prepare(entries: readonly PreparationEntry[], scope?: () => () => void, signal?: AbortSignal): Promise<PreparedPrograms>;
}

/** Installed simulation model/plan readiness; DataSystem mutates this service in place. */
export interface ReadinessState {
  revision: number;
  boats: number;
  prepared: boolean;
}

/** Worker recovery is separate from feed freshness; unavailable retains the boatless-arrival contract. */
export interface SimulationStatus {
  unavailable: boolean;
  phase: "starting" | "ready" | "recovering" | "unavailable";
  reason: "timeout" | "crash" | null;
  attempt: number;
  nextRetryAtMs: number | null;
  message: string;
  retry(): void;
}

/** FleetSystem's posed/submitted revision and boat count, copied after a completed composer render. */
export interface RenderedFleetState {
  readonly revision: number;
  /** Hulls submitted this frame (the reveal's proof on the revision's full-pose frame). */
  readonly boats: number;
  /** Hulls proven drawable for this revision (A17 completeness; culling does not lower it). */
  readonly drawn?: number;
}

export interface HarbourStats {
  backend: "webgl2";
  drawCalls: number;
  triangles: number;
  textures: number;
  programs: number;
  hour: number;
  systems: string[];
  firstFrameMs: number | null;
  firstFleetFrameMs: number | null;
  renderedRevision: number;
  renderedBoats: number;
  /** Render pixel ratio chosen by the quality governor. */
  dpr?: number;
  /** p10 of completed current-state GPU samples, retained as the compact stats alias. */
  gpuMs?: number | null;
  gpuP10Ms?: number | null;
  gpuP50Ms?: number | null;
  /** Bounded current-state population behind p10/p50. */
  gpuSamples?: number;
  /** Cumulative non-disjoint completions (including prior states), pending and rejected queries. */
  gpuCompletedSamples?: number;
  gpuPendingQueries?: number;
  gpuDisjointSamples?: number;
  gpuSkippedQueries?: number;
  /** Quality tier chosen by the governor ('quality' service). */
  quality?: "high" | "medium" | "low";
  /** Boot profile (ms): each system's init, then the first frame's render. */
  boot?: Record<string, number>;
}
