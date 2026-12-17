import { describe, expect, it } from "vitest";
import { place } from "../engine/spatial";
import { D4_HZ, ONE_THIRD_HZ as CLOCK_ONE_THIRD_HZ } from "../music/music-clock";
import { SHARED_PINK_RATE, SHARED_PINK_SEC } from "./baren";
import { pitchClassFromD } from "./reed-air";
import { SILK_D3_HZ, silkBankBytes, velocityGain } from "./silk-pluck";
import {
  BONSHO_GAIN_SCALE, BONSHO_HZ, BONSHO_RATE, BONSHO_SEC, ONE_THIRD_BLOOM_HZ, ONE_THIRD_GAIN_SCALE, ONE_THIRD_HZ, RIN_MAX_SEC, RIN_RATE, RIN_ROOTS,
  STRUCK_BRONZE_GAIN_SCALE, STRUCK_BRONZE_PCM_BUDGET, bonshoSynth, createStruckBronzeBank, rinSamples, rinSynth, struckBronzeBankBytes,
  triggerOneThird,
} from "./struck-bronze";
import { WARM_BASS_GAIN_SCALE, WARM_BASS_HARMONICS, WARM_BASS_HPF_HZ, triggerWarmBass, warmBassHarmonics } from "./warm-bass";
import {
  WATER_CAVITY_SEC, WATER_GRAINS, WATER_GRAIN_LEVEL, WATER_HARP_GAIN_SCALE, WATER_HARP_PCM_BUDGET, WATER_HARP_RATE, WATER_HARP_ROOTS,
  createWaterHarpBank, waterCavitySamples, waterCavitySynth, waterGrainSynth, waterHarpBankBytes, waterHarpLpHz,
} from "./water-harp";
import {
  WOOD_MARIMBA_GAIN_SCALE, WOOD_MARIMBA_PCM_BUDGET, WOOD_MARIMBA_RATE, WOOD_MARIMBA_ROOTS, bakeNow, createWoodMarimbaBank, nearestRoot,
  woodMarimbaBankBytes, woodMarimbaLpHz, woodMarimbaSamples, woodMarimbaSynth, woodMarimbaT60,
} from "./wood-marimba";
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
  connect<T>(dest: T): T { this.out.add(dest); return dest; }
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
  constructor(readonly sampleRate = 48000) { clock = () => this.currentTime; }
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
const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
const is3Limit = (f: number) => {
  for (let a = -3; a <= 4; a++) for (let b = -4; b <= 5; b++) if (Math.abs(f - SILK_D3_HZ * 3 ** a * 2 ** b) < 1e-9) return [0, 5, 7, 2, 9].includes(pitchClassFromD(f));
  return false;
};
const dest = (ctx: FakeContext) => asNode(ctx.destination);

// ---------------------------------------------------------------------------------------------------------
// the bakes: budgets, rates, seals, spectra
// ---------------------------------------------------------------------------------------------------------

const BAKES = [
  ...WOOD_MARIMBA_ROOTS.map((f) => ({ name: `marimba ${f.toFixed(2)}`, sr: WOOD_MARIMBA_RATE, root: f, pcm: bakeNow(woodMarimbaSynth(f)) })),
  ...Array.from({ length: WATER_GRAINS }, (_x, i) => ({ name: `grain ${i}`, sr: WATER_HARP_RATE, root: 0, pcm: bakeNow(waterGrainSynth(i, 7)) })),
  ...WATER_HARP_ROOTS.map((f, i) => ({ name: `cavity ${f.toFixed(2)}`, sr: WATER_HARP_RATE, root: f, pcm: bakeNow(waterCavitySynth(i)) })),
  ...RIN_ROOTS.map((f, i) => ({ name: `rin ${f.toFixed(2)}`, sr: RIN_RATE, root: f, pcm: bakeNow(rinSynth(i)) })),
  { name: "bonsho", sr: BONSHO_RATE, root: 0, pcm: bakeNow(bonshoSynth(7)) },
];

