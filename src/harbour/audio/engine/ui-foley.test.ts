import { describe, expect, it } from "vitest";
import {
  createUiFoley, GLIDE_COOLDOWN_SEC, GRAIN_RATE, GRAIN_SEC, HOVER_COOLDOWN_SEC, HOVER_MAX, panelHz, SAWARI_DB, SHIP_CLASS_HZ,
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
    return { length, sampleRate, duration: length / sampleRate, copyToChannel() {} };
  }
  of(kind: string, from = 0) { return this.nodes.slice(from).filter((n) => n.kind === kind); }
  endAll() { for (const n of this.nodes) n.onended?.(new Event("ended")); }
}
const setup = (pool?: VoicePool) => {
  const ac = new Ctx(), dest = new Node("ui");
  return { ac, dest, f: createUiFoley(ac as unknown as BaseAudioContext, dest as unknown as AudioNode, pool) };
};

describe("ui foley: the washi hover", () => {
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
    expect(f.panel("open", 0, 0)).toBeTruthy();
    expect(pool.laneCount("ui")).toBe(2);
  });
});

describe("ui foley: panels and the camera glide", () => {
  const notes = (kind: "open" | "close" | "page", finalRel: number) => {
    const { ac, f } = setup();
    f.panel(kind, finalRel, 1);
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
    for (const v of [f.select({ sizeClass: "small" }, 1), f.panel("open", 0, 1)]) {
      expect((v!.source as unknown as Node).kind).toBe("osc");
      expect((v!.source as unknown as Node).stoppedAt).toBe(v!.stopAt);
    }
    expect(ac.of("source")).toHaveLength(2);
  });
});
