import { LAMP_WAVE_GLSL } from "../../lights/lamp-wave";
import { MAX_NIGHT_GLINTS } from "../../lights/dyn-pool";
import { CLOUD_SHADOW_GLSL } from "../../sky/cloud-shadow";
import { GUST_GLSL } from "../../weather/gust";
import { SWASH_GLSL } from "../../world/runup";
import { SUN_SHADOW_GLSL } from "../../world/sun-shadow";
import { SEA_HELIO_GLSL } from "../sea-helio";
import { wavesGLSL } from "../waves";

export const OCEAN_SURFACE = /* glsl */ `
uniform float uTime, uNight, uFwdAz, uHorizonDist, uWakeRgba, uRibbonsOn, uWindowGlow, uDebug;
uniform vec3 uCameraPos, uHaze, uGlintDir, uGlintCol, uSunDir, uSunColor, uBeamPos, uBeamCol;
uniform float uBeamAngle;
uniform vec4 uSdfBounds, uSea, uWakeBounds, uLiveBounds, uWeatherSea, uGust, uBeamShape, uBeamSun;
uniform vec2 uSceneCenter, uPrecip;
uniform sampler2D uSdf, uNoise, uZones, uWake, uWakeLive;
#ifndef HB_LITE
${LAMP_WAVE_GLSL}
uniform float uLampFar;
uniform vec4 uPoolBounds, uDynPool, uDynPoolBounds;
uniform sampler2D uPoolTex, uDynPoolTex;
uniform vec4 uNightGlintPos[${MAX_NIGHT_GLINTS}], uNightGlintCol[${MAX_NIGHT_GLINTS}];
uniform float uNightGlintCount;
#endif
varying vec3 vWorld;
varying float vDamp;
${wavesGLSL()}
${GUST_GLSL}
${SUN_SHADOW_GLSL}
${CLOUD_SHADOW_GLSL}
${SEA_HELIO_GLSL}

float inside(vec2 uv) {
  vec2 m = min(uv, 1.0 - uv);
  return smoothstep(0.0, 0.017, min(m.x, m.y));
}

// Stagger short, tapered strokes in chart space and retire them before they alias.
float dash(vec2 p, float t, float aa) {
  p.x += fract(floor(p.y) * 0.6180339) * 9.0 + t * 0.013;
  vec3 seed = fract(vec3(floor(p).xyx) * vec3(0.1031, 0.1030, 0.0973));
  seed += dot(seed, seed.yzx + 33.33);
  seed = fract((seed.xxy + seed.yzz) * seed.zyx);
  vec2 b = fract(p) - 0.5 + (seed.xy - 0.5) * vec2(0.19, 0.39);
  float ink = abs(b.y + (seed.y - 0.5) * b.x * b.x) + b.x * b.x * (0.89 + 3.1 * seed.x);
  float width = min(0.23, aa);
  return (1.0 - smoothstep(0.067 - width, 0.083 + width, ink)) *
    smoothstep(0.36, 0.91, seed.z) * (1.0 - smoothstep(0.12, 0.49, aa));
}

void main() {
  vec2 xz = vWorld.xz;
  vec2 view = xz - uCameraPos.xz;
  float d = max(length(view), 1.0);
  vec2 front = vec2(sin(uFwdAz), -cos(uFwdAz)), right = vec2(-front.y, front.x);
  vec2 p = vec2(dot(right, xz), dot(front, xz));
  float farK = dot(front, view) / uHorizonDist;
  float t = uTime;
  float fp = length(fwidth(xz));
  vec2 uv = (xz - uSdfBounds.xy) / (uSdfBounds.zw - uSdfBounds.xy);
  vec3 sdf = texture2D(uSdf, clamp(uv, 0.0, 1.0)).rgb;
  vec4 zones = texture2D(uZones, clamp(uv, 0.0, 1.0)) * inside(uv);
  float local = inside(uv) * (1.0 - smoothstep(470.0, 560.0, length(xz - uSceneCenter)));
  float coast = mix(100.0, (sdf.r - 0.5) * 128.0, local);
  float depth = mix(40.0, sdf.g * 40.0, local);
  float stone = min(coast, sdf.b * 16.0 + smoothstep(10.0, 22.0, coast) * 24.0);

  vec2 wu = (xz - uWakeBounds.xy) / (uWakeBounds.zw - uWakeBounds.xy);
  vec4 history = texture2D(uWake, clamp(wu, 0.0, 1.0)) * inside(wu);
  vec2 lu = mix(wu, (xz - uLiveBounds.xy) / max(uLiveBounds.zw - uLiveBounds.xy, vec2(1.0)), uRibbonsOn);
  vec4 live = texture2D(uWakeLive, clamp(lu, 0.0, 1.0)) * inside(lu);
  float contact = clamp(max(live.b, history.a * uWakeRgba), 0.0, 1.0);
  float slick = mix(live.a, history.b, uWakeRgba);
  float trail = min(history.r, 1.0);

  vec3 g;
  float crest;
  gerstnerSums(xz, t, g, crest);
  vec3 N = gerstnerNormalOf(g, uSea.x * vDamp);
  float swPhase = hbSwellPhase(xz, t);
  float storm = max(smoothstep(0.25, 0.84, uWeatherSea.x), uPrecip.x);
  float lowSun = (1.0 - smoothstep(0.13, 0.68, uSunDir.y)) * (1.0 - uNight);
  vec3 coarse = texture2D(uNoise, xz * 0.0034).rgb;
  vec3 fleck = texture2D(uNoise, xz * 0.041 + 0.018 * N.xz).rgb;
  float gust = hbGust(xz, uGust.w, uGust.xy) * uGust.z;
  float drift = 0.47 * sin(0.098 * p.x + 0.12 * p.y + 0.36 * t) + 3.1 * (coarse.g - 0.5);
  float stroke = dash(vec2(p.x * 0.059, (p.y + drift) * 0.27), t, 0.17 * fwidth(p.y));
  stroke *= (1.0 - 0.76 * slick) * (1.0 - 0.58 * zones.a) * (0.73 + 0.41 * uSea.y + 0.32 * gust);
  // Stretch two octaves across the swell so reflected light breaks up before the horizon.
  vec3 dapple = texture2D(uNoise, vec2(p.x * 0.0027, (p.y + drift) * 0.019 - t * 0.008)).rgb;
  float broad = (dapple.r - 0.5) * 3.2;

  // Quiet the wash behind chart lettering without changing the reef colour.
  float distanceTint = smoothstep(0.6, 1.0, farK);
  float shallow = 1.0 - smoothstep(0.7, 22.0, stone + 1.4 * (coarse.b - 0.5));
  float clarity = 1.0 - smoothstep(2.0, 21.0, depth);
  vec3 jade = mix(vec3(0.009, 0.063, 0.103), vec3(0.021, 0.201, 0.196), clarity * 0.63 + shallow * 0.37);
  jade = mix(jade, vec3(0.096, 0.276, 0.273), distanceTint);
  jade = mix(jade, vec3(0.033, 0.080, 0.138) + vec3(0.012, 0.072, 0.053) * shallow, lowSun * 0.71);
  jade *= 1.0 - 0.09 * zones.g;
  jade += vec3(0.0, 0.014, 0.009) * zones.b;
  jade = mix(jade, vec3(0.17, 0.77, 0.595), smoothstep(0.06, 0.84, zones.r));
  jade = mix(jade, vec3(0.012, 0.038, 0.053), storm * 0.76);
  jade = mix(jade, vec3(0.002, 0.009, 0.026) + vec3(0.002, 0.021, 0.024) * shallow + zones.r * vec3(0.009, 0.054, 0.069), uNight);
  float ripple = dot(N.xz, front);
  float pigment = 0.93 + 0.15 * coarse.g + 0.048 * broad + 0.72 * ripple + crest * uSea.x * 0.34 - 0.14 * gust;
  float wash = smoothstep(0.56, 0.74, dapple.g) * smoothstep(0.44, 0.78, coarse.r) * (1.0 - zones.a);
  float shade = hbSeaSunShadow(vec3(xz.x, 0.0, xz.y));
  float daylight = 1.0 - 0.84 * uNight;
  vec3 col = jade * (pigment + 0.12 * wash) * mix(0.38, 1.0, shade) * mix(0.47, 1.0, smoothstep(0.05, 2.7, stone));
  col += vec3(0.053, 0.144, 0.136) * stroke * (0.39 + 0.23 * shallow + 0.42 * distanceTint) * daylight;
  float cloud = hbCloudShadow(xz);
  col *= mix(1.0, cloud, 0.45 * daylight);
  col = mix(col, mix(vec3(0.36, 0.54, 0.49), vec3(0.82, 0.45, 0.26), lowSun) * daylight, smoothstep(0.942, 1.0, farK) * 0.46 * (1.0 - storm));

  // The stone film and first broken contour rise on the same crest.
  ${SWASH_GLSL}
  float lip = stone + 0.43 * (sw - 0.5) + 0.46 * (fleck.g - 0.5);
  float ring = min(abs(lip - 1.34), abs(lip - 3.5) + 0.09);
  float surf = (1.0 - smoothstep(0.01, 0.19 + min(fwidth(lip), 1.0) * 0.36, ring))
    * smoothstep(0.28, 0.6, coarse.r) * 0.36 * uSea.w * (1.0 - smoothstep(0.85, 3.0, fp));
  float caps = uSea.z * smoothstep(0.39, 0.82, crest + 0.56 * (fleck.r - 0.54)) * smoothstep(9.0, 50.0, coast);
  float reef = zones.r * smoothstep(0.68, 0.86, cos(swPhase + 0.37 * coast)) * smoothstep(0.42, 0.65, fleck.r) * 0.69;
  float fKel = smoothstep(0.16, 0.52, live.r * (0.55 + 0.9 * fleck.r)) * 0.75 * (1.0 - 0.45 * smoothstep(1.0, 2.5, fp));
  float wake = max(fKel, smoothstep(0.05, 0.56, trail * 0.86 + 0.46 * live.g + 0.62 * history.g) * (0.52 + 0.48 * fleck.g));
  float foam = max(max(surf, caps), max(reef, wake)) * (1.0 - smoothstep(0.83, 0.99, farK));
  col += vec3(0.035, 0.085, 0.072) * min(1.0, live.r + trail) * daylight;
  col = mix(col, vec3(0.72, 0.91, 0.75) * (0.87 - 0.71 * uNight), clamp(foam, 0.0, 1.0));

  // Broken glint follows the painted disc. The beacon has its own reach and extinction.
  vec2 ray = uGlintDir.xz / max(length(uGlintDir.xz), 0.001);
  float lat = abs(dot(view / d, vec2(-ray.y, ray.x)) + 0.24 * ripple + 0.014 * (fleck.r - 0.5));
  float column = (1.0 - smoothstep(0.008, 0.085, lat)) * smoothstep(0.57, 0.83, farK) * (1.0 - zones.a);
  float sparkle = smoothstep(0.585, 0.735, 0.59 * dapple.b + 0.41 * dapple.g);
  float flash = 0.64 * stroke * stroke + sparkle * (0.17 + 0.36 * dapple.r);
  vec2 rel = xz - uBeamPos.xz, bd = vec2(cos(uBeamAngle), sin(uBeamAngle));
  vec3 glint = uGlintCol * mix(vec3(0.81, 0.63, 0.41), vec3(0.46, 0.59, 0.76), uNight)
    * (column * (0.21 + 0.72 * lowSun) + 0.19 * hbHelioCoin(rel)) * flash * shade * cloud * (1.0 - storm);
#ifndef HB_LITE
  if (uWindowGlow > 0.015) {
    vec2 stepV = view / max(20.0, uCameraPos.y);
    vec2 bend = right * ((fleck.b - 0.5) * 0.91 + 1.8 * ripple);
    vec3 light = vec3(0.0);
    for (int j = 0; j < 3; j++) {
      vec2 hit = xz + stepV * (0.76 + float(j) * 2.3) + bend;
      vec2 q = (hit - uPoolBounds.xy) * uPoolBounds.zw;
      // The pool texture holds daytime anchors too. Use the same ignition as the receiving stone.
      vec4 pool = texture2D(uPoolTex, clamp(q, 0.0, 1.0));
      float rank = hbLampRank(vec3(hit.x, pool.a, hit.y), 0.5);
      float lit = smoothstep(0.02, 0.55, hbLampGlow(uWindowGlow, rank));
      light += pool.rgb * inside(q) * lit * uLampFar;
      if (uDynPool.x > 0.001) {
        vec2 v = (xz + stepV * (0.66 + float(j) * 1.22) + bend - uDynPoolBounds.xy) / (uDynPoolBounds.zw - uDynPoolBounds.xy);
        light += texture2D(uDynPoolTex, clamp(v, 0.0, 1.0)).rgb * inside(v) * uDynPool.x;
      }
    }
    for (int i = 0; i < ${MAX_NIGHT_GLINTS}; i++) {
      if (float(i) >= uNightGlintCount) break;
      vec4 pos = uNightGlintPos[i];
      vec2 offset = (xz + bend + stepV * pos.y - pos.xz) / max(pos.w, 1.0);
      vec2 brush = vec2(dot(offset, right) * 18.0, dot(offset, front) * 4.0);
      light += uNightGlintCol[i].rgb * (1.0 - smoothstep(0.0, 1.0, dot(brush, brush)));
    }
    col += light / (1.0 + light) * (0.014 + 0.17 * stroke + 0.093 * smoothstep(0.48, 0.74, dapple.g)) * uWindowGlow;
  }
#endif
  float along = dot(rel, bd);
  float spread = dot(rel, vec2(-bd.y, bd.x)) / (3.5 + max(0.0, along) * tan(uBeamShape.y) * 2.0);
  vec3 beam = uBeamCol * smoothstep(12.0, 74.0, along) * exp(-spread * spread - max(0.0, along) / max(2.0, uBeamShape.x * 0.55)) * (0.014 + 0.072 * stroke + 0.025 * sparkle);
  col = max(col + beam + glint, vec3(0.0)) * (1.0 - 0.68 * contact);
  // Rain erases the distant waterline into the same air as the bottom of the sky card.
  col = mix(col, uHaze, storm * 0.93 * smoothstep(0.88, 1.0, farK));
  if (uDebug == 1.0) col = vec3(trail, live.r, live.g);
  if (uDebug == 2.0) col = sdf;
  if (uDebug == 3.0) col = jade;
  if (uDebug == 5.0) col = vec3(surf, reef, foam);
  if (uDebug == 6.0) col = glint + beam;
  if (uDebug == 7.0) col = vec3(slick, contact, zones.a);
  if (uDebug == 8.0) col = vec3(shade);
  gl_FragColor = vec4(col, 1.0);
}`;
