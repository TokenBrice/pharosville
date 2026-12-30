import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { PreparationService } from "../engine/types";
import type { AssetStore } from "../engine/assets";
import { hull2d, inscribedCircle, LOGO_R, planSails, printFill, ROLE_BODY, type EmblemFrame, type SailMeshOut } from "./sail-plan";

/**
 * The hull kit (public/harbour/kit, manifest.json) baked for ONE BatchedMesh draw:
 * every GLB (hull variants, their LODs, wrecks, the buoy) is flattened into a single geometry in the
 * GLB root's frame (glTF: +x bow, +y up, +z starboard, origin midships on the waterline) carrying the
 * whole node/morph contract as vertex attributes, so the vertex shader can pose any hull:
 *
 *   position, normal, color (vec4: rgb albedo, a = pattern id / 16)
 *   aSailUV  (TEXCOORD_0, sail space) · aEmbUV (emblem square [0,1]², else -1: re-measured by sail-plan.ts
 *     from TEXCOORD_1, a bigger roundel on sail_main plus one on the second sail; on a furled cover, the roundel
 *     printed on each side of it, in the hull's side plane (u along +x: the shader flips it on the -z side); on a square
 *     rig's brailed bundle (sail_cover under _heel) the roundel on its faces, u along the yard (yardBundle))
 *   aFurl / aFurlN: the "furl" morph deltas (0 = set … 1 = furled / cover on)
 *   aMeta = (kind 0 opaque | 1 sail | 2 cover, node, brand 0..1 (opaque) | sail role (sail-plan ROLE_*),
 *     flag: 1 pennant | -1 aloft rig cloth (a lateen group, extras hb_aloft: struck with the spars) | 0)
 *     LOD sails (hb_opaque in the kit: rig paint 8 in the full hull's cloth colour) bake as kind 1 so they take the dye,
 *     with spanning sail-space UVs (lodSailCloth: u luff → leech, v head → foot, like the full sails, so the v3 brand
 *     cloth's hem, motif and peg header print at range), and the LOD main sail alone carries the full hull's main
 *     roundel (its EmblemFrame, projected), so a small far hull still shows her coin.
 *     node: 0 rigid · 1 rigid + mirrored on port tack · 2 boom · 3 boom_2 · 4 jib · 5 rowing oar (LOD: 1, but a
 *     lateen group's corners, _PAINT + LOD_GROUP_PAINT × 1 | 2, take 2 / 3 about the full hull's boom pivots, so they
 *     swing alike, and are aloft rig)
 *   aPivot / aAxis: rotation pivot + axis of the node's group (boom: gooseneck, +y; jib: tack, stay axis)
 *   aPaint = (livery region, x / (loa / 2) | tube radius, _AO ?? 1): the kit's _PAINT corner attribute (0 keep ·
 *     1 + 0.98 t topsides, t boot-top 0 .. sheer 1 · 3 sheer stripe / band · 4 deck · 5 rail cap · 6 inside bulwarks ·
 *     7 coachroof · 8 spar · 20/21/22 decorative deck-module variants; LOD: topsides + 10, rig 9) plus, from the node
 *     names, 8 for spars and 10 for standing rigging. Decorative, never data. Rig corners (8, 9, 10) carry their tube's
 *     radius (m) in y instead, and radial normals (tubeRadii): the vertex shader holds thin rig at a hairline (E27).
 *     The z lane carries E15 per-corner ambient occlusion (_AO in [0.35, 1.0], defaulting to 1.0 when absent).
 */
export const KIT_BASE = "/harbour/kit/";
/** Furled cover's half-height over the rolled sail's mean radius (its half-width stays 0.42): a tall, narrow sail bag. */
const COVER_TALL = 0.95;

export interface ManifestNode { name: string; parent: string; origin: [number, number, number]; empty?: boolean; material?: string; stay_axis?: [number, number, number] }
export interface ManifestHull {
  id: string; file: string; family: string; class: string; rig: string;
  loa_m: number; beam_m: number; freeboard_m: number; lod?: string;
  tris?: number; capacity?: GeometryCapacity;
  emblem?: { node: string; uv?: string; rect?: [number, number, number, number]; centre_m: [number, number, number]; size_m: number; reads_from?: string };
  nodes: ManifestNode[];
}
export interface ManifestProp { id: string; file: string; family: string; loa_m?: number; nodes: ManifestNode[] }
export interface GeometryCapacity { vertices: number; indices: number }
export interface ManifestWreckItem { capacity: { full: GeometryCapacity; bare?: GeometryCapacity }; id: string; file: string; kind: string; size_class?: string; loa_m?: number; sits?: string; nodes: ManifestNode[] }
export interface KitManifest { hulls: ManifestHull[]; props: ManifestProp[]; wreck_kit?: { items: ManifestWreckItem[] } }

export interface HullVariant {
  id: string;
  family: string;
  cls: string;
  loa: number;
  beam: number;
  /** Full-detail hull; null on the LOD-first boot path until the deferred kit-full pack is baked. */
  full: THREE.BufferGeometry | null;
  lod: THREE.BufferGeometry | null;
  /** Anchors in the hull frame (pre-heel). */
  bowCleat: THREE.Vector3;
  sternCleat: THREE.Vector3;
  masthead: THREE.Vector3;
  /** The stern lantern's glass centre (06-F6; older kits: above the stern cleat). */
  sternLantern: THREE.Vector3;
  /** Highest point (m above the waterline) for picking spheres / labels. */
  top: number;
  /** A galley: her full mesh carries oar banks that row (06-F3, node NODE_OARS). */
  oars: boolean;
}

export interface Kit {
  manifest: KitManifest;
  hulls: Map<string, HullVariant>;
  props: Map<string, { geometry: THREE.BufferGeometry; loa: number; nodes: ManifestNode[] }>;
}

const KIND: Record<string, number> = { hb_opaque: 0, hb_sail: 1, hb_cover: 2 };
/** Wreck kit v2 kinds: the epitaph nameboard (TEXCOORD_0 = board space) and lantern glass (hb_emissive × uLamp). */
export const KIND_BOARD = 3, KIND_LAMP = 4;
/** Hull kinds (06-F6/F7): the stern lantern's glass (hb_emissive: KIND_LAMP, lit by the hull's stern-lamp flag) and a
 *  titan's stern-gallery windows (hb_fleet_window, warm at dusk, decorative). */
export const KIND_WINDOW = 5;
const MIRROR_RIGID = new Set(["yards", "sail_extra", "oars", "yard_artemon", "steering_oar"]);
/**
 * Oar banks (06-F3): node 5, each oar pivoting about its own thole pin (aPivot = the oar's inboard end, found by
 * a connected-component scan; aAxis unused). Symmetric port/starboard, so never mirrored on a tack. Titan LODs
 * retain individual blades. Other galleys have a single strip per bank and keep node 1 at distance.
 */
export const NODE_OARS = 5;
/** Square rigs hang these from _heel, braced with the yard: mirrored on port tack like the yards. */
const HEEL_MIRROR = new Set(["sail_main", "sail_cover"]);
const SPAR_NODES = new Set(["mast", "yards", "boom_spar", "boom_2_spar", "gaff", "gaff_2"]);
const PAINT_SPAR = 8, PAINT_RIGGING = 10;
/** LOD _PAINT offset of a lateen boom group's corners (hb_ancient.LOD_GROUP_PAINT): + 100 boom, + 200 boom_2. */
export const LOD_GROUP_PAINT = 100;
const tmpV = new THREE.Vector3();
const tmpP = new THREE.Vector3();
const tmpN = new THREE.Matrix3();

function nodeOrigin(nodes: ManifestNode[], name: string): THREE.Vector3 | null {
  const n = nodes.find((x) => x.name === name);
  return n ? new THREE.Vector3(...n.origin) : null;
}

