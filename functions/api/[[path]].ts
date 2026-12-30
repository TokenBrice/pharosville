import { PHAROSVILLE_PROJECTION_EPOCH } from "../../shared/lib/pharosville-endpoint-registry";
import { PHAROSVILLE_API_CLIENT_ENDPOINTS } from "../../shared/lib/pharosville-api-client-contract";
import { hasStaleWarning } from "../../shared/lib/warning-header";
import type { PharosVilleApiEndpointKey } from "../../shared/types/pharosville-endpoint-keys";
import {
  boundedCacheControl,
  buildLastGoodCacheKey,
  buildPathCacheKey,
  forbidsEdgeStorage,
  getEdgeCache,
  isJsonResponse,
  jsonErrorResponse,
  LAST_GOOD_CACHE_PATH_PREFIX,
  markLastGoodStale,
  readEdgeCache,
  readLastGoodEdgeCache,
  reportEdgeCacheFailure,
  STALE_WARNING,
  storeEdgeCopies,
  waitUntilOrVoid,
  withSecurityHeaders,
  type EdgeCache,
  type LastGoodEdgeEntry,
  type PagesContextWithWaitUntil,
} from "../_shared";
import { endpointProjector, isEndpointEnvelope, type ProjectionJson } from "./_project";
import { allowedPanelEndpoint, type PanelEndpointKey } from "../../shared/lib/pharosville-panel-endpoints";
import { isPanelEnvelope, panelEndpointProjector } from "./_project-panels";
import { backgroundOutcomeRecords, failureEvidence, proxyOutcomeRecords, type ProxyEvidence, type UpstreamFailureKind } from "./_outcomes";

interface Env {
  PHAROS_API_BASE?: string;
  PHAROS_API_KEY?: string;
}

interface PagesContext extends PagesContextWithWaitUntil {
  request: Request;
  env: Env;
  params: {
    path?: string | string[];
  };
}

const FORWARDED_RESPONSE_HEADERS = [
  "age",
  "cache-control",
  "content-type",
  "etag",
  "retry-after",
  "warning",
  "x-data-age",
] as const;
const API_SECURITY_RESPONSE_HEADERS = {
  "content-security-policy": "default-src 'self'; base-uri 'self'; object-src 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'",
} as const;

const REQUIRED_PHAROS_API_ORIGIN = "https://api.pharos.watch";
const CACHE_KEY_ORIGIN = "https://pharosville.pharos.watch";
const UPSTREAM_TIMEOUT_MS = 8_000;
/** A cache write that never settles must not hold the refresh lock for the life of the isolate. */
const EDGE_WRITE_TIMEOUT_MS = 4_000;
/** How long a failed refresh rests before another visitor may trigger the next one; `Retry-After` moves it inside the bounds. */
const REFRESH_COOLDOWN_SEC = { min: 15, max: 120 } as const;
/** These judge the proxy's own key and quota, never the visitor's request, so a visitor is not shown them. */
const PROXY_CREDENTIAL_STATUSES: ReadonlySet<number> = new Set([401, 403, 429]);
/** A fresh-cache miss may answer from last-good without Warning 110 while the copy is this far past the normal edge TTL. */
const SWR_FRESHNESS_GRACE_SEC = 300;
const REVALIDATING_HEADER = "x-pharos-revalidating";
const WORLD_ENDPOINT_KEYS: ReadonlySet<string> = new Set(PHAROSVILLE_API_CLIENT_ENDPOINTS.map((endpoint) => endpoint.key));

interface Flight<T> { startedAt: number; run: Promise<T> }
/** Per-key single-flight: concurrent PoP misses share one background refresh, concurrent cold misses one foreground fetch. */
const inFlightRefreshes = new Map<string, Flight<void>>();
const inFlightColdFetches = new Map<string, Flight<UpstreamResult>>();
/** Epoch ms per world-endpoint cache key, set by a failed refresh and cleared by a complete one. */
const refreshNotBefore = new Map<string, number>();

/**
 * Joins the running flight for `key` or starts one. The runtime can kill the request that owns a flight, whose promise
 * then never settles, so a flight older than its own deadline is replaced instead of joined.
 */
