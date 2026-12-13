import * as THREE from "three";
import type { HarbourMaterials } from "../world/materials";
import { buildGeometry, chainedKitMaterial, newPartMesh, type PartMesh } from "./figure-kit";
import { rng } from "./walkways";

/**
 * KOI (Phase 4, v3 archipelago) — declared decorative. A dozen woodblock koi glide lazily round the Stroll Garden's
 * Koi Lagoon in slow, smooth ovals, just under the surface, each on its own path, pace and direction. They carry and
 * imply no data. Pigments come only from the woodblock press (golden ochre, kinari ivory, Bengara calico, sumi ink):
 * never the alarm scarlet the Rule of One Scarlet reserves for market alarms.
 *
 * One instanced draw. The whole swim is posed in the vertex shader from one clock (no per-frame CPU); reduced motion
 * holds the clock, so every fish holds its pose. Drawn a little larger than life (≈ 1.3 m) so they read at garden zoom.
 */

/** The woodblock pigments a koi may wear (sRGB). */
export const KOI_PIGMENTS = {
  goldenOchre: "#d89b44",
  kinariIvory: "#f2e8cf",
  bengaraCalico: "#8c4a36",
  sumiInk: "#1a2834",
} as const;
type Pigment = keyof typeof KOI_PIGMENTS;
/** [ground, patch] per variety: kohaku-like calico, ogon gold, shiro and ki utsuri, a golden calico. */
const VARIETIES: ReadonlyArray<readonly [Pigment, Pigment]> = [
  ["kinariIvory", "bengaraCalico"], ["goldenOchre", "goldenOchre"], ["kinariIvory", "sumiInk"],
  ["goldenOchre", "sumiInk"], ["kinariIvory", "goldenOchre"], ["goldenOchre", "bengaraCalico"],
];

export const KOI_COUNT = 12;
const KOI_SCALE = 1.3;
/** The share of the lagoon's semi-axes a path may reach (the fish's own half-length stays clear of the bank). */
export const KOI_PATH_MAX = 0.7, KOI_PATH_MIN = 0.28;
/** Body centre below the lagoon surface (m): the back just breaks it. */
const KOI_DEPTH = 0.08;
const P_BODY = 0, P_PATCH = 1, P_TAIL = 2;

/** The lagoon's water: centre (x, z) and semi-axes (m), and its surface height. */
export interface KoiLagoon { x: number; z: number; rx: number; rz: number; y: number }

/** The lagoon from an island hole outline (its bounding ellipse). */
export function lagoonFrom(hole: ReadonlyArray<readonly [number, number]>, y = 0): KoiLagoon | null {
  if (hole.length < 3) return null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of hole) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, rx: (x1 - x0) / 2, rz: (z1 - z0) / 2, y };
}

/** One fish's path: start angle, angular speed (rad/s, signed: the way round), path scale, sway phase. */
export interface KoiPath { phase: number; speed: number; scale: number; sway: number }

export function koiPaths(n = KOI_COUNT, seed = 71): KoiPath[] {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => ({
    phase: r() * Math.PI * 2,
    // a lazy glide: one lap in 70-150 s, most clockwise, a few the other way
    speed: (2 * Math.PI / (70 + r() * 80)) * (i % 4 === 3 ? -1 : 1),
    scale: KOI_PATH_MIN + (KOI_PATH_MAX - KOI_PATH_MIN) * ((i + r() * 0.8) / n),
    sway: r() * Math.PI * 2,
  }));
}

/** CPU mirror of the shader's path (x, z) at clock t: an oval breathing slowly in and out. */
export function koiAt(l: KoiLagoon, p: KoiPath, t: number): [number, number] {
  const a = p.phase + p.speed * t, s = p.scale * (1 + 0.08 * Math.sin(0.23 * t + p.sway));
  return [l.x + l.rx * s * Math.cos(a), l.z + l.rz * s * Math.sin(a)];
}

function koiGeometry(): THREE.BufferGeometry {
  const m: PartMesh = newPartMesh();
  const white = new THREE.Color(1, 1, 1);
  const push = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, part: number) => {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    for (const v of [a, b, c]) { m.pos.push(v.x, v.y, v.z); m.nor.push(n.x, n.y, n.z); m.col.push(white.r, white.g, white.b); m.part.push(part); }
  };
  // a lofted spindle along +z (head forward): rings of 6, wider than tall (a koi seen from above)
  const rings: Array<[number, number]> = [[0.5, 0.05], [0.4, 0.12], [0.18, 0.17], [-0.08, 0.15], [-0.3, 0.09], [-0.42, 0.04]];
  const N = 6;
  const at = (k: number, j: number) => {
    const [z, r] = rings[k], a = (j / N) * Math.PI * 2;
    return new THREE.Vector3(Math.sin(a) * r, Math.cos(a) * r * 0.62, z);
  };
  // the patch: the back saddle from behind the head to the tail root (upper half of the middle rings)
  const patch = (k: number, j: number) => k >= 1 && k <= 3 && (j <= 1 || j >= N - 1);
  for (let k = 0; k < rings.length - 1; k++) for (let j = 0; j < N; j++) {
    const a = at(k, j), b = at(k, j + 1), c = at(k + 1, j + 1), d = at(k + 1, j), part = patch(k, j) ? P_PATCH : P_BODY;
    push(a, d, c, part); push(a, c, b, part);
  }
  const nose = new THREE.Vector3(0, 0, 0.56), root = new THREE.Vector3(0, 0, -0.46);
  for (let j = 0; j < N; j++) { push(nose, at(0, j), at(0, j + 1), P_PATCH); push(root, at(rings.length - 1, j + 1), at(rings.length - 1, j), P_BODY); }
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  // a flowing tail (it sways) and two pectoral fins, both sides drawn
  for (const s of [-1, 1]) {
    push(V(0, 0.01, -0.42), V(s * 0.24, 0.01, -0.78), V(s * 0.04, 0.01, -0.66), P_TAIL);
    push(V(0, 0.01, -0.42), V(s * 0.04, 0.01, -0.66), V(s * 0.24, 0.01, -0.78), P_TAIL);
    push(V(s * 0.12, -0.02, 0.26), V(s * 0.3, -0.03, 0.12), V(s * 0.13, -0.02, 0.1), P_BODY);
    push(V(s * 0.12, -0.02, 0.26), V(s * 0.13, -0.02, 0.1), V(s * 0.3, -0.03, 0.12), P_BODY);
  }
  return buildGeometry(m);
}

