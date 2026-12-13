// @vitest-environment jsdom
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnalyticPicking, UIPicking } from "./picking";
import { FleetSystem, type PickingService as FleetPicking } from "../fleet/fleet-system";
import type { EngineContext } from "../engine/types";
import { buildOcclusionBVH } from "../engine/bvh";
import type { HarbourLayout } from "../layout/types";

const disposals: Array<() => void> = [];
afterEach(() => { for (const dispose of disposals.splice(0)) dispose(); });
function fixture(boats = [{ id: "hidden", x: 0, z: 0 }, { id: "visible", x: 0, z: 15 }], height = (_x: number, _z: number) => -10, top = 8, loa = 1) {
  const camera = new THREE.PerspectiveCamera(25, 1.6, 1, 5000);
  camera.position.set(0, 80, 160); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, height: 1000 }) as DOMRect;
  const layout = { deckY: 0, hull: { mastAboveDeck: { boat: top }, loa: { boat: loa } }, landmarks: [], piers: [], zones: {}, seaLevel: 0 } as unknown as HarbourLayout;
  const sim = { pose: { count: boats.length, ids: boats.map((b) => b.id), position: boats.flatMap((b) => [b.x, 0, b.z]) }, model: { boats: boats.map((b) => ({ id: b.id, hullClass: "boat" })) }, tugs: { count: 0 } };
  const ground = { heightAt: vi.fn(height) };
  const ctx = { camera, renderer: { domElement: canvas }, services: new Map<string, unknown>([["layout", layout], ["sim", sim], ["ground", ground]]) } as unknown as EngineContext;
  const analytic = new AnalyticPicking(ctx), ui = new UIPicking(ctx);
  disposals.push(() => analytic.dispose(), () => ui.dispose());
  const point = (x: number, y: number, z: number) => { const v = new THREE.Vector3(x, y, z).project(camera); return [(v.x + 1) * 800, (1 - v.y) * 500] as const; };
  const fleet = new FleetSystem();
  Object.assign(fleet, { ctx, layout, boats: boats.map((b) => ({ ...b, visible: true, cx: b.x, cy: 2, cz: b.z, r: 7 })) });
  const rendered = (fleet as unknown as { pickingService(): FleetPicking }).pickingService();
  return { ctx, analytic, ui, point, ground, rendered, fleet };
}

