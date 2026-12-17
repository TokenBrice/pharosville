import { describe, expect, it } from "vitest";
import { passMagnitudeDb } from "../engine/filters";
import {
  BAMBOO_BASE_WEIGHTS, BAMBOO_CHIFF_PEAK, BAMBOO_FLUTE_GAIN_SCALE, BAMBOO_PAN_LIMIT, bambooHarmonics, bambooVibratoCurve, triggerBambooFlute,
} from "./bamboo-flute";
import { BAREN_SEC, SHARED_PINK_RATE, SHARED_PINK_SEC, bakeSharedPink, barenEnvelope, triggerBaren } from "./baren";
import {
  FELT_TINE_GAIN_SCALE, FELT_TINE_PAN_MAX, FELT_TINE_PAN_MIN, feltTineHpfHz, feltTineIndex, feltTineSeatHz, feltTineT60, triggerFeltTine,
} from "./felt-tine";
import { SLICE } from "./kit";
import {
  REED_AIR_GAIN_SCALE, REED_BREATH_DEPTH, REED_BREATH_PERIODS, REED_MELODY_DUCK_DB, REED_PIPE_PANS, REED_PIPE_WEIGHT, REED_POCKET_DUCK_DB,
  REED_POCKET_HZ, REED_POCKET_Q, REED_RELEASE_SEC, REED_SOFT_WEIGHTS, REED_WAKE_DELAY_SEC, REED_WAVE_LP_HZ, createReedAir, holdRamp, pitchClassFromD, rampAt, reedHarmonics,
  REED_UNISON_CENTS, reedPipePan, reedPipeWeight, reedSeatHz,
} from "./reed-air";
import {
  SILK_BAKE_MAX_SEC, SILK_D3_HZ, SILK_PCM_BUDGET_BYTES, SILK_PLUCK_GAIN_SCALE, SILK_ROOTS, allpassPhaseDelay, bakeSilkRootNow,
  createSilkPluckBank, ksDesign, nearestSilkRoot, onePolePhaseDelay, silkBakeSamples, silkBankBytes, silkDamping, silkPluckSynth, silkRate,
  silkT60, velocityGain,
} from "./silk-pluck";

// ---------------------------------------------------------------------------------------------------------
// a lightweight AudioContext stub that records automation and connections
// ---------------------------------------------------------------------------------------------------------

type ParamEvent =
  | { kind: "set"; time: number; value: number }
  | { kind: "linear" | "exp"; time: number; value: number }
  | { kind: "target"; time: number; value: number; tau: number }
  | { kind: "curve"; time: number; dur: number; curve: Float32Array };

/** The clock params read their computed `value` from (a browser reports the value at currentTime). */
let clock: () => number = () => 0;
class FakeParam {
  events: ParamEvent[] = [];
  private readonly now = clock;
  constructor(private base: number) {}
  get value(): number { return this.events.length ? this.at(this.now()) : this.base; }
  set value(v: number) { this.base = v; }
  private add(e: ParamEvent) {
    for (const c of this.events) {
      if (c.kind === "curve" && e.time > c.time && e.time < c.time + c.dur) throw new Error("NotSupportedError: event inside a curve");
      if (e.kind === "curve" && c.time >= e.time && c.time < e.time + e.dur) throw new Error("NotSupportedError: curve over an event");
    }
    this.events.push(e);
    this.events.sort((a, b) => a.time - b.time);
    return this;
  }
  setValueAtTime(value: number, time: number) { return this.add({ kind: "set", time, value }); }
  linearRampToValueAtTime(value: number, time: number) { return this.add({ kind: "linear", time, value }); }
  exponentialRampToValueAtTime(value: number, time: number) {
    if (!(value !== 0)) throw new RangeError("exponential ramp to 0");
    return this.add({ kind: "exp", time, value });
  }
  setTargetAtTime(value: number, time: number, tau: number) { return this.add({ kind: "target", time, value, tau }); }
  setValueCurveAtTime(curve: Float32Array, time: number, dur: number) { return this.add({ kind: "curve", time, dur, curve: Float32Array.from(curve) }); }
  cancelScheduledValues(time: number) { this.events = this.events.filter((e) => e.time < time); return this; }
  /** Approximate Web Audio automation value at `t`. */
  at(t: number): number {
    let v = this.base, lastT = 0, target: { value: number; tau: number; t0: number; v0: number } | null = null;
    const tgt = (x: number) => (target ? target.value + (target.v0 - target.value) * Math.exp(-(x - target.t0) / target.tau) : v);
    for (const e of this.events) {
      if (e.kind === "linear" || e.kind === "exp") {
        const v0 = tgt(lastT);
        if (e.time > t) {
          const x = (t - lastT) / (e.time - lastT || 1);
          return e.kind === "linear" ? v0 + (e.value - v0) * x : v0 * Math.pow(e.value / v0, x);
        }
        v = e.value; lastT = e.time; target = null;
        continue;
      }
      if (e.time > t) break;
      v = tgt(e.time); target = null;
      if (e.kind === "set") v = e.value;
      else if (e.kind === "target") target = { value: e.value, tau: e.tau, t0: e.time, v0: v };
      else {
        const c = e as Extract<ParamEvent, { kind: "curve" }>;
        if (t < c.time + c.dur) {
          const x = ((t - c.time) / c.dur) * (c.curve.length - 1), i = Math.floor(x);
          return c.curve[i] + (c.curve[Math.min(i + 1, c.curve.length - 1)] - c.curve[i]) * (x - i);
        }
        v = c.curve[c.curve.length - 1]; lastT = c.time + c.dur;
        continue;
      }
      lastT = e.time;
    }
    return tgt(t);
  }
}

class FakeNode {
  readonly out = new Set<unknown>();
  disconnects = 0;
  constructor(readonly ctx: FakeContext, readonly kind: string) { ctx.nodes.push(this); }
  readonly ports: [unknown, number, number][] = [];
  connect<T>(dest: T, output = 0, input = 0): T { this.ports.push([dest, output, input]); this.out.add(dest); return dest; }
  disconnect() { this.disconnects++; this.out.clear(); }
}
class FakeGain extends FakeNode { readonly gain = new FakeParam(1); }
class FakeBiquad extends FakeNode {
  type = "lowpass"; readonly frequency = new FakeParam(350); readonly Q = new FakeParam(1); readonly gain = new FakeParam(0); readonly detune = new FakeParam(0);
}
class FakePanner extends FakeNode { readonly pan = new FakeParam(0); }
class FakeSource extends FakeNode {
  started: number | null = null; stoppedAt: number | null = null; offset = 0; onended: (() => void) | null = null; ended = false;
  start(t = 0, offset = 0) { if (this.started !== null) throw new Error("InvalidStateError: started twice"); this.started = t; this.offset = offset; }
  stop(t = 0) { if (this.started === null) throw new Error("InvalidStateError: not started"); this.stoppedAt = t; }
  end() { if (this.ended || this.started === null) return; this.ended = true; this.onended?.(); }
}
class FakeOsc extends FakeSource {
  readonly frequency = new FakeParam(440); readonly detune = new FakeParam(0); wave: unknown = null;
  setPeriodicWave(w: unknown) { this.wave = w; }
}
class FakeBufferSource extends FakeSource {
  buffer: FakeBuffer | null = null; loop = false; readonly playbackRate = new FakeParam(1); readonly detune = new FakeParam(0);
}
class FakeBuffer {
  readonly data: Float32Array[];
  constructor(readonly numberOfChannels: number, readonly length: number, readonly sampleRate: number) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  get duration() { return this.length / this.sampleRate; }
  copyToChannel(src: Float32Array, ch: number) { this.data[ch].set(src); }
  getChannelData(ch: number) { return this.data[ch]; }
}
class FakeContext {
  currentTime = 0;
  constructor() { clock = () => this.currentTime; }
  readonly sampleRate = 48000;
  readonly nodes: FakeNode[] = [];
  readonly waves: { re: Float32Array; im: Float32Array }[] = [];
  readonly destination = new FakeGain(this, "destination");
  createGain() { return new FakeGain(this, "gain"); }
  createBiquadFilter() { return new FakeBiquad(this, "biquad"); }
  createStereoPanner() { return new FakePanner(this, "panner"); }
  createOscillator() { return new FakeOsc(this, "osc"); }
  createBufferSource() { return new FakeBufferSource(this, "buffer-source"); }
  createBuffer(ch: number, len: number, sr: number) { return new FakeBuffer(ch, len, sr); }
  createPeriodicWave(re: Float32Array, im: Float32Array) { const w = { re: Float32Array.from(re), im: Float32Array.from(im) }; this.waves.push(w); return w; }
  sources() { return this.nodes.filter((n): n is FakeSource => n instanceof FakeSource); }
  oscs() { return this.nodes.filter((n): n is FakeOsc => n instanceof FakeOsc); }
  endAll() { for (const s of this.sources()) s.end(); }
}
class FakeDelay extends FakeNode { readonly delayTime = new FakeParam(0); }
class StereoContext extends FakeContext {
  createChannelSplitter() { return new FakeNode(this, "splitter"); }
  createChannelMerger() { return new FakeNode(this, "merger"); }
  createDelay() { return new FakeDelay(this, "delay"); }
}
const asAc = (c: FakeContext) => c as unknown as BaseAudioContext;
const asNode = (n: FakeNode) => n as unknown as AudioNode;
/** A voice's output gain, as the stub param. */
const outOf = (v: { gain: GainNode } | null | undefined) => (v?.gain.gain as unknown as FakeParam);
const ofKind = <T extends FakeNode>(ctx: FakeContext, cls: new (...a: never[]) => T, from = 0) => ctx.nodes.slice(from).filter((n): n is T => n instanceof cls);
/** Every node created since `from`, except the destination. */
const created = (ctx: FakeContext, from: number) => ctx.nodes.slice(from).filter((n) => n !== ctx.destination);
const ALL_DISCONNECTED = (ns: FakeNode[]) => ns.every((n) => n.disconnects > 0);

