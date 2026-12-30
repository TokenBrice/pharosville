import { describe, expect, it } from "vitest";
import { ALMANAC_KIGO, almanacSeason, moonName, moonPhaseAt, SYNODIC_DAYS, tideFor, watchAlmanac } from "./almanac";
import { monthRemembranceToday, yearsSince } from "./anniversary";

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 9);

describe("the Watch Almanac", () => {
  it("is deterministic per calendar day (seeded by the date alone)", () => {
    const a = watchAlmanac(day(2026, 12, 20)), b = watchAlmanac(new Date(2026, 11, 20, 23, 30));
    expect(a).toEqual(b);
    expect(a.dateKey).toBe("2026-12-20");
    expect(ALMANAC_KIGO.winter).toContain(a.kigo);
    const keys = new Set(Array.from({ length: 30 }, (_, i) => watchAlmanac(day(2026, 1, 1 + i)).kigo));
    expect(keys.size).toBeGreaterThan(1);
  });

  it("names the meteorological season of either hemisphere", () => {
    expect(almanacSeason(0)).toBe("winter");
    expect(almanacSeason(3)).toBe("spring");
    expect(almanacSeason(6)).toBe("summer");
    expect(almanacSeason(9)).toBe("autumn");
    expect(almanacSeason(0, true)).toBe("summer");
  });

  it("reads the moon and its tides from the mean synodic month", () => {
    // a known new moon (2000-01-06) and the full moon half a month on
    const nm = Date.UTC(2000, 0, 6, 18, 14);
    expect(moonPhaseAt(nm)).toBeCloseTo(0, 6);
    expect(moonPhaseAt(nm + (SYNODIC_DAYS / 2) * 86_400_000)).toBeCloseTo(0.5, 6);
    expect(moonName(0.01)).toBe("new moon");
    expect(moonName(0.5)).toBe("full moon");
    expect(moonName(0.25)).toBe("first quarter");
    expect(tideFor(0.02)).toBe("spring tides");
    expect(tideFor(0.49)).toBe("spring tides");
    expect(tideFor(0.25)).toBe("neap tides");
    expect(tideFor(0.13)).toBe("middling tides");
  });

  it("follows the ground year: dry in high summer, wet in winter", () => {
    expect(watchAlmanac(day(2026, 8, 1)).dry).toBeGreaterThan(0.9);
    expect(watchAlmanac(day(2026, 1, 15)).dry).toBe(0);
  });

  it("counts calendar days: every hour of a date reads the same year phase, through both DST changes and a leap year", () => {
    for (const [y, m, d] of [[2026, 3, 29], [2026, 3, 30], [2026, 7, 1], [2026, 10, 25], [2026, 10, 26], [2028, 12, 31]] as const) {
      const at = (h: number, min: number) => watchAlmanac(new Date(y, m - 1, d, h, min)).dry;
      expect(at(0, 5), `${y}-${m}-${d}`).toBe(at(23, 55));
    }
  });

  it("groups exact-date anniversaries once per coin and keeps month-only wrecks apart (never a faked day)", () => {
    const wrecks = [
      { id: "a", symbol: "AAA", deathDate: "2022-12-20" },
      { id: "a", symbol: "AAA", deathDate: "2022-12-20" },
      { id: "b", symbol: "BBB", deathDate: "2023-12" },
      { id: "c", symbol: "CCC", deathDate: "2026-12-20" },
      { id: "d", symbol: "DDD", deathDate: "2021-11-20" },
    ];
    const a = watchAlmanac(day(2026, 12, 20), wrecks);
    expect(a.anniversaries).toEqual([{ id: "a", symbol: "AAA", years: 4 }]);
    expect(a.remembered).toEqual([{ id: "b", symbol: "BBB", years: 3 }]);
    expect(a.lines.some((l) => l.includes("Lanterns for AAA (4 years)"))).toBe(true);
    expect(a.lines.some((l) => l.includes("Remembered this month: BBB"))).toBe(true);
    // no market reading appears in it
    expect(a.lines.join(" ")).not.toMatch(/\$|supply|peg|PSI|DEWS/);
  });

  it("month-only remembrance: same month of a later year, never a full date", () => {
    expect(monthRemembranceToday("2023-12", day(2026, 12, 3))).toBe(true);
    expect(monthRemembranceToday("2026-12", day(2026, 12, 3))).toBe(false);
    expect(monthRemembranceToday("2023-11", day(2026, 12, 3))).toBe(false);
    expect(monthRemembranceToday("2023-12-03", day(2026, 12, 3))).toBe(false);
    expect(yearsSince("2020-05", day(2026, 1, 1))).toBe(6);
    expect(yearsSince(null, day(2026, 1, 1))).toBeNull();
  });
});
