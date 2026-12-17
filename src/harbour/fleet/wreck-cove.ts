import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { HullClass } from "../layout/types";
import { hash01 } from "./variants";
import { scarletSafe } from "./livery";
import { daysSinceDeath } from "../model/obituary";
import { anniversaryToday } from "../model/anniversary";
import { formFor, heroForm, heroSpread, isHero, ITEM_LOA, TIER_SPREAD } from "./wreck-forms";

/**
 * WRECK COVE v2 (P7 c): the pure half. The dead coins (readings.wrecks, ranked by peak market cap) become the
 * wreck kit v2 (public/harbour/kit, manifest `wreck_kit`) on the cove's strand, after its author's guide:
 *
 *   #1-2     great_hulk, full size (the second turned), near the tide line
 *   #3-4     merchant_sunk in the shallows; stern_section with her transom to the sea
 *   #5-10    capsized, burned, rib_cage ×2 each, 0.8-1.0
 *   #11-22   8 more of those at 0.55-0.7, and 4 mast stumps
 *   #23-88   skiffs, dinghies, mast stumps and rib cages at ~0.6 (the guide's 0.45 reads as debris), in the cove's clusters
 *
 * Within a tier the size follows log peak cap. The top 20 stand on the MEMORIAL: their own epitaph posts in a
 * gentle arc above the wrack line (2.2×, ~5 m apart), the bell at its middle and pennants at its ends, lanterns
 * lit at dusk; their wrecks keep no post. Every other wreck carries its own post beside it. Decorative layout,
 * data-honest content: one wreck and one nameboard per dead coin.
 */
export interface CoveDead {
  id: string; name: string; symbol: string; deathDate: string; peakMcap: number | null;
  /** Cause family (model/obituary.ts): picks the wreck's form. Absent: the slot's authored kit. */
  family?: string;
}
export interface CoveSlot {
  id: string; cls: HullClass; x: number; z: number; h: number;
  /** Authored by the island (layout zones.wreckCove, P7): the rank (1 = biggest peak cap) and its wreck. */
  rank?: number; kit?: string; scale?: number; sits?: "sand" | "water";
}
/** An authored memorial post (layout zones.wreckCove.memorialArc): rank 1..20. */
export interface CoveMemorialPost { rank: number; x: number; z: number; h: number; scale: number }
export interface CovePiece {
  item: string;
  x: number; z: number; h: number;
  scale: number;
  /** On the water (sunk in the shallows) rather than the sand. */
  water: boolean;
  /** The dead coin this piece remembers (null: memorial furniture). */
  coin: CoveDead | null;
  /** Wears its own epitaph post (with the coin's nameboard). */
  board: boolean;
  /** Its lantern is lit at dusk (memorial posts). */
  lit: boolean;
  rank: number;
}
export interface CoveEnv {
  /** Signed coast distance (m): > 0 water, < 0 land. */
  coast(x: number, z: number): number;
  /** Ground height (m). */
  ground(x: number, z: number): number;
  /** Inside the cove (its zone polygon): the memorial stays on the cove's own strand. */
  inside?(x: number, z: number): boolean;
  /** Ground direction toward the camera (the diorama's fixed yaw): boards are turned to be read. */
  toViewer?: readonly [number, number];
}

export const MEMORIAL_N = 20;
export const MEMORIAL_SCALE = 2.2;
const MEMORIAL_GAP = 5.2;

const SIZE_RANK: Record<string, number> = { flagship: 0, large: 1, medium: 2, small: 3, boat: 4, skiff: 5 };

// WRECK FORM = CAUSE FAMILY, and the hero multi-billion rule: wreck-forms.ts (shared with the world compiler)
export { FAMILY_KIT, formFor, HERO_CAP, heroForm, heroSpread, isHero } from "./wreck-forms";

const MID = ["wreck_capsized", "wreck_burned", "wreck_rib_cage"];

interface Tier { items: string[]; lo: number; hi: number }
/** The guide's tiers, rank by rank (index = rank). */
export function tierPlan(n: number): Array<{ item: string; lo: number; hi: number; tier: number }> {
  const out: Array<{ item: string; lo: number; hi: number; tier: number }> = [];
  const tiers: Tier[] = [
    { items: ["wreck_great_hulk", "wreck_great_hulk"], lo: 0.94, hi: 1.06 },
    { items: ["wreck_merchant_sunk", "wreck_stern_section"], lo: 0.92, hi: 1.04 },
    { items: [...MID, ...MID], lo: 0.8, hi: 1.0 },
    { items: [...MID, "wreck_mast_stump", ...MID, "wreck_mast_stump", "wreck_capsized", "wreck_mast_stump", "wreck_burned", "wreck_mast_stump"], lo: 0.55, hi: 0.7 },
  ];
  tiers.forEach((t, k) => { for (const item of t.items) out.push({ item, lo: t.lo, hi: t.hi, tier: k }); });
  // the long tail: 30 skiffs, 24 dinghies, 6 mast stumps, 6 rib cages, interleaved so every cluster mixes them
  const tail: string[] = [];
  for (let i = 0; tail.length < Math.max(0, n - out.length); i++) {
    const k = i % 11;
    tail.push(k === 3 ? "wreck_mast_stump" : k === 8 ? "wreck_rib_cage" : k % 2 ? "wreck_dinghy" : "wreck_skiff");
  }
  // (the guide's ~0.45 reads as debris at harbour zoom: a little bigger, still the smallest of the dead)
  for (const item of tail) out.push({ item, lo: 0.56, hi: 0.66, tier: 4 });
  return out.slice(0, n);
}

