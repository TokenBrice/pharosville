import { describe, expect, it } from "vitest";
import { ACCEL, buildPath, evalLeg, IO_LOA, IO_S, IO_T, legTiming, newLegTiming } from "./path";

describe("degenerate paths", () => {
  it("fillets a path with repeated points as if they were not there, and stays finite", () => {
    const clean = buildPath([[0, 0], [0, 60], [60, 60]], 13), doubled = buildPath([[0, 0], [0, 0], [0, 60], [0, 60], [60, 60], [60, 60]], 13);
    expect(doubled.length).toBeCloseTo(clean.length, 6);
    for (const p of [doubled, buildPath([[5, 5], [5, 5]], 13), buildPath([[5, 5], [5, 5], [5, 5]], 13)]) {
      expect(p.n).toBeGreaterThan(1);
      expect(Number.isFinite(p.length)).toBe(true);
      expect([...p.pts, ...p.hdg, ...p.q].every(Number.isFinite)).toBe(true);
    }
  });
});

describe("a voyage begun too fast for the water left", () => {
  it.each([8, 20, 60])("brakes all the way over %i m: never overshoots, never sails astern of itself", (metres) => {
    const path = buildPath([[0, 0], [0, metres]], 13);
    path.underway = true;
    const speed = 6;
    const tm = legTiming(path, 5, 13, newLegTiming(), 0, 0, false, speed);
    const out = new Float64Array(16); out[IO_LOA] = 13;
    let s = 0, v = Infinity;
    for (let k = 0; k <= 400; k++) {
      out[IO_T] = (tm.tf * k) / 400; evalLeg(path, tm, out);
      expect(out[IO_S]).toBeGreaterThanOrEqual(s - 1e-6);
      expect(out[IO_S]).toBeLessThanOrEqual(path.length + 1e-6);
      if ((speed / path.vrel[0]) ** 2 / (2 * ACCEL) >= tm.lf) { expect(out[3]).toBeLessThanOrEqual(v + 1e-6); v = out[3]; }
      s = out[IO_S];
    }
    expect(s).toBeCloseTo(path.length, 4);
  });
});
