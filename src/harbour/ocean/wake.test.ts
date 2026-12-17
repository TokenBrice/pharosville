import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { OCEAN_FRAG } from "./ocean-material";
import {
  WAKE_DECAY_RGBA_FRAG,
  WAKE_IDLE_SECONDS,
  WAKE_STATIONARY_FRAG,
  WB_WAKE_INK,
  WB_WAKE_INK_GLSL,
  WakeField,
  wbWakeInkColor,
  type WakeMode,
  type WakeService,
} from "./wake";
import { inWarmHueGuard, isAlarmScarlet, WB_FINISHED_BEACON } from "../world/woodblock-palette";
import { FullscreenPass } from "./gpu-bake";

/**
 * E12 feathered wakes (O3-I3, O1-I11). TS twins of the stamp shader's Kelvin arm (wake.ts STAMP_FRAG) and of the
 * ocean's Kelvin foam (shaders/foam-wake.ts fKel), pinned to both sources below.
 */
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
const fract = (x: number) => x - Math.floor(x);
const TAU = 6.2831853;

/** The echelon along an arm, in crests (ec = u / spacing - lateral term): seeded jitter of place and strength. */
function echelon(ec: number, seed: number): number {
  const cj = Math.floor(ec + 0.25);
  const cr = fract(Math.sin(cj * 12.9898 + seed * 78.233) * 43758.5453);
  return smoothstep(-0.1, 0.7, Math.sin((ec - (cr - 0.5) * 0.2) * TAU)) * (0.8 + 0.4 * fract(cr * 7.13));
}
/** v1.5.0's echelon: one fixed period for every hull, the evenly dotted line. */
const echelonBefore = (ec: number) => smoothstep(-0.1, 0.7, Math.sin(ec * 6.2831));

interface Hull { hl: number; hb: number; spd: number }
/** STAMP_FRAG's moving-hull R channel (before × strength): Kelvin arms + transverse waves + bow wave. */
function kelvin(qx: number, qy: number, { hl, hb, spd }: Hull, seed: number, before = false): number {
  const sp = before
    ? smoothstep(0.8, 1.6, spd) * (0.35 + 0.65 * smoothstep(1.6, 5.0, spd)) * Math.min(1, Math.max(0.5, hl / 7))
    : smoothstep(0.45, 1.35, spd) * (0.48 + 0.52 * smoothstep(1.35, 3.8, spd)) * Math.min(1, Math.max(0.62, hl / 4.5));
  const u = hl * 0.75 - qx;
  const wl = hl * (3 + 4 * smoothstep(1.2, 6.0, spd));
  const arm = Math.abs(Math.abs(qy) - (hb * 0.6 + u * 0.354));
  const w = 0.5 + u * 0.018;
  const fall = Math.exp(-u / (wl * (before ? 0.5 : 0.42))) * smoothstep(0, hl * 0.4, u);
  const ec = u / Math.max(1.2, hb * 1.3) - Math.abs(qy) * 0.2069;
  let kel = Math.exp(-(arm * arm) / (w * w)) * fall * (before ? 0.25 + 0.75 * echelonBefore(ec) : 0.4 + 0.6 * echelon(ec, seed));
  const inside = smoothstep(0, 1, (hb * 0.6 + u * 0.354) - Math.abs(qy)) * (u >= 0 ? 1 : 0);
  kel += inside * Math.pow(0.5 + 0.5 * Math.cos(u * 6.2831 / Math.max(2, hl * 0.9)), 6) * fall * 0.18;
  const bx = (qx - hl * 0.9) / (hl * 0.12), by = qy / (hb * 1.05);
  return (kel + Math.exp(-(bx * bx + by * by)) * 0.45) * sp;
}
/** The ocean's white Kelvin foam from the live R channel (nC.r = its mean, 0.5 -> factor 1.0), now and in v1.5.0. */
const fKel = (r: number, fp: number) => smoothstep(0.16, 0.52, r) * 0.75 * (1 - 0.45 * smoothstep(1.0, 2.5, fp));
const fKelBefore = (r: number) => smoothstep(0.07, 0.38, r * 0.95) * 0.85;

