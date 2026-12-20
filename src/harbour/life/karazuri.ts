import * as THREE from "three";
import type { EventKind } from "../model/events";

/**
 * KARAZURI TWILIGHT MEMORY (P2-B): at dusk and dawn, while the sun rakes low across the water, the sea keeps a blind
 * embossing of this session's CONFIRMED Day Book events: a colourless ring pressed into the paper at each event's
 * place (the Shoals for a depeg or a recovery, the ways for a launch, Wreck Cove for a death, the Pharos for a band
 * change), its rim catching the low sun on one side and shading on the other. No ink and no pigment: paper white and
 * a neutral shade only (never scarlet, never a light: a premultiplied overlay that keeps the scene's alpha), at most
 * KARAZURI_MAX rings (the newest), gone by full night and by full day, and NOTHING at all under reduced motion.
 * Events with no place on the water (an hour of flows, a grade) leave no ring; dev-injected events never do.
 */

export const KARAZURI_MAX = 8;
/** The rings' peak overlay alpha (a blind embossing: barely there). */
export const KARAZURI_ALPHA = 0.16;
/** Paper white and the neutral shade (both colourless: saturation ≈ 0). */
export const KARAZURI_PAPER = "#F2F1EE";
export const KARAZURI_SHADE = "#3A3936";

export type KarazuriPlace = "shoals" | "slipway" | "cove" | "pharos";

/** An event kind's place on the water, or null (no ring). */
export function karazuriPlace(kind: EventKind): KarazuriPlace | null {
  switch (kind) {
    case "depeg": case "recovery": return "shoals";
    case "launch": return "slipway";
    case "death": return "cove";
    case "psi-band": case "dews-band": return "pharos";
    default: return null;
  }
}

/** 0..1: the raking-light window (sun just under or a little over the horizon, before full night). */
export function karazuriWindow(sunY: number, night: number): number {
  const s = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  return s(-0.14, -0.02, sunY) * (1 - s(0.1, 0.24, sunY)) * (1 - s(0.5, 0.8, night));
}

const hash = (s: string, k: number) => {
  let h = 2166136261 ^ k;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
};

/**
 * The rings for the Day Book (newest first): up to KARAZURI_MAX of the newest placeable, non-dev entries, each set
 * near its place (a stable jitter from its id) with its own radius. Writes (x, z, radius, seed) into `out`; returns n.
 */
export function karazuriRings(
  book: ReadonlyArray<{ id: string; kind: EventKind; dev?: boolean | undefined }>,
  places: Readonly<Record<KarazuriPlace, { x: number; z: number } | null>>,
  out: Float32Array,
): number {
  let n = 0;
  for (const e of book) {
    if (n >= KARAZURI_MAX || n * 4 + 3 >= out.length) break;
    if (e.dev) continue;
    const key = karazuriPlace(e.kind), at = key ? places[key] : null;
    if (!at) continue;
    const a = hash(e.id, 1) * Math.PI * 2, d = 6 + 10 * hash(e.id, 2);
    out[n * 4] = at.x + Math.cos(a) * d;
    out[n * 4 + 1] = at.z + Math.sin(a) * d;
    out[n * 4 + 2] = 4.5 + 4 * hash(e.id, 3);
    out[n * 4 + 3] = hash(e.id, 4);
    n++;
  }
  return n;
}

export const KARAZURI_VERT = /* glsl */ `
uniform float uSeaY;
in vec4 aRing;   // x, z, radius, seed
out vec2 vLocal;
out float vR;
void main() {
  float span = aRing.z + 2.0;
  vLocal = position.xy * span;
  vR = aRing.z;
  vec3 p = vec3(aRing.x + vLocal.x, uSeaY, aRing.y + vLocal.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

export const KARAZURI_FRAG = /* glsl */ `
uniform vec2 uSunXZ;      // the sun's heading on the water (unit), the raking light
uniform float uK;         // the raking-light window × the overlay peak
uniform vec3 uPaper, uShade;
in vec2 vLocal;
in float vR;
layout(location = 0) out vec4 kColor;
void main() {
  float d = length(vLocal);
  // the pressed rim's relief: a soft ridge; its slope against the low sun lights one flank and shades the other
  float w = 0.8;
  float x = (d - vR) / w;
  float h = exp(-x * x);
  float slope = -2.0 * x * h;
  vec2 n = d > 1e-4 ? vLocal / d : vec2(0.0);
  float lit = slope * dot(n, uSunXZ);
  float a = uK * min(1.0, abs(lit));
  vec3 c = lit > 0.0 ? uPaper : uShade;
  // premultiplied; alpha leaves the scene's own alpha as it was (blendSrcAlpha 0)
  kColor = vec4(c * a, a);
}`;

/** One instanced, premultiplied Pass-B draw of at most KARAZURI_MAX embossed rings. */
export class KarazuriMemory {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly rings: THREE.InstancedBufferAttribute;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private bookVersion = -1;
  count = 0;

  constructor(seaY = 0) {
    this.geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.rings = new THREE.InstancedBufferAttribute(new Float32Array(KARAZURI_MAX * 4), 4);
    this.geo.setAttribute("aRing", this.rings);
    this.geo.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      name: "hb_karazuri", glslVersion: THREE.GLSL3, vertexShader: KARAZURI_VERT, fragmentShader: KARAZURI_FRAG,
      uniforms: {
        uSeaY: { value: seaY + 0.06 },
        uSunXZ: { value: new THREE.Vector2(1, 0) },
        uK: { value: 0 },
        uPaper: { value: new THREE.Color(KARAZURI_PAPER) },
        uShade: { value: new THREE.Color(KARAZURI_SHADE) },
      },
      transparent: true, depthWrite: false, fog: false, toneMapped: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.name = "life-karazuri";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.visible = false;
  }

  /**
   * @param book the Day Book (newest first) and its version
   * @param sun the direction to the sun (world)
   * @param moving false under reduced motion: nothing at all
   */
  update(book: ReadonlyArray<{ id: string; kind: EventKind; dev?: boolean | undefined }> | null, version: number,
    places: Readonly<Record<KarazuriPlace, { x: number; z: number } | null>>, sun: THREE.Vector3, night: number, moving: boolean): void {
    if (book && version !== this.bookVersion) {
      this.bookVersion = version;
      this.count = karazuriRings(book, places, this.rings.array as Float32Array);
      this.geo.instanceCount = this.count;
      this.rings.needsUpdate = true;
    }
    const k = moving ? karazuriWindow(sun.y, night) : 0;
    const u = this.mesh.material.uniforms;
    u.uK!.value = k * KARAZURI_ALPHA;
    const l = Math.hypot(sun.x, sun.z);
    if (l > 1e-4) (u.uSunXZ!.value as THREE.Vector2).set(sun.x / l, sun.z / l);
    this.mesh.visible = this.count > 0 && k > 0.002;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geo.dispose();
    this.mesh.material.dispose();
  }
}
