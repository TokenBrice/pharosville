export const PLUME_VERT = /* glsl */ `
attribute vec4 aSeed;        // x slot 0..1, y rand, z rand, w rand
uniform vec3 uOrigin;
uniform float uSmokeT;
uniform vec4 uWind;
uniform float uPlumeScale;   // 1 the lit column; ~0.5 the banked fire's thin wisp
varying vec2 vUv;
varying float vAlpha;
varying float vLife;
varying vec2 vSeed;
varying vec3 vWp;
void main() {
  vSeed = aSeed.yw;
  float life = fract(uSmokeT * 0.026 + aSeed.x);
  float w = uWind.z;
  float rise = (62.0 - 24.0 * w) * (1.0 - exp(-life * 2.05)) * 1.15;
  float drift = (11.0 + 82.0 * w) * life * life + 5.5 * life;
  vec3 c = uOrigin + vec3(uWind.x * drift, rise, uWind.y * drift);
  // billowing vortex curl off the axis: lush sculpted smoke column
  float ph = uSmokeT * 0.11 + aSeed.y * 6.2831 + life * 2.6;
  vec2 off = vec2(sin(ph), cos(ph * 0.83)) * (1.3 + 7.6 * life) + (aSeed.zw - 0.5) * 6.4 * life;
  c.xz += off;
  float size = (3.4 + 20.5 * life) * (0.76 + 0.48 * aSeed.z) * uPlumeScale;
  c.xz = mix(uOrigin.xz, c.xz, 0.4 + 0.6 * uPlumeScale);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = c + (right * position.x + up * position.y) * size;
  vWp = wp;
  vUv = position.xy;
  vLife = life;
  vAlpha = smoothstep(0.0, 0.07, life) * pow(max(1.0 - smoothstep(0.36, 0.98, life), 0.0), 1.05);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

export const PLUME_FRAG = /* glsl */ `
uniform vec3 uLit;
uniform vec3 uShade;
uniform vec3 uSunRim;
uniform vec3 uFireUnder;
uniform float uOpacity;
uniform sampler2D uNoise;
uniform vec3 uBeamPos;
uniform float uBeamAngle;
uniform vec3 uBeamLight;
varying vec2 vUv;
varying float vAlpha;
varying float vLife;
varying vec2 vSeed;
varying vec3 vWp;
// 05-P7a the beam lights the smoke as it swings under the drifting column: a soft lamp-coloured flare on
// the puffs above the shaft's ground track, fading with height over it (night only: uBeamLight is 0 by day)
float plumeBeam(vec3 p) {
  vec2 rel = p.xz - uBeamPos.xz;
  vec2 bd = vec2(cos(uBeamAngle), sin(uBeamAngle));
  float along = dot(rel, bd);
  float lat = abs(rel.x * bd.y - rel.y * bd.x);
  float w = 5.2 + max(along, 0.0) * 0.12;
  return exp(-lat * lat / (w * w)) * smoothstep(-2.0, 10.0, along) * exp(-max(p.y - uBeamPos.y, 0.0) / 48.0);
}
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  // two-octave billowing cumulus density: sculpted puff interior and tattered drifting edge
  float ang = vSeed.x * 6.2831 + vLife * 0.55;
  float ca = cos(ang), sa = sin(ang);
  vec2 rUv = mat2(ca, -sa, sa, ca) * vUv;
  float n1 = texture2D(uNoise, rUv * 0.30 + vSeed + vLife * 0.22).r;
  float n2 = texture2D(uNoise, rUv * 0.68 - vSeed * 1.3 + vec2(0.2, vLife * 0.35)).g;
  float billow = n1 * 0.66 + n2 * 0.34;
  float soft = pow(max(1.0 - r * r, 0.0), 1.40);
  float a = soft * smoothstep(0.16, 0.72, billow * 1.26 - r * 0.34 + 0.20);
  if (a < 0.005) discard;
  // self-shadowed puff shading: sunlit top & billowing crests vs cool shaded core/underside
  float topShade = clamp(0.55 + 0.46 * vUv.y + (billow - 0.5) * 0.40, 0.0, 1.0);
  vec3 col = mix(uShade, uLit, topShade);
  // delicate silver-warm forward/rim scattering along windward upper edges by day
  float rimEdge = smoothstep(0.26, 0.78, r) * (1.0 - smoothstep(0.78, 1.0, r)) * smoothstep(-0.12, 0.75, vUv.y);
  col += uSunRim * (rimEdge * 0.50 + smoothstep(0.52, 0.90, billow) * smoothstep(0.0, 0.8, vUv.y) * 0.22);
  // firelight glowing warmly up through the belly and lower curl of young puffs at dusk & night
  float underMask = (1.0 - smoothstep(0.0, 0.52, vLife)) * clamp(0.82 - 0.68 * vUv.y + (0.5 - billow) * 0.25, 0.0, 1.0);
  col += uFireUnder * underMask;
  if (dot(uBeamLight, vec3(1.0)) > 1e-4) col += uBeamLight * plumeBeam(vWp) * clamp(0.85 - 0.5 * vUv.y, 0.2, 1.0) * 1.05;
  gl_FragColor = vec4(col, a * vAlpha * uOpacity * (1.0 - 0.34 * vLife));
}`;

/**
 * v3 woodblock press: the Pharos smoke as delicate Hiroshige curling cloud scrolls (the v2 cotton-ball column above
 * stays exactly as it was). A sparse train of billows lifts off the finial and the crosswind (biased east) lays it over
 * into one low sinuous arc that stays inside the frame, widening as it ages; each billow is a hand-cut silhouette
 * (fwidth-antialiased, never a gaussian) printed in two airy tones (sunlit parchment over a pale celadon-grey
 * underside), carved with one faint spiral scroll stroke and a hairline contour that both fade as the smoke thins.
 */
export const PLUME_VERT_WOODBLOCK = /* glsl */ `
attribute vec4 aSeed;        // x slot 0..1, y rand, z rand, w rand
uniform vec3 uOrigin;
uniform float uSmokeT;
uniform vec4 uWind;
uniform float uPlumeScale;   // 1 the lit column; ~0.5 the banked fire's thin wisp
varying vec2 vUv;
varying float vAlpha;
varying float vLife;
varying vec2 vSeed;
varying vec3 vWp;
varying vec2 vCurl;          // the scroll's eye in billow space (rotates slowly as the billow rolls)
void main() {
  vSeed = aSeed.yw;
  float life = fract(uSmokeT * 0.028 + aSeed.x);
  float w = uWind.z;
  // a low, airy rise that the crosswind lays over into a long graceful arc, kept inside the frame (never a tall column
  // clipped by the top edge): the breeze carries the curls east as much as up
  float rise = (26.0 - 8.0 * w) * (1.0 - exp(-life * 2.1));
  vec2 dir = normalize(uWind.xy + vec2(0.6, 0.0) + vec2(1e-4, 0.0));
  float drift = (14.0 + 46.0 * w) * life * life + 9.0 * life;
  vec3 c = uOrigin + vec3(dir.x * drift, rise, dir.y * drift);
  // one sinuous S across the wind (two opposed lobes up the column), each billow rolling a little off the spine
  vec2 side = vec2(-dir.y, dir.x);
  float s = sin(uSmokeT * 0.07 + life * 5.4 + aSeed.y * 0.5);
  c.xz += side * s * (0.8 + 5.2 * life) + (aSeed.zw - 0.5) * 2.2 * life;
  c.y += 1.4 * sin(life * 9.0 + aSeed.w * 6.2831) * life;
  float size = (2.2 + 9.6 * life) * (0.78 + 0.44 * aSeed.z) * uPlumeScale;
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  // each billow a slightly flattened cushion, widening as it ages
  vec3 wp = c + (right * position.x * (1.0 + 0.6 * life) + up * position.y * 0.74) * size;
  vWp = wp;
  vUv = position.xy;
  vLife = life;
  float roll = aSeed.y * 6.2831 + life * 1.6 * (aSeed.w < 0.5 ? -1.0 : 1.0);
  vCurl = vec2(cos(roll), sin(roll)) * 0.22 + vec2(0.0, 0.06);
  vAlpha = smoothstep(0.03, 0.14, life) * (1.0 - smoothstep(0.48, 0.92, life));
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

export const PLUME_FRAG_WOODBLOCK = /* glsl */ `
uniform vec3 uWbSmokeLit;
uniform vec3 uWbSmokeShade;
uniform vec3 uWbSmokeInk;
uniform vec3 uFireUnder;
uniform float uOpacity;
uniform float uWbExposure;
uniform float uSmokeCap;
uniform sampler2D uNoise;
uniform vec3 uBeamPos;
uniform float uBeamAngle;
uniform vec3 uBeamLight;
varying vec2 vUv;
varying float vAlpha;
varying float vLife;
varying vec2 vSeed;
varying vec3 vWp;
varying vec2 vCurl;
float plumeBeam(vec3 p) {
  vec2 rel = p.xz - uBeamPos.xz;
  vec2 bd = vec2(cos(uBeamAngle), sin(uBeamAngle));
  float along = dot(rel, bd);
  float lat = abs(rel.x * bd.y - rel.y * bd.x);
  float w = 5.2 + max(along, 0.0) * 0.12;
  return exp(-lat * lat / (w * w)) * smoothstep(-2.0, 10.0, along) * exp(-max(p.y - uBeamPos.y, 0.0) / 48.0);
}
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  // a hand-cut billow: a cushion lobed by slow grain and two scalloped bumps, cut to a crisp fwidth-antialiased edge
  float n = texture2D(uNoise, vUv * 0.2 + vSeed + vLife * 0.15).r;
  float ang = atan(vUv.y, vUv.x);
  float lobes = 0.07 * sin(ang * 3.0 + vSeed.x * 6.2831) + 0.04 * sin(ang * 5.0 - vSeed.y * 4.0);
  float d = 1.0 - r * r + (n - 0.5) * 0.36 + lobes - 0.2 * vLife;
  float aa = fwidth(d) + 1e-3;
  float body = smoothstep(0.34 - aa, 0.34 + aa, d);
  if (body < 0.01) discard;
  // two flat tones, stepped on a wavy terminator: sunlit cream outer curl over the slate-indigo shaded underside
  float term = vUv.y + 0.22 + 0.12 * sin(vUv.x * 3.4 + vSeed.y * 6.2831) + (n - 0.5) * 0.24;
  float upper = smoothstep(-aa, aa, term);
  vec3 col = mix(uWbSmokeShade, uWbSmokeLit, upper);
  // the carved scroll: one spiral stroke curling round the billow's eye (in the upper half of most billows)
  vec2 q = vUv - vCurl;
  float rc = length(q);
  float sp = rc * 4.2 - atan(q.y, q.x) / 6.2831;
  float spW = fwidth(rc * 4.2) + 1e-3;
  float spD = abs(fract(sp + 0.5) - 0.5);
  float scroll = (1.0 - smoothstep(0.07 - spW, 0.07 + spW, spD)) * (1.0 - smoothstep(0.34, 0.46, rc)) * step(0.3, fract(vSeed.x * 5.3));
  // the hand-cut sumi contour just inside the silhouette; contour and scroll fade as the smoke rises and thins
  float contour = 1.0 - smoothstep(0.34 + 2.0 * aa, 0.34 + 4.0 * aa, d);
  float inkK = 1.0 - smoothstep(0.18, 0.72, vLife);
  col = mix(col, uWbSmokeInk, max(contour * 0.22, scroll * 0.3 * upper) * inkK);
  // the fire's breath warms the youngest billows' bellies (brazier foot); the beam swings under the column
  vec3 light = uFireUnder * (1.0 - smoothstep(0.0, 0.32, vLife)) * (1.0 - 0.7 * upper) * 0.4;
  if (dot(uBeamLight, vec3(1.0)) > 1e-4) light += uBeamLight * plumeBeam(vWp) * 0.35;
  col += light * uWbExposure;
  // Law 4: never above its rung (moonlit indigo by night, far under the PSI beam)
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col *= min(1.0, uSmokeCap / max(l, 1e-4));
  gl_FragColor = vec4(col / max(uWbExposure, 1e-3), body * vAlpha * uOpacity);
}`;

/**
 * v3 woodblock press: the lantern's night embers (the v2 EMBER program stays exactly as it was). A sparse stream of
 * slow-rising warm amber-gold sparks lifted out of the cupola on the thermal into the curling smoke, swaying on the
 * draft and cooling as they climb. Each is a crisp round seed (no gaussian halo); the CPU caps the colour under the
 * civic-fire rung (uEmberCap, finished display luminance) and fades the whole stream out by day and when banked.
 */
export const EMBER_VERT_WOODBLOCK = /* glsl */ `
attribute vec4 aSeed;        // x phase, y rand, z rand, w rand
uniform vec3 uVent;
uniform float uFireT;
uniform vec4 uWind;          // xy downwind (x, z), z strength
uniform float uPx;           // projection scale (px per metre at 1 m)
uniform float uEmberK;       // 0..1 level × night × not banked (CPU)
varying float vA;
varying float vLife;
void main() {
  float life = fract(uFireT * (0.045 + 0.03 * aSeed.y) + aSeed.x);
  float ang = aSeed.z * 6.2831 + uFireT * (0.35 + 0.3 * aSeed.w);
  float r = 0.6 + 1.2 * aSeed.w + 3.4 * life;
  vec3 p = uVent + vec3(cos(ang) * r, -3.0 + life * (30.0 + 18.0 * aSeed.y), sin(ang) * r);
  p.xz += uWind.xy * (3.0 + 22.0 * uWind.z) * life * life;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float twinkle = 0.7 + 0.3 * sin(uFireT * (3.0 + 4.0 * aSeed.y) + aSeed.w * 31.0);
  vA = uEmberK * smoothstep(0.0, 0.08, life) * (1.0 - smoothstep(0.55, 1.0, life)) * twinkle;
  vLife = life;
  gl_PointSize = clamp(0.42 * (1.0 - 0.4 * life) * (0.8 + 0.4 * aSeed.y) * uPx / max(-mv.z, 1.0), 1.2, 4.0);
}`;

export const EMBER_FRAG_WOODBLOCK = /* glsl */ `
uniform vec3 uEmberHot;
uniform vec3 uEmberCool;
uniform float uEmberCap;
uniform float uWbExposure;
varying float vA;
varying float vLife;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float d = dot(q, q);
  float aa = fwidth(d) + 1e-3;
  float seed = 1.0 - smoothstep(0.7 - aa, 0.7 + aa, d);
  if (seed * vA < 0.004) discard;
  vec3 c = mix(uEmberHot, uEmberCool, smoothstep(0.1, 0.8, vLife));
  // Law 4: the civic-fire rung bounds the finished spark
  c *= min(1.0, uEmberCap / max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-4));
  gl_FragColor = vec4(c / max(uWbExposure, 1e-3), seed * vA);
}`;
