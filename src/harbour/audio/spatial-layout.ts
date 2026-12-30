/**
 * Where the harbour's sound sources lie and how a listener hears them: the one geometry the Feeder (live) and the
 * offline layout snapshots (scripts/audio/v3-snapshots.mts) share. Pure numbers: no DOM, no Three, no Web Audio.
 */

import type { HarbourLayout, Vec2, Vec3 } from "../layout/types";

/** P6 layout additions read here, all optional (older layouts simply have no Mint / no pharos block). */
interface CivicLayout { civic?: Array<{ kind: string; position: Vec3 }> }
type Island = NonNullable<HarbourLayout["islands"]>[number];

/** One land polygon of an island: its outer ring and any holes (the Stroll Garden's lagoon). */
interface LandPart { outer: Vec2[]; holes: Vec2[][] }
/** Where the sound sources sit, gathered once per layout. */
export interface Sources {
  land: LandPart[];
  berths: Vec2[];
  reef: Vec2 | null;
  /** fallback lantern position when the lighthouse service is absent (live lanternPosition wins) */
  fire: Vec3 | null;
  mint: Vec3 | null;
  burn: Vec3 | null;
  ship: Vec3 | null;
  cove: Vec2 | null;
  /** the town's lit windows say where its roofs and quays are */
  town: Vec2[];
  trees: Vec2[];
  waterfall: Vec3[];
  garden: Vec2 | null;
  reserve: Vec2 | null;
  monument: Vec3[];
  /** each monument's tint, 0 ashlar stone … 1 timber (by its port archetype), in `monument`'s order */
  tint: number[];
  /** the Heptastadion arch's hanging lanterns (its soffit), the genius loci's stone vault */
  arches: Vec3[];
}

/** Port archetype → the monument's voice in the wind: 0 ashlar stone … 1 timber (unknown archetypes are stone). */
const MONUMENT_TINT: Readonly<Record<string, number>> = {
  "zakros-minoan": 1, "canopus-canal": 0.8, "carthage-cothon": 0.6, "rhodes-mandraki": 0.25,
};

const centroid = (pts: ReadonlyArray<Vec2>): Vec2 | null => {
  if (!pts.length) return null;
  let x = 0, z = 0;
  for (const p of pts) { x += p[0]; z += p[1]; }
  return [x / pts.length, z / pts.length];
};
/** A finite point from an [x, y, z] tuple or an { x, y, z } object, else null. */
export const vec3Of = (v: unknown): Vec3 | null => {
  if (!v) return null;
  if (Array.isArray(v)) {
    return v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]) ? [v[0], v[1], v[2]] : null;
  }
  const o = v as { x?: unknown; y?: unknown; z?: unknown };
  return typeof o.x === "number" && Number.isFinite(o.x) && typeof o.y === "number" && Number.isFinite(o.y)
    && typeof o.z === "number" && Number.isFinite(o.z) ? [o.x, o.y, o.z] : null;
};

/** An island's grounded centre: its layout anchor, else the centre of its land bounds. */
function islandCentre(isl: Island): Vec2 | null {
  if (isl.center && Number.isFinite(isl.center[0]) && Number.isFinite(isl.center[1])) return [isl.center[0], isl.center[1]];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of isl.land ?? []) for (const [x, z] of p.outer ?? []) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  return Number.isFinite(x0) && Number.isFinite(x1) && Number.isFinite(z0) && Number.isFinite(z1) ? [(x0 + x1) / 2, (z0 + z1) / 2] : null;
}

/** Signed area (shoelace) of a land ring. */
function ringArea(ring: ReadonlyArray<Vec2>): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return a / 2;
}

/** Area centroid of a land ring (falls back to the vertex average for degenerate rings). */
export function ringCentroid(ring: ReadonlyArray<Vec2>): Vec2 | null {
  if (ring.length < 3) return centroid(ring);
  let a = 0, x = 0, z = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const cross = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += cross;
    x += (ring[j][0] + ring[i][0]) * cross;
    z += (ring[j][1] + ring[i][1]) * cross;
  }
  return Math.abs(a) > 1e-9 ? [x / (3 * a), z / (3 * a)] : centroid(ring);
}

/** Forest anchor: the centroid of the island's largest land part, not the raw center (open water on 5-part islands). */
function islandTreeAnchor(isl: Island): Vec2 | null {
  let best: Vec2[] | null = null, bestArea = -1;
  for (const part of isl.land ?? []) {
    const outer = part.outer ?? [];
    if (!outer.length) continue;
    const area = Math.abs(ringArea(outer));
    if (area > bestArea) { bestArea = area; best = outer; }
  }
  return (best ? ringCentroid(best) : null) ?? islandCentre(isl);
}

