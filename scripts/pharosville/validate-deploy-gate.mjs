#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

// Deliberately BROADER than CI. The runners have no GPU, so CI gates on the
// DOM/accessibility contract (`test:visual:dist:dom`); the full visual lane can
// only run on real hardware, which is here. See docs/pharosville/TESTING.md.
const DEPLOY_GATE_COMMANDS = [
  ["npm", ["run", "typecheck"]],
  ["npm", ["run", "lint"]],
  ["npm", ["test"]],
  ["npm", ["run", "test:guard-scripts"]],
  ["npm", ["run", "test:script-tests"]],
  ["npm", ["run", "check:committed-secrets"]],
  ["npm", ["run", "check:doc-paths-and-scripts"]],
  ["npm", ["run", "check:runtime-facts"]],
  ["npm", ["run", "check:release-contract"]],
  ["npm", ["run", "check:viewport-gate"]],
  ["npm", ["run", "check:security-headers:static"]],
  ["npm", ["run", "check:pharos-watch-sync"]],
  ["npm", ["run", "check:runtime-media"]],
  ["npm", ["run", "check:harbour-contracts"]],
  ["npm", ["run", "build"]],
  ["npm", ["run", "check:bundle-size"]],
  ["npm", ["run", "test:visual:dist"]],
  ["npm", ["run", "test:visual:dist:accessibility:firefox"]],
];

// GPU checks remain manual, on operator hardware before release, never in CI.
// The child mode also lets operators exercise just this socket against a /tmp build.
const PERF_TRIPWIRES = [
  [process.execPath, ["scripts/pharosville/validate-deploy-gate.mjs", "--perf-only"]],
];

/** Paths whose change can alter the harbour's sound: sources, audio-wired UI, smoke/perf scripts, Vite split, headers, budgets. */
const AUDIO_CHANGE_PATTERN = /^(?:src\/harbour\/audio\/|scripts\/audio\/|vite\.config\.ts|public\/_headers|scripts\/bundle-budgets\.mjs|src\/harbour\/ui\/KeyList\.tsx|src\/harbour\/ui\/Slip\.tsx|src\/harbour\/ui\/CornerMark\.tsx|scripts\/harbour\/arrival-smoke\.mjs|scripts\/harbour\/links-smoke\.mjs|scripts\/perf\/soak-scenarios\.mjs)/;
/** The fast 1-seed p4-garden audio gate: truth/ritual scenes plus music, arrival, garden, night and storm. */
export const AUDIO_GATE_SCENES = [
  "calm", "music-on", "music-alone", "unavailable", "stale-kento", "recovery-one-third", "lamp-wave",
  "storm", "storm-music", "first10s-with-music", "stroll-garden", "night-summer",
];

/** A missing real GPU is not a pass, and must never be reported as one. */
const PREVIEW_SKIP_EXIT_CODE = 78;

/**
 * The one line that says what this run actually proved.
 *
 * A skipped tripwire still exits 0 — a machine with no GPU cannot be asked to
 * measure one, and failing there would only teach operators to pass a flag that
 * turns the gate off. But "green" and "green, frame time unchecked" are
 * different outcomes, and prose above the exit is not something a human
 * skimming a scrollback or a CI step keys on. So the verdict is a single
 * greppable token on the last line, and, under GitHub Actions, a step-summary
 * row and a `::warning::` annotation.
 */
export const DEPLOY_GATE_VERDICT_PREFIX = "PHAROSVILLE_DEPLOY_GATE:";

export function formatGateVerdict(perfOutcome) {
  return perfOutcome === "skipped"
    ? `${DEPLOY_GATE_VERDICT_PREFIX} PASS_PERF_SKIPPED (every other check passed; Harbour real-GPU load/arrival/links checks were NOT measured)`
    : `${DEPLOY_GATE_VERDICT_PREFIX} PASS (Harbour cold fast4g load, arrival readiness, subject links and static byte tripwires passed)`;
}

function formatCommand(command, args) {
  return [command, ...args].join(" ");
}

