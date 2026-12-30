import * as THREE from "three";
import { ensureMotionService, MotionClock } from "../engine/motion";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { GroundService } from "../world/ground";
import { getHarbourMaterials } from "../world/materials";
import { getLightsStore, PHAROS_WAVE, type LightRecord, type LightsStore } from "./lights-service";
import type { QualitySettings } from "../engine/quality";
import { beamLightUniforms } from "../beam/beam-light-glsl";
import { getBeamUniforms } from "../beam/uniforms";
import { LAMP_WAVE_SPREAD, lampGlow, lampWaveUniforms, setLampWave } from "./lamp-wave";
import { FullscreenPass } from "../ocean/gpu-bake";
import { COPY_FRAG } from "../engine/shaders/copy";
import { defaultSeaBounds, type Bounds4 } from "../ocean/sea-sdf";
import { DynPool, dynPoolBoundsFor } from "./dyn-pool";
import type { DynPoolService } from "../engine/services";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { KindlingSweep, kindlingLive } from "./kindling";
import { heliographFrom, heliographPlots, heliographStore } from "./heliograph";
import type { HarbourModel } from "../model/types";
// Loading lights-shaders patches THREE.ShaderChunk's point-light loop: keep this a static, value import (engine/shaders/
// matrix-runner.ts imports this module for that side effect alone).
import { beadAttr, PILLAR_FRAG, PILLAR_VERT, POOL_FRAG, POOL_VERT, SPRITE_FRAG, SPRITE_VERT } from "./lights-shaders";
import { isArchLamp, NightGlints } from "./night-glints";

export {
  BEAD_CORE_AA, BEAD_RINGS, beadAttr, DECOR_BEAM_LIFT, DECOR_HOUSING_CAP, DECOR_LANTERN_CAP, DECOR_OUTER_CAP, DECOR_REFLECTION_CAP,
  DECOR_WICK_CAP, decorativeBeadPeak, decorativeSpriteGain, OUTER_CORE_PX, WICK_CORE_PX,
} from "./lights-shaders";
export { GLINT_ATLAS_RESERVE, GLINT_REACH_M, glintLumaCap, glintReachFor, isArchLamp, LEGACY_GLINT_REACH, OCEAN_GLINT_FOLD } from "./night-glints";

const MAX_POINT = 16;
/** v3 layout kinds that take their KindSpec honey (#ffbe5c) over the layout's colour: the arch and garden lanterns. */
const V3_HONEY_KINDS: ReadonlySet<string> = new Set(["lamp", "arch_lamp"]);
/** The woodblock surfaces' "no arch pool" texture (woodblockGlobals' default), restored on dispose. */
const ARCH_POOL_NONE = woodblockGlobals.uWbArchPool.value;
const POOL_RES = 2048;

/**
 * E09: point lights only where they show. The tier's whole count while the camera stands within 800 m of its
 * target (the landing keeps every facade it lights: four lights there visibly dimmed the quay fronts), the
 * nearest four out to 900 m and none beyond, at the overview and the zoomed-out frames, where a light's reach
 * covers a few pixels and the projected pools carry the look. Each limit eases a slot out over the last 15 %
 * before it, so a zoom never pops a facade dark, and the count of lit slots meets the limit exactly.
 */
export const POINT_BUDGET = { fullBelow: 800, fewBelow: 900, few: 4 } as const;

/** Budget weight (0..1) of point-light slot `slot` (0 = nearest the focus) with the camera `distance` m out. */
export function pointBudget(slot: number, distance: number): number {
  const limit = slot < POINT_BUDGET.few ? POINT_BUDGET.fewBelow : POINT_BUDGET.fullBelow;
  return 1 - THREE.MathUtils.smoothstep(distance, limit * 0.85, limit);
}

/**
 * E09 at the overview: lamps, not pearls. Out where the harbour turns miniature (the tilt-shift's own range, set from
 * the landing's fitted distance: none at any landing, full at the overview) the decorative lamps keep this share of the
 * light on their pools and their glass, so each reads as a small warm point instead of a white bead in a halo. Their
 * sprites keep their own far law; the Pharos's fire and beam, the ships' lights and the storm signals never take it.
 */
export const OVERVIEW_LAMPS = 0.4;

/** The decorative lamps' share (1 … OVERVIEW_LAMPS) with the rig `distance` m out, over the overview range [near, far]. */
export function lampFar(distance: number, near: number, far: number): number {
  return 1 - (1 - OVERVIEW_LAMPS) * THREE.MathUtils.smoothstep(distance, near, far);
}

