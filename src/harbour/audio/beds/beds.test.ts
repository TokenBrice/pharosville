import { describe, expect, it } from "vitest";
import { sameSamples } from "../__fixtures__/pcm";
import { FOAM_STEREO_OFFSET_SEC } from "../engine/noise-pool";
import {
  CLIP_FIRST, CLIP_LAZY, CLIP_MONO, CLIP_PLAN, CLIP_RATE, CLIP_REFRESH, CLIP_SECONDS, CLIP_WARM, CONCH_A3, CONCH_D4,
  PURIFIED_SYNTHS, estimateClipBankBytes, renderClipNow, type PurifiedClipKind,
} from "../synth/clips";
import { LOOP_SEAM_SEC, NOISE_RMS, bakeNoiseLoop, feltMalletGain, limit, recursiveOsc, seal, type Clip } from "../synth/kit";
import {
  A2, A3, A4, BEAM_BREATH, BED_LUFS_TARGET, BED_SCENES, BRIGHT_VOICES, D2, D3, D4, D6, A6, DROPLET_RATE, DROPLET_SEC,
  FOGHORN_LU_OVER_FLOOR, HORN_LEVEL, LOW_PAN, ROUGH_SEA_LUFS_TARGET, ROUGH_SEA_SCENE, STALE_SCENE, bakeDroplets, bedLevels, bedPowers, createAudioBeds, estimateBedLufs,
  hornPower, voicePower, type BedInputs, type BedNoiseSet, type HeartScene,
} from "./audio-beds";
import { STONE_HZ, TIMBER_HZ, deckCreakHz, stoneHz } from "./audio-beds";

const KINDS = Object.keys(PURIFIED_SYNTHS) as PurifiedClipKind[];
const MiB = 1024 * 1024;

function stats(x: Float32Array) {
  let peak = 0, ss = 0, sum = 0;
  for (const v of x) { peak = Math.max(peak, Math.abs(v)); ss += v * v; sum += v; }
  return { peak, rms: Math.sqrt(ss / x.length), sum };
}
const clipCache = new Map<string, Clip>();
const renderFresh = (kind: PurifiedClipKind, seed: number) => renderClipNow(PURIFIED_SYNTHS[kind](seed, CLIP_RATE[kind]));
function render(kind: PurifiedClipKind, seed: number): Clip {
  const key = `${kind}:${seed}`;
  let clip = clipCache.get(key);
  if (!clip) { clip = renderFresh(kind, seed); clipCache.set(key, clip); }
  return clip;
}

