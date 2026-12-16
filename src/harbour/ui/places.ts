/**
 * The P6 places the UI names and picks: the civic plots (layout.civic) and the sea zones
 * (layout.seaZones), read structurally from the layout and guarded (both are optional in older
 * layouts). Civic plots answer to the panel ids the UI already uses where one exists
 * (customs → "customs-house", the storm station → "storm-mast", the shipyard → "slipway"), so search,
 * the ledger and the readings keep one id per place.
 */
import type { HarbourLayout, IslandV3, Vec2, Vec3 } from "../layout/types";

export interface CivicPlot { id: string; kind: string; position: Vec3; rotationY: number; footprint: [number, number] }
export interface SeaZone { id: string; name: string; kind: string; chain?: string; polygon: Vec2[]; labelAnchor: Vec2 }

const isVec = (v: unknown, n: number): boolean => Array.isArray(v) && v.length >= n && v.slice(0, n).every((x) => typeof x === "number" && Number.isFinite(x));

const plotCache = new WeakMap<object, CivicPlot[]>();
export function civicPlots(L: HarbourLayout | null): CivicPlot[] {
  if (!L) return [];
  let out = plotCache.get(L);
  if (out) return out;
  const raw = (L as { civic?: unknown }).civic;
  out = Array.isArray(raw) ? raw.filter((c): c is CivicPlot => !!c && typeof c === "object" && typeof (c as CivicPlot).id === "string"
    && typeof (c as CivicPlot).kind === "string" && isVec((c as CivicPlot).position, 3) && isVec((c as CivicPlot).footprint, 2))
    .map((c) => ({ ...c, rotationY: Number.isFinite(c.rotationY) ? c.rotationY : 0 })) : [];
  plotCache.set(L, out);
  return out;
}

const zoneCache = new WeakMap<object, SeaZone[]>();
export function seaZones(L: HarbourLayout | null): SeaZone[] {
  if (!L) return [];
  let out = zoneCache.get(L);
  if (out) return out;
  const raw = (L as { seaZones?: unknown }).seaZones;
  out = Array.isArray(raw) ? raw.filter((z): z is SeaZone => !!z && typeof z === "object" && typeof (z as SeaZone).id === "string"
    && Array.isArray((z as SeaZone).polygon) && (z as SeaZone).polygon.length >= 3 && isVec((z as SeaZone).labelAnchor, 2)) : [];
  zoneCache.set(L, out);
  return out;
}

/** Civic kind → the panel / landmark id the UI uses for it. Harbour offices are harbours, not landmarks. */
export const CIVIC_PANEL_ID: Record<string, string> = {
  customs: "customs-house", stormstation: "storm-mast", shipyard: "slipway",
  mint: "mint", burn: "burn", registry: "registry", chartroom: "chartroom", harbourmaster: "harbourmaster", keeperslog: "keeperslog",
};

/** Height of each civic model's tag anchor above its plot (m; the civic manifest's tallest features). */
export const CIVIC_TOP: Record<string, number> = {
  mint: 18.2, burn: 16.5, shipyard: 22, customs: 23.6, registry: 22.6, chartroom: 8.8, stormstation: 30, harbourmaster: 24.3, keeperslog: 10, "harbour-office": 17,
};
export const civicTop = (kind: string) => CIVIC_TOP[kind] ?? CIVIC_TOP[kind.split(":")[0]] ?? 14;

/** Names for the places that are not (or not only) layout landmarks. */
export const PLACE_NAME: Record<string, string> = {
  mint: "The Mint", burn: "The Burn", slipway: "The Shipyard", "customs-house": "Customs House", registry: "The Registry",
  chartroom: "The Chart Room", "storm-mast": "Storm-signal Station", harbourmaster: "Harbourmaster’s Office", keeperslog: "The Keeper’s Log",
  pharos: "The Pharos", "harbour-tug": "Harbour tug", shoals: "The Shoals", "far-ports": "The Far Ports", "wreck-cove": "Wreck Cove", "the-roads": "The Red Passage",
  warehouse: "Bonded Warehouse", "reserve-anchorage": "Reserve Anchorage",
  "stroll-garden": "Stroll Garden", "pharos-crag": "Pharos Crag", "civic-acropolis": "Civic Acropolis", "heptastadion-arch": "Heptastadion Arch",
};

