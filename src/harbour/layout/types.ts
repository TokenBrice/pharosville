/**
 * HarbourLayout: the Blender-exported island layout (src/harbour/data/layout.json).
 * v1 = the P1 grey-box (agents/…/p1/greybox/layout.json). v2 (island agent) keeps every v1 base key
 * and adds the optional fields marked "v2". Units: metres. Axes: glTF Y-up, x east, y up, z south
 * (toward the default camera). Headings: bow along (sin h, 0, cos h).
 */

import type { IdentityLayout } from "../identity/types";

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export type HullClass = "flagship" | "large" | "medium" | "small" | "boat" | "skiff";

export interface LayoutCameraPreset {
  target: Vec3;
  distance: number;
  fovDeg: number;
  pitchDeg: number;
  yawDeg: number;
}

export interface CameraAltitudeKnot {
  distance: number;
  pitchDeg: number;
  fovDeg: number;
}

export interface LayoutCamera {
  /** Named presets. "heart" (v2) / "passage" (v3), "overview" / "atlas", and "waterline" (v3). */
  presets: Record<string, LayoutCameraPreset>;
  /** Ground-plane (x, z) pan clamp. */
  panClamp: { min: Vec2; max: Vec2 };
  /** v2+: zoom distance limits. */
  minDistance?: number;
  maxDistance?: number;
  /** v3: monotone cubic zoom→pitch/FOV altitude curve knots sorted by ascending distance. */
  altitudeKnots?: CameraAltitudeKnot[];
  /**
   * v3: canonical passage heading (deg, 0 = north/home) and the half-range (deg) within which the home framing holds.
   * Archipelago rigs orbit freely through 360° (see `freeOrbit`); legacy rigs are clamped to it.
   */
  baseYawDeg?: number;
  yawHalfRangeDeg?: number;
  /** Free 360° orbit. Default: true when the camera has an altitude curve (v3 archipelago), else bounded. */
  freeOrbit?: boolean;
}

export interface LayoutHullTable {
  classes: HullClass[];
  loa: Record<HullClass, number>;
  beam: Record<HullClass, number>;
  mastAboveDeck: Record<HullClass, number>;
  mooring: Record<HullClass, string>;
}

export interface LayoutIsland {
  /** Outer coast polygon, (x, z). */
  coast: Vec2[];
  /** Bay (inner water) polygon, (x, z). */
  bay: Vec2[];
  breakwater: Vec2[];
  mole: Vec2[];
  /** P6: offshore islets (the Pharos islet), (x, z) polygons. */
  islets?: Vec2[][];
}

export type PierSegmentKind = "finger" | "arm" | "grand" | "thead" | "breakwater" | "mole" | "quay" | (string & {});

export interface PierSegment {
  kind: PierSegmentKind;
  /** Segment ends, (x, z). */
  a: Vec2;
  b: Vec2;
  width: number;
}

export interface Berth {
  id: string;
  class: HullClass;
  position: Vec3;
  headingRad: number;
  /** Lane node id of the approach gate. */
  gate: string;
  /** Approach polyline (x, z), ending at the berth. */
  approach: Vec2[];
}

export interface Pier {
  id: string;
  chain: string;
  kind: string;
  gate: Vec2;
  segments: PierSegment[];
  berths: Berth[];
  berthCounts: Partial<Record<HullClass, number>>;
}

export interface LaneNode { id: string; position: Vec3 }
export interface LaneEdge { from: string; to: string }
export interface LayoutLanes { oneWay: boolean; nodes: LaneNode[]; edges: LaneEdge[] }

export interface Landmark {
  id: string;
  name: string;
  position: Vec3;
  footprint: number;
  /** v2 (optional): yaw of the landmark's front, radians. */
  headingRad?: number;
}

export interface HeadedSlot { id: string; class: HullClass; position: Vec3; headingRad: number }
/** A Wreck Cove slot: v3 islands author its rank (1 = biggest peak cap), wreck kit, scale and footing. */
export interface CoveHeadedSlot extends HeadedSlot { rank?: number; kit?: string; scale?: number; sits?: "sand" | "water" }

