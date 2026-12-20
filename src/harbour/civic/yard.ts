/**
 * THE SHIPYARD (P6 D20): the pure half. Every coin in the pharos-watch registry's pre-launch book
 * (src/harbour/data/prelaunch.json, scripts/harbour/sync-prelaunch.mjs; compactly projected through
 * virtual:pharosville-prelaunch at build time, with full narratives installed lazily by DetailPanels) is a hull under construction:
 *
 *   announced / no phase → keel laid on a building berth      testnet  → in frame (ribs)
 *   auditing             → planked                              beta     → painted
 *   launching-soon       → fully rigged on a big slipway, dressed overall in flags
 *
 * The slips take the rigged hulls first (then painted ones, if a slip is free); the berths take the rest,
 * furthest along nearest the slips. When a pre-launch id turns up live in /api/stablecoins its hull is
 * gone from the yard (the sim's Slipway voyage sails the new boat out). No renderer: civic.test.ts.
 */

export type LaunchPhase = "announced" | "testnet" | "auditing" | "beta" | "launching-soon" | "launched";
export type HullStage = "keel" | "ribs" | "planked" | "painted" | "rigged";

export interface PrelaunchMilestone { date: string; type: string; title: string }

export interface PrelaunchCoin {
  id: string;
  name: string;
  symbol: string;
  pegCurrency: string | null;
  pegType: string;
  launchPhase: LaunchPhase | null;
  expectedLaunchDate: string | null;
  logo: string | null;
  brandColor: string | null;
  llamaId: string | null;
}

export interface PrelaunchBook { coins: PrelaunchCoin[] }

export const STAGE_ORDER: readonly HullStage[] = ["keel", "ribs", "planked", "painted", "rigged"];

export function stageFor(phase: LaunchPhase | null | undefined): HullStage {
  switch (phase) {
    case "testnet": return "ribs";
    case "auditing": return "planked";
    case "beta": return "painted";
    case "launching-soon":
    case "launched": return "rigged";
    default: return "keel";
  }
}

/** Sort key for an expected date ("2026-Q4", "2026-H2", "2026-10", "2027"): sooner first, unstated last. */
export function expectedKey(s: string | null | undefined): string {
  if (!s) return "9999";
  const q = /^(\d{4})-([QH])([1-4])$/i.exec(s);
  if (q) return `${q[1]}-${String(q[2].toUpperCase() === "Q" ? Number(q[3]) * 3 : Number(q[3]) * 6).padStart(2, "0")}-31`;
  return /^\d{4}$/.test(s) ? `${s}-12-31` : s;
}

export interface YardSlot { kind: "slip" | "berth"; index: number }
export interface YardPlace { coin: PrelaunchCoin; stage: HullStage; slot: YardSlot | null }

/**
 * Deterministic yard plan. `slipOrder` / `berthOrder` list the slot indices in the order they fill
 * (the system passes the launch slip first, where the sim's Slipway voyage starts, and the berths nearest the slips first).
 * A coin past the yard's capacity gets slot null (listed, not drawn).
 */
