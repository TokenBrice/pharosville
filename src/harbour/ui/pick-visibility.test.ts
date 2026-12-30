import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { buildOcclusionBVH, type OcclusionBVH } from "../engine/bvh";
import type { EngineContext } from "../engine/types";
import { isPointOccluded, occlusionSources, PICK_OCCLUSION_TOLERANCE, terrainOccludes, vesselSampleHeights, vesselVisibility } from "../layout/geometry";
import { boxesSoup } from "./__fixtures__/bvh-boxes";

/**
 * The camera looks north (−z) along x = 25 at (25, 10, 100). At z = 50 stand: a cliff (x −30…−10, up
 * to 15 m) and an arch (pillars x 10…14 and 36…40 up to 20 m, deck 16…20 m): open water beneath it.
 */
function scene(): { bvh: OcclusionBVH; eye: THREE.Vector3 } {
  const tri = boxesSoup(
    [[-30, 0, 49], [-10, 15, 51]],
    [[10, 0, 49], [14, 20, 51]],
    [[36, 0, 49], [40, 20, 51]],
    [[10, 16, 49], [40, 20, 51]],
  );
  return { bvh: buildOcclusionBVH(tri), eye: new THREE.Vector3(25, 10, 100) };
}

describe("exact BVH pick visibility", () => {
  const { bvh, eye } = scene();
  const src = { occlusion: bvh, ground: null };

  it("sees a vessel through the open arch and none hidden behind its pier", () => {
    // straight through the opening: hull body, sail centre and masthead all seen
    expect(vesselVisibility(src, eye, 25, 0, 1.2, 15)).toBe(0b111);
    // behind the west pier (the sight lines cross x 10…14 at the arch): hidden whole
    expect(vesselVisibility(src, eye, 0, 0, 1.2, 15)).toBe(0);
  });

  it("keeps a visible mast tip over a cliff while the hull behind it is hidden", () => {
    // the cliff tops out at 15 m: from (25, 10, 100) the masthead (31.2 m) clears it, the hull does not
    const eye2 = new THREE.Vector3(-20, 10, 100);
    expect(vesselVisibility(src, eye2, -20, 0, 1.2, 30)).toBe(0b100);
    expect(isPointOccluded(src, eye2, -20, 0.72, 0)).toBe(true);
    expect(isPointOccluded(src, eye2, -20, 31.2, 0)).toBe(false);
  });

  it("allows 5 cm at the target: a point on (or just inside) a face still counts as seen", () => {
    // the west pier's south face is z = 51: a point 3 cm into it is seen, 10 cm into it is not
    const e = new THREE.Vector3(12, 5, 100);
    expect(PICK_OCCLUSION_TOLERANCE).toBe(0.05);
    expect(isPointOccluded(src, e, 12, 5, 51 - 0.03)).toBe(false);
    expect(isPointOccluded(src, e, 12, 5, 51 - 0.1)).toBe(true);
  });

  it("falls back to the legacy height field without a BVH (and with an empty one)", () => {
    const ground = { heightAt: vi.fn((_x: number, z: number) => (z > 40 && z < 60 ? 30 : -10)) };
    const e = new THREE.Vector3(0, 20, 100);
    expect(isPointOccluded({ ground }, e, 0, 1, 0)).toBe(terrainOccludes(ground, e, 0, 1, 0));
    expect(isPointOccluded({ ground }, e, 0, 1, 0)).toBe(true);
    expect(ground.heightAt).toHaveBeenCalled();
    const empty = buildOcclusionBVH(new Float32Array(0));
    const services = new Map<string, unknown>([["occlusion", empty], ["ground", ground]]);
    const sources = occlusionSources({ services } as unknown as EngineContext);
    expect(sources.occlusion).toBeNull();
    expect(sources.ground).toBe(ground);
    expect(isPointOccluded({}, e, 0, 1, 0)).toBe(false);
  });

  it("samples the hull body, the sail centre and the masthead", () => {
    expect([...vesselSampleHeights(1.2, 15)]).toEqual([0.72, 8.7, 16.2]);
  });
});
