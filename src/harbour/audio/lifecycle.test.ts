// @vitest-environment jsdom
import type { ServiceMap, Services } from "../engine/services";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import { Ambience, ONRAMP, type AmbienceInputs } from "./ambience";
import { ClipBank } from "./bank";
import { AudioBeds } from "./beds/audio-beds";
import type { ClipKind } from "./dsp";
import { Feeder } from "./feed";
import { DEFAULT_MASTER_GAIN, Music } from "./music";
import { SEA_STATES } from "../ocean/waves";
import { CLOSE_AFTER_MS, getSoundController, STOP_FADE_MS, TRIM_AFTER_MS, type SoundController } from "./controller";

class AudioParamStub {
  value: number;
  constructor(v = 0) { this.value = v; }
  setValueAtTime(..._args: unknown[]) { return this; }
  linearRampToValueAtTime(..._args: unknown[]) { return this; }
  exponentialRampToValueAtTime(..._args: unknown[]) { return this; }
  setTargetAtTime(..._args: unknown[]) { return this; }
  cancelScheduledValues(..._args: unknown[]) { return this; }
  setValueCurveAtTime(..._args: unknown[]) { return this; }
}

class AudioNodeStub {
  gain = new AudioParamStub(1);
  frequency = new AudioParamStub(350);
  Q = new AudioParamStub(1);
  detune = new AudioParamStub();
  threshold = new AudioParamStub();
  knee = new AudioParamStub();
  ratio = new AudioParamStub();
  attack = new AudioParamStub();
  release = new AudioParamStub();
  pan = new AudioParamStub();
  playbackRate = new AudioParamStub(1);
  offset = new AudioParamStub();
  buffer: AudioBuffer | null = null;
  loop = false;
  type = "";
  curve: Float32Array | null = null;
  oversample = "none";
  channelCount = 2;
  channelCountMode = "max";
  channelInterpretation = "speakers";
  onended: (() => void) | null = null;
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
  setPeriodicWave() {}
  connect<T>(node: T): T { return node; }
}

class AudioContextStub extends EventTarget {
  static instances: AudioContextStub[] = [];
  sampleRate = 48000;
  currentTime = 0;
  state = "running";
  destination = new AudioNodeStub();
  sources: AudioNodeStub[] = [];
  resume = vi.fn(async () => { this.state = "running"; });
  suspend = vi.fn(async () => { this.state = "suspended"; });
  close = vi.fn(async () => { this.state = "closed"; });
  constructor(readonly options?: AudioContextOptions) { super(); AudioContextStub.instances.push(this); }
  change(state: string): void { this.state = state; this.dispatchEvent(new Event("statechange")); }
  createGain = () => new AudioNodeStub();
  createBiquadFilter = () => new AudioNodeStub();
  createStereoPanner = () => new AudioNodeStub();
  createDynamicsCompressor = () => new AudioNodeStub();
  createWaveShaper = () => new AudioNodeStub();
  createOscillator = () => new AudioNodeStub();
  createChannelSplitter = () => new AudioNodeStub();
  createChannelMerger = () => new AudioNodeStub();
  createConstantSource = () => new AudioNodeStub();
  createPeriodicWave = () => ({});
  createBufferSource = () => {
    const source = new AudioNodeStub();
    this.sources.push(source);
    return source;
  };
  createBuffer(channels: number, length: number, sr: number): AudioBuffer {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    // Only the PCM API used by the synthesisers is modelled at this Web Audio test boundary.
    return {
      length, sampleRate: sr, numberOfChannels: channels, duration: length / sr,
      copyToChannel: (pcm: Float32Array, ch: number, offset = 0) => data[ch]!.set(pcm, offset),
      getChannelData: (ch: number) => data[ch]!,
    } as unknown as AudioBuffer;
  }
}

function engineContext(): EngineContext {
  // The controller reads these engine services; no renderer or world systems are needed in this test.
  return {
    services: new Map<string, unknown>() as Services,
    rig: { distance: 300 },
    uniforms: { uNight: { value: 0 } },
    timeOfDay: { hour: 9 },
  } as unknown as EngineContext;
}

const audioContext = (ac: AudioContextStub) => ac as unknown as AudioContext;

interface Graph {
  rnd(): number;
  play(kind: ClipKind, at: number, level: number, pan?: number, rate?: number, dist?: number, back?: number): number;
  next: { wave: number; press: number };
  pendingThunder: Array<{ at: number; near: boolean }>;
  thunders: unknown[];
  beds: AudioBeds | null;
  born: number;
}

let ambiences: Ambience[] = [];
function scene(inputs: Partial<AmbienceInputs> = {}) {
  const ac = new AudioContextStub(), amb = new Ambience(audioContext(ac), { seed: 7, manual: true });
  ambiences.push(amb);
  // Inspect scheduling and the beds' inputs, without rendering PCM or exposing test-only runtime APIs.
  const graph = amb as unknown as Graph;
  vi.spyOn(graph, "rnd").mockReturnValue(0.5);
  const play = vi.spyOn(graph, "play").mockReturnValue(1);
  const beds = vi.spyOn(graph.beds!, "update");
  const duck = vi.spyOn(amb.engine.graph, "duck");
  amb.set(inputs);
  ac.currentTime = 10;
  return { ac, amb, graph, play, beds, duck };
}

