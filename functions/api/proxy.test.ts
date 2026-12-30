import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHAROSVILLE_API_CLIENT_ENDPOINTS } from "../../shared/lib/pharosville-api-client-contract";
import { RUNTIME_ACTIVE_IDS } from "../../shared/lib/stablecoins/runtime-active-ids";
import { CRON_INTERVALS_CLIENT } from "../../shared/lib/cron-intervals-client";
import {
  PHAROSVILLE_PROXY_BLOCKED_VARIANTS,
  PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS,
  type PharosVilleSmokeBlockedVariant,
} from "../../shared/lib/pharosville-smoke-matrix";
import { PHAROSVILLE_ENDPOINT_PATHS, PHAROSVILLE_ENDPOINT_REGISTRY, PHAROSVILLE_PROJECTION_EPOCH } from "../../shared/lib/pharosville-endpoint-registry";
import { endpointProjector, type ProjectionJson } from "./_project";
import type { PharosVilleApiEndpointKey } from "../../shared/types/pharosville-endpoint-keys";
import { PHAROSVILLE_API_PAYLOAD_SCHEMAS } from "../../shared/types/pharosville";
import { sanitizePayload } from "../../src/harbour/data/fetch";
import { panelUpstreamFixtures, PANEL_COIN_ID } from "../../src/harbour/__fixtures__/panels";
import { PHAROSVILLE_PANEL_ENDPOINT_KEYS, PHAROSVILLE_PANEL_ENDPOINT_REGISTRY, panelEndpointPath } from "../../shared/lib/pharosville-panel-endpoints";
import { panelEndpointProjector } from "./_project-panels";
import { buildRefreshFailureCacheKey, lastGoodGeneration, storeEdgeCopies, type EdgeCopy } from "../_shared";
import { PHAROSVILLE_PANEL_SCHEMAS } from "../../shared/types/pharosville-panels";

type OnRequest = typeof import("./[[path]]").onRequest;
/** A module instance is an isolate: its single-flight and cooldown state must not reach the next test. */
const newIsolate = async (): Promise<OnRequest> => {
  vi.resetModules();
  return (await import("./[[path]]")).onRequest;
};
let onRequest: OnRequest;
beforeEach(async () => { onRequest = await newIsolate(); });

function makeContext(url: string, init?: {
  env?: Record<string, string | undefined>;
  headers?: HeadersInit;
  method?: string;
  waitUntilPromises?: Promise<unknown>[];
}) {
  const requestInit: RequestInit = {
    method: init?.method ?? "GET",
  };
  if (init?.headers) requestInit.headers = init.headers;
  return {
    request: new Request(url, requestInit),
    env: {
      PHAROS_API_BASE: "https://api.pharos.watch",
      PHAROS_API_KEY: "test-proxy-key",
      ...init?.env,
    },
    params: {},
    ...(init?.waitUntilPromises
      ? { waitUntil: (promise: Promise<unknown>) => init.waitUntilPromises?.push(promise) }
      : {}),
  };
}

const EPOCH = PHAROSVILLE_PROJECTION_EPOCH;
const EPOCH_ETAG_RE = new RegExp(`^"${EPOCH}-[a-f0-9]{64}"$`);
const EPOCH_ETAG_PREFIX_RE = new RegExp(`^"${EPOCH}-`);
const STATIC_PERMISSIONS_POLICY = readFileSync(resolve(__dirname, "../../public/_headers"), "utf8")
  .match(/^\s*Permissions-Policy:\s*(.+)$/m)?.[1]?.trim();

const epochCacheUrl = (url: string) => url.replace("/api/", `/api/__projection/${EPOCH}/api/`);
const lastGoodCacheUrl = (url: string) => {
  const projected = new URL(epochCacheUrl(url));
  return `https://pharosville.pharos.watch/api/__last-good${projected.pathname}${projected.search}`;
};

/** Where a failed refresh of the last-good copy now in `cache` is recorded. */
const failureCacheUrl = (cache: MemoryEdgeCache, url: string) => (
  buildRefreshFailureCacheKey(new Request(lastGoodCacheUrl(url)), lastGoodGeneration(cache.responses.get(lastGoodCacheUrl(url))!.headers)).url
);

class MemoryEdgeCache {
  readonly putUrls: string[] = [];
  readonly responses = new Map<string, Response>();

  async match(request: Request): Promise<Response | undefined> {
    return this.responses.get(request.url)?.clone();
  }

  /** Drops `1xx` warnings on the way in, as `caches.default` does (functions/workerd-contract.test.ts). */
  async put(request: Request, response: Response): Promise<void> {
    this.putUrls.push(request.url);
    const headers = new Headers(response.headers);
    if (/^\s*1\d\d/.test(headers.get("warning") ?? "")) headers.delete("warning");
    this.responses.set(request.url, new Response(await response.text(), { status: response.status, statusText: response.statusText, headers }));
  }

  async delete(request: Request): Promise<boolean> {
    return this.responses.delete(request.url);
  }
}

/** Holds the first `put` whose URL matches until `release`, after the caller has already decided to write. */
class PausableEdgeCache extends MemoryEdgeCache {
  private held: { matches: (url: string) => boolean; reached: () => void; gate: Promise<void> } | null = null;

  pausePut(matches: (url: string) => boolean): { reached: Promise<void>; release: () => void } {
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    const arrival = new Promise<void>((done) => { reached = done; });
    this.held = { matches, reached, gate };
    return { reached: arrival, release };
  }

  override async put(request: Request, response: Response): Promise<void> {
    const held = this.held;
    if (held?.matches(request.url)) {
      this.held = null;
      held.reached();
      await held.gate;
    }
    return super.put(request, response);
  }
}

/** The smallest body each endpoint's envelope check accepts. */
const MINIMAL_PAYLOADS = {
  stablecoins: { peggedAssets: [] },
  chains: { chains: [] },
  stability: { history: [] },
  pegSummary: { coins: [] },
  stress: { signals: {} },
  safetyGrades: { grades: [] },
  mintBurn: { hourly: [] },
  depegEvents: { events: [] },
  stablecoinReserves: { stablecoinId: PANEL_COIN_ID },
  dexLiquidity: { [PANEL_COIN_ID]: {} },
};
const ALL_ENDPOINTS = [
  ...PHAROSVILLE_API_CLIENT_ENDPOINTS.map(({ key, path }) => ({ key, path })),
  ...PHAROSVILLE_PANEL_ENDPOINT_KEYS.map((key) => ({ key, path: panelEndpointPath(key, PANEL_COIN_ID)! })),
];
const PUBLISHED_JUST_NOW = Math.floor(Date.now() / 1_000);
const generationBody = (generation: string, updatedAt = PUBLISHED_JUST_NOW) => ({ _meta: { generation, updatedAt }, peggedAssets: [] });

async function expireLastGood(cache: MemoryEdgeCache, url: string, storedAgeSeconds = 3_600): Promise<void> {
  const key = lastGoodCacheUrl(url);
  const stored = await cache.match(new Request(key));
  if (!stored) return;
  const headers = new Headers(stored.headers);
  headers.set("x-pharosville-last-good-stored-at", String(Math.max(1, Math.floor(Date.now() / 1_000) - storedAgeSeconds)));
  await cache.put(new Request(key), new Response(await stored.text(), {
    status: stored.status,
    statusText: stored.statusText,
    headers,
  }));
}

function installEdgeCache(cache: MemoryEdgeCache): void {
  vi.stubGlobal("caches", { default: cache });
}

function isMethodBlockedVariant(
  variant: PharosVilleSmokeBlockedVariant,
): variant is PharosVilleSmokeBlockedVariant & { init: { method: "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" } } {
  return Boolean(variant.init?.method);
}

const PROXY_BLOCKED_METHOD_VARIANTS = PHAROSVILLE_PROXY_BLOCKED_VARIANTS.filter(isMethodBlockedVariant);
const PROXY_BLOCKED_QUERY_VARIANTS = PHAROSVILLE_PROXY_BLOCKED_VARIANTS.filter((variant) => !variant.init);
const UNLISTED_API_PATH = PROXY_BLOCKED_QUERY_VARIANTS.find((variant) => variant.path === "/api/health")?.path ?? "/api/health";
const NON_EXACT_ENDPOINT_QUERY_VARIANTS = PROXY_BLOCKED_QUERY_VARIANTS
  .filter((variant) => variant.path !== UNLISTED_API_PATH)
  .map((variant) => variant.path);