// ---------------------------------------------------------------------------------------------------------
// analysis helpers
// ---------------------------------------------------------------------------------------------------------

function spectrum(x: Float32Array): Float64Array {
  const N = 1024, p = new Float64Array(N / 2);
  for (let o = 0; o + N <= x.length; o += N / 2) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = x[o + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    for (let i = 1, j = 0; i < N; i++) {
      let b = N >> 1;
      for (; j & b; b >>= 1) j ^= b;
      j ^= b;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= N; len <<= 1) {
      const a = (-2 * Math.PI) / len, h = len >> 1;
      for (let i = 0; i < N; i += len) for (let k = 0; k < h; k++) {
        const c = Math.cos(a * k), s = Math.sin(a * k), u = i + k + h;
        const xr = re[u] * c - im[u] * s, xi = re[u] * s + im[u] * c;
        re[u] = re[i + k] - xr; im[u] = im[i + k] - xi; re[i + k] += xr; im[i + k] += xi;
      }
    }
    for (let k = 0; k < N / 2; k++) p[k] += re[k] ** 2 + im[k] ** 2;
  }
  return p;
}
function band(p: Float64Array, sr: number, lo: number, hi: number): number {
  let s = 0;
  const df = sr / 1024;
  for (let k = 0; k < p.length; k++) if (k * df >= lo && k * df < hi) s += p[k];
  return s;
}
/** Autocorrelation pitch over [a, b) s near `f` (± 6 %), parabolic peak. */
function pitch(x: Float32Array, sr: number, a: number, b: number, f: number): number {
  const i0 = Math.floor(a * sr), i1 = Math.floor(b * sr);
  const ac = (lag: number) => { let s = 0; for (let i = i0; i + lag < i1; i++) s += x[i] * x[i + lag]; return s; };
  let best = 0, bestV = -Infinity;
  for (let lag = Math.floor(sr / f / 1.06); lag <= Math.ceil((sr / f) * 1.06); lag++) { const v = ac(lag); if (v > bestV) { bestV = v; best = lag; } }
  const y0 = ac(best - 1), y2 = ac(best + 1), d = (y0 - y2) / (2 * (y0 - 2 * bestV + y2));
  return sr / (best + (Number.isFinite(d) ? d : 0));
}
/** 3–5 kHz power over 200–1200 Hz power of a harmonic series `amps[k − 1]` at f0, through `gainAt(f)`, in dB. */
function harmonicHighOverWarmDb(f0: number, amps: ArrayLike<number>, gainAt: (f: number) => number): number {
  let hi = 0, warm = 0;
  for (let k = 1; k <= amps.length; k++) {
    const f = k * f0, p = (amps[k - 1] * gainAt(f)) ** 2;
    if (f >= 3000 && f < 5000) hi += p;
    if (f >= 200 && f < 1200) warm += p;
  }
  return 10 * Math.log10((hi + 1e-30) / warm);
}
const lpGain = (fc: number) => (f: number) => 10 ** (passMagnitudeDb("lowpass", f, fc, -3.0103, 48000) / 20);
const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
const MiB = 1024 * 1024;
/** The everyday 3-limit lattice (D3 · 3^a · 2^b), never F or F♯. */
const LATTICE = (() => {
  const out: number[] = [];
  for (let a = -2; a <= 5; a++) for (let b = -4; b <= 6; b++) {
    const f = SILK_D3_HZ * 3 ** a * 2 ** b, pc = pitchClassFromD(f);
    if (f >= 140 && f <= 1200 && pc !== 3 && pc !== 4) out.push(f);
  }
  return out.sort((x, y) => x - y);
})();

// ---------------------------------------------------------------------------------------------------------
// silk pluck: the pure Karplus–Strong bake
// ---------------------------------------------------------------------------------------------------------

describe("silk pluck — the Jaffe–Smith KS bake", () => {
  const bakes = SILK_ROOTS.map((r) => bakeSilkRootNow(r.hz, 7));

  it("bakes nine exact 3-limit lattice roots (D G A over three octaves), no F / F♯", () => {
    expect(SILK_ROOTS.map((r) => r.name)).toEqual(["D3", "G3", "A3", "D4", "G4", "A4", "D5", "G5", "A5"]);
    for (const r of SILK_ROOTS) {
      let hits = 0;                                                       // D3 · 3^a · 2^b, nothing else
      for (let a = -3; a <= 3; a++) for (let b = -3; b <= 4; b++) if (Math.abs(r.hz - SILK_D3_HZ * 3 ** a * 2 ** b) < 1e-9) hits++;
      expect(hits).toBe(1);
      expect([0, 5, 7]).toContain(pitchClassFromD(r.hz));
    }
    expect(SILK_ROOTS[5].hz).toBeCloseTo(440.49, 2);
  });

  it("designs every loop with the Thiran Δ in [0.5, 1.5) after the exact L and A_d² phase delays", () => {
    for (const r of SILK_ROOTS) {
      const sr = silkRate(r.hz), w = (2 * Math.PI * r.hz) / sr;
      for (const f of [r.hz, 2 * r.hz * 2 ** (2 / 1200)]) {
        const d = ksDesign(f, sr, silkT60(f), silkDamping(r.hz));
        expect(d.delta).toBeGreaterThanOrEqual(0.5);
        expect(d.delta).toBeLessThan(1.5);
        expect(d.g).toBeLessThan(1);
      }
      const d = ksDesign(r.hz, sr, silkT60(r.hz), silkDamping(r.hz));
      expect(d.eta).toBeCloseTo((1 - d.delta) / (1 + d.delta), 2);        // Thiran's η in the DC limit
      const total = d.N + onePolePhaseDelay(d.c, w) + 2 * allpassPhaseDelay(-0.15, w) + allpassPhaseDelay(d.eta, w);
      expect(Math.abs(total - sr / r.hz)).toBeLessThan(1e-9);              // loop phase exactly 2π at f0
    }
    expect(silkDamping(SILK_D3_HZ)).toBeCloseTo(0.22, 6);
    expect(silkDamping(SILK_D3_HZ * 6)).toBeCloseTo(0.08, 6);
  });

  it.each(SILK_ROOTS.map((r, i) => [r.name, i] as const))("%s: finite, no DC, silent at both ends, below full scale", (_n, i) => {
    const b = bakes[i];
    expect(b.sr).toBe(b.rootHz <= 247.8 ? 16000 : 28000);
    let mean = 0, peak = 0;
    for (const v of b.pcm) { expect(Number.isFinite(v)).toBe(true); mean += v; peak = Math.max(peak, Math.abs(v)); }
    expect(Math.abs(mean / b.pcm.length)).toBeLessThan(1e-3);
    expect(peak).toBeGreaterThan(0.5);
    expect(peak).toBeLessThanOrEqual(0.85 + 1e-6);
    const rms = Math.sqrt(b.pcm.reduce((sum, x) => sum + x * x, 0) / b.pcm.length);
    expect(rms).toBeGreaterThan(0.13);
    expect(rms).toBeLessThanOrEqual(0.14 + 1e-6);
    expect(b.pcm[0]).toBe(0);
    expect(b.pcm[b.pcm.length - 1]).toBe(0);
    let tail = 0;
    for (let k = b.pcm.length - 16; k < b.pcm.length; k++) tail = Math.max(tail, Math.abs(b.pcm[k]));
    expect(tail).toBeLessThan(1e-3);
  });

  it("keeps every fundamental within 6 dB of the strongest partial on cancellation-prone seeds", () => {
    for (const { hz } of SILK_ROOTS) for (const seed of [1, 2, 7, 10, 11, 211, 4242]) {
      const { pcm, sr } = bakeSilkRootNow(hz, seed);
      const p = spectrum(pcm);
      const partial = (k: number) => band(p, sr, k * hz - 40, k * hz + 40);
      let strongest = partial(1);
      for (let k = 2; k * hz < sr / 2; k++) strongest = Math.max(strongest, partial(k));
      expect(10 * Math.log10(partial(1) / strongest), `${hz} Hz seed ${seed}`).toBeGreaterThanOrEqual(-6);
    }
  });

  it.each(SILK_ROOTS.map((r, i) => [r.name, i] as const))("%s: in tune within 3¢ (autocorrelation)", (_n, i) => {
    const b = bakes[i];
    expect(Math.abs(cents(pitch(b.pcm, b.sr, 0.1, 0.6, b.rootHz), b.rootHz))).toBeLessThanOrEqual(3);
  });

  it.each(SILK_ROOTS.map((r, i) => [r.name, i] as const))("%s: 3–5 kHz at least 18 dB under 200–1200 Hz", (_n, i) => {
    for (const b of [bakes[i], bakeSilkRootNow(SILK_ROOTS[i].hz, 4242)]) {
      const p = spectrum(b.pcm);
      expect(10 * Math.log10(band(p, b.sr, 3000, 5000) / band(p, b.sr, 200, 1200))).toBeLessThanOrEqual(-18);
    }
  });

  it("holds the whole bank within 1.6 MiB of PCM and the 1.7 MiB music ceiling, with a 2.2 s decay cap", () => {
    expect(SILK_BAKE_MAX_SEC).toBeGreaterThanOrEqual(2.2);
    // the low roots (16 kHz) ring the full cap; nothing is cut shorter than it was at 1.75 s
    for (const b of bakes) expect(b.pcm.length / b.sr).toBeGreaterThanOrEqual(Math.min(0.6 * silkT60(b.rootHz), 1.75) - 1e-3);
    expect(bakes[0].pcm.length / bakes[0].sr).toBeCloseTo(SILK_BAKE_MAX_SEC, 3);
    const total = bakes.reduce((s, b) => s + b.pcm.length * 4, 0);
    expect(total).toBe(silkBankBytes());
    expect(total).toBeLessThanOrEqual(1.6 * MiB);
    expect(total).toBeLessThanOrEqual(SILK_PCM_BUDGET_BYTES);
    expect(total).toBeGreaterThan(1.3 * MiB);
  });

  it("is deterministic per seed and yields at most every SLICE samples", () => {
    const a = bakeSilkRootNow(SILK_ROOTS[3].hz, 11).pcm, b = bakeSilkRootNow(SILK_ROOTS[3].hz, 11).pcm, c = bakeSilkRootNow(SILK_ROOTS[3].hz, 12).pcm;
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    const g = silkPluckSynth(SILK_ROOTS[0].hz, 1);
    let yields = 0;
    for (let s = g.next(); !s.done; s = g.next()) yields++;
    expect(yields).toBe(Math.floor(bakes[0].pcm.length / SLICE));
  });
});

