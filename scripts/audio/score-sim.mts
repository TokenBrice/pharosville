/**
 * Deterministic music score simulator (Phase 2A: Ink & Air).
 *
 * Drives the REAL pure MusicDirector (src/harbour/audio/music/music-director.ts) over long simulated timelines
 * (--fast: 2 seeds × 4 h; default/full: 4 seeds × 8 h), polling it in consecutive 1 s windows exactly as the
 * browser engine does, under a moving clock (the hour advances with the run), a season per seed, and regular
 * rain spells and a stale-data spell. It GATES the score laws the engine relies on: every pitched note and
 * active air pipe on the active scale, zero F/F♯ pitch classes, no simultaneous low-register minor second,
 * foreground ma share 45–75 % with no gap past 45 s, reed-air hourly duty 50–65 % with no unbroken run past
 * 6 min, silk + tine ≥ 70 % and flute 5–15 % of foreground notes, no 60-minute tuple repeat, bounded
 * simultaneous pitched voices, and byte-identical replay of the full scheduled score, cell plays, air targets
 * and frames/phrases.
 *
 * No Web Audio, no browser. `runScoreSim` is import-safe and pure; the CLI wrapper only runs when invoked directly.
 *   tsx scripts/audio/score-sim.mts [--fast] [--out outputs/audio/score-sim.json] [--json]
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { VOICE_CAP } from "../../src/harbour/audio/engine/mix";
import { daySeed, directorInput, type MusicStateInput } from "../../src/harbour/audio/music";
import { MusicDirector, type CellPlay } from "../../src/harbour/audio/music/music-director";
import { CORE_MOVEMENTS } from "../../src/harbour/audio/music/movements-core";
import { EXT_MOVEMENTS } from "../../src/harbour/audio/music/movements-ext";
import { ALLOWED_MIDI_PCS, relOfMidi, type HarmonicFrame } from "../../src/harbour/audio/music/music-clock";
import { AIR_RUN_HARD_MAX_SEC, MUSIC_POLYPHONY } from "../../src/harbour/audio/music/sequencer";
import {
  HARMONIC_CEILING_MIDI,
  LEAD_CEILING_MIDI,
  type ReedAirTarget,
  type ScheduledNote,
} from "../../src/harbour/audio/music/score-kit";

export interface ScoreSimOptions {
  fast?: boolean;
  seeds?: readonly Date[];
  hours?: number;
}

export interface ScoreSimInvariant {
  id: string;
  pass: boolean;
  detail: string;
}

export interface ScoreSimSeedReport {
  seed: number;
  date: string;
  hours: number;
  notes: number;
  foreground: number;
  foregroundBusyShare: number;
  foregroundSilenceShare: number;
  longestForegroundSilenceSec: number;
  airDuty: number;
  minHourlyAirDuty: number;
  maxHourlyAirDuty: number;
  longestAirRunSec: number;
  shelteredNotes: number;
  silkTineShare: number;
  fluteShare: number;
  peakVoices: number;
  repeats: number;
  outOfScale: number;
  fPitchClass: number;
  lowM2: number;
  firstMelodicSec: number | null;
  movements: Record<string, number>;
  voices: Record<string, number>;
  layerCNotes: number;
  layerCPerMin: number;
  digest: string;
}

export interface ScoreSimReport {
  schema: "pharosville.audio.score-sim/2";
  stage: "p2a-core";
  mode: "fast" | "full";
  seeds: number;
  hours: number;
  simulatedHours: number;
  notes: number;
  layerCNotes: number;
  invariants: ScoreSimInvariant[];
  seedReports: ScoreSimSeedReport[];
  pass: boolean;
}

const WINDOW_SEC = 1;
const HOUR_SEC = 3600;
// Full days need every mood: starting at 14:00 walks an 8 h run through noon, dusk and night (winter
// seasons stay winter), so all seven movements — including Bokashi Hour's dusk — can be heard.
const SIM_START_HOUR = 14;
const RAIN_CYCLE_SEC = 3000;
const RAIN_START_SEC = 2400;
const STALE_START_SEC = 9000;
const STALE_END_SEC = 9600;
const SEASONS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1],
];

/** Locked score laws (gated on unrounded values; display formatting only happens in the detail strings). */
const FG_SILENCE_RANGE: readonly [number, number] = [0.45, 0.75];
const FG_MAX_GAP_SEC = 45;
const AIR_DUTY_RANGE: readonly [number, number] = [0.50, 0.65];
const SILK_TINE_MIN = 0.70;
const FLUTE_RANGE: readonly [number, number] = [0.05, 0.15];
const AWAKENING_MAX_SEC = 3.5;
/** Below MIDI 55 (G3) two simultaneous notes a semitone apart are forbidden. */
const LOW_M2_LIMIT_MIDI = 55;
const NO_REPEAT_SEC = 3600;

