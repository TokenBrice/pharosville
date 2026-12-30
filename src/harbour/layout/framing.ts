import * as THREE from "three";
import type { CameraPreset, WaterlineRailSpec } from "../engine/camera-rig";
import type { HarbourLayout, Vec2, Vec3 } from "./types";

/**
 * Aspect-aware framing: the layout's camera presets are composed for ~16:10 and refitted to every window by
 * fitArchipelago, which cranes the camera so the hero composition stays inside the frame, and fits the Floating Atlas
 * to every island. The horizon, disc and portrait stack come from compositionGuide.
 */
/** Every n-th coast vertex is enough to find the island's foot. */
const FOOT_STRIDE = 4;

/** The hero composition's anchor points, from the layout. */
export function heroPoints(layout: HarbourLayout): Vec3[] {
  // The enclosing square contains every point of the 44 m Shoals disc even in perspective.
  const [x,,z] = layout.landmarks.find(l => l.id === "pharos")?.position ?? [-108, 26, -86];
  const [sx,,sz] = layout.landmarks.find(l => l.id === "shoals")?.position ?? [-235, 0, -180];
  const pts: Vec3[] = [[x, layout.seaLevel, z], [x, 110, z], [-8, 0, -50], [-92, 9, 105], [76, 11, 42]];
  for (const dx of [-44, 44]) for (const dz of [-44, 44]) pts.push([sx+dx, layout.seaLevel, sz+dz]);
  return Object.assign(pts, { archipelago: layout });
}

/**
 * The island's coast and its harbour basins (x, 0, z), whose docked fleets are part of the subject (open water beyond
 * them is not). The archipelago fit does not read them; callers still pass them to fitPresetToAspect.
 */
export function footPoints(layout: HarbourLayout): Vec3[] {
  const pts: Vec3[] = [];
  const coast = layout.island?.coast ?? [];
  for (let i = 0; i < coast.length; i += FOOT_STRIDE) pts.push([coast[i][0], 0, coast[i][1]]);
  for (const zone of layout.seaZones ?? []) if (zone.kind === "harbour") for (const [x, z] of zone.polygon) pts.push([x, 0, z]);
  return pts;
}

const cam = new THREE.PerspectiveCamera();
const v = new THREE.Vector3();

function place(p: CameraPreset, aspect: number): void {
  const yaw = THREE.MathUtils.degToRad(p.yawDeg), pitch = THREE.MathUtils.degToRad(p.pitchDeg);
  cam.fov = p.fovDeg; cam.aspect = aspect; cam.near = 1; cam.far = 20000;
  cam.updateProjectionMatrix();
  cam.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch))
    .multiplyScalar(p.distance).add(v.set(...p.target));
  cam.lookAt(v.set(...p.target));
  cam.updateMatrixWorld(true);
}

/** NDC bounds of `pts` seen from preset `p` at `aspect`. */
function bounds(p: CameraPreset, aspect: number, pts: readonly Vec3[]): { x0: number; x1: number; y0: number; y1: number } {
  place(p, aspect);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const q of pts) {
    v.set(q[0], q[1], q[2]).project(cam);
    x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
  }
  return { x0, x1, y0, y1 };
}

/**
 * The preset refitted for `aspect` (see the module note). `pts` must come from heroPoints, which carries the layout the
 * fit reads; any other point list leaves the preset as it is.
 */
export function fitPresetToAspect(p: CameraPreset, aspect: number, pts: readonly Vec3[], _foot?: readonly Vec3[]): CameraPreset {
  const layout = (pts as readonly Vec3[] & { archipelago?: HarbourLayout }).archipelago;
  return layout && aspect > 0 ? fitArchipelago(p, aspect, pts, layout) : p;
}

/** Normalized screen coordinates shared with the painted backdrop. */
export function compositionGuide(aspect: number) {
  return aspect < 1
    ? { mode: "kakemono", pitchOffsetDeg: 6, horizon: 0.22, waterStart: 0.4, peak: 0.16, disc: 0.08 } as const
    : { mode: "byobu", pitchOffsetDeg: 0, horizon: 0.232, waterStart: 0.4, peak: 0.16, disc: 0.08 } as const;
}

/** Project the portrait stack in viewport fractions so the sky can follow the actual lamp. */
export function kakemonoStack(camera: THREE.PerspectiveCamera, lamp: Vec3) {
  if (camera.aspect >= 1) return null;
  const guide = compositionGuide(camera.aspect);
  camera.updateMatrixWorld();
  const projected = new THREE.Vector3(...lamp).project(camera);
  const x = (1 + projected.x) / 2;
  return {
    horizon: guide.horizon, waterStart: guide.waterStart,
    disc: { x, y: guide.disc }, twinPeak: { x, y: guide.peak },
    lamp: { x, y: (1 - projected.y) / 2 },
  };
}

