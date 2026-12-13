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
 *  4. builds the inland-notch waterfalls (scrolling ribbons ending in soft mist; no sea-level foam rings);
 *  5. hands its static root to IslandSystem (archipelagoHandoff), which then skips the legacy horseshoe island
 *     and runs the height field, AO and sun rig over the archipelago instead.
 */
import * as THREE from "three";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import { deserializeOcclusionBVH } from "../engine/bvh";
import { abortable } from "../engine/transport";
import { assetUrl } from "../engine/assets";
import { consumeBinary } from "../engine/prefetch";
import { getHarbourMaterials } from "./materials";
import { disableWoodblockFleet, enableWoodblockFleet } from "../fleet/fleet-material";
import { setWoodblockLivery } from "../fleet/livery";
import { ensureMotionService, MotionClock } from "../ui/services";
import type { WoodblockMaterials } from "./woodblock-materials";
import type { Waterfalls } from "./waterfalls";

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
  private offQuality: (() => void) | null = null;
  private clock: MotionClock | null = null;
  private occlusionSet = false;

  async init(ctx: EngineContext): Promise<void> {
    const layout = ctx.services.get("layout");
    if (!isArchipelagoLayout(layout) || !layout) return;
    this.active = true;
    const signal = ctx.signal;

    // 1. the press: post chain first (it must precede seal()), then the fleet / livery opt-in
    const post = ctx.services.get("post");
    const [postMod, matsMod, fallsMod] = await abortable(Promise.all([
      import("../engine/woodblock-post"), import("./woodblock-materials"), import("./waterfalls"),
    ]), signal);
    signal?.throwIfAborted();
    post?.enableWoodblock(postMod, ctx);
    const harbour = getHarbourMaterials(ctx);
    enableWoodblockFleet(harbour, { shoals: shoalsDisc(layout) });
    setWoodblockLivery(true);
    this.materials = new matsMod.WoodblockMaterials(ctx.uniforms, harbour.pool);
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
    const cells = (assets?.cells ?? []).map(async (url) => {
      const gltf = await ctx.assets.gltf(url);
      return gltf.scene;
    });
    const bvh = assets?.occlusionBvh ? this.loadOcclusion(ctx, assets.occlusionBvh) : Promise.resolve();
    const scenes = await abortable(Promise.all(cells), signal);
    for (const scene of scenes) {
      this.materials.apply(scene);
      root.add(scene);
    }
    await bvh;
    signal?.throwIfAborted();
    ctx.scene.add(root);
    root.updateMatrixWorld(true);
    handoffs.set(ctx, { root, materials: this.materials });

    // 4. waterfalls (outside the static root: they never enter the ground height field)
    const anchors = layout.waterfalls ?? [];
    if (anchors.length) {
      this.waterfalls = new fallsMod.Waterfalls(anchors);
      this.waterfalls.setLite(quality?.tier === "low");
      ctx.scene.add(this.waterfalls.group);
    }
  }

  private async loadOcclusion(ctx: EngineContext, url: string): Promise<void> {
    try {
      // Reuse any prefetched Brotli `.bin.br` buffer so cold boot fetches occlusion.bvh once.
      let buf = ctx.assets ? await consumeBinary(ctx.assets, url) : null;
      if (!buf) {
        const res = await fetch(assetUrl(url), ctx.signal ? { signal: ctx.signal } : undefined);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        buf = await res.arrayBuffer();
      }
      const bvh = deserializeOcclusionBVH(new Uint8Array(buf));
      if (ctx.signal?.aborted) return;
      ctx.services.set("occlusion", bvh);
      ctx.rig.setOcclusionBVH(bvh);
      this.occlusionSet = true;
    } catch (error) {
      if (ctx.signal?.aborted) return;
      console.warn("[harbour] archipelago occlusion BVH unavailable: picking falls back to the scene", error);
    }
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (!this.active) return;
    this.materials?.update(ctx);
    if (this.waterfalls) {
      this.clock ??= new MotionClock(ensureMotionService(ctx));
      // the storm grade the woodblock surfaces print with (the sky deck's DEWS cover, eased)
      const cover = ctx.services.get("sky")?.shared.uWeatherSea.value.x ?? 0;
      const storm = THREE.MathUtils.smoothstep(cover, 0.38, 0.75);
      this.waterfalls.update(this.clock.step(frame.delta), ctx.uniforms.uNight.value, storm);
    }
  }

  dispose(ctx: EngineContext): void {
    if (!this.active) return;
    this.active = false;
    this.offQuality?.();
    this.offQuality = null;
    this.waterfalls?.dispose();
    this.waterfalls = null;
    if (this.root) ctx.scene.remove(this.root);
    this.root = null;
    this.materials?.dispose();
    this.materials = null;
    handoffs.delete(ctx);
    if (this.occlusionSet) {
      ctx.services.delete("occlusion");
      ctx.rig.setOcclusionBVH(null);
    }
    this.occlusionSet = false;
    const harbour = ctx.services.get("materials");
    if (harbour) disableWoodblockFleet(harbour);
    setWoodblockLivery(false);
  }

  /** The woodblock programs (preparation / tests). */
  get programs(): readonly THREE.Material[] {
    return [...(this.materials?.programs ?? []), ...(this.waterfalls?.materials ?? [])];
  }
}
