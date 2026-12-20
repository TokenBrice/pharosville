import { describe, expect, it } from "vitest";
import { compileGlsl, GLSLANG } from "../test-support/glslang";
import {
  glslFloat, LAMP_SWEEP_BINS, lampSweepBin, lampSweepDelay, lampArrive, lampGlow, lampJitter, lampRank, lampWaveUniforms, LAMP_ARRIVE_WIDTH, LAMP_RAMP, LAMP_WAVE_GLSL,
  LAMP_WAVE_SPREAD, LAMP_WAVE_START, setLampWave, TOWER_BAND, type LampWaveParams,
} from "./lamp-wave";

const P: LampWaveParams = { x: 0, z: 0, footY: 6, rMin: 20, rMax: 600, hTop: 92, spread: LAMP_WAVE_SPREAD, fromEdge: 0 };

describe("lamplighting wave (05-P3)", () => {
  it("ranks outward from the Pharos, the tower's own windows first and top-down", () => {
    const top = lampRank(0, 90, 5, 0, P), low = lampRank(0, 10, 5, 0, P);
    expect(top).toBeLessThan(low);
    expect(low).toBeLessThanOrEqual(TOWER_BAND);
    const near = lampRank(60, 3, 0, 0, P), far = lampRank(500, 3, 0, 0, P), beyond = lampRank(2000, 3, 0, 0, P);
    expect(low).toBeLessThan(near);
    expect(near).toBeLessThan(far);
    expect(beyond).toBeLessThanOrEqual(1);
  });

  it("jitter only nudges the order", () => {
    expect(Math.abs(lampRank(300, 3, 0, 1, P) - lampRank(300, 3, 0, 0, P))).toBeLessThanOrEqual(0.04 + 1e-9);
    for (const [x, z] of [[1.3, 7], [-200, 45.2], [512, -3]]) {
      const j = lampJitter(x, z);
      expect(j).toBeGreaterThanOrEqual(0);
      expect(j).toBeLessThan(1);
    }
  });

  it("an unlit Pharos starts the wave from the town edge", () => {
    const edge = { ...P, fromEdge: 1 };
    expect(lampRank(500, 3, 0, 0, edge)).toBeLessThan(lampRank(60, 3, 0, 0, edge));
  });

  it("each light switches on over a short ramp at its own moment; full night unchanged; reduced motion = the global step", () => {
    for (const r of [0, 0.3, 1]) expect(lampGlow(1, r, LAMP_WAVE_SPREAD, 1)).toBe(1);
    for (const g of [0, 0.2, 0.5, 0.9]) expect(lampGlow(g, 0.8, 0, 1)).toBeCloseTo(g, 9);
    for (const g of [0.9, 0.95]) for (const r of [0, 0.5, 1]) expect(lampGlow(g, r, LAMP_WAVE_SPREAD, 1)).toBeCloseTo(g, 9);
    // the ramp is short against the whole wave, so a still shows a front
    expect(LAMP_RAMP).toBeLessThan(LAMP_WAVE_SPREAD / 5);
    // dusk: halfway through the wave the near lamps are lit and the far ones still dark
    const mid = LAMP_WAVE_START + LAMP_WAVE_SPREAD * 0.5;
    expect(lampGlow(mid, 0.2, LAMP_WAVE_SPREAD, 1)).toBeCloseTo(mid, 9);
    expect(lampGlow(mid, 0.8, LAMP_WAVE_SPREAD, 1)).toBe(0);
    // before the first moment nothing is lit; at dawn (falling g) the far lamps go out first
    expect(lampGlow(LAMP_WAVE_START, 0, LAMP_WAVE_SPREAD, 1)).toBe(0);
  });
});

