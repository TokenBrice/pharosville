import * as THREE from "three";
import { fleetPreparation, type PreparedFleet } from "./preparation";
import type { PreparedPlan } from "../sim/plan-paths";
import { isPointOccluded, occlusionSources } from "../ui/pick-visibility";
import { Mastheads } from "./mastheads";
import { BootFailure, isAbort } from "../engine/failure";
import type { EngineContext, FrameState, PreparationEntry, WorldSystem } from "../engine/types";
import type { PreparedPrograms } from "../engine/prepare";
import type { HarbourLayout, HullClass, Pier } from "../layout/types";
import { isTokenizedFund, type Boat, type HarbourModel } from "../model/types";
import type { OceanService } from "../ocean/ocean-system";
import { hullSwellCache, pointSwellCache, WAVES } from "../ocean/waves";
import type { HarbourSim } from "../sim/sim";
import { EV_REJOIN, EV_TO_SHOALS, EV_TOW, MAX_TUGS, PH_ANCHORED, PH_APPROACHING, PH_CASTING_OFF, PH_DOCKED, PH_MOORED, PH_SAILING } from "../sim/sim";
import { getHarbourMaterials } from "../world/materials";
import { EmblemAtlas, type EmblemCoin } from "./emblems";
import { createFleetMaterials, FLEET_DATA_TEXELS, type FleetUniforms } from "./fleet-material";
import { loadKitFull, loadKitLod, loadWreckKit, type GeometryCapacity, type HullVariant, type Kit, type LoadedFullHull, type WreckItem } from "./hull-kit";
import { buildWreath, composeCove, CoveService, EpitaphBoards, freshDeath, PATINA_FRESH, PERCH_ITEMS, topVertex, WRECK_TINT, wreckPatina, type CoveDead, type CoveMark, type CovePiece, type CoveSlot } from "./wreck-cove";
import { daysSinceDeath } from "../model/obituary";
import { HoverLantern } from "./hover-lantern";
import { bollardFor, MooringLines } from "./mooring-lines";
import { RidingLights, WOODBLOCK_NAV_CAP, WOODBLOCK_NAV_LAMPS, WOODBLOCK_NAV_SELECTED_CAP } from "./riding-lights";
import { ATLAS_PENNANT_GLYPH, atlasGlyphK, atlasGlyphPeak, atlasGlyphScale, GlyphSpacing } from "./atlas-glyph";
import { FLEET_PAINT_TEXELS, STENCIL_NAV, STENCIL_PAR } from "./shaders/pose";
import { hullProportions } from "./proportions";
import { woodblockAtlasMix, woodblockGlobals } from "../world/shaders/woodblock";
import { ALARM_SCARLET_BAND, isAlarmScarlet, NIGHT_LUMINANCE_LADDER, PEG_CLOTH_PALETTE } from "../world/woodblock-palette";
import { Fenders } from "./fenders";
import { FLAG_BURGEE, FLAG_COURTESY, FLAG_DISTRESS, FLAG_HOUSE, FLAG_RESERVE, FLAG_STREAMER, HouseFlags } from "./house-flags";
import { inkPaint, lensEvidence, lensInk, type ChartLens } from "./chart-lens";
import { bridgeDistance, cortegeDip, courtesyFlying, distressFlying, HALF_MAST, PLIMSOLL_DRAFT_M, plimsollDraft, plimsollLiftCap, reefTarget, SALUTE_DIP, SALUTE_SEC, yardBrace, type DeckPlan } from "./shipcraft";
import { bridgeGeoms } from "../sim/bridges";
import { custodyItinerary, RouteLine, type Itinerary } from "./route-line";
import { chainSlug } from "../identity/pier-marks";
import { MastSignals } from "./storm-cones-mast";
import { Bunting } from "./bunting";
import { coastDistance } from "../sim/obstacles";
import type { QualityTier } from "../engine/quality";
import { approach, hash01, indexVariants, pickVariant, pegLampsLive, sternLampLit, targetSwing, wrapAngle, wreckScale, type VariantIndex } from "./variants";
import { ensureGustService } from "../weather/gust";
import { inPoly, seaZones } from "../ui/places";
import { titanFor } from "./titans";
import { DECK, flagPigment, linear, liveryFor, sailDye, TOPSIDE, TRIM, woodblockLiveryActive } from "./livery";
import { ensureMotionService, MotionClock } from "../ui/services";
import { fleetShadowFrustum, rigRadius } from "./visibility";
import { castFadeUniforms, contactShare } from "../world/shadow-casters";
import { lampGlow, lampJitter, lampRank, lampWaveUniforms } from "../lights/lamp-wave";
import type { DynPoolService, WakeCollarService, WakeRibbonService } from "../engine/services";
import type { WakeService } from "../ocean/wake";

/**
 * FleetSystem: every stablecoin's hull, in ONE BatchedMesh multi-draw (+ its shadow pass), consuming
 * every frame's 'sim' pose, with offscreen non-casters skipping matrix/rig uploads: hull variant by peg
 * family × supply class (kit manifest), LOD hull when
 * small on screen, furl morph, boom swing + tack mirroring, heel from the sim plus swell bob/pitch/roll
 * from ocean.heightAt, brand boot-top/pennant/cover tint, brand-dyed sails, the coin emblem on the main (and second) sail. Also:
 * wake stamps, mooring lines, riding lights, Wreck Cove hulks, mooring buoys, and the 'picking' service.
 *
 * Reduced motion ('motion' service): the sim holds its clock (sim/system.ts), the sea its swell
 * (ocean-system.ts), and the fleet's own clock (rig life, storm labouring, fenders, flags, lamp shimmer)
 * eases to a stop over a second (and back when it turns off): hulls lie still and, not moving, stamp no wakes.
 *
 * Dev: ?fleet=debug overlays counts, timings and a hull/land intersection audit.
 */

export type PickHit = { kind: "boat"; id: string } | { kind: "landmark"; id: string };
export interface PickingService {
  /** Installed silhouette, including the kit fallback when a named hull is absent. */
  hullVariant(id: string): string | undefined;
  /** P2-A opt-in woodblock chart lens (chart-lens.ts): re-ink the fleet's cloth by one reading; null = her own colours. */
  setChartLens?(lens: ChartLens | null): void;
  /** The chart lens in force (null: none). */
  readonly chartLens?: ChartLens | null;
  pick(clientX: number, clientY: number): PickHit | null;
  /** Client-pixel position of a boat's masthead / a landmark's top; visible = in front and on screen. */
  screenPosition(kind: "boat" | "landmark", id: string): { x: number; y: number; visible: boolean };
  setHover(id: string | null): void;
  setSelected(id: string | null): void;
}

/** Actual hull submissions for the installed model; published in place only after the fleet update. */
export interface FleetFrameState {
  revision: number;
  boats: number;
  /** Boats this revision's full pose proved drawable; view culling afterwards is not incompleteness. */
  drawn?: number;
}

/** Riding lights come on with the town (uWindowGlow), not at the first hint of golden hour. */
const RIDING_GLOW = 0.3;
/** Linear colours: oil lamps are warm amber-gold; sidelights red / green. */
const LAMP_WARM = new THREE.Color("#FFD28E");
const LAMP_RED = new THREE.Color("#FF3A24");
const LAMP_GREEN = new THREE.Color("#3DFF7A");
/** v3 woodblock nav beads (riding-lights.ts WOODBLOCK_NAV_LAMPS): parchment masthead, amber stern and riding lanterns. */
const WB_LAMP_MAST = new THREE.Color(WOODBLOCK_NAV_LAMPS.masthead);
const WB_LAMP_STERN = new THREE.Color(WOODBLOCK_NAV_LAMPS.stern);
const WB_LAMP_ANCHOR = new THREE.Color(WOODBLOCK_NAV_LAMPS.anchor);
/** Calm raw bonded-linen parchment tint for reserve vessel furled sail covers (linear from sRGB). */
const RESERVE_LINEN = new THREE.Color("#D8CCB4");

/** CPU decorative lamplighting factor (05-P3 wave + E29 uLampArrive) for dynamic boat/Titan water pools. */
function decorLampK(x: number, y: number, z: number, windowGlow: number): number {
  const wv = lampWaveUniforms.uLampWave.value;
  const wr = lampWaveUniforms.uLampWaveR.value;
  const span = wr.y > 1e-6 ? 1 / wr.y : 400;
  const rank = lampRank(x, y, z, lampJitter(x, z), {
    x: wv.x, z: wv.y, footY: wr.z, rMin: wr.x, rMax: wr.x + span, hTop: wr.w, spread: wv.z, fromEdge: wv.w,
  });
  return lampGlow(windowGlow, rank, wv.z, lampWaveUniforms.uLampArrive.value);
}
/**
 * Fleet detail by the quality service's tier (the same art, less of it far away): the screen size at
 * which a hull swaps to its full mesh (in / out, px), how near mooring lines and house flags are drawn,
 * up to what zoom the fleet casts shadows, and whether still hulls stamp contact rings in the wake RT.
 */
interface FleetTier { lodIn: number; lodOut: number; lineRange: number; flagRange: number; flagMinPx: number; shadowDist: number; contact: boolean; fenderRange: number }
const FLEET_TIERS: Record<QualityTier, FleetTier> = {
  high: { lodIn: 40, lodOut: 34, lineRange: 650, flagRange: 2400, flagMinPx: 4.5, shadowDist: 640, contact: true, fenderRange: 300 },
  medium: { lodIn: 58, lodOut: 50, lineRange: 460, flagRange: 1800, flagMinPx: 4, shadowDist: 520, contact: true, fenderRange: 200 },
  low: { lodIn: 90, lodOut: 78, lineRange: 300, flagRange: 1100, flagMinPx: 4, shadowDist: 360, contact: false, fenderRange: 0 },
};
/** DEWS bands at which the weather turns to storm for the fleet (ALERT … DANGER → 0.55 … 1). */
const STORM_BY_BAND: Record<string, number> = { CALM: 0, WATCH: 0, ALERT: 0.55, WARNING: 0.8, DANGER: 1 };
/**
 * A still hull's contact stamp strength by the fleet's storm: in calm water only a faint darkening line (under
 * the ocean's ring-foam threshold, wake.ts G × ocean fRing), building through ALERT to the white rings at WARNING+.
 */
export function contactStrength(storm: number): number {
  return 0.3 + 0.6 * THREE.MathUtils.smoothstep(storm, 0.3, 0.8);
}
/**
 * D11 07-M7 aground-on-Shoals surf stamp strength: always strictly > 1.0 and > max contactStrength(1) = 0.9 so
 * wake.ts never degrades a stranded off-peg hull into a calm mooring ring.
 */
/**
 * v3 storm heel: under heavy DEWS wind (the fleet's storm past STORM_HEEL_FROM) a sailing vessel under way lies
 * further over on the side her sail already heels her, up to STORM_HEEL_ADD — never past STORM_HEEL_MAX in all, so a
 * keel never clips the sea floor's stamp and a masthead keeps the Heptastadion's certified clearance. Pure (tests).
 */
export const STORM_HEEL_FROM = 0.35, STORM_HEEL_ADD = 0.12, STORM_HEEL_MAX = 0.24;
export function stormHeel(baseHeel: number, storm: number, sail: number): number {
  const mag = Math.abs(baseHeel);
  if (!(storm > STORM_HEEL_FROM) || !(sail > 0.05) || !(mag > 1e-4)) return 0;
  const want = STORM_HEEL_ADD * THREE.MathUtils.smoothstep(storm, STORM_HEEL_FROM, 0.95) * Math.min(1, sail) * Math.min(1, mag / 0.04);
  return Math.sign(baseHeel) * Math.min(want, Math.max(0, STORM_HEEL_MAX - mag));
}

/**
 * How far a water-staged sand wreck settles below the sea (m): 0.8 m at scale 1, but never more than a third of her own
 * hull height above her origin (`hullTop`, unscaled), so a dinghy or skiff keeps an unmistakable broken hull above
 * the water while the big hulks still sit dramatically awash.
 */
export function waterDraft(hullTop: number, scale: number): number {
  return Math.min(0.8, Math.max(0, hullTop) * 0.32) * scale;
}

/**
 * The hull's own top (m, unscaled) for the water draft: the #bare mesh when the kit bakes one, so the ~2.15 m
 * epitaph post in the full mesh cannot sink a skiff or dinghy underwater.
 */
export function wreckHullTop(it: Pick<WreckItem, "full" | "bare">): number {
  const hull = it.bare ?? it.full;
  return (hull.boundingBox ?? (hull.computeBoundingBox(), hull.boundingBox))?.max.y ?? 3;
}

/**
 * The fresh wreath's height on its post: half its size above the footing, the footing never below the sea (a water
 * slot's post stands in the shallows, its wreath above the waterline, never on the seabed), and never above the lamp.
 */
export function wreathHeight(ground: number, sea: number, k: number, lampY: number): number {
  const y = Math.max(ground + 0.5 * k, sea + 0.35);
  return Math.max(sea + 0.35, Math.min(y, lampY - 0.1 * k));
}

export function agroundSurfStrength(surge: number): number {
  return 1.08 + 0.42 * THREE.MathUtils.clamp(surge, 0, 1);
}
const WRECK_KITS = ["wreck_a", "wreck_b", "wreck_c"];
/** The dead coins with the biggest peak cap get full-size, detailed hulks; the rest lie smaller. */
const DETAILED_WRECKS = 16;
/** Wreck kit v2 (manifest `wreck_kit`): Wreck Cove's wrecks and its memorial furniture (wreck-cove.ts). */
const COVE_ITEMS = ["wreck_great_hulk", "wreck_merchant_sunk", "wreck_stern_section", "wreck_capsized", "wreck_burned", "wreck_rib_cage",
  "wreck_mast_stump", "wreck_skiff", "wreck_dinghy", "wreck_cove_epitaph", "wreck_cove_bell", "wreck_cove_pennants",
  // the island's authored props (layout zones.wreckCove.props)
  "wreck_cove_driftwood", "wreck_cove_lobster_pots", "wreck_cove_warden_hut", "wreck_cove_lifeboat_station", "wreck_cove_tidepool",
  "wreck_cove_anchor", "wreck_cove_flotsam", "wreck_cove_gull_perches"];
const COVE_LAMP = new THREE.Color("#FFB36B");
const BUOY_KIT = "mooring_buoy";
/**
 * E04 (O1-I4, ruling V10): the decorative mooring buoys recede. Their slot sentinel paints them a weathered ochre
 * (shaders/print.ts), they ease to BUOY_FAR_SCALE between BUOY_EASE m, and below BUOY_HIDE_PX CSS px across they
 * shrink away (gone by its first value). By camera distance only: a buoy never says whether her mooring is taken.
 */
export const BUOY_SLOT = -3, BUOY_FAR_SCALE = 0.7;
export const BUOY_EASE: readonly [number, number] = [300, 450], BUOY_HIDE_PX: readonly [number, number] = [2.5, 3.5];
/** A buoy's scale for its camera distance (m) and its CSS px per metre there; 0 = hidden. */
export function buoyScale(dist: number, pxPerM: number, size: number): number {
  const s = 1 - (1 - BUOY_FAR_SCALE) * THREE.MathUtils.smoothstep(dist, BUOY_EASE[0], BUOY_EASE[1]);
  return s * THREE.MathUtils.smoothstep(size * s * pxPerM, BUOY_HIDE_PX[0], BUOY_HIDE_PX[1]);
}
const DATA_W = 256;
const SWELL_ENVELOPE = WAVES.reduce((sum, wave) => sum + wave.amp, 0) + 0.035;
/** Livery texels per instance (uFleetPaint): topside, trim, deck, coachroof, sail dye, v3 sail trim (shaders/pose.ts). */
const PAINT_TEXELS = FLEET_PAINT_TEXELS;
/**
 * Far away the rig recedes (fleet-material STRUCK): spars weather to slate and rigging drops as a hull shrinks
 * from SPAR_NEAR to SPAR_FAR px LOA, and up to STRIKE_SHARE of the furled hulls (hash-picked) strike theirs, so
 * docked rows read as hulls and a few masts.
 */
const SPAR_NEAR = 70, SPAR_FAR = 34, STRIKE_SHARE = 0.8;

/** Flag law by distance: the burgee's cap as a share of LOA, 0.3 below ~25 px of hull on screen, the full 0.55 from ~45 px. */
export function flagCapK(hullPx: number): number {
  return 0.3 + 0.25 * THREE.MathUtils.smoothstep(hullPx, 25, 45);
}
/** A hovered / selected (searched) hull's flag never drops below this many px: brand findable at overview. */
const FLAG_HI_MIN_PX = 9;
/** 07-M2: a galley under oars inside the moles keeps this share of her canvas brailed up. */
const GALLEY_BRAIL = 0.7;
/** 07-M6: the harbour tug's kit hull and length (m): a small rowed lighter, declared decorative (hover "harbour tug"). */
const TUG_KIT = "usd_fisher_skiff", TUG_LOA = 6;
/** 07-M8: the most a hull yaws into a give-way or lane change (rad). */
const GIVE_WAY_YAW = 0.15;
/** M8e: how long a titan's house flag takes to break out when she berths (s). */
const BREAKOUT_SEC = 2.5;
/** P2-A: homecoming salutes held at once (a refresh rarely recovers more), and their berth neighbours' reach (m). */
const SALUTES = 8, SALUTE_RADIUS_M = 45;
/** P2-A easing rates (1/s): canvas reefs slowly, yards brace with the heel, the draft settles over seconds, flags dip calmly. */
const REEF_RATE = 0.8, DRAFT_RATE = 0.5, DIP_RATE = 1.2;
const CLASS_LOA_FALLBACK: Record<HullClass, number> = { flagship: 26, large: 18, medium: 13, small: 10, boat: 7.5, skiff: 5 };

interface WreckPose { inst: number; x: number; z: number; h: number; scale: number; heel: number; y: number; pitch: number; phi: number }
interface WreckStaging { instances: WreckPose[]; boards: EpitaphBoards | null; pieces: CovePiece[]; marks: CoveMark[]; lamps: Array<[number, number, number]> }
interface FleetStaging { commits: Array<() => void>; allocated: number[]; livePaintChanged: boolean }

/**
 * The sail's own paint inputs (paintFor): titan hull key, secondary brand colour, the coin (its motif), and whether
 * she rides in Reserve Anchorage (the v3 press then prints RESERVE_LINEN, mode 1, never the kit canvas).
 */
interface SailPaintOptions { titan?: string | null; secondary?: string | null; coinId?: string | null; reserve?: boolean }
const sailPaintOf = (boat: Boat, titan: string | null, reserve: boolean): SailPaintOptions => ({ titan, secondary: boat.brandSecondary ?? null, coinId: boat.id, reserve });

/** A moored hull's cat's-paw sheer side, fixed by her id. */
const sheerOf = (id: string): number => (hash01(id + "#sheer") < 0.5 ? 1 : -1);

interface BoatRec {
  id: string;
  source: Boat;
  inst: number;
  variant: HullVariant;
  scale: number;
  loa: number;
  beam: number;
  geomFull: number;
  geomLod: number;
  geomWreck: number;
  geomCur: number;
  wrecked: boolean;
  /** The coin is dead (wrecked: she lies a wreck, except while the tug tows her to the cove). */
  dead: boolean;
  swing: number;
  heel: number;
  /** v3: the storm heel over and above `heel` (stormHeel), eased; 0 on v2. */
  stormHeel: number;
  hi: number;
  px: number; pz: number; vx: number; vz: number; seen: boolean;
  phi: number;
  slot: number; // emblem slot
  brand: THREE.Color;
  /** E04: her flag's field: the brand at the earth-pigment chroma (the highlighted hull flies `brand` itself). */
  flagBrand: THREE.Color;
  /** Replans may reuse a numeric index for a different immutable raft-berth object. */
  bollardSlot: HarbourSim["layout"]["slots"][number] | null;
  bow: [number, number, number] | null;
  /** Bow-in (Mediterranean) berth: two bow lines to the quay, the stern's lazy line down to its block. */
  med: boolean;
  stern: [number, number, number] | null;
  visible: boolean;
  posed: boolean;
  visualRadius: number;
  dist: number;
  /** Has a peg reading (stern / anchor lamp may be lit at all); shows an anchor light when moored (sternLampLit); whether its pennant flies. */
  reading: boolean;
  lit: boolean;
  flag: number;
  /** Rig struck this frame (far away, furled): no masthead flag or light. `mastK` orders who strikes first. */
  struck: boolean;
  mastK: number;
  /** A titan (titans.ts): flies an outsized house flag when her sails are furled, so the majors read at a glance. */
  titan: boolean;
  /** Tokenized fund in Reserve Anchorage: raw linen sail cover, un-dyed canvas, rectangular reserve ensign, never a titan. */
  reserve: boolean;
  /** Lane MOTION: flog through a tack (eased 0..1) and how far her oars are out (galleys, 0..1). */
  flog: number;
  row: number;
  brail: number;
  /** 07-M8: last frame's sim drift (lane offset + shove) and the eased give-way yaw. */
  dox: number; doz: number; gyaw: number;
  /** Picking sphere (world). */
  cx: number; cy: number; cz: number; r: number; top: number;
  /** Her sea-sampling cache (ocean.hullHeights at rest). */
  swell: Float64Array;
  /** Which way a cat's-paw sheers her on her mooring (±1, from her id: fixed for her lifetime). */
  sheer?: number;
  /** Previous-frame bow wave elevation (m) for Phase 3 bow-impact spray emission. */
  prevHBow?: number;
  /** v3 Atlas glyph swell this frame (atlas-glyph.ts; 1 / unset = her true size, always 1 with the press off). */
  glyph?: number;
  /** P2-A shipcraft (uFleetData texel 3, eased): yard brace (rad), reefed canvas (0..1, DEWS), Plimsoll draft (m, 7 d supply). */
  brace?: number;
  reef?: number;
  draft?: number;
  /** P2-A silent cortège / homecoming: how far her at-rest colours are dipped toward half-mast (0..1, eased). */
  dip?: number;
  /** P2-A chart lens: her cover / boot-top in the lens's cloth (linear), or null (her own colours). */
  lensCover?: THREE.Color | null;
  basePaint: Float32Array;
  ink?: ReturnType<typeof lensInk> | null | undefined;
  propMast: number;
  propBeam: number;
}

