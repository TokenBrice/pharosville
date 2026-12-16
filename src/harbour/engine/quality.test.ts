import { describe, expect, it } from "vitest";
import { backingDpr, backingLimitsFor, TIERS, initialRungFor, ladderFor, parseTier } from "./quality";

describe("quality ladder", () => {
  it("never renders above the device pixel ratio and dedupes rungs", () => {
    const one = ladderFor(1);
    expect(one.map((r) => `${r.tier}@${r.dpr}`)).toEqual(["low@0.5", "low@0.67", "low@0.8", "low@1", "medium@1", "high@1"]);
    const two = ladderFor(2);
    expect(two[two.length - 1]).toEqual({ tier: "high", dpr: 2 });
    expect(ladderFor(3)[ladderFor(3).length - 1].dpr).toBe(2);
    for (const r of ladderFor(1.5)) expect(r.dpr).toBeLessThanOrEqual(1.5);
    expect(ladderFor(0.8).map((r) => r.dpr)).toEqual([0.5, 0.67, 0.8, 0.8, 0.8]);
    expect(ladderFor(0.4).map((r) => r.dpr)).toEqual([0.4, 0.4, 0.4]);
  });

  it("keeps tier floors while deduplicating ceiling-clamped resolution states", () => {
    const capped = ladderFor(2, 0.7);
    expect(capped).toEqual([{ tier: "low", dpr: 0.5 }, { tier: "low", dpr: 0.67 }, { tier: "low", dpr: 0.7 }, { tier: "medium", dpr: 0.7 }, { tier: "high", dpr: 0.7 }]);
    expect(ladderFor(2).filter((r) => r.tier !== "low").every((r) => r.dpr >= 1.25)).toBe(true);
  });

  it("starts integrated GPUs at Medium 1.5 and discrete GPUs at the top", () => {
    const l = ladderFor(2);
    expect(l[initialRungFor("ANGLE (Apple, Apple M2, OpenGL 4.1)", l)]).toEqual({ tier: "medium", dpr: 1.5 });
    expect(l[initialRungFor("ANGLE (Intel, Intel(R) Iris(R) Xe Graphics)", l)]).toEqual({ tier: "medium", dpr: 1.5 });
    expect(initialRungFor("ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 5070 Ti)", l)).toBe(l.length - 1);
    expect(initialRungFor("SwiftShader", l)).toBe(0);
  });

  it("starts phone and tablet GPUs, and any coarse-pointer device, at Medium 1.5", () => {
    const l = ladderFor(2.625);
    const medium = { tier: "medium", dpr: 1.5 };
    expect(l[initialRungFor("ANGLE (Qualcomm, Adreno (TM) 830, OpenGL ES 3.2)", l)]).toEqual(medium);
    expect(l[initialRungFor("Mali-G715", l)]).toEqual(medium);
    expect(l[initialRungFor("Apple GPU", l)]).toEqual(medium);
    expect(l[initialRungFor("PowerVR Rogue GE8320", l)]).toEqual(medium);
    expect(l[initialRungFor("ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 4060 Laptop GPU)", l, true)]).toEqual(medium);
    expect(l[l.length - 1].dpr).toBe(2);
    expect(parseTier("low")).toBe("low");
    expect(parseTier("ultra")).toBeNull();
  });

  it("refreshes interval-driven shadows at most every other frame on every tier (P0-02: High live at 30 Hz)", () => {
    expect([TIERS.low.shadowMapSize, TIERS.medium.shadowMapSize, TIERS.high.shadowMapSize]).toEqual([1024, 2048, 4096]);
    expect(TIERS.low.shadowInterval).toBe(1 / 15);
    expect(TIERS.medium.shadowInterval).toBe(1 / 30);
    expect(TIERS.high.shadowInterval).toBe(1 / 30);
    expect(TIERS.high.shadowMinFrames).toBe(2);
    expect(TIERS.medium.shadowMinFrames).toBe(2);
    expect(TIERS.low.shadowMinFrames).toBe(2);
  });
});

describe("hard backing limits", () => {
  it.each([
    [4096, 8192, [16384, 16384], { width: 4096, height: 4096 }],
    [16384, 2048, [16384, 16384], { width: 2048, height: 2048 }],
    [16384, 8192, [4096, 2048], { width: 4096, height: 2048 }],
  ])("uses the tightest texture, renderbuffer and viewport bounds", (texture, renderbuffer, viewport, expected) => {
    const gl = {
      MAX_TEXTURE_SIZE: 1, MAX_RENDERBUFFER_SIZE: 2, MAX_VIEWPORT_DIMS: 3,
      getParameter: (p: number) => p === 1 ? texture : p === 2 ? renderbuffer : new Int32Array(viewport),
    } as unknown as WebGL2RenderingContext;
    expect(backingLimitsFor(gl)).toEqual(expected);
  });

  it("clamps before allocation against hard dimensions and the 4 MP ceiling", () => {
    const limits = { width: 4096, height: 2048 };
    expect(backingDpr(1000, 700, 2, limits)).toBe(2);
    expect(backingDpr(4000, 1000, 2, limits)).toBe(1);
    expect(backingDpr(1000, 4000, 2, limits)).toBe(0.512);
    expect(backingDpr(8000, 4000, 1, limits)).toBe(Math.sqrt(0.125));
  });

  it.each([[3840, 2160], [2560, 1600], [1600, 2560], [9000, 4000]])("budgets %i×%i CSS pixels before any tier or override allocates", (width, height) => {
    const dpr = backingDpr(width, height, 2, { width: 16384, height: 16384 });
    expect(Math.floor(width * dpr) * Math.floor(height * dpr)).toBeLessThanOrEqual(4_000_000);
    expect(dpr).toBeCloseTo(Math.sqrt(4_000_000 / (width * height)));
  });
});
