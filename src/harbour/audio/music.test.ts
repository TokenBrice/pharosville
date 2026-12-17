import { afterEach, describe, expect, it, vi } from "vitest";
import { VOICE_CAP, VOICE_LANES } from "./engine/mix";
import { VoicePool } from "./engine/voices";
import { isLatticeMidi } from "./music/music-clock";
import { SHELTER_DB } from "./music/music-director";
import type { ScheduledNote } from "./music/score-kit";
import {
  DEFAULT_MASTER_GAIN, daySeed, directorInput, Music, MUSIC_PCM_BUDGET_BYTES, MUSIC_PINK_BYTES, MUSIC_RESUME_RESET_MS,
  type MusicOptions,
} from "./music";
import { SILK_PCM_BUDGET_BYTES } from "./synth/silk-pluck";

/** Just enough of a context for the music's voices: every param records its automation. */
class Param {
  value: number;
  readonly calls: Array<[string, ...number[]]> = [];
  constructor(v = 0) { this.value = v; }
  setValueAtTime(v: number, t: number) { this.calls.push(["set", v, t]); return this; }
  linearRampToValueAtTime(v: number, t: number) { this.calls.push(["linear", v, t]); return this; }
  exponentialRampToValueAtTime(v: number, t: number) { this.calls.push(["exp", v, t]); return this; }
  setTargetAtTime(v: number, t: number, tau: number) { this.calls.push(["target", v, t, tau]); return this; }
  setValueCurveAtTime(_c: Float32Array, t: number, d: number) { this.calls.push(["curve", t, d]); return this; }
  cancelScheduledValues(t: number) { this.calls.push(["cancel", t]); return this; }
}
class Node {
  gain = new Param(1); frequency = new Param(350); Q = new Param(1); detune = new Param(); pan = new Param(); playbackRate = new Param(1);
  type = ""; buffer: unknown = null; loop = false;
  onended: ((ev: Event) => void) | null = null;
  started: number | null = null;
  stoppedAt: number | null = null;
  disconnected = false;
  connect<T>(n: T): T { return n; }
  disconnect() { this.disconnected = true; }
  start(t = 0) { this.started = t; }
  stop(t = 0) { this.stoppedAt = t; }
  setPeriodicWave() {}
}
class Ctx {
  sampleRate = 48000;
  currentTime = 0;
  state = "running";
  readonly sources: Node[] = [];
  readonly destination = new Node();
  private source = () => { const n = new Node(); this.sources.push(n); return n; };
  createGain = () => new Node(); createBiquadFilter = () => new Node(); createStereoPanner = () => new Node();
  createOscillator = this.source; createBufferSource = this.source;
  createPeriodicWave = () => ({});
  createBuffer(channels: number, length: number, sr: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      length, sampleRate: sr, numberOfChannels: channels, duration: length / sr,
      copyToChannel: (pcm: Float32Array, ch: number, o = 0) => data[ch]!.set(pcm, o), getChannelData: (ch: number) => data[ch]!,
    };
  }
}

const made: Music[] = [];
function music(opts: MusicOptions = {}, seed = 7) {
  const ac = new Ctx(), notes: ScheduledNote[] = [];
  const m = new Music(ac as unknown as BaseAudioContext, new Node() as unknown as AudioNode, seed, {
    manual: true, onNote: (n) => notes.push(n), ...opts,
  });
  made.push(m);
  return { ac, m, notes };
}
/** Step the music every 250 ms of audio time over [from, to). */
function run(ac: Ctx, m: Music, from: number, to: number): void {
  for (let t = from; t < to; t += 0.25) { ac.currentTime = t; m.step(); }
}
afterEach(async () => {
  for (const m of made.splice(0)) await m.dispose(false);
  vi.restoreAllMocks();
});

