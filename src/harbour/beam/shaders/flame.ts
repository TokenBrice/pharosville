export const FLAME_VERT = /* glsl */ `
attribute vec4 aCard;        // x, z offset (m), width, height
attribute vec3 aSeed;        // x phase, y rand, z yaw off the camera (crossed sheets)
uniform vec3 uOrigin;
uniform float uFireT;
uniform float uLevel;
uniform vec4 uWind;          // xy downwind (x, z), z strength
varying vec2 vUv;
varying vec3 vSeed;
void main() {
  // cylindrical billboard turned a little off the camera, so the tongues cross in depth instead of stacking
  vec3 c = uOrigin + vec3(aCard.x, 0.0, aCard.y);
  vec3 toCam = cameraPosition - c; toCam.y = 0.0;
  vec3 fwd = normalize(toCam + vec3(1e-4, 0.0, 0.0));
  float cy = cos(aSeed.z), sy = sin(aSeed.z);
  vec3 f2 = vec3(fwd.x * cy - fwd.z * sy, 0.0, fwd.x * sy + fwd.z * cy);
  vec3 right = vec3(f2.z, 0.0, -f2.x);
  float ph = aSeed.x * 6.2831;
  // each tongue breathes on its own clock: leaps, curls and gutters organically
  float leap = 0.66 + 0.21 * sin(uFireT * (2.2 + aSeed.y * 1.7) + ph) + 0.13 * sin(uFireT * (5.6 + aSeed.y * 2.2) + ph * 3.1);
  float h = aCard.w * leap * mix(0.25, 1.0, uLevel);
  vec2 q = position.xy;                         // x -0.5..0.5, y 0..1
  float sway = (sin(uFireT * (2.0 + aSeed.y * 1.1) + ph) * 0.25 + sin(uFireT * 5.1 + ph * 2.1) * 0.09) * q.y * q.y;
  vec3 p = c + right * (q.x * aCard.z + sway * aCard.z) + vec3(0.0, q.y * h, 0.0);
  // the tips lean downwind with turbulence
  p.xz += uWind.xy * (0.32 + 1.25 * uWind.z) * q.y * q.y * h * 0.13;
  p += fwd * 0.6;                               // a little toward the viewer so the brazier rim never clips the base
  vUv = vec2(q.x + 0.5, q.y);
  vSeed = aSeed;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

// premultiplied "over-additive" blending (ONE, ONE_MINUS_SRC_ALPHA): overlapping tongues keep sculptural
// blackbody colour instead of summing to flat electric white; only the dense low core runs incandescent white-gold
export const FLAME_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform float uFireT;
uniform float uLevel;
uniform float uGain;
uniform vec3 uTint;
varying vec2 vUv;
varying vec3 vSeed;
void main() {
  float u = vUv.x - 0.5, v = vUv.y;
  float sp = 0.58 + 0.36 * vSeed.y;
  // swirling two-frequency outline wander + upward curl
  float wob1 = texture2D(uNoise, vec2(v * 0.34 + vSeed.x, uFireT * 0.24 * sp + vSeed.y)).r - 0.5;
  float wob2 = texture2D(uNoise, vec2(v * 0.85 - vSeed.y, uFireT * 0.48 * sp + vSeed.x)).g - 0.5;
  float wob = wob1 * 0.72 + wob2 * 0.28;
  float hw = mix(0.47, 0.04, pow(max(v, 0.0), 0.72));
  float uShift = u - wob * 0.36 * v;
  float body = 1.0 - smoothstep(hw * 0.48, hw, abs(uShift));
  // vertically stretched multi-octave scrolling turbulence tears the upper half into sculptural licks
  vec2 nuv = vec2(uShift * 0.95 + vSeed.x, v * 0.36 - uFireT * (0.66 * sp + 0.16));
  float n1 = texture2D(uNoise, nuv).g;
  float n2 = texture2D(uNoise, nuv * 2.25 + vec2(0.37, -uFireT * 0.22)).b;
  float n3 = texture2D(uNoise, nuv * 4.1 + vec2(0.71, uFireT * 0.12)).r;
  float n = n1 * 0.54 + n2 * 0.34 + n3 * 0.16;
  float a = body * smoothstep(v * 1.04 - 0.08, v * 1.04 + 0.16, n * 1.3 + 0.14) * smoothstep(0.0, 0.06, v);
  if (a < 0.01) discard;
  // volumetric blackbody temperature: incandescent white-gold core → molten amber → fiery orange → smoky crimson tips
  float core = (1.0 - smoothstep(0.0, 0.42, abs(uShift) / max(hw, 0.05))) * (1.0 - smoothstep(0.04, 0.58, v));
  float heat = clamp((1.0 - v) * 0.84 * a + core * 0.62 - 0.06, 0.0, 1.0);
  vec3 soot = vec3(0.48, 0.03, 0.005);
  vec3 crimson = vec3(0.95, 0.18, 0.02);
  vec3 orange = vec3(1.0, 0.44, 0.06);
  vec3 gold = vec3(1.0, 0.76, 0.26);
  vec3 white = vec3(1.0, 0.95, 0.76);
  vec3 col = heat < 0.25 ? mix(soot, crimson, heat / 0.25)
    : heat < 0.52 ? mix(crimson, orange, (heat - 0.25) / 0.27)
    : heat < 0.78 ? mix(orange, gold, (heat - 0.52) / 0.26)
    : mix(gold, white, (heat - 0.78) / 0.22);
  col *= mix(0.48, 1.08, smoothstep(0.08, 0.48, heat));
  col *= uTint;
  float k = a * uLevel;
  gl_FragColor = vec4(col * k * uGain * (0.62 + 0.98 * heat), k * 0.78);
}`;

