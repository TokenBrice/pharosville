import { describe, expect, it } from "vitest";
import {
  ALL_DISCONNECTED, asAc, asNode, band, cents, created, FakeBiquad, FakeBufferSource, FakeContext, FakeGain,
  FakeOsc, FakePanner, type FakeParam, ofKind, outOf, pitch, spectrum,
} from "../__fixtures__/fake-audio";
import { sameSamples } from "../__fixtures__/pcm";
import { admitLive } from "../engine/one-third";
import { place } from "../engine/spatial";
import { VoicePool } from "../engine/voices";
import { D4_HZ, ONE_THIRD_HZ as CLOCK_ONE_THIRD_HZ } from "../music/music-clock";
import { SHARED_PINK_RATE, SHARED_PINK_SEC } from "./baren";
import { pitchClassFromD } from "./reed-air";
import { bakeNow, nearestRoot } from "./bake";
import { SILK_D3_HZ, velocityGain, type SynthVoice } from "./voice";
import { createSilkPluckBank, silkBankBytes } from "./silk-pluck";
import {
  BONSHO_GAIN_SCALE, BONSHO_HZ, BONSHO_RATE, BONSHO_SEC, ONE_THIRD_BLOOM_HZ, ONE_THIRD_GAIN_SCALE, ONE_THIRD_HZ, RIN_MAX_SEC, RIN_RATE, RIN_ROOTS,
  STRUCK_BRONZE_GAIN_SCALE, STRUCK_BRONZE_PCM_BUDGET, bonshoSynth, createStruckBronzeBank, rinSamples, rinSynth, struckBronzeBankBytes,
  triggerOneThird,
} from "./struck-bronze";
import { WARM_BASS_GAIN_SCALE, WARM_BASS_HARMONICS, WARM_BASS_HPF_HZ, triggerWarmBass, warmBassHarmonics } from "./warm-bass";
import {
  WATER_CAVITY_SEC, WATER_GRAINS, WATER_GRAIN_LEVEL, WATER_HARP_GAIN_SCALE, WATER_HARP_PCM_BUDGET, WATER_HARP_RATE, WATER_HARP_ROOTS,
  createWaterHarpBank, waterCavitySamples, waterCavitySynth, waterGrainSynth, waterHarpBankBytes, waterHarpLpHz,
} from "./water-harp";
import { WOOD_MARIMBA_GAIN_SCALE, WOOD_MARIMBA_PCM_BUDGET, WOOD_MARIMBA_RATE, WOOD_MARIMBA_ROOTS, createWoodMarimbaBank, woodMarimbaBankBytes, woodMarimbaLpHz, woodMarimbaSamples, woodMarimbaSynth, woodMarimbaT60 } from "./wood-marimba";
const is3Limit = (f: number) => {
  for (let a = -3; a <= 4; a++) for (let b = -4; b <= 5; b++) if (Math.abs(f - SILK_D3_HZ * 3 ** a * 2 ** b) < 1e-9) return [0, 5, 7, 2, 9].includes(pitchClassFromD(f));
  return false;
};
const dest = (ctx: FakeContext) => asNode(ctx.destination);

// ---------------------------------------------------------------------------------------------------------
// the bakes: budgets, rates, seals, spectra
// ---------------------------------------------------------------------------------------------------------

const BAKES = [
  ...WOOD_MARIMBA_ROOTS.map((f) => ({ name: `marimba ${f.toFixed(2)}`, sr: WOOD_MARIMBA_RATE, root: f, pcm: bakeNow(woodMarimbaSynth(f)) })),
  ...Array.from({ length: WATER_GRAINS }, (_x, i) => ({ name: `grain ${i}`, sr: WATER_HARP_RATE, root: 0, pcm: bakeNow(waterGrainSynth(i, 7)) })),
  ...WATER_HARP_ROOTS.map((f, i) => ({ name: `cavity ${f.toFixed(2)}`, sr: WATER_HARP_RATE, root: f, pcm: bakeNow(waterCavitySynth(i)) })),
  ...RIN_ROOTS.map((f, i) => ({ name: `rin ${f.toFixed(2)}`, sr: RIN_RATE, root: f, pcm: bakeNow(rinSynth(i)) })),
  { name: "bonsho", sr: BONSHO_RATE, root: 0, pcm: bakeNow(bonshoSynth(7)) },
];

