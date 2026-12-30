import * as THREE from "three";
import { readFileSync } from "node:fs";
import {
  BlendFunction, BloomEffect, EffectComposer, EffectPass, FXAAEffect, MipmapBlurPass, type Pass, RenderPass, TiltShiftEffect,
  ToneMappingEffect, VignetteEffect,
} from "postprocessing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HarbourBloomEffect, PostChain, WB_BLOOM } from "./post";
import { LegacyGrade, TILT_MARGIN, TILT_OPACITY, tiltBand } from "./post-legacy";
import type { EngineContext } from "./types";
import type { WorldUniforms } from "./uniforms";
import { TimeOfDay } from "./time-of-day";
import { TIERS } from "./quality";
import { CameraRig } from "./camera-rig";
import layoutJson from "../data/layout.json";
import { dockedRows } from "../layout/docked-rows";
import { heroPoints } from "../layout/framing";
import { toCameraPreset } from "../layout/layout-system";
import type { HarbourLayout } from "../layout/types";
import type { SkyService } from "../sky/sky-system";
import { WB_FINISHED_BEACON, woodblockGlobals } from "../world/shaders/woodblock";


afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("bloom mip ownership", () => {
  it("resizes only targets through 8→6→8→7→8 without disposing blur materials", () => {
    const bloom = new HarbourBloomEffect({ mipmapBlur: true, levels: 8, radius: 0.72 });
    const pass = bloom.mipmapBlurPass;
    const luminance = bloom.luminancePass as typeof bloom.luminancePass & { renderTarget: THREE.WebGLRenderTarget };
    const mip = pass as typeof pass & {
      downsamplingMaterial: THREE.ShaderMaterial;
      upsamplingMaterial: THREE.ShaderMaterial;
      downsamplingMipmaps: THREE.WebGLRenderTarget[];
      upsamplingMipmaps: THREE.WebGLRenderTarget[];
    };
    const down = mip.downsamplingMaterial, up = mip.upsamplingMaterial;
    const disposed = vi.fn();
    down.addEventListener("dispose", disposed);
    up.addEventListener("dispose", disposed);
    bloom.setSize(1600, 1000);
    const chain = Object.assign(Object.create(PostChain.prototype) as PostChain, {
      bloom,
    });
    const output = pass.texture;
    for (const tier of ["low", "high", "medium", "high"] as const) {
      const oldTargets = [...mip.downsamplingMipmaps, ...mip.upsamplingMipmaps];
      const targetDisposed = vi.fn();
      for (const target of oldTargets) target.addEventListener("dispose", targetDisposed);
      chain.setQuality(TIERS[tier]);
      expect(targetDisposed.mock.calls.length).toBeGreaterThanOrEqual(oldTargets.length);
      // The output object is also sampled by BloomEffect's uniform: its identity must not change.
      expect(pass.texture).toBe(output);
      expect(pass.levels).toBe(TIERS[tier].bloomLevels);
      expect(pass.radius).toBe(0.72);
      expect(mip.downsamplingMaterial).toBe(down);
      expect(mip.upsamplingMaterial).toBe(up);
      expect(disposed).not.toHaveBeenCalled();
      let w = tier === "low" ? 800 : 1600, h = tier === "low" ? 500 : 1000;
      expect([luminance.renderTarget.width, luminance.renderTarget.height]).toEqual([w, h]);
      for (const target of mip.downsamplingMipmaps) {
        w = Math.round(w * 0.5); h = Math.round(h * 0.5);
        expect([target.width, target.height]).toEqual([w, h]);
      }
      const unchanged = vi.fn();
      for (const target of [...mip.downsamplingMipmaps, ...mip.upsamplingMipmaps]) target.addEventListener("dispose", unchanged);
      chain.setQuality(TIERS[tier]);
      expect(unchanged).not.toHaveBeenCalled();
    }
    bloom.dispose();
    expect(disposed).toHaveBeenCalled();
  });

  it("keeps half-source luminance and mips through canvas/DPR resizes, restoring full sources above Low", () => {
    const bloom = new HarbourBloomEffect({ mipmapBlur: true, levels: 6 });
    const luminance = bloom.luminancePass as typeof bloom.luminancePass & { renderTarget: THREE.WebGLRenderTarget };
    const source = luminance.renderTarget;
    const mips = bloom.mipmapBlurPass as typeof bloom.mipmapBlurPass & { downsamplingMipmaps: THREE.WebGLRenderTarget[] };
    const material = bloom.luminanceMaterial, version = material.version;
    for (const lite of [true, false, true]) {
      bloom.setLite(lite);
      for (const [w, h] of [[5120, 3200], [2559, 1599], [1, 1]]) {
        bloom.setSize(w, h);
        const sw = lite ? Math.max(1, Math.round(w / 2)) : w, sh = lite ? Math.max(1, Math.round(h / 2)) : h;
        expect([source.width, source.height]).toEqual([sw, sh]);
        expect([mips.downsamplingMipmaps[0].width, mips.downsamplingMipmaps[0].height]).toEqual([Math.round(sw / 2), Math.round(sh / 2)]);
        expect(luminance.renderTarget).toBe(source);
        expect(material.version).toBe(version);
      }
    }
    bloom.dispose();
  });
});

