import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FRESHNESS_INTERVAL_MULTIPLIER,
  endpointChecks,
  findFreshnessProblems,
  parseProducerIntervalsByKey,
  reportAvailabilityWarnings,
  reportFreshness,
  reportPayloadWarnings,
} from "./smoke-live.mjs";

const now = Date.UTC(2026, 10, 9, 12) / 1000;
const depeg = endpointChecks.find(({ path }) => path.startsWith("/api/depeg-events"));
const reserves = endpointChecks.find(({ path }) => path.startsWith("/api/stablecoin-reserves"));
const liquidity = endpointChecks.find(({ path }) => path === "/api/dex-liquidity");
assert.ok(depeg && reserves && liquidity);
assert.equal(depeg.freshness.producerIntervalSec, 900);
assert.equal(reserves.freshness.producerIntervalSec, 14_400);
assert.equal(liquidity.freshness.producerIntervalSec, 1800);

test("depeg events: shape and freshness", () => {
  const events = { events: [{ startedAt: now - 3600, endedAt: null, peakDeviationBps: -120, direction: "below", source: "live" }], total: 1 };
  assert.doesNotThrow(() => depeg.validate(events));
  assert.doesNotThrow(() => depeg.validate({ events: [], total: 0 }));
  assert.throws(() => depeg.validate({ events: [{}], total: 1 }));
  assert.deepEqual(findFreshnessProblems(depeg.path, events, depeg.freshness, now, new Headers({ "x-data-age": "60" })), []);
  assert.equal(findFreshnessProblems(depeg.path, events, depeg.freshness, now, new Headers({ age: "60" })).length, 1);
  assert.ok(findFreshnessProblems(depeg.path, events, depeg.freshness, now, new Headers({ "x-data-age": "60", warning: '110 - "Response is stale"' })).some((p) => p.includes("Warning 110")));
});

test("stablecoin reserves: shape and freshness", () => {
  const backing = { stablecoinId: "usdc-circle", mode: "live", estimated: false, liveAt: now - 60,
    reserves: [{ name: "Cash", pct: 100, risk: "low" }], provenance: { freshnessMode: "verified" } };
  assert.doesNotThrow(() => reserves.validate(backing));
  assert.deepEqual(findFreshnessProblems(reserves.path, backing, reserves.freshness, now), []);
  assert.ok(findFreshnessProblems(reserves.path, { ...backing, liveAt: now - 28_801 }, reserves.freshness, now).some((p) => p.includes("28800s budget")));
  assert.ok(findFreshnessProblems(reserves.path, { ...backing, sync: { stale: true } }, reserves.freshness, now).some((p) => p.includes("stale reserve sync")));
  assert.ok(findFreshnessProblems(reserves.path, { ...backing, mode: "curated-fallback", estimated: true }, reserves.freshness, now).some((p) => p.includes("unverified")));
  assert.throws(() => reserves.validate({ ...backing, displayUrl: "http://example.com" }));
  assert.throws(() => reserves.validate({ ...backing, stablecoinId: "another-coin" }));
});

test("DEX liquidity: shape, freshness and size budget", () => {
  const row = { totalTvlUsd: 0, effectiveTvlUsd: 0, liquidityScore: null, coverageClass: "unobserved", coverageConfidence: 0,
    liquidityEvidenceClass: "unobserved", hasMeasuredLiquidityEvidence: false, updatedAt: now - 60, methodologyVersion: "v3" };
  assert.deepEqual(liquidity.validate({ "usdc-circle": row }), []);
  assert.deepEqual(findFreshnessProblems(liquidity.path, { "usdc-circle": row }, liquidity.freshness, now), []);
  assert.throws(() => liquidity.validate({ "usdc-circle": { ...row, totalTvlUsd: null } }));
  assert.throws(() => liquidity.validate({ "usdc-circle": { ...row, liquidityEvidenceClass: "healthy" } }));
  assert.throws(() => liquidity.validate({ "usdc-circle": { ...row, methodologyVersion: Array.from({ length: 40_000 }, (_, i) => i.toString(36)).join(",") } }), /30 KB gzip budget/);
  assert.equal(liquidity.validate({}).length, 1);
});

