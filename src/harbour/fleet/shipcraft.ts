import type { Boat, BoatState } from "../model/types";
import { YARD_BRACE_MAX } from "./fleet-motion-glsl";
import { wrapAngle } from "./variants";

/**
 * P2-A SHIPCRAFT: the pure laws behind the fleet's seamanship cues (fleet-system.ts writes them into uFleetData texel
 * 3, its flags and its ring). Every cue names its reading and its freshness, and holds 1:1 to it (signal separation):
 *
 * - REEFED CANVAS (reefTarget) = DEWS Alert / Warning / Danger, only while `stablecoins` and `stress` are current. A
 *   hull under stress shortens sail; a stale or absent reading never reefs (and never fakes calm with full canvas:
 *   the canvas is simply her own, as with no reading at all).
 * - PLIMSOLL DRAFT (plimsollDraft) = 7 d supply momentum (supply vs supplyPrevWeek), only while `stablecoins` is
 *   current and both amounts are finite and positive: expanding sits deeper, contracting rides lighter, ±PLIMSOLL_DRAFT_M.
 * - YARDS BRACED (yardBrace) and the gust cascade: decorative seamanship from the weather's wind; no reading.
 * - DISTRESS ENSIGN (distressFlying): an observed active depeg (current peg sources), adrift to the Shoals, or aground.
 * - COURTESY PENNANT (courtesyFlying): under way on her chain circuit to a pier, with the fleet reading current.
 * - SILENT CORTÈGE / HOMECOMING (cortegeDip): sim events (EV_TOW, rejoin from the Shoals), geometry only.
 */
type Truth = Partial<Record<string, { state: string }>> | null | undefined;
const current = (truth: Truth, key: string): boolean => truth?.[key]?.state === "current";
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** How far each DEWS band reefs her canvas (0 none … 1 deep reef; fleet-motion-glsl REEF_FURL is the deepest drop). */
export const REEF_BY_BAND: Readonly<Record<string, number>> = { ALERT: 0.5, WARNING: 0.75, DANGER: 1 };
/** Reefed canvas: her DEWS band's reef while the fleet and stress readings are current; else 0 (no claim). */
export function reefTarget(src: Pick<Boat, "dews"> | undefined, truth: Truth): number {
  if (!src || !current(truth, "stablecoins") || !current(truth, "stress")) return 0;
  return REEF_BY_BAND[src.dews ?? ""] ?? 0;
}

/**
 * Wind-braced square yards (decorative): the brace (rad, 0 … YARD_BRACE_MAX) for a hull heading `heading` (rad, the
 * sim's convention: forward (sin h, cos h)) at velocity (vx, vz) m/s in the weather's wind from `windFrom` (rad) at
 * strength windK (0..1, ≈ 3 … 10 m/s true): square before the apparent wind, sharp up close-hauled. Its side follows
 * the sail's own tack mirroring (pose.ts flips node-1 parts with the boom), so the weather yardarm always goes forward.
 */
export function yardBrace(heading: number, windFrom: number, windK: number, vx: number, vz: number, sail: number): number {
  if (!(sail > 0.05)) return 0;
  const w = 3 + 7 * Math.min(1, Math.max(0, windK));
  // apparent wind = true wind − her own way; "from" points into it
  const from = Math.atan2(w * Math.sin(windFrom) + vx, w * Math.cos(windFrom) + vz);
  const rel = Math.abs(wrapAngle(from - heading)); // 0 head to wind … π dead before it
  return YARD_BRACE_MAX * (1 - smooth(1.0, 2.9, rel)) * Math.min(1, sail);
}

/** The deepest Plimsoll offset (m) either way, reached at ±PLIMSOLL_FULL week-on-week supply change. */
export const PLIMSOLL_DRAFT_M = 0.18;
export const PLIMSOLL_FULL = 0.1;
/**
 * Plimsoll waterline draft for 7 d supply momentum: the hull's y offset (m; negative = deeper). Expanding supply
 * loads her down, contracting lightens her; 0 without a current fleet reading or a finite, positive week-ago amount.
 */
