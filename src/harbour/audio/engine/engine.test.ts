import { afterEach, describe, expect, it, vi } from "vitest";
import { sameSamples } from "../__fixtures__/pcm";
import { ClipBank } from "../bank";
import { LIMITER_LOOKAHEAD_SECONDS, LIMITER_PROCESSOR_NAME } from "../worklets/audio-limiter.worklet";
import { createHarbourAudio } from "./audio-core";
import { DUCK_MIN_ATTACK, DUCK_MIN_RELEASE, DuckScheduler, type DuckParam } from "./duck";
import { BUTTERWORTH_Q, BUTTERWORTH_Q_DB, createHighpass, createLowpass, createPeaking, passMagnitudeDb } from "./filters";
import { coalescedDensity, CueGovernor } from "./governor";
import { createAudioGraph, DUCK_SPLICE_SEC, FALLBACK_DIP_SEC, FALLBACK_RISE_SEC, STEM_ORDER, veilHz, wireStemProbe } from "./graph";
import {
  AIR_COMPACT_SEC, AIR_DAY, AIR_DORMANT_AFTER_SEC, AIR_NIGHT, airPresetsFor, airMoodX, dtftAt, generateVelvetIr, HarbourAir,
  AIR_MOOD_TAU_SEC, AIR_ROOM_STILL_TAU_SEC, AIR_ROOM_TAU_SEC, fdnAirBytes, LATTICE_PARTIALS_HZ, REVERB_LIVE_TIMEOUT_MS, REVERB_PROCESSOR_NAME, velvetFrames, velvetIrSteps,
} from "./harbour-air";
import { Limiter, LIMITER_LIVE_TIMEOUT_MS, LIMITER_XFADE_SEC, NATIVE_MAKEUP_DB, PROCESSOR_NAME, softClipCurve } from "./limiter";
import {
  AIR_RETURN_GAIN, AIR_SENDS, BALANCE, dbToGain, DUCK_TABLE, gainToDb, PCM_BUDGET_BYTES, UI_GRAIN_BYTES, VOICE_CAP, VOICE_LANES,
  MUSIC_LAYER_SENDS, VOLUME_DEFAULT_STEP, volumeGain,
} from "./mix";
import {
  buildNoisePoolSync, createNoisePoolGenerator, FOAM_STEREO_OFFSET_SEC, NOISE_POOL_BYTES, NOISE_RMS, NOISE_SEAM_SEC,
  NOISE_SLICE, NOISE_SPECS, noiseFrames, synthNoiseLoop,
} from "./noise-pool";
import { OUTPUT_WIDTH, OutputStage } from "./output-stage";
import { fnv1a, makeRng, streamRng } from "./rng";
import { bassPanFactor, place } from "./spatial";
import { foleyGrain } from "./ui-foley";
import { VoicePool } from "./voices";

// ---------------------------------------------------------------------------------------------------------------
// A small fake Web Audio: nodes remember their edges, params remember (and can evaluate) their automation.

type Ev = { type: "set" | "lin" | "target" | "exp"; v: number; t: number; tau?: number };

class FakeParam implements DuckParam {
  events: Ev[] = [];
  private sortedRef: Ev[] | null = null;
  private sortedLen = -1;
  private sorted: Ev[] = [];
  constructor(public value = 0) {}
  setValueAtTime(v: number, t: number) { this.events.push({ type: "set", v, t }); return this; }
  linearRampToValueAtTime(v: number, t: number) { this.events.push({ type: "lin", v, t }); return this; }
  exponentialRampToValueAtTime(v: number, t: number) { this.events.push({ type: "exp", v, t }); return this; }
  setTargetAtTime(v: number, t: number, tau: number) { this.events.push({ type: "target", v, t, tau }); return this; }
  cancelScheduledValues(t: number) { this.events = this.events.filter((e) => e.t < t); return this; }
  cancelAndHoldAtTime(t: number) { return this.cancelScheduledValues(t); }
  /** Evaluates set/linear-ramp automation (enough for the duck splice). */
  at(t: number): number {
    if (this.sortedRef !== this.events || this.sortedLen !== this.events.length) {
      this.sorted = [...this.events].sort((a, b) => a.t - b.t);
      this.sortedRef = this.events;
      this.sortedLen = this.events.length;
    }
    let v = this.value, tPrev = 0;
    for (const e of this.sorted) {
      if (e.type === "set") { if (e.t > t) return v; v = e.v; tPrev = e.t; continue; }
      if (e.type === "lin") {
        if (t < e.t) return t <= tPrev ? v : v + ((e.v - v) * (t - tPrev)) / (e.t - tPrev);
        v = e.v; tPrev = e.t;
      }
    }
    return v;
  }
  last(): Ev | undefined { return this.events[this.events.length - 1]; }
}

interface Edge { to: FakeNode | FakeParam; out: number; inp: number }
let nodeSeq = 0;
class FakeNode {
  readonly id = nodeSeq++;
  edges: Edge[] = [];
  disconnects = 0;
  channelCount = 2;
  channelCountMode = "max";
  channelInterpretation = "speakers";
  gain = new FakeParam(1); frequency = new FakeParam(350); Q = new FakeParam(1); detune = new FakeParam(0);
  threshold = new FakeParam(-24); knee = new FakeParam(30); ratio = new FakeParam(12); attack = new FakeParam(0.003); release = new FakeParam(0.25);
  type = "";
  curve: Float32Array | null = null;
  oversample = "none";
  log: string[] = [];
  private normalizeValue = true;
  private bufferValue: unknown = null;
  onended: (() => void) | null = null;
  onprocessorerror: (() => void) | null = null;
  stopped: number | null = null;
  constructor(readonly kind: string, readonly options?: unknown) {}
  get normalize() { return this.normalizeValue; }
  set normalize(v: boolean) { this.log.push("normalize"); this.normalizeValue = v; }
  get buffer() { return this.bufferValue; }
  set buffer(v: unknown) { this.log.push("buffer"); this.bufferValue = v; }
  connect(to: FakeNode | FakeParam, out = 0, inp = 0) { this.edges.push({ to, out, inp }); return to; }
  disconnect(to?: FakeNode) {
    this.disconnects++;
    this.edges = to ? this.edges.filter((e) => e.to !== to) : [];
  }
  start() {}
  stop(t: number) { this.stopped = t; }
  targets(): FakeNode[] { return this.edges.map((e) => e.to).filter((x): x is FakeNode => x instanceof FakeNode); }
}

class FakeBuffer {
  private readonly data: Float32Array[];
  constructor(readonly numberOfChannels: number, readonly length: number, readonly sampleRate: number) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(c: number) { return this.data[c]!; }
  copyToChannel(src: Float32Array, c: number) { this.data[c]!.set(src); }
}

class FakeContext {
  currentTime = 0;
  state = "suspended";
  readonly nodes: FakeNode[] = [];
  readonly destination = new FakeNode("destination");
  readonly addModule = vi.fn((_url: string) => Promise.resolve());
  audioWorklet: { addModule: (url: string) => Promise<void> } | undefined = { addModule: this.addModule };
  constructor(readonly sampleRate = 48000) {}
  private make(kind: string, options?: unknown) { const n = new FakeNode(kind, options); this.nodes.push(n); return n; }
  createGain() { return this.make("gain"); }
  createBiquadFilter() { return this.make("biquad"); }
  createChannelSplitter(n: number) { return this.make(`splitter${n}`); }
  createChannelMerger(n: number) { return this.make(`merger${n}`); }
  createConvolver() { return this.make("convolver"); }
  createDynamicsCompressor() { return this.make("compressor"); }
  createWaveShaper() { return this.make("shaper"); }
  createBufferSource() { return this.make("source"); }
  createBuffer(ch: number, len: number, sr: number) { return new FakeBuffer(ch, len, sr); }
  ofKind(kind: string) { return this.nodes.filter((n) => n.kind === kind); }
}

const asAc = (f: FakeContext) => f as unknown as BaseAudioContext;
const fakeNode = (n: unknown) => n as FakeNode;
const fakeParam = (p: unknown) => p as FakeParam;

class FakeWorkletNode extends FakeNode {
  static created: FakeWorkletNode[] = [];
  readonly parameters = new Map([["mood", new FakeParam()], ["wet", new FakeParam(1)], ["place", new FakeParam(0)], ["enclosure", new FakeParam(0.5)]]);
  constructor(_ac: unknown, name: string, options: unknown) { super(`worklet:${name}`, options); FakeWorkletNode.created.push(this); }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeWorkletNode.created = [];
});

const db = (x: number) => 20 * Math.log10(x);

// ---------------------------------------------------------------------------------------------------------------

describe("mix", () => {
  it("volume steps: 10 is unity, 9 is -3.6 dB, 0 is silence", () => {
    expect(volumeGain(10)).toBe(1);
    expect(db(volumeGain(9))).toBeCloseTo(-3.6, 9);
    expect(db(volumeGain(5))).toBeCloseTo(-18, 9);
    expect(volumeGain(0)).toBe(0);
    expect(volumeGain(-3)).toBe(0);
    expect(volumeGain(42)).toBe(1);
    expect(VOLUME_DEFAULT_STEP).toBe(10);
  });

  it("lanes sum to the cap and the PCM budget is 12 MiB", () => {
    expect(VOICE_CAP).toBe(32);
    expect(VOICE_LANES).toEqual({ music: 20, world: 5, ui: 2, ceremonial: 5 });
    expect(Object.values(VOICE_LANES).reduce((a, b) => a + b, 0)).toBe(VOICE_CAP);
    expect(PCM_BUDGET_BYTES).toBe(12 * 1024 * 1024);
  });

  it("dB helpers round-trip and the presets are as specified", () => {
    for (const d of [-60, -7, -3.6, 0, 2.5]) expect(gainToDb(dbToGain(d))).toBeCloseTo(d, 9);
    expect(gainToDb(0)).toBe(-Infinity);
    expect(BALANCE.music).toEqual({ musicDb: 2.5, ambienceDb: -3.5 });
    expect(BALANCE.sea).toEqual({ musicDb: -3.5, ambienceDb: 2.0 });
    expect(DUCK_TABLE.nearThunder).toEqual({ musicDb: -6, ambienceDb: -4, attack: 0.06, release: 1.8 });
    expect(AIR_RETURN_GAIN).toBe(0.55);
    expect(AIR_SENDS).toEqual({ music: 0.65, ambience: 0.14, cue: 0.4 });
    expect(MUSIC_LAYER_SENDS).toEqual({
      pad: { dry: 0.68, wet: 0.52 }, lead: { dry: 0.74, wet: 0.62 },
      accomp: { dry: 0.84, wet: 0.36 }, bass: { dry: 0.9, wet: 0.04 },
    });
  });
});

