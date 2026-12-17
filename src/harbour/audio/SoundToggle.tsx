import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore, type LazyExoticComponent } from "react";
import { SectionErrorBoundary } from "../../components/section-error-boundary";
import { useStore } from "../ui/hooks";
import { hasObservations } from "../ui/source-state";
import { getSoundController, type SoundMode, type SoundSnapshot, type SoundStatus } from "./controller";
import "./sound-toggle.css";

const SAY: Record<SoundMode, string> = { off: "off", "harbour-music": "harbour and music", music: "music only", ambience: "ambience only" };
const OFF: SoundSnapshot = { mode: "off", status: "off", volume: 10, balance: "balanced", output: "speakers", soften: false, musicCues: false };
const STATUS: Record<SoundStatus, string> = { off: "Sound off", starting: "Starting sound", playing: "Sound playing", paused: "Sound paused", unavailable: "Sound unavailable" };
const loadPopover = () => import("./SoundPopover");
/**
 * One shared lazy popover, cached once it resolves. React.lazy caches a rejection for good, so a failed
 * import swaps in a fresh lazy type at once: the next mount, sibling render or Retry loads again.
 */
function makePopover(): LazyExoticComponent<typeof import("./SoundPopover").default> {
  const type = lazy(() => loadPopover().catch((error: unknown) => {
    if (defaultPopover === type) defaultPopover = makePopover();
    throw error;
  }));
  return type;
}
let defaultPopover = makePopover();

/**
 * The speaker beside the instruments: opt-in sound (D13), off by default, remembered per visitor. One click on the
 * speaker turns sound on (back to the visitor's last choice: the harbour with music, unless they kept music only or
 * ambience only) or off. Paused or unavailable sound retries in one click, while M still mutes.
 * The small caret opens the compact lazy SoundPopover (four modes, volume,
 * balance and more). Drawn in the chart voice: a thin ink speaker; sound waves while it plays, a hairline cross
 * when off, a small note in place of the far wave when the music plays, two bars while paused and dotted waves
 * when unavailable (C10).
 */
