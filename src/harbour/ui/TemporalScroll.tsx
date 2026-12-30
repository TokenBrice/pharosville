import { useNativeDialog } from "./use-native-dialog";
import { useEffect, useState } from "react";
import type { PsiArchiveDay } from "../model/types";
import { useUISlice } from "./hooks";
import { MINUS } from "./format";
import {
  ARCHIVE_INK, ARCHIVE_UNRECORDED, archiveStamp, bandLine, componentRows, methodologyBreaks, PLAY_MS, playStep, scrollProfile, spanLine,
  stepIndex, utcDay,
} from "./temporal-scroll";

const W = 560, H = 96;
const signed = (v: number) => `${v < 0 ? MINUS : "+"}${Math.abs(v).toFixed(2)}`;
/** Warm archival proof paper with a complete light-ink token set (holds >= 7:1 contrast even in Night palette). */
export const ARCHIVE_PROOF_STYLE = {
  background: "#efe4cc", color: "#221d16",
  "--paper": "#efe4cc", "--paper-2": "#e6d8bc", "--paper-3": "#dccaa8", "--face": "#f7efe1",
  "--ink": "#221d16", "--ink-2": "#3b342a", "--ink-3": "#504639", "--brass-ink": "#58421b",
  "--rule": "#8a7a5f", "--neat": "#5b4a7a", "--edge": "#7d6d52", "--link": "#22466b", "--focus": "#5b4a7a",
} as React.CSSProperties;
const STAMP = "#5b4a7a";

/**
 * P3-A the 30-Day Emakimono Sounding Roll (lazy chunk): a modal archive of the dated PSI observations. A range slider
 * (arrows, PageUp/PageDown, Home/End) or stepped play scrubs the days; each shows its score, band (or "band not
 * recorded"), its four components when recorded and its methodology, with breaks marked. "View values" is the table
 * twin. Paused by default; never auto-runs.
 */
