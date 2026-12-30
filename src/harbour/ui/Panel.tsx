import { useEffect, useRef, useState } from "react";
import { deadRecords } from "../model/obituary";
import { isTokenizedFund, type EndpointKey } from "../model/types";
import { DEV_OVERRIDE_KEYS } from "../readings/bind";
import { Freshness } from "./bits";
import { age } from "./format";
import { guideStopFor } from "./guide-stop";
import { usePresence, useStore, useSticky, useUISlice } from "./hooks";
import { CompareAction } from "./panel-actions/CompareAction";
import { PanelActions, PanelOutbound } from "./panel-actions/PanelActions";
import { usePanelSpace } from "./panel-space";
import { ChartRoomPanel, CustomsPanel, FarPortsPanel, FlowPanel, HarbourmasterPanel, HarbourPanel, KeepersLogPanel, PharosPanel, RedPassagePanel, RegistryPanel, SetPiecePanel, ShoalsPanel, StormPanel, WarehousePanel } from "./panels/LandmarkPanels";
import { Head } from "./panels/PanelParts";
import { BoatPanel, FundPanel } from "./panels/VesselPanels";
import { ObituaryPanel, WreckPanel } from "./panels/WreckPanels";
import { ShipyardPanel, YardCoinPanel } from "./panels/YardPanels";
import { placeName } from "./places";
import type { PickHit } from "./services";
import { hasObservations, READING_NAMES, sourceTruth, useReadingNow } from "./source-state";
import type { HarbourUIStore } from "./store";

/** Dev only: URL reading overrides bend the world, not the payloads this panel reads, so say so. */
function DevOverrideNote({ store }: { store: HarbourUIStore }) {
  if (!store.ctx.services.get("readings")?.overridden) return null;
  const q = new URLSearchParams(location.search);
  const keys = DEV_OVERRIDE_KEYS.filter((k) => q.has(k)).map((k) => `${k}=${q.get(k)}`).join(" ");
  return <p className="hb-caption hb-dev-override" role="note">Dev override ({keys}): the world shows forced readings; the figures below are the live data.</p>;
}

export function SidePanel({ onClose }: { onClose: () => void }) {
  const store = useStore();
  const selected = useUISlice((s) => s.selected);
  const [mounted, shown] = usePresence(selected != null, 220);
  const hit = useSticky(selected);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const panel = usePanelSpace("panel", mounted && selected != null);
  const origin = useUISlice((s) => s.ledgerOrigin);
  const guideStop = hit ? guideStopFor(hit) : null;
  const key = hit ? `${hit.kind}:${hit.id}` : "";
  const [peekKey, setPeekKey] = useState<string | null>(null);
  const peek = key !== "" && peekKey === key;
  useEffect(() => { if (selected && mounted) titleRef.current?.focus({ preventScroll: true }); }, [key, selected, mounted]);
  if (!mounted || !hit) return null;
  return (
    <aside ref={panel} inert={selected == null} className="hb-panel hb-paper hb-neat hb-fade" data-shown={shown && selected != null} data-peek={peek || undefined} aria-labelledby="hb-panel-title" role="complementary">
      <PanelActions />
      {/* below 900 px the record docks to its head, so the harbour shows above it (harbour-ui.css .hb-peek) */}
      <button type="button" className="hb-copy hb-peek" style={{ top: 52, right: 12 }} aria-pressed={peek} onClick={() => setPeekKey(peek ? null : key)}>Peek harbour</button>
      <button type="button" className="hb-close" aria-label="Close panel (Esc)" onClick={onClose}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
      </button>
      <DevOverrideNote store={store} />
      {origin && <button type="button" className="hb-return hb-textbtn" onClick={() => store.returnToLedger()}>Return to ledger</button>}
      <div className="hb-panel-record">
        <PanelContent hit={hit} titleRef={titleRef} key={key} />
        <PanelOutbound />
        <CompareAction />
        {guideStop != null && <button type="button" className="hb-textbtn hb-how" onClick={() => store.startGuide(guideStop)}>How to read this</button>}
        <PanelSources hit={hit} />
      </div>
    </aside>
  );
}

/** The sources a record reads, in the order the folio prints them. */
function panelSources(store: HarbourUIStore, hit: PickHit): EndpointKey[] {
  const boat = hit.kind === "boat" ? (store.boat?.(hit.id) ?? store.getSnapshot().model?.boats.find((x) => x.id === hit.id)) : null;
  const sources: EndpointKey[] = hit.kind === "boat" && boat?.state === "wrecked" ? []
    : hit.kind === "boat" && isTokenizedFund(boat) ? ["stablecoins"]
      : hit.kind === "boat" ? ["stablecoins", "pegSummary", "stress", "safetyGrades", "mintBurn"]
        : hit.kind === "harbour" ? ["stablecoins", "chains"]
          : hit.id === "pharos" || hit.id === "chartroom" ? ["stability"]
            : hit.id === "shoals" ? ["stablecoins", "pegSummary"] : hit.id === "storm-mast" ? ["stablecoins", "stress"]
              : hit.id === "mint" || hit.id === "burn" || hit.id === "customs-house" || hit.id === "tide-board" ? ["mintBurn"]
                : hit.id === "registry" ? ["stablecoins", "safetyGrades"]
                  : hit.id === "civic-acropolis" || hit.id === "warehouse" || hit.id === "reserve-anchorage" ? ["stablecoins"]
                    : hit.id === "pharos-crag" ? ["stability"] : [];
  return sources;
}

