import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PsiArchiveDay } from "../model/types";
import { parseRing, READING_KEY, type VisitMark } from "./harbour-report/digest";
import { paintRevolution, revolutionColophon, revolutionFileName, revolutionPlan, REVOLUTION_SIZE } from "./one-revolution";
import { bandLine } from "./temporal-scroll";

function rememberedMarks(nowMs: number): VisitMark[] {
  try { return parseRing(localStorage.getItem(READING_KEY), nowMs)?.marks ?? []; } catch { return []; }
}

/**
 * P3-A One Revolution of the Middle Sea (lazy chunk): an opt-in slit-scan woodblock panorama composed from the
 * recorded PSI days and this browser's remembered visits. Nothing is drawn until "Compose" is pressed; the print and
 * its selectable twin carry the span, UTC times, the PSI source's freshness and the composite colophon.
 */
export default function OneRevolution({ days, freshness, onClose }: { days: readonly PsiArchiveDay[]; freshness: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [composedAt, setComposedAt] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const plan = useMemo(() => revolutionPlan(days, composedAt == null ? [] : rememberedMarks(composedAt)), [days, composedAt]);
  const colophon = composedAt == null ? [] : revolutionColophon(plan, composedAt, freshness);
  useLayoutEffect(() => { if (!dialog.current?.open) dialog.current?.showModal?.(); }, []);
  useLayoutEffect(() => {
    if (composedAt == null) return;
    const g = canvas.current?.getContext?.("2d");
    if (g) paintRevolution(g, plan, colophon);
    else setNote("This browser cannot paint the print; the composite's values are listed below.");
    // colophon derives from plan + composedAt
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, composedAt]);
  const save = () => {
    canvas.current?.toBlob?.((blob) => {
      if (!blob) { setNote("The print could not be saved."); return; }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = revolutionFileName(plan);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      setNote(`Saved ${a.download}.`);
    }, "image/png");
  };
  const close = () => { dialog.current?.close?.(); onClose(); };
  return (
    <dialog ref={dialog} className="hb-postcard hb-paper hb-neat hb-archive" aria-labelledby="hb-rev-title" style={{ background: "#efe4cc", color: "#2f2a22" }}
      onCancel={(e) => { e.preventDefault(); close(); }}>
      <h2 id="hb-rev-title" className="hb-postcard-title">One Revolution of the Middle Sea</h2>
      <p className="hb-caption">A slit-scan woodblock panorama: one slit per recorded PSI day and a brass rule for each visit this browser remembers. An archive composite, never a single live frame. Nothing is composed until you ask.</p>
      {!days.length ? <p className="hb-empty">No dated PSI observations are recorded, so there is nothing to compose.</p>
        : composedAt == null ? <button type="button" className="hb-control" onClick={() => setComposedAt(Date.now())}>Compose the panorama</button> : <>
          <canvas ref={canvas} width={REVOLUTION_SIZE.w} height={REVOLUTION_SIZE.h + REVOLUTION_SIZE.foot} style={{ width: "100%", height: "auto" }}
            role="img" aria-label={`${colophon.join(". ")}. Values are listed below.`} />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="hb-control" onClick={save}>Save PNG</button>
            <button type="button" className="hb-control" onClick={() => setComposedAt(Date.now())}>Compose again</button>
          </div>
          <div className="hb-caption" style={{ userSelect: "text" }}>
            {colophon.map((line) => <p key={line} style={{ margin: "2px 0" }}>{line}</p>)}
          </div>
          <details><summary>View values</summary>
            <ul className="hb-list" style={{ userSelect: "text" }}>
              {plan.strips.map((s) => <li key={s.date}>Slit {s.label} UTC · archived PSI {s.score.toFixed(1)} · {bandLine(s.band)}</li>)}
              {plan.ticks.map((t) => <li key={t.savedAt}>{t.label}</li>)}
            </ul>
          </details>
        </>}
      <div role="status" aria-live="polite" className="hb-caption">{note}</div>
      <button type="button" className="hb-control" onClick={close}>Close</button>
    </dialog>
  );
}
