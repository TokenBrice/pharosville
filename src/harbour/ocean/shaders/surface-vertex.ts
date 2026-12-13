import { OCEAN_DISP_GLSL } from "./ocean-disp";

/**
 * Ocean vertex shader (Phase 2 §5.1–§5.5):
 * - High/Medium (`uProjGridOn > 0.5`): evaluates Johanson camera-centered Projected Grid directly on Y = 0
 *   using clip-depth weights (`uGridWeights.xy`) for uniform screen-space vertex density and zero horizon singularities.
 * - Low (`uProjGridOn <= 0.5`): reads static adaptive world-space plane vertices (`position`).
 */
export const OCEAN_VERT = /* glsl */ `
uniform vec3 uCameraPos;
uniform float uProjGridOn;
uniform vec2 uGridBL, uGridBR, uGridTL, uGridTR;
uniform vec4 uGridWeights;
uniform sampler2D uWakeLive;
uniform vec4 uLiveBounds;
uniform float uRibbonsOn;
varying vec3 vWorld;
varying float vDamp;
${OCEAN_DISP_GLSL}
vec2 hbGridXZ(vec2 uv) {
  float wN = max(uGridWeights.x, 1.0);
  float wF = max(uGridWeights.y, 1.0);
  vec2 nearXZ = mix(uGridBL, uGridBR, uv.x);
  vec2 farXZ = mix(uGridTL, uGridTR, uv.x);
  float a = (1.0 - uv.y) * wF;
  float b = uv.y * wN;
  return (nearXZ * a + farXZ * b) / max(a + b, 1e-4);
}
void main() {
  vec3 p = uProjGridOn > 0.5 ? vec3(hbGridXZ(position.xy).x, 0.0, hbGridXZ(position.xy).y) : position;
  float coast, damp;
  float camD = length(p.xz - uCameraPos.xz);
  p.y += hbOceanDisp(p.xz, camD, coast, damp);
  #ifndef HB_LITE
  if (uRibbonsOn > 0.5) {
    vec2 ruv = (p.xz - uLiveBounds.xy) / max(uLiveBounds.zw - uLiveBounds.xy, vec2(1.0));
    vec2 re = min(ruv, 1.0 - ruv);
    float rIn = smoothstep(0.0, 0.04, min(re.x, re.y));
    if (rIn > 0.001) {
      float kelH = textureLod(uWakeLive, clamp(ruv, 0.0, 1.0), 0.0).a;
      p.y += clamp(kelH, -0.45, 0.55) * rIn * (1.0 - smoothstep(260.0, 720.0, camD));
    }
  }
  #endif
  vWorld = p;
  vDamp = damp;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
