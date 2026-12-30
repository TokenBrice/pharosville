import { Fragment, Suspense } from "react";
import { hasFlowDay } from "../../civic/flows";
import { gradeTally, topMovers } from "../../civic/yard";
import { isCoreBoat, isTokenizedFund, type EndpointKey, type HarbourModel } from "../../model/types";
import { stormTrend } from "../../weather/director";
import { chainLogo, Crest, DEWS_INK, FleetStrip, FlowBars, Freshness, Logo, PSI_INK, Sparkline, TideBars } from "../bits";
import { psiChange, psiObservations, psiRange } from "../charts";
import { chainConcentration } from "../concentration";
import { DayBook } from "../DayBook";
import { alertCountLine, allocationLine, BOAT_SIGNALS_RULE, FAR_PORTS_LINE, FLOW_RULE, flowTotals, LETTERING_RULE, OFFICE_RULE, officeLine, REEF_FLARE_LINE, RESERVE_RULE, SAIL_RULE, SEA_RULE, SOUND_FLOW, SOUND_PHAROS, SOUND_SURF, STATION_RULE, stationFact, supplyTotalLine, whereLine } from "../facts";
import { useFeedHealth } from "../feed-health";
import { CUSTOMS_BARS, flowValued, flowWindow, grossFlow, NET_UNAVAILABLE, VALUATION_UNKNOWN } from "../flow-copy";
import { bps, money, pctChange, share, supplyFigure, titleCase } from "../format";
import { HarbourReports } from "../harbour-report/HarbourReports";
import { useStore, useUISlice } from "../hooks";
import { optionalLazy } from "../OptionalLazy";
import { PharosSeal } from "../PharosSeal";
import { CHAIN_COLOR, placeName, scopeName } from "../places";
import { nextPort, selectPlace, SET_PIECES, shortPort } from "../PortolanStrip";
import { presentationCopy, usePresentation } from "../presentation";
import { getLayout, getLighthouse, type PickHit } from "../services";
import { coverageLabel, hasObservations, installedData, isAlertBand, observedEmpty, qualificationCopy, READING_NAMES, readingCoverage, readingSentence, sourceTruth } from "../source-state";
import { BoatList, Ex, Head, InlineFreshness, PlaceLink, Scenery, Sec, type PanelProps as P } from "./PanelParts";

const DecorativeCalendar = optionalLazy<object>(() => import("../DecorativeCalendar").then((m) => ({ default: m.DecorativeCalendar })));

const fundsWord = (n: number) => `${n} tokenized ${n === 1 ? "fund" : "funds"}`;

// ------------------------------------------------------------------ landmarks

/** The PSI's dated observations, for the Pharos (`beacon`: with the band's rule and the 24 h average) and the Chart Room. */
function PsiHistory({ model, beacon = false }: { model: HarbourModel | null; beacon?: boolean }) {
  const p = model?.readings.psi;
  const hist = psiObservations(model?.readings.psiArchive ?? []);
  return (
    <Sec title="PSI observations">
      <Sparkline observations={hist} now={sourceTruth(model, "stability").state === "current" ? p?.score ?? null : null} nowAt={p?.computedAt ?? null} bandInk={beacon && p?.band ? PSI_INK[p.band] : null} />
      {(beacon || hist.length > 1) && (
        <dl className="hb-dl" style={{ marginTop: 8 }}>
          {beacon && <><dt>24 h average</dt><dd>{p?.avg24h != null ? p.avg24h.toFixed(1) : "Average unavailable."}</dd></>}
          {hist.length > 1 && <><dt>Observation range</dt><dd>{psiRange(hist)}</dd><dt>Change over the period</dt><dd>{psiChange(hist)}</dd></>}
        </dl>
      )}
    </Sec>
  );
}

