/**
 * Harbour Air: the one shared acoustic space every bus sends into (the "bokashi" — ink bleeding into paper).
 *
 * An eight-line FDN worklet normally supplies the return. Its native fallback uses
 * two fixed-seed stereo velvet-noise impulse responses, crossfaded with equal power by mood:
 *   - Day Pavilion  ("air:day"):   1.8 s, 18 ms pre-delay, 10 early reflections, lows decay 1.15× slower;
 *   - Night / Mist  ("air:night"): 3.0 s, 28 ms pre-delay, 14 early reflections, lows decay 1.25× slower.
 *
 * Velvet noise: one ±1 impulse per 1/2400 s cell per channel (L and R from independent streams, so the space is
 * decorrelated), a 50 ms fade-in after the pre-delay, an exponential decay reaching -60 dB at T60, a one-pole
 * lowpass whose cutoff falls with time (fc(t) = 9 kHz · (1/9)^(t/T60): air eats the highs first), and a
 * complementary < 450 Hz band that decays `lowDecayMult`× slower. Each channel is normalised to Σh² = 1.
 *
 * Lattice balance: a noise IR's magnitude at any single frequency is Rayleigh-distributed (±5 dB scatter), so a
 * sustained note on one partial of the D3 lattice could bloom in one ear and vanish in the other. The generator
 * corrects |H| at the 12 lattice partials to the IR's own *expected* magnitude there (an analytic model of the
 * same filters) by adding a tiny decaying sinusoid per partial (~-30 dB of the IR's energy; inaudible), solved
 * jointly with the exact closed-form spectrum of each correction. Deterministic: same inputs, same samples.
 *
 * Above 48 kHz and after worklet failure the IRs are compact (day 1.4 s, night 2.2 s): a ConvolverNode needs its buffer at the context's
 * own rate, so a 96 kHz context would otherwise double the Air's PCM (see airPresetsFor).
 *
 * Off the critical path: on a live context nothing is baked in the constructor (the speaker toggle's gesture
 * must not take a long task). The day lane is baked in ≤ 4 ms timer slices and its buffer assigned in a slice
 * of its own; the night lane is baked only when the mood first wakes it (weight ≥ 0.02). A `manual` Air (an
 * OfflineAudioContext) bakes both lanes synchronously, so an offline render has both IRs before it starts.
 */

import { AUDIO_REVERB_WORKLET_URL } from "../worklets/reverb-url";
import { AIR_RETURN_GAIN } from "./mix";
import { createHighpass } from "./filters";
import { streamRng } from "./rng";

/** 3-limit D3 lattice partials the music lives on (Hz). */
export const LATTICE_PARTIALS_HZ: readonly number[] = [
  146.83, 220.25, 293.66, 330.37, 391.55, 440.49, 495.55, 522.07, 587.33, 660.74, 783.1, 880.98,
];

export interface VelvetIrOptions {
  readonly sampleRate: number;
  readonly durationSec: number;
  readonly preDelayMs: number;
  readonly erCount: number;
  readonly seed: number;
  readonly lowDecayMult: number;
  /** Frequencies whose |H| is balanced to the expected magnitude (default: the lattice partials). */
  readonly balanceHz?: readonly number[];
}

export interface AirPreset {
  readonly key: "air:day" | "air:night";
  readonly durationSec: number;
  readonly preDelayMs: number;
  readonly erCount: number;
  readonly lowDecayMult: number;
  readonly seed: number;
}

export const AIR_DAY: AirPreset = { key: "air:day", durationSec: 1.8, preDelayMs: 18, erCount: 10, lowDecayMult: 1.15, seed: 0x0da1_7a11 };
export const AIR_NIGHT: AirPreset = { key: "air:night", durationSec: 3.0, preDelayMs: 28, erCount: 14, lowDecayMult: 1.25, seed: 0x0a16_4715 };
/** Above this context rate the IRs are compact. */
export const AIR_COMPACT_ABOVE_HZ = 48000;
export const AIR_COMPACT_SEC = { day: 1.4, night: 2.2 } as const;
/** The IR bake's slice budget on a live context (ms). */
export const AIR_BAKE_SLICE_MS = 4;

