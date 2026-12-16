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
import { beamBreathPeak, weatherInputs } from "../../src/harbour/audio/feed";
import { DORIAN, PHRYGIAN, daySeed, Music } from "../../src/harbour/audio/music";
import { SEA_STATES } from "../../src/harbour/ocean/waves";
import { showerEnvelope, targetsForLevel } from "../../src/harbour/weather/director";
import { gust } from "../../src/harbour/weather/gust";
// @ts-expect-error -- Vite/Node resolve the .mts source; this tsconfig does not enable allowImportingTsExtensions.
import { cueOverFloor, energyAbove, inScaleShare, meter, meterFull, onsets, type MeterFull, type OctaveBand } from "./loudness.mts";
// @ts-expect-error -- same: direct .mts imports are resolved by Vite (and tsx in Node).
import { V3_SNAPSHOTS, type SnapshotName, type V3Snapshot } from "./v3-snapshots.mts";

export const SR = 48000;
/** One seed for every scene: the same clip variants, and a settle breath that averages 0.0 dB over 40 s. */
export const SEED = 150;
/** A foghorn blast's span: 2.6 s of horn, its 1.4 s release and the harbour walls' slap-back. */
export const HORN_SPAN = 5;
/** The music's day (the piece is seeded by the calendar date). */
const MUSIC_DAY = new Date(2026, 10, 9);
/** D Dorian ∪ D Phrygian pitch classes (the modes the music can speak), for the 200–2k chroma target. */
const MUSIC_SCALE_PCS = [...new Set([...DORIAN, ...PHRYGIAN].map((semi) => (50 + semi) % 12))];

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
    ...s.inputs, ...dews(level, t, showers), sea: sea(step), seaAvailable: true,
    paw: gust(s.ear[0], s.ear[2], s.gustT0 + t, s.downwind[0], s.downwind[1]),
  };
};
const beam: Breath = beamFor("heart");
const silent = (snap: SnapshotName = "heart") => () => ({ ...snapshot(snap).inputs });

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
    seconds: 40, stepped: true, inputs: (t) => ({ ...day("heart", 0, 0)(t), ...weatherInputs(undefined, { weights: [0, 0, 1, 0] }, 0.3, 0), fog: 1, sea: NEUTRAL_SEA, seaAvailable: false, mintAvailable: false, burnRate: 0 }),
  },
  night: { seconds: 40, stepped: true, inputs: (t) => ({ ...day("heart", 0, 0)(t), night: 1, hour: 23, clock: 23 }), breath: beam },
  "music-on": { seconds: 40, stepped: true, inputs: day("heart", 0, 0), breath: beam, music: true },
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

/** Run `fn` when the render reaches `t` (quantised to a render quantum; several jobs may share one suspend). */
function at(ac: OfflineAudioContext, jobs: Map<number, Array<() => void>>, t: number, fn: () => void): void {
  const frame = Math.round((t * ac.sampleRate) / 128) * 128;
  if (frame <= 0 || frame >= ac.length) return;
  let list = jobs.get(frame);
  if (!list) { list = []; jobs.set(frame, list); void ac.suspend(frame / ac.sampleRate).then(() => { for (const f of list!) f(); return ac.resume(); }); }
  list.push(fn);
}

export interface Rendered {
  sr: number;
  length: number;
  log: Array<{ kind: string; at: number; ok: boolean; level: number }>;
  breaths: number[];
  strikes: Array<{ t: number; km: number; intensity: number }>;
  phrases: number[];
  /** when each foghorn blast began (the stale cue) */
  horns: number[];
}
interface RenderRecord { channels: [Float32Array, Float32Array]; info: Rendered }
const renders = new Map<string, RenderRecord>();

/**
 * Render one scene; its PCM stays here until free(), read back in chunks only when a WAV is requested.
 * `mute` (a tuning diagnostic) names ambience nodes to disconnect, e.g. ["windGain", "howlBus"].
 */
