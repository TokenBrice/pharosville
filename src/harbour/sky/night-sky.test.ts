import { describe, expect, it } from "vitest";
import { seasonalKeyHour } from "../engine/time-of-day";
import { applySkyPalette, createSkyPaletteUniforms } from "./palette";
import { milkyWayFootTh, milkyWayTiltDeg } from "./night-sky";

it("fades even new-moon stars out by seasonal sunrise and preserves the night sky", () => {
  const u = createSkyPaletteUniforms();
  for (const [rise, set] of [[5, 21], [6, 19.85], [7.5, 16.5]]) {
    const stars = (hour: number) => {
      applySkyPalette(seasonalKeyHour(hour, rise, set), u);
      return u.uSkyK.value.w * 1.45;
    };
    expect(stars(0)).toBeGreaterThan(1);
    expect(stars(rise - 0.5)).toBeGreaterThan(stars(rise - 0.1));
    for (const hour of [rise, rise + 0.2, rise + 1, 12]) expect(stars(hour)).toBe(0);
  }
});


describe("E23 night sky projection: the river crosses the camera band", () => {
  it("leans 35–60° and turns with the clock through the night", () => {
    let last = Infinity;
    for (let h = 19; h <= 29; h += 0.5) {
      const tilt = milkyWayTiltDeg(h % 24);
      expect(tilt).toBeGreaterThanOrEqual(35);
      expect(tilt).toBeLessThanOrEqual(60);
      expect(tilt).toBeLessThanOrEqual(last);
      last = tilt;
    }
    expect(milkyWayTiltDeg(19)).toBe(60);
    expect(milkyWayTiltDeg(5)).toBe(35);
  });

  it("enters at the horizon inside the frame and leaves through the frame top, away from the hero's side", () => {
    for (const halfDeg of [20, 23, 30]) for (const visTop of [3, 5, 8]) for (let h = 19; h <= 29; h += 1) {
      const t = h % 24, foot = milkyWayFootTh(t), lean = (milkyWayTiltDeg(t) * Math.PI) / 180;
      const top = foot + visTop / Math.tan(lean);
      expect(Math.abs(foot)).toBeLessThan(halfDeg);
      expect(Math.abs(top)).toBeLessThan(halfDeg);
      expect(foot).toBeGreaterThan(0);         // the Pharos and the moon's station stand left of centre
    }
  });

});
