import type { PanelPayload } from "@shared/types/pharosville-panels";
import { money, share } from "../format";

const EVIDENCE = { unobserved: "Unobserved", measured: "Measured", partial_measured: "Partially measured", observed_unmeasured: "Observed, unmeasured" };

/** Cent-aware display for effective TVL per $100 so sub-dollar observations never round to $0. */
function per100Display(v: number): string {
  if (!(v > 0)) return "$0";
  if (v < 0.01) return "<$0.01";
  if (v < 100) {
    const fixed = v.toFixed(2);
    return v >= 1 && fixed.endsWith(".00") ? `$${fixed.slice(0, -3)}` : `$${fixed}`;
  }
  return money(v);
}

/** Position along the 0..1 ruler: $0 at 0, sub-cent in (0, 0.16), logarithmic 1¢..$100 across [0.16, 1]. */
function per100Pos(v: number): number {
  if (!(v > 0)) return 0;
  if (v < 0.01) return 0.08;
  return 0.16 + Math.min(1, (Math.log10(v) + 2) / 4) * 0.84;
}

/** One engraved ruler: graduations, a hairline to the mark, and the mark itself. `at` is 0..1 along the rule. */
function Ruler({ at, ticks, label }: { at: number; ticks: Array<[number, string]>; label: string }) {
  const x = 6 + Math.max(0, Math.min(1, at)) * 288;
  return <svg viewBox="0 0 300 24" style={{ display: "block", width: "100%" }} role="img" aria-label={label}>
    <path d="M6 12H294" stroke="currentColor" strokeWidth="0.6" />
    {ticks.map(([t, text]) => <g key={text}><path d={`M${6 + t * 288} 9V15`} stroke="currentColor" strokeWidth="0.5" /><text x={6 + t * 288} y="23" fontSize="6.5" textAnchor="middle" fill="currentColor">{text}</text></g>)}
    <path d={`M6 12H${x}`} stroke="currentColor" strokeWidth="2.5" />
    <path d={`M${x} 3V15M${x - 3} 3H${x + 3}`} stroke="currentColor" strokeWidth="1" />
  </svg>;
}

export function Liquidity({ data, id, supply = null }: { data: PanelPayload<"dexLiquidity">; id: string; supply?: number | null }) {
  const row = data[id];
  if (!row) return null;
  // ratios only from measured evidence against a complete reported supply; otherwise nothing is drawn
  const measured = row.hasMeasuredLiquidityEvidence && supply != null && supply > 0;
  const per100 = measured ? row.effectiveTvlUsd / supply * 100 : null;
  const effective = measured && row.totalTvlUsd > 0 ? row.effectiveTvlUsd / row.totalTvlUsd : null;
  const per100Range = per100 == null ? "" : per100 === 0 ? " (measured zero)"
    : per100 < 0.01 ? " (below 1 cent)" : per100 > 100 ? " (above $100 cap)" : "";
  return <>
    {!row.hasMeasuredLiquidityEvidence && <p className="hb-empty">No measured liquidity evidence</p>}
    <dl className="hb-dl">
      <dt>Observed TVL (USD)</dt><dd>{money(row.totalTvlUsd)}</dd>
      <dt>Effective TVL (USD)</dt><dd>{money(row.effectiveTvlUsd)}</dd>
      {per100 != null && <><dt>Effective TVL per $100 of supply</dt><dd>{per100Display(per100)}</dd></>}
      {effective != null && <><dt>Effective share of observed TVL</dt><dd>{share(effective)}</dd></>}
      <dt>Liquidity score</dt><dd>{row.liquidityScore == null ? "Not scored." : `${row.liquidityScore} / 100`}</dd>
      <dt>Coverage class</dt><dd>{row.coverageClass ?? "Not supplied."}</dd>
      <dt>Coverage confidence</dt><dd>{Number((row.coverageConfidence * 100).toFixed(2))}%</dd>
      <dt>Evidence class</dt><dd>{EVIDENCE[row.liquidityEvidenceClass]}</dd>
    </dl>
    {per100 != null && <Ruler at={per100Pos(per100)} ticks={[[0, "$0"], [0.16, "1¢"], [0.37, "10¢"], [0.58, "$1"], [0.79, "$10"], [1, "$100+"]]} label={`Effective TVL per $100 of circulating supply: ${per100Display(per100)}${per100Range}, on a scale with $0 separated from a logarithmic rule from 1 cent to $100+.`} />}
    {effective != null && <Ruler at={effective} ticks={[[0, "0%"], [0.5, "50%"], [1, "100%"]]} label={`Effective share of observed TVL: ${share(effective)}.`} />}
    <p className="hb-caption">TVL is not executable exit depth.</p>
    <p className="hb-caption">Methodology: {row.methodologyVersion}</p>
  </>;
}