/** Welch power spectrum (1024-point Hann frames, 50 % overlap). */
function spectrum(x: Float32Array): Float64Array {
  const N = 1024, p = new Float64Array(N / 2);
  const src = x.length >= N ? x : Float32Array.from({ length: N }, (_, i) => x[i] ?? 0);
  for (let o = 0; o + N <= src.length; o += N / 2) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = src[o + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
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
/** Energy above ~1.5 kHz (first difference ≈ a highpass) vs total, over [a, b) s. */
function brightness(x: Float32Array, sr: number, a: number, b: number): number {
  let hi = 0, all = 0;
  for (let i = Math.max(1, Math.floor(a * sr)); i < Math.min(x.length, b * sr); i++) { const d = x[i] - x[i - 1]; hi += d * d; all += x[i] * x[i]; }
  return hi / (all + 1e-12);
}
/** Autocorrelation pitch over [a, b) s, searched in [fLo, fHi] Hz (parabolic peak). */
function pitch(x: Float32Array, sr: number, a: number, b: number, fLo: number, fHi: number): number {
  const i0 = Math.floor(a * sr), i1 = Math.floor(b * sr);
  const ac = (lag: number) => { let s = 0; for (let i = i0; i + lag < i1; i++) s += x[i] * x[i + lag]; return s; };
  let best = 0, bestV = -Infinity;
  for (let lag = Math.floor(sr / fHi); lag <= Math.ceil(sr / fLo); lag++) { const v = ac(lag); if (v > bestV) { bestV = v; best = lag; } }
  const y0 = ac(best - 1), y2 = ac(best + 1), d = (y0 - y2) / (2 * (y0 - 2 * bestV + y2));
  return sr / (best + (Number.isFinite(d) ? d : 0));
}

describe("purified clip kit: the 23 grounded kinds", () => {
  it("is exactly the grounded palette, with every cut kind and unanchored object gone", () => {
    expect(KINDS.sort()).toEqual([
      "bell", "cicada", "conch", "crackle", "drip", "flap", "flick", "gull", "halyard", "lap", "latch", "mallet",
      "nightjar", "plover", "press", "reef", "rumble", "rustle", "shore", "swish", "thunder", "tolling", "unroll",
    ]);
    for (const cut of ["creak", "cricket", "crunch", "adze", "saw", "owl", "gun", "drizzle", "rain", "bird", "shishi-odoshi", "shishiodoshi", "furin", "fūrin", "uguisu"]) {
      expect(Object.prototype.hasOwnProperty.call(PURIFIED_SYNTHS, cut)).toBe(false);
    }
    for (const table of [CLIP_RATE, CLIP_PLAN, CLIP_SECONDS]) expect(Object.keys(table).sort()).toEqual([...KINDS].sort());
    for (const k of [...CLIP_FIRST, ...CLIP_REFRESH]) expect(CLIP_LAZY.has(k)).toBe(false);
    expect(CLIP_MONO.has("shore")).toBe(false);
    expect(CLIP_MONO.size).toBe(22);
  });

  it.each(KINDS)("%s: finite, below full scale, audible, silent at both ends, within its PCM ceiling", (kind) => {
    for (const seed of [1, 99, 4242]) {
      const c = render(kind, seed);
      expect(c.sr).toBe(CLIP_RATE[kind]);
      expect(c.L.length).toBe(c.R.length);
      expect(c.L.length).toBeLessThanOrEqual(Math.ceil(CLIP_SECONDS[kind] * CLIP_RATE[kind]));
      if (CLIP_MONO.has(kind)) expect(c.L).toBe(c.R);
      let monoSum = 0;
      for (const ch of [c.L, c.R]) {
        const s = stats(ch);
        monoSum += s.sum;
        expect(Number.isFinite(s.rms)).toBe(true);
        expect(s.peak).toBeLessThan(1);
        expect(s.rms).toBeGreaterThan(1e-4);
        expect(Math.abs(ch[0])).toBeLessThan(1e-3);
        expect(Math.abs(ch[ch.length - 1])).toBeLessThan(1e-3);
      }
      expect(Math.abs((monoSum * 0.5) / c.L.length)).toBeLessThan(2e-3);
    }
  });

  it.each(KINDS)("%s: deterministic per seed, distinct across seeds", (kind) => {
    const a = render(kind, 1), b = renderFresh(kind, 1), c = render(kind, 99), d = render(kind, 4242);
    expect(sameSamples(a.L, b.L)).toBe(true);
    expect(sameSamples(a.R, b.R)).toBe(true);
    expect(sameSamples(a.L, c.L)).toBe(false);
    expect(sameSamples(c.L, d.L)).toBe(false);
  });

  it("yields in slices (never one long synchronous render)", () => {
    for (const kind of ["shore", "tolling", "bell", "thunder"] as const) {
      const job = PURIFIED_SYNTHS[kind](7, CLIP_RATE[kind]);
      let yields = 0;
      while (!job.next().done) yields++;
      expect(yields).toBeGreaterThan(3);
    }
  });

  it("every kind warmed at once fits the 5.5 MiB clip ceiling (12 MiB PCM hard ceiling with IRs, pool, music)", () => {
    const bytes = estimateClipBankBytes();
    expect(bytes).toBeLessThanOrEqual(5.5 * MiB);
    // Air IRs 1.84 MiB + NoisePool 2.53 MiB + clips: > 2 MiB left for Phase 2 music bakes under 12 MiB
    expect(1.84 * MiB + 2.53 * MiB + bytes).toBeLessThanOrEqual(9.87 * MiB);
    expect(12 * MiB - (1.84 * MiB + 2.53 * MiB + bytes)).toBeGreaterThan(2 * MiB);
    // the estimate is built from the same tables the clips are bounded by
    let check = 0;
    for (const k of KINDS) check += CLIP_PLAN[k] * Math.ceil(CLIP_SECONDS[k] * CLIP_RATE[k]) * (CLIP_MONO.has(k) ? 1 : 2) * 4;
    expect(bytes).toBe(check);
  });

  it.each([...CLIP_WARM])("%s (tonal/warm): 3–5 kHz at least 18 dB under 200–1200 Hz", (kind) => {
    for (const seed of [1, 99, 4242]) {
      const c = render(kind, seed), sr = c.sr, p = spectrum(c.L);
      const warm = band(p, sr, 200, 1200), air = band(p, sr, 3000, Math.min(5000, sr / 2));
      expect(10 * Math.log10((air + 1e-30) / warm)).toBeLessThanOrEqual(-18);
    }
  });
});

describe("purified clip kit: the shapes that matter", () => {
  it("shore: a surge, a break and an undertow with a soft low end and dark foam", () => {
    for (const seed of [3, 8, 21]) {
      const c = render("shore", seed), sr = c.sr, win = Math.floor(0.25 * sr), env: number[] = [];
      for (let i = 0; i + win <= c.L.length; i += win) {
        let ss = 0;
        for (let k = i; k < i + win; k++) ss += c.L[k] ** 2 + c.R[k] ** 2;
        env.push(Math.sqrt(ss / win));
      }
      const peak = Math.max(...env), at = env.indexOf(peak);
      expect(env[0]).toBeLessThan(peak * 0.25);
      expect(env[env.length - 1]).toBeLessThan(peak * 0.25);
      // the break lands inside the 1.5 s surge, then the undertow takes the rest
      expect(at * 0.25).toBeLessThan(1.75);
      expect(env[Math.floor(env.length * 0.6)]).toBeLessThan(peak * 0.7);
      const p = spectrum(c.L);
      expect(stats(c.L).peak).toBeLessThanOrEqual(0.65 + 1e-6);
      expect(band(p, sr, 60, 110)).toBeLessThan(band(p, sr, 110, 1200) * 0.35);
      expect(band(p, sr, 3000, 8000)).toBeLessThan(band(p, sr, 50, 1200) * 10 ** (-15 / 10));
    }
  });

  it("shore: stereo is wide but mono-safe", () => {
    for (const seed of [5, 6, 7]) {
      const c = render("shore", seed);
      let lr = 0, ll = 0, rr = 0;
      for (let i = 0; i < c.L.length; i++) { lr += c.L[i] * c.R[i]; ll += c.L[i] ** 2; rr += c.R[i] ** 2; }
      const corr = lr / Math.sqrt(ll * rr);
      expect(corr).toBeGreaterThan(0);
      expect(corr).toBeLessThan(0.9);
    }
  });

  it("thunder starts bright (its crack) then goes dark (its roll); rumble is strictly under 300 Hz", () => {
    for (const seed of [11, 12, 13]) {
      const near = render("thunder", seed);
      expect(brightness(near.L, near.sr, 0, 0.15)).toBeGreaterThan(5 * brightness(near.L, near.sr, 0.9, 2.2));
      const far = render("rumble", seed), p = spectrum(far.L);
      expect(band(p, far.sr, 300, far.sr / 2)).toBeLessThan(band(p, far.sr, 0, 300) * 0.01);
    }
  });

  it("conch: at most 1.2 s, scooping A3 → D4 (3-limit), never sitting on B♭3", () => {
    expect(CONCH_A3).toBeCloseTo(220.245, 3);
    for (const seed of [1, 2, 3, 99]) {
      const c = render("conch", seed), sr = c.sr;
      expect(c.L.length / sr).toBeLessThanOrEqual(1.25);
      const early = pitch(c.L, sr, 0.03, 0.095, 150, 400), late = pitch(c.L, sr, 0.45, 0.8, 150, 400);
      expect(Math.abs(early / CONCH_A3 - 1)).toBeLessThan(0.03);
      expect(Math.abs(late / CONCH_D4 - 1)).toBeLessThan(0.015);
      expect(Math.abs(late / 233.08 - 1)).toBeGreaterThan(0.1);
    }
  });

  it("bell and tolling sit in the harbour's key; cicada stays a twilight carrier, plover a soft whistle", () => {
    const bell = render("bell", 4), pb = spectrum(bell.L), df = bell.sr / 1024;
    let k = 0;
    for (let j = Math.floor(300 / df); j < Math.floor(600 / df); j++) if (pb[j] > pb[k]) k = j;
    expect(Math.abs(k * df - A4)).toBeLessThan(df * 1.5);
    const toll = render("tolling", 4), pt = spectrum(toll.L), dt = toll.sr / 1024;
    expect(band(pt, toll.sr, 1500, toll.sr / 2)).toBeLessThan(band(pt, toll.sr, 50, 400) * 1e-3);
    const cic = render("cicada", 4), pc = spectrum(cic.L);
    expect(band(pc, cic.sr, 3500, 5200)).toBeGreaterThan(0.8 * band(pc, cic.sr, 0, cic.sr / 2));
    const pl = render("plover", 4), pp = spectrum(pl.L);
    expect(band(pp, pl.sr, 1700, 2500)).toBeGreaterThan(0.8 * band(pp, pl.sr, 0, pl.sr / 2));
    expect(dt).toBeGreaterThan(0);
  });
});

describe("purified DSP kit primitives", () => {
  it("bakeNoiseLoop: RMS-normalised, below full scale, and its 50 ms seam flows on like the stream", () => {
    for (const color of ["brown", "pink"] as const) {
      const sr = 16000, x = bakeNoiseLoop(color, 2, sr, 42), n = x.length;
      expect(n).toBe(32000);
      const s = stats(x);
      expect(s.peak).toBeLessThan(1);
      expect(Math.abs(s.rms / NOISE_RMS - 1)).toBeLessThan(0.15);
      let dd = 0;
      for (let i = 1; i < n; i++) dd += (x[i] - x[i - 1]) ** 2;
      const stepRms = Math.sqrt(dd / (n - 1));
      expect(Math.abs(x[0] - x[n - 1])).toBeLessThan(4 * stepRms);
      // the seam region keeps the stream's power (equal-power fold of uncorrelated noise)
      const f = Math.round(LOOP_SEAM_SEC * sr);
      let ps = 0;
      for (let i = 0; i < f; i++) ps += x[i] ** 2;
      expect(Math.sqrt(ps / f) / s.rms).toBeGreaterThan(0.5);
      expect(Math.sqrt(ps / f) / s.rms).toBeLessThan(1.6);
      expect(bakeNoiseLoop(color, 2, sr, 42)).toEqual(x);
    }
  });

  it("seal lands on exact silence; limit never lets a peak through", () => {
    const x = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i * 0.1) * 3);
    limit(x, 0.94);
    expect(stats(x).peak).toBeLessThanOrEqual(0.94 + 1e-6);
    seal(x, 100, 300);
    expect(x[0]).toBe(0);
    expect(x[x.length - 1]).toBe(0);
  });

  it("feltMalletGain is finite at its singular point; recursiveOsc tracks a true sine", () => {
    expect(feltMalletGain(250, 1 / 500)).toBeCloseTo(Math.PI / 4, 6);
    expect(feltMalletGain(1400, 0.0008)).toBeLessThan(feltMalletGain(180, 0.0008));
    const o = recursiveOsc(440.49, 48000, 0.3);
    let err = 0;
    for (let i = 0; i < 96000; i++) err = Math.max(err, Math.abs(o.next() - Math.sin(0.3 + (2 * Math.PI * 440.49 * i) / 48000)));
    expect(err).toBeLessThan(1e-4);
  });
});

