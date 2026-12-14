import type { EngineContext, FrameState, WorldSystem } from "./engine/types";
import { abortable } from "./engine/transport";
import { LayoutSystem } from "./layout/layout-system";
import { DataSystem } from "./sim/system";
import { SkySystem } from "./sky/sky-system";
import { OceanSystem } from "./ocean/ocean-system";
import { BeamSystem } from "./beam/beam-system";
import { IslandSystem } from "./world/island-system";
import { ArchipelagoSystem } from "./world/archipelago-system";
import { LighthouseSystem } from "./world/lighthouse-system";
import { LightsSystem } from "./lights/lights-system";
import { FleetSystem } from "./fleet/fleet-system";
import { ReadingsSystem } from "./readings/readings-system";
import { LazyLifeSystem } from "./life/lazy-system";
import { LazyIdentitySystem } from "./identity/lazy-system";
import { CivicSystem } from "./civic/civic-system";
import { OfficeWorksSystem } from "./civic/office-works";
import { MomentsStage } from "./life/moments-stage";
import { WeatherSystem } from "./weather/weather-system";
import { SeasonSystem } from "./season/season-system";

/**
 * Keeps vegetation-system.ts out of harbour-app. v2: awaited before Frame 1, right after IslandSystem.renderGround().
 * v3: the archipelago lattice trees are decoration — nothing (chunk, vegetation.glb, archipelago-flora.bin) is requested
 * until the engine opens the decorations frontier (AssetStore.decorationsReady, after the first fleet frame); the
 * woodblock VegetationSystem then loads, compiles detached and joins the scene.
 */
export class LazyVegetationSystem implements WorldSystem {
  readonly name = "vegetation";
  private system: WorldSystem | undefined;
  private deferred = false;
  private started = false;
  private disposed = false;

  async init(ctx: EngineContext): Promise<void> {
    ctx.signal?.throwIfAborted();
    if (ctx.services.get("layout")?.version === 3) { this.deferred = true; return; }
    const { VegetationSystem } = await abortable(import("./world/vegetation-system"), ctx.signal);
    ctx.signal?.throwIfAborted();
    this.system = new VegetationSystem();
    await this.system.init(ctx);
  }

  /** v3: true once the deferred woodblock flora has been asked for (tests read it). */
  get requested(): boolean { return this.started; }

  private async start(ctx: EngineContext): Promise<void> {
    try {
      const { VegetationSystem } = await abortable(import("./world/vegetation-system"), ctx.signal);
      if (this.disposed || ctx.signal?.aborted) return;
      const system = new VegetationSystem();
      this.system = system;
      await system.init(ctx);
    } catch (err) {
      if (!ctx.signal?.aborted && !this.disposed) console.warn("[harbour] archipelago flora unavailable", err);
    }
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (this.deferred && !this.started && ctx.assets.decorationsReady) {
      this.started = true;
      void this.start(ctx);
    }
    this.system?.update(frame, ctx);
  }
  resize(width: number, height: number, ctx: EngineContext): void { this.system?.resize?.(width, height, ctx); }
  dispose(ctx: EngineContext): void { this.disposed = true; this.system?.dispose(ctx); this.system = undefined; }
}

/**
 * Keeps groundcover-system.ts (and its procedural kit + shader) out of harbour-app. v2: awaited before Frame 1, right
 * after IslandSystem.renderGround(). v3: the archipelago ground cover is decoration — nothing (chunk,
 * archipelago-groundcover.bin) is requested until the engine opens the decorations frontier (AssetStore.decorationsReady,
 * after the first fleet frame); the woodblock GroundCoverSystem (hb_wb_groundcover) then loads, compiles detached and
 * joins the scene. A missing bin skips it quietly.
 */
export class LazyGroundCoverSystem implements WorldSystem {
  readonly name = "groundcover";
  private system: WorldSystem | undefined;
  private deferred = false;
  private started = false;
  private disposed = false;

  async init(ctx: EngineContext): Promise<void> {
    ctx.signal?.throwIfAborted();
    if (ctx.services.get("layout")?.version === 3) { this.deferred = true; return; }
    const { GroundCoverSystem } = await abortable(import("./world/groundcover-system"), ctx.signal);
    ctx.signal?.throwIfAborted();
    this.system = new GroundCoverSystem();
    await this.system.init(ctx);
  }

  /** v3: true once the deferred woodblock ground cover has been asked for (tests read it). */
  get requested(): boolean { return this.started; }

  private async start(ctx: EngineContext): Promise<void> {
    try {
      const { GroundCoverSystem } = await abortable(import("./world/groundcover-system"), ctx.signal);
      if (this.disposed || ctx.signal?.aborted) return;
      const system = new GroundCoverSystem();
      this.system = system;
      await system.init(ctx);
    } catch (err) {
      if (!ctx.signal?.aborted && !this.disposed) console.warn("[harbour] archipelago groundcover unavailable", err);
    }
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (this.deferred && !this.started && ctx.assets.decorationsReady) {
      this.started = true;
      void this.start(ctx);
    }
    this.system?.update(frame, ctx);
  }
  resize(width: number, height: number, ctx: EngineContext): void { this.system?.resize?.(width, height, ctx); }
  dispose(ctx: EngineContext): void { this.disposed = true; this.system?.dispose(ctx); this.system = undefined; }
}

/**
 * Ordered registry of world systems. Each owner appends its factory here (keep order):
 *   layout → sky → ocean → island/kit → vegetation → groundcover → lighthouse → fleet → lights → labels
 */
export const SYSTEMS: Array<() => WorldSystem> = [
  () => new SeasonSystem(), // first: the calendar sets the day, foliage and snow before anything compiles
  () => new LayoutSystem(),
  () => new DataSystem(),
  () => new ReadingsSystem(),
  () => new WeatherSystem(),
  () => new SkySystem(),
  () => new OceanSystem(),
  () => new ArchipelagoSystem(), // v3 only (no-op on v2): woodblock press + cells + occlusion BVH, handed to IslandSystem
  () => new IslandSystem(),
  () => new LazyVegetationSystem(), // right after IslandSystem so renderGround() finishes before canopy meshes join the scene
  () => new LazyGroundCoverSystem(), // v2 Frame-1 / v3 post-first-frame instanced grass/ferns/maquis/flowers/scree, lazy-chunked outside harbour-app
  () => new LighthouseSystem(),
  () => new CivicSystem(),
  () => new FleetSystem(),
  () => new LazyLifeSystem(),
  () => new LazyIdentitySystem(),
  () => new OfficeWorksSystem(), // T6: after identity (it rolls the awnings the identity layer dressed)
  () => new MomentsStage(), // staged data moments (events service): launch dressing, the reef beacon's flare
  () => new LightsSystem(),
  () => new BeamSystem(),
];
