import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  HELIO_BRONZE, HELIO_CYCLE_S, HELIO_FLASH_S, HELIO_GAP_S, HELIO_HONEY, HELIO_RUNG, heliographChainAt,
  heliographFlashes, heliographFrom, heliographNightGain, heliographPlots, heliographPulse, heliographSignal, type HeliographStore,
} from "./heliograph";
import { inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { chainSlug } from "../model/classify";
import type { HarbourModel } from "../model/types";

describe("the Heliograph of the Eight Ports", () => {
  it("reads chain health as a flash cadence, and no score as no flash", () => {
    expect(heliographFlashes(92)).toBe(1);
    expect(heliographFlashes(70)).toBe(1);
    expect(heliographFlashes(55)).toBe(2);
    expect(heliographFlashes(12)).toBe(3);
    expect(heliographFlashes(null)).toBe(0);
    expect(heliographFlashes(undefined)).toBe(0);
    expect(heliographFlashes(Number.NaN)).toBe(0);
  });

  it("goes calm when chains or stablecoins are not current (honest silence)", () => {
    expect(heliographSignal("current", "current", 80)).toBe(1);
    for (const f of ["stale", "unknown", "unavailable", undefined] as const) {
      expect(heliographSignal(f, "current", 80)).toBe(0);
      expect(heliographSignal("current", f, 20)).toBe(0);
    }
  });

  it("pulses its flashes at the head of each cycle and rests between", () => {
    const peak = (n: number) => Math.max(...Array.from({ length: 900 }, (_, i) => heliographPulse(i * 0.01, n)));
    expect(peak(1)).toBeCloseTo(1, 3);
    expect(heliographPulse(1, 0)).toBe(0);
    // count the flashes in one cycle
    for (const n of [1, 2, 3]) {
      let flashes = 0, on = false;
      for (let t = 0; t < HELIO_CYCLE_S; t += 0.005) {
        const p = heliographPulse(t, n);
        if (!on && p > 0.5) { flashes++; on = true; } else if (on && p < 0.1) on = false;
      }
      expect(flashes).toBe(n);
    }
    // the rest of the cycle is dark, and the cycle repeats (negative clocks too)
    expect(heliographPulse(3 * HELIO_GAP_S + HELIO_FLASH_S + 0.5, 3)).toBe(0);
    expect(heliographPulse(0.25 + HELIO_CYCLE_S, 1)).toBeCloseTo(heliographPulse(0.25, 1), 9);
    expect(heliographPulse(0.25 - HELIO_CYCLE_S, 1)).toBeCloseTo(heliographPulse(0.25, 1), 9);
    expect(HELIO_FLASH_S).toBeLessThan(HELIO_GAP_S);
  });

  it("never wears scarlet: bronze and honey sit outside the One Scarlet and the warm-hue guard", () => {
    for (const hex of [HELIO_BRONZE, HELIO_HONEY]) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), hex).toBe(false);
    }
  });

  it("holds the night bead ON the outer-port rung (Law 4), whatever the exposure", () => {
    expect(HELIO_RUNG).toBe(NIGHT_LUMINANCE_LADDER.outerPort);
    const c = new THREE.Color(HELIO_HONEY);
    const luma = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    for (const [exp, ref] of [[1, 1], [0.6, 1], [1.4, 0.8]] as const) {
      const displayed = heliographNightGain(exp, ref) * luma * exp;
      expect(displayed).toBeCloseTo(HELIO_RUNG * ref, 6);
      expect(displayed).toBeLessThan(NIGHT_LUMINANCE_LADDER.civicDataFire * ref);
    }
  });

  it("maps each topmast to its office's chain, and the model to flashes per chain", () => {
    const plots = heliographPlots([
      { kind: "harbour-office:ethereum", position: [10, 3, 20] },
      { kind: "harbour-office:hyperliquid-l1", position: [300, 2, -40] },
      { kind: "customs", position: [150, 34, -78] },
    ]);
    expect(plots).toEqual([{ chain: "ethereum", x: 10, z: 20 }, { chain: "hyperliquid-l1", x: 300, z: -40 }]);
    const store: HeliographStore = { plots, flashes: new Map(), version: 0 };
    expect(heliographChainAt(12, 24, 30, store)).toBe("ethereum");
    expect(heliographChainAt(296, -35, 30, store)).toBe("hyperliquid-l1");
    expect(heliographChainAt(150, -78, 30, store)).toBeNull();
    expect(heliographPlots(undefined)).toEqual([]);
    expect(chainSlug(" Hyperliquid L1 ")).toBe("hyperliquid-l1");

    const truth = (chains: string, stablecoins: string) => ({ chains: { state: chains }, stablecoins: { state: stablecoins } });
    const model = (chains: string, stablecoins: string) => ({
      harbours: [{ chain: "Ethereum", healthScore: 81 }, { chain: "Hyperliquid L1", healthScore: 44 }, { chain: "Tron", healthScore: null }],
      truth: truth(chains, stablecoins),
    }) as unknown as Pick<HarbourModel, "harbours" | "truth">;
    const out = new Map<string, number>([["stale", 2]]);
    expect([...heliographFrom(model("current", "current"), out)]).toEqual([["ethereum", 1], ["hyperliquid-l1", 3]]);
    expect(heliographFrom(model("stale", "current"), out).size).toBe(0);
    expect(heliographFrom(model("current", "unavailable"), out).size).toBe(0);
    expect(heliographFrom(null, out).size).toBe(0);
  });
});