// ---------------------------------------------------------------------------------------------------------
// the beds
// ---------------------------------------------------------------------------------------------------------

type Ev = [string, ...unknown[]];
class ParamStub {
  value = 0;
  events: Ev[] = [];
  setValueAtTime(v: number, t: number) { this.events.push(["set", v, t]); return this; }
  linearRampToValueAtTime(v: number, t: number) { this.events.push(["linear", v, t]); return this; }
  exponentialRampToValueAtTime(v: number, t: number) { this.events.push(["exp", v, t]); return this; }
  setTargetAtTime(v: number, t: number, c: number) { this.events.push(["target", v, t, c]); return this; }
  setValueCurveAtTime(c: Float32Array, t: number, d: number) { this.events.push(["curve", c, t, d]); return this; }
  cancelScheduledValues(t: number) { this.events.push(["cancel", t]); return this; }
  last(kind: string) { return [...this.events].reverse().find((e) => e[0] === kind); }
}
class NodeStub {
  kind: string;
  type = "";
  channelCount = 2; channelCountMode = "max"; channelInterpretation = "speakers";
  gain = new ParamStub(); frequency = new ParamStub(); Q = new ParamStub(); pan = new ParamStub(); playbackRate = new ParamStub();
  buffer: unknown = null; loop = false;
  onended: (() => void) | null = null;
  out: NodeStub[] = [];
  disconnects = 0; started: number[][] = []; stops: number[] = [];
  constructor(kind: string) { this.kind = kind; }
  connect(n: NodeStub) { this.out.push(n); return n; }
  disconnect() { this.disconnects++; }
  start(at = 0, offset = 0) { this.started.push([at, offset]); }
  stop(at = 0) { this.stops.push(at); }
  setPeriodicWave() { /* waveform recorded implicitly */ }
}
class CtxStub {
  currentTime = 0; sampleRate = 48000;
  nodes: NodeStub[] = [];
  private make(kind: string) { const n = new NodeStub(kind); this.nodes.push(n); return n; }
  createGain = () => this.make("gain");
  createBiquadFilter = () => this.make("biquad");
  createStereoPanner = () => this.make("panner");
  createOscillator = () => this.make("osc");
  createBufferSource = () => this.make("source");
  createPeriodicWave = () => ({});
  createBuffer(channels: number, length: number, sampleRate: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, copyToChannel: (pcm: Float32Array, ch: number, off = 0) => data[ch].set(pcm, off), getChannelData: (ch: number) => data[ch] };
  }
  of(kind: string) { return this.nodes.filter((n) => n.kind === kind); }
}

function noiseSet(ac: CtxStub): BedNoiseSet {
  const buf = (sec: number) => ac.createBuffer(1, Math.round(sec * 16000), 16000) as unknown as AudioBuffer;
  return { seaBrown: buf(9.7), windLowBrown: buf(8.3), foamPink: buf(7.1), windPink: buf(6.7), rainPink: buf(6.1) };
}
function beds(seed = 5) {
  const ac = new CtxStub(), ambience = new NodeStub("ambience"), cue = new NodeStub("cue");
  const b = createAudioBeds(ac as unknown as BaseAudioContext, noiseSet(ac), { ambience: ambience as unknown as AudioNode, cue: cue as unknown as AudioNode }, seed);
  return { ac, b, ambience, cue };
}
const scene = (over: Partial<BedInputs> = {}): BedInputs => ({ ...BED_SCENES.calm, ...over });

