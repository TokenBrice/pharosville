import { provenance as baseProvenance } from "./v180-fixtures.mjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import sharp from "sharp";
import { compareCaptures } from "../../scripts/perf/compare.mjs";
import { runInNewContext } from "node:vm";
import { SOAK_METRICS, summarizeSoak } from "../../scripts/perf/soak-summary.mjs";
import { summarizeLoadOutcome } from "../../scripts/perf/load.mjs";
import { evaluateSteady } from "../../scripts/perf/steady-gate.mjs";
import { evaluateArrival, observeArrival } from "../../scripts/harbour/arrival-smoke.mjs";
import { buildBundle, overlayHashInputs } from "../helpers/overlay-bundle";
import { loadOriginEnv } from "../../scripts/perf/origin.mjs";
import { probeShader, runFrame } from "../../scripts/perf/frame.mjs";
import { runSoak, trackResources } from "../../scripts/perf/soak-scenarios.mjs";
import { GPU_TRIPWIRE_STEPS, runGpuTripwireSteps } from "../../scripts/pharosville/validate-deploy-gate.mjs";
import { isBrowserNotice } from "../../scripts/harbour/console-notices.mjs";

const provenance = () => {
  const base = baseProvenance();
  return {
    ...base,
    device: { ...base.device, input: "pointer", reducedMotion: false },
    effectiveState: { hour: 12, quality: "low", weather: { band: "CALM" }, season: { season: "summer" } },
  };
};

it.each([
  [["FAIL", "SKIP"], "FAIL", 1],
  [["FAIL", "PASS"], "FAIL", 1],
  [["SKIP"], "SKIP", 78],
  [[], "SKIP", 78],
  [["PASS", "PASS"], "PASS", 0],
])("summarizes load samples %j with hard failures first", (statuses, status, exitCode) => {
  expect(summarizeLoadOutcome(statuses.map((status) => ({ status })))).toEqual({ status, exitCode });
});

it("hashes every project module and watched projection input from the overlay build", async () => {
  const inputs = new Set();
  await buildBundle([{
    name: "collect-overlay-inputs",
    buildEnd() {
      for (const id of [...this.getModuleIds(), ...this.getWatchFiles()]) {
        const file = id.split("?")[0];
        if (!isAbsolute(file)) continue;
        const path = relative(process.cwd(), file);
        if (path.startsWith(".." + sep) || path.split(sep).includes("node_modules")) continue;
        inputs.add(resolve(file));
      }
    },
  }]);
  expect(inputs).toContain(resolve("tests/harness/entry.tsx"));
  expect(inputs).toContain(resolve("shared/data/dead-stablecoins.json"));
  const hashed = new Set(overlayHashInputs());
  expect([...inputs].filter((file) => !hashed.has(file))).toEqual([]);
});