/** Crest centres of one arm (argmax of the arm's echelon in each crest cell) over `n` crests. */
function crests(seed: number, n: number, ech = (ec: number) => echelon(ec, seed)): number[] {
  const out: number[] = [];
  for (let j = 0; j < n; j++) {
    let best = -1, at = j;
    for (let k = 0; k <= 1000; k++) {
      const ec = j - 0.25 + k / 1000, v = ech(ec);
      if (v > best) { best = v; at = ec; }
    }
    out.push(at);
  }
  return out;
}
const spacings = (c: number[]) => c.slice(1).map((v, i) => v - c[i]);
const std = (a: number[]) => { const m = a.reduce((s, v) => s + v, 0) / a.length; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length); };

describe("E12 feathered wakes", () => {
  it("jitters each crest of an arm by ±20 % of the spacing, per hull, where v1.5.0 printed an even dotted line", () => {
    let lo = Infinity, hi = -Infinity;
    const spreads: number[] = [];
    for (let s = 0; s < 60; s++) {
      const seed = (s / 60) * TAU, gaps = spacings(crests(seed, 40));
      lo = Math.min(lo, ...gaps); hi = Math.max(hi, ...gaps);
      spreads.push(std(gaps));
    }
    expect(lo).toBeGreaterThanOrEqual(0.8 - 1e-3);
    expect(hi).toBeLessThanOrEqual(1.2 + 1e-3);
    expect(Math.min(...spreads)).toBeGreaterThan(0.05);          // every wake is irregular …
    expect(std(spacings(crests(0, 40, echelonBefore)))).toBeLessThan(1e-3);   // … the old one was a metronome
  });

  it("is seamless across the crest cells and deterministic per seed; different hulls get different crests", () => {
    for (const seed of [0, 1.7, 4.2]) {
      let jump = 0;
      for (let k = 1; k <= 40000; k++) jump = Math.max(jump, Math.abs(echelon(k / 1000, seed) - echelon((k - 1) / 1000, seed)));
      expect(jump).toBeLessThan(0.02);                            // 1/1000 of a crest: no seam where the cells meet
      for (let j = 0; j < 40; j++) {
        expect(echelon(j - 0.25 - 1e-9, seed)).toBe(0);           // the cells meet in a trough, zero on both sides
        expect(echelon(j - 0.25 + 1e-9, seed)).toBe(0);
      }
      expect(crests(seed, 20)).toEqual(crests(seed, 20));
    }
    const a = crests(0.3, 20), b = crests(2.9, 20);
    expect(a.filter((v, i) => Math.abs(v - b[i]) > 0.01).length).toBeGreaterThan(10);
  });

  it("whitens only the first few crests behind a hull; the arm beyond is lighter water", () => {
    const hull: Hull = { hl: 10, hb: 3, spd: 4 };
    const white = (before: boolean) => {
      let n = 0, prev = false;
      for (let u = 0; u < 160; u += 0.05) {
        const qx = hull.hl * 0.75 - u, qy = hull.hb * 0.6 + u * 0.354;   // along the arm's centre line
        const r = kelvin(qx, qy, hull, 1.3, before), on = (before ? fKelBefore(r) : fKel(r, 0.5)) > 0.3;
        if (on && !prev) n++;
        prev = on;
      }
      return n;
    };
    expect(white(false)).toBeGreaterThanOrEqual(1);
    expect(white(false)).toBeLessThanOrEqual(6);
    expect(white(true)).toBeGreaterThan(white(false));           // v1.5.0: a longer row of white dashes
    // the arm still lightens the water past its white crests (the live R channel the body tint and normals read)
    const tail = kelvin(hull.hl * 0.75 - 40, hull.hb * 0.6 + 40 * 0.354, hull, 1.3);
    expect(tail).toBeGreaterThan(0.05);
    expect(fKel(tail, 0.5)).toBe(0);
    // a cruising skiff (1.86 m/s) now clears the fKel floor
    const skiff: Hull = { hl: 2.5, hb: 0.95, spd: 1.86 };
    let skiffPeak = 0;
    for (let u = 0; u < 30; u += 0.1) skiffPeak = Math.max(skiffPeak, fKel(kelvin(skiff.hl * 0.75 - u, skiff.hb * 0.6 + u * 0.354, skiff, 1.3), 0.5));
    expect(skiffPeak).toBeGreaterThan(0.05);
  });

  it("keeps the bow wave and the transverse waves, and fades the arms sooner behind the stern", () => {
    const hull: Hull = { hl: 10, hb: 3, spd: 4 };
    expect(kelvin(hull.hl * 0.9, 0, hull, 0)).toBeGreaterThan(0.3);                    // bow wave
    let transverse = 0;
    for (let u = 4; u < 20; u += 0.1) transverse = Math.max(transverse, kelvin(hull.hl * 0.75 - u, 0, hull, 0));
    expect(transverse).toBeGreaterThan(0.08);                                         // inside the wedge
    const wl = hull.hl * (3 + 4 * smoothstep(1.2, 6.0, hull.spd)), u = wl * 0.42;
    expect(Math.exp(-u / (wl * 0.42))).toBeCloseTo(Math.exp(-1), 12);
    expect(Math.exp(-u / (wl * 0.42))).toBeLessThan(Math.exp(-u / (wl * 0.5)));
  });

  it("calibrates the white threshold to .16, caps it at .75 and fades it by footprint far off", () => {
    expect(fKel(0.16, 0.5)).toBe(0);
    expect(fKel(1, 0.5)).toBeCloseTo(0.75, 12);
    for (let r = 0; r <= 2; r += 0.01) expect(fKel(r, 0.5)).toBeLessThanOrEqual(0.75);
    let prev = Infinity;
    for (let fp = 0; fp <= 3; fp += 0.05) { const v = fKel(1, fp); expect(v).toBeLessThanOrEqual(prev + 1e-12); prev = v; }
    expect(fKel(1, 1.0)).toBeCloseTo(0.75, 12);       // heart and closer: the full white
    expect(fKel(1, 2.5)).toBeCloseTo(0.75 * 0.55, 12);
  });

  it("carries the seed in the stamp's free component, through the service interface, from every fleet stamp", () => {
    const field = new WakeField([-100, -100, 100, 100], 64, 64);
    const svc: WakeService = field;
    const buf = (field as unknown as { bufB: Float32Array }).bufB;
    svc.stamp(1, 2, 3, 0, 1.5, 1, 6, 4.25);
    svc.stamp(1, 2, 0, 0, 1.5, 0.7);
    expect(Array.from(buf.slice(0, 8))).toEqual([1.5, 3, 1, 4.25, 1.5, 0, Math.fround(0.7), 0]);
    const live = (field as unknown as { liveMat: { vertexShader: string; fragmentShader: string } }).liveMat;
    expect(live.vertexShader).toContain("vW = w - sA.xy; vSeed = sB.w;");
    expect(live.fragmentShader).toContain("float fall = exp(-u / (wl * 0.42)) * smoothstep(0.0, hl * 0.4, u);");
    expect(live.fragmentShader).toContain("float ec = u / max(1.2, hb * 1.3) - abs(q.y) * 0.2069;");
    expect(live.fragmentShader).toContain("float cj = floor(ec + 0.25);");
    expect(live.fragmentShader).toContain("float cr = fract(sin(cj * 12.9898 + vSeed * 78.233) * 43758.5453);");
    expect(live.fragmentShader).toContain("float ech = smoothstep(-0.1, 0.7, sin((ec - (cr - 0.5) * 0.2) * 6.2831853)) * (0.8 + 0.4 * fract(cr * 7.13));");
    expect(live.fragmentShader).toContain("kel = exp(-(arm * arm) / (w * w)) * fall * (0.4 + 0.6 * ech);");
    expect(live.fragmentShader).toContain("kel += inside * pow(0.5 + 0.5 * cos(u * 6.2831 / max(2.0, hl * 0.9)), 6.0) * fall * 0.18;");
    expect(live.fragmentShader).toContain("kel = (kel + bow * 0.45) * sp;");
    expect(OCEAN_FRAG).toContain("float fKel = smoothstep(0.16, 0.52, live.r * (0.55 + 0.9 * fleck.r)) * 0.75 * (1.0 - 0.45 * smoothstep(1.0, 2.5, fp));");
    expect(OCEAN_FRAG).toContain("float fp = length(fwidth(xz));");
    // every hull and tug stamp in the fleet passes its own stable seed (optional ringScale allowed for collar-backed moored hulls)
    const fleet = readFileSync(resolve(__dirname, "../fleet/fleet-system.ts"), "utf8");
    const calls = fleet.match(/wake\.stamp\([^;]*\)/g) ?? [];
    expect(calls.length).toBe(6);
    for (const call of calls) expect(call).toMatch(/, (?:b\.phi(?:, ringScale)?|k \* 1\.7 \+ 0\.5)\)$/);
    // collar ringScale attenuates ONLY the green contact-foam output, never calm/slick or hull occlusion
    expect(live.fragmentShader).toContain("gl_FragColor = vec4(kel * k, (ring * k * (spd > 0.25 ? 0.45 : 0.7) + lip) * vRing, occl * min(k, 1.0) + meni, slick);");
    const ringBuf = (field as unknown as { bufRing: Float32Array }).bufRing;
    svc.stamp(1, 2, 0, 0, 1.5, 0.9, 6, 1.2, 0.32);
    expect(ringBuf[0]).toBe(1);
    expect(ringBuf[2]).toBeCloseTo(0.32, 5);
    field.dispose();
  });
});