describe("Ink & Air: the music engine (Phase 2A)", () => {
  it("one piece per calendar day: the same day seeds the same, another day differently", () => {
    const a = daySeed(new Date(2026, 9, 24, 9)), b = daySeed(new Date(2026, 9, 24, 21)), c = daySeed(new Date(2026, 9, 25, 9));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    // the legacy hash, unchanged
    expect(daySeed(new Date(2026, 0, 1))).toBe(daySeed(new Date(2026, 0, 1, 23, 59)));
  });

  it("opens with the Awakening on its first steps: the baren at once, the hanko tine by 3.5 s", () => {
    const { ac, m, notes } = music();
    m.set({ hour: 10, night: 0 });
    run(ac, m, 0, 3.5);
    const awakening = notes.filter((n) => n.isAwakening);
    expect(awakening.length).toBeGreaterThanOrEqual(3);
    expect(awakening[0]!.voice).toBe("baren");
    expect(awakening[0]!.t).toBeLessThan(0.1);
    expect(awakening.some((n) => n.voice === "feltTine" && n.t <= 3.5)).toBe(true);
    expect(m.nowSounding).not.toBe("");
  });

  it("plays only exact 3-limit lattice pitches, never late and never all at once", () => {
    const { ac, m, notes } = music();
    m.set({ hour: 14 });
    const late: number[] = [];
    for (let t = 0; t < 900; t += 0.25) {
      ac.currentTime = t;
      const before = notes.length;
      m.step();
      for (const n of notes.slice(before)) if (n.t < t + 0.01) late.push(n.t);
    }
    expect(late).toEqual([]);
    expect(notes.length).toBeGreaterThan(40);
    for (const n of notes) if (n.voice !== "baren") expect(isLatticeMidi(n.midi)).toBe(true);
  });

  it("never mutes in rain or storm: shelters in Rain on the Stone Garden, keeps singing, and steps back 2 dB once", () => {
    const { ac, m, notes } = music();
    const gain = m.musicOut.gain as unknown as Param;
    m.set({ hour: 12, rain: 0.6, storm: 0.7 });
    run(ac, m, 0, 600);
    const late = notes.filter((n) => n.t > 120);
    expect(late.length).toBeGreaterThan(10);
    expect(late.some((n) => n.movement === "rain-stone-garden")).toBe(true);
    expect(m.nowSounding).toContain("sheltered in rain");
    // the director's shelter trim (−2 dB on every note) is the only one: the output never moves with the weather
    expect(SHELTER_DB).toBe(-2);
    expect(gain.calls.filter((c) => c[0] === "target")).toHaveLength(0);
    expect(gain.value).toBeCloseTo(DEFAULT_MASTER_GAIN, 9);
    m.set({ rain: 0, storm: 0 });
    run(ac, m, 600, 601);
    expect(gain.calls.filter((c) => c[0] === "target")).toHaveLength(0);
  });

  it("calibrates its output at DEFAULT_MASTER_GAIN (+5.1 dB), and an explicit masterGain still wins", () => {
    expect(20 * Math.log10(DEFAULT_MASTER_GAIN)).toBeCloseTo(5.1, 1);
    expect(music().m.musicOut.gain.value).toBe(DEFAULT_MASTER_GAIN);
    expect(music({ masterGain: 0.5 }).m.musicOut.gain.value).toBe(0.5);
  });

  it("counts a registered voice's PCM in bytes and releases it on dispose (Phase 2B banks)", async () => {
    const { m } = music();
    const base = m.bytes;
    const dispose = vi.fn(), replaced = vi.fn();
    m.registerVoice("woodMarimba", () => null, { bytes: () => 1234, dispose: replaced });
    expect(m.bytes).toBe(base + 1234);
    m.registerVoice("woodMarimba", () => null, { bytes: () => 4321, dispose });
    expect(replaced).toHaveBeenCalledOnce();
    expect(m.bytes).toBe(base + 4321);
    await m.dispose(false);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("a short pause hands the consumed lookahead back: nothing starts while paused and resume plays it on time", () => {
    const { ac, m, notes } = music();
    m.set({ hour: 10 });
    let wall = 5_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => wall);
    // step until the clock freezes (a suspended context) with notes already handed out ahead of it
    let t = 0;
    const aheadOf = () => notes.filter((n) => n.t >= ac.currentTime + 0.01);
    do { ac.currentTime = t; m.step(); t += 0.25; } while (aheadOf().length === 0 && t < 120);
    const now = ac.currentTime;
    const ahead = aheadOf().map((n) => `${n.t}|${n.midi}`);
    expect(ahead.length).toBeGreaterThan(0);
    const poll = vi.spyOn(m.director, "poll");
    m.pause();
    wall += 2000;
    m.resume();
    m.step();
    expect(poll.mock.calls[0]![0]).toBeCloseTo(now, 9);
    const again = notes.slice(-ahead.length).map((n) => `${n.t}|${n.midi}`);
    for (const k of ahead) expect(again).toContain(k);
  });

  it("holds its PCM inside MUSIC_PCM_BUDGET_BYTES: the silk bank (≤ 1.6 MiB) and the shared 38 KB pink buffer", () => {
    const { m } = music();
    expect(m.bytes).toBeGreaterThan(1.4 * 1024 * 1024);
    expect(m.bytes).toBeLessThanOrEqual(SILK_PCM_BUDGET_BYTES + MUSIC_PINK_BYTES);
    expect(m.bytes).toBeLessThanOrEqual(MUSIC_PCM_BUDGET_BYTES);
    expect(MUSIC_PCM_BUDGET_BYTES).toBeLessThanOrEqual(2.1 * 1024 * 1024);
  });

  it("admits every one-shot into the shared pool's music lane (≤ 8 of VOICE_CAP 20) and releases them on dispose", async () => {
    const ac = new Ctx();
    const pool = new VoicePool(() => ac.currentTime);
    const admit = vi.spyOn(pool, "admit");
    const m = new Music(ac as unknown as BaseAudioContext, new Node() as unknown as AudioNode, 11, { manual: true, voices: pool });
    m.set({ hour: 9 });
    let most = 0;
    for (let t = 0; t < 300; t += 0.25) {
      ac.currentTime = t;
      m.step();
      pool.sweep(t);
      most = Math.max(most, pool.laneCount("music"));
      expect(pool.size).toBeLessThanOrEqual(VOICE_CAP);
    }
    expect(admit).toHaveBeenCalled();
    for (const [spec] of admit.mock.calls) expect(spec.lane).toBe("music");
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(VOICE_LANES.music);
    expect(VOICE_LANES).toEqual({ music: 8, world: 5, ui: 2, ceremonial: 5 });
    await m.dispose(false);
    expect(pool.laneCount("music")).toBe(0);
    expect(pool.retiringCount).toBe(0);
  });

  it("tells the ambience when a phrase sings (the 561 Hz pocket), and lets it go on dispose", async () => {
    const calls: boolean[] = [];
    const { ac, m } = music({ onPhraseActive: (a) => calls.push(a) });
    m.set({ hour: 10 });
    run(ac, m, 0, 120);
    expect(calls).toContain(true);
    expect(calls).toContain(false);
    // only transitions, never repeats
    for (let i = 1; i < calls.length; i++) expect(calls[i]).not.toBe(calls[i - 1]);
    if (calls[calls.length - 1]) {
      await m.dispose(false);
      expect(calls[calls.length - 1]).toBe(false);
    }
  });

  it("reports the now-sounding label only when it changes", () => {
    const labels: string[] = [];
    const { ac, m } = music({ onNowSounding: (l) => labels.push(l) });
    m.set({ hour: 10 });
    run(ac, m, 0, 30);
    expect(labels.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < labels.length; i++) expect(labels[i]).not.toBe(labels[i - 1]);
  });

  it("returns from a long hidden gap with a fresh, gentle Awakening instead of the stale plan", () => {
    const { ac, m, notes } = music();
    let wall = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => wall);
    const reset = vi.spyOn(m.director, "resetForResume");
    m.set({ hour: 10 });
    run(ac, m, 0, 60);
    m.pause();
    wall += MUSIC_RESUME_RESET_MS / 2;
    m.resume();
    expect(reset).not.toHaveBeenCalled();
    m.pause();
    wall += MUSIC_RESUME_RESET_MS + 1;
    notes.length = 0;
    m.resume();
    expect(reset).toHaveBeenCalledOnce();
    run(ac, m, 60, 64);
    expect(notes[0]?.isAwakening).toBe(true);
  });

  it("holds Kentō at 0 cents in Phase 2A unless enabled, and lets setKentoCents drive it", () => {
    const { ac, m } = music();
    const reed = (m as unknown as { reed: { setKentoDetuneCents(c: number, t: number): void } }).reed;
    const kento = vi.spyOn(reed, "setKentoDetuneCents");
    m.set({ hour: 10, stale: true });
    run(ac, m, 0, 60);
    expect(kento).not.toHaveBeenCalled();
    m.setKentoCents(5);
    run(ac, m, 60, 70);
    expect(kento.mock.calls.map((c) => c[0])).toEqual([5]);
    const on = music({ kentoEnabled: true });
    const reedOn = (on.m as unknown as { reed: { setKentoDetuneCents(c: number, t: number): void } }).reed;
    const kentoOn = vi.spyOn(reedOn, "setKentoDetuneCents");
    on.m.set({ hour: 10, stale: true });
    run(on.ac, on.m, 0, 60);
    expect(kentoOn.mock.calls.map((c) => c[0])).toContain(5);
  });

  it("maps legacy and partial inputs to safe director defaults", () => {
    const d = directorInput({ night: 1, storm: 0, rain: 0, attention: 1 });
    expect(d).toMatchObject({ night: 1, hour: 22, dewsKnown: true, psiLit: true, stale: false, fog: 0, snow: 0 });
    expect(directorInput({}).hour).toBe(12);
    expect(directorInput({ storm: Number.NaN, attention: 7 })).toMatchObject({ storm: 0, attention: 1 });
  });

  it("runs on a minimal context without throwing (no PCM, no air)", () => {
    const bare = { currentTime: 0, sampleRate: 48000, createGain: () => new Node() } as unknown as BaseAudioContext;
    const m = new Music(bare, new Node() as unknown as AudioNode, 3, { manual: true });
    made.push(m);
    expect(() => { m.set({ hour: 10 }); m.step(); m.pause(); m.resume(); }).not.toThrow();
  });
});
