/**
 * PortMonuments: the seven Blender hero monuments of the Middle Sea ports (public/harbour/ports/<slug>.glb, built by
 * scripts/harbour/blender/ports/build_ports.py), one per outer chain island plaza (layout.archipelago.portMonuments).
 *
 * - Lazy by contract: init() fetches NOTHING. The GLBs are requested on the first update() after the first fleet frame
 *   (performance mark "pv:first-fleet-frame"), after the engine opens the decorations frontier
 *   (AssetStore.decorationsReady), or after an explicit arm() — so firstFrameBrotliBodyBytes and the cold first-frame
 *   waterfall never see a monument byte.
 * - All seven load in parallel through ctx.assets.gltf(); an aborted or missing URL is skipped, never thrown.
 * - Each GLB's scene is cloned (the AssetStore keeps the pristine cached scene and owns the geometry), moved onto the
 *   woodblock programs with WoodblockMaterials.apply(root, { legacyColors: true }) — the Blender kit stores
 *   patternId / 16 in COLOR_0.a with AO baked into rgb (pharos_v3.py convention), so the press carves real ashlar —
 *   stood at anchor.position, turned by anchor.yawRad (glTF +Z = seaward), prepared detached, then published.
 * - Solana's three hubs (windmill_sail_0..2, empties on the seaward shaft axis) spin about local Z at
 *   0.25 + 1.15 · windSpeed rad/s; reduced motion holds them still.
 * - P1-13 outer-port night constellation: a FIXED 4 "outer_lantern" lights per port (OUTER_LANTERNS), one at each
 *   corner of the paved plaza rim — symmetric about the monument axes, every archetype alike (Solana included). They
 *   are registered with the shared LightsService at init (or on the first update() once the store exists), need no
 *   GLB (so they light before the lazy load), carry the 0.18 B outer-port rung, a pool, NO PointLight, dim with the
 *   stale-data sea fog, and are NEVER keyed to supply/market data. dispose() removes all of them.
 */
import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { EngineContext } from "../engine/types";
import { isAbort } from "../engine/failure";
import type { PortMonumentAnchorV3 } from "../layout/types";
import type { LightsService } from "../lights/lights-service";

export type { PortMonumentAnchorV3 };

export const PORT_MONUMENT_SLUGS = ["tron", "solana", "base", "arbitrum", "bsc", "polygon", "hyperliquid"] as const;
export type PortMonumentSlug = (typeof PORT_MONUMENT_SLUGS)[number];

export interface PortMonumentSpec {
  readonly chain: string;
  readonly archetype: string;
  readonly footprint: readonly [number, number];
  readonly height: number;
}

/** The shared 4A/4B contract (build_ports.py SPEC mirrors it). */
export const PORT_MONUMENT_SPECS: Readonly<Record<PortMonumentSlug, PortMonumentSpec>> = {
  tron: { chain: "Tron", archetype: "carthage-cothon", footprint: [22, 16], height: 28 },
  solana: { chain: "Solana", archetype: "rhodes-mandraki", footprint: [26, 12], height: 24 },
  base: { chain: "Base", archetype: "thera-caldera", footprint: [24, 18], height: 30 },
  arbitrum: { chain: "Arbitrum", archetype: "canopus-canal", footprint: [18, 16], height: 32 },
  bsc: { chain: "BSC", archetype: "zakros-minoan", footprint: [32, 16], height: 28 },
  polygon: { chain: "Polygon", archetype: "samothrace-obelisk", footprint: [16, 16], height: 34 },
  hyperliquid: { chain: "Hyperliquid L1", archetype: "ortygia-bastion", footprint: [20, 18], height: 26 },
};

/** Solana's rotating hub pivots (x = -9, 0, +9 m; local +Z = the seaward shaft axis). */
export const WINDMILL_SAIL_NODES = ["windmill_sail_0", "windmill_sail_1", "windmill_sail_2"] as const;
export const FIRST_FLEET_MARK = "pv:first-fleet-frame";
/** Byte ceiling of one meshopt monument GLB (build_ports.py BYTE_CEILING). */
export const PORT_MONUMENT_MAX_BYTES = 85_000;
export const PORT_MONUMENT_MAX_TRIANGLES = 6_500;