export class FleetSystem implements WorldSystem {
  readonly name = "fleet";
  private kit: Kit | null = null;
  private index: VariantIndex = {};
  private atlas: EmblemAtlas | null = null;
  private mesh: THREE.BatchedMesh | null = null;
  private resumeRevision = 0;
  private resumePrograms: PreparedPrograms[] = [];
  private material: THREE.MeshStandardMaterial | null = null;
  private depth: THREE.MeshDepthMaterial | null = null;
  private readonly uniforms: FleetUniforms;
  private data = new Float32Array(0);
  private paint = new Float32Array(0);
  private readonly rigRadii = new Map<HullVariant, number>();
  /** Dirty whole rows, accumulated until the renderer has consumed the texture ranges. */
  private dataDirty = new Uint8Array(0);
  private geomIds = new Map<string, number>();
  private boats: BoatRec[] = [];
  /** 09-L6 (life): mastheads of hulls at rest, where gulls may stand */
  private readonly mastheads = new Mastheads();
  private byId = new Map<string, BoatRec>();
  private liveIds = new Set<string>();
  private wreckSlots: number[] = [];
  private wreckInst: WreckPose[] = [];
  private wreckAbort: AbortController | null = null;
  private wrecksPosed = false;
  private buoyInst: Array<{ inst: number; x: number; z: number; phi: number; shown: boolean; swell: Float64Array }> = [];
  /** E04: the buoy's size on screen (m): its height above the water, from its kit geometry. */
  private buoySize = 1;
  /** Farthest buoy vertex from its origin (scale ≤ 1, small rolls: rotation keeps the length). */
  private buoyReach = 2;
  /** Wreck kit v2: loaded after the first frame (the cove is off the default views); its nameboards and lanterns. */
  private cove: Map<string, WreckItem> | null = null;
  private coveState: "wait" | "loading" | "done" = "wait";
  /** Deferred full-hull kit (kit-full.pack): loaded after reveal or on a close-view LOD miss. */
  private fullState: "wait" | "loading" | "done" = "wait";
  /** True after the first frame on which the decorations frontier was observed. */
  private decorationsSeen = false;
  private boards: EpitaphBoards | null = null;
  private coveLights: number[] = [];
  /** The cove as laid out (dev inspection: __harbour fleet.covePieces). */
  private covePieces: CovePiece[] = [];
  /** 'cove' service: where each dead coin lies, and the UI's focus on one (wreck-cove.ts). */
  private wreath: THREE.Mesh | null = null;
  private coveGlow = -1;
  private readonly coveSvc = new CoveService(
    // P2-A: texel 1's rgb is WRECK_TINT × the piece's age wash (print.ts), kept through every focus rewrite
    (m, hi) => {
      const w = m.wash ?? PATINA_FRESH;
      this.writeData(m.inst, m.lit ? 1 : 0, 0, hi, WRECK_TINT * w[0], WRECK_TINT * w[1], WRECK_TINT * w[2], m.board >= 0 ? -10 - m.board : -9, 0);
    },
    // the selected coin's lantern also throws a brighter pool of light on the sand (dusk and night)
    (lamp) => {
      const lights = this.ctx?.services.get("lights");
      if (this.coveGlow >= 0) lights?.remove(this.coveGlow);
      this.coveGlow = lamp && lights ? lights.add("harbourlight", lamp, COVE_LAMP, 8) : -1;
    },
  );
  private model: HarbourModel | null = null;
  private modelRevision = 0;
  /** Each installed revision submits its complete fleet once before offscreen posing can be skipped. */
  private needsFullPose = false;
  /** D11: the peg evidence the analytical stern / anchor lamps were last drawn for (pegLampsLive), for change detection. */
  private pegLampsShown = false;
  private readonly fleetFrame: FleetFrameState = { revision: 0, boats: 0 };
  private drawnRevision = -1;
  private drawnBoats = 0;
  private layout: HarbourLayout | null = null;
  private piers = new Map<string, Pier>();
  private lines!: MooringLines;
  private riding!: RidingLights;
  private fenders: Fenders | null = null;
  private flags: HouseFlags | null = null;
  /** DA-04: storm signals at the mastheads of the readings' stormFlags coins (storm-cones-mast.ts). */
  private mastSignals: MastSignals | null = null;
  /** DA-07: maiden / launch bunting (bunting.ts); `simEvents` its sim subscription. */
  private bunting: Bunting | null = null;
  private simEvents: (() => void) | null = null;
  /** M8e: a titan home at her berth breaks out her house flag (0 → 1 over BREAKOUT_SEC; absent = flying). */
  private readonly breakout = new Map<string, number>();
  private hover: string | null = null;
  private selected: string | null = null;
  private ring: THREE.Mesh | null = null;
  private ringK = 0;
  private readonly hoverLantern = new HoverLantern();
  /** P2-A reverse custody threads: core coin → backing funds (on install); its stitched line, made on first need. */
  private readonly custodyFunds = new Map<string, string[]>();
  private custody: RouteLine | null = null;
  private custodyCache: { id: string; coords: Float64Array; it: Itinerary | null } | null = null;
  private readonly custodyAt: [number, number] = [0, 0];
  /** P2-A silent cortège: hulls under tow to the cove this frame (x, z); homecoming salutes (id, seconds held after). */
  private readonly cortegeX = new Float32Array(MAX_TUGS);
  private readonly cortegeZ = new Float32Array(MAX_TUGS);
  private cortegeN = 0;
  private readonly saluteIds: Array<string | null> = Array<string | null>(SALUTES).fill(null);
  private readonly saluteT = new Float32Array(SALUTES);
  private readonly saluteX = new Float32Array(SALUTES);
  private readonly saluteZ = new Float32Array(SALUTES);
  private readonly saluteIdx = new Int32Array(SALUTES);
  private saluteN = 0;
  private retryWrecks = false;
  /** P2-A: the bridge decks in plan, beneath which a lighter hull's Plimsoll lift fades out (shipcraft plimsollLiftCap). */
  private decks: DeckPlan[] = [];
  /** P2-A courtesy pennants: a pier's crest pigment (linear, flagPigment), by its slot `where`; null = no crest. */
  private readonly crestPigment = new Map<string, THREE.Color | null>();
  private debug: HTMLDivElement | null = null;
  private debugTimer = 0;
  private audit = { land: 0, hull: 0, worst: "" };
  private auditTimer = 0;
  private cpuMs = 0;
  private stats = { full: 0, lod: 0, visible: 0, moving: 0, docked: 0, wakes: 0 };
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, "YZX");
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly frustum = new THREE.Frustum();
  private readonly pv = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  /** v3: the harbour's fleet prints with the woodblock press (its material was built with enableWoodblockFleet). */
  private woodblock = false;
  /** v3 Atlas glyph spacing clamp (atlas-glyph.ts), per boat in this.boats order; reused frame to frame. */
  private readonly spacing = new GlyphSpacing();
  private glyphX = new Float32Array(0);
  private glyphZ = new Float32Array(0);
  private glyphH = new Float32Array(0);
  private glyphLoa = new Float32Array(0);
  private glyphBeam = new Float32Array(0);
  private glyphSkip = new Uint8Array(0);
  private glyphCap = new Float32Array(0);
  private ctx: EngineContext | null = null;
  private failed = false;
  private logosAsked = false;
  private tier: FleetTier = FLEET_TIERS.high;
  private unsubQuality: (() => void) | null = null;
  /** E05: the hulls are a dynamic caster (world/shadow-casters.ts) while they cast */
  private unregisterCaster: (() => void) | null = null;
  /** 0 fair … 1 full storm (DEWS ALERT+), eased; drives pitch/roll, heel and line snubbing. */
  private storm = 0;
  /** The fleet's decorative clock (s) and motion level (1 full … 0 reduced): reduced motion freezes every sway in place. */
  private time = 0;
  private clock: MotionClock | null = null;
  private readonly ropeLight = new THREE.Color();
  private readonly flagLight = new THREE.Color();
  private ocean: OceanService | null = null;
  /** Sea height under (x, z): a method, not a per-frame closure. */
  private seaH(x: number, z: number, point?: Float64Array): number { return this.ocean ? this.ocean.heightAt(x, z, point) : 0; }
  /** Sea heights under a hull: centre, bow, stern, port, starboard. */
  private readonly hullH = new Float64Array(5);
  /** A lamp's anchor in the current hull frame (this.m4) → world (this.v). Bound once, not per hull. */
  private readonly lampAt = (lx: number, ly: number, lz: number): THREE.Vector3 => this.v.set(lx, ly, lz).applyMatrix4(this.m4);

  constructor() {
    const dt = new THREE.DataTexture(new Float32Array(DATA_W * 4 * 4), DATA_W, 4, THREE.RGBAFormat, THREE.FloatType);
    dt.needsUpdate = true;
    this.uniforms = {
      uFleetData: { value: dt },
      uFleetPaint: { value: new THREE.DataTexture(new Float32Array(DATA_W * 4), DATA_W, 1, THREE.RGBAFormat, THREE.FloatType) },
      uEmblems: { value: new THREE.Texture() },
      uEmblemGrid: { value: new THREE.Vector4(32, 1, 1 / 32, 1) },
      uWind: { value: 0.35 },
      uFleetTime: { value: 0 },
      uBoards: { value: new THREE.Texture() },
      uBoardGrid: { value: new THREE.Vector4(1, 1, 1, 1) },
      uFleetScreen: { value: new THREE.Vector2(1000, 1) },
      uEmblemLetters: { value: 1e9 },
    };
  }

  async init(ctx: EngineContext): Promise<void> {
    this.ctx = ctx;
    const layout = ctx.services.get("layout");
    if (!layout) { console.warn("[harbour] fleet: no layout"); return; }
    this.layout = layout;
    for (const p of layout.piers) this.piers.set(p.id, p);
    this.decks = bridgeGeoms(layout);
    try {
      const [kit, atlas] = await Promise.all([
        loadKitLod(ctx.assets, ctx.services.get("preparation")).then((kit) => {
          if (this.ctx !== ctx || ctx.signal?.aborted) { this.disposeKit(kit); throw new DOMException("Fleet disposed", "AbortError"); }
          this.kit = kit; return kit;
        }),
        EmblemAtlas.load(ctx.assets, 420).then((atlas) => {
          if (this.ctx !== ctx || ctx.signal?.aborted) { atlas.dispose(); throw new DOMException("Fleet disposed", "AbortError"); }
          this.atlas = atlas; return atlas;
        }),
      ]);
      if (this.ctx !== ctx) throw new DOMException("Fleet disposed", "AbortError");
      this.kit = kit; this.atlas = atlas;
      ctx.signal?.throwIfAborted();
    } catch (e) {
      if (ctx.signal?.aborted || isAbort(e)) throw e;
      console.error("[harbour] fleet: kit failed to load", e);
      this.failed = true;
      throw new BootFailure("loading", { cause: e });
    }
    this.index = indexVariants(this.kit.manifest.hulls);
    this.uniforms.uEmblems.value.dispose();
    this.uniforms.uEmblems = this.atlas.uniform;
    this.uniforms.uHeroEmblems = this.atlas.heroUniform;
    this.uniforms.uHeroSlots = this.atlas.heroSlots;
    this.uniforms.uEmblemGrid.value = this.atlas.grid;
    this.uniforms.uEmblemLetters!.value = this.atlas.letterSlot;
    const oceanShared = ctx.services.get("ocean")?.shared;
    if (oceanShared) {
      this.uniforms.uHullSdf = oceanShared.uSdf;
      this.uniforms.uHullSdfBounds = oceanShared.uSdfBounds;
      this.uniforms.uHullMainlandFade = oceanShared.uMainlandFade;
    }
    const initLayout = ctx.services.get("layout");
    if (initLayout) {
      this.uniforms.uHullSceneCenter = {
        value: new THREE.Vector2(
          (initLayout.bounds.min[0] + initLayout.bounds.max[0]) / 2,
          (initLayout.bounds.min[2] + initLayout.bounds.max[2]) / 2,
        ),
      };
    }
    const { material, depth } = createFleetMaterials(getHarbourMaterials(ctx), ctx.uniforms, this.uniforms);
    this.material = material; this.depth = depth;
    this.woodblock = material.userData.wbMrt === true;
    this.buildMesh(ctx, 1500);
    this.lines = new MooringLines(ctx.uniforms.uResolution, 700);
    ctx.scene.add(this.lines.object);
    this.riding = new RidingLights({ ...ctx.uniforms, uTime: this.uniforms.uFleetTime });
    // v3: every riding light is held on the night ladder (Law 4) against the press's exposure
    if (this.woodblock) this.riding.setLadder(woodblockGlobals.uWbExposure);
    ctx.scene.add(this.riding.object);
    this.fenders = new Fenders(getHarbourMaterials(ctx).kit());
    ctx.scene.add(this.fenders.mesh);
    // v3: the Shoals distress chequer prints in the reserved One Scarlet (Law 3); v2 keeps its own red
    this.flags = new HouseFlags({ ...ctx.uniforms, uTime: this.uniforms.uFleetTime }, this.atlas, 1024, this.uniforms.uFleetScreen,
      this.woodblock ? { distress: ALARM_SCARLET_BAND.distressFlagHex } : {});
    ctx.scene.add(this.flags.mesh);
    this.mastSignals = new MastSignals(getHarbourMaterials(ctx).kit());
    ctx.scene.add(this.mastSignals.mesh);
    this.bunting = new Bunting(getHarbourMaterials(ctx).kit());
    ctx.scene.add(this.bunting.mesh);
    ctx.services.set("bunting", this.bunting);
    this.ring = this.makeRing();
    ctx.scene.add(this.ring);

    fleetPreparation(ctx).register((model, plan, revision, signal) => this.prepareFleet(model, plan, revision, signal));
    ctx.services.set("picking", this.pickingService());
    ctx.services.set("cove", this.coveSvc);
    ctx.services.set("mastheads", this.mastheads);
    this.clock = new MotionClock(ensureMotionService(ctx));
    const quality = ctx.services.get("quality");
    if (quality) {
      this.tier = FLEET_TIERS[quality.tier] ?? FLEET_TIERS.high;
      this.unsubQuality = quality.onChange((q) => { this.tier = FLEET_TIERS[q.tier] ?? FLEET_TIERS.high; });
    }
    if (import.meta.env.DEV && new URLSearchParams(location.search).get("fleet") === "debug") {
      this.debug = document.createElement("div");
      Object.assign(this.debug.style, { position: "fixed", left: "10px", top: "10px", zIndex: "50", font: "12px/1.45 ui-monospace, monospace", color: "#F4ECD8", background: "rgba(16,24,30,0.78)", padding: "8px 10px", borderRadius: "4px", whiteSpace: "pre", pointerEvents: "none" });
      document.body.appendChild(this.debug);
    }
  }

  // ------------------------------------------------------------------ batched mesh

  private buildMesh(ctx: EngineContext, maxInstances: number): void {
    const kit = this.kit!;
    const specs = new Map(kit.manifest.hulls.map((h) => [h.id, h]));
    const hulls = [...kit.hulls.values()];
    // The full-hull geometry slot is a LOD placeholder on the LOD-first boot path: reserve its exact eventual
    // vertex/index footprint now so upgrading in place with setGeometryAt can never overflow the batch buffers.
    const reserveFull = (h: HullVariant): GeometryCapacity => {
      const lodV = h.lod?.attributes.position.count ?? 0, lodI = h.lod?.index?.count ?? 0;
      const spec = specs.get(h.id);
      if (spec?.capacity) return { vertices: Math.max(lodV, spec.capacity.vertices), indices: Math.max(lodI, spec.capacity.indices) };
      if (spec?.tris) return { vertices: Math.max(lodV, spec.tris * 3), indices: Math.max(lodI, spec.tris * 3) };
      return { vertices: Math.max(lodV * 4, 1024), indices: Math.max(lodI * 4, 2048) };
    };
    let nv = 0, ni = 0, waitingFull = false;
    for (const h of hulls) {
      if (h.lod) { nv += h.lod.attributes.position.count; ni += h.lod.index!.count; }
      if (h.full) { nv += h.full.attributes.position.count; ni += h.full.index!.count; }
      else if (h.lod) { const cap = reserveFull(h); nv += cap.vertices; ni += cap.indices; waitingFull = true; }
    }
    for (const [, p] of kit.props) { nv += p.geometry.attributes.position.count; ni += p.geometry.index!.count; }
    for (const it of kit.manifest.wreck_kit?.items ?? []) {
      if (!COVE_ITEMS.includes(it.id)) continue;
      for (const capacity of [it.capacity?.full, it.capacity?.bare]) if (capacity) { nv += capacity.vertices; ni += capacity.indices; }
      if (!it.capacity?.full) throw new Error(`Missing wreck capacity: ${it.id}`);
    }
    const mesh = new THREE.BatchedMesh(maxInstances, nv, ni, this.material!);
    mesh.name = "harbour-fleet";
    mesh.customDepthMaterial = this.depth!;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.perObjectFrustumCulled = true;
    // the fleet spans the harbour: cull hull by hull only. three caches a batch's whole-object bounding sphere the
    // first time it is tested and never refreshes it, and the staged install (B14) is first tested before any hull is
    // posed, so that sphere culled the whole fleet from every close view that does not see the origin
    mesh.frustumCulled = false;
    mesh.sortObjects = false;
    // Full-hull slots stay contiguous, ahead of every #lod slot, so batched geometry updates coalesce.
    for (const h of hulls) {
      let fullId: number;
      if (h.full) fullId = mesh.addGeometry(h.full);
      else if (h.lod) { const cap = reserveFull(h); fullId = mesh.addGeometry(h.lod, cap.vertices, cap.indices); }
      else continue;
      this.geomIds.set(h.id, fullId);
    }
    for (const h of hulls) if (h.lod) this.geomIds.set(`${h.id}#lod`, mesh.addGeometry(h.lod));
    for (const [id, p] of kit.props) this.geomIds.set(id, mesh.addGeometry(p.geometry));
    this.mesh = mesh;
    this.fullState = waitingFull ? "wait" : "done";
    this.ensureData(maxInstances);
    ctx.scene.add(mesh);
    this.unregisterCaster = ctx.services.get("sun")?.casters.dynamic(mesh) ?? null;
  }

  private variantRadius(variant: HullVariant): number {
    const full = variant.full ?? variant.lod;
    return Math.max(full ? rigRadius(full) : 0, variant.lod ? rigRadius(variant.lod) : 0);
  }

  private ensureData(maxInstances: number): void {
    const prows = Math.ceil((maxInstances * PAINT_TEXELS) / DATA_W);
    if (this.paint.length < prows * DATA_W * 4) {
      const old = this.uniforms.uFleetPaint.value;
      const p = new Float32Array(prows * DATA_W * 4);
      p.set(this.paint);
      this.paint = p;
      const t = new THREE.DataTexture(p, DATA_W, prows, THREE.RGBAFormat, THREE.FloatType);
      t.needsUpdate = true;
      this.uniforms.uFleetPaint.value = t;
      old.dispose();
    }
    const rows = Math.ceil((maxInstances * FLEET_DATA_TEXELS) / DATA_W);
    if (this.data.length >= rows * DATA_W * 4) return;
    const previous = this.data;
    this.data = new Float32Array(rows * DATA_W * 4);
    this.data.set(previous);
    this.dataDirty = new Uint8Array(rows);
    // On growth Three allocates new storage. Sparse writes must include all retained rows.
    this.dataDirty.fill(1, 0, previous.length / (DATA_W * 4));
    for (let i = previous.length / (FLEET_DATA_TEXELS * 4); i < maxInstances; i++) this.data[(i * FLEET_DATA_TEXELS + 1) * 4 + 3] = -1;
    const old = this.uniforms.uFleetData.value;
    const t = new THREE.DataTexture(this.data, DATA_W, rows, THREE.RGBAFormat, THREE.FloatType);
    t.needsUpdate = true;
    this.uniforms.uFleetData.value = t;
    old.dispose();
  }

  private addInstance(geom: number): number {
    const mesh = this.mesh!;
    if (mesh.instanceCount >= mesh.maxInstanceCount) {
      const n = Math.ceil(mesh.maxInstanceCount * 1.5);
      mesh.setInstanceCount(n);
      this.ensureData(n);
    }
    const inst = mesh.addInstance(geom);
    // BatchedMesh recycles IDs. Scenery never writes the motion and lighting channels.
    this.writeMotion(inst, 0, 0, 0, 0);
    this.writeExtra(inst, 0, 0, 0, 0);
    return inst;
  }

  /** v3 Atlas glyph spacing clamp: the boats' poses in this.boats order (mirrors update()'s id walk), then their caps. */
  private glyphSpacing(pose: NonNullable<HarbourSim["pose"]>, n: number): void {
    const m = this.boats.length;
    if (this.glyphX.length < m) {
      const k = Math.ceil(m * 1.5);
      this.glyphX = new Float32Array(k); this.glyphZ = new Float32Array(k); this.glyphH = new Float32Array(k);
      this.glyphLoa = new Float32Array(k); this.glyphBeam = new Float32Array(k); this.glyphSkip = new Uint8Array(k); this.glyphCap = new Float32Array(k);
    }
    let count = 0;
    for (let i = 0; i < n && count < m; i++) {
      const b = this.boats[count];
      if (b.id !== pose.ids[i]) continue;
      this.glyphX[count] = pose.position[i * 3]; this.glyphZ[count] = pose.position[i * 3 + 2]; this.glyphH[count] = pose.heading[i];
      this.glyphLoa[count] = b.loa; this.glyphBeam[count] = b.beam; this.glyphSkip[count] = b.wrecked ? 1 : 0;
      count++;
    }
    this.glyphCap.fill(Infinity, count);
    this.spacing.caps(count, this.glyphX, this.glyphZ, this.glyphH, this.glyphLoa, this.glyphBeam, this.glyphCap, this.glyphSkip);
  }

  private writeData(inst: number, furl: number, swing: number, hi: number, r: number, g: number, b: number, slot: number, flag = 1, far = 0, struck = false, shoaled = false): void {
    const o = inst * FLEET_DATA_TEXELS * 4;
    // pennant flying (sign), how far the rig has receded, whether it is struck and (P0-07) whether she lies aground on
    // the Shoals share one channel: |w| = 1 + far (0..1) + 2 struck + 4 shoaled (pose.ts hbFleetFar strips the 4 first)
    const m = 1 + far + (struck ? 2 : 0) + (shoaled ? 4 : 0);
    this.writeDatum(o, furl); this.writeDatum(o + 1, swing); this.writeDatum(o + 2, hi); this.writeDatum(o + 3, flag > 0.5 ? m : -m);
    this.writeDatum(o + 4, r); this.writeDatum(o + 5, g); this.writeDatum(o + 6, b); this.writeDatum(o + 7, slot);
  }

  private writeDatum(offset: number, value: number): void {
    const v = Math.fround(value); // compare the stored Float32, not its double-precision source
    if (this.data[offset] === v) return;
    this.data[offset] = v;
    this.dataDirty[Math.floor(offset / (DATA_W * 4))] = 1;
  }

  private uploadData(): void {
    const texture = this.uniforms.uFleetData.value;
    let changed = false;
    for (let row = 0; row < this.dataDirty.length; row++) {
      if (!this.dataDirty[row]) continue;
      // Three texture ranges are single-row component spans, not rectangles. Do not clear pending
      // ranges here: data may change again before a hidden tab / deferred scene is actually rendered.
      const start = row * DATA_W * 4;
      let pending = false;
      for (const range of texture.updateRanges) {
        if (range.start === start && range.count === DATA_W * 4) { pending = true; break; }
      }
      if (!pending) texture.addUpdateRange(start, DATA_W * 4);
      this.dataDirty[row] = 0;
      changed = true;
    }
    if (changed) texture.needsUpdate = true;
  }

  /**
   * The hull's livery (decorative, hash-picked per coin) into uFleetPaint; 0 texels = the kit's own paint. The
   * sails' dye (texel 4) comes from the brand colour, titans included; none (canvas) for a wreck.
   */
  private writePaint(inst: number, id: string | null, family: string, brandColor: string | null, sail: SailPaintOptions = {}): void {
    const p = this.paint, o = inst * PAINT_TEXELS * 4;
    const values = this.paintFor(id, family, brandColor, sail);
    if (values.every((v, i) => p[o + i] === v)) return;
    p.set(values, o);
    this.uniforms.uFleetPaint.value.needsUpdate = true;
  }

  /**
   * `id` = the hull livery's coin (null: the kit's own paint, a titan or a wreck); `sail` carries the sail's own
   * inputs: the titan hull key (titan_*: her brand-forward livery), the secondary brand colour and the coin id (motif).
   */
  private paintFor(id: string | null, family: string, brandColor: string | null, sail: SailPaintOptions = {}): Float32Array {
    const p = new Float32Array(PAINT_TEXELS * 4), o = 0;
    // Reserve Anchorage under the v3 press: RESERVE_LINEN (mode 1), zero brand tint; the v2 press keeps the kit canvas
    const reserveLinen = !!sail.reserve && woodblockLiveryActive();
    if (brandColor || reserveLinen) {
      const d = sailDye(brandColor ?? PEG_CLOTH_PALETTE.reserve, family, { titan: sail.titan ?? null, secondary: sail.secondary ?? null, id: sail.coinId ?? id, reserve: reserveLinen });
      p.set(d.rgb, o + 16); p[o + 19] = d.mode;
      if (d.ext) p.set(d.ext, o + 20);
    }
    if (id) {
      const lv = liveryFor(id, family);
      p.set(linear(TOPSIDE[lv.topside]), o); p[o + 3] = lv.nameBoard ? 1 : 0;
      p.set(linear(TRIM[lv.stripe]), o + 4); p[o + 7] = 1;
      p.set(linear(DECK[lv.deck]), o + 8);
      if (lv.roof) { p.set(linear(TRIM[lv.roof]), o + 12); p[o + 15] = 1; }
    }
    return p;
  }

  // ------------------------------------------------------------------ model → instances

  /**
   * Reconcile by ID, in model/pose order. Unchanged hulls retain their instance, paint, emblem slot and
   * all visual history (velocity, highlight, LOD/pennant hysteresis, swell and mooring caches).
   * The layout/kit are immutable for this fleet's lifetime; only actual variant/size changes invalidate them.
   */
  async prepareFleet(model: HarbourModel, _plan: PreparedPlan | undefined, revision: number, signal?: AbortSignal): Promise<PreparedFleet> {
    const ctx = this.ctx!, mesh = this.mesh!, preparation = ctx.services.get("preparation");
    const staging: FleetStaging = { commits: [], allocated: [], livePaintChanged: false };
    const boats: BoatRec[] = [], byId = new Map<string, BoatRec>(), ids = new Set<string>(), emblems: EmblemCoin[] = [];
    const previous = this.model;
    const current = () => !signal?.aborted && !this.failed && this.mesh === mesh && this.model === previous;
    const check = () => { if (!current()) throw new DOMException("Fleet superseded", "AbortError"); };
    let cursor = 0, committed = false, disposed = false;
    let atlas: Awaited<ReturnType<EmblemAtlas["prepareCoins"]>> | undefined;
    const dispose = () => {
      if (disposed) return;
      disposed = true; atlas?.dispose();
      if (!committed && this.mesh === mesh && !this.failed) for (const inst of staging.allocated) mesh.deleteInstance(inst);
    };
    try {
      while (cursor < model.boats.length) {
        const slice = (deadline: number) => {
          check();
          do {
            const boat = model.boats[cursor++], old = this.byId.get(boat.id);
            ids.add(boat.id);
            const rec = this.reconcileBoat(boat, old, staging);
            if (rec) {
              boats.push(rec); byId.set(rec.id, rec);
              const offset = rec.inst * PAINT_TEXELS * 4 + 11, phase = boats.length - 1;
              // Hidden additions can be uploaded now. Existing rows stay live until adoption.
              if (!old) this.paint[offset] = phase;
              else if (this.paint[offset] !== phase) {
                staging.livePaintChanged = true;
                staging.commits.push(() => { this.paint[offset] = phase; });
              }
              if (!old || old.source.symbol !== boat.symbol || old.source.brandColor !== boat.brandColor) emblems.push(boat);
            }
          } while (cursor < model.boats.length && performance.now() < deadline);
        };
        if (preparation) await preparation.submit(slice, { signal });
        else slice(Infinity);
      }
      check();
      if (this.atlas && emblems.length) atlas = await this.atlas.prepareCoins(emblems, preparation, signal);
      check();
      // A mixed refresh must leave the live rows intact. Upload those changes once
      // at adoption. New, hidden rows alone can be uploaded ahead of time.
      const preupload = preparation && staging.allocated.length && !staging.livePaintChanged && !this.lens;
      if (preupload) {
        this.uniforms.uFleetPaint.value.needsUpdate = true;
        await preparation.stageTexture(this.uniforms.uFleetPaint.value, { signal });
      }
      check();
      const canCommit = () => !disposed && !committed && current() && (!atlas?.canCommit || atlas.canCommit());
      return { revision, dispose, canCommit, commit: () => {
        if (!canCommit()) throw new DOMException("Fleet preparation is no longer current", "AbortError");
        atlas?.commit();
        for (const b of this.boats) if (byId.get(b.id) !== b) mesh.deleteInstance(b.inst);
        for (const apply of staging.commits) apply();
        if (!preupload && (staging.livePaintChanged || staging.allocated.length)) this.uniforms.uFleetPaint.value.needsUpdate = true;
        // A background upgrade may have finished between two staging slices.
        for (const b of boats) {
          b.top = b.variant.top * b.scale;
          b.visualRadius = (this.rigRadii.get(b.variant) ?? this.variantRadius(b.variant)) * b.scale;
        }
        if (atlas) for (const coin of emblems) byId.get(coin.id)!.slot = atlas.slots.get(coin.id)!;
        this.boats = boats; this.byId = byId;
        this.finishInstall(model, previous, ids, revision);
        if (this.lens) this.applyLens(model);
        committed = true; this.updateHeroes();
      } };
    } catch (error) { dispose(); throw error; }
  }

  private finishInstall(model: HarbourModel, previous: HarbourModel | null, ids: Set<string>, revision = this.ctx?.services.get("readiness")?.revision ?? 0): void {
    const sim = this.ctx?.services.get("sim");
    const taken: number[] = [];
    if (sim) for (let i = 0; i < sim.pose.count; i++) {
      if (model.boats[i]?.state === "wrecked" && sim.pose.slot[i] >= 0) taken.push(sim.pose.slot[i]);
    }
    taken.sort((a, b) => a - b);
    const dead = model.readings.wrecks;
    const oldDead = previous?.readings.wrecks;
    const wrecksChanged = !oldDead || dead.length !== oldDead.length || dead.some((w, i) => {
      const old = oldDead[i];
      return w.id !== old.id || w.name !== old.name || w.symbol !== old.symbol || w.cause !== old.cause ||
        w.family !== old.family || w.deathDate !== old.deathDate || w.peakMcap !== old.peakMcap ||
        ids.has(w.id) !== this.liveIds.has(w.id);
    }) || taken.length !== this.wreckSlots.length || taken.some((slot, i) => slot !== this.wreckSlots[i]);
    this.model = model; this.liveIds = ids; this.wreckSlots = taken;
    this.modelRevision = revision;
    // P2-A custody threads: each core coin → the Reserve funds on the water whose backing names her
    this.custodyFunds.clear(); this.custodyCache = null;
    for (const b of model.boats) {
      if (!isTokenizedFund(b) || b.state === "wrecked") continue;
      for (const id of b.fundMeta?.backedIds ?? []) {
        const list = this.custodyFunds.get(id);
        if (list) { if (!list.includes(b.id)) list.push(b.id); } else this.custodyFunds.set(id, [b.id]);
      }
    }
    this.needsFullPose = true;
    if (wrecksChanged || this.retryWrecks) {
      this.retryWrecks = false;
      this.placeWrecks(model, sim);
    } else if (this.cove) {
      // A refresh still expires a wreath when its death ages out; unchanged wrecks/boards stay installed.
      const ground = this.ctx?.services.get("ground");
      this.placeWreath(dead.filter((w) => !ids.has(w.id)), (x, z) => ground ? ground.heightAt(x, z) : 0.5);
    }
    if (!previous) { this.placeBuoys(); this.placeTugs(); } // fixed layout: never tear down/repaint the same buoys/tugs on a feed refresh
  }

  private reconcileBoat(boat: Boat, prev: BoatRec | undefined, staging?: FleetStaging): BoatRec | undefined {
    const reserve = isTokenizedFund(boat);
    if (prev && prev.source.rig === boat.rig && prev.source.hullClass === boat.hullClass &&
      prev.source.brandColor === boat.brandColor && prev.source.brandSecondary === boat.brandSecondary && prev.dead === (boat.state === "wrecked") &&
      prev.source.nullPeg === boat.nullPeg && prev.reserve === reserve) {
      // pose/sim owns every other reading; no geometry, colour, paint or atlas work. Staged (the common refresh),
      // her new reading lands at commit, with no staged copy of the record.
      const rec = prev;
      if (staging) staging.commits.push(() => { rec.source = boat; });
      else rec.source = boat;
      return rec;
    }
    const original = prev;
    if (staging && prev) prev = { ...prev, brand: prev.brand.clone(), flagBrand: prev.flagBrand.clone() };
    const finish = (rec: BoatRec) => {
      if (!staging || !original) return rec;
      const patch: Partial<BoatRec> = {};
      for (const key of Object.keys(rec) as Array<keyof BoatRec>) if (rec[key] !== original[key]) Object.assign(patch, { [key]: rec[key] });
      staging.commits.push(() => Object.assign(original, patch));
      return original;
    };
    const kit = this.kit!, layout = this.layout!, mesh = this.mesh!;
    const sameHull = prev && prev.source.rig === boat.rig && prev.source.hullClass === boat.hullClass && prev.reserve === reserve;
    const hero = sameHull || reserve ? null : titanFor(boat.id, (v) => kit.hulls.has(v));
    const titan = reserve ? false : sameHull ? prev!.titan : !!hero;
    const vid = sameHull ? prev!.variant.id : hero ?? pickVariant(this.index, boat.rig, boat.hullClass, boat.id);
    const variant = vid ? kit.hulls.get(vid) : undefined;
    if (!variant) return;
    const loa = titan ? variant.loa : layout.hull?.loa?.[boat.hullClass] ?? CLASS_LOA_FALLBACK[boat.hullClass];
    const scale = loa / variant.loa;
    const wrecked = boat.state === "wrecked";
    if (prev) {
      // `dead` is the coin's state; `wrecked` is how she is drawn this frame (a dead coin under tow is afloat, 07-M6)
      const reserveChanged = prev.reserve !== reserve;
      const paintChanged = prev.source.brandColor !== boat.brandColor || prev.source.brandSecondary !== boat.brandSecondary || prev.variant.family !== variant.family || prev.source.rig !== boat.rig || prev.dead !== wrecked || reserveChanged || prev.titan !== titan;
      if (prev.variant !== variant || prev.scale !== scale || prev.dead !== wrecked) {
        const geomFull = this.geomIds.get(variant.id)!;
        const geomLod = this.geomIds.get(`${variant.id}#lod`) ?? geomFull;
        const geomWreck = this.geomIds.get(WRECK_KITS[Math.floor(hash01(boat.id) * 3)]) ?? geomFull;
        const geom = wrecked ? geomWreck : prev.geomCur === prev.geomFull ? geomFull : geomLod;
        if (geom !== prev.geomCur) {
          const inst = prev.inst;
          if (staging) staging.commits.push(() => mesh.setGeometryIdAt(inst, geom));
          else mesh.setGeometryIdAt(inst, geom);
        }
        let radius = this.rigRadii.get(variant);
        if (radius == null) {
          radius = this.variantRadius(variant);
          this.rigRadii.set(variant, radius);
        }
        Object.assign(prev, { variant, scale, loa, beam: variant.beam * scale, geomFull, geomLod, geomWreck,
          geomCur: geom, wrecked, dead: wrecked, top: variant.top * scale, visualRadius: radius * scale, bollardSlot: null });
      }
      if (prev.source.brandColor !== boat.brandColor) { prev.brand.set(boat.brandColor); flagPigment(boat.brandColor, prev.flagBrand); }
      // the peg family is the coin's rig (a Titan's kit family is "titan"); the Titan hull key still picks her dye
      if (paintChanged) {
        const values = this.paintFor(wrecked || titan ? null : boat.id, boat.rig, wrecked || reserve ? null : boat.brandColor, sailPaintOf(boat, titan ? variant.id : null, reserve && !wrecked));
        prev.basePaint = values; prev.ink = undefined;
        const offset = prev.inst * PAINT_TEXELS * 4;
        const apply = () => {
          values[11] = this.paint[offset + 11];
          this.paint.set(values, offset);
        };
        if (staging) { staging.livePaintChanged = true; staging.commits.push(apply); }
        else { apply(); this.uniforms.uFleetPaint.value.needsUpdate = true; }
      }
      if (prev.source.nullPeg !== boat.nullPeg || reserveChanged) {
        prev.reading = sternLampLit(boat, "under-way"); prev.lit = sternLampLit(boat, "moored");
      }
      prev.reserve = reserve;
      if (prev.titan !== titan) { prev.titan = titan; prev.mastK = titan ? 2 : hash01(boat.id + "#mast"); }
      prev.source = boat;
      return finish(prev);
    }
    const geomFull = this.geomIds.get(variant.id)!;
    const geomLod = this.geomIds.get(`${variant.id}#lod`) ?? geomFull;
    const geomWreck = this.geomIds.get(WRECK_KITS[Math.floor(hash01(boat.id) * 3)]) ?? geomFull;
    const geomCur = wrecked ? geomWreck : geomLod;
    let radius = this.rigRadii.get(variant);
    if (radius == null) {
      radius = this.variantRadius(variant);
      this.rigRadii.set(variant, radius);
    }
    const prop = hullProportions(boat.id);
    const basePaint = this.paintFor(wrecked || titan ? null : boat.id, boat.rig, wrecked || reserve ? null : boat.brandColor, sailPaintOf(boat, titan ? variant.id : null, reserve && !wrecked));
    const rec: BoatRec = {
      propMast: prop.mast, propBeam: prop.beam, basePaint,
      id: boat.id, source: boat, inst: this.addInstance(geomCur), variant, scale, loa, beam: variant.beam * scale,
      geomFull, geomLod, geomWreck, geomCur, wrecked, dead: wrecked,
      swing: 0, heel: 0, stormHeel: 0, hi: 0, px: 0, pz: 0, vx: 0, vz: 0, seen: false,
      phi: hash01(boat.id + "#bob") * Math.PI * 2, slot: -1, brand: new THREE.Color(boat.brandColor), flagBrand: flagPigment(boat.brandColor),
      bollardSlot: null, bow: null, med: false, stern: null, visible: false, dist: 0,
      reading: sternLampLit(boat, "under-way"), lit: sternLampLit(boat, "moored"), flag: 1, flog: 0, row: 0, brail: 0, dox: 0, doz: 0, gyaw: 0, struck: false,
      mastK: titan ? 2 : hash01(boat.id + "#mast"), titan, reserve, cx: 0, cy: 0, cz: 0, r: loa * 0.5, top: variant.top * scale,
      swell: hullSwellCache(), posed: true, visualRadius: radius * scale, sheer: sheerOf(boat.id), glyph: 1,
    };
    if (staging) { staging.allocated.push(rec.inst); mesh.setVisibleAt(rec.inst, false); rec.posed = false; }
    this.paint.set(basePaint, rec.inst * PAINT_TEXELS * 4);
    if (!staging) this.uniforms.uFleetPaint.value.needsUpdate = true;
    return rec;
  }

  /** 07-M6: the harbour tugs' instances (MAX_TUGS, hidden until a tow): a small rowed lighter in plain livery. */
  private placeTugs(): void {
    const v = this.kit?.hulls.get(TUG_KIT), geom = this.geomIds.get(TUG_KIT);
    if (!v || geom == null) return;
    for (let k = 0; k < MAX_TUGS; k++) {
      const inst = this.addInstance(geom);
      this.writePaint(inst, null, v.family, null);
      this.writeData(inst, 1, 0, 0, 0.42, 0.4, 0.36, -1, 0);
      this.writeMotion(inst, 0, 0, 0, 0);
      this.mesh!.setVisibleAt(inst, false);
      this.tugInst.push(inst);
    }
  }
  private tugInst: number[] = [];
  private readonly tugPrevX = new Float32Array(MAX_TUGS);
  private readonly tugPrevZ = new Float32Array(MAX_TUGS);
  private readonly tugSeenPrev = new Uint8Array(MAX_TUGS);
  /** Where each tug was drawn (x, z), for the picker; count = live tugs. */
  readonly tugSeen = { count: 0, x: new Float32Array(MAX_TUGS), z: new Float32Array(MAX_TUGS) };

  /** Pose the live tugs (sim.tugs), their towlines, and their wakes / collars. */
  private poseTugs(sim: HarbourSim | undefined, time: number, dt: number, wake: WakeService | undefined, wakeCollars: WakeCollarService | undefined, wakeRibbons?: WakeRibbonService, focusX = 0, focusZ = 0): void {
    const v = this.kit?.hulls.get(TUG_KIT), T = sim?.tugs, mesh = this.mesh!;
    const n = v && T ? Math.min(T.count, this.tugInst.length) : 0;
    this.tugSeen.count = n;
    for (let k = 0; k < this.tugInst.length; k++) {
      const inst = this.tugInst[k];
      mesh.setVisibleAt(inst, k < n);
      if (k >= n) { this.tugSeenPrev[k] = 0; continue; }
      const x = T!.x[k], z = T!.z[k], h = T!.heading[k];
      this.tugSeen.x[k] = x; this.tugSeen.z[k] = z;
      const sc = TUG_LOA / v!.loa;
      const fx = Math.sin(h), fz = Math.cos(h);
      let spd = 1.8;
      if (this.tugSeenPrev[k]) {
        const vx = (x - this.tugPrevX[k]) / dt, vz = (z - this.tugPrevZ[k]) / dt;
        const v2 = vx * vx + vz * vz;
        spd = v2 < 400 ? Math.abs(vx * fx + vz * fz) : 0;
      }
      this.tugPrevX[k] = x; this.tugPrevZ[k] = z; this.tugSeenPrev[k] = 1;
      const tugBeam = v!.beam * sc;
      if (wake) {
        if (spd > 0.15) wake.stamp(x, z, fx * spd, fz * spd, tugBeam * 0.5, 0.9, TUG_LOA * 0.5, k * 1.7 + 0.5);
        else wake.stamp(x, z, fx * 0.002, fz * 0.002, tugBeam * 0.5, 0.4, TUG_LOA * 0.5, k * 1.7 + 0.5);
      }
      if (wakeRibbons && spd > 0.25) {
        wakeRibbons.pushMoving(inst, x, z, fx * spd, fz * spd, tugBeam * 0.5, TUG_LOA * 0.5, 0.9, focusX, focusZ);
      }
      wakeCollars?.push(x, z, fx, fz, TUG_LOA, tugBeam, spd, 0, 0);
      // she pulls: a slow surge and roll at the oars' rhythm
      this.e.set(Math.sin(time * 3.14 + k) * 0.02, h - Math.PI / 2, Math.sin(time * 1.1 + k) * 0.015, "YZX");
      this.m4.compose(this.v.set(x, this.seaH(x, z), z), this.q.setFromEuler(this.e), this.s.setScalar(sc));
      mesh.setMatrixAt(inst, this.m4);
      const towed = T!.of[k] >= 0 ? this.byId.get(sim!.pose.ids[T!.of[k]]) : undefined;
      if (towed && towed.visible) {
        // the towline: from her stern to the dying hull's bow, sagging between
        const st = this.v.copy(v!.sternCleat).applyMatrix4(this.m4);
        const sx = st.x, sy = st.y, sz = st.z;
        mesh.getMatrixAt(towed.inst, this.m4b);
        const bw = this.v.copy(towed.variant.bowCleat).applyMatrix4(this.m4b);
        this.lines.add(sx, sy, sz, bw.x, bw.y, bw.z, 1);
      }
    }
  }
  private readonly m4b = new THREE.Matrix4();

  /**
   * Dead coins (readings.wrecks) that are not payload boats: hulks beached up the Wreck Cove strand (the
   * sim's wreck slots: the island's beach slots / authored hulks first, then the boneyard), keel buried
   * in dry sand, heeled over 20-35°. The DETAILED_WRECKS biggest by peak cap are full-size hulks on the
   * best slots; the rest lie smaller and further gone along the same beach.
   */
  private placeWrecks(model: HarbourModel, sim: HarbourSim | undefined): void {
    this.wreckAbort?.abort();
    const ctx = this.ctx, mesh = this.mesh;
    if (!ctx || !mesh) return;
    const controller = this.wreckAbort = new AbortController();
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
    const staging: WreckStaging = { instances: [], boards: null, pieces: [], marks: [], lamps: [] };
    const stages = this.stageWrecks(model, sim, staging), preparation = ctx.services.get("preparation");
    const run = async () => {
      let done = false, published = false;
      try {
        while (!done) {
          const slice = (deadline: number) => {
            signal.throwIfAborted();
            do { done = !!stages.next().done; } while (!done && performance.now() < deadline);
          };
          if (preparation) await preparation.submit(slice, { signal }); else slice(Infinity);
        }
        if (preparation && staging.boards) await preparation.stageTexture(staging.boards.texture, { signal });
        signal.throwIfAborted();
        for (const w of this.wreckInst) mesh.deleteInstance(w.inst);
        for (const w of staging.instances) mesh.setVisibleAt(w.inst, true);
        this.wreckInst = staging.instances; this.wrecksPosed = true;
        if (staging.boards) {
          if (this.boards) this.boards.dispose(); else this.uniforms.uBoards.value.dispose();
          this.boards = staging.boards;
          this.uniforms.uBoards.value = staging.boards.texture; this.uniforms.uBoardGrid.value.copy(staging.boards.grid);
          this.covePieces = staging.pieces; this.coveSvc.set(staging.marks);
          const lights = ctx.services.get("lights");
          for (const id of this.coveLights) lights?.remove(id);
          // P0-14: pool-and-bead lanterns only (point 0): the 16 real PointLights stay with the town's lamps
          this.coveLights = lights ? staging.lamps.map((lamp) => lights.add("cove_lantern", lamp, COVE_LAMP)) : [];
          const ground = ctx.services.get("ground");
          this.placeWreath(model.readings.wrecks.filter((w) => !this.liveIds.has(w.id)), (x, z) => ground ? ground.heightAt(x, z) : 0.5);
        }
        published = true;
      } finally {
        stages.return(undefined);
        if (!published) {
          if (this.mesh === mesh && !this.failed) for (const w of staging.instances) mesh.deleteInstance(w.inst);
          staging.boards?.dispose();
        }
      }
    };
    void run().catch((error: unknown) => {
      if (isAbort(error) || signal.aborted || this.mesh !== mesh || this.failed) return;
      this.retryWrecks = true;
      console.warn("[harbour] wreck placement unavailable", error);
    });
  }

  private stageWreck(w: WreckPose, staging: WreckStaging): void {
    this.mesh!.setVisibleAt(w.inst, false);
    this.e.set(w.heel, w.h - Math.PI / 2, w.pitch, "YZX");
    this.m4.compose(this.v.set(w.x, w.y, w.z), this.q.setFromEuler(this.e), this.s.setScalar(w.scale));
    this.mesh!.setMatrixAt(w.inst, this.m4);
    staging.instances.push(w);
  }

  private *stageWrecks(model: HarbourModel, sim: HarbourSim | undefined, staging: WreckStaging): Generator<void> {
    if (this.cove) { yield* this.stageCove(model, sim, staging); return; }
    if (this.coveState !== "done" && this.kit?.manifest.wreck_kit) return; // the v2 cove lands shortly
    const L = sim?.layout;
    const kit = this.kit!;
    const ground = this.ctx?.services.get("ground");
    const taken = new Set<number>();
    if (sim) for (let i = 0; i < sim.pose.count; i++) if (model.boats[i]?.state === "wrecked" && sim.pose.slot[i] >= 0) taken.add(sim.pose.slot[i]);
    const gy = (x: number, z: number) => (ground ? ground.heightAt(x, z) : 0.5);
    // dry, open strand: sand above the waterline, no cliff or bank right over it
    const dry = (x: number, z: number) => {
      const h = gy(x, z);
      if (h < 0.12 || h > 3.2) return false;
      for (let a = -6; a <= 6; a += 3) for (let b = -6; b <= 6; b += 3) if (a * a + b * b <= 36 && gy(x + a, z + b) > h + 2.4) return false;
      return true;
    };
    type Spot = { x: number; z: number; h: number; big: boolean; loa: number };
    const spots: Spot[] = [];
    const near = (x: number, z: number, r: number) => spots.some((q) => Math.hypot(q.x - x, q.z - z) < r + q.loa * 0.3);
    let cx = 0, cz = 0, nc = 0;
    if (L) for (const w of L.wrecks) { cx += L.slots[w].x; cz += L.slots[w].z; nc++; }
    if (nc) { cx /= nc; cz /= nc; }
    if (L) for (const w of L.wrecks) {
      const s = L.slots[w];
      const big = !s.id.startsWith("wreck/bone");
      if (taken.has(w) || !dry(s.x, s.z) || near(s.x, s.z, (big ? L.loa[s.cls] : 6) * 0.3)) continue;
      spots.push({ x: s.x, z: s.z, h: s.heading, big, loa: big ? L.loa[s.cls] : 6 });
    }
    const live = new Set(model.boats.map((b) => b.id));
    const dead = model.readings.wrecks.filter((w) => !live.has(w.id)).sort((a, b) => (b.peakMcap ?? 0) - (a.peakMcap ?? 0));
    // more dry strand round the cove when its own slots run out
    const coast = L?.field?.coast ?? null;
    if (coast && nc && spots.length < dead.length) {
      const cand: Array<{ x: number; z: number; d: number }> = [];
      for (let z = cz - 140; z <= cz + 140; z += 3) {
        yield;
        for (let x = cx - 140; x <= cx + 140; x += 3) {
        const c = coastDistance(coast, x, z);
        if (c < -5 || c > -0.5) continue;
        cand.push({ x, z, d: Math.hypot(x - cx, z - cz) });
        }
      }
      cand.sort((p, q) => p.d - q.d);
      for (const p of cand) {
        yield;
        if (spots.length >= dead.length) break;
        if (near(p.x, p.z, 2.6) || !dry(p.x, p.z)) continue;
        const gx = coastDistance(coast, p.x + 1.5, p.z) - coastDistance(coast, p.x - 1.5, p.z), gz = coastDistance(coast, p.x, p.z + 1.5) - coastDistance(coast, p.x, p.z - 1.5);
        spots.push({ x: p.x, z: p.z, h: Math.atan2(-gx, -gz) + (hash01(`w${p.x},${p.z}`) - 0.5) * 1.4, big: false, loa: 6 });
      }
    }
    // the biggest dead take the best (authored, nearest the cove's heart) spots
    spots.sort((a, b) => b.loa - a.loa || Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
    for (let i = 0; i < Math.min(spots.length, dead.length); i++) {
      const s = spots[i], w = dead[i];
      const detailed = i < DETAILED_WRECKS;
      const kid = WRECK_KITS[(i * 7 + Math.floor(hash01(w.id) * 3)) % 3];
      const geom = this.geomIds.get(kid);
      const prop = kit.props.get(kid);
      if (geom == null || !prop) continue;
      const len = detailed ? Math.max(10, Math.min(16, s.loa * 0.85)) * (0.9 + 0.2 * hash01(w.id + "#s")) : Math.min(6.8, Math.max(4.4, s.loa * 0.6)) * (0.85 + 0.3 * hash01(w.id + "#s"));
      const scale = (len / prop.loa) * (detailed ? wreckScale(w.peakMcap) : 1);
      const inst = this.addInstance(geom);
      this.writePaint(inst, null, "", null);
      const side = hash01(w.id + "#side") < 0.5 ? -1 : 1;
      // the keel half-buried in the sand where she lies: the sand's own height, less the burial
      const sand = Math.min(gy(s.x, s.z), gy(s.x + Math.sin(s.h) * len * 0.3, s.z + Math.cos(s.h) * len * 0.3), gy(s.x - Math.sin(s.h) * len * 0.3, s.z - Math.cos(s.h) * len * 0.3));
      this.stageWreck({
        inst, x: s.x, z: s.z, h: s.h, scale,
        heel: side * (0.3 + 0.24 * hash01(w.id + "#heel")),
        y: sand - (0.18 + 0.22 * hash01(w.id + "#y")) * len * 0.11,
        pitch: 0.03 + 0.07 * hash01(w.id + "#p"), phi: hash01(w.id + "#c") * 6.28,
      }, staging);
      // smaller hulks: further gone, bleached
      const k = detailed ? 0.5 : 0.62;
      this.writeData(inst, 0, 0, 0, k, k, k, -2, 0);
      yield;
    }
  }

  /** The wreck kit v2 into its reserved batch capacity, then the cove is laid out afresh. */
  private async loadCove(): Promise<void> {
    const kit = this.kit, ctx = this.ctx, mesh = this.mesh;
    if (!kit?.manifest.wreck_kit || !ctx || !mesh) { this.coveState = "done"; return; }
    let items: Map<string, WreckItem> | undefined;
    try {
      items = await loadWreckKit(ctx.assets, kit.manifest, new Set(COVE_ITEMS), ctx.services.get("preparation"));
      if (this.failed || this.mesh !== mesh || ctx.signal?.aborted) {
        for (const it of items.values()) { it.full.dispose(); it.bare?.dispose(); }
        return;
      }
      const geometries: Array<[string, THREE.BufferGeometry]> = [];
      for (const it of items.values()) {
        geometries.push([it.id, it.full]);
        if (it.bare) geometries.push([`${it.id}#bare`, it.bare]);
      }
      let cursor = 0;
      const preparation = ctx.services.get("preparation");
      while (cursor < geometries.length) {
        const slice = (deadline: number) => {
          if (this.failed || this.mesh !== mesh || ctx.signal?.aborted) throw new DOMException("Cove disposed", "AbortError");
          do {
            const [id, geometry] = geometries[cursor++];
            this.geomIds.set(id, mesh.addGeometry(geometry));
          } while (cursor < geometries.length && performance.now() < deadline);
        };
        if (preparation) await preparation.submit(slice, { signal: ctx.signal }); else slice(Infinity);
      }
      if (this.failed || this.mesh !== mesh || ctx.signal?.aborted) throw new DOMException("Cove disposed", "AbortError");
      this.cove = items;
    } catch (e) {
      if (items && this.cove !== items) for (const item of items.values()) { item.full.dispose(); item.bare?.dispose(); }
      if (this.failed || ctx.signal?.aborted || isAbort(e)) return;
      console.warn("[harbour] fleet: wreck kit v2 failed, v1 hulks instead", e);
    }
    this.coveState = "done";
    if (this.model) {
      this.placeWrecks(this.model, ctx.services.get("sim"));
    }
  }

  /** Bake the deferred full hulls and replace the LOD placeholders in place (no instance churn, no missing hulls). */
  private async loadFullKit(): Promise<void> {
    if (this.fullState === "done") return;
    const kit = this.kit, ctx = this.ctx, mesh = this.mesh;
    if (!kit || !ctx || !mesh || !ctx.assets) { this.fullState = "done"; return; }
    const preparation = ctx.services.get("preparation");
    let fulls: Map<string, LoadedFullHull> | undefined;
    try {
      fulls = await loadKitFull(ctx.assets, kit, preparation, () => !this.failed && this.mesh === mesh && !ctx.signal?.aborted);
      if (this.failed || this.mesh !== mesh || ctx.signal?.aborted) {
        for (const full of fulls.values()) full.geometry.dispose();
        return;
      }
      const entries = [...fulls.entries()];
      // At most two BatchedMesh geometry upgrades per frame: background, frame-bound slices share one allowance.
      for (let i = 0; i < entries.length; i += 2) {
        if (this.failed || this.mesh !== mesh || ctx.signal?.aborted) {
          for (const [, full] of entries.slice(i)) full.geometry.dispose();
          return;
        }
        const batch = entries.slice(i, i + 2);
        const apply = () => {
          if (this.failed || this.mesh !== mesh || ctx.signal?.aborted) {
            for (const [, full] of batch) full.geometry.dispose();
            return;
          }
          for (const [id, full] of batch) {
            const geometryId = this.geomIds.get(id);
            if (geometryId !== undefined) mesh.setGeometryAt(geometryId, full.geometry);
            const variant = kit.hulls.get(id);
            if (variant) {
              variant.full = full.geometry;
              variant.top = Math.max(variant.top, full.top);
              const radius = this.variantRadius(variant);
              this.rigRadii.set(variant, radius);
              for (const b of this.boats) if (b.variant === variant) { b.top = variant.top * b.scale; b.visualRadius = radius * b.scale; }
            }
          }
        };
        if (preparation) await preparation.submit(apply, { signal: ctx.signal, priority: "background", nextFrame: true });
        else {
          apply();
          if (i + 2 < entries.length && typeof requestAnimationFrame === "function") {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          }
        }
      }
      this.fullState = "done";
    } catch (error) {
      if (fulls) for (const [id, full] of fulls) if (kit.hulls.get(id)?.full !== full.geometry) full.geometry.dispose();
      this.fullState = "done";
      if (this.failed || ctx.signal?.aborted || isAbort(error)) return;
      console.warn("[harbour] fleet: full kit upgrade unavailable, keeping LOD hulls", error);
    }
  }

  /**
   * WRECK COVE v2 (wreck-cove.ts): every dead coin a wreck from the v2 kit on the cove's slots, by peak cap; the
   * top 20 on the memorial arc above the wrack line (their own posts, lanterns lit at dusk), the rest with a post
   * beside the wreck. Nameboards from one canvas atlas; lanterns glow × uLamp and light the sand ('lights').
   */
  private *stageCove(model: HarbourModel, sim: HarbourSim | undefined, staging: WreckStaging): Generator<void> {
    const items = this.cove!, ctx = this.ctx;
    const L = sim?.layout;
    const ground = ctx?.services.get("ground");
    const coast = L?.field?.coast ?? null;
    const taken = new Set<number>();
    if (sim) for (let i = 0; i < sim.pose.count; i++) if (model.boats[i]?.state === "wrecked" && sim.pose.slot[i] >= 0) taken.add(sim.pose.slot[i]);
    // the island's authored cove (P7: every slot carries its rank and wreck kit, plus the memorial arc) when it has
    // one; else the sim's wreck slots, composed here
    type AuthoredSlot = { id: string; class: HullClass; position: [number, number, number]; headingRad: number; rank?: number; kit?: string; scale?: number; sits?: "sand" | "water" };
    const zone = this.layout?.zones.wreckCove as { slots?: AuthoredSlot[]; memorialArc?: Array<{ rank: number; position: [number, number, number]; headingRad: number; scale?: number }>;
      props?: Array<{ kind: string; position: [number, number, number]; headingRad: number; scale?: number; lit?: boolean }> } | undefined;
    const takenIds = new Set([...taken].map((w) => L?.slots[w]?.id));
    const authored = (zone?.slots ?? []).filter((s) => s.rank != null && s.kit && !takenIds.has(s.id));
    const slots: CoveSlot[] = authored.length
      ? authored.map((s) => ({ id: s.id, cls: s.class, x: s.position[0], z: s.position[2], h: s.headingRad, rank: s.rank!, kit: s.kit!, scale: s.scale ?? 1, sits: s.sits === "water" ? "water" : "sand" }))
      : L
        ? L.wrecks.filter((w) => !taken.has(w) && !L.slots[w].id.startsWith("wreck/bone")).map((w) => { const s = L.slots[w]; return { id: s.id, cls: s.cls, x: s.x, z: s.z, h: s.heading }; })
        : (zone?.slots ?? []).map((s) => ({ id: s.id, cls: s.class, x: s.position[0], z: s.position[2], h: s.headingRad }));
    const arc = authored.length ? (zone?.memorialArc ?? []).map((m) => ({ rank: m.rank, x: m.position[0], z: m.position[2], h: m.headingRad, scale: m.scale ?? 2.2 })) : [];
    const live = new Set(model.boats.map((b) => b.id));
    const dead: CoveDead[] = model.readings.wrecks.filter((w) => !live.has(w.id));
    const poly = this.layout?.zones.wreckCove?.polygon ?? [];
    const yaw = THREE.MathUtils.degToRad(this.layout?.camera.presets.overview?.yawDeg ?? 45);
    const env = coast && ground ? {
      coast: (x: number, z: number) => coastDistance(coast, x, z), ground: (x: number, z: number) => ground.heightAt(x, z),
      inside: (x: number, z: number) => poly.length < 3 || inPolygon(poly, x, z), toViewer: [Math.sin(yaw), Math.cos(yaw)] as const,
    } : null;
    const pieces = staging.pieces = composeCove(dead, slots, env, arc);
    // the island's own props (bell, pennants, the warden's hut and lifeboat station, wrack clutter): furniture, no coin
    if (authored.length) for (const p of zone?.props ?? []) {
      if (!items.has(p.kind)) continue;
      pieces.push({ item: p.kind, x: p.position[0], z: p.position[2], h: p.headingRad, scale: p.scale ?? 1, water: false, coin: null, board: false, lit: p.lit === true, rank: -1 });
    }
    staging.boards = yield* EpitaphBoards.stages(dead);
    const boards = staging.boards;
    const gy = (x: number, z: number) => (ground ? ground.heightAt(x, z) : 0.5);
    const sea = this.layout?.seaLevel ?? 0;
    const marks: CoveMark[] = [];
    const now = Date.now();
    for (const p of pieces) {
      const it = items.get(p.item);
      if (!it) continue;
      const wreck = p.coin && p.item !== "wreck_cove_epitaph";
      const geom = this.geomIds.get(wreck && !p.board && it.bare ? `${it.id}#bare` : it.id);
      if (geom == null) continue;
      // baked pose (heel, burial): set on the sand under her (the lowest of her ends and middle), or on the sea
      const half = it.loa * p.scale * 0.32, fx = Math.sin(p.h) * half, fz = Math.cos(p.h) * half;
      // (a sand wreck in the shallows lies awash: her drifted sand and burial under the water)
      const hullTop = wreckHullTop(it);
      const y = it.sits === "water" ? sea : p.water ? sea - waterDraft(hullTop, p.scale) : Math.min(gy(p.x, p.z), (gy(p.x + fx, p.z + fz) + gy(p.x - fx, p.z - fz)) / 2) - 0.05;
      const inst = this.addInstance(geom);
      this.writePaint(inst, null, "", null);
      const board = p.coin && p.board ? boards.slotOf(p.coin.id) : -1;
      // P2-A age patina: the wreck's timber by how long she has lain here (register deathDate); posts and furniture fresh
      const wash = wreck ? wreckPatina(daysSinceDeath(p.coin!.deathDate, now)) : PATINA_FRESH;
      this.writeData(inst, p.lit ? 1 : 0, 0, 0, WRECK_TINT * wash[0], WRECK_TINT * wash[1], WRECK_TINT * wash[2], board >= 0 ? -10 - board : -9, 0);
      this.stageWreck({ inst, x: p.x, z: p.z, h: p.h, scale: p.scale, heel: 0, y, pitch: 0, phi: 0 }, staging);
      // the lantern centre, through the piece's yaw (glTF +x → heading)
      let lamp: [number, number, number] | null = null;
      if (it.light && (!wreck || p.board)) {
        const th = p.h - Math.PI / 2, c = Math.cos(th), sn = Math.sin(th);
        const lx = it.light.x * p.scale, ly = it.light.y * p.scale, lz = it.light.z * p.scale;
        lamp = [p.x + lx * c + lz * sn, y + ly, p.z - lx * sn + lz * c];
      }
      let perch: [number, number, number] | null = null;
      if (wreck && PERCH_ITEMS.has(p.item) && it.loa * p.scale > 6) {
        const tv = topVertex(it.bare ?? it.full), th = p.h - Math.PI / 2, c = Math.cos(th), sn = Math.sin(th);
        perch = [p.x + (tv.x * c + tv.z * sn) * p.scale, y + tv.y * p.scale, p.z + (-tv.x * sn + tv.z * c) * p.scale];
      }
      if (p.coin) {
        const bb = it.full.boundingBox ?? (it.full.computeBoundingBox(), it.full.boundingBox);
        marks.push({ id: p.coin.id, inst, item: p.item, x: p.x, y, z: p.z, h: p.h, scale: p.scale, top: Math.max(1.5, (bb?.max.y ?? 3) * p.scale),
          len: it.loa * p.scale, memorial: !wreck, perch, lamp, lit: p.lit, board, wash });
      }
      if (p.lit && lamp) staging.lamps.push(lamp);
      yield;
    }
    staging.marks = marks;
  }

  /** A fresh wreath at the newest death's post while it is under WREATH_DAYS old (dev: ?wreath=1 forces one). */
  private placeWreath(dead: readonly CoveDead[], gy: (x: number, z: number) => number): void {
    const force = import.meta.env.DEV && new URLSearchParams(location.search).get("wreath") === "1";
    const fresh = force ? freshDeath(dead, Date.now(), Infinity) : freshDeath(dead, Date.now());
    const marks = fresh ? this.coveSvc.marksOf(fresh.id) : [];
    const m = marks.find((mark) => mark.memorial && mark.lamp) ?? marks.find((mark) => mark.lamp);
    const ctx = this.ctx;
    const remove = () => {
      if (!this.wreath) return;
      this.wreath.removeFromParent(); this.wreath.geometry.dispose();
      (this.wreath.material as THREE.Material).dispose(); this.wreath = null;
    };
    if (!m?.lamp || !ctx) { remove(); return; }
    // Same death and placement retains the prepared wreath, including during an in-flight refresh.
    const f = m.h - Math.PI / 2, fx = Math.sin(f), fz = Math.cos(f), k = m.scale * 0.7;
    const x = m.lamp[0] + fx * 0.3 * k, z = m.lamp[2] + fz * 0.3 * k;
    const y = wreathHeight(gy(x, z), this.layout?.seaLevel ?? 0, k, m.lamp[1]);
    const key = `${fresh!.id}:${x}:${y}:${z}:${f}:${k}`;
    if (this.wreath?.userData.preparationKey === key) return;
    remove();
    const w = this.wreath = buildWreath();
    w.userData.preparationKey = key;
    w.scale.setScalar(k); w.position.set(x, y, z); w.rotation.set(-0.3, f, 0, "YXZ");
    w.updateMatrixWorld(); w.matrixAutoUpdate = false;
    const preparation = ctx.services.get("preparation");
    const publish = () => { if (this.ctx === ctx && this.wreath === w && !this.failed) ctx.scene.add(w); };
    if (!preparation) { publish(); return; }
    void preparation.prepareGroup(w).then(publish).catch((error: unknown) => {
      if (this.ctx !== ctx || this.wreath !== w || this.failed) return;
      console.error("[harbour] wreath preparation failed", error);
      publish();
    });
  }

  private placeBuoys(): void {
    const geom = this.geomIds.get(BUOY_KIT);
    if (geom == null) return;
    const g = this.kit?.props.get(BUOY_KIT)?.geometry;
    if (g) {
      if (!g.boundingBox) g.computeBoundingBox();
      this.buoySize = g.boundingBox!.max.y - g.boundingBox!.min.y;
      if (!g.boundingSphere) g.computeBoundingSphere();
      this.buoyReach = g.boundingSphere!.center.length() + g.boundingSphere!.radius;
    }
    for (const m of this.layout!.moorings ?? []) {
      const inst = this.addInstance(geom);
      this.writePaint(inst, null, "", null);
      // E04: weathered ochre (the slot sentinel), not the bright red-and-white of a fairway mark
      this.writeData(inst, 0, 0, 0, 0.45, 0.16, 0.10, BUOY_SLOT);
      this.buoyInst.push({ inst, x: m.position[0], z: m.position[2], phi: hash01(m.id) * 6.28, shown: true, swell: pointSwellCache() });
    }
  }

  // ------------------------------------------------------------------ frame

  async prepareIdle(ctx: EngineContext): Promise<void> {
    const preparation = ctx.services.get("preparation"), mesh = this.mesh, material = this.material;
    if (!preparation || !mesh || !material) return;
    const mats = getHarbourMaterials(ctx);
    const prepare = preparation.prepare as unknown as (
      entries: readonly PreparationEntry[],
      scope: () => () => void,
      signal?: AbortSignal,
      priority?: "background" | "visible",
    ) => Promise<PreparedPrograms>;
    for (const low of [false, true]) {
      const programs = await prepare.call(preparation, [{ root: mesh, camera: ctx.camera, target: () => ctx.composer.inputBuffer, scene: ctx.scene }], () => {
        const restore = mats.preparationScope(low), transparent = material.transparent;
        material.transparent = true;
        return () => { material.transparent = transparent; restore(); };
      }, ctx.signal, "background");
      if (this.failed || this.mesh !== mesh || ctx.signal?.aborted) { programs.dispose(); return; }
      if (programs.status !== "complete") { programs.dispose(); throw new Error("Fleet resume preparation timed out"); }
      this.resumePrograms.push(programs);
    }
  }

  /**
   * Start decorative loading after this frame, in the preparation queue's own post-frame task (not inside the next
   * frame's task, where its request/parse kickoff would lengthen a frame); a lifetime abort drops it.
   */
  private afterFrame(ctx: EngineContext, start: () => void, options: { priority?: "visible" | "background" } = {}): void {
    const preparation = ctx.services.get("preparation");
    const mesh = this.mesh;
    const run = () => { if (!this.failed && this.mesh === mesh && !ctx.signal?.aborted) start(); };
    if (preparation) void preparation.submit(run, { signal: ctx.signal, ...options }).catch((error: unknown) => { if (!isAbort(error)) console.warn("[harbour] decoration start failed", error); });
    else requestAnimationFrame(run);
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (!this.mesh || this.failed) return;
    const decorations = ctx.assets?.decorationsReady === true;
    const frontierFrame = decorations && !this.decorationsSeen;
    if (frontierFrame) this.decorationsSeen = true;
    // B22: first-fleet bytes own the frontier; the Engine opens decoration after a readiness-matched fleet frame (or its
    // base-frame escape for valid-empty/waiting data). B17: logos then upload through the staged preparation queue.
    if (decorations) {
      if (!this.logosAsked) {
        this.logosAsked = true;
        this.afterFrame(ctx, () => {
          void this.atlas?.loadLogos(ctx.services.get("preparation")).catch((error: unknown) => { if (!isAbort(error)) console.warn("[harbour] emblem upload failed", error); });
        });
      }
      // Wreck Cove's kit is also deferred (the cove lies off both default views).
      if (this.coveState === "wait") {
        this.coveState = "loading";
        this.afterFrame(ctx, () => { void this.loadCove(); });
      }
      // Full hulls follow the wreck cove and never join the decorations-ready frame's burst (logos, cove, warmQuality).
      if (!frontierFrame && this.fullState === "wait" && this.coveState === "done") {
        this.fullState = "loading";
        this.afterFrame(ctx, () => { void this.loadFullKit(); }, { priority: "background" });
      }
    }
    const t0 = performance.now();
    const model = ctx.services.get("model");
    const pegLive = pegLampsLive(model?.truth); // D11: analytical stern/anchor lamps need current peg + fleet sources
    const truth = model?.truth, fleetCurrent = truth?.stablecoins?.state === "current";
    // D11: the moment that evidence lapses its lamps go out, ahead of the resume hold below, which keeps drawing the
    // last submitted fleet (lantern glass and riding sprites with it) through a whole path wait. Only on the change.
    if (pegLive !== this.pegLampsShown) {
      this.pegLampsShown = pegLive;
      if (!pegLive) this.dousePegLamps();
    }
    const sim = ctx.services.get("sim");
    // A desired model is never installed from the render callback; DataSystem owns the barrier.
    const presence = sim?.resumeOpacity ?? 1;
    if (this.material) {
      const transparent = presence < 1;
      if (this.material.transparent !== transparent) { this.material.transparent = transparent; this.material.needsUpdate = true; }
      this.material.opacity = presence;
      this.material.depthWrite = !transparent;
    }
    // S16-I8: a returning tab holds the submitted fleet; a fleet DataSystem commits during the hold still takes its
    // first full pose (the sim posed that model at the same barrier), then the hold resumes.
    if (this.lens && this.lensTruth !== this.lensIsCurrent(truth)) this.applyLens(model);
    if (sim?.resumeHolding && !this.needsFullPose) {
      if (this.ring) this.updateRing(frame, ctx, this.viewHeight(ctx) / (2 * Math.tan(THREE.MathUtils.degToRad(ctx.camera.fov) / 2)));
      this.uploadData();
      return;
    }
    this.ocean = ctx.services.get("ocean") ?? null;
    const wake = ctx.services.get("wake");
    const wakeCollars = ctx.services.get("wakeCollars");
    const wakeRibbons = ctx.services.get("wakeRibbons");
    const spray = ctx.services.get("spray");
    const dynPool: DynPoolService | undefined = this.tier === FLEET_TIERS.low ? undefined : ctx.services.get("dynPool");
    const revision = sim?.resumeRevision ?? 0;
    const reconciled = revision !== this.resumeRevision;
    if (reconciled) {
      this.resumeRevision = revision;
      wake?.clear(ctx.renderer);
      for (const b of this.boats) { b.seen = false; b.vx = 0; b.vz = 0; b.dox = 0; b.doz = 0; b.gyaw = 0; b.swell.fill(NaN); }
    }
    const cam = ctx.camera;
    // the rig moved the camera this frame (lookAt leaves its world matrix a frame behind): cull against where it is
    cam.updateMatrixWorld();
    this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const viewH = this.viewHeight(ctx);
    const pxPerM = viewH / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
    // E04 / E27: the print law and the rig's hairline floor work in CSS px (effective DPR: render px per CSS px)
    const resY = ctx.uniforms?.uResolution?.value?.y ?? 0;
    const renderDpr = viewH > 0 && resY > 1 ? resY / viewH : ctx.renderer.getPixelRatio();
    this.uniforms.uFleetScreen!.value.set(viewH, renderDpr);
    const dt = Math.max(1e-3, frame.delta);
    const time = this.time = this.clock ? this.clock.step(dt) : frame.elapsed;
    this.uniforms.uFleetTime.value = time;
    const tier = this.tier;
    // storm: the weather band the sky and the storm mast show (DEWS ALERT and worse)
    const readings = ctx.services.get("readings");
    const stormT = STORM_BY_BAND[readings?.stormBand ?? "CALM"] ?? 0;
    this.storm += (stormT - this.storm) * (1 - Math.exp(-dt * 0.35));
    const storm = this.storm;
    const contactK = contactStrength(storm);
    const ground = ctx.services.get("ground");
    const mesh = this.mesh;
    // E05: nearer than the tier's limit the hulls cast; from FADE_FROM× it their depth thins and contact quads take over
    const handover = contactShare(ctx.rig.distance, tier.shadowDist);
    mesh.castShadow = ctx.rig.distance < tier.shadowDist;
    castFadeUniforms.uHbFleetFade.value = handover;
    const sun = ctx.services.get("sun");
    const contacts = handover > 0 ? sun?.contacts : undefined;
    const shadowFrustum = mesh.castShadow && sun ? fleetShadowFrustum(sun.key) : null;

    const st = this.stats;
    st.full = 0; st.lod = 0; st.visible = 0; st.moving = 0; st.docked = 0; st.wakes = 0;
    this.lines.begin();
    this.fenders?.begin();
    const pose = sim?.pose;
    const n = pose && model && pose.count === model.boats.length ? pose.count : 0;
    const windFrom = sim?.wind.displayFromRad ?? -1;
    this.uniforms.uWind.value = sim?.wind.strength ?? 0.35;
    const slots = sim?.layout.slots;
    const hiK = 1 - Math.exp(-dt * 8);
    const ease = this.ease;
    ease.dt = dt; ease.v = 1 - Math.exp(-dt * 4); ease.heel = 1 - Math.exp(-dt * 1.2); ease.gyaw = 1 - Math.exp(-dt * 2);
    ease.flog = 1 - Math.exp(-dt * 5); ease.row = 1 - Math.exp(-dt * 0.8); ease.brail = 1 - Math.exp(-dt * 0.35);
    ease.reef = 1 - Math.exp(-dt * REEF_RATE); ease.draft = 1 - Math.exp(-dt * DRAFT_RATE); ease.dip = 1 - Math.exp(-dt * DIP_RATE);
    const windReach = 0.08 * Math.abs(this.uniforms.uWind.value);
    const glow = ctx.uniforms.uWindowGlow.value;
    const glowK = THREE.MathUtils.smoothstep(glow, RIDING_GLOW - 0.12, RIDING_GLOW + 0.2);
    this.riding.begin();
    this.flags?.begin();
    // the weather's wind (uWindVec: downwind on the ground plane, length = strength incl. gusts) drives the flags
    const wv = ctx.uniforms.uWindVec?.value;
    const wLen = wv ? Math.hypot(wv.x, wv.y) : 0;
    const flagDownwind = wLen > 1e-3 ? Math.atan2(wv!.x, wv!.y) : windFrom + Math.PI;
    const flagWind = wLen > 1e-3 ? wLen : sim?.wind.strength ?? 0.35;
    // lane MOTION: the shared gust field (F-wind) and the wind's strength (DEWS) that scales what it does
    const gustSvc = ensureGustService(ctx);
    gustSvc.tick(ctx, frame);
    const windK = sim?.wind.strength ?? 0.35;
    const live = this.clock ? this.clock.live : 1;
    const sigReadings = ctx.services.get("readings");
    const reducedMotion = ensureMotionService(ctx).reduced;
    this.mastSignals?.sync(sigReadings?.stormFlags ?? [], dt, reducedMotion);
    if (sim && typeof sim.onEvent === "function" && !this.simEvents) {
      const bt = this.bunting;
      this.simEvents = sim.onEvent((ev) => {
        if (ev.kind === "launch") bt?.launch(ev.id, Date.now());
        else if (ev.kind === "rejoin" && ev.from === "shoals") this.salute(ev.id);
        else if (ev.kind === "docking") { bt?.berthed(ev.id); if (this.byId.get(ev.id)?.titan) this.breakout.set(ev.id, 0); }
      });
    }
    if (sigReadings && sigReadings.version > 0) this.bunting?.sync(sigReadings.maidens, frame.nowMs, dt, reducedMotion, cam.position);
    if (sim && pose) this.mourners(sim, pose, n, dt);

    // v3 Atlas glyph floor (atlas-glyph.ts): with the press on, every live hull swells about her waterline origin as
    // the camera climbs to the Atlas, clamped by her neighbours; her flags, signals, lamps and picking follow
    const glyphMix = this.woodblock ? woodblockAtlasMix(ctx.rig) : 0;
    const glyphOn = atlasGlyphK(glyphMix) > 0;
    if (glyphOn) this.glyphSpacing(pose!, n);
    const glyphEase = 1 - Math.exp(-dt * 6);

    this.mastheads.begin(pose?.ids ?? [], n);
    let posed = 0, wantsFull = false;
    for (let i = 0, bi = 0; i < n && bi < this.boats.length; i++) {
      const b = this.boats[bi];
      if (b.id !== pose!.ids[i]) continue; // a boat without a kit hull was skipped
      bi++;
      // a dead coin under tow (07-M6) is still afloat, canvas struck: she becomes a wreck on the strand
      b.wrecked = b.dead && pose!.event[i] !== EV_TOW;
      const x = pose!.position[i * 3], z = pose!.position[i * 3 + 2], h = pose!.heading[i];
      const ph = pose!.phase[i];
      const moving = ph === PH_CASTING_OFF || ph === PH_SAILING || ph === PH_APPROACHING;
      // a galley rows inside the moles with her canvas brailed up, and sets it once clear of the mouth (07-M2)
      const brail = 1 - GALLEY_BRAIL * this.brailing(b, moving, x, z, dt);
      const sail = pose!.sailState[i] * brail;
      // velocity from the pose itself (robust to astern legs and ?simspeed)
      if (!b.seen) { b.px = x; b.pz = z; b.seen = true; }
      let vx = (x - b.px) / dt, vz = (z - b.pz) / dt;
      if (vx * vx + vz * vz > 900) { vx = 0; vz = 0; } // teleport (re-plan) — no wake streak
      const vk = ease.v;
      b.vx += (vx - b.vx) * vk; b.vz += (vz - b.vz) * vk;
      b.px = x; b.pz = z;

      // rig pose
      const target = b.wrecked ? 0 : targetSwing(h, windFrom, sail);
      b.swing = reconciled ? target : approach(b.swing, target, dt * 0.55);
      // canvas half loose and flogging: adrift to the Shoals, or aground there (07-M7)
      const shoaled = ph === PH_ANCHORED && sim?.slotOf(i)?.kind === "shoals";
      const loose = pose!.event[i] === EV_TO_SHOALS || shoaled;
      const mo = this.motion(b, h, windFrom, sail, moving, target, gustSvc.at(x, z), windK, live, dt, loose);
      // P2-A shipcraft (texel 3; shipcraft.ts): canvas reefed by her DEWS band (current stress), yards braced to the
      // apparent wind, and her Plimsoll draft by 7 d supply momentum; eased, set at once under reduced motion
      const snap = reconciled || reducedMotion;
      const reefT = b.wrecked ? 0 : reefTarget(b.source, truth);
      const reef = b.reef = snap || b.reef === undefined ? reefT : b.reef + (reefT - b.reef) * ease.reef;
      const braceT = moving && !b.wrecked ? yardBrace(h, windFrom, windK, b.vx, b.vz, sail) : 0;
      const brace = b.brace = snap || b.brace === undefined ? braceT : b.brace + (braceT - b.brace) * ease.heel;
      let draftT = b.wrecked || pose!.position[i * 3 + 1] > 0.5 ? 0 : plimsollDraft(b.source, truth);
      // a lighter hull's lift fades out before a bridge, so it never spends the air-draft safety (shipcraft.ts)
      const liftCap = draftT > 0 || (b.draft ?? 0) > 0 ? plimsollLiftCap(bridgeDistance(this.decks, x, z), b.loa) : PLIMSOLL_DRAFT_M;
      draftT = Math.min(draftT, liftCap);
      const draft = b.draft = Math.min(liftCap, snap || b.draft === undefined ? draftT : b.draft + (draftT - b.draft) * ease.draft);
      // in a storm the sail drawing heels her hard over (the sim's heel follows the model's wind); a passing
      // cat's-paw leans her a little further (07-M4)
      const heelT = pose!.heel[i] * brail * (moving ? 1 + 1.3 * storm : 1) + mo.heel;
      if (reconciled) b.heel = heelT;
      else b.heel += (heelT - b.heel) * ease.heel;
      // v3: heavy DEWS wind lays her further over, eased in and out; reduced motion holds her where she lies
      if (this.woodblock && !reducedMotion) {
        const stormT = moving && !b.wrecked ? stormHeel(b.heel, storm, sail) : 0;
        const was = b.stormHeel || 0;
        b.stormHeel = reconciled ? stormT : was + (stormT - was) * ease.heel;
      }
      const hiT = b.id === this.hover ? 1 : b.id === this.selected ? 0.5 : 0;
      b.hi += (hiT - b.hi) * hiK;
      // v3 Atlas glyph: her swell, eased so a passing neighbour's clamp never pops her (1 with the press off)
      const glyphT = glyphOn && !b.wrecked && pose!.position[i * 3 + 1] <= 0.5
        ? atlasGlyphScale(glyphMix, atlasGlyphPeak(b.source.hullClass, b.loa, b.dist > 0 ? pxPerM / b.dist : Infinity), this.glyphCap[bi - 1])
        : 1;
      const glyphWas = b.glyph ?? 1;
      const glyph = b.glyph = reconciled || Math.abs(glyphT - glyphWas) < 1e-3 ? glyphT : glyphWas + (glyphT - glyphWas) * glyphEase;

      // Reject against the whole swell/rig envelope before the five-point sea sample.
      // Launch/wreck ground heights and interaction/debug always take the exact path.
      this.sphere.center.set(x, b.top * 0.4 * glyph, z);
      this.sphere.radius = Math.max(b.loa * 0.55, b.top * 0.55, b.visualRadius + b.top * 0.4) * glyph
        + SWELL_ENVELOPE + Math.abs(mo.surge) + 1.35 * (0.25 + 0.012 * b.loa) + 0.05 + windReach;
      const poseHull = this.needsFullPose || b.wrecked || pose!.position[i * 3 + 1] > 0.5
        || b.id === this.selected || b.id === this.hover || b.hi > 0.05 || this.debug !== null
        || this.frustum.intersectsSphere(this.sphere)
        || (mesh.castShadow && (!shadowFrustum || shadowFrustum.intersectsSphere(this.sphere)));

      // swell: bob, pitch, roll from the sea surface under the hull (big hulls average more)
      const fx = Math.sin(h), fz = Math.cos(h);
      const half = b.loa * 0.4, hb = b.beam * 0.5;
      const sea = this.hullH;
      if (poseHull && this.ocean) this.ocean.hullHeights(x, z, fx * half, fz * half, fz * hb, -fx * hb, sea, moving ? null : b.swell);
      else sea.fill(0);
      const h0 = sea[0], hBow = sea[1], hSt = sea[2], hPort = sea[3], hStb = sea[4];
      const resp = b.wrecked ? 0.12 : Math.min(1, Math.max(0.3, 9 / b.loa));
      const idle = moving ? 0.6 : 1;
      const bob = (h0 * 0.7 + (hBow + hSt) * 0.15) + Math.sin(time * 0.9 + b.phi) * 0.035 * resp * idle;
      // she steers round a neighbour rather than crabbing (07-M8): yaw into the sideways rate of her lane offset
      // and give-way shove (sim pose.drift), forward under way only, at most GIVE_WAY_YAW (history: every frame)
      const dox = pose!.drift[i * 2], doz = pose!.drift[i * 2 + 1];
      const lat = ((dox - b.dox) * -fz + (doz - b.doz) * fx) / dt;
      b.dox = dox; b.doz = doz;
      const fwdV = b.vx * fx + b.vz * fz;
      const yawT = moving && ph === PH_SAILING && fwdV > 0.5 && Math.abs(lat) < 5 ? THREE.MathUtils.clamp(-Math.atan2(lat, fwdV), -GIVE_WAY_YAW, GIVE_WAY_YAW) : 0;
      b.gyaw += (yawT - b.gyaw) * ease.gyaw;
      // 07-M12: on the launching ways her keel rides the slip (seated on the ground, pitched with its slope)
      const onWays = pose!.position[i * 3 + 1] > 0.5 && !!ground;

      // Keep exact picking / screenPosition bounds, swell cache, velocity and rig history even offscreen.
      const cy = bob + draft + b.top * 0.4 * glyph;
      this.sphere.center.set(x, cy, z); this.sphere.radius = Math.max(b.loa * 0.55, b.top * 0.55) * glyph;
      b.cx = x; b.cy = cy; b.cz = z; b.r = this.sphere.radius;
      b.visible = poseHull && this.frustum.intersectsSphere(this.sphere);
      if (contacts && b.visible && !b.wrecked && !onWays) contacts.hull(x, h0, z, h, b.loa * 0.42, b.beam * 0.42, b.variant.bowCleat.y * b.scale, handover);
      if (poseHull !== b.posed) { mesh.setVisibleAt(b.inst, poseHull); b.posed = poseHull; }
      if (poseHull) {
        posed++;
        let pitch = Math.atan2(hBow - hSt, half * 2) * 0.8 * resp + Math.sin(time * 0.7 + b.phi * 1.3) * 0.006 * resp;
        let roll = Math.atan2(hPort - hStb, b.beam) * 0.7 * resp + Math.sin(time * 1.05 + b.phi) * 0.014 * resp * idle;
        // storm: under way she labours (pitching into the seas, rolling); alongside or on her mooring she
        // snubs at her lines, surging back and forth and sheering
        let sx = x, sz = z, sh = h;
        // a cat's-paw (07-M4): under way she surges ahead; on a mooring she drops back on her rode and sheers
        if (!b.wrecked) { sx += fx * mo.surge; sz += fz * mo.surge; sh += mo.yaw; }
        sh += b.gyaw;
        if (storm > 0.01 && !b.wrecked) {
          const k = storm * resp;
          if (moving) {
            pitch = pitch * (1 + 1.4 * storm) + k * (0.07 * Math.sin(time * 1.15 + b.phi * 1.7) + 0.03 * Math.sin(time * 2.3 + b.phi));
            roll = roll * (1 + 1.2 * storm) + k * (0.09 * Math.sin(time * 0.83 + b.phi) + 0.035 * Math.sin(time * 1.9 + b.phi * 2.1));
          } else {
            const ph2 = time * 0.55 + b.phi * 2.3;
            const snub = Math.sin(ph2) + 0.35 * Math.sin(ph2 * 2.1 + 1.3); // a tug, a slack, a sharper tug
            const surge = storm * (0.25 + 0.012 * b.loa) * snub;
            sx += fx * surge; sz += fz * surge;
            sh += storm * 0.06 * Math.sin(time * 0.41 + b.phi * 1.1);
            pitch += k * 0.05 * Math.sin(time * 1.1 + b.phi);
            roll += k * 0.07 * Math.sin(time * 0.9 + b.phi * 1.4);
          }
        }

        // afloat, the launch splash's rebound (sim pose.pitch)
        pitch += pose!.pitch[i];
        if (onWays) {
          const gB = ground!.heightAt(x + fx * half, z + fz * half), gS = ground!.heightAt(x - fx * half, z - fz * half);
          this.e.set(0, h - Math.PI / 2, Math.atan2(gB - gS, half * 2), "YZX");
          this.v.set(x, Math.max(bob, (gB + gS) / 2 + 0.15), z);
        } else if (b.wrecked) {
          // beached: on the sand, keel buried, no swell under her
          this.e.set(b.heel, h - Math.PI / 2, 0.05, "YZX");
          this.v.set(x, (ground ? ground.heightAt(x, z) : 0) - b.beam * 0.22, z);
        } else {
          // (the eased storm heel re-clamped to the room her own heel leaves under STORM_HEEL_MAX)
          const wbHeel = b.stormHeel || 0, room = wbHeel === 0 ? 0 : Math.max(0, STORM_HEEL_MAX - Math.abs(b.heel));
          this.e.set(b.heel + THREE.MathUtils.clamp(wbHeel, -room, room) + roll, sh - Math.PI / 2, pitch, "YZX");
          this.v.set(sx, bob + draft, sz);
        }
        this.q.setFromEuler(this.e);
        // v3: a per-coin mast / beam proportion (proportions.ts: only ever trimmed, so the air draft and
        // footprint envelopes hold); titans, wrecks and the v2 fleet keep the kit's own proportions
        const sc = b.scale * glyph;
        if (this.woodblock && !b.titan && !b.wrecked) this.s.set(sc, sc * b.propMast, sc * b.propBeam);
        else this.s.setScalar(sc);
        this.m4.compose(this.v, this.q, this.s);
        mesh.setMatrixAt(b.inst, this.m4);
      }

      // visibility + LOD by on-screen size
      const dx = cam.position.x - x, dy = cam.position.y - cy, dz = cam.position.z - z;
      b.dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const px = (b.loa / b.dist) * pxPerM;
      if (this.fullState === "wait" && !b.wrecked && (px > tier.lodIn || b.hi > 0.05 || b.id === this.hover || b.id === this.selected)) wantsFull = true;
      let g = b.wrecked ? b.geomWreck : b.geomCur === b.geomFull ? (px < tier.lodOut ? b.geomLod : b.geomFull) : (px > tier.lodIn ? b.geomFull : b.geomLod);
      if (b.hi > 0.05 && !b.wrecked) g = b.geomFull;
      if (g !== b.geomCur) { mesh.setGeometryIdAt(b.inst, g); b.geomCur = g; }
      if (b.visible) { st.visible++; if (g === b.geomFull) st.full++; else st.lod++; }
      // pennants: small hulls strike theirs when small on screen (no speckle across the bay)
      b.flag = b.loa >= 12 ? 1 : b.flag ? (px > 55 ? 1 : 0) : (px > 72 ? 1 : 0);
      // v3 Atlas: a swollen glyph under way keeps her brand pennant flying (the kit pennant: no extra draw)
      if (moving && glyph > ATLAS_PENNANT_GLYPH) b.flag = 1;
      const far = b.hi > 0.05 || b.wrecked ? 0 : 1 - THREE.MathUtils.smoothstep(px, SPAR_FAR, SPAR_NEAR);
      // Analytical shapes and their supporting mast survive decorative flag range and rig culling.
      const signalling = !b.wrecked && b.visible && this.mastSignals?.hull(b.id, this.m4, b.variant.masthead, b.scale * glyph, b.loa, pxPerM / b.dist);
      b.struck = !signalling && !moving && sail < 0.1 && b.mastK < far * STRIKE_SHARE;
      if (!moving && !b.wrecked && !b.struck && !b.titan && b.visible) this.mastheads.set(i, this.lampAt(b.variant.masthead.x, b.variant.masthead.y, b.variant.masthead.z));

      if (this.bunting && !b.wrecked && b.visible && !b.struck && b.dist < tier.flagRange
        && this.bunting.hull(b.id, this.m4, b.variant.bowCleat, b.variant.masthead, b.variant.sternCleat, b.loa, b.brand, time, windK, pxPerM / b.dist) && b.dist < tier.lineRange) {
        const [l0, l1, l2] = this.bunting.line;
        this.lines.add(l0.x, l0.y, l0.z, l1.x, l1.y, l1.z, 1);
        this.lines.add(l1.x, l1.y, l1.z, l2.x, l2.y, l2.z, 1);
      }

      // At rest (docked, moored, at anchor) every hull flies its coin's colours, so a furled fleet still reads coin
      // by coin: a brand burgee with the emblem at the masthead (a titan: a big house flag), never smaller than a few
      // px (the overview: a dot of brand colour over each hull); a struck rig flies it from the stern staff. It
      // replaces the kit's plain pennant. Aground on the Shoals: she keeps her colours and flies the chequered distress
      // flag above them, so the coin still reads.
      // P2-A: the distress ensign goes up at once for an observed active depeg (current peg sources), adrift or aground
      const distress = distressFlying(b.source, pegLive, pose!.event[i] === EV_TO_SHOALS, shoaled, b.reserve, b.wrecked);
      // P2-A silent cortège / homecoming: her colours dip toward half-mast as a tow or a recovered coin passes
      const dipT = !moving && !b.wrecked && !distress ? this.dipAt(x, z, i) : 0;
      const dip = b.dip = reducedMotion || b.dip === undefined ? dipT : b.dip + (dipT - b.dip) * ease.dip;
      if (this.flags && !moving && !b.wrecked && b.visible && b.dist < tier.flagRange) {
        const pxM = pxPerM / b.dist;
        const base = b.titan ? b.loa * 0.3 : THREE.MathUtils.clamp(b.loa * 0.21, 1.3, 4.6);
        // flag law by distance (decorative): a far hull's burgee shrinks with it (≤ 0.3 × LOA below ~25 px of hull), so
        // the Roads read as hulls at anchor, not confetti; the hovered / selected / searched hull keeps the full flag
        const capK = b.titan ? 0.42 : b.hi > 0.05 ? 0.55 : flagCapK(px);
        const minPx = b.hi > 0.05 ? FLAG_HI_MIN_PX : tier.flagMinPx;
        let size = Math.min(Math.max(base, minPx / pxM), b.loa * capK);
        const bk = this.breakout.get(b.id);
        if (bk !== undefined) {
          // a titan home: her house flag breaks out from the hoist (M8e); reduced motion: simply flying
          const k = reducedMotion ? 1 : Math.min(1, bk + dt / BREAKOUT_SEC);
          if (k >= 1) this.breakout.delete(b.id); else this.breakout.set(b.id, k);
          size *= 0.12 + 0.88 * k * k * (3 - 2 * k);
        }
        const v = b.variant;
        if (b.struck) { this.lampAt(v.sternCleat.x * 0.92, v.sternCleat.y, 0); this.v.y += 0.5 + size * 0.72; }
        else {
          this.lampAt(v.masthead.x, v.masthead.y, v.masthead.z); this.v.y += size * 0.68 + (this.mastSignals?.lift(b.id, b.loa) ?? 0);
          // half-mast: down a share of her masthead's height (the distress flag, never dipped, flies alone then)
          if (dip > 1e-3) this.v.y -= dip * HALF_MAST * v.masthead.y * b.scale * glyph;
        }
        // E04: her colours in the harbour's pigment and air; the hovered / selected / searched hull flies them full
        const hiFlag = b.hi > 0.05;
        const style = b.reserve ? FLAG_RESERVE : b.titan ? FLAG_HOUSE : FLAG_BURGEE;
        this.flags.add(this.v.x, this.v.y, this.v.z, size, flagDownwind, Math.atan2(cam.position.x - x, cam.position.z - z), b.slot, b.phi * 3,
          hiFlag ? b.brand : b.flagBrand, style, hiFlag);
        if (distress) {
          // hoisted above her colours (below them the yard and the brailed sail would hide it)
          const dSize = size * 0.7;
          this.flags.add(this.v.x, this.v.y + dSize * 0.72 + 0.15, this.v.z, dSize, flagDownwind, Math.atan2(cam.position.x - x, cam.position.z - z), -1, b.phi * 3 + 0.7, b.brand, FLAG_DISTRESS);
        }
        // 06-F7c a titan flies a long silk vexillum from the truck, above her house flag (decorative)
        if (b.titan && !b.reserve && !distress && !b.struck) {
          this.flags.add(this.v.x, this.v.y + 0.45, this.v.z, b.loa * 0.42, flagDownwind, Math.atan2(cam.position.x - x, cam.position.z - z), -1, b.phi * 3 + 1.3,
            b.hi > 0.05 ? b.brand : b.flagBrand, FLAG_STREAMER, b.hi > 0.05);
        }
        b.flag = 0;
      } else if (this.flags && moving && !b.wrecked && b.visible && b.dist < tier.flagRange) {
        // P2-A under way: the distress ensign at her masthead (adrift, or an observed depeg), and on her chain circuit
        // a courtesy pennant in the crest of the pier she is bound for, at the starboard crosstrees
        const dest = slots && pose!.slot[i] >= 0 ? slots[pose!.slot[i]] : null;
        const courtesy = courtesyFlying(b.source, fleetCurrent, moving, pose!.event[i], pose!.outing[i] === 1, dest);
        const crest = courtesy && dest ? this.crestFor(dest.where) : null;
        if (distress || crest) {
          const pxM = pxPerM / b.dist, v = b.variant, toCam = Math.atan2(cam.position.x - x, cam.position.z - z);
          const size = Math.min(Math.max(THREE.MathUtils.clamp(b.loa * 0.11, 0.8, 2.2), tier.flagMinPx / pxM), b.loa * 0.3);
          if (distress) {
            this.lampAt(v.masthead.x, v.masthead.y, v.masthead.z);
            const dSize = size * 1.2;
            this.flags.add(this.v.x, this.v.y + dSize * 0.72 + 0.15 + (this.mastSignals?.lift(b.id, b.loa) ?? 0), this.v.z, dSize, flagDownwind, toCam, -1, b.phi * 3 + 0.7, b.brand, FLAG_DISTRESS);
          }
          if (crest) {
            this.lampAt(v.masthead.x, v.masthead.y * 0.8, v.beam * 0.2);
            this.flags.add(this.v.x, this.v.y, this.v.z, size, flagDownwind, toCam, -1, b.phi * 3 + 1.9, crest, FLAG_COURTESY);
          }
        }
      }
      if (poseHull) {
        // (v3: the cover, pennant and boot-top take her colours in the earth pigment, outside the One Scarlet band)
        const cover = b.reserve ? RESERVE_LINEN : b.lensCover ?? (this.woodblock ? b.flagBrand : b.brand);
        this.writeData(b.inst, b.wrecked ? 0 : 1 - sail, b.wrecked ? 0 : b.swing, b.hi, cover.r, cover.g, cover.b, b.wrecked ? -2 : b.slot, b.wrecked ? 0 : b.flag, far, b.struck,
          // P0-07: the analytical Shoals bit (the woodblock inversion reads it, not a radius guess: all 20 slots invert)
          shoaled && !b.wrecked);
        // 06-F6: the stern lantern's glass is lit exactly when her stern / riding lamp is (sternLampLit: a peg reading;
        // moored, the hash-picked minority) — the same flag as the riding light below, by day too (dimmed by uLamp)
        const lantern = pegLive && (moving || ph === PH_ANCHORED ? b.reading : b.lit) ? 1 : 0;
        if (b.wrecked) this.writeMotion(b.inst, 0, 0, 0, 0); else this.writeMotion(b.inst, mo.fill, mo.shake, lantern, b.row);
        // P2-A texel 3: brace, reef, the gust's cascade, and the Reserve linen's navToken stencil (fundMeta)
        const nav = b.reserve && !b.wrecked ? b.source.fundMeta?.navToken : null;
        if (b.wrecked) this.writeExtra(b.inst, 0, 0, 0, 0);
        else this.writeExtra(b.inst, brace, reef, mo.gust, nav === true ? STENCIL_NAV : nav === false ? STENCIL_PAR : 0);
      }

      // Decorative glints and reflections only. The riding and analytical lamps below survive on Low.
      if (dynPool && glow > 0.02 && b.titan && !b.wrecked && !onWays && (b.visible || b.dist < 1600)) {
        const tk = decorLampK(x, h0 + 2.5, z, glow);
        if (tk > 0.02) {
          const vid = b.variant.id;
          if (vid === "titan_usdt") {
            const gx = x - fx * b.loa * 0.28, gz = z - fz * b.loa * 0.28, gy = h0 + 3.2;
            dynPool.light(gx, gz, gy, 14, 1.15 * tk, 0.54 * tk, 0.14 * tk);
            dynPool.glint?.(gx, gy, gz, 1.15 * tk, 0.54 * tk, 0.14 * tk, 78, 1.95);
          } else if (vid === "titan_usdc") {
            const gx = x - fx * b.loa * 0.08, gz = z - fz * b.loa * 0.08, gy = h0 + 3.0;
            dynPool.light(gx, gz, gy, 13, 1.10 * tk, 0.56 * tk, 0.16 * tk);
            dynPool.glint?.(gx, gy, gz, 1.10 * tk, 0.56 * tk, 0.16 * tk, 74, 1.90);
          } else if (vid === "titan_usds") {
            const gx = x - fx * b.loa * 0.22, gz = z - fz * b.loa * 0.22, gy = h0 + 5.8;
            dynPool.light(gx, gz, gy, 13.5, 1.35 * tk, 0.56 * tk, 0.11 * tk);
            dynPool.glint?.(gx, gy, gz, 1.35 * tk, 0.56 * tk, 0.11 * tk, 88, 2.05);
          } else if (vid === "titan_xaut") {
            const gy = h0 + 2.4;
            dynPool.light(x, z, gy, 12, 1.25 * tk, 0.62 * tk, 0.12 * tk);
            dynPool.glint?.(x, gy, z, 1.25 * tk, 0.62 * tk, 0.12 * tk, 74, 1.90);
          } else if (vid === "titan_usdg") {
            const g1x = x + fx * b.loa * 0.22, g1z = z + fz * b.loa * 0.22, gy = h0 + 2.6;
            const g2x = x - fx * b.loa * 0.24, g2z = z - fz * b.loa * 0.24;
            dynPool.light(g1x, g1z, gy, 10, 0.95 * tk, 0.46 * tk, 0.12 * tk);
            dynPool.light(g2x, g2z, gy, 10, 0.95 * tk, 0.46 * tk, 0.12 * tk);
            dynPool.glint?.(g1x, gy, g1z, 0.95 * tk, 0.46 * tk, 0.12 * tk, 68, 1.80);
          } else {
            const rad = Math.min(13, Math.max(10, b.loa * 0.48));
            const gx = x - fx * b.loa * 0.25, gz = z - fz * b.loa * 0.25, gy = h0 + 2.6;
            dynPool.light(gx, gz, gy, rad, 1.05 * tk, 0.48 * tk, 0.13 * tk);
            dynPool.glint?.(gx, gy, gz, 1.05 * tk, 0.48 * tk, 0.13 * tk, 72, 1.85);
          }
        }
      }

      // night: under way, masthead + red/green sidelights (+ the stern light); anchored, an anchor light;
      // moored, only some hulls show a dim one. Stern / anchor lamps are lit only with a peg reading: analytical (D11),
      // they show at once (as their lantern glass does), never held back by the lamp round or the arrival beat; the
      // masthead and sidelights are navigation decoration and keep both. v3 woodblock (Laws 3 and 4): no red / green
      // dots and no star glints; a parchment masthead bead and the amber stern / riding lanterns, every one held on the
      // night ladder (riding-lights.ts setLadder): decorative lanterns, the selected or hovered ship one rung up.
      if (glowK > 0.001 && b.visible && !b.wrecked && (moving || (pegLive && ((ph === PH_ANCHORED && b.reading) || b.lit)))) {
        const v = b.variant, rl = this.riding;
        const lampAt = this.lampAt;
        const wb = this.woodblock;
        const cap = b.hi > 0.05 ? WOODBLOCK_NAV_SELECTED_CAP : WOODBLOCK_NAV_CAP;
        if (moving) {
          const dk = dynPool && glow > 0.02 ? decorLampK(x, h0 + 2, z, glow) : 0;
          const mh = lampAt(v.masthead.x, v.masthead.y, v.masthead.z);
          const mc = wb ? WB_LAMP_MAST : LAMP_WARM;
          rl.add(mh.x, mh.y, mh.z, mc.r * 5, mc.g * 5, mc.b * 5, wb ? 0.34 : 0.42, h0, 0.6, false, cap);
          if (dk > 0.02) {
            dynPool!.light(mh.x, mh.z, mh.y, 4.5, mc.r * 0.75 * dk, mc.g * 0.75 * dk, mc.b * 0.75 * dk);
            if (b.dist < 700 && !wb) dynPool!.glint?.(mh.x, mh.y, mh.z, LAMP_WARM.r * 0.95 * dk, LAMP_WARM.g * 0.95 * dk, LAMP_WARM.b * 0.95 * dk, 58, b.titan ? 1.7 : 1.35);
          }
          if (!wb) {
            const bx = v.bowCleat.x * 0.7, by = v.bowCleat.y + 0.55, bz = v.beam * 0.42;
            const pl = lampAt(bx, by, -bz);
            rl.add(pl.x, pl.y, pl.z, LAMP_RED.r * 3.2, LAMP_RED.g * 3.2, LAMP_RED.b * 3.2, 0.3, h0, 0.7);
            if (dk > 0.02) dynPool!.light(pl.x, pl.z, pl.y, 3.8, LAMP_RED.r * 0.65 * dk, LAMP_RED.g * 0.65 * dk, LAMP_RED.b * 0.65 * dk);
            const sl = lampAt(bx, by, bz);
            rl.add(sl.x, sl.y, sl.z, LAMP_GREEN.r * 2.8, LAMP_GREEN.g * 2.8, LAMP_GREEN.b * 2.8, 0.3, h0, 0.7);
            if (dk > 0.02) dynPool!.light(sl.x, sl.z, sl.y, 3.8, LAMP_GREEN.r * 0.55 * dk, LAMP_GREEN.g * 0.55 * dk, LAMP_GREEN.b * 0.55 * dk);
          }
          if (b.reading && pegLive) {
            const sp = lampAt(v.sternLantern.x, v.sternLantern.y, v.sternLantern.z);
            const sc = wb ? WB_LAMP_STERN : LAMP_WARM;
            rl.add(sp.x, sp.y, sp.z, sc.r * 2.2, sc.g * 2.2, sc.b * 2.2, 0.26, h0, 0.8, true, cap);
            if (dynPool && glow > 0.02) dynPool.light(sp.x, sp.z, sp.y, 4.0, sc.r * 0.60 * glowK, sc.g * 0.60 * glowK, sc.b * 0.60 * glowK);
          }
        } else {
          const k = ph === PH_ANCHORED ? 1.3 : 0.65;
          // rig struck far away: the anchor lamp hangs low in the forestay's place, not on thin air; moored, the riding
          // light is her stern lantern (06-F6)
          const mh = ph !== PH_ANCHORED ? lampAt(v.sternLantern.x, v.sternLantern.y, v.sternLantern.z)
            : b.struck ? lampAt(v.bowCleat.x * 0.8, v.bowCleat.y + 1.2, 0) : lampAt(v.masthead.x, v.masthead.y, v.masthead.z);
          const ac = wb ? WB_LAMP_ANCHOR : LAMP_WARM;
          rl.add(mh.x, mh.y, mh.z, ac.r * k, ac.g * k, ac.b * k, ph === PH_ANCHORED ? 0.26 : 0.17, h0, 0.5, true, cap);
          if (dynPool && glow > 0.02) {
            dynPool.light(mh.x, mh.z, mh.y, 4.0, ac.r * 0.48 * glowK, ac.g * 0.48 * glowK, ac.b * 0.48 * glowK);
            if (b.dist < 460 && (b.titan || ph === PH_ANCHORED) && !wb) {
              dynPool.glint?.(mh.x, mh.y, mh.z, LAMP_WARM.r * 0.72 * glowK, LAMP_WARM.g * 0.72 * glowK, LAMP_WARM.b * 0.72 * glowK, 52, b.titan ? 1.45 : 1.15);
            }
          }
        }
      }

      // wake: moving hulls trail a Kelvin wake; moored hulls stamp contact darkening (tiny velocity carries the heading).
      // Only way along the hull's own axis makes a wake: warping sideways onto a quay (the titans) left a hull-wide
      // U of trail foam stamped across the hull.
      const fwd = b.vx * fx + b.vz * fz;
      const bowImpact = b.prevHBow !== undefined ? Math.max(0, (hBow - b.prevHBow) / Math.max(dt, 0.008)) : 0;
      b.prevHBow = hBow;
      if (!b.wrecked && !onWays) {
        if (wake) {
          // the launch's splash: a burst of foam round her as she takes the water (07-M12)
          if (pose!.pitch[i] > 0.04) wake.stamp(x, z, fx * 0.002, fz * 0.002, hb * 2.2, 2, b.loa * 0.8, b.phi);
          if (moving && Math.abs(fwd) > 0.15) {
            wake.stamp(x, z, fx * fwd, fz * fwd, hb, 1, b.loa * 0.5, b.phi);
            wakeRibbons?.pushMoving(b.inst, x, z, fx * fwd, fz * fwd, hb, b.loa * 0.5, 1, ctx.rig?.target?.x ?? 0, ctx.rig?.target?.z ?? 0);
            spray?.pushBow(x, z, fx * fwd, fz * fwd, b.loa * 0.5, Math.abs(fwd), bowImpact + (b.titan ? 0.65 : 0.2), ctx.rig?.target?.x ?? 0, ctx.rig?.target?.z ?? 0);
            st.moving++;
          }
          else if (ph === PH_ANCHORED && !b.reserve) {
            // aground on the Shoals (07-M7): swell-pulsing reef-surf collar clearing the hull silhouette (strength strictly > 1.0)
            const surge = 0.5 + 0.5 * Math.sin(time * 1.4 + b.phi);
            wake.stamp(x, z, fx * 0.002, fz * 0.002, hb * (1.36 + 0.24 * surge), agroundSurfStrength(surge), b.loa * 0.64, b.phi);
          } else if (tier.contact || b.visible) {
            // Attenuate ONLY the green contact-foam channel for hulls backed by an active High-tier WakeCollar,
            // preserving full contactK for storm calm/slick logic and hull shadow/caustic occlusion.
            const hasCollar = Boolean(wakeCollars?.enabled && b.visible);
            const ringScale = hasCollar ? 0.32 + 0.68 * THREE.MathUtils.smoothstep(b.dist, 520, 1080) : 1;
            wake.stamp(x, z, fx * 0.002, fz * 0.002, hb, contactK, b.loa * 0.5, b.phi, ringScale);
          }
          st.wakes++;
        }
        // S-3 wakeCollars: High-only screen-res waterline AO meniscus, bow mustache & galley oar-splash ripples
        if (wakeCollars && (b.visible || moving)) {
          // Same manifest role and deployment as writeMotion, at both hull detail levels.
          const collarKind: 0 | 1 = moving && b.variant.oars && b.row > 0.1 ? 1 : 0;
          const seed = this.paint[b.inst * PAINT_TEXELS * 4 + 11] ?? 0;
          const rawPh = time * Math.PI + seed * 2.1;
          const oarPhase = collarKind === 1 ? rawPh + 0.28 * Math.sin(rawPh) : 0;
          wakeCollars.push(x, z, fx, fz, b.loa, b.beam, moving ? Math.abs(fwd) : 0, collarKind, oarPhase);
          if (collarKind === 1 && spray && b.dist < 140) {
            spray.pushOar(x, z, fx * fwd, fz * fwd, b.beam, b.dist, oarPhase);
          }
        }
      }
      if (ph === PH_DOCKED || ph === PH_MOORED) st.docked++;

      // mooring lines (near the camera only: they are a close-zoom read)
      if (slots && !b.wrecked && b.visible && b.dist < tier.lineRange) {
        const si = pose!.slot[i];
        const s = si >= 0 ? slots[si] : undefined;
        if (s) this.mooringLines(b, s, x, z, pose!.lines[i], bob);
      }
    }

    if (wantsFull && this.fullState === "wait" && this.coveState === "done" && !frontierFrame) {
      this.fullState = "loading";
      this.afterFrame(ctx, () => { void this.loadFullKit(); }, { priority: "background" });
    }
    this.mastSignals?.end();
    this.bunting?.end();
    this.poseTugs(sim, time, dt, wake, wakeCollars, wakeRibbons, ctx.rig?.target?.x ?? 0, ctx.rig?.target?.z ?? 0);

    // hulks lie still on the dry strand (set once: they never move)
    if (!this.wrecksPosed) {
      this.wrecksPosed = true;
      for (const w of this.wreckInst) {
        this.e.set(w.heel, w.h - Math.PI / 2, w.pitch, "YZX");
        this.m4.compose(this.v.set(w.x, w.y, w.z), this.q.setFromEuler(this.e), this.s.setScalar(w.scale));
        mesh.setMatrixAt(w.inst, this.m4);
      }
    }

    // buoys bob on the swell (still under reduced motion); E04: they recede with distance and drop below a few px
    // B19 for the moorings: a buoy outside the view and the light's frustum is neither seen nor casting this frame, so
    // it takes no sea sample; hidden until then, it is posed again the frame it comes back
    const buoyR = this.buoyReach + SWELL_ENVELOPE + 1;
    for (const bu of this.buoyInst) {
      this.sphere.center.set(bu.x, 0, bu.z); this.sphere.radius = buoyR;
      if (!this.frustum.intersectsSphere(this.sphere) && !(mesh.castShadow && (!shadowFrustum || shadowFrustum.intersectsSphere(this.sphere)))) {
        if (bu.shown) { bu.shown = false; mesh.setVisibleAt(bu.inst, false); }
        continue;
      }
      const y = this.seaH(bu.x, bu.z, bu.swell);
      const d = Math.hypot(cam.position.x - bu.x, cam.position.y - y, cam.position.z - bu.z);
      const k = buoyScale(d, pxPerM / d, this.buoySize);
      if ((k > 0) !== bu.shown) { bu.shown = k > 0; mesh.setVisibleAt(bu.inst, bu.shown); }
      if (!bu.shown) continue;
      this.e.set(Math.sin(time * 1.3 + bu.phi) * 0.06, bu.phi, Math.sin(time * 1.1 + bu.phi * 2) * 0.06, "YZX");
      this.m4.compose(this.v.set(bu.x, y - 0.05, bu.z), this.q.setFromEuler(this.e), this.s.setScalar(k));
      mesh.setMatrixAt(bu.inst, this.m4);
    }

    // rope colour follows the light
    const u = ctx.uniforms;
    const light = this.v.set(
      u.uHemiSky.value.r * 1.6 + u.uSunColor.value.r * 0.12,
      u.uHemiSky.value.g * 1.6 + u.uSunColor.value.g * 0.12,
      u.uHemiSky.value.b * 1.6 + u.uSunColor.value.b * 0.12,
    );
    this.lines.end(this.ropeLight.setRGB(Math.min(1, light.x), Math.min(1, light.y), Math.min(1, light.z)), tier.lineRange);
    this.fenders?.end();
    this.riding.end(glowK, Math.min(1, (sim?.wind.strength ?? 0.35) * 1.4));
    if (this.flags) {
      const dim = 1 - 0.72 * u.uNight.value;
      const fl = this.flagLight.setRGB(
        Math.min(1.1, u.uHemiSky.value.r * 1.1 + u.uSunColor.value.r * 0.42) * dim,
        Math.min(1.1, u.uHemiSky.value.g * 1.1 + u.uSunColor.value.g * 0.42) * dim,
        Math.min(1.1, u.uHemiSky.value.b * 1.1 + u.uSunColor.value.b * 0.42) * dim,
      );
      this.flags.end(fl, flagWind);
    }
    this.uploadData();

    this.updateRing(frame, ctx, pxPerM);
    this.updateCustody(ctx, dt, reducedMotion);
    this.hoverLantern.update(ctx, this.hover ? this.byId.get(this.hover) : undefined, frame.delta);
    // Clear against the boats this fleet could install (a missing kit variant must not force full posing forever);
    // fleet-frame still reports the actual posed count, so the reveal compares it with readiness honestly.
    if (this.needsFullPose && posed === this.boats.length) {
      this.needsFullPose = false;
      this.drawnRevision = this.modelRevision; this.drawnBoats = posed;
    }
    this.fleetFrame.revision = this.modelRevision;
    this.fleetFrame.boats = posed;
    this.fleetFrame.drawn = this.drawnRevision === this.modelRevision ? this.drawnBoats : posed;
    ctx.services.set("fleet-frame", this.fleetFrame);
    this.cpuMs += (performance.now() - t0 - this.cpuMs) * 0.1;
    if (this.debug) this.updateDebug(frame, ctx, sim);
  }

  /**
   * The wind in her canvas and the oars (lane MOTION; decorative, scaled by DEWS wind strength only):
   * 07-M1 luff head to wind, 06-F2 belly (+ the gust's breath) and flog through a tack, 07-M4 the gust's heel and
   * surge, 06-F3 a galley's oars out while she is under way. Reduced motion (live → 0): no shake; the belly holds.
   */
  private motion(b: BoatRec, h: number, windFrom: number, sail: number, moving: boolean, target: number, g: number, windK: number, live: number, dt: number, loose: boolean): { fill: number; shake: number; heel: number; surge: number; yaw: number; gust: number } {
    const o = this.mo;
    const rel = Math.abs(wrapAngle(windFrom - h)); // 0 head to wind … π running
    const luff = moving ? sail * (1 - THREE.MathUtils.smoothstep(rel, 0.5, 0.78)) : 0;
    // a tack or gybe: the boom crossing over (target on the other side, or still near the centre line)
    const tacking = moving && sail > 0.3 && (target * b.swing < 0 || (Math.abs(b.swing) < 0.12 && Math.abs(target) > 0.15));
    const ease = this.ease.dt === dt ? this.ease : null;
    b.flog += ((tacking ? sail : 0) - b.flog) * (ease ? (tacking ? ease.flog : ease.heel) : 1 - Math.exp(-dt * (tacking ? 5 : 1.2)));
    const gk = g * (0.35 + 0.65 * windK);
    o.fill = moving ? sail * (1 - 0.75 * luff) * (0.5 + 0.3 * windK + 0.45 * gk) : sail * (0.12 + 0.3 * gk);
    o.shake = live * Math.min(1, Math.max(0.5 * luff, b.flog, loose ? 0.75 : 0));
    if (loose) o.fill = sail * (0.15 + 0.2 * gk);
    const sa = Math.sin(windFrom - h);
    o.heel = moving ? sa * Math.abs(sa) * sail * gk * 0.05 : 0;
    o.surge = moving ? 0.25 * gk * sail : -0.35 * gk;
    o.yaw = moving ? 0 : 0.04 * gk * (b.sheer ??= sheerOf(b.id));
    // P2-A: the cat's-paw running fore to aft through set canvas (the cascade's strength; reduced motion: none)
    o.gust = moving ? live * Math.min(1, gk) * sail : 0;
    b.row += ((b.variant.oars && moving ? 1 : 0) - b.row) * (ease ? ease.row : 1 - Math.exp(-dt * 0.8));
    return o;
  }
  private readonly mo = { fill: 0, shake: 0, heel: 0, surge: 0, yaw: 0, gust: 0 };
  /** This frame's easing factors (1 − e^(−k·dt)), shared by every hull's histories. */
  private readonly ease = { dt: -1, v: 0, heel: 0, gyaw: 0, flog: 0, row: 0, brail: 0, reef: 0, draft: 0, dip: 0 };

  /** 07-M2: how far a galley's canvas is brailed (0..1, eased): she is under way inside a harbour's waters. */
  private brailing(b: BoatRec, moving: boolean, x: number, z: number, dt: number): number {
    if (!b.variant.oars) return 0;
    if (!this.harbours && this.layout) this.harbours = seaZones(this.layout).filter((zn) => zn.kind === "harbour").map((zn) => zn.polygon);
    let inside = false;
    const harbours = this.harbours;
    if (moving && harbours) for (let k = 0; k < harbours.length && !inside; k++) inside = inPoly(x, z, harbours[k]);
    b.brail += ((inside ? 1 : 0) - b.brail) * (this.ease.dt === dt ? this.ease.brail : 1 - Math.exp(-dt * 0.35));
    return b.brail;
  }
  private harbours: Array<readonly [number, number][]> | null = null;

  /**
   * P2-A silent cortège and homecoming salute (sim events only, no reading): this frame's hulls under tow to the cove
   * (EV_TOW behind a tug), and the coins rejoining from the Shoals (their salute held SALUTE_SEC after the rejoin
   * voyage ends). No allocation: fixed buffers.
   */
  private mourners(sim: HarbourSim, pose: NonNullable<HarbourSim["pose"]>, n: number, dt: number): void {
    this.cortegeN = 0;
    const T = sim.tugs;
    if (T) for (let k = 0; k < T.count && this.cortegeN < MAX_TUGS; k++) {
      const of = T.of[k];
      if (of < 0 || of >= n || pose.event[of] !== EV_TOW) continue;
      this.cortegeX[this.cortegeN] = pose.position[of * 3]; this.cortegeZ[this.cortegeN] = pose.position[of * 3 + 2]; this.cortegeN++;
    }
    this.saluteN = 0;
    for (let k = 0; k < SALUTES; k++) {
      const id = this.saluteIds[k];
      if (!id) continue;
      const si = typeof sim.indexOf === "function" ? sim.indexOf(id) : -1;
      if (si < 0 || si >= n || (pose.event[si] !== EV_REJOIN && (this.saluteT[k] -= dt) <= 0)) { this.saluteIds[k] = null; continue; }
      const m = this.saluteN++;
      this.saluteX[m] = pose.position[si * 3]; this.saluteZ[m] = pose.position[si * 3 + 2]; this.saluteIdx[m] = si;
    }
  }

  /** A coin recovered from the Shoals is coming home: her berth neighbours dip their colours as she passes. */
  private salute(id: string): void {
    let free = -1;
    for (let k = 0; k < SALUTES; k++) {
      if (this.saluteIds[k] === id) { free = k; break; }
      if (free < 0 && !this.saluteIds[k]) free = k;
    }
    if (free < 0) {
      free = 0;
      for (let k = 1; k < SALUTES; k++) if (this.saluteT[k] < this.saluteT[free]) free = k;
    }
    this.saluteIds[free] = id; this.saluteT[free] = SALUTE_SEC;
  }

  /** How far a hull at rest at (x, z) dips her colours (0..1): mourning a passing tow, or saluting a homecoming. */
  private dipAt(x: number, z: number, i: number): number {
    let d = 0;
    for (let k = 0; k < this.cortegeN; k++) d = Math.max(d, cortegeDip(Math.hypot(x - this.cortegeX[k], z - this.cortegeZ[k])));
    for (let k = 0; k < this.saluteN; k++) {
      if (this.saluteIdx[k] === i) continue;
      d = Math.max(d, SALUTE_DIP * cortegeDip(Math.hypot(x - this.saluteX[k], z - this.saluteZ[k]), SALUTE_RADIUS_M));
    }
    return d;
  }

  /** A pier's crest pigment (identity service, flagPigment-capped), by the slot's `where` (its pier id); cached. */
  private crestFor(where: string): THREE.Color | null {
    let c = this.crestPigment.get(where);
    if (c !== undefined) return c;
    const pier = this.piers.get(where), chains = this.ctx?.services.get("identity")?.chains;
    if (!chains) return null; // not loaded yet: ask again next frame
    const crest = pier ? chains[chainSlug(pier.chain)] : undefined;
    c = crest?.color ? flagPigment(crest.color) : null;
    this.crestPigment.set(where, c);
    return c;
  }

  /**
   * P2-A reverse custody threads: the selected core coin's stitched thread to every Reserve fund whose backing names
   * her (the store's line draws the fund → coin direction). Made on first need; one RouteLine; re-read every 0.5 s.
   */
  private updateCustody(ctx: EngineContext, dt: number, reduced: boolean): void {
    const sel = this.selected, funds = sel ? this.custodyFunds.get(sel) : undefined;
    if (!funds && !this.custody) return;
    if (!this.custody) this.custody = new RouteLine(ctx, (id) => this.custodyRead(id));
    const sim = ctx.services.get("sim");
    const i = sel && funds && sim && typeof sim.indexOf === "function" ? sim.indexOf(sel) : -1;
    this.custody.show(i >= 0 ? sel : null);
    if (i >= 0) { this.custodyAt[0] = sim!.pose.position[i * 3]; this.custodyAt[1] = sim!.pose.position[i * 3 + 2]; }
    this.custody.update(dt, !ctx.rig.gliding, reduced, i >= 0 ? this.custodyAt : null);
  }

  /** The custody itinerary, rebuilt only when a hull on it has moved more than half a metre. */
  private custodyRead(id: string): Itinerary | null {
    const sim = this.ctx?.services.get("sim"), funds = this.custodyFunds.get(id);
    if (!sim || !funds) return null;
    const n = funds.length + 1, cache = this.custodyCache;
    const at = (k: number, axis: 0 | 2) => { const j = sim.indexOf(k === 0 ? id : funds[k - 1]); return j >= 0 ? sim.pose.position[j * 3 + axis] : NaN; };
    if (cache && cache.id === id && cache.coords.length === n * 2) {
      let same = true;
      for (let k = 0; k < n && same; k++) same = Math.abs(cache.coords[k * 2] - at(k, 0)) <= 0.5 && Math.abs(cache.coords[k * 2 + 1] - at(k, 2)) <= 0.5;
      if (same) return cache.it;
    }
    const coords = new Float64Array(n * 2);
    for (let k = 0; k < n; k++) { coords[k * 2] = at(k, 0); coords[k * 2 + 1] = at(k, 2); }
    const it = custodyItinerary(id, funds, sim.pose, (k) => sim.indexOf(k));
    this.custodyCache = { id, coords, it };
    return it;
  }

  /**
   * D11: every hull's lantern glass dark (uFleetData texel 2 .z, uploaded now) and the submitted analytical riding
   * sprites out; the next full pose re-lights them from the evidence.
   */
  private dousePegLamps(): void {
    for (const b of this.boats) this.writeDatum((b.inst * FLEET_DATA_TEXELS + 2) * 4 + 2, 0);
    this.uploadData();
    this.riding.douseAnalytic();
    this.flags?.douseDistress();
  }

  /** uFleetData texel 2 (F-fleet3, fleet-material): sail fill, shake, lantern lit (reserved), oar stroke. */
  private writeMotion(inst: number, fill: number, shake: number, lit: number, row: number): void {
    const o = (inst * FLEET_DATA_TEXELS + 2) * 4;
    this.writeDatum(o, fill); this.writeDatum(o + 1, shake); this.writeDatum(o + 2, lit); this.writeDatum(o + 3, row);
  }

  /**
   * uFleetData texel 3 (P2-A shipcraft, pose.ts / fleet-motion-glsl): yard brace (rad), reefed canvas (0..1, DEWS),
   * the gust's strength for the fore-to-aft cascade (0..1), and the Reserve linen's navToken stencil (pose.ts STENCIL_*).
   */
  private writeExtra(inst: number, brace: number, reef: number, gust: number, stencil: number): void {
    const o = (inst * FLEET_DATA_TEXELS + 3) * 4;
    this.writeDatum(o, brace); this.writeDatum(o + 1, reef); this.writeDatum(o + 2, gust); this.writeDatum(o + 3, stencil);
  }

  // ------------------------------------------------------------------ P2-A chart lenses

  /** The opt-in chart lens (chart-lens.ts) in force, or null. */
  get chartLens(): ChartLens | null { return this.lens; }
  /** Re-ink the fleet's cloth by one reading (null: her own colours). Applied now and on each model install, never per frame. */
  setChartLens(lens: ChartLens | null): void {
    if (lens === this.lens) return;
    this.lens = lens;
    this.applyLens(this.ctx?.services.get("model") ?? this.model);
  }
  private lens: ChartLens | null = null;

  private lensTruth = false;
  private lensIsCurrent(truth: HarbourModel["truth"] | undefined): boolean {
    if (this.lens === "grade") return truth?.safetyGrades?.state === "current";
    return truth?.stablecoins?.state === "current" && (this.lens !== "flow" || truth.mintBurn?.state === "current");
  }

  /** Every hull's paint under the lens in force (or her own, the lens cleared). */
  private applyLens(model: HarbourModel | null | undefined): void {
    this.lensTruth = this.lensIsCurrent(model?.truth);
    const lens = this.lens, ev = lens ? lensEvidence(model) : null;
    let dirty = false;
    for (const b of this.boats) {
      const ink = lens && ev && !b.dead && !b.reserve ? lensInk(lens, b.source, ev) : null;
      if (b.ink === ink) continue;
      b.ink = ink;
      const offset = b.inst * PAINT_TEXELS * 4;
      const row = this.paint.subarray(offset, offset + PAINT_TEXELS * 4);
      b.basePaint[11] = row[11];
      row.set(b.basePaint);
      if (ink) {
        inkPaint(row, ink, this.woodblock);
        (b.lensCover ??= new THREE.Color()).setRGB(...ink.cloth3);
      } else b.lensCover = null;
      const cover = b.reserve ? RESERVE_LINEN : b.lensCover ?? (this.woodblock ? b.flagBrand : b.brand);
      const rgb = b.inst * FLEET_DATA_TEXELS * 4 + 4;
      this.writeDatum(rgb, cover.r); this.writeDatum(rgb + 1, cover.g); this.writeDatum(rgb + 2, cover.b);
      dirty = true;
    }
    if (dirty) this.uniforms.uFleetPaint.value.needsUpdate = true;
  }

  /**
   * Lines from the sim's `lines` (0..1): thrown from the deck once she is in (bow line, then stern line,
   * then the spring), arcing over and dropping into their sag on the bollard; hauled back aboard before
   * she casts off.
   */
  private mooringLines(b: BoatRec, s: NonNullable<HarbourSim["layout"]["slots"][number]>, x: number, z: number, lines: number, bob: number): void {
    const v = b.variant, sc = b.scale;
    if (s.kind === "berth") {
      if (b.bollardSlot !== s) {
        b.bollardSlot = s;
        const fx = Math.sin(s.heading), fz = Math.cos(s.heading);
        const sx = -fz, sz = fx; // starboard (-cos h, sin h)
        const pier = this.piers.get(s.id.split("/")[0]);
        const bx = s.x + fx * (v.bowCleat.x * sc + b.loa * 0.25) + sx * v.bowCleat.z * sc, bz = s.z + fz * (v.bowCleat.x * sc + b.loa * 0.25) + sz * v.bowCleat.z * sc;
        const tx = s.x + fx * (v.sternCleat.x * sc - b.loa * 0.25), tz = s.z + fz * (v.sternCleat.x * sc - b.loa * 0.25);
        b.bow = bollardFor(this.layout!, pier, bx, bz, Math.max(8, b.loa * 0.6));
        b.stern = bollardFor(this.layout!, pier, tx, tz, Math.max(8, b.loa * 0.6));
        // bow-in to a quay with nothing alongside (a Mediterranean berth): two crossed bow lines to the
        // quay and a lazy line from the stern down to its mooring block, never a rope across the water
        const side = bollardFor(this.layout!, pier, s.x + sx * b.beam * 0.9, s.z + sz * b.beam * 0.9, b.beam * 0.6);
        b.med = s.mode === "finger" && !side && !!b.bow;
        if (b.med && b.bow) {
          // her bollard sits on the quay dead ahead of the bow (one per berth): both bow lines go to it
          b.bow = bollardFor(this.layout!, pier, s.x + fx * (b.loa * 0.5 + 1.2), s.z + fz * (b.loa * 0.5 + 1.2), Math.max(8, b.loa * 0.6)) ?? b.bow;
          b.stern = [s.x - fx * b.loa * 1.25, -0.6, s.z - fz * b.loa * 1.25];
        }
      }
      // never a line stretched to a berth she is not at (stale holds, re-plans)
      const d = Math.hypot(x - s.x, z - s.z);
      const near = 1 - THREE.MathUtils.smoothstep(d, b.loa * 0.25, b.loa * 0.9);
      if (near <= 0 || lines <= 0.001) return;
      const kb = Math.min(near, THREE.MathUtils.smoothstep(lines, 0, 0.4));
      const kt = Math.min(near, THREE.MathUtils.smoothstep(lines, 0.3, 0.72));
      if (b.bow && kb > 0) {
        if (b.med) {
          // a Mediterranean berth: port and starboard bow lines in a V to her bollard, the second a beat later
          for (let k = -1; k <= 1; k += 2) {
            const kk = k < 0 ? kb : Math.max(0, (kb - 0.25) / 0.75);
            if (kk <= 0) continue;
            this.v.set(v.bowCleat.x * 0.86, v.bowCleat.y, v.beam * 0.3 * k).applyMatrix4(this.m4);
            this.lines.throwLine(this.v.x, this.v.y, this.v.z, b.bow[0], b.bow[1], b.bow[2], kk);
          }
        } else { this.v.copy(v.bowCleat).applyMatrix4(this.m4); this.lines.throwLine(this.v.x, this.v.y, this.v.z, b.bow[0], b.bow[1], b.bow[2], kb); }
      }
      if (b.stern && kt > 0) { this.v.copy(v.sternCleat).applyMatrix4(this.m4); this.lines.throwLine(this.v.x, this.v.y, this.v.z, b.stern[0], b.stern[1], b.stern[2], kt); }
      // fenders over the side once she is in (alongside: the quay side; in a slip: both sides)
      if (this.fenders && b.dist < this.tier.fenderRange) {
        let side = 0;
        if (s.mode === "alongside" && s.warp) side = -s.warp[0] * -Math.cos(s.heading) + -s.warp[1] * Math.sin(s.heading) > 0 ? 1 : -1;
        this.fenders.add(this.m4, v.loa, v.beam / 2, v.bowCleat.y, side, THREE.MathUtils.smoothstep(lines, 0.1, 0.5) * near, b.phi + this.time * 0.8);
      }
      // alongside: a spring from amidships aft to the stern bollard, made fast last
      if (s.mode === "alongside" && b.stern) {
        const ks = Math.min(near, THREE.MathUtils.smoothstep(lines, 0.66, 1));
        this.v.set(v.bowCleat.x * 0.25, v.bowCleat.y, v.bowCleat.z).applyMatrix4(this.m4);
        if (ks > 0) this.lines.throwLine(this.v.x, this.v.y, this.v.z, b.stern[0], b.stern[1], b.stern[2], ks);
      }
      return;
    }
    if (s.swing > 0) {
      const d = Math.hypot(x - s.x, z - s.z);
      const k = Math.min(1 - THREE.MathUtils.smoothstep(d, s.swing + b.loa * 0.35, s.swing + b.loa * 1.4), THREE.MathUtils.smoothstep(lines, 0, 0.6));
      if (k <= 0) return;
      this.v.copy(v.bowCleat).applyMatrix4(this.m4);
      // a buoy ring for moorings; the anchor rode enters the water for the far anchorage, Reserve Anchorage and the Shoals
      const ay = s.kind === "mooring" ? bob + 0.85 : bob - 0.1;
      this.lines.add(s.x, ay, s.z, this.v.x, this.v.y, this.v.z, k);
    }
  }

  // ------------------------------------------------------------------ selection ring

  private makeRing(): THREE.Mesh {
    const mat = createSelectionRingMaterial(this.uniforms.uFleetScreen!);
    // a unit quad in its own xy (vQ), laid flat on the water
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const m = new THREE.Mesh(g, mat);
    m.rotation.x = -Math.PI / 2;
    m.name = "harbour-selection-ring";
    m.renderOrder = 3;
    m.frustumCulled = false;
    m.visible = false;
    return m;
  }

  private updateRing(frame: FrameState, ctx: EngineContext, pxPerM: number): void {
    const ring = this.ring;
    if (!ring) return;
    const b = this.selected ? this.byId.get(this.selected) : undefined;
    // (or a selected wreck in the cove: the ring on the sand round her)
    const w = b ? null : this.coveSvc.selectedMark();
    this.ringK += ((b || w ? 1 : 0) - this.ringK) * (1 - Math.exp(-frame.delta * 5));
    ring.visible = this.ringK > 0.01 && !!(b || w);
    if (!ring.visible) return;
    if (b) {
      const ocean = ctx.services.get("ocean");
      const y = (ocean ? ocean.heightAt(b.cx, b.cz) : 0) + 0.3;
      ring.position.set(b.cx, y, b.cz);
    } else if (w) {
      ring.position.set(w.x, w.y + 0.45, w.z);
    }
    // Keep the four points clear of the smallest hulls even at overview.
    const minRadius = 24 * ctx.camera.position.distanceTo(ring.position) / pxPerM;
    ring.scale.setScalar(Math.max(minRadius, 4, b ? b.loa * 0.66 : w!.len * 0.62));
    const m = ring.material as THREE.ShaderMaterial;
    m.uniforms.uK.value = this.ringK;
    // One Scarlet strictly for distress (an observed depeg); DEWS Alert+ the calm ochre warning; else brass; Law 4 by night
    const src = b && !b.wrecked ? b.source as Boat | undefined : undefined, truth = ctx.services.get("model")?.truth;
    const hex = ringAlarm(src, truth) ? ALARM_SCARLET_BAND.canonicalHex : ringWarning(src, truth) ? SELECTION_RING_WARNING : SELECTION_RING_BRASS;
    nightCapped((m.uniforms.uColor.value as THREE.Color).set(hex), NIGHT_LUMINANCE_LADDER.selectionRing, ctx.uniforms.uNight.value);
  }

  // ------------------------------------------------------------------ picking

  private updateHeroes(): void {
    const coins = [this.hover, this.selected].flatMap((id) => {
      const boat = id ? this.byId.get(id) : undefined;
      return boat ? [boat.source] : [];
    });
    void this.atlas?.setHeroes(coins, this.ctx?.services.get("preparation")).catch((error: unknown) => { if (!isAbort(error)) console.warn("[harbour] inspection emblem unavailable", error); });
  }

  private pickingService(): PickingService {
    const ray = new THREE.Ray();
    const ndc = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    const sph = new THREE.Sphere();
    const segB = new THREE.Vector3(), pOnRay = new THREE.Vector3(), pOnSeg = new THREE.Vector3();
    const toNdc = (clientX: number, clientY: number): boolean => {
      const r = this.canvasRect();
      if (r.width <= 0 || r.height <= 0) return false;
      ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1, 0.5);
      return true;
    };
    const lensOf = () => this.lens;
    return {
      hullVariant: (id) => this.byId.get(id)?.variant.id,
      setChartLens: (lens) => this.setChartLens(lens),
      get chartLens() { return lensOf(); },
      pick: (cx, cy) => {
        const ctx = this.ctx;
        if (!ctx || !toNdc(cx, cy)) return null;
        const cam = ctx.camera;
        ray.origin.copy(cam.position);
        ray.direction.copy(ndc).unproject(cam).sub(cam.position).normalize();
        let best: PickHit | null = null, bestT = Infinity, bestProximity = Infinity;
        // The archipelago's exact BVH (arch piers, crags, roofs) when present, else the height field: a hull hidden
        // behind Heptastadion stone is never picked through it, and the height field can never overrule the BVH.
        const occluders = occlusionSources(ctx);
        for (const b of this.boats) {
          if (!b.visible) continue;
          // a slim capsule-ish test: the hull sphere, shrunk toward the mast line for long hulls
          sph.center.set(b.cx, b.cy, b.cz); sph.radius = Math.max(b.r * 0.75, 3);
          const hit = ray.intersectSphere(sph, tmp);
          if (!hit || isPointOccluded(occluders, cam.position, tmp.x, tmp.y, tmp.z)) continue;
          const t = tmp.distanceTo(ray.origin);
          const proximity = Math.sqrt(ray.distanceSqToPoint(sph.center)) / Math.max(1, cam.position.distanceTo(sph.center));
          if (proximity < bestProximity || (proximity === bestProximity && (t < bestT || (t === bestT && b.id < (best?.id ?? ""))))) {
            bestProximity = proximity; bestT = t; best = { kind: "boat", id: b.id };
          }
        }
        if (best) return best;
        for (const lm of this.layout?.landmarks ?? []) {
          const r = lm.footprint / 2;
          // vertical axis from the ground up: tall things are picked on their body, zones on their footprint
          const hgt = lm.footprint <= 30 ? Math.max(6, lm.footprint * 1.4) : 2;
          const segA = tmp.set(lm.position[0], lm.position[1], lm.position[2]);
          segB.set(lm.position[0], lm.position[1] + hgt, lm.position[2]);
          const d2 = ray.distanceSqToSegment(segA, segB, pOnRay, pOnSeg);
          if (d2 > r * r || isPointOccluded(occluders, cam.position, pOnRay.x, pOnRay.y, pOnRay.z)) continue;
          const t = pOnRay.distanceTo(ray.origin);
          if (t < bestT) { bestT = t; best = { kind: "landmark", id: lm.id }; }
        }
        return best;
      },
      screenPosition: (kind, id) => {
        const ctx = this.ctx;
        if (!ctx) return { x: 0, y: 0, visible: false };
        if (kind === "boat") {
          const b = this.byId.get(id);
          if (!b) return { x: 0, y: 0, visible: false };
          const g = b.glyph ?? 1;
          tmp.set(b.cx, b.cy - b.top * 0.4 * g + b.top * g, b.cz);
        } else {
          const lm = this.layout?.landmarks.find((l) => l.id === id);
          if (!lm) return { x: 0, y: 0, visible: false };
          tmp.set(lm.position[0], lm.position[1] + (lm.footprint <= 30 ? lm.footprint * 1.2 : 4), lm.position[2]);
        }
        tmp.project(ctx.camera);
        const r = this.canvasRect();
        const x = r.left + (tmp.x * 0.5 + 0.5) * r.width, y = r.top + (-tmp.y * 0.5 + 0.5) * r.height;
        const visible = tmp.z > -1 && tmp.z < 1 && Math.abs(tmp.x) <= 1 && Math.abs(tmp.y) <= 1;
        return { x, y, visible };
      },
      setHover: (id) => { this.hover = id; this.updateHeroes(); },
      setSelected: (id) => { this.selected = id; this.updateHeroes(); },
    };
  }

  /** The canvas' client rect, read once per resize (getBoundingClientRect allocates and forces layout). */
  private rect: { left: number; top: number; width: number; height: number } | null = null;
  private canvasRect(): { left: number; top: number; width: number; height: number } {
    if (!this.rect) {
      const r = this.ctx!.renderer.domElement.getBoundingClientRect();
      this.rect = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return this.rect;
  }

  /** The canvas' CSS height, read once per resize (a layout read each frame can force a style/layout flush). */
  private viewH = 0;
  private viewHeight(ctx: EngineContext): number {
    if (!this.viewH) this.viewH = ctx.renderer.domElement.clientHeight || innerHeight;
    return this.viewH;
  }

  resize(): void { this.rect = null; this.viewH = 0; }

  // ------------------------------------------------------------------ dev overlay

  private updateDebug(frame: FrameState, ctx: EngineContext, sim: HarbourSim | undefined): void {
    this.auditTimer -= frame.delta;
    if (this.auditTimer <= 0) { this.auditTimer = 0.5; this.runAudit(ctx); }
    this.debugTimer -= frame.delta;
    if (this.debugTimer > 0) return;
    this.debugTimer = 0.25;
    const s = this.stats, st = sim?.stats;
    const lights = this.riding.count;
    this.debug!.textContent = [
      `fleet  boats ${this.boats.length} · wrecks ${this.wreckInst.length} (cove ${this.covePieces.length}) · buoys ${this.buoyInst.length}`,
      `view   visible ${s.visible} (full ${s.full} · lod ${s.lod}) · cast shadows ${this.mesh!.castShadow ? "on" : "off"}`,
      `sim    under way ${st?.underWay ?? 0} · docked ${st?.docked ?? 0} · moored ${st?.moored ?? 0} · anchored ${st?.anchored ?? 0} · voyages ${st?.voyages ?? 0}`,
      `fx     wakes ${s.wakes} (moving ${s.moving}) · lines ${this.lines.lines} · riding lights ${lights}`,
      `cpu    ${this.cpuMs.toFixed(2)} ms/frame · draws (scene) ${window.__harbourStats?.drawCalls ?? "?"}`,
      `audit  hull overlaps ${this.audit.hull} · on land/piers ${this.audit.land}${this.audit.worst ? ` · ${this.audit.worst}` : ""}`,
    ].join("\n");
  }

  /** Hull capsules vs each other and vs the static island (ground height field). Dev only. */
  private runAudit(ctx: EngineContext): void {
    const ground = ctx.services.get("ground");
    const cell = 24, grid = new Map<number, BoatRec[]>();
    const key = (x: number, z: number) => (Math.floor(x / cell) + 512) * 4096 + (Math.floor(z / cell) + 512);
    let hull = 0, land = 0, worst = "", worstD = 0;
    for (const b of this.boats) {
      if (b.wrecked) continue;
      const k = key(b.cx, b.cz);
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(b);
    }
    const seg = (b: BoatRec): [number, number, number, number, number] => {
      this.mesh!.getMatrixAt(b.inst, this.m4);
      const e = this.m4.elements; // column 0 = scaled bow axis
      const l = Math.hypot(e[0], e[2]) || 1, fx = e[0] / l, fz = e[2] / l;
      const hl = Math.max(0, b.loa * 0.5 - b.beam * 0.5);
      return [b.cx - fx * hl, b.cz - fz * hl, b.cx + fx * hl, b.cz + fz * hl, b.beam * 0.45];
    };
    for (const b of this.boats) {
      if (b.wrecked) continue;
      const [ax, az, bx, bz, r] = seg(b);
      const gb = ground?.bounds;
      if (ground && gb && b.cx > gb[0] && b.cx < gb[2] && b.cz > gb[1] && b.cz < gb[3]) {
        for (const t of [0.0, 0.5, 1.0]) {
          const px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
          const gh = ground.heightAt(px, pz);
          if (gh > 0.35) { land++; if (gh > worstD) { worstD = gh; worst = `${b.id} on land/pier (+${gh.toFixed(1)} m)`; } break; }
        }
      }
      const gx = Math.floor(b.cx / cell), gz = Math.floor(b.cz / cell);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        for (const o of grid.get((gx + i + 512) * 4096 + (gz + j + 512)) ?? []) {
          if (o.inst <= b.inst) continue;
          const [cx, cz, dx, dz, r2] = seg(o);
          const d = segDist(ax, az, bx, bz, cx, cz, dx, dz);
          const pen = r + r2 - d;
          if (pen > 0.3) { hull++; if (pen > worstD) { worstD = pen; worst = `${b.id} × ${o.id} (${pen.toFixed(1)} m)`; } }
        }
      }
    }
    this.audit = { hull, land, worst };
  }

  private disposeKit(kit: Kit): void {
    const geometries = new Set<THREE.BufferGeometry>();
    for (const variant of kit.hulls.values()) {
      if (variant.full) geometries.add(variant.full);
      if (variant.lod) geometries.add(variant.lod);
    }
    for (const prop of kit.props.values()) geometries.add(prop.geometry);
    for (const geometry of geometries) geometry.dispose();
  }

  dispose(ctx: EngineContext): void {
    this.failed = true; this.wreckAbort?.abort();
    this.ctx = null;
    if (this.wreath) {
      this.wreath.removeFromParent(); this.wreath.geometry.dispose();
      (this.wreath.material as THREE.Material).dispose(); this.wreath = null;
    }
    if (this.mesh) { ctx.scene.remove(this.mesh); this.mesh.dispose(); }
    if (this.lines) { ctx.scene.remove(this.lines.object); this.lines.dispose(); }
    if (this.ring) { ctx.scene.remove(this.ring); this.ring.geometry.dispose(); (this.ring.material as THREE.Material).dispose(); }
    if (this.riding) { ctx.scene.remove(this.riding.object); this.riding.dispose(); }
    if (this.fenders) { ctx.scene.remove(this.fenders.mesh); this.fenders.dispose(); }
    if (this.flags) { ctx.scene.remove(this.flags.mesh); this.flags.dispose(); }
    this.mastSignals?.dispose();
    this.bunting?.dispose();
    this.simEvents?.();
    this.simEvents = null;
    this.hoverLantern.dispose(ctx);
    const lights = ctx.services.get("lights");
    for (const id of this.coveLights) lights?.remove(id);
    this.coveLights.length = 0;
    if (this.coveGlow >= 0) lights?.remove(this.coveGlow);
    this.coveGlow = -1;
    ctx.services.delete("mastheads");
    ctx.services.delete("cove");
    this.custody?.dispose(); this.custody = null;
    ctx.services.delete("bunting");
    for (const programs of this.resumePrograms) programs.dispose(); this.resumePrograms.length = 0;
    this.material?.dispose(); this.depth?.dispose();
    if (this.uniforms.uEmblems !== this.atlas?.uniform) this.uniforms.uEmblems.value.dispose();
    this.atlas?.dispose();
    for (const item of this.cove?.values() ?? []) { item.full.dispose(); item.bare?.dispose(); }
    if (this.boards) this.boards.dispose(); else this.uniforms.uBoards.value.dispose();
    if (this.kit) { this.disposeKit(this.kit); this.kit = null; }
    this.uniforms.uFleetData.value.dispose();
    this.uniforms.uFleetPaint.value.dispose();
    this.rigRadii.clear();
    this.debug?.remove();
    this.unsubQuality?.(); this.unsubQuality = null;
    this.unregisterCaster?.(); this.unregisterCaster = null;
    ctx.services.delete("picking");
    ctx.services.delete("fleet-frame");
    ctx.services.delete("fleet-preparation");
  }
}

