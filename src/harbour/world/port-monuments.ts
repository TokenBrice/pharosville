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
 * - P3-B the Alexandrian Nilometers: every port's graduated gauge shaft (`nilometer_<slug>`, TEXCOORD_0 v 0..1 foot ->
 *   head) prints its chain's live 7-day supply change on its own patched hb_wb_arch program (hb_wb_nilometer, one draw
 *   per port): the water stands above the brass-gilt datum on a rising week, below it over a pale dry salt band on a
 *   falling one; a stale or missing chain reading carves nothing (the dry blank shaft, never a slack week).
 * - P3-B the kinetic monuments (KINETIC_PIVOTS, empties like Solana's hubs): Tron's portcullis rises with chain health
 *   (half height when unknown), Arbitrum's astrolabe turns with wind and supply activity, Hyperliquid's dome tracks the
 *   Pharos, Base's vane heads into the live wind, Polygon's pointer follows the sun's shadow. Eased, allocation-free,
 *   still under reduced motion (the pointer rests on its meridian) and still on a stale reading.
 */
import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { EngineContext } from "../engine/types";
import { failureCode, isAbort } from "../engine/failure";
import { prepareDetached } from "../engine/prepare";
import type { PortMonumentAnchorV3 } from "../layout/types";
import type { LightsService } from "../lights/lights-service";
import { tideFromFraction } from "../readings/bind";
import { linearOf } from "./shaders/woodblock";
import { glslVec3 as v3, patchWoodblockArch } from "./tide-stone";
import type { WoodblockSurfaceOptions } from "./woodblock-materials";

/**
 * P3-B the Pharos's Tide-Stone runtime ships in THIS lazy chunk: the archipelago already loads it during the v3 init
 * (ArchipelagoSystem.prepareResources), so LighthouseSystem borrows tide-stone.ts from here instead of growing the
 * harbour-app chunk or adding a chunk of its own.
 */
export { TideStone } from "./tide-stone";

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
  /** WoodblockMaterials.surface: each Nilometer's own (patched) hb_wb_arch program. Absent: the shaft keeps the shared one. */
  surface?(kind: "arch", opts: WoodblockSurfaceOptions): THREE.ShaderMaterial;
  /** Evict and dispose a dedicated surface material so WoodblockMaterials never retains a disposed cache entry. */
  release?(mat: THREE.ShaderMaterial | null | undefined): void;
}

// ------------------------------------------------------------------ P3-B the Nilometers

/** A port's Nilometer gauge-shaft node (build_ports.py nilometer()). */
export function nilometerNode(slug: string): string { return `nilometer_${slug}`; }
export const NILOMETER_PROGRAM = "hb_wb_nilometer";
/**
 * The gauge's pigments (sRGB): the wet slate-teal patina, the brass of the datum, the pale dry salt, the sumi of the
 * carved scale. None is alarm scarlet; the warm ones sit at H >= 36° (the One Scarlet warm-hue guard). Albedo only: no
 * light, no emissive, so the outer-port night rung (Law 4) holds them.
 */
export const NILOMETER_INKS = { wet: "#4D6F6E", brass: "#B08D4A", salt: "#E4DCC6", ink: "#2B2A2E" } as const;
/**
 * The gauge: the datum's height on the shaft (v; a slack week), the excursion a full-scale week (readings/bind.ts
 * TIDE_FULL_SCALE_PCT, signed-sqrt) reaches either side of it, and the easing time constant (s).
 */
export const NILOMETER_GAUGE = { datum: 0.5, span: 0.45, ease: 1.2 } as const;

/** The chains endpoint row fields the monuments read (model/types.ts ChainRow satisfies it). */
export interface PortChainRow {
  id?: string | undefined;
  name?: string | undefined;
  healthScore?: number | null | undefined;
  change7dPct?: number | null | undefined;
}

