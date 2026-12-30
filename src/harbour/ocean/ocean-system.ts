import { sceneParams } from "../readings/scene-params";
import { ensureGustService } from "../weather/gust";
import * as THREE from "three";
import { getBeamUniforms } from "../beam/uniforms";
import type { EngineContext, FrameState, PreparationEntry, WorldSystem } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import { cloudShadowUniforms } from "../sky/cloud-shadow";
import { sunShadowUniforms } from "../world/sun-shadow";
import { shoalCoordsCpu } from "./shaders/ocean-disp";
import { buildSeaSdf, defaultSeaBounds, landMaskFromHeights, SDF_COAST_RANGE, sdfMainlandFade, seaSdfInputFromLayout, type Bounds4, type HeightField } from "./sea-sdf";
import { acquireFxTextures, type FxTextures } from "./textures";
import { WakeField, type WakeMode, type WakeService } from "./wake";
import { updateAerial } from "../world/aerial";
import { runupUniforms } from "../world/runup";
import { hullSwell, pointSwell, SEA_STATES, waveHeight } from "./waves";
import { ensureMotionService, MotionClock } from "../engine/motion";
import { buildZoneMask, type SeaZoneLike } from "./zone-mask";
import { loadSdfImage } from "./sdf-image";
import { buildSdfMipChain, type SdfMipLevel } from "./sdf-codec";
import { getHarbourMaterials } from "../world/materials";
import { lampWaveUniforms } from "../lights/lamp-wave";
import { extraEnabled } from "../engine/extras";
import type { WakeCollars } from "./wake-collars";
import type { WakeRibbons } from "./wake-ribbons";
import type { ProjectedGrid } from "./projected-grid";
import type { SprayService, SpraySystem } from "./spray-system";
import type { WakeCollarService, WakeRibbonService } from "../engine/services";
import type { QualityTier } from "../engine/quality";
import { abortable } from "../engine/transport";
import { MAX_NIGHT_GLINTS } from "../lights/dyn-pool";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { lagoonFrom } from "../life/koi";
import { DAWN_HORIZON_ROSE, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import type { SailReflectionInput, SailReflectionSystem } from "./sail-reflections";
import type { SkyShared } from "../sky/sky-system";
import type { SHOALS_PIGMENTS } from "./shaders/surface";
import { shadowSpokeUniforms } from "../beam/spokes";
import { reachForScore } from "../readings/bind";
import type { HarbourModel } from "../model/types";

export type SeaState = 0 | 1 | 2 | 3;

/** The Koi Lagoon's ellipse the v3 sea cuts its hole for (OceanSystem.setKoiLagoon). */
export interface KoiHole { x: number; z: number; rx: number; rz: number }

/** uWbKoiHole for a lagoon: (centre x, z, 1/rx, 1/rz), all zero (disabled: 1/rx = 0) for none or a degenerate one. */
export function koiHoleUniform(lagoon: KoiHole | null | undefined, out = new THREE.Vector4()): THREE.Vector4 {
  const ok = lagoon && [lagoon.x, lagoon.z, lagoon.rx, lagoon.rz].every(Number.isFinite) && lagoon.rx > 0 && lagoon.rz > 0;
  return ok ? out.set(lagoon.x, lagoon.z, 1 / lagoon.rx, 1 / lagoon.rz) : out.set(0, 0, 0, 0);
}

export interface OceanService {
  preparationScope(tierOrLite: QualityTier | boolean): () => void;
  prepareTier?(tier: QualityTier): Promise<void> | void;
  setSeaState(state: SeaState): void;
  readonly seaState: SeaState;
  heightAt(x: number, z: number, point?: Float64Array): number;
  hullHeights(x: number, z: number, bx: number, bz: number, px: number, pz: number, out: Float64Array, cache: Float64Array | null): void;
  coastAt(x: number, z: number): number;
  dampAt(x: number, z: number): number;
  bindDynPool?(tex: THREE.Texture | null, intensity: number, bounds?: Bounds4): void;
  /**
   * Runs once every system has updated and before the draw: uploads the collars the fleet pushed this frame and lays the
   * sail reflections from its final poses. Three collects attributes ahead of onBeforeRender, so neither can wait for it.
   */
  flushPostFleet?(): void;
  bindNightGlints?(posArr: readonly THREE.Vector4[], colArr: readonly THREE.Vector4[], count: number): void;
  /**
   * The Koi Lagoon's ellipse (centre x, z; semi-axes rx, rz, m) the v3 woodblock sea discards inside (the flat printed
   * lagoon disc owns that water), or null for none. v3 seeds it from the layout's Stroll Garden hole; v2 ignores it.
   */
  setKoiLagoon?(lagoon: KoiHole | null): void;
  readonly shared: {
    uTime: THREE.IUniform<number>;
    uSea: THREE.IUniform<THREE.Vector4>;
    uSdf: THREE.IUniform<THREE.Texture>;
    uSdfBounds: THREE.IUniform<THREE.Vector4>;
    uSceneCenter: THREE.IUniform<THREE.Vector2>;
    /** 1: v2 (the retired mainland SDF fades out 470..560 m from the scene centre); 0: v3 (the archipelago SDF spans the chart). */
    uMainlandFade: THREE.IUniform<number>;
  };
}

export { MAX_NIGHT_GLINTS };

/**
 * Mirrored Heptastadion (v3 woodblock sea): the uniforms of the arch-reflection proxy, read from the layout's spanned
 * bridge. uWbArch = (a.x, a.z, unit axis x, z); uWbArchSpan = (span start, span end, bridge length, on);
 * uWbArchProf = (crown s, soffit crown y, soffit curvature, parapet crown y); uWbArchLamp = (first lamp s, lamp
 * pitch, lamp count, parapet curvature); rail = the lamps' lateral offset from the axis (m). The soffit is the span's
 * own conservative underside profile; the parapet follows the arch lamps (layout lights within 12 m of the axis over
 * the span), each lamp riding 1.2 m above it. The lamps keep their real rail offsets: each rail's lamps mirror in their
 * own vertical plane (stations shared along s), never collapsed onto the axis. No spanned bridge: all zero (off).
 */
export function archMirrorParams(layout: Pick<HarbourLayout, "bridges" | "lights">): { arch: THREE.Vector4; span: THREE.Vector4; prof: THREE.Vector4; lamp: THREE.Vector4; rail: number } {
  const arch = new THREE.Vector4(0, 0, 1, 0), span = new THREE.Vector4(0, 0, 0, 0), prof = new THREE.Vector4(0, 0, 0, 0), lamp = new THREE.Vector4(0, 1, 0, 0);
  const bridge = layout.bridges?.find((b) => b.spans.length > 0 && b.spans[0]!.underside.length >= 2);
  if (!bridge) return { arch, span, prof, lamp, rail: 0 };
  const sp = bridge.spans[0]!;
  const L = Math.hypot(bridge.b[0] - bridge.a[0], bridge.b[1] - bridge.a[1]);
  if (!(L > 1)) return { arch, span, prof, lamp, rail: 0 };
  const ux = (bridge.b[0] - bridge.a[0]) / L, uz = (bridge.b[1] - bridge.a[1]) / L;
  // the soffit: a parabola through the underside's crown and the lower of its two springings
  let crown = sp.underside[0]!;
  for (const p of sp.underside) if (p[1] > crown[1]) crown = p;
  const first = sp.underside[0]!, last = sp.underside[sp.underside.length - 1]!;
  const spring = first[1] < last[1] ? first : last;
  const half = Math.max(1, Math.abs(spring[0] - crown[0]));
  const underK = Math.max(0, (crown[1] - spring[1]) / (half * half));
  // the parapet: the arch lamps over the span (stations along s; each rail keeps its own lateral offset)
  const ss: number[] = [], ys: number[] = [], lats: number[] = [];
  for (const l of layout.lights ?? []) {
    if (l.kind !== "lamp" && l.kind !== "arch_lamp") continue;
    const px = l.position[0] - bridge.a[0], pz = l.position[2] - bridge.a[1];
    const s = px * ux + pz * uz, lat = -px * uz + pz * ux;
    if (Math.abs(lat) > 12 || s < sp.startM - 2 || s > sp.endM + 2) continue;
    ss.push(s); ys.push(l.position[1]); lats.push(Math.abs(lat));
  }
  lats.sort((a, b) => a - b);
  const rail = lats.length ? lats[lats.length >> 1]! : 0;
  const lampS = [...new Set(ss.map((s) => Math.round(s * 10) / 10))].sort((a, b) => a - b);
  let topCrown = crown[1] + 3, topK = underK * 0.4;
  if (lampS.length >= 2) {
    const yMax = Math.max(...ys), yMin = Math.min(...ys);
    const reach = Math.max(...lampS.map((s) => Math.abs(s - crown[0])), 1);
    topCrown = Math.max(yMax - 1.2, crown[1] + 0.8);
    topK = Math.max(0, (yMax - yMin) / (reach * reach));
    lamp.set(lampS[0]!, (lampS[lampS.length - 1]! - lampS[0]!) / (lampS.length - 1), lampS.length, topK);
  } else {
    lamp.set(0, 1, 0, topK);
  }
  arch.set(bridge.a[0], bridge.a[1], ux, uz);
  span.set(sp.startM, sp.endM, L, 1);
  prof.set(crown[0], crown[1], underK, topCrown);
  return { arch, span, prof, lamp, rail };
}

/**
 * The engraved PSI arc prints only for a live reading: the Pharos lit (a current stability reading, so never while
 * unknown, stale or banked), with a finite score and a real reach. Anything else: 0 (the arc is not drawn).
 */
export function psiArcOn(psi: { lit: boolean; score: number | null; reach: number; stale?: boolean } | null | undefined): 0 | 1 {
  return psi && psi.lit && psi.stale !== true && psi.score != null && Number.isFinite(psi.score) && psi.reach > 0 ? 1 : 0;
}

/**
 * The woodblock sea's honest sea-state gate: 1 only while the realized-depeg reading is current and drawn (the fleet
 * and the peg summary current, a step present, not stale, not withheld as uncertain), so the broad cream breakers (an
 * analytical swell accent) never print over an unknown or withheld sea. Pure (tests).
 */
export function seaReadingKnown(model: Pick<HarbourModel, "truth" | "readings"> | null | undefined): 0 | 1 {
  if (!model) return 0;
  const sea = model.readings.seaState;
  return model.truth.stablecoins.state === "current" && model.truth.pegSummary.state === "current"
    && sea.step != null && sea.stale !== true && sea.uncertain !== true ? 1 : 0;
}

/**
 * Yesterday's reach (m from the lantern): the PSI 24 h average on the live beam's own scale (240 + 420 ×
 * reachForScore, the same map the score's reach uses, so a steady score lies exactly on its own hairline); null
 * (the hairline hidden) while the reading is unlit, stale or not current, or the average is unknown. Pure (tests).
 */
export const PSI_REACH_M = { base: 240, span: 420 } as const;
export function psiAvgReachM(model: Pick<HarbourModel, "truth" | "readings"> | null | undefined): number | null {
  const p = model?.readings.psi;
  if (!model || !p || model.truth.stability.state !== "current" || !p.lit || p.stale || p.avg24h == null || !Number.isFinite(p.avg24h)) return null;
  return PSI_REACH_M.base + PSI_REACH_M.span * reachForScore(p.avg24h);
}

/**
 * fairways.png is baked with image row 0 at +Z (sdf-gen.ts), like the sea SDF; the runtime's v runs from minZ, so the
 * map is uploaded flipped (the SDF decoder flips its rows the same way).
 */
export const FAIRWAYS_FLIP_Y = true;

const smooth01 = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/**
 * The dawn plate's weight on the light clock (woodblock-materials moodWeights().dawn with no storm or stale share:
 * the solar ribbon already dies under a storm), mirrored here so the main-chunk ocean need not load the lazy
 * woodblock-materials module: a low sun (under LOW_SUN_TOP 0.36) before noon, less the blue hour's share.
 */
export function dawnRibbonShare(s: { night: number; sunY: number; hour: number }): number {
  const night = Math.min(1, Math.max(0, s.night));
  const blue = smooth01(0.5, 0.8, night) * (1 - smooth01(0.86, 0.94, night));
  return (1 - smooth01(0.1, 0.36, s.sunY)) * (1 - night) * (s.hour < 12 ? 1 : 0) * (1 - blue);
}
const ribbonHsl = { h: 0, s: 0, l: 0 }, roseHsl = { h: 0, s: 0, l: 0 };
/** Pale crest of the dawn ribbon: dawn's rose-pearl (DAWN_HORIZON_ROSE, S 0.38) lifted toward paper at its own hue and S. */
const DAWN_PALE_LIFT = 0.45;
/**
 * The solar reflection ribbon's deep and pale pigments for the dawn plate's weight (0: dusk's liquid gold over paperRim;
 * 1: dawn's #d8b9a8 rose-pearl). The blend walks HSL in two legs so every in-between pigment keeps the One Warm-Hue
 * rule (H >= 36°, or S <= 0.44): first it settles to S 0.40 at a hue held >= 36.5°, then turns to the rose's hue.
 */
export function solarRibbonPigments(dawn: number, deep: THREE.Color, pale: THREE.Color): void {
  const w = Math.min(1, Math.max(0, dawn));
  const rose = new THREE.Color(DAWN_HORIZON_ROSE).getHSL(roseHsl, THREE.SRGBColorSpace);
  const leg = (out: THREE.Color, from: string, toL: number) => {
    out.set(from);
    if (w <= 0) return;
    out.getHSL(ribbonHsl, THREE.SRGBColorSpace);
    const a = Math.min(1, w / 0.5), b = Math.max(0, (w - 0.5) / 0.5);
    const hA = Math.max(ribbonHsl.h, 38.0 / 360);
    const h = hA + (rose.h - hA) * b;
    const sat = b > 0 ? 0.4 + (rose.s - 0.4) * b : ribbonHsl.s + (Math.min(ribbonHsl.s, 0.4) - ribbonHsl.s) * a;
    const l = ribbonHsl.l + (toL - ribbonHsl.l) * a;
    out.setHSL(h, sat, l, THREE.SRGBColorSpace);
  };
  leg(deep, WOODBLOCK_TOKENS.seaDuskGold, rose.l);
  leg(pale, WOODBLOCK_TOKENS.paperRim, rose.l + (1 - rose.l) * DAWN_PALE_LIFT);
}

/** The fairways.png texel (column, image row) the woodblock sea samples at world (x, z), for a size² map over bounds. */
export function fairwayTexel(x: number, z: number, bounds: Bounds4, size: number): [number, number] {
  const u = (x - bounds[0]) / (bounds[2] - bounds[0]), v = (z - bounds[1]) / (bounds[3] - bounds[1]);
  const row = FAIRWAYS_FLIP_Y ? 1 - v : v;
  const clampI = (t: number) => Math.max(0, Math.min(size - 1, Math.floor(t * size)));
  return [clampI(u), clampI(row)];
}

const GRID_N = 192;
const FAR_EXTENT = 7000;

const dampOf = (coast: number) => THREE.MathUtils.smoothstep(coast, 0, 34) * 0.9 + 0.1 * THREE.MathUtils.smoothstep(coast, -2, 2);

function oceanGeometry(bounds: Bounds4): THREE.BufferGeometry {
  const cx = (bounds[0] + bounds[2]) / 2, cz = (bounds[1] + bounds[3]) / 2;
  const half = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) / 2;
  const INNER = 0.8;
  const map = (u: number) => {
    const a = Math.abs(u), s = Math.sign(u);
    return a <= INNER ? (u / INNER) * half : s * (half + ((a - INNER) / (1 - INNER)) ** 2.2 * (FAR_EXTENT - half));
  };
  const N = GRID_N, P = new Float32Array((N + 1) * (N + 1) * 3), I: number[] = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
    const k = (j * (N + 1) + i) * 3;
    P[k] = cx + map(-1 + (2 * i) / N); P[k + 1] = 0; P[k + 2] = cz + map(-1 + (2 * j) / N);
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = j * (N + 1) + i, b = a + 1, c = a + N + 1, d = c + 1;
    I.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(P, 3));
  g.setIndex(I);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, 0, cz), FAR_EXTENT * 1.5);
  return g;
}