const mod12 = (midi: number): number => ((Math.round(midi) % 12) + 12) % 12;
const isForbiddenPc = (midi: number): boolean => {
  const pc = mod12(midi);
  return pc === 5 || pc === 6;
};

/** The simulated world at `t` s into the run: the hour moves, rain every 50 min, stale data from 2.5 to 2.67 h. */
function worldAt(t: number, startHour: number, seasons: readonly [number, number, number, number]): MusicStateInput {
  const hour = (startHour + t / HOUR_SEC) % 24;
  const night = hour >= 20 || hour < 5 ? 1 : 0;
  const rainy = t % RAIN_CYCLE_SEC >= RAIN_START_SEC;
  const stale = t >= STALE_START_SEC && t < STALE_END_SEC;
  return {
    hour, night, seasons, storm: rainy ? 0.5 : 0.05, rain: rainy ? 0.4 : 0, snow: 0, fog: stale ? 0.5 : 0,
    attention: (Math.floor(t / 900) % 3) === 2 ? 0.2 : 1, dewsKnown: true, psiLit: true, stale,
  };
}

type KeyEntry = readonly [key: string, quoted: string];
const keyOrderCache = new Map<string, readonly KeyEntry[]>();

function sortedKeyEntries(obj: Record<string, unknown>): readonly KeyEntry[] {
  const rawKeys = Object.keys(obj);
  const signature = rawKeys.join("\u0000");
  let entries = keyOrderCache.get(signature);
  if (entries === undefined) {
    entries = rawKeys.sort().map((key): KeyEntry => [key, JSON.stringify(key)]);
    keyOrderCache.set(signature, entries);
  }
  return entries;
}

/** Canonical JSON with sorted object keys and full-precision numbers; exact equality across replays. */
function stableJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "number":
      return Number.isFinite(value) ? JSON.stringify(value) : "null";
    case "string":
    case "boolean":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        let out = "[";
        for (let i = 0; i < value.length; i++) {
          if (i > 0) out += ",";
          out += stableJson(value[i]);
        }
        return `${out}]`;
      }
      const obj = value as Record<string, unknown>;
      const entries = sortedKeyEntries(obj);
      let out = "{";
      let first = true;
      for (let i = 0; i < entries.length; i++) {
        const [key, quoted] = entries[i];
        const child = obj[key];
        if (child === undefined) continue;
        if (!first) out += ",";
        first = false;
        out += `${quoted}:${stableJson(child)}`;
      }
      return `${out}}`;
    }
    default:
      return "null";
  }
}

interface SimFaults {
  outOfScaleNotes: number;
  outOfScaleAir: number;
  forbiddenPc: number;
  lowM2: number;
  badRegister: number;
  badVel: number;
  badDur: number;
  badTime: number;
  repeats: number;
}