const logCap = (c: CoveDead) => Math.log10(Math.max(1e5, c.peakMcap ?? 1e5));

/**
 * Wrecks on the cove's slots + the memorial. Slots are taken by size (the island's slot class) then nearness to
 * the cove's heart; the first ranks take the biggest. `env` is optional (tests): without it the shallows and the
 * memorial arc are skipped.
 */
export function composeCove(deadIn: readonly CoveDead[], slotsIn: readonly CoveSlot[], env: CoveEnv | null, arc: readonly CoveMemorialPost[] = []): CovePiece[] {
  const dead = [...deadIn].sort((a, b) => (b.peakMcap ?? 0) - (a.peakMcap ?? 0) || (a.id < b.id ? -1 : 1));
  if (!dead.length || !slotsIn.length) return [];
  if (slotsIn.every((sl) => sl.rank != null && sl.kit)) return authoredCove(dead, slotsIn, arc, env);
  // the heart: the centroid of the biggest slots
  const big = slotsIn.filter((s) => SIZE_RANK[s.cls] <= 2);
  const hs = big.length ? big : slotsIn;
  const hx = hs.reduce((a, s) => a + s.x, 0) / hs.length, hz = hs.reduce((a, s) => a + s.z, 0) / hs.length;
  const slots = [...slotsIn].sort((a, b) => (SIZE_RANK[a.cls] ?? 9) - (SIZE_RANK[b.cls] ?? 9) || Math.hypot(a.x - hx, a.z - hz) - Math.hypot(b.x - hx, b.z - hz));
  const plan = tierPlan(Math.min(dead.length, slots.length));
  // log peak cap normalised within each tier
  const span = new Map<number, [number, number]>();
  plan.forEach((p, i) => { const v = logCap(dead[i]); const s = span.get(p.tier) ?? [v, v]; span.set(p.tier, [Math.min(s[0], v), Math.max(s[1], v)]); });
  const out: CovePiece[] = [];
  const up = (x: number, z: number, fb: number) => {
    if (!env) return fb;
    const gx = env.coast(x + 1.5, z) - env.coast(x - 1.5, z), gz = env.coast(x, z + 1.5) - env.coast(x, z - 1.5);
    return Math.hypot(gx, gz) < 0.2 ? fb : Math.atan2(-gx, -gz); // bow heading pointing up the beach
  };
  plan.forEach((p, i) => {
    const c = dead[i], s = slots[i];
    const [a, b] = span.get(p.tier)!;
    const t = b > a ? (logCap(c) - a) / (b - a) : 0.5;
    const hero = isHero(c.peakMcap) && p.item !== "wreck_great_hulk";
    const [item, scale] = hero ? heroForm(p.item, p.lo + (p.hi - p.lo) * t) : [p.item, p.lo + (p.hi - p.lo) * t];
    let x = s.x, z = s.z, h = s.h, water = false;
    if (item === "wreck_great_hulk" && i === 1) h += 2.4; // the second lies the other way round
    if (item === "wreck_stern_section") h = up(x, z, h) + (hash01(c.id + "#h") - 0.5) * 0.5; // transom to the sea
    if (item === "wreck_merchant_sunk" && env) {
      // sunk in the shallows: walk down the beach from her slot into 2-6 m of water
      const hu = up(x, z, h), dx = -Math.sin(hu), dz = -Math.cos(hu);
      for (let d = 0; d < 60; d += 1.5) {
        const px = x + dx * d, pz = z + dz * d;
        if (env.coast(px, pz) > 5) { x = px; z = pz; water = true; break; }
      }
      h = hu + Math.PI / 2 + (hash01(c.id + "#h") - 0.5) * 0.6; // lying along the shore, beam on to the surf
    }
    // her epitaph post stands on her +z side: lie her the other way round when that side faces away from the viewer
    const board = i >= MEMORIAL_N;
    if (board && env?.toViewer && item !== "wreck_stern_section" && -Math.cos(h) * env.toViewer[0] + Math.sin(h) * env.toViewer[1] < -0.15) h += Math.PI;
    out.push({ item, x, z, h, scale, water, coin: c, board, lit: false, rank: i });
  });
  if (env) out.push(...memorial(dead.slice(0, Math.min(MEMORIAL_N, out.length)), out, hx, hz, env));
  return out;
}

/**
 * The island's own composition (layout zones.wreckCove, P7): slot rank r holds the r-th dead coin by peak cap, in
 * the authored kit at its tier scale × the 0.8-1.15 log-peak-cap spread within the tier; the memorial posts stand
 * where the island put them (its bell, pennants and props are the layout's zones.wreckCove.props, staged beside).
 */
