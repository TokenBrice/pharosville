import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { TORO_MAX, TORO_PER_COIN, TORO_PREVIEW } from "../fleet/toro-nagashi";
import { toroPlan, WASHI_MAX, washiAt, WashiStrips } from "./toro-nagashi";

const today = new Date(2026, 11, 20, 12);   // 20 December 2026
const site = { x: 0, z: 0, rx: 10, rz: 20, y: 1 };

describe("tōrō-nagashi, complete: today's plan from the recorded death dates only", () => {
  it("groups exact-date anniversaries by their date, each coin once", () => {
    const plan = toroPlan([
      { id: "a", symbol: "AAA", deathDate: "2022-12-20" },
      { id: "b", symbol: "BBB", deathDate: "2022-12-20" },
      { id: "c", symbol: "CCC", deathDate: "2019-12-20" },
      { id: "a", symbol: "AAA", deathDate: "2022-12-20" },
      { id: "d", symbol: "DDD", deathDate: "2023-12-21" },
      { id: "e", symbol: "EEE", deathDate: "2026-12-20" },   // died today: not an anniversary
    ], today);
    expect(plan.groups.map((g) => [g.date, g.years, g.coins.map((c) => c.id)])).toEqual([
      ["2019-12-20", 7, ["c"]],
      ["2022-12-20", 4, ["a", "b"]],
    ]);
    expect(plan.lanterns).toBe(3 * TORO_PER_COIN);
    expect(plan.washi).toEqual([]);
  });

  it("floats an unprinted washi strip, never a lit lantern, for a wreck whose record holds only a month", () => {
    const plan = toroPlan([
      { id: "m", symbol: "MMM", deathDate: "2021-12" },
      { id: "n", symbol: "NNN", deathDate: "2021-11" },
      { id: "y", symbol: "YYY", deathDate: "2020" },
      { id: "z", symbol: "ZZZ", deathDate: "" },
    ], today);
    expect(plan.groups).toEqual([]);
    expect(plan.lanterns).toBe(0);
    expect(plan.washi).toEqual([{ id: "m", symbol: "MMM", years: 5 }]);
    const many = toroPlan(Array.from({ length: 20 }, (_, i) => ({ id: `w${i}`, symbol: `W${i}`, deathDate: "2020-12" })), today);
    expect(many.washi).toHaveLength(WASHI_MAX);
  });

  it("caps the lanterns, and the dev preview floats some without faking a date", () => {
    const lots = Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, symbol: `X${i}`, deathDate: "2020-12-20" }));
    expect(toroPlan(lots, today).lanterns).toBe(TORO_MAX);
    const none = toroPlan([], today, true);
    expect(none.lanterns).toBe(TORO_PREVIEW);
    expect(none.groups).toEqual([]);
  });
});

describe("the washi strips", () => {
  it("drift in lanes between the lanterns', fading in at the head and out at the tail, allocation-free", () => {
    const out: [number, number, number, number] = [0, 0, 0, 0];
    expect(washiAt(site, 0, 2, 0, out)).toBe(out);
    for (let t = 0; t < 200; t += 7) for (let i = 0; i < 3; i++) {
      const [x, z, fade] = washiAt(site, i, 3, t, out);
      expect(Math.abs(x)).toBeLessThanOrEqual(site.rx);
      expect(z).toBeLessThanOrEqual(site.z + site.rz + 1e-9);
      expect(z).toBeGreaterThanOrEqual(site.z - site.rz - 1e-9);
      expect(fade).toBeGreaterThanOrEqual(0); expect(fade).toBeLessThanOrEqual(1);
    }
  });

  it("is hidden with none, lit paper (never emissive), and holds still under reduced motion", () => {
    const w = new WashiStrips(site);
    expect(w.mesh.visible).toBe(false);
    const mat = w.mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHex()).toBe(0);
    w.setCount(3);
    expect(w.mesh.visible).toBe(true);
    expect(w.mesh.count).toBe(3);
    w.update(1, true);
    const before = Float32Array.from(w.mesh.instanceMatrix.array as Float32Array);
    w.update(5, false);
    expect(Array.from(w.mesh.instanceMatrix.array as Float32Array)).toEqual(Array.from(before));
    w.setCount(99);
    expect(w.count).toBe(WASHI_MAX);
    w.setCount(0);
    expect(w.mesh.visible).toBe(false);
    w.dispose();
  });
});
