import { describe, expect, it, vi } from "vitest";
import type { PsiArchiveDay } from "../model/types";
import type { VisitMark } from "./harbour-report/digest";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { COLOPHON, paintRevolution, revolutionColophon, revolutionFileName, revolutionPlan, REVOLUTION_SIZE } from "./one-revolution";

const D0 = Date.UTC(2026, 11, 1) / 1000;
const days: PsiArchiveDay[] = [0, 1, 2, 3].map((i) => ({ date: D0 + i * 86400, score: 90 - i * 20, band: i === 3 ? null : "STEADY", components: null, methodologyVersion: "v1" }));
const mark = (ms: number, complete = true): VisitMark => ({ savedAt: ms, psi: { score: 71.2, method: "v1", complete, date: ms / 1000 }, supply: { usd: 1, complete: 1, coins: 1 }, pegMethod: "p", offPeg: [] });

describe("P3-A One Revolution of the Middle Sea", () => {
  it("lays one equal slit per recorded day and places remembered visits by time, dropping those outside the span", () => {
    const plan = revolutionPlan(days, [mark(D0 * 1000 + 86400e3 * 2), mark(D0 * 1000 - 1), mark(D0 * 1000 + 86400e3 * 10)], 400, 100);
    expect(plan.strips.map((s) => [s.x, s.w, s.label])).toEqual([[0, 100, "2026-12-01"], [100, 100, "2026-12-02"], [200, 100, "2026-12-03"], [300, 100, "2026-12-04"]]);
    // a more stressed day climbs the sky
    expect(plan.strips[3].horizon).toBeGreaterThan(plan.strips[0].horizon);
    expect(plan.ticks).toHaveLength(1);
    expect(plan.ticks[0].x).toBeCloseTo(200, 6);
    expect(plan.ticks[0].label).toBe("Visit 2026-12-03 00:00 UTC · PSI 71.2");
    expect(revolutionPlan(days, [mark(D0 * 1000 + 3600e3, false)]).ticks[0].label).toMatch(/\(qualified\)$/);
    for (const s of plan.strips) expect(isAlarmScarlet(s.ink)).toBe(false);
  });

  it("places visits strictly inside their matching UTC day strip across multi-day gaps and drops marks on missing days", () => {
    // Recorded days: Dec 1 (noon observation) and Dec 4 (2-day gap on Dec 2 & 3)
    const gapped: PsiArchiveDay[] = [
      { date: D0 + 12 * 3600, score: 88, band: "STEADY", components: null, methodologyVersion: "v1" },
      { date: D0 + 3 * 86400 + 12 * 3600, score: 70, band: "TREMOR", components: null, methodologyVersion: "v1" },
    ];
    const plan = revolutionPlan(gapped, [
      mark(D0 * 1000 + 6 * 3600e3),                // Dec 1 06:00 UTC -> strip 0 at 25% of slit (50)
      mark(D0 * 1000 + 86400e3 + 12 * 3600e3),     // Dec 2 12:00 UTC -> missing day: excluded!
      mark(D0 * 1000 + 3 * 86400e3 + 18 * 3600e3), // Dec 4 18:00 UTC -> strip 1 at 75% of slit (350)
    ], 400, 100);
    expect(plan.strips.map((s) => s.label)).toEqual(["2026-12-01", "2026-12-04"]);
    expect(plan.ticks).toHaveLength(2);
    expect(plan.ticks[0].x).toBeCloseTo(50, 6);
    expect(plan.ticks[1].x).toBeCloseTo(350, 6);
  });

  it("is stamped as an archive composite with its span, UTC composition time and source freshness", () => {
    const plan = revolutionPlan(days, []);
    const lines = revolutionColophon(plan, Date.UTC(2026, 11, 20, 9, 30), "current, 2 min old");
    expect(lines[0]).toBe(COLOPHON);
    expect(lines[0]).toBe("ARCHIVE / COMPOSITE — NOT A SINGLE LIVE FRAME");
    expect(lines[1]).toBe("4 recorded days · 2026-12-01 → 2026-12-04 UTC · 0 remembered visits");
    expect(lines[2]).toBe("Composed 2026-12-20 09:30 UTC · PSI source: current, 2 min old");
    expect(revolutionFileName(plan)).toBe("pharosville-one-revolution-2026-12-01_2026-12-04.png");
    expect(revolutionPlan([], []).strips).toEqual([]);
    expect(revolutionFileName(revolutionPlan([], []))).toBe("pharosville-one-revolution.png");
  });

  it("paints the colophon onto the sheet itself", () => {
    const fillText = vi.fn();
    const g = new Proxy({ fillText }, { get: (t, k) => (k in t ? t[k as keyof typeof t] : typeof k === "string" && /^(fill|stroke)Style|lineWidth|font|globalAlpha$/.test(k) ? undefined : () => {}), set: () => true }) as unknown as CanvasRenderingContext2D;
    const plan = revolutionPlan(days, []);
    paintRevolution(g, plan, revolutionColophon(plan, 0, "stale"));
    expect(fillText.mock.calls.map((c) => c[0])).toContain(COLOPHON);
    expect(REVOLUTION_SIZE.foot).toBeGreaterThan(3 * 17);
  });
});