/** Flatten one GLB into the fleet attribute layout. `pivots` comes from the manifest (Blender object origins). */
export function bakeGltf(gltf: GLTF, nodes: ManifestNode[], opts: { lod?: boolean; loa?: number; beam?: number; wreck?: boolean; skip?: ReadonlySet<string>; cloth?: [number, number, number] | null; emblem?: EmblemFrame | null; fill?: number } = {}): THREE.BufferGeometry {
  const halfLoa = (opts.loa ?? 10) / 2;
  const boom = nodeOrigin(nodes, "boom") ?? new THREE.Vector3();
  const boom2 = nodeOrigin(nodes, "boom_2") ?? new THREE.Vector3();
  const jibNode = nodes.find((n) => n.name === "sail_jib");
  const jib = jibNode ? new THREE.Vector3(...jibNode.origin) : new THREE.Vector3();
  const jibAxis = jibNode?.stay_axis ? new THREE.Vector3(...jibNode.stay_axis).normalize() : new THREE.Vector3(0, 1, 0);
  const P: number[] = [], N: number[] = [], C: number[] = [], SU: number[] = [], EU: number[] = [], F: number[] = [], FN: number[] = [];
  const M: number[] = [], PV: number[] = [], AX: number[] = [], PA: number[] = [], I: number[] = [];
  gltf.scene.updateMatrixWorld(true);
  const sails = opts.lod || opts.wreck ? new Map<THREE.Mesh, SailMeshOut>() : planHullSails(gltf, opts.fill);
  const titan = gltf.scene.children.some((root) => root.userData.family === "titan");
  const yards = !opts.lod && !opts.wreck ? extractYards(gltf) : [];
  const yardHinges = yards.map((y) => y.c);
  // Gate 4: furled square rolls are seated on their yards (titans keep their bespoke rigs as authored)
  const seat = !opts.lod && !opts.wreck && !titan && yards.length > 0;
  const bundle = seat ? coveredYardSpan(gltf, yards, opts.beam ?? halfLoa * 0.6) : null;
  const cloth = opts.lod ? opts.cloth ?? null : null;
  const frame = opts.lod ? opts.emblem ?? null : null;
  const lodSailVerts: number[] = [];
  let clothOut: [number, number, number] | null = null;
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geo = mesh.geometry;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = geo.groups.length ? geo.groups : [{ start: 0, count: geo.index ? geo.index.count : geo.attributes.position.count, materialIndex: 0 }];
    // node group from the hierarchy
    let node = 0;
    const ancestors: string[] = [];
    for (let p: THREE.Object3D | null = mesh; p; p = p.parent) ancestors.push(p.name);
    if (opts.skip && ancestors.some((a) => opts.skip!.has(a))) return;
    const epitaph = !!opts.wreck && ancestors.includes("epitaph");
    const parentName = mesh.parent?.name ?? "";
    let pivot = new THREE.Vector3(), axis = new THREE.Vector3(0, 1, 0);
    if (opts.lod) node = 1;
    else if (ancestors.includes("boom_2")) { node = 3; pivot = boom2; }
    else if (ancestors.includes("boom")) { node = 2; pivot = boom; }
    else if (mesh.name === "sail_jib") { node = 4; pivot = jib; axis = jibAxis; }
    else if (mesh.name === "oars") node = NODE_OARS;
    else if (MIRROR_RIGID.has(mesh.name) || (HEEL_MIRROR.has(mesh.name) && parentName === "_heel")) node = 1;
    const flag = mesh.name === "flag" ? 1 : mesh.userData.hb_aloft ? -1 : 0;
    const pos = geo.attributes.position, nrm = geo.attributes.normal, col = geo.attributes.color;
    const uv0 = geo.attributes.uv, uv1 = geo.attributes.uv1, brand = geo.attributes._brand, paintAttr = geo.attributes._paint;
    // a LOD lateen group's corners carry it in _PAINT (+ LOD_GROUP_PAINT): the group (0 none, 1 boom, 2 boom_2) and the code
    const lodGroup = (vi: number) => opts.lod && paintAttr ? Math.min(2, Math.floor((paintAttr.getX(vi) + 0.5) / LOD_GROUP_PAINT)) : 0;
    const paint = paintAttr && opts.lod ? { getX: (vi: number) => paintAttr.getX(vi) - LOD_GROUP_PAINT * lodGroup(vi) } : paintAttr;
    const aoAttr = geo.attributes._ao ?? geo.attributes._AO;
    const plan = sails.get(mesh);
    if (mesh.name === "sail_main" && col && plan) { const i = Math.max(0, plan.role.indexOf(ROLE_BODY)); clothOut = [col.getX(i), col.getY(i), col.getZ(i)]; }
    const nodePaint = SPAR_NODES.has(mesh.name) ? PAINT_SPAR : mesh.name === "rigging" ? PAINT_RIGGING : 0;
    const mi = mesh.morphTargetDictionary?.furl;
    const mp = mi != null ? geo.morphAttributes.position?.[mi] : undefined;
    const mn = mi != null ? geo.morphAttributes.normal?.[mi] : undefined;
    const relative = geo.morphTargetsRelative;
    const mw = mesh.matrixWorld;
    // E27: spars and stays as tubes (radius and radial normal per corner), for the rig's hairline floor
    const rig = tubeRadii(geo, mw, (vi) => { const pc = paint ? paint.getX(vi) : nodePaint; return pc > 7.5 && pc < 10.5; });
    const linear = new THREE.Matrix4().copy(mw).setPosition(0, 0, 0);
    tmpN.getNormalMatrix(mw);
    const base = P.length / 3;
    const tholes = node === NODE_OARS ? oarTholes(geo, mw) : null;
    // sails (06-F2): the cloth's size (m) rides in aPaint.x as a negative number (sails paint no livery region):
    // the vertex shader scales the belly and the luff ripple by it. 0 = no breathing (LOD sails).
    const sailSize = !opts.lod && !opts.wreck && plan ? sailExtent(geo, mw) : 0;
    // Furled canvas, slimmed: the brand cover lies flaked low on the boom (not a fat tube), the
    // rolled jib is a slim roll on its stay, and square-rig artemon rolls stay slim (ROLL_SLIM).
    const isCover = mats.some((m) => m.name === "hb_cover");
    const yardCover = isCover && parentName === "_heel";
    const isJib = mesh.name === "sail_jib";
    const isSquareMain = !isCover && !isJib && mesh.name === "sail_main" && parentName === "_heel";
    const isSquareExtra = seat && !isCover && mesh.name === "sail_extra";
    let furlAdj: Float32Array | null = null, coverUV: Float32Array | null = null, coverEmb: Float32Array | null = null;
    let furledWorld: Float32Array | null = null, furledBase: Float32Array | null = null;
    if (mp && (isCover || isJib || isSquareMain || isSquareExtra) && !opts.lod) {
      const nv = pos.count;
      const B = new Float32Array(nv * 3), Pf = new Float32Array(nv * 3);
      for (let vi = 0; vi < nv; vi++) {
        tmpV.fromBufferAttribute(pos, vi).applyMatrix4(mw);
        B[vi * 3] = tmpV.x; B[vi * 3 + 1] = tmpV.y; B[vi * 3 + 2] = tmpV.z;
        tmpV.fromBufferAttribute(mp, vi);
        if (!relative) tmpV.sub(tmpP.fromBufferAttribute(pos, vi));
        tmpV.applyMatrix4(linear);
        Pf[vi * 3] = B[vi * 3] + tmpV.x; Pf[vi * 3 + 1] = B[vi * 3 + 1] + tmpV.y; Pf[vi * 3 + 2] = B[vi * 3 + 2] + tmpV.z;
      }
      furledWorld = Pf; furledBase = B;
      if (isSquareMain || isSquareExtra) {
        furlAdj = isSquareMain ? slimArtemonRolls(geo, B, Pf, plan) : null;
        if (seat) seatRolls(geo, B, Pf, furlAdj ??= furlDeltas(B, Pf), yards, bundle);
      } else {
        furlAdj = new Float32Array(nv * 3);
        if (yardCover) yardBundle(nv, B, Pf, furlAdj, coverUV = new Float32Array(nv * 2), coverEmb = new Float32Array(nv * 2), opts.beam ?? halfLoa * 0.6);
        else if (isCover) {
          // centre line y(x), z(x) by least squares, then a slimmer, lower section
          let sx = 0, sxx = 0, sy = 0, sxy = 0, sz = 0, sxz = 0, x0 = Infinity, x1 = -Infinity;
          for (let vi = 0; vi < nv; vi++) {
            const x = Pf[vi * 3], y = Pf[vi * 3 + 1], z = Pf[vi * 3 + 2];
            sx += x; sxx += x * x; sy += y; sxy += x * y; sz += z; sxz += x * z; x0 = Math.min(x0, x); x1 = Math.max(x1, x);
          }
          const den = nv * sxx - sx * sx || 1;
          const by = (nv * sxy - sx * sy) / den, ay = (sy - by * sx) / nv, bz = (nv * sxz - sx * sz) / den, az = (sz - bz * sx) / nv;
          let rm = 0;
          for (let vi = 0; vi < nv; vi++) { const x = Pf[vi * 3]; rm += Math.hypot(Pf[vi * 3 + 1] - (ay + by * x), Pf[vi * 3 + 2] - (az + bz * x)); }
          rm = rm / nv || 0.1;
          coverUV = new Float32Array(nv * 2);
          coverEmb = new Float32Array(nv * 2);
          // a sail bag, not a tube: the same footprint on the boom, taller and narrow, so the coin's roundel printed
          // on each side (largest that fits, mid-boom) reads from the harbour's 30-38° camera
          let lo = Infinity, hi = -Infinity;
          for (let vi = 0; vi < nv; vi++) { const ry = Pf[vi * 3 + 1] - (ay + by * Pf[vi * 3]); lo = Math.min(lo, ry); hi = Math.max(hi, ry); }
          // (the upper 70 %: the top and the flat side, what the camera sees from above; the underside faces the water)
          // Gate 4: the roundel is laid out on the line's own orthonormal frame in the side plane (unit tangent
          // (1, by) / h, unit normal (-by, 1) / h): a raked lateen yard's bag (by ≈ -1.28) printed it sheared > 2.5:1
          const h = Math.hypot(1, by), xm = (x0 + x1) / 2, ym = (hi - 0.35 * (hi - lo)) * COVER_TALL;
          const D = Math.max(1e-3, (hi - lo) * COVER_TALL * 0.7) / h;
          // tangent coordinate of a furled corner (side plane, relative to the line at xm; q = its offset off the line)
          const along = (x: number, q: number) => (x - xm) * h + (by * q) / h;
          let s0 = Infinity, s1 = -Infinity;
          for (let vi = 0; vi < nv; vi++) {
            const x = Pf[vi * 3], t = along(x, (Pf[vi * 3 + 1] - (ay + by * x)) * COVER_TALL);
            s0 = Math.min(s0, t); s1 = Math.max(s1, t);
          }
          for (let vi = 0; vi < nv; vi++) {
            const x = Pf[vi * 3], cy = ay + by * x - rm * (0.85 - COVER_TALL), cz = az + bz * x;
            const ry = Pf[vi * 3 + 1] - (ay + by * x), rz = Pf[vi * 3 + 2] - cz;
            const ny = cy + ry * COVER_TALL, nz = cz + rz * 0.42, t = along(x, ry * COVER_TALL);
            furlAdj[vi * 3] = Pf[vi * 3] - B[vi * 3]; furlAdj[vi * 3 + 1] = ny - B[vi * 3 + 1]; furlAdj[vi * 3 + 2] = nz - B[vi * 3 + 2];
            coverUV[vi * 2] = (t - s0) / Math.max(1e-3, s1 - s0); coverUV[vi * 2 + 1] = ry / rm;
            coverEmb[vi * 2] = t / D + 0.5; coverEmb[vi * 2 + 1] = 0.5 - (ry * COVER_TALL - ym) / h / D;
          }
        } else {
          const ax = jibAxis;
          for (let vi = 0; vi < nv; vi++) {
            const dx = Pf[vi * 3] - jib.x, dy = Pf[vi * 3 + 1] - jib.y, dz = Pf[vi * 3 + 2] - jib.z;
            const t = dx * ax.x + dy * ax.y + dz * ax.z;
            const rx = dx - ax.x * t, ry = dy - ax.y * t, rz = dz - ax.z * t;
            furlAdj[vi * 3] = Pf[vi * 3] - rx * 0.6 - B[vi * 3]; furlAdj[vi * 3 + 1] = Pf[vi * 3 + 1] - ry * 0.6 - B[vi * 3 + 1]; furlAdj[vi * 3 + 2] = Pf[vi * 3 + 2] - rz * 0.6 - B[vi * 3 + 2];
          }
        }
      }
    }
    // (the hinge of a furled part is found from where it really lies: rolls seated, bundles gathered)
    if (furledBase && furlAdj) { const adj = furlAdj; furledWorld = furledBase.map((b, i) => b + adj[i]); }
    // Docked square-rig yard diversity: store each yard's mast-hinge in unused aPivot on node=1 yards/covers/square sails
    const isSquareRigPart = node === 1 && !opts.lod && yardHinges.length > 0 && mesh.name !== "steering_oar";
    const yardPivots = isSquareRigPart ? assignYardHinges(geo, mw, linear, mp, relative, furledWorld, yardHinges) : null;
    for (const g of groups) {
      const mat = mats[g.materialIndex ?? 0];
      // (a cove building's glazing, hb_window on the warden's hut and the lifeboat station, is a window too: a dark
      // pane by day and a warm lit window at night, never the raw window-encoding colour printed as opaque paint)
      const gk = mat.name === "hb_emissive" ? KIND_LAMP
        : (!opts.wreck && mat.name === "hb_fleet_window") || mat.name === "hb_window" ? KIND_WINDOW
        : epitaph && (KIND[mat.name] ?? 0) === 0 ? KIND_BOARD : KIND[mat.name] ?? 0;
      const used = new Map<number, number>();
      const end = g.start + g.count;
      for (let k = g.start; k < end; k++) {
        const vi = geo.index ? geo.index.getX(k) : k;
        let out = used.get(vi);
        if (out == null) {
          // a LOD sail: the rig's paint in the cloth colour of the full hull
          const lodSail = !!cloth && gk === 0 && !!col && !!paint && Math.abs(paint.getX(vi) - PAINT_SPAR) < 0.5
            && Math.abs(col.getX(vi) - cloth[0]) + Math.abs(col.getY(vi) - cloth[1]) + Math.abs(col.getZ(vi) - cloth[2]) < 0.06;
          const kind = lodSail ? 1 : gk;
          out = P.length / 3 - base;
          used.set(vi, out);
          tmpV.fromBufferAttribute(pos, vi).applyMatrix4(mw);
          P.push(tmpV.x, tmpV.y, tmpV.z);
          const rigR = kind === 0 && rig ? rig.r[vi] : 0;
          if (nrm) tmpV.fromBufferAttribute(nrm, vi).applyMatrix3(tmpN).normalize(); else tmpV.set(0, 1, 0);
          // a flat-faced rope's corner takes its radial direction (a smooth spar's normal already is radial)
          if (rigR > 0 && tmpV.x * rig!.n[vi * 3] + tmpV.y * rig!.n[vi * 3 + 1] + tmpV.z * rig!.n[vi * 3 + 2] < 0.9) N.push(rig!.n[vi * 3], rig!.n[vi * 3 + 1], rig!.n[vi * 3 + 2]);
          else N.push(tmpV.x, tmpV.y, tmpV.z);
          // Preserve authored yard vertex colors (gilded/silver Titan finials, sch['spar'] on kit yards); fallback tarred brown only when untinted
          if (col) C.push(col.getX(vi), col.getY(vi), col.getZ(vi), col.itemSize > 3 ? col.getW(vi) : 0);
          else if (mesh.name === "yards" && !opts.lod) C.push(0.3, 0.2, 0.12, 0);
          else C.push(1, 1, 1, 0);
          if (coverUV && kind === 2) SU.push(coverUV[vi * 2], coverUV[vi * 2 + 1]);
          else if (kind === KIND_BOARD) SU.push(uv0 ? uv0.getX(vi) : -4, uv0 ? uv0.getY(vi) : -4);
          else if (lodSail) SU.push(0.5, 0.5625); // replaced by lodSailCloth: the quad's own sail space
          else SU.push(uv0 && kind === 1 ? uv0.getX(vi) : 0, uv0 && kind === 1 ? uv0.getY(vi) : 0);
          if (plan && kind === 1) EU.push(plan.emb[vi * 2], plan.emb[vi * 2 + 1]);
          else if (coverEmb && kind === 2) EU.push(coverEmb[vi * 2], coverEmb[vi * 2 + 1]);
          else if (lodSail) { EU.push(-1, -1); lodSailVerts.push(base + out); } // lodSailCloth: the main's roundel
          else EU.push(uv1 && kind === 1 ? uv1.getX(vi) : -1, uv1 && kind === 1 ? uv1.getY(vi) : -1);
          if (furlAdj) F.push(furlAdj[vi * 3], furlAdj[vi * 3 + 1], furlAdj[vi * 3 + 2]);
          else if (mp) {
            // deltas are directions: the node's linear part (KHR_mesh_quantization scale) only
            tmpV.fromBufferAttribute(mp, vi);
            if (!relative) tmpV.sub(tmpP.fromBufferAttribute(pos, vi));
            tmpV.applyMatrix4(linear);
            F.push(tmpV.x, tmpV.y, tmpV.z);
          } else F.push(0, 0, 0);
          if (mn) { tmpV.fromBufferAttribute(mn, vi); if (!relative && nrm) tmpV.sub(tmpP.fromBufferAttribute(nrm, vi)); FN.push(tmpV.x, tmpV.y, tmpV.z); } else FN.push(0, 0, 0);
          // a LOD lateen group swings about the full hull's boom pivot (node 2 / 3) and is aloft rig (struck far away)
          const grp = lodGroup(vi), vnode = grp ? 1 + grp : node, vpivot = grp === 2 ? boom2 : grp === 1 ? boom : pivot;
          M.push(kind, vnode, kind === 1 ? plan?.role[vi] ?? ROLE_BODY : brand ? brand.getX(vi) : 0, grp && !flag ? -1 : flag);
          let pc = kind === 0 ? (paint ? paint.getX(vi) : nodePaint) : kind === 1 ? -sailSize : 0;
          if (opts.lod && pc >= 1 && pc < 2.5) pc += 10; // LOD topsides: the stripe is painted in the shader
          else if (opts.lod && pc > 7.5 && pc < 8.5) pc = 9; // LOD rig: may be struck far away when furled
          const ao = aoAttr ? aoAttr.getX(vi) : 1;
          PA.push(pc, pc > 7.5 && pc < 10.5 ? rigR : P[P.length - 3] / halfLoa, ao);
          if (tholes) PV.push(tholes[vi * 3], tholes[vi * 3 + 1], tholes[vi * 3 + 2]);
          else if (yardPivots) PV.push(yardPivots[vi * 3], yardPivots[vi * 3 + 1], yardPivots[vi * 3 + 2]);
          else PV.push(vpivot.x, vpivot.y, vpivot.z);
          AX.push(axis.x, axis.y, axis.z);
        }
        I.push(base + out);
      }
    }
  });
  if (lodSailVerts.length) lodSailCloth(P, I, SU, EU, lodSailVerts, frame);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(C, 4));
  g.setAttribute("aSailUV", new THREE.Float32BufferAttribute(SU, 2));
  g.setAttribute("aEmbUV", new THREE.Float32BufferAttribute(EU, 2));
  g.setAttribute("aFurl", new THREE.Float32BufferAttribute(F, 3));
  g.setAttribute("aFurlN", new THREE.Float32BufferAttribute(FN, 3));
  g.setAttribute("aMeta", new THREE.Float32BufferAttribute(M, 4));
  g.setAttribute("aPivot", new THREE.Float32BufferAttribute(PV, 3));
  g.setAttribute("aAxis", new THREE.Float32BufferAttribute(AX, 3));
  g.setAttribute("aPaint", new THREE.Float32BufferAttribute(PA, 3));
  g.setIndex(I);
  if (opts.lod && gltf.scene.children.some((root) => root.userData.family === "titan")) assignTitanLodOars(g);
  g.userData.cloth = clothOut;
  g.userData.emblem = [...sails.values()].find((x) => x.frame)?.frame ?? null;
  // bounds cover the set AND furled shapes and the boom swung either way
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  const span = Math.max(Math.abs(bb.min.x), Math.abs(bb.max.x));
  bb.min.z = Math.min(bb.min.z, -span * 0.45); bb.max.z = Math.max(bb.max.z, span * 0.45);
  g.computeBoundingSphere();
  return g;
}