/** Seconds a pooled light's fade must hold still before its baked pool is re-projected at the new level. */
export const POOL_SETTLE_S = 0.75;

// Pool projection also gates on this attribute. A dark lamp must write no MAX height.
function spriteStrength(l: LightRecord, on: boolean): number {
  return on && l.k * Math.max(l.color.r, l.color.g, l.color.b) > 1e-4 ? Math.max(l.spec.spriteK, 0.001) : 0;
}

function quad(): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/**
 * GPU side of the 'lights' service: projected pools (one top-down RT sampled by every kit material),
 * instanced bloomed sprites, water pillars, and a fixed pool of 16 real point lights.
 */
export class LightsSystem implements WorldSystem {
  readonly name = "lights";
  private store!: LightsStore;
  private cap = 0;
  private iPos!: THREE.InstancedBufferAttribute;
  private iCol!: THREE.InstancedBufferAttribute;
  private iPar!: THREE.InstancedBufferAttribute;
  private poolGeo = quad();
  private spriteGeo = quad();
  private pillarGeo = quad();
  private poolMesh!: THREE.Mesh;
  private poolBakePending = false;
  private previousPool!: THREE.Texture;
  private poolUniform!: THREE.IUniform<THREE.Texture>;
  private poolRT!: THREE.WebGLRenderTarget;
  /** v3: the arch lamps' own pool (sampled by the woodblock surfaces only, never the sea); null without arch lamps. */
  private archRT: THREE.WebGLRenderTarget | null = null;
  private readonly archBounds = new THREE.Vector4();
  private poolMat!: THREE.ShaderMaterial;
  private version: number | undefined;
  /** Per light: 1 = a v3 elevated arch lamp (isArchLamp). */
  private iArch!: THREE.InstancedBufferAttribute;
  private readonly copy = new FullscreenPass(COPY_FRAG, { uSource: { value: null } }, { name: "hb_pool_resize" });
  private poolScene = new THREE.Scene();
  private readonly poolCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  private sprites!: THREE.Mesh;
  /** v3 only: the decorative beads' MAX-blended pass over the same instances (Law 4). */
  private beads: THREE.Mesh | undefined;
  private pillars!: THREE.Mesh;
  private readonly points: THREE.PointLight[] = [];
  private pointCount = MAX_POINT;
  private readonly picked: (LightRecord | undefined)[] = [];
  private readonly bestD = new Float64Array(MAX_POINT);
  private readonly bestI = new Int32Array(MAX_POINT);
  private readonly clearColor = new THREE.Color();
  private seenVersion = -1;
  private seenAttr = -1;
  private seenIntensity = -1;
  private seenMove = -1;
  private wetDirty = false;
  private wetActive = false;
  private pickTimer = 0;
  private clock: MotionClock | null = null;
  private readonly decorativeTime = new THREE.Uniform(0);
  private readonly uPx: THREE.IUniform<number> = { value: 0.001 };
  private ground: GroundService | undefined;
  private nearWater: Uint8Array = new Uint8Array(0);
  /** Metres from the light to open water along the (fixed-yaw) view direction: the pillar starts there. */
  private iWet!: THREE.InstancedBufferAttribute;
  /** 1 = an analytical light (KindSpec.analytic): its sprite and pillar skip the lamp round and the arrival beat (D11). */
  private iAna!: THREE.InstancedBufferAttribute;
  /** Per light: its fade k (setIntensity), already in iCol; v3 beads and pillars divide it out before the rung limiter. */
  private iK!: THREE.InstancedBufferAttribute;
  /** Seconds left before a stale baked pool (a pooled light faded off its baked level) is re-projected. */
  private poolSettle = POOL_SETTLE_S;
  private wetYaw = NaN;
  private offQuality: (() => void) | undefined;
  private offPreparation: (() => void) | undefined;
  /** §6.3.2 High-only dynamic per-frame boat/Titan water light pools (seam S-2 / S-3, D-7). */
  private dynPool!: DynPool;
  private readonly dynBoundsScratch: Bounds4 = [-240, -240, 240, 240];
  private readonly glints = new NightGlints((i) => !this.ground || this.nearWater[i] === 2);
  /** The Kindling: the lamp round coupled to the live PSI beam's sweep (lamp-wave.ts uLampSweep). */
  private readonly kindling = new KindlingSweep();
  /** The Heliograph of the Eight Ports: the model its per-chain cadence was last read from. */
  private helioModel: HarbourModel | null = null;

