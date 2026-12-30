import { edgeSubject } from "./edge-subject";
/**
 * The Place Index: the single source of truth for every named destination in the archipelago (the eight chain
 * harbours, the civic set pieces and the named sea zones). A pure, deterministic read of the installed layout:
 * no clock, no model, no camera. Search, labels, picking, the focus stack and the camera's landing framing all
 * read the same entry, so one place has one name, one anchor, one set of bounds and one landing heading.
 *
 * Yaw convention (camera-rig.ts sync): the camera sits at target + (sin yaw, ·, cos yaw)·d, so yaw 0 looks north
 * (−z) from the south. A harbour's `harbourFacingYawRad` is atan2(gate − centre): the camera stands off the
 * island's harbour mouth, beyond its pier gate, and looks back at the berths and the island behind them.
 */
import { resolveChainId } from "@shared/lib/chains";
import { parseSubject, parseSubjectUrl, type SubjectLink } from "@shared/lib/selection-link";
import { altitudeAt } from "../engine/camera-rig";
import type { CameraAltitudeKnot, HarbourLayout, IslandV3, Vec2 } from "../layout/types";
import { archipelagoIslands, chainIslands, civicPlots, placeName, seaZones, ZONE_PANEL, type CivicPlot } from "./places";
import type { PickHit } from "./services";

/** A selection (the store's PickHit): what a destination opens and frames. */
export type Selection = PickHit;
export type PlaceKind = "harbour" | "island" | "district" | "landmark" | "zone";

export interface PlaceBounds { minX: number; maxX: number; minZ: number; maxZ: number; radius: number; maxY: number }

export interface PlaceEntry {
  /** Stable destination id (harbours share their sea zone's id, "harbour-base"). */
  id: string;
  kind: PlaceKind;
  /** What activating the place selects. */
  subject: Selection;
  label: string;
  subtitle?: string;
  /** Where the place's name is printed: its crest (land) or its lettering anchor (water), world xyz. */
  anchor: [number, number, number];
  /** The ground footprint a landing fits on screen (xz box, sphere radius about its centre, tallest point). */
  bounds: PlaceBounds;
  /** The landing heading (radians, rig yaw convention). */
  harbourFacingYawRad: number;
  /** Landing distance (m) that fits `bounds` to ~60 % of the view, on the layout's altitude curve. */
  focusDistance: number;
  /** The altitude curve's pitch at focusDistance (radians): every landing is on the curve. */
  focusPitchRad: number;
  /** Cartographic rank: 1 prints first at Atlas (the eight chains and the Pharos), larger numbers later. */
  atlasPriority: number;
  /** Geographic arc order (the portolan strip, Tab cycling). */
  order: number;
  /** The chain a harbour stands for. */
  chain?: string;
  /** The v3 island the place stands on (if any). */
  islandId?: string;
}

/** The eight chain harbours round the arc, west to east, then the civic set pieces and the named waters. */
export const ARC_ORDER = ["Polygon", "Arbitrum", "Base", "Ethereum", "Solana", "BSC", "Tron", "Hyperliquid L1"] as const;
export const PLACE_ORDER = ["pharos", "civic-acropolis", "stroll-garden", "heptastadion-arch", "shoals", "far-ports", "wreck-cove", "reserve-anchorage", "the-roads"] as const;

/** Share of the view's shorter half-extent a landing fills with the place's bounding sphere. */
export const FOCUS_FILL = 0.6;
/**
 * A chain harbour lands this close (m): an intimate, heroic harbour view low on the altitude curve, never so far out
 * that the Atlas tier (its cartouches and suyari clouds, atlasMix) starts to show inside a single harbour.
 */
export const HARBOUR_FOCUS_RANGE: readonly [number, number] = [300, 520];
const DEFAULT_FOV = 37;

