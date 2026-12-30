import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ShipChooser } from "./ShipChooser";
import { ChartLabels } from "./ChartLabels";
import { CornerMark } from "./CornerMark";
import { useStore, useUISlice } from "./hooks";
import { compareTray } from "./panel-actions/compare-state";
import { isCompactCurrent, readingSentence } from "./source-state";
import { HoverTag, hoverSources, tagText } from "./HoverTag";
import { getLayout, sameHit, type PickHit } from "./services";
import type { HarbourUIStore } from "./store";
import { Postcard } from "./Postcard";
import { preloadDetails } from "./details";
import { DetailFallback } from "./DetailFallback";
import { SectionErrorBoundary } from "@/components/section-error-boundary";
import { OverlayFailure } from "./OverlayFailure";
import { PALETTE_FADE, proofInks, proofWanted, subscribeProof } from "./palette";
import { Slip, Whisper } from "./Slip";
import { PortolanStrip } from "./PortolanStrip";
import { NauticalInstruments } from "./NauticalInstruments";
import { Guide } from "./Guide";
import { WatchControls } from "./WatchControls";
import { HelpSheet } from "./HelpSheet";
import { ACTIONS, ActionContext, ledgerVisible, openLedger, performAction, type HarbourAction } from "./KeyList";
import { readShortcuts, saveShortcuts } from "../engine/key-orbit";
import { useOverlayRects } from "./measurements";
import type { LabelBox } from "./cull";
import { isAwaitingReveal } from "../engine/input";

/** Arrow keys pan. (No WASD: W is the opt-in watch, D-5, and half a WASD set would only confuse.) */
const PAN_KEYS: Record<string, "up" | "down" | "left" | "right"> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** Text fields swallow every key; range/checkbox/radio inputs let the single-key M sound shortcut through. */
const typing = (t: EventTarget | null, key = "") => t instanceof HTMLElement && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName)
  || (t.tagName === "INPUT" && !(/^(?:range|checkbox|radio)$/.test((t as HTMLInputElement).type) && (key === "m" || key === "M"))));
const ownsNavigation = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest('[role="menu"], [role="tablist"], [role="listbox"], [role="combobox"], [role="slider"], [role="spinbutton"], [role="dialog"], [role="radiogroup"], .hb-sound-wrap, .hb-panel, .hb-ledger, .hb-compare, .hb-search, .hb-help');
/**
 * `.` / `,`: step the hover tag to the next / previous pickable object on screen (ships in view, harbours, landmarks),
 * in reading order, and announce the tag's own fact. (Shift+Arrows already orbit, so they are not reused here.) The
 * pointer takes the hover back on its next move.
 */
function stepHover(store: HarbourUIStore, dir: 1 | -1): PickHit | undefined {
  const s = store.getSnapshot();
  const hits: PickHit[] = [...store.hullsInView().map((id): PickHit => ({ kind: "boat", id })),
    ...(s.model?.harbours ?? []).map((h): PickHit => ({ kind: "harbour", id: h.chain })),
    ...(getLayout(store.ctx)?.landmarks ?? []).map((l): PickHit => ({ kind: "landmark", id: l.id }))];
  const pts = hits.flatMap((hit) => {
    const p = store.picking.screenPosition(hit);
    return p?.visible && p.x >= 0 && p.y >= 0 && p.x <= innerWidth && p.y <= innerHeight ? [{ hit, x: p.x, y: p.y }] : [];
  }).sort((a, b) => a.x - b.x || a.y - b.y);
  if (!pts.length) { store.set({ announce: "Nothing in view." }); return; }
  const at = pts.findIndex((p) => sameHit(p.hit, s.hover));
  const { hit } = pts[at < 0 ? (dir > 0 ? 0 : pts.length - 1) : (at + dir + pts.length) % pts.length];
  store.hoverLedger(hit, "keyboard");
  const t = tagText(store, s.model, hit);
  const qualifications = hoverSources(hit).filter((key) => !isCompactCurrent(s.model, key)).map((key) => readingSentence(s.model, key));
  store.set({ announce: [t.name + (t.fact ? ": " + t.fact : "") + ".", ...qualifications].join(" ") });
  return hit;
}

