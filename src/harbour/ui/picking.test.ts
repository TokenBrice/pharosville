// @vitest-environment jsdom
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnalyticPicking, UIPicking } from "./picking";
import { FleetSystem, type PickingService as FleetPicking } from "../fleet/fleet-system";
import type { EngineContext } from "../engine/types";
import { buildOcclusionBVH } from "../engine/bvh";
import type { HarbourLayout } from "../layout/types";
import layoutJson from "../data/layout.json";
import { islandAt } from "./places";
import { acropolisSide } from "./place-index";
import type { CoveMarkLike } from "./services";
import { boxesSoup } from "./__fixtures__/bvh-boxes";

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

  it("never exposes the invisible tide-gauge landmark as a pickable hotspot", () => {
    const f = fixture([]);
    const layout = f.ctx.services.get("layout") as unknown as { landmarks: unknown[] };
    layout.landmarks = [{ id: "tide-gauge", name: "Tide Gauge", position: [0, 0, 0], footprint: 3 }];
    expect(f.analytic.pick(...f.point(0, 2, 0))).toBeNull();
    expect(f.analytic.pickPlaces(...f.point(0, 2, 0))).toBeNull();
  });

  it("shares camera preparation per frame and reuses the cached canvas rect until a resize invalidates it", () => {
    const f = fixture([]);
    const layout = f.ctx.services.get("layout") as unknown as { landmarks: unknown[] };
    layout.landmarks = [{ id: "pharos", name: "The Pharos", position: [0, 0, 0], footprint: 10 }];
    const spy = vi.spyOn(f.ctx.renderer.domElement, "getBoundingClientRect");
    const matrix = vi.spyOn(f.ctx.camera, "updateMatrixWorld");
    f.analytic.beginFrame();
    for (let i = 0; i < 20; i++) f.analytic.screenPosition({ kind: "landmark", id: "pharos" });
    f.analytic.endFrame();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(matrix).toHaveBeenCalledTimes(1);
    spy.mockClear();
    f.analytic.beginFrame();
    f.analytic.screenPosition({ kind: "landmark", id: "pharos" });
    f.analytic.endFrame();
    expect(spy).not.toHaveBeenCalled();
    expect(matrix).toHaveBeenCalledTimes(2);
    f.analytic.pick(...f.point(0, 4, 0));
    f.analytic.groundAt(...f.point(0, 0, 0));
    expect(spy).not.toHaveBeenCalled();
    dispatchEvent(new Event("resize"));
    f.analytic.groundAt(...f.point(0, 0, 0));
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    matrix.mockRestore();
  });

  it("skips the analytic all-boat scan when the fleet picker has already hit a boat", () => {
    const f = fixture([{ id: "coin", x: 0, z: 0 }]);
    const own = (f.ui as unknown as { own: AnalyticPicking }).own;
    const scan = vi.spyOn(own, "boatCandidates");
    const worldPick = vi.fn(() => ({ kind: "boat", id: "coin" }));
    f.ctx.services.set("picking", { pick: worldPick } as never);
    const [x, y] = f.point(0, 4, 0);
    expect(f.ui.pick(x, y)).toEqual({ kind: "boat", id: "coin" });
    expect(worldPick).toHaveBeenCalledTimes(1);
    expect(scan).not.toHaveBeenCalled();
    expect(f.ui.choices(x, y)).toEqual([]);
    expect(scan).not.toHaveBeenCalled();
    // a fleet miss falls back to the forgiving analytic scan exactly once
    f.ctx.services.set("picking", { pick: vi.fn(() => null) } as never);
    expect(f.ui.pick(x, y)).toEqual({ kind: "boat", id: "coin" });
    expect(scan).toHaveBeenCalledTimes(1);
  });
});

