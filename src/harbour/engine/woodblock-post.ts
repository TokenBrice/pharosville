/**
 * Native Woodblock Renderer v1 — the press (v3 archipelago only; PostChain.enableWoodblock installs it).
 *
 *   WoodblockMRTPass        replaces the RenderPass: static depth prepass + the world into ONE 2-attachment target
 *                           (RT0 RGBA16F scene-linear colour, RT1 RGBA8 ink: octahedral view normal, object id, packed
 *                           ink weight / thin / gold-rim / valid, shared FloatType DepthTexture), then blits colour and
 *                           depth into the composer's input buffer so beam shafts and other scene-linear passes keep
 *                           working unchanged. Low tier (lite) allocates RT0 + depth only.
 *                           Right after that blit (exact opaque depth bound, before Pass B transparents) the optional
 *                           HiddenKeylinePass prints dashed ink / gold silhouettes of tracked targets hidden by crags.
 *   WoodblockCompositePass  after the scene-linear passes and the NaN scrub: Prussian-ink keylines from an
 *                           asymmetric 5-tap depth silhouette + RT1 normal creases + object-id edges (thin/foliage
 *                           pixels never box), a 1-px sun-facing cream-gold catchlight inside gold-rim edges, and the
 *                           stale-data sumi fog flattened into bokashi planes (Pharos and the PSI beam stay clear).
 *   WoodblockFinishEffect   in the merged bloom pass (display-referred): the hue-preserving woodblock softclip
 *                           (exactly 1:1 on [0, 0.85], smooth HDR shoulder above, replacing AgX + the 3D LUT), the
 *                           screen-locked washi tooth (512² RG8, CSS pixels) and the static translucent cream-washi
 *                           suyari-gasumi at Atlas pitch (an open sky notch over the sun), parting as the camera descends.
 *
 * GTAO, god rays and tilt-shift live in the legacy main EffectPass, which is disabled in woodblock mode.
 */
import * as THREE from "three";
import { Effect, Pass } from "postprocessing";
import { WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import { WOODBLOCK_OBJECT_IDS, woodblockGlobals, WB_INK_GLSL } from "../world/shaders/woodblock";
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
 * Tileable 512² RG8 washi: R = cellulose fibre tooth (periodic value noise + long fibres), G = laid/chain lines.
 * Deterministic and seamless across every edge so it can be sampled screen-locked with REPEAT wrapping.
 */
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
  const chain = size / 8, laid = size / 128;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const tooth = 0.55 * periodic(x, y, 64, 1) + 0.3 * periodic(x, y, 16, 2) + 0.15 * periodic(x, y, 128, 3);
    const r = Math.min(1, Math.max(0, tooth * 0.8 + fibre[y * size + x] * 0.35));
    const ly = 0.5 + 0.5 * Math.cos(((y % laid) / laid) * Math.PI * 2);
    const cx = Math.max(0, 1 - Math.abs(((x % chain) / chain) - 0.5) * 2 * 24);
    const g = Math.min(1, 0.35 + 0.35 * ly + 0.3 * cx) * (0.85 + 0.15 * periodic(x, y, 32, 4));
    out[(y * size + x) * 2] = Math.round(r * 255);
    out[(y * size + x) * 2 + 1] = Math.round(g * 255);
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

export interface DepthPrepassLike { render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget): void }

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

export class WoodblockMRTPass extends Pass {
  private targetRT: THREE.WebGLRenderTarget;
  private liteMode = false;
  private readonly blit: THREE.ShaderMaterial;
  private readonly clearTmp = new THREE.Color();
  private readonly mrtObjs: THREE.Object3D[] = [];
  private readonly overlayObjs: THREE.Object3D[] = [];
  private worldScene: THREE.Scene;
  private worldCamera: THREE.Camera;
  /** Dashed hidden-line keylines, drawn against the blitted opaque depth (PostChain.enableWoodblock installs it). */
  keyline: { pass: HiddenKeylinePass; signals: THREE.Scene } | null = null;

