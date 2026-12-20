import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { KINDLING_MAX_DELAY, KindlingSweep, kindlingLive, type KindlingGate } from "./kindling";
import { LAMP_SWEEP_BINS, LAMP_WAVE_SPREAD, lampRank, lampSweepBin, lampWaveUniforms, type LampWaveParams } from "./lamp-wave";

const LIVE: KindlingGate = { psiLit: true, psiStale: false, litLevel: 1, reduced: false, spread: LAMP_WAVE_SPREAD, period: 12 };
const bins = () => Array.from({ length: LAMP_SWEEP_BINS / 4 }, () => new THREE.Vector4(0, 0, 0, 0));
const delays = (v: THREE.Vector4[]) => v.flatMap((q) => [q.x, q.y, q.z, q.w]);
const TAU = Math.PI * 2;
const binAngle = (b: number) => ((b + 0.5) / LAMP_SWEEP_BINS) * TAU;

describe("the Kindling's honesty gate", () => {
  it("couples only a live, current, lit, sweeping beam under full motion", () => {
    expect(kindlingLive(LIVE)).toBe(true);
    expect(kindlingLive({ ...LIVE, psiLit: false })).toBe(false);
    expect(kindlingLive({ ...LIVE, psiStale: true })).toBe(false);
    expect(kindlingLive({ ...LIVE, litLevel: 0.3 })).toBe(false);
    expect(kindlingLive({ ...LIVE, reduced: true })).toBe(false);
    expect(kindlingLive({ ...LIVE, spread: 0 })).toBe(false);
    expect(kindlingLive({ ...LIVE, period: 0 })).toBe(false);
    expect(kindlingLive({ ...LIVE, period: Number.POSITIVE_INFINITY })).toBe(false);
    expect(kindlingLive({ ...LIVE, period: Number.NaN })).toBe(false);
  });
});

