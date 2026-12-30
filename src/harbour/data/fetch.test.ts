import { afterEach, describe, expect, it, vi } from "vitest";
import { endpointProjector, type ProjectionJson } from "../../../functions/api/_project";
import { upstreamFixtures, TRUTH_NOW } from "../__fixtures__/projection";
import { endpointTruth } from "../model/truth";
import { PHAROSVILLE_ENDPOINT_REGISTRY } from "@shared/lib/pharosville-endpoint-registry";
import type { EndpointKey } from "../model/types";
import type { ApiMeta } from "@shared/types/api-meta";
import { defaultFetcher, FeedError, HarbourFeed, nextRefreshDelayMs, retryAfterMs, sanitizePayload, type Fetcher } from "./fetch";

function harness(respond: (path: string, call: number) => { data: unknown; meta: ApiMeta | null; staleFallback?: boolean; degradedTransport?: boolean; revalidating?: boolean } | Error) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const calls: string[] = [];
  let now = 1_000_000;
  const fetcher: Fetcher = async (path) => {
    calls.push(path);
    const r = respond(path, calls.filter((c) => c === path).length);
    if (r instanceof Error) throw r;
    return r;
  };
  const feed = new HarbourFeed({ fetcher, now: () => now, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {}, isHidden: () => false, random: () => 0.5 });
  return { feed, timers, calls, advance: (ms: number) => { now += ms; } };
}

const meta = (age = 60): ApiMeta => ({ updatedAt: 1000, ageSeconds: age, status: "fresh" });
const ok = (path: string) => ({
  data: path.startsWith("/api/stablecoins") ? { peggedAssets: [] } : path.startsWith("/api/chains") ? { chains: [] }
    : path.startsWith("/api/stability") ? { history: [], current: null } : path.startsWith("/api/peg-summary") ? { coins: [] }
    : path.startsWith("/api/stress") ? { signals: {} } : path.startsWith("/api/safety") ? { grades: [] } : { hourly: [] },
  meta: meta(),
});

