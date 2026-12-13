import * as THREE from "three";
import type { CameraAltitudeKnot, LayoutCamera } from "../layout/types";
import { sweepSphereOcclusionBVH, type OcclusionBVH } from "./bvh";

const rad = THREE.MathUtils.degToRad;
export interface CameraPreset {
  composition?: { camera: LayoutCamera; seaLevel: number; semanticDistance: number; pitchOffsetDeg: number };
  target: [number, number, number]; distance: number; fovDeg: number; pitchDeg: number; yawDeg: number;
}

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

export interface GlideOptions {
  /** Duration override (ms); default grows with travel (glideSeconds). */
  ms?: number;
  /** Mid-flight distance bump as a share (0.12 = 12 % further out); default craneLift(travel). Negative pushes in. */
  lift?: number;
  reducedMotion?: boolean;
  /** World-space quadratic Bézier control point for the shoulder sweep. */
  arc?: [number, number, number];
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

interface Angles { yaw: number; pitch: number; fov: number }
interface Glide {
  from: Angles & { x: number; y: number; z: number; d: number };
  to: { x: number; y: number; z: number; d: number };
  t: number; dur: number; lift: number; arc: GlideOptions["arc"];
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

export class CameraRig {
  readonly target = new THREE.Vector3();
  distance = 720;
  pitch = THREE.MathUtils.degToRad(35);
  yaw = THREE.MathUtils.degToRad(45);
  minDistance = 90;
  maxDistance = 900;
  /** Ground-plane pan bounds (x,z). */
  bounds = new THREE.Box2(new THREE.Vector2(-600, -600), new THREE.Vector2(600, 600));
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
  private bvh: OcclusionBVH | null = null;
  private clearance = Infinity;
  seaLevel = 0;
  get hasAltitudeCurve(): boolean { return this.knots.length > 0; }
  get atlasMix(): number { return THREE.MathUtils.smoothstep(this.pitch, 0.45, 0.86); }
  /** Rendered yaw relative to the layout's base yaw (radians; within ±yawHalfRange): the proscenium's parallax. */
  get yawOffset(): number { return this.yaw - this.baseYaw; }
  /** Half the permitted orbit (radians, ±40° on v3). */
  get yawRange(): number { return this.yawHalfRange; }
  get logDistance(): number { return Math.log(this.distance); }
  get pendingLogDistance(): number { return Math.log(this.goalDistance); }
  get pendingYaw(): number { return this.goalYaw; }
  get pendingPitch(): number { return this.goalPitch; }
  get pendingFov(): number { return this.goalFov; }
  private zoomRate = 6;
  private readonly offset = new THREE.Vector3();
  private glide: Glide | null = null;
  private readonly gp = { x: 0, y: 0, z: 0, d: 0 };
  /**
   * A render-only breath on top of the pose (idle breath, home "here you are"): distance share and a
   * ground offset (m). It never moves the goal, so isAt() and the pan clamp are unaffected.
   */
  readonly breath = { k: 0, dx: 0, dz: 0 };
  /** Bumped by every user pan or zoom (not by glides): follow / watch / idle read it to let go. */
  inputEpoch = 0;
  stopEpoch = 0;
  get pendingDistance(): number { return this.goalDistance; }

  /** Stop both scripted motion and the damped chase at the rendered pose. */
  stop(): void {
    this.holdPose();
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
    this.minDistance = config.minDistance ?? this.knots[0]?.distance ?? this.minDistance;
    this.maxDistance = config.maxDistance ?? this.knots.at(-1)?.distance ?? this.maxDistance;
  }

  setAltitudeCoupling(enabled: boolean): void { this.coupled = enabled; }

  setOcclusionBVH(bvh: OcclusionBVH | null): void {
    this.bvh = bvh;
    this.clearance = Infinity;
    this.syncedDistance = NaN;
    this.sync();
  }

  orbit(deltaYawRad: number): void {
    this.cancelGlide();
    this.inputEpoch++;
    const range = this.yawHalfRange, band = Math.min(range, rad(6));
    const current = this.goalYaw - this.baseYaw, sign = Math.sign(deltaYawRad);
    const free = Math.max(0, range - band - sign * current);
    const resisted = Math.max(0, Math.abs(deltaYawRad) - free);
    const remaining = Math.max(0, range - sign * current - free);
    const step = Math.min(free, Math.abs(deltaYawRad)) + remaining * -Math.expm1(-resisted / (band || 1));
    this.goalYaw = this.baseYaw + THREE.MathUtils.clamp(current + sign * step, -range, range);
  }

