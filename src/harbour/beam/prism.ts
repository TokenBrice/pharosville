import * as THREE from "three";
import type { PsiComponentsReading } from "../model/types";

/**
 * THE PRISM OF THE PHAROS (P3-A): while the Pharos's record is open and its PSI reading is current and lit, four crisp
 * woodblock rays fan out of the lantern and decompose the live score: severity, breadth, stress breadth (the points
 * each takes off 100) and trend (the points it moves, either way). A ray's length is its component's magnitude on one
 * fixed scale (PRISM_FULL_PTS fills the longest ray; 0 points draws no ray); deductions tilt down toward the sea,
 * a trend that adds points back tilts up. Its DOM twin is the panel's "Points off 100" list.
 *
 * Craft laws: no pigment is One Scarlet or in its warm-hue guard (tested); by night the rays MAX-blend premultiplied
 * pigment held at or under PRISM_NIGHT_Y (Law 4: under the shaft's rung, the civic fires' neighbourhood); reduced
 * motion holds them perfectly still (no shimmer, and the fan never rotates). Built lazily, disposed whole.
 */
export type PrismKey = keyof PsiComponentsReading;
export const PRISM_KEYS: readonly PrismKey[] = ["severity", "breadth", "stressBreadth", "trend"];

/** Prussian slate, verdigris, muted indigo, antique brass: printed pigments, never the alarm band. */
export const PRISM_COLORS: Readonly<Record<PrismKey, string>> = {
  severity: "#3f5f7a",
  breadth: "#4f9a80",
  stressBreadth: "#5d6294",
  trend: "#b8963f",
};
/** Points at which a ray reaches its full length. */
export const PRISM_FULL_PTS = 20;
/** Ray length range (m) from the lantern, and the fan's half-spread / tilt (rad). */
export const PRISM_LEN = { min: 14, max: 96 } as const;
const FAN = [-0.33, -0.11, 0.11, 0.33] as const;
const TILT = 0.16;
/** Law 4: the brightest a ray may print at full night (linear luminance of the premultiplied pigment). */
export const PRISM_NIGHT_Y = 0.42;
/** Restrained alpha: by day, and by night (where it also premultiplies the MAX-blended pigment). */
export const PRISM_ALPHA = { day: 0.72, night: 0.45 } as const;

export interface PrismRaySpec {
  key: PrismKey;
  /** Signed points: negative takes points off 100, positive adds them back. */
  pts: number;
  /** Ray length (m); 0 when the component moves no points. */
  length: number;
  /** Yaw offset from the fan's axis and pitch (rad, + up). */
  yaw: number;
  pitch: number;
  color: string;
}

/** The four rays for these components, or [] when there are none (absent, never drawn as calm). */
export function prismRaySpecs(c: PsiComponentsReading | null | undefined): PrismRaySpec[] {
  if (!c) return [];
  return PRISM_KEYS.flatMap((key, i) => {
    const v = c[key];
    if (v == null || !Number.isFinite(v)) return [];
    const pts = key === "trend" ? v : -v;
    const k = Math.min(1, Math.abs(pts) / PRISM_FULL_PTS);
    const length = Math.abs(pts) < 0.005 ? 0 : PRISM_LEN.min + (PRISM_LEN.max - PRISM_LEN.min) * k;
    return [{ key, pts, length, yaw: FAN[i], pitch: pts > 0 ? TILT * 0.5 : -TILT * (0.4 + 0.6 * k), color: PRISM_COLORS[key] }];
  });
}

