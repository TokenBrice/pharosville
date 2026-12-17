/**
 * Deterministic music score simulator (Phase 2A: Ink & Air).
 *
 * Drives the REAL pure MusicDirector (src/harbour/audio/music/music-director.ts) over long simulated timelines
 * (--fast: 2 seeds × 4 h; default/full: 4 seeds × 8 h), polling it in consecutive 1 s windows exactly as the
 * browser engine does, under a moving clock (the hour advances with the run), a season and start hour per
 * seed, and regular rain spells and a stale-data spell. It GATES the score laws the engine relies on: every
 * pitched note and active air pipe on the active scale, zero F/F♯ pitch classes, no simultaneous low-register
 * minor second, foreground B ∪ C ma share 45–75 % with no gap past 45 s, reed-air hourly duty 50–65 % with no
 * unbroken run past 6 min, silk + tine ≥ 70 % and flute 5–15 % of Layer B foreground notes globally AND in
 * every complete hour (≥ 60 foreground notes), no 60-minute tuple repeat, simultaneous pitched voices bounded
 * by MUSIC_POLYPHONY, the exact Layer C grounded cellId/register contract, Snow Stillness/Eight Ports ma in
 * full mode, all four moods and seven movements heard in full mode, and byte-identical replay of the full
 * scheduled score, cell plays, air targets and frames/phrases.
 *
 * p4-garden currently applies only to mix reports. Keep these score laws until the Phase 1 director lands.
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
import { ALLOWED_MIDI_PCS, MOODS, relOfMidi, type HarmonicFrame } from "../../src/harbour/audio/music/music-clock";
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
  /** Optional per-seed seasonal weights; defaults cycle summer, spring, autumn, winter by seed index. */
  seasons?: readonly (readonly [number, number, number, number])[];
  /** Optional per-seed start hour (0–24); defaults [14, 7, 14, 14] for summer/spring/autumn/winter. */
  startHours?: readonly number[];
}

export interface ScoreSimInvariant {
  id: string;
  pass: boolean;
  detail: string;
}

export interface ScoreSimSeedReport {
  seed: number;
  date: string;
  startHour: number;
  hours: number;
  notes: number;
  foreground: number;
  moods: Record<string, number>;
  foregroundBusyShare: number;
  foregroundSilenceShare: number;
  layerBSilenceShare: number;
  longestForegroundSilenceSec: number;
  longestLayerBSilenceSec: number;
  airDuty: number;
  minHourlyAirDuty: number;
  maxHourlyAirDuty: number;
  longestAirRunSec: number;
  shelteredNotes: number;
  silkTineShare: number;
  fluteShare: number;
  hourlyForegroundNotes: number[];
  hourlySilkTineShare: number[];
  hourlyFluteShare: number[];
  peakVoices: number;
  repeats: number;
  outOfScale: number;
  fPitchClass: number;
  lowM2: number;
  firstMelodicSec: number | null;
  movements: Record<string, number>;
  voices: Record<string, number>;
  movementSilence: Record<string, MovementSilenceStats>;
  layerCNotes: number;
  layerCPerMin: number;
  layerCGestureStarts: number;
  layerCGesturePerMin: number;
  layerCWaterNotes: number;
  layerCHarmNotes: number;
  digest: string;
}

