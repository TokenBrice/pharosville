import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MathUtils } from "three";
import { describe, expect, it, vi } from "vitest";
import { MotionClock } from "../engine/motion";
import { RUNUP_GLSL, SHORE_RUNUP_GLSL, SWASH_GLSL } from "../world/runup";
import { OCEAN_FRAG_WOODBLOCK, OCEAN_VERT } from "./ocean-material";
import { OCEAN_DISP_GLSL } from "./shaders/ocean-disp";
import { hullSwell, hullSwellCache, pointSwell, pointSwellCache, SEA_STATES, SWELL_PHASE_GLSL, swellPhase, waveHeight, WAVES, wavesGLSL } from "./waves";

/** Deterministic PRNG (mulberry32), so a failure reproduces. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The five points hullSwell samples, through the reference waveHeight. */
function reference(x: number, z: number, bx: number, bz: number, px: number, pz: number, t: number, amp: number): number[] {
  return [[x, z], [x + bx, z + bz], [x - bx, z - bz], [x + px, z + pz], [x - px, z - pz]].map(([u, v]) => waveHeight(u, v, t, amp));
}

describe("hullSwell", () => {
  const out = new Float64Array(5);

  it("matches waveHeight at all five points, with and without a cache (random points and times)", () => {
    const r = rng(7);
    let worst = 0;
    for (let n = 0; n < 4000; n++) {
      const x = (r() - 0.5) * 3000, z = (r() - 0.5) * 3000, t = r() * 2e5, amp = r();
      const h = r() * Math.PI * 2, half = 1 + r() * 40, hb = 0.5 + r() * 8;
      const fx = Math.sin(h), fz = Math.cos(h);
      const want = reference(x, z, fx * half, fz * half, fz * hb, -fx * hb, t, amp);
      for (const cache of [null, hullSwellCache()]) {
        hullSwell(x, z, fx * half, fz * half, fz * hb, -fx * hb, t, amp, out, cache);
        for (let k = 0; k < 5; k++) worst = Math.max(worst, Math.abs(out[k] - want[k]));
      }
    }
    expect(worst).toBeLessThan(1e-5);
  });

  it("stays on the reference while a cached hull surges, yaws and swings (incremental path and refreshes)", () => {
    const r = rng(11);
    let worst = 0;
    for (let hull = 0; hull < 40; hull++) {
      const cache = hullSwellCache();
      const x0 = (r() - 0.5) * 2000, z0 = (r() - 0.5) * 2000, h0 = r() * Math.PI * 2, half = 2 + r() * 38, hb = 0.5 + r() * 6;
      const yaw = 0.01 + r() * 0.6, amp = r();
      for (let f = 0; f < 600; f++) {
        const t = 100 + f / 60, h = h0 + yaw * Math.sin(t * 0.3), x = x0 + 0.2 * Math.sin(t * 0.26), z = z0 + 0.2 * Math.cos(t * 0.26);
        const fx = Math.sin(h), fz = Math.cos(h);
        hullSwell(x, z, fx * half, fz * half, fz * hb, -fx * hb, t, amp, out, cache);
        const want = reference(x, z, fx * half, fz * half, fz * hb, -fx * hb, t, amp);
        for (let k = 0; k < 5; k++) worst = Math.max(worst, Math.abs(out[k] - want[k]));
      }
    }
    expect(worst).toBeLessThan(1e-5);
  });

  it("keeps a resting hull's centre phase on the reference to rounding, with no trig while she lies within reach (P-PERF)", () => {
    const r = rng(19), sin = vi.spyOn(Math, "sin"), cos = vi.spyOn(Math, "cos");
    let worst = 0, quiet = 0;
    for (let hull = 0; hull < 12; hull++) {
      const cache = hullSwellCache();
      const x0 = (r() - 0.5) * 2000, z0 = (r() - 0.5) * 2000, h = r() * Math.PI * 2, half = 2 + r() * 38, hb = 0.5 + r() * 6, amp = r();
      const fx = Math.sin(h), fz = Math.cos(h);
      for (let f = 0; f < 100; f++) {
        // she surges a few centimetres on her lines (restPose), at a steady heading
        const t = 100 + f / 60, x = x0 + 0.03 * Math.sin(t * 0.26), z = z0 + 0.03 * Math.cos(t * 0.26);
        const want = reference(x, z, fx * half, fz * half, fz * hb, -fx * hb, t, amp);
        const calls = sin.mock.calls.length + cos.mock.calls.length;
        hullSwell(x, z, fx * half, fz * half, fz * hb, -fx * hb, t, amp, out, cache);
        if (f > 0 && sin.mock.calls.length + cos.mock.calls.length - calls === 2 * WAVES.length) quiet++; // the wave clock only
        for (let k = 0; k < 5; k++) worst = Math.max(worst, Math.abs(out[k] - want[k]));
      }
    }
    sin.mockRestore(); cos.mockRestore();
    expect(worst).toBeLessThan(1e-12);
    expect(quiet).toBeGreaterThan(12 * 99 * 0.95);
  });

  it("a fixed point's swell is waveHeight to rounding, its phases taken once (P-PERF)", () => {
    const r = rng(23);
    let worst = 0;
    for (let n = 0; n < 200; n++) {
      const cache = pointSwellCache(), x = (r() - 0.5) * 3000, z = (r() - 0.5) * 3000, amp = r();
      for (let f = 0; f < 50; f++) {
        const t = 10 + f / 60 + n;
        worst = Math.max(worst, Math.abs(pointSwell(x, z, t, amp, cache) - waveHeight(x, z, t, amp)));
      }
    }
    expect(worst).toBeLessThan(1e-12);
  });

  it("the uncached path is the reference formula bit for bit", () => {
    const r = rng(3);
    let bad: string | null = null;
    for (let n = 0; n < 500; n++) {
      const x = (r() - 0.5) * 3000, z = (r() - 0.5) * 3000, t = r() * 1e4, amp = r(), bx = r() * 9, bz = r() * 9, px = r() * 3, pz = r() * 3;
      hullSwell(x, z, bx, bz, px, pz, t, amp, out, null);
      const want = reference(x, z, bx, bz, px, pz, t, amp);
      for (let k = 0; k < 5; k++) if (!bad && !Object.is(out[k], want[k])) bad = `n=${n} k=${k} got=${out[k]} want=${want[k]}`;
    }
    expect(bad).toBeNull();
  });
});

