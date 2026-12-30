/**
 * Baren (Phase 2A-B): the printer's rubbing pad, one 500 ms circular stroke across the paper. Pink noise through
 * a bandpass (Q 1.1) whose centre circles 1.2 → 2.0 → 1.4 kHz, a gentle 2.5 Hz pressure swell, cosine fade in
 * and out to exact silence, a soft 1.3 kHz lowpass, very delicate (about −36 LUFS). Every node is disconnected
 * on `onended`.
 *
 * Also owns the compact shared pink-noise buffer (0.6 s at 16 kHz, 38 KB per context) the bamboo flute's
 * *utaguchi* breath reuses.
 */

import { BUTTERWORTH_Q_DB, createBandpass, createLowpass } from "../engine/filters";
import { makeRng } from "../engine/rng";
import { PinkFilter } from "./kit";
import { armOneShot, contextCache, type SynthVoice } from "./silk-pluck";

export const SHARED_PINK_SEC = 0.6;
export const SHARED_PINK_RATE = 16000;
/** RMS of the shared pink buffer. */
export const SHARED_PINK_RMS = 0.25;

const PINK = new WeakMap<BaseAudioContext, Map<number, AudioBuffer>>();

/** Equal-power crossfade length (32 ms at 16 kHz) so the shared buffer loops without a dip or seam click. */
const SHARED_PINK_XFADE = 512;

/** Pure: the shared pink PCM (seeded, RMS SHARED_PINK_RMS, seamless equal-power crossfaded loop). */
export function bakeSharedPink(seed = 0x5eed): Float32Array<ArrayBuffer> {
  const n = Math.round(SHARED_PINK_SEC * SHARED_PINK_RATE);
  const raw = new Float32Array(n + SHARED_PINK_XFADE), out = new Float32Array(n), r = makeRng(seed), p = new PinkFilter();
  for (let i = 0; i < 4096; i++) p.run(r() * 2 - 1);
  for (let i = 0; i < raw.length; i++) raw[i] = p.run(r() * 2 - 1);
  for (let i = 0; i < SHARED_PINK_XFADE; i++) {
    const theta = (Math.PI * 0.5 * (i + 0.5)) / SHARED_PINK_XFADE;
    out[i] = raw[i]! * Math.sin(theta) + raw[n + i]! * Math.cos(theta);
  }
  for (let i = SHARED_PINK_XFADE; i < n; i++) out[i] = raw[i]!;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += out[i]!;
  mean /= n;
  let ss = 0;
  for (let i = 0; i < n; i++) { const d = out[i]! - mean; ss += d * d; }
  const k = SHARED_PINK_RMS / Math.sqrt(ss / n || 1);
  for (let i = 0; i < n; i++) out[i] = (out[i]! - mean) * k;
  return out;
}

/** The shared 0.6 s pink buffer of this context (built once). */
export function sharedPinkBuffer(ac: BaseAudioContext): AudioBuffer {
  const cache = contextCache(PINK, ac);
  let b = cache.get(0);
  if (!b) {
    const pcm = bakeSharedPink();
    b = ac.createBuffer(1, pcm.length, SHARED_PINK_RATE);
    b.copyToChannel(pcm, 0);
    cache.set(0, b);
  }
  return b;
}

export const BAREN_SEC = 0.5;
/** Output level (linear): about −36 LUFS at unity volume. One-line trim for Phase 2A-C. */
export const BAREN_GAIN_SCALE = 0.32;
const CURVE_POINTS = 64;

export interface BarenOptions {
  readonly noiseBuffer?: AudioBuffer;
  /** Linear trim on top of BAREN_GAIN_SCALE (default 1). */
  readonly gain?: number;
  /** Seconds into the noise buffer to start from (varies the grain; default 0). */
  readonly offset?: number;
}

/** The stroke's amplitude curve: sin² in, cos² out, × a 2.5 Hz pressure swell (0.75 … 1). Exact zero at both ends. */
export function barenEnvelope(points = CURVE_POINTS): Float32Array {
  const c = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = i / (points - 1), t = x * BAREN_SEC;
    const fade = Math.sin(Math.PI * x) ** 2;
    const swell = 0.875 - 0.125 * Math.cos(2 * Math.PI * 2.5 * t);
    c[i] = fade * swell;
  }
  c[0] = 0; c[points - 1] = 0;
  return c;
}

/** One circular stroke at `at` into `destination`. Null when silent or the time is invalid. */
export function triggerBaren(ac: BaseAudioContext, destination: AudioNode, at: number, opts: BarenOptions = {}): SynthVoice | null {
  const level = BAREN_GAIN_SCALE * (opts.gain === undefined ? 1 : opts.gain > 0 && opts.gain < Infinity ? opts.gain : 0);
  if (!(level > 0) || !Number.isFinite(at)) return null;
  const start = Math.max(at, ac.currentTime), end = start + BAREN_SEC;
  const buf = opts.noiseBuffer ?? sharedPinkBuffer(ac);
  const src = ac.createBufferSource();
  src.buffer = buf;
  const bp = createBandpass(ac, 1200, 1.1);
  const centre = new Float32Array(CURVE_POINTS);
  for (let i = 0; i < CURVE_POINTS; i++) {
    const x = i / (CURVE_POINTS - 1);
    centre[i] = x < 0.5 ? 1200 + 800 * Math.sin(Math.PI * x) ** 2 : 1400 + 600 * Math.sin(Math.PI * x) ** 2;
  }
  bp.frequency.setValueCurveAtTime(centre, start, BAREN_SEC);
  const lp = createLowpass(ac, 1300, BUTTERWORTH_Q_DB);
  const env = ac.createGain();
  env.gain.value = 0;
  env.gain.setValueCurveAtTime(barenEnvelope(), start, BAREN_SEC);
  const out = ac.createGain();
  out.gain.value = level;
  src.connect(bp).connect(lp).connect(env).connect(out).connect(destination);
  const offset = Math.max(0, Math.min(Math.max(0, buf.duration - BAREN_SEC), opts.offset || 0));
  src.start(start, offset);
  src.stop(end + 0.005);
  return armOneShot(ac, [src], [src, bp, lp, env, out], out, end + 0.005);
}
