#!/usr/bin/env node

// Usage: node scripts/smoke-live.mjs [--url <origin>] [--timeout-ms <ms>] [--strict-freshness [--warn-enrichment-freshness]] [--help]
//
// --receipt FILE --sha FULL_SHA  optional canonical smoke/build identity receipt
// --url / SMOKE_UI_URL           origin to smoke (default https://pharosville.pharos.watch)
// --timeout-ms / SMOKE_TIMEOUT_MS  per-request timeout (default 10000)
// --strict-freshness / SMOKE_STRICT_FRESHNESS=1
//     Exit non-zero on anything the run reports at the warning tier: an
//     unavailable enrichment feed, data older than its producer cadence allows,
//     or payload findings the response contract permits but an operator would
//     want to act on. Off by default so an upstream enrichment outage, cadence
//     blip, or schema-legal payload cannot break deployment before an operator
//     has watched the signal; on once they have, which is the only thing that
//     keeps a warning from being decoration.
// --warn-enrichment-freshness
//     With --strict-freshness, keep one finding at the warning tier: a
//     warning-tier endpoint (PHAROSVILLE_SMOKE_WARNING_ENDPOINTS) published late
//     but within ENRICHMENT_LAG_MULTIPLIER. Its HTTP errors, Warning 110 and
//     longer delays still fail, as does every finding on the other endpoints.

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { SECURITY_HEADER_DEFINITIONS } from "./pharosville/check-security-headers.mjs";

const require = createRequire(import.meta.url);
const {
  PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS,
  PHAROSVILLE_SMOKE_PANEL_ENDPOINTS,
  PHAROSVILLE_SMOKE_LIVE_BLOCKED_VARIANTS,
  PHAROSVILLE_SMOKE_WARNING_ENDPOINTS,
} = require("../shared/lib/pharosville-smoke-matrix.ts");
const { CRON_INTERVALS_CLIENT } = require("../shared/lib/cron-intervals-client.ts");

const { hasStaleWarning } = require("../shared/lib/warning-header.ts");

const USAGE = `Usage: node scripts/smoke-live.mjs [options]

  --url <origin>        origin to smoke (SMOKE_UI_URL, default https://pharosville.pharos.watch)
  --timeout-ms <ms>     per-request timeout (SMOKE_TIMEOUT_MS, default 10000)
  --strict-freshness    fail on warning-tier findings too (SMOKE_STRICT_FRESHNESS=1)
  --warn-enrichment-freshness
                        with --strict-freshness, only warn when an enrichment feed is published late
  --receipt <file>      write a smoke/build identity receipt
  --sha <full sha>      source revision recorded in the receipt
  -h, --help            print this and exit`;

/** Throws on an unknown flag, a missing value or a positional: a typo in `--strict-freshness` must not run a weaker smoke. */
export function parseSmokeArgs(argv, env = {}) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      url: { type: "string" },
      "timeout-ms": { type: "string" },
      "strict-freshness": { type: "boolean" },
      "warn-enrichment-freshness": { type: "boolean" },
      receipt: { type: "string" },
      sha: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const timeoutMs = Number(values["timeout-ms"] ?? (env.SMOKE_TIMEOUT_MS || 10_000));
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error(`Invalid smoke timeout: ${values["timeout-ms"] ?? env.SMOKE_TIMEOUT_MS}`);
  const base = new URL(values.url ?? (env.SMOKE_UI_URL || "https://pharosville.pharos.watch"));
  base.pathname = "/";
  base.search = "";
  base.hash = "";
  return {
    base,
    timeoutMs,
    help: values.help ?? false,
    receiptPath: values.receipt && resolve(values.receipt),
    sourceSha: values.sha,
    strictFreshness: values["strict-freshness"] ?? env.SMOKE_STRICT_FRESHNESS === "1",
    warnEnrichmentFreshness: values["warn-enrichment-freshness"] ?? false,
  };
}

