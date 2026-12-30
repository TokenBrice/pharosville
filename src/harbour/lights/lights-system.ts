import { patch } from "../engine/shader-patch";
import * as THREE from "three";
import { ensureMotionService, MotionClock } from "../ui/services";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { GroundService } from "../world/ground";
import { getHarbourMaterials } from "../world/materials";
import { getLightsStore, type LightRecord, type LightsStore } from "./lights-service";
import type { QualitySettings } from "../engine/quality";
import { BEAM_LIGHT_GLSL, beamLightUniforms } from "../beam/beam-light-glsl";
import { getBeamUniforms } from "../beam/uniforms";
import { LAMP_WAVE_GLSL, LAMP_WAVE_SPREAD, lampGlow, lampWaveUniforms, setLampWave } from "./lamp-wave";
import { FullscreenPass } from "../ocean/gpu-bake";
import { COPY_FRAG } from "../engine/shaders/copy";
import { defaultSeaBounds, type Bounds4 } from "../ocean/sea-sdf";
import { DynPool, dynPoolBoundsFor, GLINT_CANDIDATE_STRIDE, MAX_NIGHT_GLINTS } from "./dyn-pool";
import type { DynPoolService } from "../engine/services";
import type { OceanService } from "../ocean/ocean-system";
import { WB_DECOR_RUNG, WB_FINISHED_BEACON, woodblockGlobals } from "../world/shaders/woodblock";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { KindlingSweep, kindlingLive } from "./kindling";
import { heliographFrom, heliographPlots, heliographStore } from "./heliograph";
import type { HarbourModel } from "../model/types";

const MAX_POINT = 16;
/** v3 layout kinds that take their KindSpec honey (#ffbe5c) over the layout's colour: the arch and garden lanterns. */
const V3_HONEY_KINDS: ReadonlySet<string> = new Set(["lamp", "arch_lamp"]);
/** The woodblock surfaces' "no arch pool" texture (woodblockGlobals' default), restored on dispose. */
const ARCH_POOL_NONE = woodblockGlobals.uWbArchPool.value;
const POOL_RES = 2048;

interface NightGlintKindSpec { prom: number; reach: number; gain: number }
/** P1-14 (v3 only, glintReachFor): every decorative lamp's night glint reaches at least this far over the water (m). */
/** P3-05 the lamp wave's tower bracket (around the Pharos foot): rMin clears the battered tier-1 corner (half 12 → r 17),
 * hTop the lantern gallery (+88.2), so the whole tower ranks top-down inside TOWER_BAND before the town. */
export const PHAROS_WAVE = { rMin: 20, hTop: 92 } as const;
export const GLINT_REACH_M = 85;
const GLINT_SPECS: Record<string, NightGlintKindSpec> = {
  harbourlight: { prom: 2.6, reach: 110, gain: 1.65 },
  pierhead: { prom: 2.2, reach: 90, gain: 1.35 },
  brazier: { prom: 2.1, reach: 95, gain: 1.25 },
  lamp: { prom: 1.3, reach: GLINT_REACH_M, gain: 0.95 },
  arch_lamp: { prom: 1.3, reach: GLINT_REACH_M, gain: 0.95 },   // v2 only: v3 hands them to wbArchMirror
  outer_lantern: { prom: 1.6, reach: GLINT_REACH_M, gain: 0.95 },
  signal: { prom: 1.4, reach: 60, gain: 1.05 },
};
const DEFAULT_GLINT_SPEC: NightGlintKindSpec = { prom: 1.0, reach: GLINT_REACH_M, gain: 0.78 };
const glintSpecFor = (kind: string): NightGlintKindSpec => GLINT_SPECS[kind] ?? DEFAULT_GLINT_SPEC;
/** The legacy (v2) glint reaches the P1-14 GLINT_REACH_M floor replaced on v3 only: lamps 65 m, any other kind 52 m. */
export const LEGACY_GLINT_REACH = { lamp: 65, other: 52 } as const;

/** A kind's night-glint reach (m): v3 keeps every decorative lamp at >= GLINT_REACH_M, v2 its legacy reach. */
export function glintReachFor(kind: string, version: number | undefined): number {
  const { reach } = glintSpecFor(kind);
  if (version === 3 || reach !== GLINT_REACH_M) return reach;
  return kind === "lamp" || kind === "arch_lamp" ? LEGACY_GLINT_REACH.lamp : LEGACY_GLINT_REACH.other;
}

