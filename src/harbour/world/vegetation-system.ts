import * as THREE from "three";
import type { QualityTier } from "../engine/quality";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import { isAbort } from "../engine/failure";
import { ARCHIPELAGO_FLORA_URL, consumeBinary, VEGETATION_INSTANCES_URL, VEGETATION_URL } from "../engine/prefetch";
import { decodeInto, setBounds } from "../engine/static-merge";
import { getHarbourMaterials } from "./materials";
import { inCrown } from "./garden/crown";
import { inGarden } from "./garden/site";
import { Kit } from "./garden/kit";
import { floweringTree, pinePrototypes } from "./garden/trees";
import { archipelagoHandoff } from "./archipelago-system";
import { WB_VEG_LEAF } from "./shaders/woodblock";

export { ARCHIPELAGO_FLORA_URL, VEGETATION_INSTANCES_URL, VEGETATION_URL };

/** Default minimum instance count before splitting a wide prototype bucket into spatial quadrants. */
export const VEG_SPLIT_MIN_COUNT = 24;

/** Default minimum XZ span (m) before splitting a prototype bucket along an axis. */
export const VEG_SPLIT_MIN_SPAN = 110;

/** Retained alias for spatial quadrant partitioning tests (average quadrant width on the ~450 m island). */
export const VEG_CELL_SIZE = 220;

/** Maximum instances kept for a sparse explicit spatial cell; sparser cells fold into one prototype parent pool. */
export const VEG_CELL_MIN_POOL = 8;

/** Hysteresis surface-distance thresholds (m) for switching spatial quadrants between LOD0 and LOD1 on High / Medium tiers. */
export const VEG_LOD_DIST: Readonly<Record<Exclude<QualityTier, "low">, { readonly enter: number; readonly exit: number }>> = {
  high: { enter: 185, exit: 155 },
  medium: { enter: 135, exit: 110 },
};

/** Fixed 18 prototype names matching `protoId` 0..17 in `HBVG` v1 and GLB node names in `vegetation.glb`. */
export const VEG_PROTOTYPE_NAMES = [
  "pine_broad",
  "pine_tiered",
  "pine_sheared",
  "pine_young",
  "cypress_tall",
  "cypress_column",
  "cypress_sanctuary",
  "olive_ancient",
  "olive_terrace",
  "olive_young",
  "plane_tall",
  "plane_broad",
  "almond_spread",
  "almond_young",
  "fig_broad",
  "pomegranate_multi",
  "vine_row_short",
  "vine_row_long",
] as const;

export type VegPrototypeName = (typeof VEG_PROTOTYPE_NAMES)[number];

export const HBVG_MAGIC = "HBVG";
export const HBVG_VERSION = 1;
export const HBVG_HEADER_BYTES = 16;
export const HBVG_RECORD_BYTES = 20;

export interface VegetationInstance {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly scaleXZ: number;
  readonly scaleY: number;
  readonly protoId: number;
  readonly seed: number;
  readonly luma: number;
  readonly swayGain: number;
  readonly patternOffset: number;
}

export interface ParsedVegetationInstances {
  readonly version: number;
  readonly protoCount: number;
  readonly flags: number;
  readonly count: number;
  readonly buckets: ReadonlyArray<readonly VegetationInstance[]>;
}

const IDENTITY = new THREE.Matrix4();
const UP_Y = new THREE.Vector3(0, 1, 0);

export function decodeYawU16(v: number): number {
  return (v / 65536) * Math.PI * 2;
}

export function decodeScaleByte(v: number): number {
  return 0.35 + (v / 255) * 1.45;
}

export function decodeLumaByte(v: number): number {
  return 0.86 + (v / 255) * 0.28;
}

export function decodeSwayGainByte(v: number): number {
  return 0.50 + (v / 255) * 1.00;
}

/** Deterministic per-instance pattern phase offset in [0, 1), uncorrelated with `seed`. */
export function patternOffsetOf(seedByte: number, yawU16: number, lumaByte: number): number {
  const h = Math.imul((seedByte << 16) ^ yawU16 ^ (lumaByte << 8) ^ 0x9e3779b9, 2654435761) >>> 0;
  return h / 4294967296;
}

/**
 * Decode an `HBVG` v1 binary vegetation instance table (16 B header + N × 20 B little-endian records)
 * into per-prototype buckets (`0..17`).
 */
