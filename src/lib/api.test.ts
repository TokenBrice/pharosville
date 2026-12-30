import { describe, expect, it } from "vitest";
import { issuanceContractDrift } from "@/__fixtures__/issuance-contract-drift";
import { MintBurnFlowsResponseSchema } from "@shared/types/mint-burn";
import { parseApiMeta } from "./api";

const META = { updatedAt: 1_700_000_000, ageSeconds: 12, status: "fresh" };

describe("parseApiMeta", () => {
  it("retains nullable evidence and dependency states, and drops unknown fields", () => {
    const meta = {
      ...META,
      warning: null,
      dependencies: { dews: { updatedAt: null, ageSeconds: null, status: "unavailable", reason: "fixture" } },
    };
    expect(parseApiMeta({ ...meta, extra: 1 })).toEqual(meta);
    expect(parseApiMeta({ ...META, dependencies: null })).toEqual({ ...META, dependencies: null });
    expect(parseApiMeta(META)).toEqual(META);
  });

  it.each([
    null, [], "fresh", {},
    { ...META, updatedAt: -1 }, { ...META, updatedAt: "1700000000" },
    { ...META, ageSeconds: -1 }, { ...META, ageSeconds: NaN }, { ...META, ageSeconds: Infinity },
    { ...META, status: "unavailable" }, { ...META, warning: 110 }, { ...META, dependencies: [] },
    { ...META, dependencies: { dews: { status: "unknown" } } },
    { ...META, dependencies: { dews: { status: "fresh", ageSeconds: "12" } } },
  ])("rejects malformed metadata: %j", (value) => {
    expect(parseApiMeta(value)).toBeNull();
  });
});

describe("issuance contract drift", () => {
  it("accepts diagnosed drift without normalizing unknown values", () => {
    const result = MintBurnFlowsResponseSchema.parse(issuanceContractDrift);
    expect(result).toEqual(issuanceContractDrift);
    expect(result.coins[0]!.netFlow24hUsd).toBeNull();
  });

  it("rejects a null net without partial-valuation evidence", () => {
    const invalid = { ...issuanceContractDrift, coins: [{ ...issuanceContractDrift.coins[0], valuation: undefined }] };
    expect(MintBurnFlowsResponseSchema.safeParse(invalid).success).toBe(false);
  });
});
