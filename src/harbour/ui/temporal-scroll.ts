import type { ConditionBand, PsiArchiveDay, PsiComponentsReading } from "../model/types";

/**
 * P3-A the 30-Day Emakimono Sounding Roll: pure helpers. The roll scrubs the dated PSI observations the feed already
 * carries (≤ 30 days, `readings.psiArchive`). Every day it shows is ARCHIVE, stamped as such, printed on proof paper in
 * an archival ink ramp that never uses the live band inks (and never One Scarlet): an archived day can never be
 * mistaken for the live market.
 */

/** "2026-12-20" for an epoch-seconds observation (UTC). */
export function utcDay(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

/** The roll's stamp: "ARCHIVE · 2026-12-20 UTC". */
export function archiveStamp(sec: number): string {
  return `ARCHIVE · ${utcDay(sec)} UTC`;
}

/** Warm archival proof paper with a complete light-ink token set (holds >= 7:1 contrast even in Night palette). */
export const ARCHIVE_PROOF_STYLE = {
  background: "#efe4cc", color: "#221d16",
  "--paper": "#efe4cc", "--paper-2": "#e6d8bc", "--paper-3": "#dccaa8", "--face": "#f7efe1",
  "--ink": "#221d16", "--ink-2": "#3b342a", "--ink-3": "#504639", "--brass-ink": "#58421b",
  "--rule": "#8a7a5f", "--neat": "#5b4a7a", "--edge": "#7d6d52", "--link": "#22466b", "--focus": "#5b4a7a",
} as React.CSSProperties;

/** Archival inks (muted, never the live PSI inks, never scarlet): indigo-teal through umber to sumi. */
export const ARCHIVE_INK: Readonly<Record<ConditionBand, string>> = {
  BEDROCK: "#3d6b6a",
  STEADY: "#5f7f55",
  TREMOR: "#a08a4a",
  FRACTURE: "#8f6a3c",
  CRISIS: "#6b5240",
  MELTDOWN: "#3a3430",
};
/** An unrecorded band prints in plain proof grey. */
export const ARCHIVE_UNRECORDED = "#8a8578";

export function bandLine(band: ConditionBand | null): string {
  return band ? band.charAt(0) + band.slice(1).toLowerCase() : "Band not recorded";
}

/** Indices where the methodology changes from the day before (unknown counts as a change): a break in comparability. */
export function methodologyBreaks(days: readonly PsiArchiveDay[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < days.length; i++) if (days[i].methodologyVersion !== days[i - 1].methodologyVersion) out.push(i);
  return out;
}

/** Keyboard stepping over n days: arrows ±1, PageUp/PageDown ±7, Home/End. null for any other key. */
export function stepIndex(i: number, key: string, n: number): number | null {
  if (n <= 0) return null;
  const clamp = (v: number) => Math.max(0, Math.min(n - 1, v));
  switch (key) {
    case "ArrowLeft": case "ArrowDown": return clamp(i - 1);
    case "ArrowRight": case "ArrowUp": return clamp(i + 1);
    case "PageDown": return clamp(i - 7);
    case "PageUp": return clamp(i + 7);
    case "Home": return 0;
    case "End": return n - 1;
    default: return null;
  }
}

/** Play steps forward one day at a time and stops at the last (it never loops on its own). */
export function playStep(i: number, n: number): { index: number; done: boolean } {
  const index = Math.min(n - 1, i + 1);
  return { index, done: index >= n - 1 };
}
/** Stepping cadence (ms per day): slower and transition-free under reduced motion. */
export const PLAY_MS = { normal: 900, reduced: 1800 } as const;

interface ComponentRow { key: keyof PsiComponentsReading; label: string; pts: number }
/** A day's components as points moved (deductions negative, the trend signed); [] when not recorded. */
export function componentRows(c: PsiComponentsReading | null): ComponentRow[] {
  if (!c) return [];
  const rows: Array<[keyof PsiComponentsReading, string, number | null]> = [
    ["severity", "Severity", c.severity == null ? null : -c.severity],
    ["breadth", "Breadth", c.breadth == null ? null : -c.breadth],
    ["stressBreadth", "Stress breadth", c.stressBreadth == null ? null : -c.stressBreadth],
    ["trend", "Trend", c.trend],
  ];
  return rows.flatMap(([key, label, pts]) => (pts == null ? [] : [{ key, label, pts }]));
}

/**
 * The woodblock scroll profile: score (0..100, up) along the days, as one SVG polyline per comparable run (a
 * methodology break lifts the brush), in a w × h box.
 */
export function scrollProfile(days: readonly PsiArchiveDay[], w: number, h: number): { runs: string[]; x: number[]; y: number[] } {
  const n = days.length;
  const x = days.map((_, i) => (n <= 1 ? w / 2 : (i / (n - 1)) * w));
  const y = days.map((d) => h - (Math.max(0, Math.min(100, d.score)) / 100) * h);
  const breaks = new Set(methodologyBreaks(days));
  const runs: string[] = [];
  let run: string[] = [];
  days.forEach((_, i) => {
    if (breaks.has(i) && run.length) { runs.push(run.join(" ")); run = []; }
    run.push(`${x[i].toFixed(1)},${y[i].toFixed(1)}`);
  });
  if (run.length) runs.push(run.join(" "));
  return { runs, x, y };
}

/** The roll's span line: "30 days · 2026-11-21 → 2026-12-20 UTC" (or the single day). */
export function spanLine(days: readonly PsiArchiveDay[]): string {
  if (!days.length) return "No dated observations";
  const a = utcDay(days[0].date), b = utcDay(days.at(-1)!.date);
  return a === b ? `1 day · ${a} UTC` : `${days.length} days · ${a} → ${b} UTC`;
}
