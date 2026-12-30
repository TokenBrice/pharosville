import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CompareSubject } from "@shared/lib/selection-link";
import { useStore, useUISlice } from "./hooks";
import { useReadingNow } from "./source-state";
import { columnKey, COMPARE_METRICS, compareCsv, compareFile, compareMarkdown, compareTable, type CompareCell } from "./panel-actions/compare";
import { compareTray } from "./panel-actions/compare-state";
import { COMPARE_EVENT, compareQueue } from "./panel-actions/CompareAction";

/**
 * The folio's host (lazy, mounted by DetailPanels on a `?cmp=` link or the first Compare): it owns the tray, opens a
 * shared link once, drains the Compare queue on mount and on every Compare signal, and shows the folio while open.
 */
export function CompareHost() {
  const tray = useSyncExternalStore(compareTray.subscribe, compareTray.get, compareTray.get);
  useEffect(() => {
    const sync = () => compareTray.fromSearch(location.search);
    sync();
    addEventListener("popstate", sync);
    const drain = () => { for (const s of compareQueue.splice(0)) compareTray.add(s); };
    drain();
    addEventListener(COMPARE_EVENT, drain);
    return () => { removeEventListener("popstate", sync); removeEventListener(COMPARE_EVENT, drain); };
  }, []);
  return tray.open && tray.subjects.length > 0 ? <CompareFolio subjects={tray.subjects} dropped={tray.dropped} /> : null;
}

const utc = (ms: number | null) => ms != null && Number.isFinite(new Date(ms).getTime()) ? `${new Date(ms).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC` : "time unverified";

function Cell({ cell }: { cell: CompareCell }) {
  return <td className="hb-wrap" data-state={cell.state}>
    {cell.state === "n/a" ? <em>{cell.text}</em> : cell.stale ? <i>{cell.text}</i> : cell.text}
    {cell.source && <sup className="hb-sc" style={{ marginLeft: 4, color: "var(--ink-3)" }}>{cell.source}</sup>}
  </td>;
}

/**
 * The Side-by-Side Comparison Folio (lazy): up to three coins or chains aligned reading by reading, each cell citing
 * its source and freshness, with Markdown and CSV citation exports. Never fabricates a missing cell.
 */
export default function CompareFolio({ subjects, dropped = 0 }: { subjects: CompareSubject[]; dropped?: number }) {
  const store = useStore(), model = useUISlice((s) => s.model), now = useReadingNow(model?.builtAtMs);
  const table = useMemo(() => compareTable(model, subjects, now), [model, subjects, now]);
  const [status, setStatus] = useState("");
  const [fallback, setFallback] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const generation = useRef(0);
  const [shownSubjects, setShownSubjects] = useState(subjects);
  if (shownSubjects !== subjects) {
    setShownSubjects(subjects);
    setFallback(null); setStatus("");
  }
  const removed = useRef<number | null>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    heading.current?.focus({ preventScroll: true });
    return () => {
      const target = opener instanceof HTMLElement && opener !== document.body && opener.isConnected && !opener.closest("[inert],[hidden]")
        ? opener : document.querySelector<HTMLElement>(".hb-mark-btn");
      target?.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    if (removed.current != null) {
      const buttons = heading.current?.parentElement?.querySelectorAll<HTMLButtonElement>("[data-remove]");
      (buttons?.[removed.current] ?? heading.current)?.focus({ preventScroll: true });
      removed.current = null;
    }
    const invalidate = () => { generation.current++; };
    return invalidate;
  }, [subjects]);
  const copy = async () => {
    const md = compareMarkdown(table), id = ++generation.current;
    try {
      await navigator.clipboard.writeText(md);
      if (generation.current !== id) return;
      setFallback(null); setStatus("Markdown citation copied.");
    } catch {
      if (generation.current !== id) return;
      setFallback(md); setStatus("Clipboard unavailable: copy the Markdown below.");
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([compareCsv(table)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = compareFile(table, "csv"); a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setStatus(`CSV saved as ${a.download}.`);
  };
  return (
    <section className="hb-compare hb-paper hb-neat" role="region" aria-labelledby="hb-compare-title"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); compareTray.close(); } }}
      style={{ position: "fixed", left: 14, bottom: 14, zIndex: 1, width: 760, maxWidth: "calc(100vw - 28px)", maxHeight: "min(70vh, 640px)", overflow: "auto", padding: "16px 20px", pointerEvents: "auto" }}>
      <h2 id="hb-compare-title" className="hb-title" tabIndex={-1} ref={heading} style={{ fontSize: "1.4em" }}>Comparison folio</h2>
      {dropped > 0 && <p className="hb-caption" role="note">The folio holds three subjects; {dropped} earlier {dropped === 1 ? "subject was" : "subjects were"} let go.</p>}
      <table className="hb-table">
        <caption>Readings side by side. Each figure names its source; stale or unverified readings say so; a reading that does not apply is written out.</caption>
        <thead><tr><th scope="col"><span className="hb-sc">Reading</span></th>{table.columns.map((c, index) => <th scope="col" key={columnKey(c)}>
          <span>{c.kind === "missing" ? <em>{c.label}</em> : <button type="button" className="hb-textbtn" onClick={() => store.select(c.kind === "ship" ? { kind: "boat", id: c.subject.id } : { kind: "harbour", id: c.label })}>{c.label}</button>}
            <button type="button" className="hb-textbtn" aria-label={`Remove ${c.label} from the comparison`} data-remove="" onClick={() => { removed.current = index; compareTray.remove(c.subject); }} style={{ marginLeft: 6 }}>×</button></span>
        </th>)}</tr></thead>
        <tbody>{COMPARE_METRICS.map(([k, label]) => <tr key={k}><th scope="row">{label}</th>{table.columns.map((c) => <Cell key={columnKey(c)} cell={c.cells[k]} />)}</tr>)}</tbody>
      </table>
      <ul className="hb-caption" aria-label="Sources" style={{ margin: "8px 0", paddingLeft: 18 }}>
        {table.sources.map((s) => <li key={s.key}><b>{s.key}</b> · {s.name}: {s.state}; source updated {utc(s.updatedAtMs)}.</li>)}
      </ul>
      <p className="hb-caption">Generated {utc(table.generatedAtMs)}. Add a coin or chain from its folio with Compare.</p>
      <div className="hb-postcard-actions" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <button type="button" className="hb-control" onClick={() => void copy()}>Copy Markdown</button>
        <button type="button" className="hb-control" onClick={download}>Download CSV</button>
        <button type="button" className="hb-control" onClick={() => compareTray.close()}>Close folio</button>
      </div>
      <div role="status" aria-live="polite" className="hb-caption">{status}</div>
      {fallback && <label className="hb-caption">Markdown citation:
        <textarea readOnly value={fallback} rows={8} style={{ width: "100%" }} onFocus={(e) => e.currentTarget.select()} />
      </label>}
    </section>
  );
}
