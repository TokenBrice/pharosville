import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  FRESHNESS_INTERVAL_MULTIPLIER,
  assertSecurityHeaders,
  endpointChecks,
  findFreshnessProblems,
  parseProducerIntervalsByKey,
  parseSmokeArgs,
  reportAvailabilityWarnings,
  reportFreshness,
  reportPayloadWarnings,
  reportWarnings,
} from "./smoke-live.mjs";
import { REQUIRED_PERMISSIONS_POLICY_FEATURES, SELF_ONLY_PERMISSIONS_POLICY_FEATURES } from "./pharosville/check-security-headers.mjs";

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
  const sync = { stale: false, lastSuccessAt: now - 60 };
  for (const [change, expected] of [
    [{ liveAt: undefined, sync }, []],
    [{ liveAt: null, sync: { ...sync, lastSuccessAt: now - 28_801 } }, [`${reserves.path} was published 28801s ago, over the 28800s budget (explicit 28800s override)`]],
    [{ sync: { stale: false } }, []],
    [{ liveAt: undefined }, [`${reserves.path} exposes no publication timestamp to age-check`]],
  ]) assert.deepEqual(findFreshnessProblems(reserves.path, { ...backing, ...change }, reserves.freshness, now, new Headers({ "x-data-age": "1" })), expected);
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

test("CDN residence, reported ages and clock skew", () => {
  const source = { producerIntervalSec: 900, readUpdatedAt: (json) => json.updatedAt };
  const problems = (json, headers) => findFreshnessProblems("/api/chains", json, source, now, new Headers(headers));
  const reason = "over the 2700s budget (3x the 900s producer interval)";
  for (const [label, json, headers, expected] of [
    ["a publication time already spans the CDN's share", { updatedAt: now - 2000 }, { age: "800" }, []],
    ["a reported age does not", { updatedAt: now - 60, _meta: { status: "fresh", ageSeconds: 2690 } }, { age: "30" },
      [`/api/chains reports _meta.ageSeconds 2690, 2720s with its CDN Age, ${reason}`]],
    ["the older reported age counts", { _meta: { status: "fresh", ageSeconds: 10 } }, { "x-data-age": "2600", age: "200" },
      [`/api/chains reports X-Data-Age 2600, 2800s with its CDN Age, ${reason}`]],
    ["the older measure counts", { updatedAt: now - 2800 }, { "x-data-age": "5" }, [`/api/chains was published 2800s ago, ${reason}`]],
    ["small skew", { updatedAt: now + 1 }, {}, []],
    ["skew at the limit", { updatedAt: now + 30 }, {}, []],
    ["a future publication", { updatedAt: now + 31 }, {}, ["/api/chains exposes an invalid publication timestamp"]],
    ["a negative publication", { updatedAt: -1 }, { "x-data-age": "5" }, ["/api/chains exposes an invalid publication timestamp", `/api/chains was published ${now + 1}s ago, ${reason}`]],
    ["Age alone dates nothing", {}, { age: "5" }, ["/api/chains exposes no publication timestamp to age-check"]],
    ["quoted 110", { updatedAt: now }, { warning: '299 - "code, 110 rows"' }, []],
    ["metadata 110", { updatedAt: now, _meta: { status: "fresh", ageSeconds: 0, warning: '110 - "Response is stale"' } }, {}, ["/api/chains is a stale last-good response (Warning 110)"]],
  ]) assert.deepEqual(problems(json, headers), expected, label);
});

