/**
 * v3 archipelago world system (no-op on v1/v2 layouts).
 *
 * When `layout.version === 3` it, in order:
 *  1. installs the Native Woodblock Renderer v1 post chain (MRT press, ink composite, finish) — during init, so the
 *     chain is still unsealed — and opts the harbour's fleet and livery into the woodblock press before the fleet
 *     builds its material;
 *  2. loads every `layout.archipelago.cells` GLB and moves its meshes onto the woodblock surface programs;
 *  3. fetches and deserializes `layout.archipelago.occlusionBvh` and registers it as the `"occlusion"` service
 *     (picking / camera collision); a missing or bad BVH is a warning, never a boot failure;
 *  4. builds the inland-notch waterfalls (scrolling carved ribbons; no sea-level foam rings);
 *  5. hands its static root to IslandSystem (archipelagoHandoff), which then skips the legacy horseshoe island
 *     and runs the height field, AO and sun rig over the archipelago instead.
 * The Heptastadion arch sea-mist is retired here (P3-01): the one decorative kasumi owner is life/kigo-drift.ts.
 */
import * as THREE from "three";
import { TIER_PREPARATION_OWNER, type EngineContext, type FrameState, type TierPreparationScope, type WorldSystem } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import { deserializeOcclusionBVH, type OcclusionBVH } from "../engine/bvh";
import { abortable, transport } from "../engine/transport";
import { assetUrl } from "../engine/assets";
import { consumeBinary } from "../engine/prefetch";
import { getHarbourMaterials } from "./materials";
import { disableWoodblockFleet, enableWoodblockFleet } from "../fleet/fleet-material";
import { setWoodblockLivery } from "../fleet/livery";
import { ensureMotionService, MotionClock } from "../engine/motion";
import type { WoodblockMaterials } from "./woodblock-materials";
import type { Waterfalls } from "./waterfalls";
import type { PortMonumentLive, PortMonuments } from "./port-monuments";
import { setWoodblockCivicFire } from "../civic/fx";
import { lagoonFrom } from "../life/koi";
import { stormOf } from "../weather/director";

type ArchipelagoModules = [
  typeof import("../engine/woodblock-post"),
  typeof import("./woodblock-materials"),
  typeof import("./waterfalls"),
  typeof import("./port-monuments"),
];

export const ARCHIPELAGO_ROOT_NAME = "harbour-archipelago";
/** The Shoals disc when the layout carries no polygon (world x, z, radius m). */
export const SHOALS_DEFAULT: [number, number, number] = [-235, -180, 44];

export interface ArchipelagoHandoff {
  /** Static archipelago geometry (woodblock programs applied), already in the scene. */
  readonly root: THREE.Object3D;
  /** Shared woodblock surface programs for skinning v3 Pharos & civic static meshes. */
  readonly materials: WoodblockMaterials;
}

const handoffs = new WeakMap<EngineContext, ArchipelagoHandoff>();

/** IslandSystem's v3 bypass reads the archipelago root here (null on v1/v2 or before the archipelago loaded). */
export function archipelagoHandoff(ctx: EngineContext): ArchipelagoHandoff | null { return handoffs.get(ctx) ?? null; }

export function isArchipelagoLayout(layout: HarbourLayout | null | undefined): boolean { return layout?.version === 3; }

/** The Shoals disc (centroid, farthest vertex) of the layout's Shoals polygon. */
export function shoalsDisc(layout: HarbourLayout): [number, number, number] {
  const poly = layout.zones?.shoals?.polygon;
  if (!poly || poly.length < 3) return [...SHOALS_DEFAULT];
  const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length;
  const cz = poly.reduce((a, p) => a + p[1], 0) / poly.length;
  return [cx, cz, Math.max(...poly.map((p) => Math.hypot(p[0] - cx, p[1] - cz)))];
}

export class ArchipelagoSystem implements WorldSystem {
  readonly name = "archipelago";
  private active = false;
  private root: THREE.Group | null = null;
  private materials: WoodblockMaterials | null = null;
  private waterfalls: Waterfalls | null = null;
  private portMonuments: PortMonuments | null = null;
  /** P3-B the monuments' live inputs (chains rows + truth, wind, sun, Pharos), one object refilled every frame. */
  private readonly monumentLive: PortMonumentLive = { chains: null, chainsCurrent: false, windTo: null, sunDir: null, pharos: null };
  private offQuality: (() => void) | null = null;
  private clock: MotionClock | null = null;
  private occlusionSet = false;
  private resources: {
    modules: Promise<ArchipelagoModules>;
    cells: Promise<THREE.Object3D[]>;
    occlusion: Promise<OcclusionBVH | null> | null;
  } | null = null;
  private readonly scopeRemovals: Array<() => void> = [];