/** The presets a context of `sampleRate` uses: full length up to 48 kHz, compact above (same seeds and shape). */
export function airPresetsFor(sampleRate: number): { day: AirPreset; night: AirPreset } {
  return sampleRate > AIR_COMPACT_ABOVE_HZ ? compactPresets() : { day: AIR_DAY, night: AIR_NIGHT };
}

function compactPresets(): { day: AirPreset; night: AirPreset } {
  return { day: { ...AIR_DAY, durationSec: AIR_COMPACT_SEC.day }, night: { ...AIR_NIGHT, durationSec: AIR_COMPACT_SEC.night } };
}

/** PCM of one stereo lane at `sampleRate` (Float32). */
export const airLaneBytes = (preset: AirPreset, sampleRate: number) => velvetFrames(preset.durationSec, sampleRate) * 2 * 4;

export const VELVET_DENSITY_HZ = 2400;
export const VELVET_FADE_IN_SEC = 0.05;
export const VELVET_LOW_SPLIT_HZ = 450;
export const VELVET_LP_START_HZ = 9000;
export const ER_START_MS = 20;
export const ER_END_MS = 75;
const ER_GAIN = 1.2;
const TAU = Math.PI * 2;

/** Frames of a velvet IR at `sampleRate`. */
export const velvetFrames = (durationSec: number, sampleRate: number) => Math.round(durationSec * sampleRate);

interface Shape {
  readonly sr: number;
  readonly n: number;
  readonly pd: number;
  readonly fadeN: number;
  readonly dur: number;
  readonly mult: number;
  readonly pLow: number;
}

const fadeAt = (s: Shape, n: number) => (n < s.pd ? 0 : n < s.pd + s.fadeN ? 0.5 - 0.5 * Math.cos((Math.PI * (n - s.pd)) / s.fadeN) : 1);
const envHigh = (s: Shape, n: number) => 10 ** ((-3 * n) / (s.sr * s.dur));
const envLow = (s: Shape, n: number) => 10 ** ((-3 * n) / (s.sr * s.dur * s.mult));
const lpCoef = (s: Shape, n: number) => {
  const fc = VELVET_LP_START_HZ * (1 / 9) ** (n / s.sr / s.dur);
  return 1 - Math.exp((-TAU * Math.min(fc, s.sr * 0.45)) / s.sr);
};

/** Runs the split/shape filters over a sparse source, adding into `out` (Float64). Envelopes by recurrence. */
function shapeInto(s: Shape, src: Float64Array, out: Float64Array, faded: boolean): void {
  let low = 0, y = 0, g = lpCoef(s, 0);
  let eh = 1, el = 1;
  const dh = envHigh(s, 1), dl = envLow(s, 1);
  for (let n = 0; n < s.n; n++) {
    if ((n & 31) === 0) g = lpCoef(s, n + 16);
    const x = src[n]!;
    low = (1 - s.pLow) * x + s.pLow * low;
    y += g * (x - low - y);
    const f = faded ? fadeAt(s, n) : 1;
    if (f !== 0) out[n]! += f * (eh * y + el * low);
    eh *= dh;
    el *= dl;
  }
}

/** |envL·L(ω) + envH·Hc(ω)·G_n(ω)|² of the local (frozen-time) filter at sample n. */
function localPower(s: Shape, n: number, w: number): number {
  // one-pole lowpass L = (1-p)/(1 - p e^{-jw})
  const cw = Math.cos(w), sw = Math.sin(w);
  const lDenRe = 1 - s.pLow * cw, lDenIm = s.pLow * sw;
  const lDen2 = lDenRe * lDenRe + lDenIm * lDenIm;
  const lRe = ((1 - s.pLow) * lDenRe) / lDen2, lIm = (-(1 - s.pLow) * lDenIm) / lDen2;
  const hcRe = 1 - lRe, hcIm = -lIm;
  const g = lpCoef(s, n);
  const gDenRe = 1 - (1 - g) * cw, gDenIm = (1 - g) * sw;
  const gDen2 = gDenRe * gDenRe + gDenIm * gDenIm;
  const gRe = (g * gDenRe) / gDen2, gIm = (-g * gDenIm) / gDen2;
  const eh = envHigh(s, n), el = envLow(s, n);
  const re = el * lRe + eh * (hcRe * gRe - hcIm * gIm);
  const im = el * lIm + eh * (hcRe * gIm + hcIm * gRe);
  return re * re + im * im;
}