describe("E26 the visible lamp round", () => {
  it("runs from sunset light into the early blue hour, each lamp igniting over 0.002 of glow", () => {
    expect(LAMP_WAVE_START).toBe(0.45);
    expect(LAMP_RAMP).toBe(0.002);
    // the last lamp has caught before the blue-hour key's glow (0.95) and stays under full night
    expect(LAMP_WAVE_START + LAMP_WAVE_SPREAD + LAMP_RAMP).toBeLessThan(0.95);
  });

  it("writes every GLSL constant with at least four decimals that read back as the CPU value", () => {
    for (const v of [0.45, 0.002, 0.0005, 0.06, 0.94, 0.96, 0.04, 0.85, 0.15, 1 / 3]) {
      const s = glslFloat(v);
      expect(s).toMatch(/^\d+\.\d{4,}$/);
      if (v !== 1 / 3) expect(Number(s)).toBe(v);
    }
    // toFixed(3) would have zeroed a 0.0005 ramp; glslFloat keeps it
    expect(Number(glslFloat(0.0005))).toBe(0.0005);
    const literals = [...LAMP_WAVE_GLSL.matchAll(/(?<![\w.])(\d+\.\d+)(?![\w.])/g)].map((m) => m[1]);
    for (const constant of [LAMP_WAVE_START, LAMP_RAMP, TOWER_BAND, 1 - TOWER_BAND, LAMP_ARRIVE_WIDTH, 1 - LAMP_ARRIVE_WIDTH]) {
      expect(literals).toContain(glslFloat(constant));
    }
    for (const literal of literals.filter((l) => !/^\d+\.0$/.test(l) && !["12.9898", "78.233", "43758.5453"].includes(l))) {
      expect(literal, literal).toMatch(/\.\d{4,}$/);
    }
  });

  it("matches the shader on the CPU: a smoothstep ignition at d = start + spread × rank", () => {
    const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
    let maxErr = -Infinity, maxErrAt = "";
    for (const rank of [0, 0.13, 0.5, 0.97, 1]) for (let g = 0; g <= 1.0001; g += 0.0007) {
      const d = LAMP_WAVE_START + LAMP_WAVE_SPREAD * rank;
      const err = Math.abs(lampGlow(g, rank, LAMP_WAVE_SPREAD, 1) - smooth(d, d + LAMP_RAMP, g) * g);
      if (!Number.isNaN(maxErr) && !(err <= maxErr)) { maxErr = err; maxErrAt = `rank=${rank} g=${g}`; }
    }
    expect(maxErr, maxErrAt).toBeLessThan(0.5e-12);
  });

  it("walks out at dusk and back in at dawn, and rests on the clock once the round is over", () => {
    const ranks = [0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 1];
    const lit = (g: number) => ranks.filter((r) => lampGlow(g, r, LAMP_WAVE_SPREAD, 1) > g * 0.5);
    let previous: number[] = [];
    for (let g = 0.4; g <= 0.9; g += 0.01) { // dusk: every lamp lit stays lit, and lighting goes in rank order
      const now = lit(g);
      expect(now.slice(0, previous.length)).toEqual(previous);
      expect(now).toEqual(ranks.slice(0, now.length));
      previous = now;
    }
    expect(previous).toEqual(ranks);
    for (let g = 0.9; g >= 0.4; g -= 0.01) { // dawn: the town edge goes out first, the Pharos last
      const now = lit(g);
      expect(now).toEqual(ranks.slice(0, now.length));
      expect(now.length).toBeLessThanOrEqual(previous.length);
      previous = now;
    }
    expect(previous).toEqual([]);
    // steady final state: past the last ignition every lamp follows the clock exactly, at every rank
    const done = LAMP_WAVE_START + LAMP_WAVE_SPREAD + LAMP_RAMP;
    for (const g of [done, 0.9, 0.97, 1]) for (const r of [0, 0.37, 1]) expect(lampGlow(g, r, LAMP_WAVE_SPREAD, 1)).toBeCloseTo(g, 12);
  });
});

