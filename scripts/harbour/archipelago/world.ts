import type {
  BridgeV3, HarbourLayout, HullClass, IslandV3, LaneEdgeV3, LayoutHullTable,
  Pier, PolygonV3, Vec2, Vec3,
} from "../../../src/harbour/layout/types";
import type { CivicPlot, SeaZone } from "../../../src/harbour/identity/types";
import { slotFootprint } from "../../../src/harbour/sim/footprint";
import fleet from "../../../src/harbour/sim/hull-footprints.json";
import requirements from "../blender/island/capacity.json";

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

function bridges(): BridgeV3[] {
  const grand: Pick<BridgeV3, "a" | "b"> = { a: [-92, 105], b: [76, 42] };
  const { point, length } = axis(grand), mid = length / 2;
  const underside: Vec2[] = Array.from({ length: 21 }, (_, i) => {
    const t = i / 10 - 1;
    return [mid + t * 40, 40 - 20 * t * t];
  });
  return [{
    ...grand, id: "bridge-heptastadion", name: "Grand Heptastadion Arch",
    islands: ["stroll-garden", "civic-acropolis"], width: 12,
    piers: [[-4, 6], [mid - 50, mid - 40], [mid + 40, mid + 50], [length - 6, length + 4]]
      .map(([a, b]) => strip(point(a), point(b), 16)),
    spans: [{ id: "central-arch", startM: mid - 40, endM: mid + 40, clearWidthM: 80,
      underside, laneIds: ["passage-south", "south-passage"] }],
  }, {
    id: "bridge-koi-garden", name: "Koi Lagoon", islands: ["stroll-garden", "stroll-garden"],
    a: [-177, 78], b: [-139, 78], width: 3, spans: [],
    piers: [-177, -139].map(x => strip([x - 1, 78], [x + 1, 78], 4)),
  }];
}

type Port = [chain: string, x: number, z: number, elevation: number, target: number, flagships: number];
export const ports: Port[] = [
  ["Ethereum", 138, -55, 36, 335, 2], ["Tron", 260, -310, 18, 16, 2],
  ["Hyperliquid L1", 460, -110, 24, 20, 1], ["BSC", 455, 95, 15, 40, 1],
  ["Solana", 315, 265, 22, 42, 1], ["Base", 55, 335, 14, 53, 1],
  ["Arbitrum", -195, 305, 19, 37, 0], ["Polygon", -370, 130, 17, 33, 0],
];

function island(id: string, chain: string | null, center: Vec2, maxElevation: number,
  outer: Vec2[], cell: number, holes: Vec2[][] = []): IslandV3 {
  const xs = outer.map(p => p[0]), zs = outer.map(p => p[1]);
  return { id, chain, center, maxElevation, land: [{ outer, holes }], cellIds: [cells[cell]],
    harbourIds: chain ? [pierId(chain)] : [], bounds: {
      min: [Math.min(...xs), -6, Math.min(...zs)], max: [Math.max(...xs), maxElevation, Math.max(...zs)],
    } };
}

const pierId = (chain: string) => "pier-" + chain.toLowerCase().replaceAll(" ", "-");
export const gateId = (p: Pier) => "gate-" + p.id.slice(5);
const at = ([x, z]: Vec2, y = 0): Vec3 => [x, y, z];

function islands() {
  const garden = ellipse([-158, 78], 58, 48);
  garden.splice(2, 1, [-90, 99], [-92, 110]);
  const land = [
    island("pharos-crag", null, [-118, -72], 26, ellipse([-118, -72], 42, 50, 24), 0),
    island("stroll-garden", null, [-158, 78], 9, garden, 0, [ellipse([-158, 78], 18, 12, 20)]),
    island("civic-acropolis", "Ethereum", [138, -55], 36, [
      [74, -76], [84, -107], [118, -138], [160, -145], [211, -134], [235, -159],
      [262, -159], [267, -141], [243, -124], [179, -115], [177, -78], [174, -30],
      [170, 11], [155, 42], [130, 57], [103, 43], [73, 50], [72, 34], [85, 6], [80, -35],
    ], 1),
  ];
  for (const [i, [chain, x, z, height]] of ports.entries()) if (i) {
    const outline = ellipse([x, z], 32, 32 + i % 3 * 3, 19, i * 0.21).map(([u, v], j): Vec2 => {
      const r = 0.91 + 0.09 * Math.cos(2.1 * j + i);
      return [x + (u - x) * r, z + (v - z) * r];
    });
    land.push(island("island-" + pierId(chain).slice(5), chain, [x, z], height, outline, 2));
  }
  return land;
}

