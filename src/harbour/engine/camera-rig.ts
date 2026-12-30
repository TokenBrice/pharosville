import * as THREE from "three";
import type { CameraAltitudeKnot, LayoutCamera } from "../layout/types";
import {
  pointInsideOcclusionBVH, raycastOcclusionBVH, sphereIntersectsOcclusionBVH, sweepSphereOcclusionBVH, type OcclusionBVH,
} from "./bvh";

const rad = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;
const TAU = 2 * Math.PI;

export interface CameraPreset {
  composition?: { camera: LayoutCamera; seaLevel: number; semanticDistance: number; pitchOffsetDeg: number };
  target: [number, number, number]; distance: number; fovDeg: number; pitchDeg: number; yawDeg: number;
}

/**
 * The camera director's modes. One rig owns the camera; at most one of these drives it at a time:
 *  - free:  glued pan, cursor-anchored zoom, orbit and tilt about the point under the pointer;
 *  - fly:   a planned Van Wijk–Nuij swoop (or a legacy glide); any input takes over where it stands;
 *  - focus: free input about a subject: orbit pivots on it, zoom is clamped about its fit, a long pan lets go;
 *  - chase: a spring-damped three-quarter stern chase of a moving subject; orbit and zoom keep the chase;
 *  - rail:  the Waterline skiff's-eye rail under the Heptastadion; zooming out past its start hands off to free;
 *  - watch: an outside automation (the Eight Views) is steering;
 *  - still: reduced motion: every flight is a cut, no momentum, no idle orbit.
 */
export type CameraMode = "free" | "fly" | "focus" | "chase" | "rail" | "watch" | "still";

/** Soft user tilt δ on top of the altitude curve: pitch = f(d) + δ (RMB vertical drag, PgUp/PgDn). */
export const TILT_MIN = rad(-6);
export const TILT_MAX = rad(20);
/** δ decays on zoom: δ · exp(−|Δ ln d| / TILT_DECAY). */
export const TILT_DECAY = 0.35;
/** No single input moves the pitch goal further than this (a wheel notch, a key press, a tilt step). */
export const MAX_PITCH_STEP = rad(3);
/** ... nor the lens further than this many degrees. */
export const MAX_FOV_STEP_DEG = 3;
/** The camera eye lifts its pitch by at most this much for low obstacles; climbs further only to clear tall stone at the eye. */
export const COLLISION_LIFT_MAX = rad(15);
const EYE_ESCAPE_LIFT_MAX = rad(35);
const LIFT_STEP = rad(2.5);
/** Hard minimum clearance (m) the camera eye keeps from solid terrain, buildings and bridge masonry. */
const EYE_CLEARANCE_RADIUS = 3.5;
/** Soft anticipatory radius (m) that starts smooth pitch lift before the eye touches stone. */
const EYE_LIFT_CUSHION = 7.0;
/** The soft stone cushion about an eye on a `dist` boom, inside which the collision lift starts (metres). */
const liftCushion = (dist: number): number => Math.min(EYE_LIFT_CUSHION, Math.max(EYE_CLEARANCE_RADIUS, dist * 0.12));
/** Extra cushion (m) required before lowering collision pitch lift, preventing boundary chatter. */
const EYE_HYSTERESIS_RADIUS = 8.5;
/** Metres the retracting boom may lag its swept-safe length (inside the eye clearance radius) while it eases in. */
const RETRACT_SLACK = 2.5;
/** The drawn eye never sinks lower than this above the sea (m): a render-only pitch floor, like the collision lift. */
export const EYE_ABOVE_SEA = 2.5;
/** Van Wijk–Nuij zoom/pan trade-off (≈ √2 is the paper's user-study optimum; 1.3 rises a little less). */
export const VWN_RHO = 1.3;
/** Spring-damped chase: pivot ω (1/s), heading ω (1/s), look-ahead (s), three-quarter stern bearing, idle orbit. */
export const CHASE_OMEGA = 3;
export const CHASE_HEADING_OMEGA = 0.8;
export const CHASE_LOOKAHEAD = 0.6;
export const CHASE_BEARING = rad(150);
export const CHASE_IDLE_ORBIT = rad(2);
export const CHASE_DISTANCE: readonly [number, number] = [40, 400];
/**
 * P2-C phase-aware chase grammar, eased on the heading spring (never a cut): under sail the three-quarter stern view
 * with the full look-ahead; casting off, a little more abeam (the quay she leaves stays in frame) and half the
 * look-ahead; berthed, a touch further astern with none.
 */
export type ChasePhase = "sailing" | "casting-off" | "berthed";
export const CHASE_PHASE_FRAME: Readonly<Record<ChasePhase, { bearing: number; ahead: number }>> = {
  sailing: { bearing: 0, ahead: 1 },
  "casting-off": { bearing: rad(-20), ahead: 0.5 },
  berthed: { bearing: rad(15), ahead: 0 },
};
/**
 * P2-C occlusion shoulder: when stone stands between the eye and the chased hull, the chase eases this far round
 * (whichever side clears, keeping its side) at CHASE_SHOULDER_OMEGA, checked every CHASE_SHOULDER_CHECK_S; never under
 * reduced motion.
 */
export const CHASE_SHOULDER = rad(14);
export const CHASE_SHOULDER_OMEGA = 1.2;
export const CHASE_SHOULDER_CHECK_S = 0.25;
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
/** Waterline rail look-around limits (yaw about the rail heading; pitch, rig convention: negative looks up). */
export const RAIL_LOOK_YAW = rad(60);
export const RAIL_PITCH_MIN = rad(-25);
export const RAIL_PITCH_MAX = rad(12);
/** Rail travel (share of the rail) per unit of ln zoom factor. */
export const RAIL_ZOOM_GAIN = 0.8;
/** Rail exit: the free pivot stands at least this far down the look (m), and this far short of the stone it meets. */
const RAIL_PIVOT_MIN = 12;
const RAIL_PIVOT_STANDOFF = 4;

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

/** One sample of the chased subject (world metres, m/s; heading: bow along (sin h, 0, cos h)). */
export interface ChaseSample {
  x: number; y: number; z: number; vx: number; vz: number; heading: number; berthed: boolean;
  /** P2-C her voyage phase (CHASE_PHASE_FRAME); absent reads as berthed or sailing from `berthed`. */
  phase?: ChasePhase;
}

/**
 * A focus subject: the orbit pivot, the pan leash (0.6 × radius) and the zoom-in clamp (0.4 × fitDistance, or
 * `minDistance` for an area the visitor zooms into, such as a harbour); zooming out past 3 × fitDistance lets it go.
 */
export interface FocusSubject { center: [number, number, number]; radius: number; fitDistance: number; minDistance?: number }

/**
 * The authored Waterline rail: the eye moves along a Catmull–Rom spline under the Heptastadion. At s = 0 the rail's
 * look (yaw, pitch, lens) equals the Waterline framing, whose target sits `handoffDistance` along the line of sight.
 */
export interface WaterlineRailSpec {
  points: ReadonlyArray<readonly [number, number, number]>;
  fovDeg: number;
  handoffDistance: number;
  /** Absolute look at s = 0 (rig convention, degrees); default along the rail heading, level. */
  lookYawDeg?: number;
  lookPitchDeg?: number;
}

interface Angles { yaw: number; pitch: number; fov: number }
interface Glide {
  from: Angles & { x: number; y: number; z: number; d: number };
  to: { x: number; y: number; z: number; d: number };
  t: number; dur: number; lift: number; arc: GlideOptions["arc"];
}
interface Flight {
  t: number; dur: number; path: ZoomPanPath;
  x0: number; z0: number; ux: number; uz: number; y0: number; y1: number;
  k0: number; k1: number; dCap: number; dKnee: number;
  yaw0: number; dyaw: number; sep: number;
  curved: boolean;
  tilt0: number; tilt1: number; bias0: number; bias1: number;
  pitch0: number; pitch1: number; fov0: number; fov1: number;
  lift: Float64Array | null;
}
interface FlightPose { x: number; y: number; z: number; d: number; yaw: number; pitch: number; fov: number }
interface Anchor { ax: number; az: number; x: number; y: number; h: number }
interface Spring { x: number; v: number }
interface ChaseState {
  source: () => ChaseSample | null;
  px: Spring; pz: Spring; yaw: Spring; y: number; orbit: number;
  /** P2-C phase framing (bearing offset, look-ahead share) and the occlusion shoulder, each eased. */
  bearing: Spring; ahead: number; shoulder: Spring; shoulderGoal: number; check: number;
}
/** The entry from the drawn eye (ex, ey, ez) to s = 0, bowed by `arc` (metres at mid-path) round any stone between them. */
interface RailBlend { ex: number; ey: number; ez: number; yaw: number; pitch: number; fov: number; t: number; dur: number; arc: readonly [number, number, number] }
/** Furthest ground a cursor may hold or orbit about, in boom lengths from the target. */
const GROUND_ANCHOR_REACH = 1.5;
/** Rail entry arcs tried, straight first: how far the path rises, then swings to either side (metres). */
const RAIL_ENTRY_RISES = [0, 12, 25, 45, 75, 120] as const;
const RAIL_ENTRY_SWINGS = [0, 30, -30, 70, -70] as const;
/** Collision samples along an entry path (metres); under the eye's clearance radius, so no wall fits between two. */
const RAIL_ENTRY_STEP = 2;
interface RailState {
  spec: WaterlineRailSpec;
  s: number; sGoal: number;
  lookYaw: number; lookPitch: number; goalLookYaw: number; goalLookPitch: number;
  blend: RailBlend | null;
}

