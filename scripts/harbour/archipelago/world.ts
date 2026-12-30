import type {
  BridgeV3, HarbourLayout, HullClass, IslandV3, LaneEdgeV3, LayoutHullTable,
  Pier, PolygonV3, PortMonumentAnchorV3, Vec2, Vec3,
} from "../../../src/harbour/layout/types";
import type { CivicPlot, SeaZone } from "../../../src/harbour/identity/types";
import { slotFootprint } from "../../../src/harbour/sim/footprint";
import fleet from "../../../src/harbour/sim/hull-footprints.json";
import civicKit from "../../../public/harbour/civic/manifest.json";
import requirements from "../blender/island/capacity.json";
import { composeCove, COVE_LABEL, COVE_STACKS, CoveGround, coveGrid, coveOutline, coveStackOutline, coveZone } from "./cove";

export type World = HarbourLayout & Required<Pick<HarbourLayout,
  "islands" | "bridges" | "lanesV3" | "waterfalls" | "archipelago" | "moorings" |
  "lights" | "sea" | "seaZones" | "civic" | "labels" | "pharos">>;
export const capacity: Record<string, Record<HullClass, number>> = requirements;
export const cells = ["archipelago-west", "archipelago-east", "archipelago-outer"];
const hull: LayoutHullTable = {
  classes: ["flagship", "large", "medium", "small", "boat", "skiff"],
  loa: { flagship: 26, large: 18, medium: 13, small: 10, boat: 7.5, skiff: 5 },
  beam: { flagship: 6.6, large: 5.2, medium: 4.8, small: 3.4, boat: 3.2, skiff: 2.2 },
  mastAboveDeck: { flagship: 22, large: 15, medium: 10.5, small: 9, boat: 6.8, skiff: 4.7 },
  mooring: { flagship: "finger", large: "finger", medium: "finger", small: "finger", boat: "finger", skiff: "swing" },
};

/** Real civic GLB footprints [width, depth] in metres (local +Z is the front). */
export const kitFootprint: Record<string, [number, number]> = Object.fromEntries(
  Object.entries(civicKit.kinds as unknown as Record<string, { footprint?: number[] }>)
    .filter(([, k]) => k.footprint?.length === 2).map(([kind, k]) => [kind, [k.footprint![0], k.footprint![1]]]));
/**
 * The Pharos v3 GLB's square courtyard krepis (51.2 m incl. its corner buttresses), the stepped limestone crown
 * carved to seat it flush (52 m square at 26 m) and the seat height.
 */
export const PHAROS_BASE = 51.2, PHAROS_PLATEAU = 52, PHAROS_Y = 26;
/** The Pharos v3 lantern (88.2 m) and the tip of its statue's zenith ray (108.225 m), above the crown seat. */
export const PHAROS_LANTERN = PHAROS_Y + 88.2, PHAROS_TOP = PHAROS_Y + 108.225;
/** The v3 grand stair's foot lands 33.2 m (nosing 34.6 m) in front (local +Z) of the courtyard centre: a 26 m forecourt tongue receives it. */
export const PHAROS_FORECOURT = { half: 7, from: PHAROS_PLATEAU / 2, to: 41 };
/** Bespoke compiler-built hall (not a civic kit GLB). */
export const WAREHOUSE: [number, number] = [46, 18];

// Include unscaled Titan hulls as well as ordinary variants scaled to the class LOA.
export function envelope(cls: HullClass) {
  let { loa: length, beam } = slotFootprint(cls, hull);
  for (const h of fleet) if (h.class === cls) {
    const size = h.family === "titan" ? h.loa_m : hull.loa[cls];
    length = Math.max(length, size);
    beam = Math.max(beam, h.beam_m * size / h.loa_m);
  }
  return { length, beam, radius: Math.hypot(length, beam) / 2 };
}

export function ellipse([x, z]: Vec2, rx: number, rz = rx, n = 32, phase = 0): Vec2[] {
  return Array.from({ length: n }, (_, i) => {
    const t = i * Math.PI * 2 / n + phase;
    return [x + rx * Math.cos(t), z + rz * Math.sin(t)];
  });
}

export function strip(a: Vec2, b: Vec2, width: number): PolygonV3 {
  const dx = b[0] - a[0], dz = b[1] - a[1], f = width / (2 * Math.hypot(dx, dz));
  const side = ([x, z]: Vec2, sign: number): Vec2 => [x - dz * f * sign, z + dx * f * sign];
  return { outer: [side(a, -1), side(b, -1), side(b, 1), side(a, 1)], holes: [] };
}

export function axis({ a, b }: Pick<BridgeV3, "a" | "b">) {
  const dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz);
  const point = (s: number, side = 0): Vec2 =>
    [a[0] + (dx * s - dz * side) / length, a[1] + (dz * s + dx * side) / length];
  return { length, point };
}

/** A rotated rectangle's corners: centre, yaw (local +Z → world (sin, cos)), width along local X, depth along Z. */
export function box([x, z]: Vec2, yaw: number, w: number, d: number, pad = 0): Vec2[] {
  const c = Math.cos(yaw), s = Math.sin(yaw), hw = w / 2 + pad, hd = d / 2 + pad;
  return ([[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]] as Vec2[]).map(([u, t]) => [x + u * c + t * s, z - u * s + t * c]);
}

/** Local plot point (x along width, z toward the front) to world XZ. */
export function local([x, z]: Vec2, yaw: number, [u, t]: Vec2): Vec2 {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [x + u * c + t * s, z - u * s + t * c];
}

// ------------------------------------------------------------------ the Heptastadion

/**
 * Basket-handle voussoir soffit (superellipse, exponent 3): springing 26 m at ±40 m, certified crown 40 m.
 * The full haunch keeps USDT (31.137 m measured masthead) clear across her whole heeling corridor.
 */
export const ARCH = { spring: 26, crown: 40, half: 40, power: 3 };
export const archUnderside = (t: number) =>
  +(ARCH.spring + (ARCH.crown - ARCH.spring) * Math.max(0, 1 - Math.abs(t) ** ARCH.power) ** (1 / ARCH.power)).toFixed(4);
/** Heptastadion deck top (m) at distance s along a 179 m axis: 12 m landings rising to 44.2 m over the crown. */
export const heptaDeck = (s: number, length: number) => 12 + 32.2 * Math.max(0, Math.sin(Math.PI * s / length)) ** 0.7;
/** Hanging lanterns: 1.6 m outboard of each parapet, 3.4 m below the deck, under every 12 m soffit rib of the central arch. */
export const LANTERN_STATIONS = [-36, -24, -12, 0, 12, 24, 36];
/** Soffit ribs of the central arch (m from mid-span): they carry the certified underside; coffers recess between them. */
export const ARCH_RIBS = [-36, -24, -12, 0, 12, 24, 36];
/**
 * A slender cutwater pier along the axis from s0 to s1: a 15 m shaft across the deck with pointed prows facing the
 * north and south current (`prow` m beyond each face).
 */
export function cutwater(point: (s: number, side?: number) => Vec2, s0: number, s1: number, half = 7.5, prow = 6): PolygonV3 {
  const sc = (s0 + s1) / 2;
  return { outer: [point(s0, -half), point(sc, -half - prow), point(s1, -half), point(s1, half), point(sc, half + prow), point(s0, half)], holes: [] };
}
function bridges(): BridgeV3[] {
  const grand: Pick<BridgeV3, "a" | "b"> = { a: [-92, 105], b: [76, 42] };
  const { point, length } = axis(grand), mid = length / 2;
  const underside: Vec2[] = Array.from({ length: 21 }, (_, i) => {
    const t = i / 10 - 1;
    return [mid + t * ARCH.half, archUnderside(t)];
  });
  return [{
    ...grand, id: "bridge-heptastadion", name: "Grand Heptastadion Arch",
    islands: ["stroll-garden", "civic-acropolis"], width: 12,
    piers: [strip(point(-4), point(6), 20), cutwater(point, mid - 50, mid - 40), cutwater(point, mid + 40, mid + 50),
      strip(point(length - 6), point(length + 4), 20)],
    spans: [{ id: "central-arch", startM: mid - 40, endM: mid + 40, clearWidthM: 80,
      underside, laneIds: ["passage-south", "south-passage"] }],
  }, {
    id: "bridge-koi-garden", name: "Koi Lagoon", islands: ["stroll-garden", "stroll-garden"],
    a: [-178, 80], b: [-142, 80], width: 3, spans: [],
    piers: [-178, -142].map(x => strip([x - 1, 80], [x + 1, 80], 4)),
  }];
}

// ------------------------------------------------------------------ ports and their coves

/**
 * A marina is authored in its own cove frame: `a` runs along the quay (u), `b` out to sea (n).
 * `facing` is the cove opening as a bow heading (n = (sin, cos)); u = (cos, -sin).
 * Outer islands give their centre `at`; the quay line lies `back` m seaward of it and the marina
 * slides `slide` m along it. Ethereum's grand marina is placed by its arm-0 root `origin`.
 */