/** H(ω) = Σ h[n] e^{-jωn} by phasor rotation (Float64). */
export function dtftAt(h: ArrayLike<number>, hz: number, sampleRate: number): [number, number] {
  const w = (TAU * hz) / sampleRate;
  const cr = Math.cos(w), si = Math.sin(w);
  let c = 1, s = 0, re = 0, im = 0;
  for (let n = 0; n < h.length; n++) {
    const v = h[n]!;
    re += v * c;
    im -= v * s;
    const nc = c * cr - s * si;
    s = s * cr + c * si;
    c = nc;
    if ((n & 4095) === 4095) { const m = Math.hypot(c, s); c /= m; s /= m; }
  }
  return [re, im];
}

/** Σ_{m=0}^{M-1} r^m e^{jθ(n0+m)} in closed form. */
function windowSum(r: number, theta: number, n0: number, m: number): [number, number] {
  const rm = r ** m;
  const numRe = 1 - rm * Math.cos(theta * m), numIm = -rm * Math.sin(theta * m);
  const denRe = 1 - r * Math.cos(theta), denIm = -r * Math.sin(theta);
  const d2 = denRe * denRe + denIm * denIm;
  const qRe = (numRe * denRe + numIm * denIm) / d2, qIm = (numIm * denRe - numRe * denIm) / d2;
  const pRe = Math.cos(theta * n0), pIm = Math.sin(theta * n0);
  return [qRe * pRe - qIm * pIm, qRe * pIm + qIm * pRe];
}

function* balancePartials(s: Shape, h: Float64Array, expectedPow: readonly number[], hzs: readonly number[]): Generator<void, void, void> {
  const k = hzs.length;
  if (k === 0) return;
  const n0 = s.pd + s.fadeN;
  const m = s.n - n0;
  if (m <= 0) return;
  const ws = hzs.map((hz) => (TAU * hz) / s.sr);
  const rs = hzs.map((hz) => 10 ** (-3 / (s.sr * s.dur * (hz < VELVET_LOW_SPLIT_HZ ? s.mult : 1))));
  const orig: [number, number][] = [];
  for (const hz of hzs) { orig.push(dtftAt(h, hz, s.sr)); yield; }
  const desired = orig.map(([re, im], i) => {
    const mag = Math.hypot(re, im);
    const t = Math.sqrt(expectedPow[i]!);
    return mag > 1e-12 ? [(t * re) / mag, (t * im) / mag] : [t, 0];
  });
  // contribution matrices: C[i][j] = (Wsum(ω_i - ω_j), Wsum(-(ω_i + ω_j))) for correction i observed at j
  const cPlus: [number, number][][] = [], cMinus: [number, number][][] = [];
  for (let i = 0; i < k; i++) {
    cPlus.push(ws.map((wj) => windowSum(rs[i]!, ws[i]! - wj, n0, m)));
    cMinus.push(ws.map((wj) => windowSum(rs[i]!, -(ws[i]! + wj), n0, m)));
  }
  const aRe = new Float64Array(k), aIm = new Float64Array(k);
  for (let iter = 0; iter < 24; iter++) {
    for (let j = 0; j < k; j++) {
      let re = orig[j]![0], im = orig[j]![1];
      for (let i = 0; i < k; i++) {
        const [pr, pi] = cPlus[i]![j]!, [mr, mi] = cMinus[i]![j]!;
        // (A/2)·P + (A*/2)·Mi
        re += 0.5 * (aRe[i]! * pr - aIm[i]! * pi) + 0.5 * (aRe[i]! * mr + aIm[i]! * mi);
        im += 0.5 * (aRe[i]! * pi + aIm[i]! * pr) + 0.5 * (aRe[i]! * mi - aIm[i]! * mr);
      }
      const diag = cPlus[j]![j]![0];
      aRe[j]! += (2 * (desired[j]![0]! - re)) / diag;
      aIm[j]! += (2 * (desired[j]![1]! - im)) / diag;
    }
  }
  for (let i = 0; i < k; i++) {
    // Re(A·e^{jωn})·r^{n-n0} by phasor recurrence, renormalised every 4096 samples
    const w = ws[i]!, r = rs[i]!;
    const cr = Math.cos(w), si = Math.sin(w);
    let c = Math.cos(w * n0), sn = Math.sin(w * n0), env = 1;
    for (let n = n0; n < s.n; n++) {
      h[n]! += (aRe[i]! * c - aIm[i]! * sn) * env;
      env *= r;
      const nc = c * cr - sn * si;
      sn = sn * cr + c * si;
      c = nc;
      if (((n - n0) & 4095) === 4095) { const m = Math.hypot(c, sn); c /= m; sn /= m; }
    }
    yield;
  }
}

