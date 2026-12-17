/**
 * Deterministic music score simulator (Phase 2A: Ink & Air).
 *
 * Drives the REAL pure MusicDirector (src/harbour/audio/music/music-director.ts) over long simulated timelines
 * (--fast: 2 seeds × 4 h; default/full: 4 seeds × 8 h), polling it in consecutive 1 s windows exactly as the
 * browser engine does, under a moving clock (the hour advances with the run), a season per seed, and regular
 * rain spells and a stale-data spell. It checks the score invariants the engine relies on: every pitch on the
 * 3-limit lattice, bounded register / velocity / duration, sane onsets, the Awakening first, weather that
 * shelters but never mutes, the air's unbroken-run law, and byte-identical determinism for a repeated seed.
 *
 * No Web Audio, no browser. Reports stage "p2a-core" (Phase 2A-D refines the gates).
 *   tsx scripts/audio/score-sim.mts [--fast] [--out outputs/audio/score-sim.json] [--json]
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { daySeed, directorInput, type MusicStateInput } from "../../src/harbour/audio/music";
import { MusicDirector } from "../../src/harbour/audio/music/music-director";
import { CORE_MOVEMENTS } from "../../src/harbour/audio/music/movements-core";
import { isLatticeMidi } from "../../src/harbour/audio/music/music-clock";
import { AIR_RUN_HARD_MAX_SEC } from "../../src/harbour/audio/music/sequencer";
import { HARMONIC_CEILING_MIDI, LEAD_CEILING_MIDI } from "../../src/harbour/audio/music/score-kit";

interface SeedReport {
  seed: number;
  date: string;
  hours: number;
  notes: number;
  foreground: number;
  foregroundBusyShare: number;
  longestForegroundSilenceSec: number;
  airDuty: number;
  longestAirRunSec: number;
  shelteredNotes: number;
  movements: Record<string, number>;
  voices: Record<string, number>;
  digest: string;
}

interface Invariant { id: string; pass: boolean; detail: string }

const WINDOW_SEC = 1;
const SEASONS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1],
];

/** The simulated world at `t` s into the run: the hour moves, a rain spell every 50 min, a stale spell at 2.5 h. */
function worldAt(t: number, startHour: number, seasons: readonly [number, number, number, number]): MusicStateInput {
  const hour = (startHour + t / 3600) % 24;
  const night = hour >= 20 || hour < 5 ? 1 : 0;
  const rainy = t % 3000 >= 2400;
  const stale = t >= 9000 && t < 9600;
  return {
    hour, night, seasons, storm: rainy ? 0.5 : 0.05, rain: rainy ? 0.4 : 0, snow: 0, fog: stale ? 0.5 : 0,
    attention: (Math.floor(t / 900) % 3) === 2 ? 0.2 : 1, dewsKnown: true, psiLit: true, stale,
  };
}

function simulate(seed: number, hours: number, seasons: readonly [number, number, number, number]) {
  const horizon = hours * 3600;
  const director = new MusicDirector(seed, CORE_MOVEMENTS, { startSec: 0 });
  const hash = createHash("sha256");
  const voices: Record<string, number> = {};
  const movements: Record<string, number> = {};
  const fg: Array<[number, number]> = [];
  let notes = 0, foreground = 0, sheltered = 0, firstAwakening: boolean | null = null;
  let badLattice = 0, badRegister = 0, badVel = 0, badDur = 0, badTime = 0;
  let airOn = 0, run = 0, longestRun = 0;
  for (let from = 0; from < horizon; from += WINDOW_SEC) {
    const to = from + WINDOW_SEC;
    const state = worldAt(from, 7, seasons);
    const res = director.poll(from, to, directorInput(state));
    if (res.air.active) { airOn += WINDOW_SEC; run += WINDOW_SEC; longestRun = Math.max(longestRun, run); } else run = 0;
    for (const n of res.notes) {
      notes++;
      if (firstAwakening === null) firstAwakening = !!n.isAwakening && n.t < 0.5;
      if (n.voice !== "baren" && !isLatticeMidi(n.midi)) badLattice++;
      if (n.voice !== "baren" && (n.midi < 43 || n.midi > (n.orn === "h" ? HARMONIC_CEILING_MIDI : LEAD_CEILING_MIDI))) badRegister++;
      if (!(n.vel > 0 && n.vel <= 1)) badVel++;
      if (!(n.dur > 0 && n.dur < 60)) badDur++;
      if (!(n.t >= from && n.t < to)) badTime++;
      if ((state.rain ?? 0) >= 0.12 || state.stale) sheltered++;
      if (n.isForeground) { foreground++; fg.push([n.t, n.t + n.dur]); }
      voices[n.voice] = (voices[n.voice] ?? 0) + 1;
      movements[n.movement] = (movements[n.movement] ?? 0) + 1;
      hash.update(`${n.t.toFixed(4)}|${n.dur.toFixed(4)}|${n.voice}|${n.midi}|${n.vel.toFixed(4)}|${n.orn ?? ""}|${n.cellId}\n`);
    }
  }
  // the foreground's sounding union and its longest silence
  fg.sort((a, b) => a[0] - b[0]);
  let busy = 0, a = -Infinity, b = -Infinity, longestGap = fg.length ? fg[0][0] : horizon;
  for (const [s, e] of fg) {
    if (s > b) { if (b > a) busy += b - a; if (b > -Infinity) longestGap = Math.max(longestGap, s - b); a = s; b = e; } else b = Math.max(b, e);
  }
  if (b > a) busy += Math.min(b, horizon) - a;
  if (b > -Infinity) longestGap = Math.max(longestGap, horizon - b);
  return {
    notes, foreground, sheltered, voices, movements, digest: hash.digest("hex"),
    foregroundBusyShare: busy / horizon, longestForegroundSilenceSec: longestGap,
    airDuty: airOn / horizon, longestAirRunSec: longestRun, firstAwakening: firstAwakening === true,
    faults: { badLattice, badRegister, badVel, badDur, badTime },
  };
}

