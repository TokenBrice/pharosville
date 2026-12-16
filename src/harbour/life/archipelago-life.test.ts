import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import layout from "../data/layout.json";
import type { EngineContext, FrameState } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import type { HarbourMaterials } from "../world/materials";
import { ARCHIPELAGO_GULLS, archipelagoGullCircles, LifeSystem, V3_DOLPHIN_WATER, V3_PHAROS_WHEEL } from "./life-system";

const world = layout as unknown as HarbourLayout;
const mats = { kit: () => new THREE.MeshStandardMaterial(), track: () => undefined } as unknown as HarbourMaterials;

function context(over: Partial<HarbourLayout> = {}, tier: "high" | "medium" | "low" = "high", reduced = false, wrecks: Array<{ id: string; deathDate: string }> = []) {
  const services = new Map<string, unknown>([
    ["layout", { ...world, ...over }],
    ["materials", mats],
    ["motion", { reduced, onChange: () => () => undefined }],
    ["quality", { tier, onChange: () => () => undefined }],
    ["model", { boats: [], readings: { wrecks } }],
    ["ocean", { coastAt: () => 40, heightAt: () => 0 }],
  ]);
  const json = vi.fn(async () => { throw Error("walkways.json must never be fetched on v3"); });
  const scene = new THREE.Scene();
  const ctx = {
    services, scene, assets: { json, gltf: vi.fn() },
    uniforms: { uNight: { value: 1 }, uLamp: { value: 0 } },
    timeOfDay: { hour: 22, clockHour: 22 },
  } as unknown as EngineContext;
  return { ctx, json, scene };
}
const frame = (delta: number, elapsed = 0) => ({ delta, elapsed }) as unknown as FrameState;
const named = (sys: LifeSystem, name: string) => sys.group.children.find((c) => c.name === name) as THREE.InstancedMesh | undefined;

