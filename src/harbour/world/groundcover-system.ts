import * as THREE from "three";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { QualityTier } from "../engine/quality";
import { assetUrl } from "../engine/assets";
import { ARCHIPELAGO_GROUNDCOVER_URL, consumeBinary } from "../engine/prefetch";
import { transport } from "../engine/transport";
import { failureCode, isAbort } from "../engine/failure";
import { prepareDetached } from "../engine/prepare";
import { drySeasonAt } from "./ground-year";
import { buildGroundCoverKit, type GROUNDCOVER_ARCHETYPES as KIT_ARCHETYPES } from "./groundcover-kit";
import {
  decodeGroundCover as decodeCodec,
  GROUNDCOVER_ARCHETYPES,
  type DecodedArchetypeInstances,
  type DecodedGroundCover,
  type GroundCoverArchetype,
  type GroundCoverBounds,
  type StratumBand,
} from "./hbgc-codec";
import {
  createWoodblockRockDepthMaterial,
} from "./groundcover-shader";
import { archipelagoHandoff } from "./archipelago-system";
import { wbInkIn } from "./shaders/woodblock";

/**
 * Phase 4A — Frame-1 Instanced Ground-Cover & Biome Ecosystem runtime loader and system.
 *
 * The `HBGC` v1 binary format and its decoder live in hbgc-codec.ts (shared with the archipelago compiler).
 */

export { ARCHIPELAGO_GROUNDCOVER_URL };
export {
  HBGC_HEADER_BYTES,
  HBGC_MAGIC,
  HBGC_MAX_SCALE,
  HBGC_MIN_SCALE,
  HBGC_VERSION,
} from "./hbgc-codec";
export type {
  DecodedArchetypeInstances,
  DecodedGroundCover,
  GroundCoverAnchor,
  GroundCoverBounds,
  StratumBand,
} from "./hbgc-codec";

const HBGC_BOUNDS = ["minX", "minY", "minZ", "scaleX", "scaleY", "scaleZ"] as const;

/** The codec's decoder behind a bounds check: one NaN or infinite header float would place every plant nowhere. */
export function decodeGroundCover(buf: ArrayBuffer, exclude?: (x: number, z: number) => boolean): DecodedGroundCover {
  const decoded = decodeCodec(buf, exclude), { bounds } = decoded;
  for (const key of HBGC_BOUNDS) {
    const value = bounds[key];
    if (!Number.isFinite(value) || (key.startsWith("scale") && value <= 0)) throw new Error(`Invalid HBGC ${key}: ${value}`);
  }
  for (const [min, scale] of [[bounds.minX, bounds.scaleX], [bounds.minY, bounds.scaleY], [bounds.minZ, bounds.scaleZ]]) {
    if (!Number.isFinite(Math.fround(min + scale))) throw new Error(`Invalid HBGC extent: ${min} + ${scale}`);
  }
  return decoded;
}

// Compile-time pin: the codec's wire order and the kit's archetype order are the same tuple.
GROUNDCOVER_ARCHETYPES satisfies typeof KIT_ARCHETYPES;

/** Past this rig distance the fine archetypes (grass, flowers) are hidden on the CPU. */
export const HBGC_FAR_CULL_DISTANCE = 860;
/**
 * Past this rig distance EVERY archetype is hidden (rocks, maquis, coastal, urban too): beyond the longest camera fade
 * (rocks, 880 m) and the static-pose rocks' only far cut, so the woodblock rocks and their depth twin agree.
 */
export const HBGC_FAR_CULL_ALL_DISTANCE = 890;

/** Far-cull level for a rig distance: 0 all drawn, 1 grass & flowers hidden, 2 every archetype hidden. */
export function groundCoverFarLevel(distance: number): 0 | 1 | 2 {
  return distance > HBGC_FAR_CULL_ALL_DISTANCE ? 2 : distance > HBGC_FAR_CULL_DISTANCE ? 1 : 0;
}

/** True when the far-cull level hides an archetype. */
export function farCulled(level: 0 | 1 | 2, archetype: string): boolean {
  return level >= 2 || (level === 1 && (archetype === "grass" || archetype === "flowers"));
}

/** Map `QualityGovernor` `(tier, dpr)` rung to the O(1) progressive stratum band. */
export function stratumBandFor(tier: QualityTier, dpr: number): StratumBand {
  if (tier === "high") return 3;
  if (tier === "medium") return 2;
  return dpr >= 1 ? 1 : 0;
}

