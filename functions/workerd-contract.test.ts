import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PHAROSVILLE_PROJECTION_EPOCH } from "../shared/lib/pharosville-endpoint-registry";
import { BASE_SECURITY_RESPONSE_HEADERS, buildRefreshFailureCacheKey, lastGoodGeneration } from "./_shared";

/**
 * The Functions run in the runtime that serves them: `workerd`, through the Miniflare that ships with `wrangler`. The
 * other suites run in Node against a Map-backed cache and a stand-in `HTMLRewriter`, so they cannot see what
 * `caches.default` drops from a stored response or what the real rewriter writes.
 *
 * Offline by construction: upstream and the static assets are answered here. Skipped locally where the platform's `workerd`
 * binary is not installed or cannot run.
 */
let probeError: unknown;
const WORKERD: boolean = (() => {
  try {
    const entry = createRequire(import.meta.url)("workerd") as string | { default: string };
    return execFileSync(typeof entry === "string" ? entry : entry.default, ["--version"], { stdio: "pipe", timeout: 10_000 }).length > 0;
  } catch (error) {
    probeError = error;
    return false;
  }
})();

if (Boolean(process.env.CI) && process.env.CI !== "false" && !WORKERD) {
  throw new Error("workerd is required in CI to run the Pages Functions contract tests", { cause: probeError });
}

const ORIGIN = "https://pharosville.pharos.watch";
const API_KEY = "contract-test-key";
const SHELL_HTML = readFileSync(fileURLToPath(new URL("../index.html", import.meta.url)), "utf8");
const COMPATIBILITY_DATE = readFileSync(fileURLToPath(new URL("../wrangler.toml", import.meta.url)), "utf8")
  .match(/^compatibility_date\s*=\s*"([^"]+)"/m)![1]!;

/**
 * Pages' file routing in miniature, plus probes that round-trip a response through `caches.default`, read a stored entry's
 * headers and evict one. It settles `waitUntil` work before answering, so a test never races a cache write.
 */
const WORKER = `
import * as api from "./api/[[path]]";
import * as log from "./_log";
import * as home from "./index";
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/__probe") {
      const key = new Request("${ORIGIN}/__probe-entry");
      await caches.default.put(key, new Response("{}", { headers: await request.json() }));
      const stored = await caches.default.match(key);
      return Response.json(Object.fromEntries(stored.headers));
    }
    if (pathname === "/__stored") {
      const stored = await caches.default.match(new Request(await request.text()));
      return Response.json(stored ? Object.fromEntries(stored.headers) : null);
    }
    if (pathname === "/__evict") return Response.json(await caches.default.delete(new Request(await request.text())));
    const route = pathname.startsWith("/api/") ? api : pathname === "/_log" ? log : home;
    const waiting = [];
    const response = await route.onRequest({
      request, env, params: {},
      waitUntil: (promise) => { waiting.push(promise); },
      next: (input) => env.ASSETS.fetch(input ?? request),
    });
    await Promise.all(waiting);
    return response;
  },
};`;

