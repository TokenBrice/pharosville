import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import type { EmblemAtlas } from "./emblems";
import { FLAG_BURGEE, HouseFlags } from "./house-flags";

const atlas = {
  texture: new THREE.Texture(),
  grid: new THREE.Vector4(32, 25, 1 / 32, 1 / 25),
} as unknown as EmblemAtlas;

describe("HouseFlags static attribute uploads", () => {
  it("keeps slot/phase buffers untouched on steady frames while matrices and brands stay dynamic", () => {
    const flags = new HouseFlags(createWorldUniforms(), atlas, 4);
    const g = flags.mesh.geometry;
    const slot = g.getAttribute("aSlot") as THREE.InstancedBufferAttribute;
    const phase = g.getAttribute("aPhase") as THREE.InstancedBufferAttribute;
    const brand = g.getAttribute("aBrand") as THREE.InstancedBufferAttribute;
    const matrix = flags.mesh.instanceMatrix;
    const light = new THREE.Color(1, 1, 1);
    const brandColor = new THREE.Color(0.2, 0.3, 0.6);

    flags.begin();
    flags.add(0, 5, 0, 2, 0, 1, 12, 0.25, brandColor, FLAG_BURGEE);
    flags.end(light, 0.5);
    const sv = slot.version, pv = phase.version, bv = brand.version, mv = matrix.version;
    expect(sv).toBeGreaterThan(0);
    expect(pv).toBeGreaterThan(0);

    // Same flags next frame: dynamic matrix/brand re-upload, constant slot/phase do not.
    flags.begin();
    flags.add(0, 5, 0, 2, 0, 1, 12, 0.25, brandColor, FLAG_BURGEE);
    flags.end(light, 0.5);
    expect(slot.version).toBe(sv);
    expect(phase.version).toBe(pv);
    expect(brand.version).toBeGreaterThan(bv);
    expect(matrix.version).toBeGreaterThan(mv);
    const bv2 = brand.version, mv2 = matrix.version;

    // A changed brand / pose alone still leaves slot/phase clean.
    flags.begin();
    flags.add(0, 6, 0, 2.5, 0.2, 1, 12, 0.25, new THREE.Color(0.7, 0.4, 0.2), FLAG_BURGEE);
    flags.end(light, 0.7);
    expect(slot.version).toBe(sv);
    expect(phase.version).toBe(pv);
    expect(brand.version).toBeGreaterThan(bv2);
    expect(matrix.version).toBeGreaterThan(mv2);

    // Changing a slot or phase dirties the constant buffers again.
    flags.begin();
    flags.add(0, 5, 0, 2, 0, 1, 13, 0.5, brandColor, FLAG_BURGEE);
    flags.end(light, 0.5);
    expect(slot.version).toBeGreaterThan(sv);
    expect(phase.version).toBeGreaterThan(pv);
    expect(slot.getX(0)).toBe(13);
    expect(phase.getX(0)).toBe(0.5);

    // Visibility off/on with the same data keeps the constant buffers clean too.
    const sv2 = slot.version, pv2 = phase.version;
    flags.begin();
    flags.end(light, 0.5);
    expect(flags.mesh.visible).toBe(false);
    flags.begin();
    flags.add(0, 5, 0, 2, 0, 1, 13, 0.5, brandColor, FLAG_BURGEE);
    flags.end(light, 0.5);
    expect(flags.mesh.visible).toBe(true);
    expect(slot.version).toBe(sv2);
    expect(phase.version).toBe(pv2);
    flags.dispose();
  });
});
