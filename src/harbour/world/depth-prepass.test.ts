import type { Services } from "../engine/services";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import { HarbourMaterials } from "./materials";
import { removeStaticDepth, replaceStaticDepth, StaticDepthPass } from "./depth-prepass";
import { RETIRED_MAINLAND, retireMainland } from "./island-system";
import type { EngineContext } from "../engine/types";

function fixture() {
  const uniforms = createWorldUniforms(), materials = new HarbourMaterials(uniforms);
  const world = new THREE.Scene(), group = new THREE.Group(); world.add(group);
  const source = new THREE.Mesh(new THREE.BoxGeometry(), materials.kit()); group.add(source);
  return { uniforms, materials, world, group, source, registry: materials.staticDepth };
}

describe("static opaque depth registry", () => {
  it("never includes unregistered actors, windows, glass or late overlays", () => {
    const f = fixture();
    f.registry.add(f.source);
    for (const material of [f.materials.window(), f.materials.glass(), f.materials.emissive()]) {
      const mesh = new THREE.Mesh(f.source.geometry, material); f.group.add(mesh); f.registry.add(mesh);
    }
    f.world.add(new THREE.Mesh(f.source.geometry, f.materials.kit()));
    f.world.updateMatrixWorld(true); f.registry.sync(f.world);
    expect(f.registry.scene.children).toHaveLength(1);
    expect(f.source.visible).toBe(true); expect(f.source.material).toBe(f.materials.kit());
    f.materials.dispose();
  });
  it("tracks parent visibility, world transforms, layers, merge replacement and removal", () => {
    const f = fixture(); f.registry.add(f.source);
    f.group.position.x = 17; f.source.layers.set(3); f.world.updateMatrixWorld(true); f.registry.sync(f.world);
    const proxy = f.registry.scene.children[0] as THREE.Mesh;
    expect(proxy.matrixWorld).toEqual(f.source.matrixWorld); expect(proxy.layers.mask).toBe(f.source.layers.mask);
    f.group.visible = false; f.registry.sync(f.world); expect(proxy.visible).toBe(false);
    const merged = new THREE.Mesh(f.source.geometry, f.source.material); f.group.add(merged);
    replaceStaticDepth([f.source], merged); expect(f.registry.scene.children).toHaveLength(1);
    f.registry.sync(f.world); f.group.removeFromParent(); f.registry.sync(f.world);
    expect(f.registry.scene.children).toHaveLength(1);
    expect(f.registry.scene.children[0].visible).toBe(false); f.materials.dispose();
  });
  it("restores a detached contributor's coverage without re-registering or replacing its proxy", () => {
    const f = fixture(); f.registry.add(f.source);
    f.world.updateMatrixWorld(true); f.registry.sync(f.world);
    const proxy = f.registry.scene.children[0] as THREE.Mesh;
    const dispose = vi.spyOn(proxy.material as THREE.Material, "dispose");
    f.group.removeFromParent(); f.registry.sync(f.world);
    expect(proxy.visible).toBe(false); expect(dispose).not.toHaveBeenCalled();
    f.group.position.x = 23; f.world.add(f.group);
    f.world.updateMatrixWorld(true); f.registry.sync(f.world);
    expect(f.registry.scene.children).toEqual([proxy]);
    expect(proxy.visible).toBe(true); expect(proxy.matrixWorld).toEqual(f.source.matrixWorld);
    f.registry.remove(f.source); f.registry.sync(f.world);
    expect(f.registry.scene.children).toHaveLength(0); expect(dispose).toHaveBeenCalledOnce();
    f.materials.dispose();
  });
  it("removeStaticDepth unregisters a contributor and disposes its proxy; unregistered meshes are a no-op", () => {
    const f = fixture();
    f.registry.add(f.source);
    const proxy = f.registry.scene.children[0] as THREE.Mesh;
    const dispose = vi.spyOn(proxy.material as THREE.Material, "dispose");
    const other = new THREE.Mesh(new THREE.BoxGeometry(), f.materials.kit());
    f.group.add(other);
    removeStaticDepth(other);
    removeStaticDepth(f.source);
    expect(f.registry.scene.children).toHaveLength(0);
    expect(dispose).toHaveBeenCalledOnce();
    // a re-added contributor registers a fresh proxy
    f.registry.add(f.source);
    expect(f.registry.scene.children).toHaveLength(1);
    f.materials.dispose();
  });
  it("invalidates prepared leaf/bare variants together without sharing per-object clipping", () => {
    const f = fixture(); f.uniforms.uFoliage.value.set(0, 1, 0, 0); f.registry.add(f.source);
    const proxy = f.registry.scene.children[0] as THREE.Mesh;
    const depth = proxy.material as THREE.Material, version = depth.version, key = depth.customProgramCacheKey();
    f.uniforms.uFoliage.value.set(0, 0, 0, 1); f.materials.invalidateSeason(f.world);
    expect(depth.version).toBe(version + 1); expect(depth.customProgramCacheKey()).not.toBe(key);
    f.uniforms.uFoliage.value.set(0, 1, 0, 0); f.materials.invalidateSeason(f.world);
    expect(depth.customProgramCacheKey()).toBe(key); f.materials.dispose();
  });
  it("registers preparation, clears before depth and restores renderer state even on failure", () => {
    const f = fixture(), unregister = vi.fn(), register = vi.fn(() => unregister);
    const ctx = { scene: f.world, camera: new THREE.PerspectiveCamera(), services: new Map([["preparation", { register }]]) as unknown as Services, composer: { inputBuffer: {} } } as unknown as EngineContext;
    const pass = new StaticDepthPass(ctx, f.registry);
    const renderer = { autoClear: true, shadowMap: { enabled: true }, setRenderTarget: vi.fn(), clear: vi.fn(), render: vi.fn(() => { throw new Error("draw"); }) };
    expect(() => pass.render(renderer as unknown as THREE.WebGLRenderer, {} as THREE.WebGLRenderTarget)).toThrow("draw");
    expect(renderer.clear).toHaveBeenCalledWith(true, true, true);
    expect(renderer.autoClear).toBe(true); expect(renderer.shadowMap.enabled).toBe(true);
    expect(register).toHaveBeenCalledOnce(); pass.dispose(); expect(unregister).toHaveBeenCalledOnce();
    f.materials.dispose();
  });
  it("admits hb_terrain meshes with non-discarding terrainDepth and keeps them invariant across bare-crown invalidation", () => {
    const f = fixture();
    const land = new THREE.Mesh(new THREE.BoxGeometry(), f.materials.terrain());
    land.name = "island_terrain";
    f.group.add(land);
    f.registry.add(land);
    f.world.updateMatrixWorld(true); f.registry.sync(f.world);
    expect(f.registry.scene.children).toHaveLength(1);
    const proxy = f.registry.scene.children[0] as THREE.Mesh;
    expect(proxy.name).toBe("island_terrain-predepth");
    const depth = proxy.material as THREE.MeshDepthMaterial;
    expect(depth.name).toBe("hb_terrain_predepth");
    expect(depth.colorWrite).toBe(false);
    expect(depth.customProgramCacheKey()).toBe("hb_terrain_predepth_v1");
    const ver = depth.version;
    f.uniforms.uFoliage.value.set(0, 0, 0, 1);
    f.materials.invalidateSeason(f.world);
    expect(depth.version).toBe(ver);
    land.geometry.dispose(); f.materials.dispose();
  });

  it("admits hb_veg_solid InstancedMesh with swaying hb_veg_predepth and rejects instanceColor", () => {
    const f = fixture();
    f.uniforms.uFoliage.value.set(0, 1, 0, 0);
    const geom = new THREE.BoxGeometry();
    geom.setAttribute("aVegMeta", new THREE.InstancedBufferAttribute(new Float32Array([0.2, 1.0, 1.1, 0.5, 0.7, 0.95, 0.8, 0.3]), 4));
    const veg = new THREE.InstancedMesh(geom, f.materials.vegSolid(), 2);
    veg.name = "veg_pine_broad";
    f.group.add(veg);
    f.registry.add(veg);
    f.world.updateMatrixWorld(true);
    f.registry.sync(f.world);
    expect(f.registry.scene.children).toHaveLength(1);
    const proxy = f.registry.scene.children[0] as THREE.InstancedMesh;
    expect(proxy.isInstancedMesh).toBe(true);
    expect(proxy.name).toBe("veg_pine_broad-predepth");
    expect(proxy.count).toBe(2);
    const depth = proxy.material as THREE.MeshDepthMaterial;
    expect(depth.name).toBe("hb_veg_predepth");
    expect(depth.colorWrite).toBe(false);
    expect(depth.customProgramCacheKey()).toContain("veg-instanced");

    // Seasonal invalidation updates hb_veg_predepth cleanly
    const ver = depth.version;
    const summerKey = depth.customProgramCacheKey();
    f.uniforms.uFoliage.value.set(0, 0, 0, 1);
    f.materials.invalidateSeason(f.world);
    expect(depth.version).toBe(ver + 1);
    expect(depth.customProgramCacheKey()).not.toBe(summerKey);

    // Setting instanceColor disqualifies an InstancedMesh from StaticDepthRegistry
    const bad = new THREE.InstancedMesh(geom, f.materials.vegSolid(), 1);
    bad.setColorAt(0, new THREE.Color(0xffffff));
    f.group.add(bad);
    f.registry.add(bad);
    expect(f.registry.scene.children).toHaveLength(1);

    geom.dispose();
    f.materials.dispose();
  });
});