function singleFlight<T>(flights: Map<string, Flight<T>>, key: string, deadlineMs: number, start: () => Promise<T>): { joined: boolean; run: Promise<T> } {
  const current = flights.get(key);
  if (current && Date.now() - current.startedAt < deadlineMs) return { joined: true, run: current.run };
  const flight: Flight<T> = { startedAt: Date.now(), run: start() };
  flights.set(key, flight);
  const release = () => { if (flights.get(key) === flight) flights.delete(key); };
  void flight.run.then(release, release);
  return { joined: false, run: flight.run };
}

async function settledWithin<T>(work: Promise<T>, ms: number): Promise<{ value: T } | null> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then((value) => ({ value })),
      new Promise<null>((resolve) => { timeoutId = setTimeout(() => resolve(null), ms); }),
    ]);
  } finally {
    clearTimeout(timeoutId);
  }
}

function jsonError(message: string, status: number, headers?: HeadersInit): Response {
  return jsonErrorResponse(message, status, API_SECURITY_RESPONSE_HEADERS, headers);
}

function normalizeBaseUrl(base: string | undefined): string | null {
  const trimmed = base?.trim();
  if (trimmed !== REQUIRED_PHAROS_API_ORIGIN) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:"
      || parsed.hostname !== "api.pharos.watch"
      || parsed.username
      || parsed.password
      || parsed.port
      || parsed.pathname !== "/"
      || parsed.search
      || parsed.hash
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

type AllowedEndpoint = NonNullable<ReturnType<typeof getAllowedEndpoint>>;

function getAllowedEndpoint(url: URL) {
  const path = `${url.pathname}${url.search}`;
  const world = PHAROSVILLE_API_CLIENT_ENDPOINTS.find((endpoint) => endpoint.path === path);
  // URL.search omits an empty '?' marker; panel paths must still be exact.
  return world ?? (url.href === `${url.origin}${path}` ? allowedPanelEndpoint(path) : null);
}

function isWorldEndpoint(endpoint: AllowedEndpoint): boolean {
  return WORLD_ENDPOINT_KEYS.has(endpoint.key);
}

function retryAfterHeaders(retryAfter: string | null): HeadersInit | undefined {
  return retryAfter ? { "retry-after": retryAfter } : undefined;
}

function buildUpstreamUrl(base: string, url: URL): string {
  return `${base}${url.pathname}${url.search}`;
}

/** Everything one request needs to read, refresh or replace an endpoint's edge copies. */
interface EdgeTarget {
  cache: EdgeCache | null;
  cacheKey: Request;
  lastGoodCacheKey: Request;
  endpoint: AllowedEndpoint;
  upstreamUrl: string;
  apiKey: string;
}

function copyForwardedHeaders(upstream: Response): Headers {
  const headers = new Headers();
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("x-pharosville-proxy", "1");
  return headers;
}

function hasCurrentProjectionEpoch(response: Response | undefined): response is Response {
  return response?.headers.get("etag")?.startsWith(`"${PHAROSVILLE_PROJECTION_EPOCH}-`) === true;
}

/** GET validators use weak comparison, including lists and the wildcard. A stale answer always carries its body. */
function conditionalResponse(request: Request, response: Response): Response {
  const condition = request.headers.get("if-none-match");
  const etag = response.headers.get("etag");
  if (response.status !== 200 || !condition || !etag || hasStaleWarning(response.headers.get("warning"))) return response;
  const tags = condition.match(/(?:W\/)?"[^"]*"|\*/g) ?? [];
  if (!tags.some((tag) => tag === "*" || tag.replace(/^W\//, "") === etag.replace(/^W\//, ""))) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  void response.body?.cancel();
  return new Response(null, { status: 304, statusText: "Not Modified", headers });
}

async function projectionEtag(body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `"${PHAROSVILLE_PROJECTION_EPOCH}-${hash}"`;
}

/** The projected body, or null when a parsed 200 is not this endpoint's answer (an error envelope, another document). */
function projectedBody(key: PharosVilleApiEndpointKey | PanelEndpointKey, payload: ProjectionJson): string | null {
  if (key === "depegEvents" || key === "stablecoinReserves" || key === "dexLiquidity") {
    return isPanelEnvelope(key, payload) ? JSON.stringify(panelEndpointProjector(key)(payload)) : null;
  }
  return isEndpointEnvelope(key, payload) ? JSON.stringify(endpointProjector(key)(payload)) : null;
}

function agedLastGoodHeaders(entry: LastGoodEdgeEntry): Headers {
  const headers = copyForwardedHeaders(entry.response);
  const rawAge = headers.get("x-data-age");
  const upstreamAge = rawAge === null || !rawAge.trim() ? NaN : Number(rawAge);
  const cacheAge = Math.max(0, Number(headers.get("age")) || 0);
  if (Number.isFinite(upstreamAge) && upstreamAge >= 0) headers.set("x-data-age", String(upstreamAge + Math.max(0, entry.baseCacheAgeSeconds + entry.storedAgeSeconds - cacheAge)));
  else headers.delete("x-data-age");
  return headers;
}

/** A conservative upper bound on the copy's source age, used only to gate the SWR grace window. */
function lastGoodAgeSeconds(entry: LastGoodEdgeEntry): number {
  const rawAge = entry.response.headers.get("x-data-age");
  const dataAge = rawAge === null || !rawAge.trim() ? NaN : Number(rawAge);
  const residence = Math.max(0, entry.baseCacheAgeSeconds) + Math.max(0, entry.storedAgeSeconds);
  return residence + (Number.isFinite(dataAge) && dataAge >= 0 ? dataAge : 0);
}

function revalidatingLastGoodResponse(entry: LastGoodEdgeEntry): Response {
  const headers = agedLastGoodHeaders(entry);
  headers.set("cache-control", "no-store");
  headers.set(REVALIDATING_HEADER, "1");
  return withSecurityHeaders(
    new Response(entry.response.body, { status: 200, statusText: "OK", headers }),
    API_SECURITY_RESPONSE_HEADERS,
  );
}

/**
 * Serves the long-TTL last-good copy in place of a 502 when the upstream API is
 * down, marked so the client tells the truth about it. `Warning: 110` is the
 * marker `src/lib/api.ts` already reads to demote a payload out of `fresh`, and
 * `x-data-age` carries the copy's own age plus the time it sat in the cache.
 * `no-store` keeps browsers from pinning the stale body past the outage.
 * Always send the body with that warning, even for matching browser validators;
 * stale demotion must not depend on a browser merging 304 freshness headers.
 */
function staleLastGoodResponse(entry: LastGoodEdgeEntry, revalidating = false): Response {
  const headers = agedLastGoodHeaders(entry);
  headers.set("warning", STALE_WARNING);
  headers.set("cache-control", "no-store");
  if (revalidating) headers.set(REVALIDATING_HEADER, "1");
  return withSecurityHeaders(
    new Response(entry.response.body, { status: 200, statusText: "OK", headers }),
    API_SECURITY_RESPONSE_HEADERS,
  );
}

/** Plain data, never a `Response`: a body stream belongs to the request that opened it, and joined visitors need one each. */
interface UpstreamAnswer { ok: true; durationMs: number; status: number; statusText: string; headers: [string, string][]; body: string }
interface UpstreamFailure { ok: false; durationMs: number; errorKind: UpstreamFailureKind; upstreamStatus?: number; retryAfter: string | null }
type UpstreamResult = UpstreamAnswer | UpstreamFailure;

/**
 * Sorts a complete upstream response into an answer the proxy may serve — a 200 holding the endpoint's own envelope, or a
 * 4xx about the request — and everything else, which must never leave here as API data.
 */
async function interpretUpstream(upstream: Response, text: string, endpoint: AllowedEndpoint, durationMs: number): Promise<UpstreamResult> {
  const { status, statusText } = upstream;
  const retryAfter = upstream.headers.get("retry-after");
  const failure = (errorKind: UpstreamFailureKind): UpstreamFailure => ({ ok: false, durationMs, errorKind, upstreamStatus: status, retryAfter });
  if (status >= 500 || PROXY_CREDENTIAL_STATUSES.has(status)) return failure("http");
  const rejected = status >= 400;
  if (!rejected && status !== 200) return failure("invalid-response");

  let payload: ProjectionJson | undefined;
  if (isJsonResponse(upstream)) {
    try { payload = JSON.parse(text) as ProjectionJson; }
    catch { if (!rejected) return failure("invalid-json"); }
  }
  if (rejected) {
    // An upstream error page is not ours to publish on this origin; its status still answers the request.
    if (payload === undefined) {
      const response = jsonError("Upstream request rejected", status, { "x-pharosville-proxy": "1", ...(retryAfter ? { "retry-after": retryAfter } : {}) });
      return { ok: true, durationMs, status, statusText, headers: [...response.headers], body: await response.text() };
    }
    const headers = copyForwardedHeaders(upstream);
    // A rejection keeps whatever lifetime upstream gave it, bounded, and is never granted one.
    const control = boundedCacheControl(headers.get("cache-control"), endpoint.cacheTtlSec, false);
    if (control) headers.set("cache-control", control);
    else headers.delete("cache-control");
    return { ok: true, durationMs, status, statusText, headers: [...headers], body: text };
  }
  const body = payload === undefined ? null : projectedBody(endpoint.key, payload);
  if (body === null) return failure("invalid-response");
  const headers = copyForwardedHeaders(upstream);
  headers.set("cache-control", boundedCacheControl(headers.get("cache-control"), endpoint.cacheTtlSec, true));
  // The upstream validator describes a different representation.
  headers.set("etag", await projectionEtag(body));
  return { ok: true, durationMs, status, statusText, headers: [...headers], body };
}

async function fetchUpstream({ upstreamUrl, apiKey, endpoint }: EdgeTarget): Promise<UpstreamResult> {
  const controller = new AbortController();
  const startedAt = Date.now();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, UPSTREAM_TIMEOUT_MS);
  try {
    const request = (async () => {
      const upstream = await fetch(upstreamUrl, {
        headers: {
          Accept: "application/json",
          "X-API-Key": apiKey,
        },
        redirect: "manual",
        signal: controller.signal,
      });
      // Consume under the same deadline: a successful header is not a complete response.
      return interpretUpstream(upstream, await upstream.text(), endpoint, Date.now() - startedAt);
    })();
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })),
    ]);
  } catch {
    return {
      durationMs: Date.now() - startedAt,
      errorKind: timedOut || controller.signal.aborted ? "timeout" : "fetch-error",
      ok: false,
      retryAfter: null,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/** One line per failed upstream call. `status` is what the visitor received, which a last-good copy keeps at 200. */
function logUpstreamFailure(context: PagesContext, endpointPath: string, failure: UpstreamFailure, visitorStatus: number): void {
  const { durationMs, errorKind, upstreamStatus } = failure;
  console.error(JSON.stringify({
    source: "pharosville-api-proxy",
    event: errorKind === "timeout" ? "upstream_timeout"
      : errorKind !== "http" ? "upstream_fetch_failed"
        : (upstreamStatus ?? 0) >= 500 ? "upstream_5xx" : "upstream_http_failed",
    level: "error",
    status: visitorStatus,
    errorKind,
    ...(upstreamStatus === undefined ? {} : { upstreamStatus }),
    durationMs,
    timeoutMs: UPSTREAM_TIMEOUT_MS,
    endpointPath,
    upstreamOrigin: REQUIRED_PHAROS_API_ORIGIN,
    ray: context.request.headers.get("cf-ray") ?? "",
    country: context.request.headers.get("cf-ipcountry") ?? "",
  }));
}

function isStorable(answer: UpstreamAnswer): boolean {
  return answer.status === 200 && !forbidsEdgeStorage(new Headers(answer.headers).get("cache-control"));
}

function storeAnswer({ cache, cacheKey, lastGoodCacheKey }: EdgeTarget, answer: UpstreamAnswer, fetchStartedAtSec: number): Promise<void> {
  return storeEdgeCopies(cache, cacheKey, lastGoodCacheKey, { body: answer.body, headers: new Headers(answer.headers) }, fetchStartedAtSec);
}

function cooldownMs(retryAfter: string | null): number {
  const value = retryAfter?.trim() ?? "";
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  const { min, max } = REFRESH_COOLDOWN_SEC;
  return 1000 * (Number.isFinite(seconds) ? Math.min(max, Math.max(min, seconds)) : min);
}

/**
 * Stale-while-revalidate keeps the response instant on a fresh-cache miss while one background
 * owner fetches upstream and refreshes both cache copies. Only a complete, storable 200
 * replaces them: anything else leaves the last-good copy in place, marks it stale and starts the cooldown.
 */
async function refreshEdgeCacheInBackground(context: PagesContext, target: EdgeTarget): Promise<void> {
  const { cache, cacheKey, lastGoodCacheKey, endpoint } = target;
  const startedAtSec = Date.now() / 1000;
  const result = await fetchUpstream(target);
  const failure: UpstreamFailure | null = !result.ok ? result : isStorable(result) ? null : {
    ok: false,
    durationMs: result.durationMs,
    errorKind: result.status === 200 ? "uncacheable" : "http",
    upstreamStatus: result.status,
    retryAfter: new Headers(result.headers).get("retry-after"),
  };
  if (failure) {
    refreshNotBefore.set(cacheKey.url, Date.now() + cooldownMs(failure.retryAfter));
    logUpstreamFailure(context, endpoint.path, failure, 200);
    for (const record of backgroundOutcomeRecords(endpoint.key, failureEvidence(failure.errorKind, failure.upstreamStatus), failure.durationMs)) {
      console.log(JSON.stringify(record));
    }
  } else refreshNotBefore.delete(cacheKey.url);
  const write = failure || !result.ok
    ? markLastGoodStale(cache, lastGoodCacheKey, startedAtSec)
    : storeAnswer(target, result, startedAtSec);
  if (!await settledWithin(write, EDGE_WRITE_TIMEOUT_MS)) {
    reportEdgeCacheFailure("swr-write", new Error(`Edge cache write did not settle within ${EDGE_WRITE_TIMEOUT_MS} ms`));
  }
}

/** False while the last refresh's failure is still cooling down, when no refresh is running for this copy. */
function scheduleEdgeCacheRefresh(context: PagesContext, target: EdgeTarget): boolean {
  const key = target.cacheKey.url;
  if (Date.now() < (refreshNotBefore.get(key) ?? 0)) return false;
  const { run } = singleFlight(inFlightRefreshes, key, UPSTREAM_TIMEOUT_MS + EDGE_WRITE_TIMEOUT_MS, () => (
    refreshEdgeCacheInBackground(context, target).catch((error) => reportEdgeCacheFailure("swr-refresh", error))
  ));
  waitUntilOrVoid(context, run);
  return true;
}

/** Concurrent cold misses share one upstream call, so they cannot finish out of order; its owner alone writes the copies. */
async function fetchForeground(context: PagesContext, target: EdgeTarget): Promise<UpstreamResult> {
  const { joined, run } = singleFlight(inFlightColdFetches, target.cacheKey.url, UPSTREAM_TIMEOUT_MS, async () => {
    const startedAtSec = Date.now() / 1000;
    const result = await fetchUpstream(target);
    if (result.ok && isStorable(result)) waitUntilOrVoid(context, storeAnswer(target, result, startedAtSec));
    return result;
  });
  if (!joined) {
    // Others may be waiting on this call after its own visitor disconnects.
    waitUntilOrVoid(context, run);
    return run;
  }
  return (await settledWithin(run, UPSTREAM_TIMEOUT_MS))?.value
    ?? { ok: false, durationMs: UPSTREAM_TIMEOUT_MS, errorKind: "timeout", retryAfter: null };
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const startedAt = Date.now();
  const url = new URL(context.request.url);
  const endpoint = getAllowedEndpoint(url);
  const finish = (response: Response, evidence: Omit<ProxyEvidence, "status" | "warning">): Response => {
    // Console-only: no external sink or retained request identifier on this path.
    for (const record of proxyOutcomeRecords(endpoint?.key ?? "unlisted", {
      ...evidence, status: response.status, warning: response.headers.get("warning"),
    }, Date.now() - startedAt, Math.random())) console.log(JSON.stringify(record));
    return response;
  };
  if (context.request.method !== "GET") {
    return finish(jsonError("Method not allowed", 405, { Allow: "GET" }), { source: "rejected" });
  }

  // The last-good copies live under this prefix in `caches.default`, the same
  // store the CDN serves this zone from. The allowlist below would 404 the
  // prefix anyway; what matters here is `no-store`, so the refusal can never be
  // cached onto a key and disable the fallback for the next 24 hours.
  if (url.pathname.startsWith(LAST_GOOD_CACHE_PATH_PREFIX) || url.pathname.startsWith("/api/__projection/")) {
    return finish(jsonError("Not found", 404, { "cache-control": "no-store" }), { source: "rejected" });
  }

  if (!endpoint) {
    return finish(jsonError("Not found", 404), { source: "rejected" });
  }

  const base = normalizeBaseUrl(context.env.PHAROS_API_BASE);
  const apiKey = context.env.PHAROS_API_KEY?.trim();
  if (!base || !apiKey) {
    return finish(jsonError("PharosVille API proxy is not configured", 500), { source: "not-configured" });
  }

  const cache = getEdgeCache();
  const epochUrl = new URL(url);
  epochUrl.pathname = `/api/__projection/${PHAROSVILLE_PROJECTION_EPOCH}${url.pathname}`;
  const cacheKey = buildPathCacheKey(epochUrl, CACHE_KEY_ORIGIN);
  const cached = await readEdgeCache(cache, cacheKey, "normal-read");
  if (hasCurrentProjectionEpoch(cached)) {
    return finish(withSecurityHeaders(conditionalResponse(context.request, cached), API_SECURITY_RESPONSE_HEADERS), { source: "cache" });
  }

  const lastGoodCacheKey = buildLastGoodCacheKey(epochUrl, CACHE_KEY_ORIGIN);
  const target: EdgeTarget = { cache, cacheKey, lastGoodCacheKey, endpoint, upstreamUrl: buildUpstreamUrl(base, url), apiKey };
  // PoP SWR is only for the seven world-poll endpoints. On-demand panel readings
  // must stay synchronous so a 4xx answer is forwarded honestly instead of being
  // hidden behind a cached last-good copy (CONTRACTS.md).
  if (isWorldEndpoint(endpoint)) {
    const lastGood = await readLastGoodEdgeCache(cache, lastGoodCacheKey);
    if (lastGood && hasCurrentProjectionEpoch(lastGood.response)) {
      const refreshing = scheduleEdgeCacheRefresh(context, target);
      const stale = !refreshing
        || hasStaleWarning(lastGood.response.headers.get("warning"))
        || lastGoodAgeSeconds(lastGood) > endpoint.cacheTtlSec + SWR_FRESHNESS_GRACE_SEC;
      return finish(stale ? staleLastGoodResponse(lastGood, refreshing) : revalidatingLastGoodResponse(lastGood), { source: "cache" });
    }
  }

  const upstream = await fetchForeground(context, target);
  // A failure is the proxy's to absorb. A 4xx about the request is not —
  // that is an answer, and forwarding it stays honest.
  if (!upstream.ok) {
    const fallback = await readLastGoodEdgeCache(cache, lastGoodCacheKey);
    const response = fallback && hasCurrentProjectionEpoch(fallback.response)
      ? staleLastGoodResponse(fallback)
      : jsonError("PharosVille API upstream request failed", 502, retryAfterHeaders(upstream.retryAfter));
    logUpstreamFailure(context, endpoint.path, upstream, response.status);
    return finish(response, { source: "upstream", ...failureEvidence(upstream.errorKind, upstream.upstreamStatus) });
  }

  const { status, statusText, headers, body } = upstream;
  return finish(
    withSecurityHeaders(conditionalResponse(context.request, new Response(body, { status, statusText, headers })), API_SECURITY_RESPONSE_HEADERS),
    { source: "upstream", upstreamStatus: status },
  );
}
