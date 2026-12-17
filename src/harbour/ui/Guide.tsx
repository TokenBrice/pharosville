import { useEffect, useRef } from "react";
import { BOATS_GUIDE, BOAT_SIGNALS_RULE, FOG_GUIDE, PHAROS_GUIDE, RESERVE_RULE, SAIL_RULE, SEA_RULE, STATION_RULE } from "./facts";
import { useStore, useUISlice } from "./hooks";
import { qualificationCopy, readingSentence } from "./source-state";
import { isCoreBoat, isTokenizedFund, type EndpointKey } from "../model/types";
import { getFeed, type PickHit } from "./services";
import { guideStopFor } from "./store";

/** The Shoals stop: how a coin aground prints (P1-15 Moonlit Shoals: every slot inverts, >= 3:1 on the moonlit plate). */
export const SHOALS_PLATE = "A coin aground prints as a dark, inverted hull on the pale reef, by day and by moonlight. The reef charts 20 berths and finds more on a bad day.";
/** The Weather stop: the moments that only honest, current readings earn (never stale or missing data). */
export const WEATHER_MOMENTS = "A rainbow, or by night a faint clearing of the sky, appears only when current readings recover during your visit from Alert or worse to Watch or calmer. Seasonal petals and fireflies drift only on current Calm readings, never while data is stale or missing.";

const STOPS: Array<{ title: string; body: string; target: string; sources: EndpointKey[] }> = [
  { title: "The Pharos: market-wide stability", body: PHAROS_GUIDE, target: "pharos", sources: ["stability"] },
  { title: "Boats and piers: supply by chain", body: `${BOATS_GUIDE} Tokenized funds held as reserve backing lie furled in Reserve Anchorage off the Bonded Warehouse, outside core stablecoin totals and Safety Scores.`, target: "far-ports", sources: ["stablecoins"] },
  { title: "The Shoals: off-peg coins", body: `${SAIL_RULE} ${SEA_RULE} ${SHOALS_PLATE}`, target: "shoals", sources: ["stablecoins", "pegSummary"] },
  { title: "Weather: early warning", body: `${STATION_RULE} ${BOAT_SIGNALS_RULE} ${WEATHER_MOMENTS}`, target: "storm-mast", sources: ["stablecoins", "stress"] },
  { title: "The Keeper’s Log: freshness", body: `Fog means stale data. ${FOG_GUIDE} As the fog thickens, the ink outlines may also print a pixel out of register, like a woodblock slipped off its marks.`, target: "keeperslog", sources: [] },
];
/** The stop that explains a selection: one rule, shared with the store (which glides the camera to each stop). */
export { guideStopFor };

/** Mount beside the help sheet; it remains silent until startGuide() is explicitly called (each stop then glides there). */
export function Guide() {
  const stop = useUISlice((s) => s.guideStop);
  return stop == null ? null : <GuideReading stop={stop} />;
}
function GuideReading({ stop }: { stop: number }) {
  const store = useStore(), model = useUISlice((s) => s.model);
  const selected = useUISlice((s) => s.selected);
  const head = useRef<HTMLHeadingElement>(null), inspected = useRef(false);
  useEffect(() => {
    const origin = document.activeElement;
    return () => {
      if (inspected.current) {
        // Inspect can reopen the same record without remounting its heading.
        document.getElementById("hb-panel-title")?.focus();
        return;
      }
      if (document.activeElement !== document.body && !document.activeElement?.closest(".hb-guide")) return;
      const target = origin instanceof HTMLElement && origin !== document.body && origin.isConnected && !origin.closest("[inert]") ? origin : document.querySelector<HTMLElement>(".hb-mark-btn");
      target?.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => { head.current?.focus({ preventScroll: true }); }, [stop]);
  const reading = STOPS[stop];
  const subject = selected && guideStopFor(selected) === stop ? selected : null;
  const boat = subject?.kind === "boat" ? model?.boats.find((b) => b.id === subject.id)
    : !subject && stop === 1 ? model?.boats.find((b) => isCoreBoat(b) && b.state !== "wrecked") : null;
  const hit: PickHit = subject ?? (boat ? { kind: "boat", id: boat.id } : { kind: "landmark", id: reading.target });
  const fund = isTokenizedFund(boat);
  const title = subject?.kind === "harbour" ? `${subject.id}: supply by chain`
    : subject?.kind === "boat" ? `${boat?.symbol ?? subject.id}: ${fund ? "Reserve Anchorage" : "supply by chain"}` : reading.title;
  const available = (hit.kind !== "boat" || (!!boat && boat.state !== "wrecked")) && !!store.picking.worldPosition(hit);
  // the same disclosure as the Pharos panel, tag and ledger when the index was computed without an input
  const qualification = qualificationCopy(getFeed(store.ctx)?.payloads);
  return <section className="hb-guide hb-paper hb-neat" role="dialog" aria-modal="false" aria-labelledby="hb-guide-title" onKeyDown={(e) => {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); store.closeGuide(); }
  }}>
    <h2 className="hb-sec-h hb-sc"><span id="hb-guide-title">How to read the harbour</span> {stop + 1} of {STOPS.length}</h2>
    <div className="hb-guide-body" key={stop} tabIndex={0}>
      <h3 className="hb-title" tabIndex={-1} ref={head}>{title}</h3>
      <p className="hb-why">{fund ? RESERVE_RULE : reading.body}</p>
      {stop === 0 && qualification && <p className="hb-caption">{qualification}</p>}
      {reading.sources.map((source) => <p key={source} className="hb-caption">{readingSentence(model, source)}</p>)}
      {subject?.kind === "harbour" && <p className="hb-caption">{readingSentence(model, "chains")}</p>}
      {!available && <p className="hb-caption">This subject is unavailable here. You can still read its explanation.</p>}
    </div>
    <div className="hb-reading-actions">
      <button type="button" className="hb-control" disabled={stop === 0} onClick={() => store.startGuide(stop - 1)}>Back</button>
      <button type="button" className="hb-control" disabled={stop === STOPS.length - 1} onClick={() => store.startGuide(stop + 1)}>Next</button>
      <button type="button" className="hb-control" disabled={!available} onClick={() => { inspected.current = true; store.closeGuide(); store.select(hit); }}>Inspect reading</button>
      <button type="button" className="hb-control" onClick={() => store.closeGuide()}>Close guide</button>
    </div>
  </section>;
}