export function parseVegetationInstances(buffer: ArrayBuffer): ParsedVegetationInstances {
  if (buffer.byteLength < HBVG_HEADER_BYTES) {
    throw new Error(`Invalid HBVG vegetation buffer: too short (${buffer.byteLength} B)`);
  }
  const bytes = new Uint8Array(buffer);
  if (bytes[0] !== 0x48 || bytes[1] !== 0x42 || bytes[2] !== 0x56 || bytes[3] !== 0x47) {
    throw new Error("Invalid HBVG vegetation buffer: bad magic");
  }
  const view = new DataView(buffer);
  const version = view.getUint16(4, true);
  if (version !== HBVG_VERSION) {
    throw new Error(`Unsupported HBVG vegetation version: ${version}`);
  }
  const protoCount = view.getUint16(6, true);
  if (protoCount < 1 || protoCount > VEG_PROTOTYPE_NAMES.length) {
    throw new Error(`Invalid HBVG prototype count: ${protoCount}`);
  }
  const instanceCount = view.getUint32(8, true);
  const flags = view.getUint32(12, true);
  const required = HBVG_HEADER_BYTES + instanceCount * HBVG_RECORD_BYTES;
  if (buffer.byteLength < required) {
    throw new Error(`Truncated HBVG vegetation buffer: need ${required} B, got ${buffer.byteLength} B`);
  }

  const buckets: VegetationInstance[][] = Array.from({ length: VEG_PROTOTYPE_NAMES.length }, () => []);
  let accepted = 0;
  for (let i = 0; i < instanceCount; i++) {
    const off = HBVG_HEADER_BYTES + i * HBVG_RECORD_BYTES;
    const x = view.getFloat32(off, true);
    const y = view.getFloat32(off + 4, true);
    const z = view.getFloat32(off + 8, true);
    const yawU16 = view.getUint16(off + 12, true);
    const scaleXZByte = view.getUint8(off + 14);
    const scaleYByte = view.getUint8(off + 15);
    const protoId = view.getUint8(off + 16);
    const seedByte = view.getUint8(off + 17);
    const lumaByte = view.getUint8(off + 18);
    const swayGainByte = view.getUint8(off + 19);
    if (protoId >= protoCount || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    buckets[protoId]!.push({
      x,
      y,
      z,
      yaw: decodeYawU16(yawU16),
      scaleXZ: decodeScaleByte(scaleXZByte),
      scaleY: decodeScaleByte(scaleYByte),
      protoId,
      seed: seedByte / 255,
      luma: decodeLumaByte(lumaByte),
      swayGain: decodeSwayGainByte(swayGainByte),
      patternOffset: patternOffsetOf(seedByte, yawU16, lumaByte),
    });
    accepted++;
  }
  return { version, protoCount, flags, count: accepted, buckets };
}

/**
 * Bake a prototype mesh's node world matrix (including KHR_mesh_quantization scale/translation)
 * directly into a cloned Float32 BufferGeometry in true metres (`scale = 1, 1, 1`), renormalising
 * normals so procedural patterns (`hbPattern`) and instanced wind sway operate at exact 1:1 metre scale.
 * Never mutates the source GLTF geometry owned by AssetStore.
 */
export function dequantizePrototypeGeometry(mesh: THREE.Mesh): THREE.BufferGeometry {
  mesh.updateWorldMatrix(true, false);
  const worldMat = mesh.matrixWorld;
  const geom = mesh.geometry.clone();
  const pos = geom.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos) return geom;

  const isIdentity = worldMat.equals(IDENTITY);
  const needsPosDecode = !(pos.array instanceof Float32Array && !pos.normalized) || !isIdentity;
  if (needsPosDecode) {
    const out = new Float32Array(pos.count * pos.itemSize);
    decodeInto(pos, out, 0, isIdentity ? null : worldMat, "point");
    geom.setAttribute("position", new THREE.BufferAttribute(out, pos.itemSize));
  }

  const nor = geom.attributes.normal as THREE.BufferAttribute | undefined;
  if (nor && (!(nor.array instanceof Float32Array && !nor.normalized) || !isIdentity)) {
    const out = new Float32Array(nor.count * nor.itemSize);
    decodeInto(nor, out, 0, isIdentity ? null : worldMat, "normal");
    geom.setAttribute("normal", new THREE.BufferAttribute(out, nor.itemSize));
  }

  const uv = geom.attributes.uv as THREE.BufferAttribute | undefined;
  if (uv && !(uv.array instanceof Float32Array && !uv.normalized)) {
    const out = new Float32Array(uv.count * uv.itemSize);
    decodeInto(uv, out, 0, null, null);
    geom.setAttribute("uv", new THREE.BufferAttribute(out, uv.itemSize));
  }

  const tan = geom.attributes.tangent as THREE.BufferAttribute | undefined;
  if (tan && !isIdentity) {
    const out = new Float32Array(tan.count * tan.itemSize);
    decodeInto(tan, out, 0, worldMat, "tangent");
    geom.setAttribute("tangent", new THREE.BufferAttribute(out, tan.itemSize));
  }

  if (!isIdentity && worldMat.determinant() < 0 && geom.index) {
    const idx = geom.index.array;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const tmp = idx[i + 1]!;
      idx[i + 1] = idx[i + 2]!;
      idx[i + 2] = tmp;
    }
    geom.index.needsUpdate = true;
  }

  setBounds(geom);
  return geom;
}

/** Collect prototype meshes from a loaded vegetation GLB scene keyed by exact prototype name. */
export function indexPrototypeMeshes(root: THREE.Object3D): Map<string, THREE.Mesh> {
  root.updateMatrixWorld(true);
  const map = new Map<string, THREE.Mesh>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.name && !map.has(mesh.name)) map.set(mesh.name, mesh);
    else if (mesh.parent?.name && !map.has(mesh.parent.name)) map.set(mesh.parent.name, mesh);
  });
  return map;
}

export interface VegetationCellPool {
  readonly protoId: number;
  readonly protoName: VegPrototypeName;
  readonly cellX: number;
  readonly cellZ: number;
  readonly mesh: THREE.InstancedMesh;
  readonly lod0Geometry: THREE.BufferGeometry;
  readonly lod1Geometry: THREE.BufferGeometry | null;
  readonly center: THREE.Vector3;
  readonly radius: number;
  isLod1: boolean;
}

export interface BuiltVegetationPools {
  readonly pools: VegetationCellPool[];
  readonly baseGeometries: THREE.BufferGeometry[];
}