describe("visible candidate selection", () => {
  it.each([2, 1, 0.8, 0.67, 0.5, 0.4])("keeps CSS projection, picking and touch targets native at backing DPR %s", (dpr) => {
    const f = fixture([{ id: "coin", x: 0, z: 0 }]);
    const canvas = f.ctx.renderer.domElement;
    canvas.width = Math.floor(1600 * dpr); canvas.height = Math.floor(1000 * dpr);
    const position = f.analytic.screenPosition({ kind: "boat", id: "coin" })!;
    const [x, y] = f.point(0, 9.5, 0);
    expect(position.x).toBeCloseTo(x); expect(position.y).toBeCloseTo(y);
    const [hullX, hullY] = f.point(0, 4, 0);
    expect(f.analytic.pick(hullX, hullY)).toEqual({ kind: "boat", id: "coin" });
    expect(f.rendered.pick(hullX, hullY)).toEqual({ kind: "boat", id: "coin" });
    expect(f.analytic.boatCandidates(hullX + 8, hullY)).toHaveLength(0);
    expect(f.analytic.boatCandidates(hullX + 8, hullY, true)).toHaveLength(1);
  });

  it("rejects a hidden nearer candidate inside both searches and keeps looking", () => {
    // A narrow ridge hides the nearest screen-space axis, but leaves its neighbour visible.
    const f = fixture([{ id: "hidden", x: 0, z: 0 }, { id: "visible", x: 0.4, z: 0 }], (x, z) => Math.abs(x) < 0.15 && z > 2 && z < 8 ? 40 : -10);
    const [x, y] = f.point(0, 2, 0);
    expect(f.analytic.pick(x, y)).toEqual({ kind: "boat", id: "visible" });
    // The larger neighbour's visible bow is in front of the ridge.
    (f.fleet as unknown as { boats: Array<{ r: number }> }).boats[1].r = 20;
    expect(f.rendered.pick(x, y)).toEqual({ kind: "boat", id: "visible" });
  });

  it("preserves a visible mast even when the lower hull is hidden", () => {
    const f = fixture([{ id: "mast", x: 0, z: 0 }], (_x, z) => z > 2 && z < 8 ? 10 : -10, 25);
    expect(f.analytic.hidden("mast")).toBe(true);
    expect(f.analytic.pick(...f.point(0, 24, 0))).toEqual({ kind: "boat", id: "mast" });
    expect(f.analytic.pick(...f.point(0, 1, 0))).toBeNull();
  });

  it("uses 7px fine and 12px touch/pen targets, with deterministic proximity/depth/id priority", () => {
    const f = fixture([{ id: "b", x: 0, z: 0 }, { id: "a", x: 0, z: 0 }]);
    const [x, y] = f.point(0, 4, 0);
    expect(f.analytic.boatCandidates(x + 8, y)).toHaveLength(0);
    expect(f.analytic.boatCandidates(x + 8, y, true).map((c) => c.id)).toEqual(["a", "b"]);
    expect(f.ui.choices(x + 8, y).map((c) => c.id)).toEqual(["a", "b"]);
    expect(f.ui.choices(x, y)).toEqual([]); // direct hit needs no chooser
  });

  it("puts a direct hit before a closer expanded target and caps overlap choices at five", () => {
    const f = fixture(Array.from({ length: 8 }, (_, i) => ({ id: `ship-${i}`, x: 0, z: 0 })));
    const [x, y] = f.point(0, 4, 0);
    expect(f.ui.choices(x + 9, y)).toHaveLength(5);
    f.ctx.services.set("picking", { pick: () => ({ kind: "boat", id: "ship-7" }) } as never);
    expect(f.ui.pick(x + 9, y, true)).toEqual({ kind: "boat", id: "ship-7" });
    expect(f.ui.choices(x + 9, y)).toEqual([]);
  });

  it("does no terrain work for a 625-boat screen-space miss", () => {
    const f = fixture(Array.from({ length: 625 }, (_, i) => ({ id: `${i}`, x: i / 100, z: 0 })));
    expect(f.analytic.boatCandidates(0, 0)).toEqual([]);
    expect(f.ground.heightAt).not.toHaveBeenCalled();
  });

  it("treats reserve-anchorage as a water area zone with no hover sphere while picking the Bonded Warehouse building", () => {
    const f = fixture([]);
    const layout = f.ctx.services.get("layout") as unknown as { landmarks: unknown[]; seaZones: unknown[] };
    layout.landmarks = [{ id: "warehouse", name: "Bonded Warehouse", position: [40, 2, 0], footprint: 22 }];
    layout.seaZones = [{ id: "reserve-anchorage", name: "Reserve Anchorage", kind: "reserveAnchorage", polygon: [[-30, -30], [10, -30], [10, 30], [-30, 30]], labelAnchor: [-10, 0] }];
    expect(f.analytic.hoverSphere({ kind: "landmark", id: "reserve-anchorage" })).toBeNull();
    expect(f.analytic.hoverSphere({ kind: "landmark", id: "warehouse" })).not.toBeNull();
    expect(f.analytic.pick(...f.point(-10, 0, 0))).toEqual({ kind: "landmark", id: "reserve-anchorage" });
    expect(f.analytic.pick(...f.point(40, 6, 0))).toEqual({ kind: "landmark", id: "warehouse" });
  });
});