export class CameraRig {
  readonly target = new THREE.Vector3();
  distance = 720;
  pitch = THREE.MathUtils.degToRad(35);
  yaw = THREE.MathUtils.degToRad(45);
  minDistance = 90;
  maxDistance = 900;
  /** Ground-plane pan bounds (x,z). */
  bounds = new THREE.Box2(new THREE.Vector2(-600, -600), new THREE.Vector2(600, 600));
  /** STILL: under reduced motion every flight is a cut and the chase never idles round a berthed hull. */
  reducedMotion = false;
  /** Largest pitch change one zoom or tilt input may ask for (radians). */
  maxPitchStep = MAX_PITCH_STEP;
  private readonly goalTarget = new THREE.Vector3();
  private goalDistance = 720;
  private goalPitch = this.pitch;
  private goalYaw = this.yaw;
  private goalFov: number;
  private knots: readonly CameraAltitudeKnot[] = [];
  private coupled = true;
  private pitchOffset = 0;
  private fitScale = 1;
  private baseYaw = 0;
  private yawHalfRange = rad(40);
  private free = false;
  /** δ: the goal's pitch above the altitude curve (radians), and its lens above the curve's (degrees). */
  private tiltGoal = 0;
  private fovBias = 0;
  private bvh: OcclusionBVH | null = null;
  private clearance = Infinity;
  /** Render-only collision pitch lift (radians) and where it is heading. */
  private lift = 0;
  private liftGoal = 0;
  seaLevel = 0;
  get hasAltitudeCurve(): boolean { return this.knots.length > 0; }
  /** P2-C the Atlas share of the rendered pitch: a C² quintic fade (no stepped pop at either end), exactly 0 / 1 outside. */
  get atlasMix(): number { return THREE.MathUtils.smootherstep(this.pitch, 0.45, 0.86); }
  /** True on archipelago (v3) rigs: the camera may orbit the full 360°. */
  get freeOrbit(): boolean { return this.free; }
  /** Rendered yaw relative to the layout's base yaw (radians, wrapped to ±π). */
  get yawOffset(): number { return wrapAngle(this.yaw - this.baseYaw); }
  /** Half the permitted orbit (radians): ±40° on bounded rigs, π under free orbit. */
  get yawRange(): number { return this.free ? Math.PI : this.yawHalfRange; }
  get logDistance(): number { return Math.log(this.distance); }
  get pendingLogDistance(): number { return Math.log(this.goalDistance); }
  get pendingYaw(): number { return this.goalYaw; }
  get pendingPitch(): number { return this.goalPitch; }
  get pendingFov(): number { return this.goalFov; }
  /** The goal's soft tilt δ above the altitude curve (degrees). */
  get tiltDeg(): number { return THREE.MathUtils.radToDeg(this.tiltGoal); }
  /** The render-only collision pitch lift currently applied (radians). */
  get collisionLift(): number { return this.lift; }
  private zoomRate = 6;
  private readonly offset = new THREE.Vector3();
  private glide: Glide | null = null;
  private flight: Flight | null = null;
  private readonly gp = { x: 0, y: 0, z: 0, d: 0 };
  private readonly fp: FlightPose = { x: 0, y: 0, z: 0, d: 0, yaw: 0, pitch: 0, fov: 0 };
  private readonly wp = { u: 0, w: 0 };
  private grabbing = false;
  private anchor: Anchor | null = null;
  private pivot: { x: number; z: number } | null = null;
  private rail: RailState | null = null;
  private chase: ChaseState | null = null;
  private chaseSubjectId: string | null = null;
  private focusState: FocusSubject | null = null;
  private watching = false;
  private readonly ga = { x: 0, z: 0 };
  private readonly gb = { x: 0, z: 0 };
  private readonly v3 = new THREE.Vector3();
  private readonly ra = new THREE.Vector3();
  private readonly rb = new THREE.Vector3();
  /**
   * A render-only breath on top of the pose (idle breath, home "here you are"): distance share and a
   * ground offset (m). It never moves the goal, so isAt() and the pan clamp are unaffected.
   */
  readonly breath = { k: 0, dx: 0, dz: 0 };
  /** Bumped by every user pan or zoom (not by glides): follow / watch / idle read it to let go. */
  inputEpoch = 0;
  stopEpoch = 0;
  /** Bumped when a director move takes the camera (a preset, glide, flight, rail or chase): a coasting fling lets go. */
  directorEpoch = 0;
  /** Bumped when a pan detaches the chase (the HUD offers "Resume"). */
  chaseDetachEpoch = 0;
  private pans = 0;
  /**
   * Bumped by pans only (a drag, a fling, a two-finger scroll, the arrow keys, a pan off the rail): never by an orbit,
   * a tilt or a zoom (even one stopped at its clamp). Follow lets go when it moves.
   */
  get panEpoch(): number { return this.pans; }
  get pendingDistance(): number { return this.goalDistance; }
  /** Identifier of the hull currently chased (null outside CHASE or when unlabelled). */
  get chaseId(): string | null { return this.chase ? this.chaseSubjectId : null; }

  /** Which director mode drives the camera now. */
  get mode(): CameraMode {
    if (this.rail) return "rail";
    if (this.chase) return "chase";
    if (this.glide || this.flight) return "fly";
    if (this.watching) return "watch";
    if (this.focusState) return "focus";
    return this.reducedMotion ? "still" : "free";
  }

  /** The current focus subject, if any. */
  get focus(): FocusSubject | null { return this.focusState; }

  /** Stop scripted motion, the damped chase and any rail travel at the rendered pose. */
  stop(): void {
    const r = this.rail;
    if (r?.blend) { this.exitRail(); this.settlePivot(); }
    else if (r) { r.sGoal = r.s; r.goalLookYaw = r.lookYaw; r.goalLookPitch = r.lookPitch; }
    this.chase = null;
    this.chaseSubjectId = null;
    if (!this.rail) this.holdPose();
    this.anchor = null;
    this.pivot = null;
    this.breath.k = this.breath.dx = this.breath.dz = 0;
    this.stopEpoch++;
  }
  private readonly syncedTarget = new THREE.Vector3(NaN, NaN, NaN);
  private readonly syncedBreath = { k: NaN, dx: NaN, dz: NaN };
  private syncedDistance = NaN;
  private syncedPitch = NaN;
  private syncedYaw = NaN;

  constructor(readonly camera: THREE.PerspectiveCamera, config?: Partial<LayoutCamera>) {
    this.goalFov = camera.fov;
    if (config) {
      this.configure(config);
      this.goalYaw = this.yaw = this.baseYaw;
    }
  }

  configure(config: Partial<LayoutCamera>): void {
    this.knots = config.altitudeKnots ?? [];
    this.baseYaw = rad(config.baseYawDeg ?? 0);
    this.yawHalfRange = rad(config.yawHalfRangeDeg ?? 40);
    this.free = config.freeOrbit ?? this.knots.length > 0;
    this.minDistance = config.minDistance ?? this.knots[0]?.distance ?? this.minDistance;
    this.maxDistance = config.maxDistance ?? this.knots.at(-1)?.distance ?? this.maxDistance;
  }

  /** Coupling off: zoom keeps the pitch. Back on: the next zoom returns to the curve (δ cleared). */
  setAltitudeCoupling(enabled: boolean): void {
    if (enabled && !this.coupled) { this.tiltGoal = 0; this.fovBias = 0; }
    this.coupled = enabled;
  }

  setOcclusionBVH(bvh: OcclusionBVH | null): void {
    this.bvh = bvh;
    this.clearance = Infinity;
    this.lift = this.liftGoal = 0;
    this.syncedDistance = NaN;
    this.sync();
  }

  // ------------------------------------------------------------------------------------------ altitude curve

  private get curved(): boolean { return this.coupled && this.knots.length > 0; }

  /** The curve's (pitch rad, fov deg) at a rig distance, including the composition's pitch offset. */
  private curveAt(d: number): { pitch: number; fov: number } {
    const a = altitudeAt(this.knots, d / this.fitScale);
    return { pitch: rad(a.pitchDeg) + this.pitchOffset, fov: a.fovDeg };
  }

  /** Re-derive δ and the lens bias from a goal set from outside (a preset, a held pose). */
  private resolveBias(): void {
    if (!this.curved) { this.tiltGoal = 0; this.fovBias = 0; return; }
    const c = this.curveAt(this.goalDistance);
    this.tiltGoal = this.goalPitch - c.pitch;
    this.fovBias = this.goalFov - c.fov;
  }

  /**
   * `p` moved onto the altitude curve at its own distance, plus a per-kind tilt δ (degrees): what programmatic
   * landings (selections, focus) should ask for so the next wheel notch never snaps the pitch.
   */
  curvePose(p: CameraPreset, tiltDeg = 0): CameraPreset {
    if (!this.knots.length) return p;
    const semantic = p.composition?.semanticDistance ?? p.distance;
    const a = altitudeAt(this.knots, semantic);
    return { ...p, pitchDeg: a.pitchDeg + (p.composition?.pitchOffsetDeg ?? 0) + tiltDeg, fovDeg: a.fovDeg };
  }

  // ------------------------------------------------------------------------------------------ user input

  /**
   * Glue the drawn pose to the goal while a pointer drags (0-frame lag: rays are cast from the drawn pose). Starting
   * a grab adopts the drawn target as the goal, so nothing jumps; releasing it ends any orbit pivot.
   */
  setGrab(active: boolean): void {
    if (active === this.grabbing) return;
    this.grabbing = active;
    if (active) {
      this.cancelGlide();
      this.anchor = null;
      if (!this.rail && !this.chase) {
        this.goalTarget.x = this.target.x; this.goalTarget.z = this.target.z;
        this.goalYaw = this.yaw;
      }
    } else this.pivot = null;
  }
  get grabbed(): boolean { return this.grabbing; }