interface SimResult {
  seed: number;
  hours: number;
  notes: number;
  foreground: number;
  foregroundBusyShare: number;
  foregroundSilenceShare: number;
  longestForegroundGapSec: number;
  airDuty: number;
  hourlyAirDuty: number[];
  minHourlyAirDuty: number;
  maxHourlyAirDuty: number;
  longestAirRunSec: number;
  sheltered: number;
  rainNotes: number;
  stormNotes: number;
  staleNotes: number;
  rainMovementNotes: number;
  silkTineShare: number;
  fluteShare: number;
  silkTineNotes: number;
  fluteNotes: number;
  peakVoices: number;
  firstMelodicSec: number | null;
  firstMelodicAwakening: boolean;
  firstAirActiveSec: number | null;
  voices: Record<string, number>;
  movements: Record<string, number>;
  layerCNotes: number;
  layerCBad: number;
  playedMovements: string[];
  cellPlays: number;
  faults: SimFaults;
  digest: string;
  serialization: string;
}

function simulate(seed: number, hours: number, seasons: readonly [number, number, number, number]): SimResult {
  const horizon = hours * HOUR_SEC;
  const plays: CellPlay[] = [];
  const director = new MusicDirector(seed, [...CORE_MOVEMENTS, ...EXT_MOVEMENTS], {
    startSec: 0, onCell: (play) => plays.push(play), layerC: true,
  });
  const voices: Record<string, number> = {};
  const movements: Record<string, number> = {};
  const allNotes: ScheduledNote[] = [];
  const airTargets: ReedAirTarget[] = [];
  const frames: HarmonicFrame[] = [];
  const phraseActive: boolean[] = [];
  const nowSounding: string[] = [];
  const fgSpans: Array<[number, number]> = [];
  const pitchSpans: Array<{ start: number; end: number; midi: number }> = [];
  const voiceEvents: Array<{ t: number; delta: number }> = [];
  const bucketCount = Math.max(1, Math.ceil(horizon / HOUR_SEC));
  const hourOn = new Array<number>(bucketCount).fill(0);
  const hourSpan = new Array<number>(bucketCount).fill(0);

  let notes = 0, foreground = 0, sheltered = 0;
  let rainNotes = 0, stormNotes = 0, staleNotes = 0, rainMovementNotes = 0;
  let silkTineNotes = 0, fluteNotes = 0;
  let layerCNotes = 0, layerCBad = 0;
  let outOfScaleNotes = 0, outOfScaleAir = 0, forbiddenPc = 0;
  let badRegister = 0, badVel = 0, badDur = 0, badTime = 0;
  let airOn = 0, run = 0, longestAirRunSec = 0;
  let firstMelodicSec: number | null = null;
  let firstMelodicAwakening = false;
  let firstAirActiveSec: number | null = null;

  for (let from = 0; from < horizon; from += WINDOW_SEC) {
    const to = Math.min(from + WINDOW_SEC, horizon);
    const dt = to - from;
    const state = worldAt(from, SIM_START_HOUR, seasons);
    const res = director.poll(from, to, directorInput(state));
    const hourIndex = Math.min(bucketCount - 1, Math.floor(from / HOUR_SEC));
    hourSpan[hourIndex] += dt;
    if (res.air.active) {
      airOn += dt;
      hourOn[hourIndex] += dt;
      run += dt;
      longestAirRunSec = Math.max(longestAirRunSec, run);
      if (firstAirActiveSec === null) firstAirActiveSec = from;
    } else {
      run = 0;
    }
    airTargets.push(res.air);
    frames.push(res.frame);
    phraseActive.push(res.phraseActive);
    nowSounding.push(res.nowSounding);

    // The air's active pipes must belong to the frame scale they are sounding over, never F/F♯, and their
    // sounding spans join the vertical sweep below.
    for (const midi of res.air.midis) {
      if (isForbiddenPc(midi)) forbiddenPc++;
      if (res.air.active) {
        if (!res.frame.scale.includes(relOfMidi(midi)) || !ALLOWED_MIDI_PCS.includes(mod12(midi))) outOfScaleAir++;
        pitchSpans.push({ start: from, end: to, midi });
      }
    }

    for (const n of res.notes) {
      notes++;
      allNotes.push(n);
      const isLayerC = n.cellId.startsWith("layer-c-");
      if (isLayerC) {
        layerCNotes++;
        // Layer C is grounded: water-harp ripples or sparse silk harmonics only, always behind the melody.
        const grounded = n.voice === "waterHarp" || (n.voice === "silkPluck" && n.orn === "h");
        if (!grounded || n.isForeground) layerCBad++;
      }
      const pc = mod12(n.midi);
      if (!director.scaleAt(n.t).includes(relOfMidi(n.midi)) || !ALLOWED_MIDI_PCS.includes(pc)) outOfScaleNotes++;
      if (isForbiddenPc(n.midi)) forbiddenPc++;
      // Layer C's water-harp ripples sit in their own foreground-free register (74–86): the lead's A5 ceiling
      // governs Layer B (and Phase 2B's authored voices), not these background counter-gestures.
      if (!isLayerC && n.voice !== "baren" && (n.midi < 43 || n.midi > (n.orn === "h" ? HARMONIC_CEILING_MIDI : LEAD_CEILING_MIDI))) badRegister++;
      if (!(n.vel > 0 && n.vel <= 1)) badVel++;
      if (!(n.dur > 0 && n.dur < 60)) badDur++;
      if (!(n.t >= from && n.t < to)) badTime++;
      if ((state.rain ?? 0) >= 0.12) rainNotes++;
      if ((state.storm ?? 0) >= 0.45) stormNotes++;
      if (state.stale) staleNotes++;
      if ((state.rain ?? 0) >= 0.12 || (state.storm ?? 0) >= 0.45 || state.stale) sheltered++;
      if (n.movement === "rain-stone-garden") rainMovementNotes++;
      if (n.isForeground) {
        foreground++;
        if (n.voice === "silkPluck" || n.voice === "feltTine") silkTineNotes++;
        if (n.voice === "bambooFlute") fluteNotes++;
        fgSpans.push([n.t, n.t + n.dur]);
        if (firstMelodicSec === null || n.t < firstMelodicSec) {
          firstMelodicSec = n.t;
          firstMelodicAwakening = n.isAwakening === true;
        }
      }
      pitchSpans.push({ start: n.t, end: n.t + n.dur, midi: n.midi });
      if (n.voice !== "baren") {
        voiceEvents.push({ t: n.t, delta: 1 }, { t: n.t + n.dur, delta: -1 });
      }
      voices[n.voice] = (voices[n.voice] ?? 0) + 1;
      movements[n.movement] = (movements[n.movement] ?? 0) + 1;
    }
  }

  // Foreground (Layer B) sounding union on [0, horizon]: unrounded busy/silence share and longest gap.
  fgSpans.sort((a, b) => a[0] - b[0]);
  let covered = 0, maxGap = 0, a = -Infinity, b = -Infinity;
  for (const [rawS, rawE] of fgSpans) {
    const s = Math.max(0, rawS);
    const e = Math.min(horizon, rawE);
    if (e <= s) continue;
    if (s > b) {
      if (b > a) {
        covered += b - a;
        maxGap = Math.max(maxGap, s - b);
      } else {
        maxGap = Math.max(maxGap, s);
      }
      a = s;
      b = e;
    } else if (e > b) {
      b = e;
    }
  }
  if (b > a) {
    covered += b - a;
    maxGap = Math.max(maxGap, horizon - b);
  } else {
    maxGap = Math.max(maxGap, horizon);
  }
  const foregroundBusyShare = covered / horizon;
  const foregroundSilenceShare = 1 - foregroundBusyShare;

  // Air duty: overall and per hour, plus the longest unbroken active run.
  const airDuty = airOn / horizon;
  const hourlyAirDuty = hourOn.map((on, i) => (hourSpan[i] > 0 ? on / hourSpan[i] : 0));
  const minHourlyAirDuty = Math.min(...hourlyAirDuty);
  const maxHourlyAirDuty = Math.max(...hourlyAirDuty);

  // Vertical semitone sweep over every actual overlapping pitch span (notes + active air).
  pitchSpans.sort((x, y) => x.start - y.start);
  const activeSpans: Array<{ end: number; midi: number }> = [];
  let lowM2 = 0;
  for (const sp of pitchSpans) {
    let keep = 0;
    for (let i = 0; i < activeSpans.length; i++) {
      const other = activeSpans[i];
      if (other.end <= sp.start) continue;
      activeSpans[keep++] = other;
      if (Math.abs(other.midi - sp.midi) === 1 && Math.min(other.midi, sp.midi) < LOW_M2_LIMIT_MIDI) lowM2++;
    }
    activeSpans.length = keep;
    if (sp.end > sp.start) activeSpans.push({ end: sp.end, midi: sp.midi });
  }

  // Peak simultaneous pitched voices, half-open [t, t + dur) so touching tails never double-count.
  voiceEvents.sort((x, y) => x.t - y.t || x.delta - y.delta);
  let ringing = 0, peakVoices = 0;
  for (const ev of voiceEvents) {
    ringing += ev.delta;
    if (ringing > peakVoices) peakVoices = ringing;
  }

  // No (movement, cellId, variantIdx) tuple may repeat within 60 minutes in one seed.
  const lastTupleAt = new Map<string, number>();
  let repeats = 0;
  for (const p of plays) {
    const key = `${p.movement}\u0000${p.cellId}\u0000${p.variantIdx}`;
    const previous = lastTupleAt.get(key);
    if (previous !== undefined && p.t - previous < NO_REPEAT_SEC) repeats++;
    lastTupleAt.set(key, p.t);
  }

  const serialization = stableJson({ notes: allNotes, cellPlays: plays, airTargets, frames, phraseActive, nowSounding });
  const digest = createHash("sha256").update(serialization).digest("hex");
  return {
    seed, hours, notes, foreground, foregroundBusyShare, foregroundSilenceShare,
    longestForegroundGapSec: maxGap, airDuty, hourlyAirDuty, minHourlyAirDuty, maxHourlyAirDuty,
    longestAirRunSec, sheltered, rainNotes, stormNotes, staleNotes, rainMovementNotes,
    silkTineShare: foreground > 0 ? silkTineNotes / foreground : 0,
    fluteShare: foreground > 0 ? fluteNotes / foreground : 0,
    silkTineNotes, fluteNotes, peakVoices, firstMelodicSec, firstMelodicAwakening, firstAirActiveSec,
    voices, movements, cellPlays: plays.length,
    layerCNotes, layerCBad, playedMovements: [...new Set(plays.map((p) => p.movement))],
    faults: { outOfScaleNotes, outOfScaleAir, forbiddenPc, lowM2, badRegister, badVel, badDur, badTime, repeats },
    digest, serialization,
  };
}