export interface PortSpec {
  chain: string; elevation: number; target: number; flags: number;
  /** Berth run (m) of each finger, arm 0 first (the last value repeats): staggered lengths give every cove its own silhouette. */
  facing: number; runs: number[];
  origin?: Vec2;
  at?: Vec2; back?: number; slide?: number;
  /**
   * Outer island silhouette: minimum radii along u / n, harmonic seed, headland side (-1 arm-0 side, 1 far side;
   * moorings ride off the other end), Mediterranean port archetype, an extra lobe [bearing (rad, cove frame: 0 = +u,
   * π/2 = seaward), reach (m beyond the superellipse), width (rad)] and rocky islets [bearing, gap beyond the coast (m), radius (m)].
   */
  isle?: { ru: number; rn: number; seed: number; headland: number; archetype: Archetype; lobe: Vec3; islets: Vec3[] };
}
/** The eight Mediterranean port archetypes: one unmistakable landform per chain (Ethereum keeps the Acropolis). */
export type Archetype = "alexandria-mouseion" | "carthage-cothon" | "rhodes-mandraki" | "thera-caldera" | "canopus-canal"
  | "zakros-minoan" | "samothrace-obelisk" | "ortygia-bastion";

const deg = Math.PI / 180;
export const ports: PortSpec[] = [
  { chain: "Ethereum", elevation: 36, target: 335, flags: 2, origin: [262, -128], facing: 0, runs: [176, 214, 228, 204, 186] },
  { chain: "Tron", elevation: 22, target: 16, flags: 2, at: [306, -410], facing: -42 * deg, runs: [34, 46], back: 34, slide: -6,
    isle: { ru: 52, rn: 42, seed: 1, headland: 1, archetype: "carthage-cothon", lobe: [-2.2, 10, 0.5], islets: [[-1.2, 9, 7], [-2.5, 7, 4.5]] } },
  { chain: "Hyperliquid L1", elevation: 26, target: 20, flags: 1, at: [-500, -313], facing: 45 * deg, runs: [60, 30], back: 36, slide: 8,
    isle: { ru: 54, rn: 42, seed: 2, headland: -1, archetype: "ortygia-bastion", lobe: [-0.9, 0, 0.45], islets: [[-1.9, 10, 8]] } },
  { chain: "BSC", elevation: 16, target: 40, flags: 1, at: [590, 74], facing: -140 * deg, runs: [62, 80], back: 40, slide: -6,
    isle: { ru: 60, rn: 48, seed: 3, headland: 1, archetype: "zakros-minoan", lobe: [-2.6, 0, 0.55], islets: [[-1.5, 8, 6], [-0.7, 11, 4]] } },
  { chain: "Solana", elevation: 22, target: 42, flags: 1, at: [415, 360], facing: -142 * deg, runs: [72, 58, 40], back: 40, slide: 8,
    isle: { ru: 62, rn: 50, seed: 4, headland: -1, archetype: "rhodes-mandraki", lobe: [-1.3, 22, 0.5], islets: [[-2.3, 9, 7.5]] } },
  { chain: "Base", elevation: 24, target: 53, flags: 1, at: [74, 438], facing: 176 * deg, runs: [92, 74], back: 42, slide: -4,
    isle: { ru: 66, rn: 50, seed: 5, headland: 1, archetype: "thera-caldera", lobe: [-1.6, 14, 0.6], islets: [[-1.8, 10, 6.5], [-2.6, 6, 4]] } },
  // Arbitrum's inner (north-west) finger is kept short (46 m run) and the cove sits 12 m further south-west, so that
  // neither the finger nor its moored hulls reach the bottom-left corner of the 600x720 portrait landing frame.
  { chain: "Arbitrum", elevation: 21, target: 37, flags: 0, at: [-262, 412], facing: 134 * deg, runs: [62, 46], back: 40, slide: 6,
    isle: { ru: 60, rn: 48, seed: 6, headland: -1, archetype: "canopus-canal", lobe: [-2.4, 12, 0.45], islets: [[-1.1, 9, 6]] } },
  { chain: "Polygon", elevation: 27, target: 33, flags: 0, at: [-452, 176], facing: 82 * deg, runs: [72, 56], back: 38, slide: -8,
    isle: { ru: 58, rn: 46, seed: 7, headland: 1, archetype: "samothrace-obelisk", lobe: [-1.6, 0, 0.55], islets: [[-2.4, 8, 5.5], [-0.8, 12, 4.5]] } },
];

/**
 * Seat 4A/4B contract: every outer chain island's levelled ashlar monument plaza. `footprint` [W, D] (m) is the seat the
 * lazily loaded port monument GLB fits inside (local X / Z, front +Z seaward along the cove facing); `plaza` is the
 * preferred cove-frame centre (a, b) and `y` the plaza top (the GLB origin). The compiler slides the plaza toward the
 * island centre until it stands wholly on land, clear of the harbour office; the terrain is levelled beneath it.
 */
export interface PortStyle {
  slug: string; archetype: Archetype; footprint: [number, number]; plaza: Vec2; y: number;
}
export const PORT_STYLE: Record<string, PortStyle> = {
  Tron: { slug: "tron", archetype: "carthage-cothon", footprint: [22, 16], plaza: [50, -18], y: 4.8 },
  Solana: { slug: "solana", archetype: "rhodes-mandraki", footprint: [26, 12], plaza: [24, -64], y: 12 },
  Base: { slug: "base", archetype: "thera-caldera", footprint: [24, 18], plaza: [52, -60], y: 25 },
  Arbitrum: { slug: "arbitrum", archetype: "canopus-canal", footprint: [18, 16], plaza: [46, -34], y: 11 },
  BSC: { slug: "bsc", archetype: "zakros-minoan", footprint: [32, 16], plaza: [41, -52], y: 16.2 },
  Polygon: { slug: "polygon", archetype: "samothrace-obelisk", footprint: [16, 16], plaza: [30, -54], y: 27 },
  "Hyperliquid L1": { slug: "hyperliquid", archetype: "ortygia-bastion", footprint: [20, 18], plaza: [-24, -52], y: 19 },
};
/** A plaza's stepped ashlar courses step out this far (m) beyond the [W, D] seat on every side (outermost course). */
export const PLAZA_STEP = 3.5;
/**
 * The chain ports' herm-pillar beacons (P2-12: the old 25 m Chain Banner Masts, their blank cloth slabs retired; the
 * office's animated CrestFlags stay each port's single heraldic flag) stand this tall (m) above their footing, the
 * bronze finial included.
 */
export const MAST_HEIGHT = 14;
/**
 * Ports whose beacon seat is left bare (its footprint still reserved, so the crown and planting stay as authored):
 * Hyperliquid's crowded headland, where the mast's blank teal slab collided with the harbour office.
 */
export const RETIRED_MASTS: ReadonlySet<string> = new Set(["Hyperliquid L1"]);

export function frame(p: { origin: Vec2; facing: number }) {
  const n: Vec2 = [Math.sin(p.facing), Math.cos(p.facing)], u: Vec2 = [Math.cos(p.facing), -Math.sin(p.facing)];
  const at = (a: number, b: number): Vec2 => [p.origin[0] + a * u[0] + b * n[0], p.origin[1] + a * u[1] + b * n[1]];
  const heading = (da: number, db: number) => Math.atan2(da * u[0] + db * n[0], da * u[1] + db * n[1]);
  const toLocal = ([x, z]: Vec2): Vec2 => {
    const dx = x - p.origin[0], dz = z - p.origin[1];
    return [dx * u[0] + dz * u[1], dx * n[0] + dz * n[1]];
  };
  return { n, u, at, heading, toLocal };
}

const pierId = (chain: string) => "pier-" + chain.toLowerCase().replaceAll(" ", "-");
export const keyOf = (chain: string) => pierId(chain).slice(5);
export const gateId = (p: Pier) => "gate-" + p.id.slice(5);
const at = ([x, z]: Vec2, y = 0): Vec3 => [x, y, z];

/** Cove-frame extents of a laid-out marina (arms, finger ends, landing quays, aisles, gate). */
export interface MarinaShape { arms: number[]; ends: number[]; landings: Vec2[]; aLo: number; aHi: number; gate: Vec2; turn: number }

/**
 * Landward recess (m) of the waterfront between two stone landings at cove-frame u: a curved little bay behind the
 * moored hulls (they lie 5 m and more seaward of the quay line), nothing at a landing or beyond the outer ones.
 */
export function coveRecess(shape: Pick<MarinaShape, "landings">, u: number, max = 11) {
  const L = shape.landings;
  for (let k = 1; k < L.length; k++) {
    const a0 = L[k - 1][1], a1 = L[k][0];
    if (u > a0 && u < a1) return Math.min(max, 0.24 * (a1 - a0)) * Math.sin(Math.PI * (u - a0) / (a1 - a0)) ** 2;
  }
  return 0;
}