describe("Phase 2B-A bakes", () => {
  it("fits all the banks and one shared pink buffer inside the music reserve", () => {
    expect(woodMarimbaBankBytes()).toBeLessThanOrEqual(WOOD_MARIMBA_PCM_BUDGET);
    expect(waterHarpBankBytes()).toBeLessThanOrEqual(165_000);
    expect(waterHarpBankBytes()).toBeLessThanOrEqual(WATER_HARP_PCM_BUDGET);
    expect(struckBronzeBankBytes()).toBeLessThanOrEqual(140_000);
    expect(struckBronzeBankBytes()).toBeLessThanOrEqual(STRUCK_BRONZE_PCM_BUDGET);
    expect(struckBronzeBankBytes()).toBe(98_000 + 35_200);
    const total = woodMarimbaBankBytes() + waterHarpBankBytes() + struckBronzeBankBytes();   // warm bass: 0 B
    expect(total).toBeLessThanOrEqual(450_000);
    const pinkBytes = Math.round(SHARED_PINK_RATE * SHARED_PINK_SEC) * Float32Array.BYTES_PER_ELEMENT;
    expect(total + silkBankBytes() + pinkBytes).toBeLessThanOrEqual(2_202_000);
    expect(BAKES.reduce((s, b) => s + b.pcm.length * 4, 0)).toBe(total);
    expect(WOOD_MARIMBA_ROOTS.map((f) => woodMarimbaSamples(f) / WOOD_MARIMBA_RATE)).toEqual([0.72, 0.85 * woodMarimbaT60(WOOD_MARIMBA_ROOTS[1]), 0.85 * woodMarimbaT60(WOOD_MARIMBA_ROOTS[2]), 0.85 * woodMarimbaT60(WOOD_MARIMBA_ROOTS[3])].map((s) => Math.ceil(s * WOOD_MARIMBA_RATE) / WOOD_MARIMBA_RATE));
    expect(WATER_CAVITY_SEC.map((_s, i) => waterCavitySamples(i))).toEqual([13120, 10880, 8960]);
  });

  it("bakes only exact 3-limit roots (no F / F♯), D2 bonshō included", () => {
    for (const f of [...WOOD_MARIMBA_ROOTS, ...WATER_HARP_ROOTS, ...RIN_ROOTS, BONSHO_HZ]) expect(is3Limit(f)).toBe(true);
    expect(WOOD_MARIMBA_ROOTS.map((f) => +f.toFixed(2))).toEqual([293.66, 440.49, 587.32, 880.98]);
    expect(WATER_HARP_ROOTS.map((f) => +f.toFixed(2))).toEqual([587.32, 880.98, 1174.64]);
    expect(RIN_ROOTS.map((f) => +f.toFixed(2))).toEqual([440.49, 587.32]);
    expect(BONSHO_HZ).toBeCloseTo(73.415, 6);
    expect(pitchClassFromD(ONE_THIRD_HZ)).toBe(4);                        // F♯: reserved for Phase 3 alone
  });

  it.each(BAKES.map((b) => [b.name, b] as const))("%s: 8–48 kHz, finite, zero mean, exact-zero ends, peak ≤ 0.85", (_n, b) => {
    expect(b.sr).toBeGreaterThanOrEqual(8000);
    expect(b.sr).toBeLessThanOrEqual(48000);
    let mean = 0, peak = 0;
    for (const v of b.pcm) { expect(Number.isFinite(v)).toBe(true); mean += v; peak = Math.max(peak, Math.abs(v)); }
    expect(Math.abs(mean / b.pcm.length)).toBeLessThan(1e-4);
    expect(peak).toBeGreaterThan(0.5);
    expect(peak).toBeLessThanOrEqual(0.85);
    expect(b.pcm[0]).toBe(0);
    expect(b.pcm[b.pcm.length - 1]).toBe(0);
  });

  it("keeps 3–5 kHz ≥ 18 dB under 200–1200 Hz on every pitched bake and the bonshō strike", () => {
    let checked = 0;
    for (const b of BAKES) {
      const p = spectrum(b.pcm), warm = band(p, b.sr, 200, 1200);
      if (b.name.startsWith("grain")) continue;  // the drops are tested together with their cavity below
      expect(10 * Math.log10(band(p, b.sr, 3000, 5000) / warm), b.name).toBeLessThanOrEqual(-18);
      checked++;
    }
    expect(checked).toBe(WOOD_MARIMBA_ROOTS.length + WATER_HARP_ROOTS.length + RIN_ROOTS.length + 1);
  });

  it("keeps the struck bronze and the water harp's drops soft at 3–5 kHz (numeric harshness)", () => {
    const harsh = (pcm: Float32Array, sr: number) => { const p = spectrum(pcm); return 10 * Math.log10(band(p, sr, 3000, 5000) / band(p, sr, 0, sr)); };
    // the felt-struck rin: its 8.77 mode is the only partial near 3–5 kHz, and felt and the 3.4 kHz LP tame it
    for (let i = 0; i < RIN_ROOTS.length; i++) expect(harsh(bakeNow(rinSynth(i)), RIN_RATE), `rin ${i}`).toBeLessThanOrEqual(-45);
    // the bonshō strike: baked under its 1.4 kHz LP
    expect(harsh(bakeNow(bonshoSynth(7)), BONSHO_RATE)).toBeLessThanOrEqual(-60);
    // the water harp as it drops: one grain (× WATER_GRAIN_LEVEL) then the cavity, before the voice's own LP
    for (let c = 0; c < WATER_HARP_ROOTS.length; c++) {
      const cav = bakeNow(waterCavitySynth(c));
      expect(harsh(cav, WATER_HARP_RATE), `cavity ${c}`).toBeLessThanOrEqual(-20);
      for (let g = 0; g < WATER_GRAINS; g++) {
        const grain = bakeNow(waterGrainSynth(g, 7)), drop = new Float32Array(cav.length + 192);
        for (let i = 0; i < grain.length; i++) drop[i] += WATER_GRAIN_LEVEL * grain[i];
        for (let i = 0; i < cav.length; i++) drop[i + 128] += cav[i];                 // 8 ms later
        const p = spectrum(drop), high = band(p, WATER_HARP_RATE, 3000, 5000);
        expect(10 * Math.log10(high / band(p, WATER_HARP_RATE, 0, WATER_HARP_RATE)), `grain ${g} + cavity ${c}`).toBeLessThanOrEqual(-20);
        expect(10 * Math.log10(high / band(p, WATER_HARP_RATE, 200, 1200)), `grain ${g} + cavity ${c}`).toBeLessThanOrEqual(-18);
      }
    }
  });

  it.each([44100, 96000])("bakes and plays the same at a %i Hz context: rates, lengths, bytes, filters under Nyquist", (sr) => {
    const ctx = new FakeContext(sr);
    const marimba = createWoodMarimbaBank(asAc(ctx)), water = createWaterHarpBank(asAc(ctx), 7), bronze = createStruckBronzeBank(asAc(ctx), 7);
    for (const b of [marimba, water, bronze]) b.bakeAllSync();
    expect(marimba.bytes + water.bytes + bronze.bytes).toBe(woodMarimbaBankBytes() + waterHarpBankBytes() + struckBronzeBankBytes());
    const bufs = ofKind(ctx, FakeBufferSource).length;
    expect(bufs).toBe(0);
    const from = ctx.nodes.length;
    const voices = [
      marimba.trigger(1, WOOD_MARIMBA_ROOTS[2], 0.5, 0.7, { destination: dest(ctx) }),
      water.trigger(1, WATER_HARP_ROOTS[2], 0.9, 0.7, { destination: dest(ctx) }),
      bronze.trigger(1, RIN_ROOTS[1], 1, 0.7, { destination: dest(ctx), kind: "rin" }),
      bronze.trigger(1, BONSHO_HZ, 22, 0.7, { destination: dest(ctx), kind: "bonsho" }),
    ];
    for (const v of voices) expect(v).not.toBeNull();
    const sources = ofKind(ctx, FakeBufferSource, from);
    expect(sources.map((s) => s.buffer?.sampleRate)).toEqual([WOOD_MARIMBA_RATE, WATER_HARP_RATE, WATER_HARP_RATE, RIN_RATE, BONSHO_RATE]);
    for (const s of sources) {
      expect(s.buffer!.length).toBeGreaterThan(0);
      let peak = 0;
      for (const x of s.buffer!.getChannelData(0)) { expect(Number.isFinite(x)).toBe(true); peak = Math.max(peak, Math.abs(x)); }
      expect(peak).toBeGreaterThan(0.1);
    }
    for (const f of ofKind(ctx, FakeBiquad, from)) {
      expect(f.frequency.value).toBeGreaterThan(0);
      expect(f.frequency.value).toBeLessThanOrEqual(sr * 0.45);
    }
    expect(waterHarpLpHz(WATER_HARP_ROOTS[2], sr)).toBe(3000);
  });

  it("rings in tune (marimba and cavity fundamentals within 5¢)", () => {
    for (const b of BAKES.filter((x) => x.root > 0 && x.sr === 16000)) {
      expect(Math.abs(cents(pitch(b.pcm, b.sr, 0.05, 0.3, b.root), b.root)), b.name).toBeLessThanOrEqual(5);
    }
  });

  it("is deterministic per seed (grains, bonshō contact)", () => {
    expect(bakeNow(waterGrainSynth(2, 7))).toEqual(bakeNow(waterGrainSynth(2, 7)));
    expect(bakeNow(waterGrainSynth(2, 7))).not.toEqual(bakeNow(waterGrainSynth(2, 8)));
    expect(bakeNow(bonshoSynth(3))).not.toEqual(bakeNow(bonshoSynth(4)));
  });
});