  constructor(scene: THREE.Scene, camera: THREE.Camera, private readonly prepass: DepthPrepassLike | null = null) {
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

  override set mainScene(scene: THREE.Scene) { this.worldScene = scene; }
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

  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget | null): void {
    if (inputBuffer && (inputBuffer.width !== this.targetRT.width || inputBuffer.height !== this.targetRT.height)) {
      this.setSize(inputBuffer.width, inputBuffer.height);
    }
    const target = this.targetRT;
    renderer.getClearColor(this.clearTmp);
    const clearAlpha = renderer.getClearAlpha(), autoClear = renderer.autoClear, shadows = renderer.shadowMap.enabled;
    // RT1 clears to 0: "no ink, invalid" for any pixel no woodblock writer covers
    renderer.setClearColor(0x000000, 0);
    const mrt = this.mrtObjs, overlays = this.overlayObjs;
    mrt.length = 0; overlays.length = 0;
    const split = !this.liteMode;
    const walk = (o: THREE.Object3D) => {
      if (!o.visible) return;
      const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (mat && ((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite)) {
        const isMrt = Array.isArray(mat) ? mat.every((m) => m.userData?.wbMrt === true) : mat.userData?.wbMrt === true;
        if (isMrt) mrt.push(o); else overlays.push(o);
      }
      const ch = o.children;
      for (let i = 0; i < ch.length; i++) walk(ch[i]);
    };
    const partition = () => {
      mrt.length = 0; overlays.length = 0;
      walk(this.worldScene);
      for (let i = 0; i < overlays.length; i++) overlays[i].visible = false;
    };
    const origBeforeRender = this.worldScene.onBeforeRender;
    try {
      // Pass A: render woodblock MRT writers into RT0 + RT1 + depth (lite mode renders whole scene into RT0 + depth).
      // Skip legacy single-output static depth prepass on 2-attachment MRT FBO to avoid WebGL2 draw-buffer mismatches.
      if (split) {
        partition();
        // SunRig.finalize() runs inside scene.onBeforeRender and may flip single-output overlays (e.g. ContactShadows)
        // visible right before Three.js builds render lists. Re-partition immediately after so they wait for Pass B.
        this.worldScene.onBeforeRender = (...args) => {
          for (let i = 0; i < overlays.length; i++) overlays[i].visible = true;
          origBeforeRender.apply(this.worldScene, args);
          partition();
        };
        renderer.setRenderTarget(target);
        renderer.clear(true, true, false);
      } else if (this.prepass) {
        this.prepass.render(renderer, target);
      } else {
        renderer.setRenderTarget(target);
        renderer.clear(true, true, false);
      }
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      renderer.render(this.worldScene, this.worldCamera);
      if (split) this.worldScene.onBeforeRender = origBeforeRender;
      // Blit RT0 + exact scene depth into the single-attachment composer inputBuffer.
      renderer.setRenderTarget(this.renderToScreen ? null : inputBuffer);
      renderer.render(this.scene, this.camera);
      renderer.shadowMap.enabled = false;
      // Hidden-line keylines: the input buffer holds the exact opaque depth now, before any transparent overlay.
      this.keyline?.pass.render(renderer, this.worldCamera, this.keyline.signals);
      // Pass B: render single-output overlays / FX (fire, beam, lantern glows, wakes, contact shadows) against blitted depth.
      if (split && overlays.length > 0) {
        for (let i = 0; i < overlays.length; i++) overlays[i].visible = true;
        for (let i = 0; i < mrt.length; i++) mrt[i].visible = false;
        renderer.setRenderTarget(this.renderToScreen ? null : inputBuffer);
        renderer.render(this.worldScene, this.worldCamera);
      }
    } finally {
      this.worldScene.onBeforeRender = origBeforeRender;
      for (let i = 0; i < overlays.length; i++) overlays[i].visible = true;
      for (let i = 0; i < mrt.length; i++) mrt[i].visible = true;
      mrt.length = 0; overlays.length = 0;
      renderer.autoClear = autoClear;
      renderer.shadowMap.enabled = shadows;
      renderer.setClearColor(this.clearTmp, clearAlpha);
    }
  }

  override dispose(): void {
    this.targetRT.dispose();
    this.targetRT.depthTexture?.dispose();
    this.blit.dispose();
    super.dispose();
  }
}

// ------------------------------------------------------------------------------------------------ composite

const COMPOSITE_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
in vec2 vUv;
uniform sampler2D uScene;
uniform highp sampler2D uDepth;
#ifndef HB_LITE
uniform sampler2D uInk;
#endif
uniform float uNear, uFar, uWbExposure, uStale, uNight, uInkStrength, uAizuriSat;
uniform vec3 uInkCol, uRimCol, uStaleCol, uSunView;
${WB_INK_GLSL}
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
  vec3 col = texelFetch(uScene, p, 0).rgb;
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
      crease = max(crease, near1 * smoothstep(0.42, 0.76, 1.0 - dot(nc, wbOctDecode(r1.rg))));
      idEdge = max(idEdge, near1 * step(0.5, abs(floor(r1.b * 255.0 + 0.5) - oid)));
    }
    if (f2.x > 0.5) {
      crease = max(crease, near2 * smoothstep(0.42, 0.76, 1.0 - dot(nc, wbOctDecode(r2.rg))));
      idEdge = max(idEdge, near2 * step(0.5, abs(floor(r2.b * 255.0 + 0.5) - oid)));
    }
  }