export default function TemporalScroll({ days, onClose }: { days: readonly PsiArchiveDay[]; onClose: () => void }) {
  const dialog = useNativeDialog();
  const reduced = useUISlice((s) => s.reducedMotion);
  const [selectedDate, setSelectedDate] = useState<number | null>(null);
  const setI = (index: number) => setSelectedDate(days[index]?.date ?? null);
  const [playing, setPlaying] = useState(false);
  const index = days.findIndex((d) => d.date === selectedDate);
  const safeI = index < 0 ? Math.max(0, days.length - 1) : index;
  // play stops on the last day by itself (it never loops)
  const running = playing && days.length >= 2 && safeI < days.length - 1;
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => {
      const next = playStep(safeI, days.length);
      setSelectedDate(days[next.index].date);
      if (next.done) setPlaying(false);
    }, reduced ? PLAY_MS.reduced : PLAY_MS.normal);
    return () => clearTimeout(t);
  }, [running, reduced, days, safeI]);
  const day = days[safeI] ?? null;
  const breaks = new Set(methodologyBreaks(days));
  const profile = scrollProfile(days, W, H);
  const rows = componentRows(day?.components ?? null);
  const scale = Math.max(5, ...rows.map((r) => Math.abs(r.pts)));
  const close = () => { setPlaying(false); onClose(); };
  return (
    <dialog ref={dialog} className="hb-postcard hb-paper hb-neat hb-archive" aria-labelledby="hb-roll-title" style={ARCHIVE_PROOF_STYLE}
      onClose={(e) => { if (!e.currentTarget.open) onClose(); }}
      onCancel={(e) => { e.preventDefault(); close(); }}>
      <p className="hb-sc" style={{ color: STAMP, letterSpacing: "0.12em", border: `1.5px solid ${STAMP}`, alignSelf: "flex-start", padding: "2px 8px" }} aria-live="polite">
        {day ? archiveStamp(day.date) : "ARCHIVE · NO DATED OBSERVATIONS"}
      </p>
      <h2 id="hb-roll-title" className="hb-postcard-title">30-Day Emakimono Sounding Roll</h2>
      <p className="hb-caption">Recorded PSI observations, {spanLine(days)}. An archive of past days, not the live reading.</p>
      {!day ? <p className="hb-empty">No dated PSI observations are recorded in this reading.</p> : <>
        <svg viewBox={`-8 -8 ${W + 16} ${H + 16}`} width="100%" role="img" aria-label={`Scroll profile of the PSI, ${spanLine(days)}; the marked day is ${utcDay(day.date)}`}>
          <rect x={-8} y={-8} width={W + 16} height={H + 16} fill="none" stroke={STAMP} strokeWidth={1} />
          {[...breaks].map((b) => <line key={b} x1={profile.x[b]} x2={profile.x[b]} y1={0} y2={H} stroke={STAMP} strokeDasharray="3 3" strokeWidth={1} />)}
          {profile.runs.map((pts, k) => <polyline key={k} points={pts} fill="none" stroke="#2f2a22" strokeWidth={1.6} strokeLinejoin="round" />)}
          {days.map((d, k) => <circle key={d.date} cx={profile.x[k]} cy={profile.y[k]} r={k === safeI ? 5 : 2.4} fill={d.band ? ARCHIVE_INK[d.band] : ARCHIVE_UNRECORDED} stroke={k === safeI ? STAMP : "none"} strokeWidth={1.5} />)}
        </svg>
        <label className="hb-caption" htmlFor="hb-roll-day">Day {safeI + 1} of {days.length}</label>
        <input id="hb-roll-day" className="hb-control" type="range" min={0} max={days.length - 1} step={1} value={safeI}
          aria-valuetext={`${utcDay(day.date)}: PSI ${day.score.toFixed(1)}, ${bandLine(day.band)}`}
          onChange={(e) => { setPlaying(false); setI(Number(e.currentTarget.value)); }}
          onKeyDown={(e) => {
            const next = stepIndex(safeI, e.key, days.length);
            if (next == null) return;
            e.preventDefault(); e.stopPropagation(); setPlaying(false); setI(next);
          }} />
        <div role="group" aria-label="Step through the archive" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="hb-control" onClick={() => { setPlaying(false); setI(Math.max(0, safeI - 1)); }} disabled={safeI === 0}>Previous day</button>
          <button type="button" className="hb-control" aria-pressed={running} onClick={() => { if (!running && safeI >= days.length - 1) setI(0); setPlaying(!running); }} disabled={days.length < 2}>{running ? "Pause" : "Play, day by day"}</button>
          <button type="button" className="hb-control" onClick={() => { setPlaying(false); setI(Math.min(days.length - 1, safeI + 1)); }} disabled={safeI >= days.length - 1}>Next day</button>
        </div>
        <dl className="hb-dl">
          <dt>Archived PSI</dt><dd>{day.score.toFixed(1)}</dd>
          <dt>Band</dt><dd>{day.band ? <span className="hb-band" style={{ "--band": ARCHIVE_INK[day.band] } as React.CSSProperties}>{bandLine(day.band)}</span> : <em>Band not recorded</em>}</dd>
          <dt>Methodology</dt><dd>{day.methodologyVersion ?? <em>Not recorded</em>}{breaks.has(safeI) ? " · methodology changed from the day before: not comparable across the break" : ""}</dd>
        </dl>
        {rows.length ? <ul className="hb-pts" aria-label={`Components on ${utcDay(day.date)}, points moved`}>
          {rows.map((r) => <li key={r.key}>
            <span className="hb-pts-label">{r.label}</span>
            <span className="hb-pts-bar" aria-hidden="true"><i style={{ width: `${((Math.abs(r.pts) / scale) * 100).toFixed(1)}%`, background: r.pts < 0 ? ARCHIVE_INK.FRACTURE : ARCHIVE_INK.STEADY }} /></span>
            <span className="hb-num hb-pts-v">{Math.abs(r.pts) < 0.005 ? "0.00" : signed(r.pts)}</span>
          </li>)}
        </ul> : <p className="hb-caption">Components not recorded for this day.</p>}
        <details><summary>View values</summary><table className="hb-table"><caption>Archived PSI observations (UTC)</caption>
          <thead><tr>{["Day (UTC)", "PSI", "Band", "Severity", "Breadth", "Stress breadth", "Trend", "Methodology"].map((h) => <th key={h} scope="col"><span className="hb-sc">{h}</span></th>)}</tr></thead>
          <tbody>{days.map((d, k) => <tr key={d.date} aria-current={k === safeI ? "true" : undefined}>
            <th scope="row">{utcDay(d.date)}</th><td>{d.score.toFixed(1)}</td><td>{bandLine(d.band)}</td>
            {(["severity", "breadth", "stressBreadth", "trend"] as const).map((c) => <td key={c}>{d.components?.[c] == null ? "Not recorded" : d.components[c]!.toFixed(2)}</td>)}
            <td>{d.methodologyVersion ?? "Not recorded"}{breaks.has(k) ? " (break)" : ""}</td>
          </tr>)}</tbody></table></details>
      </>}
      <p className="hb-caption" role="note">Archive · composite of recorded daily observations. For the live reading, close the roll and read the Pharos.</p>
      <button type="button" className="hb-control" onClick={close}>Close the roll</button>
    </dialog>
  );
}
