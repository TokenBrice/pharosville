import { describe, expect, it } from "vitest";
import airDrafts from "../sim/hull-air-drafts.json";
import { HULL_PROPORTION_VARIANCE, hullProportions } from "./proportions";
import { approach, indexVariants, MOORED_LIT, pegLampsLive, pickVariant, sternLampLit, targetSwing, wreckScale } from "./variants";

const HULLS = [
  { id: "usd_fisher_skiff", family: "usd", class: "skiff" },
  { id: "usd_coaster_boat", family: "usd", class: "boat" },
  { id: "usd_grain_flagship", family: "usd", class: "flagship" },
  { id: "eur_greek_boat", family: "eur", class: "boat" },
  { id: "eur_greek_large", family: "eur", class: "large" },
  { id: "gold_bireme_medium", family: "gold", class: "medium" },
  { id: "other_sprit_skiff", family: "other", class: "skiff" },
];

describe("pickVariant", () => {
  const idx = indexVariants(HULLS);
  it("uses the family's own class when present", () => {
    expect(pickVariant(idx, "eur", "boat")).toBe("eur_greek_boat");
    expect(pickVariant(idx, "usd", "flagship")).toBe("usd_grain_flagship");
  });
  it("keeps the family silhouette at the nearest class", () => {
    expect(pickVariant(idx, "eur", "flagship")).toBe("eur_greek_large");
    expect(pickVariant(idx, "eur", "skiff")).toBe("eur_greek_boat");
    expect(pickVariant(idx, "gold", "skiff")).toBe("gold_bireme_medium");
  });
  it("unknown families fall back to the workboat", () => {
    expect(pickVariant(idx, "martian", "skiff")).toBe("other_sprit_skiff");
  });
});

describe("targetSwing", () => {
  it("is negative (starboard tack, boom to port) with the wind on the starboard side", () => {
    // heading 0 = bow +z; starboard = (-1, 0) i.e. west; wind FROM west = heading -π/2
    expect(targetSwing(0, -Math.PI / 2, 1)).toBeLessThan(0);
    expect(targetSwing(0, Math.PI / 2, 1)).toBeGreaterThan(0);
  });
  it("grows from close-hauled to running and vanishes when furled", () => {
    const close = Math.abs(targetSwing(0, 0.7, 1)), run = Math.abs(targetSwing(0, Math.PI - 0.05, 1));
    expect(close).toBeLessThan(run);
    expect(run).toBeLessThanOrEqual(0.9 + 1e-9);
    expect(targetSwing(0, 1, 0)).toBeCloseTo(0);
  });
  it("approach is rate limited", () => {
    expect(approach(0, 1, 0.1)).toBeCloseTo(0.1);
    expect(approach(0.95, 1, 0.1)).toBe(1);
  });
  it("wreck scale grows with peak cap", () => {
    expect(wreckScale(1e7)).toBeLessThan(wreckScale(1e10));
    expect(wreckScale(null)).toBeGreaterThan(0);
  });
});

describe("sternLampLit", () => {
  const ids = Array.from({ length: 2000 }, (_, i) => `coin-${i}`);
  it("never lights a lamp for a coin without a peg reading", () => {
    for (const id of ids) for (const at of ["under-way", "anchored", "moored"] as const) expect(sternLampLit({ id, nullPeg: true }, at)).toBe(false);
  });
  it("lights every hull with a reading under way and at anchor", () => {
    for (const id of ids) {
      expect(sternLampLit({ id, nullPeg: false }, "under-way")).toBe(true);
      expect(sternLampLit({ id, nullPeg: false }, "anchored")).toBe(true);
    }
  });
  it("lights only a deterministic minority of moored hulls with a reading", () => {
    const lit = ids.filter((id) => sternLampLit({ id, nullPeg: false }, "moored")).length / ids.length;
    expect(lit).toBeGreaterThan(MOORED_LIT - 0.05);
    expect(lit).toBeLessThan(MOORED_LIT + 0.05);
    expect(sternLampLit({ id: "x", nullPeg: false }, "moored")).toBe(sternLampLit({ id: "x", nullPeg: false }, "moored"));
  });
  it("never lights a stern or anchor lamp for tokenized funds regardless of nullPeg", () => {
    for (const at of ["under-way", "anchored", "moored"] as const) {
      for (const id of ids.slice(0, 40)) {
        expect(sternLampLit({ id, nullPeg: false, listingClass: "tokenized-fund", state: "moored" }, at)).toBe(false);
        expect(sternLampLit({ id, nullPeg: false, listingClass: "core-stablecoin", state: "reserve" }, at)).toBe(false);
        expect(sternLampLit({ id, nullPeg: false, state: "reserve" }, at)).toBe(false);
      }
    }
  });
});

describe("pegLampsLive (D11 neutral pose)", () => {
  it("lights the analytical stern/anchor lamps only while the fleet and peg sources are current", () => {
    const at = (stablecoins: string, pegSummary: string) => pegLampsLive({ stablecoins: { state: stablecoins }, pegSummary: { state: pegSummary } });
    expect(at("current", "current")).toBe(true);
    for (const state of ["stale", "unknown", "unavailable"]) {
      expect(at("current", state), `peg ${state}`).toBe(false);
      expect(at(state, "current"), `fleet ${state}`).toBe(false);
    }
    expect(pegLampsLive(undefined)).toBe(false);
    expect(pegLampsLive({ stablecoins: { state: "current" } })).toBe(false);
  });
});

describe("hullProportions (v3 per-coin mast / beam variance)", () => {
  const ids = Array.from({ length: 600 }, (_, i) => `coin-${i}`);
  it("only ever trims (≤ 5 %), so the planned air draft and beam envelopes hold", () => {
    expect(HULL_PROPORTION_VARIANCE).toBe(0.05);
    for (const id of ids) {
      const p = hullProportions(id);
      for (const k of [p.mast, p.beam]) {
        expect(k).toBeLessThanOrEqual(1);
        expect(k).toBeGreaterThanOrEqual(1 - HULL_PROPORTION_VARIANCE);
      }
      expect(hullProportions(id)).toEqual(p);
    }
    // spread over the whole band, mast and beam independent
    const masts = ids.map((id) => hullProportions(id).mast), beams = ids.map((id) => hullProportions(id).beam);
    expect(Math.max(...masts) - Math.min(...masts)).toBeGreaterThan(0.04);
    expect(Math.max(...beams) - Math.min(...beams)).toBeGreaterThan(0.04);
    expect(masts.filter((m, i) => Math.abs(m - beams[i]) < 1e-9).length).toBeLessThan(ids.length / 10);
  });

  it("keeps the size ladder: a trimmed mast still out-tops the full mast of the class below, family by family", () => {
    const order = ["skiff", "boat", "small", "medium", "large", "flagship"];
    const byFamily = new Map<string, Array<{ cls: number; mast: number }>>();
    for (const h of airDrafts as Array<{ id: string; class: string; masthead_m: number }>) {
      if (h.id.startsWith("titan_")) continue;   // titans keep their own proportions
      const fam = h.id.split("_")[0];
      (byFamily.get(fam) ?? byFamily.set(fam, []).get(fam)!).push({ cls: order.indexOf(h.class), mast: h.masthead_m });
    }
    for (const [fam, hulls] of byFamily) {
      hulls.sort((a, b) => a.cls - b.cls);
      for (let i = 1; i < hulls.length; i++) expect(hulls[i].mast * (1 - HULL_PROPORTION_VARIANCE), fam).toBeGreaterThan(hulls[i - 1].mast);
    }
  });
});
