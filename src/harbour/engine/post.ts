import { SCRUB_FRAG } from "./shaders/scrub";
export { SCRUB_FRAG } from "./shaders/scrub";
import type { Fsr1Pass } from "./shaders/fsr1";
import * as THREE from "three";
import {
  BlendFunction, BloomEffect, type Effect, EffectComposer, EffectPass, KernelSize, type MipmapBlurPass, Pass, RenderPass, FXAAEffect,
  TiltShiftEffect, ToneMappingEffect, ToneMappingMode, VignetteEffect,
} from "postprocessing";
import type { CameraRig } from "./camera-rig";
import type { TimeOfDay } from "./time-of-day";
import type { QualitySettings } from "./quality";
import type { EngineContext, PreparationEntry, PreparationService } from "./types";
import type { SkyService } from "../sky/sky-system";
import type { WorldUniforms } from "./uniforms";
import { abortable } from "./transport";
import { isPreparationAbort } from "./prepare";
import { StaticDepthPass } from "../world/depth-prepass";
import { getHarbourMaterials } from "../world/materials";
import { detailForQuality, WB_FINISHED_BEACON, woodblockAtlasMix, woodblockGlobals } from "../world/shaders/woodblock";
import type { WoodblockCompositePass, WoodblockFinishEffect, WoodblockMRTPass, WoodblockPaperEffect } from "./woodblock-post";
import { WASHI_TIER_TOOTH } from "./shaders/washi";
import type { HiddenKeylinePass, KeylineSignals, KeylineSources, KeylineTargets } from "./hidden-keyline";

/** The lazily imported woodblock press (engine/woodblock-post.ts); v2 harbours never load it. */
export type WoodblockPostModule = typeof import("./woodblock-post");

/** Native Woodblock Renderer v1 passes, installed by PostChain.enableWoodblock (v3 archipelago only). */
export interface WoodblockPostPipeline {
  readonly mrt: WoodblockMRTPass;
  readonly composite: WoodblockCompositePass;
  readonly finish: WoodblockFinishEffect;
  /** P1-03: the washi after FXAA, appended to the shared FXAA pass (off under FSR: the RCAS pass prints it instead). */
  readonly paperFx: WoodblockPaperEffect;
  /** bloom + finish: replaces the legacy GTAO/god-rays/tilt/AgX/LUT/vignette/ink main pass. */
  readonly main: EffectPass;
  readonly paper: THREE.Texture;
  /** Dashed hidden-line keylines of occluded tracked targets (drawn inside the MRT pass). */
  readonly keyline: HiddenKeylinePass;
  readonly signals: KeylineSignals;
}

export interface PostPreparation {
  entries: PreparationEntry[];
  dispose(): void;
}

/**
 * The WebGL2 post chain (NaN scrub, one merged EffectPass + FXAA):
 *   scrub → tilt-shift → bloom → AgX → vignette → FXAA.
 * On v3 the woodblock press replaces RenderPass/Main with the MRT press and bloom + finish, and the composite scrubs its
 * own scene fetch (P0-03): this pass stays in the list, disabled and never compiled, as the scene-linear insertion anchor.
 */
export class NanScrubPass extends Pass {
  private readonly mat: THREE.ShaderMaterial;
  constructor() {
    super("NanScrubPass");
    this.mat = new THREE.ShaderMaterial({
      name: "hb_post_scrub", uniforms: { inputBuffer: { value: null } },
      vertexShader: "varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }",
      fragmentShader: SCRUB_FRAG, blending: THREE.NoBlending, depthWrite: false, depthTest: false, toneMapped: false,
    });
    this.fullscreenMaterial = this.mat;
  }

  render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget, outputBuffer: THREE.WebGLRenderTarget): void {
    this.mat.uniforms.inputBuffer.value = inputBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void { this.mat.dispose(); super.dispose(); }
}

/**
 * postprocessing's levels setter calls Pass.dispose(), evicting the still-live down/up materials.
 * This narrow adapter mirrors its mip construction, but releases targets only. Keep in sync with the
 * pinned MipmapBlurPass implementation; sizes, formats, names and blur materials are unchanged.
 */