  /**
   * Re-pivot the orbit on the stone or water under the pointer (px from the viewport centre): later orbit() calls
   * turn the whole rig about that vertical axis, so the eye never jumps and the point stays under the pointer.
   */
  setOrbitPivot(x: number, y: number, height: number): boolean {
    const hit = this.pickPoint(x, y, height);
    this.pivot = hit && Math.hypot(hit.x - this.target.x, hit.z - this.target.z) <= GROUND_ANCHOR_REACH * this.distance ? { x: hit.x, z: hit.z } : null;
    return this.pivot !== null;
  }
  clearOrbitPivot(): void { this.pivot = null; }

  /** The first BVH (else sea-plane) point under a viewport pixel (px from centre), from the drawn camera. */
  pickPoint(x: number, y: number, height: number): THREE.Vector3 | null {
    const cam = this.camera;
    cam.updateMatrixWorld();
    const h = height > 0 ? height : 1, aspect = cam.aspect > 0 ? cam.aspect : 1;
    const dir = this.v3.set((2 * x) / (h * aspect), (-2 * y) / h, 0.5).unproject(cam).sub(cam.position).normalize();
    const o = cam.position;
    if (this.bvh && this.bvh.nodes.length) {
      const hit = raycastOcclusionBVH(this.bvh, o.x, o.y, o.z, dir.x, dir.y, dir.z, Math.max(5000, this.distance * 12));
      if (hit) return new THREE.Vector3().copy(o).addScaledVector(dir, hit.distance);
    }
    if (dir.y >= -1e-4) return null;
    const t = (this.seaLevel - o.y) / dir.y;
    return t > 0 && Number.isFinite(t) ? new THREE.Vector3().copy(o).addScaledVector(dir, t) : null;
  }

  orbit(deltaYawRad: number): void {
    if (this.rail) { this.look(deltaYawRad, 0); return; }
    this.cancelGlide();
    this.inputEpoch++;
    this.anchor = null;
    if (this.chase) { this.chase.orbit += deltaYawRad; return; }
    const before = this.goalYaw;
    let step: number;
    if (this.free) {
      this.goalYaw = wrapAngle(before + deltaYawRad);
      step = deltaYawRad;
    } else {
      const range = this.yawHalfRange, band = Math.min(range, rad(6));
      const current = this.goalYaw - this.baseYaw, sign = Math.sign(deltaYawRad);
      const free = Math.max(0, range - band - sign * current);
      const resisted = Math.max(0, Math.abs(deltaYawRad) - free);
      const remaining = Math.max(0, range - sign * current - free);
      const s = Math.min(free, Math.abs(deltaYawRad)) + remaining * -Math.expm1(-resisted / (band || 1));
      this.goalYaw = this.baseYaw + THREE.MathUtils.clamp(current + sign * s, -range, range);
      step = this.goalYaw - before;
    }
    const pv = this.pivot ?? (this.focusState ? { x: this.focusState.center[0], z: this.focusState.center[2] } : null);
    if (pv && step) {
      // rotate the rig rigidly about the pivot's vertical: offset(yaw) → offset(yaw + step)
      const c = Math.cos(step), s = Math.sin(step);
      const rx = this.goalTarget.x - pv.x, rz = this.goalTarget.z - pv.z;
      this.goalTarget.x = clamp(pv.x + rx * c + rz * s, this.bounds.min.x, this.bounds.max.x);
      this.goalTarget.z = clamp(pv.z - rx * s + rz * c, this.bounds.min.y, this.bounds.max.y);
    }
    if (this.grabbing) {
      this.yaw = this.goalYaw;
      this.target.x = this.goalTarget.x; this.target.z = this.goalTarget.z;
    }
  }

  /** Orbit about the point under a viewport pixel (a two-finger twist, a Safari rotate gesture). */
  orbitAt(deltaYawRad: number, x: number, y: number, height: number): void {
    const held = this.pivot;
    if (!this.rail && !this.chase) this.setOrbitPivot(x, y, height);
    this.orbit(deltaYawRad);
    this.pivot = held;
  }

  /**
   * Soft user tilt: δ moves within [−6°, +20°] above the altitude curve (no more than 3° per input). Without a curve
   * the pitch itself moves within [4°, 85°]. On the rail it looks up and down.
   */
  tilt(deltaPitchRad: number): void {
    if (this.rail) { this.look(0, deltaPitchRad); return; }
    if (!deltaPitchRad) return;
    this.cancelGlide();
    this.inputEpoch++;
    this.anchor = null;
    const step = clamp(deltaPitchRad, -this.maxPitchStep, this.maxPitchStep);
    if (this.curved) {
      const t = this.tiltGoal + step;
      // a programmatic δ beyond the range only ever eases back toward it
      this.tiltGoal = step > 0 ? Math.min(t, Math.max(TILT_MAX, this.tiltGoal)) : Math.max(t, Math.min(TILT_MIN, this.tiltGoal));
      this.goalPitch = this.curveAt(this.goalDistance).pitch + this.tiltGoal;
    } else {
      const lo = Math.min(rad(4), this.goalPitch), hi = Math.max(rad(85), this.goalPitch);
      this.goalPitch = clamp(this.goalPitch + step, lo, hi);
    }
    if (this.grabbing) this.pitch = this.goalPitch;
  }

  /** Rail look-around: yaw about the rail heading (±60°) and pitch (−25°…+12°). */
  look(deltaYawRad: number, deltaPitchRad: number): void {
    const r = this.rail;
    if (!r) { if (deltaYawRad) this.orbit(deltaYawRad); if (deltaPitchRad) this.tilt(deltaPitchRad); return; }
    this.inputEpoch++;
    r.goalLookYaw = clamp(r.goalLookYaw + deltaYawRad, -RAIL_LOOK_YAW, RAIL_LOOK_YAW);
    r.goalLookPitch = clamp(r.goalLookPitch + deltaPitchRad, RAIL_PITCH_MIN, RAIL_PITCH_MAX);
    if (this.grabbing) { r.lookYaw = r.goalLookYaw; r.lookPitch = r.goalLookPitch; }
  }

  applyPreset(p: CameraPreset, immediate = false): void {
    this.directorEpoch++;
    if (p.composition) {
      this.configure(p.composition.camera);
      this.seaLevel = p.composition.seaLevel;
    }
    this.fitScale = p.distance / (p.composition?.semanticDistance ?? p.distance);
    this.pitchOffset = rad(p.composition?.pitchOffsetDeg ?? 0);
    this.goalTarget.set(...p.target);
    this.goalDistance = p.distance;
    this.zoomRate = 6;
    this.goalPitch = rad(p.pitchDeg);
    this.goalYaw = this.free ? wrapAngle(rad(p.yawDeg)) : rad(p.yawDeg);
    this.goalFov = p.fovDeg;
    this.resolveBias();
    this.glide = null;
    this.flight = null;
    this.anchor = null;
    this.rail = null;
    this.chase = null;
    this.focusState = null;
    if (immediate) {
      this.clearance = Infinity;
      this.target.copy(this.goalTarget);
      this.distance = this.goalDistance;
      this.pitch = this.goalPitch;
      this.yaw = this.goalYaw;
      this.sync(0, this.goalFov);
    }
  }

  /**
   * Glide to a framing: minimum-jerk ease from the current pose, a duration that grows with the
   * travel, and a soft crane lift on long hops. The goal is set at once (isAt reads it). A user pan or
   * zoom cancels the glide where it stands; a later glideTo or applyPreset replaces it. On a free-orbit
   * (archipelago) rig a glide without explicit timing, lift or arc is a planned Van Wijk–Nuij flight (flyTo).
   */
  glideTo(p: CameraPreset, opts: GlideOptions = {}): void {
    if (opts.reducedMotion ?? this.reducedMotion) return this.applyPreset(p, true);
    // leaving the rail: start from a free pose with the drawn eye and a pivot the boom can swing in the clear
    this.exitRail();
    if (this.free && opts.ms === undefined && opts.lift === undefined && !opts.arc) return this.flyTo(p, { reducedMotion: false });
    const from = { yaw: this.yaw, pitch: this.pitch, fov: this.camera.fov, x: this.target.x, y: this.target.y, z: this.target.z, d: this.distance };
    this.applyPreset(p);
    const to = { x: this.goalTarget.x, y: this.goalTarget.y, z: this.goalTarget.z, d: this.goalDistance };
    const travel = glideTravel(from.x, from.z, from.d, to.x, to.z, to.d);
    const lift = opts.lift ?? craneLift(travel);
    if (!travel && !lift && !opts.arc && from.y === to.y && from.yaw === this.goalYaw
      && from.pitch === this.goalPitch && from.fov === this.goalFov) return;
    this.glide = { arc: opts.arc, from, to, t: 0, dur: (opts.ms ?? glideSeconds(travel) * 1000) / 1000, lift };
  }

