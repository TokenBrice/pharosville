/** Self-contained stereo feedback delay network for the audio rendering thread. */
export const REVERB_PROCESSOR_NAME = "pharos-fdn-reverb";
export const REVERB_DEFAULT_SAMPLE_RATE = 48_000;

const LENGTHS = [1499, 1789, 2111, 2447, 2801, 3169, 3557, 3989];
const RATES = [0.11, 0.14, 0.17, 0.21, 0.25, 0.29, 0.34, 0.39];
const TAU = 2 * Math.PI;
const READ_GAIN = Math.SQRT1_2 / 2;
const QUIET = 10 ** (-96 / 20);
const rateFor = (sr: number) => Math.max(8000, Math.min(192000, Number.isFinite(sr) ? sr : REVERB_DEFAULT_SAMPLE_RATE));
const preFrames = (sr: number) => Math.ceil(sr * 0.045) + 2;
const lineFrames = (len: number, sr: number) => Math.round(len * sr / REVERB_DEFAULT_SAMPLE_RATE);
const headroom = (sr: number) => Math.ceil(sr * 0.0012) + 2;

/** Float32 PCM only. Keep the lightweight mirror in harbour-air.ts in sync. */
export function fdnReverbBytes(sampleRate: number): number {
  const sr = rateFor(sampleRate);
  return 4 * LENGTHS.reduce((n, len) => n + lineFrames(len, sr) + headroom(sr), 2 * preFrames(sr));
}

const flush = (x: number) => Math.abs(x) < 1e-20 ? 0 : x;
const clean = (x: number) => Number.isFinite(x) ? flush(Math.max(-64, Math.min(64, x))) : 0;
const unit = (x: number) => Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0;
const soft = (x: number) => Math.abs(x) <= 3 ? x : Math.sign(x) * (3 + Math.tanh(Math.abs(x) - 3));

function wrap(pos: number, length: number): number {
  if (pos < 0) pos += length;
  // A tiny negative position can round to exactly length on addition.
  return pos === length ? 0 : pos;
}

function read(ring: Float32Array, pos: number): number {
  pos = wrap(pos, ring.length);
  const i = Math.floor(pos);
  const a = ring[i];
  return a + (pos - i) * (ring[i + 1 === ring.length ? 0 : i + 1] - a);
}