/**
 * Pure stereo velvet-noise IR generator. Returns [L, R], each normalised to Σh² = 1.
 */
export function generateVelvetIr(options: VelvetIrOptions): [Float32Array, Float32Array] {
  const gen = velvetIrSteps(options);
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

/**
 * The same generator in steps: it yields between its phases (and per balanced partial), each step a few ms
 * at most, so a live context can bake it across timer slices. Same inputs, same samples as generateVelvetIr.
 */
export function* velvetIrSteps(options: VelvetIrOptions): Generator<void, [Float32Array, Float32Array], void> {
  const sr = options.sampleRate;
  const s: Shape = {
    sr,
    n: velvetFrames(options.durationSec, sr),
    pd: Math.round((options.preDelayMs / 1000) * sr),
    fadeN: Math.round(VELVET_FADE_IN_SEC * sr),
    dur: options.durationSec,
    mult: options.lowDecayMult,
    pLow: Math.exp((-TAU * VELVET_LOW_SPLIT_HZ) / sr),
  };
  const hzs = (options.balanceHz ?? LATTICE_PARTIALS_HZ).filter((hz) => hz > 0 && hz < sr / 2);
  const td = sr / VELVET_DENSITY_HZ;
  const out: [Float32Array, Float32Array] = [new Float32Array(s.n), new Float32Array(s.n)];
  for (let ch = 0; ch < 2; ch++) {
    const rng = streamRng(options.seed, `velvet:${ch}`);
    const erRng = streamRng(options.seed, `er:${ch}`);
    const velvet = new Float64Array(s.n);
    for (let cell = 0; ; cell++) {
      const start = s.pd + cell * td;
      if (start >= s.n) break;
      const pos = Math.floor(start + rng() * td);
      const sign = rng() < 0.5 ? -1 : 1;
      if (pos < s.n) velvet[pos] = sign;
    }
    const er = new Float64Array(s.n);
    const erStart = Math.max(ER_START_MS, options.preDelayMs);
    const erTimes: number[] = [];
    const erGains: number[] = [];
    for (let i = 0; i < options.erCount; i++) {
      const u = (i + 0.5 + 0.8 * (erRng() - 0.5)) / options.erCount;
      const pos = Math.round(((erStart + Math.max(0, ER_END_MS - erStart) * u) / 1000) * sr);
      const g = ER_GAIN * (1 - (0.6 * i) / Math.max(1, options.erCount)) * (erRng() < 0.5 ? -1 : 1);
      if (pos < s.n) { er[pos]! += g; erTimes.push(pos); erGains.push(g); }
    }
    yield;
    const h = new Float64Array(s.n);
    shapeInto(s, velvet, h, true);
    yield;
    shapeInto(s, er, h, false);
    yield;
    let energy = 0;
    for (let n = 0; n < s.n; n++) energy += h[n]! * h[n]!;
    // expected |H(f)|² of the model (same filters), in the same (pre-normalisation) units
    const step = Math.max(1, Math.round(sr / 1000));
    const expected = hzs.map((hz) => {
      const w = (TAU * hz) / sr;
      let p = 0;
      for (let n = s.pd; n < s.n; n += step) {
        const f = fadeAt(s, n);
        p += f * f * localPower(s, n, w) * Math.min(step, s.n - n);
      }
      p /= td;
      for (let i = 0; i < erTimes.length; i++) p += erGains[i]! * erGains[i]! * localPower(s, erTimes[i]!, w);
      return p;
    });
    yield;
    yield* balancePartials(s, h, expected, hzs);
    let e2 = 0;
    for (let n = 0; n < s.n; n++) e2 += h[n]! * h[n]!;
    const k = 1 / Math.sqrt(e2 || energy || 1);
    const dst = out[ch]!;
    for (let n = 0; n < s.n; n++) dst[n] = h[n]! * k;
    yield;
  }
  return out;
}

const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);