export function gatherSources(L: HarbourLayout & CivicLayout): Sources {
  const shoals = L.zones?.shoals?.polygon, wc = L.zones?.wreckCove?.polygon;
  const reef = centroid(shoals ?? []);
  const ph = L.pharos?.position ?? L.landmarks?.find((l) => l.id === "pharos")?.position;
  // the fire burns in the lantern near the top of the ~100 m tower
  const fire: Vec3 | null = ph ? [ph[0], ph[1] + (L.pharos ? 82 : 30), ph[2]] : null;
  const m = L.civic?.find((c) => c.kind === "mint")?.position ?? null;
  const y = L.civic?.find((c) => c.kind === "shipyard")?.position ?? null;
  const bu = L.civic?.find((c) => c.kind === "burn")?.position ?? null;
  // every island's land polygons (outer + holes): v3's 11 islands, incl. the lagoon hole and the cove's land parts
  const land: LandPart[] = L.islands
    ? L.islands.flatMap((i) => (i.land ?? []).map((p) => ({ outer: p.outer ?? [], holes: p.holes ?? [] })))
    : (L.island?.coast?.length ? [{ outer: L.island.coast, holes: [] }] : []);
  // the cove's sound follows the memorial arc (its posts are the cove's centre of attention), else the zone centroid
  const arc = L.zones?.wreckCove?.memorialArc ?? [];
  const arcCentre = (): Vec2 | null => {
    if (!arc.length) return centroid(wc ?? []);
    let x = 0, z = 0;
    for (const p of arc) { x += p.position[0]; z += p.position[2]; }
    return [x / arc.length, z / arc.length];
  };
  const cove = arcCentre();
  // the Stroll Garden's trees sit at its island centre (fallback: its land bounds)
  const islands = L.islands ?? [];
  const gardenIsland = islands.find((i) => i.id === "stroll-garden");
  const trees: Vec2[] = [];
  if (gardenIsland) {
    const c = islandTreeAnchor(gardenIsland);
    if (c) trees.push(c);
  }
  // forested islands: every island interior except the bare Pharos crag and the wreck-strewn cove
  for (const isl of islands) {
    if (isl === gardenIsland || isl.id === "pharos-crag" || isl.id === "wreck-cove") continue;
    const c = islandTreeAnchor(isl);
    if (c) trees.push(c);
  }
  // the garden's voice: the lagoon hole centroid, else the island centre
  const gardenHole = gardenIsland?.land?.flatMap((p) => p.holes ?? []).find((h) => h.length >= 3);
  const garden = (gardenHole ? centroid(gardenHole) : null) ?? (gardenIsland ? islandCentre(gardenIsland) : null);
  // waterfalls: the mist pool (fallback: the foot, then the lip)
  const waterfall: Vec3[] = [];
  for (const w of L.waterfalls ?? []) {
    const p = vec3Of(w.mistOrigin) ?? vec3Of(w.bottom) ?? vec3Of(w.top);
    if (p) waterfall.push(p);
  }
  // the seven outer islands' port monuments
  const monument: Vec3[] = [], tint: number[] = [];
  for (const p of L.archipelago?.portMonuments ?? []) {
    const v = vec3Of(p.position);
    if (v) { monument.push(v); tint.push(MONUMENT_TINT[p.archetype] ?? 0); }
  }
  const reserve = centroid(L.zones?.reserveAnchorage?.polygon ?? []);
  return {
    land,
    berths: (L.piers ?? []).flatMap((p) => p.berths.map((b) => [b.position[0], b.position[2]] as Vec2)),
    cove, reef, fire, mint: m ? [m[0], m[1] + 12, m[2]] : null, ship: y ? [y[0], y[1] + 4, y[2]] : null, burn: bu ? [bu[0], bu[1] + 8, bu[2]] : null,
    town: (L.lights ?? []).filter((l) => l.kind === "window").map((l) => [l.position[0], l.position[2]] as Vec2),
    trees, waterfall, garden, reserve, monument, tint,
    // the Heptastadion's central arch, marked by the lanterns hung beneath it
    arches: (L.lights ?? []).filter((l) => l.kind === "arch_lamp").map((l) => l.position as Vec3),
  };
}

/** A listener: where it hears from, and its right (rx, rz) and look (fx, fz) on the ground. */
export interface Listener {
  readonly x: number; readonly y: number; readonly z: number;
  readonly rx: number; readonly rz: number; readonly fx: number; readonly fz: number;
}
/** How a source reaches a listener: nearness 0..1, pan −1..1 across its look, and how far behind it lies 0..1. */
export interface Heard { readonly near: number; readonly pan: number; readonly back: number }

/** The bearing of (x, z) across a listener's look: −1 left … 1 right, soft near the listener. */
export function panOf(l: Listener, x: number, z: number): number {
  const dx = x - l.x, dz = z - l.z;
  return Math.max(-1, Math.min(1, (dx * l.rx + dz * l.rz) / (Math.hypot(dx, dz) + 40)));
}