test("publication age and _meta against the freshness budget", () => {
  const freshnessSource = {
    producerIntervalSec: 900,
    readUpdatedAt: (json) => json.updatedAt,
  };
  const freshNow = 1_785_060_000;

  assert.deepEqual(
    findFreshnessProblems("/api/chains", { updatedAt: freshNow - 600 }, freshnessSource, freshNow),
    [],
  );
  assert.deepEqual(
    findFreshnessProblems("/api/chains", { updatedAt: freshNow - 2700 }, freshnessSource, freshNow),
    [],
    "exactly the budget still passes",
  );

  const stalePayload = findFreshnessProblems(
    "/api/chains",
    { updatedAt: freshNow - 86_400 },
    freshnessSource,
    freshNow,
  );
  assert.equal(stalePayload.length, 1);
  assert.equal(stalePayload[0].includes("over the 2700s budget"), true);

  assert.equal(
    findFreshnessProblems("/api/chains", {}, freshnessSource, freshNow)[0].includes("no publication timestamp"),
    true,
  );

  const staleMeta = findFreshnessProblems(
    "/api/stablecoins",
    { updatedAt: freshNow - 60, _meta: { status: "stale", ageSeconds: 90_000 } },
    freshnessSource,
    freshNow,
  );
  assert.equal(staleMeta.length, 2);
  assert.equal(staleMeta.some((problem) => problem.includes('_meta.status "stale"')), true);
  assert.equal(staleMeta.some((problem) => problem.includes("_meta.ageSeconds 90000")), true);

  assert.deepEqual(
    findFreshnessProblems(
      "/api/stablecoins",
      { updatedAt: freshNow - 60, _meta: { status: "degraded", ageSeconds: 60 } },
      freshnessSource,
      freshNow,
    ),
    [],
    "degraded within budget is not a canary finding",
  );

  assert.equal(FRESHNESS_INTERVAL_MULTIPLIER, 3);
});

test("producer intervals are parsed from the endpoint registry", () => {
  assert.deepEqual(
    parseProducerIntervalsByKey(
      [
        "export const REGISTRY = {",
        '  alpha: { key: "alpha", queryKey: ["alpha"], producerIntervalSec: CRON_INTERVALS["sync-alpha"] },',
        '  beta: { key: "beta", queryKey: ["beta"], producerIntervalSec: CRON_INTERVALS["sync-beta"] },',
        "};",
      ].join("\n"),
      { "sync-alpha": 900, "sync-beta": 1800 },
    ),
    { alpha: 900, beta: 1800 },
  );

  assert.throws(
    () => parseProducerIntervalsByKey(
      '  alpha: { producerIntervalSec: CRON_INTERVALS["sync-alpha"] },',
      {},
    ),
    /unknown cron job: sync-alpha/,
  );
  assert.throws(
    () => parseProducerIntervalsByKey("export const REGISTRY = {};", {}),
    /Could not parse producer intervals/,
  );
});

const withGithubActions = (value, run) => {
  const previous = process.env.GITHUB_ACTIONS;
  if (value === undefined) delete process.env.GITHUB_ACTIONS;
  else process.env.GITHUB_ACTIONS = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = previous;
  }
};