  /**
   * FLY: a Van Wijk–Nuij optimal zoom-and-pan swoop to `p`. Long hops rise toward the Atlas (showing where they are
   * going) and descend; s is driven by the minimum-jerk ease over T = clamp(0.8 + 0.45·S, 1.1, 2.6) s; yaw turns by the
   * shortest arc, mostly in the first 40 %; pitch and lens follow the altitude curve f(d(s)) with the end poses' δ
   * blended across; a 16-sample BVH precheck adds a smooth pitch lift (≤ 15°) where the boom would meet stone.
   * Reduced motion cuts. The goal is set at once (isAt reads it); any user input takes over where it stands.
   */
  flyTo(p: CameraPreset, opts: FlyOptions = {}): void {
    if (opts.reducedMotion ?? this.reducedMotion) return this.applyPreset(p, true);
    this.exitRail();
    const fromPitch = this.pitch, fromYaw = this.yaw, fromFov = this.camera.fov;
    const x0 = this.target.x, y0 = this.target.y, z0 = this.target.z, d0 = this.distance;
    this.applyPreset(p);
    const x1 = this.goalTarget.x, z1 = this.goalTarget.z, d1 = this.goalDistance;
    const dx = x1 - x0, dz = z1 - z0, sep = Math.hypot(dx, dz);
    const k0 = 2 * Math.tan(rad(fromFov) / 2), k1 = 2 * Math.tan(rad(this.goalFov) / 2);
    const path = vanWijkPath(d0 * k0, d1 * k1, sep, opts.rho ?? VWN_RHO);
    const dyaw = shortestArc(fromYaw, this.goalYaw);
    if (sep < 1e-6 && Math.abs(d1 - d0) < 1e-6 && Math.abs(dyaw) < 1e-7 && Math.abs(fromPitch - this.goalPitch) < 1e-7
      && Math.abs(fromFov - this.goalFov) < 1e-7 && Math.abs(y0 - this.goalTarget.y) < 1e-6) return;
    const curved = this.curved;
    const c0 = curved ? this.curveAt(d0) : null;
    const knee = Math.max(d0, d1);
    const f: Flight = {
      t: 0, dur: (opts.ms ?? flightSeconds(path.S) * 1000) / 1000, path,
      x0, z0, ux: sep > 0 ? dx / sep : 0, uz: sep > 0 ? dz / sep : 0, y0, y1: this.goalTarget.y,
      k0, k1, dKnee: knee, dCap: Math.max(knee, this.maxDistance * this.fitScale) * 1.15,
      yaw0: fromYaw, dyaw, sep, curved,
      tilt0: c0 ? fromPitch - c0.pitch : 0, tilt1: this.tiltGoal, bias0: c0 ? fromFov - c0.fov : 0, bias1: this.fovBias,
      pitch0: fromPitch, pitch1: this.goalPitch, fov0: fromFov, fov1: this.goalFov,
      lift: null,
    };
    f.lift = this.precheckFlight(f);
    this.flight = f;
  }

  /** The flight pose at time share tau ∈ [0, 1] (lift included when `withLift`). */
  private flightPose(f: Flight, tau: number, out: FlightPose, withLift = true): FlightPose {
    const e = minJerk(tau);
    f.path.at(f.path.S * e, this.wp, e);
    const k = f.k0 + (f.k1 - f.k0) * e;
    let d = this.wp.w / k;
    // a soft ceiling a little above the Atlas: C¹ at the knee, so the swoop never kinks or leaves the world
    if (d > f.dKnee && f.dCap > f.dKnee) d = f.dKnee + (f.dCap - f.dKnee) * Math.tanh((d - f.dKnee) / (f.dCap - f.dKnee));
    out.d = d;
    out.x = f.x0 + f.ux * this.wp.u;
    out.z = f.z0 + f.uz * this.wp.u;
    out.y = f.y0 + (f.y1 - f.y0) * e;
    out.yaw = wrapAngle(f.yaw0 + f.dyaw * flightYawShare(tau, e, f.sep));
    if (f.curved) {
      const c = this.curveAt(d);
      out.pitch = c.pitch + f.tilt0 + (f.tilt1 - f.tilt0) * e;
      out.fov = c.fov + f.bias0 + (f.bias1 - f.bias0) * e;
    } else {
      out.pitch = f.pitch0 + (f.pitch1 - f.pitch0) * e;
      out.fov = f.fov0 + (f.fov1 - f.fov0) * e;
    }
    if (withLift && f.lift) out.pitch = Math.min(rad(89), out.pitch + this.flightLift(f.lift, tau));
    return out;
  }

  /** 16 samples along the path: where the boom would meet stone, the pitch lift that clears it (dilated by one sample). */
  private precheckFlight(f: Flight): Float64Array | null {
    const bvh = this.bvh;
    if (!bvh || !bvh.nodes.length) return null;
    const raw = new Float64Array(17), pose = this.fp;
    let any = false;
    for (let i = 1; i < 16; i++) {
      this.flightPose(f, i / 16, pose, false);
      if (this.boomFraction(pose.x, pose.y, pose.z, pose.d, pose.yaw, pose.pitch) >= 1) continue;
      let lift = 0;
      while (lift < COLLISION_LIFT_MAX - 1e-9) {
        lift = Math.min(COLLISION_LIFT_MAX, lift + LIFT_STEP);
        if (this.boomFraction(pose.x, pose.y, pose.z, pose.d, pose.yaw, Math.min(rad(89), pose.pitch + lift)) >= 1) break;
      }
      raw[i] = lift;
      any = true;
    }
    if (!any) return null;
    const out = new Float64Array(17);
    for (let i = 1; i < 16; i++) out[i] = Math.max(raw[i - 1], raw[i], raw[i + 1]);
    return out;
  }

  /** The planned lift at tau: smooth between samples, zero (and still) at both ends of the flight. */
  private flightLift(lift: Float64Array, tau: number): number {
    const f = clamp(tau, 0, 1) * 16, i = Math.min(15, Math.floor(f)), t = f - i;
    const v = lift[i] + (lift[i + 1] - lift[i]) * t * t * (3 - 2 * t);
    return v * THREE.MathUtils.smoothstep(tau, 0, 0.12) * THREE.MathUtils.smoothstep(1 - tau, 0, 0.12);
  }

  /** True while a glide or flight is running. */
  get gliding(): boolean { return this.glide !== null || this.flight !== null; }

  /** Stop a running glide where it stands (the chase then rests there). */
  cancelGlide(): void {
    if (this.glide || this.flight) this.holdPose();
  }

  private holdPose(): void {
    this.goalPitch = this.pitch;
    this.goalYaw = this.yaw;
    this.goalFov = this.camera.fov;
    this.glide = null;
    this.flight = null;
    this.goalTarget.copy(this.target);
    this.goalDistance = this.distance;
    this.resolveBias();
  }

  /**
   * Steer the goal's ground point without counting as user input (follow mode). Clamped like a pan;
   * cancels a glide.
   */
  steer(x: number, z: number): void {
    this.cancelGlide();
    this.anchor = null;
    this.goalTarget.x = THREE.MathUtils.clamp(x, this.bounds.min.x, this.bounds.max.x);
    this.goalTarget.z = THREE.MathUtils.clamp(z, this.bounds.min.y, this.bounds.max.y);
  }

  /** Pan the goal; glued (`immediate`, or while a pointer grabs) the drawn target follows in the same frame. */
  pan(dxWorld: number, dzWorld: number, immediate = false): void {
    if (this.rail) this.exitRail();
    this.cancelGlide();
    this.inputEpoch++;
    this.pans++;
    this.anchor = null;
    if (this.chase) { this.chase = null; this.chaseDetachEpoch++; }
    this.goalTarget.x = THREE.MathUtils.clamp(this.goalTarget.x + dxWorld, this.bounds.min.x, this.bounds.max.x);
    this.goalTarget.z = THREE.MathUtils.clamp(this.goalTarget.z + dzWorld, this.bounds.min.y, this.bounds.max.y);
    const fs = this.focusState;
    if (fs && Math.hypot(this.goalTarget.x - fs.center[0], this.goalTarget.z - fs.center[2]) > 0.6 * fs.radius) this.focusState = null;
    if (this.grabbing || immediate) { this.target.x = this.goalTarget.x; this.target.z = this.goalTarget.z; }
  }

  zoom(factor: number, response = 6, immediate = false): void {
    if (this.rail) { this.railZoom(factor, response, immediate); return; }
    this.zoomRate = response;
    this.cancelGlide();
    this.inputEpoch++;
    // a focus clamps the zoom in about its fit; zooming out past 3 × that fit lets the subject go (as a long pan does)
    if (this.focusState && !this.chase && factor > 1 && this.goalDistance * factor > this.focusState.fitDistance * 3) this.focusState = null;
    const fs = this.focusState;
    const lo = this.chase ? CHASE_DISTANCE[0] : fs ? Math.max(CHASE_DISTANCE[0], fs.minDistance ?? fs.fitDistance * 0.4) : this.minDistance * this.fitScale;
    const hi = this.chase ? CHASE_DISTANCE[1] : fs ? fs.fitDistance * 3 : this.maxDistance * this.fitScale;
    const d0 = this.goalDistance;
    let distance = THREE.MathUtils.clamp(d0 * factor, Math.min(lo, d0), Math.max(hi, d0));
    if (distance !== d0 && this.curved) {
      const at = (d: number) => {
        const decay = Math.exp(-Math.abs(Math.log(d / d0)) / TILT_DECAY), c = this.curveAt(d);
        return { tilt: this.tiltGoal * decay, bias: this.fovBias * decay, pitch: c.pitch + this.tiltGoal * decay, fov: c.fov + this.fovBias * decay };
      };
      const start = at(d0);
      const within = (s: ReturnType<typeof at>) => Math.abs(s.pitch - start.pitch) <= this.maxPitchStep + 1e-12
        && Math.abs(s.fov - start.fov) <= MAX_FOV_STEP_DEG + 1e-9;
      let s = at(distance);
      if (!within(s)) {
        // no single input swings the pitch more than maxPitchStep: shorten the step in log space
        const span = Math.log(distance / d0);
        let ok = 0, bad = 1;
        for (let i = 0; i < 30; i++) { const mid = (ok + bad) / 2; if (within(at(d0 * Math.exp(span * mid)))) ok = mid; else bad = mid; }
        distance = d0 * Math.exp(span * ok);
        s = at(distance);
      }
      this.goalPitch = s.pitch;
      this.goalFov = s.fov;
      this.tiltGoal = s.tilt;
      this.fovBias = s.bias;
    }
    this.goalDistance = distance;
    if (immediate) {
      this.distance = distance;
      this.pitch = this.goalPitch;
      this.sync(0, this.goalFov);
    }
  }

