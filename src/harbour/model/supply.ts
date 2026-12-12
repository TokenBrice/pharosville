import type { CoinRow, ReportedSupply } from "./types";

/** A null/absent bucket is unknown, never zero; all bucket identities must match. */
export function completeSupply(buckets: unknown): number | null {
  if (!buckets || typeof buckets !== "object" || Array.isArray(buckets)) return null;
  const values = Object.values(buckets);
  if (!values.length || values.some((v) => typeof v !== "number" || !Number.isFinite(v) || v < 0)) return null;
  const total = values.reduce<number>((sum, v) => sum + (v as number), 0);
  return Number.isFinite(total) ? total : null;
}
export function sameBuckets(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key));
}

export function reportedSupply(row: CoinRow) {
  const supply = completeSupply(row.circulating);
  if (supply == null && Object.values(row.circulating ?? {}).some((v) => v != null && Number.isFinite(v) && v >= 0)) {
    return { supply, partialSupply: true };
  }
  return { supply };
}

/** Bind all comparison windows to the installed boat, even during a feed refresh. */
export function boatSupply(row: CoinRow) {
  const current = reportedSupply(row);
  const previous = (buckets: unknown) => current.supply != null && sameBuckets(row.circulating, buckets) ? completeSupply(buckets) : null;
  return {
    ...current,
    supplyPrevDay: previous(row.circulatingPrevDay),
    supplyPrevWeek: previous(row.circulatingPrevWeek),
    supplyPrevMonth: previous(row.circulatingPrevMonth),
  };
}

export function supplyTotal(rows: readonly ReportedSupply[]): number | null {
  let total = 0;
  for (const row of rows) {
    if (row.supply == null) return null;
    total += row.supply;
  }
  return Number.isFinite(total) ? total : null;
}

/** Missing amounts sort after genuine zero. */
export const bySupply = (a: ReportedSupply, b: ReportedSupply) => (b.supply ?? -1) - (a.supply ?? -1);
