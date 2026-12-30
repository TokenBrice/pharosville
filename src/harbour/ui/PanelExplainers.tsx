import { optionalLazy } from "./OptionalLazy";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import type { DewsBand, HarbourModel, PsiComponentsReading } from "../model/types";
import { useStore, useUISlice } from "./hooks";
import { age, bps, MINUS, money, share, titleCase } from "./format";

const TemporalScroll = optionalLazy(() => import("./TemporalScroll"));
const OneRevolution = optionalLazy(() => import("./OneRevolution"));

/** Matching pigment dots for the Prism of the Pharos rays (mirrors beam/prism.ts PRISM_COLORS, without importing three). */
const PRISM_SWATCH: Readonly<Record<keyof PsiComponentsReading, string>> = {
  severity: "#3f5f7a", breadth: "#4f9a80", stressBreadth: "#5d6294", trend: "#b8963f",
};
const hasPrismRays = (c: PsiComponentsReading | null | undefined): boolean =>
  c != null && [c.severity, c.breadth, c.stressBreadth, c.trend].some((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) > 1e-4);

/**
 * P3-A pv5 explainers (a lazy chunk, so the record's own chunk keeps its budget): chain health factors, the PSI's
 * components and largest contributors with the Prism and archive tools, a WATCH-and-worse coin's DEWS sub-signals,
 * a coin's pressure shift, and the Customs House's flight-to-quality pennant. Each prints only what its source sent
 * and, for live readings, only while that source is current: nothing missing is ever drawn calm or zero.
 */
export type ExplainKind = "chain" | "pharos" | "dews" | "flow" | "customs";

/** The pennant's pigments: Prussian blue cloth, amber hoist. Never One Scarlet (tested). */
export const PENNANT = { cloth: "#2b4a63", hoist: "#c08a2e" } as const;
const DETAIL_BANDS: readonly DewsBand[] = ["WATCH", "ALERT", "WARNING", "DANGER"];
const signed = (v: number, d = 2) => `${v < 0 ? MINUS : "+"}${Math.abs(v).toFixed(d)}`;
const words = (k: string) => titleCase(k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " "));
const current = (m: HarbourModel | null, k: "stability" | "chains" | "stress" | "mintBurn") => m?.truth[k].state === "current";

function Sec({ title, children }: { title: string; children: ReactNode }) {
  return <section className="hb-sec"><h3 className="hb-sec-h hb-sc">{title}</h3>{children}</section>;
}

/** Bars on one shared scale (`max`), each row's value printed beside it. */
function Bars({ rows, max, label }: { rows: Array<{ key: string; label: ReactNode; v: number | null; text: string; ink?: string }>; max: number; label: string }) {
  return <ul className="hb-pts" aria-label={label}>{rows.map((r) => <li key={r.key}>
    <span className="hb-pts-label">{r.label}</span>
    <span className="hb-pts-bar" aria-hidden="true">{r.v != null && <i style={{ width: `${Math.min(100, (Math.abs(r.v) / max) * 100).toFixed(1)}%`, ...(r.ink ? { background: r.ink } : {}) }} data-sign={r.ink ? undefined : r.v < 0 ? "down" : "up"} />}</span>
    <span className="hb-num hb-pts-v">{r.text}</span>
  </li>)}</ul>;
}

/** The score is 100 less what each component costs (the trend can add points back), on one shared scale. */
export function PsiComponents({ c, score }: { c: PsiComponentsReading; score: number }) {
  const all = ([
    ["severity", "Severity", "how far off peg stressed coins trade", c.severity == null ? null : -c.severity],
    ["breadth", "Breadth", "how much supply is off peg", c.breadth == null ? null : -c.breadth],
    ["stressBreadth", "Stress breadth", "supply under early warning", c.stressBreadth == null ? null : -c.stressBreadth],
    ["trend", "Trend", "the drift of recent days", c.trend],
  ] as const).map(([key, label, hint, pts]) => ({
    key,
    label: <><i aria-hidden="true" style={{ display: "inline-block", width: 7, height: 7, borderRadius: "50%", background: PRISM_SWATCH[key], marginRight: 5, verticalAlign: "middle" }} />{label}<em>{hint}</em></>,
    v: pts, text: pts == null ? "Not recorded" : Math.abs(pts) < 0.005 ? "0.00" : signed(pts), pts,
  }));
  const present = all.filter((r): r is typeof r & { pts: number } => r.pts != null);
  const sum = present.reduce((acc, r) => acc + r.pts, 0);
  const fullSum = 100 + sum;
  const reconciles = present.length === all.length && Math.abs(fullSum - score) < 0.25;
  const equation = reconciles
    ? `100 ${present.map((r) => `${r.pts < 0 ? MINUS : "+"} ${Math.abs(r.pts).toFixed(2)}`).join(" ")} = ${score.toFixed(1)}.`
    : `Reported PSI ${score.toFixed(1)}${present.length === all.length ? ` (components sum to ${fullSum.toFixed(2)})` : " (incomplete component breakdown)"}.`;
  return <Sec title="Points off 100">
    <Bars rows={all} max={Math.max(5, ...present.map((r) => Math.abs(r.pts)))} label="The PSI's components, points moved" />
    <p className="hb-caption">{equation} Pigment dots match the Prism rays; red bars cost points, green adds them back.</p>
  </Sec>;
}

