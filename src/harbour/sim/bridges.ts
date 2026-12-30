/**
 * v3 bridges and conflict zones for the sim: air-draft clearance under navigable spans, the bridge deck
 * footprints a hull may only pass beneath through a span that clears her, and the lane conflict zones
 * the planner reserves atomically (bridges.ts never rasterises a span: spans are overhead).
 *
 * Air draft is MEASURED, not nominal: each kit hull's masthead (public/harbour/kit/manifest.json,
 * copied into hull-air-drafts.json and pinned to the manifest by tests) scaled to the size the fleet
 * draws it at, never less than the layout's class default (deckY + mastAboveDeck). A Titan such as USDT
 * (32 × 7.8 m) stands ~31 m above the waterline, far above the 22 m flagship class default.
 *
 * Required clearance under a span = seaLevel + air draft (deck height + measured mast) + MAX_SWELL_M
 * + heel margin (the deck edge lifting at MAX_HEEL_RAD) + AIR_DRAFT_SAFETY_M, against the conservative
 * minimum of the span's underside across the whole corridor the hull (and her heeling masthead) can
 * occupy where she crosses.
 */
import airDrafts from "./hull-air-drafts.json";
import hulls from "./hull-footprints.json";
import { indexVariants, pickVariant } from "../fleet/variants";
import type { BridgeSpanV3, BridgeV3, HarbourLayout, HullClass, Vec2 } from "../layout/types";
import { hypot } from "./math";

export const MAX_SWELL_M = 2.0;
export const AIR_DRAFT_SAFETY_M = 2.0;
/** The most a hull heels in the sim (under way 0.05 + 0.1 × wind; adrift ~0.15). */
export const MAX_HEEL_RAD = 0.15;
/** Lateral wander of a hull off her path under a span (separation is reserved away; lane offsets fade to 0 there). */
export const LATERAL_DRIFT_M = 1.5;

/** LaneEdgeV3.profileMask bits: one per hull class (CLASS_ORDER), then Titans. Missing mask = every profile. */
export const PROFILE_CLASS_BITS: Readonly<Record<HullClass, number>> = { flagship: 1, large: 2, medium: 4, small: 8, boat: 16, skiff: 32 };
export const PROFILE_TITAN = 64;
export const PROFILE_ALL = 127;

export interface HullProfile {
  loa: number;
  beam: number;
  /** Highest point at rest above the waterline (m): deck height + measured mast. */
  airDraft: number;
  /** profileMask bit(s) this hull answers to. */
  bit: number;
  titan: boolean;
}

interface MeasuredHull { id: string; class: string; loa_m: number; beam_m: number; freeboard_m: number; masthead_m: number }
const MEASURED = airDrafts as MeasuredHull[];
const TITANS = MEASURED.filter((h) => h.id.startsWith("titan_"));
const ORDINARY = MEASURED.filter((h) => !h.id.startsWith("titan_"));

/** The kit hull's measured masthead above the waterline (m) at its authored size, or null. */
export function measuredMasthead(id: string): number | null {
  return MEASURED.find((h) => h.id === id)?.masthead_m ?? null;
}

export interface ProfileSource {
  loa: Record<HullClass, number>;
  /** Deck height (layout.deckY). */
  deckY: number;
  /** Nominal mast above deck per class (layout.hull.mastAboveDeck). */
  mast: Record<HullClass, number>;
}

const CLASSES: readonly HullClass[] = ["flagship", "large", "medium", "small", "boat", "skiff"];

/**
 * Every ordinary rig the fleet can draw for a class. A family without a hull of that class flies its nearest one
 * scaled up or down (fleet/variants pickVariant), so the class's own hulls are not always the tallest: the 10 m sprit
 * drawn as a 26 m flagship stands 28.6 m, the flagship's own rig 24.9 m.
 */
