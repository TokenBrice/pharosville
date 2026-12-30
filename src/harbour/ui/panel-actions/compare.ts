/**
 * The Comparison Folio's truth table (pure, loaded with the lazy CompareFolio chunk). Every cell names the source it
 * was read from and that source's freshness; a reading that is absent says so in words, and a reading that does not
 * apply to the subject (a chain has no peg) says that, never a zero or a calm default.
 */
import { resolveChainId } from "@shared/lib/chains";
import { formatCompare, type CompareSubject } from "@shared/lib/selection-link";
import { isCoreBoat, isTokenizedFund, type Boat, type EndpointKey, type Freshness, type Harbour, type HarbourModel } from "../../model/types";
import { bps, money, pctChange, titleCase } from "../format";
import { READING_NAMES } from "../source-state";

export const COMPARE_METRICS = [
  ["supply", "Supply (USD)"],
  ["change7d", "7 d supply change"],
  ["peg", "Peg deviation"],
  ["dews", "DEWS band"],
  ["grade", "Safety grade"],
  ["spread", "Chain spread · HHI"],
  ["fresh", "Source freshness"],
] as const;
export type CompareMetric = (typeof COMPARE_METRICS)[number][0];

/** `state` "n/a": the reading does not apply to this subject (or the subject is not on the register). */
export interface CompareCell { text: string; source: EndpointKey | null; state: Freshness | "n/a"; stale: boolean }
export interface CompareColumn { subject: CompareSubject; kind: "ship" | "chain" | "missing"; label: string; cells: Record<CompareMetric, CompareCell> }
export interface CompareSource { key: EndpointKey; name: string; state: Freshness; updatedAtMs: number | null }
export interface CompareTable { columns: CompareColumn[]; sources: CompareSource[]; generatedAtMs: number; link: string }

const ABSENT: CompareCell = { text: "Not found in the current register.", source: null, state: "n/a", stale: false };
const na = (text: string): CompareCell => ({ text, source: null, state: "n/a", stale: false });

const utc = (ms: number | null | undefined) => ms != null && Number.isFinite(new Date(ms).getTime()) ? `${new Date(ms).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC` : "unverified";

/** Herfindahl–Hirschman index over shares (0–1, the shares renormalised to their own sum). */
export function hhi(values: readonly number[]): number | null {
  const pos = values.filter((v) => Number.isFinite(v) && v > 0), total = pos.reduce((a, b) => a + b, 0);
  return total > 0 ? pos.reduce((a, v) => a + (v / total) ** 2, 0) : null;
}

function harbourFor(model: HarbourModel, id: string): Harbour | null {
  return model.harbours.find((h) => h.chain.toLowerCase() === id || resolveChainId(h.chain) === id) ?? null;
}

/** Bare ids answer as a coin first, then as a chain; prefixed ids answer only as their kind. */
export function resolveCompareSubject(model: HarbourModel | null, s: CompareSubject): { boat: Boat | null; harbour: Harbour | null } {
  if (!model) return { boat: null, harbour: null };
  const boat = s.kind === "ship" ? model.boats.find((b) => b.id === s.id) ?? null : null;
  return { boat, harbour: boat || (s.kind === "ship" && !s.bare) ? null : harbourFor(model, s.id) };
}

function read(model: HarbourModel, key: EndpointKey, text: string): CompareCell {
  const state = model.truth[key]?.state ?? "unavailable";
  return { text: state === "current" ? text : `${text} (${state === "stale" ? "stale" : "unverified"} reading)`, source: key, state, stale: state !== "current" };
}
const missing = (model: HarbourModel, key: EndpointKey, text: string): CompareCell => ({ ...read(model, key, text), text });

function freshnessCell(model: HarbourModel, keys: EndpointKey[]): CompareCell {
  const states = keys.map((k) => model.truth[k]?.state ?? "unavailable");
  const worst = states.find((s) => s !== "current") ?? "current";
  return { text: keys.map((k, i) => `${READING_NAMES[k]} ${states[i]}`).join(" · "), source: null, state: worst, stale: worst !== "current" };
}

