import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { afterEach, describe, expect, it, vi } from "vitest";

// v3: the woodblock flora borrows the archipelago's press (archipelagoHandoff); tests hand one in or none.
const handoff = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./archipelago-system", () => ({ archipelagoHandoff: () => handoff.current }));
import { AssetStore } from "../engine/assets";
import { assembleShader } from "../engine/shader-recipes";
import type { Services } from "../engine/services";
import type { EngineContext, FrameState } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import { HarbourMaterials } from "./materials";
import layout from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { inGarden } from "./garden/site";
import { inCrown } from "./garden/crown";
import { PATTERN_CHERRY, PATTERN_MAPLE } from "./shaders/constants";
import {
  buildVegetationMeshes,
  buildVegetationPools,
  decodeLumaByte,
  decodeScaleByte,
  decodeSwayGainByte,
  decodeYawU16,
  dequantizePrototypeGeometry,
  HBVG_HEADER_BYTES,
  HBVG_RECORD_BYTES,
  HBVG_VERSION,
  indexPrototypeMeshes,
  parseVegetationInstances,
  VEG_CELL_SIZE,
  VEG_CELL_MIN_POOL,
  VEG_PROTOTYPE_NAMES,
  VEGETATION_INSTANCES_URL,
  VEGETATION_URL,
  VegetationSystem,
  ARCHIPELAGO_FLORA_URL,
  paintWoodblockFlora,
  WOODBLOCK_FLORA_CANOPY,
  WOODBLOCK_FLORA_PIGMENTS,
  domeWeldFoliage,
  VEG_DOME_BLEND,
  VEG_LEAF_RANK,
} from "./vegetation-system";
import { pinePrototypes } from "./garden/trees";
import { WoodblockMaterials } from "./woodblock-materials";
import { isAlarmScarlet } from "./woodblock-palette";
import { swayUniforms } from "./sway";
import { WB_VEG_LEAF, WB_VEG_SEASON, WOODBLOCK_KIND_FLAGS, woodblockDefines, WOODBLOCK_VERT, WOODBLOCK_FRAG } from "./shaders/woodblock";
import { BOTANY_PIGMENTS, DOME_BLEND } from "../../../scripts/harbour/archipelago/botany";
import { LazyVegetationSystem } from "../systems";
import type { QualityService, QualitySettings, QualityTier } from "../engine/quality";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

interface RawRecord {
  x: number;
  y: number;
  z: number;
  yawU16: number;
  scaleXZ: number;
  scaleY: number;
  protoId: number;
  seed: number;
  luma: number;
  swayGain: number;
}

function encodeHbvg(records: readonly RawRecord[], opts: { magic?: string; version?: number; protoCount?: number; flags?: number } = {}): ArrayBuffer {
  const magic = opts.magic ?? "HBVG";
  const version = opts.version ?? HBVG_VERSION;
  const protoCount = opts.protoCount ?? VEG_PROTOTYPE_NAMES.length;
  const flags = opts.flags ?? 0;
  const buf = new ArrayBuffer(HBVG_HEADER_BYTES + records.length * HBVG_RECORD_BYTES);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < 4; i++) bytes[i] = magic.charCodeAt(i);
  const view = new DataView(buf);
  view.setUint16(4, version, true);
  view.setUint16(6, protoCount, true);
  view.setUint32(8, records.length, true);
  view.setUint32(12, flags, true);
  records.forEach((r, idx) => {
    const off = HBVG_HEADER_BYTES + idx * HBVG_RECORD_BYTES;
    view.setFloat32(off, r.x, true);
    view.setFloat32(off + 4, r.y, true);
    view.setFloat32(off + 8, r.z, true);
    view.setUint16(off + 12, r.yawU16, true);
    view.setUint8(off + 14, r.scaleXZ);
    view.setUint8(off + 15, r.scaleY);
    view.setUint8(off + 16, r.protoId);
    view.setUint8(off + 17, r.seed);
    view.setUint8(off + 18, r.luma);
    view.setUint8(off + 19, r.swayGain);
  });
  return buf;
}

function makeQuantizedPrototype(name: string, translation: [number, number, number], scale: number): THREE.Mesh {
  const geom = new THREE.BufferGeometry();
  // Normalized Int16 triangle in [-1, 1] space mimicking KHR_mesh_quantization.
  const pos = new Int16Array([
    -16384, -32767, 0,
    16384, -32767, 0,
    0, 32767, 0,
  ]);
  const nor = new Int16Array([
    0, 0, 32767,
    0, 0, 32767,
    0, 0, 32767,
  ]);
  const col = new Uint8Array([
    40, 120, 60, Math.round((14 / 16) * 255),
    40, 120, 60, Math.round((14 / 16) * 255),
    40, 120, 60, Math.round((14 / 16) * 255),
  ]);
  const sway = new Float32Array([0, 0, 80]);
  geom.setAttribute("position", new THREE.BufferAttribute(pos, 3, true));
  geom.setAttribute("normal", new THREE.BufferAttribute(nor, 3, true));
  geom.setAttribute("color", new THREE.BufferAttribute(col, 4, true));
  geom.setAttribute("_sway", new THREE.BufferAttribute(sway, 1));
  const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ name: "hb_opaque" }));
  mesh.name = name;
  mesh.position.set(...translation);
  mesh.scale.set(scale, scale, scale);
  return mesh;
}

