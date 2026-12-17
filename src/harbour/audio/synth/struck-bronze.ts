/**
 * Struck bronze (Phase 2B-A): a felt-struck *rin* (never bowed) and a distant D2 *bonshō*, plus Phase 3's One Third.
 *
 * - *Rin*: modes [1, 2.83, 5.42, 8.77] × gains [1, 0.48, 0.22, 0.08] × feltMalletGain(f, 1.5 ms), each split into an
 *   *unari* beating pair Δ_j = 0.9 · √(f_j / f_1) Hz, T60_j = 2.6 · (f_j / f_1)^−1.1 s, a 6 ms 180 Hz felt thud.
 *   Roots A4 D5 @ 10 kHz, [1.35, 1.10] s (98,000 B). Hard-faded by 2.5 s. `flageolet`: a soft, bodyless octave ping.
 * - *Bonshō* (D2 = 73.415 Hz): baked strike/clang partials [1.98, 2.66, 3.43, 4.41] · f0 (pairs ±0.7 Hz), an 8 ms
 *   *shumoku* contact and a 60 Hz thump, offline 2-pole LP 1.4 kHz; 1.1 s @ 8 kHz (35,200 B). The fundamental is
 *   NOT baked: a live hum pair (f0, f0 + 0.75 Hz) starts AT the strike (no crossfade, no comb), 18 ms attack, T60
 *   min(tailSec ?? 22, 32) s, 150 ms fade to silence; all of it through a 1.4 kHz LP in one one-shot.
 * - One Third (Phase 3 recovery only): a live 1468.3 / 1469.0 Hz pair (0.7 Hz beat) and a −24 dB 2936.6 Hz overtone.
 */

import { BUTTERWORTH_Q_DB, createHighpass, createLowpass } from "../engine/filters";
import { streamRng } from "../engine/rng";
import { ONE_THIRD_HZ } from "../music/music-clock";
import { feltMalletGain, recursiveOsc } from "./kit";
import { SILK_D3_HZ, armOneShot, placedPanner, velocityGain, type SynthVoice } from "./silk-pluck";
import {
  type BakedVoiceBank, type Mode, type Pcm, addBurst, bakedBank, bufferSource, decayEnv, fadeGain, modalSynth, nearestRoot, sine,
} from "./wood-marimba";

/** One-line loudness trims (linear, after the velocity law). */
export const STRUCK_BRONZE_GAIN_SCALE = 0.26;
export const BONSHO_GAIN_SCALE = 0.42;
export const ONE_THIRD_GAIN_SCALE = 0.14;
export const STRUCK_BRONZE_PCM_BUDGET = 145_000;

export const RIN_MODES: readonly { readonly r: number; readonly g: number }[] = [{ r: 1, g: 1 }, { r: 2.83, g: 0.48 }, { r: 5.42, g: 0.22 }, { r: 8.77, g: 0.08 }];
/** A4 D5: exact 3-limit roots. */
export const RIN_ROOTS: readonly number[] = [3, 4].map((k) => SILK_D3_HZ * k);
export const RIN_SEC: readonly number[] = [1.35, 1.1];
export const RIN_RATE = 10000;
export const RIN_MAX_SEC = 2.5;
export const rinT60 = (r: number): number => 2.6 * Math.pow(r, -1.1);
export const rinSamples = (i: number): number => Math.round(RIN_SEC[i] * RIN_RATE);

export const BONSHO_HZ = SILK_D3_HZ / 2;
export const BONSHO_PARTIALS: readonly number[] = [1.98, 2.66, 3.43, 4.41];
const BONSHO_GAINS = [0.8, 1, 0.7, 0.45], BONSHO_T60 = [2.2, 1.8, 1.5, 1.2];
export const BONSHO_RATE = 8000;
export const BONSHO_SEC = 1.1;
export const BONSHO_LP_HZ = 1400;
export const BONSHO_HUM_BEAT_HZ = 0.75;
export const BONSHO_MAX_TAIL_SEC = 32;
const BONSHO_HUM = 0.5, STANDIN = 0.6;