export const AIR_MOOD_TAU_SEC = 6;
/** The genius loci's glide between rooms (s); reduced motion lengthens it (AIR_ROOM_STILL_TAU_SEC). */
export const AIR_ROOM_TAU_SEC = 2.5, AIR_ROOM_STILL_TAU_SEC = 8;
export const AIR_DORMANT_WEIGHT = 0.02;
export const AIR_DORMANT_AFTER_SEC = 12;

/** Night/fog/rain → crossfade position x (0 = day pavilion, 1 = night mist). */
export const airMoodX = (night: number, fog: number, rain: number) => Math.max(clamp01(night), 0.8 * clamp01(fog), 0.6 * clamp01(rain));

type LaneName = "day" | "night";

interface Lane {
  readonly preset: AirPreset;
  readonly conv: ConvolverNode;
  readonly gain: GainNode;
  connected: boolean;
  /** "none": no IR yet; "queued"/"baking": in the slice queue; "ready": its IR is assigned */
  bake: "none" | "queued" | "baking" | "ready";
  from: number;
  target: number;
  t0: number;
  quietSince: number | null;
}

export type AirMode = "native" | "worklet";
export const REVERB_PROCESSOR_NAME = "pharos-fdn-reverb";
export const REVERB_LIVE_TIMEOUT_MS = 800;
const REVERB_XFADE_SEC = 0.08;
const moduleCache = new WeakMap<BaseAudioContext, Promise<boolean>>();

/** Mirror the processor's Float32 buffers without importing its implementation into the app. */
export function fdnAirBytes(sampleRate: number): number {
  const sr = Math.max(8000, Math.min(192000, Number.isFinite(sampleRate) ? sampleRate : 48_000));
  const headroom = Math.ceil(sr * 0.0012) + 2;
  const pre = Math.ceil(sr * 0.045) + 2;
  return 4 * [1499, 1789, 2111, 2447, 2801, 3169, 3557, 3989]
    .reduce((n, len) => n + Math.round(len * sr / 48_000) + headroom, 2 * pre);
}

export interface HarbourAirOptions {
  readonly waitForWorklet?: boolean;
  readonly forceNative?: boolean;
  readonly day?: AirPreset;
  readonly night?: AirPreset;
  /** On native, bake both IRs synchronously (offline renders). Default: true on an OfflineAudioContext. */
  readonly manual?: boolean;
}

const isOffline = (ac: BaseAudioContext) => typeof OfflineAudioContext !== "undefined" && ac instanceof OfflineAudioContext;
const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** One stereo send, one return. Only construct the convolution graph if needed. */
export class HarbourAir {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly ready: Promise<AirMode>;
  readonly manual: boolean;
  readonly nativeBytes: number;
  private readonly presets: Record<LaneName, AirPreset>;
  private readonly hpf: BiquadFilterNode;
  private wetTap: GainNode | null = null;
  private lanes: Record<LaneName, Lane> | null = null;
  private worklet: AudioWorkletNode | null = null;
  private loading = false;
  private cancelLoad: (() => void) | null = null;
  private moodFrom = 0;
  private moodTarget = 0;
  private moodTime = 0;
  /** Genius loci targets (the worklet's place / enclosure); the native convolver lanes keep their own room. */
  private room: [place: number, enclosure: number, tau: number] = [0, 0.5, AIR_ROOM_TAU_SEC];
  private fadeNative = false;
  private readonly queue: LaneName[] = [];
  private job: { which: LaneName; gen: Generator<void, [Float32Array, Float32Array], void> } | null = null;
  private done: { which: LaneName; ir: [Float32Array, Float32Array] } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Lanes whose bake threw once: each gets one retry, then rests dry. */
  private readonly failed = new Set<LaneName>();
  private paused = false;
  private disposed = false;