/** What a port's Nilometer (and Tron's portcullis) answer to. */
export interface NilometerReading {
  /** The chains truth is current and the 7-day change is a finite number. */
  readonly valid: boolean;
  /** The 7-day supply change, a FRACTION (0.012 = +1.2 %); null when unknown. */
  readonly change7d: number | null;
  /** The water's height on the shaft, v 0..1 (the datum when invalid or slack). */
  readonly level: number;
  /** -1 falling, 0 slack / unknown, +1 rising. */
  readonly dir: -1 | 0 | 1;
  /** Chain health 0..100 while the chains truth is current; null otherwise. */
  readonly health: number | null;
}

export const NILOMETER_DRY: NilometerReading = { valid: false, change7d: null, level: NILOMETER_GAUGE.datum, dir: 0, health: null };

/** The chains row of a port: its id is the slug, or its name is the layout chain name ("Hyperliquid L1"). */
export function chainRowFor(rows: readonly PortChainRow[] | null | undefined, slug: string, chain: string): PortChainRow | null {
  if (!Array.isArray(rows)) return null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r && (r.id === slug || r.name === chain)) return r;
  }
  return null;
}

/**
 * A chain's Nilometer reading: only a CURRENT chains truth with a finite 7-day change wets the shaft (readings/bind.ts
 * tideFromFraction: slack below 0.01 %, signed-sqrt to full scale at ±2 %); anything else is the dry blank gauge.
 */
export function nilometerReading(row: PortChainRow | null | undefined, current: boolean): NilometerReading {
  const h = row?.healthScore;
  const health = current && typeof h === "number" && Number.isFinite(h) ? Math.min(100, Math.max(0, h)) : null;
  const ch = row?.change7dPct;
  if (!current || typeof ch !== "number" || !Number.isFinite(ch)) return health == null ? NILOMETER_DRY : { ...NILOMETER_DRY, health };
  const t = tideFromFraction(ch);
  return { valid: true, change7d: ch, level: NILOMETER_GAUGE.datum + NILOMETER_GAUGE.span * t.level, dir: t.level > 0 ? 1 : t.level < 0 ? -1 : 0, health };
}

const nWet = linearOf(NILOMETER_INKS.wet), nBrass = linearOf(NILOMETER_INKS.brass);
const nSalt = linearOf(NILOMETER_INKS.salt), nInk = linearOf(NILOMETER_INKS.ink);

/**
 * The Nilometer's GLSL (tide-stone.ts patchWoodblockArch): uniforms + hbNilometer() and the albedo-stage call. The wet
 * slate-teal patina under the water, the pale salt band a falling week leaves between the water and the datum, the
 * carved scale (tenths on the left third, the datum across the face, the waterline; dropped once a tenth is shorter than
 * ~3 px) and the brass datum of a rising week; groove = the carved ink share (RT1). Every fwidth is taken before any
 * data-driven mix (uniform control flow). Shipped compact (no comments; D = NILOMETER_GAUGE.datum) for the bundle budget.
 */
export const NILOMETER_GLSL = {
  decl: /* glsl */ `
uniform float uNiloLevel,uNiloValid,uNiloDir;
vec3 hbNilometer(vec3 a,vec2 uv,out float g){
vec2 t=clamp(uv,0.0,1.0);
float py=max(fwidth(t.y),1e-4),on=clamp(uNiloValid,0.0,1.0),lv=clamp(uNiloLevel,0.0,1.0),D=0.5;
float near=1.0-smoothstep(0.012,0.03,py),lw=max(py*0.9,0.004),bl=1.0-smoothstep(lv-py,lv+py,t.y);
a=mix(a,mix(a*0.6,${v3(nWet)},0.62),on*bl*0.88);
a=mix(a,${v3(nSalt)},on*clamp(-uNiloDir,0.0,1.0)*(1.0-bl)*(1.0-smoothstep(D-py,D+py,t.y))*0.75);
float tk=(1.0-smoothstep(lw,lw+py,abs(fract(t.y*10.0+0.5)-0.5)*0.1))*(1.0-step(0.34,t.x))*step(0.05,t.y)*step(t.y,0.95);
float dm=1.0-smoothstep(1.6*lw,1.6*lw+py,abs(t.y-D));
float wl=1.0-smoothstep(lw,lw+py,abs(t.y-lv));
g=on*near*max(max(tk,dm),wl);
a=mix(a,${v3(nInk)},g*0.85);
float bw=max(1.2*py,0.012);
return mix(a,${v3(nBrass)},on*clamp(uNiloDir,0.0,1.0)*(1.0-smoothstep(bw,bw+py,abs(t.y-D)))*0.9);
}
`,
  albedo: /* glsl */ `  float niloGroove = 0.0;
  albedo = hbNilometer(albedo, vWbUv, niloGroove);`,
  groove: "niloGroove",
} as const;