// Cubic interpolation keeps a fractional pre-delay close in level to an integer delay.
function preRead(ring: Float32Array, pos: number): number {
  pos = wrap(pos, ring.length);
  const i = Math.floor(pos), t = pos - i;
  const a = ring[i === 0 ? ring.length - 1 : i - 1], b = ring[i];
  const c = ring[(i + 1) % ring.length], d = ring[(i + 2) % ring.length];
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

// Tap pairs along the delay lines themselves: the first pass gives six discrete
// reflections per ear after pre-delay. Later passes diffuse into the late field
// without extending the stereo pre-delay ring or feeding ER back into the loop.
const ER_LINES = [0, 2, 4, 6, 4, 6];
const ER_MS = [6, 8, 12, 15, 20, 23, 28, 31, 37, 40, 45, 48];
const ER_GAIN = [1, -0.82, 0.68, -0.55, 0.43, -0.32];
function line(len: number, i: number, sr: number) {
  const step = TAU * RATES[i] / sr;
  const phase = i * 2.4;
  const length = lineFrames(len, sr);
  return {
    length, ring: new Float32Array(length + headroom(sr)), pos: 0,
    sin: Math.sin(phase), cos: Math.cos(phase), ds: Math.sin(step), dc: Math.cos(step),
    gain: 0, pole: 0, state: 0,
  };
}

function hadamard(x: Float64Array): void {
  for (let stride = 1; stride < 8; stride *= 2) {
    for (let base = 0; base < 8; base += 2 * stride) {
      for (let i = base; i < base + stride; i++) {
        const a = x[i], b = x[i + stride];
        x[i] = (a + b) * Math.SQRT1_2;
        x[i + stride] = (a - b) * Math.SQRT1_2;
      }
    }
  }
}

export class ModulatedFdnReverb {
  private readonly sr: number;
  private readonly preL: Float32Array;
  private readonly preR: Float32Array;
  private readonly lines: ReturnType<typeof line>[];
  private readonly taps: number[];
  private readonly x = new Float64Array(8);
  private readonly hp: number;
  private lowL = 0;
  private lowR = 0;
  private pos = 0;
  private lastMood = -1;
  private delay = 0;
  private warmL = 0;
  private warmR = 0;
  private silentSamples = 0;
  private idle = true;

  constructor(sampleRate = REVERB_DEFAULT_SAMPLE_RATE) {
    const sr = this.sr = rateFor(sampleRate);
    this.preL = new Float32Array(preFrames(sr));
    this.preR = new Float32Array(preFrames(sr));
    this.hp = 1 - Math.exp(-TAU * 90 / sr);
    this.lines = LENGTHS.map((len, i) => line(len, i, sr));
    this.taps = ER_MS.map((ms) => Math.round(ms * sr / 1000));
  }

  get bytes(): number {
    return this.lines.reduce((n, l) => n + l.ring.byteLength, this.preL.byteLength + this.preR.byteLength);
  }
  get isIdle(): boolean { return this.idle; }

  private tune(mood: number): void {
    if (Math.abs(mood - this.lastMood) <= 1e-4) return;
    this.lastMood = mood;
    const rtDc = 4.2 + 1.6 * mood;
    const rtHf = 2.4 + 0.9 * mood;
    const fRef = Math.min(8000, 0.45 * this.sr);
    const cosW = Math.cos(TAU * fRef / this.sr);
    for (let i = 0; i < 8; i++) {
      const l = this.lines[i];
      const exponent = -3 * l.length / this.sr;
      const dc = Math.min(0.9994, 10 ** (exponent / rtDc));
      const hf = 10 ** (exponent / rtHf);
      const r = Math.min(0.999999, (hf / dc) ** 2);
      const b = (1 - r * cosW) / (1 - r);
      l.gain = dc;
      l.pole = Math.max(0, Math.min(0.92, b - Math.sqrt(Math.max(0, b * b - 1))));
    }
  }

  private drain(): void {
    this.idle = true;
    this.lowL = this.lowR = this.warmL = this.warmR = 0;
    this.preL.fill(0);
    this.preR.fill(0);
    for (let i = 0; i < 8; i++) {
      this.lines[i].ring.fill(0);
      this.lines[i].state = 0;
    }
  }

  /** The k-rate mood parameter already has a six-second glide. Interpolate
   * the moving pre-delay head between adjacent quanta to avoid zipper noise.
   * Genius loci (k-rate, glided by the bridge): `place` > 0 is a cliff's kodama (a later pre-delay, two lines'
   * first arrivals lifted into a ~120-130 ms echo, a drier hush), < 0 a damped warm anchorage (a one-pole
   * lowpass on the return); `enclosure` scales the early reflections (0 open sea … 0.5 neutral … 1 gorge/arch). */
  process(inputs: readonly Float32Array[], outputs: readonly Float32Array[], mood = 0, wet = 1, place = 0, enclosure = 0.5): void {
    const left = inputs[0], right = inputs[1] ?? left;
    const outL = outputs[0], outR = outputs[1];
    if (!outL?.length) return;
    if (this.idle && !left?.length && !right?.length) {
      outL.fill(0);
      outR?.fill(0);
      return;
    }
    mood = unit(mood);
    const p = Math.max(-1, Math.min(1, place || 0)), echo = p > 0 ? p : 0, enc = Number.isFinite(enclosure) ? unit(enclosure) : 0.5;
    // Unit stereo impulse calibration. The longer night tail carries more energy.
    const level = unit(wet) * (0.561 - 0.03 * mood) * (1 - 0.3 * echo);
    const er = 0.24 * (0.35 + 1.3 * enc) * (1 - 0.5 * echo), kodama = 0.5 * echo;
    const warm = 1 + Math.min(0, p) * Math.exp(-TAU * 1760 / this.sr);
    const sr = this.sr, lines = this.lines, x = this.x;
    const delay = Math.min(43, 24 + 11 * mood + 19 * echo) * sr / 1000;
    if (this.idle) this.delay = delay;
    const step = (delay - this.delay) / outL.length;
    this.tune(mood);
    for (let n = 0; n < outL.length; n++) {
      const a = clean(left?.[n] ?? 0), b = clean(right?.[n] ?? 0);
      this.delay += step;
      if (a || b) this.idle = false;
      if (this.idle) {
        outL[n] = 0;
        if (outR) outR[n] = 0;
        continue;
      }
      this.lowL = flush(this.lowL + this.hp * (a - this.lowL));
      this.lowR = flush(this.lowR + this.hp * (b - this.lowR));
      this.preL[this.pos] = flush(a - this.lowL);
      this.preR[this.pos] = flush(b - this.lowR);
      const preL = preRead(this.preL, this.pos - this.delay);
      const preR = preRead(this.preR, this.pos - this.delay);
      if (++this.pos === this.preL.length) this.pos = 0;
      const injectL = preL + 0.15 * preR, injectR = preR + 0.15 * preL;

      let erL = 0, erR = 0;
      for (let i = 0; i < 6; i++) {
        const j = 2 * i;
        const k = ER_LINES[i], ll = lines[k], rr = lines[k + 1];
        const p = ll.pos - this.taps[j], q = rr.pos - this.taps[j + 1];
        erL += ER_GAIN[i] * ll.ring[p < 0 ? p + ll.ring.length : p];
        erR += ER_GAIN[i] * rr.ring[q < 0 ? q + rr.ring.length : q];
      }
      for (let i = 0; i < 8; i++) {
        const l = lines[i];
        x[i] = read(l.ring, l.pos - l.length - sr * 0.00075 * l.sin);
        // Rotate each oscillator by a fixed angle without per-sample trig.
        const sin = l.sin * l.dc + l.cos * l.ds;
        l.cos = l.cos * l.dc - l.sin * l.ds;
        l.sin = sin;
      }
      let l = (x[0] + x[1] - x[2] - x[3] + x[4] + x[5] - x[6] - x[7]) * READ_GAIN + er * erL + kodama * x[7];
      let r = (x[0] - x[1] + x[2] - x[3] - x[4] + x[5] - x[6] + x[7]) * READ_GAIN + er * erR + kodama * x[6];
      if (warm < 1) { l = this.warmL = flush(this.warmL + warm * (l - this.warmL)); r = this.warmR = flush(this.warmR + warm * (r - this.warmR)); }
      else { this.warmL = l; this.warmR = r; }
      outL[n] = soft(l * level);
      if (outR) outR[n] = soft(r * level);

      hadamard(x);
      let peak = Math.max(Math.abs(l), Math.abs(r));
      for (let i = 0; i < 8; i++) {
        const d = lines[i];
        d.state = flush(d.gain * (1 - d.pole) * x[i] + d.pole * d.state);
        const value = flush(d.state + (i & 1 ? injectR : injectL));
        d.ring[d.pos] = value;
        if (++d.pos === d.ring.length) d.pos = 0;
        peak = Math.max(peak, Math.abs(value));
      }
      // Require quiet for longer than the entire pre-delay + longest line.
      if (a || b || peak >= QUIET) this.silentSamples = 0;
      else if (++this.silentSamples > sr * 0.15) this.drain();
    }
    this.delay = delay;
  }
}

type Params = { mood?: Float32Array; wet?: Float32Array; place?: Float32Array; enclosure?: Float32Array };
type ProcessorBaseConstructor = new () => {
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters?: Params): boolean;
};

