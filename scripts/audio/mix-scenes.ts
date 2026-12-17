/**
 * The offline mix gate's scenes. scripts/audio/mix-report.mjs imports this module into a page of a running dev
 * server, so every scene renders the REAL ambience and music graphs (src/harbour/audio) in an
 * OfflineAudioContext: the ambience is seeded, fed the inputs derived from the live v3 layout snapshots
 * (scripts/audio/v3-snapshots.mts), and stepped on the render clock exactly as its own timer and the
 * controller's feed would (a step every 120 ms, a feed every 250 ms). Weather follows the director's DEWS
 * targets, lightning its strike law, the beam its sweep; the music runs its own scheduler on the same clock.
 * Nothing reaches a speaker: an offline render has no output device.
 *
 * The extended meters (scripts/audio/loudness.mts) are pure and run IN THE PAGE through meterScene(name):
 * mix-report.mjs never transfers the PCM buffers over CDP unless it is writing WAVs with --wav.
 * Browser-only (Web Audio); the meter tests live in Node (src/harbour/audio/mix-report.test.ts).
 */

import { Ambience, NEUTRAL_SEA, type AmbienceInputs } from "../../src/harbour/audio/ambience";
import { ClipBank } from "../../src/harbour/audio/bank";
import { makeRng, type ClipKind } from "../../src/harbour/audio/dsp";
import { STEM_ORDER, wireStemProbe } from "../../src/harbour/audio/engine/graph";
import type { AirMode } from "../../src/harbour/audio/engine/harbour-air";
import { HYBRID_MANIFEST_URL, type HybridManifest, type HybridPreload } from "../../src/harbour/audio/engine/hybrid-loader";
import type { LimiterMode } from "../../src/harbour/audio/engine/limiter";
import { beamBreathPeak, weatherInputs } from "../../src/harbour/audio/feed";
import { musicStateOf } from "../../src/harbour/audio/controller";
import { daySeed, Music } from "../../src/harbour/audio/music";
import { ALLOWED_MIDI_PCS } from "../../src/harbour/audio/music/music-clock";
import { SEA_STATES } from "../../src/harbour/ocean/waves";
import { showerEnvelope, targetsForLevel } from "../../src/harbour/weather/director";
import { gust } from "../../src/harbour/weather/gust";
// @ts-expect-error -- Vite/Node resolve the .mts source; this tsconfig does not enable allowImportingTsExtensions.
import { cueOverFloor, energyAbove, inScaleShare, integrated, meterFull, monoFoldLoss, onsets, phraseSpans, segments, sirenScan, spectrum, stemSnr, windows, type MeterFull, type OctaveBand } from "./loudness.mts";
// @ts-expect-error -- same: direct .mts imports are resolved by Vite (and tsx in Node).
import { V3_SNAPSHOTS, type SnapshotName, type V3Snapshot } from "./v3-snapshots.mts";

export const SR = 48000;
/** One seed for every scene: the same clip variants, and a settle breath that averages 0.0 dB over 40 s. */
export const SEED = 150;
/** A foghorn blast's span: 2.6 s of horn, its 1.4 s release and the harbour walls' slap-back. */
export const HORN_SPAN = 5;
/** The music's day (the piece is seeded by the calendar date). */
const MUSIC_DAY = new Date(2026, 10, 9);
/** The pitch classes Ink & Air's 3-limit lattice can ever sound (every mood's scale), for the 200–2k chroma target. */
const MUSIC_SCALE_PCS = [...ALLOWED_MIDI_PCS];

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const sea = (step: number): AmbienceInputs["sea"] => { const s = SEA_STATES[step]; return [s.amp, s.chop, s.caps, s.bands]; };
const snapshot = (name: SnapshotName): V3Snapshot => V3_SNAPSHOTS[name];

/** The weather service's state at DEWS `level`, `t` s into the scene, through the Feeder's own mapping. */
function dews(level: number, t: number, showers = true): Partial<AmbienceInputs> {
  const w = targetsForLevel(level);
  const rain = showers ? clamp01(w.steady + w.shower * showerEnvelope(t, w.showerOn)) : w.steady;
  return weatherInputs({ state: { level, wind: w.wind, rain, snow: 0, wetness: clamp01(rain * 1.6) }, precip: { rain, snow: 0 } }, { weights: [0, 0, 1, 0], snowCover: 0 }, w.wind, 0);
}