describe("depth shader coverage", () => {
  it.each([false, true])("compiles seasonal discard only for bare crowns (prepass=%s)", (prepass) => {
    const f = fixture();
    for (const fall of [0, 0.001, 0.0011, 1]) {
      f.uniforms.uFoliage.value.set(0, 1 - fall, 0, fall);
      const shader = { vertexShader: THREE.ShaderLib.depth.vertexShader, fragmentShader: THREE.ShaderLib.depth.fragmentShader, uniforms: {}, defines: {} as Record<string, string> };
      const depth = f.materials.kitDepth(prepass);
      depth.onBeforeCompile(shader as unknown as Parameters<THREE.Material["onBeforeCompile"]>[0], {} as THREE.WebGLRenderer);
      expect(shader.vertexShader).toContain("vHbCol = color;");
      expect(shader.vertexShader).toContain("vHbWorld = (modelMatrix * hbW).xyz;");
      expect("HB_BARE" in shader.defines).toBe(fall > 0.001);
      expect(shader.fragmentShader).toContain("#ifdef HB_BARE\n  {");
      expect(shader.fragmentShader).toContain("if (hbDropLeaf(pid, vHbCol.rgb, vHbWorld)) discard;");
      expect(depth.customProgramCacheKey()).toMatch(fall > 0.001 ? /_bare(?:_|$)/ : /_leaf(?:_|$)/);
    }
    f.materials.dispose();
  });
});