/**
 * P1-14 Atlas glint reservation: once the camera climbs past `atlasMix` (Atlas Night), `high` / `medium` of the tier's
 * 16 / 8 night glint slots are held for the outer ports' lamps (an outer lantern, or any lamp `outerM` m or more from
 * the Pharos: the chain-harbour pierheads), so the outer coves are never starved by the Heart's lamps. Slots the outer
 * lamps do not fill return to the general pick.
 */
export const GLINT_ATLAS_RESERVE = { atlasMix: 0.35, high: 4, medium: 2, outerM: 340 } as const;

/**
 * The v3 sea's woodblock night-glint fold (ocean/shaders/surface.ts mirrors it): the summed glint light L prints as
 * min(L / (1 + L), ceiling) × (0.015 + 0.2 × ribbon) × window glow, scene-linear (× the exposure on screen).
 */
export const OCEAN_GLINT_FOLD = { ceiling: 0.55, gain: 0.215 } as const;

/**
 * P1-14: the largest luminance a glint's colour may carry so its finished reflection stays on the water-reflection rung
 * (<= 0.18 B) through the sea's fold at this exposure (Infinity when the fold's own ceiling already holds it). The fold is
 * concave, so a capped luminance bounds every channel mix (Jensen).
 */
export function glintLumaCap(exposure: number, beacon: number = WB_FINISHED_BEACON): number {
  const f = NIGHT_LUMINANCE_LADDER.waterReflection * beacon / (OCEAN_GLINT_FOLD.gain * Math.max(exposure, 1e-3));
  return f >= OCEAN_GLINT_FOLD.ceiling ? Infinity : f / (1 - f);
}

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

/**
 * P1-12 Law 4 (v3 woodblock press only), ratio-only: every cap is a ratio of the finished beacon B (WB_FINISHED_BEACON),
 * printed × uWbLadderRef (= B). Pass A prints a lamp's glass housing on DECOR_HOUSING_CAP (0.21 B, hb_wb_emissive,
 * clamped after the haze). Pass B's bead (every non-analytical kind: the Stroll Garden's stone lanterns, pierheads,
 * harbour lights, braziers, the waterfront lamps) is MAX-blended over it (harbour-light-beads: THREE.MaxEquation), so the
 * two never add: the bead is NOT split below the housing (the old 0.04 bead under 0.11 glass printed nothing). Its wick
 * core (<= 3 px) prints ON DECOR_WICK_CAP (0.28 B, under the 0.32 B windows, clearly over its 0.21 B glass); its two
 * bokashi rings (0.5×, 0.22× the core) replace lamp bloom and print only off the glass. A beam passing over a dim lamp
 * lifts it by at most DECOR_BEAM_LIFT, never past its rung. A light's fade (setIntensity: a hover lantern, the outer
 * ports' stale-data fog) scales the bead AFTER the rung limiter (the iK attribute), so a saturated lamp still dims. A
 * lamp's footprint stays under DECOR_LANTERN_CAP (0.235 B). A decorative pillar or glint on the water peaks at
 * DECOR_REFLECTION_CAP (0.18 B); an outer-port lantern's bead at DECOR_OUTER_CAP (0.18 B). Analytical lights (the storm
 * signal's lanterns, the keeper's vigil) never take it.
 */
export const DECOR_LANTERN_CAP = WB_DECOR_RUNG.finished;
export const DECOR_HOUSING_CAP = WB_DECOR_RUNG.housing;
export const DECOR_WICK_CAP = WB_DECOR_RUNG.wick;
export const DECOR_REFLECTION_CAP = WB_DECOR_RUNG.reflection;
export const DECOR_OUTER_CAP = WB_DECOR_RUNG.outer;
export const DECOR_BEAM_LIFT = 0.25;
/** The wick core's largest diameter on screen (CSS px at the render DPR): a tight hot point, never a bulb. */
export const WICK_CORE_PX = 3;
/** The bead's two bokashi halo rings: [radius, share of the core] (the bead quad's r units; the core sits inside 0.36). */
export const BEAD_RINGS: readonly [readonly [number, number], readonly [number, number]] = [[0.65, 0.5], [1.05, 0.22]];
/**
 * P1-13 the outer-port constellation at Atlas pitch: a bead on a rung under the wick core (the outer-port lanterns) never
 * shrinks under this core diameter (CSS px), so its 28 corner lamps stay 2-3 px points instead of sub-pixel specks.
 */
