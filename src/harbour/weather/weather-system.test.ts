import { describe, expect, it } from "vitest";
import { RAIN_WB_STORM_VALUE, rainAmbientGrade } from "./weather-system";
import { WB_STORM_VALUE } from "../world/woodblock-materials";

describe("S41 rain / splash ambient follows the sky's storm grade and gloom", () => {
  it("mirrors the woodblock storm print value", () => {
    expect(RAIN_WB_STORM_VALUE).toBe(WB_STORM_VALUE);
  });

  it("keeps calm weather and the v2 grade unchanged", () => {
    expect(rainAmbientGrade(0, 0, 0, true)).toBe(1);
    expect(rainAmbientGrade(0, 0, 1, true)).toBe(1);
    for (const g of [0, 0.4, 1]) expect(rainAmbientGrade(1, g, 0, false)).toBeCloseTo(1 - 0.3 * g, 12);
  });

  it("prints v3 DANGER drops 1.5–2× darker than the pre-grade ambient, day and night, monotone in storm and gloom", () => {
    for (const night of [0, 1]) {
      const ratio = rainAmbientGrade(1, 1, night, false) / rainAmbientGrade(1, 1, night, true);
      expect(ratio).toBeGreaterThanOrEqual(1.5);
      expect(ratio).toBeLessThanOrEqual(2.05);
    }
    let last = 2;
    for (let s = 0; s <= 1.0001; s += 0.1) {
      const k = rainAmbientGrade(s, s, 0.5, true);
      expect(k).toBeLessThanOrEqual(last);
      expect(k).toBeGreaterThan(0.25);
      last = k;
    }
    expect(rainAmbientGrade(2, 3, -1, true)).toBe(rainAmbientGrade(1, 1, 0, true));
  });
});