/** Shallow BufferGeometry wrapper sharing vertex/index buffers with `base` and attaching per-cell `aVegMeta`. */
function createCellGeometry(
  base: THREE.BufferGeometry,
  metaAttr: THREE.InstancedBufferAttribute,
  sharedBox: THREE.Box3,
  sharedSphere: THREE.Sphere,
): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.index = base.index;
  for (const [k, attr] of Object.entries(base.attributes)) g.setAttribute(k, attr);
  g.setAttribute("aVegMeta", metaAttr);
  g.boundingBox = sharedBox.clone();
  g.boundingSphere = sharedSphere.clone();
  return g;
}

/**
 * Partition wide, well-populated prototype buckets into up to 2×2 spatial XZ quadrants (around each
 * bucket's midpoint when `count >= minSplitCount` and XZ span exceeds `minSplitSpan`, or into explicit
 * `cellSize` cells when requested) and build tightly bounded, frustum-culled `THREE.InstancedMesh`
 * pools with paired LOD0 + LOD1 geometries sharing vertex buffers and per-instance `aVegMeta`
 * (never setting `instanceColor`). Keeps draw calls (~45 pools across 845 trees) lean while enabling
 * quadrant frustum culling and distance LOD0 ↔ LOD1 switching.
 */
export function buildVegetationPools(
  gltfRoot: THREE.Object3D,
  parsed: ParsedVegetationInstances,
  material: THREE.Material,
  depthMaterial: THREE.Material | null,
  opts: {
    cellSize?: number; minSplitCount?: number; minSplitSpan?: number;
    /** Explicit cells with at most this many instances fold back into one parent pool per prototype. */
    cellMinPool?: number;
    /** Rewrites each prototype's LOD geometries in place before pooling (the v3 woodblock skin). */
    paint?: (geometry: THREE.BufferGeometry, protoId: number) => void;
    /** Welds the procedural pines' foliage pads into smooth dome-shaded blocks (domeWeldFoliage), LOD0 and LOD1 alike. */
    domeFoliage?: boolean;
  } = {},
): BuiltVegetationPools {
  const explicitCellSize = opts.cellSize;
  const cellMinPool = opts.cellMinPool ?? (explicitCellSize !== undefined ? VEG_CELL_MIN_POOL : 0);
  const minSplitCount = opts.minSplitCount ?? VEG_SPLIT_MIN_COUNT;
  const minSplitSpan = opts.minSplitSpan ?? VEG_SPLIT_MIN_SPAN;
  const prototypes = indexPrototypeMeshes(gltfRoot);
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const mat4 = new THREE.Matrix4();
  const pools: VegetationCellPool[] = [];
  const baseGeometries: THREE.BufferGeometry[] = [];

  for (let protoId = 0; protoId < VEG_PROTOTYPE_NAMES.length; protoId++) {
    const bucket = parsed.buckets[protoId];
    if (!bucket || bucket.length === 0) continue;
    const protoName = VEG_PROTOTYPE_NAMES[protoId]!;
    const protoMesh = prototypes.get(protoName);
    if (!protoMesh) {
      console.warn(`[harbour] vegetation prototype missing in GLB: ${protoName}`);
      continue;
    }

    const lod1Proto = prototypes.get(`${protoName}_lod`);
    let [baseLod0, baseLod1] = protoName.startsWith("pine_")
      ? pinePrototypes(protoId)
      : [dequantizePrototypeGeometry(protoMesh), lod1Proto ? dequantizePrototypeGeometry(lod1Proto) : null] as const;
    if (opts.domeFoliage && protoName.startsWith("pine_")) {
      baseLod0 = domeWeldFoliage(baseLod0);
      if (baseLod1) baseLod1 = domeWeldFoliage(baseLod1);
    }
    if (opts.paint) {
      opts.paint(baseLod0, protoId);
      if (baseLod1) opts.paint(baseLod1, protoId);
    }
    baseGeometries.push(baseLod0);
    if (baseLod1) baseGeometries.push(baseLod1);

    // Conservative local envelope covering both LOD0 and LOD1 for tight, invariant cell bounds
    const localBox = (baseLod0.boundingBox ?? new THREE.Box3()).clone();
    if (baseLod1?.boundingBox) localBox.union(baseLod1.boundingBox);
    const localSphere = new THREE.Sphere();
    localBox.getBoundingSphere(localSphere);

    // Partition wide buckets into at most 2x2 quadrants (or explicit grid cells when opts.cellSize is passed)
    const cellMap = new Map<string, { cellX: number; cellZ: number; items: VegetationInstance[]; parent?: boolean }>();
    if (explicitCellSize !== undefined) {
      for (const rec of bucket) {
        const cellX = Math.floor(rec.x / explicitCellSize);
        const cellZ = Math.floor(rec.z / explicitCellSize);
        const key = `${cellX},${cellZ}`;
        let cell = cellMap.get(key);
        if (!cell) {
          cell = { cellX, cellZ, items: [] };
          cellMap.set(key, cell);
        }
        cell.items.push(rec);
      }
    } else {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const rec of bucket) {
        if (rec.x < minX) minX = rec.x;
        if (rec.x > maxX) maxX = rec.x;
        if (rec.z < minZ) minZ = rec.z;
        if (rec.z > maxZ) maxZ = rec.z;
      }
      const spanX = maxX - minX;
      const spanZ = maxZ - minZ;
      const splitX = bucket.length >= minSplitCount && spanX > minSplitSpan;
      const splitZ = bucket.length >= minSplitCount && spanZ > minSplitSpan;
      const midX = (minX + maxX) * 0.5;
      const midZ = (minZ + maxZ) * 0.5;
      for (const rec of bucket) {
        const cellX = splitX ? (rec.x >= midX ? 1 : 0) : 0;
        const cellZ = splitZ ? (rec.z >= midZ ? 1 : 0) : 0;
        const key = `${cellX},${cellZ}`;
        let cell = cellMap.get(key);
        if (!cell) {
          cell = { cellX, cellZ, items: [] };
          cellMap.set(key, cell);
        }
        cell.items.push(rec);
      }
    }

    // Fold undersized spatial cells back into one prototype parent pool: fewer tiny draw calls with
    // identical instance data and tight bounds (frustum culling still works on both kept cells and parent).
    let parentItems: VegetationInstance[] | null = null;
    let parentCellX = 0, parentCellZ = 0;
    if (explicitCellSize !== undefined && cellMinPool > 1 && cellMap.size > 1) {
      const tinyKeys = new Set<string>();
      for (const [key, cell] of cellMap) if (cell.items.length <= cellMinPool) tinyKeys.add(key);
      if (tinyKeys.size > 0) {
        const tinyItems: VegetationInstance[] = [];
        let sumX = 0, sumZ = 0;
        // Preserve the bucket's record order inside the parent pool for deterministic instance/meta layout.
        for (const rec of bucket) {
          const key = `${Math.floor(rec.x / explicitCellSize)},${Math.floor(rec.z / explicitCellSize)}`;
          if (!tinyKeys.has(key)) continue;
          tinyItems.push(rec);
          sumX += rec.x; sumZ += rec.z;
        }
        for (const key of tinyKeys) cellMap.delete(key);
        if (tinyItems.length > 0) {
          parentItems = tinyItems;
          parentCellX = Math.floor((sumX / tinyItems.length) / explicitCellSize);
          parentCellZ = Math.floor((sumZ / tinyItems.length) / explicitCellSize);
        }
      }
    }
    const cells = [...cellMap.values()];
    if (parentItems) cells.push({ cellX: parentCellX, cellZ: parentCellZ, items: parentItems, parent: true });
    const singleCell = cells.length === 1;
    for (const { cellX, cellZ, items, parent } of cells) {
      const meta = new Float32Array(items.length * 4);
      const metaAttr = new THREE.InstancedBufferAttribute(meta, 4);
      const lod0Geometry = createCellGeometry(baseLod0, metaAttr, localBox, localSphere);
      const lod1Geometry = baseLod1 ? createCellGeometry(baseLod1, metaAttr, localBox, localSphere) : null;

      const inst = new THREE.InstancedMesh(lod0Geometry, material, items.length);
      inst.name = singleCell ? `veg_${protoName}` : parent ? `veg_${protoName}_pool` : `veg_${protoName}_${cellX}_${cellZ}`;

      for (let i = 0; i < items.length; i++) {
        const rec = items[i]!;
        pos.set(rec.x, rec.y, rec.z);
        quat.setFromAxisAngle(UP_Y, rec.yaw);
        scl.set(rec.scaleXZ, rec.scaleY, rec.scaleXZ);
        mat4.compose(pos, quat, scl);
        inst.setMatrixAt(i, mat4);
        const base = i * 4;
        // HBVG prototype in the integer part, seed byte at the centre of a
        // 1/256 bin. Both endpoints survive Float32 and varying interpolation.
        meta[base] = protoId + (rec.seed * 255 + 0.5) / 256;
        meta[base + 1] = rec.luma;
        meta[base + 2] = rec.swayGain;
        meta[base + 3] = rec.patternOffset;
      }

      inst.instanceMatrix.needsUpdate = true;
      inst.castShadow = true;
      inst.receiveShadow = true;
      inst.frustumCulled = true;
      if (depthMaterial) inst.customDepthMaterial = depthMaterial;
      inst.computeBoundingBox();
      inst.computeBoundingSphere();
      inst.matrixAutoUpdate = false;
      inst.updateMatrix();

      const sphere = inst.boundingSphere ?? new THREE.Sphere();
      pools.push({
        protoId,
        protoName,
        cellX,
        cellZ,
        mesh: inst,
        lod0Geometry,
        lod1Geometry,
        center: sphere.center.clone(),
        radius: sphere.radius,
        isLod1: false,
      });
    }
  }

  return { pools, baseGeometries };
}