/**
 * Gate 4: the LOD sails' cloth. Each LOD sail (a quad: hb_ancient / tt_lod tri2, its front and back faces) gets its own
 * sail space, as the full sails have: u luff → leech (fore-and-aft: the forward edge; square: the +z arm, as the full
 * square sails' u = 0), v head → foot (glTF: the head at v = 0), spanning [0,1]² so the v3 brand cloth's cream hem,
 * motif and the non-USD peg header (at the head) print at range instead of one constant texel of cloth. Only the LOD
 * main sail (the biggest, as on every rig) prints the full hull's main roundel (its EmblemFrame, projected): the
 * others carry the no-emblem sentinel (-1), as their full sails print none.
 */
export function lodSailCloth(P: number[], I: number[], SU: number[], EU: number[], verts: readonly number[], frame: EmblemFrame | null): void {
  const on = new Set(verts), parent = new Map<number, number>();
  for (const v of verts) parent.set(v, v);
  const find = (a: number): number => { let r = a; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(a, r); return r; };
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const key = (v: number) => `${Math.round(P[v * 3] * 200)},${Math.round(P[v * 3 + 1] * 200)},${Math.round(P[v * 3 + 2] * 200)}`;
  const area = new Map<number, number>(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let k = 0; k + 2 < I.length; k += 3) {
    const i0 = I[k], i1 = I[k + 1], i2 = I[k + 2];
    if (on.has(i0) && on.has(i1) && on.has(i2)) { join(i0, i1); join(i1, i2); }
  }
  const seen = new Map<string, number>();
  for (const v of verts) { const kk = key(v), o = seen.get(kk); if (o != null) join(v, o); else seen.set(kk, v); }
  for (let k = 0; k + 2 < I.length; k += 3) {
    const i0 = I[k], i1 = I[k + 1], i2 = I[k + 2];
    if (!on.has(i0) || !on.has(i1) || !on.has(i2)) continue;
    a.fromArray(P, i0 * 3); b.fromArray(P, i1 * 3).sub(a); c.fromArray(P, i2 * 3).sub(a);
    const r = find(i0);
    area.set(r, (area.get(r) ?? 0) + b.cross(c).length() / 2);
  }
  const comps = new Map<number, number[]>();
  for (const v of verts) { const r = find(v), l = comps.get(r); if (l) l.push(v); else comps.set(r, [v]); }
  let main: number[] | null = null, best = -1;
  for (const [root, list] of comps) {
    const ar = area.get(root) ?? 0;
    if (ar > best) { best = ar; main = list; }
    const corners = new Map<string, THREE.Vector3>();
    for (const v of list) if (!corners.has(key(v))) corners.set(key(v), new THREE.Vector3().fromArray(P, v * 3));
    const uv = sailSpace([...corners.values()]);
    for (const v of list) { const [u, w] = uv(new THREE.Vector3().fromArray(P, v * 3)); SU[v * 2] = u; SU[v * 2 + 1] = w; }
  }
  if (!frame || !main) return;
  const du = new THREE.Vector3(...frame.du), dv = new THREE.Vector3(...frame.dv);
  for (const v of main) {
    a.fromArray(P, v * 3);
    EU[v * 2] = (a.dot(du) - frame.cx) / frame.D + 0.5;
    EU[v * 2 + 1] = (a.dot(dv) - frame.cy) / frame.D + 0.5;
  }
  mirrorLodEmblem(P, I, EU, main, frame);
}

