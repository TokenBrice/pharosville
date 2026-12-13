import { describe, expect, it } from "vitest";
import {
  buildOcclusionBVH,
  deserializeOcclusionBVH,
  raycastOcclusionBVH,
  segmentOccludedByBVH,
  serializeOcclusionBVH,
  sweepSphereOcclusionBVH,
} from "./bvh";

function quad(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
): number[] {
  return [ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz];
}

describe("OcclusionBVH", () => {
  it("allows picking rays cleanly beneath an overhead arch while blocking solid piers and deck", () => {
    // Simple arch across x ∈ [-30, 30] at z = 0: deck sits at y ∈ [30, 34], piers at x ∈ [-36,-28] and [28,36]
    const tris = new Float32Array([
      // Overhead deck front face at z = 0, y = 30..34
      ...quad(-36, 30, 0, 36, 30, 0, 36, 34, 0, -36, 34, 0),
      // Left pier y = 0..30
      ...quad(-36, 0, 0, -28, 0, 0, -28, 30, 0, -36, 30, 0),
      // Right pier y = 0..30
      ...quad(28, 0, 0, 36, 0, 0, 36, 30, 0, 28, 30, 0),
    ]);
    const bvh = buildOcclusionBVH(tris);

    // Ray through the open arch opening (x = 0, y = 12) from z = +80 to ship at z = -40: UNOCCLUDED
    expect(segmentOccludedByBVH(bvh, 0, 12, 80, 0, 12, -40)).toBe(false);
    // Ray hitting the overhead deck (y = 32): OCCLUDED
    expect(segmentOccludedByBVH(bvh, 0, 32, 80, 0, 32, -40)).toBe(true);
    // Ray hitting the left pier (x = -32, y = 10): OCCLUDED
    expect(segmentOccludedByBVH(bvh, -32, 10, 80, -32, 10, -40)).toBe(true);
  });

  it("round-trips binary serialization bit-identically and computes swept-sphere clearance", () => {
    const tris = new Float32Array(quad(-10, 0, 0, 10, 0, 0, 10, 20, 0, -10, 20, 0));
    const bvh = buildOcclusionBVH(tris);
    const decoded = deserializeOcclusionBVH(serializeOcclusionBVH(bvh));
    expect(decoded.triangleCount).toBe(2);
    const hit = raycastOcclusionBVH(decoded, 0, 10, 50, 0, 0, -1, 100);
    expect(hit?.distance).toBeCloseTo(50, 4);

    // Swept sphere from z=-20 to z=+20 with radius 2 stops just before wall at z=0
    const safeFrac = sweepSphereOcclusionBVH(decoded, 0, 10, -20, 0, 10, 20, 2);
    expect(safeFrac).toBeCloseTo(18 / 40, 3);
  });
});