describe("HarbourFeed", () => {
  it("fetches the seven same-origin endpoints once each, then schedules refreshes", async () => {
    const h = harness((p) => ok(p));
    await h.feed.start();
    expect(h.calls.sort()).toEqual(["/api/chains", "/api/mint-burn-flows", "/api/peg-summary", "/api/safety-grades", "/api/stability-index?detail=true", "/api/stablecoins", "/api/stress-signals"]);
    expect(h.calls.every((c) => c.startsWith("/api/"))).toBe(true);
    expect(h.timers).toHaveLength(7);
    for (const t of h.timers) { expect(t.ms).toBeGreaterThanOrEqual(60_000); expect(t.ms).toBeLessThanOrEqual(1800_000); }
    expect(Object.keys(h.feed.payloads)).toHaveLength(7);
    expect(h.feed.payloads.stablecoins?.fetchedAtMs).toBe(1_000_000);
  });

  it("keeps the last good payload when a refresh fails, and backs off", async () => {
    let fail = false;
    const h = harness((p) => (fail && p === "/api/stablecoins" ? new Error("HTTP 503") : ok(p)));
    await h.feed.start();
    const good = h.feed.payloads.stablecoins!.data;
    fail = true;
    h.advance(900_000);
    await h.feed.refresh("stablecoins");
    expect(h.feed.payloads.stablecoins!.data).toBe(good);
    expect(h.feed.payloads.stablecoins!.fetchedAtMs).toBe(1_000_000); // age keeps growing → turns stale
    expect(h.feed.payloads.stablecoins!.error).toMatch(/503/);
    expect(h.timers[h.timers.length - 1].ms).toBe(30_000);
  });

  it("polls just after the producer's next write, within [1 min, one interval]", () => {
    expect(nextRefreshDelayMs("stablecoins", meta(60))).toBe(900_000 - 60_000 + 45_000);
    expect(nextRefreshDelayMs("stablecoins", meta(890))).toBe(60_000);
    expect(nextRefreshDelayMs("stablecoins", null)).toBe(450_000);
  });

  it("follows up stale and SWR responses quickly, backing off while they stay stale and recovering to cadence", async () => {
    let mode: "fresh" | "stale" | "revalidating" = "fresh";
    const h = harness((path) => {
      if (path !== "/api/stablecoins") return ok(path);
      if (mode === "stale") return { data: { peggedAssets: [] }, meta: meta(), staleFallback: true };
      if (mode === "revalidating") return { data: { peggedAssets: [] }, meta: meta(), revalidating: true };
      return ok(path);
    });
    await h.feed.start();
    expect(h.timers.some((timer) => timer.ms === 885_000)).toBe(true);

    mode = "stale";
    await h.feed.refresh("stablecoins");
    expect(h.feed.payloads.stablecoins?.staleFallback).toBe(true);
    expect(h.timers.at(-1)?.ms).toBe(8_000);

    mode = "revalidating";
    await h.feed.refresh("stablecoins");
    expect(h.timers.at(-1)?.ms).toBe(16_000);

    mode = "fresh";
    await h.feed.refresh("stablecoins");
    expect(h.feed.payloads.stablecoins?.staleFallback).toBe(false);
    expect(h.timers.at(-1)?.ms).toBe(885_000);
    h.feed.stop();
  });

  it("bounds the stale follow-up jitter to 6-10s, caps the backoff at 60s, and widens it to 300s in an outage", async () => {
    for (const [random, expected] of [[0, 6_000], [1, 10_000]] as const) {
      let stale = false;
      const timers: number[] = [];
      const feed = new HarbourFeed({
        random: () => random,
        fetcher: async (path) => (stale && path === "/api/stablecoins"
          ? { data: { peggedAssets: [] }, meta: meta(), staleFallback: true }
          : ok(path)),
        setTimer: (_fn, ms) => { timers.push(ms); return timers.length; }, clearTimer: () => {},
      });
      await feed.start();
      stale = true;
      await feed.refresh("stablecoins");
      expect(timers.at(-1)).toBe(expected);
      for (let n = 2; n <= 5; n++) {
        await feed.refresh("stablecoins");
        expect(timers.at(-1)).toBeLessThanOrEqual(60_000);
      }
      expect(timers.at(-1)).toBeGreaterThanOrEqual(45_000);
      await feed.refresh("stablecoins"); // the sixth stale copy in a row
      expect(timers.at(-1)).toBeGreaterThan(60_000);
      for (let n = 0; n < 4; n++) await feed.refresh("stablecoins");
      expect(timers.at(-1)).toBeLessThanOrEqual(300_000);
      expect(timers.at(-1)).toBeGreaterThanOrEqual(225_000);
      stale = false; await feed.refresh("stablecoins");
      stale = true; await feed.refresh("stablecoins");
      expect(timers.at(-1)).toBe(expected); // one good copy ends the outage
      feed.stop();
    }
  });

  it("retains missing and invalid supply bucket identities as null markers", () => {
    const out = sanitizePayload("stablecoins", { peggedAssets: [{
      id: "a", pegType: "peggedUSD", circulating: { peggedUSD: 10e6, peggedEUR: null, invalid: Infinity },
    }] }) as { peggedAssets: Array<{ circulating: Record<string, number | null> }> };
    expect(out.peggedAssets[0].circulating).toEqual({ peggedUSD: 10e6, peggedEUR: null, invalid: null });
  });

  it("tolerates null chain amounts instead of dropping the whole fleet", () => {
    const out = sanitizePayload("stablecoins", { peggedAssets: [
      { id: "a", name: "A", symbol: "A", pegType: "peggedUSD", circulating: { peggedUSD: 5 }, chainCirculating: { Arbitrum: { current: null }, Base: { current: 5 } }, chains: ["Base"] },
      { nope: true },
    ] }) as { peggedAssets: Array<{ id: string; chainCirculating: Record<string, unknown> }> };
    expect(out.peggedAssets.map((a) => a.id)).toEqual(["a"]);
    expect(Object.keys(out.peggedAssets[0].chainCirculating)).toEqual(["Base"]);
    expect(() => sanitizePayload("chains", { nope: 1 })).toThrow();
  });
});

