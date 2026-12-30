import { useNativeDialog } from "./use-native-dialog";
import { useLayoutEffect, useRef, useState } from "react";
import type { PsiArchiveDay } from "../model/types";
import { parseRing, LEGACY_READING_KEY, READING_KEY, type VisitMark } from "./harbour-report/digest";
import { paintRevolution, revolutionColophon, revolutionFileName, revolutionPlan, REVOLUTION_SIZE, type RevolutionPlan } from "./one-revolution";
import { bandLine } from "./temporal-scroll";

const ARCHIVE_PROOF_STYLE = {
  background: "#efe4cc", color: "#221d16",
  "--paper": "#efe4cc", "--paper-2": "#e6d8bc", "--paper-3": "#dccaa8", "--face": "#f7efe1",
  "--ink": "#221d16", "--ink-2": "#3b342a", "--ink-3": "#504639", "--brass-ink": "#58421b",
  "--rule": "#8a7a5f", "--neat": "#5b4a7a", "--edge": "#7d6d52", "--link": "#22466b", "--focus": "#5b4a7a",
} as React.CSSProperties;

function rememberedMarks(nowMs: number): VisitMark[] {
  try { return parseRing(localStorage.getItem(READING_KEY) ?? localStorage.getItem(LEGACY_READING_KEY), nowMs)?.marks ?? []; } catch { return []; }
}

interface Snapshot { plan: RevolutionPlan; colophon: string[]; composedAt: number }

/**
 * P3-A One Revolution of the Middle Sea (lazy chunk): an opt-in slit-scan woodblock panorama composed from the
 * recorded PSI days and this browser's remembered visits. Nothing is drawn until "Compose" is pressed; once composed,
 * the days, visits, timestamp and source freshness stay frozen in one immutable snapshot until "Compose again".
 */
export default function OneRevolution({ days, freshness, onClose }: { days: readonly PsiArchiveDay[]; freshness: string; onClose: () => void }) {
  const dialog = useNativeDialog();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [painted, setPainted] = useState(false);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const compose = () => {
    const composedAt = Date.now();
    const plan = revolutionPlan(days, rememberedMarks(composedAt));
    const colophon = revolutionColophon(plan, composedAt, freshness);
    setPainted(false);
    setNote(null);
    setSnap({ plan, colophon, composedAt });
  };
  useLayoutEffect(() => {
    if (!snap) return;
    const g = canvas.current?.getContext?.("2d");
    if (g) { paintRevolution(g, snap.plan, snap.colophon); setPainted(true); }
    else setNote("This browser cannot paint the print; the composite's values are listed below.");
  }, [snap]);
  const save = () => {
    if (!snap) return;
    canvas.current?.toBlob?.((blob) => {
      if (!blob) { setNote("The print could not be saved."); return; }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = revolutionFileName(snap.plan);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      setNote(`Saved ${a.download}.`);
    }, "image/png");
  };
  return (
    <dialog ref={dialog} className="hb-postcard hb-paper hb-neat hb-archive" aria-labelledby="hb-rev-title" style={ARCHIVE_PROOF_STYLE}
      onClose={(e) => { if (!e.currentTarget.open) onClose(); }}
      onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2 id="hb-rev-title" className="hb-postcard-title">One Revolution of the Middle Sea</h2>
      <p className="hb-caption">A slit-scan woodblock panorama: one slit per recorded PSI day and a brass rule for each visit this browser remembers. An archive composite, never a single live frame. Nothing is composed until you ask.</p>
      {!days.length && !snap ? <p className="hb-empty">No dated PSI observations are recorded, so there is nothing to compose.</p>
        : !snap ? <button type="button" className="hb-control" onClick={compose}>Compose the panorama</button> : <>
          <canvas ref={canvas} width={REVOLUTION_SIZE.w} height={REVOLUTION_SIZE.h + REVOLUTION_SIZE.foot} style={{ width: "100%", height: "auto" }}
            role="img" aria-label={`${snap.colophon.join(". ")}. Values are listed below.`} />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="hb-control" onClick={save} disabled={!painted}>Save PNG</button>
            <button type="button" className="hb-control" onClick={compose} disabled={!days.length}>Compose again</button>
          </div>
          <div className="hb-caption" style={{ userSelect: "text" }}>
            {snap.colophon.map((line) => <p key={line} style={{ margin: "2px 0" }}>{line}</p>)}
          </div>
          <details><summary>View values</summary>
            <ul className="hb-list" style={{ userSelect: "text" }}>
              {snap.plan.strips.map((s) => <li key={s.date}>Slit {s.label} UTC · archived PSI {s.score.toFixed(1)} · {bandLine(s.band)}</li>)}
              {snap.plan.ticks.map((t) => <li key={t.savedAt}>{t.label}</li>)}
            </ul>
          </details>
        </>}
      <div role="status" aria-live="polite" className="hb-caption">{note}</div>
      <button type="button" className="hb-control" onClick={onClose}>Close</button>
    </dialog>
  );
}