  /** The ground point (offset from the pose's own target, x/z) under a viewport pixel, or null toward the sky. */
  private groundOffset(x: number, y: number, height: number, drawn: boolean, out: { x: number; z: number }, fovDeg?: number): { x: number; z: number } | null {
    const pitch = drawn ? this.pitch : this.goalPitch, yaw = drawn ? this.yaw : this.goalYaw;
    const d = drawn ? this.distance : this.goalDistance, ty = drawn ? this.target.y : this.goalTarget.y;
    const fov = fovDeg ?? (drawn ? this.camera.fov : this.goalFov);
    return screenGroundOffset(x, y, height, pitch, yaw, d, ty, fov, this.seaLevel, out);
  }

  /**
   * The ground point under a viewport pixel as the camera is actually DRAWN (offset from the rendered target, x/z): the
   * collision lift on the pitch, the boom retracted short of stone and the idle breath all included. A cursor anchor is
   * taken and held against this pose, never the semantic one, so a lifted boom cannot swim the point off the cursor.
   */
  private renderedGroundOffset(x: number, y: number, height: number, fov: number, out: { x: number; z: number }): { x: number; z: number } | null {
    const dist = this.distance * (1 + this.breath.k);
    const d = this.clearance < dist ? this.clearance : dist;
    return screenGroundOffset(x, y, height, this.drawnPitch(this.target.y, d), this.yaw, d, this.target.y, fov, this.seaLevel, out);
  }

  /** Move the drawn target so the anchor lies under its pixel in the rendered pose; false toward the sky. */
  private holdAnchor(a: Anchor, fov: number): boolean {
    const hit = this.renderedGroundOffset(a.x, a.y, a.h, fov, this.ga);
    if (!hit) return false;
    this.target.x = clamp(a.ax - this.breath.dx - hit.x, this.bounds.min.x, this.bounds.max.x);
    this.target.z = clamp(a.az - this.breath.dz - hit.z, this.bounds.min.y, this.bounds.max.y);
    return true;
  }

  /**
   * Zoom about the cursor (px from the viewport centre). The ground point A under the cursor is taken from the drawn
   * pose when the gesture starts; every frame update() advances distance, pitch and lens, then moves the target by
   * A − hit(cursor), so the anchor stays under the cursor to well under a pixel all the way, not just at the end.
   */
  zoomAt(factor: number, x: number, y: number, height: number): void {
    this.cancelGlide();
    if (this.rail || this.chase) { this.zoom(factor); return; }
    let a = this.anchor;
    if (!a || Math.abs(a.x - x) > 0.5 || Math.abs(a.y - y) > 0.5 || a.h !== height) {
      const off = this.renderedGroundOffset(x, y, height, this.camera.fov, this.ga);
      // near the horizon the ray meets the sea kilometres off: holding that point would throw the target across the chart
      a = off && Math.hypot(off.x, off.z) <= GROUND_ANCHOR_REACH * this.distance ? { ax: this.target.x + this.breath.dx + off.x, az: this.target.z + this.breath.dz + off.z, x, y, h: height } : null;
    }
    const width = this.goalDistance * Math.tan(rad(this.goalFov) / 2);
    this.zoom(factor, 6, this.grabbing);
    const after = a && this.groundOffset(x, y, height, false, this.gb);
    if (a && after && Math.hypot(after.x, after.z) <= GROUND_ANCHOR_REACH * this.goalDistance) {
      this.goalTarget.x = clamp(a.ax - after.x, this.bounds.min.x, this.bounds.max.x);
      this.goalTarget.z = clamp(a.az - after.z, this.bounds.min.y, this.bounds.max.y);
      this.anchor = this.grabbing ? null : a;
    } else {
      // Looking into sky, keep the horizontal anchor on the focal plane.
      this.anchor = null;
      const change = width - this.goalDistance * Math.tan(rad(this.goalFov) / 2);
      const shift = change * THREE.MathUtils.clamp(2 * x / (height > 0 ? height : 1), -1, 1);
      this.goalTarget.x = clamp(this.goalTarget.x + shift * Math.cos(this.goalYaw), this.bounds.min.x, this.bounds.max.x);
      this.goalTarget.z = clamp(this.goalTarget.z - shift * Math.sin(this.goalYaw), this.bounds.min.y, this.bounds.max.y);
    }
    if (this.grabbing) {
      this.target.x = this.goalTarget.x; this.target.z = this.goalTarget.z;
      this.sync(0, this.goalFov);
      // glued (a pinch): the rendered pose, lift and all, keeps the ground under the fingers
      if (a && this.holdAnchor(a, this.goalFov)) { this.goalTarget.x = this.target.x; this.goalTarget.z = this.target.z; this.place(); }
    }
  }

  /** Is the rig headed for (or resting at) this framing? */
  isAt(p: CameraPreset): boolean {
    return Math.abs(this.goalPitch - rad(p.pitchDeg)) < 1e-5 && Math.abs(shortestArc(this.goalYaw, rad(p.yawDeg))) < 1e-5
      && Math.abs(this.goalFov - p.fovDeg) < 1e-5 && Math.abs(this.goalTarget.y - p.target[1]) < 0.5
      && Math.abs(this.goalDistance - p.distance) < 0.5
      && Math.abs(this.goalTarget.x - p.target[0]) < 0.5 && Math.abs(this.goalTarget.z - p.target[2]) < 0.5;
  }

  /** World units per screen pixel at the target (for pan speed). */
  worldPerPixel(viewportHeight: number): number {
    return (2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) / viewportHeight;
  }

  /**
   * Screen-space drag → ground-plane delta (content follows the cursor), honouring yaw/pitch. While grabbed the rays
   * come from the drawn pose. Near the horizon (pitch under 4°, the Waterline) a drag still moves: across the focal
   * plane sideways, and along the heading vertically.
   */
  dragToWorld(dx: number, dy: number, height: number, x = 0, y = 0): [number, number] {
    this.cancelGlide();
    const drawn = this.grabbing;
    const a = this.groundOffset(x, y, height, drawn, this.ga), b = a && this.groundOffset(x + dx, y + dy, height, drawn, this.gb);
    if (a && b) return [a.x - b.x, a.z - b.z];
    const d = drawn ? this.distance : this.goalDistance, fov = drawn ? this.camera.fov : this.goalFov, yaw = drawn ? this.yaw : this.goalYaw;
    const half = d * Math.tan(rad(fov) / 2), h = height > 0 ? height : 1;
    const shift = THREE.MathUtils.clamp(-2 * dx / h, -1, 1) * half;
    const ahead = THREE.MathUtils.clamp(2 * dy / h, -1, 1) * half;
    return [shift * Math.cos(yaw) - ahead * Math.sin(yaw), -shift * Math.sin(yaw) - ahead * Math.cos(yaw)];
  }

  // ------------------------------------------------------------------------------------------ director modes

  /** WATCH: an outside automation steers (it uses steer / flyTo); the mode only labels it. */
  setWatch(on: boolean): void { this.watching = on; }

  /** FOCUS on a subject (null leaves it): orbit pivots on it, zoom-in stops short of it, a long pan (or zoom out) lets go. */
  focusOn(subject: FocusSubject | null): void { this.focusState = subject; }

  /**
   * CHASE: follow `source` with a critically damped spring (ω = 3) on its position plus 0.6 s of velocity look-ahead,
   * and a slow heading spring (ω = 0.8) toward its heading + 150° (a three-quarter stern view). Orbit and zoom keep the
   * chase (the user's offset and a 40–400 m distance persist); a pan detaches it. A berthed subject is circled at
   * 2°/s (never under reduced motion). Null ends the chase where it stands.
   */
  setChaseTarget(source: (() => ChaseSample | null) | null, id: string | null = null): void {
    if (!source) { this.chaseSubjectId = null; if (this.chase) { this.chase = null; this.holdPose(); } return; }
    this.chaseSubjectId = id;
    this.directorEpoch++;
    this.cancelGlide();
    this.exitRail();
    this.anchor = null;
    this.pivot = null;
    // every channel starts from the drawn pose (the height too, which then eases to the subject's): the chase never jumps
    this.chase = {
      source,
      px: { x: this.target.x, v: 0 }, pz: { x: this.target.z, v: 0 }, yaw: { x: this.yaw, v: 0 },
      y: this.target.y, orbit: 0,
      bearing: { x: 0, v: 0 }, ahead: 1, shoulder: { x: 0, v: 0 }, shoulderGoal: 0, check: 0,
    };
    const distance = clamp(this.goalDistance, CHASE_DISTANCE[0], CHASE_DISTANCE[1]);
    // the held pitch and lens are now off the curve at the new distance: the next zoom eases them back, never snaps
    if (distance !== this.goalDistance) { this.goalDistance = distance; this.resolveBias(); }
  }

