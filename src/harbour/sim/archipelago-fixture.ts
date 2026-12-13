/**
 * Synthetic, generated v3 archipelago fixture (test-only, no snapshot data): the shared wave contract's
 * geography in a 1536 m domain — eight chain islands (each with its own pontoon comb and gate), Pharos
 * Crag, the Stroll Garden and the Civic Acropolis joined by the Heptastadion (solid causeways either
 * side of one open arch: ≥56 m clear span, 40 m crown soffit, ≥31 m across its central 48 m), the
 * Shoals, Reserve Anchorage, Wreck Cove and the Far Ports' pontoon rows: 731 berths and slots in all.
 * Lanes are v3 directed edges; the arch lanes carry its span and a conflict id, one narrow strait
 * another. Plus a 121-coin payload generator over the eight chains.
 */
import type { BridgeV3, HarbourLayout, HullClass, IslandV3, LaneEdgeV3, PolygonV3, Vec2, Vec3 } from "../layout/types";
import type { HarbourPayloads, PayloadByKey } from "../model/types";
import { u01 } from "../model/classify";
import { PROFILE_ALL } from "./bridges";
import { makePayloads, T0_MS } from "./test-fixtures";

export { T0_MS };
export const ARCHIPELAGO_CHAINS = ["Ethereum", "Tron", "BSC", "Solana", "Hyperliquid L1", "Base", "Arbitrum", "Polygon"] as const;

const CLASSES: HullClass[] = ["flagship", "large", "medium", "small", "boat", "skiff"];
const LOA: Record<HullClass, number> = { flagship: 26, large: 18, medium: 13, small: 10, boat: 7.5, skiff: 5 };
const BEAM: Record<HullClass, number> = { flagship: 6.6, large: 5.2, medium: 4.8, small: 3.4, boat: 3.2, skiff: 2.2 };
const MAST: Record<HullClass, number> = { flagship: 22, large: 15, medium: 10.5, small: 9, boat: 6.8, skiff: 4.7 };
/** Half-width of a comb's fairway (spine centreline to the berths' sterns). */
const FAIRWAY = 12;

export interface ArchOptions {
  /** Arch crown soffit (m above the sea); the contract's is 40. */
  crown?: number;
  /** Drop every lane except the arch's between the south and the north (the arch is the only way). */
  archOnly?: boolean;
}

export const HEPTASTADION = { id: "heptastadion", a: [-92, 105] as Vec2, b: [76, 42] as Vec2, width: 12, spanStart: 60, spanEnd: 120, crownM: 90 };
export const ARCH_SPAN_ID = "heptastadion-arch";

const len = (a: Vec2, b: Vec2) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const unit = (a: Vec2, b: Vec2): Vec2 => { const l = len(a, b) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
const add = (p: Vec2, d: Vec2, s: number): Vec2 => [p[0] + d[0] * s, p[1] + d[1] * s];
const round = (p: Vec2): Vec2 => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];

/** A gently irregular island outline (deterministic), counter-clockwise. */
function disc(id: string, c: Vec2, r: number, n = 28): Vec2[] {
  const out: Vec2[] = [];
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2, w = 1 + 0.06 * Math.sin(3 * a + u01(id) * 6) - 0.04 * Math.cos(5 * a);
    out.push(round([c[0] + Math.cos(a) * r * w, c[1] + Math.sin(a) * r * w]));
  }
  return out;
}
/** A rectangle from a to b, half-width hw. */
function strip(a: Vec2, b: Vec2, hw: number): Vec2[] {
  const [ux, uz] = unit(a, b), nx = -uz, nz = ux;
  return [round([a[0] + nx * hw, a[1] + nz * hw]), round([b[0] + nx * hw, b[1] + nz * hw]), round([b[0] - nx * hw, b[1] - nz * hw]), round([a[0] - nx * hw, a[1] - nz * hw])];
}
const poly = (outer: Vec2[]): PolygonV3 => ({ outer, holes: [] });
function island(id: string, chain: string | null, land: PolygonV3[], harbourIds: string[], center: Vec2, elev: number): IslandV3 {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of land) for (const q of p.outer) { x0 = Math.min(x0, q[0]); z0 = Math.min(z0, q[1]); x1 = Math.max(x1, q[0]); z1 = Math.max(z1, q[1]); }
  return { id, chain, land, harbourIds, cellIds: [`cell-${id}`], bounds: { min: [x0, 0, z0], max: [x1, elev, z1] }, center, maxElevation: elev };
}

