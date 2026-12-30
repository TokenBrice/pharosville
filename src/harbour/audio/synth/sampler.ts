import { createLowpass } from "../engine/filters";
import type { HybridManifestEntry, HybridSampleStore } from "../engine/hybrid-loader";
import { dbToGain } from "../engine/mix";
import { midiToHz } from "../music/music-clock";
import { clamp01 } from "./kit";
import { armOneShot, placedPanner, velocityGain, type SynthVoice } from "./silk-pluck";

export type SampleOrnament = "s" | "p" | "h";

export interface SampleVoiceOptions {
  readonly pan?: number;
  readonly orn?: SampleOrnament;
  readonly prevFreqHz?: number;
  readonly destination: AudioNode;
  readonly gainScale?: number;
  readonly lpHz?: number;
  readonly lpVelHz?: number;
  readonly attackSec?: number;
  readonly releaseSec?: number;
  readonly bodyTapDb?: number;
  readonly bodyTapSec?: number;
  /** Optional sounding frequency override (Hz) for D3 = 146.83 Hz exact tuning; defaults to midiToHz(midi). */
  readonly freqHz?: number;
}

export function pickNearestSample(
  entries: readonly HybridManifestEntry[], store: Pick<HybridSampleStore, "get">, midi: number, maxSemitones = 12,
): { readonly entry: HybridManifestEntry; readonly buffer: AudioBuffer } | null {
  // Only touch the winning sample in the LRU.
  const distance = (e: HybridManifestEntry) => Math.abs(midi - (e.rootMidi ?? NaN));
  const candidates = entries.filter((e) => distance(e) <= maxSemitones);
  for (const entry of candidates.sort((a, b) => distance(a) - distance(b))) {
    const buffer = store.get(entry.id);
    if (buffer) return { entry, buffer };
  }
  return null;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
/** Velocity-sensitive attack: × 1.3 at vel 0 … × 1 near vel 0.5 … × 0.7 at vel 1 (0 B PCM, the same samples). */
export const attackShape = (vel: number): number => 1.3 - 0.6 * clamp01(Number.isFinite(vel) ? vel : 0.5);
const ratio = (cents: number) => 2 ** (cents / 1200);

function pitch(
  buffer: AudioBuffer, entry: HybridManifestEntry, at: number, midi: number, dur: number, vel: number, opts: SampleVoiceOptions,
) {
  if (!Number.isFinite(at) || !Number.isFinite(dur) || dur <= 0 || !Number.isFinite(midi)
    || !(velocityGain(vel) > 0) || !(buffer.duration > 0) || !(buffer.length > 0)) return null;
  const targetHz = opts.freqHz ?? midiToHz(midi);
  const rootHz = midiToHz(entry.rootMidi ?? midi);
  if (!Number.isFinite(targetHz) || targetHz <= 0 || !Number.isFinite(rootHz) || rootHz <= 0) return null;
  const r = targetHz / rootHz;
  // Never clamp beyond ±12 semitones: return null so the caller falls back to the in-tune procedural voice.
  if (r < 0.5 || r > 2) return null;
  return { targetHz, rate: r };
}

function output(
  ac: BaseAudioContext, entry: HybridManifestEntry, opts: SampleVoiceOptions, targetHz: number, vel: number,
  start: number, attack: number, relStart: number, end: number, warmth: number, level: number,
) {
  const env = ac.createGain();
  env.gain.setValueAtTime(0, start);
  // the transient follows the touch: a soft note blooms a little slower, a firm one speaks a little quicker
  env.gain.linearRampToValueAtTime(1, Math.min(start + attack * attackShape(vel), relStart));
  env.gain.setValueAtTime(1, relStart);
  env.gain.linearRampToValueAtTime(0, end);
  const cutoff = clamp((opts.lpHz ?? 2600) + (opts.lpVelHz ?? 1400) * clamp01(vel), 400, 7500);
  const lp = createLowpass(ac, cutoff * warmth);
  const pan = placedPanner(ac, opts.pan ?? 0, targetHz);
  const out = ac.createGain();
  out.gain.value = velocityGain(vel) * dbToGain(entry.trimDb) * (opts.gainScale ?? 1) * level;
  env.connect(lp).connect(pan).connect(out).connect(opts.destination);
  const nodes: AudioNode[] = [env, lp, pan, out];
  if (opts.bodyTapDb !== undefined && typeof ac.createDelay === "function") {
    const delay = ac.createDelay(), tap = ac.createGain();
    delay.delayTime.value = opts.bodyTapSec ?? 0.009;
    tap.gain.value = dbToGain(opts.bodyTapDb);
    const p = opts.pan ?? 0;
    const opp = Math.abs(p) < 0.35 ? (p >= 0 ? -0.58 : 0.58) : -p;
    const opposite = placedPanner(ac, opp, targetHz);
    lp.connect(delay).connect(tap).connect(opposite).connect(out);
    nodes.push(delay, tap, opposite);
  }
  return { env, lp, out, nodes };
}

const tailMarginOf = (opts: SampleVoiceOptions) =>
  Math.max(0.02, opts.bodyTapDb !== undefined ? Math.max(0, opts.bodyTapSec ?? 0.009) + 0.005 : 0);

export function triggerSampledOneShot(
  ac: BaseAudioContext, buffer: AudioBuffer, entry: HybridManifestEntry, at: number, midi: number, dur: number,
  vel: number, opts: SampleVoiceOptions,
): SynthVoice | null {
  const tuning = pitch(buffer, entry, at, midi, dur, vel, opts);
  if (!tuning) return null;
  const harmonic = opts.orn === "h";
  const rate = harmonic ? tuning.rate * 2 : tuning.rate;
  const start = Math.max(at, ac.currentTime);
  const attack = Math.max(0, opts.attackSec ?? 0.008), release = Math.max(0, opts.releaseSec ?? 0.22);
  const end = start + Math.max(0.001, Math.min(Math.max(attack, dur) + release, buffer.duration / rate));
  const relStart = Math.max(start + Math.min(attack, (end - start) * 0.5), end - release);
  const stopAt = end + tailMarginOf(opts);
  const { env, out, nodes } = output(ac, entry, opts, tuning.targetHz, vel, start, attack, relStart, end,
    harmonic ? 0.65 : 1, harmonic ? 0.5 : 1);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = rate;
  if (opts.orn === "s" || opts.orn === "p") {
    src.playbackRate.setValueAtTime(rate * ratio(opts.orn === "s" ? -20 : 20), start);
    src.playbackRate.exponentialRampToValueAtTime(rate, start + 0.065);
  }
  src.connect(env);
  nodes.push(src);
  src.start(start);
  src.stop(stopAt);
  return armOneShot(ac, [src], nodes, out, stopAt);
}

const FADE_IN = Float32Array.from({ length: 64 }, (_, i) => Math.sin(Math.PI * 0.5 * i / 63));
const FADE_OUT = FADE_IN.slice().reverse();
const MAX_SEGMENTS = 32;

function approach(param: AudioParam, start: number, rate: number, soundingHz: number, opts: SampleVoiceOptions): void {
  const prev = opts.prevFreqHz ?? 0;
  const connected = prev > 0 && Number.isFinite(prev);
  const cents = connected ? clamp(1200 * Math.log2(prev / soundingHz), -700, 700) : 0;
  const glide = Math.abs(cents) >= 5;
  if (opts.orn === "p" && !connected) { // the bamboo flute's pressed onset, unless it is tied to the last note
    param.setValueAtTime(rate * ratio(-25), start);
    param.exponentialRampToValueAtTime(rate, start + 0.11);
    return;
  }
  const meri = opts.orn === "s" ? -40 : 0;
  if (!glide && !meri) return;
  // Sum the two bends in cents, so the longer meri scoop can continue after a connected approach.
  param.setValueAtTime(rate * ratio((glide ? cents : 0) + meri), start);
  if (glide) {
    const seconds = clamp(0.055 + Math.abs(cents) / 12700, 0.055, 0.11);
    param.exponentialRampToValueAtTime(rate * ratio(meri * (1 - seconds / 0.18)), start + seconds);
  }
  if (meri) param.exponentialRampToValueAtTime(rate, start + 0.18);
}

export function triggerSampledSustained(
  ac: BaseAudioContext, buffer: AudioBuffer, entry: HybridManifestEntry, at: number, midi: number, dur: number,
  vel: number, opts: SampleVoiceOptions,
): SynthVoice | null {
  const tuning = pitch(buffer, entry, at, midi, dur, vel, opts);
  if (!tuning) return null;
  const { targetHz } = tuning, harmonic = opts.orn === "h", rate = harmonic ? 2 * tuning.rate : tuning.rate;
  const start = Math.max(at, ac.currentTime);
  const attack = Math.max(0, opts.attackSec ?? 0.085), release = Math.max(0, opts.releaseSec ?? 0.24);
  const ls = entry.loopStartSec ?? 0.75, le = Math.min(entry.loopEndSec ?? Math.min(1.95, buffer.duration - 0.1), buffer.duration);
  const xf = entry.xfadeSec ?? 0.28;
  const loop = dur + release > le / rate && ls >= 0 && xf > 0 && le - ls > xf * 1.1;
  // Keep the two automation curves on each segment disjoint, even for a narrow loop window.
  const fade = Math.min(xf, (le - ls) * 0.49) / rate;
  const step = (le - ls) / rate - fade;
  const firstEnd = le / rate;
  const playable = loop ? firstEnd + (MAX_SEGMENTS - 1) * step : buffer.duration / rate;
  const end = start + Math.min(dur + release, playable), noteEnd = end + tailMarginOf(opts);
  const relStart = Math.max(start + Math.min(attack, (end - start) * 0.5), end - release);
  const { env, out, nodes } = output(ac, entry, opts, targetHz, vel, start, attack, relStart, end,
    opts.orn === "s" ? 0.72 : harmonic ? 0.65 : 1, harmonic ? 0.5 : 1);
  const sources: AudioBufferSourceNode[] = [];

  for (let i = 0; i < MAX_SEGMENTS; i++) {
    const segStart = i === 0 ? start : start + firstEnd - fade + (i - 1) * step;
    const segEnd = start + firstEnd + i * step;
    const more = loop && segEnd < end && i + 1 < MAX_SEGMENTS;
    const src = ac.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    if (i === 0) approach(src.playbackRate, start, rate, harmonic ? 2 * targetHz : targetHz, opts);
    if (loop) {
      const gain = ac.createGain();
      if (i > 0) gain.gain.setValueCurveAtTime(FADE_IN, segStart, fade);
      if (more) gain.gain.setValueCurveAtTime(FADE_OUT, segEnd - fade, fade);
      src.connect(gain).connect(env);
      nodes.push(gain);
    } else src.connect(env);
    src.start(segStart, i === 0 ? 0 : ls);
    src.stop(loop ? Math.min(segEnd + 0.01, noteEnd) : noteEnd);
    sources.push(src);
    nodes.push(src);
    if (!more) break;
  }
  // VoicePool releases the entire graph when the primary (first) source ends.
  return armOneShot(ac, sources.reverse(), nodes, out, noteEnd);
}
