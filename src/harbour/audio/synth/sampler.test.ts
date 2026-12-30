import { describe, expect, it } from "vitest";
import { BUTTERWORTH_Q_DB } from "../engine/filters";
import type { HybridManifestEntry } from "../engine/hybrid-loader";
import { dbToGain } from "../engine/mix";
import { midiToHz } from "../music/music-clock";
import { pickNearestSample, triggerSampledOneShot, triggerSampledSustained, attackShape } from "./sampler";
import { velocityGain, VOICE_STOP_FADE_SEC, type SynthVoice } from "./silk-pluck";

class Param {
  value = 1;
  events: [string, number, number][] = [];
  curves: { values: Float32Array; start: number; duration: number }[] = [];
  setValueAtTime(v: number, t: number) { this.events.push(["set", v, t]); }
  linearRampToValueAtTime(v: number, t: number) { this.events.push(["linear", v, t]); }
  exponentialRampToValueAtTime(v: number, t: number) { this.events.push(["exp", v, t]); }
  cancelAndHoldAtTime(t: number) { this.events.push(["hold", this.value, t]); }
  setValueCurveAtTime(values: Float32Array, start: number, duration: number) {
    this.curves.push({ values, start, duration });
  }
}

class Node {
  gain = new Param(); frequency = new Param(); Q = new Param(); pan = new Param();
  delayTime = new Param(); playbackRate = new Param();
  type = "";
  buffer: AudioBuffer | null = null;
  startAt = 0; offset = 0; stopAt = 0;
  onended: (() => void) | null = null;
  connected: Node[] = [];
  disconnected = false;
  connect(n: Node) { this.connected.push(n); return n; }
  disconnect() { this.disconnected = true; }
  start(t: number, offset = 0) { this.startAt = t; this.offset = offset; }
  stop(t: number) { this.stopAt = t; }
}

function context() {
  const nodes: Node[] = [], sources: Node[] = [], gains: Node[] = [], delays: Node[] = [], pans: Node[] = [], filters: Node[] = [];
  const make = (list: Node[]) => () => {
    const node = new Node();
    nodes.push(node);
    list.push(node);
    return node;
  };
  const ac = {
    currentTime: 1, destination: new Node(), createBufferSource: make(sources), createGain: make(gains),
    createDelay: make(delays), createStereoPanner: make(pans), createBiquadFilter: make(filters),
  } as unknown as BaseAudioContext;
  return { ac, nodes, sources, gains, delays, pans, filters, destination: ac.destination };
}

const buffer = { length: 38400, duration: 2.4, sampleRate: 16000, numberOfChannels: 1 } as AudioBuffer;
const root: HybridManifestEntry = {
  id: "flute", kind: "flute", tier: "c", path: "/flute.mp3", sampleRate: 16000, channels: 1, delaySamples: 576,
  durationSec: 2.4, bytes: 20205, sha256: "b".repeat(64), trimDb: -3, rootMidi: 62,
};

function checkCleanup(voice: SynthVoice, sources: Node[], nodes: Node[]) {
  expect(voice.nodes.length).toBe(nodes.length);
  voice.stop(1.1);
  const fadeEnd = 1.1 + VOICE_STOP_FADE_SEC;
  expect(voice.stopAt).toBeCloseTo(fadeEnd + 0.005, 9);
  const out = voice.gain as unknown as Node;
  expect(out.gain.events.slice(-2)).toEqual([["hold", out.gain.value, 1.1], ["linear", 0, fadeEnd]]);
  for (const src of sources) {
    expect(src.stopAt).toBe(voice.stopAt);
    expect(nodes.some((n) => n.disconnected)).toBe(false);
    src.onended!();
  }
  expect(nodes.every((n) => n.disconnected)).toBe(true);
}

