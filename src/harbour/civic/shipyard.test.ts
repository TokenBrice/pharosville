import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { AssetStore } from "../engine/assets";
import { inScarletGuard } from "../fleet/livery";
import type { HarbourMaterials } from "../world/materials";
import { isAlarmScarlet } from "../world/woodblock-palette";
import type { CivicBoards } from "./boards";
import type { ManifestKind } from "./assemble";
import { liveryRole, Shipyard, SIGNAL } from "./shipyard";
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

interface FixtureOpts {
  id?: string;
  file?: string;
  nodes?: Array<{ name: string; origin: [number, number, number] }>;
  buildLod?: (material: THREE.Material) => THREE.Group;
  slipY?: number;
}

function fixture(lod: string | undefined, opts: FixtureOpts = {}) {
  const material = new THREE.MeshStandardMaterial();
  material.name = "hb_kit";
  const stage = new THREE.Group();
  for (const name of ["keel_only", "ribs", "planked", "painted"]) stage.add(coloredBox(name, material));
  const kits = new Map<string, { scene: THREE.Group }>([
    ["/harbour/civic/hull-stages.glb", { scene: stage }],
  ]);
  if (lod) {
    const h = opts.buildLod ? opts.buildLod(material) : (() => {
      const group = new THREE.Group();
      const mesh = coloredBox("lod", material);
      const paint = new Float32Array(mesh.geometry.attributes.position.count).fill(1);
      const brand = new Float32Array(mesh.geometry.attributes.position.count).fill(1);
      mesh.geometry.setAttribute("_paint", new THREE.BufferAttribute(paint, 1));
      mesh.geometry.setAttribute("_brand", new THREE.BufferAttribute(brand, 1));
      group.add(mesh);
      return group;
    })();
    kits.set(`/harbour/kit/${lod}`, { scene: h });
  }
  const manifest = {
    hulls: [{
      id: opts.id ?? "test_hull", file: opts.file ?? "full.glb", ...(lod ? { lod } : {}), family: "usd", class: "medium", loa_m: 10,
      nodes: opts.nodes ?? [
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
    releaseGltf: vi.fn(async () => {}),
  } as unknown as AssetStore;
  const slipY = opts.slipY ?? 0;
  const root = new THREE.Group();
  root.position.set(0, slipY, 0);
  const slip = new THREE.Object3D();
  slip.name = "slip_0";
  root.add(slip);
  root.updateMatrixWorld(true);
  const plot = {
    plot: { id: "shipyard", kind: "shipyard", position: [0, slipY, 0] as [number, number, number], rotationY: 0, footprint: [10, 10] as [number, number] },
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
  it.each(["manifest", "lod"])("propagates a cancelled %s without painting fallback boards", async (step) => {
    const f = fixture("lod.glb"), abort = new DOMException("cancelled", "AbortError");
    if (step === "manifest") vi.spyOn(f.assets, "json").mockRejectedValue(abort);
    else {
      const load = f.assets.gltf;
      vi.spyOn(f.assets, "gltf").mockImplementation((url) => url.endsWith("lod.glb") ? Promise.reject(abort) : load(url));
    }
    const alloc = vi.spyOn(f.boards, "alloc");
    await expect(Shipyard.build(f.plot as never, f.mats, f.boards, [f.coin], f.stageSpec, f.assets, null)).rejects.toBe(abort);
    expect(alloc).not.toHaveBeenCalled();
    expect(f.assets.releaseGltf).toHaveBeenCalledWith("/harbour/civic/hull-stages.glb");
    f.material.dispose();
  });

  it("removes hidden boards when the atlas upload fails", async () => {
    const f = fixture(undefined);
    const boards = { ctx: {}, alloc: () => ({ w: 384, h: 96 }), paint: vi.fn(), place: vi.fn(), show: vi.fn(), remove: vi.fn(),
      stage: vi.fn().mockRejectedValue(new Error("upload failed")) };
    await expect(Shipyard.build(f.plot as never, f.mats, boards as unknown as CivicBoards, [f.coin], f.stageSpec, f.assets, null)).rejects.toThrow("upload failed");
    expect(boards.place).toHaveBeenCalledWith("yard:test-coin", expect.anything(), expect.anything(), false);
    expect(boards.show).not.toHaveBeenCalled();
    expect(boards.remove).toHaveBeenCalledWith("yard:test-coin");
    f.material.dispose();
  });

  it("constructs rigged yard hulls from the manifest LOD and never requests the deferred full hull", async () => {
    const f = fixture("lod.glb");
    const yard = await Shipyard.build(
      f.plot as never, f.mats, f.boards, [f.coin], f.stageSpec, f.assets, null,
    );
    try {
      expect(f.assets.releaseGltf).toHaveBeenCalledWith("/harbour/civic/hull-stages.glb");
      expect(f.assets.releaseGltf).toHaveBeenCalledWith("/harbour/kit/lod.glb");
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

describe("Shipyard SIGNAL flags obey One Scarlet (P0-06)", () => {
  it("keeps every SIGNAL colour outside the alarm scarlet band and scarlet guard", () => {
    expect(SIGNAL.length).toBeGreaterThan(0);
    for (const c of SIGNAL) {
      expect(isAlarmScarlet(c), c).toBe(false);
      expect(inScarletGuard(c), c).toBe(false);
    }
  });
});

describe("Shipyard grounding and ghost-sail stripping (P0-08)", () => {
  it("recomputes morph-baked bounds so rigged slip hulls sit on their blocks and strips ghost sails without harming boot-tops", async () => {
    // Build a single-mesh quantized-style "lod" geometry (scale 10, pos.y 6 -> hull metres = local * 10 + 6):
    //   tri 0: hull bottom/body (_brand=0, unmoved, hull y ∈ [-1.035, 0.60])
    //   tri 1: hull boot-top    (_brand=1, unmoved, hull y ∈ [-0.07, 0.43] — MUST survive per W3-06 B1)
    //   tri 2: high furled sail (_brand=1, morph moves y 2.0 → 10.5 — MUST be stripped)
    //   tri 3: high static sail (_brand=1, unmoved at y ∈ [9.8, 11.5] — MUST be stripped by y > 2.5)
    //   tri 4: low sprit sail   (_brand=1, morph moves y 0.6 → 1.9 — MUST be stripped by furl |dy| > 0.05)
    const S = 10, OY = 6;
    const toLocal = (y: number) => (y - OY) / S;
    const pts = [
      // tri 0: hull body + keel at -1.035
      0, toLocal(-1.035), 0, 0.2, toLocal(0.6), 0, -0.2, toLocal(0.6), 0.1,
      // tri 1: boot-top at [-0.07, +0.43]
      -0.1, toLocal(-0.07), 0.1, 0.1, toLocal(-0.07), 0.1, 0, toLocal(0.43), 0.1,
      // tri 2: high furled sail (starts at y = 2.0, morphs up to 10.5; also carries a deep negative morph offset on tri 2? No, put large morph on sail so stale bbox inflates!)
      0, toLocal(2.0), 0, 0.1, toLocal(2.0), 0, 0, toLocal(11.5), 0,
      // tri 3: static high _brand sail at [9.8, 11.5]
      0, toLocal(9.8), 0.05, 0.1, toLocal(9.8), 0.05, 0, toLocal(11.5), 0.05,
      // tri 4: low sprit sail (y = 0.6 → 1.9, below 2.5 m)
      0, toLocal(0.6), -0.05, 0.1, toLocal(0.6), -0.05, 0, toLocal(1.9), -0.05,
    ];
    // Relative morph deltas: tri 2 moves up (+0.85 local = +8.5 m) and tri 4 moves up (+0.13 local = +1.3 m);
    // give tri 2 a huge negative base + positive morph or vice versa so THREE's morph-inflated bbox reaches -8.795 m!
    // Specifically, Three's computeBoundingBox adds min(0, morphDelta) to min.y: if a sail vertex starts at 11.5 and morphs DOWN to 9.8
    // wait: in real GLBs morphTargetsRelative=true has dy = -0.84 (bringing inflated min.y to -8.795) on some vertices; simulate that!
    const morphDy = [
      0, 0, 0,          // tri 0: unmoved hull
      0, 0, 0,          // tri 1: unmoved boot-top
      (10.5 - 2.0) / S, (10.5 - 2.0) / S, -0.776, // tri 2: furled sail (negative dy on 3rd vtx inflates pre-bake bbox to -8.795 m!)
      0, 0, 0,          // tri 3: static high sail
      (1.9 - 0.6) / S, (1.9 - 0.6) / S, 0,        // tri 4: low sprit sail
    ];
    const morph = new Float32Array(pts.length);
    for (let i = 0; i < morphDy.length; i++) morph[i * 3 + 1] = morphDy[i];

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array((pts.length / 3) * 4).fill(1), 4));
    g.setAttribute("_paint", new THREE.Float32BufferAttribute(new Float32Array(pts.length / 3).fill(0), 1));
    g.setAttribute("_brand", new THREE.Float32BufferAttribute([
      0, 0, 0, // hull
      1, 1, 1, // boot-top
      1, 1, 1, // high furled sail
      1, 1, 1, // static high sail
      1, 1, 1, // low sprit sail
    ], 1));
    g.morphTargetsRelative = true;
    g.morphAttributes.position = [new THREE.Float32BufferAttribute(morph, 3)];
    g.computeVertexNormals();
    // Pre-cache morph-inflated bounding box (exactly what GLTFLoader / Three leaves before bakeMorph)
    g.computeBoundingBox();

    const slipY = 2.4;
    const f = fixture("corbita_lod.glb", {
      id: "corbita", file: "corbita.glb", nodes: [], slipY,
      buildLod: (material) => {
        const lodMesh = new THREE.Mesh(g, material);
        lodMesh.name = "lod";
        lodMesh.position.set(0, OY, 0);
        lodMesh.scale.set(S, S, S);
        lodMesh.morphTargetInfluences = [0];
        lodMesh.morphTargetDictionary = { furl: 0 };
        const lodScene = new THREE.Group();
        lodScene.add(lodMesh);
        return lodScene;
      },
    });
    const yard = await Shipyard.build(f.plot as never, f.mats, f.boards, [f.coin], f.stageSpec, f.assets, null);
    try {
      const placed = yard["placed"][0];
      expect(placed).not.toHaveProperty("hull");
      expect(placed).not.toHaveProperty("extra");
      // Grounding: keel must be real -1.035 m (not stale morph-inflated -8.795 m)
      expect(placed.keel).toBeCloseTo(-1.035, 2);
      // The retained mesh contains this hull followed by two non-indexed box posts (36 vertices each).
      const merged = yard["mesh"]!.geometry, pos = merged.attributes.position;
      const hullBox = new THREE.Box3();
      for (let i = 0; i < pos.count - 72; i++) hullBox.expandByPoint(new THREE.Vector3().fromBufferAttribute(pos, i));
      // World min.y of the hull must sit within ±0.15 m of the slip node (slipY = 2.4)
      expect(Math.abs(hullBox.min.y - slipY)).toBeLessThanOrEqual(0.15);
      // Ghost-sail stripping + boot-top preservation:
      // tri 0 (hull) + tri 1 (boot-top) = 2 triangles = 6 indices; tris 2, 3, 4 (all ghost sails) stripped!
      expect(merged.index!.count - 72).toBe(6);
      // Max world y is hull top at y = 0.60 -> 2.4 + (0.60 - (-1.035)) * 1.75 = 5.26125 m (no ghost sail at 18+ m!)
      expect(hullBox.max.y).toBeCloseTo(slipY + (0.6 - -1.035) * 1.75, 2);
    } finally {
      yard.dispose();
      f.material.dispose();
      g.dispose();
    }
  });
});

describe("shipyard livery paint codes", () => {
  it("matches pose.ts's 4.995 deck/trim boundary on both branches (LOD deck margins stay deck)", () => {
    // deck edge: the margin codes up to 4.98 (and anything under 4.995) are deck, never washed-out trim
    for (const r of [3.5, 4.0, 4.5, 4.75, 4.98, 4.994]) expect(liveryRole(r), String(r)).toBe("deck");
    // trim edge: from 4.995 on it is trim, up to the coachroof
    for (const r of [4.995, 5.0, 6.0, 6.499]) expect(liveryRole(r), String(r)).toBe("stripe");
    expect(liveryRole(6.5)).toBe("roof");
    expect(liveryRole(1.5)).toBe("topside");
    expect(liveryRole(3.0)).toBe("stripe");
    expect(liveryRole(0.5)).toBeNull();
    expect(liveryRole(7.5)).toBeNull();
  });
});
