import { SCRUB_FRAG } from "./shaders/scrub";
export { SCRUB_FRAG } from "./shaders/scrub";
import type { Fsr1Pass } from "./shaders/fsr1";
import * as THREE from "three";
import {
  BlendFunction, BloomEffect, type Effect, EffectComposer, EffectPass, type MipmapBlurPass, Pass, RenderPass, FXAAEffect,
  type TiltShiftEffect, type ToneMappingEffect, type VignetteEffect,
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
import type { ProofLensInput, WoodblockCompositePass, WoodblockFinishEffect, WoodblockMRTPass, WoodblockPaperEffect } from "./woodblock-post";
import type { HiddenKeylinePass, KeylineSignals, KeylineSources, KeylineTargets } from "./hidden-keyline";
import type { LegacyGrade } from "./post-legacy";

/** The lazily imported woodblock press (engine/woodblock-post.ts); v2 harbours never load it. */
export type WoodblockPostModule = typeof import("./woodblock-post");
/** The lazily imported v1/v2 grade (engine/post-legacy.ts: tilt-shift, AgX, vignette); v3 harbours never load it. */
export type LegacyPostModule = typeof import("./post-legacy");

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
  /**
   * P2-C the Reader's Loupe: centre (CSS px from the canvas' top-left), radius (CSS px) and strength (0 = off, the
   * default; pixel-identical frames).
   */
  setLoupe(x: number, y: number, radiusPx: number, strength: number): void;
  /** P2-C the living suri: 0 the bare washi … 1 the finished sheet (the default). */
  setSuriProgress(t: number): void;
  /** P2-C the press-proof lens: "full"/"nishiki-e" (the default), "sumi"/"sumi-zuri" or "aizuri"/"aizuri-e". */
  setProofLens(lens: ProofLensInput): void;
  /** P2-C a tiled print's grain origin (px) and scale (grain px per device px); (0, 0, 1), the default, is the screen. */
  setPrintTile(ox: number, oy: number, scale: number): void;
}

export interface PostPreparation {
  entries: PreparationEntry[];
  dispose(): void;
}