describe("what a new snapshot may replace (BUG-22, BUG-24)", () => {
  const coin = (id: string) => ({ id, name: id, symbol: id, pegType: "peggedUSD", circulating: { peggedUSD: 5e6 }, chainCirculating: {}, chains: ["Ethereum"] });
  const fleet = (...ids: string[]) => ({ peggedAssets: ids.map(coin) });
  type Reply = { data: unknown; meta: ApiMeta | null; staleFallback?: boolean } | Error;
  /** A feed whose stablecoins reply is whatever `reply.current` holds. */
  function stableFeed(first: Reply) {
    const reply = { current: first };
    const h = harness((path) => (path === "/api/stablecoins" ? reply.current : ok(path)));
    const ids = () => h.feed.payloads.stablecoins!.data!.peggedAssets.map((a) => a.id);
    return { ...h, reply, ids, poll: async (next: Reply) => { reply.current = next; h.advance(60_000); await h.feed.refresh("stablecoins"); } };
  }

  it.each([
    ["every row malformed", { peggedAssets: [{ nope: true }, null, { id: "  ", pegType: "peggedUSD" }] }],
    ["a repeated id", { peggedAssets: [coin("a"), coin("b"), coin("a")] }],
  ])("keeps the last good fleet on a register with %s, then takes the next good one", async (_name, bad) => {
    const h = stableFeed({ data: fleet("a", "b"), meta: meta() });
    await h.feed.start();
    const saved = h.feed.payloads.stablecoins!.data;
    await h.poll({ data: bad, meta: meta() });
    expect(h.feed.payloads.stablecoins).toMatchObject({ failureKind: "invalid-payload", failureStreak: 1, fetchedAtMs: 1_000_000 });
    expect(h.feed.payloads.stablecoins!.data).toBe(saved);
    await h.poll({ data: fleet("c"), meta: meta() });
    expect(h.ids()).toEqual(["c"]);
    expect(h.feed.payloads.stablecoins!.failureKind).toBeNull();
    h.feed.stop();
  });

  it("clears a fleet on show only after two empty registers in a row; a first load may be empty at once", async () => {
    const h = stableFeed({ data: fleet("a"), meta: meta() });
    await h.feed.start();
    const empty = { data: { peggedAssets: [] }, meta: meta() };
    await h.poll(empty);
    expect(h.ids()).toEqual(["a"]);
    expect(h.feed.payloads.stablecoins).toMatchObject({ error: null, failureKind: null, fetchedAtMs: 1_000_000 }); // the kept reading keeps its age
    await h.poll({ data: fleet("a"), meta: meta() });
    await h.poll(empty);
    expect(h.ids()).toEqual(["a"]); // the good register between them started the count again
    await h.poll(empty);
    expect(h.ids()).toEqual([]);
    h.feed.stop();
    const cold = stableFeed(empty);
    await cold.feed.start();
    expect(cold.ids()).toEqual([]);
    cold.feed.stop();
  });

  it.each<[string, Reply]>([
    ["a failed", new FeedError("/api/stablecoins: HTTP 503", "http", 503)],
    ["a malformed", { data: { nope: 1 }, meta: meta() }],
    ["a rejected", { data: { peggedAssets: [{ nope: true }] }, meta: meta() }],
    ["an outdated", { data: fleet("old"), meta: { ...meta(), updatedAt: 400 }, staleFallback: true }],
    ["an outdated empty", { data: { peggedAssets: [] }, meta: { ...meta(), updatedAt: 400 }, staleFallback: true }],
    ["an empty fallback", { data: { peggedAssets: [] }, meta: meta(), staleFallback: true }],
  ])("starts the empty count again after %s poll between two empty registers (A14)", async (_name, between) => {
    const h = stableFeed({ data: fleet("a"), meta: meta() });
    await h.feed.start();
    const empty: Reply = { data: { peggedAssets: [] }, meta: meta() };
    await h.poll(empty); await h.poll(between);
    expect(h.ids()).toEqual(["a"]);
    await h.poll(empty);
    expect(h.ids()).toEqual(["a"]); // only the first in a row again
    await h.poll(empty);
    expect(h.ids()).toEqual([]);
    h.feed.stop();
  });

  it("never lets an older Warning 110 copy replace a newer reading, but takes a newer one", async () => {
    const at = (updatedAt: number): ApiMeta => ({ updatedAt, ageSeconds: 60, status: "fresh" });
    const h = stableFeed({ data: fleet("new"), meta: at(1000) });
    await h.feed.start();
    await h.poll({ data: fleet("old"), meta: at(400), staleFallback: true });
    expect(h.ids()).toEqual(["new"]);
    expect(h.feed.payloads.stablecoins).toMatchObject({ meta: { updatedAt: 1000 }, fetchedAtMs: 1_000_000, staleFallback: true });
    await h.poll({ data: fleet("newer"), meta: at(1500), staleFallback: true });
    expect(h.ids()).toEqual(["newer"]);
    h.feed.stop();
  });

  it("repairs a copy: the response itself is never changed", () => {
    const freeze = <T,>(v: T): T => { if (v && typeof v === "object") { Object.freeze(v); Object.values(v).forEach(freeze); } return v; };
    const input = freeze({ peggedAssets: [{ ...coin("a"), chainCirculating: { Base: { current: null } } }, { nope: true }] });
    const out = sanitizePayload("stablecoins", input) as { peggedAssets: unknown[] };
    expect(out.peggedAssets).toHaveLength(1);
    expect(input.peggedAssets).toHaveLength(2);
  });

  it("reads an array where the chain map belongs as no chain supply", () => {
    const out = sanitizePayload("stablecoins", { peggedAssets: [{ ...coin("a"), chainCirculating: [{ current: 5 }] }] }) as { peggedAssets: Array<{ chainCirculating: unknown }> };
    expect(out.peggedAssets[0].chainCirculating).toEqual({});
  });
});