beforeEach(() => {
  localStorage.clear();
  AudioContextStub.instances = [];
  ambiences = [];
  vi.stubGlobal("AudioContext", AudioContextStub);
  // Lifecycle tests never spend time generating actual clips (DSP has its own deterministic suite).
  vi.spyOn(ClipBank.prototype, "work").mockReturnValue(false);
});
afterEach(async () => {
  for (const amb of ambiences) await amb.dispose(false);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("harbour sound: the scheduler on the beds", () => {
  it("surf size, period and the beds' sea follow all four sea states independently of DEWS", () => {
    const sizes: number[] = [], periods: number[] = [];
    const now = 19; // beyond even the latest seeded calm arrival
    for (const state of SEA_STATES) {
      const sea: AmbienceInputs["sea"] = [state.amp, state.chop, state.caps, state.bands];
      const calm = scene({ sea, seaAvailable: true, storm: 0, wind: 0, rain: 0 });
      const storm = scene({ sea, seaAvailable: true, storm: 1, wind: 1, rain: 1, precipGate: 1 });
      calm.ac.currentTime = storm.ac.currentTime = now;
      calm.amb.step(); storm.amb.step();
      const surf = (s: typeof calm) => s.play.mock.calls.filter(([k]) => k === "shore" || k === "reef");
      expect(surf(storm)).toEqual(surf(calm));
      const sea0 = (s: typeof calm) => { const i = s.beds.mock.calls.at(-1)![0]; return [i.seaAmp, i.seaCaps, i.seaAvailable]; };
      expect(sea0(storm)).toEqual(sea0(calm));
      expect(storm.graph.next.wave).toBe(calm.graph.next.wave);
      const s = (state.amp - 0.1) / 0.75;
      expect(calm.graph.next.wave - now).toBeCloseTo(7.75 * (1 - 0.12 * s));
      expect(calm.beds.mock.calls.at(-1)![0].seaAmp).toBeCloseTo(0.25 + 0.75 * s);
      // the storm reaches the beds as wind and rendered rain, never as sea
      expect(storm.beds.mock.calls.at(-1)![0]).toMatchObject({ windNow: 1, rain: 1, storm: 1 });
      sizes.push(calm.play.mock.calls.find(([k]) => k === "shore")![2]);
      periods.push(calm.graph.next.wave - now);
    }
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i]).toBeGreaterThan(sizes[i - 1]!);
      expect(periods[i]).toBeLessThan(periods[i - 1]!);
    }
  });

  it("keeps koi silent at a distance, with reduced motion, while paused and after teardown", async () => {
    const { ac, amb } = scene({ garden: 0.14 });
    const oscillator = vi.spyOn(ac, "createOscillator");
    amb.triggerKoiRipple();
    amb.set({ garden: 1, reduced: true });
    amb.triggerKoiRipple();
    amb.set({ reduced: false });
    amb.pause();
    amb.triggerKoiRipple();
    expect(oscillator).not.toHaveBeenCalled();
    amb.resume();
    amb.triggerKoiRipple();
    expect(oscillator).toHaveBeenCalledTimes(2);
    amb.pause();
    expect(amb.engine.voices.size).toBe(0);
    await amb.dispose(false);
    amb.triggerKoiRipple();
    expect(oscillator).toHaveBeenCalledTimes(2);
  });

  it("passes lagoon proximity to the beds independently of the nearest waterfall", () => {
    const { amb, beds } = scene({ garden: 0.8, waterfall: 0.45, waterfallPan: -0.3, zoom: 0 });
    amb.step();
    expect(beds.mock.calls.at(-1)![0]).toMatchObject({ garden: 0.8, waterfall: 0.45, waterfallPan: -0.3 });
  });

  it("mutes analytical surf by default and when sea truth is lost, with neutral decorative laps", () => {
    const { amb, ac, play, beds } = scene({ storm: 1, wind: 1 });
    amb.step();
    expect(play.mock.calls.some(([k]) => k === "shore" || k === "reef")).toBe(false);
    expect(play.mock.calls.some(([k]) => k === "lap")).toBe(true);
    expect(beds.mock.calls.at(-1)![0]).toMatchObject({ seaAvailable: false, seaAmp: 0, seaCaps: 0 });
    amb.set({ seaAvailable: true, sea: [0.85, 1, 1, 1.35] });
    ac.currentTime = 20;
    amb.step();
    expect(play.mock.calls.some(([k]) => k === "shore")).toBe(true);
    play.mockClear();
    amb.set({ seaAvailable: false });
    ac.currentTime = 30;
    amb.step();
    expect(play.mock.calls.some(([k]) => k === "shore" || k === "reef")).toBe(false);
    expect(beds.mock.calls.at(-1)![0]).toMatchObject({ seaAvailable: false, seaAmp: 0 });
  });

  it("stops banked presses, clears their deadline and resumes one fresh idle stroke without catching up", () => {
    const { amb, ac, graph, play } = scene({ mint: 1, mintRate: 0 });
    amb.step();
    expect(play.mock.calls.some(([k]) => k === "press")).toBe(false);
    amb.set({ mintAvailable: true });
    amb.step();
    expect(play.mock.calls.filter(([k]) => k === "press")).toHaveLength(1);
    amb.set({ mintAvailable: false });
    ac.currentTime = 10.1;
    amb.step();
    expect(graph.next.press).toBe(10.1);
    ac.currentTime = 3600;
    amb.step();
    expect(graph.next.press).toBe(3600);
    expect(play.mock.calls.filter(([k]) => k === "press")).toHaveLength(1);
    amb.set({ mintAvailable: true });
    amb.step();
    expect(play.mock.calls.filter(([k]) => k === "press")).toHaveLength(2);
    expect(graph.next.press - 3600).toBeCloseTo(0.62 / 0.6);
  });

  it("starts the first cold thunder source when its bank variant becomes ready", () => {
    const { amb, ac, play } = scene();
    play.mockRestore();
    let ready = false;
    const clip = ac.createBuffer(1, 100, 100);
    vi.spyOn(ClipBank.prototype, "pick").mockImplementation((kind) => (ready && kind === "thunder" ? clip : null));
    const beds = ac.sources.length;
    amb.thunder(1, 1, 0.2, 0.4);
    expect(ac.sources).toHaveLength(beds);
    ready = true;
    ac.currentTime = 10.2;
    amb.step();
    expect(ac.sources).toHaveLength(beds + 1);
    expect(ac.sources.at(-1)!.start).toHaveBeenCalledWith(10.4);
    ac.currentTime = 10.3;
    amb.step();
    expect(ac.sources).toHaveLength(beds + 1);
  });

  it("lets a near clap displace the farthest travelling rumble without consuming audible slots in flight", () => {
    const { amb, ac, graph, play } = scene();
    for (const delay of [5, 9, 19]) amb.thunder(20, 1, 0, delay);
    amb.thunder(2, 1, 0, 0.2);
    expect(play.mock.calls.filter(([kind]) => kind === "thunder").map(([, at]) => at)).toEqual([10.2]);
    expect(graph.pendingThunder.map((e) => e.at)).toEqual([15, 19]);
    ac.currentTime = 14.8; amb.step();
    ac.currentTime = 18.8; amb.step();
    expect(play.mock.calls.filter(([kind]) => kind === "rumble").map(([, at]) => at)).toEqual([15, 19]);
  });

  it("defers travelling rolls and keeps the three-roll audible cap at arrival", () => {
    const { amb, ac, play } = scene();
    for (let i = 0; i < 3; i++) amb.thunder(20, 1, 0, 10);
    expect(play).not.toHaveBeenCalled();
    ac.currentTime = 19.8; amb.step();
    expect(play.mock.calls.filter(([kind]) => kind === "rumble")).toHaveLength(3);
    play.mockClear();
    amb.thunder(2, 1, 0, 0.2);
    expect(play.mock.calls.some(([kind]) => kind === "thunder")).toBe(false);
    ac.currentTime = 36;
    amb.thunder(2, 1, 0, 0.2);
    expect(play.mock.calls.filter(([kind]) => kind === "thunder").map(([, at]) => at)).toEqual([36.2]);
  });

  it("keeps at most three cold thunder requests, ducking and reserving slots only when ready", () => {
    const { amb, ac, graph, play, duck } = scene();
    play.mockReturnValue(0);
    for (let i = 0; i < 5; i++) amb.thunder(1, 1, 0.4, 0.4);
    expect(graph.pendingThunder).toHaveLength(3);
    expect(graph.thunders).toHaveLength(0);
    expect(duck.mock.calls.some(([k]) => k === "nearThunder")).toBe(false);
    play.mockReturnValue(1).mockClear();
    ac.currentTime = 10.6;
    amb.step();
    const rolls = play.mock.calls.filter(([kind]) => kind === "thunder");
    expect(rolls.map(([, at]) => at)).toEqual([10.6, 10.6, 10.6]);
    expect(graph.pendingThunder).toHaveLength(0);
    expect(graph.thunders).toHaveLength(3);
    expect(duck.mock.calls.filter(([k]) => k === "nearThunder")).toHaveLength(3);
    play.mockClear();
    amb.thunder(1);
    expect(play.mock.calls.some(([kind]) => kind === "thunder")).toBe(false);
  });

  it("expires cold thunder against its original deadline without a late roll or duck", () => {
    const { amb, ac, graph, play, duck } = scene();
    play.mockReturnValue(0);
    amb.thunder(1, 1, 0, 0.4);
    ac.currentTime = 11.401;
    play.mockReturnValue(1).mockClear();
    amb.step();
    expect(play.mock.calls.some(([kind]) => kind === "thunder")).toBe(false);
    expect(graph.pendingThunder).toHaveLength(0);
    expect(graph.thunders).toHaveLength(0);
    expect(duck.mock.calls.some(([k]) => k === "nearThunder")).toBe(false);
  });

  it("preserves the distance deadline and reduced-motion softening, discarding pending cues on interruption", () => {
    const { amb, ac, graph, play, duck } = scene({ reduced: true });
    play.mockReturnValue(0);
    amb.thunder(1, 1, 0.3, 4);
    play.mockReturnValue(1).mockClear();
    ac.currentTime = 13.8;
    amb.step();
    expect(play.mock.calls.find(([kind]) => kind === "rumble")?.slice(0, 2)).toEqual(["rumble", 14]);
    expect(duck.mock.calls.some(([k]) => k === "nearThunder")).toBe(false);
    play.mockReturnValue(0);
    amb.thunder(20, 1, 0, 0.4);
    expect(graph.pendingThunder).toHaveLength(1);
    amb.pause();
    amb.cue("open"); amb.thunder(1);
    expect(graph.pendingThunder).toHaveLength(0);
    amb.resume();
    play.mockReturnValue(1).mockClear();
    ac.currentTime = 50;
    amb.step();
    expect(play.mock.calls.some(([kind]) => kind === "rumble" || kind === "thunder")).toBe(false);
  });

  it("does not ring hours or replay queued event cues that passed while interrupted", () => {
    vi.spyOn(ClipBank.prototype, "ready").mockReturnValue(true);
    const { amb, ac, play } = scene({ clock: 9 });
    amb.step();
    amb.pause();
    amb.conch(1, 0); amb.coveBell(1, 0); amb.launchBell(0);
    amb.set({ clock: 12 });
    amb.resume();
    play.mockClear();
    ac.currentTime = 3600;
    amb.step();
    ac.currentTime = 3601;
    amb.step();
    expect(play.mock.calls.some(([kind]) => kind === "tolling" || kind === "conch" || kind === "bell")).toBe(false);
  });

  it("rings the hour once as the clock enters it (three at noon), on the cue bus", () => {
    vi.spyOn(ClipBank.prototype, "ready").mockReturnValue(true);
    const { amb, ac, play } = scene({ clock: 11.9 });
    amb.step();
    amb.set({ clock: 12.01 });
    for (let t = 10.12; t < 20; t += 0.12) { ac.currentTime = t; amb.step(); }
    expect(play.mock.calls.filter(([kind]) => kind === "tolling")).toHaveLength(3);
  });

  it("preserves seeded event times and beds across a pause without replaying the hidden duration", () => {
    const uninterrupted = new AudioContextStub(), interrupted = new AudioContextStub();
    const clip = uninterrupted.createBuffer(2, 100, 100);
    vi.spyOn(ClipBank.prototype, "pick").mockReturnValue(clip);
    const a = new Ambience(audioContext(uninterrupted), { seed: 7, manual: true });
    const b = new Ambience(audioContext(interrupted), { seed: 7, manual: true });
    ambiences.push(a, b);
    for (const time of [0.12, 0.24]) {
      uninterrupted.currentTime = interrupted.currentTime = time;
      a.step(); b.step();
    }
    b.pause();
    b.resume();
    b.resume();
    for (const time of [0.36, 0.48, 0.6, 0.72, 1.2, 2.4, 4.8]) {
      uninterrupted.currentTime = interrupted.currentTime = time;
      a.step(); b.step();
    }
    expect(interrupted.sources.map((s) => s.start.mock.calls)).toEqual(uninterrupted.sources.map((s) => s.start.mock.calls));
    expect(interrupted.sources.map((s) => s.playbackRate.value)).toEqual(uninterrupted.sources.map((s) => s.playbackRate.value));
    for (const source of interrupted.sources.filter((s) => s.loop)) {
      expect(source.start).toHaveBeenCalledOnce();
      expect(source.stop).not.toHaveBeenCalled();
    }
  });

  it("anchors the on-ramp and the arrival's deadlines to beds starting after a sliced noise pool (never while paused)", async () => {
    vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const ac = new AudioContextStub();
    const expRamp = vi.spyOn(AudioParamStub.prototype, "exponentialRampToValueAtTime");
    const amb = new Ambience(audioContext(ac), { seed: 7, paused: true });
    ambiences.push(amb);
    const graph = amb as unknown as Graph;
    const deadlines = { ...graph.next };
    expect(graph.beds).toBeNull();
    // paused from the start: the pool is not even being built
    await new Promise((r) => setTimeout(r, 30));
    expect(amb.engine.noiseSlices).toBe(0);
    expect(graph.beds).toBeNull();
    const fade = amb.engine.graph.nodes.fadeGate.gain as unknown as AudioParamStub;
    ac.currentTime = 5;
    amb.step();
    amb.resume();
    await amb.noiseReady;
    expect(graph.beds).toBeInstanceOf(AudioBeds);
    expect(graph.born).toBe(5);
    for (const [key, at] of Object.entries(deadlines)) expect(graph.next[key as keyof typeof deadlines]).toBeCloseTo(at + 5);
    const fadeCalls = expRamp.mock.calls.filter((_, i) => expRamp.mock.contexts[i] === fade);
    expect(fadeCalls).toEqual([[1, 5 + ONRAMP]]);
    for (const bed of ac.sources.filter((s) => s.loop)) expect(bed.start.mock.calls[0]![0]).toBe(5);
  });

  it("rings the Cove's bell once its clip is ready, however long that took, at the clip's own D2 pitch", () => {
    let ready = false;
    vi.spyOn(ClipBank.prototype, "ready").mockImplementation(() => ready);
    const onPlay = vi.fn();
    const { amb, ac, play } = scene();
    (amb as unknown as { onPlay: typeof onPlay }).onPlay = onPlay;
    amb.coveBell(0.8, -0.3);
    for (let t = 10.12; t < 22; t += 0.12) { ac.currentTime = t; amb.step(); }
    expect(play.mock.calls.some(([kind]) => kind === "tolling")).toBe(false);
    ready = true; // 12 s later: far past the ceremonial TTL (4 s) counted from the original request
    for (let t = 22; t < 23; t += 0.12) { ac.currentTime = t; amb.step(); }
    const toll = play.mock.calls.filter(([kind]) => kind === "tolling");
    expect(toll).toHaveLength(1);
    expect(toll[0]![1]).toBeGreaterThanOrEqual(22);
    expect(toll[0]![4]).toBe(1); // playbackRate 1: D2 73.42 Hz, in key
    expect(onPlay.mock.calls.some(([e]) => e.ok === false)).toBe(false);
  });

  it("reports a cue that gave up waiting for its clip (never a silent drop)", () => {
    vi.spyOn(ClipBank.prototype, "ready").mockReturnValue(false);
    const onPlay = vi.fn();
    const { amb, ac } = scene();
    (amb as unknown as { onPlay: typeof onPlay }).onPlay = onPlay;
    amb.conch(1, 0);
    for (let t = 10.12; t < 14; t += 0.12) { ac.currentTime = t; amb.step(); }
    expect(onPlay).toHaveBeenCalledWith(expect.objectContaining({ kind: "conch", ok: false }));
  });
});

