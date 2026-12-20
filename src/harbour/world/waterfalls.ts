/**
 * v3 archipelago waterfalls: carved jade *taki* (P2-03), inland-notch ribbons whose foot mist is the kigo drift's.
 *
 * Each `WaterfallAnchorV3` becomes one opaque ribbon (a free-fall arc from the notch lip `top` to the pool `bottom`,
 * widening a little as it falls) printed as a carved woodblock cascade, after Hokusai's and Hiroshige's falls: three or
 * four parallel strands parted by narrow dark wet-rock gaps, their carved ivory striations lengthening and quickening
 * as the water falls, one ink-cut highlight at the lip, aeration whitening toward the plunge and crisp concentric
 * plunge-pool foam rings at the foot (born <= WATERFALL_PLUNGE_RATE per second, painted on the sheet itself: no ring
 * mesh). Every fall has its own seed (strand count, warp and scroll pace), so the garden and Acropolis falls never
 * scroll in lockstep; at night the sheet settles under WATERFALL_NIGHT_RUNG × uWbLadderRef (never a glowing white
 * ribbon). The scroll clock is the caller's MotionClock: under reduced motion the falls hold as a still carved print.
 * It writes the ink buffer as a thin waterfall object so the composite keylines it without boxing.
 * P3-01: the falls draw no mist of their own. The one decorative kasumi owner (life/kigo-drift.ts) hangs a soft card at
 * each inland `mistOrigin`, held at night under 0.15 × uWbLadderRef at alpha <= 0.10, so the plunge foot stays <= 0.16 B.
 * A fall that plunges into the Koi Lagoon (the garden fall) yields its sheet's plunge rings to the lagoon's printed
 * ones while the lagoon prints them (Full / Medium); on Low (the lagoon's HB_LITE program has no rings) it keeps them. There are deliberately NO sea-level foam or breaker rings under the falls: the pools are inland, and
 * the sea's own shore treatment stays the only foam in the frame.
 */
import * as THREE from "three";
import type { WaterfallAnchorV3 } from "../layout/types";
import type { KoiLagoon } from "../life/koi";
import { PREPARATION_DEFINES, type TierPreparationScope } from "../engine/types";
import { WB_FINISHED_BEACON, WOODBLOCK_TOKENS } from "./woodblock-palette";
import { WB_INK_GLSL, WB_TONE_GLSL, WOODBLOCK_OBJECT_IDS, woodblockGlobals } from "./shaders/woodblock";

export const WATERFALL_SEGMENTS = 24;
/** Width gain from lip to pool (the sheet spreads as it falls). */
export const WATERFALL_SPREAD = 0.28;
/**
 * Law 4 night and storm falls: the sheet's value at full night (~60 % dimmer than by day, never a neon-cyan ribbon in
 * the dark) and under a full storm deck, where it also contracts into moody aizuri-e mist-slate.
 */
export const WATERFALL_NIGHT_VALUE = 0.34;
export const WATERFALL_STORM_VALUE = 0.62;
/** Law 4: the sheet's luminance ceiling at full night, a ratio of the finished beacon B (× uWbLadderRef). */
export const WATERFALL_NIGHT_RUNG = 0.16;
/** Plunge-pool foam rings: births per second at the foot of each fall (<= 1), each ring living two periods. */
export const WATERFALL_PLUNGE_RATE = 0.8;
/** The plunge rings' reach on the sheet, as a share of the fall's lip width. */
export const WATERFALL_PLUNGE_REACH = 0.62;
/** The wet-rock gaps parting the strands (strand-space half-width at the lip; they close toward the plunge). */
export const WATERFALL_GAP = 0.08;
/** Mist-slate the falls drain toward under a storm (and the moonlit silver they settle into at night). */
export const WATERFALL_STORM_SLATE = "#5d7480";
/**
 * P2-B SEASONAL HYDROLOGY: the falls' volume through the year (the meadow's own dry season, ground-year.ts drySeasonAt):
 * 1 in the wet months, down to WATERFALL_DRY_FLOW at the height of the dry season, when the strands thin, the gaps of
 * wet rock between them widen and the plunge churns less. A calendar fact (no reading needed); no light is added, so
 * Law 4's cap and the RT1 ink are untouched.
 */
