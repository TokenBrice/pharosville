import { useEffect, useId, useRef, useState } from "react";
import { isCoreBoat, type Boat, type DewsBand, type HarbourModel } from "../model/types";
import { buildHarbourDispatch } from "./dispatch";
import { bps, titleCase } from "./format";
import { useStore, useUISlice } from "./hooks";
import { hasObservations, readingSentence, sourceTruth } from "./source-state";
import { stamped } from "./bits";
import type { PickHit } from "./services";

const SEVERITY: Record<DewsBand, number> = { CALM: 0, WATCH: 1, ALERT: 2, WARNING: 3, DANGER: 4 };
/** How many named rows each register of the expanded dispatch lists before it hands on to its station. */
const ROWS = 6;

export interface Dispatch {
  /** The PSI, only while its source is current and the lantern is lit. */
  psi: { score: number; band: string | null } | null;
  /** Coins at Alert or worse, worst first; null when the stress reading is not current (never a calm default). */
  alerts: Boat[] | null;
  /** Coins observed off peg (the Shoals), furthest first; null when the peg reading is not current. */
  depegs: Boat[] | null;
  /** The one vessel the line offers to inspect: the furthest off peg, else the worst early warning. */
  lead: Boat | null;
}

/**
 * The opening frame's live reading, from the installed model alone (no request, no invented figure). Each register
 * speaks only while its own source is current; a stale or unavailable reading is left to the corner's state word
 * and the Keeper's Log rather than printed as if it were today's.
 */
export function readDispatch(model: HarbourModel | null): Dispatch {
  const core = (model?.boats ?? []).filter((b) => isCoreBoat(b) && b.state !== "wrecked");
  const current = (k: Parameters<typeof sourceTruth>[1]) => sourceTruth(model, k).state === "current";
  const p = model?.readings.psi;
  const psi = p?.lit && !p.stale && p.score != null && Number.isFinite(p.score) && current("stability") ? { score: p.score, band: p.band ?? null } : null;
  const alerts = current("stablecoins") && current("stress") && hasObservations(model, "stress") ? core.filter((b) => b.dews && SEVERITY[b.dews] >= SEVERITY.ALERT)
    .sort((a, b) => SEVERITY[b.dews!] - SEVERITY[a.dews!] || (b.dewsScore ?? 0) - (a.dewsScore ?? 0)) : null;
  const depegs = current("stablecoins") && current("pegSummary") && (hasObservations(model, "pegSummary") || core.some((b) => b.activeDepeg)) ? core.filter((b) => b.activeDepeg)
    .sort((a, b) => Math.abs(b.pegDeviationBps ?? 0) - Math.abs(a.pegDeviationBps ?? 0)) : null;
  return { psi, alerts, depegs, lead: depegs?.[0] ?? alerts?.[0] ?? null };
}

/**
 * The Live Harbour Dispatch (top-left, under the colophon): one whisper-quiet line of the highest-salience live
 * readings (`PSI 94.1 · 28 alerts · Inspect HCHF`), the Shoals' count in the reserved One Scarlet only when a coin is
 * actually off peg. The line discloses a sourced folio: the coins off peg, the early warnings and the beacon, each
 * row one press from its vessel or station, each register closed by its own dated source sentence. New readings
 * update it in place; it never moves the camera on its own.
 */
