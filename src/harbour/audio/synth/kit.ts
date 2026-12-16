/**
 * The purified DSP kit (Phase 1B): pure synthesis primitives shared by the grounded maritime-garden clips and
 * the baked bed noise. Runs anywhere (browser main thread in time-sliced steps, Node for offline analysis):
 * no Web Audio, no DOM.
 *
 * Conventions: buffers are Float32Array PCM at full scale ±1; every helper that touches a buffer works in
 * place and stays finite; every random draw comes from a seeded mulberry32 stream so a seed always renders
 * the same PCM.
 */

/** A rendered clip. Mono kinds return the SAME array as L and R (the bank stores (L + R) / 2 = L). */
export interface Clip { readonly sr: number; readonly L: Float32Array; readonly R: Float32Array }
export type Rng = () => number;

/** Samples of work between generator yields (~1–3 ms of main-thread time). */
export const SLICE = 6144;
export const TAU = Math.PI * 2;

/** mulberry32; `skip` reserves an independent stream without drawing its samples. */
export function makeRng(seed: number, skip = 0): Rng {
  let a = (seed + Math.imul(skip, 0x6d2b79f5)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Triangular noise from two uniforms, unit variance at 48 kHz and the same spectral DENSITY at any synthesis
 * rate (white noise at a lower rate packs its power into a narrower band, so it is scaled by √(sr / 48k)).
 */
export const noiseOf = (r: Rng, sr: number): (() => number) => {
  const k = 2.45 * Math.sqrt(sr / 48000);
  return () => (r() + r() - 1) * k;
};
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const range = (r: Rng, a: number, b: number): number => a + (b - a) * r();
export const logRange = (r: Rng, a: number, b: number): number => a * Math.pow(b / a, r());
export const clamp01 = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x);
export const smoothstep = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** One-pole smoothing coefficient for cutoff `fc` (y += k · (x − y)). */
export const onePole = (fc: number, sr: number): number => 1 - Math.exp((-TAU * fc) / sr);

/** Zero-delay-feedback state-variable filter (Simper): stable under fast cutoff modulation. */
export class Svf {
  lp = 0; bp = 0; hp = 0;
  private ic1 = 0; private ic2 = 0; private a1 = 0; private a2 = 0; private a3 = 0; private k = 1;
  constructor(private readonly sr: number) {}
  set(fc: number, q: number): this {
    const g = Math.tan((Math.PI * Math.max(1, Math.min(fc, this.sr * 0.45))) / this.sr);
    this.k = 1 / Math.max(0.05, q);
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
    return this;
  }
  run(v0: number): void {
    const v3 = v0 - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    this.lp = v2; this.bp = v1; this.hp = v0 - this.k * v1 - v2;
  }
  /** Band output normalised to unity gain at the centre (bp · k). */
  get bpNorm(): number { return this.bp * this.k; }
}

/** Paul Kellet's refined pink filter (−3 dB/oct within ±0.05 dB from 9 Hz up at 44.1 kHz); unit-ish gain. */
export class PinkFilter {
  private b0 = 0; private b1 = 0; private b2 = 0; private b3 = 0; private b4 = 0; private b5 = 0; private b6 = 0;
  run(w: number): number {
    this.b0 = 0.99886 * this.b0 + w * 0.0555179;
    this.b1 = 0.99332 * this.b1 + w * 0.0750759;
    this.b2 = 0.969 * this.b2 + w * 0.153852;
    this.b3 = 0.8665 * this.b3 + w * 0.3104856;
    this.b4 = 0.55 * this.b4 + w * 0.5329522;
    this.b5 = -0.7616 * this.b5 - w * 0.016898;
    const out = this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5 + this.b6 + w * 0.5362;
    this.b6 = w * 0.115926;
    return out * 0.11;
  }
}

/** Remove DC in place: a one-pole highpass at ~8 Hz (run BEFORE `seal`, which then pins the ends to zero). */
export function dcBlock(buf: Float32Array, sr: number): void {
  const R = Math.exp((-TAU * 8) / sr);
  let x1 = 0, y1 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i], y = x - x1 + R * y1;
    x1 = x; y1 = y; buf[i] = y;
  }
}