export function plimsollDraft(src: Pick<Boat, "supply" | "supplyPrevWeek"> | undefined, truth: Truth): number {
  if (!src || !current(truth, "stablecoins")) return 0;
  const now = src.supply, prev = src.supplyPrevWeek;
  if (now == null || prev == null || !Number.isFinite(now) || !Number.isFinite(prev) || now <= 0 || prev <= 0) return 0;
  const m = Math.min(1, Math.max(-1, (now / prev - 1) / PLIMSOLL_FULL));
  return -PLIMSOLL_DRAFT_M * m;
}

/** A bridge deck in plan (sim/bridges BridgeGeom): from (ax, az) along the unit axis (ux, uz) for len, ± hw across. */
export interface DeckPlan { ax: number; az: number; ux: number; uz: number; len: number; hw: number }
/** Plan distance (m) from (x, z) to the nearest bridge deck (0 beneath one; Infinity with none). */
export function bridgeDistance(decks: readonly DeckPlan[], x: number, z: number): number {
  let best = Infinity;
  for (const g of decks) {
    const dx = x - g.ax, dz = z - g.az;
    const along = dx * g.ux + dz * g.uz, across = Math.abs(-dx * g.uz + dz * g.ux);
    const da = Math.max(0, -along, along - g.len), dc = Math.max(0, across - g.hw);
    best = Math.min(best, Math.hypot(da, dc));
  }
  return best;
}
/** Over this run-in (m) the lighter hull's lift fades out before a bridge. */
export const PLIMSOLL_BRIDGE_FADE_M = 40;
/**
 * The most a hull may ride lighter (m, ≥ 0) at plan distance `dist` from a bridge deck: nothing while any of her
 * (half her length plus a 4 m pad) could lie beneath one, so the Plimsoll lift never spends the bridges' air-draft
 * safety (sim/bridges AIR_DRAFT_SAFETY_M); the full PLIMSOLL_DRAFT_M PLIMSOLL_BRIDGE_FADE_M further out. A deeper
 * (expanding) draft only adds clearance and is never capped.
 */
export function plimsollLiftCap(dist: number, loa: number): number {
  const inner = loa * 0.5 + 4;
  return PLIMSOLL_DRAFT_M * smooth(inner, inner + PLIMSOLL_BRIDGE_FADE_M, dist);
}

/**
 * The distress ensign: raised ONLY for an observed active depeg whose peg sources are current (`pegLive`).
 * Grounding/adrift geometry alone never flies One Scarlet once peg readings expire or recovery occurs;
 * Reserve Anchorage funds and wrecks never fly distress.
 */
export function distressFlying(src: Pick<Boat, "activeDepeg"> | undefined, pegLive: boolean, _adrift: boolean, _shoaled: boolean, reserve: boolean, wrecked: boolean): boolean {
  if (reserve || wrecked) return false;
  return pegLive && !!src?.activeDepeg;
}

/** Slot kinds a courtesy pennant may name (a chain's own pier: berth, mooring or raft). */
export const COURTESY_SLOTS: ReadonlySet<string> = new Set(["berth", "mooring", "raft"]);
/**
 * A circuit hull under way to a chain's pier flies that chain's courtesy pennant: the fleet reading current, her state
 * a circuit of more than one stop, on a passage (no event, no decorative outing), bound for a chain's pier slot.
 */
export function courtesyFlying(src: { state: BoatState; circuit: readonly unknown[] } | undefined, fleetCurrent: boolean, moving: boolean, event: number, outing: boolean,
  dest: { kind: string; where?: string | null } | null | undefined): boolean {
  return !!src && fleetCurrent && moving && event === 0 && !outing && src.state === "circuit" && src.circuit.length > 1
    && !!dest && COURTESY_SLOTS.has(dest.kind) && !!dest.where;
}

/** The cortège's reach (m) round a hull under tow to the cove, and how long a homecoming salute is held (s). */
export const CORTEGE_RADIUS_M = 70;
export const SALUTE_SEC = 8;
/** The half-mast dip at distance d from the passing hull (1 full half-mast within R/2 … 0 at R). */
export function cortegeDip(d: number, radius = CORTEGE_RADIUS_M): number {
  return 1 - smooth(radius * 0.5, radius, d);
}
/** A dip of 1 lowers a flag by this share of her masthead height (half-mast). */
export const HALF_MAST = 0.5;
/** A homecoming salute is a lighter dip than mourning. */
export const SALUTE_DIP = 0.6;