/** A LOD sail's sail space from its corners: bilinear over a quad (head = the two highest), else a planar fallback. */
function sailSpace(pts: THREE.Vector3[]): (p: THREE.Vector3) => [number, number] {
  const byY = [...pts].sort((p, q) => q.y - p.y);
  if (pts.length === 4) {
    let [h0, h1] = byY;
    const e = tmpV.copy(h1).sub(h0);
    // the luff end of the head: the forward one on a fore-and-aft sail, the +z arm on a square sail
    const square = Math.abs(e.z) > Math.abs(e.x);
    if (square ? h1.z > h0.z : h1.x > h0.x) [h0, h1] = [h1, h0];
    let [f0, f1] = [byY[2], byY[3]];
    if (f1.distanceTo(h0) + f0.distanceTo(h1) < f0.distanceTo(h0) + f1.distanceTo(h1)) [f0, f1] = [f1, f0];
    const at = new Map<THREE.Vector3, [number, number]>([[h0, [0, 0]], [h1, [1, 0]], [f0, [0, 1]], [f1, [1, 1]]]);
    return (p) => {
      let bestK: [number, number] = [0.5, 0.5], bd = Infinity;
      for (const [q, uv] of at) { const dd = q.distanceToSquared(p); if (dd < bd) { bd = dd; bestK = uv; } }
      return bestK;
    };
  }
  // planar fallback: u along the sail's horizontal reach (luff end first), v head → foot
  const y0 = byY[byY.length - 1].y, y1 = byY[0].y;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
  const square = z1 - z0 > x1 - x0;
  return (p) => [square ? (z1 - p.z) / Math.max(1e-3, z1 - z0) : (x1 - p.x) / Math.max(1e-3, x1 - x0), (y1 - p.y) / Math.max(1e-3, y1 - y0)];
}

/**
 * A LOD sail face wound against the full main (its GL front on the main's back) reads the roundel mirrored: the
 * fragment flips u on back faces only, so mirror u here (per vertex, by the summed winding of its LOD-sail triangles).
 */
function mirrorLodEmblem(P: number[], I: number[], EU: number[], verts: number[], frame: EmblemFrame): void {
  const on = new Set(verts), W = new Float32Array(P.length);
  const nrm = new THREE.Vector3(...frame.du).cross(tmpP.set(...frame.dv));
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let k = 0; k + 2 < I.length; k += 3) {
    const i0 = I[k], i1 = I[k + 1], i2 = I[k + 2];
    if (!on.has(i0) || !on.has(i1) || !on.has(i2)) continue;
    a.fromArray(P, i0 * 3); b.fromArray(P, i1 * 3).sub(a); c.fromArray(P, i2 * 3).sub(a);
    b.cross(c);
    for (const i of [i0, i1, i2]) { W[i * 3] += b.x; W[i * 3 + 1] += b.y; W[i * 3 + 2] += b.z; }
  }
  for (const i of verts) {
    if (Math.sign(W[i * 3] * nrm.x + W[i * 3 + 1] * nrm.y + W[i * 3 + 2] * nrm.z) === -frame.wind) EU[i * 2] = 1 - EU[i * 2];
  }
}

/**
 * Brailed bundle: fore-aft depth kept, how far its festoons hang (× authored), and the share of the beam it may reach
 * out to either side (G6b: docked, the sail is brailed in to the middle of the yard, never a cylinder over the quay).
 */
const BUNDLE_DEPTH = 0.8, BUNDLE_DROP = 0.85, BUNDLE_BEAM = 0.9;
/** Furled artemon roll slimness relative to un-slimmed roll radius (idempotent against W5 GLBs already slimmed to 0.22). */
const ROLL_SLIM = 0.22;

/** Connected components of a mesh by index connectivity and shared world positions (5 mm quantization). */
function meshComponents(geo: THREE.BufferGeometry, W: ArrayLike<number>): Map<number, number[]> {
  const nv = geo.attributes.position.count;
  const parent = new Int32Array(nv).map((_, i) => i);
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
  const seen = new Map<string, number>();
  for (let vi = 0; vi < nv; vi++) {
    const k = `${Math.round(W[vi * 3] * 200)},${Math.round(W[vi * 3 + 1] * 200)},${Math.round(W[vi * 3 + 2] * 200)}`;
    const o = seen.get(k);
    if (o != null) join(vi, o); else seen.set(k, vi);
  }
  const idx = geo.index, ni = idx ? idx.count : nv;
  for (let k = 0; k + 2 < ni; k += 3) {
    const a = idx ? idx.getX(k) : k, b = idx ? idx.getX(k + 1) : k + 1, c = idx ? idx.getX(k + 2) : k + 2;
    join(a, b); join(b, c);
  }
  const groups = new Map<number, number[]>();
  for (let vi = 0; vi < nv; vi++) {
    const r = find(vi), list = groups.get(r);
    if (list) list.push(vi); else groups.set(r, [vi]);
  }
  return groups;
}

/** tt_lod.py merges the oars into the hull. Each blade is an isolated quad with a fixed inboard
 * edge and two submerged tips that rake aft and up. Use the baked, dequantized furl deltas. */
function assignTitanLodOars(geo: THREE.BufferGeometry): void {
  const { position, aFurl, aMeta, aPivot } = geo.attributes;
  for (const verts of meshComponents(geo, position.array).values()) {
    if (verts.length !== 4) continue;
    const tips = verts.filter((v) => position.getY(v) < 0 && aFurl.getX(v) < 0 && aFurl.getY(v) > 0);
    if (tips.length !== 2) continue;
    const roots = verts.filter((v) => position.getY(v) > 0 && tmpV.fromBufferAttribute(aFurl, v).lengthSq() === 0);
    if (roots.length !== 2) continue;
    const pin = tmpV.fromBufferAttribute(position, roots[0]).lerp(tmpP.fromBufferAttribute(position, roots[1]), 0.5);
    for (const v of verts) {
      aMeta.setY(v, NODE_OARS);
      aPivot.setXYZ(v, pin.x, pin.y, pin.z);
    }
  }
}

/** A square yard spar (kit frame): its slings (the mast hinge), unit axis, radius at the slings and half length. */
export interface YardLine { c: THREE.Vector3; a: THREE.Vector3; r: number; half: number }

/**
 * The square-rig yard spars of `yards` / `yard_artemon`. Gate 4: corners painted rigging (_PAINT 10: the 3-sided lifts
 * and braces that share the mesh) are not spars: a lift or brace on its own made a spurious yardarm-tip hinge that
 * hbDockedYardJitter turned the port lifts about. They inherit their yard's mast hinge (assignYardHinges).
 */
export function extractYards(gltf: GLTF): YardLine[] {
  const out: YardLine[] = [];
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh.name !== "yards" && mesh.name !== "yard_artemon")) return;
    const pos = mesh.geometry.attributes.position, nv = pos.count, mw = mesh.matrixWorld, paint = mesh.geometry.attributes._paint;
    const W = new Float32Array(nv * 3);
    for (let vi = 0; vi < nv; vi++) {
      tmpV.fromBufferAttribute(pos, vi).applyMatrix4(mw);
      W[vi * 3] = tmpV.x; W[vi * 3 + 1] = tmpV.y; W[vi * 3 + 2] = tmpV.z;
    }
    for (const comp of meshComponents(mesh.geometry, W).values()) {
      const verts = paint ? comp.filter((v) => paint.getX(v) < PAINT_RIGGING - 0.5) : comp;
      if (!verts.length) continue;
      // median y isolates the horizontal yard spar
      const ys = verts.map((v) => W[v * 3 + 1]).sort((a, b) => a - b);
      const medY = ys[ys.length >> 1];
      let cx = 0, cy = 0, cz = 0, count = 0;
      for (const v of verts) {
        if (Math.abs(W[v * 3 + 1] - medY) <= 0.35) { cx += W[v * 3]; cy += W[v * 3 + 1]; cz += W[v * 3 + 2]; count++; }
      }
      if (!count) {
        for (const v of verts) { cx += W[v * 3]; cy += W[v * 3 + 1]; cz += W[v * 3 + 2]; }
        count = verts.length;
      }
      if (!(count > 0 && cy / count > 0.25)) continue;
      const c = new THREE.Vector3(cx / count, cy / count, cz / count);
      const f = fitTube(W, verts), a = new THREE.Vector3(f.ax, f.ay, f.az);
      let half = 0, r = 0, rAll = 0;
      for (const v of verts) half = Math.max(half, Math.abs(tmpV.fromArray(W, v * 3).sub(c).dot(a)));
      for (const v of verts) {
        tmpV.fromArray(W, v * 3).sub(c);
        const t = tmpV.dot(a), rad = tmpV.addScaledVector(a, -t).length();
        rAll = Math.max(rAll, rad);
        if (Math.abs(t) <= 0.15 * half) r = Math.max(r, rad);
      }
      out.push({ c, a, r: r || rAll, half: Math.max(half, 1e-3) });
    }
  });
  return out;
}

/** Each square-rig yard's mast-hinge centroid (kit frame): the slings of its spar, never a lift's or brace's end. */
export function extractYardHinges(gltf: GLTF): THREE.Vector3[] {
  gltf.scene.updateMatrixWorld(true);
  return extractYards(gltf).map((y) => y.c);
}

/** A yard's brailed bundle (sail_cover under _heel) as the runtime gathers it: its extent along the yard (s0..s1). */
interface YardSpan { yard: YardLine; s0: number; s1: number }

function coveredYardSpan(gltf: GLTF, yards: readonly YardLine[], beam: number): YardSpan | null {
  let out: YardSpan | null = null;
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (out || !mesh.isMesh || mesh.parent?.name !== "_heel") return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const mi = mesh.morphTargetDictionary?.furl;
    const mp = mi != null ? mesh.geometry.morphAttributes.position?.[mi] : undefined;
    if (!mp || !mats.some((m) => m.name === "hb_cover")) return;
    const geo = mesh.geometry, pos = geo.attributes.position, nv = pos.count, mw = mesh.matrixWorld;
    const linear = new THREE.Matrix4().copy(mw).setPosition(0, 0, 0);
    const B = new Float32Array(nv * 3), Pf = new Float32Array(nv * 3);
    const set = new THREE.Vector3();
    for (let vi = 0; vi < nv; vi++) {
      tmpV.fromBufferAttribute(pos, vi).applyMatrix4(mw);
      B[vi * 3] = tmpV.x; B[vi * 3 + 1] = tmpV.y; B[vi * 3 + 2] = tmpV.z; set.add(tmpV);
      tmpV.fromBufferAttribute(mp, vi);
      if (!geo.morphTargetsRelative) tmpV.sub(tmpP.fromBufferAttribute(pos, vi));
      tmpV.applyMatrix4(linear);
      Pf[vi * 3] = B[vi * 3] + tmpV.x; Pf[vi * 3 + 1] = B[vi * 3 + 1] + tmpV.y; Pf[vi * 3 + 2] = B[vi * 3 + 2] + tmpV.z;
    }
    // set (furl 0), the bundle is collapsed inside its yard: the nearest yard to it is the one it hangs from
    set.divideScalar(nv || 1);
    let yard: YardLine | null = null, best = Infinity;
    for (const y of yards) {
      const d = tmpV.copy(set).sub(y.c), t = d.dot(y.a), dist = d.addScaledVector(y.a, -t).length();
      if (Math.abs(t) <= y.half * 1.1 && dist < best) { best = dist; yard = y; }
    }
    if (!yard) return;
    const adj = new Float32Array(nv * 3);
    yardBundle(nv, B, Pf, adj, new Float32Array(nv * 2), new Float32Array(nv * 2), beam);
    let s0 = Infinity, s1 = -Infinity;
    for (let vi = 0; vi < nv; vi++) {
      const t = tmpV.set(B[vi * 3] + adj[vi * 3], B[vi * 3 + 1] + adj[vi * 3 + 1], B[vi * 3 + 2] + adj[vi * 3 + 2]).sub(yard.c).dot(yard.a);
      s0 = Math.min(s0, t); s1 = Math.max(s1, t);
    }
    out = { yard, s0, s1 };
  });
  return out;
}

