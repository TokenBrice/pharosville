/**
 * Native Woodblock Renderer v1 — the press (v3 archipelago only; PostChain.enableWoodblock installs it).
 *
 *   WoodblockMRTPass        replaces the RenderPass: the world into ONE 2-attachment target
 *                           (RT0 RGBA16F scene-linear colour, RT1 RGBA8 ink: octahedral view normal, object id, packed
 *                           ink weight / thin / gold-rim / valid, shared FloatType DepthTexture), then blits colour and
 *                           depth into the composer's input buffer so beam shafts and other scene-linear passes keep
 *                           working unchanged. Low tier (lite) allocates RT0 + depth only.
 *                           Right after that blit (exact opaque depth bound, before Pass B transparents) the optional
 *                           HiddenKeylinePass prints dashed ink / gold silhouettes of tracked targets hidden by crags.
 *   WoodblockCompositePass  after the scene-linear passes, with the NaN scrub folded into its scene fetch (P0-03:
 *                           no scrub pass of its own in woodblock mode): Prussian-ink keylines from an
 *                           asymmetric 1- and 2-px depth silhouette ring, pressure-modulated to a 0.6-2.2 px calligraphic
 *                           keyblock (shadow undersides swell, sunlit crests thin or break into gilded rim) + RT1 normal
 *                           creases + object-id edges (thin/foliage pixels never box or swell), a 1-px sun-facing
 *                           antique-gold rim inside gold-rim (RT1 b6) edges facing the sun, a deeper keyline where
 *                           the pixel sits in the cast key shadow (b4), and the stale-data sumi fog stratified by
 *                           height into bokashi planes (Pharos and the PSI beam stay clear) with the keyblock printed
 *                           one integer pixel out of register (kentō slip; not on Low).
 *                           Low (HB_LITE, no RT1): depth-curvature interior creases from the same five depth taps, and
 *                           no silhouette ink at the painted horizon (uHorizonDist).
 *   WoodblockFinishEffect   in the merged bloom pass: the hue-preserving woodblock softclip on scene-LINEAR light
 *                           (P0-05: exactly 1:1 on [0, 0.85] linear, smooth HDR shoulder above, replacing AgX + the 3D
 *                           LUT), then the display encode by hand and, display-referred after it, the static crisp
 *                           cut-washi suyari-gasumi at Atlas pitch (fingered lobes, gold-leaf lips, an open sky notch over
 *                           the sun, an indigo night palette), parting as the camera descends.
 *   WoodblockPaperEffect    P1-03, in the FXAA pass AFTER the anti-aliasing: the screen-locked kōzo washi (512² RG8, CSS
 *                           pixels, ~2 % RMS on High) and the ±1/255 dither on display values. Under FSR it passes
 *                           through and the RCAS pass prints the same washi at display resolution instead (uPaperOn).
 *
 * GTAO, god rays and tilt-shift live in the legacy main EffectPass, which is disabled in woodblock mode.
 */
import * as THREE from "three";
import { BlendFunction, Effect, Pass } from "postprocessing";
import {
  hexToOklab, oklabToLinear, WB_BEACON_CORE, WB_KEYLINE_MOOD_INK, WOODBLOCK_TOKENS,
} from "../world/woodblock-palette";
import {
  beroAi, OBJECT_ID_FIRST, OBJECT_ID_LAST, scarletGuard, WB_SCARLET_GUARD, WOODBLOCK_KIND_FLAGS, WOODBLOCK_OBJECT_IDS, woodblockGlobals,
  woodblockMood, WB_INK_DECODE_GLSL, WB_INK_GLSL, type WoodblockMoodKey,
} from "../world/shaders/woodblock";
import { WASHI_GLSL } from "./shaders/washi";
import { PREPARATION_DEFINES, type TierPreparationScope } from "./types";
import type { HiddenKeylinePass } from "./hidden-keyline";
export { HiddenKeylinePass, KeylineSignals } from "./hidden-keyline";

// ------------------------------------------------------------------------------------------------ softclip

/** Knee of the woodblock softclip: values at or below pass through exactly. */
export const SOFTCLIP_KNEE = 0.85;

/**
 * D1=B beacon-only HDR rolloff (P1-12): above an exposed linear max channel of `from` (1.2) the softclip first mixes the
 * colour toward its own max channel (white at the same max) by up to `k` (45 %, reached at `full` = 3.0), so the
 * Pharos's warm-gold HDR core lifts into B ≈ 0.85 instead of sitting at its hue's chroma-capped ceiling. Only the beacon
 * core (and the sun disc / lightning) carries m > 1.2: every night rung sits far below the 0.85 knee, so on [0, 1.2]
 * the softclip stays strictly hue-preserving, monotone and < 1.0. The max channel itself is untouched by the mix, so
 * the output max stays < 1.0 everywhere.
 */
export const WB_BEACON_ROLLOFF = { from: 1.2, full: 3.0, k: 0.45 } as const;

/** Scalar shoulder: identity on [0, knee], C¹ at the knee, asymptotic to 1. */
export function woodblockSoftclip(x: number, knee = SOFTCLIP_KNEE): number {
  if (x <= knee) return x;
  const r = 1 - knee, y = x - knee;
  return knee + r * (y / (y + r));
}

const smooth01 = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Hue-preserving below the D1=B rolloff: the max channel goes through the shoulder, the other channels keep their ratios
 * to it; past m = 1.2 (beacon-only HDR) they first ease toward the max channel (WB_BEACON_ROLLOFF). CPU twin of
 * wbSoftclip3.
 */
export function woodblockSoftclipRgb(c: readonly [number, number, number], knee = SOFTCLIP_KNEE): [number, number, number] {
  const m = Math.max(c[0], c[1], c[2]);
  if (m <= knee) return [c[0], c[1], c[2]];
  const t = smooth01(WB_BEACON_ROLLOFF.from, WB_BEACON_ROLLOFF.full, m) * WB_BEACON_ROLLOFF.k;
  const k = woodblockSoftclip(m, knee) / m;
  return [(c[0] + (m - c[0]) * t) * k, (c[1] + (m - c[1]) * t) * k, (c[2] + (m - c[2]) * t) * k];
}

/**
 * P1-12 analytical beacon model behind WB_FINISHED_BEACON: the PSI lens core `#FFE0A8` (LENS_STEADY) at an exposed
 * linear max channel of `m`, through wbSoftclip3. The Pharos glass prints that core after its 0.60 B housing clamp at
 * exactly `m` (lighthouse-system PHAROS_CORE: it writes col ÷ uWbExposure and the composite multiplies it back); the ADD
 * bloom only lifts it, and the D1=B rolloff holds the finished Y in [0.853, 0.876] for every m >= 2.6.
 */
export { WB_BEACON_CORE };

/** Finished linear Y of the beacon core `hex` at exposed linear max `m` (woodblockSoftclipRgb, Rec. 709 luma). */
export function woodblockFinishedBeaconY(m: number = WB_BEACON_CORE.m, hex: string = WB_BEACON_CORE.hex): number {
  const c = new THREE.Color(hex);   // sRGB hex → linear working space
  const max = Math.max(c.r, c.g, c.b);
  const f = woodblockSoftclipRgb([c.r / max * m, c.g / max * m, c.b / max * m]);
  return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
}

export const WB_SOFTCLIP_GLSL = /* glsl */ `
float wbSoftclip(float x) {
  const float k = ${SOFTCLIP_KNEE.toFixed(2)};
  if (x <= k) return x;
  float r = 1.0 - k, y = x - k;
  return k + r * (y / (y + r));
}
vec3 wbSoftclip3(vec3 c) {
  c = max(c, vec3(0.0));
  float m = max(max(c.r, c.g), c.b);
  if (m <= ${SOFTCLIP_KNEE.toFixed(2)}) return c;
  // D1=B beacon-only HDR rolloff: past m ${WB_BEACON_ROLLOFF.from.toFixed(1)} the core eases toward white at its own max (the max channel is kept)
  c = mix(c, vec3(m), smoothstep(${WB_BEACON_ROLLOFF.from.toFixed(1)}, ${WB_BEACON_ROLLOFF.full.toFixed(1)}, m) * ${WB_BEACON_ROLLOFF.k.toFixed(2)});
  return c * (wbSoftclip(m) / m);
}
`;

// ------------------------------------------------------------------------------------------------ washi paper

export const WASHI_SIZE = 512;

/**
 * Tileable 512² RG8 washi: R = cellulose fibre tooth (fine kōzo harmonics + long fibres), G = the keyblock's mokume
 * (P1-A: warped cherry-wood grain and baren pressure arcs, WASHI_GRAIN). Deterministic and seamless across every edge so
 * it can be sampled screen-locked with REPEAT wrapping. No coarse macro octave (a 32 px blotch read as camouflage in the
 * cerulean sky): the tooth is WASHI_OCTAVES of 16, 4 and 2 px cells; both channels are recentred to a mean of exactly
 * 0.5 so the paper's (paper - 0.5) modulation carries no net darkening. G replaced the old periodic laid / chain lines
 * (which never printed): it has no fixed period anywhere in the tile, prints at WASHI_GRAIN_RMS from the washi's one
 * broad fetch (shaders/washi.ts), and costs no texel or fetch the paper did not already pay for.
 */
export const WASHI_OCTAVES: readonly (readonly [cells: number, weight: number])[] = [[32, 0.12], [128, 0.38], [256, 0.5]];
/**
 * P1-A the G channel. Mokume: `rings` growth rings across the tile on a `slope`-cycle lean, their phase warped by two
 * octaves of the tileable value noise (`warp`: [cells, cycles]) and pulled around `knots` knots (radius `knotR` of the
 * tile, `knotPull` cycles), each ring's latewood a narrow band (cos^`late`). Baren: `arcs` circular pressure arcs
 * (radius `arcR` of the tile, `arcW` texels soft, `arcSpan` rad long, ± `arcAmp`). `mix` is the grain's share, `amp` the
 * channel's swing (kept well inside the 8-bit range: the print gain, not the bake, sets WASHI_GRAIN_RMS).
 */
export const WASHI_GRAIN = {
  rings: 19, slope: 2, warp: [[3, 2.4], [11, 0.55]] as const, late: 3, knots: 4, knotR: 0.06, knotPull: 1.4,
  arcs: 26, arcR: [0.1, 0.24] as const, arcW: 5, arcSpan: [0.7, 1.7] as const, arcAmp: 0.55, mix: 0.7,
  amp: 0.5,
} as const;