function authoredCove(dead: readonly CoveDead[], slotsIn: readonly CoveSlot[], arc: readonly CoveMemorialPost[], env: CoveEnv | null = null): CovePiece[] {
  const slots = [...slotsIn].sort((a, b) => a.rank! - b.rank!);
  // more dead than the island has slots for (the register grows between island bakes): each overflow coin takes a
  // spot beside one of the long tail's small sand boats (a boat's length along or across her keel line), but only one
  // clear of every hull already staged and, with the island's ground, dry sand inside the cove. A coin with no such
  // spot is left off the strand rather than laid across a neighbour or sunk: the Ledger still lists her.
  const have = slots.length;
  if (dead.length > have) slots.push(...overflowSlots(slots, dead.length - have, env));
  const n = Math.min(dead.length, slots.length);
  // tiers: runs of the same tier scale (the guide's bands), spread by log peak cap within each
  const tierOf = (i: number) => (i < 2 ? 0 : i < 4 ? 1 : i < 10 ? 2 : i < 22 ? 3 : 4);
  const span = new Map<number, [number, number]>();
  for (let i = 0; i < n; i++) { const v = logCap(dead[i]), k = tierOf(i); const s = span.get(k) ?? [v, v]; span.set(k, [Math.min(s[0], v), Math.max(s[1], v)]); }
  const out: CovePiece[] = [];
  for (let i = 0; i < n; i++) {
    const sl = slots[i], c = dead[i];
    const [a, b] = span.get(tierOf(i))!;
    const t = b > a ? (logCap(c) - a) / (b - a) : 0.5;
    const water = sl.sits === "water";
    // the hero multi-billion rule: a $1B+ collapse is a great hulk on one fixed log scale; else her cause's form
    const hero = isHero(c.peakMcap);
    const [item, scale] = hero ? heroForm(sl.kit!, sl.scale ?? 1) : formFor(c.family, sl.kit!, sl.scale ?? 1, water);
    const spread = hero ? heroSpread(c.peakMcap) : TIER_SPREAD[0] + (TIER_SPREAD[1] - TIER_SPREAD[0]) * t;
    out.push({ item, x: sl.x, z: sl.z, h: sl.h, scale: scale * spread, water, coin: c, board: i >= Math.min(MEMORIAL_N, arc.length), lit: false, rank: i });
  }
  for (const m of [...arc].sort((p, q) => p.rank - q.rank)) {
    const c = dead[m.rank - 1];
    if (!c || m.rank > n) continue;
    out.push({ item: "wreck_cove_epitaph", x: m.x, z: m.z, h: m.h, scale: m.scale, water: false, coin: c, board: true, lit: true, rank: m.rank - 1 });
  }
  return out;
}

/** A slot's keel line (its kit's length × scale, along its heading). */
const keelOf = (sl: CoveSlot): [number, number, number, number, number] => {
  const L = (ITEM_LOA[sl.kit ?? ""] ?? 5) * (sl.scale ?? 1) * TIER_SPREAD[1], ax = Math.sin(sl.h) * L / 2, az = Math.cos(sl.h) * L / 2;
  return [sl.x - ax, sl.z - az, sl.x + ax, sl.z + az, L];
};
const segSeg = (a: readonly number[], b: readonly number[]): number => {
  let best = Infinity;
  for (let k = 0; k <= 8; k++) {
    const t = k / 8, px = a[0] + (a[2] - a[0]) * t, pz = a[1] + (a[3] - a[1]) * t;
    const dx = b[2] - b[0], dz = b[3] - b[1], l2 = dx * dx + dz * dz;
    const u = l2 > 0 ? Math.max(0, Math.min(1, ((px - b[0]) * dx + (pz - b[1]) * dz) / l2)) : 0;
    best = Math.min(best, Math.hypot(px - (b[0] + dx * u), pz - (b[1] + dz * u)));
  }
  return best;
};
/** True when two slots' hulls stand apart: keel lines a beam (a quarter of the longer hull) plus a metre clear. */
export function slotsClear(a: CoveSlot, b: CoveSlot): boolean {
  const ka = keelOf(a), kb = keelOf(b);
  return segSeg(ka, kb) > Math.max(ka[4], kb[4]) * 0.25 + 1;
}

/**
 * Up to `want` overflow slots beside the long tail's small sand boats (ranks past the 22 named tiers), each clear of
 * every slot staged before it and (given the island's ground) on dry sand inside the cove. Fewer when the strand
 * has no clear spot left: the coins past them stay off the strand, never on a neighbour or under the sea.
 */
export function overflowSlots(slots: readonly CoveSlot[], want: number, env: CoveEnv | null): CoveSlot[] {
  const tail0 = Math.min(22, slots.length - 1);
  const bases = slots.slice(tail0 + 1).filter((b) => b.sits !== "water");
  const out: CoveSlot[] = [];
  if (!bases.length) return out;
  const placed = [...slots];
  const footing = (x: number, z: number) => !env || ((env.inside?.(x, z) ?? true) && env.ground(x, z) >= 0.2 && env.coast(x, z) < 0);
  for (let k = 0; out.length < want && k < bases.length * 2; k++) {
    const b = bases[(k * 7) % bases.length], rank = slots.length + out.length + 1;
    const step = (ITEM_LOA[b.kit!] ?? 5) * (b.scale ?? 1) + 1.8;
    // along her keel line either way, then abeam either way, then two lengths out
    for (const [along, abeam] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
      const x = b.x + (Math.sin(b.h) * along + Math.cos(b.h) * abeam) * step, z = b.z + (Math.cos(b.h) * along - Math.sin(b.h) * abeam) * step;
      const sl: CoveSlot = { ...b, id: `${b.id}+${rank}`, rank, x, z, h: b.h + 0.6, sits: "sand" };
      if (!footing(x, z) || !placed.every((p) => slotsClear(sl, p))) continue;
      placed.push(sl); out.push(sl);
      break;
    }
  }
  return out;
}