test("freshness report: warning, strict and annotated tiers", () => {
  const freshnessLog = [];
  assert.equal(reportFreshness([], false, (line) => freshnessLog.push(line)), "fresh");
  assert.deepEqual(freshnessLog, [], "a clean run stays quiet");

  withGithubActions(undefined, () => {
    assert.equal(
      reportFreshness(["/api/chains is stale"], false, (line) => freshnessLog.push(line)),
      "1 freshness warning(s)",
      "warning tier reports without failing",
    );
    assert.equal(freshnessLog.some((line) => line.includes("WARNING (1)")), true);
    assert.equal(freshnessLog.includes("- /api/chains is stale"), true);

    assert.throws(
      () => reportFreshness(["/api/chains is stale"], true, (line) => freshnessLog.push(line)),
      /1 stale endpoint\(s\) under --strict-freshness/,
      "strict tier fails the canary",
    );
    assert.equal(freshnessLog.some((line) => line.includes("FAILED (1)")), true);
  });

  withGithubActions("true", () => {
    const annotatedLog = [];
    reportFreshness(["/api/chains is stale"], false, (line) => annotatedLog.push(line));
    assert.equal(annotatedLog.includes("::warning::/api/chains is stale"), true);
    assert.throws(
      () => reportFreshness(["/api/chains is stale"], true, (line) => annotatedLog.push(line)),
      /1 stale endpoint\(s\) under --strict-freshness/,
    );
    assert.equal(annotatedLog.includes("::error::/api/chains is stale"), true);
  });
});

test("mint/burn flows: shape and payload warnings", () => {
  const mintBurnCheck = endpointChecks.find((check) => check.path === "/api/mint-burn-flows");
  assert.ok(mintBurnCheck, "the smoke allowlist must still cover /api/mint-burn-flows");
  assert.deepEqual(
    mintBurnCheck.validate({
      hourly: [{ hourTs: 1_785_060_000, netFlowUsd: null, mintVolumeUsd: 4, burnVolumeUsd: 0 }],
      coins: [{ stablecoinId: "usdc-circle", mintVolume24hUsd: 4, burnVolume24hUsd: 0, netFlow24hUsd: null, netFlow7dUsd: 4, coverage: { status: "partial-history" } }],
      scope: { chainIds: ["1"] },
    }),
    [],
  );

  const mintBurnWarnings = mintBurnCheck.validate({ hourly: [], coins: [] });
  assert.equal(mintBurnWarnings.length, 2);
  assert.equal(mintBurnWarnings.some((warning) => warning.includes("no coins")), true);
  assert.equal(mintBurnWarnings.some((warning) => warning.includes("scope.chainIds")), true);

  assert.throws(() => mintBurnCheck.validate({ coins: [] }), /hourly must be an array/);
  assert.throws(() => mintBurnCheck.validate({ hourly: [] }), /coins must be an array/);

  const payloadWarningLog = [];
  assert.equal(reportPayloadWarnings([], false, (line) => payloadWarningLog.push(line)), "payloads clean");
  assert.deepEqual(payloadWarningLog, [], "a clean run stays quiet");
  assert.equal(
    reportPayloadWarnings(mintBurnWarnings, false, (line) => payloadWarningLog.push(line)),
    "2 payload warning(s)",
    "contract-legal findings report without failing",
  );
  assert.equal(payloadWarningLog.some((line) => line.includes("payload WARNING (2)")), true);

  assert.throws(
    () => reportPayloadWarnings(mintBurnWarnings, true, (line) => payloadWarningLog.push(line)),
    /2 payload warning\(s\) under --strict-freshness/,
    "the strict flag enforces payload findings too",
  );
  assert.equal(payloadWarningLog.some((line) => line.includes("payload FAILED (2)")), true);
});

test("enrichment feeds warn, essential feeds fail", () => {
  const safetyGradesCheck = endpointChecks.find((check) => check.path === "/api/safety-grades");
  assert.equal(safetyGradesCheck?.warningOnly, true, "safety grades stay probed as warning-tier enrichment");
  assert.equal(
    endpointChecks.find((check) => check.path === "/api/chains")?.warningOnly,
    false,
    "essential feeds remain hard failures",
  );
  const availabilityWarningLog = [];
  assert.equal(
    reportAvailabilityWarnings(["/api/safety-grades is unavailable"], false, (line) => availabilityWarningLog.push(line)),
    "1 availability warning(s)",
  );
  assert.equal(availabilityWarningLog.some((line) => line.includes("enrichment availability WARNING (1)")), true);
  assert.throws(
    () => reportAvailabilityWarnings(["/api/safety-grades is unavailable"], true, (line) => availabilityWarningLog.push(line)),
    /1 unavailable enrichment feed\(s\) under --strict-freshness/,
  );
});
