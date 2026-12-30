import * as THREE from "three";
import { FullscreenPass } from "../ocean/gpu-bake";
import { woodblockGlobals } from "./shaders/woodblock";
import type { PreparationEntry } from "../engine/types";

/**
 * 02-L1: the key light's shadow map, shared with materials that are not three-lit (the sea's ShaderMaterial).
 * SunRig (world/sun.ts) fills these every frame; consumers read `hbSunShadow(worldPos)` (1 = sunlit). Module-level
 * uniforms, like the cloud shadows (one engine per page). Decorative: time of day only.
 *
 * PERF: the sea does not tap the depth map itself. Read from the sea plane, a 2048-4096² depth map is heavily
 * minified across the mid and far water and every tap misses the texture cache (≈ 5 ms of a laptop iGPU frame for
 * ONE tap). Instead SeaShadowMask resolves the map's verdict for the y = 0 plane into a small mipmapped R8 texture
 * (half the map's resolution, at most 1024², in shadow-uv space) each time the map is re-rendered, and the sea reads that with one
 * filtered tap. The mask carries the matrix it was resolved with, so it stays world-anchored (at most one frame old).
 */
/** bound until the first shadow render: a compare-mode depth texture, so the shadow sampler always matches */
export const NO_SHADOW = new THREE.DepthTexture(1, 1);
NO_SHADOW.compareFunction = THREE.LessEqualCompare;
NO_SHADOW.needsUpdate = true;   // (a never-uploaded texture binds as an empty colour texture: a sampler mismatch)

const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;
/** The woodblock surfaces' default "no arch pool" texture, captured before LightsSystem binds a real one. */
const NO_ARCH_POOL = woodblockGlobals.uWbArchPool.value;

/**
 * Engine teardown, right before `renderer.dispose()`: three keeps a dispose listener (and through it the renderer) on every
 * texture it uploaded, and these module-owned placeholders outlive each engine. They stay usable: the next renderer uploads
 * them again. (`NO_SHADOW.compareFunction` is untouched by dispose, so its sampler still matches.)
 */
export function releaseWorldPlaceholderTextures(): void {
  for (const texture of [NO_SHADOW, WHITE, NO_ARCH_POOL]) { texture.dispose(); texture.needsUpdate = true; }
}

export const sunShadowUniforms = {
  /** the sea plane's sun verdict (SeaShadowMask: 1 lit … 0 shadowed), in shadow uv; WHITE until the first resolve */
  uSeaShadow: { value: WHITE } as THREE.IUniform<THREE.Texture>,
  /** world → shadow uv/depth, as of the mask's resolve */
  uKeyShadowMat: { value: new THREE.Matrix4() } as THREE.IUniform<THREE.Matrix4>,
  /** x enabled 0|1, y PCF radius in uv, z taps (1 | 4), w strength (shadow.intensity) */
  uKeyShadowP: { value: new THREE.Vector4(0, 0, 1, 1) } as THREE.IUniform<THREE.Vector4>,
  /** log2(mask texels per world metre) at the last resolve: the sea picks its blur mip from it (hbSeaSunShadow) */
  uSeaShadowT: { value: 0 } as THREE.IUniform<number>,
};

export const SUN_SHADOW_GLSL = /* glsl */ `
uniform sampler2D uSeaShadow;
uniform mat4 uKeyShadowMat;
uniform vec4 uKeyShadowP;
// the sun's (or moon's) shadow at a point of the sea plane: 1 lit … 0 shadowed. Feathered out toward the edge of the
// fitted shadow box (beyond it the map holds nothing, so the open sea stays lit rather than ending on a hard line).
float hbSunShadow(vec3 wp) {
  if (uKeyShadowP.x < 0.5) return 1.0;
  vec3 c = (uKeyShadowMat * vec4(wp, 1.0)).xyz;   // orthographic: w = 1
  vec2 m = min(c.xy, 1.0 - c.xy);
  float fade = smoothstep(0.0, 0.06, min(m.x, m.y));
  if (fade <= 0.0 || c.z >= 1.0) return 1.0;
  return mix(1.0, texture2D(uSeaShadow, c.xy).r, fade * uKeyShadowP.w);
}
// Polish #1 + §6.2.3: the shadow AS THE SEA WEARS IT. In the near/mid field (camD < 750 m), single hulls keep soft
// legible sun shadows on the water instead of being wiped out by the wide mip; past 750 m (overview) the wide ~11 m
// footprint dissolves thin casters while broad casters (Pharos, island, moles, rafted hulls) keep a soft band.
// The Low tier (HB_LITE) skips the sea's sun shadow entirely (perf).
uniform float uSeaShadowT;
float hbSeaSunShadow(vec3 wp) {
  #ifdef HB_LITE
  return 1.0;
  #endif
  if (uKeyShadowP.x < 0.5) return 1.0;
  vec3 c = (uKeyShadowMat * vec4(wp, 1.0)).xyz;
  vec2 m = min(c.xy, 1.0 - c.xy);
  float fade = smoothstep(0.0, 0.06, min(m.x, m.y));
  if (fade <= 0.0 || c.z >= 1.0) return 1.0;
  float camD = length(wp.xz - cameraPosition.xz);
  float farDissolve = smoothstep(480.0, 780.0, camD);
  float nearMip = mix(1.1, 2.0, smoothstep(250.0, 750.0, camD));
  float sNear = textureLod(uSeaShadow, c.xy, max(uSeaShadowT + nearMip, 0.0)).r;
  float sWide = textureLod(uSeaShadow, c.xy, max(uSeaShadowT + 3.4, 0.0)).r;
  float sBroad = max(sNear, smoothstep(0.08, 0.72, sWide));
  float s = mix(sNear, sBroad, farDissolve);
  return mix(1.0, s, fade * uKeyShadowP.w);
}
`;

