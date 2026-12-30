import { useEffect, useMemo, useRef, useState } from "react";
import { isTokenizedFund, type Boat, type HarbourModel } from "../model/types";
import { chainLogo, Logo } from "./bits";
import { PANEL_LANDMARKS } from "./facts";
import { money, supplyFigure } from "./format";
import { touchFirst, usePresence, useStore, useUISlice } from "./hooks";
import { parseSearch, searchCoins, type Searchable } from "./search";
import { hasObservations, isCompactCurrent, readingSentence, sourceTruth } from "./source-state";
import { seaZones } from "../layout/geometry";
import { placeName, plotFor, ZONE_PANEL } from "./places";
import { getLayout, type PickHit } from "./services";
import { PHASE_NAME, yardCoins } from "./yard";
import { deadRecords } from "../model/obituary";
import { crestInk, portolanPorts, SET_PIECES, shortPort } from "./PortolanStrip";

/** The civic and sea destinations after the eight ports in the empty Search (each a panel id). */
const DESTINATION_PLACES = ["pharos", "shoals", "storm-mast", "wreck-cove"] as const;

/** The compact HUD (harbour-ui.css `max-width: 960px`): the card hangs from the colophon's Search key instead of the centre. */
const COMPACT = "(max-width: 960px)";
/** The bottom corners (Ports, the instruments row): a 14 px inset and a 38 px row at most; the card stops 12 px above. */
const BOTTOM_CORNERS = 52;

function readViewport() {
  const v = typeof window !== "undefined" ? window.visualViewport : null;
  const top = v?.offsetTop ?? 0, height = v?.height ?? innerHeight;
  return {
    left: v?.offsetLeft ?? 0,
    top,
    width: v?.width ?? innerWidth,
    height: Math.min(height, innerHeight - BOTTOM_CORNERS - top),
    compact: typeof matchMedia === "function" && matchMedia(COMPACT).matches,
  };
}

interface Item extends Searchable { hit: PickHit; logo: string | null; color: string; note: string; tag?: string; desc?: string; boat?: Boat }

/** '/' search: a compact chart-paper field over coins, harbours and landmarks; ↑/↓ choose, Enter sails there. */
export function Search({ onClose }: { onClose: () => void }) {
  const searchOpen = useUISlice((s) => s.searchOpen);
  const model = useUISlice((s) => s.model);
  const [mounted, entered] = usePresence(searchOpen, 180);
  if (!mounted) return null;
  return <SearchBox shown={searchOpen} entered={entered} model={model} onClose={onClose} />;
}

