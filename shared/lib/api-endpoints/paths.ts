/** The same-origin world endpoints. `generate-runtime-facts.mjs` parses each `name: (…) => "/api/…"` line. */
export const API_PATHS = {
  stablecoins: () => "/api/stablecoins",
  chains: () => "/api/chains",
  stabilityIndex: (detail = false) => "/api/stability-index" + (detail ? "?detail=true" : ""),
  pegSummary: () => "/api/peg-summary",
  stressSignals: () => "/api/stress-signals",
  safetyGrades: () => "/api/safety-grades",
  mintBurnFlows: () => "/api/mint-burn-flows",
} as const;
