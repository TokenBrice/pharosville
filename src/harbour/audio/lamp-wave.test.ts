import { describe, expect, it } from "vitest";
import {
  LAMP_ARRIVE_WIDTH as LIGHTS_LAMP_ARRIVE_WIDTH,
  LAMP_WAVE_SPREAD as LIGHTS_LAMP_WAVE_SPREAD,
  LAMP_WAVE_START as LIGHTS_LAMP_WAVE_START,
  lampJitter,
  lampRank,
  lampSweepBin,
  lampSweepDelay,
  lampWaveUniforms,
} from "../lights/lamp-wave";
import {
  buildLampAnchors, computeLampJitter, computeLampRank, LAMP_ARRIVE_WIDTH, LAMP_WAVE_HZ, LAMP_WAVE_SPREAD,
  LAMP_WAVE_START, LampWaveTracker, MIN_ARRIVE_GAP_SEC, MIN_WALL_GAP_SEC, type LampAnchor, type LampWaveParams,
} from "./lamp-wave";

const wave = (o: Partial<LampWaveParams> = {}): LampWaveParams => ({
  x: 0, z: 0, footY: 0, rMin: 20, rMax: 400, hTop: 92, spread: 0.4, fromEdge: 0, ...o,
});
const anchors = (ranks: readonly number[], span = 10): LampAnchor[] =>
  ranks.map((rank, i) => ({ id: `a${i}`, x: i * span, y: 10, z: 0, rank }));
const panOf = (x: number, _z: number) => Math.max(-1, Math.min(1, x / 100));

describe("lamp-wave: pure CPU mirror and anchors", () => {
  it("uses the exact 3-limit D–G–A–D'–A' lattice with zero F/F♯", () => {
    expect(LAMP_WAVE_HZ).toEqual([293.66, (293.66 * 4) / 3, (293.66 * 3) / 2, 587.32, (587.32 * 3) / 2]);
  });

  it("pins lamp-wave timing constants against lights/lamp-wave", () => {
    expect(LAMP_WAVE_START).toBe(LIGHTS_LAMP_WAVE_START);
    expect(LAMP_WAVE_SPREAD).toBe(LIGHTS_LAMP_WAVE_SPREAD);
    expect(LAMP_ARRIVE_WIDTH).toBe(LIGHTS_LAMP_ARRIVE_WIDTH);
  });

  it("mirrors lights/lamp-wave's jitter and rank math exactly, including fromEdge", () => {
    for (const fromEdge of [0, 0.35, 1]) {
      const w = wave({ fromEdge, x: 15, z: -25, footY: 3 });
      for (const [x, y, z] of [[0, 82, 0], [15, 50, -25], [120, 5, 40], [500, 0, -300]]) {
        const j = computeLampJitter(x, z);
        expect(j).toBeCloseTo(lampJitter(x, z), 12);
        expect(computeLampRank(x, y, z, j, w)).toBeCloseTo(lampRank(x, y, z, j, w), 12);
      }
    }
  });

  it("builds 8–12 deduped, ranked anchors from the Pharos, monument plazas and civic beacons", () => {
    const layout = {
      pharos: { position: [0, 0, 0] as const },
      archipelago: {
        portMonuments: Array.from({ length: 7 }, (_, i) => ({
          id: `m${i}`, slug: `s${i}`, position: [(i + 1) * 80, 4, (i % 2) * 40] as [number, number, number],
        })),
      },
      civic: [
        { kind: "mint", position: [100, 0, 20] as [number, number, number] },
        { kind: "burn", position: [-100, 0, 20] as [number, number, number] },
        { kind: "shipyard", position: [50, 0, -80] as [number, number, number] },
        { kind: "mint", position: [100, 0, 20] as [number, number, number] },   // duplicate id and place
      ],
    };
    const w = wave();
    const list = buildLampAnchors(layout, w);
    expect(list.length).toBeGreaterThanOrEqual(8);
    expect(list.length).toBeLessThanOrEqual(12);
    expect(new Set(list.map((a) => a.id)).size).toBe(list.length);
    for (const a of list) {
      expect(a.rank).toBeGreaterThanOrEqual(0);
      expect(a.rank).toBeLessThanOrEqual(1);
      expect(a.rank).toBeCloseTo(computeLampRank(a.x, a.y, a.z, computeLampJitter(a.x, a.z), w), 12);
    }
    const edge = buildLampAnchors(layout, wave({ fromEdge: 1 }));
    const pharos = (xs: LampAnchor[]) => xs.find((a) => a.id === "pharos")!.rank!;
    expect(pharos(list)).toBeLessThan(0.1);
    expect(pharos(edge)).toBeGreaterThan(0.9);
  });
});