/** The DOM twin of a port's Nilometer (and Tron's portcullis): exactly what the gauge shows, or why it is dry. */
export function nilometerSummary(slug: PortMonumentSlug, r: NilometerReading): string {
  const pct = (r.change7d ?? 0) * 100;
  let t = `${PORT_MONUMENT_SPECS[slug].chain} Nilometer${r.valid
    ? `: 7-day supply ${pct > 0 ? "+" : ""}${pct.toFixed(2)} %, water ${r.dir > 0 ? "above the brass datum (rising)" : r.dir < 0 ? "below the datum over dry salt (falling)" : "at the datum (slack)"}.`
    : " dry: 7-day supply stale or unavailable."}`;
  if (slug === "tron") t += ` Portcullis ${Math.round(portcullisLift(r) / KINETIC.lift * 100)} % raised (${r.health != null ? `health ${Math.round(r.health)}` : r.valid ? "health unknown: supply tide" : "health unknown: half height"}).`;
  return t;
}

// ------------------------------------------------------------------ P3-B the kinetic monuments

/** What drives a kinetic pivot: "health" lifts it (local +Y), every other drive spins rotation.y (rest = facing local +Z). */
export type KineticDrive = "health" | "activity" | "pharos" | "wind" | "sun";
export interface KineticPivot { readonly node: string; readonly drive: KineticDrive }
/** build_ports.py KINETIC mirror (each pivot an EMPTY carrying one hb_opaque part, `<node>_<part>`). */
export const KINETIC_PIVOTS: Readonly<Partial<Record<PortMonumentSlug, readonly KineticPivot[]>>> = {
  tron: [{ node: "cothon_portcullis", drive: "health" }],
  arbitrum: [{ node: "canopus_astrolabe", drive: "activity" }],
  hyperliquid: [{ node: "ortygia_dome", drive: "pharos" }],
  base: [{ node: "thera_vane", drive: "wind" }],
  polygon: [{ node: "samothrace_pointer", drive: "sun" }],
};
/**
 * The kinetic laws: the portcullis's full `lift` (m) and its easing (s); the astrolabe's rate (rad/s) = `spinBase` +
 * `spinWind` · wind + `spinActivity` · min(1, |7d change| / `activityFull`), eased over `spinEase` s; the turn-rate caps
 * (rad/s) of the dome (plus `domeBias` rad toward the supply tide's side), the vane and the pointer.
 */
export const KINETIC = {
  lift: 2.2, liftEase: 1.5, spinBase: 0.08, spinWind: 0.12, spinActivity: 0.3, activityFull: 0.05, spinEase: 2,
  domeTurn: 0.12, domeBias: 0.6, vaneTurn: 0.8, pointerTurn: 0.3,
} as const;

/** Tron's portcullis height (m): chain health, else the supply tide, else half height (an honest unknown, never shut). */
export function portcullisLift(r: NilometerReading): number {
  if (r.health != null) return KINETIC.lift * r.health / 100;
  if (r.valid) return KINETIC.lift * (0.5 + 0.5 * (r.level - NILOMETER_GAUGE.datum) / NILOMETER_GAUGE.span);
  return KINETIC.lift / 2;
}

