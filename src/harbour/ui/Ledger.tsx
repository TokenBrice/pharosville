import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FAMILIES, FAMILY_ORDER } from "../model/obituary";
import { isCoreBoat, isTokenizedFund, type Boat, type EndpointKey, type HarbourModel } from "../model/types";
import { coinNet, type CoinFlow } from "./flow-copy";
import { ANNIVERSARY_RULE, BOATS_GUIDE, FOG_GUIDE, PHAROS_GUIDE, RESERVE_RULE, landmarkFact, CEREMONY_RULE, FLOW_RULE, HULL_RULE, LETTERING_RULE, OFFICE_RULE, PRINT_RULE, SAIL_RULE, SEA_RULE, WREATH_RULE, WRECK_RULE, REEF_FLARE_LINE, alertCountLine, allocationLine, supplyTotalLine, BOAT_SIGNALS_RULE, BY_EAR, epitaphOf, FAR_PORTS_LINE, STATION_RULE, stationFact, wreckDate } from "./facts";
import { bps, causeName, money, pctChange, supplyFigure, pegName, share, titleCase } from "./format";
import { Freshness, Logo, stamped } from "./bits";
import { isCompactCurrent, observedEmpty, readingSentence, qualificationCopy, READING_NAMES, sourceTruth } from "./source-state";
import { truthCopy } from "./truth-copy";
import { wreckHit } from "./Panel";
import { usePanelSpace } from "./panel-space";
import { LEDGER_TABS, LEDGER_PANES_MIN_PX, clearCoinFilters, matchesCoinFilters, newLedgerContext, type LedgerTab } from "./ledger-state";
import type { PickHit } from "./services";
import { installedData } from "./source-state";
import { usePresence, useStore, useUISlice } from "./hooks";
import { KeyList } from "./KeyList";
import { expectedKey, expectedLabel, getCivic, launchedFromYard, PHASE_NAME, PHASES, UPCOMING_URL, yardCoins, YARD_EXPLANATION, type YardCoin } from "./yard";

const TABS = LEDGER_TABS;
const DEFAULT_LEDGER = newLedgerContext();

/** 'L' ledger: the legend with the declared rules, and the accessible table parity path. */
export function Ledger({ onClose }: { onClose: () => void }) {
  const ledgerOpen = useUISlice((s) => s.ledgerOpen);
  const [mounted, shown] = usePresence(ledgerOpen, 220);
  if (!mounted) return null;
  return <LedgerBody shown={shown && ledgerOpen} onClose={onClose} />;
}

