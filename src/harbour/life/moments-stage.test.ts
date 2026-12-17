import { describe, expect, it } from "vitest";
import { MOMENT_DURATION_MS } from "../model/moments";
import * as THREE from "three";
import type { EngineContext } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import layoutJson from "../data/layout.json";
import { inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER, WB_FINISHED_BEACON } from "../world/woodblock-palette";
import { FLARE_HEX, flareGain, MomentsStage, flareAt, reefBeacon } from "./moments-stage";

describe("depeg moment: the reef beacon flares", () => {
  it("flares three times, then is dark, well inside the depeg moment", () => {
    const peaks = [0.55, 2.75, 4.95].map(flareAt);
    for (const p of peaks) expect(p).toBeGreaterThan(0.99);
    expect(flareAt(-1)).toBe(0);
    expect(flareAt(1.5)).toBe(0);
    expect(flareAt(6.7)).toBe(0);
    expect(6.6 * 1000).toBeLessThanOrEqual(MOMENT_DURATION_MS.depeg!);
  });
});

it("ends an active flare immediately on reduction and does not replay it on resume", () => {
  const stage = new MomentsStage(), material = new THREE.SpriteMaterial(), flare = new THREE.Sprite(material);
  const current = { event: { kind: "depeg" }, startMs: 0, endMs: 15000 };
  const motion = { reduced: false };
  const ctx = { services: new Map<string, unknown>([["motion", motion], ["events", { current }]]), uniforms: { uNight: { value: 1 } } } as unknown as EngineContext;
  Object.assign(stage, { flare, flareMat: material });
  stage.update({ delta: 0.1, elapsed: 0.55, nowMs: 550 }, ctx);
  expect(flare.visible).toBe(true); expect(material.opacity).toBeGreaterThan(0.8);
  motion.reduced = true; stage.update({ delta: 0.1, elapsed: 0.6, nowMs: 600 }, ctx);
  expect(flare.visible).toBe(false);
  motion.reduced = false; stage.update({ delta: 0.1, elapsed: 2.75, nowMs: 2750 }, ctx);
  expect(flare.visible).toBe(false);
  material.dispose();
});

describe("VIS-SYNC-01 the v3 reef beacon (the depeg flare is live on the real layout)", () => {
  const layout = layoutJson as unknown as HarbourLayout;

  it("finds the beacon on v3, which carries no zones.shoals.rocks: the tallest far-rim reef stack", async () => {
    expect(layout.version).toBe(3);
    expect(layout.zones.shoals?.rocks).toBeUndefined();
    const beacon = reefBeacon(layout)!;
    expect(beacon).not.toBeNull();
    const shoals = layout.landmarks.find((l) => l.id === "shoals")!.position;
    const { REEF_STACKS } = await import("../../../scripts/harbour/archipelago/world");
    const tallest = REEF_STACKS.reduce((a, s) => (s[3] > a[3] ? s : a));
    const b = tallest[0] * Math.PI / 180;
    expect(beacon[0]).toBeCloseTo(shoals[0] + tallest[1] * Math.cos(b), 1);
    expect(beacon[2]).toBeCloseTo(shoals[2] + tallest[1] * Math.sin(b), 1);
    // its fire bowl stands above the stack's crown
    expect(beacon[1]).toBeGreaterThan(tallest[3]);
  });

  it("keeps the legacy 4 m beacon rock, else the largest rock, and is null with no Shoals", () => {
    const rocks = (r: number[][]) => ({ ...layout, zones: { ...layout.zones, shoals: { ...layout.zones.shoals!, rocks: r } } });
    expect(reefBeacon(rocks([[1, 2, 3], [5, 6, 4], [9, 9, 9]]))).toEqual([5, 6.1, 6]);
    expect(reefBeacon(rocks([[1, 2, 3], [9, 8, 5]]))).toEqual([9, 6.1, 8]);
    expect(reefBeacon({ ...layout, landmarks: [] })).toBeNull();
    expect(reefBeacon(null)).toBeNull();
  });

  it("mounts the flare on v3 and lights it through a depeg moment (reduced motion off)", () => {
    const stage = new MomentsStage(), scene = new THREE.Scene();
    const current = { event: { kind: "depeg" }, startMs: 0, endMs: 15000 };
    const ctx = {
      scene, services: new Map<string, unknown>([["layout", layout], ["motion", { reduced: false }], ["events", { current }]]),
      uniforms: { uNight: { value: 1 } },
    } as unknown as EngineContext;
    stage.init(ctx);
    const flare = scene.getObjectByName("moments-reef-flare") as THREE.Sprite;
    expect(flare).toBeDefined();
    stage.update({ delta: 0.1, elapsed: 0.55, nowMs: 550 }, ctx);
    expect(flare.visible).toBe(true);
    expect((flare.material as THREE.SpriteMaterial).opacity).toBeGreaterThan(0.8);
    stage.update({ delta: 0.1, elapsed: 7, nowMs: 7000 }, ctx);
    expect(flare.visible).toBe(false);
    stage.dispose(ctx);
  });

  it("is warm white, never scarlet, and at night prints on the civic data fire's rung, never past it", () => {
    expect(isAlarmScarlet(FLARE_HEX)).toBe(false);
    expect(inWarmHueGuard(FLARE_HEX)).toBe(false);
    const lin = new THREE.Color(FLARE_HEX), luma = 0.2126 * lin.r + 0.7152 * lin.g + 0.0722 * lin.b;
    for (const exposure of [0.8, 1, 1.34, 2]) {
      const core = 0.9 * luma * flareGain(1, exposure, WB_FINISHED_BEACON) * exposure;
      expect(core).toBeCloseTo(NIGHT_LUMINANCE_LADDER.civicDataFire * WB_FINISHED_BEACON, 6);
      expect(core).toBeLessThan(NIGHT_LUMINANCE_LADDER.selectedShip * WB_FINISHED_BEACON);
    }
    expect(flareGain(0, 1.34, WB_FINISHED_BEACON)).toBe(1);
  });
});