/** Seasonal wildflower scale `uFlowerScale` (0..1): peaks spring / early summer, recedes in winter & peak drought. */
export function flowerScaleForSeason(
  weights: readonly [number, number, number, number],
  phase: number,
): number {
  const [spring, summer, autumn, winter] = weights;
  const dry = drySeasonAt(phase);
  const raw = spring * 1.0 + summer * (1 - 0.72 * dry) * 0.80 + autumn * 0.28 + winter * 0.04;
  return THREE.MathUtils.clamp(THREE.MathUtils.smoothstep(raw, 0.08, 0.88), 0, 1);
}

function paddedBounds(b: GroundCoverBounds, pad = 3.0): { boundsBox: THREE.Box3; boundsSphere: THREE.Sphere } {
  const boundsBox = new THREE.Box3(
    new THREE.Vector3(b.minX - pad, b.minY - pad, b.minZ - pad),
    new THREE.Vector3(b.minX + b.scaleX + pad, b.minY + b.scaleY + pad, b.minZ + b.scaleZ + pad),
  );
  return { boundsBox, boundsSphere: boundsBox.getBoundingSphere(new THREE.Sphere()) };
}

/** One archetype's InstancedBufferGeometry over the kit geometry (the base is disposed; its attributes are shared). */
function instancedGeometry(
  base: THREE.BufferGeometry, archData: DecodedArchetypeInstances, boundsBox: THREE.Box3, boundsSphere: THREE.Sphere,
  attrs: readonly string[],
): THREE.InstancedBufferGeometry {
  const geom = new THREE.InstancedBufferGeometry();
  geom.name = `gc-${archData.archetype}-inst`;
  if (base.index) geom.setIndex(base.index);
  for (const attrName of attrs) {
    const attr = base.getAttribute(attrName);
    if (attr) geom.setAttribute(attrName, attr);
  }
  geom.setAttribute("aInstPos", new THREE.InstancedBufferAttribute(archData.aInstPos, 4, false));
  geom.setAttribute("aInstGround", new THREE.InstancedBufferAttribute(archData.aInstGround, 4, true));
  geom.setAttribute("aInstMeta", new THREE.InstancedBufferAttribute(archData.aInstMeta, 4, true));
  geom.instanceCount = archData.instanceCount;
  geom.boundingBox = boundsBox.clone();
  geom.boundingSphere = boundsSphere.clone();
  base.dispose();
  return geom;
}

interface ArchetypeSlot {
  readonly archetype: GroundCoverArchetype;
  readonly mesh: THREE.Mesh;
  readonly geom: THREE.InstancedBufferGeometry;
  readonly mat: THREE.Material;
  readonly stratumPrefix: readonly [number, number, number, number];
}

export interface GroundCoverSystemOptions {
  /** URL of the binary `HBGC` asset (default `/harbour/archipelago-groundcover.bin`). */
  url?: string;
  /** Optional preloaded `HBGC` buffer (for fixtures and unit tests). */
  buffer?: ArrayBuffer;
}

/**
 * Frame-1 Instanced Ground-Cover & Biome Ecosystem system.
 *
 * Designed to initialize in parallel with `island.glb`, prepare its single unified shader program
 * via `preparation.prepareGroup(root)`, and scale instance density in O(1) via `geom.instanceCount`
 * across all `QualityGovernor` rungs.
 */
export class GroundCoverSystem implements WorldSystem {
  readonly name = "groundcover";
  readonly id = "groundcover";
  readonly root = new THREE.Group();

  private readonly customUrl: string | undefined;
  private url: string;
  private readonly initialBuffer: ArrayBuffer | undefined;
  private uFlowerScale: THREE.IUniform<number> = { value: 1.0 };
  private readonly slots: ArchetypeSlot[] = [];
  private rockDepthMat: THREE.MeshDepthMaterial | null = null;
  private unsubQuality: (() => void) | null = null;
  private currentBand: StratumBand = 3;
  private lastFarCull: 0 | 1 | 2 = 0;
  /** v3: drawn by the shared hb_wb_groundcover program (owned by WoodblockMaterials, never disposed here). */
  private woodblock = false;
  private disposed = false;
  /** P3-04: the lawns' bokashi ink-in and the seconds since they attached (null once printed). */
  private inkIn: THREE.IUniform<number> | null = null;
  private inkT = 0;

