import { describe, expect, it } from "vitest";
import type { HarbourModel } from "../model/types";
import { readDispatch } from "./DispatchSlip";

function model(psi: { lit: boolean; stale: boolean; score: number | null; band: string | null }): HarbourModel {
  return {
    boats: [],
    truth: { stability: { state: "current" }, stress: { state: "unknown" }, pegSummary: { state: "unknown" } },
    readings: { psi },
  } as unknown as HarbourModel;
}

describe("the opening dispatch's PSI register", () => {
  it("keeps a current lit PSI reading", () => {
    expect(readDispatch(model({ lit: true, stale: false, score: 94.1, band: "BEDROCK" })).psi).toEqual({ score: 94.1, band: "BEDROCK" });
  });

  it("omits a stale PSI reading even when its score and band are present", () => {
    expect(readDispatch(model({ lit: true, stale: true, score: 94.1, band: "BEDROCK" })).psi).toBeNull();
  });
});