/** The furl morph as world deltas (furled − set). */
function furlDeltas(B: Float32Array, Pf: Float32Array): Float32Array {
  return Pf.map((p, i) => p - B[i]);
}

/**
 * Gate 4: furled square rolls seated on their yards. Each roll (a connected component of sail_main / sail_extra) goes
 * to its nearest yard. On the yard of a brailed bundle (the course, and a siparum rolled down onto it) it collapses
 * inside the spar, as the bundle itself does when set, and is gathered along the yard inside the bundle's span
 * (BUNDLE_BEAM): the bundle IS the brailed course, and the roll had floated 12-16 cm above the yard as a second bar,
 * overhanging the bundle by 0.8-3 m. Any other roll (an artemon's) lies flush on top of its spar: its underside, at
 * every station, sits inside it (no air under it). Cross-sections are kept about their own stations (bins along the
 * yard), so a GLB already seated by hb_ancient.seat_roll comes out where it was.
 */
function seatRolls(geo: THREE.BufferGeometry, B: Float32Array, Pf: Float32Array, adj: Float32Array, yards: readonly YardLine[],
  bundle: YardSpan | null): void {
  const W = B.map((b, i) => b + adj[i]);
  const c = new THREE.Vector3(), d = new THREE.Vector3(), q = new THREE.Vector3();
  for (const verts of meshComponents(geo, Pf).values()) {
    c.set(0, 0, 0);
    for (const v of verts) c.add(tmpV.fromArray(W, v * 3));
    c.divideScalar(verts.length);
    let yard: YardLine | null = null, best = Infinity;
    for (const y of yards) {
      d.copy(c).sub(y.c);
      const t = d.dot(y.a), dist = d.addScaledVector(y.a, -t).length();
      if (Math.abs(t) <= y.half * 1.1 && dist < best) { best = dist; yard = y; }
    }
    if (!yard || best > 1.5) continue;
    const a = yard.a, span = bundle?.yard === yard ? bundle : null;
    // stations along the yard: a roll's cross-section is measured about its own local centre
    const S = verts.map((v) => tmpV.fromArray(W, v * 3).sub(yard!.c).dot(a));
    let rs0 = Infinity, rs1 = -Infinity;
    for (const t of S) { rs0 = Math.min(rs0, t); rs1 = Math.max(rs1, t); }
    const len = Math.max(1e-3, rs1 - rs0), nb = 8, bin = (t: number) => Math.min(nb - 1, Math.floor(((t - rs0) / len) * nb));
    const cen = new Float32Array(nb * 3), cnt = new Float32Array(nb);
    verts.forEach((v, k) => { const b = bin(S[k]); cen[b * 3] += W[v * 3]; cen[b * 3 + 1] += W[v * 3 + 1]; cen[b * 3 + 2] += W[v * 3 + 2]; cnt[b]++; });
    for (let b = 0; b < nb; b++) if (cnt[b]) { cen[b * 3] /= cnt[b]; cen[b * 3 + 1] /= cnt[b]; cen[b * 3 + 2] /= cnt[b]; }
    const radial = (v: number, k: number) => {
      const b = bin(S[k]);
      q.fromArray(W, v * 3).sub(d.fromArray(cen, b * 3));
      return q.addScaledVector(a, -q.dot(a));
    };
    // each station's underside (its lowest corner below the station's centre): a seated roll rests it inside the spar
    const low = new Float32Array(nb);
    let rr = 0;
    verts.forEach((v, k) => { const r = radial(v, k), b = bin(S[k]); low[b] = Math.min(low[b], r.y); rr = Math.max(rr, r.length()); });
    rr = rr || 1e-3;
    // gathered inside the bundle (3 % clear of each end), centred on its own middle where it already fits
    const mid = (rs0 + rs1) / 2;
    let g = 1, to = mid;
    if (span) {
      const m = 0.03 * (span.s1 - span.s0), lo = span.s0 + m, hi = span.s1 - m;
      g = Math.min(1, Math.max(1e-3, hi - lo) / len);
      const hw = (len * g) / 2;
      to = Math.min(Math.max(mid, lo + hw), Math.max(lo + hw, hi - hw));
    }
    verts.forEach((v, k) => {
      const r = radial(v, k), t = to + (S[k] - mid) * g;
      const p = tmpP.copy(yard!.c).addScaledVector(a, t);
      if (span) p.addScaledVector(r, Math.min(1, (0.3 * yard!.r) / rr));
      else {
        const rl = yard!.r * (1 - 0.45 * Math.min(1, Math.abs(t) / yard!.half));
        p.y += 0.6 * rl - low[bin(S[k])];
        p.add(r);
      }
      adj[v * 3] = p.x - B[v * 3]; adj[v * 3 + 1] = p.y - B[v * 3 + 1]; adj[v * 3 + 2] = p.z - B[v * 3 + 2];
    });
  }
}

/** Assign each connected component of a square-rig yard/sail/cover mesh to its nearest yard mast-hinge. */
function assignYardHinges(
  geo: THREE.BufferGeometry, mw: THREE.Matrix4, linear: THREE.Matrix4,
  mp: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined, relative: boolean,
  furledWorld: Float32Array | null, hinges: readonly THREE.Vector3[],
): Float32Array {
  const pos = geo.attributes.position, nv = pos.count;
  const W = new Float32Array(nv * 3);
  if (furledWorld) {
    W.set(furledWorld);
  } else {
    for (let vi = 0; vi < nv; vi++) {
      tmpV.fromBufferAttribute(pos, vi).applyMatrix4(mw);
      let x = tmpV.x, y = tmpV.y, z = tmpV.z;
      if (mp) {
        tmpV.fromBufferAttribute(mp, vi);
        if (!relative) tmpV.sub(tmpP.fromBufferAttribute(pos, vi));
        tmpV.applyMatrix4(linear);
        x += tmpV.x; y += tmpV.y; z += tmpV.z;
      }
      W[vi * 3] = x; W[vi * 3 + 1] = y; W[vi * 3 + 2] = z;
    }
  }
  const out = new Float32Array(nv * 3);
  for (const verts of meshComponents(geo, W).values()) {
    let cx = 0, cy = 0, cz = 0;
    for (const v of verts) { cx += W[v * 3]; cy += W[v * 3 + 1]; cz += W[v * 3 + 2]; }
    cx /= verts.length; cy /= verts.length; cz /= verts.length;
    let best = hinges[0], bestD = Infinity;
    for (const h of hinges) {
      const d = (h.x - cx) ** 2 + (h.y - cy) ** 2 + (h.z - cz) ** 2;
      if (d < bestD) { bestD = d; best = h; }
    }
    for (const v of verts) { out[v * 3] = best.x; out[v * 3 + 1] = best.y; out[v * 3 + 2] = best.z; }
  }
  return out;
}

/** Slim furled artemon components (emblem-less components of square-rig `sail_main`) to ROLL_SLIM without double-crushing. */
function slimArtemonRolls(geo: THREE.BufferGeometry, B: Float32Array, Pf: Float32Array, plan: SailMeshOut | undefined): Float32Array | null {
  if (!plan) return null;
  const nv = geo.attributes.position.count;
  let anyArtemon = false;
  for (let vi = 0; vi < nv; vi++) if (plan.emb[vi * 2] < -0.5) { anyArtemon = true; break; }
  if (!anyArtemon) return null;
  const adj = new Float32Array(nv * 3);
  for (let vi = 0; vi < nv; vi++) {
    adj[vi * 3] = Pf[vi * 3] - B[vi * 3];
    adj[vi * 3 + 1] = Pf[vi * 3 + 1] - B[vi * 3 + 1];
    adj[vi * 3 + 2] = Pf[vi * 3 + 2] - B[vi * 3 + 2];
  }
  for (const verts of meshComponents(geo, Pf).values()) {
    if (!verts.every((v) => plan.emb[v * 2] < -0.5)) continue;
    const { cx, cy, cz, ax, ay, az } = fitTube(Pf, verts);
    let t0 = Infinity, t1 = -Infinity, rmax = 0;
    for (const v of verts) {
      const dx = Pf[v * 3] - cx, dy = Pf[v * 3 + 1] - cy, dz = Pf[v * 3 + 2] - cz;
      const t = dx * ax + dy * ay + dz * az;
      t0 = Math.min(t0, t); t1 = Math.max(t1, t);
      rmax = Math.max(rmax, Math.hypot(dx - ax * t, dy - ay * t, dz - az * t));
    }
    const len = Math.max(0.5, t1 - t0);
    const targetR = 0.06 * ROLL_SLIM * len;
    if (rmax <= targetR) continue;
    const k = targetR / rmax;
    for (const v of verts) {
      const dx = Pf[v * 3] - cx, dy = Pf[v * 3 + 1] - cy, dz = Pf[v * 3 + 2] - cz;
      const t = dx * ax + dy * ay + dz * az;
      const nx = cx + ax * t + (dx - ax * t) * k;
      const ny = cy + ay * t + (dy - ay * t) * k;
      const nz = cz + az * t + (dz - az * t) * k;
      adj[v * 3] = nx - B[v * 3];
      adj[v * 3 + 1] = ny - B[v * 3 + 1];
      adj[v * 3 + 2] = nz - B[v * 3 + 2];
    }
  }
  return adj;
}

/**
 * A square rig's brailed-sail bundle (sail_cover parented to _heel, braced with the yard): its axis is the yard, not
 * +x. Measured on the furled shape: the yard axis a (principal axis, horizontal, oriented +z so that u runs to the
 * viewer's right on the aft / +z face, as the boom cover's u along +x does), the bundle is squashed fore-aft
 * (BUNDLE_DEPTH) about its own middle, gathered along the yard so it stays inside the hull's beam (BUNDLE_BEAM) and let
 * down from the yard (BUNDLE_DROP) so the forward and aft faces read as a slim, flat bag, and the roundel is printed on them:
 * u along a, v head → foot, the circle as big as the bundle is deep, centred mid-yard. coverUV.y runs foot 0 → yard 1
 * (the lacing band sits under the yard).
 */
