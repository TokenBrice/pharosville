import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrameState } from "../engine/types";
import { PH_ANCHORED } from "../sim/sim";
import { LENS_MISSING, type ChartLens } from "./chart-lens";
import type { PickingService } from "./fleet-system";
import { fleetFrameFixture, type FleetTruth } from "./fleet-test-harness";
import { linear } from "./livery";
import { FLEET_DATA_TEXELS, FLEET_PAINT_TEXELS } from "./shaders/pose";
import { REEF_BY_BAND } from "./shipcraft";

const frame: FrameState = { delta: 1 / 60, elapsed: 2, nowMs: 0 };

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("location", { search: "", hash: "" });
});
afterEach(() => vi.unstubAllGlobals());

/** One hull at anchor whose DEWS band reads `dews`, under a stress reading in `stress` state. */
function dewsHull(dews: string, stress: string) {
  const truth = { stablecoins: { state: "current" }, pegSummary: { state: "current" }, stress: { state: stress } };
  const f = fleetFrameFixture({ phase: PH_ANCHORED, truth: truth as FleetTruth });
  Object.assign(f.boat.source, { dews });
  const extra = (k: number) => f.data[(f.boat.inst * FLEET_DATA_TEXELS + 3) * 4 + k];
  return { ...f, extra };
}

describe("P2-A FleetSystem writes the shipcraft texel (uFleetData texel 3)", () => {
  it("reefs a DEWS Alert hull's canvas by her band, only on a current stress reading", () => {
    const f = dewsHull("ALERT", "current");
    try {
      f.system.update(frame, f.context);
      expect(f.extra(1)).toBeCloseTo(REEF_BY_BAND.ALERT, 6);
      expect(f.extra(0)).toBe(0); // at anchor: no brace
      expect(f.extra(3)).toBe(0); // no Reserve stencil on a coin's hull
    } finally { f.dispose(); }
    const stale = dewsHull("DANGER", "stale");
    try {
      stale.system.update(frame, stale.context);
      expect(stale.extra(1)).toBe(0); // a stale reading never fakes a storm
    } finally { stale.dispose(); }
  });
});

describe("P2-A chart lenses on FleetSystem and the picking service", () => {
  it("sets, reads back and clears the lens through both doors, a repeat a no-op", () => {
    const f = fleetFrameFixture({ phase: PH_ANCHORED });
    try {
      const picking = (f.system as unknown as { pickingService(): PickingService }).pickingService();
      expect(f.system.chartLens).toBeNull();
      expect(picking.chartLens).toBeNull();
      const lenses: ChartLens[] = ["grade", "tide", "flow", "chain"];
      for (const lens of lenses) {
        picking.setChartLens?.(lens);
        expect(f.system.chartLens).toBe(lens);
        expect(picking.chartLens).toBe(lens);
      }
      f.system.setChartLens(null);
      expect(picking.chartLens).toBeNull();
      expect((f.boat as { lensCover?: unknown }).lensCover).toBeNull();
      f.system.setChartLens(null);
      expect(f.system.chartLens).toBeNull();
    } finally { f.dispose(); }
  });

  it("re-inks her cloth (washi grey with no grade reading) and keeps her phase; clearing restores her own cloth", () => {
    const f = fleetFrameFixture({ phase: PH_ANCHORED });
    try {
      const paint = (f.system as unknown as { paint: Float32Array }).paint;
      const o = f.boat.inst * FLEET_PAINT_TEXELS * 4;
      paint[o + 11] = 0.37;
      f.system.setChartLens("chain"); // installs her own paint first (a lens over nothing is still a re-ink)
      f.system.setChartLens(null);
      const own = Array.from(paint.slice(o + 16, o + 19));
      f.system.setChartLens("grade"); // the fixture's truth carries no safetyGrades reading
      const grey = linear(LENS_MISSING.cloth);
      expect(own.reduce((d, v, k) => d + Math.abs(v - grey[k]), 0)).toBeGreaterThan(0.01); // a real change, not her own cloth
      for (let k = 0; k < 3; k++) expect(paint[o + 16 + k]).toBeCloseTo(grey[k], 6);
      expect(paint[o + 11]).toBeCloseTo(0.37, 6);
      expect((f.boat as { lensCover?: { r: number } | null }).lensCover?.r).toBeCloseTo(grey[0], 6);
      f.system.setChartLens(null);
      expect(Array.from(paint.slice(o + 16, o + 19))).toEqual(own);
      expect(paint[o + 11]).toBeCloseTo(0.37, 6);
    } finally { f.dispose(); }
  });
});
