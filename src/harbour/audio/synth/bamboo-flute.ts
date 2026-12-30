/** Bamboo flute. One cached bore wave and a single shared pink loop feeding body and lip noise. */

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
export const BAMBOO_PAN_LIMIT = 0.32;
export const BAMBOO_VIBRATO_HZ = 4.9;
export const BAMBOO_VIBRATO_DELAY_SEC = 0.38;
export const BAMBOO_VIBRATO_MIN_NOTE_SEC = 0.85;
const RELEASE_SEC = 0.42;

// Relative to a nominal 0.72 RMS tone, the two bands retain about 32% and
// 28% of the shared pink RMS respectively, before the common seat filter.
const BODY_GAIN = 0.72 / (0.32 * SHARED_PINK_RMS);
export const BAMBOO_CHIFF_PEAK = (0.72 * 10 ** (-12 / 20)) / (0.28 * SHARED_PINK_RMS);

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
export function bambooVibratoCurve(len: number, depthCents: number, rate = BAMBOO_VIBRATO_HZ): Float32Array {
  const n = Math.max(2, Math.ceil(len * 64)), c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * len;
    const ease = Math.min(1, t / 0.5) ** 2 * Math.min(1, Math.max(0, (len - t) / 0.1));
    c[i] = depthCents * ease * Math.sin(2 * Math.PI * rate * t);
  }
  c[n - 1] = 0;
  return c;
}

export interface BambooFluteOptions {
  /** Requested pan; clamped into ±0.32 (default 0). */
  readonly pan?: number;
  /** Last sounding pitch for a connected approach, in Hz. */
  readonly prevFreqHz?: number;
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
  const prev = opts.prevFreqHz ?? 0;
  const connected = Number.isFinite(prev) && prev > 0;
  const kari = !connected && opts.orn === undefined && v > 0.72;
  if (connected || opts.orn === "p" || meri || kari) {
    const cents = connected ? Math.max(-700, Math.min(700, 1200 * Math.log2(prev / f))) : meri ? -40 : kari ? 10 : -25;
    const glide = connected ? 0.055 * (1 + Math.abs(cents) / 700) : meri ? 0.07 : kari ? 0.09 : 0.11;
    osc.detune.setValueAtTime(cents, start);
    osc.detune.linearRampToValueAtTime(0, start + glide);
  }
  if (held >= BAMBOO_VIBRATO_MIN_NOTE_SEC) {
    const vt = start + BAMBOO_VIBRATO_DELAY_SEC;
    const rate = BAMBOO_VIBRATO_HZ + 0.3 * Math.sin(start * 1.7 + f * 0.13);
    osc.detune.setValueCurveAtTime(bambooVibratoCurve(noteEnd - vt, 7 + 5 * v, rate), vt, noteEnd - vt);
  }
  const env = ac.createGain();
  env.gain.setValueAtTime(0, start);
  env.gain.setTargetAtTime(1, start, 0.025);
  if (held > 0.15) env.gain.setTargetAtTime(0.85, start + 0.15, Math.max(0.3, held));
  env.gain.setTargetAtTime(0, noteEnd, 0.06);

  // The hollow breath follows the bore's pressure envelope. The lip chiff
  // speaks a little sooner and trails off into the release.
  const buf = opts.noiseBuffer ?? sharedPinkBuffer(ac);
  const noise = ac.createBufferSource();
  noise.buffer = buf;
  noise.loop = true;
  const body = createBandpass(ac, Math.max(900, Math.min(1600, 1.8 * f)), 1.2);
  const halo = ac.createGain();
  halo.gain.value = BODY_GAIN * 10 ** ((meri ? -12 : -16) / 20);
  noise.connect(body).connect(halo).connect(env);
  const bp = createBandpass(ac, Math.max(2000, Math.min(3200, 2.8 * f)), 1.5);
  const breath = ac.createGain();
  const peakT = start + 0.014, air = BAMBOO_CHIFF_PEAK * 10 ** (-12 / 20);
  const fadeFrom = end - 0.08;
  breath.gain.setValueAtTime(0, start);
  breath.gain.linearRampToValueAtTime(BAMBOO_CHIFF_PEAK, peakT);
  breath.gain.setTargetAtTime(air, peakT, 0.045);
  breath.gain.setValueAtTime(air + (BAMBOO_CHIFF_PEAK - air) * Math.exp(-(fadeFrom - peakT) / 0.045), fadeFrom);
  breath.gain.linearRampToValueAtTime(0, end);
  noise.connect(bp).connect(breath);

  const seat = createLowpass(ac, 1500, BUTTERWORTH_Q_DB);
  seat.frequency.setValueAtTime(1500, start);
  seat.frequency.linearRampToValueAtTime(1500 + 1300 * v, start + 0.08);
  if (meri) seat.frequency.exponentialRampToValueAtTime(900, start + Math.min(0.6, held));
  const out = ac.createGain();
  out.gain.value = 0;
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
  return armOneShot(ac, [osc, noise], [osc, env, noise, body, halo, bp, breath, ...(lift ? [lift] : []), seat, out, pn], out, stopAt);
}