export function portMonumentUrl(slug: string): string { return `/harbour/ports/${slug}.glb`; }

/**
 * The outer-port lantern constellation: `perPort` corner lanterns (fixed — never a function of supply), `inset` m beyond
 * the footprint edge (the paved plaza top runs to footprint/2 + 1 m: mesh-gen monumentPlaza), the wick `height` m above
 * the plaza, and `fogDim` = the share of output the full stale-data fog takes away (quantised to 1/`fogSteps`).
 */
export const OUTER_LANTERNS = { perPort: 4, inset: 0.6, height: 2.4, fogDim: 0.6, fogSteps: 32 } as const;

/**
 * World positions of one port's corner lanterns: local corners (±(W/2 + inset), ±(D/2 + inset)) turned by the anchor
 * yaw (three.js Y rotation: x' = x·cos + z·sin, z' = −x·sin + z·cos), `height` above the plaza top.
 */
export function outerLanternPositions(anchor: Pick<PortMonumentAnchorV3, "position" | "yawRad" | "footprint">): [number, number, number][] {
  const hx = anchor.footprint[0] / 2 + OUTER_LANTERNS.inset;
  const hz = anchor.footprint[1] / 2 + OUTER_LANTERNS.inset;
  const c = Math.cos(anchor.yawRad), s = Math.sin(anchor.yawRad);
  const [px, py, pz] = anchor.position;
  const out: [number, number, number][] = [];
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const lx = sx * hx, lz = sz * hz;
    out.push([px + lx * c + lz * s, py + OUTER_LANTERNS.height, pz - lx * s + lz * c]);
  }
  return out;
}

/** Output scale of an outer lantern under sea fog 0..1 (non-finite reads as clear), quantised so a fog fade bumps few uploads. */
export function outerLanternFogScale(fog: number): number {
  const f = Number.isFinite(fog) ? Math.min(1, Math.max(0, fog)) : 0;
  return 1 - OUTER_LANTERNS.fogDim * Math.round(f * OUTER_LANTERNS.fogSteps) / OUTER_LANTERNS.fogSteps;
}

/** Hub angular speed (rad/s) for a wind speed; non-finite or negative wind reads as calm. */
export function windmillSpinRate(windSpeed: number): number {
  const w = Number.isFinite(windSpeed) ? Math.max(0, windSpeed) : 0;
  return 0.25 + 1.15 * w;
}

/** Number of first-fleet marks recorded in the timeline so far (0 if unavailable). */
export function firstFleetMarkCount(perf: Pick<Performance, "getEntriesByName"> | undefined = globalThis.performance): number {
  try {
    return perf?.getEntriesByName(FIRST_FLEET_MARK).length ?? 0;
  } catch {
    return 0;
  }
}

/** True once the current engine has marked a new first fleet frame beyond `baseline`. */
export function firstFleetFramed(perf: Pick<Performance, "getEntriesByName"> | undefined = globalThis.performance, baseline = 0): boolean {
  return firstFleetMarkCount(perf) > baseline;
}

/** The slice of WoodblockMaterials the monuments use. */
export interface PortMonumentMaterials {
  apply(root: THREE.Object3D, opts?: { legacyColors?: boolean }): number;
}

/** The slice of EngineContext the monuments use (EngineContext satisfies it). */
export interface PortMonumentContext {
  readonly scene: THREE.Object3D;
  readonly assets: { gltf(url: string): Promise<GLTF>; readonly decorationsReady?: boolean };
  readonly signal?: AbortSignal | undefined;
  readonly services?: Pick<EngineContext["services"], "get"> | undefined;
}

type State = "idle" | "waiting" | "loading" | "ready" | "disposed";
const TAU = Math.PI * 2;
const LAMP = /lamp|lantern|window|emissive/i;