describe("a feed that keeps polling (BUG-24)", () => {
  it("isolates a throwing listener: the others hear the update and the endpoint stays scheduled", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = harness(ok), heard = vi.fn();
    h.feed.subscribe(() => { throw new Error("listener failed"); });
    h.feed.subscribe(heard);
    await h.feed.start();
    expect(heard).toHaveBeenCalledTimes(7);
    expect(h.timers).toHaveLength(7);
    expect(logged).toHaveBeenCalledTimes(7);
    h.feed.stop(); logged.mockRestore();
  });

  it("keeps its own backoff when the server answers Retry-After: 0", async () => {
    let fail = false;
    const h = harness((path) => (fail && path === "/api/stablecoins" ? new FeedError("limited", "http", 503, "0") : ok(path)));
    await h.feed.start(); fail = true;
    await h.feed.refresh("stablecoins");
    expect(h.timers.at(-1)!.ms).toBe(30_000);
    h.feed.stop();
  });

  it("schedules a finite poll for an absurd but finite source age", () => {
    const delay = nextRefreshDelayMs("stablecoins", meta(1e306));
    expect(delay).toBeGreaterThanOrEqual(60_000);
    expect(delay).toBeLessThanOrEqual(900_000);
  });

  it("starts a new lifecycle with a clean failure count", async () => {
    let fail = false;
    const h = harness((path) => (fail && path === "/api/stablecoins" ? new Error("HTTP 503") : ok(path)));
    await h.feed.start(); fail = true;
    for (let n = 0; n < 4; n++) await h.feed.refresh("stablecoins");
    expect(h.timers.at(-1)!.ms).toBe(300_000);
    h.feed.stop();
    await h.feed.start();
    expect(h.feed.payloads.stablecoins!.failureStreak).toBe(1);
    expect(h.timers.map((t) => t.ms)).toContain(30_000);
    h.feed.stop();
  });
});

