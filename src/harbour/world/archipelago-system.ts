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
 *     and runs the height field, AO and sun rig over the archipelago instead;
 *  6. hangs one shallow analytic sea-mist volume under the Heptastadion's central arch (see ArchMist).
 */
import * as THREE from "three";
import { TIER_PREPARATION_OWNER, type EngineContext, type FrameState, type TierPreparationScope, type WorldSystem } from "../engine/types";
import type { BridgeV3, HarbourLayout } from "../layout/types";
import { deserializeOcclusionBVH, type OcclusionBVH } from "../engine/bvh";
import { abortable } from "../engine/transport";
import { assetUrl } from "../engine/assets";
import { consumeBinary } from "../engine/prefetch";
import { getHarbourMaterials } from "./materials";
import { disableWoodblockFleet, enableWoodblockFleet } from "../fleet/fleet-material";
import { setWoodblockLivery } from "../fleet/livery";
import { ensureMotionService, MotionClock } from "../ui/services";
import type { WoodblockMaterials } from "./woodblock-materials";
import type { Waterfalls } from "./waterfalls";
import type { PortMonuments } from "./port-monuments";
import { woodblockGlobals } from "./shaders/woodblock";
import { setWoodblockCivicFire } from "../civic/fx";
import { lagoonFrom } from "../life/koi";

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

/**
 * The Heptastadion arch sea-mist: one subtle translucent analytic volume strictly inside the central arch span's
 * footprint (deck width × span, inset from the piers), 0..topM above the sea: kept under the Waterline rail's 6.5 m
 * eye, so the rail never looks down through it. Its density hugs the piers in wispy horizontal streaks (the middle of
 * the span stays clear: no milky central oval). Day prints a translucent sea-celadon, dusk a warm pearl, night a faint
 * warm-amber-kissed indigo held under nightCap (finished display luminance, Law 4). It fades out by atlasOff uAtlasMix,
 * and its density falls smoothly to zero at every face (no box edge ever prints).
 */
export const ARCH_MIST = {
  topM: 5.5, insetM: 4, samples: 6, maxAlpha: 0.16, nightCap: 0.06, dayCap: 0.92, atlasOff: 0.25, dayK: 0.55, nightK: 0.7,
  day: "#b8d4d6", dusk: "#f2dfc8", night: "#2b3450", ember: "#6b5038",
} as const;

export interface ArchMistFrame {
  /** Footprint centre (world x, z) and the bridge axis (unit x, z). */
  center: [number, number];
  axis: [number, number];
  /** Half length along the axis, half width across it, height above the sea (m). */
  halfLength: number;
  halfWidth: number;
  top: number;
}

/** The mist's box under a bridge's central span (its first span), or null when the bridge has no arch. */
export function archMistFrame(bridge: BridgeV3 | undefined, seaLevel = 0): ArchMistFrame | null {
  const span = bridge?.spans?.[0];
  if (!bridge || !span) return null;
  const dx = bridge.b[0] - bridge.a[0], dz = bridge.b[1] - bridge.a[1], len = Math.hypot(dx, dz);
  if (!(len > 0)) return null;
  const ux = dx / len, uz = dz / len, mid = (span.startM + span.endM) / 2;
  const halfLength = (span.endM - span.startM) / 2 - ARCH_MIST.insetM;
  if (!(halfLength > 0)) return null;
  return {
    center: [bridge.a[0] + ux * mid, bridge.a[1] + uz * mid], axis: [ux, uz],
    halfLength, halfWidth: bridge.width / 2, top: seaLevel + ARCH_MIST.topM,
  };
}

/** The mist's strength 0..1 at an Atlas share (gone by ARCH_MIST.atlasOff). */
export function archMistPresence(atlasMix: number): number {
  return 1 - THREE.MathUtils.smoothstep(atlasMix, 0.05, ARCH_MIST.atlasOff);
}