function buildSeeds(count: number): Date[] {
  return Array.from({ length: count }, (_, i) => new Date(2026, 0, 1 + i, 12, 0, 0));
}

function formatDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const r1 = (x: number): number => Math.round(x * 10) / 10;
const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const pct = (x: number): string => `${(x * 100).toFixed(1)} %`;

export function runScoreSim(options: ScoreSimOptions = {}): ScoreSimReport {
  const fast = options.fast === true;
  const hours = options.hours ?? (fast ? 4 : 8);
  if (!Number.isFinite(hours) || hours <= 0) throw new RangeError("score-sim: hours must be a positive finite number");
  const seeds = options.seeds && options.seeds.length > 0 ? [...options.seeds] : buildSeeds(fast ? 2 : 4);
  const reports: ScoreSimSeedReport[] = [];
  const faultTotals: SimFaults = {
    outOfScaleNotes: 0, outOfScaleAir: 0, forbiddenPc: 0, lowM2: 0,
    badRegister: 0, badVel: 0, badDur: 0, badTime: 0, repeats: 0,
  };
  let totalNotes = 0, totalForeground = 0, totalSilkTine = 0, totalFlute = 0;
  let totalSheltered = 0, totalRain = 0, totalStorm = 0, totalStale = 0, totalRainMovement = 0;
  let totalCellPlays = 0, maxPeakVoices = 0, maxAirRun = 0;
  let totalLayerC = 0, layerCBadTotal = 0;
  const playedMovements = new Set<string>();
  let deterministicFails = 0, awakeningFails = 0;
  let fgSilenceViolations = 0, airDutyViolations = 0;
  let minSilence = Infinity, maxSilence = -Infinity, maxFgGap = 0;
  let minHourly = Infinity, maxHourly = -Infinity, minOverall = Infinity, maxOverall = -Infinity;

  seeds.forEach((date, i) => {
    const seed = daySeed(date);
    const seasons = SEASONS[i % SEASONS.length]!;
    const sim = simulate(seed, hours, seasons);
    const replay = simulate(seed, hours, seasons);
    if (sim.serialization !== replay.serialization || sim.digest !== replay.digest || sim.notes !== replay.notes) {
      deterministicFails++;
    }

    // Per-seed raw gates
    if (!(sim.foregroundSilenceShare >= FG_SILENCE_RANGE[0] && sim.foregroundSilenceShare <= FG_SILENCE_RANGE[1])) {
      fgSilenceViolations++;
    }
    if (!(sim.longestForegroundGapSec <= FG_MAX_GAP_SEC)) fgSilenceViolations++;
    for (const duty of [...sim.hourlyAirDuty, sim.airDuty]) {
      if (!(duty >= AIR_DUTY_RANGE[0] && duty <= AIR_DUTY_RANGE[1])) airDutyViolations++;
    }
    if (!(sim.longestAirRunSec <= AIR_RUN_HARD_MAX_SEC)) airDutyViolations++;
    if (!(sim.firstMelodicSec !== null && sim.firstMelodicSec <= AWAKENING_MAX_SEC && sim.firstMelodicAwakening)) {
      awakeningFails++;
    }

    // Aggregates (all raw)
    totalNotes += sim.notes;
    totalForeground += sim.foreground;
    totalSilkTine += sim.silkTineNotes;
    totalFlute += sim.fluteNotes;
    totalSheltered += sim.sheltered;
    totalRain += sim.rainNotes;
    totalStorm += sim.stormNotes;
    totalStale += sim.staleNotes;
    totalRainMovement += sim.rainMovementNotes;
    totalCellPlays += sim.cellPlays;
    totalLayerC += sim.layerCNotes;
    layerCBadTotal += sim.layerCBad;
    for (const id of sim.playedMovements) playedMovements.add(id);
    maxPeakVoices = Math.max(maxPeakVoices, sim.peakVoices);
    maxAirRun = Math.max(maxAirRun, sim.longestAirRunSec);
    maxFgGap = Math.max(maxFgGap, sim.longestForegroundGapSec);
    minSilence = Math.min(minSilence, sim.foregroundSilenceShare);
    maxSilence = Math.max(maxSilence, sim.foregroundSilenceShare);
    minHourly = Math.min(minHourly, sim.minHourlyAirDuty);
    maxHourly = Math.max(maxHourly, sim.maxHourlyAirDuty);
    minOverall = Math.min(minOverall, sim.airDuty);
    maxOverall = Math.max(maxOverall, sim.airDuty);
    for (const key of Object.keys(faultTotals) as Array<keyof SimFaults>) faultTotals[key] += sim.faults[key];

    reports.push({
      seed, date: formatDate(date), hours, notes: sim.notes, foreground: sim.foreground,
      foregroundBusyShare: r3(sim.foregroundBusyShare), foregroundSilenceShare: r3(sim.foregroundSilenceShare),
      longestForegroundSilenceSec: r1(sim.longestForegroundGapSec), airDuty: r3(sim.airDuty),
      minHourlyAirDuty: r3(sim.minHourlyAirDuty), maxHourlyAirDuty: r3(sim.maxHourlyAirDuty),
      longestAirRunSec: sim.longestAirRunSec, shelteredNotes: sim.sheltered,
      silkTineShare: r3(sim.silkTineShare), fluteShare: r3(sim.fluteShare), peakVoices: sim.peakVoices,
      repeats: sim.faults.repeats, outOfScale: sim.faults.outOfScaleNotes + sim.faults.outOfScaleAir,
      fPitchClass: sim.faults.forbiddenPc, lowM2: sim.faults.lowM2, firstMelodicSec: sim.firstMelodicSec,
      movements: sim.movements, voices: sim.voices,
      layerCNotes: sim.layerCNotes, layerCPerMin: sim.layerCNotes / (hours * 60), digest: sim.digest,
    });
  });

  const silkTineShare = totalForeground > 0 ? totalSilkTine / totalForeground : 0;
  const fluteShare = totalForeground > 0 ? totalFlute / totalForeground : 0;
  const layerCPerMin = totalLayerC / (seeds.length * hours * 60);
  const onScaleEvents = faultTotals.outOfScaleNotes + faultTotals.outOfScaleAir;

  const invariants: ScoreSimInvariant[] = [
    {
      id: "on-scale", pass: onScaleEvents === 0,
      detail: `${onScaleEvents} off-scale events (${faultTotals.outOfScaleNotes} notes, ${faultTotals.outOfScaleAir} active air) across ${totalNotes} notes`,
    },
    {
      id: "zero-f-fsharp", pass: faultTotals.forbiddenPc === 0,
      detail: `${faultTotals.forbiddenPc} F/F♯ pitch-class events across notes and air`,
    },
    {
      id: "no-low-m2", pass: faultTotals.lowM2 === 0,
      detail: `${faultTotals.lowM2} simultaneous minor seconds below MIDI ${LOW_M2_LIMIT_MIDI} (G3) across notes and active air`,
    },
    {
      id: "fg-silence-ma", pass: fgSilenceViolations === 0,
      detail: `foreground silence ${pct(minSilence)}–${pct(maxSilence)} (45–75 %), max gap ${maxFgGap.toFixed(1)} s (≤ ${FG_MAX_GAP_SEC} s)`,
    },
    {
      id: "air-duty", pass: airDutyViolations === 0,
      detail: `air duty hourly ${pct(minHourly)}–${pct(maxHourly)}, overall ${pct(minOverall)}–${pct(maxOverall)} (50–65 %); longest unbroken ${maxAirRun} s (≤ ${AIR_RUN_HARD_MAX_SEC} s)`,
    },
    {
      id: "silk-tine-share", pass: silkTineShare >= SILK_TINE_MIN,
      detail: `silk + tine ${pct(silkTineShare)} of ${totalForeground} foreground notes (≥ 70 %)`,
    },
    {
      id: "flute-share", pass: fluteShare >= FLUTE_RANGE[0] && fluteShare <= FLUTE_RANGE[1],
      detail: `bamboo flute ${(fluteShare * 100).toFixed(2)} % of ${totalForeground} foreground notes (5–15 %)`,
    },
    {
      id: "no-repeat-60m", pass: faultTotals.repeats === 0,
      detail: `${faultTotals.repeats} (movement, cell, variant) repeats within ${NO_REPEAT_SEC} s across ${totalCellPlays} cell plays`,
    },
    {
      id: "voice-cap", pass: maxPeakVoices <= VOICE_CAP,
      detail: `peak ${maxPeakVoices} simultaneous pitched music voices (music lane ${MUSIC_POLYPHONY}, cap ${VOICE_CAP})`,
    },
    {
      id: "deterministic", pass: deterministicFails === 0,
      detail: `${deterministicFails} seed replays differed (exact stable JSON of notes, cell plays, air targets, frames and phrases)`,
    },
    {
      id: "awakening-first", pass: awakeningFails === 0,
      detail: `${awakeningFails} seeds did not open with a foreground Awakening note by ${AWAKENING_MAX_SEC} s`,
    },
    {
      id: "weather-never-mutes",
      pass: totalRain > 0 && totalStorm > 0 && totalStale > 0 && totalRainMovement > 0,
      detail: `${totalRain} notes in rain, ${totalStorm} in storm, ${totalStale} in stale (${totalSheltered} sheltered); ${totalRainMovement} in Rain on the Stone Garden`,
    },
    {
      id: "register-and-velocity",
      pass: faultTotals.badRegister === 0 && faultTotals.badVel === 0 && faultTotals.badDur === 0,
      detail: `register=${faultTotals.badRegister} vel=${faultTotals.badVel} dur=${faultTotals.badDur}`,
    },
    {
      id: "time-sane", pass: faultTotals.badTime === 0,
      detail: `${faultTotals.badTime} notes outside their poll window`,
    },
    {
      id: "layer-c-grounded",
      pass: layerCBadTotal === 0 && layerCPerMin >= 1.5 && layerCPerMin <= 18.0,
      detail: `${totalLayerC} Layer C notes (${layerCPerMin.toFixed(2)}/min, 1.5–18.0/min), ${layerCBadTotal} ungrounded or foreground violations`,
    },
  ];
  if (!fast) {
    const ids = [...CORE_MOVEMENTS, ...EXT_MOVEMENTS].map((m) => m.id);
    const missing = ids.filter((id) => !playedMovements.has(id));
    invariants.push({
      id: "all-movements-heard", pass: missing.length === 0,
      detail: `${ids.length - missing.length}/${ids.length} movements heard${missing.length ? `; missing: ${missing.join(", ")}` : ""}`,
    });
  }
  const pass = invariants.every((inv) => inv.pass);
  return {
    schema: "pharosville.audio.score-sim/2",
    stage: "p2a-core",
    mode: fast ? "fast" : "full",
    seeds: seeds.length,
    hours,
    simulatedHours: seeds.length * hours,
    notes: totalNotes,
    layerCNotes: totalLayerC,
    invariants,
    seedReports: reports,
    pass,
  };
}