describe("sparse multi-sampler", () => {
  it("picks the nearest loaded fractional root within the inclusive transposition limit", () => {
    const other = { ...root, id: "other", rootMidi: 59.97 };
    const missing = { ...root, id: "missing", rootMidi: 61 };
    const { rootMidi: _root, ...nature } = root;
    const ids: string[] = [];
    const store = { get(id: string) { ids.push(id); return id === "missing" ? null : buffer; } };
    expect(pickNearestSample([nature, other, missing, root], store, 61)?.entry).toBe(root);
    expect(ids).toEqual(["missing", "flute"]);
    expect(pickNearestSample([other, root], store, 60)?.entry).toBe(other);
    expect(pickNearestSample([root], store, 74)?.buffer).toBe(buffer);
    expect(pickNearestSample([root], store, 75)).toBeNull();
    expect(pickNearestSample([other, missing], store, 61, 1)).toBeNull();
  });

  it("uses the measured root, D3 tuning and exact override, returning null beyond ±12 semitones", () => {
    const { ac, sources, destination } = context();
    const entry = { ...root, rootMidi: 59.97 };
    triggerSampledOneShot(ac, buffer, entry, 2, 62, 1, 1, { destination });
    triggerSampledOneShot(ac, buffer, root, 2, 62, 1, 1, { destination, freqHz: 220 });
    triggerSampledOneShot(ac, buffer, root, 2, 50, 1, 1, { destination });
    triggerSampledSustained(ac, buffer, root, 2, 74, 0.5, 1, { destination });
    expect(triggerSampledOneShot(ac, buffer, root, 2, 22, 1, 1, { destination })).toBeNull();
    expect(triggerSampledSustained(ac, buffer, root, 2, 98, 1, 1, { destination })).toBeNull();
    expect(sources.length).toBe(4);
    expect(sources[0].playbackRate.value).toBeCloseTo(midiToHz(62) / midiToHz(59.97), 10);
    expect(sources[1].playbackRate.value).toBeCloseTo(220 / (2 * 146.83), 10);
    expect(sources[2].playbackRate.value).toBeCloseTo(0.5, 10);
    expect(sources[3].playbackRate.value).toBeCloseTo(2, 10);
  });

  it("schedules a warm one-shot with a reflected body tap and retracts every node", () => {
    const { ac, sources, gains, pans, filters, delays, destination, nodes } = context();
    const voice = triggerSampledOneShot(ac, buffer, root, 0, 62, 0.5, 0.5, {
      destination, pan: 0.4, bodyTapDb: -18, gainScale: 0.7,
    })!;
    expect(sources[0].startAt).toBe(1);
    expect(sources[0].buffer).toBe(buffer);
    expect(gains[0].gain.events).toEqual([
      ["set", 0, 1], ["linear", 1, 1.008], ["set", 1, 1.5], ["linear", 0, 1.72],
    ]);
    expect(voice.stopAt).toBeCloseTo(1.74, 9);
    expect(sources[0].stopAt).toBe(voice.stopAt);
    expect(filters[0].type).toBe("lowpass");
    expect(filters[0].Q.value).toBe(BUTTERWORTH_Q_DB);
    expect(filters[0].frequency.value).toBe(3300);
    expect(voice.gain.gain.value).toBeCloseTo(velocityGain(0.5) * dbToGain(-3) * 0.7, 9);
    expect(pans.map((p) => p.pan.value)).toEqual([0.4, -0.4]);
    expect(delays[0].delayTime.value).toBe(0.009);
    expect(delays[0].connected[0].gain.value).toBeCloseTo(dbToGain(-18), 9);
    expect(pans[1].connected[0]).toBe(voice.gain);
    checkCleanup(voice, sources, nodes);
  });

  it("shortens the release for transposition, softens harmonics and bends by ±20 cents", () => {
    const { ac, destination, sources, filters } = context();
    const voice = triggerSampledOneShot(ac, buffer, root, 2, 62, 5, 1, { destination, orn: "h" })!;
    expect(sources[0].playbackRate.value).toBe(2);
    expect(voice.stopAt).toBeCloseTo(3.22, 9);
    expect(voice.gain.gain.value).toBeCloseTo(dbToGain(-3) * 0.5, 9);
    expect(filters[0].frequency.value).toBe(4000 * 0.65);
    for (const orn of ["s", "p"] as const) {
      triggerSampledOneShot(ac, buffer, root, 2, 62, 1, 1, { destination, orn });
      const events = sources.at(-1)!.playbackRate.events;
      expect(events[0]).toEqual(["set", 2 ** ((orn === "s" ? -20 : 20) / 1200), 2]);
      expect(events[1]).toEqual(["exp", 1, 2.065]);
    }
  });

  it("shapes the attack by velocity: soft notes bloom slower, firm notes speak quicker (no new PCM)", () => {
    expect(attackShape(0)).toBeCloseTo(1.3, 9);
    expect(attackShape(0.5)).toBeCloseTo(1, 9);
    expect(attackShape(1)).toBeCloseTo(0.7, 9);
    expect(attackShape(Number.NaN)).toBeCloseTo(1, 9);
  });

  it("uses one source for short notes or unusable loops, with a meri scoop and darker filter", () => {
    const { ac, sources, filters, gains, destination } = context();
    const voice = triggerSampledSustained(ac, buffer, root, 1, 62, 1, 1, { destination, orn: "s" })!;
    expect(sources.length).toBe(1);
    expect(voice.stopAt).toBeCloseTo(2.26, 9);
    expect(sources[0].stopAt).toBe(voice.stopAt);
    expect(sources[0].playbackRate.events).toEqual([["set", 2 ** (-40 / 1200), 1], ["exp", 1, 1.18]]);
    expect(filters[0].frequency.value).toBe(4000 * 0.72);
    expect(gains[0].gain.events[1]).toEqual(["linear", 1, 1 + 0.085 * attackShape(1)]);
    const short = triggerSampledSustained(ac, buffer, { ...root, loopEndSec: 1 }, 1, 62, 9, 1, { destination })!;
    expect(sources.length).toBe(2);
    expect(short.stopAt).toBeCloseTo(3.42, 9);
  });

  it("crossfades flute segments at playback speed, glides once and stops all scheduled segments", () => {
    const { ac, destination, sources, nodes } = context();
    const voice = triggerSampledSustained(ac, buffer, root, 1, 74, 2, 0.8, { destination, prevFreqHz: 10000 })!;
    expect(sources.length).toBe(4);
    expect(voice.source).toBe(sources.at(-1));
    expect(voice.stopAt).toBeCloseTo(3.26, 9);
    expect(sources[0].playbackRate.events).toEqual([["set", 2 * 2 ** (700 / 1200), 1], ["exp", 2, 1.11]]);
    expect(sources[0].offset).toBe(0);
    expect(sources[0].stopAt).toBeCloseTo(1 + 1.95 / 2 + 0.01, 9);
    for (let i = 1; i < sources.length; i++) {
      const src = sources[i];
      const start = 1 + (1.95 - 0.28 + (i - 1) * 0.92) / 2;
      expect(src.offset).toBe(0.75);
      expect(src.startAt).toBeCloseTo(start, 9);
      expect(src.playbackRate.value).toBe(2);
      expect(src.playbackRate.events.length).toBe(0);
      const fadeIn = src.connected[0].gain.curves[0];
      const fadeOut = sources[i - 1].connected[0].gain.curves.at(-1)!;
      for (const curve of [fadeIn, fadeOut]) {
        expect(curve.start).toBeCloseTo(start, 9);
        expect(curve.duration).toBeCloseTo(0.14, 9);
        expect(curve.values.length).toBe(64);
      }
      expect(fadeIn.values[0]).toBe(0);
      expect(fadeOut.values[0]).toBe(1);
      for (let j = 0; j < 64; j++) expect(fadeIn.values[j] ** 2 + fadeOut.values[j] ** 2).toBeCloseTo(1, 6);
    }
    expect(sources.at(-1)!.stopAt).toBe(voice.stopAt);
    checkCleanup(voice, sources, nodes);
  });

  it("caps excessive sustains and rejects invalid inputs before creating nodes", () => {
    const { ac, destination, nodes, sources } = context();
    for (const trigger of [triggerSampledOneShot, triggerSampledSustained]) {
      for (const [at, midi, dur, vel] of [[NaN, 62, 1, 1], [1, Infinity, 1, 1], [1, 62, 0, 1], [1, 62, NaN, 1], [1, 62, 1, NaN]]) {
        expect(trigger(ac, buffer, root, at, midi, dur, vel, { destination })).toBeNull();
      }
      expect(trigger(ac, { ...buffer, length: 0 }, root, 1, 62, 1, 1, { destination })).toBeNull();
      expect(trigger(ac, { ...buffer, duration: 0 }, root, 1, 62, 1, 1, { destination })).toBeNull();
      expect(trigger(ac, buffer, root, 1, 62, 1, 1, { destination, freqHz: NaN })).toBeNull();
    }
    expect(nodes.length).toBe(0);
    const voice = triggerSampledSustained(ac, buffer, root, 1, 62, 1e8, 1, { destination })!;
    expect(sources.length).toBe(32);
    expect(voice.stopAt).toBeCloseTo(1 + 1.95 + 31 * 0.92 + 0.02, 9);
  });

  it("keeps high harmonics in tune, avoids truncating short buffers, and covers long body taps", () => {
    const { ac, destination, sources, gains } = context();
    const hi = triggerSampledOneShot(ac, buffer, root, 2, 70, 0.5, 1, { destination, orn: "h", bodyTapDb: -7, bodyTapSec: 0.023 })!;
    const rate = 2 * 2 ** (8 / 12);
    expect(sources[0].playbackRate.value).toBeCloseTo(rate, 9);
    expect(hi.stopAt).toBeCloseTo(2 + 0.72 + 0.028, 9);
    const tiny = { ...buffer, duration: 0.08, length: 1280 };
    const before = gains.length;
    const one = triggerSampledOneShot(ac, tiny, root, 2, 62, 0.5, 1, { destination, attackSec: 0.05, releaseSec: 0.2 })!;
    expect(one.stopAt).toBeCloseTo(2.08 + 0.02, 9);
    expect(gains[before].gain.events[1][2]).toBeCloseTo(2 + 0.05 * attackShape(1), 9);
    const susBefore = gains.length;
    triggerSampledSustained(ac, tiny, { ...root, loopEndSec: 0.08 }, 2, 62, 0.02, 1, { destination, attackSec: 0.05, releaseSec: 0.2 });
    expect(gains[susBefore].gain.events[1][2]).toBeCloseTo(2 + 0.05 * attackShape(1), 9);
  });
});

