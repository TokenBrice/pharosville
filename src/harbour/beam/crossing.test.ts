import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import type { LighthouseService } from "../world/lighthouse-system";
import { beamCrossingAzimuth, beamSweepOf, nextCrossingSec, type BeamSweep } from "./crossing";

const layout = layoutJson as unknown as HarbourLayout;
const pharos = layout.landmarks.find((l) => l.id === "pharos")!.position;
const lantern = { x: pharos[0], z: pharos[2] };

/** beam-system.ts: the beam axis (cos(π/2 − h), sin(π/2 − h)) against the unit bearing to the camera (c0 = 1: facing). */
function facing(h: number, cam: { x: number; z: number }): number {
  const angle = Math.PI / 2 - h, tx = cam.x - lantern.x, tz = cam.z - lantern.z, l = Math.hypot(tx, tz);
  return (Math.cos(angle) * tx + Math.sin(angle) * tz) / l;
}

describe("P3-03 beam/crossing.ts: when the Pharos beam next sweeps past the viewer", () => {
  const sweep = (o: Partial<BeamSweep> = {}): BeamSweep => ({ lantern, heading: 0.4, atSec: 100, period: 12, litLevel: 1, ...o });
  const heart = { x: -6, z: -56 + 396 }, waterline = { x: -7.7, z: 113.9 }, far = { x: 300, z: -500 };

  it("lands exactly on the beam-system's facing (c0 = 1) for real cameras, within one period", () => {
    for (const cam of [heart, waterline, far]) for (const period of [6, 12, 31]) for (const now of [100, 103.7, 250]) {
      const b = sweep({ period }), s = nextCrossingSec(cam, now, b)!;
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThan(period);
      const h = b.heading + (now + s - b.atSec) * (2 * Math.PI / period);
      expect(facing(h, cam)).toBeCloseTo(1, 9);
      // and it is the NEXT crossing: a moment earlier the beam had not yet faced the camera this turn
      if (s > 0.05) expect(facing(h - 0.04 * 2 * Math.PI / period, cam)).toBeLessThan(1 - 1e-6);
    }
  });

  it("counts down as the clock runs and wraps to a full period after the crossing", () => {
    const b = sweep(), s0 = nextCrossingSec(heart, 100, b)!;
    expect(nextCrossingSec(heart, 101, b)).toBeCloseTo(s0 - 1, 9);
    expect(nextCrossingSec(heart, 100 + s0 + 1e-6, b)).toBeGreaterThan(11.99);
    expect(beamCrossingAzimuth({ x: lantern.x, z: lantern.z + 10 }, lantern)).toBeCloseTo(0, 12);
    expect(beamCrossingAzimuth({ x: lantern.x + 10, z: lantern.z }, lantern)).toBeCloseTo(Math.PI / 2, 12);
  });

  it("is null when the beam does not sweep: none, banked / unlit, held, reduced motion, on the axis", () => {
    expect(nextCrossingSec(heart, 100, null)).toBeNull();
    expect(nextCrossingSec(heart, 100, sweep({ litLevel: 0 }))).toBeNull();
    expect(nextCrossingSec(heart, 100, sweep({ litLevel: 0.4 }))).toBeNull();
    expect(nextCrossingSec(heart, 100, sweep({ held: true }))).toBeNull();
    expect(nextCrossingSec(heart, 100, sweep(), true)).toBeNull();
    expect(nextCrossingSec(heart, 100, sweep({ period: 0 }))).toBeNull();
    expect(nextCrossingSec(lantern, 100, sweep())).toBeNull();
    expect(nextCrossingSec(heart, Number.NaN, sweep())).toBeNull();
  });

  it("reads the lighthouse service as it shows the sweep now", () => {
    const lh = {
      lanternPosition: new THREE.Vector3(lantern.x, 114, lantern.z), sweepAngle: () => 1.1, period: 9, litLevel: 1,
    } as unknown as LighthouseService;
    const b = beamSweepOf(lh, 42)!;
    expect(b).toMatchObject({ lantern, heading: 1.1, atSec: 42, period: 9, litLevel: 1, held: false });
    expect(beamSweepOf(lh, 42, true)!.held).toBe(true);
    expect(beamSweepOf(undefined, 42)).toBeNull();
    expect(nextCrossingSec(heart, 42, beamSweepOf(lh, 42, true))).toBeNull();
  });
});