function fitArchipelago(p: CameraPreset, aspect: number, pts: readonly Vec3[], layout: HarbourLayout): CameraPreset {
  const { pitchOffsetDeg } = compositionGuide(aspect);
  const q: CameraPreset = {
    ...p, target: [...p.target], pitchDeg: p.pitchDeg + pitchOffsetDeg,
    composition: { pitchOffsetDeg, camera: layout.camera, seaLevel: layout.seaLevel, semanticDistance: p.distance },
  };
  // Waterline deliberately frames only the arch.
  if (p.distance < 200) return q;
  if (p.pitchDeg >= 45) {
    // The Floating Atlas: every island fitted and centred, no horizon. Without islands, back up to keep the width.
    const outline = archipelagoOutline(layout);
    if (outline.length >= 3) return fitAtlas(q, aspect, outline);
    q.distance *= Math.max(1, 1.2 / aspect);
    return q;
  }
  // Each point gives an interval for a screen-parallel crane shift. Intersect all
  // intervals, choosing the smallest change from the authored target that fits.
  place(q, aspect);
  const points = pts.map(point => new THREE.Vector3(...point).applyMatrix4(cam.matrixWorldInverse));
  const tan = Math.tan(THREE.MathUtils.degToRad(q.fovDeg) / 2);
  const top = aspect < 1 ? 0.48 : 0.76;
  let left = -Infinity, right = Infinity, low = -Infinity, high = Infinity;
  for (const point of points) {
    left = Math.max(left, point.x + point.z * tan * aspect * 0.8);
    right = Math.min(right, point.x - point.z * tan * aspect * 0.8);
    low = Math.max(low, point.y + point.z * tan * top);
    high = Math.min(high, point.y - point.z * tan * 0.76);
  }
  const extra = Math.max(0, (left-right)/(1.6*aspect*tan), (low-high)/((top+0.76)*tan));
  const dx = THREE.MathUtils.clamp(0, left-extra*tan*aspect*0.8, right+extra*tan*aspect*0.8);
  const dy = THREE.MathUtils.clamp(0, low-extra*tan*top, high+extra*tan*0.76);
  const shift = new THREE.Vector3(dx, dy, 0).applyQuaternion(cam.quaternion);
  q.target = shift.add(new THREE.Vector3(...q.target)).toArray();
  q.distance += extra;
  return q;
}

// ------------------------------------------------------------------------------------------ the Floating Atlas

/** The Atlas looks down on the chart at this pitch (at least): the horizon and the world's edge leave the frame. */
export const ATLAS_PITCH_DEG = 64;
/**
 * Share of the frame (NDC half-extent) the archipelago's outline fills, on its binding axis: 0.85 keeps the outermost
 * islands (Tron, Base, Arbitrum) clear of the suyari scroll margins at the top and bottom of the Atlas.
 */
export const ATLAS_FILL = 0.85;
/** Every n-th land vertex is enough to bound an island. */
const OUTLINE_STRIDE = 2;

/** The v3 islands' land outlines at the waterline, plus each island's crest (x, z at its maxElevation). */
export function archipelagoOutline(layout: HarbourLayout): Vec3[] {
  const pts: Vec3[] = [];
  const sea = layout.seaLevel ?? 0;
  for (const island of layout.islands ?? []) {
    for (const poly of island.land) {
      const outer: readonly Vec2[] = poly.outer;
      for (let i = 0; i < outer.length; i += OUTLINE_STRIDE) pts.push([outer[i][0], sea, outer[i][1]]);
    }
    pts.push([island.center[0], sea + island.maxElevation, island.center[1]]);
  }
  return pts;
}

/** Ground centroid (x, z) of the outline's bounding box: where the Atlas starts its fit. */
export function archipelagoCentre(outline: readonly Vec3[]): Vec2 {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, , z] of outline) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return [(x0 + x1) / 2, (z0 + z1) / 2];
}

/**
 * The Floating Atlas: pitch at least ATLAS_PITCH_DEG (the horizon leaves the frame), yaw as authored (north up), the
 * target moved so the islands' projected outline is centred in the frame, and the distance chosen so the outline
 * fills ATLAS_FILL of the frame on its binding axis. The composition keeps the authored distance as its semantic
 * distance, so the fitted Atlas stays the far end of the zoom.
 */
