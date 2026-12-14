import { WAVES, wavesGLSL } from "../waves";

/** Coastal compression and wavefront wrapping, shared by buoyancy and all water riders. */
const w0 = WAVES[0]!;
const f = (v: number) => v.toFixed(6);

export function shoalCoordsCpu(
  x: number,
  z: number,
  depth: number,
  coast: number,
  snx: number,
  snz: number,
  out: [number, number, number],
): [number, number, number] {
  const kd = Math.max(depth, 0.35) * 0.14;
  const e2 = Math.exp(-2 * Math.min(Math.max(kd, 0), 10));
  const cRatio = Math.sqrt(Math.max((1 - e2) / (1 + e2), 0.04));
  const s0 = Math.min(1, Math.max(0, (coast + 0.5) / 14.5));
  const s1 = Math.min(1, Math.max(0, (coast - 18) / 38));
  const shoalK = (1 - cRatio) * (s0 * s0 * (3 - 2 * s0)) * (1 - s1 * s1 * (3 - 2 * s1));
  let sx = x;
  let sz = z;
  const snLen = Math.hypot(snx, snz);
  if (shoalK > 0 && snLen > 1e-4) {
    const ux = snx / snLen;
    const uz = snz / snLen;
    const cLoc = Math.min(28, Math.max(0, coast));
    const uShift = Math.max(28 - cLoc, 0) * shoalK * Math.min(snLen, 1);
    const mx = w0.dirX + (-ux - w0.dirX) * 0.42;
    const mz = w0.dirZ + (-uz - w0.dirZ) * 0.42;
    const ml = Math.hypot(mx, mz) || 1;
    const rpx = mx / ml - w0.dirX;
    const rpz = mz / ml - w0.dirZ;
    sx = x + ux * (-0.28 * uShift) + rpx * (0.20 * uShift);
    sz = z + uz * (-0.28 * uShift) + rpz * (0.20 * uShift);
  }
  out[0] = sx;
  out[1] = sz;
  out[2] = shoalK;
  return out;
}

export const OCEAN_DISP_GLSL = /* glsl */ `
uniform float uTime;
uniform vec4 uSea;
uniform vec4 uSdfBounds;
uniform sampler2D uSdf;
uniform vec2 uSceneCenter;
// 1: the v2 sea fades its mainland SDF out 470..560 m from the scene centre; 0: the v3 archipelago SDF covers the whole chart
uniform float uMainlandFade;
${wavesGLSL()}
float hbTanhPos(float x) {
  float e2 = exp(-2.0 * min(max(x, 0.0), 10.0));
  return (1.0 - e2) / (1.0 + e2);
}
vec2 hbShoreNormal(sampler2D sdfTex, vec2 suv, float coast, float inside) {
  vec2 n = vec2(0.0);
  if (coast < 56.0 && inside > 0.5) {
    const float eS = 0.004;
    float gx = textureLod(sdfTex, clamp(suv + vec2(eS, 0.0), 0.0, 1.0), 2.0).r - textureLod(sdfTex, clamp(suv - vec2(eS, 0.0), 0.0, 1.0), 2.0).r;
    float gz = textureLod(sdfTex, clamp(suv + vec2(0.0, eS), 0.0, 1.0), 2.0).r - textureLod(sdfTex, clamp(suv - vec2(0.0, eS), 0.0, 1.0), 2.0).r;
    float gl = length(vec2(gx, gz));
    if (gl > 1e-4) n = (vec2(gx, gz) / gl) * smoothstep(0.002, 0.008, gl);
  }
  return n;
}
void hbShoalCoords(vec2 xz, float depth, float coast, vec2 shoreN, out vec2 xzShoal, out float shoalK) {
  float kd = max(depth, 0.35) * 0.14;
  float cRatio = sqrt(max(hbTanhPos(kd), 0.04));
  shoalK = (1.0 - cRatio) * smoothstep(-0.5, 14.0, coast) * (1.0 - smoothstep(18.0, 56.0, coast));
  xzShoal = xz;
  float snLen = length(shoreN);
  if (shoalK > 0.0 && snLen > 1e-4) {
    vec2 snDir = shoreN / snLen;
    float uShift = max(28.0 - clamp(coast, 0.0, 28.0), 0.0) * shoalK * min(snLen, 1.0);
    vec2 swDir = vec2(${f(w0.dirX)}, ${f(w0.dirZ)});
    vec2 refrPull = normalize(mix(swDir, -snDir, 0.42)) - swDir;
    xzShoal = xz + snDir * (-0.28 * uShift) + refrPull * (0.20 * uShift);
  }
}
float hbOceanDisp(vec2 xz, float camD, out float coast, out float damp) {
  vec2 suv = (xz - uSdfBounds.xy) / max(uSdfBounds.zw - uSdfBounds.xy, vec2(1.0));
  float inside = step(0.0, suv.x) * step(suv.x, 1.0) * step(0.0, suv.y) * step(suv.y, 1.0);
  float mf = uMainlandFade * smoothstep(470.0, 560.0, length(xz - uSceneCenter));
  vec2 sd = textureLod(uSdf, clamp(suv, 0.0, 1.0), 0.0).rg;
  coast = mix(200.0, (mix(sd.r, 1.0, mf) - 0.5) * 128.0, inside);
  damp = smoothstep(0.0, 34.0, coast) * 0.9 + 0.1 * smoothstep(-2.0, 2.0, coast);
  vec2 p = xz;
  float shoalK = 0.0;
  if (coast < 56.0) {
    vec2 sn = hbShoreNormal(uSdf, suv, coast, inside);
    hbShoalCoords(xz, mix(sd.g, 1.0, mf) * 40.0, coast, sn, p, shoalK);
  }
  return gerstnerHeight(p, uTime) * uSea.x * damp * (1.0 + 0.24 * shoalK) * (1.0 - smoothstep(2500.0, 5000.0, camD));
}
`;
