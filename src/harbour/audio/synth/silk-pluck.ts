/**
 * Silk pluck (Phase 2A-B): an extended Jaffe–Smith Karplus–Strong *koto* string, baked offline at nine 3-limit
 * roots and replayed by resampling, with a live PeriodicWave stand-in for any root not baked yet.
 *
 *   y[n] = e[n] + g · A_t(z) · A_d²(z) · L(z) · y[n − N]
 *
 * - g = 10^(−3 / (T60 · f0)), T60 = 5.5 · (f0 / 147)^(−0.45) s (per-period loop gain).
 * - L(z) = (1 − c) / (1 − c z⁻¹): one-pole damping, c falling 0.22 → 0.08 from D3 to A5.
 * - A_d(z) = (a_d + z⁻¹) / (1 + a_d z⁻¹), a_d = −0.15, twice: a barely-there stretch of the upper partials
 *   (with L's own dispersion, the 8th partial lands ≈ +1–3¢ sharp from D3 to A4, ≈ +20¢ at A5 where the felt
 *   lowpass has already removed it). It colours the decay slightly; it is not a koto's audible inharmonicity.
 * - A_t(z): first-order Thiran fractional delay for the remaining Δ ∈ [0.5, 1.5) samples, after the EXACT phase
 *   delays of L and A_d² at f0 have been subtracted from sr / f0. Its coefficient is the exact phase-delay
 *   solution at f0, η = sin θ / sin(ω0 − θ) with θ = (1 − Δ) ω0 / 2, which is Thiran's η = (1 − Δ)/(1 + Δ) as
 *   ω0 → 0 and lands the loop phase on exactly 2π at f0 (the fundamental is in tune to well under 1¢).
 *
 * Excitation: 0.6 × a one-period pink burst (LP 5 kHz) + 0.4 × a 1.2 ms triangular *tsume* pick +
 * 0.45 × one cycle of the fundamental, through the
 * pick-position comb e[n] − 0.9 · e[n − ⌊0.14 N⌋] (60% wet). A lighter sympathetic string at 2 f0 + 2¢ is fed 0.0075 of the
 * main string. Then the *kiri* body (HP 90 Hz, +4 dB @ 260 Hz Q 1.4, +3 dB @ 580 Hz Q 2, +2.5 dB @ 1.15 kHz Q 2.5,
 * −3 dB @ 3.2 kHz) and a 4th-order plectrum-felt lowpass (4.8 kHz; 2.4 · f0 for G5/A5, whose 4th and 5th
 * partials fall in 3–5 kHz), DC block, a cos² tail to exact zero and RMS normalisation with peak limiting.
 *
 * PCM: nine mono roots at 16 kHz (≤ B3: the 4.8 kHz 4th-order felt lowpass sits well under its 8 kHz Nyquist)
 * and 28 kHz (≥ D4), each min(0.6 · T60, SILK_BAKE_MAX_SEC) long. The low roots' lighter rate buys a 2.2 s cap
 * (from 1.75 s) inside the 1.6 MiB voice budget (1.59 MiB in all); the long low notes still end in the cos² tail.
 * The live stand-in rings exactly as long as the baked root it stands in for, so a note never changes length
 * when its root finishes baking.
 *
 * This module also owns the one-shot voice contract every Phase 2A procedural voice returns (`SynthVoice`).
 */

import { BUTTERWORTH_Q_DB, createLowpass } from "../engine/filters";
import { streamRng } from "../engine/rng";
import { place } from "../engine/spatial";
import { PinkFilter, SLICE, TAU, clamp01, cos2Tail, dcBlock, limit, seal } from "./kit";

// ---------------------------------------------------------------------------------------------------------
// shared one-shot voice contract
// ---------------------------------------------------------------------------------------------------------