  applyPreset(p: CameraPreset, immediate = false): void {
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
    this.goalYaw = rad(p.yawDeg);
    this.goalFov = p.fovDeg;
    this.glide = null;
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
   * zoom cancels the glide where it stands; a later glideTo or applyPreset replaces it.
   */
  glideTo(p: CameraPreset, opts: GlideOptions = {}): void {
    if (opts.reducedMotion) return this.applyPreset(p, true);
    const from = { yaw: this.yaw, pitch: this.pitch, fov: this.camera.fov, x: this.target.x, y: this.target.y, z: this.target.z, d: this.distance };
    this.applyPreset(p);
    const to = { x: this.goalTarget.x, y: this.goalTarget.y, z: this.goalTarget.z, d: this.goalDistance };
    const travel = glideTravel(from.x, from.z, from.d, to.x, to.z, to.d);
    const lift = opts.lift ?? craneLift(travel);
    if (!travel && !lift && !opts.arc && from.y === to.y && from.yaw === this.goalYaw
      && from.pitch === this.goalPitch && from.fov === this.goalFov) return;
    this.glide = { arc: opts.arc, from, to, t: 0, dur: (opts.ms ?? glideSeconds(travel) * 1000) / 1000, lift };
  }

  /** True while a glide is running. */
  get gliding(): boolean { return this.glide !== null; }

  /** Stop a running glide where it stands (the chase then rests there). */
  cancelGlide(): void {
    if (this.glide) this.holdPose();
  }

  private holdPose(): void {
    this.goalPitch = this.pitch;
    this.goalYaw = this.yaw;
    this.goalFov = this.camera.fov;
    this.glide = null;
    this.goalTarget.copy(this.target);
    this.goalDistance = this.distance;
  }

  /**
   * Steer the goal's ground point without counting as user input (follow mode). Clamped like a pan;
   * cancels a glide.
   */
  steer(x: number, z: number): void {
    this.cancelGlide();
    this.goalTarget.x = THREE.MathUtils.clamp(x, this.bounds.min.x, this.bounds.max.x);
    this.goalTarget.z = THREE.MathUtils.clamp(z, this.bounds.min.y, this.bounds.max.y);
  }

  pan(dxWorld: number, dzWorld: number): void {
    this.cancelGlide();
    this.inputEpoch++;
    this.goalTarget.x = THREE.MathUtils.clamp(this.goalTarget.x + dxWorld, this.bounds.min.x, this.bounds.max.x);
    this.goalTarget.z = THREE.MathUtils.clamp(this.goalTarget.z + dzWorld, this.bounds.min.y, this.bounds.max.y);
  }

  zoom(factor: number, response = 6, immediate = false): void {
    this.zoomRate = response;
    this.cancelGlide();
    this.inputEpoch++;
    const distance = THREE.MathUtils.clamp(this.goalDistance * factor, this.minDistance * this.fitScale, this.maxDistance * this.fitScale);
    if (distance !== this.goalDistance && this.coupled && this.knots.length) {
      const a = altitudeAt(this.knots, distance / this.fitScale);
      this.goalPitch = rad(a.pitchDeg) + this.pitchOffset;
      this.goalFov = a.fovDeg;
    }
    this.goalDistance = distance;
    if (immediate) {
      this.distance = distance;
      this.pitch = this.goalPitch;
      this.sync(0, this.goalFov);
    }
  }

  /** Pending camera ray in right / forward coordinates. Reject the horizon on either side. */
  private ground(x: number, y: number, height: number): THREE.Vector3 | null {
    const cp = Math.cos(this.goalPitch), sp = Math.sin(this.goalPitch);
    const sy = Math.sin(this.goalYaw), cy = Math.cos(this.goalYaw);
    const scale = 2 * Math.tan(rad(this.goalFov) / 2) / height;
    const down = sp + y * scale * cp;
    if (this.goalPitch < rad(4) || down < 0.01) return null;
    const t = (this.goalTarget.y - this.seaLevel + this.goalDistance * sp) / down;
    if (!Number.isFinite(t) || t <= 0) return null;
    const right = x * scale * t, back = this.goalDistance * cp - t * (cp - y * scale * sp);
    return new THREE.Vector3(cy * right + sy * back, this.seaLevel, cy * back - sy * right);
  }

  zoomAt(factor: number, x: number, y: number, height: number): void {
    this.cancelGlide();
    const before = this.ground(x, y, height);
    const width = this.goalDistance * Math.tan(rad(this.goalFov) / 2);
    this.zoom(factor);
    const after = this.ground(x, y, height);
    if (before && after) {
      this.steer(this.goalTarget.x + before.x - after.x, this.goalTarget.z + before.z - after.z);
    } else {
      // Looking into sky, keep the horizontal anchor on the focal plane.
      const change = width - this.goalDistance * Math.tan(rad(this.goalFov) / 2);
      const shift = change * THREE.MathUtils.clamp(2 * x / height, -1, 1);
      this.steer(this.goalTarget.x + shift * Math.cos(this.goalYaw), this.goalTarget.z - shift * Math.sin(this.goalYaw));
    }
  }

  /** Is the rig headed for (or resting at) this framing? */
  isAt(p: CameraPreset): boolean {
    return Math.abs(this.goalPitch - rad(p.pitchDeg)) < 1e-5 && Math.abs(this.goalYaw - rad(p.yawDeg)) < 1e-5
      && Math.abs(this.goalFov - p.fovDeg) < 1e-5 && Math.abs(this.goalTarget.y - p.target[1]) < 0.5
      && Math.abs(this.goalDistance - p.distance) < 0.5
      && Math.abs(this.goalTarget.x - p.target[0]) < 0.5 && Math.abs(this.goalTarget.z - p.target[2]) < 0.5;
  }

  /** World units per screen pixel at the target (for pan speed). */
  worldPerPixel(viewportHeight: number): number {
    return (2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) / viewportHeight;
  }

  /** Screen-space drag → ground-plane delta (content follows the cursor), honouring yaw/pitch. */
  dragToWorld(dx: number, dy: number, height: number, x = 0, y = 0): [number, number] {
    this.cancelGlide();
    const a = this.ground(x, y, height), b = this.ground(x + dx, y + dy, height);
    if (a && b) return [a.x - b.x, a.z - b.z];
    const shift = THREE.MathUtils.clamp(-2 * dx / height, -1, 1) * this.goalDistance * Math.tan(rad(this.goalFov)/2);
    return [shift * Math.cos(this.goalYaw), -shift * Math.sin(this.goalYaw)];
  }

  update(delta: number): void {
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
      this.yaw = THREE.MathUtils.lerp(g.from.yaw, this.goalYaw, s);
      this.pitch = THREE.MathUtils.lerp(g.from.pitch, this.goalPitch, s);
      if (u >= 1) this.glide = null;
      this.sync(delta, THREE.MathUtils.lerp(g.from.fov, this.goalFov, s));
      return;
    }
    const k = 1 - Math.exp(-delta * 6);
    this.target.lerp(this.goalTarget, k);
    const zoom = 1 - Math.exp(-delta * this.zoomRate);
    if (this.knots.length && this.distance !== this.goalDistance && zoom > 0 && zoom < 1)
      this.distance = Math.exp(THREE.MathUtils.lerp(this.logDistance, this.pendingLogDistance, zoom));
    else this.distance += (this.goalDistance - this.distance) * zoom;
    this.pitch += (this.goalPitch - this.pitch) * zoom;
    this.yaw += (this.goalYaw - this.yaw) * k;
    this.sync(delta, this.camera.fov + (this.goalFov - this.camera.fov) * zoom);
  }