describe("sculpted beds: the graph", () => {
  it("builds the beds into ambience with a mono sea body and the pool's stereo foam offset", () => {
    const { ac, b, ambience, cue } = beds();
    const sources = ac.of("source");
    expect(sources.length).toBe(9);                      // sea ×2, foam ×2, low wind, pink wind, rain, droplets ×2
    for (const s of sources) { expect(s.loop).toBe(true); expect(s.started.length).toBe(1); }
    const foam = sources.filter((s) => (s.buffer as AudioBuffer).duration === 7.1);
    expect(foam.map((s) => s.started[0])).toEqual([[0, 0], [0, FOAM_STEREO_OFFSET_SEC]]);
    const into = ac.nodes.filter((n) => n.out.includes(ambience));
    expect(into.length).toBeGreaterThan(4);
    expect(ac.nodes.some((n) => n.out.includes(cue))).toBe(false);
    const core = ac.of("biquad").find((f) => f.type === "lowpass" && f.frequency.value === 180)!;
    expect(core.Q.value).toBeCloseTo(-3.01, 2);
    expect(core.channelCount).toBe(1);
    expect(core.channelCountMode).toBe("explicit");
    // the droplet loop: 5.3 s at 16 kHz, mono, 339 KB
    const drops = sources.filter((s) => (s.buffer as AudioBuffer).duration === DROPLET_SEC);
    expect(drops.map((s) => s.started[0])).toEqual([[0, 0], [0, 0.37 * DROPLET_SEC]]);
    expect(drops.map((s) => s.playbackRate.value)).toEqual([0.97, 1.03]);
    expect(drops[0].buffer).toBe(drops[1].buffer);
    expect(drops.map((s) => s.out[0].out[0].pan.value)).toEqual([-0.55, 0.55]);
    expect(84800 * 4).toBeLessThan(340 * 1024);
    expect(b.nodeCount).toBeGreaterThan(30);
    b.dispose();
  });

  it("drives the swell and needle from the audio clock without repeating a six-second surge", () => {
    const { ac, b } = beds();
    const core = ac.of("biquad").find((n) => n.frequency.value === 180)!.out[0].gain;
    b.update(scene(), 10);
    expect(b.state.swellsScheduled).toBeGreaterThan(0);
    const start = core.last("target")![1];
    b.update(scene(), 16);
    expect(core.last("target")![1]).not.toBe(start);
    for (let t = 17; t < 120; t++) {
      b.update(scene(), t);
      const gain = core.last("target")![1] as number;
      expect(Math.abs(20 * Math.log10(gain / Math.sqrt(0.7)))).toBeLessThanOrEqual(1.5);
    }
    const a = b.state.needleHz;
    b.update(scene(), 120);
    expect(b.state.needleHz).not.toBe(a);
    expect(Math.abs(b.state.needleHz / 1050 - 1)).toBeLessThanOrEqual(0.18 + 1e-9);
    expect(b.state.levels.seaCore).toBeGreaterThan(0);
    b.dispose();
  });

  it("reduced motion freezes the swell and needle at 1050 Hz and holds the formant; storms glide it D6 → A6 over 4 s", () => {
    const { ac, b } = beds();
    b.update(scene({ reduced: true }), 3);
    expect(b.state.needleHz).toBe(1050);
    expect(b.state.swellsScheduled).toBe(0);
    b.update(scene({ reduced: true, storm: 1 }), 4);
    expect(b.state.formantHz).toBe(D6);
    const formant = ac.of("biquad").find((f) => f.type === "bandpass" && f.Q.value === 8)!;
    expect(formant.frequency.events.some((e) => e[0] === "linear")).toBe(false);
    b.update(scene({ storm: 1 }), 5);
    expect(b.state.formantHz).toBe(A6);
    expect(formant.frequency.last("linear")).toEqual(["linear", A6, 9]);
    b.update(scene({ storm: 0.2, formantHz: D4 * 4 }), 12);
    expect(b.state.formantHz).toBeCloseTo(D6, 6);
    b.dispose();
  });

  it("retargets repeated formant glides from their interpolated pitch", () => {
    const { ac, b } = beds();
    const f = ac.of("biquad").find((n) => n.type === "bandpass" && n.Q.value === 8)!.frequency;
    b.update(scene({ formantHz: A6 }), 5);
    b.update(scene({ formantHz: D6 }), 6);
    const quarter = D6 + (A6 - D6) / 4;
    expect(f.last("set")).toEqual(["set", quarter, 6]);
    b.update(scene({ formantHz: A6 }), 8);
    expect(f.last("set")?.[1]).toBeCloseTo((quarter + D6) / 2, 9);
    expect(f.last("linear")).toEqual(["linear", A6, 12]);
    b.update(scene({ formantHz: D6 }), 14);
    expect(f.last("set")?.[1]).toBeCloseTo(A6, 9);
    b.dispose();
  });

  it("shelters ocean beds smoothly in the garden and preserves rough-sea contrast", () => {
    const open = bedLevels(scene({ garden: 0 }));
    expect(open.foamLpHz).toBe(1650);
    expect(bedLevels(scene({ fog: 1 })).foamLpHz).toBeLessThan(open.foamLpHz);
    for (const garden of [0.5, 1]) {
      const calm = bedLevels(scene({ garden }));
      const rough = bedLevels({ ...ROUGH_SEA_SCENE, garden });
      for (const k of ["seaCore", "foam", "shoals"] as const) {
        expect(20 * Math.log10(calm[k] / open[k])).toBeCloseTo(-9 * garden, 6);
        expect(rough[k]).toBeGreaterThan(calm[k]);
      }
      expect(calm.taki).toBe(open.taki);
    }
  });

  it("no sea data: a neutral flat hush (never a calm sea), no foam, no Shoals", () => {
    const { b } = beds();
    b.update(scene({ seaAvailable: false, seaAmp: 0 }), 1);
    const l = b.state.levels;
    expect(l.seaCore).toBeGreaterThan(0);
    expect(l.foam).toBe(0);
    expect(l.shoals).toBe(0);
    expect(b.state.swellsScheduled).toBe(0);
    b.dispose();
  });

  it("rain is rain × precipGate only: a closed gate, snow or a wet land never leak into Bed C", () => {
    for (const over of [{ rain: 1, precipGate: 0 }, { rain: 0, snow: 1, land: 1 }, { rain: 0, precipGate: 1 }]) {
      const l = bedLevels(scene(over));
      expect(l.rainHiss + l.droplets + l.landPatter).toBe(0);
    }
    const wet = bedLevels(scene({ rain: 1, precipGate: 1, land: 1 }));
    expect(wet.droplets).toBeGreaterThan(0);
    // the fine hiss stays −18 dB under the bed's reference even in a downpour
    expect(wet.rainHiss).toBeLessThanOrEqual(wet.droplets / 0.14 * 10 ** (-18 / 20) + 1e-12);
    const { b } = beds();
    b.update(scene({ rain: 1, precipGate: 0 }), 1);
    expect(b.state.levels.droplets).toBe(0);
    b.dispose();
  });

  it("the waterfall is built only in earshot, −5 dB at night, its plunge +3 dB in storms, and released after", () => {
    const { ac, b } = beds();
    b.update(scene({ waterfall: 0.005 }), 1);
    expect(b.state.takiRunning).toBe(false);
    expect(b.state.levels.taki).toBe(0);
    b.update(scene({ waterfall: 0.8 }), 2);
    expect(b.state.takiRunning).toBe(true);
    const taki = ac.of("source").slice(-2);
    expect(taki.map((s) => s.playbackRate.value)).toEqual([0.93, 1.07]);
    const pans = taki.map((s) => s.out[0].out.find((n) => n.kind === "panner")!);
    expect(pans.map((n) => n.pan.last("target")?.[1])).toEqual([-0.55, 0.55]);
    const sheet = ac.of("biquad").find((f) => f.type === "bandpass" && f.frequency.value === 1000)!;
    for (const pan of pans) expect(pan.out).toContain(sheet);
    expect(sheet.channelCountMode).toBe("max");
    const day = bedLevels(scene({ waterfall: 0.8 }));
    expect(20 * Math.log10(bedLevels(scene({ waterfall: 0.8, night: 1 })).taki / day.taki)).toBeCloseTo(-5, 6);
    // the storm rides the plunge, never the bright sheet
    expect(bedLevels(scene({ waterfall: 0.8, storm: 1 })).taki).toBeCloseTo(day.taki, 12);
    expect(20 * Math.log10(bedLevels(scene({ waterfall: 0.8, storm: 1 })).takiPlunge / day.takiPlunge)).toBeCloseTo(3, 6);
    expect(day.taki).toBeCloseTo(0.08 * 0.8, 12);
    expect(20 * Math.log10(day.takiPlunge / day.taki)).toBeCloseTo(-9, 6);
    expect(day.takiLpHz).toBeCloseTo(850 + 700 * 0.8, 9);
    b.update(scene({ waterfall: 0 }), 3);
    expect(b.state.takiRunning).toBe(false);
    for (const s of taki) { expect(s.stops.length).toBe(1); s.onended?.(); expect(s.disconnects).toBeGreaterThan(0); }
    b.dispose();
  });

  it("keeps every body under 250 Hz near the centre: the Shoals, the Cove, the Burn, the plunge and the horn", () => {
    const { ac, b } = beds();
    const before = new Set(ac.nodes);
    b.update(scene({ reefPan: -1, covePan: 1, burnPan: -1, waterfallPan: 1, waterfall: 0.8, cove: 1, burn: 1 }), 1);
    const pans = ac.of("panner").filter((p) => before.has(p));
    const targets = pans.map((p) => (p.pan.last("target")?.[1] as number | undefined) ?? p.pan.value);
    // the Shoals, the Cove and the Burn: at most ±LOW_PAN; the sheet spreads around its bearing
    expect(LOW_PAN).toBe(0.15);
    expect(targets.filter((v) => Math.abs(v) === LOW_PAN)).toHaveLength(3);
    expect(targets).toContain(0.9);
    expect(targets).toContainEqual(expect.closeTo(0.45, 9));
    // the plunge (LP 220 Hz) runs into a centred panner
    const plunge = ac.of("biquad").find((f) => f.type === "lowpass" && f.frequency.value === 220)!;
    const sheet = ac.of("biquad").find((f) => f.type === "bandpass" && f.frequency.value === 1000)!;
    expect(sheet.Q.value).toBe(1);
    const follow = (n: NodeStub): NodeStub => (n.kind === "panner" ? n : follow(n.out[0]!));
    expect(follow(plunge).pan.value).toBe(0);
    expect(follow(plunge).pan.events).toHaveLength(0);
    // the rain hiss band sits inside the 12 kHz rain loop's Nyquist
    const hiss = ac.of("biquad").find((f) => f.type === "bandpass" && f.Q.value === 0.9)!;
    expect(hiss.frequency.value).toBe(2100);
    expect(hiss.frequency.value * 1.3).toBeLessThan(12000 / 2);
    const made = ac.nodes.length;
    b.triggerFoghorn(2, -1);
    expect(ac.nodes.slice(made).find((n) => n.kind === "panner")!.pan.value).toBe(-LOW_PAN);
    b.dispose();
  });

  it("the Burn breathes only while it burns; the cove breath sits on D3", () => {
    expect(bedLevels(scene({ burn: 1, burnRate: 0 })).burnBreath).toBe(0);
    expect(bedLevels(scene({ burn: 1, burnRate: 0.5 })).burnBreath).toBeGreaterThan(0);
    expect(bedLevels(scene({ cove: 1 })).coveBreath).toBeGreaterThan(0);
    const { ac, b } = beds();
    expect(ac.of("biquad").some((f) => f.type === "bandpass" && f.frequency.value === D3 && f.Q.value === 4)).toBe(true);
    b.dispose();
  });

  it("the foghorn: D2 + A2 (exact 3:2) soft reed through LP 480 Hz into the cue, released on end", () => {
    const { ac, b, cue } = beds();
    const before = ac.nodes.length;
    b.triggerFoghorn(2, -0.4);
    const made = ac.nodes.slice(before), osc = made.filter((n) => n.kind === "osc");
    expect(osc.map((o) => o.frequency.value)).toEqual([D2, A2]);
    expect(A2 / D2).toBe(1.5);
    expect(D2).toBeCloseTo(73.42, 2);
    expect(A2).toBeCloseTo(110.12, 2);
    expect(made.some((n) => n.kind === "biquad" && n.type === "lowpass" && n.frequency.value === 480)).toBe(true);
    expect(made.some((n) => n.out.includes(cue))).toBe(true);
    const env = made.find((n) => n.kind === "gain" && n.gain.events.some((e) => e[0] === "linear"))!;
    expect(env.gain.events[1]).toEqual(["linear", HORN_LEVEL, 2.35]);
    for (const o of osc) { expect(o.started).toEqual([[2, 0]]); o.onended?.(); }
    for (const n of made) expect(n.disconnects).toBeGreaterThan(0);
    b.dispose();
  });

  it("the foghorn sits +4…+7 LU (never over +8) over the stale floor", () => {
    const horn = -0.691 + 10 * Math.log10(hornPower() * HORN_LEVEL ** 2), floor = estimateBedLufs(STALE_SCENE);
    expect(horn - floor).toBeCloseTo(FOGHORN_LU_OVER_FLOOR, 6);
    expect(horn - floor).toBeGreaterThanOrEqual(4);
    expect(horn - floor).toBeLessThanOrEqual(7);
  });

  it("the beam breath: D3 A3 D4 A4 in pure fifths, one at a time, cancellable", () => {
    expect([D3, A3, D4, A4].map((f) => +f.toFixed(3))).toEqual([146.83, 220.245, 293.66, 440.49]);
    for (const [f, legacy] of [[D3, 146.83], [A3, 220], [D4, 293.66], [A4, 440]] as const) expect(Math.abs(1200 * Math.log2(f / legacy))).toBeLessThanOrEqual(2);
    const { ac, b, cue } = beds();
    const before = ac.nodes.length;
    b.triggerBeamBreath(0.05, 0.2, 10, 1);
    const made = ac.nodes.slice(before), osc = made.filter((n) => n.kind === "osc");
    expect(osc.length).toBe(BEAM_BREATH.length);
    osc.forEach((o, k) => expect(Math.abs(o.frequency.value / BEAM_BREATH[k][0] - 1)).toBeLessThan(6e-4));
    expect(made.some((n) => n.out.includes(cue))).toBe(true);
    const halo = made.find((n) => n.kind === "source")!;
    expect(halo.out[0].type).toBe("bandpass");
    expect(halo.out[0].frequency.value).toBe(1040);
    const peaks = new Set<number>();
    for (const [k, o] of osc.entries()) {
      const env = o.out[0], [, data, at, dur] = env.gain.last("curve")!, curve = data as Float32Array;
      expect(at).toBe(1);
      expect(dur).toBe(5.9);
      expect([curve[0], curve[curve.length - 1]]).toEqual([0, 0]);
      expect(Math.max(...curve)).toBeCloseTo(0.05 * BEAM_BREATH[k][1], 4);
      peaks.add(curve.indexOf(Math.max(...curve)));
      expect(env.out[0].pan.value).toBeCloseTo([LOW_PAN, LOW_PAN, -0.15, 0.55][k]);
    }
    expect(peaks.size).toBe(4);
    const n2 = ac.nodes.length;
    b.triggerBeamBreath(0.05, 0.2, 10, 3);          // still breathing: refused
    expect(ac.nodes.length).toBe(n2);
    ac.currentTime = 4;
    b.cancelBeam();
    const gate = made.find((n) => n.kind === "gain" && n.gain.events.some((e) => e[0] === "linear"))!;
    expect(gate.gain.last("linear")).toEqual(["linear", 0, 4.03]);
    for (const source of [...osc, halo]) {
      expect(source.stops.at(-1)).toBe(4.03);
      source.onended?.();
    }
    for (const node of made) expect(node.disconnects).toBe(1);
    b.triggerBeamBreath(0.05, 0, 10, 4.1);          // cancelled: the next one may sound
    expect(ac.nodes.length).toBeGreaterThan(n2);
    b.dispose();
  });

  it("disposes cleanly and once: every source stopped, every node disconnected", () => {
    const { ac, b } = beds();
    b.update(scene({ waterfall: 0.5 }), 1);
    b.triggerFoghorn(1, 0);
    b.triggerBeamBreath(0.04, 0, 12, 1);
    b.dispose();
    for (const n of ac.nodes) expect(n.disconnects).toBeGreaterThan(0);
    for (const s of ac.of("source")) expect(s.stops.length).toBeGreaterThan(0);
    expect(b.nodeCount).toBe(0);
    const count = ac.nodes.length;
    b.dispose();
    b.update(scene(), 2);
    b.triggerFoghorn(2, 0);
    expect(ac.nodes.length).toBe(count);
  });
});