  constructor(opts: GroundCoverSystemOptions = {}) {
    this.customUrl = opts.url;
    this.url = opts.url ?? ARCHIPELAGO_GROUNDCOVER_URL;
    this.initialBuffer = opts.buffer;
    this.root.name = "harbour-groundcover";
  }

  /** Active O(1) stratum band (`0=rescue, 1=low, 2=medium, 3=high`). */
  get stratumBand(): StratumBand { return this.currentBand; }

  /** Live per-archetype meshes & instance counts (for diagnostics & tests). */
  get meshes(): ReadonlyArray<THREE.Mesh> { return this.slots.map((s) => s.mesh); }

  /** True once the v3 woodblock ground cover (hb_wb_groundcover) is mounted. */
  get isWoodblock(): boolean { return this.woodblock; }

  private async fetchBinary(ctx: EngineContext): Promise<ArrayBuffer | null> {
    if (this.initialBuffer) return this.initialBuffer;
    if (ctx.assets && typeof ctx.assets === "object" && "signal" in ctx.assets && ctx.assets.signal) {
      return consumeBinary(ctx.assets, this.url);
    }
    const resolved = assetUrl(this.url);
    return transport(ctx.signal, async (signal) => {
      const res = await fetch(resolved, { signal });
      if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html")) return null;
      return res.arrayBuffer();
    });
  }

  async init(ctx: EngineContext): Promise<void> {
    ctx.signal?.throwIfAborted();
    if (typeof location !== "undefined" && new URLSearchParams(location.search).get("groundcover") === "0") {
      return;
    }
    await this.initWoodblock(ctx);
  }

  /**
   * v3: the archipelago ground cover (archipelago-groundcover.bin, compiled offline) over the same 7 procedural
   * archetypes, drawn with the woodblock MRT program hb_wb_groundcover (WoodblockMaterials.groundCover): scene colour +
   * thin silhouette ink, shin-hanga pigments and seasons, gust sway, ground AO and the Law 4 night clamp. The lazy
   * wrapper (systems.ts) calls this only after the decorations frontier opens (post first fleet frame), so it never
   * touches the first-frame bytes. A missing / 404 / empty / invalid bin (or no archipelago handoff) skips quietly.
   */
  private async initWoodblock(ctx: EngineContext): Promise<void> {
    const handoff = archipelagoHandoff(ctx);
    if (!handoff) return;
    this.url = this.customUrl ?? ARCHIPELAGO_GROUNDCOVER_URL;
    let raw: ArrayBuffer | null;
    try {
      raw = await this.fetchBinary(ctx);
    } catch (err) {
      if (ctx.signal?.aborted || isAbort(err)) throw err;
      console.warn(`[harbour] archipelago groundcover unavailable (${this.url}), skipping`, err);
      return;
    }
    ctx.signal?.throwIfAborted();
    if (!raw || raw.byteLength === 0 || this.disposed) return;
    let decoded: DecodedGroundCover;
    try {
      decoded = decodeGroundCover(raw);
    } catch (err) {
      console.warn(`[harbour] archipelago groundcover invalid (${this.url}), skipping`, err);
      return;
    }
    if (decoded.totalInstances === 0) return;

    const material = handoff.materials.groundCover();
    // the seasonal wildflower scale: this system writes the shared program's own uniform (never swapped after compile)
    this.uFlowerScale = handoff.materials.gcUniforms.uWbFlowerScale;
    const rockDepth = createWoodblockRockDepthMaterial();
    const kit = buildGroundCoverKit();
    const { boundsBox, boundsSphere } = paddedBounds(decoded.bounds);
    for (const archData of decoded.archetypes) {
      const base = kit[archData.archetype];
      const geom = instancedGeometry(base, archData, boundsBox, boundsSphere, ["position", "normal", "aBladeT", "aPart"]);
      const mesh = new THREE.Mesh(geom, material);
      mesh.name = `gc-${archData.archetype}`;
      mesh.frustumCulled = false;
      mesh.receiveShadow = false; // the woodblock programs sample the key shadow themselves
      mesh.castShadow = archData.archetype === "rocks";
      if (archData.archetype === "rocks") mesh.customDepthMaterial = rockDepth;
      this.root.add(mesh);
      this.slots.push({ archetype: archData.archetype, mesh, geom, mat: material, stratumPrefix: archData.stratumPrefix });
    }
    this.rockDepthMat = rockDepth;
    this.woodblock = true;

    this.syncFlowerScale(ctx);
    const quality = ctx.services.get("quality");
    if (quality) {
      this.applyQuality(quality.tier, quality.dpr, ctx, false);
      this.unsubQuality = quality.onChange((s, dpr) => this.applyQuality(s.tier, dpr, ctx, true));
    } else {
      this.applyQuality("high", 1.5, ctx, false);
    }
    this.root.updateMatrixWorld(true);
    // compile hb_wb_groundcover detached, so the lawns never hitch the frame they join
    try {
      await prepareDetached(ctx.services.get("preparation"), this.root, "archipelago groundcover", () => this.disposed || !!ctx.signal?.aborted);
    } catch (err) {
      // a program that cannot link would fail the live frame it joins
      if (failureCode(err) === "shader") throw err;
      console.warn("[harbour] archipelago groundcover preparation failed", err);
    }
    ctx.signal?.throwIfAborted();
    if (this.disposed) return;
    ctx.scene.add(this.root);
    ctx.services.get("sun")?.casters.invalidate();
    // P3-04: the lawns print in (bokashi ink-in over WB_INK_IN.seconds; an instant cut under reduced motion)
    this.inkIn = (material.uniforms as Record<string, THREE.IUniform<number>>).uWbInkIn ?? null;
    this.inkT = 0;
    this.stepInkIn(0, ctx);
  }