const enforcesSecurityHeaders = ({ base }) => base.protocol === "https:";

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertArray(value, label, { nonEmpty = false } = {}) {
  assert(Array.isArray(value), `${label} must be an array`);
  if (nonEmpty) assert(value.length > 0, `${label} must not be empty`);
}

export function assertSecurityHeaders(headers, path) {
  for (const [name, { findings }] of Object.entries(SECURITY_HEADER_DEFINITIONS)) {
    const value = headers.get(name);
    if (!value) throw new Error(`${path} missing security header: ${name}`);
    const problems = findings(value, { document: !path.startsWith("/api/") });
    if (problems.length > 0) throw new Error(`${path} has invalid ${name} (${problems.join(", ")}): ${value}`);
  }
}

function assertNumber(value, label) {
  assert(typeof value === "number" && Number.isFinite(value), `${label} must be a finite number`);
}

async function smokeFetch({ base, timeoutMs }, path, init = {}) {
  const url = new URL(path, base);
  try {
    return await fetch(url, {
      redirect: "manual",
      ...init,
      headers: {
        Accept: "application/json,text/html;q=0.9,*/*;q=0.8",
        ...init.headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new Error(`${url.toString()} timed out after ${timeoutMs}ms`, { cause: error });
    }
    throw error;
  }
}

async function expectOk(options, path) {
  const response = await smokeFetch(options, path);
  if (!response.ok) {
    throw new Error(`${new URL(path, options.base).toString()} returned ${response.status}`);
  }
  if (enforcesSecurityHeaders(options)) assertSecurityHeaders(response.headers, path);
  return response;
}

async function expectJson(options, path) {
  const response = await expectOk(options, path);
  const proxyMarker = response.headers.get("x-pharosville-proxy");
  assert(proxyMarker === "1", `${path} is missing x-pharosville-proxy: 1`);

  const contentType = response.headers.get("content-type") ?? "";
  assert(contentType.includes("application/json"), `${path} returned non-JSON content-type: ${contentType || "missing"}`);

  const json = await response.json();
  assert(isRecord(json), `${path} returned a non-object JSON payload`);
  return { json, response };
}

async function expectBlocked(options, path, expectedStatuses, init) {
  const response = await smokeFetch(options, path, init);
  if (!expectedStatuses.includes(response.status)) {
    throw new Error(`${new URL(path, options.base).toString()} should be blocked with ${expectedStatuses.join("/")} but got ${response.status}`);
  }
}

const endpointValidatorsByPath = {
  "/api/depeg-events?stablecoin=usdc-circle&limit=30": (json) => {
    assertArray(json.events, "depegEvents.events");
    assertNumber(json.total, "depegEvents.total");
    for (const event of json.events) {
      assert(isRecord(event), "depegEvents event must be an object");
      assertNumber(event.startedAt, "event.startedAt");
      if (event.endedAt !== null) assertNumber(event.endedAt, "event.endedAt");
      assertNumber(event.peakDeviationBps, "event.peakDeviationBps");
      assert(["above", "below"].includes(event.direction), "Invalid depeg direction");
      assert(["live", "backfill"].includes(event.source), "Invalid depeg source");
    }
  },
  "/api/stablecoin-reserves/usdc-circle": (json) => {
    assert(json.stablecoinId === "usdc-circle", "Reserves subject mismatch");
    assert(["live", "live-stale", "curated-fallback", "template-fallback", "unavailable"].includes(json.mode), "Invalid reserves mode");
    assert(typeof json.estimated === "boolean", "Missing reserve estimate evidence");
    assertArray(json.reserves, "reserves.reserves");
    for (const slice of json.reserves) {
      assert(typeof slice.name === "string", "Missing reserve slice name");
      assertNumber(slice.pct, "reserves.pct");
      assert(slice.pct > 0 && slice.pct <= 100, "Invalid reserve percentage");
      assert(["very-low", "low", "medium", "high", "very-high"].includes(slice.risk), "Invalid reserve risk");
    }
    for (const link of [json.displayUrl, ...(json.evidenceUrls ?? [])].filter((value) => value != null)) {
      const url = new URL(link);
      assert(url.protocol === "https:" && !url.username && !url.password, "Unsafe reserve evidence URL");
    }
  },
  "/api/dex-liquidity": (json) => {
    assert(gzipSync(JSON.stringify(json)).byteLength <= 30_000, "Projected DEX liquidity exceeds the 30 KB gzip budget");
    for (const [id, row] of Object.entries(json)) {
      if (id === "_meta") continue;
      assert(isRecord(row), "Liquidity row must be an object");
      for (const field of ["totalTvlUsd", "effectiveTvlUsd", "coverageConfidence", "updatedAt"]) assertNumber(row[field], `liquidity.${field}`);
      if (row.liquidityScore !== null) assertNumber(row.liquidityScore, "liquidity.liquidityScore");
      assert([null, "primary", "mixed", "fallback", "legacy", "unobserved"].includes(row.coverageClass), "Invalid liquidity coverage class");
      assert(["unobserved", "measured", "partial_measured", "observed_unmeasured"].includes(row.liquidityEvidenceClass), "Invalid liquidity evidence class");
      assert(typeof row.hasMeasuredLiquidityEvidence === "boolean" && typeof row.methodologyVersion === "string", "Missing liquidity methodology/evidence");
    }
    return json["usdc-circle"] ? [] : ["/api/dex-liquidity carries no usdc-circle observation"];
  },
  "/api/stablecoins": (json) => {
    assertArray(json.peggedAssets, "stablecoins.peggedAssets", { nonEmpty: true });
  },
  "/api/chains": (json) => {
    assertArray(json.chains, "chains.chains", { nonEmpty: true });
    assertNumber(json.globalChange7dPct, "chains.globalChange7dPct");
  },
  "/api/stability-index?detail=true": (json) => {
    assert(json.current === null || isRecord(json.current), "stability.current must be null or an object");
    assertArray(json.history, "stability.history");
  },
  "/api/peg-summary": (json) => {
    assertArray(json.coins, "pegSummary.coins", { nonEmpty: true });
  },
  "/api/stress-signals": (json) => {
    assert(isRecord(json.signals), "stress.signals must be an object");
  },
  "/api/safety-grades": (json) => {
    assertArray(json.grades, "safetyGrades.grades", { nonEmpty: true });
  },
  // The standalone projection retains panel flows and scope, not the upstream
  // aggregate gauge. Empty scope/coin coverage remains an honest warning.
  "/api/mint-burn-flows": (json) => {
    assertArray(json.hourly, "mintBurn.hourly");
    assertArray(json.coins, "mintBurn.coins");

    const warnings = [];
    if (json.coins.length === 0) {
      warnings.push("/api/mint-burn-flows carries no coins, so no ship shows a flow");
    }
    // The harbour allocation renormalises over this scope, so an empty or
    // missing chain list silently marks every harbour untracked.
    if (!isRecord(json.scope) || !Array.isArray(json.scope.chainIds) || json.scope.chainIds.length === 0) {
      warnings.push("/api/mint-burn-flows has no scope.chainIds, so every harbour reads untracked");
    }
    return warnings;
  },
};

// Data older than this many producer intervals means the upstream writer is
// stuck rather than merely late.
export const FRESHNESS_INTERVAL_MULTIPLIER = 3;

// How late an enrichment feed may run before --warn-enrichment-freshness stops excusing it: 4 h for the 900 s
// safety-grades producer, whose routine jitter reached 6,417 s in December 2026 while real outages ran past 30 h.
export const ENRICHMENT_LAG_MULTIPLIER = 16;

// The endpoint registry is TypeScript with extensionless imports Node cannot
// require, so read its cadence wiring out of the source instead of restating
// the intervals here.
export function parseProducerIntervalsByKey(registrySource, cronIntervals) {
  const intervals = {};
  for (const match of registrySource.matchAll(/(\w+):\s*\{[^}]*?producerIntervalSec:\s*CRON_INTERVALS\["([^"]+)"]/g)) {
    const [, key, job] = match;
    const interval = cronIntervals[job];
    if (!Number.isFinite(interval)) {
      throw new Error(`Endpoint registry entry ${key} references unknown cron job: ${job}`);
    }
    intervals[key] = interval;
  }
  if (Object.keys(intervals).length === 0) {
    throw new Error("Could not parse producer intervals from the PharosVille endpoint registry.");
  }
  return intervals;
}

const producerIntervalsByKey = parseProducerIntervalsByKey(
  readFileSync(new URL("../shared/lib/pharosville-endpoint-registry.ts", import.meta.url), "utf8"),
  CRON_INTERVALS_CLIENT,
);
Object.assign(producerIntervalsByKey, {
  depegEvents: CRON_INTERVALS_CLIENT["sync-stablecoins"],
  stablecoinReserves: CRON_INTERVALS_CLIENT["sync-live-reserves"],
  dexLiquidity: CRON_INTERVALS_CLIENT["sync-dex-liquidity"],
});

// Where each payload carries its publication time. The Pages Function projects responses
// (docs/pharosville/CONTRACTS.md) and keeps `_meta`, so `_meta.updatedAt` is the fallback when a
// projected body no longer carries the upstream top-level timestamp. Only the endpoints that ship
// an `_meta` envelope get the status/ageSeconds half of the check.
const metaUpdatedAt = (json) => json._meta?.updatedAt;
/** The older of the reading and its last successful sync: either alone can look fresh while the other has stopped. */
const reservesUpdatedAt = (json) => {
  const times = [json.liveAt, json.sync?.lastSuccessAt].filter(Number.isFinite);
  return times.length > 0 ? Math.min(...times) : undefined;
};
const freshnessSourcesByPath = {
  "/api/depeg-events?stablecoin=usdc-circle&limit=30": { key: "depegEvents", readUpdatedAt: metaUpdatedAt },
  "/api/stablecoin-reserves/usdc-circle": { key: "stablecoinReserves", readUpdatedAt: reservesUpdatedAt, maxAgeSec: 8 * 3600 },
  "/api/dex-liquidity": { key: "dexLiquidity", readUpdatedAt: (json) => json["usdc-circle"]?.updatedAt ?? metaUpdatedAt(json) },
  "/api/stablecoins": { key: "stablecoins", readUpdatedAt: metaUpdatedAt },
  "/api/chains": { key: "chains", readUpdatedAt: (json) => json.updatedAt ?? metaUpdatedAt(json) },
  "/api/stability-index?detail=true": { key: "stability", readUpdatedAt: (json) => json.current?.computedAt ?? metaUpdatedAt(json) },
  "/api/peg-summary": { key: "pegSummary", readUpdatedAt: (json) => json.methodology?.asOf ?? metaUpdatedAt(json) },
  "/api/stress-signals": { key: "stress", readUpdatedAt: (json) => json.updatedAt ?? metaUpdatedAt(json) },
  "/api/safety-grades": { key: "safetyGrades", readUpdatedAt: (json) => json.updatedAt ?? metaUpdatedAt(json) },
  "/api/mint-burn-flows": { key: "mintBurn", readUpdatedAt: (json) => json.updatedAt ?? metaUpdatedAt(json) },
};

// This clock and the producer's may disagree by this much before a publication time counts as invalid.
const CLOCK_SKEW_SEC = 30;

export function findFreshnessProblems(path, json, freshness, nowSec, headers) {
  const budgetSec = freshness.maxAgeSec ?? freshness.producerIntervalSec * FRESHNESS_INTERVAL_MULTIPLIER;
  const budget = `the ${budgetSec}s budget (${freshness.maxAgeSec != null
    ? `explicit ${budgetSec}s override`
    : `${FRESHNESS_INTERVAL_MULTIPLIER}x the ${freshness.producerIntervalSec}s producer interval`})`;
  const meta = isRecord(json._meta) ? json._meta : null;
  const isReserves = freshness.key === "stablecoinReserves";
  const problems = [];
  if ([headers?.get("warning"), meta?.warning].some((warning) => typeof warning === "string" && hasStaleWarning(warning))) {
    problems.push(`${path} is a stale last-good response (Warning 110)`);
  }
  if (isReserves) {
    if (json.mode === "live-stale" || json.sync?.stale) problems.push(`${path} reports stale reserve sync`);
    if (json.mode !== "live" || json.estimated || json.provenance?.freshnessMode !== "verified") {
      problems.push(`${path} reserve freshness is unverified (${json.mode})`);
      return problems;
    }
  }

  // Two independent measures, as in `shared/lib/source-freshness.ts`. A publication time already spans the CDN's share;
  // a reported age was counted when the response left the producer, so `Age` is added to that one only.
  const updatedAt = freshness.readUpdatedAt(json);
  const dated = Number.isFinite(updatedAt);
  const wallAge = dated ? nowSec - updatedAt : null;
  if (dated && (updatedAt < 0 || wallAge < -CLOCK_SKEW_SEC)) problems.push(`${path} exposes an invalid publication timestamp`);

  const ageHeader = (name) => {
    const raw = headers?.get(name);
    const value = raw == null || !raw.trim() ? NaN : Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
  };
  const metaAge = Number.isFinite(meta?.ageSeconds) && meta.ageSeconds >= 0 ? meta.ageSeconds : null;
  // The header dates the relayed row; a reserve reading is only as fresh as its own `liveAt` and sync.
  const dataAge = isReserves ? null : ageHeader("x-data-age");
  const reportedAge = metaAge === null && dataAge === null ? null : Math.max(metaAge ?? 0, dataAge ?? 0) + (ageHeader("age") ?? 0);

  if (!dated && (isReserves || reportedAge === null)) problems.push(`${path} exposes no publication timestamp to age-check`);
  const effectiveAge = Math.round(Math.max(0, wallAge ?? 0, reportedAge ?? 0));
  if (effectiveAge > budgetSec) {
    problems.push((wallAge ?? 0) >= (reportedAge ?? 0)
      ? `${path} was published ${effectiveAge}s ago, over ${budget}`
      : `${path} reports ${(metaAge ?? -1) >= (dataAge ?? -1) ? `_meta.ageSeconds ${Math.round(metaAge)}` : `X-Data-Age ${Math.round(dataAge)}`}, ${effectiveAge}s with its CDN Age, over ${budget}`);
  }
  if (meta && meta.status !== "fresh" && meta.status !== "degraded") {
    problems.push(`${path} reports _meta.status ${JSON.stringify(meta.status)}`);
  }

  return problems;
}

/** Splits an endpoint's freshness findings into those strict mode fails on and an enrichment feed's tolerable lag. */
export function classifyFreshness({ path, freshness, warningOnly }, json, nowSec, headers, warnEnrichmentFreshness = false) {
  const problems = findFreshnessProblems(path, json, freshness, nowSec, headers);
  if (!warnEnrichmentFreshness || !warningOnly) return { freshness: problems, enrichmentLag: [] };
  // Whatever a wider age budget does not clear is more than lateness.
  const lagBudget = { ...freshness, maxAgeSec: freshness.producerIntervalSec * ENRICHMENT_LAG_MULTIPLIER };
  return findFreshnessProblems(path, json, lagBudget, nowSec, headers).length > 0
    ? { freshness: problems, enrichmentLag: [] }
    : { freshness: [], enrichmentLag: problems };
}

// A finding the canary tolerates still has to reach somebody. On GitHub Actions
// that means a workflow command, which the runner lifts onto the run page and
// the checks API: a green scheduled run's log tail is a place nobody looks, so a
// warning printed only there is decoration.
export function annotated(finding, strict) {
  return process.env.GITHUB_ACTIONS === "true"
    ? `::${strict ? "error" : "warning"}::${finding}`
    : `- ${finding}`;
}

// Warning tier by default: report loudly, keep the canary green. Strict mode is
// the opt-in that turns the same findings into a failure.
export function reportFreshness(problems, strict, log = console.error) {
  if (problems.length === 0) return "fresh";
  log(`[smoke-live] data freshness ${strict ? "FAILED" : "WARNING"} (${problems.length}):`);
  for (const problem of problems) log(annotated(problem, strict));
  if (strict) {
    throw new Error(`[smoke-live] ${problems.length} stale endpoint(s) under --strict-freshness`);
  }
  return `${problems.length} freshness warning(s)`;
}

// Payload findings a validator wants an operator to see but the response
// contract permits. They must not fail the run by default — a schema-legal
// payload that reddens the canary every half hour trains the operator to ignore
// it — but --strict-freshness is that operator saying they have now watched the
// signal and want it enforced, so it covers these too.
export function reportPayloadWarnings(warnings, strict, log = console.error) {
  if (warnings.length === 0) return "payloads clean";
  log(`[smoke-live] payload ${strict ? "FAILED" : "WARNING"} (${warnings.length}):`);
  for (const warning of warnings) log(annotated(warning, strict));
  if (strict) {
    throw new Error(`[smoke-live] ${warnings.length} payload warning(s) under --strict-freshness`);
  }
  return `${warnings.length} payload warning(s)`;
}

export function reportAvailabilityWarnings(warnings, strict, log = console.error) {
  if (warnings.length === 0) return "all feeds available";
  log(`[smoke-live] enrichment availability ${strict ? "FAILED" : "WARNING"} (${warnings.length}):`);
  for (const warning of warnings) log(annotated(warning, strict));
  if (strict) {
    throw new Error(`[smoke-live] ${warnings.length} unavailable enrichment feed(s) under --strict-freshness`);
  }
  return `${warnings.length} availability warning(s)`;
}

/** Never strict: `classifyFreshness` puts only tolerated lateness here. */
function reportEnrichmentLag(problems, log) {
  log(`[smoke-live] enrichment freshness WARNING (${problems.length}):`);
  for (const problem of problems) log(annotated(problem, false));
  return `${problems.length} enrichment freshness warning(s)`;
}

/** Prints every tier before a strict failure, so the first one cannot hide what the others found. */
export function reportWarnings({ availability, payloads, freshness, enrichmentLag = [] }, strict, log = console.error) {
  const failures = [];
  const tier = (report, findings) => {
    try {
      return report(findings, strict, log);
    } catch (error) {
      failures.push(error.message.replace(/^\[smoke-live] /, ""));
      return "";
    }
  };
  const summary = [tier(reportAvailabilityWarnings, availability), tier(reportFreshness, freshness), tier(reportPayloadWarnings, payloads)];
  if (enrichmentLag.length > 0) summary.push(reportEnrichmentLag(enrichmentLag, log));
  if (failures.length > 0) throw new Error(`[smoke-live] ${failures.join("; ")}`);
  return summary.join(", ");
}

export const endpointChecks = [...PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS, ...PHAROSVILLE_SMOKE_PANEL_ENDPOINTS].map((path) => {
  const validate = endpointValidatorsByPath[path];
  if (!validate) {
    throw new Error(`Missing smoke validator for allowlisted endpoint: ${path}`);
  }
  const source = freshnessSourcesByPath[path];
  if (!source) {
    throw new Error(`Missing smoke freshness source for allowlisted endpoint: ${path}`);
  }
  const producerIntervalSec = producerIntervalsByKey[source.key];
  if (!Number.isFinite(producerIntervalSec)) {
    throw new Error(`Endpoint registry has no producer interval for key: ${source.key}`);
  }
  return {
    path,
    validate,
    freshness: { ...source, producerIntervalSec },
    warningOnly: PHAROSVILLE_SMOKE_WARNING_ENDPOINTS.includes(path),
  };
});

const PROBE_CONCURRENCY = 8;

async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: count }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  }));
  return results;
}

