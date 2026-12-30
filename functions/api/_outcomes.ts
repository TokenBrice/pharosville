import { PHAROSVILLE_LATEST_VERSION } from "../../src/content/pharosville-version";
import type { PharosVilleApiEndpointKey } from "../../shared/types/pharosville-endpoint-keys";
import { hasStaleWarning } from "../../shared/lib/warning-header";
import type { PanelEndpointKey } from "../../shared/lib/pharosville-panel-endpoints";

export type ProxyOutcome = "cache-hit" | "upstream-success" | "upstream-4xx" | "upstream-5xx"
  | "timeout" | "fetch-error" | "stale-fallback" | "not-configured" | "rejected";
export interface ProxyEvidence {
  source: "cache" | "upstream" | "not-configured" | "rejected";
  status: number;
  upstreamStatus?: number;
  errorKind?: "timeout" | "fetch-error";
  warning?: string | null;
}

/**
 * Why an upstream call produced no usable answer: `http` is a status the proxy answers for (5xx, 401, 403, 429), the
 * `invalid-*` kinds a 3xx, 204 or 200 without the endpoint's JSON, `uncacheable` a refresh that may not be stored.
 */
export type UpstreamFailureKind = "timeout" | "fetch-error" | "http" | "invalid-json" | "invalid-response" | "uncacheable";

/** Outcome records keep their published vocabulary: an answer the proxy could not use counts as a failed fetch. */
export function failureEvidence(errorKind: UpstreamFailureKind, upstreamStatus?: number): Pick<ProxyEvidence, "errorKind" | "upstreamStatus"> {
  if (errorKind === "http") return { upstreamStatus: upstreamStatus ?? 502 };
  return { errorKind: errorKind === "timeout" ? "timeout" : "fetch-error", upstreamStatus: 502 };
}

/** Upstream evidence survives a successful stale response. */
export function classifyProxyOutcome(evidence: ProxyEvidence): ProxyOutcome[] {
  const { source, status, upstreamStatus = status, errorKind, warning } = evidence;
  const outcome: ProxyOutcome = source === "cache" ? "cache-hit"
    : source === "not-configured" || source === "rejected" ? source
      : errorKind ?? (upstreamStatus >= 500 ? "upstream-5xx" : upstreamStatus >= 400 ? "upstream-4xx" : "upstream-success");
  return hasStaleWarning(warning) ? [outcome, "stale-fallback"] : [outcome];
}

function latencyBucket(durationMs: number): string {
  return durationMs < 100 ? "lt100ms" : durationMs < 1_000 ? "lt1s" : durationMs < 8_000 ? "lt8s" : "gte8s";
}

/** One sampling decision pairs the outcome(s) with a separate final-status count. */
export function proxyOutcomeRecords(
  endpoint: PharosVilleApiEndpointKey | PanelEndpointKey | "unlisted",
  evidence: ProxyEvidence,
  durationMs: number,
  random: number,
) {
  const outcomes = classifyProxyOutcome(evidence);
  const sampleRate = outcomes.every((outcome) => outcome === "cache-hit" || outcome === "upstream-success") ? 0.01 : 1;
  if (random >= sampleRate) return [];
  const common = { endpoint, latencyBucket: latencyBucket(durationMs), release: PHAROSVILLE_LATEST_VERSION, sampleRate };
  return [
    ...outcomes.map((outcome) => ({
      event: "PHAROSVILLE_PROXY_OUTCOME",
      ...common,
      outcome,
      statusClass: `${Math.floor((outcome === "stale-fallback" ? evidence.status : evidence.upstreamStatus ?? evidence.status) / 100)}xx`,
    })),
    { event: "PHAROSVILLE_PROXY_RESPONSE", ...common, outcome: "response", statusClass: `${Math.floor(evidence.status / 100)}xx` },
  ];
}

/** A failed background refresh: its outcome counts, but no visitor received a response for it. */
export function backgroundOutcomeRecords(
  endpoint: PharosVilleApiEndpointKey | PanelEndpointKey,
  failure: Pick<ProxyEvidence, "errorKind" | "upstreamStatus">,
  durationMs: number,
) {
  return proxyOutcomeRecords(endpoint, { source: "upstream", status: 502, ...failure }, durationMs, 0)
    .filter(({ event }) => event === "PHAROSVILLE_PROXY_OUTCOME");
}

/** Omit maxAgeSec for the static root probe; unknown data age is degraded. */
export function classifyProbe(input: {
  status: number;
  warning?: string | null;
  publicationAgeSec?: number | null;
  maxAgeSec?: number;
  contentValid?: boolean;
}): "available" | "degraded" | "unavailable" {
  if (input.status !== 200 || input.contentValid === false) return "unavailable";
  if (hasStaleWarning(input.warning)) return "degraded";
  if (input.maxAgeSec !== undefined && (
    !Number.isFinite(input.maxAgeSec) || input.maxAgeSec <= 0
    || input.publicationAgeSec == null || !Number.isFinite(input.publicationAgeSec)
    || input.publicationAgeSec < 0 || input.publicationAgeSec > input.maxAgeSec
  )) return "degraded";
  return "available";
}