// The fixture's camera sits at (0, 80, 160) looking at the origin: sight lines to a hull at the origin
// cross z = 40 at y = 20 + 0.75 h. An arch stands there: piers x −6…−3 and 3…6, deck 30…34 m.
const ARCH = boxesSoup([[-6, 0, 39], [-3, 40, 41]], [[3, 0, 39], [6, 40, 41]], [[-6, 30, 39], [6, 34, 41]]);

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
    f.ctx.services.set("occlusion", buildOcclusionBVH(boxesSoup([[-20, 0, 39], [20, 24.5, 41]])) as never);
    expect(f.analytic.hidden("mast")).toBe(false);
    expect(f.analytic.pick(...f.point(0, 8, 0))).toEqual({ kind: "boat", id: "mast" });
    expect(f.analytic.pick(...f.point(0, 0.6, 0))).toBeNull();
    f.ctx.services.set("occlusion", buildOcclusionBVH(boxesSoup([[-20, 0, 39], [20, 30, 41]])) as never);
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
    f.ctx.services.set("occlusion", buildOcclusionBVH(new Float32Array([...ARCH, ...boxesSoup([[-30, -1, -60], [30, 3, -20]])])) as never);
    // through the opening to the water beyond
    expect(f.analytic.pick(...f.point(0, 0, 0))).toEqual({ kind: "landmark", id: "the-roads" });
    // the arch's pier itself: solid, not water, and no harbour
    expect(f.analytic.pick(...f.point(-6, 0, 0))).toBeNull();
    // the island's land, over the arch's deck
    const hit = f.analytic.pick(...f.point(0, 3, -50));
    expect(hit).toMatchObject({ kind: "harbour", id: "Ethereum" });
  });
});

describe("altitude-aware priority: places before 3 px ships at Atlas", () => {
  const harbourWater = (f: ReturnType<typeof fixture>) => {
    const layout = f.ctx.services.get("layout") as unknown as Record<string, unknown>;
    layout.seaZones = [{ id: "harbour-x", name: "X Harbour", kind: "harbour", chain: "X", polygon: [[-200, -200], [200, -200], [200, 200], [-200, 200]], labelAnchor: [0, 0] }];
  };
  it("lets a tiny ship lose to the harbour under it above 400 m, and win below it", () => {
    const f = fixture([{ id: "fleck", x: 0, z: 0 }]);
    harbourWater(f);
    const [x, y] = f.point(0, 4, 0);
    Object.assign(f.ctx, { rig: { distance: 300 } });
    expect(f.ui.pick(x, y)).toEqual({ kind: "boat", id: "fleck" });
    expect(f.analytic.pick(x, y)).toEqual({ kind: "boat", id: "fleck" });
    Object.assign(f.ctx, { rig: { distance: 1280 } });
    expect(f.ui.pick(x, y)).toMatchObject({ kind: "harbour", id: "X" });
    expect(f.analytic.pick(x, y)).toMatchObject({ kind: "harbour", id: "X" });
    // and no chooser of flecks either
    expect(f.ui.choices(x + 9, y)).toEqual([]);
  });

  it("still gives a ship hit squarely on a hull of some size to the ship, and a ship on open water to the ship", () => {
    const big = fixture([{ id: "galleon", x: 0, z: 0 }], undefined, 8, 12);
    harbourWater(big);
    Object.assign(big.ctx, { rig: { distance: 1280 } });
    expect(big.ui.pick(...big.point(0, 4, 0))).toEqual({ kind: "boat", id: "galleon" });
    const open = fixture([{ id: "fleck", x: 0, z: 0 }]);
    Object.assign(open.ctx, { rig: { distance: 1280 } });
    expect(open.ui.pick(...open.point(0, 4, 0))).toEqual({ kind: "boat", id: "fleck" });
  });
});