function buildSeeds(count: number): Array<{ seed: number; date: string }> {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(2026, 0, 1 + i, 12, 0, 0);
    return { seed: daySeed(d), date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` };
  });
}

const argv = process.argv.slice(2);
let fast = false;
let json = false;
let out = resolve("outputs/audio/score-sim.json");
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--fast") fast = true;
  else if (arg === "--json") json = true;
  else if (arg === "--out") {
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) {
      console.error("score-sim: --out requires a path");
      process.exit(2);
    }
    out = resolve(value);
    i += 1;
  }
}

const seedCount = fast ? 2 : 4;
const hours = fast ? 4 : 8;
const seeds = buildSeeds(seedCount);
const reports: SeedReport[] = [];
const faults = { badLattice: 0, badRegister: 0, badVel: 0, badDur: 0, badTime: 0, nonDeterministic: 0, noAwakening: 0 };
let totalNotes = 0, totalSheltered = 0, longestAirRun = 0, rainMovementNotes = 0;
seeds.forEach(({ seed, date }, i) => {
  const seasons = SEASONS[i % SEASONS.length];
  const sim = simulate(seed, hours, seasons);
  // deterministic replay: the same seed must reproduce the same score digest exactly
  const replay = simulate(seed, hours, seasons);
  if (sim.digest !== replay.digest || sim.notes !== replay.notes) faults.nonDeterministic++;
  if (!sim.firstAwakening) faults.noAwakening++;
  for (const [k, v] of Object.entries(sim.faults)) faults[k as keyof typeof faults] += v;
  totalNotes += sim.notes;
  totalSheltered += sim.sheltered;
  rainMovementNotes += sim.movements["rain-stone-garden"] ?? 0;
  longestAirRun = Math.max(longestAirRun, sim.longestAirRunSec);
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  reports.push({
    seed, date, hours, notes: sim.notes, foreground: sim.foreground, foregroundBusyShare: r3(sim.foregroundBusyShare),
    longestForegroundSilenceSec: Math.round(sim.longestForegroundSilenceSec * 10) / 10, airDuty: r3(sim.airDuty),
    longestAirRunSec: sim.longestAirRunSec, shelteredNotes: sim.sheltered, movements: sim.movements, voices: sim.voices, digest: sim.digest,
  });
});

const invariants: Invariant[] = [
  { id: "on-lattice", pass: faults.badLattice === 0, detail: `${faults.badLattice} off-lattice notes across ${totalNotes}` },
  { id: "register-and-velocity", pass: faults.badRegister === 0 && faults.badVel === 0 && faults.badDur === 0, detail: `register=${faults.badRegister} vel=${faults.badVel} dur=${faults.badDur}` },
  { id: "time-sane", pass: faults.badTime === 0, detail: `${faults.badTime} notes outside their poll window` },
  { id: "awakening-first", pass: faults.noAwakening === 0, detail: `${faults.noAwakening} seeds did not open with the Awakening` },
  { id: "weather-never-mutes", pass: totalSheltered > 0 && rainMovementNotes > 0, detail: `${totalSheltered} notes under rain/stale; ${rainMovementNotes} in Rain on the Stone Garden` },
  { id: "air-run-law", pass: longestAirRun <= AIR_RUN_HARD_MAX_SEC, detail: `longest unbroken air ${longestAirRun} s (law ≤ ${AIR_RUN_HARD_MAX_SEC} s)` },
  { id: "deterministic", pass: faults.nonDeterministic === 0, detail: `${faults.nonDeterministic} seed replays differed` },
];
const pass = invariants.every((i) => i.pass);
const result = {
  schema: "pharosville.audio.score-sim/2",
  stage: "p2a-core",
  mode: fast ? "fast" : "full",
  seeds: seedCount,
  hours,
  simulatedHours: seedCount * hours,
  notes: totalNotes,
  invariants,
  seedReports: reports,
  pass,
};
await mkdir(dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(result, null, 2)}\n`);
if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`score-sim (${result.mode}): ${seedCount} seeds × ${hours} h, ${totalNotes} notes · ${pass ? "PASS" : "FAIL"}`);
  for (const inv of invariants) console.log(`  ${inv.pass ? "PASS" : "FAIL"}  ${inv.id.padEnd(22)} ${inv.detail}`);
  for (const r of reports) {
    console.log(`  ${r.date}: ${r.notes} notes, fg busy ${(r.foregroundBusyShare * 100).toFixed(1)} %, longest fg silence ${r.longestForegroundSilenceSec} s, air duty ${(r.airDuty * 100).toFixed(1)} %`);
  }
  console.log(`→ ${out}`);
}
process.exit(pass ? 0 : 1);