const ARCH_MIST_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// analytic ray march through the box (slab entry / exit, the sea plane, a near-camera fade): a few samples of a
// density that eases to zero at every face and thins upward from the water, drifting slowly on the breeze
const ARCH_MIST_FRAG = /* glsl */ `
uniform mat4 uToLocal;       // world → box-local (x along the bridge, y up from the sea, z across)
uniform vec3 uHalf;          // half length, top, half width
uniform vec3 uMistCol, uMistWarm;
uniform float uMistK, uMistCap, uWbExposure, uTime;
varying vec3 vWorld;
float mistDensity(vec3 p) {
  float ax = abs(p.x) / uHalf.x;
  // pier-hugging: two banks against the piers, the middle of the span left clear (no central oval)
  float along = (1.0 - smoothstep(0.62, 1.0, ax)) * smoothstep(0.12, 0.6, ax);
  float across = 1.0 - smoothstep(0.25, 1.0, abs(p.z) / uHalf.z);
  float h = p.y / uHalf.y;
  float up = exp(-h * 2.4) * (1.0 - smoothstep(0.55, 1.0, h)) * step(0.0, p.y);
  // wispy horizontal streaks lying on the water, gently undulating and drifting on the breeze
  float layer = 0.5 + 0.5 * sin(p.y * 4.2 + 1.3 * sin(p.x * 0.11 + uTime * 0.13) + 0.6 * sin(p.z * 0.29 - uTime * 0.09));
  float streak = smoothstep(0.45, 0.95, layer) * (0.55 + 0.45 * sin(p.x * 0.31 - uTime * 0.2 + p.y * 1.7));
  return along * across * up * max(streak, 0.0);
}
void main() {
  vec3 ro = (uToLocal * vec4(cameraPosition, 1.0)).xyz;
  vec3 pe = (uToLocal * vec4(vWorld, 1.0)).xyz;
  vec3 rd = pe - ro;
  float rl = length(rd);
  rd /= max(rl, 1e-4);
  vec3 lo = vec3(-uHalf.x, 0.0, -uHalf.z), hi = vec3(uHalf.x, uHalf.y, uHalf.z);
  vec3 inv = 1.0 / (rd + vec3(equal(rd, vec3(0.0))) * 1e-5);
  vec3 t0 = (lo - ro) * inv, t1 = (hi - ro) * inv;
  vec3 tn = min(t0, t1), tf = max(t0, t1);
  float ta = max(max(max(tn.x, tn.y), tn.z), 1.5);
  float tb = min(min(tf.x, tf.y), tf.z);
  if (rd.y < 0.0) tb = min(tb, -ro.y / rd.y);   // the sea surface
  if (tb <= ta) discard;
  float dt = (tb - ta) / ${ARCH_MIST.samples}.0, tau = 0.0, warm = 0.0;
  for (int i = 0; i < ${ARCH_MIST.samples}; i++) {
    vec3 p = ro + rd * (ta + (float(i) + 0.5) * dt);
    float d = mistDensity(p);
    tau += d;
    warm += d * (1.0 - p.y / uHalf.y);
  }
  float a = (1.0 - exp(-tau * dt * 0.05)) * uMistK * smoothstep(1.5, 8.0, ta + (tb - ta) * 0.5);
  a = min(a, ${ARCH_MIST.maxAlpha});
  if (a < 0.003) discard;
  vec3 col = mix(uMistCol, uMistWarm, clamp(warm / max(tau, 1e-4), 0.0, 1.0));
  col *= min(1.0, uMistCap / max(dot(col, vec3(0.2126, 0.7152, 0.0722)), 1e-4));
  gl_FragColor = vec4(col / max(uWbExposure, 1e-3), a);
}`;

/** The Heptastadion arch sea-mist (v3 only): a box mesh carrying the analytic volume; front faces, back from inside. */
export class ArchMist {
  readonly mesh: THREE.Mesh;
  private readonly front: THREE.ShaderMaterial;
  private readonly back: THREE.ShaderMaterial;
  private readonly u: Record<string, THREE.IUniform>;
  private readonly local = new THREE.Vector3();
  private readonly tmp = new THREE.Color();
  private readonly tones = { day: new THREE.Color(ARCH_MIST.day), dusk: new THREE.Color(ARCH_MIST.dusk), night: new THREE.Color(ARCH_MIST.night), ember: new THREE.Color(ARCH_MIST.ember) };