function setBloomLevels(pass: MipmapBlurPass, levels: number): void {
  if (pass.levels === levels) return;
  const mip = pass as MipmapBlurPass & {
    renderTarget: THREE.WebGLRenderTarget;
    downsamplingMipmaps: THREE.WebGLRenderTarget[];
    upsamplingMipmaps: THREE.WebGLRenderTarget[];
    resolution: THREE.Vector2;
  };
  for (const target of mip.downsamplingMipmaps) target.dispose();
  for (const target of mip.upsamplingMipmaps) target.dispose();
  mip.downsamplingMipmaps.length = 0;
  mip.upsamplingMipmaps.length = 0;
  for (let i = 0; i < levels; i++) {
    const target = mip.renderTarget.clone();
    target.texture.name = `Downsampling.Mipmap${i}`;
    mip.downsamplingMipmaps.push(target);
  }
  mip.upsamplingMipmaps.push(mip.renderTarget);
  for (let i = 1; i < levels - 1; i++) {
    const target = mip.renderTarget.clone();
    target.texture.name = `Upsampling.Mipmap${i}`;
    mip.upsamplingMipmaps.push(target);
  }
  mip.setSize(mip.resolution.x, mip.resolution.y);
}

/**
 * P1-12 the woodblock press's beacon-only bloom (frozen with the night ladder: WB_FINISHED_BEACON is measured through
 * it). BlendFunction.ADD (postprocessing@6.39.5's default SCREEN, dst + src - min(dst·src, 1), SUBTRACTS from an HDR
 * dst > 1, i.e. from the beacon core itself); a fixed exposed-linear luminance threshold of 0.90, which only the beacon
 * core, the sun disc and lightning cross (every night lamp rung sits under 0.32 B ≈ 0.27: zero lamp bloom); and fewer
 * mips (6 High / 5 Medium / 5 Low, against the legacy 8 / 7 / 6), a tighter halo that also trims Medium's bloom cost.
 * The per-frame time-of-day intensity is unchanged, and none of this depends on the tier but the levels.
 */
export const WB_BLOOM = {
  blend: BlendFunction.ADD,
  threshold: 0.9,
  levels: { high: 6, medium: 5, low: 5 } as Readonly<Record<QualitySettings["tier"], number>>,
} as const;

/** The dependency scales only Bloom.Target; its luminance and mip sources need explicit sizes. */
export class HarbourBloomEffect extends BloomEffect {
  private lite = false;

  setLite(lite: boolean): void {
    if (this.lite === lite) return;
    this.lite = lite;
    this.setSize(this.resolution.baseWidth, this.resolution.baseHeight);
  }

  override setSize(width: number, height: number): void {
    super.setSize(width, height);
    if (this.lite) {
      const w = Math.max(1, Math.round(width * 0.5)), h = Math.max(1, Math.round(height * 0.5));
      this.luminancePass.setSize(w, h);
      this.mipmapBlurPass.setSize(w, h);
    }
  }
}

/** E08: NDC margin kept sharp beyond the lantern and the docked rows; the soft zone's opacity cap. */
export const TILT_MARGIN = 0.05;
export const TILT_OPACITY = 0.35;
const bandDir = new THREE.Vector3(), bandP = new THREE.Vector3();

/**
 * E08 overview focus (O2-I13, O1-I10): the tilt-shift's sharp band, NDC y (−1 bottom … 1 top), spanning the Pharos
 * lantern and the docked rows' screen extent plus TILT_MARGIN. The rows lie on one level, so their screen extremes
 * are the rows nearest and farthest along the view's ground direction: two projections whatever the pan or zoom.
 * Writes out.lo/out.hi; false when a projection is not finite (the caller keeps its previous band).
 */
export function tiltBand(camera: THREE.Camera, lantern: THREE.Vector3, dock: readonly THREE.Vector3[], out: { lo: number; hi: number }): boolean {
  const f = camera.getWorldDirection(bandDir), c = camera.position;
  let near = lantern, far = lantern, sMin = Infinity, sMax = -Infinity;
  for (const p of dock) {
    const s = (p.x - c.x) * f.x + (p.z - c.z) * f.z;
    if (s < sMin) { sMin = s; near = p; }
    if (s > sMax) { sMax = s; far = p; }
  }
  const yl = bandP.copy(lantern).project(camera).y, yn = bandP.copy(near).project(camera).y, yf = bandP.copy(far).project(camera).y;
  const lo = Math.min(yl, yn, yf) - TILT_MARGIN, hi = Math.max(yl, yn, yf) + TILT_MARGIN;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
  out.lo = lo; out.hi = hi;
  return true;
}