export function bakeWashiPaper(size = WASHI_SIZE, seed = 1847): Uint8Array {
  const out = new Uint8Array(size * size * 2);
  const hash = (x: number, y: number, s: number) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s + seed, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const periodic = (x: number, y: number, cells: number, s: number) => {
    const fx = (x / size) * cells, fy = (y / size) * cells;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const w = (a: number) => ((a % cells) + cells) % cells;
    const a = hash(w(x0), w(y0), s), b = hash(w(x0 + 1), w(y0), s), c = hash(w(x0), w(y0 + 1), s), d = hash(w(x0 + 1), w(y0 + 1), s);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  // long fibres: a few hundred short periodic strokes accumulated in a float field
  const fibre = new Float32Array(size * size);
  for (let i = 0; i < 420; i++) {
    const x0 = hash(i, 1, 7) * size, y0 = hash(i, 2, 7) * size, ang = hash(i, 3, 7) * Math.PI, len = 10 + hash(i, 4, 7) * 46;
    const dx = Math.cos(ang), dy = Math.sin(ang), amp = 0.25 + 0.75 * hash(i, 5, 7);
    for (let t = 0; t < len; t += 0.5) {
      const px = Math.floor(x0 + dx * t), py = Math.floor(y0 + dy * t);
      const k = (((py % size) + size) % size) * size + (((px % size) + size) % size);
      fibre[k] = Math.min(1, fibre[k] + amp * (1 - Math.abs(t / len - 0.5) * 1.6) * 0.5);
    }
  }
  // P1-A mokume knots and baren arcs, stamped locally (toroidal) so the bake stays one cheap pass over the tile; the
  // grain's low-frequency warps read a pre-hashed lattice (the same value noise as periodic(), without its per-texel hashes)
  const G = WASHI_GRAIN, knot = new Float32Array(size * size), baren = new Float32Array(size * size);
  const lattice = (cells: number, s: number) => {
    const t = new Float32Array((cells + 1) * (cells + 1));
    for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) t[j * (cells + 1) + i] = hash(i % cells, j % cells, s);
    return (x: number, y: number) => {
      const fx = (x / size) * cells, fy = (y / size) * cells, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty), o = y0 * (cells + 1) + x0;
      const a = t[o]!, b = t[o + 1]!, c = t[o + cells + 1]!, d = t[o + cells + 2]!;
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
  };
  const warpA = lattice(G.warp[0][0], 11), warpB = lattice(G.warp[1][0], 12);
  const wrap = (v: number) => ((v % size) + size) % size;
  for (let i = 0; i < G.knots; i++) {
    const kx = hash(i, 1, 23) * size, ky = hash(i, 2, 23) * size, kr = G.knotR * size * (0.7 + 0.6 * hash(i, 3, 23));
    const reach = Math.ceil(kr * 3);
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const d2 = (dx * dx + dy * dy) / (kr * kr);
      knot[wrap(Math.floor(ky) + dy) * size + wrap(Math.floor(kx) + dx)] += G.knotPull * Math.exp(-d2);
    }
  }
  for (let i = 0; i < G.arcs; i++) {
    const ax = hash(i, 1, 31) * size, ay = hash(i, 2, 31) * size;
    const ar = size * (G.arcR[0] + (G.arcR[1] - G.arcR[0]) * hash(i, 3, 31));
    const a0 = hash(i, 4, 31) * Math.PI * 2, span = G.arcSpan[0] + (G.arcSpan[1] - G.arcSpan[0]) * hash(i, 5, 31);
    const amp = (hash(i, 6, 31) < 0.5 ? -1 : 1) * (0.5 + 0.5 * hash(i, 7, 31));
    const reach = Math.ceil(ar + G.arcW * 3), lo2 = Math.max(0, ar - G.arcW * 3) ** 2, hi2 = (ar + G.arcW * 3) ** 2;
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const r2 = dx * dx + dy * dy;
      if (r2 < lo2 || r2 > hi2) continue;
      const off = (Math.sqrt(r2) - ar) / G.arcW;
      // the baren's stroke: full mid-arc, easing to nothing at both ends
      const t = (((Math.atan2(dy, dx) - a0) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / span;
      if (t >= 1) continue;
      baren[wrap(Math.floor(ay) + dy) * size + wrap(Math.floor(ax) + dx)] += amp * Math.sin(Math.PI * t) * Math.exp(-off * off);
    }
  }
  const R = new Float32Array(size * size), Gc = new Float32Array(size * size);
  let sumR = 0, sumG = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let tooth = 0;
    for (let o = 0; o < WASHI_OCTAVES.length; o++) tooth += WASHI_OCTAVES[o][1] * periodic(x, y, WASHI_OCTAVES[o][0], o + 1);
    const r = tooth * 0.8 + fibre[y * size + x] * 0.35;
    // whole cycles across the tile (rings, slope) and tileable warps: seamless, yet no two rings run the same spacing
    const phase = (G.rings * y + G.slope * x) / size + G.warp[0][1] * (warpA(x, y) - 0.5) + G.warp[1][1] * (warpB(x, y) - 0.5)
      + knot[y * size + x]!;
    const late = (0.5 + 0.5 * Math.cos(phase * Math.PI * 2)) ** G.late;
    const g = G.amp * (G.mix * late + (1 - G.mix) * G.arcAmp * baren[y * size + x]!);
    R[y * size + x] = r; Gc[y * size + x] = g;
    sumR += r; sumG += g;
  }
  // recentre both channels on exactly 0.5 (the finish reads paper - 0.5): zero net bias, then quantise
  const n = size * size, offR = 0.5 - sumR / n, offG = 0.5 - sumG / n;
  for (let i = 0; i < n; i++) {
    out[i * 2] = Math.round(Math.min(1, Math.max(0, R[i] + offR)) * 255);
    out[i * 2 + 1] = Math.round(Math.min(1, Math.max(0, Gc[i] + offG)) * 255);
  }
  return out;
}