// ---------------------------------------------------------------------------------------------------------
// banks: slicing, bytes, stand-ins, cleanup
// ---------------------------------------------------------------------------------------------------------

const BANKS = [
  { name: "wood marimba", make: (c: FakeContext) => createWoodMarimbaBank(asAc(c)), bytes: woodMarimbaBankBytes, f: 440.49 * 9 / 8 },
  { name: "water harp", make: (c: FakeContext) => createWaterHarpBank(asAc(c), 5), bytes: waterHarpBankBytes, f: 880.98 },
  { name: "struck bronze", make: (c: FakeContext) => createStruckBronzeBank(asAc(c), 5), bytes: struckBronzeBankBytes, f: 587.32 },
];

describe("Phase 2B-A banks", () => {
  it.each(BANKS.map((b) => [b.name, b] as const))("%s: sliced work(), exact bytes, dispose()", (_n, b) => {
    const ctx = new FakeContext(), bank = b.make(ctx);
    expect(bank.bytes).toBe(0);
    expect(bank.ready).toBe(false);
    let steps = 0;
    while (!bank.work(0)) steps++;
    expect(steps).toBeGreaterThan(2);
    expect(bank.ready).toBe(true);
    expect(bank.bytes).toBe(b.bytes());
    expect(bank.work(5)).toBe(true);
    bank.dispose();
    expect(bank.bytes).toBe(0);
    expect(bank.ready).toBe(false);
    expect(bank.trigger(0, b.f, 1, 1, { destination: dest(ctx) })).toBeNull();
  });

  it.each(BANKS.map((b) => [b.name, b] as const))("%s: live stand-in before baking; disconnects on end; stop() retracts", (_n, b) => {
    const ctx = new FakeContext(), bank = b.make(ctx), from = ctx.nodes.length;
    const v = bank.trigger(0.5, b.f, 0.4, 0.8, { destination: dest(ctx) });
    expect(v).not.toBeNull();
    expect(ofKind(ctx, FakeBufferSource, from)).toHaveLength(0);
    const [osc] = ofKind(ctx, FakeOsc, from);
    expect(osc.frequency.value).toBe(b.f);
    const nodes = created(ctx, from);
    expect(v?.nodes).toHaveLength(nodes.length);
    expect(nodes.length).toBeLessThanOrEqual(6);
    expect(bank.trigger(0, b.f, 1, 0, { destination: dest(ctx) })).toBeNull();     // silent
    ctx.currentTime = 0.6;
    v?.stop(0.6);
    expect(v?.stopAt).toBeCloseTo(0.635, 6);
    expect(osc.stoppedAt).toBeCloseTo(0.635, 6);
    expect(outOf(v).at(0.64)).toBe(0);
    expect(ALL_DISCONNECTED(nodes)).toBe(false);
    ctx.endAll();
    expect(ALL_DISCONNECTED(nodes)).toBe(true);
  });

  it("the live stand-in rings exactly as long as the baked root will", () => {
    for (const b of BANKS) {
      const live = new FakeContext(), baked = new FakeContext(), x = b.make(baked);
      x.bakeAllSync();
      const va = b.make(live).trigger(0, b.f, 1, 0.7, { destination: dest(live) });
      const vb = x.trigger(0, b.f, 1, 0.7, { destination: dest(baked) });
      if (b.name !== "water harp") expect(va?.stopAt).toBeCloseTo(vb!.stopAt, 6);           // the harp's drip delay is seeded per note
      else expect(Math.abs(va!.stopAt - vb!.stopAt)).toBeLessThan(0.0081);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// voices
// ---------------------------------------------------------------------------------------------------------

describe("wood marimba", () => {
  it("resamples the nearest root under the velocity law, the per-voice LP and pan −0.12", () => {
    const ctx = new FakeContext(), bank = createWoodMarimbaBank(asAc(ctx));
    bank.bakeAllSync();
    const from = ctx.nodes.length, f = SILK_D3_HZ * 2 * 9 / 8, vel = 0.6;   // E4
    const v = bank.trigger(1, f, 0.3, vel, { destination: dest(ctx) });
    const [src] = ofKind(ctx, FakeBufferSource, from);
    const root = WOOD_MARIMBA_ROOTS[nearestRoot(WOOD_MARIMBA_ROOTS, f)];
    expect(root).toBeCloseTo(293.66, 2);
    expect(src.playbackRate.value).toBeCloseTo(f / root, 12);
    expect(src.buffer?.sampleRate).toBe(WOOD_MARIMBA_RATE);
    const [lp] = ofKind(ctx, FakeBiquad, from);
    expect(lp.frequency.value).toBeCloseTo(Math.min(1400 * 6 ** vel, 10 * f, 3200), 6);
    expect(lp.frequency.value).toBe(woodMarimbaLpHz(f, vel, 48000));
    expect(lp.Q.value).toBeCloseTo(-3.0103, 3);
    const [pn] = ofKind(ctx, FakePanner, from);
    expect(pn.pan.value).toBeCloseTo(-0.12, 6);
    expect(outOf(v).at(1.01)).toBeCloseTo(velocityGain(vel) * WOOD_MARIMBA_GAIN_SCALE, 9);
    expect(v?.stopAt).toBeCloseTo(1 + woodMarimbaSamples(root) / WOOD_MARIMBA_RATE / (f / root) + 0.005, 9);
    expect(created(ctx, from).length).toBeLessThanOrEqual(6);
    src.end();
    expect(ALL_DISCONNECTED(created(ctx, from))).toBe(true);
  });
});

describe("water harp", () => {
  it("drops one grain (× 0.35) then, 4–12 ms later, the resampled cavity, through one LP and pan +0.3", () => {
    const ctx = new FakeContext(), bank = createWaterHarpBank(asAc(ctx), 9);
    bank.bakeAllSync();
    const delays: number[] = [];
    for (let k = 0; k < 12; k++) {
      const from = ctx.nodes.length, f = WATER_HARP_ROOTS[1] * (k % 2 ? 9 / 8 : 1), vel = 0.7;
      const v = bank.trigger(2, f, 1, vel, { destination: dest(ctx) });
      const [cav, grain] = ofKind(ctx, FakeBufferSource, from);
      expect(v?.source).toBe(cav);
      expect(cav.buffer?.length).toBe(waterCavitySamples(1));
      expect(cav.playbackRate.value).toBeCloseTo(f / WATER_HARP_ROOTS[1], 12);
      expect(grain.buffer?.length).toBe(Math.round(0.07 * WATER_HARP_RATE));
      expect(grain.started).toBe(2);
      delays.push(cav.started! - 2);
      const gg = ofKind(ctx, FakeGain, from).find((g) => g.gain.value === WATER_GRAIN_LEVEL);
      expect(gg).toBeDefined();
      const [lp] = ofKind(ctx, FakeBiquad, from);
      expect(lp.frequency.value).toBe(waterHarpLpHz(f, 48000));
      expect(lp.frequency.value).toBe(Math.min(3000, 6 * f));
      expect(ofKind(ctx, FakePanner, from)[0].pan.value).toBeCloseTo(0.3, 6);
      expect(outOf(v).at(2.02)).toBeCloseTo(velocityGain(vel) * WATER_HARP_GAIN_SCALE, 9);
      expect(created(ctx, from).length).toBeLessThanOrEqual(6);
      const nodes = created(ctx, from);
      cav.end();
      expect(ALL_DISCONNECTED(nodes)).toBe(false);                         // the grain is still a live source
      grain.end();
      expect(ALL_DISCONNECTED(nodes)).toBe(true);
    }
    for (const d of delays) { expect(d).toBeGreaterThanOrEqual(0.004 - 1e-9); expect(d).toBeLessThanOrEqual(0.012 + 1e-9); }
    expect(new Set(delays.map((d) => d.toFixed(6))).size).toBeGreaterThan(3);
  });
});

describe("struck bronze", () => {
  it("rin: resampled, struck only, hard-faded by 2.5 s even when slowed far down", () => {
    const ctx = new FakeContext(), bank = createStruckBronzeBank(asAc(ctx), 1);
    bank.bakeAllSync();
    let from = ctx.nodes.length;
    const v = bank.trigger(1, 440.49, 0.2, 0.8, { destination: dest(ctx) });
    const [src] = ofKind(ctx, FakeBufferSource, from);
    expect(src.playbackRate.value).toBeCloseTo(1, 12);
    expect(src.buffer?.sampleRate).toBe(RIN_RATE);
    expect(v!.stopAt - 1).toBeCloseTo(rinSamples(0) / RIN_RATE + 0.005, 9);
    expect(outOf(v).at(1.01)).toBeCloseTo(velocityGain(0.8) * STRUCK_BRONZE_GAIN_SCALE, 9);
    from = ctx.nodes.length;
    const low = bank.trigger(0, 150, 10, 1, { destination: dest(ctx), kind: "rin" });    // rate 0.34: 3.9 s natural
    expect(low!.stopAt).toBeLessThanOrEqual(RIN_MAX_SEC + 0.005 + 1e-9);
    expect(outOf(low).at(RIN_MAX_SEC)).toBe(0);
    expect(ofKind(ctx, FakeOsc, from)).toHaveLength(0);                     // no bowing, no sustaining source
    from = ctx.nodes.length;
    const fl = bank.trigger(0, 293.66, 1, 1, { destination: dest(ctx), flageolet: true });
    const [fs] = ofKind(ctx, FakeBufferSource, from);
    expect(fs.playbackRate.value).toBeCloseTo((2 * 293.66) / RIN_ROOTS[1], 9);
    expect(ofKind(ctx, FakeBiquad, from).map((b) => b.type)).toEqual(["lowpass", "highpass"]);
    expect(outOf(fl).at(0.01)).toBeCloseTo(0.35 * STRUCK_BRONZE_GAIN_SCALE, 9);
    expect(fl!.stopAt).toBeLessThanOrEqual(RIN_MAX_SEC / 2 + 0.005 + 1e-9);
  });

  it("bonshō: baked strike + a live hum pair (f0, f0 + 0.75 Hz) starting AT the strike, T60 capped at 32 s", () => {
    for (const baked of [true, false]) {
      const ctx = new FakeContext(), bank = createStruckBronzeBank(asAc(ctx), 1);
      if (baked) bank.bakeAllSync();
      const from = ctx.nodes.length, vel = 0.9;
      const v = bank.trigger(3, BONSHO_HZ, 1, vel, { destination: dest(ctx), kind: "bonsho" });
      const oscs = ofKind(ctx, FakeOsc, from);
      expect(oscs.map((o) => o.frequency.value)).toEqual([BONSHO_HZ, BONSHO_HZ + 0.75]);
      for (const o of oscs) expect(o.started).toBe(3);
      const bufs = ofKind(ctx, FakeBufferSource, from);
      expect(bufs).toHaveLength(baked ? 1 : 0);
      if (baked) { expect(bufs[0].started).toBe(3); expect(bufs[0].buffer?.duration).toBeCloseTo(BONSHO_SEC, 9); }
      const hum = ofKind(ctx, FakeGain, from).find((g) => oscs[0].out.has(g)) as FakeGain;
      expect(hum.gain.at(3)).toBe(0);
      const tgt = hum.gain.events.find((e) => e.kind === "target") as { time: number; tau: number };
      expect(tgt.time).toBeCloseTo(3.02, 9);
      expect(tgt.tau).toBeCloseTo(22 / 6.908, 9);
      expect(hum.gain.at(3.018)).toBeGreaterThan(0.4);
      const [lp] = ofKind(ctx, FakeBiquad, from);
      expect(lp.frequency.value).toBe(1400);
      expect(v!.stopAt).toBeCloseTo(3 + 22 + 0.005, 9);
      expect(outOf(v).at(3.01)).toBeCloseTo(velocityGain(vel) * BONSHO_GAIN_SCALE, 9);
      expect(outOf(v).at(3 + 22 - 0.15)).toBeCloseTo(velocityGain(vel) * BONSHO_GAIN_SCALE, 9);
      expect(outOf(v).at(3 + 22)).toBe(0);
      expect(created(ctx, from).length).toBeLessThanOrEqual(7);
      const nodes = created(ctx, from);
      ctx.endAll();
      expect(ALL_DISCONNECTED(nodes)).toBe(true);
    }
    const ctx = new FakeContext(), bank = createStruckBronzeBank(asAc(ctx), 1);
    const long = bank.trigger(0, 110, 1, 1, { destination: dest(ctx), tailSec: 90 });   // < 120 Hz: a bonshō
    expect(long!.stopAt).toBeCloseTo(32.005, 9);
    expect(ofKind(ctx, FakeOsc)[1].frequency.value - ofKind(ctx, FakeOsc)[0].frequency.value).toBeCloseTo(0.75, 9);
    let from = ctx.nodes.length;
    bank.trigger(0, BONSHO_HZ * 4, 1, 1, { destination: dest(ctx), kind: "bonsho" });     // folded to D2
    expect(ofKind(ctx, FakeOsc, from)[0].frequency.value).toBeCloseTo(BONSHO_HZ, 9);
    // an explicit rin never becomes the Wreck Cove bonshō, however low it is asked to ring
    from = ctx.nodes.length;
    const rin = bank.trigger(0, 100, 1, 1, { destination: dest(ctx), kind: "rin" });
    expect(rin).not.toBeNull();
    expect(ofKind(ctx, FakeOsc, from).map((o) => o.frequency.value)).toEqual([100]);   // the rin's lone stand-in, no hum pair
    expect(rin!.stopAt).toBeLessThanOrEqual(RIN_MAX_SEC + 0.005 + 1e-9);
  });

  it("bonshō: placed in the scene through its own panner (out → panner → destination), released with the voice", () => {
    const ctx = new FakeContext(), bank = createStruckBronzeBank(asAc(ctx), 1);
    bank.bakeAllSync();
    const from = ctx.nodes.length;
    const v = bank.trigger(0, BONSHO_HZ, 22, 0.8, { destination: dest(ctx), kind: "bonsho", pan: -0.5 });
    const [pn] = ofKind(ctx, FakePanner, from);
    expect(pn).toBeDefined();
    expect(pn.pan.value).toBe(place({ pan: -0.5, distanceNorm: 0, f0Hz: BONSHO_HZ }).pan);     // the bass-pan law holds
    expect((v!.gain as unknown as FakeGain).out.has(pn)).toBe(true);
    expect(pn.out.has(ctx.destination)).toBe(true);
    expect(v!.nodes).toContain(pn as unknown as AudioNode);
    ctx.endAll();
    expect(pn.disconnects).toBeGreaterThan(0);
  });

  it("One Third: rising glass-bronze bloom (5 ascending pairs + −22 dB octave), 0 B PCM, cleaned up", () => {
    const ctx = new FakeContext(), v = triggerOneThird(asAc(ctx), 4, dest(ctx));
    const oscs = ctx.oscs();
    expect(ONE_THIRD_HZ).toBe(CLOCK_ONE_THIRD_HZ);
    expect(ONE_THIRD_HZ).toBe(5 * D4_HZ);
    expect(ONE_THIRD_HZ).toBeCloseTo(1468.3, 9);
    const expected = ONE_THIRD_BLOOM_HZ.flatMap((f, i) => [f, expect.closeTo(f + 0.6 + 0.05 * i, 9), expect.closeTo(2 * f, 9)]);
    expect(oscs.map((o) => o.frequency.value)).toEqual(expected);
    expect(ofKind(ctx, FakeBufferSource)).toHaveLength(0);
    const over = ofKind(ctx, FakeGain).find((g) => oscs[2].out.has(g)) as FakeGain;
    expect(20 * Math.log10(over.gain.value)).toBeCloseTo(-22, 6);
    expect(v!.stopAt).toBeCloseTo(4 + 7.6 + 0.005, 9);
    expect(outOf(v).at(4.01)).toBeCloseTo(ONE_THIRD_GAIN_SCALE, 9);
    ctx.endAll();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
    expect(triggerOneThird(asAc(ctx), 0, dest(ctx), { gain: 0 })).toBeNull();
  });
});

describe("warm bass", () => {
  it("is live (0 B PCM), centre-panned, HPF 42 Hz, with a falling pluck LP and a 5 s cap", () => {
    const ctx = new FakeContext(), f = SILK_D3_HZ / 2 * 9 / 8 * 2, vel = 0.7;   // E3
    const v = triggerWarmBass(asAc(ctx), 1, f, 0.5, vel, { destination: dest(ctx) });
    expect(ofKind(ctx, FakeBufferSource)).toHaveLength(0);
    const [osc] = ctx.oscs();
    expect(osc.frequency.value).toBe(f);
    expect(Array.from(ctx.waves[0].im.slice(1))).toEqual(Array.from(Float32Array.from(WARM_BASS_HARMONICS)));
    expect(WARM_BASS_HARMONICS.slice(0, 6)).toEqual([1, 0.45, 0.16, 0.06, 0.025, 0]);
    expect(WARM_BASS_GAIN_SCALE).toBe(0.095);
    expect(WARM_BASS_HPF_HZ).toBe(42);
    const [hp, lp] = ofKind(ctx, FakeBiquad);
    expect([hp.type, hp.frequency.value]).toEqual(["highpass", WARM_BASS_HPF_HZ]);
    expect(lp.frequency.at(1)).toBeCloseTo(Math.min(6 * f, 1400), 6);
    expect(lp.frequency.at(1 + 0.25)).toBeCloseTo(2.5 * f + (Math.min(6 * f, 1400) - 2.5 * f) * Math.exp(-1), 6);
    expect(ofKind(ctx, FakePanner)[0].pan.value).toBe(0);
    expect(v!.stopAt).toBeCloseTo(1 + 0.5 + 2 + 0.005, 9);
    expect(outOf(v).at(1.01)).toBeCloseTo(velocityGain(vel) * WARM_BASS_GAIN_SCALE, 9);
    expect(outOf(v).at(3.5)).toBe(0);
    expect(created(ctx, 0).length).toBeLessThanOrEqual(6);
    const env = ofKind(ctx, FakeGain).find((g) => osc.out.has(g)) as FakeGain;
    expect(env.gain.at(1.006)).toBeCloseTo(1, 9);
    expect(env.gain.at(1.906)).toBeCloseTo(Math.exp(-1), 6);              // τ 0.9 s
    osc.end();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
    expect(triggerWarmBass(asAc(ctx), 0, 100, 20, 1, { destination: dest(ctx) })!.stopAt).toBeCloseTo(5.005, 9);
  });

  it("crossfades drone roots over 450 ms, swells over the hold and fades the output in the last 80 ms", () => {
    const ctx = new FakeContext(), f = 110.1225;
    const opts = { destination: dest(ctx), mode: "drone" } as const;
    const v = triggerWarmBass(asAc(ctx), 1, f, 4, 1, opts);
    const [osc] = ctx.oscs(), env = [...osc.out][0] as FakeGain;
    expect(env.gain.at(1)).toBe(0);
    expect(env.gain.at(1.225)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(env.gain.at(1.45)).toBeCloseTo(1, 6);
    expect(env.gain.at(5)).toBe(1);
    expect(env.gain.at(5.45)).toBe(0);
    expect(outOf(v).at(5.42)).toBeCloseTo(WARM_BASS_GAIN_SCALE, 9);
    expect(outOf(v).at(5.46)).toBeCloseTo(WARM_BASS_GAIN_SCALE * 0.5, 9);
    expect(outOf(v).at(5.5)).toBe(0);
    expect(osc.stoppedAt).toBeCloseTo(5.505, 9);
    const swell = [...env.out][0] as FakeGain;
    const curve = swell.gain.events[0];
    expect(curve.kind === "curve" && curve.curve.length).toBe(32);
    expect(swell.gain.at(1)).toBeCloseTo(0.86, 6);
    expect(swell.gain.at(3)).toBeCloseTo(1, 3);
    expect(swell.gain.at(5)).toBeCloseTo(0.92, 6);
    const [hp, lp] = ofKind(ctx, FakeBiquad);
    expect(swell.out.has(hp)).toBe(true);
    expect(lp.frequency.value).toBeCloseTo(2.6 * f, 9);
    expect(lp.frequency.events).toHaveLength(0);
    expect(ofKind(ctx, FakePanner)[0].pan.value).toBe(0);
    triggerWarmBass(asAc(ctx), 5, 82.4, 8, 1, opts);
    const incoming = [...ctx.oscs()[1].out][0] as FakeGain;
    for (let i = 0; i <= 32; i++) {
      const t = 5 + 0.45 * i / 32;
      expect(env.gain.at(t) ** 2 + incoming.gain.at(t) ** 2).toBeCloseTo(1, 6);
    }
    ctx.endAll();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
  });

  it("holds even a short drone for 500 ms and skips the extra swell below two seconds", () => {
    const ctx = new FakeContext();
    triggerWarmBass(asAc(ctx), 0, 440, 0.1, 1, { destination: dest(ctx), mode: "drone" });
    const [osc] = ctx.oscs(), env = [...osc.out][0] as FakeGain;
    const [hp, lp] = ofKind(ctx, FakeBiquad);
    expect(env.out.has(hp)).toBe(true);
    expect(env.gain.at(0.5)).toBe(1);
    expect(env.gain.at(0.95)).toBe(0);
    expect(osc.stoppedAt).toBeCloseTo(1.005, 9);
    expect(lp.frequency.value).toBe(900);
  });

  it("shares a cached wave shaped by sawari and the laptop lift across drones and plucks", () => {
    const ctx = new FakeContext(), f = 110.1225;
    triggerWarmBass(asAc(ctx), 0, f, 4, 1, { destination: dest(ctx), mode: "drone", sawari: 0.52, laptopLift: false });
    const h = warmBassHarmonics(0.5, false);
    expect(h[1]).toBe(0.32);
    expect(h[6]).toBeCloseTo(0.008 * 2, 12);
    expect(20 * Math.log10(warmBassHarmonics()[6])).toBeCloseTo(-42, 0);
    expect(Array.from(ctx.waves[0].im.slice(1))).toEqual(Array.from(Float32Array.from(h)));   // quantised to 0.1
    triggerWarmBass(asAc(ctx), 0, f, 1, 1, { destination: dest(ctx), sawari: 0.49, laptopLift: false });
    expect(ctx.waves).toHaveLength(1);                                        // same cache key
    triggerWarmBass(asAc(ctx), 0, f, 1, 1, { destination: dest(ctx) });
    expect(ctx.waves).toHaveLength(2);
    expect(triggerWarmBass(asAc(ctx), 0, f, 1, 0, { destination: dest(ctx) })).toBeNull();
    expect(triggerWarmBass(asAc(ctx), 0, Number.NaN, 1, 1, { destination: dest(ctx) })).toBeNull();
  });
});
