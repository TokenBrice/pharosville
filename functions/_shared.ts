import { hasStaleWarning } from "../shared/lib/warning-header";

export interface PagesContextWithWaitUntil {
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete(request: Request): Promise<boolean>;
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
const EDGE_CACHE_FAILURE_EVENT = "PHAROSVILLE_EDGE_CACHE_FAILED";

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

/** The work's value, or null once `ms` has passed. The work itself keeps running. */
export async function settledWithin<T>(work: Promise<T>, ms: number): Promise<{ value: T } | null> {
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

/** Releases the stream behind a response nobody will read. */
export function discardBody(response: Response | undefined): void {
  void response?.body?.cancel().catch(() => {});
}

export function ifNoneMatch(request: Request, etag: string | null): boolean {
  const condition = request.headers.get("if-none-match")?.trim();
  if (!condition) return false;
  if (condition === "*") return true;
  if (!etag) return false;
  // Weak comparison. A comma inside a quoted opaque tag belongs to the tag.
  const target = etag.replace(/^W\//, "");
  for (const match of condition.matchAll(/(?:^|,)[ \t]*(?:W\/)?("[!#-~\x80-\xff]*")[ \t]*(?=,|$)/g)) {
    if (match[1] === target) return true;
  }
  return false;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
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
const STALE_MARKER_HEADER = "x-pharosville-stale";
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
const LAST_GOOD_MAX_AGE_SEC = 24 * 60 * 60;

const LAST_GOOD_STORED_AT_HEADER = "x-pharosville-last-good-stored-at";
const LAST_GOOD_BASE_AGE_HEADER = "x-pharosville-last-good-base-age";
const LAST_GOOD_SOURCE_AGE_HEADER = "x-pharosville-last-good-source-age";
const LAST_GOOD_PUBLISHED_AT_HEADER = "x-pharosville-last-good-published-at";

/** A cache write that never settles must not hold the refresh lock, or the writes behind it, for the life of the isolate. */
export const EDGE_WRITE_TIMEOUT_MS = 4_000;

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

/**
 * Names the one stored copy a refresh failed to replace. The generation is part of the key, so finding the entry is the
 * comparison: a marker written late, or by an older refresh, can only ever speak for its own generation. It sits under
 * the reserved last-good prefix, which the proxy refuses to serve.
 */
export function buildRefreshFailureCacheKey(lastGoodCacheKey: Request, generation: string): Request {
  const url = new URL(lastGoodCacheKey.url);
  const path = url.pathname.slice(LAST_GOOD_CACHE_PATH_PREFIX.length);
  url.pathname = `${LAST_GOOD_CACHE_PATH_PREFIX}/__refresh-failed/${encodeURIComponent(generation)}${path}`;
  return new Request(url.toString(), { method: "GET" });
}

export interface EdgeCopy {
  body: string;
  headers: Headers;
  /** `publicationTime` of the upstream payload, read before the projection drops any of its fields. */
  publishedAt: number | null;
}

const nowSeconds = (): number => Date.now() / 1000;

/** A header holding a non-negative number of seconds, else null. */
function headerSeconds(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  const seconds = raw === null || !raw.trim() ? NaN : Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function lastGoodStoredAt(response: Response): number | null {
  return headerSeconds(response.headers, LAST_GOOD_STORED_AT_HEADER) || null;
}

/** The write time alone is not enough: two isolates can store different answers in the same millisecond. */
export function lastGoodGeneration(headers: Headers): string {
  return `${headers.get(LAST_GOOD_STORED_AT_HEADER) ?? ""}:${headers.get("etag") ?? ""}`;
}

/** Epoch seconds the payload says it was published; the oldest wins where it names more than one. */
export function publicationTime(payload: unknown): number | null {
  const { _meta, updatedAt, builtAt } = (payload ?? {}) as { _meta?: { updatedAt?: unknown } | null; updatedAt?: unknown; builtAt?: unknown };
  const times = [_meta?.updatedAt, updatedAt, builtAt].filter((time): time is number => typeof time === "number" && Number.isFinite(time) && time > 0);
  return times.length > 0 ? Math.min(...times) : null;
}

interface PublicationTurn { run: Promise<void>; overtaken: boolean }
const publicationTurns = new Map<string, PublicationTurn>();

/**
 * Runs this isolate's writes for one endpoint one at a time, so each compares itself with a copy that has landed. A turn
 * that outlasts the write timeout is overtaken instead of awaited: its request may be gone and never settle it. The Cache
 * API has no conditional write, so between isolates the comparison is still only as good as the moment it was made.
 */
function publishInTurn(lastGoodCacheKey: Request, publish: (turn: PublicationTurn) => Promise<void>): Promise<void> {
  const key = lastGoodCacheKey.url;
  const previous = publicationTurns.get(key);
  const turn: PublicationTurn = { run: Promise.resolve(), overtaken: false };
  publicationTurns.set(key, turn);
  turn.run = (async () => {
    if (previous && !await settledWithin(previous.run.catch(() => {}), EDGE_WRITE_TIMEOUT_MS)) previous.overtaken = true;
    await publish(turn);
  })().finally(() => { if (publicationTurns.get(key) === turn) publicationTurns.delete(key); });
  return turn.run;
}

async function deleteEdgeCopies(cache: EdgeCache, keys: Request[]): Promise<void> {
  await Promise.all(keys.map(async (key) => {
    try { await cache.delete(key); }
    catch (error) { reportEdgeCacheFailure("edge-delete", error); }
  }));
}

/**
 * Another isolate stored a copy while this fetch was running. Finishing last does not make this answer the newer one, so
 * it replaces that copy only with a later publication time. Outside that race every answer is stored, which lets an
 * upstream correct a publication time it got wrong.
 */
async function supersededDuringFetch(cache: EdgeCache, lastGoodCacheKey: Request, publishedAt: number | null, fetchStartedAtSec: number): Promise<boolean> {
  const existing = await readEdgeCache(cache, lastGoodCacheKey, "last-good-read");
  if (!existing) return false;
  discardBody(existing);
  if ((lastGoodStoredAt(existing) ?? 0) <= fetchStartedAtSec) return false;
  const existingPublishedAt = headerSeconds(existing.headers, LAST_GOOD_PUBLISHED_AT_HEADER);
  return publishedAt === null || existingPublishedAt === null || publishedAt <= existingPublishedAt;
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
  if (!cache) return;
  await publishInTurn(lastGoodCacheKey, async (turn) => {
    if (await supersededDuringFetch(cache, lastGoodCacheKey, copy.publishedAt, fetchStartedAtSec) || turn.overtaken) return;
    const headers = new Headers(copy.headers);
    if (hasStaleWarning(headers.get("warning"))) headers.set(STALE_MARKER_HEADER, "1");
    const storedAt = nowSeconds();
    const age = headerSeconds(headers, "age") ?? 0;
    const lastGoodHeaders = new Headers(headers);
    lastGoodHeaders.set("cache-control", `public, max-age=${LAST_GOOD_MAX_AGE_SEC}`);
    lastGoodHeaders.set(LAST_GOOD_STORED_AT_HEADER, storedAt.toFixed(3));
    lastGoodHeaders.set(LAST_GOOD_BASE_AGE_HEADER, String(age));
    // Either source can date a reading, and a missing one is unknown rather than zero, so the older of the two stands.
    lastGoodHeaders.set(LAST_GOOD_SOURCE_AGE_HEADER, Math.max(
      (headerSeconds(headers, "x-data-age") ?? 0) + age,
      copy.publishedAt === null ? 0 : storedAt - copy.publishedAt,
    ).toFixed(3));
    if (copy.publishedAt !== null) lastGoodHeaders.set(LAST_GOOD_PUBLISHED_AT_HEADER, String(copy.publishedAt));
    await Promise.all([
      cache.put(cacheKey, new Response(copy.body, { status: 200, headers }))
        .catch((error) => reportEdgeCacheFailure("normal-write", error)),
      cache.put(lastGoodCacheKey, new Response(copy.body, { status: 200, headers: lastGoodHeaders }))
        .catch((error) => reportEdgeCacheFailure("last-good-write", error)),
    ]);
    // These landed after a later turn gave up on them and may have replaced its copies, so the next visitor fetches anew.
    if (turn.overtaken) await deleteEdgeCopies(cache, [cacheKey, lastGoodCacheKey]);
  });
}

/**
 * Upstream answered well but forbids keeping the answer, so an earlier copy must not go on standing in for it. A copy
 * stored after this fetch began is a peer's later word on that and stays.
 */
export async function dropEdgeCopies(cache: EdgeCache | null, cacheKey: Request, lastGoodCacheKey: Request, fetchStartedAtSec: number): Promise<void> {
  if (!cache) return;
  await publishInTurn(lastGoodCacheKey, async () => {
    const existing = await readEdgeCache(cache, lastGoodCacheKey, "last-good-read");
    if (!existing) return;
    discardBody(existing);
    if ((lastGoodStoredAt(existing) ?? 0) > fetchStartedAtSec) return;
    await deleteEdgeCopies(cache, [cacheKey, lastGoodCacheKey, buildRefreshFailureCacheKey(lastGoodCacheKey, lastGoodGeneration(existing.headers))]);
  });
}

/**
 * Once a refresh fails, the copy it set out to replace is no longer known-good. A marker beside the copy tells every
 * isolate without waiting for the grace window; the copy itself is never rewritten, so a slow marker cannot undo a peer's
 * success. It lasts as long as the copy it speaks for can.
 */
export async function markRefreshFailed(cache: EdgeCache | null, lastGoodCacheKey: Request, generation: string): Promise<void> {
  await cache?.put(buildRefreshFailureCacheKey(lastGoodCacheKey, generation), new Response(generation, {
    headers: { "cache-control": `public, max-age=${LAST_GOOD_MAX_AGE_SEC}` },
  })).catch((error) => reportEdgeCacheFailure("refresh-failure-write", error));
}

export interface LastGoodEdgeEntry {
  /** Carries `Warning: 110` when upstream sent it or a refresh of this very copy has failed. */
  response: Response;
  generation: string;
  storedAgeSeconds: number;
  baseCacheAgeSeconds: number;
  /** A conservative upper bound on the reading's age: what it was when stored, plus the time in this cache. */
  sourceAgeSeconds: number;
}

/**
 * Returns the last-good copy only while it is still inside the staleness cap.
 * An entry without a usable stamp is treated as absent rather than as fresh.
 */
export async function readLastGoodEdgeCache(
  cache: EdgeCache | null,
  cacheKey: Request,
): Promise<LastGoodEdgeEntry | null> {
  const stored = await readEdgeCache(cache, cacheKey, "last-good-read");
  if (!stored) return null;
  const storedAt = lastGoodStoredAt(stored);
  const storedAgeSeconds = storedAt === null ? Infinity : Math.max(0, Math.floor(nowSeconds() - storedAt));
  if (storedAgeSeconds > LAST_GOOD_MAX_AGE_SEC) {
    discardBody(stored);
    return null;
  }
  const generation = lastGoodGeneration(stored.headers);
  const failure = await readEdgeCache(cache, buildRefreshFailureCacheKey(cacheKey, generation), "refresh-failure-read");
  discardBody(failure);
  const headers = new Headers(stored.headers);
  if (failure) headers.set("warning", STALE_WARNING);
  const baseCacheAgeSeconds = headerSeconds(headers, LAST_GOOD_BASE_AGE_HEADER) ?? 0;
  // Copies stored before the source age was kept still have the two reported ages.
  const initialAge = headerSeconds(headers, LAST_GOOD_SOURCE_AGE_HEADER) ?? (headerSeconds(headers, "x-data-age") ?? 0) + baseCacheAgeSeconds;
  return {
    response: new Response(stored.body, { status: stored.status, statusText: stored.statusText, headers }),
    generation,
    storedAgeSeconds,
    baseCacheAgeSeconds,
    sourceAgeSeconds: initialAge + storedAgeSeconds,
  };
}