  constructor(private readonly ac: BaseAudioContext, options: HarbourAirOptions = {}) {
    this.input = ac.createGain();
    this.output = ac.createGain();
    this.manual = options.manual ?? isOffline(ac);
    this.hpf = createHighpass(ac, 150);
    this.input.connect(this.hpf);
    this.output.gain.value = AIR_RETURN_GAIN;
    this.loading = !options.forceNative && typeof ac.audioWorklet?.addModule === "function"
      && typeof AudioWorkletNode === "function";
    const presets = this.loading ? compactPresets() : airPresetsFor(ac.sampleRate);
    this.presets = { day: options.day ?? presets.day, night: options.night ?? presets.night };
    this.nativeBytes = typeof ac.createConvolver === "function"
      ? airLaneBytes(this.presets.day, ac.sampleRate) + airLaneBytes(this.presets.night, ac.sampleRate) : 0;
    if (this.loading) {
      this.ready = this.boot(options.waitForWorklet === true || isOffline(ac));
    } else {
      this.activateNative(false);
      this.ready = Promise.resolve("native");
    }
  }

  get mode(): AirMode { return this.worklet ? "worklet" : "native"; }
  get bypassed(): boolean { return !this.loading && !this.worklet && !this.lanes; }
  get bytes(): number {
    if (this.disposed) return 0;
    return this.loading || this.worklet ? fdnAirBytes(this.ac.sampleRate) : this.nativeBytes;
  }

