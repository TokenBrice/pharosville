import * as THREE from "three";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import { FleetSystem } from "./fleet-system";
import type { HullVariant, Kit } from "./hull-kit";

const harness = vi.hoisted(() => ({ loadKitFull: vi.fn() }));
vi.mock("./hull-kit", async (original) => ({ ...await original<object>(), loadKitFull: harness.loadKitFull }));
beforeEach(() => { harness.loadKitFull.mockReset(); });

interface FleetHarness {
  kit: Kit; mesh: THREE.BatchedMesh; geomIds: Map<string, number>; fullState: string;
  buildMesh(ctx: EngineContext, maxInstances: number): void; loadFullKit(): Promise<void>;
  uniforms: { uFleetData: THREE.IUniform<THREE.Texture>; uFleetPaint: THREE.IUniform<THREE.Texture> };
}

function fixture() {
  const lodGeom = new THREE.BoxGeometry(2, 2, 2), fullGeom = new THREE.BoxGeometry(4, 4, 4, 2, 2, 2);
  const fullV = fullGeom.attributes.position.count, fullI = fullGeom.index!.count;
  const lodV = lodGeom.attributes.position.count, lodI = lodGeom.index!.count;
  expect(fullV).toBeGreaterThan(lodV);
  const variant: HullVariant = {
    id: "hull", family: "usd", cls: "boat", loa: 10, beam: 2, full: null, lod: lodGeom,
    bowCleat: new THREE.Vector3(4, 1, 0), sternCleat: new THREE.Vector3(-4, 1, 0),
    masthead: new THREE.Vector3(0, 8, 0), sternLantern: new THREE.Vector3(-4, 2, 0), top: 8, oars: false,
  };
  const kit: Kit = {
    manifest: { hulls: [{ id: "hull", file: "hull.glb", family: "usd", class: "boat", rig: "usd", loa_m: 10, beam_m: 2, freeboard_m: 1, lod: "hull-lod.glb", tris: fullI / 3, capacity: { vertices: fullV, indices: fullI }, nodes: [] }], props: [] },
    hulls: new Map([["hull", variant]]),
    props: new Map(),
  };
  const material = new THREE.MeshStandardMaterial();
  const system = new FleetSystem(), f = system as unknown as FleetHarness;
  const ctx = {
    scene: new THREE.Scene(), services: new Map(), assets: {}, signal: new AbortController().signal,
  } as unknown as EngineContext;
  Object.assign(system, { kit, material, ctx });
  f.buildMesh(ctx, 8);
  return { system, f, kit, ctx, material, lodGeom, fullGeom, fullV, fullI, lodV, lodI };
}