// Each double-loaded arm has one continuous turning aisle on each side.
// Keep bows at least 2.6 m off stone, even for the longest Titan.
function marina(port: PortSpec, moorings: World["moorings"]): { pier: Pier; shape: MarinaShape; origin: Vec2 } {
  let origin = port.origin ?? [0, 0];
  if (!port.origin) {
    // centre the laid-out marina on the island's quay line, then lay it out for real
    const { shape } = marina({ ...port, origin }, []), [nx, nz] = [Math.sin(port.facing), Math.cos(port.facing)];
    const slide = port.slide! - (shape.aLo + shape.aHi) / 2;
    origin = [port.at![0] + port.back! * nx + slide * nz, port.at![1] + port.back! * nz - slide * nx];
  }
  const { chain, target, flags, runs } = port, grand = chain === "Ethereum", id = pierId(chain), f = frame({ origin, facing: port.facing });
  const runOf = (k: number) => runs[Math.min(k, runs.length - 1)];
  const counts = { ...capacity[id], flagship: flags };
  counts.skiff += target - Object.values(counts).reduce((a, b) => a + b) - (grand ? 0 : 3);
  const pier: Pier = { id, chain, kind: grand ? "grand" : "cove", gate: [0, 0], segments: [], berths: [], berthCounts: counts };
  const gate = gateId(pier), arms: number[] = [], ends: number[] = [];
  const pending: Array<{ cls: HullClass; i: number; u: number; v: number; aisle: number; side: number }> = [];
  let arm = 0, side = 1, cursor = 0, depth = 0, end = 0, far = 0;
  const closeArm = () => {
    arms.push(arm);
    ends.push(end);
    pier.segments.push({ kind: "finger", a: f.at(arm, 0), b: f.at(arm, end), width: 1.8 });
  };
  for (const cls of hull.classes) {
    const { length, beam } = envelope(cls), pitch = beam + 1.15;
    for (let i = 0; i < counts[cls]; i++) {
      if (cursor + pitch > runOf(arms.length)) {
        if (side > 0) {
          closeArm();
          arm += depth + length + 22;
          end = 0;
        }
        side *= -1;
        cursor = 0;
      }
      if (!cursor) depth = length;
      const u = arm + side * (3.5 + length / 2), v = 5 + cursor + pitch / 2;
      pending.push({ cls, i, u, v, aisle: arm + side * (depth + 11), side });
      far = Math.max(far, arm + side * (3.5 + length));
      cursor += pitch;
      end = Math.max(end, 5 + cursor);
    }
  }
  closeArm();
  // the gate stands 25 m off the longest finger; hulls turn into their aisles 8 m inside it
  const mouth = Math.max(...ends) + 25, turn = mouth - 8;
  const aGate = Math.round((arms[0] + arms[arms.length - 1]) / 2 + 6);
  pier.gate = f.at(aGate, mouth);
  for (const { cls, i, u, v, aisle, side } of pending)
    pier.berths.push({ id: id + "/" + cls + "/" + (i + 1), class: cls, position: at(f.at(u, v)),
      headingRad: f.heading(-side, 0), gate,
      approach: [pier.gate, f.at(aisle, turn), f.at(aisle, v), f.at(u, v)] });
  // a stone landing quay at every finger root (the harbour office's at arm 0); curved coves recess between them
  const landings = arms.map((a, k): Vec2 => [k ? a - 9 : -8 - (grand ? 2 : 0), k === arms.length - 1 ? a + 7 : k ? a + 9 : a + 15]);
  for (const [lo, hi] of landings) pier.segments.push({ kind: "quay", a: f.at(lo, 0), b: f.at(hi, 0), width: 3 });
  const aHi = Math.max(far, arms[arms.length - 1] + 4), shelter = port.isle?.headland ?? 1;
  const moor: Vec2 = grand ? [-30, mouth + 8] : shelter > 0 ? [-8 - 22 - 28, 24] : [aHi + 22, 24];
  for (let i = 0; i < 3; i++) {
    const [u, v] = [moor[0] + 14 * i, moor[1]];
    moorings.push({ id: id + "/m-skiff/" + (i + 1), chain, class: "skiff", position: at(f.at(u, v)), swingRadius: 6.4,
      boatCenter: at(f.at(u, v + 3.5)), headingRad: f.heading(0, -1), gate,
      approach: [pier.gate, f.at(u, turn), f.at(u, v + 3.5)] } as World["moorings"][number]);
  }
  return { pier, shape: { arms, ends, landings, aLo: -8, aHi, gate: [aGate, mouth], turn }, origin };
}

// ------------------------------------------------------------------ islands

/** Deterministic hash noise in [-1, 1]. */
export function noise(seed: number, i: number) {
  const x = Math.sin(seed * 127.1 + i * 311.7) * 43758.5453;
  return 2 * (x - Math.floor(x)) - 1;
}

/** A star-shaped outline about `c`, sampled at the given angles (radians, world XZ). */
export interface Outline { center: Vec2; angles: number[]; radii: number[] }
export function outlinePoints(o: Outline): Vec2[] {
  return o.angles.map((t, i) => [o.center[0] + o.radii[i] * Math.cos(t), o.center[1] + o.radii[i] * Math.sin(t)]);
}

/** Star radius of a convex/star polygon about c along angle t (ray cast). */
export function starRadius(poly: Vec2[], [cx, cz]: Vec2, t: number) {
  const dx = Math.cos(t), dz = Math.sin(t);
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % poly.length];
    const ex = bx - ax, ez = bz - az, det = dx * -ez - dz * -ex;
    if (Math.abs(det) < 1e-12) continue;
    const ox = ax - cx, oz = az - cz;
    const r = (ox * -ez - oz * -ex) / det, s = (dx * oz - dz * ox) / det;
    if (r > 0 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.min(best, r);
  }
  return best;
}

/** Wrap an angle into (-π, π]. */
const wrapAngle = (t: number) => Math.atan2(Math.sin(t), Math.cos(t));

/**
 * Archetype plan polygons about the island centre in cove-frame (u, n) metres: the Zakros palace plateau's notched
 * rectangle (stepped back corners, never an organic dome) and the Samothrace peak's angular heptagon.
 */
export function archetypePlan(arch: Archetype, ru: number, rn: number, seed: number): Vec2[] | null {
  if (arch === "zakros-minoan") {
    const A = ru, B = rn, N1 = 18, N2 = 9;
    return [[A, B], [-A, B], [-A, -B + N1], [-A + N2, -B + N1], [-A + N2, -B + N2], [-A + N1, -B + N2], [-A + N1, -B],
      [A - N1, -B], [A - N1, -B + N2], [A - N2, -B + N2], [A - N2, -B + N1], [A, -B + N1]];
  }
  if (arch === "samothrace-obelisk") {
    const R = 0.56 * (ru + rn) + 4;
    return Array.from({ length: 7 }, (_, k): Vec2 => {
      const t = -Math.PI / 2 + 0.21 + k * 2 * Math.PI / 7, q = R * (1 + 0.07 * noise(seed * 3, k));
      return [q * Math.cos(t), q * Math.sin(t)];
    });
  }
  return null;
}
/** Ortygia's faceted bastion salients [cove-frame bearing (rad), reach beyond the curtain (m), half width (rad)]. */
export const BASTIONS: Vec3[] = [[2.98, 19, 0.17], [-2.62, 22, 0.18], [-1.72, 20, 0.17], [-0.78, 22, 0.18], [0.18, 15, 0.16]];

/** Cove-frame headland knob of an outer island: (hx, hz) relative to the island centre, its bearing and reach. */
export function headlandOf(p: PortSpec, shape: MarinaShape, origin: Vec2) {
  const f = frame({ origin, facing: p.facing }), isle = p.isle!;
  const [ca, cb] = f.toLocal(p.at!), quayB = -1.5 - cb;
  const cLo = shape.aLo - 6 - ca, cHi = shape.aHi + 10 - ca;
  const hx = isle.headland < 0 ? cLo - 14 : cHi + 14, hz = quayB + 22;
  return { hx, hz, dh: Math.atan2(hz, hx), hr: Math.hypot(hx, hz), ca, cb, quayB, cLo, cHi };
}

/**
 * Outer chain island: an archetype-shaped crag whose straight waterfront takes the quay. Carthage's cothon body is
 * round, Zakros a stepped rectilinear plateau, Samothrace an angular heptagonal peak, Ortygia a curtain bristling with
 * pointed bastion salients, the others faceted asymmetric superellipses. A headland knob grows on the `headland` side
 * wherever it clears the quay sector (the quay line clips it otherwise).
 */