// ---------------------------------------------------------------------------------------------------------
// silk pluck: the bank and its voices
// ---------------------------------------------------------------------------------------------------------

describe("silk pluck — bank and trigger", () => {
  it("plays a live PeriodicWave stand-in while the nearest root is unbaked, and disconnects it on end", () => {
    const ctx = new FakeContext(), bank = createSilkPluckBank(asAc(ctx), 3), from = ctx.nodes.length;
    const v = bank.trigger(0.5, SILK_ROOTS[3].hz * 9 / 8, 0.4, 0.8, { destination: asNode(ctx.destination) });
    expect(v).not.toBeNull();
    expect(ofKind(ctx, FakeBufferSource, from)).toHaveLength(0);
    const [osc] = ofKind(ctx, FakeOsc, from);
    expect(osc.wave).not.toBeNull();
    expect(osc.frequency.value).toBe(SILK_ROOTS[3].hz * 9 / 8);         // the exact lattice frequency, no ET snap
    expect(osc.started).toBe(0.5);
    const nodes = created(ctx, from);
    expect(v?.nodes).toHaveLength(nodes.length);
    expect(ALL_DISCONNECTED(nodes)).toBe(false);
    osc.end();
    expect(ALL_DISCONNECTED(nodes)).toBe(true);
  });

  it("bakes incrementally under work(), then resamples the nearest root with the velocity law and the voice LP", () => {
    const ctx = new FakeContext(), bank = createSilkPluckBank(asAc(ctx), 3);
    let steps = 0;
    while (!bank.work(0)) steps++;
    expect(steps).toBeGreaterThan(9);
    expect(bank.bakedCount).toBe(9);
    expect(bank.bytes).toBe(silkBankBytes());
    expect(bank.bytes).toBeLessThanOrEqual(1.6 * MiB);
    const from = ctx.nodes.length, f = SILK_D3_HZ * 2 * 9 / 8, vel = 0.6;   // E4
    const v = bank.trigger(1, f, 0.5, vel, { destination: asNode(ctx.destination), orn: "p", pan: -0.5 });
    const [src] = ofKind(ctx, FakeBufferSource, from);
    const root = SILK_ROOTS[nearestSilkRoot(f)].hz;
    expect(src.playbackRate.value).toBeCloseTo(f / root, 12);
    expect(src.buffer?.sampleRate).toBe(silkRate(root));
    const [lp] = ofKind(ctx, FakeBiquad, from);
    expect(lp.frequency.value).toBeCloseTo(Math.min(1400 * 6 ** vel, 14 * f), 6);
    expect(lp.Q.value).toBeCloseTo(-3.0103, 3);
    expect(src.detune.at(1)).toBeCloseTo(20, 6);
    expect(src.detune.at(1.1)).toBeCloseTo(10, 6);
    expect(src.detune.at(1.2)).toBeCloseTo(0, 6);
    expect(outOf(v).at(1.01)).toBeCloseTo(velocityGain(vel) * SILK_PLUCK_GAIN_SCALE, 9);
    expect(velocityGain(vel)).toBeCloseTo(Math.pow(vel, 1.6), 12);
    const nodes = created(ctx, from);
    src.end();
    expect(ALL_DISCONNECTED(nodes)).toBe(true);
  });

  it("h plays the octave harmonic softer; low notes fold their pan to the centre; stop() retracts", () => {
    const ctx = new FakeContext(), bank = createSilkPluckBank(asAc(ctx), 3);
    bank.bakeAllSync();
    let from = ctx.nodes.length;
    const h = bank.trigger(0, SILK_ROOTS[3].hz, 1, 1, { destination: asNode(ctx.destination), orn: "h" });
    const [src] = ofKind(ctx, FakeBufferSource, from);
    expect(src.playbackRate.value).toBeCloseTo(1, 12);                   // 2 · D4 = D5, a baked root
    expect(src.buffer?.length).toBe(Math.ceil(Math.min(0.6 * silkT60(SILK_ROOTS[6].hz), SILK_BAKE_MAX_SEC) * 28000));
    expect(outOf(h).at(0.01)).toBeLessThan(SILK_PLUCK_GAIN_SCALE * 0.5);
    from = ctx.nodes.length;
    const low = bank.trigger(0, SILK_D3_HZ, 1, 1, { destination: asNode(ctx.destination), pan: 1 });
    const [pn] = ofKind(ctx, FakePanner, from);
    expect(Math.abs(pn.pan.value)).toBeLessThan(0.1);
    ctx.currentTime = 0.3;
    low?.stop(0.3);
    expect(low?.stopAt).toBeCloseTo(0.335, 6);
    expect(ofKind(ctx, FakeBufferSource, from)[0].stoppedAt).toBeCloseTo(0.335, 6);
    expect(outOf(low).at(0.34)).toBe(0);
    bank.dispose();
    expect(bank.bytes).toBe(0);
    expect(bank.trigger(1, 300, 1, 1, { destination: asNode(ctx.destination) })).toBeNull();
  });

  it("r is pitch-neutral: a rolled chord detunes none of its strings (the roll is the ornament)", () => {
    for (const baked of [false, true]) {
      const ctx = new FakeContext(), bank = createSilkPluckBank(asAc(ctx), 3);
      if (baked) bank.bakeAllSync();
      const from = ctx.nodes.length, D4 = SILK_D3_HZ * 2;
      for (const [k, f] of [D4, D4 * 4 / 3, D4 * 2].entries()) bank.trigger(k * 0.075, f, 2, 0.6, { destination: asNode(ctx.destination), orn: "r" });
      const strings = [...ofKind(ctx, FakeBufferSource, from), ...ofKind(ctx, FakeOsc, from)];
      expect(strings).toHaveLength(3);
      const detuned = strings.filter((s) => s.detune.events.length > 0 || [0.2, 0.35, 0.6, 1].some((t) => s.detune.at(t) !== 0));
      expect(detuned).toHaveLength(0);
    }
  });

  it("sends both baked and live strings through a quiet opposite-side 9 ms body tap before the retract gain", () => {
    const ctx = new StereoContext(), bank = createSilkPluckBank(asAc(ctx), 7);
    for (const baked of [false, true]) {
      if (baked) bank.bakeAllSync();
      for (const f of [SILK_D3_HZ, 440.49]) {
        const from = ctx.nodes.length, pan = baked ? 0.4 : -0.4;
        const v = bank.trigger(1, f, 1, 0.6, { destination: asNode(ctx.destination), pan });
        const [dry, wet] = ofKind(ctx, FakePanner, from), [delay] = ofKind(ctx, FakeDelay, from);
        const [lp, body] = ofKind(ctx, FakeBiquad, from), tap = [...body.out][0] as FakeGain;
        expect(lp.out.has(dry) && lp.out.has(delay)).toBe(true);
        expect(delay.delayTime.value).toBe(0.009);
        expect(delay.out.has(body)).toBe(true);
        expect([body.type, body.frequency.value]).toEqual(["lowpass", 1400]);
        expect(20 * Math.log10(tap.gain.value)).toBeCloseTo(-14, 6);
        expect(tap.out.has(wet)).toBe(true);
        expect(dry.pan.value * wet.pan.value).toBeLessThan(0);
        expect(Math.abs(wet.pan.value)).toBeLessThanOrEqual(f < 250 ? 0.03 : 0.45);
        expect(dry.out.has(v?.gain) && wet.out.has(v?.gain)).toBe(true);
        if (baked) expect(outOf(v).at(1.01)).toBeCloseTo(velocityGain(0.6) * SILK_PLUCK_GAIN_SCALE, 9);
        else expect(([...ctx.oscs().at(-1)!.out][0] as FakeGain).gain.at(1.002)).toBeCloseTo(0.5, 6);
        v?.stop(1.1);
        expect(outOf(v).at(1.14)).toBe(0);
        ctx.endAll();
        expect(ALL_DISCONNECTED(created(ctx, from))).toBe(true);
      }
    }
  });

  it("the live stand-in rings exactly as long as the baked root will (no length jump once baked)", () => {
    for (const f of [SILK_D3_HZ, SILK_D3_HZ * 9 / 8, SILK_D3_HZ * 2 * 27 / 16, SILK_D3_HZ * 6]) {
      const live = new FakeContext(), baked = new FakeContext();
      const a = createSilkPluckBank(asAc(live), 3), b = createSilkPluckBank(asAc(baked), 3);
      b.bakeAllSync();
      const va = a.trigger(0, f, 10, 0.7, { destination: asNode(live.destination) });
      const vb = b.trigger(0, f, 10, 0.7, { destination: asNode(baked.destination) });
      const root = SILK_ROOTS[nearestSilkRoot(f)].hz;
      expect(va?.stopAt).toBeCloseTo(vb!.stopAt, 6);
      expect(vb!.stopAt).toBeCloseTo(Math.min(10 + 2.5, silkBakeSamples(root) / silkRate(root) / (f / root)) + 0.005, 6);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// felt tine
// ---------------------------------------------------------------------------------------------------------

describe("felt piano — beating strings and shared pink hammer", () => {
  it("softly attacks, settles, darkens and fades both strings with the same envelope", () => {
    const ctx = new FakeContext(), f = 440.49, vel = 0.7, start = 2;
    const v = triggerFeltTine(asAc(ctx), start, f, 0.8, vel, { destination: asNode(ctx.destination) });
    const [a, b] = ctx.oscs(), [noise] = ofKind(ctx, FakeBufferSource);
    expect([a.frequency.value, b.frequency.value]).toEqual([f, f]);
    expect([a.detune.at(start), b.detune.at(start)]).toEqual([-1.8, 1.8]);
    expect(a.wave).toBe(b.wave);
    const env = [...a.out][0] as FakeGain;
    expect(b.out.has(env)).toBe(true);
    const attack = start + 0.028 - 0.008 * vel;
    expect(env.gain.at(start)).toBe(0);
    expect(env.gain.at(attack)).toBeCloseTo(1, 9);
    expect(env.gain.at(attack + 0.4)).toBeCloseTo(0.42 + 0.58 / Math.E, 9);
    const settle = attack + 1.2;
    expect(env.gain.at(settle + feltTineT60(f) / 6.908)).toBeCloseTo(env.gain.at(settle) / Math.E, 9);
    const [hp, lp, thock, brush] = ofKind(ctx, FakeBiquad);
    expect([hp.type, hp.frequency.value, lp.type]).toEqual(["highpass", feltTineHpfHz(f), "lowpass"]);
    expect(env.out.has(hp) && hp.out.has(lp)).toBe(true);
    expect(lp.frequency.at(start)).toBe(2600);
    expect(lp.frequency.at(start + 0.32 + 0.23 * vel)).toBeCloseTo(850, 6);
    expect(noise.loop).toBe(true);
    expect(noise.offset).toBeCloseTo(start % SHARED_PINK_SEC, 9);
    expect(noise.stoppedAt).toBeCloseTo(start + 0.02, 9);
    expect(noise.out.has(thock) && noise.out.has(brush)).toBe(true);
    expect([thock.type, thock.frequency.value, brush.type, brush.frequency.value]).toEqual(["lowpass", 450, "bandpass", 1400]);
    const puff = [...thock.out][0] as FakeGain, tip = [...brush.out][0] as FakeGain;
    expect(tip.gain.value).toBeLessThan(1);
    expect(tip.out.has(puff) && puff.out.has(hp)).toBe(true);
    expect(puff.gain.at(start)).toBe(0);
    expect(puff.gain.at(start + 0.008)).toBeCloseTo(0.16 * feltTineIndex(f, vel), 9);
    expect(puff.gain.at(start + 0.02)).toBe(0);
    const end = start + 0.8 + 2.5, level = velocityGain(vel) * FELT_TINE_GAIN_SCALE;
    expect(outOf(v).at(start + 0.01)).toBeCloseTo(level, 9);
    expect(outOf(v).at(end - 0.025)).toBeCloseTo(level / 2, 9);
    expect(outOf(v).at(end)).toBe(0);
    expect(a.stoppedAt).toBeCloseTo(end + 0.005, 9);
    const nodes = created(ctx, 0);
    expect(v?.nodes).toHaveLength(nodes.length);
    noise.end();
    a.end();
    expect(ALL_DISCONNECTED(nodes)).toBe(false);
    b.end();
    expect(ALL_DISCONNECTED(nodes)).toBe(true);
  });

  it("caches one warm wave over the lattice and tilts keyboard placement within the pan limits", () => {
    const ctx = new FakeContext(), destination = asNode(ctx.destination);
    const panAt = (f: number, pan = 0) => {
      const from = ctx.nodes.length;
      triggerFeltTine(asAc(ctx), 0, f, 1, 1, { destination, pan });
      return ofKind(ctx, FakePanner, from)[0].pan.value;
    };
    expect([FELT_TINE_PAN_MIN, FELT_TINE_PAN_MAX]).toEqual([-0.45, 0.5]);
    expect(panAt(294)).toBeLessThan(0);
    expect(panAt(587)).toBeGreaterThan(0);
    expect(panAt(392, 0.2)).toBeCloseTo(0.2, 9);
    expect(panAt(392, -1)).toBe(FELT_TINE_PAN_MIN);
    expect(panAt(392, 1)).toBe(FELT_TINE_PAN_MAX);
    expect(ctx.waves).toHaveLength(1);
    const amps = ctx.waves[0].im.slice(1);
    expect(amps).toHaveLength(10);
    expect(amps[0]).toBe(1);
    for (const f of LATTICE) {
      expect(feltTineHpfHz(f)).toBe(Math.max(40, 0.4 * f));
      expect(passMagnitudeDb("highpass", f, feltTineHpfHz(f), -3.0103, 48000)).toBeGreaterThan(-0.5);
      expect(harmonicHighOverWarmDb(f, amps, lpGain(feltTineSeatHz(f)))).toBeLessThanOrEqual(-18);
    }
  });

  it("caps long notes, folds bass, scoops both strings and softens octave harmonics even in a minimal context", () => {
    const ctx = new FakeContext(), destination = asNode(ctx.destination);
    Object.assign(ctx, { createBuffer: undefined, createBufferSource: undefined, createPeriodicWave: undefined });
    triggerFeltTine(asAc(ctx), 0, SILK_D3_HZ, 10, 1, { destination, orn: "s", pan: 1 });
    expect(ctx.sources()).toHaveLength(2);
    ctx.oscs().forEach((o, i) => {
      expect(o.stoppedAt).toBeCloseTo(6.005, 9);
      expect(o.detune.at(0)).toBeCloseTo((i ? 1.8 : -1.8) - 15, 9);
      expect(o.detune.at(0.09)).toBe(i ? 1.8 : -1.8);
    });
    expect(Math.abs(ofKind(ctx, FakePanner)[0].pan.value)).toBeLessThan(0.032);
    const from = ctx.nodes.length;
    const h = triggerFeltTine(asAc(ctx), 0, SILK_D3_HZ * 2, 1, 1, { destination, orn: "h" });
    expect(ofKind(ctx, FakeOsc, from)[0].frequency.value).toBeCloseTo(SILK_D3_HZ * 4, 9);
    expect(ofKind(ctx, FakeBiquad, from)[1].frequency.at(0)).toBeLessThan(feltTineSeatHz(SILK_D3_HZ * 4));
    expect(outOf(h).at(0.1)).toBeCloseTo(0.5 * FELT_TINE_GAIN_SCALE, 9);
    expect(triggerFeltTine(asAc(ctx), 0, 300, 1, 0, { destination })).toBeNull();
    ctx.endAll();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// bamboo flute
// ---------------------------------------------------------------------------------------------------------

describe("bamboo flute — live fue", () => {
  it("folds the bore resonances into a cached PeriodicWave and keeps 3–5 kHz ≥ 18 dB down through its seat", () => {
    for (const f of LATTICE.filter((x) => x >= 290)) {
      const h = bambooHarmonics(f);
      expect(h.length).toBe(Math.max(2, Math.floor(3600 / f)));
      expect(harmonicHighOverWarmDb(f, h, lpGain(2800))).toBeLessThanOrEqual(-18);
    }
    const h = bambooHarmonics(300);                                        // 2·300 = 600 Hz sits on the 650 Hz bore
    expect(h[1] / BAMBOO_BASE_WEIGHTS[1]).toBeGreaterThan(1.3);
    const ctx = new FakeContext();
    triggerBambooFlute(asAc(ctx), 0, 587.32, 0.5, 0.7, { destination: asNode(ctx.destination) });
    triggerBambooFlute(asAc(ctx), 1, 587.32, 0.5, 0.7, { destination: asNode(ctx.destination) });
    expect(ctx.waves).toHaveLength(1);
    expect(ctx.oscs()[0].wave).toBe(ctx.oscs()[1].wave);
  });

  it("loops breath through the release, scoops on meri, vibrates late on long notes only and cleans up", () => {
    const ctx = new FakeContext(), f = 440.49;
    const v = triggerBambooFlute(asAc(ctx), 0, f, 1.2, 0.8, { destination: asNode(ctx.destination), orn: "s", pan: 0.5 });
    expect(ctx.oscs()).toHaveLength(1);                                    // the tone only: zero LFO oscillators
    const [osc] = ctx.oscs(), [noise] = ofKind(ctx, FakeBufferSource);
    expect(osc.frequency.value).toBe(f);
    expect(noise.loop).toBe(true);
    expect(noise.buffer?.duration).toBeCloseTo(SHARED_PINK_SEC, 9);
    expect(noise.buffer?.sampleRate).toBe(SHARED_PINK_RATE);
    const end = 1.2 + 0.42;
    expect(noise.stoppedAt).toBeCloseTo(end + 0.005, 9);
    expect(noise.stoppedAt).toBe(osc.stoppedAt);
    expect(osc.detune.at(0)).toBe(-40);
    expect(osc.detune.at(0.07)).toBeCloseTo(0, 9);
    expect(osc.detune.events.some((e) => e.kind === "curve" && Math.abs(e.time - 0.38) < 1e-9)).toBe(true);
    const curve = bambooVibratoCurve(0.8, 12);
    expect(Math.max(...curve)).toBeLessThanOrEqual(12);
    expect(Math.max(...curve)).toBeGreaterThan(6);
    expect(curve[curve.length - 1]).toBe(0);
    const [body, bp, seat] = ofKind(ctx, FakeBiquad);
    expect(noise.out.has(body) && noise.out.has(bp)).toBe(true);
    expect([body.type, body.frequency.value, body.Q.value]).toEqual(["bandpass", 900, 1.2]);
    expect([bp.type, bp.frequency.value, bp.Q.value]).toEqual(["bandpass", 2000, 1.5]);
    expect(seat.frequency.at(0)).toBe(1500);
    expect(seat.frequency.at(0.08)).toBe(1500 + 1300 * 0.8);
    expect(seat.frequency.at(0.6)).toBeCloseTo(900, 3);
    expect(BAMBOO_PAN_LIMIT).toBe(0.32);
    expect(ofKind(ctx, FakePanner)[0].pan.value).toBe(BAMBOO_PAN_LIMIT);
    const hollow = [...body.out][0] as FakeGain, env = [...osc.out][0] as FakeGain;
    expect(hollow.out.has(env) && env.out.has(seat)).toBe(true);
    const breath = [...bp.out][0] as FakeGain;
    expect(breath.out.has(seat)).toBe(true);
    const peak = breath.gain.at(0.014), halo = breath.gain.at(1.2);
    expect(peak).toBe(BAMBOO_CHIFF_PEAK);
    expect(20 * Math.log10(halo / peak)).toBeCloseTo(-12, 4);
    expect(breath.gain.at(0.059)).toBeCloseTo(halo + (peak - halo) / Math.E, 6);
    expect(breath.gain.at(end - 0.08)).toBeCloseTo(halo, 8);
    expect(breath.gain.at(end - 0.04)).toBeCloseTo(halo / 2, 8);
    expect(breath.gain.at(end)).toBe(0);
    expect(outOf(v).at(0.05)).toBeCloseTo(velocityGain(0.8) * BAMBOO_FLUTE_GAIN_SCALE, 9);
    const nodes = created(ctx, 0);
    noise.end();
    expect(ALL_DISCONNECTED(nodes)).toBe(false);
    osc.end();
    expect(ALL_DISCONNECTED(nodes)).toBe(true);

    const ctx2 = new FakeContext();
    triggerBambooFlute(asAc(ctx2), 0, f, 0.6, 0.72, { destination: asNode(ctx2.destination) });
    expect(ctx2.oscs()[0].detune.events).toHaveLength(0);                 // short, plain: no scoop, no vibrato
    expect(ofKind(ctx2, FakePanner)[0].pan.value).toBe(0);
    const normal = [...ofKind(ctx2, FakeBiquad)[0].out][0] as FakeGain;
    expect(20 * Math.log10(hollow.gain.value / normal.gain.value)).toBeCloseTo(4, 6);
  });

  it("releases the body and tone without a late pressure swell on the shortest notes", () => {
    const ctx = new FakeContext();
    triggerBambooFlute(asAc(ctx), 0, 660, 0.12, 0.6, { destination: asNode(ctx.destination) });
    const env = [...ctx.oscs()[0].out][0] as FakeGain;
    expect(env.gain.at(0.12)).toBeGreaterThan(0.9);
    expect(env.gain.at(0.42)).toBeLessThan(0.01);
  });

  it("connects to the previous pitch in either direction, capping wide leaps and ignoring invalid pitches", () => {
    for (const interval of [-2400, -350, 0, 120, 700, 1800]) {
      const ctx = new FakeContext(), f = 660, prevFreqHz = f * 2 ** (interval / 1200);
      triggerBambooFlute(asAc(ctx), 1, f, 0.85, 0.9, {
        destination: asNode(ctx.destination), prevFreqHz, ...(interval < 0 ? { orn: "p" as const } : {}),
      });
      const pitch = ctx.oscs()[0].detune, from = Math.max(-700, Math.min(700, interval));
      const len = 0.055 + 0.055 * Math.abs(from) / 700;
      expect(pitch.at(1)).toBeCloseTo(from, 6);
      expect(pitch.at(1 + len / 2)).toBeCloseTo(from / 2, 6);
      expect(pitch.at(1 + len)).toBeCloseTo(0, 6);
      expect(pitch.events.some((e) => e.kind === "curve")).toBe(true);
    }
    for (const prevFreqHz of [0, -1, NaN, Infinity]) {
      const ctx = new FakeContext();
      triggerBambooFlute(asAc(ctx), 0, 660, 0.5, 0.9, { destination: asNode(ctx.destination), prevFreqHz, orn: "p" });
      expect(ctx.oscs()[0].detune.at(0)).toBe(-25);
    }
  });

  it("settles kari within 90 ms, honours caller pan and varies delayed vibrato deterministically", () => {
    const note = (start: number, pan: number) => {
      const ctx = new FakeContext();
      triggerBambooFlute(asAc(ctx), start, 1100, 1.8, 1, { destination: asNode(ctx.destination), pan });
      const [osc] = ctx.oscs(), [body, bp, seat] = ofKind(ctx, FakeBiquad);
      expect([body.frequency.value, bp.frequency.value, seat.frequency.at(start + 0.08)]).toEqual([1600, 3080, 2800]);
      expect(ofKind(ctx, FakePanner)[0].pan.value).toBe(Math.max(-0.32, pan));
      expect(osc.detune.at(start)).toBe(10);
      expect(osc.detune.at(start + 0.09)).toBe(0);
      expect(osc.detune.at(start + 0.37)).toBe(0);
      expect(osc.detune.at(start + 1.8)).toBeCloseTo(0, 6);
      return osc.detune.at(start + 1);
    };
    expect(note(1, 0)).toBe(note(1, 0.28));
    expect(note(1, -0.2)).not.toBe(note(2, -0.5));
  });

  it("approaches p from 25 cents below and lifts only the breath by 2 dB over 80 ms", () => {
    const ctx = new FakeContext();
    triggerBambooFlute(asAc(ctx), 1, 440.49, 1.5, 0.8, { destination: asNode(ctx.destination), orn: "p" });
    const [osc] = ctx.oscs();
    expect(osc.detune.at(1)).toBe(-25);
    expect(osc.detune.at(1.055)).toBeCloseTo(-12.5, 6);
    expect(osc.detune.at(1.11)).toBeCloseTo(0, 6);
    const [, bp, seat] = ofKind(ctx, FakeBiquad);
    const breath = [...bp.out][0] as FakeGain;
    const lift = [...breath.out][0] as FakeGain;
    expect(lift.out.has(seat)).toBe(true);
    expect(lift.gain.at(1)).toBe(1);
    expect(20 * Math.log10(lift.gain.at(1.08))).toBeCloseTo(2, 6);
    expect(lift.gain.at(1.8)).toBeCloseTo(1, 6);
    expect(20 * Math.log10(breath.gain.at(1.8) / breath.gain.at(1.014))).toBeCloseTo(-12, 4);
    ctx.endAll();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// reed air
// ---------------------------------------------------------------------------------------------------------

describe("reed air — the five-pipe shō pad", () => {
  const D3 = SILK_D3_HZ, A3 = D3 * 1.5, D4 = D3 * 2, E4 = D4 * 9 / 8, B4 = D4 * 27 / 16, G4 = D4 * 4 / 3;
  const target = (freqsHz: number[], active = true, gain = 1) => ({ active, freqsHz, gain, darkness: 0.5 });
  const masterOf = (ctx: FakeContext) => ofKind(ctx, FakeGain).find((g) => g.out.has(ctx.destination)) as FakeGain;

  const panOf = (o: FakeOsc) => [...o.out][0] as FakePanner;
  const ampOf = (o: FakeOsc) => [...panOf(o).out][0] as FakeGain;

  it("builds a sine-forward soft-pipe wave (no buzzing 1/k series) and keeps 3–5 kHz ≥ 30 dB down", () => {
    for (const f of LATTICE) expect(harmonicHighOverWarmDb(f, reedHarmonics(f), lpGain(reedSeatHz(0)))).toBeLessThanOrEqual(-30);
    const lp = (f: number) => 1 / Math.sqrt(1 + (f / REED_WAVE_LP_HZ) ** 4);
    const h = reedHarmonics(150);
    expect(h[1] / h[0]).toBeCloseTo(REED_SOFT_WEIGHTS[1] * lp(300) / lp(150), 6);
    expect(REED_SOFT_WEIGHTS).toEqual([1, 0.34, 0.14, 0.055, 0.022, 0.008, 0.003, 0.001]);
    expect(REED_WAVE_LP_HZ).toBe(1400);
    for (const f of LATTICE) {
      const r = reedHarmonics(f);
      expect(20 * Math.log10(r[1] / r[0])).toBeLessThanOrEqual(-9);
      expect(20 * Math.log10(r[2] / r[0])).toBeLessThanOrEqual(-17);
    }
    expect(REED_BREATH_PERIODS).toEqual([23.7, 29.3, 37.1, 43.9, 53.1]);
  });

  it("tilts upper pipes down so a high colour pipe nests under the D3–A3 floor", () => {
    expect(REED_PIPE_WEIGHT).toBe(0.42);
    expect(reedPipeWeight(D3)).toBe(REED_PIPE_WEIGHT);
    expect(reedPipeWeight(G4)).toBeLessThan(reedPipeWeight(A3));
    expect(reedPipeWeight(A3)).toBeLessThanOrEqual(reedPipeWeight(D3));
    expect(reedPipeWeight(G4)).toBeCloseTo(0.42 * (220 / G4) ** 0.55, 9);
    expect(reedPipeWeight(B4)).toBeLessThan(reedPipeWeight(G4));
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 9);
    reed.setTarget(target([D3, A3, G4]), 0);
    const amp = (f: number) => ampOf(ctx.oscs().find((o) => o.frequency.value === f) as FakeOsc).gain.at(1);
    expect(amp(G4)).toBeLessThan(amp(D3));
    expect(amp(D3)).toBeCloseTo(reedPipeWeight(D3), 9);
    expect(amp(G4)).toBeCloseTo(reedPipeWeight(G4) * Math.SQRT1_2, 9);
    reed.dispose();
  });

  it("blooms over 1.6 s after 50 ms, centres lows and spreads matched unison pairs above 165 Hz", () => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 9);
    const [hpf, pocket, seat] = ofKind(ctx, FakeBiquad);
    expect([hpf.type, hpf.frequency.value, pocket.type, pocket.frequency.value, pocket.Q.value, seat.type])
      .toEqual(["highpass", 90, "peaking", REED_POCKET_HZ, REED_POCKET_Q, "lowpass"]);
    expect([REED_POCKET_HZ, REED_POCKET_Q]).toEqual([520, 0.8]);
    expect(pocket.out.has(seat)).toBe(true); // one stereo filter when splitter/merger are unavailable
    expect(REED_AIR_GAIN_SCALE).toBe(0.25);
    expect(REED_PIPE_PANS).toEqual([-0.78, -0.52, 0, 0.52, 0.78]);
    expect(reedPipePan(0, 164.9)).toBe(0);
    expect(reedPipePan(0, 165)).toBeCloseTo(-0.78 * 25 / 110, 9);
    reed.setTarget(target([D3, A3, D4, E4, B4]), 1);
    expect(reed.awake).toBe(true);
    expect(ctx.oscs()).toHaveLength(9);
    expect(ctx.waves).toHaveLength(5);
    const master = masterOf(ctx);
    expect(master.gain.at(1.05)).toBeCloseTo(0, 6);
    expect(master.gain.at(1.85)).toBeCloseTo(0.5 * REED_AIR_GAIN_SCALE, 6);
    expect(master.gain.at(2.65)).toBeCloseTo(REED_AIR_GAIN_SCALE, 6);
    const [low, ...upper] = ctx.oscs();
    expect(low.detune.value).toBe(0);
    expect(panOf(low).pan.value).toBe(0);
    for (let i = 0; i < upper.length; i += 2) {
      const a = upper[i], b = upper[i + 1], pan = reedPipePan(1 + i / 2, a.frequency.value);
      expect(a.wave).toBe(b.wave);
      expect(ampOf(a)).toBe(ampOf(b));
      expect([a.detune.value, b.detune.value]).toEqual([-4.2, 4.2]);
      expect(panOf(a).pan.value).toBeCloseTo(pan - 0.14, 9);
      expect(panOf(b).pan.value).toBeCloseTo(Math.min(0.88, pan + 0.14), 9);
    }
    reed.update(2, 25);
    expect(ctx.oscs()).toHaveLength(9);
    const breath = new Set(ctx.oscs().map((o) => [...ampOf(o).out][0] as FakeGain));
    expect(breath.size).toBe(5);
    expect(REED_BREATH_DEPTH).toBe(0.22);
    const vals = [...breath][0].gain.events.map((e) => (e as { value: number }).value);
    expect(Math.max(...vals)).toBeLessThanOrEqual(1 + REED_BREATH_DEPTH + 1e-9);
    expect(Math.min(...vals)).toBeGreaterThanOrEqual(1 - REED_BREATH_DEPTH - 1e-9);
    expect(Math.max(...vals) - Math.min(...vals)).toBeGreaterThan(0.4);
    reed.dispose();
  });

  it("sweeps each seat independently and feeds high-passed, modulated delays to the stereo wet path", () => {
    const ctx = new StereoContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination));
    const [, pocket, left, right, hp] = ofKind(ctx, FakeBiquad);
    const [split, chorusSplit] = ctx.nodes.filter((n) => n.kind === "splitter");
    const [merge, chorusMerge] = ctx.nodes.filter((n) => n.kind === "merger");
    const duck = [...merge.out][0] as FakeGain;
    expect(pocket.out.has(split)).toBe(true);
    expect(duck.out.has(hp)).toBe(true);
    expect([hp.type, hp.frequency.value]).toEqual(["highpass", 280]);
    expect(hp.out.has(chorusSplit)).toBe(true);
    const dry = [...duck.out].find((n) => n instanceof FakeGain) as FakeGain;
    const wet = [...chorusMerge.out][0] as FakeGain;
    expect([dry.gain.value, wet.gain.value]).toEqual([0.85, 0.38]);
    expect([dry, wet].every((g) => g.out.has(masterOf(ctx)))).toBe(true);
    reed.setTarget({ ...target([D3, D4]), darkness: 0, transitionSec: 3 }, 0);
    reed.update(0, 25);
    const lfos = ctx.oscs().filter((o) => !o.wave), delays = ofKind(ctx, FakeDelay);
    expect(lfos.map((o) => o.frequency.value)).toEqual([0.17, 0.23]);
    expect(delays.map((d) => d.delayTime.value)).toEqual([0.015, 0.023]);
    [left, right].forEach((seat, i) => {
      expect(seat.type).toBe("lowpass");
      expect(seat.Q.value).toBeCloseTo(-3.0103, 4);
      expect(split.ports[i][0]).toBe(seat);
      expect(split.ports[i][1]).toBe(i);
      expect(seat.ports[0][0]).toBe(merge);
      expect(seat.ports[0][2]).toBe(i);
      expect(chorusSplit.ports[i][0]).toBe(delays[i]);
      expect(chorusSplit.ports[i][1]).toBe(i);
      expect(delays[i].ports[0][0]).toBe(chorusMerge);
      expect(delays[i].ports[0][2]).toBe(i);
      const depth = [...lfos[i].out][0] as FakeGain;
      expect(depth.gain.value).toBe([0.0022, 0.0024][i]);
      expect(depth.out.has(delays[i].delayTime)).toBe(true);
      for (let t = 1; t <= 25; t++) {
        expect(seat.frequency.at(t)).toBeCloseTo(1350 * (1 + 0.22 * Math.sin(2 * Math.PI * t / [19.3, 27.7][i])), 6);
      }
    });
    const cut = left.frequency.at(3.5);
    reed.setTarget({ ...target([D3, D4]), darkness: 1, transitionSec: 3 }, 3.5);
    reed.update(3.5, 5);
    expect(left.frequency.at(3.5)).toBeCloseTo(cut, 9);
    expect(left.frequency.at(5.5)).toBeCloseTo(780 * (1 + 0.22 * Math.sin(11 * Math.PI / 19.3)), 6);
    expect(ctx.oscs()).toHaveLength(5);
    reed.dispose();
    expect(lfos.every((o) => o.stoppedAt !== null)).toBe(true);
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
  });

  it("holds shared pipes without re-attack and crossfades only the moving one", () => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 9);
    reed.setTarget(target([D3, A3, D4, E4, B4]), 0);
    const first = ctx.oscs();
    reed.setTarget({ ...target([D3, A3, D4, E4, G4 * 2]), transitionSec: 3 }, 10);
    const all = ctx.oscs();
    expect(all).toHaveLength(11);
    const moved = first.filter((o) => o.frequency.value === B4);
    expect(moved).toHaveLength(2);
    for (const o of moved) expect(o.stoppedAt).toBeCloseTo(13.05, 6);
    for (const o of first) if (!moved.includes(o)) expect(o.stoppedAt).toBeNull();
    for (const o of all.slice(9)) {
      expect(o.frequency.value).toBeCloseTo(G4 * 2, 9);
      expect(o.started).toBe(10);
    }
    const retiring = [...moved, ...moved.map(panOf), ampOf(moved[0])];
    moved[0].end();
    expect(retiring.every((n) => n.disconnects === 0)).toBe(true);
    moved[1].end();
    expect(ALL_DISCONNECTED(retiring)).toBe(true);
    reed.dispose();
  });

  it("releases to a silent valley when inactive: master 0.0001 → 0 over 3 s, every pipe stopped and freed", () => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 9);
    reed.setTarget(target([D3, A3, D4, E4]), 0);
    ctx.currentTime = 20;
    reed.setTarget(target([D3, A3, D4, E4], false), 20);
    const master = masterOf(ctx);
    expect(master.gain.at(20)).toBeCloseTo(REED_AIR_GAIN_SCALE, 6);
    expect(master.gain.at(22.9999)).toBeLessThan(0.0002);
    expect(master.gain.at(23)).toBe(0);
    expect(master.gain.at(60)).toBe(0);
    expect(master.gain.events.some((e) => e.kind === "exp" && e.value === 0.0001)).toBe(true);
    expect(reed.awake).toBe(false);
    expect(reed.pipes()).toHaveLength(0);
    for (const o of ctx.oscs()) expect(o.stoppedAt).toBeLessThanOrEqual(23.06);
    ctx.endAll();
    for (const o of ctx.oscs()) expect(o.disconnects).toBeGreaterThan(0);
    reed.setTarget(target([D4, A3]), 30);                                 // a later wake blooms again
    expect(reed.awake).toBe(true);
    expect(master.gain.at(30.05)).toBe(0);
    expect(master.gain.at(32.3)).toBeCloseTo(REED_AIR_GAIN_SCALE, 6);
    reed.dispose();
  });

  it("dips only the melody pocket by 2 dB (τ 0.45 s down, 1.8 s up)", () => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 9);
    const pocket = ofKind(ctx, FakeBiquad)[1];
    const master = masterOf(ctx);
    const duck = ofKind(ctx, FakeGain).find((g) => g.out.has(master)) as FakeGain;
    expect(duck).toBeDefined();
    expect(REED_MELODY_DUCK_DB).toBe(0);
    expect(REED_POCKET_DUCK_DB).toBe(-2);
    reed.setMelodyActive(true, 1);
    expect(reed.melodyActive).toBe(true);
    expect(pocket.gain.at(1.45)).toBeCloseTo(REED_POCKET_DUCK_DB * (1 - Math.exp(-1)), 3);
    expect(pocket.gain.at(10)).toBeCloseTo(REED_POCKET_DUCK_DB, 3);
    expect(duck.gain.at(1.45)).toBe(1);
    expect(duck.gain.at(10)).toBe(1);
    ctx.currentTime = 10;
    reed.setMelodyActive(false, 10);
    expect(pocket.gain.at(11.8)).toBeCloseTo(REED_POCKET_DUCK_DB * Math.exp(-1), 2);
    expect(duck.gain.at(11.8)).toBe(1);
    expect(pocket.gain.at(30)).toBeCloseTo(0, 3);
    expect(duck.gain.at(30)).toBeCloseTo(1, 3);
    reed.dispose();
  });

  it.each([
    { key: "D", semitones: 0 }, { key: "F", semitones: 3 }, { key: "C", semitones: -2 }, { key: "Eb", semitones: 1 },
  ])("adds Kentō to both sides of the highest colour above $key", ({ semitones }) => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 9);
    const root = D3 * 2 ** (semitones / 12);
    const chord = [0, 4, 14, 19, 24].map((n) => root * 2 ** (n / 12));
    reed.setTarget(target(chord), 0);
    reed.setKentoDetuneCents(5, 1);
    const detuned = ctx.oscs().filter((o) => o.detune.events.length);
    expect(detuned).toHaveLength(2);
    expect(detuned.map((o) => o.frequency.value)).toEqual([chord[2], chord[2]]);
    expect(reed.pipes().filter((p) => p.detuneCents !== 0)).toEqual([{ slot: 2, freqHz: chord[2], detuneCents: 5 }]);
    reed.setKentoDetuneCents(0, 30);
    detuned.forEach((o, i) => {
      const offset = (i ? 1 : -1) * REED_UNISON_CENTS;
      expect(o.detune.at(20)).toBeCloseTo(offset + 5, 6);
      expect(o.detune.at(60)).toBeCloseTo(offset, 6);
    });
    reed.dispose();
  });

  it("falls back to the top of a bare fifth and leaves a lone root alone", () => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination));
    reed.setKentoDetuneCents(5, 0);
    reed.setTarget(target([D3, A3]), 0);
    expect(reed.pipes().map((p) => p.detuneCents)).toEqual([0, 5]);
    reed.setTarget(target([D3]), 4);
    expect(reed.pipes().map((p) => p.detuneCents)).toEqual([0]);
    reed.dispose();
  });

  it("without cancelAndHoldAtTime, cuts a pipe's fade-in at its exact analytical value (not the value now)", () => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 9);
    const C5 = D4 * 16 / 9;
    reed.setTarget(target([D3, A3, D4, E4, B4]), 0);
    ctx.currentTime = 10;
    // two pipes move (E4 → G4, B4 → C5): staggered, each fading in over 3 s
    reed.setTarget({ ...target([D3, A3, D4, G4, C5]), transitionSec: 3 }, 10);
    const fresh = ctx.oscs().slice(9);
    expect(fresh).toHaveLength(4);
    expect(fresh[2].started).toBeGreaterThanOrEqual(10.18);
    expect(fresh[2].started).toBeLessThanOrEqual(10.38);
    ctx.currentTime = 11;
    // and move again before either fade-in has finished
    reed.setTarget({ ...target([D3, A3, D4, E4, B4]), transitionSec: 3 }, 11);
    for (const o of fresh) {
      const amp = ampOf(o), start = o.started as number;
      expect(amp.gain.events.some((e) => e.kind === "target")).toBe(false);
      // the retire time: where the fade to 0 begins
      const fadeTo0 = amp.gain.events.filter((e) => e.kind === "linear" && e.value === 0).map((e) => e.time);
      if (o.stoppedAt !== null && o.stoppedAt <= start) {
        // never begun: stopped before it starts, its envelope untouched
        expect(fadeTo0).toHaveLength(0);
        continue;
      }
      expect(fadeTo0).toHaveLength(1);
      const cut = fadeTo0[0] - 3;
      const w = reedPipeWeight(o.frequency.value) * Math.SQRT1_2;
      const expected = w * Math.min(1, Math.max(0, (cut - start) / 3));
      expect(amp.gain.at(cut)).toBeCloseTo(expected, 6);                // continuous at the cut
      expect(amp.gain.at(cut - 0.1)).toBeCloseTo(w * Math.max(0, (cut - 0.1 - start) / 3), 6);
      expect(amp.gain.at(cut + 1.5)).toBeCloseTo(expected / 2, 6);
    }
    reed.dispose();
  });

  it("stops a pipe retired before it started instead of letting it sound unfaded", () => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 9);
    const C5 = D4 * 16 / 9;
    reed.setTarget(target([D3, A3, D4, E4, B4]), 0);
    ctx.currentTime = 10;
    reed.setTarget({ ...target([D3, A3, D4, G4, C5]), transitionSec: 3 }, 10);
    const late = ctx.oscs().slice(9).find((o) => (o.started as number) > 10) as FakeOsc;
    expect(late).toBeDefined();
    expect(late.frequency.value).toBeCloseTo(C5, 9);                       // the second (staggered) mover
    reed.setTarget({ ...target([D3, A3, D4, G4, B4]), transitionSec: 3 }, 10);   // only C5 moves, at once: before it begins
    expect(late.stoppedAt).not.toBeNull();
    expect(late.stoppedAt as number).toBeLessThanOrEqual(late.started as number);
    const amp = ampOf(late);
    expect(amp.gain.events.filter((e) => e.kind === "linear" && e.value === 0)).toHaveLength(0);
    reed.dispose();
  });

  it("holdRamp falls back to the ramp's analytical value when cancelAndHoldAtTime is missing", () => {
    const p = new FakeParam(0), param = p as unknown as AudioParam;
    expect((p as unknown as { cancelAndHoldAtTime?: unknown }).cancelAndHoldAtTime).toBeUndefined();
    const r = { t0: 2, t1: 6, v0: 0, v1: 0.4 };
    p.setValueAtTime(0, 2); p.linearRampToValueAtTime(0.4, 6);
    holdRamp(param, r, 3);                                                  // a cut 1 s into a 4 s ramp, scheduled ahead
    expect(rampAt(r, 3)).toBeCloseTo(0.1, 12);
    expect(p.at(2.5)).toBeCloseTo(0.05, 9);
    expect(p.at(3)).toBeCloseTo(0.1, 9);
    expect(p.at(5)).toBeCloseTo(0.1, 9);
    const held: number[] = [];
    const withHold = { cancelAndHoldAtTime: (t: number) => { held.push(t); return withHold; } } as unknown as AudioParam;
    holdRamp(withHold, r, 4);
    expect(held).toEqual([4]);
  });

  it("can pause mid-bloom, stop both LFOs and restart just one pair on resume", () => {
    const ctx = new StereoContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination));
    reed.setTarget(target([D3, A3]), 0);
    ctx.currentTime = 0.73;
    const before = masterOf(ctx).gain.value;
    reed.pause();
    expect(masterOf(ctx).gain.value).toBeCloseTo(before, 8);
    expect(ctx.oscs().every((o) => o.stoppedAt !== null)).toBe(true);
    ctx.endAll();
    expect(ALL_DISCONNECTED(ctx.oscs())).toBe(true);
    ctx.currentTime = 2;
    reed.resume();
    reed.update(2, 4);
    expect(ctx.oscs().filter((o) => !o.wave && o.stoppedAt === null)).toHaveLength(2);
    reed.dispose();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
  });

  it("pause() silences and frees the pipes, resume() blooms back, dispose() disconnects everything", () => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 9);
    reed.setTarget(target([D3, A3, D4]), 0);
    ctx.currentTime = 5;
    reed.pause();
    expect(reed.awake).toBe(false);
    for (const o of ctx.oscs()) expect(o.stoppedAt).toBeLessThanOrEqual(5.26);
    reed.setTarget(target([D3, A3, D4, E4]), 6);                           // remembered, not played while paused
    expect(ctx.oscs()).toHaveLength(5);
    ctx.currentTime = 8;
    reed.resume();
    expect(reed.awake).toBe(true);
    expect(ctx.oscs()).toHaveLength(12);
    reed.dispose();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
  });

  it("starts shō breath at t0, stops retiring breath on rapid re-wake and during pause mid-release", () => {
    const ctx = new FakeContext(), reed = createReedAir(asAc(ctx), asNode(ctx.destination), 3);
    reed.setTarget(target([D3, A3]), 1);
    const [b1] = ofKind(ctx, FakeBufferSource);
    expect(b1.started).toBeCloseTo(1 + REED_WAKE_DELAY_SEC, 9);
    ctx.currentTime = 3;
    reed.setTarget({ ...target([]), active: false }, 3);
    expect(b1.stoppedAt).toBeCloseTo(3 + REED_RELEASE_SEC + 0.05, 9);
    // Re-waking before the 3 s release finishes stops b1 right at t0 so b1 and b2 never stack.
    ctx.currentTime = 3.5;
    reed.setTarget(target([D3, A3]), 3.5);
    const [, b2] = ofKind(ctx, FakeBufferSource);
    expect(b1.stoppedAt).toBeCloseTo(3.5 + REED_WAKE_DELAY_SEC, 9);
    expect(b2.started).toBeCloseTo(3.5 + REED_WAKE_DELAY_SEC, 9);
    // Pausing mid-release (when awake is already false) still cuts the retiring breath at now + 0.25.
    ctx.currentTime = 5;
    reed.setTarget({ ...target([]), active: false }, 5);
    ctx.currentTime = 5.2;
    reed.pause();
    expect(b2.stoppedAt).toBeCloseTo(5.45, 9);
    reed.dispose();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------
// baren
// ---------------------------------------------------------------------------------------------------------

describe("baren — the printer's rubbing pad", () => {
  it("one 500 ms circular stroke: pink → BP 1.2–2.0 kHz (Q 1.1), 2.5 Hz swell, sealed, disconnected on end", () => {
    const ctx = new FakeContext();
    const v = triggerBaren(asAc(ctx), asNode(ctx.destination), 3);
    expect(v).not.toBeNull();
    const [src] = ofKind(ctx, FakeBufferSource);
    expect(src.loop).toBe(false);
    expect(src.started).toBe(3);
    expect(src.stoppedAt).toBeCloseTo(3 + BAREN_SEC, 2);
    const [bp, lp] = ofKind(ctx, FakeBiquad);
    expect([lp.type, lp.frequency.value]).toEqual(["lowpass", 1300]);
    expect(bp.type).toBe("bandpass");
    expect(bp.Q.value).toBe(1.1);
    const centre = (bp.frequency.events[0] as { curve: Float32Array }).curve;
    expect(Math.min(...centre)).toBeGreaterThanOrEqual(1200);
    expect(Math.max(...centre)).toBeLessThanOrEqual(2000 + 1e-3);
    const env = barenEnvelope();
    expect(env[0]).toBe(0);
    expect(env[env.length - 1]).toBe(0);
    expect(Math.max(...env)).toBeLessThanOrEqual(1);
    const nodes = created(ctx, 0);
    src.end();
    expect(ALL_DISCONNECTED(nodes)).toBe(true);
    expect(triggerBaren(asAc(ctx), asNode(ctx.destination), 1, { gain: 0 })).toBeNull();
  });

  it("shares one compact 38 KB pink buffer, finite, centred and seamlessly loopable", () => {
    const pcm = bakeSharedPink();
    expect(pcm.length * 4).toBe(38400);
    let mean = 0;
    for (const v of pcm) { expect(Number.isFinite(v)).toBe(true); mean += v; }
    expect(Math.abs(mean / pcm.length)).toBeLessThan(1e-2);
    // No 0-sealed dropout across the wrap boundary: seam-window RMS stays comparable to the body.
    const win = 64;
    let seamSs = 0, bodySs = 0;
    for (let i = 0; i < win; i++) {
      const s = pcm[(pcm.length - win / 2 + i) % pcm.length]!;
      const b = pcm[Math.floor(pcm.length / 2) + i]!;
      seamSs += s * s; bodySs += b * b;
    }
    expect(Math.sqrt(seamSs / win)).toBeGreaterThan(0.1);
    expect(Math.abs(Math.sqrt(seamSs / win) - Math.sqrt(bodySs / win))).toBeLessThan(0.15);
    const ctx = new FakeContext();
    triggerBaren(asAc(ctx), asNode(ctx.destination), 0);
    triggerBambooFlute(asAc(ctx), 0, 440.49, 0.3, 0.5, { destination: asNode(ctx.destination) });
    // A zero-duration injected noise buffer must not pass NaN as the start offset.
    const empty = { length: 0, sampleRate: SHARED_PINK_RATE, numberOfChannels: 1, duration: 0 } as unknown as AudioBuffer;
    expect(triggerBambooFlute(asAc(ctx), 1, 440.49, 0.3, 0.5, { destination: asNode(ctx.destination), noiseBuffer: empty })).not.toBeNull();
    triggerFeltTine(asAc(ctx), 0, 440.49, 0.3, 0.5, { destination: asNode(ctx.destination) });
    const [a, b, injected, hammer] = ofKind(ctx, FakeBufferSource);
    expect(a.buffer).toBe(b.buffer);
    expect(a.buffer).toBe(hammer.buffer);
    expect(injected.offset).toBe(0);
  });
});
