import * as THREE from "three";
import type { CameraPreset, WaterlineRailSpec } from "../engine/camera-rig";
import type { HarbourLayout, Vec2, Vec3 } from "./types";

/**
 * Aspect-aware framing for squarer and portrait screens (unfolded foldables, tablets).
 *
 * The layout's camera presets are composed for ~16:10. Narrower than FIT_BELOW_ASPECT the preset is
 * refitted so the hero composition (the Pharos with its statue, the harbour mouth, the Customs House,
 * the Mint and the Shoals) keeps the horizontal room it has at FIT_BELOW_ASPECT: the camera backs off along its
 * own line of sight and, the narrower the screen, the more the hero is centred. At or above
 * FIT_BELOW_ASPECT the preset is returned untouched, so the 16:10 framing never changes, and the fit
 * is continuous at the threshold.
 *
 * D12 (portrait composition). With the 3D mainland retired (E02) the far land is the sky card's painted ridges,
 * which the sky keeps just under a quarter of the way down the frame and always beyond the island: the horizon composes
 * itself at every aspect, pan and zoom. What the fit owns is the frame's foot. Given the island's foot outline
 * (footPoints), a framing that would leave open sea under the island and its harbours comes in along its line of
 * sight, never past the hero's margin, until they reach the bottom edge: squarer screens frame the island's
 * height and crop its lobes instead of floating it in empty water. Yaw, pitch and lens stay the preset's own.
 */
export const FIT_BELOW_ASPECT = 1.4;
/** Fully centred at or below this aspect (squarer than ~6:5: unfolded foldables, portrait tablets). */
const CENTRE_AT_ASPECT = 1.2;
/** Centred, the hero keeps this much of the half-width (NDC) clear of the edges. */
const MARGIN_X = 0.7;
/** The Pharos stands ≈100 m to its statue. */
const PHAROS_HEIGHT = 100;
/** Every n-th coast vertex is enough to find the island's foot. */
const FOOT_STRIDE = 4;

/** The hero composition's anchor points, from the layout. */
export function heroPoints(layout: HarbourLayout): Vec3[] {
  if (layout.version === 3) {
    // The enclosing square contains every point of the 44 m Shoals disc even in perspective.
    const [x,,z] = layout.landmarks.find(l => l.id === "pharos")?.position ?? [-108, 26, -86];
    const [sx,,sz] = layout.landmarks.find(l => l.id === "shoals")?.position ?? [-235, 0, -180];
    const pts: Vec3[] = [[x, layout.seaLevel, z], [x, 110, z], [-8, 0, -50], [-92, 9, 105], [76, 11, 42]];
    for (const dx of [-44, 44]) for (const dz of [-44, 44]) pts.push([sx+dx, layout.seaLevel, sz+dz]);
    return Object.assign(pts, { archipelago: layout });
  }
  const lm = (id: string) => layout.landmarks.find((l) => l.id === id)?.position;
  const civic = (layout as { civic?: Array<{ kind: string; position: Vec3 }> }).civic ?? [];
  const pts: Vec3[] = [];
  const pharos = lm("pharos"), mouth = lm("breakwater"), customs = lm("customs-house");
  const mint = civic.find((c) => c.kind === "mint")?.position;
  if (pharos) pts.push([pharos[0], pharos[1], pharos[2]], [pharos[0], pharos[1] + PHAROS_HEIGHT, pharos[2]]);
  if (mouth) pts.push([mouth[0], mouth[1], mouth[2]]);
  if (pharos && mouth) pts.push([(pharos[0] + mouth[0]) / 2, 0, (pharos[2] + mouth[2]) / 2]);
  if (customs) pts.push([customs[0], customs[1] + 20, customs[2]]);
  if (mint) pts.push([mint[0], mint[1] + 12, mint[2]]);
  const reef = lm("shoals");
  if (reef) pts.push([...reef]);
  return pts;
}