describe("the archipelago's set pieces answer the pointer (production layout)", () => {
  function prod() {
    const camera = new THREE.PerspectiveCamera(40, 1.6, 1, 8000);
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, height: 1000 }) as DOMRect;
    const L = structuredClone(layoutJson) as unknown as HarbourLayout;
    const ground = { heightAt: (x: number, z: number) => (islandAt(L, x, z) ? 6 : -10) };
    const ctx = { camera, renderer: { domElement: canvas }, services: new Map<string, unknown>([["layout", L], ["ground", ground]]) } as unknown as EngineContext;
    const analytic = new AnalyticPicking(ctx);
    disposals.push(() => analytic.dispose());
    // an oblique look (the height-field march steps by the ray's horizontal run)
    const look = (x: number, z: number) => { camera.position.set(x, 180, z + 180); camera.lookAt(x, 0, z); camera.updateMatrixWorld(); return [800, 500] as const; };
    const land = (hit: [number, number, number]) => (analytic as unknown as { landHit(l: HarbourLayout, at: [number, number, number]): unknown }).landHit(L, hit);
    return { L, ctx, analytic, look, land };
  }
  it("opens the Stroll Garden from its ground instead of falling through to open water", () => {
    const f = prod();
    // a point of the garden's own ground (its centre is a pond: a hole in its land)
    let at: [number, number] | null = null;
    for (let r = 0; r < 60 && !at; r += 3) for (let k = 0; k < 16 && !at; k++) {
      const x = -160 + r * Math.cos(k * Math.PI / 8), z = 80 + r * Math.sin(k * Math.PI / 8);
      if (islandAt(f.L, x, z)?.id === "stroll-garden" && islandAt(f.L, x, z + 4)?.id === "stroll-garden") at = [x, z];
    }
    expect(at).not.toBeNull();
    expect(f.analytic.pick(...f.look(at![0], at![1]))).toEqual({ kind: "landmark", id: "stroll-garden" });
  });
  it("resolves crag, acropolis, marina and arch ground to their own subjects", () => {
    const f = prod();
    const crag = f.L.islands!.find((i) => i.id === "pharos-crag")!.land[0].outer;
    const cragPt = crag.reduce((a, b) => [a[0] + b[0] / crag.length, a[1] + b[1] / crag.length] as [number, number], [0, 0]);
    expect(f.land([cragPt[0], 6, cragPt[1]])).toEqual({ kind: "landmark", id: "pharos-crag" });
    expect(f.land([130, 20, -60])).toEqual({ kind: "landmark", id: "civic-acropolis" });
    // the marina's own ground on the shared island is Ethereum's harbour
    let marina: [number, number] | null = null;
    for (let x = 250; x < 460 && !marina; x += 4) for (let z = -180; z < 100 && !marina; z += 4) if (islandAt(f.L, x, z)?.id === "civic-acropolis" && acropolisSide(f.L, x, z) === "harbour") marina = [x, z];
    expect(marina).not.toBeNull();
    expect(f.land([marina![0], 3, marina![1]])).toMatchObject({ kind: "harbour", id: "Ethereum" });
    expect(f.land([-8, 40, 73.5])).toEqual({ kind: "landmark", id: "heptastadion-arch" });
    expect(f.land([0, 0, -300])).toBeNull();
    const base = f.L.islands!.find((i) => i.id === "island-base")!;
    expect(f.land([base.center[0], 10, base.center[1]])).toMatchObject({ kind: "harbour", id: "Base" });
  });
  it("gives hovered islands and districts a sphere and live hover metadata", () => {
    const f = prod();
    const base = f.L.islands!.find((i) => i.id === "island-base")!;
    f.ctx.services.set("sim", { pose: { count: 2, ids: ["in", "out"], position: new Float32Array([base.center[0], 0, base.center[1], 0, 0, -500]) } } as never);
    f.ctx.services.set("model", { harbours: [{ chain: "Base", share: 0.12 }] } as never);
    const sphere = f.analytic.hoverSphere({ kind: "harbour", id: "Base" })!;
    expect(sphere).toHaveLength(4);
    expect(sphere[3]).toBeGreaterThan(100);
    expect(f.analytic.hoverSphere({ kind: "landmark", id: "civic-acropolis" })).not.toBeNull();
    expect(f.analytic.hoverSphere({ kind: "landmark", id: "stroll-garden" })).not.toBeNull();
    expect(f.analytic.hoverInfo({ kind: "harbour", id: "Base" })).toMatchObject({ label: "Base Harbour", vessels: 1, supplyShare: 0.12 });
    expect(f.analytic.hoverInfo({ kind: "landmark", id: "stroll-garden" })).toMatchObject({ label: "Stroll Garden", vessels: 0, supplyShare: null });
    expect(f.analytic.hoverInfo({ kind: "boat", id: "in" })).toBeNull();
    const g = f.analytic.groundAt(...f.look(100, 100))!;
    expect(g[0]).toBeCloseTo(100, 0); expect(g[2]).toBeCloseTo(100, 0);
  });
});

