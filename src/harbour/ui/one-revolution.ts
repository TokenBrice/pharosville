import type { ConditionBand, PsiArchiveDay } from "../model/types";
import type { VisitMark } from "./harbour-report/digest";
import { ARCHIVE_INK, ARCHIVE_UNRECORDED, utcDay } from "./temporal-scroll";

/**
 * P3-A One Revolution of the Middle Sea: pure helpers for the opt-in slit-scan woodblock panorama. It composes, on
 * explicit request only, one vertical woodblock strip per recorded PSI day (`readings.psiArchive`) and a brass tick for
 * each visit this browser remembered (`pharosville.reading.v2` visit marks), on one UTC time axis. The print is an
 * ARCHIVE COMPOSITE, stamped with its span, its UTC times and its sources' freshness, never a single live frame.
 */
export const COLOPHON = "ARCHIVE / COMPOSITE — NOT A SINGLE LIVE FRAME";
export const REVOLUTION_SIZE = { w: 1200, h: 360, foot: 64 } as const;

export interface RevolutionStrip { date: number; x: number; w: number; score: number; band: ConditionBand | null; ink: string; horizon: number; label: string }
export interface RevolutionTick { savedAt: number; x: number; score: number; label: string; comparable: boolean }
export interface RevolutionPlan { strips: RevolutionStrip[]; ticks: RevolutionTick[]; fromMs: number | null; toMs: number | null }

const DAY_S = 86400;
const DAY_MS = 86400_000;
const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * Lay the strips (one equal slit per recorded UTC calendar day, oldest left, latest row per UTC day if duplicated)
 * and the visit ticks placed strictly inside their matching recorded UTC day strip (marks on missing days or outside
 * the recorded days are excluded, never misplaced across gaps).
 */
export function revolutionPlan(days: readonly PsiArchiveDay[], marks: readonly VisitMark[], w: number = REVOLUTION_SIZE.w, h: number = REVOLUTION_SIZE.h): RevolutionPlan {
  if (!days.length) return { strips: [], ticks: [], fromMs: null, toMs: null };
  const byDay = new Map<number, PsiArchiveDay>();
  for (const d of days) {
    const dk = Math.floor(d.date / DAY_S);
    const prev = byDay.get(dk);
    if (!prev || d.date >= prev.date) byDay.set(dk, d);
  }
  const ordered = [...byDay.entries()].sort((a, b) => a[0] - b[0]);
  const slit = w / ordered.length;
  const dayIndex = new Map<number, number>();
  const strips = ordered.map(([dk, d], i) => {
    dayIndex.set(dk, i);
    return {
      date: d.date, x: i * slit, w: slit, score: d.score, band: d.band, ink: d.band ? ARCHIVE_INK[d.band] : ARCHIVE_UNRECORDED,
      // the score sets the horizon: a calmer sea rides lower, a stressed one climbs the sky
      horizon: h * (0.35 + 0.45 * (1 - Math.max(0, Math.min(100, d.score)) / 100)),
      label: utcDay(dk * DAY_S),
    };
  });
  const firstDay = ordered[0][0], lastDay = ordered.at(-1)![0];
  const fromMs = firstDay * DAY_MS, toMs = (lastDay + 1) * DAY_MS;
  const ticks: RevolutionTick[] = [];
  for (const m of marks) {
    const dk = Math.floor(m.savedAt / DAY_MS);
    const idx = dayIndex.get(dk);
    if (idx == null) continue;
    const frac = Math.max(0, Math.min(1, (m.savedAt - dk * DAY_MS) / DAY_MS));
    ticks.push({
      savedAt: m.savedAt, x: (idx + frac) * slit, score: m.psi.score, comparable: m.psi.complete,
      label: `Visit ${iso(m.savedAt)} · PSI ${m.psi.score.toFixed(1)}${m.psi.complete ? "" : " (qualified)"}`,
    });
  }
  return { strips, ticks, fromMs, toMs };
}

/** The colophon lines printed on the sheet and in its DOM twin. */
export function revolutionColophon(plan: RevolutionPlan, composedAtMs: number, freshness: string): string[] {
  const span = plan.fromMs == null || plan.toMs == null ? "no recorded days" : `${utcDay(plan.fromMs / 1000)} → ${utcDay(plan.toMs / 1000 - 86400)} UTC`;
  return [COLOPHON, `${plan.strips.length} recorded days · ${span} · ${plan.ticks.length} remembered ${plan.ticks.length === 1 ? "visit" : "visits"}`,
    `Composed ${iso(composedAtMs)} · PSI source: ${freshness}`];
}

export function revolutionFileName(plan: RevolutionPlan): string {
  return plan.fromMs == null ? "pharosville-one-revolution.png"
    : `pharosville-one-revolution-${utcDay(plan.fromMs / 1000)}_${utcDay(plan.toMs! / 1000 - 86400)}.png`;
}

/** Paint the panorama on a 2D context (sky ink, a wave-cut sea, the slits' rules, ticks and the colophon). */
export function paintRevolution(g: CanvasRenderingContext2D, plan: RevolutionPlan, colophon: readonly string[]): void {
  const { w, h, foot } = REVOLUTION_SIZE;
  g.fillStyle = "#efe4cc";
  g.fillRect(0, 0, w, h + foot);
  for (const s of plan.strips) {
    g.globalAlpha = 0.85;
    g.fillStyle = s.ink;
    g.fillRect(s.x, 0, s.w + 0.5, s.horizon);
    g.globalAlpha = 1;
    g.fillStyle = "#2b4a63";
    g.fillRect(s.x, s.horizon, s.w + 0.5, h - s.horizon);
    g.strokeStyle = "rgba(239,228,204,0.55)";
    g.lineWidth = 1.2;
    for (let y = s.horizon + 10; y < h - 4; y += 14) {
      g.beginPath();
      g.moveTo(s.x + 2, y);
      g.quadraticCurveTo(s.x + s.w / 2, y - 5, s.x + s.w - 2, y);
      g.stroke();
    }
    g.strokeStyle = "rgba(47,42,34,0.6)";
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(s.x + 0.5, 0); g.lineTo(s.x + 0.5, h); g.stroke();
  }
  g.strokeStyle = "#b8963f";
  g.lineWidth = 2;
  for (const t of plan.ticks) { g.beginPath(); g.moveTo(t.x, 6); g.lineTo(t.x, h - 6); g.stroke(); }
  g.fillStyle = "#2f2a22";
  g.font = "600 13px serif";
  colophon.forEach((line, i) => g.fillText(line, 12, h + 20 + i * 17));
  g.strokeStyle = "#5b4a7a";
  g.lineWidth = 2;
  g.strokeRect(1, 1, w - 2, h + foot - 2);
}