describe("sculpted beds: loudness (level model, ambience alone at unity)", () => {
  it("counts the power of both independent waterfall reads in the sheet and plunge", () => {
    const i = scene({ waterfall: 1, storm: 1 }), l = bedLevels(i), p = bedPowers(i);
    const sheet = voicePower("pink", [["bandpass", 1000, 1], ["lowpass", l.takiLpHz, -3.01]]);
    const plunge = voicePower("pink", [["lowpass", 220, -3.01]]);
    expect(p.taki / (l.taki ** 2 * sheet)).toBeCloseTo(2, 9);
    expect(p.takiPlunge / (l.takiPlunge ** 2 * plunge)).toBeCloseTo(2, 9);
  });

  const scenes = Object.keys(BED_LUFS_TARGET) as HeartScene[];
  it.each(scenes)("%s lands near its target", (k) => {
    expect(Math.abs(estimateBedLufs(BED_SCENES[k]) - BED_LUFS_TARGET[k])).toBeLessThanOrEqual(1.25);
  });

  it("holds calm near −39 LUFS and rises monotonically with stress within the weather ceilings", () => {
    const l = scenes.map((k) => estimateBedLufs(BED_SCENES[k]));
    for (let k = 1; k < l.length; k++) expect(l[k]).toBeGreaterThan(l[k - 1]);
    const danger = l[l.length - 1], calm = l[0];
    expect(Math.abs(calm + 39)).toBeLessThan(1.5);
    expect(l[1] - calm).toBeLessThanOrEqual(4);
    expect(l[3] - calm).toBeLessThanOrEqual(8);
    const stormRough = { ...BED_SCENES.danger, seaAmp: 1, seaCaps: 1, windNow: 1, storm: 1, rain: 1 };
    expect(estimateBedLufs(stormRough) - calm).toBeLessThanOrEqual(10);
    const night = estimateBedLufs(scene({ night: 0.9 }));
    expect(calm - night).toBeGreaterThanOrEqual(3.5);
    expect(calm - night).toBeLessThanOrEqual(4.5);
    expect(danger - calm).toBeLessThanOrEqual(8);
    expect(danger - calm).toBeGreaterThanOrEqual(6);
  });

  it("storms grow in the warm undertow and sub-gust, not in bright static", () => {
    const share = (k: HeartScene) => {
      const p = bedPowers(BED_SCENES[k]), all = Object.values(p).reduce((s, v) => s + v, 0);
      return BRIGHT_VOICES.reduce((s, v) => s + p[v], 0) / all;
    };
    expect(share("danger")).toBeLessThanOrEqual(share("calm") + 0.12);
    const p = bedPowers(BED_SCENES.danger), all = Object.values(p).reduce((s, v) => s + v, 0);
    expect((p.seaCore + p.subGust + p.shoals) / all).toBeGreaterThan(0.6);
  });

  it("the sea state is its own axis: a rough sea is heard over calm weather, well under a storm", () => {
    for (const k of Object.keys(BED_SCENES) as HeartScene[]) expect(BED_SCENES[k].seaAmp).toBe(0.25);
    const rough = estimateBedLufs(ROUGH_SEA_SCENE);
    expect(Math.abs(rough - ROUGH_SEA_LUFS_TARGET)).toBeLessThanOrEqual(1.25);
    expect(rough).toBeGreaterThan(estimateBedLufs(BED_SCENES.calm) + 2);
    expect(rough).toBeLessThanOrEqual(estimateBedLufs(BED_SCENES.calm) + 6);
    expect(rough).toBeLessThan(estimateBedLufs(BED_SCENES.danger) - 3);
    for (const garden of [0, 0.487, 1]) {
      const r = estimateBedLufs({ ...ROUGH_SEA_SCENE, garden });
      expect(r, `rough < alert at garden=${garden}`).toBeLessThan(estimateBedLufs({ ...BED_SCENES.alert, garden }));
      expect(r, `rough < danger - 3 at garden=${garden}`).toBeLessThan(estimateBedLufs({ ...BED_SCENES.danger, garden }) - 3);
    }
    // the calibration scene is the real heart snapshot
    expect(BED_SCENES.calm).toMatchObject({ shore: 1, waterfall: 0.65, garden: 0.487, reef: 0.17, burn: 0.14, fire: 0.09 });
  });

  it("the droplet loop bakes deterministically at 5.3 s / 16 kHz, seamless and below full scale", () => {
    const a = bakeDroplets(9), b = bakeDroplets(9);
    expect(a.length).toBe(Math.round(DROPLET_SEC * DROPLET_RATE));
    expect(sameSamples(a, b)).toBe(true);
    const p = spectrum(a);
    expect(band(p, DROPLET_RATE, 500, 1800)).toBeGreaterThan(0.8 * band(p, DROPLET_RATE, 0, 8000));
    const s = stats(a);
    expect(s.peak).toBeLessThan(1);
    expect(Math.abs(s.rms / NOISE_RMS - 1)).toBeLessThan(0.05);
  });
});