const DRAWN = (() => {
  const index = indexVariants(hulls), byId = new Map(hulls.map((h) => [h.id, h])), measured = new Map(MEASURED.map((h) => [h.id, h]));
  return Object.fromEntries(CLASSES.map((cls) => [cls, ["usd", "eur", "gold", "fiat", "other"].flatMap((family) => {
    // (the whole bucket pickVariant falls back to: a coin picks one of it by its id)
    const h = byId.get(pickVariant(index, family, cls) ?? "");
    return ((h && index[h.family]?.[h.class as HullClass]) ?? []).flatMap((id) => measured.get(id) ?? []);
  })])) as Record<HullClass, MeasuredHull[]>;
})();

function classFor(L: ProfileSource, loa: number): HullClass {
  for (const c of CLASSES) if (Math.abs(L.loa[c] - loa) < 1e-6) return c;
  // the smallest class at least this long (a scaled hull), else the biggest
  let best: HullClass = "flagship";
  for (const c of CLASSES) if (L.loa[c] >= loa - 1e-6 && L.loa[c] <= L.loa[best]) best = c;
  return best;
}

/**
 * A hull's air-draft profile from its drawn size (the sim's plan legs carry loa/beam, never the rig):
 * a Titan is matched by its exact authored size; an ordinary hull by its scaled beam (footprint.ts), taking
 * the tallest rig of that beam her class can be drawn with; a beam no rig has takes the tallest of the class's own hulls.
 */
export function hullProfile(L: ProfileSource, loa: number, beam: number, cls?: HullClass): HullProfile {
  const titan = TITANS.find((h) => Math.abs(h.loa_m - loa) < 1e-6 && Math.abs(h.beam_m - beam) < 1e-6);
  const c = (titan?.class as HullClass | undefined) ?? cls ?? classFor(L, loa);
  const nominal = L.deckY + (L.mast[c] ?? loa * 0.85) * (loa / (L.loa[c] || loa));
  if (titan) return { loa, beam, airDraft: Math.max(nominal, titan.masthead_m), bit: PROFILE_TITAN, titan: true };
  const drawn = DRAWN[c].filter((h) => Math.abs(h.beam_m * (loa / h.loa_m) - beam) < 1e-6);
  let measured = 0;
  for (const h of drawn.length ? drawn : ORDINARY.filter((o) => o.class === c)) measured = Math.max(measured, h.masthead_m * (loa / h.loa_m));
  return { loa, beam, airDraft: Math.max(nominal, measured), bit: PROFILE_CLASS_BITS[c] ?? PROFILE_ALL, titan: false };
}

/** The profile of every ordinary hull the fleet can draw for a class, at the class's length. */
export function drawnProfiles(L: ProfileSource, cls: HullClass): Array<{ id: string; profile: HullProfile }> {
  return DRAWN[cls].map((h) => ({ id: h.id, profile: hullProfile(L, L.loa[cls], h.beam_m * (L.loa[cls] / h.loa_m), cls) }));
}

/** Vertical lift of the deck edge at the most heel (m). */
export const heelMargin = (beam: number): number => (beam / 2) * Math.sin(MAX_HEEL_RAD);

/** Least underside (world Y) a span must keep above this hull wherever she is beneath it. */
export function requiredClearance(hull: HullProfile, seaLevel = 0): number {
  return seaLevel + hull.airDraft + MAX_SWELL_M + heelMargin(hull.beam) + AIR_DRAFT_SAFETY_M;
}

/** Half-width (m, along the bridge axis) of the corridor her hull and heeling masthead sweep, crossing square on. */
export function corridorHalf(hull: HullProfile): number {
  return hull.beam / 2 + hull.airDraft * Math.sin(MAX_HEEL_RAD) + LATERAL_DRIFT_M;
}

const PROFILES = new WeakMap<BridgeSpanV3, Vec2[]>();
function profileOf(span: BridgeSpanV3): Vec2[] {
  let p = PROFILES.get(span);
  if (!p) {
    p = (span.underside ?? []).filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1])).map((q) => [q[0], q[1]] as Vec2).sort((a, b) => a[0] - b[0]);
    PROFILES.set(span, p);
  }
  return p;
}