const projectionMeta = { updatedAt: 1_700_000_000, ageSeconds: 5, status: "degraded", warning: "fixture", dependencies: { test: { updatedAt: null, status: "unavailable" } } };
const projectionFixtures: Array<{ key: PharosVilleApiEndpointKey; input: ProjectionJson; expected: ProjectionJson }> = [
  {
    key: "stablecoins",
    input: {
      _meta: projectionMeta,
      fxFallbackRates: { USD: 1 },
      peggedAssets: [
        { id: "live-unregistered", name: "Fixture", symbol: "FIX", pegType: "peggedUSD", chains: ["Ethereum", "Unknown"], circulating: { peggedUSD: 100 }, circulatingPrevDay: { peggedUSD: 90 }, circulatingPrevWeek: null, circulatingPrevMonth: { peggedUSD: 70 }, chainCirculating: { Ethereum: { current: 100, circulatingPrevDay: 90 }, Unknown: { current: null }, Missing: null }, price: 1, geckoId: "fixture" },
        { id: "frozen-fixture", name: "Frozen Fixture", symbol: "FRZ", pegType: "peggedUSD", chains: ["Ethereum"], circulating: { peggedUSD: 0 }, circulatingPrevDay: null, circulatingPrevWeek: null, circulatingPrevMonth: null, chainCirculating: { Ethereum: { current: 0 } }, frozen: true, frozenAt: "2026-06-01", price: null },
      ],
    },
    expected: {
      _meta: projectionMeta,
      peggedAssets: [
        { id: "live-unregistered", name: "Fixture", symbol: "FIX", pegType: "peggedUSD", chains: ["Ethereum", "Unknown"], circulating: { peggedUSD: 100 }, circulatingPrevDay: { peggedUSD: 90 }, circulatingPrevWeek: null, circulatingPrevMonth: { peggedUSD: 70 }, chainCirculating: { Ethereum: { current: 100 }, Unknown: { current: null }, Missing: null } },
        { id: "frozen-fixture", name: "Frozen Fixture", symbol: "FRZ", pegType: "peggedUSD", chains: ["Ethereum"], circulating: { peggedUSD: 0 }, circulatingPrevDay: null, circulatingPrevWeek: null, circulatingPrevMonth: null, chainCirculating: { Ethereum: { current: 0 } }, frozen: true },
      ],
    },
  },
  {
    key: "chains",
    input: { _meta: projectionMeta, globalTotalUsd: 100, globalChange7dPct: -2, chains: [{ id: "ethereum", name: "Ethereum", totalUsd: 100, healthScore: null, change24hPct: 1, change7dPct: -2, change30dPct: null, healthFactors: { quality: 1 }, topStablecoins: [] }] },
    expected: { _meta: projectionMeta, globalChange7dPct: -2, chains: [{ id: "ethereum", name: "Ethereum", totalUsd: 100, healthScore: null, change24hPct: 1, change7dPct: -2, change30dPct: null, healthFactors: { quality: 1 } }] },
  },
  {
    key: "stability",
    input: { _meta: projectionMeta, current: { score: 80, band: "STEADY", avg24h: 79, components: { severity: 5, breadth: 3, stressBreadth: 2, trend: -10, extra: 999 }, contributors: [], computedAt: 100 }, history: [...Array.from({ length: 40 }, (_, i) => ({ date: 40 - i, score: 80 + i / 10, band: "STEADY", methodologyVersion: "v9" })), { date: 100, score: null }], methodology: {} },
    expected: { _meta: projectionMeta, current: { score: 80, band: "STEADY", avg24h: 79, components: { severity: 5, breadth: 3, stressBreadth: 2, trend: -10 }, contributors: [], computedAt: 100 }, history: Array.from({ length: 30 }, (_, i) => ({ date: i + 11, score: 80 + (29 - i) / 10, band: "STEADY", methodologyVersion: "v9" })), methodology: {} },
  },
  {
    key: "pegSummary",
    input: { _meta: projectionMeta, coins: [{ id: "fixture", currentDeviationBps: null, activeDepeg: false, pegScore: null, pegReference: { valueUsd: 1, source: "median", contributorCount: 3, internal: true }, symbol: "FIX" }, { id: "unknown", currentDeviationBps: null, activeDepeg: false, pegScore: null, pegReference: null }], methodology: {}, summary: null },
    expected: { _meta: projectionMeta, methodology: {}, coins: [{ id: "fixture", currentDeviationBps: null, activeDepeg: false, pegScore: null, pegReference: { valueUsd: 1, source: "median", contributorCount: 3 } }, { id: "unknown", currentDeviationBps: null, activeDepeg: false, pegScore: null, pegReference: null }] },
  },
  {
    key: "stress",
    input: { _meta: projectionMeta, updatedAt: 100, signals: { fixture: { score: 0, band: "UNKNOWN", computedAt: 100, signals: {} }, missing: null } },
    expected: { _meta: projectionMeta, updatedAt: 100, signals: { fixture: { score: 0, band: "UNKNOWN" }, missing: null } },
  },
  {
    key: "mintBurn",
    input: { _meta: projectionMeta, gauge: { score: null }, hourly: [{ hourTs: 100, netFlowUsd: null, mintVolumeUsd: 0, burnVolumeUsd: 0, valuation: "partial" }, { hourTs: 200, netFlowUsd: 10, mintVolumeUsd: 20, burnVolumeUsd: 10 }], scope: { chainIds: ["ethereum"], label: "Scope" }, coins: [{ stablecoinId: "fixture", mintVolume24hUsd: 0, burnVolume24hUsd: 0, netFlow24hUsd: null, netFlow7dUsd: null, netFlow30dUsd: 100, coverage: { status: "partial-history", isPartial: true }, valuation: { window24h: { completeness: "partial" } } }] },
    expected: { _meta: projectionMeta, gauge: { score: null }, hourly: [{ hourTs: 100, netFlowUsd: null, mintVolumeUsd: 0, burnVolumeUsd: 0, valuation: "partial" }, { hourTs: 200, netFlowUsd: 10, mintVolumeUsd: 20, burnVolumeUsd: 10 }], scope: { chainIds: ["ethereum"] }, coins: [{ stablecoinId: "fixture", mintVolume24hUsd: 0, burnVolume24hUsd: 0, netFlow24hUsd: null, netFlow7dUsd: null, coverage: { status: "partial-history", isPartial: true }, valuation: { window24h: { completeness: "partial" } } }] },
  },
];
describe("PharosVille API proxy", () => {
  beforeEach(() => { vi.spyOn(console, "log").mockImplementation(() => {}); });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(PHAROSVILLE_PANEL_ENDPOINT_KEYS)("projects/caches/conditionally serves the canonical %s panel path", async (key) => {
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    const waitUntilPromises: Promise<unknown>[] = [];
    const path = panelEndpointPath(key, PANEL_COIN_ID)!;
    const input = panelUpstreamFixtures()[key];
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(input, {
      headers: { etag: '"upstream"', "cache-control": "public, max-age=86400", "x-data-age": "60" },
    }));
    const first = await onRequest(makeContext(`https://pharosville.pharos.watch${path}`, { waitUntilPromises }));
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body).toEqual(panelEndpointProjector(key)(input));
    expect(PHAROSVILLE_PANEL_SCHEMAS[key].safeParse(body).success).toBe(true);
    expect(first.headers.get("cache-control")).toBe(`public, max-age=${PHAROSVILLE_PANEL_ENDPOINT_REGISTRY[key].cacheTtlSec}`);
    expect(first.headers.get("etag")).toMatch(EPOCH_ETAG_RE);
    expect(first.headers.get("x-content-type-options")).toBe("nosniff");
    expect(first.headers.get("x-api-key")).toBeNull();
    expect(JSON.stringify(body)).not.toContain("test-proxy-key");
    await Promise.all(waitUntilPromises);
    const second = await onRequest(makeContext(`https://pharosville.pharos.watch${path}`, { headers: { "if-none-match": first.headers.get("etag")! } }));
    expect(second.status).toBe(304);
    expect(second.body).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    expect(cache.putUrls.every((url) => url.includes(`/__projection/${EPOCH}/`) && !url.includes("test-proxy-key"))).toBe(true);
  });

  it.each(PHAROSVILLE_PANEL_ENDPOINT_KEYS)("keeps %s panel 4xx honest and demotes 5xx to Warning-110 last-good", async (key) => {
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    const waitUntilPromises: Promise<unknown>[] = [];
    const url = `https://pharosville.pharos.watch${panelEndpointPath(key, PANEL_COIN_ID)!}`;
    const request = vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => Response.json(panelUpstreamFixtures()[key], { headers: { "x-data-age": "60" } }));
    const first = await onRequest(makeContext(url, { waitUntilPromises }));
    const firstBody = await first.json();
    await Promise.all(waitUntilPromises);
    cache.responses.delete(epochCacheUrl(url));

    // The last-good copy stays warm, but on-demand panel readings never use PoP SWR:
    // an upstream 4xx must remain a foreground answer about the request.
    request.mockResolvedValueOnce(Response.json({ error: "bad request" }, { status: 400 }));
    expect((await onRequest(makeContext(url))).status).toBe(400);
    request.mockResolvedValueOnce(Response.json({ error: "missing" }, { status: 404 }));
    expect((await onRequest(makeContext(url))).status).toBe(404);

    request.mockResolvedValueOnce(Response.json({ error: "outage" }, { status: 503 }));
    const fallbackWaitUntil: Promise<unknown>[] = [];
    const fallback = await onRequest(makeContext(url, { headers: { "if-none-match": first.headers.get("etag")! }, waitUntilPromises: fallbackWaitUntil }));
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("warning")).toContain("110");
    expect(fallback.headers.get("cache-control")).toBe("no-store");
    expect(fallback.headers.get("x-pharos-revalidating")).toBeNull();
    expect(await fallback.json()).toEqual(firstBody);
    await Promise.all(fallbackWaitUntil);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it.each(projectionFixtures)("preserves the complete $key world and panel fixture", ({ key, input, expected }) => {
    const original = structuredClone(input);
    const result = endpointProjector(key)(input);
    expect(result).toEqual(expected);
    expect(input).toEqual(original);
    expect(PHAROSVILLE_API_PAYLOAD_SCHEMAS[key].safeParse(result).success).toBe(true);
    expect(() => sanitizePayload(key, structuredClone(result))).not.toThrow();
    expect(endpointProjector(key)(result)).toEqual(result);
  });

  it("retains stability's structural history when there is no current reading", () => {
    expect(endpointProjector("stability")({ current: null, history: [], _meta: null, methodology: {} }))
      .toEqual({ current: null, history: [], _meta: null, methodology: {} });
  });

  it.each(["strong", "weak", "list", "wildcard", "mismatch"])("honours %s GET validators on projected misses and cache hits", async (kind) => {
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    const waitUntilPromises: Promise<unknown>[] = [];
    const url = "https://pharosville.pharos.watch/api/chains";
    const fixture = projectionFixtures.find((entry) => entry.key === "chains")!;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(fixture.input, {
      headers: { etag: '"upstream"', "x-data-age": "12", age: "7", warning: '199 - "fixture"', "cache-control": "public, max-age=60" },
    }));
    const first = await onRequest(makeContext(url, { waitUntilPromises }));
    const etag = first.headers.get("etag")!;
    await Promise.all(waitUntilPromises);
    const condition = kind === "strong" ? etag : kind === "weak" ? `W/${etag}` : kind === "list" ? `"other", W/${etag}` : kind === "wildcard" ? "*" : '"different"';
    for (const cached of [true, false]) {
      if (!cached) cache.responses.clear();
      const response = await onRequest(makeContext(url, { headers: { "if-none-match": condition }, waitUntilPromises }));
      expect(response.status).toBe(kind === "mismatch" ? 200 : 304);
      expect(response.headers.get("etag")).toBe(etag);
      expect(response.headers.get("x-data-age")).toBe("12");
      expect(response.headers.get("age")).toBe("7");
      expect(response.headers.get("warning")).toBe(cached ? null : '199 - "fixture"');
      expect(response.headers.get("cache-control")).toBe("public, max-age=60");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      if (kind !== "mismatch") {
        expect(response.body).toBeNull();
        expect(await response.text()).toBe("");
      } else await expect(response.json()).resolves.toEqual(fixture.expected);
      await Promise.all(waitUntilPromises);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Cache always stores the complete 200 body, never the conditional 304.
    expect((await cache.match(new Request(epochCacheUrl(url))))?.status).toBe(200);
  });

  it("derives validators from projected bytes rather than upstream ETags", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const bodies = [
      { chains: [], globalChange7dPct: 1, extra: "a" },
      { chains: [], globalChange7dPct: 1, extra: "b" },
      { chains: [], globalChange7dPct: 2, extra: "b" },
    ];
    const tags: Array<string | null> = [];
    for (const body of bodies) {
      fetchMock.mockResolvedValueOnce(Response.json(body, { headers: { etag: 'W/"unchanged-upstream"' } }));
      const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/chains"));
      tags.push(response.headers.get("etag"));
    }
    expect(tags[0]).toMatch(EPOCH_ETAG_RE);
    expect(tags[1]).toBe(tags[0]);
    expect(tags[2]).not.toBe(tags[0]);
  });

  it("ignores old cached representations and fetches the new contract", async () => {
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    const fixture = projectionFixtures.find((entry) => entry.key === "chains")!;
    const url = "https://pharosville.pharos.watch/api/chains";
    await cache.put(new Request(url), Response.json(fixture.input, { headers: { etag: '"old-upstream"', "x-data-age": "9" } }));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(fixture.input));
    const response = await onRequest(makeContext(url, { headers: { "if-none-match": '"old-upstream"' } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toMatch(EPOCH_ETAG_RE);
    await expect(response.json()).resolves.toEqual(fixture.expected);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(["fetch-error", "5xx"].flatMap((failure) => (
    ["strong", "weak", "list", "wildcard"].map((validator) => ({ failure, validator }))
  )))("sends the full stale body after $failure with a $validator validator without counting Age twice", async ({ failure, validator }) => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const url = "https://pharosville.pharos.watch/api/chains";
    const fixture = projectionFixtures.find((entry) => entry.key === "chains")!;
    const waitUntilPromises: Promise<unknown>[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(fixture.input, { headers: { "x-data-age": "12", age: "7" } }));
    const first = await onRequest(makeContext(url, { waitUntilPromises }));
    await Promise.all(waitUntilPromises);
    cache.responses.delete(epochCacheUrl(url));
    const lastGoodUrl = lastGoodCacheUrl("https://pharosville.pharos.watch/api/chains");
    const stored = (await cache.match(new Request(lastGoodUrl)))!;
    const headers = new Headers(stored.headers);
    headers.set("age", "3600");
    headers.set("x-pharosville-last-good-stored-at", String(Math.floor(Date.now() / 1000) - 3600));
    await cache.put(new Request(lastGoodUrl), new Response(stored.body, { headers }));
    if (failure === "fetch-error") fetchMock.mockRejectedValueOnce(new Error("upstream down"));
    else fetchMock.mockResolvedValueOnce(Response.json({ error: "upstream unavailable" }, { status: 503 }));
    const etag = first.headers.get("etag")!;
    const condition = validator === "strong" ? etag : validator === "weak" ? `W/${etag}` : validator === "list" ? `"other", W/${etag}` : "*";
    const refreshPromises: Promise<unknown>[] = [];
    const response = await onRequest(makeContext(url, { headers: { "if-none-match": condition }, waitUntilPromises: refreshPromises }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(fixture.expected);
    expect(response.headers.get("etag")).toBe(etag);
    expect(response.headers.get("warning")).toBe('110 - "Response is stale"');
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(Number(response.headers.get("x-data-age")) + Number(response.headers.get("age"))).toBe(3619);
    expect(response.headers.get("x-pharosville-last-good-base-age")).toBeNull();
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await Promise.all(refreshPromises);
  });

  it("keeps the proxy allowlist in sync with the lightweight PharosVille API client contract", () => {
    expect(PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS).toEqual(
      PHAROSVILLE_API_CLIENT_ENDPOINTS.map((endpoint) => endpoint.path),
    );
    expect(PHAROSVILLE_ENDPOINT_PATHS).toEqual(PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS);
  });

  it("caches on-demand reserves on the four-hour reserve producer's cadence", () => {
    expect(CRON_INTERVALS_CLIENT["sync-live-reserves"]).toBe(4 * 3600);
    expect(PHAROSVILLE_PANEL_ENDPOINT_REGISTRY.stablecoinReserves.cacheTtlSec).toBe(4 * 3600);
  });

  it.each(PHAROSVILLE_API_CLIENT_ENDPOINTS)("proxies the allowed endpoint $path", async ({ key, path: endpointPath }) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(MINIMAL_PAYLOADS[key]), {
        status: 200,
        statusText: "OK",
        headers: {
          "cache-control": "public, max-age=60",
          "content-type": "application/json",
          etag: "\"fixture\"",
          "retry-after": "15",
          warning: "199 proxy fixture",
          "x-data-age": "12",
        },
      }),
    );

    const response = await onRequest(makeContext(`https://pharosville.pharos.watch${endpointPath}`));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("etag")).toMatch(EPOCH_ETAG_RE);
    expect(response.headers.get("retry-after")).toBe("15");
    expect(response.headers.get("warning")).toBe("199 proxy fixture");
    expect(response.headers.get("x-data-age")).toBe("12");
    expect(response.headers.get("x-pharosville-proxy")).toBe("1");
    // The deploy verifier checks API responses against the same policy as the
    // static pages; a Function that drifts from `public/_headers` fails the deploy.
    expect(STATIC_PERMISSIONS_POLICY).toBeTruthy();
    expect(response.headers.get("permissions-policy")).toBe(STATIC_PERMISSIONS_POLICY);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.pharos.watch${endpointPath}`,
      expect.objectContaining({
        headers: {
          Accept: "application/json",
          "X-API-Key": "test-proxy-key",
        },
        redirect: "manual",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("stores successful JSON responses in the edge cache using a path-only cache key", async () => {
    const cache = new MemoryEdgeCache();
    const waitUntilPromises: Promise<unknown>[] = [];
    installEdgeCache(cache);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ peggedAssets: [] }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-data-age": "5",
        },
      }),
    );

    const response = await onRequest(makeContext("https://preview.example.com/api/stablecoins", {
      waitUntilPromises,
    }));
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=900");
    expect(cache.putUrls).toEqual([
      epochCacheUrl("https://pharosville.pharos.watch/api/stablecoins"),
      lastGoodCacheUrl("https://pharosville.pharos.watch/api/stablecoins"),
    ]);
    expect(cache.putUrls.join(" ")).not.toContain("test-proxy-key");
    await expect(cache.match(new Request(epochCacheUrl("https://pharosville.pharos.watch/api/stablecoins"))))
      .resolves.toBeInstanceOf(Response);
  });

  it("serves edge cache hits without calling upstream", async () => {
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    await cache.put(
      new Request(epochCacheUrl("https://pharosville.pharos.watch/api/stablecoins")),
      new Response(JSON.stringify({ cached: true }), {
        status: 200,
        headers: {
          "cache-control": "public, max-age=600",
          "content-type": "application/json",
          "x-pharosville-proxy": "1",
          etag: `"${EPOCH}-fixture"`,
        },
      }),
    );
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ cached: true });
    expect(response.headers.get("x-pharosville-proxy")).toBe("1");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not cache non-200 or non-JSON upstream responses", async () => {
    const cache = new MemoryEdgeCache();
    const waitUntilPromises: Promise<unknown>[] = [];
    installEdgeCache(cache);
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "upstream unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("plain text", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
      );

    const non200 = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins", {
      waitUntilPromises,
    }));
    const nonJson = await onRequest(makeContext("https://pharosville.pharos.watch/api/chains", {
      waitUntilPromises,
    }));
    await Promise.all(waitUntilPromises);

    expect(non200.status).toBe(502);
    expect(nonJson.status).toBe(502);
    expect(await nonJson.text()).not.toContain("plain text");
    expect(cache.putUrls).toEqual([]);
  });

  it.each([500, 502, 503])("normalizes upstream HTTP %s without a last-good copy to 502", async (status) => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "upstream failed" }), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins"));
    expect(response.status).toBe(502);
    expect(response.headers.get("warning")).toBeNull();
    await expect(response.json()).resolves.toEqual({ error: "PharosVille API upstream request failed" });
    expect(cache.putUrls).toEqual([]);
  });

  it("preserves upstream Retry-After when a 503 is normalized to 502", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    installEdgeCache(new MemoryEdgeCache());
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "upstream unavailable" }), {
        status: 503,
        headers: { "content-type": "application/json", "retry-after": "45" },
      }),
    );
    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins"));
    expect(response.status).toBe(502);
    expect(response.headers.get("retry-after")).toBe("45");
    expect(response.headers.get("warning")).toBeNull();
  });

  it("keeps the server-side API key out of responses and edge cache keys", async () => {
    const cache = new MemoryEdgeCache();
    const waitUntilPromises: Promise<unknown>[] = [];
    installEdgeCache(cache);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ peggedAssets: [] }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": "session=leak",
          "x-api-key": "test-proxy-key",
        },
      }),
    );

    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins", {
      waitUntilPromises,
    }));
    const body = await response.text();
    await Promise.all(waitUntilPromises);

    expect(body).not.toContain("test-proxy-key");
    expect(response.headers.get("x-api-key")).toBeNull();
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(cache.putUrls).toEqual([
      epochCacheUrl("https://pharosville.pharos.watch/api/stablecoins"),
      lastGoodCacheUrl("https://pharosville.pharos.watch/api/stablecoins"),
    ]);
    expect(cache.putUrls.join(" ")).not.toContain("test-proxy-key");
    const lastGood = await cache.match(new Request(lastGoodCacheUrl("https://pharosville.pharos.watch/api/stablecoins")));
    expect(await lastGood?.text()).not.toContain("test-proxy-key");
    expect([...lastGood!.headers.keys()]).not.toContain("x-api-key");
  });

  it("rejects unlisted API paths before upstream fetch", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await onRequest(makeContext(`https://pharosville.pharos.watch${UNLISTED_API_PATH}`));

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();

  });

  it.each(NON_EXACT_ENDPOINT_QUERY_VARIANTS)("rejects non-exact endpoint query %s before upstream fetch", async (endpointPath) => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await onRequest(makeContext(`https://pharosville.pharos.watch${endpointPath}`));

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(PROXY_BLOCKED_METHOD_VARIANTS.map((variant) => variant.init.method))("rejects %s requests with 405", async (method) => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins", { method }));

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { name: "base", env: { PHAROS_API_BASE: undefined } },
    { name: "API key", env: { PHAROS_API_KEY: undefined } },
    { name: "blank base", env: { PHAROS_API_BASE: "" } },
    { name: "blank API key", env: { PHAROS_API_KEY: "  " } },
  ])("fails closed when the Pages $name env is missing", async ({ env }) => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins", {
      env,
    }));

    expect(response.status).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "http://api.pharos.watch",
    "https://www.api.pharos.watch",
    "https://api.pharos.watch.evil.example",
    "https://api.pharos.watch.",
    "https://user@api.pharos.watch",
    "https://api-key:secret@api.pharos.watch",
    "https://api.pharos.watch:443",
    "https://api.pharos.watch/",
    "https://api.pharos.watch/v1",
    "https://api.pharos.watch?debug=1",
    "https://api.pharos.watch#fragment",
  ])("rejects invalid PHAROS_API_BASE %s before attaching the API key", async (base) => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins", {
      env: { PHAROS_API_BASE: base },
    }));

    expect(response.status).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not forward incoming request credentials and filters upstream response headers", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ peggedAssets: [] }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": "session=leak",
          "x-api-key": "upstream-secret",
          "x-internal-trace": "trace-id",
        },
      }),
    );

    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins", {
      headers: {
        Authorization: "Bearer browser-token",
        Cookie: "client=secret",
        "X-API-Key": "client-key",
      },
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-api-key")).toBeNull();
    expect(response.headers.get("x-internal-trace")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.pharos.watch/api/stablecoins",
      expect.objectContaining({
        headers: {
          Accept: "application/json",
          "X-API-Key": "test-proxy-key",
        },
      }),
    );
  });

  it("returns a controlled 502 when upstream fetch fails", async () => {
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("sensitive upstream detail"));

    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins"));
    const body = await response.text();
    const logEntry = JSON.parse(String(logSpy.mock.calls[0]?.[0]));

    expect(response.status).toBe(502);
    expect(body).toContain("PharosVille API upstream request failed");
    expect(body).not.toContain("sensitive upstream detail");
    expect(logEntry).toMatchObject({
      source: "pharosville-api-proxy",
      event: "upstream_fetch_failed",
      level: "error",
      status: 502,
      errorKind: "fetch-error",
      endpointPath: "/api/stablecoins",
      upstreamOrigin: "https://api.pharos.watch",
    });
    expect(logEntry.durationMs).toEqual(expect.any(Number));
    expect(JSON.stringify(logEntry)).not.toContain("sensitive upstream detail");
  });

  it("aborts slow upstream fetches and returns a controlled 502", async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementationOnce((_url, init) => {
      const signal = (init as RequestInit).signal;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });

    const responsePromise = onRequest(makeContext("https://pharosville.pharos.watch/api/stablecoins"));
    await vi.advanceTimersByTimeAsync(8_000);
    const response = await responsePromise;
    const body = await response.text();
    const logEntry = JSON.parse(String(logSpy.mock.calls[0]?.[0]));

    expect(response.status).toBe(502);
    expect(body).toContain("PharosVille API upstream request failed");
    expect(logEntry).toMatchObject({
      source: "pharosville-api-proxy",
      event: "upstream_timeout",
      level: "error",
      status: 502,
      errorKind: "timeout",
      endpointPath: "/api/stablecoins",
      upstreamOrigin: "https://api.pharos.watch",
      timeoutMs: 8_000,
    });
    expect(logEntry.durationMs).toEqual(expect.any(Number));
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.pharos.watch/api/stablecoins",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("projects safety grades down to the contract the app actually reads", async () => {
    const activeId = [...RUNTIME_ACTIVE_IDS][0]!;
    const fundId = "buidl-blackrock";
    expect(RUNTIME_ACTIVE_IDS.has(fundId)).toBe(true);
    const upstream = {
      model: "v9",
      methodologyVersion: "9.8",
      asOfSec: 1_700_000_000,
      updatedAt: 1_700_000_000,
      publicationStatus: "current",
      _meta: { updatedAt: 1_700_000_000, ageSeconds: 5, status: "fresh" },
      grades: [
        { id: activeId, score: 80, grade: "A-", ratingStatus: "rated", notRatedReason: null },
        { id: fundId, score: null, grade: "NR", ratingStatus: "not-rated", notRatedReason: "tokenized-fund-not-graded", internalDetail: "dropped" },
        { id: "future-unsynced-fund", score: null, grade: "NR", ratingStatus: "not-rated", notRatedReason: "tokenized-fund-not-graded" },
        { id: "not-a-tracked-stablecoin", score: 12, grade: "F" },
      ],
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(upstream), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const response = await onRequest(makeContext("https://preview.example.com/api/safety-grades"));
    const body = await response.json() as typeof upstream;

    // Grades outside RUNTIME_ACTIVE_IDS are dropped except unsynced tokenized-fund not-rated rows
    // (which power the client's live fallback before weekly sync). Malformed rows stay visible to schema validation.
    expect(body.grades).toHaveLength(3);
    expect(body.grades[0]).toEqual({ id: activeId, grade: "A-", ratingStatus: "rated", notRatedReason: null });
    expect(body.grades[1]).toEqual({ id: fundId, grade: "NR", ratingStatus: "not-rated", notRatedReason: "tokenized-fund-not-graded" });
    expect(body.grades[2]).toEqual({ id: "future-unsynced-fund", grade: "NR", ratingStatus: "not-rated", notRatedReason: "tokenized-fund-not-graded" });
    expect(body.updatedAt).toBe(1_700_000_000);
    expect(body.model).toBeUndefined();
    expect(body.methodologyVersion).toBe("9.8");
    expect(body._meta).toEqual({ updatedAt: 1_700_000_000, ageSeconds: 5, status: "fresh" });
    expect(PHAROSVILLE_API_PAYLOAD_SCHEMAS.safetyGrades.safeParse(body).success).toBe(true);
    expect(() => sanitizePayload("safetyGrades", structuredClone(body))).not.toThrow();
  });

  it.each(["stalled", "interrupted", "truncated"])("serves stale last-good while a %s background refresh fails without replacing it", async (kind) => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    const url = "https://pharosville.pharos.watch/api/safety-grades";
    const lastGoodUrl = lastGoodCacheUrl("https://pharosville.pharos.watch/api/safety-grades");
    await cache.put(new Request(lastGoodUrl), Response.json({ grades: [] }, {
      headers: { etag: `"${EPOCH}-fixture"`, "x-pharosville-last-good-stored-at": String(Math.floor(Date.now() / 1000) - 3600), "x-data-age": "5" },
    }));
    const stream = new ReadableStream({ start(controller) {
      if (kind === "interrupted") controller.error(new Error("body interrupted"));
    } });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(kind === "truncated" ? '{"grades":[' : stream, {
      headers: { "content-type": "application/json" },
    }));
    const waiting: Promise<unknown>[] = [];
    const response = await onRequest(makeContext(url, { waitUntilPromises: waiting }));
    expect(response.status).toBe(200);
    expect(response.headers.get("warning")).toContain("110");
    await expect(response.json()).resolves.toEqual({ grades: [] });
    expect(waiting).toHaveLength(1);
    if (kind === "stalled") await vi.advanceTimersByTimeAsync(8_000);
    await Promise.all(waiting);
    expect(vi.getTimerCount()).toBe(0);
    await expect((await cache.match(new Request(lastGoodUrl)))?.json()).resolves.toEqual({ grades: [] });
  });

  it("continues upstream after a normal cache read rejection and reports write rejection", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const waiting: Promise<unknown>[] = [];
    installEdgeCache({ match: async () => { throw new Error("cache unavailable"); }, put: async () => { throw new Error("cache unavailable"); } } as unknown as MemoryEdgeCache);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ chains: [] }));
    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/chains", { waitUntilPromises: waiting }));
    await Promise.all(waiting);
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(log.mock.calls.flat().join(" ")).toContain("normal-read");
    expect(log.mock.calls.flat().join(" ")).toContain("normal-write");
    expect(log.mock.calls.flat().join(" ")).not.toContain("test-proxy-key");
  });

  describe("last-good fallback", () => {
    const SHORT_TTL_URL = "https://pharosville.pharos.watch/api/stablecoins";
    const LAST_GOOD_URL = lastGoodCacheUrl("https://pharosville.pharos.watch/api/stablecoins");

    // The long-TTL copy shares `caches.default` with the CDN, so both halves
    // matter: the key has to be in-zone or the write is not documented to land
    // at all, and the prefix has to be refused or a miss on it would let the
    // response to that stray request take the key for the next 24 hours.
    it("keys the last-good copy in-zone, under a prefix the proxy refuses", async () => {
      const cache = new MemoryEdgeCache();
      const waitUntilPromises: Promise<unknown>[] = [];
      installEdgeCache(cache);
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ peggedAssets: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

      await onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises }));
      await Promise.all(waitUntilPromises);

      expect(cache.putUrls.every((putUrl) => new URL(putUrl).origin === "https://pharosville.pharos.watch"))
        .toBe(true);
    });

    it("refuses the reserved prefix with no-store, so no caller can take the key", async () => {
      const fetchMock = vi.spyOn(globalThis, "fetch");
      const response = await onRequest(makeContext(LAST_GOOD_URL));

      expect(response.status).toBe(404);
      // Without this the refusal itself would be cacheable onto the key, which
      // is the exact failure the reserved prefix exists to prevent.
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("reports a last-good write that cannot land instead of swallowing it", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const waitUntilPromises: Promise<unknown>[] = [];
      installEdgeCache({
        match: async () => undefined,
        put: async (request: Request) => {
          if (request.url === LAST_GOOD_URL) throw new TypeError("Cannot cache this URL");
        },
      } as unknown as MemoryEdgeCache);
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ peggedAssets: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

      await onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises }));
      await Promise.all(waitUntilPromises);

      const failure = errorSpy.mock.calls
        .map(([line]) => String(line))
        .find((line) => line.startsWith("PHAROSVILLE_EDGE_CACHE_FAILED "));
      expect(failure).toContain("last-good-write");
      expect(failure).toContain("Cannot cache this URL");
    });

    /** Runs one successful request so the long-TTL copy exists, then evicts the
     * short-TTL entry the way its `max-age` would have. */
    async function primeLastGood(cache: MemoryEdgeCache): Promise<void> {
      const waitUntilPromises: Promise<unknown>[] = [];
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify(generationBody("last-good")), {
          status: 200,
          headers: { "content-type": "application/json", "x-data-age": "5" },
        }),
      );
      await onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises }));
      await Promise.all(waitUntilPromises);
      cache.responses.delete(epochCacheUrl(SHORT_TTL_URL));
    }

    it("stores the last-good copy under a long TTL", async () => {
      const cache = new MemoryEdgeCache();
      installEdgeCache(cache);
      await primeLastGood(cache);

      const stored = await cache.match(new Request(LAST_GOOD_URL));
      expect(stored?.headers.get("cache-control")).toBe("public, max-age=86400");
      await expect(stored?.json()).resolves.toEqual(generationBody("last-good"));
    });

    it("serves the last-good copy with stale markers when the upstream fetch fails", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-26T00:00:00Z"));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const cache = new MemoryEdgeCache();
      installEdgeCache(cache);
      await primeLastGood(cache);

      vi.setSystemTime(new Date("2026-07-26T01:00:00Z"));
      vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("upstream down"));
      const waiting: Promise<unknown>[] = [];
      const response = await onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises: waiting }));
      await Promise.all(waiting);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(generationBody("last-good"));
      // `110` is the marker src/lib/api.ts reads to demote the payload out of `fresh`.
      expect(response.headers.get("warning")).toBe('110 - "Response is stale"');
      // The copy's own 5s of age plus the hour it spent in the edge cache.
      expect(response.headers.get("x-data-age")).toBe("3605");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-pharosville-proxy")).toBe("1");
    });

    it("serves last-good while revalidating and marks it stale when the background refresh sees 5xx", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const cache = new MemoryEdgeCache();
      installEdgeCache(cache);
      await primeLastGood(cache);

      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "upstream unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      );
      const waiting: Promise<unknown>[] = [];
      const response = await onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises: waiting }));
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(generationBody("last-good"));
      expect(response.headers.get("warning")).toBeNull();
      expect(response.headers.get("x-pharos-revalidating")).toBe("1");
      expect(response.headers.get("cache-control")).toBe("no-store");
      await Promise.all(waiting);

      const failure = errorSpy.mock.calls.map(([line]) => String(line)).find((line) => line.includes('"event":"upstream_5xx"'));
      expect(failure).toBeDefined();
      expect(failure).toContain('"upstreamStatus":503');
      expect(failure).toContain('"endpointPath":"/api/stablecoins"');
      expect(failure).not.toContain("test-proxy-key");

      fetchMock.mockResolvedValueOnce(Response.json({ error: "upstream unavailable" }, { status: 503 }));
      const staleWaiting: Promise<unknown>[] = [];
      const stale = await onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises: staleWaiting }));
      expect(stale.status).toBe(200);
      await expect(stale.json()).resolves.toEqual(generationBody("last-good"));
      expect(stale.headers.get("warning")).toBe('110 - "Response is stale"');
      expect(stale.headers.get("cache-control")).toBe("no-store");
      await Promise.all(staleWaiting);
    });

    it("still forwards a 4xx, which answers the request rather than reporting an outage", async () => {
      installEdgeCache(new MemoryEdgeCache());

      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "bad request" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      );
      const response = await onRequest(makeContext(SHORT_TTL_URL));

      expect(response.status).toBe(400);
    });

    it("serves fresh last-good with X-Pharos-Revalidating and refreshes in waitUntil", async () => {
      const cache = new MemoryEdgeCache();
      installEdgeCache(cache);
      await primeLastGood(cache);
      let resolveUpstream!: (response: Response) => void;
      const upstream = new Promise<Response>((resolve) => { resolveUpstream = resolve; });
      const fetchMock = vi.spyOn(globalThis, "fetch");
      fetchMock.mockClear();
      fetchMock.mockReturnValueOnce(upstream);
      const waiting: Promise<unknown>[] = [];
      const response = await onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises: waiting }));

      expect(response.status).toBe(200);
      expect(response.headers.get("warning")).toBeNull();
      expect(response.headers.get("x-pharos-revalidating")).toBe("1");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("etag")).toMatch(EPOCH_ETAG_PREFIX_RE);
      await expect(response.json()).resolves.toEqual(generationBody("last-good"));
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(waiting).toHaveLength(1);
      await expect(cache.match(new Request(epochCacheUrl(SHORT_TTL_URL)))).resolves.toBeUndefined();

      resolveUpstream(Response.json(generationBody("fresh"), {
        headers: { "content-type": "application/json", "x-data-age": "1" },
      }));
      await Promise.all(waiting);
      await expect((await cache.match(new Request(epochCacheUrl(SHORT_TTL_URL))))?.json()).resolves.toEqual(generationBody("fresh"));
      const refreshedLastGood = await cache.match(new Request(LAST_GOOD_URL));
      await expect(refreshedLastGood?.json()).resolves.toEqual(generationBody("fresh"));
      expect(refreshedLastGood?.headers.get("warning")).toBeNull();
    });

    it("marks an expired last-good copy with Warning 110 on a fresh-cache miss", async () => {
      const cache = new MemoryEdgeCache();
      installEdgeCache(cache);
      await primeLastGood(cache);
      await expireLastGood(cache, SHORT_TTL_URL, 3_600);
      let resolveUpstream!: (response: Response) => void;
      const upstream = new Promise<Response>((resolve) => { resolveUpstream = resolve; });
      const fetchMock = vi.spyOn(globalThis, "fetch");
      fetchMock.mockClear();
      fetchMock.mockReturnValueOnce(upstream);
      const waiting: Promise<unknown>[] = [];
      const response = await onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises: waiting }));

      expect(response.status).toBe(200);
      expect(response.headers.get("warning")).toBe('110 - "Response is stale"');
      expect(response.headers.get("x-pharos-revalidating")).toBe("1");
      expect(response.headers.get("cache-control")).toBe("no-store");
      await expect(response.json()).resolves.toEqual(generationBody("last-good"));
      expect(fetchMock).toHaveBeenCalledOnce();

      resolveUpstream(Response.json(generationBody("fresh"), {
        headers: { "content-type": "application/json", "x-data-age": "1" },
      }));
      await Promise.all(waiting);
      await expect((await cache.match(new Request(LAST_GOOD_URL)))?.json()).resolves.toEqual(generationBody("fresh"));
    });

    it("deduplicates concurrent SWR misses into one background refresh", async () => {
      const cache = new MemoryEdgeCache();
      installEdgeCache(cache);
      await primeLastGood(cache);
      let resolveUpstream!: (response: Response) => void;
      const upstream = new Promise<Response>((resolve) => { resolveUpstream = resolve; });
      const fetchMock = vi.spyOn(globalThis, "fetch");
      fetchMock.mockClear();
      fetchMock.mockReturnValueOnce(upstream);
      const waitingA: Promise<unknown>[] = [];
      const waitingB: Promise<unknown>[] = [];

      const [first, second] = await Promise.all([
        onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises: waitingA })),
        onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises: waitingB })),
      ]);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(first.headers.get("warning")).toBeNull();
      expect(first.headers.get("x-pharos-revalidating")).toBe("1");
      expect(second.headers.get("x-pharos-revalidating")).toBe("1");
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(waitingA).toHaveLength(1);
      expect(waitingB).toHaveLength(1);
      expect(waitingA[0]).toBe(waitingB[0]);

      resolveUpstream(Response.json(generationBody("fresh"), {
        headers: { "content-type": "application/json", "x-data-age": "1" },
      }));
      await Promise.all([...waitingA, ...waitingB]);
      await expect((await cache.match(new Request(epochCacheUrl(SHORT_TTL_URL))))?.json()).resolves.toEqual(generationBody("fresh"));
      await expect((await cache.match(new Request(LAST_GOOD_URL)))?.json()).resolves.toEqual(generationBody("fresh"));
    });

    it("returns the honest 502 once the last-good copy is past the staleness cap", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-26T00:00:00Z"));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const cache = new MemoryEdgeCache();
      installEdgeCache(cache);
      await primeLastGood(cache);

      vi.setSystemTime(new Date("2026-07-27T00:00:01Z"));
      vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("upstream down"));
      const response = await onRequest(makeContext(SHORT_TTL_URL));

      expect(response.status).toBe(502);
      await expect(response.text()).resolves.toContain("PharosVille API upstream request failed");
    });

    // Body parsing and projection share the upstream deadline. A truncated
    // response must never become the copy served during a later outage.
    it("refuses to pin a 200 whose body is not parseable JSON", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const cache = new MemoryEdgeCache();
      const waitUntilPromises: Promise<unknown>[] = [];
      installEdgeCache(cache);
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response('{"peggedAssets":[', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

      const served = await onRequest(makeContext(SHORT_TTL_URL, { waitUntilPromises }));
      await Promise.all(waitUntilPromises);

      // Invalid JSON is a controlled upstream failure, never a live body.
      expect(served.status).toBe(502);
      await expect(cache.match(new Request(LAST_GOOD_URL))).resolves.toBeUndefined();

      cache.responses.delete(epochCacheUrl(SHORT_TTL_URL));
      vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("upstream down"));
      const duringOutage = await onRequest(makeContext(SHORT_TTL_URL));

      expect(duringOutage.status).toBe(502);
      expect(duringOutage.headers.get("warning")).toBeNull();
    });

    it("returns the 502 when no last-good copy exists", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      installEdgeCache(new MemoryEdgeCache());
      vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("upstream down"));

      const response = await onRequest(makeContext(SHORT_TTL_URL));

      expect(response.status).toBe(502);
      expect(response.headers.get("warning")).toBeNull();
    });
  });

  it("rejects malformed JSON instead of forwarding a broken projected payload", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("not json at all", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const response = await onRequest(makeContext("https://preview.example.com/api/safety-grades"));

    expect(response.status).toBe(502);
    expect(errSpy).toHaveBeenCalledOnce();
    expect(JSON.parse(String(errSpy.mock.calls[0]![0]))).toMatchObject({
      source: "pharosville-api-proxy",
      event: "upstream_fetch_failed",
      level: "error",
      status: 502,
      errorKind: "invalid-json",
      upstreamStatus: 200,
      endpointPath: "/api/safety-grades",
    });
  });
});