/** What every one-shot procedural voice returns: enough for VoicePool to track and retract it. */
export interface SynthVoice {
  /** Context time the voice's sources are scheduled to stop (moves earlier on `stop`). */
  stopAt: number;
  /** Every node the voice created (all disconnected once its sources end). */
  readonly nodes: AudioNode[];
  /** The voice's output gain (velocity × gainScale): the node a retract fades. */
  readonly gain: GainNode;
  /** The primary source (VoicePool's `source`). */
  readonly source: AudioScheduledSourceNode;
  /** Retract: a 30 ms fade to zero from `at` (default now), then stop every source. */
  stop(at?: number): void;
}

/** Velocity law shared by every voice: gain = clamp01(vel)^1.6. */
export const velocityGain = (vel: number): number => Math.pow(clamp01(Number.isFinite(vel) ? vel : 0), 1.6);

export const VOICE_STOP_FADE_SEC = 0.03;

/** A pan for a voice at fundamental `f0Hz`, folded toward centre below 250 Hz by `place()`. */
export function placedPanner(ac: BaseAudioContext, pan: number, f0Hz: number): StereoPannerNode {
  const pn = ac.createStereoPanner();
  pn.pan.value = place({ pan, distanceNorm: 0, f0Hz }).pan;
  return pn;
}

/**
 * Hold an AudioParam's trajectory at `t` (cancelAndHoldAtTime where supported; elsewhere cancel and pin the
 * param's current value, which is exact when `t` is now).
 */
export function holdParam(p: AudioParam, t: number): void {
  const q = p as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  if (typeof q.cancelAndHoldAtTime === "function") q.cancelAndHoldAtTime(t);
  else {
    const level = p.value; // read first: the cancel reverts it to the anchor before the ramp
    p.cancelScheduledValues(t);
    p.setValueAtTime(level, t);
  }
}

/** Glide a param that only ever receives setTargetAtTime events: no reliance on its current `value`. */
export function retarget(p: AudioParam, value: number, t: number, tau: number): void {
  p.cancelScheduledValues(t);
  p.setTargetAtTime(value, t, tau);
}

/**
 * Arm a one-shot: once EVERY source has ended, every node is disconnected (idempotent). Sources must already be
 * started and scheduled to stop at `stopAt`, or at their own earlier `ends[i]` (a retract never extends one).
 */
export function armOneShot(
  ac: BaseAudioContext, sources: readonly AudioScheduledSourceNode[], nodes: AudioNode[], out: GainNode, stopAt: number,
  ends?: readonly number[],
): SynthVoice {
  let open = sources.length, done = false;
  const release = () => {
    if (done) return;
    done = true;
    for (const n of nodes) { try { n.disconnect(); } catch { /* already gone */ } }
  };
  for (const s of sources) s.onended = () => { if (--open <= 0) release(); };
  const voice: SynthVoice = {
    stopAt,
    nodes,
    gain: out,
    source: sources[0],
    stop(at?: number) {
      const t = Math.max(at || 0, ac.currentTime);
      if (done || t >= voice.stopAt) return;
      try {
        holdParam(out.gain, t);
        out.gain.linearRampToValueAtTime(0, t + VOICE_STOP_FADE_SEC);
      } catch { /* ignore */ }
      const end = Math.min(voice.stopAt, t + VOICE_STOP_FADE_SEC + 0.005);
      sources.forEach((s, i) => { try { s.stop(Math.min(end, ends?.[i] ?? end)); } catch { /* not started */ } });
      voice.stopAt = end;
    },
  };
  return voice;
}

/** Per-context cache (PeriodicWaves, shared buffers). */
export function contextCache<V>(store: WeakMap<BaseAudioContext, Map<number, V>>, ac: BaseAudioContext): Map<number, V> {
  let m = store.get(ac);
  if (!m) { m = new Map(); store.set(ac, m); }
  return m;
}

// ---------------------------------------------------------------------------------------------------------
// roots, constants
// ---------------------------------------------------------------------------------------------------------