function yardBundle(nv: number, B: Float32Array, Pf: Float32Array, adj: Float32Array, uv: Float32Array, emb: Float32Array, beam: number): void {
  let cx = 0, cz = 0;
  for (let i = 0; i < nv; i++) { cx += Pf[i * 3]; cz += Pf[i * 3 + 2]; }
  cx /= nv || 1; cz /= nv || 1;
  // horizontal principal axis (2x2 covariance in x-z)
  let sxx = 0, sxz = 0, szz = 0;
  for (let i = 0; i < nv; i++) { const dx = Pf[i * 3] - cx, dz = Pf[i * 3 + 2] - cz; sxx += dx * dx; sxz += dx * dz; szz += dz * dz; }
  const th = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  let ax = Math.cos(th), az = Math.sin(th);
  if (az < 0) { ax = -ax; az = -az; }
  const fx = az, fz = -ax;                                  // across the yard (horizontal)
  let t0 = Infinity, t1 = -Infinity, lo = Infinity, hi = -Infinity;
  for (let i = 0; i < nv; i++) {
    const t = (Pf[i * 3] - cx) * ax + (Pf[i * 3 + 2] - cz) * az;
    t0 = Math.min(t0, t); t1 = Math.max(t1, t); lo = Math.min(lo, Pf[i * 3 + 1]); hi = Math.max(hi, Pf[i * 3 + 1]);
  }
  const top = hi, tm = (t0 + t1) / 2;
  // gathered along the yard: its athwartships reach (|a.z| of the half-length) within the beam
  const g = Math.min(1, (beam * 0.5 * BUNDLE_BEAM) / Math.max(1e-3, ((t1 - t0) / 2) * Math.abs(az)));
  t0 = tm + (t0 - tm) * g; t1 = tm + (t1 - tm) * g;
  lo = hi - (hi - lo) * BUNDLE_DROP;
  const h = Math.max(1e-3, hi - lo), D = Math.min(h * 1.1, (t1 - t0) * 0.9), ym = lo + 0.5 * h;
  for (let i = 0; i < nv; i++) {
    const dx = Pf[i * 3] - cx, dz = Pf[i * 3 + 2] - cz;
    const t = tm + (dx * ax + dz * az - tm) * g, f = dx * fx + dz * fz;
    const nx = cx + ax * t + fx * f * BUNDLE_DEPTH, nz = cz + az * t + fz * f * BUNDLE_DEPTH, y = top - (top - Pf[i * 3 + 1]) * BUNDLE_DROP;
    adj[i * 3] = nx - B[i * 3]; adj[i * 3 + 1] = y - B[i * 3 + 1]; adj[i * 3 + 2] = nz - B[i * 3 + 2];
    uv[i * 2] = (t - t0) / Math.max(1e-3, t1 - t0); uv[i * 2 + 1] = (y - lo) / h;
    emb[i * 2] = (t - tm) / D + 0.5; emb[i * 2 + 1] = 0.5 - (y - ym) / D;
  }
}

/** The hull's sails (hb_sail meshes, set shape in the GLB root frame) through sail-plan: emblem UVs and dye roles. */
function planHullSails(gltf: GLTF, fill?: number): Map<THREE.Mesh, SailMeshOut> {
  const meshes: THREE.Mesh[] = [];
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && (Array.isArray(m.material) ? m.material : [m.material]).some((x) => x.name === "hb_sail")) meshes.push(m);
  });
  const out = planSails(meshes.map((m) => {
    const geo = m.geometry, pos = geo.attributes.position, n = pos.count;
    const P = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { tmpV.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld); P[i * 3] = tmpV.x; P[i * 3 + 1] = tmpV.y; P[i * 3 + 2] = tmpV.z; }
    const uv1 = geo.attributes.uv1, col = geo.attributes.color;
    const U = uv1 ? new Float32Array(n * 2) : null, C = col ? new Float32Array(n * 3) : null;
    for (let i = 0; i < n; i++) {
      if (U) { U[i * 2] = uv1.getX(i); U[i * 2 + 1] = uv1.getY(i); }
      if (C) { C[i * 3] = col.getX(i); C[i * 3 + 1] = col.getY(i); C[i * 3 + 2] = col.getZ(i); }
    }
    const index = geo.index ? geo.index.array : Uint32Array.from({ length: n }, (_, i) => i);
    return { name: m.name, pos: P, index, uv1: U, color: C };
  }), fill);
  return new Map(meshes.map((m, i) => [m, out[i]]));
}

/**
 * Per vertex of an oar-bank mesh: its oar's thole pin (kit frame), the inboard end (nearest the centre line) of
 * the connected oar. Vertices are joined by the index and by shared positions (an export may split them).
 */
function oarTholes(geo: THREE.BufferGeometry, mw: THREE.Matrix4): Float32Array {
  const pos = geo.attributes.position, nv = pos.count;
  const parent = new Int32Array(nv).map((_, i) => i);
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
  const W = new Float32Array(nv * 3), seen = new Map<string, number>();
  for (let vi = 0; vi < nv; vi++) {
    tmpV.fromBufferAttribute(pos, vi).applyMatrix4(mw);
    W[vi * 3] = tmpV.x; W[vi * 3 + 1] = tmpV.y; W[vi * 3 + 2] = tmpV.z;
    const k = `${Math.round(tmpV.x * 500)},${Math.round(tmpV.y * 500)},${Math.round(tmpV.z * 500)}`;
    const o = seen.get(k);
    if (o != null) join(vi, o); else seen.set(k, vi);
  }
  const idx = geo.index;
  const ni = idx ? idx.count : nv;
  for (let k = 0; k + 2 < ni; k += 3) {
    const a = idx ? idx.getX(k) : k, b = idx ? idx.getX(k + 1) : k + 1, c = idx ? idx.getX(k + 2) : k + 2;
    join(a, b); join(b, c);
  }
  const best = new Map<number, number>();
  for (let vi = 0; vi < nv; vi++) {
    const r = find(vi), o = best.get(r);
    if (o == null || Math.abs(W[vi * 3 + 2]) < Math.abs(W[o * 3 + 2])) best.set(r, vi);
  }
  const out = new Float32Array(nv * 3);
  for (let vi = 0; vi < nv; vi++) { const t = best.get(find(vi))!; out[vi * 3] = W[t * 3]; out[vi * 3 + 1] = W[t * 3 + 1]; out[vi * 3 + 2] = W[t * 3 + 2]; }
  return out;
}

/** E27: a tube is clean when no corner lies further than this from its axis (m), nor than this share of its length. */
const TUBE_MAX_R = 0.5, TUBE_SLIM = 0.04;

interface TubeFit { cx: number; cy: number; cz: number; ax: number; ay: number; az: number }
/** Centroid and principal direction (power iteration: a tube's length dominates its girth) of corners in W. */
function fitTube(W: Float32Array, verts: readonly number[]): TubeFit {
  let cx = 0, cy = 0, cz = 0;
  for (const v of verts) { cx += W[v * 3]; cy += W[v * 3 + 1]; cz += W[v * 3 + 2]; }
  cx /= verts.length; cy /= verts.length; cz /= verts.length;
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const v of verts) {
    const dx = W[v * 3] - cx, dy = W[v * 3 + 1] - cy, dz = W[v * 3 + 2] - cz;
    xx += dx * dx; xy += dx * dy; xz += dx * dz; yy += dy * dy; yz += dy * dz; zz += dz * dz;
  }
  let ax = 0.57, ay = 0.71, az = 0.41;
  for (let it = 0; it < 24; it++) {
    const x = xx * ax + xy * ay + xz * az, y = xy * ax + yy * ay + yz * az, z = xz * ax + yz * ay + zz * az;
    const l = Math.hypot(x, y, z);
    if (l < 1e-12) break;
    ax = x / l; ay = y / l; az = z / l;
  }
  return { cx, cy, cz, ax, ay, az };
}

/**
 * E27: the wanted corners (spars, stays) of a mesh as tubes. Pieces joined by triangles (a smooth spar whole, each
 * flat face of a 3-sided rope on its own) are joined into one tube where they share a corner position AND run
 * parallel: a rope's three faces, never two ropes meeting at a masthead. A tube's axis runs through its centroid
 * along its principal direction. Per corner of a clean (long, thin) tube: its distance from the axis (m, hull frame;
 * 0 = not a clean tube corner) and its radial direction. A flat-faced rope's corners take that direction as their
 * normal (the bake), so a widened rope grows round, without opening slits between its faces (pose.ts hbRigFloor);
 * a smooth spar's normals already are radial.
 */
export function tubeRadii(geo: THREE.BufferGeometry, mw: THREE.Matrix4, want: (vi: number) => boolean): { r: Float32Array; n: Float32Array } | null {
  const pos = geo.attributes.position, nv = pos.count;
  const W = new Float32Array(nv * 3), parent = new Int32Array(nv).map((_, i) => i);
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
  const on: number[] = [];
  for (let vi = 0; vi < nv; vi++) {
    if (!want(vi)) continue;
    on.push(vi);
    tmpV.fromBufferAttribute(pos, vi).applyMatrix4(mw);
    W[vi * 3] = tmpV.x; W[vi * 3 + 1] = tmpV.y; W[vi * 3 + 2] = tmpV.z;
  }
  if (!on.length) return null;
  const idx = geo.index, ni = idx ? idx.count : nv;
  for (let k = 0; k + 2 < ni; k += 3) {
    const a = idx ? idx.getX(k) : k, b = idx ? idx.getX(k + 1) : k + 1, c = idx ? idx.getX(k + 2) : k + 2;
    if (want(a) && want(b) && want(c)) { join(a, b); join(b, c); }
  }
  const group = (): Map<number, number[]> => {
    const out = new Map<number, number[]>();
    for (const vi of on) { const root = find(vi), t = out.get(root); if (t) t.push(vi); else out.set(root, [vi]); }
    return out;
  };
  // pieces sharing a corner position join only when they run parallel (within ~0.8°): one rope's faces, never the
  // shrouds of a fan that meet at one masthead ring
  const piece = new Int32Array(nv), axisOf = new Map<number, TubeFit>();
  for (const [root, verts] of group()) { axisOf.set(root, fitTube(W, verts)); for (const v of verts) piece[v] = root; }
  const seen = new Map<string, number>();
  for (const vi of on) {
    const k = `${Math.round(W[vi * 3] * 500)},${Math.round(W[vi * 3 + 1] * 500)},${Math.round(W[vi * 3 + 2] * 500)}`;
    const o = seen.get(k);
    if (o == null) { seen.set(k, vi); continue; }
    const a = axisOf.get(piece[vi])!, b = axisOf.get(piece[o])!;
    if (Math.abs(a.ax * b.ax + a.ay * b.ay + a.az * b.az) > 0.9999) join(vi, o);
  }
  const r = new Float32Array(nv), n = new Float32Array(nv * 3);
  for (const verts of group().values()) {
    const { cx, cy, cz, ax, ay, az } = fitTube(W, verts);
    // only a clean tube (long and thin) has one axis to grow about
    let t0 = Infinity, t1 = -Infinity, rmax = 0;
    for (const v of verts) {
      const dx = W[v * 3] - cx, dy = W[v * 3 + 1] - cy, dz = W[v * 3 + 2] - cz, t = dx * ax + dy * ay + dz * az;
      t0 = Math.min(t0, t); t1 = Math.max(t1, t);
      rmax = Math.max(rmax, Math.hypot(dx - ax * t, dy - ay * t, dz - az * t));
    }
    if (rmax > Math.min(TUBE_MAX_R, TUBE_SLIM * (t1 - t0))) continue;
    for (const v of verts) {
      const dx = W[v * 3] - cx, dy = W[v * 3 + 1] - cy, dz = W[v * 3 + 2] - cz, t = dx * ax + dy * ay + dz * az;
      const rx = dx - ax * t, ry = dy - ay * t, rz = dz - az * t, rl = Math.hypot(rx, ry, rz);
      if (rl < 1e-5) continue;
      r[v] = rl; n[v * 3] = rx / rl; n[v * 3 + 1] = ry / rl; n[v * 3 + 2] = rz / rl;
    }
  }
  return { r, n };
}

