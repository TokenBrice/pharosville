/**
 * Smeared sail reflections (v3 woodblock sea): ONE InstancedMesh of at most MAX_SAIL_REFLECTIONS flat water-plane
 * streak quads. Each streak starts under a hull and runs toward the viewer, as long as the mirrored mast would
 * reach on the water from this camera height (D·h / (H + h)), and is printed as a tapered stack of broken
 * horizontal woodblock ovals alternating #031934 ink and the live sail colour.
 *
 * The quads are view-aligned in the water plane only (never billboards), so they lie flat under rolling hulls and
 * read the same from the Waterline to the Atlas (where they shrink to short dabs on their own).
 */
import * as THREE from "three";
import { WB_INK_GLSL, WOODBLOCK_OBJECT_IDS, woodblockGlobals } from "../world/shaders/woodblock";
import { FLEET_DATA_TEXELS, FLEET_PAINT_TEXELS, fleetUniformsOf } from "../fleet/fleet-material";

export const MAX_SAIL_REFLECTIONS = 160;
/** Ink of the dark ovals between the sail-coloured ones. */
export const REFLECTION_INK = "#031934";
/** Height above mean sea level of the streak plane (m): clear of calm-harbour swell, under every hull. */
export const REFLECTION_Y = 0.32;

export interface SailReflectionInput {
  x: number;
  z: number;
  /** Rig height above the waterline (m). */
  mast: number;
  /** Sail spread across (m). */
  width: number;
  /** Linear sail colour. */
  r: number; g: number; b: number;
  /** Sail set 0 (struck) … 1 (full). */
  set: number;
  seed: number;
}

/** Length on the water (m) of a mast of height h mirrored at horizontal distance d from a camera at height H. */
export function reflectionLength(h: number, d: number, camHeight: number): number {
  const H = Math.max(1, camHeight);
  return Math.max(0, (d * h) / (H + h));
}

const toward = new THREE.Vector3(), across = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), origin = new THREE.Vector3();

/**
 * Instance matrix of one streak: local quad x ∈ [-0.5, 0.5] spans `width` across the view, local z ∈ [0, 1] runs
 * `length` from the hull toward the camera, y is the water plane. Returns the length used.
 */
export function sailReflectionMatrix(out: THREE.Matrix4, s: Pick<SailReflectionInput, "x" | "z" | "mast" | "width">, cam: THREE.Vector3, y = REFLECTION_Y): number {
  let dx = cam.x - s.x, dz = cam.z - s.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-3) { dx = 0; dz = 1; } else { dx /= d; dz /= d; }
  const len = Math.min(reflectionLength(s.mast, d, cam.y - y), s.mast * 3.2, Math.max(0, d - 2));
  toward.set(dx, 0, dz);
  across.set(dz, 0, -dx);   // right of the streak as seen from the camera
  origin.set(s.x + dx * s.width * 0.15, y, s.z + dz * s.width * 0.15);
  out.makeBasis(across.multiplyScalar(s.width), up, toward.multiplyScalar(Math.max(len, 1e-3)));
  out.setPosition(origin);
  return len;
}

/** Nearest-first selection of at most `max` candidates by squared horizontal distance to the camera. */
export function nearestReflections<T extends { x: number; z: number }>(items: readonly T[], cam: THREE.Vector3, max = MAX_SAIL_REFLECTIONS): T[] {
  if (items.length <= max) return items.slice();
  return items
    .map((it) => ({ it, d: (it.x - cam.x) ** 2 + (it.z - cam.z) ** 2 }))
    .sort((a, b) => a.d - b.d)
    .slice(0, max)
    .map((e) => e.it);
}