/** The lattice root D3 (D3 · 3^a · 2^b; A4 = 3/2 · D4). */
export const SILK_D3_HZ = 146.83;
/** The nine baked roots: exact 3-limit lattice frequencies. */
export const SILK_ROOTS: readonly { readonly name: string; readonly hz: number }[] = [
  { name: "D3", hz: SILK_D3_HZ },
  { name: "G3", hz: (SILK_D3_HZ * 4) / 3 },
  { name: "A3", hz: (SILK_D3_HZ * 3) / 2 },
  { name: "D4", hz: SILK_D3_HZ * 2 },
  { name: "G4", hz: (SILK_D3_HZ * 8) / 3 },
  { name: "A4", hz: SILK_D3_HZ * 3 },
  { name: "D5", hz: SILK_D3_HZ * 4 },
  { name: "G5", hz: (SILK_D3_HZ * 16) / 3 },
  { name: "A5", hz: SILK_D3_HZ * 6 },
];
/** Bake order: the middle of the range (most played) first. Indices into SILK_ROOTS. */
export const SILK_BAKE_ORDER: readonly number[] = [3, 5, 2, 4, 6, 0, 1, 7, 8];
export const SILK_BAKE_MAX_SEC = 2.2;
export const SILK_PCM_BUDGET_BYTES = 1.6 * 1024 * 1024;
/** One-line loudness trim for Phase 2A-C (linear, applied after the velocity law). */
export const SILK_PLUCK_GAIN_SCALE = 0.78;
/** Whole-root RMS before the peak limiter. */
export const SILK_RMS = 0.14;
export const SILK_PEAK = 0.85;

export const silkT60 = (f0: number): number => 5.5 * Math.pow(f0 / 147, -0.45);
/** Synthesis rate: 16 kHz up to B3, 28 kHz from D4. */
export const silkRate = (f0: number): number => (f0 < 270 ? 16000 : 28000);
export const silkBakeSeconds = (f0: number): number => Math.min(0.6 * silkT60(f0), SILK_BAKE_MAX_SEC);
export const silkBakeSamples = (f0: number): number => Math.ceil(silkBakeSeconds(f0) * silkRate(f0));
/** Loop damping coefficient: 0.22 at D3 falling to 0.08 at A5 (log-frequency). */
export function silkDamping(f0: number): number {
  const t = clamp01(Math.log2(f0 / SILK_D3_HZ) / Math.log2(6));
  return 0.22 + (0.08 - 0.22) * t;
}
export const SILK_DISPERSION = -0.15;

/** Total Float32 bytes of the nine baked roots. */
export function silkBankBytes(): number {
  let b = 0;
  for (const r of SILK_ROOTS) b += silkBakeSamples(r.hz) * 4;
  return b;
}

// ---------------------------------------------------------------------------------------------------------
// offline DSP
// ---------------------------------------------------------------------------------------------------------

