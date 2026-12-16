import { PHAROSVILLE_PROJECTION_EPOCH } from "../../shared/lib/pharosville-endpoint-registry";
import { PHAROSVILLE_API_CLIENT_ENDPOINTS } from "../../shared/lib/pharosville-api-client-contract";
import {
  buildLastGoodCacheKey,
  buildPathCacheKey,
  getEdgeCache,
  isJsonResponse,
  jsonErrorResponse,
  LAST_GOOD_CACHE_PATH_PREFIX,
  maybeStoreJsonEdgeCache,
  reportEdgeCacheFailure,
  maybeStoreLastGoodEdgeCache,
  readLastGoodEdgeCache,
  withDefaultJsonCacheControl,
  withSecurityHeaders,
  type EdgeCache,
  type LastGoodEdgeEntry,
  type PagesContextWithWaitUntil,
} from "../_shared";
import type { PharosVilleApiEndpointKey } from "../../shared/types/pharosville-endpoint-keys";
import { endpointProjector, type ProjectionJson } from "./_project";
import { allowedPanelEndpoint, type PanelEndpointKey } from "../../shared/lib/pharosville-panel-endpoints";
import { panelEndpointProjector } from "./_project-panels";
import { hasStaleWarning, proxyOutcomeRecords, type ProxyEvidence } from "./_outcomes";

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
  "cross-origin-opener-policy": "same-origin",
  "content-security-policy": "default-src 'self'; base-uri 'self'; object-src 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'",
} as const;

const REQUIRED_PHAROS_API_ORIGIN = "https://api.pharos.watch";
const CACHE_KEY_ORIGIN = "https://pharosville.pharos.watch";
const UPSTREAM_TIMEOUT_MS = 8_000;
/** A fresh-cache miss may answer from last-good without Warning 110 while the copy is this far past the normal edge TTL. */
const SWR_FRESHNESS_GRACE_SEC = 300;
const REVALIDATING_HEADER = "x-pharos-revalidating";
const WORLD_ENDPOINT_KEYS: ReadonlySet<string> = new Set(PHAROSVILLE_API_CLIENT_ENDPOINTS.map((endpoint) => endpoint.key));
/** Per-key single-flight so concurrent PoP misses share one background upstream refresh. */
const inFlightRefreshes = new Map<string, Promise<void>>();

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

function getAllowedEndpoint(url: URL) {
  const path = `${url.pathname}${url.search}`;
  const world = PHAROSVILLE_API_CLIENT_ENDPOINTS.find((endpoint) => endpoint.path === path);
  // URL.search omits an empty '?' marker; panel paths must still be exact.
  return world ?? (url.href === `${url.origin}${path}` ? allowedPanelEndpoint(path) : null);
}

function isWorldEndpoint(endpoint: NonNullable<ReturnType<typeof getAllowedEndpoint>>): boolean {
  return WORLD_ENDPOINT_KEYS.has(endpoint.key);
}

function retryAfterHeaders(response: Response): HeadersInit | undefined {
  const retryAfter = response.headers.get("retry-after");
  return retryAfter ? { "retry-after": retryAfter } : undefined;
}

function buildUpstreamUrl(base: string, url: URL): string {
  return `${base}${url.pathname}${url.search}`;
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

function prepareProxyResponseForCache(response: Response, maxAgeSec: number): Response {
  const prepared = withDefaultJsonCacheControl(response, maxAgeSec);
  const headers = new Headers(prepared.headers);
  const control = headers.get("cache-control");
  if (control && !/\b(?:no-store|private)\b/i.test(control)) {
    headers.set("cache-control", control.replace(/\b(s-maxage|max-age)\s*=\s*"?(\d+)"?/gi,
      (_, directive: string, age: string) => `${directive}=${Math.min(Number(age), maxAgeSec)}`));
  }
  return new Response(prepared.body, { status: prepared.status, statusText: prepared.statusText, headers });
}

function proxyResponseFor(upstream: Response, maxAgeSec: number): Response {
  return prepareProxyResponseForCache(new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: copyForwardedHeaders(upstream),
  }), maxAgeSec);
}