type V3 = [number, number, number];
/** Axis-aligned solid boxes as a flat triangle soup (two per face). */
function boxes(...list: Array<[V3, V3]>): Float32Array {
  const out: number[] = [];
  for (const [[x0, y0, z0], [x1, y1, z1]] of list) {
    const c: V3[] = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    for (const [a, b, cc, d] of [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]]) out.push(...c[a], ...c[b], ...c[cc], ...c[a], ...c[cc], ...c[d]);
  }
  return new Float32Array(out);
}
// The fixture's camera sits at (0, 80, 160) looking at the origin: sight lines to a hull at the origin
// cross z = 40 at y = 20 + 0.75 h. An arch stands there: piers x −6…−3 and 3…6, deck 30…34 m.
const ARCH = boxes([[-6, 0, 39], [-3, 40, 41]], [[3, 0, 39], [6, 40, 41]], [[-6, 30, 39], [6, 34, 41]]);

describe("exact BVH occlusion (archipelago)", () => {
  it("picks a vessel seen through the open arch and rejects one hidden behind its pier", () => {
    const f = fixture([{ id: "open", x: 0, z: 0 }, { id: "pier", x: -6, z: 0 }]);
    f.ctx.services.set("occlusion", buildOcclusionBVH(ARCH) as never);
    expect(f.analytic.pick(...f.point(0, 4, 0))).toEqual({ kind: "boat", id: "open" });
    expect(f.analytic.hidden("open")).toBe(false);
    expect(f.analytic.pick(...f.point(-6, 4, 0))).toBeNull();
    expect(f.analytic.boatCandidates(...f.point(-6, 4, 0), true)).toEqual([]);
    expect(f.analytic.hidden("pier")).toBe(true);
    // the exact test replaces the height-field march
    expect(f.ground.heightAt).not.toHaveBeenCalled();
  });

  it("keeps a visible mast tip over a cliff pickable, and the hull behind it not", () => {
    const f = fixture([{ id: "mast", x: 0, z: 0 }]);
    // a cliff 24.5 m high: hides the hull body (20.45 m on the sight line) and the sail centre (23 m), not the masthead (26 m)
    f.ctx.services.set("occlusion", buildOcclusionBVH(boxes([[-20, 0, 39], [20, 24.5, 41]])) as never);
    expect(f.analytic.hidden("mast")).toBe(false);
    expect(f.analytic.pick(...f.point(0, 8, 0))).toEqual({ kind: "boat", id: "mast" });
    expect(f.analytic.pick(...f.point(0, 0.6, 0))).toBeNull();
    f.ctx.services.set("occlusion", buildOcclusionBVH(boxes([[-20, 0, 39], [20, 30, 41]])) as never);
    expect(f.analytic.hidden("mast")).toBe(true);
  });

  it("meets the real solids with the ground ray: water under the arch, a chain island's land is its harbour", () => {
    const f = fixture([]);
    const layout = f.ctx.services.get("layout") as unknown as Record<string, unknown>;
    Object.assign(layout, {
      version: 3,
      piers: [{ id: "pier-ethereum", chain: "Ethereum", kind: "pontoon", gate: [0, -40], segments: [], berths: [] }],
      islands: [{ id: "island-ethereum", chain: "Ethereum", land: [{ outer: [[-30, -60], [30, -60], [30, -20], [-30, -20]], holes: [] }], harbourIds: ["pier-ethereum"], cellIds: [], bounds: { min: [-30, 0, -60], max: [30, 3, -20] }, center: [0, -40], maxElevation: 3 }],
      seaZones: [{ id: "roads", name: "The Roads", kind: "roads", polygon: [[-500, -500], [500, -500], [500, 500], [-500, 500]], labelAnchor: [0, 0] }],
    });
    f.ctx.services.set("occlusion", buildOcclusionBVH(new Float32Array([...ARCH, ...boxes([[-30, -1, -60], [30, 3, -20]])])) as never);
    // through the opening to the water beyond
    expect(f.analytic.pick(...f.point(0, 0, 0))).toEqual({ kind: "landmark", id: "the-roads" });
    // the arch's pier itself: solid, not water, and no harbour
    expect(f.analytic.pick(...f.point(-6, 0, 0))).toBeNull();
    // the island's land, over the arch's deck
    const hit = f.analytic.pick(...f.point(0, 3, -50));
    expect(hit).toMatchObject({ kind: "harbour", id: "Ethereum" });
  });
});
