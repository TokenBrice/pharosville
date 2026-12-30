import { describe, expect, it } from "vitest";
import { inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";
import {
  CHAIN_CONCENTRATED, CHAIN_SPREAD, CHART_LENSES, FLOW_BAND, inkPaint, isChartLens, LENS_MISSING, LENS_PALETTES, lensClassKey, lensEvidence, lensInk,
  lensLegend, net24h, TIDE_BAND, type ChartLens, type LensEvidence,
} from "./chart-lens";
import { SAIL_MOTIFS } from "./livery";

const relLum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const truth = (states: Record<string, string> = {}) => Object.fromEntries(["stablecoins", "safetyGrades", "mintBurn", "stress", "pegSummary", "chains"].map((k) => [k, { state: states[k] ?? "current" }]));
const flowRow = (id: string, net: number | null, over: Record<string, unknown> = {}) => ({
  stablecoinId: id, mintVolume24hUsd: 0, burnVolume24hUsd: 0, netFlow24hUsd: net, netFlow7dUsd: null,
  coverage: { status: "full", has24hWindow: true, isPartial: false }, valuation: { window24h: { completeness: "complete" } }, ...over,
});
const boat = (over: Record<string, unknown> = {}) => ({
  id: "coin", grade: "A", supply: 100e6, supplyPrevWeek: 100e6, chainShares: [{ chain: "Ethereum", share: 1, usd: 100e6 }], ...over,
}) as Parameters<typeof lensClassKey>[1];
const ev = (over: Partial<LensEvidence> = {}): LensEvidence => ({ truth: truth(), flows: new Map(), ...over });

describe("P2-A woodblock chart lenses: palettes", () => {
  it("are four opt-in lenses, recognised by name", () => {
    expect([...CHART_LENSES]).toEqual(["grade", "tide", "flow", "chain"]);
    for (const l of CHART_LENSES) expect(isChartLens(l)).toBe(true);
    for (const v of [null, "", "Grade", "depeg", 3]) expect(isChartLens(v)).toBe(false);
  });

  it("never borrows the One Scarlet, nor the warm-hue guard, nor neon chroma", () => {
    for (const c of [...CHART_LENSES.flatMap((l) => LENS_PALETTES[l]), LENS_MISSING]) {
      expect(isAlarmScarlet(c.cloth), c.cloth).toBe(false);
      expect(inWarmHueGuard(c.cloth), c.cloth).toBe(false);
    }
  });

  it("keeps every class apart without hue: a distinct value AND a distinct motif; the missing washi plain and lightest", () => {
    for (const lens of CHART_LENSES) {
      const p = LENS_PALETTES[lens];
      expect(new Set(p.map((c) => c.motif)).size, lens).toBe(p.length);
      for (const c of p) expect(c.motif >= 0 && c.motif < SAIL_MOTIFS.length, `${lens} ${c.key}`).toBe(true);
      const lum = p.map((c) => relLum(c.cloth)).sort((a, b) => a - b);
      for (let k = 1; k < lum.length; k++) expect(lum[k] - lum[k - 1], `${lens} luminance step ${k}`).toBeGreaterThan(0.04);
      expect(relLum(LENS_MISSING.cloth) - lum[lum.length - 1], lens).toBeGreaterThan(0.1);
      expect(new Set(p.map((c) => c.key)).size).toBe(p.length);
    }
    expect(LENS_MISSING.motif).toBe(-1);
  });

  it("prints a legend (the lens's DOM twin): every class in order, then the missing washi", () => {
    for (const lens of CHART_LENSES) {
      const legend = lensLegend(lens);
      expect(legend.map((r) => r.key)).toEqual([...LENS_PALETTES[lens].map((c) => c.key), "missing"]);
      for (const r of legend) {
        expect(r.label.length, r.key).toBeGreaterThan(5);
        expect(r.motif === "plain" || (SAIL_MOTIFS as readonly string[]).includes(r.motif)).toBe(true);
      }
      expect(legend.at(-1)).toMatchObject({ key: "missing", motif: "plain", cloth: LENS_MISSING.cloth });
    }
  });
});

describe("P2-A woodblock chart lenses: readings", () => {
  it("grade: the letter while safety grades are current; NR, unknown or stale grades are missing, never a grade", () => {
    for (const [g, k] of [["A+", "A"], ["A-", "A"], ["B", "B"], ["C+", "C"], ["D", "D"], ["F", "F"]] as const) expect(lensClassKey("grade", boat({ grade: g }), ev())).toBe(k);
    for (const g of ["NR", null, "", "E"]) expect(lensClassKey("grade", boat({ grade: g }), ev()), String(g)).toBeNull();
    expect(lensClassKey("grade", boat(), ev({ truth: truth({ safetyGrades: "stale" }) }))).toBeNull();
  });

  it("tide: 7 d supply change beyond ±1%, steady within; no week-ago amount or a stale fleet: missing", () => {
    const k = (supply: unknown, prev: unknown, t = truth()) => lensClassKey("tide", boat({ supply, supplyPrevWeek: prev }), ev({ truth: t }));
    expect(k(100 * (1 + TIDE_BAND * 2), 100)).toBe("expanding");
    expect(k(100 * (1 - TIDE_BAND * 2), 100)).toBe("contracting");
    expect(k(100.5, 100)).toBe("steady");
    for (const [s, p] of [[null, 100], [100, null], [100, 0], [Number.NaN, 100], [100, undefined]]) expect(k(s, p), `${s}/${p}`).toBeNull();
    expect(k(120, 100, truth({ stablecoins: "stale" }))).toBeNull();
  });

  it("flow: 24 h net over supply beyond ±0.1%, only from a complete, fresh, current window", () => {
    const model = (rows: unknown[], flows: Record<string, unknown> = {}, states: Record<string, string> = {}) =>
      lensEvidence({ truth: truth(states), readings: { flows: { hourly: [], coins: rows, net24hUsd: 0, scope: [], stale: false, available: true, ...flows } as never } });
    const k = (e: LensEvidence, supply = 100e6) => lensClassKey("flow", boat({ supply }), e);
    expect(k(model([flowRow("coin", 100e6 * FLOW_BAND * 3)]))).toBe("inflow");
    expect(k(model([flowRow("coin", -100e6 * FLOW_BAND * 3)]))).toBe("outflow");
    expect(k(model([flowRow("coin", 1000)]))).toBe("balanced");
    // incomplete windows, partial coverage, a missing row, stale or unavailable flows, a stale endpoint: missing
    expect(k(model([flowRow("coin", 1e9, { valuation: { window24h: { completeness: "partial" } } })]))).toBeNull();
    expect(k(model([flowRow("coin", 1e9, { coverage: { status: "full", has24hWindow: true, isPartial: true } })]))).toBeNull();
    expect(k(model([flowRow("coin", 1e9, { coverage: { status: "lagging", has24hWindow: true, isPartial: false } })]))).toBeNull();
    expect(k(model([flowRow("coin", null)]))).toBeNull();
    expect(k(model([flowRow("other", 1e9)]))).toBeNull();
    expect(k(model([flowRow("coin", 1e9)], { stale: true }))).toBeNull();
    expect(k(model([flowRow("coin", 1e9)], { available: false }))).toBeNull();
    expect(k(model([flowRow("coin", 1e9)], {}, { mintBurn: "stale" }))).toBeNull();
    expect(k(model([flowRow("coin", 1e9)], {}, { stablecoins: "stale" }))).toBeNull();
    expect(k(model([flowRow("coin", 1e9)]), 0)).toBeNull();
    expect(net24h(flowRow("coin", 5) as never)).toBe(5);
  });

  it("chain: the Herfindahl concentration of reported chain shares; none reported or a stale fleet: missing", () => {
    const k = (shares: number[], t = truth()) => lensClassKey("chain", boat({ chainShares: shares.map((share, i) => ({ chain: `c${i}`, share, usd: share })) }), ev({ truth: t }));
    expect(k([1])).toBe("concentrated");
    expect(k([0.9, 0.1])).toBe("concentrated");
    expect(k([0.6, 0.4])).toBe("mixed");
    expect(k([0.25, 0.25, 0.25, 0.25])).toBe("spread");
    expect(CHAIN_SPREAD).toBeLessThan(CHAIN_CONCENTRATED);
    expect(k([])).toBeNull();
    expect(k([0, 0])).toBeNull();
    expect(k([1], truth({ stablecoins: "stale" }))).toBeNull();
  });

  it("inks a missing reading plain washi grey, the same object every time (no per-boat allocation once warm)", () => {
    const a = lensInk("grade", boat({ grade: "NR" }), ev()), b = lensInk("grade", boat({ grade: null }), ev());
    expect(a).toBe(b);
    expect(a).toMatchObject({ missing: true, key: "missing", motif: -1, cloth: LENS_MISSING.cloth });
    expect(lensInk("grade", boat({ grade: "A" }), ev())).toBe(lensInk("grade", boat({ grade: "A-" }), ev()));
    expect(lensInk("grade", boat({ grade: "F" }), ev())).toMatchObject({ missing: false, key: "F", dark: true });
  });
});

describe("P2-A woodblock chart lenses: the paint", () => {
  const base = () => { const p = new Float32Array(24); p.set([0.1, 0.2, 0.3, 1, 0.5, 0.5, 0.5, 1, 0.4, 0.4, 0.4, 7], 0); p.set([0.9, 0.1, 0.1, 3, 0.2, 0.2, 0.2, 5], 16); return p; };
  it("re-inks the topside (only where she wears a livery) and the cloth; the v3 press keeps the motif, the missing washi is plain", () => {
    const ink = lensInk("tide" as ChartLens, boat({ supply: 120e6 }), ev());
    const p = inkPaint(base(), ink, true);
    expect(Array.from(p.slice(0, 3))).toEqual(Array.from(new Float32Array(ink.hull3)));
    expect(Array.from(p.slice(16, 19))).toEqual(Array.from(new Float32Array(ink.cloth3)));
    expect(p[19]).toBe(3);
    expect(p[23] % 8).toBe(ink.motif);
    expect(p[11]).toBe(7); // the deck texel's phase is untouched
    // the v2 press: dyed canvas (mode 1), no motif
    const v2 = inkPaint(base(), ink, false);
    expect(v2[19]).toBe(1);
    expect(Array.from(v2.slice(20, 24))).toEqual([0, 0, 0, 0]);
    // missing: plain washi, mode 1
    const miss = inkPaint(base(), lensInk("tide", boat({ supplyPrevWeek: null }), ev()), true);
    expect(miss[19]).toBe(1);
    // a hull without a livery (a titan) keeps her kit topside
    const titan = base(); titan[7] = 0;
    expect(Array.from(inkPaint(titan, ink, true).slice(0, 3))).toEqual(Array.from(new Float32Array([0.1, 0.2, 0.3])));
  });
});

it("includes both exact one-percent boundaries in the steady tide band", () => {
  for (const supply of [99, 101]) expect(lensClassKey("tide", boat({ supply, supplyPrevWeek: 100 }), ev())).toBe("steady");
});