#endif
  // thin/foliage pixels never box: their silhouette is the shape itself, not an outline around it
  float boxing = mix(1.0, 1.0 - thinCut, max(thin, step(0.5, thinCut)));
  // aerial ink taper: interior normal creases read crisply up close without drowning distant dense architecture
  float creaseFade = 1.0 - smoothstep(140.0, 480.0, dc);
  float edge = max(sil * boxing, max(crease * 0.55 * creaseFade, idEdge * 0.85)) * inkW * uInkStrength;
  vec3 ink = uInkCol / max(uWbExposure, 1e-3);
  col = mix(col, ink, clamp(edge, 0.0, 1.0));
  // 1-px sun-facing catchlight just inside gold-rim silhouettes (2-px far taps that the 1-px ring missed)
#ifndef HB_LITE
  if (gold > 0.5 && sil < 0.5) {
    vec4 d2 = vec4(wbDist(clamp(p + ivec2(-2, 0), ivec2(0), hi)), wbDist(clamp(p + ivec2(2, 0), ivec2(0), hi)),
                   wbDist(clamp(p + ivec2(0, -2), ivec2(0), hi)), wbDist(clamp(p + ivec2(0, 2), ivec2(0), hi)));
    vec4 rel2 = (d2 - dc) / max(dc, 1.0);
    float sil2 = smoothstep(0.012, 0.05, max(max(rel2.x, rel2.y), max(rel2.z, rel2.w)));
    float sunFace = smoothstep(0.1, 0.5, dot(wbOctDecode(c.rg), normalize(uSunView)));
    float clearSky = smoothstep(0.50, 0.92, uAizuriSat);
    col = mix(col, uRimCol / max(uWbExposure, 1e-3), sil2 * sunFace * (1.0 - 0.6 * uNight) * clearSky * 0.85);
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

export class WoodblockCompositePass extends Pass {
  private readonly material: THREE.ShaderMaterial;
  private readonly cam: THREE.PerspectiveCamera;
  private readonly sunTmp = new THREE.Vector3();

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
      },
      defines: {},
      depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
    });
    this.fullscreenMaterial = this.material;
  }

  get uniforms(): Record<string, THREE.IUniform> { return this.material.uniforms; }
  get lite(): boolean { return "HB_LITE" in (this.material.defines ?? {}); }

  /** Low tier: depth-only silhouettes (no RT1). */
  setLite(lite: boolean): void {
    if (this.lite === lite) return;
    const d = { ...this.material.defines };
    if (lite) d.HB_LITE = ""; else delete d.HB_LITE;
    this.material.defines = d;
    this.material.needsUpdate = true;
  }

  /** Per frame: sun in view space, night, stale fog and the colour of its sumi at this hour. */
  sync(sunWorld: THREE.Vector3, night: number, stale: number, staleNight: number): void {
    const u = this.material.uniforms;
    u.uNear.value = this.cam.near; u.uFar.value = this.cam.far;
    (u.uSunView.value as THREE.Vector3).copy(this.sunTmp.copy(sunWorld).transformDirection(this.cam.matrixWorldInverse));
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

/** Suyari-gasumi pigments: warm parchment washi body and its gold-dust scrolled lip (sRGB). */
export const SUYARI_CREAM = { lit: "#f2e2bc", edge: "#e3cb98" } as const;
/**
 * The ribbons are woodblock-cut, not fogged: each tier's edge feathers over SUYARI_FEATHER (+ one pixel of AA), in
 * three layered tiers (share of the band's height) whose coverage steps add up to an opaque body at the margin.
 */
export const SUYARI_FEATHER = 0.0055;
export const SUYARI_TIERS = [1, 0.7, 0.42] as const;
export const SUYARI_TIER_STEPS = [0.78, 0.14, 0.08] as const;
/** Peak suyari-gasumi opacity: translucent mist, never an opaque curtain. */
export const SUYARI_OPACITY = 0.82;
/** The top band's open sky notch (uv.x): the sun disc and the twin peaks always show through. */
export const SUYARI_NOTCH = [0.35, 0.68] as const;

const FINISH_FRAG = /* glsl */ `
uniform sampler2D uPaper;
uniform float uDpr, uAtlasMix, uNight, uTooth;
uniform vec3 uBandLit, uBandEdge;
${WB_SOFTCLIP_GLSL}
float wbIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
// Static suyari-gasumi: woodblock-cut layered parchment mist ribbons hugging the top and bottom margins at Atlas pitch.
// Lobes part toward the frame edges and withdraw as the camera descends to the Passage. The top band keeps an open
// sky notch across uv.x ${SUYARI_NOTCH[0].toFixed(2)}..${SUYARI_NOTCH[1].toFixed(2)}, so the sun disc and the twin peaks are never amputated.
// Returns the band coverage; lip is the gold-dust edge share (1 on a tier's cut lip and its scroll line, 0 in the body).
float wbSuyari(vec2 uv, float k, float side, out float lip) {
  lip = 0.0;
  if (k <= 0.0) return 0.0;
  float part = 1.0 - k;
  // Smooth layered woodblock cloud envelope (polynomial smin-free weighted sum + soft tongues, no harsh cusps or dark holes)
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
    // smooth maximum avoids sharp V-cusps between adjacent mist tongues
    float sm = max(0.018 - abs(h - cand), 0.0) / 0.018;
    h = max(h, cand) + sm * sm * 0.018 * 0.25;
  }
  h = (h + 0.026) * k;
  if (side > 0.5) {
    float notch = smoothstep(${(SUYARI_NOTCH[0] - 0.07).toFixed(2)}, ${(SUYARI_NOTCH[0] + 0.01).toFixed(2)}, uv.x)
      * (1.0 - smoothstep(${(SUYARI_NOTCH[1] - 0.01).toFixed(2)}, ${(SUYARI_NOTCH[1] + 0.07).toFixed(2)}, uv.x));
    h *= 1.0 - 0.96 * notch;
  }
  float y = side > 0.5 ? 1.0 - uv.y : uv.y;
  float aa = fwidth(y) * 1.5;
  // three crisp woodblock-cut ribbons, layered, each with its own gentle swell along the margin (never a fog blur)
  float feather = ${SUYARI_FEATHER.toFixed(4)} + aa;
  float t1 = h * ${SUYARI_TIERS[0].toFixed(2)};
  float t2 = h * (${SUYARI_TIERS[1].toFixed(2)} + 0.06 * sin(uv.x * 9.0 + side * 2.0));
  float t3 = h * (${SUYARI_TIERS[2].toFixed(2)} + 0.05 * sin(uv.x * 13.0 + 1.3 + side));
  float outer = 1.0 - smoothstep(t1 - feather, t1 + aa, y);
  float mid = 1.0 - smoothstep(t2 - feather, t2 + aa, y);
  float inner = 1.0 - smoothstep(t3 - feather, t3 + aa, y);
  // stepped coverage that only ever grows toward the margin (never a dark sea hole through the paper mist)
  float body = clamp(outer * ${SUYARI_TIER_STEPS[0].toFixed(2)} + mid * ${SUYARI_TIER_STEPS[1].toFixed(2)} + inner * ${SUYARI_TIER_STEPS[2].toFixed(2)}, 0.0, 1.0);
  // gold dust gathers on each tier's cut lip; one fine scroll line is etched under the outer lip
  float w = 0.01 + aa;
  float lip1 = outer * smoothstep(t1 - w - aa, t1 - w + aa, y);
  float lip2 = mid * smoothstep(t2 - w - aa, t2 - w + aa, y);
  float lip3 = inner * smoothstep(t3 - w - aa, t3 - w + aa, y);
  float scroll = (1.0 - smoothstep(0.35 * aa, aa, abs(y - (t1 - 0.024)))) * step(0.04, t1) * outer;
  lip = clamp(max(max(lip1, lip2), lip3) + 0.6 * scroll, 0.0, 1.0);
  return body;
}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = wbSoftclip3(inputColor.rgb);
  vec2 css = gl_FragCoord.xy / max(uDpr, 0.25);
  vec2 paper = texture(uPaper, css / ${WASHI_SIZE.toFixed(1)}).rg - 0.5;
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float mid = smoothstep(0.06, 0.3, y) * (1.0 - smoothstep(0.6, 0.95, y));
  c += uTooth * (1.0 - 0.6 * uNight) * (mid * (0.045 * paper.x + 0.02 * paper.y) - c * 0.018 * max(paper.y, 0.0));
  float k = smoothstep(0.2, 0.55, uAtlasMix);
  float lipB, lipT;
  float bandB = wbSuyari(uv, k, 0.0, lipB), bandT = wbSuyari(uv, k, 1.0, lipT);
  float band = max(bandB, bandT);
  if (band > 0.0) {
    float lip = bandB >= bandT ? lipB : lipT;
    // warm washi parchment, gold dust gathering on the cut lips and the scroll line
    vec3 cream = mix(uBandLit, uBandEdge, lip) * (0.95 + 0.1 * paper.x) * mix(1.0, 0.42, uNight);
    cream = mix(cream, uBandEdge * 1.06, step(0.34, paper.x) * lip * 0.35);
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
      uniforms: new Map<string, THREE.Uniform>([
        ["uPaper", new THREE.Uniform(paper)],
        ["uDpr", new THREE.Uniform(1)],
        ["uAtlasMix", woodblockGlobals.uAtlasMix as THREE.Uniform],
        ["uNight", new THREE.Uniform(0)],
        ["uTooth", new THREE.Uniform(1)],
        ["uBandLit", new THREE.Uniform(srgbVec(SUYARI_CREAM.lit))],
        ["uBandEdge", new THREE.Uniform(srgbVec(SUYARI_CREAM.edge))],
      ]),
    });
    // display-referred, like the legacy ink/dither: softclip, paper and bands act on the printed values
    this.inputColorSpace = THREE.SRGBColorSpace;
  }

  setTooth(v: number): void { this.uniforms.get("uTooth")!.value = v; }
  setDpr(v: number): void { this.uniforms.get("uDpr")!.value = v; }
  setNight(v: number): void { this.uniforms.get("uNight")!.value = v; }
  get paper(): THREE.Texture { return this.uniforms.get("uPaper")!.value as THREE.Texture; }
}

export { WOODBLOCK_OBJECT_IDS };
