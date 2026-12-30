import { altitudeAt, type CameraPreset, type CameraRig } from "../engine/camera-rig";
import type { CameraAltitudeKnot, HarbourLayout } from "../layout/types";
import { fitPresetToAspect, footPoints, heroPoints, waterlineRail } from "../layout/framing";

export interface ScreenRect { left: number; top: number; right: number; bottom: number }
export interface SubjectBounds { center: [number, number, number]; radius: number }

/** Bounds for a selected pier or sea area, including its full footprint. */
export function footprintBounds(points: readonly [number, number][], top: number): SubjectBounds | null {
  if (!points.length) return null;
  const xs = points.map((p) => p[0]), zs = points.map((p) => p[1]);
  const left = Math.min(...xs), right = Math.max(...xs), near = Math.min(...zs), far = Math.max(...zs);
  return { center: [(left + right) / 2, top / 2, (near + far) / 2], radius: Math.hypot((right - left) / 2, top / 2, (far - near) / 2) };
}

/** Largest uninterrupted rectangle beside the measured sheets, inset by the reading margin. */
export function usableSpace(width: number, height: number, overlays: ScreenRect[], padding = 24): ScreenRect {
  let free: ScreenRect[] = [{ left: 0, top: 0, right: width, bottom: height }];
  for (const o of overlays) free = free.flatMap((r) => {
    if (o.right <= r.left || o.left >= r.right || o.bottom <= r.top || o.top >= r.bottom) return [r];
    return [{ ...r, right: Math.max(r.left, o.left) }, { ...r, left: Math.min(r.right, o.right) },
      { ...r, bottom: Math.max(r.top, o.top) }, { ...r, top: Math.min(r.bottom, o.bottom) }];
  });
  const r = free.reduce((a, b) => (a.right - a.left) * (a.bottom - a.top) >= (b.right - b.left) * (b.bottom - b.top) ? a : b);
  const px = Math.min(padding, (r.right - r.left) / 4), py = Math.min(padding, (r.bottom - r.top) / 4);
  return { left: r.left + px, right: r.right - px, top: r.top + py, bottom: r.bottom - py };
}

/**
 * A sphere fits even at the near edge, including a tall landmark's lantern. `maxDistance` caps how far the fit may
 * stand back (the subject is then centred in the free area at that distance, its rim allowed past the edge).
 */
export function frameSubject(subject: SubjectBounds, space: ScreenRect, width: number, height: number, pose: CameraPreset, maxDistance = Infinity): CameraPreset {
  const tan = Math.tan(pose.fovDeg * Math.PI / 360);
  const half = Math.min(space.right - space.left, space.bottom - space.top) / 2;
  const offsetX = width / 2 - (space.left + space.right) / 2, offsetY = (space.top + space.bottom) / 2 - height / 2;
  const offAxis = 1 + 2 * Math.max(Math.abs(offsetX), Math.abs(offsetY)) * tan / height;
  const fit = subject.radius + subject.radius * offAxis * height / (2 * Math.max(1, half) * tan);
  const distance = Math.max(pose.distance, Math.min(fit, maxDistance));
  const perPx = 2 * distance * tan / height;
  const dx = offsetX * perPx;
  const dy = offsetY * perPx;
  const yaw = pose.yawDeg * Math.PI / 180, pitch = pose.pitchDeg * Math.PI / 180;
  const [x, y, z] = subject.center;
  return { ...pose, distance, target: [x + Math.cos(yaw) * dx - Math.sin(yaw) * Math.sin(pitch) * dy,
    y + Math.cos(pitch) * dy, z - Math.sin(yaw) * dx - Math.cos(yaw) * Math.sin(pitch) * dy] };
}

/**
 * Frame a subject so the landing sits ON the altitude curve: pitch and field of view are the curve's at the final
 * distance (never a Waterline −17° or an Atlas 58° copied onto a close-up). The fit can only push the camera out,
 * and the curve's fov changes with the distance, so a few fixed-point steps settle both. Without knots (v1/v2) the
 * base pose's own pitch and fov stand, as before.
 */
export function onCurvePose(
  subject: SubjectBounds, space: ScreenRect, width: number, height: number,
  base: { distance: number; yawDeg: number; pitchDeg: number; fovDeg: number },
  knots: readonly CameraAltitudeKnot[] | null | undefined, range: { min: number; max: number },
  /** A per-kind soft tilt δ above the curve (degrees; curve rigs only): the rig keeps it until the next zoom eases it. */
  tiltDeg = 0,
): CameraPreset {
  const clamp = (d: number) => Math.min(range.max, Math.max(range.min, d));
  const tilt = knots?.length ? tiltDeg : 0;
  const at = (d: number) => {
    const a = knots?.length ? altitudeAt(knots, d) : { pitchDeg: base.pitchDeg, fovDeg: base.fovDeg };
    return { pitchDeg: a.pitchDeg + tilt, fovDeg: a.fovDeg };
  };
  // the fit itself is capped at the range's far end, so the subject is centred for the distance actually flown
  const fit = (d: number) => frameSubject(subject, space, width, height, { target: subject.center, distance: d, yawDeg: base.yawDeg, ...pick(at(d)) }, range.max);
  let d = clamp(base.distance);
  let pose = fit(d);
  for (let i = 0; i < 4 && knots?.length && Math.abs(clamp(pose.distance) - d) > 0.25; i++) {
    d = clamp(pose.distance);
    pose = fit(d);
  }
  d = clamp(pose.distance);
  return { ...pose, distance: d, ...pick(at(d)) };
}
const pick = (a: { pitchDeg: number; fovDeg: number }) => ({ pitchDeg: a.pitchDeg, fovDeg: a.fovDeg });

/** The yaw `want` (radians) as the nearest turn to `from` (shortest arc), so a landing never spins the long way. */
export function shortestYaw(from: number, want: number): number {
  const tau = 2 * Math.PI;
  return want + Math.round((from - want) / tau) * tau;
}

export type CameraView = "passage" | "heart" | "atlas" | "overview" | "waterline";

/** Bind directly to the preset buttons. Legacy layouts can lack a waterline pose. */
export function moveToView(rig: CameraRig, layout: HarbourLayout, view: CameraView, reducedMotion = false): boolean {
  const presets = layout.camera.presets;
  const p = view === "waterline" ? presets.waterline : view === "atlas" || view === "overview"
    ? presets.atlas ?? presets.overview : presets.passage ?? presets.heart;
  if (!p) return false;
  if (view === "waterline" && layout.version === 3 && typeof rig.enterWaterlineRail === "function") {
    const rail = waterlineRail(layout);
    if (rail) { rig.enterWaterlineRail(rail, { reducedMotion }); return true; }
  }
  const pose = fitPresetToAspect(p, rig.camera.aspect, heroPoints(layout), footPoints(layout));
  if (layout.version === 3 && rig.atlasMix > 0.5 && (view === "heart" || view === "passage")) {
    const [x,y,z] = pose.target;
    rig.glideTo(pose, { reducedMotion, arc: [x - 32, y + 12, z + 24] });
  } else rig.glideTo(pose, { reducedMotion });
  return true;
}