/** RBJ biquad (direct form II transposed), offline. `q` is linear. */
class Biquad {
  private z1 = 0; private z2 = 0;
  private constructor(private b0: number, private b1: number, private b2: number, private a1: number, private a2: number) {}
  static make(type: "lowpass" | "highpass" | "peaking", f: number, q: number, sr: number, gainDb = 0): Biquad {
    const w = (TAU * Math.min(f, sr * 0.49)) / sr, cw = Math.cos(w), al = Math.sin(w) / (2 * q);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    if (type === "peaking") {
      const A = Math.pow(10, gainDb / 40);
      b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A;
    } else if (type === "lowpass") {
      b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al;
    } else {
      b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al;
    }
    return new Biquad(b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0);
  }
  run(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** Phase delay (samples) of the one-pole (1 − c)/(1 − c z⁻¹) at ω. */
export const onePolePhaseDelay = (c: number, w: number): number => Math.atan2(c * Math.sin(w), 1 - c * Math.cos(w)) / w;
/** Phase delay (samples) of the first-order allpass (a + z⁻¹)/(1 + a z⁻¹) at ω. */
export const allpassPhaseDelay = (a: number, w: number): number => 1 - (2 * Math.atan2(a * Math.sin(w), 1 + a * Math.cos(w))) / w;

/** The loop design of one string: integer delay N, Thiran Δ ∈ [0.5, 1.5) and η, loop gain g. */
export interface KsDesign { readonly N: number; readonly delta: number; readonly eta: number; readonly g: number; readonly c: number }
export function ksDesign(f0: number, sr: number, t60: number, c: number): KsDesign {
  const w = (TAU * f0) / sr;
  const D = sr / f0 - onePolePhaseDelay(c, w) - 2 * allpassPhaseDelay(SILK_DISPERSION, w);
  const N = Math.floor(D - 0.5), delta = D - N, th = ((1 - delta) * w) / 2;
  return { N, delta, eta: Math.sin(th) / Math.sin(w - th), g: Math.pow(10, -3 / (t60 * f0)), c };
}

/** One KS string: y[n] = x[n] + g · A_t A_d² L · y[n − N]. */
function ksString(d: KsDesign): (x: number) => number {
  const buf = new Float64Array(d.N), { c, eta, g } = d, a = SILK_DISPERSION;
  let i = 0, lp = 0, d1x = 0, d1y = 0, d2x = 0, d2y = 0, tx = 0, ty = 0;
  return (x) => {
    const v = buf[i];
    lp = (1 - c) * v + c * lp;
    const y1 = a * lp + d1x - a * d1y; d1x = lp; d1y = y1;
    const y2 = a * y1 + d2x - a * d2y; d2x = y1; d2y = y2;
    const yt = eta * y2 + tx - eta * ty; tx = y2; ty = yt;
    const y = x + g * yt;
    buf[i] = y;
    if (++i === d.N) i = 0;
    return y;
  };
}

/** The pick excitation for a string of integer loop delay N (comb-shaped). */
function excitation(N: number, sr: number, seed: number, rootHz: number): Float64Array {
  const r = streamRng(seed, `silk-pick:${rootHz.toFixed(3)}`);
  const pink = new PinkFilter(), lp1 = Biquad.make("lowpass", 5000, Math.SQRT1_2, sr), lp2 = Biquad.make("lowpass", 5000, Math.SQRT1_2, sr);
  for (let k = 0; k < 2048; k++) pink.run(r() * 2 - 1);
  const burst = new Float64Array(N);
  let peak = 0;
  for (let k = 0; k < N; k++) { burst[k] = lp2.run(lp1.run(pink.run(r() * 2 - 1))); peak = Math.max(peak, Math.abs(burst[k])); }
  const tri = Math.max(2, Math.round(0.0012 * sr)), M = Math.max(1, Math.floor(0.14 * N));
  const period = sr / rootHz;
  const len = Math.max(Math.round(period), tri) + M, e = new Float64Array(len);
  // Match the burst polarity to the pick, then reinforce f0 with a single cycle
  // centred on the pick. The comb and sympathetic string both favour 2f0.
  const fundamental = (k: number) => Math.cos(TAU * (k - (tri - 1) / 2) / period);
  let projection = 0;
  for (let k = 0; k < N; k++) {
    const edge = Math.min(1, (k + 1) / 4, (N - k) / 4);           // no hard step at the burst's ends
    e[k] += (0.6 * burst[k] * edge) / (peak || 1);
    projection += e[k] * fundamental(k);
  }
  if (projection < 0) for (let k = 0; k < N; k++) e[k] = -e[k];
  for (let k = 0; k < tri; k++) e[k] += 0.4 * (1 - Math.abs((2 * (k + 0.5)) / tri - 1));
  for (let k = 0; k < Math.round(period); k++) e[k] += 0.45 * fundamental(k);
  // 40% dry + 60% combed: only the delayed subtraction changes.
  for (let k = len - 1; k >= M; k--) e[k] -= 0.6 * 0.9 * e[k - M];
  return e;
}

/** The baked PCM of one root. */
export interface SilkBake { readonly sr: number; readonly rootHz: number; readonly pcm: Float32Array<ArrayBuffer> }

/** Bake one silk-string root, yielding every ≤ SLICE samples. */
export function* silkPluckSynth(rootHz: number, seed: number): Generator<void, SilkBake> {
  const sr = silkRate(rootHz), n = silkBakeSamples(rootHz), out = new Float32Array(n);
  const main = ksDesign(rootHz, sr, silkT60(rootHz), silkDamping(rootHz));
  const f2 = 2 * rootHz * Math.pow(2, 2 / 1200);
  const shimmer = ksDesign(f2, sr, silkT60(f2), Math.min(0.22, silkDamping(f2) + 0.04));
  const s1 = ksString(main), s2 = ksString(shimmer), e = excitation(main.N, sr, seed, rootHz);
  // kiri-wood body, then the plectrum-felt lowpass (keeps 3–5 kHz ≥ 18 dB under 200–1200 Hz at every root)
  const body = [
    Biquad.make("highpass", 90, Math.SQRT1_2, sr),
    Biquad.make("peaking", 260, 1.4, sr, 4),
    Biquad.make("peaking", 580, 2.0, sr, 3),
    Biquad.make("peaking", 1150, 2.5, sr, 2.5),
    Biquad.make("peaking", 3200, 1.0, sr, -3),
  ];
  const warm = rootHz >= 700 ? 2.4 * rootHz : 4800;   // the top roots' 4th/5th partials sit in 3–5 kHz
  const lpA = Biquad.make("lowpass", warm, Math.SQRT1_2, sr), lpB = Biquad.make("lowpass", warm, Math.SQRT1_2, sr);
  for (let i = 0; i < n; i++) {
    const y = s1(i < e.length ? e[i] : 0);
    let v = y + s2(0.0075 * y);
    for (const b of body) v = b.run(v);
    out[i] = lpB.run(lpA.run(v));
    if (i % SLICE === SLICE - 1) yield;
  }
  dcBlock(out, sr);
  cos2Tail(out, Math.floor(0.35 * n));
  seal(out, Math.round(0.004 * sr), 1);
  let energy = 0;
  for (let i = 0; i < n; i++) energy += out[i] ** 2;
  const k = energy > 0 ? SILK_RMS / Math.sqrt(energy / n) : 0;
  for (let i = 0; i < n; i++) out[i] *= k;
  limit(out, SILK_PEAK);
  return { sr, rootHz, pcm: out };
}

/** Bake one root to completion (Node, tests, offline). */
export function bakeSilkRootNow(rootHz: number, seed: number): SilkBake {
  const g = silkPluckSynth(rootHz, seed);
  for (;;) { const s = g.next(); if (s.done) return s.value; }
}

// ---------------------------------------------------------------------------------------------------------
// the bank
// ---------------------------------------------------------------------------------------------------------

export type SilkOrnament = "p" | "s" | "r" | "h";
export interface SilkTriggerOptions {
  readonly pan?: number;
  /** p: pre-pressed (+20¢ → 0 over 200 ms); s: scoop (−25¢ → 0 over 80 ms); r: pitch-neutral (the score's
   *  75 ms rolled chord IS the ornament; no string of the roll is detuned); h: harmonic (2 · freqHz, softer and
   *  purer). */
  readonly orn?: SilkOrnament;
  readonly destination: AudioNode;
}

export interface SilkPluckBank {
  /** Bytes of baked PCM held. */
  readonly bytes: number;
  /** How many of the nine roots are baked. */
  readonly bakedCount: number;
  isBaked(rootIndex: number): boolean;
  /** Bake every remaining root now (manual / OfflineAudioContext renders). */
  bakeAllSync(): void;
  /** Bake for about `budgetMs` (≤ SLICE samples per step). True once every root is baked. */
  work(budgetMs: number): boolean;
  trigger(at: number, freqHz: number, dur: number, vel: number, opts: SilkTriggerOptions): SynthVoice | null;
  dispose(): void;
}

/** Index of the root nearest `freqHz` in log-frequency. */
export function nearestSilkRoot(freqHz: number): number {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < SILK_ROOTS.length; i++) {
    const d = Math.abs(Math.log2(freqHz / SILK_ROOTS[i].hz));
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

const STANDIN_WAVES = new WeakMap<BaseAudioContext, Map<number, PeriodicWave>>();
/** A plucked-string spectrum (pick at 0.14 of the length, 1/k^1.5 roll-off), K harmonics. */
function standInWave(ac: BaseAudioContext, K: number): PeriodicWave {
  const cache = contextCache(STANDIN_WAVES, ac);
  let w = cache.get(K);
  if (!w) {
    const re = new Float32Array(K + 1), im = new Float32Array(K + 1);
    for (let k = 1; k <= K; k++) im[k] = (Math.abs(Math.sin(k * Math.PI * 0.14)) / Math.pow(k, 1.5)) / Math.sin(Math.PI * 0.14);
    w = ac.createPeriodicWave(re, im, { disableNormalization: true });
    cache.set(K, w);
  }
  return w;
}
/** Stand-in level relative to the baked roots (rough loudness match). */
const STANDIN_LEVEL = 0.55;

/** The dry string and a quiet opposite-side body reflection share the final fade, including on retract. */
function placeString(ac: BaseAudioContext, lp: AudioNode, out: GainNode, f: number, opts: SilkTriggerOptions): AudioNode[] {
  const pan = opts.pan ?? 0, dry = placedPanner(ac, pan, f);
  if (typeof ac.createDelay !== "function") {
    lp.connect(out).connect(dry).connect(opts.destination);
    return [dry];
  }
  const delay = ac.createDelay(0.01), body = createLowpass(ac, 1400), tap = ac.createGain();
  const wet = placedPanner(ac, pan > 0 ? -0.45 : 0.45, f);
  delay.delayTime.value = 0.009;
  tap.gain.value = 10 ** (-14 / 20);
  lp.connect(dry).connect(out);
  lp.connect(delay).connect(body).connect(tap).connect(wet).connect(out);
  out.connect(opts.destination);
  return [dry, delay, body, tap, wet];
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function createSilkPluckBank(ac: BaseAudioContext, seed: number): SilkPluckBank {
  const buffers: (AudioBuffer | null)[] = SILK_ROOTS.map(() => null);
  const queue = [...SILK_BAKE_ORDER];
  let gen: Generator<void, SilkBake> | null = null, genIndex = -1, bytes = 0, disposed = false;

  const install = (idx: number, b: SilkBake) => {
    if (disposed) return;
    const buf = ac.createBuffer(1, b.pcm.length, b.sr);
    buf.copyToChannel(b.pcm, 0);
    buffers[idx] = buf;
    bytes += b.pcm.length * 4;
  };
  const step = (): boolean => {
    if (!gen) {
      const idx = queue.shift();
      if (idx === undefined) return true;
      genIndex = idx;
      gen = silkPluckSynth(SILK_ROOTS[idx].hz, seed);
    }
    const s = gen.next();
    if (s.done) { install(genIndex, s.value); gen = null; }
    return !gen && queue.length === 0;
  };

  const playBaked = (buf: AudioBuffer, rootHz: number, start: number, f: number, dur: number, v: number, level: number, pure: boolean,
    orn: SilkOrnament | undefined, opts: SilkTriggerOptions): SynthVoice => {
    const rate = f / rootHz;
    const src = ac.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    ornament(src.detune, orn, start);
    const fc = Math.min(1400 * Math.pow(6, pure ? 0.5 * v : v), (pure ? 6 : 14) * f, ac.sampleRate * 0.45);
    const lp = createLowpass(ac, fc, BUTTERWORTH_Q_DB);
    const out = ac.createGain();
    out.gain.value = 0; // silent until its onset: a voice retracted before it never opens at the default 1
    const end = start + Math.min(buf.duration / rate, Math.max(0.05, dur) + 2.5);
    out.gain.setValueAtTime(level, start);
    if (end < start + buf.duration / rate - 1e-3) {           // truncated: a short fade to exact silence
      out.gain.setValueAtTime(level, Math.max(start, end - 0.06));
      out.gain.linearRampToValueAtTime(0, end);
    }
    src.connect(lp);
    const placement = placeString(ac, lp, out, f, opts);
    src.start(start);
    src.stop(end + 0.005);
    return armOneShot(ac, [src], [src, lp, out, ...placement], out, end + 0.005);
  };

  const playStandIn = (start: number, f: number, rootHz: number, dur: number, v: number, level: number, pure: boolean,
    orn: SilkOrnament | undefined, opts: SilkTriggerOptions): SynthVoice => {
    const osc = ac.createOscillator();
    const K = Math.max(2, Math.min(16, Math.floor((pure ? 1200 : 2400) / f)));
    osc.setPeriodicWave(standInWave(ac, K));
    osc.frequency.value = f;
    ornament(osc.detune, orn, start);
    const t60 = silkT60(f), fc = Math.min(1400 * Math.pow(6, v), 14 * f, ac.sampleRate * 0.45);
    const lp = createLowpass(ac, fc, BUTTERWORTH_Q_DB);
    lp.frequency.setValueAtTime(fc, start);
    lp.frequency.setTargetAtTime(Math.max(600, Math.min(fc, 2.5 * f)), start + 0.01, 0.25);   // the string darkens
    const env = ac.createGain();
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(1, start + 0.004);
    env.gain.setTargetAtTime(0, start + 0.004, t60 / 6.908);
    const out = ac.createGain();
    out.gain.value = 0;
    // exactly as long as the baked root will ring at this rate (no length jump once it is baked)
    const end = start + Math.min(Math.max(0.05, dur) + 2.5, silkBakeSamples(rootHz) / silkRate(rootHz) / (f / rootHz));
    out.gain.setValueAtTime(level * STANDIN_LEVEL, start);
    out.gain.setValueAtTime(level * STANDIN_LEVEL, Math.max(start + 0.004, end - 0.06));
    out.gain.linearRampToValueAtTime(0, end);
    osc.connect(env).connect(lp);
    const placement = placeString(ac, lp, out, f, opts);
    osc.start(start);
    osc.stop(end + 0.005);
    return armOneShot(ac, [osc], [osc, env, lp, out, ...placement], out, end + 0.005);
  };

  return {
    get bytes() { return bytes; },
    get bakedCount() { return buffers.filter(Boolean).length; },
    isBaked: (i) => buffers[i] != null,
    bakeAllSync() { while (!disposed && !step()) { /* keep baking */ } },
    work(budgetMs) {
      if (disposed) return true;
      const t0 = now();
      for (;;) {
        if (step()) return true;
        if (now() - t0 >= budgetMs) return false;
      }
    },
    trigger(at, freqHz, dur, vel, opts) {
      if (disposed || !(freqHz > 0) || !Number.isFinite(freqHz) || !Number.isFinite(at)) return null;
      if (!(dur > 0)) dur = 0;
      const pure = opts.orn === "h", f = pure ? 2 * freqHz : freqHz, v = clamp01(vel);
      const level = velocityGain(v) * SILK_PLUCK_GAIN_SCALE * (pure ? 0.45 : 1);
      if (!(level > 0)) return null;
      const start = Math.max(at, ac.currentTime), idx = nearestSilkRoot(f), buf = buffers[idx];
      const orn = pure ? undefined : opts.orn;
      return buf
        ? playBaked(buf, SILK_ROOTS[idx].hz, start, f, dur, v, level, pure, orn, opts)
        : playStandIn(start, f, SILK_ROOTS[idx].hz, dur, v, level, pure, orn, opts);
    },
    dispose() {
      disposed = true;
      gen = null;
      queue.length = 0;
      buffers.fill(null);
      bytes = 0;
    },
  };
}

/** Ornament pitch curves on a `detune` param (cents). */
function ornament(detune: AudioParam, orn: SilkOrnament | undefined, start: number): void {
  if (orn === "p") { detune.setValueAtTime(20, start); detune.linearRampToValueAtTime(0, start + 0.2); }
  else if (orn === "s") { detune.setValueAtTime(-25, start); detune.linearRampToValueAtTime(0, start + 0.08); }
  // "r" is pitch-neutral: the roll itself is the ornament
}