/** A cos² (raised-cosine) fade over the last `tailSamples`, landing on exact zero at the final sample. */
export function cos2Tail(buf: Float32Array, tailSamples: number): void {
  const n = buf.length, m = Math.max(1, Math.min(n, Math.floor(tailSamples)));
  for (let i = 0; i < m; i++) {
    const x = (i + 1) / m, c = Math.cos((Math.PI / 2) * x);
    buf[n - m + i] *= c * c;
  }
  buf[n - 1] = 0;
}

/**
 * Fade both ends to EXACT silence (no clicks): sin² in over `fadeInSamples`, cos² out over `fadeOutSamples`.
 * `power`: equal-power ends (sin / cos) for overlapped uncorrelated streams, whose joins then hold power.
 */
export function seal(buf: Float32Array, fadeInSamples: number, fadeOutSamples: number, power = false): void {
  const n = buf.length;
  if (!n) return;
  const a = Math.max(1, Math.min(n, Math.floor(fadeInSamples))), b = Math.max(1, Math.min(n, Math.floor(fadeOutSamples)));
  for (let i = 0; i < a; i++) {
    const s = Math.sin((Math.PI / 2) * (i / a));
    buf[i] *= power ? s : s * s;
  }
  for (let i = 0; i < b; i++) {
    const c = Math.cos((Math.PI / 2) * ((i + 1) / b));
    buf[n - b + i] *= power ? c : c * c;
  }
  buf[0] = 0; buf[n - 1] = 0;
}

/**
 * Soft peak limiter: a smooth gain envelope (look-ahead attack ~1.3 ms of samples, ~20 ms release at 48 kHz,
 * proportionally longer at lower rates) that never lets |x| exceed `ceiling`. Pure gain riding, no waveshaping:
 * it adds no harmonics. Pass several channels to link them (one gain for the stereo image).
 */
export function limit(buf: Float32Array | readonly Float32Array[], ceiling = 0.94): void {
  const chs = buf instanceof Float32Array ? [buf] : [...new Set(buf)];
  const n = chs[0]?.length ?? 0;
  if (!n) return;
  let peak = 0;
  for (const ch of chs) for (let i = 0; i < n; i++) { const v = Math.abs(ch[i]); if (v > peak) peak = v; }
  if (peak <= ceiling) return;
  const need = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let p = 0;
    for (const ch of chs) { const v = Math.abs(ch[i]); if (v > p) p = v; }
    need[i] = p > ceiling ? ceiling / p : 1;
  }
  // release forward, then attack backward: the gain only ever sits at or below what each sample needs
  const kRel = 1 / 960, kAtt = 1 / 64;
  let g = 1;
  for (let i = 0; i < n; i++) { g = Math.min(need[i], g + (1 - g) * kRel); need[i] = g; }
  g = 1;
  for (let i = n - 1; i >= 0; i--) { g = Math.min(need[i], g + (1 - g) * kAtt); need[i] = g; }
  for (const ch of chs) for (let i = 0; i < n; i++) ch[i] *= need[i];
}

/** A recurrent quadrature oscillator: sin and cos by rotation, renormalised so the amplitude never drifts. */
export interface RecursiveOsc { s: number; c: number; next(): number }
export function recursiveOsc(freq: number, sr: number, phase = 0): RecursiveOsc {
  const w = (TAU * freq) / sr, cw = Math.cos(w), sw = Math.sin(w);
  let n = 0;
  const o: RecursiveOsc = {
    s: Math.sin(phase), c: Math.cos(phase),
    next() {
      const v = o.s;
      const s = o.s * cw + o.c * sw, c = o.c * cw - o.s * sw;
      o.s = s; o.c = c;
      if ((++n & 1023) === 0) { const k = 1.5 - 0.5 * (s * s + c * c); o.s *= k; o.c *= k; }
      return v;
    },
  };
  return o;
}