/** The span's underside (world Y) at distance m along the bridge, -Infinity off its profile (solid there). */
export function undersideAt(span: BridgeSpanV3, m: number): number {
  const p = profileOf(span);
  if (!p.length || m < p[0][0] || m > p[p.length - 1][0] || m < span.startM || m > span.endM) return -Infinity;
  for (let i = 1; i < p.length; i++) {
    if (m <= p[i][0]) {
      const a = p[i - 1], b = p[i], f = b[0] > a[0] ? (m - a[0]) / (b[0] - a[0]) : 0;
      return a[1] + (b[1] - a[1]) * f;
    }
  }
  return p[p.length - 1][1];
}

/** Conservative least underside over [m0, m1] (every profile knot inside plus both ends); -Infinity past the span. */
export function undersideMin(span: BridgeSpanV3, m0: number, m1: number): number {
  if (m1 < m0) [m0, m1] = [m1, m0];
  let v = Math.min(undersideAt(span, m0), undersideAt(span, m1));
  if (v === -Infinity) return v;
  for (const q of profileOf(span)) if (q[0] > m0 && q[0] < m1) v = Math.min(v, q[1]);
  return v;
}

export interface SpanClearance {
  spanId: string;
  /** Where along the bridge she crosses (m from end a). */
  crossM: number;
  /** Least underside over her corridor (world Y). */
  underside: number;
  /** What she needs (world Y). */
  required: number;
  margin: number;
  ok: boolean;
}

/**
 * Air-draft verdict for a hull under one span: the least underside across her corridor (centred where
 * she crosses, else on the span's centre) against her measured requirement.
 */
export function bridgeClearanceAt(bridge: BridgeV3, span: BridgeSpanV3, hull: HullProfile, opts: { crossM?: number | undefined; halfWidthM?: number | undefined; seaLevel?: number | undefined } = {}): SpanClearance {
  void bridge;
  const crossM = opts.crossM ?? (span.startM + span.endM) / 2;
  const half = opts.halfWidthM ?? corridorHalf(hull);
  const underside = undersideMin(span, crossM - half, crossM + half);
  const required = requiredClearance(hull, opts.seaLevel ?? 0);
  return { spanId: span.id, crossM, underside, required, margin: underside - required, ok: underside >= required };
}

/** The span over distance m along the bridge, or null (an abutment, a pier or the causeway). */
export function spanAt(bridge: BridgeV3, m: number): BridgeSpanV3 | null {
  for (const s of bridge.spans ?? []) if (m >= s.startM && m <= s.endM) return s;
  return null;
}

// ------------------------------------------------------------------ deck footprints

export interface BridgeGeom {
  bridge: BridgeV3;
  ax: number; az: number;
  /** Unit axis a → b and its length. */
  ux: number; uz: number; len: number;
  /** Half deck width. */
  hw: number;
}

export function bridgeGeoms(layout: Pick<HarbourLayout, "bridges">): BridgeGeom[] {
  const out: BridgeGeom[] = [];
  for (const b of layout.bridges ?? []) {
    if (!b?.a || !b?.b) continue;
    const dx = b.b[0] - b.a[0], dz = b.b[1] - b.a[1], len = hypot(dx, dz);
    if (!(len > 0)) continue;
    out.push({ bridge: b, ax: b.a[0], az: b.a[1], ux: dx / len, uz: dz / len, len, hw: Math.max(0.5, (b.width ?? 6) / 2) });
  }
  return out;
}

/** The deck footprint (a → b, ± half width ± pad) as a polygon (keep-off zones). */
export function deckPolygon(g: BridgeGeom, pad = 0): Vec2[] {
  const nx = -g.uz, nz = g.ux, h = g.hw + pad, e = pad;
  const a: Vec2 = [g.ax - g.ux * e, g.az - g.uz * e], b: Vec2 = [g.ax + g.ux * (g.len + e), g.az + g.uz * (g.len + e)];
  return [[a[0] + nx * h, a[1] + nz * h], [b[0] + nx * h, b[1] + nz * h], [b[0] - nx * h, b[1] - nz * h], [a[0] - nx * h, a[1] - nz * h]];
}