/** Linear luminance of a pigment as three loads it. */
export function linearY(hex: string): number {
  const c = new THREE.Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

/** The fragment's brightest point: the inner rule lifts pigment to mix(c, 1.25c + 0.06, 0.35); shimmer adds 4 % alpha. */
const RULE_K = 1.0875, RULE_LIFT = 0.021, SHIMMER = 0.04;
/** The night gain that holds a ray's premultiplied pigment (inner rule and shimmer included) at or under PRISM_NIGHT_Y. */
export function prismNightGain(hex: string): number {
  const a = PRISM_ALPHA.night * (1 + SHIMMER);
  return Math.max(0, Math.min(1, (PRISM_NIGHT_Y / a - RULE_LIFT) / Math.max(1e-4, RULE_K * linearY(hex))));
}
/** The brightest linear luminance a ray prints at full night with `gain` (the Law 4 proof). */
export function prismPeakNightY(hex: string, gain = prismNightGain(hex)): number {
  return (RULE_K * linearY(hex) * gain + RULE_LIFT) * PRISM_ALPHA.night * (1 + SHIMMER);
}

export const PRISM_VERT = /* glsl */ `
attribute float aRay;
attribute vec2 aQ;
uniform vec3 uOrigin;
uniform vec3 uDir[4];
uniform float uLen[4];
uniform float uWidth;
varying vec2 vQ;
varying float vRay;
void main() {
  int i = int(aRay + 0.5);
  vec3 d = uDir[0]; float len = uLen[0];
  if (i == 1) { d = uDir[1]; len = uLen[1]; }
  else if (i == 2) { d = uDir[2]; len = uLen[2]; }
  else if (i == 3) { d = uDir[3]; len = uLen[3]; }
  vec3 along = uOrigin + d * (len * aQ.x);
  vec3 side = cross(d, normalize(cameraPosition - along));
  side = side / max(length(side), 1e-4);
  float w = uWidth * (0.25 + 0.75 * aQ.x) * step(0.01, len);
  vQ = aQ; vRay = aRay;
  gl_Position = projectionMatrix * viewMatrix * vec4(along + side * (aQ.y * w), 1.0);
}`;

// a hand-cut ray: a flat pigment blade with a crisp (fwidth-antialiased) edge and a pale inner rule, thinning to the tip
export const PRISM_FRAG = /* glsl */ `
uniform vec3 uColor[4];
uniform float uAlpha;
uniform float uMaxBlend;
uniform float uShimmer;
uniform float uWbExposure;
varying vec2 vQ;
varying float vRay;
void main() {
  int i = int(vRay + 0.5);
  vec3 col = uColor[0];
  if (i == 1) col = uColor[1];
  else if (i == 2) col = uColor[2];
  else if (i == 3) col = uColor[3];
  float e = 1.0 - abs(vQ.y);
  float aa = fwidth(e) + 1e-4;
  float edge = smoothstep(0.0, aa * 1.5, e);
  float rule = 1.0 - smoothstep(0.0, aa * 2.0, abs(vQ.y) - 0.12);
  float tip = 1.0 - smoothstep(0.82, 1.0, vQ.x);
  float a = uAlpha * edge * tip * (1.0 + uShimmer);
  if (a < 0.004) discard;
  col = mix(col, col * 1.25 + 0.06, rule * 0.35) / max(uWbExposure, 1e-3);
  gl_FragColor = vec4(mix(col, col * a, uMaxBlend), a);
}`;

/** Four camera-facing blades (4 verts each) sharing one draw. */
function prismGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const ray: number[] = [], q: number[] = [], pos: number[] = [], idx: number[] = [];
  for (let r = 0; r < 4; r++) {
    for (const [x, y] of [[0, -1], [0, 1], [1, -1], [1, 1]]) { ray.push(r); q.push(x, y); pos.push(0, 0, 0); }
    const b = r * 4;
    idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
  }
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aRay", new THREE.Float32BufferAttribute(ray, 1));
  g.setAttribute("aQ", new THREE.Float32BufferAttribute(q, 2));
  g.setIndex(idx);
  return g;
}

export interface PrismFrame {
  lantern: THREE.Vector3;
  camera: THREE.Vector3;
  /** 0 day … 1 night (smoothstepped). */
  nightK: number;
  /** The lantern's lit level 0..1 (the rays bank with the fire). */
  litLevel: number;
  reduced: boolean;
  time: number;
}

/** The prism's mesh, owned by the beam system; hidden (0 draws) whenever it has no rays. */
export class PrismRays {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  private specs: PrismRaySpec[] = [];
  private readonly axis = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly gains: number[] = [1, 1, 1, 1];

