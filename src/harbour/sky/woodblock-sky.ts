/**
 * World-azimuth woodblock sky dome (v3 archipelago; SkySystem swaps it in for the camera-attached backdrop card).
 *
 * One fullscreen triangle at the far plane (renderOrder 50, depthFunc LessEqual, no depth write): every pixel the
 * islands or the sea already covered is rejected by early-Z. Its fragment recovers the world ray through
 * inverse(projection) and the camera's world matrix, so the sky is a function of WORLD azimuth and elevation:
 * it turns truthfully under the ±40° yaw orbit, stars never swim, and at Atlas pitch the horizon simply leaves the
 * top of the frame.
 *
 * Painted content: the bokashi zenith→horizon grade; three parallax mountain washes; the asymmetric twin sanctuary
 * peak in the Passage saddle (two unequal rounded summits on unequal flanks, never a cone); a rayless graded apricot
 * sun disc (#f7dcb0 → #f0b78a); the real calendar moon with its phase; a crisp world-locked starfield; and under
 * DEWS stress the aizuri-e storm sky with diagonal etched rain curtains and lightning fissures.
 */
import * as THREE from "three";
import { WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import { WB_INK_GLSL, WB_TONE_GLSL, WOODBLOCK_OBJECT_IDS, woodblockGlobals } from "../world/shaders/woodblock";

// ------------------------------------------------------------------------------------------------ CPU mirrors

/** World ray (unit) through an NDC point at the far plane, as the dome's fragment computes it. */
export function worldRayFromNdc(ndcX: number, ndcY: number, invProj: THREE.Matrix4, camWorld: THREE.Matrix4, out = new THREE.Vector3()): THREE.Vector3 {
  const v = new THREE.Vector4(ndcX, ndcY, 1, 1).applyMatrix4(invProj);
  out.set(v.x / v.w, v.y / v.w, v.z / v.w).transformDirection(camWorld);
  return out;
}

/** (azimuth rad: 0 = north/-z, +π/2 = east/+x; elevation rad) of a world direction. */
export function rayAzEl(d: THREE.Vector3): { az: number; el: number } {
  return { az: Math.atan2(d.x, -d.z), el: Math.asin(Math.min(1, Math.max(-1, d.y))) };
}

/**
 * The twin sanctuary peak's elevation (rad) at azimuth `a` relative to the saddle: the west summit is taller with a
 * steep inner (east) face and a long outer flank; the east summit is lower and broader; a low saddle joins them.
 */
export const TWIN_PEAK = {
  west: { at: -0.11, h: 0.062, inner: 0.05, outer: 0.1 },
  east: { at: 0.095, h: 0.046, inner: 0.06, outer: 0.135 },
  /** a concave ridge floor strung between the summits (lowest mid-way), fading just outside them */
  saddle: { h: 0.024, rise: 0.15, fall: 0.04 },
} as const;

export function twinPeakProfile(a: number): number {
  const lobe = (x: number, p: { at: number; h: number; inner: number; outer: number }, westward: boolean) => {
    const d = x - p.at, outerSide = westward ? d < 0 : d > 0;
    const w = outerSide ? p.outer : p.inner;
    return p.h * Math.exp(-((d / w) ** 2));
  };
  const west = lobe(a, TWIN_PEAK.west, true), east = lobe(a, TWIN_PEAK.east, false);
  const { h, rise, fall } = TWIN_PEAK.saddle;
  const u = Math.min(1, Math.max(0, (a - TWIN_PEAK.west.at) / (TWIN_PEAK.east.at - TWIN_PEAK.west.at)));
  const outside = Math.max(TWIN_PEAK.west.at - a, a - TWIN_PEAK.east.at, 0);
  const saddle = h * (1 - rise + rise * (2 * u - 1) ** 2) * Math.exp(-((outside / fall) ** 2));
  return Math.max(west, east, saddle);
}

/** Lit test of a point on the unit moon disc (x toward the sun side when waxing), CPU mirror of the shader. */
export function moonLit(x: number, y: number, illum: number, waxing: boolean): boolean {
  if (x * x + y * y > 1) return false;
  const t = (1 - 2 * illum) * Math.sqrt(Math.max(0, 1 - y * y));
  return (waxing ? x : -x) > t;
}

/** Mountain wash layers: distance (m, parallax), mean height (rad), ridge amplitude (rad), aerial mix toward haze. */
export const WASHES = [
  { dist: 9000, h: 0.018, amp: 0.012, air: 0.72 },
  { dist: 6000, h: 0.012, amp: 0.010, air: 0.5 },
  { dist: 3800, h: 0.007, amp: 0.008, air: 0.3 },
] as const;

const f = (v: number) => v.toFixed(4);

// ------------------------------------------------------------------------------------------------ shader

export const WOODBLOCK_SKY_VERT = /* glsl */ `
out vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }
`;

export const WOODBLOCK_SKY_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
#ifndef HB_LITE
layout(location = 1) out vec4 gInk;
#endif
in vec2 vNdc;
uniform mat4 uInvProj, uCamWorld;
uniform vec3 uCam;
uniform vec3 uSunDir, uMoonDir;
uniform vec4 uSun;      // vis, radius rad, -, -
uniform vec4 uMoon;     // vis, radius rad, illum 0..1, waxing ±1
uniform vec4 uWeather;  // storm, rain, lightning, flash azimuth (rad)
uniform float uNight, uTime, uSaddleAz, uWbExposure, uStars;
uniform vec3 uZenith, uHorizon, uHaze, uInkShadow, uCoolShadow, uSunCore, uSunEdge, uMoonCol, uStormZen, uStormHor;
${WB_INK_GLSL}
${WB_TONE_GLSL}
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
float wrapA(float a) { return atan(sin(a), cos(a)); }
// periodic ridge noise in azimuth (integer harmonics: seamless around the full circle)
float ridge(float az, float seed) {
  return 0.5 * sin(3.0 * az + seed) + 0.27 * sin(7.0 * az + 1.7 * seed) + 0.15 * sin(13.0 * az + 2.9 * seed) + 0.08 * sin(29.0 * az + 4.1 * seed);
}
float lobe(float d, float h, float wIn, float wOut, bool westward) {
  float w = (westward ? d < 0.0 : d > 0.0) ? wOut : wIn;
  return h * exp(-(d / w) * (d / w));
}
float twinPeak(float a) {
  float west = lobe(a - (${f(TWIN_PEAK.west.at)}), ${f(TWIN_PEAK.west.h)}, ${f(TWIN_PEAK.west.inner)}, ${f(TWIN_PEAK.west.outer)}, true);
  float east = lobe(a - (${f(TWIN_PEAK.east.at)}), ${f(TWIN_PEAK.east.h)}, ${f(TWIN_PEAK.east.inner)}, ${f(TWIN_PEAK.east.outer)}, false);
  float u = clamp((a - (${f(TWIN_PEAK.west.at)})) / ${f(TWIN_PEAK.east.at - TWIN_PEAK.west.at)}, 0.0, 1.0);
  float outside = max(max((${f(TWIN_PEAK.west.at)}) - a, a - (${f(TWIN_PEAK.east.at)})), 0.0) / ${f(TWIN_PEAK.saddle.fall)};
  float saddle = ${f(TWIN_PEAK.saddle.h)} * (${f(1 - TWIN_PEAK.saddle.rise)} + ${f(TWIN_PEAK.saddle.rise)} * (2.0 * u - 1.0) * (2.0 * u - 1.0)) * exp(-outside * outside);
  return max(max(west, east), saddle) + 0.0016 * ridge(a * 9.0, 2.3);
}
// a hard-edged print silhouette with a bokashi fade toward its foot
float wash(float el, float top, out float body) {
  float aa = fwidth(el) * 1.2 + 1e-5;
  float m = 1.0 - smoothstep(top - aa, top + aa, el);
  body = clamp((top - el) / max(top + 0.02, 1e-3), 0.0, 1.0);
  return m;
}
void main() {
  vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(mat3(uCamWorld) * (v.xyz / v.w));
  float az = atan(dir.x, -dir.z);
  float el = asin(clamp(dir.y, -1.0, 1.0));
  // bokashi grade: horizon paper → zenith pigment, storm slate under DEWS stress
  float t = clamp(el / 0.65, 0.0, 1.0);
  vec3 zen = mix(uZenith, uStormZen, uWeather.x), hor = mix(uHorizon, uStormHor, uWeather.x);
  vec3 col = mix(hor, zen, pow(t, 0.62));
  col = mix(col, mix(hor, uHaze, 0.5), (1.0 - smoothstep(0.0, 0.05, el)) * 0.55);
  // stars: world-locked cells, one crisp point each, only by clear night
  float starK = uStars * smoothstep(0.02, 0.12, el) * (1.0 - uWeather.x);
  if (starK > 0.001) {
    vec3 q = dir * 260.0, cell = floor(q);
    float h = hash13(cell);
    if (h > 0.982) {
      vec3 sp = cell + 0.2 + 0.6 * hash33(cell);
      float px = length(fwidth(q)) + 1e-4;
      float s = 1.0 - smoothstep(0.55 * px, 1.35 * px, length(q - sp));
      col += vec3(0.85, 0.9, 1.0) * s * starK * (0.35 + 0.65 * fract(h * 57.3));
    }
  }
  // sun: a rayless graded apricot disc
  if (uSun.x > 0.001) {
    float d = acos(clamp(dot(dir, normalize(uSunDir)), -1.0, 1.0)), r = uSun.y;
    float aa = fwidth(d) + 1e-5;
    float disc = 1.0 - smoothstep(r - aa, r + aa, d);
    vec3 sc = mix(uSunCore, uSunEdge, smoothstep(0.0, 1.0, (d / r) * (d / r)));
    col = mix(col, sc * 1.25, disc * uSun.x);
    col += uSunEdge * 0.14 * uSun.x * exp(-max(d - r, 0.0) * 22.0) * (1.0 - uWeather.x);
  }
  // moon: the calendar's phase on a crisp disc
  if (uMoon.x > 0.001) {
    vec3 md = normalize(uMoonDir);
    vec3 right = normalize(cross(md, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(right, md);
    vec2 p = vec2(dot(dir, right), dot(dir, up)) / uMoon.y;
    float rr = length(p);
    if (dot(dir, md) > 0.0 && rr < 1.2) {
      float aa = fwidth(rr) + 1e-4;
      float disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, rr);
      float term = (1.0 - 2.0 * uMoon.z) * sqrt(max(0.0, 1.0 - p.y * p.y));
      float lit = smoothstep(term - 0.04, term + 0.04, p.x * uMoon.w);
      vec3 dark = mix(zen, uInkShadow, 0.35);
      col = mix(col, mix(dark, uMoonCol, lit), disc * uMoon.x);
    }
  }
  // three parallax mountain washes, then the twin sanctuary peak in the Passage saddle
  vec3 ridgeCol[3];
  ridgeCol[0] = mix(uCoolShadow, hor, ${f(WASHES[0].air)});
  ridgeCol[1] = mix(uCoolShadow, hor, ${f(WASHES[1].air)});
  ridgeCol[2] = mix(mix(uCoolShadow, uInkShadow, 0.35), hor, ${f(WASHES[2].air)});
  float dists[3]; dists[0] = ${f(WASHES[0].dist)}; dists[1] = ${f(WASHES[1].dist)}; dists[2] = ${f(WASHES[2].dist)};
  float hs[3]; hs[0] = ${f(WASHES[0].h)}; hs[1] = ${f(WASHES[1].h)}; hs[2] = ${f(WASHES[2].h)};
  float amps[3]; amps[0] = ${f(WASHES[0].amp)}; amps[1] = ${f(WASHES[1].amp)}; amps[2] = ${f(WASHES[2].amp)};
  vec2 lateral = vec2(cos(az), sin(az));
  for (int i = 0; i < 3; i++) {
    float shift = dot(uCam.xz, lateral) / dists[i];
    float elI = el + uCam.y / dists[i];
    float top = hs[i] + amps[i] * ridge(az + shift, float(i) * 2.7 + 1.0);
    if (i == 0) top = max(top, twinPeak(wrapA(az + shift - uSaddleAz)));
    float body;
    float m = wash(elI, top, body);
    vec3 c = mix(ridgeCol[i], mix(hor, uHaze, 0.5), (1.0 - body) * 0.45);
    if (i == 0) c = mix(c, mix(uCoolShadow, uInkShadow, 0.2), 0.35 * smoothstep(0.03, 0.06, top) * body);
    col = mix(col, c, m);
  }
  // DEWS rain: diagonal etched curtains in lobes of the band, lightning fissures from the strike's azimuth
  if (uWeather.y > 0.001) {
    float lobes = smoothstep(0.2, 0.7, 0.5 + 0.5 * sin(az * 5.0 + 1.3)) * (1.0 - smoothstep(0.05, 0.4, el));
    float qd = az * 150.0 + el * 420.0 + uTime * 6.0;
    float line = 1.0 - smoothstep(0.0, fwidth(qd) * 1.5 + 0.05, abs(fract(qd) - 0.5) - 0.42);
    float broken = step(0.35, fract(sin(floor(qd) * 12.9898) * 43758.5453 + floor(el * 80.0) * 0.37));
    col = mix(col, mix(uInkShadow, hor, 0.45), line * broken * lobes * uWeather.y * 0.5);
  }
  if (uWeather.z > 0.001) {
    float da = wrapA(az - uWeather.w);
    float jag = 0.012 * sin(el * 140.0 + 1.3) + 0.006 * sin(el * 410.0 + 0.4) + 0.003 * sin(el * 1100.0);
    float aa = fwidth(da) * 1.5 + 1e-5;
    float bolt = (1.0 - smoothstep(aa, 2.5 * aa, abs(da - jag))) * step(0.0, el) * (1.0 - smoothstep(0.1, 0.35, el));
    col += vec3(0.85, 0.9, 1.0) * (bolt * 2.0 + 0.25 * exp(-abs(da) * 6.0)) * uWeather.z;
  }
  col = wbAizuri(col, uAizuriSat);
  gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);
#ifndef HB_LITE
  gInk = wbInkTexel(vec3(0.0, 0.0, 1.0), ${WOODBLOCK_OBJECT_IDS.sky.toFixed(1)}, 0.0, 0.0, 0.0);
#endif
}
`;

export interface WoodblockSkyState {
  sunDir: THREE.Vector3;
  sunVis: number;
  moonDir: THREE.Vector3;
  moonVis: number;
  moonIllum: number;
  waxing: boolean;
  night: number;
  storm: number;
  rain: number;
  lightning: number;
  flashAz: number;
  stars: number;
  time: number;
  zenith: THREE.Color;
  horizon: THREE.Color;
  haze: THREE.Color;
  /** mood ink / cool shadow (linear); the frozen keyline and slate when omitted */
  ink?: THREE.Color | undefined;
  cool?: THREE.Color | undefined;
}

export class WoodblockSkyDome {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;

  constructor(saddleAzRad = 0) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.material = new THREE.ShaderMaterial({
      name: "hb_wb_sky", glslVersion: THREE.GLSL3, vertexShader: WOODBLOCK_SKY_VERT, fragmentShader: WOODBLOCK_SKY_FRAG,
      uniforms: {
        uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3(0, 0.3, -1) }, uMoonDir: { value: new THREE.Vector3(0.6, 0.4, -0.7) },
        uSun: { value: new THREE.Vector4(0, 0.028, 0, 0) }, uMoon: { value: new THREE.Vector4(0, 0.02, 1, 1) },
        uWeather: { value: new THREE.Vector4() },
        uNight: { value: 0 }, uTime: { value: 0 }, uSaddleAz: { value: saddleAzRad }, uStars: { value: 0 },
        uWbExposure: woodblockGlobals.uWbExposure, uAizuriSat: woodblockGlobals.uAizuriSat,
        uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uHaze: { value: new THREE.Color() },
        uInkShadow: { value: new THREE.Color(WOODBLOCK_TOKENS.inkKeyline) }, uCoolShadow: { value: new THREE.Color(WOODBLOCK_TOKENS.slateRoofDeep) },
        uSunCore: { value: new THREE.Color(WOODBLOCK_TOKENS.sunDiscCore) }, uSunEdge: { value: new THREE.Color(WOODBLOCK_TOKENS.sunDiscEdge) },
        uMoonCol: { value: new THREE.Color("#f3ead2") },
        uStormZen: { value: new THREE.Color("#0f1f30") }, uStormHor: { value: new THREE.Color("#475f6e") },
      },
      depthTest: true, depthWrite: false, depthFunc: THREE.LessEqualDepth, side: THREE.DoubleSide,
      fog: false, toneMapped: false,
    });
    this.material.customProgramCacheKey = () => `hb_wb_sky_${"HB_LITE" in (this.material.defines ?? {}) ? 1 : 0}`;
    this.material.userData.wbMrt = true;
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 50;   // after every opaque: early-Z rejects the covered sky
    this.mesh.name = "sky-woodblock-dome";
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    // whichever camera renders it (live rig, print, preparation) defines the rays
    this.mesh.onBeforeRender = (_r, _s, camera) => {
      const u = this.material.uniforms;
      (u.uInvProj.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
      (u.uCamWorld.value as THREE.Matrix4).copy(camera.matrixWorld);
      (u.uCam.value as THREE.Vector3).setFromMatrixPosition(camera.matrixWorld);
    };
  }

  setLite(lite: boolean): void {
    const has = "HB_LITE" in (this.material.defines ?? {});
    if (has === lite) return;
    const d = { ...this.material.defines };
    if (lite) d.HB_LITE = ""; else delete d.HB_LITE;
    this.material.defines = d;
    this.material.needsUpdate = true;
  }

  update(s: WoodblockSkyState): void {
    const u = this.material.uniforms;
    (u.uSunDir.value as THREE.Vector3).copy(s.sunDir);
    (u.uMoonDir.value as THREE.Vector3).copy(s.moonDir);
    (u.uSun.value as THREE.Vector4).x = s.sunVis;
    const moon = u.uMoon.value as THREE.Vector4;
    moon.x = s.moonVis; moon.z = s.moonIllum; moon.w = s.waxing ? 1 : -1;
    (u.uWeather.value as THREE.Vector4).set(s.storm, s.rain, s.lightning, s.flashAz);
    u.uNight.value = s.night;
    u.uStars.value = s.stars;
    u.uTime.value = s.time;
    (u.uZenith.value as THREE.Color).copy(s.zenith);
    (u.uHorizon.value as THREE.Color).copy(s.horizon);
    (u.uHaze.value as THREE.Color).copy(s.haze);
    if (s.ink) (u.uInkShadow.value as THREE.Color).copy(s.ink);
    if (s.cool) (u.uCoolShadow.value as THREE.Color).copy(s.cool);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