function Pharos({ model }: { model: HarbourModel | null }) {
  const store = useStore();
  const prismOff = useUISlice((s) => s.prismOff === true);
  const [tool, setTool] = useState<"roll" | "revolution" | null>(null);
  const p = model?.readings.psi;
  const days = model?.readings.psiArchive ?? [];
  const truth = model?.truth.stability;
  const livePsi = current(model, "stability");
  const prismReady = livePsi && p?.lit === true && hasPrismRays(p.components);
  const freshness = truth ? `${truth.state}${truth.ageSec != null ? `, ${age(truth.ageSec)} old` : ""}` : "unavailable";
  const tideText = store.ctx?.services.get("lighthouse")?.tideStoneText?.();
  return <>
    {livePsi && p?.score != null && p.components && <PsiComponents c={p.components} score={p.score} />}
    {!livePsi && p?.score != null && <p className="hb-caption">Live PSI components and contributors are withheld while stability readings are {truth?.state ?? "unavailable"}.</p>}
    {tideText && <p className="hb-caption">{tideText}</p>}
    {livePsi && p?.score != null && !!p.contributors?.length && <Sec title="Largest contributors">
      <ul className="hb-list">{p.contributors.map((c) => <li key={c.id}><button type="button" className="hb-row" onClick={() => store.select({ kind: "boat", id: c.id })}>
        <span><b>{c.symbol}</b> <em>{[c.bps != null ? bps(c.bps) : null, c.ageDays != null ? `${c.ageDays.toFixed(c.ageDays < 10 ? 1 : 0)} d off peg` : null, c.mcapUsd != null ? money(c.mcapUsd) : null].filter(Boolean).join(" · ") || "details not reported"}</em></span>
        <span className="hb-num">{c.factor != null ? `×${c.factor.toFixed(2)}` : "—"}</span></button></li>)}</ul>
      <p className="hb-caption">The coins weighing most on the score in this reading: deviation, days off peg, size and weight factor.</p>
    </Sec>}
    <Sec title="Instruments of the archive">
      <div role="group" aria-label="The Pharos's instruments" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="hb-control" aria-pressed={prismReady && !prismOff} disabled={!prismReady} onClick={() => store.set({ prismOff: !prismOff })}>Prism of the Pharos</button>
        <button type="button" className="hb-control" onClick={() => setTool("roll")}>30-Day Emakimono Sounding Roll</button>
        <button type="button" className="hb-control" onClick={() => setTool("revolution")}>One Revolution of the Middle Sea</button>
      </div>
      <p className="hb-caption">{prismReady ? (prismOff ? "The Prism is lowered." : "The Prism splits the beam into up to four rays for reported non-zero components (severity, breadth, stress breadth and trend), each as long as the points it moves.")
        : "The Prism stands only over a current, lit PSI with at least one reported non-zero component."} The roll and the panorama print recorded days: archive, never the live reading.</p>
    </Sec>
    {tool && <Suspense fallback={<p className="hb-caption">Unrolling the archive…</p>}>
      {tool === "roll" ? <TemporalScroll days={days} onClose={() => setTool(null)} /> : <OneRevolution days={days} freshness={freshness} onClose={() => setTool(null)} />}
    </Suspense>}
  </>;
}

const FACTORS = [["concentration", "Concentration"], ["quality", "Quality"], ["pegStability", "Peg stability"], ["backingDiversity", "Backing diversity"], ["chainEnvironment", "Chain environment"]] as const;

const PORT_SLUGS: Record<string, string> = {
  tron: "tron", solana: "solana", base: "base", arbitrum: "arbitrum", bsc: "bsc", polygon: "polygon", "hyperliquid l1": "hyperliquid", hyperliquid: "hyperliquid",
};