describe("B11 wake resizing", () => {
  const internals = (wake: WakeField) => wake as unknown as {
    hist: THREE.WebGLRenderTarget[]; liveRT: THREE.WebGLRenderTarget; idx: number; count: number;
    decayDt: number; copy: FullscreenPass; decay: FullscreenPass;
  };

  it("copies both histories and every live channel before atomic rebind/disposal, preserving pending stamps and decay", () => {
    const wake = new WakeField([-100, -100, 100, 100]), state = internals(wake);
    const copies: Array<[THREE.Texture, THREE.WebGLRenderTarget]> = [];
    const blit = vi.spyOn(state.copy, "render").mockImplementation((_r, target) => { copies.push([state.copy.material.uniforms.uSource.value as THREE.Texture, target!]); });
    state.idx = 1; state.decayDt = 0.03;
    wake.stamp(1, 2, 3, 0, 1, 0.7, 4);
    const pending = wake.preparationEntries();
    expect(pending.slice(0, 2).map((entry) => entry.target())).toEqual([state.hist[1], state.liveRT]);
    const renderer = {} as THREE.WebGLRenderer;
    for (const size of [1024, 2048, 1024]) {
      const previous = [...state.hist, state.liveRT], oldTextures = previous.map((target) => target.texture);
      let rebound = false, disposed = 0;
      for (const target of previous) target.addEventListener("dispose", () => { expect(rebound).toBe(true); disposed++; });
      copies.length = 0;
      const rebind = vi.fn(() => {
        rebound = true;
        expect(disposed).toBe(0);
        expect(wake.texture).toBe(state.hist[1].texture);
        expect(wake.live).toBe(state.liveRT.texture);
        expect(oldTextures).not.toContain(wake.texture);
        expect(copies.map(([source]) => source)).toEqual(oldTextures);
      });
      wake.resize(renderer, size, rebind);
      expect(rebind).toHaveBeenCalledOnce(); expect(disposed).toBe(3);
      expect(copies.map(([, target]) => [target.width, target.height])).toEqual([[size, size], [size, size], [size, size]]);
      expect(state.hist.map((target) => [target.texture.format, target.texture.type])).toEqual([[THREE.RedFormat, THREE.HalfFloatType], [THREE.RedFormat, THREE.HalfFloatType]]);
      expect(state.liveRT.texture.format).toBe(THREE.RGBAFormat);
      expect(state.decay.material.uniforms.uTexel.value.toArray()).toEqual([1 / size, 1 / size]);
      expect([state.idx, state.count, state.decayDt]).toEqual([1, 1, 0.03]);
      expect(pending[0].target()).toBe(state.hist[1]);
      expect(pending[1].target()).toBe(state.liveRT);
      blit.mockClear(); wake.resize(renderer, size, rebind);
      expect(blit).not.toHaveBeenCalled(); expect(rebind).toHaveBeenCalledOnce();
    }
    blit.mockRestore(); wake.dispose();
  });

  it("keeps old textures bound and releases partial replacements when a blit fails", () => {
    const wake = new WakeField([-100, -100, 100, 100]), state = internals(wake);
    const previous = [...state.hist, state.liveRT], oldTexture = wake.texture, oldLive = wake.live;
    const oldDispose = vi.fn(); for (const target of previous) target.addEventListener("dispose", oldDispose);
    const released = vi.fn(), blit = vi.spyOn(state.copy, "render").mockImplementation((_r, target) => {
      target!.addEventListener("dispose", released); throw new Error("copy failed");
    });
    const publish = vi.fn();
    expect(() => wake.resize({} as THREE.WebGLRenderer, 1024, publish)).toThrow("copy failed");
    expect(publish).not.toHaveBeenCalled(); expect(oldDispose).not.toHaveBeenCalled(); expect(released).toHaveBeenCalledOnce();
    expect(wake.texture).toBe(oldTexture); expect(wake.live).toBe(oldLive);
    expect(state.copy.material.uniforms.uSource.value).toBeNull();
    blit.mockRestore(); wake.dispose();
  });
});