const deg = (r: number) => r * 180 / Math.PI;
const rad = (d: number) => d * Math.PI / 180;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A bounds box over points (and an optional floor radius), with its sphere about the box centre. */
function boundsOf(points: readonly Vec2[], maxY: number, minRadius = 12): PlaceBounds | null {
  if (!points.length) return null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  if (!Number.isFinite(minX)) return null;
  const radius = Math.max(minRadius, Math.hypot((maxX - minX) / 2, (maxZ - minZ) / 2, maxY / 2));
  return { minX, maxX, minZ, maxZ, radius, maxY };
}

export const boundsCenter = (b: PlaceBounds): [number, number, number] => [(b.minX + b.maxX) / 2, b.maxY / 2, (b.minZ + b.maxZ) / 2];

/** Corners of a civic plot's rotated footprint. */
function plotCorners(p: CivicPlot): Vec2[] {
  const c = Math.cos(p.rotationY), s = Math.sin(p.rotationY), hx = p.footprint[0] / 2, hz = p.footprint[1] / 2;
  return [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([lx, lz]) => [p.position[0] + lx * c + lz * s, p.position[2] - lx * s + lz * c] as Vec2);
}

const islandPoints = (isl: IslandV3): Vec2[] => isl.land.flatMap((p) => p?.outer ?? []);

/**
 * The landing distance that fits a sphere of `radius` to `fill` of the shorter half-view, with the field of view
 * the altitude curve gives at that distance (a few fixed-point steps: the fov itself depends on the distance).
 */
export function focusDistanceFor(radius: number, knots: readonly CameraAltitudeKnot[] | undefined, min = 95, max = 1280, fill = FOCUS_FILL): { distance: number; pitchRad: number; fovDeg: number } {
  let d = Math.min(max, Math.max(min, radius / (fill * Math.tan(rad(DEFAULT_FOV) / 2))));
  let fov = DEFAULT_FOV;
  for (let i = 0; i < 4 && knots?.length; i++) {
    fov = altitudeAt(knots, d).fovDeg;
    d = Math.min(max, Math.max(min, radius / (fill * Math.tan(rad(fov) / 2))));
  }
  const a = knots?.length ? altitudeAt(knots, d) : null;
  return { distance: d, pitchRad: rad(a?.pitchDeg ?? 15), fovDeg: a?.fovDeg ?? fov };
}

const indexCache = new WeakMap<object, PlaceEntry[]>();