  /** One chase step (update() runs it; exposed for tests and for a caller that owns the clock). */
  stepChase(delta: number): void {
    const c = this.chase;
    if (!c || delta <= 0) return;
    const s = c.source();
    if (!s) { this.setChaseTarget(null); return; }
    const frame = CHASE_PHASE_FRAME[s.phase ?? (s.berthed ? "berthed" : "sailing")] ?? CHASE_PHASE_FRAME.sailing;
    criticalSpring(c.bearing, frame.bearing, CHASE_HEADING_OMEGA, delta);
    c.ahead += (frame.ahead - c.ahead) * (1 - Math.exp(-delta * CHASE_HEADING_OMEGA));
    criticalSpring(c.px, s.x + s.vx * CHASE_LOOKAHEAD * c.ahead, CHASE_OMEGA, delta);
    criticalSpring(c.pz, s.z + s.vz * CHASE_LOOKAHEAD * c.ahead, CHASE_OMEGA, delta);
    if (s.berthed && !this.reducedMotion && this.free) c.orbit += CHASE_IDLE_ORBIT * delta;
    c.check -= delta;
    if (c.check <= 0) {
      c.check = CHASE_SHOULDER_CHECK_S;
      c.shoulderGoal = this.reducedMotion ? 0 : this.chaseShoulderGoal(s, s.heading + CHASE_BEARING + c.bearing.x + c.orbit, c.shoulderGoal);
    }
    criticalSpring(c.shoulder, c.shoulderGoal, CHASE_SHOULDER_OMEGA, delta);
    let want = s.heading + CHASE_BEARING + c.bearing.x + c.shoulder.x + c.orbit;
    // a bounded (v1/v2) rig chases within its permitted orbit about the base heading
    if (!this.free) want = this.baseYaw + clamp(shortestArc(this.baseYaw, want), -this.yawHalfRange, this.yawHalfRange);
    criticalSpring(c.yaw, c.yaw.x + shortestArc(c.yaw.x, want), CHASE_HEADING_OMEGA, delta);
    c.yaw.x = this.free ? wrapAngle(c.yaw.x) : this.baseYaw + shortestArc(this.baseYaw, c.yaw.x);
    c.y += (s.y - c.y) * (1 - Math.exp(-delta * CHASE_OMEGA));
    this.goalTarget.set(clamp(c.px.x, this.bounds.min.x, this.bounds.max.x), c.y, clamp(c.pz.x, this.bounds.min.y, this.bounds.max.y));
    this.goalYaw = c.yaw.x;
    this.target.x = this.goalTarget.x; this.target.z = this.goalTarget.z; this.target.y = c.y;
    this.yaw = this.goalYaw;
  }

  /** P2-C the eased occlusion shoulder of the chase (radians; 0 outside CHASE or with a clear sightline). */
  get chaseShoulder(): number { return this.chase?.shoulder.x ?? 0; }

  /**
   * P2-C the shoulder the chase wants about its unshouldered bearing `base`: 0 while that eye sees the hull's deck; otherwise the side (±CHASE_SHOULDER, the
   * current side first) from which it does, else the current goal (no hunting while both sides are blocked).
   */
  private chaseShoulderGoal(s: ChaseSample, base: number, current: number): number {
    const bvh = this.bvh;
    if (!bvh || !bvh.nodes.length || !this.free) return 0;
    const blocked = (off: number): boolean => {
      const yaw = base + off, cp = Math.cos(this.pitch), d = this.distance;
      const ex = this.target.x + Math.sin(yaw) * cp * d, ey = this.target.y + Math.sin(this.pitch) * d, ez = this.target.z + Math.cos(yaw) * cp * d;
      const dx = s.x - ex, dy = s.y + 4 - ey, dz = s.z - ez, len = Math.hypot(dx, dy, dz);
      if (!(len > 1)) return false;
      const hit = raycastOcclusionBVH(bvh, ex, ey, ez, dx / len, dy / len, dz / len, len - 3);
      return !!hit && hit.distance < len - 3;
    };
    if (!blocked(0)) return 0;
    const side = current < 0 ? -1 : 1;
    if (!blocked(side * CHASE_SHOULDER)) return side * CHASE_SHOULDER;
    if (!blocked(-side * CHASE_SHOULDER)) return -side * CHASE_SHOULDER;
    return current;
  }

  /**
   * RAIL: the Waterline skiff's-eye passage. The eye rides `spec.points` (s from 0); a drag looks about the eye (yaw
   * ±60°, pitch −25°…+12°); zoom travels the rail, and zooming out past s = 0 hands off to FREE with the eye where it
   * was and no pitch or lens jump. Entering blends from the current view over 1.2 s (a cut under reduced motion).
   */
  enterWaterlineRail(spec: WaterlineRailSpec, opts: { reducedMotion?: boolean } = {}): void {
    if (spec.points.length < 2) return;
    this.cancelGlide();
    this.chase = null;
    this.focusState = null;
    this.anchor = null;
    this.pivot = null;
    const base = this.railHeading(spec, 0);
    const lookYaw = spec.lookYawDeg === undefined ? 0 : clamp(shortestArc(base, rad(spec.lookYawDeg)), -RAIL_LOOK_YAW, RAIL_LOOK_YAW);
    const lookPitch = clamp(rad(spec.lookPitchDeg ?? 0), RAIL_PITCH_MIN, RAIL_PITCH_MAX);
    const reduced = opts.reducedMotion ?? this.reducedMotion;
    // The entry starts from what is on screen: the semantic boom ignores the collision lift, the retraction and the breath.
    if (Number.isNaN(this.syncedTarget.x)) this.sync();
    const b = this.breath, drawn = this.distance * (1 + b.k), pitch = this.drawnPitch(this.target.y, Math.min(this.clearance, drawn));
    // (sync adds the breath to the rail's pose too)
    const cp = Math.cos(pitch), swell = spec.handoffDistance * b.k, eye = this.camera.position;
    const from = {
      ex: eye.x - b.dx - Math.sin(this.yaw) * cp * swell, ey: eye.y - Math.sin(pitch) * swell, ez: eye.z - b.dz - Math.cos(this.yaw) * cp * swell,
      yaw: this.yaw, pitch, fov: this.camera.fov, t: 0, dur: 1.2,
    };
    const arc = reduced ? null : this.railEntryArc(from.ex, from.ey, from.ez, spec);
    this.directorEpoch++;
    this.rail = {
      spec, s: 0, sGoal: 0, lookYaw, lookPitch, goalLookYaw: lookYaw, goalLookPitch: lookPitch,
      blend: arc && { ...from, arc },
    };
    this.stepRail(0);
  }

  /** The first entry path clear of stone (its mid-path offset, zero when straight), or null: the entry is then a cut. */
  private railEntryArc(ex: number, ey: number, ez: number, spec: WaterlineRailSpec): readonly [number, number, number] | null {
    if (!this.bvh?.nodes.length) return [0, 0, 0];
    const to = catmullRom(spec.points, 0, this.ra), dx = to.x - ex, dy = to.y - ey, dz = to.z - ez, flat = Math.hypot(dx, dz);
    const rx = flat > 1e-6 ? -dz / flat : 1, rz = flat > 1e-6 ? dx / flat : 0;
    for (const swing of RAIL_ENTRY_SWINGS) for (const rise of RAIL_ENTRY_RISES) {
      const ax = rx * swing, az = rz * swing;
      const length = Math.hypot(dx, dy, dz) + 2 * Math.hypot(rise, swing), n = Math.max(2, Math.ceil(length / RAIL_ENTRY_STEP));
      let clear = true;
      for (let i = 1; clear && i < n; i++) {
        const u = i / n, w = 4 * u * (1 - u), away = Math.min(u, 1 - u) * length;
        // both ends may stand closer to stone than the clearance (they are where they are): it opens up away from them
        clear = this.eyeClearAt(ex + dx * u + ax * w, ey + dy * u + rise * w, ez + dz * u + az * w, Math.min(EYE_CLEARANCE_RADIUS, 0.5 + 0.5 * away));
      }
      if (clear) return [ax, rise, az];
    }
    return null;
  }

  /** The rail position share s ∈ [0, 1] (null off the rail). */
  get railProgress(): number | null { return this.rail ? this.rail.s : null; }

  /** Advance the rail goal by a zoom factor (< 1 travels in); out past s = 0 hands off to FREE. */
  stepWaterlineRail(factor: number): void {
    if (this.rail) this.railZoom(factor, 6, false);
  }

  /**
   * Leave the rail for FREE at exactly the drawn eye, look and lens. The free pivot is re-seated on the first thing the
   * drawn line of sight meets (the water, else stone), no further than the rail's hand-off distance: a pivot left 136 m
   * down a look that dips under the sea (or runs into an island) would hand the collision boom a target below the water
   * or behind rock, and its first retraction would drag the eye tens of metres, under the surface.
   */
  exitRail(): void {
    if (!this.rail) return;
    this.rail = null;
    const cp = Math.cos(this.pitch), d = this.distance;
    // the eye the rail drew (target + boom) and the unit look from it toward the target
    const lx = -Math.sin(this.yaw) * cp, ly = -Math.sin(this.pitch), lz = -Math.cos(this.yaw) * cp;
    const ex = this.target.x - lx * d, ey = this.target.y - ly * d, ez = this.target.z - lz * d;
    const t = this.railPivotDistance(ex, ey, ez, lx, ly, lz, d);
    this.target.set(ex + lx * t, ey + ly * t, ez + lz * t);
    this.distance = t;
    this.goalTarget.copy(this.target);
    this.goalDistance = t;
    this.goalPitch = this.pitch;
    this.goalYaw = this.yaw;
    this.goalFov = this.camera.fov;
    this.clearance = Infinity;
    this.lift = this.liftGoal = 0;
    this.syncedDistance = NaN;
    this.resolveBias();
  }