function SearchBox({ shown, entered, model, onClose }: { shown: boolean; entered: boolean; model: HarbourModel | null; onClose: () => void }) {
  const store = useStore();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const items = useMemo<Item[]>(() => {
    const out: Item[] = (model?.boats ?? []).map((b) => ({
      id: b.id, symbol: b.symbol, name: b.name, supply: b.supply, hit: { kind: "boat", id: b.id }, logo: b.logo, color: b.brandColor, note: supplyFigure(b), boat: b,
      ...(isTokenizedFund(b) ? { tag: "Fund" } : {}),
    }));
    const byId = new Map((model?.boats ?? []).map((b) => [b.id, b]));
    for (const [parentId, variants] of Object.entries(model?.variantsByParent ?? {})) {
      const parent = byId.get(parentId);
      if (!parent) continue;
      for (const v of variants) {
        if (byId.has(v.id)) continue;
        out.push({
          id: `variant:${v.id}`, symbol: v.symbol, name: `${v.name} ${parent.symbol}`, supply: v.supply == null || parent.supply == null ? null : Math.min(v.supply, parent.supply * 0.5),
          hit: { kind: "boat", id: parent.id }, logo: parent.logo, color: parent.brandColor,
          tag: "Variant", desc: `tracked variant of ${parent.symbol}, excluded from fleet totals`, note: `→ ${parent.symbol}`,
        });
      }
    }
    for (const h of model?.harbours ?? []) {
      out.push({ id: `chain:${h.chain}`, symbol: h.chain, name: h.piered ? `${h.chain} harbour` : `${h.chain}, a far port`, supply: h.supplyUsd,
        hit: { kind: "harbour", id: h.chain }, logo: chainLogo(h.chain), color: "var(--fill-chain)", note: money(h.supplyUsd) });
    }
    // Admission records: hulls on the Shipyard's slips
    const live = new Set(out.map((o) => o.id));
    for (const c of yardCoins(store.ctx)) {
      if (live.has(c.id)) continue;
      out.push({ id: c.id, symbol: c.symbol, name: c.name, supply: null, hit: { kind: "yard", id: c.id }, logo: c.logo, color: "var(--fill-yard)",
        note: `Awaiting admission to the tracked fleet. · ${c.phase ? PHASE_NAME[c.phase].toLowerCase() : "shipyard"}` });
    }
    // the dead: each lies in Wreck Cove (a live hull in the dead list is already here as a boat); never outranks a
    // live coin of the same name (no supply)
    for (const w of model?.readings.wrecks ?? []) {
      if (live.has(w.id)) continue;
      const r = deadRecords().get(w.id);
      out.push({ id: w.id, symbol: w.symbol, name: w.name, supply: null, hit: { kind: "wreck", id: w.id }, logo: r?.logo ?? null, color: "var(--fill-wreck)",
        note: `wreck · † ${w.deathDate.slice(0, 4)}` });
    }
    const L = getLayout(store.ctx);
    const zoneIds = new Set(seaZones(L).map((z) => ZONE_PANEL[z.kind]).filter(Boolean));
    for (const id of PANEL_LANDMARKS) {
      if (id === "tide-board") continue;
      const isReserveZone = id === "reserve-anchorage";
      if (!L?.landmarks.some((l) => l.id === id) && !plotFor(L, id) && !zoneIds.has(id) && !(isReserveZone && L?.landmarks.some((l) => l.id === "warehouse"))) continue;
      const name = placeName(L, id);
      out.push({ id: `lm:${id}`, symbol: name, name: name.replace(/^The /, ""), supply: null,
        hit: { kind: "landmark", id }, logo: null, color: "var(--rule)", note: zoneIds.has(id) || isReserveZone ? "sea zone" : "landmark" });
    }
    for (const [id, { name }] of Object.entries(SET_PIECES)) {
      if (out.some((item) => item.id === "lm:" + id)) continue;
      out.push({ id: "lm:" + id, symbol: name, name, supply: null, hit: { kind: "landmark", id }, logo: null, color: "var(--rule)", note: "landmark" });
    }
    return out;
  }, [model, store]);
  // the empty field's curated list: the eight chain harbours round the arc (live vessels and supply), then the civic
  // marks, so a visitor can sail anywhere in one press without typing
  const destinations = useMemo<Item[]>(() => {
    const L = getLayout(store.ctx);
    const out: Item[] = portolanPorts(model).map((p) => ({
      id: `dest:${p.chain}`, symbol: shortPort(p.chain), name: `${p.chain} harbour`, supply: p.supplyUsd, hit: { kind: "harbour", id: p.chain },
      logo: chainLogo(p.chain), color: crestInk(p.chain), desc: `${p.visitors} ${p.visitors === 1 ? "vessel" : "vessels"}`, note: money(p.supplyUsd),
    }));
    for (const id of DESTINATION_PLACES) {
      if (!L || !(L.landmarks.some((l) => l.id === id) || plotFor(L, id) || seaZones(L).some((z) => ZONE_PANEL[z.kind] === id))) continue;
      out.push({ id: `dest:${id}`, symbol: placeName(L, id), name: placeName(L, id), supply: null, hit: { kind: "landmark", id }, logo: null, color: "var(--rule)",
        desc: "", note: id === "shoals" || id === "wreck-cove" ? "sea zone" : "landmark" });
    }
    for (const [id, { name }] of Object.entries(SET_PIECES)) {
      if (out.some((item) => item.id === "lm:" + id)) continue;
      out.push({ id: "lm:" + id, symbol: name, name, supply: null, hit: { kind: "landmark", id }, logo: null, color: "var(--rule)", note: "landmark" });
    }
    return out;
  }, [model, store]);
  const [viewport, setViewport] = useState(readViewport);
  const browsing = !q.trim();
  const parsed = useMemo(() => parseSearch(q), [q]);
  const filterNotes = useMemo(() => {
    if (!parsed.sources.length) return { notes: [] as string[], missing: false, stale: false };
    const notes: string[] = [];
    let missing = false, stale = false;
    for (const s of parsed.sources) {
      if (isCompactCurrent(model, s)) continue;
      const t = sourceTruth(model, s);
      const noObs = (s === "pegSummary" || s === "stress") && !hasObservations(model, s);
      if (t.state === "unavailable" || t.state === "unknown" || (t.state === "current" && noObs)) missing = true;
      else if (t.state === "stale") stale = true;
      notes.push(readingSentence(model, s));
    }
    return { notes, missing, stale };
  }, [model, parsed.sources]);
  const results = useMemo(() => {
    if (browsing) return destinations;
    const { test, text } = parsed;
    if (!test) return searchCoins(q, items, 7);
    // tokens narrow the live vessels (in supply order); any free text then ranks within them
    const vessels = items.filter((i) => i.boat && test(i.boat));
    return text ? searchCoins(text, vessels, 12) : vessels.slice(0, 12);
  }, [browsing, destinations, q, items, parsed]);
  const activeIndex = Math.max(0, Math.min(active, results.length - 1));
  useEffect(() => { if (shown) input.current?.focus(); }, [shown]);
  useEffect(() => { document.getElementById(`hb-sr-${activeIndex}`)?.scrollIntoView?.({ block: "nearest" }); }, [activeIndex, results]);
  useEffect(() => {
    const v = window.visualViewport;
    // the visual viewport (a pinch, an on-screen keyboard) bounds the card; so do the bottom corners, while they show in it
    const update = () => setViewport(readViewport());
    update(); v?.addEventListener("resize", update); v?.addEventListener("scroll", update); addEventListener("resize", update);
    return () => { v?.removeEventListener("resize", update); v?.removeEventListener("scroll", update); removeEventListener("resize", update); };
  }, []);

  const choose = (i: number) => {
    if (!shown) return;
    const r = results[i];
    if (r) store.select(r.hit);
  };
  return (
    <div className="hb-search hb-paper hb-fade" data-shown={entered && shown} inert={!shown} data-anchor={viewport.compact ? "corner" : undefined} role="dialog" aria-label="Find a coin"
      style={{ left: viewport.left + (viewport.compact ? 12 : viewport.width / 2), top: viewport.top + 12, maxWidth: viewport.width - 24, maxHeight: Math.max(0, viewport.height - 24) }}>
      <div className="hb-search-field">
        <svg width="17" height="17" viewBox="0 0 17 17" aria-hidden="true"><circle cx="7" cy="7" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M11 11l4.5 4.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
        <input
          ref={input}
          value={q}
          onChange={(e) => { setQ(e.target.value); setActive(0); }}
          placeholder={`Find a coin, a chain or a landmark…`}
          aria-label="Search coins, chains and landmarks"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls="hb-search-results"
          aria-activedescendant={results.length ? `hb-sr-${activeIndex}` : undefined}
          autoComplete="off"
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !shown) return;
            if (e.key === "ArrowDown") { e.preventDefault(); setActive(Math.max(0, Math.min(results.length - 1, activeIndex + 1))); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive(Math.max(0, Math.min(results.length - 1, activeIndex - 1))); }
            else if (e.key === "Enter") { e.preventDefault(); choose(activeIndex); }
            else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
          }}
        />
        <button type="button" className="hb-control" onClick={onClose}>Close search</button>
      </div>
      <div className="hb-sr" role="status">{browsing ? `${results.length} archipelago destinations.` : `${results.length ? `${results.length}${filterNotes.stale ? " retained" : ""} matches` : filterNotes.missing ? "Filter readings unavailable" : "No matches"}${parsed.tokens.length ? ` for ${parsed.tokens.join(", ")}` : ""}.${filterNotes.notes.length ? ` ${filterNotes.notes.join(" ")}` : ""}`}</div>
      {!browsing && filterNotes.notes.length > 0 && <div className="hb-search-hint" role="note">{filterNotes.notes.join(" ")}</div>}
      {browsing && results.length > 0 && <div className="hb-search-caption hb-sc" aria-hidden="true">Archipelago destinations</div>}
      {results.length > 0 && (
        <ul className="hb-results" id="hb-search-results" role="listbox" aria-label={browsing ? "Archipelago destinations" : "Matches"} data-browse={browsing || undefined}>
          {results.map((r, i) => (
            <li key={r.id} id={`hb-sr-${i}`} role="option" aria-selected={i === activeIndex} className="hb-result" data-kind={r.hit.kind}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(i)}>
              {r.hit.kind === "landmark" ? <span className="hb-logo hb-lm-glyph" aria-hidden="true" /> : <Logo src={r.logo} label={r.symbol} color={r.color} />}
              <b>{r.symbol}{r.tag && <> <span className="hb-pill hb-sc">{r.tag}</span></>}</b>
              <em>{r.desc ?? (r.hit.kind === "landmark" ? "" : r.name)}</em>
              <span className={r.tag === "Variant" || r.hit.kind === "landmark" || r.hit.kind === "yard" || r.hit.kind === "wreck" ? "hb-result-kind" : "hb-num"}>{r.note}</span>
            </li>
          ))}
        </ul>
      )}
      {q.trim() && results.length === 0 && !filterNotes.missing && <div className="hb-search-hint">Nothing in the harbour answers to “{q.trim()}”.</div>}
      {!q.trim() && <div className="hb-search-hint">{touchFirst() ? "A ticker, a chain or a place · tap a match to sail there" : "A ticker, a chain or a place · filters: offpeg, alert, grade:a, peg:eur, chain:sol · Enter sails there · Esc closes"}</div>}
    </div>
  );
}