describe("v3 set pieces and the Red Passage on the shipped layout", () => {
  const prod = layoutJson as unknown as HarbourLayout;
  const shipped = (eye: THREE.Vector3, at: THREE.Vector3) => {
    const camera = new THREE.PerspectiveCamera(37, 1.6, 1, 20000);
    camera.position.copy(eye); camera.lookAt(at); camera.updateMatrixWorld();
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, height: 1000 }) as DOMRect;
    const ctx = { camera, renderer: { domElement: canvas }, services: new Map<string, unknown>([["layout", prod]]) } as unknown as EngineContext;
    const analytic = new AnalyticPicking(ctx);
    disposals.push(() => analytic.dispose());
    const point = (p: THREE.Vector3) => { const v = p.clone().project(camera); return [(v.x + 1) * 800, (1 - v.y) * 500] as const; };
    return { analytic, point };
  };

  it.each(["heptastadion-arch", "stroll-garden", "civic-acropolis", "pharos-crag"])("resolves %s's world and screen anchors", (id) => {
    const { analytic } = shipped(new THREE.Vector3(0, 1100, 900), new THREE.Vector3(0, 0, 0));
    const w = analytic.worldPosition({ kind: "landmark", id });
    expect(w).not.toBeNull();
    expect(w!.every(Number.isFinite)).toBe(true);
    const s = analytic.screenPosition({ kind: "landmark", id });
    expect(s).not.toBeNull();
    expect(Number.isFinite(s!.x) && Number.isFinite(s!.y)).toBe(true);
    expect(s!.visible).toBe(true);
  });

  it("opens the Red Passage's anchor as the-roads, never the unopenable passage", () => {
    const lm = prod.landmarks.find((l) => l.id === "passage")!;
    const at = new THREE.Vector3(...lm.position);
    const { analytic, point } = shipped(at.clone().add(new THREE.Vector3(0, 90, 120)), at);
    const [x, y] = point(at.clone().add(new THREE.Vector3(0, 3, 0)));
    expect(analytic.pick(x, y)).toEqual({ kind: "landmark", id: "the-roads" });
    expect(analytic.worldPosition({ kind: "landmark", id: "passage" })).toEqual(analytic.worldPosition({ kind: "landmark", id: "the-roads" }));
  });
});