/** Where a segment p→q crosses the bridge axis: distance along it (m), or NaN. */
export function axisCrossing(g: BridgeGeom, px: number, pz: number, qx: number, qz: number): number {
  const nx = -g.uz, nz = g.ux;
  const sp = (px - g.ax) * nx + (pz - g.az) * nz, sq = (qx - g.ax) * nx + (qz - g.az) * nz;
  if ((sp > 0) === (sq > 0) || sp === sq) return NaN;
  const t = sp / (sp - sq), x = px + (qx - px) * t, z = pz + (qz - pz) * t;
  const m = (x - g.ax) * g.ux + (z - g.az) * g.uz;
  return m >= 0 && m <= g.len ? m : NaN;
}

export interface BridgePassage { bridge: string; span: string | null; m: number; margin: number }
export interface BridgeCheck { ok: boolean; passages: BridgePassage[] }

/**
 * Every pose along a sampled path (x, z interleaved; headings optional) whose hull reaches under a
 * bridge deck must be beneath a span that clears her measured air draft across her whole corridor
 * there; anywhere else under a deck (an abutment, the causeway) is a strike.
 */
export function pathUnderBridges(geoms: readonly BridgeGeom[], pts: ArrayLike<number>, n: number, hull: HullProfile, seaLevel = 0, hdg?: ArrayLike<number>): BridgeCheck {
  const passages: BridgePassage[] = [];
  let ok = true;
  const required = requiredClearance(hull, seaLevel), sway = hull.airDraft * Math.sin(MAX_HEEL_RAD) + LATERAL_DRIFT_M;
  for (const g of geoms) {
    const nx = -g.uz, nz = g.ux;
    let last: BridgePassage | null = null;
    for (let i = 0; i < n; i++) {
      const x = pts[i * 2], z = pts[i * 2 + 1];
      const lat = (x - g.ax) * nx + (z - g.az) * nz;
      if (Math.abs(lat) > g.hw + hull.loa / 2 + hull.beam / 2 + 1) { last = null; continue; }
      const m = (x - g.ax) * g.ux + (z - g.az) * g.uz;
      if (m < -hull.loa || m > g.len + hull.loa) { last = null; continue; }
      let h: number;
      if (hdg) h = hdg[i];
      else { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1); h = Math.atan2(pts[b * 2] - pts[a * 2], pts[b * 2 + 1] - pts[a * 2 + 1]); }
      const fx = Math.sin(h), fz = Math.cos(h);
      const along = Math.abs(fx * g.ux + fz * g.uz), across = Math.abs(fx * nx + fz * nz);
      // her outline's reach across the deck's width, and along its length (both ways)
      const reachN = (hull.loa / 2) * across + (hull.beam / 2) * along;
      if (Math.abs(lat) > g.hw + reachN) { last = null; continue; }
      const reachU = (hull.loa / 2) * along + (hull.beam / 2) * across + sway;
      const span = spanAt(g.bridge, m);
      const under = span ? undersideMin(span, m - reachU, m + reachU) : -Infinity;
      const margin = under - required;
      if (margin < 0) ok = false;
      if (!last || last.span !== (span?.id ?? null)) {
        last = { bridge: g.bridge.id, span: span?.id ?? null, m, margin };
        passages.push(last);
      } else if (margin < last.margin) { last.margin = margin; last.m = m; }
    }
  }
  return { ok, passages };
}