export interface PortMonumentsOptions {
  /** First-fleet probe (tests inject one); defaults to the performance mark. */
  firstFleetFramed?: () => boolean;
}

export class PortMonuments {
  readonly group = new THREE.Group();
  private state: State = "idle";
  private ctx: PortMonumentContext | null = null;
  private anchors: readonly PortMonumentAnchorV3[] = [];
  private materials: PortMonumentMaterials | null = null;
  private armed = false;
  private loading: Promise<void> | null = null;
  private readonly abort = new AbortController();
  private readonly sailNodes: THREE.Object3D[] = [];
  private readonly roots = new Map<string, THREE.Object3D>();
  private readonly customProbe: (() => boolean) | null;
  private baselineMarks: number;
  /** The outer lanterns' LightsService ids (and the store that issued them). */
  private readonly lanternIds: number[] = [];
  private lanternStore: LightsService | null = null;
  private lanternScale = 1;

  constructor(opts: PortMonumentsOptions = {}) {
    this.group.name = "port-monuments";
    this.customProbe = opts.firstFleetFramed ?? null;
    this.baselineMarks = firstFleetMarkCount();
  }

  /** Registers the anchors and parks an empty group in the scene. Fetches nothing. */
  init(ctx: PortMonumentContext, anchors: readonly PortMonumentAnchorV3[], materials: PortMonumentMaterials | null = null): void {
    if (this.state === "disposed") return;
    this.ctx = ctx;
    this.anchors = anchors;
    this.materials = materials;
    if (this.state === "idle") {
      this.baselineMarks = firstFleetMarkCount();
      this.state = "waiting";
    }
    if (this.group.parent !== ctx.scene) ctx.scene.add(this.group);
    this.registerLanterns();
  }

  /** Outer-port lantern ids currently registered (4 per anchor once the lights store exists). */
  get lanterns(): readonly number[] { return this.lanternIds; }

  /** Registers the fixed corner lanterns once the shared lights store is available (idempotent). */
  private registerLanterns(): void {
    if (this.lanternStore || this.state === "disposed") return;
    const store = this.ctx?.services?.get("lights");
    if (!store) return;
    this.lanternStore = store;
    for (const a of this.anchors) {
      if (!a?.footprint || !a.position) continue;
      for (const p of outerLanternPositions(a)) this.lanternIds.push(store.add("outer_lantern", p));
    }
  }

  private fogLanterns(): void {
    const store = this.lanternStore;
    if (!store?.setIntensity || this.lanternIds.length === 0) return;
    const k = outerLanternFogScale(this.ctx?.services?.get("readings")?.fog ?? 0);
    if (k === this.lanternScale) return;
    this.lanternScale = k;
    for (const id of this.lanternIds) store.setIntensity(id, k);
  }

  /** Explicit "first fleet frame done" signal: the next update() starts the lazy load. */
  arm(): void { this.armed = true; }

  get status(): State { return this.state; }
  get sails(): readonly THREE.Object3D[] { return this.sailNodes; }
  /** Slugs whose monuments are published in the scene. */
  get loaded(): readonly string[] { return [...this.roots.keys()]; }
  monument(slug: string): THREE.Object3D | undefined { return this.roots.get(slug); }

  private due(): boolean {
    return this.armed || this.ctx?.assets.decorationsReady === true
      || (this.customProbe ? this.customProbe() : firstFleetFramed(undefined, this.baselineMarks));
  }

  /**
   * Loads every anchor's GLB in parallel (once). With arguments it also (re)initialises; callers normally let update()
   * trigger it after the first fleet frame.
   */
  startLazyLoad(ctx?: PortMonumentContext, anchors?: readonly PortMonumentAnchorV3[], materials?: PortMonumentMaterials | null): Promise<void> {
    if (ctx) this.init(ctx, anchors ?? this.anchors, materials === undefined ? this.materials : materials);
    if (this.loading) return this.loading;
    if (this.state !== "waiting" || !this.ctx) return Promise.resolve();
    this.state = "loading";
    const run = this.ctx;
    this.loading = Promise.all(this.anchors.map((a) => this.loadOne(run, a))).then(() => {
      if (this.state === "loading") this.state = "ready";
    });
    return this.loading;
  }

