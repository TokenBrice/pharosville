import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HybridManifest, HybridSampleStore } from "./engine/hybrid-loader";
import { dbToGain, VOICE_CAP, VOICE_LANES } from "./engine/mix";
import { VoicePool } from "./engine/voices";
import { ONE_THIRD_BLOOM_HZ, ONE_THIRD_SEC, triggerOneThird } from "./engine/one-third";
import { isInKeyScale, isChordTone, midiToHz } from "./music/music-clock";
import { MusicDirector, SHELTER_DB, type DirectorInput } from "./music/music-director";
import { CORE_MOVEMENTS } from "./music/movements-core";
import { EXT_MOVEMENTS } from "./music/movements-ext";
import type { ScheduledNote } from "./music/score-kit";
import {
  CIVIC_RIPPLE_PRIORITY, DEFAULT_MASTER_GAIN, daySeed, directorInput, KENTO_BAREN_VEL, KENTO_CENTS, KENTO_EASE_AFTER_SEC,
  KENTO_EASE_CENTS, KENTO_RECOVERY_MIN_SEC, Music, MUSIC_CUE_PRIORITY, MUSIC_PCM_BUDGET_BYTES, MUSIC_PINK_BYTES,
  MUSIC_RESUME_RESET_MS, MUSIC_START_LEAD_SEC, type MusicOptions,
} from "./music";
import * as flute from "./synth/bamboo-flute";
import * as tine from "./synth/felt-tine";
import * as sampler from "./synth/sampler";
import { RIN_ROOTS } from "./synth/struck-bronze";
import { silkBankBytes, SILK_PCM_BUDGET_BYTES } from "./synth/silk-pluck";
import { struckBronzeBankBytes } from "./synth/struck-bronze";
import { waterHarpBankBytes } from "./synth/water-harp";
import { woodMarimbaBankBytes } from "./synth/wood-marimba";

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
  connections: unknown[] = [];
  connect<T>(n: T): T { this.connections.push(n); return n; }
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
/** Step the music every `step` seconds of audio time over [from, to). */
function run(ac: Ctx, m: Music, from: number, to: number, step = 0.25): void {
  for (let t = from; t < to; t += step) { ac.currentTime = t; m.step(); }
}
afterEach(async () => {
  for (const m of made.splice(0)) await m.dispose(false);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Ink & Air: progressive instruments", () => {
  function samples() {
    const manifest = JSON.parse(readFileSync("public/harbour/audio/manifest.json", "utf8")) as HybridManifest;
    const ready = new Map<string, AudioBuffer>();
    const hybrid: HybridSampleStore = {
      manifest, enabled: true, bytes: 0,
      entries: (kind) => manifest.entries.filter((e) => !kind || e.kind === kind),
      entry: (id) => manifest.entries.find((e) => e.id === id),
      get: (id) => ready.get(id) ?? null,
      materialize: vi.fn(), setPinned: vi.fn(), evict: vi.fn(), setPaused: vi.fn(), dispose: vi.fn(),
      loadManifest: async () => manifest, request: async () => {}, prefetchTier: vi.fn(async () => {}),
    };
    const ledger = { reserveExternal: vi.fn((_key: string | symbol, bytes: number) => Number.isSafeInteger(bytes)), releaseExternal: vi.fn() };
    return { hybrid, ready, ledger };
  }

  const note: ScheduledNote = {
    t: 1, dur: 1, voice: "feltTine", midi: 50, vel: 0.5, isForeground: true, movement: "m", cellId: "test",
  };

  it("plays immediately without a store or a cached root and falls back if the sampler declines", () => {
    const procedural = vi.spyOn(tine, "triggerFeltTine");
    const sampled = vi.spyOn(sampler, "triggerSampledOneShot");
    const { hybrid, ready } = samples();
    const plain = music({ bakeSync: false });
    (plain.m as unknown as { play(n: ScheduledNote): void }).play(note);
    expect(plain.notes).toEqual([note]);
    const { ac, m, notes } = music({ hybrid, bakeSync: false });
    const play = (m as unknown as { play(n: ScheduledNote): void }).play.bind(m);
    play(note);
    expect(notes).toEqual([note]);
    expect(procedural).toHaveBeenCalledTimes(2);
    expect(sampled).not.toHaveBeenCalled();
    const root = hybrid.entries("piano")[0], buffer = ac.createBuffer(1, 32000, 16000) as AudioBuffer;
    ready.set(root.id, buffer);
    play({ ...note, t: 2, orn: "r" });
    expect(sampled).toHaveBeenCalledOnce();
    expect(sampled.mock.calls[0][1]).toBe(buffer);
    expect(sampled.mock.calls[0][7]).toMatchObject({ freqHz: 146.83, destination: m.musicOut, gainScale: 1.44 });
    expect(sampled.mock.calls[0][7]).not.toHaveProperty("orn");
    expect(procedural).toHaveBeenCalledTimes(2);
    sampled.mockReturnValueOnce(null);
    play({ ...note, t: 3 });
    expect(procedural).toHaveBeenCalledTimes(3);
    expect(notes).toHaveLength(3);
  });

  it("defers live prefetch through an initial pause and starts it only once", async () => {
    vi.stubGlobal("window", globalThis);
    const { hybrid } = samples();
    const { m } = music({ hybrid, manual: false });
    m.pause();
    await Promise.resolve();
    expect(hybrid.prefetchTier).not.toHaveBeenCalled();
    m.resume();
    m.pause();
    m.resume();
    expect(hybrid.prefetchTier).toHaveBeenCalledExactlyOnceWith("c");
  });

  it("retries tier-c prefetch after an in-flight call settles following pause and resume", async () => {
    vi.stubGlobal("window", globalThis);
    let resolveFirst!: () => void;
    const { hybrid } = samples();
    vi.mocked(hybrid.prefetchTier).mockImplementationOnce(() => new Promise<void>((r) => { resolveFirst = r; }));
    const { m } = music({ hybrid, manual: false });
    m.pause();
    await Promise.resolve();
    m.resume();
    expect(hybrid.prefetchTier).toHaveBeenCalledTimes(1);
    m.pause();
    m.resume();
    expect(hybrid.prefetchTier).toHaveBeenCalledTimes(1);
    resolveFirst();
    await Promise.resolve();
    expect(hybrid.prefetchTier).toHaveBeenCalledTimes(2);
  });

  it("pins all koto roots together, frees silk, and releases the smaller reservation on disposal", async () => {
    const { hybrid, ready, ledger } = samples();
    const { ac, m } = music({ hybrid, ledger });
    const ids = hybrid.entries("koto").map((e) => e.id);
    expect(hybrid.materialize).toHaveBeenNthCalledWith(1, ids);
    expect(hybrid.materialize).toHaveBeenNthCalledWith(2, hybrid.entries().filter((e) => e.tier === "c" && e.kind !== "koto").map((e) => e.id));
    const key = ledger.reserveExternal.mock.calls[0][0], initial = m.bytes;
    expect(ledger.reserveExternal).toHaveBeenCalledWith(key, MUSIC_PCM_BUDGET_BYTES);
    const buf = ac.createBuffer(1, 32000, 16000) as AudioBuffer;
    for (const id of ids.slice(1)) ready.set(id, buf);
    m.step();
    expect(hybrid.setPinned).not.toHaveBeenCalled();
    expect(m.bytes).toBe(initial);
    ready.set(ids[0], buf);
    m.step();
    for (const id of ids) expect(hybrid.setPinned).toHaveBeenCalledWith(id, true);
    expect(m.bytes).toBe(initial - silkBankBytes());
    const reduced = Math.ceil(MUSIC_PCM_BUDGET_BYTES - SILK_PCM_BUDGET_BYTES);
    expect(ledger.reserveExternal).toHaveBeenLastCalledWith(key, reduced);
    expect(m.bytes).toBeLessThanOrEqual(reduced);
    await m.dispose(false);
    for (const id of ids) expect(hybrid.setPinned).toHaveBeenCalledWith(id, false);
    expect(ledger.releaseExternal).toHaveBeenCalledExactlyOnceWith(key);
  });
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
    const { ac, m, notes } = music({ bakeSync: false });
    m.set({ hour: 10, night: 0 });
    run(ac, m, 0, 3.5);
    const awakening = notes.filter((n) => n.isAwakening);
    expect(awakening.length).toBeGreaterThanOrEqual(3);
    expect(awakening[0]!.voice).toBe("baren");
    expect(awakening[0]!.t).toBeLessThan(0.1);
    expect(awakening.some((n) => n.voice === "feltTine" && n.t <= 3.5)).toBe(true);
    expect(m.nowSounding).not.toBe("");
  });

  it("schedules Awakening on the first live feed, before the first interval and only once", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const { ac, m, notes } = music({ manual: false, layerC: false });
    ac.currentTime = 5;
    m.set({ hour: 9, rain: 0.5 });
    m.set({ hour: 9 });
    expect(notes.map((n) => n.voice)).toEqual(["baren", "warmBass"]);
    expect(notes[0]).toMatchObject({ voice: "baren", isAwakening: true, t: 5 + MUSIC_START_LEAD_SEC });
    expect(m.nowSounding).toContain("sheltered in rain");
  });

  it("skips telemetry and melody masking for failed triggers and refused voices", () => {
    const pool = new VoicePool(() => 0, { cap: 0 });
    const active: boolean[] = [];
    const { ac, m, notes } = music({ voices: pool, layerC: false, bakeSync: false, onPhraseActive: (a) => active.push(a) });
    const admit = vi.spyOn(pool, "admit");
    m.registerVoice("baren", () => null);
    m.registerVoice("warmBass", () => null);
    m.step();
    expect(admit).not.toHaveBeenCalled();
    expect(notes).toHaveLength(0);
    run(ac, m, 0.25, 8);
    expect(admit).toHaveBeenCalled();
    expect(notes).toHaveLength(0);
    expect(active).toEqual([false]);
  });

  it("passes the previous pitch in Hz to the bamboo flute only for connected notes", () => {
    const trigger = vi.spyOn(flute, "triggerBambooFlute").mockReturnValue(null);
    const { m } = music({ bakeSync: false });
    const play = (m as unknown as { play(n: ScheduledNote): void }).play.bind(m);
    const first: ScheduledNote = {
      t: 1, dur: 1, voice: "bambooFlute", midi: 69, vel: 0.5, isForeground: true, layer: "B2", movement: "m", cellId: "flute",
    };
    play(first);
    play({ ...first, t: 2, midi: 71, prevMidi: first.midi });
    expect(trigger).toHaveBeenCalledTimes(2);
    expect(trigger.mock.calls[0]![5]).not.toHaveProperty("prevFreqHz");
    expect(trigger.mock.calls[1]![5]).toHaveProperty("prevFreqHz", midiToHz(first.midi));
  });

  it("switches from pluck to held drone at 1.5 seconds of bass", () => {
    const { ac, m } = music({ bakeSync: false });
    const play = (m as unknown as { play(n: ScheduledNote): void }).play.bind(m);
    const initial = ac.sources.length;
    for (const dur of [1.49, 1.5]) {
      play({ t: 1, dur, voice: "warmBass", midi: 50, vel: 0.5, isForeground: true, movement: "m", cellId: "bass" });
    }
    const bass = ac.sources.slice(initial);
    expect(bass[0].stoppedAt).toBeCloseTo(1 + 1.49 + 2 + 0.005, 6);
    expect(bass.at(-1)!.stoppedAt).toBeCloseTo(1 + 1.5 + 0.5 + 0.005, 6);
  });

  it("cancels pending disconnects and frees the old voices synchronously on replacement or teardown", async () => {
    vi.useFakeTimers();
    const ctx = new Ctx(), ac = ctx as unknown as BaseAudioContext, bus = ctx.destination as unknown as AudioNode;
    const pool = new VoicePool(() => ac.currentTime);
    const opts = { manual: true, bakeSync: false, voices: pool };
    const first = new Music(ac, bus, 7, opts);
    made.push(first);
    first.step();
    expect(pool.size).toBeGreaterThan(0);
    const fading = first.dispose();
    expect(vi.getTimerCount()).toBe(1);
    const second = new Music(ac, bus, 7, opts);
    made.push(second);
    expect(vi.getTimerCount()).toBe(0);
    expect(pool.size).toBe(0);
    expect((first.musicOut as unknown as Node).disconnected).toBe(true);
    await fading;
    second.step();
    const pending = second.dispose();
    await second.dispose(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(pool.size).toBe(0);
    await pending;
  });

  it("schedules tuned, layered pitches on time", () => {
    const { ac, m, notes } = music({ bakeSync: false });
    m.set({ hour: 14 });
    const late: number[] = [];
    for (let t = 0; t < 300; t += 0.25) {
      ac.currentTime = t;
      const before = notes.length;
      m.step();
      for (const n of notes.slice(before)) if (n.t < t + 0.01) late.push(n.t);
    }
    expect(late).toEqual([]);
    expect(notes.length).toBeGreaterThan(40);
    for (const layer of ["B1", "B2", "bass"]) expect(notes.some((n) => n.layer === layer)).toBe(true);
  });

  it("never mutes in rain or storm: shelters in Rain on the Stone Garden, keeps singing, and steps back 2 dB once", () => {
    const { ac, m, notes } = music({ bakeSync: false });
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

  it("calibrates its output at DEFAULT_MASTER_GAIN, and an explicit masterGain still wins", () => {
    expect(DEFAULT_MASTER_GAIN).toBe(2.46);
    expect(music({ bakeSync: false }).m.musicOut.gain.value).toBe(DEFAULT_MASTER_GAIN);
    expect(music({ masterGain: 0.5, bakeSync: false }).m.musicOut.gain.value).toBe(0.5);
  });

  it("routes pad, lead, accompaniment and bass separately and fades every output", async () => {
    vi.useFakeTimers();
    const layers = { pad: new Node(), lead: new Node(), accomp: new Node(), bass: new Node() };
    const { m } = music({ layers: layers as unknown as NonNullable<MusicOptions["layers"]>, masterGain: 0.75, bakeSync: false });
    const outputs = (m as unknown as { layerOut: Record<keyof typeof layers, Node> }).layerOut;
    for (const k of Object.keys(layers) as (keyof typeof layers)[]) {
      expect(outputs[k].gain.value).toBe(0.75);
      expect(outputs[k].connections).toEqual([layers[k]]);
    }
    const play = (m as unknown as { play(n: ScheduledNote): void }).play.bind(m);
    const routed: unknown[] = [];
    for (const voice of ["feltTine", "warmBass", "waterHarp"] as const) {
      m.registerVoice(voice, (_ac, _at, hz, n, output) => {
        routed.push([hz, n.layer, output]);
        return null;
      });
    }
    for (const layer of ["B2", "B1", "bass", "C"] as const) {
      const voice = layer === "bass" ? "warmBass" : layer === "C" ? "waterHarp" : "feltTine";
      play({ t: 2, dur: 1, midi: 66, voice, vel: 0.5, isForeground: layer === "B2", layer, movement: "m", cellId: "c" });
    }
    expect(routed).toEqual([
      [midiToHz(66), "B2", outputs.lead], [midiToHz(66), "B1", outputs.accomp],
      [midiToHz(66), "bass", outputs.bass], [midiToHz(66), "C", m.musicOut],
    ]);
    const done = m.dispose();
    vi.advanceTimersByTime(900);
    await done;
    for (const output of [...Object.values(outputs), m.musicOut as unknown as Node]) {
      expect(output.gain.calls).toContainEqual(["linear", 0, 0.8]);
      expect(output.disconnected).toBe(true);
    }
  });

  it("plays a five-note recovery bloom with beating pairs and octave harmonics even without panning", () => {
    expect(ONE_THIRD_BLOOM_HZ).toEqual([293.66, 440, 659.26, 739.99, 880]);
    expect(ONE_THIRD_SEC).toBe(7.6);
    for (const stereo of [true, false]) {
      const ac = new Ctx();
      if (!stereo) Reflect.deleteProperty(ac, "createStereoPanner");
      const h = triggerOneThird(ac as unknown as BaseAudioContext, 1, ac.destination as unknown as AudioNode);
      expect(h?.stopAt).toBeCloseTo(8.605);
      expect(ac.sources).toHaveLength(15);
      ONE_THIRD_BLOOM_HZ.forEach((f, i) => {
        const triplet = ac.sources.slice(i * 3, i * 3 + 3);
        expect(triplet.map((n) => n.frequency.value)).toEqual([f, f + 0.6 + 0.05 * i, f * 2]);
        for (const source of triplet) expect(source.started).toBeCloseTo(1 + [0, 0.36, 0.76, 1.18, 1.60][i]);
      });
      h?.stop(1.1);
      for (const source of ac.sources) expect(source.stoppedAt).toBeCloseTo(1.135);
    }
  });

  it("counts a registered voice's PCM in bytes and releases it on dispose (Phase 2B banks)", async () => {
    const { m } = music({ bakeSync: false });
    const base = m.bytes;
    const dispose = vi.fn(), replaced = vi.fn();
    m.registerVoice("customOneShot", () => null, { bytes: () => 1234, dispose: replaced });
    expect(m.bytes).toBe(base + 1234);
    m.registerVoice("customOneShot", () => null, { bytes: () => 4321, dispose });
    expect(replaced).toHaveBeenCalledOnce();
    expect(m.bytes).toBe(base + 4321);
    await m.dispose(false);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("registers all seven movements and the four Phase 2B voices by default; Layer C can be turned off", () => {
    const { ac, m, notes } = music({ bakeSync: false });
    expect(m.director.registered.map((x) => x.id)).toEqual([...CORE_MOVEMENTS, ...EXT_MOVEMENTS].map((x) => x.id));
    const triggers = (m as unknown as { triggers: Map<string, unknown> }).triggers;
    for (const voice of ["silkPluck", "feltTine", "bambooFlute", "baren", "warmBass", "woodMarimba", "waterHarp", "struckBronze"]) {
      expect(triggers.has(voice), voice).toBe(true);
    }
    expect((m.director as unknown as { layerC: unknown }).layerC).not.toBeNull();
    m.set({ hour: 10 });
    run(ac, m, 0, 180);
    expect(notes.some((n) => n.cellId.startsWith("layer-c-"))).toBe(true);
    for (const n of notes.filter((x) => x.cellId.startsWith("layer-c-"))) {
      expect(n.isForeground).toBe(false);
      expect(n.voice === "waterHarp" || (n.voice === "silkPluck" && n.orn === "h")).toBe(true);
    }
    const off = music({ layerC: false, bakeSync: false });
    expect((off.m.director as unknown as { layerC: unknown }).layerC).toBeNull();
    off.m.set({ hour: 10 });
    run(off.ac, off.m, 0, 120);
    expect(off.notes.some((n) => n.cellId.startsWith("layer-c-"))).toBe(false);
  });

  it("Layer C: queued multi-drop bursts never leak past a poll window and off-scale notes snap at onset", () => {
    const calm = (hour: number): DirectorInput => ({
      hour, night: 0, seasons: [0.7, 0.3, 0, 0], storm: 0, rain: 0, snow: 0, fog: 0, attention: 1,
      dewsKnown: true, psiLit: true, stale: false,
    });
    const d = new MusicDirector(0x2b0c0001, [...CORE_MOVEMENTS, ...EXT_MOVEMENTS], { layerC: true });
    const all: ScheduledNote[] = [];
    for (let t = 0; t < 1800; t += 1) {
      for (const n of d.poll(t, t + 1, calm(9 + t / 3600)).notes) {
        expect(n.t).toBeGreaterThanOrEqual(t);
        expect(n.t).toBeLessThan(t + 1);
        all.push(n);
      }
    }
    const layerCNotes = all.filter((n) => n.cellId.startsWith("layer-c-"));
    expect(layerCNotes.some((n) => n.voice === "waterHarp")).toBe(true);
    expect(layerCNotes.some((n) => n.cellId === "layer-c-harm")).toBe(true);
    for (const n of layerCNotes) {
      expect(n.isForeground).toBe(false);
      expect(n.voice === "waterHarp" || (n.voice === "silkPluck" && n.orn === "h")).toBe(true);
      const chord = d.chordAt(n.t);
      expect(n.layer).toBe("C");
      expect(isInKeyScale(n.midi, d.tonicAt(n.t), d.scaleAt(n.t)) || (chord && isChordTone(n.midi, chord))).toBe(true);
    }
    // Exercise a split burst directly. A sparse Poisson stream need not produce one in every run.
    const burst = [1800.85, 1801.15].map((t): ScheduledNote => ({
      t, dur: 0.9, voice: "waterHarp", midi: 76, vel: 0.2, isForeground: false, layer: "C",
      movement: d.movementAt(t)!, cellId: "layer-c-water",
    }));
    d.requeue(burst);
    const first = d.poll(1800, 1801, calm(9.5));
    expect(first.notes).toContain(burst[0]);
    expect(first.notes).not.toContain(burst[1]);
    // a queued Layer C note with an off-scale pitch snaps to the scale in force at its own onset
    const at = 1801.5;
    const inHarmony = (m: number) => isInKeyScale(m, d.tonicAt(at), d.scaleAt(at)) || isChordTone(m, d.chordAt(at)!);
    const offMidi = Array.from({ length: 12 }, (_, i) => i + 74).find((m) => !inHarmony(m))!;
    const queue = (d as unknown as { queue: { push(notes: ScheduledNote[]): void } }).queue;
    const movement = d.movementAt(at)!;
    queue.push([{
      t: at, dur: 0.9, voice: "waterHarp", midi: offMidi, vel: 0.2, pan: 0.3, isForeground: false,
      movement, cellId: "layer-c-test-water",
    }]);
    const res = d.poll(1801, 1802, calm(9.5));
    expect(res.notes).toContain(burst[1]);
    const snapped = res.notes.find((n) => n.cellId === "layer-c-test-water");
    expect(snapped).toBeDefined();
    expect(snapped!.midi).not.toBe(offMidi);
    expect(inHarmony(snapped!.midi)).toBe(true);
    expect(snapped!.midi).toBeGreaterThanOrEqual(74);
    expect(snapped!.midi).toBeLessThanOrEqual(86);
    for (const a of res.air.midis) expect([1, 11]).not.toContain((((snapped!.midi - a) % 12) + 12) % 12);
    // a queued Layer C note whose movement is no longer the one playing at its onset is dropped, not played
    queue.push([{
      t: 1802.5, dur: 0.9, voice: "waterHarp", midi: 74, vel: 0.2, pan: 0.3, isForeground: false,
      movement: "a-stale-movement", cellId: "layer-c-water",
    }]);
    expect(d.poll(1802, 1803, calm(9.5)).notes.some((n) => n.movement === "a-stale-movement")).toBe(false);
  });

  it("RegisterBag rotates the lead seat by chapter with its cooldown, and resume keeps the seat but resets Layer C", () => {
    const calm = (hour: number): DirectorInput => ({
      hour, night: 0, seasons: [0.7, 0.3, 0, 0], storm: 0, rain: 0, snow: 0, fog: 0, attention: 0.5,
      dewsKnown: true, psiLit: true, stale: false,
    });
    const d = new MusicDirector(0x2b0c0002, [...CORE_MOVEMENTS, ...EXT_MOVEMENTS], { layerC: true });
    const seats: string[] = [d.registerSeat.id];
    for (let t = 0; t < 7200; t += 2) {
      d.poll(t, t + 2, calm(9 + t / 3600));
      const id = d.registerSeat.id;
      if (id !== seats[seats.length - 1]) {
        if (seats.length >= 2) expect(id).not.toBe(seats[seats.length - 2]);
        seats.push(id);
      }
    }
    expect(seats.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seats).size).toBeGreaterThanOrEqual(3);
    const before = d.registerSeat.id;
    const layerC = (d as unknown as { layerC: { reset(t: number): void } }).layerC;
    const reset = vi.spyOn(layerC, "reset");
    d.resetForResume(8000);
    expect(reset).toHaveBeenCalledWith(8000);
    expect(d.registerSeat.id).toBe(before);
    // the resumed Awakening's jo keeps the interrupted chapter's seat (no rotation for it) ...
    d.poll(8000, 8002, calm(11.3));
    expect(d.registerSeat.id).toBe(before);
    // ... and the bag moves on, honouring its cooldown, only when that chapter's valley gives way to the next jo
    let t = 8002;
    while (d.registerSeat.id === before && t < 8000 + 1200) { d.poll(t, t + 2, calm(11.3)); t += 2; }
    expect(d.registerSeat.id).not.toBe(before);
    expect(new MusicDirector(0x2b0c0002, [...CORE_MOVEMENTS, ...EXT_MOVEMENTS], { layerC: true }).registerSeat.id).toBe(seats[0]);
  });

  it("idle settling is applied once (by the graph's music-bus trim): musicOut never takes a second idle cut", () => {
    const { ac, m } = music({ bakeSync: false });
    const gain = m.musicOut.gain as unknown as Param;
    m.set({ hour: 10, attention: 1, deepAttention: 1 });
    for (const [t, attention, deepAttention] of [[10, 0, 1], [20, 0, 0], [30, 1, 1]] as const) {
      ac.currentTime = t;
      m.set({ attention, deepAttention });
    }
    expect(gain.calls).toHaveLength(0);
    expect(gain.value).toBe(DEFAULT_MASTER_GAIN);
    // the −3 dB / −6 dB tiers themselves are the ambience's settle (ambience.settleTierDb, the mix suite's
    // connected-graph test); a full −6 dB here would stack to −12 dB
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3);
  });

  it("admits Phase 3's One Third, bonshō and rin to the ceremonial lane at priority 3: no melody note can steal them", () => {
    const ac = new Ctx();
    const pool = new VoicePool(() => ac.currentTime);
    const admit = vi.spyOn(pool, "admit");
    const m = new Music(ac as unknown as BaseAudioContext, new Node() as unknown as AudioNode, 11, { manual: true, voices: pool });
    made.push(m);
    expect(MUSIC_CUE_PRIORITY).toBe(3);
    const cues = [m.triggerOneThird(0.1), m.triggerBonsho(0.1), m.triggerRin(0.1)];
    for (const c of cues) expect(c).toBeTruthy();
    for (const [spec] of admit.mock.calls) {
      expect(spec.lane).toBe("ceremonial");
      expect(spec.priority).toBe(MUSIC_CUE_PRIORITY);
      expect(typeof spec.stop).toBe("function");
    }
    expect(pool.laneCount("ceremonial")).toBe(3);
    // the music lane fills and overflows with foreground notes (priority 1.8): they steal among themselves only
    m.set({ hour: 9 });
    const play = (m as unknown as { play(n: ScheduledNote): void }).play.bind(m);
    for (let i = 0; i < 2 * VOICE_LANES.music; i++) {
      play({ t: 0.2 + i * 0.01, dur: 4, voice: "feltTine", midi: 69, vel: 0.5, isForeground: true, layer: "B2", movement: "t", cellId: "t" });
      expect(pool.laneCount("ceremonial")).toBe(3);
    }
    expect(pool.laneCount("music")).toBe(VOICE_LANES.music);
    expect(pool.size).toBeLessThanOrEqual(VOICE_CAP);
    // and a stolen multi-source cue would stop every source: the pool holds each cue's own stop()
    const stop = vi.spyOn(cues[0]!, "stop");
    pool.retractLanes(["ceremonial"], 0.1);
    expect(stop).toHaveBeenCalledWith(expect.closeTo(0.1, 9));
  });

  it("plays the everyday struckBronze note as a rin, however low (never the Wreck Cove bonshō)", () => {
    const { ac, m } = music();
    const bronze = (m as unknown as { bronze: { trigger: (...a: unknown[]) => unknown } }).bronze;
    const trigger = vi.spyOn(bronze, "trigger");
    const fn = (m as unknown as { triggers: Map<string, (...a: unknown[]) => unknown> }).triggers.get("struckBronze")!;
    fn(ac, 1, 98, { t: 1, dur: 2, voice: "struckBronze", midi: 43, vel: 0.5, isForeground: true, layer: "B2", movement: "t", cellId: "t" }, m.musicOut);
    expect(trigger).toHaveBeenCalledOnce();
    expect((trigger.mock.calls[0]![4] as { kind?: string }).kind).toBe("rin");
  });

  it("a pause retracts every cue scheduled ahead (baren, One Third, bonshō, rin): none fires late on resume", () => {
    const ac = new Ctx();
    const pool = new VoicePool(() => ac.currentTime);
    const m = new Music(ac as unknown as BaseAudioContext, new Node() as unknown as AudioNode, 11, { manual: true, voices: pool });
    made.push(m);
    ac.currentTime = 10;
    const ahead = [m.triggerBaren(11), m.triggerOneThird(11.5), m.triggerBonsho(12), m.triggerRin(12)];
    const now = m.triggerRin(10);
    for (const h of [...ahead, now]) expect(h).toBeTruthy();
    const requeue = vi.spyOn(m.director, "requeue");
    const stops = ahead.map((h) => vi.spyOn(h!, "stop"));
    const nowStop = vi.spyOn(now!, "stop");
    vi.useFakeTimers();
    m.pause();
    for (const s of stops) expect(s).toHaveBeenCalled();
    // the bowl already ringing fades within 30 ms, so nothing bleeds through the pause or rings on after it
    expect(nowStop).toHaveBeenCalled();
    expect(requeue.mock.calls[0]![0]).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(pool.laneCount("ceremonial") + pool.laneCount("music")).toBe(0);
    const held = (m as unknown as { held: Set<unknown> }).held;
    expect(held.size).toBe(0);
    // and a cue asked for while paused is refused, not queued on the held clock
    for (const h of [m.triggerBaren(11), m.triggerOneThird(11), m.triggerBonsho(11), m.triggerRin(11)]) expect(h).toBeFalsy();
  });

  it("bakes bank by bank: one failing bank never abandons the banks after it; a disposed music holds 0 B", async () => {
    const { m } = music();
    const ok = { work: vi.fn(() => true), bakeAllSync: vi.fn() };
    const bad = { work: vi.fn(() => { throw new Error("no buffers"); }), bakeAllSync: vi.fn() };
    const internals = m as unknown as { bakeQueue: unknown[]; bakeIndex: number; baked: boolean; tick(): void };
    internals.bakeQueue = [bad, ok];
    internals.bakeIndex = 0;
    internals.baked = false;
    vi.spyOn(m, "step").mockImplementation(() => {});
    internals.tick();
    expect(bad.work).toHaveBeenCalledOnce();
    expect(ok.work).toHaveBeenCalledOnce();
    expect(internals.baked).toBe(true);
    expect(m.bytes).toBeGreaterThan(0);
    await m.dispose(false);
    expect(m.bytes).toBe(0);
  });

  it("exposes Phase 3's One Third, bonshō and rin helpers on the music bus", async () => {
    const { ac, m } = music();
    expect(m.triggerOneThird()).toBeTruthy();
    expect(m.triggerBonsho()).toBeTruthy();
    expect(m.triggerRin()).toBeTruthy();
    ac.currentTime = 5;
    const dest = new Node() as unknown as AudioNode;
    expect(m.triggerOneThird(6, dest)).toBeTruthy();
    expect(m.triggerBonsho(6, -0.4, 0.8, dest)).toBeTruthy();
    expect(m.triggerRin(6, 587.32, 0.4, 0.6, true, dest)).toBeTruthy();
    await m.dispose(false);
    expect(m.triggerOneThird()).toBeNull();
    expect(m.triggerBonsho()).toBeNull();
    expect(m.triggerRin()).toBeNull();
  });

  it("a short pause hands the consumed lookahead back: nothing starts while paused and resume plays it on time", () => {
    const { ac, m, notes } = music({ bakeSync: false });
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

  it("holds its whole PCM inside MUSIC_PCM_BUDGET_BYTES: silk + Phase 2B banks + the pink buffer", () => {
    const { m } = music();
    expect(m.bytes).toBeGreaterThan(1.4 * 1024 * 1024);
    expect(silkBankBytes()).toBeLessThanOrEqual(SILK_PCM_BUDGET_BYTES);
    const expected = silkBankBytes() + woodMarimbaBankBytes() + waterHarpBankBytes() + struckBronzeBankBytes() + MUSIC_PINK_BYTES;
    expect(m.bytes).toBe(expected);
    expect(m.bytes).toBeLessThanOrEqual(MUSIC_PCM_BUDGET_BYTES);
    expect(MUSIC_PCM_BUDGET_BYTES).toBe(2_202_000);
  });

  it("admits every one-shot into the shared pool's music lane (≤ 20 of VOICE_CAP 32) and releases them on dispose", async () => {
    const ac = new Ctx();
    const pool = new VoicePool(() => ac.currentTime);
    const admit = vi.spyOn(pool, "admit");
    const m = new Music(ac as unknown as BaseAudioContext, new Node() as unknown as AudioNode, 11, { manual: true, bakeSync: false, voices: pool });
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
    expect(VOICE_LANES).toEqual({ music: 20, world: 5, ui: 2, ceremonial: 5 });
    await m.dispose(false);
    expect(pool.laneCount("music")).toBe(0);
    expect(pool.retiringCount).toBe(0);
  });

  it("tells the ambience when a phrase sings (the 561 Hz pocket), and lets it go on dispose", async () => {
    const calls: boolean[] = [];
    const { ac, m } = music({ bakeSync: false, onPhraseActive: (a) => calls.push(a) });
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
    const { ac, m } = music({ bakeSync: false, onNowSounding: (l) => labels.push(l) });
    m.set({ hour: 10 });
    run(ac, m, 0, 30);
    expect(labels.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < labels.length; i++) expect(labels[i]).not.toBe(labels[i - 1]);
  });

  it("returns from a long hidden gap with a fresh, gentle Awakening instead of the stale plan", () => {
    const { ac, m, notes } = music({ bakeSync: false });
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
    expect(notes.find((n) => n.isForeground)?.isAwakening).toBe(true);
  });

  it("holds Kentō at 0 cents in Phase 2A unless enabled, and lets setKentoCents drive it", () => {
    const { ac, m } = music({ bakeSync: false });
    const reed = (m as unknown as { reed: { setKentoDetuneCents(c: number, t: number): void } }).reed;
    const kento = vi.spyOn(reed, "setKentoDetuneCents");
    m.set({ hour: 10, stale: true });
    run(ac, m, 0, 60, 1);
    expect(kento).not.toHaveBeenCalled();
    m.setKentoCents(5);
    run(ac, m, 60, 70, 1);
    expect(kento.mock.calls.map((c) => c[0])).toEqual([5]);
    const on = music({ kentoEnabled: true, bakeSync: false });
    const reedOn = (on.m as unknown as { reed: { setKentoDetuneCents(c: number, t: number): void } }).reed;
    const kentoOn = vi.spyOn(reedOn, "setKentoDetuneCents");
    on.m.set({ hour: 10, stale: true });
    run(on.ac, on.m, 0, 60, 1);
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

describe("Ink & Air: the refined Kentō and Phase 3's civic notes", () => {
  const kentoSpy = (m: Music) =>
    vi.spyOn((m as unknown as { reed: { setKentoDetuneCents(c: number, t: number): void } }).reed, "setKentoDetuneCents");
  const cents = (spy: ReturnType<typeof kentoSpy>) => spy.mock.calls.map((c) => c[0]);

  it("slips +5¢ while readings are unavailable and eases to +1.5¢ after ten minutes", () => {
    expect([KENTO_CENTS, KENTO_EASE_CENTS, KENTO_EASE_AFTER_SEC, KENTO_RECOVERY_MIN_SEC]).toEqual([5, 1.5, 600, 3]);
    const { ac, m } = music({ kentoEnabled: true, bakeSync: false });
    const k = kentoSpy(m);
    m.set({ hour: 10, dewsKnown: false });
    run(ac, m, 0, 60, 1);
    expect(cents(k)).toEqual([5]);
    run(ac, m, 60, KENTO_EASE_AFTER_SEC - 5, 1);
    expect(cents(k)).toEqual([5]);
    run(ac, m, KENTO_EASE_AFTER_SEC - 5, KENTO_EASE_AFTER_SEC + 5, 1);
    expect(cents(k)).toEqual([5, 1.5]);
  });

  it("locks back to 0¢ with ONE soft baren on recovery, only after ≥ 3 s of outage", () => {
    const { ac, m } = music({ kentoEnabled: true, bakeSync: false });
    const k = kentoSpy(m), baren = vi.spyOn(m, "triggerBaren");
    m.set({ hour: 10, stale: false });
    run(ac, m, 0, 5, 1);
    m.set({ stale: true });
    run(ac, m, 5, 15, 1);
    m.set({ stale: false });
    run(ac, m, 15, 25, 1);
    expect(cents(k)).toEqual([5, 0]);
    expect(baren).toHaveBeenCalledOnce();
    expect(baren.mock.calls[0]![1]).toBe(KENTO_BAREN_VEL);
    // a 2.5 s outage on the audio clock: the detune comes and goes, but no stroke
    baren.mockClear();
    m.set({ stale: true });
    run(ac, m, 25, 27.5, 1);
    m.set({ stale: false });
    run(ac, m, 27.5, 35, 1);
    expect(cents(k)).toEqual([5, 0, 5, 0]);
    expect(baren).not.toHaveBeenCalled();
  });

  it("a cold boot awaiting its first readings detunes but never presses a baren when they arrive", () => {
    const { ac, m } = music({ kentoEnabled: true, bakeSync: false });
    const k = kentoSpy(m), baren = vi.spyOn(m, "triggerBaren");
    m.set({ hour: 10, dewsKnown: false });
    run(ac, m, 0, 20, 1);
    m.set({ dewsKnown: true });
    run(ac, m, 20, 30, 1);
    expect(cents(k)).toEqual([5, 0]);
    expect(baren).not.toHaveBeenCalled();
  });

  it("a recovery while hidden past the long gap leaves the lock-back to the Awakening's own baren", () => {
    const { ac, m } = music({ kentoEnabled: true, bakeSync: false });
    let wall = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => wall);
    const baren = vi.spyOn(m, "triggerBaren");
    m.set({ hour: 10, stale: false });
    run(ac, m, 0, 5, 1);
    m.set({ stale: true });
    run(ac, m, 5, 15, 1);
    m.pause();
    wall += MUSIC_RESUME_RESET_MS + 1;
    m.set({ stale: false });
    m.resume();
    run(ac, m, 15, 25, 1);
    expect(baren).not.toHaveBeenCalled();
  });

  it("the One Third never sounds while the music is paused or released", () => {
    const { m } = music({ bakeSync: false });
    m.pause();
    expect(m.triggerOneThird(1)).toBeNull();
    m.resume();
    void m.dispose(false);
    expect(m.triggerOneThird(1)).toBeNull();
  });

  it("stays static at 0¢ under reduced motion, and toggling it mid-outage never fires a surprise baren", () => {
    const { ac, m } = music({ kentoEnabled: true, bakeSync: false });
    const k = kentoSpy(m), baren = vi.spyOn(m, "triggerBaren");
    m.set({ hour: 10, stale: true, reduced: true });
    run(ac, m, 0, 30, 1);
    expect(k).not.toHaveBeenCalled();
    m.set({ reduced: false });
    run(ac, m, 30, 40, 1);
    m.set({ reduced: true });
    run(ac, m, 40, 50, 1);
    m.set({ stale: false, reduced: false });
    run(ac, m, 50, 60, 1);
    expect(cents(k)).toEqual([5, 0]);
    expect(baren).not.toHaveBeenCalled();
  });

  it("civic ripples: a rising silk D4 → A4 (mint), a falling marimba A4 → D4 (burn), soft, on scale, never stealing melody", () => {
    const ac = new Ctx();
    const pool = new VoicePool(() => ac.currentTime);
    const m = new Music(ac as unknown as BaseAudioContext, new Node() as unknown as AudioNode, 5, { manual: true, voices: pool });
    made.push(m);
    const triggers = (m as unknown as { triggers: Map<string, (...a: unknown[]) => unknown> }).triggers;
    const silk = vi.fn(triggers.get("silkPluck")!), marimba = vi.fn(triggers.get("woodMarimba")!);
    triggers.set("silkPluck", silk); triggers.set("woodMarimba", marimba);
    const admit = vi.spyOn(pool, "admit");
    m.triggerCivicRipple("mint", 0.4, 1, 1);
    m.triggerCivicRipple("burn", -0.4, 0, 2);
    const notes = (fn: typeof silk) => fn.mock.calls.map((c) => c[3] as ScheduledNote);
    expect(notes(silk).map((n) => n.midi)).toEqual([62, 69]);
    expect(notes(marimba).map((n) => n.midi)).toEqual([69, 62]);
    expect(silk.mock.calls.map((c) => c[2])).toEqual([midiToHz(62), midiToHz(69)]);
    for (const n of [...notes(silk), ...notes(marimba)]) {
      expect(isInKeyScale(n.midi, m.clock.tonicMidiPc, m.clock.scale)).toBe(true);
      expect(n.vel).toBeGreaterThanOrEqual(0.14 * 0.85 - 1e-9);
      expect(n.vel).toBeLessThanOrEqual(0.24 + 1e-9);
      expect(n.isForeground).toBe(false);
    }
    expect(notes(silk)[1]!.t).toBeGreaterThan(notes(silk)[0]!.t);
    for (const [spec] of admit.mock.calls) expect(spec).toMatchObject({ lane: "music", priority: CIVIC_RIPPLE_PRIORITY });
    // a lane full of melody: a ripple is refused, never a melody note stolen
    pool.releaseLanes(["music"]);
    const play = (m as unknown as { play(n: ScheduledNote): void }).play.bind(m);
    for (let i = 0; i < VOICE_LANES.music; i++) {
      play({ t: 3 + i * 0.01, dur: 4, voice: "feltTine", midi: 69, vel: 0.5, isForeground: true, layer: "B2", movement: "t", cellId: "t" });
    }
    const melody = [...(pool as unknown as { active: Map<number, { priority: number; released: boolean }> }).active.values()];
    m.triggerCivicRipple("mint", 0, 1, 3.2);
    expect(pool.laneCount("music")).toBe(VOICE_LANES.music);
    expect(melody.every((v) => !v.released && v.priority === 1.8)).toBe(true);
    expect(m.finalRel).toBe(m.clock.finalRel);
  });

  it("a lamp's note is the music's rin (ceremonial, priority 3) at the lamp's pitch", () => {
    const { m } = music();
    const rin = vi.spyOn(m, "triggerRin");
    expect(m.triggerLampNote(RIN_ROOTS[1]!, 0.3, 0.4, 2)).toBeTruthy();
    expect(rin).toHaveBeenCalledWith(2, RIN_ROOTS[1], 0.3, 0.4, false);
  });
});
