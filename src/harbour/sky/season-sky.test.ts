import { describe, expect, it } from "vitest";
import { bankReveal, seasonBankShape, seasonHighCloud, seasonSkyUniform, type SkySeasonWeights } from "./season-sky";

const SEASONS: SkySeasonWeights[] = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [0, 0, 0.5, 0.5]];

describe("W10 seasonal sky: shapes only, cover stays DEWS", () => {
  it("keeps every bank's painted area in every season (no season looks cloudier)", () => {
    for (const w of SEASONS) for (const near of [0, 0.5, 1]) for (const calm of [0, 0.5, 1]) {
      const s = seasonBankShape({ w: 12, h: 3 }, w, near, calm);
      expect(s.w * s.h).toBeCloseTo(36, 6);
    }
  });

  it("summer towers, winter lies flat", () => {
    const summer = seasonBankShape({ w: 12, h: 3 }, [0, 1, 0, 0], 1), winter = seasonBankShape({ w: 12, h: 3 }, [0, 0, 0, 1], 1);
    expect(summer.h).toBeGreaterThan(3);
    expect(winter.h).toBeLessThan(3);
  });

  it("calm weather shortens the autumn's long low banks (shape only)", () => {
    const stormy = seasonBankShape({ w: 12, h: 3 }, [0, 0, 1, 0], 1, 0), calm = seasonBankShape({ w: 12, h: 3 }, [0, 0, 1, 0], 1, 1);
    expect(calm.w).toBeLessThan(stormy.w);
    expect(calm.w * calm.h).toBeCloseTo(stormy.w * stormy.h, 6);
  });

  it("the cover a DEWS level reveals is identical in every season", () => {
    // the reveal takes no season; equal DEWS → equal cover → equal total painted area
    for (const cover of [0.15, 0.37, 0.59, 0.81, 1]) {
      const area = (w: SkySeasonWeights) => [0, 1, 2, 3, 4, 5, 6, 7].reduce((sum, slot) => {
        const s = seasonBankShape({ w: 10 + slot, h: 2 + slot * 0.3 }, w, slot / 7);
        return sum + bankReveal(cover, slot, 8) * s.w * s.h;
      }, 0);
      const a0 = area(SEASONS[0]);
      for (const w of SEASONS) expect(area(w)).toBeCloseTo(a0, 6);
    }
  });
});

describe("P1-08 the dome's live season uniform (uSeasonSky): shape and pigment only", () => {
  it("passes each layer's area-kept bank stretch, the autumn mackerel and the winter share", () => {
    for (const w of SEASONS) for (const calm of [0, 1]) {
      const [mid, high, mackerel, winter] = seasonSkyUniform(w, calm);
      // the dome stretches a bank w × s and h ÷ s: the same shape the painted banks take (area kept)
      expect(mid).toBeCloseTo(seasonBankShape({ w: 1, h: 1 }, w, 1, calm).w, 12);
      expect(high).toBeCloseTo(seasonBankShape({ w: 1, h: 1 }, w, 0, calm).w * Math.sqrt(seasonHighCloud(w)[0]), 12);
      expect(mackerel).toBe(w[2]);
      expect(winter).toBe(w[3]);
      // gentle stretches only: every bank stays inside its cell (the dome's containment holds for 0.8..1.25)
      for (const s of [mid, high]) { expect(s).toBeGreaterThanOrEqual(0.8); expect(s).toBeLessThanOrEqual(1.25); }
    }
    // summer towers (narrower, taller), winter lies long and flat, calm shortens the autumn runs
    expect(seasonSkyUniform([0, 1, 0, 0])[0]).toBeLessThan(1);
    expect(seasonSkyUniform([0, 0, 0, 1])[0]).toBeGreaterThan(1);
    expect(seasonSkyUniform([0, 0, 1, 0], 1)[0]).toBeLessThan(seasonSkyUniform([0, 0, 1, 0], 0)[0]);
  });

  it("keeps a blended season near the neutral bank shape", () => {
    const [mid, high] = seasonSkyUniform([0.25, 0.25, 0.25, 0.25]);
    expect(Math.abs(mid - 1)).toBeLessThan(0.15);
    expect(Math.abs(high - 1)).toBeLessThan(0.15);
  });
});