describe("projection epoch and cache lifetime", () => {
  beforeEach(() => { vi.spyOn(console, "log").mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it("uses producer cadence as cache TTL for every endpoint, keeping source tolerances separate", () => {
    expect(Object.fromEntries(Object.entries(PHAROSVILLE_ENDPOINT_REGISTRY).map(([key, e]) => [key, e.cacheTtlSec]))).toEqual({ stablecoins: 900, chains: 900, stability: 1800, pegSummary: 900, stress: 1800, safetyGrades: 900, mintBurn: 1800 });
    expect(PHAROSVILLE_ENDPOINT_REGISTRY.stability.metaMaxAgeSec).toBe(86400);
  });
  it.each([
    [null, "public, max-age=1800"], ["public, max-age=60", "public, max-age=60"],
    ["public, max-age=86400, s-maxage=99999", "public, max-age=1800, s-maxage=1800"],
    ["no-store", "no-store"], ["private, max-age=10", "private, max-age=10"],
  ])("bounds edge/browser lifetime while preserving stricter upstream policy: %s", async (control, expected) => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    const waiting: Promise<unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ current: null, history: [] }, { headers: control ? { "Cache-Control": control } : {} }));
    const response = await onRequest(makeContext("https://pharosville.pharos.watch/api/stability-index?detail=true", { waitUntilPromises: waiting }));
    await Promise.all(waiting);
    expect(response.headers.get("cache-control")).toBe(expected);
    if (control?.startsWith("no-store") || control?.startsWith("private")) expect(cache.putUrls).toEqual([]);
  });
  it.each([false, true])("ignores pv3 normal and last-good bodies on outage (namespaced=%s)", async (namespaced) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    const url = "https://pharosville.pharos.watch/api/chains";
    const normal = namespaced ? epochCacheUrl(url) : url;
    const lastGood = `https://pharosville.pharos.watch/api/__last-good${new URL(normal).pathname}`;
    for (const key of [normal, lastGood]) await cache.put(new Request(key), Response.json({ chains: [], globalChange7dPct: 1 }, { headers: { etag: '"pv3-obsolete"', "x-pharosville-last-good-stored-at": String(Math.floor(Date.now() / 1000)) } }));
    const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("down"));
    const response = await onRequest(makeContext(url));
    expect(fetcher).toHaveBeenCalledOnce(); expect(response.status).toBe(502);
    expect(response.headers.get("Warning")).toBeNull();
  });
  it("does not turn unknown source age into X-Data-Age zero in a fallback", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    const waiting: Promise<unknown>[] = [];
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ chains: [], globalChange7dPct: 1 }));
    const url = "https://pharosville.pharos.watch/api/chains";
    await onRequest(makeContext(url, { waitUntilPromises: waiting })); await Promise.all(waiting);
    cache.responses.delete(epochCacheUrl(url));
    await expireLastGood(cache, url, 3_600);
    fetcher.mockRejectedValueOnce(new Error("down"));
    const response = await onRequest(makeContext(url));
    expect(response.status).toBe(200);
    expect(response.headers.get("Warning")).toContain("110");
    expect(response.headers.get("X-Data-Age")).toBeNull();
  });
  it("preserves malformed enrichment rows so client validation can reject the endpoint", () => {
    const malformed = { grades: [null, { score: 90, grade: "A" }] };
    expect(endpointProjector("safetyGrades")(malformed)).toEqual({ grades: [null, { grade: "A" }] });
    expect(PHAROSVILLE_API_PAYLOAD_SCHEMAS.safetyGrades.safeParse(endpointProjector("safetyGrades")(malformed)).success).toBe(false);
  });
});