export function createWashiPaperTexture(size = WASHI_SIZE): THREE.DataTexture {
  const tex = new THREE.DataTexture(bakeWashiPaper(size), size, size, THREE.RGFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.name = "WoodblockWashi";
  tex.needsUpdate = true;
  return tex;
}

// ------------------------------------------------------------------------------------------------ MRT pass

const FULLSCREEN_VERT = /* glsl */ `
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }
`;

const BLIT_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
in vec2 vUv;
uniform sampler2D uColor;
uniform highp sampler2D uDepth;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  gColor = texelFetch(uColor, p, 0);
  gl_FragDepth = texelFetch(uDepth, p, 0).r;
}
`;

/** Attachment layout of the woodblock press for a tier (the test contract). */
export function woodblockTargetSpec(lite: boolean): { count: number; types: THREE.TextureDataType[]; depthType: THREE.TextureDataType } {
  return lite
    ? { count: 1, types: [THREE.HalfFloatType], depthType: THREE.FloatType }
    : { count: 2, types: [THREE.HalfFloatType, THREE.UnsignedByteType], depthType: THREE.FloatType };
}

export function createWoodblockTarget(width: number, height: number, lite: boolean): THREE.WebGLRenderTarget {
  const spec = woodblockTargetSpec(lite);
  const depth = new THREE.DepthTexture(Math.max(1, width), Math.max(1, height), spec.depthType);
  depth.minFilter = depth.magFilter = THREE.NearestFilter;
  depth.name = "WoodblockDepth";
  const rt = new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
    count: spec.count, type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: true, stencilBuffer: false,
    depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
  });
  rt.textures[0].name = "WoodblockRT0";
  if (spec.count > 1) {
    const ink = rt.textures[1];
    ink.type = THREE.UnsignedByteType;
    ink.format = THREE.RGBAFormat;
    ink.colorSpace = THREE.NoColorSpace;
    ink.name = "WoodblockRT1Ink";
  }
  return rt;
}

/** Every material of the object writes the press's two attachments (Pass A); anything else waits for the overlay pass. */
function isPressWriter(material: THREE.Material | THREE.Material[]): boolean {
  if (!Array.isArray(material)) return material.userData?.wbMrt === true;
  for (let i = 0; i < material.length; i++) if (material[i]?.userData?.wbMrt !== true) return false;
  return true;
}

function isRenderableObject(o: THREE.Object3D): boolean {
  return !!((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite);
}

export class WoodblockMRTPass extends Pass {
  private targetRT: THREE.WebGLRenderTarget;
  private liteMode = false;
  private readonly blit: THREE.ShaderMaterial;
  private readonly clearTmp = new THREE.Color();
  private readonly mrtObjs: THREE.Object3D[] = [];
  private readonly overlayObjs: THREE.Object3D[] = [];
  private worldScene: THREE.Scene;
  private worldCamera: THREE.Camera;
  /** Cached scene partition structure; rebuilt only when nodes are added/removed/reparented. */
  private cacheScene: THREE.Scene | null = null;
  private readonly cachedNodes: THREE.Object3D[] = [];
  private readonly cachedParents: Array<THREE.Object3D | null> = [];
  private cachedChildCounts = new Uint32Array(0);
  private readonly renderables: THREE.Object3D[] = [];
  private readonly walkStack: THREE.Object3D[] = [];
  private savedBeforeRender: THREE.Object3D["onBeforeRender"] | null = null;
  /** Test/diagnostic count of structure cache rebuilds. */
  private structureRebuilds = 0;
  private partitionWarned = false;
  private readonly beforeRenderHandler = (...args: Parameters<THREE.Object3D["onBeforeRender"]>): void => {
    const overlays = this.overlayObjs;
    for (let i = 0; i < overlays.length; i++) overlays[i]!.visible = true;
    const before = this.savedBeforeRender;
    if (before) before.apply(this.worldScene, args);
    this.partition();
  };
  /** Dashed hidden-line keylines, drawn against the blitted opaque depth (PostChain.enableWoodblock installs it). */
  keyline: { pass: HiddenKeylinePass; signals: THREE.Scene } | null = null;

  constructor(scene: THREE.Scene, camera: THREE.Camera) {
    super("WoodblockMRTPass");
    this.worldScene = scene;
    this.worldCamera = camera;
    this.needsSwap = false;
    this.needsDepthBlit = true;
    this.targetRT = createWoodblockTarget(1, 1, false);
    this.blit = new THREE.ShaderMaterial({
      name: "hb_wb_blit", glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERT, fragmentShader: BLIT_FRAG,
      uniforms: { uColor: { value: this.targetRT.textures[0] }, uDepth: { value: this.targetRT.depthTexture } },
      depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, blending: THREE.NoBlending, toneMapped: false,
    });
    this.fullscreenMaterial = this.blit;
  }

  get target(): THREE.WebGLRenderTarget { return this.targetRT; }
  get lite(): boolean { return this.liteMode; }
  get colorTexture(): THREE.Texture { return this.targetRT.textures[0]; }
  get inkTexture(): THREE.Texture | null { return this.targetRT.textures.length > 1 ? this.targetRT.textures[1] : null; }
  get depthTexture(): THREE.DepthTexture { return this.targetRT.depthTexture!; }

  override set mainScene(scene: THREE.Scene) {
    this.worldScene = scene;
    this.clearStructure();
  }
  override set mainCamera(camera: THREE.Camera) { this.worldCamera = camera; }

  /** Low tier: RT0 + depth only (true when the attachment layout changed). */
  setLite(lite: boolean): boolean {
    if (this.liteMode === lite) return false;
    this.liteMode = lite;
    // Low never partitions the scene: a kept list would pin every node it once held
    if (lite) this.clearStructure();
    this.recreate(this.targetRT.width, this.targetRT.height);
    return true;
  }

  private recreate(width: number, height: number): void {
    this.targetRT.dispose();
    this.targetRT.depthTexture?.dispose();
    this.targetRT = createWoodblockTarget(width, height, this.liteMode);
    this.blit.uniforms.uColor.value = this.targetRT.textures[0];
    this.blit.uniforms.uDepth.value = this.targetRT.depthTexture;
  }

  /** After a lost/restored context every GPU object is gone: rebuild the attachments at the current size. */
  handleContextRestored(): void { this.recreate(this.targetRT.width, this.targetRT.height); }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width)), h = Math.max(1, Math.floor(height));
    if (this.targetRT.width !== w || this.targetRT.height !== h) this.targetRT.setSize(w, h);
  }

  private clearStructure(): void {
    this.cacheScene = null;
    this.cachedNodes.length = 0;
    this.cachedParents.length = 0;
    this.cachedChildCounts = new Uint32Array(0);
    this.renderables.length = 0;
  }

  private ensureStructure(): void {
    const nodes = this.cachedNodes, parents = this.cachedParents;
    if (this.cacheScene === this.worldScene && nodes.length > 0 && nodes[0] === this.worldScene) {
      const counts = this.cachedChildCounts;
      let valid = true;
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]!;
        if (node.parent !== parents[i] || node.children.length !== counts[i]) { valid = false; break; }
      }
      if (valid) return;
    }
    this.rebuildStructure();
  }

  private rebuildStructure(): void {
    this.structureRebuilds++;
    const nodes = this.cachedNodes, parents = this.cachedParents, renderables = this.renderables, stack = this.walkStack;
    nodes.length = 0; parents.length = 0; renderables.length = 0; stack.length = 0;
    stack.push(this.worldScene);
    while (stack.length > 0) {
      const o = stack.pop()!;
      nodes.push(o);
      parents.push(o.parent);
      const ch = o.children;
      for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]!);
      if (isRenderableObject(o)) renderables.push(o);
    }
    const counts = new Uint32Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) counts[i] = nodes[i]!.children.length;
    this.cachedChildCounts = counts;
    this.cacheScene = this.worldScene;
    if (import.meta.env?.DEV && !this.partitionWarned) this.warnPartition();
  }

  /** Dev only: Pass A hides overlays, so one that casts loses its shadow and one that parents a press writer hides it too. */
  private warnPartition(): void {
    const faults: string[] = [];
    for (const o of this.renderables) {
      const mesh = o as THREE.Mesh, name = o.name || o.type;
      if (!mesh.material) continue;
      if (!isPressWriter(mesh.material)) { if (o.castShadow && !("isSprite" in o)) faults.push(`${name} casts a shadow`); continue; }
      for (let p = o.parent; p; p = p.parent) {
        const m = (p as THREE.Mesh).material;
        if (m && !isPressWriter(m)) { faults.push(`${p.name || p.type} hides ${name}`); break; }
      }
    }
    if (!faults.length) return;
    this.partitionWarned = true;
    console.warn(`[harbour] non-woodblock meshes lose geometry in the MRT pass: ${faults.slice(0, 8).join("; ")}`);
  }

  private isVisibleInScene(o: THREE.Object3D): boolean {
    let node: THREE.Object3D | null = o;
    while (node) {
      if (!node.visible) return false;
      if (node === this.worldScene) return true;
      node = node.parent;
    }
    return false;
  }

  /** Filter the cached renderables into visible MRT / overlay lists, hiding overlays for Pass A. */
  private partition(): void {
    this.ensureStructure();
    const mrt = this.mrtObjs, overlays = this.overlayObjs;
    mrt.length = 0; overlays.length = 0;
    const renderables = this.renderables;
    for (let i = 0; i < renderables.length; i++) {
      const o = renderables[i]!;
      if (!this.isVisibleInScene(o)) continue;
      const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (!mat) continue;
      if (isPressWriter(mat)) mrt.push(o); else overlays.push(o);
    }
    for (let i = 0; i < overlays.length; i++) overlays[i]!.visible = false;
  }

  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget | null): void {
    if (inputBuffer && (inputBuffer.width !== this.targetRT.width || inputBuffer.height !== this.targetRT.height)) {
      this.setSize(inputBuffer.width, inputBuffer.height);
    }
    const target = this.targetRT;
    renderer.getClearColor(this.clearTmp);
    const clearAlpha = renderer.getClearAlpha(), autoClear = renderer.autoClear, shadows = renderer.shadowMap.enabled;
    const shadowAutoUpdate = renderer.shadowMap.autoUpdate;
    // RT1 clears to 0: "no ink, invalid" for any pixel no woodblock writer covers
    renderer.setClearColor(0x000000, 0);
    const mrt = this.mrtObjs, overlays = this.overlayObjs;
    mrt.length = 0; overlays.length = 0;
    const split = !this.liteMode;
    const origBeforeRender = this.worldScene.onBeforeRender;
    try {
      // Pass A: render woodblock MRT writers into RT0 + RT1 + depth (lite mode renders whole scene into RT0 + depth).
      // No legacy static depth prepass runs here: v3 has no hb_kit/terrain predepth contributors (the woodblock shader
      // uses viewMatrix * modelMatrix, unlike the legacy kitDepth modelViewMatrix proxy), so Low clears its own target.
      if (split) {
        this.partition();
        // SunRig.finalize() runs inside scene.onBeforeRender and may flip single-output overlays (e.g. ContactShadows)
        // visible right before Three.js builds render lists. Re-partition immediately after so they wait for Pass B.
        this.savedBeforeRender = origBeforeRender;
        this.worldScene.onBeforeRender = this.beforeRenderHandler;
      }
      renderer.setRenderTarget(target);
      renderer.clear(true, true, false);
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      renderer.render(this.worldScene, this.worldCamera);
      if (split) { this.worldScene.onBeforeRender = origBeforeRender; this.savedBeforeRender = null; }
      // Blit RT0 + exact scene depth into the single-attachment composer inputBuffer.
      renderer.setRenderTarget(this.renderToScreen ? null : inputBuffer);
      renderer.render(this.scene, this.camera);
      // Shadows stay enabled for Pass B so overlays draw the same shadow program variant they were prepared with;
      // Three skips the shadow-map re-render when autoUpdate is false and needsUpdate was cleared by Pass A.
      // Hidden-line keylines: the input buffer holds the exact opaque depth now, before any transparent overlay.
      this.keyline?.pass.render(renderer, this.worldCamera, this.keyline.signals);
      // Pass B: render single-output overlays / FX (fire, beam, lantern glows, wakes, contact shadows) against blitted depth.
      if (split && overlays.length > 0) {
        for (let i = 0; i < overlays.length; i++) overlays[i].visible = true;
        for (let i = 0; i < mrt.length; i++) mrt[i].visible = false;
        // Never let Pass B trigger a shadow-map re-render, even before SunRig has set autoUpdate = false.
        renderer.shadowMap.autoUpdate = false;
        renderer.setRenderTarget(this.renderToScreen ? null : inputBuffer);
        renderer.render(this.worldScene, this.worldCamera);
      }
    } finally {
      this.worldScene.onBeforeRender = origBeforeRender;
      this.savedBeforeRender = null;
      for (let i = 0; i < overlays.length; i++) overlays[i].visible = true;
      for (let i = 0; i < mrt.length; i++) mrt[i].visible = true;
      mrt.length = 0; overlays.length = 0;
      renderer.autoClear = autoClear;
      renderer.shadowMap.enabled = shadows;
      renderer.shadowMap.autoUpdate = shadowAutoUpdate;
      renderer.setClearColor(this.clearTmp, clearAlpha);
    }
  }

  override dispose(): void {
    this.clearStructure();
    this.targetRT.dispose();
    this.targetRT.depthTexture?.dispose();
    this.blit.dispose();
    super.dispose();
  }
}

// ------------------------------------------------------------------------------------------------ composite

/**
 * Pressure-modulated keyblock line width (CSS-independent device px): shadow undersides and near silhouettes swell
 * toward max, sunlit crests thin toward min (or break open into gilded paper rim), distance tapers back to 1 px.
 */
export const KEYLINE_PX = { min: 0.6, base: 1.3, max: 2.2 } as const;

/**
 * Normal-crease ink (1 − dot of neighbouring view normals): the stroke opens at `lo` and is full at `hi`. Wave 3B raised
 * it from 0.42 (~55°) to 0.62 (~68°), so the sumi line traces graceful island profiles, coping lips and stone courses
 * instead of the polygonal seams of smooth spline-sculpted terrain; silhouettes, `_objectid` edges and depth steps are
 * untouched. Terrain-weighted pixels (ink weight inside the `terrainInk` band) and thin pixels attenuate their remaining interior creases further.
 * Gate 3 narrowed the band to [0.68, 0.78): it brackets hb_wb_terrain's packed 0.72 and leaves the fleet sails (0.613) out.
 */
export const KEYLINE_CREASE = { lo: 0.62, hi: 0.86, terrainInk: [0.68, 0.78] as const, terrainK: 0.6 } as const;

/**
 * P0-10: Low (HB_LITE) has no RT1 normals, so its interior creases come from the depth taps the silhouette ring already
 * makes. Per screen axis, the second difference of INVERSE depth (|2·dc − dL − dR| taken on 1/d, which is exactly 0 on
 * any plane under perspective) gives the change of surface slope across the pixel; with the slopes it is turned into the
 * crease's turning angle (rad), inked from `angle[0]` to full at `angle[1]` (≈ 37°–69°, near High's normal-crease band:
 * smooth sculpted terrain and sea facets stay clean). Only where neither neighbour is a depth step (the silhouette band
 * `step`): the far side of an occluder is never inked, so nothing boxes. A faint relative luma step (`luma`, at most
 * `lumaK`) marks pigment cuts the depth cannot see. Both are land-masked: at least `landY` m above the sea (the Low sea's
 * waves never ink) and fading out over `landFar` m of view depth.
 */
export const LITE_CREASE = {
  angle: [0.65, 1.2] as const, step: [0.012, 0.05] as const, luma: [0.45, 0.9] as const, lumaK: 0.3,
  landY: [2.0, 4.5] as const, landFar: [480, 900] as const,
} as const;
/** P0-10 / W3-04 B2: HB_LITE silhouettes fade out over this share of uHorizonDist (camera.far is 12 × the rig distance). */
export const LITE_HORIZON_FADE = [0.85, 0.96] as const;
/** The composite's horizon distance (m) until the sky publishes one: the sky system's floor (sky-system.ts). */
export const DEFAULT_HORIZON_DIST = 3600;
/**
 * P1-02: the gold rim's antique gold leaf (sRGB hex; H ≈ 39°, so the One Scarlet rule holds: a warm decorative pigment
 * keeps H ≥ 36°). It prints at its own value (divided by the exposure the composite multiplies back), never a bloom-hot
 * highlight, and fades out with the night.
 */
export const WB_GOLD_RIM = "#e6c27e";
/** P1-02: the keyblock swells by this many px where RT1 b4 marks the pixel inside the cast key shadow. */
export const KEYLINE_SHADOW_PX = 0.35;
/**
 * P1-10 stale sumi fog, stratified by height above the sea (m): a sea bank under `bank`, a scalloped mid ribbon across
 * `ribbon` (its edges swing ±`scallop` m along the frame), and the far wash in five flat bokashi planes on log distance
 * (t = log2(d / logRef) / logSpan). Heights above `clear` stay clear up close (far peaks keep `clearFar` of the wash); the
 * sky takes a `sky` sumi desaturation (the sumi hue at the sky's own value). Pharos and the PSI beam stay legible.
 */
export const STALE_STRATA = {
  bank: [9, 14] as const, ribbon: [14, 38] as const, scallop: 3.5, clear: [50, 64] as const, clearFar: 0.35,
  logRef: 95, logSpan: 3.6, sky: 0.28,
} as const;
/**
 * P1-10 kentō slip: from `fog` stale fog on, the keyblock (every ink, depth and normal fetch of the keyline composite)
 * prints max(1, round(dpr)) whole device pixels out of register against the colour blocks, its keylines softened to
 * `keyline`. Low (HB_LITE) gets the fog only.
 */
export const KENTO = { fog: 0.5, keyline: 0.85 } as const;
export function kentoPx(stale: number, dpr: number, lite: boolean): number {
  if (lite || !(stale >= KENTO.fog)) return 0;
  return Math.max(1, Math.round(Number.isFinite(dpr) ? dpr : 1));
}

/**
 * P1-A enkin (distance-aware keylines): from dist[0] m to dist[1] m of view depth the keyblock's ink recedes toward the
 * horizon haze (uWbHorizonHaze) by up to `max` (so it keeps a contrast floor of 1 − max ≥ 0.40 against the haze, never
 * vanishing). The Pharos (id ${WOODBLOCK_OBJECT_IDS.pharos}) never recedes: the lighthouse is always printed in full ink.
 */
export const KEYLINE_RECESSION = { dist: [240, 1100] as const, max: 0.6 } as const;
/**
 * P1-A Atlas seams: at Atlas altitude (uAtlasMix) an interior _objectid edge between two ARCHITECTURAL cells
 * ([OBJECT_ID_FIRST, OBJECT_ID_LAST], neither thin) fades by up to `k` where both normals agree (dot from agree[0] to
 * agree[1]) and the depth barely steps (relative |Δd| from flat[0] to flat[1]): abutting walls of one block print as one
 * mass from altitude. Depth silhouettes, normal creases, the fleet (its own id range), the Pharos and thin pixels keep
 * every line; HiddenKeylinePass is untouched.
 */
export const ATLAS_SEAM = { k: 0.85, agree: [0.92, 0.985] as const, flat: [0.002, 0.008] as const } as const;
/**
 * P1-A zero-fetch signed curvature (view-normal divergence from the RT1 taps the crease already reads): concave hollows
 * (−curv from curv[0] to curv[1]) pool a damp `pool` of the keyline ink (fuchi-dori); sunlit convex ridges soften their
 * creases by `soften` and lift a restrained 1-px karazuri highlight of `rim` toward the paper rim colour (day only,
 * clamped out by night; never on Low, which has no normals).
 */
export const WB_FUCHI = { curv: [0.06, 0.3] as const, pool: 0.22, soften: 0.45, rim: 0.18 } as const;
/**
 * P1-A Pass-B glow guard: at night, warm emissives past `y` (lantern housings ~0.18, wicks ~0.24, inhabited windows
 * ~0.27, civic fires ~0.36 — all strictly above nightSnow 0.135) and any pixel past `highY` (the Pharos beacon ~0.85+)
 * are spared from keyblock slicing; by day only HDR emissives past `day` are spared so sunlit stone keeps its ink.
 */
export const KEYLINE_GLOW_GUARD = { y: [0.16, 0.26] as const, highY: [0.75, 0.95] as const, night: [0.35, 0.75] as const, day: [1.05, 1.3] as const } as const;

/**
 * P2-C press hooks on the composite, every one neutral (pixel-identical) at its default:
 *  - the Reader's Loupe (`uLoupe` = centre x, y from the top-left and radius in composite device px, strength): inside the
 *    lens the keyblock prints `LOUPE.ink` deeper and the aerial taper, enkin recession and crease fade clear, so distant
 *    craft and architecture read at close engraving detail; a `LOUPE.ringPx` antique-brass hairline (never scarlet) rings
 *    it. The stale sumi fog is a reading and is never cleared.
 *  - the living suri and the press-proof lenses (`uSuri` = progress, lens: 0 full colour, 1 sumi-zuri, 2 aizuri-e): the
 *    blocks print in order (SURI_STAGES: paper + sumi keyblock, Prussian shadow + indigo bokashi, mineral colour, gilt).
 *  - the collector's tiled print (`uPrintTile` = origin x, y and scale of the brush / tooth / washi grain coordinates),
 *    so a high-resolution print rendered in tiles carries one seamless grain.
 */
export const LOUPE = { ink: 0.25, ringPx: 1.5, ringNight: 0.35 } as const;
export const SURI_STAGES = [0.25, 0.55, 0.85] as const;
export type ProofLens = "full" | "sumi" | "aizuri";
export type ProofLensInput = ProofLens | "nishiki-e" | "sumi-zuri" | "aizuri-e";
export const PROOF_LENS_CODE: Readonly<Record<ProofLensInput, number>> = {
  full: 0, "nishiki-e": 0,
  sumi: 1, "sumi-zuri": 1,
  aizuri: 2, "aizuri-e": 2,
};
/** Proof pigments (sRGB): washi paper, sumi, Prussian aizuri and the loupe's antique brass (H 37°, outside One Scarlet). */
export const WB_PROOF = { paper: "#f4ecda", sumi: "#1c1d21", aizuri: "#264863", brass: "#b89154" } as const;
/** The proof paper prints under the beacon-only bloom threshold (WB_BLOOM 0.9 exposed Y): never a blooming sheet. */
export const WB_PROOF_PAPER_K = 0.92;
const glslLin = (hex: string, k = 1) => { const c = new THREE.Color(hex); return `vec3(${(c.r * k).toFixed(5)}, ${(c.g * k).toFixed(5)}, ${(c.b * k).toFixed(5)})`; };

const COMPOSITE_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
in vec2 vUv;
uniform sampler2D uScene;
uniform highp sampler2D uDepth;
#ifndef HB_LITE
uniform sampler2D uInk;
#endif
uniform float uNear, uFar, uWbExposure, uStale, uNight, uInkStrength, uAizuriSat, uKento, uAtlasMix;
uniform vec3 uInkCol, uRimCol, uGoldCol, uStaleCol, uSunView, uUpView, uWbHorizonHaze;
// x, y = tan(half fov) × (aspect, 1), z = camera height above the sea (Low's land mask, the stale fog's height strata)
uniform vec3 uLiteView;
// P2-C hooks (LOUPE, SURI_STAGES, uPrintTile): every default is neutral
uniform vec4 uLoupe;
uniform vec2 uSuri;
uniform vec3 uPrintTile;
#ifdef HB_LITE
// the painted horizon's horizontal distance (sky uHorizonDist)
uniform float uHorizonDist;
#endif
${WB_INK_GLSL}
${WB_INK_DECODE_GLSL}
// P0-03: the NaN scrub, folded into the scene fetch (it was a fullscreen RGBA16F pass and a program of its own). One
// NaN/Inf pixel from any shader (pow of a negative, a half-float overflow) would be spread by the bloom mip chain over
// the whole screen; NaN fails every comparison, so the range test catches it even where a driver folds isnan() away.
vec3 wbScrub(vec3 c) {
  bvec3 ok = bvec3(c.r >= 0.0 && c.r <= 65000.0, c.g >= 0.0 && c.g <= 65000.0, c.b >= 0.0 && c.b <= 65000.0);
  return vec3(ok.r ? c.r : 0.0, ok.g ? c.g : 0.0, ok.b ? c.b : 0.0);
}
float wbDist(ivec2 p) {
  float d = texelFetch(uDepth, p, 0).r;
  if (d >= 0.999999) return 1e6;
  float z = d * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}
vec3 wbOctDecode(vec2 e) {
  e = e * 2.0 - 1.0;
  vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return normalize(n);
}
// P2-C a monochrome proof of colour c: the keyblock line over a tonal block of one pigment on washi
vec3 wbProof(vec3 c, float key, vec3 pigment) {
  float tone = 1.0 - smoothstep(0.0, 0.85, sqrt(max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.0)));
  return mix(${glslLin(WB_PROOF.paper, WB_PROOF_PAPER_K)}, pigment, clamp(max(key, 0.82 * tone), 0.0, 1.0));
}
// P2-C the living suri: the blocks print in order up to t (1 = the finished sheet) toward the lens' print
vec3 wbSuri(vec3 c, float key, float gilt, float t, float lens) {
  vec3 paper = ${glslLin(WB_PROOF.paper, WB_PROOF_PAPER_K)}, sumi = ${glslLin(WB_PROOF.sumi)}, ai = ${glslLin(WB_PROOF.aizuri)};
  vec3 target = lens > 1.5 ? wbProof(c, key, ai) : lens > 0.5 ? wbProof(c, key, sumi) : c;
  if (t >= 1.0) return target;
  float tone = 1.0 - smoothstep(0.0, 0.85, sqrt(max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.0)));
  vec3 keyOnly = mix(paper, sumi, key);
  // the Prussian shadow block and an indigo bokashi down from the top of the sheet, under the keyblock
  vec3 shadow = mix(mix(paper, ai, 0.7 * tone + 0.25 * smoothstep(0.55, 1.0, vUv.y) * (1.0 - tone)), sumi, key);
  float yt = dot(target, vec3(0.2126, 0.7152, 0.0722));
  vec3 v = mix(paper, keyOnly, smoothstep(0.0, ${SURI_STAGES[0].toFixed(2)}, t));
  v = mix(v, shadow, smoothstep(${SURI_STAGES[0].toFixed(2)}, ${SURI_STAGES[1].toFixed(2)}, t));
  v = mix(v, mix(target, vec3(yt), gilt), smoothstep(${SURI_STAGES[1].toFixed(2)}, ${SURI_STAGES[2].toFixed(2)}, t));
  return mix(v, target, smoothstep(${SURI_STAGES[2].toFixed(2)}, 1.0, t));
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 hi = textureSize(uDepth, 0) - 1;
  // P2-C the Reader's Loupe: its share here (a one-device-px feathered edge), 0 everywhere while it is off
  float ld = length(gl_FragCoord.xy - vec2(uLoupe.x, float(hi.y + 1) - uLoupe.y));
  float loupe = uLoupe.w > 0.0 ? uLoupe.w * (1.0 - smoothstep(uLoupe.z - 1.0, uLoupe.z, ld)) : 0.0;
  // P2-C the grain's coordinates (identity unless a tiled print maps this tile into the whole sheet)
  vec2 pg = vec2(p) * uPrintTile.z + uPrintTile.xy;
  vec3 col = wbScrub(texelFetch(uScene, p, 0).rgb);
  // P1-10 kentō slip: while the data is stale the keyblock (every ink, depth and normal fetch below) prints uKento whole
  // device pixels out of register against the colour blocks (the scene fetch above stays at p). Low: the fog only.
#ifdef HB_LITE
  ivec2 pk = p;
#else
  ivec2 pk = clamp(p + ivec2(-1, 1) * int(uKento + 0.5), ivec2(0), hi);
#endif
  float dc = wbDist(pk);
  // asymmetric 5-tap: ink only the NEAR side of a depth step (the occluder's own edge pixel)
  vec4 dn = vec4(wbDist(clamp(pk + ivec2(-1, 0), ivec2(0), hi)), wbDist(clamp(pk + ivec2(1, 0), ivec2(0), hi)),
                 wbDist(clamp(pk + ivec2(0, -1), ivec2(0), hi)), wbDist(clamp(pk + ivec2(0, 1), ivec2(0), hi)));
  vec4 rel = (dn - dc) / max(dc, 1.0);
  float far1 = max(max(rel.x, rel.y), max(rel.z, rel.w));
  float sil = dc < 1e5 ? smoothstep(0.012, 0.05, far1) : 0.0;
  // open space on both sides of one axis = a one-pixel thin element (rigging, needles, reeds)
  float both = max(min(rel.x, rel.y), min(rel.z, rel.w));
  float thinCut = smoothstep(0.004, 0.02, both);
  float inkW = 0.7, thin = 0.0, gold = 0.0, shd = 0.0, crease = 0.0, idEdge = 0.0, oid = 0.0, curv = 0.0;
#ifdef HB_LITE
  // P0-10 depth-curvature interior ink from the same 5 taps (dn = left, right, down, up), no RT1 and no new fetch.
  // Per axis, one-sided slopes of 1/d (relative, in tan units per pixel) and the angle the surface turns between them.
  // fwidth stays here, in uniform control flow.
  float lumaC = dot(col, vec3(0.2126, 0.7152, 0.0722));
  float lumaStep = fwidth(lumaC) / max(lumaC, 0.03);
  float pxTan = 2.0 * uLiteView.y / float(hi.y + 1);
  vec4 sl = vec4(dc / dn.x - 1.0, 1.0 - dc / dn.y, dc / dn.z - 1.0, 1.0 - dc / dn.w) / pxTan;
  vec2 turn = abs(vec2(atan(sl.y - sl.x, 1.0 + sl.x * sl.y), atan(sl.w - sl.z, 1.0 + sl.z * sl.w)));
  vec2 same = 1.0 - smoothstep(${LITE_CREASE.step[0].toFixed(3)}, ${LITE_CREASE.step[1].toFixed(3)}, max(abs(rel.xz), abs(rel.yw)));
  float lapCrease = smoothstep(${LITE_CREASE.angle[0].toFixed(2)}, ${LITE_CREASE.angle[1].toFixed(2)}, max(turn.x * same.x, turn.y * same.y));
  vec2 ndc = gl_FragCoord.xy / vec2(hi + 1) * 2.0 - 1.0;
  float aboveSea = uLiteView.z + dot(vec3(ndc * uLiteView.xy, -1.0) * dc, normalize(uUpView));
  float land = smoothstep(${LITE_CREASE.landY[0].toFixed(1)}, ${LITE_CREASE.landY[1].toFixed(1)}, aboveSea)
    * (1.0 - smoothstep(${LITE_CREASE.landFar[0].toFixed(1)}, ${LITE_CREASE.landFar[1].toFixed(1)}, dc));
  crease = land * max(lapCrease, ${LITE_CREASE.lumaK.toFixed(2)} * smoothstep(${LITE_CREASE.luma[0].toFixed(2)}, ${LITE_CREASE.luma[1].toFixed(2)}, lumaStep) * min(same.x, same.y));
#endif
  // the 2-px ring: the second pixel in from an occluder's edge (the swollen keyblock stroke and the gold catchlight)
  vec4 d2 = vec4(wbDist(clamp(pk + ivec2(-2, 0), ivec2(0), hi)), wbDist(clamp(pk + ivec2(2, 0), ivec2(0), hi)),
                 wbDist(clamp(pk + ivec2(0, -2), ivec2(0), hi)), wbDist(clamp(pk + ivec2(0, 2), ivec2(0), hi)));
  vec4 rel2 = (d2 - dc) / max(dc, 1.0);
  float sil2 = dc < 1e5 ? smoothstep(0.012, 0.05, max(max(rel2.x, rel2.y), max(rel2.z, rel2.w))) : 0.0;
  // open on both sides within 2 px: an element at most ~3 px thick keeps the single-pixel line (rigging never swells)
  float thin2 = smoothstep(0.004, 0.02, max(min(rel2.x, rel2.y), min(rel2.z, rel2.w)));
  float clearSky = smoothstep(0.50, 0.92, uAizuriSat);
  // variable-weight calligraphic keyblock (px): ${KEYLINE_PX.base} by default, swelling to ${KEYLINE_PX.max} on shadow undersides and
  // thinning to ${KEYLINE_PX.min} on sunlit crests, carved by a low-frequency brush pressure and the paper's tooth
  float weight = ${KEYLINE_PX.base.toFixed(2)}, sunFace = 0.0;
  float brush = 0.5 + 0.5 * sin(pg.x * 0.0123 + 1.7 * sin(pg.y * 0.0091)) * sin(pg.y * 0.0157 + 1.3 + 0.8 * sin(pg.x * 0.007));
  float tooth = fract(52.9829189 * fract(dot(pg, vec2(0.06711056, 0.00583715))));
#ifndef HB_LITE
  vec4 c = texelFetch(uInk, pk, 0);
  float shd1, shd2;
  vec4 fc = wbFlags(c.a, shd);
  if (fc.x > 0.5) {
    inkW = fc.w; gold = fc.y; thin = fc.z; oid = floor(c.b * 255.0 + 0.5);
    vec3 nc = wbOctDecode(c.rg);
    vec4 r1 = texelFetch(uInk, clamp(pk + ivec2(1, 0), ivec2(0), hi), 0);
    vec4 r2 = texelFetch(uInk, clamp(pk + ivec2(0, 1), ivec2(0), hi), 0);
    vec4 f1 = wbFlags(r1.a, shd1), f2 = wbFlags(r2.a, shd2);
    float near1 = 1.0 - smoothstep(0.01, 0.03, abs(rel.y)), near2 = 1.0 - smoothstep(0.01, 0.03, abs(rel.w));
    // P1-A Atlas seams: an architectural cell (never thin) whose neighbour is another architectural cell
    float seamK = ${ATLAS_SEAM.k.toFixed(2)} * uAtlasMix * (1.0 - thin) * step(${(OBJECT_ID_FIRST - 0.5).toFixed(1)}, oid) * step(oid, ${(OBJECT_ID_LAST + 0.5).toFixed(1)});
    if (f1.x > 0.5) {
      vec3 n1 = wbOctDecode(r1.rg);
      float o1 = floor(r1.b * 255.0 + 0.5);
      crease = max(crease, near1 * smoothstep(${KEYLINE_CREASE.lo.toFixed(2)}, ${KEYLINE_CREASE.hi.toFixed(2)}, 1.0 - dot(nc, n1)));
      float seam1 = seamK * (1.0 - f1.z) * step(${(OBJECT_ID_FIRST - 0.5).toFixed(1)}, o1) * step(o1, ${(OBJECT_ID_LAST + 0.5).toFixed(1)})
        * smoothstep(${ATLAS_SEAM.agree[0].toFixed(3)}, ${ATLAS_SEAM.agree[1].toFixed(3)}, dot(nc, n1)) * (1.0 - smoothstep(${ATLAS_SEAM.flat[0].toFixed(3)}, ${ATLAS_SEAM.flat[1].toFixed(3)}, abs(rel.y)));
      idEdge = max(idEdge, near1 * step(0.5, abs(o1 - oid)) * (1.0 - seam1));
      curv += near1 * step(abs(o1 - oid), 0.5) * (n1.x - nc.x);
    }
    if (f2.x > 0.5) {
      vec3 n2 = wbOctDecode(r2.rg);
      float o2 = floor(r2.b * 255.0 + 0.5);
      crease = max(crease, near2 * smoothstep(${KEYLINE_CREASE.lo.toFixed(2)}, ${KEYLINE_CREASE.hi.toFixed(2)}, 1.0 - dot(nc, n2)));
      float seam2 = seamK * (1.0 - f2.z) * step(${(OBJECT_ID_FIRST - 0.5).toFixed(1)}, o2) * step(o2, ${(OBJECT_ID_LAST + 0.5).toFixed(1)})
        * smoothstep(${ATLAS_SEAM.agree[0].toFixed(3)}, ${ATLAS_SEAM.agree[1].toFixed(3)}, dot(nc, n2)) * (1.0 - smoothstep(${ATLAS_SEAM.flat[0].toFixed(3)}, ${ATLAS_SEAM.flat[1].toFixed(3)}, abs(rel.w)));
      idEdge = max(idEdge, near2 * step(0.5, abs(o2 - oid)) * (1.0 - seam2));
      curv += near2 * step(abs(o2 - oid), 0.5) * (n2.y - nc.y);
    }
    // terrain (ink weight ${WOODBLOCK_KIND_FLAGS.terrain.ink}) and thin foliage / ground cover: interior facet creases soften further
    float terrainInk = step(${KEYLINE_CREASE.terrainInk[0].toFixed(2)}, inkW) * (1.0 - step(${KEYLINE_CREASE.terrainInk[1].toFixed(2)}, inkW));
    crease *= mix(1.0, ${KEYLINE_CREASE.terrainK.toFixed(2)}, max(terrainInk, thin));
    sunFace = dot(nc, normalize(uSunView));
    float under = smoothstep(0.0, 0.7, -dot(nc, normalize(uUpView)));
    // P1-02: inside the cast key shadow (RT1 b4) the keyblock never thins as a sunlit crest and swells a little deeper
    float lit = smoothstep(0.15, 0.75, sunFace) * clearSky * (1.0 - uNight) * (1.0 - shd);
    weight += 0.75 * under + 0.45 * (1.0 - smoothstep(-0.25, 0.25, sunFace)) + ${KEYLINE_SHADOW_PX.toFixed(2)} * shd - 0.62 * lit
      + 0.4 * (brush - 0.5) + 0.16 * (tooth - 0.5);
  }
#endif
  // distant ink tapers back to a crisp single pixel
  weight = mix(clamp(weight, ${KEYLINE_PX.min.toFixed(2)}, ${KEYLINE_PX.max.toFixed(2)}), 1.0, smoothstep(120.0, 520.0, dc) * (1.0 - loupe));
  // thin/foliage pixels never box: their silhouette is the shape itself, not an outline around it
  float boxing = mix(1.0, 1.0 - thinCut, max(thin, step(0.5, thinCut)));
  float stroke = max(sil * min(weight, 1.0), sil2 * clamp(weight - 1.0, 0.0, 1.0) * (1.0 - thin2) * (1.0 - thin));
  // the outer ring: a stroke swollen past 2 px (to ${KEYLINE_PX.max} on shadow undersides) takes its fractional third pixel; an
  // element at most ~5 px thick (rigging, masts, needles) and every thin pixel keep their line
  if (weight > 2.0 && thin < 0.5) {
    vec4 d3 = vec4(wbDist(clamp(pk + ivec2(-3, 0), ivec2(0), hi)), wbDist(clamp(pk + ivec2(3, 0), ivec2(0), hi)),
                   wbDist(clamp(pk + ivec2(0, -3), ivec2(0), hi)), wbDist(clamp(pk + ivec2(0, 3), ivec2(0), hi)));
    vec4 rel3 = (d3 - dc) / max(dc, 1.0);
    float sil3 = dc < 1e5 ? smoothstep(0.012, 0.05, max(max(rel3.x, rel3.y), max(rel3.z, rel3.w))) : 0.0;
    float thin3 = smoothstep(0.004, 0.02, max(min(rel3.x, rel3.y), min(rel3.z, rel3.w)));
    stroke = max(stroke, sil3 * clamp(weight - 2.0, 0.0, 1.0) * (1.0 - thin3) * (1.0 - thin2) * (1.0 - thin));
  }
#ifdef HB_LITE
  // the painted horizon (W3-04 B2): no Prussian line where the Low sea meets the sky dome. uHorizonDist, not camera.far
  // (12 × the rig distance, far beyond the sea's edge)
  stroke *= 1.0 - smoothstep(uHorizonDist * ${LITE_HORIZON_FADE[0].toFixed(2)}, uHorizonDist * ${LITE_HORIZON_FADE[1].toFixed(2)}, dc);
#endif
  // aerial ink taper: interior normal creases read crisply up close without drowning distant dense architecture
#ifdef HB_LITE
  float creaseFade = 1.0;   // Low's depth creases carry their own land fade (LITE_CREASE.landFar)
#else
  float creaseFade = 1.0 - smoothstep(140.0, 480.0, dc) * (1.0 - loupe);
#endif
  // P1-A Pass-B glows (lit windows, lamps, civic fires, the lantern) are never sliced by the keyblock: night-gated
  // warm glows above nightSnow (0.135 Y) or any pixel past highY at night, or HDR emissives by day
  float glowY = dot(col, vec3(0.2126, 0.7152, 0.0722)) * uWbExposure;
  float glowPeak = max(max(col.r, col.g), max(col.b, 1e-4));
  float warmGlow = smoothstep(0.08, 0.25, (col.r - col.b) / glowPeak);
  float glowNight = smoothstep(${KEYLINE_GLOW_GUARD.night[0].toFixed(2)}, ${KEYLINE_GLOW_GUARD.night[1].toFixed(2)}, uNight);
  float glowK = max(
    smoothstep(${KEYLINE_GLOW_GUARD.y[0].toFixed(2)}, ${KEYLINE_GLOW_GUARD.y[1].toFixed(2)}, glowY) * warmGlow * glowNight,
    smoothstep(${KEYLINE_GLOW_GUARD.highY[0].toFixed(2)}, ${KEYLINE_GLOW_GUARD.highY[1].toFixed(2)}, glowY) * max(glowNight, smoothstep(${KEYLINE_GLOW_GUARD.day[0].toFixed(2)}, ${KEYLINE_GLOW_GUARD.day[1].toFixed(2)}, glowY))
  );
#ifndef HB_LITE
  // P1-A signed curvature (view-normal divergence; + convex, − concave): a sunlit convex ridge softens its dark crease
  float ridge = smoothstep(${WB_FUCHI.curv[0].toFixed(2)}, ${WB_FUCHI.curv[1].toFixed(2)}, curv) * smoothstep(0.15, 0.75, sunFace) * clearSky * (1.0 - uNight) * (1.0 - shd);
  float hollow = smoothstep(${WB_FUCHI.curv[0].toFixed(2)}, ${WB_FUCHI.curv[1].toFixed(2)}, -curv);
  crease *= 1.0 - ${WB_FUCHI.soften.toFixed(2)} * ridge;
#endif
  float edge = max(stroke * boxing, max(crease * 0.55 * creaseFade, idEdge * 0.85)) * inkW * uInkStrength;
  edge *= 1.0 - glowK;
  edge *= 1.0 + ${LOUPE.ink.toFixed(2)} * loupe;   // P2-C the loupe deepens the keyblock
#ifndef HB_LITE
  edge *= mix(1.0, ${KENTO.keyline.toFixed(2)}, step(0.5, uKento));   // the slipped keyblock prints a touch lighter
#endif
  // P1-02 gold rim (RT1 b6): sunlit gold-rim crests break the keyblock open into antique gold leaf where the brush
  // lifts; never inside the cast key shadow (b4), never at night
  float goldDay = clearSky * (1.0 - uNight) * (1.0 - shd);
  float breakOpen = gold * smoothstep(0.55, 0.85, sunFace) * goldDay * smoothstep(0.55, 0.8, brush);
  float gilt = breakOpen * 0.8 * clamp(edge, 0.0, 1.0);   // P2-C the gilt the suri holds back until its last block
  // P1-A enkin: the hour's keyline ink (uInkCol, blended with the mood) recedes toward the horizon haze with distance,
  // keeping a ${(1 - KEYLINE_RECESSION.max).toFixed(2)} contrast floor; the Pharos never recedes
  float recede = ${KEYLINE_RECESSION.max.toFixed(2)} * smoothstep(${KEYLINE_RECESSION.dist[0].toFixed(1)}, ${KEYLINE_RECESSION.dist[1].toFixed(1)}, dc) * (1.0 - step(${(WOODBLOCK_OBJECT_IDS.pharos - 0.5).toFixed(1)}, oid)) * (1.0 - loupe);
  vec3 inkCol = mix(uInkCol, uWbHorizonHaze, recede);
  vec3 ink = mix(inkCol, uGoldCol, breakOpen * 0.8) / max(uWbExposure, 1e-3);
  col = mix(col, ink, clamp(edge, 0.0, 1.0));
#ifndef HB_LITE
  // P1-A fuchi-dori: concave hollows pool a damp wash of the keyline ink; sunlit convex ridges take a restrained 1-px
  // karazuri lift toward the paper rim (day only: ridge already carries (1 − uNight), and the lift is clamped below the
  // ink edge and the glows)
  float wet = (1.0 - clamp(edge, 0.0, 1.0)) * (1.0 - glowK) * inkW * uInkStrength * creaseFade;
  col = mix(col, inkCol / max(uWbExposure, 1e-3), ${WB_FUCHI.pool.toFixed(2)} * hollow * wet);
  col = mix(col, uRimCol / max(uWbExposure, 1e-3), ${WB_FUCHI.rim.toFixed(2)} * ridge * wet * (1.0 - smoothstep(0.15, 0.5, uNight)));
#endif
  // the crisp 1-px antique-gold rim just inside gold-rim silhouettes (2-px far taps that the 1-px ring missed), on the
  // edge that faces the sun on screen (the outward edge direction from the 2-px ring against the sun's view-space xy)
#ifndef HB_LITE
  if (gold > 0.5 && sil < 0.5) {
    vec2 outward = vec2(rel2.y - rel2.x, rel2.w - rel2.z);
    vec2 sunXY = uSunView.xy / max(length(uSunView.xy), 1e-4);
    float toward = smoothstep(-0.2, 0.6, dot(outward / max(length(outward), 1e-4), sunXY));
    float rim = sil2 * smoothstep(0.1, 0.5, sunFace) * mix(0.3, 1.0, toward) * (1.0 - smoothstep(0.15, 0.7, uNight)) * clearSky * (1.0 - shd);
    col = mix(col, mix(uGoldCol, uRimCol, 0.3) / max(uWbExposure, 1e-3), rim * 0.85);
    gilt = max(gilt, rim * 0.85);
  }
#endif
  // P1-10 stale data: sumi fog stratified by height above the sea in flat bokashi planes (a sea bank, a scalloped mid
  // ribbon, the far log-distance wash; heights above ~${STALE_STRATA.clear[1]} m clear up close), a sumi desaturation of the sky;
  // Pharos and the PSI beam stay legible
  if (uStale > 0.001) {
    float yl = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float k = uStale * ${STALE_STRATA.sky.toFixed(2)};
    vec3 fog = yl * uStaleCol / max(dot(uStaleCol, vec3(0.2126, 0.7152, 0.0722)), 1e-3);   // the sky: sumi hue, its own value
    if (dc < 1e5) {
      vec2 ndcF = gl_FragCoord.xy / vec2(hi + 1) * 2.0 - 1.0;
      float wy = uLiteView.z + dot(vec3(ndcF * uLiteView.xy, -1.0) * dc, normalize(uUpView));
      float t = clamp(log2(max(dc / ${STALE_STRATA.logRef.toFixed(1)}, 1.0)) / ${STALE_STRATA.logSpan.toFixed(2)}, 0.0, 1.0);
      float tq = (floor(t * 5.0) + smoothstep(0.4, 0.6, fract(t * 5.0))) * 0.2;
      // screen-locked scallops (printed on the paper, like the suyari): fingered lobes along the frame
      float fx = gl_FragCoord.x / float(hi.x + 1);
      float sc = ${STALE_STRATA.scallop.toFixed(2)} * (0.75 * sin(fx * 23.0 + 2.0 * sin(fx * 7.0)) + 0.25 * sin(fx * 53.0 + 1.3));
      float bank = 1.0 - smoothstep(${STALE_STRATA.bank[0].toFixed(1)}, ${STALE_STRATA.bank[1].toFixed(1)}, wy);
      float ribbon = smoothstep(${STALE_STRATA.ribbon[0].toFixed(1)}, ${(STALE_STRATA.ribbon[0] + 4).toFixed(1)}, wy + sc)
        * (1.0 - smoothstep(${(STALE_STRATA.ribbon[1] - 5).toFixed(1)}, ${STALE_STRATA.ribbon[1].toFixed(1)}, wy + sc));
      float body = min(mix(0.22, 0.78, tq) + 0.22 * bank + 0.16 * ribbon, 0.9);
      k = uStale * body * (1.0 - smoothstep(${STALE_STRATA.clear[0].toFixed(1)}, ${STALE_STRATA.clear[1].toFixed(1)}, wy) * (1.0 - ${STALE_STRATA.clearFar.toFixed(2)} * tq));
      fog = uStaleCol / max(uWbExposure, 1e-3);
    }
    k *= 1.0 - 0.85 * step(${WOODBLOCK_OBJECT_IDS.pharos - 0.5}, oid);
    k *= 1.0 - smoothstep(1.0, 2.5, yl * uWbExposure);
    col = mix(col, fog, k);
  }
  // P2-C the loupe's ${LOUPE.ringPx}-px antique-brass hairline (its outer half shades to the keyline ink), dimmed at night
  if (uLoupe.w > 0.0) {
    float rd = ld - uLoupe.z - ${(LOUPE.ringPx / 2).toFixed(2)};
    float ring = (1.0 - smoothstep(${(LOUPE.ringPx / 2 - 0.5).toFixed(2)}, ${(LOUPE.ringPx / 2 + 0.25).toFixed(2)}, abs(rd))) * min(uLoupe.w, 1.0);
    vec3 brass = ${glslLin(WB_PROOF.brass)} * mix(1.0, ${LOUPE.ringNight.toFixed(2)}, uNight);
    col = mix(col, mix(brass, uInkCol, smoothstep(0.0, ${(LOUPE.ringPx / 2).toFixed(2)}, rd)) / max(uWbExposure, 1e-3), 0.9 * ring);
  }
  // exposure lands here (AgX is retired): woodblock writers divided their pigment by it, so they print exact
  vec3 outc = col * uWbExposure;
  if (uSuri.x < 1.0 || uSuri.y > 0.5) outc = wbSuri(outc, clamp(edge, 0.0, 1.0), gilt, clamp(uSuri.x, 0.0, 1.0), uSuri.y);
  gColor = vec4(outc, 1.0);
}
`;