describe("v3 Archipelago Life (no walkways.json)", () => {
  beforeEach(() => { vi.stubGlobal("location", { search: "" }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("never fetches walkways.json on v3 and stages gulls, Red Passage dolphins, koi and the cove's lanterns", async () => {
    const { ctx, json, scene } = context();
    const sys = new LifeSystem();
    await sys.init(ctx);
    expect(json).not.toHaveBeenCalled();
    expect(scene.children).toContain(sys.group);
    for (const name of ["life-gulls", "life-dolphins", "life-koi", "cove-toro-nagashi"]) expect(named(sys, name), name).toBeDefined();
    // no townsfolk, smoke, flags, drift or herds: the archipelago has no walkways for them
    expect(sys.group.children.length).toBe(4);
    sys.update(frame(1 / 60), ctx);
    sys.dispose(ctx);
    expect(scene.children).not.toContain(sys.group);
  });

  it("keeps the v2 path untouched: v2 still reads walkways.json", async () => {
    const { ctx, json } = context({ version: 2 } as Partial<HarbourLayout>);
    await new LifeSystem().init(ctx);
    expect(json).toHaveBeenCalledWith("/harbour/walkways.json");
  });

  it("syncs the life wind service from the live DEWS weather on v3", async () => {
    const { ctx } = context();
    const services = ctx.services as unknown as Map<string, unknown>;
    const weatherSea = { value: new THREE.Vector4(0.38, 0.35, 0.8, -0.6) };
    services.set("sky", { shared: { uWeatherSea: weatherSea } });
    services.set("sim", { wind: { strength: 0.8, fromRad: 1.2, veer: 0.25 } });
    const sys = new LifeSystem();
    await sys.init(ctx);
    const life = services.get("life") as { readonly wind: number; readonly windTo: readonly [number, number] };
    expect(life.wind).toBeCloseTo(0.35, 9);
    weatherSea.value.y = 0.9;
    sys.update(frame(1 / 60), ctx);
    expect(life.wind).toBeCloseTo(0.9, 9);
    const to = 1.2 + 0.25 + Math.PI;
    expect(life.windTo[0]).toBeCloseTo(Math.sin(to), 9);
    expect(life.windTo[1]).toBeCloseTo(Math.cos(to), 9);
    // without the sky the sim's wind strength is the fallback
    services.delete("sky");
    sys.update(frame(1 / 60), ctx);
    expect(life.wind).toBeCloseTo(0.8, 9);
    sys.dispose(ctx);
  });

  it("wheels the gulls beside the Pharos, over the Red Passage and the Stroll Garden, never through the tower", () => {
    const circles = archipelagoGullCircles(world);
    expect(circles.length).toBe(3);
    const [px, , pz] = world.pharos!.position;
    // a wheel is ≤ 48 m about a centre jittered ±15 m (gulls.ts startCircle): it must clear a ~12 m tower
    expect(Math.hypot(circles[0].x - px, circles[0].z - pz) - 48 - 15 * Math.SQRT2).toBeGreaterThan(12);
    expect(circles[0].y).toBe(V3_PHAROS_WHEEL[1]);
    expect(circles[0].y).toBeLessThan(world.pharos!.position[1] + 88);
    expect([circles[1].x, circles[1].y, circles[1].z]).toEqual([-6, 26, -40]);
    expect([circles[2].x, circles[2].y, circles[2].z]).toEqual([-112, 24, 96]);
  });

  it("thins the gulls by quality tier (14 / 10 / 6) and perches them all under reduced motion", async () => {
    expect(ARCHIPELAGO_GULLS).toEqual({ high: 14, medium: 10, low: 6 });
    for (const tier of ["high", "medium", "low"] as const) {
      const { ctx } = context({}, tier);
      const sys = new LifeSystem();
      await sys.init(ctx);
      for (let k = 0; k < 30; k++) sys.update(frame(1 / 30), ctx);
      const g = named(sys, "life-gulls")!, e = g.instanceMatrix.array as Float32Array;
      let shown = 0;
      for (let i = 0; i < ARCHIPELAGO_GULLS.high; i++) if (Math.hypot(e[i * 16], e[i * 16 + 1], e[i * 16 + 2]) > 1e-6) shown++;
      expect(shown).toBe(ARCHIPELAGO_GULLS[tier]);
      sys.dispose(ctx);
    }
    // reduced motion: the gulls settle and hold still, the dolphins stay under, the koi hold their pose
    const { ctx } = context({}, "high", true);
    const sys = new LifeSystem();
    await sys.init(ctx);
    sys.update(frame(1 / 30), ctx);
    const g = named(sys, "life-gulls")!, before = Float32Array.from(g.instanceMatrix.array as Float32Array);
    for (let k = 0; k < 60; k++) sys.update(frame(1 / 30), ctx);
    expect(Array.from(g.instanceMatrix.array as Float32Array)).toEqual(Array.from(before));
    expect(named(sys, "life-dolphins")!.visible).toBe(false);
    const koi = named(sys, "life-koi")!.material as THREE.Material & { onBeforeCompile: unknown };
    expect(koi.name).toBe("hb_life_koi");
    sys.dispose(ctx);
  });

  it("rolls the dolphins only in the Red Passage's open water, clear of the islands and the Heptastadion piers", () => {
    const W = V3_DOLPHIN_WATER;
    // the Red Passage zone (x -50..60) and short of the Heptastadion's piers (~z 60-85)
    expect(W.x0).toBeGreaterThanOrEqual(-50);
    expect(W.x1).toBeLessThanOrEqual(60);
    expect(W.z1).toBeLessThan(40);
    for (const island of world.islands ?? []) for (const [x, z] of island.land[0].outer)
      expect(x > W.x0 && x < W.x1 && z > W.z0 && z < W.z1, island.id).toBe(false);
    for (const b of world.bridges ?? []) for (const p of b.piers) for (const [x, z] of p.outer)
      expect(x > W.x0 - 5 && x < W.x1 + 5 && z > W.z0 - 5 && z < W.z1 + 5, b.id).toBe(false);
  });

  it("sets tōrō-nagashi adrift only on a wrecked coin's anniversary", async () => {
    const today = new Date();
    const mm = String(today.getMonth() + 1).padStart(2, "0"), dd = String(today.getDate()).padStart(2, "0");
    const quiet = context({}, "high", false, [{ id: "gone", deathDate: "2020-01" }]);
    const a = new LifeSystem();
    await a.init(quiet.ctx);
    a.update(frame(1 / 60), quiet.ctx);
    const none = named(a, "cove-toro-nagashi")!;
    expect(none.count).toBe(0);
    expect(none.visible).toBe(false);
    const remembered = context({}, "high", false, [{ id: "gone", deathDate: `${today.getFullYear() - 2}-${mm}-${dd}` }]);
    const b = new LifeSystem();
    await b.init(remembered.ctx);
    b.update(frame(1 / 60), remembered.ctx);
    const lit = named(b, "cove-toro-nagashi")!;
    expect(lit.count).toBe(3);
    expect(lit.visible).toBe(true);
  });
});