describe("LOD-first fleet geometry reservation", () => {
  it("reserves the exact full-hull footprint at boot and upgrades the BatchedMesh slot in place", async () => {
    const f = fixture();
    try {
      expect(f.f.fullState).toBe("wait");
      const fullId = f.f.geomIds.get("hull")!, lodId = f.f.geomIds.get("hull#lod")!;
      expect(fullId).not.toBe(lodId);
      // The full slot holds the LOD placeholder initially while reserving the full hull's exact counts.
      expect(f.f.mesh.unusedVertexCount).toBe(0);
      expect(f.f.mesh.unusedIndexCount).toBe(0);
      const resize = vi.spyOn(f.f.mesh, "setGeometrySize"), replace = vi.spyOn(f.f.mesh, "setGeometryAt");
      const attributes = { ...f.f.mesh.geometry.attributes }, index = f.f.mesh.geometry.index;
      harness.loadKitFull.mockResolvedValueOnce(new Map([["hull", { geometry: f.fullGeom, top: 9 }]]));
      await f.f.loadFullKit();
      expect(replace).toHaveBeenCalledExactlyOnceWith(fullId, f.fullGeom);
      expect(resize).not.toHaveBeenCalled();
      expect(f.f.mesh.geometry.attributes.position).toBe(attributes.position);
      expect(f.f.mesh.geometry.index).toBe(index);
      expect(f.f.fullState).toBe("done");
      const variant = f.kit.hulls.get("hull")!;
      expect(variant.full).toBe(f.fullGeom);
      expect(variant.top).toBe(9);
    } finally {
      f.f.mesh.dispose(); f.material.dispose(); f.lodGeom.dispose(); f.fullGeom.dispose();
      f.f.uniforms.uFleetData.value.dispose(); f.f.uniforms.uFleetPaint.value.dispose();
    }
  });

  it("marks a complete kit as done and never tries to load deferred full hulls", async () => {
    const f = fixture();
    try {
      const variant = f.kit.hulls.get("hull")!;
      variant.full = f.fullGeom;
      // Rebuilding with the full geometry present adds it directly and finishes the state machine.
      f.f.geomIds.clear();
      f.f.mesh.dispose();
      f.f.buildMesh(f.ctx, 8);
      expect(f.f.fullState).toBe("done");
      await f.f.loadFullKit();
      expect(harness.loadKitFull).not.toHaveBeenCalled();
    } finally {
      f.f.mesh.dispose(); f.material.dispose(); f.lodGeom.dispose(); f.fullGeom.dispose();
      f.f.uniforms.uFleetData.value.dispose(); f.f.uniforms.uFleetPaint.value.dispose();
    }
  });

  it("allocates every full geometry slot contiguously before the LOD slots and upgrades at most two per frame", async () => {
    const ids = ["a", "b", "c"];
    const lodGeoms = ids.map(() => new THREE.BoxGeometry(2, 2, 2));
    const fullGeoms = ids.map(() => new THREE.BoxGeometry(4, 4, 4, 2, 2, 2));
    const variants: HullVariant[] = ids.map((id, i) => ({
      id, family: "usd", cls: "boat", loa: 10, beam: 2, full: null, lod: lodGeoms[i],
      bowCleat: new THREE.Vector3(), sternCleat: new THREE.Vector3(), masthead: new THREE.Vector3(), sternLantern: new THREE.Vector3(),
      top: 8, oars: false,
    }));
    const kit: Kit = {
      manifest: {
        hulls: ids.map((id, i) => ({
          id, file: `${id}.glb`, family: "usd", class: "boat", rig: "usd", loa_m: 10, beam_m: 2, freeboard_m: 1, lod: `${id}-lod.glb`,
          capacity: { vertices: fullGeoms[i].attributes.position.count, indices: fullGeoms[i].index!.count }, nodes: [],
        })),
        props: [],
      },
      hulls: new Map(ids.map((id, i) => [id, variants[i]])),
      props: new Map(),
    };
    const material = new THREE.MeshStandardMaterial();
    const system = new FleetSystem(), f = system as unknown as FleetHarness;
    const submit = vi.fn(async <T>(work: () => T, _options?: unknown) => work());
    const ctx = {
      scene: new THREE.Scene(), services: new Map([["preparation", { submit }]]), assets: {}, signal: new AbortController().signal,
    } as unknown as EngineContext;
    Object.assign(system, { kit, material, ctx });
    f.buildMesh(ctx, 8);
    try {
      expect(ids.map((id) => f.geomIds.get(id))).toEqual([0, 1, 2]);
      expect(ids.map((id) => f.geomIds.get(`${id}#lod`))).toEqual([3, 4, 5]);
      const replace = vi.spyOn(f.mesh, "setGeometryAt");
      const perSlice: number[] = [];
      submit.mockImplementation(async <T>(work: () => T, _options?: unknown) => {
        const before = replace.mock.calls.length;
        const result = await work();
        perSlice.push(replace.mock.calls.length - before);
        return result;
      });
      harness.loadKitFull.mockResolvedValueOnce(new Map(ids.map((id, i) => [id, { geometry: fullGeoms[i], top: 9 }])));
      await f.loadFullKit();
      expect(replace).toHaveBeenCalledTimes(3);
      expect(perSlice).toEqual([2, 1]);
      expect(submit).toHaveBeenCalledTimes(2);
      for (const call of submit.mock.calls) expect(call[1]).toMatchObject({ priority: "background", nextFrame: true });
      expect(f.fullState).toBe("done");
    } finally {
      f.mesh.dispose(); material.dispose();
      for (const g of [...lodGeoms, ...fullGeoms]) g.dispose();
      f.uniforms.uFleetData.value.dispose(); f.uniforms.uFleetPaint.value.dispose();
    }
  });

  it("disposes retained kit hull, LOD and prop geometries on teardown", () => {
    const f = fixture();
    const propGeom = new THREE.BoxGeometry();
    f.kit.props.set("buoy", { geometry: propGeom, loa: 2, nodes: [] });
    const variant = f.kit.hulls.get("hull")!;
    variant.full = f.fullGeom;
    const lodDispose = vi.spyOn(f.lodGeom, "dispose"), fullDispose = vi.spyOn(f.fullGeom, "dispose"), propDispose = vi.spyOn(propGeom, "dispose");
    f.system.dispose(f.ctx);
    expect(lodDispose).toHaveBeenCalledOnce();
    expect(fullDispose).toHaveBeenCalledOnce();
    expect(propDispose).toHaveBeenCalledOnce();
    f.material.dispose();
  });
});
