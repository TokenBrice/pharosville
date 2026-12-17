/**
 * Bamboo flute (Phase 2A-B): a live *fue* / *shakuhachi*-inspired voice. 0 bytes PCM beyond the shared 38 KB
 * pink buffer (or one passed in).
 *
 * - Tone: one cached PeriodicWave per (context, quarter-semitone): harmonics up to max(2, ⌊3600 / f0⌋) with
 *   weights [1, 0.22, 0.12, 0.06, 0.035, 0.02, 0.012, 0.008] (then ∝ 1/k²), the two bore resonances
 *   (+4 dB @ 650 Hz, +2.5 dB @ 1.9 kHz, Q 2) folded into the coefficients.
 * - *Utaguchi* chiff: looping pink → bandpass clamp(2.6 · f0, 1800, 3200) Hz (Q 1.4), peaking −8 dB relative to
 *   the tone at 8 ms, decaying (τ 35 ms) to a −20 dB breath halo (−16 dB on *meri*) through the release.
 * - Pitch on `detune`, piecewise ramps and one value curve, no LFO nodes: `s` *meri* scoop −40¢ → 0 over 70 ms;
 *   `p` approaches from −25¢ over 110 ms with a small breath swell. Gentle delayed vibrato (4.8 Hz, 8–12¢)
 *   from 400 ms on notes ≥ 0.85 s.
 * - Seat lowpass 1.8–2.4 kHz (by velocity), gliding 2.0 kHz → 950 Hz on *meri*. Pan ±0.10.
 */

import { BUTTERWORTH_Q_DB, createBandpass, createLowpass } from "../engine/filters";
import { SHARED_PINK_RMS, sharedPinkBuffer } from "./baren";
import { clamp01 } from "./kit";
import { armOneShot, contextCache, placedPanner, velocityGain, type SynthVoice } from "./silk-pluck";

/** One-line loudness trim for Phase 2A-C (linear, after the velocity law). */
export const BAMBOO_FLUTE_GAIN_SCALE = 0.1949;
export const BAMBOO_BASE_WEIGHTS: readonly number[] = [1, 0.22, 0.12, 0.06, 0.035, 0.02, 0.012, 0.008];
export const BAMBOO_BORE: readonly { readonly hz: number; readonly db: number; readonly q: number }[] = [
  { hz: 650, db: 4, q: 2 },
  { hz: 1900, db: 2.5, q: 2 },
];
export const BAMBOO_PAN_LIMIT = 0.1;
export const BAMBOO_VIBRATO_HZ = 4.8;
export const BAMBOO_VIBRATO_DELAY_SEC = 0.4;
export const BAMBOO_VIBRATO_MIN_NOTE_SEC = 0.85;
const RELEASE_SEC = 0.42;
/**
 * Chiff gain that puts the bandpassed noise 8 dB under the tone at its peak: the tone's RMS (~0.72) × 10^(−8/20)
 * over the RMS a Q 1.4 band (~1 octave) keeps of the shared pink buffer (8.6 oct at SHARED_PINK_RMS).
 */
export const BAMBOO_CHIFF_PEAK = (0.72 * Math.pow(10, -8 / 20)) / (SHARED_PINK_RMS * Math.sqrt(1 / 8.6));

/** Analog peaking-EQ magnitude (linear) at `f` for a resonance at `fc`. */
function peakingMag(f: number, fc: number, db: number, q: number): number {
  const A = Math.pow(10, db / 40), x = f / fc, re = 1 - x * x;
  return Math.sqrt((re * re + (x * A / q) ** 2) / (re * re + (x / (A * q)) ** 2));
}

/** Pure: the flute's harmonic amplitudes at fundamental `f0` (index k − 1 = harmonic k). */
export function bambooHarmonics(f0: number): Float32Array {
  const K = Math.max(2, Math.floor(3600 / f0)), a = new Float32Array(K);
  for (let k = 1; k <= K; k++) {
    let w = k <= BAMBOO_BASE_WEIGHTS.length ? BAMBOO_BASE_WEIGHTS[k - 1] : BAMBOO_BASE_WEIGHTS[7] * (8 / k) ** 2;
    for (const b of BAMBOO_BORE) w *= peakingMag(k * f0, b.hz, b.db, b.q);
    a[k - 1] = w;
  }
  return a;
}

const WAVES = new WeakMap<BaseAudioContext, Map<number, PeriodicWave>>();
/** Quarter-semitone cache key. */
export const waveKey = (f: number): number => Math.round(48 * Math.log2(f / 440));
function fluteWave(ac: BaseAudioContext, f0: number): PeriodicWave {
  const cache = contextCache(WAVES, ac), key = waveKey(f0);
  let w = cache.get(key);
  if (!w) {
    const h = bambooHarmonics(440 * Math.pow(2, key / 48)), re = new Float32Array(h.length + 1), im = new Float32Array(h.length + 1);
    im.set(h, 1);
    w = ac.createPeriodicWave(re, im, { disableNormalization: true });
    cache.set(key, w);
  }
  return w;
}

