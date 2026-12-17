import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import type { EmblemAtlas } from "./emblems";
import { ALARM_SCARLET_BAND, isAlarmScarlet } from "../world/woodblock-palette";
import { FLAG_BURGEE, FLAG_DISTRESS, FLAG_HOUSE, FLAG_RESERVE, HouseFlags, houseFlagFragment, RESERVE_BARS_GLSL, WB_RESERVE_ENSIGN } from "./house-flags";
import { inScarletGuard, linear, mineralPigment } from "./livery";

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

describe("P2-07 v3 house flags: mineral hover, Prussian reserve ensign, One Scarlet kept for distress", () => {
  const v3opts = { distress: ALARM_SCARLET_BAND.distressFlagHex };
  const brandOf = (flags: HouseFlags, i: number) => {
    const a = flags.mesh.geometry.getAttribute("aBrand") as THREE.InstancedBufferAttribute;
    return [a.getX(i), a.getY(i), a.getZ(i)];
  };

  it("a highlighted hull flies her mineral pigment on v3 (no neon hover pop); v2 flies the raw brand; distress is untouched", () => {
    const neon = new THREE.Color("#fa2e65");
    const v3 = new HouseFlags(createWorldUniforms(), atlas, 8, undefined, v3opts);
    v3.begin();
    v3.add(0, 5, 0, 2, 0, 1, 1, 0, neon, FLAG_HOUSE, true);
    v3.add(0, 5, 0, 2, 0, 1, 1, 0, neon, FLAG_BURGEE, false);
    v3.add(0, 5, 0, 2, 0, 1, -1, 0, neon, FLAG_DISTRESS, true);
    v3.end(new THREE.Color(1, 1, 1), 0.5);
    const pig = new THREE.Color(mineralPigment("#fa2e65"));
    brandOf(v3, 0).forEach((v, i) => expect(v).toBeCloseTo([pig.r, pig.g, pig.b][i], 5));
    expect(isAlarmScarlet(`#${new THREE.Color(...(brandOf(v3, 0) as [number, number, number])).getHexString()}`)).toBe(false);
    // un-highlighted: the caller's own (already mineral) flag pigment passes through; distress keeps its input
    brandOf(v3, 1).forEach((v, i) => expect(v).toBeCloseTo([neon.r, neon.g, neon.b][i], 5));
    brandOf(v3, 2).forEach((v, i) => expect(v).toBeCloseTo([neon.r, neon.g, neon.b][i], 5));
    const v2 = new HouseFlags(createWorldUniforms(), atlas, 8);
    v2.begin();
    v2.add(0, 5, 0, 2, 0, 1, 1, 0, neon, FLAG_HOUSE, true);
    v2.end(new THREE.Color(1, 1, 1), 0.5);
    brandOf(v2, 0).forEach((v, i) => expect(v).toBeCloseTo([neon.r, neon.g, neon.b][i], 5));
    v3.dispose(); v2.dispose();
    expect(FLAG_RESERVE).toBe(3);
  });

  it("the v3 reserve ensign prints Prussian ledger bars on parchment; v2 keeps its ochre-brass bars", () => {
    for (const hex of Object.values(WB_RESERVE_ENSIGN)) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inScarletGuard(hex), hex).toBe(false);
    }
    const bars = `vec3(${linear(WB_RESERVE_ENSIGN.bars).map((v) => v.toFixed(4)).join(", ")})`;
    const v3 = houseFlagFragment(v3opts), v2 = houseFlagFragment();
    expect(v3).toContain(`c = mix(c, ${bars}, bars);`);
    expect(v3).not.toContain(RESERVE_BARS_GLSL);
    expect(v2).toContain(`c = mix(c, ${RESERVE_BARS_GLSL}, bars);`);
    // the parchment field the v2 shader already prints is the ensign's (within 8-bit rounding)
    const field = new THREE.Color(0.76, 0.67, 0.5);
    expect(new THREE.Color(WB_RESERVE_ENSIGN.field).r).toBeCloseTo(field.r, 1);
    expect(v2).toContain("c = vec3(0.76, 0.67, 0.50);");
  });
});