describe("the sampler speaks the synth's language", () => {
  it.each([0, -1, NaN])("takes no voice for velocity %s", (vel) => {
    const c = context();
    for (const trigger of [triggerSampledOneShot, triggerSampledSustained]) {
      expect(trigger(c.ac, buffer, root, 1, 62, 1, vel, { destination: c.destination })).toBeNull();
    }
    expect(c.nodes).toHaveLength(0);
  });

  it("holds a harmonic an octave up, softer and darker, and presses an untied note up from 25 cents below", () => {
    const play = (opts: Partial<Parameters<typeof triggerSampledSustained>[7]>) => {
      const c = context();
      expect(triggerSampledSustained(c.ac, buffer, root, 1, 62, 1.2, 0.7, { destination: c.destination, ...opts })).not.toBeNull();
      const src = c.sources[0]!, tone = c.filters.map((f) => f.frequency.value).find((v) => v > 1) ?? 0;
      return { src, rate: src.playbackRate.events.at(-1)?.[1] ?? src.playbackRate.value, tone };
    };
    const plain = play({}), harmonic = play({ orn: "h" });
    expect(harmonic.rate / plain.rate).toBeCloseTo(2, 6);
    expect(harmonic.tone).toBeLessThan(plain.tone);
    const [onset, arrive] = play({ orn: "p" }).src.playbackRate.events;
    expect(1200 * Math.log2(onset![1] / plain.rate)).toBeCloseTo(-25, 6);
    expect(arrive![1]).toBeCloseTo(plain.rate, 9);
    expect(arrive![2] - onset![2]).toBeCloseTo(0.11, 9);
    // tied to the last note it glides from there instead
    const tied = play({ orn: "p", prevFreqHz: 261.63 }).src.playbackRate.events;
    expect(tied[0]?.[1]).not.toBeCloseTo(onset![1], 6);
  });
});