const VERT = /* glsl */ `
in vec2 aSail;   // x sail set, y seed
out vec2 vUv;
out vec3 vSail;
out vec2 vSet;
void main() {
  vUv = vec2(position.x + 0.5, position.z);
#ifdef USE_INSTANCING_COLOR
  vSail = instanceColor;
#else
  vSail = vec3(0.8, 0.76, 0.66);
#endif
  vSet = aSail;
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
#ifndef HB_LITE
layout(location = 1) out vec4 gInk;
#endif
in vec2 vUv;
in vec3 vSail;
in vec2 vSet;
uniform vec3 uInk;
uniform float uWbExposure, uStrength, uNight, uAtlasMix;
${WB_INK_GLSL}
float wbHash(vec2 p) { return fract(sin(dot(p, vec2(41.37, 289.11))) * 43758.5453); }
void main() {
  float v = vUv.y, u = vUv.x - 0.5;
  // tapered stack of broken horizontal ovals: widest under the hull, thinning toward the viewer
  float taper = mix(0.5, 0.14, v);
  float n = 7.0, k = floor(v * n), f = fract(v * n) - 0.5;
  float jitter = (wbHash(vec2(k, vSet.y)) - 0.5) * 0.18;
  float o = length(vec2((u + jitter) / taper, f * 2.3));
  float aa = fwidth(o) + 1e-3;
  float oval = 1.0 - smoothstep(0.86 - aa, 0.86 + aa, o);
  float keep = step(0.22, wbHash(vec2(k + 7.0, vSet.y)));
  float ink = mod(k, 2.0);
  vec3 sail = vSail * mix(0.58, 0.32, uNight);
  vec3 col = mix(sail, uInk * mix(1.0, 0.6, uNight), ink);
  float a = oval * keep * (1.0 - smoothstep(0.55, 1.0, v)) * smoothstep(0.0, 0.08, v) * vSet.x * uStrength * (1.0 - 0.65 * uAtlasMix);
  if (a < 0.004) discard;
  gColor = vec4(col / max(uWbExposure, 1e-3), a);
#ifndef HB_LITE
  // match the sea's own ink texel: blending it over itself leaves the press data intact
  gInk = wbInkTexel(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0), ${WOODBLOCK_OBJECT_IDS.sea.toFixed(1)}, 0.0, 0.0, 0.0);
#endif
}
`;

export class SailReflectionSystem {
  readonly mesh: THREE.InstancedMesh;
  readonly material: THREE.ShaderMaterial;
  private readonly sail: THREE.InstancedBufferAttribute;
  private readonly m = new THREE.Matrix4();
  private readonly c = new THREE.Color();

  constructor(max = MAX_SAIL_REFLECTIONS) {
    const geo = new THREE.PlaneGeometry(1, 1, 1, 1);
    geo.rotateX(-Math.PI / 2);      // x across, z along (from -0.5 … 0.5)
    geo.translate(0, 0, 0.5);       // z ∈ [0, 1]: from the hull toward the viewer
    this.sail = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2);
    this.sail.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aSail", this.sail);
    this.material = new THREE.ShaderMaterial({
      name: "hb_wb_sail_reflection", glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG,
      uniforms: {
        uInk: { value: new THREE.Color(REFLECTION_INK) },
        uWbExposure: woodblockGlobals.uWbExposure,
        uAtlasMix: woodblockGlobals.uAtlasMix,
        uStrength: { value: 0.85 },
        uNight: { value: 0 },
      },
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.NormalBlending, toneMapped: false, fog: false,
    });
    this.material.customProgramCacheKey = () => `hb_wb_sail_reflection_${"HB_LITE" in (this.material.defines ?? {}) ? 1 : 0}`;
    this.material.userData.wbMrt = true;
    this.mesh = new THREE.InstancedMesh(geo, this.material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -9;     // right after the sea (-10), before every other transparent
    this.mesh.name = "sail-reflections";
    this.mesh.castShadow = this.mesh.receiveShadow = false;
  }

  get capacity(): number { return this.mesh.instanceMatrix.count; }

  setLite(lite: boolean): void {
    const has = "HB_LITE" in (this.material.defines ?? {});
    if (has === lite) return;
    const d = { ...this.material.defines };
    if (lite) d.HB_LITE = ""; else delete d.HB_LITE;
    this.material.defines = d;
    this.material.needsUpdate = true;
  }

