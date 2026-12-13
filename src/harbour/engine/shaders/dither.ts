export const DITHER_FRAG = /* glsl */ `
uniform float uTooth;
float hbIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float hbH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float hbVal(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hbH(i), hbH(i + vec2(1.0, 0.0)), f.x), mix(hbH(i + vec2(0.0, 1.0)), hbH(i + 1.0), f.x), f.y);
}
float hbDistance(vec2 uv) {
  return -perspectiveDepthToViewZ(readDepth(uv), cameraNear, cameraFar);
}
float hbContour(vec2 uv, float depth) {
  if (depth >= 0.999999) return 0.0;
  float d = -perspectiveDepthToViewZ(depth, cameraNear, cameraFar);
  vec2 dx = vec2(texelSize.x, 0.0), dy = vec2(0.0, texelSize.y);
  vec2 a = (vec2(hbDistance(uv - dx), hbDistance(uv - dy)) - d) / max(1.0, d);
  vec2 b = (vec2(hbDistance(uv + dx), hbDistance(uv + dy)) - d) / max(1.0, d);
  // Ink only the near side of a step. Spare thin rigging with open space on both sides.
  vec2 edge = smoothstep(0.005, 0.03, a + b) * (1.0 - smoothstep(0.003, 0.012, min(a, b)));
  return max(edge.x, edge.y);
}
void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  vec3 c = clamp(inputColor.rgb, 0.0, 1.0);
  float y = dot(c, vec3(0.24, 0.68, 0.08));
  float wash = 1.0 - smoothstep(0.78, 0.99, y);
  vec3 ink = vec3(0.045, 0.109, 0.129);
  vec3 paper = vec3(1.0, 0.968, 0.875);
  vec3 pigment = mix(vec3(y), c, 1.075);
  pigment += (floor(y * 10.0 + 0.5) * 0.1 - y) * 0.12;
  c = mix(c, mix(ink, paper, clamp((pigment - 0.06) * 1.115, 0.0, 1.0)), 0.65 * wash);
  c = mix(c, ink, hbContour(uv, depth) * 0.31 * wash);

  vec2 p = gl_FragCoord.xy;
  float fibre = hbIgn(p) - 0.5;
  if (uTooth > 0.0) {
    float tooth = hbVal(p * 0.53) * 0.64 + hbVal(p * 0.119) * 0.36 - 0.5;
    float mid = smoothstep(0.08, 0.30, y) * (1.0 - smoothstep(0.55, 0.88, y));
    float dash = smoothstep(0.55, 0.96, sin(0.86 * p.x + 1.73 * p.y + 0.3 * tooth));
    c += uTooth * mid * (0.019 * fibre + 0.036 * tooth - c * 0.032 * dash);
  }
  float dither = fibre + hbIgn(p + vec2(5.588, 7.31)) - 0.5;
  outputColor = vec4(c + dither / 255.0, inputColor.a);
}`;