test("command line", async () => {
  const parsed = parseSmokeArgs(["--url", "https://example.com/x?y#z", "--timeout-ms", "5", "--strict-freshness", "--sha", "abc"], {});
  assert.deepEqual([parsed.base.href, parsed.timeoutMs, parsed.strictFreshness, parsed.sourceSha, parsed.receiptPath, parsed.help],
    ["https://example.com/", 5, true, "abc", undefined, false]);
  const fromEnv = parseSmokeArgs([], { SMOKE_UI_URL: "http://127.0.0.1:1", SMOKE_TIMEOUT_MS: "7", SMOKE_STRICT_FRESHNESS: "1" });
  assert.deepEqual([fromEnv.base.href, fromEnv.timeoutMs, fromEnv.strictFreshness], ["http://127.0.0.1:1/", 7, true]);
  const defaults = parseSmokeArgs([]);
  assert.deepEqual([defaults.base.href, defaults.timeoutMs, defaults.strictFreshness], ["https://pharosville.pharos.watch/", 10_000, false]);
  for (const argv of [["--strict-freshnes"], ["--url"], ["--url", "--strict-freshness"], ["extra"], ["--timeout-ms", "0"], ["--timeout-ms", "soon"], ["--url", "nope"]]) {
    assert.throws(() => parseSmokeArgs(argv, {}), undefined, argv.join(" "));
  }

  // Neither help nor a typo reaches the network.
  let requests = 0;
  const server = createServer((_request, response) => { requests += 1; response.end(); });
  await once(server.listen(0, "127.0.0.1"), "listening");
  try {
    const run = async (...argv) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL("./smoke-live.mjs", import.meta.url)), ...argv], {
        env: { ...process.env, SMOKE_UI_URL: `http://127.0.0.1:${server.address().port}` }, stdio: ["ignore", "pipe", "pipe"],
      });
      const output = { stdout: "", stderr: "" };
      for (const stream of ["stdout", "stderr"]) child[stream].on("data", (chunk) => { output[stream] += chunk; });
      const [code] = await once(child, "close");
      return { code, ...output };
    };
    const [help, typo] = await Promise.all([run("--help"), run("--strict-freshnes")]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /--strict-freshness/);
    assert.equal(help.stderr, "");
    assert.equal(typo.code, 1);
    assert.match(typo.stderr, /--strict-freshnes'/);
    assert.equal(requests, 0);
  } finally {
    server.close();
  }
});

test("strict mode prints every tier before failing", () => {
  const findings = { availability: ["no grades"], payloads: ["no coins"], freshness: ["old chains"] };
  withGithubActions(undefined, () => {
    const log = [];
    assert.throws(() => reportWarnings(findings, true, (line) => log.push(line)), (error) => (
      error.message === "[smoke-live] 1 unavailable enrichment feed(s) under --strict-freshness; 1 stale endpoint(s) under --strict-freshness; 1 payload warning(s) under --strict-freshness"
    ));
    for (const finding of ["- no grades", "- no coins", "- old chains"]) assert.ok(log.includes(finding), finding);
    assert.equal(reportWarnings(findings, false, () => {}), "1 availability warning(s), 1 freshness warning(s), 1 payload warning(s)");
  });
});

test("live security headers follow the shared policy", () => {
  const document = {
    "strict-transport-security": "max-age=31536000; includeSubDomains; preload",
    "content-security-policy": "default-src 'self'; base-uri 'self'; object-src 'none'; img-src 'self' data: blob:; style-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'",
    "cross-origin-opener-policy": "same-origin", "cross-origin-resource-policy": "same-origin",
    "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "strict-origin-when-cross-origin",
    "permissions-policy": REQUIRED_PERMISSIONS_POLICY_FEATURES.map((name) => `${name}=${SELF_ONLY_PERMISSIONS_POLICY_FEATURES.includes(name) ? "(self)" : "()"}`).join(", "),
  };
  assert.doesNotThrow(() => assertSecurityHeaders(new Headers(document), "/"));
  assert.throws(() => assertSecurityHeaders(new Headers(document), "/api/chains"), /\/api\/chains has invalid content-security-policy .*blob:/);
  assert.throws(() => assertSecurityHeaders(new Headers({ ...document, "strict-transport-security": "max-age=0" }), "/"), /invalid strict-transport-security/);
  const { "x-frame-options": _omitted, ...missing } = document;
  assert.throws(() => assertSecurityHeaders(new Headers(missing), "/"), /missing security header: x-frame-options/);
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
