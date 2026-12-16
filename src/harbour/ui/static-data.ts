import type { DeadStablecoin } from "@shared/types/market";
import type { CauseFamily } from "./cemetery-classify";

/** Exact scenery/hover projection; full prose and citations belong to the deferred detail boundary. */
export type CemeteryScenery = Pick<DeadStablecoin, "id" | "name" | "symbol" | "pegCurrency" | "causeOfDeath" | "deathDate" | "peakMcap" | "epitaph" | "llamaId"> & {
  family: CauseFamily;
  born: string | null;
};

/** The dead-coin entry shape shared by the cemetery's dead and frozen rows. */
export type CemeteryEntry = DeadStablecoin & { archivedDataAvailable?: boolean | undefined };

/** The fields of a `runtime-slim.json` row the cemetery consumes (frozen rows carry an obituary block). */
export interface RuntimeSlimRow {
  id: string;
  name: string;
  symbol: string;
  status?: string | undefined;
  llamaId?: string | undefined;
  flags?: { pegCurrency?: DeadStablecoin["pegCurrency"] | undefined } | undefined;
  obituary?: {
    causeOfDeath?: DeadStablecoin["causeOfDeath"] | undefined;
    deathDate?: string | undefined;
    epitaph?: string | undefined;
    obituary?: string | undefined;
    peakMcap?: number | undefined;
    sourceUrl?: string | undefined;
    sourceLabel?: string | undefined;
  } | undefined;
  contracts?: DeadStablecoin["contracts"];
}

/**
 * Map one frozen `runtime-slim.json` row onto the dead-stablecoin shape (mirrors shared/lib/cemetery-runtime.ts).
 * Build-time only: never imports the full registry or zod.
 */
export function frozenToDeadShape(coin: RuntimeSlimRow): CemeteryEntry {
  const obituary = coin.obituary;
  if (!obituary) throw new Error(`Frozen coin ${coin.id} is missing obituary block`);
  const pegCurrency = coin.flags?.pegCurrency;
  if (!pegCurrency) throw new Error(`Frozen coin ${coin.id} is missing peg currency`);
  if (!obituary.causeOfDeath || !obituary.deathDate || !obituary.obituary || !obituary.sourceUrl || !obituary.sourceLabel) {
    throw new Error(`Frozen coin ${coin.id} has an incomplete obituary block`);
  }
  return {
    id: coin.id,
    name: coin.name,
    symbol: coin.symbol,
    pegCurrency,
    causeOfDeath: obituary.causeOfDeath,
    deathDate: obituary.deathDate,
    epitaph: obituary.epitaph,
    obituary: obituary.obituary,
    peakMcap: obituary.peakMcap,
    sourceUrl: obituary.sourceUrl,
    sourceLabel: obituary.sourceLabel,
    ...(coin.llamaId ? { llamaId: coin.llamaId } : {}),
    contracts: coin.contracts,
    archivedDataAvailable: true,
  };
}

/**
 * Merge `dead-stablecoins.json` with every `status: "frozen"` row of `runtime-slim.json`, asserting no id collision.
 * The result is the complete cemetery book (92 dead + 43 frozen today) for scenery, search, panels and the cove.
 */
export function mergeCemeteryEntries(dead: readonly DeadStablecoin[], runtimeSlim: readonly RuntimeSlimRow[]): CemeteryEntry[] {
  const seenIds = new Set<string>();
  const merged: CemeteryEntry[] = [];
  for (const row of dead) {
    if (seenIds.has(row.id)) throw new Error(`Cemetery id collision: ${row.id} appears twice in dead-stablecoins.json`);
    seenIds.add(row.id);
    merged.push(row);
  }
  for (const coin of runtimeSlim) {
    if (coin.status !== "frozen") continue;
    if (seenIds.has(coin.id)) throw new Error(`Cemetery id collision: ${coin.id} is in both dead-stablecoins.json and frozen stablecoins`);
    seenIds.add(coin.id);
    merged.push(frozenToDeadShape(coin));
  }
  return merged;
}