/** Parse the CLI arguments; returns null after printing a usage error. */
function parseCliArgs(argv: readonly string[]): { fast: boolean; json: boolean; out: string } | null {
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
        return null;
      }
      out = resolve(value);
      i += 1;
    }
  }
  return { fast, json, out };
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli) {
    process.exitCode = 2;
    return;
  }
  const result = runScoreSim({ fast: cli.fast });
  await mkdir(dirname(cli.out), { recursive: true });
  await writeFile(cli.out, `${JSON.stringify(result, null, 2)}\n`);
  if (cli.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`score-sim (${result.mode}): ${result.seeds} seeds × ${result.hours} h, ${result.notes} notes · ${result.pass ? "PASS" : "FAIL"}`);
    for (const inv of result.invariants) console.log(`  ${inv.pass ? "PASS" : "FAIL"}  ${inv.id.padEnd(22)} ${inv.detail}`);
    for (const r of result.seedReports) {
      console.log(`  ${r.date}: ${r.notes} notes, fg silence ${(r.foregroundSilenceShare * 100).toFixed(1)} %, longest fg gap ${r.longestForegroundSilenceSec} s, air duty ${(r.airDuty * 100).toFixed(1)} % (hourly ${(r.minHourlyAirDuty * 100).toFixed(1)}–${(r.maxHourlyAirDuty * 100).toFixed(1)} %), silk+tine ${(r.silkTineShare * 100).toFixed(1)} %, flute ${(r.fluteShare * 100).toFixed(2)} %`);
    }
    console.log(`→ ${cli.out}`);
  }
  process.exitCode = result.pass ? 0 : 1;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  await main();
}