export interface MovementSilenceStats {
  seconds: number;
  runs: number;
  longestRunSec: number;
  layerBSilenceShare: number;
  bcSilenceShare: number;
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
// Per-seed start hours matching SEASONS: summer 14:00 walks noon→dusk, spring 07:00 exercises dawn, and
// autumn/winter start at 14:00 (winter stays winter), so full mode hears all four moods and seven movements.
const START_HOURS: readonly number[] = [14, 7, 14, 14];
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
const MIN_HOURLY_FG_NOTES = 60;
const AWAKENING_MAX_SEC = 3.5;
/** Below MIDI 55 (G3) two simultaneous notes a semitone apart are forbidden. */
const LOW_M2_LIMIT_MIDI = 55;
const NO_REPEAT_SEC = 3600;
/** Layer C: water-harp ripples sound 74–86; silk harmonics are written 62–81 (sounding D5–A6: 74–93). */
const LAYER_C_WATER_MIDI: readonly [number, number] = [74, 86];
const LAYER_C_HARM_WRITTEN_MIDI: readonly [number, number] = [62, 81];
/** Inside one Layer C gesture, water ripples sit 0.18–0.62 s apart and silk harmonic pairs 0.9–1.8 s apart. */
const LAYER_C_WATER_GESTURE_GAP_SEC = 0.62;
const LAYER_C_HARM_GESTURE_GAP_SEC = 1.8;
const MOVEMENT_MA_MIN_SEC = 300;
const SNOW_STILLNESS_MA_MIN = 0.72;
const EIGHT_PORTS_MA_MIN = 0.45;

const mod12 = (midi: number): number => ((Math.round(midi) % 12) + 12) % 12;
const isForbiddenPc = (midi: number): boolean => {
  const pc = mod12(midi);
  return pc === 5 || pc === 6;
};

interface IntervalCoverage {
  covered: number;
  maxGap: number;
}

/** Union coverage and longest uncovered gap of `sortedSpans` clipped to [from, to). */
function unionCoverage(sortedSpans: readonly (readonly [number, number])[], from: number, to: number): IntervalCoverage {
  let covered = 0;
  let maxGap = 0;
  let have = false;
  let curStart = 0;
  let curEnd = 0;
  for (const [rawStart, rawEnd] of sortedSpans) {
    if (rawStart >= to) break;
    if (rawEnd <= from) continue;
    const s = rawStart < from ? from : rawStart;
    const e = rawEnd > to ? to : rawEnd;
    if (e <= s) continue;
    if (!have) {
      maxGap = Math.max(maxGap, s - from);
      curStart = s;
      curEnd = e;
      have = true;
    } else if (s > curEnd) {
      covered += curEnd - curStart;
      maxGap = Math.max(maxGap, s - curEnd);
      curStart = s;
      curEnd = e;
    } else if (e > curEnd) {
      curEnd = e;
    }
  }
  if (!have) return { covered: 0, maxGap: Math.max(maxGap, to - from) };
  covered += curEnd - curStart;
  maxGap = Math.max(maxGap, to - curEnd);
  return { covered, maxGap };
}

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
  layerCIdBad: number;
  layerCRangeBad: number;
}

interface SimResult {
  seed: number;
  startHour: number;
  hours: number;
  notes: number;
  foreground: number;
  moods: Record<string, number>;
  foregroundBusyShare: number;
  foregroundSilenceShare: number;
  layerBSilenceShare: number;
  longestForegroundGapSec: number;
  longestLayerBGapSec: number;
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
  hourlyForeground: number[];
  hourlySilkTine: number[];
  hourlyFlute: number[];
  hourSpan: number[];
  peakVoices: number;
  firstMelodicSec: number | null;
  firstMelodicAwakening: boolean;
  firstAirActiveSec: number | null;
  voices: Record<string, number>;
  movements: Record<string, number>;
  movementSilence: Record<string, MovementSilenceStats>;
  layerCNotes: number;
  layerCWaterNotes: number;
  layerCHarmNotes: number;
  layerCGestureStarts: number;
  playedMovements: string[];
  cellPlays: number;
  faults: SimFaults;
  digest: string;
  serialization: string;
}

