/**
 * Deterministic p4-garden score simulator. Drive the pure director in consecutive one-second windows,
 * sampling four seasons, rain and stale readings. Check each note against its onset chord and chapter key,
 * then sweep overlapping spans for low seconds, polyphony, air duty and breathing room in the lead.
 *   tsx scripts/audio/score-sim.mts [--fast] [--out outputs/audio/score-sim.json] [--json]
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { VOICE_CAP } from "../../src/harbour/audio/engine/mix";
import { daySeed, directorInput, type MusicStateInput } from "../../src/harbour/audio/music";
import { MusicDirector, type CellPlay } from "../../src/harbour/audio/music/music-director";
import { CORE_MOVEMENTS } from "../../src/harbour/audio/music/movements-core";
import { EXT_MOVEMENTS } from "../../src/harbour/audio/music/movements-ext";
import { isChordTone, isInKeyScale, MOODS, type HarmonicFrame } from "../../src/harbour/audio/music/music-clock";
import { AIR_DUTY_BAND, MUSIC_POLYPHONY } from "../../src/harbour/audio/music/sequencer";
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
  /** Determinism replay mode: `true` replays every seed (default in full/CLI mode), `"first"` replays seed 0 only (default in fast mode), `false` skips replays. */
  replay?: boolean | "first";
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
  fluteNoteShare: number;
  tonics: number[];
  chordSymbols: string[];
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
  stage: "p4-garden";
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
const FG_SILENCE_RANGE: readonly [number, number] = [0.15, 0.70];
const FG_MAX_GAP_SEC = 12;
const LEAD_MIN = 0.75;
const FLUTE_RANGE: readonly [number, number] = [0.20, 0.58];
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
const SNOW_STILLNESS_MA_MIN = 0.40;
const EIGHT_PORTS_MA_MIN = 0.20;