interface Breath { period: number; reach: number; first: number }
export interface RitualHandleCounts { oneThirdCount: number; lampNoteCount: number; }
/** One deterministic action on the render clock (e.g. a Phase 3 ritual cue), fired once per render. */
export interface SceneCue {
  at: number;
  run(music: Music, amb: Ambience, counts?: RitualHandleCounts): void;
}
interface Scene {
  seconds: number;
  /** false: a silent ambience (never stepped) carries only the music or the breath through the master chain */
  stepped: boolean;
  inputs(t: number): Partial<AmbienceInputs>;
  /** DEWS level of the lightning (its strike rate and distances) */
  lightning?: number;
  /** Forced strikes replace the random lightning schedule for a reproducible peak case. */
  strikes?: Array<{ t: number; km: number; intensity: number; pan: number }>;
  breath?: Breath;
  music?: boolean;
  /** Kentō (Phase 3): let the unavailable-data detune follow the music director. */
  kento?: boolean;
  /** Scene cues fired once at their render-clock time (music is guaranteed when present). */
  cues?: readonly SceneCue[];
  /** Record every clip the scheduler plays, including failed attempts. */
  log?: boolean;
}

const beamFor = (name: SnapshotName): Breath => {
  const b = snapshot(name).beam;
  return { period: b.period, reach: b.reach, first: b.firstBreathSec };
};
const REACH = snapshot("heart").beam.reach;
const day = (snap: SnapshotName, level: number, step: number, showers = true) => (t: number): Partial<AmbienceInputs> => {
  const s = snapshot(snap);
  return {
    ...s.inputs, ...dews(level, t, showers), sea: sea(step), seaAvailable: true, dewsKnown: true, psiLit: true,
    paw: gust(s.ear[0], s.ear[2], s.gustT0 + t, s.downwind[0], s.downwind[1]),
  };
};
const beam: Breath = beamFor("heart");
const silent = (snap: SnapshotName = "heart") => () => ({ ...snapshot(snap).inputs, seaAvailable: true, dewsKnown: true, psiLit: true, stale: false });

const summer = (snap: SnapshotName, hour: number, night: number) => (t: number): Partial<AmbienceInputs> => ({
  ...day(snap, 0, 0)(t), spring: 0, summer: 1, autumn: 0, winter: 0, hour, clock: hour, night,
});

