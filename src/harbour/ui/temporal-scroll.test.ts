import { describe, expect, it } from "vitest";
import type { PsiArchiveDay } from "../model/types";
import { inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";
import { PSI_INK } from "./bits";
import {
  ARCHIVE_INK, ARCHIVE_UNRECORDED, archiveStamp, bandLine, componentRows, methodologyBreaks, PLAY_MS, playStep, scrollProfile, spanLine, stepIndex, utcDay,
} from "./temporal-scroll";

const D0 = Date.UTC(2026, 11, 1) / 1000;
const day = (i: number, o: Partial<PsiArchiveDay> = {}): PsiArchiveDay => ({ date: D0 + i * 86400, score: 80 + i, band: "STEADY", components: null, methodologyVersion: "v1", ...o });

describe("P3-A Emakimono roll helpers", () => {
  it("stamps every archived day unmistakably, in UTC", () => {
    expect(utcDay(D0)).toBe("2026-12-01");
    expect(archiveStamp(D0 + 86399)).toBe("ARCHIVE · 2026-12-01 UTC");
    expect(spanLine([day(0), day(29)])).toBe("2 days · 2026-12-01 → 2026-12-30 UTC");
    expect(spanLine([day(0)])).toBe("1 day · 2026-12-01 UTC");
    expect(spanLine([])).toBe("No dated observations");
  });

  it("prints archival inks: never the live band inks, never One Scarlet", () => {
    for (const [band, ink] of Object.entries(ARCHIVE_INK)) {
      expect(isAlarmScarlet(ink), band).toBe(false);
      expect(inWarmHueGuard(ink), band).toBe(false);
      expect(ink).not.toBe(PSI_INK[band]);
    }
    expect(isAlarmScarlet(ARCHIVE_UNRECORDED)).toBe(false);
    expect(bandLine(null)).toBe("Band not recorded");
    expect(bandLine("FRACTURE")).toBe("Fracture");
  });

  it("marks methodology breaks (an unknown methodology counts as one)", () => {
    expect(methodologyBreaks([day(0), day(1), day(2, { methodologyVersion: "v2" }), day(3, { methodologyVersion: null }), day(4, { methodologyVersion: null })])).toEqual([2, 3]);
    const p = scrollProfile([day(0), day(1), day(2, { methodologyVersion: "v2" })], 100, 50);
    expect(p.runs).toHaveLength(2);
    expect(p.x).toEqual([0, 50, 100]);
    expect(p.y[0]).toBeCloseTo(50 - 0.8 * 50, 6);
  });

  it("steps by keyboard within bounds and plays forward without looping", () => {
    expect(stepIndex(3, "ArrowLeft", 10)).toBe(2);
    expect(stepIndex(9, "ArrowRight", 10)).toBe(9);
    expect(stepIndex(3, "Home", 10)).toBe(0);
    expect(stepIndex(3, "End", 10)).toBe(9);
    expect(stepIndex(3, "PageUp", 10)).toBe(9);
    expect(stepIndex(3, "PageDown", 10)).toBe(0);
    expect(stepIndex(3, "x", 10)).toBeNull();
    expect(stepIndex(0, "End", 0)).toBeNull();
    expect(playStep(7, 10)).toEqual({ index: 8, done: false });
    expect(playStep(8, 10)).toEqual({ index: 9, done: true });
    expect(playStep(9, 10)).toEqual({ index: 9, done: true });
    expect(PLAY_MS.reduced).toBeGreaterThan(PLAY_MS.normal);
  });

  it("reads a day's components as points moved; unrecorded components are omitted, not zero", () => {
    expect(componentRows(null)).toEqual([]);
    expect(componentRows({ severity: 2, breadth: 1, stressBreadth: null, trend: 0.5 }).map((r) => [r.key, r.pts])).toEqual([["severity", -2], ["breadth", -1], ["trend", 0.5]]);
  });
});
