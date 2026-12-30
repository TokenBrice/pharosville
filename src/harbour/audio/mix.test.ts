// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { DATA_CUE_CLAUSES } from "./legend";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import {
  AMBIENCE_AIR_FAR, AMBIENCE_LANES, AMBIENCE_TRIM, AMBIENCE_TRIM_DB, Ambience, ambienceAirSendFor, ANNIVERSARY_MA_SEC, BED_TRIM, CONCH_WET, cueWetSend, coveHush, dgaHz, BREATH, BREATH_PEAK, BREATH_SEC, DEFAULTS, HARBOUR_VOICE_LANES,
  HORN_FOG, kindGain, MUSIC_TRIM, NEAR_THUNDER_KM, ONRAMP, ONRAMP_FLOOR, SETTLE_BREATH_TAU_SEC, SETTLE_FALL_TAU_SEC, SETTLE_RISE_TAU_SEC,
  SOFTEN_DB, settleDb, settleTierDb, type AmbienceInputs, type AmbienceOptions,
} from "./ambience";
import { AUDITION_CLIP, AUDITION_SEC, FAR_AIR_FROM, farAirSend, geniusLoci } from "./ambience";
import { ClipBank, clipBankBudgetFor, MUSIC_PCM_RESERVE_BYTES } from "./bank";
import { AudioBeds, BEAM_BREATH, DROPLET_RATE, DROPLET_SEC } from "./beds/audio-beds";
import { CLIP_KINDS, CLIP_LAZY, makeRng, type ClipKind } from "./dsp";
import type { HybridManifest } from "./engine/hybrid-loader";
import { AIR_RETURN_GAIN, AIR_SENDS, dbToGain, DUCK_TABLE, PCM_BUDGET_BYTES, UI_GRAIN_BYTES, VOICE_CAP, VOICE_LANES, type VoiceLane } from "./engine/mix";
import { VoicePool } from "./engine/voices";
import { NOISE_POOL_BYTES } from "./engine/noise-pool";
import { ONE_THIRD_BLOOM_HZ } from "./engine/one-third";
import { attentionFor, deepAttentionFor, Feeder } from "./feed";
import { DEFAULT_MASTER_GAIN, Music, MUSIC_PCM_BUDGET_BYTES } from "./music";
import { midiToLatticeHz, MODE_FINALS, MODE_SCALES, MOODS } from "./music/music-clock";
import { CORE_MOVEMENTS } from "./music/movements-core";
import { compileCell, LEAD_CEILING_MIDI } from "./music/score-kit";

vi.mock("./engine/noise-pool", async (importOriginal) => {
  const real = await importOriginal<typeof import("./engine/noise-pool")>();
  const { cachedNoisePoolModule } = await import("./__fixtures__/test-noise-pool");
  return cachedNoisePoolModule(real);
});
vi.mock("./engine/harbour-air", async (importOriginal) => {
  const real = await importOriginal<typeof import("./engine/harbour-air")>();
  const { cachedHarbourAirModule } = await import("./__fixtures__/test-noise-pool");
  return cachedHarbourAirModule(real);
});

/**
 * The harbour mix at the Web Audio boundary, on the Phase 1 engine: the 4-bus graph the ambience feeds, the beds'
 * trim, the voices' lifetimes, the composed arrival, the ducks, the dead couplings fixed in 1C (drip, snow, the
 * stale veil), the grounded wildlife and the Pharos's breath. Loudness is metered offline on the real graph
 * (scripts/audio/mix-report.mjs; Phase 1D's 10-channel stems).
 */

class Param {
  value: number;
  constructor(v = 0) { this.value = v; }
  setValueAtTime = vi.fn(); linearRampToValueAtTime = vi.fn(); exponentialRampToValueAtTime = vi.fn();
  setTargetAtTime = vi.fn(); cancelScheduledValues = vi.fn(); setValueCurveAtTime = vi.fn();
}
class Node {
  readonly to: unknown[] = [];
  private readonly params = new Map<string, Param>();
  private p(k: string, v = 0): Param { let x = this.params.get(k); if (!x) { x = new Param(v); this.params.set(k, x); } return x; }
  get gain() { return this.p("gain", 1); } get frequency() { return this.p("frequency", 350); }
  get Q() { return this.p("Q", 1); } get detune() { return this.p("detune"); }
  get pan() { return this.p("pan"); } get playbackRate() { return this.p("playbackRate", 1); }
  get threshold() { return this.p("threshold"); } get knee() { return this.p("knee"); }
  get ratio() { return this.p("ratio"); } get attack() { return this.p("attack"); }
  get release() { return this.p("release"); } get offset() { return this.p("offset"); }
  type = ""; curve: Float32Array | null = null; oversample = "none"; buffer: unknown = null; loop = false; normalize = true;
  channelCount = 2; channelCountMode = "max"; channelInterpretation = "speakers";
  onended: (() => void) | null = null;
  disconnect = vi.fn(); start = vi.fn(); stop = vi.fn(); setPeriodicWave = vi.fn();
  constructor(readonly kind: string) {}
  connect<T>(n: T): T { this.to.push(n); return n; }
}
interface FakeBuffer { length: number; sampleRate: number; numberOfChannels: number; duration: number; getChannelData(c: number): Float32Array; copyToChannel(s: Float32Array, c: number, o?: number): void }
/** Just enough of a context: every node it makes is kept, with its connections and automation. */
class Ctx {
  sampleRate = 48000;
  currentTime = 0;
  state = "running";
  readonly nodes: Node[] = [];
  readonly destination = new Node("destination");
  private readonly make = (kind: string) => () => { const n = new Node(kind); this.nodes.push(n); return n; };
  createGain = this.make("gain"); createBiquadFilter = this.make("biquad"); createStereoPanner = this.make("panner");
  createDynamicsCompressor = this.make("compressor"); createWaveShaper = this.make("shaper");
  createOscillator = this.make("oscillator"); createBufferSource = this.make("source");
  createChannelSplitter = this.make("splitter"); createChannelMerger = this.make("merger"); createConstantSource = this.make("constant");
  createPeriodicWave = vi.fn(() => ({}));
  createBuffer(channels: number, length: number, sampleRate: number): FakeBuffer {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      length, sampleRate, numberOfChannels: channels, duration: length / sampleRate,
      copyToChannel: (pcm: Float32Array, ch: number, offset = 0) => data[ch]!.set(pcm, offset), getChannelData: (ch: number) => data[ch]!,
    };
  }
  resume = vi.fn(async () => undefined); suspend = vi.fn(async () => undefined); close = vi.fn(async () => undefined);
  ofKind(kind: string) { return this.nodes.filter((n) => n.kind === kind); }
}
/** The same, with convolvers: the Harbour Air builds its IRs. */
class AirCtx extends Ctx { createConvolver = (() => { const n = new Node("convolver"); this.nodes.push(n); return n; }); }

interface Internals {
  rnd(): number;
  play(kind: ClipKind, at: number, level: number, pan?: number, rate?: number, dist?: number, back?: number, wet?: number): number;
  next: { wave: number; lap: number; gull: number; horn: number };
  bedTrim: Node; ambIn: Node; ambGate: Node; cueGate: Node; cueWetGate: Node | null; musicGate: Node;
  beds: AudioBeds | null;
  voices: { size: number };
  wetness: number;
  pendingBeam: unknown;
}

const made: Ambience[] = [];
function ambience(inputs: Partial<AmbienceInputs> = {}, opts: AmbienceOptions = {}, ac: Ctx = new Ctx()) {
  const amb = new Ambience(ac as unknown as BaseAudioContext, { seed: 7, manual: true, ...opts });
  made.push(amb);
  const g = amb as unknown as Internals;
  amb.set(inputs);
  return { ac, amb, g, graph: amb.engine.graph };
}
const asNode = (n: unknown) => n as Node;
/** Step the scheduler every 120 ms of audio time over [from, until). */
function run(ac: Ctx, amb: Ambience, from: number, until: number): void {
  for (let t = from; t < until; t += 0.12) { ac.currentTime = t; amb.step(); }
}
/** A ready clip for every kind (the bank's synthesis has its own suite). */
function clips(ac: Ctx, seconds = 0.5) {
  const buf = ac.createBuffer(1, Math.round(seconds * 48000), 48000);
  return vi.spyOn(ClipBank.prototype, "pick").mockReturnValue(buf as unknown as AudioBuffer);
}