describe("rng", () => {
  it("is deterministic, uniform in [0,1) and stream-separated", () => {
    const a = makeRng(7), b = makeRng(7);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(xs).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(Math.abs(xs.reduce((s, v) => s + v, 0) / 1000 - 0.5)).toBeLessThan(0.05);
    expect(streamRng(7, "a")()).not.toBe(streamRng(7, "b")());
    expect(streamRng(7, "a")()).toBe(makeRng((fnv1a("a") ^ 7) >>> 0)());
    expect(fnv1a("")).toBe(0x811c9dc5);
  });
});

describe("filters", () => {
  it("Butterworth Q is -3.0103 dB in Web Audio's dB convention: flat, exactly -3.01 dB at fc", () => {
    expect(BUTTERWORTH_Q_DB).toBeCloseTo(20 * Math.log10(Math.SQRT1_2), 12);
    expect(10 ** (BUTTERWORTH_Q_DB / 20)).toBeCloseTo(BUTTERWORTH_Q, 12);
    for (const type of ["lowpass", "highpass"] as const) {
      expect(passMagnitudeDb(type, 1000, 1000, BUTTERWORTH_Q_DB, 48000)).toBeCloseTo(-3.0103, 3);
      let peak = -Infinity;
      for (let f = 10; f < 23000; f *= 1.02) peak = Math.max(peak, passMagnitudeDb(type, f, 1000, BUTTERWORTH_Q_DB, 48000));
      expect(peak).toBeLessThan(1e-6);
    }
    // the Web Audio default Q = 1 (dB) is NOT flat: +1 dB at fc
    expect(passMagnitudeDb("lowpass", 1000, 1000, 1, 48000)).toBeCloseTo(1, 2);
  });

  it("helpers set Butterworth on LP/HP and linear Q on peaking", () => {
    const ac = new FakeContext();
    const lp = fakeNode(createLowpass(asAc(ac), 14500));
    const hp = fakeNode(createHighpass(asAc(ac), 30));
    const pk = fakeNode(createPeaking(asAc(ac), 561, 1.02, -4));
    expect([lp.type, lp.Q.value, lp.frequency.value]).toEqual(["lowpass", BUTTERWORTH_Q_DB, 14500]);
    expect([hp.type, hp.Q.value]).toEqual(["highpass", BUTTERWORTH_Q_DB]);
    expect([pk.type, pk.Q.value, pk.gain.value]).toEqual(["peaking", 1.02, -4]);
  });
});

describe("spatial", () => {
  it("folds bass to centre: exact mono below 140 Hz, linear pull to 250 Hz", () => {
    expect(place({ pan: 1, distanceNorm: 0, f0Hz: 100 }).pan).toBe(0);
    expect(place({ pan: -1, distanceNorm: 0, f0Hz: 140 }).pan).toBe(0);
    expect(place({ pan: 1, distanceNorm: 0, f0Hz: 195 }).pan).toBeCloseTo(0.5, 9);
    expect(place({ pan: 1, distanceNorm: 0, f0Hz: 249.9 }).pan).toBeLessThan(1);
    expect(place({ pan: 1, distanceNorm: 0, f0Hz: 300 }).pan).toBe(1);
    expect(place({ pan: 0.7, distanceNorm: 0 }).pan).toBeCloseTo(0.7, 12);
    expect(bassPanFactor(null)).toBe(1);
    for (let f = 20; f < 260; f += 1) expect(Math.abs(place({ pan: 1, distanceNorm: 0, f0Hz: f }).pan)).toBeLessThanOrEqual(bassPanFactor(f) + 1e-12);
  });

  it("distance darkens, quietens and wets; the output pan scale applies", () => {
    const near = place({ pan: 0.5, distanceNorm: 0 });
    const far = place({ pan: 0.5, distanceNorm: 1 });
    expect(near.gain).toBeCloseTo(1, 9);
    expect(db(far.gain)).toBeCloseTo(-18, 6);
    expect(far.airLpfHz).toBeLessThan(near.airLpfHz);
    expect(far.airSend).toBeGreaterThan(near.airSend);
    expect(place({ pan: 0.5, distanceNorm: 0, back: true }).gain).toBeLessThan(near.gain);
    expect(place({ pan: 0.8, distanceNorm: 0, panScale: 0 }).pan).toBe(0);
  });
});