describe("E08 overview focus", () => {
  const L = layoutJson as unknown as HarbourLayout;
  const lantern = new THREE.Vector3(...heroPoints(L)[1]);
  const dock = dockedRows(L).map((p) => new THREE.Vector3(...p));
  const ndc = (p: THREE.Vector3, camera: THREE.Camera) => p.clone().project(camera).y;
  const rigAt = (view: "overview" | "heart", aspect: number, pan: [number, number] = [0, 0], scale = 1) => {
    const camera = new THREE.PerspectiveCamera(25, aspect, 1, 20000), rig = new CameraRig(camera);
    const p = toCameraPreset(L.camera.presets[view]);
    p.target = [p.target[0] + pan[0], p.target[1], p.target[2] + pan[1]];
    p.distance *= scale;
    rig.applyPreset(p, true);
    camera.updateMatrixWorld(true);
    return { camera, rig };
  };

  it("bounds the docked rows of the inner harbour (inside the bay), not the outer coves", () => {
    const berths = L.piers.reduce((n, pier) => n + pier.berths.length, 0);
    expect(dock.length).toBeGreaterThan(100);
    expect(dock.length).toBeLessThan(berths);
  });

  it("the sharp band's projections contain both anchors, the lantern and every docked row, at any aspect and pan", () => {
    const band = { lo: 0, hi: 0 };
    for (const aspect of [1, 1.6, 2.4]) for (const pan of [[0, 0], [160, 0], [0, 160], [-160, -120]] as Array<[number, number]>) for (const scale of [0.8, 1, 1.15]) {
      const { camera } = rigAt("overview", aspect, pan, scale);
      expect(tiltBand(camera, lantern, dock, band)).toBe(true);
      const ys = [lantern, ...dock].map((p) => ndc(p, camera));
      expect(Math.min(...ys)).toBeCloseTo(band.lo + TILT_MARGIN, 9);
      expect(Math.max(...ys)).toBeCloseTo(band.hi - TILT_MARGIN, 9);
    }
  });

  it("PostChain: overview tilt-shift defaults OFF (opacity 0) and preserves E08 sharp band & heart fade-out when opted in", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const { camera, rig } = rigAt("overview", 1.6);
    const bloom = new BloomEffect();
    // the v2 grade (post-legacy.ts), as PostChain.ensureLegacy installs it
    const legacy = new LegacyGrade(camera, bloom);
    const { tiltShift, vignette } = legacy;
    // (private fields set directly: the chain is built without a WebGL renderer)
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain as unknown as Record<string, unknown>, {
      renderer: { toneMappingExposure: 1 }, composer: { passes: [] }, bloom, legacy,
      cam: camera, focusV: new THREE.Vector3(),
      tiltNear: 715, tiltFar: 1000, tiltShiftEnabled: false,
      tiltFocus: [new THREE.Vector3(...heroPoints(L)[0]), lantern], tiltDock: dock,
    });
    expect(chain.tiltShift).toBe(tiltShift);
    expect(chain.vignette).toBe(vignette);
    // Decision A3: OFF by default at overview (0.00 ms GPU skip), while vignette still tracks z
    chain.update(0.016, new TimeOfDay(), rig);
    expect(tiltShift.blendMode.opacity.value).toBe(0);
    expect(vignette.darkness).toBeCloseTo(0.44, 6);

    // Opt-in (?tilt=1 or runtime toggle): sharp row spans lantern to docked rows and soft zone is capped
    chain.tiltShiftEnabled = true;
    chain.update(0.016, new TimeOfDay(), rig);
    expect(tiltShift.blendMode.opacity.value).toBeCloseTo(TILT_OPACITY, 9);
    expect(TILT_OPACITY).toBeLessThanOrEqual(0.35);
    const sharp = tiltShift.focusArea - tiltShift.feather;
    for (const p of [lantern, ...dock]) expect(Math.abs(ndc(p, camera) - tiltShift.offset)).toBeLessThanOrEqual(sharp - TILT_MARGIN + 1e-9);
    // the miniature softness keeps the frame edges: the band is shorter than the frame
    expect(sharp).toBeLessThan(0.75);
    // at the landing (heart) the effect is faded out entirely
    const heart = rigAt("heart", 1.6);
    Object.assign(chain as unknown as Record<string, unknown>, { cam: heart.camera });
    chain.update(0.016, new TimeOfDay(), heart.rig);
    expect(tiltShift.blendMode.opacity.value).toBe(0);
    legacy.pass.dispose();
  });
});