  constructor(exposure: THREE.IUniform<number> = { value: 1 }) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: PRISM_VERT, fragmentShader: PRISM_FRAG,
      uniforms: {
        uOrigin: { value: new THREE.Vector3() },
        uDir: { value: [0, 1, 2, 3].map(() => new THREE.Vector3(1, 0, 0)) },
        uLen: { value: [0, 0, 0, 0] },
        uWidth: { value: 1.4 },
        uColor: { value: PRISM_KEYS.map((k) => new THREE.Color(PRISM_COLORS[k])) },
        uAlpha: { value: 0 },
        uMaxBlend: { value: 0 },
        uShimmer: { value: 0 },
        uWbExposure: exposure,
      },
      transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendEquation: THREE.AddEquation, blendEquationAlpha: THREE.AddEquation,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.material.name = "hb_beam_prism_wb";
    this.mesh = new THREE.Mesh(prismGeometry(), this.material);
    this.mesh.name = "beam-prism";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 22;
    this.mesh.visible = false;
  }

  /** The live components (null: no rays). */
  set(c: PsiComponentsReading | null): void {
    this.specs = prismRaySpecs(c);
    const u = this.material.uniforms;
    const len = u.uLen.value as number[];
    for (let i = 0; i < 4; i++) len[i] = 0;
    PRISM_KEYS.forEach((k, i) => {
      const s = this.specs.find((x) => x.key === k);
      (u.uColor.value as THREE.Color[])[i].set(PRISM_COLORS[k]);
      this.gains[i] = prismNightGain(PRISM_COLORS[k]);
      if (s) len[i] = s.length;
    });
    if (!this.specs.some((s) => s.length > 0)) this.mesh.visible = false;
  }

  get active(): boolean { return this.specs.some((s) => s.length > 0); }

  update(f: PrismFrame): void {
    const on = this.active && f.litLevel > 0.002;
    this.mesh.visible = on;
    if (!on) return;
    const u = this.material.uniforms;
    (u.uOrigin.value as THREE.Vector3).copy(f.lantern);
    // the fan opens across the view (to the screen's right of the tower), so all four read at once: a diagram, never
    // a rotating beam
    this.axis.set(f.camera.x - f.lantern.x, 0, f.camera.z - f.lantern.z);
    if (this.axis.lengthSq() < 1e-6) this.axis.set(0, 0, 1);
    this.axis.normalize().cross(this.up).negate();
    const base = Math.atan2(this.axis.z, this.axis.x);
    const dirs = u.uDir.value as THREE.Vector3[];
    const night = THREE.MathUtils.clamp(f.nightK, 0, 1);
    const maxBlend = night > 0.5;
    const gainMix = THREE.MathUtils.smoothstep(night, 0.3, 0.65);
    PRISM_KEYS.forEach((k, i) => {
      const s = this.specs.find((x) => x.key === k);
      const a = base + (s?.yaw ?? 0), p = s?.pitch ?? 0;
      dirs[i].set(Math.cos(a) * Math.cos(p), Math.sin(p), Math.sin(a) * Math.cos(p));
      (u.uColor.value as THREE.Color[])[i].set(PRISM_COLORS[k]).multiplyScalar(THREE.MathUtils.lerp(1, this.gains[i], gainMix));
    });
    u.uAlpha.value = THREE.MathUtils.lerp(PRISM_ALPHA.day, PRISM_ALPHA.night, night) * f.litLevel;
    u.uMaxBlend.value = maxBlend ? 1 : 0;
    this.material.blendEquation = maxBlend ? THREE.MaxEquation : THREE.AddEquation;
    this.material.blendEquationAlpha = THREE.AddEquation;
    // a faint optical shimmer (± 4 %), never under reduced motion
    u.uShimmer.value = f.reduced ? 0 : SHIMMER * Math.sin(f.time * 1.7);
    u.uWidth.value = Math.max(0.9, f.lantern.distanceTo(f.camera) * 0.006);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.specs = [];
  }
}
