import type { Vector3 } from "three";
import { segmentOccludedByBVH, type OcclusionBVH } from "../engine/bvh";
import type { EngineContext } from "../engine/types";
import type { GroundLike } from "./services";

/** Height-field march only for a screen/ray hit candidate; keep visible mast tips accessible. */
export function terrainOccludes(ground: GroundLike | null, eye: Vector3, x: number, y: number, z: number): boolean {
  if (!ground) return false;
  let dx = eye.x - x, dy = eye.y - y, dz = eye.z - z;
  const len = Math.hypot(dx, dy, dz);
  dx /= len; dy /= len; dz /= len;
  if (dy <= 0 || !Number.isFinite(dy)) return false;
  const step = 1 / Math.max(1e-4, Math.hypot(dx, dz));
  const end = Math.min(len, (80 - y) / dy);
  for (let t = step * 2; t < end; t += step) {
    if (ground.heightAt(x + dx * t, z + dz * t) > y + dy * t + 0.3) return true;
  }
  return false;
}

/** A solid within this distance of the tested point never hides it (the hull's own berth, a deck it lies on). */
export const PICK_OCCLUSION_TOLERANCE = 0.05;

/**
 * What can hide a point from the camera: the exact archipelago triangle BVH (terrain, crags, bridge piers
 * and the arch deck, roofs: rays pass cleanly beneath an open arch) when the world provides one, else the
 * legacy island height field.
 */
export interface OcclusionSources {
  occlusion?: OcclusionBVH | null | undefined;
  ground?: GroundLike | null | undefined;
}

export function occlusionSources(ctx: EngineContext): OcclusionSources {
  const occlusion = ctx.services.get("occlusion");
  return { occlusion: occlusion && occlusion.triangleCount > 0 ? occlusion : null, ground: ctx.services.get("ground") ?? null };
}

/** Exact eye→point segment test against the BVH (5 cm tolerance), or the height-field march without one. */
export function isPointOccluded(src: OcclusionSources, eye: Vector3, x: number, y: number, z: number, tolerance = PICK_OCCLUSION_TOLERANCE): boolean {
  const bvh = src.occlusion;
  if (bvh && bvh.triangleCount > 0) return segmentOccludedByBVH(bvh, eye.x, eye.y, eye.z, x, y, z, tolerance);
  return terrainOccludes(src.ground ?? null, eye, x, y, z);
}

/** Heights (above the waterline) of a vessel's three visibility samples: hull body, sail centre, masthead. */
export function vesselSampleHeights(deckY: number, mastAboveDeck: number, out: Float64Array = new Float64Array(3)): Float64Array {
  out[0] = Math.max(0.6, deckY * 0.6);
  out[1] = deckY + mastAboveDeck * 0.5;
  out[2] = deckY + mastAboveDeck;
  return out;
}

/**
 * Which of a vessel's samples the camera sees (bit 0 hull body, 1 sail centre, 2 masthead); 0 = hidden.
 * Exact against the BVH: a hull behind a cliff or a pier is hidden, one seen through the open arch is
 * not, and a mast tip over a ridge still counts.
 */
export function vesselVisibility(src: OcclusionSources, eye: Vector3, x: number, z: number, deckY: number, mastAboveDeck: number, tolerance = PICK_OCCLUSION_TOLERANCE): number {
  const h = vesselSampleHeights(deckY, mastAboveDeck, SAMPLE);
  let bits = 0;
  for (let k = 0; k < 3; k++) if (!isPointOccluded(src, eye, x, h[k], z, tolerance)) bits |= 1 << k;
  return bits;
}
const SAMPLE = new Float64Array(3);
