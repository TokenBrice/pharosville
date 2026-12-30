import { useEffect, useRef } from "react";
import { Binoculars } from "lucide-react";
import { useStore, useUISlice } from "./hooks";
import { ACTIONS } from "./KeyList";

/**
 * The watch's start for touch and pointer (D14, O7-F7): the help sheet carries it with the essentials, and the sheet
 * steps aside as the watch begins, so its first stop is seen. While a watch runs it stops it, and says so.
 */
export function WatchStartButton({ onStart }: { onStart?: () => void }) {
  const store = useStore(), watching = useUISlice((s) => s.watch != null);
  return <button type="button" className="hb-control" onClick={() => { if (!watching) onStart?.(); store.toggleWatch(); }}>
    <Binoculars aria-hidden="true" strokeWidth={1.25} /><span>{watching ? "Stop watch" : ACTIONS.watch.label}</span><kbd aria-hidden="true">{ACTIONS.watch.cap}</kbd>
  </button>;
}

/**
 * Replaces App's aria-hidden watch slip; all input uses the same store actions. While the stop's own reading holds, its
 * Eight Views print title (watch.ts HAKKEI_TITLE, e.g. "Returning Sails at The Red Passage") stands in a printed title
 * cartouche over the controls; a stop without one shows none.
 */
export function WatchControls() {
  const store = useStore(), watch = useUISlice((s) => s.watch), title = useUISlice((s) => s.watchTitle ?? null);
  const paused = useUISlice((s) => !!s.watchPaused), long = useUISlice((s) => !!s.longWatch);
  const active = watch != null;
  const first = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  // P2-C the dwell's progress, an engraved hairline that fills toward the next view (visual only: the buttons speak)
  useEffect(() => {
    if (!active || typeof store.onFrameWrite !== "function") return;
    return store.onFrameWrite(() => {
      const v = typeof store.watchProgress === "function" ? store.watchProgress() : null;
      if (bar.current) bar.current.style.transform = `scaleX(${(v ?? 0).toFixed(3)})`;
    });
  }, [store, active]);
  useEffect(() => {
    if (!active) return;
    const origin = document.activeElement;
    first.current?.focus({ preventScroll: true });
    return () => {
      if (document.activeElement === document.body || document.activeElement?.closest(".hb-watch")) {
        const target = origin instanceof HTMLElement && origin !== document.body && origin.isConnected && !origin.closest("[inert]") ? origin : document.querySelector<HTMLElement>(".hb-mark-btn");
        target?.focus({ preventScroll: true });
      }
    };
  }, [active]);
  if (!watch) return null;
  return <section className="hb-watch hb-paper" aria-label="Harbourmaster’s watch">
    {title && <p className="hb-watch-title"><span className="hb-cartouche">{title}</span></p>}
    <span><span className="hb-sc">Harbourmaster’s watch</span> <b>{watch.symbol}</b> <span>{watch.line}</span></span>
    <div className="hb-keys">
      <button type="button" ref={first} onClick={() => store.watchPrevious()}><kbd aria-hidden="true">{ACTIONS.left.cap}</kbd>Previous</button>
      <button type="button" onClick={() => store.watchNext()}><kbd aria-hidden="true">{ACTIONS.right.cap}</kbd>Next</button>
      <button type="button" aria-pressed={paused} onClick={() => store.toggleWatchPause()}>{paused ? "Resume" : "Pause"}</button>
      <button type="button" aria-pressed={long} title="Long Watch: a slower dwell at each view" onClick={() => store.toggleLongWatch()}>Long Watch</button>
      <button type="button" disabled={watch.inspectable === false} onClick={() => store.inspectWatch()}>Inspect</button>
      <button type="button" onClick={() => store.stopWatch()}><kbd aria-hidden="true">{ACTIONS.watch.cap}</kbd>Stop watch</button>
    </div>
    <span aria-hidden="true" style={{ display: "block", height: 1, marginTop: 4, background: "var(--rule)", opacity: paused ? 0.4 : 0.8 }}>
      <span ref={bar} style={{ display: "block", height: 1, background: "var(--ink-3)", transformOrigin: "left", transform: "scaleX(0)" }} />
    </span>
  </section>;
}