function LedgerBody({ shown, onClose }: { shown: boolean; onClose: () => void }) {
  const model = useUISlice((s) => s.model);
  const store = useStore();
  const ledger = useUISlice((s) => s.ledger) ?? DEFAULT_LEDGER;
  const selected = useUISlice((s) => s.selected);
  const open = useUISlice((s) => s.ledgerOpen);
  const { tab } = ledger;
  useUISlice((s) => tab === "Admission" && !getCivic(store.ctx)?.yard?.coins ? s.tick : null);
  const yard = yardCoins(store.ctx);
  const view = ledger.views[tab];
  const resetKey = `${view.query}\u0000${view.sort.key}\u0000${view.sort.dir}\u0000${JSON.stringify(ledger.filters)}`;
  const viewScroll = view.scroll, viewRow = view.row;
  const body = useRef<HTMLDivElement>(null);
  const scrollRef = useRef(0);
  const tabRef = useRef<LedgerTab>(tab);
  const flushScroll = useCallback((which: LedgerTab, readDom = false) => {
    const el = body.current;
    // Never read scrollTop from a hidden (display: none) body: browsers reset it to 0 before layout effects run.
    const top = readDom && el && el.scrollHeight > 0 ? el.scrollTop : scrollRef.current;
    scrollRef.current = top;
    if (typeof store.updateLedgerView !== "function") return;
    const persisted = store.getSnapshot?.().ledger?.views[which]?.scroll;
    if (persisted !== top) store.updateLedgerView(which, { scroll: top });
  }, [store]);
  const setTab = (next: LedgerTab) => {
    const cur = tabRef.current;
    if (next !== cur) flushScroll(cur, true);
    store.updateLedger({ tab: next, returning: false });
  };
  const [wide, setWide] = useState(() => innerWidth >= LEDGER_PANES_MIN_PX);
  useEffect(() => {
    const resize = () => setWide(innerWidth >= LEDGER_PANES_MIN_PX);
    addEventListener("resize", resize); return () => removeEventListener("resize", resize);
  }, []);
  const hidden = !open || (!!selected && !wide);
  const sheet = usePanelSpace("ledger", shown && !hidden);
  const firstFocus = useRef(true);
  const prevTab = useRef<LedgerTab | null>(null);
  const prevReset = useRef("");
  const wasOpen = useRef(open);
  useLayoutEffect(() => { tabRef.current = tab; }, [tab]);
  useLayoutEffect(() => {
    const el = body.current;
    if (hidden || !el) return;
    if (prevTab.current !== tab || prevReset.current !== resetKey) {
      if (prevTab.current !== null && prevTab.current !== tab) flushScroll(prevTab.current);
      prevTab.current = tab;
      prevReset.current = resetKey;
      scrollRef.current = viewScroll;
    }
    el.scrollTop = scrollRef.current;
    if (ledger.returning) {
      const row = [...el.querySelectorAll<HTMLElement>("[data-row]")].find((r) => r.dataset.row === viewRow);
      (row?.querySelector<HTMLElement>("button") ?? head.current)?.focus({ preventScroll: true });
      store.updateLedger({ returning: false });
    } else if (firstFocus.current) head.current?.focus({ preventScroll: true });
    firstFocus.current = false;
  }, [tab, hidden, ledger.returning, resetKey, viewScroll, viewRow, store, flushScroll]);
  useLayoutEffect(() => {
    if (wasOpen.current && !open) { firstFocus.current = true; flushScroll(tabRef.current); }
    wasOpen.current = open;
  }, [open, flushScroll]);
  useEffect(() => () => { flushScroll(tabRef.current); }, [flushScroll]);
  useEffect(() => {
    const legend = () => { setTab("Legend"); head.current?.focus({ preventScroll: true }); };
    addEventListener("harbour:legend", legend);
    return () => removeEventListener("harbour:legend", legend);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- setTab writes the store; the listener is static
  }, []);
  const head = useRef<HTMLHeadingElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const coreCount = useMemo(() => (model?.boats ?? []).filter((b) => isCoreBoat(b) && b.state !== "wrecked").length, [model]);
  const fundCount = useMemo(() => (model?.boats ?? []).filter(isTokenizedFund).length, [model]);
  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    const n = e.key === "ArrowRight" ? (i + 1) % TABS.length : e.key === "ArrowLeft" ? (i + TABS.length - 1) % TABS.length : -1;
    if (n >= 0) { e.preventDefault(); setTab(TABS[n]); tabRefs.current[n]?.focus(); }
  };
  return (
    <section ref={sheet} hidden={hidden} inert={hidden} className="hb-ledger hb-paper hb-neat hb-fade" data-shown={shown} aria-labelledby="hb-ledger-title" role="dialog" aria-modal="false">
      <button type="button" className="hb-close" aria-label="Close ledger (Esc)" onClick={onClose}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
      </button>
      <div className="hb-ledger-head">
        <span className="hb-kicker hb-sc">The harbour ledger</span>
        <h2 id="hb-ledger-title" className="hb-title" tabIndex={-1} ref={head}>What you are looking at</h2>
        <div className="hb-tabs" role="tablist" aria-label="Ledger sections">
          {TABS.map((t, i) => (
            <button key={t} type="button" role="tab" id={`hb-tab-${t}`} aria-selected={tab === t} aria-controls="hb-ledger-panel" tabIndex={tab === t ? 0 : -1}
              className="hb-tab hb-sc" ref={(el) => { tabRefs.current[i] = el; }} onClick={() => setTab(t)} onKeyDown={(e) => onTabKey(e, i)}>
              {t}{t === "Coins" && model ? ` · ${coreCount}` : t === "Funds" && model ? ` · ${fundCount}` : t === "Admission" ? ` · ${yard.length}` : t === "Chains" && model ? ` · ${model.harbours.length}` : t === "Wrecks" && model ? ` · ${model.readings.wrecks.length}` : ""}
            </button>
          ))}
        </div>
      </div>
      <div ref={body} onScroll={(e) => { scrollRef.current = e.currentTarget.scrollTop; }} className="hb-ledger-body" role="tabpanel" id="hb-ledger-panel" aria-labelledby={`hb-tab-${tab}`} tabIndex={0}>
        {tab === "Legend" && <Legend model={model} />}
        {tab === "Coins" && <Coins model={model} />}
        {tab === "Funds" && <Funds model={model} />}
        {tab === "Admission" && <PreLaunch coins={yard} />}
        {tab === "Chains" && <Chains model={model} />}
        {tab === "Wrecks" && <Wrecks model={model} />}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ legend

const G = { fill: "none", stroke: "currentColor", strokeWidth: 1.2, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const LEGEND: Array<{ glyph: ReactNode; title: string; rule: string; more: string }> = [
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M7 30h16M9 30V20h12v10M11 20V12h8v8M13 12V7h4v5" /><path {...G} d="M15 7c-1.5-1.5 0-3 0-4 1 1 2.5 2 0 4" /><path {...G} d="M18 6l22-4M18 7l22 5" strokeDasharray="2 2.5" /></svg>,
    title: "The Pharos", rule: "The beam’s rhythm is the stability band.", more: PHAROS_GUIDE,
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M10 24h22l-3 4H13zM21 24V6M21 7l9 14h-9M20 9l-7 12h7" /></svg>,
    title: "Boats", rule: BOATS_GUIDE,
    more: `${HULL_RULE} ${SAIL_RULE} Hull size follows supply; the rig follows the peg currency. The sail carries the coin’s colours. ${PRINT_RULE} A lit bronze stern lantern means the coin has a peg reading. A boat dressed overall in signal flags is new to the register this week or joined the tracked register this visit.`,
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M14 24h18l-3 4H17zM23 24V10M23 11l7 11h-7" /><path {...G} d="M10 18c-5-8 6-15 13-15s16 5 14 13" strokeDasharray="2.5 2.5" /><path {...G} d="M35 14l2 2.5 2.5-2" /></svg>,
    title: "Harbour outings", rule: "A boat out for a sail is decoration.",
    more: "Now and then a boat that lives at one harbour sails a loop out and back to the same berth. Its tag says “out for a sail”; a boat “sailing to” a chain is on its circuit.",
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M5 13h36M5 23h36" strokeWidth={0.6} /><text x="23" y="21" textAnchor="middle" fontSize="8.5" letterSpacing="1.6" fill="currentColor" fontStyle="italic" fontWeight={600}>ETH</text></svg>,
    title: "Harbours and chart lettering", rule: LETTERING_RULE,
    more: OFFICE_RULE,
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M4 30h18M6 30V18h14v12M9 18V6h3v12M14 18V9h3v9" /><path {...G} d="M10 5c-2-2 1-3 0-4M15 8c-2-2 1-3 0-4" strokeDasharray="1.5 1.5" /><path {...G} d="M28 30h14M30 30l2-6h6l2 6" /><path {...G} d="M35 23c-3-3-1-6 0-9 1 3 4 5 0 9z" /></svg>,
    title: "The Mint and the Burn", rule: FLOW_RULE,
    more: "Incomplete daily windows bank the fires. Partial or unknown valuation makes gross amounts lower bounds. The Customs House lists the reported scope.",
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M4 28l38-8" /><path {...G} d="M10 25c4 2 14 0 20-5M12 25V17M17 24V15M22 23V14M27 21V14" /><path {...G} d="M36 4v14M36 5l-10 5" /></svg>,
    title: "The Shipyard", rule: "Awaiting admission to the tracked fleet.",
    more: YARD_EXPLANATION,
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M4 14c4-4 8-4 12 0s8 4 12 0 8-4 12 0M4 23c4-4 8-4 12 0s8 4 12 0 8-4 12 0" /></svg>,
    title: "Sea state", rule: "Sea state is the share of supply off peg.", more: SEA_RULE,
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M12 22h20a6 6 0 0 0 0-12 8 8 0 0 0-15-2 6 6 0 0 0-5 14zM16 26l-2 4M24 26l-2 4M32 26l-2 4" /></svg>,
    title: "Weather", rule: "Weather is early-warning stress.", more: `${STATION_RULE} ${BOAT_SIGNALS_RULE} Weather rolling in from the horizon is the reading rising; a clearing line, a rainbow or a moonbow, a recovery. In rough weather the town and its animals take shelter.`,
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M6 12h26M12 17h28M6 22h24M14 27h20" strokeDasharray="5 3" /></svg>,
    title: "Fog", rule: "Fog means stale data.", more: FOG_GUIDE,
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><circle {...G} cx="16" cy="17" r="6" /><path {...G} d="M16 6v3M16 25v3M5 17h3M24 17h3M8 9l2 2M22 23l2 2M8 25l2-2M22 11l2-2" /><path {...G} d="M36 11a7 7 0 1 0 4 12 6 6 0 0 1-4-12z" /></svg>,
    title: "Light and time of day", rule: "Light and time of day follow your clock and are decorative.", more: "Night brings windows, riding lights and pier lamps, lit outward from the Pharos at dusk; it carries no data. So are the moon’s phase, the distance haze, sun shadows on the water, the seasons, the townsfolk and animals, and the trees moving in the wind.",
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M6 26h14V14l7-5 7 5v12h6" /><path {...G} d="M12 26v-7h6v7M26 17h5v4h-5z" /><path {...G} d="M6 30c6-2 12-2 18 0s10 2 16 0" /></svg>,
    title: "Reserve Anchorage & Bonded Warehouse", rule: "Tokenized funds held as reserve backing, outside core stablecoin totals.",
    more: RESERVE_RULE,
  },
  {
    glyph: <svg viewBox="0 0 46 34" aria-hidden="true"><path {...G} d="M8 26c6-2 12-2 18 0s10 2 14 0M12 24l6-10 10 2 4 8M18 14l-2-6" /></svg>,
    title: "Wreck Cove", rule: "Every grey hulk is a stablecoin that died.", more: `${WRECK_RULE} ${FAMILY_ORDER.map((f) => `${FAMILIES[f].name}: ${FAMILIES[f].form}.`).join(" ")} ${WREATH_RULE} ${ANNIVERSARY_RULE}`,
  },
];

function Legend({ model }: { model: HarbourModel | null }) {
  const store = useStore();
  const qualification = qualificationCopy(model);
  const reserveCount = model?.reserveCount ?? model?.boats.filter(isTokenizedFund).length ?? 0;
  return (
    <>
      <section className="hb-sec" aria-label="Harbour now">
        <h3 className="hb-sec-h hb-sc">Harbour now</h3>
        {([["pharos", "Pharos Stability Index", "stability"], ["shoals", "Off peg", "pegSummary"], ["storm-mast", "Early warning", "stress"]] as const).map(([id, label, source]) => <p key={id} className="hb-caption">{label} — {landmarkFact(id, model, null).fact} {stamped(readingSentence(model, source))}</p>)}
        <p className="hb-caption">Supply (USD) — {supplyTotalLine(model)}. {stamped(readingSentence(model, "stablecoins"))}</p>
        {reserveCount > 0 && <p className="hb-caption">Reserve Anchorage — {landmarkFact("reserve-anchorage", model, null).fact}. {stamped(readingSentence(model, "stablecoins"))}</p>}
        <button type="button" className="hb-textbtn" onClick={() => store.select({ kind: "landmark", id: "keeperslog" }, { fly: false })}>The Keeper’s Log</button>
      </section>
      <p className="hb-legend-intro">The harbour is the data. Nothing moves without a declared meaning, and anything that is only decoration says so.</p>
      <ul className="hb-legend">
        {LEGEND.map((l) => (
          <li key={l.title}>{l.glyph}<div><b>{l.title}</b><p className="hb-rule">{l.rule}</p><p>{l.more}{l.title === "Sea state" ? ` ${readingSentence(model, "pegSummary")}` : ""}</p></div></li>
        ))}
      </ul>
      <p className="hb-caption">{REEF_FLARE_LINE}</p>
      <p className="hb-caption">{CEREMONY_RULE}</p>
      <p className="hb-caption">{stationFact(model)}</p>
      <p className="hb-caption">{alertCountLine(model)}</p>
      {!(model?.readings.shoals.length) && <p className="hb-caption">{observedEmpty(model, "shoals")}</p>}
      {!(model?.readings.stormCones?.count) && <p className="hb-caption">{observedEmpty(model, "alerts")}</p>}
      <section className="hb-sec" aria-label="Reading sources">
        {(Object.keys(READING_NAMES) as EndpointKey[]).map((source) => <Freshness key={source} model={model} source={source} />)}
        {qualification && <p className="hb-caption">{qualification}</p>}
      </section>
      <section className="hb-sec" aria-labelledby="hb-by-ear">
        <h3 id="hb-by-ear" className="hb-sec-h hb-sc">By ear</h3>
        <p>{BY_EAR}</p>
      </section>
      <KeyList />
    </>
  );
}

// ------------------------------------------------------------------ tables

interface Col<T> { key: string; label: string; num?: boolean; priority?: number; wrap?: boolean; get: (r: T) => string | number | null; cell?: (r: T) => ReactNode }

function SortTable<T>({ rows, cols, caption, rowKey, initial, filterOf, noun, hitOf, total = rows.length }: {
  rows: T[]; cols: Col<T>[]; caption: string; rowKey: (r: T) => string; initial: { key: string; dir: 1 | -1 }; filterOf: (r: T) => string; noun: string; total?: number; hitOf?: (r: T) => PickHit;
}) {
  const store = useStore();
  const ledger = useUISlice((s) => s.ledger) ?? DEFAULT_LEDGER;
  useEffect(() => () => store.hoverLedger?.(null), [store]);
  const view = ledger.views[ledger.tab];
  const sort = view.sort.key ? view.sort : initial, q = view.query;
  const setSort = (next: typeof sort) => store.updateLedgerView(ledger.tab, { sort: next, scroll: 0 });
  const setQ = (query: string) => store.updateLedgerView(ledger.tab, { query, scroll: 0 });
  const shown = useMemo(() => {
    const f = q.trim().toLowerCase();
    const col = cols.find((c) => c.key === sort.key) ?? cols[0];
    const out = f ? rows.filter((r) => filterOf(r).toLowerCase().includes(f)) : [...rows];
    out.sort((a, b) => {
      const x = col.get(a), y = col.get(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
    return out;
  }, [rows, cols, sort, q, filterOf]);
  return (
    <>
      <div className="hb-filter">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Filter ${noun}…`} aria-label={`Filter ${noun}`} />
        <span aria-live="polite">{shown.length} of {total}</span>
      </div>
      <table className="hb-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} data-priority={c.priority} scope="col" className={c.num ? "r" : ""} aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
                <button type="button" className="hb-sc" onClick={() => setSort({ key: c.key, dir: sort.key === c.key ? (sort.dir === 1 ? -1 : 1) : c.num ? -1 : 1 })}>{c.label}</button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={rowKey(r)} data-row={rowKey(r)} style={{ contentVisibility: "auto", containIntrinsicSize: "auto 36px" }} onMouseEnter={() => hitOf && store.hoverLedger(hitOf(r))} onMouseLeave={() => hitOf && store.hoverLedger(null)} onFocus={() => hitOf && store.hoverLedger(hitOf(r))} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) store.hoverLedger(null); }}>{cols.map((c) => <td key={c.key} data-priority={c.priority} className={`${c.num ? "r " : ""}${c.wrap ? "hb-wrap" : ""}`}>{c.cell ? c.cell(r) : String(c.get(r) ?? "—")}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {!shown.length && <p className="hb-empty">No matching {noun}.</p>}
    </>
  );
}

const STATE_WORD: Record<Boat["state"], string> = { circuit: "circuit", moored: "moored", shoals: "Shoals", wrecked: "wrecked", reserve: "Reserve Anchorage" };
const boatHitOf = (b: Boat): PickHit => ({ kind: "boat", id: b.id });
const boatRowKey = (b: Boat) => b.id;
const coinFilterOf = (b: Boat) => `${b.symbol} ${b.name}`;
const fundFilterOf = (b: Boat, byId: ReadonlyMap<string, Boat>) => `${b.symbol} ${b.name} ${(b.fundMeta?.backedIds ?? []).map((id) => byId.get(id)?.symbol ?? id).join(", ")}`;
const yardHitOf = (c: YardCoin): PickHit => ({ kind: "yard", id: c.id });
const yardRowKey = (c: YardCoin) => c.id;
const yardFilterOf = (c: YardCoin) => `${c.symbol} ${c.name} ${c.phase ?? ""} ${c.phase ? PHASE_NAME[c.phase] : ""}`;
const chainHitOf = (h: { chain: string }): PickHit => ({ kind: "harbour", id: h.chain });
const chainRowKey = (h: { chain: string }) => h.chain;
const chainFilterOf = (h: { chain: string }) => h.chain;
const wreckFilterOf = (w: { name: string; symbol: string; cause: string; family: keyof typeof FAMILIES }) => `${w.name} ${w.symbol} ${w.cause} ${causeName(w.cause)} ${FAMILIES[w.family].name}`;
const locateCol = <T,>(store: ReturnType<typeof useStore>, keyOf: (r: T) => string, labelOf: (r: T) => string, hitOf: (r: T) => PickHit): Col<T> => ({
  key: "locate", label: "Locate", get: keyOf,
  cell: (r) => <button type="button" aria-label={`Locate ${labelOf(r)}`} onClick={() => store.readLedger(hitOf(r), true)}>Locate</button>,
});
const readBtn = (store: ReturnType<typeof useStore>, hit: PickHit, text: string, aria: string) => (
  <button type="button" onClick={() => store.readLedger(hit)} aria-label={`${aria}: Read record`}>{text}</button>
);

/** An explicit marker, never a coerced zero. */
const unavailable = <V,>(v: V | null | undefined, f: (v: V) => string) => v == null ? <em>Unavailable</em> : f(v);
const weekChange = (b: Boat) => b.supply != null && b.supplyPrevWeek != null && b.supplyPrevWeek > 0 ? b.supply / b.supplyPrevWeek - 1 : null;
const COIN_SOURCES = ["stablecoins", "pegSummary", "stress", "safetyGrades", "mintBurn"] as const;

/**
 * Current, dated readings fold into one quiet printed foot (each full sentence stays in the DOM for assistive
 * technology, unprinted); a stale, unknown or unavailable reading always prints in full.
 */
function CompactFreshness({ model, sources }: { model: HarbourModel | null; sources: readonly EndpointKey[] }) {
  const quiet = sources.filter((s) => isCompactCurrent(model, s));
  return <>
    {quiet.length > 0 && <div className="hb-foot" aria-hidden="true"><span className="hb-dot" data-state="current" /><span>{quiet.map((s) => READING_NAMES[s]).join(", ")}: current.</span></div>}
    {sources.map((s) => <div key={s} className={quiet.includes(s) ? "hb-sr" : undefined}><Freshness model={model} source={s} /></div>)}
  </>;
}

function Coins({ model }: { model: HarbourModel | null }) {
  const store = useStore();
  const gradeTruth = sourceTruth(model, "safetyGrades");
  const ledger = useUISlice((s) => s.ledger) ?? DEFAULT_LEDGER;
  const filters = ledger.filters;
  const core = useMemo(() => (model?.boats ?? []).filter((b) => isCoreBoat(b) && b.state !== "wrecked"), [model]);
  const pegs = useMemo(() => [...new Set(core.map((b) => b.pegType))].sort(), [core]);
  const chains = useMemo(() => [...new Set(core.flatMap((b) => b.chainShares.filter((c) => c.usd > 0).map((c) => c.chain)))].sort(), [core]);
  const rows = useMemo(() => core.filter((b) => matchesCoinFilters(b, filters)), [core, filters]);
  const update = (patch: Partial<typeof filters>) => store.updateLedger({ filters: { ...filters, ...patch } });
  const nets = useMemo(() => {
    const stamp = model?.truth.mintBurn.sourceUpdatedAtMs;
    const at = stamp == null ? null : stamp / 1000;
    return new Map(((model?.readings.flows.coins ?? []) as Array<CoinFlow & { stablecoinId: string }>).map((c) => [c.stablecoinId, coinNet(c, 1, at)]));
  }, [model]);
  const cols = useMemo<Col<Boat>[]>(() => [
    { key: "symbol", label: "Coin", get: (b) => b.symbol, cell: (b) => <>{readBtn(store, { kind: "boat", id: b.id }, b.symbol, `${b.symbol}, ${b.name}`)} <em className="hb-trunc" title={b.name}>{b.name !== b.symbol ? b.name : ""}</em></> },
    { key: "supply", label: filters.chain ? "Chain supply" : "Supply", num: true, get: (b) => filters.chain ? b.chainShares.find((c) => c.chain === filters.chain)?.usd ?? null : b.supply, cell: (b) => filters.chain ? money(b.chainShares.find((c) => c.chain === filters.chain)?.usd) : supplyFigure(b) },
    { key: "w", priority: 2, label: "7d %", num: true, get: (b) => weekChange(b), cell: (b) => unavailable(weekChange(b), pctChange) },
    { key: "net", priority: 2, label: "24h Net", num: true, get: (b) => nets.get(b.id) ?? null, cell: (b) => unavailable(nets.get(b.id), (v) => money(v, { signed: true })) },
    { key: "peg", priority: 3, label: "Peg", get: (b) => pegName(b.pegType) },
    { key: "dev", wrap: true, label: "Deviation", num: true, get: (b) => b.pegDeviationBps, cell: (b) => <span className={b.activeDepeg ? "hb-down" : ""}>{b.pegDeviationBps == null ? truthCopy({ kind: "absent-row", reading: "peg" }) : bps(b.pegDeviationBps)}</span> },
    { key: "home", priority: 3, label: "Home", get: (b) => b.chainShares[0]?.chain ?? "No chain allocation reported." },
    { key: "state", priority: 2, label: "State", get: (b) => STATE_WORD[b.state] },
    { key: "grade", wrap: true, priority: 2, label: "Grade", get: (b) => truthCopy({ kind: "grade", grade: b.grade, truth: gradeTruth }), cell: (b) => <>{truthCopy({ kind: "grade", grade: b.grade, truth: gradeTruth })}{gradeTruth.state !== "current" && b.grade && <em> Last received grade: {b.grade}.</em>}</> },
    locateCol(store, (b) => b.symbol, (b) => b.symbol, (b) => ({ kind: "boat", id: b.id })),
  ], [store, gradeTruth, filters.chain, nets]);
  if (!model?.hasFleet) return <p className="hb-empty">Awaiting data: the register has not arrived yet.</p>;
  return <>
    {filters.chain && <h3 className="hb-sec-h hb-sc">Coins with supply on {filters.chain}</h3>}
    <div className="hb-coin-filters" role="group" aria-label="Coin filters">
      {([["offPeg", "Off peg"], ["warning", "Early warning"], ["missingPeg", "Missing peg reading"]] as const).map(([key, label]) => <label key={key}><input type="checkbox" checked={filters[key]} onChange={(e) => update({ [key]: e.target.checked })} />{label}</label>)}
      <label>Peg <select className="hb-control" value={filters.peg} onChange={(e) => update({ peg: e.target.value })}><option value="">All pegs</option>{pegs.map((p) => <option key={p} value={p}>{pegName(p)}</option>)}</select></label>
      <label>Chain <select className="hb-control" value={filters.chain} onChange={(e) => update({ chain: e.target.value })}><option value="">All chains</option>{chains.map((c) => <option key={c}>{c}</option>)}</select></label>
      <button type="button" className="hb-textbtn" onClick={() => { store.updateLedger({ filters: clearCoinFilters() }); store.updateLedgerView("Coins", { query: "", scroll: 0 }); }}>Clear filters</button>
    </div>
    <CompactFreshness model={model} sources={COIN_SOURCES} /><SortTable rows={rows} total={core.length} hitOf={boatHitOf} cols={cols} rowKey={boatRowKey} caption="Supply and holdings: Supply source; deviation: Peg readings; early warning: Stress readings; grade: Safety grades; flows: Flow readings. Every core stablecoin is one boat. Read record keeps the view; Locate finds it in the harbour." initial={{ key: "supply", dir: -1 }} filterOf={coinFilterOf} noun="coins" /></>;
}

function Funds({ model }: { model: HarbourModel | null }) {
  const store = useStore();
  const funds = useMemo(() => (model?.boats ?? []).filter(isTokenizedFund), [model]);
  const byId = useMemo(() => new Map((model?.boats ?? []).map((b) => [b.id, b])), [model]);
  const backedText = (b: Boat) => (b.fundMeta?.backedIds ?? []).map((id) => byId.get(id)?.symbol ?? id).join(", ");
  const filterOf = useCallback((b: Boat) => fundFilterOf(b, byId), [byId]);
  const cols = useMemo<Col<Boat>[]>(() => [
    { key: "symbol", label: "Fund", get: (b) => b.symbol, cell: (b) => <span className="hb-wreck-name"><Logo src={b.logo} label={b.symbol} color={b.brandColor} size={20} />{readBtn(store, { kind: "boat", id: b.id }, b.symbol, `${b.symbol}, ${b.name}`)}<em className="hb-trunc" title={b.name}>{b.name !== b.symbol ? b.name : ""}</em></span> },
    { key: "nav", priority: 2, label: "NAV", get: (b) => (b.fundMeta?.navToken === true ? "Accruing NAV" : b.fundMeta?.navToken === false ? "Fixed $1" : "Not stated") },
    { key: "backed", priority: 2, wrap: true, label: "Backs", get: (b) => b.fundMeta?.backedIds.length ?? 0, cell: (b) => backedText(b) || "—" },
    { key: "supply", label: "Reserve AUM", num: true, get: (b) => b.supply, cell: (b) => supplyFigure(b) },
    locateCol(store, (b) => b.symbol, (b) => b.symbol, (b) => ({ kind: "boat", id: b.id })),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- byId tracks model
  ], [store, byId]);
  if (!model?.hasFleet) return <p className="hb-empty">Awaiting data: the register has not arrived yet.</p>;
  const reviewHold = model.reviewHold ?? [];
  return (
    <>
      <p className="hb-caption">Tokenized funds lie in Reserve Anchorage, outside core stablecoin supply totals and Safety Scores.</p>
      <Freshness model={model} source="stablecoins" />
      <SortTable rows={funds} hitOf={boatHitOf} cols={cols} rowKey={boatRowKey}
        caption="Tokenized funds retained as reserve backing under Listing Policy 2.0. Read record keeps the view; Locate finds it in Reserve Anchorage."
        initial={{ key: "supply", dir: -1 }} filterOf={filterOf} noun="funds" />
      {reviewHold.length > 0 && <p className="hb-caption" style={{ marginTop: 12 }}>Under listing review (outside core totals): {reviewHold.map((r) => `${r.symbol} (${supplyFigure(r)})`).join(", ")}.</p>}
    </>
  );
}

function PreLaunch({ coins }: { coins: YardCoin[] }) {
  const store = useStore();
  const cols = useMemo<Col<YardCoin>[]>(() => [
    { key: "symbol", label: "Coin", get: (c) => c.symbol, cell: (c) => <>{readBtn(store, { kind: "yard", id: c.id }, c.symbol, `${c.symbol}, ${c.name}`)} <em className="hb-trunc" title={c.name}>{c.name !== c.symbol ? c.name : ""}</em></> },
    { key: "phase", label: "Phase", get: (c) => (c.phase ? PHASES.indexOf(c.phase) : -1), cell: (c) => (c.phase ? PHASE_NAME[c.phase] : <em>not stated</em>) },
    { key: "expected", label: "Expected", get: (c) => (c.expected ? expectedKey(c.expected) : null), cell: (c) => (c.expected ? expectedLabel(c.expected) : <em>not stated</em>) },
    { key: "peg", label: "Peg", get: (c) => (c.peg && c.peg !== "OTHER" ? pegName(c.peg) : null) },
    { key: "news", priority: 3, label: "Latest news", num: true, get: (c) => c.milestones[0]?.date ?? null, cell: (c) => (c.milestones[0] ? expectedLabel(c.milestones[0].date.slice(0, 7)) : "—") },
    locateCol(store, (c) => c.symbol, (c) => c.symbol, (c) => ({ kind: "yard", id: c.id })),
  ], [store]);
  const model = useUISlice((s) => s.model);
  const gone = launchedFromYard(model);
  return (
    <>
      {coins.length === 0 && <p className="hb-empty">No records are awaiting admission to the tracked fleet.</p>}
      <SortTable rows={coins} hitOf={yardHitOf} cols={cols} rowKey={yardRowKey} caption={`Awaiting admission to the tracked fleet. ${YARD_EXPLANATION}${gone.length ? ` Admitted to the fleet: ${gone.map((c) => c.symbol).join(", ")}.` : ""}`}
        initial={{ key: "phase", dir: -1 }} filterOf={yardFilterOf} noun="records" />
      <p className="hb-caption" style={{ marginTop: 12 }}>Bundled admission records; see sources for dates. <a className="hb-out" href={UPCOMING_URL} target="_blank" rel="noopener noreferrer">pharos.watch/upcoming<span aria-hidden="true"> ↗</span><span className="hb-sr"> (opens in a new tab)</span></a></p>
    </>
  );
}

function Chains({ model }: { model: HarbourModel | null }) {
  const store = useStore();
  type H = HarbourModel["harbours"][number];
  const chainRows = installedData(store, model, "chains")?.chains;
  const byName = useMemo(() => new Map((chainRows ?? []).map((c) => [c.name, c])), [chainRows]);
  const tops = useMemo(() => {
    const out = new Map<string, { symbol: string; usd: number }>();
    for (const b of (model?.boats ?? []).filter(isCoreBoat)) for (const c of b.chainShares) if (c.usd > (out.get(c.chain)?.usd ?? 0)) out.set(c.chain, { symbol: b.symbol, usd: c.usd });
    return out;
  }, [model]);
  const top = (h: H) => { const t = tops.get(h.chain); return t && h.supplyUsd > 0 ? { symbol: t.symbol, share: t.usd / h.supplyUsd } : null; };
  const change = (h: H, k: "change7dPct" | "change30dPct") => k === "change7dPct"
    ? model?.readings.chainRows?.find((row) => row.name === h.chain)?.change7dPct ?? null
    : byName.get(h.chain)?.[k] ?? null;
  const cols = useMemo<Col<H>[]>(() => [
    { key: "chain", label: "Chain", get: (h) => h.chain, cell: (h) => readBtn(store, { kind: "harbour", id: h.chain }, h.chain, h.chain) },
    { key: "supply", label: "Supply", num: true, get: (h) => h.supplyUsd, cell: (h) => money(h.supplyUsd) },
    { key: "share", wrap: true, label: "Share", num: true, get: (h) => h.share, cell: (h) => `${share(h.share)} of reported chain-attributed supply` },
    { key: "w", priority: 2, label: "7d %", num: true, get: (h) => change(h, "change7dPct"), cell: (h) => unavailable(change(h, "change7dPct"), pctChange) },
    { key: "m", priority: 3, label: "30d %", num: true, get: (h) => change(h, "change30dPct"), cell: (h) => unavailable(change(h, "change30dPct"), pctChange) },
    { key: "health", priority: 2, label: "Health", num: true, get: (h) => h.healthScore, cell: (h) => unavailable(h.healthScore, (v) => String(Math.round(v))) },
    { key: "top", priority: 3, label: "Top Coin %", num: true, get: (h) => top(h)?.share ?? null, cell: (h) => unavailable(top(h), (t) => `${t.symbol} ${share(t.share)}`) },
    { key: "visitors", priority: 2, label: "Boats calling", num: true, get: (h) => h.visitors },
    { key: "where", priority: 3, label: "Berths", get: (h) => (h.piered ? "own pier" : "Far Ports") },
    locateCol(store, (h) => h.chain, (h) => h.chain, (h) => ({ kind: "harbour", id: h.chain })),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- top and change read tops and byName
  ], [store, tops, byName, model]);
  if (!model?.hasFleet) return <p className="hb-empty">Awaiting data.</p>;
  return <><Freshness model={model} source="stablecoins" /><Freshness model={model} source="chains" /><p className="hb-caption">{allocationLine(model.boats.filter(isCoreBoat))}</p><SortTable rows={model.harbours} hitOf={chainHitOf} cols={cols} rowKey={chainRowKey} caption={FAR_PORTS_LINE} initial={{ key: "supply", dir: -1 }} filterOf={chainFilterOf} noun="chains" /></>;
}

function Wrecks({ model }: { model: HarbourModel | null }) {
  const store = useStore();
  type W = HarbourModel["readings"]["wrecks"][number];
  const hitOf = useCallback((w: W) => wreckHit(store, w.id), [store]);
  const cols = useMemo<Col<W>[]>(() => [
    { key: "name", label: "Coin", get: (w) => w.name, cell: (w) => <>{readBtn(store, wreckHit(store, w.id), w.name, w.name)} <em>{w.symbol !== w.name ? w.symbol : ""}</em></> },
    { key: "date", label: "Died", get: (w) => w.deathDate, cell: (w) => wreckDate(w.deathDate) },
    { key: "cause", priority: 2, label: "Cause", get: (w) => titleCase(causeName(w.cause)) },
    { key: "epitaph", priority: 3, label: "Epitaph", get: (w) => epitaphOf(w.id), cell: (w) => <em>{epitaphOf(w.id) ?? "—"}</em>, wrap: true },
    { key: "peak", label: "Peak", num: true, get: (w) => w.peakMcap, cell: (w) => money(w.peakMcap) },
    locateCol(store, (w) => w.name, (w) => w.symbol, (w) => wreckHit(store, w.id)),
  ], [store]);
  return <><MortalityAtlas wrecks={model?.readings.wrecks ?? []} /><SortTable hitOf={hitOf} rows={model?.readings.wrecks ?? []} cols={cols} rowKey={(w) => w.id} caption="The grey hulks of Wreck Cove." initial={{ key: "date", dir: -1 }} filterOf={wreckFilterOf} noun="wrecks" /></>;
}

/**
 * The Mortality Atlas: an engraved year × cause-family grid of the bundled register of the dead, each cell shaded by
 * its count, with its table twin. Recorded peaks are summed only where recorded: an unrecorded peak is not zero.
 */
export function MortalityAtlas({ wrecks }: { wrecks: HarbourModel["readings"]["wrecks"] }) {
  // every year from the first death to the last, so a year without a death reads as an empty cell, not a gap
  const dated = wrecks.map((w) => Number(w.deathDate.slice(0, 4))).filter(Number.isInteger);
  if (!dated.length) return null;
  const first = Math.min(...dated), years = Array.from({ length: Math.max(...dated) - first + 1 }, (_, i) => String(first + i));
  const grid = FAMILY_ORDER.map((f) => years.map((y) => wrecks.filter((w) => w.family === f && w.deathDate.startsWith(y)).length));
  const max = Math.max(1, ...grid.flat()), cw = 206 / years.length, every = Math.ceil(years.length / 9);
  const peaks = (ws: typeof wrecks) => ws.filter((w) => w.peakMcap != null && w.peakMcap > 0).map((w) => w.peakMcap!);
  return <figure style={{ margin: "8px 0" }}>
    <svg viewBox="0 0 300 84" style={{ display: "block", width: "100%" }} role="img" aria-label={`Wrecks by year of death and cause: ${wrecks.length} from ${years[0]} to ${years[years.length - 1]}, darker cells hold more. Values in the table that follows.`}>
      {years.map((y, j) => j % every ? null : <text key={y} x={92 + (j + 0.5) * cw} y="8" fontSize="7" textAnchor="middle" fill="currentColor">{`’${y.slice(2)}`}</text>)}
      {FAMILY_ORDER.map((f, i) => <g key={f}>
        <text x="88" y={20 + i * 12} fontSize="7" textAnchor="end" fill="currentColor">{FAMILIES[f].name}</text>
        {grid[i].map((n, j) => <rect key={j} x={92 + j * cw + 0.5} y={12 + i * 12} width={cw - 1} height="11" fill={n ? "currentColor" : "none"} fillOpacity={0.12 + 0.68 * n / max} stroke="currentColor" strokeWidth="0.4" strokeDasharray={n ? undefined : "1 1.5"}><title>{`${FAMILIES[f].name}, ${years[j]}: ${n}`}</title></rect>)}
      </g>)}
    </svg>
    <figcaption className="hb-caption">Peak market cap recorded for {peaks(wrecks).length} of {wrecks.length} wrecks; an unrecorded peak is not zero.</figcaption>
    <details><summary>View values</summary><table className="hb-table"><caption>Wrecks by cause and year of death</caption>
      <thead><tr><th scope="col"><span className="hb-sc">Cause</span></th><th scope="col" className="r"><span className="hb-sc">Wrecks</span></th><th scope="col"><span className="hb-sc">By year</span></th><th scope="col" className="r"><span className="hb-sc">Recorded peak</span></th></tr></thead>
      <tbody>{FAMILY_ORDER.map((f, i) => { const ws = wrecks.filter((w) => w.family === f), p = peaks(ws); return <tr key={f}><th scope="row">{FAMILIES[f].name}</th><td className="r">{ws.length}</td><td className="hb-wrap">{years.flatMap((y, j) => grid[i][j] ? [`${y}: ${grid[i][j]}`] : []).join(" · ") || "None"}</td><td className="r hb-wrap">{p.length ? `${money(p.reduce((a, b) => a + b, 0))} (${p.length} of ${ws.length} recorded)` : "Not recorded"}</td></tr>; })}</tbody>
    </table></details>
  </figure>;
}