interface WorkletGlobalScope {
  AudioWorkletProcessor?: unknown;
  registerProcessor?: (name: string, processorConstructor: ProcessorBaseConstructor) => void;
  sampleRate?: number;
}

const workletScope = globalThis as unknown as WorkletGlobalScope;
const ProcessorBase: ProcessorBaseConstructor =
  typeof workletScope.AudioWorkletProcessor === "function"
    ? (workletScope.AudioWorkletProcessor as ProcessorBaseConstructor)
    : class {
        process(_inputs: Float32Array[][], _outputs: Float32Array[][]): boolean {
          return true;
        }
      };

const silence: Float32Array[] = [];

export class PharosFdnReverbProcessor extends ProcessorBase {
  static get parameterDescriptors() {
    return [
      { name: "mood", minValue: 0, maxValue: 1, defaultValue: 0, automationRate: "k-rate" },
      { name: "wet", minValue: 0, maxValue: 1, defaultValue: 1, automationRate: "k-rate" },
      { name: "place", minValue: -1, maxValue: 1, defaultValue: 0, automationRate: "k-rate" },
      { name: "enclosure", minValue: 0, maxValue: 1, defaultValue: 0.5, automationRate: "k-rate" },
    ];
  }

  private readonly reverb = new ModulatedFdnReverb(workletScope.sampleRate);

  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters?: Params): boolean {
    this.reverb.process(inputs[0] ?? silence, outputs[0] ?? silence, parameters?.mood?.[0], parameters?.wet?.[0],
      parameters?.place?.[0], parameters?.enclosure?.[0]);
    return true;
  }
}

if (
  typeof workletScope.AudioWorkletProcessor === "function"
  && typeof workletScope.registerProcessor === "function"
) {
  workletScope.registerProcessor(REVERB_PROCESSOR_NAME, PharosFdnReverbProcessor);
}
