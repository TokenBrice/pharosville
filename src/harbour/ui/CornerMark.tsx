import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { SoundToggle } from "../audio/SoundToggle";
import { presentationCopy, usePresentation } from "./presentation";
import { truthState } from "./bits";
import { useStore, useUISlice } from "./hooks";
import { useFeedHealth } from "./feed-health";
import { ACTIONS, useHarbourAction, type HarbourAction } from "./KeyList";
import { usePanelSpace } from "./panel-space";
import { isArchipelago } from "./services";
import { PharosSeal } from "./PharosSeal";

/** v3: the three named altitudes of the continuous camera (1 / 2 / 3). */
const ALTITUDES = ["waterline", "passage", "atlas"] as const;
const DRAWER_ID = "hb-mark-drawer";

/**
 * The only persistent chrome (D11): the indigo seal, the wordmark and one live dot. Hover or keyboard focus opens the
 * state word and the key strip, whose keys are real buttons (search, ledger, chart, home); on touch the strip stays
 * open (harbour-ui.css). Whenever the reading is not plainly live the state word stays out at rest (O8-I7), and the
 * mark's shape says the state too (a dot live, a ring-and-bar stale, a ring unavailable).
 *
 * Compact windows (720 × 600, 600 × 720; harbour-ui.css `max-width: 960px`) keep the mark ONE row, clear of the sun:
 * seal, wordmark, state, Search and the sound, with the rest of the strip (Ledger, Names, Home, the three altitudes,
 * Help and controls) in a drawer under the More disclosure. The drawer is the same buttons in the same order (on wide
 * windows it is `display: contents`, so the strip reads exactly as before); it closes on Escape, an outside press or
 * an action taken from it.
 */
export function CornerMark() {
  const action = useHarbourAction();
  const model = useUISlice((s) => s.model);
  const ledgerOpen = useUISlice((s) => s.ledgerOpen);
  const chartMode = useUISlice((s) => s.chartMode);
  const display = presentationCopy(usePresentation());
  const t = truthState(model);
  const health = useFeedHealth();
  const live = t.word === "live" && !display && !health;
  const mark = usePanelSpace("mark", true) as RefObject<HTMLDivElement | null>; // tags keep clear of the strip (store.tagSpace)
  const altitudes = isArchipelago(useStore().ctx);
  const [drawer, setDrawer] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!drawer) return;
    const away = (e: PointerEvent) => { if (!mark.current?.contains(e.target as Node)) setDrawer(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [drawer, mark]);

  /** A key taken from the drawer closes it (on wide windows there is nothing to close). */
  const run = (id: HarbourAction) => { setDrawer(false); action(id); };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || !drawer) return;
    // the drawer closes before anything else Escape would do (App's window handler skips a handled key)
    e.preventDefault();
    setDrawer(false);
    toggle.current?.focus({ preventScroll: true });
  };

  return (
    <div ref={mark} className="hb-mark hb-paper" data-live={live} data-drawer={drawer} onKeyDown={onKeyDown}>
      <button
        type="button"
        className="hb-mark-btn"
        aria-label={`PharosVille — ${t.detail} ${display} ${health} Open the ledger.`}
        aria-expanded={ledgerOpen}
        onClick={() => action("ledger")}
      >
        <PharosSeal className="hb-mark-seal" />
        <span className="hb-mark-word">Pharos<i>Ville</i></span>
        <span className="hb-dot" data-state={t.state} aria-hidden="true" />
      </button>
      <span className="hb-mark-more">
        <div>
          <span className="hb-mark-state" role="status" data-state={t.state} title={`${t.detail} ${display}`}>{t.word} {display} {health}</span>
          <span className="hb-keys">
            <button type="button" onClick={() => run("search")} aria-label={ACTIONS.search.label}>
              <kbd aria-hidden="true">{ACTIONS.search.cap}</kbd>{ACTIONS.search.label}
            </button>
            <button ref={toggle} type="button" className="hb-mark-toggle" aria-label="More controls" aria-expanded={drawer} aria-controls={DRAWER_ID}
              onClick={() => setDrawer((open) => !open)}>
              More<svg viewBox="0 0 8 16" width="8" height="16" aria-hidden="true"><path d="M1.5 6.5L4 9l2.5-2.5" /></svg>
            </button>
            <span className="hb-mark-drawer" id={DRAWER_ID}>
              {(["ledger", "names", "home"] as const).map((id) => <button key={id} type="button" onClick={() => run(id)} aria-label={ACTIONS[id].label}
                aria-expanded={id === "ledger" ? ledgerOpen : undefined} aria-pressed={id === "names" ? chartMode : undefined}>
                <kbd aria-hidden="true">{ACTIONS[id].cap}</kbd>{id === "ledger" ? "Ledger" : ACTIONS[id].label}
              </button>)}
              {altitudes && <span className="hb-altitudes" role="group" aria-label="View altitude">
                {ALTITUDES.map((id) => <button key={id} type="button" onClick={() => run(id)} aria-label={`${ACTIONS[id].label} view`}>
                  <kbd aria-hidden="true">{ACTIONS[id].cap}</kbd>{ACTIONS[id].label}
                </button>)}
              </span>}
              <button type="button" onClick={() => run("help")}><span aria-hidden="true">⋯ </span>Help and controls</button>
            </span>
          </span>
        </div>
      </span>
      <SoundToggle />
    </div>
  );
}