function coveIsland(p: PortSpec, shape: MarinaShape, origin: Vec2): Outline {
  const f = frame({ origin, facing: p.facing }), isle = p.isle!, centre = p.at!, arch = isle.archetype;
  const { hx, hz, dh, hr, ca, quayB, cLo, cHi } = headlandOf(p, shape, origin);
  const ru = Math.max(isle.ru, Math.max(-cLo, cHi) / 0.8), rn = Math.max(isle.rn, quayB / 0.86);
  const plan = archetypePlan(arch, ru, rn, isle.seed), bastion = arch === "ortygia-bastion";
  // plan polygons need only their corners; bastion curtains run straight between salients
  const tLo = Math.atan2(quayB, cLo), tHi = Math.atan2(quayB, cHi), n = arch === "zakros-minoan" ? 0 : plan ? 6 : bastion ? 14 : 22;
  const quaySector = (t: number) => t > tHi - 0.03 && t < tLo + 0.03;
  const local = Array.from({ length: n }, (_, i) => -Math.PI + (i + 0.5) * 2 * Math.PI / n)
    .filter(t => Math.abs(t - tLo) > 0.07 && Math.abs(t - tHi) > 0.07 && Math.abs(t - dh) > 0.06 && !(t > tHi && t < tLo));
  local.push(tLo - 0.015, tLo + 0.015, tHi - 0.015, tHi + 0.015, dh);
  if (bastion) local.push(dh - 0.3, dh + 0.3);
  // exact corners: the palace plateau's notches, the peak's facets, every bastion's point and shoulders
  const exact = [...(plan ?? []).map(([x, z]) => Math.atan2(z, x)), ...(bastion ? BASTIONS.flatMap(([b, , w]) => [b - w, b, b + w]) : [])];
  for (const t of exact.map(wrapAngle)) if (!quaySector(t) && local.every(q => Math.abs(q - t) > 0.012)) local.push(t);
  // the waterfront: 8 m stations along the quay line resolve the curved coves between the landing quays
  for (let u = cLo + 8; u < cHi - 3; u += 8) local.push(Math.atan2(quayB, u));
  const [lb, lr, lw] = isle.lobe;
  const angles: number[] = [], radii: number[] = [];
  for (const t of local) {
    const c = Math.cos(t), s = Math.sin(t);
    let r: number;
    if (plan) r = starRadius(plan, [0, 0], t);
    else {
      const power = arch === "carthage-cothon" ? 2.4 : bastion ? 3 : 4, rough = arch === "carthage-cothon" ? 0.5 : 1;
      r = (Math.abs(c / ru) ** power + Math.abs(s / rn) ** power) ** (-1 / power) * (bastion ? 0.94 : 1);
      r *= 1 + rough * (0.08 * Math.cos(2 * t + isle.seed) + 0.05 * Math.cos(3 * t + 2.3 * isle.seed)
        + 0.035 * noise(isle.seed, Math.round(t * 57)) + 0.03 * Math.cos(5 * t + 1.7 * isle.seed));
    }
    // a landward lobe (a second rocky shoulder) makes each organic silhouette its own
    const wl = wrapAngle(t - lb);
    if (lr) r += lr * Math.exp(-((wl / lw) ** 2));
    if (bastion) for (const [b, reach, w] of BASTIONS) r += reach * Math.max(0, 1 - Math.abs(wrapAngle(t - b)) / w);
    const wrap = wrapAngle(t - dh);
    r = Math.max(r, bastion ? hr * Math.max(0, 1 - Math.abs(wrap) / 0.3) : hr * Math.exp(-((wrap / 0.22) ** 2)) * (1 - 0.2 * Math.abs(wrap)));
    if (s > 0 && t >= tHi && t <= tLo) {
      // the quay line, recessed into curved coves between the landings
      r = quayB / s;
      for (let k = 0; k < 6; k++) r = (quayB - coveRecess(shape, ca + r * c)) / s;
    } else if (s > 0 && r * s > quayB - 1 && Math.abs(wrap) > 0.3) r = Math.min(r, (quayB - 1) / s);
    const wx = c * f.u[0] + s * f.n[0], wz = c * f.u[1] + s * f.n[1];
    angles.push(Math.atan2(wz, wx));
    radii.push(r);
  }
  const order = angles.map((_, i) => i).sort((a, b) => angles[a] - angles[b]);
  void hx; void hz;
  return { center: centre, angles: order.map(i => angles[i]), radii: order.map(i => radii[i]) };
}

/**
 * Seaward landforms beyond an outer island's main outline (land in the coast SDF, meshed by `mesh-gen.ts`): Carthage's
 * twin curving red-tuff cothon moles embracing the basin, Rhodes' sweeping Mandraki crescent breakwater hooking round
 * on the headland side, and Thera's two dark volcanic caldera horns. Each is a ribbon along a cove-frame spine (a, b)
 * with a width per station; its root is buried in the island. Arbitrum's Canopus canal splits the island instead.
 */
export interface IsleFeature { kind: "mole" | "horn" | "rear"; spine: Vec2[]; widths: number[]; outer: Vec2[] }
const FEATURES: Partial<Record<Archetype, Array<{ kind: "mole" | "horn"; spine: Vec2[]; widths: number[] }>>> = {
  "carthage-cothon": [
    { kind: "mole", spine: [[-24, -16], [-50, -7], [-74, 9], [-87, 34], [-85, 60], [-70, 82], [-48, 96], [-22, 103], [6, 105]],
      widths: [18, 14, 10, 9, 9, 9, 9, 8.5, 8] },
    { kind: "mole", spine: [[90, -8], [106, 14], [113, 38], [108, 58], [96, 74]], widths: [16, 11, 9, 9, 8] },
  ],
  "rhodes-mandraki": [
    { kind: "mole", spine: [[-34, -10], [-48, 12], [-60, 38], [-62, 62], [-55, 79], [-41, 89], [-27, 93]],
      widths: [16, 11, 8.5, 8, 8, 8, 7.5] },
  ],
  "thera-caldera": [
    { kind: "horn", spine: [[-22, -20], [-50, -11], [-79, 7], [-94, 33], [-93, 58], [-82, 78]], widths: [26, 22, 17, 13, 9, 5] },
    { kind: "horn", spine: [[86, -14], [104, 9], [115, 35], [113, 59], [103, 78]], widths: [24, 18, 14, 10, 5] },
  ],
};
/** The Canopus canal across Arbitrum's rear island: cove-frame line b = b0 + slope * (a - a0), half width (m). */
export const CANOPUS = { b0: -66, slope: 0.1, half: 3.5, arch: 12 };

/** A ribbon polygon (world XZ) along a cove-frame spine: left bank out, a rounded seaward tip, right bank home. */
export function ribbon(f: ReturnType<typeof frame>, spine: Vec2[], widths: number[]): Vec2[] {
  const pts = spine.map(([a, b]) => f.at(a, b)), left: Vec2[] = [], right: Vec2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[Math.min(pts.length - 1, i + 1)];
    const dx = p1[0] - p0[0], dz = p1[1] - p0[1], l = Math.hypot(dx, dz), h = widths[i] / 2;
    left.push([pts[i][0] - dz / l * h, pts[i][1] + dx / l * h]);
    right.push([pts[i][0] + dz / l * h, pts[i][1] - dx / l * h]);
  }
  const k = pts.length - 1, a = pts[k - 1], b = pts[k], l = Math.hypot(b[0] - a[0], b[1] - a[1]), tip = widths[k] * 0.55;
  return [...left, [b[0] + (b[0] - a[0]) / l * tip, b[1] + (b[1] - a[1]) / l * tip], ...right.reverse()];
}