export function PharosPanel({ model, titleRef }: P) {
  const store = useStore();
  const p = model?.readings.psi;
  const lh = getLighthouse(store.ctx);
  return (
    <>
      <Head kicker="The beacon" title="The Pharos" sub="Pharos Stability Index" logo={<PharosSeal size={18} className="hb-panel-seal" />} titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stability" />
        {qualificationCopy(model) && <p className="hb-caption">{qualificationCopy(model)}</p>}
        {p?.score == null ? <p className="hb-why">{readingSentence(model, "stability")}</p> : (
          <>
            <div className="hb-big hb-num">{p.score.toFixed(1)}<small><span className="hb-band" style={{ "--band": PSI_INK[p.band ?? ""] } as React.CSSProperties}>{titleCase(p.band ?? "")}</span></small></div>

            <PsiHistory model={model} beacon />
          </>
        )}
        <Ex k="pharos" />
        <p className="hb-caption">{SOUND_PHAROS}</p>
        <Scenery>
            <p className="hb-why">{p?.lit ? <>A fire burns in the lantern and a bronze mirror throws it out to sea. The beam’s rhythm is the stability band{p?.sweepSec ? `: one sweep every ${Math.round(lh?.period ?? p.sweepSec)} seconds` : ""}; its reach follows the score.</> : model?.truth.stability.state === "stale" ? "The beacon is unlit while its reading is stale." : "The beacon is unlit while its current reading is unavailable."}</p>
        </Scenery>
      </div>
    </>
  );
}