describe("E29 the arrival beat (uLampArrive)", () => {
  it("rests on the clock's true state by default and at 1", () => {
    expect(lampWaveUniforms.uLampArrive.value).toBe(1);
    for (const r of [0, 0.5, 1]) {
      expect(lampArrive(r, 1)).toBe(1);
      expect(lampGlow(0.95, r, LAMP_WAVE_SPREAD)).toBeCloseTo(0.95, 12); // default argument: the live uniform
    }
  });

  it("starts every decorative lamp dark and catches them outward in rank order", () => {
    for (const r of [0, 0.5, 1]) expect(lampGlow(1, r, LAMP_WAVE_SPREAD, 0)).toBe(0);
    for (let a = 0; a <= 1; a += 0.02) {
      const k = [0, 0.2, 0.4, 0.6, 0.8, 1].map((r) => lampArrive(r, a));
      for (let i = 1; i < k.length; i++) expect(k[i]).toBeLessThanOrEqual(k[i - 1] + 1e-12);
    }
    // each lamp's own catch is short against the beat; the last lamp lands exactly at its end
    expect(lampArrive(1, 1 - LAMP_ARRIVE_WIDTH)).toBe(0);
    expect(lampArrive(1, 0.999999)).toBeGreaterThan(0.99);
    expect(lampArrive(0, LAMP_ARRIVE_WIDTH)).toBe(1);
  });

  it("applies under reduced motion's global step too, and never brightens past the clock", () => {
    for (const a of [0, 0.3, 0.7, 1]) for (const g of [0, 0.5, 1]) {
      expect(lampGlow(g, 0.4, 0, a)).toBeLessThanOrEqual(g + 1e-12);
      expect(lampGlow(g, 0.4, LAMP_WAVE_SPREAD, a)).toBeLessThanOrEqual(g + 1e-12);
    }
  });
});

/**
 * P3-05 the frozen lamp round: LAMP_WAVE_GLSL and its CPU twins (lampJitter / lampRank / lampArrive / lampGlow) are one
 * formula, read by the woodblock windows and lanterns (GPU), LightsStore.rankOf and the audio's D–G–A arrival cascade
 * (CPU). The shader's literal constants are parsed out of the GLSL and a GLSL-semantics reference evaluates them through
 * the packed uniforms (setLampWave); both it and the CPU twins are pinned to a golden table of v3 world points (1e-5).
 * Any drift (a constant, the packing, the formula) fails here. Re-pin ONLY together with the audio cascade.
 * (The GPU evaluates hbLampJitter's sin-hash in float32, so on the GPU a lamp's jitter may differ from the CPU twin's;
 * that moves its rank by at most JITTER = 0.04, proven below; the golden pins the formula, not the GPU's rounding.)
 */