describe("lamp-wave: the Dusk/Dawn tracker", () => {
  it("never dumps chimes on the first poll at night, and reset() re-seeds cleanly", () => {
    const t = new LampWaveTracker();
    const night = { nowSec: 5, windowGlow: 1, lampArrive: 1, wave: wave(), reduced: false, anchors: anchors([0.2, 0.6]), panOf };
    expect(t.step(night)).toEqual([]);
    expect(t.step({ ...night, nowSec: 5.25 })).toEqual([]);
    t.reset();
    expect(t.step(night)).toEqual([]);
    expect(t.step({ ...night, nowSec: 5.25 })).toEqual([]);
  });

  it("punctuates dusk and dawn crossings one at a time with a 2.5 s cooldown and alternating D–G–A", () => {
    const t = new LampWaveTracker();
    const w = wave();
    const list = anchors([0, 0.25, 0.5, 0.75, 1]);
    const at = (nowSec: number, windowGlow: number) => ({ nowSec, windowGlow, lampArrive: 1, wave: w, reduced: false, anchors: list, panOf });
    expect(t.step(at(10, 0.44))).toEqual([]);
    const first = t.step(at(10.5, 0.56));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ kind: "wall", freqHz: LAMP_WAVE_HZ[0], atOffsetSec: 0, pan: 0 });
    expect(first[0]!.vel).toBeGreaterThanOrEqual(0.22);
    expect(first[0]!.vel).toBeLessThanOrEqual(0.32);
    // another threshold is crossed 0.5 s later: suppressed by the 2.5 s cooldown
    expect(t.step(at(11, 0.7))).toEqual([]);
    const second = t.step(at(13, 0.8));
    expect(second).toHaveLength(1);
    expect(second[0]!.freqHz).toBeCloseTo(LAMP_WAVE_HZ[1], 8);
    expect(13 - 10.5).toBeGreaterThanOrEqual(MIN_WALL_GAP_SEC);
    const third = t.step(at(15.6, 0.9));
    expect(third).toHaveLength(1);
    expect(third[0]!.freqHz).toBeCloseTo(LAMP_WAVE_HZ[2], 8);

    // dawn: falling below the top threshold picks the far/edge rank first, never the Pharos
    const d = new LampWaveTracker();
    expect(d.step(at(20, 0.9))).toEqual([]);
    const dawn = d.step(at(30, 0.44));
    expect(dawn).toHaveLength(1);
    expect(dawn[0]).toMatchObject({ kind: "wall", freqHz: LAMP_WAVE_HZ[0], pan: panOf(40, 0) });
  });

  it("emits nothing for the wall when spread is zero", () => {
    const t = new LampWaveTracker();
    const at = (nowSec: number, windowGlow: number) => ({ nowSec, windowGlow, lampArrive: 1, wave: wave({ spread: 0 }), reduced: false, anchors: anchors([0, 0.5, 1]), panOf });
    expect(t.step(at(0, 0.2))).toEqual([]);
    expect(t.step(at(4, 0.95))).toEqual([]);
  });

  it("staggered arrival cascade ascends D4→A5 outward and descends A5→D4 from the edge", () => {
    const t = new LampWaveTracker();
    const list = anchors([0.1, 0.3, 0.5, 0.7, 0.9, 1]);
    const st = (nowSec: number, lampArrive: number) => ({ nowSec, windowGlow: 0.9, lampArrive, wave: wave(), reduced: false, anchors: list, panOf });
    expect(t.step(st(0, 0))).toEqual([]);
    const out = t.step(st(0.25, 1));
    expect(out).toHaveLength(6);
    expect(out.every((e) => e.kind === "arrive")).toBe(true);
    expect(out[0]!.atOffsetSec).toBe(0);
    for (let i = 1; i < out.length; i++) {
      expect(out[i]!.atOffsetSec - out[i - 1]!.atOffsetSec).toBeGreaterThanOrEqual(MIN_ARRIVE_GAP_SEC - 1e-9);
      expect(out[i]!.freqHz).toBeGreaterThanOrEqual(out[i - 1]!.freqHz);
    }
    expect(out.map((e) => e.freqHz).slice(0, 5)).toEqual([LAMP_WAVE_HZ[0], LAMP_WAVE_HZ[1], LAMP_WAVE_HZ[2], LAMP_WAVE_HZ[3], LAMP_WAVE_HZ[4]]);
    for (const e of out) {
      expect(e.vel).toBeGreaterThanOrEqual(0.24);
      expect(e.vel).toBeLessThanOrEqual(0.36);
      expect(e.pan).toBeGreaterThanOrEqual(-1);
      expect(e.pan).toBeLessThanOrEqual(1);
    }

    // fromEdge >= 0.5 reverses the motif inward
    const edge = new LampWaveTracker();
    const es = (nowSec: number, lampArrive: number) => ({ nowSec, windowGlow: 0.9, lampArrive, wave: wave({ fromEdge: 1 }), reduced: false, anchors: list, panOf });
    expect(edge.step(es(0, 0))).toEqual([]);
    const inward = edge.step(es(0.25, 1));
    expect(inward.map((e) => e.freqHz).slice(0, 5)).toEqual([LAMP_WAVE_HZ[4], LAMP_WAVE_HZ[3], LAMP_WAVE_HZ[2], LAMP_WAVE_HZ[1], LAMP_WAVE_HZ[0]]);
    for (let i = 1; i < inward.length; i++) expect(inward[i]!.freqHz).toBeLessThanOrEqual(inward[i - 1]!.freqHz);
  });

  it("mid-dusk (glow 0.45..0.85) the arrival chimes only anchors the clock's glow has already lit", () => {
    const list = anchors([0.1, 0.3, 0.5, 0.7, 0.9]);
    const sweep = (windowGlow: number, w = wave()) => {
      const t = new LampWaveTracker();
      const st = (nowSec: number, lampArrive: number) => ({ nowSec, windowGlow, lampArrive, wave: w, reduced: false, anchors: list, panOf });
      t.step(st(0, 0));
      return t.step(st(0.25, 1)).filter((e) => e.kind === "arrive");
    };
    // 0.45 + 0.4 r ≤ 0.6 → only ranks ≤ 0.375 are lit
    expect(sweep(0.6).map((e) => e.pan)).toEqual([panOf(0, 0), panOf(10, 0)]);
    expect(sweep(LAMP_WAVE_START)).toHaveLength(0);
    expect(sweep(0.85)).toHaveLength(5);
    expect(sweep(0.6, wave({ spread: 0 }))).toHaveLength(5);                  // no spread: every lamp is lit at once
  });

  it("caps an arrival sweep at 8 notes and keeps 0.18 s spacing across consecutive polls", () => {
    const t = new LampWaveTracker();
    const list = anchors([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]);
    const st = (nowSec: number, lampArrive: number) => ({ nowSec, windowGlow: 0.9, lampArrive, wave: wave(), reduced: false, anchors: list, panOf });
    expect(t.step(st(0, 0))).toEqual([]);
    const big = t.step(st(0.25, 1));
    expect(big).toHaveLength(8);
    expect(big.at(-1)!.atOffsetSec).toBeCloseTo(7 * MIN_ARRIVE_GAP_SEC, 9);

    const split = new LampWaveTracker();
    expect(split.step(st(0, 0))).toEqual([]);
    const first = split.step(st(0.25, 0.5));
    const second = split.step(st(0.5, 1));
    expect(first.length + second.length).toBeLessThanOrEqual(11);
    const absolutes = [
      ...first.map((e) => 0.25 + e.atOffsetSec),
      ...second.map((e) => 0.5 + e.atOffsetSec),
    ];
    for (let i = 1; i < absolutes.length; i++) expect(absolutes[i]! - absolutes[i - 1]!).toBeGreaterThanOrEqual(MIN_ARRIVE_GAP_SEC - 1e-9);
  });

  it("under reduced motion emits only single soft D–A dyads at 0.45 and at arrival 0.5", () => {
    const t = new LampWaveTracker();
    const list = anchors([0, 0.2, 0.4, 0.6, 0.8, 1]);
    const st = (nowSec: number, windowGlow: number, lampArrive: number) => ({ nowSec, windowGlow, lampArrive, wave: wave(), reduced: true, anchors: list, panOf });
    expect(t.step(st(0, 0.4, 0.4))).toEqual([]);
    const wall = t.step(st(1, 0.46, 0.4));
    expect(wall).toHaveLength(2);
    expect(wall.map((e) => e.kind)).toEqual(["wall", "wall"]);
    expect(wall.map((e) => e.freqHz)).toEqual([LAMP_WAVE_HZ[0], LAMP_WAVE_HZ[2]]);
    expect(wall.every((e) => e.pan === 0)).toBe(true);
    expect(wall.every((e) => e.vel <= 0.24)).toBe(true);
    expect(t.step(st(1.5, 0.8, 0.49))).toEqual([]);
    const arrive = t.step(st(2, 0.8, 0.5));
    expect(arrive).toHaveLength(2);
    expect(arrive.map((e) => e.kind)).toEqual(["arrive", "arrive"]);
    expect(arrive[0]!.freqHz).toBe(293.66);
    expect(arrive[1]!.freqHz).toBeCloseTo(440.49, 5);
    expect(arrive.every((e) => e.pan === 0)).toBe(true);
    expect(t.step(st(2.5, 0.8, 1))).toEqual([]);
    // below LAMP_WAVE_START the arrival beat stays silent
    const day = new LampWaveTracker();
    expect(day.step(st(0, 0.2, 0))).toEqual([]);
    expect(day.step(st(1, 0.2, 1))).toEqual([]);
    expect(LAMP_WAVE_START).toBe(0.45);
  });
});