describe("cove picking: offset nameboards and the ridge", () => {
  function coveFixture(marks: CoveMarkLike[]) {
    const camera = new THREE.PerspectiveCamera(25, 1.6, 1, 5000);
    camera.position.set(0, 80, 160); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, height: 1000 }) as DOMRect;
    const layout = { deckY: 0, hull: { mastAboveDeck: {}, loa: {} }, landmarks: [], piers: [], zones: {}, seaLevel: 0 } as unknown as HarbourLayout;
    const cove = { marks, mark: (id: string) => marks.find((m) => m.id === id) ?? null, focus: () => {} };
    const ctx = { camera, renderer: { domElement: canvas }, services: new Map<string, unknown>([["layout", layout], ["cove", cove], ["ground", { heightAt: () => -10 }]]) } as unknown as EngineContext;
    const picking = new AnalyticPicking(ctx);
    disposals.push(() => picking.dispose());
    const point = (x: number, y: number, z: number) => { const v = new THREE.Vector3(x, y, z).project(camera); return [(v.x + 1) * 800, (1 - v.y) * 500] as const; };
    return { ctx, picking, point };
  }
  const wreck = (id: string, x: number, z: number, lamp: [number, number, number] | null = null): CoveMarkLike => ({ id, x, y: 0, z, top: 2, len: 3, memorial: false, lamp });

  it("picks a wreck by her nameboard post 4.57 m off her hull origin (MUSD, rank 21)", () => {
    const f = coveFixture([wreck("musd", 0, 0, [-4.57, 2.2, 0])]);
    // the board on its post, well outside the hull's own circle
    const [bx, by] = f.point(-4.57, 1.4, 0), [hx, hy] = f.point(0, 0.9, 0);
    expect(Math.hypot(bx - hx, by - hy)).toBeGreaterThan(30);
    expect(f.picking.pickPlaces(bx, by)).toEqual({ kind: "wreck", id: "musd" });
    // the hull itself still answers
    expect(f.picking.pickPlaces(hx, hy)).toEqual({ kind: "wreck", id: "musd" });
  });

  it("lets no wreck hidden behind the cove's ridge steal the pick", () => {
    // two wrecks on one sight line: "behind" lies beyond a ridge (seen from the camera at z = 160), "front" before it
    const f = coveFixture([wreck("behind", 0, -30), wreck("front", 0.3, 0)]);
    f.ctx.services.set("occlusion", buildOcclusionBVH(boxesSoup([[-20, 0, -22], [20, 12, -18]])) as never);
    const [x, y] = f.point(0, 0.9, -30);
    expect(f.picking.pickPlaces(x, y)).not.toEqual({ kind: "wreck", id: "behind" });
    // with no ridge, the nearer-on-screen wreck answers again
    f.ctx.services.delete("occlusion");
    expect(f.picking.pickPlaces(x, y)).toEqual({ kind: "wreck", id: "behind" });
  });
});

it("anchors the second tug and clears world highlighting on disposal", () => {
  const { ctx, analytic, point, ui } = fixture([]);
  Object.assign(ctx.services.get("sim")!.tugs, { count: 2, x: [-20, 20], z: [0, 0] });
  const hit = analytic.pickPlaces(...point(20, 2, 0))!;
  expect(hit).toMatchObject({ id: "harbour-tug", at: [20, 0, 0] });
  expect(analytic.worldPosition(hit)).toEqual([20, 0, 0]);
  expect(analytic.screenPosition(hit)?.x).toBeCloseTo(point(20, 6, 0)[0]);
  const world = { setHover: vi.fn(), setSelected: vi.fn(), setChartLens: vi.fn() };
  const focus = vi.fn();
  ctx.services.set("picking", world as never);
  ctx.services.set("cove", { focus } as never);
  ui.dispose();
  expect(world.setHover).toHaveBeenCalledWith(null);
  expect(world.setSelected).toHaveBeenCalledWith(null);
  expect(world.setChartLens).toHaveBeenCalledWith(null);
  expect(focus).toHaveBeenCalledWith(null, null);
});

it("marches a vertical ray through land at a bounded step", () => {
  const { analytic, ground } = fixture([], () => 8);
  const ray = new THREE.Ray(new THREE.Vector3(0, 100, 0), new THREE.Vector3(0, -1, 0));
  const out = new THREE.Vector3();
  const surface = analytic as unknown as { surface(r: THREE.Ray, g: typeof ground, seaLevel: number, out: THREE.Vector3): boolean };
  expect(surface.surface(ray, ground, 0, out)).toBe(true);
  expect(out.y).toBe(8);
});
