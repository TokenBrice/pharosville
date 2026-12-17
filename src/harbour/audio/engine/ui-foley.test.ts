import { describe, expect, it } from "vitest";
import {
  createUiFoley, foleyGrain, GLIDE_COOLDOWN_SEC, GRAIN_RATE, GRAIN_SEC, HOVER_COOLDOWN_SEC, HOVER_GAIN, HOVER_MAX, HOVER_SEC, panelHz, SAWARI_DB, SHIP_CLASS_HZ,
  type ShipClass,
} from "./ui-foley";
import { VoicePool } from "./voices";

class Param {
  value: number;
  readonly calls: Array<[string, ...unknown[]]> = [];
  constructor(v = 0) { this.value = v; }
  setValueAtTime(v: number, t: number) { this.calls.push(["set", v, t]); return this; }
  linearRampToValueAtTime(v: number, t: number) { this.calls.push(["linear", v, t]); return this; }
  exponentialRampToValueAtTime(v: number, t: number) { this.calls.push(["exp", v, t]); return this; }
  setTargetAtTime(v: number, t: number, tau: number) { this.calls.push(["target", v, t, tau]); return this; }
  setValueCurveAtTime(c: Float32Array, t: number, d: number) { this.calls.push(["curve", c, t, d]); return this; }
  cancelScheduledValues(t: number) { this.calls.push(["cancel", t]); return this; }
}
class Node {
  gain = new Param(1); frequency = new Param(350); Q = new Param(1); playbackRate = new Param(1);
  type = ""; buffer: unknown = null; loop = false;
  onended: ((ev: Event) => void) | null = null;
  started: number | null = null; stoppedAt: number | null = null; disconnected = false;
  readonly to: unknown[] = [];
  constructor(readonly kind: string) {}
  connect<T>(n: T): T { this.to.push(n); return n; }
  disconnect() { this.disconnected = true; }
  start(t = 0) { this.started = t; }
  stop(t = 0) { this.stoppedAt = t; }
}
class Ctx {
  sampleRate = 48000; currentTime = 0; buffers = 0;
  readonly nodes: Node[] = [];
  private make = (k: string) => () => { const n = new Node(k); this.nodes.push(n); return n; };
  createGain = this.make("gain"); createBiquadFilter = this.make("biquad");
  createOscillator = this.make("osc"); createBufferSource = this.make("source");
  createBuffer(_c: number, length: number, sampleRate: number) {
    this.buffers++;
    const b = { length, sampleRate, duration: length / sampleRate, data: new Float32Array(0), copyToChannel(d: Float32Array) { b.data = d.slice(); } };
    return b;
  }
  of(kind: string, from = 0) { return this.nodes.slice(from).filter((n) => n.kind === kind); }
  endAll() { for (const n of this.nodes) n.onended?.(new Event("ended")); }
}
const setup = (pool?: VoicePool) => {
  const ac = new Ctx(), dest = new Node("ui");
  return { ac, dest, f: createUiFoley(ac as unknown as BaseAudioContext, dest as unknown as AudioNode, pool) };
};

/** RBJ constant-0-dB-peak bandpass over `x` at `fs`. */
function bandpass(x: Float32Array, fs: number, hz: number, q: number): Float32Array {
  const w = (2 * Math.PI * hz) / fs, a = Math.sin(w) / (2 * q), a0 = 1 + a;
  const b0 = a / a0, b2 = -a / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - a) / a0, y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i]! + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]!; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