  /**
   * Concurrent stage: start module imports, cell GLB parsing and the occlusion BVH decode as soon as the layout
   * is attached, while Data/Sky/Ocean run their serial init. Nothing is attached to the scene or published here.
   */
  async prepareResources(ctx: EngineContext): Promise<void> {
    const layout = ctx.services.get("layout");
    if (!isArchipelagoLayout(layout) || !layout) return;
    const signal = ctx.signal;
    const assets = layout.archipelago;
    const modules = Promise.all([
      import("../engine/woodblock-post"), import("./woodblock-materials"), import("./waterfalls"), import("./port-monuments"),
    ]) as Promise<ArchipelagoModules>;
    const cells = Promise.all((assets?.cells ?? []).map(async (url) => (await ctx.assets.gltf(url)).scene));
    const occlusion = assets?.occlusionBvh ? this.prepareOcclusion(ctx, assets.occlusionBvh) : null;
    this.resources = { modules, cells, occlusion };
    try { await abortable(Promise.all([modules, cells, occlusion]), signal); }
    catch (error) { this.resources = null; throw error; }
  }

  async init(ctx: EngineContext): Promise<void> {
    const layout = ctx.services.get("layout");
    if (!isArchipelagoLayout(layout) || !layout) return;
    this.active = true;
    const signal = ctx.signal;

    // 1. the press: post chain first (it must precede seal()), then the fleet / livery opt-in
    const post = ctx.services.get("post");
    const modulesPromise = this.resources?.modules ?? (Promise.all([
      import("../engine/woodblock-post"), import("./woodblock-materials"), import("./waterfalls"), import("./port-monuments"),
    ]) as Promise<ArchipelagoModules>);
    const [postMod, matsMod, fallsMod, portsMod] = await abortable(modulesPromise, signal);
    signal?.throwIfAborted();
    if (!this.active) return; // disposed while the chunks loaded
    post?.enableWoodblock(postMod, ctx);
    const harbour = getHarbourMaterials(ctx);
    enableWoodblockFleet(harbour, { shoals: shoalsDisc(layout) });
    setWoodblockLivery(true);
    // the Burn & Mint print their fires on the Law 4 civic rung (CivicSystem builds after this system)
    setWoodblockCivicFire(true);
    const materials = this.materials = new matsMod.WoodblockMaterials(ctx.uniforms, harbour.pool);
    const quality = ctx.services.get("quality");
    const applyTier = (tier: string | undefined) => {
      const low = tier === "low";
      this.materials?.setLite(low);
      this.waterfalls?.setLite(low);
    };
    applyTier(quality?.tier);
    this.offQuality = quality?.onChange((s) => applyTier(s.tier)) ?? null;

    // 2. cells, 3. occlusion BVH (in parallel)
    const root = new THREE.Group();
    root.name = ARCHIPELAGO_ROOT_NAME;
    this.root = root;
    const assets = layout.archipelago;
    const cellsPromise = this.resources?.cells ?? Promise.all((assets?.cells ?? []).map(async (url) => {
      const gltf = await ctx.assets.gltf(url);
      return gltf.scene;
    }));
    const occlusionPromise = this.resources?.occlusion ?? (assets?.occlusionBvh ? this.prepareOcclusion(ctx, assets.occlusionBvh) : null);
    const scenes = await abortable(cellsPromise, signal);
    if (!this.active) return;
    for (const scene of scenes) {
      materials.apply(scene);
      root.add(scene);
    }
    const bvh = occlusionPromise ? await abortable(occlusionPromise, signal) : null;
    signal?.throwIfAborted();
    if (!this.active) return;
    if (bvh) {
      ctx.services.set("occlusion", bvh);
      ctx.rig?.setOcclusionBVH(bvh);
      this.occlusionSet = true;
    }
    ctx.scene.add(root);
    root.updateMatrixWorld(true);
    handoffs.set(ctx, { root, materials });

    // 4. waterfalls (outside the static root: they never enter the ground height field)
    const anchors = layout.waterfalls ?? [];
    if (anchors.length) {
      // the garden fall plunges into the Koi Lagoon, whose printed disc (LifeSystem) owns its plunge rings on Full / Medium
      const hole = layout.islands?.find((i) => i.id === "stroll-garden")?.land[0]?.holes[0];
      this.waterfalls = new fallsMod.Waterfalls(anchors, { lagoon: hole ? lagoonFrom(hole, layout.seaLevel ?? 0) : null });
      this.waterfalls.setLite(quality?.tier === "low");
      ctx.scene.add(this.waterfalls.group);
    }

    this.registerTierScopes(ctx);
    this.resources = null;

    // 6. the 7 outer Mediterranean port hero monuments (lazy-loaded AFTER pv:first-fleet-frame: 0 first-frame bytes)
    const monuments = assets?.portMonuments ?? [];
    if (monuments.length) {
      this.portMonuments = new portsMod.PortMonuments();
      this.portMonuments.init(ctx, monuments, materials);
      ctx.services.set("monuments", {
        readout: (slug) => this.portMonuments?.readout(slug) ?? null,
        subscribe: (fn) => this.portMonuments?.onChange(fn) ?? (() => {}),
      });
    }
  }