export class PostChain {
  readonly bloom: HarbourBloomEffect;
  readonly toneMapping: ToneMappingEffect;
  readonly tiltShift: TiltShiftEffect;
  readonly vignette: VignetteEffect;
  private readonly scrub = new NanScrubPass();
  private readonly main: EffectPass;
  private readonly fxaaPass: EffectPass;
  private fsrPass: Fsr1Pass | null = null;
  private fsrLoad: Promise<boolean> | null = null;
  private fsrReady = false;
  private fsrActive = false;
  /** The composer's render-resolution DPR while FSR scales it to the display DPR (0 when FSR is off). */
  private renderDpr = 0;
  /** The display DPR FSR upscales to (the RCAS washi's CSS-pixel scale). */
  private displayDpr = 1;
  private fsrPrepRegistered = false;
  private fsrBatch: { dispose(): void } | null = null;
  private sealed = false;
  private worldPrepared = false;
  private disposed = false;
  private readonly unregFsrPrep: Array<() => void> = [];
  private preparation?: PreparationService;
  private tier: QualitySettings["tier"] | undefined;
  private depthPrepass?: StaticDepthPass;
  /** Camera distances where tilt-shift starts / reaches full strength (set from the layout presets). */
  tiltNear = 260;
  tiltFar = 700;
  /** Decision A3: opt-in overview tilt-shift, OFF by default (`?tilt=1` or runtime toggle). */
  tiltShiftEnabled = typeof location !== "undefined" && new URLSearchParams(location.search).get("tilt") === "1";
  /**
   * The focal subject (01-A6): the Pharos' foot and lantern (world), set by the layout system. The tilt-shift band
   * centres on the tower's screen height, so the miniature's sharp row is the lighthouse, not the sky above it.
   */
  tiltFocus: [THREE.Vector3, THREE.Vector3] | null = null;
  /** E08: the docked rows in the inner harbour (world, set by the layout system); with the lantern they bound the sharp band. */
  tiltDock: THREE.Vector3[] = [];
  private readonly cam: THREE.PerspectiveCamera;
  private readonly focusV = new THREE.Vector3();
  private readonly band = { lo: 0, hi: 0 };
  private readonly worldScene: THREE.Scene;
  private wb: WoodblockPostPipeline | null = null;
  private wbCtx: EngineContext | null = null;
  /** Legacy scene-linear passes the woodblock composite supersedes (the stale sea-smoke bank). */
  private wbSuperseded: Pass[] = [];
  /**
   * The hovered and selected ship ids, written by the UI store every frame; the woodblock press keylines them
   * (gold for the selection, ink for hover) whenever a crag or the arch hides them. Unused on v1/v2 harbours.
   */
  readonly keylineTargets: KeylineTargets = { selected: null, hovered: null };
  private readonly keylineSrc: KeylineSources;

