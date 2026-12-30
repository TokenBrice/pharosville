/** Fuzzy search over coins, harbours (chains) and landmarks. Pure; the ranking favours what a reader means by a ticker. */
import { bySupply } from "../model/supply";

export interface Searchable { id: string; symbol: string; name: string; supply: number | null }

function subsequenceScore(q: string, s: string): number {
  // every query char in order; reward contiguous runs and word starts, penalise gaps
  let si = 0, score = 0, run = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const c = q[qi];
    let found = -1;
    for (let k = si; k < s.length; k++) if (s[k] === c) { found = k; break; }
    if (found < 0) return -1;
    const gap = found - si;
    run = gap === 0 && qi > 0 ? run + 1 : 0;
    const wordStart = found === 0 || /[\s\-_.()]/.test(s[found - 1]);
    score += 4 + run * 3 + (wordStart ? 6 : 0) - Math.min(gap, 6);
    si = found + 1;
  }
  return score;
}

/** Scores ≥ STRONG are exact, prefix or word-start matches; anything weaker is only offered when nothing strong is. */
export const STRONG = 600;

export function scoreCoin(query: string, c: Searchable): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const sym = c.symbol.toLowerCase(), name = c.name.toLowerCase();
  if (sym === q) return 1000;
  if (name === q) return 950;
  // coarse tiers; within a tier the bigger hull wins (searchCoins breaks ties by supply)
  if (sym.startsWith(q)) return 800;
  if (name.startsWith(q)) return 700;
  if (name.split(/[\s\-_.()]+/).some((w) => w.startsWith(q))) return 600;
  if (sym.includes(q)) return 500;
  // a fragment inside a word ("tron" in "electronic") is noise unless the query is long and specific
  if (q.length >= 5 && name.includes(q)) return 400;
  const a = subsequenceScore(q, sym), b = subsequenceScore(q, name);
  const best = Math.max(a, b);
  return best > 0 && best >= q.length * 5 ? 100 + Math.min(best, 250) : -1;
}

/**
 * Top `limit` matches, best first; ties broken by supply (the bigger hull is the likelier target).
 * When anything matches strongly (exact, prefix, word start), the weak tail is dropped.
 */
export function searchCoins<T extends Searchable>(query: string, coins: readonly T[], limit = 8): T[] {
  const q = query.trim();
  if (!q) return [];
  const scored: Array<[number, T]> = [];
  let top = 0;
  for (const c of coins) {
    const s = scoreCoin(q, c);
    if (s > 0) { scored.push([s, c]); top = Math.max(top, s); }
  }
  const floor = top >= STRONG ? 500 : 0;
  return scored.filter(([s]) => s >= floor)
    .sort((x, y) => y[0] - x[0] || bySupply(x[1], y[1]))
    .slice(0, limit).map(([, c]) => c);
}

/** The vessel facts a structured token reads (a Boat satisfies it). */
export interface TokenSubject {
  activeDepeg: boolean; dews: string | null; grade: string | null; pegType: string; rig: string;
  chainShares: ReadonlyArray<{ chain: string; usd: number }>;
}
export type SearchEndpoint = "stablecoins" | "pegSummary" | "stress" | "safetyGrades";
type Test = (b: TokenSubject) => boolean;
const ALERT_BANDS = new Set(["ALERT", "WARNING", "DANGER"]);
const PEG_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ["gold", ["gold", "xau"]], ["xau", ["gold", "xau"]],
  ["silver", ["silver", "xag"]], ["xag", ["silver", "xag"]],
  ["cny", ["cny", "cnh"]], ["cnh", ["cny", "cnh"]],
]);
const normPeg = (pegType: string) => pegType.replace(/^pegged/i, "").toLowerCase();
const WORDS = new Map<string, { test: Test; sources: readonly SearchEndpoint[] }>([
  ["offpeg", { test: (b) => b.activeDepeg, sources: ["stablecoins", "pegSummary"] }],
  ["alert", { test: (b) => !!b.dews && ALERT_BANDS.has(b.dews), sources: ["stablecoins", "stress"] }],
]);
const KEYED = new Map<string, (v: string) => { test: Test; sources: readonly SearchEndpoint[] } | null>([
  ["grade", (v) => /^[a-f]$/.test(v) ? { test: (b) => b.grade?.[0]?.toLowerCase() === v, sources: ["stablecoins", "safetyGrades"] } : null],
  ["peg", (v) => {
    if (!/^[a-z0-9]+$/.test(v)) return null;
    if (v === "fiat") return { test: (b) => b.rig === "fiat", sources: ["stablecoins"] };
    const want = PEG_ALIASES.get(v) ?? [v];
    return { test: (b) => want.includes(normPeg(b.pegType)), sources: ["stablecoins"] };
  }],
  ["chain", (v) => /^[a-z0-9-]+$/.test(v) ? { test: (b) => b.chainShares.some((c) => c.usd > 0 && (c.chain.toLowerCase().startsWith(v) || c.chain.toLowerCase().replace(/\s+/g, "-").startsWith(v))), sources: ["stablecoins"] } : null],
]);

/**
 * Structured filter tokens over the loaded register: `offpeg`, `alert`, `grade:a`…`grade:f`, `peg:usd|eur|gold…` and
 * `chain:eth|sol|base…` (a chain-name prefix). Malformed or unrecognized words stay free text.
 */
export function parseSearch(query: string): { text: string; tokens: string[]; sources: SearchEndpoint[]; test: Test | null } {
  const tokens: string[] = [], tests: Test[] = [], text: string[] = [], sourceSet = new Set<SearchEndpoint>();
  for (const word of query.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
    const parts = word.split(":");
    let matched: { test: Test; sources: readonly SearchEndpoint[] } | null = null;
    if (parts.length === 1) matched = WORDS.get(word) ?? null;
    else if (parts.length === 2 && parts[1]) matched = KEYED.get(parts[0]!)?.(parts[1]) ?? null;
    if (matched) {
      tokens.push(word);
      tests.push(matched.test);
      for (const s of matched.sources) sourceSet.add(s);
    } else text.push(word);
  }
  return { text: text.join(" "), tokens, sources: [...sourceSet], test: tests.length ? (b) => tests.every((t) => t(b)) : null };
}