describe("noise pool", () => {
  it("fits ≤ 2.6 MiB, rates ≥ 8 kHz, lengths co-prime in tenths", () => {
    expect(NOISE_POOL_BYTES).toBeLessThanOrEqual(2.6 * 1024 * 1024);
    const tenths = NOISE_SPECS.map((s) => Math.round(s.seconds * 10));
    const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
    for (let i = 0; i < tenths.length; i++) for (let j = i + 1; j < tenths.length; j++) expect(gcd(tenths[i]!, tenths[j]!)).toBe(1);
    for (const s of NOISE_SPECS) expect(s.sampleRate).toBeGreaterThanOrEqual(8000);
    const foam = NOISE_SPECS.find((s) => s.kind === "foamPink")!;
    expect(FOAM_STEREO_OFFSET_SEC).toBeGreaterThanOrEqual(5);
    expect(foam.seconds - FOAM_STEREO_OFFSET_SEC).toBeGreaterThanOrEqual(5);
  });

  it("builds every bed with exact bytes, yields in ≤ 6144-sample slices and disposes", () => {
    const ac = new FakeContext();
    const gen = createNoisePoolGenerator(asAc(ac), 11);
    let yields = 0;
    let r = gen.next();
    while (!r.done) { yields++; r = gen.next(); }
    const total = NOISE_SPECS.reduce((s, sp) => s + noiseFrames(sp) + Math.round(NOISE_SEAM_SEC * sp.sampleRate) + sp.sampleRate * 0.5, 0);
    expect(yields).toBeGreaterThanOrEqual(Math.floor(total / NOISE_SLICE));
    const pool = r.value;
    expect(pool.bytes).toBe(NOISE_POOL_BYTES);
    for (const s of NOISE_SPECS) {
      const b = pool.get(s.kind)!;
      expect([b.numberOfChannels, b.length, b.sampleRate]).toEqual([1, noiseFrames(s), s.sampleRate]);
      if (s.colour === "brown") {
        // Brown noise wanders, so seam power is checked within ±6 dB on seed 11 (ported from retired noise.test.ts).
        const x = b.getChannelData(0);
        const fade = Math.round(NOISE_SEAM_SEC * s.sampleRate);
        let seam = 0;
        for (let i = 0; i < fade; i++) seam += x[i]! * x[i]!;
        expect(Math.abs(10 * Math.log10(seam / fade / NOISE_RMS ** 2))).toBeLessThan(6);
      }
    }
    const again = buildNoisePoolSync(asAc(ac), 11);
    expect(sameSamples(again.get("seaBrown")!.getChannelData(0), pool.get("seaBrown")!.getChannelData(0))).toBe(true);
    pool.dispose();
    expect(pool.bytes).toBe(0);
  });

  it("wraps seamlessly: the loop seam is no larger than an interior step and keeps its power", () => {
    let checkedPinkP999 = false;
    let firstSeed3: Float32Array | null = null;
    for (const spec of NOISE_SPECS) {
      const gen = synthNoiseLoop(spec, 3);
      let r = gen.next();
      while (!r.done) r = gen.next();
      const x = r.value;
      if (!firstSeed3) firstSeed3 = x;
      let maxStep = 0, ss = 0;
      const wrap = Math.abs(x[0]! - x[x.length - 1]!);
      let stepsLeWrap = 0;
      for (let i = 1; i < x.length; i++) {
        const step = Math.abs(x[i]! - x[i - 1]!);
        if (step > maxStep) maxStep = step;
        if (step <= wrap) stepsLeWrap++;
      }
      for (let i = 0; i < x.length; i++) ss += x[i]! * x[i]!;
      expect(Math.sqrt(ss / x.length)).toBeCloseTo(NOISE_RMS, 6);
      expect(wrap).toBeLessThanOrEqual(maxStep);
      // exact O(n) p999 wrap check on one pink spec (stricter than ≤ maxStep, without sorting)
      if (!checkedPinkP999 && spec.colour === "pink") {
        expect(stepsLeWrap).toBeLessThanOrEqual(Math.floor((x.length - 1) * 0.999));
        checkedPinkP999 = true;
      }
      // seam region power within ±1.5 dB for pink
      if (spec.colour === "pink") {
        const fade = Math.round(NOISE_SEAM_SEC * spec.sampleRate);
        let seam = 0;
        for (let i = 0; i < fade; i++) seam += x[i]! * x[i]!;
        expect(Math.abs(10 * Math.log10(seam / fade / (ss / x.length)))).toBeLessThan(1.5);
      }
    }
    expect(checkedPinkP999).toBe(true);
    const otherGen = synthNoiseLoop(NOISE_SPECS[0]!, 4);
    let other = otherGen.next();
    while (!other.done) other = otherGen.next();
    expect(sameSamples(firstSeed3!, other.value)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------

function bandpass(x: Float32Array, sr: number, f0: number, q: number): Float64Array {
  const w0 = (2 * Math.PI * f0) / sr, alpha = Math.sin(w0) / (2 * q), a0 = 1 + alpha;
  const b0 = alpha / a0, b2 = -alpha / a0, a1 = (-2 * Math.cos(w0)) / a0, a2 = (1 - alpha) / a0;
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let n = 0; n < x.length; n++) {
    const v = b0 * x[n]! + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[n]!; y2 = y1; y1 = v; y[n] = v;
  }
  return y;
}

/** Schroeder T20 (−5 → −25 dB) extrapolated to T60. */
function t60(h: ArrayLike<number>, sr: number): number {
  const edc = new Float64Array(h.length);
  let acc = 0;
  for (let n = h.length - 1; n >= 0; n--) { acc += h[n]! * h[n]!; edc[n] = acc; }
  const at = (dB: number) => { for (let n = 0; n < edc.length; n++) if (10 * Math.log10(edc[n]! / edc[0]!) <= dB) return n / sr; return NaN; };
  return 3 * (at(-25) - at(-5));
}

describe("harbour air: velvet IRs", () => {
  const day48 = generateVelvetIr({ sampleRate: 48000, ...AIR_DAY });
  const night48 = generateVelvetIr({ sampleRate: 48000, ...AIR_NIGHT });

  it("normalises each channel to Σh² = 1 (±1%) at the right length", () => {
    for (const [ir, preset] of [[day48, AIR_DAY], [night48, AIR_NIGHT]] as const) {
      for (const ch of ir) {
        expect(ch.length).toBe(velvetFrames(preset.durationSec, 48000));
        const e = ch.reduce((s, v) => s + v * v, 0);
        expect(Math.abs(e - 1)).toBeLessThan(0.01);
      }
    }
  });

  it("decays to T60 within ±10% (1 kHz band), lows decay slower", () => {
    for (const [ir, preset] of [[day48, AIR_DAY], [night48, AIR_NIGHT]] as const) {
      for (const ch of ir) {
        const mid = t60(bandpass(ch, 48000, 1000, 1.4), 48000);
        expect(Math.abs(mid / preset.durationSec - 1)).toBeLessThan(0.1);
        const low = t60(bandpass(ch, 48000, 180, 1.4), 48000);
        expect(low).toBeGreaterThan(mid);
      }
    }
  });

  it("is silent through the pre-delay, deterministic, and decorrelated L/R", () => {
    for (const [ir, preset] of [[day48, AIR_DAY], [night48, AIR_NIGHT]] as const) {
      const quiet = Math.round(preset.preDelayMs / 1000 * 48000);
      for (const ch of ir) for (let n = 0; n < quiet; n++) expect(ch[n]).toBe(0);
      let lr = 0;
      for (let n = 0; n < ir[0].length; n++) lr += ir[0][n]! * ir[1][n]!;
      expect(Math.abs(lr)).toBeLessThan(0.2);
    }
    const again = generateVelvetIr({ sampleRate: 48000, ...AIR_DAY });
    expect(sameSamples(again[0], day48[0])).toBe(true);
    expect(sameSamples(again[1], day48[1])).toBe(true);
    const other = generateVelvetIr({ sampleRate: 48000, ...AIR_DAY, seed: AIR_DAY.seed + 1 });
    expect(sameSamples(other[0], day48[0])).toBe(false);
  });

  it("keeps |H| at the D3 lattice partials balanced within ±2 dB, L/R and day/night, at 44.1 and 48 kHz", () => {
    for (const sr of [44100, 48000]) {
      const day = sr === 48000 ? day48 : generateVelvetIr({ sampleRate: sr, ...AIR_DAY });
      const night = sr === 48000 ? night48 : generateVelvetIr({ sampleRate: sr, ...AIR_NIGHT });
      for (const f of LATTICE_PARTIALS_HZ) {
        const mags = [day[0], day[1], night[0], night[1]].map((h) => { const [re, im] = dtftAt(h, f, sr); return db(Math.hypot(re, im)); });
        expect(Math.abs(mags[0]! - mags[1]!)).toBeLessThanOrEqual(2);
        expect(Math.abs(mags[2]! - mags[3]!)).toBeLessThanOrEqual(2);
        expect(Math.abs(mags[0]! - mags[2]!)).toBeLessThanOrEqual(2);
        expect(Math.abs(mags[1]! - mags[3]!)).toBeLessThanOrEqual(2);
        expect(Math.max(...mags) - Math.min(...mags)).toBeLessThanOrEqual(4);
      }
    }
  });
});

describe("harbour air: node", () => {
  it("wires HPF → mono-summed stereo convolvers (normalize=false before buffer) → equal-power mix → return 0.55", () => {
    const ac = new FakeContext(48000);
    const air = new HarbourAir(asAc(ac), { manual: true });
    expect(air.heldBytes).toBe(air.bytes);
    expect(air.bytes).toBe((1.8 + 3.0) * 2 * 48000 * 4);
    const convs = ac.ofKind("convolver");
    expect(convs).toHaveLength(2);
    for (const c of convs) {
      expect(c.log).toEqual(["normalize", "buffer"]);
      expect(c.normalize).toBe(false);
      expect(c.channelCount).toBe(1);
      expect(c.channelCountMode).toBe("explicit");
    }
    const hpf = ac.ofKind("biquad")[0]!;
    expect([hpf.type, hpf.frequency.value, hpf.Q.value]).toEqual(["highpass", 150, BUTTERWORTH_Q_DB]);
    expect(fakeNode(air.input).targets()).toEqual([hpf]);
    expect(fakeNode(air.output).gain.value).toBe(AIR_RETURN_GAIN);
    // day lane fed, night lane dormant from the start (it has never been excited)
    expect(air.isConnected("day")).toBe(true);
    expect(air.isConnected("night")).toBe(false);
  });

  it("bakes nothing in the gesture on a live context: the day IR in ≤ 4 ms slices, assigned in a slice of its own", async () => {
    vi.useFakeTimers();
    const ac = new FakeContext(8000);
    const air = new HarbourAir(asAc(ac));
    expect(air.manual).toBe(false);
    const [day, night] = ac.ofKind("convolver");
    expect(day!.log).toEqual(["normalize"]);
    expect(night!.log).toEqual(["normalize"]);
    expect(air.heldBytes).toBe(0);
    expect(air.pendingBakes).toBe(1);
    // the bake finishes in some slice; the assignment always takes the slice after it
    let slices = 0;
    while (!air.isBaked("day") && slices < 10_000) { await vi.advanceTimersToNextTimerAsync(); slices++; }
    expect(slices).toBeGreaterThanOrEqual(2);
    expect(day!.log).toEqual(["normalize", "buffer"]);
    expect(air.isBaked("night")).toBe(false);
    expect(night!.log).toEqual(["normalize"]);
    // the stepped generator is the same IR, sample for sample
    const steps = velvetIrSteps({ sampleRate: 8000, ...AIR_DAY });
    let r = steps.next(), n = 0;
    while (!r.done) { r = steps.next(); n++; }
    expect(n).toBeGreaterThan(20);
    expect(sameSamples((day!.buffer as FakeBuffer).getChannelData(0), r.value[0])).toBe(true);
    expect(air.heldBytes).toBe(velvetFrames(AIR_DAY.durationSec, 8000) * 2 * 4);
    air.dispose();
  });

  it("bakes the night lane lazily on its first wake (weight ≥ 0.02), and holds the bake while paused", async () => {
    vi.useFakeTimers();
    const ac = new FakeContext(8000);
    const air = new HarbourAir(asAc(ac));
    for (let i = 0; i < 10_000 && !air.isBaked("day"); i++) await vi.advanceTimersToNextTimerAsync();
    air.setMood(0.005, 0, 0, 1); // night target sin(π/2·0.005) < 0.02: still asleep
    expect(air.pendingBakes).toBe(0);
    air.setMood(0.5, 0, 0, 2);
    expect(air.isConnected("night")).toBe(true);
    expect(air.pendingBakes).toBe(1);
    air.setPaused(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(air.isBaked("night")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    air.setPaused(false);
    for (let i = 0; i < 10_000 && !air.isBaked("night"); i++) await vi.advanceTimersToNextTimerAsync();
    expect(air.isBaked("night")).toBe(true);
    expect(air.heldBytes).toBe(air.bytes);
    // dispose mid-bake leaves no timer behind
    const again = new HarbourAir(asAc(new FakeContext(8000)));
    expect(vi.getTimerCount()).toBe(1);
    again.dispose();
    expect(vi.getTimerCount()).toBe(0);
    air.dispose();
  });

  it("compacts the IRs above 48 kHz (day 1.4 s, night 2.2 s) and their T60 follows the instance's own length", () => {
    expect(airPresetsFor(48000)).toEqual({ day: AIR_DAY, night: AIR_NIGHT });
    expect(airPresetsFor(44100).day.durationSec).toBe(1.8);
    const ac = new FakeContext(96000);
    const air = new HarbourAir(asAc(ac), { manual: true });
    expect(air.durationSec("day")).toBe(AIR_COMPACT_SEC.day);
    expect(air.durationSec("night")).toBe(AIR_COMPACT_SEC.night);
    expect(air.bytes).toBe((1.4 + 2.2) * 2 * 96000 * 4);
    expect(air.bytes).toBeLessThan(2.7 * 1024 * 1024);
    const [day, night] = ac.ofKind("convolver").map((c) => c.buffer as FakeBuffer);
    for (const [buf, which] of [[day!, "day"], [night!, "night"]] as const) {
      expect(buf.sampleRate).toBe(96000); // a convolver's buffer is at the context's own rate
      expect(buf.length).toBe(velvetFrames(air.durationSec(which), 96000));
      const mid = t60(bandpass(buf.getChannelData(0), 96000, 1000, 1.4), 96000);
      expect(Math.abs(mid / air.durationSec(which) - 1)).toBeLessThan(0.1);
    }
    air.dispose();
  });

  it("crossfades with equal power by max(night, 0.8·fog, 0.6·rain) at τ = 6 s", () => {
    expect(airMoodX(0.2, 1, 0)).toBeCloseTo(0.8, 12);
    expect(airMoodX(0, 0, 1)).toBeCloseTo(0.6, 12);
    const ac = new FakeContext(8000);
    const air = new HarbourAir(asAc(ac));
    air.setMood(0.5, 0, 0, 1);
    expect(air.isConnected("night")).toBe(true);
    const gains = ac.ofKind("gain").filter((g) => g.gain.events.some((e) => e.type === "target"));
    expect(gains).toHaveLength(2);
    const targets = gains.map((g) => g.gain.events.find((e) => e.type === "target")!);
    expect(targets.every((e) => e.tau === 6)).toBe(true);
    expect(targets.reduce((s, e) => s + e.v * e.v, 0)).toBeCloseTo(1, 12);
    air.dispose();
  });

  it("disconnects a lane only after its modelled weight has stayed < 0.02 for 12 s, and wakes it before rising", () => {
    const ac = new FakeContext(8000);
    const air = new HarbourAir(asAc(ac));
    air.setMood(0, 0, 0, 0);
    air.setMood(1, 0, 0, 1); // go to night: day target 0
    expect(air.isConnected("day")).toBe(true);
    // 1 → 0.02 takes τ·ln(50) ≈ 23.5 s of glide; then 12 s of quiet
    air.tick(20);
    air.tick(1 + 6 * Math.log(50) + 0.1);
    expect(air.isConnected("day")).toBe(true);
    air.tick(1 + 6 * Math.log(50) + 0.1 + AIR_DORMANT_AFTER_SEC - 0.5);
    expect(air.isConnected("day")).toBe(true);
    air.tick(1 + 6 * Math.log(50) + 0.1 + AIR_DORMANT_AFTER_SEC + 0.1);
    expect(air.isConnected("day")).toBe(false);
    air.setMood(0, 0, 0, 60);
    expect(air.isConnected("day")).toBe(true);
    air.dispose();
  });

  it("loads once, holds only FDN buffers, glides mood and falls back to compact stereo lanes on fault", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const ac = new FakeContext(8000);
    const air = new HarbourAir(asAc(ac), { manual: true, waitForWorklet: true });
    air.setMood(0, 1, 0, 0);
    await expect(air.ready).resolves.toBe("worklet");
    const again = new HarbourAir(asAc(ac), { manual: true });
    await again.ready;
    expect(ac.addModule).toHaveBeenCalledTimes(1);
    expect(ac.ofKind("convolver")).toHaveLength(0);
    expect(air.pendingBakes).toBe(0);
    expect(air.bytes).toBe(fdnAirBytes(8000));
    expect(air.heldBytes).toBe(air.bytes);
    expect(fdnAirBytes(48000)).toBe(104_664);
    expect(fdnAirBytes(192000)).toBe(418_384);
    const node = FakeWorkletNode.created[0]!;
    expect(node.kind).toBe(`worklet:${REVERB_PROCESSOR_NAME}`);
    const mood = node.parameters.get("mood")!;
    expect(mood.last()).toEqual({ type: "target", v: 0.8, t: 0, tau: AIR_MOOD_TAU_SEC });
    ac.currentTime = AIR_MOOD_TAU_SEC;
    air.setMood(1, 0, 0, ac.currentTime);
    expect(mood.events.at(-2)!.v).toBeCloseTo(0.8 * (1 - Math.exp(-1)), 9);
    expect(mood.last()).toEqual({ type: "target", v: 1, t: ac.currentTime, tau: AIR_MOOD_TAU_SEC });
    node.onprocessorerror!();
    expect(node.onprocessorerror).toBeNull();
    expect(node.targets()).toEqual([]);
    expect(air.mode).toBe("native");
    expect(air.durationSec("day")).toBe(AIR_COMPACT_SEC.day);
    expect(air.durationSec("night")).toBe(AIR_COMPACT_SEC.night);
    expect(air.isBaked("day") && air.isBaked("night")).toBe(true);
    expect(air.heldBytes).toBe(air.nativeBytes);
    const tap = ac.ofKind("convolver")[0]!.targets()[0]!.targets()[0]!;
    expect(tap.gain.last()).toEqual({ type: "lin", v: 1, t: ac.currentTime + 0.08 });
    air.dispose();
    again.dispose();
    expect(air.heldBytes).toBe(0);
    expect(FakeWorkletNode.created.every((n) => n.onprocessorerror === null && !n.edges.length)).toBe(true);
  });

  it("times out live, respects pause, and never attaches a late worklet after fallback or disposal", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const ac = new FakeContext(8000);
    let finish!: () => void;
    const delayed = new Promise<void>((resolve) => { finish = resolve; });
    ac.addModule.mockImplementation(() => delayed);
    const air = new HarbourAir(asAc(ac));
    air.setPaused(true);
    const wait = new HarbourAir(asAc(ac), { waitForWorklet: true });
    await vi.advanceTimersByTimeAsync(REVERB_LIVE_TIMEOUT_MS + 1);
    await expect(air.ready).resolves.toBe("native");
    expect(air.pendingBakes).toBe(1);
    expect(air.heldBytes).toBe(0);
    expect(wait.pendingBakes).toBe(0);
    const gone = new HarbourAir(asAc(ac));
    gone.dispose();
    await expect(gone.ready).resolves.toBe("native");
    finish();
    await expect(wait.ready).resolves.toBe("worklet");
    expect(FakeWorkletNode.created).toHaveLength(1);
    expect(air.mode).toBe("native");
    air.setPaused(false);
    await vi.runAllTimersAsync();
    expect(air.isBaked("day")).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    wait.dispose();
    air.dispose();
  });

  it("handles module rejection and explicit native selection", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const ac = new FakeContext(8000);
    ac.addModule.mockRejectedValue(new Error("load failed"));
    const forced = new HarbourAir(asAc(ac), { manual: true, forceNative: true });
    expect(forced.isBaked("night")).toBe(true);
    expect(ac.addModule).not.toHaveBeenCalled();
    const air = new HarbourAir(asAc(ac), { manual: true });
    await expect(air.ready).resolves.toBe("native");
    expect(air.isBaked("night")).toBe(true);
    expect(FakeWorkletNode.created).toHaveLength(0);
    air.dispose();
    forced.dispose();
  });

  it("bypasses silently when the context has no convolver", () => {
    const ac = new FakeContext();
    (ac as unknown as { createConvolver?: unknown }).createConvolver = undefined;
    const air = new HarbourAir(asAc(ac));
    expect(air.bypassed).toBe(true);
    expect(air.bytes).toBe(0);
    expect(fakeNode(air.output).gain.value).toBe(0);
    expect(() => { air.setMood(1, 1, 1, 0); air.tick(100); air.dispose(); }).not.toThrow();
  });
});

describe("harbour air: genius loci rooms (P1-C)", () => {
  it("glides the worklet's place and enclosure (slower when still), clamped; the native fallback ignores the room", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const ac = new FakeContext(8000);
    const air = new HarbourAir(asAc(ac), { manual: true, waitForWorklet: true });
    air.setRoom(0.9, 0.2, 0);
    await expect(air.ready).resolves.toBe("worklet");
    const node = FakeWorkletNode.created[0]!;
    const place = node.parameters.get("place")!, enclosure = node.parameters.get("enclosure")!;
    // set before the worklet booted: applied at boot
    expect(place.last()).toMatchObject({ type: "target", v: 0.9, tau: AIR_ROOM_TAU_SEC });
    expect(enclosure.last()).toMatchObject({ type: "target", v: 0.2, tau: AIR_ROOM_TAU_SEC });
    ac.currentTime = 4;
    air.setRoom(-3, 7, 4, AIR_ROOM_STILL_TAU_SEC);
    expect(place.last()).toEqual({ type: "target", v: -1, t: 4, tau: AIR_ROOM_STILL_TAU_SEC });
    expect(enclosure.last()).toEqual({ type: "target", v: 1, t: 4, tau: AIR_ROOM_STILL_TAU_SEC });
    const n = place.events.length;
    air.setRoom(-1, 1, 5);
    expect(place.events).toHaveLength(n);
    air.setRoom(Number.NaN, Number.NaN, 6);
    expect([place.last()!.v, enclosure.last()!.v]).toEqual([0, 0.5]);
    air.dispose();
    const native = new HarbourAir(asAc(new FakeContext(8000)), { manual: true });
    expect(() => native.setRoom(1, 1, 0)).not.toThrow();
    native.dispose();
  });
});

describe("output stage", () => {
  it("applies the M/S width matrix per mode with a 0.1 s glide, then BW HPF 30 / LPF 14.5k", () => {
    const ac = new FakeContext();
    const out = new OutputStage(asAc(ac), "speakers");
    const gains = ac.ofKind("gain").slice(1); // [direct L, direct R, cross L, cross R]
    expect(gains.map((g) => g.gain.value)).toEqual([1, 1, 0, 0]);
    out.setMode("mono", 2);
    for (const g of gains) expect(g.gain.last()).toEqual({ type: "target", v: 0.5, t: 2, tau: 0.1 });
    out.setMode("headphones", 3);
    const w = OUTPUT_WIDTH.headphones;
    expect(gains[0]!.gain.last()!.v).toBeCloseTo((1 + w) / 2, 12);
    expect(gains[2]!.gain.last()!.v).toBeCloseTo((1 - w) / 2, 12);
    expect(out.panScale).toBeLessThan(1);
    const [hpf, lpf] = ac.ofKind("biquad");
    expect([hpf!.type, hpf!.frequency.value, hpf!.Q.value]).toEqual(["highpass", 30, BUTTERWORTH_Q_DB]);
    expect([lpf!.type, lpf!.frequency.value, lpf!.Q.value]).toEqual(["lowpass", 14500, BUTTERWORTH_Q_DB]);
  });
});

describe("limiter bridge", () => {
  it("uses the worklet's processor name without importing the processor into the bundle", () => {
    expect(PROCESSOR_NAME).toBe(LIMITER_PROCESSOR_NAME);
  });

  it("trims the native compressor's makeup and soft-clips under 1.0", () => {
    expect(NATIVE_MAKEUP_DB).toBeCloseTo(1.71, 9);
    const c = softClipCurve(1001);
    expect(Math.max(...c)).toBeLessThanOrEqual(1);
    expect(c[500]).toBe(0);
    expect(c[900]).toBeCloseTo(0.8, 6);
    for (let i = 1; i < c.length; i++) expect(c[i]!).toBeGreaterThan(c[i - 1]!);
  });

  it("starts on native, then swaps to the worklet once the module loads (module loaded once per context)", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const ac = new FakeContext();
    const lim = new Limiter(asAc(ac), { waitForWorklet: true });
    expect(lim.mode).toBe("native");
    const [nativeGain, workletGain] = ac.ofKind("gain").slice(3);
    expect([nativeGain!.gain.value, workletGain!.gain.value]).toEqual([1, 0]);
    const comp = ac.ofKind("compressor")[0]!;
    expect([comp.threshold.value, comp.knee.value, comp.ratio.value, comp.attack.value, comp.release.value]).toEqual([-3, 0, 20, 0.001, 0.12]);
    await expect(lim.ready).resolves.toBe("worklet");
    expect(lim.mode).toBe("worklet");
    const node = FakeWorkletNode.created[0]!;
    expect(node.kind).toBe(`worklet:${LIMITER_PROCESSOR_NAME}`);
    expect(node.options).toEqual({ numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit" });
    // suspended context: in-place swap, native branch dropped
    expect(nativeGain!.gain.last()).toMatchObject({ v: 0 });
    expect(workletGain!.gain.last()).toMatchObject({ v: 1 });
    expect(fakeNode(lim.input).targets()).not.toContain(comp);
    const again = new Limiter(asAc(ac), { waitForWorklet: true });
    await again.ready;
    expect(ac.addModule).toHaveBeenCalledTimes(1);
  });

  it("aligns the worklet during the 50 ms fade, then removes compensation and handles faults", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const ac = new FakeContext();
    ac.state = "running";
    ac.currentTime = 3;
    const delay = Object.assign(new FakeNode("delay"), { delayTime: new FakeParam() });
    Object.assign(ac, { createDelay: () => delay });
    const onFallback = vi.fn();
    const lim = new Limiter(asAc(ac), { waitForWorklet: true, onFallback });
    const [nativeGain, workletGain] = ac.ofKind("gain").slice(3);
    await lim.ready;
    const start = 3.006, end = start + LIMITER_XFADE_SEC;
    expect(FakeWorkletNode.created[0]!.targets()).toEqual([delay]);
    expect(delay.targets()).toEqual([workletGain]);
    for (const t of [start, start + 0.025, end]) {
      expect(delay.delayTime.at(t) + LIMITER_LOOKAHEAD_SECONDS).toBeCloseTo(0.006, 9);
      expect(nativeGain!.gain.at(t) + workletGain!.gain.at(t)).toBeCloseTo(1, 9);
    }
    expect(workletGain!.gain.at(start + 0.025)).toBeCloseTo(0.5, 9);
    expect(workletGain!.gain.at(end)).toBe(1);
    expect(delay.delayTime.at(end + 1)).toBe(0);
    FakeWorkletNode.created[0]!.onprocessorerror!();
    expect(lim.mode).toBe("native");
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(delay.targets()).toEqual([]);
    expect(nativeGain!.gain.last()).toEqual({ type: "lin", v: 1, t: 3.03 });
    expect(workletGain!.gain.last()).toEqual({ type: "set", v: 0, t: 3 });
    lim.dispose();
  });

  it("avoids mixing misaligned paths on running contexts without createDelay", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const ac = new FakeContext();
    ac.state = "running";
    const lim = new Limiter(asAc(ac));
    await expect(lim.ready).resolves.toBe("worklet");
    const [nativeGain, workletGain] = ac.ofKind("gain").slice(3);
    const mid = nativeGain!.gain.last()!.t;
    expect(nativeGain!.gain.at(mid)).toBe(0);
    expect(workletGain!.gain.at(mid)).toBe(0);
    expect(workletGain!.gain.at(0.06)).toBe(1);
    lim.dispose();
  });

  it("stays native when the worklet is unavailable or (live) slower than 800 ms", async () => {
    const bare = new FakeContext();
    bare.audioWorklet = undefined;
    await expect(new Limiter(asAc(bare)).ready).resolves.toBe("native");
    vi.useFakeTimers();
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const slow = new FakeContext();
    slow.addModule.mockImplementation(() => new Promise(() => {}));
    const lim = new Limiter(asAc(slow));
    await vi.advanceTimersByTimeAsync(801);
    await expect(lim.ready).resolves.toBe("native");
    expect(FakeWorkletNode.created).toHaveLength(0);
    lim.dispose();
  });

  it("ignores module completion after the live timeout or disposal", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const late = (ms: number) => () => new Promise<void>((r) => setTimeout(r, ms));
    const slow = new FakeContext();
    slow.state = "running";
    slow.addModule.mockImplementation(late(1200));
    const lim = new Limiter(asAc(slow));
    await vi.advanceTimersByTimeAsync(LIMITER_LIVE_TIMEOUT_MS + 1);
    await expect(lim.ready).resolves.toBe("native");
    expect(lim.mode).toBe("native");
    slow.currentTime = 2;
    await vi.advanceTimersByTimeAsync(500);
    expect(lim.mode).toBe("native");
    expect(FakeWorkletNode.created).toHaveLength(0);
    lim.dispose();
    const gone = new FakeContext();
    gone.addModule.mockImplementation(late(300));
    const dead = new Limiter(asAc(gone));
    dead.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(dead.mode).toBe("native");
    expect(FakeWorkletNode.created).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("swaps in place before an offline render starts (t = 0): no stray gain on either branch", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const ac = new FakeContext();
    const lim = new Limiter(asAc(ac), { waitForWorklet: true });
    const [nativeGain, workletGain] = ac.ofKind("gain").slice(3);
    nativeGain!.gain.setValueAtTime(0.5, 0.01); // a stray event that must not survive the swap
    await lim.ready;
    expect(nativeGain!.gain.value).toBe(0);
    expect(workletGain!.gain.value).toBe(1);
    expect(nativeGain!.gain.events).toEqual([{ type: "set", v: 0, t: 0 }]);
    expect(workletGain!.gain.events).toEqual([{ type: "set", v: 1, t: 0 }]);
    for (const t of [0, 0.01, 1]) expect(nativeGain!.gain.at(t) + workletGain!.gain.at(t)).toBe(1);
  });
});

describe("duck scheduler", () => {
  it("clamps depth, attack and release", () => {
    const d = new DuckScheduler();
    d.schedule({ from: 0, until: 0, depthDb: -30, attack: 0.001, release: 0.01 });
    expect(d.valueAt(DUCK_MIN_ATTACK)).toBeCloseTo(dbToGain(-9), 12);
    expect(d.valueAt(DUCK_MIN_ATTACK + DUCK_MIN_RELEASE)).toBe(1);
    expect(d.valueAt(DUCK_MIN_ATTACK + DUCK_MIN_RELEASE - 0.01)).toBeLessThan(1);
  });

  it("emits exact deepest-wins breakpoints, including ramp crossings", () => {
    const d = new DuckScheduler();
    d.schedule({ from: 0, until: 0.5, depthDb: -4, attack: 0.12, release: 6 });
    d.schedule({ from: 1, until: 1.2, depthDb: -6, attack: 0.06, release: 1.8 });
    d.schedule({ from: 1.1, until: 2, depthDb: -3, attack: 0.25, release: 1.5 });
    const pts = d.envelopePoints(0, 8);
    expect(pts[0]!.t).toBe(0);
    expect(pts[pts.length - 1]!.t).toBe(8);
    let worst = 0;
    for (let t = 0; t <= 8; t += 0.0007) {
      let i = 0;
      while (i < pts.length - 2 && pts[i + 1]!.t < t) i++;
      const a = pts[i]!, b = pts[i + 1]!;
      const lin = a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
      worst = Math.max(worst, Math.abs(lin - d.valueAt(t)));
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it("is continuous under overlap and across a re-schedule splice (|Δgain| < 1e-3 per 0.1 ms)", () => {
    const d = new DuckScheduler();
    const p = new FakeParam(1);
    d.schedule({ from: 0.1, until: 0.4, ...DUCK_TABLE.bonsho, depthDb: DUCK_TABLE.bonsho.musicDb });
    d.apply(p, 0, 0.02, 7);
    // a near thunder lands mid-release; re-apply from now + 20 ms
    d.schedule({ from: 1.0, until: 1.3, ...DUCK_TABLE.nearThunder, depthDb: DUCK_TABLE.nearThunder.musicDb });
    d.apply(p, 0.9, 0.92, 7);
    let prev = p.at(0);
    let maxStep = 0;
    let maxErr = 0;
    for (let t = 0.0001; t < 8; t += 0.0001) {
      const v = p.at(t);
      const step = Math.abs(v - prev);
      if (step > maxStep || !Number.isFinite(step)) maxStep = step;
      prev = v;
      if (t > 0.03) {
        const err = Math.abs(v - d.valueAt(t));
        if (err > maxErr || !Number.isFinite(err)) maxErr = err;
      }
    }
    expect(maxErr).toBeLessThan(1e-6);
    expect(maxStep).toBeLessThan(1e-3);
    // the splice is a linear ramp (no setValueAtTime jump) when t0 is in the future
    expect(p.events.filter((e) => e.type === "set")).toHaveLength(0);
  });

  it("prunes only the ducks that have fully released", () => {
    const d = new DuckScheduler();
    d.schedule({ from: 100, until: 110, depthDb: -3, attack: 1, release: 2 });
    d.schedule({ from: 105, until: 108, depthDb: -6, attack: 0.1, release: 1 });
    d.prune(110);
    expect(d.count).toBe(1); // the first is still releasing (to 112)
    expect(d.valueAt(110)).toBeCloseTo(dbToGain(-3), 12);
    d.prune(200);
    expect(d.count).toBe(0);
  });
});

describe("cue governor", () => {
  it("coalesces bursts within 180 ms into one cue with saturating density", () => {
    const g = new CueGovernor();
    for (let i = 0; i < 5; i++) g.submit({ kind: "mint", tier: "world", at: 10 + i * 0.03 });
    expect(g.drain(10.1)).toEqual([]);
    const [c] = g.drain(10.2);
    expect(c!.count).toBe(5);
    expect(c!.density).toBeCloseTo(1 - Math.exp(-5 / 3), 12);
    expect(coalescedDensity(1, 0.6)).toBeCloseTo(0.6 * (1 - Math.exp(-1 / 3)), 12);
  });

  it("enforces cooldowns, priorities, TTLs, the voice cap, resume flush and reduced motion", () => {
    const g = new CueGovernor();
    g.submit({ kind: "foghorn", tier: "ceremonial", at: 0 });
    expect(g.drain(0.2)).toHaveLength(1);
    expect(g.submit({ kind: "foghorn", tier: "ceremonial", at: 25 })).toBe(false);
    expect(g.submit({ kind: "foghorn", tier: "ceremonial", at: 25.3 })).toBe(true); // just under its own 26–32 s
    g.submit({ kind: "gull", tier: "scenery", at: 25.3 });
    g.submit({ kind: "audition", tier: "ui", at: 25.45 });
    const out = g.drain(25.5);
    expect(out.map((c) => c.kind)).toEqual(["foghorn", "gull", "audition"]);
    expect(g.submit({ kind: "audition", tier: "ui", at: 27.7 })).toBe(false); // outlasts its 2 s sample
    expect(g.submit({ kind: "audition", tier: "ui", at: 27.8 })).toBe(true);
    g.drain(27.8);
    // staleness: a world cue drained 1.6 s late is dropped; a ui cue after 150 ms too
    g.submit({ kind: "hull", tier: "world", at: 100 });
    g.submit({ kind: "brush", tier: "ui", at: 101.5 });
    expect(g.drain(101.7)).toEqual([]);
    // cap: only as many as free voices
    for (const k of ["a", "b", "c"]) g.submit({ kind: k, tier: "world", at: 200 });
    expect(g.drain(200.2, 2)).toHaveLength(2);
    // resume flush drops the backlog and anything stamped before the resume
    g.submit({ kind: "burn", tier: "world", at: 300 });
    expect(g.flush(301)).toBeGreaterThanOrEqual(1);
    expect(g.submit({ kind: "burn", tier: "world", at: 300.5 })).toBe(false);
    const r = new CueGovernor({ reduced: true });
    expect(r.submit({ kind: "swish", tier: "scenery", at: 0, motionDerived: true })).toBe(false);
    expect(r.submit({ kind: "bell", tier: "world", at: 0 })).toBe(true);
    expect(new CueGovernor({ voiceCap: 99 }).voiceCap).toBe(VOICE_CAP);
  });

  it("turning reduced motion on discards the motion sweeps already pending, keeping the rest", () => {
    const g = new CueGovernor();
    g.submit({ kind: "swish", tier: "scenery", at: 0, motionDerived: true });
    g.submit({ kind: "bell", tier: "world", at: 0 });
    expect(g.pending).toBe(2);
    g.setReduced(true);
    expect(g.pending).toBe(1);
    expect(g.drain(0.2).map((c) => c.kind)).toEqual(["bell"]);
  });
});

describe("voice pool", () => {
  const ac = new FakeContext();
  const voiceSpec = (lane: keyof typeof VOICE_LANES, priority: number, startedAt: number) => {
    const source = ac.createBufferSource();
    const gainNode = ac.createGain();
    const filt = ac.createBiquadFilter();
    return {
      lane, priority, startedAt, expectedEnd: startedAt + 5,
      gainNode: gainNode as unknown as GainNode,
      nodes: [source, filt] as unknown as AudioNode[],
      source: source as unknown as AudioScheduledSourceNode,
    };
  };

  it("never exceeds 32 voices or a lane budget; steals lowest-priority oldest with a 30 ms fade", () => {
    let now = 0;
    const pool = new VoicePool(() => now);
    for (let i = 0; i < VOICE_LANES.music; i++) expect(pool.admit(voiceSpec("music", 1, i))).not.toBeNull();
    const firstMusic = pool.voices()[0]!;
    now = 10;
    const extra = pool.admit(voiceSpec("music", 1, 10));
    expect(extra).not.toBeNull();
    expect(pool.laneCount("music")).toBe(VOICE_LANES.music);
    expect(pool.voices()).not.toContain(firstMusic);
    expect(fakeParam(firstMusic.gainNode.gain).last()).toEqual({ type: "lin", v: 0, t: 10.03 });
    // fill everything
    for (let i = 0; i < VOICE_LANES.world; i++) pool.admit(voiceSpec("world", 2, 20 + i));
    for (let i = 0; i < VOICE_LANES.ui; i++) pool.admit(voiceSpec("ui", 0, 20 + i));
    for (let i = 0; i < VOICE_LANES.ceremonial; i++) pool.admit(voiceSpec("ceremonial", 3, 20 + i));
    expect(pool.size).toBe(VOICE_CAP);
    // a ceremonial cue steals globally from the lowest priority (ui)
    const cer = pool.admit(voiceSpec("ceremonial", 3, 30));
    expect(cer).not.toBeNull();
    expect(pool.size).toBe(VOICE_CAP);
    expect(pool.laneCount("ui")).toBe(VOICE_LANES.ui - 1);
    // a low-priority ui voice cannot steal a world voice
    pool.admit(voiceSpec("ui", 0, 31));
    expect(pool.admit(voiceSpec("world", -1, 32))).toBeNull();
    expect(pool.size).toBeLessThanOrEqual(VOICE_CAP);
  });

  it("ceremonial borrows idle music/world capacity", () => {
    const pool = new VoicePool(() => 0);
    for (let i = 0; i < VOICE_LANES.ceremonial + 2; i++) expect(pool.admit(voiceSpec("ceremonial", 3, i))).not.toBeNull();
    expect(pool.laneCount("ceremonial")).toBe(VOICE_LANES.ceremonial + 2);
  });

  it("disconnects every node on onended, and the watchdog sweeps strays past expectedEnd + 2 s", () => {
    let now = 0;
    const pool = new VoicePool(() => now);
    const spec = voiceSpec("world", 2, 0);
    const v = pool.admit(spec)!;
    fakeNode(spec.source).onended!();
    expect(v.released).toBe(true);
    expect(pool.size).toBe(0);
    for (const n of [...spec.nodes, spec.gainNode]) expect(fakeNode(n).disconnects).toBeGreaterThan(0);
    const stray = voiceSpec("world", 2, 0);
    const s = pool.admit(stray)!;
    now = 6.9;
    expect(pool.sweep()).toBe(0);
    now = 7.1;
    expect(pool.sweep()).toBe(1);
    expect(s.released).toBe(true);
    const a = pool.admit(voiceSpec("music", 1, 8))!;
    pool.admit(voiceSpec("world", 2, 8));
    expect(pool.retractLanes(["music"], 0.5)).toBe(1);
    expect(pool.laneCount("music")).toBe(0);
    expect(pool.retiringCount).toBe(1);
    expect(fakeNode(a.source).stopped).toBeCloseTo(7.1 + 0.505, 9);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("graph", () => {
  const build = (opts: Parameters<typeof createAudioGraph>[1] = {}) => {
    const ac = new FakeContext(8000);
    const g = createAudioGraph(asAc(ac), { manual: true, ...opts });
    return { ac, g, n: g.nodes as unknown as Record<string, FakeNode> };
  };

  it("takes every Air send post-EQ/duck/balance from the bus fader; the UI bus stays dry and unducked", () => {
    const { g, n } = build();
    const airIn = fakeNode(g.air!.input);
    expect(n.ambienceFader!.targets()).toEqual([n.masterSum, n.ambienceAirSend]);
    expect(n.musicFader!.targets()).toEqual([n.masterSum, n.musicAirSend]);
    expect([n.musicAirSend!.gain.value, n.ambienceAirSend!.gain.value, n.cueAirSend!.gain.value]).toEqual([0.65, 0.14, 0.4]);
    expect(n.worldCueFader!.targets()).toEqual([n.masterSum, n.cueAirSend]);
    for (const s of ["ambienceAirSend", "musicAirSend", "cueAirSend"]) expect(n[s]!.targets()).toEqual([airIn]);
    expect(n.uiFoleyFader!.targets()).toEqual([n.masterSum]);
    expect(fakeNode(g.input.ui).targets()).toEqual([n.uiHpf]);
    expect(n.uiHpf!.targets()).toEqual([n.uiFoleyFader]);
    expect(n.duckA!.targets()).toEqual([n.ambienceFader]);
    expect(n.duckM!.targets()).toEqual([n.musicFader]);
    expect(fakeNode(g.air!.output).targets()).toEqual([n.masterSum]);
  });

  it("routes independent layer sends, high-passes bass wet only and mirrors all bus automation", () => {
    const { g, n } = build({ balance: "music" });
    const layers = g.input.musicLayers;
    const wetChain = [n.musicWetIn!, n.musicWetShelf!, n.musicWetVeil!, n.musicWetAttn!, n.musicWetDuck!, n.musicWetFader!, fakeNode(g.input.air)];
    for (let i = 1; i < wetChain.length; i++) expect(wetChain[i - 1]!.targets()).toEqual([wetChain[i]]);
    for (const name of ["pad", "lead", "accomp", "bass"] as const) {
      const [dry, wet] = fakeNode(layers[name]).targets();
      expect(dry!.gain.value).toBe(MUSIC_LAYER_SENDS[name].dry);
      expect(wet!.gain.value).toBe(MUSIC_LAYER_SENDS[name].wet);
      const [input, subtract] = dry!.targets();
      expect(input).toBe(g.input.music);
      expect(subtract!.gain.value).toBe(-AIR_SENDS.music);
      expect(subtract!.gain.value).toBe(-n.musicAirSend!.gain.value);
      expect(subtract!.targets()).toEqual([n.musicWetIn]);
      if (name === "bass") {
        const hp = wet!.targets()[0]!;
        expect([hp.type, hp.frequency.value, hp.Q.value]).toEqual(["highpass", 180, BUTTERWORTH_Q_DB]);
        expect(hp.targets()).toEqual([n.musicWetIn]);
      } else expect(wet!.targets()).toEqual([n.musicWetIn]);
    }
    g.setBalance("sea", 1);
    g.setAttention(0.4, 2);
    g.setMood({ night: 0.8, fog: 0.6, rain: 0.1, stale: 1 }, 3);
    g.duck("nearThunder", 2);
    g.duck("bonsho", 2.1);
    for (const [dry, wet] of [
      [n.musicVeil!.frequency, n.musicWetVeil!.frequency], [n.attnTrim!.gain, n.musicWetAttn!.gain],
      [n.duckM!.gain, n.musicWetDuck!.gain], [n.musicFader!.gain, n.musicWetFader!.gain],
    ] as const) {
      expect(wet.value).toBe(dry.value);
      expect(wet.events.length).toBeGreaterThan(0);
      expect(wet.events).toEqual(dry.events);
    }
    g.dispose();
    for (const node of [...Object.values(layers), ...wetChain]) expect(fakeNode(node).targets()).toEqual([]);
  });

  it("builds the ambience and music EQ chains to spec", () => {
    const { g, n } = build();
    expect(fakeNode(g.input.ambience).targets()).toEqual([n.ambHpf]);
    expect([n.ambHpf!.type, n.ambHpf!.frequency.value, n.ambHpf!.Q.value]).toEqual(["highpass", 45, BUTTERWORTH_Q_DB]);
    expect(n.ambHpf!.targets()).toEqual([n.pocket]);
    expect([n.pocket!.type, n.pocket!.frequency.value, n.pocket!.Q.value, n.pocket!.gain.value]).toEqual(["peaking", 561, 1.02, -4]);
    expect(n.pocket!.targets()).toEqual([n.fatigue]);
    expect([n.fatigue!.frequency.value, n.fatigue!.Q.value, n.fatigue!.gain.value]).toEqual([3350, 1.68, -3]);
    expect(n.fatigue!.targets()).toEqual([n.snowShelf]);
    expect([n.snowShelf!.type, n.snowShelf!.frequency.value]).toEqual(["highshelf", 2500]);
    expect(n.snowShelf!.targets()).toEqual([n.ambVeil]);
    expect(n.ambVeil!.targets()).toEqual([n.duckA]);
    expect(fakeNode(g.input.music).targets()).toEqual([n.musicShelf]);
    expect([n.musicShelf!.type, n.musicShelf!.frequency.value, n.musicShelf!.gain.value]).toEqual(["lowshelf", 160, 0]);
    expect(n.musicShelf!.targets()).toEqual([n.musicVeil]);
    expect(n.musicVeil!.targets()).toEqual([n.attnTrim]);
    expect(n.attnTrim!.targets()).toEqual([n.duckM]);
    expect([n.uiHpf!.frequency.value, n.uiHpf!.Q.value]).toEqual([120, BUTTERWORTH_Q_DB]);
    g.setSnow(1, 0);
    expect(n.snowShelf!.gain.last()!.v).toBe(-11);
    g.setPocket(1, 0);
    expect(n.pocket!.gain.last()!.v).toBe(-7);
  });

  it("chains masterSum → OutputStage → Limiter → userVolume (unity by default) → fadeGate → destination", () => {
    const { ac, g, n } = build();
    expect(n.masterSum!.targets()).toEqual([fakeNode(g.output.input)]);
    expect(fakeNode(g.output.output).targets()).toEqual([fakeNode(g.limiter.input)]);
    expect(fakeNode(g.limiter.output).targets()).toEqual([n.userVolume]);
    expect(n.userVolume!.gain.value).toBe(1);
    expect(n.userVolume!.targets()).toEqual([n.fadeGate]);
    expect(n.fadeGate!.targets()).toEqual([ac.destination]);
    expect(build({ destination: null }).n.fadeGate!.targets()).toEqual([]);
    expect(db(build({ volumeStep: 9 }).n.userVolume!.gain.value)).toBeCloseTo(-3.6, 9);
  });

  it("balance moves the bus faders; ducks land on duckM/duckA only; the veil follows fog and staleness", () => {
    const { g, n } = build({ balance: "music" });
    expect(db(n.musicFader!.gain.value)).toBeCloseTo(2.5, 9);
    g.setBalance("sea", 1);
    expect(db(n.ambienceFader!.gain.last()!.v)).toBeCloseTo(2, 9);
    g.duck("nearThunder", 2);
    expect(Math.min(...n.duckA!.gain.events.map((e) => e.v))).toBeCloseTo(dbToGain(-4), 9);
    expect(Math.min(...n.duckM!.gain.events.map((e) => e.v))).toBeCloseTo(dbToGain(-6), 9);
    expect(n.uiFoleyFader!.gain.events).toHaveLength(0);
    expect(veilHz(0, 0, 48000)).toBe(22000);
    expect(veilHz(0.2, 0, 48000)).toBe(22000);
    expect(veilHz(0.4, 0, 48000)).toBeCloseTo(3200, 6);
    expect(veilHz(1, 0, 48000)).toBeCloseTo(2200, 6);
    expect(veilHz(0, 1, 48000)).toBeCloseTo(3200, 6);
    for (let f = 0; f < 1; f += 0.001) expect(Math.abs(Math.log(veilHz(f + 0.001, 0, 48000) / veilHz(f, 0, 48000)))).toBeLessThan(0.05);
    g.setMood({ night: 0, fog: 0.7, rain: 0 }, 3);
    expect(n.ambVeil!.frequency.last()!.v).toBeLessThan(3200);
    expect(n.musicVeil!.frequency.last()!.v).toBe(n.ambVeil!.frequency.last()!.v);
  });

  it("exposes five post-fader stereo taps and wires them into a 10-channel stem probe", () => {
    const { ac, g, n } = build({ destination: null });
    expect(g.taps.master).toBe(g.nodes.fadeGate);
    expect(g.taps.music).toBe(g.nodes.musicFader);
    expect(g.taps.ambience).toBe(g.nodes.ambienceFader);
    expect(g.taps.cue).toBe(g.nodes.worldCueFader);
    expect(g.taps.air).toBe(g.air!.output);
    const probe = wireStemProbe(asAc(ac), g.taps);
    // ten discrete channels at the destination: never a "speakers" down/up-mix of the stems
    expect(ac.destination.channelCount).toBe(10);
    expect(ac.destination.channelCountMode).toBe("explicit");
    expect(ac.destination.channelInterpretation).toBe("discrete");
    const merger = ac.ofKind("merger10")[0]!;
    expect(merger.targets()).toEqual([ac.destination]);
    const splitters = ac.ofKind("splitter2").slice(-5);
    STEM_ORDER.forEach((name, i) => {
      expect(fakeNode(g.taps[name]).targets()).toContain(splitters[i]);
      expect(splitters[i]!.edges.map((e) => [e.out, e.inp])).toEqual([[0, 2 * i], [1, 2 * i + 1]]);
    });
    expect(n.fadeGate!.targets()).toEqual([splitters[0]]);
    probe.dispose();
    g.dispose();
  });

  it("a duck asked for 'now' starts at the splice: no step at now, |Δgain| < 1e-3 per 0.1 ms after", () => {
    for (const second of [false, true]) {
      const { ac, g, n } = build();
      ac.currentTime = 5;
      if (second) { g.duck("nearThunder", 5); ac.currentTime = 5.05; } // re-duck mid-attack of the first
      const now = ac.currentTime;
      const param = n.duckM!.gain;
      const before = param.at(now);
      g.duck("nearThunder", now);
      expect(Math.abs(param.at(now) - before)).toBeLessThan(1e-3);
      let prev = param.at(now);
      let maxStep = 0;
      for (let t = now; t <= now + 3; t += 1e-4) {
        const v = param.at(t);
        const step = Math.abs(v - prev);
        if (step > maxStep || !Number.isFinite(step)) maxStep = step;
        prev = v;
      }
      expect(maxStep).toBeLessThan(1e-3);
      // a fresh duck lands at the splice, not before it
      if (!second) expect(param.at(now + DUCK_SPLICE_SEC)).toBeCloseTo(before, 9);
      expect(Math.min(...param.events.map((e) => e.v))).toBeCloseTo(dbToGain(-6), 9);
    }
  });

  it("keeps only the last minute of released ducks in the scheduler during long stays", () => {
    const { ac, g } = build({ skipAir: true });
    for (let t = 0; t < 10800; t += 30) {
      ac.currentTime = t;
      g.duck("nearThunder", t);
    }
    expect(g.duckers.music.count).toBe(3);
    expect(g.duckers.ambience.count).toBe(3);
    g.dispose();
  });

  it("rejoins the startup ramp after a limiter dip without moving the unity deadline", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const { ac, g, n } = build({ waitForWorklet: true });
    await g.limiterReady;
    g.rampGate(0.01, 10, 2);
    ac.currentTime = 4;
    FakeWorkletNode.created.find((node) => node.kind === `worklet:${LIMITER_PROCESSOR_NAME}`)!.onprocessorerror!();
    const [hold, dip, rise, end] = n.fadeGate!.gain.events.slice(-4);
    expect(hold!.v).toBeCloseTo(0.01 ** 0.8, 10);
    expect(dip).toEqual({ type: "lin", v: 0, t: 4 + FALLBACK_DIP_SEC });
    expect(rise).toMatchObject({ type: "lin", t: 4 + FALLBACK_RISE_SEC });
    expect(rise!.v).toBeCloseTo(0.01 ** (1 - (2 + FALLBACK_RISE_SEC) / 10), 10);
    expect(end).toEqual({ type: "exp", v: 1, t: 12 });
    g.dispose();
  });

  it("a limiter fault dips the gate over 5 ms and restores its intended level (never unity during a fade-out)", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    for (const intended of [0, 1] as const) {
      FakeWorkletNode.created = [];
      const { ac, g, n } = build({ waitForWorklet: true });
      ac.state = "running";
      await g.limiterReady;
      ac.currentTime = 4;
      g.rampGate(0.01, 10, 3);
      if (intended === 0) g.fadeOut(0.4, 4); else g.holdGate(0.2, 1);
      expect(g.gateTarget).toBe(intended);
      ac.currentTime = 4.1;
      const gate = n.fadeGate!.gain;
      FakeWorkletNode.created.find((node) => node.kind === `worklet:${LIMITER_PROCESSOR_NAME}`)!.onprocessorerror!();
      // it holds the gate where its automation has it by now (a browser's `value` can lag a frame), never a step to 0
      const held = gate.events.find((e) => e.type === "set" && e.t === 4.1)!.v;
      expect(held).toBeCloseTo(intended === 0 ? 0.01 ** 0.9 * 0.75 : 0.2, 6);
      expect(gate.events.slice(-2)).toEqual([
        { type: "lin", v: 0, t: 4.1 + FALLBACK_DIP_SEC },
        { type: "lin", v: intended, t: 4.1 + FALLBACK_RISE_SEC },
      ]);
      g.dispose();
    }
  });

  it("passes pause through to the Air's bake", async () => {
    vi.useFakeTimers();
    const { g } = build({ manual: false });
    await g.limiterReady; // (its 800 ms race timer is gone once the module answers)
    expect(vi.getTimerCount()).toBe(1);
    g.setPaused(true);
    expect(vi.getTimerCount()).toBe(0);
    g.setPaused(false);
    expect(vi.getTimerCount()).toBe(1);
    g.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("skipAir builds a dry graph", () => {
    const { g, n } = build({ skipAir: true });
    expect(g.air).toBeNull();
    expect(n.musicWetIn).toBeNull();
    for (const node of Object.values(g.input.musicLayers)) expect(fakeNode(node).targets()).toHaveLength(1);
    expect(g.bytes).toBe(0);
    expect(n.musicFader!.targets()).toEqual([n.masterSum]);
    expect(g.input.air).toBeNull();
  });

  it("exposes the live Air's input as input.air (a cue's direct wet send), null when the Air is bypassed", () => {
    const { g } = build();
    expect(g.input.air).toBe(g.air!.input);
    const ac = new FakeContext(8000);
    (ac as unknown as { createConvolver?: unknown }).createConvolver = undefined;
    const bypassed = createAudioGraph(asAc(ac), { manual: true });
    expect(bypassed.air!.bypassed).toBe(true);
    expect(bypassed.input.air).toBeNull();
  });
});

describe("audio core", () => {
  it("bundles the engine under the 12 MiB PCM budget and disposes cleanly", async () => {
    const ac = new FakeContext(48000);
    const core = createHarbourAudio(asAc(ac), { noise: "sync", manual: true });
    await core.noiseReady;
    expect(core.bytes).toBe(core.graph.bytes + NOISE_POOL_BYTES);
    expect(core.graph.bytes).toBe(1_843_200);
    expect(core.bytes).toBeLessThan(PCM_BUDGET_BYTES);
    expect(UI_GRAIN_BYTES).toBe(foleyGrain(asAc(ac)).length * 4);
    const free = PCM_BUDGET_BYTES - core.graph.bytes - NOISE_POOL_BYTES - UI_GRAIN_BYTES;
    expect(core.reserveExternal("probe", free + 1)).toBe(false);
    expect(core.reserveExternal("probe", free)).toBe(true);
    core.releaseExternal("probe");
    await expect(core.limiterReady).resolves.toBe("native"); // no AudioWorkletNode global in Node
    expect(core.limiterMode).toBe("native");
    core.trim();
    core.dispose();
    expect(core.bytes).toBe(core.graph.bytes);
    expect(core.noisePool).toBeNull();
  });

  it("reports the active reverb and leaves capacity for a late fallback with a full ledger", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const core = createHarbourAudio(asAc(new FakeContext(8000)), { noise: "none", manual: true });
    await Promise.all([core.airReady, core.limiterReady]);
    expect(core.airMode).toBe("worklet");
    expect(core.bytes).toBe(fdnAirBytes(8000));
    expect(core.reserveExternal("clips", PCM_BUDGET_BYTES - core.graph.air!.nativeBytes - UI_GRAIN_BYTES)).toBe(true);
    FakeWorkletNode.created.find((n) => n.kind === `worklet:${REVERB_PROCESSOR_NAME}`)!.onprocessorerror!();
    expect(core.airMode).toBe("native");
    expect(core.bytes + UI_GRAIN_BYTES).toBe(PCM_BUDGET_BYTES);
    core.dispose();
  });

  it("reserves the larger Air footprint at 192 kHz and refuses even one byte over the PCM ceiling", async () => {
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const core = createHarbourAudio(asAc(new FakeContext(192000)), { noise: "sync", manual: true, waitForWorklet: true });
    await Promise.all([core.airReady, core.limiterReady]);
    expect(core.airMode).toBe("worklet");
    const air = Math.max(core.graph.bytes, core.graph.air?.nativeBytes ?? 0);
    expect(air).toBeGreaterThan(core.graph.bytes);
    const capacity = PCM_BUDGET_BYTES - air - NOISE_POOL_BYTES - UI_GRAIN_BYTES;
    const key = Symbol("hybrid-pcm");
    expect(core.reserveExternal(key, capacity)).toBe(true);
    expect(core.reserveExternal(key, capacity + 1)).toBe(false);
    expect(core.reserveExternal("other", 1)).toBe(false);
    FakeWorkletNode.created.find((n) => n.kind === `worklet:${REVERB_PROCESSOR_NAME}`)!.onprocessorerror!();
    expect(core.bytes + UI_GRAIN_BYTES).toBe(PCM_BUDGET_BYTES);
    core.releaseExternal(key);
    expect(core.reserveExternal("other", capacity)).toBe(true);
    core.dispose();
  });

  it("shares one hard PCM budget between clips, samples and external reservations", () => {
    const ac = asAc(new FakeContext());
    const core = createHarbourAudio(ac, { noise: "none", manual: true, skipAir: true });
    const clips = new ClipBank(ac, 1, { ledger: core });
    const capacity = PCM_BUDGET_BYTES - 2560;
    expect(core.reserveExternal("hybrid", capacity - 120)).toBe(true);
    expect(core.reserveExternal("sample", 40)).toBe(true);
    clips["store"]("lap", 0, ac.createBuffer(1, 20, 48000));
    expect(core.bytes).toBe(capacity);
    expect(core.reserveExternal("hybrid", capacity)).toBe(false);
    expect(core.reserveExternal("other", -4)).toBe(false);
    expect(core.reserveExternal("sample", 44)).toBe(false);
    clips["store"]("lap", 0, ac.createBuffer(1, 21, 48000));
    expect(clips.bytes).toBe(80);
    expect(core.bytes).toBe(capacity);
    core.releaseExternal("hybrid");
    core.releaseExternal("hybrid");
    expect(core.bytes).toBe(120);
    clips.dispose();
    expect(core.bytes).toBe(40);
    core.dispose();
    expect(core.bytes).toBe(0);
    expect(core.reserveExternal("late", 4)).toBe(false);
  });

  it("shares ONE voice pool and governor, with the caller's lane shares", () => {
    const lanes = { music: 0, world: 13, ui: 2, ceremonial: 5 } as const;
    const core = createHarbourAudio(asAc(new FakeContext(8000)), { noise: "none", manual: true, voiceLanes: lanes });
    expect(core.voices.lanes).toBe(lanes);
    expect(core.voices.cap).toBe(VOICE_CAP);
    core.governor.submit({ kind: "foghorn", tier: "ceremonial", at: 0 });
    expect(core.governor.drain(1)).toHaveLength(1);
    expect(core.governor.submit({ kind: "foghorn", tier: "ceremonial", at: 26 })).toBe(true);
    core.dispose();
  });

  it("caps world voice borrowing at 8 idle music seats (13 total when music is off)", () => {
    const ac = new FakeContext(8000);
    const core = createHarbourAudio(asAc(ac), { noise: "none", manual: true, skipAir: true });
    for (let i = 0; i < 20; i++) {
      core.voices.admit({
        lane: "world", priority: 1, startedAt: i, expectedEnd: 100,
        gainNode: asAc(ac).createGain(), nodes: [],
      });
    }
    expect(core.voices.laneCount("world")).toBe(13);
    core.dispose();
  });

  it("slices the noise pool off the gesture, stops slicing while paused, and resolves null if disposed mid-build", async () => {
    vi.useFakeTimers();
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 1)); // every check costs 1 ms
    const core = createHarbourAudio(asAc(new FakeContext(8000)), { noise: "sliced", manual: true });
    expect(core.noiseSlices).toBe(0); // nothing runs inside the call that built it
    await vi.advanceTimersToNextTimerAsync();
    await vi.advanceTimersToNextTimerAsync();
    const ran = core.noiseSlices;
    expect(ran).toBeGreaterThanOrEqual(1);
    core.pause();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(core.noiseSlices).toBe(ran);
    core.resume();
    let done: unknown = "pending";
    void core.noiseReady.then((p) => { done = p; });
    for (let i = 0; i < 100_000 && done === "pending"; i++) await vi.advanceTimersToNextTimerAsync();
    expect(done).not.toBeNull();
    expect(core.noisePool).not.toBeNull();
    core.dispose();
    // disposed mid-build: anyone awaiting the pool gets null, never a hang
    const torn = createHarbourAudio(asAc(new FakeContext(8000)), { noise: "sliced", manual: true });
    await vi.advanceTimersToNextTimerAsync();
    torn.pause();
    torn.dispose();
    await expect(torn.noiseReady).resolves.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("playback safety: no timer, no NaN, no silent failure", () => {
  const bridge = async () => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const ac = new FakeContext();
    ac.state = "running";
    const lim = new Limiter(asAc(ac));
    await lim.ready;
    return { ac, lim, comp: ac.ofKind("compressor")[0]! };
  };

  it("the limiter's swap poll rests while paused or on a stopped clock, and finishes once the clock moves again", async () => {
    const { ac, lim, comp } = await bridge();
    expect(vi.getTimerCount()).toBe(1);
    lim.setPaused(true);
    expect(vi.getTimerCount()).toBe(0);
    lim.setPaused(false);
    expect(vi.getTimerCount()).toBe(1);
    ac.state = "suspended"; // frozen before the 50 ms fade is over, without a pause
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.getTimerCount()).toBe(0);
    expect(fakeNode(lim.input).targets()).toContain(comp);
    ac.state = "running";
    ac.currentTime = 1;
    lim.setPaused(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(fakeNode(lim.input).targets()).not.toContain(comp);
    expect(vi.getTimerCount()).toBe(0);
    lim.dispose();
  });

  it("disposal clears the 800 ms boot timer and the swap poll at once", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const slow = new FakeContext();
    slow.addModule.mockImplementation(() => new Promise(() => {}));
    const lim = new Limiter(asAc(slow));
    expect(vi.getTimerCount()).toBe(1);
    lim.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await expect(lim.ready).resolves.toBe("native");
    const live = await bridge();
    live.lim.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a worklet that cannot be wired leaves the native branch at unity", async () => {
    vi.stubGlobal("AudioWorkletNode", class extends FakeWorkletNode { override connect(): never { throw new Error("no"); } });
    const ac = new FakeContext();
    const lim = new Limiter(asAc(ac), { waitForWorklet: true });
    await expect(lim.ready).resolves.toBe("native");
    const [nativeGain, workletGain] = ac.ofKind("gain").slice(3);
    expect([nativeGain!.gain.last()!.v, workletGain!.gain.last()!.v]).toEqual([1, 0]);
    lim.dispose();
  });

  it("a noise pool that cannot allocate settles as null instead of hanging", async () => {
    vi.useFakeTimers();
    const ac = new FakeContext(8000);
    const core = createHarbourAudio(asAc(ac), { noise: "sliced", manual: true });
    ac.createBuffer = () => { throw new RangeError("out of memory"); };
    let done: unknown = "pending";
    void core.noiseReady.then((p) => { done = p; });
    for (let i = 0; i < 100_000 && done === "pending" && vi.getTimerCount(); i++) await vi.advanceTimersToNextTimerAsync();
    await Promise.resolve();
    expect(done).toBeNull();
    core.dispose();
  });

  it("the Air's bake retries a refused buffer once, then plays dry without stranding the other lane", async () => {
    vi.useFakeTimers();
    const ac = new FakeContext(8000), make = ac.createBuffer.bind(ac);
    let refusals = 0;
    ac.createBuffer = () => { refusals++; throw new RangeError("out of memory"); };
    const air = new HarbourAir(asAc(ac));
    for (let i = 0; i < 20_000 && vi.getTimerCount(); i++) await vi.advanceTimersToNextTimerAsync();
    expect(refusals).toBe(2);
    expect(air.isBaked("day")).toBe(false);
    ac.createBuffer = make;
    air.setMood(1, 0, 0, 2);
    for (let i = 0; i < 20_000 && !air.isBaked("night") && vi.getTimerCount(); i++) await vi.advanceTimersToNextTimerAsync();
    expect(air.isBaked("night")).toBe(true);
    air.dispose();
  });

  it("no input that is not a number reaches an AudioParam", () => {
    const ac = new FakeContext(8000), g = createAudioGraph(asAc(ac), { manual: true });
    for (const bad of [NaN, Infinity, -Infinity]) {
      g.setAttention(bad); g.setVolumeStep(bad); g.rampGate(bad, 1, 0); g.holdGate(bad); g.duck("foghorn", bad, bad); g.duck("foghorn", 1, bad);
      g.air!.setMood(bad, bad, bad, 0);
      expect(Object.values(place({ pan: bad, distanceNorm: bad, f0Hz: bad })).filter((v) => typeof v === "number").every(Number.isFinite)).toBe(true);
      expect(airMoodX(bad, 0.5, 0)).toBeGreaterThanOrEqual(0.4);
      expect(veilHz(bad, 0, 48000)).toBeGreaterThan(0);
    }
    for (const n of ac.nodes) for (const p of [n.gain, n.frequency, n.Q, n.detune]) {
      expect(Number.isFinite(p.value), n.kind).toBe(true);
      for (const e of p.events) expect(Number.isFinite(e.v) && Number.isFinite(e.t), `${n.kind} ${JSON.stringify(e)}`).toBe(true);
    }
    g.dispose();
  });

  it("a voice admitted with a deadline that is not a number is still swept", () => {
    const ac = new FakeContext();
    let now = 5;
    const pool = new VoicePool(() => now), source = ac.createBufferSource();
    pool.admit({ lane: "world", priority: 1, startedAt: NaN, expectedEnd: NaN, gainNode: ac.createGain() as unknown as GainNode, nodes: [], source: source as unknown as AudioScheduledSourceNode });
    now = 8;
    expect(pool.sweep()).toBe(1);
    expect(pool.size).toBe(0);
  });

  it("the governor discards one kind, or everything, still waiting", () => {
    const governor = new CueGovernor(), ran: string[] = [];
    const ask = (kind: string, at: number) => governor.submit({ kind, tier: "world", at });
    const drain = (now: number) => { for (const c of governor.drain(now)) ran.push(c.kind); };
    ask("audition", 1); ask("bell", 1);
    governor.discardPending("audition");
    drain(1.3);
    expect(ran).toEqual(["bell"]);
    ask("mint", 2);
    governor.discardPending();
    drain(2.3);
    expect(ran).toEqual(["bell"]);
    // a cue that never sounded spent no cooldown
    ask("mint", 2.4);
    drain(2.7);
    expect(ran).toEqual(["bell", "mint"]);
  });
});