// Each double-loaded arm has one continuous turning aisle on each side.
// Keep bows at least 2.6 m off stone, even for the longest Titan.
function marina([chain, x, z, , target, flags]: Port, moorings: World["moorings"]): Pier {
  const grand = chain === "Ethereum", id = pierId(chain);
  const counts = { ...capacity[id], flagship: flags };
  counts.skiff += target - Object.values(counts).reduce((a, b) => a + b) - (grand ? 0 : 3);
  const start = grand ? -108 : z - 23, run = grand ? 215 : 99, mouth = start + run + 30;
  const pier: Pier = { id, chain, kind: grand ? "grand" : "cove", gate: [grand ? 235 : x + 52, mouth],
    segments: [], berths: [], berthCounts: counts };
  const gate = gateId(pier);
  let arm = grand ? 183 : x + 39, side = 1, cursor = 0, depth = 0, end = start;
  const closeArm = () => pier.segments.push({ kind: "finger", a: [arm, start], b: [arm, end], width: 1.8 });
  const turn = mouth - 8;
  for (const cls of hull.classes) {
    const { length, beam } = envelope(cls), pitch = beam + 1.15;
    for (let i = 0; i < counts[cls]; i++) {
      if (cursor + pitch > run) {
        if (side > 0) {
          closeArm();
          arm += depth + length + 22;
          end = start;
        }
        side *= -1;
        cursor = 0;
      }
      if (!cursor) depth = length;
      const u = arm + side * (3.5 + length / 2), v = start + 5 + cursor + pitch / 2;
      const aisle = arm + side * (depth + 11);
      const berth = { id: id + "/" + cls + "/" + (i + 1), class: cls, position: at([u, v]),
        mode: "finger", headingRad: -side * Math.PI / 2, gate,
        approach: [pier.gate, [aisle, turn], [aisle, v], [u, v]] as Vec2[] };
      pier.berths.push(berth);
      cursor += pitch;
      end = Math.max(end, start + 5 + cursor);
    }
  }
  closeArm();
  pier.segments.push({ kind: "quay", a: [x, start], b: [arm + 4, start], width: 3 });
  for (let i = -1; i <= 1; i++) {
    const u = x + 14 * i, v = grand ? 78 : z + 51;
    const buoy = { id: id + "/m-skiff/" + (i + 2), chain, class: "skiff" as const,
      position: at([u, v]), swingRadius: 6.4, boatCenter: at([u, v + 3.5]), headingRad: Math.PI,
      gate, approach: [pier.gate, [u, turn], [u, v + 3.5]] };
    moorings.push(buoy);
  }
  return pier;
}

function anchorage(center: Vec2, inner: number, outer: number) {
  return [...ellipse(center, inner, inner, 7), ...ellipse(center, outer, outer, 13)].map(p => at(p));
}

function zones(): Required<Pick<World["zones"], "shoals" | "farPorts" | "reserveAnchorage" | "wreckCove" | "slipway">> {
  const rows: NonNullable<World["zones"]["farPorts"]>["rows"] = [];
  let z = 0;
  for (const cls of hull.classes) {
    const { radius, length } = envelope(cls), pitch = 2 * (radius + length * 0.15) + 1.5;
    const n = capacity.far[cls], count = Math.ceil(n / Math.floor(345 / pitch));
    for (let j = 0; j < count; j++) {
      const size = Math.floor((n + j) / count);
      rows.push({ cls, line: [], slots: Array.from({ length: size }, (_, i) =>
        at([10 + (i - (size - 1) / 2) * pitch, z + pitch / 2])) });
      z += pitch;
    }
  }
  for (const row of rows) for (const p of row.slots) p[2] -= 490 + z / 2;
  return {
    farPorts: { polygon: [[-180, -615], [200, -615], [200, -365], [-180, -365]], rows },
    shoals: { polygon: ellipse([-235, -180], 44), slots: anchorage([-235, -180], 23.5, 43.7) },
    reserveAnchorage: { polygon: ellipse([385, -240], 64), slots: anchorage([385, -240], 33, 61.5) },
    wreckCove: { polygon: [[-550, -151], [-370, -151], [-370, 61], [-550, 61]],
      slots: Array.from({ length: 88 }, (_, i) => ({
        id: "wreck-" + (i + 1), class: i < 2 ? "flagship" : i < 11 ? "large" : i < 28 ? "medium" : "small",
        position: at([-460 + (i % 11 - 5) * 15, -132 + (i < 11 ? 0 : 11 + 24 * Math.floor(i / 11))]),
        headingRad: 0.14 * Math.sin(4.3 * i),
      })) },
    slipway: { polygon: [[112, 46], [147, 46], [147, 68], [112, 68]], slots: [[130, 0, 63]],
      launchPath: [[130, 63], [107, 79], [92, 115], [79, 160]] },
  };
}

