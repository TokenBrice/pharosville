/**
 * Wood marimba (Phase 2B-A): a baked modal *hinoki* bar struck by felt, D4–A5, replayed by resampling the nearest
 * of four exact 3-limit roots (D4 A4 D5 A5 @ 16 kHz), with a soft live sine stand-in until its root is baked.
 *
 * - Modes [1, 3.99, 9.87] × gains [1, 0.28, 0.06] × feltMalletGain(f_k, 1.1 ms); T60_1 = 0.85 · (f0 / D4)^−0.45 s,
 *   T60_k = T60_1 · (f_k / f_1)^−0.7. A 12 ms 170 Hz resonator thud at −18 dB. Modes ≥ 0.45 · sr are skipped.
 * - Root length min(0.85 · T60_1, 0.72) s (146,672 B in all). Voice LP min(1400 · 6^vel, 10 · f0, 3200) Hz.
 *
 * Also owns the shared Phase 2B bake kit (modal synthesis, zero-mean seal, the time-sliced bank, envelopes) the
 * water harp and struck bronze reuse.
 */

import { BUTTERWORTH_Q_DB, createLowpass } from "../engine/filters";
import { SLICE, Svf, clamp01, cos2Tail, dcBlock, feltMalletGain, recursiveOsc, seal } from "./kit";
import { SILK_D3_HZ, armOneShot, placedPanner, velocityGain, type SynthVoice } from "./silk-pluck";

// ---------------------------------------------------------------------------------------------------------
// shared Phase 2B bake kit
// ---------------------------------------------------------------------------------------------------------

/** One decaying modal partial: frequency (Hz), initial amplitude, T60 (s). */
export interface Mode { readonly f: number; readonly g: number; readonly t60: number }
export const BAKE_PEAK = 0.8;
export type Pcm = Float32Array<ArrayBuffer>;

/** Add a Hann-windowed sine burst (`hz` = 0: a unipolar Hann pulse) of `sec` into `out` from `offset`. */
export function addBurst(out: Float32Array, sr: number, hz: number, sec: number, gain: number, offset = 0): void {
  const m = Math.max(2, Math.min(out.length - offset, Math.round(sec * sr))), o = recursiveOsc(hz, sr, hz > 0 ? 0 : Math.PI / 2);
  const w = recursiveOsc(sr / (2 * m), sr);
  for (let i = 0; i < m; i++) { const h = w.next(); out[offset + i] += gain * h * h * o.next(); }
}

/**
 * DC block, peak-normalise to `peak`, cos² tail over `tailFrac` of the buffer, seal both ends, then remove the
 * residual mean with a Hann-weighted offset (ends stay EXACT zero, |mean| sinks to float rounding).
 */
export function finishBake(out: Float32Array, sr: number, tailFrac: number, peak = BAKE_PEAK): void {
  const n = out.length;
  dcBlock(out, sr);
  let p = 0;
  for (let i = 0; i < n; i++) p = Math.max(p, Math.abs(out[i]));
  const k = p > 0 ? peak / p : 0;
  for (let i = 0; i < n; i++) out[i] *= k;
  cos2Tail(out, Math.floor(tailFrac * n));
  seal(out, Math.max(2, Math.round(0.0003 * sr)), 1);
  let s = 0, ws = 0, w = recursiveOsc(sr / (2 * (n - 1)), sr);
  for (let i = 0; i < n; i++) { const h = w.next(); s += out[i]; ws += h * h; }
  w = recursiveOsc(sr / (2 * (n - 1)), sr);
  for (let i = 0; i < n; i++) { const h = w.next(); out[i] -= (s / ws) * h * h; }
  out[0] = 0; out[n - 1] = 0;
}

/**
 * Bake `n` samples of decaying modes (recursive oscillators, partials ≥ 0.45 · sr skipped) over whatever `pre`
 * writes first, through 2-pole Butterworth lowpasses at `lp`, then `finishBake`. Yields every SLICE samples.
 */
export function* modalSynth(
  sr: number, n: number, modes: readonly Mode[], lp: readonly number[], tailFrac: number, pre?: (out: Pcm) => void,
): Generator<void, Pcm> {
  const out = new Float32Array(n);
  pre?.(out);
  const live = modes.filter((m) => m.f > 0 && m.f < sr * 0.45 && m.g > 0);
  const osc = live.map((m) => recursiveOsc(m.f, sr)), amp = live.map((m) => m.g), dec = live.map((m) => Math.pow(10, -3 / (m.t60 * sr)));
  const lps = lp.map((f) => new Svf(sr).set(f, Math.SQRT1_2));
  for (let i = 0; i < n; i++) {
    let v = out[i];
    for (let k = 0; k < osc.length; k++) { v += amp[k] * osc[k].next(); amp[k] *= dec[k]; }
    for (const f of lps) { f.run(v); v = f.lp; }
    out[i] = v;
    if (i % SLICE === SLICE - 1) yield;
  }
  finishBake(out, sr, tailFrac);
  return out;
}

