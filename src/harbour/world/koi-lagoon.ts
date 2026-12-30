/**
 * P2-02 (D7 = A) — the Stroll Garden's Koi Lagoon as ONE opaque, printed Pass-A disc.
 *
 * The garden island's hole in the coast (the Koi Lagoon) shows the open sea's own swell. This disc covers it at
 * +KOI_LAGOON_LIFT above sea level (under the lotus pads at +0.07 m) as one opaque woodblock MRT writer
 * (`userData.wbMrt`, depthWrite, polygonOffset, its own object id): no translucent RT1 blending, no `ocean-disp`
 * depression of the sea, no sort flip against the lotus pads. Everything still water shows is painted analytically:
 *   - a smooth depth bowl: deep cool mineral jade-teal at the centre, warm mossy-pebble shallows, a dark mossy shore and
 *     a moss course just inside it (no karesansui gravel rings);
 *   - eight printed 2D koi (ivory, antique gold, slate-blue asagi; never a red kōhaku) on the life/koi.ts paths, each
 *     with a soft floor shadow offset by the sun (the still water's depth) and a gently tapered tail sway;
 *   - sparse koi-kiss rings (at most two at once, life.koiRipples) and the garden fall's plunge rings (<= 1 / s);
 *   - a sky / canopy bokashi by time of day: jade by day, a warm amber sheen at dusk, quiet velvet indigo at night
 *     (capped at KOI_LAGOON_NIGHT_RUNG × uWbLadderRef).
 * Low (HB_LITE, colour only) keeps the bowl and the printed koi: no rings, no floor shadows, no pebble mottling.
 * Reduced motion holds the swim clock: the koi hold their pose and a ring already printed stays a still ring.
 *
 * Flat, always: the disc is a still plane at exactly sea level + KOI_LAGOON_LIFT, under the fixed lotus pads (+0.07 to
 * +0.09 m). It never rides the swell (a crest lift reached +0.105 m, over the pads). The inland sea's damped crests that
 * would pierce the print are instead removed at the source: the woodblock sea discards its own fragment inside the
 * lagoon footprint (OceanService.setKoiLagoon, wired by LifeSystem while this disc is mounted).
 */
import * as THREE from "three";
import { PREPARATION_DEFINES, type TierPreparationScope } from "../engine/types";
import {
  KOI_ASAGI_COAT, KOI_COATS, KOI_COUNT, KOI_PATH_GLSL, KOI_PIGMENTS, KOI_RIPPLE_LIFE, KOI_RIPPLE_RADIUS, KOI_RIPPLE_SLOTS,
  KOI_SCALE, KoiRippleRitual, koiPaths, type KoiLagoon, type KoiPath, type KoiRipple,
} from "../life/koi";
import { WB_FINISHED_BEACON } from "./woodblock-palette";
import { WATERFALL_DRY_FLOW } from "./waterfalls";
import { WB_INK_GLSL, WB_TONE_GLSL, WOODBLOCK_OBJECT_IDS, woodblockGlobals } from "./shaders/woodblock";