/** Arbitrum's astrolabe rate (rad/s): still (0) on an invalid reading or under reduced motion. */
export function astrolabeRate(r: NilometerReading, wind: number, reduced: boolean): number {
  if (reduced || !r.valid || r.change7d == null) return 0;
  const w = Number.isFinite(wind) ? Math.min(1, Math.max(0, wind)) : 0;
  return KINETIC.spinBase + KINETIC.spinWind * w + KINETIC.spinActivity * Math.min(1, Math.abs(r.change7d) / KINETIC.activityFull);
}

/** The world heading (layout convention: (sin h, cos h)) of a horizontal direction; null when it has no length. */
export function headingOf(x: number, z: number): number | null {
  return Number.isFinite(x) && Number.isFinite(z) && x * x + z * z > 1e-8 ? Math.atan2(x, z) : null;
}

/** `from` turned toward `to` along the shorter arc by at most `max` rad (both wrapped to (-π, π]). */
export function turnToward(from: number, to: number, max: number): number {
  const d = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  const next = Math.abs(d) <= max ? to : from + Math.sign(d) * max;
  return Math.atan2(Math.sin(next), Math.cos(next));
}

/** The live inputs ArchipelagoSystem hands the monuments every frame (one reused object: no per-frame allocation). */
export interface PortMonumentLive {
  /** /api/chains rows (feed payload), or null. */
  chains: readonly PortChainRow[] | null;
  /** model.truth.chains.state === "current". */
  chainsCurrent: boolean;
  /** life.windTo: the downwind unit vector (x, z), or null. */
  windTo: readonly [number, number] | null;
  /** uSunDir: the direction TO the sun (world), or null. */
  sunDir: { readonly x: number; readonly y: number; readonly z: number } | null;
  /** The Pharos foot (world), or null. */
  pharos: { readonly x: number; readonly z: number } | null;
}

interface PortState {
  readonly slug: PortMonumentSlug;
  readonly yaw: number;
  reading: NilometerReading;
  readonly uniforms: { uNiloLevel: { value: number }; uNiloValid: { value: number }; uNiloDir: { value: number } };
  material: THREE.ShaderMaterial | null;
  readonly kinetic: KineticState[];
}
interface KineticState {
  readonly spec: KineticPivot;
  readonly node: THREE.Object3D;
  /** The pivot's authored local height (lift) and its world foot (the dome's Pharos bearing). */
  readonly baseY: number;
  readonly wx: number;
  readonly wz: number;
  /** lift (m) or angle (rad), and the astrolabe's eased rate. */
  value: number;
  rate: number;
}

const ease = (u: { value: number }, target: number, k: number): void => {
  u.value += (target - u.value) * k;
  if (Math.abs(target - u.value) < 1e-4) u.value = target;
};

/** The slice of EngineContext the monuments use (EngineContext satisfies it). */
export interface PortMonumentContext {
  readonly scene: THREE.Object3D;
  readonly assets: { gltf(url: string): Promise<GLTF>; readonly decorationsReady?: boolean };
  readonly signal?: AbortSignal | undefined;
  readonly services?: Pick<EngineContext["services"], "get"> | undefined;
}

