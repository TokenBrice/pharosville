/**
 * Deterministic music score simulator (Phase 0 baseline).
 *
 * Drives the pure composition helpers of src/harbour/audio/music.ts over long simulated timelines
 * (--fast: 2 seeds × 4 h; default/full: 4 seeds × 8 h) and checks the score invariants the later
 * ScoreKit (Phase 2A) must preserve: modal pitch classes, bounded register/velocity, minimum phrase
 * gaps, ≥ 60 % silence, weather muting and byte-identical determinism for a repeated seed.
 *
 * It runs cleanly in Phase 0 without Web Audio or a browser and reports stage "p0-baseline".
 *   tsx scripts/audio/score-sim.mts [--fast] [--out outputs/audio/score-sim.json] [--json]
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { makeRng } from "../../src/harbour/audio/dsp";
import {
  DORIAN, PHRYGIAN, MUSIC_GAIN, composePhrase, daySeed, degreeToMidi, makeMotif, musicMute, phraseGap, sounding,
} from "../../src/harbour/audio/music";

interface SimEvent { t: number; dur: number; voice: string; midi: number; vel: number }
interface SeedReport {
  seed: number;
  date: string;
  hours: number;
  phrases: number;
  events: number;
  activeBusySec: number;
  silenceShare: number;
  minGapSec: number;
  maxSpanSec: number;
  voices: Record<string, number>;
  digest: string;
}

interface Invariant { id: string; pass: boolean; detail: string }

const ROOT_MIDI = degreeToMidi(0, DORIAN);
const scalePcs = {
  day: new Set(DORIAN.map((semi) => (ROOT_MIDI + semi) % 12)),
  night: new Set(PHRYGIAN.map((semi) => (ROOT_MIDI + semi) % 12)),
};

function simulate(seed: number, hours: number, nightMode: "alternate" | "day" | "night" = "alternate") {
  const rnd = makeRng(seed);
  const motifRnd = makeRng(seed ^ 0x9e3779b9);
  const motifs = [makeMotif(motifRnd), makeMotif(motifRnd), makeMotif(motifRnd)];
  const horizon = hours * 3600;
  let next = 6 + rnd() * 6; // the Music constructor's first phrase delay
  const events: SimEvent[] = [];
  const hash = createHash("sha256");
  const voices: Record<string, number> = {};
  let phrases = 0, activeBusy = 0, minGap = Infinity, maxSpan = 0;
  let badMidi = 0, badVel = 0, badDur = 0, badScale = 0, badGap = 0, badTime = 0;
  while (next < horizon) {
    const night = nightMode === "alternate" ? (Math.floor(next / 14400) % 2 === 1) : nightMode === "night";
    const ev = composePhrase(rnd, motifs, night);
    const snd = sounding(ev);
    const at = Math.max(next, 0);
    const span = snd.span, busy = snd.busy;
    const gap = phraseGap(rnd, span);
    if (!(gap >= 20 - 1e-9 && gap >= 1.5 * span - 1e-9)) badGap++;
    if (span > maxSpan) maxSpan = span;
    if (gap < minGap) minGap = gap;
    const allowed = night ? scalePcs.night : scalePcs.day;
    for (const e of ev) {
      const midi = Math.round(e.midi), vel = e.vel, dur = e.dur;
      if (midi < 0 || midi > 108) badMidi++;
      if (!(vel > 0 && vel <= 1.05)) badVel++;
      if (!(dur > 0 && dur < 60)) badDur++;
      if (!(e.t >= 0 && e.t < 60)) badTime++;
      if (e.voice !== "drum" && midi >= 0 && midi <= 108 && !allowed.has(((midi % 12) + 12) % 12)) badScale++;
      voices[e.voice] = (voices[e.voice] ?? 0) + 1;
      events.push({ ...e });
      hash.update(`${at.toFixed(4)}|${e.t.toFixed(4)}|${e.dur.toFixed(4)}|${e.voice}|${midi}|${vel.toFixed(4)}\n`);
    }
    phrases++;
    // only the portion of a phrase inside the simulated horizon counts as sounding
    activeBusy += at < horizon ? Math.min(busy, Math.max(0, horizon - at)) : 0;
    next = at + span + gap;
  }
  const silenceShare = horizon > 0 ? Math.max(0, 1 - activeBusy / horizon) : 0;
  return { phrases, events: events.length, activeBusySec: activeBusy, silenceShare, minGapSec: minGap, maxSpanSec: maxSpan, voices, digest: hash.digest("hex"), faults: { badMidi, badVel, badDur, badScale, badGap, badTime } };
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
let totalPhrases = 0, totalEvents = 0, minSilence = 1, minGap = Infinity, maxSpan = 0, maxFaults = 0;
const faults = { badMidi: 0, badVel: 0, badDur: 0, badScale: 0, badGap: 0, badTime: 0, nonDeterministic: 0 };
for (const { seed, date } of seeds) {
  const sim = simulate(seed, hours, "alternate");
  // deterministic replay: the same seed must reproduce the same score digest exactly
  const replay = simulate(seed, hours, "alternate");
  const deterministic = sim.digest === replay.digest && sim.events === replay.events && sim.phrases === replay.phrases;
  if (!deterministic) faults.nonDeterministic++;
  for (const [k, v] of Object.entries(sim.faults)) faults[k as keyof typeof faults] += v;
  maxFaults += Object.values(sim.faults).reduce((a, b) => a + b, 0) + (deterministic ? 0 : 1);
  totalPhrases += sim.phrases;
  totalEvents += sim.events;
  minSilence = Math.min(minSilence, sim.silenceShare);
  minGap = Math.min(minGap, sim.minGapSec);
  maxSpan = Math.max(maxSpan, sim.maxSpanSec);
  reports.push({ seed, date, hours, phrases: sim.phrases, events: sim.events, activeBusySec: Math.round(sim.activeBusySec * 10) / 10, silenceShare: Math.round(sim.silenceShare * 1000) / 1000, minGapSec: Math.round(sim.minGapSec * 10) / 10, maxSpanSec: Math.round(sim.maxSpanSec * 10) / 10, voices: sim.voices, digest: sim.digest });
}

const muteFair = musicMute(0, 0), muteStorm = musicMute(1, 0), muteWarning = musicMute(0.75, 0), muteRain = musicMute(0, 0.2);
const invariants: Invariant[] = [
  { id: "in-scale", pass: faults.badScale === 0, detail: `${faults.badScale} out-of-mode notes across ${totalEvents} events` },
  { id: "register-and-velocity", pass: faults.badMidi === 0 && faults.badVel === 0 && faults.badDur === 0, detail: `midi=${faults.badMidi} vel=${faults.badVel} dur=${faults.badDur}` },
  { id: "phrase-gap", pass: faults.badGap === 0 && minGap >= 20 - 1e-6, detail: `min gap ${minGap.toFixed(2)} s; ${faults.badGap} violations` },
  { id: "silence-share", pass: minSilence >= 0.6, detail: `min silence share ${minSilence.toFixed(3)} (target ≥ 0.60)` },
  { id: "weather-mute", pass: muteFair === 1 && muteStorm === 0 && muteWarning === 0 && muteRain === 0 && MUSIC_GAIN > 0, detail: `fair=${muteFair} storm=${muteStorm} warning=${muteWarning} rain=${muteRain}` },
  { id: "deterministic", pass: faults.nonDeterministic === 0, detail: `${faults.nonDeterministic} seed replays differed` },
  { id: "time-sane", pass: faults.badTime === 0, detail: `${faults.badTime} bad event offsets` },
];
const pass = invariants.every((i) => i.pass) && maxFaults === 0;
const result = {
  schema: "pharosville.audio.score-sim/1",
  stage: "p0-baseline",
  mode: fast ? "fast" : "full",
  seeds: seedCount,
  hours,
  simulatedHours: seedCount * hours,
  phrases: totalPhrases,
  events: totalEvents,
  minSilenceShare: Math.round(minSilence * 1000) / 1000,
  minGapSec: Math.round(minGap * 10) / 10,
  maxPhraseSpanSec: Math.round(maxSpan * 10) / 10,
  invariants,
  seedReports: reports,
  pass,
};
await mkdir(dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(result, null, 2)}\n`);
if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`score-sim (${result.mode}): ${seedCount} seeds × ${hours} h, ${totalPhrases} phrases, ${totalEvents} events · ${pass ? "PASS" : "FAIL"}`);
  for (const inv of invariants) console.log(`  ${inv.pass ? "PASS" : "FAIL"}  ${inv.id.padEnd(22)} ${inv.detail}`);
  console.log(`→ ${out}`);
}
process.exit(pass ? 0 : 1);