/**
 * Law 4 for the selection marks: as night falls a mark's linear colour eases under `ratio` × uWbLadderRef display Y
 * (÷ the press exposure the composite multiplies back): the route line on the nav-lamp rung (0.21), the kentō ring on
 * its own (0.50). Mutates and returns `c`.
 */
export function nightCapped(c: THREE.Color, ratio: number, night: number): THREE.Color {
  const y = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const cap = ratio * woodblockGlobals.uWbLadderRef.value / Math.max(woodblockGlobals.uWbExposure.value, 1e-3);
  return y > cap ? c.multiplyScalar(1 + (cap / y - 1) * Math.min(1, Math.max(0, night))) : c;
}

/** The kentō ring's brass (H 40°: outside the warm-hue guard); scarlet only on an observed active depeg (canonical One Scarlet). */
export const SELECTION_RING_BRASS = "#e6b85c";
/**
 * P2-A warning vs distress: a DEWS Alert / Warning / Danger coin without an observed depeg wears a calm brass-ochre
 * ring (H 38°: outside the warm-hue guard and the One Scarlet band), with her reefed canvas and masthead storm shapes.
 */
export const SELECTION_RING_WARNING = "#C89A4B";
const RING_SCARLET_OK = isAlarmScarlet(ALARM_SCARLET_BAND.canonicalHex);
const RING_WARNING_DEWS = new Set(["ALERT", "WARNING", "DANGER"]);
type RingTruth = Partial<Record<"stablecoins" | "pegSummary" | "stress", { state: string }>> | null | undefined;
/** One Scarlet strictly for distress: an observed active depeg on current peg sources (pegLampsLive); never DEWS alone. */
export const ringAlarm = (src: Pick<Boat, "activeDepeg" | "dews"> | undefined, truth: RingTruth): boolean =>
  RING_SCARLET_OK && !!src && src.activeDepeg && pegLampsLive(truth);