  private aborted(ctx: PortMonumentContext): boolean {
    return this.state === "disposed" || this.abort.signal.aborted || !!ctx.signal?.aborted;
  }

  private async loadOne(ctx: PortMonumentContext, anchor: PortMonumentAnchorV3): Promise<void> {
    if (!anchor?.url) return;
    let gltf: GLTF;
    try {
      gltf = await ctx.assets.gltf(anchor.url);
    } catch (e) {
      if (!isAbort(e) && !this.aborted(ctx)) console.warn(`[harbour] port monument ${anchor.slug} unavailable`, e);
      return;
    }
    if (this.aborted(ctx)) return;
    // A clone: the AssetStore keeps its cached scene (and owns the shared geometry); ours carries the woodblock programs.
    const root = gltf.scene.clone(true);
    const materials = this.materials;
    if (materials) materials.apply(root, { legacyColors: true });
    const sails: THREE.Object3D[] = [];
    for (const name of WINDMILL_SAIL_NODES) {
      const node = root.getObjectByName(name);
      if (node) sails.push(node);
    }
    const moving = new Set<THREE.Object3D>();
    for (const s of sails) s.traverse((o) => moving.add(o));
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      // woodblock apply() sets castShadow by kind and leaves receiveShadow off (its programs sample the key shadow
      // themselves); without it the stand-in materials take ordinary three.js shadows
      if (!materials) mesh.castShadow = mesh.receiveShadow = !LAMP.test(`${mesh.name} ${(mesh.material as THREE.Material).name ?? ""}`);
      // the turning wheels throw no shadow: a moving caster keeps the still shadow map re-rendering (shadow-casters.ts)
      if (moving.has(mesh)) mesh.castShadow = false;
    });
    root.name = anchor.id || `monument-${anchor.slug}`;
    root.userData.portMonument = anchor.slug;
    root.position.set(anchor.position[0], anchor.position[1], anchor.position[2]);
    root.rotation.set(0, anchor.yawRad, 0);
    root.updateMatrixWorld(true);
    const preparation = ctx.services?.get("preparation");
    if (preparation) {
      try {
        await preparation.prepareGroup(root);
      } catch (e) {
        if (!isAbort(e) && !this.aborted(ctx)) console.warn(`[harbour] port monument ${anchor.slug} preparation failed`, e);
        return;
      }
    }
    if (this.aborted(ctx)) return;
    this.group.add(root);
    this.roots.set(anchor.slug, root);
    this.sailNodes.push(...sails);
  }

  /**
   * Per frame: starts the lazy load once the first fleet frame is in, then turns Solana's hubs about their local Z at
   * windmillSpinRate(windSpeed) rad/s (no motion at all under reducedMotion).
   */
  update(dt: number, windSpeed: number, reducedMotion: boolean): void {
    if (this.state === "disposed") return;
    this.registerLanterns();
    this.fogLanterns();
    if (this.state === "waiting" && this.due()) void this.startLazyLoad();
    if (reducedMotion || !(dt > 0) || !Number.isFinite(dt) || this.sailNodes.length === 0) return;
    const step = windmillSpinRate(windSpeed) * Math.min(dt, 0.1);
    for (const s of this.sailNodes) s.rotation.z = (s.rotation.z + step) % TAU;
  }

  /** Detaches everything and cancels any in-flight load (late arrivals are dropped). Geometry stays with the AssetStore. */
  dispose(): void {
    if (this.state === "disposed") return;
    this.state = "disposed";
    this.abort.abort();
    for (const id of this.lanternIds) this.lanternStore?.remove(id);
    this.lanternIds.length = 0;
    this.lanternStore = null;
    this.group.removeFromParent();
    this.group.clear();
    this.roots.clear();
    this.sailNodes.length = 0;
    this.ctx = null;
    this.materials = null;
    this.anchors = [];
  }
}