async function writeReceipt({ receiptPath, base, sourceSha }, status, details) {
  if (!receiptPath) return;
  const receipt = { schemaVersion: 1, tool: "smoke-live", date: new Date().toISOString(), status, origin: base.href, sha: sourceSha ?? null, ...details };
  await mkdir(dirname(receiptPath), { recursive: true });
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
}

async function smoke(options) {
  const { base, strictFreshness, warnEnrichmentFreshness } = options;
  const root = await expectOk(options, "/");
  const rootContentType = root.headers.get("content-type") ?? "";
  assert(rootContentType.includes("text/html"), `/ returned non-HTML content-type: ${rootContentType || "missing"}`);

  const endpointResults = await mapPool(endpointChecks, PROBE_CONCURRENCY, async (endpoint) => {
    try {
      const { json, response } = await expectJson(options, endpoint.path);
      return {
        availability: [],
        payload: endpoint.validate(json) ?? [],
        ...classifyFreshness(endpoint, json, Date.now() / 1000, response.headers, warnEnrichmentFreshness),
      };
    } catch (error) {
      if (!endpoint.warningOnly) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return {
        availability: [`${endpoint.path} enrichment is unavailable: ${message}`],
        payload: [],
        freshness: [],
        enrichmentLag: [],
      };
    }
  });
  const availabilityWarnings = endpointResults.flatMap((result) => result.availability);
  const freshnessProblems = endpointResults.flatMap((result) => result.freshness);
  const enrichmentLag = endpointResults.flatMap((result) => result.enrichmentLag);
  const payloadWarnings = endpointResults.flatMap((result) => result.payload);

  await mapPool(PHAROSVILLE_SMOKE_LIVE_BLOCKED_VARIANTS, PROBE_CONCURRENCY, async (blocked) => {
    await expectBlocked(options, blocked.path, blocked.statuses, blocked.init);
  });

  const summary = reportWarnings({ availability: availabilityWarnings, payloads: payloadWarnings, freshness: freshnessProblems, enrichmentLag }, strictFreshness);
  if (options.receiptPath) {
    const registry = await expectOk(options, "/asset-registry.json");
    assert((registry.headers.get("content-type") ?? "").includes("json"), "Missing asset registry identity");
    const digest = (text) => createHash("sha256").update(text).digest("hex");
    const registryText = await registry.text();
    const identity = { documentHash: digest(await root.text()), assetRegistryHash: digest(registryText) };
    await writeReceipt(options, "PASS", {
      headers: Object.fromEntries(Object.keys(SECURITY_HEADER_DEFINITIONS).map((name) => [name, root.headers.get(name)])), headerStatus: enforcesSecurityHeaders(options) ? "PASS" : "SKIP", registryRelease: JSON.parse(registryText).release ?? null,
      identity, buildHash: digest(JSON.stringify(identity)),
      endpointCount: endpointChecks.length, blockedVariants: PHAROSVILLE_SMOKE_LIVE_BLOCKED_VARIANTS.length,
      strictFreshness, availabilityWarnings, freshnessProblems, enrichmentLag, payloadWarnings });
  }
  console.log(`[smoke-live] ${base.toString()} OK (${endpointChecks.length} endpoints, ${PHAROSVILLE_SMOKE_LIVE_BLOCKED_VARIANTS.length} blocked variants, ${summary})`);
}

async function main() {
  const options = parseSmokeArgs(process.argv.slice(2), process.env);
  if (options.help) {
    console.log(USAGE);
    return;
  }
  try {
    await smoke(options);
  } catch (error) {
    await writeReceipt(options, "FAIL", { error: error.message });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
