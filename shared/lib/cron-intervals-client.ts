/** Upstream producer cadences (seconds) behind the world and panel endpoints. */
export const CRON_INTERVALS_CLIENT = Object.freeze({
  "sync-stablecoins": 900,
  "sync-dex-liquidity": 1800,
  "sync-live-reserves": 4 * 3600,
  "compute-dews": 1800,
  "stability-index": 1800,
  "sync-mint-burn": 1800,
  "publish-report-card-cache": 900,
} as const);
