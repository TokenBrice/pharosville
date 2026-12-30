import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  BOLT_FRAG, BOLT_FRAG_WOODBLOCK, BOLT_VERT, boltIntensity, buildBolt, fenceBolts, Lightning, PHAROS_CLEAR_DEG, strikeTh, WOODBLOCK_BOLT_K_MAX, WOODBLOCK_FISSURE,
  type LightningFrame,
} from "./lightning";
import { compileGlslBatch, GLSLANG } from "../test-support/glslang";
import { WOODBLOCK_SKY_FRAG } from "../sky/woodblock-sky";
import { RAIN_FLASH_LIFT } from "./precip";

const CAM = new THREE.PerspectiveCamera();

function rng(seed: number): () => number {
  let s = seed | 0;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

describe("E24 safe strikes: lightning never seems to hit the Pharos", () => {
  it("places every strike outside the projected Pharos ±4° from one sample (no reroll), inside the view", () => {
    const R = rng(11);
    let minClear = Infinity, minClearAt = "", maxOverrun = -Infinity, maxOverrunAt = "";
    for (const span of [4, 8, 17, 25, 30]) for (let i = 0; i < 2000; i++) {
      const avoid = (R() * 2 - 1) * (span + 6), th = strikeTh(R(), span, avoid);
      const clear = Math.abs(th - avoid);
      if (!Number.isNaN(minClear) && !(clear >= minClear)) { minClear = clear; minClearAt = `span=${span} i=${i}`; }
      if (2 * span - (Math.min(span, avoid + PHAROS_CLEAR_DEG) - Math.max(-span, avoid - PHAROS_CLEAR_DEG)) > 1e-6) {
        const overrun = Math.abs(th) - span;
        if (!Number.isNaN(maxOverrun) && !(overrun <= maxOverrun)) { maxOverrun = overrun; maxOverrunAt = `span=${span} i=${i} th=${th}`; }
      }
    }
    expect(minClear, minClearAt).toBeGreaterThanOrEqual(PHAROS_CLEAR_DEG - 1e-9);
    expect(maxOverrun, maxOverrunAt).toBeLessThanOrEqual(1e-9);
    // without a hero in view the old uniform spread is kept
    expect(strikeTh(0, 20, null)).toBe(-20);
    expect(strikeTh(0.5, 20, null)).toBe(0);
  });

  it("keeps the whole bolt (forks and crawlers) clear of the hero", () => {
    const R = rng(5);
    let minBoltClear = Infinity, minBoltAt = "";
    for (let i = 0; i < 300; i++) {
      const avoid = (R() * 2 - 1) * 20, th = strikeTh(R(), 25, avoid);
      const bolts = buildBolt(0, th, 2 + R() * 6, R);
      fenceBolts(bolts, avoid, th);
      for (let bi = 0; bi < bolts.length; bi++) for (let pi = 0; pi < bolts[bi].pts.length; pi++) {
        const clear = Math.abs(bolts[bi].pts[pi][0] - avoid);
        if (!Number.isNaN(minBoltClear) && !(clear >= minBoltClear)) { minBoltClear = clear; minBoltAt = `i=${i} bolt=${bi} pt=${pi}`; }
      }
    }
    expect(minBoltClear, minBoltAt).toBeGreaterThanOrEqual(PHAROS_CLEAR_DEG - 1e-9);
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

  it("cuts the v3 bolt as a woodblock fissure: a razor core and flat stepped halo / corona, never a Gaussian glow", () => {
    expect(BOLT_FRAG_WOODBLOCK).not.toMatch(/exp\(/);
    expect(BOLT_FRAG_WOODBLOCK).toContain("float aa = max(fwidth(vAcross), 1e-3);");
    // the derivative is taken before the discard (uniform control flow)
    expect(BOLT_FRAG_WOODBLOCK.indexOf("fwidth(vAcross)")).toBeLessThan(BOLT_FRAG_WOODBLOCK.indexOf("discard"));
    expect(WOODBLOCK_FISSURE.core).toBeLessThan(WOODBLOCK_FISSURE.halo);
    expect(WOODBLOCK_FISSURE.halo).toBeLessThan(WOODBLOCK_FISSURE.corona);
    expect(WOODBLOCK_FISSURE.coronaK).toBeLessThan(WOODBLOCK_FISSURE.haloK);
    // the peak is the same capped uBoltK × the core's 3.4: WOODBLOCK_BOLT_K_MAX still bounds it
    expect(BOLT_FRAG_WOODBLOCK).toContain("core * 3.4");
    expect(BOLT_FRAG).toContain("exp(-a * a * 95.0)");   // v2 untouched
    const wb = new Lightning(true), v2 = new Lightning();
    expect((wb.mesh.material as THREE.ShaderMaterial).fragmentShader).toBe(BOLT_FRAG_WOODBLOCK);
    expect((v2.mesh.material as THREE.ShaderMaterial).fragmentShader).toBe(BOLT_FRAG);
    wb.dispose(); v2.dispose();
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
    dt, rate: 7.5, strikeKm: [2.5, 9], suppressed: false, camera: CAM, horizon: 1500,
    halfFovDeg: 25, bandTopDeg: 5, fwdAz: 0, night: 1, avoidTh: -8, woodblock: true, ...o,
  });

  it("never flashes more than three (by design two) times in any sliding second at DANGER, at any frame rate", () => {
    for (const fps of [30, 60, 144]) for (const o of [{}, { rate: 60 }, { backlightTh: 2 }, { night: 0 }] as Partial<LightningFrame>[]) {
      const l = new Lightning();
      l.forced = true;
      const dt = 1 / fps, f = frame(dt, o), series: number[] = [];
      for (let i = 0; i < fps * 240; i++) { l.update(f); series.push(l.flash); }
      const t = flashes(series, dt);
      expect(t.length, `${fps} fps ${JSON.stringify(o)}`).toBeGreaterThan(10);
      expect(maxInAnySecond(t), `${fps} fps ${JSON.stringify(o)}`).toBeLessThanOrEqual(2);
      // strikes keep their floor: a new main stroke at least 3.5 s after the last
      const strikes = t.filter((a, i) => i === 0 || a - t[i - 1] > 0.5);
      let minGap = Infinity;
      for (let i = 1; i < strikes.length; i++) minGap = Math.min(minGap, strikes[i] - strikes[i - 1]);
      expect(minGap, `${fps} fps ${JSON.stringify(o)}`).toBeGreaterThanOrEqual(3.4);
      l.dispose();
    }
  });

  it("bounds the flash under DANGER (never past 1) and prints none under reduced motion", () => {
    const l = new Lightning();
    l.forced = true;
    const f = frame(1 / 60);
    let peak = -Infinity, minFlash = Infinity, minFlashAt = -1;
    for (let i = 0; i < 60 * 120; i++) {
      l.update(f);
      if (!Number.isNaN(peak) && !(l.flash <= peak)) peak = l.flash;
      if (!Number.isNaN(minFlash) && !(l.flash >= minFlash)) { minFlash = l.flash; minFlashAt = i; }
    }
    expect(minFlash, `frame ${minFlashAt}`).toBeGreaterThanOrEqual(0);
    expect(peak).toBeGreaterThan(0.3);
    expect(peak).toBeLessThanOrEqual(1);
    const r = new Lightning();
    r.forced = true;
    const sup = frame(1 / 60, { suppressed: true, rate: 60 });
    let anyFlash = false, flashAt = -1, anyVisible = false, visibleAt = -1;
    for (let i = 0; i < 60 * 120; i++) {
      r.update(sup);
      if (!anyFlash && r.flash !== 0) { anyFlash = true; flashAt = i; }
      if (!anyVisible && r.mesh.visible) { anyVisible = true; visibleAt = i; }
    }
    expect(anyFlash, `frame ${flashAt}`).toBe(false);
    expect(anyVisible, `frame ${visibleAt}`).toBe(false);
    // reduced motion arriving mid-strike: no new flash starts and the afterglow only decays
    l.strikeNow();
    l.update(f);
    let last = l.flash, maxRise = -Infinity, maxRiseAt = -1;
    const series: number[] = [];
    for (let i = 0; i < 60 * 30; i++) {
      l.update(sup);
      const rise = l.flash - last;
      if (!Number.isNaN(maxRise) && !(rise <= maxRise)) { maxRise = rise; maxRiseAt = i; }
      last = l.flash;
      series.push(l.flash);
    }
    expect(maxRise, `frame ${maxRiseAt}`).toBeLessThanOrEqual(1e-12);
    expect(flashes(series, 1 / 60)).toEqual([]);
    expect(last).toBeLessThan(1e-6);
    l.dispose(); r.dispose();
  });
});

describe.skipIf(!GLSLANG)("the bolt compiles under glslangValidator (GLSL ES 3.00, three's GLSL1 shims)", () => {
  const VERT = "#version 300 es\n#define attribute in\n#define varying out\nprecision highp float;\nprecision highp int;\n"
    + "uniform mat4 projectionMatrix;\nuniform mat4 viewMatrix;\n";
  const FRAG = "#version 300 es\n#define varying in\nlayout(location = 0) out highp vec4 pc_fragColor;\n#define gl_FragColor pc_fragColor\nprecision highp float;\nprecision highp int;\n";
  it("BOLT_VERT, BOLT_FRAG and BOLT_FRAG_WOODBLOCK", () => {
    expect(compileGlslBatch([
      { name: "bolt.vert", src: VERT + BOLT_VERT },
      { name: "bolt.frag", src: FRAG + BOLT_FRAG },
      { name: "bolt-wb.frag", src: FRAG + BOLT_FRAG_WOODBLOCK },
    ])).toEqual(["", "", ""]);
  });
});
