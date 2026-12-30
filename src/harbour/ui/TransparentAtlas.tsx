import { useState } from "react";
import type { Boat } from "../model/types";
import { money, share } from "./format";

export type AtlasLayer = "holdings" | "ports" | "dwell";
export const ATLAS_LAYERS: ReadonlyArray<[AtlasLayer, string, string]> = [
  ["holdings", "1 · Raw chain holdings", "Reported supply by chain (the stablecoins reading), as a share of this coin’s chain-attributed supply."],
  ["ports", "2 · Qualifying port allocations", "Chains large enough to keep a pier become ports of call; smaller holdings fold into the Far Ports. Weights renormalised after the fold."],
  ["dwell", "3 · Simulated harbour dwell & berth", "Rounded port weights give each stop a share of simulated docked time. Sailing order is the simulator’s; it is not a bridge transfer."],
];

export interface AtlasRow { label: string; holdings: number | null; holdingsUsd: number | null; ports: number | null; dwell: number | null }

/** One registered row per place, so the three tracing sheets line up: chain → port of call → dwell share. */
export function atlasRows(b: Boat): AtlasRow[] {
  const rows = new Map<string, AtlasRow>();
  const row = (label: string) => rows.get(label) ?? rows.set(label, { label, holdings: null, holdingsUsd: null, ports: null, dwell: null }).get(label)!;
  for (const c of b.chainShares) { const r = row(c.chain); r.holdings = c.share; r.holdingsUsd = c.usd; }
  for (const s of b.circuit) { const r = row(s.chain ?? "Far Ports"); r.ports = (r.ports ?? 0) + s.rawShare; r.dwell = (r.dwell ?? 0) + s.share; }
  return [...rows.values()].sort((a, z) => (z.holdings ?? 0) - (a.holdings ?? 0) || (z.ports ?? 0) - (a.ports ?? 0));
}

const INK: Record<AtlasLayer, string> = { holdings: "var(--ink-2, #45505b)", ports: "var(--brass-ink, #7a5a2e)", dwell: "#1d3b5c" };

/** The Transparent Atlas (lazy): three toggleable, registered tracing-paper sheets for one coin, with a table twin. */
export default function TransparentAtlas({ b }: { b: Boat }) {
  const [shown, setShown] = useState<Record<AtlasLayer, boolean>>({ holdings: true, ports: true, dwell: true });
  const all = atlasRows(b);
  const required = new Set(all.filter((row) => row.ports != null || row.dwell != null));
  for (const row of all) {
    if (required.size >= 10) break;
    required.add(row);
  }
  const rows = all.filter((row) => required.has(row));
  if (!rows.length) return <p className="hb-empty">No chain holdings reported: there is nothing to project.</p>;
  const rowH = 18, w = 300, x0 = 92, barW = w - x0 - 8, h = rows.length * rowH + 8;
  const offsets: Record<AtlasLayer, number> = { holdings: 2, ports: 7, dwell: 12 };
  return <div>
    <fieldset style={{ border: 0, padding: 0, margin: "4px 0" }}>
      <legend className="hb-sc hb-caption">Tracing sheets</legend>
      {ATLAS_LAYERS.map(([id, label, note]) => <label key={id} style={{ display: "block" }}>
        <input type="checkbox" checked={shown[id]} onChange={(e) => setShown({ ...shown, [id]: e.currentTarget.checked })} aria-describedby={`hb-atlas-${id}`} /> {label}
        <span id={`hb-atlas-${id}`} className="hb-caption" style={{ display: "block", marginLeft: 22 }}>{note}</span>
      </label>)}
    </fieldset>
    <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Transparent atlas of ${b.symbol}: ${ATLAS_LAYERS.filter(([id]) => shown[id]).map(([, l]) => l).join(", ") || "no sheets shown"}. The table below carries every figure.`} style={{ width: "100%" }}>
      {/* registration marks shared by the three sheets */}
      <path d={`M${x0 - 4} 2h-4v4M${w - 4} 2h4v4M${x0 - 4} ${h - 2}h-4v-4M${w - 4} ${h - 2}h4v-4`} stroke="currentColor" fill="none" strokeWidth={0.6} />
      {rows.map((r, i) => <g key={r.label} transform={`translate(0 ${4 + i * rowH})`}>
        <text x={x0 - 6} y={11} textAnchor="end" fontSize="9" fill="currentColor">{r.label}</text>
        {(["holdings", "ports", "dwell"] as const).map((id) => shown[id] && r[id] != null && <rect key={id} x={x0} y={offsets[id]} height={4} width={Math.max(0.5, Math.min(1, r[id]!) * barW)} fill={INK[id]} fillOpacity={0.55} />)}
      </g>)}
    </svg>
    {rows.length < all.length && <p className="hb-caption">Showing {rows.length} of {all.length} places above. Every figure appears in the table below.</p>}
    <table className="hb-table">
      <caption>The atlas as a table: each place across the three sheets.</caption>
      <thead><tr><th scope="col"><span className="hb-sc">Place</span></th><th scope="col" className="r"><span className="hb-sc">Holdings</span></th><th scope="col" className="r"><span className="hb-sc">Port weight</span></th><th scope="col" className="r"><span className="hb-sc">Dwell</span></th></tr></thead>
      <tbody>{all.map((r) => <tr key={r.label}><th scope="row">{r.label}</th>
        <td className="r">{r.holdings == null ? <em>—</em> : <>{share(r.holdings)} <em>{money(r.holdingsUsd)}</em></>}</td>
        <td className="r">{r.ports == null ? <em>folded</em> : share(r.ports)}</td>
        <td className="r">{r.dwell == null ? <em>no stop</em> : `≈${share(r.dwell)}`}</td></tr>)}</tbody>
    </table>
  </div>;
}