/** Sutherland-Hodgman clip of a polygon to g(p) >= 0. */
function clipHalf(poly: Vec2[], g: (p: Vec2) => number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], ga = g(a), gb = g(b);
    if (ga >= 0) out.push(a);
    if ((ga >= 0) !== (gb >= 0)) {
      const t = ga / (ga - gb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/**
 * An outer island's land: the main outline (clipped at Canopus' canal), its seaward features (and Canopus' rear
 * islet), and its rocky islets, all in world XZ. `mesh-gen.ts` rebuilds the same land deterministically.
 */
export function outerLand(p: PortSpec, shape: MarinaShape, origin: Vec2) {
  const f = frame({ origin, facing: p.facing }), outline = coveIsland(p, shape, origin), full = outlinePoints(outline);
  const features: IsleFeature[] = (FEATURES[p.isle!.archetype] ?? []).map(x => ({ ...x, outer: ribbon(f, x.spine, x.widths) }));
  let main = full;
  if (p.isle!.archetype === "canopus-canal") {
    const a0 = f.toLocal(p.at!)[0], g = (q: Vec2) => { const [a, b] = f.toLocal(q); return b - (CANOPUS.b0 + CANOPUS.slope * (a - a0)); };
    main = clipHalf(full, q => g(q) - CANOPUS.half);
    features.push({ kind: "rear", spine: [], widths: [], outer: clipHalf(full, q => -g(q) - CANOPUS.half) });
  }
  return { outline, main, features, islets: isletsOf(p, origin, full) };
}

/** Rocky islets off an outer island's back shore (cove-frame bearing, gap beyond the coast, radius). */
function isletsOf(p: PortSpec, origin: Vec2, coast: Vec2[]): Vec2[][] {
  const f = frame({ origin, facing: p.facing }), isle = p.isle!, c = p.at!;
  return isle.islets.map(([b, gap, rad], k) => {
    const dx = Math.cos(b) * f.u[0] + Math.sin(b) * f.n[0], dz = Math.cos(b) * f.u[1] + Math.sin(b) * f.n[1];
    const reach = starRadius(coast, c, Math.atan2(dz, dx)) + gap + rad;
    const o: Vec2 = [c[0] + dx * reach, c[1] + dz * reach];
    return Array.from({ length: 9 }, (_, i): Vec2 => {
      const t = i * 2 * Math.PI / 9 + k, q = rad * (1 + 0.22 * noise(isle.seed * 7 + k, i)) * (1 + 0.25 * Math.cos(t - b));
      return [+(o[0] + q * Math.cos(t)).toFixed(3), +(o[1] + q * 0.8 * Math.sin(t)).toFixed(3)];
    });
  });
}

function polygonOutline(center: Vec2, poly: Vec2[]): Outline {
  const angles = poly.map(([x, z]) => Math.atan2(z - center[1], x - center[0]));
  const order = angles.map((_, i) => i).sort((a, b) => angles[a] - angles[b]);
  return { center, angles: order.map(i => angles[i]), radii: order.map(i => Math.hypot(poly[i][0] - center[0], poly[i][1] - center[1])) };
}

/** Pharos Crag: cleaved basalt sea cliffs under a 52 m chamfered limestone crown; a lower SE ledge for the Keeper's Log. */
export const PHAROS: Vec3 = [-108, PHAROS_Y, -86];
export const KEEPERSLOG: { position: Vec3; yaw: number } = { position: [-104, 14, -36], yaw: 0 };
const pharosCrag: Vec2[] = [
  [-56, -96], [-58, -78], [-63, -60], [-72, -46], [-80, -34], [-90, -22], [-104, -17], [-118, -20], [-130, -28],
  [-142, -38], [-153, -50], [-162, -64], [-167, -82], [-166, -100], [-172, -118], [-166, -134], [-152, -148],
  [-134, -158], [-114, -162], [-94, -158], [-78, -148], [-66, -134], [-58, -116],
];
const strollGarden: Vec2[] = [
  [-230, 78], [-226, 60], [-214, 46], [-198, 36], [-180, 26], [-160, 24], [-140, 30], [-124, 38], [-112, 50],
  [-104, 64], [-96, 80], [-86, 92], [-78, 104], [-82, 118], [-96, 126], [-114, 124], [-130, 128], [-146, 136],
  [-166, 138], [-186, 132], [-202, 122], [-216, 108], [-226, 94],
];
export const KOI: Vec2[] = ellipse([-160, 80], 18, 12, 20);
/** The flooded slip basin cut into the Shipyard strand under the kit's slip ramps (sea in the coast SDF). */
export const SLIP_INLET = { x0: 96, x1: 167, z0: 57 };
/**
 * Civic Acropolis: Alexandrian terraced headland, the Shipyard strand to the south and the Bonded Warehouse arm
 * north-east, which runs on into the Ethereum harbour district: a terraced waterfront along the marina's landing
 * quays, recessed into curved coves between the fingers, closing on a rocky headland past the last finger.
 */
function acropolisOutline(shape: MarinaShape, origin: Vec2): Vec2[] {
  const f = frame({ origin, facing: 0 }), east = shape.landings[shape.landings.length - 1][1];
  const front: Vec2[] = [];
  for (let u = east; u > -10; u -= 6) front.push(f.at(u, -1.5 - coveRecess(shape, u)));
  const [ex, ez] = f.at(east, -1.5);
  return [
    [68, -150], [74, -164], [92, -176], [120, -182], [150, -184], [180, -176], [208, -168], [236, -170],
    [262, -172], [292, -170], [318, -173], [346, -179], [374, -176], [398, -170], [418, -162],
    [ex - 16, ez - 26], [ex - 4, ez - 19], [ex + 5, ez - 11], [ex + 6, ez - 4],
    ...front.map(([x, z]): Vec2 => [+x.toFixed(3), +z.toFixed(3)]),
    [252, -129.5], [252, -90], [226, -80],
    [220, -60], [222, -24], [229, 2], [244.5, 10.5], [246, 24], [246, 92], [SLIP_INLET.x1, 92], [SLIP_INLET.x1, SLIP_INLET.z0],
    [SLIP_INLET.x0, SLIP_INLET.z0], [SLIP_INLET.x0, 92], [90, 92],
    [84, 72], [70, 58], [64, 34], [66, 0], [64, -40], [66, -80], [64, -116], [64, -136],
  ];
}

function island(id: string, chain: string | null, center: Vec2, shape: Outline | Vec2[], maxElevation: number, cell: number,
  holes: Vec2[][] = [], islets: Vec2[][] = []): IslandV3 {
  const outer = (Array.isArray(shape) ? shape : outlinePoints(shape)).map(([x, z]): Vec2 => [+x.toFixed(3), +z.toFixed(3)]);
  const all = [outer, ...islets].flat(), xs = all.map(p => p[0]), zs = all.map(p => p[1]);
  return { id, chain, center, maxElevation, land: [{ outer, holes }, ...islets.map(o => ({ outer: o, holes: [] }))], cellIds: [cells[cell]],
    harbourIds: chain ? [pierId(chain)] : [], bounds: {
      min: [Math.min(...xs), -6, Math.min(...zs)], max: [Math.max(...xs), maxElevation, Math.max(...zs)],
    } };
}

function islands(shapes: MarinaShape[], origins: Vec2[]) {
  const land = [
    island("pharos-crag", null, [PHAROS[0], PHAROS[2]], pharosCrag, PHAROS_Y, 0),
    island("stroll-garden", null, [-160, 80], strollGarden, GARDEN_TIERS[3], 0, [KOI]),
    island("civic-acropolis", "Ethereum", [150, -70], acropolisOutline(shapes[0], origins[0]), TERRACE.crown, 1),
  ];
  for (const [i, p] of ports.entries()) if (i) {
    const { main, features, islets } = outerLand(p, shapes[i], origins[i]);
    land.push(island("island-" + keyOf(p.chain), p.chain, p.at!, main, p.elevation, 2, [], [...features.map(x => x.outer), ...islets]));
  }
  // Wreck Cove's basalt horseshoe (cove.ts), its sea stacks as islets; centred on its crest behind the strand
  const grid = coveGrid(), crest = grid[grid.length >> 1][7];
  land.push(island("wreck-cove", null, [crest[0], crest[2]], coveOutline(grid),
    Math.max(...grid.flat().map(v => v[1]), ...COVE_STACKS.map(s => s[3])), 0, [], COVE_STACKS.map((_, k) => coveStackOutline(k))));
  return land;
}

// ------------------------------------------------------------------ monument plazas and chain banner masts

/** Shore stations [x, z, 4] along a land outline: every vertex, and every 6 m along the long straight mole and horn banks. */
function shoreStations(outer: Vec2[]): Vec3[] {
  return outer.flatMap((a, i) => {
    const b = outer[(i + 1) % outer.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6));
    return Array.from({ length: n }, (_, k): Vec3 => [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, 4]);
  });
}

/** Even-odd point in polygon. */
export function pointIn(poly: Vec2[], [x, z]: Vec2) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
  }
  return c;
}
/** On solid island ground (main outline or a seaward feature, never a skerry) with `margin` m to spare all round. */
function onLand(polys: Vec2[][], [x, z]: Vec2, margin: number) {
  return [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]
    .every(([u, v]) => polys.some(p => pointIn(p, [x + u * margin, z + v * margin])));
}
/** The plaza's outermost stepped course (world XZ corners). */
export const plazaCourse = (m: Pick<PortMonumentAnchorV3, "position" | "yawRad" | "footprint">, pad = 0) =>
  box([m.position[0], m.position[2]], m.yawRad, m.footprint[0] + 2 * PLAZA_STEP, m.footprint[1] + 2 * PLAZA_STEP, pad);

/**
 * Seat every outer island's monument plaza: from its preferred cove-frame centre, slide toward the island centre until
 * the whole stepped course (plus 2 m) stands on the island's own land, clear of the harbour office's 8 m keep-out.
 * Sorted by chain, so the layout order never depends on port order.
 */
function portMonuments(land: IslandV3[], civic: CivicPlot[], origins: Vec2[]): PortMonumentAnchorV3[] {
  const out: PortMonumentAnchorV3[] = [];
  for (const [i, p] of ports.entries()) if (i) {
    const style = PORT_STYLE[p.chain], f = frame({ origin: origins[i], facing: p.facing }), [W, D] = style.footprint;
    const island = land.find(x => x.chain === p.chain)!, polys = island.land.slice(0, 1 + (FEATURES[style.archetype]?.length ?? 0)).map(l => l.outer);
    const office = civic.find(c => c.id === "harbour-office-" + keyOf(p.chain))!;
    // Keep at least 13.2 m clear between the plaza's outermost stepped course and the harbour office footprint.
    const officePad = 26.8;
    const keep = box([office.position[0], office.position[2]], office.rotationY, office.footprint[0] + officePad, office.footprint[1] + officePad);
    const [ca, cb] = f.toLocal(p.at!), [pa, pb] = style.plaza;
    let seat: Vec2 | null = null;
    for (let k = 0; k <= 40 && !seat; k++) {
      const c = f.at(lerp(pa, ca, k / 40), lerp(pb, cb, k / 40));
      const samples: Vec2[] = [];
      for (let u = 0; u <= 8; u++) for (let v = 0; v <= 8; v++)
        samples.push(local(c, p.facing, [(W + 2 * PLAZA_STEP + 4) * (u / 8 - 0.5), (D + 2 * PLAZA_STEP + 4) * (v / 8 - 0.5)]));
      const edgeSamples: Vec2[] = [];
      for (let u = 0; u <= 6; u++) for (let v = 0; v <= 6; v++)
        edgeSamples.push(local(c, p.facing, [(W + 2 * PLAZA_STEP) * (u / 6 - 0.5), (D + 2 * PLAZA_STEP) * (v / 6 - 0.5)]));
      const courseEdge = box(c, p.facing, W + 2 * PLAZA_STEP, D + 2 * PLAZA_STEP);
      if (samples.every(q => onLand(polys, q, 0.5))
        && edgeSamples.every(q => !pointIn(keep, q))
        && keep.every(q => !pointIn(courseEdge, q))) seat = c;
    }
    if (!seat) throw Error("No monument plaza on " + p.chain);
    out.push({ id: "monument-" + style.slug, slug: style.slug, chain: p.chain, archetype: style.archetype,
      url: "/harbour/ports/" + style.slug + ".glb", position: [+seat[0].toFixed(3), style.y, +seat[1].toFixed(3)],
      yawRad: +p.facing.toFixed(6), footprint: [W, D] });
  }
  return out.sort((a, b) => a.chain < b.chain ? -1 : a.chain > b.chain ? 1 : 0);
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Banner cloth per chain: a non-scarlet mineral hue of each chain's colour (lapis, Bengara ochre, gamboge, amethyst,
 * Prussian blue, azure, violet, jade). `validate.ts` proves every one outside the One Scarlet band.
 */