export function ShoalsPanel({ model, titleRef }: P) {
  const s = model?.readings.shoals ?? [];
  const sea = model?.readings.seaState;
  const bySym = new Map(model?.boats.map((b) => [b.id, b]) ?? []);
  const coverage = readingCoverage(model, "pegSummary") ?? 0;
  const current = model?.truth.pegSummary.state === "current" && model.truth.stablecoins.state === "current" && (hasObservations(model, "pegSummary") || s.length > 0);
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

export function CustomsPanel({ model, titleRef }: P) {
  const f = model?.readings.flows;
  const mint = f?.hourly.reduce((s, h) => s + h.mintUsd, 0) ?? 0, burn = f?.hourly.reduce((s, h) => s + h.burnUsd, 0) ?? 0;
  return (
    <>
      <Head kicker="The flows quarter" title="Customs House" sub="the ledger of mint and burn" titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="mintBurn" />
        <Ex k="customs" />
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

export function StormPanel({ model, titleRef }: P) {
  const store = useStore();
  useUISlice((s) => s.tick); // re-render on tick: the front crosses in about a minute
  const wx = store.ctx.services.get("weather");
  const trend = stormTrend(wx?.state.front ?? null);
  const recovered = wx?.recoveryLine ?? null;
  const alerts = (model?.boats ?? []).filter((b) => isCoreBoat(b) && b.state !== "wrecked" && isAlertBand(b.dews))
    .sort((a, b) => (b.dewsScore ?? 0) - (a.dewsScore ?? 0));
  const w = model?.readings.weather;
  return (
    <>
      <Head kicker="Landmark" title="Storm-signal Station" sub={stationFact(model)} titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stress" />
        <Freshness model={model} source="stablecoins" />

        {w?.band ? <p className="hb-caption">{model?.truth.stress.state === "current" && model.truth.stablecoins.state === "current" ? "Weather" : "Last received weather"}: {titleCase(w.band)}{w.coverage != null && `, covering ${coverageLabel(w.coverage)} of tracked supply`}.{trend ? ` ${trend.text.charAt(0).toUpperCase()}${trend.text.slice(1)}.` : ""}{recovered ? ` ${recovered}.` : ""}</p>
          : w?.coverage != null && w.coverage > 0 && w.coverage < 1 && <p className="hb-caption">Weather withheld: stress readings covering {coverageLabel(w.coverage)} of tracked supply cannot establish Calm.</p>}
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

export function FarPortsPanel({ model, titleRef }: P) {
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

function LiveFleetStats() {
  useUISlice((s) => s.tick);
  const s = useStore().ctx.services.get("sim");
  if (!s) return null;
  return (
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
  );
}

export function HarbourmasterPanel({ titleRef }: { titleRef: P["titleRef"] }) {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  const s = store.ctx.services.get("sim");
  const piered = new Map(model?.harbours.filter((h) => h.piered).map((h) => [h.chain.toLowerCase().replace(/\s+/g, "-"), h.chain]));
  const rows = model?.truth.chains.state === "current" ? installedData(store, model, "chains")?.chains : [];
  const { up, down } = topMovers(rows ?? [], [...piered.keys()]);
  return (
    <>
      <Head kicker="Landmark" title="Harbourmaster’s Office" sub="the day’s movements" titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stablecoins" />
        {s?.frozen && <p className="hb-caption">The data is stale, so every boat finishes its leg and holds.</p>}
        <Sec title="Movers board">
          <Freshness model={model} source="chains" />
          {up && <p>Largest 24 h gain · {piered.get(up.slug)} {pctChange(up.pct)}</p>}
          {down && <p>Largest 24 h loss · {piered.get(down.slug)} {pctChange(down.pct)}</p>}
          {!up && !down && <p>No 24 h movers to display.</p>}
        </Sec>

        <LiveFleetStats />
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

export function HarbourPanel({ chain, model, titleRef }: { chain: string } & P) {
  const store = useStore();
  const h = model?.harbours.find((x) => x.chain === chain);
  const { visitors, index } = chainConcentration(model?.boats ?? [], chain);
  visitors.sort((a, b) => b.usd - a.usd);
  const chainRow = installedData(store, model, "chains")?.chains.find((c) => c.name === chain);
  const week = model?.readings.chainRows?.find((row) => row.name === chain)?.change7dPct;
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
              <div><span className="hb-sc">24 h</span><b>{chainRow?.change24hPct == null ? "Comparison unavailable." : pctChange(chainRow.change24hPct)}</b></div>
              <div><span className="hb-sc">7 d</span><b>{week == null ? "Comparison unavailable." : pctChange(week)}</b></div>
              <div><span className="hb-sc">30 d</span><b>{chainRow?.change30dPct == null ? "Comparison unavailable." : pctChange(chainRow.change30dPct)}</b></div>
            </div>

            {office && <p className="hb-caption">{office}.</p>}
            {model && <p className="hb-caption">{allocationLine(model.boats.filter(isCoreBoat))}</p>}
            {/* the health score is a chain comparison too: it reads the foot above the 24 h · 7 d · 30 d, printed once */}
            <Sec title="Concentration">
              {index != null ? <dl className="hb-dl">
                {h.supplyUsd > 0 && <><dt>Largest coin</dt><dd>{visitors[0].b.symbol} {share(visitors[0].usd / h.supplyUsd)}</dd></>}
                <dt>Herfindahl index</dt><dd>{index}<em> / 10,000</em></dd>
              </dl> : <p className="hb-caption">Concentration unavailable.</p>}
              <p className="hb-caption">Shares of the chain’s tracked supply: the sum of core stablecoins reported on {chain}, not its whole economy.</p>
            </Sec>
            <Sec title="Chain health">{h.healthScore != null ? <dl className="hb-dl"><dt>Health score</dt><dd>{Math.round(h.healthScore)}</dd></dl> : <p className="hb-caption">Chain health unavailable.</p>}<Ex k="chain" id={chain} /></Sec>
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
export function FlowPanel({ side, model, titleRef }: { side: "mint" | "burn" } & P) {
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

// ------------------------------------------------------------------ P6: sea zones and civic buildings

export function RedPassagePanel({ titleRef }: { titleRef: P["titleRef"] }) {
  const store = useStore();
  useUISlice((s) => s.tick); // re-render on tick: boats come and go
  const here = store.boatsInZone("the-roads") ?? [];
  return (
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
}

export function ChartRoomPanel({ model, titleRef }: P) {
  return (
    <>
      <Head kicker="Landmark" title="The Chart Room" sub="the Pharos’s dated observations" titleRef={titleRef} />
      <div className="hb-panel-body">
        <Freshness model={model} source="stability" />

        <PsiHistory model={model} />
        <PlaceLink id="pharos" label="The Pharos" note="the reading now" top={14} />
        <Scenery>
        <p className="hb-why">Where the keepers chart the stability index day by day: the beacon shows the market now, the Chart Room shows how it got here.</p>
        </Scenery>
      </div>
    </>
  );
}

export function KeepersLogPanel({ model, titleRef }: P) {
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

export function WarehousePanel({ id, model, titleRef }: { id: string } & P) {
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

export function RegistryPanel({ model, titleRef }: P) {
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
export function SetPiecePanel({ id, model, titleRef }: { id: string } & P) {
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