/** Run a bake generator to completion (Node, tests, offline). */
export function bakeNow<T>(g: Generator<void, T>): T {
  for (;;) { const s = g.next(); if (s.done) return s.value; }
}

/** Index of the root nearest `f` in log-frequency. */
export function nearestRoot(roots: readonly number[], f: number): number {
  let best = 0;
  for (let i = 1; i < roots.length; i++) if (Math.abs(Math.log2(f / roots[i])) < Math.abs(Math.log2(f / roots[best]))) best = i;
  return best;
}

/** A sine oscillator at `hz`. */
export function sine(ac: BaseAudioContext, hz: number): OscillatorNode {
  const o = ac.createOscillator();
  o.frequency.value = hz;
  return o;
}

/** An output gain holding `level` from `start`, fading linearly to exact zero over the last `fade` s before `end`. */
export function fadeGain(ac: BaseAudioContext, level: number, start: number, end: number, fade: number): GainNode {
  const g = ac.createGain();
  g.gain.value = 0;
  g.gain.setValueAtTime(level, start);
  g.gain.setValueAtTime(level, Math.max(start, end - fade));
  g.gain.linearRampToValueAtTime(0, end);
  return g;
}

/** 0 → `peak` over `attack`, then an exponential decay to −60 dB over `t60` from `decayAt`. */
export function decayEnv(ac: BaseAudioContext, start: number, attack: number, t60: number, peak = 1, decayAt = start + attack): GainNode {
  const g = ac.createGain();
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(peak, start + attack);
  g.gain.setTargetAtTime(0, decayAt, t60 / 6.908);
  return g;
}

/** A buffer source replaying `buf` at `rate`. */
export function bufferSource(ac: BaseAudioContext, buf: AudioBuffer, rate: number): AudioBufferSourceNode {
  const s = ac.createBufferSource();
  s.buffer = buf;
  s.playbackRate.value = rate;
  return s;
}

/** One time-sliced bake: its rate and a fresh generator. */
export interface BakeJob { readonly sr: number; make(): Generator<void, Pcm> }

