import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { afterAll, describe, expect, it, vi } from "vitest";
import manifestJson from "../../../public/harbour/kit/manifest.json";
import type { AssetStore } from "../engine/assets";
import type { EngineContext, PreparationService } from "../engine/types";
import type { HarbourModel } from "../model/types";
import type { HarbourSim } from "../sim/sim";
import type { KitManifest } from "./hull-kit";
import { bakeGltf, loadWreckKit, validateWreckCapacity } from "./hull-kit";
import { FleetSystem } from "./fleet-system";

const manifest = manifestJson as unknown as KitManifest;
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const parsed = new Map<string, Promise<GLTF>>();
const parsedResources = new Set<THREE.BufferGeometry | THREE.Material>();
function parseWreck(path: string): Promise<GLTF> {
  let hit = parsed.get(path);
  if (!hit) {
    const data = readFileSync(`public${path}`), buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    hit = loader.parseAsync(buffer, "").then((gltf) => {
      gltf.scene.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { parsedResources.add(m.geometry); for (const mat of Array.isArray(m.material) ? m.material : [m.material]) parsedResources.add(mat); } });
      return gltf;
    });
    parsed.set(path, hit);
  }
  return hit;
}
afterAll(() => {
  for (const resource of parsedResources) resource.dispose();
  parsedResources.clear(); parsed.clear();
});

describe("reserved wreck geometry", () => {
  it("keeps generated counts current and exactly matches the installed GLTFLoader/bake layout", async () => {
    const assets = { gltf: parseWreck } as unknown as AssetStore;
    const submit = vi.fn(async <T>(work: () => T) => work());
    const items = await loadWreckKit(assets, manifest, new Set(manifest.wreck_kit!.items.map((item) => item.id)), { submit } as unknown as PreparationService);
    expect(items.size).toBe(20); expect(submit.mock.calls.length).toBeGreaterThan(20);
    for (const item of manifest.wreck_kit!.items) {
      const loaded = items.get(item.id)!;
      expect(() => validateWreckCapacity(item, loaded.full, loaded.bare)).not.toThrow();
      expect(() => validateWreckCapacity({ ...item, capacity: { full: { vertices: 1, indices: 1 } } }, loaded.full, loaded.bare)).toThrow("capacity mismatch");
      loaded.full.dispose(); loaded.bare?.dispose();
    }
  });

  it("adds deferred cove geometry without replacing any sailing-fleet attribute allocation", async () => {
    const item = manifest.wreck_kit!.items.find((it) => it.id === "wreck_great_hulk")!;
    const gltf = await parseWreck(`/harbour/kit/${item.file}`);
    const material = new THREE.MeshStandardMaterial(), services = new Map();
    const ctx = { scene: new THREE.Scene(), services, assets: { gltf: async () => gltf } } as unknown as EngineContext;
    const system = new FleetSystem(), f = system as unknown as {
      mesh: THREE.BatchedMesh; buildMesh(ctx: EngineContext, max: number): void; loadCove(): Promise<void>;
      uniforms: { uFleetData: THREE.IUniform<THREE.Texture>; uFleetPaint: THREE.IUniform<THREE.Texture> };
    };
    const base = bakeGltf(gltf, item.nodes, { wreck: true });
    Object.assign(system, { ctx, material, kit: { manifest: { hulls: [], props: [], wreck_kit: { items: [item] } }, hulls: new Map([["base", { id: "base", full: base, lod: null }]]), props: new Map() } });
    f.buildMesh(ctx, 10);
    const geometry = f.mesh.geometry, attributes = { ...geometry.attributes }, index = geometry.index;
    const resize = vi.spyOn(f.mesh, "setGeometrySize");
    await f.loadCove();
    expect(resize).not.toHaveBeenCalled(); expect(f.mesh.geometry).toBe(geometry); expect(geometry.index).toBe(index);
    for (const [name, attribute] of Object.entries(attributes)) expect(geometry.attributes[name]).toBe(attribute);
    f.mesh.dispose(); base.dispose(); material.dispose(); f.uniforms.uFleetData.value.dispose(); f.uniforms.uFleetPaint.value.dispose();
  });

  it("stages fallback wreck matrices while hidden and keeps the previous complete scenery until publication", async () => {
    const jobs: Array<() => void> = [], visible = new Map<number, boolean>();
    let next = 1;
    const mesh = {
      addInstance: vi.fn(() => next++), deleteInstance: vi.fn(), instanceCount: 0, maxInstanceCount: 100,
      setVisibleAt: vi.fn((id: number, shown: boolean) => visible.set(id, shown)), setMatrixAt: vi.fn(),
    };
    const prep = { submit: <T>(work: (deadline: number) => T) => new Promise<T>((resolve, reject) => { jobs.push(() => { try { resolve(work(-Infinity)); } catch (error) { reject(error); } }); }) } as unknown as PreparationService;
    const ctx = { services: new Map<string, unknown>([["preparation", prep], ["ground", { heightAt: () => 1 }]]) } as unknown as EngineContext;
    const fleet = new FleetSystem(), internal = fleet as unknown as {
      ensureData(count: number): void; coveStage: { wrecks: Array<{ inst: number }>; abort: AbortController };
      placeWrecks(model: HarbourModel, sim: HarbourSim): void;
      uniforms: { uFleetData: THREE.IUniform<THREE.Texture>; uFleetPaint: THREE.IUniform<THREE.Texture> };
    };
    const geometry = new THREE.BoxGeometry();
    Object.assign(fleet, { mesh, ctx, coveState: "done", geomIds: new Map([["wreck_a", 0], ["wreck_b", 1], ["wreck_c", 2]]),
      kit: { props: new Map(["wreck_a", "wreck_b", "wreck_c"].map((id) => [id, { geometry, loa: 10 }])) },
    });
    internal.coveStage.wrecks = [{ inst: 0 }];
    internal.ensureData(100);
    const model = { boats: [], readings: { wrecks: [{ id: "dead", name: "Dead", symbol: "D", deathDate: "2020-01-01", peakMcap: 1000 }] } } as unknown as HarbourModel;
    const sim = { pose: { count: 0 }, layout: { wrecks: [0], loa: { large: 18 }, slots: [{ id: "wreck/a", x: 0, z: 0, cls: "large", heading: 0 }] } } as unknown as HarbourSim;
    const step = async () => { jobs.shift()?.(); for (let i = 0; i < 8; i++) await Promise.resolve(); };
    internal.placeWrecks(model, sim); await step();
    expect(internal.coveStage.wrecks).toEqual([{ inst: 0 }]); expect(mesh.deleteInstance).not.toHaveBeenCalled();
    expect(mesh.setMatrixAt).toHaveBeenCalledOnce(); expect(visible.get(1)).toBe(false);
    await step();
    expect(mesh.deleteInstance).toHaveBeenCalledExactlyOnceWith(0); expect(internal.coveStage.wrecks[0].inst).toBe(1); expect(visible.get(1)).toBe(true);
    internal.placeWrecks(model, sim); await step(); internal.coveStage.abort.abort(); await step();
    expect(mesh.deleteInstance).toHaveBeenLastCalledWith(2); expect(internal.coveStage.wrecks[0].inst).toBe(1);
    internal.uniforms.uFleetData.value.dispose(); internal.uniforms.uFleetPaint.value.dispose(); geometry.dispose();
  });
});