export const OUTER_CORE_PX = 2.5;
/**
 * The bead core's edge half-width in fwidth(r) units (fwidth over-reads up to √2 on a diagonal): at most 0.5 px, so a
 * 2.5 px core keeps a full-coverage plateau of >= 0.75 px radius and the pixel nearest the lamp (<= 0.71 px away)
 * always prints the whole rung.
 */
export const BEAD_CORE_AA = 0.35;
/** Seconds a pooled light's fade must hold still before its baked pool is re-projected at the new level. */
export const POOL_SETTLE_S = 0.75;

/**
 * v3: the Heptastadion's hanging arch lamps, named explicitly (layout kind "arch_lamp", P1-13; the old `lamp` above
 * 18 m heuristic also caught elevated outer-port and Acropolis lamps). Their single water reflection is the sea's
 * wbArchMirror, so they throw no night glint, no pillar and no pool into the shared (sea-sampled) pool texture: their
 * pools bake into the woodblock surfaces' own arch pool instead (coffers and deck keep their warm light).
 */
export function isArchLamp(version: number | undefined, kind: string): boolean {
  return version === 3 && kind === "arch_lamp";
}

/**
 * CPU twin of the sprite's v3 decorative gain (lhDecorGain): a peak display luminance `peak` prints at most on `cap` (a
 * ratio of B) × the ladder reference (uWbLadderRef = B); the beam lifts a dim lamp by up to DECOR_BEAM_LIFT, never past it.
 */
export function decorativeSpriteGain(peak: number, beam = 0, cap: number = DECOR_WICK_CAP, ladderRef: number = WB_FINISHED_BEACON): number {
  return Math.min(cap * ladderRef / Math.max(peak, 1e-4), 1 + DECOR_BEAM_LIFT * Math.min(1, Math.max(0, beam)));
}

/** Finished peak of a v3 decorative bead: the lamp's own `peak` through the rung limiter, then its fade `k` (iK). */
export function decorativeBeadPeak(peak: number, k = 1, beam = 0, cap: number = DECOR_WICK_CAP, ladderRef: number = WB_FINISHED_BEACON): number {
  return peak * decorativeSpriteGain(peak, beam, cap, ladderRef) * Math.min(1, Math.max(0, k));
}

/**
 * The per-light iAna attribute: 1 = analytical; otherwise minus the bead's rung (a ratio of B: the wick core, or a
 * kind's own KindSpec.rung such as the outer-port lantern's), read back by lhDecor / lhRung.
 */
export function beadAttr(analytic: boolean, rung: number | undefined): number {
  return analytic ? 1 : -(rung ?? DECOR_WICK_CAP);
}

/**
 * All tiers keep sixteen shader slots (changing `visible` changes NUM_POINT_LIGHTS and recompiles
 * every lit program). By day and beyond the tier's promotion budget the lights sit at
 * intensity 0 (uniform colour 0). Patch three's point-light loop to skip those (a uniform branch) and to
 * skip RE_Direct when the light is out of range (directLight.visible). Both contributed exactly zero.
 * Applied at module scope, before any program compiles (the chunk is resolved at compile time); idempotent
 * under HMR re-evaluation.
 */
const POINT_LOOP = /(pointLight = pointLights\[ i \];)([\s\S]*?)(RE_Direct\( directLight, [^;]*\);)(\s*\}\s*#pragma unroll_loop_end)/;
const POINT_SKIP = "if ( pointLight.color != vec3( 0.0 ) ) {";
{
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  if (!chunk.includes(POINT_SKIP)) {
    THREE.ShaderChunk.lights_fragment_begin = patch(chunk, POINT_LOOP, `$1\n\t\t${POINT_SKIP}$2if ( directLight.visible ) $3\n\t\t}$4`, { id: "lights.dark-point-loop" });
  }
}

const GLSL_HASH = /* glsl */ `
float lhHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float lhNoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(lhHash(i), lhHash(i + vec2(1, 0)), u.x), mix(lhHash(i + vec2(0, 1)), lhHash(i + vec2(1, 1)), u.x), u.y); }
`;