/** The lagoon's ink object id (RT1.b): the free reserved slot between ground cover (5) and OBJECT_ID_FIRST (8). */
export const KOI_LAGOON_OBJECT_ID = WOODBLOCK_OBJECT_IDS.koiLagoon;
/** RT1 ink weight (a WB_INK_LUT entry): a delicate keyline where the still water meets its kerb and the lotus pads. */
export const KOI_LAGOON_INK = 0.35;
/** The still surface above sea level (m): clear of the sea at rest, under the lotus pads (+0.07). */
export const KOI_LAGOON_LIFT = 0.04;
/** Law 4: the lagoon's luminance at full night, a ratio of the finished beacon B (× uWbLadderRef). */
export const KOI_LAGOON_NIGHT_RUNG = 0.12;
/** The garden fall's plunge rings: births per second (<= 1), each ring living two periods, out to this radius (m). */
export const KOI_PLUNGE_RING_RATE = 0.8;
export const KOI_PLUNGE_RADIUS = 2.2;
/** Night: the indigo block's value gain per unit of day luminance (an ivory koi's moon catch, no self-glow). */
export const KOI_MOON_CATCH = 2.6;
/** Where a koi's floor shadow falls below it (m of still water: the sun's offset scale). */
export const KOI_FLOOR_DEPTH = 0.35;
/**
 * P2-B SEASONAL HYDROLOGY: the dry season lowers and clears the lagoon (the shallows widen, the pebbles show, the koi
 * are less veiled) and calms the garden fall's plunge with the falls' volume (waterfalls.ts waterfallFlow). Rain
 * dimples: while the live weather rains, small rings print on the still water, a share of KOI_RAIN_CELL cells as heavy
 * as the rain; the rain clock holds under reduced motion (the dimples stay still prints). Colourless kinari / moon
 * rings: no light is added, so Law 4's cap and the RT1 ink are untouched.
 */
export const KOI_RAIN_CELL = 1.1;
export const KOI_RAIN_RATE = 0.9;
/** The share of cells dimpled at rain r (0 none … 1 a downpour): none without rain. */
export function koiRainDensity(rain: number): number {
  return rain > 0 && Number.isFinite(rain) ? 0.15 + 0.6 * Math.min(1, rain) : 0;
}
/** Disc tessellation: rings from the centre and stations round the shore (the garden bank's own 56 stations). */
export const KOI_LAGOON_RINGS = 10;
export const KOI_LAGOON_SEGMENTS = 56;

/** The lagoon's pigments (sRGB). Every warm one passes the One Warm-Hue firewall (H >= 36° or S <= 0.44). */
export const KOI_LAGOON_TOKENS = {
  /** the deep centre: cool mineral jade-teal */
  deep: "#123a3c",
  /** mid water: Hiroshige jade */
  jade: "#2c6459",
  /** warm mossy shallows */
  shallow: "#6f7f52",
  /** pebbles in the shallows */
  pebble: "#9a8f6c",
  /** the dark mossy shoreline edge */
  shore: "#27321f",
  /** the moss course just inside the shore */
  moss: "#55703a",
  /** the dusk sheen: warm amber (H 39.3°) */
  dusk: "#e8c27a",
  /** quiet velvet night indigo */
  night: "#1b2440",
  /** ring and plunge foam: kinari cream */
  foam: "#efe6cf",
  /** the rings at night: moon silver */
  moon: "#b8c5d4",
} as const;

/** CPU twin of the shader's night cap: the lagoon's ceiling luminance at night share n (× B = WB_FINISHED_BEACON). */
export function koiLagoonNightCap(night: number, ladderRef = WB_FINISHED_BEACON): number {
  const n = Math.min(1, Math.max(0, night));
  return (KOI_LAGOON_NIGHT_RUNG * ladderRef) / Math.max(n * n, 1e-3);
}

const f = (v: number) => v.toFixed(4);