it("clears both history buffers and queued stamps at a resume boundary, restoring renderer state", async () => {
  const field = new WakeField([-10, -10, 10, 10], 8, 8);
  field.stamp(0, 0, 2, 0, 1, 1);
  const previous = {}, targets: unknown[] = [];
  let clearColor = new THREE.Color(0x112233), clearAlpha = 0.7, target: unknown = previous, clears = 0;
  const renderer = {
    getRenderTarget: () => target, setRenderTarget: (v: unknown) => { target = v; targets.push(v); },
    getClearAlpha: () => clearAlpha, getClearColor: (out: THREE.Color) => out.copy(clearColor),
    setClearColor: (v: number | THREE.Color, a: number) => { clearColor = new THREE.Color(v); clearAlpha = a; },
    clear: () => { clears++; },
  };
  field.clear(renderer as never);
  expect(clears).toBe(3); expect(targets).toHaveLength(4); expect(target).toBe(previous);
  expect(clearColor.getHex()).toBe(0x112233); expect(clearAlpha).toBe(0.7);
  expect((field as unknown as { count: number }).count).toBe(0);
  field.dispose();
});

describe("WakeField RGBA16F persistent foam and stationary channels", () => {
  const internals = (wake: WakeField) => wake as unknown as {
    hist: THREE.WebGLRenderTarget[];
    liveRT: THREE.WebGLRenderTarget | null;
    liveFallback: THREE.DataTexture;
    rgbaCompileRT: THREE.WebGLRenderTarget;
    liveCompileRT: THREE.WebGLRenderTarget;
    decayRgba: FullscreenPass;
    copy: FullscreenPass;
    stationaryMat: THREE.ShaderMaterial;
    trailMat: THREE.ShaderMaterial;
    mesh: THREE.Mesh;
  };

  function makeMockRenderer() {
    let target: THREE.WebGLRenderTarget | null = null;
    let clearColor = new THREE.Color(0x112233);
    let clearAlpha = 0.5;
    return {
      autoClear: true,
      getRenderTarget: () => target,
      setRenderTarget: vi.fn((t: THREE.WebGLRenderTarget | null) => { target = t; }),
      getClearAlpha: () => clearAlpha,
      getClearColor: (out: THREE.Color) => out.copy(clearColor),
      setClearColor: vi.fn((v: number | THREE.Color, a = 1) => { clearColor = new THREE.Color(v); clearAlpha = a; }),
      clear: vi.fn(),
      render: vi.fn(),
    };
  }

  it("allocates RGBA16F ping-pong history, drops liveRT to 1×1 zero fallback, and names profiler materials", () => {
    const mode: WakeMode = "rgba16f";
    const wake = new WakeField([-500, -500, 500, 500], 1024, 1024, mode);
    const state = internals(wake);
    expect(wake.wakeMode).toBe("rgba16f");
    expect(state.liveRT).toBeNull();
    expect(wake.live).toBe(state.liveFallback);
    expect(wake.live).toBeInstanceOf(THREE.DataTexture);
    expect(state.hist.map((rt) => [rt.width, rt.height, rt.texture.format, rt.texture.type])).toEqual([
      [1024, 1024, THREE.RGBAFormat, THREE.HalfFloatType],
      [1024, 1024, THREE.RGBAFormat, THREE.HalfFloatType],
    ]);
    expect(state.decayRgba.material.name).toBe("hb_wake_decay_rgba");
    expect(state.stationaryMat.name).toBe("hb_wake_stationary");
    expect(state.stationaryMat.blending).toBe(THREE.CustomBlending);
    expect(state.stationaryMat.blendEquation).toBe(THREE.MaxEquation);
    expect(state.stationaryMat.blendEquationAlpha).toBe(THREE.MaxEquation);
    expect(state.trailMat.fragmentShader).toContain("uDt * 0.85, 0.0, 0.0, 0.0);");
    expect(WAKE_DECAY_RGBA_FRAG).toContain("texture2D(uPrev, vUv).a * uDecayOcc");
    expect(WAKE_STATIONARY_FRAG).toContain("gl_FragColor = vec4(0.0, contactFoam, slick, hullOcc);");

    // Preparation entries resolve cleanly to valid targets in RGBA16F mode (liveCompileRT for inactive liveMat)
    const entries = wake.preparationEntries();
    expect(entries).toHaveLength(7);
    expect(entries[1].target()).toBe(state.liveCompileRT);
    expect(entries[5].target()).toBe(state.hist[1]);
    expect(entries[6].target()).toBe(state.hist[1]);
    wake.dispose();
  });

  it("switches cleanly between r16f and rgba16f via setMode with zero A=1 flash and atomic rebind/disposal", () => {
    const wake = new WakeField([-200, -200, 200, 200], 512, 512, "r16f");
    const state = internals(wake);
    const masks: number[][] = [];
    const targets: THREE.WebGLRenderTarget[] = [];
    const blit = vi.spyOn(state.copy, "render").mockImplementation((_r, target) => {
      masks.push((state.copy.material.uniforms.uMask.value as THREE.Vector4).toArray());
      targets.push(target!);
    });
    const renderer = {} as THREE.WebGLRenderer;

    // r16f -> rgba16f: copies 2 hist targets with mask (1,0,0,0), disposes old hist + liveRT AFTER rebind
    const oldR16f = [...state.hist, state.liveRT!];
    let rebound = false, disposed = 0;
    for (const rt of oldR16f) rt.addEventListener("dispose", () => { expect(rebound).toBe(true); disposed++; });
    const rebindUp = vi.fn(() => {
      rebound = true;
      expect(disposed).toBe(0);
      expect(wake.wakeMode).toBe("rgba16f");
      expect(state.liveRT).toBeNull();
      expect(wake.live).toBe(state.liveFallback);
      expect(wake.texture.format).toBe(THREE.RGBAFormat);
    });
    wake.setMode(renderer, "rgba16f", 2048, rebindUp);
    expect(rebindUp).toHaveBeenCalledOnce();
    expect(disposed).toBe(3);
    expect(masks).toEqual([[1, 0, 0, 0], [1, 0, 0, 0]]);
    expect(targets.map((rt) => [rt.width, rt.texture.format])).toEqual([
      [2048, THREE.RGBAFormat],
      [2048, THREE.RGBAFormat],
    ]);

    // Resize inside rgba16f copies only 2 hist targets (liveRT stays null)
    masks.length = 0; targets.length = 0;
    const oldRgba = [...state.hist];
    let rgbaDisposed = 0;
    for (const rt of oldRgba) rt.addEventListener("dispose", () => { rgbaDisposed++; });
    wake.resize(renderer, 1024, vi.fn());
    expect(rgbaDisposed).toBe(2);
    expect(masks).toEqual([[1, 1, 1, 1], [1, 1, 1, 1]]);
    expect(state.liveRT).toBeNull();

    // rgba16f -> r16f: recreates liveRT (cleared via uMask 0,0,0,0) and restores R16F hist
    masks.length = 0; targets.length = 0;
    wake.setMode(renderer, "r16f", 1024, vi.fn());
    expect(wake.wakeMode).toBe("r16f");
    expect(state.liveRT).not.toBeNull();
    expect(wake.live).toBe(state.liveRT!.texture);
    expect(masks).toEqual([[1, 1, 1, 1], [1, 1, 1, 1], [0, 0, 0, 0]]);
    expect(targets.map((rt) => rt.texture.format)).toEqual([THREE.RedFormat, THREE.RedFormat, THREE.RGBAFormat]);

    blit.mockRestore();
    wake.dispose();
  });

  it("runs RGBA16F decay with downwind advection, and stationary stamping without touching liveRT", () => {
    const wake = new WakeField([-500, -500, 500, 500], 1024, 1024, "rgba16f");
    const state = internals(wake);
    wake.storm = 0.8;
    wake.lee.set(1, 0);

    const decaySpy = vi.spyOn(state.decayRgba, "render").mockImplementation(() => {});
    const r = makeMockRenderer();
    const prev = new THREE.WebGLRenderTarget(16, 16);
    r.setRenderTarget(prev);
    r.setRenderTarget.mockClear();

    const matsDrawn: THREE.Material[] = [];
    r.render.mockImplementation(() => { matsDrawn.push(state.mesh.material as THREE.Material); });

    // Frame 1: no decay yet, draws trailMat + stationaryMat into hist[0]
    wake.stamp(10, 20, 3, 0, 2, 1, 6, 1.1);
    wake.stamp(30, 40, 0, 0, 2, 1.35, 6, 2.2, 0.5);
    wake.update(r as unknown as THREE.WebGLRenderer, 0.016);
    expect(decaySpy).not.toHaveBeenCalled();
    expect(r.clear).not.toHaveBeenCalled();
    expect(matsDrawn).toEqual([state.trailMat, state.stationaryMat]);
    expect(r.getRenderTarget()).toBe(prev);

    // Frame 2: runs decayRgba with storm-scaled tauFoam (2.8 + 2.0 * 0.8 = 4.4 s) and downwind advection
    matsDrawn.length = 0;
    wake.stamp(30, 40, 0, 0, 2, 0.9, 6, 2.2);
    wake.update(r as unknown as THREE.WebGLRenderer, 0.016);
    expect(decaySpy).toHaveBeenCalledOnce();
    const u = state.decayRgba.material.uniforms;
    expect(u.uDecayFoam.value).toBeCloseTo(Math.exp(-0.032 / 4.4), 6);
    expect(u.uDecaySlick.value).toBeCloseTo(Math.exp(-0.032 / 0.35), 6);
    expect(u.uDecayOcc.value).toBeCloseTo(Math.exp(-0.032 / 0.25), 6);
    expect((u.uAdvect.value as THREE.Vector2).x).toBeGreaterThan(0);
    expect((u.uAdvect.value as THREE.Vector2).y).toBeCloseTo(0, 8);
    expect(matsDrawn).toEqual([state.trailMat, state.stationaryMat]);

    // Clear in RGBA16F mode clears only the 2 hist targets and restores state
    r.clear.mockClear();
    wake.clear(r as unknown as THREE.WebGLRenderer);
    expect(r.clear).toHaveBeenCalledTimes(2);
    expect(r.getRenderTarget()).toBe(prev);

    decaySpy.mockRestore();
    prev.dispose();
    wake.dispose();
  });
});

