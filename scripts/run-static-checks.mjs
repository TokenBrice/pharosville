#!/usr/bin/env node
/**
 * Single source of truth for PharosVille's static validation checks.
 * Spawns plain `node` children in parallel (avoiding per-check `npm` hops),
 * buffers stdout/stderr so output never interleaves, prints in deterministic
 * order, and exits non-zero if any check fails.
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SCRIPT_TEST_FILES = [
  "scripts/harbour/analyze-frame.test.mjs",
  "scripts/harbour/capture-hooks.test.mjs",
  "scripts/harbour/capture-provenance.test.mjs",
  "scripts/perf/first-frame-bytes.test.mjs",
  "scripts/smoke-live.test.mjs",
  "scripts/check-request-classifier.test.mjs",
  "scripts/check-scenario-replay.test.mjs",
];

export const DOCS_STATIC_CHECKS = [
  { name: "test:guard-scripts", args: ["scripts/check-guards.test.mjs"] },
  { name: "check:doc-paths-and-scripts", args: ["scripts/check-doc-paths-and-scripts.mjs"] },
  { name: "check:release-contract", args: ["scripts/pharosville/release-contract.mjs", "check"] },
  { name: "check:runtime-facts", args: ["scripts/pharosville/generate-runtime-facts.mjs", "--check"] },
  { name: "check:viewport-gate", args: ["scripts/check-viewport-gate.mjs"] },
  { name: "check:security-headers:static", args: ["scripts/pharosville/check-security-headers.mjs", "--static"] },
  { name: "check:pharos-watch-sync", args: ["scripts/harbour/sync-check.mjs"] },
  { name: "check:committed-secrets", args: ["scripts/check-committed-secrets.mjs"] },
];

export const STATIC_CHECKS = [
  { name: "check:committed-secrets", args: ["scripts/check-committed-secrets.mjs"] },
  ...DOCS_STATIC_CHECKS,
  { name: "test:script-tests", args: ["--test", ...SCRIPT_TEST_FILES] },
  { name: "check:runtime-media", args: ["scripts/pharosville/validate-runtime-media.mjs"] },
  { name: "check:harbour-contracts", args: ["scripts/harbour/check-civic-contract.mjs"] },
];

function runOne(check, cwd) {
  return new Promise((done) => {
    const child = spawn(process.execPath, check.args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", (error) => {
      done({
        check,
        code: 1,
        signal: null,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat([...stderr, Buffer.from(`${error.message}\n`)]),
      });
    });
    child.once("close", (code, signal) => {
      done({
        check,
        code: code ?? 1,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
    });
  });
}

export async function runStaticChecks({ cwd = process.cwd(), docs = false, checks } = {}) {
  const list = checks ?? (docs ? DOCS_STATIC_CHECKS : STATIC_CHECKS);
  const results = await Promise.all(list.map((check) => runOne(check, cwd)));
  const failures = [];
  for (const result of results) {
    const ok = result.code === 0 && !result.signal;
    const status = ok ? "PASS" : result.signal ? `FAIL (${result.signal})` : `FAIL (exit ${result.code})`;
    const header = `\n> [${status}] ${result.check.name} (node ${result.check.args.join(" ")})\n`;
    (ok ? process.stdout : process.stderr).write(header);
    if (result.stdout.length > 0) process.stdout.write(result.stdout);
    if (result.stderr.length > 0) process.stderr.write(result.stderr);
    if (!ok) {
      failures.push(result);
      if (result.stderr.includes("ERR_MODULE_NOT_FOUND")) {
        process.stderr.write("Hint: a dependency is missing; run npm ci.\n");
      }
    }
  }
  if (failures.length > 0) {
    const names = failures.map((failure) => failure.check.name).join(", ");
    throw new Error(`Static checks failed (${failures.length}/${results.length}): ${names}`);
  }
  console.log(`\nAll ${results.length} static checks passed.`);
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const docs = process.argv.includes("--docs");
  runStaticChecks({ docs }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
