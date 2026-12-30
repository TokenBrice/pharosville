import type { ApiMeta } from "../types/api-meta";
import { classifyFreshnessRatio } from "./status-thresholds";
import { hasStaleWarning } from "./warning-header";

const DEGRADED_TEXT = /Response is (?:degraded|stale)/i;

/** Age alone is CDN residence; only source metadata or X-Data-Age dates a reading. */
export function sourceFreshness(meta: ApiMeta | null, headers: Pick<Headers, "get">, maxAgeSec: number, nowMs: number) {
  const nowSec = Math.floor(nowMs / 1000);
  // Read before undatable metadata is dropped: clock skew makes the date untrusted, not the producer's own demotion.
  const metaWarning = meta?.warning?.trim() || null;
  const metaStatus = meta?.status ?? null;
  if (meta && (!Number.isFinite(meta.ageSeconds) || meta.ageSeconds < 0 || !Number.isFinite(meta.updatedAt) || meta.updatedAt < 0 || meta.updatedAt > nowSec)) meta = null;
  const age = (name: string) => {
    const raw = headers.get(name);
    const n = raw == null || !raw.trim() ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const dataAge = age("X-Data-Age");
  if (meta || dataAge !== null) {
    const ageSeconds = Math.max(Math.max(meta?.ageSeconds ?? 0, dataAge ?? 0) + (age("Age") ?? 0), meta ? nowSec - meta.updatedAt : 0);
    const cls = classifyFreshnessRatio(ageSeconds / Math.max(1, maxAgeSec));
    meta = { ...meta, updatedAt: Math.min(meta?.updatedAt ?? nowSec, nowSec - ageSeconds), ageSeconds,
      status: metaStatus === "stale" || cls === "stale" ? "stale" : metaStatus === "degraded" || cls === "degraded" ? "degraded" : "fresh" };
  }
  // Two independent signals: a benign transport warning must not hide a stale one in the metadata, nor the reverse.
  const headerWarning = headers.get("Warning")?.trim() || null;
  const warnings = [headerWarning, metaWarning].filter((value) => value !== null);
  const warning = warnings.find(hasStaleWarning) ?? warnings.find((value) => DEGRADED_TEXT.test(value)) ?? warnings[0] ?? null;
  const staleFallback = hasStaleWarning(warning);
  const degradedTransport = staleFallback || DEGRADED_TEXT.test(warning ?? "") || metaStatus === "degraded" || meta?.status === "degraded"
    || (!meta && metaStatus === "stale");
  if (meta && warning) meta = { ...meta, status: staleFallback ? "stale" : degradedTransport && meta.status === "fresh" ? "degraded" : meta.status, warning };
  return { meta, staleFallback, degradedTransport };
}
