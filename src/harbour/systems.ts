import type * as THREE from "three";
import type { EngineContext, FrameState, WorldSystem } from "./engine/types";
import { abortable } from "./engine/transport";
import { isPreparationAbort } from "./engine/prepare";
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
import { WeatherSystem } from "./weather/weather-system";
import { SeasonSystem } from "./season/season-system";

const PREPARATION_ATTEMPTS = 3;

/** A frontier a lazy system waits on before anything (chunk, assets, programs) is requested. */
export type SystemGate = (ctx: EngineContext) => boolean;
/** Frontier 1: the first complete fleet frame, or the bounded boatless wait (AssetStore.decorationsReady). */
export const decorationsReady: SystemGate = (ctx) => ctx.assets.decorationsReady;
/** Frontier 2: decorations open, deferred life/identity settled and the governor calibrated (AssetStore.vigilReady). */
export const vigilReady: SystemGate = (ctx) => ctx.assets.vigilReady === true;

export interface LazySystemOptions {
  /** `[harbour] <label> unavailable` when the chunk or its init fails (default: the system name). */
  readonly label?: string;
  /**
   * Compile what the implementation's init() adds to the scene detached (hidden meanwhile) and publish it only then, for
   * systems that do not prepare their own additions. Either way the implementation joins the loop only once init() settled.
   */
  readonly prepare?: boolean;
}

/** A registry entry whose implementation chunk loads once its gate opens. */
export interface LazySystem extends WorldSystem {
  /** True once the gate opened and the implementation was asked for (tests read it). */
  readonly requested: boolean;
}

/**
 * Keeps a system's module out of harbour-app: the registry entry inits at once (it only records the gate), and the first
 * update() after `gate` opens imports `load()`'s chunk, builds the implementation and inits it. Nothing it owns (chunk,
 * assets, programs) is requested before then. Failures warn once and leave the harbour without it, never failing boot.
 * `load` must hold the literal dynamic import (so Vite splits the chunk) and resolve the implementation's class.
 */
export function lazySystem(name: string, load: () => Promise<new () => WorldSystem>, gate: SystemGate, options: LazySystemOptions = {}): new () => LazySystem {
  const label = options.label ?? name;
  return class implements LazySystem {
    readonly name = name;
    private system: WorldSystem | undefined;
    private deferred = false;
    private started = false;
    private disposed = false;

    async init(ctx: EngineContext): Promise<void> {
      ctx.signal?.throwIfAborted();
      this.deferred = true;
    }

    get requested(): boolean { return this.started; }

    private async start(ctx: EngineContext): Promise<void> {
      try {
        const Impl = await abortable(load(), ctx.signal);
        if (this.disposed || ctx.signal?.aborted) return;
        const system = new Impl();
        if (options.prepare) await this.attach(system, ctx);
        else {
          try { await system.init(ctx); } catch (err) { system.dispose(ctx); throw err; }
        }
        // Disposed or aborted meanwhile: dispose() never saw this implementation.
        if (this.disposed || ctx.signal?.aborted) { system.dispose(ctx); return; }
        this.system = system;
      } catch (err) {
        if (!ctx.signal?.aborted && !this.disposed) console.warn(`[harbour] ${label} unavailable`, err);
      }
    }

    /**
     * init() with its scene additions hidden, compiled detached, then shown together; the caller publishes it.
     * Note: systems using `prepare: true` should add scene roots synchronously inside `init(ctx)` so the
     * `childadded` hook captures only their own additions.
     */
    private async attach(system: WorldSystem, ctx: EngineContext): Promise<void> {
      const additions = new Map<THREE.Object3D, boolean>();
      const hide = (event: { child: THREE.Object3D }) => { additions.set(event.child, event.child.visible); event.child.visible = false; };
      let restored = false;
      const restoreVisibility = () => {
        if (restored) return;
        restored = true;
        for (const [root, visible] of additions) root.visible = visible;
      };
      ctx.scene.addEventListener("childadded", hide);
      try {
        let init: void | Promise<void> = undefined;
        // a synchronous init is captured exactly: nothing else can add to the scene before the listener goes
        try { init = system.init(ctx); } finally { if (!(init instanceof Promise)) ctx.scene.removeEventListener("childadded", hide); }
        try { await init; } finally { ctx.scene.removeEventListener("childadded", hide); }
        const preparation = ctx.services.get("preparation");
        for (const root of additions.keys()) {
          for (let attempt = 1; attempt <= PREPARATION_ATTEMPTS; attempt++) {
            if (this.disposed || ctx.signal?.aborted) break;
            try { await preparation?.prepareGroup(root); break; } catch (err) {
              // a live material replacement superseded the batch: retry, then show the current scenery (as Engine.initLater)
              if (!isPreparationAbort(err) || this.disposed || ctx.signal?.aborted) throw err;
            }
          }
        }
      } catch (err) {
        restoreVisibility();
        system.dispose(ctx);
        throw err;
      } finally {
        restoreVisibility();
      }
    }

    update(frame: FrameState, ctx: EngineContext): void {
      if (this.deferred && !this.started && gate(ctx)) {
        this.started = true;
        void this.start(ctx);
      }
      this.system?.update(frame, ctx);
    }
    resize(width: number, height: number, ctx: EngineContext): void { this.system?.resize?.(width, height, ctx); }
    dispose(ctx: EngineContext): void { this.disposed = true; this.system?.dispose(ctx); this.system = undefined; }
  };
}