/** `failed`: the load finished without every monument (`loaded` lists the published ones). */
type State = "idle" | "waiting" | "loading" | "ready" | "failed" | "disposed";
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
  private readonly lanternsOf = new Map<string, number[]>();
  /** Anchors whose monument could not be shown: their platforms stay unlit. */
  private readonly dropped = new Set<string>();
  /** Nilometer programs of ports not published yet, each released exactly once. */
  private readonly pending = new Set<() => void>();
  private lanternStore: LightsService | null = null;
  private lanternScale = 1;
  /** P3-B per-port Nilometer + kinetic state (index loop each frame: no iterator allocation). */
  private readonly ports: PortState[] = [];
  private readonly listeners = new Set<() => void>();
  private rowsSeen: readonly PortChainRow[] | null = null;
  private currentSeen = false;

  /** Subscribe to monument publication or chain-reading updates (used by open Chain panels). */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }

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
      if (!a?.footprint || !a.position || this.dropped.has(a.slug)) continue;
      const ids = outerLanternPositions(a).map((p) => store.add("outer_lantern", p));
      this.lanternsOf.set(a.slug, ids);
      this.lanternIds.push(...ids);
    }
  }

  /** No monument will stand here: take its corner lanterns away rather than light an empty platform. */
  private drop(anchor: PortMonumentAnchorV3): void {
    this.dropped.add(anchor.slug);
    const ids = this.lanternsOf.get(anchor.slug) ?? [];
    this.lanternsOf.delete(anchor.slug);
    for (const id of ids) { this.lanternStore?.remove(id); this.lanternIds.splice(this.lanternIds.indexOf(id), 1); }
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
  /** P3-B the DOM twin of a loaded port's Nilometer (and Tron's portcullis); null before the port is published. */
  readout(slug: string): string | null {
    const p = this.ports.find((q) => q.slug === slug);
    return p ? nilometerSummary(p.slug, p.reading) : null;
  }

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
      if (this.state === "loading") this.state = this.dropped.size ? "failed" : "ready";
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
      if (!isAbort(e) && !this.aborted(ctx)) { console.warn(`[harbour] port monument ${anchor.slug} unavailable`, e); this.drop(anchor); }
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
    const port = this.portState(anchor, root, materials);
    // P3-B the continuously turning astrolabe, vane and pointer throw no shadow (the slow dome and portcullis keep theirs)
    for (const k of port?.kinetic ?? []) if (k.spec.drive === "activity" || k.spec.drive === "wind" || k.spec.drive === "sun") k.node.traverse((o) => moving.add(o));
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
    if (port) for (let i = 0; i < port.kinetic.length; i++) {
      const k = port.kinetic[i], w = k.node.getWorldPosition(new THREE.Vector3());
      port.kinetic[i] = { ...k, wx: w.x, wz: w.z };
    }
    const releasePort = () => {
      this.pending.delete(releasePort);
      if (!port?.material) return;
      if (materials?.release) materials.release(port.material);
      else port.material.dispose();
      port.material = null;
    };
    this.pending.add(releasePort);
    try {
      await prepareDetached(ctx.services?.get("preparation"), root, `port monument ${anchor.slug}`, () => this.aborted(ctx));
    } catch (e) {
      console.warn(`[harbour] port monument ${anchor.slug} preparation failed`, e);
      // a program that cannot link would fail the live frame it joins; any other failure only costs a first-use compile
      if (failureCode(e) === "shader") { releasePort(); this.drop(anchor); return; }
    }
    if (this.aborted(ctx)) { releasePort(); return; }
    this.pending.delete(releasePort);
    if (port) {
      // Re-sync against the latest chains/truth observed while prepareGroup was pending so stale transitions never leave a fresh gauge wet.
      port.reading = nilometerReading(chainRowFor(this.rowsSeen, port.slug, PORT_MONUMENT_SPECS[port.slug].chain), this.currentSeen);
      port.uniforms.uNiloValid.value = port.reading.valid ? 1 : 0;
      port.uniforms.uNiloLevel.value = port.reading.level;
      port.uniforms.uNiloDir.value = port.reading.dir;
      for (const k of port.kinetic) {
        if (k.spec.drive === "health") {
          k.value = portcullisLift(port.reading);
          k.node.position.y = k.baseY + k.value;
        }
      }
      this.ports.push(port);
    }
    this.group.add(root);
    this.roots.set(anchor.slug, root);
    this.sailNodes.push(...sails);
    this.notify();
  }

  /**
   * P3-B a loaded port's Nilometer program and kinetic pivots. The Nilometer gets its own hb_wb_arch program (same
   * pigment, object id and pattern ids as the woodblock swap gave it) patched into hb_wb_nilometer; without woodblock
   * materials it keeps the plain dressed stone. Null for a slug outside the seven.
   */
  private portState(anchor: PortMonumentAnchorV3, root: THREE.Object3D, materials: PortMonumentMaterials | null): PortState | null {
    const slug = anchor.slug as PortMonumentSlug;
    if (!PORT_MONUMENT_SPECS[slug]) return null;
    const uniforms = { uNiloLevel: { value: NILOMETER_GAUGE.datum }, uNiloValid: { value: 0 }, uNiloDir: { value: 0 } };
    let material: THREE.ShaderMaterial | null = null;
    const shaft = root.getObjectByName(nilometerNode(slug)) as THREE.Mesh | undefined;
    const cur = shaft?.isMesh && !Array.isArray(shaft.material) ? (shaft.material as THREE.ShaderMaterial) : null;
    if (shaft && cur?.uniforms?.uWbBase && cur.defines && "WB_ARCH" in cur.defines && materials?.surface) {
      material = materials.surface("arch", {
        key: `nilometer-${slug}`, base: cur.uniforms.uWbBase.value as THREE.Color,
        objectId: cur.uniforms.uWbObjectId?.value as number | undefined, patternAttr: "WB_PATTERN_ATTR" in cur.defines, side: cur.side,
      });
      patchWoodblockArch(material, { name: NILOMETER_PROGRAM, ...NILOMETER_GLSL });
      Object.assign(material.uniforms, uniforms);
      shaft.material = material;
    }
    const kinetic: KineticState[] = [];
    for (const spec of KINETIC_PIVOTS[slug] ?? []) {
      const node = root.getObjectByName(spec.node);
      if (!node) continue;
      const lift = spec.drive === "health" ? KINETIC.lift / 2 : 0;
      kinetic.push({ spec, node, baseY: node.position.y, wx: 0, wz: 0, value: lift, rate: 0 });
      node.position.y += lift;
    }
    const reading = nilometerReading(chainRowFor(this.rowsSeen, slug, PORT_MONUMENT_SPECS[slug].chain), this.currentSeen);
    return { slug, yaw: anchor.yawRad, reading, uniforms, material, kinetic };
  }

  /** P3-B re-reads every port's chain only when the rows or the truth changed (allocation-free otherwise). */
  private readChains(live: PortMonumentLive): void {
    if (live.chains === this.rowsSeen && live.chainsCurrent === this.currentSeen) return;
    this.rowsSeen = live.chains;
    this.currentSeen = live.chainsCurrent;
    for (let i = 0; i < this.ports.length; i++) {
      const p = this.ports[i];
      p.reading = nilometerReading(chainRowFor(live.chains, p.slug, PORT_MONUMENT_SPECS[p.slug].chain), live.chainsCurrent);
    }
    if (this.ports.length) this.notify();
  }

  /** P3-B eases the gauges and drives the pivots (`dt` already clamped; 0 = no time passed). */
  private animatePorts(dt: number, wind: number, reduced: boolean, live: PortMonumentLive | null): void {
    const kG = reduced ? 1 : 1 - Math.exp(-dt / NILOMETER_GAUGE.ease);
    const kL = reduced ? 1 : 1 - Math.exp(-dt / KINETIC.liftEase);
    const kS = 1 - Math.exp(-dt / KINETIC.spinEase);
    for (let i = 0; i < this.ports.length; i++) {
      const p = this.ports[i], r = p.reading, u = p.uniforms;
      if (kG > 0) {
        ease(u.uNiloValid, r.valid ? 1 : 0, kG);
        ease(u.uNiloLevel, r.level, kG);
        ease(u.uNiloDir, r.dir, kG);
      }
      for (let j = 0; j < p.kinetic.length; j++) {
        const k = p.kinetic[j];
        switch (k.spec.drive) {
          case "health": {
            const target = portcullisLift(r);
            k.value += (target - k.value) * kL;
            if (Math.abs(target - k.value) < 1e-4) k.value = target;
            k.node.position.y = k.baseY + k.value;
            break;
          }
          case "activity": {
            if (reduced) { k.rate = 0; break; }
            k.rate += (astrolabeRate(r, wind, false) - k.rate) * kS;
            if (k.rate < 1e-4 && !r.valid) k.rate = 0;
            k.value = (k.value + k.rate * dt) % TAU;
            k.node.rotation.y = k.value;
            break;
          }
          case "pharos": {
            // Reduced motion holds the dome's current bearing without slewing; stale chains likewise hold without moving.
            const h = !reduced && r.valid && live?.pharos ? headingOf(live.pharos.x - k.wx, live.pharos.z - k.wz) : null;
            if (h == null) break;
            const bias = KINETIC.domeBias * (r.level - NILOMETER_GAUGE.datum) / NILOMETER_GAUGE.span;
            k.value = turnToward(k.value, h - p.yaw + bias, KINETIC.domeTurn * dt);
            k.node.rotation.y = k.value;
            break;
          }
          case "wind": {
            // Reduced motion holds the vane's current bearing without slewing.
            const h = !reduced && live?.windTo ? headingOf(-live.windTo[0], -live.windTo[1]) : null;
            if (h == null) break;
            k.value = turnToward(k.value, h - p.yaw, KINETIC.vaneTurn * dt);
            k.node.rotation.y = k.value;
            break;
          }
          case "sun": {
            if (reduced) { k.value = 0; k.node.rotation.y = 0; break; }
            const s = live?.sunDir;
            const h = s && s.y > -0.05 ? headingOf(-s.x, -s.z) : null;
            if (h == null) break;
            k.value = turnToward(k.value, h - p.yaw, KINETIC.pointerTurn * dt);
            k.node.rotation.y = k.value;
            break;
          }
        }
      }
    }
  }

  /**
   * Per frame: starts the lazy load once the first fleet frame is in, then turns Solana's hubs about their local Z at
   * windmillSpinRate(windSpeed) rad/s (no motion at all under reducedMotion), eases the Nilometers toward their chains'
   * live readings and drives the kinetic pivots (P3-B; `live` absent: every gauge dry, every pivot at rest or held).
   */
  update(dt: number, windSpeed: number, reducedMotion: boolean, live: PortMonumentLive | null = null): void {
    if (this.state === "disposed") return;
    this.registerLanterns();
    this.fogLanterns();
    if (this.state === "waiting" && this.due()) void this.startLazyLoad();
    const t = dt > 0 && Number.isFinite(dt) ? Math.min(dt, 0.1) : 0;
    if (live) this.readChains(live);
    if (this.ports.length) this.animatePorts(t, windSpeed, reducedMotion, live);
    if (reducedMotion || t === 0 || this.sailNodes.length === 0) return;
    const step = windmillSpinRate(windSpeed) * t;
    for (const s of this.sailNodes) s.rotation.z = (s.rotation.z + step) % TAU;
  }

  /** Detaches everything and cancels any in-flight load (late arrivals are dropped). Geometry stays with the AssetStore. */
  dispose(): void {
    if (this.state === "disposed") return;
    this.state = "disposed";
    this.abort.abort();
    for (const id of this.lanternIds) this.lanternStore?.remove(id);
    this.lanternIds.length = 0;
    this.lanternsOf.clear();
    this.lanternStore = null;
    this.group.removeFromParent();
    this.group.clear();
    this.roots.clear();
    this.sailNodes.length = 0;
    for (const release of [...this.pending]) release();
    // Evict and free each dedicated Nilometer program through WoodblockMaterials when available.
    for (const p of this.ports) {
      if (this.materials?.release) this.materials.release(p.material);
      else p.material?.dispose();
    }
    this.ports.length = 0;
    this.listeners.clear();
    this.rowsSeen = null;
    this.ctx = null;
    this.materials = null;
    this.anchors = [];
  }
}