const linear = (hex: string) => new THREE.Color(hex);

type Lab = [number, number, number];
const MOOD_KEYS = Object.keys(WB_KEYLINE_MOOD_INK) as WoodblockMoodKey[];
const toSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
/**
 * P1-A the One Scarlet guard for a pigment that prints on 8-bit display values: WB_SCARLET_GUARD's ceiling less the HSL
 * saturation one 8-bit step can add at this lightness (pale creams and deep inks swing most), so a guarded blend still
 * clears the One Warm-Hue rule after the display rounds it.
 */
export function displaySafeGuard(lin: readonly [number, number, number]): [number, number, number] {
  const c = [Math.min(1, Math.max(0, lin[0])), Math.min(1, Math.max(0, lin[1])), Math.min(1, Math.max(0, lin[2]))] as [number, number, number];
  const g = c.map(toSrgb), l = 0.5 * (Math.max(...g) + Math.min(...g));
  const margin = Math.min(0.2, (1.5 / 255) / Math.max(1 - Math.abs(2 * l - 1), 1e-3));
  return scarletGuard(c, WB_SCARLET_GUARD.maxSaturation - margin);
}
const labScratch: Lab = [0, 0, 0];
const linScratch: Lab = [0, 0, 0];
/**
 * P1-A one OKLab blend of a per-mood pigment table by the hour plate's weights (woodblockMood.weights), into linear RGB
 * through the One Scarlet guard (a blend between two legal pigments can never cross into the alarm band). A zero weight
 * sum keeps `fallback`.
 */