/** The shape every baked Phase 2B bank shares (matches SilkPluckBank's). */
export interface BakedVoiceBank<O> {
  /** Bytes of baked PCM held. */
  readonly bytes: number;
  /** Every job baked. */
  readonly ready: boolean;
  /** Bake for about `budgetMs` (≤ SLICE samples per step). True once every job is baked. */
  work(budgetMs: number): boolean;
  bakeAllSync(): void;
  trigger(at: number, freqHz: number, dur: number, vel: number, opts: O): SynthVoice | null;
  dispose(): void;
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** A bank baking `jobs` in order; `play` receives the buffers baked so far (null = use a live stand-in). */
export function bakedBank<O>(
  ac: BaseAudioContext, jobs: readonly BakeJob[],
  play: (bufs: readonly (AudioBuffer | null)[], start: number, f: number, dur: number, v: number, opts: O) => SynthVoice | null,
): BakedVoiceBank<O> {
  const bufs: (AudioBuffer | null)[] = jobs.map(() => null);
  let next = 0, gen: Generator<void, Pcm> | null = null, bytes = 0, disposed = false;
  const step = (): boolean => {
    if (disposed || next >= jobs.length) return true;
    gen ??= jobs[next].make();
    const s = gen.next();
    if (s.done) {
      const b = ac.createBuffer(1, s.value.length, jobs[next].sr);
      b.copyToChannel(s.value, 0);
      bufs[next++] = b;
      bytes += s.value.length * 4;
      gen = null;
    }
    return next >= jobs.length;
  };
  return {
    get bytes() { return bytes; },
    get ready() { return !disposed && next >= jobs.length; },
    work(budgetMs) {
      const t0 = now();
      for (;;) {
        if (step()) return true;
        if (now() - t0 >= budgetMs) return false;
      }
    },
    bakeAllSync() { while (!step()) { /* keep baking */ } },
    trigger(at, freqHz, dur, vel, opts) {
      if (disposed || !(freqHz > 0) || !Number.isFinite(freqHz) || !Number.isFinite(at)) return null;
      return play(bufs, Math.max(at, ac.currentTime), freqHz, dur, clamp01(vel), opts);
    },
    dispose() { disposed = true; gen = null; bufs.fill(null); bytes = 0; },
  };
}

// ---------------------------------------------------------------------------------------------------------
// the marimba
// ---------------------------------------------------------------------------------------------------------

/** One-line loudness trim (linear, after the velocity law). */
export const WOOD_MARIMBA_GAIN_SCALE = 0.5072;
export const WOOD_MARIMBA_MODES: readonly { readonly r: number; readonly g: number }[] = [{ r: 1, g: 1 }, { r: 3.99, g: 0.28 }, { r: 9.87, g: 0.06 }];
/** D4 A4 D5 A5: exact 3-limit roots. */
export const WOOD_MARIMBA_ROOTS: readonly number[] = [2, 3, 4, 6].map((k) => SILK_D3_HZ * k);
export const WOOD_MARIMBA_RATE = 16000;
export const WOOD_MARIMBA_PCM_BUDGET = 155_000;
export const WOOD_MARIMBA_PAN = -0.12;
const MALLET_SEC = 0.0011, STANDIN = 0.6;

export const woodMarimbaT60 = (f0: number): number => 0.85 * Math.pow(f0 / (2 * SILK_D3_HZ), -0.45);
export const woodMarimbaSamples = (f0: number): number => Math.ceil(Math.min(0.85 * woodMarimbaT60(f0), 0.72) * WOOD_MARIMBA_RATE);
export const woodMarimbaBankBytes = (): number => WOOD_MARIMBA_ROOTS.reduce((s, f) => s + woodMarimbaSamples(f) * 4, 0);
export const woodMarimbaLpHz = (f0: number, vel: number, sr: number): number => Math.min(1400 * Math.pow(6, clamp01(vel)), 10 * f0, 3200, sr * 0.45);

/** Bake one marimba root. */
export function woodMarimbaSynth(f0: number): Generator<void, Pcm> {
  const t1 = woodMarimbaT60(f0);
  const modes = WOOD_MARIMBA_MODES.map(({ r, g }) => ({ f: r * f0, g: g * feltMalletGain(r * f0, MALLET_SEC), t60: t1 * Math.pow(r, -0.7) }));
  return modalSynth(WOOD_MARIMBA_RATE, woodMarimbaSamples(f0), modes, [3200], 0.3,
    (o) => addBurst(o, WOOD_MARIMBA_RATE, 170, 0.012, modes[0].g * 10 ** (-18 / 20)));
}

export interface WoodMarimbaOptions { readonly pan?: number; readonly destination: AudioNode }

export function createWoodMarimbaBank(ac: BaseAudioContext): BakedVoiceBank<WoodMarimbaOptions> {
  const jobs = WOOD_MARIMBA_ROOTS.map((f) => ({ sr: WOOD_MARIMBA_RATE, make: () => woodMarimbaSynth(f) }));
  return bakedBank(ac, jobs, (bufs, start, f, _dur, v, opts) => {
    const level = velocityGain(v) * WOOD_MARIMBA_GAIN_SCALE;
    if (!(level > 0)) return null;
    const i = nearestRoot(WOOD_MARIMBA_ROOTS, f), root = WOOD_MARIMBA_ROOTS[i], buf = bufs[i], rate = f / root;
    const end = start + woodMarimbaSamples(root) / WOOD_MARIMBA_RATE / rate, stopAt = end + 0.005;
    const lp = createLowpass(ac, woodMarimbaLpHz(f, v, ac.sampleRate), BUTTERWORTH_Q_DB);
    const out = fadeGain(ac, buf ? level : level * STANDIN, start, end, 0.04), pn = placedPanner(ac, opts.pan ?? WOOD_MARIMBA_PAN, f);
    lp.connect(out).connect(pn).connect(opts.destination);
    let src: AudioScheduledSourceNode, nodes: AudioNode[];
    if (buf) { src = bufferSource(ac, buf, rate); src.connect(lp); nodes = [src, lp, out, pn]; }
    else { const env = decayEnv(ac, start, 0.002, woodMarimbaT60(f)); src = sine(ac, f); src.connect(env).connect(lp); nodes = [src, env, lp, out, pn]; }
    src.start(start);
    src.stop(stopAt);
    return armOneShot(ac, [src], nodes, out, stopAt);
  });
}