  init(ctx: EngineContext): void {
    this.store = getLightsStore(ctx);
    this.ground = ctx.services.get("ground");
    const layout = ctx.services.get("layout");
    this.version = layout?.version;
    // v3: the arch and garden lanterns print in their kind's honey amber (the lantern glass's own #ffbe5c), never the
    // layout's pale cream
    for (const l of layout?.lights ?? []) this.store.add(l.kind, l.position, this.version === 3 && V3_HONEY_KINDS.has(l.kind) ? undefined : l.color);
    // the lamplighting wave (05-P3): ranked by distance from the Pharos out to the furthest layout light
    const ph = layout?.landmarks?.find((l) => l.id === "pharos")?.position ?? [0, 0, 0];
    let rMax = 300;
    for (const l of layout?.lights ?? []) rMax = Math.max(rMax, Math.hypot(l.position[0] - ph[0], l.position[2] - ph[2]));
    Object.assign(this.store.wave, { x: ph[0], z: ph[2], footY: ph[1], ...PHAROS_WAVE, rMax: rMax * 0.95 });
    setLampWave(this.store.wave);
    // the heliograph's finials find their chain by the nearest harbour office
    heliographStore.plots = heliographPlots(layout?.civic);
    heliographStore.flashes.clear();
    heliographStore.version++;

    const mats = getHarbourMaterials(ctx);
    const b = layout?.bounds;
    const [minX, minZ, maxX, maxZ] = b ? [b.min[0], b.min[2], b.max[0], b.max[2]] : [-500, -500, 500, 500];
    const poolRes = ctx.services.get("quality")?.settings.tier === "low" ? 1024 : POOL_RES;
    this.poolRT = new THREE.WebGLRenderTarget(poolRes, poolRes, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter });
    this.poolUniform = mats.pool.uPoolTex;
    this.previousPool = this.poolUniform.value;
    this.poolUniform.value = this.poolRT.texture;
    mats.pool.uPoolBounds.value.set(minX, minZ, 1 / (maxX - minX), 1 / (maxZ - minZ));
    const u = ctx.uniforms;

    // ---- pool projection (top-down, additive rgb, MAX height in alpha)
    // uArchPass 0 bakes the shared pool (every light but the v3 arch lamps); 1 bakes the arch lamps alone into archRT
    const poolMat = this.poolMat = new THREE.ShaderMaterial({
      uniforms: { uBounds: mats.pool.uPoolBounds, uArchBounds: { value: this.archBounds }, uArchPass: { value: 0 } },
      vertexShader: POOL_VERT,
      fragmentShader: POOL_FRAG,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.MaxEquation, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
      depthTest: false, depthWrite: false, transparent: true,
    });
    const poolMesh = this.poolMesh = new THREE.Mesh(this.poolGeo, poolMat);
    poolMesh.frustumCulled = false;
    this.poolScene.add(poolMesh);

    // ---- sprites
    // Law 4 on the v3 woodblock press: decorative lanterns print as restrained amber beads (0 = v2, unchanged)
    const wbDecor = { value: layout?.version === 3 ? 1 : 0 };
    const ladder = { uWbDecor: wbDecor, uWbExposure: woodblockGlobals.uWbExposure, uWbLadderRef: woodblockGlobals.uWbLadderRef };
    const spriteUniforms = { uWindowGlow: u.uWindowGlow, uNight: u.uNight, uPx: this.uPx, ...beamLightUniforms(getBeamUniforms(ctx)), ...lampWaveUniforms, ...ladder };
    // v3 draws the sprites twice from one instance buffer: the additive pass keeps the analytical glows (and every
    // v2 sprite, which never culls), the bead pass prints the decorative beads with MAX blending, so a bead over its
    // lamp's own glass (already printed on the decorative rung) never stacks past the rung
    const spriteMaterial = (beadPass: 0 | 1, blend: Partial<THREE.ShaderMaterialParameters>) => new THREE.ShaderMaterial({
      uniforms: { ...spriteUniforms, uWbBeadPass: { value: beadPass } },
      vertexShader: SPRITE_VERT,
      fragmentShader: SPRITE_FRAG,
      transparent: true, depthWrite: false, fog: false,
      ...blend,
    });
    this.sprites = new THREE.Mesh(this.spriteGeo, spriteMaterial(0, {
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    }));
    this.sprites.frustumCulled = false;
    this.sprites.renderOrder = 11;
    this.sprites.name = "harbour-light-sprites";
    if (wbDecor.value) {
      this.beads = new THREE.Mesh(this.spriteGeo, spriteMaterial(1, {
        blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendEquationAlpha: THREE.MaxEquation,
      }));
      this.beads.frustumCulled = false;
      this.beads.renderOrder = 11;
      this.beads.name = "harbour-light-beads";
    }