  private async prepareOcclusion(ctx: EngineContext, url: string): Promise<OcclusionBVH | null> {
    try {
      // One bounded attempt (the prefetched one on a cold boot). It is optional: a failure must never hold up boot with a retry.
      const buf = ctx.assets ? await consumeBinary(ctx.assets, url) : await transport(ctx.signal, async (signal) => {
        const res = await fetch(assetUrl(url), { signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      });
      if (!buf) throw new Error("the request failed");
      return ctx.signal?.aborted ? null : deserializeOcclusionBVH(new Uint8Array(buf));
    } catch (error) {
      if (ctx.signal?.aborted) return null;
      console.warn("[harbour] archipelago occlusion BVH unavailable: picking falls back to the scene", error);
      return null;
    }
  }

  /** Register every v3 tier-program owner for quality preparation: our materials/falls and scene-owned sky/sail. */
  private registerTierScopes(ctx: EngineContext): void {
    const scopes = ctx.tierScopes;
    if (!scopes) return;
    const add = (owner: TierPreparationScope) => {
      if (scopes.has(owner)) return;
      scopes.add(owner);
      this.scopeRemovals.push(() => { scopes.delete(owner); });
    };
    if (this.materials) add(this.materials);
    if (this.waterfalls) add(this.waterfalls);
    ctx.scene?.traverse((object) => {
      const owner = (object.userData as Record<PropertyKey, unknown> | undefined)?.[TIER_PREPARATION_OWNER] as unknown as TierPreparationScope | undefined;
      if (owner && typeof owner.preparationScope === "function") add(owner);
    });
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (!this.active) return;
    // the woodblock materials update after the sun rig (IslandSystem.update): it binds the key light's live shadow map
    if (this.portMonuments) {
      const life = ctx.services.get("life");
      const wind = life?.wind ?? 0.35;
      // P3-B the Nilometers and kinetic monuments read the installed model's chains snapshot atomically with its truth
      const model = ctx.services.get("model");
      const live = this.monumentLive;
      live.chainsCurrent = model?.truth?.chains?.state === "current";
      live.chains = model?.readings?.chainRows ?? null;
      live.windTo = life?.windTo ?? null;
      live.sunDir = ctx.uniforms.uSunDir?.value ?? null;
      live.pharos = ctx.services.get("lighthouse")?.position ?? null;
      this.portMonuments.update(frame.delta, wind, ensureMotionService(ctx).reduced, live);
    }
    if (!this.waterfalls) return;
    this.clock ??= new MotionClock(ensureMotionService(ctx));
    const time = this.clock.step(frame.delta);
    // the storm grade the woodblock surfaces print with (the sky deck's DEWS cover, eased)
    const cover = ctx.services.get("sky")?.shared.uWeatherSea.value.x ?? 0;
    this.waterfalls.update(time, ctx.uniforms.uNight.value, stormOf(cover));
  }

  dispose(ctx: EngineContext): void {
    this.resources = null;
    for (const remove of this.scopeRemovals.splice(0)) remove();
    if (!this.active) return;
    this.active = false;
    this.offQuality?.();
    this.offQuality = null;
    this.waterfalls?.dispose();
    this.waterfalls = null;
    this.portMonuments?.dispose();
    this.portMonuments = null;
    ctx.services.delete("monuments");
    if (this.root) ctx.scene.remove(this.root);
    this.root = null;
    this.materials?.dispose();
    this.materials = null;
    handoffs.delete(ctx);
    if (this.occlusionSet) {
      ctx.services.delete("occlusion");
      ctx.rig?.setOcclusionBVH(null);
    }
    this.occlusionSet = false;
    const harbour = ctx.services.get("materials");
    if (harbour) disableWoodblockFleet(harbour);
    setWoodblockLivery(false);
    setWoodblockCivicFire(false);
  }

  /** The woodblock programs (preparation / tests). */
  get programs(): readonly THREE.Material[] {
    return [...(this.materials?.programs ?? []), ...(this.waterfalls?.materials ?? [])];
  }
}