/**
 * Light glow per kind from the shared clock: windows follow uWindowGlow; lamps come on a little earlier.
 * Each decorative light sees the clock through the lamplighting wave (lamp-wave.ts): later the further from the Pharos.
 * An analytical light (iAna = 1, KindSpec.analytic: the storm signal's lanterns, the keeper's vigil) sees the clock
 * itself (D11): its state shows at once, never held back by the lamp round or the arrival beat.
 */
const GLSL_GLOW = /* glsl */ `
uniform float uWindowGlow;
${LAMP_WAVE_GLSL}
float lhGlowAt(float kind, vec3 pos, float analytic) {
  float g = analytic > 0.5 ? uWindowGlow : hbLampGlow(uWindowGlow, hbLampRank(pos, hbLampJitter(pos.xz)));
  return kind < 0.0 ? g : smoothstep(0.02, 0.55, g);
}
`;

/**
 * Law 4 (v3): uWbDecor = 1 on the woodblock press. lhDecor marks a decorative (non-analytical) light; lhDecorGain scales
 * its colour so the peak display luminance (× the woodblock exposure) sits under `cap` (its pass's finished share),
 * with DECOR_BEAM_LIFT of headroom inside it for the beam passing over (decorativeSpriteGain mirrors it).
 */
const GLSL_DECOR = /* glsl */ `
uniform float uWbDecor, uWbExposure, uWbLadderRef;
float lhDecor(float analytic) { return uWbDecor > 0.5 && analytic < 0.5 ? 1.0 : 0.0; }
// a decorative light's bead rung (iAna = -rung; 0 on legacy buffers reads as the wick core)
float lhRung(float analytic) { return analytic < -0.001 ? -analytic : ${DECOR_WICK_CAP.toFixed(4)}; }
float lhDecorGain(vec3 c, float beamK, float cap) {
  float peak = dot(c, vec3(0.2126, 0.7152, 0.0722)) * uWbExposure;
  return min(cap * uWbLadderRef / max(peak, 1e-4), 1.0 + ${DECOR_BEAM_LIFT.toFixed(2)} * clamp(beamK, 0.0, 1.0));
}
`;

