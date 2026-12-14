import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { HarbourModel } from "../model/types";
import { scarletSafe } from "../fleet/livery";
import { money } from "./format";
import { useStore, useUISlice } from "./hooks";
import { archipelagoIslands, CHAIN_COLOR, islandChainAt, placeName } from "./places";
import { getLayout, isArchipelago, type PickHit } from "./services";
import type { HarbourUIStore } from "./store";

/**
 * The eight chain islands in their true geographic arc, west → south → east → north → north-west round the civic core
 * (Polygon · Arbitrum · Base · Ethereum · Solana · BSC · Tron · Hyperliquid). Any other piered harbour follows.
 */
export const PORTOLAN_ORDER = ["Polygon", "Arbitrum", "Base", "Ethereum", "Solana", "BSC", "Tron", "Hyperliquid L1"] as const;

/** The civic set-pieces and sea zones after the divider: each a panel id and its chart name. */
export const PORTOLAN_PLACES = [
  { id: "pharos", name: "The Pharos" },
  { id: "shoals", name: "The Shoals" },
  { id: "wreck-cove", name: "Wreck Cove" },
] as const;

export interface Port { chain: string; supplyUsd: number; share: number; visitors: number }

/** The piered harbours in portolan order (only those the model carries: no invented port). */
export function portolanPorts(model: HarbourModel | null): Port[] {
  const piered = (model?.harbours ?? []).filter((h) => h.piered);
  const rank = (c: string) => { const i = (PORTOLAN_ORDER as readonly string[]).indexOf(c); return i < 0 ? 99 : i; };
  return piered.slice().sort((a, b) => rank(a.chain) - rank(b.chain) || b.supplyUsd - a.supplyUsd)
    .map((h) => ({ chain: h.chain, supplyUsd: h.supplyUsd, share: h.share, visitors: h.visitors }));
}

/** The port after (or before) `chain` round the arc, wrapping: the folio's Next Port. */
export function nextPort(model: HarbourModel | null, chain: string, dir: 1 | -1 = 1): string | null {
  const ports = portolanPorts(model);
  if (!ports.length) return null;
  const i = ports.findIndex((p) => p.chain === chain);
  const j = i < 0 ? (dir > 0 ? 0 : ports.length - 1) : (i + dir + ports.length) % ports.length;
  return ports[j].chain;
}

/** A chain's crest pigment on the chart: its house colour through the One Scarlet firewall (Tron prints red ochre). */
export const crestInk = (chain: string): string => { const c = CHAIN_COLOR[chain]; return c ? scarletSafe(c) : "var(--fill-chain)"; };

/** The short chart name a port wears on the rail ("Hyperliquid L1" → "Hyperliquid"). */
export const shortPort = (chain: string): string => chain.replace(/ L1$/, "");

/** "Ethereum harbour · $128B · 42 vessels": a port's whole name for assistive tech and titles. */
export const portLabel = (p: Port): string => `${p.chain} harbour · ${money(p.supplyUsd)} · ${p.visitors} ${p.visitors === 1 ? "vessel" : "vessels"}`;

/** v3 civic set-pieces: an island (or the arch) the panels name, with their own folio card. */
export const SET_PIECES: Record<string, { name: string; island?: string }> = {
  "stroll-garden": { name: "Stroll Garden", island: "stroll-garden" },
  "pharos-crag": { name: "Pharos Crag", island: "pharos-crag" },
  "civic-acropolis": { name: "Civic Acropolis", island: "civic-acropolis" },
  "heptastadion-arch": { name: "Heptastadion Arch" },
};

/** The ground centre of a set-piece (island centre, or the arch's mid-span), from the installed layout. */
export function setPieceCenter(store: HarbourUIStore, id: string): [number, number, number] | null {
  const L = getLayout(store.ctx);
  if (!L) return null;
  if (id === "heptastadion-arch" || id === "heptastadion") {
    const b = (L as { bridges?: Array<{ id: string; a: [number, number]; b: [number, number] }> }).bridges?.find((x) => x.id === "bridge-heptastadion");
    return b ? [(b.a[0] + b.b[0]) / 2, 0, (b.a[1] + b.b[1]) / 2] : null;
  }
  const isl = archipelagoIslands(L).find((i) => i.id === SET_PIECES[id]?.island);
  const c = (isl as { center?: [number, number] } | undefined)?.center;
  return c ? [c[0], 0, c[1]] : null;
}

/**
 * Select a place and fly there using the store's place-index harbour-facing framing and Van Wijk–Nuij swoop
 * (a cut under reduced motion).
 */
export function selectPlace(store: HarbourUIStore, hit: PickHit): void {
  store.select(hit);
}

/** Up to the whole archipelago: the store's own step when it has one (it returns nothing), else the Atlas view. */
export function toArchipelago(store: HarbourUIStore): void {
  if (typeof store.goToArchipelago === "function") store.goToArchipelago();
  else store.goToView("atlas");
}

interface Crumb { label: string; act?: (() => void) | undefined }