describe("PostChain pass order", () => {
  it("reconstructs the rig's actual depth after zoom, breathing and late pass insertion without recompiling", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const camera = new THREE.PerspectiveCamera(25, 1.6, 5, 9000);
    const rig = new CameraRig(camera);
    rig.maxDistance = 1150;
    const main = new EffectPass(camera, new VignetteEffect());
    const passes: Pass[] = [new RenderPass(new THREE.Scene(), camera), main];
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain, {
      cam: camera, renderer: {}, composer: { passes }, bloom: new BloomEffect(), tiltNear: 260, tiltFar: 700,
    });
    const tod = new TimeOfDay();
    const check = () => {
      const versions = passes.map((p) => p instanceof EffectPass ? p.fullscreenMaterial.version : -1);
      chain.update(0.016, tod, rig);
      passes.forEach((pass, i) => {
        if (!(pass instanceof EffectPass)) return;
        const material = pass.fullscreenMaterial as THREE.ShaderMaterial;
        const near = material.uniforms.cameraNear.value, far = material.uniforms.cameraFar.value;
        expect([near, far, material.version]).toEqual([camera.near, camera.far, versions[i]]);
        const depth = new THREE.Vector3(0, 0, -rig.distance).applyMatrix4(camera.projectionMatrix).z * 0.5 + 0.5;
        expect(near * far / (far - depth * (far - near))).toBeCloseTo(rig.distance, 6);
      });
    };
    for (const distance of [650, 1000, 150, 1000]) {
      rig.applyPreset({ ...layoutJson.camera.presets.heart, target: [0, 0, 0], distance }, true);
      check();
      if (distance === 650) passes.splice(1, 0, new EffectPass(camera, new VignetteEffect()));
    }
    rig.breath.k = 0.01;
    rig.update(0.016);
    check();
    for (const pass of passes) pass.dispose();
    chain.bloom.dispose();
  });

  it("seals depth prepass at index 0, RenderPass at index 1, StaleFog at index 2, beam, scrub, main, and FXAA", () => {
    const camera = new THREE.PerspectiveCamera();
    const render = new RenderPass(new THREE.Scene(), camera);
    const named = (name: string) => ({ name }) as unknown as Pass;
    const fog = named("fog"), beam = named("beam"), scrub = named("scrub"), main = named("main"), fxaa = named("fxaa"), depth = named("depth");
    const passes: Pass[] = [render, fog, scrub, beam, main, fxaa];
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain as unknown as Record<string, unknown>, {
      composer: { passes, addPass: (pass: Pass, index: number) => { passes.splice(index, 0, pass); } },
      scrub, main, fxaaPass: fxaa, depthPrepass: depth,
    });
    chain.seal();
    expect(passes.map((pass) => pass.name)).toEqual(["depth", "RenderPass", "fog", "beam", "scrub", "main", "fxaa"]);
    expect(passes.findIndex((pass) => pass.name === "fog")).toBe(2);
  });

  async function scaledComposer() {
    const size = (v: THREE.Vector2) => v.set(1600, 1000);
    const screen: THREE.Scene[] = [];
    let target: THREE.WebGLRenderTarget | null = null;
    const gl = { getContextAttributes: () => ({ alpha: false }), bindFramebuffer: vi.fn(), blitFramebuffer: vi.fn() };
    const renderer = {
      getSize: size, getDrawingBufferSize: size, setDrawingBufferSize: vi.fn(),
      getContext: () => gl, properties: { get: () => ({}) }, shadowMap: {}, getClearAlpha: () => 1, clear: vi.fn(),
      getRenderTarget: () => target, setRenderTarget: (next: THREE.WebGLRenderTarget | null) => { target = next; },
      render: (scene: THREE.Scene) => { if (!target) screen.push(scene); },
    } as unknown as THREE.WebGLRenderer;
    const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
    const chain = new PostChain(renderer, composer, new THREE.Scene(), new THREE.PerspectiveCamera());
    expect(await chain.ensureFsr()).toBe(true);
    await chain.ensureLegacy();   // a v2 chain: the Engine installs the legacy grade right before seal()
    chain.seal();
    const [, , main, fxaa, fsr] = composer.passes;
    const fxaaScene = (fxaa as unknown as { scene: THREE.Scene }).scene;
    return { renderer, composer, chain, main, fxaa, fxaaScene, fsr: fsr as import("./shaders/fsr1").Fsr1Pass, gl, screen };
  }

  it("draws once to screen at render resolution across FXAA and FSR1 handoffs", async () => {
    const { renderer, composer, chain, main, fxaa, fxaaScene, fsr, screen } = await scaledComposer();
    const frame = (w: number, h: number, owner: THREE.Scene) => {
      screen.length = 0;
      composer.render(1 / 60);
      expect(screen).toHaveLength(1);
      expect(screen[0]).toBe(owner);
      for (const pass of [main, fxaa]) {
        const { uniforms } = pass.fullscreenMaterial as THREE.ShaderMaterial;
        expect(uniforms.texelSize.value.toArray()).toEqual([1 / w, 1 / h]);
      }
    };
    expect(chain.applyDisplayScaling(1600, 1000, 0.8, 1.5)).toBe(true);
    expect(chain.isFsrActive()).toBe(true);
    expect(renderer.setDrawingBufferSize).toHaveBeenCalledWith(1600, 1000, 1.5);
    frame(1280, 800, fsr.rcasScene);
    expect(fsr.easuMat.uniforms.uInput.value).toBe(composer.outputBuffer.texture);
    expect([fsr.easuTarget.width, fsr.easuTarget.height]).toEqual([2400, 1500]);
    chain.setQuality(TIERS.low);
    expect(chain.applyDisplayScaling(1600, 1000, 0.5, 1)).toBe(true);
    frame(800, 500, fsr.rcasScene);
    expect(chain.applyDisplayScaling(1600, 1000, 1.5, 1.58)).toBe(false);
    expect(chain.applyDisplayScaling(1600, 1000, 1, 1)).toBe(false);
    composer.setSize(1600, 1000);
    frame(1600, 1000, fxaaScene);
    expect(chain.isFsrActive()).toBe(false);
    expect(fsr.enabled).toBe(false);
    expect([fsr.easuTarget.width, fsr.easuTarget.height]).toEqual([1, 1]);
    chain.dispose();
    composer.dispose();
  });

  it("keeps BeamPass before NanScrub/Main regardless of FSR1 load order, sizes all internal passes to render res, and owns renderToScreen", async () => {
    const camera = new THREE.PerspectiveCamera();
    const render = new RenderPass(new THREE.Scene(), camera);
    const makePass = (name: string) => ({ name, renderToScreen: false, enabled: true, setSize: vi.fn() }) as unknown as Pass & { setSize: ReturnType<typeof vi.fn> };
    const fog = makePass("fog"), beam = makePass("beam"), scrub = makePass("scrub"), main = makePass("main"), fxaa = makePass("fxaa"), depth = makePass("depth");
    fxaa.renderToScreen = true;
    const passes: Pass[] = [render, scrub, main, fxaa];
    const inputBuffer = { setSize: vi.fn() };
    const outputBuffer = { setSize: vi.fn() };
    const renderer = { setDrawingBufferSize: vi.fn() } as unknown as THREE.WebGLRenderer;
    const composer = {
      autoRenderToScreen: false,
      inputBuffer,
      outputBuffer,
      passes,
      addPass: (pass: Pass, index?: number) => {
        if (index === undefined) passes.push(pass);
        else passes.splice(index, 0, pass);
      },
    };
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain as unknown as Record<string, unknown>, {
      renderer, composer, scrub, main, fxaaPass: fxaa, depthPrepass: depth,
      fsrPass: null, fsrLoad: null, fsrReady: false, fsrActive: false, fsrBatch: null,
      sealed: false, worldPrepared: false, disposed: false, unregFsrPrep: [],
    });

    // Order A: FSR loads during boot BEFORE StaleFog and BeamSystem.init()
    expect(await chain.ensureFsr(undefined, false)).toBe(true);
    // Not sealed yet -> FSR is held back from composer.passes and isFsrReady() is false until seal()
    expect(chain.isFsrReady()).toBe(false);
    expect(passes.map((p) => p.name)).toEqual(["RenderPass", "scrub", "main", "fxaa"]);

    // Systems insert StaleFog at index 1 and BeamPass via insertBeforeMain
    composer.addPass(fog, 1);
    chain.insertBeforeMain(beam);
    chain.seal();

    expect(passes.map((p) => p.name)).toEqual(["depth", "RenderPass", "fog", "beam", "scrub", "main", "fxaa", "Fsr1Pass"]);
    expect(passes.indexOf(beam)).toBeLessThan(passes.indexOf(scrub));
    expect(passes.indexOf(scrub)).toBeLessThan(passes.indexOf(main));
    expect(passes[passes.length - 1]!.name).toBe("Fsr1Pass");
    expect(fxaa.renderToScreen).toBe(true);
    expect(passes[passes.length - 1]!.renderToScreen).toBe(false);

    // applyDisplayScaling after seal sizes ALL internal passes (including fog & beam) to render resolution
    expect(chain.isFsrReady()).toBe(true);
    expect(chain.applyDisplayScaling(1600, 1000, 0.8, 1.0)).toBe(true);
    expect(fog.setSize).toHaveBeenCalledWith(1280, 800);
    expect(beam.setSize).toHaveBeenCalledWith(1280, 800);
    expect(main.setSize).toHaveBeenCalledWith(1280, 800);
    expect(fxaa.setSize).toHaveBeenCalledWith(1280, 800);
    expect(fxaa.renderToScreen).toBe(false);
    expect(passes[passes.length - 1]!.renderToScreen).toBe(true);

    // Order B: BeamPass inserted when FSR is already appended after seal
    const lateBeam = makePass("late-beam");
    chain.insertBeforeMain(lateBeam);
    expect(passes.indexOf(lateBeam)).toBeLessThan(passes.indexOf(scrub));
    expect(passes.indexOf(scrub)).toBeLessThan(passes.indexOf(main));

    (passes[passes.length - 1] as unknown as { dispose(): void }).dispose();
  });

  it("precompiles EASU, RCAS, and offscreen FXAA variant on post-boot transition, retries supersession aborts, and rejects timed-out batches", async () => {
    let resolvePrep!: (batch: { status: string; dispose: ReturnType<typeof vi.fn> }) => void;
    const prepPromise = new Promise<{ status: string; dispose: ReturnType<typeof vi.fn> }>((r) => { resolvePrep = r; });
    const register = vi.fn(() => () => {});
    const fxaaScene = new THREE.Scene();
    const fxaaCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const outputBuffer = { setSize: vi.fn() };
    const fxaa = { name: "fxaa", renderToScreen: true, setSize: vi.fn(), scene: fxaaScene, camera: fxaaCam } as unknown as Pass;
    const passes: Pass[] = [fxaa];
    const composer = {
      inputBuffer: { setSize: vi.fn() },
      outputBuffer,
      passes,
      addPass: (p: Pass) => { passes.push(p); p.setSize(1600, 1000); },
    };

    // Attempt 1: first prepare() throws Preparation superseded AbortError -> retries automatically -> resolves with timed-out batch -> stays unready & retryable!
    const timedOutBatch = { status: "timed-out", dispose: vi.fn() };
    const completeBatch = { status: "complete", dispose: vi.fn() };
    let call = 0;
    const prepare = vi.fn((_entries: unknown[]) => {
      call++;
      if (call === 1) return Promise.reject(new DOMException("Preparation superseded", "AbortError"));
      if (call === 2) return Promise.resolve(timedOutBatch);
      return prepPromise;
    });

    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain as unknown as Record<string, unknown>, {
      renderer: { setDrawingBufferSize: vi.fn() },
      composer, fxaaPass: fxaa, preparation: { register, prepare },
      fsrPass: null, fsrLoad: null, fsrReady: false, fsrActive: false, fsrPrepRegistered: false, fsrBatch: null,
      sealed: true, worldPrepared: true, disposed: false, unregFsrPrep: [],
    });

    // Timed-out batch must NOT mark FSR ready and must keep retry guard open (isFsrLoadingOrLoaded() === false)
    expect(await chain.ensureFsr(undefined, true)).toBe(false);
    expect(call).toBe(2);
    expect(timedOutBatch.dispose).toHaveBeenCalledTimes(1);
    expect(chain.isFsrReady()).toBe(false);
    expect(chain.isFsrLoadingOrLoaded()).toBe(false);

    // Prepare entries must include EASU, RCAS, AND offscreen linear FXAA composite targeting composer.outputBuffer
    const preparedEntries = prepare.mock.calls[0]![0] as Array<{ root: unknown; target: () => unknown }>;
    expect(preparedEntries).toHaveLength(3);
    expect(preparedEntries[2]!.root).toBe(fxaaScene);
    expect(preparedEntries[2]!.target()).toBe(outputBuffer);

    // Attempt 2: retry succeeds cleanly; while in-flight FSR stays inactive, and on complete it enables
    const loadPromise = chain.ensureFsr(undefined, true);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(3));
    expect(chain.isFsrReady()).toBe(false);
    expect(chain.isFsrLoadingOrLoaded()).toBe(true);
    expect(chain.applyDisplayScaling(1600, 1000, 0.8, 1.5)).toBe(false);
    expect(fxaa.renderToScreen).toBe(true);

    resolvePrep(completeBatch);
    expect(await loadPromise).toBe(true);
    expect(chain.isFsrReady()).toBe(true);
    // Disabled addPass() must not pre-grow easuTarget past 1×1 before applyDisplayScaling()
    const addedFsr = passes[passes.length - 1] as unknown as { easuTarget: THREE.WebGLRenderTarget; dispose(): void };
    expect([addedFsr.easuTarget.width, addedFsr.easuTarget.height]).toEqual([1, 1]);

    expect(chain.applyDisplayScaling(1600, 1000, 0.8, 1.5)).toBe(true);
    expect(fxaa.renderToScreen).toBe(false);
    expect(passes[passes.length - 1]!.renderToScreen).toBe(true);

    completeBatch.dispose();
    addedFsr.dispose();
  });

  it("reports a failed FSR setup and stays retryable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain as unknown as Record<string, unknown>, {
      composer: { passes: [], outputBuffer: {}, addPass: () => { throw new Error("no target"); } }, preparation: null,
      fsrPass: null, fsrLoad: null, fsrReady: false, fsrActive: false, fsrPrepRegistered: false, fsrBatch: null,
      sealed: true, worldPrepared: true, disposed: false, unregFsrPrep: [],
    });
    expect(await chain.ensureFsr(undefined, true)).toBe(false);
    expect(warn).toHaveBeenCalledWith("[harbour] FSR1 setup failed", expect.any(Error));
    expect(chain.isFsrLoadingOrLoaded()).toBe(false);
  });

  it("shares one FXAA pass across tiers and prepares both FXAA outputs at boot", async () => {
    const { composer, chain, main, fxaa, fxaaScene, fsr } = await scaledComposer();
    expect(chain.applyDisplayScaling(1600, 1000, 0.8, 1)).toBe(true);
    const effects = (pass: Pass) => (pass as unknown as { effects: unknown[] }).effects;
    expect(effects(main).at(-1)).toBe(chain.vignette);
    expect(effects(fxaa)).toEqual([expect.any(FXAAEffect)]);
    const prep = chain.preparationEntries();
    expect(prep.entries.filter((e) => e.root === fxaaScene).map((e) => e.target())).toEqual([null, composer.outputBuffer]);
    expect(prep.entries.some((e) => e.root === fsr.easuScene)).toBe(true);
    expect(prep.entries.some((e) => e.root === fsr.rcasScene)).toBe(true);
    const version = fxaa.fullscreenMaterial.version;
    for (const tier of ["low", "medium", "high"] as const) {
      chain.setQuality(TIERS[tier]);
      expect(fxaa.fullscreenMaterial.version).toBe(version);
      expect(composer.passes.filter((p) => p.renderToScreen)).toEqual([fsr]);
    }
    chain.disableFsr();
    expect(composer.passes.filter((p) => p.renderToScreen)).toEqual([fxaa]);
    prep.dispose();
    chain.dispose();
    composer.dispose();
  });
});