export function SoundToggle() {
  const store = useStore();
  const ctl = useMemo(() => getSoundController(store.ctx), [store]);
  const snap = useSyncExternalStore(ctl.subscribe, () => ctl.snapshot, () => OFF);
  const { mode, status, musicFailed } = snap;
  const showNote = status === "playing" && (mode === "music" || mode === "harbour-music")
    && !musicFailed && !snap.musicLoading && snap.volume > 0;
  const words = `${STATUS[status]}${musicFailed ? ". Music unavailable" : ""}`;
  const reduced = useSyncExternalStore(store.motion.subscribe, () => store.motion.reduced);
  const [open, setOpen] = useState(false);
  // Read the shared type on every render (never a stale captured one); bumping `attempt` re-renders on Retry.
  const [, setAttempt] = useState(0);
  const Popover = defaultPopover;
  const caret = useRef<HTMLButtonElement>(null), wrap = useRef<HTMLSpanElement>(null);
  const openRef = useRef(false);
  useEffect(() => { openRef.current = open; }, [open]);
  // the chart table's foley: a panel opened / closed / turned to another place, the ledger opened / closed
  // (watched here, so no UI file carries a sound hook; cue() is a no-op unless the sound is playing)
  useEffect(() => {
    let prev = store.getSnapshot();
    let frame: number | undefined;
    let shipSelected = false;
    const unsubscribe = store.subscribe(() => {
      const s = store.getSnapshot(), p = prev;
      prev = s;
      if ((s.selected && !p.selected) || (s.ledgerOpen && !p.ledgerOpen) || (s.searchOpen && !p.searchOpen)) {
        if (openRef.current) setOpen(false);
      }
      if (s.hover?.id !== p.hover?.id && s.hover) ctl.hover?.();
      if (s.selected !== p.selected) {
        if (!s.selected) ctl.cue("close");
        else if (s.selected.kind === "boat") {
          shipSelected = frame !== undefined || (p.ledgerOpen && ctl.playing);
          const boat = s.model?.boats.find((b) => b.id === s.selected!.id);
          const b = boat as unknown as { sizeClass?: string; hullClass?: string; tier?: string; supply?: number | null } | undefined;
          const supply = b?.supply;
          const cls = b?.sizeClass ?? b?.hullClass ?? b?.tier ?? (supply == null ? "skiff" : supply >= 1e10 ? "flagship" : supply >= 1e9 ? "large" : supply >= 1e8 ? "medium" : supply >= 1e7 ? "small" : "skiff");
          const truth = s.model?.truth;
          const pegCurrent = truth?.pegSummary?.state === "current" && truth?.stablecoins?.state === "current"
            && Array.isArray(s.model?.boats) && hasObservations(s.model, "pegSummary") && !boat?.nullPeg;
          ctl.selectShip?.({
            sizeClass: cls === "boat" ? "skiff" : cls,
            activeDepeg: !!boat?.activeDepeg,
            pegCurrent,
          });
        } else ctl.cue(!p.selected ? "open" : "page");
      }
      if (s.ledgerOpen && !p.ledgerOpen) ctl.cue("page");
      // A ledger pick can close the ledger and select the ship in separate notifications, in either order.
      if (frame === undefined && (shipSelected || (p.ledgerOpen && !s.ledgerOpen && ctl.playing))) {
        frame = requestAnimationFrame(() => {
          if (!shipSelected && !prev.ledgerOpen) ctl.cue("close");
          shipSelected = false;
          frame = undefined;
        });
      }
    });
    return () => {
      unsubscribe();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [store, ctl]);
  // close on a press or focus move outside the wrap (no onBlur: Safari blurs the popover while its controls re-render)
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target;
      if (!(t instanceof Node) || wrap.current?.contains(t)) return;
      const active = document.activeElement;
      if (e.type === "focusin" && active instanceof Node && wrap.current?.contains(active)) return;
      setOpen(false);
    };
    document.addEventListener("focusin", away);
    document.addEventListener("pointerdown", away, { capture: true });
    return () => { document.removeEventListener("focusin", away); document.removeEventListener("pointerdown", away, { capture: true }); };
  }, [open]);

  const close = (refocus = false) => { setOpen(false); if (refocus) caret.current?.focus(); };

  return (
    <span
      ref={wrap} className="hb-sound-wrap"
      onKeyDown={(e) => { if (open && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); } }}
    >
      <button
        type="button" className="hb-sound" data-mode={mode} data-status={status} aria-pressed={mode !== "off"}
        aria-label="Sound" aria-describedby="hb-sound-status" title={`Sound: ${SAY[mode]}. ${words} (M)`}
        onClick={() => {
          setOpen(false);
          const live = ctl.snapshot.status;
          if (live === "playing") ctl.setMode("off");
          else if (live === "paused" || live === "unavailable") ctl.retry();
          else ctl.toggle();
        }}
      >
        <svg viewBox="0 0 20 16" width="20" height="16" aria-hidden="true">
          <path className="hb-sound-body" d="M2.5 5.6h2.8L9.2 2.3v11.4L5.3 10.4H2.5z" />
          <g className="hb-sound-waves">
            <path d="M12 5.3c.9.7 1.4 1.6 1.4 2.7s-.5 2-1.4 2.7" />
            {!showNote && <path d="M14.3 3.3c1.6 1.2 2.5 2.8 2.5 4.7s-.9 3.5-2.5 4.7" />}
          </g>
          <path className="hb-sound-off" d="M12.4 5.6l4.6 4.8M17 5.6l-4.6 4.8" />
          <path className="hb-sound-pause" d="M12.9 5.6v4.8M15.9 5.6v4.8" />
          {showNote && <g className="hb-sound-note"><path d="M16.6 10V3.6c.9.3 1.6.9 1.9 1.8" /><ellipse cx="15.2" cy="10.2" rx="1.55" ry="1.15" transform="rotate(-20 15.2 10.2)" /></g>}
        </svg>
      </button>
      <button
        ref={caret} type="button" className="hb-sound-more" aria-haspopup="dialog" aria-expanded={open}
        aria-controls={open ? "hb-sound-popover" : undefined} aria-label="Sound options" title="Sound options"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setOpen(true); } }}
      >
        <svg viewBox="0 0 8 16" width="8" height="16" aria-hidden="true"><path d="M1.5 6.5L4 9l2.5-2.5" /></svg>
      </button>
      <span id="hb-sound-status" className="hb-sr" role="status">{words}</span>
      {open && (
        <SectionErrorBoundary name="sound-popover" onRetry={() => { defaultPopover = makePopover(); setAttempt((n) => n + 1); }}
          fallback={(retry) => <div id="hb-sound-popover" role="dialog" aria-modal="false" aria-label="Sound" tabIndex={-1} className="hb-sound-popover hb-paper hb-neat"><p className="hb-sound-now">Sound options could not load.</p><button type="button" className="hb-sound-retry" onClick={retry}>Try again</button></div>}>
          <Suspense fallback={<div id="hb-sound-popover" role="dialog" aria-modal="false" aria-label="Sound" tabIndex={-1} className="hb-sound-popover hb-paper hb-neat"><p className="hb-sound-now">Loading…</p></div>}>
            <Popover ctl={ctl} snap={snap} reduced={reduced} onClose={close} />
          </Suspense>
        </SectionErrorBoundary>
      )}
    </span>
  );
}

/** Compact mute pill in the CornerMark row while sound is actually playing (emergency mute beside the colophon). */
export function SoundMutePill() {
  const store = useStore();
  const ctx = store.ctx;
  const ctl = useMemo(() => (ctx?.services ? getSoundController(ctx) : null), [ctx]);
  const subscribe = useMemo(() => (fn: () => void) => (ctl ? ctl.subscribe(fn) : () => undefined), [ctl]);
  const status = useSyncExternalStore(subscribe, () => ctl?.snapshot.status ?? "off", () => "off");
  if (!ctl || status !== "playing") return null;
  return (
    <button
      type="button" className="hb-sound-pill" aria-label="Mute sound" title="Mute sound (M)"
      onClick={() => {
        ctl.setMode("off");
        requestAnimationFrame(() => {
          const speaker = document.querySelector<HTMLElement>(".hb-sound");
          const target = speaker && speaker.offsetParent !== null ? speaker : document.querySelector<HTMLElement>(".hb-mark-btn");
          target?.focus({ preventScroll: true });
        });
      }}
    >
      <svg viewBox="0 0 20 16" width="17" height="14" aria-hidden="true">
        <path className="hb-sound-body" d="M2.5 5.6h2.8L9.2 2.3v11.4L5.3 10.4H2.5z" />
        <path d="M12.4 5.6l4.6 4.8M17 5.6l-4.6 4.8" />
      </svg>
    </button>
  );
}
