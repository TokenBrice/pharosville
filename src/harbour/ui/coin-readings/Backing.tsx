import { useId } from "react";
import type { PanelPayload } from "@shared/types/pharosville-panels";
import { share } from "../format";

const TIERS = ["very-low", "low", "medium", "high", "very-high"] as const;
/** Woodblock hatching per tier, denser with risk, so the column never relies on colour: open, sparse, close, cross, solid. */
const HATCH = ["", "M0 6L6 0", "M0 3L3 0M0 6L6 0M3 6L6 3", "M0 3L3 0M0 6L6 0M3 6L6 3M0 3L3 6M0 0L6 6M3 0L6 3", ""];

/** A ≤ 32 px proportional column on a 0–100% scale (or explicitly normalized if reported shares exceed 100%); dashed when estimated. */
function TierColumn({ reserves, estimated }: { reserves: PanelPayload<"stablecoinReserves">["reserves"]; estimated: boolean }) {
  const uid = useId();
  const totals = TIERS.map((t) => reserves.filter((r) => r.risk === t).reduce((sum, r) => sum + Math.max(0, r.pct), 0));
  const sum = totals.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return null;
  const over = sum > 100 + 1e-6;
  const denom = over ? sum : 100;
  const remainder = over ? 0 : Math.max(0, 100 - sum);
  // each tier's head: the foot (72) less every tier at and below it
  const top = totals.map((_, i) => 72 - totals.slice(0, i + 1).reduce((a, b) => a + b, 0) / denom * 70);
  const parts = TIERS.flatMap((t, i) => totals[i] ? [`${t.replace("-", " ")} ${share(totals[i] / 100)}`] : []);
  if (remainder > 0.01) parts.push(`unreported ${share(remainder / 100)}`);
  const basis = over ? `, scaled to ${share(sum / 100)} reported total` : "";
  return <svg width="28" height="74" viewBox="0 0 28 74" style={{ float: "right", margin: "0 0 6px 10px" }} role="img" aria-label={`Reserve risk tiers${estimated ? ", estimated" : ""}${basis}: ${parts.join(", ")}. Denser hatching is higher risk.`}>
    <defs>{HATCH.map((d, i) => d && <pattern key={i} id={`${uid}${i}`} width="6" height="6" patternUnits="userSpaceOnUse"><path d={d} stroke="currentColor" strokeWidth="0.7" /></pattern>)}</defs>
    {TIERS.map((t, i) => {
      if (!totals[i]) return null;
      return <rect key={t} x="2" y={top[i]} width="24" height={totals[i] / denom * 70} fill={i === 4 ? "currentColor" : HATCH[i] ? `url(#${uid}${i})` : "none"} stroke="currentColor" strokeWidth="0.5"><title>{`${t.replace("-", " ")} risk: ${share(totals[i] / 100)}`}</title></rect>;
    })}
    {remainder > 0.01 && <rect x="2" y="2" width="24" height={remainder / 100 * 70} fill="none" stroke="currentColor" strokeWidth="0.5" strokeDasharray="1.5 1.5"><title>{`Unreported remainder: ${share(remainder / 100)}`}</title></rect>}
    <rect x="1" y="1" width="26" height="72" fill="none" stroke="currentColor" strokeWidth="0.8" strokeDasharray={estimated ? "3 2" : undefined} />
  </svg>;
}

const MODES = { live: "Live", "live-stale": "Live, stale", "curated-fallback": "Curated fallback", "template-fallback": "Template fallback", unavailable: "Unavailable" };
const words = (value: string) => value.replaceAll("-", " ");

export function Backing({ data, unverified }: { data: PanelPayload<"stablecoinReserves">; unverified: boolean }) {
  const estimated = data.estimated || data.mode === "curated-fallback" || data.mode === "template-fallback";
  const sum = data.reserves.reduce((total, slice) => total + slice.pct, 0);
  const links = [...new Set([data.displayUrl, ...(data.evidenceUrls ?? [])].filter((url): url is string => !!url))];
  return <>
    {estimated && <p className="hb-caption">Estimated reserve composition</p>}
    <dl className="hb-dl">
      <dt>Presentation mode</dt><dd>{MODES[data.mode]}</dd>
      <dt>Evidence class</dt><dd>{data.provenance ? words(data.provenance.evidenceClass) : "Not supplied."}</dd>
      <dt>Source model</dt><dd>{data.provenance ? words(data.provenance.sourceModel) : "Not supplied."}</dd>
    </dl>
    {(unverified || data.provenance?.freshnessMode !== "verified" || estimated) && <p className="hb-caption">Freshness unverified</p>}
    {data.mode !== "unavailable" && data.reserves.length ? <>
      <TierColumn reserves={data.reserves} estimated={estimated} />
      <table className="hb-table">
        <caption>Reserves · {estimated ? "Estimated reserve composition" : "Reported reserve composition"}</caption>
        <thead><tr><th scope="col"><span className="hb-sc">Name</span></th><th scope="col" className="r"><span className="hb-sc">Share</span></th><th scope="col"><span className="hb-sc">Risk</span></th></tr></thead>
        <tbody>{data.reserves.map((slice, index) => <tr key={index}><th scope="row">{slice.name}</th><td className="r">{share(slice.pct / 100)}</td><td className="hb-wrap">{words(slice.risk)}</td></tr>)}</tbody>
      </table>
      {Math.abs(sum - 100) > 0.000001 && <p className="hb-caption">Reported shares total {share(sum / 100) === "100%" ? Number(sum.toFixed(6)) + "%" : share(sum / 100)}; they do not reconcile to 100%.</p>}
    </> : <p className="hb-empty">No reserve slices are available.</p>}
    {!!links.length && <ul className="hb-caption" aria-label="Reserves evidence sources">{links.map((url) => <li key={url}>
      <a className="hb-out" href={url} target="_blank" rel="noopener noreferrer">{new URL(url).hostname}{" "}<span aria-hidden="true">↗</span><span className="hb-sr"> (source, opens in a new tab)</span></a>
    </li>)}</ul>}
    <p className="hb-caption">Reserve composition is not proof of solvency.</p>
  </>;
}