export interface LayoutZones {
  shoals?: { polygon: Vec2[]; slots: Vec3[]; rocks?: number[][] };
  wreckCove?: {
    polygon: Vec2[];
    slots: CoveHeadedSlot[];
    /** v3 (Wave 2): the open bay inside the horns (the tōrō drift there). */
    bay?: Vec2[];
    /** v3: the memorial arc's posts, rank 1..20 (the top 20 dead by peak cap). */
    memorialArc?: Array<{ rank: number; position: Vec3; headingRad: number; scale?: number }>;
    /** v3: the cove's props from the wreck kit (`wreck_cove_*`): memorial furniture and working clutter. */
    props?: Array<{ kind: string; position: Vec3; headingRad: number; scale?: number; lit?: boolean }>;
  };
  slipway?: { polygon: Vec2[]; slots: Vec3[]; launchPath: Vec2[] };
  farPorts?: { polygon: Vec2[]; rows: Array<{ cls: HullClass; line: Vec2[]; slots: Vec3[] }> };
  reserveAnchorage?: { polygon: Vec2[]; slots: Vec3[] };
  skiffBasins?: Array<{ pier: string; polygon: Vec2[]; slots: string[] }>;
  [zone: string]: unknown;
}

// ------------------------------------------------------------------ v2 additions (all optional)

export interface Mooring {
  id: string;
  chain: string;
  class: HullClass;
  position: Vec3;
  swingRadius: number;
}

export type LayoutLightKind = "window" | "lamp" | "arch_lamp" | "pierhead" | "harbourlight" | "hearth";

export interface LayoutLight {
  kind: LayoutLightKind;
  position: Vec3;
  /** sRGB hex; defaults per kind (sodium for window/lamp, lantern for pierhead, red for harbourlight). */
  color?: string;
}

export interface LayoutSea {
  /** URL of the RGBA8 sea SDF (see P2 brief). */
  sdf: string;
  /** [minX, minZ, maxX, maxZ] covered by the SDF. */
  bounds: [number, number, number, number];
  /** v3: static undirected raked-sand fairway contour map URL. */
  fairways?: string;
}

/**
 * Every label kind a layout may carry. A strict union so a renamed kind fails to compile instead of silently
 * filtering every name off the chart (v2 "landmark"/"pier"; v3 "harbour" and the sea zones, including the compiler's
 * open-water "open"; island/district names).
 */
export type LayoutLabelKind =
  | "landmark" | "pier" | "harbour" | "shoals" | "farPorts" | "wreckCove" | "reserveAnchorage" | "roads" | "open" | "island" | "district";

export const LAYOUT_LABEL_KINDS: readonly LayoutLabelKind[] = [
  "landmark", "pier", "harbour", "shoals", "farPorts", "wreckCove", "reserveAnchorage", "roads", "open", "island", "district",
];

export interface LayoutLabel {
  id: string;
  text: string;
  anchor: Vec3;
  kind: LayoutLabelKind;
  /** v3: optional open-water curved lettering centerline computed from sea-sdf. */
  curve?: Vec2[];
}

// ------------------------------------------------------------------ v3 archipelago additions

export interface PolygonV3 {
  outer: Vec2[];
  holes: Vec2[][];
}

export interface IslandV3 {
  id: string;
  /** Chain name for primary chain islands, or null for non-chain civic/garden islets (Pharos Crag, Stroll Garden). */
  chain: string | null;
  land: PolygonV3[];
  harbourIds: string[];
  cellIds: string[];
  bounds: { min: Vec3; max: Vec3 };
  /** Center anchor in world XZ for framing, labels, and camera targets. */
  center: Vec2;
  maxElevation: number;
}

export interface BridgeSpanV3 {
  id: string;
  /** Distance along the bridge axis from endpoint a (m). */
  startM: number;
  endM: number;
  /** Conservative arch underside profile across full deck width: [distAlongBridgeM, worldY]. */
  underside: Vec2[];
  /** Clear horizontal navigable span width (m). */
  clearWidthM: number;
  /** Navigable lane edge IDs passing beneath this span. */
  laneIds: string[];
}