it("refuses the projection cache namespace with no-store", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("must not fetch"));
  try {
    const response = await onRequest(makeContext(epochCacheUrl("https://pharosville.pharos.watch/api/chains")));
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(fetcher).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); }
});

describe("structured proxy outcomes", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  const readRecords = (spy: ReturnType<typeof vi.spyOn>): Record<string, unknown>[] => spy.mock.calls.map(([line]: unknown[]) => JSON.parse(String(line)) as Record<string, unknown>);

  it.each([
    { path: "/api/chains", key: "chains", payload: { chains: [] } },
    ...PHAROSVILLE_PANEL_ENDPOINT_KEYS.map((key) => ({ path: panelEndpointPath(key, PANEL_COIN_ID)!, key, payload: panelUpstreamFixtures()[key] })),
  ])("counts $key stale cache fallback when last-good answers 200", async ({ path, key, payload }) => {
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const waiting: Promise<unknown>[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(payload));
    const url = `https://pharosville.pharos.watch${path}`;
    await onRequest(makeContext(url, { waitUntilPromises: waiting }));
    await Promise.all(waiting);
    cache.responses.delete(epochCacheUrl(url));
    await expireLastGood(cache, url, 3_600);
    fetchMock.mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }));
    const fallbackWaiting: Promise<unknown>[] = [];
    const response = await onRequest(makeContext(url, { waitUntilPromises: fallbackWaiting }));
    expect(response.status).toBe(200);
    expect(response.headers.get("warning")).toContain("110");
    await Promise.all(fallbackWaiting);
    const primary = key === "chains"
      ? expect.objectContaining({ endpoint: key, outcome: "cache-hit", statusClass: "2xx", sampleRate: 1 })
      : expect.objectContaining({ endpoint: key, outcome: "upstream-5xx", statusClass: "5xx", sampleRate: 1 });
    // A warm world endpoint answers from cache, so the outage reaches the outcome counts through its background refresh.
    const records = readRecords(log);
    const background = records.filter(({ outcome }) => outcome === "upstream-5xx" && key === "chains");
    expect(background).toEqual(key === "chains" ? [expect.objectContaining({ event: "PHAROSVILLE_PROXY_OUTCOME", endpoint: key, statusClass: "5xx", sampleRate: 1 })] : []);
    expect(records.filter((record) => !background.includes(record))).toEqual([
      primary,
      expect.objectContaining({ endpoint: key, outcome: "stale-fallback", statusClass: "2xx", sampleRate: 1 }),
      expect.objectContaining({ endpoint: key, event: "PHAROSVILLE_PROXY_RESPONSE", outcome: "response", statusClass: "2xx", sampleRate: 1 }),
    ]);
  });

  it("records configuration failures and rejections without the requested subject or identifiers", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const response = await onRequest(makeContext(`https://pharosville.pharos.watch${panelEndpointPath("stablecoinReserves", PANEL_COIN_ID)}`, {
      env: { PHAROS_API_KEY: undefined }, headers: { "cf-ray": "ignored-ray", "cf-ipcountry": "XX", "user-agent": "ignored-agent" },
    }));
    expect(response.status).toBe(500);
    expect(readRecords(log)[0]).toMatchObject({ endpoint: "stablecoinReserves", outcome: "not-configured", statusClass: "5xx", sampleRate: 1 });
    await onRequest(makeContext("https://pharosville.pharos.watch/api/health?private=subject"));
    await onRequest(makeContext("https://pharosville.pharos.watch/api/chains", { method: "POST" }));
    expect(readRecords(log).filter(({ outcome }) => outcome === "rejected")).toHaveLength(2);
    expect(JSON.stringify(readRecords(log))).not.toMatch(new RegExp(`${PANEL_COIN_ID}|ignored-ray|ignored-agent|private|cf-ray|country|user-agent|test-proxy-key`));
  });

  it("keeps cache errors visible even when normal success is not sampled", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const waiting: Promise<unknown>[] = [];
    installEdgeCache({ match: async () => { throw new Error("cache unavailable"); }, put: async () => { throw new Error("cache unavailable"); } } as unknown as MemoryEdgeCache);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ chains: [] }));
    expect((await onRequest(makeContext("https://pharosville.pharos.watch/api/chains", { waitUntilPromises: waiting }))).status).toBe(200);
    await Promise.all(waiting);
    expect(readRecords(log)).toEqual([]);
    expect(error.mock.calls.flat().join(" ")).toMatch(/PHAROSVILLE_EDGE_CACHE_FAILED/);
    for (const scope of ["normal-read", "normal-write", "last-good-write"]) expect(error.mock.calls.flat().join(" ")).toContain(scope);
  });

  it("samples cache hits and upstream successes with separate 304 response status", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    const cache = new MemoryEdgeCache();
    installEdgeCache(cache);
    const waiting: Promise<unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ chains: [] }));
    const url = "https://pharosville.pharos.watch/api/chains";
    const first = await onRequest(makeContext(url, { waitUntilPromises: waiting }));
    await Promise.all(waiting);
    const hit = await onRequest(makeContext(url, { headers: { "if-none-match": first.headers.get("etag")! } }));
    expect(hit.status).toBe(304);
    expect(readRecords(log).map(({ outcome, statusClass }) => [outcome, statusClass])).toEqual([
      ["upstream-success", "2xx"], ["response", "2xx"], ["cache-hit", "3xx"], ["response", "3xx"],
    ]);
    expect(readRecords(log).every(({ sampleRate }) => sampleRate === 0.01)).toBe(true);
  });

  it("records forwarded upstream 4xx without invoking last-good fallback", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: "not found" }, { status: 404 }));
    const response = await onRequest(makeContext(`https://pharosville.pharos.watch${panelEndpointPath("stablecoinReserves", PANEL_COIN_ID)}`));
    expect(response.status).toBe(404);
    expect(response.headers.has("warning")).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(readRecords(log).map(({ outcome, statusClass }) => [outcome, statusClass])).toEqual([["upstream-4xx", "4xx"], ["response", "4xx"]]);
  });
});