export function allocateYard(coins: readonly PrelaunchCoin[], slipOrder: readonly number[], berthOrder: readonly number[]): YardPlace[] {
  const rank = (c: PrelaunchCoin) => STAGE_ORDER.indexOf(stageFor(c.launchPhase));
  const sorted = [...coins].sort((a, b) => rank(b) - rank(a)
    || expectedKey(a.expectedLaunchDate).localeCompare(expectedKey(b.expectedLaunchDate))
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out: YardPlace[] = [];
  let s = 0, k = 0;
  for (const coin of sorted) {
    const stage = stageFor(coin.launchPhase);
    let slot: YardSlot | null = null;
    // the slips: rigged hulls first, then painted ones while a slip is free
    if ((stage === "rigged" || stage === "painted") && s < slipOrder.length) slot = { kind: "slip", index: slipOrder[s++] };
    else if (k < berthOrder.length) slot = { kind: "berth", index: berthOrder[k++] };
    out.push({ coin, stage, slot });
  }
  return out;
}

/**
 * Pre-launch coins that are live now: their id or DefiLlama id is in the payload, or a live coin carries the same
 * name AND symbol (the registry's slug, e.g. "eurr-revolut", and the payload's numeric id, "436", can differ).
 */
export function launchedIds(coins: readonly Pick<PrelaunchCoin, "id" | "name" | "symbol" | "llamaId">[], live: Iterable<{ id: string; symbol?: string; name?: string }>): Set<string> {
  const ids = new Set<string>(), named = new Set<string>();
  const nameKey = (name: string, symbol: string) => `${name.trim().toLowerCase()}|${symbol.trim().toLowerCase()}`;
  for (const b of live) { ids.add(b.id); if (b.name && b.symbol) named.add(nameKey(b.name, b.symbol)); }
  const out = new Set<string>();
  for (const c of coins) {
    if (ids.has(c.id) || (c.llamaId != null && ids.has(c.llamaId)) || named.has(nameKey(c.name, c.symbol))) out.add(c.id);
  }
  return out;
}

/** The Registry's grade board: live core (not wrecked or reserve) boats by grade letter, "—" for unrated (as the Registry panel counts). */
export function gradeTally(boats: ReadonlyArray<{ grade: string | null; state: string }>): Map<string, number> {
  const t = new Map<string, number>();
  for (const b of boats) {
    if (b.state === "wrecked" || b.state === "reserve") continue;
    const g = b.grade && /^[A-F]/i.test(b.grade) ? b.grade.charAt(0).toUpperCase() : "—";
    t.set(g, (t.get(g) ?? 0) + 1);
  }
  return t;
}

/** Grade points for the supply-weighted seal (A 4 … F 0); E reads as F's neighbour. */
export const GRADE_POINTS: Readonly<Record<string, number>> = { A: 4, B: 3, C: 2, D: 1, E: 0.5, F: 0 };
export type SealGrade = "A" | "B" | "C" | "D" | "F";

export interface GradeSeal {
  grade: SealGrade;
  /** the supply-weighted mean, 0 (F) … 4 (A) */
  score: number;
  /** graded supply (USD) the seal is struck from */
  supplyUsd: number;
}

/** A score 0..4 → its seal letter (nearest grade). */
export function sealGrade(score: number): SealGrade {
  return score >= 3.5 ? "A" : score >= 2.5 ? "B" : score >= 1.5 ? "C" : score >= 0.5 ? "D" : "F";
}

type GradedBoat = { grade: string | null; state: string; supply: number | null; chainShares?: ReadonlyArray<{ chain: string; usd: number }> };
const pointsOf = (b: GradedBoat): number | null => {
  if (b.state === "wrecked" || b.state === "reserve" || !b.grade) return null;
  const p = GRADE_POINTS[b.grade.charAt(0).toUpperCase()];
  return p == null ? null : p;
};

/**
 * THE SUPPLY-WEIGHTED GRADE SEAL (P2-B): the live fleet's safety grade weighted by each graded coin's complete
 * reported supply (an unrated coin or one without a complete supply carries no weight; the hull's size is never a
 * stand-in). null when nothing qualifies: the seal stays unprinted stone.
 */
export function supplyWeightedGrade(boats: ReadonlyArray<GradedBoat>): GradeSeal | null {
  let w = 0, sum = 0;
  for (const b of boats) {
    const p = pointsOf(b);
    if (p == null || !(typeof b.supply === "number" && Number.isFinite(b.supply) && b.supply > 0)) continue;
    w += b.supply; sum += p * b.supply;
  }
  if (!(w > 0)) return null;
  const score = sum / w;
  return { grade: sealGrade(score), score, supplyUsd: w };
}

/**
 * Per-office steles: each harbour office's chain, its supply-weighted grade over the coins' supply ON that chain
 * (chainShares usd). `slugs` are the office slugs ("hyperliquid-l1"); a chain with no graded supply maps to null.
 */
export function officeGrades(boats: ReadonlyArray<GradedBoat>, slugs: readonly string[]): Map<string, GradeSeal | null> {
  const acc = new Map<string, { w: number; sum: number }>();
  for (const slug of slugs) acc.set(slug, { w: 0, sum: 0 });
  for (const b of boats) {
    const p = pointsOf(b);
    if (p == null) continue;
    for (const c of b.chainShares ?? []) {
      const a = acc.get(c.chain.trim().toLowerCase().replace(/\s+/g, "-"));
      if (!a || !(c.usd > 0)) continue;
      a.w += c.usd; a.sum += p * c.usd;
    }
  }
  const out = new Map<string, GradeSeal | null>();
  for (const [slug, a] of acc) out.set(slug, a.w > 0 ? { grade: sealGrade(a.sum / a.w), score: a.sum / a.w, supplyUsd: a.w } : null);
  return out;
}

export interface ChainMove { name: string; change24hPct?: number | null }

/**
 * The Harbourmaster's movers hoist: among the harbours with a crest (`slugs`), the largest 24 h supply gain
 * (only if > 0) and the largest loss (only if < 0). Chain names map to crest slugs as "Hyperliquid L1" → "hyperliquid-l1".
 */
export function topMovers(rows: readonly ChainMove[], slugs: readonly string[]): { up: { slug: string; pct: number } | null; down: { slug: string; pct: number } | null } {
  const known = new Set(slugs);
  let up: { slug: string; pct: number } | null = null, down: { slug: string; pct: number } | null = null;
  for (const r of rows) {
    const slug = String(r?.name ?? "").trim().toLowerCase().replace(/\s+/g, "-"), pct = r?.change24hPct;
    if (!known.has(slug) || typeof pct !== "number" || !Number.isFinite(pct)) continue;
    if (pct > 0 && (!up || pct > up.pct)) up = { slug, pct };
    if (pct < 0 && (!down || pct < down.pct)) down = { slug, pct };
  }
  return { up, down };
}