/** The One Third: the music clock's own constant (5 · D4 = 1468.3 Hz), never re-declared here. */
export { ONE_THIRD_HZ };
export const ONE_THIRD_BEAT_HZ = 0.7;
export const ONE_THIRD_SEC = 6.5;

const bonshoSamples = Math.round(BONSHO_SEC * BONSHO_RATE);
export const struckBronzeBankBytes = (): number => 4 * (rinSamples(0) + rinSamples(1) + bonshoSamples);

/** Bake rin root `i`. */
export function rinSynth(i: number): Generator<void, Pcm> {
  const f0 = RIN_ROOTS[i];
  const modes = RIN_MODES.flatMap(({ r, g }): Mode[] => {
    const f = r * f0, d = 0.9 * Math.sqrt(r), a = (g * feltMalletGain(f, 0.0015)) / 2, t60 = rinT60(r);
    return [{ f: f - d / 2, g: a, t60 }, { f: f + d / 2, g: a, t60 }];
  });
  return modalSynth(RIN_RATE, rinSamples(i), modes, [3400], 0.35, (o) => addBurst(o, RIN_RATE, 180, 0.006, 0.1 * modes[0].g));
}

/** Bake the bonshō strike (upper partials, shumoku contact, thump; no fundamental). */
export function bonshoSynth(seed: number): Generator<void, Pcm> {
  const modes = BONSHO_PARTIALS.flatMap((r, k): Mode[] => [-0.7, 0.7].map((d) => ({ f: r * BONSHO_HZ + d, g: BONSHO_GAINS[k] / 2, t60: BONSHO_T60[k] })));
  return modalSynth(BONSHO_RATE, bonshoSamples, modes, [BONSHO_LP_HZ], 0.45, (o) => {
    const rng = streamRng(seed, "shumoku"), m = Math.round(0.008 * BONSHO_RATE), w = recursiveOsc(BONSHO_RATE / (2 * m), BONSHO_RATE);
    for (let i = 0; i < m; i++) { const h = w.next(); o[i] += 0.5 * h * h * (rng() + rng() - 1); }
    addBurst(o, BONSHO_RATE, 60, 0.05, 0.6);
  });
}

export interface StruckBronzeOptions {
  /** "bonsho" (or, when `kind` is omitted, any freqHz < 120): the temple bell; "rin" is always the rin. */
  readonly kind?: "rin" | "bonsho";
  /** Rin only: a soft, bodyless octave-up harmonic ping (Phase 3 anniversary). */
  readonly flageolet?: boolean;
  /** Bonshō hum T60, s (default 22, max 32). */
  readonly tailSec?: number;
  readonly pan?: number;
  readonly destination: AudioNode;
}