export const KOI_LAGOON_VERT = /* glsl */ `
uniform vec2 uKoiSurf;   // sea level, the still surface's lift above it (m)
out vec3 vWorld;
void main() {
  vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
  // still water, flat at the lift: never lifted over the lotus pads by a crest (the sea discards inside the footprint)
  p.y = uKoiSurf.x + uKoiSurf.y;
  vWorld = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const KOI_N = KOI_COUNT;

/** The lagoon's fragment (exported for the shader-recipe registry, its uniform-control-flow and compile checks). */
export const KOI_LAGOON_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
#ifndef HB_LITE
layout(location = 1) out vec4 gInk;
#endif
in vec3 vWorld;
uniform vec4 uKoiL;                     // lagoon centre x, z, semi-axes x, z
uniform float uKoiT;                    // swim clock (s): held under reduced motion
uniform vec4 uKoiPath[${KOI_N}];        // start angle, angular speed, path scale, sway phase
uniform float uKoiEight[${KOI_N}];      // 0 an oval, 1 a figure-eight
uniform vec3 uKoiGround[4], uKoiPatch[4], uKoiIvory, uKoiSumi;
uniform vec4 uKoiRipple[${KOI_RIPPLE_SLOTS}];   // x, z, birth (swim clock), live
uniform vec4 uKoiPlunge;                // x, z, live, phase seed
uniform vec4 uKoiHydro;                 // dry season 0..1, rain dimple density 0..1, rain clock (s), raining
uniform vec3 uDeep, uJade, uShallow, uPebble, uShore, uMoss, uDusk, uIndigo, uFoam, uMoon, uWbHorizonHaze;
uniform vec3 uSunDir;
uniform float uNight, uWbExposure, uWbLadderRef;
${WB_INK_GLSL}
${WB_TONE_GLSL}
${KOI_PATH_GLSL}
float klHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float klNoise(vec2 p) {
  vec2 i = floor(p), u = fract(p);
  u = u * u * (3.0 - 2.0 * u);
  return mix(mix(klHash(i), klHash(i + vec2(1.0, 0.0)), u.x), mix(klHash(i + vec2(0.0, 1.0)), klHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// fish space (x along the heading, nose +0.5; y across): the body tapers from the shoulders to the tail root (-0.45)
float koiHalfWidth(float x) { return 0.15 * (0.5 + 0.5 * smoothstep(-0.48, 0.12, x)); }
float koiBody(vec2 q) { float w = koiHalfWidth(q.x); return (length(vec2((q.x + 0.02) / 0.5, q.y / w)) - 1.0) * w; }
float koiFins(vec2 q) {
  // the flowing tail: a fan from the root to its forked tip (-0.78)
  float tail = max(abs(q.x + 0.6) - 0.18, abs(q.y) - 0.03 - 0.55 * max(-0.42 - q.x, 0.0));
  tail = max(tail, -0.78 + 0.5 * (0.2 - abs(q.y)) - q.x);
  // two pectoral fins swept back from the shoulders
  vec2 fp = vec2(q.x - 0.15, abs(q.y) - 0.16);
  fp = vec2(0.83 * fp.x + 0.56 * fp.y, -0.56 * fp.x + 0.83 * fp.y);
  float fin = (length(fp / vec2(0.1, 0.04)) - 1.0) * 0.04;
  return min(tail, fin);
}
void main() {
  // every derivative first, in uniform control flow: the koi, ring and plunge loops below branch per fragment
  float aa = max(fwidth(vWorld.x) + fwidth(vWorld.z), 1e-3);
  vec2 e2 = (vWorld.xz - uKoiL.xy) / uKoiL.zw;
  float e = length(e2);                 // 0 centre .. 1 shore
  // the analytic bowl: deep cool mineral jade-teal at the centre, warm mossy-pebble shallows
  // the dry season: lower, clearer water, the shallows reaching further in
  float dry = clamp(uKoiHydro.x, 0.0, 1.0);
  float shelf = smoothstep(0.32 - 0.12 * dry, 0.9, e);
  vec3 col = mix(uDeep, uJade, smoothstep(0.0, 0.55, e));
  col = mix(col, uShallow, shelf);
  float rough = 0.5;
#ifndef HB_LITE
  float peb = klNoise(vWorld.xz * 1.3) * 0.6 + klNoise(vWorld.xz * 3.1 + 7.0) * 0.4;
  col = mix(col, uPebble, shelf * (0.45 + 0.2 * dry) * smoothstep(0.45, 0.8, peb));
  rough = klNoise(vWorld.xz * 0.7 + 3.0);
#endif
  // a moss course just inside the shore, then the dark mossy shoreline edge
  float moss = smoothstep(0.84 + 0.05 * rough, 0.92, e) * (1.0 - smoothstep(0.955, 0.985, e));
  col = mix(col, uMoss, 0.55 * moss);
  col = mix(col, uShore, smoothstep(0.95, 0.99, e));
  // canopy bokashi: the north cliff and its pines darken the water under them, fading south
  col = mix(col, uDeep * 0.8, 0.22 * (1.0 - smoothstep(-0.9, 0.1, e2.y)));

  // the printed koi, each over its own soft floor shadow (offset away from the sun: the still water's depth)
  vec2 sunOff = -uSunDir.xz / max(uSunDir.y, 0.3) * ${f(KOI_FLOOR_DEPTH)};
  float shadowK = 0.34 * (1.0 - 0.75 * uNight);
  for (int i = 0; i < ${KOI_N}; i++) {
    vec4 path = uKoiPath[i];
    vec2 c0 = koiAt(uKoiL, path, uKoiEight[i], uKoiT);
    vec2 rel = vWorld.xz - c0;
    if (min(dot(rel, rel), dot(rel - sunOff, rel - sunOff)) > 1.44) continue;
    vec2 head = c0 - koiAt(uKoiL, path, uKoiEight[i], uKoiT - 0.5);
    head = dot(head, head) > 1e-10 ? normalize(head) : vec2(1.0, 0.0);
    vec2 side = vec2(-head.y, head.x);
    vec2 q = vec2(dot(rel, head), dot(rel, side)) / ${f(KOI_SCALE)};
    // the tail sways, tapering from nothing at the shoulders to most at its tip
    float wig = sin(uKoiT * 2.4 + path.w + q.x * 4.5) * 0.07 * (1.0 - smoothstep(-0.7, 0.15, q.x));
    q.y -= wig;
    float body = koiBody(q) * ${f(KOI_SCALE)};
    float sd = min(body, koiFins(q) * ${f(KOI_SCALE)});
#ifndef HB_LITE
    vec2 qs = vec2(dot(rel - sunOff, head), dot(rel - sunOff, side)) / ${f(KOI_SCALE)};
    qs.y -= wig;
    float sh = min(koiBody(qs), koiFins(qs)) * ${f(KOI_SCALE)};
    col *= 1.0 - shadowK * (1.0 - smoothstep(-0.06, 0.14, sh));
#endif
    int coat = i - 4 * (i / 4);
    vec3 ground = uKoiGround[coat];
    float across = abs(q.y) / max(koiHalfWidth(q.x), 1e-3);
    float spots = smoothstep(0.46, 0.56, klNoise(q * vec2(7.0, 11.0) + float(i) * 3.7)) * (1.0 - smoothstep(0.55, 0.85, across));
    float m = coat == ${KOI_ASAGI_COAT} ? smoothstep(0.55, 0.8, across) : spots;
    vec3 coatC = mix(ground, uKoiPatch[coat], m);
    // fins and tail: paler and veiled by the water
    vec3 finC = mix(mix(ground, uKoiIvory, 0.45), col, 0.4);
    vec3 fish = mix(finC, coatC, 1.0 - smoothstep(-aa, aa, body));
    // just under the surface: the water veils every fish a little, the deeper half more
    fish = mix(fish, col, (0.12 + 0.1 * float(i - 2 * (i / 2))) * (1.0 - 0.4 * dry));
    col = mix(col, fish, 1.0 - smoothstep(-aa, aa, sd));
    // the cut round the silhouette: a thin sumi line, lighter than a keyline
    col = mix(col, uKoiSumi, 0.45 * (1.0 - smoothstep(0.0, aa * 1.2, abs(sd))));
  }

#ifndef HB_LITE
  vec3 ringC = mix(uFoam, uMoon, uNight);
  // a koi's kiss: two concentric ink rings spreading (ease-out cubic), fading as they go
  for (int k = 0; k < ${KOI_RIPPLE_SLOTS}; k++) {
    vec4 rp = uKoiRipple[k];
    float age = uKoiT - rp.z;
    if (rp.w < 0.5 || age < 0.0 || age >= ${f(KOI_RIPPLE_LIFE)}) continue;
    float u = age / ${f(KOI_RIPPLE_LIFE)}, v = 1.0 - u;
    float r = ${f(KOI_RIPPLE_RADIUS)} * (1.0 - v * v * v);
    float dist = length(vWorld.xz - rp.xy);
    float ring = max(1.0 - smoothstep(0.02, 0.02 + 1.5 * aa, abs(dist - r)), 0.7 * (1.0 - smoothstep(0.02, 0.02 + 1.5 * aa, abs(dist - 0.62 * r))));
    col = mix(col, ringC, 0.55 * v * v * ring);
  }
  // the garden fall's plunge: crisp concentric foam rings born <= 1 / s round a churning heart
  if (uKoiPlunge.z > 0.5) {
    float pd = length(vWorld.xz - uKoiPlunge.xy);
    float f0 = fract(uKoiT * ${f(KOI_PLUNGE_RING_RATE)} + uKoiPlunge.w);
    float foam = 0.0;
    for (int k = 0; k < 2; k++) {
      float u = (f0 + float(k)) * 0.5, v = 1.0 - u;
      float r = 0.3 + ${f(KOI_PLUNGE_RADIUS - 0.3)} * (1.0 - v * v * v);
      foam = max(foam, v * (1.0 - smoothstep(0.03, 0.03 + 1.5 * aa, abs(pd - r))));
    }
    float churn = (1.0 - smoothstep(0.3, 0.7, pd)) * smoothstep(0.35, 0.65, klNoise(vWorld.xz * 4.0 + vec2(0.0, uKoiT * 1.7)));
    // the fall's volume through the year (waterfalls.ts waterfallFlow)
    float flow = 1.0 - ${f(1 - WATERFALL_DRY_FLOW)} * dry;
    col = mix(col, ringC, max(0.7 * foam, 0.8 * churn) * flow);
  }
  // rain on the still water: one small dimple ring per dimpled cell, inside its cell (no neighbour reads)
  if (uKoiHydro.w > 0.5 && e < 0.95) {
    vec2 cell = floor(vWorld.xz / ${f(KOI_RAIN_CELL)});
    vec2 cc = (cell + 0.5 + 0.3 * (vec2(klHash(cell + 3.1), klHash(cell + 7.7)) - 0.5)) * ${f(KOI_RAIN_CELL)};
    float on = step(klHash(cell + 11.3), uKoiHydro.y);
    float age = fract(uKoiHydro.z * ${f(KOI_RAIN_RATE)} + klHash(cell + 19.1));
    float rr = 0.04 + 0.26 * age;
    float ring = 1.0 - smoothstep(0.012, 0.012 + 1.5 * aa, abs(length(vWorld.xz - cc) - rr));
    col = mix(col, ringC, 0.4 * on * (1.0 - age) * ring);
  }
  // the sky's horizon pigment glances off the far water (a bokashi, never a mirror)
  float glance = 1.0 - smoothstep(0.0, 0.7, normalize(cameraPosition - vWorld).y);
  col = mix(col, uWbHorizonHaze * 0.55, 0.2 * glance * (1.0 - uNight));
#endif

  // time of day: a warm amber sheen at dusk, then quiet velvet indigo at night. The night print is one indigo block
  // whose value follows the day's: the water at ~1.1x the indigo, an ivory koi's moon catch only ~0.04 above it
  float dusk = max((1.0 - smoothstep(0.06, 0.45, uSunDir.y)) * (1.0 - smoothstep(0.2, 0.6, uNight)),
                   smoothstep(0.05, 0.4, uNight) * (1.0 - smoothstep(0.55, 0.9, uNight)));
  col = mix(col, col * wbHue(uDusk, 0.7) + uDusk * 0.03, 0.45 * dusk);
  vec3 velvet = uIndigo * (1.0 + ${f(KOI_MOON_CATCH)} * clamp(wbLuma(col), 0.0, 1.0));
  col = mix(col, velvet, uNight);
  // DEWS aizuri-e: the decorative water drains toward Prussian indigo with the band
  col = wbAizuri(col, uAizuriSat);
  // Law 4: never brighter than ${KOI_LAGOON_NIGHT_RUNG} B at full night (ratio × uWbLadderRef)
  float capY = ${f(KOI_LAGOON_NIGHT_RUNG)} * uWbLadderRef / max(uNight * uNight, 1e-3);
  col *= min(1.0, capY / max(wbLuma(col), 1e-4));
  gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);
#ifndef HB_LITE
  gInk = wbInkTexel(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0), ${KOI_LAGOON_OBJECT_ID.toFixed(1)}, 0.35, 0.0, 0.0, 0.0);
#endif
}
`;