function boatColumn(model: HarbourModel, b: Boat): CompareColumn {
  const fund = isTokenizedFund(b), wrecked = b.state === "wrecked";
  const change = b.supply != null && b.supplyPrevWeek != null && b.supplyPrevWeek > 0 ? b.supply / b.supplyPrevWeek - 1 : null;
  const index = hhi(b.chainShares.map((c) => c.usd));
  const chains = b.chainShares.filter((c) => c.usd > 0).length;
  const graded = model.truth.safetyGrades?.state === "current";
  const cells: Record<CompareMetric, CompareCell> = {
    supply: b.supply == null ? missing(model, "stablecoins", b.partialSupply ? "Partial reporting; total unavailable." : "Unavailable.") : read(model, "stablecoins", money(b.supply)),
    change7d: fund ? na("Not compared for tokenized funds.") : change == null || !Number.isFinite(change) ? missing(model, "stablecoins", "Comparison unavailable.") : read(model, "stablecoins", pctChange(change)),
    peg: fund ? na("Does not apply to a tokenized fund.") : wrecked ? na("Not read for a dead coin.") : b.nullPeg || b.pegDeviationBps == null
      ? (b.activeDepeg ? read(model, "pegSummary", "Off peg · deviation unreported") : missing(model, "pegSummary", "No peg reading."))
      : read(model, "pegSummary", `${bps(b.pegDeviationBps)}${b.activeDepeg ? " · off peg" : ""}`),
    dews: fund || wrecked ? na("Not read for this vessel.") : b.dews ? read(model, "stress", `${titleCase(b.dews)}${b.dewsScore != null ? ` ${Math.round(b.dewsScore)}` : ""}`) : missing(model, "stress", "No stress reading."),
    grade: fund ? na("Tokenized funds are not graded.") : graded ? read(model, "safetyGrades", b.grade && b.grade !== "NR" ? b.grade : "Not rated") : b.grade && b.grade !== "NR" ? read(model, "safetyGrades", `Last received grade: ${b.grade}`) : missing(model, "safetyGrades", "No grade reading."),
    spread: index == null ? missing(model, "stablecoins", "No chain breakdown reported.") : read(model, "stablecoins", `${chains} ${chains === 1 ? "chain" : "chains"} · HHI ${index.toFixed(3)}`),
    fresh: freshnessCell(model, fund ? ["stablecoins"] : ["stablecoins", "pegSummary", "stress", "safetyGrades"]),
  };
  return { subject: { kind: "ship", id: b.id }, kind: "ship", label: b.symbol, cells };
}

function chainColumn(model: HarbourModel, s: CompareSubject, h: Harbour): CompareColumn {
  const coins = model.boats.filter((b) => isCoreBoat(b) && b.state !== "wrecked")
    .map((b) => b.chainShares.find((c) => c.chain === h.chain)?.usd ?? 0).filter((v) => v > 0);
  const index = hhi(coins);
  const cid = resolveChainId(h.chain);
  const chainRow = (model.readings.chainRows ?? []).find((r) => (r.id && cid && resolveChainId(r.id) === cid) || r.name === h.chain);
  const ch7d = chainRow?.change7dPct;
  const cells: Record<CompareMetric, CompareCell> = {
    supply: Number.isFinite(h.supplyUsd) ? read(model, "stablecoins", `${money(h.supplyUsd)} tracked`) : missing(model, "stablecoins", "Unavailable."),
    change7d: ch7d != null && Number.isFinite(ch7d) ? read(model, "chains", pctChange(ch7d)) : missing(model, "chains", "Comparison unavailable."),
    peg: na("Does not apply to a chain."),
    dews: na("Does not apply to a chain."),
    grade: h.healthScore != null && Number.isFinite(h.healthScore) ? read(model, "chains", `Not graded · chain health ${Math.round(h.healthScore)}`) : missing(model, "chains", "Not graded; no chain health reading."),
    spread: index == null ? missing(model, "stablecoins", "No coin holdings reported.") : read(model, "stablecoins", `${coins.length} ${coins.length === 1 ? "coin" : "coins"} · HHI ${index.toFixed(3)}`),
    fresh: freshnessCell(model, ["stablecoins", "chains"]),
  };
  return { subject: { kind: "chain", id: cid ?? s.id }, kind: "chain", label: h.chain, cells };
}

