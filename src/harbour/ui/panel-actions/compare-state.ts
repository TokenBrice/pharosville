import { COMPARE_LIMIT, parseCompareSearch, withCompareSearch, type CompareSubject } from "@shared/lib/selection-link";

/**
 * The comparison tray: up to three subjects held for the lazy Comparison Folio, mirrored into `?cmp=` (only that
 * parameter is rewritten; `sel`, `chart` and everything else stay as the store wrote them).
 */
export interface CompareTray { subjects: CompareSubject[]; open: boolean; dropped: number }
let state: CompareTray = { subjects: [], open: false, dropped: 0 };
const fns = new Set<() => void>();
const same = (a: CompareSubject, b: CompareSubject) => a.id === b.id && (a.kind === b.kind || !!a.bare || !!b.bare);

function write(next: CompareTray, sync = true): void {
  state = next;
  if (sync && typeof location !== "undefined" && typeof history !== "undefined") {
    const search = withCompareSearch(location.search, next.open ? next.subjects : []);
    if (search !== location.search) {
      try { history.replaceState(history.state, "", location.pathname + search + location.hash); }
      catch { /* The local tray is still available. */ }
    }
  }
  for (const fn of fns) fn();
}

export const compareTray = {
  get: (): CompareTray => state,
  subscribe(fn: () => void): () => void { fns.add(fn); return () => { fns.delete(fn); }; },
  /** Hold a subject and open the folio; a fourth subject lets the oldest go (and says so). */
  add(subject: CompareSubject): void {
    if (state.subjects.some((s) => same(s, subject))) { write({ ...state, open: true, dropped: 0 }); return; }
    const subjects = [...state.subjects, subject];
    const dropped = Math.max(0, subjects.length - COMPARE_LIMIT);
    write({ subjects: subjects.slice(dropped), open: true, dropped });
  },
  remove(subject: CompareSubject): void {
    const subjects = state.subjects.filter((s) => !same(s, subject));
    write({ subjects, open: subjects.length > 0, dropped: 0 });
  },
  close(): void { write({ subjects: state.subjects, open: false, dropped: 0 }); },
  /** Open from a shared `?cmp=` link (DetailPanels' mount); null when the link holds no valid subject. */
  fromSearch(search: string): ReturnType<typeof parseCompareSearch> | null {
    const link = parseCompareSearch(search);
    write({ subjects: link.subjects, open: link.subjects.length > 0, dropped: link.truncated }, false);
    return link.subjects.length ? link : null;
  },
  /** Tests only. */
  reset(): void { state = { subjects: [], open: false, dropped: 0 }; for (const fn of fns) fn(); },
};