describe("HBVG v1 binary parser", () => {
  it("decodes header, all 20-byte fields, quantization ranges, and per-prototype buckets", () => {
    const buf = encodeHbvg([
      { x: 12.5, y: 4.25, z: -38.0, yawU16: 0, scaleXZ: 0, scaleY: 255, protoId: 0, seed: 0, luma: 0, swayGain: 0 },
      { x: -44.0, y: 8.5, z: 19.75, yawU16: 32768, scaleXZ: 255, scaleY: 0, protoId: 10, seed: 255, luma: 255, swayGain: 255 },
      { x: 3.0, y: 1.0, z: 5.0, yawU16: 16384, scaleXZ: 128, scaleY: 128, protoId: 17, seed: 128, luma: 128, swayGain: 128 },
    ]);
    const parsed = parseVegetationInstances(buf);
    expect(parsed.version).toBe(1);
    expect(parsed.protoCount).toBe(18);
    expect(parsed.flags).toBe(0);
    expect(parsed.count).toBe(3);
    expect(parsed.buckets).toHaveLength(18);

    const a = parsed.buckets[0]![0]!;
    expect(a.x).toBeCloseTo(12.5, 5);
    expect(a.y).toBeCloseTo(4.25, 5);
    expect(a.z).toBeCloseTo(-38.0, 5);
    expect(a.yaw).toBeCloseTo(0, 6);
    expect(a.scaleXZ).toBeCloseTo(0.35, 6);
    expect(a.scaleY).toBeCloseTo(1.80, 6);
    expect(a.seed).toBe(0);
    expect(a.luma).toBeCloseTo(0.86, 6);
    expect(a.swayGain).toBeCloseTo(0.50, 6);
    expect(a.patternOffset).toBeGreaterThanOrEqual(0);
    expect(a.patternOffset).toBeLessThan(1);

    const b = parsed.buckets[10]![0]!;
    expect(b.yaw).toBeCloseTo(Math.PI, 5);
    expect(b.scaleXZ).toBeCloseTo(1.80, 6);
    expect(b.scaleY).toBeCloseTo(0.35, 6);
    expect(b.seed).toBe(1);
    expect(b.luma).toBeCloseTo(1.14, 6);
    expect(b.swayGain).toBeCloseTo(1.50, 6);

    const c = parsed.buckets[17]![0]!;
    expect(c.yaw).toBeCloseTo(Math.PI / 2, 5);
    expect(c.scaleXZ).toBeCloseTo(decodeScaleByte(128), 6);
    expect(c.luma).toBeCloseTo(decodeLumaByte(128), 6);
    expect(c.swayGain).toBeCloseTo(decodeSwayGainByte(128), 6);
    expect(decodeYawU16(65535)).toBeLessThan(Math.PI * 2);
  });

  it("rejects bad magic, unsupported version, invalid protoCount and truncated buffers", () => {
    expect(() => parseVegetationInstances(new ArrayBuffer(8))).toThrow(/too short/i);
    expect(() => parseVegetationInstances(encodeHbvg([], { magic: "NOPE" }))).toThrow(/magic/i);
    expect(() => parseVegetationInstances(encodeHbvg([], { version: 2 }))).toThrow(/version/i);
    expect(() => parseVegetationInstances(encodeHbvg([], { protoCount: 0 }))).toThrow(/prototype count/i);
    expect(() => parseVegetationInstances(encodeHbvg([], { protoCount: 19 }))).toThrow(/prototype count/i);

    const full = encodeHbvg([{ x: 0, y: 0, z: 0, yawU16: 0, scaleXZ: 100, scaleY: 100, protoId: 0, seed: 1, luma: 1, swayGain: 1 }]);
    expect(() => parseVegetationInstances(full.slice(0, full.byteLength - 1))).toThrow(/truncated/i);
  });

  it("skips records with out-of-range protoId or non-finite coordinates", () => {
    const buf = encodeHbvg([
      { x: 1, y: 2, z: 3, yawU16: 0, scaleXZ: 100, scaleY: 100, protoId: 0, seed: 10, luma: 128, swayGain: 128 },
      { x: 1, y: 2, z: 3, yawU16: 0, scaleXZ: 100, scaleY: 100, protoId: 99, seed: 10, luma: 128, swayGain: 128 },
      { x: Number.NaN, y: 2, z: 3, yawU16: 0, scaleXZ: 100, scaleY: 100, protoId: 0, seed: 10, luma: 128, swayGain: 128 },
    ]);
    const parsed = parseVegetationInstances(buf);
    expect(parsed.count).toBe(1);
    expect(parsed.buckets[0]).toHaveLength(1);
  });
});

async function loadVegetation() {
  await MeshoptDecoder.ready;
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const raw = readFileSync(resolve(process.cwd(), "public/harbour/flora/vegetation.glb"));
  return loader.parseAsync(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), "");
}

describe("prototype dequantization to true metres", () => {
  it("bakes node translation & scale into Float32 metres without mutating source GLTF geometry", () => {
    const src = makeQuantizedPrototype("almond_spread", [0.056, 2.936, -0.204], 3.6095);
    const srcPosRef = src.geometry.attributes.position;

    const baked = dequantizePrototypeGeometry(src);
    expect(baked).not.toBe(src.geometry);
    expect(src.geometry.attributes.position).toBe(srcPosRef);
    expect(src.geometry.attributes.position.array).toBeInstanceOf(Int16Array);

    const pos = baked.attributes.position as THREE.BufferAttribute;
    expect(pos.array).toBeInstanceOf(Float32Array);
    expect(pos.normalized).toBe(false);
    // Vertex 2 had normalized +1 on Y -> y = 2.936 + 3.6095 = 6.5455 m; vertex 0 had -1 -> y = 2.936 - 3.6095 = -0.6735 m
    expect(pos.getY(0)).toBeCloseTo(2.936 - 3.6095, 3);
    expect(pos.getY(2)).toBeCloseTo(2.936 + 3.6095, 3);
    expect(baked.boundingBox!.max.y - baked.boundingBox!.min.y).toBeCloseTo(3.6095 * 2, 3);

    const nor = baked.attributes.normal as THREE.BufferAttribute;
    expect(nor.array).toBeInstanceOf(Float32Array);
    expect(nor.normalized).toBe(false);
    expect(Math.hypot(nor.getX(0), nor.getY(0), nor.getZ(0))).toBeCloseTo(1, 5);

    // COLOR_0 remains compact normalized Uint8 and _sway remains Float32
    expect(baked.attributes.color.array).toBeInstanceOf(Uint8Array);
    expect(baked.attributes.color.normalized).toBe(true);
    expect(baked.attributes._sway.array).toBeInstanceOf(Float32Array);
    baked.dispose();
    src.geometry.dispose();
  });

  it("loads the shipped public/harbour/flora/vegetation.glb, matches all 18 LOD0 + 18 *_lod LOD1 prototypes, and dequantizes to metre scale", async () => {
    const gltf = await loadVegetation();
    const prototypes = indexPrototypeMeshes(gltf.scene);

    let totalLod0Tris = 0;
    let totalLod1Tris = 0;
    for (const name of VEG_PROTOTYPE_NAMES) {
      const mesh = prototypes.get(name);
      const lodMesh = prototypes.get(`${name}_lod`);
      expect(mesh, `missing prototype ${name}`).toBeDefined();
      expect(lodMesh, `missing LOD1 prototype ${name}_lod`).toBeDefined();
      const baked = dequantizePrototypeGeometry(mesh!);
      const bakedLod = dequantizePrototypeGeometry(lodMesh!);
      const pos = baked.attributes.position as THREE.BufferAttribute;
      expect(pos.array).toBeInstanceOf(Float32Array);
      expect(pos.normalized).toBe(false);
      const height = baked.boundingBox!.max.y - baked.boundingBox!.min.y;
      // Vine rows are ~1.6 m tall; sanctuary cypress / tall plane reach ~12.7 m
      expect(height).toBeGreaterThan(1.4);
      expect(height).toBeLessThan(14.0);
      expect(baked.attributes._sway).toBeDefined();
      expect(baked.attributes.color).toBeDefined();
      expect(bakedLod.attributes._sway).toBeDefined();
      expect(bakedLod.attributes.color).toBeDefined();

      const t0 = baked.index!.count / 3;
      const t1 = bakedLod.index!.count / 3;
      totalLod0Tris += t0;
      totalLod1Tris += t1;
      expect(t1 / t0, `${name}_lod triangle reduction ratio`).toBeGreaterThanOrEqual(0.30);
      expect(t1 / t0, `${name}_lod triangle reduction ratio`).toBeLessThanOrEqual(0.60);

      baked.dispose();
      bakedLod.dispose();
    }
    expect(totalLod1Tris).toBeGreaterThanOrEqual(6000);
    expect(totalLod1Tris).toBeLessThanOrEqual(7800);
    expect(totalLod1Tris / totalLod0Tris).toBeLessThan(0.50);
    gltf.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
  });
});