describe("P3-05 lampRank(): frozen GLSL ↔ TS golden parity", () => {
  /** The v3 wave as lights-system.ts sets it: the Pharos axis and foot, rMin 20, hTop 92, rMax 0.95 × the furthest light. */
  const V3: LampWaveParams = { x: -108, z: -86, footY: 26, rMin: 20, rMax: 677.5786, hTop: 92, spread: LAMP_WAVE_SPREAD, fromEdge: 0 };
  // [name, x, y, z, fromEdge, glow g, arrive] → [jitter, rank, arrive k, lamp glow]
  const GOLDEN: Array<[string, number, number, number, number, number, number, number, number, number, number]> = [
    ["pharos top lancet", -108, 110, -78, 0, 0.7, 1, 0.8193228, 0.0377816, 1, 0.7],
    ["pharos mid drum", -98, 70, -86, 0, 0.7, 1, 0.7644222, 0.0606291, 1, 0.7],
    ["pharos base tier", -108, 34, -98, 0, 0.7, 1, 0.457554, 0.0708935, 1, 0.7],
    ["courtyard brazier", -93, 33, -71, 0, 0.7, 1, 0.8308466, 0.0924988, 1, 0.7],
    ["arch lamp", -44.376, 36.332, 79.024, 0, 0.7, 1, 0.1992172, 0.2808346, 1, 0.7],
    ["keeperslog window", -104, 17, -29.5, 0, 0.7, 1, 0.7730632, 0.1388058, 1, 0.7],
    ["civic quay window", 133.5, 37, -78, 0, 0.7, 1, 0.6879707, 0.3892667, 1, 0.7],
    ["outer pierhead", 262, 3.6, 49.33, 0, 0.7, 1, 0.2722523, 0.5816951, 1, 0.7],
    ["outer port window", 597.057, 7.4, 21.737, 0, 0.7, 1, 0.4963094, 0.9798524, 1, 0],
    ["fromEdge pharos top", -108, 110, -78, 1, 0.7, 1, 0.8193228, 0.9622184, 1, 0],
    ["fromEdge outer port", 597.057, 7.4, 21.737, 1, 0.7, 1, 0.4963094, 0.0201476, 1, 0.7],
    ["arrive 0 arch", -44.376, 36.332, 79.024, 0, 0.95, 0, 0.1992172, 0.2808346, 0, 0],
    ["arrive 0.5 arch", -44.376, 36.332, 79.024, 0, 0.95, 0.5, 0.1992172, 0.2808346, 1, 0.95],
    ["arrive 0.5 civic", 133.5, 37, -78, 0, 0.95, 0.5, 0.6879707, 0.3892667, 1, 0.95],
    ["arrive 0.5 pharos", -108, 110, -78, 0, 0.95, 0.5, 0.8193228, 0.0377816, 1, 0.95],
  ];

  /** The GLSL's literal constants, parsed (a reworded expression fails here, before any number is compared). */
  function glslConstants(src: string) {
    const num = (re: RegExp) => {
      const m = re.exec(src);
      if (!m) throw new Error(`LAMP_WAVE_GLSL drifted from ${re}`);
      return m.slice(1).map(Number);
    };
    const [hashScale, hashX, hashZ, hashK] = num(/fract\(sin\(dot\(floor\(xz \* ([\d.]+)\), vec2\(([\d.]+), ([\d.]+)\)\)\) \* ([\d.]+)\)/);
    const [tower] = num(/\? ([\d.]+) \* \(1\.0 - clamp\(\(p\.y - uLampWaveR\.z\) \/ max\(uLampWaveR\.w, 1\.0\), 0\.0, 1\.0\)\)/);
    const [outerBase, outerSpan] = num(/: ([\d.]+) \+ ([\d.]+) \* clamp\(\(r - uLampWaveR\.x\) \* uLampWaveR\.y, 0\.0, 1\.0\);/);
    const [keep, jitter] = num(/rank = clamp\(rank \* ([\d.]+) \+ jitter \* ([\d.]+), 0\.0, 1\.0\);/);
    const [arriveAt] = num(/float a = rank \* ([\d.]+);/);
    const [arriveW] = num(/return smoothstep\(a, a \+ ([\d.]+), uLampArrive\);/);
    const [start] = num(/float d = ([\d.]+) \+ uLampWave\.z \* rank;/);
    const [ramp] = num(/return smoothstep\(d, d \+ ([\d.]+), g\) \* g \* arrive;/);
    expect(src).toMatch(/return mix\(rank, 1\.0 - rank, uLampWave\.w\);/);
    expect(src).toMatch(/if \(uLampArrive >= 1\.0\) return 1\.0;/);
    expect(src).toMatch(/if \(uLampWave\.z <= 0\.0\) return g \* arrive;/);
    return { hashScale, hashX, hashZ, hashK, tower, outerBase, outerSpan, keep, jitter, arriveAt, arriveW, start, ramp };
  }

  /** A GLSL-semantics reference of LAMP_WAVE_GLSL over the packed uniforms (the shader's own reads). */
  function glslReference(c: ReturnType<typeof glslConstants>) {
    const fract = (v: number) => v - Math.floor(v);
    const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
    const smoothstep = (e0: number, e1: number, v: number) => { const t = clamp((v - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
    const mix = (a: number, b: number, t: number) => a * (1 - t) + b * t;
    const W = lampWaveUniforms.uLampWave.value, R = lampWaveUniforms.uLampWaveR.value;
    const jit = (x: number, z: number) => fract(Math.sin(Math.floor(x * c.hashScale) * c.hashX + Math.floor(z * c.hashScale) * c.hashZ) * c.hashK);
    const rank = (x: number, y: number, z: number, j: number) => {
      const r = Math.hypot(x - W.x, z - W.y);
      let k = r < R.x ? c.tower * (1 - clamp((y - R.z) / Math.max(R.w, 1), 0, 1)) : c.outerBase + c.outerSpan * clamp((r - R.x) * R.y, 0, 1);
      k = clamp(k * c.keep + j * c.jitter, 0, 1);
      return mix(k, 1 - k, W.w);
    };
    const arrive = (k: number, a: number) => (a >= 1 ? 1 : smoothstep(k * c.arriveAt, k * c.arriveAt + c.arriveW, a));
    const glow = (g: number, k: number, a: number) => {
      const ar = arrive(k, a);
      if (W.z <= 0) return g * ar;
      const d = c.start + W.z * k;
      return smoothstep(d, d + c.ramp, g) * g * ar;
    };
    return { jit, rank, arrive, glow };
  }

  it("pins the shader's literal constants to the TS exports", () => {
    const c = glslConstants(LAMP_WAVE_GLSL);
    expect(c).toMatchObject({
      tower: TOWER_BAND, outerBase: TOWER_BAND, outerSpan: 1 - TOWER_BAND, keep: 0.96, jitter: 0.04,
      arriveAt: 1 - LAMP_ARRIVE_WIDTH, arriveW: LAMP_ARRIVE_WIDTH, start: LAMP_WAVE_START, ramp: LAMP_RAMP,
      hashScale: 2, hashX: 12.9898, hashZ: 78.233, hashK: 43758.5453,
    });
    expect(GOLDEN.length).toBeGreaterThanOrEqual(10);
  });

  it("evaluates the golden table identically on the CPU twins and the parsed GLSL (≤ 1e-5)", () => {
    const saved = { w: lampWaveUniforms.uLampWave.value.clone(), r: lampWaveUniforms.uLampWaveR.value.clone() };
    const ref = glslReference(glslConstants(LAMP_WAVE_GLSL));
    try {
      for (const [name, x, y, z, fromEdge, g, a, jitter, rank, arrive, glow] of GOLDEN) {
        const p = { ...V3, fromEdge };
        setLampWave(p);
        const j = lampJitter(x, z), k = lampRank(x, y, z, j, p);
        // the CPU twins
        expect(j, `${name} jitter`).toBeCloseTo(jitter, 5);
        expect(k, `${name} rank`).toBeCloseTo(rank, 5);
        expect(lampArrive(k, a), `${name} arrive`).toBeCloseTo(arrive, 5);
        expect(lampGlow(g, k, p.spread, a), `${name} glow`).toBeCloseTo(glow, 5);
        // the shader, constant for constant, through its packed uniforms
        expect(ref.jit(x, z), `${name} glsl jitter`).toBeCloseTo(jitter, 5);
        expect(ref.rank(x, y, z, ref.jit(x, z)), `${name} glsl rank`).toBeCloseTo(rank, 5);
        expect(ref.arrive(rank, a), `${name} glsl arrive`).toBeCloseTo(arrive, 5);
        expect(ref.glow(g, rank, a), `${name} glsl glow`).toBeCloseTo(glow, 5);
      }
    } finally {
      lampWaveUniforms.uLampWave.value.copy(saved.w);
      lampWaveUniforms.uLampWaveR.value.copy(saved.r);
    }
  });

  it("ranks the Pharos tower (inside rMin) top-down within TOWER_BAND ahead of the town; a hash moves a rank ≤ JITTER", () => {
    const keep = 1 - 0.04;
    // pre-jitter: the lantern gallery, the drum and the battered tier-1 corner (half 12 → r 17) all rank in [0, TOWER_BAND]
    for (const [x, y, z] of [[-108, 26 + 84.2, -86], [-100, 70, -86], [-96, 34, -74]]) {
      expect(lampRank(x, y, z, 0, V3)).toBeLessThanOrEqual(TOWER_BAND * keep + 1e-12);
    }
    expect(lampRank(-108, 110, -86, 0, V3)).toBeLessThan(lampRank(-108, 34, -86, 0, V3));
    expect(lampRank(-108, 34, -86, 0, V3)).toBeLessThanOrEqual(lampRank(-108 + 21, 3, -86, 0, V3));
    for (const [x, y, z] of GOLDEN.map((g) => [g[1], g[2], g[3]])) {
      expect(Math.abs(lampRank(x, y, z, 1, V3) - lampRank(x, y, z, 0, V3))).toBeLessThanOrEqual(0.04 + 1e-12);
    }
  });
});

describe("THE KINDLING in the lamp round (uLampSweep)", () => {
  const V3: LampWaveParams = { x: -108, z: -86, footY: 26, rMin: 20, rMax: 677.5786, hTop: 92, spread: LAMP_WAVE_SPREAD, fromEdge: 0 };
  const sweep = lampWaveUniforms.uLampSweep.value;
  const zero = () => sweep.forEach((q) => q.set(0, 0, 0, 0));

  it("rests at zero: with no beam coupled the rank is exactly the radial round", () => {
    expect(sweep).toHaveLength(LAMP_SWEEP_BINS / 4);
    for (let b = 0; b < LAMP_SWEEP_BINS; b++) expect(lampSweepDelay(b)).toBe(0);
  });

  it("bins bearings round the Pharos in the beam's convention, every bin reachable", () => {
    const seen = new Set<number>();
    for (let bin = 0; bin < LAMP_SWEEP_BINS; bin++) {
      for (const f of [0.05, 0.5, 0.95]) {
        const a = ((bin + f) / LAMP_SWEEP_BINS) * Math.PI * 2;
        const b = lampSweepBin(V3.x + 100 * Math.cos(a), V3.z + 100 * Math.sin(a), V3.x, V3.z);
        expect(b).toBe(bin);
        seen.add(b);
      }
    }
    expect(seen.size).toBe(LAMP_SWEEP_BINS);
  });

  it("adds a bin's delay to the town's lamps but never to the Pharos's own windows", () => {
    try {
      const b = lampSweepBin(262, 49.33, V3.x, V3.z);
      const before = lampRank(262, 3.6, 49.33, 0, V3), tower = lampRank(-108, 110, -78, 0, V3);
      sweep[b >> 2].setComponent(b & 3, 0.05);
      expect(lampSweepDelay(b)).toBe(0.05);
      expect(lampRank(262, 3.6, 49.33, 0, V3)).toBeCloseTo(before + 0.05, 9);
      expect(lampRank(-108, 110, -78, 0, V3)).toBe(tower);
    } finally { zero(); }
  });

  it("the shader reads the same bin and delay as the CPU twin", () => {
    const src = LAMP_WAVE_GLSL;
    expect(src).toContain(`uniform vec4 uLampSweep[${LAMP_SWEEP_BINS / 4}];`);
    expect(src).toContain("return hbLampRadial(p, jitter) + (length(d) < uLampWaveR.x ? 0.0 : hbLampSweep(d));");
    expect(src).toMatch(/float a = atan\(d\.y, d\.x\) \* 0\.1591549/);
    expect(src).toContain(`floor(fract(a) * ${glslFloat(LAMP_SWEEP_BINS)})`);
  });

  it.skipIf(!GLSLANG)("compiles under glslangValidator (GLSL ES 3.00)", () => {
    const body = `#version 300 es
precision highp float;
precision highp int;
${LAMP_WAVE_GLSL}
in vec3 vP;
layout(location = 0) out vec4 o;
void main() { float k = hbLampRank(vP, hbLampJitter(vP.xz)); o = vec4(hbLampGlow(0.6, k)); }
`;
    expect(compileGlsl("lamp-wave.frag", body)).toBe("");
  });
});

describe("lampKindledAt: the roost wave's cue", () => {
  const W = lampWaveUniforms.uLampWave.value, R = lampWaveUniforms.uLampWaveR.value;
  it("follows the round outward from the Pharos, the Kindling's wait included; none before dusk", async () => {
    const { lampKindledAt } = await import("./lamp-wave");
    const saved = { w: W.clone(), r: R.clone() };
    try {
      setLampWave({ x: 0, z: 0, footY: 0, rMin: 20, rMax: 600, hTop: 90, spread: LAMP_WAVE_SPREAD, fromEdge: 0 });
      expect(lampKindledAt(50, 0, 0)).toBe(0);
      const g = LAMP_WAVE_START + LAMP_WAVE_SPREAD * 0.4;
      expect(lampKindledAt(60, 0, g)).toBe(1);
      expect(lampKindledAt(560, 0, g)).toBe(0);
      // the beam has yet to pass the near bearing: it waits
      const b = lampSweepBin(60, 0, 0, 0);
      lampWaveUniforms.uLampSweep.value[b >> 2].setComponent(b & 3, 0.08);
      expect(lampKindledAt(60, 0, LAMP_WAVE_START + LAMP_WAVE_SPREAD * 0.12)).toBe(0);
      lampWaveUniforms.uLampSweep.value[b >> 2].setComponent(b & 3, 0);
      // no round (spread 0): the clock alone
      setLampWave({ x: 0, z: 0, footY: 0, rMin: 20, rMax: 600, hTop: 90, spread: 0, fromEdge: 0 });
      expect(lampKindledAt(560, 0, LAMP_WAVE_START - 0.01)).toBe(0);
      expect(lampKindledAt(560, 0, LAMP_WAVE_START + 0.01)).toBe(1);
    } finally { W.copy(saved.w); R.copy(saved.r); }
  });
});