function Chain({ model, id }: { model: HarbourModel | null; id: string }) {
  const store = useStore();
  const [, setMonoRev] = useState(0);
  useEffect(() => store.ctx?.services.get("monuments")?.subscribe(() => setMonoRev((n) => n + 1)), [store]);
  const h = model?.harbours.find((x) => x.chain === id);
  const slug = PORT_SLUGS[id.toLowerCase()];
  const monoText = slug ? store.ctx?.services.get("monuments")?.readout(slug) : null;
  const hasExplainer = !!h && (!!h.healthBand || !!h.healthFactors || !!h.dominantStablecoin);
  if (!hasExplainer && !monoText) return null;
  const liveChains = current(model, "chains");
  const f = liveChains ? h?.healthFactors : null;
  return <>
    {hasExplainer && !liveChains && <p className="hb-caption">Chain health factors are withheld while chain readings are {model?.truth.chains.state ?? "unavailable"}.</p>}
    {liveChains && h && (h.healthBand || h.dominantStablecoin) && <dl className="hb-dl">
      {h.healthBand && <><dt>Health band</dt><dd>{titleCase(h.healthBand)}</dd></>}
      {h.dominantStablecoin && <><dt>Dominant coin</dt><dd>{h.dominantStablecoin.symbol} {h.dominantStablecoin.share != null ? share(h.dominantStablecoin.share) : <em>share not reported</em>}</dd></>}
    </dl>}
    {f && <Bars max={100} label={`${id} health factors, out of 100`} rows={FACTORS.map(([k, label]) => ({ key: k, label, v: f[k], text: f[k] == null ? (k === "quality" ? "Not graded" : "Not reported") : String(Math.round(f[k]!)), ink: "var(--brass-ink)" }))} />}
    {monoText && <p className="hb-caption">{monoText}</p>}
  </>;
}

function Dews({ model, id }: { model: HarbourModel | null; id: string }) {
  const b = model?.boats.find((x) => x.id === id);
  const d = b?.dewsDetail;
  if (!b || !d || !current(model, "stress") || !b.dews || !DETAIL_BANDS.includes(b.dews)) return null;
  const on = d.signals.filter((s) => s.available);
  const ampLine = d.amplifiers ? `Amplifiers: PSI ${d.amplifiers.psi != null ? `×${d.amplifiers.psi.toFixed(2)}` : "not reported"}, contagion ${d.amplifiers.contagion != null ? `×${d.amplifiers.contagion.toFixed(2)}` : "not reported"}.` : "";
  if (d.signals.length === 0 && !ampLine) return null;
  return <div className="hb-sec">
    {d.signals.length > 0 && <Bars max={Math.max(1, ...on.map((s) => Math.abs(s.value ?? 0)))} label={`${b.symbol} early-warning sub-signals`}
      rows={d.signals.map((s) => ({ key: s.key, label: words(s.key), v: s.available ? s.value : null, text: s.available && s.value != null ? s.value.toFixed(2) : "Unavailable", ink: "var(--brass-ink)" }))} />}
    <p className="hb-caption">{[d.signals.length > 0 ? `${on.length} of ${d.signals.length} sub-signals available.` : "", ampLine].filter(Boolean).join(" ")}</p>
  </div>;
}

const SHIFT: Record<string, string> = { improving: "Improving", stable: "Stable", worsening: "Worsening", nr: "Not rated" };

function Flow({ model, id }: { model: HarbourModel | null; id: string }) {
  const s = model?.boats.find((x) => x.id === id)?.flowSignal;
  if (!s || !current(model, "mintBurn")) return null;
  return <dl className="hb-dl">
    {s.pressureShiftState && <><dt>Pressure shift</dt><dd>{SHIFT[s.pressureShiftState]}</dd></>}
    {s.netFlowDirection24h && <><dt>24 h direction</dt><dd>{titleCase(s.netFlowDirection24h)}</dd></>}
    {s.flowIntensity != null && <><dt>Flow intensity</dt><dd>{signed(s.flowIntensity, 0)}<em> of ±100</em></dd></>}
  </dl>;
}

function Customs({ model }: { model: HarbourModel | null }) {
  const g = model?.readings.flows.gauge;
  if (!g || !current(model, "mintBurn")) return null;
  if (g.flightToQuality !== true) return <p className="hb-caption">{g.flightToQuality === false ? "No flight to quality in the current gauge." : "Flight to quality is not reported."}</p>;
  return <div className="hb-sec" role="group" aria-label="Flight-to-quality pennant">
    <svg width="56" height="28" viewBox="0 0 56 28" aria-hidden="true" style={{ float: "left", marginRight: 10 }}>
      <rect x="1" y="1" width="3" height="26" fill={PENNANT.hoist} />
      <path d="M4 3 L54 10 L4 17 Z" fill={PENNANT.cloth} stroke={PENNANT.hoist} strokeWidth="1.2" />
    </svg>
    <p className="hb-why"><b>Flight to quality</b>: this reading’s flows favour the higher-graded coins.</p>
    <p className="hb-caption">{[g.band ? `Gauge band ${titleCase(g.band)}` : null, g.flightIntensity != null ? `intensity ${g.flightIntensity.toFixed(0)}` : null,
      g.trackedCoins != null ? `${g.trackedCoins} coins tracked` : null].filter(Boolean).join(" · ")}</p>
  </div>;
}

export default function PanelExplainers({ k, id = "" }: { k: ExplainKind; id?: string }) {
  const model = useUISlice((s) => s.model);
  switch (k) {
    case "pharos": return <Pharos model={model} />;
    case "chain": return <Chain model={model} id={id} />;
    case "dews": return <Dews model={model} id={id} />;
    case "flow": return <Flow model={model} id={id} />;
    case "customs": return <Customs model={model} />;
  }
}