/** How far behind a look along (fx, fz) the offset (dx, dz) lies: 0 ahead or beside … →1 straight behind (soft near the listener). */
export function behindOf(dx: number, dz: number, fx: number, fz: number): number {
  return Math.max(0, Math.min(1, -(dx * fx + dz * fz) / (Math.hypot(dx, dz) + 40)));
}

/** A source at (x, z), height `y`: its nearness falls with the square of the distance, 1 within about `ref` metres. */
export function hear(l: Listener, x: number, z: number, y: number, ref: number): Heard {
  const d = Math.hypot(x - l.x, z - l.z), h = l.y - y;
  return { near: Math.min(1, (ref * ref) / (d * d + h * h + 1)), pan: panOf(l, x, z), back: behindOf(x - l.x, z - l.z, l.fx, l.fz) };
}

/** The point of the outer coasts nearest to (px, pz): ocean surf follows them; the koi lagoon has its own voice. */
function nearestCoast(px: number, pz: number, land: readonly LandPart[]): Vec2 | null {
  let best: Vec2 | null = null, bd = Infinity;
  for (const { outer } of land) for (let i = 0, n = outer.length; i < n; i++) {
    const a = outer[i], b = outer[(i + 1) % n];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = dx * dx + dz * dz;
    const t = l ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / l)) : 0;
    const x = a[0] + t * dx, z = a[1] + t * dz, d = Math.hypot(px - x, pz - z);
    if (d < bd) { bd = d; best = [x, z]; }
  }
  return best;
}

/** Even-odd point in polygon. */
function inside(px: number, pz: number, poly: readonly Vec2[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > pz) !== (b[1] > pz) && px < ((b[0] - a[0]) * (pz - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/** Index of the point of `pts` nearest to (x, z) on the ground (−1: none); `v` is the index of its z. */
function nearest(x: number, z: number, pts: ReadonlyArray<Vec2 | Vec3>, v: 1 | 2): number {
  let best = -1, bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], d = Math.hypot(p[0] - x, p[v]! - z);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

const at2 = (l: Listener, p: Vec2 | null | undefined, ref: number): Heard | null => (p ? hear(l, p[0], p[1], 0, ref) : null);
const at3 = (l: Listener, p: Vec3 | null | undefined, ref: number): Heard | null => (p ? hear(l, p[0], p[2], p[1], ref) : null);

/** The analytical and place voices, always heard from the camera's listener. A source the layout lacks is null. */
export function hearHarbour(S: Sources, l: Listener) {
  const shore = at2(l, nearestCoast(l.x, l.z, S.land), 150);
  const onLand = S.land.some((p) => p.outer.length > 2 && inside(l.x, l.z, p.outer)
    && !p.holes.some((h) => h.length > 2 && inside(l.x, l.z, h)));
  return {
    shore: shore ?? { near: 0.4, pan: 0, back: 0 },
    harbour: at2(l, S.berths[nearest(l.x, l.z, S.berths, 1)], 120)?.near ?? 0.3,
    land: onLand ? hear(l, l.x, l.z, 0, 170).near : 0.4 * (shore?.near ?? 0.4),
    reef: at2(l, S.reef, 160),
    mint: at3(l, S.mint, 80),
    burn: at3(l, S.burn, 70),
    ship: at3(l, S.ship, 80),
    cove: at2(l, S.cove, 120),
    town: at2(l, S.town[nearest(l.x, l.z, S.town, 1)], 120),
    garden: at2(l, S.garden, 120),
    reserve: at2(l, S.reserve, 160),
  };
}

/** The decorative voices (trees, falls, monuments, arches), heard from the deck in follow mode. */
export function hearDecor(S: Sources, l: Listener) {
  const w = nearest(l.x, l.z, S.waterfall, 2), m = nearest(l.x, l.z, S.monument, 2);
  // the two falls: each Taki read follows its own fall (the nearer leads), sharing power by nearness
  const fall = at3(l, S.waterfall[w], 140), other = fall && S.waterfall.length > 1 ? at3(l, S.waterfall[w === 0 ? 1 : 0], 140) : null;
  const monument = at3(l, S.monument[m], 140);
  return {
    trees: at2(l, S.trees[nearest(l.x, l.z, S.trees, 1)], 140),
    fall,
    fall2: fall && other ? { pan: other.pan, balance: fall.near + other.near > 1e-6 ? fall.near / (fall.near + other.near) : 0.5 } : null,
    monument: monument && { ...monument, tint: S.tint[m] ?? 0 },
    arch: at3(l, S.arches[nearest(l.x, l.z, S.arches, 2)], 60)?.near ?? 0,
  };
}
