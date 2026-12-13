import { Raycaster, Vector3 } from "three";
import { expect, it } from "vitest";
import { paths } from "../../../../public/harbour/walkways.json";
import data from "../../data/layout.json";
import type { HarbourLayout } from "../../layout/types";
import { LightsStore } from "../../lights/lights-service";
import { prepareWindowGeometry } from "../shaders/window-geometry";
import { buildCrown, inCrown } from "./crown";

const layout = data as unknown as HarbourLayout;

it("seats each gallery light at its glass centre with a receiving floor under the opening", () => {
  const lamps = new LightsStore();
  const [masonry, panes] = buildCrown(lamps, layout);
  prepareWindowGeometry(panes.geometry);
  const centres = panes.geometry.getAttribute("hbWinC");
  const lights = lamps.lights.filter(l => l.kind === "window");
  expect(lights.length).toBeGreaterThan(0);
  expect(centres.count).toBe(lights.length * 4);
  for (const [i, { position, spec }] of lights.entries()) {
    expect(position.distanceTo(new Vector3().fromBufferAttribute(centres, i * 4))).toBeLessThan(0.0001);
    expect(inCrown(position.x, position.z, layout)).toBe(true);
    const normal = new Vector3().fromBufferAttribute(panes.geometry.attributes.normal, i * 4);
    const ray = new Raycaster(position.clone().addScaledVector(normal, 0.3), new Vector3(0, -1, 0));
    expect(ray.intersectObject(masonry)[0]?.distance).toBeCloseTo(spec.mount, 3);
  }
  expect(lamps.lights.filter(l => l.kind === "hearth")).toHaveLength(1);
});

it("leaves the existing cottage, lamps and civic anchors free", () => {
  for (const { position: [x, , z] } of [...layout.lights!, ...layout.civic!]) {
    expect(inCrown(x, z, layout)).toBe(false);
  }
  expect(buildCrown()).toEqual([]);
});

it("keeps the upper lane clear across its full width", () => {
  const [masonry] = buildCrown(undefined, layout);
  const ray = new Raycaster(), side = new Vector3();
  for (const { kind, pts, w } of paths) {
    if (kind !== "lane" && kind !== "stair") continue;
    for (let i = 1; i < pts.length; i++) {
      if (Math.max(pts[i - 1][1], pts[i][1]) < 18) continue;
      const a = new Vector3().fromArray(pts[i - 1]), b = new Vector3().fromArray(pts[i]);
      ray.far = a.distanceTo(b);
      ray.ray.direction.subVectors(b, a).normalize();
      side.set(ray.ray.direction.z, 0, -ray.ray.direction.x).normalize();
      for (const offset of [-w / 2, 0, w / 2]) {
        for (const height of [0.25, 2.4]) {
          ray.ray.origin.copy(a).addScaledVector(side, offset);
          ray.ray.origin.y += height;
          expect(ray.intersectObject(masonry)).toHaveLength(0);
        }
      }
    }
  }
});

it("confines both solar reliefs on each wall to the first tier, clear of the central bays", () => {
  const [masonry] = buildCrown(undefined, layout);
  const centre = new Vector3(...layout.pharos!.position);
  const point = new Vector3(), vertices = masonry.geometry.attributes.position;
  const panels = new Set<string>();
  for (let i = 0; i < vertices.count; i++) {
    point.fromBufferAttribute(vertices, i).sub(centre);
    const { x, y, z } = point;
    if (y < 15 || Math.hypot(x, z) > 32) continue;
    const front = z > x, u = front ? x : z;
    if (Math.abs(u) < 3.4 || Math.abs(u) > 9.6 || y > 42 || (y > 28.7 && y < 29.47)) {
      throw new Error(`Relief outside the open stonework at ${point.toArray()}`);
    }
    panels.add(`${front}-${Math.sign(u)}`);
  }
  expect(panels.size).toBe(4);
});