describe("harbour sound: switched off or hidden mid-sound", () => {
  const playing = (ac: AudioContextStub, amb: Ambience) => {
    const clip = ac.createBuffer(1, 48000 * 4, 48000);
    vi.spyOn(ClipBank.prototype, "pick").mockReturnValue(clip);
    const before = ac.sources.length;
    (amb as unknown as Graph).play("bell", ac.currentTime, 1, 0, 1, 0);
    return ac.sources[before]!;
  };

  it("releases a one-shot sounding at toggle-off: stopped, disconnected, never resumed, no PCM held after trim()", () => {
    const ac = new AudioContextStub();
    const amb = new Ambience(audioContext(ac), { seed: 7, manual: true });
    ambiences.push(amb);
    const src = playing(ac, amb);
    expect(amb.engine.voices.size).toBe(1);
    const lazy = vi.spyOn(amb["bank" as keyof Ambience] as unknown as ClipBank, "trim");
    amb.trim(); // still playing: the scene's lazy clips stay
    expect(lazy).not.toHaveBeenCalled();
    amb.pause();
    expect(src.stop).toHaveBeenCalled();
    expect(src.disconnect).toHaveBeenCalled();
    expect(src.onended).toBeNull();
    expect(amb.engine.voices.size).toBe(0);
    expect(amb.engine.voices.retiringCount).toBe(0);
    amb.trim();
    expect(lazy).toHaveBeenCalledOnce();
    // the beds stay for a quick resume
    expect((amb as unknown as Graph).beds).toBeInstanceOf(AudioBeds);
    amb.resume();
    expect(src.start).toHaveBeenCalledOnce();
  });

  it("on a running clock fades the one-shot 30 ms first, then releases it", () => {
    vi.useFakeTimers();
    const ac = new AudioContextStub();
    const amb = new Ambience(audioContext(ac), { seed: 7, manual: true });
    ambiences.push(amb);
    (amb as unknown as { manual: boolean }).manual = false; // a live ambience, with this manual graph
    const src = playing(ac, amb);
    amb.pause();
    expect(src.disconnect).not.toHaveBeenCalled();
    expect(amb.engine.voices.size).toBe(0);
    expect(amb.engine.voices.retiringCount).toBe(1);
    vi.advanceTimersByTime(60);
    expect(src.disconnect).toHaveBeenCalled();
    expect(amb.engine.voices.retiringCount).toBe(0);
  });

  it("stops slicing the noise pool while hidden (no beds until resume), and a dispose mid-build never hangs", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 1));
    const ac = new AudioContextStub();
    const amb = new Ambience(audioContext(ac), { seed: 7 });
    ambiences.push(amb);
    expect(amb.engine.noiseSlices).toBe(0);
    await vi.advanceTimersToNextTimerAsync();
    await vi.advanceTimersToNextTimerAsync();
    expect(amb.engine.noiseSlices).toBeGreaterThan(0);
    amb.pause(); // hidden mid-slice
    const ran = amb.engine.noiseSlices;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(amb.engine.noiseSlices).toBe(ran);
    expect((amb as unknown as Graph).beds).toBeNull();
    amb.resume();
    let pool: unknown = "pending";
    void amb.noiseReady.then((p) => { pool = p; });
    for (let i = 0; i < 100_000 && pool === "pending"; i++) await vi.advanceTimersToNextTimerAsync();
    expect(pool).not.toBeNull();
    expect((amb as unknown as Graph).beds).toBeInstanceOf(AudioBeds);
    // torn down mid-build: anyone awaiting the pool gets null at once
    const torn = new Ambience(audioContext(new AudioContextStub()), { seed: 8 });
    await vi.advanceTimersToNextTimerAsync();
    await torn.dispose(false);
    await expect(torn.noiseReady).resolves.toBeNull();
    expect((torn as unknown as Graph).beds).toBeNull();
  });

  it("a pool finished while paused starts the beds on resume, not before", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    const ac = new AudioContextStub();
    const amb = new Ambience(audioContext(ac), { seed: 7 });
    ambiences.push(amb);
    // performance.now is frozen under fake timers: the first slice builds the whole pool
    vi.advanceTimersToNextTimer();
    expect(amb.engine.noisePool).not.toBeNull();
    amb.pause(); // before the pool's continuation runs
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect((amb as unknown as Graph).beds).toBeNull();
    ac.currentTime = 3;
    amb.resume();
    expect((amb as unknown as Graph).beds).toBeInstanceOf(AudioBeds);
    expect((amb as unknown as Graph).born).toBe(3);
  });
});