/**
 * The memorial arc: posts along one contour of the beach above the tide line, MEMORIAL_GAP apart, the bell at the
 * middle and pennants at both ends, every board facing the sea. The contour (9-25 m up from the water) and the
 * arc's centre along the shore are chosen so the most posts stand clear of the wrecks in the tightest arc; where a
 * wreck lies across it, the arc simply steps past her (a wider gap), so it stays one smooth line.
 */
function memorial(top: readonly CoveDead[], wrecks: readonly CovePiece[], hx: number, hz: number, env: CoveEnv): CovePiece[] {
  const n = top.length;
  const grad = (x: number, z: number) => {
    const gx = env.coast(x + 1.5, z) - env.coast(x - 1.5, z), gz = env.coast(x, z + 1.5) - env.coast(x, z - 1.5);
    const l = Math.hypot(gx, gz) || 1;
    return [gx / l, gz / l] as const;
  };
  // clear of every wreck's footprint (her keel line, a beam and a little either side)
  const clearOf = (x: number, z: number) => wrecks.every((w) => {
    const L = (ITEM_LOA[w.item] ?? 6) * w.scale, ax = Math.sin(w.h), az = Math.cos(w.h);
    const t = Math.max(-L / 2, Math.min(L / 2, (x - w.x) * ax + (z - w.z) * az));
    return Math.hypot(x - (w.x + ax * t), z - (w.z + az * t)) > L * 0.15 + 1.6;
  });
  const ok = (x: number, z: number) => clearOf(x, z) && dryFlat(env, x, z) && (env.inside?.(x, z) ?? true);
  const snap = (x: number, z: number, d: number): [number, number] => {
    for (let it = 0; it < 5; it++) { const e = env.coast(x, z) - d; const [ux, uz] = grad(x, z); x -= ux * e; z -= uz * e; }
    return [x, z];
  };
  /** Walk the contour from (x, z), 1 m a step, taking clear spots MEMORIAL_GAP apart, up to `want` of them. */
  const walk = (x: number, z: number, d: number, dir: number, want: number, reach: number) => {
    const got: Array<[number, number]> = [];
    let lx = x, lz = z, run = 0;
    for (let k = 0; k < reach && got.length < want; k++) {
      const [gx, gz] = grad(x, z);
      [x, z] = snap(x - gz * dir, z + gx * dir, d);
      run++;
      if (Math.hypot(x - lx, z - lz) >= MEMORIAL_GAP && ok(x, z)) { got.push([x, z]); lx = x; lz = z; }
    }
    return { got, run };
  };
  /** The tightest run of `W` consecutive spots along the line: [start, length]. */
  const tightest = (line: ReadonlyArray<[number, number]>, W: number): [number, number] => {
    if (line.length <= W) return [0, arcLen(line, 0, line.length - 1)];
    let bs = 0, bl = Infinity;
    for (let s0 = 0; s0 + W <= line.length; s0++) { const l = arcLen(line, s0, s0 + W - 1); if (l < bl) { bl = l; bs = s0; } }
    return [bs, bl];
  };
  const W = n + 1; // the posts and the bell
  let best: { line: Array<[number, number]>; start: number; score: number } | null = null;
  for (let d = -10; d >= -25; d -= 3) {
    // the contour point nearest the heart, then centres shifted along the shore
    let c0: [number, number] | null = null, bd = Infinity;
    for (let z = hz - 100; z <= hz + 100; z += 2) for (let x = hx - 100; x <= hx + 100; x += 2) {
      if (Math.abs(env.coast(x, z) - d) > 1.2) continue;
      const dd = Math.hypot(x - hx, z - hz);
      if (dd < bd) { bd = dd; c0 = [x, z]; }
    }
    if (!c0) continue;
    for (const shift of [0, -20, 20, -40, 40]) {
      let [cx, cz] = snap(c0[0], c0[1], d);
      const dir = Math.sign(shift);
      for (let k = 0; k < Math.abs(shift); k++) { const [gx, gz] = grad(cx, cz); [cx, cz] = snap(cx - gz * dir, cz + gx * dir, d); }
      const L = walk(cx, cz, d, 1, W + 1, 140), R = walk(cx, cz, d, -1, W + 1, 140);
      const line: Array<[number, number]> = [...L.got.reverse(), ...(ok(cx, cz) ? [[cx, cz] as [number, number]] : []), ...R.got];
      const [start, len] = tightest(line, W);
      const score = Math.min(W, line.length) * 100 - len * 0.6 + d * 0.8; // the most posts, the tightest arc, nearest the tide line
      if (!best || score > best.score) best = { line, start, score };
    }
  }
  if (!best || best.line.length < 3) return [];
  const { line, start } = best;
  const end = Math.min(line.length, start + W) - 1;
  const bi = start + Math.floor((end - start) / 2);
  const out: CovePiece[] = [];
  // the board (+z) turned to the viewer when there is one (the diorama's fixed yaw), else to the sea
  const face = (x: number, z: number) => { const [sx, sz] = env.toViewer ?? grad(x, z); return Math.atan2(sz, -sx); };
  out.push({ item: "wreck_cove_bell", x: line[bi][0], z: line[bi][1], h: face(line[bi][0], line[bi][1]), scale: 1.2, water: false, coin: null, board: false, lit: false, rank: -1 });
  // posts outward from the bell by rank, alternating sides while each side has spots
  const order: number[] = [];
  for (let k = 1; order.length < n && (bi - k >= start || bi + k <= end); k++) {
    if (bi - k >= start) order.push(bi - k);
    if (order.length < n && bi + k <= end) order.push(bi + k);
  }
  order.forEach((li, rank) => {
    const [x, z] = line[li];
    out.push({ item: "wreck_cove_epitaph", x, z, h: face(x, z) + (hash01(top[rank].id + "#m") - 0.5) * 0.16, scale: MEMORIAL_SCALE, water: false, coin: top[rank], board: true, lit: true, rank });
  });
  // pennants just past the arc's two ends (on the next spot along, else a step on from the last post)
  for (const [li, last, prev] of [[start - 1, start, start + 1], [end + 1, end, end - 1]] as const) {
    let p: [number, number] | null = line[li] ?? null;
    if (!p && line[last] && line[prev]) {
      const dx = line[last][0] - line[prev][0], dz = line[last][1] - line[prev][1], dl = Math.hypot(dx, dz) || 1;
      const q: [number, number] = [line[last][0] + (dx / dl) * MEMORIAL_GAP * 0.8, line[last][1] + (dz / dl) * MEMORIAL_GAP * 0.8];
      if (ok(q[0], q[1])) p = q;
    }
    if (p) out.push({ item: "wreck_cove_pennants", x: p[0], z: p[1], h: face(p[0], p[1]), scale: 1.15, water: false, coin: null, board: false, lit: false, rank: -1 });
  }
  return out;
}