  constructor(readonly renderer: THREE.WebGLRenderer, readonly composer: EffectComposer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.cam = camera;
    this.worldScene = scene;
    this.keylineSrc = { camera };
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(this.scrub);
    this.tiltShift = new TiltShiftEffect({ focusArea: 0.6, feather: 0.38, offset: 0.06, kernelSize: KernelSize.MEDIUM, resolutionScale: 0.5 });
    this.tiltShift.blendMode.opacity.value = 0;
    this.bloom = new HarbourBloomEffect({ intensity: 0.6, luminanceThreshold: 1.3, luminanceSmoothing: 0.30, mipmapBlur: true, radius: 0.68, levels: 8 });
    this.toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.AGX });
    this.vignette = new VignetteEffect({ offset: 0.30, darkness: 0.36 });
    // the tilt-shift blur pass runs even at opacity 0: skip it while the effect is faded out (heart/close)
    const tiltUpdate = this.tiltShift.update.bind(this.tiltShift);
    this.tiltShift.update = (r, input, dt) => { if (this.tiltShift.blendMode.opacity.value > 0.002) tiltUpdate(r, input, dt); };
    this.main = new EffectPass(camera, this.tiltShift, this.bloom, this.toneMapping, this.vignette);
    composer.addPass(this.main);
    this.fxaaPass = new EffectPass(camera, new FXAAEffect());
    composer.addPass(this.fxaaPass);
    // Explicit renderToScreen ownership prevents late addPass() calls from handing screen output to an inert FSR pass.
    composer.autoRenderToScreen = false;
    this.fxaaPass.renderToScreen = true;
  }

  /** Inserts a scene-linear effect pass (e.g. BeamPass) strictly before NanScrubPass and Main (Bloom/AgX/LUT). */
  insertBeforeMain(pass: Pass): void {
    const passes = this.composer.passes as Pass[];
    const scrubIdx = passes.indexOf(this.scrub);
    const mainIdx = passes.indexOf(this.main);
    const anchor = mainIdx >= 0 ? (scrubIdx >= 0 && scrubIdx < mainIdx ? scrubIdx : mainIdx) : Math.max(1, passes.length - 1);
    this.composer.addPass(pass, Math.max(1, anchor));
    pass.renderToScreen = false;
    this.syncScreenPass();
  }

  private syncScreenPass(): void {
    this.fxaaPass.renderToScreen = !this.fsrActive;
    if (this.fsrPass) {
      this.fsrPass.enabled = this.fsrActive;
      this.fsrPass.renderToScreen = this.fsrActive;
    }
    // P1-03: the washi prints exactly once, flipped with the screen pass (uniforms only, never a recompile): the FXAA
    // pass's paper effect at native DPR, the RCAS pass at display resolution under FSR
    this.wb?.paperFx.setOn(!this.fsrActive);
    this.syncFsrPaper();
  }

  private syncFsrPaper(): void {
    const wb = this.wb;
    this.fsrPass?.setPaper(this.fsrActive && wb
      ? { texture: wb.paper, tooth: wb.paperFx.tooth, night: wb.paperFx.night, dpr: this.displayDpr }
      : null);
  }

  /** The installed woodblock press, or null on legacy (v1/v2) harbours. */
  get woodblock(): WoodblockPostPipeline | null { return this.wb; }

  /**
   * v3 archipelago: swaps the scene render for the woodblock MRT press and the AgX/LUT main pass for bloom + the
   * woodblock finish. Must run during system init (before seal()); idempotent. The legacy RenderPass and main pass
   * stay in the list, disabled, so a v2 chain is byte-for-byte what it was.
   */
  enableWoodblock(mod: WoodblockPostModule, ctx: EngineContext): WoodblockPostPipeline {
    if (this.wb) return this.wb;
    if (this.sealed) throw new Error("[harbour] woodblock post must be enabled before the chain is sealed");
    const passes = this.composer.passes as Pass[];
    const render = passes.find((pass) => pass instanceof RenderPass) as RenderPass | undefined;
    const mrt = new mod.WoodblockMRTPass(this.worldScene, this.cam);
    const composite = new mod.WoodblockCompositePass(mrt, this.cam);
    const paper = mod.createWashiPaperTexture();
    const finish = new mod.WoodblockFinishEffect(paper);
    // P1-12: beacon-only ADD bloom (the legacy main pass, disabled here, keeps its SCREEN look byte-for-byte on v2)
    this.bloom.blendMode.blendFunction = WB_BLOOM.blend;
    this.bloom.luminanceMaterial.threshold = WB_BLOOM.threshold;
    woodblockGlobals.uWbLadderRef.value = WB_FINISHED_BEACON;
    const main = new EffectPass(this.cam, this.bloom, finish);
    // P1-03: the washi after the anti-aliasing, merged into the shared FXAA pass (one program, no new pass or target)
    const paperFx = new mod.WoodblockPaperEffect(paper);
    const fxaa = this.fxaaPass as unknown as { effects: Effect[]; setEffects(effects: Effect[]): void; recompile(): void };
    fxaa.setEffects([...fxaa.effects, paperFx]);
    fxaa.recompile();
    this.composer.addPass(mrt, render ? passes.indexOf(render) + 1 : 0);
    if (render) render.enabled = false;
    this.composer.addPass(composite, passes.indexOf(this.main));
    this.composer.addPass(main, passes.indexOf(this.main));
    this.main.enabled = false;
    // P0-03: the composite folds the NaN scrub into its scene fetch (−1 fullscreen RGBA16F pass, −1 program)
    this.scrub.enabled = false;
    const keyline = new mod.HiddenKeylinePass(), signals = new mod.KeylineSignals();
    mrt.keyline = { pass: keyline, signals: signals.scene };
    this.wb = { mrt, composite, finish, paperFx, main, paper, keyline, signals };
    this.wbCtx = ctx;
    ctx.tierScopes?.add(composite);
    if (this.tier) this.applyWoodblockTier(this.tier);
    this.syncScreenPass();
    return this.wb;
  }

  private applyWoodblockTier(tier: QualitySettings["tier"]): void {
    if (!this.wb) return;
    woodblockGlobals.uWbDetail.value = detailForQuality(tier);
    if (this.bloom) setBloomLevels(this.bloom.mipmapBlurPass, WB_BLOOM.levels[tier]);
    this.wb.mrt.setLite(tier === "low");
    this.wb.composite.setLite(tier === "low");
    this.wb.paperFx.setTooth(WASHI_TIER_TOOTH[tier]);
  }

  installDepthPrepass(ctx: EngineContext): void {
    this.depthPrepass = new StaticDepthPass(ctx, getHarbourMaterials(ctx).staticDepth);
    const render = this.composer.passes[0] as RenderPass;
    render.clearPass.enabled = false;
  }

  /**
   * Called once every system has added its passes (stale fog, beam shafts), before the first render:
   * the scrub goes right ahead of the bloom pass so it cleans whatever those scene-linear passes wrote.
   */
  seal(): void {
    this.sealed = true;
    const passes = this.composer.passes as Pass[];
    // Systems insert scene-linear effects (StaleFog, BeamPass) before Main/NanScrub.
    // Add depth prepass only after those insertions, keeping it adjacent to the colour pass (StaleFog sits at index 2).
    if (this.depthPrepass) this.composer.addPass(this.depthPrepass, 0);
    passes.splice(passes.indexOf(this.scrub), 1);
    passes.splice(passes.indexOf(this.wb ? this.wb.composite : this.main), 0, this.scrub);
    if (this.wb) {
      // v3 skips the legacy static depth prepass (the MRT press clears its own attachments)
      if (this.depthPrepass) this.depthPrepass.enabled = false;
      this.wbSuperseded = passes.filter((pass) => pass instanceof EffectPass
        && ((pass as unknown as { effects?: Effect[] }).effects ?? []).some((effect) => effect.name === "StaleFogEffect"));
    }
    if (this.fsrPass && !passes.includes(this.fsrPass)) {
      this.composer.addPass(this.fsrPass);
    }
    this.syncScreenPass();
  }

  /** Quality tier hooks (same art; cheaper effects). */
  setQuality(q: QualitySettings): void {
    if (this.tier === q.tier) return;
    this.tier = q.tier;
    this.bloom.setLite(q.tier === "low");
    // the woodblock press keeps its own beacon-only levels (applyWoodblockTier); v2 keeps the tier's
    if (!this.wb) setBloomLevels(this.bloom.mipmapBlurPass, q.bloomLevels);
    this.applyWoodblockTier(q.tier);
  }

  isFsrReady(): boolean { return this.fsrPass !== null && this.fsrReady && this.sealed; }
  isFsrActive(): boolean { return this.fsrActive; }
  /** True while FSR1 is in flight or already ready (clears on abort/failure so interrupted prep stays retryable). */
  isFsrLoadingOrLoaded(): boolean { return this.fsrReady || this.fsrLoad !== null; }

  /** Preparation entries needed before live FSR1 handoff: EASU, RCAS, and offscreen linear FXAA composite variant. */
  private fsrPreparationEntries(pass: Fsr1Pass): PreparationEntry[] {
    const entries = pass.preparationEntries();
    const { scene, camera } = this.fxaaPass as unknown as { scene: THREE.Scene; camera: THREE.Camera };
    entries.push({ root: scene, camera, target: () => this.composer.outputBuffer, scene });
    return entries;
  }

  /**
   * Lazily loads AMD FSR 1.0 (EASU + RCAS) only when rendering below display DPR (H15).
   * During boot (`precompileNow = false`), attaches inside `seal()` so scene-linear passes
   * always land before `Main` and `Engine.initialize()` compiles EASU+RCAS inside `prepareWorld()`.
   * On a live post-boot transition (`precompileNow = true`), precompiles EASU, RCAS, and FXAA's
   * offscreen linear output variant via `ProgramPreparation` (retrying supersession aborts and
   * requiring `batch.status === "complete"`) before marking FSR ready so no visible frame stalls.
   */
  ensureFsr(signal?: AbortSignal, precompileNow = false): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (this.fsrPass && this.fsrReady) return Promise.resolve(true);
    if (!this.fsrLoad) {
      this.fsrLoad = (async () => {
        try {
          const { Fsr1Pass } = await abortable(import("./shaders/fsr1"), signal);
          if (this.disposed || signal?.aborted) {
            this.fsrLoad = null;
            return false;
          }
          let pass = this.fsrPass;
          if (!pass) {
            pass = new Fsr1Pass();
            pass.enabled = false;
            pass.renderToScreen = false;
            this.fsrPass = pass;
          }
          const prepEntries = this.fsrPreparationEntries(pass);
          if (this.preparation && this.worldPrepared && !this.fsrPrepRegistered) {
            for (const entry of prepEntries) this.unregFsrPrep.push(this.preparation.register(entry));
            this.fsrPrepRegistered = true;
          }
          if ((precompileNow || this.worldPrepared) && this.preparation) {
            while (!this.disposed && !signal?.aborted) {
              try {
                const batch = await this.preparation.prepare(prepEntries, undefined, signal);
                if (this.disposed || signal?.aborted) {
                  batch.dispose();
                  this.fsrLoad = null;
                  return false;
                }
                if (batch.status !== "complete") {
                  batch.dispose();
                  this.fsrLoad = null;
                  return false;
                }
                this.fsrBatch?.dispose();
                this.fsrBatch = batch;
                break;
              } catch (error) {
                if (!isPreparationAbort(error) || this.disposed || signal?.aborted) throw error;
              }
            }
          }
          if (this.disposed || signal?.aborted) {
            this.fsrLoad = null;
            return false;
          }
          if (this.sealed && !(this.composer.passes as Pass[]).includes(pass)) {
            this.composer.addPass(pass);
          }
          this.fsrReady = true;
          this.syncScreenPass();
          return true;
        } catch {
          this.fsrLoad = null;
          return false;
        }
      })();
    }
    return this.fsrLoad;
  }

  /**
   * Decouples internal render DPR from native display DPR using manual composer sizing + atomic
   * `fxaaPass.renderToScreen` / `fsrPass.renderToScreen` handoff (§2.3 / H15). Returns true if FSR1 is active.
   */
  applyDisplayScaling(width: number, height: number, renderDpr: number, displayDpr: number): boolean {
    if (!this.fsrPass || !this.fsrReady || !this.sealed || renderDpr >= displayDpr * 0.92) {
      this.disableFsr();
      return false;
    }
    this.renderer.setDrawingBufferSize(width, height, displayDpr);
    const renderW = Math.max(1, Math.floor(width * renderDpr));
    const renderH = Math.max(1, Math.floor(height * renderDpr));
    const displayW = Math.max(1, Math.floor(width * displayDpr));
    const displayH = Math.max(1, Math.floor(height * displayDpr));
    this.composer.inputBuffer.setSize(renderW, renderH);
    this.composer.outputBuffer.setSize(renderW, renderH);
    const depthRT = (this.composer as unknown as { depthRenderTarget?: THREE.WebGLRenderTarget | null }).depthRenderTarget;
    depthRT?.setSize(renderW, renderH);
    for (const pass of this.composer.passes) {
      if (pass !== this.fsrPass) pass.setSize(renderW, renderH);
    }
    this.fsrPass.setResolutions(renderW, renderH, displayW, displayH);
    this.renderDpr = renderDpr;
    this.displayDpr = displayDpr;
    this.fsrActive = true;
    this.syncScreenPass();
    return true;
  }

  /** 0.00 ms bypass at native DPR or `-fsr`: hands screen output cleanly back to FXAA and releases EASU target VRAM. */
  disableFsr(): void {
    this.fsrActive = false;
    this.renderDpr = 0;
    this.fsrPass?.resetResolutions();
    this.syncScreenPass();
  }

  /** Binds the shared preparation service without baking the legacy 3D grade LUT (woodblock boot calls this). */
  bindPreparation(ctx: EngineContext): void {
    this.preparation = ctx.services.get("preparation")!;
  }

  /** Register once at boot. All tiers share the same post programs. */
  preparationEntries(): PostPreparation {
    const entries: PreparationEntry[] = [];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const add = (pass: Pass, target: () => THREE.WebGLRenderTarget | null, material?: THREE.Material) => {
      const surface = pass as unknown as { scene: THREE.Scene; camera: THREE.Camera };
      const root = material ? new THREE.Mesh(geometry, material) : surface.scene;
      entries.push({ root, camera: surface.camera, target, scene: surface.scene });
    };
    this.worldPrepared = true;
    for (const pass of this.composer.passes) {
      // retired in woodblock mode: GTAO, god rays, tilt, AgX, LUT, and the scrub the composite folds in
      if (this.wb && (pass === this.main || pass === this.scrub)) continue;
      if (!(pass instanceof RenderPass) && !(pass instanceof StaticDepthPass) && pass !== this.fsrPass) {
        add(pass, () => pass === this.fxaaPass || pass.renderToScreen ? null : this.composer.outputBuffer);
      }
    }
    if (this.wb) {
      // the hidden-line program and its proxy mask draw only when a tracked target is hidden: never compile mid-flight
      entries.push({ root: this.wb.keyline.surface, camera: this.cam, target: () => this.composer.inputBuffer });
      entries.push({ root: this.wb.signals.scene, camera: this.cam, target: () => this.composer.inputBuffer, scene: this.wb.signals.scene });
    }
    if (this.fsrPass) {
      for (const entry of this.fsrPreparationEntries(this.fsrPass)) entries.push(entry);
    }
    const bloom = this.bloom.mipmapBlurPass as MipmapBlurPass & {
      downsamplingMaterial: THREE.Material; upsamplingMaterial: THREE.Material;
      downsamplingMipmaps: THREE.WebGLRenderTarget[]; upsamplingMipmaps: THREE.WebGLRenderTarget[];
    };
    const luminance = this.bloom.luminancePass as typeof this.bloom.luminancePass & { renderTarget: THREE.WebGLRenderTarget };
    add(luminance, () => luminance.renderTarget);
    add(bloom, () => bloom.downsamplingMipmaps[0], bloom.downsamplingMaterial);
    add(bloom, () => bloom.upsamplingMipmaps[0], bloom.upsamplingMaterial);
    const tilt = this.tiltShift.blurPass as typeof this.tiltShift.blurPass & { renderTargetA: THREE.WebGLRenderTarget };
    if (!this.wb) add(tilt, () => tilt.renderTargetA);
    return { entries, dispose: () => geometry.dispose() };
  }

  update(_delta: number, tod: TimeOfDay, rig: CameraRig, sky?: SkyService, uniforms?: WorldUniforms, _reducedMotion = false): void {
    // EffectPass snapshots the clip planes on creation. The rig moves them
    // with zoom and idle breathing. Refresh late-added fog and beam passes
    // too, without copyCameraSettings() invalidating the program every frame.
    for (const pass of this.composer.passes) {
      if (!(pass instanceof EffectPass)) continue;
      const { uniforms } = pass.fullscreenMaterial as THREE.ShaderMaterial;
      uniforms.cameraNear.value = this.cam.near;
      uniforms.cameraFar.value = this.cam.far;
    }
    this.renderer.toneMappingExposure = Math.pow(2, tod.exposure);
    this.bloom.intensity = tod.bloomIntensity;
    if (this.wb) { this.updateWoodblock(tod, rig, uniforms, sky); return; }
    this.bloom.luminanceMaterial.threshold = tod.bloomThreshold;
    // Tilt-shift: opt-in miniature cue at overview zoom (off by default, Decision A3); z still drives vignette.
    const z = THREE.MathUtils.smoothstep(rig.distance, this.tiltNear, this.tiltFar);
    this.tiltShift.blendMode.opacity.value = this.tiltShiftEnabled ? z * TILT_OPACITY : 0;
    if (this.tiltShiftEnabled) {
      this.tiltShift.focusArea = THREE.MathUtils.lerp(0.75, 0.58, z);
      if (this.tiltFocus && z > 0 && this.tiltDock.length > 0 && tiltBand(this.cam, this.tiltFocus[1], this.tiltDock, this.band)) {
        // E08: the sharp row is the harbour itself, lantern to docked rows; the miniature softness keeps the frame edges
        this.tiltShift.offset = (this.band.lo + this.band.hi) * 0.5;
        this.tiltShift.focusArea = (this.band.hi - this.band.lo) * 0.5 + this.tiltShift.feather;
      } else if (this.tiltFocus && z > 0) {
        // tower mid-height and lantern in NDC y (tilt-shift space is -1 bottom … 1 top); keep the lantern inside the
        // sharp row, never drop the band below its old place (the harbour below stays in the soft fall-off)
        const yb = this.focusV.copy(this.tiltFocus[0]).project(this.cam).y;
        const yt = this.focusV.copy(this.tiltFocus[1]).project(this.cam).y;
        const sharp = this.tiltShift.focusArea - this.tiltShift.feather;
        const want = Math.max((yb + yt) * 0.5, yt - sharp - 0.06);
        this.tiltShift.offset = THREE.MathUtils.clamp(Number.isFinite(want) ? want : 0.06, 0.06, 0.5);
      }
    }
    this.vignette.darkness = 0.32 + 0.12 * z;
  }

  /**
   * Woodblock mode: exposure (applied by the composite), altitude, stale sumi fog, night, the sun in view, and the painted
   * horizon (P0-10: where Low's silhouettes fade out; the sky's horizontal horizon distance, not camera.far).
   */
  private updateWoodblock(tod: TimeOfDay, rig: CameraRig, uniforms?: WorldUniforms, sky?: SkyService): void {
    const wb = this.wb!;
    const exposure = Math.pow(2, tod.exposure);
    woodblockGlobals.uWbExposure.value = exposure;
    // P1-12: the one beacon-only bloom threshold on exposed linear light (never the time of day's), and the night ladder's
    // reference: every rung prints as a ratio of the finished beacon
    this.bloom.luminanceMaterial.threshold = WB_BLOOM.threshold;
    woodblockGlobals.uWbLadderRef.value = WB_FINISHED_BEACON;
    // semantic altitude (v3 knots: distance / fitScale), so a portrait kakemono backed out in the Passage stays Passage
    woodblockGlobals.uAtlasMix.value = woodblockAtlasMix(rig);
    const night = uniforms?.uNight.value ?? 0;
    const stale = this.wbCtx?.services.get("readings")?.fog ?? 0;
    // the sumi composite carries the stale bank; the legacy sea-smoke pass would fog twice
    for (const pass of this.wbSuperseded) pass.enabled = false;
    // match the compositor's render-resolution buffers, not the FSR display-resolution drawing buffer
    const dpr = this.renderDpr > 0 ? this.renderDpr : this.renderer.getPixelRatio();
    // P1-10: the render DPR also sizes the stale keyblock's kentō slip (whole device pixels of the composite)
    wb.composite.sync(uniforms?.uSunDir.value ?? this.focusV.set(0, 1, 0), night, stale * stale * (3 - 2 * stale), night, rig.seaLevel, dpr);
    if (sky) wb.composite.setHorizon(sky.shared.uHorizonDist.value);
    wb.finish.setNight(night);
    wb.finish.setDpr(dpr);
    wb.paperFx.setNight(night);
    wb.paperFx.setDpr(dpr);
    this.syncFsrPaper();
    this.trackKeylines(rig);
  }

  /** Pose the hidden-line proxies for this frame (none when nothing tracked is occluded: the pass is then skipped). */
  private trackKeylines(rig: CameraRig): void {
    const wb = this.wb!, ctx = this.wbCtx, src = this.keylineSrc;
    if (!ctx) { wb.signals.track(src, this.keylineTargets); return; }
    const layout = ctx.services.get("layout"), sim = ctx.services.get("sim");
    src.occlusion = ctx.services.get("occlusion") ?? null;
    src.pose = sim?.pose ?? null;
    src.hull = layout?.hull ?? null;
    src.deckY = layout?.deckY;
    src.boats = ctx.services.get("model")?.boats ?? null;
    src.lantern = ctx.services.get("lighthouse")?.lanternPosition ?? null;
    src.seaLevel = rig.seaLevel;
    wb.signals.track(src, this.keylineTargets);
  }

  dispose(): void {
    this.disposed = true;
    if (this.wb) this.wbCtx?.tierScopes?.delete(this.wb.composite);
    this.wb?.paper.dispose();
    if (this.wb) { this.wb.mrt.keyline = null; this.wb.keyline.dispose(); this.wb.signals.dispose(); }
    this.wb = null;
    this.wbCtx = null;
    for (const unreg of this.unregFsrPrep) unreg();
    this.unregFsrPrep.length = 0;
    this.fsrBatch?.dispose();
    this.fsrBatch = null;
    this.fsrPass?.dispose();
    this.fsrPass = null;
    this.fsrReady = false;
    this.depthPrepass?.dispose();
    this.scrub.dispose();
  }
}
