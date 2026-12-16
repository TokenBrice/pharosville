import { describe, expect, it } from "vitest";
import { landmarkFact, PANEL_LANDMARKS } from "../ui/facts";
import { buildHarbourModel } from "./build";
import type { HarbourPayloads } from "./types";

const NOW = 1_790_000_000_000;
const meta = (ageSeconds: number, status: "fresh" | "stale" = "fresh") => ({ updatedAt: NOW / 1000 - ageSeconds, ageSeconds, status });
const chains = (data: object, status: "fresh" | "stale" = "fresh"): HarbourPayloads =>
  ({ chains: { data: { chains: [], ...data }, meta: meta(60, status), fetchedAtMs: NOW } }) as HarbourPayloads;

describe("tide gauge DOM twin (/api/chains global change, FRACTIONS)", () => {
  it("carries 24 h / 7 d / 30 d as the fractions the feed sends", () => {
    const t = buildHarbourModel(chains({ globalChange24hPct: -0.0006, globalChange7dPct: -0.0038, globalChange30dPct: 0.0039 }), NOW, { dead: [] }).readings.tide;
    expect(t).toEqual({ change24h: -0.0006, change7d: -0.0038, change30d: 0.0039, available: true, stale: false });
  });
  it("is unknown (never slack) without a payload, and labels a stale one", () => {
    const none = buildHarbourModel({}, NOW, { dead: [] });
    expect(none.readings.tide.available).toBe(false);
    const stale = buildHarbourModel(chains({ globalChange7dPct: 0.012 }, "stale"), NOW, { dead: [] });
    expect(stale.readings.tide.stale).toBe(true);
  });
  it("non-finite weekly change reads as missing", () => {
    const m = buildHarbourModel(chains({ globalChange7dPct: -0.0038 }), NOW, { dead: [] });
    expect(m.readings.tide.change7d).toBeCloseTo(-0.0038, 6);
    const bad = buildHarbourModel(chains({ globalChange7dPct: Number.NaN }), NOW, { dead: [] });
    expect(bad.readings.tide.change7d).toBeNull();
  });
  it("retires the invisible tide-gauge hotspot and panel", () => {
    const m = buildHarbourModel(chains({ globalChange7dPct: -0.0038 }), NOW, { dead: [] });
    expect(PANEL_LANDMARKS.has("tide-gauge")).toBe(false);
    expect(landmarkFact("tide-gauge", m, null)).toEqual({ fact: "", decorative: true });
  });
});