it("keeps the performance origin's configured API values under blank shell exports", async () => {
  const root = await mkdtemp(join(tmpdir(), "pv-origin-env-"));
  try {
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    await writeFile(join(root, ".env.local"), "PHAROS_API_BASE=https://configured.invalid\nPHAROS_API_KEY=synthetic\n");
    vi.stubEnv("PHAROS_API_BASE", "");
    vi.stubEnv("PHAROS_API_KEY", "");
    expect(await loadOriginEnv(root)).toEqual({ PHAROS_API_BASE: "https://configured.invalid", PHAROS_API_KEY: "synthetic" });
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

const soakSamples = () => ["mounted", "disposed"].flatMap((phase) => Array.from({ length: 12 }, (_, cycle) => ({ cycle, phase, ms: cycle * 180_000,
  ...Object.fromEntries(SOAK_METRICS.map((key) => [key, key === "heapBytes" ? 10_000_000 : 10])) })));

describe("soak assertions", () => {
  it("passes a measured post-warmup plateau", () => expect(summarizeSoak(soakSamples())).toMatchObject({ verdict: "plateau", status: "PASS", exitCode: 0 }));
  it.each(SOAK_METRICS)("fails persistent %s growth", (key) => {
    const samples = soakSamples();
    for (const s of samples) s[key] += s.cycle * (key === "heapBytes" ? 2_000_000 : 3);
    expect(summarizeSoak(samples)).toMatchObject({ verdict: "growth", status: "FAIL", exitCode: 1 });
  });
  it.each(SOAK_METRICS)("does not call missing %s a plateau", (key) => {
    const samples = soakSamples(); samples.at(-1)[key] = null;
    expect(summarizeSoak(samples)).toMatchObject({ verdict: "UNVERIFIED", exitCode: 78 });
  });
  it("requires all phases and four post-warmup measurements", () => {
    expect(summarizeSoak([]).exitCode).toBe(78);
    expect(summarizeSoak(soakSamples().filter((s) => s.phase === "mounted")).exitCode).toBe(78);
    expect(summarizeSoak(soakSamples(), { warmup: 9 }).exitCode).toBe(78);
    expect(summarizeSoak(soakSamples(), { phases: ["mounted"] }).exitCode).toBe(0);
  });
  it("rejects gaps, disjoint phase ranges, duplicates and missing final cycles", () => {
    expect(summarizeSoak(soakSamples().filter((s) => s.cycle !== 6)).exitCode).toBe(78);
    expect(summarizeSoak(soakSamples().map((s) => s.phase === "mounted" ? s : { ...s, cycle: s.cycle + 12 })).exitCode).toBe(78);
    expect(summarizeSoak([...soakSamples(), soakSamples().at(-1)]).exitCode).toBe(78);
    expect(summarizeSoak(soakSamples().slice(0, -1)).exitCode).toBe(78);
    expect(summarizeSoak(soakSamples(), { cycles: 13 }).exitCode).toBe(78);
  });
  it("fails unexpected console output even during fault injection", () => {
    const consoleErrors = ["[warning] [harbour] simulation preparation unavailable Error: Soak injected worker crash\n    at worker.onerror",
      "[warning] WebGL: CONTEXT_LOST_WEBGL: loseContext: context lost"];
    expect(summarizeSoak(soakSamples(), { consoleErrors }).exitCode).toBe(1);
    expect(summarizeSoak(soakSamples(), { consoleErrors, faults: true }).exitCode).toBe(0);
    consoleErrors.push("[warning] [harbour] simulation preparation unavailable Error: real failure");
    expect(summarizeSoak(soakSamples(), { consoleErrors, faults: true })).toMatchObject({ exitCode: 1, failures: [{ message: consoleErrors[2] }] });
  });
  it("restores visibility on pause timeout and preserves the original failure", async () => {
    const document = { hidden: false, dispatchEvent() {}, querySelector: () => ({ click() {} }), getElementById: () => ({ textContent: "The Keeper’s Log" }) };
    const window = { __harbour: { running: true, ready: new Set(), systems: [], ctx: { services: new Map([["readiness", { prepared: true }]]) } },
      __harbourStats: { renderedRevision: 1 }, __cdp: async () => {}, dispatchEvent() {} };
    const result = await runInNewContext(`(${runSoak.toString()})(options)`, {
      window, document, Event, KeyboardEvent: Event, performance, setTimeout,
      options: { cycles: 1, mode: "mounted", warmup: 0, readyTimeoutMs: -1, interval: 1 },
    });
    expect(document.hidden).toBe(false);
    expect(document).not.toHaveProperty("visibilityState");
    expect(result.failures).toEqual([{ cycle: 0, message: "Soak timed out: engine pauses when hidden" }]);
  });
  it("keeps mounted and disposed samples on final remount timeout", async () => {
    const engine = { ready: new Set(), systems: [], ctx: { renderer: { info: { memory: {} } },
      services: new Map([["readiness", { prepared: true, revision: 1 }], ["simulation-status", { phase: "ready" }]]) } };
    const window = { __harbour: engine, __harbourStats: { renderedRevision: 1 }, __soakResources: () => ({}),
      __cdp: async (_, params) => {
        if (params.width === 400) { engine.disposed = true; window.__harbour = null; }
        return { metrics: [] };
      } };
    const result = await runInNewContext(`(${runSoak.toString()})(options)`, {
      window, performance, setTimeout, options: { cycles: 1, mode: "remount", readyTimeoutMs: -1, width: 800, refreshes: 0, settle: 0 },
    });
    expect(result.samples.map((s) => s.phase)).toEqual(["mounted", "disposed"]);
    expect(result.failures).toEqual([{ cycle: 1, message: "Soak timed out: final remount" }]);
  });
  it("ignores warmup spikes and gives growth/faults priority over gaps", () => {
    const samples = soakSamples(); samples[0].heapBytes = 1e9;
    expect(summarizeSoak(samples).exitCode).toBe(0);
    samples.at(-1).heapBytes = null;
    samples.at(-1).listeners = 1000;
    expect(summarizeSoak(samples).exitCode).toBe(1);
    expect(summarizeSoak([], { failures: ["unrecovered context"] }).exitCode).toBe(1);
  });
  it("serialized instrumentation tracks terminated workers, closed audio and unsupported audio distinctly", () => {
    class WorkerDouble { terminate() {} dispatchEvent() {} }
    class AudioDouble { state = "running"; }
    const window = { Worker: WorkerDouble, AudioContext: AudioDouble };
    runInNewContext(`(${trackResources.toString()})()`, { window, localStorage: { setItem() {} }, WeakRef });
    const w = new window.Worker(), audio = new window.AudioContext();
    expect(window.__soakResources()).toMatchObject({ trackedWorkers: 1, audioContexts: 1 });
    w.terminate(); audio.state = "closed";
    expect(window.__soakResources()).toMatchObject({ trackedWorkers: 0, audioContexts: 0 });
    const unsupported = { Worker: WorkerDouble };
    runInNewContext(`(${trackResources.toString()})()`, { window: unsupported, localStorage: { setItem() {} }, WeakRef });
    expect(unsupported.__soakResources().audioContexts).toBeNull();
  });
});

function arrival() {
  return { gpu: provenance().gpu, consoleErrors: [], evalResult: { simulation: { phase: "ready", unavailable: false }, lifecycle: "READY",
    readiness: { revision: 2, boats: 10, prepared: true }, frame: { revision: 2, drawn: 10 }, rendered: { revision: 2, boats: 10, drawn: 10 },
    firstFleetMs: 1200, live: true, poster: false } };
}

describe("arrival smoke", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("passes only a completed coherent real-GPU arrival", () => expect(evaluateArrival(arrival()).exitCode).toBe(0));
  it("skips software/unknown GPU", () => {
    for (const gpu of ["SwiftShader", "unknown", null]) expect(evaluateArrival({ ...arrival(), gpu }).exitCode).toBe(78);
  });
  it("rejects unavailable simulation, missing drawn proof, stale revision, poster and warnings", () => {
    for (const patch of [{ simulation: { phase: "recovering" } }, { frame: { revision: 2, boats: 10 } }, { rendered: { revision: 1, drawn: 10 } },
      { readiness: { revision: 2, boats: 0, prepared: true } }, { lifecycle: "BOOTING" }, { poster: true }, { firstFleetMs: null }]) {
      const report = arrival(); Object.assign(report.evalResult, patch);
      expect(evaluateArrival(report).exitCode).toBe(1);
    }
    expect(evaluateArrival({ ...arrival(), consoleErrors: ["[warning] incomplete fleet"] }).exitCode).toBe(1);
    expect(evaluateArrival({ ...arrival(), consoleErrors: undefined }).exitCode).toBe(1);
  });
  it("serialized observer subscribes to real lifecycle/render APIs and removes subscriptions", async () => {
    const r = arrival().evalResult;
    let rendered = null;
    const stop = vi.fn(), unrender = vi.fn();
    const engine = { ctx: { services: new Map([["readiness", r.readiness], ["fleet-frame", r.frame], ["simulation-status", r.simulation]]) },
      onLifecycle: (cb) => { cb({ state: "READY" }); return stop; },
      onRendered: (cb) => { rendered = cb; return unrender; } };
    const result = await runInNewContext(`(${observeArrival.toString()})(100)`, {
      window: { __harbour: engine }, document: { documentElement: { hasAttribute: () => true }, getElementById: () => null },
      performance: { now: () => 1, getEntriesByName: () => [{ startTime: 1200 }] },
      requestAnimationFrame: (cb) => { rendered?.(r.rendered); cb(); }, setTimeout,
    });
    expect(result).toEqual(r);
    expect(stop).toHaveBeenCalledOnce(); expect(unrender).toHaveBeenCalledOnce();
  });
  it("local GPU release arm runs load, arrival and links, and keeps the worst outcome", async () => {
    expect(GPU_TRIPWIRE_STEPS.map((step) => step.script)).toEqual([
      "scripts/perf/load.mjs", "scripts/harbour/arrival-smoke.mjs", "scripts/harbour/links-smoke.mjs",
    ]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const context = { cwd: "/repo", out: "/out", origin: "http://127.0.0.1:4180/", baselinePath: "/baseline.json" };
    const arm = async ({ codes = {}, judged = 0, priorCode = 0 } = {}) => {
      const ran = [];
      const code = await runGpuTripwireSteps(context, {
        priorCode,
        judge: async () => judged,
        run: async (_cwd, script, args) => {
          expect(args[args.indexOf("--url") + 1].startsWith(context.origin)).toBe(true);
          const { name } = GPU_TRIPWIRE_STEPS.find((step) => step.script === script);
          ran.push(name);
          return codes[name] ?? 0;
        },
      });
      return [code, ran.join(" ")];
    };
    const all = "load arrival links";
    try {
      expect(await arm()).toEqual([0, all]);
      expect(await arm({ judged: 1 })).toEqual([1, all]);
      expect(await arm({ codes: { links: 78 } })).toEqual([78, all]);
      expect(await arm({ priorCode: 78 })).toEqual([78, all]);
      expect(await arm({ judged: 1, priorCode: 78, codes: { arrival: 78 } })).toEqual([1, all]);
      expect(await arm({ codes: { load: 78 }, judged: 1 })).toEqual([78, "load"]);
      for (const name of ["load", "arrival", "links"]) {
        await expect(arm({ codes: { [name]: 1 } })).rejects.toThrow(`Harbour ${name} tripwire exited 1`);
      }
    } finally { log.mockRestore(); }
  });
});

function steady() {
  const run = (hour, band) => ({ provenance: { ...provenance(), effectiveState: { ...provenance().effectiveState, hour, weather: { band } } },
    consoleErrors: [], timing: { elapsedMs: 30_000, endMs: 40_000, deltas: Array(1875).fill(16), states: ["low|1"] },
    setup: { quality: "low", effectiveDpr: 1 }, stats: { quality: "low", dpr: 1 }, steadyProgramsCreated: 0, pendingQueries: 0, disjointPolls: 0, disjointSamples: 0,
    rawGpuSamples: Array.from({ length: 100 }, () => ({ ms: 8 })), gpuTotal: { p95Ms: 8 },
    cpuProfile: { samples: Array.from({ length: 100 }, () => ({ cpuMs: 4, tier: "low", dpr: 1 })) },
    firstFleetMs: 1000, longTasks: { available: true, dropped: 0, entries: [] } });
  return { status: "PASS", meta: { machine: "quiet", contended: false, prof: "gpu", cpuThrottle: 4, warmupMs: 3500 },
    scenarios: [["day", 12, "CALM"], ["night", 22, "CALM"], ["storm", 12, "DANGER"]].map(([id, hour, requestedWeather]) => ({ id, hour, requestedWeather, runs: Array.from({ length: 3 }, () => run(hour, requestedWeather)) })) };
}

describe("frame CLI", () => {
  it("rejects unpinned assertions before starting the matrix", async () => {
    const capture = vi.fn();
    await expect(runFrame(["--assert"], capture)).rejects.toThrow(/--assert requires --snapshot/);
    expect(capture).not.toHaveBeenCalled();
  });

  it.each([
    ["console failure then skip", true, 78, 1],
    ["skip alone", false, 78, 78],
    ["hard capture error", false, 2, 1],
  ])("returns the written verdict for %s", async (_, consoleFailure, captureCode, exitCode) => {
    const out = await mkdtemp(join(tmpdir(), "pv-frame-"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const capture = vi.fn();
      if (consoleFailure) capture.mockResolvedValueOnce({
        timing: { elapsedMs: 30_000 }, gpuSampleDistribution: { samples: 0 },
        stats: { programs: 1 }, evalResult: { programs: 1 }, consoleErrors: ["first run failed"],
      });
      capture.mockRejectedValue(Object.assign(new Error("capture stopped"), { exitCode: captureCode }));
      const code = await runFrame(["--assert", "--snapshot", "{weather}.json", "--out", out], capture);
      const summary = JSON.parse(await readFile(join(out, "summary.json"), "utf8"));
      expect(log).toHaveBeenCalledWith("capture stopped");
      expect(code).toBe(exitCode);
      expect(summary.exitCode).toBe(code);
      expect(summary.scenarios[0].runs.at(-1).status).toBe(captureCode === 78 ? "SKIP" : "FAIL");
      if (exitCode === 1) expect(summary.status).toBe("FAIL");
    } finally {
      log.mockRestore();
      await rm(out, { recursive: true, force: true });
    }
  });
});

describe("steady gate", () => {
  it("passes three quiet 30s RTX repeats for every critical state", () => expect(evaluateSteady(steady()).exitCode).toBe(0));
  it("fails measured frame/CPU/long-task violations, even with missing other evidence", () => {
    const input = steady(); input.scenarios[0].runs[0].timing.deltas.fill(18);
    input.scenarios[0].runs[0].timing.elapsedMs = 1875 * 18;
    input.scenarios[0].runs[0].cpuProfile.samples[0].tier = "high";
    expect(evaluateSteady(input).exitCode).toBe(1);
    const cpu = steady(); cpu.scenarios[0].runs[0].cpuProfile.samples.forEach((s) => s.cpuMs = 9);
    expect(evaluateSteady(cpu).exitCode).toBe(1);
    const tasks = steady(); tasks.scenarios[0].runs[0].longTasks.entries.push({ startMs: 2000, durationMs: 60 });
    expect(evaluateSteady(tasks).exitCode).toBe(1);
  });
  it("never passes contention, missing samples, a short run, missing state, changing tier, disjoint or timerless evidence", () => {
    const mutations = [
      (s) => s.meta.contended = true,
      (s) => s.scenarios.pop(),
      (s) => s.scenarios[0].runs.pop(),
      (s) => s.scenarios[0].runs[0].timing.elapsedMs = 10_000,
      (s) => s.scenarios[0].runs[0].timing.deltas = [],
      (s) => s.scenarios[0].runs[0].timing.states.push("high|1"),
      (s) => s.scenarios[0].runs[0].rawGpuSamples = [],
      (s) => s.scenarios[0].runs[0].disjointPolls = 1,
      (s) => s.scenarios[0].runs[0].disjointSamples = 1,
      (s) => s.scenarios[0].runs[0].timing.endMs = undefined,
      (s) => s.scenarios[0].runs[0].timing.deltas.pop(),
      (s) => s.scenarios.forEach(({ runs }) => runs.forEach((r) => r.provenance.effectiveState = provenance().effectiveState)),
      (s) => s.scenarios[0].runs[0].provenance.buildHash = "other",
      (s) => s.scenarios[0].runs[0].longTasks.dropped = 1,
    ];
    for (const mutate of mutations) { const input = steady(); mutate(input); expect(evaluateSteady(input).exitCode).toBe(78); }
  });
  it("checks all three baseline pairs and ignores cached GPU percentiles", () => {
    for (const mutate of [
      (s) => s.meta.prof = "none",
      (s) => s.scenarios[1].runs[1].provenance.fixtureHash = "different",
      (s) => s.scenarios[1].runs[2].provenance.effectiveState.hour = 15,
      (s) => s.scenarios[0].runs[1].rawGpuSamples = [],
      (s) => s.scenarios[0].runs[2].disjointSamples = 1,
    ]) {
      const baseline = steady(); mutate(baseline);
      expect(evaluateSteady(steady(), baseline).exitCode).toBe(78);
    }
    const input = steady(), baseline = steady();
    baseline.scenarios[0].runs[0].gpuTotal.p95Ms = 12;
    input.scenarios[0].runs[0].rawGpuSamples.forEach((s) => s.ms = 9);
    expect(evaluateSteady(input, baseline).exitCode).toBe(1);
  });
  it("enforces matching GPU relative ceilings without promoting unavailable hardware", () => {
    expect(evaluateSteady(steady(), steady(), 0.7).exitCode).toBe(1);
    const baseline = steady(); baseline.scenarios.forEach((s) => s.runs.forEach((r) => r.rawGpuSamples.forEach((s) => s.ms = 12)));
    expect(evaluateSteady(steady(), baseline, 0.7).exitCode).toBe(0);
    baseline.meta.contended = true;
    expect(evaluateSteady(steady(), baseline).exitCode).toBe(78);
    const software = steady(); software.scenarios.forEach((s) => s.runs.forEach((r) => r.provenance.gpu = "SwiftShader"));
    expect(evaluateSteady(software).exitCode).toBe(78);
  });
});

describe("shader diagnostic transform", () => {
  it("inserts exactly one loop and a real newline, including when serialized", () => {
    const source = "void main() { gl_Position = vec4(0.0); }\n";
    const output = runInNewContext(`(${probeShader.toString()})(${JSON.stringify(source)}, 'position.x', 'gl_Position.x')`);
    expect(output).toContain("uniform float pvProbeZero;\nvoid main");
    expect(output.match(/float pvProbe =/g)).toHaveLength(1);
    expect(output).not.toContain("\\n");
    expect(() => probeShader(output, "position.x", "gl_Position.x")).toThrow(/contract/);
    expect(() => probeShader("void main()", "position.x", "gl_Position.x")).toThrow(/contract/);
  });
});

describe("browser notices", () => {
  it("sets aside only Chrome's parse warnings for the Permissions-Policy deny-list, never app output", () => {
    for (const feature of ["ambient-light-sensor", "battery", "document-domain", "web-share"]) expect(isBrowserNotice(`Error with Permissions-Policy header: Unrecognized feature: '${feature}'.`)).toBe(true);
    expect(isBrowserNotice("Error with Permissions-Policy header: Unrecognized feature: 'made-up'.")).toBe(false);
    expect(isBrowserNotice("[harbour] emblem upload failed")).toBe(false);
    expect(isBrowserNotice("Error with Permissions-Policy header: Unrecognized feature: 'battery'. extra")).toBe(false);
  });
});

it("fails a size mismatch while preserving unverified GPU provenance and flushes pending contact rows", async () => {
  const root = await mkdtemp(join(tmpdir(), "pv-comparison-"));
  try {
    const before = join(root, "before"), after = join(root, "after"), out = join(root, "out");
    for (const dir of [before, after]) {
      await mkdir(dir);
      for (const name of ["a", "b"]) {
        const mismatch = dir === after && name === "b";
        await sharp({ create: { width: mismatch ? 2 : 1, height: 1, channels: 3, background: "white" } }).png().toFile(join(dir, name + ".png"));
        await writeFile(join(dir, name + ".provenance.json"), JSON.stringify(mismatch ? { ...provenance(), gpu: "SwiftShader" } : provenance()));
      }
    }
    const result = await compareCaptures({ before, after, out, threshold: 3, ssim: 1, mae: 0, changed: 0 });
    expect(result).toMatchObject({ verification: "UNVERIFIED", exitCode: 1 });
    expect(result.pairs[1]).toMatchObject({ error: "dimensions/channels differ", provenance: { status: "UNVERIFIED" } });
    expect((await readdir(out)).filter((name) => name.startsWith("contact-"))).toEqual(["contact-001.png"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
