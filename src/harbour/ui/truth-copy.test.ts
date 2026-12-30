import { describe, expect, it } from "vitest";
import { truthCopy, type ReadingName } from "./truth-copy";
import { PRINT_RULE, seaGapLine, SEA_RULE } from "./facts";
import type { HarbourModel, SeaStateReading } from "../model/types";

const stamp = Date.UTC(2026, 10, 8, 12, 34, 56);
describe("shared truth sentences", () => {
  it("names the print amendment in the ledger's own words", () => {
    expect(PRINT_RULE).toBe("Coin marks are printed on cloth. At a distance their contrast softens; hover, select or search to inspect a coin.");
  });
  it.each<ReadingName>(["Supply", "Chain comparisons", "PSI", "Peg readings", "Stress readings", "Safety grades", "Flow readings", "Depeg events", "Reserves", "DEX liquidity"])("formats dated current and stale %s", (reading) => {
    expect(truthCopy({ kind: "reading", reading, truth: { state: "current", sourceUpdatedAtMs: stamp } })).toBe(`${reading}: current. Updated 2026-11-08 12:34:56 UTC.`);
    expect(truthCopy({ kind: "reading", reading, truth: { state: "stale", sourceUpdatedAtMs: stamp } })).toBe(`${reading}: stale. Last observed 2026-11-08 12:34:56 UTC.`);
  });
  it("keeps undated, unknown and absent evidence distinct", () => {
    expect(truthCopy({ kind: "reading", reading: "PSI", truth: { state: "stale" } })).toBe("PSI: stale. Source freshness is unverified.");
    expect(truthCopy({ kind: "reading", reading: "PSI", truth: { state: "unavailable" } })).toBe("PSI: unavailable.");
    for (const state of ["unknown", "current"] as const) {
      expect(truthCopy({ kind: "reading", reading: "PSI", truth: { state, sourceUpdatedAtMs: NaN } })).toBe("PSI: unavailable. Source freshness is unverified.");
    }
    expect(truthCopy({ kind: "retained-heading" })).toBe("Last received values");
  });
  it("appends freshness to partial coverage without changing its denominator", () => {
    for (const state of ["current", "stale"] as const) {
      const truth = { state, sourceUpdatedAtMs: stamp };
      expect(truthCopy({ kind: "reading", reading: "Peg readings", truth, coveragePct: 62.5 })).toBe(`Peg readings: partial. Observed across 62.5% of tracked supply. ${truthCopy({ kind: "reading", reading: "Peg readings", truth })}`);
    }
  });
  it("names missing rows, grades and observed empty lists", () => {
    for (const reading of ["peg", "stress"] as const) expect(truthCopy({ kind: "absent-row", reading })).toBe(`No ${reading} reading is available for this coin.`);
    for (const grade of ["NR", null, undefined, ""]) expect(truthCopy({ kind: "grade", grade, truth: { state: "current" } })).toBe("Not rated.");
    expect(truthCopy({ kind: "grade", grade: "A", truth: { state: "current" } })).toBe("A");
    expect(truthCopy({ kind: "grade", grade: "NR", truth: { state: "unavailable" } })).toBe("Safety grades: unavailable.");
    expect(truthCopy({ kind: "observed-empty", reading: "shoals" })).toBe("No off-peg coins were observed among covered coins.");
    expect(truthCopy({ kind: "observed-empty", reading: "alerts" })).toBe("No Alert-or-worse signals were observed among covered coins.");
  });
  it.each([[true, false, "stress signals"], [false, true, "depeg events"], [true, true, "stress signals and depeg events"]] as const)("qualifies PSI inputs %s/%s", (dewsUnavailable, depegEventsUnavailable, missing) => {
    expect(truthCopy({ kind: "psi-qualification", dewsUnavailable, depegEventsUnavailable })).toBe(`Computed without ${missing}. A horn shutter narrows the beam until those inputs return.`);
  });
  it("does not qualify a complete PSI", () => expect(truthCopy({ kind: "psi-qualification", dewsUnavailable: false, depegEventsUnavailable: false })).toBe(""));
});

describe("the sea state's coverage gap", () => {
  const withSea = (seaState: SeaStateReading, pegState: "current" | "stale" = "current", fleetState: "current" | "stale" = "current") => ({
    readings: { seaState },
    truth: { pegSummary: { state: pegState, ageSec: 0, sourceUpdatedAtMs: stamp, serverStatus: null }, stablecoins: { state: fleetState, ageSec: 0, sourceUpdatedAtMs: stamp, serverStatus: null } },
  }) as unknown as HarbourModel;
  it("reports confirmed distress and the unobserved share when the step is withheld and both sources are current", () => {
    expect(seaGapLine(withSea({ offPegShare: 0.05, step: null, stale: false, coverage: 0.9, unobservedShare: 0.1, minOffPegShare: 0.05, maxOffPegShare: 0.15, uncertain: true })))
      .toBe("Sea state withheld: 5% of tracked supply is confirmed off peg, and 10% has no peg reading.");
    expect(seaGapLine(withSea({ offPegShare: 0, step: null, stale: false, coverage: 0, unobservedShare: 1, minOffPegShare: 0, maxOffPegShare: 1, uncertain: true })))
      .toBe("Sea state withheld: No tracked supply is confirmed off peg, and 100% has no peg reading.");
  });
  it("withholds the current-tense gap sentence when peg or fleet readings are stale", () => {
    const gap: SeaStateReading = { offPegShare: 0.05, step: null, stale: true, coverage: 0.9, unobservedShare: 0.1, minOffPegShare: 0.05, maxOffPegShare: 0.15, uncertain: true };
    expect(seaGapLine(withSea(gap, "stale", "current"))).toBeNull();
    expect(seaGapLine(withSea(gap, "current", "stale"))).toBeNull();
  });
  it("says nothing when the step stands or the reading is unknown", () => {
    expect(seaGapLine(withSea({ offPegShare: 0.03, step: 2, stale: false, coverage: 0.99, unobservedShare: 0.01, minOffPegShare: 0.03, maxOffPegShare: 0.04, uncertain: false }))).toBeNull();
    expect(seaGapLine(withSea({ offPegShare: null, step: null, stale: false }))).toBeNull();
    expect(seaGapLine(null)).toBeNull();
  });
  it("declares in the key that a withheld sea is never drawn calm", () => expect(SEA_RULE).toMatch(/withheld, never drawn calm/));
});