export function DispatchSlip() {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLButtonElement>(null);
  const folioId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const d = readDispatch(model);
  const full = buildHarbourDispatch(model);
  const extras = (full?.entries ?? []).filter((e) => e.kind === "flow" || e.kind === "voyage");
  if (!d.psi && !d.alerts && !d.depegs) return null;
  const go = (hit: PickHit) => { setOpen(false); store.select(hit); };
  const offPeg = d.depegs?.length ?? 0, alerts = d.alerts?.length ?? 0;
  const parts = [
    d.psi && `PSI ${d.psi.score.toFixed(1)}`,
    d.alerts && `${alerts} ${alerts === 1 ? "coin" : "coins"} at Alert or worse`,
    offPeg > 0 && `${offPeg} off peg`,
  ].filter(Boolean).join(", ");
  return (
    <div ref={root} className="hb-dispatch hb-paper" data-open={open}
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); line.current?.focus({ preventScroll: true }); } }}>
      <div className="hb-dispatch-row">
        <button ref={line} type="button" className="hb-dispatch-line" aria-expanded={open} aria-controls={folioId}
          aria-label={`Harbour dispatch: ${parts}.`} onClick={() => setOpen((o) => !o)}>
          {d.psi && <span>PSI <b className="hb-num">{d.psi.score.toFixed(1)}</b></span>}
          {d.alerts && <span><b className="hb-num">{alerts}</b> {alerts === 1 ? "alert" : "alerts"}</span>}
          {offPeg > 0 && <span className="hb-down"><b className="hb-num">{offPeg}</b> off peg</span>}
          <svg viewBox="0 0 8 16" width="8" height="16" aria-hidden="true"><path d="M1.5 6.5L4 9l2.5-2.5" /></svg>
        </button>
        {d.lead && <button type="button" className="hb-dispatch-inspect" onClick={() => go({ kind: "boat", id: d.lead!.id })}>Inspect {d.lead.symbol}</button>}
      </div>
      {open && (
        <div id={folioId} className="hb-dispatch-folio" role="region" aria-label="Harbour dispatch">
          {d.depegs && (
            <section>
              <h3 className="hb-sc">Off peg · The Shoals</h3>
              {d.depegs.length ? <ul className="hb-list">{d.depegs.slice(0, ROWS).map((b) => (
                <li key={b.id}><button type="button" className="hb-row" onClick={() => go({ kind: "boat", id: b.id })}>
                  <span><b>{b.symbol}</b></span><span className="hb-num hb-down">{bps(b.pegDeviationBps)}</span>
                </button></li>
              ))}</ul> : <p className="hb-caption">No coin is observed off peg.</p>}
              {d.depegs.length > ROWS && <button type="button" className="hb-textbtn" onClick={() => go({ kind: "landmark", id: "shoals" })}>All {d.depegs.length} on the Shoals</button>}
              <p className="hb-caption">{stamped(readingSentence(model, "pegSummary"))}</p>
            </section>
          )}
          {d.alerts && (
            <section>
              <h3 className="hb-sc">Early warnings · Alert or worse</h3>
              {d.alerts.length ? <ul className="hb-list">{d.alerts.slice(0, ROWS).map((b) => (
                <li key={b.id}><button type="button" className="hb-row" onClick={() => go({ kind: "boat", id: b.id })}>
                  <span><b>{b.symbol}</b> <em>{titleCase(b.dews!)}</em></span><span className="hb-num">{b.dewsScore != null ? Math.round(b.dewsScore) : "—"}</span>
                </button></li>
              ))}</ul> : <p className="hb-caption">No coin is at Alert or worse.</p>}
              {d.alerts.length > ROWS && <button type="button" className="hb-textbtn" onClick={() => go({ kind: "landmark", id: "storm-mast" })}>All {d.alerts.length} at the Storm-signal Station</button>}
              <p className="hb-caption">{stamped(readingSentence(model, "stress"))}</p>
            </section>
          )}
          {d.psi && (
            <section>
              <h3 className="hb-sc">The beacon</h3>
              <ul className="hb-list"><li><button type="button" className="hb-row" onClick={() => go({ kind: "landmark", id: "pharos" })}>
                <span><b>Pharos Stability Index</b>{d.psi.band && <em> {titleCase(d.psi.band)}</em>}</span><span className="hb-num">{d.psi.score.toFixed(1)}</span>
              </button></li></ul>
              <p className="hb-caption">{stamped(readingSentence(model, "stability"))}</p>
            </section>
          )}
          {extras.length > 0 && (
            <section>
              <h3 className="hb-sc">Flows &amp; voyages</h3>
              <ul className="hb-list">{extras.map((e) => (
                <li key={e.id}><button type="button" className="hb-row" onClick={() => go(e.target)}>
                  <span><b>{e.headline}</b> <em>{e.detail}</em></span>
                </button></li>
              ))}</ul>
            </section>
          )}
          <p className="hb-caption">Flows: <button type="button" className="hb-textbtn" onClick={() => go({ kind: "landmark", id: "customs-house" })}>Customs House</button> keeps the covered mint and burn books.</p>
        </div>
      )}
    </div>
  );
}