/** True when a polyline (x, z pairs) comes under any bridge deck at all. */
export function polylineUnderBridges(geoms: readonly BridgeGeom[], pts: readonly Vec2[], reach = 0): boolean {
  for (const g of geoms) {
    const nx = -g.uz, nz = g.ux;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[Math.min(pts.length - 1, i + 1)];
      const len = hypot(q[0] - p[0], q[1] - p[1]), k = Math.max(1, Math.ceil(len / 2));
      for (let s = 0; s <= k; s++) {
        const x = p[0] + ((q[0] - p[0]) * s) / k, z = p[1] + ((q[1] - p[1]) * s) / k;
        const lat = (x - g.ax) * nx + (z - g.az) * nz, m = (x - g.ax) * g.ux + (z - g.az) * g.uz;
        if (Math.abs(lat) <= g.hw + reach && m >= -reach && m <= g.len + reach) return true;
      }
    }
  }
  return false;
}

// ------------------------------------------------------------------ conflict zones

/** A conflict zone: the union of lane capsules (ax, az, bx, bz, half-width) sharing one conflict id. */
export interface ConflictZone {
  id: string;
  segs: Float64Array;
  minX: number; minZ: number; maxX: number; maxZ: number;
}

export function makeZone(id: string, caps: ReadonlyArray<[number, number, number, number, number]>): ConflictZone {
  const segs = new Float64Array(caps.length * 5);
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  caps.forEach((c, k) => {
    segs.set(c, k * 5);
    minX = Math.min(minX, c[0] - c[4], c[2] - c[4]); maxX = Math.max(maxX, c[0] + c[4], c[2] + c[4]);
    minZ = Math.min(minZ, c[1] - c[4], c[3] - c[4]); maxZ = Math.max(maxZ, c[1] + c[4], c[3] + c[4]);
  });
  return { id, segs, minX, minZ, maxX, maxZ };
}

/** True when (x, z), widened by `pad` metres (her half-length), lies in the zone. */
export function inZone(zn: ConflictZone, x: number, z: number, pad = 0): boolean {
  if (x < zn.minX - pad || x > zn.maxX + pad || z < zn.minZ - pad || z > zn.maxZ + pad) return false;
  const s = zn.segs;
  for (let o = 0; o < s.length; o += 5) {
    const ax = s[o], az = s[o + 1], dx = s[o + 2] - ax, dz = s[o + 3] - az, l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    const ex = x - ax - dx * t, ez = z - az - dz * t, r = s[o + 4] + pad;
    if (ex * ex + ez * ez <= r * r) return true;
  }
  return false;
}

/** Sample-index ranges [i0, i1] (first in to last out) a sampled path spends in each zone it enters. */
export function pathZoneRanges(zones: readonly ConflictZone[], pts: ArrayLike<number>, n: number, pad = 0): Array<{ zone: number; i0: number; i1: number }> {
  const out: Array<{ zone: number; i0: number; i1: number }> = [];
  for (let k = 0; k < zones.length; k++) {
    const zn = zones[k];
    const minX = zn.minX - pad, maxX = zn.maxX + pad, minZ = zn.minZ - pad, maxZ = zn.maxZ + pad;
    let i0 = -1, i1 = -1;
    for (let i = 0; i < n; i++) {
      const x = pts[i * 2], z = pts[i * 2 + 1];
      if (x >= minX && x <= maxX && z >= minZ && z <= maxZ && inZone(zn, x, z, pad)) { if (i0 < 0) i0 = i; i1 = i; }
    }
    if (i0 >= 0) out.push({ zone: k, i0, i1 });
  }
  return out;
}

/** True when a polyline enters any of the zones. */
export function polylineInZones(zones: readonly ConflictZone[], pts: readonly Vec2[], pad = 0): boolean {
  for (const zn of zones) for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[Math.min(pts.length - 1, i + 1)];
    const len = hypot(q[0] - p[0], q[1] - p[1]), k = Math.max(1, Math.ceil(len / 2));
    for (let s = 0; s <= k; s++) if (inZone(zn, p[0] + ((q[0] - p[0]) * s) / k, p[1] + ((q[1] - p[1]) * s) / k, pad)) return true;
  }
  return false;
}
