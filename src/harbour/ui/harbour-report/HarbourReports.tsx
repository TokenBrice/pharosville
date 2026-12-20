import { useMemo, useState, useSyncExternalStore } from "react";
import { useStore, useUISlice } from "../hooks";
import { getFeed } from "../services";
import { useReadingNow } from "../source-state";
import { browserObservation, returnDigest, visitTrail, watchSlip } from "./digest";
import { harbourReport, type ReportSentence } from "./report";
import { readingSession } from "./recorder";

export function ReportSentences({ sentences }: { sentences: ReportSentence[] }) {
  return <>{sentences.map((sentence, i) => <details className="hb-evidence" key={i}>
    <summary>{sentence.text}</summary>
    <table className="hb-table"><caption>Underlying readings</caption><tbody>{sentence.inputs.map(([label, value], j) => <tr key={j}><th scope="row">{label}</th><td className="hb-wrap">{value}</td></tr>)}</tbody></table>
  </details>)}</>;
}

/** This visit's frozen baseline (and remembered marks) against the current comparable reading. */
export function useReturnReading() {
  const store = useStore(), model = useUISlice((s) => s.model), now = useReadingNow();
  const session = readingSession();
  const baseline = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const payloads = getFeed(store.ctx)?.payloads;
  const current = useMemo(() => browserObservation(model, payloads ?? {}, now), [model, payloads, now]);
  return { previous: baseline.unavailable ? null : baseline.prior, marks: baseline.unavailable ? [] : baseline.marks, current, session };
}

export function HarbourReports() {
  const store = useStore(), model = useUISlice((s) => s.model), now = useReadingNow();
  const { previous, marks, current, session } = useReturnReading();
  const [days, setDays] = useState<1 | 7>(1), [open, setOpen] = useState(false), [slip, setSlip] = useState(false);
  const payloads = getFeed(store.ctx)?.payloads;
  const digest = useMemo(() => {
    const trail = visitTrail(marks, current);
    return [...returnDigest(previous, current), ...(trail ? [trail] : [])];
  }, [previous, marks, current]);
  const report = useMemo(() => open ? harbourReport(model, payloads ?? {}, days, now) : [], [open, model, payloads, days, now]);
  return <>
    <section className="hb-sec">
      <h3 className="hb-sec-h hb-sc">Since your last reading</h3>
      <ReportSentences sentences={digest} />
      <button type="button" className="hb-textbtn" aria-expanded={slip} onClick={() => setSlip(!slip)}>Fold the watch</button>{" "}
      <button type="button" className="hb-textbtn" onClick={() => session.forget()}>Forget saved reading</button>
      {slip && <aside className="hb-paper hb-neat" aria-label="Watch slip" style={{ padding: "8px 12px", margin: "6px 0" }}>
        {watchSlip(previous, current, marks).map((line, i) => <p key={i} className={i ? "hb-caption" : "hb-sc"} style={{ margin: 0 }}>{line}</p>)}
      </aside>}
    </section>
    <details className="hb-sec" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="hb-sec-h hb-sc">Harbour report</summary>
      {open && <>
        <div className="hb-tabs" role="group" aria-label="Report comparison window">
          <button type="button" className="hb-tab" aria-pressed={days === 1} onClick={() => setDays(1)}>24-hour comparison</button>{" "}
          <button type="button" className="hb-tab" aria-pressed={days === 7} onClick={() => setDays(7)}>Seven-day comparison</button>
        </div>
        <ReportSentences sentences={report} />
      </>}
    </details>
  </>;
}
