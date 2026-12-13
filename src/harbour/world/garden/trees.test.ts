import { expect, it } from "vitest";
import { PATTERN_CHERRY, PATTERN_LEAF_EVERGREEN, PATTERN_MAPLE } from "../shaders/constants";
import { Kit } from "./kit";
import { pinePrototypes, plantGarden, plantPharos } from "./trees";

it("keeps full and distant pines within the baked planting radius with matching crown heights", () => {
  for (const [id, radius] of [6.2, 6, 5.2, 4].entries()) {
    const [near, far] = pinePrototypes(id);
    expect(far.index!.count).toBeLessThan(near.index!.count / 2);
    expect(Math.abs(near.boundingBox!.max.y - far.boundingBox!.max.y)).toBeLessThan(.15);
    for (const g of [near, far]) {
      const p = g.attributes.position;
      let reach = 0;
      for (let i = 0; i < p.count; i++) reach = Math.max(reach, Math.hypot(p.getX(i), p.getZ(i)));
      expect(reach).toBeLessThanOrEqual(radius + .00001);
      expect(reach).toBeGreaterThan(.8 * radius);
      expect(g.boundingBox!.min.y).toBeLessThan(0);
      expect(g.attributes.normal.array.every(Number.isFinite)).toBe(true);
      g.dispose();
    }
  }
});

it("frames the bridge with three seasonal silhouettes and keeps the keeper's ramp open", () => {
  const k = new Kit();
  plantGarden(k);
  const top = new Map<number, number>();
  for (let i = 0; i < k.wind.length; i++) {
    const role = k.rgb[4 * i + 3] * 16;
    top.set(role, Math.max(k.pos[3 * i + 1], top.get(role) ?? 0));
  }
  expect(top.get(PATTERN_LEAF_EVERGREEN)).toBeGreaterThan(15);
  expect(top.get(PATTERN_CHERRY)).toBeGreaterThan(10);
  expect(top.get(PATTERN_MAPLE)).toBeGreaterThan(7);
  expect(top.get(0)).toBeGreaterThan(14);
  const tower = new Kit();
  plantPharos(tower);
  expect(tower.pos.every((v, i) => i % 3 !== 0 || v < -13.33)).toBe(true);
});