/** Share of the tree's macro dome in a welded pad normal (botany.ts DOME_BLEND twin). */
export const VEG_DOME_BLEND = 0.45;
/** Share of the welded, area-weighted surface normal kept under the dome blend (keeps the pads' undersides dark). */
const VEG_SURFACE_KEEP = 0.25;

/**
 * Re-meshes a Kit prototype (the procedural pines: flat `Kit.face()` fans, every face its own vertices) for the woodblock
 * press. Foliage vertices (COLOR_0.a pattern id ≠ 0) are welded by position, so each pad is one closed smooth block
 * (colour and sway averaged across the seam), and their normals follow botany.ts `scallopedPad`: the pad's own radial
 * dome blended with the whole crown's macro dome by VEG_DOME_BLEND, with a quarter of the welded surface normal kept.
 * Bark stays split and crisp (its flat Kit normals). Returns a new indexed geometry; the source is disposed.
 */
export function domeWeldFoliage(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = src.getAttribute("position"), col = src.getAttribute("color"), index = src.getIndex();
  if (!pos || !col || col.itemSize !== 4 || !index) return src;
  if (!src.getAttribute("normal")) src.computeVertexNormals();
  const nor = src.getAttribute("normal"), sway = src.getAttribute("_sway");
  const n = pos.count;
  const leafOf = (i: number) => Math.floor(col.getW(i) * 16 + 0.5) !== 0;
  const remap = new Int32Array(n);
  const keyed = new Map<string, number>();
  const P: number[] = [], C: number[] = [], S: number[] = [], N: number[] = [], weight: number[] = [], leafV: boolean[] = [];
  const q = (v: number) => Math.round(v * 1e4);
  for (let i = 0; i < n; i++) {
    const leaf = leafOf(i);
    const key = leaf ? `${q(pos.getX(i))},${q(pos.getY(i))},${q(pos.getZ(i))}` : null;
    const hit = key === null ? undefined : keyed.get(key);
    if (hit !== undefined) {
      remap[i] = hit;
      for (let c = 0; c < 4; c++) C[hit * 4 + c]! += col.getComponent(i, c);
      S[hit]! += sway ? sway.getX(i) : 0;
      weight[hit]! += 1;
      continue;
    }
    const v = P.length / 3;
    remap[i] = v;
    if (key !== null) keyed.set(key, v);
    P.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    for (let c = 0; c < 4; c++) C.push(col.getComponent(i, c));
    S.push(sway ? sway.getX(i) : 0);
    N.push(nor.getX(i), nor.getY(i), nor.getZ(i));
    weight.push(1);
    leafV.push(leaf);
  }
  const m = P.length / 3;
  for (let v = 0; v < m; v++) {
    const w = weight[v]!;
    for (let c = 0; c < 4; c++) C[v * 4 + c]! /= w;
    S[v]! /= w;
  }
  // re-index (dropping triangles the weld collapsed), area-weighted welded normals, pad components (union-find)
  const idx: number[] = [];
  const surf = new Float32Array(m * 3);
  const parent = Int32Array.from({ length: m }, (_, i) => i);
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]!]!; a = parent[a]!; } return a; };
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), fn = new THREE.Vector3();
  for (let t = 0; t + 2 < index.count; t += 3) {
    const i0 = remap[index.getX(t)]!, i1 = remap[index.getX(t + 1)]!, i2 = remap[index.getX(t + 2)]!;
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    idx.push(i0, i1, i2);
    if (!leafV[i0] || !leafV[i1] || !leafV[i2]) continue;
    a.fromArray(P, i0 * 3); b.fromArray(P, i1 * 3); c.fromArray(P, i2 * 3);
    fn.subVectors(c, b).cross(a.sub(b)); // |fn| = 2 × area
    for (const v of [i0, i1, i2]) { surf[v * 3] += fn.x; surf[v * 3 + 1] += fn.y; surf[v * 3 + 2] += fn.z; }
    parent[find(i1)] = find(i0);
    parent[find(i2)] = find(i0);
  }
  // per pad: centroid and plan radius → the scallopedPad radial origin (0.7 × radius below the centroid)
  const sum = new Map<number, [number, number, number, number, number]>();
  let yLo = Infinity, yHi = -Infinity, xLo = Infinity, xHi = -Infinity, zLo = Infinity, zHi = -Infinity;
  for (let v = 0; v < m; v++) {
    if (!leafV[v]) continue;
    const r = find(v), e = sum.get(r) ?? [0, 0, 0, 0, 0];
    e[0] += P[v * 3]!; e[1] += P[v * 3 + 1]!; e[2] += P[v * 3 + 2]!; e[3] += 1;
    sum.set(r, e);
    yLo = Math.min(yLo, P[v * 3 + 1]!); yHi = Math.max(yHi, P[v * 3 + 1]!);
    xLo = Math.min(xLo, P[v * 3]!); xHi = Math.max(xHi, P[v * 3]!);
    zLo = Math.min(zLo, P[v * 3 + 2]!); zHi = Math.max(zHi, P[v * 3 + 2]!);
  }
  for (const e of sum.values()) { e[0] /= e[3]; e[1] /= e[3]; e[2] /= e[3]; e[4] = 0; }
  for (let v = 0; v < m; v++) {
    if (!leafV[v]) continue;
    const e = sum.get(find(v))!;
    e[4] = Math.max(e[4], Math.hypot(P[v * 3]! - e[0], P[v * 3 + 2]! - e[2]));
  }
  // the crown's macro dome: on the foliage's plan centre, a quarter of the way up its height
  const dome = new THREE.Vector3((xLo + xHi) / 2, yLo + 0.25 * (yHi - yLo), (zLo + zHi) / 2);
  const local = new THREE.Vector3(), macro = new THREE.Vector3(), out = new THREE.Vector3(), w = new THREE.Vector3();
  for (let v = 0; v < m; v++) {
    if (!leafV[v]) continue;
    const e = sum.get(find(v))!;
    a.fromArray(P, v * 3);
    local.set(a.x - e[0], a.y - (e[1] - 0.7 * Math.max(e[4], 1e-3)), a.z - e[2]).normalize();
    macro.subVectors(a, dome).normalize();
    out.copy(local).lerp(macro, VEG_DOME_BLEND).normalize();
    w.fromArray(surf, v * 3);
    if (w.lengthSq() > 1e-12) out.lerp(w.normalize(), VEG_SURFACE_KEEP);
    if (out.lengthSq() < 1e-12) out.set(0, 1, 0);
    out.normalize();
    N[v * 3] = out.x; N[v * 3 + 1] = out.y; N[v * 3 + 2] = out.z;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(C, 4));
  g.setAttribute("_sway", new THREE.Float32BufferAttribute(S, 1));
  g.setIndex(idx);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  src.dispose();
  return g;
}