export const BANNER_CLOTH: Record<string, string> = {
  Ethereum: "#5b6aa8", Tron: "#9a4c3a", BSC: "#c9a23c", Solana: "#7b5aa6", Base: "#2f5f9e", Arbitrum: "#3f86b8",
  Polygon: "#6e56a8", "Hyperliquid L1": "#3f9c8c",
};

/**
 * One beacon seat per chain port (the herm-pillar beacons, RETIRED_MASTS left bare): on each outer island's headland
 * knob (walked inland from its tip until the footing stands 4 m clear of the coast and of the monument plaza), and on
 * the Acropolis' quay headland past Ethereum's last finger. `cloth` is the chain's mineral hue (kept for the palette
 * guard; the beacons themselves fly no cloth).
 */
export function bannerMasts(w: Pick<World, "islands" | "archipelago">): Array<{ chain: string; position: Vec2; cloth: string }> {
  const out: Array<{ chain: string; position: Vec2; cloth: string }> = [];
  for (const { port: p, shape, origin, frame: f } of marinas()) {
    const island = w.islands.find(x => x.chain === p.chain)!;
    let from: Vec2, to: Vec2, polys: Vec2[][];
    if (!p.isle) {
      const [ex, ez] = f.at(shape.landings[shape.landings.length - 1][1], -1.5);
      [from, to, polys] = [[ex - 2, ez - 5], [ex - 34, ez - 14], [island.land[0].outer]];
    } else {
      const { hx, hz, ca, cb } = headlandOf(p, shape, origin);
      [from, to] = [f.at(ca + hx, cb + hz), f.at(ca, cb)];
      polys = island.land.slice(0, 1 + (FEATURES[p.isle.archetype]?.length ?? 0)).map(l => l.outer);
    }
    const plaza = w.archipelago.portMonuments?.find(m => m.chain === p.chain);
    const keep = plaza ? plazaCourse(plaza, 3) : [];
    let seat: Vec2 | null = null;
    for (let d = 9; d < 60 && !seat; d += 0.5) {
      const l = Math.hypot(to[0] - from[0], to[1] - from[1]), q: Vec2 = [from[0] + (to[0] - from[0]) * d / l, from[1] + (to[1] - from[1]) * d / l];
      if (onLand(polys, q, 4) && !(keep.length && pointIn(keep, q))) seat = [+q[0].toFixed(3), +q[1].toFixed(3)];
    }
    if (!seat) throw Error("No banner mast seat on " + p.chain);
    out.push({ chain: p.chain, position: seat, cloth: BANNER_CLOTH[p.chain] });
  }
  return out;
}

// ------------------------------------------------------------------ zones

export const RESERVE: Vec2 = [482, -334];
function anchorage(center: Vec2, inner: number, outer: number) {
  return [...ellipse(center, inner, inner, 7), ...ellipse(center, outer, outer, 13)].map(p => at(p));
}

/** The Shoals anchorage disc (centre, radius) and its two slot rings. */
export const SHOALS = { center: [-235, -180] as Vec2, radius: 44, inner: 23.5, outer: 43.7 };
/**
 * Basalt reef stacks and jagged sea-rocks framing the Shoals' far rim: [bearing (deg about the Shoals centre, world
 * XZ: 0 = east, 90 = south), range (m), radius (m), height (m)]. They stand only on the far (north and west) arc,
 * clear of the eastern approach fairway, the Pharos crag and the camera-side sightline cone, at least 6 m beyond
 * every hull envelope on the outer slot ring (`validate.ts` proves it). Land in the coast SDF, so the sea laps them
 * with swash foam; solid terrain in the BVH.
 */
export const REEF_STACKS: Array<[bearing: number, range: number, radius: number, height: number]> = [
  [118, 69, 5.4, 2.6], [131, 77, 3.4, 1.8], [158, 71, 6.8, 4.1], [184, 75, 5.6, 3.2], [203, 68, 3.9, 2.2],
  [226, 73, 7.2, 4.8], [251, 69, 4.9, 2.9], [276, 76, 6.4, 3.9], [300, 70, 4.4, 2.4],
];
/** A stack's jagged plan: an angular 7-point ring, each spur pushed out or cut back by its own hash. */
export function reefStackOutline(k: number): Vec2[] {
  const [bearing, range, r] = REEF_STACKS[k], b = bearing * Math.PI / 180;
  const c: Vec2 = [SHOALS.center[0] + range * Math.cos(b), SHOALS.center[1] + range * Math.sin(b)];
  return Array.from({ length: 7 }, (_, i): Vec2 => {
    const t = i * 2 * Math.PI / 7 + 0.9 * k, q = r * (0.78 + 0.3 * Math.abs(noise(41 + k, i))) * (1 + 0.18 * Math.cos(t - b));
    return [+(c[0] + q * Math.cos(t)).toFixed(3), +(c[1] + q * 0.82 * Math.sin(t)).toFixed(3)];
  });
}

/** Shipyard: 150 x 80 m quay plot facing south over the Ethereum roads; the slipway follows the kit's slip_5. */
export const SHIPYARD = { position: [168, 2.4, 52] as Vec3, yaw: 0 };
/**
 * The Far Ports: three staggered offshore anchorages behind the Pharos and along the north horizon (west, deep centre,
 * east), open serene water (ma) between them. Each is an organic crescent of swinging hulls packed from its anchor `at`
 * outward: an ellipse `across` x `deep` m about the bow direction `back` (world XZ, away from the Far Ports gate), its
 * tips curling back by `bow` (1/m), taking `share` of every class.
 */
export const FAR_COVES: Array<{ at: Vec2; back: Vec2; across: number; deep: number; bow: number; share: number }> = [
  { at: [-172, -404], back: [-0.42, -0.91], across: 26, deep: 56, bow: 0.012, share: 0.3 },
  { at: [12, -505], back: [0.04, -1], across: 30, deep: 66, bow: 0.01, share: 0.4 },
  { at: [150, -472], back: [0.3, -0.95], across: 26, deep: 56, bow: 0.012, share: 0.3 },
];
/** The Far Ports gate and its fairway from `north`: every anchored hull keeps clear of it. */
const FAR_GATE: Vec2[] = [[-8, -262], [3.8, -286.2], [11.9, -328.1], [10, -355], [-1.8, -330.8], [-9.9, -288.9]];
/** Swing envelope (m) of a Far Ports hull: the class envelope plus its rode's play (`validate.ts` witnesses it). */
export const farRadius = (cls: HullClass) => envelope(cls).radius + hull.loa[cls] * 0.15;