describe("ui foley: the washi hover", () => {
  it("stays ≤ −40 dBFS even K-weighted (+4 dB shelf bound) at its loudest centre, over its own 22 ms", () => {
    const ac = new Ctx(), grain = (foleyGrain(ac as unknown as BaseAudioContext) as unknown as { data: Float32Array }).data;
    const n = Math.round(HOVER_SEC * GRAIN_RATE);
    for (const hz of [1600, 2200, 2800]) {
      const y = bandpass(grain, GRAIN_RATE, hz, 1);
      let e = 0;
      for (let i = 0; i < n; i++) e += (y[i]! * HOVER_GAIN * Math.sin((Math.PI * i) / n) ** 2) ** 2;
      const db = 10 * Math.log10(e / n) + 4;   // K-weighting's high shelf adds at most ~+4 dB above 2 kHz
      expect(db).toBeLessThanOrEqual(-40);
    }
  });


  it("is strictly unpitched: a ≤ 30 ms bandpassed noise brush, no oscillator, one cached 2,560 B grain", () => {
    const { ac, dest, f } = setup();
    const v = f.hover(1);
    expect(v).toBeTruthy();
    expect(ac.of("osc")).toHaveLength(0);
    const [src] = ac.of("source");
    expect(src!.started).toBe(1);
    expect(src!.stoppedAt! - 1).toBeLessThanOrEqual(0.03);
    const bp = ac.of("biquad")[0]!;
    expect(bp.type).toBe("bandpass");
    expect(bp.frequency.value).toBeGreaterThanOrEqual(1600);
    expect(bp.frequency.value).toBeLessThanOrEqual(2800);
    expect(ac.of("gain").some((g) => g.to.includes(dest))).toBe(true);
    expect(Math.round(GRAIN_SEC * GRAIN_RATE) * 4).toBe(2560);
    f.hover(2); f.hover(3);
    expect(ac.buffers).toBe(1);
  });

  it("keeps a 150 ms cooldown and never more than two at once", () => {
    const { ac, f } = setup();
    expect(f.hover(1)).toBeTruthy();
    expect(f.hover(1 + HOVER_COOLDOWN_SEC - 0.01)).toBeNull();
    expect(f.hover(1 + HOVER_COOLDOWN_SEC)).toBeTruthy();
    expect(HOVER_MAX).toBe(2);
    // two still sounding (the clock has not moved): a third, past its cooldown, waits
    const held = setup();
    held.ac.currentTime = 0;
    const a = held.f.hover(0), b = held.f.hover(0.0001 + HOVER_COOLDOWN_SEC);
    expect(a && b).toBeTruthy();
    expect(held.f.hover(0.0002 + 2 * HOVER_COOLDOWN_SEC)).toBeNull();
    expect(ac.of("osc")).toHaveLength(0);
  });
});

describe("ui foley: selecting a ship", () => {
  const oscHz = (ac: Ctx, from = 0) => ac.of("osc", from).map((o) => o.frequency.value);

  it("plucks a supply-weighted lattice pitch: flagship < large < medium < small < skiff", () => {
    const order: ShipClass[] = ["flagship", "large", "medium", "small", "skiff"];
    const hz = order.map((c) => SHIP_CLASS_HZ[c]);
    for (let i = 1; i < hz.length; i++) expect(hz[i]!).toBeGreaterThan(hz[i - 1]!);
    expect(hz).toEqual([146.83, expect.closeTo(195.773, 3), expect.closeTo(220.245, 3), expect.closeTo(293.66, 6), expect.closeTo(440.49, 6)]);
    for (const c of order) {
      const { ac, f } = setup();
      f.select({ sizeClass: c }, 1);
      expect(Math.min(...oscHz(ac))).toBeCloseTo(SHIP_CLASS_HZ[c], 6);
    }
  });

  it("adds the sawari ONLY for an active depeg whose peg reading is current", () => {
    const count = (opts: { activeDepeg?: boolean; pegCurrent?: boolean }) => {
      const { ac, f } = setup();
      f.select({ sizeClass: "medium", ...opts }, 1);
      return oscHz(ac);
    };
    const base = count({});
    expect(count({ activeDepeg: true, pegCurrent: false })).toEqual(base);
    expect(count({ activeDepeg: false, pegCurrent: true })).toEqual(base);
    const sawari = count({ activeDepeg: true, pegCurrent: true });
    expect(sawari.length).toBe(base.length + 2);
    const f0 = SHIP_CLASS_HZ.medium;
    expect(sawari).toEqual(expect.arrayContaining([expect.closeTo(7 * f0, 6), expect.closeTo(9 * f0, 6)]));
    expect(SAWARI_DB).toBe(-28);
  });

  it("taps a dry hinoki body (a damped noise impulse through 900 Hz) and cleans every node up", () => {
    const { ac, f } = setup();
    f.select({ sizeClass: "small" }, 1);
    expect(ac.of("biquad").some((b) => b.type === "bandpass" && b.frequency.value === 900)).toBe(true);
    ac.endAll();
    expect(ac.nodes.every((n) => n.disconnected)).toBe(true);
  });

  it("enters the pool's ui lane (cap 2) at priority 0", () => {
    const pool = new VoicePool(() => 0);
    const { f } = setup(pool);
    expect(f.select({ sizeClass: "skiff" }, 0)).toBeTruthy();
    expect(f.panel("open", 0, undefined, 0)).toBeTruthy();
    expect(pool.laneCount("ui")).toBe(2);
  });
});