/**
 * The WebGL2 post chain (NaN scrub, one merged EffectPass + FXAA):
 *   scrub → tilt-shift → bloom → AgX → vignette → FXAA   (v1/v2: the lazily installed legacy grade, post-legacy.ts).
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

  // Pass.dispose() visits both mat and fullscreenMaterial, which reference the same shader.
  override dispose(): void { this.mat.dispose(); }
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

export class PostChain {
  readonly bloom: HarbourBloomEffect;
  private readonly scrub = new NanScrubPass();
  /**
   * v1/v2 only: the legacy grade (tilt-shift, AgX, vignette; post-legacy.ts) and its main pass, installed by
   * ensureLegacy() right before seal() when no woodblock press was. Null on v3, which never loads that chunk.
   */
  private legacy: LegacyGrade | null = null;
  private main: EffectPass | null = null;
  private legacyLoad: Promise<void> | null = null;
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
  /** Camera distances where tilt-shift starts / reaches full strength (set from the layout presets; lights read them too). */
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
    // shared by both grades: the v2 main pass (tilt-shift → bloom → AgX → vignette) and the press's bloom + finish
    this.bloom = new HarbourBloomEffect({ intensity: 0.6, luminanceThreshold: 1.3, luminanceSmoothing: 0.30, mipmapBlur: true, radius: 0.68, levels: 8 });
    this.fxaaPass = new EffectPass(camera, new FXAAEffect());
    composer.addPass(this.fxaaPass);
    // Explicit renderToScreen ownership prevents late addPass() calls from handing screen output to an inert FSR pass.
    composer.autoRenderToScreen = false;
    this.fxaaPass.renderToScreen = true;
  }

  /** v1/v2 grade (tilt-shift, AgX, vignette), or null: v3 and a v2 chain not yet sealed never carry it. */
  get toneMapping(): ToneMappingEffect | null { return this.legacy?.toneMapping ?? null; }
  get tiltShift(): TiltShiftEffect | null { return this.legacy?.tiltShift ?? null; }
  get vignette(): VignetteEffect | null { return this.legacy?.vignette ?? null; }

  /** Inserts a scene-linear effect pass (e.g. BeamPass) strictly before NanScrubPass and Main (Bloom/AgX/LUT). */
  insertBeforeMain(pass: Pass): void {
    const passes = this.composer.passes as Pass[];
    const scrubIdx = passes.indexOf(this.scrub);
    const mainIdx = this.main ? passes.indexOf(this.main) : -1;
    // the scrub always sits ahead of the grade (v2 main or v3 composite): it is the anchor whenever it is in the list
    const anchor = scrubIdx >= 0 && (mainIdx < 0 || scrubIdx < mainIdx) ? scrubIdx : mainIdx >= 0 ? mainIdx : Math.max(1, passes.length - 1);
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
   * woodblock finish. Must run during system init (before seal()); idempotent. The legacy RenderPass stays in the list,
   * disabled; the legacy grade is never built (its chunk never loads), so a v2 chain is byte-for-byte what it was.
   *
   * The press's RT0 + depth → inputBuffer blit (WoodblockMRTPass) stays, audited for v3 Phase 0: the composer's buffers
   * are single-attachment, so Pass A cannot render RT0 + RT1 into them; HiddenKeylinePass and Pass B's overlays
   * depth-test against the inputBuffer's depth, which BeamPass reads through the composer's stable depth copy; and a
   * gl.blitFramebuffer depth copy needs the press's float depth and the composer's depth format to match exactly, which
   * no tier guarantees. Low rendering straight into the inputBuffer would rewire the composite's depth source per tier.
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
    // P1-12: beacon-only ADD bloom (v2's legacy grade, never built here, keeps its SCREEN look byte-for-byte)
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
    // the press's composite and bloom + finish take the grade's slot: ahead of FXAA (and of a legacy grade, disabled)
    const slot = () => { const i = passes.indexOf(this.main ?? this.fxaaPass); return i >= 0 ? i : passes.length; };
    this.composer.addPass(composite, slot());
    this.composer.addPass(main, slot());
    if (this.main) this.main.enabled = false;
    // P0-03: the composite folds the NaN scrub into its scene fetch (−1 fullscreen RGBA16F pass, −1 program)
    this.scrub.enabled = false;
    const keyline = new mod.HiddenKeylinePass(), signals = new mod.KeylineSignals();
    mrt.keyline = { pass: keyline, signals: signals.scene };
    this.wb = {
      mrt, composite, finish, paperFx, main, paper, keyline, signals,
      setLoupe: (x, y, radiusPx, strength) => composite.setLoupe(x, y, radiusPx, strength),
      setSuriProgress: (t) => composite.setSuriProgress(t),
      setProofLens: (lens) => composite.setProofLens(lens),
      setPrintTile: (ox, oy, scale) => {
        composite.setPrintTile(ox, oy, scale);
        paperFx.setPrintTile(ox, oy, scale);
        this.fsrPass?.setPrintTile(ox, oy, scale);
      },
    };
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
    this.wb.paperFx.setTier(tier);
  }

  /**
   * v1/v2 only (Engine.initialize, before seal(), when no woodblock press was installed): loads the legacy grade's
   * chunk and installs its main pass. Idempotent; a no-op once the press is in or the chain is sealed.
   */
  ensureLegacy(signal?: AbortSignal): Promise<void> {
    if (this.wb || this.legacy || this.sealed || this.disposed) return Promise.resolve();
    this.legacyLoad ??= abortable(import("./post-legacy"), signal).then((mod) => { this.enableLegacy(mod); }, (error: unknown) => {
      this.legacyLoad = null;
      throw error;
    });
    return this.legacyLoad;
  }

  /** Builds the legacy main pass (tilt-shift → bloom → AgX → vignette) right ahead of FXAA. */
  enableLegacy(mod: LegacyPostModule): LegacyGrade | null {
    if (this.legacy) return this.legacy;
    if (this.wb || this.sealed || this.disposed) return null;
    const legacy = new mod.LegacyGrade(this.cam, this.bloom);
    const passes = this.composer.passes as Pass[];
    const fxaa = passes.indexOf(this.fxaaPass);
    this.composer.addPass(legacy.pass, fxaa >= 0 ? fxaa : passes.length);
    this.legacy = legacy;
    this.main = legacy.pass;
    return legacy;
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
    const anchor = passes.indexOf(this.wb ? this.wb.composite : this.main ?? this.fxaaPass);
    passes.splice(anchor >= 0 ? anchor : passes.length, 0, this.scrub);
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
        } catch (error) {
          if (!isPreparationAbort(error) && !this.disposed && !signal?.aborted) console.warn("[harbour] FSR1 setup failed", error);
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
      // retired in woodblock mode: the scrub the composite folds in (the legacy grade is never built there)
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
    const tilt = this.wb ? null : this.legacy?.tiltBlur;
    if (tilt) add(tilt.pass, () => tilt.target);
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
    this.bloom.intensity = tod.bloomIntensity;
    if (this.wb) { this.updateWoodblock(tod, rig, uniforms, sky); return; }
    // v1/v2 only: the legacy grade's AgX reads it (the woodblock composite applies uWbExposure itself)
    this.renderer.toneMappingExposure = Math.pow(2, tod.exposure);
    this.bloom.luminanceMaterial.threshold = tod.bloomThreshold;
    this.legacy?.update(this, rig, this.cam);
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
    if (this.disposed) return;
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
    // Engine disposes the composer next, including every attached pass (even disabled ones).
    // Setup can stop before seal() or during FSR preparation, leaving passes outside that list.
    for (const pass of [this.fsrPass, this.depthPrepass, this.scrub]) {
      if (pass && !this.composer.passes.includes(pass)) pass.dispose();
    }
    this.fsrPass = null;
    this.fsrReady = false;
  }
}
