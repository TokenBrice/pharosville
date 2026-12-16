import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { AssetStore } from "../engine/assets";
import type { HarbourMaterials } from "../world/materials";
import type { CivicBoards } from "./boards";
import type { ManifestKind } from "./assemble";
import { Shipyard } from "./shipyard";
import type { PrelaunchCoin } from "./yard";

function coloredBox(name: string, material: THREE.Material): THREE.Mesh {
  const g = new THREE.BoxGeometry(2, 2, 2);
  g.deleteAttribute("uv");
  const color = new Float32Array(g.attributes.position.count * 4).fill(1);
  g.setAttribute("color", new THREE.BufferAttribute(color, 4));
  const mesh = new THREE.Mesh(g, material);
  mesh.name = name;
  return mesh;
}

function fixture(lod: string | undefined) {
  const material = new THREE.MeshStandardMaterial();
  material.name = "hb_kit";
  const stage = new THREE.Group();
  for (const name of ["keel_only", "ribs", "planked", "painted"]) stage.add(coloredBox(name, material));
  const kits = new Map<string, { scene: THREE.Group }>([
    ["/harbour/civic/hull-stages.glb", { scene: stage }],
  ]);
  if (lod) {
    const h = new THREE.Group();
    const mesh = coloredBox("lod", material);
    const paint = new Float32Array(mesh.geometry.attributes.position.count).fill(1);
    const brand = new Float32Array(mesh.geometry.attributes.position.count).fill(1);
    mesh.geometry.setAttribute("_paint", new THREE.BufferAttribute(paint, 1));
    mesh.geometry.setAttribute("_brand", new THREE.BufferAttribute(brand, 1));
    h.add(mesh);
    kits.set(`/harbour/kit/${lod}`, { scene: h });
  }
  const manifest = {
    hulls: [{
      id: "test_hull", file: "full.glb", ...(lod ? { lod } : {}), family: "usd", class: "medium", loa_m: 10,
      nodes: [
        { name: "masthead_light", origin: [0, 8, 0] },
        { name: "bow_cleat", origin: [4, 1, 0] },
        { name: "stern_cleat", origin: [-4, 1, 0] },
      ],
    }],
  };
  const requested: string[] = [];
  const assets = {
    json: async (url: string) => {
      if (url === "/harbour/kit/manifest.json") return manifest;
      throw new Error(`unexpected json ${url}`);
    },
    gltf: async (url: string) => {
      requested.push(url);
      const g = kits.get(url);
      if (!g) throw new Error(`unexpected gltf ${url}`);
      return g;
    },
    releaseGltf: async () => {},
  } as unknown as AssetStore;
  const root = new THREE.Group();
  const slip = new THREE.Object3D();
  slip.name = "slip_0";
  root.add(slip);
  root.updateMatrixWorld(true);
  const plot = {
    plot: { id: "shipyard", kind: "shipyard", position: [0, 0, 0] as [number, number, number], rotationY: 0, footprint: [10, 10] as [number, number] },
    spec: {
      file: "shipyard.glb", footprint: [10, 10], nodes: [], loa_m: 13, keel_bottom_y: -1.34,
      slips: [{ name: "slip_0", origin: [0, 0, 0] as [number, number, number], toe: [0, 0, 1] as [number, number, number], slope_rad: 0, max_loa_m: 34, width_m: 9 }],
      berths: [],
    },
    root,
    nodes: new Map<string, THREE.Object3D>([["slip_0", slip]]),
  };
  const stageSpec: ManifestKind = { file: "hull-stages.glb", footprint: null, nodes: [], loa_m: 13, keel_bottom_y: -1.34 };
  const coin: PrelaunchCoin = {
    id: "test-coin", name: "Test Coin", symbol: "TEST", pegCurrency: "USD", pegType: "peggedUSD",
    launchPhase: "launching-soon", expectedLaunchDate: null, logo: null, brandColor: "#1E5AA8", llamaId: null,
  };
  const mats = { apply: () => {}, kit: () => material } as unknown as HarbourMaterials;
  const boards = { alloc: () => null, stage: async () => {}, ctx: null } as unknown as CivicBoards;
  return { assets, requested, plot, stageSpec, coin, mats, boards, material };
}

describe("Shipyard rigged hulls use the eager LOD pack", () => {
  it("constructs rigged yard hulls from the manifest LOD and never requests the deferred full hull", async () => {
    const f = fixture("lod.glb");
    const yard = await Shipyard.build(
      f.plot as never, f.mats, f.boards, [f.coin], f.stageSpec, f.assets, null,
    );
    try {
      expect(f.requested).toContain("/harbour/kit/lod.glb");
      expect(f.requested).not.toContain("/harbour/kit/full.glb");
      expect(f.requested).not.toContain("/harbour/kit/hull_usd_fisher_skiff.glb");
      expect(yard.hulls[0]).toMatchObject({ stage: "rigged", slot: { kind: "slip", index: 0 } });
      expect(yard.hulls[0].position).not.toBeNull();
    } finally {
      yard.dispose();
      f.material.dispose();
    }
  });

  it("falls back to the painted stage hull when the manifest has no LOD instead of fetching the full hull", async () => {
    const f = fixture(undefined);
    const yard = await Shipyard.build(
      f.plot as never, f.mats, f.boards, [f.coin], f.stageSpec, f.assets, null,
    );
    try {
      expect(f.requested).not.toContain("/harbour/kit/full.glb");
      expect(yard.hulls[0]).toMatchObject({ stage: "rigged", slot: { kind: "slip", index: 0 } });
      expect(yard.hulls[0].position).not.toBeNull();
    } finally {
      yard.dispose();
      f.material.dispose();
    }
  });
});