/** Polar radius (m) of the lagoon ellipse at angle t. */
const polarRadius = (l: KoiLagoon, t: number) => 1 / Math.hypot(Math.cos(t) / l.rx, Math.sin(t) / l.rz);

/**
 * The disc: a centre vertex and `rings` ellipses out to the shore, `segments` stations round each at the garden bank's
 * own polar angles (its rim is the bank's waterline ring), wound to face up. Built at sea level + lift in world space.
 */
export function koiLagoonGeometry(l: KoiLagoon, rings = KOI_LAGOON_RINGS, segments = KOI_LAGOON_SEGMENTS): THREE.BufferGeometry {
  const R = Math.max(1, Math.floor(rings)), S = Math.max(3, Math.floor(segments));
  const y = l.y + KOI_LAGOON_LIFT;
  const pos = new Float32Array((1 + R * S) * 3);
  pos.set([l.x, y, l.z], 0);
  for (let k = 1; k <= R; k++) for (let i = 0; i < S; i++) {
    const t = -Math.PI + ((i + 0.5) * 2 * Math.PI) / S, r = polarRadius(l, t) * (k / R), j = 1 + (k - 1) * S + i;
    pos.set([l.x + r * Math.cos(t), y, l.z + r * Math.sin(t)], j * 3);
  }
  const idx: number[] = [];
  const at = (k: number, i: number) => 1 + (k - 1) * S + (i % S);
  for (let i = 0; i < S; i++) idx.push(0, at(1, i + 1), at(1, i));
  for (let k = 1; k < R; k++) for (let i = 0; i < S; i++) {
    const a = at(k, i), b = at(k, i + 1), c = at(k + 1, i), d = at(k + 1, i + 1);
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

export interface KoiLagoonOptions {
  /** World uniforms bound by reference: the night share and the direction to the sun (moon at night). */
  world?: { uNight?: THREE.IUniform<number>; uSunDir?: THREE.IUniform<THREE.Vector3> };
  /** A waterfall's plunge point inside the lagoon (x, z): painted as crisp foam rings. */
  plunge?: readonly [number, number] | null;
  /** Start on the Low (HB_LITE, colour-only) program. */
  lite?: boolean;
  seed?: number;
}

const color = (hex: string) => new THREE.Color(hex);

/**
 * The lagoon's program (Full, or Low with `opts.lite`): its own uniforms, the koi paths', the world's and the woodblock
 * globals by reference. Exported for the shader-recipe registry; KoiLagoonSurface builds its draw on it.
 */
export function createKoiLagoonMaterial(lagoon: KoiLagoon, opts: KoiLagoonOptions = {}, paths: readonly KoiPath[] = koiPaths(KOI_COUNT, opts.seed ?? 71)): THREE.ShaderMaterial {
  const plunge = opts.plunge ?? null, world = opts.world ?? {};
  const T = KOI_LAGOON_TOKENS;
  const material = new THREE.ShaderMaterial({
    name: "hb_wb_koi_lagoon", glslVersion: THREE.GLSL3, vertexShader: KOI_LAGOON_VERT, fragmentShader: KOI_LAGOON_FRAG,
    uniforms: {
      uKoiT: { value: 0 },
      uKoiL: { value: new THREE.Vector4(lagoon.x, lagoon.z, lagoon.rx, lagoon.rz) },
      uKoiSurf: { value: new THREE.Vector2(lagoon.y, KOI_LAGOON_LIFT) },
      uKoiRipple: { value: Array.from({ length: KOI_RIPPLE_SLOTS }, () => new THREE.Vector4()) },
      uKoiPlunge: { value: plunge ? new THREE.Vector4(plunge[0], plunge[1], 1, Math.abs(plunge[0] * 0.37 + plunge[1] * 0.73) % 1) : new THREE.Vector4() },
      uKoiHydro: { value: new THREE.Vector4(0, 0, 0, 0) },
      uKoiPath: { value: paths.map((p) => new THREE.Vector4(p.phase, p.speed, p.scale, p.sway)) },
      uKoiEight: { value: paths.map((p) => p.eight) },
      uKoiGround: { value: KOI_COATS.map(([g]) => color(KOI_PIGMENTS[g])) },
      uKoiPatch: { value: KOI_COATS.map(([, p]) => color(KOI_PIGMENTS[p])) },
      uKoiIvory: { value: color(KOI_PIGMENTS.kinariIvory) },
      uKoiSumi: { value: color(KOI_PIGMENTS.sumiInk) },
      uDeep: { value: color(T.deep) }, uJade: { value: color(T.jade) }, uShallow: { value: color(T.shallow) },
      uPebble: { value: color(T.pebble) }, uShore: { value: color(T.shore) }, uMoss: { value: color(T.moss) },
      uDusk: { value: color(T.dusk) }, uIndigo: { value: color(T.night) }, uFoam: { value: color(T.foam) },
      uMoon: { value: color(T.moon) },
      uNight: world.uNight ?? { value: 0 },
      uSunDir: world.uSunDir ?? { value: new THREE.Vector3(0.4, 0.6, 0.3).normalize() },
      uWbExposure: woodblockGlobals.uWbExposure,
      uAizuriSat: woodblockGlobals.uAizuriSat,
      uWbLadderRef: woodblockGlobals.uWbLadderRef,
      uWbHorizonHaze: woodblockGlobals.uWbHorizonHaze,
    },
    defines: opts.lite ? { HB_LITE: "" } : {},
    // one opaque Pass-A writer: depth like any solid; the polygon offset is a pure tie-breaker (units only: a slope term
    // would pull the disc over the lotus pads 3 cm above it at grazing views)
    transparent: false, depthWrite: true, depthTest: true,
    polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: -2,
    side: THREE.FrontSide, fog: false, toneMapped: false,
  });
  // always an MRT writer: WoodblockMRTPass draws it in Pass A (RT0 + RT1, or RT0 alone when lite)
  material.userData.wbMrt = true;
  material.customProgramCacheKey = () => `hb_wb_koi_lagoon_${"HB_LITE" in (material.defines ?? {}) ? 1 : 0}`;
  return material;
}

/** One opaque Pass-A draw: the lagoon's printed still water, koi and rings. */
export class KoiLagoonSurface implements TierPreparationScope {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly paths: KoiPath[];
  readonly uniforms: {
    uKoiT: THREE.IUniform<number>;
    uKoiL: THREE.IUniform<THREE.Vector4>;
    uKoiSurf: THREE.IUniform<THREE.Vector2>;
    uKoiRipple: THREE.IUniform<THREE.Vector4[]>;
    uKoiPlunge: THREE.IUniform<THREE.Vector4>;
    uKoiHydro: THREE.IUniform<THREE.Vector4>;
  };
  private readonly ritual: KoiRippleRitual;
  private preparationLite: boolean | null = null;

  constructor(readonly lagoon: KoiLagoon, opts: KoiLagoonOptions = {}) {
    this.paths = koiPaths(KOI_COUNT, opts.seed ?? 71);
    this.ritual = new KoiRippleRitual(lagoon, this.paths);
    this.material = createKoiLagoonMaterial(lagoon, opts, this.paths);
    this.uniforms = this.material.uniforms as unknown as KoiLagoonSurface["uniforms"];
    (this.material as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES] = () => this.variantDefines();
    this.material.customProgramCacheKey = () => `hb_wb_koi_lagoon_${this.targetLite() ? 1 : 0}`;
    this.mesh = new THREE.Mesh(koiLagoonGeometry(lagoon), this.material);
    this.mesh.name = "life-koi-lagoon";
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    // the bound target is the truth: two colour attachments get the gInk program, one (Low's RT0) the colour-only one
    this.mesh.onBeforeRender = (renderer) => { this.matchTarget(renderer.getRenderTarget()); };
  }

  /** The swim clock (s; holds under reduced motion). */
  get clock(): number { return this.uniforms.uKoiT.value; }

  /** The koi-kiss rings still spreading (at most KOI_RIPPLE_SLOTS): life.koiRipples. */
  get ripples(): readonly KoiRipple[] { return this.ritual.ripples; }

  /** True while the HB_LITE (single colour output) program is selected. */
  get lite(): boolean { return "HB_LITE" in (this.material.defines ?? {}); }

  private targetLite(): boolean { return this.preparationLite ?? this.lite; }

  private variantDefines(): Record<string, string> {
    const defines = { ...(this.material.defines as Record<string, string>) };
    if (this.targetLite()) defines.HB_LITE = ""; else delete defines.HB_LITE;
    return defines;
  }

  setLite(lite: boolean): void {
    if (this.lite === lite) return;
    const d = { ...this.material.defines };
    if (lite) d.HB_LITE = ""; else delete d.HB_LITE;
    this.material.defines = d;
    this.material.needsUpdate = true;
  }

  /** Synchronously select a target tier variant for preparation; live defines stay untouched. */
  preparationScope(lite: boolean): () => void {
    const previous = this.preparationLite;
    this.preparationLite = lite;
    return () => { this.preparationLite = previous; };
  }

  /** HB_LITE exactly when the bound target has fewer than two colour attachments. Returns the lite state selected. */
  matchTarget(target: THREE.WebGLRenderTarget | null): boolean {
    const lite = (target?.textures?.length ?? 0) < 2;
    this.setLite(lite);
    return lite;
  }

  /** @param moving false under reduced motion: the clock holds, the koi hold their pose, no new kiss is scheduled */
  update(dt: number, moving: boolean): void {
    if (moving && dt > 0) this.uniforms.uKoiT.value += dt;
    if (!this.ritual.step(this.uniforms.uKoiT.value)) return;
    const live = this.ritual.ripples, slots = this.uniforms.uKoiRipple.value;
    for (let k = 0; k < slots.length; k++) {
      const r = live[k];
      if (r) slots[k].set(r.x, r.z, r.t0, 1); else slots[k].set(0, 0, 0, 0);
    }
  }

  /**
   * P2-B seasonal hydrology: `dry` the dry-season share (0..1), `rain` the live weather's rain (0 none / stale / unread
   * … 1); the rain clock runs only while it rains and motion is allowed.
   */
  setHydrology(dry: number, rain: number, dt: number, moving: boolean): void {
    const h = this.uniforms.uKoiHydro.value, density = koiRainDensity(rain);
    h.x = Math.min(1, Math.max(0, Number.isFinite(dry) ? dry : 0));
    h.y = density;
    if (density > 0 && moving && dt > 0) h.z += dt;
    h.w = density > 0 ? 1 : 0;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