const mod12 = (midi: number): number => ((Math.round(midi) % 12) + 12) % 12;
const isLegacyThird = (midi: number): boolean => {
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

interface SimFaults {
  outOfScaleNotes: number;
  outOfScaleAir: number;
  legacyThirdCount: number;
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
  fluteNoteShare: number;
  tonics: number[];
  chordSymbols: string[];
  silkTineNotes: number;
  fluteNotes: number;
  leadSeconds: number;
  fluteSeconds: number;
  hourlyForeground: number[];
  hourlySilkTine: number[];
  hourlyFlute: number[];
  hourSpan: number[];
  peakVoices: number;
  firstMelodicSec: number | null;
  firstMelodicAwakening: boolean;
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
  const tonics = new Set<number>();
  const chordSymbols = new Set<string>();
  const voices: Record<string, number> = {};
  const movements: Record<string, number> = {};
  const moods: Record<string, number> = {};
  const allNotes: ScheduledNote[] = [];
  const airTargets: ReedAirTarget[] = [];
  // Serialize each immutable chapter key once, including its full progression catalogue.
  const keys = new Map<NonNullable<HarmonicFrame["key"]>, number>();
  const frames: (Omit<HarmonicFrame, "key"> & { key?: number })[] = [];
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
  let silkTineNotes = 0, fluteNotes = 0, leadSeconds = 0, fluteSeconds = 0;
  let layerCNotes = 0, layerCWaterNotes = 0, layerCHarmNotes = 0;
  let layerCIdBad = 0, layerCRangeBad = 0;
  let outOfScaleNotes = 0, outOfScaleAir = 0, legacyThirdCount = 0;
  let badRegister = 0, badVel = 0, badDur = 0, badTime = 0;
  let airOn = 0, run = 0, longestAirRunSec = 0;
  let firstMelodicSec: number | null = null;
  let firstMelodicAwakening = false;

  for (let from = 0; from < horizon; from += WINDOW_SEC) {
    const to = Math.min(from + WINDOW_SEC, horizon);
    const dt = to - from;
    const state = worldAt(from, startHour, seasons);
    const res = director.poll(from, to, directorInput(state));
    moods[res.frame.mood] = (moods[res.frame.mood] ?? 0) + 1;
    tonics.add(res.frame.tonicMidiPc);
    if (res.frame.chord) chordSymbols.add(res.frame.chord.symbol);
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
    } else {
      run = 0;
    }
    airTargets.push(res.air);
    const { key: chapterKey, ...frame } = res.frame;
    if (chapterKey && !keys.has(chapterKey)) keys.set(chapterKey, keys.size);
    frames.push(chapterKey ? { ...frame, key: keys.get(chapterKey)! } : frame);
    phraseActive.push(res.phraseActive);
    nowSounding.push(res.nowSounding);

    for (const midi of res.air.midis) {
      if (!res.air.active) continue;
      if (isLegacyThird(midi)) legacyThirdCount++;
      const { tonicMidiPc, scale, chord } = res.frame;
      if (!isInKeyScale(midi, tonicMidiPc, scale) && !(chord && isChordTone(midi, chord))) outOfScaleAir++;
      pitchSpans.push({ start: from, end: to, midi });
    }

    for (const n of res.notes) {
      notes++;
      allNotes.push(n);
      const exactWater = n.cellId === "layer-c-water";
      const exactHarm = n.cellId === "layer-c-harm";
      const baren = n.voice === "baren" && n.cellId === "baren" && n.isAwakening === true;
      const awakeningAux = n.isAwakening === true && ((n.cellId === "hanko-pad" && n.layer === "A") || (n.cellId === "hanko-echo" && n.layer === "C"));
      const bass = n.layer === "bass" && n.cellId === "bass-drone" && n.voice === "warmBass";
      const accomp = n.layer === "B1" && n.cellId === "b1-accomp" && (n.voice === "feltTine" || n.voice === "silkPluck");
      if (n.isForeground) {
        if (n.layer !== "B2" || n.cellId.startsWith("layer-c-")) layerCIdBad++;
        const sounding = n.midi + (n.orn === "h" ? 12 : 0);
        if (n.midi < 43 || sounding > (n.orn === "h" ? HARMONIC_CEILING_MIDI : LEAD_CEILING_MIDI)) badRegister++;
      } else if (bass) {
        if (n.midi < 38 || n.midi > 55) badRegister++;
      } else if (accomp) {
        if (n.midi < 48 || n.midi > 81) badRegister++;
      } else if (awakeningAux) {
        const sounding = n.midi + (n.orn === "h" ? 12 : 0);
        if (n.midi < 43 || sounding > (n.orn === "h" ? HARMONIC_CEILING_MIDI : LEAD_CEILING_MIDI)) badRegister++;
      } else if (!baren) {
        const water = exactWater && n.voice === "waterHarp" && n.orn === undefined;
        const harm = exactHarm && n.voice === "silkPluck" && n.orn === "h";
        if (n.layer !== "C" || !(water || harm)) layerCIdBad++;
        else {
          const [lo, hi] = water ? LAYER_C_WATER_MIDI : LAYER_C_HARM_WRITTEN_MIDI;
          if (n.midi < lo || n.midi > hi) layerCRangeBad++;
          layerCNotes++;
          if (water) layerCWaterNotes++;
          else layerCHarmNotes++;
          layerCEmitted.push(n);
        }
      }
      if (accomp || n.layer === "C") fgBcSpans.push([n.t, n.t + n.dur]);
      if (!baren) {
        const key = director.keyAt(n.t);
        const chord = director.chordAt(n.t);
        if (!isInKeyScale(n.midi, key.tonicMidiPc, key.scale) && !(chord && isChordTone(n.midi, chord))) outOfScaleNotes++;
        if (isLegacyThird(n.midi)) legacyThirdCount++;
      }
      if (!(n.vel > 0 && n.vel <= 1)) badVel++;
      if (!(n.dur > 0 && n.dur < 60)) badDur++;
      if (!(n.t >= from && n.t < to)) badTime++;
      if ((state.rain ?? 0) >= 0.12) rainNotes++;
      if ((state.storm ?? 0) >= 0.45) stormNotes++;
      if (state.stale) staleNotes++;
      if ((state.rain ?? 0) >= 0.12 || (state.storm ?? 0) >= 0.45 || state.stale) sheltered++;
      if (n.movement === "rain-stone-garden") rainMovementNotes++;
      if (n.layer === "B2" && n.isForeground) {
        foreground++;
        const seconds = Math.min(n.dur, horizon - n.t);
        leadSeconds += seconds;
        const noteHour = Math.min(bucketCount - 1, Math.floor(n.t / HOUR_SEC));
        hourForeground[noteHour]++;
        if (n.voice === "silkPluck" || n.voice === "feltTine") {
          silkTineNotes++;
          hourSilkTine[noteHour]++;
        }
        if (n.voice === "bambooFlute") {
          fluteNotes++;
          fluteSeconds += seconds;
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
      if (n.voice !== "baren") {
        // bass-drone adds a 450 ms equal-power release tail inside triggerWarmBass.
        const endAt = n.t + n.dur + (bass ? 0.45 : 0);
        pitchSpans.push({ start: n.t, end: endAt, midi: n.midi });
        voiceEvents.push({ t: n.t, delta: 1 }, { t: endAt, delta: -1 });
      }
      voices[n.voice] = (voices[n.voice] ?? 0) + 1;
      movements[n.movement] = (movements[n.movement] ?? 0) + 1;
    }
  }

  // Track the solo line separately from the union of accompaniment, solo and counter-gestures.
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

  const serialization = JSON.stringify({ notes: allNotes, cellPlays: plays, airTargets, keys: [...keys.keys()], frames, phraseActive, nowSounding });
  const digest = createHash("sha256").update(serialization).digest("hex");
  return {
    seed, startHour, hours, notes, foreground, moods, foregroundBusyShare, foregroundSilenceShare,
    layerBSilenceShare, longestForegroundGapSec, longestLayerBGapSec,
    airDuty, hourlyAirDuty, minHourlyAirDuty, maxHourlyAirDuty,
    longestAirRunSec, sheltered, rainNotes, stormNotes, staleNotes, rainMovementNotes,
    silkTineShare: foreground > 0 ? silkTineNotes / foreground : 0,
    fluteShare: leadSeconds > 0 ? fluteSeconds / leadSeconds : 0,
    fluteNoteShare: foreground > 0 ? fluteNotes / foreground : 0,
    leadSeconds, fluteSeconds, tonics: [...tonics], chordSymbols: [...chordSymbols],
    silkTineNotes, fluteNotes,
    hourlyForeground: hourForeground, hourlySilkTine: hourSilkTine, hourlyFlute: hourFlute, hourSpan,
    peakVoices, firstMelodicSec, firstMelodicAwakening,
    voices, movements, movementSilence, cellPlays: plays.length,
    layerCNotes, layerCWaterNotes, layerCHarmNotes, layerCGestureStarts,
    playedMovements: [...new Set(plays.map((p) => p.movement))],
    faults: {
      outOfScaleNotes, outOfScaleAir, legacyThirdCount, lowM2, badRegister, badVel, badDur, badTime, repeats,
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
  const replayMode = options.replay ?? (fast ? "first" : true);
  const hours = options.hours ?? (fast ? 4 : 8);
  if (!Number.isFinite(hours) || hours <= 0) throw new RangeError("score-sim: hours must be a positive finite number");
  const seeds = options.seeds && options.seeds.length > 0 ? [...options.seeds] : buildSeeds(fast ? 2 : 4);
  const reports: ScoreSimSeedReport[] = [];
  const faultTotals: SimFaults = {
    outOfScaleNotes: 0, outOfScaleAir: 0, legacyThirdCount: 0, lowM2: 0,
    badRegister: 0, badVel: 0, badDur: 0, badTime: 0, repeats: 0,
    layerCIdBad: 0, layerCRangeBad: 0,
  };
  let totalNotes = 0, totalForeground = 0, totalSilkTine = 0, totalFlute = 0;
  let totalLeadSec = 0, totalFluteSec = 0;
  const tonics = new Set<number>(), chords = new Set<string>();
  let totalSheltered = 0, totalRain = 0, totalStorm = 0, totalStale = 0, totalRainMovement = 0;
  let totalCellPlays = 0, maxPeakVoices = 0, maxAirRun = 0;
  let totalLayerC = 0, totalLayerCGestures = 0;
  const playedMovements = new Set<string>();
  const heardMoods = new Set<string>();
  const movementTotals = new Map<string, {
    seconds: number; runs: number; longestRunSec: number; bSilentSec: number; bcSilentSec: number;
  }>();
  let deterministicFails = 0, replayedSeeds = 0, awakeningFails = 0;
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
    if (replayMode === true || (replayMode === "first" && i === 0)) {
      const replay = simulate(seed, hours, seasons, startHour);
      replayedSeeds++;
      if (sim.serialization !== replay.serialization || sim.digest !== replay.digest || sim.notes !== replay.notes) {
        deterministicFails++;
      }
    }

    // Per-seed raw gates
    if (!(sim.layerBSilenceShare >= FG_SILENCE_RANGE[0] && sim.layerBSilenceShare <= FG_SILENCE_RANGE[1])) {
      fgSilenceViolations++;
    }
    if (!(sim.longestForegroundGapSec <= FG_MAX_GAP_SEC)) fgSilenceViolations++;
    for (const duty of [...sim.hourlyAirDuty, sim.airDuty]) {
      if (!(duty >= AIR_DUTY_BAND[0] && duty <= AIR_DUTY_BAND[1])) airDutyViolations++;
    }
    if (!(sim.firstMelodicSec !== null && sim.firstMelodicSec <= AWAKENING_MAX_SEC && sim.firstMelodicAwakening)) {
      awakeningFails++;
    }

    const dateText = formatDate(date);
    totalLeadSec += sim.leadSeconds;
    totalFluteSec += sim.fluteSeconds;
    for (const tonic of sim.tonics) tonics.add(tonic);
    for (const symbol of sim.chordSymbols) chords.add(symbol);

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
      fluteNoteShare: r3(sim.fluteNoteShare), tonics: sim.tonics, chordSymbols: sim.chordSymbols,
      hourlyForegroundNotes: [...sim.hourlyForeground],
      hourlySilkTineShare: sim.hourlyForeground.map((fg, h) => (fg > 0 ? r3(sim.hourlySilkTine[h] / fg) : 0)),
      hourlyFluteShare: sim.hourlyForeground.map((fg, h) => (fg > 0 ? r3(sim.hourlyFlute[h] / fg) : 0)),
      repeats: sim.faults.repeats, outOfScale: sim.faults.outOfScaleNotes + sim.faults.outOfScaleAir,
      fPitchClass: sim.faults.legacyThirdCount, lowM2: sim.faults.lowM2, firstMelodicSec: sim.firstMelodicSec,
      movements: sim.movements, voices: sim.voices, movementSilence: movementReports,
      layerCNotes: sim.layerCNotes, layerCPerMin: sim.layerCNotes / (hours * 60),
      layerCGestureStarts: sim.layerCGestureStarts,
      layerCGesturePerMin: sim.layerCGestureStarts / (hours * 60),
      layerCWaterNotes: sim.layerCWaterNotes, layerCHarmNotes: sim.layerCHarmNotes,
      digest: sim.digest,
    });
  });

  const leadShare = totalForeground > 0 ? (totalSilkTine + totalFlute) / totalForeground : 0;
  const fluteShare = totalLeadSec > 0 ? totalFluteSec / totalLeadSec : 0;
  const fluteNoteShare = totalForeground > 0 ? totalFlute / totalForeground : 0;
  const layerCPerMin = totalLayerC / (seeds.length * hours * 60);
  const layerCGesturePerMin = totalLayerCGestures / (seeds.length * hours * 60);
  const onScaleEvents = faultTotals.outOfScaleNotes + faultTotals.outOfScaleAir;
  const minTonics = fast ? 2 : 4, minChords = fast ? 6 : 12;
  const invariants: ScoreSimInvariant[] = [
    {
      id: "on-key-or-chord", pass: onScaleEvents === 0,
      detail: `${onScaleEvents} events outside the key and chord (${faultTotals.outOfScaleNotes} notes, ${faultTotals.outOfScaleAir} active air) across ${totalNotes} notes`,
    },
    {
      id: "harmonic-variety", pass: tonics.size >= minTonics && chords.size >= minChords,
      detail: `${tonics.size} chapter tonics (≥ ${minTonics}), ${chords.size} chord symbols (≥ ${minChords})`,
    },
    {
      id: "no-low-m2", pass: faultTotals.lowM2 === 0,
      detail: `${faultTotals.lowM2} simultaneous minor seconds below MIDI ${LOW_M2_LIMIT_MIDI} (G3) across notes and active air`,
    },
    {
      id: "fg-silence-ma", pass: fgSilenceViolations === 0,
      detail: `B2 silence ${pct(minBSilence)}–${pct(maxBSilence)} (15–70 %), max B2 gap ${maxLayerBGap.toFixed(1)} s, B1 ∪ B2 ∪ C silence ${pct(minSilence)}–${pct(maxSilence)}, max combined gap ${maxFgGap.toFixed(1)} s (≤ ${FG_MAX_GAP_SEC} s)`,
    },
    {
      id: "air-duty", pass: airDutyViolations === 0,
      detail: `air duty hourly ${pct(minHourly)}–${pct(maxHourly)}, overall ${pct(minOverall)}–${pct(maxOverall)} (95–100 %), longest unbroken ${maxAirRun} s`,
    },
    {
      id: "lead-balance", pass: leadShare >= LEAD_MIN,
      detail: `silk + tine + flute ${pct(leadShare)} of ${totalForeground} B2 notes (≥ 75 %)`,
    },
    {
      id: "flute-share", pass: fast || (fluteShare >= FLUTE_RANGE[0] && fluteShare <= FLUTE_RANGE[1]),
      detail: `bamboo flute ${pct(fluteShare)} of B2 sounding duration (20–58 % in full mode), ${pct(fluteNoteShare)} of B2 notes`,
    },
    {
      id: "no-repeat-60m", pass: faultTotals.repeats === 0,
      detail: `${faultTotals.repeats} (movement, cell, variant) repeats within ${NO_REPEAT_SEC} s across ${totalCellPlays} cell plays`,
    },
    {
      id: "voice-cap", pass: maxPeakVoices <= MUSIC_POLYPHONY,
      detail: `peak ${maxPeakVoices} simultaneous pitched music voices (MUSIC_POLYPHONY ${MUSIC_POLYPHONY}, VOICE_CAP ${VOICE_CAP})`,
    },
    // Only a run that replayed seeds can vouch for determinism: `replay: false` omits the law rather than pass it vacuously.
    ...(replayedSeeds > 0 ? [{
      id: "deterministic", pass: deterministicFails === 0,
      detail: `${deterministicFails}/${replayedSeeds} seed replays differed (exact JSON of notes, cell plays, air targets, frames and phrases)`,
    }] : []),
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
      pass: faultTotals.layerCIdBad === 0 && faultTotals.layerCRangeBad === 0 && layerCPerMin >= 0.4 && layerCPerMin <= 12.0,
      detail: `${totalLayerC} Layer C notes (${layerCPerMin.toFixed(2)} notes/min, 0.4–12.0/min; ${totalLayerCGestures} gestures = ${layerCGesturePerMin.toFixed(2)} starts/min), ${faultTotals.layerCIdBad} id/voice/orn violations, ${faultTotals.layerCRangeBad} written-MIDI-range violations`,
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
        detail: `${id} ${seconds.toFixed(0)} s across ${total?.runs ?? 0} runs (longest ${(total?.longestRunSec ?? 0).toFixed(0)} s; need ≥ ${MOVEMENT_MA_MIN_SEC} s): B2 silence ${pct(bShare)} (≥ ${pct(minLayerBSilence)}), B1 ∪ B2 ∪ C ${pct(bcShare)}`,
      };
    };
    invariants.push(movementGate("snow-stillness", SNOW_STILLNESS_MA_MIN));
    invariants.push(movementGate("eight-ports", EIGHT_PORTS_MA_MIN));
  }
  const pass = invariants.every((inv) => inv.pass);
  return {
    schema: "pharosville.audio.score-sim/2",
    stage: "p4-garden",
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
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: { fast: { type: "boolean" }, json: { type: "boolean" }, out: { type: "string" } },
    });
    if (values.out !== undefined && !values.out.trim()) throw new Error("--out requires a path");
    return { fast: values.fast ?? false, json: values.json ?? false, out: resolve(values.out ?? "outputs/audio/score-sim.json") };
  } catch (error) {
    console.error(`score-sim: ${error instanceof Error ? error.message : error}\nUsage: score-sim.mts [--fast] [--json] [--out path]`);
    return null;
  }
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli) {
    process.exitCode = 2;
    return;
  }
  const result = runScoreSim({ fast: cli.fast, replay: true });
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
      console.log(`  ${r.date} (start ${String(r.startHour).padStart(2, "0")}:00): ${r.notes} notes, fg B1 ∪ B2 ∪ C silence ${(r.foregroundSilenceShare * 100).toFixed(1)} % (B2 ${(r.layerBSilenceShare * 100).toFixed(1)} %), longest fg gap ${r.longestForegroundSilenceSec} s, air duty ${(r.airDuty * 100).toFixed(1)} % (hourly ${(r.minHourlyAirDuty * 100).toFixed(1)}–${(r.maxHourlyAirDuty * 100).toFixed(1)} %), silk+tine ${(r.silkTineShare * 100).toFixed(1)} % (hourly ${(hourlySilk[0] * 100).toFixed(1)}–${(hourlySilk[1] * 100).toFixed(1)} %), flute duration ${(r.fluteShare * 100).toFixed(2)} % (hourly note share ${(hourlyFlute[0] * 100).toFixed(2)}–${(hourlyFlute[1] * 100).toFixed(2)} %), Layer C ${r.layerCNotes} notes (${r.layerCPerMin.toFixed(2)}/min; ${r.layerCGestureStarts} gestures = ${r.layerCGesturePerMin.toFixed(2)}/min), peak ${r.peakVoices}`);
    }
    console.log(`→ ${cli.out}`);
  }
  process.exitCode = result.pass ? 0 : 1;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  await main();
}