function arcLen(pts: ReadonlyArray<[number, number]>, a: number, b: number): number {
  let s = 0;
  for (let i = a + 1; i <= b; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

function dryFlat(env: CoveEnv, x: number, z: number): boolean {
  const h = env.ground(x, z);
  if (h < 0.2 || h > 6) return false;
  for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) if (Math.abs(env.ground(x + dx, z + dz) - h) > 0.9) return false;
  return true;
}

// ------------------------------------------------------------------ nameboards

/**
 * The epitaph nameboards: one canvas atlas, a cell per dead coin (symbol, then name and the year she died),
 * dark ink, transparent ground (the board's own weathered cream shows through). Board aspect 1.1 : 0.34.
 */
export class EpitaphBoards {
  readonly texture: THREE.CanvasTexture;
  /** (cols, rows, 1/cols, 1/rows) */
  readonly grid: THREE.Vector4;
  private readonly slots = new Map<string, number>();
  private constructor(readonly canvas: HTMLCanvasElement, cols: number, rows: number) {
    this.grid = new THREE.Vector4(cols, rows, 1 / cols, 1 / rows);
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.NoColorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = 8;
    this.texture = t;
  }

  static CELL_W = 352;
  static CELL_H = 108;

  static build(coins: readonly CoveDead[]): EpitaphBoards {
    const stages = this.stages(coins);
    let step = stages.next();
    while (!step.done) step = stages.next();
    return step.value;
  }

  static *stages(coins: readonly CoveDead[]): Generator<void, EpitaphBoards> {
    const cols = 5, rows = Math.max(1, Math.ceil(coins.length / cols));
    const cv = document.createElement("canvas");
    cv.width = cols * EpitaphBoards.CELL_W; cv.height = rows * EpitaphBoards.CELL_H;
    const b = new EpitaphBoards(cv, cols, rows);
    const g = cv.getContext("2d")!;
    let complete = false;
    try {
      for (let i = 0; i < coins.length; i++) {
        const c = coins[i]; b.slots.set(c.id, i);
        drawBoard(g, (i % cols) * EpitaphBoards.CELL_W, Math.floor(i / cols) * EpitaphBoards.CELL_H, c);
        yield;
      }
      b.texture.needsUpdate = true; complete = true;
      return b;
    } finally { if (!complete) b.dispose(); }
  }

  slotOf(id: string): number { return this.slots.get(id) ?? -1; }
  dispose(): void { this.texture.dispose(); this.canvas.width = this.canvas.height = 0; }
}

function drawBoard(g: CanvasRenderingContext2D, x0: number, y0: number, c: CoveDead): void {
  const W = EpitaphBoards.CELL_W, H = EpitaphBoards.CELL_H, mx = W * 0.07;
  const sym = (c.symbol || c.name || c.id).toUpperCase();
  const year = /^\d{4}/.test(c.deathDate ?? "") ? c.deathDate.slice(0, 4) : "";
  g.save();
  g.fillStyle = "#000";
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  // the symbol, carved large
  let size = H * 0.5;
  g.font = `700 ${size}px Georgia, "Times New Roman", serif`;
  while (g.measureText(sym).width > W - mx * 2 && size > 18) { size -= 2; g.font = `700 ${size}px Georgia, "Times New Roman", serif`; }
  g.fillText(sym, x0 + W / 2, y0 + H * 0.56, W - mx * 2);
  // a rule, then the name and the year she went down
  g.fillRect(x0 + W * 0.3, y0 + H * 0.64, W * 0.4, Math.max(1.5, H * 0.018));
  const line = [c.name && c.name.toUpperCase() !== sym ? c.name : "", year ? `† ${year}` : ""].filter(Boolean).join("  ·  ");
  let s2 = H * 0.2;
  g.font = `italic 400 ${s2}px Georgia, "Times New Roman", serif`;
  while (g.measureText(line).width > W - mx * 2 && s2 > 11) { s2 -= 1; g.font = `italic 400 ${s2}px Georgia, "Times New Roman", serif`; }
  g.fillText(line, x0 + W / 2, y0 + H * 0.87, W - mx * 2);
  g.restore();
}

// ------------------------------------------------------------------ the 'cove' service

/** One placed piece that remembers a dead coin: its wreck, or its memorial post (world position, top height). */
export interface CoveMark {
  id: string;
  inst: number;
  item: string;
  x: number; y: number; z: number;
  /** Heading (the kit's +x along (sin h, cos h); its board faces h − π/2) and scale. */
  h: number; scale: number;
  /** Height of its highest point above `y` (m). */
  top: number;
  /** Its length on the ground (m). */
  len: number;
  memorial: boolean;
  /** Its highest point (world): where a gull stands on her (wrecks big enough to perch on). */
  perch: [number, number, number] | null;
  /** Its epitaph lantern's centre (world), when it carries a post. */
  lamp: [number, number, number] | null;
  /** Lit at dusk (a memorial post), and its nameboard slot (-1: none). */
  lit: boolean;
  board: number;
}

/**
 * 'cove' service: where each dead coin lies (for picking, tags and camera flights) and the focus the UI puts on
 * one (hover: a warm rim; selected: the rim and its lantern lit bright, day or night). `write` re-writes a
 * piece's per-instance data with the given highlight.
 */
export class CoveService {
  marks: CoveMark[] = [];
  private byId = new Map<string, CoveMark[]>();
  private hoverId: string | null = null;
  private selectedId: string | null = null;
  /** `glow`: the selected coin's lantern (its memorial post's, else its own post's), or null when none is selected. */
  constructor(private readonly write: (m: CoveMark, hi: number) => void, private readonly glow?: (lamp: [number, number, number] | null) => void) {}

  set(marks: CoveMark[]): void {
    this.marks = marks;
    this.byId = new Map();
    for (const m of marks) { const a = this.byId.get(m.id); if (a) a.push(m); else this.byId.set(m.id, [m]); }
    this.apply(new Set([this.hoverId, this.selectedId]));
    this.relight();
  }

  /** The wreck itself when it lies here (else its memorial post). */
  mark(id: string): CoveMark | null {
    const a = this.byId.get(id);
    return a ? a.find((m) => !m.memorial) ?? a[0] : null;
  }
  /** The selected coin's wreck (else its post), or null. */
  selectedMark(): CoveMark | null { return this.selectedId ? this.mark(this.selectedId) : null; }
  /** Every piece for a coin (wreck and memorial post). */
  marksOf(id: string): readonly CoveMark[] { return this.byId.get(id) ?? []; }

  focus(hover: string | null, selected: string | null): void {
    if (hover === this.hoverId && selected === this.selectedId) return;
    const touched = new Set([this.hoverId, this.selectedId, hover, selected]);
    const reglow = selected !== this.selectedId;
    this.hoverId = hover; this.selectedId = selected;
    this.apply(touched);
    if (reglow) this.relight();
  }

  private relight(): void {
    const ms = this.selectedId ? this.byId.get(this.selectedId) ?? [] : [];
    this.glow?.((ms.find((m) => m.memorial && m.lamp) ?? ms.find((m) => m.lamp))?.lamp ?? null);
  }

  private apply(ids: Set<string | null>): void {
    for (const id of ids) {
      if (!id) continue;
      const hi = id === this.selectedId ? 1 : id === this.hoverId ? 0.5 : 0;
      for (const m of this.byId.get(id) ?? []) this.write(m, hi);
    }
  }
}

// ------------------------------------------------------------------ the fresh wreath

/** A death this recent (days) still has a fresh wreath laid at its post. */
export const WREATH_DAYS = 90;

/** The newest death when it is within WREATH_DAYS of `now` (data: deathDate; a month-only date counts from its last day). */
export function freshDeath<T extends { deathDate: string }>(dead: readonly T[], now: number, days = WREATH_DAYS): T | null {
  let best: T | null = null;
  for (const d of dead) if (!best || d.deathDate > best.deathDate) best = d;
  if (!best) return null;
  const age = daysSinceDeath(best.deathDate, now);
  return age != null && age >= -31 && age <= days ? best : null;
}

/** P0-06: the wreath's Bengara ribbon (bow, tails), through the One Scarlet firewall (raw S 0.443 / 0.447 > 0.44). */
export const WREATH_RIBBON = { bow: scarletSafe("#8c4a36"), tails: scarletSafe("#6e392a") } as const;

/**
 * A laurel wreath (evergreen ring, a red ribbon bow and its tails), 1 m across, standing in the xy plane facing +z;
 * vertex colours, one mesh. Made only while a death is fresh.
 */
export function buildWreath(): THREE.Mesh {
  const parts: THREE.BufferGeometry[] = [];
  const paint = (g: THREE.BufferGeometry, hex: string, jitter = 0) => {
    const c = new THREE.Color(hex), n = g.attributes.position.count, col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const k = 1 + (jitter ? (hash01(`w${i}`) - 0.5) * jitter : 0);
      col[i * 3] = c.r * k; col[i * 3 + 1] = c.g * k; col[i * 3 + 2] = c.b * k;
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    return g.index ? g.toNonIndexed() : g;
  };
  // the ring: a fat torus of leaves (faceted, two greens)
  parts.push(paint(new THREE.TorusGeometry(0.4, 0.12, 5, 18), "#2f5a2a", 0.5));
  // leaf tufts round it
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    const g = new THREE.IcosahedronGeometry(0.1, 0);
    g.translate(Math.cos(a) * 0.4, Math.sin(a) * 0.4, 0.06);
    parts.push(paint(g, k % 3 ? "#3f7434" : "#5d8a3c", 0.3));
  }
  // the bow at the foot and two ribbon tails
  const bow = new THREE.SphereGeometry(0.1, 6, 4); bow.scale(1.6, 0.9, 0.7); bow.translate(0, -0.42, 0.1);
  parts.push(paint(bow, WREATH_RIBBON.bow));   // P0-06: Bengara ribbon, never the alarm scarlet
  for (const sx of [-1, 1]) {
    const t = new THREE.BoxGeometry(0.06, 0.34, 0.02); t.rotateZ(sx * 0.32); t.translate(sx * 0.07, -0.6, 0.11);
    parts.push(paint(t, WREATH_RIBBON.tails));
  }
  const geo = mergeGeometries(parts.map((p) => { p.deleteAttribute("uv"); return p; }))!;
  for (const p of parts) p.dispose();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, flatShading: true }));
  mesh.name = "cove-wreath";
  mesh.castShadow = true;
  return mesh;
}