// Separate inbound and outbound tracks, tapering into shared reservation nodes.
function lanes(piers: Pier[]) {
  const points: Record<string, Vec2> = {
    north: [-8, -262], passage: [-8, -50], south: [-8, 190], west: [-277, -48],
    narrows: [-234, 115], sound: [-223, 240], roadstead: [232, 196],
    east: [607, 197], outer: [610, -365], cape: [210, -365], "gate-in:far": [10, -340],
    "gate-in:shoals": [-174, -186], "gate-in:reserve": [385, -154],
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
        conflictIds: [from, to, ...(arch ? ["central-arch"] : [])], ...(arch ? { spanId: "central-arch" } : {}) });
    }
  }
  pair("north", "passage");
  pair("passage", "south", [], true);
  pair("passage", "west", [[-64, 1], [-190, 0]]);
  pair("west", "narrows");
  pair("narrows", "sound");
  pair("sound", "south");
  pair("sound", "gate-polygon");
  pair("south", "gate-arbitrum", [[-72, 285], [-73, 402]]);
  pair("south", "gate-base", [[-26, 400], [0, 450]]);
  pair("south", "roadstead");
  pair("roadstead", "gate-ethereum");
  pair("roadstead", "gate-solana", [[248, 374]]);
  pair("roadstead", "east");
  pair("east", "gate-bsc");
  pair("east", "gate-hyperliquid-l1", [[585, -4]]);
  pair("east", "outer");
  pair("outer", "cape");
  pair("cape", "north");
  pair("north", "gate-tron", [[202, -218], [284, -198]]);
  pair("north", "gate-in:far");
  pair("north", "gate-in:shoals");
  pair("outer", "gate-in:reserve", [[521, -170], [451, -157]]);
  return {
    lanesV3: edges,
    lanes: { oneWay: true, nodes: Object.entries(points).map(([id, p]) => ({ id, position: at(p) })),
      edges: edges.map(({ from, to }) => ({ from, to })) },
  };
}

function plots(): CivicPlot[] {
  const plot = (id: string, position: Vec3, w: number, d: number, kind = id): CivicPlot =>
    ({ id, position, footprint: [w, d], rotationY: 0, kind });
  return [
    plot("stormstation", [92, 12, -86], 12, 12), plot("harbourmaster", [103, 23, -36], 16, 12),
    plot("customs", [138, 36, -55], 29, 20), plot("registry", [135, 23, -88], 20, 12),
    plot("mint", [138, 23, -18], 24, 15), plot("burn", [112, 12, 9], 14, 13),
    plot("shipyard", [136, 5, 38], 30, 20), plot("warehouse", [248, 2.4, -148], 22, 14),
    plot("chartroom", [110, 12, -106], 16, 12), plot("keeperslog", [-140, 26, -59], 10, 8),
    ...ports.map(([chain, x, z, h], i) => {
      const key = pierId(chain).slice(5);
      return plot("harbour-office-" + key, i ? [x, h, z] : [165, 12, -3],
        17 + (i % 4) * 2, 12 + (i % 3) * 2, "harbour-office:" + key);
    }),
  ];
}