interface Harbour { chain: string; slug: string; c: Vec2; r: number; dir: Vec2; counts: Array<[HullClass, number]>; via: Vec2[]; hub: string }

/** The arch's conservative soffit: a parabola through `crown` at the span's middle (31 m over its central 48 m at the contract's 40). */
export function archUnderside(crown = 40): Vec2[] {
  const { spanStart: s0, spanEnd: s1, crownM } = HEPTASTADION;
  const k = (crown - 31) / (24 * 24);
  const out: Vec2[] = [];
  for (let m = s0; m <= s1 + 1e-9; m += 3) out.push([m, Math.round((crown - k * (m - crownM) ** 2) * 1000) / 1000]);
  return out;
}

export function makeArchipelagoLayout(opts: ArchOptions = {}): HarbourLayout {
  const nodes: Array<{ id: string; position: Vec3 }> = [];
  const lanesV3: LaneEdgeV3[] = [];
  const node = (id: string, p: Vec2) => { nodes.push({ id, position: [p[0], 0, p[1]] }); };
  const lane = (from: string, to: string, path: Vec2[], extra: Partial<LaneEdgeV3> = {}) => {
    for (const [f, t, pts] of [[from, to, path], [to, from, [...path].reverse()]] as const) {
      lanesV3.push({ id: `${f}>${t}`, from: f, to: t, path: pts.map(round), widthM: 24, conflictIds: [], profileMask: PROFILE_ALL, ...extra });
    }
  };
  const P = new Map<string, Vec2>();
  const hub = (id: string, p: Vec2) => { P.set(id, p); node(id, p); };

  // ---- the inner fairway ring
  hub("H1", [-40, -150]); hub("H2", [40, -10]); hub("H3", [-40, 220]); hub("H4", [-280, 0]); hub("H5", [-280, 220]);
  hub("H6", [215, -130]); hub("HS", [192, -62]); hub("HE", [165, 15]); hub("H8", [300, 190]); hub("H9", [180, 230]);
  hub("SH-gate", [-200, -120]); hub("FP-gate", [10, -380]); hub("gate-in:reserve", [330, -180]);
  // the arch: a straight run square through the span's middle, either way, one hull at a time
  const A = HEPTASTADION.a, B = HEPTASTADION.b, u = unit(A, B), n: Vec2 = [-u[1], u[0]];
  const mid = add(A, u, HEPTASTADION.crownM);
  const AS = add(mid, n, -60), AN = add(mid, n, 60);
  hub("AS", AS); hub("AN", AN);
  const L = (a: string, b: string, via: Vec2[] = [], extra: Partial<LaneEdgeV3> = {}) => lane(a, b, [P.get(a)!, ...via, P.get(b)!], extra);
  L("H1", "H2"); L("H2", "AS"); L("H2", "H6", [[110, -115]]);
  L("AS", "AN", [], { widthM: 20, spanId: ARCH_SPAN_ID, conflictIds: [ARCH_SPAN_ID] });
  L("AN", "H3");
  if (!opts.archOnly) {
    L("H3", "H5"); L("H5", "H4"); L("H4", "SH-gate"); L("SH-gate", "H1");
    L("H1", "H6");
    // the strait between the Acropolis and the Ethereum marina: one fairway, reserved
    L("H6", "HS"); L("HS", "HE", [], { widthM: 20, conflictIds: ["acropolis-strait"] });
    L("HE", "H9"); L("H9", "H3"); L("H8", "H9");
  } else {
    L("H3", "H5"); L("H5", "H4"); L("H4", "SH-gate");
    L("H1", "H6"); L("H9", "H3"); L("H8", "H9");
  }
  L("H1", "FP-gate"); L("H6", "gate-in:reserve");

  // ---- the eight chain harbours: island, pontoon comb (bow-in fingers both sides), gate and its lane
  const harbours: Harbour[] = [
    { chain: "Ethereum", slug: "ethereum", c: [235, 15], r: 26, dir: [1, 0], counts: [["flagship", 3], ["large", 7], ["medium", 10], ["small", 8], ["boat", 6], ["skiff", 6]], via: [[262, -30]], hub: "H6" },
    { chain: "Tron", slug: "tron", c: [260, -310], r: 26, dir: [0.643, -0.766], counts: [["large", 2], ["medium", 4], ["small", 4], ["boat", 3], ["skiff", 3]], via: [[250, -375], [200, -330]], hub: "H6" },
    { chain: "Hyperliquid L1", slug: "hyperliquid-l1", c: [460, -110], r: 26, dir: [0.973, -0.232], counts: [["large", 2], ["medium", 5], ["small", 5], ["boat", 4], ["skiff", 4]], via: [[506, -80], [460, -50], [300, -80]], hub: "H6" },
    { chain: "BSC", slug: "bsc", c: [455, 95], r: 26, dir: [0.979, 0.204], counts: [["flagship", 1], ["large", 4], ["medium", 10], ["small", 10], ["boat", 8], ["skiff", 7]], via: [[484, 142], [400, 150]], hub: "H8" },
    { chain: "Solana", slug: "solana", c: [315, 265], r: 28, dir: [0.766, 0.643], counts: [["flagship", 1], ["large", 5], ["medium", 10], ["small", 10], ["boat", 8], ["skiff", 8]], via: [[371, 260]], hub: "H8" },
    { chain: "Base", slug: "base", c: [55, 335], r: 32, dir: [0.162, 0.987], counts: [["flagship", 2], ["large", 6], ["medium", 13], ["small", 12], ["boat", 10], ["skiff", 10]], via: [[104, 372], [110, 300]], hub: "H9" },
    { chain: "Arbitrum", slug: "arbitrum", c: [-195, 305], r: 28, dir: [-0.539, 0.842], counts: [["flagship", 1], ["large", 4], ["medium", 9], ["small", 9], ["boat", 7], ["skiff", 7]], via: [[-250, 317], [-250, 260]], hub: "H3" },
    { chain: "Polygon", slug: "polygon", c: [-370, 130], r: 28, dir: [-0.943, 0.333], counts: [["flagship", 1], ["large", 3], ["medium", 8], ["small", 8], ["boat", 7], ["skiff", 6]], via: [[-394, 181]], hub: "H5" },
  ];
  const piers: HarbourLayout["piers"] = [];
  const islands: IslandV3[] = [];
  for (const h of harbours) {
    const d = unit([0, 0], h.dir), side: Vec2 = [-d[1], d[0]];
    const gate = add(h.c, d, h.r + 12), gid = `gate-${h.slug}`;
    hub(gid, gate);
    L(gid, h.hub, h.via);
    const berths: HarbourLayout["piers"][number]["berths"] = [];
    let t = 30, k = 0;
    const queue = h.counts.flatMap(([cls, cnt]) => Array.from({ length: cnt }, () => cls));
    for (let i = 0; i < queue.length; i += 2) {
      const pair = queue.slice(i, i + 2);
      const pitch = Math.max(...pair.map((c) => BEAM[c])) + 3;
      t += pitch / 2;
      pair.forEach((cls, j) => {
        const sgn = j === 0 ? 1 : -1;
        const F = add(gate, d, t), off = FAIRWAY + LOA[cls] / 2 + 1;
        const pos = add(F, side, sgn * off);
        const bow: Vec2 = [side[0] * sgn, side[1] * sgn];
        berths.push({ id: `pier-${h.slug}/${cls}/${String(++k).padStart(3, "0")}`, class: cls, position: [round(pos)[0], 0, round(pos)[1]], headingRad: Math.atan2(bow[0], bow[1]),
          gate: gid, approach: [round(gate), round(add(gate, d, Math.max(4, t - 2 * LOA[cls]))), round(F), round(pos)], mode: "finger" } as never);
      });
      t += pitch / 2;
    }
    const pierId = `pier-${h.slug}`;
    piers.push({ id: pierId, chain: h.chain, kind: "pontoon", gate: round(gate), segments: [], berths, berthCounts: {} } as never);
    islands.push(island(`island-${h.slug}`, h.chain, [poly(disc(h.slug, h.c, h.r))], [pierId], h.c, 24));
  }

  // ---- civic islands and the Heptastadion
  const crag = island("pharos-crag", null, [poly(disc("crag", [-118, -72], 28))], [], [-118, -72], 46);
  const garden = island("stroll-garden", null, [poly(disc("garden", [-158, 78], 40)), poly(strip([-158, 78], add(A, u, -6), 16))], [], [-158, 78], 18);
  const acro = island("civic-acropolis", null, [poly(disc("acro", [138, -55], 36)), poly(strip([138, -55], add(B, u, 6), 16))], [], [138, -55], 34);
  islands.push(crag, garden, acro);
  const total = len(A, B), hw = HEPTASTADION.width / 2 + 2;
  const bridge: BridgeV3 = {
    id: HEPTASTADION.id, name: "Heptastadion", islands: ["stroll-garden", "civic-acropolis"], a: A, b: B, width: HEPTASTADION.width,
    piers: [poly(strip(add(A, u, -2), add(A, u, HEPTASTADION.spanStart - 2), hw)), poly(strip(add(A, u, HEPTASTADION.spanEnd + 2), add(A, u, total + 2), hw))],
    spans: [{ id: ARCH_SPAN_ID, startM: HEPTASTADION.spanStart, endM: HEPTASTADION.spanEnd, underside: archUnderside(opts.crown ?? 40), clearWidthM: HEPTASTADION.spanEnd - HEPTASTADION.spanStart - 4, laneIds: ["AS>AN", "AN>AS"] }],
  };

  // ---- zones: Shoals (20), Reserve Anchorage (20), Wreck Cove (88), Far Ports (one pontoon row per class, 322)
  const grid = (c: Vec2, cols: number, rows: number, dx: number, dz: number): Vec3[] => Array.from({ length: cols * rows }, (_, i) =>
    [Math.round((c[0] + ((i % cols) - (cols - 1) / 2) * dx) * 100) / 100, 0, Math.round((c[1] + (Math.floor(i / cols) - (rows - 1) / 2) * dz) * 100) / 100] as Vec3);
  const farRows: Array<{ cls: HullClass; line: Vec2[]; slots: Vec3[] }> = [];
  let z = -420;
  for (const cls of CLASSES) {
    const L0 = LOA[cls], pitch = BEAM[cls] + 3, x0 = -200, x1 = 210, count = Math.floor((x1 - x0) / pitch);
    const off = 1.6 + L0 / 2;
    farRows.push({ cls, line: [[x0, z], [x1, z]], slots: Array.from({ length: count }, (_, i) => [x0 + pitch * (i + 0.5), 0, z - off] as Vec3) });
    z -= 3 * L0 + 3;
  }
  const wrecks = grid([-460, -45], 11, 8, 13, 13).map((p, i) => ({ id: `wreck-${String(i + 1).padStart(2, "0")}`, class: (["large", "medium", "small", "boat"] as HullClass[])[i % 4], position: [p[0], 0.4, p[2]] as Vec3, headingRad: 0.6 }));

  const layout = {
    version: 3, units: "m", seaLevel: 0, deckY: 1.2, quayY: 2.4,
    bounds: { min: [-768, -6, -768], max: [768, 60, 768] },
    camera: { presets: { overview: { target: [0, 0, 0], distance: 1400, fovDeg: 25, pitchDeg: 35, yawDeg: 45 } }, panClamp: { min: [-760, -760], max: [760, 760] } },
    hull: { classes: CLASSES, loa: LOA, beam: BEAM, mastAboveDeck: MAST, mooring: Object.fromEntries(CLASSES.map((k) => [k, "finger"])) },
    island: { coast: [], bay: [], breakwater: [], mole: [] },
    piers,
    lanes: { oneWay: true, nodes, edges: [] },
    lanesV3,
    islands,
    bridges: [bridge],
    landmarks: [],
    zones: {
      shoals: { polygon: [], gate: "SH-gate", slots: grid([-235, -190], 5, 4, 16, 16) },
      reserveAnchorage: { polygon: [], gate: "gate-in:reserve", slots: grid([385, -240], 5, 4, 18, 18) },
      wreckCove: { polygon: [], slots: wrecks },
      slipway: { polygon: [], slots: [[-118, 0, -118]], launchPath: [[-118, -112], [-118, -135], [-80, -150]] },
      farPorts: { polygon: [], gate: "FP-gate", rows: farRows },
    },
  };
  return layout as unknown as HarbourLayout;
}