const TOPS = new WeakMap<THREE.BufferGeometry, THREE.Vector3>();
/** A geometry's highest vertex (item frame), cached: a hulk's masthead, a capsized hull's keel. */
export function topVertex(g: THREE.BufferGeometry): THREE.Vector3 {
  let t = TOPS.get(g);
  if (!t) {
    const p = g.attributes.position;
    t = new THREE.Vector3(0, -Infinity, 0);
    for (let i = 0; i < p.count; i++) if (p.getY(i) > t.y) t.set(p.getX(i), p.getY(i), p.getZ(i));
    TOPS.set(g, t);
  }
  return t;
}
/** Wrecks a gull may stand on (big enough, and with a high point that is hull or spar, not rag). */
export const PERCH_ITEMS = new Set(["wreck_great_hulk", "wreck_capsized", "wreck_stern_section", "wreck_burned", "wreck_merchant_sunk", "wreck_mast_stump"]);

// ------------------------------------------------------------------ tōrō-nagashi: the anniversary lanterns

/**
 * TŌRŌ-NAGASHI (Phase 4): on the anniversary of a dead coin's death (data: its FULL `deathDate`, model/anniversary.ts,
 * the same rule as the Wreck Cove panel's "anniversary today" and the cove's bell), square cedar-and-washi paper
 * lanterns are set adrift on the cove's calm water, TORO_PER_COIN for each coin remembered today (at most TORO_MAX).
 * No anniversary today: no lanterns, and the draw costs nothing (count 0, hidden). Their glow is a decorative lantern's
 * on the night luminance ladder (Law 4): never above TORO_GLOW. Dev builds take `?toro=1` to preview TORO_PREVIEW
 * lanterns on the real GPU without faking a death date.
 */