function blendMoodPigment(table: Readonly<Record<WoodblockMoodKey, Lab>>, weights: Readonly<Record<WoodblockMoodKey, number>>, fallback: Lab): Lab {
  let sum = 0;
  labScratch[0] = labScratch[1] = labScratch[2] = 0;
  for (const k of MOOD_KEYS) {
    const w = Math.max(0, weights[k] ?? 0), lab = table[k];
    if (!(w > 0)) continue;
    sum += w; labScratch[0] += lab[0] * w; labScratch[1] += lab[1] * w; labScratch[2] += lab[2] * w;
  }
  if (!(sum > 0)) return oklabToLinear(fallback, linScratch) as Lab;
  labScratch[0] /= sum; labScratch[1] /= sum; labScratch[2] /= sum;
  const lin = oklabToLinear(labScratch, linScratch);
  return displaySafeGuard(lin) as Lab;
}
const labTable = (hex: Readonly<Record<WoodblockMoodKey, string>>) =>
  Object.fromEntries(MOOD_KEYS.map((k) => [k, hexToOklab(hex[k])])) as Record<WoodblockMoodKey, Lab>;
/** P1-A the keyline ink of each hour plate, in OKLab (precomputed once). */
const KEYLINE_INK_LAB = labTable(WB_KEYLINE_MOOD_INK);
/** P1-A the keyline ink the hour plate prints (linear RGB, written into `out`): the OKLab blend of WB_KEYLINE_MOOD_INK. */
export function keylineMoodInk(weights: Readonly<Record<WoodblockMoodKey, number>>, out: THREE.Color): THREE.Color {
  const c = blendMoodPigment(KEYLINE_INK_LAB, weights, KEYLINE_INK_LAB.noon);
  return out.setRGB(c[0], c[1], c[2]);
}