export const SCENES: Record<string, Scene> = {
  first10s: { seconds: 10, stepped: true, inputs: day("heart", 0, 0), breath: beam, log: true },
  calm: { seconds: 40, stepped: true, inputs: day("heart", 0, 0), breath: beam },
  // Watch between its brief showers: the wind up a step, no rain
  breeze: { seconds: 40, stepped: true, inputs: day("heart", 1, 0, false), breath: beam },
  warning: { seconds: 40, stepped: true, inputs: day("heart", 3, 0), lightning: 3, breath: beam },
  storm: { seconds: 40, stepped: true, inputs: day("heart", 4, 0), lightning: 4, breath: beam },
  // the roughest sea state (≥ 10 % of supply off peg) under a calm sky, then under a Danger storm: the loudest
  // the harbour can be
  rough: { seconds: 40, stepped: true, inputs: day("heart", 0, 3), breath: beam },
  "storm-rough": { seconds: 40, stepped: true, inputs: day("heart", 4, 3), lightning: 4, breath: beam },
  "storm-near": { seconds: 40, stepped: true, inputs: day("heart", 4, 3), strikes: [{ t: 12, km: 2, intensity: 1, pan: 0 }], breath: beam, log: true },
  // stale data: the fog and the foghorn; no analytical surf, no Mint, no breath (the PSI reading is stale too)
  stale: {
    seconds: 40, stepped: true, inputs: (t) => ({
      ...day("heart", 0, 0)(t), ...weatherInputs(undefined, { weights: [0, 0, 1, 0] }, 0.3, 0),
      fog: 1, sea: NEUTRAL_SEA, seaAvailable: false, mintAvailable: false, burnRate: 0,
      fire: 0, firePan: 0, dewsKnown: false, psiLit: false,
    }),
  },
  night: { seconds: 40, stepped: true, inputs: (t) => ({ ...day("heart", 0, 0)(t), night: 1, hour: 23, clock: 23, dewsKnown: true, psiLit: true, seaAvailable: true }), breath: beam },
  // 240 s spans the Awakening plus jo → ha → kyu → valley, matching music-alone's programme horizon
  "music-on": { seconds: 240, stepped: true, inputs: day("heart", 0, 0), breath: beam, music: true },
  // DANGER storm with the music running: the music stem must stay audible (never muted/hidden by weather)
  "storm-music": { seconds: 60, stepped: true, inputs: day("heart", 4, 0), lightning: 4, breath: beam, music: true },
  "music-alone": { seconds: 240, stepped: false, inputs: silent(), music: true },
  "breath-12": { seconds: 40, stepped: false, inputs: () => ({ ...silent()(), night: 1 }), breath: { period: 12, reach: REACH, first: 3.5 } },
  "breath-4": { seconds: 20, stepped: false, inputs: () => ({ ...silent()(), night: 1 }), breath: { period: 4, reach: REACH, first: 3.5 } },
  "breath-2.5": { seconds: 20, stepped: false, inputs: () => ({ ...silent()(), night: 1 }), breath: { period: 2.5, reach: REACH, first: 3.5 } },
  "breath-1.2": { seconds: 16, stepped: false, inputs: () => ({ ...silent()(), night: 1 }), breath: { period: 1.2, reach: REACH, first: 3.5 } },
  // grounded v3 layout focus snapshots (scripts/audio/v3-snapshots.mts)
  "stroll-garden": { seconds: 40, stepped: true, inputs: day("stroll-garden", 0, 0), breath: beamFor("stroll-garden") },
  "wreck-cove": { seconds: 40, stepped: true, inputs: day("wreck-cove", 0, 0), breath: beamFor("wreck-cove") },
  "pharos-crag": { seconds: 40, stepped: true, inputs: day("pharos-crag", 0, 0), breath: beamFor("pharos-crag") },
  waterline: { seconds: 40, stepped: true, inputs: day("waterline", 0, 0), breath: beamFor("waterline") },
  overview: { seconds: 40, stepped: true, inputs: day("overview", 0, 0), breath: beamFor("overview") },
  // Phase 3 truth/ritual scenes: honest unavailable and stale-kento veils, the recovery One Third, the lamp arrival
  unavailable: {
    seconds: 60, stepped: true, music: true, kento: true,
    inputs: () => ({
      ...snapshot("heart").inputs,
      dewsKnown: false, psiLit: false, seaAvailable: false, stale: false, fog: 0,
      fire: 0, firePan: 0, mintAvailable: false, burnRate: 0,
    }),
  },
  "stale-kento": {
    seconds: 45, stepped: true, music: true, kento: true,
    inputs: () => ({
      ...snapshot("heart").inputs,
      stale: true, fog: 0.65, dewsKnown: true, psiLit: false, seaAvailable: true,
      fire: 0, firePan: 0,
    }),
  },
  "recovery-one-third": {
    seconds: 14, stepped: true, music: true,
    inputs: (t) => ({
      ...day("heart", 0, 0, false)(t),
      storm: t >= 4 ? 0.15 : 1,
      recovery: t >= 4,
      dewsKnown: true, psiLit: true, seaAvailable: true, stale: false,
    }),
    cues: [{ at: 4, run: (music, amb, counts) => {
      const voice = music.triggerOneThird(4.2, amb.cueIn());
      if (voice && counts) counts.oneThirdCount += 1;
      if (!voice) throw new Error("recovery-one-third: the One Third cue was not admitted");
    } }],
  },
  "lamp-wave": {
    seconds: 12, stepped: true, music: true,
    inputs: (t) => ({
      ...day("heart", 0, 0, false)(t),
      hour: 18.8, night: 0.6,
      dewsKnown: true, psiLit: true, seaAvailable: true, stale: false,
    }),
    cues: [{
      at: 2,
      run: (music, _amb, counts) => {
        // D4 G4 A4 D5 A5 D5, a 6-note arrival cascade from the Pharos outward, panned −0.6 → +0.6
        const notes = [293.66, 293.66 * 4 / 3, 293.66 * 3 / 2, 587.32, 293.66 * 3, 587.32] as const;
        let admitted = 0;
        for (let i = 0; i < notes.length; i++) {
          const t = 2 + 0.25 * i, pan = -0.6 + (1.2 * i) / (notes.length - 1);
          if (music.triggerLampNote(notes[i]!, pan, 0.24 + 0.12 * (i / (notes.length - 1)), t)) admitted += 1;
        }
        if (counts) counts.lampNoteCount = admitted;
        if (admitted !== notes.length) throw new Error(`lamp-wave: expected ${notes.length} admitted lamp notes, got ${admitted}`);
      },
    }],
  },
  "first10s-with-music": { seconds: 10, stepped: true, inputs: day("heart", 0, 0), breath: beam, music: true, log: true },
  "garden-summer": { seconds: 40, stepped: true, inputs: summer("stroll-garden", 5.75, 0.25), breath: beamFor("stroll-garden"), music: false },
  // Seed 150 schedules the first nightjar near 49 s. Keep twilight cicadas active too.
  "night-summer": { seconds: 60, stepped: true, inputs: summer("heart", 19.25, 0.9), breath: beam, music: false },
};

/** Lightning as the weather's Lightning draws it at that DEWS level: Poisson-ish, never closer than 3.5 s. */
function strikes(level: number, seconds: number): Array<{ t: number; km: number; intensity: number; pan: number }> {
  const w = targetsForLevel(level), R = makeRng(SEED ^ 0x7a11), out = [];
  if (!(w.strikesPerMin > 0.05)) return [];
  const mean = 60 / w.strikesPerMin;
  for (let t = 3; t < seconds; t += Math.max(3.5, -Math.log(1 - R() * 0.95) * mean)) {
    const th = (R() * 2 - 1) * (25 * Math.PI) / 180;
    const km = w.strikeKm[0] + (w.strikeKm[1] - w.strikeKm[0]) * R();
    out.push({ t, km, intensity: 0.45 + 0.55 * (1 - clamp01((km - 2) / 16)), pan: Math.sin(th) * 0.8 });
  }
  return out;
}

