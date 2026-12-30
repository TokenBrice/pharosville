// Lightweight AudioContext stub and spectral analysis helpers shared by voices-core.test.ts and voices-ext.test.ts.

export type ParamEvent =
  | { kind: "set"; time: number; value: number }
  | { kind: "linear" | "exp"; time: number; value: number }
  | { kind: "target"; time: number; value: number; tau: number }
  | { kind: "curve"; time: number; dur: number; curve: Float32Array };

/** What a param reads its computed `value` at: its owning context's clock (a browser reports the value at currentTime). */
export interface ParamClock { readonly currentTime: number; readonly strict?: boolean }
const UNOWNED: ParamClock = { currentTime: 0 };

/** Real Web Audio takes no NaN or Infinity (TypeError) and no negative time (RangeError); a strict context refuses them too. */
function finite(owner: ParamClock, what: string, ...values: number[]) {
  if (owner.strict && !values.every(Number.isFinite)) throw new TypeError(`${what}: the provided value is non-finite (${values.join(", ")})`);
}
function atTime(owner: ParamClock, what: string, time: number) {
  finite(owner, what, time);
  if (owner.strict && time < 0) throw new RangeError(`${what}: the time ${time} is negative`);
}

export class FakeParam {
  events: ParamEvent[] = [];
  /** `clock` is the owning node's context; never a shared clock, so interleaved contexts each read their own time. */
  constructor(private base: number, private readonly clock: ParamClock = UNOWNED) {}
  get value(): number { return this.events.length ? this.at(this.clock.currentTime) : this.base; }
  set value(v: number) { finite(this.clock, "value", v); this.base = v; }
  private add(e: ParamEvent) {
    atTime(this.clock, e.kind, e.time);
    if (e.kind === "curve") finite(this.clock, e.kind, e.dur, ...e.curve);
    else finite(this.clock, e.kind, e.value, ...(e.kind === "target" ? [e.tau] : []));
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
  cancelScheduledValues(time: number) { atTime(this.clock, "cancelScheduledValues", time); this.events = this.events.filter((e) => e.time < time); return this; }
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

export class FakeNode {
  readonly out = new Set<unknown>();
  /** Whole-node `disconnect()` calls; `disconnect(dest)` drops one edge and is listed in `dropped`. */
  disconnects = 0;
  readonly dropped: unknown[] = [];
  readonly ports: [unknown, number, number][] = [];
  constructor(readonly ctx: FakeContext, readonly kind: string) { ctx.nodes.push(this); }
  connect<T>(dest: T, output = 0, input = 0): T { this.ports.push([dest, output, input]); this.out.add(dest); return dest; }
  disconnect(dest?: unknown) {
    if (dest === undefined) { this.disconnects++; this.out.clear(); return; }
    if (!this.out.delete(dest) && this.ctx.strict) throw new Error("InvalidAccessError: the given destination is not connected");
    this.dropped.push(dest);
  }
}

export class FakeGain extends FakeNode { readonly gain = new FakeParam(1, this.ctx); }
export class FakeBiquad extends FakeNode {
  type = "lowpass"; readonly frequency = new FakeParam(350, this.ctx); readonly Q = new FakeParam(1, this.ctx); readonly gain = new FakeParam(0, this.ctx); readonly detune = new FakeParam(0, this.ctx);
}
export class FakePanner extends FakeNode { readonly pan = new FakeParam(0, this.ctx); }
export class FakeDelay extends FakeNode { readonly delayTime = new FakeParam(0, this.ctx); }
export class FakeSource extends FakeNode {
  started: number | null = null; stoppedAt: number | null = null; offset = 0; onended: (() => void) | null = null; ended = false;
  start(t = 0, offset = 0) { if (this.started !== null) throw new Error("InvalidStateError: started twice"); atTime(this.ctx, "start", t); atTime(this.ctx, "start offset", offset); this.started = t; this.offset = offset; }
  stop(t = 0) { if (this.started === null) throw new Error("InvalidStateError: not started"); atTime(this.ctx, "stop", t); this.stoppedAt = t; }
  end() { if (this.ended || this.started === null) return; this.ended = true; this.onended?.(); }
}
export class FakeOsc extends FakeSource {
  readonly frequency = new FakeParam(440, this.ctx); readonly detune = new FakeParam(0, this.ctx); wave: unknown = null;
  setPeriodicWave(w: unknown) { this.wave = w; }
}
export class FakeBufferSource extends FakeSource {
  buffer: FakeBuffer | null = null; loop = false; readonly playbackRate = new FakeParam(1, this.ctx); readonly detune = new FakeParam(0, this.ctx);
}
export class FakeBuffer {
  readonly data: Float32Array[];
  constructor(readonly numberOfChannels: number, readonly length: number, readonly sampleRate: number) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  get duration() { return this.length / this.sampleRate; }
  copyToChannel(src: Float32Array, ch: number) { this.data[ch].set(src); }
  getChannelData(ch: number) { return this.data[ch]; }
}
export class FakeContext {
  currentTime = 0;
  readonly nodes: FakeNode[] = [];
  readonly waves: { re: Float32Array; im: Float32Array }[] = [];
  readonly destination: FakeGain;
  /** `strict` (opt-in) refuses non-finite values and times, negative times and unknown disconnects, as a browser does. */
  readonly strict: boolean;
  constructor(readonly sampleRate = 48000, { strict = false }: { strict?: boolean } = {}) {
    this.strict = strict;
    this.destination = new FakeGain(this, "destination");
  }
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
export class StereoContext extends FakeContext {
  createChannelSplitter() { return new FakeNode(this, "splitter"); }
  createChannelMerger() { return new FakeNode(this, "merger"); }
  createDelay() { return new FakeDelay(this, "delay"); }
}
/** A context whose `resume()` / `suspend()` stay pending until the test calls `settle()`, to hold a race open. */
export class DeferredContext extends FakeContext {
  state: "suspended" | "running" = "suspended";
  private readonly pending: (() => void)[] = [];
  private defer(state: "suspended" | "running") {
    return new Promise<void>((resolve) => { this.pending.push(() => { this.state = state; resolve(); }); });
  }
  resume() { return this.defer("running"); }
  suspend() { return this.defer("suspended"); }
  /** Settles every pending call in order. */
  settle() { for (const done of this.pending.splice(0)) done(); }
}

export const asAc = (c: FakeContext) => c as unknown as BaseAudioContext;
export const asNode = (n: FakeNode) => n as unknown as AudioNode;
/** A voice's output gain, as the stub param. */
export const outOf = (v: { gain: GainNode } | null | undefined) => (v?.gain.gain as unknown as FakeParam);
export const ofKind = <T extends FakeNode>(ctx: FakeContext, cls: new (...a: never[]) => T, from = 0) => ctx.nodes.slice(from).filter((n): n is T => n instanceof cls);
/** Every node created since `from`, except the destination. */
export const created = (ctx: FakeContext, from: number) => ctx.nodes.slice(from).filter((n) => n !== ctx.destination);
export const ALL_DISCONNECTED = (ns: FakeNode[]) => ns.every((n) => n.disconnects > 0);

export function spectrum(x: Float32Array): Float64Array {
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

export function band(p: Float64Array, sr: number, lo: number, hi: number): number {
  let s = 0;
  const df = sr / 1024;
  for (let k = 0; k < p.length; k++) if (k * df >= lo && k * df < hi) s += p[k];
  return s;
}

/** Autocorrelation pitch over [a, b) s near `f` (± 6 %), parabolic peak. */
export function pitch(x: Float32Array, sr: number, a: number, b: number, f: number): number {
  const i0 = Math.floor(a * sr), i1 = Math.floor(b * sr);
  const ac = (lag: number) => { let s = 0; for (let i = i0; i + lag < i1; i++) s += x[i] * x[i + lag]; return s; };
  let best = 0, bestV = -Infinity;
  for (let lag = Math.floor(sr / f / 1.06); lag <= Math.ceil((sr / f) * 1.06); lag++) { const v = ac(lag); if (v > bestV) { bestV = v; best = lag; } }
  const y0 = ac(best - 1), y2 = ac(best + 1), d = (y0 - y2) / (2 * (y0 - 2 * bestV + y2));
  return sr / (best + (Number.isFinite(d) ? d : 0));
}

export const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
