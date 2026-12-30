import { hasStaleWarning } from "../shared/lib/warning-header";

export interface PagesContextWithWaitUntil {
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export const BASE_SECURITY_RESPONSE_HEADERS = {
  "strict-transport-security": "max-age=31536000; includeSubDomains; preload",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "accelerometer=(), ambient-light-sensor=(), autoplay=(), battery=(), camera=(), clipboard-read=(), display-capture=(), document-domain=(), encrypted-media=(), fullscreen=(self), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(self), serial=(), sync-xhr=(), usb=(), web-share=(), xr-spatial-tracking=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
} as const;

export function withSecurityHeaders(
  response: Response,
  endpointHeaders: HeadersInit,
): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(BASE_SECURITY_RESPONSE_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  for (const [name, value] of new Headers(endpointHeaders)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

export function jsonErrorResponse(
  message: string,
  status: number,
  securityHeaders: HeadersInit,
  headers?: HeadersInit,
): Response {
  const init: ResponseInit = { status };
  if (headers) init.headers = headers;
  return withSecurityHeaders(Response.json({ error: message }, init), securityHeaders);
}

export function getEdgeCache(): EdgeCache | null {
  const maybeCaches = globalThis.caches as unknown as { default?: EdgeCache } | undefined;
  return maybeCaches?.default ?? null;
}

/**
 * Fixed token for an edge-cache write that did not land. Every such write is
 * best-effort, which is exactly why a swallowed rejection is dangerous: the
 * feature it backs — the rate limiter, the stale-on-error fallback — then looks
 * present and does nothing. Pages Functions logs are streamed, so a literal to
 * grep for in `wrangler pages deployment tail` is the whole observability story.
 */
export const EDGE_CACHE_FAILURE_EVENT = "PHAROSVILLE_EDGE_CACHE_FAILED";

export function reportEdgeCacheFailure(scope: string, error: unknown): void {
  console.error(`${EDGE_CACHE_FAILURE_EVENT} ${JSON.stringify({
    event: EDGE_CACHE_FAILURE_EVENT,
    scope,
    message: error instanceof Error ? error.message : String(error),
  })}`);
}

export function waitUntilOrVoid(
  context: PagesContextWithWaitUntil,
  promise: Promise<unknown>,
): void {
  if (context.waitUntil) {
    context.waitUntil(promise);
  } else {
    void promise;
  }
}

export function buildPathCacheKey(url: URL, origin: string): Request {
  return new Request(new URL(`${url.pathname}${url.search}`, origin).toString(), {
    method: "GET",
  });
}

export function isJsonResponse(response: Response): boolean {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  return contentType.includes("application/json") || contentType.includes("+json");
}

const AGE_DIRECTIVES: ReadonlySet<string> = new Set(["max-age", "s-maxage", "stale-while-revalidate", "stale-if-error"]);

/** Shared caches may not reuse these without asking the origin again, so no copy is kept: not for the TTL, not for 24 h. */
export function forbidsEdgeStorage(cacheControl: string | null): boolean {
  return /\b(?:no-store|no-cache|private)\b/i.test(cacheControl ?? "");
}

/**
 * Bounds every lifetime an upstream policy grants to `maxAgeSec`. With `grant`, a policy without a usable lifetime gets an
 * explicit `max-age`: a bare `public` would leave each cache to its own heuristic. A policy that forbids storage passes through.
 */
export function boundedCacheControl(cacheControl: string | null, maxAgeSec: number, grant: boolean): string {
  if (forbidsEdgeStorage(cacheControl)) return cacheControl ?? "";
  let hasLifetime = false;
  const directives = (cacheControl?.trim() || (grant ? "public" : "")).split(",").map((part) => part.trim()).filter(Boolean).flatMap((directive) => {
    const [name = "", value = ""] = directive.split("=").map((part) => part.trim());
    if (!AGE_DIRECTIVES.has(name.toLowerCase())) return [directive];
    const seconds = /^"?(\d+)"?$/.exec(value)?.[1];
    if (seconds === undefined) return [];
    if (/^(?:max-age|s-maxage)$/i.test(name)) hasLifetime = true;
    return [`${name}=${Math.min(Number(seconds), maxAgeSec)}`];
  });
  return [...directives, ...(hasLifetime || !grant ? [] : [`max-age=${maxAgeSec}`])].join(", ");
}

/**
 * `caches.default` drops every `1xx` Warning on the way in (RFC 7234 §4.3.4), so `Warning: 110` alone would come back
 * as a fresh copy. The private header carries it through storage; `restoreStaleWarning` turns it back on every read.
 */
export const STALE_MARKER_HEADER = "x-pharosville-stale";
export const STALE_WARNING = '110 - "Response is stale"';

function restoreStaleWarning(response: Response): Response {
  if (response.headers.get(STALE_MARKER_HEADER) !== "1") return response;
  const headers = new Headers(response.headers);
  headers.delete(STALE_MARKER_HEADER);
  if (!hasStaleWarning(headers.get("warning"))) headers.set("warning", STALE_WARNING);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function readEdgeCache(cache: EdgeCache | null, cacheKey: Request, scope: string): Promise<Response | undefined> {
  const response = await cache?.match(cacheKey).catch((error) => {
    reportEdgeCacheFailure(scope, error);
    return undefined;
  });
  return response && restoreStaleWarning(response);
}

/**
 * How long a last-good copy may stand in for live data. Past this, presenting
 * old markets as current is a worse answer than an honest error.
 */
export const LAST_GOOD_MAX_AGE_SEC = 24 * 60 * 60;

const LAST_GOOD_STORED_AT_HEADER = "x-pharosville-last-good-stored-at";
const LAST_GOOD_BASE_AGE_HEADER = "x-pharosville-last-good-base-age";

/**
 * Reserved prefix for the long-TTL copy, on the app's own origin. `caches.default`
 * is the store the CDN serves this zone from, and Cloudflare documents no support
 * for writing a key on a hostname the deployment does not serve — a rejected
 * `put` there would be swallowed and leave the fallback permanently empty while
 * looking present, which is worse than not having it. So the key stays in-zone
 * and the proxy refuses the prefix instead: `[[path]].ts` answers it `404` with
 * `no-store`, so a stray request can neither take the key with its own response
 * nor evict the copy. A hit would only ever hand back the same public JSON the
 * live endpoint already serves. Carries no credential either way.
 */
export const LAST_GOOD_CACHE_PATH_PREFIX = "/api/__last-good";

export function buildLastGoodCacheKey(url: URL, origin: string): Request {
  return new Request(
    new URL(`${LAST_GOOD_CACHE_PATH_PREFIX}${url.pathname}${url.search}`, origin).toString(),
    { method: "GET" },
  );
}

export interface EdgeCopy {
  body: string;
  headers: Headers;
}

const nowSeconds = (): number => Date.now() / 1000;

function lastGoodStoredAt(response: Response): number | null {
  const storedAt = Number(response.headers.get(LAST_GOOD_STORED_AT_HEADER));
  return Number.isFinite(storedAt) && storedAt > 0 ? storedAt : null;
}

function publicationTime(body: string): number | null {
  try {
    const updatedAt = (JSON.parse(body) as { _meta?: { updatedAt?: unknown } | null } | null)?._meta?.updatedAt;
    return typeof updatedAt === "number" && Number.isFinite(updatedAt) ? updatedAt : null;
  } catch {
    return null;
  }
}

/**
 * Another isolate stored a copy while this fetch was running. Finishing last does not make this answer the newer one, so
 * it replaces that copy only with a later publication time. Outside that race every answer is stored, which lets an
 * upstream correct a publication time it got wrong.
 */
async function supersededDuringFetch(cache: EdgeCache, lastGoodCacheKey: Request, body: string, fetchStartedAtSec: number): Promise<boolean> {
  const existing = await readEdgeCache(cache, lastGoodCacheKey, "last-good-read");
  if (!existing) return false;
  if ((lastGoodStoredAt(existing) ?? 0) <= fetchStartedAtSec) {
    void existing.body?.cancel();
    return false;
  }
  const published = publicationTime(body);
  const existingPublished = publicationTime(await existing.text());
  return published === null || existingPublished === null || published <= existingPublished;
}

/**
 * Stores the short-TTL copy and the 24 h copy a later outage will present as the answer. The caller has already
 * established that `copy` is a storable answer: a 200 whose JSON is the endpoint's own envelope.
 */
export async function storeEdgeCopies(
  cache: EdgeCache | null,
  cacheKey: Request,
  lastGoodCacheKey: Request,
  copy: EdgeCopy,
  fetchStartedAtSec: number,
): Promise<void> {
  if (!cache || await supersededDuringFetch(cache, lastGoodCacheKey, copy.body, fetchStartedAtSec)) return;
  const headers = new Headers(copy.headers);
  if (hasStaleWarning(headers.get("warning"))) headers.set(STALE_MARKER_HEADER, "1");
  const lastGoodHeaders = new Headers(headers);
  lastGoodHeaders.set("cache-control", `public, max-age=${LAST_GOOD_MAX_AGE_SEC}`);
  lastGoodHeaders.set(LAST_GOOD_STORED_AT_HEADER, nowSeconds().toFixed(3));
  lastGoodHeaders.set(LAST_GOOD_BASE_AGE_HEADER, String(Math.max(0, Number(headers.get("age")) || 0)));
  await Promise.all([
    cache.put(cacheKey, new Response(copy.body, { status: 200, headers }))
      .catch((error) => reportEdgeCacheFailure("normal-write", error)),
    cache.put(lastGoodCacheKey, new Response(copy.body, { status: 200, headers: lastGoodHeaders }))
      .catch((error) => reportEdgeCacheFailure("last-good-write", error)),
  ]);
}

/**
 * Once a refresh fails, the stored copy is no longer known-good. Stamping the copy itself shows every isolate the stale
 * warning without waiting for the grace window. A copy stored after this refresh began is a peer's success, not the one
 * that failed to refresh, so it is left alone.
 */
export async function markLastGoodStale(cache: EdgeCache | null, lastGoodCacheKey: Request, refreshStartedAtSec: number): Promise<void> {
  const response = await readEdgeCache(cache, lastGoodCacheKey, "last-good-read");
  if (!cache || !response) return;
  if (hasStaleWarning(response.headers.get("warning")) || (lastGoodStoredAt(response) ?? 0) > refreshStartedAtSec) {
    void response.body?.cancel();
    return;
  }
  const headers = new Headers(response.headers);
  headers.set("warning", STALE_WARNING);
  headers.set(STALE_MARKER_HEADER, "1");
  await cache.put(lastGoodCacheKey, new Response(response.body, { status: response.status, statusText: response.statusText, headers }))
    .catch((error) => reportEdgeCacheFailure("last-good-write", error));
}

export interface LastGoodEdgeEntry {
  response: Response;
  storedAgeSeconds: number;
  baseCacheAgeSeconds: number;
}

/**
 * Returns the last-good copy only while it is still inside the staleness cap.
 * An entry without a usable stamp is treated as absent rather than as fresh.
 */
export async function readLastGoodEdgeCache(
  cache: EdgeCache | null,
  cacheKey: Request,
): Promise<LastGoodEdgeEntry | null> {
  const response = await readEdgeCache(cache, cacheKey, "last-good-read");
  if (!response) return null;
  const storedAt = lastGoodStoredAt(response);
  if (storedAt === null) return null;
  const storedAgeSeconds = Math.max(0, Math.floor(nowSeconds() - storedAt));
  if (storedAgeSeconds > LAST_GOOD_MAX_AGE_SEC) return null;
  const baseCacheAgeSeconds = Math.max(0, Number(response.headers.get(LAST_GOOD_BASE_AGE_HEADER)) || 0);
  return { response, storedAgeSeconds, baseCacheAgeSeconds };
}