/**
 * Run `fn` when the render reaches `t` (quantised to a render quantum; several jobs may share one suspend).
 * A thrown job is captured and the context always resumes in `finally`, so the render cannot deadlock.
 */
function at(ac: OfflineAudioContext, jobs: Map<number, Array<() => void>>, t: number, fn: () => void, fail: (error: unknown) => void): void {
  const frame = Math.round((t * ac.sampleRate) / 128) * 128;
  if (frame <= 0 || frame >= ac.length) return;
  let list = jobs.get(frame);
  if (!list) {
    list = [];
    jobs.set(frame, list);
    void ac.suspend(frame / ac.sampleRate).then(async () => {
      try {
        for (const f of list!) f();
      } catch (e) {
        fail(e);
      } finally {
        try { await ac.resume(); } catch (e) { fail(e); }
      }
    }, fail);
  }
  list.push(fn);
}

export interface RenderOptions {
  readonly hybrid?: boolean;
}

let hybridCache: Promise<HybridPreload> | null = null;

async function fetchAudio(path: string): Promise<Response> {
  const response = await fetch(path, { mode: "same-origin" });
  if (!response.ok) throw new Error(`Hybrid preload failed for ${path} (HTTP ${response.status})`);
  return response;
}

/** Decode once per page at the source rates, before any offline render clock starts. */
async function loadHybridPreload(): Promise<HybridPreload> {
  hybridCache ??= (async () => {
    const manifest: HybridManifest = await (await fetchAudio(HYBRID_MANIFEST_URL)).json();
    if (!manifest.entries.length) throw new Error("Hybrid preload has no samples");
    const buffers = await Promise.all(manifest.entries.map(async (entry) => {
      const response = await fetchAudio(entry.path);
      const bytes = await response.arrayBuffer();
      const decoder = new OfflineAudioContext(entry.channels, 1, entry.sampleRate);
      try {
        return [entry.id, await decoder.decodeAudioData(bytes)] as const;
      } catch (cause) {
        throw new Error(`Hybrid decode failed for ${entry.path}`, { cause });
      }
    }));
    return { manifest, predecoded: new Map(buffers) };
  })();
  return hybridCache;
}

export interface Rendered extends RitualHandleCounts {
  sr: number;
  length: number;
  /** Which master limiter the offline render actually used ("worklet" is required by the gate). */
  limiterMode: LimiterMode;
  airMode: AirMode;
  hybridMode: "hybrid" | "procedural";
  hybridBytes: number;
  hybridSamplesLoaded: number;
  hybridKotoSwapped: boolean;
  hybridBedsStarted: number;
  log: Array<{ kind: string; at: number; ok: boolean; level: number }>;
  breaths: number[];
  strikes: Array<{ t: number; km: number; intensity: number }>;
  /** onPhraseActive active transitions (phrase starts) that fall inside the scene */
  phrases: number[];
  /** every note handed to a voice (note telemetry) */
  notesCount: number;
  /** Layer B foreground phrase spans [start, end] s (foreground notes merged across ≤ 1 s gaps) */
  layerB: Array<[number, number]>;
  /** when each foghorn blast began (the stale cue) */
  horns: number[];
  /** non-null ritual handle admissions captured on the rendered scene row */
  oneThirdCount: number;
  lampNoteCount: number;
}
export type StemName = (typeof STEM_ORDER)[number];
type StereoPair = [Float32Array, Float32Array];
/** Destination channel pair for each stem: [master L/R, music L/R, ambience L/R, cue L/R, air L/R]. */
const STEM_CHANNELS = Object.fromEntries(
  STEM_ORDER.map((name, i) => [name, [2 * i, 2 * i + 1]]),
) as Record<StemName, [number, number]>;
interface RenderRecord { stems: Record<StemName, StereoPair>; info: Rendered }
const renders = new Map<string, RenderRecord>();