describe("VegetationSystem runtime, StaticDepthRegistry opt-in & graceful fallback", () => {
  it("replants eight surveyed trees in one seasonal batch and clears the pond and crown footprints", async () => {
    const raw = readFileSync(resolve(process.cwd(), "public/harbour/flora/vegetation-instances.bin"));
    const bin = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    // the legacy (v2) replant: v3 instances the archipelago's own flora table (archipelago-flora.bin) on the woodblock press
    const plots = { ...(layout as unknown as HarbourLayout), version: 2 } as HarbourLayout;
    const available = parseVegetationInstances(bin).buckets.flat().filter(p => !inGarden(p.x, p.z) && !inCrown(p.x, p.z, plots));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(bin)));
    const assets = new AssetStore();
    vi.spyOn(assets, "gltf").mockResolvedValue(await loadVegetation());
    const scene = new THREE.Scene(), uniforms = createWorldUniforms(), mats = new HarbourMaterials(uniforms);
    const services = new Map<string, unknown>([["materials", mats], ["layout", plots]]) as unknown as Services;
    const ctx = { scene, assets, uniforms, services } as unknown as EngineContext;
    const sys = new VegetationSystem();
    await sys.init(ctx);
    let count = 0;
    scene.traverse(o => {
      if (!(o instanceof THREE.InstancedMesh)) return;
      count += o.count;
      const m = new THREE.Matrix4();
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m);
        const { x, z } = new THREE.Vector3().setFromMatrixPosition(m);
        expect(inGarden(x, z) || inCrown(x, z, plots)).toBe(false);
      }
    });
    expect(count).toBe(available.length - 8);
    const batch = scene.getObjectByName("veg_flowering") as THREE.Mesh;
    const color = batch.geometry.attributes.color;
    expect(new Set(Array.from({ length: color.count }, (_, i) => color.getW(i) * 16))).toEqual(new Set([0, PATTERN_CHERRY, PATTERN_MAPLE]));
    expect(batch.customDepthMaterial).toBe(mats.kitDepth());
    expect(mats.staticDepth.scene.getObjectByName("veg_flowering-predepth")).toBeDefined();
    sys.dispose(ctx);
    expect(mats.staticDepth.scene.children).toHaveLength(0);
    mats.dispose();
    assets.dispose();
  });

  it("mounts nothing on the v3 archipelago without its woodblock press: no meshes, no fetches, no glTF", async () => {
    const fetchSpy = vi.fn(async () => new Response(new ArrayBuffer(0)));
    vi.stubGlobal("fetch", fetchSpy);
    const assets = new AssetStore();
    const gltf = vi.spyOn(assets, "gltf");
    const scene = new THREE.Scene(), uniforms = createWorldUniforms(), mats = new HarbourMaterials(uniforms);
    const v3 = layout as unknown as HarbourLayout;
    expect(v3.version).toBe(3);
    const services = new Map<string, unknown>([["materials", mats], ["layout", v3]]) as unknown as Services;
    const ctx = { scene, assets, uniforms, services } as unknown as EngineContext;
    const sys = new VegetationSystem();
    await sys.init(ctx);
    let meshes = 0;
    scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes++; });
    expect(meshes).toBe(0);
    expect(scene.children).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gltf).not.toHaveBeenCalled();
    expect(mats.staticDepth.scene.children).toHaveLength(0);
    sys.dispose(ctx);
    mats.dispose();
    assets.dispose();
  });

  it("keeps all shipped seeds and species distinct across LODs, including the 34 formerly flowering vine rows", async () => {
    const gltf = await loadVegetation();
    const raw = readFileSync(resolve(process.cwd(), "public/harbour/flora/vegetation-instances.bin"));
    const parsed = parseVegetationInstances(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    const mats = new HarbourMaterials(createWorldUniforms());
    // Keep HBVG bucket order so we can compare every packed seed with its source.
    const built = buildVegetationPools(gltf.scene, parsed, mats.vegSolid(), mats.vegDepth(), { minSplitCount: Infinity });
    expect(built.pools.map(p => p.protoName.split("_")[0])).toEqual([
      "pine", "pine", "pine", "pine", "cypress", "cypress", "cypress", "olive", "olive", "olive",
      "plane", "plane", "almond", "almond", "fig", "pomegranate", "vine", "vine",
    ]);
    let almonds = 0, vines = 0, oldPinkVines = 0;
    for (const pool of built.pools) {
      const meta = pool.lod0Geometry.attributes.aVegMeta;
      expect(pool.lod1Geometry!.attributes.aVegMeta).toBe(meta);
      for (const geometry of [pool.lod0Geometry, pool.lod1Geometry!]) {
        const color = geometry.attributes.color;
        const pids = new Set<number>();
        for (let i = 0; i < color.count; i++) pids.add(Math.round(color.getW(i) * 16));
        expect(pids, pool.protoName).toEqual(new Set([0, pool.protoId < 10 ? 14 : 8]));
      }
      const records = parsed.buckets[pool.protoId];
      expect(meta.count).toBe(records.length);
      for (let i = 0; i < meta.count; i++) {
        const packed = meta.getX(i), proto = Math.floor(packed);
        const tree = Math.floor((packed - proto) * 256) / 255;
        expect(proto).toBe(pool.protoId);
        expect(tree).toBe(records[i].seed);
        if (proto === 12 || proto === 13) almonds++;
        if (proto >= 16) {
          vines++;
          if (tree >= 0.45) oldPinkVines++;
        }
      }
      pool.lod0Geometry.dispose();
      pool.lod1Geometry!.dispose();
      pool.mesh.dispose();
    }
    expect({ almonds, vines, oldPinkVines }).toEqual({ almonds: 70, vines: 54, oldPinkVines: 34 });
    for (const g of built.baseGeometries) g.dispose();
    gltf.scene.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    mats.dispose();
  });

  it("handles missing / 404 vegetation-instances.bin gracefully without crashing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    const assets = new AssetStore();
    vi.spyOn(assets, "gltf").mockRejectedValue(new Error("404"));
    const uniforms = createWorldUniforms();
    const mats = new HarbourMaterials(uniforms);
    const scene = new THREE.Scene();
    const services = new Map([["materials", mats]]) as unknown as Services;
    const ctx = { scene, assets, uniforms, services } as unknown as EngineContext;

    const sys = new VegetationSystem();
    await expect(sys.init(ctx)).resolves.toBeUndefined();
    expect(scene.children).toHaveLength(0);
    expect(mats.staticDepth.scene.children).toHaveLength(0);
    sys.dispose(ctx);
    mats.dispose();
    assets.dispose();
  });

  it("mounts InstancedMeshes with aVegMeta (no instanceColor), binds vegDepth & opts into StaticDepthRegistry", async () => {
    const bin = encodeHbvg([
      { x: 10, y: 2, z: -15, yawU16: 16384, scaleXZ: 100, scaleY: 160, protoId: 0, seed: 51, luma: 128, swayGain: 204 },
      { x: 24, y: 3, z: -20, yawU16: 49152, scaleXZ: 180, scaleY: 90, protoId: 0, seed: 0, luma: 255, swayGain: 0 },
      { x: -12, y: 5, z: 8, yawU16: 0, scaleXZ: 128, scaleY: 128, protoId: 10, seed: 255, luma: 0, swayGain: 128 },
    ]);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === VEGETATION_INSTANCES_URL) return new Response(bin, { status: 200, headers: { "content-type": "application/octet-stream" } });
      return new Response(null, { status: 404 });
    }));

    const gltfScene = new THREE.Group();
    gltfScene.add(
      makeQuantizedPrototype("pine_broad", [0.28, 4.9, -0.25], 5.736),
      makeQuantizedPrototype("plane_tall", [0.02, 5.93, 0.01], 6.77),
    );
    const assets = new AssetStore();
    vi.spyOn(assets, "gltf").mockImplementation(async (url) => {
      expect(url).toBe(VEGETATION_URL);
      return { scene: gltfScene, scenes: [gltfScene] } as unknown as GLTF;
    });

    const uniforms = createWorldUniforms();
    const mats = new HarbourMaterials(uniforms);
    const scene = new THREE.Scene();
    const services = new Map([["materials", mats]]) as unknown as Services;
    const ctx = { scene, assets, uniforms, services } as unknown as EngineContext;

    const sys = new VegetationSystem();
    await sys.init(ctx);

    const group = scene.getObjectByName("harbour-vegetation") as THREE.Group;
    expect(group).toBeDefined();
    expect(group.children).toHaveLength(2);

    const pine = group.getObjectByName("veg_pine_broad") as THREE.InstancedMesh;
    const plane = group.getObjectByName("veg_plane_tall") as THREE.InstancedMesh;
    expect(pine.isInstancedMesh).toBe(true);
    expect(pine.count).toBe(2);
    expect(plane.count).toBe(1);
    expect(pine.instanceColor).toBeNull();
    expect(plane.instanceColor).toBeNull();
    expect(pine.material).toBe(mats.vegSolid());
    expect(pine.customDepthMaterial).toBe(mats.vegDepth());
    expect(pine.castShadow).toBe(true);
    expect(pine.receiveShadow).toBe(true);

    const meta = pine.geometry.attributes.aVegMeta as THREE.InstancedBufferAttribute;
    expect(meta).toBeInstanceOf(THREE.InstancedBufferAttribute);
    expect(meta.itemSize).toBe(4);
    expect(meta.count).toBe(2);
    expect(meta.getX(0)).toBe(51.5 / 256);
    expect(meta.getX(1)).toBe(0.5 / 256);
    expect(plane.geometry.attributes.aVegMeta.getX(0)).toBe(10 + 255.5 / 256);
    expect(meta.getY(0)).toBeCloseTo(decodeLumaByte(128), 5);
    expect(meta.getZ(0)).toBeCloseTo(decodeSwayGainByte(204), 5);
    expect(meta.getW(0)).toBeGreaterThanOrEqual(0);
    expect(meta.getW(0)).toBeLessThan(1);

    // Verify matrix translation & non-uniform scaleXZ / scaleY
    const m0 = new THREE.Matrix4(), p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), s0 = new THREE.Vector3();
    pine.getMatrixAt(0, m0);
    m0.decompose(p0, q0, s0);
    expect(p0.x).toBeCloseTo(10, 4);
    expect(p0.y).toBeCloseTo(2, 4);
    expect(p0.z).toBeCloseTo(-15, 4);
    expect(s0.x).toBeCloseTo(decodeScaleByte(100), 4);
    expect(s0.y).toBeCloseTo(decodeScaleByte(160), 4);
    expect(s0.z).toBeCloseTo(decodeScaleByte(100), 4);

    // Opted into StaticDepthRegistry with hb_veg_predepth proxy
    mats.staticDepth.sync(scene);
    expect(mats.staticDepth.scene.children).toHaveLength(2);
    const proxy = mats.staticDepth.scene.children[0] as THREE.InstancedMesh;
    expect(proxy.isInstancedMesh).toBe(true);
    expect((proxy.material as THREE.MeshDepthMaterial).name).toBe("hb_veg_predepth");
    expect((proxy.material as THREE.MeshDepthMaterial).colorWrite).toBe(false);
    expect(proxy.count).toBe(2);

    // Clean disposal removes scene root and predepth proxies
    sys.dispose(ctx);
    expect(scene.getObjectByName("harbour-vegetation")).toBeUndefined();
    expect(mats.staticDepth.scene.children).toHaveLength(0);
    mats.dispose();
    assets.dispose();
  });

  it("buildVegetationMeshes creates nothing when buckets are empty", () => {
    const empty = parseVegetationInstances(encodeHbvg([]));
    const uniforms = createWorldUniforms(), mats = new HarbourMaterials(uniforms);
    const meshes = buildVegetationMeshes(new THREE.Group(), empty, mats.vegSolid(), mats.vegDepth());
    expect(meshes).toEqual([]);
    mats.dispose();
  });

  it("partitions wide buckets into spatial quadrants with tight frustum-culled bounds and swaps LOD1 on Low tier & distance", async () => {
    // 25 pine instances split cleanly into 2 distant quadrants: 20 near (10..22, 10..18) and 5 far (220..232, -210..-200)
    const records: RawRecord[] = [];
    for (let i = 0; i < 20; i++) {
      records.push({ x: 10 + (i % 5) * 3, y: 2, z: 10 + Math.floor(i / 5) * 2, yawU16: i * 1000, scaleXZ: 128, scaleY: 128, protoId: 0, seed: (i * 11) & 255, luma: 128, swayGain: 128 });
    }
    for (let i = 0; i < 5; i++) {
      records.push({ x: 220 + i * 3, y: 5, z: -210 + i * 2, yawU16: 32768 + i * 1000, scaleXZ: 128, scaleY: 128, protoId: 0, seed: 120 + i * 10, luma: 128, swayGain: 128 });
    }
    const bin = encodeHbvg(records);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === VEGETATION_INSTANCES_URL) return new Response(bin, { status: 200, headers: { "content-type": "application/octet-stream" } });
      return new Response(null, { status: 404 });
    }));

    const gltfScene = new THREE.Group();
    const lod0 = makeQuantizedPrototype("pine_broad", [0, 4.5, 0], 4.5);
    const lod1 = makeQuantizedPrototype("pine_broad_lod", [0, 4.5, 0], 4.5);
    gltfScene.add(lod0, lod1);

    const parsed = parseVegetationInstances(bin);
    const uniforms = createWorldUniforms();
    const mats = new HarbourMaterials(uniforms);
    const built = buildVegetationPools(gltfScene, parsed, mats.vegSolid(), mats.vegDepth());
    expect(VEG_CELL_SIZE).toBe(220);
    expect(built.pools).toHaveLength(2);
    for (const pool of built.pools) {
      expect(pool.mesh.frustumCulled).toBe(true);
      expect(pool.mesh.boundingSphere!.radius).toBeLessThan(35);
      expect(pool.lod1Geometry).not.toBeNull();
      // LOD0 and LOD1 share the exact same aVegMeta attribute
      expect(pool.lod1Geometry!.attributes.aVegMeta).toBe(pool.lod0Geometry.attributes.aVegMeta);
      pool.lod0Geometry.dispose();
      pool.lod1Geometry!.dispose();
      pool.mesh.dispose();
    }
    for (const g of built.baseGeometries) g.dispose();

    // Runtime VegetationSystem: near quadrant uses LOD0, far quadrant uses LOD1 on High; all switch to LOD1 on Low
    const listeners = new Set<(s: QualitySettings, dpr: number) => void>();
    let tier: QualityTier = "high";
    const quality: QualityService = {
      get tier() { return tier; },
      get settings() { return { tier } as QualitySettings; },
      dpr: 1,
      auto: false,
      gpuMs: null,
      set(t) {
        if (t !== "auto") tier = t;
        for (const fn of listeners) fn({ tier } as QualitySettings, 1);
      },
      onChange(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
    const assets = new AssetStore();
    vi.spyOn(assets, "gltf").mockResolvedValue({ scene: gltfScene, scenes: [gltfScene] } as unknown as GLTF);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 1, 1000);
    camera.position.set(15, 12, 35); // near quadrant (0,1) ~25 m away; far quadrant (1,0) ~315 m away
    const services = new Map<string, unknown>([["materials", mats], ["quality", quality]]) as unknown as Services;
    const ctx = { scene, camera, assets, uniforms, services } as unknown as EngineContext;

    const sys = new VegetationSystem();
    await sys.init(ctx);
    const group = scene.getObjectByName("harbour-vegetation") as THREE.Group;
    expect(group.children).toHaveLength(2);
    const nearMesh = group.getObjectByName("veg_pine_broad_0_1") as THREE.InstancedMesh;
    const farMesh = group.getObjectByName("veg_pine_broad_1_0") as THREE.InstancedMesh;
    expect(nearMesh.count).toBe(20);
    expect(farMesh.count).toBe(5);
    const full = nearMesh.geometry.index, distant = farMesh.geometry.index;
    expect(full!.count).toBeGreaterThan(distant!.count);

    // StaticDepthRegistry proxies match each quadrant's active LOD geometry and tight bounds
    mats.staticDepth.sync(scene);
    expect(mats.staticDepth.scene.children).toHaveLength(2);
    const nearProxy = mats.staticDepth.scene.getObjectByName("veg_pine_broad_0_1-predepth") as THREE.InstancedMesh;
    const farProxy = mats.staticDepth.scene.getObjectByName("veg_pine_broad_1_0-predepth") as THREE.InstancedMesh;
    expect(nearProxy.geometry).toBe(nearMesh.geometry);
    expect(farProxy.geometry).toBe(farMesh.geometry);
    expect(nearProxy.boundingSphere).toBe(nearMesh.boundingSphere);

    // Switching to Low tier moves ALL quadrants (including near) onto LOD1
    quality.set("low");
    expect(nearMesh.geometry.index).toBe(distant);
    expect(farMesh.geometry.index).toBe(distant);
    mats.staticDepth.sync(scene);
    expect(nearProxy.geometry).toBe(nearMesh.geometry);

    // Returning to High restores LOD0 for near quadrant while keeping far quadrant on LOD1
    quality.set("high");
    expect(nearMesh.geometry.index).toBe(full);
    expect(farMesh.geometry.index).toBe(distant);

    // Moving camera toward far quadrant during update() promotes it to LOD0 and demotes old near quadrant to LOD1
    camera.position.set(225, 14, -190);
    sys.update({} as FrameState, ctx);
    expect(farMesh.geometry.index).toBe(full);
    expect(nearMesh.geometry.index).toBe(distant);

    sys.dispose(ctx);
    expect(listeners.size).toBe(0);
    lod0.geometry.dispose();
    lod1.geometry.dispose();
    mats.dispose();
    assets.dispose();
  });
});