/**
 * Convenience builder returning the spatially partitioned `THREE.InstancedMesh` pools.
 */
export function buildVegetationMeshes(
  gltfRoot: THREE.Object3D,
  parsed: ParsedVegetationInstances,
  material: THREE.Material,
  depthMaterial: THREE.Material,
  opts?: { cellSize?: number },
): THREE.InstancedMesh[] {
  return buildVegetationPools(gltfRoot, parsed, material, depthMaterial, opts).pools.map((p) => p.mesh);
}

/**
 * v3 woodblock pigments (sRGB, shade → sunlit), the compiler's BOTANY_PIGMENTS (scripts/harbour/archipelago/botany.ts)
 * that the baked groves printed with, plus `plane`: a broad deciduous green for planes and vine rows. Warm cedar bark;
 * the almonds keep their blossom pink and fig / pomegranate their ochre-umber; none is the alarm scarlet.
 */
export const WOODBLOCK_FLORA_PIGMENTS = {
  bark: ["#2e241d", "#4c3a2d", "#6b5441"],
  niwaki: ["#0c3035", "#1d5146", "#4d8859"],
  cypress: ["#0f2d28", "#1f4b3c", "#33684c"],
  olive: ["#3a4838", "#5d6d54", "#8d9b7c"],
  almond: ["#c49488", "#e3b5ab", "#f5dcd0"],
  autumn: ["#6e4724", "#93602d", "#c28844"],
  plane: ["#2c4c33", "#4b7a45", "#7da05a"],
} as const;
export type WoodblockFloraPalette = Exclude<keyof typeof WOODBLOCK_FLORA_PIGMENTS, "bark">;