function simulate(
  seed: number,
  hours: number,
  seasons: readonly [number, number, number, number],
  startHour: number,
): SimResult {
  const horizon = hours * HOUR_SEC;
  const plays: CellPlay[] = [];
  const director = new MusicDirector(seed, [...CORE_MOVEMENTS, ...EXT_MOVEMENTS], {
    startSec: 0, onCell: (play) => plays.push(play), layerC: true,
  });
  const voices: Record<string, number> = {};
  const movements: Record<string, number> = {};
  const moods: Record<string, number> = {};
  const allNotes: ScheduledNote[] = [];
  const airTargets: ReedAirTarget[] = [];
  const frames: HarmonicFrame[] = [];
  const phraseActive: boolean[] = [];
  const nowSounding: string[] = [];
  const fgSpans: Array<[number, number]> = [];
  const fgBcSpans: Array<[number, number]> = [];
  const layerCEmitted: ScheduledNote[] = [];
  const movementRuns: Array<{ movement: string; start: number; end: number }> = [];
  const pitchSpans: Array<{ start: number; end: number; midi: number }> = [];
  const voiceEvents: Array<{ t: number; delta: number }> = [];
  const bucketCount = Math.max(1, Math.ceil(horizon / HOUR_SEC));
  const hourOn = new Array<number>(bucketCount).fill(0);
  const hourSpan = new Array<number>(bucketCount).fill(0);
  const hourForeground = new Array<number>(bucketCount).fill(0);
  const hourSilkTine = new Array<number>(bucketCount).fill(0);
  const hourFlute = new Array<number>(bucketCount).fill(0);

  let notes = 0, foreground = 0, sheltered = 0;
  let rainNotes = 0, stormNotes = 0, staleNotes = 0, rainMovementNotes = 0;
  let silkTineNotes = 0, fluteNotes = 0;
  let layerCNotes = 0, layerCWaterNotes = 0, layerCHarmNotes = 0;
  let layerCIdBad = 0, layerCRangeBad = 0;
  let outOfScaleNotes = 0, outOfScaleAir = 0, forbiddenPc = 0;
  let badRegister = 0, badVel = 0, badDur = 0, badTime = 0;
  let airOn = 0, run = 0, longestAirRunSec = 0;
  let firstMelodicSec: number | null = null;
  let firstMelodicAwakening = false;
  let firstAirActiveSec: number | null = null;

  for (let from = 0; from < horizon; from += WINDOW_SEC) {
    const to = Math.min(from + WINDOW_SEC, horizon);
    const dt = to - from;
    const state = worldAt(from, startHour, seasons);
    const res = director.poll(from, to, directorInput(state));
    moods[res.frame.mood] = (moods[res.frame.mood] ?? 0) + 1;
    const movement = res.frame.movement;
    if (movement !== null) {
      const previous = movementRuns[movementRuns.length - 1];
      if (previous && previous.movement === movement) previous.end = to;
      else movementRuns.push({ movement, start: from, end: to });
    }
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
      const claimsLayerC = n.cellId.startsWith("layer-c-");
      const exactWater = n.cellId === "layer-c-water";
      const exactHarm = n.cellId === "layer-c-harm";

      // Layer C's strict contract: every non-foreground pitched note (except the Awakening baren) is an exact
      // water-harp ripple (74–86) or an exact written silk harmonic (62–81, sounding D5–A6, orn "h").
      const exemptBaren = n.voice === "baren" && n.cellId === "baren" && n.isAwakening === true;
      if (n.isForeground && claimsLayerC) {
        layerCIdBad++;
      } else if (!n.isForeground && !exemptBaren) {
        const waterShape = exactWater && n.voice === "waterHarp";
        const harmShape = exactHarm && n.voice === "silkPluck" && n.orn === "h";
        if (waterShape) {
          if (n.midi < LAYER_C_WATER_MIDI[0] || n.midi > LAYER_C_WATER_MIDI[1]) layerCRangeBad++;
        } else if (harmShape) {
          if (n.midi < LAYER_C_HARM_WRITTEN_MIDI[0] || n.midi > LAYER_C_HARM_WRITTEN_MIDI[1]) layerCRangeBad++;
        } else {
          layerCIdBad++;
        }
      }
      if (!n.isForeground && (exactWater || exactHarm)) {
        layerCNotes++;
        if (exactWater) layerCWaterNotes++;
        else layerCHarmNotes++;
        layerCEmitted.push(n);
        fgBcSpans.push([n.t, n.t + n.dur]);
      }
      const pc = mod12(n.midi);
      if (!director.scaleAt(n.t).includes(relOfMidi(n.midi)) || !ALLOWED_MIDI_PCS.includes(pc)) outOfScaleNotes++;
      if (isForbiddenPc(n.midi)) forbiddenPc++;
      // Layer C's water-harp ripples sit in their own foreground-free register (74–86): the lead's A5 ceiling
      // governs Layer B (and Phase 2B's authored voices), not these background counter-gestures.
      if (!claimsLayerC && n.voice !== "baren" && (n.midi < 43 || n.midi > (n.orn === "h" ? HARMONIC_CEILING_MIDI : LEAD_CEILING_MIDI))) badRegister++;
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
        const noteHour = Math.min(bucketCount - 1, Math.floor(n.t / HOUR_SEC));
        hourForeground[noteHour]++;
        if (n.voice === "silkPluck" || n.voice === "feltTine") {
          silkTineNotes++;
          hourSilkTine[noteHour]++;
        }
        if (n.voice === "bambooFlute") {
          fluteNotes++;
          hourFlute[noteHour]++;
        }
        const span: [number, number] = [n.t, n.t + n.dur];
        fgSpans.push(span);
        fgBcSpans.push(span);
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

  // Sounding unions on [0, horizon]: `fg-silence-ma` uses B ∪ C (Layer B foreground + Layer C counter-gestures);
  // Layer B voice-share denominators stay separate. Also keep B-only silence for per-movement stillness laws.
  const sortSpans = (spans: Array<[number, number]>): void => {
    spans.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  };
  sortSpans(fgSpans);
  sortSpans(fgBcSpans);
  const fgB = unionCoverage(fgSpans, 0, horizon);
  const fgBC = unionCoverage(fgBcSpans, 0, horizon);
  const layerBSilenceShare = 1 - fgB.covered / horizon;
  const foregroundBusyShare = fgBC.covered / horizon;
  const foregroundSilenceShare = 1 - foregroundBusyShare;
  const longestLayerBGapSec = fgB.maxGap;
  const longestForegroundGapSec = fgBC.maxGap;

  // Per-movement silence: clip both unions cleanly to each frame.movement run before aggregating by movement.
  const movementAcc = new Map<string, {
    seconds: number; runs: number; longestRunSec: number; bCovered: number; bcCovered: number;
  }>();
  for (const run of movementRuns) {
    const length = run.end - run.start;
    if (length <= 0) continue;
    const b = unionCoverage(fgSpans, run.start, run.end);
    const bc = unionCoverage(fgBcSpans, run.start, run.end);
    const previous = movementAcc.get(run.movement);
    if (previous) {
      previous.seconds += length;
      previous.runs++;
      previous.longestRunSec = Math.max(previous.longestRunSec, length);
      previous.bCovered += b.covered;
      previous.bcCovered += bc.covered;
    } else {
      movementAcc.set(run.movement, {
        seconds: length, runs: 1, longestRunSec: length, bCovered: b.covered, bcCovered: bc.covered,
      });
    }
  }
  const movementSilence: Record<string, MovementSilenceStats> = {};
  for (const [id, acc] of movementAcc) {
    movementSilence[id] = {
      seconds: acc.seconds,
      runs: acc.runs,
      longestRunSec: acc.longestRunSec,
      layerBSilenceShare: acc.seconds > 0 ? 1 - acc.bCovered / acc.seconds : 0,
      bcSilenceShare: acc.seconds > 0 ? 1 - acc.bcCovered / acc.seconds : 0,
    };
  }

  // Layer C gesture starts (not raw note count): group each cellId per movement into bursts using the
  // planner's maximum intra-gesture spacing.
  const countGestureStarts = (cellId: string, maxGap: number): number => {
    const byKey = new Map<string, ScheduledNote[]>();
    for (const n of layerCEmitted) {
      if (n.cellId !== cellId) continue;
      const key = `${n.movement}\u0000${n.cellId}`;
      const list = byKey.get(key);
      if (list) list.push(n);
      else byKey.set(key, [n]);
    }
    let starts = 0;
    for (const list of byKey.values()) {
      list.sort((x, y) => x.t - y.t);
      let last = -Infinity;
      for (const n of list) {
        if (n.t - last > maxGap) starts++;
        last = n.t;
      }
    }
    return starts;
  };
  const layerCGestureStarts =
    countGestureStarts("layer-c-water", LAYER_C_WATER_GESTURE_GAP_SEC) +
    countGestureStarts("layer-c-harm", LAYER_C_HARM_GESTURE_GAP_SEC);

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
    seed, startHour, hours, notes, foreground, moods, foregroundBusyShare, foregroundSilenceShare,
    layerBSilenceShare, longestForegroundGapSec, longestLayerBGapSec,
    airDuty, hourlyAirDuty, minHourlyAirDuty, maxHourlyAirDuty,
    longestAirRunSec, sheltered, rainNotes, stormNotes, staleNotes, rainMovementNotes,
    silkTineShare: foreground > 0 ? silkTineNotes / foreground : 0,
    fluteShare: foreground > 0 ? fluteNotes / foreground : 0,
    silkTineNotes, fluteNotes,
    hourlyForeground: hourForeground, hourlySilkTine: hourSilkTine, hourlyFlute: hourFlute, hourSpan,
    peakVoices, firstMelodicSec, firstMelodicAwakening, firstAirActiveSec,
    voices, movements, movementSilence, cellPlays: plays.length,
    layerCNotes, layerCWaterNotes, layerCHarmNotes, layerCGestureStarts,
    playedMovements: [...new Set(plays.map((p) => p.movement))],
    faults: {
      outOfScaleNotes, outOfScaleAir, forbiddenPc, lowM2, badRegister, badVel, badDur, badTime, repeats,
      layerCIdBad, layerCRangeBad,
    },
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
    layerCIdBad: 0, layerCRangeBad: 0,
  };
  let totalNotes = 0, totalForeground = 0, totalSilkTine = 0, totalFlute = 0;
  let totalSheltered = 0, totalRain = 0, totalStorm = 0, totalStale = 0, totalRainMovement = 0;
  let totalCellPlays = 0, maxPeakVoices = 0, maxAirRun = 0;
  let totalLayerC = 0, totalLayerCGestures = 0;
  const playedMovements = new Set<string>();
  const heardMoods = new Set<string>();
  const movementTotals = new Map<string, {
    seconds: number; runs: number; longestRunSec: number; bSilentSec: number; bcSilentSec: number;
  }>();
  const hourlySilkTineFailures: Array<{ date: string; hour: number; foreground: number; share: number }> = [];
  const hourlyFluteFailures: Array<{ date: string; hour: number; foreground: number; share: number }> = [];
  let qualifiedHours = 0;
  let minHourlySilkTine = Infinity, maxHourlySilkTine = -Infinity;
  let minHourlySilkTineAt = "", maxHourlySilkTineAt = "";
  let minHourlyFlute = Infinity, maxHourlyFlute = -Infinity;
  let minHourlyFluteAt = "", maxHourlyFluteAt = "";
  let deterministicFails = 0, awakeningFails = 0;
  let fgSilenceViolations = 0, airDutyViolations = 0;
  let minSilence = Infinity, maxSilence = -Infinity, maxFgGap = 0;
  let minBSilence = Infinity, maxBSilence = -Infinity, maxLayerBGap = 0;
  let minHourly = Infinity, maxHourly = -Infinity, minOverall = Infinity, maxOverall = -Infinity;

  seeds.forEach((date, i) => {
    const seed = daySeed(date);
    const seasons = options.seasons?.[i] ?? SEASONS[i % SEASONS.length]!;
    const startHour = options.startHours?.[i] ?? START_HOURS[i % START_HOURS.length]!;
    if (!Number.isFinite(startHour)) throw new RangeError("score-sim: startHours must be finite numbers");
    const sim = simulate(seed, hours, seasons, startHour);
    const replay = simulate(seed, hours, seasons, startHour);
    if (sim.serialization !== replay.serialization || sim.digest !== replay.digest || sim.notes !== replay.notes) {
      deterministicFails++;
    }

    // Per-seed raw gates
    if (!(sim.foregroundSilenceShare >= FG_SILENCE_RANGE[0] && sim.foregroundSilenceShare <= FG_SILENCE_RANGE[1])) {
      fgSilenceViolations++;
    }
    if (!(sim.longestForegroundGapSec <= FG_MAX_GAP_SEC)) fgSilenceViolations++;
    if (!(sim.longestLayerBGapSec <= FG_MAX_GAP_SEC)) fgSilenceViolations++;
    for (const duty of [...sim.hourlyAirDuty, sim.airDuty]) {
      if (!(duty >= AIR_DUTY_RANGE[0] && duty <= AIR_DUTY_RANGE[1])) airDutyViolations++;
    }
    if (!(sim.longestAirRunSec <= AIR_RUN_HARD_MAX_SEC)) airDutyViolations++;
    if (!(sim.firstMelodicSec !== null && sim.firstMelodicSec <= AWAKENING_MAX_SEC && sim.firstMelodicAwakening)) {
      awakeningFails++;
    }

    // Complete-hour Layer B balance: each full 3600 s hour with ≥ 60 foreground notes must pass both shares.
    const dateText = formatDate(date);
    for (let h = 0; h < sim.hourSpan.length; h++) {
      if (!(sim.hourSpan[h] >= HOUR_SEC - 1e-6)) continue;
      const fg = sim.hourlyForeground[h];
      if (fg < MIN_HOURLY_FG_NOTES) continue;
      qualifiedHours++;
      const silkShare = sim.hourlySilkTine[h] / fg;
      const fluteShare = sim.hourlyFlute[h] / fg;
      const label = `${dateText} hour ${h} (${fg} fg notes)`;
      if (silkShare < minHourlySilkTine) { minHourlySilkTine = silkShare; minHourlySilkTineAt = label; }
      if (silkShare > maxHourlySilkTine) { maxHourlySilkTine = silkShare; maxHourlySilkTineAt = label; }
      if (fluteShare < minHourlyFlute) { minHourlyFlute = fluteShare; minHourlyFluteAt = label; }
      if (fluteShare > maxHourlyFlute) { maxHourlyFlute = fluteShare; maxHourlyFluteAt = label; }
      if (silkShare < SILK_TINE_MIN) {
        hourlySilkTineFailures.push({ date: dateText, hour: h, foreground: fg, share: silkShare });
      }
      if (fluteShare < FLUTE_RANGE[0] || fluteShare > FLUTE_RANGE[1]) {
        hourlyFluteFailures.push({ date: dateText, hour: h, foreground: fg, share: fluteShare });
      }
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
    totalLayerCGestures += sim.layerCGestureStarts;
    for (const id of sim.playedMovements) playedMovements.add(id);
    for (const mood of Object.keys(sim.moods)) heardMoods.add(mood);
    for (const [id, stat] of Object.entries(sim.movementSilence)) {
      const total = movementTotals.get(id) ?? {
        seconds: 0, runs: 0, longestRunSec: 0, bSilentSec: 0, bcSilentSec: 0,
      };
      total.seconds += stat.seconds;
      total.runs += stat.runs;
      total.longestRunSec = Math.max(total.longestRunSec, stat.longestRunSec);
      total.bSilentSec += stat.layerBSilenceShare * stat.seconds;
      total.bcSilentSec += stat.bcSilenceShare * stat.seconds;
      movementTotals.set(id, total);
    }
    maxPeakVoices = Math.max(maxPeakVoices, sim.peakVoices);
    maxAirRun = Math.max(maxAirRun, sim.longestAirRunSec);
    maxFgGap = Math.max(maxFgGap, sim.longestForegroundGapSec);
    maxLayerBGap = Math.max(maxLayerBGap, sim.longestLayerBGapSec);
    minSilence = Math.min(minSilence, sim.foregroundSilenceShare);
    maxSilence = Math.max(maxSilence, sim.foregroundSilenceShare);
    minBSilence = Math.min(minBSilence, sim.layerBSilenceShare);
    maxBSilence = Math.max(maxBSilence, sim.layerBSilenceShare);
    minHourly = Math.min(minHourly, sim.minHourlyAirDuty);
    maxHourly = Math.max(maxHourly, sim.maxHourlyAirDuty);
    minOverall = Math.min(minOverall, sim.airDuty);
    maxOverall = Math.max(maxOverall, sim.airDuty);
    for (const key of Object.keys(faultTotals) as Array<keyof SimFaults>) faultTotals[key] += sim.faults[key];

    const movementReports: Record<string, MovementSilenceStats> = {};
    for (const [id, stat] of Object.entries(sim.movementSilence)) {
      movementReports[id] = {
        seconds: r1(stat.seconds),
        runs: stat.runs,
        longestRunSec: r1(stat.longestRunSec),
        layerBSilenceShare: r3(stat.layerBSilenceShare),
        bcSilenceShare: r3(stat.bcSilenceShare),
      };
    }
    reports.push({
      seed, date: dateText, startHour, hours, notes: sim.notes, foreground: sim.foreground, moods: sim.moods,
      foregroundBusyShare: r3(sim.foregroundBusyShare), foregroundSilenceShare: r3(sim.foregroundSilenceShare),
      layerBSilenceShare: r3(sim.layerBSilenceShare),
      longestForegroundSilenceSec: r1(sim.longestForegroundGapSec),
      longestLayerBSilenceSec: r1(sim.longestLayerBGapSec), airDuty: r3(sim.airDuty),
      minHourlyAirDuty: r3(sim.minHourlyAirDuty), maxHourlyAirDuty: r3(sim.maxHourlyAirDuty),
      longestAirRunSec: sim.longestAirRunSec, shelteredNotes: sim.sheltered,
      silkTineShare: r3(sim.silkTineShare), fluteShare: r3(sim.fluteShare), peakVoices: sim.peakVoices,
      hourlyForegroundNotes: [...sim.hourlyForeground],
      hourlySilkTineShare: sim.hourlyForeground.map((fg, h) => (fg > 0 ? r3(sim.hourlySilkTine[h] / fg) : 0)),
      hourlyFluteShare: sim.hourlyForeground.map((fg, h) => (fg > 0 ? r3(sim.hourlyFlute[h] / fg) : 0)),
      repeats: sim.faults.repeats, outOfScale: sim.faults.outOfScaleNotes + sim.faults.outOfScaleAir,
      fPitchClass: sim.faults.forbiddenPc, lowM2: sim.faults.lowM2, firstMelodicSec: sim.firstMelodicSec,
      movements: sim.movements, voices: sim.voices, movementSilence: movementReports,
      layerCNotes: sim.layerCNotes, layerCPerMin: sim.layerCNotes / (hours * 60),
      layerCGestureStarts: sim.layerCGestureStarts,
      layerCGesturePerMin: sim.layerCGestureStarts / (hours * 60),
      layerCWaterNotes: sim.layerCWaterNotes, layerCHarmNotes: sim.layerCHarmNotes,
      digest: sim.digest,
    });
  });

  const silkTineShare = totalForeground > 0 ? totalSilkTine / totalForeground : 0;
  const fluteShare = totalForeground > 0 ? totalFlute / totalForeground : 0;
  const layerCPerMin = totalLayerC / (seeds.length * hours * 60);
  const layerCGesturePerMin = totalLayerCGestures / (seeds.length * hours * 60);
  const onScaleEvents = faultTotals.outOfScaleNotes + faultTotals.outOfScaleAir;
  const hourFailures = (failures: typeof hourlyFluteFailures): string =>
    failures.map((v) => `${v.date} h${v.hour} = ${(v.share * 100).toFixed(2)} % (${v.foreground} fg notes)`).join("; ");
  const hourlySilkTineDetail = qualifiedHours === 0
    ? `no complete hour reached ${MIN_HOURLY_FG_NOTES} fg notes`
    : hourlySilkTineFailures.length > 0
      ? `${hourlySilkTineFailures.length}/${qualifiedHours} complete hours FAILED: ${hourFailures(hourlySilkTineFailures)}`
      : `${qualifiedHours} complete hours (≥ ${MIN_HOURLY_FG_NOTES} fg notes) all ≥ 70 %; min ${pct(minHourlySilkTine)} at ${minHourlySilkTineAt}, max ${pct(maxHourlySilkTine)} at ${maxHourlySilkTineAt}`;
  const hourlyFluteDetail = qualifiedHours === 0
    ? `no complete hour reached ${MIN_HOURLY_FG_NOTES} fg notes`
    : hourlyFluteFailures.length > 0
      ? `${hourlyFluteFailures.length}/${qualifiedHours} complete hours FAILED: ${hourFailures(hourlyFluteFailures)}`
      : `${qualifiedHours} complete hours (≥ ${MIN_HOURLY_FG_NOTES} fg notes) all 5–15 %; min ${(minHourlyFlute * 100).toFixed(2)} % at ${minHourlyFluteAt}, max ${(maxHourlyFlute * 100).toFixed(2)} % at ${maxHourlyFluteAt}`;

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
      detail: `foreground B ∪ C silence ${pct(minSilence)}–${pct(maxSilence)} (45–75 %), max B ∪ C gap ${maxFgGap.toFixed(1)} s; B-only silence ${pct(minBSilence)}–${pct(maxBSilence)}, max B gap ${maxLayerBGap.toFixed(1)} s (≤ ${FG_MAX_GAP_SEC} s)`,
    },
    {
      id: "air-duty", pass: airDutyViolations === 0,
      detail: `air duty hourly ${pct(minHourly)}–${pct(maxHourly)}, overall ${pct(minOverall)}–${pct(maxOverall)} (50–65 %); longest unbroken ${maxAirRun} s (≤ ${AIR_RUN_HARD_MAX_SEC} s)`,
    },
    {
      id: "silk-tine-share", pass: silkTineShare >= SILK_TINE_MIN && hourlySilkTineFailures.length === 0,
      detail: `silk + tine ${pct(silkTineShare)} of ${totalForeground} foreground notes globally (≥ 70 %); ${hourlySilkTineDetail}`,
    },
    {
      id: "flute-share", pass: fluteShare >= FLUTE_RANGE[0] && fluteShare <= FLUTE_RANGE[1] && hourlyFluteFailures.length === 0,
      detail: `bamboo flute ${(fluteShare * 100).toFixed(2)} % of ${totalForeground} foreground notes globally (5–15 %); ${hourlyFluteDetail}`,
    },
    {
      id: "no-repeat-60m", pass: faultTotals.repeats === 0,
      detail: `${faultTotals.repeats} (movement, cell, variant) repeats within ${NO_REPEAT_SEC} s across ${totalCellPlays} cell plays`,
    },
    {
      id: "voice-cap", pass: maxPeakVoices <= MUSIC_POLYPHONY,
      detail: `peak ${maxPeakVoices} simultaneous pitched music voices (MUSIC_POLYPHONY ${MUSIC_POLYPHONY}, VOICE_CAP ${VOICE_CAP})`,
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
      pass: faultTotals.badRegister === 0 && faultTotals.layerCIdBad === 0 && faultTotals.layerCRangeBad === 0
        && faultTotals.badVel === 0 && faultTotals.badDur === 0,
      detail: `register=${faultTotals.badRegister} layerCId=${faultTotals.layerCIdBad} layerCMidi=${faultTotals.layerCRangeBad} vel=${faultTotals.badVel} dur=${faultTotals.badDur}`,
    },
    {
      id: "time-sane", pass: faultTotals.badTime === 0,
      detail: `${faultTotals.badTime} notes outside their poll window`,
    },
    {
      id: "layer-c-grounded",
      pass: faultTotals.layerCIdBad === 0 && faultTotals.layerCRangeBad === 0 && layerCPerMin >= 1.5 && layerCPerMin <= 18.0,
      detail: `${totalLayerC} Layer C notes (${layerCPerMin.toFixed(2)} notes/min, 1.5–18.0/min; ${totalLayerCGestures} gestures = ${layerCGesturePerMin.toFixed(2)} starts/min), ${faultTotals.layerCIdBad} id/voice/orn violations, ${faultTotals.layerCRangeBad} written-MIDI-range violations`,
    },
  ];
  if (!fast) {
    const missingMoods = MOODS.filter((mood) => !heardMoods.has(mood));
    invariants.push({
      id: "all-moods-heard", pass: missingMoods.length === 0,
      detail: `${MOODS.length - missingMoods.length}/${MOODS.length} moods heard in frame.mood${missingMoods.length ? `; missing: ${missingMoods.join(", ")}` : ""}`,
    });
    const ids = [...CORE_MOVEMENTS, ...EXT_MOVEMENTS].map((m) => m.id);
    const missing = ids.filter((id) => !playedMovements.has(id));
    invariants.push({
      id: "all-movements-heard", pass: missing.length === 0,
      detail: `${ids.length - missing.length}/${ids.length} movements heard${missing.length ? `; missing: ${missing.join(", ")}` : ""}`,
    });
    const movementGate = (id: string, minLayerBSilence: number): ScoreSimInvariant => {
      const total = movementTotals.get(id);
      const seconds = total?.seconds ?? 0;
      const bShare = total && seconds > 0 ? total.bSilentSec / seconds : 0;
      const bcShare = total && seconds > 0 ? total.bcSilentSec / seconds : 0;
      const enough = total !== undefined && seconds >= MOVEMENT_MA_MIN_SEC;
      return {
        id: `${id}-ma`,
        pass: enough && bShare >= minLayerBSilence,
        detail: `${id} ${seconds.toFixed(0)} s across ${total?.runs ?? 0} runs (longest ${(total?.longestRunSec ?? 0).toFixed(0)} s; need ≥ ${MOVEMENT_MA_MIN_SEC} s): B-only silence ${pct(bShare)} (≥ ${pct(minLayerBSilence)}), B ∪ C ${pct(bcShare)}`,
      };
    };
    invariants.push(movementGate("snow-stillness", SNOW_STILLNESS_MA_MIN));
    invariants.push(movementGate("eight-ports", EIGHT_PORTS_MA_MIN));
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
      const hourlySilk = [Math.min(...r.hourlySilkTineShare), Math.max(...r.hourlySilkTineShare)];
      const hourlyFlute = [Math.min(...r.hourlyFluteShare), Math.max(...r.hourlyFluteShare)];
      console.log(`  ${r.date} (start ${String(r.startHour).padStart(2, "0")}:00): ${r.notes} notes, fg B ∪ C silence ${(r.foregroundSilenceShare * 100).toFixed(1)} % (B-only ${(r.layerBSilenceShare * 100).toFixed(1)} %), longest fg gap ${r.longestForegroundSilenceSec} s, air duty ${(r.airDuty * 100).toFixed(1)} % (hourly ${(r.minHourlyAirDuty * 100).toFixed(1)}–${(r.maxHourlyAirDuty * 100).toFixed(1)} %), silk+tine ${(r.silkTineShare * 100).toFixed(1)} % (hourly ${(hourlySilk[0] * 100).toFixed(1)}–${(hourlySilk[1] * 100).toFixed(1)} %), flute ${(r.fluteShare * 100).toFixed(2)} % (hourly ${(hourlyFlute[0] * 100).toFixed(2)}–${(hourlyFlute[1] * 100).toFixed(2)} %), Layer C ${r.layerCNotes} notes (${r.layerCPerMin.toFixed(2)}/min; ${r.layerCGestureStarts} gestures = ${r.layerCGesturePerMin.toFixed(2)}/min), peak ${r.peakVoices}`);
    }
    console.log(`→ ${cli.out}`);
  }
  process.exitCode = result.pass ? 0 : 1;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  await main();
}