export const TORO_GLOW = 0.25;
export const TORO_PER_COIN = 3, TORO_MAX = 24, TORO_PREVIEW = 9;
/** Drawn a little larger than life (≈ 0.9 m square) so a lantern reads at cove zoom. */
const TORO_SCALE = 1.8;
/** Drift speed (m/s) along the cove's current; a lantern is set adrift and fades out over one crossing. */
const TORO_DRIFT = 0.35;
/** Washi paper (kinari) and cedar: never the alarm scarlet. */
export const TORO_PIGMENTS = { washi: "#f2e8cf", cedar: "#564133", glow: "#ffe7ab" } as const;

/** True when today (the visitor's calendar) is the anniversary of a full death date from an earlier year. */
export function isWreckAnniversary(dateStr: string | null | undefined, now: Date): boolean {
  return anniversaryToday(dateStr, now);
}

/** How many lanterns drift today: TORO_PER_COIN per coin whose anniversary it is (capped); `preview` forces some. */
export function toroCount(dead: ReadonlyArray<{ deathDate: string }>, now: Date, preview = false): number {
  let n = 0;
  for (const d of dead) if (isWreckAnniversary(d.deathDate, now)) n++;
  return Math.min(TORO_MAX, Math.max(n * TORO_PER_COIN, preview ? TORO_PREVIEW : 0));
}

/** Where the lanterns drift: the cove's calm water (centre, half-extents across and along its current), the sea level. */
export interface ToroSite {
  x: number; z: number; rx: number; rz: number; y: number;
  /** open water here (no strand, no hulk): false pushes a lantern clear */
  clear?: ((x: number, z: number) => boolean) | undefined;
}

/** The drift site from the cove's zone polygon: its middle half, the current running north (−z) across it. */
export function toroSiteFrom(poly: ReadonlyArray<readonly [number, number]>, y = 0): ToroSite | null {
  if (poly.length < 3) return null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, rx: (x1 - x0) * 0.25, rz: (z1 - z0) * 0.3, y };
}