/** Canopy palette per HBVG prototype (VEG_PROTOTYPE_NAMES order). */
export const WOODBLOCK_FLORA_CANOPY: readonly WoodblockFloraPalette[] = [
  "niwaki", "niwaki", "niwaki", "niwaki",   // pines
  "cypress", "cypress", "cypress",
  "olive", "olive", "olive",
  "plane", "plane",
  "almond", "almond",
  "autumn", "autumn",                       // fig, pomegranate
  "plane", "plane",                         // vine rows
];

/** Weight of a leaf vertex's authored luminance rank in its woodblock tone (the rest: height + dome normal). */
export const VEG_LEAF_RANK = 0.2;

/** Vertex pattern ids in the prototypes' COLOR_0.a (× 16): bark 0, deciduous leaf 8, evergreen leaf 14. */
const PID_EVERGREEN = 14;
const linearPalette = (hexes: readonly string[]) => hexes.map((h) => new THREE.Color(h));

/**
 * Re-inks one prototype geometry for the woodblock press (in place): COLOR_0 becomes the woodblock pigment (rgb, linear)
 * and a height AO (a; the press reads COLOR_0.a as AO), and `_wbleaf` carries the leaf class (WB_VEG_LEAF) that the
 * pattern id used to. Each class keeps the prototype's authored tonal variation: a vertex's luminance rank inside its
 * class picks its place on the three-stop palette (bark from crotch to crown by height). Missing `_sway` reads still.
 */
export function paintWoodblockFlora(geometry: THREE.BufferGeometry, protoId: number): void {
  const pos = geometry.getAttribute("position");
  if (!pos) return;
  const col = geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
  const nor = geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
  const n = pos.count;
  const canopy = WOODBLOCK_FLORA_CANOPY[protoId] ?? "plane";
  const leafPal = linearPalette(WOODBLOCK_FLORA_PIGMENTS[canopy]), barkPal = linearPalette(WOODBLOCK_FLORA_PIGMENTS.bark);
  const cls = new Float32Array(n), lum = new Float32Array(n);
  // [bark, leaf] luminance and height ranges
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity], yLo = [Infinity, Infinity], yHi = [-Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const pid = col && col.itemSize === 4 ? Math.floor(col.getW(i) * 16 + 0.5) : PID_EVERGREEN;
    const k = pid === 0 ? WB_VEG_LEAF.bark : pid === PID_EVERGREEN ? WB_VEG_LEAF.evergreen
      : canopy === "almond" ? WB_VEG_LEAF.blossom : WB_VEG_LEAF.deciduous;
    cls[i] = k;
    const c = k === WB_VEG_LEAF.bark ? 0 : 1, y = pos.getY(i);
    const l = col ? 0.2126 * col.getX(i) + 0.7152 * col.getY(i) + 0.0722 * col.getZ(i) : 0.5;
    lum[i] = l;
    lo[c] = Math.min(lo[c]!, l); hi[c] = Math.max(hi[c]!, l);
    yLo[c] = Math.min(yLo[c]!, y); yHi[c] = Math.max(yHi[c]!, y);
  }
  const out = new Float32Array(n * 4), tmp = new THREE.Color();
  const stop = (pal: THREE.Color[], t: number) => {
    const s = Math.min(1, Math.max(0, t)) * (pal.length - 1), j = Math.min(pal.length - 2, Math.floor(s));
    return tmp.copy(pal[j]!).lerp(pal[j + 1]!, s - j);
  };
  for (let i = 0; i < n; i++) {
    const c = cls[i] === WB_VEG_LEAF.bark ? 0 : 1;
    const hf = (pos.getY(i) - yLo[c]!) / Math.max(yHi[c]! - yLo[c]!, 1e-4);
    const rank = (lum[i]! - lo[c]!) / Math.max(hi[c]! - lo[c]!, 1e-4);
    // leaves: a smooth wash by height and (dome) normal; the authored luminance rank only seasons it (≤ 0.25), so
    // the flat per-face tones of a faceted source never print as a triangle patchwork
    const up = nor ? 0.5 + 0.5 * nor.getY(i) : 0.5;
    const p = c === 0 ? stop(barkPal, 0.55 * hf + 0.45 * rank) : stop(leafPal, VEG_LEAF_RANK * rank + 0.45 * hf + 0.35 * up);
    out[i * 4] = p.r; out[i * 4 + 1] = p.g; out[i * 4 + 2] = p.b;
    out[i * 4 + 3] = c === 0 ? 0.62 + 0.38 * hf : 0.5 + 0.5 * Math.pow(hf, 0.8);
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(out, 4));
  geometry.setAttribute("_wbleaf", new THREE.BufferAttribute(cls, 1));
  if (!geometry.getAttribute("_sway")) geometry.setAttribute("_sway", new THREE.BufferAttribute(new Float32Array(n), 1));
}

