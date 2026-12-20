import { describe, expect, it } from "vitest";
import { fdnAirBytes, REVERB_PROCESSOR_NAME as BRIDGE_NAME } from "../engine/harbour-air";
import {
  fdnReverbBytes, ModulatedFdnReverb, PharosFdnReverbProcessor, REVERB_DEFAULT_SAMPLE_RATE, REVERB_PROCESSOR_NAME,
} from "./audio-reverb.worklet";

const sr = REVERB_DEFAULT_SAMPLE_RATE;
const energy = (ch: Float32Array) => ch.reduce((sum, v) => sum + v * v, 0);

function impulse(rate: number, mood: number, seconds: number) {
  const dsp = new ModulatedFdnReverb(rate);
  const l = new Float32Array(seconds * rate), r = new Float32Array(l.length);
  const pulse = Float32Array.of(1);
  dsp.process([pulse, pulse], [l, r], mood, 1);
  return { l, r, dsp };
}

// Sum/difference of adjacent samples have a null at Nyquist/DC respectively.
function bands(ch: Float32Array, start: number, end: number) {
  let low = 0, high = 0;
  for (let n = start; n < end; n++) {
    low += (ch[n] + ch[n - 1]) ** 2;
    high += (ch[n] - ch[n - 1]) ** 2;
  }
  return { low, high };
}

describe("modulated stereo FDN", () => {
  it("matches the bridge, exposes k-rate controls and accounts exactly for all delay storage", () => {
    expect(REVERB_PROCESSOR_NAME).toBe("pharos-fdn-reverb");
    expect(BRIDGE_NAME).toBe(REVERB_PROCESSOR_NAME);
    expect(PharosFdnReverbProcessor.parameterDescriptors).toEqual([
      { name: "mood", minValue: 0, maxValue: 1, defaultValue: 0, automationRate: "k-rate" },
      { name: "wet", minValue: 0, maxValue: 1, defaultValue: 1, automationRate: "k-rate" },
      { name: "place", minValue: -1, maxValue: 1, defaultValue: 0, automationRate: "k-rate" },
      { name: "enclosure", minValue: 0, maxValue: 1, defaultValue: 0.5, automationRate: "k-rate" },
    ]);
    for (const rate of [1, 8000, 44100, sr, 96000, 192000, 384000, NaN]) {
      const bytes = new ModulatedFdnReverb(rate).bytes;
      expect(bytes).toBe(fdnReverbBytes(rate));
      expect(bytes).toBe(fdnAirBytes(rate));
    }
    expect(fdnReverbBytes(1)).toBe(fdnReverbBytes(8000));
    expect(fdnReverbBytes(384000)).toBe(fdnReverbBytes(192000));
    expect(fdnReverbBytes(NaN)).toBe(fdnReverbBytes(sr));
  });

  it("keeps stereo impulse energy near unity and the two ears decorrelated, with ER strictly after pre-delay", () => {
    for (const mood of [0, 1]) {
      const { l, r } = impulse(sr, mood, 7);
      const ll = energy(l), rr = energy(r);
      expect(Math.abs(ll - 1)).toBeLessThan(0.05);
      expect(Math.abs(rr - 1)).toBeLessThan(0.05);
      const lr = l.reduce((s, a, i) => s + a * r[i], 0);
      expect(Math.abs(lr / Math.sqrt(ll * rr))).toBeLessThan(0.5);
      const pd = 24 + 11 * mood;
      expect(l.findIndex((a) => a !== 0)).toBe((pd + 6) * 48);
      expect(r.findIndex((a) => a !== 0)).toBe((pd + 8) * 48);
    }
  });

  it("wraps fractional reads as a mood glide approaches an integer delay", () => {
    // At 48 kHz this gives a pre-delay of 1152.0000000000002 frames.
    const { l, r } = impulse(sr, 2 * Number.EPSILON, 1);
    expect(Number.isFinite(energy(l) + energy(r))).toBe(true);
  });

  it("damps high frequencies faster and sustains the night tail longer", () => {
    const day = impulse(sr, 0, 3).l, night = impulse(sr, 1, 3).l;
    const early = bands(day, sr / 10, sr / 2), late = bands(day, 2 * sr, 3 * sr);
    expect(late.high / early.high).toBeLessThan(0.2 * late.low / early.low);
    expect(bands(night, 2 * sr, 3 * sr).low).toBeGreaterThan(3 * late.low);
  });

  it("stays finite and decays across device sample rates at mood extremes (192 kHz on longest-tail mood 1)", () => {
    for (const [rate, moods] of [[44100, [0, 1]], [48000, [0, 1]], [96000, [0, 1]], [192000, [1]]] as const) {
      for (const mood of moods) {
        const { dsp, l, r } = impulse(rate, mood, 8);
        // Fixed-frequency 8 kHz Jot damping trims the ultrasonic band of a Kronecker impulse at 96/192 kHz.
        for (const ch of [l, r]) {
          expect(energy(ch)).toBeGreaterThan(0.5);
          expect(energy(ch)).toBeLessThan(1.25);
          expect(energy(ch.subarray(7 * rate))).toBe(0);
        }
        expect(dsp.isIdle).toBe(true);
      }
    }
  });

  it("keeps 3–5 kHz damping decay closely matched between 48 kHz and 96 kHz", () => {
    const dropDb = (rate: number) => {
      const { l } = impulse(rate, 0, 2.2);
      const band = (start: number, end: number) => {
        let e = 0;
        for (let f = 3000; f <= 5000; f += 200) {
          const w = (2 * Math.PI * f) / rate;
          let re = 0, im = 0;
          for (let i = start; i < end; i++) {
            re += l[i] * Math.cos(w * i);
            im += l[i] * Math.sin(w * i);
          }
          e += re * re + im * im;
        }
        return e;
      };
      return 10 * Math.log10(band(Math.round(0.2 * rate), Math.round(0.8 * rate)) / band(Math.round(1.4 * rate), Math.round(2.0 * rate)));
    };
    const d48 = dropDb(48000), d96 = dropDb(96000);
    // Modulated linear interpolation adds a couple dB more loss at 48 kHz than 96 kHz; Jot pole keeps the band aligned.
    expect(Math.abs(d48 - d96)).toBeLessThan(6);
  });

  it("preserves anti-phase input, scales wet and drains through disconnected render quanta", () => {
    const dsp = new ModulatedFdnReverb(sr);
    const l = new Float32Array(128), r = new Float32Array(128);
    const out = [l, r];
    dsp.process([Float32Array.of(1), Float32Array.of(-1)], out, 0, 0);
    expect(dsp.isIdle).toBe(false);
    let tail = 0;
    for (let i = 0; i < sr * 7 && !dsp.isIdle; i += 128) {
      dsp.process([], out, 0, 1);
      tail += energy(l) + energy(r);
    }
    expect(tail).toBeGreaterThan(0.5);
    expect(dsp.isIdle).toBe(true);
    dsp.process([], [l.fill(1), r.fill(1)], 0, 1);
    expect(energy(l) + energy(r)).toBe(0);
    dsp.process([Float32Array.of(1)], [new Float32Array(sr), new Float32Array(sr)], 0, 0);
    dsp.process([], out, 0, 0);
    expect(energy(l) + energy(r)).toBe(0);
  });

  it("rejects non-finite and subnormal samples without poisoning the feedback network", () => {
    const dsp = new ModulatedFdnReverb(sr);
    const l = new Float32Array(sr), r = new Float32Array(sr);
    dsp.process([Float32Array.of(NaN, Infinity, -Infinity, 1e-40, -1e-30)], [l, r], 1, 1);
    expect(energy(l) + energy(r)).toBe(0);
    expect(dsp.isIdle).toBe(true);
    dsp.process([Float32Array.of(NaN, 1e30, Infinity)], [l, r], 1, 1);
    for (const ch of [l, r]) {
      expect(energy(ch)).toBeGreaterThan(0);
      expect(ch.every((a) => Number.isFinite(a) && Math.abs(a) <= 4)).toBe(true);
    }
  });
});