/** `avoid`: [x, z, r] disks (moored and berthed hulls, island shore stations) the anchorages keep 6 m clear of. */
function farPorts(avoid: Vec3[]): NonNullable<World["zones"]["farPorts"]>["rows"] {
  const rows: NonNullable<World["zones"]["farPorts"]>["rows"] = [], placed: Vec3[] = avoid.map(([x, z, r]): Vec3 => [x, z, r + 4.5]);
  const clear = ([x, z]: Vec2, r: number) => {
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i], dx = p[0] - x, dz = p[1] - z, minD = r + p[2] + 1.5, lim = minD + 1e-9;
      if (dx * dx + dz * dz < lim * lim && Math.hypot(dx, dz) < minD) return false;
    }
    const gateD = r + 5.5 + 4, gateLim2 = (gateD + 1e-9) ** 2;
    for (let i = 0; i < FAR_GATE.length; i++) {
      const a = FAR_GATE[i], b = FAR_GATE[(i + 1) % FAR_GATE.length], dx = b[0] - a[0], dz = b[1] - a[1], l = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / l));
      const gx = a[0] + t * dx - x, gz = a[1] + t * dz - z;
      if (gx * gx + gz * gz <= gateLim2 && !(Math.hypot(gx, gz) > gateD)) return false;
    }
    return true;
  };
  // each cove's candidate anchor points, nearest its heart first (a 1.5 m lattice in the cove frame, slowly wobbled)
  const lattice = FAR_COVES.map((cove, k) => {
    const [bx, bz] = cove.back, pts: Array<[number, Vec2]> = [];
    for (let u = -3 * cove.across; u <= 3 * cove.across; u += 1.5) for (let v = -2 * cove.deep; v <= 4 * cove.deep; v += 1.5) {
      const w = v - cove.bow * u * u, q = (u / cove.across) ** 2 + (w / cove.deep) ** 2 + 0.04 * noise(31 + k, Math.round(u * 7 + v * 13));
      pts.push([q, [cove.at[0] + u * -bz + v * bx, cove.at[1] + u * bx + v * bz]]);
    }
    return pts.sort((a, b) => a[0] - b[0]).map(p => p[1]);
  });
  for (const cls of hull.classes) {
    const r = farRadius(cls), n = capacity.far[cls];
    // largest-remainder split of the class across the coves
    const raw = FAR_COVES.map(c => c.share * n), quota = raw.map(Math.floor);
    for (const k of raw.map((_, k) => k).sort((a, b) => (raw[b] - quota[b]) - (raw[a] - quota[a])).slice(0, n - quota.reduce((a, b) => a + b, 0))) quota[k]++;
    for (const [k, pts] of lattice.entries()) {
      const slots: Vec3[] = [];
      for (const p of pts) {
        if (slots.length >= quota[k]) break;
        if (!clear(p, r)) continue;
        placed.push([p[0], p[1], r]);
        slots.push(at([+p[0].toFixed(3), +p[1].toFixed(3)]));
      }
      if (slots.length < quota[k]) throw Error("Far Ports cove " + k + " short on " + cls);
      if (slots.length) rows.push({ cls, line: [], slots });
    }
  }
  return rows;
}

function zones(avoid: Vec3[]): Required<Pick<World["zones"], "shoals" | "farPorts" | "reserveAnchorage" | "wreckCove" | "slipway">> {
  const rows = farPorts(avoid), disks = rows.flatMap(row => row.slots.map(p => ellipse([p[0], p[2]], farRadius(row.cls) + 12, farRadius(row.cls) + 12, 8)));
  const yard: Vec2 = [SHIPYARD.position[0], SHIPYARD.position[2]], slip = (u: number, t: number) => local(yard, SHIPYARD.yaw, [u, t]);
  return {
    farPorts: { polygon: hullOf(disks.flat()), rows },
    shoals: { polygon: ellipse(SHOALS.center, SHOALS.radius), slots: anchorage(SHOALS.center, SHOALS.inner, SHOALS.outer) },
    reserveAnchorage: { polygon: ellipse(RESERVE, 64), slots: anchorage(RESERVE, 33, 61.5) },
    wreckCove: wreckCove(),
    slipway: { polygon: [slip(-9.5, 4), slip(-0.5, 4), slip(-0.5, 47), slip(-9.5, 47)],
      slots: [at(slip(-5, 15), 2.4)], launchPath: [slip(-5, 4), slip(-5, 47), slip(-5, 70), slip(-20, 96)] },
  };
}

/**
 * Wreck Cove (cove.ts): the envelope (land, bay and stacks: a sim no-go zone), the open bay inside the horns, every
 * authored wreck slot (rank, kit, scale, sand or water: the merged dead + frozen register by peak cap, 135 slots),
 * the memorial arc's 20 posts and the cove's props (bell, pennants, warden's hut, lifeboat station, wrack and
 * tide-line clutter).
 */
function wreckCove() {
  const { polygon, bay } = coveZone(), { slots, memorialArc, props, missing } = composeCove(new CoveGround());
  if (missing.length) throw new Error("Wreck Cove has no room for ranks " + missing.join(", "));
  return { polygon, bay, slots, memorialArc, props };
}

/** Convex hull (positive orientation, rounded to cm) of a point set. */
function hullOf(points: Vec2[]): Vec2[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]), cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Vec2[]) => {
    const out: Vec2[] = [];
    for (const q of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
      out.push(q);
    }
    return out.slice(0, -1);
  };
  return [...half(p), ...half([...p].reverse())].map(([x, z]): Vec2 => [+x.toFixed(2), +z.toFixed(2)]);
}

// ------------------------------------------------------------------ fairways

// Separate inbound and outbound tracks, tapering into shared reservation nodes.
function lanes(piers: Pier[]) {
  const points: Record<string, Vec2> = {
    north: [-8, -262], passage: [-8, -50], south: [-8, 190], west: [-262, -60],
    narrows: [-288, 120], sound: [-108, 246], roadstead: [246, 172], bight: [452, 176],
    east: [492, -46], ne: [246, -252], "gate-in:far": [10, -355],
    "gate-in:shoals": [-174, -186], "gate-in:reserve": [432, -250],
  };
  for (const p of piers) points[gateId(p)] = p.gate;
  const edges: LaneEdgeV3[] = [];
  function pair(a: string, b: string, via: Vec2[] = [], arch = false) {
    for (const reverse of [false, true]) {
      const [from, to] = reverse ? [b, a] : [a, b];
      const route = [points[a], ...via, points[b]];
      if (reverse) route.reverse();
      const path: Vec2[] = [route[0]];
      for (let i = 1; i < route.length; i++) {
        const { length, point } = axis({ a: route[i - 1], b: route[i] });
        const inset = Math.min(26, length / 3);
        path.push(point(inset, 7), point(length - inset, 7), route[i]);
      }
      edges.push({ id: from + "-" + to, from, to, path, widthM: 11, profileMask: 0xffff,
        conflictIds: arch ? ["central-arch"] : [], ...(arch ? { spanId: "central-arch" } : {}) });
    }
  }
  pair("north", "passage");
  pair("passage", "south", [], true);
  pair("passage", "west", [[-48, 4], [-200, 6]]);
  pair("west", "narrows", [[-302, 30]]);
  pair("west", "gate-hyperliquid-l1", [[-318, -118]]);
  pair("narrows", "gate-polygon");
  pair("narrows", "sound", [[-232, 214]]);
  pair("sound", "gate-arbitrum");
  pair("sound", "south", [[-58, 236]]);
  pair("south", "gate-base");
  pair("south", "roadstead", [[96, 160]]);
  pair("roadstead", "gate-ethereum");
  pair("roadstead", "bight");
  pair("bight", "gate-solana", [[365, 183]]);
  pair("bight", "east", [[464, 64]]);
  pair("east", "gate-bsc");
  pair("east", "ne", [[472, -212]]);
  pair("north", "ne");
  pair("ne", "gate-tron");
  pair("ne", "gate-in:reserve");
  pair("north", "gate-in:far");
  pair("north", "gate-in:shoals");
  return {
    lanesV3: edges,
    lanes: { oneWay: true, nodes: Object.entries(points).map(([id, p]) => ({ id, position: at(p) })),
      edges: edges.map(({ from, to }) => ({ from, to })) },
  };
}

// ------------------------------------------------------------------ civic plots

/** Terraces (top Y) of the Civic Acropolis: crown, upper, lower, quay. */
export const TERRACE = { crown: 34, upper: 21, lower: 11, quay: 2.4 };
const W = -Math.PI / 2, S = 0, N = Math.PI;
function plots(shapes: MarinaShape[], origins: Vec2[]): CivicPlot[] {
  const plot = (id: string, position: Vec3, rotationY: number, kind = id): CivicPlot =>
    ({ id, position, footprint: kitFootprint[kind] ?? WAREHOUSE, rotationY, kind });
  const out = [
    plot("customs", [150, TERRACE.crown, -78], W),
    plot("mint", [152, TERRACE.upper, -14], S),
    plot("registry", [150, TERRACE.upper, -128], N),
    plot("harbourmaster", [104, TERRACE.upper, -118], W),
    plot("burn", [84, TERRACE.lower, -38], W),
    plot("stormstation", [80, TERRACE.lower, -136], W),
    plot("chartroom", [80, TERRACE.lower, -104], W),
    plot("shipyard", SHIPYARD.position, SHIPYARD.yaw),
    plot("harbour-office-ethereum", [240, TERRACE.quay, -112], Math.PI / 2, "harbour-office:ethereum"),
    plot("warehouse", [262, TERRACE.quay, -158], N),
    plot("keeperslog", KEEPERSLOG.position, KEEPERSLOG.yaw),
  ];
  for (const [i, p] of ports.entries()) if (i) {
    const f = frame({ origin: origins[i], facing: p.facing }), office = f.at(shapes[i].arms[0] + 2, -14);
    out.push(plot("harbour-office-" + keyOf(p.chain), at(office, OFFICE_Y), p.facing, "harbour-office:" + keyOf(p.chain)));
  }
  return out;
}
/** Outer harbour offices stand on a quay terrace 2 m above the quay. */
export const OFFICE_Y = 4.4;

/** The laid-out marinas (cove frames, arm extents) in port order. */
export function marinas() {
  return ports.map(p => {
    const { shape, origin } = marina(p, []);
    return { port: p, shape, origin, frame: frame({ origin, facing: p.facing }) };
  });
}