describe("upstream responses that are not answers", () => {
  const CHAINS_URL = "https://pharosville.pharos.watch/api/chains";
  const RESERVES_URL = `https://pharosville.pharos.watch${panelEndpointPath("stablecoinReserves", PANEL_COIN_ID)!}`;
  const html = (status: number, headers: HeadersInit = {}) => new Response("<!doctype html><p>edge page</p>", { status, headers: { "content-type": "text/html", ...headers } });
  let errors: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  async function request(url: string, upstream: Response | Error, isolate = onRequest): Promise<Response> {
    const fetcher = vi.spyOn(globalThis, "fetch");
    if (upstream instanceof Error) fetcher.mockRejectedValueOnce(upstream); else fetcher.mockResolvedValueOnce(upstream);
    const waiting: Promise<unknown>[] = [];
    const response = await isolate(makeContext(url, { waitUntilPromises: waiting }));
    await Promise.all(waiting);
    return response;
  }
  /** Leaves only the last-good copy, as the short TTL running out would. */
  async function prime(cache: MemoryEdgeCache, url: string, payload: unknown, headers: HeadersInit = {}): Promise<void> {
    expect((await request(url, Response.json(payload, { headers }))).status).toBe(200);
    expect(cache.responses.delete(epochCacheUrl(url))).toBe(true);
    cache.putUrls.length = 0;
  }

  it.each(ALL_ENDPOINTS)("never serves or stores a 200 error envelope for $key", async ({ key, path }) => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    const url = `https://pharosville.pharos.watch${path}`;
    for (const body of [{ error: "maintenance" }, { error: "maintenance", ...MINIMAL_PAYLOADS[key] }, {}, [], null]) {
      const response = await request(url, Response.json(body));
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: "PharosVille API upstream request failed" });
    }
    expect(cache.putUrls).toEqual([]);
    expect((await request(url, Response.json(MINIMAL_PAYLOADS[key]))).status).toBe(200);
    expect(cache.putUrls).toHaveLength(2);
  });

  const NOT_ANSWERS: [string, () => Response][] = [
    ["302", () => html(302, { location: "https://login.example/" })],
    ["304", () => new Response(null, { status: 304 })],
    ["204", () => new Response(null, { status: 204 })],
    ["200 text/html", () => html(200)],
    ["200 error envelope", () => Response.json({ error: "maintenance" })],
    ["401", () => Response.json({ error: "bad key" }, { status: 401 })],
    ["403 text/html", () => html(403)],
    ["429", () => Response.json({ error: "quota" }, { status: 429, headers: { "retry-after": "60" } })],
  ];
  it.each(NOT_ANSWERS)("turns an upstream %s into a controlled 502, or stale last-good when there is one", async (name, upstream) => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    const cold = await request(RESERVES_URL, upstream());
    expect(cold.status).toBe(502);
    expect(cold.headers.get("content-type")).toContain("application/json");
    expect(cold.headers.get("location")).toBeNull();
    expect(cold.headers.get("retry-after")).toBe(name === "429" ? "60" : null);
    expect(await cold.json()).toEqual({ error: "PharosVille API upstream request failed" });
    expect(cache.putUrls).toEqual([]);

    await prime(cache, RESERVES_URL, MINIMAL_PAYLOADS.stablecoinReserves);
    const warm = await request(RESERVES_URL, upstream());
    expect(warm.status).toBe(200);
    expect(warm.headers.get("warning")).toBe('110 - "Response is stale"');
    expect(await warm.json()).toEqual(MINIMAL_PAYLOADS.stablecoinReserves);
    // `status` is what each visitor received
    expect(errors.mock.calls.map(([line]: unknown[]) => (JSON.parse(String(line)) as { status: number }).status)).toEqual([502, 200]);
  });

  it.each(NOT_ANSWERS)("marks last-good stale and counts an outcome when a background refresh gets a %s", async (_name, upstream) => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    await prime(cache, CHAINS_URL, { chains: [], globalChange7dPct: 3 });
    const log = vi.spyOn(console, "log"); log.mockClear();
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    expect((await request(CHAINS_URL, upstream())).headers.get("warning")).toBeNull();
    // recorded beside the copy, which is never rewritten
    expect(cache.putUrls).toEqual([failureCacheUrl(cache, CHAINS_URL)]);
    expect(cache.responses.get(lastGoodCacheUrl(CHAINS_URL))!.headers.get("x-pharosville-stale")).toBeNull();
    const records = log.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
    expect(records).toEqual([expect.objectContaining({ event: "PHAROSVILLE_PROXY_OUTCOME", endpoint: "chains", sampleRate: 1 })]);
    expect(["fetch-error", "upstream-4xx"]).toContain(records[0]!.outcome);

    // another isolate has no memory of the failure: only the stored marker can tell it
    const peer = await request(CHAINS_URL, new Error("still down"), await newIsolate());
    expect(peer.headers.get("warning")).toBe('110 - "Response is stale"');
    expect(peer.headers.get("x-pharosville-stale")).toBeNull();
    expect(await peer.json()).toEqual({ chains: [], globalChange7dPct: 3 });
  });

  it("answers a non-JSON 4xx in its own words and keeps the status", async () => {
    installEdgeCache(new MemoryEdgeCache());
    for (const upstream of [html(404), new Response("{", { status: 404, headers: { "content-type": "application/json" } })]) {
      const response = await request(RESERVES_URL, upstream);
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({ error: "Upstream request rejected" });
    }
  });

  it.each([["public", "public"], ["public, max-age=86400", "public, max-age=14400"], ["max-age=soon", null], ["no-store", "no-store"], [null, null]])("never grants a 4xx a lifetime: %s stays %s", async (control, expected) => {
    installEdgeCache(new MemoryEdgeCache());
    const response = await request(RESERVES_URL, Response.json({ error: "missing" }, { status: 404, headers: control ? { "cache-control": control } : {} }));
    expect(response.headers.get("cache-control")).toBe(expected);
    expect(await response.json()).toEqual({ error: "missing" });
  });

  it("keeps an upstream's own Warning 110 through storage, and never answers it 304", async () => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    const first = await request(CHAINS_URL, Response.json({ chains: [] }, { headers: { warning: '110 - "Response is stale"' } }));
    const hit = await onRequest(makeContext(CHAINS_URL, { headers: { "if-none-match": first.headers.get("etag")! } }));
    expect(hit.status).toBe(200);
    expect(hit.headers.get("warning")).toBe('110 - "Response is stale"');
    expect(hit.headers.get("x-pharosville-stale")).toBeNull();
  });

  it("does not mark a copy a peer isolate renewed while this refresh was failing", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    await prime(cache, CHAINS_URL, { chains: [], globalChange7dPct: 1 });
    vi.advanceTimersByTime(1_000_000);
    let fail!: (error: Error) => void;
    vi.spyOn(globalThis, "fetch").mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const waiting: Promise<unknown>[] = [];
    await onRequest(makeContext(CHAINS_URL, { waitUntilPromises: waiting }));
    vi.advanceTimersByTime(100);
    await request(CHAINS_URL, Response.json({ chains: [], globalChange7dPct: 2 }), await newIsolate());
    fail(new Error("down"));
    await Promise.all(waiting);
    const copy = cache.responses.get(lastGoodCacheUrl(CHAINS_URL))!;
    expect(copy.headers.get("x-pharosville-stale")).toBeNull();
    expect(await copy.json()).toEqual({ chains: [], globalChange7dPct: 2 });
  });

  it.each([
    { late: 100, kept: 200 }, { late: 200, kept: 200 }, { late: 300, kept: 300 }, { late: undefined, kept: 200 },
  ])("a cold fetch finishing late with publication $late leaves $kept stored", async ({ late, kept }) => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    let resolve!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const waiting: Promise<unknown>[] = [];
    const slow = onRequest(makeContext(CHAINS_URL, { waitUntilPromises: waiting }));
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledOnce());
    vi.advanceTimersByTime(50);
    await request(CHAINS_URL, Response.json({ _meta: { updatedAt: 200 }, chains: [] }), await newIsolate());
    resolve(Response.json({ ...(late === undefined ? {} : { _meta: { updatedAt: late } }), chains: [] }));
    expect((await slow).status).toBe(200);
    await Promise.all(waiting);
    for (const key of [epochCacheUrl(CHAINS_URL), lastGoodCacheUrl(CHAINS_URL)]) {
      expect(await cache.responses.get(key)!.json()).toEqual({ _meta: { updatedAt: kept }, chains: [] });
    }
  });

  it("still accepts an earlier publication time outside a race, so upstream can correct one", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    await prime(cache, CHAINS_URL, { _meta: { updatedAt: 9_999_999_999 }, chains: [] });
    vi.advanceTimersByTime(1_000_000);
    await request(CHAINS_URL, Response.json({ _meta: { updatedAt: 200 }, chains: [] }));
    expect(await cache.responses.get(lastGoodCacheUrl(CHAINS_URL))!.json()).toEqual({ _meta: { updatedAt: 200 }, chains: [] });
  });

  it("coalesces concurrent cold misses into one upstream call, honouring each visitor's validator", async () => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    let resolve!: (response: Response) => void;
    const fetcher = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const waiting: Promise<unknown>[] = [];
    const visitors = [{}, { "if-none-match": "*" }, {}].map((headers) => onRequest(makeContext(CHAINS_URL, { headers, waitUntilPromises: waiting })));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalled());
    resolve(Response.json({ chains: [] }));
    const responses = await Promise.all(visitors);
    expect(responses.map(({ status }) => status)).toEqual([200, 304, 200]);
    expect(await responses[0]!.json()).toEqual({ chains: [] });
    expect(await responses[2]!.json()).toEqual({ chains: [] });
    await Promise.all(waiting);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(cache.putUrls).toHaveLength(2);
  });

  it.each([
    { headers: { "retry-after": "60" }, restSec: 60 }, { headers: { "retry-after": "1" }, restSec: 15 }, { headers: { "retry-after": "86400" }, restSec: 120 },
    { headers: { "retry-after": new Date(1_800_000_045_000).toUTCString() }, restSec: 45 }, { headers: { "retry-after": "soon" }, restSec: 15 }, { headers: {}, restSec: 15 },
  ])("rests $restSec s after a failed refresh with $headers", async ({ headers, restSec }) => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    await prime(cache, CHAINS_URL, { chains: [] });
    const fetcher = vi.spyOn(globalThis, "fetch"); fetcher.mockClear();
    await request(CHAINS_URL, Response.json({ error: "quota" }, { status: 429, headers }));
    for (const step of [0, restSec * 1_000 - 1]) {
      vi.advanceTimersByTime(step);
      const resting = await onRequest(makeContext(CHAINS_URL));
      expect(resting.headers.get("warning")).toBe('110 - "Response is stale"');
      expect(resting.headers.get("x-pharos-revalidating")).toBeNull();
    }
    expect(fetcher).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect((await request(CHAINS_URL, Response.json({ chains: [] }))).headers.get("x-pharos-revalidating")).toBe("1");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((await onRequest(makeContext(CHAINS_URL))).headers.get("warning")).toBeNull();
  });

  it("releases the refresh lock when a cache write never settles", async () => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    await prime(cache, CHAINS_URL, { chains: [] });
    vi.useFakeTimers();
    const put = vi.spyOn(cache, "put").mockImplementation(() => new Promise<void>(() => {}));
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ chains: [] }));
    fetcher.mockClear();
    const waiting: Promise<unknown>[] = [];
    await onRequest(makeContext(CHAINS_URL, { waitUntilPromises: waiting }));
    await vi.waitFor(() => expect(put).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(4_000);
    await Promise.all(waiting);
    expect(errors.mock.calls.flat().join(" ")).toContain("swr-write");
    await onRequest(makeContext(CHAINS_URL));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([{ storedAge: 100, stale: true }, { storedAge: 0, stale: false }])("adds upstream Age, X-Data-Age and $storedAge s of residence before calling a copy fresh", async ({ storedAge, stale }) => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    await prime(cache, CHAINS_URL, { chains: [] }, { "x-data-age": "800", age: "400" });
    await expireLastGood(cache, CHAINS_URL, storedAge);
    const response = await request(CHAINS_URL, Response.json({ chains: [] }));
    expect(response.headers.get("warning")).toBe(stale ? '110 - "Response is stale"' : null);
  });

  it.each([
    ["public", "public, max-age=900", true],
    ["public, max-age=60, stale-while-revalidate=86400, stale-if-error=604800", "public, max-age=60, stale-while-revalidate=900, stale-if-error=900", true],
    ["public, max-age=soon", "public, max-age=900", true],
    ["public, s-maxage=99999", "public, s-maxage=900", true],
    ["no-cache", "no-cache", false],
    ["public, no-cache, max-age=60", "public, no-cache, max-age=60", false],
  ])("bounds Cache-Control %s to %s", async (control, expected, stored) => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    const response = await request(CHAINS_URL, Response.json({ chains: [] }, { headers: { "cache-control": control } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(expected);
    expect(cache.putUrls).toHaveLength(stored ? 2 : 0);
  });

  it.each(["no-store", "private", "no-cache"])("lets go of last-good when a healthy refresh answers %s, and passes the live answer through", async (control) => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    await prime(cache, CHAINS_URL, { chains: [], globalChange7dPct: 1 });
    // an earlier failure of the same copy must go with it
    await request(CHAINS_URL, Response.json({ error: "down" }, { status: 503 }));
    expect(cache.responses.size).toBe(2);
    errors.mockClear();
    const live = (change: number) => Response.json({ chains: [], globalChange7dPct: change }, { headers: { "cache-control": control } });

    const isolate = await newIsolate();
    expect(await (await request(CHAINS_URL, live(2), isolate)).json()).toEqual({ chains: [], globalChange7dPct: 1 });
    expect(cache.responses.size).toBe(0);
    for (const change of [3, 4]) {
      const next = await request(CHAINS_URL, live(change), isolate);
      expect(next.status).toBe(200);
      expect(next.headers.get("warning")).toBeNull();
      expect(next.headers.get("cache-control")).toBe(control);
      expect(await next.json()).toEqual({ chains: [], globalChange7dPct: change });
    }
    expect(cache.responses.size).toBe(0);
    expect(errors).not.toHaveBeenCalled(); // a healthy answer is not an upstream failure
  });

  it("lets go of a panel's last-good when a foreground answer may not be stored", async () => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    await prime(cache, RESERVES_URL, MINIMAL_PAYLOADS.stablecoinReserves);
    const live = await request(RESERVES_URL, Response.json(MINIMAL_PAYLOADS.stablecoinReserves, { headers: { "cache-control": "no-cache" } }));
    expect(live.status).toBe(200);
    expect(live.headers.get("warning")).toBeNull();
    expect(cache.responses.size).toBe(0);
  });

  it("keeps a copy a peer stored while an uncacheable answer was on its way", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    await prime(cache, CHAINS_URL, { chains: [], globalChange7dPct: 1 });
    vi.advanceTimersByTime(1_000_000);
    let resolve!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const waiting: Promise<unknown>[] = [];
    await onRequest(makeContext(CHAINS_URL, { waitUntilPromises: waiting }));
    vi.advanceTimersByTime(100);
    await request(CHAINS_URL, Response.json({ chains: [], globalChange7dPct: 2 }), await newIsolate());
    resolve(Response.json({ chains: [], globalChange7dPct: 3 }, { headers: { "cache-control": "no-cache" } }));
    await Promise.all(waiting);
    expect(await cache.responses.get(lastGoodCacheUrl(CHAINS_URL))!.json()).toEqual({ chains: [], globalChange7dPct: 2 });
  });

  it("keeps a peer's success when the record of an older failed refresh lands after it", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const cache = new PausableEdgeCache(); installEdgeCache(cache);
    await prime(cache, CHAINS_URL, { _meta: { updatedAt: 1_799_999_990 }, chains: [], globalChange7dPct: 123 });
    vi.advanceTimersByTime(901_000);
    const paused = cache.pausePut((url) => url.includes("/api/__last-good/"));
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("down"));
    const waiting: Promise<unknown>[] = [];
    await onRequest(makeContext(CHAINS_URL, { waitUntilPromises: waiting }));
    await paused.reached;

    vi.advanceTimersByTime(100);
    const peer = await newIsolate();
    await request(CHAINS_URL, Response.json({ _meta: { updatedAt: 1_800_000_900 }, chains: [], globalChange7dPct: 124 }), peer);
    paused.release();
    await Promise.all(waiting);

    const copy = cache.responses.get(lastGoodCacheUrl(CHAINS_URL))!;
    expect(copy.headers.get("x-pharosville-stale")).toBeNull();
    // neither the isolate whose refresh failed, still inside its cooldown, nor any other calls the newer copy stale
    for (const isolate of [onRequest, peer]) {
      cache.responses.delete(epochCacheUrl(CHAINS_URL));
      vi.spyOn(globalThis, "fetch").mockReturnValueOnce(new Promise(() => {}));
      const response = await isolate(makeContext(CHAINS_URL, { waitUntilPromises: [] }));
      expect(response.headers.get("warning")).toBeNull();
      expect(await response.json()).toMatchObject({ globalChange7dPct: 124 });
    }
  });

  it("finishes a paused success before a later one from the same isolate writes", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const cache = new PausableEdgeCache(); installEdgeCache(cache);
    const waiting: Promise<unknown>[] = [];
    const paused = cache.pausePut((url) => url === lastGoodCacheUrl(CHAINS_URL));
    const answer = (updatedAt: number) => Response.json({ _meta: { updatedAt }, chains: [] });
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer(100));
    await onRequest(makeContext(CHAINS_URL, { waitUntilPromises: waiting }));
    await paused.reached;
    cache.responses.clear();
    vi.advanceTimersByTime(50);
    fetcher.mockResolvedValueOnce(answer(200));
    expect(await (await onRequest(makeContext(CHAINS_URL, { waitUntilPromises: waiting }))).json()).toMatchObject({ _meta: { updatedAt: 200 } });
    paused.release();
    await Promise.all(waiting);
    for (const key of [epochCacheUrl(CHAINS_URL), lastGoodCacheUrl(CHAINS_URL)]) {
      expect(await cache.responses.get(key)!.json(), key).toMatchObject({ _meta: { updatedAt: 200 } });
    }
  });

  describe("simultaneous successes", () => {
    const keys = [new Request(epochCacheUrl(CHAINS_URL)), new Request(lastGoodCacheUrl(CHAINS_URL))] as const;
    const copy = (publishedAt: number): EdgeCopy => ({ body: String(publishedAt), headers: new Headers({ etag: `"${publishedAt}"` }), publishedAt });
    const stored = (cache: MemoryEdgeCache) => Promise.all(keys.map((key) => cache.responses.get(key.url)?.clone().text()));

    it.each([[100, 200], [200, 100]])("keeps publication 200 when %s is held mid-write and %s is ready behind it", async (first, second) => {
      const cache = new PausableEdgeCache();
      const paused = cache.pausePut((url) => url === keys[1].url);
      const fetchStartedAt = Date.now() / 1_000 - 1;
      const writes = [first, second].map((publishedAt) => storeEdgeCopies(cache, ...keys, copy(publishedAt), fetchStartedAt));
      await paused.reached;
      await new Promise((done) => setTimeout(done, 5));
      expect(cache.responses.has(keys[1].url)).toBe(false); // the second is waiting, not writing past the first
      paused.release();
      await Promise.all(writes);
      expect(await stored(cache)).toEqual(["200", "200"]);
    });

    it("gives up on a write that hangs, and never lets it stand once it lands late", async () => {
      vi.useFakeTimers();
      const cache = new PausableEdgeCache();
      const paused = cache.pausePut((url) => url === keys[1].url);
      const fetchStartedAt = Date.now() / 1_000 - 1;
      const hung = storeEdgeCopies(cache, ...keys, copy(100), fetchStartedAt);
      await paused.reached;
      const next = storeEdgeCopies(cache, ...keys, copy(200), fetchStartedAt);
      await vi.advanceTimersByTimeAsync(4_000);
      await next;
      expect(await stored(cache)).toEqual(["200", "200"]);
      paused.release();
      await hung;
      expect(await stored(cache)).toEqual([undefined, undefined]);
    });
  });

  it.each([
    { source: "metadata", body: (at: number) => ({ _meta: { updatedAt: at } }), headers: {} },
    { source: "a top-level updatedAt", body: (at: number) => ({ updatedAt: at }), headers: {} },
    { source: "a builtAt the projection drops", body: (at: number) => ({ builtAt: at }), headers: {} },
    { source: "X-Data-Age", body: () => ({}), headers: { "x-data-age": "1200" } },
    { source: "X-Data-Age and Age", body: () => ({}), headers: { "x-data-age": "1000", age: "200" } },
    { source: "both, counted once", body: (at: number) => ({ _meta: { updatedAt: at } }), headers: { "x-data-age": "1000", age: "200" } },
  ])("dates a copy the same from $source", async ({ body, headers }) => {
    const now = 1_800_000_000;
    for (const { sourceAge, residence, stale } of [
      { sourceAge: 1_200, residence: 920, stale: true },
      { sourceAge: 1_200, residence: 0, stale: false },
      { sourceAge: 1_200, residence: 1, stale: true },
    ]) {
      vi.useFakeTimers({ now: now * 1_000, toFake: ["Date"] });
      const cache = new MemoryEdgeCache(); installEdgeCache(cache);
      const isolate = await newIsolate();
      await request(CHAINS_URL, Response.json({ chains: [], ...body(now - sourceAge) }, { headers }), isolate);
      const visible = [...cache.responses.get(epochCacheUrl(CHAINS_URL))!.headers.keys()];
      cache.responses.delete(epochCacheUrl(CHAINS_URL));
      vi.advanceTimersByTime(residence * 1_000);
      const response = await request(CHAINS_URL, Response.json({ chains: [] }), isolate);
      expect(response.headers.get("warning"), `${residence} s`).toBe(stale ? '110 - "Response is stale"' : null);
      expect([...visible, ...response.headers.keys()].filter((name) => name.startsWith("x-pharosville-last-good"))).toEqual([]);
    }
  });

  it.each([429, 503])("forwards the current Retry-After of a %s, cold and warm", async (status) => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    const refused = (delay?: string) => Response.json({ error: "later" }, { status, headers: delay ? { "retry-after": delay } : {} });
    const cold = await request(RESERVES_URL, refused("75"));
    expect([cold.status, cold.headers.get("retry-after")]).toEqual([502, "75"]);
    expect((await request(RESERVES_URL, refused("soon"))).headers.get("retry-after")).toBeNull();

    // the saved answer's own delay is as old as the copy
    await prime(cache, RESERVES_URL, MINIMAL_PAYLOADS.stablecoinReserves, { "retry-after": "5" });
    const date = new Date(Date.now() + 60_000).toUTCString();
    for (const [delay, forwarded] of [["75", "75"], [date, date], ["soon", null], [undefined, null]] as const) {
      const warm = await request(RESERVES_URL, refused(delay));
      expect(warm.status).toBe(200);
      expect(warm.headers.get("warning")).toBe('110 - "Response is stale"');
      expect(warm.headers.get("retry-after")).toBe(forwarded);
      await warm.text();
    }
  });

  it("answers 304 only to a well-formed validator", async () => {
    const cache = new MemoryEdgeCache(); installEdgeCache(cache);
    const etag = (await request(CHAINS_URL, Response.json({ chains: [] }))).headers.get("etag")!;
    for (const [condition, status] of [
      ["garbage*token", 200], ['"wrong"*"etag"', 200], [`${etag}trailing-junk`, 200], ['"other", *', 200],
      [etag, 304], [`"other, one", W/${etag}`, 304], ["*", 304],
    ] as const) {
      const response = await onRequest(makeContext(CHAINS_URL, { headers: { "if-none-match": condition } }));
      expect(response.status, condition).toBe(status);
      await response.text();
    }
  });

  it.each([
    { copy: "short-cache copy of another epoch", url: CHAINS_URL, normal: true, etag: '"pv3-old"', storedAt: () => 0 },
    { copy: "last-good copy of another epoch", url: CHAINS_URL, normal: false, etag: '"pv3-old"', storedAt: (now: number) => now },
    { copy: "panel last-good copy of another epoch", url: RESERVES_URL, normal: false, etag: '"pv3-old"', storedAt: (now: number) => now },
    { copy: "last-good copy past its cap", url: CHAINS_URL, normal: false, etag: `"${EPOCH}-x"`, storedAt: (now: number) => now - 90_000 },
    { copy: "last-good copy with no store time", url: CHAINS_URL, normal: false, etag: `"${EPOCH}-x"`, storedAt: () => 0 },
  ])("cancels the body of a discarded $copy", async ({ url, normal, etag, storedAt }) => {
    const at = storedAt(Math.floor(Date.now() / 1_000));
    const opened: string[] = [], cancelled: string[] = [];
    installEdgeCache({
      match: async ({ url: key }: Request) => {
        if (key !== (normal ? epochCacheUrl(url) : lastGoodCacheUrl(url))) return undefined;
        opened.push(key);
        return new Response(new ReadableStream({ cancel() { cancelled.push(key); } }), {
          headers: { etag, ...(at ? { "x-pharosville-last-good-stored-at": String(at) } : {}) },
        });
      },
      put: async () => {}, delete: async () => false,
    } as unknown as MemoryEdgeCache);
    expect((await request(url, new Error("down"))).status).toBe(502);
    expect(opened.length).toBeGreaterThan(0);
    expect(cancelled).toEqual(opened);
  });
});