/** A sail mesh's working size (m): its height or its widest horizontal reach, whichever is less. */
function sailExtent(geo: THREE.BufferGeometry, mw: THREE.Matrix4): number {
  const pos = geo.attributes.position;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let vi = 0; vi < pos.count; vi++) {
    tmpV.fromBufferAttribute(pos, vi).applyMatrix4(mw);
    x0 = Math.min(x0, tmpV.x); x1 = Math.max(x1, tmpV.x); y0 = Math.min(y0, tmpV.y); y1 = Math.max(y1, tmpV.y); z0 = Math.min(z0, tmpV.z); z1 = Math.max(z1, tmpV.z);
  }
  return Math.max(0, Math.min(y1 - y0, Math.max(x1 - x0, z1 - z0)));
}

type Color3 = [number, number, number];
type Vec3 = [number, number, number];
const vSub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vAdd = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vScale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const vDot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vCross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vLen = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const vUnit = (a: Vec3): Vec3 => { const l = vLen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const colorKey = (c: Color3): string => c.map((x) => Math.round(x * 255)).join(",");
const decodeLodPaint = (raw: number): number => raw - LOD_GROUP_PAINT * Math.min(2, Math.floor((raw + 0.5) / LOD_GROUP_PAINT));
const sameColor = (a: Color3, b: Color3): boolean => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 0.06;

/**
 * The LOD GLB's sail-cloth color: of all rig-painted (decoded _PAINT 8, including a lateen group's 108/208 offset)
 * triangles, the vertex color covering the largest total area. The LOD sails are the only wide cloth sheets painted
 * with the rig, so they out-weigh the thinner masts and spars by area on every kit hull.
 */
function lodCloth(gltf: GLTF): Color3 | null {
  gltf.scene.updateMatrixWorld(true);
  const areas = new Map<string, { area: number; color: Color3 }>();
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geo = mesh.geometry, pos = geo.attributes.position, col = geo.attributes.color, paint = geo.attributes._paint;
    if (!pos || !col || !paint) return;
    const idx = geo.index, n = idx ? idx.count : pos.count, mw = mesh.matrixWorld;
    for (let k = 0; k + 2 < n; k += 3) {
      const vi = [idx ? idx.getX(k) : k, idx ? idx.getX(k + 1) : k + 1, idx ? idx.getX(k + 2) : k + 2];
      if (vi.some((v) => Math.abs(decodeLodPaint(paint.getX(v)) - 8) > 0.5)) continue;
      const color = (v: number): Color3 => [col.getX(v), col.getY(v), col.getZ(v)];
      const c0 = color(vi[0]);
      if (!sameColor(c0, color(vi[1])) || !sameColor(c0, color(vi[2]))) continue;
      const p0 = new THREE.Vector3().fromBufferAttribute(pos, vi[0]).applyMatrix4(mw);
      const p1 = new THREE.Vector3().fromBufferAttribute(pos, vi[1]).applyMatrix4(mw);
      const p2 = new THREE.Vector3().fromBufferAttribute(pos, vi[2]).applyMatrix4(mw);
      const area = new THREE.Vector3().subVectors(p1, p0).cross(new THREE.Vector3().subVectors(p2, p0)).length() / 2;
      const key = colorKey(c0), prev = areas.get(key);
      if (prev) prev.area += area; else areas.set(key, { area, color: c0 });
    }
  });
  let best: { area: number; color: Color3 } | null = null;
  for (const entry of areas.values()) if (!best || entry.area > best.area) best = entry;
  return best && best.area > 0 ? best.color : null;
}

export interface LodMetadata { cloth: Color3 | null; emblem: EmblemFrame | null }

/**
 * LOD hulls boot without the full-hull pack, so they derive their sail cloth and main-sail roundel frame from the LOD
 * GLB itself plus the manifest's emblem centre/node metadata. The LOD main sail is the cloth component nearest the
 * manifest emblem centre; its quad gives the emblem plane axes (reads_from starboard/ahead), and the same inscribed
 * circle / class print-fill law as sail-plan.ts gives the roundel scale. This tracks the full-hull frame within a few
 * percent (the full sail's belied plane differs only slightly) while breaking the full-before-LOD boot dependency.
 */
export function deriveLodMetadata(gltf: GLTF, hull: ManifestHull): LodMetadata {
  const cloth = lodCloth(gltf);
  if (!cloth || !hull.emblem) return { cloth, emblem: null };
  gltf.scene.updateMatrixWorld(true);
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let cur = a;
    while (parent.get(cur) !== r) { const next = parent.get(cur)!; parent.set(cur, r); cur = next; }
    return r;
  };
  const join = (a: string, b: string): void => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const points = new Map<string, Vec3>();
  const triangles: Array<{ keys: [string, string, string]; pts: [Vec3, Vec3, Vec3]; area: number }> = [];
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geo = mesh.geometry, pos = geo.attributes.position, col = geo.attributes.color, paint = geo.attributes._paint;
    if (!pos || !col || !paint) return;
    const idx = geo.index, n = idx ? idx.count : pos.count, mw = mesh.matrixWorld;
    for (let k = 0; k + 2 < n; k += 3) {
      const vi = [idx ? idx.getX(k) : k, idx ? idx.getX(k + 1) : k + 1, idx ? idx.getX(k + 2) : k + 2];
      if (vi.some((v) => Math.abs(decodeLodPaint(paint.getX(v)) - 8) > 0.5)) continue;
      const colors = vi.map((v): Color3 => [col.getX(v), col.getY(v), col.getZ(v)]);
      if (!colors.every((c) => sameColor(c, cloth))) continue;
      const keys = vi.map((v) => {
        const p = new THREE.Vector3().fromBufferAttribute(pos, v).applyMatrix4(mw);
        const key = `${Math.round(p.x * 200)},${Math.round(p.y * 200)},${Math.round(p.z * 200)}`;
        if (!points.has(key)) { points.set(key, [p.x, p.y, p.z]); parent.set(key, key); }
        return key;
      }) as [string, string, string];
      join(keys[0], keys[1]); join(keys[1], keys[2]);
      const p0 = points.get(keys[0])!, p1 = points.get(keys[1])!, p2 = points.get(keys[2])!;
      triangles.push({ keys, pts: [p0, p1, p2], area: vLen(vCross(vSub(p1, p0), vSub(p2, p0))) / 2 });
    }
  });
  if (!triangles.length) return { cloth, emblem: null };
  const comps = new Map<string, { area: number; keys: Set<string>; tris: Array<[Vec3, Vec3, Vec3]> }>();
  for (const t of triangles) {
    const root = find(t.keys[0]);
    let c = comps.get(root);
    if (!c) { c = { area: 0, keys: new Set(), tris: [] }; comps.set(root, c); }
    c.area += t.area; c.tris.push(t.pts);
    for (const key of t.keys) c.keys.add(key);
  }
  const centre: Vec3 = hull.emblem.centre_m;
  const target = new THREE.Vector3(centre[0], centre[1], centre[2]), va = new THREE.Vector3(), vb = new THREE.Vector3();
  const vc = new THREE.Vector3(), cp = new THREE.Vector3(), tri = new THREE.Triangle();
  let main: { area: number; keys: Set<string>; tris: Array<[Vec3, Vec3, Vec3]> } | null = null, bestDist = Infinity;
  for (const c of comps.values()) {
    let dist = Infinity;
    for (const [a, b, q] of c.tris) {
      va.set(a[0], a[1], a[2]); vb.set(b[0], b[1], b[2]); vc.set(q[0], q[1], q[2]);
      tri.set(va, vb, vc); tri.closestPointToPoint(target, cp);
      dist = Math.min(dist, cp.distanceTo(target));
    }
    if (dist < bestDist - 1e-6 || (Math.abs(dist - bestDist) <= 1e-6 && c.area > (main?.area ?? 0))) { bestDist = dist; main = c; }
  }
  if (!main) return { cloth, emblem: null };
  const pts = [...main.keys].map((key) => points.get(key)!);
  if (pts.length < 4) return { cloth, emblem: null };
  let du: Vec3, dv: Vec3;
  if (hull.emblem.reads_from === "starboard") {
    const byY = pts.slice().sort((a, b) => a[1] - b[1]);
    const [T, C] = byY[0][0] > byY[1][0] ? [byY[0], byY[1]] : [byY[1], byY[0]];
    du = vUnit(vSub(T, C));
    const th = pts.filter((p) => p !== T && p !== C).sort((a, b) => b[0] - a[0])[0];
    const d = vSub(th, T);
    const up = vUnit(vSub(d, vScale(du, vDot(d, du))));
    dv = vScale(up, -1);
  } else {
    const byY = pts.slice().sort((a, b) => a[1] - b[1]);
    const [b0, b1] = byY;
    const [u0, u1] = b0[2] > b1[2] ? [b0, b1] : [b1, b0];
    du = vUnit(vSub(u1, u0));
    const topMid = vScale(vAdd(byY[byY.length - 1], byY[byY.length - 2]), 0.5);
    const botMid = vScale(vAdd(b0, b1), 0.5);
    const d = vSub(botMid, topMid);
    dv = vUnit(vSub(d, vScale(du, vDot(d, du))));
  }
  const circle = inscribedCircle(hull2d(pts.map((p) => [vDot(p, du), vDot(p, dv)] as [number, number])));
  if (!circle || !(circle.r > 0)) return { cloth, emblem: null };
  const reading: Vec3 = hull.emblem.reads_from === "starboard" ? [0, 0, 1] : [1, 0, 0];
  const wind = Math.sign(vDot(reading, vCross(du, dv))) || -1;
  return {
    cloth,
    emblem: { du, dv, cx: circle.x, cy: circle.y, D: (circle.r * printFill(hull.class)) / LOGO_R, wind },
  };
}

