import { describe, expect, it } from "vitest";
import layout from "../data/layout.json";
import { hexToHsl, isAlarmScarlet } from "../world/woodblock-palette";
import {
  KOI_ASAGI_COAT, KOI_COATS, KOI_COUNT, KOI_PATH_MAX, KOI_PIGMENTS, KOI_RIPPLE_GAP, KOI_RIPPLE_LIFE, KOI_RIPPLE_SLOTS, KOI_SCALE,
  KoiRippleRitual, koiAt, koiPaths, lagoonFrom, type KoiLagoon,
} from "./koi";

type Island = { id: string; land: Array<{ holes: Array<Array<[number, number]>> }> };
const hole = (layout as unknown as { islands: Island[] }).islands.find((i) => i.id === "stroll-garden")!.land[0].holes[0];

describe("the Stroll Garden's koi (v3 archipelago life, printed in the Koi Lagoon)", () => {
  it("swim the Koi Lagoon the island actually carves (its hole in the coast)", () => {
    const l = lagoonFrom(hole)!;
    expect(l.x).toBeCloseTo(-160, 0);
    expect(l.z).toBeCloseTo(80, 0);
    expect(l.rx).toBeGreaterThan(12);
    expect(l.rz).toBeGreaterThan(8);
    expect(lagoonFrom([[0, 0], [1, 1]])).toBeNull();
  });

  it("stay strictly inside the lagoon water, nose and tail included, all day long (ovals and figure-eights)", () => {
    const l: KoiLagoon = lagoonFrom(hole)!;
    // the fish's reach from its path point: 0.78 m nose / tail × the drawn scale, plus its sway
    const reach = 0.78 * KOI_SCALE + 0.3;
    const paths = koiPaths();
    expect(paths.some((p) => p.eight === 1) && paths.some((p) => p.eight === 0)).toBe(true);
    let maxE = -Infinity, maxEAt = "";
    for (const p of paths) {
      expect(p.scale).toBeLessThanOrEqual(KOI_PATH_MAX);
      for (let t = 0; t < 3600; t += 7.3) {
        const [x, z] = koiAt(l, p, t);
        const e = Math.hypot((x - l.x) / (l.rx - reach), (z - l.z) / (l.rz - reach));
        if (!Number.isNaN(maxE) && !(e <= maxE)) { maxE = e; maxEAt = `t=${t}`; }
      }
    }
    expect(maxE, maxEAt).toBeLessThan(1);
  });

  it("glide lazily, some each way round (6-8 koi, every lap over a minute)", () => {
    expect(KOI_COUNT).toBeGreaterThanOrEqual(6);
    expect(KOI_COUNT).toBeLessThanOrEqual(8);
    const speeds = koiPaths().map((p) => p.speed);
    expect(speeds).toHaveLength(KOI_COUNT);
    expect(speeds.some((s) => s < 0) && speeds.some((s) => s > 0)).toBe(true);
    for (const s of speeds) expect(Math.abs(2 * Math.PI / s)).toBeGreaterThan(60);
  });

  it("wear only ivory, antique gold and slate-blue asagi (sumi for the cut): never a red or orange kōhaku", () => {
    expect(KOI_PIGMENTS).toEqual({ kinariIvory: "#f2e8cf", antiqueGold: "#e0b85c", asagiSlate: "#5a7e96", sumiInk: "#1a2834" });
    for (const hex of Object.values(KOI_PIGMENTS)) {
      const { hDeg, s } = hexToHsl(hex);
      expect(hDeg >= 36 || s <= 0.44, hex).toBe(true);
      expect(isAlarmScarlet(hex), hex).toBe(false);
    }
    for (const [ground, patch] of KOI_COATS) expect(ground !== "sumiInk" && patch !== "sumiInk").toBe(true);
    expect(KOI_COATS[KOI_ASAGI_COAT][0]).toBe("asagiSlate");
  });

  it("kiss the surface sparsely: at most two rings at once, one at a time apart, and none while the clock holds", () => {
    const l = lagoonFrom(hole)!;
    const ritual = new KoiRippleRitual(l, koiPaths());
    const births = new Set<number>();
    const pigments = new Set(Object.keys(KOI_PIGMENTS));
    let maxLive = 0, maxAge = -Infinity, maxAgeAt = "", maxRingE = -Infinity, maxRingAt = "", badPigment = "";
    for (let t = 0; t < 600; t += 0.1) {
      ritual.step(t);
      maxLive = Math.max(maxLive, ritual.ripples.length);
      for (const r of ritual.ripples) {
        births.add(r.t0);
        const age = t - r.t0;
        if (!Number.isNaN(maxAge) && !(age <= maxAge)) { maxAge = age; maxAgeAt = `t=${t}`; }
        // each ring sits where a koi was, inside the water
        const e = Math.hypot((r.x - l.x) / l.rx, (r.z - l.z) / l.rz);
        if (!Number.isNaN(maxRingE) && !(e <= maxRingE)) { maxRingE = e; maxRingAt = `t=${t}`; }
        if (!badPigment && !pigments.has(r.pigment)) badPigment = r.pigment;
      }
    }
    expect(maxAge, maxAgeAt).toBeLessThan(KOI_RIPPLE_LIFE);
    expect(maxRingE, maxRingAt).toBeLessThan(1);
    expect(badPigment).toBe("");
    expect(maxLive).toBeGreaterThan(0);
    expect(maxLive).toBeLessThanOrEqual(KOI_RIPPLE_SLOTS);
    expect(KOI_RIPPLE_SLOTS).toBeLessThanOrEqual(2);
    const birthList = [...births];
    let minGap = Infinity;
    for (let i = 1; i < birthList.length; i++) minGap = Math.min(minGap, birthList[i] - birthList[i - 1]);
    expect(minGap).toBeGreaterThanOrEqual(KOI_RIPPLE_GAP);
    // reduced motion holds the clock: a held clock schedules nothing new and the live ring stays put
    const held = new KoiRippleRitual(l, koiPaths());
    held.step(30);
    const before = held.ripples.map((r) => r.t0);
    for (let k = 0; k < 100; k++) expect(held.step(30)).toBe(false);
    expect(held.ripples.map((r) => r.t0)).toEqual(before);
  });
});