/** Evaluates a short regression tripwire against the persisted branch baseline. */
export function evaluateHarbourLoad(current, baseline) {
  const select = (summary) => summary.groups?.find((group) =>
    group.label === "A" && group.config === "fast4g" && group.arm === "cold");
  const group = select(current), previous = select(baseline);
  const metric = group?.metrics?.firstFleetFrameMs, reference = previous?.metrics?.firstFleetFrameMs;
  if (current.status !== "PASS" || group?.n !== 3 || metric?.n !== 3
    || !Number.isFinite(metric?.median) || metric.median <= 0) {
    throw new Error("Harbour tripwire requires three valid cold fast4g fleet-bearing load samples.");
  }
  if (baseline.status !== "PASS" || !(previous?.n >= 3) || !(reference?.n >= 3)
    || !Number.isFinite(reference?.median) || reference.median <= 0) {
    throw new Error("Branch baseline is missing a valid cold fast4g first-fleet median.");
  }
  const limitMs = reference.median * 1.15;
  return { pass: metric.median <= limitMs, medianMs: metric.median, baselineMs: reference.median,
    limitMs, deltaPercent: 100 * (metric.median / reference.median - 1) };
}

function gitLines(cwd, args, { trim = true } = {}) {
  try {
    const lines = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split(/\r?\n/).filter((line) => line.length > 0);
    return trim ? lines.map((line) => line.trim()).filter(Boolean) : lines;
  } catch {
    return null;
  }
}

/**
 * True when the branch or working tree touches a file that can change the harbour's sound.
 * A non-git directory returns false cleanly so the audio arm skips; a committed checkout
 * whose base refs are missing fails closed to true rather than silently skipping the gate.
 */
export function hasAudioChanges(cwd = process.cwd()) {
  const status = gitLines(cwd, ["status", "--porcelain", "--untracked-files=all"], { trim: false });
  if (status === null) return false;
  const committed = [
    ["diff", "--name-only", "origin/main...HEAD"],
    ["diff", "--name-only", "main...HEAD"],
    ["diff", "--name-only", "origin/main..HEAD"],
    ["diff", "--name-only", "main..HEAD"],
  ].map((args) => gitLines(cwd, args)).find((lines) => lines !== null) ?? null;
  if (committed === null && gitLines(cwd, ["rev-parse", "--verify", "HEAD"]) !== null) {
    // Shallow clone or detached branch with no main/origin/main ref: fail closed.
    return true;
  }
  const working = status
    .map((line) => line.slice(3).trim().replace(/^.* -> /, "").replace(/^"|"$/g, ""))
    .filter(Boolean);
  return [...(committed ?? []), ...working].some((path) => AUDIO_CHANGE_PATTERN.test(path));
}

function operatorChromePath() {
  // Match shared-browser.mjs's operator Chrome, never fall back to bundled Chromium.
  return process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/opt/google/chrome/chrome";
}

const isCi = () => (process.env.CI && process.env.CI !== "false") || process.env.GITHUB_ACTIONS === "true";

async function probeRealGpu() {
  if (!existsSync(operatorChromePath())) return { available: false, reason: "Operator real-GPU Chrome is unavailable." };
  const { captureLock, connectShared } = await import("../harbour/shared-browser.mjs");
  const release = await captureLock();
  let page;
  try {
    let browser;
    try { browser = await connectShared(); }
    catch { return { available: false, reason: "Operator real-GPU browser could not start/connect." }; }
    const context = browser.contexts()[0] ?? await browser.newContext();
    page = await context.newPage();
    const gpu = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      return renderer;
    });
    return { available: !!gpu && !/swiftshader|llvmpipe|software|unknown|^none$/i.test(gpu),
      reason: gpu ? `WebGL2 renderer: ${gpu}` : "No identifiable real-GPU WebGL2 context." };
  } finally {
    try { await page?.close(); } finally { await release(); }
  }
}

function runPerfCommand(cwd, script, args) {
  console.log(`\n> ${formatCommand(process.execPath, [script, ...args])}`);
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => signal
      ? reject(new Error(`${script} terminated by ${signal}`)) : resolveRun(code));
  });
}

async function runAudioGate({ cwd, out, force = false }) {
  if (!force && !hasAudioChanges(cwd)) {
    console.log("SKIP_AUDIO_UNCHANGED: no audio-scoped diff or working-tree change; audio gate skipped.");
    return 0;
  }
  if (isCi()) {
    console.log("SKIP_AUDIO_CI: audio checks are manual before release; PR CI stays 100% pure Node.");
    return PREVIEW_SKIP_EXIT_CODE;
  }
  if (!existsSync(operatorChromePath())) {
    console.log("SKIP_AUDIO_NO_CHROME: Operator real-GPU Chrome is absent; the audio gate was NOT measured.");
    return PREVIEW_SKIP_EXIT_CODE;
  }
  await mkdir(out, { recursive: true });
  const reportPath = resolve(out, "audio-gate.json");
  const code = await runPerfCommand(cwd, "scripts/audio/mix-report.mjs", [
    "--stage", "p4-garden",
    "--hybrid",
    "--scenes", AUDIO_GATE_SCENES.join(","),
    "--out", reportPath,
  ]);
  if (code !== 0) {
    throw new Error(`Audio gate (mix-report.mjs) exited ${code}; report: ${reportPath}`);
  }
  console.log(`PASS_AUDIO: fast 1-seed audio gate passed (limiterMode === "worklet" on every scene).`);
  return 0;
}