type MuteResolver = (amb: Ambience, music: Music | null) => AudioNode | AudioNode[] | undefined;
interface AmbienceInternals {
  ambGate: AudioNode; ambIn: AudioNode; bedTrim: AudioNode; cueGate: AudioNode; musicGate: AudioNode;
  beds: { g: Record<string, AudioNode> } | null;
}
const internals = (amb: Ambience): AmbienceInternals => amb as unknown as AmbienceInternals;
const bedVoice = (voice: string): MuteResolver => (amb) => internals(amb).beds?.g[voice];
/** Supported `--mute` probe targets: 4-bus faders, ambience graph nodes and bed voices. */
const MUTE_RESOLVERS: Record<string, MuteResolver> = {
  ambience: (a) => a.engine.graph.nodes.ambienceFader,
  music: (a) => [a.engine.graph.nodes.musicFader, a.engine.graph.nodes.musicWetFader!],
  cue: (a) => a.engine.graph.nodes.worldCueFader,
  air: (a) => [a.engine.graph.nodes.ambienceAirSend, a.engine.graph.nodes.musicAirSend, a.engine.graph.nodes.musicWetFader!, a.engine.graph.nodes.cueAirSend],
  pocket: (a) => a.engine.graph.nodes.pocket,
  fatigue: (a) => a.engine.graph.nodes.fatigue,
  snowShelf: (a) => a.engine.graph.nodes.snowShelf,
  ambVeil: (a) => a.engine.graph.nodes.ambVeil,
  musicVeil: (a) => [a.engine.graph.nodes.musicVeil, a.engine.graph.nodes.musicWetVeil!],
  ambGate: (a) => internals(a).ambGate,
  cueGate: (a) => internals(a).cueGate,
  musicGate: (a) => [internals(a).musicGate, ...Object.values(a.musicLayers())],
  bedTrim: (a) => internals(a).bedTrim,
  seaCore: bedVoice("seaCore"),
  foam: bedVoice("foam"),
  shoals: bedVoice("shoals"),
  subGust: bedVoice("subGust"),
  needle: bedVoice("needle"),
  formant: bedVoice("formant"),
  rainHiss: bedVoice("rainHiss"),
  droplets: bedVoice("droplets"),
  landPatter: bedVoice("landPatter"),
  taki: bedVoice("taki"),
  coveBreath: bedVoice("coveBreath"),
  burnBreath: bedVoice("burnBreath"),
  // the music's reed-air pad (a tuning diagnostic: render with and without it to isolate the air)
  reedAir: (_a, m) => (m as unknown as { reed: { output: AudioNode } | null } | null)?.reed?.output,
};
export const SUPPORTED_MUTE_TARGETS: readonly string[] = Object.keys(MUTE_RESOLVERS);

/** Fail fast on unknown `--mute` names instead of silently ignoring a diagnostic target. */
export function validateMuteTargets(mute: readonly string[]): void {
  for (const target of mute) {
    if (!Object.hasOwn(MUTE_RESOLVERS, target)) {
      throw new Error(`unknown --mute target "${target}" (supported: ${SUPPORTED_MUTE_TARGETS.join(", ")})`);
    }
  }
}

/**
 * Render one scene; its PCM stays here until free(), read back in chunks only when a WAV is requested.
 * `mute` (a tuning diagnostic) names supported bus faders, graph nodes or bed voices to disconnect,
 * e.g. ["needle", "formant"] or ["ambience", "music"].
 */
