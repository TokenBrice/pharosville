import { Fragment, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { CAUSE_META } from "@shared/lib/cause-of-death";
import { deadRecords, FAMILIES, FAMILY_ORDER, type CauseFamily } from "../model/obituary";
import { anniversaryToday, worldToday } from "../model/anniversary";
import { isCoreBoat, isTokenizedFund, type Boat, type EndpointKey, type HarbourModel } from "../model/types";
import { ChainSplit, chainLogo, Crest, DEWS_INK, FleetStrip, FlowBars, Freshness, Logo, PSI_INK, Sparkline, TideBars } from "./bits";
import { ANNIVERSARY_RULE, FLOW_RULE, HULL_RULE, LETTERING_RULE, OFFICE_RULE, RESERVE_RULE, SAIL_RULE, SEA_RULE, WREATH_RULE, WRECK_RULE, alertCountLine, allocationLine, supplyTotalLine, BOAT_SIGNALS_RULE, circuitStops, FAR_PORTS_LINE, flowTotals, MAIDEN_LINE, REEF_FLARE_LINE, obituaryText, officeLine, quoted, SOUND_FLOW, SOUND_PHAROS, SOUND_SURF, STATION_RULE, stationFact, stormSignalLine, whereLine, whyHere, wreckDate, wreckFormLine, type Whereabouts } from "./facts";
import { age, bps, causeName, MINUS, money, supplyFigure, pctChange, pegName, share, titleCase, vesselKind } from "./format";
import { coverageLabel, hasObservations, observedEmpty, qualificationCopy, readingCoverage, readingSentence, READING_NAMES, sourceTruth, useReadingNow } from "./source-state";
import { presentationCopy, usePresentation } from "./presentation";
import { psiObservations, psiChange, psiRange, type PsiObservation } from "./charts";
import { truthCopy } from "./truth-copy";
import { useFeedHealth } from "./feed-health";
import { coinNet, coverageLine, CUSTOMS_BARS, flowValued, flowWindow, grossFlow, NET_UNAVAILABLE, VALUATION_UNKNOWN, type CoinFlow } from "./flow-copy";
import { gradeTally } from "../civic/yard";
import { hasFlowDay } from "../civic/flows";
import { CHAIN_COLOR, placeName, scopeName } from "./places";
import { expectedLabel, groupYard, launchedFromYard, PHASE_NAME, PHASES, STAGE_NAME, STAGE_OF, UPCOMING_URL, yardCoins, YARD_EXPLANATION, type YardCoin } from "./yard";

/** The hull each phase stands for, in one word (the build line's second row). */
const STAGE_WORD = { keel: "keel", ribs: "frames", planked: "planks", painted: "paint", rigged: "rigging" } as const;

const signed = (v: number) => (v < 0 ? MINUS : "") + Math.abs(v).toFixed(2);
import { stormTrend } from "../weather/director";
import { usePresence, useStore, useSticky, useUISlice } from "./hooks";
import { getFeed, getLayout, getLighthouse, titanName, type PickHit } from "./services";
import { footprintBounds, frameSubject, usableSpace } from "./camera-moves";
import { nextPort, selectPlace, SET_PIECES, shortPort } from "./PortolanStrip";
import * as THREE from "three";
import type { HarbourUIStore } from "./store";
import { DEV_OVERRIDE_KEYS } from "../readings/bind";
import { DayBook } from "./DayBook";
const DecorativeCalendar = lazy(() => import("./DecorativeCalendar").then((m) => ({ default: m.DecorativeCalendar })));
import { usePanelSpace } from "./panel-space";
import { guideStopFor } from "./Guide";
import { CoinReadings } from "./coin-readings/CoinReadings";
import { MortalityAtlas } from "./Ledger";
import { HarbourReports } from "./harbour-report/HarbourReports";
import { PanelActions, PanelOutbound } from "./panel-actions/PanelActions";
import { CompareAction } from "./panel-actions/CompareAction";
import { AudioRite } from "./harbour-report/AudioRite";

const VesselSpecimen = lazy(() => import("./VesselSpecimen"));
const TransparentAtlas = lazy(() => import("./TransparentAtlas"));
/** A closed disclosure whose body (a lazy chunk) is fetched only when it is first opened. */
function LazySec({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="hb-sec" onToggle={(e) => { if (e.currentTarget.open) setOpen(true); }}><summary className="hb-sec-h hb-sc">{title}</summary>
    {open && <Suspense fallback={<p className="hb-caption">Cutting the block…</p>}>{children}</Suspense>}</details>;
}
import { PharosSeal } from "./PharosSeal";

type Raw = Record<string, unknown>;
const raw = (store: HarbourUIStore, key: string): Raw | null => {
  const feed = getFeed(store.ctx);
  return ((feed?.payloads as Record<string, { data?: unknown } | undefined> | undefined)?.[key]?.data as Raw | undefined) ?? null;
};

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

interface HeadProps { kicker: string; title: string; sub?: ReactNode; where?: string; logo?: ReactNode; actions?: ReactNode; titleRef: React.RefObject<HTMLHeadingElement | null> }
/**
 * The top folio plate (above the fold): an engraved double neatline with kento registration corners (harbour-ui.css
 * `.hb-panel-head`), the indigo seal at the kicker, the subject's crest, a monumental title and, promoted out of any
 * disclosure, the subject's spatial actions (Follow her, Show voyage, Prev / Next; Next port, View fleet).
 */
function Head({ kicker, title, sub, where, logo, actions, titleRef }: HeadProps) {
  return (
    <header className="hb-panel-head">
      <span className="hb-kicker hb-sc"><PharosSeal className="hb-folio-seal" />{kicker}</span>
      <div className="hb-title-row">
        {logo}
        <div>
          <h2 id="hb-panel-title" className="hb-title" data-long={title.length > 10 ? (title.length > 13 ? "2" : "1") : undefined} tabIndex={-1} ref={titleRef}>{title}</h2>
          {(sub || where) && <div className="hb-sub">{sub}{sub && where && " · "}{where && <em>{where}</em>}</div>}
        </div>
      </div>
      {actions && <div className="hb-folio-actions" role="group" aria-label={`${title}: actions`}>{actions}</div>}
    </header>
  );
}

function Scenery({ children }: { children: ReactNode }) {
  return <details className="hb-scenery hb-sec"><summary>How this appears in the harbour</summary>{children}</details>;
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
                  : hit.id === "warehouse" || hit.id === "reserve-anchorage" ? ["stablecoins"]
                    : hit.id === "pharos-crag" ? ["stability"] : [];
  return sources;
}

/** A source's foot printed in place only when that reading is not current: the honesty flag stays beside its figures. */
function InlineFreshness({ model, source }: { model: HarbourModel | null; source: EndpointKey }) {
  return sourceTruth(model, source).state === "current" ? null : <Freshness model={model} source={source} />;
}

/**
 * The single verification footer (replacing a wall of repeated feet): one inline bar, `● All 5 feeds current ·
 * Observed 2 min ago · Sources & timestamps`, that opens on every source's full dated sentence (a vessel's five feet
 * live here; a reading that is not current also flags itself in place) and the Keeper's Log for each.
 */
function PanelSources({ hit }: { hit: PickHit }) {
  const store = useStore();
  const now = useReadingNow();
  const model = useUISlice((s) => s.model);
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
  const head = lagging === 0 ? (n === 1 ? "Feed current" : `All ${n} feeds current`) : `${lagging} of ${n} ${n === 1 ? "feed" : "feeds"} not current`;
  return (
    <details className="hb-sources hb-provenance">
      <summary>
        <span className="hb-dot" data-state={worst} aria-hidden="true" />
        <span>{head}</span>
        {oldest != null && <span>{oldest < 90 ? "Observed just now" : `Observed ${age(oldest)} ago`}</span>}
        <span className="hb-provenance-open">Sources &amp; timestamps</span>
      </summary>
      {feet && sources.map((source) => <Freshness key={source} model={model} source={source} />)}
      <ul className="hb-provenance-log">{sources.map((source) => <li key={source}><button type="button" className="hb-textbtn" onClick={() => store.select({ kind: "landmark", id: "keeperslog" }, { fly: false })}>{READING_NAMES[source]} · source state and observation time</button></li>)}</ul>
    </details>
  );
}

function Sec({ title, children }: { title: string; children: ReactNode }) {
  return <section className="hb-sec"><h3 className="hb-sec-h hb-sc">{title}</h3>{children}</section>;
}

function PlaceLink({ id, label, note, top = 10 }: { id: string; label: string; note: string; top?: number }) {
  const store = useStore();
  return <ul className="hb-list hb-stops" style={{ marginTop: top }}><li><button type="button" className="hb-row" onClick={() => store.select({ kind: "landmark", id })}><span><b>{label}</b><em>{note}</em></span><span className="hb-num" aria-hidden="true">→</span></button></li></ul>;
}

function OutLink({ href, children, sr = "opens in a new tab" }: { href: string; children: ReactNode; sr?: string }) {
  return <a className="hb-out" href={href} target="_blank" rel="noopener noreferrer">{children}<span aria-hidden="true"> ↗</span><span className="hb-sr"> ({sr})</span></a>;
}

const fundsWord = (n: number) => `${n} tokenized ${n === 1 ? "fund" : "funds"}`;

function PanelContent({ hit, titleRef }: { hit: PickHit; titleRef: React.RefObject<HTMLHeadingElement | null> }) {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  if (hit.kind === "boat") {
    const b = model?.boats.find((x) => x.id === hit.id);
    if (b?.state === "wrecked" && deadRecords().has(b.id)) return <ObituaryPanel id={b.id} titleRef={titleRef} />;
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
    case "the-roads": return <RoadsPanel titleRef={titleRef} />;
    case "harbourmaster": return <HarbourmasterPanel titleRef={titleRef} />;
    case "chartroom": return <ChartRoomPanel model={model} titleRef={titleRef} />;
    case "keeperslog": return <KeepersLogPanel model={model} titleRef={titleRef} />;
    case "registry": return <RegistryPanel model={model} titleRef={titleRef} />;
    case "warehouse": case "reserve-anchorage": return <WarehousePanel id={hit.id} model={model} titleRef={titleRef} />;
    case "stroll-garden": case "pharos-crag": case "civic-acropolis": case "heptastadion-arch": case "heptastadion": return <SetPiecePanel id={hit.id} model={model} titleRef={titleRef} />;
    default: return <Head kicker="Landmark" title={name} titleRef={titleRef} />;
  }
}

// ------------------------------------------------------------------ boat & tokenized fund

const ARCHETYPE_LABEL: Record<string, string> = {
  tbill: "Tokenized T-bill fund",
  "rwa-credit-fund": "Tokenized credit fund",
};
const VARIANT_KIND_LABEL: Record<string, string> = {
  "savings-passthrough": "savings wrapper",
  "strategy-vault": "strategy vault",
  "bond-maturity": "bond maturity",
  "risk-absorption": "risk absorption",
  "pure-wrapper": "wrapper",
};
const changeVal = (v: number | null) => <b className={v == null ? "" : v > 0.0005 ? "hb-up" : v < -0.0005 ? "hb-down" : ""}>{v == null ? "Comparison unavailable." : pctChange(v)}</b>;

function SupplyReading({ b, model }: { b: Boat; model: HarbourModel | null }) {
  const prev = (amount: number | null | undefined) => {
    if (b.supply == null || amount == null || amount <= 0) return null;
    const change = b.supply / amount - 1;
    return Number.isFinite(change * 100) ? change : null;
  };
  const fund = isTokenizedFund(b);
  const day = prev(b.supplyPrevDay), week = prev(b.supplyPrevWeek), month = prev(b.supplyPrevMonth);
  return <>
    {b.supply == null
      ? <p className="hb-empty">{b.partialSupply ? "Partial reporting. Total unavailable." : "Unavailable."} Hull size is a placeholder.</p>
      : <div className="hb-big hb-num hb-supply">{money(b.supply)}</div>}
    <InlineFreshness model={model} source="stablecoins" />
    {!fund && b.supply != null && <div className="hb-caption">Supply class · {b.hullClass}</div>}
    {!fund && day == null && week == null && month == null
      ? <p className="hb-empty" role="note">No comparisons for 24 h, 7 d or 30 d.</p>
      : <div className="hb-changes">
        <div><span className="hb-sc">24 h</span>{changeVal(day)}</div>
        {!fund && <>
          <div><span className="hb-sc">7 d</span>{changeVal(week)}</div>
          <div><span className="hb-sc">30 d</span>{changeVal(month)}</div>
        </>}
      </div>}
  </>;
}

function FundPanel({ b, titleRef }: { b: Boat; titleRef: React.RefObject<HTMLHeadingElement | null> }) {
  const store = useStore();
  useUISlice((s) => s.tick);
  const w = store.whereaboutsOf(b.id);
  const model = store.getSnapshot().model;
  const meta = b.fundMeta, backedIds = meta?.backedIds ?? [], liveAdapters = new Set(meta?.liveAdapterBackedIds ?? []);
  return (
    <>
      <Head kicker="Tokenized fund · not a stablecoin" title={b.symbol} sub={b.name !== b.symbol ? b.name : ""} where="in Reserve Anchorage" logo={<Logo src={b.logo} label={b.symbol} color={b.brandColor} />} titleRef={titleRef} />
      <div className="hb-panel-body">
        <p className="hb-pill" role="note" style={{ marginTop: 8 }}>Not a stablecoin · outside core totals &amp; Safety Scores</p>
        <Sec title="Reserve AUM (USD)">
          <SupplyReading b={b} model={model} />
          <dl className="hb-dl" style={{ marginTop: 8 }}>
            <dt>NAV basis</dt><dd>{meta?.navToken === true ? "NAV-accreting fund share" : meta?.navToken === false ? "Fixed-$1 NAV fund share" : "NAV basis not stated"}</dd>
            <dt>Reference currency</dt><dd>{pegName(meta?.pegCurrency ?? b.pegType)}</dd>
            {meta?.archetype && <><dt>Instrument</dt><dd>{ARCHETYPE_LABEL[meta.archetype] ?? causeName(meta.archetype)}</dd></>}
          </dl>
        </Sec>
        <Sec title="Why peg does not apply">
          <p className="hb-why">Tokenized fund shares trade on fund NAV rather than a fixed-par stablecoin peg; peg deviation and depeg history do not apply.</p>
        </Sec>
        <Sec title="Safety grade">
          <dl className="hb-dl"><dt>Safety grade</dt><dd>Not graded</dd></dl>
          <p className="hb-caption">{!b.gradeReason || b.gradeReason.startsWith("tokenized-fund") ? "Tokenized funds are not assigned Pharos Safety Score letter grades under Listing Policy 2.0." : b.gradeReason}</p>
        </Sec>
        <Sec title={`Backed stablecoins${backedIds.length ? ` · ${backedIds.length}` : ""}`}>
          {backedIds.length ? (
            <ul className="hb-list">
              {backedIds.map((id) => {
                const t = model?.boats.find((x) => x.id === id), ad = liveAdapters.has(id);
                const sub = [t && t.name !== t.symbol ? t.name : "", ad ? "live reserve adapter" : ""].filter(Boolean).join(" · ");
                return <li key={id}>{t
                  ? <button type="button" className="hb-row" onClick={() => store.select({ kind: "boat", id })}><span><b>{t.symbol}</b>{sub && <em> {sub}</em>}</span><span className="hb-num">{supplyFigure(t)}</span></button>
                  : <div className="hb-row"><span><b>{id}</b>{ad && <em> live reserve adapter</em>}</span><span className="hb-num">—</span></div>}</li>;
              })}
            </ul>
          ) : <p className="hb-empty">No active backed stablecoins listed.</p>}
          <p className="hb-caption">Select a stablecoin to inspect it. Dashed arcs trace each backing link to a stablecoin in the harbour.</p>
        </Sec>
        <Sec title="Supply by chain"><ChainSplit boat={b} /></Sec>
        <CoinReadings id={b.id} model={model} boat={b} mode="fund" />
        <Scenery>
          <p className="hb-why">{whyHere(b, w)}</p>
          <p className="hb-caption">{RESERVE_RULE}</p>
          <PlaceLink id="reserve-anchorage" label="Reserve Anchorage" note="all tokenized funds" />
        </Scenery>
      </div>
    </>
  );
}

function BoatPanel({ b, titleRef }: { b: Boat; titleRef: React.RefObject<HTMLHeadingElement | null> }) {
  const store = useStore();
  useUISlice((s) => s.tick); // re-render on tick: whereabouts change
  if (isTokenizedFund(b)) return <FundPanel b={b} titleRef={titleRef} />;
  const w = store.whereaboutsOf(b.id, true);
  const peg = ((raw(store, "pegSummary")?.coins as Raw[] | undefined) ?? []).find((c) => c.id === b.id) ?? null;
  const ref = peg?.pegReference as { valueUsd?: number; source?: string; contributorCount?: number } | undefined;
  const mint = ((raw(store, "mintBurn")?.coins as Array<CoinFlow & { stablecoinId: string }> | undefined) ?? []).find((c) => c.stablecoinId === b.id) ?? null;
  const flowCoverage = coverageLine(mint?.coverage);
  const flowAvailable = mint && flowCoverage !== "Flow reading unavailable.";
  const flowAt = getFeed(store.ctx)?.payloads.mintBurn?.meta?.updatedAt ?? null;
  const net24 = mint ? coinNet(mint, 1, flowAt) : null;
  const net7 = mint ? coinNet(mint, 7, flowAt) : null;
  const model = store.getSnapshot().model;
  const sub = `${b.name} · ${titanName(store.ctx, b) ?? vesselKind(b.rig, b.hullClass)}`;
  const signal = stormSignalLine(b, model?.truth.stress.state === "current");
  const backingFunds = (model?.boats ?? []).filter((f) => isTokenizedFund(f) && f.fundMeta?.backedIds.includes(b.id));
  const variants = model?.variantsByParent?.[b.id] ?? [];
  const pegReading = (
    <Sec title="Peg">
      <InlineFreshness model={model} source="pegSummary" />
      {!b.nullPeg && b.pegDeviationBps != null && Number.isFinite(b.pegDeviationBps) && <PegGauge bps={b.pegDeviationBps} off={b.activeDepeg} peg={pegName(b.pegType)} />}
      <dl className="hb-dl">
        <dt>Pegged to</dt><dd>{pegName(b.pegType)}</dd>
        <dt>Deviation</dt><dd className={b.activeDepeg ? "hb-down" : ""}>{b.nullPeg ? <em>{truthCopy({ kind: "absent-row", reading: "peg" })}</em> : bps(b.pegDeviationBps)}{b.activeDepeg ? " · off peg" : ""}</dd>
        {ref?.valueUsd != null && <><dt>Reference</dt><dd>${ref.valueUsd < 10 ? ref.valueUsd.toFixed(4) : ref.valueUsd.toFixed(2)} <em>{ref.source === "median" && ref.contributorCount ? `median of ${ref.contributorCount}` : ref.source ?? ""}</em></dd></>}
        {typeof peg?.pegScore === "number" && <><dt>Peg score</dt><dd>{peg.pegScore}<em> / 100</em></dd></>}
      </dl>
    </Sec>
  );
  return (
    <>
      <Head kicker="Vessel" title={b.symbol} sub={sub} where={whereLine(b, w)} logo={<Logo src={b.logo} label={b.symbol} color={b.brandColor} />} titleRef={titleRef}
        actions={<VesselActions b={b} w={w} />} />
      <div className="hb-panel-body">
        {b.activeDepeg && pegReading}
        <Sec title="Supply (USD)">
          <SupplyReading b={b} model={model} />
          {b.maiden && <p className="hb-caption">Maiden voyage: {MAIDEN_LINE}, with no supply on record a week or a month ago.</p>}
        </Sec>

        {!b.activeDepeg && pegReading}
        <Sec title="Supply by chain">
          <ChainSplit boat={b} onChain={(chain) => selectPlace(store, { kind: "harbour", id: chain })} />
          <Dependence b={b} model={model} />
        </Sec>

        <CircuitSec b={b} w={w} />

        <Sec title="Signals">
          <InlineFreshness model={model} source="stress" />
          <InlineFreshness model={model} source="safetyGrades" />
          <dl className="hb-dl">
            <dt>Early warning</dt>
            <dd>{b.dews ? <span className="hb-band" style={{ "--band": DEWS_INK[b.dews] } as React.CSSProperties}>{titleCase(b.dews)}{b.dewsScore != null ? <em>&nbsp;{Math.round(b.dewsScore)}</em> : null}</span> : <em>{truthCopy({ kind: "absent-row", reading: "stress" })}</em>}</dd>
            <dt>Safety grade</dt><dd>{sourceTruth(model, "safetyGrades").state === "current" ? <span>{truthCopy({ kind: "grade", grade: b.grade, truth: sourceTruth(model, "safetyGrades") })}</span> : b.grade && <em>Last received grade: {b.grade}.</em>}</dd>
            {signal && <><dt>Storm signal</dt><dd>{signal}</dd></>}
          </dl>
        </Sec>

        <Sec title="Mint & burn">
          <InlineFreshness model={model} source="mintBurn" />
          {mint ? <>
            {flowCoverage && <p className="hb-caption">{flowCoverage}</p>}
            {flowAvailable && <>
              <dl className="hb-dl">
                <dt>Net, {flowCoverage ? "partial history" : "24 h"}</dt><dd className={net24 == null ? "" : net24 > 0 ? "hb-up" : net24 < 0 ? "hb-down" : ""}>{money(net24, { signed: true })}</dd>
                <dt>Minted</dt><dd>{grossFlow(mint.mintVolume24hUsd, "mint", mint.valuation?.window24h.mintCompleteness === "complete")}</dd>
                <dt>Burned</dt><dd>{grossFlow(mint.burnVolume24hUsd, "burn", mint.valuation?.window24h.burnCompleteness === "complete")}</dd>
                <dt>Net, 7 d{net7 == null ? " · incomplete or unavailable" : ""}</dt><dd>{money(net7, { signed: true })}</dd>
              </dl>
              {mint.valuation?.window24h.completeness === "partial" || mint.valuation?.netFlow7d === "partial" ? <p className="hb-caption">{NET_UNAVAILABLE}</p> : null}
              {(!mint.valuation || mint.valuation.window24h.completeness === "unknown" || mint.valuation.netFlow7d === "unknown") && <p className="hb-caption">{VALUATION_UNKNOWN}</p>}
              {flowAt == null || mint.coverage?.historyStartAt == null || mint.coverage.historyStartAt > flowAt - 7 * 86400 ? <p className="hb-caption">Partial history</p> : null}
            </>}
          </> : <p className="hb-empty">No flow reading is available for this coin.</p>}
        </Sec>

        {backingFunds.length > 0 && (
          <Sec title="Reserve fund backing">
            <BoatList rows={backingFunds.map((f) => ({ id: f.id, label: <><b>{f.symbol}</b> <em>{f.name !== f.symbol ? f.name : "tokenized fund"}</em></>, value: supplyFigure(f) }))} />
            <p className="hb-caption">Tokenized funds held as reserve backing lie in Reserve Anchorage, outside core stablecoin totals.</p>
          </Sec>
        )}

        {variants.length > 0 && (
          <Sec title={`Tracked variants · ${variants.length}`}>
            <ul className="hb-list">
              {variants.map((v) => (
                <li key={v.id}><div className="hb-row"><span><b>{v.symbol}</b> <em>{VARIANT_KIND_LABEL[v.kind] ?? causeName(v.kind)}</em></span><span className="hb-num">{supplyFigure(v)}</span></div></li>
              ))}
            </ul>
            <p className="hb-caption">Tracked variants are excluded from fleet supply totals to prevent double-counting.</p>
          </Sec>
        )}

        <CoinReadings id={b.id} model={model} boat={b} />
        <LazySec title="Specimen plate"><VesselSpecimen b={b} model={model} /></LazySec>
        <LazySec title="Transparent atlas"><TransparentAtlas b={b} /></LazySec>
        <Scenery>
          <p className="hb-why">{whyHere(b, w)}</p>
          <p className="hb-caption">{HULL_RULE} {SAIL_RULE}</p>
        </Scenery>
      </div>
    </>
  );
}

/**
 * Two-way dependence: for each reported chain, its share of this coin's chain-attributed supply and this coin's share
 * of that chain's tracked supply (the harbour's sum over core coins, not the chain's whole economy).
 */
function Dependence({ b, model }: { b: Boat; model: HarbourModel | null }) {
  const rows = b.chainShares.filter((c) => c.usd > 0).slice(0, 8);
  if (!rows.length) return null;
  const chainUsd = (chain: string) => model?.harbours.find((h) => h.chain === chain)?.supplyUsd ?? 0;
  return <table className="hb-table">
    <caption>Dependence both ways. “Of that chain” divides by the chain’s tracked stablecoin supply.</caption>
    <thead><tr><th scope="col"><span className="hb-sc">Chain</span></th><th scope="col" className="r"><span className="hb-sc">Of this coin</span></th><th scope="col" className="r"><span className="hb-sc">Of that chain</span></th></tr></thead>
    <tbody>{rows.map((c) => <tr key={c.chain}><th scope="row">{c.chain}</th><td className="r">{share(c.share)}</td><td className="r">{chainUsd(c.chain) > 0 ? share(c.usd / chainUsd(c.chain)) : <em>Unavailable</em>}</td></tr>)}</tbody>
  </table>;
}

/**
 * The vessel's spatial actions, above the fold: Follow her (F; at a berth too, the chase waits for her to sail; hidden
 * under reduced motion, where the world is still), Show voyage (frames her and every port of call she keeps, a cut
 * under reduced motion) and Previous / Next ship ([ / ]).
 */
function VesselActions({ b, w }: { b: Boat; w: Whereabouts }) {
  const store = useStore();
  const following = useUISlice((s) => s.follow) === b.id;
  const voyageActive = useUISlice((s) => s.voyage) === b.id;
  const reduced = useUISlice((s) => s.reducedMotion);
  const voyage = circuitStops(b, w).length > 1 && !w.staleRoute && w.kind !== "shoals";
  return <>
    {!reduced && <button type="button" className="hb-folio-act" aria-pressed={following} aria-label={following ? "Following her" : "Follow her"} onClick={() => store.setFollow(following ? null : b.id)}>
      <kbd aria-hidden="true">F</kbd>{following ? "Following" : "Follow her"}
    </button>}
    {voyage && <button type="button" className="hb-folio-act" aria-pressed={voyageActive} onClick={() => { if (typeof store.showVesselVoyage === "function") store.showVesselVoyage(b.id); else showVoyage(store, b, w); }}>Show voyage</button>}
    <span className="hb-folio-step">
      <button type="button" className="hb-folio-act" aria-label="Previous ship" onClick={() => store.stepHull(-1)}><kbd aria-hidden="true">[</kbd>Prev</button>
      <button type="button" className="hb-folio-act" aria-label="Next ship" onClick={() => store.stepHull(1)}>Next<kbd aria-hidden="true">]</kbd></button>
    </span>
  </>;
}

/**
 * Show voyage: one framing that holds the vessel and the harbours of her simulated circuit, beside the open folio
 * (its measured rectangle is kept clear). Ports of call are reported supply by chain, not observed transfers.
 */
function showVoyage(store: HarbourUIStore, b: Boat, w: Whereabouts): void {
  const L = getLayout(store.ctx);
  const pts: Array<[number, number]> = [];
  const at = store.picking.worldPosition({ kind: "boat", id: b.id });
  if (at) pts.push([at[0], at[2]]);
  for (const stop of circuitStops(b, w)) {
    const pier = stop.chain ? L?.piers.find((p) => p.chain === stop.chain) : null;
    for (const s of pier?.segments ?? []) pts.push(s.a, s.b);
  }
  const bounds = footprintBounds(pts, 30);
  if (!bounds) return;
  const { rig, camera, renderer } = store.ctx;
  const width = renderer.domElement.clientWidth || innerWidth, height = renderer.domElement.clientHeight || innerHeight;
  const sheet = document.querySelector(".hb-panel")?.getBoundingClientRect();
  const space = usableSpace(width, height, sheet && sheet.width ? [{ left: sheet.left, right: sheet.right, top: sheet.top, bottom: sheet.bottom }] : []);
  store.stopAutomation();
  store.moveTo(frameSubject(bounds, space, width, height, {
    target: bounds.center, distance: Math.max(rig.distance, 300), fovDeg: camera.fov,
    pitchDeg: Math.max(THREE.MathUtils.radToDeg(rig.pitch), 24), yawDeg: THREE.MathUtils.radToDeg(rig.yaw),
  }));
}

/**
 * The Peg Equilibrium Gauge: an engraved hairline centred on par, ticks at ±25 and ±50 bps, and a diamond at the live
 * deviation (brass on peg; the One Scarlet only while the coin is actually off peg). Beyond the scale the diamond rests
 * against the end stop, its figure printed beside.
 */
function PegGauge({ bps: dev, off, peg }: { bps: number; off: boolean; peg: string }) {
  const span = Math.abs(dev) > 50 ? Math.min(500, Math.ceil(Math.abs(dev) / 50) * 50) : 50;
  const x = 100 + Math.max(-1, Math.min(1, dev / span)) * 92;
  const label = `${bps(dev)} from par (${peg})${off ? ", off peg" : ""}`;
  return (
    <figure className="hb-peg" data-off={off}>
      <svg viewBox="0 0 200 26" role="img" aria-label={`Peg gauge: ${label}`}>
        <path className="hb-peg-rule" d="M8 13H192" />
        <path className="hb-peg-ticks" d={`M8 9v8M192 9v8M100 6v14M54 10v6M146 10v6`} />
        <path className="hb-peg-mark" d={`M${x.toFixed(1)} 6.5l6.5 6.5-6.5 6.5-6.5-6.5z`} />
      </svg>
      <figcaption className="hb-axis-note" aria-hidden="true"><span>{MINUS}{span} bps</span><span>par</span><span>+{span} bps</span></figcaption>
    </figure>
  );
}

/** Show one round from the current departure, with links to the corresponding harbours. */
function CircuitSec({ b, w }: { b: Boat; w: Whereabouts }) {
  const store = useStore();
  if (b.circuit.length > 1 && (w.kind === "shoals" || b.state === "shoals" || w.staleRoute)) {
    return <p className="hb-caption">{w.staleRoute
      ? "Circuit paused until fresh supply readings arrive."
      : "Circuit paused while this vessel is on the Shoals."}</p>;
  }
  const stops = circuitStops(b, w);
  if (!stops.length) return null;
  const single = stops.length === 1;
  const far = stops.some((s) => !s.chain);
  return (
    <Sec title={single ? "Home port" : `Circuit · ${stops.length} stops`}>
      {!single && <p className="hb-caption">{w.kind === "sailing" || w.kind === "casting-off" ? "From" : "At"} {stops[0].name} · <b>Next stop · {stops[1].name}</b></p>}
      <ul className="hb-list hb-stops">
        {stops.map((s) => (
          <li key={s.name}>
            <button type="button" className="hb-row" onClick={() => store.select(s.chain ? { kind: "harbour", id: s.chain } : { kind: "landmark", id: "far-ports" })}>
              <span><b>{s.chain ?? "Far Ports"}</b>{s.folded.length > 0 && <em>{s.folded.slice(0, 2).join(", ")}{s.folded.length > 2 ? ` + ${s.folded.length - 2} more` : ""}</em>}</span>
              <span className="hb-num">{single ? b.chainShares.length ? "home" : "fallback" : `≈${share(s.dockShare)}`}</span>
            </button>
          </li>
        ))}
      </ul>
      {!single && <p className="hb-caption">Rounded supply weights give each stop an approximate share of simulated docked time. Sailing is not a bridge transfer.</p>}
      {far && b.chainShares.length > 0 && <p className="hb-caption">{FAR_PORTS_LINE}</p>}
      {!far && b.chainShares.length > stops.length && <p className="hb-caption">Smaller chain holdings have no separate stop.</p>}
    </Sec>
  );
}

// ------------------------------------------------------------------ landmarks

type P = { model: HarbourModel | null; titleRef: React.RefObject<HTMLHeadingElement | null> };

function PharosPanel({ model, titleRef }: P) {
  const store = useStore();
  const p = model?.readings.psi;
  const stab = raw(store, "stability");
  const cur = stab?.current as { components?: Record<string, number> } | undefined;
  const hist = psiObservations((stab?.history as PsiObservation[] | undefined) ?? []);
  const lh = getLighthouse(store.ctx);
  return (
    <>
      <Head kicker="The beacon" title="The Pharos" sub="Pharos Stability Index" logo={<PharosSeal size={18} className="hb-panel-seal" />} titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stability" />
        {qualificationCopy(getFeed(store.ctx)?.payloads) && <p className="hb-caption">{qualificationCopy(getFeed(store.ctx)?.payloads)}</p>}
        {p?.score == null ? <p className="hb-why">{readingSentence(model, "stability")}</p> : (
          <>
            <div className="hb-big hb-num">{p.score.toFixed(1)}<small><span className="hb-band" style={{ "--band": PSI_INK[p.band ?? ""] } as React.CSSProperties}>{titleCase(p.band ?? "")}</span></small></div>

            <Sec title="PSI observations">
              <Sparkline observations={hist} now={sourceTruth(model, "stability").state === "current" ? p.score : null} nowAt={p?.computedAt ?? null} bandInk={p.band ? PSI_INK[p.band] : null} />
              <dl className="hb-dl" style={{ marginTop: 8 }}>
                <dt>24 h average</dt><dd>{p.avg24h != null ? p.avg24h.toFixed(1) : "Average unavailable."}</dd>
                {hist.length > 1 && <><dt>Observation range</dt><dd>{psiRange(hist)}</dd><dt>Change over the period</dt><dd>{psiChange(hist)}</dd></>}
              </dl>
            </Sec>
            {cur?.components && <PsiComponents c={cur.components} score={p.score} />}
          </>
        )}
        <p className="hb-caption">{SOUND_PHAROS}</p>
        <Scenery>
            <p className="hb-why">{p?.lit ? <>A fire burns in the lantern and a bronze mirror throws it out to sea. The beam’s rhythm is the stability band{p?.sweepSec ? `: one sweep every ${Math.round(lh?.period ?? p.sweepSec)} seconds` : ""}; its reach follows the score.</> : model?.truth.stability.state === "stale" ? "The beacon is unlit while its reading is stale." : "The beacon is unlit while its current reading is unavailable."}</p>
        </Scenery>
      </div>
    </>
  );
}

/**
 * The score is 100 less what each component costs (the trend can add points back). Each row is drawn
 * as the points it moves the score, on one shared scale, so the biggest drag reads at a glance.
 */
function PsiComponents({ c, score }: { c: Record<string, number>; score: number }) {
  const rows: Array<{ key: string; label: string; hint: string; pts: number }> = [
    { key: "severity", label: "Severity", hint: "how far off peg stressed coins trade", pts: -(c.severity ?? 0) },
    { key: "breadth", label: "Breadth", hint: "how much supply is off peg", pts: -(c.breadth ?? 0) },
    { key: "stressBreadth", label: "Stress breadth", hint: "supply under early warning", pts: -(c.stressBreadth ?? 0) },
    { key: "trend", label: "Trend", hint: "the drift of recent days", pts: c.trend ?? 0 },
  ].filter((r) => c[r.key] != null && Number.isFinite(c[r.key]));
  const scale = Math.max(5, ...rows.map((r) => Math.abs(r.pts)));
  return (
    <Sec title="Points off 100">
      <ul className="hb-pts">
        {rows.map((r) => (
          <li key={r.key}>
            <span className="hb-pts-label">{r.label}<em>{r.hint}</em></span>
            <span className="hb-pts-bar" aria-hidden="true"><i data-sign={r.pts < 0 ? "down" : "up"} style={{ width: `${Math.max(Math.abs(r.pts) > 0.004 ? 2 : 0, (Math.abs(r.pts) / scale) * 100).toFixed(1)}%` }} /></span>
            <span className={`hb-num hb-pts-v${r.pts < -0.004 ? " hb-down" : r.pts > 0.004 ? " hb-up" : ""}`}>{Math.abs(r.pts) < 0.005 ? "0.00" : signed(r.pts).replace(/^(?!−)/, "+")}</span>
          </li>
        ))}
      </ul>
      <p className="hb-caption">100 {rows.map((r) => `${r.pts < 0 ? MINUS : "+"} ${Math.abs(r.pts).toFixed(2)}`).join(" ")} = {score.toFixed(1)}. Red costs points; green adds them back.</p>
    </Sec>
  );
}

function BoatList({ rows }: { rows: Array<{ id: string; label: ReactNode; value: ReactNode }> }) {
  const store = useStore();
  return (
    <ul className="hb-list">
      {rows.map((r) => (
        <li key={r.id}><button type="button" className="hb-row" onClick={() => store.select({ kind: "boat", id: r.id })}><span>{r.label}</span><span className="hb-num">{r.value}</span></button></li>
      ))}
    </ul>
  );
}

function ShoalsPanel({ model, titleRef }: P) {
  const s = model?.readings.shoals ?? [];
  const sea = model?.readings.seaState;
  const bySym = new Map(model?.boats.map((b) => [b.id, b]) ?? []);
  const coverage = readingCoverage(model, "pegSummary") ?? 0;
  const current = model?.truth.pegSummary.state === "current" && model.truth.stablecoins.state === "current" && hasObservations(model, "pegSummary");
  return (
    <>
      <Head kicker="Sea zone · the reef" title="The Shoals" sub={!current ? "Peg readings unavailable" : s.length ? `${s.length} ${s.length === 1 ? "boat" : "boats"} observed off peg` : "No observed depegs"} titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="pegSummary" />
        <Freshness model={model} source="stablecoins" />
        {!current && s.length > 0 && <p className="hb-caption">Positions are last observed; current peg readings are unavailable.</p>}

        {coverage > 0 && sea?.offPegShare != null && <p className="hb-caption">{coverage < 1 ? `At least ${Math.floor(sea.offPegShare * 10_000) / 100}% of tracked supply is observed off peg.` : `${share(sea.offPegShare)} of tracked supply is observed off peg.`}</p>}
        <Sec title="Aground">
          {s.length ? <BoatList rows={s.map((x) => ({ id: x.id, label: <><b>{bySym.get(x.id)?.symbol ?? x.id}</b> <em>{supplyFigure(bySym.get(x.id) ?? x)}</em></>, value: <span className="hb-down">{bps(x.bps)}</span> }))} />
            : <p className="hb-empty">{observedEmpty(model, "shoals")}</p>}
        </Sec>
        <Scenery>
        <p className="hb-why">Coins that lose their peg leave their circuit and anchor here, heeling on the reef, until the peg holds again.</p>
        <p className="hb-caption">Know it by the surf breaking on the reef, the red-and-white hazard buoys and the reef beacon.</p>
        <p className="hb-caption">{SAIL_RULE}</p>
        <p className="hb-caption">{SEA_RULE} {readingSentence(model, "pegSummary")}</p>
        <p className="hb-caption">{REEF_FLARE_LINE}</p>
        <p className="hb-caption">{SOUND_SURF}</p>
        </Scenery>
      </div>
    </>
  );
}

function CustomsPanel({ model, titleRef }: P) {
  const f = model?.readings.flows;
  const mint = f?.hourly.reduce((s, h) => s + h.mintUsd, 0) ?? 0, burn = f?.hourly.reduce((s, h) => s + h.burnUsd, 0) ?? 0;
  return (
    <>
      <Head kicker="The flows quarter" title="Customs House" sub="the ledger of mint and burn" titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="mintBurn" />
        {!f?.available || !f.hourly.length ? <p className="hb-why">The books are closed: there is no flow reading.</p> : (
          <>
            <div className="hb-big hb-num">{money(flowTotals(model)?.net, { signed: true })}<small>net · {flowWindow(f.hourly)}</small></div>

            {!flowValued(f.hourly) && <p className="hb-caption">{f.hourly.some((h) => h.netUsd == null) ? NET_UNAVAILABLE : VALUATION_UNKNOWN}</p>}
            <Sec title="Hourly net"><TideBars hourly={f.hourly} /></Sec>
            <Sec title="Totals">
              <dl className="hb-dl">
                <dt>Minted</dt><dd>{grossFlow(mint, "mint", flowValued(f.hourly))}</dd>
                <dt>Burned</dt><dd>{grossFlow(burn, "burn", flowValued(f.hourly))}</dd>
                {f.scope.length > 0 && <><dt>Chains read</dt><dd>{f.scope.map(scopeName).join(" · ")}</dd></>}
              </dl>
            </Sec>
            {!f.scope.length && <p className="hb-caption">Flow scope is unavailable.</p>}
            <FlowLinks />
          </>
        )}
        <Scenery>
            <p className="hb-why">The Customs House keeps the reported books of the Mint beside it and the Burn across the mouth. {CUSTOMS_BARS}</p>
        </Scenery>
      </div>
    </>
  );
}

function StormPanel({ model, titleRef }: P) {
  const store = useStore();
  useUISlice((s) => s.tick); // re-render on tick: the front crosses in about a minute
  const wx = store.ctx.services.get("weather");
  const trend = stormTrend(wx?.state.front ?? null);
  const recovered = wx?.recoveryLine ?? null;
  const alerts = (model?.boats ?? []).filter((b) => isCoreBoat(b) && b.state !== "wrecked" && (b.dews === "ALERT" || b.dews === "WARNING" || b.dews === "DANGER"))
    .sort((a, b) => (b.dewsScore ?? 0) - (a.dewsScore ?? 0));
  const w = model?.readings.weather;
  return (
    <>
      <Head kicker="Landmark" title="Storm-signal Station" sub={stationFact(model)} titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stress" />
        <Freshness model={model} source="stablecoins" />

        {w?.band && <p className="hb-caption">{model?.truth.stress.state === "current" && model.truth.stablecoins.state === "current" ? "Weather" : "Last received weather"}: {titleCase(w.band)}{w.coverage != null && `, covering ${coverageLabel(w.coverage)} of tracked supply`}.{trend ? ` ${trend.text.charAt(0).toUpperCase()}${trend.text.slice(1)}.` : ""}{recovered ? ` ${recovered}.` : ""}</p>}
        <p className="hb-caption">{alertCountLine(model)}</p>
        <Sec title="Alerts">
          {alerts.length ? <BoatList rows={alerts.map((b) => ({ id: b.id, label: <><b>{b.symbol}</b> <em>{supplyFigure(b)}</em></>, value: <span className="hb-band" style={{ "--band": DEWS_INK[b.dews!] } as React.CSSProperties}>{titleCase(b.dews!)} {Math.round(b.dewsScore ?? 0)}</span> }))} />
            : <p className="hb-empty">{observedEmpty(model, "alerts")}</p>}
        </Sec>
        <Scenery>
        <p className="hb-why">{STATION_RULE}</p>
        <p className="hb-caption">{BOAT_SIGNALS_RULE}</p>
        </Scenery>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Wreck Cove: the register of the dead

type CoveSort = "newest" | "oldest" | "peak" | "name";
const COVE_SORTS: Array<[CoveSort, string]> = [["newest", "Newest"], ["oldest", "Oldest"], ["peak", "Peak cap"], ["name", "A–Z"]];
/** The list's sort and filter outlive the panel (an obituary and back finds the list as it was left). */
const coveView: { sort: CoveSort; family: CauseFamily | null } = { sort: "newest", family: null };

/** A dead coin's hit: its wreck in the cove, or the payload hull lying wrecked (the sim beaches those). */
export function wreckHit(store: HarbourUIStore, id: string): PickHit {
  return store.boat(id)?.state === "wrecked" ? { kind: "boat", id } : { kind: "wreck", id };
}

function WreckPanel({ model, titleRef }: P) {
  const store = useStore();
  const [sort, setSort] = useState<CoveSort>(coveView.sort);
  const [family, setFamily] = useState<CauseFamily | null>(coveView.family);
  useEffect(() => { coveView.sort = sort; coveView.family = family; }, [sort, family]);
  const recs = deadRecords();
  const all = (model?.readings.wrecks ?? []).map((w) => ({ w, r: recs.get(w.id) ?? null }));
  const counts = new Map<CauseFamily, number>();
  for (const { w } of all) counts.set(w.family, (counts.get(w.family) ?? 0) + 1);
  const rows = all.filter(({ w }) => !family || w.family === family).sort((a, b) =>
    sort === "peak" ? (b.w.peakMcap ?? -1) - (a.w.peakMcap ?? -1)
      : sort === "name" ? a.w.symbol.localeCompare(b.w.symbol, "en", { sensitivity: "base" })
        : sort === "oldest" ? a.w.deathDate.localeCompare(b.w.deathDate) : b.w.deathDate.localeCompare(a.w.deathDate));
  const fam = family ? FAMILIES[family] : null;
  return (
    <>
      <Head kicker="Sea zone · the cove" title="Wreck Cove" sub={`${all.length} wrecks, one for every stablecoin that died`} titleRef={titleRef} />
      <div className="hb-panel-body">

        {all.filter(({ w }) => anniversaryToday(w.deathDate, worldToday())).map(({ w }) => <p key={w.id} className="hb-caption">{w.symbol} died on this day in {w.deathDate.slice(0, 4)}: anniversary today.</p>)}
        <Sec title="How they died">
          <div className="hb-chips" role="group" aria-label="Show one cause of death">
            {FAMILY_ORDER.filter((f) => counts.get(f)).map((f) => (
              <button key={f} type="button" className="hb-chip" aria-pressed={family === f} onClick={() => setFamily(family === f ? null : f)}>
                <i style={{ background: FAMILIES[f].ink }} aria-hidden="true" />{FAMILIES[f].name}<b className="hb-num">{counts.get(f)}</b>
              </button>
            ))}
          </div>
          <MortalityAtlas wrecks={model?.readings.wrecks ?? []} />
          <p className="hb-caption">{fam ? <>{fam.name}: each lies {fam.form}. <button type="button" className="hb-textbtn" onClick={() => setFamily(null)}>Show all</button></> : FAMILY_ORDER.map((f) => `${FAMILIES[f].name}: ${FAMILIES[f].form}.`).join(" ")}</p>
        </Sec>
        <p className="hb-caption">{WRECK_RULE} {WREATH_RULE} {ANNIVERSARY_RULE}</p>
        <AudioRite label="Hear the Unplayed Names" start={async (ctx, caption) => {
          const rite = await import("../audio/unplayed-names");
          return rite.performMemorial(ctx, rite.memorialScore(model?.readings.wrecks ?? [], store.getSnapshot().reducedMotion), caption);
        }} />
        <Sec title={`The wrecks · ${rows.length}`}>
          <div className="hb-sorts" role="group" aria-label="Sort the wrecks">
            {COVE_SORTS.map(([k, label]) => <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)}>{label}</button>)}
          </div>
          <ul className="hb-list hb-wrecks">
            {rows.map(({ w, r }) => (
              <li key={w.id}>
                <button type="button" className="hb-row" onClick={() => store.select(wreckHit(store, w.id))}>
                  <span className="hb-wreck-name"><Logo src={r?.logo ?? null} label={w.symbol} color="var(--fill-wreck)" size={20} /><b>{w.symbol}</b><em>{w.name !== w.symbol ? w.name : ""}</em></span>
                  <span className="hb-num">{sort === "peak" ? money(w.peakMcap) : wreckDate(w.deathDate)}</span>
                  <span className="hb-wreck-line">{family && r?.epitaph ? <span className="hb-wreck-epitaph">{quoted(r.epitaph)}</span>
                    : <span className="hb-band" style={{ "--band": FAMILIES[w.family].ink } as React.CSSProperties}>{FAMILIES[w.family].name}</span>}
                    <span className="hb-wreck-meta">{sort === "peak" ? wreckDate(w.deathDate) : w.peakMcap ? `peak ${money(w.peakMcap)}` : "peak not recorded"}</span></span>
                </button>
              </li>
            ))}
          </ul>
        </Sec>
        <p className="hb-caption" style={{ marginTop: 14 }}><OutLink href="https://pharos.watch/cemetery/">The full cemetery on pharos.watch</OutLink></p>
        <Scenery>
        <p className="hb-why">Each wreck is one dead coin. Its size is the peak market cap it reached; its form tells how it died. The twenty largest have their posts on the memorial above the tide line, lit at dusk.</p>
        </Scenery>
      </div>
    </>
  );
}

/** One dead coin's obituary, in the chart-paper voice: its lived dates, peak, cause, epitaph, story and sources. */
export function ObituaryPanel({ id, titleRef }: { id: string; titleRef: P["titleRef"] }) {
  const r = deadRecords().get(id);
  if (!r) return <Head kicker="In memoriam" title={id} sub="not in the register of the dead" titleRef={titleRef} />;
  const fam = FAMILIES[r.family];
  const filed = (CAUSE_META as Record<string, { label: string } | undefined>)[r.cause]?.label ?? causeName(r.cause);
  return (
    <>
      <Head kicker="In memoriam · Wreck Cove" title={r.symbol} sub={r.name !== r.symbol ? r.name : `a ${pegName(r.pegCurrency)} stablecoin`}
        logo={<Logo src={r.logo} label={r.symbol} color="var(--fill-wreck)" />} titleRef={titleRef} />
      <div className="hb-panel-body">
        {r.epitaph && <p className="hb-obit-epitaph">{quoted(r.epitaph)}</p>}
        <div className="hb-where">Lies in Wreck Cove, {wreckFormLine(r.family, r.peakMcap)}</div>
        <dl className="hb-dl hb-obit-dl" style={{ marginTop: 12 }}>
          <dt>Lived</dt><dd>{r.born ? <>{r.born} – {wreckDate(r.deathDate)}</> : <>† {wreckDate(r.deathDate)}<em> · launch not recorded</em></>}</dd>
          <dt>Peak market cap</dt><dd>{r.peakMcap ? money(r.peakMcap) : <em>not recorded</em>}</dd>
          <dt>Cause of death</dt><dd><span className="hb-band" style={{ "--band": fam.ink } as React.CSSProperties}>{fam.name}</span>{filed.toLowerCase() !== fam.name.toLowerCase() ? <em> · filed as {filed.toLowerCase()}</em> : null}</dd>
          <dt>Pegged to</dt><dd>{pegName(r.pegCurrency)}</dd>
        </dl>
        <Sec title="Obituary"><p className="hb-obit">{obituaryText(r.obituary)}</p></Sec>
        {r.sourceUrl && (
          <Sec title="Sources">
            <p className="hb-obit-src"><a href={r.sourceUrl} target="_blank" rel="noopener noreferrer">{r.sourceLabel ?? new URL(r.sourceUrl).hostname}<span aria-hidden="true"> ↗</span><span className="hb-sr"> (source, opens in a new tab)</span></a></p>
          </Sec>
        )}
        <p className="hb-caption" style={{ marginTop: 16 }}><OutLink href={r.pharosUrl}>Its grave on pharos.watch</OutLink></p>
        <PlaceLink id="wreck-cove" label="Wreck Cove" note="every wreck, by date, cause and peak" />
      </div>
    </>
  );
}

function FarPortsPanel({ model, titleRef }: P) {
  const far = (model?.harbours ?? []).filter((h) => !h.piered);
  return (
    <>
      <Head kicker="Sea zone · offshore" title="The Far Ports" sub={`${far.length} chains without a pier`} titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stablecoins" />

        {model && <p className="hb-caption">{allocationLine(model.boats.filter(isCoreBoat))}</p>}

        <Sec title="Chains">
          <ul className="hb-list">
            {far.slice(0, 40).map((h) => <li key={h.chain}><div className="hb-row"><span>{h.chain}</span><span className="hb-num">{money(h.supplyUsd)}</span></div></li>)}
          </ul>
          {far.length > 40 && <p className="hb-caption">and {far.length - 40} more in the ledger.</p>}
        </Sec>
        <Scenery>
        <p className="hb-caption">Know it by the buoyed anchorage and its marker lights, out on the horizon.</p>
        <p className="hb-why">{FAR_PORTS_LINE}</p>
        </Scenery>
      </div>
    </>
  );
}

function HarbourmasterPanel({ titleRef }: { titleRef: P["titleRef"] }) {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  useUISlice((s) => s.tick);
  const s = store.ctx.services.get("sim");
  return (
    <>
      <Head kicker="Landmark" title="Harbourmaster’s Office" sub="the day’s movements" titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stablecoins" />
        {s?.frozen && <p className="hb-caption">The data is stale, so every boat finishes its leg and holds.</p>}
        <Sec title="Movers board"><Freshness model={model} source="chains" /></Sec>

        {s && (
          <Sec title="Right now">
            <dl className="hb-dl">
              <dt>Under way</dt><dd>{s.stats.underWay}</dd>
              {s.stats.outings != null && s.stats.outings > 0 && <><dt><em>of which out for a sail</em></dt><dd><em>{s.stats.outings}</em></dd></>}
              <dt>Alongside</dt><dd>{s.stats.docked}</dd>
              <dt>On moorings</dt><dd>{s.stats.moored}</dd>
              <dt>At anchor</dt><dd>{s.stats.anchored}</dd>
            </dl>
            {s.stats.outings != null && <p className="hb-caption">A boat out for a sail is decoration: a loop out of its own harbour and back to the same berth.</p>}
          </Sec>
        )}
        <HarbourReports />
        <DayBook open={store.getSnapshot().selected?.id === "harbourmaster"} />
        <Scenery>
        <p className="hb-why">Boats follow deterministic schedules shared by visitors.</p>
        </Scenery>
      </div>
    </>
  );
}

/** The Fleet composition strip names the five largest holders; "Other holdings" lists ranks 6–12 beneath it. */
const FLEET_TOP = 5, OTHER_HOLDINGS_END = 12;

function HarbourPanel({ chain, model, titleRef }: { chain: string } & P) {
  const store = useStore();
  const h = model?.harbours.find((x) => x.chain === chain);
  const visitors = (model?.boats ?? []).filter(isCoreBoat).map((b) => ({ b, usd: b.chainShares.find((c) => c.chain === chain)?.usd ?? 0 }))
    .filter((x) => x.usd > 0).sort((a, b) => b.usd - a.usd);
  const chainRow = ((raw(store, "chains")?.chains as Raw[] | undefined) ?? []).find((c) => c.name === chain);
  const officeState = store.ctx.services.get("readings")?.offices?.[chain];
  const office = officeLine(officeState, chainRow?.change30dPct as number | undefined);
  const port = nextPort(model, chain);
  return (
    <>
      <Head kicker={h?.piered === false ? "Far port" : CHAIN_COLOR[chain] ? `${chain} harbour · harbour office` : "Harbour"} title={chain} sub={h ? `${share(h.share)} of reported chain-attributed supply` : undefined}
        logo={CHAIN_COLOR[chain] ? <Crest chain={chain} color={CHAIN_COLOR[chain]} /> : <Logo src={chainLogo(chain)} label={chain} color="var(--fill-chain)" />} titleRef={titleRef}
        actions={h && <>
          {h.piered && port && port !== chain && <button type="button" className="hb-folio-act" onClick={() => selectPlace(store, { kind: "harbour", id: port })}>Next port · {shortPort(port)} <span aria-hidden="true">→</span></button>}
          <button type="button" className="hb-folio-act" onClick={() => store.coinsOnChain(chain)}>View fleet in Ledger</button>
        </>} />
      <div className="hb-panel-body">
        {/* the feet live in the one sources footer; only a reading that is not current flags itself in place */}
        <InlineFreshness model={model} source="stablecoins" />
        {h && (
          <>
            <div className="hb-big hb-num">{money(h.supplyUsd)}</div>
            <InlineFreshness model={model} source="chains" />
            <div className="hb-changes">
              <div><span className="hb-sc">24 h</span><b>{chainRow?.change24hPct == null ? "Comparison unavailable." : pctChange(chainRow.change24hPct as number)}</b></div>
              <div><span className="hb-sc">7 d</span><b>{chainRow?.change7dPct == null ? "Comparison unavailable." : pctChange(chainRow.change7dPct as number)}</b></div>
              <div><span className="hb-sc">30 d</span><b>{chainRow?.change30dPct == null ? "Comparison unavailable." : pctChange(chainRow.change30dPct as number)}</b></div>
            </div>

            {office && <p className="hb-caption">{office}.</p>}
            {model && <p className="hb-caption">{allocationLine(model.boats.filter(isCoreBoat))}</p>}
            {/* the health score is a chain comparison too: it reads the foot above the 24 h · 7 d · 30 d, printed once */}
            <Sec title="Concentration">
              {visitors.length && h.supplyUsd > 0 ? <dl className="hb-dl">
                <dt>Largest coin</dt><dd>{visitors[0].b.symbol} {share(visitors[0].usd / h.supplyUsd)}</dd>
                <dt>Herfindahl index</dt><dd>{Math.round(visitors.reduce((sum, { usd }) => sum + (usd / h.supplyUsd) ** 2, 0) * 10000)}<em> / 10,000</em></dd>
              </dl> : <p className="hb-caption">Concentration unavailable.</p>}
              <p className="hb-caption">Shares of the chain’s tracked supply: the sum of core stablecoins reported on {chain}, not its whole economy.</p>
            </Sec>
            <Sec title="Chain health">{h.healthScore != null ? <dl className="hb-dl"><dt>Health score</dt><dd>{Math.round(h.healthScore)}</dd></dl> : <p className="hb-caption">Chain health unavailable.</p>}</Sec>
            {/* the ribbon and its legend name the five largest holders; the list below carries on from the sixth, never
                repeating them */}
            <Sec title="Fleet composition">
              <FleetStrip rows={visitors.map(({ b, usd }) => ({ id: b.id, symbol: b.symbol, usd }))} total={h.supplyUsd} onBoat={(id) => store.select({ kind: "boat", id })} />
            </Sec>
            {visitors.length > FLEET_TOP && <Sec title="Other holdings">
              <BoatList rows={visitors.slice(FLEET_TOP, OTHER_HOLDINGS_END).map(({ b, usd }) => ({ id: b.id, label: <><b>{b.symbol}</b> <em>{share(usd / h.supplyUsd)}</em></>, value: money(usd) }))} />
              {visitors.length > OTHER_HOLDINGS_END && <p className="hb-caption">and {visitors.length - OTHER_HOLDINGS_END} more.</p>}
            </Sec>}
            <button type="button" className="hb-textbtn" onClick={() => store.coinsOnChain(chain)}>All coins on this chain</button>
          </>
        )}
        <Scenery>
            {h?.piered && CHAIN_COLOR[chain] && <p className="hb-caption">Know it by the harbour office with the {chain} crest, the house flag and awnings in its colour.</p>}
            {h?.piered && <p className="hb-caption">{LETTERING_RULE} {OFFICE_RULE}</p>}
            {h && <p className="hb-why">{h.visitors} {h.visitors === 1 ? "boat calls" : "boats call"} here. A pier’s length and its berths follow the supply it holds.</p>}
        </Scenery>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ P6: the flows quarter

/** Cross-links between the three flow buildings (the Customs House keeps the books of both). */
function FlowLinks({ except }: { except?: string }) {
  const store = useStore();
  const rows = [
    { id: "mint", label: "The Mint", note: "supply created" },
    { id: "burn", label: "The Burn", note: "supply destroyed" },
    { id: "customs-house", label: "Customs House", note: "the exact books" },
  ].filter((r) => r.id !== except);
  return (
    <Sec title="The flows quarter">
      <ul className="hb-list hb-stops">
        {rows.map((r) => (
          <li key={r.id}><button type="button" className="hb-row" onClick={() => store.select({ kind: "landmark", id: r.id })}><span><b>{r.label}</b><em>{r.note}</em></span><span className="hb-num" aria-hidden="true">→</span></button></li>
        ))}
      </ul>
    </Sec>
  );
}

/** THE MINT / THE BURN: one side of the 24 h flows, the scope it is read on, and what drives the works. */
function FlowPanel({ side, model, titleRef }: { side: "mint" | "burn" } & P) {
  const f = model?.readings.flows;
  const t = flowTotals(model);
  const mint = side === "mint";
  const vol = t ? (mint ? t.mint : t.burn) : null;
  const dominant = f && hasFlowDay(f.hourly) && !f.stale && t && t.net != null && t.net !== 0 ? (t.net > 0 ? "mint" : "burn") : null;
  const scope = f?.scope.map(scopeName) ?? [];
  const valued = flowValued(f?.hourly ?? []);
  return (
    <>
      <Head kicker="The flows quarter" title={mint ? "The Mint" : "The Burn"} sub={mint ? "where supply is struck" : "where supply is destroyed"} titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="mintBurn" />
        {!t || vol == null ? <p className="hb-why">{mint ? "The furnaces are banked: there is no flow reading." : "The fire is banked: there is no flow reading."}</p> : (
          <>
            <div className="hb-big hb-num">{valued ? money(vol) : `At least ${money(vol)}`}<small>{mint ? "minted" : "burned"} · {flowWindow(f?.hourly ?? [])}</small></div>

            {f && (!hasFlowDay(f.hourly) || f.stale) && <p className="hb-caption">The fires are banked until a current, complete daily window is available.</p>}
            {!valued && <p className="hb-caption">{f?.hourly.some((h) => h.netUsd == null) ? NET_UNAVAILABLE : VALUATION_UNKNOWN}</p>}
            <Sec title={`Hourly, ${mint ? "minted" : "burned"}`}><FlowBars hourly={f?.hourly ?? []} side={side} /></Sec>
            <Sec title={flowWindow(f?.hourly ?? [])}>
              <dl className="hb-dl">
                <dt>{mint ? "Minted" : "Burned"}</dt><dd>{grossFlow(vol, side, valued)}</dd>
                <dt>{mint ? "Burned, across the mouth" : "Minted, at the Mint"}</dt><dd>{grossFlow(mint ? t.burn : t.mint, mint ? "burn" : "mint", valued)}</dd>
                <dt>Net</dt><dd className={t.net == null ? "" : t.net > 0 ? "hb-up" : t.net < 0 ? "hb-down" : ""}>{money(t.net, { signed: true })}</dd>
              </dl>
            </Sec>
          </>
        )}
        <Sec title="Scope">
          <div className="hb-scope">
            {scope.map((c) => <span key={c}>{CHAIN_COLOR[c] ? <Crest chain={c} color={CHAIN_COLOR[c]} size={20} /> : <Logo src={chainLogo(c)} label={c} color="var(--fill-chain)" size={20} />}{c}</span>)}
          </div>
          <p className="hb-caption">{scope.length ? `Mint and burn are read on ${scope.length === 3 ? `${scope[0]}, ${scope[1]} and ${scope[2]}` : scope.join(", ")} only, the honest scope of the data. Issuance elsewhere is not counted here.` : "Flow scope is unavailable."}</p>
        </Sec>
        <p className="hb-caption">{FLOW_RULE}</p>
        <p className="hb-caption">{SOUND_FLOW}</p>
        <FlowLinks except={side} />
        <Scenery>
            <p className="hb-why">{mint
              ? "Its chimneys smoke, its furnaces glow, its presses stamp and its workers bustle with reported minting activity."
              : "Its fire and smoke follow reported burning (redemption) activity."}
              {dominant === side ? (mint ? " More is being minted than burned, so the Mint outworks the Burn." : " More is being burned than minted, so the Burn outshines the Mint.") : ""}</p>
        </Scenery>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ P6: the Shipyard

const fullDate = (d: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : d;
};

function UpcomingLink({ children }: { children: ReactNode }) {
  return <OutLink href={UPCOMING_URL} sr="opens pharos.watch in a new tab">{children}</OutLink>;
}

/** The yard's build line: one step per launch phase, the coin's own step marked. */
function BuildStages({ coins, current }: { coins?: readonly YardCoin[]; current?: YardCoin }) {
  const counts = new Map(PHASES.map((p) => [p, coins?.filter((c) => c.phase === p).length ?? 0]));
  const at = current?.phase ? PHASES.indexOf(current.phase) : -1;
  return (
    <ol className="hb-stages" aria-label={current ? `Launch phase: ${current.phase ? PHASE_NAME[current.phase] : "not stated"}` : "Coins by launch phase"}>
      {PHASES.map((p, i) => (
        <li key={p} data-done={current ? i <= at : undefined} aria-current={current && i === at ? "step" : undefined}>
          <i aria-hidden="true" />
          <span>{PHASE_NAME[p]}</span>
          <small>{STAGE_WORD[STAGE_OF[p]]}</small>
          {coins && <b className="hb-num">{counts.get(p)}</b>}
        </li>
      ))}
    </ol>
  );
}

function ShipyardPanel({ titleRef }: { titleRef: P["titleRef"] }) {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  // Subscribe to the 1 Hz tick while open so the panel refreshes once the deferred civic shipyard finishes building.
  useUISlice((s) => s.tick);
  const coins = yardCoins(store.ctx);
  const gone = launchedFromYard(model).filter((g) => !coins.some((c) => c.id === g.id));
  const groups = groupYard(coins);
  return (
    <>
      <Head kicker="The yard" title="The Shipyard" sub="Awaiting admission to the tracked fleet." titleRef={titleRef} />
      <div className="hb-panel-body">
        <p className="hb-why">{YARD_EXPLANATION}</p>
        <Sec title="By phase"><BuildStages coins={coins} /></Sec>
        {gone.length > 0 && (
          <Sec title="Admitted to the fleet">
            <BoatList rows={gone.map((g) => ({ id: g.id, label: <><b>{g.symbol}</b> <em>down the slip, now with the fleet</em></>, value: "→" }))} />
          </Sec>
        )}
        {groups.map((g) => (
          <Sec key={g.label} title={`${g.label} · ${g.coins.length}`}>
            <ul className="hb-list hb-yard">
              {g.coins.map((c) => (
                <li key={c.id}>
                  <button type="button" className="hb-row" onClick={() => store.select({ kind: "yard", id: c.id })}>
                    <span><Logo src={c.logo} label={c.symbol} color="var(--fill-yard)" size={22} /><b>{c.symbol}</b><em>{c.name !== c.symbol ? c.name : ""}</em></span>
                    <span className="hb-num">{expectedLabel(c.expected)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Sec>
        ))}
        {coins.length === 0 && <p className="hb-empty">No records are awaiting admission to the tracked fleet.</p>}
        <p className="hb-caption" style={{ marginTop: 16 }}>Bundled admission records; see sources for dates. Dates are expected, not promised. <UpcomingLink>All upcoming coins on Pharos</UpcomingLink></p>
      </div>
    </>
  );
}

/** A pre-launch coin's dossier: phase, expected date, milestones. */
function YardCoinPanel({ id, titleRef }: { id: string; titleRef: P["titleRef"] }) {
  const store = useStore();
  useUISlice((s) => s.tick);
  const c = yardCoins(store.ctx).find((y) => y.id === id);
  if (!c) return <Head kicker="On the slips" title={id} sub="no longer in the yard" titleRef={titleRef} />;
  const shown = c.milestones.slice(0, 6);
  return (
    <>
      <Head kicker="Awaiting admission to the tracked fleet." title={c.symbol} sub={c.name !== c.symbol ? c.name : c.issuer ?? "Awaiting admission to the tracked fleet."} logo={<Logo src={c.logo} label={c.symbol} color="var(--fill-yard)" />} titleRef={titleRef} />
      <div className="hb-panel-body">
        <div className="hb-where">Building at the Shipyard · {STAGE_NAME[c.stage]}</div>
        <p className="hb-why">{YARD_EXPLANATION}</p>
        <Sec title="Launch phase"><BuildStages current={c} /></Sec>
        <dl className="hb-dl" style={{ marginTop: 10 }}>
          <dt>Expected</dt><dd>{c.expected ? expectedLabel(c.expected) : <em>not stated</em>}</dd>
          {c.peg && c.peg !== "OTHER" && <><dt>Pegged to</dt><dd>{pegName(c.peg)}</dd></>}
        </dl>
        {c.phaseDetail && <details><summary>More about this record</summary><p className="hb-caption">{c.phaseDetail}</p></details>}
        <Sec title={`Milestones${c.milestones.length ? ` · ${c.milestones.length}` : ""}`}>
          {shown.length ? (
            <ol className="hb-milestones">
              {shown.map((m, i) => (
                <li key={`${m.date}-${i}`}>
                  <span className="hb-ms-date hb-num">{fullDate(m.date)}<i className="hb-sc">{m.type}</i></span>
                  <span className="hb-ms-title">{m.sourceUrl ? <a href={m.sourceUrl} target="_blank" rel="noopener noreferrer">{m.title}<span className="hb-sr"> (source, opens in a new tab)</span></a> : m.title}</span>
                </li>
              ))}
            </ol>
          ) : <p className="hb-empty">No milestones recorded yet.</p>}
          {c.milestones.length > shown.length && <p className="hb-caption">and {c.milestones.length - shown.length} earlier on pharos.watch.</p>}
        </Sec>
        <p className="hb-caption" style={{ marginTop: 16 }}>Bundled admission records; see sources for dates. <UpcomingLink>All upcoming coins on Pharos</UpcomingLink></p>
        <PlaceLink id="slipway" label="The Shipyard" note="every coin on the slips" />
      </div>
    </>
  );
}

// ------------------------------------------------------------------ P6: sea zones and civic buildings

function RoadsPanel({ titleRef }: { titleRef: P["titleRef"] }) {
  const store = useStore();
  useUISlice((s) => s.tick); // re-render on tick: boats come and go
  const here = store.boatsInZone("the-roads") ?? [];
  // the v3 archipelago's "roads" polygon is the Red Passage strait; older harbours keep Ethereum's outer mooring field
  if (getLayout(store.ctx)?.version === 3) return (
    <>
      <Head kicker="Sea zone · strait" title="The Red Passage" sub="the central shipping strait" titleRef={titleRef} />
      <div className="hb-panel-body">

        <Sec title={`In the Passage now · ${here.length}`}>
          {here.length ? <BoatList rows={here.slice(0, 12).map((b) => ({ id: b.id, label: <><b>{b.symbol}</b> <em>{whereLine(b, store.whereaboutsOf(b.id))}</em></>, value: supplyFigure(b) }))} />
            : <p className="hb-empty">No boat is in the Passage just now.</p>}
          {here.length > 12 && <p className="hb-caption">and {here.length - 12} more.</p>}
        </Sec>
        <Scenery>
        <p className="hb-why">The Red Passage is the central shipping strait beneath the Heptastadion Arch, linking Grand Harbour and the archipelago. A boat listed here is crossing it on her simulated course; the strait holds no reading of its own.</p>
        <p className="hb-caption">Know it by the open water under the arch’s lantern-hung central span.</p>
        </Scenery>
      </div>
    </>
  );
  return (
    <>
      <Head kicker="Sea zone · anchorage" title="The Roads" sub="the outer mooring field" titleRef={titleRef} />
      <div className="hb-panel-body">

        <Sec title={`In the Roads now · ${here.length}`}>
          {here.length ? <BoatList rows={here.slice(0, 12).map((b) => ({ id: b.id, label: <><b>{b.symbol}</b> <em>{whereLine(b, store.whereaboutsOf(b.id))}</em></>, value: supplyFigure(b) }))} />
            : <p className="hb-empty">No boat lies in the Roads just now.</p>}
          {here.length > 12 && <p className="hb-caption">and {here.length - 12} more.</p>}
        </Sec>
        <Scenery>
        <p className="hb-why">Ethereum holds more small hulls than its piers can berth, so the rest ride to swing moorings here, in the lee of the breakwater. A boat in the Roads is still in Ethereum’s harbour.</p>
        <p className="hb-caption">Know it by the field of mooring buoys beyond the town, every bow into the wind.</p>
        </Scenery>
      </div>
    </>
  );
}

function ChartRoomPanel({ model, titleRef }: P) {
  const store = useStore();
  const p = model?.readings.psi;
  const stab = raw(store, "stability");
  const hist = psiObservations((stab?.history as PsiObservation[] | undefined) ?? []);
  return (
    <>
      <Head kicker="Landmark" title="The Chart Room" sub="the Pharos’s dated observations" titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stability" />

        <Sec title="PSI observations">
          <Sparkline observations={hist} now={sourceTruth(model, "stability").state === "current" ? p?.score ?? null : null} nowAt={p?.computedAt ?? null} />
          {hist.length > 1 && (
            <dl className="hb-dl" style={{ marginTop: 8 }}>
              <dt>Observation range</dt><dd>{psiRange(hist)}</dd>
              <dt>Change over the period</dt><dd>{psiChange(hist)}</dd>
            </dl>
          )}
        </Sec>
        <PlaceLink id="pharos" label="The Pharos" note="the reading now" top={14} />
        <Scenery>
        <p className="hb-why">Where the keepers chart the stability index day by day: the beacon shows the market now, the Chart Room shows how it got here.</p>
        </Scenery>
      </div>
    </>
  );
}

function KeepersLogPanel({ model, titleRef }: P) {
  const presentation = presentationCopy(usePresentation());
  const health = useFeedHealth();
  const rows = (Object.keys(READING_NAMES) as EndpointKey[]).map((k) => ({ k, label: READING_NAMES[k], t: sourceTruth(model, k) }));
  const lag = rows.filter((r) => r.t.state !== "current").length;
  return (
    <>
      <Head kicker="Landmark" title="The Keeper’s Log" sub={!model ? "awaiting data" : lag === 0 ? "every reading fresh" : `${lag} ${lag === 1 ? "reading" : "readings"} lagging`} titleRef={titleRef} />
      <div className="hb-panel-body">
        {presentation && <p className="hb-caption" role="status">{presentation}</p>}
        {health && <p role="status" className="hb-caption">{health}</p>}

        <Sec title="Readings">
          <table className="hb-table hb-log">
            <caption className="hb-sr">Source state and observation time for each reading</caption>
            <thead><tr><th scope="col"><span className="hb-sc">Reading</span></th><th scope="col"><span className="hb-sc">Source state</span></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.k}>
                  <td><span className="hb-dot" data-state={r.t.state} aria-hidden="true" /> {r.label}</td>
                  <td><Freshness model={model} source={r.k} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Sec>
        <Suspense fallback={null}><DecorativeCalendar /></Suspense>
        <Scenery>
        <p className="hb-why">The keeper records each source’s state and last observed time. When the register itself goes stale, fog rolls in and every boat finishes its leg and holds: nothing pretends to be live.</p>
        </Scenery>
      </div>
    </>
  );
}

function WarehousePanel({ id, model, titleRef }: { id: string } & P) {
  const store = useStore();
  const funds = (model?.boats ?? []).filter(isTokenizedFund);
  const byId = new Map((model?.boats ?? []).map((b) => [b.id, b]));
  const reviewHold = model?.reviewHold ?? [];
  return (
    <>
      <Head kicker={id === "warehouse" ? "Landmark · Policy 2.0" : "Sea zone · Policy 2.0"} title={id === "warehouse" ? "Bonded Warehouse" : "Reserve Anchorage"}
        sub={`${fundsWord(funds.length)} · ${supplyTotalLine(model, "reserve AUM")}`} titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stablecoins" />
        <p className="hb-why">Tokenized funds are investment-fund shares or NAV-priced claims retained because active stablecoins hold them as reserve backing. They lie furled under raw-linen covers with a rectangular reserve ensign and unlit lantern, outside core stablecoin totals and Safety Scores.</p>
        <Sec title={`Tokenized funds · ${funds.length}`}>
          {funds.length ? (
            <ul className="hb-list hb-wrecks">
              {funds.map((f) => {
                const backed = (f.fundMeta?.backedIds ?? []).map((bid) => byId.get(bid)?.symbol ?? bid);
                return (
                  <li key={f.id}>
                    <button type="button" className="hb-row" onClick={() => store.select({ kind: "boat", id: f.id })}>
                      <span className="hb-wreck-name"><Logo src={f.logo} label={f.symbol} color={f.brandColor} size={20} /><b>{f.symbol}</b><em>{f.name !== f.symbol ? f.name : ""}</em></span>
                      <span className="hb-num">{supplyFigure(f)}</span>
                      <span className="hb-wreck-line"><span>{backed.length ? `Backs ${backed.slice(0, 3).join(", ")}${backed.length > 3 ? ` +${backed.length - 3}` : ""}` : "Reserve backing"}</span><span className="hb-wreck-meta">{f.fundMeta?.navToken === true ? "Accruing NAV" : f.fundMeta?.navToken === false ? "Fixed $1" : "Not stated"}</span></span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : <p className="hb-empty">No tokenized fund readings in the current harbour.</p>}
        </Sec>
        {reviewHold.length > 0 && (
          <Sec title={`Under listing review · ${reviewHold.length}`}>
            <ul className="hb-list">
              {reviewHold.map((r) => (
                <li key={r.id}><div className="hb-row"><span><b>{r.symbol}</b> <em>Under listing review — outside core totals</em></span><span className="hb-num">{supplyFigure(r)}</span></div></li>
              ))}
            </ul>
          </Sec>
        )}
        <Scenery><p className="hb-why">{RESERVE_RULE}</p></Scenery>
      </div>
    </>
  );
}

function RegistryPanel({ model, titleRef }: P) {
  const store = useStore();
  const live = (model?.boats ?? []).filter((b) => isCoreBoat(b) && b.state !== "wrecked");
  const coreCount = model?.coreCount ?? live.length;
  const reserveCount = model?.reserveCount ?? model?.boats.filter(isTokenizedFund).length ?? 0;
  const tally = gradeTally(model?.truth.safetyGrades.state !== "unavailable" ? live : []);
  const order = ["A", "B", "C", "D", "E", "F", "—"].filter((g) => tally.has(g));
  return (
    <>
      <Head kicker="Landmark" title="The Registry" sub={`${coreCount} ${coreCount === 1 ? "stablecoin" : "stablecoins"} on the register`} titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="safetyGrades" />
        <Freshness model={model} source="stablecoins" />

        {order.length > 0 && (
          <Sec title="Safety grades">
            <dl className="hb-dl">
              {order.map((g) => <Fragment key={g}><dt>{g === "—" ? "Not rated" : `Grade ${g}`}</dt><dd>{tally.get(g)}</dd></Fragment>)}
            </dl>
          </Sec>
        )}
        {reserveCount > 0 && (
          <p className="hb-caption">
            Reserve Anchorage: {fundsWord(reserveCount)} ({supplyTotalLine(model, "AUM")}) — not graded under Listing Policy 2.0.{" "}
            <button type="button" className="hb-textbtn" onClick={() => store.select({ kind: "landmark", id: "reserve-anchorage" })}>View Reserve Anchorage</button>
          </p>
        )}
        <p className="hb-caption">The grade board groups live core stablecoins by grade letter; NR and missing grades are Not rated. Wrecks and tokenized funds are excluded.</p>
        <p className="hb-caption">Press <kbd>L</kbd> for the ledger, or <kbd>/</kbd> to find one coin.</p>
        <Scenery>
        <p className="hb-why">Every active core stablecoin on the water is a boat in this harbour: no sampling, no sister ships. The Registry also keeps each coin’s safety grade.</p>
        </Scenery>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ the civic set-pieces (Phase W1)

/** A set-piece's link: its folio, with a direct framing where picking has no anchor yet (PortolanStrip.selectPlace). */
function PieceLink({ hit, label, note }: { hit: PickHit; label: string; note: string }) {
  const store = useStore();
  return <li><button type="button" className="hb-row" onClick={() => selectPlace(store, hit)}><span><b>{label}</b><em>{note}</em></span><span className="hb-num" aria-hidden="true">→</span></button></li>;
}

/**
 * Stroll Garden, Pharos Crag, Civic Acropolis and the Heptastadion Arch: short folio cards for the archipelago's
 * civic stage. Their words describe the stage (decorative, italic); every figure is a reading or the installed
 * layout's own measure, dated by its source where it is a reading, and the simulated fleet is called simulated.
 */
function SetPiecePanel({ id, model, titleRef }: { id: string } & P) {
  const store = useStore();
  useUISlice((s) => s.tick);
  const name = SET_PIECES[id]?.name ?? id;
  const underWay = store.underWay();
  const fleet = underWay != null && <dl className="hb-dl"><dt>Vessels under way</dt><dd>{underWay}<em> simulated</em></dd></dl>;
  if (id === "pharos-crag") {
    const p = model?.readings.psi;
    return <>
      <Head kicker="Civic set-piece · the beacon’s rock" title={name} sub="The basalt crag the Pharos stands on" titleRef={titleRef} />
      <div className="hb-panel-body">
        <p className="hb-why hb-poem">Sea-worn columns lift the tower clear of the swell; its beam is the harbour’s one stability reading.</p>
        <Sec title="The beacon it carries">
          <InlineFreshness model={model} source="stability" />
          <dl className="hb-dl"><dt>Pharos Stability Index</dt><dd>{p?.lit && p.score != null ? <>{p.score.toFixed(1)}{p.band && <em> {titleCase(p.band)}</em>}</> : <em>Unlit: no current reading.</em>}</dd></dl>
        </Sec>
        <ul className="hb-list hb-stops"><PieceLink hit={{ kind: "landmark", id: "pharos" }} label="The Pharos" note="the beacon’s record" /><PieceLink hit={{ kind: "landmark", id: "keeperslog" }} label="The Keeper’s Log" note="every source, dated" /></ul>
      </div>
    </>;
  }
  if (id === "civic-acropolis") {
    const eth = model?.harbours.find((h) => h.chain === "Ethereum");
    const rows: Array<[string, string]> = [["customs-house", "the exact books"], ["mint", "supply created"], ["burn", "supply destroyed"], ["registry", "safety grades"],
      ["harbourmaster", "chain comparisons"], ["storm-mast", "early warnings"], ["chartroom", "the PSI’s chart"]];
    return <>
      <Head kicker="Civic set-piece · Ethereum’s island" title={name} sub="The terraced civic core of the archipelago" titleRef={titleRef}
        actions={eth && <button type="button" className="hb-folio-act" onClick={() => selectPlace(store, { kind: "harbour", id: "Ethereum" })}>Ethereum harbour · {money(eth.supplyUsd)}</button>} />
      <div className="hb-panel-body">
        <p className="hb-why hb-poem">Stair upon stair of limestone, where the harbour keeps its books: every building here reads one live source.</p>
        <Sec title="The terraces"><ul className="hb-list hb-stops">{rows.map(([pid, note]) => <PieceLink key={pid} hit={{ kind: "landmark", id: pid }} label={placeName(getLayout(store.ctx), pid)} note={note} />)}</ul></Sec>
      </div>
    </>;
  }
  if (id === "heptastadion-arch" || id === "heptastadion") {
    const L = getLayout(store.ctx) as { bridges?: Array<{ id: string; a: [number, number]; b: [number, number] }> } | null;
    const bridge = L?.bridges?.find((x) => x.id === "bridge-heptastadion");
    const span = bridge ? Math.hypot(bridge.b[0] - bridge.a[0], bridge.b[1] - bridge.a[1]) : null;
    return <>
      <Head kicker="Civic set-piece · the arch" title={name} sub="Stroll Garden to the Civic Acropolis, over the Red Passage" titleRef={titleRef} />
      <div className="hb-panel-body">
        <p className="hb-why hb-poem">Named for Alexandria’s seven-stadia causeway; its lantern-hung central span frames the Red Passage.</p>
        <Sec title="The crossing">
          <dl className="hb-dl">{span != null && <><dt>Deck length</dt><dd>≈{Math.round(span)} m<em> chart measure</em></dd></>}</dl>
          {fleet}
        </Sec>
        <ul className="hb-list hb-stops"><PieceLink hit={{ kind: "landmark", id: "the-roads" }} label="The Red Passage" note="the water beneath" />
          <PieceLink hit={{ kind: "landmark", id: "stroll-garden" }} label="Stroll Garden" note="the western landfall" /><PieceLink hit={{ kind: "landmark", id: "civic-acropolis" }} label="Civic Acropolis" note="the eastern landfall" /></ul>
      </div>
    </>;
  }
  return <>
    <Head kicker="Civic set-piece · the garden island" title={name} sub="Paths, pines and still water, west of the arch" titleRef={titleRef} />
    <div className="hb-panel-body">
      <p className="hb-why hb-poem">Kept for walking, not for trade: from its bluff the Red Passage opens between the Pharos and the arch.</p>
      <Sec title="From the bluff">{fleet || <p className="hb-caption">The fleet is not yet sailing.</p>}</Sec>
      <ul className="hb-list hb-stops"><PieceLink hit={{ kind: "landmark", id: "heptastadion-arch" }} label="Heptastadion Arch" note="the way across" /><PieceLink hit={{ kind: "landmark", id: "pharos" }} label="The Pharos" note="the beacon" /></ul>
    </div>
  </>;
}