describe("WakeField idle gating", () => {
  function mockRenderer() {
    let target: THREE.WebGLRenderTarget | null = null;
    let clearColor = new THREE.Color(0x112233);
    let clearAlpha = 0.5;
    return {
      autoClear: true,
      getRenderTarget: () => target,
      setRenderTarget: vi.fn((t: THREE.WebGLRenderTarget | null) => { target = t; }),
      getClearAlpha: () => clearAlpha,
      getClearColor: (out: THREE.Color) => out.copy(clearColor),
      setClearColor: vi.fn((v: number | THREE.Color, a = 1) => { clearColor = new THREE.Color(v); clearAlpha = a; }),
      clear: vi.fn(),
      render: vi.fn(),
    };
  }

  it("skips the decay pass and offscreen clears when fresh and fades to idle after the last stamp decays", () => {
    const rgba = new WakeField([-100, -100, 100, 100], 64, 64, "rgba16f");
    const state = rgba as unknown as { decayRgba: FullscreenPass };
    const decay = vi.spyOn(state.decayRgba, "render").mockImplementation(() => {});
    const r = mockRenderer();
    rgba.update(r as unknown as THREE.WebGLRenderer, 0.016);
    expect(decay).not.toHaveBeenCalled();
    expect(r.render).not.toHaveBeenCalled();
    expect(r.clear).not.toHaveBeenCalled();

    rgba.stamp(0, 0, 2, 0, 1, 1);
    rgba.update(r as unknown as THREE.WebGLRenderer, 0.016);
    expect(r.render).toHaveBeenCalled();
    const decaysAfterStamp = decay.mock.calls.length;
    for (let i = 0; i < WAKE_IDLE_SECONDS; i++) rgba.update(r as unknown as THREE.WebGLRenderer, 1);
    expect(decay.mock.calls.length).toBeGreaterThan(decaysAfterStamp);
    const settledDecays = decay.mock.calls.length, settledRenders = r.render.mock.calls.length;
    rgba.update(r as unknown as THREE.WebGLRenderer, 1);
    rgba.update(r as unknown as THREE.WebGLRenderer, 1);
    expect(decay.mock.calls.length).toBe(settledDecays);
    expect(r.render.mock.calls.length).toBe(settledRenders);
    decay.mockRestore();
    rgba.dispose();
  });

  it("clears the r16f live target once on going idle, then stops decaying and clearing", () => {
    const wake = new WakeField([-100, -100, 100, 100], 64, 64, "r16f");
    const state = wake as unknown as { decay: FullscreenPass };
    const decay = vi.spyOn(state.decay, "render").mockImplementation(() => {});
    const r = mockRenderer();
    wake.update(r as unknown as THREE.WebGLRenderer, 0.016);
    expect(r.clear).not.toHaveBeenCalled();
    expect(r.render).not.toHaveBeenCalled();
    wake.stamp(0, 0, 2, 0, 1, 1);
    wake.update(r as unknown as THREE.WebGLRenderer, 0.016);
    const clearsAfterStamp = r.clear.mock.calls.length;
    expect(clearsAfterStamp).toBeGreaterThan(0);
    wake.update(r as unknown as THREE.WebGLRenderer, 0.016);
    expect(r.clear.mock.calls.length).toBe(clearsAfterStamp + 1); // one clear removes the previous live frame
    const settledClears = r.clear.mock.calls.length;
    for (let i = 0; i < 4; i++) wake.update(r as unknown as THREE.WebGLRenderer, 0.016);
    expect(r.clear.mock.calls.length).toBe(settledClears); // no repeat clear while history still decays
    for (let i = 0; i < WAKE_IDLE_SECONDS; i++) wake.update(r as unknown as THREE.WebGLRenderer, 1);
    const settledDecays = decay.mock.calls.length, settledRenders = r.render.mock.calls.length;
    wake.update(r as unknown as THREE.WebGLRenderer, 1);
    expect(decay.mock.calls.length).toBe(settledDecays);
    expect(r.render.mock.calls.length).toBe(settledRenders);
    decay.mockRestore();
    wake.dispose();
  });
});