describe("lazy legacy grade (v1/v2 only)", () => {
  function realChain() {
    const size = (v: THREE.Vector2) => v.set(1600, 1000);
    const renderer = {
      getSize: size, getDrawingBufferSize: size, setDrawingBufferSize: vi.fn(), getPixelRatio: () => 1,
      getContext: () => ({ getContextAttributes: () => ({ alpha: false }) }), properties: { get: () => ({}) }, shadowMap: {},
    } as unknown as THREE.WebGLRenderer;
    const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
    const camera = new THREE.PerspectiveCamera();
    return { composer, camera, chain: new PostChain(renderer, composer, new THREE.Scene(), camera) };
  }
  const effectsOf = (passes: readonly Pass[]) => passes.flatMap((pass) => (pass as unknown as { effects?: unknown[] }).effects ?? []);

  it.each([false, true])("disposes depth and FSR once across chain and composer teardown (sealed=%s)", async (sealed) => {
    const { composer, camera, chain } = realChain();
    const { Fsr1Pass } = await import("./shaders/fsr1");
    const disposeFsr = vi.spyOn(Fsr1Pass.prototype, "dispose");
    const staticDepth = { scene: new THREE.Scene(), dispose: vi.fn() };
    const unregister = vi.fn();
    const services = new Map<string, unknown>([
      ["materials", { staticDepth }],
      ["preparation", { register: () => unregister }],
    ]);
    chain.installDepthPrepass({ services, composer, camera } as unknown as EngineContext);
    expect(await chain.ensureFsr()).toBe(true);
    await chain.ensureLegacy();
    if (sealed) chain.seal();
    chain.dispose();
    chain.dispose();
    for (const dispose of [disposeFsr, staticDepth.dispose, unregister]) expect(dispose).toHaveBeenCalledTimes(sealed ? 0 : 1);
    composer.dispose();
    for (const dispose of [disposeFsr, staticDepth.dispose, unregister]) expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("v3 never builds tilt-shift, AgX or vignette, and ensureLegacy is a no-op once the press is in", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const mod = await import("./woodblock-post");
    const { composer, camera, chain } = realChain();
    const wb = chain.enableWoodblock(mod, { services: new Map() } as unknown as EngineContext);
    const beam = new EffectPass(camera, new VignetteEffect());
    chain.insertBeforeMain(beam);
    await chain.ensureLegacy();
    chain.seal();
    const passes = composer.passes as Pass[];
    expect(chain.toneMapping).toBeNull();
    expect(chain.tiltShift).toBeNull();
    expect(chain.vignette).toBeNull();
    const effects = effectsOf(passes.filter((pass) => pass !== beam));
    expect(effects.some((e) => e instanceof TiltShiftEffect || e instanceof ToneMappingEffect || e instanceof VignetteEffect)).toBe(false);
    // the enabled order is unchanged: press → beam → composite → bloom + finish → FXAA (the scrub folded into the composite)
    expect(passes.filter((pass) => pass.enabled).map((pass) => pass === beam ? "beam" : pass.name))
      .toEqual(["WoodblockMRTPass", "beam", "WoodblockCompositePass", "EffectPass", "EffectPass"]);
    expect(passes.indexOf(wb.main)).toBe(passes.indexOf(wb.composite) + 1);
    chain.dispose();
    composer.dispose();
  });

  it("v2 installs the grade once, ahead of FXAA and behind the scene-linear passes and the scrub", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const { composer, camera, chain } = realChain();
    const fog = new EffectPass(camera, new VignetteEffect());
    composer.addPass(fog, 1);   // StaleFog's slot, right after the RenderPass
    const beam = new EffectPass(camera, new VignetteEffect());
    chain.insertBeforeMain(beam);
    expect(chain.toneMapping).toBeNull();   // nothing is built before the Engine asks for it
    const first = chain.ensureLegacy(), second = chain.ensureLegacy();
    expect(second).toBe(first);
    await first;
    await chain.ensureLegacy();
    chain.seal();
    const passes = composer.passes as Pass[];
    const main = passes.at(-2) as EffectPass;
    expect((main as unknown as { effects: unknown[] }).effects).toEqual([chain.tiltShift, chain.bloom, chain.toneMapping, chain.vignette]);
    expect(chain.toneMapping).toBeInstanceOf(ToneMappingEffect);
    expect(passes.map((pass) => pass === fog ? "fog" : pass === beam ? "beam" : pass === main ? "main" : pass.name))
      .toEqual(["RenderPass", "fog", "beam", "NanScrubPass", "main", "EffectPass"]);
    // the tilt blur compiles with the other post programs at boot (v2 only)
    const prep = chain.preparationEntries();
    const blur = (chain.tiltShift!.blurPass as unknown as { scene: THREE.Scene }).scene;
    expect(prep.entries.some((entry) => entry.root === blur)).toBe(true);
    prep.dispose();
    chain.dispose();
    composer.dispose();
  });

  it("keeps the legacy grade and the stale fog out of the harbour-app chunk: no static importers", () => {
    const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const staticImport = (module: string) => new RegExp(`^(?:import|export)\\s+(?!type\\b)[^;]*from\\s+"${module.replace(/[./]/g, "\\$&")}"`, "m");
    for (const file of ["./post.ts", "./engine.ts"]) expect(source(file)).not.toMatch(staticImport("./post-legacy"));
    expect(source("../readings/readings-system.ts")).not.toMatch(staticImport("./fog"));
    expect(source("./post.ts")).toMatch(/import\("\.\/post-legacy"\)/);
  });
});