  private async boot(wait: boolean): Promise<AirMode> {
    const ac = this.ac;
    let load = moduleCache.get(ac);
    if (!load) {
      load = Promise.resolve().then(() => ac.audioWorklet.addModule(AUDIO_REVERB_WORKLET_URL))
        .then(() => true, () => false);
      moduleCache.set(ac, load);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancelled = new Promise<boolean>((resolve) => {
      this.cancelLoad = () => { clearTimeout(timer); resolve(false); };
      if (!wait) timer = setTimeout(this.cancelLoad, REVERB_LIVE_TIMEOUT_MS);
    });
    const loaded = await Promise.race([load, cancelled]);
    clearTimeout(timer);
    this.cancelLoad = null;
    this.loading = false;
    if (this.disposed) return "native";
    if (loaded) {
      try {
        const node = new AudioWorkletNode(ac, REVERB_PROCESSOR_NAME, {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
          channelCount: 2, channelCountMode: "explicit",
        });
        this.worklet = node;
        node.onprocessorerror = () => this.activateNative(true);
        this.hpf.connect(node);
        node.connect(this.output);
        this.automateMood(ac.currentTime);
        this.automateRoom(ac.currentTime);
        return "worklet";
      } catch { /* unsupported node or processor: use the compact native lanes */ }
    }
    this.activateNative(true);
    return "native";
  }

  private dropWorklet(): void {
    if (!this.worklet) return;
    this.worklet.onprocessorerror = null;
    try { this.hpf.disconnect(this.worklet); } catch { /* already apart */ }
    this.worklet.disconnect();
    this.worklet = null;
  }

  private activateNative(fade: boolean): void {
    if (this.disposed || this.lanes) return;
    this.dropWorklet();
    const ac = this.ac;
    if (!this.nativeBytes) { this.output.gain.value = 0; return; }
    // A faulted processor emits silence. Start the return ramp only when the
    // first IR is actually ready, so a slow sliced bake cannot swallow it.
    this.fadeNative = fade && !isOffline(ac);
    this.wetTap = ac.createGain();
    this.wetTap.gain.value = this.fadeNative ? 0 : 1;
    this.wetTap.connect(this.output);
    const make = (preset: AirPreset, weight: number): Lane => {
      const conv = ac.createConvolver();
      conv.normalize = false; // must precede .buffer
      conv.channelCount = 1;
      conv.channelCountMode = "explicit";
      const gain = ac.createGain();
      gain.gain.value = weight;
      conv.connect(gain);
      gain.connect(this.wetTap!);
      const connected = weight >= AIR_DORMANT_WEIGHT;
      if (connected) this.hpf.connect(conv);
      return { preset, conv, gain, connected, bake: "none", from: weight, target: weight, t0: ac.currentTime, quietSince: connected ? null : ac.currentTime };
    };
    const x = this.moodAt(ac.currentTime);
    const day = make(this.presets.day, Math.cos(Math.PI * x / 2));
    const night = make(this.presets.night, Math.sin(Math.PI * x / 2));
    this.lanes = { day, night };
    if (this.manual || day.connected) this.enqueue("day");
    if (this.manual || night.connected) this.enqueue("night");
    this.setLaneTargets(this.moodTarget, Math.max(ac.currentTime, this.moodTime));
  }

  /** PCM held now, including the reserved delay buffers while the module loads. */
  get heldBytes(): number {
    if (this.loading || this.worklet) return this.bytes;
    if (!this.lanes) return 0;
    let b = 0;
    for (const which of ["day", "night"] as const) if (this.lanes[which].bake === "ready") b += airLaneBytes(this.lanes[which].preset, this.ac.sampleRate);
    return b;
  }

  /** Whether a lane's IR is assigned to its convolver. */
  isBaked(which: LaneName): boolean { return this.lanes?.[which].bake === "ready"; }
  /** Lanes still waiting for (or in) the slice queue. */
  get pendingBakes(): number { return this.queue.length + (this.job ? 1 : 0) + (this.done ? 1 : 0); }
  /** The duration (s) of a lane's IR on this context. */
  durationSec(which: LaneName): number { return this.lanes?.[which].preset.durationSec ?? 0; }

  private assign(which: LaneName, [l, r]: [Float32Array, Float32Array]): void {
    const lane = this.lanes![which];
    const buf = this.ac.createBuffer(2, l.length, this.ac.sampleRate);
    buf.getChannelData(0).set(l);
    buf.getChannelData(1).set(r);
    lane.conv.buffer = buf;
    lane.bake = "ready";
    if (this.fadeNative) {
      const t = this.ac.currentTime;
      this.wetTap!.gain.setValueAtTime(0, t);
      this.wetTap!.gain.linearRampToValueAtTime(1, t + REVERB_XFADE_SEC);
      this.fadeNative = false;
    }
  }

  private enqueue(which: LaneName): void {
    const lane = this.lanes?.[which];
    if (!lane || lane.bake !== "none" || this.failed.has(which) || this.disposed) return;
    if (this.manual) { this.assign(which, generateVelvetIr({ sampleRate: this.ac.sampleRate, ...lane.preset })); return; }
    lane.bake = "queued";
    this.queue.push(which);
    this.schedule();
  }

  private schedule(): void {
    if (this.timer !== null || this.paused || this.disposed || !this.pendingBakes) return;
    this.timer = setTimeout(this.slice, 0);
  }

  /**
   * One timer slice: an IR whose bake has finished is assigned in a slice of its own (the convolver prepares
   * its partitions synchronously on assignment); otherwise bake for at most AIR_BAKE_SLICE_MS.
   */
  private readonly slice = (): void => {
    this.timer = null;
    if (this.disposed || this.paused || !this.lanes) return;
    const which = this.done?.which ?? this.job?.which ?? this.queue[0]!;
    try { this.bakeSlice(); } catch {
      // out of memory, or a refused buffer: drop this lane's work and let the other one bake
      this.job = this.done = null;
      if (this.queue[0] === which) this.queue.shift();
      const retry = !this.failed.has(which);
      this.failed.add(which);
      this.lanes[which].bake = retry ? "queued" : "none";
      if (retry) this.queue.push(which);
    }
    this.schedule();
  };

  private bakeSlice(): void {
    if (this.done) {
      const { which, ir } = this.done;
      this.done = null;
      this.assign(which, ir);
    } else {
      const until = nowMs() + AIR_BAKE_SLICE_MS;
      for (;;) {
        if (!this.job) {
          const which = this.queue.shift();
          if (!which) break;
          const lane = this.lanes![which];
          lane.bake = "baking";
          this.job = { which, gen: velvetIrSteps({ sampleRate: this.ac.sampleRate, ...lane.preset }) };
        }
        const r = this.job.gen.next();
        if (r.done) { this.done = { which: this.job.which, ir: r.value }; this.job = null; break; }
        if (nowMs() >= until) break;
      }
    }
  }

  /** Hold (or resume) the IR bake: a hidden or switched-off harbour does no work. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    } else this.schedule();
  }

  /** Modelled current weight of a lane (the param glides by setTargetAtTime with τ = 6 s). */
  weight(which: LaneName, t: number): number {
    if (!this.lanes) return 0;
    const l = this.lanes[which];
    return l.target + (l.from - l.target) * Math.exp(-Math.max(0, t - l.t0) / AIR_MOOD_TAU_SEC);
  }

  isConnected(which: LaneName): boolean { return this.lanes?.[which].connected ?? false; }

  private moodAt(t: number): number {
    return this.moodTarget + (this.moodFrom - this.moodTarget) * Math.exp(-Math.max(0, t - this.moodTime) / AIR_MOOD_TAU_SEC);
  }

  private automateMood(t: number): void {
    const param = this.worklet?.parameters?.get("mood");
    if (!param) return;
    param.cancelScheduledValues(t);
    param.setValueAtTime(this.moodAt(t), t);
    param.setTargetAtTime(this.moodTarget, Math.max(t, this.moodTime), AIR_MOOD_TAU_SEC);
  }

  private automateRoom(t: number): void {
    const [place, enclosure, tau] = this.room;
    for (const [name, v] of [["place", place], ["enclosure", enclosure]] as const) {
      const param = this.worklet?.parameters?.get(name);
      if (!param) continue;
      param.cancelScheduledValues(t);
      param.setTargetAtTime(v, t, tau);
    }
  }

  /**
   * Genius loci: the place the listener stands in (place −1 damped warmth … +1 a cliff's kodama; enclosure 0 open
   * sea … 1 gorge or arch), glided over `tau` s (the caller lengthens it under reduced motion). Worklet only: the
   * native fallback keeps its fixed day/night rooms.
   */
  setRoom(place: number, enclosure: number, t: number, tau = AIR_ROOM_TAU_SEC): void {
    if (this.disposed) return;
    const p = Math.max(-1, Math.min(1, place || 0)), e = Number.isFinite(enclosure) ? clamp01(enclosure) : 0.5;
    if (Math.abs(p - this.room[0]) < 1e-4 && Math.abs(e - this.room[1]) < 1e-4) return;
    this.room = [p, e, tau];
    this.automateRoom(t);
  }

  setMood(night: number, fog: number, rain: number, t: number): void {
    if (this.disposed) return;
    const x = airMoodX(night, fog, rain);
    if (Math.abs(x - this.moodTarget) > 1e-6) {
      this.moodFrom = this.moodAt(t);
      this.moodTarget = x;
      this.moodTime = t;
      this.automateMood(t);
    }
    this.setLaneTargets(x, t);
  }

  private setLaneTargets(x: number, t: number): void {
    if (!this.lanes) return;
    const targets = { day: Math.cos((Math.PI / 2) * x), night: Math.sin((Math.PI / 2) * x) };
    for (const which of ["day", "night"] as const) {
      const l = this.lanes[which];
      const now = this.weight(which, t);
      const target = targets[which];
      if (target >= AIR_DORMANT_WEIGHT) {
        // first wake: bake its IR (the ramp rises over τ = 6 s, the bake takes a few slices)
        if (l.bake === "none") this.enqueue(which);
        if (!l.connected) {
          this.hpf.connect(l.conv); // wake before the ramp rises
          l.connected = true;
        }
      }
      if (Math.abs(target - l.target) > 1e-6) {
        l.from = now;
        l.target = target;
        l.t0 = t;
        l.gain.gain.cancelScheduledValues(t);
        l.gain.gain.setValueAtTime(now, t);
        l.gain.gain.setTargetAtTime(target, t, AIR_MOOD_TAU_SEC);
      }
    }
    this.tick(t);
  }

  /** Re-checks dormancy: a lane whose weight has stayed < 0.02 for 12 s stops being fed (its tail rings out). */
  tick(t: number): void {
    if (!this.lanes || this.disposed) return;
    for (const which of ["day", "night"] as const) {
      const l = this.lanes[which];
      if (l.target >= AIR_DORMANT_WEIGHT) { l.quietSince = null; continue; }
      if (this.weight(which, t) >= AIR_DORMANT_WEIGHT) { l.quietSince = null; continue; }
      if (l.quietSince == null) l.quietSince = t;
      if (l.connected && t - l.quietSince >= AIR_DORMANT_AFTER_SEC) {
        try { this.hpf.disconnect(l.conv); } catch { /* already apart */ }
        l.connected = false;
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelLoad?.();
    this.dropWorklet();
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    this.job = null;
    this.done = null;
    this.queue.length = 0;
    const nodes: (AudioNode | null)[] = [this.input, this.hpf, this.wetTap, this.output];
    if (this.lanes) for (const l of [this.lanes.day, this.lanes.night]) nodes.push(l.conv, l.gain);
    this.lanes = null;
    this.wetTap = null;
    for (const n of nodes) { try { n?.disconnect(); } catch { /* ignore */ } }
  }
}