describe("harbour sound: the ambience's own clocks", () => {
  let idle: Map<number, IdleRequestCallback>;
  beforeEach(() => {
    vi.useFakeTimers();
    let id = 0;
    idle = new Map();
    vi.stubGlobal("requestIdleCallback", vi.fn((cb: IdleRequestCallback) => { idle.set(++id, cb); return id; }));
    vi.stubGlobal("cancelIdleCallback", vi.fn((n: number) => { idle.delete(n); }));
  });

  it("runs its tick and idle pump only while resumed, once, and never after disposal", async () => {
    vi.mocked(ClipBank.prototype.work).mockReturnValue(true);
    const ac = new AudioContextStub(), amb = new Ambience(audioContext(ac), { seed: 7, waitForWorklet: true });
    ambiences.push(amb);
    const step = vi.spyOn(amb, "step");
    vi.advanceTimersByTime(240);
    expect(step).toHaveBeenCalledTimes(2);
    expect(idle.size).toBe(1);
    amb.pause();
    expect(idle.size).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(step).toHaveBeenCalledTimes(2);
    amb.resume(); amb.resume();
    expect(idle.size).toBe(1);
    vi.advanceTimersByTime(120);
    expect(step).toHaveBeenCalledTimes(3);
    const [[, callback]] = [...idle.entries()];
    callback!({ timeRemaining: () => 6, didTimeout: false });
    expect(ClipBank.prototype.work).toHaveBeenCalledOnce();
    await amb.dispose(false);
    amb.resume();
    vi.advanceTimersByTime(10_000);
    expect(step).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("falls back to a cancellable timeout pump without requestIdleCallback", async () => {
    vi.stubGlobal("requestIdleCallback", undefined);
    vi.mocked(ClipBank.prototype.work).mockReturnValue(true);
    const ac = new AudioContextStub(), amb = new Ambience(audioContext(ac), { seed: 7, waitForWorklet: true });
    ambiences.push(amb);
    amb.pause();
    vi.advanceTimersByTime(10_000);
    expect(ClipBank.prototype.work).not.toHaveBeenCalled();
    amb.resume();
    vi.advanceTimersByTime(16);
    expect(ClipBank.prototype.work).toHaveBeenCalledOnce();
    await amb.dispose(false);
    vi.advanceTimersByTime(10_000);
    expect(ClipBank.prototype.work).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("harbour sound: one AudioContext per mount (the controller)", () => {
  let hidden = false;
  let controllers: SoundController[];

  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    controllers = [];
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    // the ambience's 120 ms tick is the scheduler's business (above); here only the lifecycle matters
    vi.spyOn(Ambience.prototype, "step").mockImplementation(() => {});
  });
  afterEach(() => { for (const ctl of controllers) ctl.dispose(); });

  function controller(ctx = engineContext()): SoundController {
    const ctl = getSoundController(ctx);
    controllers.push(ctl);
    return ctl;
  }
  const ambOf = (ctl: SoundController) => (ctl as unknown as { amb: Ambience | null }).amb;
  const settle = (ctl: SoundController) => (ctl as unknown as { contextTask: Promise<void> }).contextTask;
  function visibility(value: boolean): void {
    hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  }
  async function playing(ctl: SoundController) {
    ctl.toggle();
    await vi.dynamicImportSettled();
    await settle(ctl);
    expect(ctl.playing).toBe(true);
    return { ac: AudioContextStub.instances[0]!, amb: ambOf(ctl)! };
  }

  it("creates the context in the gesture at the hardware rate with a playback latency hint", async () => {
    const ctl = controller();
    ctl.toggle();
    expect(AudioContextStub.instances).toHaveLength(1);
    expect(AudioContextStub.instances[0]!.options).toEqual({ latencyHint: "playback" });
    expect(ctl.snapshot.status).toBe("starting");
    await vi.dynamicImportSettled();
    expect(ctl.playing).toBe(true);
  });

  it("falls back to webkitAudioContext", async () => {
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("webkitAudioContext", AudioContextStub);
    const ctl = controller();
    ctl.toggle();
    await vi.dynamicImportSettled();
    expect(AudioContextStub.instances).toHaveLength(1);
    expect(ctl.playing).toBe(true);
  });

  it("toggling off fades 160 ms then SUSPENDS (never closes); toggling on resumes the same context and ambience", async () => {
    const ctl = controller();
    const { ac, amb } = await playing(ctl);
    const fadeOut = vi.spyOn(amb, "fadeOut"), fadeIn = vi.spyOn(amb, "fadeIn"), pause = vi.spyOn(amb, "pause");
    ctl.toggle();
    expect(ctl.snapshot).toMatchObject({ mode: "off", status: "off" });
    expect(fadeOut).toHaveBeenCalledWith(STOP_FADE_MS / 1000);
    expect(pause).toHaveBeenCalled();
    expect(ac.suspend).not.toHaveBeenCalled();
    vi.advanceTimersByTime(STOP_FADE_MS);
    expect(ac.suspend).toHaveBeenCalledOnce();
    expect(ac.close).not.toHaveBeenCalled();
    ctl.toggle();
    await settle(ctl);
    expect(ctl.playing).toBe(true);
    expect(fadeIn).toHaveBeenCalledOnce();
    expect(ambOf(ctl)).toBe(amb);
    expect(AudioContextStub.instances).toHaveLength(1);
    // the stop's trim and close timers were cancelled with it
    const trim = vi.spyOn(amb, "trim");
    vi.advanceTimersByTime(CLOSE_AFTER_MS);
    expect(trim).not.toHaveBeenCalled();
    expect(ac.close).not.toHaveBeenCalled();
  });

  it("toggling back on inside the fade cancels the pending suspend", async () => {
    const ctl = controller();
    const { ac } = await playing(ctl);
    ctl.toggle();
    vi.advanceTimersByTime(STOP_FADE_MS / 2);
    ctl.toggle();
    vi.advanceTimersByTime(STOP_FADE_MS);
    await settle(ctl);
    expect(ac.suspend).not.toHaveBeenCalled();
    expect(ctl.playing).toBe(true);
  });

  it("trims idle PCM a minute after off, and releases everything ten minutes after", async () => {
    const ctl = controller();
    const { ac, amb } = await playing(ctl);
    const trim = vi.spyOn(amb, "trim"), dispose = vi.spyOn(amb, "dispose");
    ctl.toggle();
    vi.advanceTimersByTime(TRIM_AFTER_MS - 1);
    expect(trim).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(trim).toHaveBeenCalledOnce();
    expect(ac.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CLOSE_AFTER_MS - TRIM_AFTER_MS);
    expect(dispose).toHaveBeenCalledExactlyOnceWith(false);
    expect(ac.close).toHaveBeenCalledOnce();
    expect(ambOf(ctl)).toBeNull();
    expect(ctl.snapshot.status).toBe("off");
    // the next toggle-on is a new gesture: a fresh context
    ctl.toggle();
    await vi.dynamicImportSettled();
    expect(AudioContextStub.instances).toHaveLength(2);
    expect(ctl.playing).toBe(true);
  });

  it("pauses while hidden (suspend, no polling) and resumes once when visible", async () => {
    const feed = vi.spyOn(Feeder.prototype, "feed");
    const ctl = controller();
    const { ac, amb } = await playing(ctl);
    const pause = vi.spyOn(amb, "pause"), resume = vi.spyOn(amb, "resume");
    visibility(true);
    await settle(ctl);
    expect(ac.suspend).toHaveBeenCalledOnce();
    expect(pause).toHaveBeenCalled();
    feed.mockClear();
    vi.advanceTimersByTime(60_000);
    expect(feed).not.toHaveBeenCalled();
    visibility(false);
    visibility(false);
    await settle(ctl);
    expect(ac.resume).toHaveBeenCalledTimes(2);
    expect(resume).toHaveBeenCalled();
    expect(ctl.playing).toBe(true);
    vi.advanceTimersByTime(250);
    expect(feed).toHaveBeenCalled();
  });

  it("lets resume win when a native suspend settles after the page becomes visible again", async () => {
    const ctl = controller();
    const { ac } = await playing(ctl);
    let finishSuspend: () => void = () => { throw new Error("suspend was not requested"); };
    ac.suspend.mockImplementationOnce(() => new Promise<void>((resolve) => {
      finishSuspend = () => { ac.state = "suspended"; resolve(); };
    }));
    visibility(true);
    await Promise.resolve();
    expect(ac.suspend).toHaveBeenCalledOnce();
    visibility(false);
    finishSuspend();
    await settle(ctl);
    expect(ac.state).toBe("running");
    expect(ctl.playing).toBe(true);
  });

  it("keeps a late synth import paused if visibility changed during startup", async () => {
    const ctl = controller();
    ctl.toggle();
    visibility(true);
    await vi.dynamicImportSettled();
    await settle(ctl);
    expect(ctl.playing).toBe(false);
    expect(ctl.snapshot.status).toBe("paused");
    visibility(false);
    await settle(ctl);
    expect(ctl.playing).toBe(true);
  });

  it("maps Safari's 'interrupted' to paused without retrying, and re-arms a gesture if it lands suspended", async () => {
    const ctl = controller();
    const { ac, amb } = await playing(ctl);
    const pause = vi.spyOn(amb, "pause");
    ac.change("interrupted");
    // a fresh visitor's first click is the harbour with its music (Phase 2A)
    expect(ctl.snapshot).toMatchObject({ mode: "harbour-music", status: "paused" });
    expect(pause).toHaveBeenCalled();
    vi.advanceTimersByTime(5000);
    expect(ac.resume).toHaveBeenCalledOnce();
    ac.change("suspended");
    expect(ac.resume).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pointerdown"));
    expect(ac.resume).toHaveBeenCalledTimes(2);
    await settle(ctl);
    expect(ctl.playing).toBe(true);
    // running again: the gesture listeners are gone
    window.dispatchEvent(new Event("pointerdown"));
    expect(ac.resume).toHaveBeenCalledTimes(2);
  });

  it("disposes listeners, weather subscription, PCM and context at once and idempotently, keeping the choice", async () => {
    const ctx = engineContext(), unsub = vi.fn();
    ctx.services.set("weather", { onLightning: () => unsub } as unknown as ServiceMap["weather"]);
    const ctl = controller(ctx);
    const { ac, amb } = await playing(ctl);
    const disposeBank = vi.spyOn(ClipBank.prototype, "dispose");
    const fadeOut = vi.spyOn(amb, "fadeOut");
    const removeState = vi.spyOn(ac, "removeEventListener");
    ctl.dispose();
    ctl.dispose();
    expect(unsub).toHaveBeenCalledOnce();
    expect(disposeBank).toHaveBeenCalledOnce();
    expect(fadeOut).not.toHaveBeenCalled();
    expect(removeState).toHaveBeenCalledWith("statechange", expect.any(Function));
    expect(ac.close).toHaveBeenCalledOnce();
    expect(ctx.services.has("sound")).toBe(false);
    expect(localStorage.getItem("harbour.sound")).toBe("on");
    for (const source of ac.sources.filter((s) => s.loop)) expect(source.buffer).toBeNull();
    visibility(true);
    visibility(false);
    ctl.toggle();
    expect(ac.resume).toHaveBeenCalledOnce();
    expect(AudioContextStub.instances).toHaveLength(1);
    vi.advanceTimersByTime(CLOSE_AFTER_MS);
    expect(ac.close).toHaveBeenCalledOnce();
  });

  it("disposing during the soft stop closes at once and cancels the pending trim and close", async () => {
    const ctl = controller();
    const { ac, amb } = await playing(ctl);
    const trim = vi.spyOn(amb, "trim");
    ctl.toggle();
    ctl.dispose();
    expect(ac.close).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(CLOSE_AFTER_MS);
    expect(trim).not.toHaveBeenCalled();
    expect(ac.close).toHaveBeenCalledOnce();
  });

  it("a fresh visitor's first speaker click starts the harbour with its music", async () => {
    const ctl = controller();
    expect(ctl.mode).toBe("off");
    await playing(ctl);
    expect(ctl.mode).toBe("harbour-music");
    expect((ctl as unknown as { music: Music | null }).music).toBeInstanceOf(Music);
    expect(localStorage.getItem("harbour.music")).toBe("on");
  });

  it("an active legacy ambience-only visitor stays on the ambience: no music is ever loaded", async () => {
    localStorage.setItem("harbour.sound", "on");
    const ctl = controller();
    expect(ctl.mode).toBe("ambience");
    window.dispatchEvent(new Event("pointerdown"));
    await vi.dynamicImportSettled();
    await settle(ctl);
    expect(ctl.snapshot).toMatchObject({ mode: "ambience", status: "playing" });
    ctl.toggle();
    ctl.toggle();
    await vi.dynamicImportSettled();
    await settle(ctl);
    expect(ctl.snapshot).toMatchObject({ mode: "ambience", status: "playing" });
    expect((ctl as unknown as { music: Music | null }).music).toBeNull();
    expect(localStorage.getItem("harbour.music")).toBe("off");
  });

  it("a remembered-on visitor's press on the speaker itself starts once (no double toggle to off)", async () => {
    localStorage.setItem("harbour.sound.v2", JSON.stringify({ v: 2, mode: "harbour-music" }));
    const ctl = controller();
    expect(ctl.snapshot).toMatchObject({ mode: "harbour-music", status: "paused" });
    const wrap = document.createElement("div");
    wrap.className = "hb-sound-wrap";
    const button = document.createElement("button");
    button.className = "hb-sound";
    button.addEventListener("click", () => { if (ctl.snapshot.status === "paused") ctl.retry(); else ctl.toggle(); });
    wrap.append(button);
    document.body.append(wrap);
    try {
      for (const type of ["pointerdown", "pointerup"]) button.dispatchEvent(new Event(type, { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await vi.dynamicImportSettled();
      await settle(ctl);
      expect(ctl.snapshot).toMatchObject({ mode: "harbour-music", status: "playing" });
      expect(AudioContextStub.instances).toHaveLength(1);
    } finally { wrap.remove(); }
  });

  it("applies every stored v2 preference and the mode's gates to the ambience it builds", async () => {
    localStorage.setItem("harbour.sound.v2", JSON.stringify({ v: 2, volume: 4, balance: "sea", output: "mono", soften: true, mode: "music", musicCues: false }));
    const volume = vi.spyOn(Ambience.prototype, "setVolumeStep"), balance = vi.spyOn(Ambience.prototype, "setBalance");
    const output = vi.spyOn(Ambience.prototype, "setOutputMode"), soften = vi.spyOn(Ambience.prototype, "setSoftenSudden");
    const gates = vi.spyOn(Ambience.prototype, "setModeGates");
    const ctl = controller();
    window.dispatchEvent(new Event("pointerdown"));
    await vi.dynamicImportSettled();
    await settle(ctl);
    expect(ambOf(ctl)).toBeInstanceOf(Ambience);
    expect(ctl.snapshot).toMatchObject({ mode: "music", status: "playing", volume: 4, balance: "sea", output: "mono", soften: true, musicCues: false });
    expect(volume).toHaveBeenCalledWith(4);
    expect(balance).toHaveBeenCalledWith("sea");
    expect(output).toHaveBeenCalledWith("mono");
    expect(soften).toHaveBeenCalledWith(true);
    expect(gates).toHaveBeenCalledWith({ ambience: false, music: true, cue: false });
    expect(gates).toHaveBeenLastCalledWith({ ambience: false, music: true, cue: false });
  });

  it("disarms remembered-on gestures and cancels a pending start on teardown", async () => {
    localStorage.setItem("harbour.sound", "on");
    controller().dispose();
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new Event("keydown"));
    expect(AudioContextStub.instances).toHaveLength(0);
    const ctl = controller();
    window.dispatchEvent(new Event("pointerdown"));
    expect(AudioContextStub.instances).toHaveLength(1);
    ctl.dispose();
    await vi.dynamicImportSettled();
    expect(AudioContextStub.instances[0]!.close).toHaveBeenCalledOnce();
    expect(ambOf(ctl)).toBeNull();
    expect(ctl.playing).toBe(false);
  });
});

describe("harbour music: its own scheduler", () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it("runs across hours, delayed ticks and pauses without catching up or surviving disposal", async () => {
    const ac = new AudioContextStub(), music = new Music(audioContext(ac), new AudioNodeStub() as unknown as AudioNode, 7);
    try {
      let previous = 0;
      for (let hour = 0; hour < 6; hour++) {
        for (let minute = 0; minute < 60; minute++) {
          ac.currentTime = hour * 3600 + minute * 60;
          music.set({ night: hour % 2, storm: 0, rain: 0, hour: (9 + hour * 3) % 24 });
          vi.advanceTimersByTime(250);
          const fresh = ac.sources.slice(previous);
          // a late tick plays at most the next 1.5 s, never the minute it missed
          expect(fresh.length).toBeLessThan(32);
          for (const source of fresh) expect(source.start.mock.calls[0]![0]).toBeGreaterThanOrEqual(ac.currentTime);
          previous = ac.sources.length;
        }
        music.pause(); music.pause();
        expect(vi.getTimerCount()).toBe(0);
        vi.advanceTimersByTime(60_000);
        expect(ac.sources).toHaveLength(previous);
        music.resume(); music.resume();
        expect(vi.getTimerCount()).toBe(1);
        for (const source of ac.sources.slice(previous)) expect(source.start.mock.calls[0]![0]).toBeGreaterThanOrEqual(ac.currentTime);
        previous = ac.sources.length;
      }
      await music.dispose(false);
      music.resume();
      ac.currentTime += 3600;
      vi.advanceTimersByTime(60_000);
      expect(ac.sources).toHaveLength(previous);
      expect(vi.getTimerCount()).toBe(0);
    } finally { await music.dispose(false); }
  });

  it("never automates the music gain with the weather (the director's −2 dB shelter trim is the only one)", async () => {
    const setTarget = vi.spyOn(AudioParamStub.prototype, "setTargetAtTime");
    const ac = new AudioContextStub(), music = new Music(audioContext(ac), new AudioNodeStub() as unknown as AudioNode, 7);
    const gain = music.musicOut.gain as unknown as AudioParamStub;
    const gainCalls = () => setTarget.mock.calls.filter((_, i) => setTarget.mock.contexts[i] === gain);
    try {
      vi.advanceTimersByTime(1000);
      expect(gainCalls()).toHaveLength(0);
      expect(gain.value).toBe(DEFAULT_MASTER_GAIN);
      music.set({ storm: 1, rain: 1 });
      vi.advanceTimersByTime(1000);
      music.set({ storm: 0, rain: 0 });
      vi.advanceTimersByTime(1000);
      expect(gainCalls()).toHaveLength(0);
      expect(gain.value).toBe(DEFAULT_MASTER_GAIN);
    } finally { await music.dispose(false); }
  });

  it("shares the ambience's one voice pool and pocket when the controller builds it", async () => {
    const ac = new AudioContextStub(), amb = new Ambience(audioContext(ac), { seed: 7, manual: true });
    ambiences.push(amb);
    const pocket = vi.spyOn(amb.engine.graph, "setPocket");
    const music = new Music(audioContext(ac), amb.musicIn(), 7, {
      manual: true, voices: amb.engine.voices, onPhraseActive: (a, t) => amb.setPhraseActive(a, t),
    });
    try {
      music.set({ hour: 10 });
      for (let t = 0; t < 120; t += 0.25) { ac.currentTime = t; music.step(); }
      expect(amb.engine.voices.lanes.music).toBe(20);
      expect(amb.engine.voices.cap).toBe(32);
      expect(pocket.mock.calls.map((c) => c[0])).toContain(1);
      // idempotent: the pocket only moves on a change
      const levels = pocket.mock.calls.map((c) => c[0]);
      for (let i = 1; i < levels.length; i++) expect(levels[i]).not.toBe(levels[i - 1]);
    } finally { await music.dispose(false); }
  });
});