export interface BridgeV3 {
  id: string;
  name: string;
  /** Connected non-chain district IDs (Rule: never join two chain islands). */
  islands: [string, string];
  a: Vec2;
  b: Vec2;
  width: number;
  /** Water-level solid pier/abutment polygons (rasterized into SDF & obstacle clearance). */
  piers: PolygonV3[];
  /** Overhead navigable arch spans (never rasterized into water SDF; validated via air-draft). */
  spans: BridgeSpanV3[];
}

export interface LaneEdgeV3 {
  id: string;
  from: string;
  to: string;
  path: Vec2[];
  widthM: number;
  /** Optional bridge span crossed by this lane edge; protects control points from shortcutting. */
  spanId?: string;
  /** Conflict zone IDs reserved atomically during transit. */
  conflictIds: string[];
  /** Bitmask of permitted hull-class/Titan profiles (air draft + beam verified). */
  profileMask: number;
}

export interface WaterfallAnchorV3 {
  id: string;
  top: Vec3;
  bottom: Vec3;
  widthM: number;
  /** Inland pool center where soft mist gathers (no open-sea breaker foam). */
  mistOrigin: Vec3;
}

/**
 * A levelled ashlar monument plaza on an outer chain island, authored by the archipelago compiler and populated at
 * runtime by a lazily loaded port monument GLB (origin flush at the plaza top, y = 0; front facing local +Z, seaward
 * along `yawRad`; the model fits strictly inside `footprint`).
 */
export interface PortMonumentAnchorV3 {
  /** e.g. "monument-tron" */
  id: string;
  /** "tron" | "solana" | "base" | "arbitrum" | "bsc" | "polygon" | "hyperliquid" */
  slug: string;
  /** Exact layout chain name, e.g. "Hyperliquid L1". */
  chain: string;
  /** Mediterranean port archetype, e.g. "carthage-cothon". */
  archetype: string;
  /** "/harbour/ports/<slug>.glb" */
  url: string;
  /** Plaza top centre (world metres): the GLB origin. */
  position: [number, number, number];
  /** Local +Z -> world (sin yawRad, cos yawRad). */
  yawRad: number;
  /** Plaza seat [W, D] (m) along local X / Z. */
  footprint: [number, number];
}

export interface ArchipelagoAssetsV3 {
  /** Cell GLB URLs for static terrain/architecture/bridges. */
  cells: string[];
  /** Exact static triangle BVH binary URL for picking & camera collision. */
  occlusionBvh: string;
  /** SHA-256 content manifest digest tying geometry, SDF, fairways, lights & sim seeds. */
  digest: string;
  /** The seven outer-island monument plazas, sorted by chain. */
  portMonuments?: PortMonumentAnchorV3[];
}

export interface HarbourLayout extends IdentityLayout {
  version?: 1 | 2 | 3;
  units: "m";
  axes?: string;
  seaLevel: number;
  deckY: number;
  quayY?: number;
  bounds: { min: Vec3; max: Vec3 };
  camera: LayoutCamera;
  hull: LayoutHullTable;
  island: LayoutIsland;
  piers: Pier[];
  lanes: LayoutLanes;
  landmarks: Landmark[];
  zones: LayoutZones;
  // v2
  moorings?: Mooring[];
  lights?: LayoutLight[];
  sea?: LayoutSea;
  labels?: LayoutLabel[];
  pharos?: { position: Vec3; rotationY: number; platformSize?: number; causeway?: Vec2[]; causewayWidth?: number; causewayDeckY?: Vec2 };
  wind?: { bowHeadingRad?: number };
  // v3 archipelago (optional while v2 fixtures remain valid during migration)
  islands?: IslandV3[];
  bridges?: BridgeV3[];
  lanesV3?: LaneEdgeV3[];
  waterfalls?: WaterfallAnchorV3[];
  archipelago?: ArchipelagoAssetsV3;
}

/** The 'layout' service value (ctx.services.get("layout")). */
export type LayoutService = HarbourLayout;