function fitAtlas(q: CameraPreset, aspect: number, outline: readonly Vec3[]): CameraPreset {
  const pitchDeg = Math.max(q.pitchDeg, ATLAS_PITCH_DEG);
  const [cx, cz] = archipelagoCentre(outline);
  const yaw = THREE.MathUtils.degToRad(q.yawDeg), pitch = THREE.MathUtils.degToRad(pitchDeg);
  const tan = Math.tan(THREE.MathUtils.degToRad(q.fovDeg) / 2);
  // right (screen x) and forward (screen y, on the ground) directions at this yaw
  const rx = Math.cos(yaw), rz = -Math.sin(yaw), fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const at = (d: number): { pose: CameraPreset; extent: number } => {
    const pose: CameraPreset = { ...q, pitchDeg, distance: d, target: [cx, q.target[1], cz] };
    let b = bounds(pose, aspect, outline);
    for (let i = 0; i < 6; i++) {
      // centre the projected outline: screen x moves the target along screen-right, screen y along the ground forward
      const sx = ((b.x0 + b.x1) / 2) * d * tan * aspect, sy = ((b.y0 + b.y1) / 2) * d * tan / Math.max(0.2, Math.sin(pitch));
      if (Math.abs(sx) < 1e-3 && Math.abs(sy) < 1e-3) break;
      pose.target = [pose.target[0] + rx * sx + fx * sy, pose.target[1], pose.target[2] + rz * sx + fz * sy];
      b = bounds(pose, aspect, outline);
    }
    return { pose, extent: Math.max(Math.abs(b.x0), Math.abs(b.x1), Math.abs(b.y0), Math.abs(b.y1)) };
  };
  let lo = q.distance * 0.3, hi = q.distance * 4;
  // a tall narrow window (600 × 2160) needs more room than any landscape one
  while (at(hi).extent > ATLAS_FILL && hi < q.distance * 16) hi *= 2;
  if (at(hi).extent > ATLAS_FILL) return at(hi).pose;
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid).extent <= ATLAS_FILL) hi = mid; else lo = mid;
  }
  const out = at(hi).pose;
  out.distance = Math.round(out.distance);
  out.target = out.target.map((v) => Math.round(v * 10) / 10) as Vec3;
  return out;
}

// ------------------------------------------------------------------------------------------ the Waterline rail

/**
 * The skiff's-eye rail under the Grand Heptastadion: from the Waterline framing's own eye, in through the central
 * arch (low over the water, far under its 26 m+ soffit) and out into the Red Passage beyond. At s = 0 the rail's look,
 * lens and hand-off distance are the Waterline preset's, so entering from it and leaving to FREE are seamless.
 */
export function waterlineRail(layout: HarbourLayout): WaterlineRailSpec | null {
  const p = layout.camera.presets.waterline;
  const bridge = layout.bridges?.find((b) => b.id === "bridge-heptastadion") ?? layout.bridges?.find((b) => b.spans.length > 0);
  const span = bridge?.spans[0];
  if (!p || !bridge || !span) return null;
  const yaw = THREE.MathUtils.degToRad(p.yawDeg), pitch = THREE.MathUtils.degToRad(p.pitchDeg);
  const eye: Vec3 = [
    p.target[0] + Math.sin(yaw) * Math.cos(pitch) * p.distance,
    p.target[1] + Math.sin(pitch) * p.distance,
    p.target[2] + Math.cos(yaw) * Math.cos(pitch) * p.distance,
  ];
  const ax = bridge.b[0] - bridge.a[0], az = bridge.b[1] - bridge.a[1], len = Math.hypot(ax, az) || 1;
  const ux = ax / len, uz = az / len, along = (span.startM + span.endM) / 2;
  const mx = bridge.a[0] + ux * along, mz = bridge.a[1] + uz * along;
  // the arch's normal on the eye's side
  let nx = -uz, nz = ux;
  if ((eye[0] - mx) * nx + (eye[2] - mz) * nz < 0) { nx = -nx; nz = -nz; }
  const sea = layout.seaLevel ?? 0, low = sea + 5.5;
  const at = (k: number, y: number): Vec3 => [mx + nx * k, y, mz + nz * k];
  return {
    points: [eye, at(12, Math.max(low, (eye[1] + low) / 2)), at(0, low), at(-45, low), at(-95, sea + 5)],
    fovDeg: p.fovDeg, handoffDistance: p.distance, lookYawDeg: p.yawDeg, lookPitchDeg: p.pitchDeg,
  };
}
