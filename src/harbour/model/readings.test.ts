import { describe, expect, it } from "vitest";
import { seaStateReading, seaStep } from "./readings";
import type { Boat, EndpointTruth } from "./types";

const current: EndpointTruth = { state: "current", ageSec: 0, serverStatus: "fresh" };
/** A live core boat: `peg` = on peg with a reading, `off` = confirmed depeg, `none` = no peg reading. */
const boat = (supply: number, peg: "peg" | "off" | "none", o: Partial<Boat> = {}) =>
  ({ supply, activeDepeg: peg === "off", nullPeg: peg === "none", state: peg === "off" ? "shoals" : "circuit", ...o }) as Boat;

describe("seaStateReading: honest sea-state uncertainty", () => {
  it("full coverage: the exact share and step, no uncertainty", () => {
    const r = seaStateReading([boat(1, "off"), boat(99, "peg")], true, current);
    expect(r).toEqual({ offPegShare: 0.01, step: 1, stale: false, coverage: 1, unobservedShare: 0, minOffPegShare: 0.01, maxOffPegShare: 0.01, uncertain: false });
  });

  it("partial coverage inside one band keeps the step and reports the gap", () => {
    // [3 %, 4 %]: both ends in step 2
    const r = seaStateReading([boat(3, "off"), boat(1, "none"), boat(96, "peg")], true, current);
    expect(r).toMatchObject({ offPegShare: 0.03, step: 2, uncertain: false, coverage: 0.99, minOffPegShare: 0.03 });
    expect(r.unobservedShare).toBeCloseTo(0.01, 12);
    expect(r.maxOffPegShare).toBeCloseTo(0.04, 12);
    // a tiny gap that cannot leave calm water stays calm: [0 %, 0.4 %]
    expect(seaStateReading([boat(0.4, "none"), boat(99.6, "peg")], true, current)).toMatchObject({ step: 0, uncertain: false, offPegShare: 0 });
  });

  it("partial coverage that crosses a threshold withholds the step (never calm) and keeps the confirmed lower bound", () => {
    // [0 %, 1 %] spans calm and step 1
    const calmOrNot = seaStateReading([boat(1, "none"), boat(99, "peg")], true, current);
    expect(calmOrNot).toMatchObject({ offPegShare: 0, step: null, uncertain: true, minOffPegShare: 0, maxOffPegShare: 0.01, unobservedShare: 0.01, coverage: 0.99 });
    // confirmed distress survives the withheld step: [5 %, 15 %]
    const distress = seaStateReading([boat(5, "off"), boat(10, "none"), boat(85, "peg")], true, current);
    expect(distress).toMatchObject({ offPegShare: 0.05, step: null, uncertain: true, minOffPegShare: 0.05 });
    expect(distress.maxOffPegShare).toBeCloseTo(0.15, 12);
  });

  it("a peg payload that matches no coin is total uncertainty, never calm", () => {
    expect(seaStateReading([boat(60, "none"), boat(40, "none")], true, current))
      .toEqual({ offPegShare: 0, step: null, stale: false, coverage: 0, unobservedShare: 1, minOffPegShare: 0, maxOffPegShare: 1, uncertain: true });
  });

  it("a confirmed depeg without a deviation counts as confirmed; wrecks and tokenized funds are outside the sea", () => {
    const r = seaStateReading([
      boat(20, "off", { nullPeg: true }), boat(80, "peg"),
      boat(1e9, "none", { state: "wrecked" }), boat(1e9, "none", { listingClass: "tokenized-fund" }),
    ], true, current);
    expect(r).toMatchObject({ offPegShare: 0.2, step: 3, uncertain: false, coverage: 1, unobservedShare: 0 });
  });

  it("unknown stays unknown: no peg payload, a missing supply or no supply carries no bounds", () => {
    for (const r of [
      seaStateReading([boat(1, "peg")], false, current),
      seaStateReading([boat(1, "peg"), { ...boat(1, "peg"), supply: null } as Boat], true, current),
      seaStateReading([], true, current),
    ]) expect(r).toEqual({ offPegShare: null, step: null, stale: false });
    expect(seaStateReading([boat(1, "none")], true, { ...current, state: "stale" })).toMatchObject({ stale: true, step: null, uncertain: true });
  });

  it("the declared steps: 0.5 %, 2 % and 10 %", () => {
    expect([0, 0.0049, 0.005, 0.0199, 0.02, 0.0999, 0.1, 1].map(seaStep)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });
});