  /** Stopped beside stone: a shorter boom keeps the drawn eye outside its own collision cushion, so nothing lifts it on. */
  private settlePivot(): void {
    const eye = this.camera.position, d0 = this.distance;
    let d = d0;
    while (d > RAIL_PIVOT_MIN && !this.eyeClearAt(eye.x, eye.y, eye.z, liftCushion(d))) d = Math.max(RAIL_PIVOT_MIN, d * 0.7);
    if (d === d0) return;
    const cp = Math.cos(this.pitch), back = d0 - d;
    this.target.x += Math.sin(this.yaw) * cp * back; this.target.y += Math.sin(this.pitch) * back; this.target.z += Math.cos(this.yaw) * cp * back;
    this.distance = d;
  }

  /** How far along the look from the eye the free pivot sits on rail exit: the water or the first solid, within `d`. */
  private railPivotDistance(ex: number, ey: number, ez: number, lx: number, ly: number, lz: number, d: number): number {
    let t = d;
    if (ly < -1e-4) t = Math.min(t, (ey - this.seaLevel) / -ly);
    const bvh = this.bvh;
    if (bvh && bvh.nodes.length) {
      const hit = raycastOcclusionBVH(bvh, ex, ey, ez, lx, ly, lz, t);
      // stand the pivot just short of the stone, so the boom it swings starts in the clear
      if (hit) t = Math.min(t, Math.max(RAIL_PIVOT_MIN, hit.distance - RAIL_PIVOT_STANDOFF));
    }
    return Math.max(RAIL_PIVOT_MIN, t);
  }

  private railZoom(factor: number, response: number, immediate: boolean): void {
    const r = this.rail!;
    this.inputEpoch++;
    const step = -Math.log(factor) * RAIL_ZOOM_GAIN;
    const next = r.sGoal + step;
    if (next < 0 && step < 0 && r.s <= 1e-3 && r.sGoal <= 1e-3 && !r.blend) {
      this.exitRail();
      this.zoom(factor, response, immediate);
      return;
    }
    r.sGoal = clamp(next, 0, 1);
    if (immediate && !r.blend) { r.s = r.sGoal; this.stepRail(0); }
  }

  /** The rail heading (rig yaw convention: the camera sits behind its line of sight) at s. */
  private railHeading(spec: WaterlineRailSpec, s: number): number {
    const a = catmullRom(spec.points, Math.max(0, s - 0.01), this.ra);
    const b = catmullRom(spec.points, Math.min(1, s + 0.01), this.rb);
    return Math.atan2(a.x - b.x, a.z - b.z);
  }

  private stepRail(delta: number): void {
    const r = this.rail!;
    const k = this.grabbing ? 1 : 1 - Math.exp(-delta * 6), ks = 1 - Math.exp(-delta * 4);
    if (this.reducedMotion) r.blend = null;
    // the entry path was checked against stone for s = 0: travel starts once it has landed
    if (!r.blend) r.s += (r.sGoal - r.s) * ks;
    if (Math.abs(r.sGoal - r.s) < 1e-6) r.s = r.sGoal;
    r.lookYaw += (r.goalLookYaw - r.lookYaw) * k;
    r.lookPitch += (r.goalLookPitch - r.lookPitch) * k;
    const eye = catmullRom(r.spec.points, r.s, this.v3);
    let yaw = wrapAngle(this.railHeading(r.spec, r.s) + r.lookYaw), pitch = r.lookPitch, fov = r.spec.fovDeg;
    const bl = r.blend;
    if (bl) {
      bl.t += delta;
      const u = minJerk(bl.dur > 0 ? bl.t / bl.dur : 1);
      const w = 4 * u * (1 - u);
      eye.set(bl.ex + (eye.x - bl.ex) * u + bl.arc[0] * w, bl.ey + (eye.y - bl.ey) * u + bl.arc[1] * w, bl.ez + (eye.z - bl.ez) * u + bl.arc[2] * w);
      yaw = wrapAngle(bl.yaw + shortestArc(bl.yaw, yaw) * u);
      pitch = bl.pitch + (pitch - bl.pitch) * u;
      fov = bl.fov + (fov - bl.fov) * u;
      if (u >= 1) r.blend = null;
    }
    const d = r.spec.handoffDistance, cp = Math.cos(pitch);
    this.distance = d; this.yaw = yaw; this.pitch = pitch;
    this.target.set(eye.x - Math.sin(yaw) * cp * d, eye.y - Math.sin(pitch) * d, eye.z - Math.cos(yaw) * cp * d);
    this.goalTarget.copy(this.target);
    this.goalDistance = d; this.goalYaw = yaw; this.goalPitch = pitch; this.goalFov = fov;
    this.sync(delta, fov);
  }

  // ------------------------------------------------------------------------------------------ frame

  update(delta: number): void {
    if (this.rail) { this.stepRail(delta); return; }
    const f = this.flight;
    if (f) {
      f.t += delta;
      const tau = f.dur > 0 ? Math.min(1, f.t / f.dur) : 1;
      const p = this.flightPose(f, tau, this.fp);
      if (tau >= 1) {
        this.flight = null;
        this.target.copy(this.goalTarget);
        this.distance = this.goalDistance;
        this.pitch = this.goalPitch;
        this.yaw = this.goalYaw;
        this.sync(delta, this.goalFov);
        return;
      }
      this.target.set(p.x, p.y, p.z);
      this.distance = p.d;
      this.pitch = p.pitch;
      this.yaw = p.yaw;
      this.sync(delta, p.fov);
      return;
    }
    const g = this.glide;
    if (g) {
      g.t += delta;
      const u = g.dur > 0 ? g.t / g.dur : 1;
      glidePose(g.from, g.to, u, g.lift, this.gp);
      this.target.set(this.gp.x, this.gp.y, this.gp.z);
      const s = minJerk(u);
      if (g.arc) {
        const w = s * (1 - s);
        this.target.x += w * (2 * g.arc[0] - g.from.x - g.to.x);
        this.target.y += w * (2 * g.arc[1] - g.from.y - g.to.y);
        this.target.z += w * (2 * g.arc[2] - g.from.z - g.to.z);
      }
      this.distance = u <= 0 ? g.from.d : u >= 1 ? g.to.d : this.gp.d;
      const turn = shortestArc(g.from.yaw, this.goalYaw);
      this.yaw = u >= 1 ? this.goalYaw : this.free ? wrapAngle(g.from.yaw + turn * s) : g.from.yaw + turn * s;
      this.pitch = THREE.MathUtils.lerp(g.from.pitch, this.goalPitch, s);
      if (u >= 1) this.glide = null;
      this.sync(delta, THREE.MathUtils.lerp(g.from.fov, this.goalFov, s));
      return;
    }
    if (this.chase) this.stepChase(delta);
    const glued = this.grabbing || this.chase !== null;
    const k = glued ? 1 : 1 - Math.exp(-delta * 6);
    const zoom = 1 - Math.exp(-delta * this.zoomRate);
    if (this.knots.length && this.distance !== this.goalDistance && zoom > 0 && zoom < 1)
      this.distance = Math.exp(THREE.MathUtils.lerp(this.logDistance, this.pendingLogDistance, zoom));
    else this.distance += (this.goalDistance - this.distance) * zoom;
    this.pitch += (this.goalPitch - this.pitch) * zoom;
    if (this.free) this.yaw = wrapAngle(this.yaw + shortestArc(this.yaw, this.goalYaw) * k);
    else this.yaw += (this.goalYaw - this.yaw) * k;
    const fov = this.camera.fov + (this.goalFov - this.camera.fov) * zoom;
    const a = this.anchor;
    if (a && !glued && this.holdAnchor(a, fov)) {
      // every frame: target = A − hit(cursor, RENDERED pose), so the anchor never swims; the collision lift and boom
      // are settled for this frame by sync, then the target is solved once more against exactly what is drawn
      this.target.y += (this.goalTarget.y - this.target.y) * k;
      const lift = this.lift, clear = this.clearance;
      this.sync(delta, fov);
      if (this.holdAnchor(a, fov)) this.place();
      const settled = Math.abs(this.distance - this.goalDistance) <= 1e-7 * this.goalDistance && Math.abs(this.goalPitch - this.pitch) < 1e-8
        && Math.abs(shortestArc(this.yaw, this.goalYaw)) < 1e-8 && Math.abs(this.goalFov - fov) < 1e-7
        && this.lift === this.liftGoal && Math.abs(this.lift - lift) < 1e-9
        && (this.clearance === Infinity || Math.abs(this.clearance - clear) < 1e-6 * this.distance);
      // the zoom ends where the drawn pose holds the anchor (a lifted boom's goal is not the semantic pose's)
      if (settled) { this.anchor = null; this.goalTarget.x = this.target.x; this.goalTarget.z = this.target.z; }
      return;
    }
    if (a) this.anchor = null;
    this.target.lerp(this.goalTarget, k);
    this.sync(delta, fov);
  }

  /** Re-seat the drawn camera on the current target with this frame's lift and boom (no collision update). */
  private place(): void {
    const b = this.breath, dist = this.distance * (1 + b.k);
    const x = this.target.x + b.dx, y = this.target.y, z = this.target.z + b.dz;
    const pitch = this.drawnPitch(y, Math.min(this.clearance, dist)), cp = Math.cos(pitch);
    this.offset.set(Math.sin(this.yaw) * cp, Math.sin(pitch), Math.cos(this.yaw) * cp).multiplyScalar(dist);
    this.camera.position.set(x, y, z).addScaledVector(this.offset, this.clearance < dist ? this.clearance / dist : 1);
    this.camera.lookAt(x, y, z);
    this.syncedTarget.copy(this.target);
  }