function hullAnchors(h: ManifestHull): Pick<HullVariant, "bowCleat" | "sternCleat" | "masthead" | "sternLantern"> {
  const anchor = (name: string, fb: [number, number, number]) => nodeOrigin(h.nodes, name) ?? new THREE.Vector3(...fb);
  const sternCleat = anchor("stern_cleat", [-h.loa_m * 0.42, 1, 0]);
  return {
    bowCleat: anchor("bow_cleat", [h.loa_m * 0.42, 1, 0]),
    sternCleat,
    masthead: anchor("masthead_light", [0, h.loa_m, 0]),
    sternLantern: nodeOrigin(h.nodes, "stern_lantern") ?? sternCleat.clone().add(new THREE.Vector3(0, 0.9, 0)),
  };
}

async function releaseSource(assets: AssetStore, url: string): Promise<void> {
  const release = (assets as Partial<Pick<AssetStore, "releaseGltf">>).releaseGltf;
  if (release) await release.call(assets, url);
}

function variantFor(h: ManifestHull, full: THREE.BufferGeometry | null, lod: THREE.BufferGeometry | null, top: number): HullVariant {
  return {
    id: h.id, family: h.family, cls: h.class, loa: h.loa_m, beam: h.beam_m, full, lod,
    ...hullAnchors(h), top, oars: h.nodes.some((n) => n.name === "oars"),
  };
}

/** Load the manifest, the eager LOD hull pack and the shared props; full hulls stay deferred (null). */
export async function loadKitLod(assets: AssetStore, preparation?: PreparationService): Promise<Kit> {
  const manifest = await assets.json<KitManifest>(`${KIT_BASE}manifest.json`);
  const owned = new Set<THREE.BufferGeometry>();
  const bake = async (work: () => THREE.BufferGeometry) => {
    const geometry = preparation ? await preparation.submit(work, { signal: assets.signal }) : work();
    owned.add(geometry);
    return geometry;
  };
  // Wait for sibling bakes before cleanup, including when source release fails.
  const collect = async <T>(jobs: Promise<T>[]) => {
    const results = await Promise.allSettled(jobs);
    return results.map((result) => {
      if (result.status === "rejected") {
        for (const geometry of owned) geometry.dispose();
        throw result.reason;
      }
      return result.value;
    });
  };
  const hullEntries = await collect(manifest.hulls.map(async (h) => {
    const isLod = !!h.lod;
    const url = KIT_BASE + (h.lod ?? h.file);
    const gltf = await assets.gltf(url);
    try {
      const geometry = await bake(() => {
        const meta = isLod ? deriveLodMetadata(gltf, h) : null;
        return bakeGltf(gltf, h.nodes, {
          lod: isLod, loa: h.loa_m, beam: h.beam_m, fill: printFill(h.class),
          cloth: meta?.cloth ?? null, emblem: meta?.emblem ?? null,
        });
      });
      const top = geometry.boundingBox?.max.y ?? hullAnchors(h).masthead.y;
      return [h.id, variantFor(h, isLod ? null : geometry, isLod ? geometry : null, top)] as const;
    } finally { await releaseSource(assets, url); }
  }));
  const propEntries = await collect(manifest.props.filter((p) => p.id !== "dinghy").map(async (p) => {
    const url = KIT_BASE + p.file;
    const gltf = await assets.gltf(url);
    try {
      const geometry = await bake(() => bakeGltf(gltf, p.nodes));
      return [p.id, { geometry, loa: p.loa_m ?? 2, nodes: p.nodes }] as const;
    } finally { await releaseSource(assets, url); }
  }));
  return { manifest, hulls: new Map(hullEntries), props: new Map(propEntries) };
}

export interface LoadedFullHull { geometry: THREE.BufferGeometry; top: number }

/** Bake the deferred full hulls (kit-full.pack) one hull at a time, ready to replace the LOD placeholders. */
export async function loadKitFull(assets: AssetStore, kit: Kit, preparation?: PreparationService, current = () => true): Promise<Map<string, LoadedFullHull>> {
  const pending = kit.manifest.hulls.filter((h) => kit.hulls.has(h.id) && !kit.hulls.get(h.id)!.full);
  const out = new Map<string, LoadedFullHull>();
  const background = { signal: assets.signal, priority: "background" as const };
  const submit = <T>(work: () => T): Promise<T> => preparation
    ? preparation.submit(work, background) : Promise.resolve().then(work);
  try {
    // One hull at a time: starting all 34 full GLBs together floods the parse queue and GPU upload frontier.
    for (const h of pending) {
      const url = KIT_BASE + h.file;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!current()) throw new DOMException("Fleet disposed", "AbortError");
        try {
          const gltf = await submit(() => assets.gltf(url));
          try {
            if (!current()) throw new DOMException("Fleet disposed", "AbortError");
            const geometry = await submit(() => bakeGltf(gltf, h.nodes, { loa: h.loa_m, beam: h.beam_m, fill: printFill(h.class) }));
            out.set(h.id, { geometry, top: geometry.boundingBox?.max.y ?? 0 });
          } finally { await releaseSource(assets, url); }
          break;
        } catch (error) {
          if (!current() || assets.signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
          if (out.has(h.id) || attempt === 1) {
            console.warn("[harbour] full hull upgrade incomplete", h.id, error);
            break;
          }
        }
      }
    }
    return out;
  } catch (error) {
    for (const loaded of out.values()) loaded.geometry.dispose();
    throw error;
  }
}

/** Load the manifest and every GLB it lists, in parallel (legacy whole-kit helper; runtime boots via loadKitLod). */
export async function loadKit(assets: AssetStore, preparation?: PreparationService): Promise<Kit> {
  const manifest = await assets.json<KitManifest>(`${KIT_BASE}manifest.json`);
  const bake = <T>(work: () => T): Promise<T> => preparation
    ? preparation.submit(work, { signal: assets.signal }) : Promise.resolve().then(work);
  const hullEntries = await Promise.all(manifest.hulls.map(async (h) => {
    const fullUrl = KIT_BASE + h.file, lodUrl = h.lod ? KIT_BASE + h.lod : null;
    const [full, lod] = await Promise.all([
      assets.gltf(fullUrl),
      lodUrl ? assets.gltf(lodUrl).catch(() => null) : Promise.resolve(null),
    ]);
    try {
      const fg = await bake(() => bakeGltf(full, h.nodes, { loa: h.loa_m, beam: h.beam_m, fill: printFill(h.class) }));
      let lg: THREE.BufferGeometry | null = null;
      try {
        if (lod) {
          lg = await bake(() => bakeGltf(lod, h.nodes, {
            lod: true, loa: h.loa_m, cloth: fg.userData.cloth as Color3 | null, emblem: fg.userData.emblem as EmblemFrame | null,
          }));
        }
      } catch (error) { fg.dispose(); throw error; }
      return [h.id, variantFor(h, fg, lg, fg.boundingBox!.max.y)] as const;
    } finally {
      await releaseSource(assets, fullUrl);
      if (lodUrl) await releaseSource(assets, lodUrl);
    }
  }));
  const propEntries = await Promise.all(manifest.props.filter((p) => p.id !== "dinghy").map(async (p) => {
    const url = KIT_BASE + p.file;
    const gltf = await assets.gltf(url);
    try {
      const geometry = await bake(() => bakeGltf(gltf, p.nodes));
      return [p.id, { geometry, loa: p.loa_m ?? 2, nodes: p.nodes }] as const;
    } finally { await releaseSource(assets, url); }
  }));
  return { manifest, hulls: new Map(hullEntries), props: new Map(propEntries) };
}

export interface WreckItem {
  id: string;
  loa: number;
  sits: "sand" | "water";
  /** Baked with its epitaph post (nameboard + lantern), and without it (the memorial's own wrecks). */
  full: THREE.BufferGeometry;
  bare: THREE.BufferGeometry | null;
  /** The lantern centre in the item frame (glTF, origin = ground under it), if it has one. */
  light: THREE.Vector3 | null;
}

/** Reject stale metadata before adding any deferred geometry to the live reserved batch. */
export function validateWreckCapacity(item: ManifestWreckItem, full: THREE.BufferGeometry, bare: THREE.BufferGeometry | null): void {
  for (const [geometry, capacity] of [[full, item.capacity?.full], [bare, item.capacity?.bare]] as const) {
    if (!geometry && !capacity) continue;
    if (!geometry || !capacity || geometry.attributes.position.count !== capacity.vertices || geometry.index?.count !== capacity.indices) {
      throw new Error(`Wreck capacity mismatch: ${item.id}`);
    }
  }
}

/** The wreck kit v2 (manifest `wreck_kit`): the wrecks, the memorial furniture and the cove's props. */
export async function loadWreckKit(assets: AssetStore, manifest: KitManifest, ids: ReadonlySet<string>, preparation?: PreparationService): Promise<Map<string, WreckItem>> {
  const out = new Map<string, WreckItem>();
  const items = (manifest.wreck_kit?.items ?? []).filter((it) => ids.has(it.id));
  const loaded = await Promise.allSettled(items.map(async (it) => {
    const url = KIT_BASE + it.file;
    const g = await assets.gltf(url);
    try {
      g.scene.updateMatrixWorld(true);
      // an epitaph's lantern; a cove building's own lamp (the warden's hut, the lifeboat station)
      const lightObj = g.scene.getObjectByName("epitaph_light") ?? g.scene.getObjectByName("lamp_light");
      const light = lightObj ? lightObj.getWorldPosition(new THREE.Vector3()) : null;
      const hasPost = it.nodes.some((n) => n.name === "epitaph") && it.kind === "wreck";
      const bake = (bare = false) => bakeGltf(g, it.nodes, { wreck: true, loa: it.loa_m ?? 2, ...(bare ? { skip: new Set(["epitaph"]) } : {}) });
      const full = preparation ? await preparation.submit(() => bake(), { signal: assets.signal }) : bake();
      let bare: THREE.BufferGeometry | null = null;
      try { if (hasPost) bare = preparation ? await preparation.submit(() => bake(true), { signal: assets.signal }) : bake(true); }
      catch (error) { full.dispose(); throw error; }
      const item: WreckItem = {
        id: it.id, loa: it.loa_m ?? 2, sits: it.sits === "water" ? "water" : "sand", light,
        full, bare,
      };
      try { validateWreckCapacity(it, item.full, item.bare); }
      catch (error) { item.full.dispose(); item.bare?.dispose(); throw error; }
      out.set(it.id, item);
    } finally { await releaseSource(assets, url); }
  }));
  const failed = loaded.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") {
    for (const item of out.values()) { item.full.dispose(); item.bare?.dispose(); }
    throw failed.reason;
  }
  return out;
}
