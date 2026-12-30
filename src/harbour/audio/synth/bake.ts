/**
 * The modal bake kit every baked voice shares: bursts and decaying modes rendered in small slices, the zero-mean
 * seal, nearest-root lookup and the time-sliced bank that plays a live stand-in until its roots are ready.
 */

import { SLICE, Svf, clamp01, cos2Tail, dcBlock, recursiveOsc, seal } from "./kit";
import type { SynthVoice } from "./voice";

/** One decaying modal partial: frequency (Hz), initial amplitude, T60 (s). */
export interface Mode { readonly f: number; readonly g: number; readonly t60: number }
const BAKE_PEAK = 0.8;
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
function finishBake(out: Float32Array, sr: number, tailFrac: number, peak = BAKE_PEAK): void {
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

/** One time-sliced bake: its rate and a fresh generator. */
interface BakeJob { readonly sr: number; make(): Generator<void, Pcm> }

/** The shape every baked bank shares. */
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