export async function render(name: string, mute: readonly string[] = []): Promise<Rendered> {
  const S = SCENES[name];
  if (!S) throw new Error(`unknown scene ${name}`);
  const ac = new OfflineAudioContext(2, Math.round(S.seconds * SR), SR);
  const amb = new Ambience(ac, { manual: true, seed: SEED });
  for (const k of mute) (amb as unknown as Record<string, AudioNode | undefined>)[k]?.disconnect();
  const out: Rendered = { sr: SR, length: ac.length, log: [], breaths: [], strikes: [], phrases: [], horns: [] };
  const h = amb as unknown as { horn(at: number): void };
  const horn = h.horn.bind(amb);
  h.horn = (t) => { out.horns.push(t); horn(t); };
  if (S.log) {
    const g = amb as unknown as { play(kind: ClipKind, at: number, to: AudioNode, level: number, pan?: number, rate?: number): boolean };
    const play = g.play.bind(amb);
    g.play = (kind, t, to, level, pan, rate) => { const ok = play(kind, t, to, level, pan, rate); out.log.push({ kind, at: t, ok, level }); return ok; };
  }
  const jobs = new Map<number, Array<() => void>>();
  let I = S.inputs(0);
  amb.set(I);
  // the music runs its own 250 ms scheduler; its wall-clock timer would fire at arbitrary render times, so it is
  // paused and its (private) step driven on the render clock instead
  let music: Music | null = null, stepMusic = () => {};
  if (S.music) {
    music = new Music(ac, amb.musicIn(), daySeed(MUSIC_DAY));
    music.pause();
    const m = music as unknown as { step(): void; voice(e: unknown, at: number): void };
    const voice = m.voice.bind(music);
    m.voice = (e, t) => { if (!out.phrases.includes(t)) out.phrases.push(t); voice(e, t); };
    stepMusic = m.step.bind(music);
  }
  // the controller's feed, four times a second (the music hears the light and the weather)
  for (let t = 0.25; t < S.seconds; t += 0.25) {
    at(ac, jobs, t, () => {
      I = S.inputs(t);
      if (S.stepped) amb.set(I);
      music?.set({ night: I.night ?? 0, storm: I.storm ?? 0, rain: I.rain ?? 0, attention: I.attention ?? 1 });
      stepMusic();
    });
  }
  // the ambience's own scheduler, every 120 ms from its construction
  if (S.stepped) for (let t = 0.12; t < S.seconds; t += 0.12) at(ac, jobs, t, () => amb.step());
  for (const s of S.strikes ?? (S.lightning != null ? strikes(S.lightning, S.seconds) : [])) {
    out.strikes.push({ t: s.t, km: s.km, intensity: s.intensity });
    at(ac, jobs, s.t, () => amb.thunder(s.km, s.intensity, s.pan, (s.km * 1000) / 343));
  }
  if (S.breath) {
    const B = S.breath;
    for (let t = B.first; t < S.seconds; t += B.period) {
      out.breaths.push(t);
      // the Feeder's mapping of the beam's reach, the night and the stale fog; heard from the fire's side
      at(ac, jobs, t - 0.05, () => amb.beamPass(beamBreathPeak(B.reach, true, I.night ?? 0, I.fog ?? 0), (I.firePan ?? 0) * 0.5, B.period, t));
    }
  }
  const buf = await ac.startRendering();
  renders.set(name, { channels: [buf.getChannelData(0), buf.getChannelData(1)], info: out });
  await music?.dispose(false);
  await amb.dispose(false);
  return out;
}

/** `count` samples of channel `ch` from `start`, as base64 little-endian float32 (--wav path only). */
export async function chunk(name: string, ch: number, start: number, count: number): Promise<string> {
  const pcm = renders.get(name)?.channels[ch]?.subarray(start, start + count);
  if (!pcm) throw new Error(`no render ${name}`);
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

export interface SceneMetrics {
  sr: number;
  length: number;
  meter: {
    integrated: number | null; laptop: number | null;
    momentaryMax: number | null; shortTermMax: number | null; shortTermMin: number | null; lra: number | null;
    samplePeak: number | null; truePeak: number | null;
    momentary: Array<number | null>; shortTerm: Array<number | null>;
    octaveBands: Array<{ hz: number; power: number | null; db: number | null }>;
    centroid: number | null; flatness: number | null; crest: number | null;
    stereo: { sm: number | null; corr: number | null };
    chroma12: Array<number | null>; sirenCount: number;
  };
  energyAbove250: number;
  duty: number | null;
  cue: { floor: number | null; levels: Array<number | null>; over: number | null } | null;
  chromaInScale: number;
  onsets: { firstOnsetSec: number | null; arrivalCentroidHz: number | null };
  laptopLoss: number | null;
  monoFoldLoss: number | null;
}

function cleanMeter(m: MeterFull): SceneMetrics["meter"] {
  return {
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
  const channels = rec.channels;
  const m = meterFull(channels, SR);
  const energy = energyAbove(channels, SR, 250);
  const d = rec.info.breaths.length ? duty(channels, SR, rec.info.breaths[0]) : null;
  const cueRaw = rec.info.horns.length ? cueOverFloor(m.momentary, m.shortTerm, rec.info.horns, HORN_SPAN, 2) : null;
  const cue = cueRaw ? { floor: fin(cueRaw.floor), levels: cueRaw.levels.map(fin), over: fin(cueRaw.over) } : null;
  const onset = onsets(channels, SR);
  const [L, R] = channels;
  const mono = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) mono[i] = (L[i] + R[i]) / 2;
  const monoMeter = meter([mono], SR);
  const integrated = fin(m.integrated), laptop = fin(m.laptop), monoIntegrated = fin(monoMeter.integrated);
  return {
    sr: SR,
    length: L.length,
    meter: cleanMeter(m),
    energyAbove250: energy,
    duty: d,
    cue,
    chromaInScale: inScaleShare(m.chroma12, MUSIC_SCALE_PCS),
    onsets: { firstOnsetSec: fin(onset.firstOnsetSec), arrivalCentroidHz: fin(onset.arrivalCentroidHz) },
    laptopLoss: integrated != null && laptop != null ? integrated - laptop : null,
    monoFoldLoss: integrated != null && monoIntegrated != null ? integrated - monoIntegrated : null,
  };
}

/**
 * How soon the clip bank has its first clips (the on-ramp): main-thread synthesis milliseconds until the first
 * lap, the first shore wash and every first-queue kind are ready, in 4 ms slices as the idle pump spends them.
 */
export function bankTiming(): Record<string, number> {
  const bank = new ClipBank(new OfflineAudioContext(2, 128, SR), SEED);
  const want: ClipKind[] = ["lap", "shore", "reef", "halyard", "gull", "creak", "bell", "crackle", "press"];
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