/** P2-08 the v3 wake & spray ink (WakeCollars, SpraySystem), and a TS twin of its GLSL night cap. */
describe("P2-08 woodblock wake ink (WB_WAKE_INK)", () => {
  const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  /** TS twin of WB_WAKE_INK_GLSL wbWakeInk(ink): the display luminance (× exposure) of the printed ink. */
  const printedY = (ink: THREE.Color, exposure: number, ladderRef: number, night: number) => {
    const inv = 1 / Math.max(exposure, 1e-3);
    const y = luma(ink) * inv * exposure;
    const cap = Math.min(1, (WB_WAKE_INK.nightCap * ladderRef) / Math.max(y, 1e-4));
    const k = 1 + (cap - 1) * Math.min(1, Math.max(0, night));
    return luma(ink) * inv * k * exposure;
  };

  it("keeps both inks outside the One Scarlet and the One Warm-Hue guard", () => {
    for (const hex of [WB_WAKE_INK.day, WB_WAKE_INK.night]) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), hex).toBe(false);
    }
  });

  it("caps the printed ink by night at 0.12 × uWbLadderRef, ratio-only, at any exposure; day ink is ÷ exposure only", () => {
    expect(WB_WAKE_INK.nightCap).toBe(0.12);
    expect(WB_WAKE_INK_GLSL).toContain("vec3 c = ink / max(uWbExposure, 1e-3);");
    expect(WB_WAKE_INK_GLSL).toContain("min(1.0, 0.12 * uWbLadderRef / max(y, 1e-4))");
    expect(WB_WAKE_INK_GLSL).toContain("clamp(uNight, 0.0, 1.0)");
    expect(WB_WAKE_INK_GLSL).not.toMatch(/\b(fwidth|dFdx|dFdy)\b/);
    const ink = new THREE.Color();
    for (const exposure of [0.8, 1, 1.34, 2]) {
      for (const ref of [WB_FINISHED_BEACON, 0.5, 1]) {
        expect(printedY(wbWakeInkColor(ink, 1), exposure, ref, 1)).toBeLessThanOrEqual(0.12 * ref + 1e-9);
        // by day the print is the pigment itself after the post's exposure (a stroke, never pushed past it)
        expect(printedY(wbWakeInkColor(ink, 0), exposure, ref, 0)).toBeCloseTo(luma(new THREE.Color(WB_WAKE_INK.day)), 9);
      }
    }
    // the night ink alone would print well above the cap: the cap, not the pigment, holds it
    expect(luma(wbWakeInkColor(ink, 1)) * 1.34).toBeGreaterThan(0.12 * WB_FINISHED_BEACON);
  });

  it("lerps day → night ink in linear light without allocating, and tolerates a non-finite night", () => {
    const out = new THREE.Color();
    expect(wbWakeInkColor(out, 0).equals(new THREE.Color(WB_WAKE_INK.day))).toBe(true);
    expect(wbWakeInkColor(out, 1).equals(new THREE.Color(WB_WAKE_INK.night))).toBe(true);
    expect(wbWakeInkColor(out, Number.NaN).equals(new THREE.Color(WB_WAKE_INK.day))).toBe(true);
    expect(wbWakeInkColor(out, 0.5)).toBe(out);
  });
});
