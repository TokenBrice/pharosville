import type { KeyboardEvent, RefObject } from "react";
import { presentationCopy, usePresentation } from "./presentation";
import { truthState } from "./bits";
import { useUISlice } from "./hooks";
import { useFeedHealth } from "./feed-health";
import { ACTIONS, useHarbourAction, type HarbourAction } from "./KeyList";
import { usePanelSpace } from "./panel-space";
import { PharosSeal } from "./PharosSeal";
import { DispatchSlip } from "./DispatchSlip";
import { isAwaitingReveal } from "../engine/input";
import { SoundMutePill } from "../audio/SoundToggle";

/**
 * Top-left of the Three-Point Maritime Folio: the engraved colophon (the indigo seal, the wordmark and one live dot),
 * three crisp icon triggers (Search /, Ledger L, Help ?) and, tucked under it, the one-line Live Harbour Dispatch.
 * A few hundred pixels at most at any width, so it never runs into the Pharos's smoke. The altitudes, Names, Home,
 * Eight Views and Sound live with the bottom-right instruments; the ports with the bottom-left portolan.
 *
 * Whenever the reading is not plainly live the state word stands in the colophon (O8-I7) and the mark's shape says
 * it too (a dot live, a ring-and-bar stale, a ring unavailable); while live, the word is kept for assistive tech only.
 */
export function CornerMark() {
  const action = useHarbourAction();
  const run = (id: HarbourAction) => { if (!isAwaitingReveal()) action(id); };
  const blockMarkActivation = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (isAwaitingReveal() && (e.key === "Enter" || e.key === " " || e.key === "Spacebar")) e.preventDefault();
  };
  const model = useUISlice((s) => s.model);
  const ledgerOpen = useUISlice((s) => s.ledgerOpen);
  const display = presentationCopy(usePresentation());
  const t = truthState(model);
  const health = useFeedHealth();
  const live = t.word === "live" && !display && !health;
  const mark = usePanelSpace("mark", true) as RefObject<HTMLDivElement | null>; // tags keep clear of the colophon (store.tagSpace)

  return (
    <div ref={mark} className="hb-mark" data-live={live}>
      <div className="hb-mark-row hb-paper">
        <button type="button" className="hb-mark-btn" aria-label={`PharosVille — ${t.detail} ${display} ${health} Open the ledger.`}
          aria-expanded={ledgerOpen} onKeyDown={blockMarkActivation} onClick={() => run("ledger")}>
          <PharosSeal className="hb-mark-seal" />
          <span className="hb-mark-word">Pharos<i>Ville</i></span>
          <span className="hb-dot" data-state={t.state} aria-hidden="true" />
        </button>
        <span className="hb-mark-state" role="status" data-state={t.state} title={`${t.detail} ${display}`}>{t.word} {display} {health}</span>
        <span className="hb-keys" role="group" aria-label="Harbour controls">
          <button type="button" onClick={() => run("search")} aria-label={ACTIONS.search.label} title="Search (/)">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="6.8" cy="6.8" r="4.6" /><path d="M10.3 10.3l4 4" /></svg>
            <span className="hb-key-word">Search</span><kbd aria-hidden="true">{ACTIONS.search.cap}</kbd>
          </button>
          <button type="button" onClick={() => run("ledger")} aria-label={ACTIONS.ledger.label} aria-expanded={ledgerOpen} title="Ledger and legend (L)">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 4.2C6.4 3 4.2 2.8 2 3.4v9.4c2.2-.6 4.4-.4 6 .8 1.6-1.2 3.8-1.4 6-.8V3.4c-2.2-.6-4.4-.4-6 .8zM8 4.2v9.4" /></svg>
            <span className="hb-key-word">Ledger</span><kbd aria-hidden="true">{ACTIONS.ledger.cap}</kbd>
          </button>
          <button type="button" className="hb-key-help" onClick={() => run("help")} aria-label={ACTIONS.help.label} title="Help and controls (?)">
            <span aria-hidden="true">?</span>
          </button>
        </span>
        <SoundMutePill />
      </div>
      <DispatchSlip />
    </div>
  );
}