describe("genius loci rooms", () => {
  const room = (place: number, enclosure: number, seconds = 1) => {
    const dsp = new ModulatedFdnReverb(sr);
    const l = new Float32Array(seconds * sr), r = new Float32Array(l.length);
    dsp.process([Float32Array.of(1), Float32Array.of(1)], [l, r], 0, 1, place, enclosure);
    return { l, r };
  };
  const neutral = room(0, 0.5);
  const slice = (ch: Float32Array, a: number, b: number) => energy(ch.subarray(Math.round(a * sr), Math.round(b * sr)));

  it("leaves the neutral room bit-identical to the default call", () => {
    const { l } = impulse(sr, 0, 1);
    expect(neutral.l).toEqual(l);
  });

  it("thins the early reflections over open sea and closes them in for a gorge or an arch", () => {
    const er = (x: { l: Float32Array }) => slice(x.l, 0.02, 0.08);
    expect(er(room(0, 0))).toBeLessThan(er(neutral));
    expect(er(room(0, 1))).toBeGreaterThan(1.5 * er(neutral));
  });

  it("answers Wreck Cove's cliffs with a later onset, a drier hush and a kodama ~0.1 s on", () => {
    const cove = room(1, 0.25);
    expect(cove.l.findIndex((a) => a !== 0)).toBeGreaterThan(neutral.l.findIndex((a) => a !== 0));
    expect(energy(cove.l) + energy(cove.r)).toBeLessThan(energy(neutral.l) + energy(neutral.r));
    const echo = (x: { l: Float32Array; r: Float32Array }) => slice(x.l, 0.1, 0.14) + slice(x.r, 0.1, 0.14);
    const before = (x: { l: Float32Array; r: Float32Array }) => slice(x.l, 0.05, 0.09) + slice(x.r, 0.05, 0.09);
    expect(echo(cove) / before(cove)).toBeGreaterThan(echo(neutral) / before(neutral));
  });

  it("damps the Reserve Anchorage warm (less high band) and stays finite at every corner", () => {
    const warm = room(-1, 0.5);
    const hi = (ch: Float32Array) => bands(ch, sr / 20, sr / 2).high;
    expect(hi(warm.l)).toBeLessThan(0.5 * hi(neutral.l));
    for (const [p, e] of [[-1, 0], [-1, 1], [1, 0], [1, 1], [Number.NaN, Number.NaN]] as const) {
      const { l, r } = room(p, e, 2);
      expect(Number.isFinite(energy(l) + energy(r))).toBe(true);
      expect(energy(l)).toBeLessThan(2);
    }
  });
});