describe("woodblock post: grade LUT skip and washi render DPR", () => {
  it("registers the woodblock composite pass for tier preparation scopes and unregisters it on dispose", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const mod = await import("./woodblock-post");
    const cam = new THREE.PerspectiveCamera();
    const scene = new THREE.Scene();
    const render = new RenderPass(scene, cam);
    const mainMarker = {} as Pass;
    const passes: unknown[] = [render, mainMarker];
    const composer = {
      passes,
      addPass(pass: unknown) {
        const index = passes.indexOf(mainMarker);
        if (index >= 0) passes.splice(index, 0, pass); else passes.push(pass);
      },
    };
    const chain = Object.create(PostChain.prototype) as PostChain;
    const bloom = new HarbourBloomEffect({ mipmapBlur: true, levels: 8, radius: 0.68 });
    const tierScopes = new Set<{ preparationScope(lite: boolean): () => void }>();
    const scrub = { enabled: true, dispose: vi.fn() };
    Object.assign(chain as unknown as Record<string, unknown>, {
      renderer: {}, composer, cam, worldScene: scene, bloom, main: mainMarker, sealed: false, wb: null, wbCtx: null,
      fsrPass: null, fxaaPass: { renderToScreen: false, effects: [], setEffects: vi.fn(), recompile: vi.fn() }, unregFsrPrep: [], fsrBatch: null,
      depthPrepass: undefined, scrub,
    });
    const ctx = { services: new Map(), tierScopes } as unknown as EngineContext;
    const pipeline = chain.enableWoodblock(mod, ctx);
    expect(scrub.enabled).toBe(false);   // P0-03: the composite scrubs its own scene fetch
    const composite = pipeline.composite as unknown as { preparationScope(lite: boolean): () => void };
    expect(tierScopes.has(composite)).toBe(true);
    expect(typeof composite.preparationScope).toBe("function");
    chain.dispose();
    expect(tierScopes.has(composite)).toBe(false);
    pipeline.mrt.dispose();
    pipeline.composite.dispose();
    pipeline.finish.dispose();
    pipeline.paperFx.dispose();
    bloom.dispose();
  });

  it("P0-03: keeps the scrub pass as the insertion anchor but never runs or compiles it in woodblock mode", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const mod = await import("./woodblock-post");
    const size = (v: THREE.Vector2) => v.set(1600, 1000);
    const renderer = {
      getSize: size, getDrawingBufferSize: size, setDrawingBufferSize: vi.fn(), getPixelRatio: () => 1,
      getContext: () => ({ getContextAttributes: () => ({ alpha: false }) }), properties: { get: () => ({}) }, shadowMap: {},
    } as unknown as THREE.WebGLRenderer;
    const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
    const camera = new THREE.PerspectiveCamera();
    const chain = new PostChain(renderer, composer, new THREE.Scene(), camera);
    const wb = chain.enableWoodblock(mod, { services: new Map() } as unknown as EngineContext);
    const beam = new EffectPass(camera, new VignetteEffect());
    chain.insertBeforeMain(beam);
    chain.seal();
    const passes = composer.passes as Pass[];
    const scrub = passes.find((pass) => pass.name === "NanScrubPass")!;
    expect(scrub.enabled).toBe(false);
    // scene-linear passes still land ahead of the composite; the scrub slot sits right before it
    expect(passes.indexOf(beam)).toBeLessThan(passes.indexOf(wb.composite));
    expect(passes.indexOf(scrub) + 1).toBe(passes.indexOf(wb.composite));
    // P1-03: the washi rides the shared FXAA pass, after the anti-aliasing, encoded to display values around it
    const fxaa = passes.find((pass) => ((pass as unknown as { effects?: unknown[] }).effects ?? []).some((e) => e instanceof FXAAEffect))!;
    expect((fxaa as unknown as { effects: unknown[] }).effects).toEqual([expect.any(FXAAEffect), wb.paperFx]);
    const fxaaFrag = (fxaa.fullscreenMaterial as THREE.ShaderMaterial).fragmentShader;
    const paperCall = fxaaFrag.search(/e1MainImage\(color0, UV, color1\)/);
    expect(fxaaFrag.search(/e0MainImage\(color0, UV, color1\)/)).toBeLessThan(paperCall);
    expect(fxaaFrag.lastIndexOf("color0 = sRGBTransferOETF(color0);", paperCall)).toBeGreaterThan(0);
    expect(fxaaFrag.indexOf("color0 = sRGBToLinear(color0);", paperCall)).toBeGreaterThan(paperCall);
    expect(wb.paperFx.on).toBe(true);
    const prep = chain.preparationEntries();
    const roots = new Set(prep.entries.map((entry) => entry.root));
    expect(roots.has((scrub as unknown as { scene: THREE.Scene }).scene)).toBe(false);
    expect(roots.has((wb.composite as unknown as { scene: THREE.Scene }).scene)).toBe(true);
    prep.dispose();
    const disposals = [
      scrub, scrub.fullscreenMaterial, wb.mrt, wb.mrt.target, wb.mrt.fullscreenMaterial,
      wb.composite, wb.composite.fullscreenMaterial, wb.finish, wb.paperFx, wb.paper, wb.keyline, wb.signals,
    ].map((resource) => vi.spyOn(resource, "dispose"));
    chain.dispose();
    composer.dispose();
    for (const dispose of disposals) expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("P0-10: hands the sky's horizon distance and the sea level to the composite each frame", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const composite = { sync: vi.fn(), setHorizon: vi.fn() };
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain as unknown as Record<string, unknown>, {
      renderer: { getPixelRatio: () => 1 }, composer: { passes: [] }, bloom: { luminanceMaterial: { threshold: 0 } },
      wb: {
        composite, finish: { setNight: vi.fn(), setDpr: vi.fn() }, paperFx: { setNight: vi.fn(), setDpr: vi.fn(), setOn: vi.fn() },
        signals: { track: vi.fn() },
      }, wbCtx: null, wbSuperseded: [],
      keylineTargets: { selected: null, hovered: null }, renderDpr: 0, focusV: new THREE.Vector3(),
    });
    const rig = { hasAltitudeCurve: false, distance: 1280, seaLevel: 1.5 } as unknown as CameraRig;
    const uniforms = { uNight: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } } as unknown as WorldUniforms;
    const sky = { shared: { uHorizonDist: { value: 3840 } } } as unknown as SkyService;
    const update = (s?: SkyService) => (chain as unknown as { updateWoodblock(t: TimeOfDay, r: CameraRig, u?: WorldUniforms, s?: SkyService): void })
      .updateWoodblock(new TimeOfDay(), rig, uniforms, s);
    update(sky);
    expect(composite.setHorizon).toHaveBeenLastCalledWith(3840);
    expect(composite.sync.mock.lastCall![4]).toBe(1.5);
    update(undefined);   // no sky service: the composite keeps its last (or default) horizon
    expect(composite.setHorizon).toHaveBeenCalledTimes(1);
  });

  it("publishes the per-tier woodblock detail weight on every tier change (Low 0 -> Medium 0.5 -> High 1)", async () => {
    const chain = Object.create(PostChain.prototype) as PostChain;
    const { WoodblockPaperEffect } = await import("./woodblock-post");
    const paperFx = new WoodblockPaperEffect(new THREE.Texture());
    const wb = { mrt: { setLite: vi.fn() }, composite: { setLite: vi.fn() }, paperFx };
    const bloom = { mipmapBlurPass: new MipmapBlurPass() };
    Object.assign(chain as unknown as Record<string, unknown>, { wb, bloom });
    const apply = (tier: "low" | "medium" | "high") => (chain as unknown as { applyWoodblockTier(t: string): void }).applyWoodblockTier(tier);
    const before = woodblockGlobals.uWbDetail.value;
    try {
      const seen: number[] = [], levels: number[] = [], tooth: number[] = [];
      for (const tier of ["low", "medium", "high"] as const) {
        apply(tier);
        seen.push(woodblockGlobals.uWbDetail.value);
        tooth.push(paperFx.tooth);
        levels.push(bloom.mipmapBlurPass.levels);
      }
      expect(seen).toEqual([0, 0.5, 1]);
      // P1-12: the press's bloom mip chain per tier (5 Low / 5 Medium / 6 High), set on the same tier change
      expect(levels).toEqual([WB_BLOOM.levels.low, WB_BLOOM.levels.medium, WB_BLOOM.levels.high]);
      expect(levels).toEqual([5, 5, 6]);
      expect(wb.mrt.setLite.mock.calls.map((c) => c[0])).toEqual([true, false, false]);
      expect(tooth).toEqual([0.35, 0.7, 1]);   // P1-03: the tooth per tier
      // v2 (no press): the shared weight is left alone
      Object.assign(chain as unknown as Record<string, unknown>, { wb: null });
      apply("low");
      expect(woodblockGlobals.uWbDetail.value).toBe(1);
    } finally {
      woodblockGlobals.uWbDetail.value = before;
      paperFx.paper.dispose();
      paperFx.dispose();
      bloom.mipmapBlurPass.dispose();
    }
  });

  it("bindPreparation binds the preparation service for woodblock boots", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const chain = Object.create(PostChain.prototype) as PostChain;
    const preparation = { submit: vi.fn(), stageTexture: vi.fn() };
    const ctx = { services: new Map([["preparation", preparation]]) } as unknown as EngineContext;
    Object.assign(chain as unknown as Record<string, unknown>, { preparation: undefined });
    chain.bindPreparation(ctx);
    expect((chain as unknown as { preparation: unknown }).preparation).toBe(preparation);
  });

  it("passes the composer render DPR to the washi finish, not the FSR display pixel ratio", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const finish = { setNight: vi.fn(), setDpr: vi.fn() };
    const paperFx = { setNight: vi.fn(), setDpr: vi.fn(), setOn: vi.fn(), tooth: 0.7, night: 0 };
    const fsrPass = {
      enabled: false, renderToScreen: false, setSize: vi.fn(), setResolutions: vi.fn(), resetResolutions: vi.fn(), setPaper: vi.fn(),
    };
    const renderer = { setDrawingBufferSize: vi.fn(), getPixelRatio: vi.fn(() => 1.5) };
    const composer = { inputBuffer: { setSize: vi.fn() }, outputBuffer: { setSize: vi.fn() }, passes: [fsrPass] };
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain as unknown as Record<string, unknown>, {
      renderer, composer, fxaaPass: { renderToScreen: true }, fsrPass, fsrReady: true, sealed: true, fsrActive: false,
      bloom: { luminanceMaterial: { threshold: 0 } },
      wb: { composite: { sync: vi.fn() }, finish, paperFx, paper: "washi", signals: { track: vi.fn() } }, wbCtx: null, wbSuperseded: [],
      keylineTargets: { selected: null, hovered: null }, renderDpr: 0, displayDpr: 1,
    });
    expect(chain.applyDisplayScaling(1600, 1000, 0.8, 1.5)).toBe(true);
    const tod = new TimeOfDay();
    const rig = { hasAltitudeCurve: false, distance: 500 } as unknown as CameraRig;
    const uniforms = { uNight: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } } as unknown as WorldUniforms;
    const updateWoodblock = () => (chain as unknown as { updateWoodblock(t: TimeOfDay, r: CameraRig, u?: WorldUniforms): void })
      .updateWoodblock(tod, rig, uniforms);
    woodblockGlobals.uWbLadderRef.value = 0.5;
    updateWoodblock();
    // P1-12: one beacon-only bloom threshold (0.90 exposed linear), never the time of day's, and the ladder pinned to B
    expect((chain as unknown as { bloom: { luminanceMaterial: { threshold: number } } }).bloom.luminanceMaterial.threshold).toBe(0.9);
    expect(woodblockGlobals.uWbLadderRef.value).toBe(WB_FINISHED_BEACON);
    expect(finish.setDpr).toHaveBeenLastCalledWith(0.8);
    expect(finish.setDpr).not.toHaveBeenCalledWith(1.5);
    // P1-03: under FSR the FXAA-pass paper is off and RCAS prints the washi once, at the DISPLAY pixel ratio
    expect(paperFx.setOn).toHaveBeenLastCalledWith(false);
    expect(paperFx.setDpr).toHaveBeenLastCalledWith(0.8);
    expect(fsrPass.setPaper).toHaveBeenLastCalledWith({ texture: "washi", tooth: 0.7, night: 0, dpr: 1.5 });
    // without FSR the renderer's own pixel ratio is the composer render DPR again
    chain.disableFsr();
    expect(paperFx.setOn).toHaveBeenLastCalledWith(true);
    expect(fsrPass.setPaper).toHaveBeenLastCalledWith(null);
    renderer.getPixelRatio.mockReturnValue(1.25);
    updateWoodblock();
    expect(finish.setDpr).toHaveBeenLastCalledWith(1.25);
    expect(paperFx.setDpr).toHaveBeenLastCalledWith(1.25);
    expect(fsrPass.setPaper).toHaveBeenLastCalledWith(null);   // never a double grain
  });
});

describe("P1-12 single atomic night calibration: the press's bloom", () => {
  it("adds (never screens) a beacon-only bloom over threshold 0.90 on a 6 / 5 / 5 mip chain", () => {
    expect(WB_BLOOM.blend).toBe(BlendFunction.ADD);
    expect(WB_BLOOM.threshold).toBe(0.9);
    expect(WB_BLOOM.levels).toEqual({ high: 6, medium: 5, low: 5 });
    // the threshold sits above every non-beacon night rung (selected ship 0.60 B, the brightest) and under the beacon
    expect(0.6 * WB_FINISHED_BEACON).toBeLessThan(WB_BLOOM.threshold);
    expect(WB_FINISHED_BEACON).toBe(0.85);
  });
});
