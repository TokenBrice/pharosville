import { CRON_INTERVALS_CLIENT as CRON_INTERVALS } from "./cron-intervals-client";
import { DAY_SECONDS } from "./time-constants";

// Endpoint freshness budgets used by HTTP freshness headers and the UI warning
// layer. Keep these aligned with the upstream handlers that emit X-Data-Age /
// Warning headers.
export const API_FRESHNESS_MAX_AGE_SEC = {
  stablecoins: 600,
  chains: 1800,
  pegSummary: 900,
  depegEvents: 900,
  stressSignals: CRON_INTERVALS["compute-dews"],
  safetyGrades: 900,
  mintBurnFlows: CRON_INTERVALS["sync-mint-burn"] * 2,
  dexLiquidity: 3600,
  stabilityIndex: DAY_SECONDS,
} as const;