// Each pair identifies a single surveyed HBVG tree. Preserve its ground contact, yaw and silhouette scale.
const turns = [
  { species: "olive_young", seed: 172, height: 9.8, maple: false }, // upper town
  { species: "olive_terrace", seed: 170, height: 10.6, maple: false },
  { species: "plane_broad", seed: 102, height: 11.6, maple: false }, // western gate
  { species: "olive_terrace", seed: 243, height: 9, maple: true },
  { species: "almond_spread", seed: 18, height: 10, maple: false }, // west road
  { species: "almond_young", seed: 184, height: 7, maple: true },
  { species: "pine_broad", seed: 207, height: 11, maple: true }, // outer bank
  { species: "pine_tiered", seed: 143, height: 11, maple: true }, // eastern slope
];

/**
 * Instanced Mediterranean trees & vineyard rows loaded from `vegetation.glb` + `vegetation-instances.bin`.
 * Initializes immediately after `IslandSystem` (after `renderGround()` completes so canopy crowns never
 * pollute `ground.heightAt()`), before Frame 1 so trees are 100% present with zero pop-in.
 *
 * Uses 64 m × 64 m spatial XZ cells for tight per-cell frustum culling and automatic LOD0 ↔ LOD1
 * switching (always LOD1 on `Low` tier; hysteresis distance LOD on `Medium` / `High` tiers) so colour,
 * `StaticDepthPass`, and shadow rendering stay 100% depth-consistent with zero extra draw calls.
 */
export class VegetationSystem implements WorldSystem {
  readonly name = "vegetation";
  private root: THREE.Group | null = null;
  private pools: VegetationCellPool[] = [];
  private baseGeometries: THREE.BufferGeometry[] = [];
  private tier: QualityTier = "high";
  private unsubQuality: (() => void) | null = null;
  private woodblock = false;
  private disposed = false;

  async init(ctx: EngineContext): Promise<void> {
    ctx.signal?.throwIfAborted();
    if (ctx.services.get("layout")?.version === 3) { await this.initWoodblock(ctx); return; }
    const binPromise = consumeBinary(ctx.assets, VEGETATION_INSTANCES_URL);
    const gltfPromise = ctx.assets.gltf(VEGETATION_URL).catch((err: unknown) => {
      if (isAbort(err) || ctx.signal?.aborted) throw err;
      console.warn("[harbour] vegetation.glb unavailable; skipping instanced flora", err);
      return null;
    });

    const [binBytes, gltf] = await Promise.all([binPromise, gltfPromise]);
    ctx.signal?.throwIfAborted();
    if (!binBytes || binBytes.byteLength === 0 || !gltf) return;

    let parsed: ParsedVegetationInstances;
    try {
      parsed = parseVegetationInstances(binBytes);
    } catch (err) {
      console.warn("[harbour] vegetation-instances.bin invalid; skipping instanced flora", err);
      return;
    }
    if (parsed.count === 0) return;

    const mats = getHarbourMaterials(ctx);
    const vegMat = mats.vegSolid();
    const vegDepth = mats.vegDepth();
    const kit = new Kit(), layout = ctx.services.get("layout");
    const buckets = parsed.buckets.map(bucket => bucket.filter(({ x, y, z, protoId, seed, yaw, scaleY }) => {
      if (inGarden(x, z) || inCrown(x, z, layout)) return false;
      const turn = turns.find(t => t.species === VEG_PROTOTYPE_NAMES[protoId] && t.seed === Math.round(seed * 255));
      if (!turn) return true;
      floweringTree(kit, x, y, z, turn.height * scaleY, yaw, turn.seed, turn.maple);
      return false;
    }));
    const built = buildVegetationPools(gltf.scene, { ...parsed, buckets }, vegMat, vegDepth);
    if (!built.pools.length && !kit.ix.length) return;

    const group = new THREE.Group();
    group.name = "harbour-vegetation";
    for (const pool of built.pools) group.add(pool.mesh);
    if (kit.ix.length) {
      const trees = new THREE.Mesh(kit.geometry(), mats.kit());
      trees.name = "veg_flowering";
      trees.castShadow = trees.receiveShadow = true;
      trees.customDepthMaterial = mats.kitDepth();
      built.baseGeometries.push(trees.geometry);
      group.add(trees);
    }
    ctx.scene.add(group);
    group.updateMatrixWorld(true);
    for (const mesh of group.children) mats.staticDepth.add(mesh as THREE.Mesh);

    this.root = group;
    this.pools = built.pools;
    this.baseGeometries = built.baseGeometries;
    this.watchQuality(ctx);
  }

