import { isCoreBoat, type Boat } from "../model/types";

/** Herfindahl–Hirschman index in points (0–10,000), normalised to the reported positive holdings. */
export function hhi(values: readonly number[]): number | null {
  const positive = values.filter((v) => Number.isFinite(v) && v > 0);
  const total = positive.reduce((sum, v) => sum + v, 0);
  if (!total || !Number.isFinite(total)) return null;
  return Math.round(10000 * positive.reduce((sum, v) => sum + (v / total) ** 2, 0));
}

/** One population for the chain folio and comparison, even when the harbour total differs. */
export function chainConcentration(boats: readonly Boat[], chain: string) {
  const visitors = boats.filter(isCoreBoat)
    .map((b) => ({ b, usd: b.chainShares.find((c) => c.chain === chain)?.usd ?? 0 }))
    .filter(({ usd }) => Number.isFinite(usd) && usd > 0);
  // The fleet composition strip also lists wrecked hulls. Only live coins contribute to concentration.
  const live = visitors.filter(({ b }) => b.state !== "wrecked");
  return { visitors, count: live.length, index: hhi(live.map(({ usd }) => usd)) };
}