/**
 * Add one Minnaert bubble into `out` from `offset`: a damped sine at f0 = 3260 / r (r in mm), its pitch rising
 * as the bubble shrinks toward the surface (f = f0 · (1 + ξ · t / τ)). Soft 4-sample onset; skipped above
 * 0.45 · sr. Returns the number of samples written.
 */
export function minnaertBubble(rMm: number, xi: number, tauSec: number, sr: number, out: Float32Array, offset: number, gain: number): number {
  const f0 = 3260 / Math.max(0.05, rMm);
  const i0 = Math.max(0, Math.floor(offset));
  const m = Math.min(out.length - i0, Math.ceil(tauSec * 5 * sr));
  if (m <= 0 || f0 * (1 + 5 * xi) > sr * 0.45) return 0;
  const decay = Math.exp(-1 / (tauSec * sr));
  let e = gain, ph = 0;
  for (let i = 0; i < m; i++) {
    const t = i / sr;
    ph += (TAU * f0 * (1 + (xi * t) / tauSec)) / sr;
    out[i0 + i] += Math.sin(ph) * e * (i < 4 ? (i + 1) / 5 : 1);
    e *= decay;
  }
  return m;
}

/**
 * The spectral weight a felt mallet of contact time `tcSec` gives a mode at `freqHz` (a half-sine force pulse):
 * |cos(π f tc) / (1 − (2 f tc)²)|, with its finite limit π/4 at 2 f tc = 1.
 */
export function feltMalletGain(freqHz: number, tcSec: number): number {
  const x = 2 * freqHz * tcSec, d = 1 - x * x;
  if (Math.abs(d) < 1e-6) return Math.PI / 4;
  return Math.abs(Math.cos(Math.PI * freqHz * tcSec) / d);
}

/** RMS every baked bed loop is normalised to (the beds' level model assumes it). */
export const NOISE_RMS = 0.18;
/** The equal-power seam every baked loop is folded through, s. */
export const LOOP_SEAM_SEC = 0.05;

/**
 * Bake a seamless noise loop: brown (leaky integration, DC-blocked) or pink (Kellet), RMS `NOISE_RMS`,
 * peak-limited. The loop is folded with a 50 ms equal-power seam: the n + seam samples are rendered, the
 * overhang crossfaded into the head, so sample n − 1 flows into sample 0 exactly as the stream did.
 */
export function bakeNoiseLoop(color: "brown" | "pink", seconds: number, sr: number, seed: number): Float32Array {
  const n = Math.max(2, Math.round(seconds * sr)), f = Math.max(1, Math.min(n >> 1, Math.round(LOOP_SEAM_SEC * sr)));
  const r = makeRng(seed), raw = new Float32Array(n + f);
  if (color === "pink") {
    const p = new PinkFilter();
    for (let i = 0; i < 4096; i++) p.run(r() * 2 - 1);       // settle the slow poles
    for (let i = 0; i < raw.length; i++) raw[i] = p.run(r() * 2 - 1);
  } else {
    const leak = Math.exp((-TAU * 6) / sr), hp = Math.exp((-TAU * 4) / sr);
    let b = 0, x1 = 0, y1 = 0;
    for (let i = 0; i < 4096; i++) b = leak * b + (r() * 2 - 1);
    for (let i = 0; i < raw.length; i++) {
      b = leak * b + (r() * 2 - 1);
      const y = b - x1 + hp * y1; x1 = b; y1 = y;
      raw[i] = y;
    }
  }
  let ss = 0;
  for (let i = 0; i < raw.length; i++) ss += raw[i] * raw[i];
  const k = NOISE_RMS / Math.sqrt(ss / raw.length || 1);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = raw[i] * k;
  for (let i = 0; i < f; i++) {
    const a = ((i + 0.5) / f) * (Math.PI / 2);
    out[i] = raw[n + i] * k * Math.cos(a) + raw[i] * k * Math.sin(a);
  }
  limit(out, 0.94);
  return out;
}