/** Peak of a pillar's ripple (across × along × shimmer) that the v3 decorative gain is measured against. */
const PILLAR_PEAK = 1.9;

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
  private glintBudget = MAX_NIGHT_GLINTS;
  /** P1-14: glint slots held for the outer ports at Atlas altitude (GLINT_ATLAS_RESERVE by tier). */
  private glintReserve: number = GLINT_ATLAS_RESERVE.high;
  private readonly glintScore = new Float64Array(MAX_NIGHT_GLINTS);
  private readonly glintIdx = new Int32Array(MAX_NIGHT_GLINTS);
  private readonly glintPos = Array.from({ length: MAX_NIGHT_GLINTS }, () => new THREE.Vector4());
  private readonly glintCol = Array.from({ length: MAX_NIGHT_GLINTS }, () => new THREE.Vector4());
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
    heliographStore.plots = heliographPlots((layout as { civic?: Array<{ kind: string; position: number[] }> } | undefined)?.civic);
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
      vertexShader: /* glsl */ `
        uniform vec4 uBounds, uArchBounds;
        uniform float uArchPass;
        attribute vec3 iPos; attribute vec4 iCol; attribute vec4 iPar; attribute float iArch;
        varying vec2 vQ; varying vec3 vC; varying float vH; varying float vMount; varying float vR;
        void main() {
          float R = iPar.z;
          vR = R;
          vQ = position.xy * 2.0 * R;
          vC = iCol.rgb * abs(iPar.w);
          vH = iPos.y; vMount = max(abs(iPar.y), 0.5);
          vec2 w = iPos.xz + position.xy * 2.0 * R;
          vec4 B = uArchPass > 0.5 ? uArchBounds : uBounds;
          vec2 uv = (w - B.xy) * B.zw;
          bool pass = (iArch > 0.5) == (uArchPass > 0.5);
          gl_Position = R > 0.0 && iCol.a > 0.5 && pass ? vec4(uv * 2.0 - 1.0, 0.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vQ; varying vec3 vC; varying float vH; varying float vMount; varying float vR;
        void main() {
          float r2 = dot(vQ, vQ);
          float h2 = vMount * vMount;
          float f = pow(h2 / (r2 + h2), 1.5) * (1.0 - smoothstep(0.55 * vR, vR, sqrt(r2)));
          // P1-13: a zero-intensity corner writes no height (MAX-blended alpha), so an elevated lamp's quad corner never
          // lifts a lower lantern's pool.a height gate
          gl_FragColor = vec4(vC * f, f > 0.001 ? vH : 0.0);
        }`,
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
      vertexShader: /* glsl */ `
        ${GLSL_GLOW}
        ${BEAM_LIGHT_GLSL}
        ${GLSL_DECOR}
        uniform float uPx, uWbBeadPass;
        attribute vec3 iPos; attribute vec4 iCol; attribute vec4 iPar; attribute float iAna; attribute float iK;
        varying vec2 vQ; varying vec3 vC; varying float vHalo; varying float vBead; varying float vCore;
        void main() {
          vQ = position.xy * 2.0;
          vec4 mv = viewMatrix * vec4(iPos, 1.0);
          float d = -mv.z;
          float size = max(iPar.x, d * uPx * 2.4) * 2.0;
          float k = iPar.x / size;                 // shrink brightness as the min-pixel clamp grows it
          // at overview distance the min-pixel clamp and the halo made a string of pearls along every quay (bloom
          // grew it further): far lamps keep a small point, a faint halo and a little less light
          float far = smoothstep(560.0, 1000.0, d);
          size = max(iPar.x, d * uPx * mix(2.4, 1.3, far)) * 2.0;
          vHalo = mix(0.10, 0.03, far);
          // P1-12 the wick core: r units are half the sprite size (m); never wider than ${WICK_CORE_PX} px across
          vCore = min(0.36, ${(WICK_CORE_PX / 2).toFixed(1)} * 2.0 * max(d * uPx, 1e-5) / max(size, 1e-5));
          // P1-13 an outer-port bead (a rung under the wick core) keeps a ${OUTER_CORE_PX} px core out to Atlas pitch
          if (lhDecor(iAna) > 0.5 && lhRung(iAna) < ${(DECOR_WICK_CAP - 0.005).toFixed(4)}) vCore = max(vCore, ${(OUTER_CORE_PX / 2).toFixed(3)} * 2.0 * max(d * uPx, 1e-5) / max(size, 1e-5));
          // toward the eye along the view ray (never along view z): an off-axis wick stays centred on its own glass
          mv.xyz += normalize(-mv.xyz) * 0.6;
          mv.xy += position.xy * size * 3.0;
          vC = iCol.rgb * iCol.a * lhGlowAt(iPar.y, iPos, iAna) * (0.35 + 0.65 * k) * (1.0 - 0.5 * far);
          // the quay lamps answer the beam as it passes over them (05-P1)
          float beamK = dot(hbBeamLight(iPos, vec3(0.0, 1.0, 0.0)), vec3(0.3333));
          vBead = lhDecor(iAna);
          // the rung limiter reads the lamp's own colour; its fade (iK) lands after it, so a saturated lamp still dims
          if (vBead > 0.5) vC *= lhDecorGain(vC / max(iK, 1e-3), beamK, lhRung(iAna));
          else vC *= 1.0 + 0.8 * beamK;
          bool other = uWbDecor > 0.5 && (vBead > 0.5) != (uWbBeadPass > 0.5);
          gl_Position = iPar.x > 0.0 && iCol.a > 0.0 && !other ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vQ; varying vec3 vC; varying float vHalo; varying float vBead; varying float vCore;
        void main() {
          float r2 = dot(vQ, vQ) * 9.0;
          // uniform control flow: the bead's derivative before any branch
          float r = sqrt(r2), aa = fwidth(r) + 1e-3;
          if (vBead > 0.5) {
            // v3 (P1-12): a crisp wick core (<= ${WICK_CORE_PX} px) on the lamp's full rung and two flat bokashi rings (no gaussian
            // airbrush, no lamp bloom); MAX-blended over its own glass, so only the core rises above the housing
            float core = 1.0 - smoothstep(vCore - aa * ${BEAD_CORE_AA.toFixed(2)}, vCore + aa * ${BEAD_CORE_AA.toFixed(2)}, r);
            float halo = vHalo * 10.0;   // 1 near … 0.3 far: only the rings collapse with distance
            float ring1 = (1.0 - smoothstep(${BEAD_RINGS[0][0].toFixed(2)} - aa, ${BEAD_RINGS[0][0].toFixed(2)} + aa, r)) * ${BEAD_RINGS[0][1].toFixed(2)} * halo;
            float ring2 = (1.0 - smoothstep(${BEAD_RINGS[1][0].toFixed(2)} - aa, ${BEAD_RINGS[1][0].toFixed(2)} + aa, r)) * ${BEAD_RINGS[1][1].toFixed(2)} * halo;
            gl_FragColor = vec4(vC * max(core, max(ring1, ring2)), 0.0);   // MAX blend: alpha 0 keeps the target's alpha
            return;
          }
          float core = exp(-r2 * 6.0);
          float halo = exp(-r2 * 1.1) * vHalo;
          gl_FragColor = vec4(vC * (core + halo), 1.0);
        }`,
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
      vertexShader: /* glsl */ `
        ${GLSL_GLOW}
        ${GLSL_DECOR}
        uniform float uPillarCloseFade;
        attribute vec3 iPos; attribute vec4 iCol; attribute vec4 iPar; attribute float iWet; attribute float iAna; attribute float iK;
        varying vec2 vQ; varying vec3 vC; varying vec2 vW; varying vec2 vL;
        void main() {
          vec2 toCam = normalize(cameraPosition.xz - iPos.xz);
          vec2 side = vec2(-toCam.y, toCam.x);
          float h = max(iPos.y, 1.0);
          float len = 3.5 + h * 1.5;                  // short: a pillar, not a laser down the bay
          float wid = 0.9 + max(iPar.x, 0.4) * 1.6;
          float t = position.y + 0.5;                 // 0 under the light … 1 toward the camera
          vec2 p = iPos.xz + side * position.x * wid * (1.0 + t * 0.6) + toCam * (iWet + (t - 0.04) * len);
          vQ = vec2(position.x * 2.0, t); vW = p;
          vL = vec2(position.x * wid, t * len + iPos.x * 0.37 + iPos.z * 0.61);   // pillar frame (m), per-light phase
          // fade with distance (the overview keeps a hint); on High retire close flat quads (< 560 m) in favour of DynPool and glints
          float camD = distance(cameraPosition, iPos);
          float closeFade = mix(1.0, smoothstep(360.0, 560.0, camD), uPillarCloseFade);
          vC = iCol.rgb * lhGlowAt(iPar.y, iPos, iAna) * 0.85 * mix(1.0, 0.3, smoothstep(220.0, 900.0, camD)) * closeFade * (iPar.x < 0.4 ? 0.5 : 1.0);
          // v3: a decorative lamp's ripple stays on its reflection share of the finished decorative rung
          // (on the lamp's own colour: its fade, iK, lands after the limiter)
          if (lhDecor(iAna) > 0.5) vC *= lhDecorGain(vC / max(iK, 1e-3) * ${PILLAR_PEAK.toFixed(1)}, 0.0, ${DECOR_REFLECTION_CAP.toFixed(4)});
          bool show = iCol.a > 0.0 && iPar.w < 0.0 && closeFade > 0.001;
          gl_Position = show ? projectionMatrix * viewMatrix * vec4(p.x, 1.1, p.y, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);   // above the swell crests
        }`,
      fragmentShader: /* glsl */ `
        ${GLSL_HASH}
        uniform float uTime; uniform sampler2D uGround; uniform vec4 uGroundB; uniform float uHasGround;
        varying vec2 vQ; varying vec3 vC; varying vec2 vW; varying vec2 vL;
        void main() {
          if (uHasGround > 0.5) {
            vec2 guv = vec2((vW.x - uGroundB.x) * uGroundB.z, (uGroundB.y - vW.y) * uGroundB.w);
            if (texture2D(uGround, guv).r > 0.15) discard;
          }
          // ripple bands run across the streak: fine along it, broad across it
          float n = lhNoise(vec2(vL.x * 0.9, vL.y * 1.3 - uTime * 0.9));
          float n2 = lhNoise(vec2(vL.x * 2.1 + 7.0, vL.y * 0.55 + uTime * 0.35));
          float across = exp(-vQ.x * vQ.x * 3.2);
          float along = pow(max(1.0 - vQ.y, 0.0), 0.9) * smoothstep(0.0, 0.06, vQ.y);
          float shimmer = smoothstep(0.35, 0.85, n * 0.7 + n2 * 0.45);
          gl_FragColor = vec4(vC * across * along * (0.3 + 1.6 * shimmer), 1.0);
        }`,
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
    this.glintBudget = settings.tier === "high" ? 16 : settings.tier === "medium" ? 8 : 0;
    this.glintReserve = settings.tier === "high" ? GLINT_ATLAS_RESERVE.high : settings.tier === "medium" ? GLINT_ATLAS_RESERVE.medium : 0;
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
    this.pickNightGlints(ctx, g, farScale, ocean);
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

  /**
   * Select up to `glintBudget` (16 High / 8 Med / none on Low) prominent waterfront, pierhead, brazier and riding lights
   * near open water for broken ink reflections in the ocean shader. P1-14: past GLINT_ATLAS_RESERVE.atlasMix, the first
   * `glintReserve` slots (4 High / 2 Med) go to the outer ports' lamps; (v3) every glint reaches >= GLINT_REACH_M and
   * carries at most glintLumaCap() luminance, so its finished reflection stays on the 0.18 B water rung.
   * Strictly allocation-free.
   */
  private pickNightGlints(ctx: EngineContext, g: number, farScale: number, ocean: OceanService | undefined): void {
    const dynCount = this.dynPool.glintCount;
    const dynData = this.dynPool.glintData;
    const want = Math.min(this.glintBudget, MAX_NIGHT_GLINTS);
    if (!ocean?.bindNightGlints || g <= 0.02 || want <= 0) {
      this.dynPool.clearGlints();
      ocean?.bindNightGlints?.(this.glintPos, this.glintCol, 0);
      return;
    }
    const focus = ctx.rig.target;
    const camPos = ctx.camera.position;
    const L = this.store.lights;
    const w = this.store.wave;
    const bestI = this.glintIdx;
    // P1-14: the outer ports' reserved slots first ([0, nOuter)), then the general pick ([nOuter, want))
    const reserve = woodblockGlobals.uAtlasMix.value > GLINT_ATLAS_RESERVE.atlasMix ? Math.min(want, this.glintReserve) : 0;
    let nOuter = 0;
    if (reserve > 0) {
      for (let i = 0; i < L.length; i++) {
        if (!this.isOuterGlint(L[i])) continue;
        const score = this.glintScoreOf(i, g, focus, camPos);
        if (score >= 0) nOuter = this.insertGlint(score, i, 0, nOuter, reserve);
      }
    }
    let n = 0;
    const room = want - nOuter;
    for (let i = 0; i < L.length; i++) {
      if (nOuter > 0 && this.isOuterGlint(L[i]) && this.reserved(i, nOuter)) continue;
      const score = this.glintScoreOf(i, g, focus, camPos);
      if (score >= 0) n = this.insertGlint(score, i, nOuter, n, room);
    }
    for (let ci = 0; ci < dynCount; ci++) {
      const o = ci * GLINT_CANDIDATE_STRIDE;
      const gx = dynData[o], gy = dynData[o + 1], gz = dynData[o + 2];
      const gr = dynData[o + 4], gg = dynData[o + 5], gb = dynData[o + 6], prom = dynData[o + 7];
      const lum = gr * 0.2126 + gg * 0.7152 + gb * 0.0722;
      if (gy <= 0.1 || gy > 45 || lum <= 0.01) continue;
      const dfx = gx - focus.x, dfy = gy - focus.y, dfz = gz - focus.z;
      const dcx = gx - camPos.x, dcy = gy - camPos.y, dcz = gz - camPos.z;
      const d2 = (dfx * dfx + dfy * dfy + dfz * dfz) * 0.75 + (dcx * dcx + dcy * dcy + dcz * dcz) * 0.25;
      const score = (d2 + 100) / (prom * prom * (0.3 + 0.7 * Math.min(1.5, lum)));
      n = this.insertGlint(score, -(ci + 1), nOuter, n, room);
    }
    n += nOuter;
    // v3: the reflection rung (0.18 B) through the sea's fold at today's exposure
    const lumCap = this.version === 3 ? glintLumaCap(woodblockGlobals.uWbExposure.value, woodblockGlobals.uWbLadderRef.value) : Infinity;
    for (let k = 0; k < n; k++) {
      const idx = bestI[k];
      if (idx < 0) {
        const o = (-idx - 1) * GLINT_CANDIDATE_STRIDE;
        this.glintPos[k].set(dynData[o], dynData[o + 1], dynData[o + 2], this.version === 3 ? Math.max(dynData[o + 3], GLINT_REACH_M) : dynData[o + 3]);
        this.glintCol[k].set(dynData[o + 4], dynData[o + 5], dynData[o + 6], dynData[o + 7]);
      } else {
        const l = L[idx];
        const { prom, gain } = glintSpecFor(l.kind);
        const reach = glintReachFor(l.kind, this.version);
        const rawGlow = l.spec.analytic ? g : lampGlow(g, this.store.rankAt(l.position), w.spread);
        const glow = THREE.MathUtils.smoothstep(rawGlow, 0.02, 0.55) * l.k;
        const scale = glow * gain * (l.spec.analytic ? 1 : farScale);
        this.glintPos[k].set(l.position.x, l.position.y, l.position.z, reach);
        this.glintCol[k].set(l.color.r * scale, l.color.g * scale, l.color.b * scale, prom);
      }
      const c = this.glintCol[k];
      const lum = c.x * 0.2126 + c.y * 0.7152 + c.z * 0.0722;
      if (lum > lumCap) { const s = lumCap / lum; c.x *= s; c.y *= s; c.z *= s; }
    }
    this.dynPool.clearGlints();
    ocean.bindNightGlints(this.glintPos, this.glintCol, n);
  }

  /** P1-14: an outer port's lamp for the Atlas reservation (an outer lantern, or a lamp far out from the Pharos). */
  private isOuterGlint(l: LightRecord): boolean {
    if (l.kind === "outer_lantern") return true;
    const w = this.store.wave;
    return Math.hypot(l.position.x - w.x, l.position.z - w.z) >= GLINT_ATLAS_RESERVE.outerM;
  }

  private reserved(i: number, nOuter: number): boolean {
    for (let k = 0; k < nOuter; k++) if (this.glintIdx[k] === i) return true;
    return false;
  }

  /** A store light's glint score (lower = more prominent), or -1 when it throws no night glint. */
  private glintScoreOf(i: number, g: number, focus: THREE.Vector3, camPos: THREE.Vector3): number {
    const l = this.store.lights[i];
    if (!l.alive || !l.on || l.k <= 0.01) return -1;
    const kind = l.kind;
    if (kind === "window" || kind === "hearth") return -1;
    if (l.position.y <= 0.2 || l.position.y > 45) return -1;
    // v3: the arch lamps' one water reflection is the sea's wbArchMirror (no second grid of glint ovals under it)
    if (isArchLamp(this.version, kind)) return -1;
    if (this.ground && kind !== "brazier" && kind !== "harbourlight" && kind !== "pierhead" && this.nearWater[i] !== 2) return -1;
    const rawGlow = l.spec.analytic ? g : lampGlow(g, this.store.rankAt(l.position), this.store.wave.spread);
    const glow = THREE.MathUtils.smoothstep(rawGlow, 0.02, 0.55) * l.k;
    if (glow <= 0.01) return -1;
    const { prom } = glintSpecFor(kind);
    const d2 = l.position.distanceToSquared(focus) * 0.75 + l.position.distanceToSquared(camPos) * 0.25;
    return (d2 + 100) / (prom * prom * (0.3 + 0.7 * glow));
  }

  /** Insert (score, idx) into the ascending top-`cap` list held at [base, base + n) of the glint arrays; returns n. */
  private insertGlint(score: number, idx: number, base: number, n: number, cap: number): number {
    const S = this.glintScore, I = this.glintIdx;
    if (cap <= 0 || (n === cap && score >= S[base + n - 1])) return n;
    let j = n < cap ? n++ : n - 1;
    while (j > 0 && S[base + j - 1] > score) { S[base + j] = S[base + j - 1]; I[base + j] = I[base + j - 1]; j--; }
    S[base + j] = score; I[base + j] = idx;
    return n;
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
    ocean?.bindNightGlints?.(this.glintPos, this.glintCol, 0);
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
