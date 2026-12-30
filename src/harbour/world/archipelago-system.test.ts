import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import { PREPARATION_DEFINES, TIER_PREPARATION_OWNER, type EngineContext } from "../engine/types";
import { WoodblockCompositePass, WoodblockMRTPass } from "../engine/woodblock-post";
import type { HarbourLayout, WaterfallAnchorV3 } from "../layout/types";
import { SailReflectionSystem } from "../ocean/sail-reflections";
import { WoodblockSkyDome } from "../sky/woodblock-sky";
import { archipelagoHandoff, ArchipelagoSystem, isArchipelagoLayout, SHOALS_DEFAULT, shoalsDisc } from "./archipelago-system";
import { Waterfalls } from "./waterfalls";
import { WoodblockMaterials } from "./woodblock-materials";

const anchor: WaterfallAnchorV3 = { id: "wf1", top: [10, 42, 5], bottom: [14, 18, 9], widthM: 6, mistOrigin: [16, 17, 12] };

describe("ArchipelagoSystem", () => {
  it("exposes clone-local tier preparation scopes and owner markers for the v3 program owners", () => {
    const mats = new WoodblockMaterials(createWorldUniforms());
    const arch = mats.surface("arch");
    const falls = new Waterfalls([anchor]);
    const dome = new WoodblockSkyDome();
    const sail = new SailReflectionSystem();
    const cam = new THREE.PerspectiveCamera(37, 1.5, 1, 9000);
    const mrt = new WoodblockMRTPass(new THREE.Scene(), cam);
    const composite = new WoodblockCompositePass(mrt, cam);
    const compositeMaterial = (composite as unknown as { fullscreenMaterial: THREE.ShaderMaterial }).fullscreenMaterial;
    const owners: Array<{ owner: { preparationScope(lite: boolean): () => void }; material: THREE.ShaderMaterial }> = [
      { owner: mats, material: arch },
      { owner: falls, material: falls.materials[0] },
      { owner: dome, material: dome.material },
      { owner: sail, material: sail.material },
      { owner: composite, material: compositeMaterial },
    ];
    for (const { owner, material } of owners) {
      const version = material.version;
      const live = "HB_LITE" in material.defines;
      for (const lite of [true, false]) {
        const restore = owner.preparationScope(lite);
        expect("HB_LITE" in material.defines).toBe(live); // live material is never mutated by a scope
        expect(material.version).toBe(version);
        const hook = (material as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES] as () => Record<string, string>;
        expect("HB_LITE" in hook()).toBe(lite);
        restore();
        expect("HB_LITE" in material.defines).toBe(live);
        expect(material.version).toBe(version);
      }
    }
    expect((dome.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER]).toBe(dome);
    expect((sail.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER]).toBe(sail);
    dome.dispose();
    sail.dispose(); falls.dispose(); mats.dispose(); mrt.dispose(); composite.dispose();
    expect((dome.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER]).toBeUndefined();
  });

  it("is a no-op on v2 layouts and derives the Shoals disc", async () => {
    const v2 = { version: 2 } as HarbourLayout;
    expect(isArchipelagoLayout(v2)).toBe(false);
    expect(isArchipelagoLayout({ version: 3 } as HarbourLayout)).toBe(true);
    const services = new Map<string, unknown>([["layout", v2]]);
    const ctx = { services } as unknown as EngineContext;
    const sys = new ArchipelagoSystem();
    await sys.init(ctx);
    expect(archipelagoHandoff(ctx)).toBeNull();
    expect(services.has("occlusion")).toBe(false);
    sys.dispose(ctx);
    expect(shoalsDisc(v2)).toEqual(SHOALS_DEFAULT);
    const sq = { zones: { shoals: { polygon: [[-245, -190], [-225, -190], [-225, -170], [-245, -170]], slots: [] } } } as unknown as HarbourLayout;
    const [cx, cz, r] = shoalsDisc(sq);
    expect(cx).toBeCloseTo(-235, 6);
    expect(cz).toBeCloseTo(-180, 6);
    expect(r).toBeCloseTo(Math.hypot(10, 10), 6);
  });

  it("prepareResources starts cell parsing and imports early, and init reuses the prepared scenes", async () => {
    const cellScene = new THREE.Group();
    cellScene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    const gltf = vi.fn(async (_url: string) => ({ scene: cellScene }));
    const services = new Map<string, unknown>();
    const tierScopes = new Set<{ preparationScope(lite: boolean): () => void }>();
    const scene = new THREE.Scene();
    const markerOwner = { preparationScope: vi.fn(() => () => {}) };
    const scoped = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    (scoped.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER] = markerOwner;
    scene.add(scoped);
    const ctx = {
      services, assets: { gltf }, signal: new AbortController().signal,
      uniforms: createWorldUniforms(), scene, rig: { setOcclusionBVH: vi.fn() }, tierScopes,
    } as unknown as EngineContext;
    const layout = { version: 3, archipelago: { cells: ["/cell-a.glb", "/cell-b.glb"] } } as unknown as HarbourLayout;
    services.set("layout", layout);
    const sys = new ArchipelagoSystem();
    const pending = sys.prepareResources(ctx);
    expect(gltf.mock.calls.map(([url]) => url)).toEqual(["/cell-a.glb", "/cell-b.glb"]);
    await pending;
    expect(gltf).toHaveBeenCalledTimes(2);
    await sys.init(ctx);
    expect(gltf).toHaveBeenCalledTimes(2); // init did not refetch prepared cells
    expect(archipelagoHandoff(ctx)?.root.children.length).toBeGreaterThan(0);
    expect((cellScene.children[0] as THREE.Mesh).material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(tierScopes.has(archipelagoHandoff(ctx)!.materials)).toBe(true);
    expect(tierScopes.has(markerOwner)).toBe(true);
    sys.dispose(ctx);
    expect(archipelagoHandoff(ctx)).toBeNull();
    expect(tierScopes.size).toBe(0);
  });

  const v3Context = (cell: Promise<{ scene: THREE.Group }>, archipelago: object) => {
    const services = new Map<string, unknown>([["layout", { version: 3, archipelago }]]);
    const scene = new THREE.Scene(), rig = { setOcclusionBVH: vi.fn() };
    const signal = new AbortController().signal;
    const ctx = { services, assets: { gltf: () => cell, signal }, signal, uniforms: createWorldUniforms(), scene, rig, tierScopes: new Set() } as unknown as EngineContext;
    return { ctx, services, scene, rig };
  };

  it("asks for the optional occlusion BVH once and boots without it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetcher = vi.fn(async (_url: string) => ({ ok: false, status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const { ctx, services, rig } = v3Context(Promise.resolve({ scene: new THREE.Group() }), { cells: ["/cell-a.glb"], occlusionBvh: "/harbour/occlusion.bvh" });
    const sys = new ArchipelagoSystem();
    await sys.prepareResources(ctx);
    await sys.init(ctx);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("occlusion"))).toHaveLength(1);
    expect(warn.mock.calls.filter((call) => call.some((part) => /occlusion/i.test(String(part))))).toHaveLength(1);
    expect(services.has("occlusion")).toBe(false); expect(rig.setOcclusionBVH).not.toHaveBeenCalled();
    expect(archipelagoHandoff(ctx)).not.toBeNull();
    sys.dispose(ctx);
    vi.unstubAllGlobals(); warn.mockRestore();
  });

  it("publishes nothing when disposed while its cells load", async () => {
    let land!: (value: { scene: THREE.Group }) => void;
    const { ctx, scene } = v3Context(new Promise((done) => { land = done; }), { cells: ["/cell-a.glb"] });
    const sys = new ArchipelagoSystem();
    const pending = sys.init(ctx);
    await vi.dynamicImportSettled();
    sys.dispose(ctx);
    land({ scene: new THREE.Group() });
    await pending;
    expect(scene.children).toHaveLength(0);
    expect(archipelagoHandoff(ctx)).toBeNull();
  });
});