export class WoodblockCompositePass extends Pass implements TierPreparationScope {
  private readonly material: THREE.ShaderMaterial;
  private readonly cam: THREE.PerspectiveCamera;
  private preparationLite: boolean | null = null;
  private readonly sunTmp = new THREE.Vector3();
  private readonly upTmp = new THREE.Vector3();
  private readonly staleNightCol = linear(WOODBLOCK_TOKENS.staleFogNight);

  constructor(private readonly mrt: WoodblockMRTPass, camera: THREE.PerspectiveCamera) {
    super("WoodblockCompositePass");
    this.cam = camera;
    this.material = new THREE.ShaderMaterial({
      name: "hb_wb_composite", glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERT, fragmentShader: COMPOSITE_FRAG,
      uniforms: {
        uScene: { value: null },
        uDepth: { value: mrt.depthTexture },
        uInk: { value: mrt.inkTexture },
        uNear: { value: camera.near }, uFar: { value: camera.far },
        uWbExposure: woodblockGlobals.uWbExposure,
        uStale: { value: 0 }, uNight: { value: 0 }, uInkStrength: { value: 1 }, uKento: { value: 0 },
        uAizuriSat: woodblockGlobals.uAizuriSat,
        uAtlasMix: woodblockGlobals.uAtlasMix,
        uWbHorizonHaze: woodblockGlobals.uWbHorizonHaze,
        uInkCol: { value: linear(WOODBLOCK_TOKENS.inkKeyline) },
        uRimCol: { value: linear(WOODBLOCK_TOKENS.paperRim) },
        uGoldCol: { value: linear(WB_GOLD_RIM) },
        uStaleCol: { value: linear(WOODBLOCK_TOKENS.staleFogDay) },
        uSunView: { value: new THREE.Vector3(0, 1, 0) },
        uUpView: { value: new THREE.Vector3(0, 1, 0) },
        uHorizonDist: { value: DEFAULT_HORIZON_DIST },
        uLiteView: { value: new THREE.Vector3(0.5, 0.5, 100) },
        uLoupe: { value: new THREE.Vector4(0, 0, 0, 0) },
        uSuri: { value: new THREE.Vector2(1, 0) },
        uPrintTile: { value: new THREE.Vector3(0, 0, 1) },
      },
      defines: {},
      depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
    });
    (this.material as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES] = () => this.variantDefines();
    this.fullscreenMaterial = this.material;
  }

  get uniforms(): Record<string, THREE.IUniform> { return this.material.uniforms; }
  get lite(): boolean { return "HB_LITE" in (this.material.defines ?? {}); }

  private targetLite(): boolean { return this.preparationLite ?? this.lite; }

  private variantDefines(): Record<string, string> {
    const defines = { ...(this.material.defines as Record<string, string>) };
    if (this.targetLite()) defines.HB_LITE = ""; else delete defines.HB_LITE;
    return defines;
  }

  /** Synchronously select a target tier variant for preparation; live defines stay untouched. */
  preparationScope(lite: boolean): () => void {
    const previous = this.preparationLite;
    this.preparationLite = lite;
    return () => { this.preparationLite = previous; };
  }

  /** Low tier: depth-only silhouettes (no RT1). */
  setLite(lite: boolean): void {
    if (this.lite === lite) return;
    const d = { ...this.material.defines };
    if (lite) d.HB_LITE = ""; else delete d.HB_LITE;
    this.material.defines = d;
    this.material.needsUpdate = true;
  }

  /** P0-10: the painted horizon's horizontal distance (m; the sky's uHorizonDist), where Low's silhouettes fade out. */
  setHorizon(dist: number): void {
    if (Number.isFinite(dist) && dist > 0) this.material.uniforms.uHorizonDist.value = dist;
  }

  /** P2-C the loupe in CSS px from the canvas' top-left (strength 0 turns it off); sync() scales it by the render DPR. */
  private readonly loupeCss = new THREE.Vector4(0, 0, 0, 0);
  private loupeDpr = 1;
  setLoupe(x: number, y: number, radiusPx: number, strength: number): void {
    const ok = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(radiusPx) && radiusPx > 0 && Number.isFinite(strength) && strength > 0;
    if (ok) this.loupeCss.set(x, y, radiusPx, Math.min(1, strength)); else this.loupeCss.set(0, 0, 0, 0);
    this.applyLoupe();
  }
  get loupe(): Readonly<THREE.Vector4> { return this.loupeCss; }
  private applyLoupe(): void {
    const l = this.loupeCss, k = this.loupeDpr;
    (this.material.uniforms.uLoupe.value as THREE.Vector4).set(l.x * k, l.y * k, l.z * k, l.w);
  }