async function runHarbourPerfTripwire({ cwd, dist, port, out, forceAudio = false }) {
  await mkdir(out, { recursive: true });
  const bytesCode = await runPerfCommand(cwd, "scripts/perf/first-frame-bytes.mjs",
    ["--dist", dist, "--json", resolve(out, "bytes.json")]);
  if (bytesCode !== 0) throw new Error(`Static byte tripwire exited ${bytesCode}`);
  if (isCi()) {
    console.log("SKIP_PERF_CI: GPU checks are manual before release; CI measures static bytes only.");
    return PREVIEW_SKIP_EXIT_CODE;
  }
  const audioCode = await runAudioGate({ cwd, out, force: forceAudio });
  const gpu = await probeRealGpu();
  if (!gpu.available) {
    console.log(`SKIP_PERF_NO_GPU: ${gpu.reason}`);
    return PREVIEW_SKIP_EXIT_CODE;
  }
  console.log(gpu.reason);
  const origin = spawn(process.execPath, ["scripts/perf/origin.mjs", "--dist", dist, "--port", String(port)],
    { cwd, stdio: ["ignore", "pipe", "inherit"] });
  const stopOrigin = () => origin.kill("SIGTERM");
  process.once("SIGINT", stopOrigin);
  process.once("SIGTERM", stopOrigin);
  try {
    await new Promise((ready, reject) => {
      const timer = setTimeout(() => reject(new Error("Performance origin startup timed out.")), 30_000);
      let log = "";
      const onData = (chunk) => {
        process.stdout.write(chunk);
        log += chunk.toString();
        if (log.includes(`Performance origin ready http://127.0.0.1:${port}/`)) {
          clearTimeout(timer); ready();
        }
      };
      origin.stdout.on("data", onData);
      origin.once("error", (error) => { clearTimeout(timer); reject(error); });
      origin.once("exit", (code, signal) => {
        clearTimeout(timer); reject(new Error(`Performance origin exited ${code ?? signal}`));
      });
    });
    const summaryPath = resolve(out, "load.json");
    const baselinePath = resolve(cwd, "scripts/perf/baselines/branch-load.json");
    const loadCode = await runPerfCommand(cwd, "scripts/perf/load.mjs", [
      "--url", `http://127.0.0.1:${port}/?t=12&view=heart&intro=0`,
      "--config", "fast4g", "--arm", "cold", "--runs", "3", "--ready-timeout", "90",
      "--baseline", baselinePath, "--out", summaryPath,
    ]);
    if (loadCode === PREVIEW_SKIP_EXIT_CODE) {
      console.log("SKIP_PERF_NO_GPU: load capture refused to measure a non-real-GPU frame.");
      return PREVIEW_SKIP_EXIT_CODE;
    }
    if (loadCode !== 0) throw new Error(`Harbour load tripwire exited ${loadCode}`);
    const [current, baseline] = await Promise.all([summaryPath, baselinePath]
      .map(async (path) => JSON.parse(await readFile(path, "utf8"))));
    const result = evaluateHarbourLoad(current, baseline);
    await writeFile(resolve(out, "tripwire.json"), JSON.stringify({
      status: result.pass ? "PASS" : "FAIL", baseline: baselinePath, ...result,
      contended: current.meta.machine.contended,
      caveat: baseline.meta?.machine?.contended
        ? "Baseline is contended reference evidence. This short regression tripwire does not establish quiet-machine release confidence."
        : "Short 3-run regression tripwire against quiet n=5 baseline; release confidence still uses full quiet multi-config runs.",
    }, null, 2) + "\n");
    console.log(`${result.pass ? "PASS_PERF" : "FAIL_PERF"}: first-fleet median ${result.medianMs.toFixed(1)} ms; `
      + `baseline ${result.baselineMs.toFixed(1)} ms +15% = ${result.limitMs.toFixed(1)} ms `
      + `(${result.deltaPercent.toFixed(1)}%); static bytes passed${current.meta.machine.contended ? " [CONTENDED]" : ""}.`);
    const arrivalCode = await runPerfCommand(cwd, "scripts/harbour/arrival-smoke.mjs", [
      "--url", `http://127.0.0.1:${port}/`, "--out", resolve(out, "arrival"),
    ]);
    if (arrivalCode !== 0 && arrivalCode !== PREVIEW_SKIP_EXIT_CODE) throw new Error(`Harbour arrival smoke exited ${arrivalCode}`);
    const linksCode = await runPerfCommand(cwd, "scripts/harbour/links-smoke.mjs", [
      "--url", `http://127.0.0.1:${port}/`, "--out", resolve(out, "links"),
    ]);
    if (linksCode !== 0 && linksCode !== PREVIEW_SKIP_EXIT_CODE) throw new Error(`Harbour links smoke exited ${linksCode}`);
    return !result.pass ? 1
      : [arrivalCode, linksCode, audioCode].includes(PREVIEW_SKIP_EXIT_CODE) ? PREVIEW_SKIP_EXIT_CODE : 0;
  } finally {
    process.removeListener("SIGINT", stopOrigin);
    process.removeListener("SIGTERM", stopOrigin);
    if (origin.exitCode === null && origin.signalCode === null) {
      const exited = new Promise((done) => origin.once("exit", done));
      origin.kill("SIGTERM");
      const timer = setTimeout(() => origin.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(timer);
    }
  }
}

/**
 * Every arm runs, and the three outcomes never collapse into two: a FAIL on any
 * arm fails the gate, and a SKIP on any arm makes the whole verdict a skip —
 * "some of it was measured" is not a claim this gate is allowed to make.
 */
function runPerfTripwires(cwd, forceAudio = false) {
  // The static arm still runs in CI; the GPU child returns 78, never a measured pass.
  let outcome = "measured";
  const trips = PERF_TRIPWIRES.map(([command, args]) => [
    command,
    forceAudio && args.includes("--perf-only") ? [...args, "--audio"] : args,
  ]);
  for (const [command, args] of trips) {
    console.log(`\n> ${formatCommand(command, args)}`);
    const result = spawnSync(command, args, { cwd, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status === PREVIEW_SKIP_EXIT_CODE) {
      console.log("\nPerf tripwire SKIPPED: no real-GPU load was measured (reason above).");
      console.log("The rest of the gate stands; Harbour load performance was NOT checked.");
      outcome = "skipped";
      continue;
    }
    if (result.status !== 0) {
      throw new Error(`${formatCommand(command, args)} exited ${result.status}`);
    }
  }
  return outcome;
}

function announceVerdict(perfOutcome) {
  const verdict = formatGateVerdict(perfOutcome);
  if (process.env.GITHUB_ACTIONS === "true" && perfOutcome === "skipped") {
    console.log("::warning title=Perf tripwire skipped::No real-GPU load was measured by this deploy gate run.");
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${verdict}\n`);
  }
  console.log(`\n${verdict}`);
}

function runDeployGate(cwd = process.cwd(), { forceAudio = false } = {}) {
  console.log("Running local deploy gate equivalent to .github/workflows/deploy-cloudflare.yml pre-deploy jobs.");
  for (const [command, args] of DEPLOY_GATE_COMMANDS) {
    console.log(`\n> ${formatCommand(command, args)}`);
    execFileSync(command, args, { cwd, stdio: "inherit" });
  }
  const perfOutcome = runPerfTripwires(cwd, forceAudio);
  announceVerdict(perfOutcome);
  return perfOutcome;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    "perf-only": { type: "boolean" }, dist: { type: "string", default: "dist" },
    port: { type: "string", default: "4180" }, out: { type: "string", default: "outputs/perf/deploy-gate" },
    audio: { type: "boolean" }, "audio-only": { type: "boolean" },
  } });
  if (values["audio-only"]) {
    try {
      const code = await runAudioGate({ cwd: process.cwd(), out: resolve(values.out), force: true });
      process.exit(code);
    } catch (error) {
      console.error(`FAIL_AUDIO: ${error.message}`);
      process.exit(1);
    }
  } else if (values["perf-only"]) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--port must be 1–65535");
    try {
      const code = await runHarbourPerfTripwire({
        cwd: process.cwd(), dist: resolve(values.dist), port, out: resolve(values.out),
        forceAudio: values.audio === true,
      });
      // Disconnect this client's CDP transport without shutting down the shared browser.
      process.exit(code);
    } catch (error) {
      console.error(`FAIL_PERF: ${error.message}`);
      process.exit(1);
    }
  } else {
    runDeployGate(process.cwd(), { forceAudio: values.audio === true });
  }
}
