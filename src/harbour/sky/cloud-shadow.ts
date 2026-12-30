import * as THREE from "three";

/**
 * Drifting cloud shadows: one cheap projected-noise field shared by the sea and every lit kit material.
 * The sky system drives it (wind drift, cover, sun projection, fades it out at night); materials only
 * read `hbCloudShadow(worldXZ)` (1 = sunlit, lower = under a cloud). Module-level uniforms so the island
 * materials can bind them without a context (one engine per page).
 */
export const cloudShadowUniforms = {
  /** xy pattern offset (m), z 1 / feature scale (1/m), w strength 0..1 */
  uCloudShadow: { value: new THREE.Vector4(0, 0, 1 / 1100, 0) } as THREE.IUniform<THREE.Vector4>,
  /** x coverage threshold (lower = more cloud), y edge softness */
  uCloudShadowK: { value: new THREE.Vector2(0.6, 0.16) } as THREE.IUniform<THREE.Vector2>,
  uCloudShadowTex: { value: null } as THREE.IUniform<THREE.Texture | null>,
  /** W01 front: xy unit direction it travels (world xz), z line position along it (m), w active 0/1 */
  uCloudShadowF: { value: new THREE.Vector4(1, 0, 0, 0) } as THREE.IUniform<THREE.Vector4>,
  /** W01 front: behind the line, x coverage threshold, y strength; z W03 sunbreaks 0..1 */
  uCloudShadowG: { value: new THREE.Vector3(0.6, 0, 0) } as THREE.IUniform<THREE.Vector3>,
  /** W09 squall shadow: xy centre (world xz), z 1 / radius (1/m), w strength */
  uCloudShadowS: { value: new THREE.Vector4(0, 0, 1 / 260, 0) } as THREE.IUniform<THREE.Vector4>,
};

/** W03. Both samplers are the same FX tile. UV includes the wind drift and sun projection exactly once. */
export const SUNBREAK_GLSL = /* glsl */ `
float hbSunbreak(sampler2D field, vec2 uv) {
  vec2 ub = uv * 0.5 + 0.61;
  float nb = texture2D(field, ub).r * 0.72 + texture2D(field, ub * 2.3 + 0.13).g * 0.38;
  return 1.0 - smoothstep(0.4, 0.47, nb);
}
`;

export const CLOUD_SHADOW_GLSL = /* glsl */ `
${SUNBREAK_GLSL}
uniform vec4 uCloudShadow;
uniform vec2 uCloudShadowK;
uniform sampler2D uCloudShadowTex;
uniform vec4 uCloudShadowF;
uniform vec3 uCloudShadowG;
uniform vec4 uCloudShadowS;
// E01: deck.x is coverage independent of shadow strength and squall. deck.y is this side's stormOf(cover)
// recovered from the threshold it sets as 0.66 - 0.3 × cover (sky-system.ts): 0.546 ↔ cover 0.38, 0.435 ↔ 0.75
float hbCloudShadow(vec2 xz, vec2 breakXZ, out vec2 deck) {
  // W01: under a front, the ground behind its line already has the weather it brings (the shadow line crosses
  // the water toward the island); ahead of it, the old sky
  float bh = uCloudShadowF.w > 0.5 ? 1.0 - smoothstep(-60.0, 60.0, dot(xz, uCloudShadowF.xy) - uCloudShadowF.z) : 0.0;
  float w = mix(uCloudShadow.w, uCloudShadowG.y, bh);
  float k = mix(uCloudShadowK.x, uCloudShadowG.x, bh);
  deck = vec2(0.0, 1.0 - smoothstep(0.435, 0.546, k));
  float r = 1.0;
  vec2 uv = (xz + uCloudShadow.xy) * uCloudShadow.z;
  // a uniform gate: w itself varies across a front's line, and the implicit-derivative samples need uniform control flow
  if (uCloudShadow.w > 0.001 || (uCloudShadowF.w > 0.5 && uCloudShadowG.y > 0.001)) {
    float n = texture2D(uCloudShadowTex, uv).r * 0.72 + texture2D(uCloudShadowTex, uv * 2.3 + 0.37).g * 0.38;
    deck.x = smoothstep(k, k + uCloudShadowK.y, n) * step(0.001, w);
    r = 1.0 - w * deck.x;
  }
  // W03 sunbreaks: the field inverts — most of the land and sea shadowed, a few large sunlit patches drifting
  if (uCloudShadowG.z > 0.001) {
    float lit = hbSunbreak(uCloudShadowTex, (breakXZ + uCloudShadow.xy) * uCloudShadow.z);
    deck.x *= 1.0 - lit * uCloudShadowG.z;
    r = mix(r, 1.0 - 0.55 * (1.0 - lit), uCloudShadowG.z);
  }
  // W09 the passing squall's own shadow
  if (uCloudShadowS.w > 0.001) {
    vec2 d = (xz - uCloudShadowS.xy) * uCloudShadowS.z;
    r *= 1.0 - uCloudShadowS.w * exp(-dot(d, d));
  }
  return r;
}
float hbCloudShadow(vec2 xz) { vec2 deck; return hbCloudShadow(xz, xz, deck); }
`;