  /** Swept-safe share of the boom target→eye at (yaw, pitch, dist) (1 = clear). */
  private boomFraction(x: number, y: number, z: number, dist: number, yaw: number, pitch: number): number {
    const bvh = this.bvh;
    if (!bvh) return 1;
    const cp = Math.cos(pitch);
    const ex = x + Math.sin(yaw) * cp * dist, ey = y + Math.sin(pitch) * dist, ez = z + Math.cos(yaw) * cp * dist;
    // Start the boom sweep clear of the target landmark itself so framing a cliff or crag never collapses the camera to 0.1 m.
    const startD = Math.min(dist * 0.12, 30);
    const sFrac = dist > 1e-4 ? startD / dist : 0;
    const sx = x + (ex - x) * sFrac, sy = y + (ey - y) * sFrac, sz = z + (ez - z) * sFrac;
    const subFrac = sweepSphereOcclusionBVH(bvh, sx, sy, sz, ex, ey, ez, 3);
    return subFrac < 1 ? sFrac + (1 - sFrac) * subFrac : 1;
  }

  /** True when the camera eye at `(ex, ey, ez)` stands clear of solid geometry (neither grazing nor inside stone). */
  private eyeClearAt(ex: number, ey: number, ez: number, radius = EYE_CLEARANCE_RADIUS): boolean {
    const bvh = this.bvh;
    if (!bvh || !bvh.nodes.length) return true;
    return !sphereIntersectsOcclusionBVH(bvh, ex, ey, ez, radius) && pointInsideOcclusionBVH(bvh, ex, ey, ez) === null;
  }

  /** True when the eye along `(yaw, pitch)` at `dist` from `(x, y, z)` stands clear of solid geometry. */
  private eyeClear(x: number, y: number, z: number, dist: number, yaw: number, pitch: number, radius = EYE_CLEARANCE_RADIUS): boolean {
    const cp = Math.cos(pitch);
    return this.eyeClearAt(x + Math.sin(yaw) * cp * dist, y + Math.sin(pitch) * dist, z + Math.cos(yaw) * cp * dist, radius);
  }

  /**
   * Largest distance `<= dist` (down to `min(dist, 20)`) where the camera eye stands clear of solid geometry.
   * Walks inward from `dist` rather than outward from `target`, so a mid-boom arch or pier far ahead of a sky-high
   * eye never yanks the camera forward across the span.
   */
  private clearEyeDistance(x: number, y: number, z: number, dist: number, yaw: number, pitch: number): number {
    const minD = Math.min(dist, 20);
    if (this.eyeClear(x, y, z, dist, yaw, pitch)) return dist;
    const step = 2.0;
    let lo = minD, hi = dist, found = false;
    for (let d = dist - step; d >= minD; d -= step) {
      if (this.eyeClear(x, y, z, d, yaw, pitch)) { lo = d; hi = Math.min(dist, d + step); found = true; break; }
    }
    if (!found) return minD;
    for (let i = 0; i < 6; i++) {
      const mid = (lo + hi) * 0.5;
      if (this.eyeClear(x, y, z, mid, yaw, pitch)) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /**
   * The pitch the camera is DRAWN at for a target `y` high and a boom `d` long: the semantic pitch plus the collision
   * lift, raised further only if the eye would otherwise sink within EYE_ABOVE_SEA of the water (a look up from the
   * Waterline carried into a chase of a hull on the sea, say).
   */
  private drawnPitch(y: number, d: number): number {
    const pitch = Math.min(rad(89), this.pitch + this.lift);
    if (!(d > 0)) return pitch;
    const need = (this.seaLevel + EYE_ABOVE_SEA - y) / d;
    return need > -1 && need < 1 ? Math.max(pitch, Math.asin(need)) : pitch;
  }

  /**
   * Collision pitch lift: begin lifting smoothly (≤ 15°, in 2.5° steps) as the camera eye enters a soft cushion
   * around solid geometry, and relax back down once a wider cushion is clear. If the eye would breach its hard
   * clearance radius while a valid lift within COLLISION_LIFT_MAX already clears it at full distance, raise `lift`
   * immediately to the minimum clearing angle so the eye rides smoothly up the slope instead of snapping backward.
   */
  private updateLift(delta: number, x: number, y: number, z: number, dist: number): void {
    const clear = (l: number, r = EYE_CLEARANCE_RADIUS) => this.eyeClear(x, y, z, dist, this.yaw, Math.min(rad(89), this.pitch + l), r);
    const cushion = liftCushion(dist);
    const hyst = cushion + (EYE_HYSTERESIS_RADIUS - EYE_LIFT_CUSHION);
    if (!clear(this.liftGoal, cushion)) {
      let l = this.liftGoal;
      while (l < COLLISION_LIFT_MAX - 1e-9) { l = Math.min(COLLISION_LIFT_MAX, l + LIFT_STEP); if (clear(l, cushion)) break; }
      // If a close-in eye still hits tall stone (e.g. a bridge abutment) at +15°, climb further before retracting.
      if (!clear(l, EYE_CLEARANCE_RADIUS)) {
        while (l < EYE_ESCAPE_LIFT_MAX - 1e-9) { l = Math.min(EYE_ESCAPE_LIFT_MAX, l + LIFT_STEP); if (clear(l, cushion)) break; }
      }
      this.liftGoal = l;
    } else if (this.liftGoal > 0) {
      const l = Math.max(0, this.liftGoal - LIFT_STEP);
      if (clear(l, hyst)) this.liftGoal = l;
    }
    if (delta > 0) {
      const rate = this.liftGoal > this.lift ? 10 : 4;
      this.lift += (this.liftGoal - this.lift) * (1 - Math.exp(-delta * rate));
      if (Math.abs(this.lift - this.liftGoal) < 1e-5) this.lift = this.liftGoal;
      // Hard safety floor on lift: if lifting up to EYE_ESCAPE_LIFT_MAX clears the eye at full distance, ride up the
      // slope to the minimum clearing angle rather than letting `clearance` snap horizontally across a ramp or wall.
      if (!clear(this.lift, EYE_CLEARANCE_RADIUS) && clear(EYE_ESCAPE_LIFT_MAX, EYE_CLEARANCE_RADIUS)) {
        let lo = this.lift, hi = EYE_ESCAPE_LIFT_MAX;
        for (let i = 0; i < 8; i++) {
          const mid = (lo + hi) * 0.5;
          if (clear(mid, EYE_CLEARANCE_RADIUS)) hi = mid;
          else lo = mid;
        }
        this.lift = hi;
        if (this.liftGoal < hi) this.liftGoal = Math.min(EYE_ESCAPE_LIFT_MAX, Math.ceil(hi / LIFT_STEP) * LIFT_STEP);
      }
    }
  }

  private sync(delta = 0, fov = this.camera.fov): void {
    const sb = this.syncedBreath, b0 = this.breath;
    if (this.clearance === Infinity && this.lift === 0 && this.liftGoal === 0 && this.camera.fov === fov && this.syncedDistance === this.distance
      && this.syncedPitch === this.pitch && this.syncedYaw === this.yaw && this.syncedTarget.equals(this.target)
      && sb.k === b0.k && sb.dx === b0.dx && sb.dz === b0.dz) return;
    sb.k = b0.k; sb.dx = b0.dx; sb.dz = b0.dz;
    this.syncedDistance = this.distance;
    this.syncedPitch = this.pitch;
    this.syncedYaw = this.yaw;
    this.syncedTarget.copy(this.target);
    const b = this.breath;
    const dist = this.distance * (1 + b.k);
    const x = this.target.x + b.dx, y = this.target.y, z = this.target.z + b.dz;
    const collide = this.bvh !== null && this.rail === null;
    if (collide) this.updateLift(delta, x, y, z, dist);
    else { this.lift = this.liftGoal = 0; this.clearance = Infinity; }
    const pitch = this.drawnPitch(y, Math.min(this.clearance, dist)), cp = Math.cos(pitch);
    this.offset.set(Math.sin(this.yaw) * cp, Math.sin(pitch), Math.cos(this.yaw) * cp).multiplyScalar(dist);
    this.camera.position.set(x, y, z).add(this.offset);
    if (collide) {
      const eye = this.camera.position;
      const limit = this.clearEyeDistance(x, y, z, dist, this.yaw, pitch);
      const blocked = limit < dist;
      if (blocked || this.clearance !== Infinity) {
        const cur = Math.min(this.clearance, dist);
        if (limit < cur) {
          this.clearance = delta > 0 ? Math.min(cur + (limit - cur) * (1 - Math.exp(-delta * 14)), limit + RETRACT_SLACK) : limit;
        } else {
          const next = THREE.MathUtils.lerp(cur, limit, -Math.expm1(-delta * 7));
          this.clearance = this.eyeClear(x, y, z, next, this.yaw, pitch) ? next : cur;
        }
        if (!blocked && dist - this.clearance < 1e-4) this.clearance = Infinity;
        else eye.set(x, y, z).addScaledVector(this.offset, this.clearance / dist);
      }
    }
    this.camera.lookAt(x, y, z);
    const near = Math.min(this.clearance * 0.1, Math.max(1, Math.min(this.clearance, dist) * 0.05)), far = dist * 12;
    if (this.camera.near !== near || this.camera.far !== far || this.camera.fov !== fov) {
      this.camera.fov = fov;
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
  }
}