const MASK_FRAG = /* glsl */ `
uniform highp sampler2DShadow uKeyShadow;
uniform vec3 uPlane;   // shadow depth of the y = 0 plane = dot(vec3(uv, 1), uPlane)
uniform vec4 uKeyShadowP;
varying vec2 vUv;
void main() {
  float z = dot(vec3(vUv, 1.0), uPlane);
  if (z >= 1.0) { gl_FragColor = vec4(1.0); return; }
  z -= 0.0006;
  float s;
  if (uKeyShadowP.z > 2.5) {
    // 4 taps (each a hardware 2x2 compare) on a fixed diagonal cross: the soft penumbra of the old per-pixel rotated
    // kernel, without its screen-space grain (the mask's own filtering does the rest)
    vec2 d = vec2(0.7071, 0.7071) * uKeyShadowP.y, e = vec2(-d.y, d.x) * 0.5;
    s = 0.25 * (texture(uKeyShadow, vec3(vUv + d, z)) + texture(uKeyShadow, vec3(vUv - d, z))
      + texture(uKeyShadow, vec3(vUv + e, z)) + texture(uKeyShadow, vec3(vUv - e, z)));
  } else {
    s = texture(uKeyShadow, vec3(vUv, z));
  }
  gl_FragColor = vec4(s, s, s, 1.0);
}
`;

/**
 * P0-02: the mask's edge (texels). Half the map's resolution, capped at 1024²: the sea samples it at blur mips only
 * (hbSeaSunShadow adds 1.1..3.4 to log2(texels/m)), so High's 2048² mask bought no visible edge (−4 MiB, −1 resolve).
 */
export const SEA_SHADOW_MASK_MAX = 1024;
export const seaShadowMaskSize = (mapSize: number): number => Math.max(256, Math.min(SEA_SHADOW_MASK_MAX, mapSize / 2));

/** The GPU profiler and the dev captures attribute the resolve by this name (material and target). */
const MASK_NAME = "SeaShadowMask";

/** Resolves the key light's depth map for the sea plane into sunShadowUniforms.uSeaShadow (see the note above). */
export class SeaShadowMask {
  private rt: THREE.WebGLRenderTarget | null = null;
  /** Same attachment format for compilation while Low has no production mask allocation. */
  private readonly compilationTarget = new THREE.WebGLRenderTarget(1, 1, { format: THREE.RedFormat, depthBuffer: false });
  private readonly plane = new THREE.Vector3();
  private readonly pass = new FullscreenPass(MASK_FRAG, {
    uKeyShadow: { value: NO_SHADOW }, uPlane: { value: this.plane }, uKeyShadowP: sunShadowUniforms.uKeyShadowP,
  });

  constructor() { this.pass.material.name = MASK_NAME; }

  preparationEntry(): PreparationEntry { return this.pass.preparationEntry(() => this.rt ?? this.compilationTarget); }

  /** After the map was (re-)rendered with `matrix` (three's light.shadow.matrix): resolve the mask. */
  resolve(renderer: THREE.WebGLRenderer, map: THREE.Texture, mapSize: number, matrix: THREE.Matrix4): boolean {
    const size = seaShadowMaskSize(mapSize);
    if (!this.rt || this.rt.width !== size) {
      this.rt?.dispose();
      this.rt = new THREE.WebGLRenderTarget(size, size, {
        type: THREE.UnsignedByteType, format: THREE.RedFormat, depthBuffer: false, generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
      });
      this.rt.texture.name = MASK_NAME;
    }
    // world (x, 0, z) → (u, v, depth) is affine; invert its xz block to write depth as a function of (u, v)
    const e = matrix.elements;   // column-major: row r, column c = e[c * 4 + r]
    const a = e[0], b = e[8], c = e[1], d = e[9];
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-12) return false;
    // x = ( d (u - e12) - b (v - e13)) / det ; z = (-c (u - e12) + a (v - e13)) / det ; depth = e2 x + e10 z + e14
    const ka = (e[2] * d - e[10] * c) / det, kb = (-e[2] * b + e[10] * a) / det;
    this.plane.set(ka, kb, e[14] - ka * e[12] - kb * e[13]);
    this.pass.material.uniforms.uKeyShadow.value = map;
    this.pass.render(renderer, this.rt);
    sunShadowUniforms.uSeaShadow.value = this.rt.texture;
    // the plane's uv area per m² is |det|: texels per metre (geometric mean of the two axes) for the sea's blur mips
    sunShadowUniforms.uSeaShadowT.value = Math.log2(Math.sqrt(Math.abs(det)) * size);
    sunShadowUniforms.uKeyShadowMat.value.copy(matrix);
    return true;
  }

  suspend(): void {
    this.rt?.dispose(); this.rt = null;
    sunShadowUniforms.uSeaShadow.value = WHITE;
    sunShadowUniforms.uKeyShadowP.value.x = 0;
  }

  dispose(): void {
    this.suspend();
    this.pass.dispose();
    this.compilationTarget.dispose();
    sunShadowUniforms.uSeaShadow.value = WHITE;
  }
}