  private sync(delta = 0, fov = this.camera.fov): void {
    const sb = this.syncedBreath, b0 = this.breath;
    if (this.clearance === Infinity && this.camera.fov === fov && this.syncedDistance === this.distance && this.syncedPitch === this.pitch
      && this.syncedYaw === this.yaw && this.syncedTarget.equals(this.target)
      && sb.k === b0.k && sb.dx === b0.dx && sb.dz === b0.dz) return;
    sb.k = b0.k; sb.dx = b0.dx; sb.dz = b0.dz;
    this.syncedDistance = this.distance;
    this.syncedPitch = this.pitch;
    this.syncedYaw = this.yaw;
    this.syncedTarget.copy(this.target);
    const cp = Math.cos(this.pitch);
    const b = this.breath;
    const dist = this.distance * (1 + b.k);
    this.offset.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp).multiplyScalar(dist);
    this.camera.position.set(this.target.x + b.dx, this.target.y, this.target.z + b.dz).add(this.offset);
    if (this.bvh) {
      const eye = this.camera.position, x = this.target.x + b.dx, y = this.target.y, z = this.target.z + b.dz;
      // Start the boom sweep clear of the target landmark itself so framing a cliff or crag never collapses the camera to 0.1 m.
      const startD = Math.min(dist * 0.12, 30);
      const sFrac = dist > 1e-4 ? startD / dist : 0;
      const sx = x + (eye.x - x) * sFrac, sy = y + (eye.y - y) * sFrac, sz = z + (eye.z - z) * sFrac;
      const subFrac = sweepSphereOcclusionBVH(this.bvh, sx, sy, sz, eye.x, eye.y, eye.z, 3);
      const fraction = subFrac < 1 ? sFrac + (1 - sFrac) * subFrac : 1;
      // Hard safety limit inbound. Ease the boom back out after clearing a cliff.
      const limit = fraction < 1 ? Math.max(Math.min(dist, 20), dist * fraction) : dist;
      if (fraction < 1 || this.clearance !== Infinity) {
        this.clearance = limit <= this.clearance ? limit : THREE.MathUtils.lerp(this.clearance, limit, -Math.expm1(-delta * 7));
        if (fraction === 1 && dist - this.clearance < 1e-4) this.clearance = Infinity;
        else eye.set(x, y, z).addScaledVector(this.offset, this.clearance / dist);
      }
    }
    this.camera.lookAt(this.target.x + b.dx, this.target.y, this.target.z + b.dz);
    const near = Math.min(this.clearance * 0.1, Math.max(1, Math.min(this.clearance, dist) * 0.05)), far = dist * 12;
    if (this.camera.near !== near || this.camera.far !== far || this.camera.fov !== fov) {
      this.camera.fov = fov;
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
  }
}