  /** P2-C the living suri: 0 the bare washi … 1 the finished sheet (clamped; non-finite prints the finished sheet). */
  setSuriProgress(t: number): void {
    (this.material.uniforms.uSuri.value as THREE.Vector2).x = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 1;
  }
  /** P2-C the press-proof lens: full colour, sumi-zuri (monochrome sumi on washi) or aizuri-e (Prussian monochrome). */
  setProofLens(lens: ProofLensInput): void {
    (this.material.uniforms.uSuri.value as THREE.Vector2).y = PROOF_LENS_CODE[lens] ?? 0;
  }
  get proofLens(): ProofLens {
    const code = (this.material.uniforms.uSuri.value as THREE.Vector2).y;
    return code > 1.5 ? "aizuri" : code > 0.5 ? "sumi" : "full";
  }
  /** P2-C a tiled print: this tile's grain origin (px) and grain px per device px; (0, 0, 1) is the screen. */
  setPrintTile(ox: number, oy: number, scale: number): void {
    const ok = Number.isFinite(ox) && Number.isFinite(oy) && Number.isFinite(scale) && scale > 0;
    (this.material.uniforms.uPrintTile.value as THREE.Vector3).set(ok ? ox : 0, ok ? oy : 0, ok ? scale : 1);
  }

  /**
   * Per frame: sun in view space, night, stale fog and the colour of its sumi at this hour (sea level: Low's land mask and
   * the fog's height strata) and the composer's render DPR, which sizes the kentō slip (kentoPx: whole device pixels from
   * KENTO.fog stale fog on; never on Low). P1-A: the keyline ink follows the hour plate (woodblockMood, published by
   * WoodblockMaterials): the OKLab blend of WB_KEYLINE_MOOD_INK, so dawn prints violet sumi and night Prussian black.
   */
  sync(sunWorld: THREE.Vector3, night: number, stale: number, staleNight: number, seaLevel = 0, dpr = 1): void {
    const u = this.material.uniforms;
    u.uNear.value = this.cam.near; u.uFar.value = this.cam.far;
    // view rays for Low's land mask: projection scale (1 / P00, 1 / P11) and the eye's height above the sea
    const pm = this.cam.projectionMatrix.elements;
    (u.uLiteView.value as THREE.Vector3).set(1 / pm[0], 1 / pm[5], this.cam.matrixWorld.elements[13] - seaLevel);
    (u.uSunView.value as THREE.Vector3).copy(this.sunTmp.copy(sunWorld).transformDirection(this.cam.matrixWorldInverse));
    (u.uUpView.value as THREE.Vector3).copy(this.upTmp.set(0, 1, 0).transformDirection(this.cam.matrixWorldInverse));
    u.uNight.value = night;
    u.uStale.value = stale;
    u.uKento.value = kentoPx(stale, dpr, this.lite);
    if (dpr > 0 && dpr !== this.loupeDpr) { this.loupeDpr = dpr; this.applyLoupe(); }
    (u.uStaleCol.value as THREE.Color).set(WOODBLOCK_TOKENS.staleFogDay).lerp(this.staleNightCol, staleNight);
    if (this.inkMoved()) keylineMoodInk(woodblockMood.weights, u.uInkCol.value as THREE.Color);
  }

  private readonly inkKey = new Float64Array(MOOD_KEYS.length).fill(NaN);
  private inkMoved(): boolean {
    let moved = false;
    for (let i = 0; i < MOOD_KEYS.length; i++) {
      const w = woodblockMood.weights[MOOD_KEYS[i]!];
      if (!(Math.abs(this.inkKey[i]! - w) < 1e-4)) { this.inkKey[i] = w; moved = true; }
    }
    return moved;
  }

  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget | null, outputBuffer: THREE.WebGLRenderTarget | null): void {
    const u = this.material.uniforms;
    u.uScene.value = inputBuffer?.texture ?? null;
    u.uDepth.value = this.mrt.depthTexture;
    u.uInk.value = this.mrt.inkTexture;
    this.setLite(this.mrt.lite);
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  override dispose(): void { this.material.dispose(); super.dispose(); }
}

// ------------------------------------------------------------------------------------------------ finish

/** Suyari-gasumi pigments: warm parchment washi body, its deeper stepped second tone and the gold-leaf lip (sRGB). */
export const SUYARI_CREAM = { lit: "#f4e6c4", edge: "#e6d0a2", gold: "#d9b56c" } as const;
/**
 * P1-04 the night suyari: deep Prussian-indigo cut washi (body, its stepped second tone) and a dim kindei lip held low
 * (luma ≤ 0.10), replacing the old ×0.42 dimming of the day cream (brown cardboard).
 */
export const SUYARI_NIGHT = { lit: "#24354c", edge: "#172438", gold: "#4f4530" } as const;
/**
 * P1-A the suyari of every hour plate (sRGB; lit body, stepped edge tone, gold / kindei lip, the lip always H ≥ 36°):
 * the finish blends them in OKLab by the live mood weights (woodblockMood), so the Atlas bands turn with the sky
 * instead of only day ↔ night, then takes the storm's aizuri-e contraction (uAizuriSat) and the stale sumi
 * (SUYARI_STALE_DESAT × stale) before the One Scarlet guard.
 */
export const SUYARI_MOODS: Readonly<Record<WoodblockMoodKey, { readonly lit: string; readonly edge: string; readonly gold: string }>> = {
  dawn: { lit: "#efe6dd", edge: "#e0cdc0", gold: "#d6b27a" },
  noon: SUYARI_CREAM,
  dusk: { lit: "#f4e2bc", edge: "#e5c995", gold: "#d9a955" },
  blueHour: { lit: "#33476a", edge: "#243552", gold: "#5c5640" },
  night: SUYARI_NIGHT,
  storm: { lit: "#9aa7ae", edge: "#7c8b94", gold: "#a49c80" },
  stale: { lit: "#b4b8b8", edge: "#979c9d", gold: "#a19d90" },
};
/** P1-A stale data greys the bands' own pigment by this share (on top of the stale hour plate): never a calm cream. */
export const SUYARI_STALE_DESAT = 0.35;
/**
 * P1-A karazuri: an achromatic blind emboss pressed along each tier's cut edge (no pigment; the paper's own value shifts
 * by up to `k`), a bevel `px` device pixels wide lit from above (the bottom scroll's upper edge catches the light, the
 * top scroll's lower edge falls into shade); `night` of it survives the dark (a velvet night keeps only a ghost).
 */
export const SUYARI_EMBOSS = { k: 0.07, px: [1.2, 4.0] as const, night: 0.35 } as const;
/**
 * P1-04 fingered cut-washi lobes: the inner tiers' margins are flat shelves with round-cut ends (pill fingers) every
 * `period` of the frame width (`flat` of it level, `round` for each end), `depth` of the band height deep.
 */
export const SUYARI_FINGERS = { period: [0.19, 0.15] as const, flat: 0.04, round: 0.025, depth: [0.08, 0.07] as const } as const;
/**
 * The ribbons are woodblock-cut, not fogged: every tier's cut edge feathers over SUYARI_FEATHER_PX device pixels, in
 * three layered tiers (share of the band's height). The outer tier prints the lit body; the inner tiers step the
 * second, deeper parchment tone (SUYARI_TIER_STEPS: the tone share each tier adds, summing to the full step).
 */
export const SUYARI_FEATHER_PX = 1.75;
export const SUYARI_TIERS = [1, 0.7, 0.42] as const;
export const SUYARI_TIER_STEPS: readonly [number, number, number] = [0, 0.55, 0.45];
/** Crisp near-opaque cut washi: the sea and the islands under the band never smear through. */
export const SUYARI_OPACITY = 0.92;
/** The top band's open sky notch (uv.x): the sun disc and the twin peaks always show through. */
export const SUYARI_NOTCH = [0.35, 0.68] as const;
/**
 * Side-corner cloud tongues: within SUYARI_CORNER.width of the left / right frame edges the band reaches a further
 * SUYARI_CORNER.reach of the frame height (the chain islands sit well inside the corners at Atlas pitch).
 */
export const SUYARI_CORNER = { width: 0.1, reach: 0.035 } as const;
/** P1-03: the washi tooth moved out of the finish into WoodblockPaperEffect (after FXAA); its calibration lives here. */
export {
  WASHI_FIBRE_STD, WASHI_GAIN, WASHI_GRAIN_GAIN, WASHI_GRAIN_RMS, WASHI_GRAIN_STD, WASHI_MOD_MAX, WASHI_POOL, WASHI_RMS,
  WASHI_TIER_TOOTH, WASHI_TOOTH_NIGHT,
} from "./shaders/washi";

