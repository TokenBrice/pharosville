import { Suspense, useState, type ReactNode } from "react";
import { isTokenizedFund, type Boat, type HarbourModel } from "../../model/types";
import { ChainSplit, DEWS_INK, Logo } from "../bits";
import { CoinReadings } from "../coin-readings/CoinReadings";
import { circuitStops, FAR_PORTS_LINE, HULL_RULE, MAIDEN_LINE, RESERVE_RULE, SAIL_RULE, stormSignalLine, whereLine, whyHere, type Whereabouts } from "../facts";
import { coinNet, coverageLine, grossFlow, NET_UNAVAILABLE, VALUATION_UNKNOWN, type CoinFlow } from "../flow-copy";
import { bps, causeName, change7d, MINUS, money, pctChange, pegName, share, supplyChange, supplyFigure, titleCase, vesselKind } from "../format";
import { useStore, useUISlice } from "../hooks";
import { optionalLazy } from "../OptionalLazy";
import { selectPlace } from "../PortolanStrip";
import { titanName } from "../services";
import { installedData, sourceTruth } from "../source-state";
import { truthCopy } from "../truth-copy";
import { BoatList, Ex, Head, InlineFreshness, PlaceLink, Scenery, Sec } from "./PanelParts";

const VesselSpecimen = optionalLazy(() => import("../VesselSpecimen"));
const TransparentAtlas = optionalLazy(() => import("../TransparentAtlas"));
/** A closed disclosure whose body (a lazy chunk) is fetched only when it is first opened. */
function LazySec({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="hb-sec" onToggle={(e) => { if (e.currentTarget.open) setOpen(true); }}><summary className="hb-sec-h hb-sc">{title}</summary>
    {open && <Suspense fallback={<p className="hb-caption">Cutting the block…</p>}>{children}</Suspense>}</details>;
}

type Raw = Record<string, unknown>;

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
  const fund = isTokenizedFund(b);
  const day = supplyChange(b.supply, b.supplyPrevDay), week = change7d(b), month = supplyChange(b.supply, b.supplyPrevMonth);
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

export function FundPanel({ b, titleRef }: { b: Boat; titleRef: React.RefObject<HTMLHeadingElement | null> }) {
  const store = useStore();
  const w: Whereabouts = { kind: "reserve", place: "Reserve Anchorage" };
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

export function BoatPanel({ b, titleRef }: { b: Boat; titleRef: React.RefObject<HTMLHeadingElement | null> }) {
  const store = useStore();
  useUISlice((s) => s.tick); // re-render on tick: whereabouts change
  const w = store.whereaboutsOf(b.id, true);
  const model = store.getSnapshot().model;
  const peg = ((installedData(store, model, "pegSummary")?.coins as Raw[] | undefined) ?? []).find((c) => c.id === b.id) ?? null;
  const ref = peg?.pegReference as { valueUsd?: number; source?: string; contributorCount?: number } | undefined;
  const mint = ((model?.readings.flows.coins as Array<CoinFlow & { stablecoinId: string }> | undefined) ?? []).find((c) => c.stablecoinId === b.id) ?? null;
  const flowCoverage = coverageLine(mint?.coverage);
  const flowAvailable = mint && flowCoverage !== "Flow reading unavailable.";
  const stamp = model?.truth.mintBurn.sourceUpdatedAtMs;
  const flowAt = stamp == null ? null : stamp / 1000;
  const net24 = mint ? coinNet(mint, 1, flowAt) : null;
  const net7 = mint ? coinNet(mint, 7, flowAt) : null;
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
          <Ex k="dews" id={b.id} />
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
              {flowCoverage !== "Partial history" && (flowAt == null || mint.coverage?.historyStartAt == null || mint.coverage.historyStartAt > flowAt - 7 * 86400) ? <p className="hb-caption">Partial history</p> : null}
            </>}
          </> : <p className="hb-empty">No flow reading is available for this coin.</p>}
          <Ex k="flow" id={b.id} />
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
  const positive = b.chainShares.filter((c) => c.usd > 0);
  const rows = positive.slice(0, 8);
  if (!rows.length) return null;
  const chainUsd = (chain: string) => model?.harbours.find((h) => h.chain === chain)?.supplyUsd ?? 0;
  return <table className="hb-table">
    <caption>Dependence both ways. “Of that chain” divides by the chain’s tracked stablecoin supply.{positive.length > rows.length && ` Top eight shown, and ${positive.length - rows.length} smaller chains omitted.`}</caption>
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
    {voyage && <button type="button" className="hb-folio-act" aria-pressed={voyageActive} onClick={() => store.showVesselVoyage(b.id)}>Show voyage</button>}
    <span className="hb-folio-step">
      <button type="button" className="hb-folio-act" aria-label="Previous ship" onClick={() => store.stepHull(-1)}><kbd aria-hidden="true">[</kbd>Prev</button>
      <button type="button" className="hb-folio-act" aria-label="Next ship" onClick={() => store.stepHull(1)}>Next<kbd aria-hidden="true">]</kbd></button>
    </span>
  </>;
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