describe("Phase 2B-A bakes", () => {
  it("fits all the banks and one shared pink buffer inside the music reserve", () => {
    expect(woodMarimbaBankBytes()).toBeLessThanOrEqual(WOOD_MARIMBA_PCM_BUDGET);
    expect(waterHarpBankBytes()).toBeLessThanOrEqual(165_000);
    expect(waterHarpBankBytes()).toBeLessThanOrEqual(WATER_HARP_PCM_BUDGET);
    expect(struckBronzeBankBytes()).toBeLessThanOrEqual(140_000);
    expect(struckBronzeBankBytes()).toBeLessThanOrEqual(STRUCK_BRONZE_PCM_BUDGET);
    expect(struckBronzeBankBytes()).toBe(98_000 + 35_200);
    const total = woodMarimbaBankBytes() + waterHarpBankBytes() + struckBronzeBankBytes();   // warm bass: 0 B
    expect(total).toBeLessThanOrEqual(450_000);
    const pinkBytes = Math.round(SHARED_PINK_RATE * SHARED_PINK_SEC) * Float32Array.BYTES_PER_ELEMENT;
    expect(total + silkBankBytes() + pinkBytes).toBeLessThanOrEqual(2_202_000);
    expect(BAKES.reduce((s, b) => s + b.pcm.length * 4, 0)).toBe(total);
    expect(WOOD_MARIMBA_ROOTS.map((f) => woodMarimbaSamples(f) / WOOD_MARIMBA_RATE)).toEqual([0.72, 0.85 * woodMarimbaT60(WOOD_MARIMBA_ROOTS[1]), 0.85 * woodMarimbaT60(WOOD_MARIMBA_ROOTS[2]), 0.85 * woodMarimbaT60(WOOD_MARIMBA_ROOTS[3])].map((s) => Math.ceil(s * WOOD_MARIMBA_RATE) / WOOD_MARIMBA_RATE));
    expect(WATER_CAVITY_SEC.map((_s, i) => waterCavitySamples(i))).toEqual([13120, 10880, 8960]);
  });

  it("bakes only exact 3-limit roots (no F / F♯), D2 bonshō included", () => {
    for (const f of [...WOOD_MARIMBA_ROOTS, ...WATER_HARP_ROOTS, ...RIN_ROOTS, BONSHO_HZ]) expect(is3Limit(f)).toBe(true);
    expect(WOOD_MARIMBA_ROOTS.map((f) => +f.toFixed(2))).toEqual([293.66, 440.49, 587.32, 880.98]);
    expect(WATER_HARP_ROOTS.map((f) => +f.toFixed(2))).toEqual([587.32, 880.98, 1174.64]);
    expect(RIN_ROOTS.map((f) => +f.toFixed(2))).toEqual([440.49, 587.32]);
    expect(BONSHO_HZ).toBeCloseTo(73.415, 6);
    expect(pitchClassFromD(ONE_THIRD_HZ)).toBe(4);                        // F♯: reserved for Phase 3 alone
  });

  it.each(BAKES.map((b) => [b.name, b] as const))("%s: 8–48 kHz, finite, zero mean, exact-zero ends, peak ≤ 0.85", (name, b) => {
    expect(b.sr).toBeGreaterThanOrEqual(8000);
    expect(b.sr).toBeLessThanOrEqual(48000);
    let mean = 0, peak = 0, nonFinite = 0;
    for (const v of b.pcm) {
      if (!Number.isFinite(v)) nonFinite++;
      mean += v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    expect(nonFinite, name).toBe(0);
    expect(Math.abs(mean / b.pcm.length)).toBeLessThan(1e-4);
    expect(peak).toBeGreaterThan(0.5);
    expect(peak).toBeLessThanOrEqual(0.85);
    expect(b.pcm[0]).toBe(0);
    expect(b.pcm[b.pcm.length - 1]).toBe(0);
  });

  it("keeps 3–5 kHz ≥ 18 dB under 200–1200 Hz on every pitched bake and the bonshō strike", () => {
    let checked = 0;
    for (const b of BAKES) {
      const p = spectrum(b.pcm), warm = band(p, b.sr, 200, 1200);
      if (b.name.startsWith("grain")) continue;  // the drops are tested together with their cavity below
      expect(10 * Math.log10(band(p, b.sr, 3000, 5000) / warm), b.name).toBeLessThanOrEqual(-18);
      checked++;
    }
    expect(checked).toBe(WOOD_MARIMBA_ROOTS.length + WATER_HARP_ROOTS.length + RIN_ROOTS.length + 1);
  });

  it("keeps the struck bronze and the water harp's drops soft at 3–5 kHz (numeric harshness)", () => {
    const harsh = (pcm: Float32Array, sr: number) => { const p = spectrum(pcm); return 10 * Math.log10(band(p, sr, 3000, 5000) / band(p, sr, 0, sr)); };
    // the felt-struck rin: its 8.77 mode is the only partial near 3–5 kHz, and felt and the 3.4 kHz LP tame it
    for (let i = 0; i < RIN_ROOTS.length; i++) expect(harsh(bakeNow(rinSynth(i)), RIN_RATE), `rin ${i}`).toBeLessThanOrEqual(-45);
    // the bonshō strike: baked under its 1.4 kHz LP
    expect(harsh(bakeNow(bonshoSynth(7)), BONSHO_RATE)).toBeLessThanOrEqual(-60);
    // the water harp as it drops: one grain (× WATER_GRAIN_LEVEL) then the cavity, before the voice's own LP
    for (let c = 0; c < WATER_HARP_ROOTS.length; c++) {
      const cav = bakeNow(waterCavitySynth(c));
      expect(harsh(cav, WATER_HARP_RATE), `cavity ${c}`).toBeLessThanOrEqual(-20);
      for (let g = 0; g < WATER_GRAINS; g++) {
        const grain = bakeNow(waterGrainSynth(g, 7)), drop = new Float32Array(cav.length + 192);
        for (let i = 0; i < grain.length; i++) drop[i] += WATER_GRAIN_LEVEL * grain[i];
        for (let i = 0; i < cav.length; i++) drop[i + 128] += cav[i];                 // 8 ms later
        const p = spectrum(drop), high = band(p, WATER_HARP_RATE, 3000, 5000);
        expect(10 * Math.log10(high / band(p, WATER_HARP_RATE, 0, WATER_HARP_RATE)), `grain ${g} + cavity ${c}`).toBeLessThanOrEqual(-20);
        expect(10 * Math.log10(high / band(p, WATER_HARP_RATE, 200, 1200)), `grain ${g} + cavity ${c}`).toBeLessThanOrEqual(-18);
      }
    }
  });

  it.each([44100, 96000])("bakes and plays the same at a %i Hz context: rates, lengths, bytes, filters under Nyquist", (sr) => {
    const ctx = new FakeContext(sr);
    const marimba = createWoodMarimbaBank(asAc(ctx)), water = createWaterHarpBank(asAc(ctx), 7), bronze = createStruckBronzeBank(asAc(ctx), 7);
    for (const b of [marimba, water, bronze]) b.bakeAllSync();
    expect(marimba.bytes + water.bytes + bronze.bytes).toBe(woodMarimbaBankBytes() + waterHarpBankBytes() + struckBronzeBankBytes());
    const bufs = ofKind(ctx, FakeBufferSource).length;
    expect(bufs).toBe(0);
    const from = ctx.nodes.length;
    const voices = [
      marimba.trigger(1, WOOD_MARIMBA_ROOTS[2], 0.5, 0.7, { destination: dest(ctx) }),
      water.trigger(1, WATER_HARP_ROOTS[2], 0.9, 0.7, { destination: dest(ctx) }),
      bronze.trigger(1, RIN_ROOTS[1], 1, 0.7, { destination: dest(ctx), kind: "rin" }),
      bronze.trigger(1, BONSHO_HZ, 22, 0.7, { destination: dest(ctx), kind: "bonsho" }),
    ];
    for (const v of voices) expect(v).not.toBeNull();
    const sources = ofKind(ctx, FakeBufferSource, from);
    expect(sources.map((s) => s.buffer?.sampleRate)).toEqual([WOOD_MARIMBA_RATE, WATER_HARP_RATE, WATER_HARP_RATE, RIN_RATE, BONSHO_RATE]);
    for (const s of sources) {
      expect(s.buffer!.length).toBeGreaterThan(0);
      let peak = 0, nonFinite = 0;
      for (const x of s.buffer!.getChannelData(0)) {
        if (!Number.isFinite(x)) nonFinite++;
        const a = Math.abs(x);
        if (a > peak) peak = a;
      }
      expect(nonFinite).toBe(0);
      expect(peak).toBeGreaterThan(0.1);
    }
    for (const f of ofKind(ctx, FakeBiquad, from)) {
      expect(f.frequency.value).toBeGreaterThan(0);
      expect(f.frequency.value).toBeLessThanOrEqual(sr * 0.45);
    }
    expect(waterHarpLpHz(WATER_HARP_ROOTS[2], sr)).toBe(3000);
  });

  it("rings in tune (marimba and cavity fundamentals within 5¢)", () => {
    for (const b of BAKES.filter((x) => x.root > 0 && x.sr === 16000)) {
      expect(Math.abs(cents(pitch(b.pcm, b.sr, 0.05, 0.3, b.root), b.root)), b.name).toBeLessThanOrEqual(5);
    }
  });

  it("is deterministic per seed (grains, bonshō contact)", () => {
    expect(sameSamples(bakeNow(waterGrainSynth(2, 7)), bakeNow(waterGrainSynth(2, 7)))).toBe(true);
    expect(sameSamples(bakeNow(waterGrainSynth(2, 7)), bakeNow(waterGrainSynth(2, 8)))).toBe(false);
    expect(sameSamples(bakeNow(bonshoSynth(3)), bakeNow(bonshoSynth(4)))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------
// banks: slicing, bytes, stand-ins, cleanup
// ---------------------------------------------------------------------------------------------------------

const BANKS = [
  { name: "wood marimba", make: (c: FakeContext) => createWoodMarimbaBank(asAc(c)), bytes: woodMarimbaBankBytes, f: 440.49 * 9 / 8 },
  { name: "water harp", make: (c: FakeContext) => createWaterHarpBank(asAc(c), 5), bytes: waterHarpBankBytes, f: 880.98 },
  { name: "struck bronze", make: (c: FakeContext) => createStruckBronzeBank(asAc(c), 5), bytes: struckBronzeBankBytes, f: 587.32 },
];

describe("Phase 2B-A banks", () => {
  it.each(BANKS.map((b) => [b.name, b] as const))("%s: sliced work(), exact bytes, dispose()", (_n, b) => {
    const ctx = new FakeContext(), bank = b.make(ctx);
    expect(bank.bytes).toBe(0);
    expect(bank.ready).toBe(false);
    let steps = 0;
    while (!bank.work(0)) steps++;
    expect(steps).toBeGreaterThan(2);
    expect(bank.ready).toBe(true);
    expect(bank.bytes).toBe(b.bytes());
    expect(bank.work(5)).toBe(true);
    bank.dispose();
    expect(bank.bytes).toBe(0);
    expect(bank.ready).toBe(false);
    expect(bank.trigger(0, b.f, 1, 1, { destination: dest(ctx) })).toBeNull();
  });

  it.each(BANKS.map((b) => [b.name, b] as const))("%s: live stand-in before baking; disconnects on end; stop() retracts", (_n, b) => {
    const ctx = new FakeContext(), bank = b.make(ctx), from = ctx.nodes.length;
    const v = bank.trigger(0.5, b.f, 0.4, 0.8, { destination: dest(ctx) });
    expect(v).not.toBeNull();
    expect(ofKind(ctx, FakeBufferSource, from)).toHaveLength(0);
    const [osc] = ofKind(ctx, FakeOsc, from);
    expect(osc.frequency.value).toBe(b.f);
    const nodes = created(ctx, from);
    expect(v?.nodes).toHaveLength(nodes.length);
    expect(nodes.length).toBeLessThanOrEqual(6);
    expect(bank.trigger(0, b.f, 1, 0, { destination: dest(ctx) })).toBeNull();     // silent
    ctx.currentTime = 0.6;
    v?.stop(0.6);
    expect(v?.stopAt).toBeCloseTo(0.635, 6);
    expect(osc.stoppedAt).toBeCloseTo(0.635, 6);
    expect(outOf(v).at(0.64)).toBe(0);
    expect(ALL_DISCONNECTED(nodes)).toBe(false);
    ctx.endAll();
    expect(ALL_DISCONNECTED(nodes)).toBe(true);
  });

  it("the live stand-in rings exactly as long as the baked root will", () => {
    for (const b of BANKS) {
      const live = new FakeContext(), baked = new FakeContext(), x = b.make(baked);
      x.bakeAllSync();
      const va = b.make(live).trigger(0, b.f, 1, 0.7, { destination: dest(live) });
      const vb = x.trigger(0, b.f, 1, 0.7, { destination: dest(baked) });
      if (b.name !== "water harp") expect(va?.stopAt).toBeCloseTo(vb!.stopAt, 6);           // the harp's drip delay is seeded per note
      else expect(Math.abs(va!.stopAt - vb!.stopAt)).toBeLessThan(0.0081);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// voices
// ---------------------------------------------------------------------------------------------------------

describe("wood marimba", () => {
  it("resamples the nearest root under the velocity law, the per-voice LP and pan −0.12", () => {
    const ctx = new FakeContext(), bank = createWoodMarimbaBank(asAc(ctx));
    bank.bakeAllSync();
    const from = ctx.nodes.length, f = SILK_D3_HZ * 2 * 9 / 8, vel = 0.6;   // E4
    const v = bank.trigger(1, f, 0.3, vel, { destination: dest(ctx) });
    const [src] = ofKind(ctx, FakeBufferSource, from);
    const root = WOOD_MARIMBA_ROOTS[nearestRoot(WOOD_MARIMBA_ROOTS, f)];
    expect(root).toBeCloseTo(293.66, 2);
    expect(src.playbackRate.value).toBeCloseTo(f / root, 12);
    expect(src.buffer?.sampleRate).toBe(WOOD_MARIMBA_RATE);
    const [lp] = ofKind(ctx, FakeBiquad, from);
    expect(lp.frequency.value).toBeCloseTo(Math.min(1400 * 6 ** vel, 10 * f, 3200), 6);
    expect(lp.frequency.value).toBe(woodMarimbaLpHz(f, vel, 48000));
    expect(lp.Q.value).toBeCloseTo(-3.0103, 3);
    const [pn] = ofKind(ctx, FakePanner, from);
    expect(pn.pan.value).toBeCloseTo(-0.12, 6);
    expect(outOf(v).at(1.01)).toBeCloseTo(velocityGain(vel) * WOOD_MARIMBA_GAIN_SCALE, 9);
    expect(v?.stopAt).toBeCloseTo(1 + woodMarimbaSamples(root) / WOOD_MARIMBA_RATE / (f / root) + 0.005, 9);
    expect(created(ctx, from).length).toBeLessThanOrEqual(6);
    src.end();
    expect(ALL_DISCONNECTED(created(ctx, from))).toBe(true);
  });
});

describe("water harp", () => {
  it("drops one grain (× 0.35) then, 4–12 ms later, the resampled cavity, through one LP and pan +0.3", () => {
    const ctx = new FakeContext(), bank = createWaterHarpBank(asAc(ctx), 9);
    bank.bakeAllSync();
    const delays: number[] = [];
    for (let k = 0; k < 12; k++) {
      const from = ctx.nodes.length, f = WATER_HARP_ROOTS[1] * (k % 2 ? 9 / 8 : 1), vel = 0.7;
      const v = bank.trigger(2, f, 1, vel, { destination: dest(ctx) });
      const [cav, grain] = ofKind(ctx, FakeBufferSource, from);
      expect(v?.source).toBe(cav);
      expect(cav.buffer?.length).toBe(waterCavitySamples(1));
      expect(cav.playbackRate.value).toBeCloseTo(f / WATER_HARP_ROOTS[1], 12);
      expect(grain.buffer?.length).toBe(Math.round(0.07 * WATER_HARP_RATE));
      expect(grain.started).toBe(2);
      delays.push(cav.started! - 2);
      const gg = ofKind(ctx, FakeGain, from).find((g) => g.gain.value === WATER_GRAIN_LEVEL);
      expect(gg).toBeDefined();
      const [lp] = ofKind(ctx, FakeBiquad, from);
      expect(lp.frequency.value).toBe(waterHarpLpHz(f, 48000));
      expect(lp.frequency.value).toBe(Math.min(3000, 6 * f));
      expect(ofKind(ctx, FakePanner, from)[0].pan.value).toBeCloseTo(0.3, 6);
      expect(outOf(v).at(2.02)).toBeCloseTo(velocityGain(vel) * WATER_HARP_GAIN_SCALE, 9);
      expect(created(ctx, from).length).toBeLessThanOrEqual(6);
      const nodes = created(ctx, from);
      cav.end();
      expect(ALL_DISCONNECTED(nodes)).toBe(false);                         // the grain is still a live source
      grain.end();
      expect(ALL_DISCONNECTED(nodes)).toBe(true);
    }
    for (const d of delays) { expect(d).toBeGreaterThanOrEqual(0.004 - 1e-9); expect(d).toBeLessThanOrEqual(0.012 + 1e-9); }
    expect(new Set(delays.map((d) => d.toFixed(6))).size).toBeGreaterThan(3);
  });
});

describe("struck bronze", () => {
  it("rin: resampled, struck only, hard-faded by 2.5 s even when slowed far down", () => {
    const ctx = new FakeContext(), bank = createStruckBronzeBank(asAc(ctx), 1);
    bank.bakeAllSync();
    let from = ctx.nodes.length;
    const v = bank.trigger(1, 440.49, 0.2, 0.8, { destination: dest(ctx) });
    const [src] = ofKind(ctx, FakeBufferSource, from);
    expect(src.playbackRate.value).toBeCloseTo(1, 12);
    expect(src.buffer?.sampleRate).toBe(RIN_RATE);
    expect(v!.stopAt - 1).toBeCloseTo(rinSamples(0) / RIN_RATE + 0.005, 9);
    expect(outOf(v).at(1.01)).toBeCloseTo(velocityGain(0.8) * STRUCK_BRONZE_GAIN_SCALE, 9);
    from = ctx.nodes.length;
    const low = bank.trigger(0, 150, 10, 1, { destination: dest(ctx), kind: "rin" });    // rate 0.34: 3.9 s natural
    expect(low!.stopAt).toBeLessThanOrEqual(RIN_MAX_SEC + 0.005 + 1e-9);
    expect(outOf(low).at(RIN_MAX_SEC)).toBe(0);
    expect(ofKind(ctx, FakeOsc, from)).toHaveLength(0);                     // no bowing, no sustaining source
    from = ctx.nodes.length;
    const fl = bank.trigger(0, 293.66, 1, 1, { destination: dest(ctx), flageolet: true });
    const [fs] = ofKind(ctx, FakeBufferSource, from);
    expect(fs.playbackRate.value).toBeCloseTo((2 * 293.66) / RIN_ROOTS[1], 9);
    expect(ofKind(ctx, FakeBiquad, from).map((b) => b.type)).toEqual(["lowpass", "highpass"]);
    expect(outOf(fl).at(0.01)).toBeCloseTo(0.35 * STRUCK_BRONZE_GAIN_SCALE, 9);
    expect(fl!.stopAt).toBeLessThanOrEqual(RIN_MAX_SEC / 2 + 0.005 + 1e-9);
  });

  it("bonshō: baked strike + a live hum pair (f0, f0 + 0.75 Hz) starting AT the strike, T60 capped at 32 s", () => {
    for (const baked of [true, false]) {
      const ctx = new FakeContext(), bank = createStruckBronzeBank(asAc(ctx), 1);
      if (baked) bank.bakeAllSync();
      const from = ctx.nodes.length, vel = 0.9;
      const v = bank.trigger(3, BONSHO_HZ, 1, vel, { destination: dest(ctx), kind: "bonsho" });
      const oscs = ofKind(ctx, FakeOsc, from);
      expect(oscs.map((o) => o.frequency.value)).toEqual([BONSHO_HZ, BONSHO_HZ + 0.75]);
      for (const o of oscs) expect(o.started).toBe(3);
      const bufs = ofKind(ctx, FakeBufferSource, from);
      expect(bufs).toHaveLength(baked ? 1 : 0);
      if (baked) { expect(bufs[0].started).toBe(3); expect(bufs[0].buffer?.duration).toBeCloseTo(BONSHO_SEC, 9); }
      const hum = ofKind(ctx, FakeGain, from).find((g) => oscs[0].out.has(g)) as FakeGain;
      expect(hum.gain.at(3)).toBe(0);
      const tgt = hum.gain.events.find((e) => e.kind === "target") as { time: number; tau: number };
      expect(tgt.time).toBeCloseTo(3.02, 9);
      expect(tgt.tau).toBeCloseTo(22 / 6.908, 9);
      expect(hum.gain.at(3.018)).toBeGreaterThan(0.4);
      const [lp] = ofKind(ctx, FakeBiquad, from);
      expect(lp.frequency.value).toBe(1400);
      expect(v!.stopAt).toBeCloseTo(3 + 22 + 0.005, 9);
      expect(outOf(v).at(3.01)).toBeCloseTo(velocityGain(vel) * BONSHO_GAIN_SCALE, 9);
      expect(outOf(v).at(3 + 22 - 0.15)).toBeCloseTo(velocityGain(vel) * BONSHO_GAIN_SCALE, 9);
      expect(outOf(v).at(3 + 22)).toBe(0);
      expect(created(ctx, from).length).toBeLessThanOrEqual(7);
      const nodes = created(ctx, from);
      ctx.endAll();
      expect(ALL_DISCONNECTED(nodes)).toBe(true);
    }
    const ctx = new FakeContext(), bank = createStruckBronzeBank(asAc(ctx), 1);
    const long = bank.trigger(0, 110, 1, 1, { destination: dest(ctx), tailSec: 90 });   // < 120 Hz: a bonshō
    expect(long!.stopAt).toBeCloseTo(32.005, 9);
    expect(ofKind(ctx, FakeOsc)[1].frequency.value - ofKind(ctx, FakeOsc)[0].frequency.value).toBeCloseTo(0.75, 9);
    let from = ctx.nodes.length;
    bank.trigger(0, BONSHO_HZ * 4, 1, 1, { destination: dest(ctx), kind: "bonsho" });     // folded to D2
    expect(ofKind(ctx, FakeOsc, from)[0].frequency.value).toBeCloseTo(BONSHO_HZ, 9);
    // an explicit rin never becomes the Wreck Cove bonshō, however low it is asked to ring
    from = ctx.nodes.length;
    const rin = bank.trigger(0, 100, 1, 1, { destination: dest(ctx), kind: "rin" });
    expect(rin).not.toBeNull();
    expect(ofKind(ctx, FakeOsc, from).map((o) => o.frequency.value)).toEqual([100]);   // the rin's lone stand-in, no hum pair
    expect(rin!.stopAt).toBeLessThanOrEqual(RIN_MAX_SEC + 0.005 + 1e-9);
  });

  it("bonshō: placed in the scene through its own panner (out → panner → destination), released with the voice", () => {
    const ctx = new FakeContext(), bank = createStruckBronzeBank(asAc(ctx), 1);
    bank.bakeAllSync();
    const from = ctx.nodes.length;
    const v = bank.trigger(0, BONSHO_HZ, 22, 0.8, { destination: dest(ctx), kind: "bonsho", pan: -0.5 });
    const [pn] = ofKind(ctx, FakePanner, from);
    expect(pn).toBeDefined();
    expect(pn.pan.value).toBe(place({ pan: -0.5, distanceNorm: 0, f0Hz: BONSHO_HZ }).pan);     // the bass-pan law holds
    expect((v!.gain as unknown as FakeGain).out.has(pn)).toBe(true);
    expect(pn.out.has(ctx.destination)).toBe(true);
    expect(v!.nodes).toContain(pn as unknown as AudioNode);
    ctx.endAll();
    expect(pn.disconnects).toBeGreaterThan(0);
  });

  it("One Third: rising glass-bronze bloom (5 ascending pairs + −22 dB octave), 0 B PCM, cleaned up", () => {
    const ctx = new FakeContext(), v = triggerOneThird(asAc(ctx), 4, dest(ctx));
    const oscs = ctx.oscs();
    expect(ONE_THIRD_HZ).toBe(CLOCK_ONE_THIRD_HZ);
    expect(ONE_THIRD_HZ).toBe(5 * D4_HZ);
    expect(ONE_THIRD_HZ).toBeCloseTo(1468.3, 9);
    const expected = ONE_THIRD_BLOOM_HZ.flatMap((f, i) => [f, expect.closeTo(f + 0.6 + 0.05 * i, 9), expect.closeTo(2 * f, 9)]);
    expect(oscs.map((o) => o.frequency.value)).toEqual(expected);
    expect(ofKind(ctx, FakeBufferSource)).toHaveLength(0);
    const over = ofKind(ctx, FakeGain).find((g) => oscs[2].out.has(g)) as FakeGain;
    expect(20 * Math.log10(over.gain.value)).toBeCloseTo(-22, 6);
    expect(v!.stopAt).toBeCloseTo(4 + 7.6 + 0.005, 9);
    expect(outOf(v).at(4.01)).toBeCloseTo(ONE_THIRD_GAIN_SCALE, 9);
    ctx.endAll();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
    expect(triggerOneThird(asAc(ctx), 0, dest(ctx), { gain: 0 })).toBeNull();
  });
});

describe("warm bass", () => {
  it("is live (0 B PCM), centre-panned, HPF 42 Hz, with a falling pluck LP and a 5 s cap", () => {
    const ctx = new FakeContext(), f = SILK_D3_HZ / 2 * 9 / 8 * 2, vel = 0.7;   // E3
    const v = triggerWarmBass(asAc(ctx), 1, f, 0.5, vel, { destination: dest(ctx) });
    expect(ofKind(ctx, FakeBufferSource)).toHaveLength(0);
    const [osc] = ctx.oscs();
    expect(osc.frequency.value).toBe(f);
    expect(Array.from(ctx.waves[0].im.slice(1))).toEqual(Array.from(Float32Array.from(WARM_BASS_HARMONICS)));
    expect(WARM_BASS_HARMONICS.slice(0, 6)).toEqual([1, 0.45, 0.16, 0.06, 0.025, 0]);
    expect(WARM_BASS_GAIN_SCALE).toBe(0.095);
    expect(WARM_BASS_HPF_HZ).toBe(42);
    const [hp, lp] = ofKind(ctx, FakeBiquad);
    expect([hp.type, hp.frequency.value]).toEqual(["highpass", WARM_BASS_HPF_HZ]);
    expect(lp.frequency.at(1)).toBeCloseTo(Math.min(6 * f, 1400), 6);
    expect(lp.frequency.at(1 + 0.25)).toBeCloseTo(2.5 * f + (Math.min(6 * f, 1400) - 2.5 * f) * Math.exp(-1), 6);
    expect(ofKind(ctx, FakePanner)[0].pan.value).toBe(0);
    expect(v!.stopAt).toBeCloseTo(1 + 0.5 + 2 + 0.005, 9);
    expect(outOf(v).at(1.01)).toBeCloseTo(velocityGain(vel) * WARM_BASS_GAIN_SCALE, 9);
    expect(outOf(v).at(3.5)).toBe(0);
    expect(created(ctx, 0).length).toBeLessThanOrEqual(6);
    const env = ofKind(ctx, FakeGain).find((g) => osc.out.has(g)) as FakeGain;
    expect(env.gain.at(1.006)).toBeCloseTo(1, 9);
    expect(env.gain.at(1.906)).toBeCloseTo(Math.exp(-1), 6);              // τ 0.9 s
    osc.end();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
    expect(triggerWarmBass(asAc(ctx), 0, 100, 20, 1, { destination: dest(ctx) })!.stopAt).toBeCloseTo(5.005, 9);
  });

  it("crossfades drone roots over 450 ms, swells over the hold and fades the output in the last 80 ms", () => {
    const ctx = new FakeContext(), f = 110.1225;
    const opts = { destination: dest(ctx), mode: "drone" } as const;
    const v = triggerWarmBass(asAc(ctx), 1, f, 4, 1, opts);
    const [osc] = ctx.oscs(), env = [...osc.out][0] as FakeGain;
    expect(env.gain.at(1)).toBe(0);
    expect(env.gain.at(1.225)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(env.gain.at(1.45)).toBeCloseTo(1, 6);
    expect(env.gain.at(5)).toBe(1);
    expect(env.gain.at(5.45)).toBe(0);
    expect(outOf(v).at(5.42)).toBeCloseTo(WARM_BASS_GAIN_SCALE, 9);
    expect(outOf(v).at(5.46)).toBeCloseTo(WARM_BASS_GAIN_SCALE * 0.5, 9);
    expect(outOf(v).at(5.5)).toBe(0);
    expect(osc.stoppedAt).toBeCloseTo(5.505, 9);
    const swell = [...env.out][0] as FakeGain;
    const curve = swell.gain.events[0];
    expect(curve.kind === "curve" && curve.curve.length).toBe(32);
    expect(swell.gain.at(1)).toBeCloseTo(0.86, 6);
    expect(swell.gain.at(3)).toBeCloseTo(1, 3);
    expect(swell.gain.at(5)).toBeCloseTo(0.92, 6);
    const [hp, lp] = ofKind(ctx, FakeBiquad);
    expect(swell.out.has(hp)).toBe(true);
    expect(lp.frequency.value).toBeCloseTo(2.6 * f, 9);
    expect(lp.frequency.events).toHaveLength(0);
    expect(ofKind(ctx, FakePanner)[0].pan.value).toBe(0);
    triggerWarmBass(asAc(ctx), 5, 82.4, 8, 1, opts);
    const incoming = [...ctx.oscs()[1].out][0] as FakeGain;
    for (let i = 0; i <= 32; i++) {
      const t = 5 + 0.45 * i / 32;
      expect(env.gain.at(t) ** 2 + incoming.gain.at(t) ** 2).toBeCloseTo(1, 6);
    }
    ctx.endAll();
    expect(ALL_DISCONNECTED(created(ctx, 0))).toBe(true);
  });

  it("holds even a short drone for 500 ms and skips the extra swell below two seconds", () => {
    const ctx = new FakeContext();
    triggerWarmBass(asAc(ctx), 0, 440, 0.1, 1, { destination: dest(ctx), mode: "drone" });
    const [osc] = ctx.oscs(), env = [...osc.out][0] as FakeGain;
    const [hp, lp] = ofKind(ctx, FakeBiquad);
    expect(env.out.has(hp)).toBe(true);
    expect(env.gain.at(0.5)).toBe(1);
    expect(env.gain.at(0.95)).toBe(0);
    expect(osc.stoppedAt).toBeCloseTo(1.005, 9);
    expect(lp.frequency.value).toBe(900);
  });

  it("shares a cached wave shaped by sawari and the laptop lift across drones and plucks", () => {
    const ctx = new FakeContext(), f = 110.1225;
    triggerWarmBass(asAc(ctx), 0, f, 4, 1, { destination: dest(ctx), mode: "drone", sawari: 0.52, laptopLift: false });
    const h = warmBassHarmonics(0.5, false);
    expect(h[1]).toBe(0.32);
    expect(h[6]).toBeCloseTo(0.008 * 2, 12);
    expect(20 * Math.log10(warmBassHarmonics()[6])).toBeCloseTo(-42, 0);
    expect(Array.from(ctx.waves[0].im.slice(1))).toEqual(Array.from(Float32Array.from(h)));   // quantised to 0.1
    triggerWarmBass(asAc(ctx), 0, f, 1, 1, { destination: dest(ctx), sawari: 0.49, laptopLift: false });
    expect(ctx.waves).toHaveLength(1);                                        // same cache key
    triggerWarmBass(asAc(ctx), 0, f, 1, 1, { destination: dest(ctx) });
    expect(ctx.waves).toHaveLength(2);
    expect(triggerWarmBass(asAc(ctx), 0, f, 1, 0, { destination: dest(ctx) })).toBeNull();
    expect(triggerWarmBass(asAc(ctx), 0, Number.NaN, 1, 1, { destination: dest(ctx) })).toBeNull();
  });
});

describe("retracting a voice", () => {
  const make = (ctx: FakeContext, at: number): Array<[string, SynthVoice | null, FakeContext]> => {
    const to = asNode(ctx.destination), silk = createSilkPluckBank(asAc(ctx), 7), marimba = createWoodMarimbaBank(asAc(ctx)), bronze = createStruckBronzeBank(asAc(ctx), 7);
    for (const b of [silk, marimba, bronze]) b.bakeAllSync();
    return [
      ["silk", silk.trigger(at, 440, 2, 0.7, { destination: to }), ctx],
      ["marimba", marimba.trigger(at, 293.66, 2, 0.7, { destination: to }), ctx],
      ["rin", bronze.trigger(at, RIN_ROOTS[1]!, 1, 0.7, { destination: to, kind: "rin" }), ctx],
      ["bonsho", bronze.trigger(at, BONSHO_HZ, 22, 0.7, { destination: to, kind: "bonsho" }), ctx],
      ["one third", triggerOneThird(asAc(ctx), at, to), ctx],
    ];
  };
  const peak = (p: FakeParam, from: number, to: number) => { let m = 0; for (let t = from; t <= to; t += 0.001) m = Math.max(m, Math.abs(p.at(t))); return m; };

  it("before its onset is silent: the output gain never opens at the node's default 1", () => {
    for (const [name, v, ctx] of make(new FakeContext(), 2)) {
      expect(v, name).not.toBeNull();
      ctx.currentTime = 1.9;
      v!.stop(1.95);
      expect(peak(outOf(v!), 1.9, 2.2), name).toBe(0);
      ctx.currentTime = 0;
    }
  });

  it("while it sounds never jumps above the level it had", () => {
    for (const [name, v, ctx] of make(new FakeContext(), 0)) {
      ctx.currentTime = 0.5;
      const out = outOf(v!), level = Math.max(...[0.498, 0.499, 0.5].map((t) => Math.abs(out.at(t))));
      v!.stop(0.5);
      expect(peak(out, 0.5, 0.6), name).toBeLessThanOrEqual(level + 1e-9);
      expect(out.at(0.54), name).toBe(0);
      ctx.currentTime = 0;
    }
  });

  it("the baked bonshō hums on for its 22 s in the pool after its 1.1 s strike has ended", () => {
    const ctx = new FakeContext(), bronze = createStruckBronzeBank(asAc(ctx), 7);
    bronze.bakeAllSync();
    const pool = new VoicePool(() => ctx.currentTime);
    const v = bronze.trigger(1, BONSHO_HZ, 22, 0.7, { destination: asNode(ctx.destination), kind: "bonsho" })!;
    expect(admitLive(pool, v, "ceremonial", 3, 1)).toBe(v);
    const strike = ofKind(ctx, FakeBufferSource).at(-1)!, hum = ctx.oscs();
    ctx.currentTime = 2.2;
    strike.end();
    expect(pool.size).toBe(1);
    for (const o of hum) expect(o.disconnects).toBe(0);
    ctx.currentTime = 23.1;
    for (const o of hum) o.end();
    expect(pool.size).toBe(0);
    expect(hum.every((o) => o.disconnects > 0)).toBe(true);
  });
});