/** Lantern i's drift (x, z, fade 0..1, yaw) at clock t (s): lanes across the site, each set adrift in its turn. */
export function toroAt(site: ToroSite, i: number, n: number, t: number): [number, number, number, number] {
  const lane = n > 1 ? (i / (n - 1)) * 2 - 1 : 0, len = 2 * site.rz;
  const j = hash01(`toro${i}`), wob = 0.18 * Math.sin(0.05 * t + 6.28 * j);
  const s = ((j * len + TORO_DRIFT * t) % len + len) % len, u = s / len;
  const x = site.x + site.rx * (0.92 * lane + wob * 0.3), z = site.z + site.rz - s;
  // set on the water at the current's head, gone at its tail
  const fade = Math.min(1, u / 0.08, (1 - u) / 0.12);
  return [x, z, Math.max(0, fade), 0.6 * Math.sin(0.03 * t + 9 * j) + j * 6.28];
}

const TORO_VERTEX = /* glsl */ `
attribute float aPart;
varying float vToroPaper;
`;

/** The lanterns: one instanced draw (hidden, count 0, when no anniversary holds today). */
export class ToroNagashi {
  readonly mesh: THREE.InstancedMesh;
  readonly uniforms = { uToroGlow: { value: 0 }, uToroGold: { value: new THREE.Color(TORO_PIGMENTS.glow) } };
  private n = 0;
  private t = 0;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  constructor(readonly site: ToroSite, material?: (hooks: { vertexHead: string; vertexPose: string; fragmentHead: string; emissive: string; uniforms: Record<string, THREE.IUniform> }) => THREE.Material) {
    const geo = toroGeometry();
    const hooks = {
      vertexHead: TORO_VERTEX, vertexPose: "vToroPaper = aPart;",
      fragmentHead: "varying float vToroPaper;\nuniform float uToroGlow;\nuniform vec3 uToroGold;",
      // the washi walls glow warm at night, capped at the decorative lanterns' rung (Law 4)
      emissive: `totalEmissiveRadiance += uToroGold * min(uToroGlow, ${TORO_GLOW.toFixed(2)}) * step(0.5, vToroPaper);`,
      uniforms: this.uniforms,
    };
    const mat = material?.(hooks) ?? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
    this.mesh = new THREE.InstancedMesh(geo, mat, TORO_MAX);
    this.mesh.name = "cove-toro-nagashi";
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  /** How many drift (0 hides the draw). */
  setCount(n: number): void {
    this.n = Math.max(0, Math.min(TORO_MAX, Math.floor(n)));
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
  }
  get count(): number { return this.n; }

  /**
   * @param moving false under reduced motion: the lanterns hold where they float
   * @param night 0 day … 1 night: the washi glows (≤ TORO_GLOW) from dusk
   * @param sea the water's height (x, z), when the ocean is known
   * @param keepOff hulks and posts to keep clear of (x, z, radius)
   */
  update(dt: number, moving: boolean, night: number, sea?: (x: number, z: number) => number, keepOff: ReadonlyArray<readonly [number, number, number]> = []): void {
    this.uniforms.uToroGlow.value = TORO_GLOW * THREE.MathUtils.smoothstep(night, 0.15, 0.7);
    if (!this.n) return;
    if (moving) this.t += dt;
    for (let i = 0; i < this.n; i++) {
      const at = toroAt(this.site, i, this.n, this.t);
      const yaw = at[3];
      let [x, z, fade] = at;
      for (const [kx, kz, kr] of keepOff) {
        const dx = x - kx, dz = z - kz, d = Math.hypot(dx, dz), r = kr + 1.2;
        if (d < r && d > 1e-3) { x = kx + dx / d * r; z = kz + dz / d * r; }
      }
      if (this.site.clear && !this.site.clear(x, z)) fade = 0;
      const bob = moving ? 0.03 * Math.sin(this.t * 1.3 + i * 1.7) : 0;
      this.p.set(x, (sea?.(x, z) ?? this.site.y) + bob, z);
      this.q.setFromAxisAngle(this.up, yaw);
      this.s.setScalar(TORO_SCALE * fade + 1e-4);
      this.mesh.setMatrixAt(i, this.m4.compose(this.p, this.q, this.s));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/** A square floating lantern: a cedar float, four washi walls on cedar corner posts, a cedar top rim (0.5 m). */
function toroGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], part: number[] = [];
  const cedar = new THREE.Color(TORO_PIGMENTS.cedar), washi = new THREE.Color(TORO_PIGMENTS.washi);
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: THREE.Color, k: number) => {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).toNonIndexed();
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); col.push(c.r, c.g, c.b); part.push(k);
    }
    g.dispose();
  };
  const h = 0.25, w = 0.22;
  box(-h, 0, -h, h, 0.06, h, cedar, 0);                        // the float
  box(-w, 0.06, -w, w, 0.44, w, washi, 1);                     // the washi walls (glowing)
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) box(sx * w - 0.025, 0.06, sz * w - 0.025, sx * w + 0.025, 0.47, sz * w + 0.025, cedar, 0);
  box(-w - 0.03, 0.44, -w - 0.03, w + 0.03, 0.48, w + 0.03, cedar, 0); // the top rim
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("aPart", new THREE.Float32BufferAttribute(part, 1));
  return g;
}