describe.skipIf(!WORKERD)("Pages Functions under workerd", () => {
  let mf: Miniflare;
  let upstream: { url: string; key: string | null }[] = [];
  let logs: string[] = [];
  let answer: () => { status?: number; body: unknown; delayMs?: number; headers?: Record<string, string> };

  beforeAll(async () => {
    // imported here, not at the top: Miniflare throws on import where the platform has no workerd binary
    const { convertV4MiniflareOptions, Miniflare, Response: EdgeResponse } = await import("miniflare");
    const bundle = await build({
      stdin: { contents: WORKER, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts" },
      bundle: true, write: false, format: "esm", target: "es2022", logLevel: "silent",
    });
    mf = new Miniflare(convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0]!.text,
      compatibilityDate: COMPATIBILITY_DATE,
      cf: false, // never fetch Cloudflare's sample request metadata
      handleStructuredLogs: ({ message }) => { logs.push(message); },
      bindings: { PHAROS_API_BASE: "https://api.pharos.watch", PHAROS_API_KEY: API_KEY },
      serviceBindings: {
        ASSETS: () => new EdgeResponse(SHELL_HTML, { headers: { "content-type": "text/html; charset=utf-8", etag: '"shell"' } }),
      },
      outboundService: async (request) => {
        upstream.push({ url: request.url, key: request.headers.get("x-api-key") });
        const { status = 200, body, delayMs = 0, headers = {} } = answer();
        await new Promise((done) => setTimeout(done, delayMs));
        return EdgeResponse.json(body, { status, headers });
      },
    }));
    await mf.ready;
  }, 60_000);
  afterAll(async () => { await mf?.dispose(); });
  beforeEach(() => { upstream = []; logs = []; answer = () => ({ body: { chains: [], globalChange7dPct: 1 } }); });

  const get = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => mf.dispatchFetch(`${ORIGIN}${path}`, init);
  const shortCopyUrl = (path: string) => `${ORIGIN}/api/__projection/${PHAROSVILLE_PROJECTION_EPOCH}${path}`;
  const lastGoodUrl = (path: string) => `${ORIGIN}/api/__last-good/api/__projection/${PHAROSVILLE_PROJECTION_EPOCH}${path}`;
  const storedHeaders = async (url: string) => await (await get("/__stored", { method: "POST", body: url })).json() as Record<string, string> | null;
  const evict = async (url: string) => await (await get("/__evict", { method: "POST", body: url })).json();
  const expectBaseHeaders = (headers: { get(name: string): string | null }) => {
    for (const [name, value] of Object.entries(BASE_SECURITY_RESPONSE_HEADERS)) expect(headers.get(name), name).toBe(value);
  };

  it("caches.default drops a 1xx Warning on the way through and keeps private x- headers", async () => {
    // RFC 7234 §4.3.4: `Warning: 110` never survives a put/match, so staleness kept across isolates needs its own header
    const response = await get("/__probe", {
      method: "POST",
      body: JSON.stringify({ "cache-control": "public, max-age=60", etag: '"probe"', warning: '110 - "Response is stale"', "x-pharosville-last-good-stored-at": "5" }),
    });
    const stored = await response.json() as Record<string, string>;
    expect(stored.warning).toBeUndefined();
    expect(stored["x-pharosville-last-good-stored-at"]).toBe("5");
    expect(stored.etag).toBe('"probe"');
  });

  it("proxies an allowlisted endpoint once, then answers it from caches.default", async () => {
    const first = await get("/api/chains");
    const body = await first.text();
    expect(first.status).toBe(200);
    expect(upstream).toEqual([{ url: "https://api.pharos.watch/api/chains", key: API_KEY }]);

    const second = await get("/api/chains");
    expect(second.status).toBe(200);
    expect(await second.text()).toBe(body);
    expect(upstream).toHaveLength(1);
    expect(second.headers.get("etag")).toBe(first.headers.get("etag"));
    for (const response of [first, second]) {
      expectBaseHeaders(response.headers);
      expect(JSON.stringify([...response.headers])).not.toContain(API_KEY);
    }
    expect(`${body}${logs.join("")}`).not.toContain(API_KEY);
  });

  it("records a failed refresh in caches.default beside the copy it failed to replace", async () => {
    const path = "/api/peg-summary";
    answer = () => ({ body: { coins: [] } });
    await (await get(path)).text();
    expect(await evict(shortCopyUrl(path))).toBe(true);

    answer = () => ({ status: 503, body: { error: "down" } });
    const first = await get(path);
    expect(first.headers.get("warning")).toBeNull();
    expect(first.headers.get("x-pharos-revalidating")).toBe("1");
    await first.text();
    expect(upstream).toHaveLength(2);
    expect(logs.some((line) => line.includes("PHAROSVILLE_PROXY_OUTCOME") && line.includes("upstream-5xx"))).toBe(true);

    // straight from the store, where no isolate's own memory of the failure can supply the warning
    const headers = (await storedHeaders(lastGoodUrl(path)))!;
    expect(headers["x-pharosville-stale"]).toBeUndefined();
    const failure = buildRefreshFailureCacheKey(new Request(lastGoodUrl(path)), lastGoodGeneration(new Headers(headers)));
    expect(await storedHeaders(failure.url)).toMatchObject({ "cache-control": "public, max-age=86400" });

    const second = await get(path);
    expect(second.status).toBe(200);
    expect(second.headers.get("warning")).toBe('110 - "Response is stale"');
    expect(second.headers.get("x-pharosville-stale")).toBeNull();
    expect(await second.json()).toEqual({ coins: [] });
  });

  it("deletes the copies from caches.default once a healthy upstream forbids storing them", async () => {
    const path = "/api/mint-burn-flows";
    answer = () => ({ body: { hourly: [], gauge: { score: 1 } } });
    await (await get(path)).text();
    expect(await evict(shortCopyUrl(path))).toBe(true);

    answer = () => ({ body: { hourly: [], gauge: { score: 2 } }, headers: { "cache-control": "no-cache" } });
    expect(await (await get(path)).json()).toMatchObject({ gauge: { score: 1 } });
    expect(await storedHeaders(lastGoodUrl(path))).toBeNull();
    const live = await get(path);
    expect(live.headers.get("warning")).toBeNull();
    expect(live.headers.get("cache-control")).toBe("no-cache");
    expect(await live.json()).toMatchObject({ gauge: { score: 2 } });
  });

  it("lets concurrent cold requests share one upstream call across request contexts", async () => {
    answer = () => ({ body: { signals: {} }, delayMs: 150 });
    const responses = await Promise.all(Array.from({ length: 4 }, () => get("/api/stress-signals")));
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ signals: {} });
    }
    expect(upstream).toHaveLength(1);
  });

  it("refuses unlisted paths and the reserved cache prefixes without calling upstream", async () => {
    for (const path of ["/api/health", "/api/__last-good/api/chains", "/api/__projection/api/chains"]) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
      expectBaseHeaders(response.headers);
      await response.text();
    }
    expect(upstream).toEqual([]);
  });

  it("rewrites the social card through the real HTMLRewriter, and only for a recognised subject", async () => {
    const plain = await get("/?t=12");
    expect(await plain.text()).toBe(SHELL_HTML);

    const card = await get("/?coin=USDC&t=12");
    const html = await card.text();
    expect(html).toMatch(/<title>USDC — [^<]+ in PharosVille<\/title>/);
    expect(html).toMatch(/<meta property="og:title" content="USDC — [^"]+ in PharosVille"/);
    expect(html).toMatch(/data-pv-sel="[^"]+"/);
    // the image and everything the card does not name stay as they shipped
    const image = SHELL_HTML.match(/<meta property="og:image"[^>]*>/)![0];
    expect(html).toContain(image);
  });

  it("gives the night shell its own validator", async () => {
    const day = await get("/?t=12"), night = await get("/?t=0");
    expect(day.headers.get("etag")).toBe('"shell"');
    expect(night.headers.get("etag")).toBe('"shell-night"');
    expect(await night.text()).not.toBe(await day.text());
  });

  it("answers /_log with the shared headers and holds the rate limit in caches.default", async () => {
    const refused = await get("/_log");
    expect(refused.status).toBe(405);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expectBaseHeaders(refused.headers);
    await refused.text();

    const report = () => get("/_log", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "cf-connecting-ip": "192.0.2.1" },
      body: JSON.stringify({}),
    });
    const first = await report();
    expect(first.status).not.toBe(429);
    await first.text();
    const second = await report();
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBe("10");
    expectBaseHeaders(second.headers);
    await second.text();
  });
});