/**
 * The single verification footer (replacing a wall of repeated feet): one inline bar, `● All 5 feeds current ·
 * Observed 2 min ago · Sources & timestamps`, that opens on every source's full dated sentence (a vessel's five feet
 * live here; a reading that is not current also flags itself in place) and the Keeper's Log for each.
 */
function PanelSources({ hit }: { hit: PickHit }) {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  const now = useReadingNow(model?.builtAtMs);
  const sources = panelSources(store, hit);
  if (!sources.length) return null;
  // a vessel's five feet and a harbour's two (supply, chain comparisons) print here, once, not in the record's body
  const feet = hit.kind === "boat" || hit.kind === "harbour";
  const truths = sources.map((k) => sourceTruth(model, k));
  const lagging = truths.filter((t) => t.state !== "current").length;
  const stamps = truths.map((t) => t.sourceUpdatedAtMs).filter((v): v is number => v != null && Number.isFinite(v) && v >= 0);
  const oldest = stamps.length ? Math.max(0, (now - Math.min(...stamps)) / 1000) : null;
  const worst = truths.find((t) => t.state === "unavailable" || t.state === "unknown")?.state ?? truths.find((t) => t.state === "stale")?.state ?? "current";
  const n = sources.length;
  const unobserved = sources.filter((key) => {
    if (key !== "pegSummary" && key !== "stress") return false;
    if (key === "pegSummary" && model?.readings.shoals.length) return false;
    return sourceTruth(model, key).state === "current" && !hasObservations(model, key);
  });
  const head = unobserved.length ? unobserved.map((key) => READING_NAMES[key] + " unavailable: no observations").join(" · ")
    : lagging === 0 ? (n === 1 ? "Feed current" : `All ${n} feeds current`) : `${lagging} of ${n} ${n === 1 ? "feed" : "feeds"} not current`;
  return (
    <details className="hb-sources hb-provenance">
      <summary>
        <span className="hb-dot" data-state={unobserved.length ? "unavailable" : worst} aria-hidden="true" />
        <span>{head}</span>
        {oldest != null && <span>{oldest < 90 ? "Observed just now" : `Observed ${age(oldest)} ago`}</span>}
        <span className="hb-provenance-open">Sources &amp; timestamps</span>
      </summary>
      {feet && sources.map((source) => <Freshness key={source} model={model} source={source} />)}
      <ul className="hb-provenance-log">{sources.map((source) => <li key={source}><button type="button" className="hb-textbtn" onClick={() => store.select({ kind: "landmark", id: "keeperslog" }, { fly: false })}>{READING_NAMES[source]} · source state and observation time</button></li>)}</ul>
    </details>
  );
}

function PanelContent({ hit, titleRef }: { hit: PickHit; titleRef: React.RefObject<HTMLHeadingElement | null> }) {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  if (hit.kind === "boat") {
    const b = model?.boats.find((x) => x.id === hit.id);
    if (b?.state === "wrecked" && deadRecords().has(b.id)) return <ObituaryPanel id={b.id} titleRef={titleRef} />;
    if (b && isTokenizedFund(b)) return <FundPanel b={b} titleRef={titleRef} />;
    return b ? <BoatPanel b={b} titleRef={titleRef} /> : <Head kicker="Vessel" title={hit.id} sub="no longer on the register" titleRef={titleRef} />;
  }
  if (hit.kind === "wreck") return <ObituaryPanel id={hit.id} titleRef={titleRef} />;
  if (hit.kind === "harbour") return <HarbourPanel chain={hit.id} model={model} titleRef={titleRef} />;
  if (hit.kind === "yard") return <YardCoinPanel id={hit.id} titleRef={titleRef} />;
  const L = store.ctx.services.get("layout");
  const name = placeName(L ?? null, hit.id);
  switch (hit.id) {
    case "pharos": return <PharosPanel model={model} titleRef={titleRef} />;
    case "shoals": return <ShoalsPanel model={model} titleRef={titleRef} />;
    case "customs-house": case "tide-board": return <CustomsPanel model={model} titleRef={titleRef} />;
    case "mint": return <FlowPanel side="mint" model={model} titleRef={titleRef} />;
    case "burn": return <FlowPanel side="burn" model={model} titleRef={titleRef} />;
    case "slipway": return <ShipyardPanel titleRef={titleRef} />;
    case "storm-mast": return <StormPanel model={model} titleRef={titleRef} />;
    case "wreck-cove": return <WreckPanel model={model} titleRef={titleRef} />;
    case "far-ports": return <FarPortsPanel model={model} titleRef={titleRef} />;
    case "the-roads": return <RedPassagePanel titleRef={titleRef} />;
    case "harbourmaster": return <HarbourmasterPanel titleRef={titleRef} />;
    case "chartroom": return <ChartRoomPanel model={model} titleRef={titleRef} />;
    case "keeperslog": return <KeepersLogPanel model={model} titleRef={titleRef} />;
    case "registry": return <RegistryPanel model={model} titleRef={titleRef} />;
    case "warehouse": case "reserve-anchorage": return <WarehousePanel id={hit.id} model={model} titleRef={titleRef} />;
    case "stroll-garden": case "pharos-crag": case "civic-acropolis": case "heptastadion-arch": case "heptastadion": return <SetPiecePanel id={hit.id} model={model} titleRef={titleRef} />;
    default: return <Head kicker="Landmark" title={name} titleRef={titleRef} />;
  }
}