async function loadSdf(ctx: EngineContext, url: string) {
  const img = await loadSdfImage(ctx, url);
  // the mip chain, the CPU swell and the shader's bounds all read one side length
  if (!img || img.width !== img.height) return null;
  const tex = new THREE.DataTexture(img.data, img.width, img.height, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.premultiplyAlpha = false;
  return { tex, data: img.data, coast: img.coast, size: img.width, mipmaps: img.mipmaps };
}

export class OceanSystem implements WorldSystem {
  readonly name = "ocean";
  private mesh!: THREE.Mesh;
  private staticGeo!: THREE.BufferGeometry;
  private material!: THREE.ShaderMaterial;
  private wake!: WakeField;
  private unsubQuality: (() => void) | null = null;
  private lite = false;
  private tier: QualityTier = "medium";
  private sdfTex!: THREE.DataTexture;
  private sdfData!: Uint8Array;
  private coastR!: Uint8Array;
  private coastMip2Data!: Uint8Array;
  private coastMip2Size = 1;
  private sdfSize = 1024;
  private bounds!: Bounds4;
  private bx0 = 0;
  private bz0 = 0;
  private bw = 1;
  private bh = 1;
  private scx = 0;
  private scz = 0;
  private fx: FxTextures | null = null;
  private state: SeaState = 1;
  private readonly seaU = { value: new THREE.Vector4(SEA_STATES[1].amp, SEA_STATES[1].chop, SEA_STATES[1].caps, SEA_STATES[1].bands) };
  private readonly seaGoal = new THREE.Vector4().copy(this.seaU.value);
  private time = 0;
  private lastDt = 1 / 60;
  private readonly seaTime = { value: 0 };
  private clock: MotionClock | null = null;
  private layout: HarbourLayout | null = null;
  private awaitGround = false;
  private zoneTex: THREE.DataTexture | null = null;
  private dynPoolFallback: THREE.DataTexture | null = null;
  private debugMovers: Array<{ cx: number; cz: number; r: number; w: number; ph: number; hw: number }> = [];
  private collars!: WakeCollars;
  private sprayEnabled = false;
  private inPreparation = false;
  private projectedGrid: ProjectedGrid | null = null;
  private wakeRibbons: WakeRibbons | null = null;
  private spray: SpraySystem | null = null;
  private reefAnchors: Array<[number, number, number, number]> = [];
  private lastWindDir: [number, number] = [0.8, -0.6];
  private readonly unregPrep: Array<() => void> = [];
  private readonly shoalScratch: [number, number, number] = [0, 0, 0];
  private upperTierLoad: Promise<void> | null = null;
  private disposed = false;
  private ctxRef: EngineContext | null = null;
  /** v3 archipelago: the woodblock sea (OCEAN_FRAG_WOODBLOCK) and its smeared sail reflections. */
  private woodblock = false;
  private sailReflections: SailReflectionSystem | null = null;
  private readSails: ((scene: THREE.Scene, out: SailReflectionInput[]) => SailReflectionInput[]) | null = null;
  private readonly sails: SailReflectionInput[] = [];
  private fairwaysTex: THREE.Texture | null = null;

  async init(ctx: EngineContext): Promise<void> {
    const layout = ctx.services.get("layout");
    if (!layout) throw new Error("[harbour/ocean] needs the 'layout' service");
    this.bounds = (layout.sea?.bounds as Bounds4 | undefined) ?? defaultSeaBounds(layout);
    this.bx0 = this.bounds[0]; this.bz0 = this.bounds[1];
    this.scx = (layout.bounds.min[0] + layout.bounds.max[0]) / 2; this.scz = (layout.bounds.min[2] + layout.bounds.max[2]) / 2;
    this.bw = this.bounds[2] - this.bounds[0]; this.bh = this.bounds[3] - this.bounds[1];

    this.ctxRef = ctx;
    this.sprayEnabled = extraEnabled("spray");

    const quality = ctx.services.get("quality");
    const initTier: QualityTier = quality?.tier ?? "medium";
    const needUpper = initTier !== "low";

    this.woodblock = layout.version === 3;
    const [
      { OCEAN_FRAG, OCEAN_FRAG_WOODBLOCK, OCEAN_VERT },
      { SHOALS_PIGMENTS: shoalsPigments },
      { WakeCollars },
      projMod,
      ribMod,
      sprayMod,
      sailMod,
    ] = await abortable(
      Promise.all([
        import("./ocean-material"),
        import("./shaders/surface"),
        import("./wake-collars"),
        needUpper ? import("./projected-grid") : Promise.resolve(null),
        needUpper ? import("./wake-ribbons") : Promise.resolve(null),
        needUpper && this.sprayEnabled ? import("./spray-system") : Promise.resolve(null),
        this.woodblock ? import("./sail-reflections") : Promise.resolve(null),
      ]),
      ctx.signal,
    );
    ctx.signal?.throwIfAborted();
    const fx = await acquireFxTextures(ctx);
    if (ctx.signal?.aborted) { fx.release(); ctx.signal.throwIfAborted(); }
    this.fx = fx;

    const loaded = await loadSdf(ctx, layout.sea?.sdf ?? "/harbour/sea-sdf.webp");
    if (ctx.signal?.aborted) { loaded?.tex.dispose(); this.fx.release(); this.fx = null; ctx.signal.throwIfAborted(); }
    if (loaded) {
      this.sdfTex = loaded.tex; this.sdfData = loaded.data; this.coastR = loaded.coast; this.sdfSize = loaded.size;
      if (loaded.mipmaps?.length) this.applySdfMipmaps(loaded.mipmaps);
      else this.buildSdfMipmaps();
    } else {
      console.warn("[harbour/ocean] sea SDF unavailable; building it from the layout");
      this.layout = layout;
      this.awaitGround = true;
      const n = 1024;
      const data = buildSeaSdf(seaSdfInputFromLayout(layout, this.bounds, n));
      this.sdfTex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
      this.sdfData = data;
      this.coastR = new Uint8Array(n * n);
      for (let i = 0; i < n * n; i++) this.coastR[i] = data[i * 4];
      this.sdfSize = n;
      this.buildSdfMipmaps();
    }
    this.sdfTex.magFilter = THREE.LinearFilter;
    this.sdfTex.minFilter = THREE.LinearMipmapLinearFilter;
    this.sdfTex.wrapS = this.sdfTex.wrapT = THREE.ClampToEdgeWrapping;
    this.sdfTex.flipY = false;
    this.sdfTex.needsUpdate = true;

    // P0-04 / PERF-06: cap the persistent wake field at 1024² on all tiers (High 2048² → 1024²).
    const wakeRes = Math.min(1024, THREE.MathUtils.ceilPowerOfTwo(Math.ceil(Math.max(this.bounds[2] - this.bounds[0], this.bounds[3] - this.bounds[1]) / 0.55)));
    const initWakeMode: WakeMode = initTier === "low" ? "r16f" : "rgba16f";
    this.wake = new WakeField(this.bounds, wakeRes, wakeRes, initWakeMode);

    if (projMod) this.projectedGrid = new projMod.ProjectedGrid();
    if (ribMod) this.wakeRibbons = new ribMod.WakeRibbons();

    const prep = ctx.services.get("preparation");
    const registerPrep = (entries: PreparationEntry[]) => {
      if (!prep) return;
      for (const entry of entries) this.unregPrep.push(prep.register(entry));
    };
    if (this.wakeRibbons) registerPrep(this.wakeRibbons.preparationEntries());

    const sky = ctx.services.get("sky")?.shared;
    const W = ctx.uniforms;

    const uSdf = { value: this.sdfTex };
    const uSdfBounds = { value: new THREE.Vector4(...this.bounds) };
    const uZones = { value: (this.zoneTex = buildZoneMask((layout as { seaZones?: SeaZoneLike[] }).seaZones, this.bounds)) };
    const uNoise = { value: fx.noise };
    const uSceneCenter = { value: new THREE.Vector2(this.scx, this.scz) };

    const shared = {
      uTime: this.seaTime,
      uSea: this.seaU,
      uSdf,
      uSdfBounds,
      uSceneCenter,
      uMainlandFade: { value: this.woodblock ? 0 : 1 },
    };

    const gridUniforms = this.projectedGrid?.uniforms ?? {
      uProjGridOn: { value: 0 },
      uGridBL: { value: new THREE.Vector2() },
      uGridBR: { value: new THREE.Vector2() },
      uGridTL: { value: new THREE.Vector2() },
      uGridTR: { value: new THREE.Vector2() },
      uGridWeights: { value: new THREE.Vector4(1, 1, 2500, 0) },
    };
    const ribbonUniforms = this.wakeRibbons?.uniforms ?? {
      uLiveBounds: { value: new THREE.Vector4(...this.bounds) },
      uRibbonsOn: { value: 0 },
    };

    this.reefAnchors = this.buildReefSprayAnchors(layout);
    if (sprayMod) {
      this.spray = new sprayMod.SpraySystem();
      this.spray.setReefAnchors(this.reefAnchors);
      this.spray.setEnabled(this.sprayEnabled);
      registerPrep(this.spray.preparationEntries());
    }

    this.material = new THREE.ShaderMaterial({
      vertexShader: OCEAN_VERT,
      fragmentShader: this.woodblock ? OCEAN_FRAG_WOODBLOCK : OCEAN_FRAG,
      uniforms: {
        ...shared,
        uNight: W.uNight, uHaze: W.uHaze, uCameraPos: W.uCameraPos, uSunDir: W.uSunDir, uSunColor: W.uSunColor,
        uZones,
        uWake: { value: null },
        uWakeLive: { value: null },
        uWakeBounds: { value: new THREE.Vector4(...this.bounds) },
        uWakeRgba: { value: initWakeMode === "rgba16f" ? 1 : 0 },
        ...ribbonUniforms,
        ...gridUniforms,
        uNoise,
        uFwdAz: sky?.uFwdAz ?? { value: 0 },
        uHorizonDist: sky?.uHorizonDist ?? { value: 2500 },
        uGlintDir: sky?.uGlintDir ?? { value: new THREE.Vector3(0, 0.6, -0.8) },
        uGlintCol: sky?.uGlintCol ?? { value: new THREE.Color(0, 0, 0) },
        uWeatherSea: sky?.uWeatherSea ?? { value: new THREE.Vector4(0.4, 0.3, 0.8, -0.6) },
        ...getBeamUniforms(ctx),
        ...cloudShadowUniforms,
        ...sunShadowUniforms,
        uDebug: { value: 0 },
        uGust: ensureGustService(ctx).uniform,
        uPoolTex: getHarbourMaterials(ctx).pool.uPoolTex, uPoolBounds: getHarbourMaterials(ctx).pool.uPoolBounds,
        uDynPoolTex: { value: (this.dynPoolFallback = Object.assign(new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1), { needsUpdate: true })) },
        uDynPool: { value: new THREE.Vector4(0, 0, 0, 0) },
        uDynPoolBounds: { value: new THREE.Vector4(...this.bounds) },
        uNightGlintPos: { value: Array.from({ length: MAX_NIGHT_GLINTS }, () => new THREE.Vector4()) },
        uNightGlintCol: { value: Array.from({ length: MAX_NIGHT_GLINTS }, () => new THREE.Vector4()) },
        uNightGlintCount: { value: 0 },
        uWindowGlow: W.uWindowGlow,
        ...lampWaveUniforms,
        uLampFar: getHarbourMaterials(ctx).pool.uLampFar,
        uPrecip: W.uPrecip,
        uSceneRadius: { value: Math.hypot(layout.bounds.max[0] - layout.bounds.min[0], layout.bounds.max[2] - layout.bounds.min[2]) / 2 },
      },
      transparent: true,
      depthWrite: true,
      depthTest: true,
      blending: THREE.NoBlending,
      fog: false,
    });
    this.material.uniforms.uWake.value = this.wake.texture;
    this.material.uniforms.uWakeLive.value = this.wake.live;
    if (this.woodblock) {
      this.material.userData.wbMrt = true;
      Object.assign(this.material.uniforms, this.woodblockUniforms(layout, shoalsPigments, sky));
      if (layout.sea?.fairways) this.loadFairways(ctx, layout.sea.fairways);
      if (sailMod) {
        this.sailReflections = new sailMod.SailReflectionSystem(sailMod.MAX_SAIL_REFLECTIONS, this.seaTime);
        this.sailReflections.bindSea(this.material.uniforms);
        this.readSails = sailMod.readSceneFleetSails;
        ctx.scene.add(this.sailReflections.mesh);
      }
    }
    this.material.customProgramCacheKey = this.woodblock ? () => `hb_ocean_wb_${Number(this.lite)}` : () => `hb_ocean_${Number(this.lite)}`;
    this.material.onBeforeCompile = (shader) => {
      if (this.lite) shader.defines = { ...shader.defines, HB_LITE: "" };
    };

    this.collars = new WakeCollars({
      ...shared,
      uCameraPos: W.uCameraPos,
      uNoise,
      uSunDir: W.uSunDir,
      uSunColor: W.uSunColor,
      uAmbient: W.uAmbient,
      uNight: W.uNight,
    });

    this.staticGeo = oceanGeometry(this.bounds);
    this.mesh = new THREE.Mesh(this.staticGeo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    this.mesh.name = "ocean";

    const rebindWakeTextures = () => {
      this.material.uniforms.uWake.value = this.wake.texture;
      this.material.uniforms.uWakeRgba.value = this.wake.wakeMode === "rgba16f" ? 1 : 0;
      this.material.uniforms.uWakeLive.value = this.wakeRibbons?.active ? this.wakeRibbons.texture : this.wake.live;
    };

    const needsUpper = () => !this.projectedGrid || !this.wakeRibbons || (this.sprayEnabled && !this.spray);
    const applyQuality = (tier: QualityTier, allowResize = false) => {
      const high = tier === "high";
      const low = tier === "low";
      this.tier = tier;
      if (this.lite !== low) this.material.needsUpdate = true;
      this.lite = low;
      this.sailReflections?.setLite(low);
      this.collars.setActive(high);

      if (this.projectedGrid) {
        this.projectedGrid.setTier(tier);
        const gridGeo = this.projectedGrid.geometryFor(tier);
        this.mesh.geometry = gridGeo ?? this.staticGeo;
      } else {
        this.mesh.geometry = this.staticGeo;
        this.material.uniforms.uProjGridOn.value = 0;
      }

      this.wakeRibbons?.setTier(tier);
      // a ribbon resize frees its old target even when the wake's own mode holds, so rebind before setMode can return early
      rebindWakeTextures();
      const wantWakeMode: WakeMode = low ? "r16f" : "rgba16f";
      if (allowResize && ctx.renderer) {
        this.wake.setMode(ctx.renderer, wantWakeMode, wakeRes, rebindWakeTextures);
      }

      this.spray?.setTier(tier);
      if (!low && needsUpper()) {
        void this.ensureTierModules(registerPrep).then(() => {
          if (!this.disposed && this.tier !== "low") applyQuality(this.tier);
        }).catch((error: unknown) => {
          if (!this.disposed && !ctx.signal?.aborted) console.warn("[harbour/ocean] tier modules unavailable", error);
        });
      }
    };
    applyQuality(initTier);
    if (quality) this.unsubQuality = quality.onChange((q) => applyQuality(q.tier, true));

    // The fleet queues live ribbons after update. Draw them only for the main colour pass.
    this.mesh.onBeforeRender = (renderer, _scene, camera) => {
      const target = renderer.getRenderTarget();
      if (this.inPreparation || !this.wakeRibbons?.active || !ctx.rig?.target || camera !== ctx.camera ||
          (target !== ctx.composer?.inputBuffer && (!this.woodblock || target !== ctx.services.get("post")?.woodblock?.mrt.target))) return;
      this.wakeRibbons.render(renderer, ctx.rig.target.x, ctx.rig.target.z, ctx.rig.distance, this.lastDt, this.clock ? this.clock.live : 1);
      this.material.uniforms.uWakeLive.value = this.wakeRibbons.texture;
    };

    ctx.scene.add(this.mesh, this.collars.mesh);
    if (this.spray) ctx.scene.add(this.spray.mesh);

    if (import.meta.env.DEV) {
      const q = sceneParams(location.search);
      const dbg = q.get("debugWake");
      if (dbg) {
        this.material.uniforms.uDebug.value = dbg === "2" ? 2 : dbg === "view" ? 1 : 0;
        this.seedDebugMovers(layout);
      }
      if (q.has("debugSea")) this.material.uniforms.uDebug.value = Number(q.get("debugSea"));
      if (q.has("sea")) { this.setSeaState(Number(q.get("sea")) as SeaState); this.seaPinned = true; }
    }
    this.seaU.value.copy(this.seaGoal);

    const getState = () => this.state;
    const heightAt = (x: number, z: number, point?: Float64Array): number => {
      const coast = this.evalShoalAt(x, z, this.shoalScratch);
      const [sx, sz, shoal] = this.shoalScratch;
      const amp = this.seaU.value.x * dampOf(coast) * (1 + 0.24 * shoal);
      return point ? pointSwell(sx, sz, this.time, amp, point) : waveHeight(sx, sz, this.time, amp);
    };

    const svc: OceanService = {
      preparationScope: (tierOrLite) => {
        const targetLite = typeof tierOrLite === "boolean" ? tierOrLite : tierOrLite === "low";
        const previous = this.lite;
        const prevPrep = this.inPreparation;
        this.lite = targetLite;
        this.inPreparation = true;
        return () => { this.lite = previous; this.inPreparation = prevPrep; };
      },
      prepareTier: (tier) => {
        return tier !== "low" && needsUpper() ? this.ensureTierModules(registerPrep) : undefined;
      },
      flushPostFleet: () => { this.flushPostFleet(ctx); },
      setSeaState: (s) => this.setSeaState(s),
      get seaState() { return getState(); },
      heightAt,
      hullHeights: (x, z, bx, bz, px, pz, out, cache) => {
        // The cached phase offsets hold in open water. Each coastal sample bends independently.
        if (this.coastAt(x, z) >= 56 &&
            this.coastAt(x + bx, z + bz) >= 56 && this.coastAt(x - bx, z - bz) >= 56 &&
            this.coastAt(x + px, z + pz) >= 56 && this.coastAt(x - px, z - pz) >= 56) {
          hullSwell(x, z, bx, bz, px, pz, this.time, this.seaU.value.x, out, cache);
          return;
        }
        out[0] = heightAt(x, z);
        out[1] = heightAt(x + bx, z + bz);
        out[2] = heightAt(x - bx, z - bz);
        out[3] = heightAt(x + px, z + pz);
        out[4] = heightAt(x - px, z - pz);
      },
      coastAt: (x, z) => this.coastAt(x, z),
      dampAt: (x, z) => dampOf(this.coastAt(x, z)),
      bindDynPool: (tex, intensity, bounds) => {
        this.material.uniforms.uDynPoolTex.value = tex ?? this.dynPoolFallback;
        (this.material.uniforms.uDynPool.value as THREE.Vector4).x = tex ? intensity : 0;
        if (bounds) (this.material.uniforms.uDynPoolBounds.value as THREE.Vector4).set(bounds[0], bounds[1], bounds[2], bounds[3]);
      },
      bindNightGlints: (posArr, colArr, count) => {
        const n = Math.min(MAX_NIGHT_GLINTS, Math.max(0, Math.floor(count)));
        const dstPos = this.material.uniforms.uNightGlintPos.value as THREE.Vector4[];
        const dstCol = this.material.uniforms.uNightGlintCol.value as THREE.Vector4[];
        for (let i = 0; i < n; i++) {
          dstPos[i].copy(posArr[i]);
          dstCol[i].copy(colArr[i]);
        }
        this.material.uniforms.uNightGlintCount.value = n;
      },
      setKoiLagoon: (lagoon) => this.setKoiLagoon(lagoon),
      shared,
    };

    const wakeSvc: WakeService = {
      clear: (renderer) => {
        this.wake.clear(renderer);
        this.wakeRibbons?.clear(renderer);
      },
      preparationEntries: () => this.wake.preparationEntries(),
      stamp: (x, z, vx, vz, hw, str, hl, seed, ringScale) => this.wake.stamp(x, z, vx, vz, hw, str, hl, seed, ringScale),
      get texture() { return wakeFieldRef.texture; },
      get live() { return wakeFieldRef.live; },
      bounds: this.wake.bounds,
    };
    const wakeFieldRef = this.wake;

    const getRibbons = () => this.wakeRibbons;
    const ribbonSvc: WakeRibbonService = {
      get active() { return Boolean(getRibbons()?.active); },
      pushMoving: (id, x, z, vx, vz, hw, hl, str, fx0, fz0) => {
        getRibbons()?.pushMoving(id, x, z, vx, vz, hw, hl, str, fx0, fz0);
      },
    };

    const getSpray = () => this.spray;
    const sampleSprayWaterY = (x: number, z: number) => svc.heightAt(x, z);
    const spraySvc: SprayService = {
      get storm() { return getSpray(); },
      get enabled() { return Boolean(getSpray()?.enabled); },
      get activeCount() { return getSpray()?.activeCount ?? 0; },
      get maxParticles() { return getSpray()?.maxParticles ?? 0; },
      beginFrame: () => { getSpray()?.beginFrame(); },
      pushBow: (x, z, vx, vz, bowLen, speed, impact, focusX, focusZ) => {
        getSpray()?.pushBow(x, z, vx, vz, bowLen, speed, impact, focusX, focusZ);
      },
      pushOar: (x, z, vx, vz, beam, camDist, oarPhase) => {
        getSpray()?.pushOar(x, z, vx, vz, beam, camDist, oarPhase);
      },
      setReefAnchors: (points) => {
        getSpray()?.setReefAnchors(points);
      },
      flush: () => {
        const spray = getSpray();
        if (!spray || this.lite || !this.sprayEnabled) return;
        // Runs right before composer.render() after FleetSystem queued bow/oar emitters, so Three.js
        // render-list collection and GPU buffer upload see current frame visibility, count, and wave-relative heights.
        spray.step(
          this.lastDt,
          this.time,
          this.seaU.value.x,
          this.lastWindDir[0],
          this.lastWindDir[1],
          ctx.uniforms.uSunColor.value,
          ctx.uniforms.uAmbient.value,
          ctx.uniforms.uNight.value,
          this.clock ? this.clock.live : 1,
          sampleSprayWaterY,
        );
      },
    };

    ctx.services.set("ocean", svc);
    ctx.services.set("wake", wakeSvc);
    ctx.services.set("wakeCollars", this.collars satisfies WakeCollarService);
    ctx.services.set("wakeRibbons", ribbonSvc);
    ctx.services.set("spray", spraySvc);
  }

  /**
   * v3 woodblock sea uniforms: altitude, exposure, aizuri-e, fairways, PSI arc, contour/ink pigments, Shoals shelf,
   * the dusk gold ribbons, the painted horizon's depression (the sea's storm mist and gold path run to the card) and
   * the mirrored Heptastadion's proxy.
   */
  private woodblockUniforms(layout: HarbourLayout, shoals: typeof SHOALS_PIGMENTS, sky?: SkyShared): Record<string, THREE.IUniform> {
    const polygon = layout.zones?.shoals?.polygon as Array<[number, number]> | undefined;
    let cx = -235, cz = -180, r = 44;
    if (polygon && polygon.length >= 3) {
      cx = polygon.reduce((a, p) => a + p[0], 0) / polygon.length;
      cz = polygon.reduce((a, p) => a + p[1], 0) / polygon.length;
      r = Math.max(...polygon.map((p) => Math.hypot(p[0] - cx, p[1] - cz)));
    }
    const arch = archMirrorParams(layout);
    return {
      uAtlasMix: woodblockGlobals.uAtlasMix,
      uWbExposure: woodblockGlobals.uWbExposure,
      uAizuriSat: woodblockGlobals.uAizuriSat,
      // P1-14 / P1-15 / P1-07: the night ladder's reference (one reflection cap, the crests' night cap), the tier's
      // decorative detail (High-only claws and refraction, uniform gating) and the dome's horizon pigment (One Horizon)
      uWbLadderRef: woodblockGlobals.uWbLadderRef,
      uWbDetail: woodblockGlobals.uWbDetail,
      uWbHorizonHaze: woodblockGlobals.uWbHorizonHaze,
      // the rig's zoom distance (m): the storm crests' claws only print zoomed in past the Heart (updateWoodblock)
      uWbRigDist: { value: 1e4 },
      uFairwaysOn: { value: 0 },
      uFairways: { value: (this.fairwaysTex = Object.assign(new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1), { needsUpdate: true })) },
      uPsiOn: { value: 0 },
      uPsiSector: { value: new THREE.Vector2(0, Math.PI * 2) },
      uWbShoals: { value: new THREE.Vector4(cx, cz, r, polygon ? 0 : 1) },
      uWbContourCream: { value: new THREE.Color(WOODBLOCK_MOODS.noon.contourCream) },
      uWbContourJade: { value: new THREE.Color(WOODBLOCK_TOKENS.seaJadeDay) },
      uWbInk: { value: new THREE.Color(WOODBLOCK_TOKENS.inkKeyline) },
      // the Shoals: pale sea-glass reef (A) and the warm sunlit ivory crescent sandbar (B)
      uWbShelfA: { value: new THREE.Color(shoals.seaGlass) },
      uWbShelfB: { value: new THREE.Color(shoals.sandbar) },
      uWbGoldDeep: { value: new THREE.Color(WOODBLOCK_TOKENS.seaDuskGold) },
      uWbGoldPale: { value: new THREE.Color(WOODBLOCK_TOKENS.paperRim) },
      // the solar reflection ribbon's deep pigment (dusk gold … dawn rose-pearl, updateWoodblock); the PSI arc keeps uWbGoldDeep
      uWbRibbonDeep: { value: new THREE.Color(WOODBLOCK_TOKENS.seaDuskGold) },
      uHorizonDepr: sky?.uHorizonDepr ?? { value: 0.05 },
      uWbArch: { value: arch.arch },
      uWbArchSpan: { value: arch.span },
      uWbArchProf: { value: arch.prof },
      uWbArchLamp: { value: arch.lamp },
      uWbArchRail: { value: arch.rail },
      // the Koi Lagoon's hole (setKoiLagoon): seeded from the Stroll Garden's hole, the same ellipse the lagoon disc uses
      uWbKoiHole: { value: koiHoleUniform(lagoonFrom(layout.islands?.find((i) => i.id === "stroll-garden")?.land[0]?.holes?.[0] ?? [])) },
      // v3 Scope 2 (updateWoodblock): the strike's mirror, the sea-state reading's honesty, yesterday's reach, the
      // recovery bow's feet, and the Alexandrian shadow spokes the beam bakes (module uniforms: shared by reference)
      uLightning: { value: 0 },
      uWbFlashAz: { value: 0 },
      uWbSeaKnown: { value: 0 },
      uPsiAvgR: { value: new THREE.Vector2(0, 0) },
      uWbBow: { value: new THREE.Vector4(0, 0, -1, 18) },
      uWbBowK: { value: new THREE.Vector2(0, 0) },
      uSpokes: shadowSpokeUniforms.uSpokes,
      uSpokesOn: shadowSpokeUniforms.uSpokesOn,
    };
  }

  /** The v3 sea's Koi Lagoon hole (see OceanService.setKoiLagoon); a no-op on v2, whose sea has no such uniform. */
  setKoiLagoon(lagoon: KoiHole | null): void {
    const u = this.material?.uniforms.uWbKoiHole as THREE.IUniform<THREE.Vector4> | undefined;
    if (u) koiHoleUniform(lagoon, u.value);
  }

  /** Static undirected fairway map (R: distance to the axis, B: strength): optional, the sea is whole without it. */
  private loadFairways(ctx: EngineContext, url: string): void {
    if (!ctx.assets?.texture) return;
    void ctx.assets.texture(url, false).then((tex) => {
      if (this.disposed) return;
      tex.colorSpace = THREE.NoColorSpace;
      tex.flipY = FAIRWAYS_FLIP_Y;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.needsUpdate = true;
      this.fairwaysTex?.dispose();
      this.fairwaysTex = null;
      this.material.uniforms.uFairways.value = tex;
      this.material.uniforms.uFairwaysOn.value = 1;
    }, (error: unknown) => {
      if (!ctx.signal?.aborted) console.warn("[harbour/ocean] fairways map unavailable; the sea carries on without raked lanes", error);
    });
  }

  setSeaState(s: SeaState): void {
    const st = Math.max(0, Math.min(3, Math.round(s))) as SeaState;
    this.state = st;
    const p = SEA_STATES[st];
    this.seaGoal.set(p.amp, p.chop, p.caps, p.bands);
  }

  private async ensureTierModules(registerPrep: (entries: PreparationEntry[]) => void): Promise<void> {
    if (this.disposed) return;
    const sig = this.ctxRef?.signal;
    if (!this.upperTierLoad) {
      this.upperTierLoad = (async () => {
        const [projMod, ribMod, sprayMod] = await abortable(
          Promise.all([
            this.projectedGrid ? Promise.resolve(null) : import("./projected-grid"),
            this.wakeRibbons ? Promise.resolve(null) : import("./wake-ribbons"),
            !this.spray && this.sprayEnabled ? import("./spray-system") : Promise.resolve(null),
          ]),
          sig,
        );
        if (this.disposed) return;
        if (projMod && !this.projectedGrid) {
          this.projectedGrid = new projMod.ProjectedGrid();
          Object.assign(this.material.uniforms, this.projectedGrid.uniforms);
        }
        if (ribMod && !this.wakeRibbons) {
          this.wakeRibbons = new ribMod.WakeRibbons();
          Object.assign(this.material.uniforms, this.wakeRibbons.uniforms);
          // Rebind reflections onto the newly installed WakeRibbons uniforms (Low->High promotion).
          this.sailReflections?.bindSea(this.material.uniforms);
          registerPrep(this.wakeRibbons.preparationEntries());
        }
        if (sprayMod && !this.spray) {
          this.spray = new sprayMod.SpraySystem();
          this.spray.setTier(this.tier);
          this.spray.setReefAnchors(this.reefAnchors);
          this.spray.setEnabled(this.sprayEnabled);
          this.ctxRef?.scene.add(this.spray.mesh);
          registerPrep(this.spray.preparationEntries());
        }
      })();
    }
    try { await this.upperTierLoad; }
    finally { this.upperTierLoad = null; }
  }

  /**
   * Builds the full RGBA8 mipmap chain on CPU and assigns it directly to `this.sdfTex.mipmaps`
   * (`generateMipmaps = false`) so the GPU `textureLod(uSdf, ..., 2.0)` and CPU buoyancy `evalShoalAt`
   * read the exact same quantized RGBA8 mip-2 bytes across all WebGL2 drivers (Vulkan, Metal, D3D11).
   */
  private buildSdfMipmaps(): void {
    this.applySdfMipmaps(buildSdfMipChain(this.sdfData, this.sdfSize, this.sdfSize));
  }

  /** Bind one exact chain to the GPU texture and CPU buoyancy (never a driver-generated mip chain). */
  private applySdfMipmaps(mipmaps: readonly SdfMipLevel[]): void {
    this.sdfTex.mipmaps = mipmaps as unknown as THREE.DataTexture["mipmaps"];
    this.sdfTex.generateMipmaps = false;
    const mip2 = mipmaps[Math.min(2, mipmaps.length - 1)]!;
    this.coastMip2Size = mip2.width;
    this.coastMip2Data = mip2.data;
  }

  private sampleCoastLinear(u: number, v: number): number {
    const n = this.sdfSize;
    const sx = Math.max(0, Math.min(n - 1, Math.max(0, Math.min(1, u)) * n - 0.5));
    const sz = Math.max(0, Math.min(n - 1, Math.max(0, Math.min(1, v)) * n - 0.5));
    const x0 = Math.floor(sx), z0 = Math.floor(sz);
    const x1 = Math.min(n - 1, x0 + 1), z1 = Math.min(n - 1, z0 + 1);
    const tx = sx - x0, tz = sz - z0;
    const r0 = z0 * n, r1 = z1 * n;
    const top = this.coastR[r0 + x0] + (this.coastR[r0 + x1] - this.coastR[r0 + x0]) * tx;
    const bot = this.coastR[r1 + x0] + (this.coastR[r1 + x1] - this.coastR[r1 + x0]) * tx;
    return (top + (bot - top) * tz) / 255;
  }

  private sampleDepthLinear(u: number, v: number): number {
    const n = this.sdfSize;
    const sx = Math.max(0, Math.min(n - 1, Math.max(0, Math.min(1, u)) * n - 0.5));
    const sz = Math.max(0, Math.min(n - 1, Math.max(0, Math.min(1, v)) * n - 0.5));
    const x0 = Math.floor(sx), z0 = Math.floor(sz);
    const x1 = Math.min(n - 1, x0 + 1), z1 = Math.min(n - 1, z0 + 1);
    const tx = sx - x0, tz = sz - z0;
    const d = this.sdfData;
    const r0 = z0 * n, r1 = z1 * n;
    const g00 = d[(r0 + x0) * 4 + 1], g10 = d[(r0 + x1) * 4 + 1];
    const g01 = d[(r1 + x0) * 4 + 1], g11 = d[(r1 + x1) * 4 + 1];
    const top = g00 + (g10 - g00) * tx;
    const bot = g01 + (g11 - g01) * tx;
    return (top + (bot - top) * tz) / 255;
  }

  private sampleCoastMip2(u: number, v: number): number {
    const m = this.coastMip2Size;
    const sx = Math.max(0, Math.min(m - 1, Math.max(0, Math.min(1, u)) * m - 0.5));
    const sz = Math.max(0, Math.min(m - 1, Math.max(0, Math.min(1, v)) * m - 0.5));
    const x0 = Math.floor(sx), z0 = Math.floor(sz);
    const x1 = Math.min(m - 1, x0 + 1), z1 = Math.min(m - 1, z0 + 1);
    const tx = sx - x0, tz = sz - z0;
    const mip = this.coastMip2Data;
    const r0 = z0 * m, r1 = z1 * m;
    const v00 = mip[(r0 + x0) << 2], v10 = mip[(r0 + x1) << 2];
    const v01 = mip[(r1 + x0) << 2], v11 = mip[(r1 + x1) << 2];
    const top = v00 + (v10 - v00) * tx;
    const bot = v01 + (v11 - v01) * tx;
    return (top + (bot - top) * tz) / 255;
  }

  private coastAt(x: number, z: number): number {
    const u = (x - this.bx0) / this.bw, v = (z - this.bz0) / this.bh;
    if (u < 0 || u > 1 || v < 0 || v > 1) return 200;
    const k = this.woodblock ? 0 : sdfMainlandFade(x, z, this.scx, this.scz);
    const r = this.sampleCoastLinear(u, v);
    return (r + (1 - r) * k - 0.5) * SDF_COAST_RANGE;
  }

  private evalShoalAt(x: number, z: number, out: [number, number, number]): number {
    const coast = this.coastAt(x, z);
    if (coast < 56) {
      const u = (x - this.bx0) / this.bw, v = (z - this.bz0) / this.bh;
      const k = this.woodblock ? 0 : sdfMainlandFade(x, z, this.scx, this.scz);
      const g = this.sampleDepthLinear(u, v);
      const depth = (k > 0 ? g + (1 - g) * k : g) * 40;
      const eS = 0.004;
      const gx = this.sampleCoastMip2(u + eS, v) - this.sampleCoastMip2(u - eS, v);
      const gz = this.sampleCoastMip2(u, v + eS) - this.sampleCoastMip2(u, v - eS);
      const gl = Math.hypot(gx, gz);
      const gFade = THREE.MathUtils.smoothstep(gl, 0.002, 0.008);
      const snx = gl > 1e-4 ? (gx / gl) * gFade : 0;
      const snz = gl > 1e-4 ? (gz / gl) * gFade : 0;
      shoalCoordsCpu(x, z, depth, coast, snx, snz, out);
    } else {
      out[0] = x; out[1] = z; out[2] = 0;
    }
    return coast;
  }

  private seedDebugMovers(layout: HarbourLayout): void {
    const bay = layout.island?.bay as Array<[number, number]> | undefined;
    let cx = 0, cz = 0;
    if (Array.isArray(bay) && bay.length) { for (const p of bay) { cx += p[0]; cz += p[1]; } cx /= bay.length; cz /= bay.length; }
    this.debugMovers = [
      { cx, cz, r: 60, w: 0.05, ph: 0, hw: 2.2 },
      { cx: cx + 30, cz: cz - 40, r: 35, w: -0.09, ph: 2, hw: 1.4 },
      { cx: cx - 40, cz: cz + 20, r: 80, w: 0.035, ph: 4, hw: 3.0 },
      { cx: cx + 10, cz: cz + 50, r: 0, w: 0, ph: 0, hw: 2.0 },
    ];
  }

  private rebuildFromGround(ground: HeightField): void {
    if (!this.layout) return;
    const n = this.sdfSize;
    const input = seaSdfInputFromLayout(this.layout, this.bounds, n);
    const data = buildSeaSdf(input, landMaskFromHeights(input, ground, this.layout.deckY ?? 1.2));
    const tex = this.sdfTex as THREE.DataTexture;
    tex.image.data = data;
    this.sdfData = data;
    for (let i = 0; i < n * n; i++) this.coastR[i] = data[i * 4];
    this.buildSdfMipmaps();
    tex.needsUpdate = true;
  }

  private buildReefSprayAnchors(layout: HarbourLayout): Array<[number, number, number, number]> {
    const lines: Array<{ pts: Array<[number, number]>; closed: boolean }> = [];
    const isl = layout.island;
    if (isl?.breakwater?.length) lines.push({ pts: isl.breakwater as Array<[number, number]>, closed: false });
    const shoals = layout.zones?.shoals?.polygon as Array<[number, number]> | undefined;
    if (shoals?.length) lines.push({ pts: shoals, closed: true });
    const out: Array<[number, number, number, number]> = [];
    const STEP = 10;
    for (const { pts, closed } of lines) {
      const segs = closed ? pts.length : pts.length - 1;
      for (let i = 0; i < segs; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[(i + 1) % pts.length];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 1e-3) continue;
        const nx = -(bz - az) / len, nz = (bx - ax) / len;
        for (let s = 0; s < len; s += STEP) {
          const x = ax + (bx - ax) * (s / len), z = az + (bz - az) * (s / len);
          const cp = this.coastAt(x + nx * 6, z + nz * 6), cm = this.coastAt(x - nx * 6, z - nz * 6);
          const sgn = cp >= cm ? 1 : -1;
          if (Math.max(cp, cm) < 1.5) continue;
          out.push([x + nx * sgn * 1.5, z + nz * sgn * 1.5, nx * sgn, nz * sgn]);
        }
      }
    }
    return out;
  }

  update(frame: FrameState, ctx: EngineContext): void {
    this.lastDt = frame.delta;
    this.collars.beginFrame();
    this.wakeRibbons?.beginFrame();
    this.spray?.beginFrame();

    if (this.awaitGround) {
      const ground = ctx.services.get("ground");
      if (ground?.heights) {
        this.awaitGround = false;
        this.rebuildFromGround(ground);
      }
    }

    this.clock ??= new MotionClock(ensureMotionService(ctx));
    this.time = this.seaTime.value = this.clock.step(frame.delta);
    ensureGustService(ctx).tick(ctx, frame);
    this.seaU.value.lerp(this.seaGoal, 1 - Math.exp(-frame.delta * 0.4));
    runupUniforms.uRunup.value.set(this.seaU.value.x, this.time);

    const ws = this.material.uniforms.uWeatherSea.value as THREE.Vector4;
    let wdx = ws.z, wdz = ws.w;
    const wl = Math.hypot(wdx, wdz);
    if (wl > 1e-4) { wdx /= wl; wdz /= wl; this.wake.lee.set(wdx, wdz); }
    else { wdx = 0.8; wdz = -0.6; }
    this.lastWindDir[0] = wdx;
    this.lastWindDir[1] = wdz;

    this.wake.storm = THREE.MathUtils.smoothstep(this.seaU.value.x, 0.3, 0.85);

    // Update camera-centered Projected Grid corners for this frame
    if (this.projectedGrid && !this.lite && ctx.camera && ctx.rig?.target) {
      const horizonDist = (this.material.uniforms.uHorizonDist.value as number) || 2500;
      this.projectedGrid.update(ctx.camera, ctx.rig.target, horizonDist);
    }

    for (let i = 0; i < this.debugMovers.length; i++) {
      const m = this.debugMovers[i]!;
      const a = m.ph + this.time * m.w;
      const x = m.cx + Math.cos(a) * m.r, z = m.cz + Math.sin(a) * m.r;
      const vx = -Math.sin(a) * m.r * m.w, vz = Math.cos(a) * m.r * m.w;
      this.wake.stamp(x, z, vx, vz, m.hw, 1, undefined, m.ph);
      const spd = Math.hypot(vx, vz);
      if (spd > 0.25 && ctx.rig?.target) {
        this.wakeRibbons?.pushMoving(10000 + i, x, z, vx, vz, m.hw, m.hw * 3.1, 1, ctx.rig.target.x, ctx.rig.target.z);
      }
      const fx = spd > 1e-3 ? vx / spd : 0, fz = spd > 1e-3 ? vz / spd : 1;
      this.collars.push(x, z, fx, fz, m.hw * 6.2, m.hw * 2, spd, m.r > 50 ? 1 : 0, this.time * 3.1416 + m.ph * 2.1);
    }

    const sc = this.material.uniforms.uSceneCenter.value as THREE.Vector2, sr = this.material.uniforms.uSceneRadius.value as number;
    updateAerial(sc.x, sc.y, sr * 0.62, sr * 1.2, ctx.uniforms.uNight.value);
    this.wake.update(ctx.renderer, frame.delta);
    const u = this.material.uniforms;
    u.uWake.value = this.wake.texture;
    u.uWakeRgba.value = this.wake.wakeMode === "rgba16f" ? 1 : 0;
    if (!this.wakeRibbons?.active) u.uWakeLive.value = this.wake.live;
    if (this.woodblock) this.updateWoodblock(ctx);
  }

  private updateWoodblock(ctx: EngineContext): void {
    const u = this.material.uniforms, night = ctx.uniforms.uNight.value;
    (u.uWbContourCream.value as THREE.Color).set(WOODBLOCK_MOODS.noon.contourCream).lerp(this.nightCream.set(WOODBLOCK_MOODS.night.contourCream), night);
    // the engraved PSI arc follows the live reading every frame (unknown, stale, banked: off; recovered: back on)
    u.uPsiOn.value = psiArcOn(ctx.services.get("readings")?.psi);
    u.uWbRigDist.value = ctx.rig?.distance ?? 1e4;
    // the strike's mirror (never under reduced motion), the honest sea-state gate (a dev ?sea= pin counts as drawn),
    // yesterday's reach and the recovery bow's feet
    const wx = ctx.services.get("weather"), model = ctx.services.get("model");
    u.uLightning.value = ensureMotionService(ctx).reduced ? 0 : ctx.uniforms.uLightning.value;
    u.uWbFlashAz.value = wx?.flash.azimuth ?? 0;
    u.uWbSeaKnown.value = this.seaPinned ? 1 : seaReadingKnown(model);
    const avgR = psiAvgReachM(model);
    (u.uPsiAvgR.value as THREE.Vector2).set(avgR ?? 0, avgR == null ? 0 : 1);
    const bow = wx?.bow;
    if (bow && bow.k > 0.003) {
      (u.uWbBow.value as THREE.Vector4).set(bow.dir.x, bow.dir.y, bow.dir.z, bow.radius);
      (u.uWbBowK.value as THREE.Vector2).set(bow.k, bow.silver);
    } else (u.uWbBowK.value as THREE.Vector2).set(0, 0);
    // dawn's rose-pearl solar ribbon vs dusk's liquid gold, by the dawn plate's weight on the one light clock
    const dawn = dawnRibbonShare(this.readLight(ctx));
    if (dawn !== this.ribbonDawn) {
      this.ribbonDawn = dawn;
      solarRibbonPigments(dawn, u.uWbRibbonDeep.value as THREE.Color, u.uWbGoldPale.value as THREE.Color);
    }
  }

  /** After FleetSystem has posed frame N's hulls and the rig has moved the camera (OceanService.flushPostFleet). */
  private flushPostFleet(ctx: EngineContext): void {
    if (this.disposed) return;
    this.collars.flush();
    if (this.sailReflections && this.readSails && ctx.camera) {
      const night = ctx.uniforms.uNight.value;
      // the mirrored cloth warms on the same solar dusk as the stone and the sea's gold ribbons
      const dusk = this.sailReflections.solarDusk(this.readLight(ctx));
      this.sailReflections.update(this.readSails(ctx.scene, this.sails), ctx.camera.position, night, dusk);
    }
  }

  private readonly light = { night: 0, sunY: 0, hour: 12 };
  /** The one light clock (night share, sun height, light hour), rewritten in place. */
  private readLight(ctx: EngineContext): Readonly<{ night: number; sunY: number; hour: number }> {
    const l = this.light;
    l.night = ctx.uniforms.uNight.value; l.sunY = ctx.uniforms.uSunDir.value.y; l.hour = ctx.timeOfDay?.hour ?? 12;
    return l;
  }

  private readonly nightCream = new THREE.Color();
  /** Dev ?sea= pins the sea state: the woodblock sea treats it as a drawn reading. */
  private seaPinned = false;
  private ribbonDawn = 0;

  dispose(ctx: EngineContext): void {
    this.disposed = true;
    this.unsubQuality?.();
    this.unsubQuality = null;
    for (const unreg of this.unregPrep) unreg();
    this.unregPrep.length = 0;
    this.wakeRibbons?.dispose();
    this.wakeRibbons = null;
    if (this.sailReflections) {
      ctx.scene.remove(this.sailReflections.mesh);
      this.sailReflections.dispose();
      this.sailReflections = null;
    }
    this.fairwaysTex?.dispose();
    this.fairwaysTex = null;
    if (this.spray) {
      ctx.scene.remove(this.spray.mesh);
      this.spray.dispose();
      this.spray = null;
    }
    if (this.collars) {
      ctx.scene.remove(this.collars.mesh);
      this.collars.dispose();
    }
    if (this.mesh) {
      this.mesh.onBeforeRender = () => {};
      ctx.scene.remove(this.mesh);
    }
    this.staticGeo?.dispose();
    this.projectedGrid?.dispose();
    this.projectedGrid = null;
    this.material?.dispose();
    this.wake?.dispose();
    this.sdfTex?.dispose();
    this.zoneTex?.dispose();
    this.dynPoolFallback?.dispose();
    this.dynPoolFallback = null;
    this.fx?.release();
    this.fx = null;
    runupUniforms.uRunup.value.set(0, 0);
    ctx.services.delete("ocean");
    ctx.services.delete("wake");
    ctx.services.delete("wakeCollars");
    ctx.services.delete("wakeRibbons");
    ctx.services.delete("spray");
  }
}
