import { expect, it } from "vitest";
import { pinePrototypes } from "./trees";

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