describe("ui foley: panels and the camera glide", () => {
  const notes = (kind: "open" | "close" | "page", finalRel: number, scale?: readonly number[]) => {
    const { ac, f } = setup();
    f.panel(kind, finalRel, scale, 1);
    // each note is a fundamental and its soft 2nd harmonic: read the fundamentals in start order
    const o = ac.of("osc");
    return o.filter((_x, i) => i % 2 === 0).map((x) => ({ hz: x.frequency.value, t: x.started! }));
  };

  it("opens on a rising fifth (final → final + 7) and closes on the final", () => {
    for (const fin of [0, 5, 7]) {
      const open = notes("open", fin);
      expect(open.map((n) => n.hz)).toEqual([expect.closeTo(panelHz(fin), 6), expect.closeTo(panelHz(fin + 7), 6)]);
      expect(open[1]!.t).toBeGreaterThan(open[0]!.t);
      expect(open[1]!.hz / open[0]!.hz).toBeCloseTo(1.5, 6);
      expect(notes("close", fin).map((n) => n.hz)).toEqual([expect.closeTo(panelHz(fin), 6)]);
    }
    expect(notes("page", 0).map((n) => n.hz)).toEqual([expect.closeTo(panelHz(5), 6)]);
  });

  it("keeps the open's upper note on the mood's scale: winter [0,1,5,7,8] on A answers with the octave D, not E", () => {
    const winter = [0, 1, 5, 7, 8], pc = (hz: number) => ((Math.round(12 * Math.log2(hz / panelHz(0))) % 12) + 12) % 12;
    const open = notes("open", 7, winter);
    expect(open.map((n) => n.hz)).toEqual([expect.closeTo(panelHz(7), 6), expect.closeTo(panelHz(12), 6)]);
    expect(open.every((n) => winter.includes(pc(n.hz)))).toBe(true);
    // a fifth already on the scale stays the fifth; off it with the fourth free, the fourth
    expect(notes("open", 0, winter).map((n) => n.hz)).toEqual([expect.closeTo(panelHz(0), 6), expect.closeTo(panelHz(7), 6)]);
    expect(notes("open", 5, [1, 5, 10]).map((n) => n.hz)).toEqual([expect.closeTo(panelHz(5), 6), expect.closeTo(panelHz(10), 6)]);
    expect(notes("open", 5, [1, 5]).map((n) => n.hz)).toEqual([expect.closeTo(panelHz(5), 6), expect.closeTo(panelHz(17), 6)]);
  });

  it("breathes a glide only above speed 0.25, never under reduced motion, at most once per 4 s", () => {
    const { ac, f } = setup();
    expect(f.glide(1, true, 1)).toBeNull();
    expect(f.glide(0.2, false, 1)).toBeNull();
    expect(ac.nodes).toHaveLength(0);
    expect(f.glide(0.8, false, 1)).toBeTruthy();
    expect(ac.of("osc")).toHaveLength(0);
    const bp = ac.of("biquad")[0]!;
    expect(bp.frequency.calls).toEqual(expect.arrayContaining([["set", 400, 1], ["exp", 800, expect.closeTo(1.38, 6)]]));
    expect(f.glide(1, false, 1 + GLIDE_COOLDOWN_SEC - 0.1)).toBeNull();
    expect(f.glide(1, false, 1 + GLIDE_COOLDOWN_SEC)).toBeTruthy();
  });
});

describe("ui foley: voice lifetimes", () => {
  it("a select or panel voice lives as long as its pluck: the short tap's grain is never its primary source", () => {
    const { ac, f } = setup();
    for (const v of [f.select({ sizeClass: "small" }, 1), f.panel("open", 0, undefined, 1)]) {
      expect((v!.source as unknown as Node).kind).toBe("osc");
      expect((v!.source as unknown as Node).stoppedAt).toBe(v!.stopAt);
    }
    expect(ac.of("source")).toHaveLength(2);
  });
});
