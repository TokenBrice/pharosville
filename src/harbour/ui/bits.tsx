/** Small shared pieces: logo medallion, chart glyphs (sparkline, tide bars, chain split), freshness. */
import { useState, type CSSProperties, type ReactNode } from "react";
import { CHAIN_COLOR } from "./places";
import type { Boat, DewsBand, EndpointKey, Freshness, HarbourModel } from "../model/types";
import { age, money, share } from "./format";
import { runtimeLogoPath } from "../../lib/logos";
import { allocationLine } from "./facts";
export { Sparkline, TideBars, FlowBars } from "./charts";
import { readingSentence, sourceTruth, useReadingNow } from "./source-state";
import { truthCopy } from "./truth-copy";

export function truthState(m: HarbourModel | null): { state: Freshness; word: string; detail: string } {
  const supply = sourceTruth(m, "stablecoins");
  const lagging = m ? Object.entries(m.truth).filter(([k, t]) => k !== "stablecoins" && t.state !== "current").length : 6;
  const others = lagging === 0 ? "" : ` ${lagging} other ${lagging === 1 ? "reading is" : "readings are"} stale or unavailable.`;
  // The corner keeps a compact word; the full sentences (shared formatter) stay in `detail` for assistive tech and hover.
  const word = supply.state === "current" ? (lagging === 0 ? "live" : `live · ${lagging} not current`)
    : supply.state === "stale" ? (supply.ageSec != null ? `stale · ${age(supply.ageSec)} old` : "stale")
    : supply.state === "unknown" ? "unverified"
    : m?.hasFleet ? "unavailable" : "awaiting data";
  return { state: supply.state, word, detail: `${readingSentence(m, "stablecoins")}${others}` };
}

export function Logo({ src, label, color, size }: { src: string | null; label: string; color: string; size?: number }) {
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const style = size ? { width: size, height: size } : undefined;
  return (
    <span className="hb-logo" style={style} aria-hidden="true">
      {src && src !== brokenSrc ? <img src={runtimeLogoPath(src)} alt="" onError={() => setBrokenSrc(src)} /> : <span style={{ background: color }}>{label.slice(0, 2)}</span>}
    </span>
  );
}

/** The chain crests shipped in public/chains (bits.test.tsx checks the list against the folder). */
export const CHAIN_LOGOS: ReadonlySet<string> = new Set(["aptos", "arbitrum", "avalanche", "base", "bsc", "ethereum", "hyperliquid-l1", "polygon", "solana", "ton", "tron"]);
/** A chain's crest path, or null when no crest ships (no request, so no 404): the Crest falls back to initials. */
export function chainLogo(chain: string): string | null {
  const slug = chain.toLowerCase().replace(/\s+/g, "-");
  return CHAIN_LOGOS.has(slug) ? "/chains/" + slug + ".svg" : null;
}

/** Validated categorical inks on chart paper (dataviz validator: CVD ≥ 11, contrast ≥ 3:1), per palette: harbour-ui.css --c1…--c5. */
export const CHAIN_INKS = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)"];
export const OTHER_INK = "var(--c-other)";

export const DEWS_INK: Record<DewsBand, string> = { CALM: "#3f8a5e", WATCH: "#b0912e", ALERT: "#c0702a", WARNING: "#b5382b", DANGER: "#7e1f2a" };
export const PSI_INK: Record<string, string> = { BEDROCK: "#3f8a5e", STEADY: "#6f9a4a", TREMOR: "#b0912e", FRACTURE: "#c0702a", CRISIS: "#b5382b", MELTDOWN: "#7e1f2a" };

/** A chain segment this wide (share of the ribbon) or wider is a press target of its own (WCAG 2.5.8: ≥ 24 px). */
const SEGMENT_TARGET = 0.08;

/**
 * Supply by chain: a proportional ribbon and its legend. With `onChain`, every piered chain in the legend (and each
 * segment wide enough to be a fair target) is a button that sails to that chain's island.
 */
