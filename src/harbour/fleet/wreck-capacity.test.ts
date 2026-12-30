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
import { bakeGltf, loadKitLod, loadWreckKit, validateWreckCapacity } from "./hull-kit";
import { rigRadius } from "./visibility";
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

function sourceBytes(sources: Iterable<THREE.BufferGeometry | null>) {
  let bytes = 0;
  for (const g of sources) if (g) {
    bytes += g.index?.array.byteLength ?? 0;
    for (const attr of Object.values(g.attributes)) bytes += attr.array.byteLength;
  }
  return bytes;
}

describe("fleet batch ownership", () => {
  it("releases every baked source after the full kit and cove uploads, retaining exact placement metrics", async () => {
    const assets = { json: async () => manifest, gltf: parseWreck } as unknown as AssetStore;
    const ctx = { scene: new THREE.Scene(), services: new Map(), assets } as unknown as EngineContext;
    const system = new FleetSystem(), kit = await loadKitLod(assets);
    Object.assign(system, { ctx, kit, material: new THREE.MeshStandardMaterial(), layout: { moorings: [] } });
    // Only the test keeps the batch inputs, as independent references for every metric.
    const copy = vi.spyOn(THREE.BatchedMesh.prototype, "setGeometryAt");
    const dispose = vi.spyOn(THREE.BufferGeometry.prototype, "dispose");
    try {
      system["buildMesh"](ctx, 8);
      await system["loadCove"]();
      await system["loadFullKit"]();
      const inputs = new Map(copy.mock.calls);
      const source = (id: string) => inputs.get(system["geomIds"].get(id)!)!;
      const items = system["coveStage"]["items"]!;
      expect(items.size).toBe(manifest.wreck_kit!.items.length);
      expect(sourceBytes(inputs.values())).toBeGreaterThan(20 * 1024 ** 2);
      expect(new Set(dispose.mock.instances)).toEqual(new Set(inputs.values()));
      expect(dispose).toHaveBeenCalledTimes(inputs.size);
      expect(sourceBytes([
        ...Array.from(kit.hulls.values()).flatMap(h => [h.lod, h.full]),
        ...Array.from(kit.props.values(), p => p.geometry),
        ...Array.from(items.values()).flatMap(it => [it.full, it.bare]),
      ])).toBe(0);
      for (const h of kit.hulls.values()) {
        const lod = source(`${h.id}#lod`), full = source(h.id);
        expect(h.fullUploaded).toBe(true);
        expect(h.top).toBe(Math.max(lod.boundingBox!.max.y, full.boundingBox!.max.y));
        expect(h.rigRadius).toBe(Math.max(rigRadius(lod), rigRadius(full)));
      }
      system["placeBuoys"]();
      const buoy = source("mooring_buoy"), box = buoy.boundingBox!, sphere = buoy.boundingSphere!;
      expect(system["buoySize"]).toBe(box.max.y - box.min.y);
      expect(system["buoyReach"]).toBe(sphere.center.length() + sphere.radius);
      for (const item of items.values()) {
        const full = source(item.id), hull = source(`${item.id}#bare`) ?? full;
        expect(item.bboxMaxY).toBe(full.boundingBox!.max.y);
        expect(item.hullTop).toBe(hull.boundingBox!.max.y);
        const pos = hull.attributes.position;
        let i = 0;
        while (i < pos.count && pos.getY(i) !== item.hullTop) i++;
        expect(item.topVertex).toEqual(new THREE.Vector3().fromBufferAttribute(pos, i));
      }
    } finally {
      copy.mockRestore(); dispose.mockRestore();
      system.dispose(ctx);
    }
  }, 60_000);

  it("retries only missing hulls after a partial upgrade has released its sources", async () => {
    const [first, second] = manifest.hulls;
    const subset = { hulls: [first, second], props: [] };
    const gltf = vi.fn(parseWreck);
    const assets = { json: async () => subset, gltf } as unknown as AssetStore;
    const ctx = { scene: new THREE.Scene(), services: new Map(), assets } as unknown as EngineContext;
    const system = new FleetSystem(), kit = await loadKitLod(assets);
    Object.assign(system, { ctx, kit, material: new THREE.MeshStandardMaterial() });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      system["buildMesh"](ctx, 8);
      gltf.mockImplementation(async url => {
        if (url.endsWith(second.file)) throw new Error("missing full hull");
        return parseWreck(url);
      });
      await system["loadFullKit"]();
      expect(kit.hulls.get(first.id)).toMatchObject({ fullUploaded: true, full: null, lod: null });
      expect(kit.hulls.get(second.id)).toMatchObject({ fullUploaded: false, full: null, lod: null });
      gltf.mockClear().mockImplementation(parseWreck);
      system["fullState"] = "wait";
      await system["loadFullKit"]();
      expect(gltf).toHaveBeenCalledExactlyOnceWith(`/harbour/kit/${second.file}`);
      expect(kit.hulls.get(second.id)).toMatchObject({ fullUploaded: true, full: null, lod: null });
    } finally {
      warn.mockRestore(); system.dispose(ctx);
    }
  });
});

describe("reserved wreck geometry", () => {
  it("keeps generated counts current and exactly matches the installed GLTFLoader/bake layout", async () => {
    const assets = { gltf: parseWreck } as unknown as AssetStore;
    const submit = vi.fn(async <T>(work: () => T) => work());
    const items = await loadWreckKit(assets, manifest, new Set(manifest.wreck_kit!.items.map((item) => item.id)), { submit } as unknown as PreparationService);
    expect(items.size).toBe(20); expect(submit.mock.calls.length).toBeGreaterThan(20);
    for (const item of manifest.wreck_kit!.items) {
      const loaded = items.get(item.id)!;
      expect(() => validateWreckCapacity(item, loaded.full!, loaded.bare)).not.toThrow();
      expect(() => validateWreckCapacity({ ...item, capacity: { full: { vertices: 1, indices: 1 } } }, loaded.full!, loaded.bare)).toThrow("capacity mismatch");
      loaded.full!.dispose(); loaded.bare?.dispose();
    }
  });

  it("adds deferred cove geometry without replacing any sailing-fleet attribute allocation", async () => {
    const item = manifest.wreck_kit!.items.find((it) => it.id === "wreck_great_hulk")!;
    const gltf = await parseWreck(`/harbour/kit/${item.file}`);
    const material = new THREE.MeshStandardMaterial(), services = new Map();
    const ctx = { scene: new THREE.Scene(), services, assets: { gltf: async () => gltf } } as unknown as EngineContext;
    const system = new FleetSystem(), f = system as unknown as {
      mesh: THREE.BatchedMesh; buildMesh(ctx: EngineContext, max: number): void; loadCove(): Promise<void>;
    };
    const base = bakeGltf(gltf, item.nodes, { wreck: true });
    Object.assign(system, { ctx, material, kit: { manifest: { hulls: [], props: [], wreck_kit: { items: [item] } }, hulls: new Map([["base", { id: "base", full: base, lod: null }]]), props: new Map() } });
    f.buildMesh(ctx, 10);
    const geometry = f.mesh.geometry, attributes = { ...geometry.attributes }, index = geometry.index;
    const resize = vi.spyOn(f.mesh, "setGeometrySize");
    await f.loadCove();
    expect(resize).not.toHaveBeenCalled(); expect(f.mesh.geometry).toBe(geometry); expect(geometry.index).toBe(index);
    for (const [name, attribute] of Object.entries(attributes)) expect(geometry.attributes[name]).toBe(attribute);
    system.dispose(ctx);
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
