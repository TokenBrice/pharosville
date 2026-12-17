/**
 * Felt tine (Phase 2A-B): a live two-operator FM tine struck by felt. 0 bytes PCM, 0 ms startup.
 *
 * - Carrier at freqHz, modulator at freqHz + 0.7 Hz (a slow, living beat in the sidebands).
 * - Index I(t) = (0.6 + 1.4 · vel) · min(1, 600 / freqHz) · e^(−t / 0.18) + 0.12: a soft felt "thock" that
 *   settles to a pure tone; sidebands stay under 4 · freqHz. Applied as an FM depth of I(t) · f_mod Hz on the
 *   carrier's `frequency`.
 * - Amplitude: 4 ms attack, decay (τ 0.35 s) to 0.45, then T60 = 3.5 · (freqHz / 262)^(−0.5) s, truncated at
 *   min(dur + 2.5, 6.0) s with a 50 ms fade to exact silence before the oscillators stop.
 * - Sub-sideband highpass at max(40, 0.4 · freqHz) (Butterworth) between the envelope and the seat: the FM's
 *   first lower sideband f − f_mod folds to |−0.7| Hz (≈ −13 dB under the carrier at the thock); this keeps every
 *   sub-20 Hz component more than 40 dB down, so nothing pumps a woofer or a limiter.
 * - Warm seat lowpass at min(3200, 8 · freqHz) (Butterworth): 3–5 kHz ≥ 18 dB under 200–1200 Hz.
 * - Pan +0.20 … +0.35 (folded toward centre below 250 Hz by `place()`).
 * - Ornaments: h (a soft octave harmonic: 2 · freqHz, half the index, half the level), s (a −15¢ scoop).
 *
 * Range D3–D6.
 */

import { BUTTERWORTH_Q_DB, createHighpass, createLowpass } from "../engine/filters";
import { clamp01 } from "./kit";
import { armOneShot, placedPanner, velocityGain, type SynthVoice } from "./silk-pluck";

/** One-line loudness trim for Phase 2A-C (linear, after the velocity law). */
export const FELT_TINE_GAIN_SCALE = 0.4057;
export const FELT_TINE_PAN_MIN = 0.2;
export const FELT_TINE_PAN_MAX = 0.35;
export const FELT_TINE_MAX_SEC = 6;
export const FELT_TINE_FADE_SEC = 0.05;

export const feltTineT60 = (f: number): number => 3.5 * Math.pow(f / 262, -0.5);
/** Peak FM index (above the 0.12 floor) at velocity `vel`. */
export const feltTineIndex = (f: number, vel: number): number => (0.6 + 1.4 * clamp01(vel)) * Math.min(1, 600 / f);
export const feltTineSeatHz = (f: number): number => Math.min(3200, 8 * f);
/** The sub-sideband highpass corner. */
export const feltTineHpfHz = (f: number): number => Math.max(40, 0.4 * f);

export interface FeltTineOptions {
  /** Requested pan; clamped into +0.20 … +0.35 (default +0.28). */
  readonly pan?: number;
  readonly orn?: "s" | "h" | "p" | "r";
  readonly destination: AudioNode;
}

export function triggerFeltTine(
  ac: BaseAudioContext, at: number, freqHz: number, dur: number, vel: number, opts: FeltTineOptions,
): SynthVoice | null {
  if (!(freqHz > 0) || !Number.isFinite(freqHz) || !Number.isFinite(at)) return null;
  const harmonic = opts.orn === "h", f = harmonic ? 2 * freqHz : freqHz, v = clamp01(vel);
  const level = velocityGain(v) * FELT_TINE_GAIN_SCALE * (harmonic ? 0.5 : 1);
  if (!(level > 0)) return null;
  const start = Math.max(at, ac.currentTime);
  const end = start + Math.min(Math.max(0.05, dur) + 2.5, FELT_TINE_MAX_SEC);
  const fm = f + 0.7;

  const car = ac.createOscillator();
  car.frequency.value = f;
  const mod = ac.createOscillator();
  mod.frequency.value = fm;
  const depth = ac.createGain();
  const peak = feltTineIndex(f, v) * (harmonic ? 0.5 : 1);
  depth.gain.setValueAtTime((peak + 0.12) * fm, start);
  depth.gain.setTargetAtTime(0.12 * fm, start, 0.18);           // (0.12 + peak · e^(−t/0.18)) · f_mod
  mod.connect(depth).connect(car.frequency);
  if (opts.orn === "s") {
    for (const o of [car, mod]) { o.detune.setValueAtTime(-15, start); o.detune.linearRampToValueAtTime(0, start + 0.09); }
  }

  const env = ac.createGain();
  const settle = start + 0.004 + 3 * 0.35;
  env.gain.setValueAtTime(0, start);
  env.gain.linearRampToValueAtTime(1, start + 0.004);
  env.gain.setTargetAtTime(0.45, start + 0.004, 0.35);
  env.gain.setTargetAtTime(0, settle, feltTineT60(f) / 6.908);
  const hp = createHighpass(ac, feltTineHpfHz(f), BUTTERWORTH_Q_DB);
  const lp = createLowpass(ac, Math.min(feltTineSeatHz(f), ac.sampleRate * 0.45), BUTTERWORTH_Q_DB);
  const out = ac.createGain();
  out.gain.setValueAtTime(level, start);
  out.gain.setValueAtTime(level, end - FELT_TINE_FADE_SEC);
  out.gain.linearRampToValueAtTime(0, end);
  const pan = Math.max(FELT_TINE_PAN_MIN, Math.min(FELT_TINE_PAN_MAX, Number.isFinite(opts.pan) ? (opts.pan as number) : 0.28));
  const pn = placedPanner(ac, pan, f);
  car.connect(env).connect(hp).connect(lp).connect(out).connect(pn).connect(opts.destination);

  const stopAt = end + 0.005;
  for (const o of [car, mod]) { o.start(start); o.stop(stopAt); }
  return armOneShot(ac, [car, mod], [car, mod, depth, env, hp, lp, out, pn], out, stopAt);
}