const CLASS_COUNTS: Array<[HullClass, number, number]> = [
  ["flagship", 3, 1e10], ["large", 14, 1e9], ["medium", 30, 1e8], ["small", 28, 1e7], ["boat", 26, 1e6], ["skiff", 20, 1e5],
];
const MINOR = ["Minor A", "Minor B"];

/** 121 coins over the eight harbour chains (and two minor ones: the Far Ports), ~20 % multi-chain. */
export function makeArchipelagoCoins(n = 121, multiShare = 0.2): PayloadByKey["stablecoins"]["peggedAssets"] {
  const coins: PayloadByKey["stablecoins"]["peggedAssets"] = [];
  const chains = [...ARCHIPELAGO_CHAINS, ...MINOR];
  const weights = [30, 7, 8, 8, 6, 9, 8, 7, 9, 8];
  const wsum = weights.reduce((a, b) => a + b, 0);
  let k = 0;
  for (const [cls, count, base] of CLASS_COUNTS) for (let j = 0; j < count && coins.length < n; j++, k++) {
    const id = `arch-${cls}-${j}`;
    const supply = base * (1 + u01(id + "s") * 8.9);
    let r = u01(id + "c") * wsum, home = chains[0];
    for (let c = 0; c < chains.length; c++) { r -= weights[c]; if (r <= 0) { home = chains[c]; break; } }
    const held = [home];
    if (u01(id + "multi") < multiShare) for (const c of [...ARCHIPELAGO_CHAINS].sort((a, b) => u01(id + a) - u01(id + b))) { if (held.length >= 2) break; if (!held.includes(c)) held.push(c); }
    const w = held.map((_, i) => (i === 0 ? 1.5 : 0.5 + u01(id + i)));
    const ws = w.reduce((a, b) => a + b, 0);
    const chainCirculating: Record<string, { current: number }> = {};
    held.forEach((c, i) => { chainCirculating[c] = { current: (supply * w[i]) / ws }; });
    coins.push({ id, name: `Arch ${cls} ${j}`, symbol: `A${k}`, pegType: "peggedUSD", circulating: { peggedUSD: supply }, chainCirculating, chains: held });
  }
  return coins;
}

export function makeArchipelagoPayloads(n = 121, nowMs = T0_MS, multiShare = 0.2): HarbourPayloads {
  return makePayloads({ coins: makeArchipelagoCoins(n, multiShare), nowMs });
}
