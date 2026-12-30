import * as THREE from "three";
import type { CameraAltitudeKnot } from "../layout/types";

const rad = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;
const TAU = 2 * Math.PI;

/** Van Wijk–Nuij zoom/pan trade-off (≈ √2 is the paper's user-study optimum; 1.3 rises a little less). */
export const VWN_RHO = 1.3;

/** Wrap an angle into [−π, π). */
export const wrapAngle = (a: number): number => a - TAU * Math.floor((a + Math.PI) / TAU);
/** Signed shortest turn from `from` to `to` (radians, within ±π). */
export const shortestArc = (from: number, to: number): number => wrapAngle(to - from);

/** Minimum-jerk (quintic) ease: zero velocity and acceleration at both ends. */
export const minJerk = (u: number): number => {
  const t = Math.min(1, Math.max(0, u));
  return t * t * t * (10 + t * (6 * t - 15));
};

/** Glide time (s) for a hop of `travel` metres: short moves stay brisk, long ones take their time. */
export const glideSeconds = (travel: number): number => Math.min(2.4, Math.max(0.9, 0.9 + 0.0018 * travel));

/** Crane lift for a hop: none up to ~250 m, rising to a 12 % stand-off on the longest flights. */
export const craneLift = (travel: number): number => 0.12 * THREE.MathUtils.smoothstep(travel, 250, 700);

/** Ground travel plus zoom change (m): how far a glide "feels". */
export const glideTravel = (ax: number, az: number, ad: number, bx: number, bz: number, bd: number): number =>
  Math.hypot(bx - ax, bz - az, bd - ad);

/** Flight time (s) for a Van Wijk–Nuij path of length S: T = clamp(0.8 + 0.45·S, 1.1, 2.6). */
export const flightSeconds = (S: number): number => Math.min(2.6, Math.max(1.1, 0.8 + 0.45 * S));

/**
 * P2-C Pharos-sightline flights: a long flight (past FLIGHT_SWING_M[0] of ground travel, fully by [1]) spends up to
 * FLIGHT_SWING_K of its turn along the swoop itself instead of spinning in its first 40 %, so it swings round past the
 * Pharos at altitude rather than turning early toward empty water.
 */
export const FLIGHT_SWING_M: readonly [number, number] = [250, 700];
export const FLIGHT_SWING_K = 0.6;
/** The share of a flight's turn done at time share tau (e: the eased path progress) for a flight `sep` m long. */
export function flightYawShare(tau: number, e: number, sep: number): number {
  const early = 0.8 * minJerk(tau / 0.4) + 0.2 * e;
  const w = FLIGHT_SWING_K * THREE.MathUtils.smoothstep(sep, FLIGHT_SWING_M[0], FLIGHT_SWING_M[1]);
  return early + (minJerk(e) - early) * w;
}

export interface GlideOptions {
  /** Duration override (ms); default grows with travel (glideSeconds). */
  ms?: number;
  /** Mid-flight distance bump as a share (0.12 = 12 % further out); default craneLift(travel). Negative pushes in. */
  lift?: number;
  reducedMotion?: boolean;
  /** World-space quadratic Bézier control point for the shoulder sweep. */
  arc?: [number, number, number];
}

export interface FlyOptions {
  /** Duration override (ms); default flightSeconds(S). */
  ms?: number;
  reducedMotion?: boolean;
  /** Zoom/pan trade-off; default VWN_RHO. */
  rho?: number;
}

/**
 * The glide pose at time share u ∈ [0, 1]: the ground target eases on the minimum-jerk curve, the
 * distance eases in log space (a zoom reads evenly) and is lifted by `lift`·sin²(πu), which is itself
 * zero-velocity at both ends, so the crane rises and settles without a kink.
 */
export function glidePose(
  from: { x: number; y: number; z: number; d: number }, to: { x: number; y: number; z: number; d: number },
  u: number, lift: number, out: { x: number; y: number; z: number; d: number },
): typeof out {
  const s = minJerk(u);
  out.x = from.x + (to.x - from.x) * s;
  out.y = from.y + (to.y - from.y) * s;
  out.z = from.z + (to.z - from.z) * s;
  const bump = Math.sin(Math.PI * Math.min(1, Math.max(0, u))) ** 2;
  out.d = Math.exp(Math.log(from.d) + (Math.log(to.d) - Math.log(from.d)) * s) * (1 + lift * bump);
  return out;
}

/** A Van Wijk–Nuij optimal zoom-and-pan path: ground travel u(s) and visible width w(s) for s ∈ [0, S]. */
export interface ZoomPanPath {
  readonly S: number;
  /** `frac` (default s / S) carries the eased share for a degenerate (S = 0) path. */
  at(s: number, out: { u: number; w: number }, frac?: number): { u: number; w: number };
}

/**
 * Van Wijk & Nuij (2003), "Smooth and efficient zooming and panning": from visible width w0 to w1 over a ground
 * separation u1, the path that minimises perceived travel. Long hops rise (w grows) to show where they are going,
 * then descend; a short or pure zoom is the exponential zoom.
 */