describe("source evidence at the fetch boundary", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });
  const controller = new AbortController();
  it.each([{}, { Age: "60" }, { "X-Data-Age": "-1" }, { "X-Data-Age": "NaN" }, { "X-Data-Age": "" }, { "X-Data-Age": "Infinity" }])("does not invent source freshness from %j", async (headers) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ coins: [] }, { headers })));
    expect((await defaultFetcher("/api/peg-summary", 900, controller.signal)).meta).toBeNull();
  });
  it("keeps Warning 110 outside metadata, and treats even a young dated fallback as stale", async () => {
    vi.spyOn(Date, "now").mockReturnValue(TRUTH_NOW);
    for (const dated of [false, true]) {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ coins: [], ...(dated ? { _meta: { updatedAt: TRUTH_NOW / 1000 - 5, ageSeconds: 5, status: "fresh" } } : {}) }, { headers: { Warning: '110 - "Response is stale"' } })));
      const result = await defaultFetcher("/api/peg-summary", 900, controller.signal);
      expect(result.staleFallback).toBe(true);
      expect(endpointTruth("pegSummary", { ...result, fetchedAtMs: TRUTH_NOW }, TRUTH_NOW)).toMatchObject({ state: "stale", reason: "stale-fallback", ageSec: dated ? 5 : null });
    }
  });
  it("exposes X-Pharos-Revalidating without demoting a healthy SWR copy to stale", async () => {
    vi.spyOn(Date, "now").mockReturnValue(TRUTH_NOW);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ _meta: { updatedAt: TRUTH_NOW / 1000 - 5, ageSeconds: 5, status: "fresh" } }, {
      headers: { "X-Pharos-Revalidating": "1" },
    })));
    const result = await defaultFetcher("/api/peg-summary", 900, controller.signal);
    expect(result.revalidating).toBe(true);
    expect(result.staleFallback).toBe(false);
    expect(endpointTruth("pegSummary", { ...result, fetchedAtMs: TRUTH_NOW }, TRUTH_NOW)).toMatchObject({ state: "current", reason: null });
  });
  it("combines source/header/cache age once and preserves ordinary input degradation", async () => {
    vi.spyOn(Date, "now").mockReturnValue(TRUTH_NOW);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ _meta: { updatedAt: TRUTH_NOW / 1000 - 20, ageSeconds: 20, status: "degraded" } }, { headers: { "X-Data-Age": "40", Age: "10" } })));
    const result = await defaultFetcher("/api/peg-summary", 900, controller.signal);
    expect(result.meta).toMatchObject({ ageSeconds: 50, updatedAt: TRUTH_NOW / 1000 - 50, status: "degraded" });
    expect(endpointTruth("pegSummary", { ...result, fetchedAtMs: TRUTH_NOW }, TRUTH_NOW).state).toBe("current");
  });
  it.each([-1, NaN, Infinity])("rejects malformed source ages: %s", async (ageSeconds) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ _meta: { updatedAt: TRUTH_NOW / 1000, ageSeconds, status: "fresh" } })));
    expect((await defaultFetcher("/api/peg-summary", 900, controller.signal)).meta).toBeNull();
  });
  it("preserves HTTP status and Retry-After in typed failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 429, headers: { "Retry-After": "120" } })));
    await expect(defaultFetcher("/api/chains", 900, controller.signal)).rejects.toMatchObject({ kind: "http", status: 429, retryAfter: "120" });
  });
  it("times out a stalled body and releases its timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({ start() {} }))));
    const pending = defaultFetcher("/api/chains", 900, controller.signal);
    const checked = expect(pending).rejects.toMatchObject({ kind: "timeout" });
    await vi.advanceTimersByTimeAsync(15_000); await checked;
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(["https://api.pharos.watch/api/chains", "//api.pharos.watch/api/chains", "/api/../health"])("rejects paths outside the same-origin API: %s", async (path) => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    await expect(defaultFetcher(path, 900, controller.signal)).rejects.toMatchObject({ kind: "invalid-payload" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("malformed enrichment containment", () => {
  const bad: Array<[EndpointKey, ProjectionJson]> = [
    ["pegSummary", { coins: [null] }], ["safetyGrades", { grades: [null] }], ["chains", { chains: [null] }],
    ["stress", { signals: [] }], ["stress", { signals: { a: { score: "90", band: "ALERT" } } }],
    ["mintBurn", { hourly: [{ hourTs: 1, netFlowUsd: "bad", mintVolumeUsd: 1, burnVolumeUsd: 1 }] }],
    ["mintBurn", { hourly: [], coins: [null] }], ["mintBurn", { hourly: [], scope: [] }],
    ["stability", { history: [], current: { score: 90, band: "BEDROCK", inputDegradation: { dewsUnavailable: "true" } } }],
  ];
  it.each(bad)("rejects the entire %s snapshot, then accepts the next good refresh", async (key, body) => {
    const good = endpointProjector(key)(upstreamFixtures()[key]);
    let response: unknown = good;
    const h = harness((path) => path === PHAROSVILLE_ENDPOINT_REGISTRY[key].path ? { data: response, meta: meta() } : ok(path));
    await h.feed.start();
    const saved = h.feed.payloads[key]!.data;
    response = endpointProjector(key)(body);
    await h.feed.refresh(key);
    expect(h.feed.payloads[key]).toMatchObject({ data: saved, failureKind: "invalid-payload", failureStreak: 1, nextRetryAtMs: 1_600_000 });
    expect(h.feed.payloads[key]!.data).toBe(saved);
    response = good;
    await h.feed.refresh(key);
    expect(h.feed.payloads[key]).toMatchObject({ failureKind: null, failureStreak: 0, error: null, nextRetryAtMs: null });
    h.feed.stop();
  });
  it("rejects non-finite values and arrays masquerading as containers", () => {
    expect(() => sanitizePayload("chains", { chains: [{ id: "a", name: "A", totalUsd: Infinity }] })).toThrow(FeedError);
    expect(() => sanitizePayload("pegSummary", { coins: [{ id: "a", currentDeviationBps: NaN, activeDepeg: false }] })).toThrow(FeedError);
    expect(() => sanitizePayload("stability", { history: [], current: [] })).toThrow(FeedError);
    expect(() => sanitizePayload("mintBurn", { hourly: [{ hourTs: 0, netFlowUsd: 0, mintVolumeUsd: -1, burnVolumeUsd: 0 }] })).toThrow(FeedError);
    expect(sanitizePayload("stress", { signals: { a: null } })).toEqual({ signals: { a: null } });
    // the model calls string methods on these
    for (const field of ["ratingStatus", "notRatedReason"]) {
      expect(() => sanitizePayload("safetyGrades", { grades: [{ id: "a", grade: "NR", [field]: 42 }] })).toThrow(FeedError);
      expect(() => sanitizePayload("safetyGrades", { grades: [{ id: "a", grade: "NR", [field]: null }] })).not.toThrow();
    }
    expect(() => sanitizePayload("stress", { signals: { a: { score: 1, band: ["CALM"] } } })).toThrow(FeedError);
    expect(() => sanitizePayload("stability", { history: [], current: { score: 91, band: ["BEDROCK"] } })).toThrow(FeedError);
  });
});

describe("classified retry lifecycle", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
  it.each([0, 1])("jitters backoff by ±20%% and caps it at ten minutes (random=%s)", async (random) => {
    let fail = false;
    const timers: number[] = [];
    const feed = new HarbourFeed({ random: () => random, fetcher: async (path) => { if (fail) throw new FeedError("network", "network"); return ok(path); }, setTimer: (_fn, ms) => { timers.push(ms); return 0; }, clearTimer: () => {} });
    await feed.start(); fail = true;
    for (let n = 0; n < 7; n++) {
      await feed.refresh("stablecoins");
      expect(timers.at(-1)).toBe(Math.min(600_000, [30_000, 60_000, 120_000, 300_000, 600_000, 600_000, 600_000][n] * (random ? 1.2 : 0.8)));
      expect(feed.payloads.stablecoins?.failureStreak).toBe(n + 1);
    }
    feed.stop();
  });
  it("treats HTTP 500 as transient backoff instead of a ten-minute contract lockout", async () => {
    vi.useFakeTimers(); vi.setSystemTime(TRUTH_NOW);
    const calls: string[] = [], timers: number[] = [];
    const win = new EventTarget(), doc = new EventTarget();
    let fail = false;
    const feed = new HarbourFeed({
      random: () => 0.5, windowTarget: win, documentTarget: doc, isHidden: () => false, isOnline: () => true,
      fetcher: async (path) => { calls.push(path); if (fail && path === "/api/stablecoins") throw new FeedError("/api/stablecoins: HTTP 500", "http", 500); return ok(path); },
      setTimer: (_fn, ms) => { timers.push(ms); return timers.length; }, clearTimer: () => {},
    });
    await feed.start(); fail = true; await feed.refresh("stablecoins");
    expect(feed.payloads.stablecoins).toMatchObject({ failureKind: "http", failureStreak: 1, nextRetryAtMs: TRUTH_NOW + 30_000 });
    expect(timers.at(-1)).toBe(30_000);
    const before = calls.length;
    win.dispatchEvent(new Event("online")); doc.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve(); await Promise.resolve();
    expect(calls).toHaveLength(before + 1);
    feed.stop();
  });
  it("retries a cold-start failure in 2-3s, then resumes normal exponential backoff", async () => {
    vi.useFakeTimers(); vi.setSystemTime(TRUTH_NOW);
    const timers: number[] = [];
    let stableFailures = 0;
    const feed = new HarbourFeed({
      random: () => 0.5,
      fetcher: async (path) => {
        if (path === "/api/stablecoins" && stableFailures < 2) { stableFailures++; throw new FeedError("/api/stablecoins: HTTP 500", "http", 500); }
        return ok(path);
      },
      setTimer: (_fn, ms) => { timers.push(ms); return timers.length; }, clearTimer: () => {},
    });
    await feed.start();
    expect(feed.payloads.stablecoins).toMatchObject({ data: null, failureKind: "http", failureStreak: 1, nextRetryAtMs: TRUTH_NOW + 2_500 });
    expect(timers.filter((ms) => ms < 10_000)).toEqual([2_500]);
    await feed.refresh("stablecoins");
    expect(feed.payloads.stablecoins).toMatchObject({ failureStreak: 2, nextRetryAtMs: TRUTH_NOW + 30_000 });
    expect(timers.at(-1)).toBe(30_000);
    await feed.refresh("stablecoins");
    expect(feed.payloads.stablecoins).toMatchObject({ failureKind: null, failureStreak: 0, error: null, nextRetryAtMs: null, fetchedAtMs: TRUTH_NOW });
    expect(timers.at(-1)).toBe(885_000);
    feed.stop();
  });
  it("parses Retry-After seconds/dates, rejects malformed values and caps at an hour", () => {
    expect(retryAfterMs("120", TRUTH_NOW)).toBe(120_000);
    expect(retryAfterMs(new Date(TRUTH_NOW + 120_000).toUTCString(), TRUTH_NOW)).toBe(120_000);
    expect(retryAfterMs("99999", TRUTH_NOW)).toBe(3600_000);
    for (const value of [null, "", "-1", "1.5", "tomorrow", "Infinity", new Date(TRUTH_NOW - 1000).toUTCString()]) expect(retryAfterMs(value, TRUTH_NOW)).toBeNull();
  });
  it("honors Retry-After on a cold-start normalized 502 instead of the 2.5s retry", async () => {
    vi.useFakeTimers(); vi.setSystemTime(TRUTH_NOW);
    const timers: number[] = [];
    const feed = new HarbourFeed({
      random: () => 0.5,
      fetcher: async (path) => {
        if (path === "/api/stablecoins") throw new FeedError("/api/stablecoins: HTTP 502", "http", 502, "120");
        return ok(path);
      },
      setTimer: (_fn, ms) => { timers.push(ms); return timers.length; }, clearTimer: () => {},
    });
    await feed.start();
    expect(feed.payloads.stablecoins).toMatchObject({ failureKind: "http", failureStreak: 1, nextRetryAtMs: TRUTH_NOW + 120_000 });
    expect(timers).toContain(120_000);
    expect(timers.filter((ms) => ms < 10_000)).toEqual([]);
    feed.stop();
  });
  it.each([429, 502, 503])("respects HTTP %s Retry-After on wake; refreshes only failed/due endpoints and removes listeners", async (status) => {
    vi.useFakeTimers(); vi.setSystemTime(TRUTH_NOW);
    const win = new EventTarget(), doc = new EventTarget();
    const removeWin = vi.spyOn(win, "removeEventListener"), removeDoc = vi.spyOn(doc, "removeEventListener");
    let fail = false, hidden = false;
    const calls: string[] = [];
    const feed = new HarbourFeed({ windowTarget: win, documentTarget: doc, isHidden: () => hidden, isOnline: () => true, fetcher: async (path) => {
      calls.push(path); if (fail && path === "/api/stablecoins") throw new FeedError("limited", "http", status, "120"); return ok(path);
    } });
    await feed.start(); fail = true; await feed.refresh("stablecoins");
    expect(feed.payloads.stablecoins?.nextRetryAtMs).toBe(TRUTH_NOW + 120_000);
    for (const event of [new Event("online"), new Event("visibilitychange")]) { win.dispatchEvent(event); doc.dispatchEvent(event); }
    await Promise.resolve(); expect(calls).toHaveLength(8);
    hidden = true; await vi.advanceTimersByTimeAsync(120_000); expect(calls).toHaveLength(8);
    hidden = false; fail = false; doc.dispatchEvent(new Event("visibilitychange")); win.dispatchEvent(new Event("online"));
    await Promise.resolve(); await Promise.resolve();
    expect(calls).toHaveLength(9);
    expect(feed.payloads.stablecoins?.failureKind).toBeNull();
    feed.stop();
    expect(removeWin).toHaveBeenCalledWith("online", expect.any(Function));
    expect(removeDoc).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    win.dispatchEvent(new Event("online")); expect(calls).toHaveLength(9);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("holds a wake to the deadline it shows when the server asks for less than the local floor (A22)", async () => {
    vi.useFakeTimers(); vi.setSystemTime(TRUTH_NOW);
    const win = new EventTarget();
    let failure: FeedError | null = null, calls = 0;
    const feed = new HarbourFeed({ windowTarget: win, isHidden: () => false, isOnline: () => true, random: () => 0.5, fetcher: async (path) => {
      if (path !== "/api/stablecoins") return ok(path);
      calls++; if (failure) throw failure; return ok(path);
    } });
    const wake = async () => { win.dispatchEvent(new Event("online")); for (let i = 0; i < 6; i++) await Promise.resolve(); };
    await feed.start();
    for (const after of ["0", "1"]) {
      failure = new FeedError("limited", "http", 429, after);
      await feed.refresh("stablecoins");
      const due = feed.payloads.stablecoins!.nextRetryAtMs!, made = calls;
      expect(due - Date.now()).toBeGreaterThanOrEqual(30_000);
      vi.setSystemTime(due - 1); await wake();
      expect(calls).toBe(made);
      vi.setSystemTime(due); failure = null; await wake();
      expect(calls).toBe(made + 1);
    }
    // with no deadline from the server, coming back online retries at once
    failure = new FeedError("network", "network");
    await feed.refresh("stablecoins");
    failure = null;
    const made = calls;
    await wake();
    expect(calls).toBe(made + 1);
    expect(feed.payloads.stablecoins?.failureKind).toBeNull();
    feed.stop();
  });
  it("shares one promise per endpoint across timer, explicit and wake refreshes", async () => {
    let resolve!: (value: Awaited<ReturnType<Fetcher>>) => void;
    const pending = new Promise<Awaited<ReturnType<Fetcher>>>((r) => { resolve = r; });
    let slow = false;
    const fetcher = vi.fn(async (path: string) => slow && path === "/api/stablecoins" ? pending : ok(path));
    const feed = new HarbourFeed({ fetcher, setTimer: () => 0, clearTimer: () => {} });
    await feed.start(); slow = true;
    const first = feed.refresh("stablecoins"), second = feed.refresh("stablecoins");
    expect(first).toBe(second); expect(fetcher).toHaveBeenCalledTimes(8);
    resolve(ok("/api/stablecoins")); await first; feed.stop();
  });
  it("pauses offline attempts, retries overdue sources on reconnect, and leaves source age alone", async () => {
    vi.useFakeTimers(); vi.setSystemTime(TRUTH_NOW);
    let online = true;
    const win = new EventTarget();
    const fetcher = vi.fn(async (path: string) => ok(path));
    const feed = new HarbourFeed({ fetcher, windowTarget: win, isOnline: () => online, isHidden: () => false });
    await feed.start(); online = false;
    const saved = feed.payloads.stablecoins;
    await vi.advanceTimersByTimeAsync(900_000);
    expect(fetcher).toHaveBeenCalledTimes(7);
    expect(feed.payloads.stablecoins).toBe(saved);
    online = true; win.dispatchEvent(new Event("online"));
    await Promise.resolve(); await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(11); // the four 15-minute producers, no healthy 30-minute refresh
    feed.stop(); expect(vi.getTimerCount()).toBe(0);
  });
});