beforeEach(() => {
  vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
  vi.stubGlobal("cancelIdleCallback", vi.fn());
  // the scheduler's tests never synthesise a clip (DSP and the bank have their own suites)
  vi.spyOn(ClipBank.prototype, "work").mockReturnValue(false);
  vi.spyOn(ClipBank.prototype, "ready").mockReturnValue(true);
});
afterEach(async () => {
  for (const a of made.splice(0)) await a.dispose(false);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("harbour sound: the 4-bus graph the ambience feeds", () => {
  it("retires the legacy master: no glue or 20:1 ceiling, no master shaper, no slap-back, no raw loops", () => {
    const { ac } = ambience();
    // the limiter's own native compressor and safety shaper are the only ones left
    expect(ac.ofKind("compressor")).toHaveLength(1);
    expect(ac.ofKind("shaper")).toHaveLength(1);
    expect(ac.nodes.some((n) => n.kind === "delay")).toBe(false);
    // every looping source is a bed (sea, foam ×2, shoals, low wind, pine wind, rain, droplets ×2)
    expect(ac.ofKind("source").filter((s) => s.loop)).toHaveLength(9);
  });

  it("routes the beds through a 0.18/0.2 trim into the ambience bus, and the horn and breath into the cue bus", () => {
    const { g, graph, amb } = ambience();
    expect(BED_TRIM).toBeCloseTo(0.9, 9);
    expect(g.bedTrim.gain.value).toBeCloseTo(0.9, 9);
    expect(g.bedTrim.to).toEqual([g.ambIn]);
    expect(g.ambIn.to).toEqual([g.ambGate]);
    expect(g.ambGate.to).toEqual([graph.input.ambience]);
    expect(g.cueGate.to).toEqual([graph.input.cue]);
    expect(amb.cueIn()).toBe(g.cueGate);
    expect(amb.uiIn()).toBe(graph.input.ui);
    expect(asNode(amb.musicIn()).to).toEqual([g.musicGate]);
    expect(g.musicGate.to).toEqual([graph.input.music]);
    expect(amb.taps).toBe(graph.taps);
    expect(g.beds).toBeInstanceOf(AudioBeds);
  });

  it("plays a koi ring as two damped modes in one quiet world voice with only ambience enabled", () => {
    const { ac, amb, g } = ambience({ garden: 0.5 });
    amb.setModeGates({ music: false, ambience: true, cue: false });
    const bytes = amb.bytes, before = ac.nodes.length;
    amb.triggerKoiRipple(-0.4);
    const nodes = ac.nodes.slice(before), modes = nodes.filter((n) => n.kind === "oscillator");
    expect(modes.map((o) => o.frequency.value)).toEqual([587.32, 1174.64]);
    for (const o of modes) expect(asNode(o.to[0]).gain.linearRampToValueAtTime).toHaveBeenCalledWith(expect.any(Number), 0.008);
    expect(nodes.find((n) => n.to.includes(g.ambIn))?.pan.value).toBeCloseTo(-0.4);
    const voices = amb.engine.voices.voices();
    expect(voices).toHaveLength(1);
    expect(voices[0]).toMatchObject({ lane: "world", priority: 0.6 });
    expect(asNode(voices[0].gainNode).gain.setValueAtTime).toHaveBeenCalledWith(0.016, 0);
    expect(amb.bytes).toBe(bytes);
    modes.forEach((o) => o.onended?.());
    expect(amb.engine.voices.size).toBe(0);
    for (const n of nodes) expect(n.disconnect).toHaveBeenCalled();
  });

  it("sends to the Air post-EQ and post-duck from each bus fader, and keeps the ui bus dry", () => {
    const { graph } = ambience({}, {}, new AirCtx());
    const n = graph.nodes;
    expect(asNode(n.duckA).to).toContain(n.ambienceFader);
    expect(asNode(n.ambienceFader).to).toEqual(expect.arrayContaining([n.masterSum, n.ambienceAirSend]));
    expect(asNode(n.duckM).to).toContain(n.musicFader);
    expect(asNode(n.musicFader).to).toEqual(expect.arrayContaining([n.masterSum, n.musicAirSend]));
    expect(asNode(n.worldCueFader).to).toEqual(expect.arrayContaining([n.masterSum, n.cueAirSend]));
    expect(asNode(n.uiFoleyFader).to).toEqual([n.masterSum]);
  });

  it("switches the stereo garden beds with hysteresis and disconnects both reads on pause and teardown", async () => {
    const ac = new Ctx();
    const manifest = JSON.parse(readFileSync("public/harbour/audio/manifest.json", "utf8")) as HybridManifest;
    const predecoded = new Map<string, AudioBuffer>();
    for (const e of manifest.entries.filter((e) => e.kind === "nature")) {
      predecoded.set(e.id, ac.createBuffer(e.channels, Math.round(e.durationSec * e.sampleRate), e.sampleRate) as AudioBuffer);
    }
    const { amb, g } = ambience({ night: 0, hour: 6, garden: 1 }, { hybrid: { manifest, predecoded } }, ac);
    const store = amb.hybrid!;
    const reads = (id: string) => ac.ofKind("source").filter((s) => s.loop && s.buffer === store.get(id));
    const birds = reads("garden-birds"), brook = reads("garden-brook");
    expect(store.get("night-crickets")).toBeNull();
    expect(brook).toHaveLength(2);
    expect(birds.map((s) => s.playbackRate.value)).toEqual([1, 1.008]);
    expect(birds[0].start).toHaveBeenCalledWith(0, 0);
    expect(birds[1].start).toHaveBeenCalledWith(0, 0.41 * store.get("garden-birds")!.duration);
    const pans = birds.map((s) => asNode(s.to[0]));
    expect(pans.map((p) => p.pan.value)).toEqual([-0.55, 0.55]);
    const bus = asNode(pans[0].to[0]);
    expect(pans[1].to[0]).toBe(bus);
    expect(bus.to[0]).toBe(g.ambIn);
    expect(bus.gain.setTargetAtTime).toHaveBeenCalledWith(dbToGain(store.entry("garden-birds")!.trimDb) * Math.SQRT1_2, 0, 0.05);
    expect(amb.bytes).toBe(amb.engine.bytes);
    amb.set({ night: 0.54 });
    expect(birds[0].stop).not.toHaveBeenCalled();
    amb.set({ night: 0.55 });
    expect(store.get("garden-birds")).toBeNull();
    for (const s of birds) expect(s.stop).toHaveBeenCalled();
    const crickets = reads("night-crickets");
    expect(crickets).toHaveLength(2);
    amb.set({ night: 0.45 });
    expect(crickets[0].stop).not.toHaveBeenCalled();
    amb.pause();
    for (const s of [...birds, ...brook, ...crickets]) {
      expect(s.stop).toHaveBeenCalled();
      expect(s.disconnect).toHaveBeenCalled();
    }
    amb.set({ night: 0.44, garden: 0 });
    expect(store.get("garden-birds")).toBeNull();
    amb.resume();
    expect(store.get("night-crickets")).toBeNull();
    const resumed = reads("garden-birds").filter((s) => !s.stop.mock.calls.length);
    expect(resumed).toHaveLength(2);
    await amb.dispose(false);
    for (const s of resumed) {
      expect(s.stop).toHaveBeenCalled();
      expect(s.disconnect).toHaveBeenCalled();
    }
    expect(amb.bytes).toBe(0);
  });

  it("leaves room for native Air and the music reserve even at 192 kHz", () => {
    const ac = new AirCtx();
    ac.sampleRate = 192000;
    const { amb, graph } = ambience({}, {}, ac);
    const bank = (amb as unknown as { bank: ClipBank }).bank;
    const droplets = Math.round(DROPLET_SEC * DROPLET_RATE) * 4;
    expect(bank.budgetBytes + Math.max(graph.bytes, graph.air!.nativeBytes) + NOISE_POOL_BYTES
      + droplets + UI_GRAIN_BYTES + MUSIC_PCM_RESERVE_BYTES).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
  });

  it.each([44100, 96000])("leaves room for Air + noise + bank budget + droplets + music ≤ 12 MiB at %i Hz", (sr) => {
    const ac = new AirCtx();
    ac.sampleRate = sr;
    const { amb, graph } = ambience({}, {}, ac);
    const bank = (amb as unknown as { bank: ClipBank }).bank;
    const droplets = Math.round(DROPLET_SEC * DROPLET_RATE) * 4;
    const air = Math.max(graph.bytes, graph.air!.nativeBytes);
    expect(bank.budgetBytes).toBe(clipBankBudgetFor({ totalBytes: PCM_BUDGET_BYTES, airBytes: air, noiseBytes: NOISE_POOL_BYTES, dropletBytes: droplets }));
    expect(bank.budgetBytes + air + NOISE_POOL_BYTES + droplets + UI_GRAIN_BYTES + MUSIC_PCM_RESERVE_BYTES).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
    expect(bank.budgetBytes + air + NOISE_POOL_BYTES + droplets + UI_GRAIN_BYTES + MUSIC_PCM_BUDGET_BYTES).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
  });

  it("accounts its PCM at 48000 Hz with a REAL bank: Air + noise + every clip + droplets + music ≤ 12 MiB", () => {
    // this one synthesises for real: no stubbed bank
    vi.mocked(ClipBank.prototype.work).mockRestore();
    vi.mocked(ClipBank.prototype.ready).mockRestore();
    const ac = new AirCtx();
    ac.sampleRate = 48000;
    const { amb } = ambience({}, {}, ac);
    for (const kind of CLIP_KINDS) amb.prepare(kind); // every lazy kind warmed at once (manual: built now)
    const bank = (amb as unknown as { bank: ClipBank }).bank;
    const air = amb.engine.graph.bytes;
    expect(air).toBe(amb.engine.graph.heldBytes); // offline: both IRs baked
    for (const kind of CLIP_KINDS.filter((k) => !CLIP_LAZY.has(k))) expect(bank.ready(kind)).toBe(true);
    expect(bank.bytes).toBeGreaterThan(1.5 * 1024 * 1024);
    expect(bank.bytes).toBeLessThanOrEqual(bank.budgetBytes);
    const droplets = Math.round(DROPLET_SEC * DROPLET_RATE) * 4;
    expect(amb.hybrid).toBeNull();
    expect(amb.engine.bytes).toBe(air + NOISE_POOL_BYTES + bank.bytes + droplets);
    expect(amb.bytes).toBe(air + NOISE_POOL_BYTES + bank.bytes + droplets);
    expect(amb.bytes + MUSIC_PCM_RESERVE_BYTES).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
    expect(amb.bytes + MUSIC_PCM_BUDGET_BYTES).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
  });

  it("reclaims unpinned hybrid PCM so lazy storm clips still load inside 12 MiB", () => {
    vi.mocked(ClipBank.prototype.work).mockRestore();
    vi.mocked(ClipBank.prototype.ready).mockRestore();
    const ac = new AirCtx();
    ac.sampleRate = 48000;
    const makeBuf = (len: number, sr: number) => ac.createBuffer(1, len, sr) as unknown as AudioBuffer;
    const manifest = {
      version: 1 as const,
      license: "CC0-1.0" as const,
      entries: [
        { id: "garden-birds", kind: "nature" as const, tier: "b" as const, role: "birds" as const, path: "/harbour/audio/garden-birds.mp3", sampleRate: 24000, channels: 1, delaySamples: 0, durationSec: 10.5, bytes: 1, sha256: "0".repeat(64), trimDb: -31 },
        { id: "garden-brook", kind: "nature" as const, tier: "b" as const, role: "brook" as const, path: "/harbour/audio/garden-brook.mp3", sampleRate: 16000, channels: 1, delaySamples: 0, durationSec: 7.0, bytes: 1, sha256: "0".repeat(64), trimDb: -22 },
      ],
    };
    const predecoded = new Map([["garden-birds", makeBuf(252000, 24000)], ["garden-brook", makeBuf(112000, 16000)]]);
    const { amb } = ambience({ garden: 1, waterfall: 0.8 }, { hybrid: { manifest, predecoded } }, ac);
    // Reserve almost all remaining headroom so storm clips must evict an unpinned nature bed.
    const filler = Math.max(0, PCM_BUDGET_BYTES - amb.engine.bytes - 16_384);
    expect(amb.engine.reserveExternal("tight", filler)).toBe(true);
    const beforeHybrid = amb.hybrid!.bytes;
    expect(beforeHybrid).toBeGreaterThan(0);
    amb.prepare("thunder");
    amb.prepare("rumble");
    amb.prepare("drip");
    const bank = (amb as unknown as { bank: ClipBank }).bank;
    expect(bank.ready("thunder")).toBe(true);
    expect(bank.ready("rumble")).toBe(true);
    expect(bank.ready("drip")).toBe(true);
    expect(amb.hybrid!.bytes).toBeLessThan(beforeHybrid);
    expect(amb.engine.bytes).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
  });

  it("exposes the limiter's mode and readiness, and the noise pool's", async () => {
    const { amb } = ambience({}, { waitForWorklet: true });
    await expect(amb.limiterReady).resolves.toBe("native");
    expect(amb.limiterMode).toBe("native");
    await expect(amb.noiseReady).resolves.toBeTruthy();
  });

  it("delegates volume, balance, output mode and the mode gates to the graph", () => {
    const { amb, g, graph } = ambience();
    const vol = vi.spyOn(graph, "setVolumeStep"), bal = vi.spyOn(graph, "setBalance"), out = vi.spyOn(graph, "setOutputMode");
    amb.setVolumeStep(4); amb.setBalance("sea"); amb.setOutputMode("headphones");
    expect(vol).toHaveBeenCalledWith(4); expect(bal).toHaveBeenCalledWith("sea"); expect(out).toHaveBeenCalledWith("headphones");
    amb.setModeGates({ music: false, cue: true });
    expect(g.musicGate.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, expect.any(Number));
    expect(g.cueGate.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 0, expect.any(Number));
    expect(g.ambGate.gain.setTargetAtTime).not.toHaveBeenCalled();
    const pocket = vi.spyOn(graph, "setPocket");
    amb.setPhraseActive(true, 3);
    expect(pocket).toHaveBeenCalledWith(1, 3);
  });

  it("cuts user volume to exact zero immediately and glides back without moving the speaker gate", () => {
    const { ac, amb, graph } = ambience({}, { volumeStep: 10 });
    const volume = asNode(graph.nodes.userVolume).gain;
    const gate = asNode(graph.nodes.fadeGate).gain;
    graph.setVolumeStep(4, 3);
    volume.cancelScheduledValues.mockClear();
    volume.setTargetAtTime.mockClear();
    ac.currentTime = 2;
    amb.setVolumeStep(0);
    expect(volume.cancelScheduledValues).toHaveBeenCalledExactlyOnceWith(2);
    expect(volume.setValueAtTime).toHaveBeenCalledExactlyOnceWith(0, 2);
    expect(volume.cancelScheduledValues).toHaveBeenCalledBefore(volume.setValueAtTime);
    expect(volume.setTargetAtTime).not.toHaveBeenCalled();
    expect(graph.gateTarget).toBe(1);
    expect(gate.linearRampToValueAtTime).not.toHaveBeenCalled();
    ac.currentTime = 4;
    amb.setVolumeStep(10);
    expect(volume.setTargetAtTime).toHaveBeenLastCalledWith(1, 4, 0.05);
  });

  it("disposes its beds, voices and engine once, never closing the context (the controller owns it)", async () => {
    const { ac, amb, g } = ambience();
    const beds = vi.spyOn(g.beds!, "dispose"), engine = vi.spyOn(amb.engine, "dispose");
    const disposal = amb.dispose(false);
    expect(amb.dispose(false)).toBe(disposal);
    await disposal;
    expect(beds).toHaveBeenCalledOnce();
    expect(engine).toHaveBeenCalledOnce();
    expect(ac.close).not.toHaveBeenCalled();
    for (const s of ac.ofKind("source").filter((x) => x.loop)) expect(s.buffer).toBeNull();
  });
});

describe("harbour sound: voices", () => {
  it("plays a one-shot as source → gain → lowpass → panner into its bus, and disconnects it all when it ends", () => {
    const { ac, amb, g } = ambience();
    clips(ac);
    const from = ac.nodes.length;
    expect(g.play("lap", 1, 0.5, 0.4, 1, 0.5)).toBeCloseTo(0.5);
    const [src, amp, lp, pan] = ac.nodes.slice(from);
    expect(src!.kind).toBe("source");
    expect(src!.to).toEqual([amp]);
    expect(amp!.to).toEqual([lp]);
    expect(lp).toMatchObject({ kind: "biquad", type: "lowpass" });
    expect(lp!.to).toEqual([pan]);
    expect(pan!.to).toEqual([g.ambIn]);
    expect(src!.start).toHaveBeenCalledWith(1);
    expect(g.voices.size).toBe(1);
    src!.onended!();
    for (const n of [src, amp, lp, pan]) expect(n!.disconnect).toHaveBeenCalled();
    expect(g.voices.size).toBe(0);
    void amb;
  });

  it("folds a low voice's pan to the centre (< 250 Hz) and leaves a high one placed", () => {
    const { ac, g } = ambience();
    clips(ac);
    const from = ac.nodes.length;
    g.play("rumble", 1, 1, 0.9, 1, 0.8);
    g.play("bell", 1, 1, 0.9, 1, 0);
    const pans = ac.nodes.slice(from).filter((n) => n.kind === "panner").map((n) => n.pan.value);
    expect(pans).toEqual([0, 0.9]);
  });

  it("never holds more than VOICE_CAP voices, however busy the moment", () => {
    const { ac, g } = ambience();
    clips(ac, 5);
    for (let i = 0; i < 60; i++) g.play(i % 2 ? "lap" : "bell", 1, 1, 0, 1);
    expect(g.voices.size).toBeLessThanOrEqual(VOICE_CAP);
  });

});

describe("harbour sound: the titan's conch sits mostly in the Air", () => {
  /**
   * Linear amplitude from `n` to masterSum, split into the dry share and the share returning through the Air
   * (unit convolvers; only gain nodes scale: a filter's `gain` is dB).
   */
  function toMaster(n: Node, master: unknown, airIn: unknown, viaAir = false, k = 1, out = { dry: 0, wet: 0 }, depth = 0) {
    if (depth > 64) throw new Error("cycle");
    if (n === master) { out[viaAir ? "wet" : "dry"] += k; return out; }
    const g = n.kind === "gain" ? n.gain.value : 1;
    for (const x of n.to) if (x instanceof Node) toMaster(x, master, airIn, viaAir || x === airIn, k * g, out, depth + 1);
    return out;
  }
  const conchTail = (ac: Ctx, from: number) => ac.nodes.slice(from).find((n) => n.kind === "panner")!;

  it("delivers 80 % of the conch's amplitude at masterSum through the Air (≥ 70 % wet), the dry share on the cue bus", () => {
    const { ac, g, graph } = ambience({}, {}, new AirCtx());
    expect(graph.input.air).toBe(graph.air!.input);
    expect(g.cueWetGate!.to).toEqual([graph.input.air]);
    clips(ac);
    const from = ac.nodes.length;
    expect(g.play("conch", 1, 1, 0.3, 1, 0.8, 0, CONCH_WET)).toBeGreaterThan(0);
    const tail = conchTail(ac, from);
    const [dry, send] = tail.to as Node[];
    expect(dry!.gain.value).toBeCloseTo(1 - CONCH_WET, 9);
    expect(dry!.to).toEqual([g.cueGate]);
    expect(send!.gain.value).toBeCloseTo(cueWetSend(CONCH_WET), 9);
    expect(send!.to).toEqual([g.cueWetGate]);
    const a = toMaster(tail, graph.nodes.masterSum, graph.air!.input);
    expect(a.dry).toBeCloseTo(1 - CONCH_WET, 6);
    expect(a.wet).toBeCloseTo(CONCH_WET, 6);
    expect(a.wet / (a.dry + a.wet)).toBeGreaterThanOrEqual(0.7);
    expect(a.wet ** 2 / (a.dry ** 2 + a.wet ** 2)).toBeGreaterThan(0.9);
    // the send formula: the dry share's own cue-bus send is counted in
    expect((1 - CONCH_WET) * AIR_SENDS.cue * AIR_RETURN_GAIN + cueWetSend(CONCH_WET) * AIR_RETURN_GAIN).toBeCloseTo(CONCH_WET, 9);
  });

  it("the voice pool releases the split's gains with the voice", () => {
    const { ac, g } = ambience({}, {}, new AirCtx());
    clips(ac);
    const from = ac.nodes.length;
    g.play("conch", 1, 1, 0, 1, 0.8, 0, CONCH_WET);
    const [dry, send] = conchTail(ac, from).to as Node[];
    ac.nodes.slice(from).find((n) => n.kind === "source")!.onended!();
    expect(dry!.disconnect).toHaveBeenCalled();
    expect(send!.disconnect).toHaveBeenCalled();
  });

  it("conch() asks for the wet placement; every other cue keeps its plain cue-bus routing", () => {
    const { ac, amb, g } = ambience({}, {}, new AirCtx());
    clips(ac);
    const play = vi.spyOn(g, "play");
    amb.conch(1, 0.4);
    run(ac, amb, 0.12, 1.2);
    expect(play.mock.calls.filter((c) => c[0] === "conch").map((c) => c[7])).toEqual([CONCH_WET]);
    const from = ac.nodes.length;
    g.play("bell", 1, 1, 0.2, 1, 0.4);
    g.play("tolling", 1, 1, -0.2, 1, 0.7);
    const fresh = ac.nodes.slice(from);
    for (const pn of fresh.filter((n) => n.kind === "panner")) expect(pn.to).toEqual([g.cueGate]);
    expect(fresh.some((n) => n.to.includes(g.cueWetGate))).toBe(false);
  });

  it("the cue mode gate silences the wet branch too (Music only without music cues)", () => {
    const { amb, g } = ambience({}, {}, new AirCtx());
    amb.setModeGates({ ambience: false, music: true, cue: false });
    expect(g.cueGate.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, expect.any(Number));
    expect(g.cueWetGate!.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, expect.any(Number));
    amb.setModeGates({ cue: true });
    expect(g.cueWetGate!.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 0, expect.any(Number));
    amb.setModeGates({ music: false });
    expect(g.cueWetGate!.gain.setTargetAtTime).toHaveBeenCalledTimes(2);
  });

  it("without a live Air (no convolver) the conch falls back to the dry cue bus", () => {
    const { ac, g, graph } = ambience();
    expect(graph.input.air).toBeNull();
    expect(g.cueWetGate).toBeNull();
    clips(ac);
    const from = ac.nodes.length;
    g.play("conch", 1, 1, 0.3, 1, 0.8, 0, CONCH_WET);
    expect(conchTail(ac, from).to).toEqual([g.cueGate]);
  });
});

describe("harbour sound: the composed arrival (E32)", () => {
  it("rises dB-linearly from a floor 24 dB down to unity in 4 s as the beds start", () => {
    const { graph } = ambience();
    const fade = graph.nodes.fadeGate.gain as unknown as Param;
    expect(ONRAMP).toBe(4);
    expect(fade.setValueAtTime).toHaveBeenCalledWith(ONRAMP_FLOOR, 0);
    expect(fade.exponentialRampToValueAtTime).toHaveBeenCalledExactlyOnceWith(1, ONRAMP);
    expect(20 * Math.log10(ONRAMP_FLOOR)).toBeCloseTo(-24);
  });

  it("opens calm water with a lap, a gull near 4 s and an unaccented wash at 8–18 s", () => {
    const { ac, amb, g } = ambience({ seaAvailable: true, sea: [0.1, 0.35, 0, 0.8] });
    const first = g.next.wave;
    expect(first).toBeGreaterThanOrEqual(8);
    expect(first).toBeLessThanOrEqual(18);
    expect(ambience({}, { seed: 7 }).g.next.wave).toBe(first);
    expect(ambience({}, { seed: 8 }).g.next.wave).not.toBe(first);
    vi.spyOn(g, "rnd").mockReturnValue(0.1); // would trigger a 1.25× set on rough water
    const play = vi.spyOn(g, "play").mockReturnValue(1);
    run(ac, amb, 0.12, 18);
    const at = (k: ClipKind) => play.mock.calls.filter((c) => c[0] === k).map((c) => c[1]).sort((a, b) => a - b);
    expect(at("lap")[0]).toBeCloseTo(0.3);
    expect(at("lap")[0]).toBeLessThan(Math.min(...at("shore"), ...at("gull"), ...at("bell")));
    const wash = play.mock.calls.find((c) => c[0] === "shore")!;
    expect(wash[1]).toBeCloseTo(first);
    expect(wash[2]).toBeCloseTo(0.9 * (0.55 + 0.45 * 0.1) * 0.85);
    // a governed cue sounds once its coalescing window (180 ms) has closed
    expect(at("gull")[0]).toBeGreaterThanOrEqual(3.7);
    expect(at("gull")[0]).toBeLessThanOrEqual(4.3 + 0.18 + 0.13);
  });

  it("keeps the early wash and the second-swell buoy on rough water", () => {
    const { ac, amb, g } = ambience({ seaAvailable: true, sea: [0.85, 1, 1, 1.35] });
    vi.spyOn(g, "rnd").mockReturnValue(0.5);
    const play = vi.spyOn(g, "play").mockReturnValue(1);
    run(ac, amb, 0.12, 16);
    const washes = play.mock.calls.filter(([k]) => k === "shore").map((c) => c[1]);
    expect(washes[0]).toBeCloseTo(1.5);
    const second = washes.find((t) => t > washes[0] + 5)!;
    expect(play.mock.calls.find(([k]) => k === "bell")![1]).toBeGreaterThan(second);
  });

  it("shelters both shore washes and the reef by 9 dB in the garden, leaving laps alone", () => {
    expect([kindGain("shore"), kindGain("reef")]).toEqual([0.12, 0.12]);
    const levels = (garden: number, night = 0) => {
      const { ac, amb, g } = ambience({ seaAvailable: true, garden, night, autumn: 1 });
      vi.spyOn(g, "rnd").mockReturnValue(0.5);
      const play = vi.spyOn(g, "play").mockReturnValue(1);
      ac.currentTime = 19;
      amb.step();
      return (kind: ClipKind) => play.mock.calls.filter(([k]) => k === kind).map((c) => c[2]);
    };
    const open = levels(0), sheltered = levels(1);
    expect(open("shore")).toHaveLength(2);
    expect(open("reef")).toHaveLength(1);
    for (const kind of ["shore", "reef"] as const) {
      open(kind).forEach((level, i) => expect(sheltered(kind)[i]).toBeCloseTo(level * dbToGain(-9), 9));
    }
    expect(sheltered("lap")).toEqual(open("lap"));
    const afterDark = levels(1, 1);
    for (const kind of ["shore", "reef", "lap", "rustle"] as const) {
      expect(sheltered(kind).length).toBeGreaterThan(0);
      sheltered(kind).forEach((level, i) => expect(afterDark(kind)[i]).toBeCloseTo(level * dbToGain(-3), 9));
    }
  });

  it("a swell waits for its wash's clip, and a lap for its own, rather than pass unheard", () => {
    const { ac, amb, g } = ambience({ seaAvailable: true });
    let ready = false;
    const play = vi.spyOn(g, "play").mockImplementation((kind) => (ready || (kind !== "shore" && kind !== "lap") ? 1 : 0));
    const first = g.next.wave;
    run(ac, amb, 0.12, 19);
    expect(g.next.wave).toBe(first);
    expect(g.next.lap).toBeCloseTo(0.3);
    ready = true;
    play.mockClear();
    run(ac, amb, 19.12, 19.2);
    expect(play.mock.calls.find((c) => c[0] === "shore")![1]).toBeCloseTo(19.12);
    expect(play.mock.calls.some(([kind, at]) => kind === "lap" && at === 19.12)).toBe(true);
    expect(g.next.wave).toBeGreaterThan(25);
  });
});

describe("harbour sound: ducks and soft cues", () => {
  it(`near thunder (≤ ${NEAR_THUNDER_KM} km) ducks music −6 dB and ambience −4 dB from 60 ms before the crack; far does not`, () => {
    const { ac, amb, graph } = ambience();
    clips(ac, 2);
    const duck = vi.spyOn(graph, "duck");
    ac.currentTime = 10;
    amb.thunder(2, 1, 0, 0.5);
    run(ac, amb, 10.24, 10.3);
    expect(duck).toHaveBeenCalledWith("nearThunder", expect.closeTo(10.44, 6), expect.any(Number));
    expect(DUCK_TABLE.nearThunder).toMatchObject({ musicDb: -6, ambienceDb: -4, attack: 0.06 });
    duck.mockClear();
    amb.thunder(20, 1, 0, 0.5);
    run(ac, amb, 20, 21);
    expect(duck.mock.calls.some(([k]) => k === "nearThunder")).toBe(false);
  });

  it("softenSudden steps thunder and bells down 9 dB and leaves the rest", () => {
    const gainOf = (soft: boolean, kind: ClipKind) => {
      const { ac, amb, g } = ambience();
      clips(ac);
      amb.setSoftenSudden(soft);
      const from = ac.nodes.length;
      g.play(kind, 1, 1, 0, 1);
      return ac.nodes.slice(from).find((n) => n.kind === "gain")!.gain.value;
    };
    for (const k of ["thunder", "rumble", "bell", "tolling"] as const) expect(gainOf(true, k) / gainOf(false, k)).toBeCloseTo(dbToGain(SOFTEN_DB), 9);
    expect(gainOf(true, "lap")).toBe(gainOf(false, "lap"));
  });

  it("sounds the stale-data foghorn 3–5 s into the fog, then every 26–32 s, ducking music and ambience −3 dB", () => {
    const horns: number[] = [];
    const { ac, amb, graph } = ambience({ fog: 0, dewsKnown: true, psiLit: true, seaAvailable: true }, { onHorn: (t) => horns.push(t) });
    vi.spyOn(amb as unknown as Internals, "play").mockReturnValue(1);
    const blast = vi.spyOn(AudioBeds.prototype, "triggerFoghorn");
    const duck = vi.spyOn(graph, "duck");
    run(ac, amb, 0.12, 10);
    expect(horns).toHaveLength(0);
    amb.set({ fog: HORN_FOG });
    run(ac, amb, 10, 100);
    expect(horns.length).toBeGreaterThanOrEqual(3);
    expect(horns[0]! - 10).toBeGreaterThanOrEqual(3);
    expect(horns[0]! - 10).toBeLessThanOrEqual(5 + 0.18 + 0.25);
    for (let i = 1; i < horns.length; i++) {
      expect(horns[i]! - horns[i - 1]!).toBeGreaterThanOrEqual(26 - 0.3);
      expect(horns[i]! - horns[i - 1]!).toBeLessThanOrEqual(32 + 0.5);
    }
    expect(blast.mock.calls.map((c) => c[0])).toEqual(horns);
    expect(duck.mock.calls.filter(([k]) => k === "foghorn").map((c) => c[1])).toEqual(horns);
    expect(DUCK_TABLE.foghorn).toMatchObject({ musicDb: -3, ambienceDb: -3 });
    amb.set({ fog: HORN_FOG - 0.01 });
    run(ac, amb, 100, 160);
    expect(horns.every((t) => t < 101)).toBe(true);
  });

});

describe("harbour sound: the dead couplings, wired (1C)", () => {
  it("drips follow the RENDERED rain (rain × precipGate) through a leaky integrator: rise τ 8 s, decay τ 45 s", () => {
    const { ac, amb, g } = ambience({ rain: 1, precipGate: 0, wet: 1 });
    const want = vi.spyOn(ClipBank.prototype, "want");
    vi.spyOn(g, "play").mockReturnValue(1);
    run(ac, amb, 0.12, 10);
    expect(g.wetness).toBe(0);
    expect(want).not.toHaveBeenCalledWith("drip");
    ac.currentTime = 10; amb.step();
    amb.set({ precipGate: 1 });
    ac.currentTime = 18; amb.step();
    expect(g.wetness).toBeCloseTo(1 - Math.exp(-1), 6);
    expect(want).toHaveBeenCalledWith("drip");
    const peak = g.wetness;
    amb.set({ rain: 0 });
    ac.currentTime = 63; amb.step();
    expect(g.wetness).toBeCloseTo(peak * Math.exp(-1), 6);
  });

  it("hushes the ambience with the RENDERED snow (snow × precipGate), not the snow lying on the land", () => {
    const { ac, amb, graph } = ambience({ snowCover: 1, snow: 0.8, precipGate: 0 });
    const snow = vi.spyOn(graph, "setSnow");
    run(ac, amb, 0.12, 0.5);
    expect(snow.mock.calls.every(([v]) => v === 0)).toBe(true);
    amb.set({ precipGate: 0.5 });
    run(ac, amb, 0.6, 0.8);
    expect(snow).toHaveBeenLastCalledWith(0.4, expect.any(Number));
  });

  it("drives the Air's mood and a gentle stale veil (0.6) whenever a truth flag is missing", () => {
    const { ac, amb, graph } = ambience({ night: 0.7, fog: 0.3, rain: 0.5, precipGate: 0.5 });
    const mood = vi.spyOn(graph, "setMood");
    run(ac, amb, 0.12, 0.2);
    expect(mood).toHaveBeenLastCalledWith(expect.objectContaining({ night: 0.7, fog: 0.3, rain: 0.25, stale: 0.6 }), expect.any(Number));
    amb.set({ dewsKnown: true, seaAvailable: true, psiLit: true });
    run(ac, amb, 0.24, 0.3);
    expect(mood).toHaveBeenLastCalledWith(expect.objectContaining({ night: 0.7, fog: 0.3, rain: 0.25, stale: 0 }), expect.any(Number));
    const calls = mood.mock.calls.length;
    run(ac, amb, 0.36, 2);
    expect(mood.mock.calls.length).toBe(calls);
  });
});

describe("harbour sound: grounded wildlife only", () => {
  const RETIRED = ["bird", "creak", "cricket", "crunch", "adze", "saw", "owl", "gun", "drizzle", "rain"];
  function day(inputs: Partial<AmbienceInputs>, seconds: number) {
    const { ac, amb, g } = ambience({ seaAvailable: true, harbour: 0.8, ship: 1, fire: 1, mint: 1, mintAvailable: true, ...inputs });
    vi.spyOn(g, "rnd").mockImplementation(makeRng(5));
    const want = vi.spyOn(ClipBank.prototype, "want");
    const play = vi.spyOn(g, "play").mockReturnValue(1);
    run(ac, amb, 0.12, seconds);
    return { kinds: play.mock.calls.map((c) => c[0]), at: (k: ClipKind) => play.mock.calls.filter((c) => c[0] === k).map((c) => c[1]), want };
  }

  it("never plays or asks for a retired kind, in any season, weather or hour", () => {
    for (const inputs of [
      { spring: 1, hour: 6, clock: 6 }, { summer: 1, hour: 18.5, night: 0.3 }, { autumn: 1, wind: 0.9, land: 1 },
      { winter: 1, snow: 1, precipGate: 1, snowCover: 1 }, { night: 1, hour: 23, summer: 1 }, { rain: 1, precipGate: 1, storm: 1 },
    ] as Array<Partial<AmbienceInputs>>) {
      const { kinds, want } = day(inputs, 90);
      for (const k of kinds) expect(CLIP_KINDS).toContain(k);
      for (const k of RETIRED) {
        expect(kinds).not.toContain(k);
        expect(want).not.toHaveBeenCalledWith(k);
      }
    }
  });

  it("gulls by day over the piers, at most one call a minute; plovers in winter; none by the Cove or at night", () => {
    const summer = day({ summer: 1 }, 300).at("gull");
    expect(summer.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < summer.length; i++) expect(summer[i]! - summer[i - 1]!).toBeGreaterThanOrEqual(60 * 0.7);
    const winter = day({ winter: 1 }, 130);
    expect(winter.at("gull")).toHaveLength(0);
    expect(winter.at("plover").length).toBeGreaterThan(0);
    expect(day({ cove: 0.8 }, 130).at("gull")).toHaveLength(0);
    expect(day({ night: 1, hour: 23 }, 130).at("gull")).toHaveLength(0);
  });

  it("cicadas only at twilight; a nightjar only on a warm night, rarely", () => {
    expect(day({ summer: 1, hour: 15 }, 120).at("cicada")).toHaveLength(0);
    expect(day({ summer: 1, hour: 18.5 }, 120).at("cicada").length).toBeGreaterThan(0);
    expect(day({ summer: 1, hour: 12 }, 300).at("nightjar")).toHaveLength(0);
    const jars = day({ summer: 1, night: 1, hour: 23, clock: 23 }, 400).at("nightjar");
    expect(jars.length).toBeGreaterThan(0);
    expect(jars.length).toBeLessThanOrEqual(3);
  });
});

describe("harbour sound: the Pharos's breath (E33)", () => {
  it("is D3 A3 D4 A4 in pure 3-limit fifths, ≥ 60 % of its energy above 250 Hz, never above its envelope", () => {
    expect(BREATH).toBe(BEAM_BREATH);
    expect(BREATH.map(([f]) => f)).toEqual([146.83, 220.245, 293.66, 440.49].map((f) => expect.closeTo(f, 2)));
    expect(BREATH[1]![0] / BREATH[0]![0]).toBeCloseTo(1.5, 9);
    expect(BREATH[3]![0] / BREATH[2]![0]).toBeCloseTo(1.5, 9);
    expect(BREATH[2]![0] / BREATH[0]![0]).toBeCloseTo(2, 9);
    const energy = (keep: (f: number) => boolean) => BREATH.filter(([f]) => keep(f)).reduce((s, [, a]) => s + a * a, 0);
    expect(energy((f) => f > 250) / energy(() => true)).toBeGreaterThanOrEqual(0.6);
    expect(BREATH.reduce((s, [, a]) => s + a, 0)).toBeLessThanOrEqual(1 + 1e-9);
    expect(BREATH_SEC).toBe(5.9);
    expect(BREATH_PEAK).toBe(0.063);
  });

  it("delegates each breath to the beds, scaled by the settle, and nothing under reduced motion", () => {
    const { amb } = ambience();
    const breathe = vi.spyOn(AudioBeds.prototype, "triggerBeamBreath");
    amb.beamPass(0.05, 0.2, 12, 10);
    expect(breathe).toHaveBeenCalledWith(0.05, 0.2, 12, 10);
    amb.set({ attention: 0 });
    amb.beamPass(0.05, 0, 12, 30);
    expect(breathe.mock.calls[1]![0]).toBeCloseTo(0.05 * 0.7);
    amb.set({ attention: 1, night: 1 });
    amb.beamPass(0.05, 0, 12, 40);
    expect(breathe.mock.calls[2]![0]).toBeCloseTo(0.05 * dbToGain(-8), 8);
    amb.set({ reduced: true });
    amb.beamPass(0.05, 0, 12, 50);
    expect(breathe).toHaveBeenCalledTimes(3);
  });

  it("queues a breath that comes before the beds, and cancelBeam drops it", async () => {
    const breathe = vi.spyOn(AudioBeds.prototype, "triggerBeamBreath");
    const ac = new Ctx();
    const first = new Ambience(ac as unknown as BaseAudioContext, { seed: 7 });
    made.push(first);
    expect((first as unknown as Internals).beds).toBeNull();
    first.beamPass(0.05, 0, 12, 0.5);
    await first.noiseReady;
    expect(breathe).toHaveBeenCalledWith(0.05, 0, 12, 0.5);
    const second = new Ambience(ac as unknown as BaseAudioContext, { seed: 7 });
    made.push(second);
    second.beamPass(0.05, 0, 12, 0.5);
    second.cancelBeam();
    expect((second as unknown as Internals).pendingBeam).toBeNull();
    await second.noiseReady;
    expect(breathe).toHaveBeenCalledOnce();
  });

  it.each(["stale", "missing", "reduced", "held"] as const)("releases queued and active breaths when the beam becomes %s", (invalid) => {
    const { ac, amb } = ambience();
    const cancel = vi.spyOn(AudioBeds.prototype, "cancelBeam");
    const w = beamWorld(12, {}, amb);
    for (const t of [10, 10.25, 10.5]) { ac.currentTime = w.clock.t = t; w.feeder.feed(0); }
    cancel.mockClear();
    if (invalid === "missing") w.services.delete("readings");
    else if (invalid === "stale") (w.services.get("readings") as { psi: { lit: boolean } }).psi.lit = false;
    else if (invalid === "reduced") w.motion.reduced = true;
    else {
      const lh = w.services.get("lighthouse") as { sweepAngle(): number };
      const held = lh.sweepAngle(); lh.sweepAngle = () => held;
    }
    ac.currentTime = w.clock.t = 11; w.feeder.feed(0);
    expect(cancel).toHaveBeenCalled();
  });
});

/** A lighthouse turning at `period`, a camera due south of it, and an ambience that records the breaths. */
function beamWorld(period: number, o: { lit?: boolean; readings?: boolean; held?: boolean } = {}, realAmb?: Ambience) {
  const services = new Map<string, unknown>(), clock = { t: 0 };
  services.set("lighthouse", {
    lanternPosition: { x: 0, y: 80, z: 0 }, period, lit: true,
    sweepAngle: () => (o.held ? 1 : (2 * Math.PI * clock.t) / period + 0.3),
  });
  if (o.readings !== false) services.set("readings", { psi: { lit: o.lit ?? true, reach: 0.8 }, fog: 0 });
  services.set("beam", { reach: () => 0.8 });
  const ctx = { services, rig: { distance: 500, camera: { position: { x: 0, y: 200, z: 500 } } }, uniforms: { uNight: { value: 1 } }, timeOfDay: { hour: 23, clockHour: 23 } };
  const motion = { reduced: false };
  services.set("motion", motion);
  const beamPass = vi.fn();
  const amb = realAmb ?? { ac: { get currentTime() { return clock.t; } }, set: vi.fn(), beamPass, cancelBeam: vi.fn(), cameraGlide: vi.fn() } as unknown as Ambience;
  return { feeder: new Feeder(ctx as unknown as EngineContext, amb), clock, beamPass, ctx, services, motion };
}
/**
 * Feed every 200–300 ms through `revolutions` sweeps; `late`: on time every 250 ms, but for one reading that
 * comes 550 ms late, 450 ms after the last one before the third crossing. Returns the crossings' times.
 */
function feedFor(w: ReturnType<typeof beamWorld>, period: number, revolutions: number, late = false): number[] {
  const R = makeRng(3), crossings: number[] = [];
  for (let k = 1; k <= revolutions; k++) crossings.push((k - 0.3 / (2 * Math.PI)) * period);
  const end = crossings.at(-1)! + 0.3 * period, times: number[] = [];
  if (late) {
    const gap = crossings[2]! - 0.45;
    for (let t = 0.25; t < end; t += 0.25) if (t < gap - 0.249 || t > gap + 0.55) times.push(t);
    times.push(gap, gap + 0.55);
    times.sort((a, b) => a - b);
  } else for (let t = 0.2 + 0.1 * R(); t < end; t += 0.2 + 0.1 * R()) times.push(t);
  for (const t of times) { w.clock.t = t; w.feeder.feed(0); }
  return crossings;
}

describe("harbour sound: the Feeder foresees the beam's crossings (E33)", () => {
  it.each([false, true])("does not voice a held beam when the camera moves toward it (reduced=%s)", (reduced) => {
    const w = beamWorld(4, { held: true });
    w.motion.reduced = reduced;
    for (let t = 0; t <= 1; t += 0.25) {
      const bearing = 1.4 - 0.5 * t;
      Object.assign(w.ctx.rig.camera.position, { x: 500 * Math.sin(bearing), z: 500 * Math.cos(bearing) });
      w.clock.t = t; w.feeder.feed(0);
    }
    expect(w.beamPass).not.toHaveBeenCalled();
  });

  it.each([12, 9, 4, 2.5, 1.2])("foresees each crossing of a %s s sweep once, on the audio clock", (period) => {
    const w = beamWorld(period), crossings = feedFor(w, period, 6);
    const breaths = w.beamPass.mock.calls;
    expect(breaths.map((c) => c[3])).toHaveLength(crossings.length);
    breaths.forEach((c, i) => {
      expect(c[3]).toBeCloseTo(crossings[i]!, 6);
      expect(c[2]).toBeCloseTo(period, 6);
      expect(c[0]).toBeGreaterThan(0);
    });
  });

  it("misses no crossing at the fastest sweep when one reading comes late", () => {
    const w = beamWorld(1.2), crossings = feedFor(w, 1.2, 8, true);
    expect(w.beamPass.mock.calls.map((c) => c[3])).toHaveLength(crossings.length);
  });

  it("is silent when the PSI reading is unavailable or stale, or no readings exist; never breathes while the beam is held", () => {
    for (const o of [{ lit: false }, { readings: false }]) {
      const w = beamWorld(4, o);
      feedFor(w, 4, 3);
      expect(w.beamPass).not.toHaveBeenCalled();
    }
    const held = beamWorld(4, { held: true });
    feedFor(held, 4, 3);
    expect(held.beamPass).not.toHaveBeenCalled();
  });
});

describe("harbour music: Ink & Air sits above the sea's low roar (E34)", () => {
  it("every core cell, in every mood, keeps its lead at or under A5 and above the beds' rumble, on the lattice", () => {
    const midis: number[] = [];
    for (const mood of MOODS) {
      for (const m of CORE_MOVEMENTS) {
        for (const cell of [...m.jo, ...m.ha, ...m.kyu]) {
          for (const n of compileCell(cell, 0, 0, m.bpm, MODE_SCALES[mood], MODE_FINALS[mood][0]!, { movement: m.id, maSec: 2 })) {
            if (n.orn !== "h") expect(n.midi).toBeLessThanOrEqual(LEAD_CEILING_MIDI);
            expect(midiToLatticeHz(n.midi)).toBeGreaterThan(95);
            midis.push(n.midi);
          }
        }
      }
    }
    expect(midis.length).toBeGreaterThan(100);
  });
});

describe("harbour sound: Phase 2A remediation (calibration, lanes, the music's formant)", () => {
  const spec = (ac: Ctx, lane: VoiceLane, priority = 1, startedAt = 0) => {
    const source = ac.createBufferSource(), gainNode = ac.createGain();
    return {
      lane, priority, startedAt, expectedEnd: startedAt + 5, gainNode: gainNode as unknown as GainNode,
      nodes: [source] as unknown as AudioNode[], source: source as unknown as AudioScheduledSourceNode,
    };
  };

  it("retires the legacy 0.63 music trim (+4.0 dB) and lifts the ambience's output +1.3 dB", () => {
    const { amb, g } = ambience();
    expect(MUSIC_TRIM).toBe(1);
    expect(asNode(amb.musicIn()).gain.value).toBe(1);
    expect(20 * Math.log10(1 / 0.63)).toBeCloseTo(4.0, 1);
    expect(AMBIENCE_TRIM_DB).toBe(1.3);
    expect(g.ambGate.gain.value).toBeCloseTo(dbToGain(1.3), 9);
    amb.setModeGates({ ambience: false });
    expect(g.ambGate.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, expect.any(Number));
    amb.setModeGates({ ambience: true });
    expect(g.ambGate.gain.setTargetAtTime).toHaveBeenLastCalledWith(AMBIENCE_TRIM, 0, expect.any(Number));
  });

  it("uses the engine's own lane budgets (one source of truth)", () => {
    const { amb } = ambience();
    expect(HARBOUR_VOICE_LANES).toBe(VOICE_LANES);
    expect(amb.engine.voices.lanes).toEqual(VOICE_LANES);
    expect(AMBIENCE_LANES).toEqual(["world", "ceremonial", "ui"]);
  });

  it("pausing the ambience retracts and releases only its own lanes, never the music's voices", () => {
    const { ac, amb } = ambience();
    const pool = amb.engine.voices;
    const music = pool.admit(spec(ac, "music", 1.5))!, world = pool.admit(spec(ac, "world"))!;
    const cer = pool.admit(spec(ac, "ceremonial", 3))!, ui = pool.admit(spec(ac, "ui", 0))!;
    amb.pause();
    expect(world.released && cer.released && ui.released).toBe(true);
    expect(music.released).toBe(false);
    expect(pool.laneCount("music")).toBe(1);
    expect(asNode(music.gainNode).gain.linearRampToValueAtTime).not.toHaveBeenCalled();
    amb.trim();
    expect(music.released).toBe(false);
  });

  it("forwards the music's formant into the beds (the pine wind sings in the music's key)", () => {
    const { amb, g } = ambience();
    const update = vi.spyOn(g.beds!, "update");
    amb.setMusicFormantHz(1174.66 * 0.75);
    expect(amb.musicFormantHz).toBeCloseTo(880.995, 3);
    expect(update.mock.calls.at(-1)![0].formantHz).toBeCloseTo(880.995, 3);
    amb.setMusicFormantHz(Number.NaN);
    expect(amb.musicFormantHz).toBeNull();
    expect(update.mock.calls.at(-1)![0].formantHz).toBeUndefined();
  });

  it("defaults the new truth inputs safely: not stale, no beam foreseen, no calm PSI", () => {
    expect(DEFAULTS).toMatchObject({ stale: false, nextBeamAt: null, calmPsi: false });
    expect(DEFAULTS.deepAttention).toBe(1);
  });

  it("two-tier idle settle: a falling tier tapers with tau 8.0 s, a rising one blooms back with tau 2.0 s, the breath alone 0.5 s", () => {
    expect([SETTLE_FALL_TAU_SEC, SETTLE_RISE_TAU_SEC, SETTLE_BREATH_TAU_SEC]).toEqual([8.0, 2.0, 0.5]);
    expect(settleTierDb(1, 1)).toBe(0);
    expect(settleTierDb(0, 1)).toBeCloseTo(-1.5, 12);
    expect(settleTierDb(0, 0)).toBeCloseTo(-3, 12);
    const { ac, amb, g } = ambience({ attention: 1, deepAttention: 1 });
    run(ac, amb, 0, 1);
    const target = g.ambIn.gain.setTargetAtTime;
    const lastTau = () => target.mock.calls.at(-1)![2];
    const at = (t: number, i: Partial<AmbienceInputs>) => { amb.set(i); ac.currentTime = t; amb.step(); };
    // attention 1 → 0: the first tier tapers slowly
    at(2, { attention: 0 });
    expect(lastTau()).toBe(8.0);
    // the deep tier follows (attention still 0): still a slow taper
    at(40, { deepAttention: 0 });
    expect(lastTau()).toBe(8.0);
    // any input: both tiers come back at once with a ~2 s bloom
    at(80, { attention: 1, deepAttention: 1 });
    expect(lastTau()).toBe(2.0);
    // the deep tier alone falling, while attention is 1: tapers at 8.0 s, then blooms back at 2.0 s
    at(120, { deepAttention: 0 });
    expect(lastTau()).toBe(8.0);
    at(160, { deepAttention: 1 });
    expect(lastTau()).toBe(2.0);
    // with the tiers still, only the ±1.5 dB breath moves the settle: its normal 0.5 s glide
    const n = target.mock.calls.length;
    run(ac, amb, 200, 260);
    expect(target.mock.calls.length).toBeGreaterThan(n);
    for (const c of target.mock.calls.slice(n)) expect(c[2]).toBe(0.5);
  });

  it("the idle settle reaches the music ONCE: music and ambience each −1.5 dB at 4 min and −3 dB at 20 min", () => {
    const { ac, amb, g, graph } = ambience({ attention: 1, deepAttention: 1 });
    const m = new Music(ac as unknown as BaseAudioContext, amb.musicIn(), 7, { manual: true, layerC: false });
    const setAttention = vi.spyOn(graph, "setAttention");
    const phase = (amb as unknown as { breathPhase: number }).breathPhase;
    const breathOnly = (t: number) => dbToGain(settleDb(1, t, phase, 1));
    const ambTier = (t: number) => 20 * Math.log10(g.ambIn.gain.setTargetAtTime.mock.calls.at(-1)![0] / breathOnly(t));
    const musicTier = (t: number) => 20 * Math.log10(setAttention.mock.calls.at(-1)![0] / breathOnly(t));
    const idleUntil = (from: number, to: number) => {
      for (let t = from; t < to; t += 1) {
        const i = { attention: attentionFor(t), deepAttention: deepAttentionFor(t) };
        amb.set(i);
        m.set(i);
        ac.currentTime = t;
        amb.step();
      }
    };
    idleUntil(0, 300);                       // attention reached 0 at 4 min (+ a minute of τ 8 s taper)
    expect(ambTier(299)).toBeCloseTo(-1.5, 0);
    expect(Math.abs(ambTier(299) + 1.5)).toBeLessThan(0.15);
    expect(Math.abs(musicTier(299) + 1.5)).toBeLessThan(0.15);
    idleUntil(300, 1300);                    // and the deep tier at 20 min
    expect(Math.abs(ambTier(1299) + 3)).toBeLessThan(0.15);
    expect(Math.abs(musicTier(1299) + 3)).toBeLessThan(0.15);
    // the music's own output never applies a second idle cut: it holds its master trim throughout
    const out = asNode(m.musicOut).gain;
    expect(out.value).toBe(DEFAULT_MASTER_GAIN);
    expect(out.setTargetAtTime).not.toHaveBeenCalled();
    expect(out.linearRampToValueAtTime).not.toHaveBeenCalled();
    void m.dispose(false);
  });

  it("a fade, a steal or a release stops EVERY source of a multi-source voice through its stop()", () => {
    const ac = new Ctx();
    const pool = new VoicePool(() => ac.currentTime);
    const stops: Array<[number, number | undefined]> = [];
    const multi = (id: number, lane: VoiceLane = "music", priority = 1, startedAt = 0) => ({ ...spec(ac, lane, priority, startedAt), stop: (at?: number) => { stops.push([id, at]); } });
    ac.currentTime = 1;
    const a = pool.admit(multi(1))!;
    a.retract(0.5);
    expect(stops).toEqual([[1, 1.5]]);
    // a steal (music lane full): the oldest, quietest voice's sources stop when its 30 ms fade ends
    stops.length = 0;
    for (let i = 0; i < VOICE_LANES.music; i++) pool.admit(multi(10 + i, "music", 1, 2 + i));
    expect(stops).toEqual([]);
    pool.admit(multi(99, "music", 1.5, 20));
    expect(stops).toHaveLength(1);
    expect(stops[0]![0]).toBe(10);
    expect(stops[0]![1]).toBeCloseTo(1 + 0.03, 9);
    // releaseLanes / dispose stop at once
    stops.length = 0;
    pool.admit(multi(200, "ceremonial", 3));
    expect(pool.releaseLanes(["ceremonial"])).toBe(1);
    expect(stops).toEqual([[200, undefined]]);
    stops.length = 0;
    const n = pool.size;
    expect(pool.releaseLanes()).toBeGreaterThanOrEqual(n);
    // every voice, active or still fading (1 and the stolen 10 included), has all its sources stopped now
    const expectedIds = [1, ...Array.from({ length: VOICE_LANES.music }, (_, i) => 10 + i), 99];
    expect(stops.map(([id]) => id).sort((x, y) => x - y)).toEqual(expectedIds);
    for (const [, at] of stops) expect(at).toBeUndefined();
    stops.length = 0;
    pool.admit(multi(300));
    pool.dispose();
    expect(stops).toEqual([[300, undefined]]);
  });

  it("lets the world borrow idle music seats with the music off, and the music takes them back, never past VOICE_CAP", () => {
    const ac = new Ctx();
    const pool = new VoicePool(() => ac.currentTime);
    const maxWorld = VOICE_LANES.world + Math.min(8, VOICE_LANES.music);
    for (let i = 0; i < maxWorld; i++) expect(pool.admit(spec(ac, "world", 2, i)), `world ${i}`).not.toBeNull();
    expect(pool.laneCount("world")).toBe(maxWorld);
    // the next world voice steals within the world (no more borrowing past the 8-seat cap), never grows the lane
    expect(pool.admit(spec(ac, "world", 2, maxWorld))).not.toBeNull();
    expect(pool.laneCount("world")).toBe(maxWorld);
    // ceremonial and ui keep their own shares
    for (let i = 0; i < VOICE_LANES.ceremonial; i++) expect(pool.admit(spec(ac, "ceremonial", 3, 30 + i))).not.toBeNull();
    for (let i = 0; i < VOICE_LANES.ui; i++) expect(pool.admit(spec(ac, "ui", 0, 40 + i))).not.toBeNull();
    expect(pool.size).toBe(maxWorld + VOICE_LANES.ceremonial + VOICE_LANES.ui);
    // the music comes in: every seat it asks for is reclaimed from the borrowed world voices
    for (let i = 0; i < VOICE_LANES.music; i++) {
      expect(pool.admit(spec(ac, "music", 1, 50 + i)), `music ${i}`).not.toBeNull();
      expect(pool.size).toBeLessThanOrEqual(VOICE_CAP);
    }
    expect(pool.laneCount("music")).toBe(VOICE_LANES.music);
    expect(pool.laneCount("world")).toBe(VOICE_LANES.world);
    expect(pool.laneCount("ceremonial")).toBe(VOICE_LANES.ceremonial);
    expect(pool.size).toBe(VOICE_CAP);
    // with the music back, the world can no longer borrow
    expect(pool.admit(spec(ac, "world", 2, 60))).not.toBeNull();
    expect(pool.laneCount("world")).toBe(VOICE_LANES.world);
    expect(pool.releaseLanes(["music"])).toBe(VOICE_LANES.music);
    expect(pool.laneCount("music")).toBe(0);
    expect(pool.retractLanes(["world", "ui"], 0.1)).toBe(VOICE_LANES.world + VOICE_LANES.ui);
    expect(pool.size).toBe(VOICE_LANES.ceremonial);
  });
});

describe("harbour sound: Phase 3 geography, rituals and tactile foley", () => {
  /** Every node downstream of `n` (its connections, transitively). */
  const reaches = (n: Node, target: unknown, seen = new Set<unknown>()): boolean => {
    if (n === target) return true;
    if (seen.has(n)) return false;
    seen.add(n);
    return n.to.some((x) => x instanceof Node && reaches(x, target, seen)) || n.to.includes(target);
  };
  const oscs = (ac: Ctx, from: number) => ac.nodes.slice(from).filter((n) => n.kind === "oscillator");

  it("Zoom → Air: the ambience's send holds 0.12 to zoom 0.25 and rises to 0.34 at the Atlas; the music's never moves", () => {
    expect(ambienceAirSendFor(0)).toBe(AIR_SENDS.ambience);
    expect(ambienceAirSendFor(0.25)).toBe(AIR_SENDS.ambience);
    expect(ambienceAirSendFor(1)).toBeCloseTo(AMBIENCE_AIR_FAR, 9);
    expect(ambienceAirSendFor(0.625)).toBeCloseTo((AIR_SENDS.ambience + AMBIENCE_AIR_FAR) / 2, 9);
    const near = ambience({ zoom: 0.2 });
    const send = vi.spyOn(near.graph, "setAmbienceAirSend");
    run(near.ac, near.amb, 0.12, 3);
    expect(send).not.toHaveBeenCalled();
    near.amb.set({ zoom: 1 });
    run(near.ac, near.amb, 3, 4);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toBeCloseTo(0.34, 9);
    const music = near.graph.nodes.musicAirSend.gain as unknown as Param;
    const amb = near.graph.nodes.ambienceAirSend.gain as unknown as Param;
    expect(amb.setTargetAtTime).toHaveBeenCalledWith(expect.closeTo(0.34, 9), expect.any(Number), 0.6);
    expect(music.setTargetAtTime).not.toHaveBeenCalled();
    near.graph.setAmbienceAirSend(9);
    expect(amb.setTargetAtTime).toHaveBeenLastCalledWith(0.5, expect.any(Number), 0.6);
  });

  it("thins the near-field laps toward the Atlas and hushes cicadas and halyards by Wreck Cove", () => {
    const lapLevels = (zoom: number) => {
      const { ac, amb, g } = ambience({ zoom, harbour: 0.5 });
      vi.spyOn(g, "rnd").mockReturnValue(0.5);
      const play = vi.spyOn(g, "play").mockReturnValue(1);
      run(ac, amb, 0.12, 1);
      return play.mock.calls.filter((c) => c[0] === "lap").map((c) => c[2]);
    };
    const [heart] = lapLevels(0.25), [atlas] = lapLevels(0.79);
    expect(atlas! / heart!).toBeLessThan(1);
    expect(atlas! / heart!).toBeGreaterThan(0.65);
    expect(coveHush(0)).toBe(1);
    expect(coveHush(0.2)).toBe(1);
    expect(coveHush(0.7)).toBeCloseTo(0.3, 9);
    const taps = (cove: number) => {
      const { ac, amb, g } = ambience({ cove, harbour: 1 });
      vi.spyOn(g, "rnd").mockReturnValue(0.5);
      const play = vi.spyOn(g, "play").mockReturnValue(1);
      run(ac, amb, 0.12, 3);
      return play.mock.calls.find((c) => c[0] === "halyard")![2];
    };
    expect(taps(0.9) / taps(0)).toBeCloseTo(0.3, 6);
  });

  it("the One Third rings dry into the cue bus, in the ceremonial lane", () => {
    const { ac, amb } = ambience();
    const admit = vi.spyOn(amb.engine.voices, "admit");
    const from = ac.nodes.length;
    amb.oneThird(1);
    run(ac, amb, 0.12, 1.5);
    const o = oscs(ac, from);
    const expectedBloom = ONE_THIRD_BLOOM_HZ.flatMap((f, i) => [f, expect.closeTo(f + 0.6 + 0.05 * i, 9), expect.closeTo(2 * f, 9)]);
    expect(o.map((x) => x.frequency.value)).toEqual(expectedBloom);
    expect(o.every((x) => reaches(x, amb.cueIn()))).toBe(true);
    expect(admit).toHaveBeenCalledWith(expect.objectContaining({ lane: "ceremonial", priority: 3 }));
  });

  it("the bonshō ducks music −4 dB and ambience −3 dB, only once a voice sounds: the music's when hooked, else the Cove's tolling", () => {
    const { ac, amb, g, graph } = ambience();
    const duck = vi.spyOn(graph, "duck"), cove = vi.spyOn(amb, "coveBell");
    const bonshoDucks = () => duck.mock.calls.filter(([k]) => k === "bonsho").map((c) => c[1]);
    const play = vi.spyOn(g, "play").mockReturnValue(0);
    ac.currentTime = 5;
    amb.bonsho(0.8, -0.3);
    expect(cove).toHaveBeenCalledWith(0.8, -0.3, expect.any(Function));
    expect(bonshoDucks()).toEqual([]);                                     // nothing queued has sounded yet
    run(ac, amb, 5, 6);
    expect(play.mock.calls.some(([k]) => k === "tolling")).toBe(true);
    expect(bonshoDucks()).toEqual([]);                                     // the tolling failed: no duck over silence
    play.mockReturnValue(4);
    amb.bonsho(0.8, -0.3);
    run(ac, amb, 6, 7);
    const tolled = play.mock.calls.filter(([k]) => k === "tolling").at(-1)![1];
    expect(tolled).toBeGreaterThanOrEqual(6.2);
    expect(bonshoDucks()).toEqual([tolled]);                               // ducked at the tolling's real start
    expect(DUCK_TABLE.bonsho).toMatchObject({ musicDb: -4, ambienceDb: -3 });
    duck.mockClear();
    const hook = vi.fn().mockReturnValue(null);
    amb.onBonsho = hook;
    cove.mockClear();
    ac.currentTime = 10;
    amb.bonsho(1, 0);
    expect(hook).toHaveBeenCalledWith(1, 0, expect.closeTo(10.2, 9));
    expect(cove).not.toHaveBeenCalled();
    expect(bonshoDucks()).toEqual([]);                                     // the music's voice was refused
    hook.mockReturnValue({});
    amb.bonsho(1, 0);
    expect(bonshoDucks()).toEqual([expect.closeTo(10.2, 9)]);
  });

  it("the anniversary waits its 9 s of ma, then a soft high rin and its flageolet: never the bonshō's toll", () => {
    const { ac, amb, g } = ambience({ dewsKnown: true, psiLit: true, seaAvailable: true });   // no foghorn reed
    const play = vi.spyOn(g, "play");
    const from = ac.nodes.length;
    ac.currentTime = 1;
    amb.anniversary(1, 0.2);
    run(ac, amb, 1, 1 + ANNIVERSARY_MA_SEC - 0.3);
    expect(oscs(ac, from)).toHaveLength(0);
    run(ac, amb, 1 + ANNIVERSARY_MA_SEC - 0.3, 1 + ANNIVERSARY_MA_SEC + 1);
    const hz = oscs(ac, from).map((x) => x.frequency.value);
    expect(hz.length).toBe(8);   // three rin partials and the flageolet, each a beating pair
    expect(Math.min(...hz)).toBeCloseTo(440.49 - 0.35, 6);
    expect(hz.some((f) => Math.abs(f - 2 * 440.49) < 1)).toBe(true);
    expect(oscs(ac, from).every((x) => reaches(x, amb.cueIn()))).toBe(true);
    expect(play.mock.calls.some(([k]) => k === "tolling")).toBe(false);
    // the ambience waits the ma itself: the music, if loaded WHEN it is due, voices it at that time
    const t0 = 1 + ANNIVERSARY_MA_SEC + 1;
    const hook = vi.fn().mockReturnValue({});
    amb.onAnniversary = hook;
    ac.currentTime = t0;
    amb.anniversary(0.5, 0.1, 2);
    run(ac, amb, t0, t0 + 1.5);
    expect(hook).not.toHaveBeenCalled();
    run(ac, amb, t0 + 1.5, t0 + 3);
    expect(hook).toHaveBeenCalledOnce();
    expect(hook.mock.calls[0]!.slice(0, 2)).toEqual([0.5, 0.1]);
    expect(hook.mock.calls[0]![2]).toBeGreaterThanOrEqual(t0 + 2);
    expect(hook.mock.calls[0]![2]).toBeLessThanOrEqual(t0 + 2.5);
    // the music released during the ma: the ambience's own two-voice chime answers instead
    const t1 = t0 + 200, mark = ac.nodes.length;
    ac.currentTime = t1;
    amb.anniversary(0.5, 0.1, 2);
    amb.onAnniversary = null;
    run(ac, amb, t1, t1 + 3);
    expect(hook).toHaveBeenCalledOnce();
    expect(oscs(ac, mark)).toHaveLength(8);
    // a pause during the ma cancels it (never fired late on resume)
    const t2 = t1 + 200, mark2 = ac.nodes.length;
    ac.currentTime = t2;
    amb.anniversary(0.5, 0.1, 2);
    amb.pause(); amb.resume();
    run(ac, amb, t2, t2 + 3);
    expect(oscs(ac, mark2)).toHaveLength(0);
  });

  it("lamps chime on D, G or A (the music's rin when hooked); civic ripples rise for a mint and fall for a burn", () => {
    expect(dgaHz(300)).toBeCloseTo(293.66, 6);
    expect(dgaHz(400)).toBeCloseTo(391.547, 2);
    expect(dgaHz(430)).toBeCloseTo(440.49, 6);
    expect(dgaHz(900)).toBeCloseTo(880.98, 6);
    const { ac, amb } = ambience();
    let from = ac.nodes.length;
    amb.lampChime(430, 0, 0.5, 1);
    expect(oscs(ac, from).map((x) => x.frequency.value)).toEqual([expect.closeTo(440.14, 6), expect.closeTo(440.84, 6)]);
    const lamp = vi.fn();
    amb.onLampNote = lamp;
    amb.lampChime(430, 0, 0.5, 2);
    expect(lamp).toHaveBeenCalledWith(430, 0, 0.5, 2);
    from = ac.nodes.length;
    amb.civicRipple("mint", 0.2, 1);
    run(ac, amb, 2, 2.5);
    const mint = oscs(ac, from);
    expect(mint.map((x) => Math.round(x.frequency.value))).toEqual([293, 294, 440, 441]);
    expect(mint[2]!.start.mock.calls[0]![0]).toBeGreaterThan(mint[0]!.start.mock.calls[0]![0]);
    const civic = vi.fn();
    amb.onCivicRipple = civic;
    run(ac, amb, 2.5, 6);
    amb.civicRipple("burn", -0.2, 0.5);
    run(ac, amb, 6, 6.5);
    expect(civic).toHaveBeenCalledWith("burn", -0.2, 0.5, expect.any(Number));
  });

  it("the tactile foley rides the dry ui bus (lazily built); the camera's breath is silent under reduced motion", () => {
    const { ac, amb, graph } = ambience();
    let from = ac.nodes.length;
    amb.hover();
    const hover = ac.nodes.slice(from);
    expect(hover.some((n) => n.kind === "oscillator")).toBe(false);
    expect(hover.find((n) => n.kind === "source")).toBeDefined();
    expect(reaches(hover.find((n) => n.kind === "source")!, graph.input.ui)).toBe(true);
    from = ac.nodes.length;
    amb.selectShip({ sizeClass: "flagship", activeDepeg: true, pegCurrent: true });
    amb.panelCue("open", 5);
    expect(oscs(ac, from).every((x) => reaches(x, graph.input.ui))).toBe(true);
    for (const kind of ["open", "close", "page"] as const) {
      from = ac.nodes.length;
      ac.currentTime += 5;
      amb.panelCue(kind);
      const cue = ac.nodes.slice(from), voiced = cue.filter((n) => n.kind === "source" || n.kind === "oscillator");
      expect(voiced.length).toBeGreaterThan(0);
      expect(voiced.every((x) => reaches(x, graph.input.ui))).toBe(true);
      expect(cue.some((n) => n.kind === "panner")).toBe(false);
    }
    amb.set({ reduced: true });
    from = ac.nodes.length;
    amb.cameraGlide(1);
    expect(ac.nodes.length).toBe(from);
    amb.set({ reduced: false });
    amb.cameraGlide(1);
    expect(ac.nodes.length).toBeGreaterThan(from);
  });

  it("missing readings veil the ambience (unavailable ≠ calm) and, like fog ≥ 0.35, sound the foghorn after 3–5 s", () => {
    expect(HORN_FOG).toBe(0.35);
    const core = { dewsKnown: true, psiLit: true, seaAvailable: true };
    const firstHorn = (inputs: Partial<AmbienceInputs>) => {
      const horns: number[] = [];
      const w = ambience(inputs, { onHorn: (t) => horns.push(t) });
      vi.spyOn(w.amb as unknown as Internals, "play").mockReturnValue(1);
      run(w.ac, w.amb, 0.12, 3);
      expect(horns).toHaveLength(0);                                         // a brief cold-boot load never blasts
      run(w.ac, w.amb, 3, 12);
      return { horns };
    };
    for (const inputs of [{ ...core, fog: 0.35 }, { ...core, fog: 0.4 }, { ...core, dewsKnown: false, fog: 0 },
      { ...core, psiLit: false, fog: 0 }, { ...core, seaAvailable: false, fog: 0 }]) {
      const { horns } = firstHorn(inputs);
      expect(horns).toHaveLength(1);
      expect(horns[0]!).toBeGreaterThanOrEqual(3);
      expect(horns[0]!).toBeLessThanOrEqual(5 + 0.18 + 0.25);
    }
    expect(firstHorn({ ...core, fog: 0.34 }).horns).toHaveLength(0);
    const veiled = ambience({ dewsKnown: false, psiLit: false, seaAvailable: false, fog: 0 });
    const mood = vi.spyOn(veiled.graph, "setMood");
    run(veiled.ac, veiled.amb, 0.12, 1);
    expect(mood.mock.calls[0]![0]).toMatchObject({ stale: 0.6 });
    const calm = ambience({ ...core, fog: 0 });
    const calmMood = vi.spyOn(calm.graph, "setMood");
    run(calm.ac, calm.amb, 0.12, 1);
    expect(calmMood.mock.calls[0]![0]).toMatchObject({ stale: 0 });
  });
});

describe("harbour sound: genius loci, far Air and By ear auditions (P1-C)", () => {
  it("maps where the listener stands to a room: the cove's kodama, the Reserve's warmth, the gorge, the arch, open sea", () => {
    const base = { zoom: 0, shore: 0.7, harbour: 0.5, land: 0.3 };
    expect(geniusLoci(base)).toEqual({ place: 0, enclosure: 0.5 });
    const cove = geniusLoci({ ...base, cove: 1 });
    expect(cove.place).toBeGreaterThan(0.8);
    expect(cove.enclosure).toBeLessThan(0.5);
    expect(geniusLoci({ ...base, reserve: 1 }).place).toBeLessThan(-0.6);
    expect(geniusLoci({ ...base, waterfall: 1 }).enclosure).toBeGreaterThan(0.9);
    expect(geniusLoci({ ...base, arch: 1 }).enclosure).toBeGreaterThan(0.9);
    expect(geniusLoci({ zoom: 0, shore: 0, harbour: 0, land: 0 }).enclosure).toBeCloseTo(0.2, 9);
    // the Atlas returns to the neutral room
    expect(geniusLoci({ ...base, zoom: 1, cove: 1, waterfall: 1 })).toEqual({ place: 0, enclosure: 0.5 });
  });

  it("steers the Air's room with the mood (a slower glide under reduced motion)", () => {
    const { ac, amb, graph } = ambience({ cove: 1, zoom: 0, shore: 0.5 });
    const mood = vi.spyOn(graph, "setMood");
    run(ac, amb, 0.12, 0.2);
    expect(mood).toHaveBeenLastCalledWith(expect.objectContaining({ place: expect.closeTo(0.9, 6), still: false }), expect.any(Number));
    amb.set({ reduced: true });
    run(ac, amb, 0.24, 0.3);
    expect(mood).toHaveBeenLastCalledWith(expect.objectContaining({ still: true }), expect.any(Number));
  });

  it("sends a far ambience one-shot into Harbour Air by its place() send, never a near one, behind the ambience gate", () => {
    expect(farAirSend(0.5, FAR_AIR_FROM)).toBe(0);
    expect(farAirSend(0.6, 1)).toBeGreaterThan(0.2);
    const ac = new AirCtx();
    const { amb, g } = ambience({}, {}, ac);
    clips(ac);
    const internals = g as unknown as { ambAirIn: Node; ambAirGate: Node };
    expect(internals.ambAirIn).toBeTruthy();
    const sends = () => ac.nodes.filter((n) => n.to.includes(internals.ambAirIn));
    g.play("gull", 0.1, 1, 0, 1, 0.2);
    expect(sends()).toHaveLength(0);
    g.play("gull", 0.1, 1, 0, 1, 0.9);
    expect(sends()).toHaveLength(1);
    expect(sends()[0]!.gain.value).toBeCloseTo(farAirSend(0.2 + 0.4 * 0.9, 0.9), 9);
    amb.setModeGates({ ambience: false });
    expect(internals.ambAirGate.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, expect.any(Number), 0.08);
  });

  it("auditions every By ear cue dry on the ui bus, one at a time, never spending a live cue's cooldown", () => {
    const { ac, amb, g, graph } = ambience({});
    clips(ac);
    run(ac, amb, 0.12, 0.3);
    const play = vi.spyOn(g, "play");
    expect(amb.audition("not-a-cue")).toBe(false);
    expect(amb.audition("surf")).toBe(true);
    expect(amb.audition("shoals")).toBe(true);
    run(ac, amb, 0.36, 0.6);
    // the governor's own "audition" kind: the second, within AUDITION_SEC, never overlaps the first
    expect(play.mock.calls.filter(([k]) => k === "shore" || k === "reef").map(([k]) => k)).toEqual(["shore"]);
    const before = ac.nodes.length;
    run(ac, amb, 2.9, 3.0);
    expect(amb.audition("cove-death")).toBe(true);
    run(ac, amb, 3.12, 3.3);
    expect(play.mock.calls.at(-1)![0]).toBe("tolling");
    // dry on the ui bus: the clip's panner feeds the ui input (no cue gate, no Air)
    const made = ac.nodes.slice(before);
    expect(made.some((n) => n.to.includes(graph.input.ui))).toBe(true);
    // a live cove bell (its own governor kind) still sounds right after
    amb.coveBell(0.8, 0);
    run(ac, amb, 3.42, 3.8);
    expect(play.mock.calls.filter(([k]) => k === "tolling")).toHaveLength(2);
    // every data cue id has an audition (and nothing else)
    expect(Object.keys(AUDITION_CLIP).sort()).toEqual(Object.keys(DATA_CUE_CLAUSES).sort());
  });

  it("caps foghorn auditions to 2 s, stops them on pause, and isolates Pharos previews from live beam crossings", () => {
    const { ac, amb } = ambience({});
    clips(ac);
    run(ac, amb, 0.12, 0.3);
    const beds = (amb as unknown as { beds: { triggerFoghorn: (...a: unknown[]) => unknown; triggerBeamBreath: (...a: unknown[]) => unknown; state: { breathEnd: number } } }).beds;
    const hornSpy = vi.spyOn(beds, "triggerFoghorn");
    const beamSpy = vi.spyOn(beds, "triggerBeamBreath");
    expect(amb.audition("foghorn")).toBe(true);
    run(ac, amb, 0.36, 0.5);
    expect(hornSpy).toHaveBeenCalledWith(expect.any(Number), 0, 0.5, expect.anything(), AUDITION_SEC);
    // pausing mid-audition cancels the audition source cleanly
    amb.pause();
    amb.resume();
    // Pharos preview neither touches breathEnd nor gets suppressed by a live beam breath
    run(ac, amb, 3.0, 3.2);
    amb.beamPass(0.08, 0.3, 12, 3.25);
    expect(beds.state.breathEnd).toBeGreaterThan(3.5);
    const liveEnd = beds.state.breathEnd;
    expect(amb.audition("pharos-breath")).toBe(true);
    run(ac, amb, 3.25, 3.5);
    expect(beamSpy).toHaveBeenLastCalledWith(expect.any(Number), 0, expect.any(Number), expect.any(Number), expect.anything(), true);
    expect(beds.state.breathEnd).toBe(liveEnd);
    // cancelBeam() cancels the live breath (drops breathEnd to ~now), without stopping preview voices
    amb.cancelBeam();
    expect(beds.state.breathEnd).toBeLessThan(liveEnd);
  });
});

describe("harbour sound: playback safety and honest cues", () => {
  interface Inner extends Internals {
    horn(at: number, pan: number): void; queued: { kind: string }[]; pendingThunder: unknown[]; auditionGate: Node | null;
  }
  const inner = (amb: Ambience) => amb as unknown as Inner;
  const voice = (ac: Ctx) => (ac.createBuffer(1, 4800, 48000) as unknown as AudioBuffer);

  it.each([48000, 96000, 192000])("no source ever holds a buffer the 12 MiB ledger has forgotten (%i Hz, nature beds evicted while they play)", (sr) => {
    vi.mocked(ClipBank.prototype.work).mockRestore();
    vi.mocked(ClipBank.prototype.ready).mockRestore();
    const ac = new AirCtx();
    ac.sampleRate = sr;
    const manifest = JSON.parse(readFileSync("public/harbour/audio/manifest.json", "utf8")) as HybridManifest;
    const nature = manifest.entries.filter((e) => e.kind === "nature"), predecoded = new Map<string, AudioBuffer>();
    for (const e of nature) predecoded.set(e.id, ac.createBuffer(e.channels, Math.round(e.durationSec * e.sampleRate), e.sampleRate) as unknown as AudioBuffer);
    const { amb } = ambience({ garden: 1, waterfall: 0.8, hour: 6, night: 0 }, { hybrid: { manifest, predecoded } }, ac);
    const wild = new Set([...predecoded.values()] as unknown[]);
    const reading = () => new Set(ac.ofKind("source").map((s) => s.buffer).filter((b) => b && wild.has(b)));
    expect(reading().size).toBeGreaterThan(0);
    const filler = Math.max(0, PCM_BUDGET_BYTES - amb.engine.bytes - 16_384);
    expect(amb.engine.reserveExternal("tight", filler)).toBe(true);
    for (const kind of ["thunder", "rumble", "drip", "conch", "tolling"] as const) amb.prepare(kind);
    // every nature buffer still attached to a source is one the store still counts
    const counted = new Set(nature.map((e) => amb.hybrid!.get(e.id)).filter(Boolean) as unknown[]);
    for (const b of reading()) expect(counted.has(b)).toBe(true);
    expect(reading().size).toBeLessThan(wild.size);
    // and the distinct PCM reachable from the graph fits what the ledger says, under the ceiling
    const held = new Set<FakeBuffer>();
    for (const n of ac.nodes) if (n.buffer) held.add(n.buffer as FakeBuffer);
    const bank = (amb as unknown as { bank: ClipBank }).bank;
    const bytes = [...held].reduce((sum, b) => sum + b.length * b.numberOfChannels * 4, 0);
    expect(bytes).toBeLessThanOrEqual(amb.engine.bytes - filler);
    expect(bank.bytes + bytes).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
    expect(amb.engine.bytes).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
  });

  it("opens at the stored volume and mode from its very first sample", () => {
    const { graph, g } = ambience({}, { volumeStep: 0, modeGates: { ambience: false, music: true, cue: false } });
    expect(asNode(graph.nodes.userVolume).gain.value).toBe(0);
    expect([g.ambGate, g.cueGate, g.musicGate].map((n) => n.gain.value)).toEqual([0, 0, 1]);
  });

  it("a muted cue bus ducks nothing; an open one still does", () => {
    for (const cue of [false, true]) {
      const { ac, amb, graph } = ambience({ seaAvailable: true });
      vi.spyOn(inner(amb), "play").mockReturnValue(1);
      amb.setModeGates({ ambience: false, music: true, cue });
      run(ac, amb, 0.12, 0.3);
      const duck = vi.spyOn(graph, "duck");
      amb.thunder(1, 1, 0, 0.2);
      inner(amb).horn(1, 0);
      amb.onBonsho = () => true;
      amb.bonsho(0.8, 0);
      expect(duck.mock.calls.map(([k]) => k).sort()).toEqual(cue ? ["bonsho", "foghorn", "nearThunder"] : []);
    }
  });

  it("thunder that is not a number is no thunder: it never fills the queue that a real strike needs", () => {
    const { ac, amb } = ambience();
    run(ac, amb, 0.12, 0.3);
    const play = vi.spyOn(inner(amb), "play").mockReturnValue(1);
    for (let i = 0; i < 6; i++) { amb.thunder(NaN); amb.thunder(5, 1, 0, NaN); amb.thunder(Infinity); }
    expect(inner(amb).pendingThunder).toHaveLength(0);
    amb.thunder(1, 1, NaN, 0.3);
    expect(play).toHaveBeenCalledTimes(1);
    for (const v of play.mock.calls[0]!.slice(1)) if (v !== undefined) expect(Number.isFinite(v)).toBe(true);
  });

  it("a one-shot the browser refuses to start gives its voice back", () => {
    const { ac, amb, g } = ambience();
    clips(ac);
    for (const at of [NaN, Infinity]) expect(g.play("bell", at, 0.5)).toBe(0);
    expect(amb.engine.voices.size).toBe(0);
    const make = ac.createBufferSource;
    ac.createBufferSource = () => { const n = make(); n.start = vi.fn(() => { throw new TypeError("no"); }); return n; };
    expect(g.play("bell", 1, 0.5)).toBe(0);
    expect(amb.engine.voices.size).toBe(0);
    ac.createBufferSource = make;
    expect(g.play("bell", 1, 0.5)).toBeGreaterThan(0);
    expect(voice(ac)).toBeTruthy();
  });

  it("asks again before a queued cue sounds: fog silences the conch, reduced motion the staged bells, lost data the ripple", () => {
    const { ac, amb, g } = ambience({ mintAvailable: true });
    clips(ac);
    run(ac, amb, 0.12, 0.3);
    const play = vi.spyOn(g, "play"), ripple = vi.fn();
    amb.onCivicRipple = ripple;
    amb.conch(0.8, 0); amb.launchBell(0); amb.civicRipple("mint", 0, 0.8);
    amb.set({ fog: 0.9, reduced: true, mintAvailable: false });
    run(ac, amb, 0.42, 4);
    expect(play.mock.calls.filter(([k]) => k === "conch" || k === "bell")).toEqual([]);
    expect(ripple).not.toHaveBeenCalled();
    amb.set({ fog: 0, reduced: false, mintAvailable: true });
    amb.conch(0.8, 0); amb.launchBell(0); amb.civicRipple("mint", 0, 0.8);
    run(ac, amb, 4.1, 8);
    expect(play.mock.calls.filter(([k]) => k === "conch" || k === "bell").map(([k]) => k)).toEqual(["conch", "bell", "bell"]);
    expect(ripple).toHaveBeenCalledTimes(1);
  });

  it("a finished audition is taken down by the scheduler, and volume 0 forgets one still waiting", () => {
    const { ac, amb } = ambience();
    clips(ac);
    run(ac, amb, 0.12, 0.3);
    amb.audition("surf");
    run(ac, amb, 0.36, 0.9);
    const gate = inner(amb).auditionGate!;
    expect(gate).not.toBeNull();
    run(ac, amb, 1, 3);
    expect(inner(amb).auditionGate).toBeNull();
    expect(gate.disconnect).toHaveBeenCalled();
    amb.audition("shoals");
    amb.setVolumeStep(0);
    amb.setVolumeStep(7);
    const play = vi.spyOn(inner(amb), "play");
    run(ac, amb, 3.1, 4);
    expect(play.mock.calls.filter(([k]) => k === "reef")).toEqual([]);
    expect(inner(amb).auditionGate).toBeNull();
  });

  it("retries a refused sample manifest a few times, further apart each time, and starts afresh after a pause", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const { ac, amb } = ambience({ garden: 1 }, { hybrid: true });
    const at = async (t: number) => { ac.currentTime = t; amb.step(); for (let i = 0; i < 8; i++) await Promise.resolve(); };
    await at(0); await at(10); await at(29);
    expect(fetch).toHaveBeenCalledTimes(1);
    await at(31); await at(60);
    expect(fetch).toHaveBeenCalledTimes(2);
    await at(95); await at(100);
    expect(fetch).toHaveBeenCalledTimes(3);
    for (let t = 200; t < 4000; t += 100) await at(t);
    expect(fetch).toHaveBeenCalledTimes(4);
    amb.pause(); amb.resume();
    await at(4001);
    expect(fetch).toHaveBeenCalledTimes(5);
  });
});
