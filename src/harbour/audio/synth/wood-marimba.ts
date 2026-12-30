/**
 * Wood marimba (Phase 2B-A): a baked modal *hinoki* bar struck by felt, D4–A5, replayed by resampling the nearest
 * of four exact 3-limit roots (D4 A4 D5 A5 @ 16 kHz), with a soft live sine stand-in until its root is baked.
 *
 * - Modes [1, 3.99, 9.87] × gains [1, 0.28, 0.06] × feltMalletGain(f_k, 1.1 ms); T60_1 = 0.85 · (f0 / D4)^−0.45 s,
 *   T60_k = T60_1 · (f_k / f_1)^−0.7. A 12 ms 170 Hz resonator thud at −18 dB. Modes ≥ 0.45 · sr are skipped.
 * - Root length min(0.85 · T60_1, 0.72) s (146,672 B in all). Voice LP min(1400 · 6^vel, 10 · f0, 3200) Hz.
 */

import { BUTTERWORTH_Q_DB, createLowpass } from "../engine/filters";
import { addBurst, bakedBank, modalSynth, nearestRoot, type BakedVoiceBank, type Pcm } from "./bake";
import { SILK_D3_HZ, armOneShot, bufferSource, decayEnv, fadeGain, placedPanner, sine, velocityGain } from "./voice";
import { clamp01, feltMalletGain } from "./kit";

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