/** Archipelago › Island › Subject: where the camera stands (or what is open), each step but the last a way back up. */
function useCrumbs(store: HarbourUIStore): Crumb[] {
  useUISlice((s) => s.tick); // the camera wanders between ticks: a 1 Hz read is plenty for a breadcrumb
  const selected = useUISlice((s) => s.selected);
  const focusTrail = useUISlice((s) => s.focusTrail);
  const model = useUISlice((s) => s.model);
  if (!store.ctx) return []; // a store double without an engine has nowhere to stand
  if (selected && focusTrail && focusTrail.length > 1) {
    return focusTrail.map((c, i) => ({
      label: c.level === "island" ? shortPort(c.label) : c.label,
      act: i === focusTrail.length - 1 ? undefined : c.subject ? () => store.select(c.subject!) : () => toArchipelago(store),
    }));
  }
  const L = getLayout(store.ctx), rig = store.ctx.rig;
  const chains = new Set(portolanPorts(model).map((p) => p.chain));
  let chain: string | null = null, leaf: string | null = null;
  if (selected?.kind === "harbour") chain = selected.id;
  else if (selected?.kind === "boat") {
    const b = model?.boats.find((x) => x.id === selected.id);
    leaf = b?.symbol ?? null;
    const place = b ? store.whereaboutsOf?.(b.id)?.place ?? null : null;
    chain = place && chains.has(place) ? place : null;
  } else if (selected) leaf = SET_PIECES[selected.id]?.name ?? placeName(L, selected.id);
  else if (rig && (rig.atlasMix ?? 1) < 0.45) chain = islandChainAt(L, rig.target.x, rig.target.z);
  if (!chain && !leaf) return [];
  const out: Crumb[] = [{ label: "Archipelago", act: () => store.goToView("atlas") }];
  if (chain) out.push({ label: shortPort(chain), act: leaf || selected?.kind !== "harbour" ? () => selectPlace(store, { kind: "harbour", id: chain! }) : undefined });
  if (leaf) out.push({ label: leaf });
  out[out.length - 1].act = undefined;
  return out;
}

/**
 * The Archipelago Portolan Strip (bottom-left): an engraved chart rail of the eight chain islands in their geographic
 * arc, each a crest pip and a hairline tick proportional to its reported supply, then the civic marks (Pharos ·
 * Shoals · Wreck Cove). At rest a 30 px rail (`Ports · 8` and the pips); hover, focus or the toggle unrolls the names;
 * one press selects the port and glides there. Compact windows (≤ 960 px) fold it to a single `Ports · 8` button
 * whose sheet opens upward, clear of the sun and the Pharos. Over it, a quiet Focus Breadcrumb
 * (`Archipelago › Solana › USDC`). v3 only: an older harbour has no archipelago to chart.
 */
export function PortolanStrip() {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  const selected = useUISlice((s) => s.selected);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const crumbs = useCrumbs(store);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  if (!isArchipelago(store.ctx)) return null;
  const ports = portolanPorts(model);
  if (!ports.length) return null;
  const max = Math.max(...ports.map((p) => p.supplyUsd), 1);
  const go = (hit: PickHit) => { setOpen(false); selectPlace(store, hit); };
  const current = selected?.kind === "harbour" ? selected.id : null;
  return (
    <nav ref={root} className="hb-portolan" aria-label="Archipelago ports" data-open={open}
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); toggle.current?.focus({ preventScroll: true }); } }}>
      {crumbs.length > 0 && <ol className="hb-crumbs" aria-label="Where you are">
        {crumbs.map((c, i) => <li key={i}>{c.act
          ? <button type="button" onClick={c.act}>{c.label}</button>
          : <span aria-current="location">{c.label}</span>}</li>)}
      </ol>}
      <div className="hb-portolan-rail hb-paper">
        <button ref={toggle} type="button" className="hb-portolan-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}>
          <span className="hb-sc">Ports</span><span className="hb-num"> · {ports.length}</span>
          <svg viewBox="0 0 8 16" width="8" height="16" aria-hidden="true"><path d="M2.5 5L5.5 8l-3 3" /></svg>
        </button>
        <ol className="hb-portolan-ports" id={listId}>
          {ports.map((p) => (
            <li key={p.chain}>
              <button type="button" className="hb-port" aria-label={portLabel(p)} title={portLabel(p)} aria-current={current === p.chain ? "location" : undefined}
                onClick={() => go({ kind: "harbour", id: p.chain })}
                style={{ "--crest": crestInk(p.chain), "--k": Math.sqrt(p.supplyUsd / max).toFixed(3) } as CSSProperties}>
                <i className="hb-port-pip" aria-hidden="true" /><span className="hb-port-name">{shortPort(p.chain)}</span><i className="hb-port-tick" aria-hidden="true" />
              </button>
            </li>
          ))}
          <li className="hb-port-rule" aria-hidden="true" />
          {PORTOLAN_PLACES.map((p) => (
            <li key={p.id}>
              <button type="button" className="hb-port hb-port-place" aria-label={p.name} title={p.name} data-place={p.id}
                aria-current={selected?.kind === "landmark" && selected.id === p.id ? "location" : undefined}
                onClick={() => go({ kind: "landmark", id: p.id })}>
                <i className="hb-port-pip" aria-hidden="true" /><span className="hb-port-name">{p.name.replace(/^The /, "")}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </nav>
  );
}
