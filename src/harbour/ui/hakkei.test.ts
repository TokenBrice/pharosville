import { describe, expect, it } from "vitest";
import { buildHarbourModel } from "../model/build";
import type { HarbourPayloads } from "../model/types";
import { anniversaryLine, HAKKEI_TITLE, modelWatch, rankWatch, watchLandmarks, type WatchCoin } from "./watch";

const NOW = Date.UTC(2026, 10, 8, 12);
const TODAY = new Date(2026, 10, 8, 12); // the visitor's 8 November
const coin = (id: string, o: Partial<WatchCoin> = {}): WatchCoin => ({ id, symbol: id.toUpperCase(), supply: 1e9, activeDepeg: false, pegDeviationBps: 2, prevDay: 1e9, maiden: false, ...o });
const row = (id: string) => ({ id, name: id, symbol: id.toUpperCase(), circulating: { peggedUSD: 1e8 }, circulatingPrevDay: { peggedUSD: 1e8 }, circulatingPrevWeek: { peggedUSD: 1e8 }, circulatingPrevMonth: { peggedUSD: 1e8 }, pegType: "peggedUSD", chains: [], chainCirculating: {} });
const snap = <T,>(data: T) => ({ data, fetchedAtMs: NOW, meta: { updatedAt: NOW / 1000, ageSeconds: 0, status: "fresh" as const } });
const model = (deathDates: string[]) => {
  const m = buildHarbourModel({ stablecoins: snap({ peggedAssets: [row("a")] }), pegSummary: snap({ coins: [] }) } as HarbourPayloads, NOW, { dead: [] });
  m.readings.wrecks = deathDates.map((deathDate, i) => ({ id: `w${i}`, name: `Wreck ${i}`, symbol: `W${i}`, cause: "", family: "spiral" as const, deathDate, peakMcap: null }));
  return m;
};

describe("the Eight Views (Hakkei) of PharosVille", () => {
  it("titles every ranked stop with its own print, and only a ranked stop", () => {
    const stops = rankWatch([
      coin("b", { supply: 2e9, prevDay: 2.4e9 }),
      coin("d", { activeDepeg: true, pegDeviationBps: 310 }),
      coin("f", { supply: 9e7, prevDay: 9e7, maiden: true }),
    ], { fleet: true, peg: true }, { pharos: "PSI 61.0 · Fracture", shoals: "3 boats off peg", station: "Station: Alert; two cones.", anniversary: "W0 died on this day in 2022: anniversary today" });
    expect(stops.map((s) => [s.reason, s.hakkeiTitle])).toEqual([
      ["pharos", "Evening Glow at The Pharos"], ["mover", "Returning Sails at The Red Passage"], ["shoals", "Reefed Canvas on The Shoals"],
      ["depeg", "Distressed Keel on The Reef"], ["station", "Squall Warning at The Storm Mast"], ["launch", "Maiden Sail from The Shipyard"],
      ["anniversary", "Lanterns on Wreck Cove"],
    ]);
    expect(stops.at(-1)).toMatchObject({ kind: "landmark", id: "wreck-cove", name: "Wreck Cove" });
    expect(new Set(Object.values(HAKKEI_TITLE)).size).toBe(Object.keys(HAKKEI_TITLE).length);
    // a quiet harbour prints no view at all
    expect(rankWatch([coin("a")], { fleet: true, peg: true }, {})).toEqual([]);
  });

  it("lights Wreck Cove's lanterns only on a recorded death's anniversary, with current fleet readings", () => {
    expect(anniversaryLine(model(["2022-05-09"]), TODAY)).toBeNull();
    expect(anniversaryLine(model(["2022-11"]), TODAY)).toBeNull(); // a month-only date has no day
    expect(anniversaryLine(model(["2026-11-08"]), TODAY)).toBeNull(); // died today: not yet an anniversary
    expect(anniversaryLine(model(["2022-11-08"]), TODAY)).toBe("W0 died on this day in 2022: anniversary today");
    expect(anniversaryLine(model(["2019-11-08", "2022-11-08"]), TODAY)).toBe("W0 (2019), W1 (2022) died on this day: anniversaries today");

    const lit = model(["2022-11-08"]);
    expect(watchLandmarks(lit, NOW, TODAY).anniversary).toBe("W0 died on this day in 2022: anniversary today");
    expect(modelWatch(lit, NOW, TODAY).filter((s) => s.reason === "anniversary")).toEqual([
      { id: "wreck-cove", kind: "landmark", reason: "anniversary", line: "W0 died on this day in 2022: anniversary today", name: "Wreck Cove", hakkeiTitle: "Lanterns on Wreck Cove" },
    ]);
    expect(modelWatch(model(["2022-05-09"]), NOW, TODAY).some((s) => s.reason === "anniversary")).toBe(false);
    lit.truth.stablecoins.state = "stale";
    expect(modelWatch(lit, NOW, TODAY)).toEqual([]);
  });
});

import { eightViews, HAKKEI_COUNT } from "./watch";

describe("2.1: the Eight Views are always eight", () => {
  it("fills a calm day with the timeless vantages, each with its own print and a sourced line", () => {
    const m = model([]);
    const views = eightViews(m, NOW, TODAY);
    expect(views).toHaveLength(HAKKEI_COUNT);
    expect(new Set(views.map((v) => v.hakkeiTitle)).size).toBe(HAKKEI_COUNT);
    expect(views.every((v) => v.line && v.line.length > 0)).toBe(true);
    expect(views.some((v) => v.kind === "view" && v.id === "atlas")).toBe(true);
  });

  it("prints nothing when the fleet readings are not current", () => {
    const m = model([]);
    m.truth.stablecoins.state = "stale";
    expect(eightViews(m, NOW, TODAY)).toEqual([]);
  });

  it("adds a single DEWS pennant even under a calm aggregate sky", () => {
    const stops = rankWatch([
      coin("hchf", { dews: "WARNING", dewsScore: 75 }), coin("x", { dews: "ALERT", dewsScore: 40 }), coin("y", { dews: "CALM", dewsScore: 2 }),
    ], { fleet: true, peg: true, stress: true }, {});
    const alert = stops.find((s) => s.reason === "alert");
    expect(alert).toMatchObject({ kind: "boat", id: "hchf", hakkeiTitle: "Storm Pennant under a Clear Sky" });
    expect(alert?.line).toMatch(/DEWS Warning 75/);
    expect(rankWatch([coin("hchf", { dews: "WARNING", dewsScore: 75 })], { fleet: true, peg: true }, {}).some((s) => s.reason === "alert")).toBe(false);
  });
});
