import { expect, it } from "vitest";
import { endpointTruth } from "./truth";

const NOW = 1_790_000_000_000;
const truth = (warning: string) => endpointTruth("pegSummary", {
  data: { coins: [] }, meta: { updatedAt: NOW / 1000 - 5, ageSeconds: 5, status: "fresh", warning }, fetchedAtMs: NOW,
}, NOW);

it("reads 110 as a warn-code in any position, never as text inside a quoted warning", () => {
  for (const warning of ['110 - "Response is stale"', '199 - "slow, retried", 110 - "Response is stale"']) {
    expect(truth(warning)).toMatchObject({ state: "stale", reason: "stale-fallback" });
  }
  for (const warning of ['199 - "retried, 110 rows skipped"', '1100 - "other"', ""]) {
    expect(truth(warning)).toMatchObject({ state: "current", reason: null });
  }
});