export const WATERFALL_DRY_FLOW = 0.45;
/** The falls' volume (WATERFALL_DRY_FLOW … 1) for a dry-season share (0 wet … 1 the height of the dry season). */
export function waterfallFlow(dry: number): number {
  const d = Math.min(1, Math.max(0, Number.isFinite(dry) ? dry : 0));
  return 1 - (1 - WATERFALL_DRY_FLOW) * d;
}
/** Module-level (like lamp-wave's): every fall's sheet binds it; the life system writes it from the season's phase. */
export const hydrologyUniforms = { uFlow: { value: 1 } };
export const WATERFALL_MOON_SILVER = "#9fb3bb";

/** CPU twin of the sheet's night ceiling: WATERFALL_NIGHT_RUNG × B at full night, opening as night² falls away. */
export function waterfallNightCap(night: number, ladderRef = WB_FINISHED_BEACON): number {
  const n = Math.min(1, Math.max(0, night));
  return (WATERFALL_NIGHT_RUNG * ladderRef) / Math.max(n * n, 1e-3);
}

/** True when the fall plunges inside the lagoon's ellipse: its plunge rings are the lagoon's to print. */
export function plungesIntoLagoon(a: WaterfallAnchorV3, lagoon: KoiLagoon | null | undefined): boolean {
  if (!lagoon) return false;
  return Math.hypot((a.bottom[0] - lagoon.x) / lagoon.rx, (a.bottom[2] - lagoon.z) / lagoon.rz) < 1;
}

/** A fall's own seed in [0, 97): its strand count, warp and scroll pace (FNV-1a of its id; decorrelates the falls). */
export function waterfallSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 9700) / 100;
}

/** CPU twin of the falls' print value: night dims by mix(1, WATERFALL_NIGHT_VALUE, night), the storm on top. */
export function waterfallValue(night: number, storm = 0): number {
  const n = Math.min(1, Math.max(0, night)), s = Math.min(1, Math.max(0, storm));
  return (1 + (WATERFALL_NIGHT_VALUE - 1) * n) * (1 + (WATERFALL_STORM_VALUE - 1) * s);
}

export interface WaterfallFrame {
  /** horizontal fall direction (unit, xz) */
  fall: THREE.Vector3;
  /** across the sheet (unit, horizontal, perpendicular to fall) */
  across: THREE.Vector3;
  /** horizontal and vertical drop vectors from top to bottom */
  run: THREE.Vector3;
  drop: number;
}

/** The sheet's frame: falls from the lip toward the pool; across is horizontal, perpendicular to the fall. */
export function waterfallFrame(a: WaterfallAnchorV3): WaterfallFrame {
  const run = new THREE.Vector3(a.bottom[0] - a.top[0], 0, a.bottom[2] - a.top[2]);
  const fall = run.clone();
  if (fall.lengthSq() < 1e-6) fall.set(a.mistOrigin[0] - a.bottom[0], 0, a.mistOrigin[2] - a.bottom[2]);
  if (fall.lengthSq() < 1e-6) fall.set(0, 0, 1);
  fall.normalize();
  const across = new THREE.Vector3(-fall.z, 0, fall.x);
  return { fall, across, run, drop: a.top[1] - a.bottom[1] };
}

/** Centre-line point at t (0 lip .. 1 pool): constant horizontal speed, quadratic vertical fall (a projectile). */
export function waterfallPoint(a: WaterfallAnchorV3, t: number, out = new THREE.Vector3()): THREE.Vector3 {
  const f = waterfallFrame(a);
  return out.set(a.top[0], a.top[1], a.top[2]).addScaledVector(f.run, t).setY(a.top[1] - f.drop * t * t);
}

/**
 * The ribbon: (segments + 1) rows of 2 vertices; uv.x across 0..1, uv.y along 0 (lip) .. 1 (pool).
 * The lip row sits exactly at `top`, the last row's centre exactly at `bottom`.
 */
