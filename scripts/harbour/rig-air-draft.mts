/**
 * Gate 4 guard: no kit hull's TRUE rigged peak may stand above the air draft the bridge planner gives her class.
 *
 * The planner (src/harbour/sim/bridges.ts hullProfile) does not see a hull's rig: an ordinary hull clears a span by
 * the TALLEST measured masthead of her class (src/harbour/sim/hull-air-drafts.json masthead_m, Titans excluded), a
 * Titan by her own. masthead_m records the mast truck (masthead_light), and on a lateen rig (akatos, lembos, myoparo)
 * the slanted yard's peak stands 1.2-2.3 m ABOVE that truck: those hulls are safe only because a square-rigged class
 * peer's masthead is taller still. This check measures every hull's real peak (set and furled shapes, full and LOD;
 * a boom group's swing is about the vertical, so it never raises it) and fails the build when an edit to ANY hull
 * of a class (a lower peer masthead, a taller lateen yard) would let a rig stand above the class's bridge clearance.
 * Run by build-asset-registry.mjs (every build) and src/harbour/fleet/variants.test.ts.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

export interface AirDraftRow { id: string; class: string; loa_m: number; masthead_m: number }
interface KitHull { id: string; class: string; family: string; file: string; lod?: string }
export interface RigPeakRow { id: string; peak: number; envelope: number }

/** Highest point (m above the waterline, hull frame) of a kit GLB over its set and furled ("furl" morph) shapes. */
export async function rigPeak(bytes: Uint8Array): Promise<number> {
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    .parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, "");
  gltf.scene.updateMatrixWorld(true);
  const v = new THREE.Vector3(), d = new THREE.Vector3();
  let peak = -Infinity;
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const pos = m.geometry.attributes.position, fi = m.morphTargetDictionary?.furl;
    const mp = fi != null ? m.geometry.morphAttributes.position?.[fi] : undefined;
    for (let i = 0; i < pos.count; i++) {
      peak = Math.max(peak, v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).y);
      if (!mp) continue;
      d.fromBufferAttribute(mp, i);
      if (!m.geometry.morphTargetsRelative) d.sub(v.fromBufferAttribute(pos, i));
      peak = Math.max(peak, v.fromBufferAttribute(pos, i).add(d).applyMatrix4(m.matrixWorld).y);
    }
    m.geometry.dispose();
  });
  return peak;
}

/** The air draft the bridge planner uses for a hull's class (ordinary: the class's tallest masthead; Titan: her own). */
export function classAirDraft(rows: readonly AirDraftRow[], hull: { id: string; class: string }): number {
  const own = rows.find((r) => r.id === hull.id);
  if (!own) throw new Error(`hull-air-drafts.json has no row for kit hull ${hull.id}`);
  if (hull.id.startsWith("titan_")) return own.masthead_m;
  return Math.max(...rows.filter((r) => r.class === hull.class && !r.id.startsWith("titan_")).map((r) => r.masthead_m));
}

/** Throws (naming every offender) when a kit hull's rig stands above its class's air draft; returns the rows. */
export async function assertRigAirDrafts(root: string, airDrafts?: readonly AirDraftRow[]): Promise<RigPeakRow[]> {
  const kit = JSON.parse(await readFile(resolve(root, "public/harbour/kit/manifest.json"), "utf8")) as { hulls: KitHull[] };
  const rows = airDrafts ?? JSON.parse(await readFile(resolve(root, "src/harbour/sim/hull-air-drafts.json"), "utf8")) as AirDraftRow[];
  const out: RigPeakRow[] = [];
  for (const h of kit.hulls) {
    const envelope = classAirDraft(rows, h);
    let peak = -Infinity;
    for (const file of [h.file, h.lod].filter((f): f is string => !!f)) {
      peak = Math.max(peak, await rigPeak(await readFile(resolve(root, "public/harbour/kit", file))));
    }
    out.push({ id: h.id, peak, envelope });
  }
  const over = out.filter((r) => r.peak > r.envelope + 1e-3);
  if (over.length) {
    throw new Error(`Rig above its class's bridge air draft: ${over.map((r) => `${r.id} peak ${r.peak.toFixed(3)} m > ${r.envelope.toFixed(3)} m`).join("; ")}`);
  }
  return out;
}
