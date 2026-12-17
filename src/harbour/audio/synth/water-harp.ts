/**
 * Water harp (Phase 2B-A): the *suikinkutsu* — a droplet falls into a buried ceramic jar and the jar's cavity
 * rings. Six baked Minnaert bubble grains (r 1.2–2.8 mm, ξ 0.18–0.34, τ 8–16 ms, a 0.3 ms −20 dB entry click;
 * 70 ms @ 16 kHz) and three baked 3-mode cavity roots (D5 A5 D6 @ 16 kHz; ratios [1, 2.985, 4.031], gains
 * [1, 0.28, 0.12], T60 [1.4, 0.75, 0.42] s; lengths [0.82, 0.68, 0.56] s; bake LP 2 × min(2900, 4 · f0) Hz). 158,720 B.
 *
 * A note: one seeded grain (× 0.35), then 4–12 ms later (seeded) the nearest cavity root resampled to freqHz,
 * both through a Butterworth LP at min(3000, 6 · f0) Hz, pan +0.3, one one-shot. Live sine stand-in when unbaked.
 */

import { BUTTERWORTH_Q_DB, createLowpass } from "../engine/filters";
import { streamRng } from "../engine/rng";
import { minnaertBubble } from "./kit";
import { SILK_D3_HZ, armOneShot, placedPanner, velocityGain } from "./silk-pluck";
import {
  type BakedVoiceBank, type Pcm, bakedBank, bufferSource, decayEnv, fadeGain, modalSynth, nearestRoot, sine,
} from "./wood-marimba";

/** One-line loudness trim (linear, after the velocity law). */
export const WATER_HARP_GAIN_SCALE = 0.3487;
export const WATER_HARP_PCM_BUDGET = 170_000;
export const WATER_HARP_RATE = 16000;
export const WATER_HARP_PAN = 0.3;
export const WATER_GRAINS = 6;
export const WATER_GRAIN_SEC = 0.07;
export const WATER_GRAIN_LEVEL = 0.35;
/** D5 A5 D6: exact 3-limit cavity roots. */
export const WATER_HARP_ROOTS: readonly number[] = [4, 6, 8].map((k) => SILK_D3_HZ * k);
export const WATER_CAVITY_SEC: readonly number[] = [0.82, 0.68, 0.56];
export const WATER_CAVITY_MODES: readonly { readonly r: number; readonly g: number; readonly t60: number }[] = [
  { r: 1, g: 1, t60: 1.4 }, { r: 2.985, g: 0.28, t60: 0.75 }, { r: 4.031, g: 0.12, t60: 0.42 },
];
const STANDIN = 0.6;

const grainSamples = Math.round(WATER_GRAIN_SEC * WATER_HARP_RATE);
export const waterCavitySamples = (i: number): number => Math.round(WATER_CAVITY_SEC[i] * WATER_HARP_RATE);
export const waterHarpBankBytes = (): number => 4 * (WATER_GRAINS * grainSamples + WATER_CAVITY_SEC.reduce((s, _x, i) => s + waterCavitySamples(i), 0));
export const waterHarpLpHz = (f0: number, sr: number): number => Math.min(3000, 6 * f0, sr * 0.45);

/** Bake droplet grain `i` (0 = the smallest, brightest bubble). */
export function waterGrainSynth(i: number, seed: number): Generator<void, Pcm> {
  const r = streamRng(seed, `water-grain:${i}`), x = i / (WATER_GRAINS - 1), click = Math.max(2, Math.round(0.0003 * WATER_HARP_RATE));
  return modalSynth(WATER_HARP_RATE, grainSamples, [], [3400, 3400], 0.3, (o) => {
    for (let k = 0; k < click; k++) o[k] += (0.4 * (k + 1) * (click - k)) / (click + 1) ** 2;     // −20 dB parabolic tick
    minnaertBubble(1.2 + 1.55 * x + 0.05 * r(), 0.18 + 0.16 * x, 0.008 + 0.008 * r(), WATER_HARP_RATE, o, click, 1);
  });
}

/** Bake cavity root `i`. */
export function waterCavitySynth(i: number): Generator<void, Pcm> {
  const f0 = WATER_HARP_ROOTS[i], lp = Math.min(2900, 4 * f0);
  return modalSynth(WATER_HARP_RATE, waterCavitySamples(i), WATER_CAVITY_MODES.map((m) => ({ f: m.r * f0, g: m.g, t60: m.t60 })), [lp, lp], 0.3);
}

export interface WaterHarpOptions { readonly pan?: number; readonly destination: AudioNode }

export function createWaterHarpBank(ac: BaseAudioContext, seed: number): BakedVoiceBank<WaterHarpOptions> {
  const jobs = [
    ...Array.from({ length: WATER_GRAINS }, (_x, i) => ({ sr: WATER_HARP_RATE, make: () => waterGrainSynth(i, seed) })),
    ...WATER_HARP_ROOTS.map((_f, i) => ({ sr: WATER_HARP_RATE, make: () => waterCavitySynth(i) })),
  ];
  const rng = streamRng(seed, "water-harp-trigger");
  return bakedBank(ac, jobs, (bufs, start, f, _dur, v, opts) => {
    const level = velocityGain(v) * WATER_HARP_GAIN_SCALE;
    if (!(level > 0)) return null;
    const i = nearestRoot(WATER_HARP_ROOTS, f), cav = bufs[WATER_GRAINS + i], grain = bufs[Math.floor(rng() * WATER_GRAINS)];
    const rate = f / WATER_HARP_ROOTS[i], t = start + 0.004 + 0.008 * rng();
    const end = t + waterCavitySamples(i) / WATER_HARP_RATE / rate, stopAt = end + 0.005;
    const lp = createLowpass(ac, waterHarpLpHz(f, ac.sampleRate), BUTTERWORTH_Q_DB);
    const out = fadeGain(ac, level, start, end, 0.04), pn = placedPanner(ac, opts.pan ?? WATER_HARP_PAN, f);
    lp.connect(out).connect(pn).connect(opts.destination);
    let src: AudioScheduledSourceNode;
    const nodes: AudioNode[] = [lp, out, pn];
    if (cav) { src = bufferSource(ac, cav, rate); src.connect(lp); }
    else { const env = decayEnv(ac, t, 0.003, WATER_CAVITY_MODES[0].t60, STANDIN); src = sine(ac, f); src.connect(env).connect(lp); nodes.push(env); }
    src.start(t);
    src.stop(stopAt);
    const srcs: AudioScheduledSourceNode[] = [src];
    if (grain) {
      const g = bufferSource(ac, grain, 1), gg = ac.createGain();
      gg.gain.value = WATER_GRAIN_LEVEL;
      g.connect(gg).connect(lp);
      g.start(start);
      g.stop(Math.min(start + grain.duration + 0.005, stopAt));
      srcs.push(g);
      nodes.push(g, gg);
    }
    return armOneShot(ac, srcs, [src, ...nodes], out, stopAt);
  });
}
