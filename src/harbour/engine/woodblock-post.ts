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
 *                           cream-gold catchlight inside gold-rim edges, and the
 *                           stale-data sumi fog flattened into bokashi planes (Pharos and the PSI beam stay clear).
 *                           Low (HB_LITE, no RT1): depth-curvature interior creases from the same five depth taps, and
 *                           no silhouette ink at the painted horizon (uHorizonDist).
 *   WoodblockFinishEffect   in the merged bloom pass: the hue-preserving woodblock softclip on scene-LINEAR light
 *                           (P0-05: exactly 1:1 on [0, 0.85] linear, smooth HDR shoulder above, replacing AgX + the 3D
 *                           LUT), then the display encode by hand and, display-referred after it, the
 *                           screen-locked tactile washi tooth (512² RG8, CSS pixels, ~8 %) and the static crisp cut-washi
 *                           suyari-gasumi at Atlas pitch (gold-leaf lips, an open sky notch over the sun), parting as the
 *                           camera descends.
 *
 * GTAO, god rays and tilt-shift live in the legacy main EffectPass, which is disabled in woodblock mode.
 */
import * as THREE from "three";
import { BlendFunction, Effect, Pass } from "postprocessing";
import { WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import { WOODBLOCK_KIND_FLAGS, WOODBLOCK_OBJECT_IDS, woodblockGlobals, WB_INK_GLSL } from "../world/shaders/woodblock";
import { PREPARATION_DEFINES, type TierPreparationScope } from "./types";
import type { HiddenKeylinePass } from "./hidden-keyline";
export { HiddenKeylinePass, KeylineSignals } from "./hidden-keyline";

// ------------------------------------------------------------------------------------------------ softclip

/** Knee of the woodblock softclip: values at or below pass through exactly. */
export const SOFTCLIP_KNEE = 0.85;

/** Scalar shoulder: identity on [0, knee], C¹ at the knee, asymptotic to 1. */
export function woodblockSoftclip(x: number, knee = SOFTCLIP_KNEE): number {
  if (x <= knee) return x;
  const r = 1 - knee, y = x - knee;
  return knee + r * (y / (y + r));
}

/** Hue-preserving: the max channel goes through the shoulder, the other channels keep their ratios to it. */
export function woodblockSoftclipRgb(c: readonly [number, number, number], knee = SOFTCLIP_KNEE): [number, number, number] {
  const m = Math.max(c[0], c[1], c[2]);
  if (m <= knee) return [c[0], c[1], c[2]];
  const k = woodblockSoftclip(m, knee) / m;
  return [c[0] * k, c[1] * k, c[2] * k];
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
  return c * (wbSoftclip(m) / m);
}
`;

// ------------------------------------------------------------------------------------------------ washi paper

export const WASHI_SIZE = 512;

/**
 * Tileable 512² RG8 washi: R = cellulose fibre tooth (fine kōzo harmonics + long fibres), G = laid/chain lines.
 * Deterministic and seamless across every edge so it can be sampled screen-locked with REPEAT wrapping. No coarse
 * macro octave (a 32 px blotch read as camouflage in the cerulean sky): the tooth is WASHI_OCTAVES of 16, 4 and 2 px
 * cells, the chain lines are faint (WASHI_CHAIN_GAIN), and both channels are recentred to a mean of exactly 0.5 so the
 * finish's (paper - 0.5) modulation carries no net darkening.
 */
export const WASHI_OCTAVES: readonly (readonly [cells: number, weight: number])[] = [[32, 0.12], [128, 0.38], [256, 0.5]];
export const WASHI_CHAIN_GAIN = 0.12;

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
  const chain = size / 8, laid = Math.max(1, size / 128);
  const R = new Float32Array(size * size), G = new Float32Array(size * size);
  let sumR = 0, sumG = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let tooth = 0;
    for (let o = 0; o < WASHI_OCTAVES.length; o++) tooth += WASHI_OCTAVES[o][1] * periodic(x, y, WASHI_OCTAVES[o][0], o + 1);
    const r = tooth * 0.8 + fibre[y * size + x] * 0.35;
    const ly = 0.5 + 0.5 * Math.cos(((y % laid) / laid) * Math.PI * 2);
    const cx = Math.max(0, 1 - Math.abs(((x % chain) / chain) - 0.5) * 2 * 24);
    const g = (0.35 + 0.35 * ly + WASHI_CHAIN_GAIN * cx) * (0.85 + 0.15 * periodic(x, y, 32, 4));
    R[y * size + x] = r; G[y * size + x] = g;
    sumR += r; sumG += g;
  }
  // recentre both channels on exactly 0.5 (the finish reads paper - 0.5): zero net bias, then quantise
  const n = size * size, offR = 0.5 - sumR / n, offG = 0.5 - sumG / n;
  for (let i = 0; i < n; i++) {
    out[i * 2] = Math.round(Math.min(1, Math.max(0, R[i] + offR)) * 255);
    out[i * 2 + 1] = Math.round(Math.min(1, Math.max(0, G[i] + offG)) * 255);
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
    this.cacheScene = null;
    this.cachedNodes.length = 0;
    this.cachedParents.length = 0;
    this.cachedChildCounts = new Uint32Array(0);
    this.renderables.length = 0;
  }
  override set mainCamera(camera: THREE.Camera) { this.worldCamera = camera; }

  /** Low tier: RT0 + depth only (true when the attachment layout changed). */
  setLite(lite: boolean): boolean {
    if (this.liteMode === lite) return false;
    this.liteMode = lite;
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
      let isMrt = true;
      if (Array.isArray(mat)) {
        for (let j = 0; j < mat.length; j++) {
          if (mat[j]?.userData?.wbMrt !== true) { isMrt = false; break; }
        }
      } else isMrt = mat.userData?.wbMrt === true;
      if (isMrt) mrt.push(o); else overlays.push(o);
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
    this.cachedNodes.length = 0;
    this.cachedParents.length = 0;
    this.cachedChildCounts = new Uint32Array(0);
    this.renderables.length = 0;
    this.cacheScene = null;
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

const COMPOSITE_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
in vec2 vUv;
uniform sampler2D uScene;
uniform highp sampler2D uDepth;
#ifndef HB_LITE
uniform sampler2D uInk;
#endif
uniform float uNear, uFar, uWbExposure, uStale, uNight, uInkStrength, uAizuriSat;
uniform vec3 uInkCol, uRimCol, uStaleCol, uSunView, uUpView;
#ifdef HB_LITE
// the painted horizon's horizontal distance (sky uHorizonDist); x, y = tan(half fov) × (aspect, 1), z = camera height
// above the sea (the land mask)
uniform float uHorizonDist;
uniform vec3 uLiteView;
#endif
${WB_INK_GLSL}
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
// RT1.a: bit 7 valid, bit 6 gold, bit 5 thin, bits 0-4 ink weight
vec4 wbFlags(float a) {
  float b = floor(a * 255.0 + 0.5);
  float valid = step(128.0, b); b -= 128.0 * valid;
  float gold = step(64.0, b); b -= 64.0 * gold;
  float thin = step(32.0, b); b -= 32.0 * thin;
  return vec4(valid, gold, thin, b / 31.0);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 hi = textureSize(uDepth, 0) - 1;
  vec3 col = wbScrub(texelFetch(uScene, p, 0).rgb);
  float dc = wbDist(p);
  // asymmetric 5-tap: ink only the NEAR side of a depth step (the occluder's own edge pixel)
  vec4 dn = vec4(wbDist(clamp(p + ivec2(-1, 0), ivec2(0), hi)), wbDist(clamp(p + ivec2(1, 0), ivec2(0), hi)),
                 wbDist(clamp(p + ivec2(0, -1), ivec2(0), hi)), wbDist(clamp(p + ivec2(0, 1), ivec2(0), hi)));
  vec4 rel = (dn - dc) / max(dc, 1.0);
  float far1 = max(max(rel.x, rel.y), max(rel.z, rel.w));
  float sil = dc < 1e5 ? smoothstep(0.012, 0.05, far1) : 0.0;
  // open space on both sides of one axis = a one-pixel thin element (rigging, needles, reeds)
  float both = max(min(rel.x, rel.y), min(rel.z, rel.w));
  float thinCut = smoothstep(0.004, 0.02, both);
  float inkW = 0.7, thin = 0.0, gold = 0.0, crease = 0.0, idEdge = 0.0, oid = 0.0;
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
  vec4 d2 = vec4(wbDist(clamp(p + ivec2(-2, 0), ivec2(0), hi)), wbDist(clamp(p + ivec2(2, 0), ivec2(0), hi)),
                 wbDist(clamp(p + ivec2(0, -2), ivec2(0), hi)), wbDist(clamp(p + ivec2(0, 2), ivec2(0), hi)));
  vec4 rel2 = (d2 - dc) / max(dc, 1.0);
  float sil2 = dc < 1e5 ? smoothstep(0.012, 0.05, max(max(rel2.x, rel2.y), max(rel2.z, rel2.w))) : 0.0;
  // open on both sides within 2 px: an element at most ~3 px thick keeps the single-pixel line (rigging never swells)
  float thin2 = smoothstep(0.004, 0.02, max(min(rel2.x, rel2.y), min(rel2.z, rel2.w)));
  float clearSky = smoothstep(0.50, 0.92, uAizuriSat);
  // variable-weight calligraphic keyblock (px): ${KEYLINE_PX.base} by default, swelling to ${KEYLINE_PX.max} on shadow undersides and
  // thinning to ${KEYLINE_PX.min} on sunlit crests, carved by a low-frequency brush pressure and the paper's tooth
  float weight = ${KEYLINE_PX.base.toFixed(2)}, sunFace = 0.0;
  float brush = 0.5 + 0.5 * sin(float(p.x) * 0.0123 + 1.7 * sin(float(p.y) * 0.0091)) * sin(float(p.y) * 0.0157 + 1.3 + 0.8 * sin(float(p.x) * 0.007));
  float tooth = fract(52.9829189 * fract(dot(vec2(p), vec2(0.06711056, 0.00583715))));
#ifndef HB_LITE
  vec4 c = texelFetch(uInk, p, 0);
  vec4 fc = wbFlags(c.a);
  if (fc.x > 0.5) {
    inkW = fc.w; gold = fc.y; thin = fc.z; oid = floor(c.b * 255.0 + 0.5);
    vec3 nc = wbOctDecode(c.rg);
    vec4 r1 = texelFetch(uInk, clamp(p + ivec2(1, 0), ivec2(0), hi), 0);
    vec4 r2 = texelFetch(uInk, clamp(p + ivec2(0, 1), ivec2(0), hi), 0);
    vec4 f1 = wbFlags(r1.a), f2 = wbFlags(r2.a);
    float near1 = 1.0 - smoothstep(0.01, 0.03, abs(rel.y)), near2 = 1.0 - smoothstep(0.01, 0.03, abs(rel.w));
    if (f1.x > 0.5) {
      crease = max(crease, near1 * smoothstep(${KEYLINE_CREASE.lo.toFixed(2)}, ${KEYLINE_CREASE.hi.toFixed(2)}, 1.0 - dot(nc, wbOctDecode(r1.rg))));
      idEdge = max(idEdge, near1 * step(0.5, abs(floor(r1.b * 255.0 + 0.5) - oid)));
    }
    if (f2.x > 0.5) {
      crease = max(crease, near2 * smoothstep(${KEYLINE_CREASE.lo.toFixed(2)}, ${KEYLINE_CREASE.hi.toFixed(2)}, 1.0 - dot(nc, wbOctDecode(r2.rg))));
      idEdge = max(idEdge, near2 * step(0.5, abs(floor(r2.b * 255.0 + 0.5) - oid)));
    }
    // terrain (ink weight ${WOODBLOCK_KIND_FLAGS.terrain.ink}) and thin foliage / ground cover: interior facet creases soften further
    float terrainInk = step(${KEYLINE_CREASE.terrainInk[0].toFixed(2)}, inkW) * (1.0 - step(${KEYLINE_CREASE.terrainInk[1].toFixed(2)}, inkW));
    crease *= mix(1.0, ${KEYLINE_CREASE.terrainK.toFixed(2)}, max(terrainInk, thin));
    sunFace = dot(nc, normalize(uSunView));
    float under = smoothstep(0.0, 0.7, -dot(nc, normalize(uUpView)));
    float lit = smoothstep(0.15, 0.75, sunFace) * clearSky * (1.0 - uNight);
    weight += 0.75 * under + 0.45 * (1.0 - smoothstep(-0.25, 0.25, sunFace)) - 0.62 * lit
      + 0.4 * (brush - 0.5) + 0.16 * (tooth - 0.5);
  }
#endif
  // distant ink tapers back to a crisp single pixel
  weight = mix(clamp(weight, ${KEYLINE_PX.min.toFixed(2)}, ${KEYLINE_PX.max.toFixed(2)}), 1.0, smoothstep(120.0, 520.0, dc));
  // thin/foliage pixels never box: their silhouette is the shape itself, not an outline around it
  float boxing = mix(1.0, 1.0 - thinCut, max(thin, step(0.5, thinCut)));
  float stroke = max(sil * min(weight, 1.0), sil2 * clamp(weight - 1.0, 0.0, 1.0) * (1.0 - thin2) * (1.0 - thin));
  // the outer ring: a stroke swollen past 2 px (to ${KEYLINE_PX.max} on shadow undersides) takes its fractional third pixel; an
  // element at most ~5 px thick (rigging, masts, needles) and every thin pixel keep their line
  if (weight > 2.0 && thin < 0.5) {
    vec4 d3 = vec4(wbDist(clamp(p + ivec2(-3, 0), ivec2(0), hi)), wbDist(clamp(p + ivec2(3, 0), ivec2(0), hi)),
                   wbDist(clamp(p + ivec2(0, -3), ivec2(0), hi)), wbDist(clamp(p + ivec2(0, 3), ivec2(0), hi)));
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
  float creaseFade = 1.0 - smoothstep(140.0, 480.0, dc);
#endif
  float edge = max(stroke * boxing, max(crease * 0.55 * creaseFade, idEdge * 0.85)) * inkW * uInkStrength;
  // sunlit gold-rim crests break the keyblock open into gilded paper where the brush lifts
  float breakOpen = gold * smoothstep(0.55, 0.85, sunFace) * clearSky * (1.0 - uNight) * smoothstep(0.55, 0.8, brush);
  vec3 ink = mix(uInkCol, uRimCol, breakOpen * 0.8) / max(uWbExposure, 1e-3);
  col = mix(col, ink, clamp(edge, 0.0, 1.0));
  // 1-px sun-facing catchlight just inside gold-rim silhouettes (2-px far taps that the 1-px ring missed)
#ifndef HB_LITE
  if (gold > 0.5 && sil < 0.5) {
    float sunCatch = smoothstep(0.1, 0.5, sunFace);
    col = mix(col, uRimCol / max(uWbExposure, 1e-3), sil2 * sunCatch * (1.0 - smoothstep(0.15, 0.7, uNight)) * clearSky * 0.85);
  }
#endif
  // stale data: sumi-grey fog flattened into bokashi planes; Pharos and the PSI beam stay legible
  if (uStale > 0.001) {
    float t = dc >= 1e5 ? 1.0 : clamp((dc - 60.0) / 900.0, 0.0, 1.0);
    float tq = (floor(t * 5.0) + smoothstep(0.4, 0.6, fract(t * 5.0))) * 0.2;
    float k = uStale * mix(0.25, 0.85, tq);
    k *= 1.0 - 0.85 * step(${WOODBLOCK_OBJECT_IDS.pharos - 0.5}, oid);
    k *= 1.0 - smoothstep(1.0, 2.5, dot(col, vec3(0.2126, 0.7152, 0.0722)) * uWbExposure);
    col = mix(col, uStaleCol / max(uWbExposure, 1e-3), k);
  }
  // exposure lands here (AgX is retired): woodblock writers divided their pigment by it, so they print exact
  gColor = vec4(col * uWbExposure, 1.0);
}
`;

const linear = (hex: string) => new THREE.Color(hex);

export class WoodblockCompositePass extends Pass implements TierPreparationScope {
  private readonly material: THREE.ShaderMaterial;
  private readonly cam: THREE.PerspectiveCamera;
  private preparationLite: boolean | null = null;
  private readonly sunTmp = new THREE.Vector3();
  private readonly upTmp = new THREE.Vector3();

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
        uStale: { value: 0 }, uNight: { value: 0 }, uInkStrength: { value: 1 },
        uAizuriSat: woodblockGlobals.uAizuriSat,
        uInkCol: { value: linear(WOODBLOCK_TOKENS.inkKeyline) },
        uRimCol: { value: linear(WOODBLOCK_TOKENS.paperRim) },
        uStaleCol: { value: linear(WOODBLOCK_TOKENS.staleFogDay) },
        uSunView: { value: new THREE.Vector3(0, 1, 0) },
        uUpView: { value: new THREE.Vector3(0, 1, 0) },
        uHorizonDist: { value: DEFAULT_HORIZON_DIST },
        uLiteView: { value: new THREE.Vector3(0.5, 0.5, 100) },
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

  /** Per frame: sun in view space, night, stale fog and the colour of its sumi at this hour (sea level: Low's land mask). */
  sync(sunWorld: THREE.Vector3, night: number, stale: number, staleNight: number, seaLevel = 0): void {
    const u = this.material.uniforms;
    u.uNear.value = this.cam.near; u.uFar.value = this.cam.far;
    // view rays for Low's land mask: projection scale (1 / P00, 1 / P11) and the eye's height above the sea
    const pm = this.cam.projectionMatrix.elements;
    (u.uLiteView.value as THREE.Vector3).set(1 / pm[0], 1 / pm[5], this.cam.matrixWorld.elements[13] - seaLevel);
    (u.uSunView.value as THREE.Vector3).copy(this.sunTmp.copy(sunWorld).transformDirection(this.cam.matrixWorldInverse));
    (u.uUpView.value as THREE.Vector3).copy(this.upTmp.set(0, 1, 0).transformDirection(this.cam.matrixWorldInverse));
    u.uNight.value = night;
    u.uStale.value = stale;
    (u.uStaleCol.value as THREE.Color).set(WOODBLOCK_TOKENS.staleFogDay).lerp(linear(WOODBLOCK_TOKENS.staleFogNight), staleNight);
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
/** Peak tactile washi tooth (kōzo fibre + laid lines) in warm highlights and midtones; softened at night. */
export const WASHI_TOOTH = 0.045;
export const WASHI_TOOTH_NIGHT = 0.35;
/** Pigment pooling in the washes (a darkening on the paper's low fibres) and the bound of the whole paper modulation. */
export const WASHI_POOL = 0.012;
export const WASHI_MOD_MAX = 0.05;

const FINISH_FRAG = /* glsl */ `
uniform sampler2D uPaper;
uniform float uDpr, uAtlasMix, uNight, uTooth;
uniform vec3 uBandLit, uBandEdge, uBandGold;
${WB_SOFTCLIP_GLSL}
float wbIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
// Static yamato-e suyari-gasumi: crisp woodblock-cut cloud scrolls hugging the top and bottom margins (and gentle
// side-corner tongues) at Atlas pitch. Lobes part toward the frame edges and withdraw as the camera descends to the
// Passage. The top band keeps an open sky notch across uv.x ${SUYARI_NOTCH[0].toFixed(2)}..${SUYARI_NOTCH[1].toFixed(2)}, so the sun disc and the twin peaks are never amputated.
// Returns the band coverage; tone is the stepped second-tone share, lip the gold-leaf lip, etch the inner scroll line.
float wbSuyari(vec2 uv, float k, float side, out float tone, out float lip, out float etch) {
  tone = 0.0; lip = 0.0; etch = 0.0;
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
  // three crisp woodblock-cut tiers, each with its own gentle swell along the margin (never a fog blur)
  float t1 = h * ${SUYARI_TIERS[0].toFixed(2)};
  float t2 = h * (${SUYARI_TIERS[1].toFixed(2)} + 0.06 * sin(uv.x * 9.0 + side * 2.0));
  float t3 = h * (${SUYARI_TIERS[2].toFixed(2)} + 0.05 * sin(uv.x * 13.0 + 1.3 + side));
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
  return outer;
}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  // P0-05: the shoulder acts on scene-linear light (1:1 to the ${SOFTCLIP_KNEE.toFixed(2)} linear knee the authored hexes assume), after the
  // bloom; then the press encodes by hand: washi tooth, suyari pigments (sRGB uniforms) and the dither stay display-referred
  vec3 c = sRGBTransferOETF(vec4(wbSoftclip3(inputColor.rgb), 1.0)).rgb;
  vec2 css = gl_FragCoord.xy / max(uDpr, 0.25);
  vec2 paper = texture(uPaper, css / ${WASHI_SIZE.toFixed(1)}).rg - 0.5;
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // silky kōzo washi: ~${(WASHI_TOOTH * 100).toFixed(1)} % fine fibre tooth + faint laid lines in warm highlights and midtones, a trace of
  // pigment pooling in the washes, the whole paper bounded to ±${Math.round(WASHI_MOD_MAX * 100)} %; deep shadows stay clean and the night
  // softens it to ${Math.round(WASHI_TOOTH_NIGHT * 100)} % so the velvet night stays deep
  float toothK = uTooth * mix(1.0, ${WASHI_TOOTH_NIGHT.toFixed(2)}, uNight);
  float paperLit = smoothstep(0.08, 0.35, y) * (1.0 - 0.35 * smoothstep(0.85, 1.0, y));
  float wash = smoothstep(0.06, 0.25, y) * (1.0 - smoothstep(0.45, 0.7, y));
  float paperMod = toothK * (paperLit * ${(WASHI_TOOTH * 1.6).toFixed(3)} * (paper.x + 0.4 * paper.y) - wash * ${WASHI_POOL.toFixed(3)} * smoothstep(0.05, 0.35, -paper.x));
  c *= 1.0 + clamp(paperMod, -${WASHI_MOD_MAX.toFixed(3)}, ${WASHI_MOD_MAX.toFixed(3)});
  float k = smoothstep(0.2, 0.55, uAtlasMix);
  float toneB, lipB, etchB, toneT, lipT, etchT;
  float bandB = wbSuyari(uv, k, 0.0, toneB, lipB, etchB), bandT = wbSuyari(uv, k, 1.0, toneT, lipT, etchT);
  float band = max(bandB, bandT);
  if (band > 0.0) {
    bool bottom = bandB >= bandT;
    float tone = bottom ? toneB : toneT, lip = bottom ? lipB : lipT, etch = bottom ? etchB : etchT;
    // stepped 2-tone warm parchment, its washi fibre, the gold-leaf lip and the etched scroll line
    vec3 cream = mix(uBandLit, uBandEdge, tone) * (0.96 + 0.08 * paper.x);
    cream = mix(cream, uBandGold * (0.92 + 0.16 * paper.x), lip * 0.85);
    cream = mix(cream, uBandEdge * 0.78, etch * 0.7);
    cream *= mix(1.0, 0.42, uNight);
    c = mix(c, cream, band * ${SUYARI_OPACITY.toFixed(2)});
  }
  float dither = wbIgn(gl_FragCoord.xy) + wbIgn(gl_FragCoord.xy + vec2(5.588, 7.31)) - 1.0;
  outputColor = vec4(c + dither / 255.0, inputColor.a);
}
`;

const srgbVec = (hex: string) => { const c = new THREE.Color(hex); c.convertLinearToSRGB(); return new THREE.Vector3(c.r, c.g, c.b); };

export class WoodblockFinishEffect extends Effect {
  constructor(paper: THREE.Texture) {
    super("HbWoodblockFinish", FINISH_FRAG, {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform>([
        ["uPaper", new THREE.Uniform(paper)],
        ["uDpr", new THREE.Uniform(1)],
        ["uAtlasMix", woodblockGlobals.uAtlasMix as THREE.Uniform],
        ["uNight", new THREE.Uniform(0)],
        ["uTooth", new THREE.Uniform(1)],
        ["uBandLit", new THREE.Uniform(srgbVec(SUYARI_CREAM.lit))],
        ["uBandEdge", new THREE.Uniform(srgbVec(SUYARI_CREAM.edge))],
        ["uBandGold", new THREE.Uniform(srgbVec(SUYARI_CREAM.gold))],
      ]),
    });
    // P0-05: linear in (no pre-encode: the softclip sees scene light), display out (the shader encodes after the
    // softclip, so paper, bands and dither act on printed values; EffectPass appends the decode back to linear). SRC: the
    // effect's output replaces the bloom composite whole, never a NORMAL mix across the Linear → sRGB change.
    this.inputColorSpace = THREE.LinearSRGBColorSpace;
    this.outputColorSpace = THREE.SRGBColorSpace;
  }

  setTooth(v: number): void { this.uniforms.get("uTooth")!.value = v; }
  setDpr(v: number): void { this.uniforms.get("uDpr")!.value = v; }
  setNight(v: number): void { this.uniforms.get("uNight")!.value = v; }
  get paper(): THREE.Texture { return this.uniforms.get("uPaper")!.value as THREE.Texture; }
}

export { WOODBLOCK_OBJECT_IDS };