function hasCurrentProjectionEpoch(response: Response | undefined): response is Response {
  return response?.headers.get("etag")?.startsWith(`"${PHAROSVILLE_PROJECTION_EPOCH}-`) === true;
}

/** GET validators use weak comparison, including lists and the wildcard. */
function conditionalResponse(request: Request, response: Response): Response {
  const condition = request.headers.get("if-none-match");
  const etag = response.headers.get("etag");
  if (response.status !== 200 || !condition || !etag) return response;
  const tags = condition.match(/(?:W\/)?"[^"]*"|\*/g) ?? [];
  if (!tags.some((tag) => tag === "*" || tag.replace(/^W\//, "") === etag.replace(/^W\//, ""))) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(null, { status: 304, statusText: "Not Modified", headers });
}

async function projectedResponse(response: Response, key: PharosVilleApiEndpointKey | PanelEndpointKey): Promise<Response> {
  if (response.status !== 200 || !isJsonResponse(response)) return response;
  const projector = key === "depegEvents" || key === "stablecoinReserves" || key === "dexLiquidity" ? panelEndpointProjector(key) : endpointProjector(key);
  const body = JSON.stringify(projector(await response.json() as ProjectionJson));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const headers = new Headers(response.headers);
  // Upstream validators/encoding describe a different representation.
  headers.set("etag", `"${PHAROSVILLE_PROJECTION_EPOCH}-${hash}"`);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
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
  const storedAge = Math.max(0, entry.storedAgeSeconds);
  const baseAge = Math.max(0, entry.baseCacheAgeSeconds) + storedAge;
  return Math.max(baseAge, Number.isFinite(dataAge) && dataAge >= 0 ? dataAge + storedAge : 0);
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
async function staleLastGoodResponse(entry: LastGoodEdgeEntry, revalidating = false): Promise<Response> {
  const headers = agedLastGoodHeaders(entry);
  headers.set("warning", '110 - "Response is stale"');
  headers.set("cache-control", "no-store");
  if (revalidating) headers.set(REVALIDATING_HEADER, "1");
  return withSecurityHeaders(
    new Response(entry.response.body, { status: 200, statusText: "OK", headers }),
    API_SECURITY_RESPONSE_HEADERS,
  );
}

/**
 * Once a background refresh fails, the cached copy is no longer known-good.
 * Stamp the stored last-good copy itself so the next visitor (and every isolate)
 * sees the stale warning without waiting for the grace window to expire.
 */
async function markLastGoodStale(cache: EdgeCache | null, lastGoodCacheKey: Request): Promise<void> {
  if (!cache) return;
  const response = await cache.match(lastGoodCacheKey).catch((error) => {
    reportEdgeCacheFailure("last-good-read", error);
    return undefined;
  });
  if (!response || !hasCurrentProjectionEpoch(response) || hasStaleWarning(response.headers.get("warning"))) return;
  const headers = new Headers(response.headers);
  headers.set("warning", '110 - "Response is stale"');
  await cache.put(lastGoodCacheKey, new Response(response.body, { status: response.status, statusText: response.statusText, headers }))
    .catch((error) => reportEdgeCacheFailure("last-good-write", error));
}

function logBackgroundUpstreamHttpFailure(context: PagesContext, endpointPath: string, status: number, durationMs: number): void {
  console.error(JSON.stringify({
    source: "pharosville-api-proxy",
    event: status >= 500 ? "upstream_5xx" : "upstream_http_failed",
    level: "error",
    status: 502,
    upstreamStatus: status,
    durationMs,
    endpointPath,
    upstreamOrigin: REQUIRED_PHAROS_API_ORIGIN,
    ray: context.request.headers.get("cf-ray") ?? "",
    country: context.request.headers.get("cf-ipcountry") ?? "",
  }));
}

/**
 * Stale-while-revalidate keeps the response instant on a fresh-cache miss while one background
 * owner fetches upstream and refreshes both cache copies. Only a complete successful refresh
 * replaces them: failures, 4xx and 5xx leave the last-good copy in place and mark it stale.
 */
async function refreshEdgeCacheInBackground(
  context: PagesContext,
  cache: EdgeCache | null,
  cacheKey: Request,
  lastGoodCacheKey: Request,
  base: string,
  apiKey: string,
  endpoint: NonNullable<ReturnType<typeof getAllowedEndpoint>>,
  url: URL,
): Promise<void> {
  const upstream = await fetchUpstream(buildUpstreamUrl(base, url), apiKey, endpoint.key);
  if (!upstream.ok) {
    logUpstreamFailure(context, endpoint.path, upstream);
    await markLastGoodStale(cache, lastGoodCacheKey);
    return;
  }
  if (upstream.response.status >= 400) {
    logBackgroundUpstreamHttpFailure(context, endpoint.path, upstream.response.status, upstream.durationMs);
    await markLastGoodStale(cache, lastGoodCacheKey);
    return;
  }
  if (upstream.response.status !== 200) return;
  const response = proxyResponseFor(upstream.response, endpoint.cacheTtlSec);
  if (/\b(?:no-store|private)\b/i.test(response.headers.get("cache-control") ?? "")) return;
  const writes: Promise<unknown>[] = [];
  const writeContext = { waitUntil: (promise: Promise<unknown>) => { writes.push(promise); } };
  maybeStoreJsonEdgeCache(writeContext, cache, cacheKey, response);
  maybeStoreLastGoodEdgeCache(writeContext, cache, lastGoodCacheKey, response);
  await Promise.all(writes);
}

function scheduleEdgeCacheRefresh(
  context: PagesContext,
  cache: EdgeCache | null,
  cacheKey: Request,
  lastGoodCacheKey: Request,
  base: string,
  apiKey: string,
  endpoint: NonNullable<ReturnType<typeof getAllowedEndpoint>>,
  url: URL,
): void {
  const key = cacheKey.url;
  let refresh = inFlightRefreshes.get(key);
  if (!refresh) {
    const holder: { run?: Promise<void> } = {};
    const run = refreshEdgeCacheInBackground(context, cache, cacheKey, lastGoodCacheKey, base, apiKey, endpoint, url)
      .catch((error) => reportEdgeCacheFailure("swr-refresh", error))
      .finally(() => { if (holder.run && inFlightRefreshes.get(key) === holder.run) inFlightRefreshes.delete(key); });
    holder.run = run;
    refresh = run;
    inFlightRefreshes.set(key, run);
  }
  if (context.waitUntil) context.waitUntil(refresh);
  else void refresh;
}

function maybeStoreEdgeCache(
  context: PagesContext,
  cache: EdgeCache | null,
  cacheKey: Request,
  response: Response,
): void {
  maybeStoreJsonEdgeCache(context, cache, cacheKey, response);
}

type UpstreamFetchResult =
  | { durationMs: number; ok: true; response: Response }
  | { durationMs: number; errorKind: "fetch-error" | "timeout"; ok: false };

async function fetchUpstream(url: string, apiKey: string, key: PharosVilleApiEndpointKey | PanelEndpointKey): Promise<UpstreamFetchResult> {
  const controller = new AbortController();
  const startedAt = Date.now();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, UPSTREAM_TIMEOUT_MS);
  try {
    const request = (async () => {
      const upstream = await fetch(url, {
        headers: {
          Accept: "application/json",
          "X-API-Key": apiKey,
        },
        redirect: "manual",
        signal: controller.signal,
      });
      // Consume under the same deadline: a successful header is not a complete response.
      const text = await upstream.text();
      const response = new Response(text || null, { status: upstream.status, statusText: upstream.statusText, headers: upstream.headers });
      return projectedResponse(response, key);
    })();
    const response = await Promise.race([
      request,
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })),
    ]);
    return { durationMs: Date.now() - startedAt, ok: true, response };
  } catch {
    return {
      durationMs: Date.now() - startedAt,
      errorKind: timedOut || controller.signal.aborted ? "timeout" : "fetch-error",
      ok: false,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

function logUpstreamFailure(context: PagesContext, endpointPath: string, failure: Extract<UpstreamFetchResult, { ok: false }>): void {
  console.error(JSON.stringify({
    source: "pharosville-api-proxy",
    event: failure.errorKind === "timeout" ? "upstream_timeout" : "upstream_fetch_failed",
    level: "error",
    status: 502,
    errorKind: failure.errorKind,
    durationMs: failure.durationMs,
    timeoutMs: UPSTREAM_TIMEOUT_MS,
    endpointPath,
    upstreamOrigin: REQUIRED_PHAROS_API_ORIGIN,
    ray: context.request.headers.get("cf-ray") ?? "",
    country: context.request.headers.get("cf-ipcountry") ?? "",
  }));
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
  const cached = await cache?.match(cacheKey).catch((error) => {
    reportEdgeCacheFailure("normal-read", error);
    return undefined;
  });
  if (hasCurrentProjectionEpoch(cached)) {
    return finish(withSecurityHeaders(conditionalResponse(context.request, cached), API_SECURITY_RESPONSE_HEADERS), { source: "cache" });
  }

  const lastGoodCacheKey = buildLastGoodCacheKey(epochUrl, CACHE_KEY_ORIGIN);
  // PoP SWR is only for the seven world-poll endpoints. On-demand panel readings
  // must stay synchronous so a 4xx answer is forwarded honestly instead of being
  // hidden behind a cached last-good copy (CONTRACTS.md).
  if (isWorldEndpoint(endpoint)) {
    const lastGood = await readLastGoodEdgeCache(cache, lastGoodCacheKey);
    if (lastGood && hasCurrentProjectionEpoch(lastGood.response)) {
      scheduleEdgeCacheRefresh(context, cache, cacheKey, lastGoodCacheKey, base, apiKey, endpoint, url);
      const stale = hasStaleWarning(lastGood.response.headers.get("warning"))
        || lastGoodAgeSeconds(lastGood) > endpoint.cacheTtlSec + SWR_FRESHNESS_GRACE_SEC;
      return finish(stale ? await staleLastGoodResponse(lastGood, true) : revalidatingLastGoodResponse(lastGood), { source: "cache" });
    }
  }

  const upstream = await fetchUpstream(buildUpstreamUrl(base, url), apiKey, endpoint.key);
  if (!upstream.ok) {
    logUpstreamFailure(context, endpoint.path, upstream);
    const fallback = await readLastGoodEdgeCache(cache, lastGoodCacheKey);
    return finish(fallback && hasCurrentProjectionEpoch(fallback.response)
      ? await staleLastGoodResponse(fallback)
      : jsonError("PharosVille API upstream request failed", 502), { source: "upstream", errorKind: upstream.errorKind, upstreamStatus: 502 });
  }

  // An upstream 5xx is the same outage from the visitor's side. A 4xx is not —
  // that is an answer about the request, and forwarding it stays honest.
  if (upstream.response.status >= 500) {
    const fallback = await readLastGoodEdgeCache(cache, lastGoodCacheKey);
    if (fallback && hasCurrentProjectionEpoch(fallback.response)) return finish(await staleLastGoodResponse(fallback), { source: "upstream", upstreamStatus: upstream.response.status });
    return finish(jsonError("PharosVille API upstream request failed", 502, retryAfterHeaders(upstream.response)), { source: "upstream", upstreamStatus: upstream.response.status });
  }

  const response = proxyResponseFor(upstream.response, endpoint.cacheTtlSec);
  if (!/\b(?:no-store|private)\b/i.test(response.headers.get("cache-control") ?? "")) {
    maybeStoreEdgeCache(context, cache, cacheKey, response);
    maybeStoreLastGoodEdgeCache(context, cache, lastGoodCacheKey, response);
  }
  return finish(withSecurityHeaders(conditionalResponse(context.request, response), API_SECURITY_RESPONSE_HEADERS), { source: "upstream", upstreamStatus: upstream.response.status });
}