describe("sculpted beds: the awakened presences (P1-C)", () => {
  const voices = ["shroud", "creak", "stone", "deckWash", "deckCreak", "psiFifth"] as const;

  it("keeps the calm floor: every new presence is silent in the calibration scenes", () => {
    for (const scene of Object.values(BED_SCENES)) {
      const l = bedLevels(scene);
      for (const v of voices) expect(l[v], v).toBe(0);
    }
    expect(estimateBedLufs(BED_SCENES.calm)).toBeCloseTo(BED_LUFS_TARGET.calm, 0);
  });

  it("voices the Reserve's shrouds and moorings, the monuments' stone or timber, the deck and the still Pharos, each only with its input", () => {
    const l = bedLevels(scene({ reserve: 1, monument: 1, monumentTint: 1, deck: 1, deckHz: D3, deckSpeed: 1, psiFifth: 1 }));
    for (const v of voices) expect(l[v], v).toBeGreaterThan(0);
    expect(l.stoneHz).toBeCloseTo(TIMBER_HZ, 9);
    expect(stoneHz(0)).toBeCloseTo(STONE_HZ, 9);
    expect(l.deckHz).toBeCloseTo(deckCreakHz(D3), 9);
    expect(deckCreakHz(D3)).toBeGreaterThan(250);
    // hushed: no presence outweighs the calm sea body
    const p = bedPowers(scene({ reserve: 1, monument: 1, deck: 1, deckSpeed: 1, psiFifth: 1 }));
    for (const v of voices) expect(p[v], v).toBeLessThan(p.seaCore * 0.25);
    // the deck's wash is static under reduced motion (no way-driven swell)
    expect(bedLevels(scene({ deck: 1, deckSpeed: 1, reduced: true })).deckWash).toBe(bedLevels(scene({ deck: 1, deckSpeed: 0, reduced: true })).deckWash);
  });

  it("places each Taki read on its own fall and shares their power by nearness", () => {
    const { ac, b } = beds();
    b.update(scene({ waterfall: 0.8, waterfallPan: -0.6, waterfallPan2: 0.7, waterfallBalance: 0.75 }), 1);
    const sheet = ac.of("biquad").find((f) => f.type === "bandpass" && f.frequency.value === 1000)!;
    const reads = ac.of("panner").filter((p) => p.out.includes(sheet));
    expect(reads.map((p) => p.pan.last("target")![1])).toEqual([-0.6, 0.7]);
    const inputs = ac.of("gain").filter((g) => g.out.some((n) => reads.includes(n)));
    const [g0, g1] = inputs.map((g) => g.gain.last("target")![1] as number);
    expect(g0 ** 2 + g1! ** 2).toBeCloseTo(2, 9);
    expect(g0).toBeGreaterThan(g1!);
    // one fall placed: both reads spread about it as before
    b.update(scene({ waterfall: 0.8, waterfallPan: 0.1 }), 2);
    expect(reads.map((p) => p.pan.last("target")![1])).toEqual([expect.closeTo(-0.45, 9), expect.closeTo(0.65, 9)]);
    b.dispose();
  });

  it("sways the moorings' creak with the swell, and holds it at its mean under reduced motion", () => {
    const { ac, b } = beds();
    const creak = ac.of("biquad").find((f) => f.type === "bandpass" && f.frequency.value === D4 && f.Q.value === 14)!;
    const g = creak.out[0]!;
    const seen = new Set<number>();
    for (let t = 1; t < 8; t += 0.5) { b.update(scene({ reserve: 1 }), t); seen.add(Math.round((g.gain.last("target")![1] as number) * 1e6)); }
    expect(seen.size).toBeGreaterThan(3);
    seen.clear();
    for (let t = 1; t < 8; t += 0.5) { b.update(scene({ reserve: 1, reduced: true }), t); seen.add(Math.round((g.gain.last("target")![1] as number) * 1e6)); }
    expect(seen.size).toBe(1);
    b.dispose();
    expect(b.nodeCount).toBe(0);
  });
});