  private stepInkIn(dt: number, ctx: EngineContext): void {
    if (!this.inkIn) return;
    this.inkT += dt;
    this.inkIn.value = wbInkIn(this.inkT, ctx.services.get("motion")?.reduced ?? false);
    if (this.inkIn.value >= 1) this.inkIn = null;
  }

  /** Apply O(1) stratum instance count & rock shadow casting toggle for the active quality rung. */
  applyQuality(tier: QualityTier, dpr: number, ctx?: EngineContext, invalidateShadows = true): void {
    const band = stratumBandFor(tier, dpr);
    this.currentBand = band;
    let rockShadowChanged = false;
    for (const slot of this.slots) {
      const nextCount = slot.stratumPrefix[band];
      const countChanged = slot.geom.instanceCount !== nextCount;
      slot.geom.instanceCount = nextCount;
      if (slot.archetype === "rocks") {
        const nextCast = tier !== "low" && nextCount > 0;
        if (slot.mesh.castShadow !== nextCast || countChanged) rockShadowChanged = true;
        slot.mesh.castShadow = nextCast;
      }
      const farHidden = farCulled(this.lastFarCull, slot.archetype);
      slot.mesh.visible = !farHidden && nextCount > 0;
    }
    if (invalidateShadows && rockShadowChanged) {
      ctx?.services.get("sun")?.casters.invalidate();
    }
  }

  private syncFlowerScale(ctx: EngineContext): void {
    const season = ctx.services.get("season");
    const phase = ctx.uniforms.uSeasonPhase.value;
    const weights: readonly [number, number, number, number] = season
      ? season.weights
      : [
          ctx.uniforms.uFoliage.value.x,
          ctx.uniforms.uFoliage.value.y,
          ctx.uniforms.uFoliage.value.z,
          ctx.uniforms.uFoliage.value.w,
        ];
    this.uFlowerScale.value = flowerScaleForSeason(weights, phase);
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (this.slots.length === 0) return;
    this.stepInkIn(frame.delta, ctx);
    this.syncFlowerScale(ctx);
    const far = groundCoverFarLevel(ctx.rig.distance);
    if (far !== this.lastFarCull) {
      // the rocks cast key shadow: their casters re-render when they leave or rejoin the frame
      const rocksChanged = (far === 2) !== (this.lastFarCull === 2);
      this.lastFarCull = far;
      for (const slot of this.slots) slot.mesh.visible = !farCulled(far, slot.archetype) && slot.geom.instanceCount > 0;
      if (rocksChanged) ctx.services.get("sun")?.casters.invalidate();
    }
  }

  dispose(ctx: EngineContext): void {
    this.disposed = true;
    this.unsubQuality?.();
    this.unsubQuality = null;
    if (this.inkIn) this.inkIn.value = 1;
    this.inkIn = null;
    if (this.root.parent) {
      ctx.scene.remove(this.root);
    }
    for (const slot of this.slots) {
      slot.geom.dispose();
      // the shared hb_wb_groundcover program belongs to WoodblockMaterials
      if (!this.woodblock) slot.mat.dispose();
    }
    this.woodblock = false;
    this.slots.length = 0;
    this.rockDepthMat?.dispose();
    this.rockDepthMat = null;
    this.currentBand = 3;
    this.lastFarCull = 0;
  }
}
