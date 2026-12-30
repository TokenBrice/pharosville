/** Builders for the slim browser-side stablecoin registry cuts derived during pharos-watch sync. */
import { isActiveRegistryCoin } from "./sync-listing-policy.mjs";
import { safeHttpsUrl } from "./sync-prelaunch.mjs";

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

/** The fields the browser reads from a pre-launch coin (src/harbour/ui/yard.ts) or a frozen one (src/harbour/model/static-data.ts). */
const SLIM_KEYS = ["id", "name", "symbol", "status", "llamaId", "flags", "launchPhase", "launchPhaseDetail", "expectedLaunchDate", "milestones", "obituary", "contracts"];

/**
 * The browser's registry: only the non-excluded pre-launch and frozen (with obituary) coins,
 * in canonical order, trimmed to SLIM_KEYS (flags to pegCurrency), so the full registry never ships.
 * Returns the file's exact text.
 */
export function buildRuntimeSlim(coins, order, listingDecisions = null) {
  const byId = new Map(coins.map((c) => [c.id, c]));
  const classById = listingDecisions?.listingClassById ?? null;
  const include = (c) => {
    if (!c) return false;
    if (c.status === "pre-launch") return !classById || classById[c.id] !== "excluded";
    if (c.status === "frozen") return c.obituary != null;
    return false;
  };
  const seen = new Set();
  const orderedIds = [];
  for (const id of order) {
    if (seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }
  if (classById) {
    for (const id of coins.map((c) => c?.id).filter((id) => typeof id === "string").sort(sortAsc)) {
      if (seen.has(id)) continue;
      seen.add(id);
      orderedIds.push(id);
    }
  }
  const slim = orderedIds.flatMap((id) => {
    const c = byId.get(id);
    if (!include(c)) return [];
    const row = {};
    for (const k of SLIM_KEYS) {
      if (c[k] === undefined) continue;
      if (k === "flags") {
        row[k] = { pegCurrency: c.flags?.pegCurrency ?? "USD" };
      } else if (k === "milestones" && Array.isArray(c[k])) {
        row[k] = c[k].map((m) => {
          if (!m || typeof m !== "object" || Array.isArray(m)) return m;
          const { sourceUrl, ...rest } = m;
          const clean = safeHttpsUrl(sourceUrl);
          return clean ? { ...rest, sourceUrl: clean } : rest;
        });
      } else {
        row[k] = c[k];
      }
    }
    return [row];
  });
  return `${JSON.stringify(slim, null, 1)}\n`;
}