const VERTEX_HEAD = /* glsl */ `
attribute float aPart;
attribute vec4 aKoi;     // x start angle, y angular speed (rad/s), z path scale, w sway phase
attribute vec3 aKoiA;    // ground pigment (linear)
attribute vec3 aKoiB;    // patch pigment (linear)
uniform float uKoiT;     // swim clock (s): held under reduced motion
uniform vec4 uKoiL;      // lagoon centre x, z, semi-axes x, z
uniform vec2 uKoiY;      // body centre height, scale
vec3 koiPose(vec3 p, float dir) {
  float a = aKoi.x + aKoi.y * uKoiT, s = aKoi.z * (1.0 + 0.08 * sin(0.23 * uKoiT + aKoi.w));
  // the way it swims: the oval's tangent (the sign of the speed picks the way round)
  vec2 t = vec2(-uKoiL.z * sin(a), uKoiL.w * cos(a)) * sign(aKoi.y);
  float yaw = atan(t.x, t.y);
  vec3 q = p * (dir > 0.5 ? 1.0 : uKoiY.y);
  // a lazy S-sway, the tail swinging most
  float w = sin(uKoiT * 2.6 + aKoi.w + p.z * 4.0) * (0.06 + (aPart > 1.5 ? 0.14 : 0.0)) * clamp(0.6 - p.z, 0.0, 1.2);
  if (dir < 0.5) q.x += w * uKoiY.y;
  float c = cos(yaw), sn = sin(yaw);
  q = vec3(q.x * c + q.z * sn, q.y, -q.x * sn + q.z * c);
  if (dir > 0.5) return q;
  return q + vec3(uKoiL.x + uKoiL.z * s * cos(a), uKoiY.x, uKoiL.y + uKoiL.w * s * sin(a));
}
`;

export class Koi {
  readonly mesh: THREE.InstancedMesh;
  readonly uniforms = {
    uKoiT: { value: 0 },
    uKoiL: { value: new THREE.Vector4() },
    uKoiY: { value: new THREE.Vector2(0, KOI_SCALE) },
  };
  readonly paths: KoiPath[];

  constructor(readonly lagoon: KoiLagoon, mats: HarbourMaterials, n = KOI_COUNT, seed = 71) {
    this.paths = koiPaths(n, seed);
    this.uniforms.uKoiL.value.set(lagoon.x, lagoon.z, lagoon.rx, lagoon.rz);
    this.uniforms.uKoiY.value.set(lagoon.y - KOI_DEPTH, KOI_SCALE);
    const geo = koiGeometry();
    const path = new Float32Array(n * 4), ga = new Float32Array(n * 3), gb = new Float32Array(n * 3);
    const c = new THREE.Color();
    this.paths.forEach((p, i) => {
      path.set([p.phase, p.speed, p.scale, p.sway], i * 4);
      const [ground, spot] = VARIETIES[i % VARIETIES.length];
      c.set(KOI_PIGMENTS[ground]); ga.set([c.r, c.g, c.b], i * 3);
      c.set(KOI_PIGMENTS[spot]); gb.set([c.r, c.g, c.b], i * 3);
    });
    geo.setAttribute("aKoi", new THREE.InstancedBufferAttribute(path, 4));
    geo.setAttribute("aKoiA", new THREE.InstancedBufferAttribute(ga, 3));
    geo.setAttribute("aKoiB", new THREE.InstancedBufferAttribute(gb, 3));
    const mat = chainedKitMaterial(mats, "koi", {
      vertexHead: VERTEX_HEAD,
      vertexPose: "transformed = koiPose(transformed, 0.0);",
      normalPose: "objectNormal = normalize(koiPose(objectNormal, 1.0));",
      colorPose: "#ifdef USE_COLOR\n  vColor.rgb = aPart > 0.5 && aPart < 1.5 ? aKoiB : aKoiA;\n  if (aPart > 1.5) vColor.rgb = mix(aKoiA, vec3(0.95, 0.92, 0.85), 0.35);\n#endif",
      uniforms: this.uniforms,
    }, THREE.DoubleSide);
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.name = "life-koi";
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    const id = new THREE.Matrix4();
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, id);
  }

  /** @param moving false under reduced motion: every fish holds its pose */
  update(dt: number, moving: boolean): void {
    if (moving) this.uniforms.uKoiT.value += dt;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