describe("E14 one swell phase", () => {
  const W0 = WAVES[0];
  const T = (2 * Math.PI) / W0.w;   // the main swell's period: the hulls' bob, the shore and the run-up share it

  it("exports the main 62 m swell's phase, the very phase the hulls ride, to the CPU and to GLSL", () => {
    expect(W0.length).toBe(62);
    for (const wv of WAVES) expect(wv.w).toBeCloseTo(Math.sqrt(9.81 * wv.k), 12);
    const r = rng(5);
    let badPhase: string | null = null;
    for (let n = 0; n < 500; n++) {
      const x = (r() - 0.5) * 3000, z = (r() - 0.5) * 3000, t = r() * 1e4;
      const got = swellPhase(x, z, t), want = W0.k * (W0.dirX * x + W0.dirZ * z) - W0.w * t;
      if (!badPhase && !Object.is(got, want)) badPhase = `n=${n} got=${got} want=${want}`;
    }
    expect(badPhase).toBeNull();
    // the GLSL clock is the Gerstner table's own first phase, character for character
    const glsl = wavesGLSL();
    const first = /\{ float ph = (\(.*?\* t\)); /.exec(glsl)![1];
    expect(SWELL_PHASE_GLSL).toContain(`float hbSwellPhase(vec2 p, float t) { return ${first}; }`);
    expect(glsl).toContain(SWELL_PHASE_GLSL);
    // and its 6-decimal constants stay on the CPU phase across the whole sea and a long visit
    const [k, dx, dz, w] = /return \(([\d.-]+) \* dot\(vec2\(([\d.-]+), ([\d.-]+)\), p\) - ([\d.-]+) \* t\)/.exec(SWELL_PHASE_GLSL)!.slice(1).map(Number);
    let worstGlsl = 0;
    for (let n = 0; n < 500; n++) {
      const x = (r() - 0.5) * 6000, z = (r() - 0.5) * 6000, t = r() * 2e4;
      const err = Math.abs(k * (dx * x + dz * z) - w * t - swellPhase(x, z, t));
      if (!Number.isNaN(worstGlsl) && !(err <= worstGlsl)) worstGlsl = err;
    }
    expect(worstGlsl).toBeLessThan(0.02);
  });

  // At contact, the train cosine peaks at the swell sine crest. Only offshore surf has a noise offset.
  const consumers = {
    trains: (x: number, z: number, t: number) => Math.PI / 2 - swellPhase(x, z, t),
    swash: swellPhase,
    reef: (x: number, z: number, t: number) => swellPhase(x, z, t) + (0.6 - 0.5) * 5.0,
    runup: (x: number, z: number, t: number) => 0.45 * 2 * Math.PI - swellPhase(x, z, t),
  };

  it("drives the coast trains, swash, reef surf and run-up on that one clock: one cycle per swell period, never beating", () => {
    const r = rng(9);
    for (let n = 0; n < 200; n++) {
      const x = (r() - 0.5) * 2000, z = (r() - 0.5) * 2000, t = r() * 5000;
      for (const phase of Object.values(consumers)) {
        // a whole swell period later each consumer is back at the same point of its cycle
        expect(Math.abs(Math.abs(phase(x, z, t + T) - phase(x, z, t)) - 2 * Math.PI)).toBeLessThan(1e-6);
        // and after any time its offset to the hulls' swell is the same as at the start (no drift: one clock)
        const lag = (u: number) => phase(x, z, u) - Math.sign(phase(x, z, u + 1e-3) - phase(x, z, u)) * -swellPhase(x, z, u);
        expect(Math.abs(lag(t + 300) - lag(t))).toBeLessThan(1e-6);
      }
    }
    // the clocks it replaces beat against the swell (about every 1–3 minutes): this is the defect
    for (const w of [0.78, 0.85, 0.105 * 2 * Math.PI]) expect((2 * Math.PI) / Math.abs(w - W0.w)).toBeLessThan(200);
  });

  it("crests at maximum swell, drains the film before the damp fringe and wraps smoothly", () => {
    expect(SWASH_GLSL).toContain("fract(0.45 - swPhase * 0.15915494)");
    expect(SWASH_GLSL).toContain("swRise = smoothstep(0.0, 0.20, swCycle)");
    expect(SWASH_GLSL).toContain("sw = swRise - smoothstep(0.20, 0.68, swCycle)");
    expect(SWASH_GLSL).toContain("swWet = swRise - smoothstep(0.28, 1.0, swCycle)");
    const wash = (phase: number) => {
      const cycle = 0.45 - phase * 0.15915494, p = cycle - Math.floor(cycle);
      const rise = MathUtils.smoothstep(p, 0, 0.20);
      return [rise - MathUtils.smoothstep(p, 0.20, 0.68), rise - MathUtils.smoothstep(p, 0.28, 1)];
    };
    const crest = Math.PI / 2;
    expect(wash(crest)[0]).toBeCloseTo(1, 10);
    expect(wash(crest - Math.PI)[0]).toBe(0);
    expect(wash(crest - Math.PI)[1]).toBeGreaterThan(0.3);
    let last = wash(crest), filmExceedsWet = false, maxStep = 0;
    for (let i = 1; i <= 1000; i++) {
      const next = wash(crest - 2 * Math.PI * i / 1000);
      if (!(next[0] <= next[1])) filmExceedsWet = true;
      for (let k = 0; k < 2; k++) {
        const step = Math.abs(next[k] - last[k]);
        if (!Number.isNaN(maxStep) && !(step <= maxStep)) maxStep = step;
      }
      last = next;
    }
    expect(filmExceedsWet).toBe(false);
    expect(maxStep).toBeLessThan(0.008);
  });

  it("wires every consumer to hbSwellPhase on the sea clock, and leaves the declared sea-state amplitudes alone", () => {
    expect(OCEAN_FRAG_WOODBLOCK).toContain("float swPhase = hbSwellPhase(xz, t);");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("cos(swPhase + 0.37 * coast)");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("0.43 * (sw - 0.5)");
    expect(OCEAN_FRAG_WOODBLOCK).toContain(SWASH_GLSL);
    expect(SHORE_RUNUP_GLSL).toContain(SWASH_GLSL);
    expect(SHORE_RUNUP_GLSL).toContain("float swPhase = hbSwellPhase(xz, uRunup.y);");
    for (const shader of [RUNUP_GLSL]) {
      expect(shader).toContain(SWELL_PHASE_GLSL);
      expect(shader).toContain(SHORE_RUNUP_GLSL);
      expect(shader).toContain("hbSwash(W.xz)");
      expect(shader).not.toMatch(/floor\(W\.xz\s*\/\s*7\.0\)/);
    }
    for (const old of ["+ t * 0.78", "- t * 0.748", "- t * 0.85"]) expect(OCEAN_FRAG_WOODBLOCK).not.toContain(old);
    expect(RUNUP_GLSL).not.toContain("uRunup.y * 0.105");
    // the run-up's cycles-per-radian literal is 1 / 2π to float32 precision
    expect(Math.abs(0.15915494 * 2 * Math.PI - 1)).toBeLessThan(1e-7);
    // the sea clock (uTime / uRunup.y) is the one MotionClock the ocean system steps
    const sys = readFileSync(resolve(__dirname, "ocean-system.ts"), "utf8");
    expect(sys).toContain("this.time = this.seaTime.value = this.clock.step(frame.delta);");
    expect(sys).toContain("runupUniforms.uRunup.value.set(this.seaU.value.x, this.time);");
    // sea-state amplitudes (the off-peg reading's swell, chop, caps, bands) are unchanged
    expect(SEA_STATES.map((s) => [s.amp, s.chop, s.caps, s.bands])).toEqual([[0.1, 0.35, 0, 0.8], [0.24, 0.55, 0, 1], [0.5, 0.8, 0.85, 1.15], [0.85, 1, 1, 1.35]]);
    expect(RUNUP_GLSL).toContain("(0.22 + 0.55 * uRunup.x) * (0.5 + 0.5 * swash)");
  });

  it("evaluates the five phases once for every shading use, equal to the former per-wave normal and crest", () => {
    const glsl = wavesGLSL();
    expect(glsl).toContain("void gerstnerSums(vec2 p, float t, out vec3 g, out float crest)");
    expect(glsl).toContain("vec3 gerstnerNormalOf(vec3 g, float amp) { return normalize(vec3(-g.x * amp, 1.0 - g.y * amp, -g.z * amp)); }");
    expect(OCEAN_FRAG_WOODBLOCK.match(/gerstnerSums\(xz, t, g, crest\);/g)).toHaveLength(1);
    expect(OCEAN_FRAG_WOODBLOCK).toContain("gerstnerNormalOf(g, uSea.x * vDamp)");
    expect(OCEAN_FRAG_WOODBLOCK).not.toMatch(/gerstnerNormal\(|gerstnerCrest\(/);
    // CPU twin: the sums scaled by amp are the former per-wave normal accumulation, for any amplitude
    const n = WAVES.length, r = rng(13);
    for (let i = 0; i < 300; i++) {
      const x = (r() - 0.5) * 2000, z = (r() - 0.5) * 2000, t = r() * 1e4, amp = r() * 2;
      let ax = 0, ay = 1, az = 0, gx = 0, gy = 0, gz = 0;
      for (const wv of WAVES) {
        const ph = wv.k * (wv.dirX * x + wv.dirZ * z) - wv.w * t, c = Math.cos(ph), s = Math.sin(ph);
        ax -= wv.dirX * wv.k * wv.amp * amp * c; az -= wv.dirZ * wv.k * wv.amp * amp * c; ay -= (wv.steep / n) * s * amp;
        gx += wv.dirX * wv.k * wv.amp * c; gz += wv.dirZ * wv.k * wv.amp * c; gy += (wv.steep / n) * s;
      }
      expect(Math.abs(-gx * amp - ax) + Math.abs(1 - gy * amp - ay) + Math.abs(-gz * amp - az)).toBeLessThan(1e-12);
    }
  });

  it("stills under reduced motion: the sea clock stops, and with it every phase", () => {
    const motion = { reduced: false } as { reduced: boolean };
    const clock = new MotionClock(motion as unknown as ConstructorParameters<typeof MotionClock>[0]);
    for (let f = 0; f < 120; f++) clock.step(1 / 60);
    motion.reduced = true;
    for (let f = 0; f < 600; f++) clock.step(1 / 60);       // eases out over ~1–2 s
    const held = clock.step(1 / 60);
    const at = Object.values(consumers).map((phase) => phase(120, -40, held));
    let drifted = false;
    for (let f = 0; f < 600; f++) if (!Object.is(clock.step(1 / 60), held)) drifted = true;
    expect(drifted).toBe(false);
    expect(Object.values(consumers).map((phase) => phase(120, -40, clock.time))).toEqual(at);
    // reduced from the first frame: the swell never moves at all
    const still = new MotionClock({ reduced: true } as unknown as ConstructorParameters<typeof MotionClock>[0]);
    let moved = false;
    for (let f = 0; f < 60; f++) if (!Object.is(still.step(1 / 60), 0)) moved = true;
    expect(moved).toBe(false);
  });
});

describe("Painted water quality", () => {
  it("every tier shares all five coastal waves (OCEAN_DISP_GLSL)", () => {
    expect(OCEAN_VERT).toContain(OCEAN_DISP_GLSL);
    expect(OCEAN_DISP_GLSL.match(/h \+= [0-9.]+ \* sin\(/g)).toHaveLength(WAVES.length);
    expect(OCEAN_DISP_GLSL).toContain("gerstnerHeight(p, uTime) * uSea.x * damp * (1.0 + 0.24 * shoalK)");
    expect(OCEAN_DISP_GLSL).not.toContain("HB_LITE");
  });

  it("retains the reef, contacts, sea steps and beacon when secondary reflections are omitted", () => {
    const lite = OCEAN_FRAG_WOODBLOCK.replace(/#ifndef HB_LITE[\s\S]*?#endif/g, "");
    expect(lite).not.toMatch(/uPoolTex|uDynPoolTex|uNightGlintPos/);
    expect(lite).toContain("float reef = zones.r");
    expect(lite).toContain("max(live.b, history.a * uWakeRgba)");
    expect(lite).toContain("float crDen = min(");
    expect(lite).toContain("0.36 * uSea.w");
    expect(lite).toContain("vec3 beam = uBeamCol *");
    expect(lite).toContain("uBeamShape.x * 0.55");
    expect(lite).toContain("gl_FragColor = vec4(col, 1.0);");
  });
});