/**
 * The archipelago's set pieces that open as places of their own (v3): the garden islet, the Pharos's crag, the civic
 * acropolis and the arch. They have no reading of their own, so the panel names them (facts.ts PANEL_LANDMARKS keeps
 * the places that carry one); the store opens either set.
 */
export const INSPECTABLE_PLACES: ReadonlySet<string> = new Set(["stroll-garden", "pharos-crag", "civic-acropolis", "heptastadion-arch"]);

/** A sea zone that opens a panel (as a landmark id), or null (open water and harbour water are handled apart). */
export const ZONE_PANEL: Record<string, string> = { shoals: "shoals", farPorts: "far-ports", wreckCove: "wreck-cove", roads: "the-roads", reserveAnchorage: "reserve-anchorage" };

/**
 * The sea zone behind a place id: by the zone's own id, else by the panel id its kind answers to (ZONE_PANEL). The
 * v3 Red Passage is polygon "passage" of kind "roads" and opens the "the-roads" panel, so a lookup by either id
 * finds it (a lookup by the panel id alone found nothing and claimed an empty passage).
 */
export function zoneFor(L: HarbourLayout | null, id: string): SeaZone | null {
  const zones = seaZones(L);
  return zones.find((z) => z.id === id) ?? zones.find((z) => z.kind !== "harbour" && ZONE_PANEL[z.kind] === id) ?? null;
}

/** The bridge (v3) whose deck footprint holds (x, z) within a margin (m), or null. */
export function bridgeAt(L: HarbourLayout | null, x: number, z: number, margin = 1.5): { id: string; name: string } | null {
  for (const b of (L as { bridges?: Array<{ id: string; name: string; a: Vec2; b: Vec2; width: number }> } | null)?.bridges ?? []) {
    if (!b || !isVec(b.a, 2) || !isVec(b.b, 2) || !Number.isFinite(b.width)) continue;
    const dx = b.b[0] - b.a[0], dz = b.b[1] - b.a[1], l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - b.a[0]) * dx + (z - b.a[1]) * dz) / l2)) : 0;
    if (Math.hypot(x - (b.a[0] + t * dx), z - (b.a[1] + t * dz)) <= b.width / 2 + margin) return { id: b.id, name: b.name };
  }
  return null;
}

/** The chain a harbour office stands for ("harbour-office:hyperliquid-l1" → "Hyperliquid L1"), by the layout's piers. */
export function officeChain(L: HarbourLayout | null, kind: string): string | null {
  if (!kind.startsWith("harbour-office:")) return null;
  const slug = kind.slice("harbour-office:".length);
  const slugOf = (s: string) => s.toLowerCase().replace(/\s+/g, "-");
  return L?.piers.find((p) => slugOf(p.chain) === slug || p.id === `pier-${slug}`)?.chain
    ?? seaZones(L).find((z) => z.chain && slugOf(z.chain) === slug)?.chain
    ?? chainIslands(L).find((i) => slugOf(i.chain!) === slug || i.id === slug || i.id === `island-${slug}`)?.chain ?? null;
}

// ------------------------------------------------------------------ v3 archipelago islands

const islandCache = new WeakMap<object, IslandV3[]>();
/**
 * v3 islands, structurally validated (an older layout has none). Read from `layout.islands` alone: no
 * assumption that the land is one island, nor that it fits any clip rectangle.
 */
export function archipelagoIslands(L: HarbourLayout | null): IslandV3[] {
  if (!L || L.version !== 3) return [];
  let out = islandCache.get(L);
  if (out) return out;
  const raw = (L as { islands?: unknown }).islands;
  out = Array.isArray(raw) ? raw.filter((i): i is IslandV3 => !!i && typeof i === "object" && typeof (i as IslandV3).id === "string"
    && Array.isArray((i as IslandV3).land) && (i as IslandV3).land.some((p) => !!p && Array.isArray(p.outer) && p.outer.length >= 3)) : [];
  islandCache.set(L, out);
  return out;
}