/** The vibrato detune curve (cents) for a vibrato segment of `len` s: eased in over 0.5 s, out to 0 over 0.1 s. */
export function bambooVibratoCurve(len: number, depthCents: number): Float32Array {
  const n = Math.max(2, Math.ceil(len * 64)), c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * len;
    const ease = Math.min(1, t / 0.5) ** 2 * Math.min(1, Math.max(0, (len - t) / 0.1));
    c[i] = depthCents * ease * Math.sin(2 * Math.PI * BAMBOO_VIBRATO_HZ * t);
  }
  c[n - 1] = 0;
  return c;
}

export interface BambooFluteOptions {
  /** Requested pan; clamped into ±0.10 (default 0). */
  readonly pan?: number;
  readonly orn?: "s" | "h" | "p" | "r";
  readonly destination: AudioNode;
  /** A pink-noise buffer to use instead of the shared one. */
  readonly noiseBuffer?: AudioBuffer;
}

export function triggerBambooFlute(
  ac: BaseAudioContext, at: number, freqHz: number, dur: number, vel: number, opts: BambooFluteOptions,
): SynthVoice | null {
  if (!(freqHz > 0) || !Number.isFinite(freqHz) || !Number.isFinite(at)) return null;
  const harmonic = opts.orn === "h", meri = opts.orn === "s", f = harmonic ? 2 * freqHz : freqHz, v = clamp01(vel);
  const level = velocityGain(v) * BAMBOO_FLUTE_GAIN_SCALE * (harmonic ? 0.5 : 1);
  if (!(level > 0)) return null;
  const start = Math.max(at, ac.currentTime), held = Math.max(0.12, Number.isFinite(dur) ? dur : 0.12);
  const noteEnd = start + held, end = noteEnd + RELEASE_SEC;

  // tone
  const osc = ac.createOscillator();
  osc.setPeriodicWave(fluteWave(ac, f));
  osc.frequency.value = f;
  if (meri || opts.orn === "p") {
    osc.detune.setValueAtTime(meri ? -40 : -25, start);
    osc.detune.linearRampToValueAtTime(0, start + (meri ? 0.07 : 0.11));
  }
  if (held >= BAMBOO_VIBRATO_MIN_NOTE_SEC) {
    const vt = start + BAMBOO_VIBRATO_DELAY_SEC;
    osc.detune.setValueCurveAtTime(bambooVibratoCurve(noteEnd - vt, 8 + 4 * v), vt, noteEnd - vt);
  }
  const env = ac.createGain();
  env.gain.setValueAtTime(0, start);
  env.gain.setTargetAtTime(1, start, 0.025);
  env.gain.setTargetAtTime(0.85, start + 0.15, Math.max(0.3, held));
  env.gain.setTargetAtTime(0, noteEnd, 0.06);

  // utaguchi breath
  const buf = opts.noiseBuffer ?? sharedPinkBuffer(ac);
  const noise = ac.createBufferSource();
  noise.buffer = buf;
  noise.loop = true;
  const bp = createBandpass(ac, Math.max(1800, Math.min(3200, 2.6 * f)), 1.4);
  const breath = ac.createGain();
  const peakT = start + 0.008, halo = BAMBOO_CHIFF_PEAK * Math.pow(10, ((meri ? -16 : -20) + 8) / 20);
  const fadeFrom = end - 0.08;
  breath.gain.setValueAtTime(0, start);
  breath.gain.linearRampToValueAtTime(BAMBOO_CHIFF_PEAK, peakT);
  breath.gain.setTargetAtTime(halo, peakT, 0.035);
  breath.gain.setValueAtTime(halo + (BAMBOO_CHIFF_PEAK - halo) * Math.exp(-(fadeFrom - peakT) / 0.035), fadeFrom);
  breath.gain.linearRampToValueAtTime(0, end);
  noise.connect(bp).connect(breath);

  // seat, level, place
  const seat = createLowpass(ac, meri ? 2000 : 1800 + 600 * v, BUTTERWORTH_Q_DB);
  if (meri) {
    seat.frequency.setValueAtTime(2000, start);
    seat.frequency.exponentialRampToValueAtTime(950, start + Math.min(0.6, held));
  }
  const out = ac.createGain();
  out.gain.setValueAtTime(level, start);
  out.gain.setValueAtTime(level, end - 0.05);
  out.gain.linearRampToValueAtTime(0, end);
  const pan = Math.max(-BAMBOO_PAN_LIMIT, Math.min(BAMBOO_PAN_LIMIT, Number.isFinite(opts.pan) ? (opts.pan as number) : 0));
  const pn = placedPanner(ac, pan, f);
  osc.connect(env).connect(seat);
  const lift = opts.orn === "p" ? ac.createGain() : null;
  if (lift) {
    lift.gain.setValueAtTime(1, start);
    lift.gain.linearRampToValueAtTime(10 ** (2 / 20), start + 0.08);
    lift.gain.setTargetAtTime(1, start + 0.08, 0.035);
    breath.connect(lift).connect(seat);
  } else breath.connect(seat);
  seat.connect(out).connect(pn).connect(opts.destination);

  const stopAt = end + 0.005;
  osc.start(start); osc.stop(stopAt);
  noise.start(start, buf.duration > 0 ? start % buf.duration : 0); noise.stop(stopAt);
  return armOneShot(ac, [osc, noise], [osc, env, noise, bp, breath, ...(lift ? [lift] : []), seat, out, pn], out, stopAt);
}