    // ---- water pillars
    const g = this.ground;
    const pillarMat = new THREE.ShaderMaterial({
      uniforms: {
        uWindowGlow: u.uWindowGlow, uNight: u.uNight, uTime: this.decorativeTime, ...lampWaveUniforms,
        uGround: { value: g?.texture ?? null }, uGroundB: { value: g ? new THREE.Vector4(g.bounds[0], g.bounds[3], 1 / (g.bounds[2] - g.bounds[0]), 1 / (g.bounds[3] - g.bounds[1])) : new THREE.Vector4() },
        uHasGround: { value: g ? 1 : 0 },
        uPillarCloseFade: { value: 0 },
        ...ladder,
      },
      vertexShader: PILLAR_VERT,
      fragmentShader: PILLAR_FRAG,
      transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.pillars = new THREE.Mesh(this.pillarGeo, pillarMat);
    this.pillars.frustumCulled = false;
    this.pillars.renderOrder = 9;
    this.pillars.name = "harbour-light-pillars";
    ctx.scene.add(this.sprites, this.pillars);
    if (this.beads) ctx.scene.add(this.beads);

    // ---- real point lights (fixed shader count across every tier)
    for (let i = 0; i < MAX_POINT; i++) {
      const p = new THREE.PointLight(0xffae57, 0, 18, 2);
      p.castShadow = false;
      this.points.push(p);
      ctx.scene.add(p);
    }
    this.ensureCapacity(Math.max(256, this.store.lights.length));
    const offPool = ctx.services.get("preparation")?.register({
      root: this.poolScene, camera: this.poolCam, target: () => this.poolRT,
    });
    const offCopy = ctx.services.get("preparation")?.register(this.copy.preparationEntry(() => this.poolRT));
    this.offPreparation = () => { offPool?.(); offCopy?.(); };
    const quality = ctx.services.get("quality");
    const dynBounds: Bounds4 = ctx.services.get("wake")?.bounds
      ?? (layout?.sea?.bounds as Bounds4 | undefined)
      ?? (layout ? defaultSeaBounds(layout) : [-500, -500, 500, 500]);
    this.dynPool = new DynPool(dynBounds);
    ctx.services.set("dynPool", this.dynPool satisfies DynPoolService);
    this.glints.bind(this.store, this.dynPool, this.version);
    if (quality) {
      this.applyQuality(quality.settings, ctx);
      this.offQuality = quality.onChange((settings) => this.applyQuality(settings, ctx));
    }
  }

  private applyQuality(settings: QualitySettings, ctx: EngineContext): void {
    const high = settings.tier === "high";
    if (!high) ctx.services.get("ocean")?.bindDynPool?.(null, 0);
    this.dynPool.setActive(high);
    (this.pillars.material as THREE.ShaderMaterial).uniforms.uPillarCloseFade.value = high ? 1 : 0;
    this.glints.setTier(settings.tier);
    const size = settings.tier === "low" ? 1024 : POOL_RES;
    if (this.poolRT.width !== size) {
      const previous = this.poolRT, next = previous.clone(); next.setSize(size, size);
      try {
        this.copy.material.uniforms.uSource.value = previous.texture;
        this.copy.render(ctx.renderer, next, false);
      } catch (error) { next.dispose(); throw error; }
      finally { this.copy.material.uniforms.uSource.value = null; }
      this.poolRT = next;
      this.poolUniform.value = next.texture;
      previous.dispose();
    }
    const want = Math.min(MAX_POINT, settings.pointLights);
    if (want === this.pointCount) return;
    this.pointCount = want;
    for (let k = want; k < MAX_POINT; k++) {
      this.points[k].intensity = 0;
      this.points[k].userData.base = 0;
    }
    this.pickTimer = 0;
  }

  private ensureCapacity(n: number): void {
    if (n <= this.cap) return;
    if (this.cap) {
      // Three caches the instance limit and VAOs on the geometry at first bind.
      for (const g of [this.poolGeo, this.spriteGeo, this.pillarGeo]) g.dispose();
      this.poolMesh.geometry = this.poolGeo = quad();
      this.sprites.geometry = this.spriteGeo = quad();
      if (this.beads) this.beads.geometry = this.spriteGeo;
      this.pillars.geometry = this.pillarGeo = quad();
    }
    this.cap = Math.ceil(n * 1.5);
    this.iPos = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.iCol = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.iPar = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.iWet = new THREE.InstancedBufferAttribute(new Float32Array(this.cap), 1).setUsage(THREE.DynamicDrawUsage);
    this.pillarGeo.setAttribute("iWet", this.iWet);
    this.iAna = new THREE.InstancedBufferAttribute(new Float32Array(this.cap), 1).setUsage(THREE.DynamicDrawUsage);
    this.spriteGeo.setAttribute("iAna", this.iAna);
    this.iK = new THREE.InstancedBufferAttribute(new Float32Array(this.cap), 1).setUsage(THREE.DynamicDrawUsage);
    this.spriteGeo.setAttribute("iK", this.iK);
    this.pillarGeo.setAttribute("iK", this.iK);
    this.iArch = new THREE.InstancedBufferAttribute(new Float32Array(this.cap), 1).setUsage(THREE.DynamicDrawUsage);
    this.poolGeo.setAttribute("iArch", this.iArch);
    this.pillarGeo.setAttribute("iAna", this.iAna);
    for (const g of [this.poolGeo, this.spriteGeo, this.pillarGeo]) {
      g.setAttribute("iPos", this.iPos); g.setAttribute("iCol", this.iCol); g.setAttribute("iPar", this.iPar);
    }
    this.nearWater = new Uint8Array(this.cap);
    this.seenVersion = -1;
    this.seenAttr = -1;
    this.seenIntensity = -1;
    this.seenMove = -1;
    this.wetActive = false;
  }

  /** Is there open water within a few metres of the light (so it can throw a pillar)? */
  private isNearWater(x: number, z: number, y: number): boolean {
    const g = this.ground;
    if (!g || y > 40) return false;
    for (const r of [4, 7, 10]) {
      for (let a = 0; a < 8; a++) {
        if (g.heightAt(x + Math.cos(a * 0.785) * r, z + Math.sin(a * 0.785) * r) < -0.5) return true;
      }
    }
    return g.heightAt(x, z) < -0.2;
  }

  /** March from the light toward the camera side until open water (≤ 14 m). */
  private wetDistance(x: number, z: number): number {
    const g = this.ground;
    if (!g) return 0;
    const dx = Math.sin(this.wetYaw), dz = Math.cos(this.wetYaw);
    for (let d = 0; d <= 14; d += 0.5) if (g.heightAt(x + dx * d, z + dz * d) < -0.3) return Math.max(0, d - 0.5);
    return 0;
  }

  private upload(full: boolean): void {
    const L = this.store.lights;
    this.ensureCapacity(L.length);
    const P = this.iPos.array as Float32Array, C = this.iCol.array as Float32Array, Q = this.iPar.array as Float32Array;
    let wetActive = false, wetChanged = false;
    for (let i = 0; i < L.length; i++) {
      const l = L[i];
      P[i * 3] = l.position.x; P[i * 3 + 1] = l.position.y; P[i * 3 + 2] = l.position.z;
      const on = l.alive && l.on;
      if (l.spatialDirty) { this.nearWater[i] = 0; l.spatialDirty = false; }
      const moved = on && !this.nearWater[i];
      if (moved) {
        // IDs are recycled. An arch lamp must never inherit a pillar from a previous occupant.
        this.nearWater[i] = !isArchLamp(this.version, l.kind) && this.isNearWater(l.position.x, l.position.z, l.position.y) ? 2 : 1;
      }
      const wet = this.nearWater[i] === 2;
      if (on && wet) wetActive = true;
      if (!full && !moved) continue;
      const distance = wet ? this.wetDistance(l.position.x, l.position.z) : 0;
      const pillar = wet && l.kind !== "window";
      wetChanged ||= this.iWet.getX(i) !== distance || (Q[i * 4 + 3] < 0) !== pillar;
      this.iWet.setX(i, distance);
      // Negative pool peak marks a pillar-thrower.
      Q[i * 4 + 3] = pillar ? -Math.max(l.spec.poolK, 0.001) : l.spec.poolK;
      if (!full) continue;
      this.iArch.setX(i, isArchLamp(this.version, l.kind) ? 1 : 0);
      (this.iAna.array as Float32Array)[i] = beadAttr(!!l.spec.analytic, l.spec.rung);
      (this.iK.array as Float32Array)[i] = l.k;
      C[i * 4] = l.color.r * l.k; C[i * 4 + 1] = l.color.g * l.k; C[i * 4 + 2] = l.color.b * l.k;
      C[i * 4 + 3] = spriteStrength(l, on);
      Q[i * 4] = l.spec.sprite;
      // y: mounting height; negative = window (follows uWindowGlow), positive = lamp-like
      Q[i * 4 + 1] = (l.kind === "window" ? -1 : 1) * Math.max(0.5, l.spec.mount);
      Q[i * 4 + 2] = l.spec.pool > 0 ? l.radius : 0;
    }
    this.wetActive = wetActive;
    for (const g of [this.poolGeo, this.spriteGeo, this.pillarGeo]) g.instanceCount = L.length;
    this.queueUpload(this.iPos);
    if (full || wetChanged) {
      this.queueUpload(this.iPar);
      this.queueUpload(this.iWet);
    }
    if (full) {
      this.queueUpload(this.iCol);
      this.queueUpload(this.iAna);
      this.queueUpload(this.iK);
      this.queueUpload(this.iArch);
    }
  }

  private queueUpload(attr: THREE.InstancedBufferAttribute): void {
    // Hidden daylight meshes may go hours without Three consuming the pending range.
    attr.clearUpdateRanges();
    attr.addUpdateRange(0, this.store.lights.length * attr.itemSize);
    attr.needsUpdate = true;
  }

  /** Intensity-only change (hover-lantern fade): refresh the colour attribute without touching pools. */
  private uploadIntensity(): void {
    const L = this.store.lights;
    this.ensureCapacity(L.length);
    const C = this.iCol.array as Float32Array, K = this.iK.array as Float32Array;
    for (let i = 0; i < L.length; i++) {
      const l = L[i];
      const on = l.alive && l.on;
      C[i * 4] = l.color.r * l.k; C[i * 4 + 1] = l.color.g * l.k; C[i * 4 + 2] = l.color.b * l.k;
      C[i * 4 + 3] = spriteStrength(l, on);
      K[i] = l.k;
    }
    this.queueUpload(this.iCol);
    this.queueUpload(this.iK);
  }

  private markUploaded(): void {
    const s = this.store;
    this.seenVersion = s.version;
    this.seenAttr = s.attrVersion;
    this.seenIntensity = s.intensityVersion;
    this.seenMove = s.moveVersion;
  }

  update(frame: FrameState, ctx: EngineContext): void {
    this.clock ??= new MotionClock(ensureMotionService(ctx));
    this.decorativeTime.value = this.clock.step(frame.delta);
    const s = this.store;
    // the pillar start depends on the view azimuth (fixed in presets; re-derive if it ever changes)
    if (Math.abs(ctx.rig.yaw - this.wetYaw) > 0.05 || Number.isNaN(this.wetYaw)) { this.wetYaw = ctx.rig.yaw; this.wetDirty = true; }
    if (s.version !== this.seenVersion) {
      this.upload(true);
      this.markUploaded();
      this.wetDirty = false;
      this.poolBakePending = true;
    } else if (s.attrVersion !== this.seenAttr) {
      this.upload(true);
      this.markUploaded();
      this.wetDirty = false;
    } else if (this.wetDirty) {
      // Yaw only changes wet-pillar start distances (iWet), never the baked pool texture.
      if (this.wetActive) {
        this.upload(true);
        this.markUploaded();
      }
      this.wetDirty = false;
    }
    if (s.intensityVersion !== this.seenIntensity) {
      this.uploadIntensity();
      this.seenIntensity = s.intensityVersion;
      this.poolSettle = POOL_SETTLE_S;
    } else if (s.poolStale) {
      // a pooled light's fade held still off its baked level (the outer ports' quantised fog dim): re-project once
      this.poolSettle -= frame.delta;
      if (this.poolSettle <= 0) { this.poolSettle = POOL_SETTLE_S; s.settlePools(); }
    }
    if (s.moveVersion !== this.seenMove) {
      this.upload(false);
      this.seenMove = s.moveVersion;
    }
    const cam = ctx.camera;
    const resY = ctx.uniforms.uResolution?.value?.y ?? 0;
    this.uPx.value = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / Math.max(1, resY > 1 ? resY : ctx.renderer.domElement.height);
    this.pickTimer -= frame.delta;
    if (this.pickTimer <= 0) { this.pickTimer = 0.2; this.pickPoints(ctx); }
    // the wave: reduced motion → today's global step; an unlit Pharos → it starts from the town edge
    const w = this.store.wave;
    const reduced = ctx.services.get("motion")?.reduced ?? false;
    w.spread = reduced ? 0 : LAMP_WAVE_SPREAD;
    const lh = ctx.services.get("lighthouse");
    if (lh?.position && lh.position.lengthSq() > 0) { w.x = lh.position.x; w.z = lh.position.z; w.footY = lh.position.y; }
    const edge = lh?.lit === false ? 1 : 0;
    w.fromEdge += (edge - w.fromEdge) * (1 - Math.exp(-frame.delta / 3));
    setLampWave(w);
    const g = ctx.uniforms.uWindowGlow.value;
    if (this.poolBakePending && g !== 0) {
      this.renderPools(ctx);
      this.poolBakePending = false;
      for (const l of s.lights) l.poolK = l.k;
      s.poolStale = false;
    }
    // the Kindling: only a live, current, lit, sweeping PSI beam kindles the lamps as it passes; else the honest round
    const model = ctx.services.get("model") ?? null;
    const psiLit = ctx.services.get("readings")?.psi?.lit === true;
    const period = lh?.period ?? 0;
    const live = kindlingLive({
      psiLit, psiStale: model?.truth.stability.state !== "current", litLevel: lh?.litLevel ?? (lh?.lit ? 1 : 0),
      reduced, spread: w.spread, period,
    });
    this.kindling.update(g, getBeamUniforms(ctx).uBeamAngle.value, frame.delta, live, w.spread, period);
    // the Heliograph of the Eight Ports: each chain's flash cadence, re-read per model build (calm when stale)
    if (model !== this.helioModel) {
      this.helioModel = model;
      heliographFrom(model, heliographStore.flashes);
      heliographStore.version++;
    }
    const distance = ctx.rig.distance;
    const ocean = ctx.services.get("ocean");
    // E09 at the overview: the decorative lamps' pools and glass over the tilt-shift's range (layout-system.ts sets it)
    const post = ctx.services.get("post");
    const farScale = post ? lampFar(distance, post.tiltNear, post.tiltFar) : 1;
    getHarbourMaterials(ctx).pool.uLampFar.value = farScale;
    // §6.3.2 High-only target-centered 1024² dynamic boat/Titan night pools (runs after FleetSystem.update, before render)
    dynPoolBoundsFor(ctx.rig.target.x, ctx.rig.target.z, distance, this.dynBoundsScratch);
    this.dynPool.setBounds(this.dynBoundsScratch);
    const dyn = this.dynPool.render(ctx.renderer, g);
    ocean?.bindDynPool?.(dyn.texture, dyn.intensity, dyn.bounds);
    this.glints.pick(ctx, g, farScale, ocean);
    // Zero RGB under additive blending and no depth writes; post clamps the opaque scene's alpha.
    // Never threshold a small glow: dawn/dusk contributions and all other lighting stay unchanged.
    this.sprites.visible = this.pillars.visible = g !== 0;
    if (this.beads) this.beads.visible = g !== 0;
    for (let k = 0; k < MAX_POINT; k++) {
      const p = this.points[k], l = this.store.lights[this.bestI[k]];
      if (!l || this.picked[k] !== l || !l.alive || !l.on || l.k <= 0.001) {
        if (this.picked[k]) this.pickTimer = 0;
        p.intensity = 0;
        continue;
      }
      // lhGlowAt on the CPU: an analytical light sees the clock itself (D11), a decorative one its lamp's moment
      const glow = THREE.MathUtils.smoothstep(l.spec.analytic ? g : lampGlow(g, this.store.rankAt(p.position), w.spread), 0.02, 0.55);
      const base = (p.userData.base as number | undefined) ?? 0;
      const budget = pointBudget(k, distance);
      p.intensity = base > 0 && budget > 0 ? base * glow * budget * l.k : 0;
    }
  }

  private renderPools(ctx: EngineContext): void {
    const r = ctx.renderer;
    const prev = r.getRenderTarget();
    const prevClear = r.getClearColor(this.clearColor), prevAlpha = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    const archPass = this.poolMat.uniforms.uArchPass;
    try {
      archPass.value = 0;
      r.setRenderTarget(this.poolRT);
      r.clear(true, false, false);
      r.render(this.poolScene, this.poolCam);
      const arch = this.fitArchPool();
      if (arch) {
        archPass.value = 1;
        r.setRenderTarget(arch);
        r.clear(true, false, false);
        r.render(this.poolScene, this.poolCam);
      }
    } finally {
      archPass.value = 0;
      r.setRenderTarget(prev);
      r.setClearColor(prevClear, prevAlpha);
    }
  }

  /**
   * v3: fit the arch pool to the arch lamps' footprint (their pool radius around them, ~1 m a texel, at most 1024 a
   * side) and publish it to the woodblock surfaces. Null (and the surfaces' arch pool off) when there is none.
   */
  private fitArchPool(): THREE.WebGLRenderTarget | null {
    const L = this.store.lights;
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < L.length; i++) {
      const l = L[i];
      if (!isArchLamp(this.version, l.kind) || l.spec.pool <= 0) continue;
      const R = l.radius * 2 + 2;
      minX = Math.min(minX, l.position.x - R); maxX = Math.max(maxX, l.position.x + R);
      minZ = Math.min(minZ, l.position.z - R); maxZ = Math.max(maxZ, l.position.z + R);
    }
    if (!(maxX > minX && maxZ > minZ)) {
      woodblockGlobals.uWbArchPoolB.value.set(0, 0, 0, 0);
      return null;
    }
    const w = Math.min(1024, Math.max(16, Math.ceil(maxX - minX))), h = Math.min(1024, Math.max(16, Math.ceil(maxZ - minZ)));
    if (!this.archRT) {
      this.archRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter });
      this.archRT.texture.name = "HarbourArchPool";
    } else if (this.archRT.width !== w || this.archRT.height !== h) this.archRT.setSize(w, h);
    this.archBounds.set(minX, minZ, 1 / (maxX - minX), 1 / (maxZ - minZ));
    woodblockGlobals.uWbArchPool.value = this.archRT.texture;
    woodblockGlobals.uWbArchPoolB.value.copy(this.archBounds);
    return this.archRT;
  }

  /**
   * Promote the N lights nearest the camera focus to real point lights (N by quality tier), nearest first, so
   * the distance budget (pointBudget) keeps the nearest. Unpromoted slots remain exactly dark. Allocation-free
   * top-N selection.
   */
  private pickPoints(ctx: EngineContext): void {
    const want = this.pointCount;
    const focus = ctx.rig.target;
    const camPos = ctx.camera.position;
    const L = this.store.lights;
    const bestD = this.bestD, bestI = this.bestI;
    let n = 0;
    for (let i = 0; i < L.length; i++) {
      const l = L[i];
      if (!l.alive || !l.on || l.k <= 0.001 || l.spec.point <= 0) continue;
      const d = l.position.distanceToSquared(focus) * 0.7 + l.position.distanceToSquared(camPos) * 0.3;
      if (n === want && d >= bestD[n - 1]) continue;
      let j = n < want ? n++ : n - 1;
      while (j > 0 && bestD[j - 1] > d) { bestD[j] = bestD[j - 1]; bestI[j] = bestI[j - 1]; j--; }
      bestD[j] = d; bestI[j] = i;
    }
    for (let k = 0; k < MAX_POINT; k++) {
      const p = this.points[k];
      if (k >= n) { this.picked[k] = undefined; p.userData.base = 0; continue; }
      const l = L[bestI[k]];
      this.picked[k] = l;
      p.position.copy(l.position);
      p.color.copy(l.color);
      p.distance = Math.max(10, l.radius * 3);
      p.userData.base = l.spec.point;
    }
  }

  dispose(ctx: EngineContext): void {
    this.offQuality?.();
    this.offPreparation?.();
    // off the sweep (zero delays) and no heliograph cadence once the lights are gone
    this.kindling.update(0, 0, 0, false, 0, 0);
    heliographStore.flashes.clear();
    heliographStore.plots = [];
    heliographStore.version++;
    const ocean = ctx.services.get("ocean");
    ocean?.bindDynPool?.(null, 0);
    this.glints.clear(ocean);
    this.dynPool?.dispose();
    ctx.services.delete("dynPool");
    if (this.sprites) ctx.scene.remove(this.sprites);
    if (this.pillars) ctx.scene.remove(this.pillars);
    if (this.points.length) ctx.scene.remove(...this.points);
    if (this.beads) { ctx.scene.remove(this.beads); (this.beads.material as THREE.Material).dispose(); this.beads = undefined; }
    this.points.length = this.picked.length = 0;
    this.poolScene.clear();
    if (this.poolRT) {
      if (this.poolUniform?.value === this.poolRT.texture) this.poolUniform.value = this.previousPool;
      this.poolRT.dispose();
    }
    if (this.archRT) {
      if (woodblockGlobals.uWbArchPool.value === this.archRT.texture) woodblockGlobals.uWbArchPool.value = ARCH_POOL_NONE;
      woodblockGlobals.uWbArchPoolB.value.set(0, 0, 0, 0);
      this.archRT.dispose();
      this.archRT = null;
    }
    this.copy.dispose();
    for (const g of [this.poolGeo, this.spriteGeo, this.pillarGeo]) g.dispose();
    this.poolMat?.dispose();
    if (this.sprites) (this.sprites.material as THREE.Material).dispose();
    if (this.pillars) (this.pillars.material as THREE.Material).dispose();
    // The ground target belongs to IslandSystem and outlives this pillar material.
    this.ground = undefined;
  }
}