  /** Writes the nearest sails (≤ capacity) for this camera. Returns the instance count. */
  update(items: readonly SailReflectionInput[], cam: THREE.Vector3, night: number): number {
    const chosen = nearestReflections(items.filter((s) => s.set > 0.05 && s.mast > 0.5), cam, this.capacity);
    const sail = this.sail.array as Float32Array;
    let n = 0;
    for (const s of chosen) {
      const len = sailReflectionMatrix(this.m, s, cam);
      if (len < 0.5) continue;
      this.mesh.setMatrixAt(n, this.m);
      this.mesh.setColorAt(n, this.c.setRGB(s.r, s.g, s.b));
      sail[n * 2] = s.set; sail[n * 2 + 1] = s.seed;
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.sail.needsUpdate = true;
    this.material.uniforms.uNight.value = night;
    return n;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}

/** Reads sail state off the fleet's BatchedMesh (pose matrices) and its paint/data textures (no fleet coupling). */
export interface FleetSailTextures { paint: THREE.DataTexture; data: THREE.DataTexture; paintTexels: number; dataTexels: number }

const box = new THREE.Box3(), pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3();

const readMatrix = new THREE.Matrix4();

/** Pooled: `out` entries are reused frame to frame (no per-sail allocation once the fleet is seen). */
export function readFleetSails(mesh: THREE.BatchedMesh, tex: FleetSailTextures, out: SailReflectionInput[] = []): SailReflectionInput[] {
  let n = 0;
  const info = (mesh as unknown as { _instanceInfo?: Array<{ active: boolean; visible: boolean; geometryIndex: number }> })._instanceInfo ?? [];
  const paint = tex.paint.image.data as Float32Array, data = tex.data.image.data as Float32Array;
  const m = readMatrix;
  for (let i = 0; i < info.length; i++) {
    const inst = info[i];
    if (!inst?.active || !inst.visible) continue;
    const d0 = i * tex.dataTexels * 4, d1 = d0 + 4;
    if (d1 + 3 >= data.length) break;
    const slot = data[d1 + 3];
    if (slot < -1.5) continue;                 // hulks and wreck-kit pieces carry no live sail
    const set = 1 - Math.min(1, Math.max(0, data[d0]));
    if (set <= 0.05) continue;
    mesh.getMatrixAt(i, m);
    m.decompose(pos, quat, scl);
    mesh.getBoundingBoxAt(inst.geometryIndex, box);
    const mast = Math.max(0, box.max.y * scl.y);
    const width = Math.max(1, (box.max.x - box.min.x) * Math.abs(scl.x) * 0.9);
    const p = (i * tex.paintTexels + 4) * 4;
    const mode = paint[p + 3];
    const r = mode > 0.5 ? paint[p] : 0.78, g = mode > 0.5 ? paint[p + 1] : 0.72, b = mode > 0.5 ? paint[p + 2] : 0.6;
    const e = out[n] ?? (out[n] = { x: 0, z: 0, mast: 0, width: 0, r: 0, g: 0, b: 0, set: 0, seed: 0 });
    e.x = pos.x; e.z = pos.z; e.mast = mast; e.width = width; e.r = r; e.g = g; e.b = b; e.set = set; e.seed = (i * 0.6180339) % 1;
    n++;
  }
  out.length = n;
  return out;
}

/** The fleet's BatchedMesh name (fleet-system.ts). */
export const FLEET_MESH_NAME = "harbour-fleet";
const fleetMeshes = new WeakMap<THREE.Scene, THREE.BatchedMesh>();

/** Finds the live fleet (cached per scene, re-found when it leaves) and reads its sails; [] before the fleet lands. */
export function readSceneFleetSails(scene: THREE.Scene, out: SailReflectionInput[] = []): SailReflectionInput[] {
  let mesh = fleetMeshes.get(scene);
  if (!mesh || !mesh.parent) {
    mesh = scene.getObjectByName(FLEET_MESH_NAME) as THREE.BatchedMesh | undefined;
    if (mesh) fleetMeshes.set(scene, mesh); else fleetMeshes.delete(scene);
  }
  const uniforms = mesh?.isBatchedMesh ? fleetUniformsOf(mesh.material) : undefined;
  if (!mesh || !uniforms) { out.length = 0; return out; }
  return readFleetSails(mesh, { paint: uniforms.uFleetPaint.value, data: uniforms.uFleetData.value, paintTexels: FLEET_PAINT_TEXELS, dataTexels: FLEET_DATA_TEXELS }, out);
}