export async function render(name: string, mute: readonly string[] = [], options: RenderOptions = {}): Promise<Rendered> {
  const S = SCENES[name];
  if (!S) throw new Error(`unknown scene ${name}`);
  validateMuteTargets(mute);
  const hybridMode = options.hybrid ? "hybrid" : "procedural";
  const preload = options.hybrid ? await loadHybridPreload() : false;
  const ac = new OfflineAudioContext(STEM_ORDER.length * 2, Math.round(S.seconds * SR), SR);
  // Chrome must copy the 10-channel stem merger through without a speaker downmix.
  const dest = ac.destination;
  dest.channelCount = STEM_ORDER.length * 2;
  dest.channelCountMode = "explicit";
  dest.channelInterpretation = "discrete";
  const out: Rendered = {
    sr: SR, length: ac.length, limiterMode: "native", airMode: "native", hybridMode,
    hybridBytes: 0, hybridSamplesLoaded: 0, hybridKotoSwapped: false, hybridBedsStarted: 0,
    log: [], breaths: [], strikes: [], phrases: [], notesCount: 0, layerB: [], horns: [],
    oneThirdCount: 0, lampNoteCount: 0,
  };
  const jobs = new Map<number, Array<() => void>>();
  let amb: Ambience | null = null;
  let probe: ReturnType<typeof wireStemProbe> | null = null;
  let music: Music | null = null;
  const foreground: Array<{ t: number; dur: number }> = [];
  let hookFailed = false;
  let hookError: unknown = null;
  const fail = (error: unknown) => {
    if (!hookFailed) { hookFailed = true; hookError = error; }
  };
  try {
    const a = new Ambience(ac, {
      manual: true, hybrid: preload, seed: SEED, destination: null, volumeStep: 10, waitForWorklet: true,
      onHorn: (t) => { out.horns.push(t); },
      ...(S.log ? { onPlay: (e: Rendered["log"][number]) => { out.log.push(e); } } : {}),
    });
    amb = a;
    if (preload && !a.hybrid?.enabled) throw new Error(`Hybrid samples disabled in scene ${name}`);
    probe = wireStemProbe(ac, a.taps);
    if (!S.stepped) {
      // a never-stepped scene carries only the music or the beam breath: the Phase 1C beds start with neutral
      // defaults at construction, so close the ambience bus (leaving cue and music intact) for these scenes
      const fader = a.engine.graph.nodes.ambienceFader;
      fader.gain.cancelScheduledValues(ac.currentTime);
      fader.gain.setValueAtTime(0, ac.currentTime);
    }
    let I = S.inputs(0);
    a.set(I);
    // the music runs on the render clock without a wall-clock timer,
    // sharing the ambience's one voice pool and opening its 561 Hz pocket while a phrase sings
    if (S.music) {
      music = new Music(ac, a.musicIn(), daySeed(MUSIC_DAY), {
        manual: true,
        hybrid: a.hybrid,
        ledger: a.engine,
        voices: a.engine.voices,
        layers: a.musicLayers(),
        kentoEnabled: S.kento === true,
        onPhraseActive: (active, t) => {
          a.setPhraseActive(active, t);
          if (active && t < S.seconds) out.phrases.push(t);
        },
        onNote: (n) => {
          out.notesCount += 1;
          if (n.isForeground) foreground.push({ t: n.t, dur: n.dur });
        },
      });
    }
    // the controller's feed, four times a second (the music hears the light and the weather)
    for (let t = 0.25; t < S.seconds; t += 0.25) {
      at(ac, jobs, t, () => {
        I = S.inputs(t);
        if (S.stepped) a.set(I);
        music?.set(musicStateOf(I));
        music?.step();
      }, fail);
    }
    // the ambience's own scheduler, every 120 ms from its construction
    if (S.stepped) for (let t = 0.12; t < S.seconds; t += 0.12) at(ac, jobs, t, () => a.step(), fail);
    for (const s of S.strikes ?? (S.lightning != null ? strikes(S.lightning, S.seconds) : [])) {
      out.strikes.push({ t: s.t, km: s.km, intensity: s.intensity });
      at(ac, jobs, s.t, () => a.thunder(s.km, s.intensity, s.pan, (s.km * 1000) / 343), fail);
    }
    if (S.breath) {
      const B = S.breath;
      for (let t = B.first; t < S.seconds; t += B.period) {
        out.breaths.push(t);
        // the Feeder's mapping of the beam's reach, the night and the stale fog; heard from the fire's side
        at(ac, jobs, t - 0.05, () => a.beamPass(beamBreathPeak(B.reach, true, I.night ?? 0, I.fog ?? 0), (I.firePan ?? 0) * 0.5, B.period, t), fail);
      }
    }
    // deterministic scene cues (the recovery One Third, the lamp arrival cascade) fire once on the render clock
    for (const cue of S.cues ?? []) {
      if (!(cue.at > 0) || cue.at >= S.seconds) continue;
      at(ac, jobs, cue.at, () => {
        if (!music) throw new Error(`scene ${name} cue needs music`);
        cue.run(music, a, out);
      }, fail);
    }
    // Both worklets and the noise pool must be ready before the first offline quantum.
    await a.limiterReady;
    await a.engine.airReady;
    await a.noiseReady;
    // apply the --mute diagnostic after the beds exist, before the offline clock starts
    for (const target of mute) {
      const resolved = MUTE_RESOLVERS[target]!(a, music);
      const nodes = Array.isArray(resolved) ? resolved : resolved ? [resolved] : [];
      if (!nodes.length) throw new Error(`--mute target "${target}" is not available in scene ${name}`);
      for (const node of nodes) node.disconnect();
    }
    const buf = await ac.startRendering();
    if (hookFailed) throw hookError;
    out.layerB = phraseSpans(foreground);
    // Read both modes and observed hybrid activity after rendering to catch faults or silent fallbacks.
    out.limiterMode = a.limiterMode;
    out.airMode = a.engine.airMode;
    if (a.hybrid) {
      out.hybridBytes = a.hybrid.bytes;
      out.hybridSamplesLoaded = a.hybrid.entries().filter((e) => a.hybrid!.get(e.id) !== null).length;
    }
    out.hybridKotoSwapped = Boolean((music as unknown as { silkReleased?: boolean } | null)?.silkReleased);
    out.hybridBedsStarted = ((a as unknown as { hybridBeds?: Map<string, unknown> }).hybridBeds?.size ?? 0)
      + ((a as unknown as { fadingBeds?: Set<unknown> }).fadingBeds?.size ?? 0);
    const stems = Object.fromEntries(
      STEM_ORDER.map((stem) => {
        const [l, r] = STEM_CHANNELS[stem];
        return [stem, [buf.getChannelData(l), buf.getChannelData(r)]];
      }),
    ) as Record<StemName, StereoPair>;
    renders.set(name, { stems, info: out });
    return out;
  } finally {
    try {
      probe?.dispose();
    } finally {
      try {
        await music?.dispose(false);
      } finally {
        await amb?.dispose(false);
      }
    }
  }
}

