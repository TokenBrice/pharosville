import { classifyGpu } from "../harbour/capture-provenance.mjs";
import { percentile, positiveSamples as positive } from "./extras-budget.mjs";

export function validateSteadyOptions(options) {
  if (options.assert && !options.snapshot?.trim()) {
    throw new Error("--assert requires --snapshot to pin fixture evidence (use {weather} for matching CALM/DANGER files)");
  }
}

function observed(p) {
  const state = p?.effectiveState;
  return { hour: state?.hour, quality: state?.quality, weather: state?.weather?.band, season: state?.season?.season };
}

function comparable(a, b) {
  return a?.buildHash && b?.buildHash && a.device?.platform === b.device?.platform
    && ["gpu", "browser", "backend", "driver", "fixtureHash", "viewport", "dpr"].every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]))
    && JSON.stringify(observed(a)) === JSON.stringify(observed(b));
}

function gpuP95(run) {
  if (run?.pendingQueries !== 0 || run.disjointPolls !== 0 || run.disjointSamples !== 0 || !Array.isArray(run.rawGpuSamples)) return null;
  const samples = run.rawGpuSamples.map((sample) => sample?.ms);
  return positive(samples) ? percentile(samples, 0.95) : null;
}

/** RTX-only acceptance; CPU submission, frame intervals and completed GPU queries stay distinct. */
export function evaluateSteady(summary, baseline = null, maxGpuRatio = 1) {
  const rows = [];
  const row = (id, status, reason, measurements = {}) => rows.push({ id, status, reason, ...measurements });
  if (summary.meta?.warmupMs < 3500 || !Number.isFinite(summary.meta?.warmupMs)) row("warmup", "UNVERIFIED", "At least 3.5 seconds of post-readiness warmup required");
  if (summary.meta?.machine !== "quiet" || summary.meta?.contended !== false) row("quiet", "UNVERIFIED", "Quiet machine evidence required");
  if (!summary.scenarios?.length) row("matrix", "UNVERIFIED", "No steady scenarios");
  const coverage = new Set();
  for (const scenario of summary.scenarios ?? []) {
    const { hour, weather } = observed(scenario.runs?.[0]?.provenance);
    if (!Number.isFinite(hour) || hour < 0 || hour >= 24) continue;
    if (weather === "DANGER") coverage.add("storm");
    if (weather === "CALM") coverage.add(hour >= 7 && hour < 19 ? "day" : "night");
  }
  for (const state of ["day", "night", "storm"]) {
    if (!coverage.has(state)) row(state, "UNVERIFIED", "Required observed day/night/storm state missing");
  }
  for (const scenario of summary.scenarios ?? []) {
    if (scenario.runs?.length !== 3) row(scenario.id, "UNVERIFIED", "Exactly three steady repetitions required");
    const first = scenario.runs?.[0];
    for (const [index, run] of (scenario.runs ?? []).entries()) {
      const id = `${scenario.id}/${index + 1}`, p = run.provenance;
      if (run.status === "SKIP") { row(id, "SKIP", run.error ?? "Real GPU unavailable"); continue; }
      if (run.status === "FAIL" || run.error || run.consoleErrors?.length) { row(id, "FAIL", run.error ?? "Console errors/warnings"); continue; }
      if (classifyGpu(p?.gpu) !== "hardware" || !/\bRTX\b/i.test(p.gpu)) { row(id, "SKIP", "No real RTX measurement; secondary devices skipped by PLAN §3"); continue; }
      if (!p?.buildHash || !p.fixtureHash || !p.browser || !p.backend || !p.device?.platform || !Array.isArray(run.consoleErrors)) row(id, "UNVERIFIED", "Missing build/fixture/device/browser/console evidence");
      if (!comparable(p, first?.provenance) || p.buildHash !== first.provenance.buildHash) row(id, "UNVERIFIED", "Repetitions do not match build, fixture, device or effective state");
      const intervals = run.timing?.deltas;
      const { elapsedMs, endMs } = run.timing ?? {};
      // shot.mjs records differences of successive timestamps. Allow 1 ms for rounding.
      if (!Number.isFinite(elapsedMs) || elapsedMs < 30_000 || !Number.isFinite(endMs) || endMs < elapsedMs
        || !positive(intervals) || Math.abs(intervals.reduce((sum, ms) => sum + ms, 0) - elapsedMs) > 1) row(`${id}/interval`, "UNVERIFIED", "Need 30 foreground seconds of raw frame intervals");
      else {
        const p95Ms = percentile(intervals, 0.95);
        row(`${id}/interval`, p95Ms <= 16.7 ? "PASS" : "FAIL", "Frame interval p95 ≤16.7 ms (submission pacing, not presentation or GPU time)", { p95Ms, maxMs: intervals.reduce((max, n) => Math.max(max, n), 0), samples: intervals.length });
      }
      const cpu = run.cpuProfile?.samples;
      const qualityStable = (samples) => samples?.length >= 100 && samples.every((s) => s.tier === run.setup?.quality && s.dpr === run.setup?.effectiveDpr);
      if (run.steadyProgramsCreated !== 0 || run.stats?.quality !== run.setup?.quality || run.stats?.dpr !== run.setup?.effectiveDpr
        || !Array.isArray(run.timing?.states) || run.timing.states.length !== 1 || run.timing.states[0] !== `${run.setup?.quality}|${run.setup?.effectiveDpr}`
        || (cpu && !qualityStable(cpu))) row(`${id}/stability`, "UNVERIFIED", "Tier/DPR/program population changed during measurement");
      if (summary.meta?.cpuThrottle === 4) {
        if (!(cpu?.length >= 100) || !cpu.every((s) => Number.isFinite(s.cpuMs) && s.cpuMs >= 0)) row(`${id}/cpu4`, "UNVERIFIED", "No raw CPU submission samples");
        else { const p95Ms = percentile(cpu.map((s) => s.cpuMs), 0.95); row(`${id}/cpu4`, p95Ms <= 8 ? "PASS" : "FAIL", "CPU ×4 submission p95 ≤8 ms; retained profiler window", { p95Ms, samples: cpu.length }); }
        if (!run.longTasks?.available || run.longTasks.dropped !== 0 || !Number.isFinite(run.firstFleetMs)
          || !Number.isFinite(endMs) || endMs < run.firstFleetMs || !Array.isArray(run.longTasks.entries)
          || run.longTasks.entries.some((t) => !Number.isFinite(t?.startMs))) row(`${id}/longtasks`, "UNVERIFIED", "Missing complete post-first-fleet Long Tasks evidence");
        else { const tasks = run.longTasks.entries.filter((t) => t.startMs >= run.firstFleetMs && t.startMs <= endMs); row(`${id}/longtasks`, tasks.length ? "FAIL" : "PASS", "Zero Long Tasks after first fleet", { tasks }); }
      }
      if (summary.meta?.prof === "gpu") {
        const p95Ms = gpuP95(run);
        if (p95Ms === null) row(`${id}/gpu`, "UNVERIFIED", "Missing, pending or disjoint GPU query evidence");
        else row(`${id}/gpu`, "PASS", "Completed GPU queries (distinct from frame intervals)", { p95Ms, samples: run.rawGpuSamples.length });
      }
    }
    if (baseline) {
      const previous = baseline.scenarios?.find((s) => s.id === scenario.id);
      const ratios = scenario.runs?.map((run, i) => {
        const prior = previous?.runs?.[i];
        const before = gpuP95(prior), after = gpuP95(run);
        return before && after && comparable(prior.provenance, run.provenance)
          && prior.provenance.buildHash === previous.runs[0].provenance?.buildHash ? after / before : null;
      });
      if (summary.meta?.prof !== "gpu" || baseline.meta?.prof !== "gpu" || baseline.meta.machine !== "quiet"
        || baseline.meta.contended !== false || baseline.status !== "PASS" || previous?.runs?.length !== 3
        || ratios?.length !== 3 || !ratios.every((r) => Number.isFinite(r) && r > 0)) row(`${scenario.id}/relative`, "UNVERIFIED", "No matching verified quiet baseline");
      else row(`${scenario.id}/relative`, ratios.every((r) => r <= maxGpuRatio) ? "PASS" : "FAIL", `GPU p95 ratio ≤${maxGpuRatio}`, { ratios });
    }
  }
  const status = rows.some((r) => r.status === "FAIL") ? "FAIL" : rows.some((r) => r.status === "UNVERIFIED") ? "UNVERIFIED" : rows.some((r) => r.status === "SKIP") ? "SKIP" : "PASS";
  return { status, exitCode: status === "PASS" ? 0 : status === "FAIL" ? 1 : 78, rows };
}