export function columnKey({ kind, subject }: CompareColumn): string {
  return (kind === "missing" ? (subject.bare ? "bare" : subject.kind) : kind) + "." + subject.id;
}

export function compareTable(model: HarbourModel | null, subjects: readonly CompareSubject[], nowMs: number): CompareTable {
  const seen = new Set<string>();
  const columns = subjects.map((s): CompareColumn => {
    const { boat, harbour } = resolveCompareSubject(model, s);
    if (model && boat) return boatColumn(model, boat);
    if (model && harbour) return chainColumn(model, s, harbour);
    return { subject: s, kind: "missing", label: s.id, cells: Object.fromEntries(COMPARE_METRICS.map(([k]) => [k, ABSENT])) as Record<CompareMetric, CompareCell> };
  }).filter((column) => {
    const key = columnKey(column);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const keys = new Set<EndpointKey>();
  for (const c of columns) for (const cell of Object.values(c.cells)) if (cell.source) keys.add(cell.source);
  const sources = [...keys].map((key): CompareSource => ({ key, name: READING_NAMES[key], state: model?.truth[key]?.state ?? "unavailable", updatedAtMs: model?.truth[key]?.sourceUpdatedAtMs ?? null }));
  const cmp = formatCompare(columns.map((c) => c.subject));
  return { columns, sources, generatedAtMs: nowMs, link: `https://pharosville.pharos.watch/${cmp ? `?cmp=${cmp}` : ""}` };
}

const mdCell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const cite = (c: CompareCell) => c.source ? `${c.text} [${c.source}]` : c.text;

/** A Markdown citation: the aligned table, then every source with its freshness and update time, then the link. */
export function compareMarkdown(t: CompareTable): string {
  const head = `| Reading | ${t.columns.map((c) => mdCell(c.label)).join(" | ")} |`;
  const rule = `|---|${t.columns.map(() => "---").join("|")}|`;
  const rows = COMPARE_METRICS.map(([k, label]) => `| ${label} | ${t.columns.map((c) => mdCell(cite(c.cells[k]))).join(" | ")} |`);
  const sources = t.sources.map((s) => `- [${s.key}] ${s.name}: ${s.state}; source updated ${utc(s.updatedAtMs)}.`);
  return [`PharosVille comparison folio, generated ${utc(t.generatedAtMs)}.`, "", head, rule, ...rows, "", "Sources:", ...sources, "", `Link (opens current readings): ${t.link}`].join("\n");
}

const csvCell = (s: string) => {
  const safe = /^\s*[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, "\"\"")}"` : safe;
};
/** One row per cell, each carrying its own source, freshness and source update time, plus the generation time. */
export function compareCsv(t: CompareTable): string {
  const by = new Map(t.sources.map((s) => [s.key, s]));
  const rows = [["reading", "subject_kind", "subject_id", "subject", "value", "source", "source_state", "source_updated_utc", "generated_utc"]];
  for (const [k, label] of COMPARE_METRICS) for (const c of t.columns) {
    const cell = c.cells[k], src = cell.source ? by.get(cell.source) : undefined;
    rows.push([label, c.kind, c.subject.id, c.label, cell.text, cell.source ?? "", cell.state, src ? utc(src.updatedAtMs) : "", utc(t.generatedAtMs)]);
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** A file name stamped with the generation time. */
export const compareFile = (t: CompareTable, ext: "csv" | "md") => `pharosville-compare-${new Date(t.generatedAtMs).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")}.${ext}`;