export function vanWijkPath(w0: number, w1: number, u1: number, rho = VWN_RHO): ZoomPanPath {
  const r2 = rho * rho;
  if (!(u1 > 1e-3 * Math.max(w0, w1))) {
    const k = Math.log(w1 / w0), S = Math.abs(k) / rho;
    return {
      S,
      at: (s, out, frac) => {
        const f = Math.min(1, Math.max(0, frac ?? (S > 0 ? s / S : 1)));
        out.u = u1 * f; out.w = w0 * Math.exp(k * f);
        return out;
      },
    };
  }
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * u1 * u1) / (2 * w0 * r2 * u1);
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * u1 * u1) / (2 * w1 * r2 * u1);
  // r = ln(−b + √(b² + 1)) = asinh(−b), stable for large |b|
  const r0 = Math.asinh(-b0), r1 = Math.asinh(-b1);
  const S = (r1 - r0) / rho, c0 = Math.cosh(r0), s0 = Math.sinh(r0);
  return {
    S,
    at: (s, out) => {
      const r = rho * s + r0;
      out.u = (w0 / r2) * (c0 * Math.tanh(r) - s0);
      out.w = (w0 * c0) / Math.cosh(r);
      return out;
    },
  };
}

/** Critically damped spring step (exact for any dt): x chases `goal` with angular frequency ω, no overshoot. */
export function criticalSpring(state: { x: number; v: number }, goal: number, omega: number, dt: number): void {
  const e = state.x - goal, temp = (state.v + omega * e) * dt, ex = Math.exp(-omega * dt);
  state.v = (state.v - omega * temp) * ex;
  state.x = goal + (e + temp) * ex;
}

/** Uniform Catmull–Rom through `points` at s ∈ [0, 1] (equal parameter per segment). */
export function catmullRom(points: ReadonlyArray<readonly [number, number, number]>, s: number, out = new THREE.Vector3()): THREE.Vector3 {
  const n = points.length - 1;
  if (n < 1) { const p = points[0]; return p ? out.set(p[0], p[1], p[2]) : out.set(0, 0, 0); }
  const f = clamp(s, 0, 1) * n, i = Math.min(n - 1, Math.floor(f)), t = f - i;
  const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(n, i + 2)];
  const c = (k: 0 | 1 | 2) => 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t
    + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t * t * t);
  return out.set(c(0), c(1), c(2));
}

/** Shape-preserving cubic Hermite interpolation. Harmonic tangents vanish at extrema. */
export function altitudeAt(knots: readonly CameraAltitudeKnot[], distance: number) {
  if (!knots.length) throw new RangeError("Missing altitude knots");
  const last = knots.length - 1;
  let i = 0;
  while (i < last && distance > knots[i + 1].distance) i++;
  if (i === last || distance <= knots[0].distance) return { ...knots[i] };
  const width = (j: number) => Math.log(knots[j + 1].distance / knots[j].distance);
  const h = width(i), t = Math.log(distance / knots[i].distance) / h;
  function sample(key: "pitchDeg" | "fovDeg") {
    const slope = (j: number) => (knots[j + 1][key] - knots[j][key]) / width(j);
    const tangent = (j: number) => {
      if (j === 0 || j === last) return slope(j === 0 ? 0 : j - 1);
      const a = slope(j - 1), b = slope(j);
      return a * b <= 0 ? 0 : 2 * a * b / (a + b);
    };
    return THREE.MathUtils.lerp(knots[i][key], knots[i + 1][key], t * t * (3 - 2 * t))
      + h * t * (1 - t) * ((1 - t) * tangent(i) - t * tangent(i + 1));
  }
  return { distance, pitchDeg: sample("pitchDeg"), fovDeg: sample("fovDeg") };
}

/**
 * The sea-plane point under a viewport pixel (px from the centre, `height` px tall), as an x/z offset from the pose's
 * own target, for a camera at (pitch, yaw, distance, lens) looking at a target `targetY` high; null toward the sky (or
 * under 4° of pitch, where the ground ray grazes the horizon).
 */
export function screenGroundOffset(
  x: number, y: number, height: number, pitch: number, yaw: number, d: number, targetY: number, fovDeg: number, seaLevel: number,
  out: { x: number; z: number } = { x: 0, z: 0 },
): { x: number; z: number } | null {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const sy = Math.sin(yaw), cy = Math.cos(yaw);
  const scale = 2 * Math.tan(rad(fovDeg) / 2) / (height > 0 ? height : 1);
  const down = sp + y * scale * cp;
  if (pitch < rad(4) || down < 0.01) return null;
  const t = (targetY - seaLevel + d * sp) / down;
  if (!Number.isFinite(t) || t <= 0) return null;
  const right = x * scale * t, back = d * cp - t * (cp - y * scale * sp);
  out.x = cy * right + sy * back;
  out.z = cy * back - sy * right;
  return out;
}