  constructor(readonly frame: ArchMistFrame, seaLevel = 0) {
    const { center, axis, halfLength, halfWidth, top } = frame, height = top - seaLevel;
    const geometry = new THREE.BoxGeometry(halfLength * 2, height + 2, halfWidth * 2);
    geometry.translate(0, height / 2 - 1, 0);   // a skirt under the sea: never coplanar with the water
    this.mesh = new THREE.Mesh(geometry);
    this.mesh.name = "heptastadion-arch-mist";
    this.mesh.position.set(center[0], seaLevel, center[1]);
    this.mesh.rotation.y = -Math.atan2(axis[1], axis[0]);
    this.mesh.renderOrder = 2;
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    this.mesh.updateMatrixWorld(true);
    this.u = {
      uToLocal: { value: this.mesh.matrixWorld.clone().invert() }, uHalf: { value: new THREE.Vector3(halfLength, height, halfWidth) },
      uMistCol: { value: this.tones.day.clone() }, uMistWarm: { value: this.tones.day.clone() },
      uMistK: { value: 0 }, uMistCap: { value: ARCH_MIST.dayCap }, uWbExposure: woodblockGlobals.uWbExposure, uTime: { value: 0 },
    };
    const make = (side: THREE.Side, name: string) => Object.assign(new THREE.ShaderMaterial({
      vertexShader: ARCH_MIST_VERT, fragmentShader: ARCH_MIST_FRAG, uniforms: this.u, side,
      transparent: true, depthWrite: false, depthTest: true, fog: false, toneMapped: false,
    }), { name });
    this.front = make(THREE.FrontSide, "hb_wb_arch_mist");
    this.back = make(THREE.BackSide, "hb_wb_arch_mist_inside");
    this.mesh.material = this.front;
    this.mesh.visible = false;
  }

  get materials(): readonly THREE.ShaderMaterial[] { return [this.front, this.back]; }

  /** Per frame: time, night share, Atlas share and the camera (front faces from outside, back faces from within). */
  update(time: number, night: number, atlasMix: number, camera: THREE.Vector3): void {
    const k = archMistPresence(atlasMix);
    this.mesh.visible = k > 0.002;
    if (!this.mesh.visible) return;
    const u = this.u, t = this.tones, sm = THREE.MathUtils.smoothstep;
    const n = sm(night, 0.5, 0.9), dusk = sm(night, 0.05, 0.4) * (1 - n), day = Math.max(0, 1 - dusk - n);
    const col = u.uMistCol.value as THREE.Color, warm = u.uMistWarm.value as THREE.Color;
    col.copy(t.day).multiplyScalar(day).add(this.tmp.copy(t.dusk).multiplyScalar(dusk)).add(this.tmp.copy(t.night).multiplyScalar(n));
    // the water-hugging foot: sun-warmed pearl by day, the lanterns' warm amber kiss under the arch by night
    warm.copy(col).lerp(t.ember, 0.45 * n).lerp(t.dusk, 0.25 * day);
    u.uMistCap.value = THREE.MathUtils.lerp(ARCH_MIST.dayCap, ARCH_MIST.nightCap, sm(night, 0.2, 0.85));
    u.uMistK.value = k * THREE.MathUtils.lerp(ARCH_MIST.dayK, ARCH_MIST.nightK, n);
    u.uTime.value = time;
    const l = this.local.copy(camera).applyMatrix4(u.uToLocal.value as THREE.Matrix4), h = u.uHalf.value as THREE.Vector3;
    const inside = Math.abs(l.x) < h.x + 0.5 && Math.abs(l.z) < h.z + 0.5 && l.y > -1.5 && l.y < h.y + 0.5;
    this.mesh.material = inside ? this.back : this.front;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.front.dispose();
    this.back.dispose();
  }
}

