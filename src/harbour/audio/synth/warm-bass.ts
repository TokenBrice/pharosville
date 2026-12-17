/**
 * Warm bass (Phase 2B-A): a low silk / *biwa* string, live (0 B PCM, 0 ms startup), E2–C4.
 *
 * - Cached PeriodicWave: harmonics [1, 0.45 (0.32 without the laptop lift), 0.16, 0.06, 0.025] plus faint *sawari*
 *   buzz partials 7–10 at ≈ −42 dB (0.008, 0.006, 0.0045, 0.003), × (1 + 2 · sawari), sawari quantised to 0.1.
 * - Pluck (default): 6 ms attack, τ 0.9 s decay, truncated at min(max(0.1, dur) + 2, 5) s with a 40 ms fade;
 *   Butterworth LP falling min(6 · f0, 1400) → 2.5 · f0 (τ 0.25 s).
 * - Drone: 450 ms equal-power crossfades, a gentle swell on longer notes and a fixed LP at 2.6 · f0.
 * - Butterworth HPF 42 Hz, fixed centre pan.
 */

import { BUTTERWORTH_Q_DB, createHighpass, createLowpass } from "../engine/filters";
import { clamp01 } from "./kit";
import { armOneShot, contextCache, velocityGain, type SynthVoice } from "./silk-pluck";
import { decayEnv, fadeGain } from "./wood-marimba";

/** One-line loudness trim (linear, after the velocity law). */
export const WARM_BASS_GAIN_SCALE = 0.095;
export const WARM_BASS_HPF_HZ = 42;
export const WARM_BASS_TAU_SEC = 0.9;
export const WARM_BASS_MAX_SEC = 5;
export const WARM_BASS_FADE_SEC = 0.04;

/** Amplitudes of harmonics 1..10 (sawari 0..1 lifts 7–10). */
export function warmBassHarmonics(sawari = 0, laptopLift = true): number[] {
  const s = 1 + 2 * clamp01(Number.isFinite(sawari) ? sawari : 0);
  return [1, laptopLift ? 0.45 : 0.32, 0.16, 0.06, 0.025, 0, 0.008 * s, 0.006 * s, 0.0045 * s, 0.003 * s];
}
export const WARM_BASS_HARMONICS: readonly number[] = warmBassHarmonics();

const WAVES = new WeakMap<BaseAudioContext, Map<number, PeriodicWave>>();
function warmWave(ac: BaseAudioContext, sawari: number, lift: boolean): PeriodicWave {
  const q = Math.round(clamp01(Number.isFinite(sawari) ? sawari : 0) * 10), key = 2 * q + (lift ? 1 : 0), cache = contextCache(WAVES, ac);
  let w = cache.get(key);
  if (!w) {
    const h = warmBassHarmonics(q / 10, lift), re = new Float32Array(h.length + 1), im = new Float32Array(h.length + 1);
    h.forEach((a, k) => { im[k + 1] = a; });
    w = ac.createPeriodicWave(re, im, { disableNormalization: true });
    cache.set(key, w);
  }
  return w;
}

export interface WarmBassOptions {
  readonly mode?: "pluck" | "drone";
  /** 0..1 (default 0). */
  readonly sawari?: number;
  /** Default true: second harmonic 0.45 (else 0.32) so small speakers still hear the line. */
  readonly laptopLift?: boolean;
  readonly destination: AudioNode;
}

const DRONE_FADE_SEC = 0.45;
const attack = new Float32Array(33), release = new Float32Array(33), swellCurve = new Float32Array(32);
for (let i = 0; i < attack.length; i++) {
  attack[i] = release[attack.length - 1 - i] = Math.sin(Math.PI * 0.5 * i / (attack.length - 1));
}
for (let i = 0; i < swellCurve.length; i++) {
  const x = i / (swellCurve.length - 1);
  swellCurve[i] = 1 - (x < 0.5 ? 0.14 : 0.08) * Math.cos(Math.PI * x) ** 2;
}

function droneEnv(ac: BaseAudioContext, start: number, hold: number) {
  const env = ac.createGain();
  env.gain.setValueCurveAtTime(attack, start, DRONE_FADE_SEC);
  env.gain.setValueCurveAtTime(release, start + hold, DRONE_FADE_SEC);
  return env;
}

export function triggerWarmBass(
  ac: BaseAudioContext, at: number, freqHz: number, dur: number, vel: number, opts: WarmBassOptions,
): SynthVoice | null {
  if (!(freqHz > 0) || !Number.isFinite(freqHz) || !Number.isFinite(at)) return null;
  const level = velocityGain(vel) * WARM_BASS_GAIN_SCALE;
  if (!(level > 0)) return null;
  const drone = opts.mode === "drone", start = Math.max(at, ac.currentTime), d = Math.max(0.1, Number.isFinite(dur) ? dur : 0);
  const hold = Math.max(0.5, d), end = start + (drone ? hold + 0.5 : Math.min(d + 2, WARM_BASS_MAX_SEC)), stopAt = end + 0.005;
  const osc = ac.createOscillator();
  osc.setPeriodicWave(warmWave(ac, opts.sawari ?? 0, opts.laptopLift !== false));
  osc.frequency.value = freqHz;
  const env = drone ? droneEnv(ac, start, hold) : decayEnv(ac, start, 0.006, WARM_BASS_TAU_SEC * 6.908);
  const hp = createHighpass(ac, WARM_BASS_HPF_HZ, BUTTERWORTH_Q_DB);
  const top = Math.min(6 * freqHz, 1400, ac.sampleRate * 0.45);
  const lp = createLowpass(ac, drone ? Math.min(2.6 * freqHz, 900, ac.sampleRate * 0.45) : top, BUTTERWORTH_Q_DB);
  if (!drone) { lp.frequency.setValueAtTime(top, start); lp.frequency.setTargetAtTime(Math.min(2.5 * freqHz, top), start, 0.25); }
  const out = fadeGain(ac, level, start, end, drone ? 0.08 : WARM_BASS_FADE_SEC), pn = ac.createStereoPanner();
  pn.pan.value = 0;
  const nodes: AudioNode[] = [osc, env, hp, lp, out, pn];
  osc.connect(env);
  if (drone && hold >= 2) {
    const swell = ac.createGain();
    swell.gain.setValueCurveAtTime(swellCurve, start, hold);
    env.connect(swell).connect(hp);
    nodes.push(swell);
  } else env.connect(hp);
  hp.connect(lp).connect(out).connect(pn).connect(opts.destination);
  osc.start(start);
  osc.stop(stopAt);
  return armOneShot(ac, [osc], nodes, out, stopAt);
}