describe("sculpted beds: lifecycles and event economy", () => {
  const far = scene({ waterfall: 0 }), near = scene({ waterfall: 0.8 });

  it("a return within the Taki's fade plays the same two reads on; a later one frees them first", () => {
    const { ac, b } = beds();
    b.update(near, 2);
    const first = ac.of("source").slice(-2), count = ac.of("source").length;
    b.update(far, 3);
    expect(first.map((s) => s.stops)).toEqual([[5.4], [5.4]]);
    b.update(near, 4); // 1 s into the 2.4 s fade
    expect(ac.of("source")).toHaveLength(count); // no second pair summing with the first (+3 dB)
    expect(b.state.takiRunning).toBe(true);
    for (const s of first) { expect(s.stops.at(-1)).toBeGreaterThan(1e7); expect(s.onended).toBeNull(); }
    b.update(far, 100);
    b.update(near, 110); // the browser never reported their end: let go before two new reads start
    expect(ac.of("source")).toHaveLength(count + 2);
    for (const s of first) { expect(s.buffer).toBeNull(); expect(s.disconnects).toBeGreaterThan(0); }
    b.dispose();
  });

  it("replaces both Taki reads if the second rejects rescheduling during the fade", () => {
    const { ac, b } = beds();
    b.update(near, 2);
    const first = ac.of("source").slice(-2), count = ac.of("source").length;
    b.update(far, 3);
    first[1].stop = () => { throw new Error("already stopped"); };
    b.update(near, 4);
    b.update(near, 4.12);
    for (const s of first) {
      expect(s.onended).toBeNull();
      expect(s.buffer).toBeNull();
      expect(s.disconnects).toBe(1);
    }
    expect(ac.of("source").slice(count).map((s) => s.started[0][0])).toEqual([4, 4]);
    expect(b.state.takiRunning).toBe(true);
    b.dispose();
    for (const s of first) expect(s.disconnects).toBe(1);
  });

  it("teardown inside the fade stops and frees the retiring reads", () => {
    const { ac, b } = beds();
    b.update(near, 2);
    const taki = ac.of("source").slice(-2);
    b.update(far, 3);
    b.dispose();
    for (const s of taki) { expect(s.stops.at(-1)).toBe(0); expect(s.buffer).toBeNull(); expect(s.disconnects).toBeGreaterThan(0); }
  });

  it.each([0.4, 0.43, 0.5])("fits the foghorn tail into a %s s cap without stepping or anchoring before release", (cap) => {
    const { ac, b } = beds();
    const before = ac.nodes.length;
    b.triggerFoghorn(2, 0, 1, undefined, cap);
    const events = ac.nodes.slice(before).find((n) => n.kind === "gain")!.gain.events;
    const decay = events.findIndex(([kind]) => kind === "target");
    expect(events[decay]).toEqual(["target", 0, 2.4, expect.closeTo(cap * 0.4 / 5, 9)]);
    expect(events.slice(decay + 1)).toEqual(cap === 0.5 ? [
      ["set", expect.closeTo(HORN_LEVEL * Math.exp(-0.05 / 0.04), 9), 2.45],
      ["linear", 0, 2.5],
    ] : []);
    b.dispose();
  });

  it("the foghorn decays exponentially to its last 50 ms, and cancelFoghorn() silences it in 30 ms", () => {
    const { ac, b } = beds();
    const before = ac.nodes.length;
    b.triggerFoghorn(2, 0);
    const made = ac.nodes.slice(before);
    const env = made.find((n) => n.kind === "gain" && n.gain.events.some((e) => e[0] === "linear"))!;
    const [decay, near0, end] = env.gain.events.slice(-3);
    expect(decay[0]).toBe("target");
    const peak = HORN_LEVEL, from = decay[2] as number, tau = decay[3] as number;
    expect(near0[0]).toBe("set");
    expect(near0[1]).toBeCloseTo(peak * Math.exp(-((near0[2] as number) - from) / tau), 9); // no step where the line takes over
    expect(end).toEqual(["linear", 0, expect.closeTo((near0[2] as number) + 0.05, 9)]);
    // (a straight ramp from the held tone would still be at half level midway)
    expect(Math.exp(-(((end[2] as number) - from) / 2) / tau)).toBeLessThan(0.1);
    ac.currentTime = 3;
    env.gain.value = 0.02;
    b.cancelFoghorn();
    expect(env.gain.events.slice(-3)).toEqual([["cancel", 3], ["set", 0.02, 3], ["linear", 0, 3.03]]);
    for (const o of made.filter((n) => n.kind === "osc")) expect(o.stops.at(-1)).toBe(3.03);
    b.dispose();
  });

  it("sends a target only when it moves: a steady scene costs almost nothing per tick, a change arrives at once", () => {
    const { ac, b } = beds();
    const sent = () => ac.nodes.reduce((n, x) => n + [x.gain, x.frequency, x.pan].reduce((m, p) => m + p.events.filter((e) => e[0] === "target").length, 0), 0);
    b.update(near, 1);
    const first = sent();
    for (let k = 1; k <= 100; k++) b.update(near, 1 + k * 0.12);
    expect((sent() - first) / 100).toBeLessThan(6); // it was 39
    const settled = sent();
    b.update(scene({ waterfall: 0.8, storm: 1, windNow: 1 }), 14);
    expect(sent() - settled).toBeGreaterThan(6);
    b.dispose();
  });
});
