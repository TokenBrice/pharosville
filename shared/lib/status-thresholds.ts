// --- Data freshness ratio boundaries ---
// Canonical thresholds for age/interval ratio. Shared by the edge, the
// feed and the panels so every surface classifies freshness consistently.
export const FRESHNESS_RATIOS = {
  /** Data is fresh if age <= interval * FRESH (tolerates several missed cycles) */
  FRESH: 8.0,
  /** Data is degraded if age <= interval * DEGRADED (seriously behind schedule) */
  DEGRADED: 12.0,
  // Anything beyond DEGRADED is stale
} as const;

/**
 * Classify an age/interval ratio into the canonical freshness status tier.
 */
export function classifyFreshnessRatio(ratio: number): "fresh" | "degraded" | "stale" {
  if (ratio <= FRESHNESS_RATIOS.FRESH) return "fresh";
  if (ratio <= FRESHNESS_RATIOS.DEGRADED) return "degraded";
  return "stale";
}