describe("KindlingSweep", () => {
  it("off the sweep every delay is zero: the honest radial (or inward) round, never a faked pass", () => {
    const out = bins();
    out[3].set(0.05, 0.05, 0.05, 0.05);
    const k = new KindlingSweep(out);
    k.update(0.55, 1, 1 / 60, false, LAMP_WAVE_SPREAD, 12);
    expect(k.active).toBe(false);
    expect(delays(out).every((d) => d === 0)).toBe(true);
    // a non-finite heading is no sweep either
    k.update(0.6, Number.NaN, 1 / 60, true, LAMP_WAVE_SPREAD, 12);
    expect(delays(out).every((d) => d === 0)).toBe(true);
  });

  it("the first live frame starts every bin current (no backlog of invented passes)", () => {
    const out = bins();
    const k = new KindlingSweep(out);
    k.update(0.5, 0.2, 1 / 60, true, LAMP_WAVE_SPREAD, 12);
    expect(k.active).toBe(true);
    expect(delays(out).every((d) => d === 0)).toBe(true);
  });

  it("a bin waits on the glow since the beam last crossed it, swept bins catch up, delays capped", () => {
    const out = bins();
    const k = new KindlingSweep(out);
    const period = 12, w = TAU / period, dt = 1 / 60;
    let a = binAngle(0), g = 0.5;
    k.update(g, a, dt, true, LAMP_WAVE_SPREAD, period);
    // half a revolution of dusk: the glow rises while the beam sweeps bins 0 … 15
    for (let f = 0; f < period / 2 / dt; f++) {
      a += w * dt; g += 0.0004;
      k.update(g, a, dt, true, LAMP_WAVE_SPREAD, period);
    }
    const d = delays(out);
    const here = lampSweepBin(Math.cos(a), Math.sin(a), 0, 0);
    expect(d[here]).toBe(0);                                  // the beam is here now: no wait (exactly)
    const behind = (here + LAMP_SWEEP_BINS / 2 + 2) % LAMP_SWEEP_BINS;
    expect(d[behind]).toBeGreaterThan(0);                     // ahead of the beam: still waiting on its pass
    for (const v of d) expect(Math.abs(v)).toBeLessThanOrEqual(KINDLING_MAX_DELAY + 1e-7);
    // the bins the beam passed earliest wait the longest of the swept ones, the just-swept ones least
    const early = 1, late = (here - 1 + LAMP_SWEEP_BINS) % LAMP_SWEEP_BINS;
    expect(d[early]).toBeGreaterThan(d[late]);
  });

  it("the beam's turn order kindles the lamps: a lamp just swept lights before one the beam has yet to reach", () => {
    const saved = { s: delays(lampWaveUniforms.uLampSweep.value) };
    const P: LampWaveParams = { x: 0, z: 0, footY: 0, rMin: 20, rMax: 600, hTop: 90, spread: LAMP_WAVE_SPREAD, fromEdge: 0 };
    const k = new KindlingSweep();
    try {
      const period = 12, dt = 1 / 30, w = TAU / period;
      let a = 0, g = 0.5;
      k.update(g, a, dt, true, LAMP_WAVE_SPREAD, period);
      for (let f = 0; f < 0.4 * period / dt; f++) { a += w * dt; g += 0.0002; k.update(g, a, dt, true, LAMP_WAVE_SPREAD, period); }
      // two lamps at the same radius: one the beam just passed, one diametrically ahead of it
      const r = 200;
      const swept = lampRank(r * Math.cos(a - 0.15), 3, r * Math.sin(a - 0.15), 0, P);
      const waiting = lampRank(r * Math.cos(a + Math.PI * 0.8), 3, r * Math.sin(a + Math.PI * 0.8), 0, P);
      expect(swept).toBeLessThan(waiting);
      // inside the tower bracket the sweep never reorders the Pharos's own windows
      expect(lampRank(3, 50, 3, 0, P)).toBeLessThanOrEqual(0.06);
    } finally {
      k.update(0, 0, 0, false, 0, 0);
      lampWaveUniforms.uLampSweep.value.forEach((q, i) => q.set(saved.s[i * 4], saved.s[i * 4 + 1], saved.s[i * 4 + 2], saved.s[i * 4 + 3]));
    }
  });

  it("a still beam or a revolution in one frame leaves nothing waiting; going off-line zeroes it", () => {
    const out = bins();
    const k = new KindlingSweep(out);
    k.update(0.5, 0, 1 / 60, true, LAMP_WAVE_SPREAD, 12);
    k.update(0.52, 0.3, 1 / 60, true, LAMP_WAVE_SPREAD, 12);
    k.update(0.55, 0.3, 1 / 60, true, LAMP_WAVE_SPREAD, 12);   // held: rest
    expect(delays(out).every((d) => d === 0)).toBe(true);
    k.update(0.55, 0.4, 1 / 60, true, LAMP_WAVE_SPREAD, 12);
    k.update(0.6, 0.6, 13, true, LAMP_WAVE_SPREAD, 12);      // a stall past a whole revolution
    expect(delays(out).every((d) => d === 0)).toBe(true);
    k.update(0.6, 0.7, 1 / 60, true, LAMP_WAVE_SPREAD, 12);
    k.update(0.7, 0.8, 1 / 60, true, LAMP_WAVE_SPREAD, 12);
    expect(delays(out).some((d) => d !== 0)).toBe(true);
    k.update(0.7, 0.85, 1 / 60, false, LAMP_WAVE_SPREAD, 12);
    expect(k.active).toBe(false);
    expect(delays(out).every((d) => d === 0)).toBe(true);
  });

  it("runs backwards at dawn (glow falling): lamps not yet swept wait to go out", () => {
    const out = bins();
    const k = new KindlingSweep(out);
    let a = 0, g = 0.9;
    k.update(g, a, 1 / 60, true, LAMP_WAVE_SPREAD, 12);
    for (let f = 0; f < 300; f++) { a += 0.01; g -= 0.0005; k.update(g, a, 1 / 60, true, LAMP_WAVE_SPREAD, 12); }
    expect(Math.min(...delays(out))).toBeLessThan(0);
  });

  it("allocates nothing per frame (the delays are written in place)", () => {
    const out = bins();
    const refs = out.slice();
    const k = new KindlingSweep(out);
    for (let f = 0; f < 50; f++) k.update(0.5 + f * 0.001, f * 0.02, 1 / 60, true, LAMP_WAVE_SPREAD, 12);
    expect(out.every((q, i) => q === refs[i])).toBe(true);
  });
});