describe("HB_VEG_INSTANCED shader contracts", () => {
  it.each([false, true])("reserves tree blossom for almonds and gives vines a separate calendar (lite=%s)", lite => {
    const mats = new HarbourMaterials(createWorldUniforms());
    mats.setLite(lite);
    const { defines, fragmentShader } = assembleShader(mats.vegSolid());
    expect("HB_LITE" in (defines ?? {})).toBe(lite);
    const instanced = fragmentShader.split("float proto = floor(vVegMeta.x);")[1].split("#else")[0];
    expect(instanced).toContain("if (proto >= 16.0) return mix(hbVine(col, tree, patShade, dW), twig, fall);");
    expect(instanced).toContain("float bloomTree = hbIs(proto, 12.0) + hbIs(proto, 13.0);");
    expect(instanced).not.toContain("step(0.45, tree)");
    const vine = fragmentShader.split("vec3 hbVine(")[1].split("vec3 hbFoliage(")[0];
    expect(vine).toContain("smoothstep(0.20, 0.32, p)");
    expect(vine).toContain("smoothstep(0.72, 0.83, p)");
    expect(vine).toMatch(/#ifndef HB_LITE\s+float ripe = smoothstep\(0.55, 0.63, p\) \* \(1.0 - smoothstep\(0.68, 0.75, p\)\)/);
    expect(vine).not.toMatch(/bloom|uTime/);
    mats.dispose();
  });

  it("compiles evergreen PID-14 classification, 0.97 winter bare discard, aVegMeta, and instanced sway across colour/depth/predepth", () => {
    const u = createWorldUniforms();
    u.uFoliage.value.set(0, 0, 0, 1); // winter (HB_BARE active)
    const mats = new HarbourMaterials(u);

    const solid = mats.vegSolid();
    const depth = mats.vegDepth(false);
    const predepth = mats.vegDepth(true);

    expect(solid.name).toBe("hb_veg_solid");
    expect(solid.customProgramCacheKey()).toContain("veg-instanced");
    expect(depth.customProgramCacheKey()).toContain("veg-instanced");
    expect(predepth.customProgramCacheKey()).toContain("veg-instanced");

    const solidShader = assembleShader(solid);
    expect("HB_VEG_INSTANCED" in (solidShader.defines ?? {})).toBe(true);
    expect("HB_BARE" in (solidShader.defines ?? {})).toBe(true);
    expect(solidShader.vertexShader).toContain("attribute vec4 aVegMeta;");
    expect(solidShader.vertexShader).toContain("vVegMeta = aVegMeta;");
    expect(solidShader.vertexShader).toContain("mat4 hbM = modelMatrix * instanceMatrix;");
    expect(solidShader.vertexShader).toContain("float hbSwGain = aVegMeta.z;");
    expect(solidShader.fragmentShader).toContain("varying vec4 vVegMeta;");
    expect(solidShader.fragmentShader).toContain("return hbIs(pid, 14.0);");
    expect(solidShader.fragmentShader).toContain("float proto = floor(vVegMeta.x);");
    expect(solidShader.fragmentShader).toContain("float tree = floor(fract(vVegMeta.x) * 256.0) / 255.0;");
    expect(solidShader.fragmentShader).toContain("diffuseColor.rgb *= vVegMeta.y;");
    expect(solidShader.fragmentShader).toContain("vec3 Pl = P + vVegMeta.w * 17.0;");
    expect(solidShader.fragmentShader).toContain("if (hbBareNoise < hbBare * 0.97) discard;");

    // Shadow depth twin: HB_VEG_INSTANCED + 0.97 winter discard, NO sway (still shadows)
    const depthShader = assembleShader(depth);
    expect("HB_VEG_INSTANCED" in (depthShader.defines ?? {})).toBe(true);
    expect("HB_BARE" in (depthShader.defines ?? {})).toBe(true);
    expect(depthShader.vertexShader).not.toContain("hbSway(");
    expect(depthShader.fragmentShader).toContain("hbEvergreen(pid, vHbCol.rgb)");
    expect(depthShader.fragmentShader).toContain("if (hbNoise(vHbWorld * 1.7) < bare * 0.97) discard;");

    // Predepth twin: HB_VEG_INSTANCED + instanced sway with aVegMeta.z + 0.97 winter discard
    const predepthShader = assembleShader(predepth);
    expect("HB_VEG_INSTANCED" in (predepthShader.defines ?? {})).toBe(true);
    expect("HB_BARE" in (predepthShader.defines ?? {})).toBe(true);
    expect(predepthShader.vertexShader).toContain("attribute vec4 aVegMeta;");
    expect(predepthShader.vertexShader).toContain("mat4 hbM = modelMatrix * instanceMatrix;");
    expect(predepthShader.vertexShader).toContain("float hbSwGain = aVegMeta.z;");
    expect(predepthShader.fragmentShader).toContain("if (hbNoise(vHbWorld * 1.7) < bare * 0.97) discard;");

    // Summer: HB_BARE must be compiled out (zero discard in depth/predepth!)
    u.uFoliage.value.set(0, 1, 0, 0);
    const summerPre = assembleShader(predepth);
    expect("HB_BARE" in (summerPre.defines ?? {})).toBe(false);
    expect("HB_VEG_INSTANCED" in (summerPre.defines ?? {})).toBe(true);

    mats.dispose();
  });
});

function floraBytes(): ArrayBuffer {
  const raw = readFileSync(resolve(process.cwd(), "public/harbour/archipelago-flora.bin"));
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
}

const srgbHex = (c: THREE.Color) => `#${c.clone().getHexString()}`;

describe("v3 woodblock archipelago flora (archipelago-flora.bin × vegetation.glb)", () => {
  it("ships a valid HBVG v1 table of lattice trees for the 18 shared prototypes", () => {
    const parsed = parseVegetationInstances(floraBytes());
    expect(parsed.version).toBe(HBVG_VERSION);
    expect(parsed.protoCount).toBe(VEG_PROTOTYPE_NAMES.length);
    expect(parsed.count).toBeGreaterThanOrEqual(600);
    expect(floraBytes().byteLength).toBe(HBVG_HEADER_BYTES + parsed.count * HBVG_RECORD_BYTES);
    expect(ARCHIPELAGO_FLORA_URL).toBe("/harbour/archipelago-flora.bin");
    for (const name of ["pine_broad", "cypress_tall", "olive_ancient", "almond_spread"]) {
      expect(parsed.buckets[VEG_PROTOTYPE_NAMES.indexOf(name as never)]!.length, name).toBeGreaterThan(0);
    }
  });

  it("prints with the compiler's botany pigments, and no flora pigment or season is the alarm scarlet", () => {
    for (const k of Object.keys(BOTANY_PIGMENTS) as Array<keyof typeof BOTANY_PIGMENTS>) {
      if (k in WOODBLOCK_FLORA_PIGMENTS) expect(WOODBLOCK_FLORA_PIGMENTS[k as keyof typeof WOODBLOCK_FLORA_PIGMENTS], k).toEqual(BOTANY_PIGMENTS[k]);
    }
    expect(WOODBLOCK_FLORA_CANOPY).toHaveLength(VEG_PROTOTYPE_NAMES.length);
    const lin = (h: string) => new THREE.Color(h);
    const seasonal = [WB_VEG_SEASON.autumn, WB_VEG_SEASON.blossom, WB_VEG_SEASON.winter, WB_VEG_SEASON.frost];
    for (const hex of [...Object.values(WOODBLOCK_FLORA_PIGMENTS).flat(), ...seasonal]) expect(isAlarmScarlet(hex), hex).toBe(false);
    // the shader's autumn turn and spring blossom mixes (at the pigment's own value) never cross into the scarlet band
    const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    for (const hex of [...WOODBLOCK_FLORA_PIGMENTS.almond, ...WOODBLOCK_FLORA_PIGMENTS.autumn, ...WOODBLOCK_FLORA_PIGMENTS.plane]) {
      const c = lin(hex);
      for (const target of seasonal) {
        const t = lin(target), scaled = t.clone().multiplyScalar(luma(c) / luma(t) * 1.15);
        for (let k = 0.05; k <= 1.0001; k += 0.05) {
          const mix = c.clone().lerp(scaled, k);
          mix.r = Math.min(mix.r, 1); mix.g = Math.min(mix.g, 1); mix.b = Math.min(mix.b, 1);
          expect(isAlarmScarlet(srgbHex(mix)), `${hex}→${target}@${k}`).toBe(false);
        }
      }
    }
  });

  it("re-inks every prototype: woodblock pigment + height AO in COLOR_0, leaf class in _wbleaf, bark kept apart", async () => {
    const gltf = await loadVegetation();
    const parsed = parseVegetationInstances(floraBytes());
    const all = { ...parsed, buckets: VEG_PROTOTYPE_NAMES.map((_, id) => [{ ...parsed.buckets.flat()[0]!, protoId: id }]) };
    const built = buildVegetationPools(gltf.scene, all, new THREE.MeshBasicMaterial(), null, { paint: paintWoodblockFlora });
    expect(built.pools).toHaveLength(VEG_PROTOTYPE_NAMES.length);
    const linear = (pal: readonly string[]) => pal.map((h) => new THREE.Color(h));
    for (const pool of built.pools) {
      const g = pool.lod0Geometry;
      const col = g.getAttribute("color"), leaf = g.getAttribute("_wbleaf");
      expect(col.itemSize).toBe(4);
      expect(leaf.count).toBe(col.count);
      expect(g.getAttribute("_sway")).toBeDefined();
      expect(g.getAttribute("aVegMeta")).toBeDefined();
      expect(pool.mesh.instanceColor).toBeNull();
      expect(pool.mesh.customDepthMaterial).toBeUndefined();
      const classes = new Set<number>();
      const canopy = WOODBLOCK_FLORA_CANOPY[pool.protoId]!;
      const pal = { [WB_VEG_LEAF.bark]: linear(WOODBLOCK_FLORA_PIGMENTS.bark), leaf: linear(WOODBLOCK_FLORA_PIGMENTS[canopy]) };
      for (let i = 0; i < col.count; i++) {
        const k = leaf.getX(i);
        classes.add(k);
        const stops = k === WB_VEG_LEAF.bark ? pal[WB_VEG_LEAF.bark]! : pal.leaf;
        // inside the palette's per-channel envelope (the stops are lerped)
        for (const ch of ["r", "g", "b"] as const) {
          const v = [col.getX(i), col.getY(i), col.getZ(i)][["r", "g", "b"].indexOf(ch)]!;
          expect(v).toBeGreaterThanOrEqual(Math.min(...stops.map((c) => c[ch])) - 1e-6);
          expect(v).toBeLessThanOrEqual(Math.max(...stops.map((c) => c[ch])) + 1e-6);
        }
        expect(col.getW(i)).toBeGreaterThanOrEqual(0.5);
        expect(col.getW(i)).toBeLessThanOrEqual(1);
      }
      const expected = pool.protoName.startsWith("pine_") || pool.protoName.startsWith("cypress_") || pool.protoName.startsWith("olive_")
        ? WB_VEG_LEAF.evergreen : pool.protoName.startsWith("almond_") ? WB_VEG_LEAF.blossom : WB_VEG_LEAF.deciduous;
      expect([...classes].sort(), pool.protoName).toEqual([WB_VEG_LEAF.bark, expected].sort());
    }
    for (const g of built.baseGeometries) g.dispose();
  });

  it("compiles the WB_VEG variant on hb_wb_foliage only, with world sway, seasons and per-tree ink ids", () => {
    expect(woodblockDefines("foliage", { veg: true })).toHaveProperty("WB_VEG");
    expect(woodblockDefines("arch", { veg: true })).not.toHaveProperty("WB_VEG");
    const vert = WOODBLOCK_VERT.split("#ifdef WB_VEG")[1]!;
    expect(vert).toContain("in vec4 aVegMeta;");
    expect(vert).toContain("in float _wbleaf;");
    expect(WOODBLOCK_VERT).toContain("world.xyz += hbSway(world.xyz, _sway * 0.01 * aVegMeta.z);");
    expect(WOODBLOCK_VERT).toContain("vWbObject = 8.0 + mod(floor(aVegMeta.x * 256.0) * 7.0, 243.0);");
    expect(WOODBLOCK_FRAG).toContain("uniform vec4 uFoliage;");
    expect(WOODBLOCK_FRAG).toContain("albedo *= vWbVeg.y");
  });

  it("transforms instanced normals by the exact TRS inverse-transpose (no mat3(instanceMatrix) skew)", () => {
    expect(WOODBLOCK_VERT).not.toContain("mat3(instanceMatrix)");
    expect(WOODBLOCK_VERT).toContain("n = normalize(ic0 * (n.x / max(dot(ic0, ic0), 1e-6)) + ic1 * (n.y / max(dot(ic1, ic1), 1e-6)) + ic2 * (n.z / max(dot(ic2, ic2), 1e-6)));");
    // the shader's formula, in JS: under a strongly non-uniform HBVG scale the normal stays perpendicular to the surface
    const m = new THREE.Matrix4().compose(new THREE.Vector3(3, 1, -2), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.9), new THREE.Vector3(1.7, 0.6, 1.7));
    const e = m.elements, c0 = new THREE.Vector3(e[0], e[1], e[2]), c1 = new THREE.Vector3(e[4], e[5], e[6]), c2 = new THREE.Vector3(e[8], e[9], e[10]);
    const nrm = new THREE.Vector3(0.6, 0.7, -0.38).normalize();
    const tangent = new THREE.Vector3(0.7, -0.6, 0).normalize(); // ⟂ nrm in the plane z = 0 … made exact below
    tangent.sub(nrm.clone().multiplyScalar(tangent.dot(nrm))).normalize();
    const n2 = c0.clone().multiplyScalar(nrm.x / c0.lengthSq()).add(c1.clone().multiplyScalar(nrm.y / c1.lengthSq())).add(c2.clone().multiplyScalar(nrm.z / c2.lengthSq())).normalize();
    const t2 = tangent.clone().transformDirection(m);
    expect(Math.abs(n2.dot(t2))).toBeLessThan(1e-6);
    const naive = nrm.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(m)).normalize();
    expect(Math.abs(naive.dot(t2))).toBeGreaterThan(0.05); // the old mat3() path visibly bent it
  });

  it("winter never discards a crown: no veg fragment discard, almond blossom included, so colour matches its depth shadow", () => {
    const veg = WOODBLOCK_FRAG.slice(WOODBLOCK_FRAG.indexOf("float leafK"), WOODBLOCK_FRAG.indexOf("// carved needle-fan"));
    expect(veg.length).toBeGreaterThan(100);
    expect(veg).not.toContain("discard");
    expect(WOODBLOCK_FRAG).not.toContain("wbVegNoise");
    expect(veg).toContain("WB_VEG_WINTER");
    expect(veg).toContain("WB_VEG_FROST");
    // the dormant re-print at each pigment's own value, swept 0..dormant, stays out of the alarm scarlet band
    const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const cases: Array<[readonly string[], string]> = [
      [WOODBLOCK_FLORA_PIGMENTS.almond, WB_VEG_SEASON.frost], [WOODBLOCK_FLORA_PIGMENTS.autumn, WB_VEG_SEASON.winter],
      [WOODBLOCK_FLORA_PIGMENTS.plane, WB_VEG_SEASON.winter],
    ];
    const autumn = new THREE.Color(WB_VEG_SEASON.autumn);
    for (const [pal, target] of cases) for (const hex of pal) {
      const c0 = new THREE.Color(hex), t = new THREE.Color(target);
      for (const pre of [0, 1]) {
        // the autumn turn may already have run (uFoliage.z) before the dormant mix
        const c = pre ? c0.clone().lerp(autumn.clone().multiplyScalar(luma(c0) / luma(autumn) * 1.08), 0.95) : c0;
        const dormant = t.clone().multiplyScalar(luma(c0) / luma(t));
        for (let k = 0; k <= WB_VEG_SEASON.dormant + 1e-9; k += 0.04) {
          const mix = c.clone().lerp(dormant, k);
          mix.r = Math.min(mix.r, 1); mix.g = Math.min(mix.g, 1); mix.b = Math.min(mix.b, 1);
          expect(isAlarmScarlet(srgbHex(mix)), `${hex}→${target}@${k}`).toBe(false);
        }
      }
    }
  });

  it("dome-welds the procedural pines (LOD0 and LOD1): one smooth block per pad, crisp split bark, no flat patchwork", () => {
    expect(VEG_DOME_BLEND).toBe(DOME_BLEND);
    expect(VEG_LEAF_RANK).toBeLessThanOrEqual(0.25);
    for (let id = 0; id < 4; id++) {
      for (const raw of pinePrototypes(id)) {
        const before = raw.getAttribute("position").count;
        const rawCol = raw.getAttribute("color");
        const barkBefore = Array.from({ length: before }, (_, i) => i).filter((i) => Math.floor(rawCol.getW(i) * 16 + 0.5) === 0).length;
        const box = raw.boundingBox!.clone();
        const g = domeWeldFoliage(raw);
        const pos = g.getAttribute("position"), col = g.getAttribute("color"), nor = g.getAttribute("normal"), idx = g.getIndex()!;
        expect(pos.count).toBeLessThan(before);
        expect(g.boundingBox!.min.distanceTo(box.min)).toBeLessThan(1e-5);
        expect(g.boundingBox!.max.distanceTo(box.max)).toBeLessThan(1e-5);
        expect(g.getAttribute("_sway").count).toBe(pos.count);
        const leaf = (i: number) => Math.floor(col.getW(i) * 16 + 0.5) !== 0;
        // no duplicated foliage position (every pad seam is welded)
        const seen = new Set<string>();
        for (let i = 0; i < pos.count; i++) {
          if (!leaf(i)) continue;
          const key = [pos.getX(i), pos.getY(i), pos.getZ(i)].map((v) => Math.round(v * 1e4)).join();
          expect(seen.has(key)).toBe(false);
          seen.add(key);
        }
        // smooth shading: no foliage triangle is flat-shaded (three identical normals); the normal varies across each
        // triangle as a dome would (shared, welded vertices make it continuous from triangle to triangle)
        let flat = 0, tris = 0;
        const dots: number[] = [];
        const a = new THREE.Vector3(), b = new THREE.Vector3();
        for (let t = 0; t < idx.count; t += 3) {
          const v = [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)];
          if (!v.every(leaf)) continue;
          tris++;
          let mn = 1;
          for (let k = 0; k < 3; k++) {
            a.fromBufferAttribute(nor, v[k]!); b.fromBufferAttribute(nor, v[(k + 1) % 3]!);
            expect(Math.abs(a.length() - 1)).toBeLessThan(1e-4);
            mn = Math.min(mn, a.dot(b));
          }
          if (mn > 0.9999) flat++;
          dots.push(mn);
        }
        expect(tris).toBeGreaterThan(50);
        expect(flat, `pine ${id}`).toBe(0);
        dots.sort((x, y) => x - y);
        expect(dots[dots.length >> 1], `pine ${id}`).toBeGreaterThan(0.5);
        // bark is never welded: every bark vertex (and its crisp Kit normal) survives, one for one
        expect(Array.from({ length: pos.count }, (_, i) => i).filter((i) => !leaf(i)).length).toBe(barkBefore);
        g.dispose();
      }
    }
  });

  it("mounts the lattice on the woodblock press: instanced MRT foliage, thin ink, shared sway & season uniforms", async () => {
    const bin = floraBytes();
    const fetchSpy = vi.fn(async (url: string) => {
      expect(String(url)).toContain(ARCHIPELAGO_FLORA_URL);
      return new Response(bin.slice(0));
    });
    vi.stubGlobal("fetch", fetchSpy);
    const assets = new AssetStore();
    const gltfSpy = vi.spyOn(assets, "gltf").mockResolvedValue(await loadVegetation());
    const scene = new THREE.Scene(), uniforms = createWorldUniforms();
    const materials = new WoodblockMaterials(uniforms);
    handoff.current = { root: new THREE.Group(), materials };
    const prepareGroup = vi.fn(async () => {});
    const v3 = layout as unknown as HarbourLayout;
    expect(v3.version).toBe(3);
    const services = new Map<string, unknown>([["layout", v3], ["preparation", { prepareGroup }]]) as unknown as Services;
    const ctx = { scene, assets, uniforms, services, camera: new THREE.PerspectiveCamera() } as unknown as EngineContext;
    const sys = new VegetationSystem();
    try {
      await sys.init(ctx);
      expect(gltfSpy).toHaveBeenCalledWith(VEGETATION_URL);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(prepareGroup).toHaveBeenCalledTimes(1);
      const group = scene.getObjectByName("harbour-vegetation")!;
      expect(group).toBeDefined();
      const parsed = parseVegetationInstances(bin);
      let count = 0;
      const material = materials.surface("foliage", { veg: true, key: "flora", side: THREE.DoubleSide });
      const cells = new Map<string, Set<string>>();
      group.traverse((o) => {
        if (!(o instanceof THREE.InstancedMesh)) return;
        count += o.count;
        // per-island VEG_CELL_SIZE cells: every instance sits in its pool's 220 m cell
        const m = /^veg_(.+)_(-?\d+)_(-?\d+)$/.exec(o.name);
        if (m) {
          const [cx, cz] = [Number(m[2]), Number(m[3])];
          const mat = new THREE.Matrix4(), p = new THREE.Vector3();
          for (let i = 0; i < o.count; i++) {
            o.getMatrixAt(i, mat);
            p.setFromMatrixPosition(mat);
            expect(Math.floor(p.x / VEG_CELL_SIZE)).toBe(cx);
            expect(Math.floor(p.z / VEG_CELL_SIZE)).toBe(cz);
          }
          cells.set(m[1]!, (cells.get(m[1]!) ?? new Set()).add(`${cx},${cz}`));
        }
        expect(o.material).toBe(material);
        expect(o.castShadow).toBe(true);
        expect(o.receiveShadow).toBe(false);
        expect(o.geometry.getAttribute("_wbleaf")).toBeDefined();
      });
      expect(count).toBe(parsed.count);
      const poolMeshes = group.children.filter((o): o is THREE.InstancedMesh => o instanceof THREE.InstancedMesh);
      expect(poolMeshes.length).toBeGreaterThanOrEqual(35);
      expect(poolMeshes.length).toBeLessThanOrEqual(45);
      expect(poolMeshes.length).toBeLessThan(114);
      expect(poolMeshes.some((o) => o.name.endsWith("_pool"))).toBe(true);
      expect(Math.max(...[...cells.values()].map((c) => c.size))).toBeGreaterThan(1);
      expect(material.name).toBe("hb_wb_foliage");
      expect(material.userData.wbMrt).toBe(true);
      expect(material.defines).toHaveProperty("WB_VEG");
      expect(material.defines).toHaveProperty("WB_FOLIAGE");
      expect(material.uniforms.uWbThin!.value).toBe(1);
      expect(WOODBLOCK_KIND_FLAGS.foliage.thin).toBe(1);
      expect(material.uniforms.uFoliage).toBe(uniforms.uFoliage);
      expect(material.uniforms.uSeasonPhase).toBe(uniforms.uSeasonPhase);
      expect(material.uniforms.uSwayWind).toBe(uniforms.uWindVec);
      expect(material.uniforms.uSwayK).toBe(swayUniforms.uSwayK);
      expect(material.uniforms.uWbValue).toBe(materials.shared.uWbValue); // Law 4: the night value ladder
      // the plain foliage program (baked cells) stays a separate, non-instanced variant
      expect(materials.surface("foliage").defines).not.toHaveProperty("WB_VEG");
      materials.setLite(true);
      expect(material.defines).toHaveProperty("HB_LITE");
      sys.dispose(ctx);
      expect(scene.getObjectByName("harbour-vegetation")).toBeUndefined();
    } finally {
      handoff.current = null;
      materials.dispose();
      assets.dispose();
    }
  });

  it("folds tiny 220 m cells into prototype parent pools with exact 753-instance preservation", async () => {
    const gltf = await loadVegetation();
    const parsed = parseVegetationInstances(floraBytes());
    expect(parsed.count).toBe(753);
    const material = new THREE.MeshBasicMaterial();
    const built = buildVegetationPools(gltf.scene, parsed, material, null, { cellSize: VEG_CELL_SIZE });
    const reference = buildVegetationPools(gltf.scene, parsed, material, null, { cellSize: VEG_CELL_SIZE, cellMinPool: 0 });
    try {
      expect(VEG_CELL_MIN_POOL).toBe(8);
      expect(reference.pools).toHaveLength(114);
      expect(built.pools.length).toBeGreaterThanOrEqual(35);
      expect(built.pools.length).toBeLessThanOrEqual(45);
      expect(built.pools.some((p) => p.mesh.name.endsWith("_pool"))).toBe(true);
      const signatures = (pools: typeof built.pools) => {
        const byProto = new Map<number, string[]>();
        let total = 0;
        const m = new THREE.Matrix4();
        for (const pool of pools) {
          total += pool.mesh.count;
          const meta = pool.lod0Geometry.attributes.aVegMeta as THREE.InstancedBufferAttribute;
          const list = byProto.get(pool.protoId) ?? [];
          for (let i = 0; i < pool.mesh.count; i++) {
            pool.mesh.getMatrixAt(i, m);
            list.push(`${m.elements.join(",")}|${meta.getX(i)},${meta.getY(i)},${meta.getZ(i)},${meta.getW(i)}`);
          }
          byProto.set(pool.protoId, list);
        }
        for (const list of byProto.values()) list.sort();
        return { total, byProto };
      };
      const a = signatures(built.pools), b = signatures(reference.pools);
      expect(a.total).toBe(753);
      expect(a.byProto).toEqual(b.byProto);
    } finally {
      for (const builtPools of [built, reference]) {
        for (const pool of builtPools.pools) {
          pool.lod0Geometry.dispose();
          pool.lod1Geometry?.dispose();
          pool.mesh.dispose();
        }
        for (const g of builtPools.baseGeometries) g.dispose();
      }
      material.dispose();
      gltf.scene.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    }
  });

  it("LazyVegetationSystem defers v3 flora until the decorations frontier: no chunk, glTF or bytes before it", async () => {
    const fetchSpy = vi.fn(async () => new Response(new ArrayBuffer(0)));
    vi.stubGlobal("fetch", fetchSpy);
    const assets = new AssetStore();
    const gltfSpy = vi.spyOn(assets, "gltf");
    const services = new Map<string, unknown>([["layout", layout]]) as unknown as Services;
    const ctx = { scene: new THREE.Scene(), assets, uniforms: createWorldUniforms(), services, camera: new THREE.PerspectiveCamera() } as unknown as EngineContext;
    const lazy = new LazyVegetationSystem();
    await lazy.init(ctx);
    const frame = { delta: 0.016, time: 0 } as unknown as FrameState;
    lazy.update(frame, ctx);
    expect(lazy.requested).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gltfSpy).not.toHaveBeenCalled();
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    expect(lazy.requested).toBe(true);
    lazy.dispose(ctx);
    assets.dispose();
  });
});