export function buildWorld(): World {
  const land = islands(), moorings: World["moorings"] = [], piers = ports.map(p => marina(p, moorings));
  const civic = plots(), areas = zones();
  const zone = (id: string, name: string, kind: SeaZone["kind"], polygon: Vec2[], labelAnchor: Vec2): SeaZone =>
    ({ id, name, kind, polygon, labelAnchor, labelAngle: 0 });
  const bay: Vec2[] = [[175, -114], [390, -114], [390, 139], [175, 139]];
  const seaZones: SeaZone[] = [
    ...piers.map(({ id, chain, gate: [x, z] }, i) => ({ chain, ...zone("harbour-" + id.slice(5), chain + " Harbour", "harbour",
      i ? [[x - 78, z - 142], [x + 80, z - 142], [x + 80, z], [x - 78, z]] : bay,
      i ? [x, z - 12] : [235, 15]) })),
    zone("shoals", "The Shoals", "shoals", areas.shoals.polygon, [-235, -180]),
    zone("far-ports", "The Far Ports", "farPorts", areas.farPorts.polygon, [10, -490]),
    zone("wreck-cove", "Wreck Cove", "wreckCove", areas.wreckCove.polygon, [-460, -45]),
    zone("reserve-anchorage", "Reserve Anchorage", "reserveAnchorage", areas.reserveAnchorage.polygon, [385, -240]),
    zone("passage", "The Red Passage", "roads", [[-76, -138], [74, -138], [74, 135], [-76, 135]], [-8, -50]),
  ];
  const passage = { target: [-8, 16, -50] as Vec3, distance: 410, pitchDeg: 15, yawDeg: 0, fovDeg: 37 };
  const atlas = { target: [0, 0, 15] as Vec3, distance: 1280, pitchDeg: 58, yawDeg: 0, fovDeg: 44 };
  const pharos: Vec3 = [-118, 26, -72];
  const names: Record<string, [string, string]> = {
    stormstation: ["storm-mast", "Storm Station"], shipyard: ["slipway", "The Shipyard"],
    customs: ["customs-house", "Customs House"], warehouse: ["warehouse", "Bonded Warehouse"],
  };
  return {
    version: 3, units: "m", axes: "Y up, +X east, +Z south", seaLevel: 0, deckY: 1.2, quayY: 2.4,
    bounds: { min: [-768, -40, -768], max: [768, 110, 768] }, wind: { bowHeadingRad: Math.PI },
    camera: {
      presets: { heart: passage, passage, atlas, overview: atlas,
        waterline: { target: [-58, 19, 8], distance: 135, pitchDeg: 7.5, yawDeg: -28, fovDeg: 42 } },
      altitudeKnots: [{ distance: 95, pitchDeg: 6, fovDeg: 43 }, { distance: 170, pitchDeg: 10, fovDeg: 40 },
        { distance: 410, pitchDeg: 15, fovDeg: 37 }, { distance: 1280, pitchDeg: 58, fovDeg: 44 }],
      panClamp: { min: [-640, -640], max: [640, 640] }, minDistance: 95, maxDistance: 1280,
      baseYawDeg: 0, yawHalfRangeDeg: 40,
    },
    hull, islands: land, island: { coast: land[2].land[0].outer, bay, breakwater: [], mole: [],
      islets: land.filter(i => i !== land[2]).map(i => i.land[0].outer) },
    piers, moorings, bridges: bridges(), ...lanes(piers), civic, seaZones, zones: areas,
    pharos: { position: pharos, rotationY: 0, platformSize: 30 },
    landmarks: [
      { id: "pharos", name: "The Pharos", position: pharos, footprint: 30 },
      { id: "tide-gauge", name: "Tide Gauge", position: [174, 0, -25], footprint: 3 },
      ...civic.map(({ id, position, footprint }) => {
        const [key, name] = names[id] ?? [id, id[0].toUpperCase() + id.slice(1).replaceAll("-", " ")];
        return { id: key, name, position, footprint: footprint[0] };
      }),
      ...seaZones.filter(s => !s.chain).map(s => ({ id: s.id, name: s.name, position: at(s.labelAnchor), footprint: 44 })),
    ],
    labels: seaZones.map(s => ({ id: s.id, kind: s.kind, text: s.name, anchor: at(s.labelAnchor) })),
    lights: [
      ...civic.map(({ position: [x, y, z], footprint }) => ({ kind: "window" as const,
        position: at([x, z + footprint[1] / 2], y + 3), color: "#ffdca2" })),
      ...piers.flatMap(p => p.segments.filter(s => s.kind === "finger").map(s =>
        ({ kind: "pierhead" as const, position: at(s.b, 3.6), color: "#ffe7ab" }))),
      ...[-179, -156, -133].map(x => ({ kind: "lamp" as const, position: at([x, 98], 4.8), color: "#ffe7ab" })),
    ],
    waterfalls: [
      { id: "garden", top: [-158, 9, 60], bottom: [-158, 0, 68], widthM: 3.5, mistOrigin: [-158, 0.4, 70] },
      { id: "acropolis", top: [106, 23, -20], bottom: [98, 12, -12], widthM: 5, mistOrigin: [97, 12.4, -11] },
    ],
    sea: { bounds: [-768, -768, 768, 768], sdf: "/harbour/sea-sdf.webp", fairways: "/harbour/fairways.png" },
    archipelago: { cells: cells.map(id => "/harbour/" + id + ".glb"), occlusionBvh: "/harbour/occlusion.bvh", digest: "" },
  };
}