/**
 * Keeps vegetation-system.ts out of harbour-app. v2: awaited before Frame 1, right after IslandSystem.renderGround().
 * v3: the archipelago lattice trees are decoration — nothing (chunk, vegetation.glb, archipelago-flora.bin) is requested
 * until the engine opens the decorations frontier (AssetStore.decorationsReady, after the first fleet frame); the
 * woodblock VegetationSystem then loads, compiles detached and joins the scene.
 */
export const LazyVegetationSystem = lazySystem("vegetation",
  () => import("./world/vegetation-system").then((m) => m.VegetationSystem), decorationsReady, { label: "archipelago flora" });

/**
 * Keeps groundcover-system.ts (and its procedural kit + shader) out of harbour-app. v2: awaited before Frame 1, right
 * after IslandSystem.renderGround(). v3: the archipelago ground cover is decoration — nothing (chunk,
 * archipelago-groundcover.bin) is requested until the engine opens the decorations frontier (AssetStore.decorationsReady,
 * after the first fleet frame); the woodblock GroundCoverSystem (hb_wb_groundcover) then loads, compiles detached and
 * joins the scene. A missing bin skips it quietly.
 */
export const LazyGroundCoverSystem = lazySystem("groundcover",
  () => import("./world/groundcover-system").then((m) => m.GroundCoverSystem), decorationsReady, { label: "archipelago groundcover" });

/**
 * T6 office works (civic/office-works.ts) behind the decorations frontier: the scaffold kit only ever dresses a month's
 * reading on the chain offices, so neither its chunk nor office-works.glb belongs to the first frame. The registry name
 * stays the implementation's (docs/pharosville/RUNTIME_FACTS.md lists the registry by it).
 */
export const OfficeWorksSystem = lazySystem("office-works",
  () => import("./civic/office-works").then((m) => m.OfficeWorksSystem), decorationsReady, { label: "office works" });

/**
 * Staged data moments (life/moments-stage.ts) behind the decorations frontier: nothing is staged on the first load, and
 * the events service is polled (`current`), so a moment staged before the stage joins still dresses. Its reef-beacon
 * flare compiles detached before it joins the scene.
 */
export const MomentsStage = lazySystem("moments-stage",
  () => import("./life/moments-stage").then((m) => m.MomentsStage), decorationsReady, { label: "moments stage", prepare: true });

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
  () => new OfficeWorksSystem(), // T6: after identity (it rolls the awnings the identity layer dressed); lazy, decorations frontier
  () => new MomentsStage(), // staged data moments (events service): launch dressing, the reef beacon's flare; lazy, decorations frontier
  () => new LightsSystem(),
  () => new BeamSystem(),
];