/** Every named destination in the layout, in arc order. Pure and cached per layout object. */
export function buildPlaceIndex(L: HarbourLayout | null): PlaceEntry[] {
  if (!L) return [];
  const cached = indexCache.get(L);
  if (cached) return cached;
  const knots = L.camera?.altitudeKnots, minD = L.camera?.minDistance ?? 95, maxD = L.camera?.maxDistance ?? 1280;
  const baseYaw = rad(L.camera?.baseYawDeg ?? 0);
  const zones = seaZones(L), plots = civicPlots(L), islands = archipelagoIslands(L);
  const out: PlaceEntry[] = [];
  const push = (e: Omit<PlaceEntry, "focusDistance" | "focusPitchRad" | "order">, range?: readonly [number, number]) => {
    const f = range
      ? focusDistanceFor(e.bounds.radius, knots, Math.max(minD, range[0]), Math.min(maxD, range[1]))
      : focusDistanceFor(e.bounds.radius, knots, minD, maxD);
    out.push({ ...e, focusDistance: f.distance, focusPitchRad: f.pitchRad, order: 0 });
  };

  // ---- the eight chain harbours (v3: an island each; Ethereum's shares the civic acropolis)
  const chainIsl = chainIslands(L);
  for (const pier of L.piers ?? []) {
    const chain = pier.chain;
    const isl = chainIsl.find((i) => i.chain === chain && (i.harbourIds ?? []).includes(pier.id)) ?? null;
    const zone = zones.find((z) => z.kind === "harbour" && z.chain === chain);
    // the tight footprint: the island's land and its pier (gate, deck, berths). The harbour's open-water sea zone sprawls
    // far beyond them, and framing it pushed every landing out into the Atlas tier (Solana r 178 m → 807 m, 37.5°).
    const marina: Vec2[] = [pier.gate, ...pier.segments.flatMap((s) => [s.a, s.b]), ...(pier.berths ?? []).map((b) => [b.position[0], b.position[2]] as Vec2)];
    // a shared civic island frames its marina alone (its terraces are the Civic Acropolis's own landing)
    const civicIsland = !!isl && isl.id === "civic-acropolis";
    const pts = isl && !civicIsland ? [...islandPoints(isl), ...marina] : marina;
    const maxY = isl ? (civicIsland ? 16 : isl.maxElevation) : 16;
    const bounds = boundsOf(pts, maxY, 40);
    if (!bounds) continue;
    const centre: Vec2 = isl && !civicIsland ? isl.center : [(bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2];
    const from: Vec2 = isl?.center ?? centre;
    const yaw = Math.hypot(pier.gate[0] - from[0], pier.gate[1] - from[1]) > 1 ? Math.atan2(pier.gate[0] - from[0], pier.gate[1] - from[1]) : baseYaw;
    push({
      id: zone?.id ?? `harbour-${slug(chain)}`, kind: "harbour", subject: { kind: "harbour", id: chain },
      label: chain, subtitle: zone?.name ?? `${chain} Harbour`,
      anchor: isl && !civicIsland ? [isl.center[0], isl.maxElevation, isl.center[1]] : [zone?.labelAnchor[0] ?? centre[0], 0, zone?.labelAnchor[1] ?? centre[1]],
      bounds, harbourFacingYawRad: yaw, atlasPriority: 1, chain, ...(isl ? { islandId: isl.id } : {}),
    }, HARBOUR_FOCUS_RANGE);
  }

  // ---- the civic set pieces
  const crag = islands.find((i) => i.id === "pharos-crag");
  const pharosLm = L.landmarks?.find((l) => l.id === "pharos");
  if (crag || pharosLm) {
    const pts = crag ? islandPoints(crag) : [[pharosLm!.position[0], pharosLm!.position[2]] as Vec2];
    const top = Math.max(crag?.maxElevation ?? 0, (pharosLm?.position[1] ?? 0) + 88);
    const bounds = boundsOf(pts, top, 62)!;
    push({
      id: "pharos", kind: "landmark", subject: { kind: "landmark", id: "pharos" }, label: placeName(L, "pharos"), subtitle: "Pharos Crag",
      anchor: pharosLm ? [pharosLm.position[0], top, pharosLm.position[2]] : [crag!.center[0], top, crag!.center[1]],
      bounds, harbourFacingYawRad: baseYaw, atlasPriority: 1, ...(crag ? { islandId: crag.id } : {}),
    });
  }
  const acropolis = islands.find((i) => i.id === "civic-acropolis");
  const terraces = plots.filter((p) => !p.kind.startsWith("harbour-office") && p.kind !== "warehouse" && p.kind !== "shipyard"
    && (!acropolis || acropolisHolds(acropolis, p)));
  if (acropolis || terraces.length) {
    const pts = terraces.length ? terraces.flatMap(plotCorners) : islandPoints(acropolis!);
    const maxY = Math.max(acropolis?.maxElevation ?? 0, ...terraces.map((p) => p.position[1] + 12));
    const bounds = boundsOf(pts, maxY, 50)!;
    const c = boundsCenter(bounds);
    // seen from the Red Passage's side (the canonical heading) so the terraces stand up the hill behind the quays
    push({
      id: "civic-acropolis", kind: "district", subject: { kind: "landmark", id: "civic-acropolis" }, label: "Civic Acropolis", subtitle: "Customs, Mint, Registry and the Storm-signal Station",
      anchor: [c[0], maxY, c[2]], bounds, harbourFacingYawRad: baseYaw, atlasPriority: 2, ...(acropolis ? { islandId: acropolis.id } : {}),
    });
  }
  const garden = islands.find((i) => i.id === "stroll-garden");
  if (garden) {
    const bounds = boundsOf(islandPoints(garden), garden.maxElevation, 40)!;
    push({
      id: "stroll-garden", kind: "district", subject: { kind: "landmark", id: "stroll-garden" }, label: "Stroll Garden", subtitle: "The garden islet",
      anchor: [garden.center[0], garden.maxElevation, garden.center[1]], bounds, harbourFacingYawRad: baseYaw, atlasPriority: 2, islandId: garden.id,
    });
  }
  const arch = (L.bridges ?? []).find((b) => /heptastadion/i.test(b.id) || /heptastadion/i.test(b.name ?? ""));
  if (arch) {
    const dx = arch.b[0] - arch.a[0], dz = arch.b[1] - arch.a[1], len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len * arch.width / 2, nz = dx / len * arch.width / 2;
    const crown = Math.max(40, ...arch.spans.flatMap((s) => s.underside.map((u) => u[1])));
    const bounds = boundsOf([[arch.a[0] + nx, arch.a[1] + nz], [arch.a[0] - nx, arch.a[1] - nz], [arch.b[0] + nx, arch.b[1] + nz], [arch.b[0] - nx, arch.b[1] - nz]], crown + 4, 40)!;
    // square to the deck, from the open-sea side the Waterline print looks from
    let yaw = Math.atan2(-dz, dx);
    if (Math.cos(yaw - baseYaw) < 0) yaw = Math.atan2(dz, -dx);
    push({
      id: "heptastadion-arch", kind: "landmark", subject: { kind: "landmark", id: "heptastadion-arch" }, label: "Heptastadion Arch", subtitle: arch.name,
      anchor: [(arch.a[0] + arch.b[0]) / 2, crown + 4, (arch.a[1] + arch.b[1]) / 2], bounds, harbourFacingYawRad: yaw, atlasPriority: 2,
    });
  }

  // ---- the named waters (the harbours' own water is their harbour)
  for (const z of zones) {
    if (z.kind === "harbour" || z.kind === "open") continue;
    const panel = ZONE_PANEL[z.kind];
    if (!panel) continue;
    const cove = panel === "wreck-cove" ? coveFraming(L, islands) : null;
    const bounds = cove?.bounds ?? boundsOf(z.polygon, 16, 40);
    if (!bounds) continue;
    push({
      id: panel, kind: "zone", subject: { kind: "landmark", id: panel }, label: z.name || placeName(L, panel),
      anchor: [z.labelAnchor[0], L.seaLevel ?? 0, z.labelAnchor[1]], bounds, harbourFacingYawRad: cove?.yaw ?? baseYaw, atlasPriority: 3,
    }, cove ? COVE_FOCUS_RANGE : undefined);
  }

  // arc order: the eight harbours as the arc runs, any other chain after them by bearing round the hub, then the places
  const hub = hubOf(out);
  const rank = (e: PlaceEntry): number => {
    if (e.kind === "harbour") {
      const k = (ARC_ORDER as readonly string[]).indexOf(e.chain ?? "");
      return k >= 0 ? k : ARC_ORDER.length + (Math.atan2(e.anchor[0] - hub[0], e.anchor[2] - hub[1]) + Math.PI) / (2 * Math.PI);
    }
    const k = (PLACE_ORDER as readonly string[]).indexOf(e.id);
    return 100 + (k >= 0 ? k : PLACE_ORDER.length);
  };
  out.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  out.forEach((e, i) => { e.order = i; });
  indexCache.set(L, out);
  return out;
}

/**
 * Wreck Cove's landing: its bay and strand (the authored wreck slots and the memorial arc), not the whole cove water
 * (that framed it from ~930 m, out in the Atlas tier). The camera stands off the horseshoe's mouth, beyond the wrecks
 * as seen from the headland's centre, and looks back into the bay. Null without authored slots.
 */
function coveFraming(L: HarbourLayout, islands: readonly IslandV3[]): { bounds: PlaceBounds; yaw: number } | null {
  const zone = (L.zones as { wreckCove?: { slots?: Array<{ position: number[] }>; memorialArc?: Array<{ position: number[] }> } }).wreckCove;
  const pts: Vec2[] = [...(zone?.slots ?? []), ...(zone?.memorialArc ?? [])].map((s) => [s.position[0], s.position[2]] as Vec2);
  const bounds = boundsOf(pts, 16, 40);
  if (!bounds) return null;
  const c = boundsCenter(bounds), head = islands.find((i) => i.id === "wreck-cove")?.center;
  const yaw = head && Math.hypot(c[0] - head[0], c[2] - head[1]) > 1 ? Math.atan2(c[0] - head[0], c[2] - head[1]) : rad(L.camera?.baseYawDeg ?? 0);
  return { bounds, yaw };
}

/** Wreck Cove lands this close (m): the bay and its strand fill the view, the wrecks and their posts readable. */
export const COVE_FOCUS_RANGE: readonly [number, number] = [260, 340];

/** The archipelago's centre: the mean of the harbour anchors (or the origin). */
function hubOf(entries: readonly PlaceEntry[]): Vec2 {
  const h = entries.filter((e) => e.kind === "harbour");
  if (!h.length) return [0, 0];
  return [h.reduce((n, e) => n + e.anchor[0], 0) / h.length, h.reduce((n, e) => n + e.anchor[2], 0) / h.length];
}

/** True when a civic plot stands on the acropolis island (its bounds, loosely). */
function acropolisHolds(isl: IslandV3, p: CivicPlot): boolean {
  const b = isl.bounds;
  if (!b?.min || !b.max) return true;
  return p.position[0] >= b.min[0] - 2 && p.position[0] <= b.max[0] + 2 && p.position[2] >= b.min[2] - 2 && p.position[2] <= b.max[2] + 2;
}

/** Place ids that answer as landmarks but have no panel of their own in facts.ts (the new inspectable set pieces). */
export const PLACE_ALIASES: Readonly<Record<string, string>> = { "pharos-crag": "pharos", passage: "the-roads" };

/** The entry a selection lands on (a harbour by its chain; a landmark by its id or alias), or null. */
export function placeFor(index: readonly PlaceEntry[], hit: Selection | null | undefined): PlaceEntry | null {
  if (!hit) return null;
  if (hit.kind === "harbour") return index.find((e) => e.kind === "harbour" && e.chain === hit.id) ?? null;
  if (hit.kind !== "landmark") return null;
  const id = PLACE_ALIASES[hit.id] ?? hit.id;
  return index.find((e) => e.subject.kind === "landmark" && e.subject.id === id) ?? null;
}

/** The entry by destination id (or a harbour by chain name). */
export function placeById(index: readonly PlaceEntry[], id: string): PlaceEntry | null {
  return index.find((e) => e.id === id) ?? index.find((e) => e.chain === id) ?? placeFor(index, { kind: "landmark", id });
}

/** The next / previous entry round the arc (wraps). */
export function cycleEntry(index: readonly PlaceEntry[], current: PlaceEntry | null, dir: 1 | -1): PlaceEntry | null {
  if (!index.length) return null;
  const at = current ? index.indexOf(current) : -1;
  return index[at < 0 ? (dir > 0 ? 0 : index.length - 1) : (at + dir + index.length) % index.length];
}

/** A point (x, z) inside a place's ground footprint (bounds box) with a margin. */
export const inBounds = (b: PlaceBounds, x: number, z: number, margin = 0): boolean =>
  x >= b.minX - margin && x <= b.maxX + margin && z >= b.minZ - margin && z <= b.maxZ + margin;

/**
 * On the civic acropolis island, Ethereum's marina answers as the harbour and the rest of the hill as the Civic
 * Acropolis: a point within `margin` of the marina's footprint is the harbour.
 */
export function acropolisSide(L: HarbourLayout | null, x: number, z: number, margin = 18): "harbour" | "acropolis" {
  const eth = buildPlaceIndex(L).find((e) => e.kind === "harbour" && e.islandId === "civic-acropolis");
  return eth && inBounds(eth.bounds, x, z, margin) ? "harbour" : "acropolis";
}

/** Yaw (degrees) of an entry, for presets. */
export const facingDeg = (e: PlaceEntry): number => deg(e.harbourFacingYawRad);

// ------------------------------------------------------------------ deep-link aliases

const ALIAS_KINDS = { coin: "ship", ship: "ship", chain: "chain", place: "place" } as const;
const ID_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

/**
 * The subject a URL asks for: the canonical `?sel=` (or legacy fragment) first, else one of the friendly aliases
 * `?coin=` / `?ship=` (a ship), `?chain=` (a chain harbour) or `?place=` (a landmark). An alias with an id the
 * canonical form could not carry is an invalid link (the notice answers), never silently ignored.
 */
export function parseSubjectAliases(loc: { search: string; hash: string }): SubjectLink {
  const base = parseSubjectUrl(loc);
  const query = new URLSearchParams(loc.search);
  // Consume the edge's validated alias resolution (functions/index.ts data-pv-sel) when no canonical ?sel= was given
  if (!query.has("sel") && typeof document !== "undefined") {
    const edgeRaw = edgeSubject(document.getElementById("pv-shared-subject"), loc.search);
    const edge = edgeRaw ? parseSubject(edgeRaw) : null;
    if (edge && (base.alias || query.has("coin") || query.has("ship") || query.has("chain") || query.has("place"))) {
      return { subject: edge, chart: base.chart, obsolete: false, invalid: false, alias: base.alias ?? (query.has("coin") ? "coin" : query.has("ship") ? "ship" : query.has("chain") ? "chain" : "place") };
    }
  }
  if (base.alias) {
    if (base.alias === "chain") {
      const raw = (base.subject?.id ?? query.get("chain") ?? "").trim();
      const id = resolveChainId(raw) ?? resolveChainId(slug(raw).replace(/-/g, " ")) ?? slug(raw);
      const ok = id.length > 0 && id.length <= 120 && ID_RE.test(id);
      return { subject: ok ? { kind: "chain", id } : null, chart: base.chart, obsolete: false, invalid: !ok, alias: "chain" };
    }
    return base;
  }
  if (query.has("sel") || base.subject || base.invalid || base.obsolete) return base;
  for (const key of Object.keys(ALIAS_KINDS) as Array<keyof typeof ALIAS_KINDS>) {
    if (!query.has(key)) continue;
    const raw = (query.get(key) ?? "").trim();
    // a chain by its canonical key, its display name or a slug of it ("Hyperliquid L1", "hyperliquid-l1" → hyperliquid)
    const id = key === "chain" ? resolveChainId(raw) ?? resolveChainId(slug(raw).replace(/-/g, " ")) ?? slug(raw) : raw.toLowerCase();
    const ok = id.length > 0 && id.length <= 120 && ID_RE.test(id);
    return { subject: ok ? { kind: ALIAS_KINDS[key], id } : null, chart: base.chart, obsolete: false, invalid: !ok, alias: key };
  }
  return base;
}

/** True when the URL names a subject (canonical or alias): the arrival should hand the camera to that swoop. */
export function hasDeepLink(loc: { search: string; hash: string }): boolean {
  const link = parseSubjectAliases(loc);
  return !!link.subject;
}

/** The alias parameters a canonical `sel` replaces. */
export const SUBJECT_ALIAS_PARAMS = Object.keys(ALIAS_KINDS);