  /**
   * v3: the archipelago lattice trees (archipelago-flora.bin) over vegetation.glb's 18 prototypes, re-inked for the
   * woodblock press (paintWoodblockFlora) and drawn with the archipelago's hb_wb_foliage WB_VEG program: MRT colour +
   * thin silhouette ink, gust sway, seasons and the night value ladder. No static depth prepass (the woodblock frame
   * has none) and no kit depth twin: the default depth pass casts their key shadow, still by contract (sway.ts).
   * The lazy wrapper (systems.ts) calls this only once the decorations frontier opens, never before the first frame.
   */
  private async initWoodblock(ctx: EngineContext): Promise<void> {
    const handoff = archipelagoHandoff(ctx);
    if (!handoff) return;
    const binPromise = consumeBinary(ctx.assets, ARCHIPELAGO_FLORA_URL);
    const gltfPromise = ctx.assets.gltf(VEGETATION_URL).catch((err: unknown) => {
      if (isAbort(err) || ctx.signal?.aborted) throw err;
      console.warn("[harbour] vegetation.glb unavailable; skipping archipelago flora", err);
      return null;
    });
    const [binBytes, gltf] = await Promise.all([binPromise, gltfPromise]);
    ctx.signal?.throwIfAborted();
    if (!binBytes || binBytes.byteLength === 0 || !gltf || this.disposed) return;
    let parsed: ParsedVegetationInstances;
    try {
      parsed = parseVegetationInstances(binBytes);
    } catch (err) {
      console.warn("[harbour] archipelago-flora.bin invalid; skipping archipelago flora", err);
      return;
    }
    if (parsed.count === 0) return;

    const material = handoff.materials.surface("foliage", { veg: true, key: "flora", side: THREE.DoubleSide });
    // per-island cells: outer islands drop to LOD1 and frustum-cull on their own
    const built = buildVegetationPools(gltf.scene, parsed, material, null, { paint: paintWoodblockFlora, domeFoliage: true, cellSize: VEG_CELL_SIZE });
    const group = new THREE.Group();
    group.name = "harbour-vegetation";
    for (const pool of built.pools) {
      pool.mesh.castShadow = true;
      pool.mesh.receiveShadow = false; // the woodblock programs sample the key shadow themselves
      group.add(pool.mesh);
    }
    group.updateMatrixWorld(true);
    this.pools = built.pools;
    this.baseGeometries = built.baseGeometries;
    // compile the WB_VEG program detached, so the trees never hitch the frame they join
    const preparation = ctx.services.get("preparation");
    if (preparation) {
      try {
        await preparation.prepareGroup(group);
      } catch (err) {
        if (isAbort(err) || ctx.signal?.aborted) throw err;
        console.warn("[harbour] archipelago flora preparation failed", err);
      }
    }
    ctx.signal?.throwIfAborted();
    if (this.disposed) return;
    ctx.scene.add(group);
    this.root = group;
    this.woodblock = true;
    this.watchQuality(ctx);
  }

  private watchQuality(ctx: EngineContext): void {
    const quality = ctx.services.get("quality");
    this.tier = quality?.tier ?? "high";
    this.unsubQuality = quality?.onChange((s) => {
      this.tier = s.tier;
      this.applyLod(ctx.camera);
    }) ?? null;
    this.applyLod(ctx.camera);
  }

  private applyLod(camera?: THREE.Camera): void {
    const dists = this.tier === "low" ? null : VEG_LOD_DIST[this.tier];
    const camPos = dists && camera ? camera.position : null;
    for (const pool of this.pools) {
      if (!pool.lod1Geometry) continue;
      let wantLod1 = !dists;
      if (camPos && dists) {
        const d = Math.max(0, pool.center.distanceTo(camPos) - pool.radius);
        wantLod1 = pool.isLod1 ? d >= dists.exit : d > dists.enter;
      }
      if (wantLod1 !== pool.isLod1) {
        pool.mesh.geometry = wantLod1 ? pool.lod1Geometry : pool.lod0Geometry;
        pool.isLod1 = wantLod1;
      }
    }
  }

  update(_frame: FrameState, ctx: EngineContext): void {
    // Wind sway uniforms are updated once per frame by IslandSystem via updateSway(ctx).
    this.applyLod(ctx.camera);
  }

  dispose(ctx: EngineContext): void {
    this.unsubQuality?.();
    this.unsubQuality = null;
    this.disposed = true;
    const mats = this.woodblock ? undefined : ctx.services.get("materials");
    for (const mesh of this.root?.children ?? []) mats?.staticDepth.remove(mesh as THREE.Mesh);
    for (const pool of this.pools) {
      pool.lod0Geometry.dispose();
      pool.lod1Geometry?.dispose();
      pool.mesh.dispose();
    }
    for (const g of this.baseGeometries) g.dispose();
    this.pools = [];
    this.baseGeometries = [];
    if (this.root) {
      ctx.scene.remove(this.root);
      this.root = null;
    }
  }
}
