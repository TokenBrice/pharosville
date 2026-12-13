import { POND_CENTER, POND_YAW, STONE_LAMPS, STONE_LAMP_HEIGHT } from "../garden/site";

const cosine = Math.cos(POND_YAW).toFixed(8);
const sine = Math.sin(POND_YAW).toFixed(8);

/** The water face clips the painting. Apply it as albedo so bridge, foliage and cloud shadows cross the fish. */
export const GLSL_POND = /* glsl */ `
#if !defined(HB_FLEET) && !defined(HB_VEG_INSTANCED)
#ifndef HB_LITE
void hbKoi(inout vec3 pool, vec2 q, float t, float detail, float aa) {
  // Local centre and signed radii. Each fish lingers at the far end of its loop.
  const vec4 paths[4] = vec4[4](
    vec4(-0.8, 6.9, 4.25, 2.58), vec4(-3.1, 3.3, 3.62, -2.15),
    vec4(2.4, 2.1, 3.0, 3.52), vec4(1.3, -4.8, 4.02, -3.07)
  );
  for (int i = 0; i < 4; i++) {
    vec4 path = paths[i];
    float j = float(i);
    float phase = t * (0.143 + 0.022 * j) + 1.64 + j * 1.85;
    float angle = phase + 0.94 * sin(phase);
    vec2 arc = vec2(cos(angle), sin(angle));
    vec2 delta = q - path.xy - path.zw * arc;
    float ping = fract(phase * 0.15915494 - 0.5) * 6.5;
    if (ping < 1.0) {
      vec2 wake = q - path.xy + vec2(path.z, 0.0);
      float radius = length(wake);
      float ring = radius - (0.28 + ping * 3.2);
      float edge = 1.0 - smoothstep(0.008, 0.054 + aa, abs(ring));
      float echo = 1.0 - smoothstep(0.004, 0.043 + aa, abs(ring + 0.38));
      float arcLight = 0.52 + 0.48 * abs(wake.y) / max(0.01, radius);
      pool += vec3(0.071, 0.124, 0.11) * detail * arcLight * (1.0 - ping) * (edge + 0.52 * echo);
    }
    if (dot(delta, delta) > 1.45) continue;
    vec2 heading = normalize(path.zw * vec2(-arc.y, arc.x));
    float u = dot(delta, heading);
    float v = dot(delta, vec2(-heading.y, heading.x));
    v += 0.17 * sin(4.0 * u + t * (3.25 + j * 0.17)) * max(-u, 0.0);
    float width = 0.18 + 0.07 * smoothstep(-0.55, 0.16, u);
    float body = (length(vec2((u - 0.035) / 0.69, v / width)) - 1.0) * width;
    float fin = abs(v) - 0.30 + 0.65 * abs(u - 0.11 + abs(v) * 0.52);
    float tail = max(abs(u + 0.73) - 0.17, abs(v) - 0.08 + (u + 0.61) * 0.48);
    float silhouette = min(body, min(fin, tail));
    float mask = 1.0 - smoothstep(-aa, aa, silhouette);
    float mark = sin(u * 10.0 + j * 1.9) + 0.52 * sin(v * 13.0 + j);
    vec3 fish = mix(vec3(0.94, 0.76, 0.52), vec3(0.98, 0.145, 0.023), smoothstep(0.05, 0.52, mark));
    pool *= 1.0 - 0.32 * detail * (1.0 - smoothstep(0.0, 0.145, silhouette));
    pool = mix(pool, fish, mask * detail * (0.66 + 0.22 * (1.0 - smoothstep(0.03, 0.18, abs(v)))));
  }
}
#endif

vec3 hbPond(vec3 world, float dW, out float reflection) {
  vec2 p = world.xz - vec2(${POND_CENTER[0].toFixed(6)}, ${POND_CENTER[2].toFixed(6)});
  mat2 local = mat2(${cosine}, ${sine}, ${(-Math.sin(POND_YAW)).toFixed(8)}, ${cosine});
  vec2 q = local * p;
  float wash = hbNoise(vec3(q * 0.26, 17.0));
  float dist = length(q * vec2(1.0, 0.85)) + (wash - 0.5) * 3.5;
  vec3 jade = mix(vec3(0.019, 0.161, 0.155), vec3(0.069, 0.269, 0.19), wash);
  vec3 pool = mix(vec3(0.004, 0.064, 0.077), jade, smoothstep(1.4, 11.6, dist));
  float stroke = 0.0;
  #ifndef HB_LITE
    float detail = 1.0 - smoothstep(0.23, 0.62, dW);
    if (detail > 0.0) {
      float t = uRunup.y;
      hbKoi(pool, q, t, detail, clamp(0.24 * dW, 0.018, 0.12));
      // Curl short strokes around the slower, broader swells.
      float swell = hbNoise(vec3(q * vec2(0.40, 0.66), t * 0.10));
      vec2 flow = vec2(q.x * 0.54 + t * 0.071, q.y * 3.6 + 1.6 * swell - t * 0.23);
      float ripple = hbNoise(vec3(flow, t * 0.17));
      stroke = detail * smoothstep(0.63, 0.87, ripple) * smoothstep(0.26, 0.62, swell);
      pool *= 1.0 + 0.17 * (swell - 0.5) * detail;
      pool += vec3(0.056, 0.078, 0.071) * stroke;
    }
  #endif
  reflection = 0.0;
  if (uWindowGlow > 0.02) {
    const vec3 lamps[${STONE_LAMPS.length}] = vec3[${STONE_LAMPS.length}](
      ${STONE_LAMPS.map(([x, y, z]) => `vec3(${x.toFixed(4)}, ${(y + STONE_LAMP_HEIGHT).toFixed(4)}, ${z.toFixed(4)})`).join(", ")}
    );
    for (int i = 0; i < ${STONE_LAMPS.length}; i++) {
      vec3 lamp = world;
      lamp.xz += (lamps[i].xz - q) * local;
      lamp.y += lamps[i].y;
      float reach = length(lamps[i].xz - q);
      float glow = hbLampGlow(uWindowGlow, hbLampRank(lamp, hbLampJitter(lamp.xz)));
      reflection += exp(-0.43 * reach) * glow * uLampFar * (0.36 + stroke * 0.54);
    }
  }
  return pool;
}
#endif
`;