/**
 * D12: what should reach the frame's foot (x, 0, z): the island's coast and its harbour basins, whose docked
 * fleets are part of the subject (open water beyond them is not).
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

/** Lowest NDC y among the points inside the frame's width (+Infinity when none is): below -1 the foot is held. */
export function footLevel(p: CameraPreset, aspect: number, foot: readonly Vec3[]): number {
  place(p, aspect);
  let y0 = Infinity;
  for (const q of foot) {
    v.set(q[0], q[1], q[2]).project(cam);
    if (v.z < 1 && Math.abs(v.x) <= 1) y0 = Math.min(y0, v.y);
  }
  return y0;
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
 * The preset refitted for `aspect` (see the module note); the preset itself when no fit is needed. `foot`
 * (footPoints) adds D12's foot constraint; without it only the hero is fitted.
 */
export function fitPresetToAspect(p: CameraPreset, aspect: number, pts: readonly Vec3[], foot: readonly Vec3[] = []): CameraPreset {
  const layout = (pts as readonly Vec3[] & { archipelago?: HarbourLayout }).archipelago;
  if (layout && aspect > 0) return fitArchipelago(p, aspect, pts, layout);
  if (!(aspect > 0) || aspect >= FIT_BELOW_ASPECT || pts.length < 2) return p;
  const ref = bounds(p, FIT_BELOW_ASPECT, pts);
  const centre = THREE.MathUtils.clamp((FIT_BELOW_ASPECT - aspect) / (FIT_BELOW_ASPECT - CENTRE_AT_ASPECT), 0, 1);
  // the hero's horizontal room at the threshold, eased toward a margin as it is centred
  const refX = Math.max(Math.abs(ref.x0), Math.abs(ref.x1));
  // For the closer landing the reef and Mint sit on the margins. The overview retains
  // the original tighter limit so its lower coast stays in the frame.
  const framed = refX > MARGIN_X ? 0.87 : refX;
  const roomX = refX + (framed - refX) * centre;
  const roomY = Math.max(0.9, Math.abs(ref.y0), Math.abs(ref.y1));
  const yaw = THREE.MathUtils.degToRad(p.yawDeg);
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(p.fovDeg) / 2);

  // at distance d: shift the target along screen-right toward the hero's centre, then measure
  const at = (d: number): { preset: CameraPreset; fits: boolean } => {
    const q: CameraPreset = { ...p, target: [...p.target], distance: d };
    for (let i = 0; i < 3; i++) {
      const b = bounds(q, aspect, pts);
      const shift = centre * ((b.x0 + b.x1) / 2) * d * tanHalf * aspect;
      q.target = [q.target[0] + Math.cos(yaw) * shift, q.target[1], q.target[2] - Math.sin(yaw) * shift];
    }
    const b = bounds(q, aspect, pts);
    return { preset: q, fits: Math.max(Math.abs(b.x0), Math.abs(b.x1)) <= roomX + 1e-3 && Math.max(Math.abs(b.y0), Math.abs(b.y1)) <= roomY + 1e-3 };
  };

  const near = at(p.distance);
  let out: CameraPreset;
  if (near.fits) out = near.preset;
  else {
    let lo = p.distance, hi = p.distance * 3;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (at(mid).fits) hi = mid; else lo = mid;
    }
    out = at(hi).preset;
    out.distance = Math.round(out.distance);
  }
  if (!foot.length || centre <= 0 || footLevel(out, aspect, foot) <= -1) return out;

  // D12: open sea under the island. Come in, but never past the hero's margin (its room, at least MARGIN_X)...
  const marginX = Math.max(roomX, MARGIN_X);
  const inMargin = (d: number): boolean => {
    const b = bounds(at(d).preset, aspect, pts);
    return Math.max(Math.abs(b.x0), Math.abs(b.x1)) <= marginX + 1e-3 && Math.max(Math.abs(b.y0), Math.abs(b.y1)) <= roomY + 1e-3;
  };
  let lo = out.distance * 0.5, hi = out.distance;
  if (!inMargin(lo)) {
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inMargin(mid)) hi = mid; else lo = mid;
    }
    lo = hi;
  }
  // ...and stand as far back as still holds the foot (or at that margin when nothing nearer does)
  let d = lo;
  if (footLevel(at(lo).preset, aspect, foot) <= -1) {
    let held = lo, open = out.distance;
    for (let i = 0; i < 24; i++) {
      const mid = (held + open) / 2;
      if (footLevel(at(mid).preset, aspect, foot) <= -1) held = mid; else open = mid;
    }
    d = held;
  }
  if (d >= out.distance - 0.5) return out; // the hero's margin already binds: nothing nearer is allowed
  // eased in with the centring, so the fit stays continuous at FIT_BELOW_ASPECT
  const fitted = at(out.distance + (d - out.distance) * centre).preset;
  fitted.distance = Math.round(fitted.distance);
  return fitted;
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