/**
 * `count` samples of channel `ch` from `start`, as base64 little-endian float32 (--wav path only). Defaults to
 * the master stereo pair so --wav keeps writing a standard stereo WAV; `stem` selects another probe pair.
 */
export async function chunk(name: string, ch: number, start: number, count: number, stem: StemName = "master"): Promise<string> {
  const pcm = renders.get(name)?.stems[stem]?.[ch]?.subarray(start, start + count);
  if (!pcm) throw new Error(`no render ${name} (${stem}, channel ${ch})`);
  const url = await new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(new Blob([new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength).slice()]));
  });
  return url.slice(url.indexOf(",") + 1);
}

export function free(name: string): void { renders.delete(name); }

/** Duty of a breath render: the share of 10 ms frames within 30 dB of its loudest, from the first breath on. */
function duty(channels: readonly ArrayLike<number>[], sr: number, from: number): number {
  const [L, R] = [channels[0], channels[1] ?? channels[0]];
  const W = Math.round(sr * 0.01), rms: number[] = [];
  for (let i = Math.round(from * sr); i + W <= L.length; i += W) {
    let s = 0;
    for (let k = i; k < i + W; k++) { const m = (L[k] + R[k]) / 2; s += m * m; }
    rms.push(Math.sqrt(s / W));
  }
  if (!rms.length) return 0;
  const top = Math.max(...rms), floor = top * 10 ** (-30 / 20);
  return rms.filter((v) => v >= floor).length / rms.length;
}

const fin = (x: number | null | undefined): number | null => (x != null && Number.isFinite(x) ? x : null);

function stemLufs(pair: StereoPair): number | null {
  return fin(integrated(windows(segments(pair, SR), 4)));
}

/** Ambience-stem band shares: 350–900 Hz pocket fraction (0..1) and 2.5–4.5 kHz fatigue share (dB re total). */
function ambienceShares(pair: StereoPair): { pocketShare: number | null; fatigueShareDb: number | null } {
  const p = spectrum(pair, 8192);
  let total = 0, pocket = 0, fatigue = 0;
  for (let k = 1; k < p.length; k++) {
    const f = (k * SR) / 8192, pw = p[k];
    if (!(pw > 0)) continue;
    total += pw;
    if (f >= 350 && f < 900) pocket += pw;
    else if (f >= 2500 && f < 4500) fatigue += pw;
  }
  if (!(total > 0)) return { pocketShare: null, fatigueShareDb: null };
  return {
    pocketShare: pocket / total,
    fatigueShareDb: fatigue > 0 ? 10 * Math.log10(fatigue / total) : null,
  };
}

export interface SceneMetrics {
  sr: number;
  length: number;
  limiterMode: LimiterMode;
  airMode: AirMode;
  hybridMode: Rendered["hybridMode"];
  meter: {
    perceptual: MeterFull["perceptual"];
    integrated: number | null; laptop: number | null;
    momentaryMax: number | null; shortTermMax: number | null; shortTermMin: number | null; lra: number | null;
    samplePeak: number | null; truePeak: number | null;
    momentary: Array<number | null>; shortTerm: Array<number | null>;
    octaveBands: Array<{ hz: number; power: number | null; db: number | null }>;
    centroid: number | null; flatness: number | null; crest: number | null;
    stereo: { sm: number | null; corr: number | null };
    chroma12: Array<number | null>; sirenCount: number;
  };
  /** integrated LUFS of each post-fader stem (null when silent) */
  stems: Record<StemName, number | null>;
  /** music stem against the ambience stem, present when the music stem is active */
  stemSnr: { integratedDiff: number | null; activeDiff: number | null; activeShare: number | null } | null;
  /** 350–900 Hz fraction of the ambience stem's energy (0..1) */
  pocketShare: number | null;
  /** 2.5–4.5 kHz energy of the ambience stem relative to its total, in dB */
  fatigueShareDb: number | null;
  /** narrowband sirenScan peaks on the ambience stem (music notes never count) */
  ambienceSirenCount: number;
  energyAbove250: number;
  duty: number | null;
  masterDuty: number | null;
  cue: { floor: number | null; levels: Array<number | null>; over: number | null } | null;
  chromaInScale: number;
  onsets: { firstOnsetSec: number | null; arrivalCentroidHz: number | null };
  laptopLoss: number | null;
  monoFoldLoss: number | null;
}