export function buildWorld(): World {
  const moorings: World["moorings"] = [], built = ports.map(p => marina(p, moorings));
  const piers = built.map(b => b.pier), shapes = built.map(b => b.shape), origins = built.map(b => b.origin);
  const land = islands(shapes, origins), civic = plots(shapes, origins), monuments = portMonuments(land, civic, origins);
  // the Far Ports anchorages keep clear of every moored and berthed hull and every island shore
  const areas = zones([...moorings.map(m => [m.position[0], m.position[2], m.swingRadius] as Vec3),
    ...piers.flatMap(p => p.berths.map(b => [b.position[0], b.position[2], envelope(b.class).radius] as Vec3)),
    ...land.flatMap(i => i.land.flatMap(l => shoreStations(l.outer)))]);
  const frameOf = (i: number) => frame({ origin: origins[i], facing: ports[i].facing });
  const zone = (id: string, name: string, kind: SeaZone["kind"], polygon: Vec2[], labelAnchor: Vec2): SeaZone =>
    ({ id, name, kind, polygon, labelAnchor, labelAngle: 0 });
  const harbourZone = (i: number): Vec2[] => {
    const f = frameOf(i), s = shapes[i];
    return [f.at(s.aLo - 30, -10), f.at(s.aHi + 30, -10), f.at(s.aHi + 30, s.gate[1] + 12), f.at(s.aLo - 30, s.gate[1] + 12)];
  };
  const bay = harbourZone(0);
  const seaZones: SeaZone[] = [
    ...piers.map(({ id, chain }, i) => {
      const f = frameOf(i), s = shapes[i];
      return { chain, ...zone("harbour-" + id.slice(5), chain + " Harbour", "harbour", harbourZone(i), f.at(s.gate[0], s.gate[1] - 12)) };
    }),
    zone("shoals", "The Shoals", "shoals", areas.shoals.polygon, [-235, -180]),
    zone("far-ports", "The Far Ports", "farPorts", areas.farPorts.polygon, [10, -500]),
    zone("wreck-cove", "Wreck Cove", "wreckCove", areas.wreckCove.polygon, COVE_LABEL),
    zone("reserve-anchorage", "Reserve Anchorage", "reserveAnchorage", areas.reserveAnchorage.polygon, RESERVE),
    zone("passage", "The Red Passage", "roads", [[-50, -138], [60, -138], [60, 135], [-50, 135]], [-8, -50]),
  ];
  const passage = { target: [-6, 16, -56] as Vec3, distance: 410, pitchDeg: 15, yawDeg: 0, fovDeg: 37 };
  const atlas = { target: [0, 0, 15] as Vec3, distance: 1280, pitchDeg: 58, yawDeg: 0, fovDeg: 44 };
  // P3-06 a boat's-eye frame ~4 m above the Red Passage (eye ≈ [-7.7, 4, 113.9]) looking under the coffered arch at the
  // whole Pharos (Under Mannen Bridge): the west pier wholly framed (springings NDC x -0.66 / -0.85), the east intrados
  // at the right edge (0.985; it was 1.18), 14% finial headroom beneath the soffit rib (was 13.3%) AND >= 20% foreground
  // dark sea for passing sails & reflections. The symmetric W2 pose ([-46,40,-30], 170, -12°, 20°, 56°) centres the
  // crown (x 0.006, y 0.75) and cannot keep validate.ts's crown-right / soffit-headroom contract.
  const waterline = { target: [-53, 48, -44] as Vec3, distance: 170, pitchDeg: -15, yawDeg: 16, fovDeg: 63 };
  const names: Record<string, [string, string]> = {
    stormstation: ["storm-mast", "Storm Station"], shipyard: ["slipway", "The Shipyard"],
    customs: ["customs-house", "Customs House"], warehouse: ["warehouse", "Bonded Warehouse"],
  };
  const lantern = (b: BridgeV3) => {
    const { length, point } = axis(b), mid = length / 2;
    return LANTERN_STATIONS.flatMap(s => [-1, 1].map(side =>
      at(point(mid + s, side * (b.width / 2 + 1.6)), +(heptaDeck(mid + s, length) - 3.4).toFixed(3))));
  };
  const front = ({ position: [x, y, z], footprint: [, d], rotationY }: CivicPlot) => at(local([x, z], rotationY, [0, d / 2 + 1.5]), y + 3);
  // a copy: the shared tables (hull, kit footprints, site tuples) never alias a world a caller may edit
  return structuredClone<World>({
    version: 3, units: "m", axes: "Y up, +X east, +Z south", seaLevel: 0, deckY: 1.2, quayY: 2.4,
    bounds: { min: [-768, -40, -768], max: [768, 110, 768] }, wind: { bowHeadingRad: Math.PI },
    camera: {
      presets: { heart: passage, passage, atlas, overview: atlas, waterline },
      altitudeKnots: [{ distance: 95, pitchDeg: 6, fovDeg: 43 }, { distance: 170, pitchDeg: 10, fovDeg: 40 },
        { distance: 410, pitchDeg: 15, fovDeg: 37 }, { distance: 1280, pitchDeg: 58, fovDeg: 44 }],
      panClamp: { min: [-640, -640], max: [640, 640] }, minDistance: 95, maxDistance: 1280,
      baseYawDeg: 0, yawHalfRangeDeg: 40,
    },
    hull, islands: land, island: { coast: land[2].land[0].outer, bay, breakwater: [], mole: [],
      islets: land.filter(i => i !== land[2]).flatMap(i => i.land.map(l => l.outer)) },
    piers, moorings, bridges: bridges(), ...lanes(piers), civic, seaZones, zones: areas,
    pharos: { position: PHAROS, rotationY: 0, platformSize: PHAROS_PLATEAU },
    landmarks: [
      { id: "pharos", name: "The Pharos", position: PHAROS, footprint: PHAROS_BASE },
      { id: "tide-gauge", name: "Tide Gauge", position: [240, 0, 8], footprint: 3 },
      ...civic.map(({ id, position, footprint, rotationY }) => {
        const [key, name] = names[id] ?? [id, id[0].toUpperCase() + id.slice(1).replaceAll("-", " ")];
        return { id: key, name, position, footprint: footprint[0], headingRad: rotationY };
      }),
      ...seaZones.filter(s => !s.chain).map(s => ({ id: s.id, name: s.name, position: at(s.labelAnchor), footprint: 44 })),
    ],
    labels: seaZones.map(s => ({ id: s.id, kind: s.kind, text: s.name, anchor: at(s.labelAnchor) })),
    lights: [
      ...civic.map(p => ({ kind: "window" as const, position: front(p), color: "#ffdca2" })),
      ...piers.flatMap(p => p.segments.filter(s => s.kind === "finger").map(s =>
        ({ kind: "pierhead" as const, position: at(s.b, 3.6), color: "#ffe7ab" }))),
      ...GARDEN_LAMPS.map(position => ({ kind: "lamp" as const, position, color: "#ffe7ab" })),
      // the Heptastadion parapet lanterns: an explicit "arch_lamp" kind (the arch pool and the arch mirror key on it, never
      // on height — elevated outer-port and Acropolis lamps stay plain lamps)
      ...bridges().filter(b => b.spans.length).flatMap(lantern).map(position => ({ kind: "arch_lamp" as const, position, color: "#ffe7ab" })),
    ],
    waterfalls: [
      { id: "garden", top: GARDEN_FALL.top, bottom: GARDEN_FALL.bottom, widthM: 3.5, mistOrigin: GARDEN_FALL.mist },
      { id: "acropolis", top: [160, 33.6, -48.5], bottom: [160, 21.1, -42.5], widthM: 5, mistOrigin: [160, 21.4, -41] },
    ],
    sea: { bounds: [-768, -768, 768, 768], sdf: "/harbour/sea-sdf.webp", fairways: "/harbour/fairways.png" },
    archipelago: { cells: cells.map(id => "/harbour/" + id + ".glb"), occlusionBvh: "/harbour/occlusion.bvh", digest: "", portMonuments: monuments },
  });
}

/** Stroll Garden tiers (m): the lagoon lawn, the first and second mossy terraces and the summit crag. */
export const GARDEN_TIERS = [2.5, 6, 11, 15] as const;
/** The rock-shelf notch in the second terrace's lip over the Koi Lagoon's north bank (waterfalls[0]). */
export const GARDEN_FALL = { top: [-160, 10.6, 67.5] as Vec3, bottom: [-160, 0, 70.6] as Vec3, mist: [-160, 0.4, 72.6] as Vec3 };
/** The terraced stone lantern walk: lawn, first and second terrace, summit (glass centres 1.9 m above each tier). */
export const GARDEN_LAMPS: Vec3[] = [
  [-188, 4.4, 98], [-160, 4.4, 106], [-132, 4.4, 95], [-214, 7.9, 66], [-124, 7.9, 76], [-140, 12.9, 52], [-110, 12.9, 92],
  [-186, 16.9, 53],
];

/** The island outline (star-shaped about its centre) for terrain rings. */
export function outlineOf(w: World, id: string): Outline {
  const island = w.islands.find(i => i.id === id)!;
  return polygonOutline(island.center, island.land[0].outer);
}
