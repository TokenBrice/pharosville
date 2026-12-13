import { Box3, Raycaster, Vector3 } from "three";
import { expect, it } from "vitest";
import { cartway, paths } from "../../../../public/harbour/walkways.json";
import { LightsStore } from "../../lights/lights-service";
import { PATTERN_POND, PATTERN_TIMBER } from "../shaders/constants";
import { buildGarden } from "./grove";
import { inGarden, POND_CENTER, POND_YAW } from "./site";

const lamps = new LightsStore();
const [garden, glass] = buildGarden(lamps);
const { position, color, normal } = garden.geometry.attributes;
const centre = new Vector3(...POND_CENTER);

it("keeps a level, still pond and an uninterrupted opening below the arch", () => {
  let count = 0;
  for (let i = 0; i < position.count; i++) {
    if (color.getW(i) * 16 !== PATTERN_POND) continue;
    expect(position.getY(i)).toBeCloseTo(POND_CENTER[1], 4);
    expect(normal.getY(i)).toBe(1);
    expect(garden.geometry.attributes._sway.getX(i)).toBe(0);
    expect(inGarden(position.getX(i), position.getZ(i))).toBe(true);
    count++;
  }
  expect(count).toBeGreaterThan(0);
  for (const x of [-9, -5, 0, 5, 9]) {
    const origin = new Vector3(x, 5, -1.5).applyAxisAngle(new Vector3(0, 1, 0), POND_YAW).add(centre);
    const ray = new Raycaster(origin, new Vector3(0, -1, 0), 0, 5.1);
    const hits = ray.intersectObject(garden);
    expect(hits.map(hit => color.getW(hit.face!.a) * 16)).toEqual([PATTERN_TIMBER, PATTERN_POND]);
  }
});

it("centres each light in its glass with three spills reaching water and one at the veranda", () => {
  expect(lamps.lights).toHaveLength(4);
  let waterLights = 0;
  const vertices = glass.geometry.attributes.position;
  const pane = new Box3(), point = new Vector3();
  for (const { position, spec, radius } of lamps.lights) {
    pane.makeEmpty();
    for (let i = 0; i < vertices.count; i++) {
      point.fromBufferAttribute(vertices, i);
      if (point.distanceTo(position) < 1.5) pane.expandByPoint(point);
    }
    expect(pane.getCenter(point).distanceTo(position)).toBeLessThan(0.0001);
    if (pane.getSize(point).y > 1) {
      const ray = new Raycaster(position.clone(), new Vector3(0, -1, 0));
      expect(ray.intersectObject(garden)[0]?.distance).toBeLessThan(spec.mount);
      continue;
    }
    waterLights++;
    expect(Math.abs(position.y - spec.mount - centre.y)).toBeLessThan(0.5);
    const water = new Vector3();
    let nearest = Infinity;
    for (let i = 0; i < color.count; i++) {
      if (color.getW(i) * 16 === PATTERN_POND) {
        water.fromBufferAttribute(garden.geometry.attributes.position, i);
        nearest = Math.min(nearest, water.setY(position.y).distanceTo(position));
      }
    }
    expect(nearest).toBeLessThan(radius);
  }
  expect(waterLights).toBe(3);
});

it("leaves the existing roads, cart route and quay clear", () => {
  const ray = new Raycaster(undefined, new Vector3(0, -1, 0), 0, 3);
  const side = new Vector3(), point = new Vector3();
  const routes = paths.filter(p => p.kind === "road" || p.kind === "quay");
  for (const { pts, w } of [...routes, { pts: cartway, w: 2.4 }]) {
    for (let i = 1; i < pts.length; i++) {
      const a = new Vector3().fromArray(pts[i - 1]), b = new Vector3().fromArray(pts[i]);
      if (a.distanceTo(centre) > 42) continue;
      side.subVectors(b, a).cross(ray.ray.direction).normalize();
      for (const t of [0, 0.5, 1]) for (const offset of [-w / 2, 0, w / 2]) {
        point.lerpVectors(a, b, t).addScaledVector(side, offset);
        expect(inGarden(point.x, point.z)).toBe(false);
        ray.ray.origin.copy(point);
        ray.ray.origin.y += 3;
        expect(ray.intersectObject(garden)).toHaveLength(0);
      }
    }
  }
});