export class ArchipelagoSystem implements WorldSystem {
  readonly name = "archipelago";
  private active = false;
  private root: THREE.Group | null = null;
  private materials: WoodblockMaterials | null = null;
  private waterfalls: Waterfalls | null = null;
  private archMist: ArchMist | null = null;
  private portMonuments: PortMonuments | null = null;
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
    if (occlusion) await abortable(Promise.all([modules, cells, occlusion]), signal);
    else await abortable(Promise.all([modules, cells]), signal);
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
    post?.enableWoodblock(postMod, ctx);
    const harbour = getHarbourMaterials(ctx);
    enableWoodblockFleet(harbour, { shoals: shoalsDisc(layout) });
    setWoodblockLivery(true);
    // the Burn & Mint print their fires on the Law 4 civic rung (CivicSystem builds after this system)
    setWoodblockCivicFire(true);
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
    const cellsPromise = this.resources?.cells ?? Promise.all((assets?.cells ?? []).map(async (url) => {
      const gltf = await ctx.assets.gltf(url);
      return gltf.scene;
    }));
    const occlusionPromise = this.resources?.occlusion ?? (assets?.occlusionBvh ? this.prepareOcclusion(ctx, assets.occlusionBvh) : null);
    const scenes = await abortable(cellsPromise, signal);
    for (const scene of scenes) {
      this.materials.apply(scene);
      root.add(scene);
    }
    const bvh = occlusionPromise ? await abortable(occlusionPromise, signal) : null;
    if (bvh && !signal?.aborted) {
      ctx.services.set("occlusion", bvh);
      ctx.rig?.setOcclusionBVH(bvh);
      this.occlusionSet = true;
    }
    signal?.throwIfAborted();
    ctx.scene.add(root);
    root.updateMatrixWorld(true);
    handoffs.set(ctx, { root, materials: this.materials });

    // 4. waterfalls (outside the static root: they never enter the ground height field)
    const anchors = layout.waterfalls ?? [];
    if (anchors.length) {
      // the garden fall plunges into the Koi Lagoon, whose printed disc (LifeSystem) owns its plunge rings on Full / Medium
      const hole = layout.islands?.find((i) => i.id === "stroll-garden")?.land[0]?.holes[0];
      this.waterfalls = new fallsMod.Waterfalls(anchors, { lagoon: hole ? lagoonFrom(hole, layout.seaLevel ?? 0) : null });
      this.waterfalls.setLite(quality?.tier === "low");
      ctx.scene.add(this.waterfalls.group);
    }

    // 6. the shallow sea-mist under the Heptastadion's central arch (outside the static root: never in the BVH)
    const mistFrame = archMistFrame(layout.bridges?.[0], layout.seaLevel ?? 0);
    if (mistFrame) {
      this.archMist = new ArchMist(mistFrame, layout.seaLevel ?? 0);
      ctx.scene.add(this.archMist.mesh);
    }
    this.registerTierScopes(ctx);
    this.resources = null;

    // 7. the 7 outer Mediterranean port hero monuments (lazy-loaded AFTER pv:first-fleet-frame: 0 first-frame bytes)
    const monuments = assets?.portMonuments ?? [];
    if (monuments.length) {
      this.portMonuments = new portsMod.PortMonuments();
      this.portMonuments.init(ctx, monuments, this.materials);
    }
  }

  private async prepareOcclusion(ctx: EngineContext, url: string): Promise<OcclusionBVH | null> {
    try {
      // Reuse any prefetched Brotli `.bin.br` buffer so cold boot fetches occlusion.bvh once.
      let buf = ctx.assets ? await consumeBinary(ctx.assets, url) : null;
      if (!buf) {
        const res = await fetch(assetUrl(url), ctx.signal ? { signal: ctx.signal } : undefined);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        buf = await res.arrayBuffer();
      }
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
      const wind = ctx.services.get("life")?.wind ?? 0.35;
      this.portMonuments.update(frame.delta, wind, ensureMotionService(ctx).reduced);
    }
    if (!this.waterfalls && !this.archMist) return;
    this.clock ??= new MotionClock(ensureMotionService(ctx));
    const time = this.clock.step(frame.delta), night = ctx.uniforms.uNight.value;
    if (this.waterfalls) {
      // the storm grade the woodblock surfaces print with (the sky deck's DEWS cover, eased)
      const cover = ctx.services.get("sky")?.shared.uWeatherSea.value.x ?? 0;
      const storm = THREE.MathUtils.smoothstep(cover, 0.38, 0.75);
      this.waterfalls.update(time, night, storm);
    }
    this.archMist?.update(time, night, woodblockGlobals.uAtlasMix.value, ctx.camera.position);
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
    if (this.archMist) {
      ctx.scene.remove(this.archMist.mesh);
      this.archMist.dispose();
      this.archMist = null;
    }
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
    return [...(this.materials?.programs ?? []), ...(this.waterfalls?.materials ?? []), ...(this.archMist?.materials ?? [])];
  }
}