const FINISH_FRAG = /* glsl */ `
uniform sampler2D uPaper;
uniform float uDpr, uAtlasMix, uNight;
// P1-A the hour plate's suyari (display-referred sRGB; WoodblockFinishEffect.setNight blends all seven moods)
uniform vec3 uBandLit, uBandEdge, uBandGold;
${WB_SOFTCLIP_GLSL}
// P1-04 a fingered cut-washi lobe: a flat shelf with round-cut ends every period of the margin (1 on the shelf, 0 between)
float wbPill(float x, float period, float phase) {
  float q = (fract(x / period + phase) - 0.5) * period;
  float d = max(abs(q) - ${SUYARI_FINGERS.flat.toFixed(3)}, 0.0) / ${SUYARI_FINGERS.round.toFixed(3)};
  return sqrt(max(1.0 - d * d, 0.0));
}
// Static yamato-e suyari-gasumi: crisp woodblock-cut cloud scrolls hugging the top and bottom margins (and gentle
// side-corner tongues) at Atlas pitch. Lobes part toward the frame edges and withdraw as the camera descends to the
// Passage. The top band keeps an open sky notch across uv.x ${SUYARI_NOTCH[0].toFixed(2)}..${SUYARI_NOTCH[1].toFixed(2)}, so the sun disc and the twin peaks are never amputated.
// Returns the band coverage; tone is the stepped second-tone share, lip the gold-leaf lip, etch the inner scroll line,
// relief the signed karazuri blind emboss along the cut edges (+ lit bevel, − shaded).
float wbSuyari(vec2 uv, float k, float side, out float tone, out float lip, out float etch, out float relief) {
  tone = 0.0; lip = 0.0; etch = 0.0; relief = 0.0;
  if (k <= 0.0) return 0.0;
  float part = 1.0 - k;
  float h = 0.0;
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float home = fract(0.137 + fi * 0.2618 + side * 0.31);
    float cx = mix(home, home < 0.5 ? -0.25 : 1.25, part * part);
    float w = 0.20 + 0.05 * sin(fi * 2.3 + side);
    float u = clamp((uv.x - cx) / w, -1.0, 1.0);
    float lobe = (1.0 - u * u) * (1.0 - u * u);
    float amp = 0.044 + 0.022 * fract(fi * 0.618 + side * 0.4);
    float cand = lobe * amp;
    // smooth maximum avoids sharp V-cusps between adjacent cloud tongues
    float sm = max(0.018 - abs(h - cand), 0.0) / 0.018;
    h = max(h, cand) + sm * sm * 0.018 * 0.25;
  }
  // side-corner tongues curl in from the frame edges
  float corner = 1.0 - smoothstep(0.0, ${SUYARI_CORNER.width.toFixed(3)}, min(uv.x, 1.0 - uv.x));
  h = (h + 0.026 + ${SUYARI_CORNER.reach.toFixed(3)} * corner * corner) * k;
  if (side > 0.5) {
    float notch = smoothstep(${(SUYARI_NOTCH[0] - 0.07).toFixed(2)}, ${(SUYARI_NOTCH[0] + 0.01).toFixed(2)}, uv.x)
      * (1.0 - smoothstep(${(SUYARI_NOTCH[1] - 0.01).toFixed(2)}, ${(SUYARI_NOTCH[1] + 0.07).toFixed(2)}, uv.x));
    h *= 1.0 - 0.96 * notch;
  }
  float y = side > 0.5 ? 1.0 - uv.y : uv.y;
  float px = max(fwidth(y), 1e-5);
  float feather = ${SUYARI_FEATHER_PX.toFixed(2)} * px;
  // three crisp woodblock-cut tiers; the inner two are fingered, flat-shelved pill lobes (never a fog blur, never a sine)
  float t1 = h * ${SUYARI_TIERS[0].toFixed(2)};
  float t2 = h * (${SUYARI_TIERS[1].toFixed(2)} + ${SUYARI_FINGERS.depth[0].toFixed(3)} * (wbPill(uv.x, ${SUYARI_FINGERS.period[0].toFixed(3)}, 0.31 * side) - 0.5));
  float t3 = h * (${SUYARI_TIERS[2].toFixed(2)} + ${SUYARI_FINGERS.depth[1].toFixed(3)} * (wbPill(uv.x, ${SUYARI_FINGERS.period[1].toFixed(3)}, 0.17 + 0.43 * side) - 0.5));
  float outer = 1.0 - smoothstep(t1 - feather, t1, y);
  float mid = 1.0 - smoothstep(t2 - feather, t2, y);
  float inner = 1.0 - smoothstep(t3 - feather, t3, y);
  tone = clamp(mid * ${SUYARI_TIER_STEPS[1].toFixed(2)} + inner * ${SUYARI_TIER_STEPS[2].toFixed(2)}, 0.0, 1.0);
  // brushed gold-leaf lip just inside each tier's cut edge (~2 px), broken where the brush runs dry
  float brushed = 0.75 + 0.25 * sin(uv.x * 61.0 + side * 4.0) * sin(uv.x * 23.0 + 1.1);
  float l1 = outer * smoothstep(t1 - 3.5 * px, t1 - 2.0 * px, y);
  float l2 = mid * smoothstep(t2 - 3.0 * px, t2 - 1.8 * px, y) * step(0.004, t1 - t2);
  float l3 = inner * smoothstep(t3 - 3.0 * px, t3 - 1.8 * px, y) * step(0.004, t2 - t3);
  lip = clamp(max(l1, max(l2, l3) * 0.8) * brushed, 0.0, 1.0);
  // fine inner scroll etching: a broken 1-px line curling under the outer lip
  float sy = t1 - 0.45 * (t1 - t2) - 0.004 * sin(uv.x * 37.0 + side);
  etch = (1.0 - smoothstep(0.3 * px, 1.0 * px, abs(y - sy))) * step(0.03, t1) * outer * step(-0.2, sin(uv.x * 19.0 + side * 3.0));
  // P1-A karazuri: the cut edges are pressed into the paper, no ink: a bevel just inside the outer and second tiers' edges,
  // lit from above (the bottom scroll faces up, the top scroll down)
  float bevel = max(outer * smoothstep(t1 - ${SUYARI_EMBOSS.px[1].toFixed(1)} * px, t1 - ${SUYARI_EMBOSS.px[0].toFixed(1)} * px, y),
    0.6 * mid * smoothstep(t2 - ${SUYARI_EMBOSS.px[1].toFixed(1)} * px, t2 - ${SUYARI_EMBOSS.px[0].toFixed(1)} * px, y) * step(0.004, t1 - t2));
  relief = (side > 0.5 ? -1.0 : 1.0) * bevel;
  return outer;
}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  // P0-05: the shoulder acts on scene-linear light (1:1 to the ${SOFTCLIP_KNEE.toFixed(2)} linear knee the authored hexes assume), after the
  // bloom; then the press encodes by hand and prints the suyari pigments (sRGB uniforms) display-referred. P1-03: the
  // washi tooth and the dither print after the anti-aliasing (WoodblockPaperEffect / RCAS), not here
  vec3 c = sRGBTransferOETF(vec4(wbSoftclip3(inputColor.rgb), 1.0)).rgb;
  // the bands' own washi fibre (fetched in uniform control flow)
  float fibre = texture(uPaper, gl_FragCoord.xy / max(uDpr, 0.25) / ${WASHI_SIZE.toFixed(1)}).r - 0.5;
  float k = smoothstep(0.2, 0.55, uAtlasMix);
  float toneB, lipB, etchB, reliefB, toneT, lipT, etchT, reliefT;
  float bandB = wbSuyari(uv, k, 0.0, toneB, lipB, etchB, reliefB), bandT = wbSuyari(uv, k, 1.0, toneT, lipT, etchT, reliefT);
  float band = max(bandB, bandT);
  if (band > 0.0) {
    bool bottom = bandB >= bandT;
    float tone = bottom ? toneB : toneT, lip = bottom ? lipB : lipT, etch = bottom ? etchB : etchT;
    float relief = bottom ? reliefB : reliefT;
    // stepped 2-tone cut washi in the hour plate's pigment (parchment by day, Prussian indigo by night, rose at dawn,
    // slate in a storm), its fibre, the gold-leaf / kindei lip and the etched scroll line
    vec3 lit = uBandLit, edgeCol = uBandEdge;
    vec3 cream = mix(lit, edgeCol, tone) * (0.96 + 0.08 * fibre);
    cream = mix(cream, uBandGold * (0.92 + 0.16 * fibre), lip * 0.85);
    cream = mix(cream, edgeCol * 0.78, etch * 0.7);
    // P1-A the karazuri blind emboss: achromatic (one gain on every channel), weaker by night
    cream *= 1.0 + ${SUYARI_EMBOSS.k.toFixed(3)} * relief * mix(1.0, ${SUYARI_EMBOSS.night.toFixed(2)}, uNight);
    c = mix(c, cream, band * ${SUYARI_OPACITY.toFixed(2)});
  }
  outputColor = vec4(c, inputColor.a);
}
`;

const srgbVec = (hex: string) => { const c = new THREE.Color(hex); c.convertLinearToSRGB(); return new THREE.Vector3(c.r, c.g, c.b); };
const SUYARI_LAB = {
  lit: labTable(Object.fromEntries(MOOD_KEYS.map((k) => [k, SUYARI_MOODS[k].lit])) as Record<WoodblockMoodKey, string>),
  edge: labTable(Object.fromEntries(MOOD_KEYS.map((k) => [k, SUYARI_MOODS[k].edge])) as Record<WoodblockMoodKey, string>),
  gold: labTable(Object.fromEntries(MOOD_KEYS.map((k) => [k, SUYARI_MOODS[k].gold])) as Record<WoodblockMoodKey, string>),
} as const;
/**
 * P1-A one suyari pigment for the hour (linear RGB): the OKLab mood blend, the storm's aizuri-e (beroAi at `sat`), the
 * stale sumi (toward its own luminance by SUYARI_STALE_DESAT × stale), then the One Scarlet guard.
 */
export function suyariPigment(
  part: "lit" | "edge" | "gold", weights: Readonly<Record<WoodblockMoodKey, number>>, sat: number, stale: number,
): [number, number, number] {
  const m = blendMoodPigment(SUYARI_LAB[part], weights, SUYARI_LAB[part].noon);
  const a = beroAi([m[0], m[1], m[2]], sat);
  const y = 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2], d = SUYARI_STALE_DESAT * Math.min(1, Math.max(0, stale));
  return displaySafeGuard([a[0] + (y - a[0]) * d, a[1] + (y - a[1]) * d, a[2] + (y - a[2]) * d]);
}

export class WoodblockFinishEffect extends Effect {
  constructor(paper: THREE.Texture) {
    super("HbWoodblockFinish", FINISH_FRAG, {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform>([
        ["uPaper", new THREE.Uniform(paper)],
        ["uDpr", new THREE.Uniform(1)],
        ["uAtlasMix", woodblockGlobals.uAtlasMix as THREE.Uniform],
        ["uNight", new THREE.Uniform(0)],
        ["uBandLit", new THREE.Uniform(srgbVec(SUYARI_CREAM.lit))],
        ["uBandEdge", new THREE.Uniform(srgbVec(SUYARI_CREAM.edge))],
        ["uBandGold", new THREE.Uniform(srgbVec(SUYARI_CREAM.gold))],
      ]),
    });
    // P0-05: linear in (no pre-encode: the softclip sees scene light), display out (the shader encodes after the
    // softclip, so the bands act on printed values; EffectPass appends the decode back to linear). SRC: the effect's
    // output replaces the bloom composite whole, never a NORMAL mix across the Linear → sRGB change.
    this.inputColorSpace = THREE.LinearSRGBColorSpace;
    this.outputColorSpace = THREE.SRGBColorSpace;
  }

  setDpr(v: number): void { this.uniforms.get("uDpr")!.value = v; }
  /**
   * Per frame (PostChain): night, and (P1-A) the suyari pigments for the hour plate: all seven blended moods
   * (woodblockMood.weights), the storm's aizuri-e (uAizuriSat) and the stale sumi (woodblockMood.stale). Recomputed only
   * when one of them moved.
   */
  setNight(v: number): void {
    this.uniforms.get("uNight")!.value = v;
    this.syncMood();
  }

  private readonly moodKey = new Float64Array(MOOD_KEYS.length + 2).fill(NaN);
  private syncMood(): void {
    const w = woodblockMood.weights, sat = woodblockGlobals.uAizuriSat.value, stale = woodblockMood.stale, key = this.moodKey;
    let moved = false;
    for (let i = 0; i < MOOD_KEYS.length; i++) if (!(Math.abs(key[i]! - w[MOOD_KEYS[i]!]) < 1e-4)) { key[i] = w[MOOD_KEYS[i]!]; moved = true; }
    if (!(Math.abs(key[MOOD_KEYS.length]! - sat) < 1e-4)) { key[MOOD_KEYS.length] = sat; moved = true; }
    if (!(Math.abs(key[MOOD_KEYS.length + 1]! - stale) < 1e-4)) { key[MOOD_KEYS.length + 1] = stale; moved = true; }
    if (!moved) return;
    for (const [part, name] of [["lit", "uBandLit"], ["edge", "uBandEdge"], ["gold", "uBandGold"]] as const) {
      const c = suyariPigment(part, w, sat, stale);
      (this.uniforms.get(name)!.value as THREE.Vector3).set(toSrgb(c[0]), toSrgb(c[1]), toSrgb(c[2]));
    }
  }
  get paper(): THREE.Texture { return this.uniforms.get("uPaper")!.value as THREE.Texture; }
}

// ------------------------------------------------------------------------------------------------ paper (P1-03)

const PAPER_FRAG = /* glsl */ `
uniform sampler2D uPaper;
uniform float uPaperOn, uPaperTooth, uPaperNight, uPaperDpr;
// P2-C a tiled print's washi coordinates (origin x, y and scale; (0, 0, 1) is the screen)
uniform vec3 uPrintTile;
${WASHI_GLSL}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  // display-referred (inputColorSpace sRGB: EffectPass encodes before and decodes after); off under FSR (RCAS prints it)
  outputColor = vec4(uPaperOn > 0.5 ? wbWashi(inputColor.rgb, gl_FragCoord.xy * uPrintTile.z + uPrintTile.xy) : inputColor.rgb, inputColor.a);
}
`;

/**
 * P1-03 the kōzo washi after the anti-aliasing: appended to the FXAA EffectPass (PostChain.enableWoodblock), so FXAA
 * never smears the grain. sRGB in (EffectPass inserts the encode before it and the decode after it), SRC. uPaperOn is
 * flipped with the FSR RCAS paper by PostChain.syncScreenPass: exactly one of them prints, and toggling never recompiles.
 */
export class WoodblockPaperEffect extends Effect {
  constructor(paper: THREE.Texture) {
    super("HbWoodblockPaper", PAPER_FRAG, {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform>([
        ["uPaper", new THREE.Uniform(paper)],
        ["uPaperOn", new THREE.Uniform(1)],
        ["uPaperTooth", new THREE.Uniform(1)],
        ["uPaperNight", new THREE.Uniform(0)],
        ["uPaperDpr", new THREE.Uniform(1)],
        ["uPrintTile", new THREE.Uniform(new THREE.Vector3(0, 0, 1))],
      ]),
    });
    this.inputColorSpace = THREE.SRGBColorSpace;
  }

  setOn(on: boolean): void { this.uniforms.get("uPaperOn")!.value = on ? 1 : 0; }
  setTooth(v: number): void { this.uniforms.get("uPaperTooth")!.value = v; }
  setNight(v: number): void { this.uniforms.get("uPaperNight")!.value = v; }
  setDpr(v: number): void { this.uniforms.get("uPaperDpr")!.value = v; }
  /** P2-C the tiled print's washi coordinates (see WoodblockCompositePass.setPrintTile). */
  setPrintTile(ox: number, oy: number, scale: number): void {
    const ok = Number.isFinite(ox) && Number.isFinite(oy) && Number.isFinite(scale) && scale > 0;
    (this.uniforms.get("uPrintTile")!.value as THREE.Vector3).set(ok ? ox : 0, ok ? oy : 0, ok ? scale : 1);
  }
  get on(): boolean { return (this.uniforms.get("uPaperOn")!.value as number) > 0.5; }
  get tooth(): number { return this.uniforms.get("uPaperTooth")!.value as number; }
  get night(): number { return this.uniforms.get("uPaperNight")!.value as number; }
  get paper(): THREE.Texture { return this.uniforms.get("uPaper")!.value as THREE.Texture; }
}

export { WOODBLOCK_OBJECT_IDS };