describe("E02 retired mainland", () => {
  it("is hidden and detached before registration, so the island's depth pass never draws it", () => {
    const f = fixture();
    f.source.name = "island_en_opaque";
    const mainland = new THREE.Mesh(new THREE.BoxGeometry(), f.materials.kit());
    mainland.name = RETIRED_MAINLAND;
    f.group.add(mainland);
    expect(retireMainland(f.group)).toBe(mainland);
    expect(mainland.visible).toBe(false);
    expect(mainland.parent).toBeNull();
    expect(f.group.getObjectByName(RETIRED_MAINLAND)).toBeUndefined();
    // IslandSystem's registration pass: every remaining mesh under the island root
    f.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) f.registry.add(o as THREE.Mesh); });
    f.world.updateMatrixWorld(true); f.registry.sync(f.world);
    expect(f.registry.scene.children.map((c) => c.name)).toEqual(["island_en_opaque-predepth"]);
    // a stale reference registered later still contributes nothing: it is not attached to the world
    f.registry.add(mainland); f.registry.sync(f.world);
    expect(f.registry.scene.children.filter((c) => c.visible).map((c) => c.name)).toEqual(["island_en_opaque-predepth"]);
    f.materials.dispose();
  });
  it("is a no-op once the export no longer carries the node", () => {
    const f = fixture();
    expect(retireMainland(f.group)).toBeNull();
    expect(f.group.children).toEqual([f.source]);
    f.materials.dispose();
  });
});