/** The v3 islands that are a chain's harbour island (a chain, and a harbour that names one of the layout's piers). */
export function chainIslands(L: HarbourLayout | null): IslandV3[] {
  if (!L) return [];
  const piers = new Set(L.piers.map((p) => p.id));
  return archipelagoIslands(L).filter((i) => typeof i.chain === "string" && i.chain.length > 0 && (i.harbourIds ?? []).some((h) => piers.has(h)));
}

/** The v3 island whose land (any polygon's outer ring minus its holes) contains (x, z), or null. Bounds first, then exact. */
export function islandAt(L: HarbourLayout | null, x: number, z: number): IslandV3 | null {
  for (const isl of archipelagoIslands(L)) {
    const b = isl.bounds;
    if (b?.min && b.max && (x < b.min[0] || x > b.max[0] || z < b.min[2] || z > b.max[2])) continue;
    for (const p of isl.land) {
      if (!p || !Array.isArray(p.outer) || p.outer.length < 3 || !inPoly(x, z, p.outer)) continue;
      if ((p.holes ?? []).some((h) => Array.isArray(h) && h.length >= 3 && inPoly(x, z, h))) continue;
      return isl;
    }
  }
  return null;
}

/** The chain whose harbour island holds (x, z) (v3), or null (open water, the crag, a civic island, an older layout). */
export function islandChainAt(L: HarbourLayout | null, x: number, z: number): string | null {
  const isl = islandAt(L, x, z);
  return isl && chainIslands(L).includes(isl) ? isl.chain! : null;
}

/** A chain's house colour: the eight piered chains' crest colours, else a stable hue from its name. */
export function chainColor(chain: string): string {
  const known = CHAIN_COLOR[chain];
  if (known) return known;
  let h = 2166136261;
  for (let i = 0; i < chain.length; i++) h = Math.imul(h ^ chain.charCodeAt(i), 16777619);
  return `hsl(${(h >>> 0) % 360} 55% 52%)`;
}

/** Point in the plot's rotated footprint, with a margin (m). Front (+z local) faces the water. */
export function inPlot(p: CivicPlot, x: number, z: number, margin = 0): boolean {
  const dx = x - p.position[0], dz = z - p.position[2];
  const c = Math.cos(p.rotationY), s = Math.sin(p.rotationY);
  // world → local: the inverse of three.js rotation.y (local → world is x = lx c + lz s, z = −lx s + lz c)
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  return Math.abs(lx) <= p.footprint[0] / 2 + margin && Math.abs(lz) <= p.footprint[1] / 2 + margin;
}

/** The civic plot behind a panel id (the first one), or null. */
export function plotFor(L: HarbourLayout | null, panelId: string): CivicPlot | null {
  return civicPlots(L).find((p) => CIVIC_PANEL_ID[p.kind] === panelId) ?? null;
}

/** The display name of a landmark / place id. */
export function placeName(L: HarbourLayout | null, id: string): string {
  return PLACE_NAME[id] ?? seaZones(L).find((z) => z.id === id)?.name ?? L?.landmarks.find((l) => l.id === id)?.name ?? id;
}

export function inPoly(x: number, z: number, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    // indexed, not destructured: no iterator per vertex on a per-frame path (galleys' brailing)
    const pi = poly[i], pj = poly[j], xi = pi[0], zi = pi[1], xj = pj[0], zj = pj[1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** House colours of the eight piered chains (civic manifest `chains`), by display name. */
export const CHAIN_COLOR: Record<string, string> = {
  Ethereum: "#627EEA", Tron: "#D8322B", BSC: "#F0B90B", Solana: "#9945FF", "Hyperliquid L1": "#3FC1AE", Base: "#0052FF", Arbitrum: "#28A0F0", Polygon: "#8247E5",
};

/** Flow-scope chain ids → display names ("ethereum" → "Ethereum"). */
export const scopeName = (id: string) => ({ ethereum: "Ethereum", base: "Base", arbitrum: "Arbitrum", "arbitrum-one": "Arbitrum" } as Record<string, string>)[id.toLowerCase()] ?? id.charAt(0).toUpperCase() + id.slice(1);