/**
 * The overlay. `onLightPreview` receives the Sun–Moon Astrolabe's decorative hour (null = the live clock); without it
 * the astrolabe pins the engine's decorative clock itself (NauticalInstruments.applyLightPreview).
 */
export function HarbourUI({ onLightPreview }: { onLightPreview?: ((hour: number | null) => void) | undefined } = {}) {
  const store = useStore();
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    void import("./harbour-report/recorder").then(({ recordReading }) => {
      if (!cancelled) stop = recordReading(store);
    }).catch(() => { /* Optional report: a post-deploy missing chunk must not reject unhandled. */ });
    return () => { cancelled = true; stop?.(); };
  }, [store]);
  const searchOpen = useUISlice((s) => s.searchOpen);
  const shipChoices = useUISlice((s) => s.shipChoices);
  const selected = useUISlice((s) => s.selected);
  const chartMode = useUISlice((s) => s.chartMode);
  const reducedMotion = useUISlice((s) => s.reducedMotion);
  const announce = useUISlice((s) => s.announce);
  const capturing = useUISlice((s) => s.capturing);
  const palette = useUISlice((s) => s.palette);
  const ledgerOpen = useUISlice((s) => s.ledgerOpen);
  const proof = useSyncExternalStore(subscribeProof, proofWanted, () => false);
  // Keep mounted after first use so each panel retains its existing close/presence semantics; a retry mints a fresh
  // lazy identity because React caches a rejected loader on the old one (detail-chunk failures recover without reload).
  const [DetailPanels, setDetailPanels] = useState(() => lazy(preloadDetails));
  const [helpOpen, setHelpOpen] = useState(false);
  const [shortcuts, setShortcuts] = useState(readShortcuts);
  const root = useRef<HTMLDivElement>(null);
  const overlays = useOverlayRects(root);
  const tagBox = useRef<LabelBox>({ x: 0, y: 0, w: 0, h: 0, visible: false });
  const [detailsStarted, setDetailsStarted] = useState(() => /[?&](?:cmp|restrike)=/.test(location.search));
  if (!detailsStarted && (ledgerOpen || searchOpen || selected)) setDetailsStarted(true);
  useEffect(() => {
    const onPop = () => { if (new URLSearchParams(location.search).has("cmp")) setDetailsStarted(true); };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  const openers = useRef<Record<string, HTMLElement | null>>({});
  const remember = useCallback((layer: string) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return;
    openers.current[layer] = active;
  }, []);
  const restore = useCallback((layer: string) => {
    const el = openers.current[layer];
    delete openers.current[layer];
    const focus = () => {
      const target = el?.isConnected && !el.closest("[inert]") ? el : document.querySelector<HTMLElement>(".hb-mark-btn");
      target?.focus({ preventScroll: true });
    };
    if ((el ?? document.querySelector<HTMLElement>(".hb-mark-btn"))?.closest("[inert]")) {
      // A newly opened sheet or Watch may have taken focus while its predecessor faded out.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (document.activeElement === document.body || document.activeElement?.closest(layer)) focus();
      }));
    } else focus();
  }, []);
  const closeSearch = useCallback(() => { store.set({ searchOpen: false }); restore(".hb-search"); }, [store, restore]);
  const closePanel = useCallback(() => { store.select(null); restore(".hb-panel"); }, [store, restore]);
  const closeLedger = useCallback(() => { store.set({ ledgerOpen: false }); restore(".hb-ledger"); }, [store, restore]);
  const closeHelp = useCallback(() => { setHelpOpen(false); restore(".hb-help"); }, [restore]);
  const backToControls = () => {
    setHelpOpen(false); store.select(null); store.set({ ledgerOpen: false, searchOpen: false });
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(".hb-mark-btn")?.focus({ preventScroll: true })));
  };
  // Store notifications run before detail components take focus, including canvas/ledger selections.
  useLayoutEffect(() => {
    let previous = store.getSnapshot();
    return store.subscribe(() => {
      const next = store.getSnapshot();
      if (next.searchOpen && !previous.searchOpen) remember(".hb-search");
      if (next.ledgerOpen && !previous.ledgerOpen) remember(".hb-ledger");
      if (next.selected && previous.searchOpen && !next.searchOpen) openers.current[".hb-panel"] = openers.current[".hb-search"] ?? null;
      else if (next.selected && !previous.selected) remember(".hb-panel");
      previous = next;
    });
  }, [store, remember]);
  const action = useCallback((id: HarbourAction) => {
    if (isAwaitingReveal()) return;
    if (id === "help") { if (!helpOpen) remember(".hb-help"); setHelpOpen(true); return; }
    const leavingHelp = id === "search" || id === "ledger" || id === "reading" || (id === "watch" && !store.getSnapshot().watch);
    if (leavingHelp) {
      if (helpOpen) { setHelpOpen(false); restore(".hb-help"); }
      if (id === "ledger" && ledgerVisible(store)) { closeLedger(); return; }
    }
    const active = document.activeElement;
    performAction(store, id);
    if (helpOpen && !leavingHelp && id !== "postcard" && active instanceof HTMLElement) requestAnimationFrame(() => { if (active.isConnected) active.focus({ preventScroll: true }); });
  }, [store, helpOpen, remember, restore, closeLedger]);

  useEffect(() => {
    let stepped: PickHit | undefined;
    const reclaim = () => {
      if (stepped) store.hoverLedger(null, "keyboard");
      stepped = undefined;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      const s = store.getSnapshot();
      if (document.querySelector("dialog[open]")) return;
      if (isAwaitingReveal()) {
        // D6-02: the arrival plaque owns the window; the wordmark stays focusable for the reveal handoff, but Enter /
        // Space must not activate it (or any hidden HUD control) while the plaque still stands.
        const target = e.target instanceof Element ? e.target : document.activeElement;
        if ((e.key === "Enter" || e.key === " " || e.key === "Spacebar") && target?.closest(".hb-mark-btn")) e.preventDefault();
        return;
      }
      store.noteInput();
      if (e.key === "Escape") {
        if (helpOpen) closeHelp();
        else if (s.guideStop != null) store.closeGuide();
        else if (s.shipChoices?.length) store.set({ shipChoices: [] });
        else if (s.searchOpen) closeSearch();
        else if (compareTray.get().open) compareTray.close();
        else if (s.selected) closePanel();
        else if (s.ledgerOpen) closeLedger();
        else if (s.watch) store.stopWatch();
        else if (s.chartMode) store.set({ chartMode: false });
        else if (store.dismissHover()) { /* hover closes before camera automation */ }
        else store.stopAutomation();
        e.preventDefault();
        return;
      }
      if (s.shipChoices?.length || typing(e.target, e.key)) return;
      if ((PAN_KEYS[e.key] || e.key === "Home" || e.key === "End") && ownsNavigation(e.target)) return;
      if (e.key.length === 1 && !shortcuts) return;
      if ((e.key === "." || e.key === ",") && !s.watch) { e.preventDefault();
        stepped = stepHover(store, e.key === "." ? 1 : -1);
        if (stepped) addEventListener("pointermove", reclaim, { once: true });
        return; }
      if (PAN_KEYS[e.key]) {
        e.preventDefault();
        if (!s.watch) store.keyPan(PAN_KEYS[e.key], true);
        else if (e.key === "ArrowLeft") store.watchPrevious();
        else if (e.key === "ArrowRight") store.watchNext();
        return;
      }
      const entry = Object.entries(ACTIONS).find(([, a]) => (a.keys as readonly string[]).includes(e.key.length === 1 ? e.key.toLowerCase() : e.key));
      if (entry && !e.repeat) { e.preventDefault(); action(entry[0] as HarbourAction); }
    };
    // a released key always stops its pan (even when focus moved into a field meanwhile)
    const onKeyUp = (e: KeyboardEvent) => { if (PAN_KEYS[e.key]) store.keyPan(PAN_KEYS[e.key], false); };
    const onBlur = () => { for (const d of ["up", "down", "left", "right"] as const) store.keyPan(d, false); };
    addEventListener("keydown", onKey);
    addEventListener("keyup", onKeyUp);
    addEventListener("blur", onBlur);
    return () => { removeEventListener("pointermove", reclaim); reclaim(); removeEventListener("keydown", onKey); removeEventListener("keyup", onKeyUp); removeEventListener("blur", onBlur); };
  }, [store, closeSearch, closePanel, closeLedger, closeHelp, helpOpen, shortcuts, action]);

  return (
    <ActionContext.Provider value={action}><div
      onKeyDown={(e) => {
        // Native modal scrolling belongs to the dialog, including when focus rests on a button.
        if ((e.key === "PageUp" || e.key === "PageDown") && e.target instanceof Element && e.target.closest("dialog[open],.hb-compare")) e.stopPropagation();
      }}
      ref={root} className={`hb-ui${reducedMotion ? " hb-reduced" : ""}${capturing ? " hb-capturing" : ""}`} data-palette={palette ?? "day"} data-proof={proof || undefined} style={proof ? { ...PALETTE_FADE, ...proofInks(palette) } : PALETTE_FADE}>
      <a className="hb-skip hb-control hb-paper" href="#hb-ledger-title" onClick={(e) => { e.preventDefault(); if (isAwaitingReveal()) return; openLedger(store); requestAnimationFrame(() => document.querySelector<HTMLElement>("#hb-ledger-title, #hb-loading-ledger")?.focus()); }}>Skip to harbour readings</a>
      <ChartLabels overlays={overlays} tagBox={tagBox} />
      <HoverTag overlayRef={tagBox} />
      <CornerMark />
      {detailsStarted && <SectionErrorBoundary name="harbour-details" onRetry={() => setDetailPanels(() => lazy(preloadDetails))}
        fallback={(retry, attempts) => (ledgerOpen || searchOpen || selected) && <OverlayFailure scope="details" retry={retry} attempts={attempts} close={() => {
          if (searchOpen) closeSearch();
          if (selected) closePanel();
          if (ledgerOpen) closeLedger();
        }} />}><Suspense fallback={<DetailFallback closeLedger={closeLedger} closePanel={closePanel} closeSearch={closeSearch} />}>
        <DetailPanels closeLedger={closeLedger} closePanel={closePanel} closeSearch={closeSearch} />
      </Suspense></SectionErrorBoundary>}
      <PortolanStrip />
      <NauticalInstruments onLightPreview={onLightPreview} />
      {(ledgerOpen || selected || searchOpen || helpOpen) && <button type="button" className="hb-back-controls hb-control hb-paper" onClick={backToControls}>Back to harbour controls</button>}
      {helpOpen && <HelpSheet onClose={closeHelp} shortcuts={shortcuts} setShortcuts={(enabled) => { setShortcuts(enabled); saveShortcuts(enabled); }} />}
      <Postcard />
      {!!shipChoices?.length && <ShipChooser choices={shipChoices} />}
      <Guide />
      <WatchControls />
      <Slip helpOpen={helpOpen} />
      <Whisper />
      <div className="hb-sr" aria-live="polite">{[chartMode && "Chart mode on: names shown.", searchOpen && "Search open.", announce].filter(Boolean).join(" ")}</div>
    </div></ActionContext.Provider>
  );
}
