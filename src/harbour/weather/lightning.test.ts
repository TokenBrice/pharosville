import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { boltIntensity, buildBolt, fenceBolts, Lightning, PHAROS_CLEAR_DEG, strikeTh, WOODBLOCK_BOLT_K_MAX, type LightningFrame } from "./lightning";
import { WOODBLOCK_SKY_FRAG } from "../sky/woodblock-sky";
import { RAIN_FLASH_LIFT } from "./precip";

function rng(seed: number): () => number {
  let s = seed | 0;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

describe("E24 safe strikes: lightning never seems to hit the Pharos", () => {
  it("places every strike outside the projected Pharos ±4° from one sample (no reroll), inside the view", () => {
    const R = rng(11);
    for (const span of [4, 8, 17, 25, 30]) for (let i = 0; i < 2000; i++) {
      const avoid = (R() * 2 - 1) * (span + 6), th = strikeTh(R(), span, avoid);
      expect(Math.abs(th - avoid)).toBeGreaterThanOrEqual(PHAROS_CLEAR_DEG - 1e-9);
      if (2 * span - (Math.min(span, avoid + PHAROS_CLEAR_DEG) - Math.max(-span, avoid - PHAROS_CLEAR_DEG)) > 1e-6) {
        expect(th).toBeGreaterThanOrEqual(-span - 1e-9);
        expect(th).toBeLessThanOrEqual(span + 1e-9);
      }
    }
    // without a hero in view the old uniform spread is kept
    expect(strikeTh(0, 20, null)).toBe(-20);
    expect(strikeTh(0.5, 20, null)).toBe(0);
  });

  it("keeps the whole bolt (forks and crawlers) clear of the hero", () => {
    const R = rng(5);
    for (let i = 0; i < 300; i++) {
      const avoid = (R() * 2 - 1) * 20, th = strikeTh(R(), 25, avoid);
      const bolts = buildBolt(0, th, 2 + R() * 6, R);
      fenceBolts(bolts, avoid, th);
      for (const b of bolts) for (const p of b.pts) expect(Math.abs(p[0] - avoid)).toBeGreaterThanOrEqual(PHAROS_CLEAR_DEG - 1e-9);
    }
  });

  it("keeps the photosensitivity limits: at most two flashes a second, none under reduced motion", () => {
    const frame = (suppressed: boolean): LightningFrame => ({
      dt: 1 / 60, rate: 60, strikeKm: [2, 18], suppressed, camera: new THREE.PerspectiveCamera(), horizon: 1500,
      halfFovDeg: 25, bandTopDeg: 5, fwdAz: 0, night: 1, avoidTh: -8,
    });
    for (const suppressed of [false, true]) {
      const l = new Lightning();
      let last = 0, rising = 0;
      const perSecond: number[] = [];
      for (let i = 0; i < 60 * 60; i++) {
        l.update(frame(suppressed));
        if (l.flash > 0.3 && last <= 0.3) rising++;
        last = l.flash;
        if (i % 60 === 59) { perSecond.push(rising); rising = 0; }
        if (suppressed) expect(l.flash).toBe(0);
      }
      expect(Math.max(...perSecond)).toBeLessThanOrEqual(2);
      l.dispose();
    }
  });

  it("lifts the falling drops by 1.2 in a flash (was 2.2): the strike flashes, not every drop", () => {
    expect(RAIN_FLASH_LIFT).toBe(1.2);
  });
});

describe("Decision #8: one synchronized strike on the woodblock press", () => {
  it("leaves the mesh as the only bolt: the dome paints no fissure, only the deck glow on the same flash", () => {
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/float bolt\b|float jag\b/);
    expect(WOODBLOCK_SKY_FRAG).toMatch(/0\.25 \* exp\(-abs\(da\) \* 6\.0\) \+ 0\.3 \* back\) \* uWeather\.z/);
  });

  it("caps the bolt's HDR on v3 only", () => {
    expect(boltIntensity(1.2, 1)).toBeCloseTo(1.2 * 8, 12);
    expect(boltIntensity(1.2, 1, true)).toBe(WOODBLOCK_BOLT_K_MAX);
    expect(boltIntensity(0.1, 0, true)).toBeCloseTo(0.5, 12);
    expect(WOODBLOCK_BOLT_K_MAX * 3.4).toBeLessThan(6);
  });
});