function cleanMeter(m: MeterFull): SceneMetrics["meter"] {
  return {
    perceptual: m.perceptual,
    integrated: fin(m.integrated), laptop: fin(m.laptop),
    momentaryMax: fin(m.momentaryMax), shortTermMax: fin(m.shortTermMax), shortTermMin: fin(m.shortTermMin), lra: fin(m.lra),
    samplePeak: fin(m.samplePeak), truePeak: fin(m.truePeak),
    momentary: m.momentary.map(fin), shortTerm: m.shortTerm.map(fin),
    octaveBands: m.octaveBands.map((b: OctaveBand) => ({ hz: b.hz, power: fin(b.power), db: fin(b.db) })),
    centroid: fin(m.centroid), flatness: fin(m.flatness), crest: m.crest == null ? null : fin(m.crest),
    stereo: { sm: fin(m.stereo.sm), corr: fin(m.stereo.corr) },
    chroma12: m.chroma12.map(fin), sirenCount: m.sirenCount,
  };
}

/**
 * Compute every meter for a rendered scene IN THE PAGE (no PCM leaves the browser for legacy/gate runs):
 * meterFull (BS.1770 + extended meters), energyAbove(250 Hz), breath duty, the foghorn cue over its floor,
 * arrival onsets, the in-scale chroma share and the laptop / mono-fold loudness losses.
 */
export function meterScene(name: string): SceneMetrics {
  const rec = renders.get(name);
  if (!rec) throw new Error(`scene ${name} is not rendered`);
  const channels = rec.stems.master;
  const m = meterFull(channels, SR);
  const energy = energyAbove(channels, SR, 250);
  // Measure breath-only overlap on the dry cue stem so the 4.2 s FDN tail and -8 dB night beam taper
  // (which pushed breath-1.2 master duty to 0.988) do not mask whether the breaths themselves overlap.
  const d = rec.info.breaths.length ? duty(name.startsWith("breath-") ? rec.stems.cue : channels, SR, rec.info.breaths[0]) : null;
  const masterDuty = rec.info.breaths.length && name.startsWith("breath-") ? duty(channels, SR, rec.info.breaths[0]) : null;
  const cueRaw = rec.info.horns.length ? cueOverFloor(m.momentary, m.shortTerm, rec.info.horns, HORN_SPAN, 2) : null;
  const cue = cueRaw ? { floor: fin(cueRaw.floor), levels: cueRaw.levels.map(fin), over: fin(cueRaw.over) } : null;
  const onset = onsets(channels, SR);
  const [L] = channels;
  const integratedMaster = fin(m.integrated), laptop = fin(m.laptop);
  const foldLoss = fin(monoFoldLoss(channels, SR));
  const stems = Object.fromEntries(STEM_ORDER.map((stem) => [stem, stemLufs(rec.stems[stem])])) as Record<StemName, number | null>;
  // active = while a Layer B phrase sings (not the quiet air or decay tails of ma)
  const snr = stems.music != null ? stemSnr(rec.stems.music, rec.stems.ambience, SR, rec.info.layerB) : null;
  const stemSnrMetrics = snr ? {
    integratedDiff: fin(snr.integratedDiff),
    activeDiff: fin(snr.activeDiff),
    activeShare: fin(snr.activeShare),
  } : null;
  const { pocketShare, fatigueShareDb } = ambienceShares(rec.stems.ambience);
  const ambienceSirenCount = sirenScan(rec.stems.ambience, SR).count;
  return {
    sr: SR,
    length: L.length,
    limiterMode: rec.info.limiterMode,
    airMode: rec.info.airMode,
    hybridMode: rec.info.hybridMode,
    meter: cleanMeter(m),
    stems,
    stemSnr: stemSnrMetrics,
    pocketShare,
    fatigueShareDb,
    ambienceSirenCount,
    energyAbove250: energy,
    duty: d,
    masterDuty,
    cue,
    chromaInScale: inScaleShare(m.chroma12, MUSIC_SCALE_PCS),
    onsets: { firstOnsetSec: fin(onset.firstOnsetSec), arrivalCentroidHz: fin(onset.arrivalCentroidHz) },
    laptopLoss: integratedMaster != null && laptop != null ? integratedMaster - laptop : null,
    monoFoldLoss: foldLoss,
  };
}

/**
 * How soon the clip bank has its first clips (the on-ramp): main-thread synthesis milliseconds until the first
 * lap, the first shore wash and every first-queue kind are ready, in 4 ms slices as the idle pump spends them.
 */
export function bankTiming(): Record<string, number> {
  const bank = new ClipBank(new OfflineAudioContext(2, 128, SR), SEED);
  const want: ClipKind[] = ["lap", "shore", "reef", "halyard", "gull", "bell", "crackle", "press"];
  const ready: Record<string, number> = {};
  let spent = 0, slices = 0;
  while (bank.pending && Object.keys(ready).length < want.length) {
    const t0 = performance.now();
    bank.work(4);
    spent += performance.now() - t0; slices++;
    for (const k of want) if (ready[k] === undefined && bank.pick(k, () => 0)) ready[k] = Math.round(spent * 10) / 10;
  }
  return { ...ready, slices };
}