export function ChainSplit({ boat, onChain }: { boat: Boat; onChain?: ((chain: string) => void) | undefined }) {
  const top = boat.chainShares.slice(0, 5);
  const rest = boat.chainShares.slice(5);
  const restShare = rest.reduce((s, c) => s + c.share, 0);
  const restUsd = rest.reduce((s, c) => s + c.usd, 0);
  const rows = [...top.map((c, i) => ({ ...c, ink: CHAIN_INKS[i] })), ...(restShare > 0 ? [{ chain: `${rest.length} other ${rest.length === 1 ? "chain" : "chains"}`, share: restShare, usd: restUsd, ink: OTHER_INK }] : [])];
  if (!rows.length) return <><p className="hb-empty">No chain breakdown reported.</p><p className="hb-caption">{allocationLine([boat])}</p></>;
  const port = (chain: string) => !!onChain && !!CHAIN_COLOR[chain];
  const said = rows.map((r) => `${r.chain} ${share(r.share)}`).join(", ");
  return (
    <>
      <div className="hb-split" role={onChain ? "group" : "img"} aria-label={onChain ? `Supply by chain: ${said}` : said} data-ports={onChain ? "true" : undefined}>
        {rows.map((r) => port(r.chain) && r.share >= SEGMENT_TARGET
          ? <button type="button" key={r.chain} aria-label={`${r.chain} ${share(r.share)}: sail to ${r.chain} harbour`} title={`${r.chain} · ${share(r.share)} · ${money(r.usd)}`}
            style={{ flexGrow: Math.max(r.share, 0.004), "--ink": r.ink } as CSSProperties} onClick={() => onChain!(r.chain)} />
          : <span key={r.chain} title={`${r.chain} · ${share(r.share)} · ${money(r.usd)}`} style={{ flexGrow: Math.max(r.share, 0.004), background: r.ink }} />)}
      </div>
      <ul className="hb-split-legend">
        {rows.map((r) => (
          <li key={r.chain}><i style={{ background: r.ink }} />{port(r.chain)
            ? <button type="button" className="hb-textbtn" onClick={() => onChain!(r.chain)}>{r.chain}</button>
            : <span>{r.chain}</span>}<span className="hb-num">{money(r.usd)}</span><span className="hb-num hb-pct">{share(r.share)}</span></li>
        ))}
      </ul>
      <p className="hb-caption">Percentages are shares of reported chain-attributed holdings.</p>
      <p className="hb-caption">{allocationLine([boat])}</p>
    </>
  );
}

/**
 * The Harbour Fleet Composition Strip: a chain's largest reported holders as one proportional ribbon (the validated
 * categorical inks, the rest in the quiet other ink), each named holder one press from her vessel.
 */
export function FleetStrip({ rows, total, onBoat }: { rows: Array<{ id: string; symbol: string; usd: number }>; total: number; onBoat: (id: string) => void }) {
  if (!rows.length || !(total > 0)) return null;
  const top = rows.slice(0, 5), restUsd = Math.max(0, total - top.reduce((s, r) => s + r.usd, 0));
  return (
    <>
      <div className="hb-split hb-fleet-strip" role="img" aria-label={`Fleet composition: ${top.map((r) => `${r.symbol} ${share(r.usd / total)}`).join(", ")}${restUsd > 0 ? `, others ${share(restUsd / total)}` : ""}`}>
        {top.map((r, i) => <span key={r.id} title={`${r.symbol} · ${share(r.usd / total)} · ${money(r.usd)}`} style={{ flexGrow: Math.max(r.usd / total, 0.004), background: CHAIN_INKS[i] }} />)}
        {restUsd > 0 && <span title={`Others · ${share(restUsd / total)}`} style={{ flexGrow: restUsd / total, background: OTHER_INK }} />}
      </div>
      <ul className="hb-split-legend">
        {top.map((r, i) => (
          <li key={r.id}><i style={{ background: CHAIN_INKS[i] }} /><button type="button" className="hb-textbtn" onClick={() => onBoat(r.id)}>{r.symbol}</button>
            <span className="hb-num">{money(r.usd)}</span><span className="hb-num hb-pct">{share(r.usd / total)}</span></li>
        ))}
      </ul>
    </>
  );
}

/** A chain's crest on its house colour (many crests are white on transparent). */
export function Crest({ chain, color, size = 52 }: { chain: string; color: string; size?: number }) {
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const src = chainLogo(chain);
  return (
    <span className="hb-crest" style={{ width: size, height: size, background: color }} aria-hidden="true">
      {src && src !== brokenSrc ? <img src={src} alt="" onError={() => setBrokenSrc(src)} /> : <span>{chain.slice(0, 2)}</span>}
    </span>
  );
}

/** UI AD N2: a reading's UTC timestamp never breaks at its hyphens or space; the sentence's text is unchanged. */
const STAMP = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC)/;
export function stamped(text: string): ReactNode {
  const parts = text.split(STAMP);
  return parts.length === 1 ? text : parts.map((part, i) => (i % 2 ? <span key={i} className="hb-stamp">{part}</span> : part));
}

export function Freshness({ model, source }: { model: HarbourModel | null; source: EndpointKey }) {
  const now = useReadingNow();
  const truth = sourceTruth(model, source);
  const stamp = truth.sourceUpdatedAtMs;
  const dated = stamp != null && Number.isFinite(stamp) && stamp >= 0;
  const elapsed = dated ? Math.max(0, (now - stamp) / 1000) : null;
  return (
    <>
      {(truth.state === "unknown" || (truth.state !== "unavailable" && !dated)) && <p className="hb-caption">{truthCopy({ kind: "retained-heading" })}</p>}
      <div className="hb-foot">
        <span className="hb-dot" data-state={truth.state} aria-hidden="true" />
        <span>{stamped(readingSentence(model, source))}</span>
        {elapsed != null && <span>{elapsed < 90 ? "Observed just now." : `Observed ${age(elapsed)} ago.`}</span>}
      </div>
    </>
  );
}
