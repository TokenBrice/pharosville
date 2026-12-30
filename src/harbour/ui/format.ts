/** Formatting for the chart voice. U+2212 for minus, thin spaces where a typesetter would. */
import type { Boat, ReportedSupply } from "../model/types";

export const MINUS = "−";

/** Display a UTC timestamp without fractional seconds. Missing or unrepresentable dates stay unverified. */
export function formatUtcMs(ms: number | null | undefined, mode: "seconds" | "minutes" | "plain" = "seconds", fallback = "unverified"): string {
  if (ms == null || !Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return fallback;
  const stamp = new Date(ms).toISOString().replace("T", " ").slice(0, -5);
  return mode === "plain" ? stamp : (mode === "minutes" ? stamp.slice(0, -3) : stamp) + " UTC";
}

/** Save a generated file and allow the browser to claim its object URL before revoking it. */
export function saveBlob(blob: Blob, file: string): string {
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = file;
  try { a.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 4000); }
  return file;
}

export function supplyChange(now: number | null, previous: number | null | undefined): number | null {
  if (now == null || previous == null || previous <= 0) return null;
  const change = now / previous - 1;
  return Number.isFinite(change * 100) ? change : null;
}

export const change7d = (b: Pick<Boat, "supply" | "supplyPrevWeek">) => supplyChange(b.supply, b.supplyPrevWeek);

const sign = (n: number, plus = true) => (n < 0 ? MINUS : plus && n > 0 ? "+" : "");

/** $184.0B, $4.21B, $312M, $8.4M, $820K, $95. */
export function money(n: number | null | undefined, opts: { signed?: boolean } = {}): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const a = Math.abs(n);
  const s = opts.signed ? sign(n) : n < 0 ? MINUS : "";
  const unit = (v: number, u: string) => `${s}$${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)}${u}`;
  if (a >= 1e12) return unit(a / 1e12, "T");
  if (a >= 1e9) {
    const v = a / 1e9;
    if (v >= 100) return Number(v.toFixed(1)) >= 1000 ? unit(a / 1e12, "T") : `${s}$${v.toFixed(1)}B`;
    return unit(v, "B");
  }
  if (a >= 1e6) {
    const v = a / 1e6;
    return Number(v.toFixed(0)) >= 1000 ? unit(a / 1e9, "B") : unit(v, "M");
  }
  if (a >= 1e3) {
    const v = a / 1e3;
    return Number(v.toFixed(0)) >= 1000 ? unit(a / 1e6, "M") : unit(v, "K");
  }
  return `${s}$${a.toFixed(0)}`;
}

export function supplyFigure(row: ReportedSupply): string {
  return row.supply != null ? money(row.supply) : row.partialSupply ? "Partial" : "Unavailable";
}

/** Signed basis points: "−35 bps", "+12 bps", "0 bps". */
export function bps(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${sign(Math.round(n))}${Math.abs(Math.round(n))} bps`;
}

/** Signed percentage from a ratio (0.0123 → "+1.23%"). */
export function pctChange(ratio: number | null | undefined, digits = 2): string {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  const p = ratio * 100;
  const d = Math.abs(p) >= 10 ? 1 : digits;
  if (Math.abs(p) < 0.005) return "0.00%";
  return `${sign(p)}${Math.abs(p).toFixed(d)}%`;
}

/** Plain share (0.583 → "58%", 0.004 → "0.4%", <0.001 → "<0.1%"). */
export function share(ratio: number | null | undefined): string {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  const p = ratio * 100;
  if (p > 0 && p < 0.1) return "<0.1%";
  return p < 9.95 && Math.abs(p - Math.round(p)) > 0.05 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`;
}

/** "BEDROCK" → "Bedrock". */
export const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/** Age in seconds → "just now", "4 min", "2 h", "3 d". */
export function age(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return "unknown";
  if (sec < 90) return "just now";
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86400 * 2) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86400)} d`;
}

// The vessel vocabulary belongs to the lazy detail panels, outside the startup number formatters.
export { causeName, pegName, vesselKind } from "./vessel-labels";

/** "2022-05" → "May 2022". */
export function monthYear(s: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(s);
  if (!m) return s;
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[Number(m[2]) - 1] ?? ""} ${m[1]}`.trim();
}
