import { Box3, Raycaster, Vector3 } from "three";
import { expect, it } from "vitest";
import { paths } from "../../../../public/harbour/walkways.json";
import { LightsStore } from "../../lights/lights-service";
import { Kit } from "./kit";
import { buildQuay } from "./quay";
import { plan } from "./quay-shade.json";

const lamps = new LightsStore();
const [street, glass] = buildQuay(lamps);
const down = new Vector3(0, -1, 0);

it("keeps the seven court treads and a clear walk under the pine to the threshold", () => {
  const lot = plan.lots.find(p => p.seed === 5)!;
  const local = new Kit();
  local.place(lot.c[0], lot.z, -lot.c[1], Math.atan2(lot.face[0], -lot.face[1]));
  const check = (x: number, y: number, elevation: number) => {
    const origin = new Vector3(...local.point([x, elevation + 2.1, -y]));
    const hit = new Raycaster(origin, down).intersectObject(street)[0];
    expect(hit.distance).toBeCloseTo(2.1, 4);
  };
  expect(plan.steps).toHaveLength(7);
  for (const [x, y, , right, back, top] of plan.steps) {
    for (const u of [x + .15, (x + right) / 2, right - .15]) check(u, (y + back) / 2, top);
  }
  const [left, , , right, edge, height] = plan.steps.at(-1)!;
  expect(edge).toBeCloseTo(-lot.d / 2);
  for (let y = edge + .1; y < 1.3; y += .2) {
    for (const x of [-.59, 0, .59]) check((left + right) / 2 + x, y, height);
  }
});

it("centres each occupied opening on its registered light and receiving level", () => {
  expect(lamps.lights.map(l => l.kind)).toEqual(["window", "lamp", "hearth"]);
  expect(glass.material).toMatchObject({ name: "hb_emissive" });
  const vertices = glass.geometry.attributes.position;
  for (const { kind, position, spec } of lamps.lights) {
    const bounds = new Box3(), point = new Vector3();
    for (let i = 0; i < vertices.count; i++) {
      point.fromBufferAttribute(vertices, i);
      if (position.distanceTo(point) < 2) bounds.expandByPoint(point);
    }
    expect(bounds.getCenter(point).distanceTo(position)).toBeLessThan(.0001);
    if (kind === "lamp") {
      expect(position.y - spec.mount).toBeCloseTo(plan.lots[3].z);
    } else {
      const hit = new Raycaster(position, down).intersectObject(street)[0];
      expect(hit.distance).toBeCloseTo(spec.mount, 4);
    }
  }
});

it("keeps the promenade, stair and uphill lane clear on both edges", () => {
  const ray = new Raycaster(undefined, down, 0, 3);
  const side = new Vector3();
  street.geometry.computeBoundingBox();
  const bounds = street.geometry.boundingBox!.clone().expandByScalar(6);
  let samples = 0;
  for (const { kind, pts, w } of paths) {
    if (!["quay", "stair", "lane"].includes(kind)) continue;
    for (let i = 1; i < pts.length; i++) {
      const a = new Vector3().fromArray(pts[i - 1]), b = new Vector3().fromArray(pts[i]);
      if (!bounds.containsPoint(a) && !bounds.containsPoint(b)) continue;
      side.subVectors(b, a).cross(down).normalize();
      for (const offset of [-w / 2, 0, w / 2]) for (let t = 0; t < 1; t += .1) {
        ray.ray.origin.lerpVectors(a, b, t).addScaledVector(side, offset);
        ray.ray.origin.y += 3;
        expect(ray.intersectObject(street)).toHaveLength(0);
        samples++;
      }
    }
  }
  expect(samples).toBeGreaterThan(100);
});