export function createStruckBronzeBank(ac: BaseAudioContext, seed: number): BakedVoiceBank<StruckBronzeOptions> {
  const jobs = [
    ...RIN_ROOTS.map((_f, i) => ({ sr: RIN_RATE, make: () => rinSynth(i) })),
    { sr: BONSHO_RATE, make: () => bonshoSynth(seed) },
  ];
  return bakedBank(ac, jobs, (bufs, start, freqHz, _dur, v, opts) => {
    if (opts.kind === "bonsho" || (opts.kind === undefined && freqHz < 120)) {
      let f = freqHz;
      while (f >= 120) f /= 2;
      const level = velocityGain(v) * BONSHO_GAIN_SCALE, buf = bufs[RIN_ROOTS.length];
      if (!(level > 0)) return null;
      const tail = Math.min(Number.isFinite(opts.tailSec) && (opts.tailSec as number) > 0 ? (opts.tailSec as number) : 22, BONSHO_MAX_TAIL_SEC);
      const rate = f / BONSHO_HZ, end = start + Math.max(BONSHO_SEC / rate, tail), stopAt = end + 0.005;
      const lp = createLowpass(ac, Math.min(BONSHO_LP_HZ, ac.sampleRate * 0.45), BUTTERWORTH_Q_DB);
      const out = fadeGain(ac, level, start, end, 0.15), pn = placedPanner(ac, opts.pan ?? 0, f);
      const hum = decayEnv(ac, start, 0.018, tail, BONSHO_HUM, start + 0.02), a = sine(ac, f), b = sine(ac, f + BONSHO_HUM_BEAT_HZ);
      a.connect(hum); b.connect(hum);
      hum.connect(lp).connect(out).connect(pn).connect(opts.destination);
      const srcs: AudioScheduledSourceNode[] = [a, b];
      if (buf) { const s = bufferSource(ac, buf, rate); s.connect(lp); srcs.unshift(s); }
      for (const s of srcs) { s.start(start); s.stop(stopAt); }
      return armOneShot(ac, srcs, [...srcs, hum, lp, out, pn], out, stopAt);
    }
    const fl = opts.flageolet === true, f = fl ? 2 * freqHz : freqHz;
    const level = velocityGain(v) * STRUCK_BRONZE_GAIN_SCALE * (fl ? 0.35 : 1);
    if (!(level > 0)) return null;
    const i = nearestRoot(RIN_ROOTS, f), buf = bufs[i], rate = f / RIN_ROOTS[i];
    const end = start + Math.min(rinSamples(i) / RIN_RATE / rate, fl ? RIN_MAX_SEC / 2 : RIN_MAX_SEC), stopAt = end + 0.005;
    const lp = createLowpass(ac, Math.min(3400, 8 * f, ac.sampleRate * 0.45), BUTTERWORTH_Q_DB);
    const out = fadeGain(ac, buf ? level : level * STANDIN, start, end, 0.06), pn = placedPanner(ac, opts.pan ?? 0, f);
    const nodes: AudioNode[] = [lp, out, pn];
    let tip: AudioNode = lp;
    if (fl) { tip = createHighpass(ac, 0.8 * f, BUTTERWORTH_Q_DB); lp.connect(tip); nodes.push(tip); }    // bodyless: no thud
    tip.connect(out).connect(pn).connect(opts.destination);
    let src: AudioScheduledSourceNode;
    if (buf) { src = bufferSource(ac, buf, rate); src.connect(lp); }
    else { const env = decayEnv(ac, start, 0.002, rinT60(1)); src = sine(ac, f); src.connect(env).connect(lp); nodes.push(env); }
    src.start(start);
    src.stop(stopAt);
    return armOneShot(ac, [src], [src, ...nodes], out, stopAt);
  });
}

export interface OneThirdOptions { readonly gain?: number }

/** Phase 3's recovery One Third (F♯6, reserved): 0 B PCM, a delicate live beating pair and a −24 dB octave. */
export function triggerOneThird(ac: BaseAudioContext, at: number, destination: AudioNode, opts: OneThirdOptions = {}): SynthVoice | null {
  const level = ONE_THIRD_GAIN_SCALE * Math.max(0, Number.isFinite(opts.gain) ? (opts.gain as number) : 1);
  if (!(level > 0) || !Number.isFinite(at)) return null;
  const start = Math.max(at, ac.currentTime), end = start + ONE_THIRD_SEC, stopAt = end + 0.005;
  const a = sine(ac, ONE_THIRD_HZ), b = sine(ac, ONE_THIRD_HZ + ONE_THIRD_BEAT_HZ), c = sine(ac, 2 * ONE_THIRD_HZ), over = ac.createGain();
  over.gain.value = 10 ** (-24 / 20);
  const env = decayEnv(ac, start, 0.018, ONE_THIRD_SEC, 0.5), out = fadeGain(ac, level, start, end, 0.15);
  a.connect(env); b.connect(env); c.connect(over).connect(env);
  env.connect(out).connect(destination);
  for (const s of [a, b, c]) { s.start(start); s.stop(stopAt); }
  return armOneShot(ac, [a, b, c], [a, b, c, over, env, out], out, stopAt);
}