/**
 * P2-10 sculpted hono (shared by the v3 Pharos fire and the v3 Burn / Mint flames): three clean flame tongues on a
 * card (u -0.5..0.5, v 0..1), a tall centre blade and two shorter flanking tongues curling outward, each a tapered blade
 * with a full belly and a fine flicked tip. Returns the inset (card units, > 0 inside; the union is continuous, so its
 * fwidth stays well defined) and the winning tongue's height share (0 root .. 1 tip, for the dry-brush tip).
 */
export const HONO_GLSL = /* glsl */ `
vec2 honoBlade(vec2 p, float cx, float h, float w, float curl) {
  float t = clamp(p.y / h, 0.0, 1.0);
  float hw = w * pow(1.0 - t, 0.85) * (0.72 + 0.5 * sin(3.1416 * min(t * 1.3, 1.0)));
  return vec2(min(hw - abs(p.x - cx - curl * t * t), (h - p.y) * 0.5), p.y / h);
}
vec2 honoTongues(vec2 p, vec3 seed, float time, float wob) {
  float ph = seed.x * 6.2831, lean = seed.y < 0.5 ? -1.0 : 1.0;
  vec2 a = honoBlade(vec2(p.x - wob * p.y, p.y), 0.0, 0.97, 0.34, 0.07 * lean);
  vec2 b = honoBlade(p, -0.16, 0.56 + 0.07 * sin(time * (3.1 + seed.y) + ph), 0.2, -0.13);
  vec2 c = honoBlade(p, 0.17, 0.5 + 0.07 * sin(time * (3.7 + seed.y) + ph * 1.7), 0.18, 0.14);
  vec2 m = a.x >= b.x ? a : b;
  return m.x >= c.x ? m : c;
}
// the stepped bands of a tongue: x inside its sumi border, y the flame band, z the heart; w the dry-brush tip alpha
vec4 honoBands(vec2 tg, float hair) {
  float d = tg.x;
  float aa = fwidth(d) + 1e-3;
  float tip = smoothstep(0.58, 1.0, tg.y);
  float dry = hair + 0.02 - 0.62 * tip;
  float aaH = fwidth(dry) + 1e-3;
  float bw = clamp(1.2 * aa, 0.025, 0.05);
  float a = smoothstep(-aa, aa, d) * smoothstep(-aaH, aaH, dry) * (1.0 - 0.45 * tip * tip);
  return vec4(smoothstep(bw - aa, bw + aa, d), smoothstep(bw + 0.05 - aa, bw + 0.05 + aa, d), smoothstep(bw + 0.11 - aa, bw + 0.11 + aa, d), a);
}
`;

/**
 * v3 woodblock press (LighthouseSystem swaps it in): the steady fire as sculpted hono tongues (HONO_GLSL), carved in
 * stepped flat bands inside a thin sumi-umber border with a soft dry-brush tip, instead of the noise-torn licks. Its
 * three cool stops sit outside the One Scarlet band: smoky umber, deep amber and molten honey (display H 38.7°, 36.3°,
 * 36.7°, each stop's linear Y within 0.01 of the legacy soot-red, crimson and orange), so no blend through the softclip
 * prints alarm scarlet on a calm PSI; the luminance profile (heat) keeps the legacy curve. The PSI band tint (uTint)
 * still reddens the whole fire on an alarm reading. All derivatives come before the one discard. The legacy v2 program
 * is untouched.
 */
export const FLAME_STOPS_WOODBLOCK = { soot: "#7a5a20", crimson: "#c9933f", orange: "#f0b860" } as const;
export const FLAME_FRAG_WOODBLOCK = /* glsl */ `
uniform sampler2D uNoise;
uniform float uFireT;
uniform float uLevel;
uniform float uGain;
uniform vec3 uTint;
varying vec2 vUv;
varying vec3 vSeed;
${HONO_GLSL}
void main() {
  float u = vUv.x - 0.5, v = vUv.y;
  float sp = 0.58 + 0.36 * vSeed.y;
  // the centre blade licks sideways on a slow wander; lengthwise hairs scroll up the tongues for the dry-brush tip
  float wob = texture2D(uNoise, vec2(v * 0.3 + vSeed.x, uFireT * 0.24 * sp + vSeed.y)).r - 0.5;
  float hair = texture2D(uNoise, vec2(u * 2.4 + vSeed.x, v * 0.42 - uFireT * (0.5 * sp + 0.12))).g;
  vec4 b = honoBands(honoTongues(vec2(u, v), vSeed, uFireT, wob * 0.32), hair);
  float a = b.w * smoothstep(0.0, 0.05, v);
  if (a < 0.01) discard;
  vec3 soot = vec3(0.1946, 0.1022, 0.0144);
  vec3 crimson = vec3(0.5841, 0.2918, 0.0497);
  vec3 orange = vec3(0.8714, 0.4793, 0.1170);
  vec3 gold = vec3(1.0, 0.76, 0.26);
  vec3 white = vec3(1.0, 0.95, 0.76);
  // flat stepped bands: the sumi-umber border, the amber flame, the honey body, the gold heart (a bokashi to white at the root)
  vec3 col = mix(soot, crimson, b.x);
  col = mix(col, orange, b.y);
  col = mix(col, mix(gold, white, 1.0 - smoothstep(0.1, 0.34, v)), b.z);
  float heat = 0.1 + 0.3 * b.x + 0.3 * b.y + 0.3 * b.z;
  col *= mix(0.48, 1.08, smoothstep(0.08, 0.48, heat));
  col *= uTint;
  float k = a * uLevel;
  gl_FragColor = vec4(col * k * uGain * (0.62 + 0.98 * heat), k * 0.78);
}`;