describe("P3-03 WCAG 2.3.1 Three Flashes or Below Threshold", () => {
  /** General flashes (a rise then a fall of at least `delta` of the full flash), as onset times (s). */
  function flashes(series: number[], dt: number, delta = 0.1): number[] {
    const out: number[] = [];
    let high = false, lo = series[0] ?? 0, hi = lo;
    series.forEach((v, i) => {
      if (!high) { lo = Math.min(lo, v); if (v - lo >= delta) { out.push(i * dt); high = true; hi = v; } }
      else { hi = Math.max(hi, v); if (hi - v >= delta) { high = false; lo = v; } }
    });
    return out;
  }
  const maxInAnySecond = (t: number[]) => t.reduce((m, a, i) => Math.max(m, t.filter((b, j) => j >= i && b - a < 1).length), 0);
  const frame = (dt: number, o: Partial<LightningFrame> = {}): LightningFrame => ({
    dt, rate: 7.5, strikeKm: [2.5, 9], suppressed: false, camera: new THREE.PerspectiveCamera(), horizon: 1500,
    halfFovDeg: 25, bandTopDeg: 5, fwdAz: 0, night: 1, avoidTh: -8, woodblock: true, ...o,
  });

  it("never flashes more than three (by design two) times in any sliding second at DANGER, at any frame rate", () => {
    for (const fps of [30, 60, 144]) for (const o of [{}, { rate: 60 }, { backlightTh: 2 }, { night: 0 }] as Partial<LightningFrame>[]) {
      const l = new Lightning();
      l.forced = true;
      const dt = 1 / fps, series: number[] = [];
      for (let i = 0; i < fps * 240; i++) { l.update(frame(dt, o)); series.push(l.flash); }
      const t = flashes(series, dt);
      expect(t.length, `${fps} fps ${JSON.stringify(o)}`).toBeGreaterThan(10);
      expect(maxInAnySecond(t), `${fps} fps ${JSON.stringify(o)}`).toBeLessThanOrEqual(2);
      // strikes keep their floor: a new main stroke at least 3.5 s after the last
      const strikes = t.filter((a, i) => i === 0 || a - t[i - 1] > 0.5);
      for (let i = 1; i < strikes.length; i++) expect(strikes[i] - strikes[i - 1]).toBeGreaterThanOrEqual(3.4);
      l.dispose();
    }
  });

  it("bounds the flash under DANGER (never past 1) and prints none under reduced motion", () => {
    const l = new Lightning();
    l.forced = true;
    let peak = 0;
    for (let i = 0; i < 60 * 120; i++) { l.update(frame(1 / 60)); peak = Math.max(peak, l.flash); expect(l.flash).toBeGreaterThanOrEqual(0); }
    expect(peak).toBeGreaterThan(0.3);
    expect(peak).toBeLessThanOrEqual(1);
    const r = new Lightning();
    r.forced = true;
    for (let i = 0; i < 60 * 120; i++) {
      r.update(frame(1 / 60, { suppressed: true, rate: 60 }));
      expect(r.flash).toBe(0);
      expect(r.mesh.visible).toBe(false);
    }
    // reduced motion arriving mid-strike: no new flash starts and the afterglow only decays
    l.strikeNow();
    l.update(frame(1 / 60));
    let last = l.flash;
    const series: number[] = [];
    for (let i = 0; i < 60 * 30; i++) {
      l.update(frame(1 / 60, { suppressed: true, rate: 60 }));
      expect(l.flash).toBeLessThanOrEqual(last + 1e-12);
      last = l.flash;
      series.push(l.flash);
    }
    expect(flashes(series, 1 / 60)).toEqual([]);
    expect(last).toBeLessThan(1e-6);
    l.dispose(); r.dispose();
  });
});
