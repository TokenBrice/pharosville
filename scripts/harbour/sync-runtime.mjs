/** Builders for the slim stablecoin registry cuts derived during pharos-watch sync. */
import { isActiveRegistryCoin } from "./sync-listing-policy.mjs";
import { withDefaultPeg } from "./sync-source.mjs";

const sortAsc = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const RUNTIME_SLIM = "shared/data/stablecoins/runtime-slim.json";
export const RUNTIME_ACTIVE_IDS = "shared/data/stablecoins/runtime-active-ids.json";

/** Active allowlist in canonical order (with upstream Policy 2.0 exclusion filtering when listingDecisions is supplied). */
export function buildRuntimeActiveIds(coins, order, listingDecisions = null) {
  const byId = new Map(coins.map((coin) => [coin.id, coin]));
  const classById = listingDecisions?.listingClassById ?? null;
  const isActive = (coin) => isActiveRegistryCoin(coin)
    && (!classById || classById[coin.id] !== "excluded");
  const ids = [];
  const seen = new Set();
  for (const id of order) {
    if (seen.has(id)) continue;
    const coin = byId.get(id);
    if (!isActive(coin)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (classById) {
    const extra = coins.filter((coin) => coin && typeof coin.id === "string" && isActive(coin)).map((coin) => coin.id).sort(sortAsc);
    for (const id of extra) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return `${JSON.stringify(ids, null, 1)}\n`;
}

/** The fields the cemetery build reads from a frozen coin (src/harbour/model/static-data.ts). */
const SLIM_KEYS = ["id", "name", "symbol", "status", "llamaId", "flags", "obituary"];

/** Flags cut to pegCurrency; a malformed container passes through whole, for sync-schema.mjs to refuse. */
function slimFlags(value) {
  const flags = withDefaultPeg(value);
  return flags && typeof flags === "object" && !Array.isArray(flags) ? { pegCurrency: flags.pegCurrency } : flags;
}

/**
 * The cemetery's registry cut: only the frozen coins that carry an obituary, in canonical order, trimmed to SLIM_KEYS
 * (flags to pegCurrency), so the full registry never ships. Pre-launch coins live only in the yard's order book
 * (src/harbour/data/prelaunch.json). Returns the file's exact text.
 */
export function buildRuntimeSlim(coins, order, listingDecisions = null) {
  const byId = new Map(coins.map((c) => [c.id, c]));
  // a decided registry may hold coins its canonical order has not caught up with: they follow, sorted by id
  const extra = listingDecisions?.listingClassById
    ? coins.map((c) => c?.id).filter((id) => typeof id === "string").sort(sortAsc)
    : [];
  const slim = [...new Set([...order, ...extra])].flatMap((id) => {
    const c = byId.get(id);
    if (c?.status !== "frozen" || c.obituary == null) return [];
    const row = {};
    for (const k of SLIM_KEYS) {
      if (c[k] === undefined) continue;
      row[k] = k === "flags" ? slimFlags(c.flags) : c[k];
    }
    return [row];
  });
  return `${JSON.stringify(slim, null, 1)}\n`;
}