export function waterfallRibbonGeometry(a: WaterfallAnchorV3, segments = WATERFALL_SEGMENTS): THREE.BufferGeometry {
  const n = Math.max(1, Math.floor(segments));
  const f = waterfallFrame(a);
  const pos = new Float32Array((n + 1) * 2 * 3), uv = new Float32Array((n + 1) * 2 * 2);
  const idx: number[] = [];
  const c = new THREE.Vector3();
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    waterfallPoint(a, t, c);
    const half = 0.5 * a.widthM * (1 + WATERFALL_SPREAD * t);
    for (let s = 0; s < 2; s++) {
      const k = (i * 2 + s), side = s === 0 ? -1 : 1;
      pos[k * 3] = c.x + f.across.x * half * side;
      pos[k * 3 + 1] = c.y;
      pos[k * 3 + 2] = c.z + f.across.z * half * side;
      uv[k * 2] = s;
      uv[k * 2 + 1] = t;
    }
    if (i < n) { const b = i * 2; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

const RIBBON_VERT = /* glsl */ `
out vec2 vUv;
out vec3 vViewN;
void main() {
  vUv = uv;
  vViewN = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** The falling sheet's vertex program (exported for the compile checks). */
export const WATERFALL_RIBBON_VERT = RIBBON_VERT;

/** The falling sheet's fragment (exported for its uniform-control-flow and compile checks). */
export const WATERFALL_RIBBON_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
#ifndef HB_LITE
layout(location = 1) out vec4 gInk;
#endif
in vec2 vUv;
in vec3 vViewN;
uniform float uTime, uSeed, uWbExposure, uNight, uStorm, uWbLadderRef;
uniform float uFlow;          // seasonal volume: 1 wet … ${WATERFALL_DRY_FLOW.toFixed(2)} at the height of the dry season
uniform float uPlungeRings;   // 1 the sheet prints its plunge rings, 0 the Koi Lagoon prints them (never both)
uniform vec2 uSize;   // the sheet's lip width and fall length (m)
uniform vec3 uWater, uStreak, uShade, uSlate, uMoon;
${WB_INK_GLSL}
${WB_TONE_GLSL}
float h11(float x) { return fract(sin(x * 127.1 + uSeed * 31.7) * 43758.5453); }
void main() {
  // ragged cut edge: the sheet frays a little toward the pool
  float lane = vUv.x * 14.0;
  float fray = 0.04 + 0.1 * vUv.y * h11(floor(lane) + floor(vUv.y * 9.0) * 3.1);
  bool frayed = vUv.x < fray * h11(floor(vUv.y * 23.0)) || vUv.x > 1.0 - fray * h11(floor(vUv.y * 23.0) + 7.0);
  // multi-stream taki: three or four strands (this fall's seed), their centre lines warped like a brush and swinging
  // a little as the water falls; the strand coordinate is continuous, so the gaps stay crisp under the warp
  float nS = 3.0 + step(0.5, h11(5.0));
  float warp = 0.16 * sin(vUv.y * (2.2 + h11(9.0)) + h11(13.0) * 6.2832) * (0.35 + vUv.y);
  float sx = vUv.x * nS + warp;
  float strand = floor(sx), fx = fract(sx);
  // carved striations: four gouge lines per strand, each scrolling at its own pace; the dashes lengthen and quicken
  // downward (v grows as the root of the drop, like free fall), so the cascade accelerates as it falls
  float line = floor(fx * 4.0) + strand * 4.0;
  float pace = (0.85 + 0.3 * h11(1.0)) * (0.55 + 0.45 * h11(line));
  float v = 6.0 * sqrt(vUv.y + 0.02) * (0.8 + 0.4 * h11(line + 3.0)) - uTime * pace * 1.1;
  float dash = fract(v + h11(line + 11.0));
  float aa = fwidth(v) + 1e-4;
  float aaS = fwidth(sx) + 1e-4;
  float aaY = fwidth(vUv.y) + 1e-4;
  // the plunge: metric distance on the sheet from the foot's centre (the rings' own derivative, taken here)
  vec2 foot = vec2((vUv.x - 0.5) * uSize.x * (1.0 + ${WATERFALL_SPREAD.toFixed(2)} * vUv.y), (1.0 - vUv.y) * uSize.y * 1.6);
  float pd = length(foot);
  float aaR = fwidth(pd) + 1e-4;
  // the fray's cut runs after the last derivative (uniform control flow: fwidth stays defined across every 2×2 quad)
  if (frayed) discard;
  float streak = smoothstep(0.62 - aa, 0.62 + aa, dash) * (1.0 - smoothstep(0.9 - aa, 0.9 + aa, dash));
  float laneCentre = 1.0 - smoothstep(0.18, 0.32, abs(fract(fx * 4.0) - 0.5));
  vec3 col = mix(uWater, uStreak, streak * laneCentre * (1.0 - 0.4 * uNight));
  // the narrow dark wet-rock gaps between strands (closing toward the plunge, where the spray joins them)
  // the dry season thins the strands: the wet rock between them widens as the volume falls
  float gapW = ${WATERFALL_GAP.toFixed(2)} * (1.0 - 0.6 * vUv.y) * mix(3.0, 1.0, (uFlow - ${WATERFALL_DRY_FLOW.toFixed(2)}) / ${(1 - WATERFALL_DRY_FLOW).toFixed(2)});
  float gap = 1.0 - smoothstep(gapW - aaS, gapW + aaS, min(fx, 1.0 - fx));
  col = mix(col, uShade * 0.42, 0.85 * gap);
  // shaded flank of the sheet
  col = mix(col, uShade, 0.28 * smoothstep(0.55, 1.0, abs(vUv.x - 0.5) * 2.0));
  // one ink-cut highlight line at the lip, then aeration whitening toward the plunge (not the lip)
  float lip = 1.0 - smoothstep(0.012, 0.012 + aaY, abs(vUv.y - 0.035));
  col = mix(col, uStreak, 0.8 * lip);
  col = mix(col, uStreak, 0.5 * smoothstep(0.72, 1.0, vUv.y) * (0.6 + 0.4 * h11(line + 17.0)) * mix(0.6, 1.0, uFlow));
  // crisp concentric plunge-pool foam rings at the foot, born <= ${WATERFALL_PLUNGE_RATE.toFixed(1)} / s, spreading and fading
  float reach = ${WATERFALL_PLUNGE_REACH.toFixed(2)} * uSize.x;
  float f0 = fract(uTime * ${WATERFALL_PLUNGE_RATE.toFixed(2)} + h11(23.0));
  float foam = 0.0;
  for (int k = 0; k < 2; k++) {
    float u = (f0 + float(k)) * 0.5, w = 1.0 - u;
    float r = reach * (0.15 + 0.85 * (1.0 - w * w * w));
    foam = max(foam, w * (1.0 - smoothstep(0.05, 0.05 + 1.5 * aaR, abs(pd - r))));
  }
  foam *= uPlungeRings;
  float churn = 1.0 - smoothstep(0.1 * reach, 0.24 * reach, pd);
  col = mix(col, uStreak, max(0.75 * foam, 0.65 * churn) * (1.0 - 0.4 * uNight) * uFlow);
  // Law 4 night: the jade-and-ivory sheet settles into moonlit silver at its own value, dimmed ${WATERFALL_NIGHT_VALUE.toFixed(2)}x
  col = mix(col, uMoon * (wbLuma(col) / wbLuma(uMoon)), 0.55 * uNight);
  col *= mix(1.0, ${WATERFALL_NIGHT_VALUE.toFixed(2)}, uNight);
  // storm: the falls contract into moody aizuri-e mist-slate and dim with the deck
  col = mix(col, wbAizuri(uSlate * (wbLuma(col) / wbLuma(uSlate)), 0.45), 0.7 * uStorm);
  col *= mix(1.0, ${WATERFALL_STORM_VALUE.toFixed(2)}, uStorm);
  // DEWS aizuri-e: the sheet drains toward Prussian indigo with the band
  col = wbAizuri(col, uAizuriSat);
  // calibrated night: never above ${WATERFALL_NIGHT_RUNG} B at full night (ratio × uWbLadderRef): never a glowing white ribbon
  float capY = ${WATERFALL_NIGHT_RUNG.toFixed(2)} * uWbLadderRef / max(uNight * uNight, 1e-3);
  col *= min(1.0, capY / max(wbLuma(col), 1e-4));
  gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);
#ifndef HB_LITE
  gInk = wbInkTexel(normalize(vViewN) * (gl_FrontFacing ? 1.0 : -1.0), ${WOODBLOCK_OBJECT_IDS.waterfall.toFixed(1)}, 0.55, 1.0, 0.0, 0.0);
#endif
}
`;

function lite(material: THREE.ShaderMaterial, on: boolean): void {
  const has = "HB_LITE" in (material.defines ?? {});
  if (has === on) return;
  const d = { ...material.defines };
  if (on) d.HB_LITE = ""; else delete d.HB_LITE;
  material.defines = d;
  material.needsUpdate = true;
}

/**
 * The archipelago's falls: one ribbon per anchor, in one group (no mist card: P3-01's kigo drift owns the foot mist).
 * Every ribbon has its own material (its own uSeed and size) over ONE shared program: same source, same defines, same
 * cache key.
 */
export class Waterfalls implements TierPreparationScope {
  readonly group = new THREE.Group();
  private readonly ribbons: THREE.ShaderMaterial[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private liveLite = false;
  private preparationLite: boolean | null = null;
  private readonly time = { value: 0 };
  private readonly night = { value: 0 };
  private readonly storm = { value: 0 };

  /** Ribbons whose plunge rings the Koi Lagoon prints instead (Full / Medium); Low gives them back to the sheet. */
  private readonly lagoonRings: THREE.IUniform<number>[] = [];

  /** @param opts.lagoon the Koi Lagoon footprint: a fall plunging inside it yields its sheet's rings to the lagoon's */
  constructor(anchors: readonly WaterfallAnchorV3[], opts: { lagoon?: KoiLagoon | null } = {}) {
    this.group.name = "archipelago-waterfalls";
    const common = { uTime: this.time, uWbExposure: woodblockGlobals.uWbExposure, uNight: this.night, uStorm: this.storm };
    const slate = { value: new THREE.Color(WATERFALL_STORM_SLATE) };
    const pigments = {
      uWater: { value: new THREE.Color(WOODBLOCK_TOKENS.seaJadeDay) },
      uStreak: { value: new THREE.Color(WOODBLOCK_TOKENS.shoalsReefIvory) },
      uShade: { value: new THREE.Color(WOODBLOCK_TOKENS.seaDeepDay) },
      uSlate: slate, uMoon: { value: new THREE.Color(WATERFALL_MOON_SILVER) },
    };
    for (const a of anchors) {
      const g = waterfallRibbonGeometry(a);
      this.geometries.push(g);
      const f = waterfallFrame(a);
      const rings = { value: 1 };
      if (plungesIntoLagoon(a, opts.lagoon)) { rings.value = 0; this.lagoonRings.push(rings); }
      const ribbon = new THREE.ShaderMaterial({
        name: "hb_wb_waterfall", glslVersion: THREE.GLSL3, vertexShader: RIBBON_VERT, fragmentShader: WATERFALL_RIBBON_FRAG,
        uniforms: {
          ...common, ...pigments, uAizuriSat: woodblockGlobals.uAizuriSat, uWbLadderRef: woodblockGlobals.uWbLadderRef,
          // this fall's own seed (strands, warp, pace): never in lockstep with another fall
          uSeed: { value: waterfallSeed(a.id) },
          uSize: { value: new THREE.Vector2(a.widthM, Math.hypot(f.run.length(), f.drop)) },
          uPlungeRings: rings,
          uFlow: hydrologyUniforms.uFlow,
        },
        side: THREE.DoubleSide, fog: false, toneMapped: false,
      });
      ribbon.userData.wbMrt = true;
      ribbon.customProgramCacheKey = () => `hb_wb_waterfall_${this.targetLite() ? 1 : 0}`;
      this.ribbons.push(ribbon);
      const sheet = new THREE.Mesh(g, ribbon);
      sheet.name = `waterfall-${a.id}`;
      sheet.castShadow = false;
      sheet.receiveShadow = false;
      this.group.add(sheet);
    }
    for (const material of this.materials) {
      (material as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES] = () => this.variantDefines(material);
    }
  }

  get materials(): readonly THREE.ShaderMaterial[] { return this.ribbons; }

  private targetLite(): boolean { return this.preparationLite ?? this.liveLite; }

  private variantDefines(material: THREE.ShaderMaterial): Record<string, string> {
    const defines = { ...(material.defines as Record<string, string>) };
    if (this.targetLite()) defines.HB_LITE = ""; else delete defines.HB_LITE;
    return defines;
  }

  setLite(on: boolean): void {
    this.liveLite = on;
    // the lagoon's Low program prints no rings: the sheet keeps its own there, and yields them on Full / Medium
    for (const r of this.lagoonRings) r.value = on ? 1 : 0;
    for (const m of this.materials) lite(m, on);
  }

  /** Synchronously select a target tier variant for preparation; live defines stay untouched. */
  preparationScope(lite: boolean): () => void {
    const previous = this.preparationLite;
    this.preparationLite = lite;
    return () => { this.preparationLite = previous; };
  }

  /** Per frame: the scroll clock, the night share and the storm grade (0..1, the deck's DEWS cover eased). */
  update(time: number, night: number, storm = 0): void {
    this.time.value = time;
    this.night.value = Math.min(1, Math.max(0, night));
    this.storm.value = Math.min(1, Math.max(0, storm));
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.ribbons.length = 0;
  }
}