describe("lamp-wave: the Kindling's sweep", () => {
  const swept = (fn: () => void) => {
    const bins = lampWaveUniforms.uLampSweep.value, kept = bins.map((v) => v.clone());
    bins.forEach((v, i) => v.set(0.02 * i, 0.02 * i + 0.005, 0.02 * i + 0.01, 0.25));
    try { fn(); } finally { bins.forEach((v, i) => v.copy(kept[i]!)); }
  };

  it("chimes a lamp when its light catches: the beam's rank delay counts, except inside the tower's bracket", () => {
    swept(() => {
      const w = wave(), sweepDelay = (x: number, z: number) => lampSweepDelay(lampSweepBin(x, z, w.x, w.z));
      // one lamp per bearing: the chime must come with the poll in which the lamp's own (delayed) threshold passes
      for (const [x, z] of [[100, 0], [60, 90], [-120, 30], [-40, -200], [5, 5]] as const) {
        const rank = 0.3, delay = Math.hypot(x, z) < w.rMin ? 0 : sweepDelay(x, z);
        const lit = LAMP_WAVE_START + (rank + delay) * w.spread;
        const t = new LampWaveTracker(), list: LampAnchor[] = [{ id: "a", x, y: 5, z, rank }];
        const at = (nowSec: number, windowGlow: number) => t.step({ nowSec, windowGlow, lampArrive: 1, wave: w, reduced: false, anchors: list, panOf, sweepDelay });
        at(0, 0.4);
        expect(at(10, lit - 0.002), `${x},${z}`).toEqual([]);
        expect(at(20, lit + 0.002), `${x},${z}`).toHaveLength(1);
      }
      expect(sweepDelay(-1, 100)).toBeGreaterThan(0);
    });
  });
});