/** The ochre warning ring: DEWS Alert+ on current fleet + stress readings, and no observed depeg (that is the alarm). */
export const ringWarning = (src: Pick<Boat, "activeDepeg" | "dews"> | undefined, truth: RingTruth): boolean =>
  !!src && !ringAlarm(src, truth) && RING_WARNING_DEWS.has(src.dews ?? "") && truth?.stablecoins?.state === "current" && truth?.stress?.state === "current";

/**
 * The selection's woodblock *kentō* registration ring (VIS-UI-06): four corner *kagi* L brackets and a hairline compass
 * circle cut by radial ticks every 30° (the cardinals long), in `uColor` (brass, or One Scarlet on alarm; capped by
 * night on the CPU) inside a 1 CSS px sumi keyline. Static (reduced motion: the same picture), no halo; derivatives first.
 */
export const SELECTION_RING_FRAG = /* glsl */ `
uniform vec2 uFleetScreen;
uniform float uK;
uniform vec3 uColor;
varying vec2 vQ;
void main() {
  float r = length(vQ), px = max(fwidth(r), 1e-4), css = px * max(1.0, uFleetScreen.y);
  vec2 a = abs(vQ);
  float kagi = min(length(vec2(max(max(0.72 - a.x, a.x - 0.95), 0.0), a.y - 0.95)), length(vec2(a.x - 0.95, max(max(0.72 - a.y, a.y - 0.95), 0.0)))) - 0.9 * css;
  float q = atan(a.y, a.x), n = floor(q / 0.5236 + 0.5), major = 1.0 - step(0.5, n) * step(n, 2.5);
  float tick = length(vec2(abs(q - n * 0.5236) * r, max(max(mix(0.79, 0.68, major) - r, r - mix(0.89, 0.98, major)), 0.0))) - mix(0.45, 0.65, major) * css;
  float face = min(min(kagi, tick), abs(r - 0.84) - 0.45 * css) / px;
  float f = 1.0 - smoothstep(-0.5, 0.5, face), key = 1.0 - smoothstep(-0.5, 0.5, face - css / px);
  gl_FragColor = vec4(mix(vec3(0.003, 0.014, 0.032), uColor, f), max(f, 0.75 * key) * uK);
}`;
export const SELECTION_RING_VERT = /* glsl */ `varying vec2 vQ; void main() { vQ = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** The kentō ring's program (ink over light or dark water, preserving the scene alpha later passes read). */
export function createSelectionRingMaterial(uFleetScreen: THREE.IUniform<THREE.Vector2>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uFleetScreen, uK: { value: 0 }, uColor: { value: new THREE.Color(SELECTION_RING_BRASS) } },
    vertexShader: SELECTION_RING_VERT, fragmentShader: SELECTION_RING_FRAG,
    transparent: true, depthWrite: false, blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
}

function inPolygon(poly: ReadonlyArray<readonly [number, number]>, x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function segDist(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): number {
  // closest distance between 2D segments AB and CD (sampled exact enough for an audit)
  let best = Infinity;
  for (let i = 0; i <= 8; i++) {
    const t = i / 8, px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
    const ex = dx - cx, ez = dz - cz, L2 = ex * ex + ez * ez || 1;
    const u = Math.min(1, Math.max(0, ((px - cx) * ex + (pz - cz) * ez) / L2));
    best = Math.min(best, Math.hypot(px - (cx + ex * u), pz - (cz + ez * u)));
  }
  return best;
}
