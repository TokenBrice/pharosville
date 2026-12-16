import * as THREE from "three";
import { BloomEffect, EffectComposer, EffectPass, FXAAEffect, type Pass, RenderPass, TiltShiftEffect, VignetteEffect } from "postprocessing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DitherEffect, fillGradeLUT, gradePixel, GtaoEffect, gtaoDirsFor, gtaoStepsFor, HarbourBloomEffect, LUT_SIZE, PostChain, SlicedGradeLUT, TILT_MARGIN, TILT_OPACITY, tiltBand } from "./post";
import { PreparationQueue } from "./preparation-queue";
import type { EngineContext, PreparationService } from "./types";
import type { WorldUniforms } from "./uniforms";
import { DEFAULT_KEYFRAMES, styleCDirection, TimeOfDay } from "./time-of-day";
import { TIERS } from "./quality";
import { CameraRig } from "./camera-rig";
import layoutJson from "../data/layout.json";
import { dockedRows } from "../layout/docked-rows";
import { heroPoints } from "../layout/framing";
import { toCameraPreset } from "../layout/layout-system";
import type { HarbourLayout } from "../layout/types";
import { beamPassActive } from "../beam/beam-system";

import type { Grade } from "./time-of-day";

const neutral = (): Grade => ({ lift: [1, 1, 1], gamma: [1, 1, 1], gain: [1, 1, 1], saturation: 1, contrast: 1 });

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("grade LUT", () => {
  it.each([1, 4])("slices a 19.6 ms bake at CPU×%s within the shared allowance, keeping byte parity and coalescing easing", async (throttle) => {
    vi.useFakeTimers(); vi.stubGlobal("window", globalThis);
    const a = { ...neutral(), contrast: 1.3, blueSat: 0.8, warmSat: 1.1, shadowSat: 0.7 };
    const b = { ...neutral(), saturation: 0.5 }, c = { ...neutral(), gain: [1.1, 0.9, 1] as [number, number, number] };
    const expected = [a, c].map((g) => { const data = new Uint16Array(LUT_SIZE ** 3 * 4); fillGradeLUT(data, LUT_SIZE, g); return data; });
    let cpu = 0;
    vi.spyOn(performance, "now").mockImplementation(() => Date.now() + cpu);
    const toHalf = THREE.DataUtils.toHalfFloat;
    // O2-F2's measured bake cost, independent of the host CPU's speed.
    const halfMs = 19.6 * throttle / (LUT_SIZE ** 3 * 4);
    vi.spyOn(THREE.DataUtils, "toHalfFloat").mockImplementation((v) => { cpu += halfMs; return toHalf(v); });
    const queue = new PreparationQueue(), slices: number[] = [], uploaded = new Set<THREE.Texture>();
    const preparation: Pick<PreparationService, "submit" | "stageTexture"> = {
      submit: (work, options) => queue.submit((deadline) => { const start = cpu; const result = work(deadline); slices.push(cpu - start); return result; }, options),
      stageTexture: (texture, options) => queue.submit(() => { uploaded.add(texture); }, options),
    };
    const published: Uint16Array[] = [], textures = new Set<THREE.Data3DTexture>();
    const lut = new SlicedGradeLUT((texture) => {
      expect(uploaded.has(texture)).toBe(true);
      textures.add(texture); published.push((texture.image.data as Uint16Array).slice());
    });
    const pending = lut.request(a, preparation);
    await vi.advanceTimersByTimeAsync(16);
    expect(published).toHaveLength(0);
    lut.request(b, preparation); lut.request(c, preparation);
    a.contrast = 0.5; c.gain[0] = 0.1;
    await vi.advanceTimersByTimeAsync(3000); await pending;
    expect(published).toEqual(expected);
    expect(textures.size).toBe(2); expect((lut.texture.image.data as Uint16Array).byteLength).toBe(256 * 1024);
    expect(Math.max(...slices)).toBeLessThanOrEqual(2);
    expect(queue.stats.overruns).toBe(0);
    lut.dispose(); queue.dispose(); expect(vi.getTimerCount()).toBe(0);
  });

  it("does not upload or publish a partial generation after disposal", async () => {
    vi.useFakeTimers(); vi.stubGlobal("window", globalThis);
    const queue = new PreparationQueue(), publish = vi.fn(), upload = vi.fn();
    const lut = new SlicedGradeLUT(publish);
    const pending = lut.request(neutral(), { submit: queue.submit.bind(queue), stageTexture: upload });
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    lut.dispose(); await cancelled;
    expect(upload).not.toHaveBeenCalled(); expect(publish).not.toHaveBeenCalled();
    queue.dispose(); expect(vi.getTimerCount()).toBe(0);
  });
  it("a neutral grade is the identity", () => {
    for (const v of [0, 0.18, 0.5, 0.9, 1]) {
      const o = gradePixel([v, v * 0.5, 1 - v], neutral());
      expect(o[0]).toBeCloseTo(v, 5);
      expect(o[1]).toBeCloseTo(v * 0.5, 5);
      expect(o[2]).toBeCloseTo(1 - v, 5);
    }
  });

  it("stays in [0, 1] and fills size³ RGBA texels", () => {
    const size = 4;
    const data = new Uint16Array(size ** 3 * 4);
    fillGradeLUT(data, size, { lift: [1.1, 1, 0.9], gamma: [0.9, 1, 1.1], gain: [1.2, 1, 0.8], saturation: 1.4, contrast: 1.3 });
    expect(data.every((h) => h !== 0x7e00)).toBe(true); // no NaN
    const g = gradePixel([1, 1, 1], { lift: [1, 1, 1], gamma: [1, 1, 1], gain: [1.5, 1.5, 1.5], saturation: 2, contrast: 1.4 });
    for (const c of g) { expect(c).toBeGreaterThanOrEqual(0); expect(c).toBeLessThanOrEqual(1); }
  });
});

describe("time of day", () => {
  it("keyframes are ordered and wrap 0 → 24", () => {
    const hours = DEFAULT_KEYFRAMES.map((k) => k.hour);
    expect(hours[0]).toBe(0);
    expect(hours[hours.length - 1]).toBe(24);
    for (let i = 1; i < hours.length; i++) expect(hours[i]).toBeGreaterThan(hours[i - 1]);
  });

  it("style C light angles keep their relation to the camera (Blender cam az 225° ↔ runtime yaw 45°)", () => {
    // a light at the camera's own azimuth must point back toward the runtime camera (+x, +z)
    const d = styleCDirection(225, 0);
    expect(d.x).toBeCloseTo(Math.SQRT1_2, 5);
    expect(d.z).toBeCloseTo(Math.SQRT1_2, 5);
    // golden sun (az 288°, el 9°) sits 63° off the camera azimuth
    const g = styleCDirection(288, 9);
    const ang = Math.acos((g.x * Math.SQRT1_2 + g.z * Math.SQRT1_2) / Math.hypot(g.x, g.z)) * 180 / Math.PI;
    expect(ang).toBeCloseTo(63, 3);
    expect(Math.asin(g.y) * 180 / Math.PI).toBeCloseTo(9, 3);
  });
});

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
      bloom, dither: new DitherEffect(1),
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
    const tiltShift = new TiltShiftEffect({ focusArea: 0.6, feather: 0.38, offset: 0.06 });
    const vignette = new VignetteEffect();
    // (private fields set directly: the chain is built without a WebGL renderer)
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain as unknown as Record<string, unknown>, {
      renderer: { toneMappingExposure: 1 }, composer: { passes: [] }, bloom: new BloomEffect(), tiltShift, vignette,
      cam: camera, focusV: new THREE.Vector3(), band: { lo: 0, hi: 0 }, lutAge: 0, lutKey: new Float32Array(15),
      tiltNear: 715, tiltFar: 1000, tiltShiftEnabled: false,
      tiltFocus: [new THREE.Vector3(...heroPoints(L)[0]), lantern], tiltDock: dock,
    });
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
  });
});

describe("PostChain pass order", () => {
  it("reconstructs the rig's actual depth after zoom, breathing and late pass insertion without recompiling", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const camera = new THREE.PerspectiveCamera(25, 1.6, 5, 9000);
    const rig = new CameraRig(camera);
    rig.maxDistance = 1150;
    const main = new EffectPass(camera, new GtaoEffect(camera));
    const passes: Pass[] = [new RenderPass(new THREE.Scene(), camera), main];
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain, {
      cam: camera, renderer: {}, composer: { passes }, bloom: new BloomEffect(), tiltShift: new TiltShiftEffect(),
      vignette: new VignetteEffect(), tiltNear: 260, tiltFar: 700, lutAge: 0,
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
    chain.bloom.dispose(); chain.tiltShift.dispose(); chain.vignette.dispose();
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

  it("keeps the beam pass predicate beam OR shimmer independent of water reflections", () => {
    expect(beamPassActive(0, 0)).toBe(false);
    expect(beamPassActive(0.01, 0)).toBe(true);
    expect(beamPassActive(0, 0.01)).toBe(true);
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
    chain.seal();
    const [, , main, fxaa, fsr] = composer.passes;
    const fxaaScene = (fxaa as unknown as { scene: THREE.Scene }).scene;
    return { renderer, composer, chain, main, fxaa, fxaaScene, fsr: fsr as import("./shaders/fsr1").Fsr1Pass, gl, screen };
  }

  it("blits stable depth at render resolution and draws once to screen across FXAA and FSR1 handoffs", async () => {
    const { renderer, composer, chain, main, fxaa, fxaaScene, fsr, gl, screen } = await scaledComposer();
    const frame = (w: number, h: number, owner: THREE.Scene) => {
      gl.blitFramebuffer.mockClear();
      screen.length = 0;
      composer.render(1 / 60);
      expect(gl.blitFramebuffer).toHaveBeenCalledOnce();
      expect(gl.blitFramebuffer.mock.calls[0].slice(0, 8)).toEqual([0, 0, w, h, 0, 0, w, h]);
      expect(screen).toHaveLength(1);
      expect(screen[0]).toBe(owner);
      expect(main.getDepthTexture()).toBe(chain.gtao.aoMat.uniforms.tDepth.value);
      expect(main.getDepthTexture()).toBe(chain.godRays.maskMat.uniforms.tDepth.value);
      expect(main.getDepthTexture()).not.toBe(composer.inputBuffer.depthTexture);
      expect(main.getDepthTexture()).not.toBe(composer.outputBuffer.depthTexture);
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

  it("shares post-grade depth ink and one FXAA pass across tiers and prepares both FXAA outputs at boot", async () => {
    const { composer, chain, main, fxaa, fxaaScene, fsr } = await scaledComposer();
    expect(chain.applyDisplayScaling(1600, 1000, 0.8, 1)).toBe(true);
    const effects = (pass: Pass) => (pass as unknown as { effects: unknown[] }).effects;
    expect(effects(main).at(-1)).toBe(chain.dither);
    expect(main.getDepthTexture()).toBeInstanceOf(THREE.DepthTexture);
    const shader = (main.fullscreenMaterial as THREE.ShaderMaterial).fragmentShader;
    expect(shader.match(/MainImage\(color0, UV, [^)]+\)/g)?.at(-1)).toBe("MainImage(color0, UV, depth, color1)");
    expect(effects(fxaa)).toEqual([expect.any(FXAAEffect)]);
    const prep = chain.preparationEntries();
    expect(prep.entries.filter((e) => e.root === fxaaScene).map((e) => e.target())).toEqual([null, composer.outputBuffer]);
    expect(prep.entries.some((e) => e.root === fsr.easuScene)).toBe(true);
    expect(prep.entries.some((e) => e.root === fsr.rcasScene)).toBe(true);
    const version = fxaa.fullscreenMaterial.version;
    for (const tier of ["low", "medium", "high"] as const) {
      chain.setQuality(TIERS[tier]);
      expect(chain.dither.uniforms.get("uTooth")!.value === 0).toBe(tier === "low");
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

describe("half-res GTAO effect", () => {
  it("scales slice/step counts across quality tiers and skips GPU passes completely when off (low tier)", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const cam = new THREE.PerspectiveCamera(25, 1.6, 5, 9000);
    const gtao = new GtaoEffect(cam);
    const depth = new THREE.DepthTexture(1600, 1000);
    gtao.setDepthTexture(depth);
    gtao.setSize(1600, 1000);
    expect([gtao.aoTargetA.width, gtao.aoTargetA.height]).toEqual([800, 500]);
    expect([gtao.aoTargetB.width, gtao.aoTargetB.height]).toEqual([800, 500]);

    const renderer = {
      autoClear: true,
      getRenderTarget: () => null,
      setRenderTarget: vi.fn(),
      render: vi.fn(),
    } as unknown as THREE.WebGLRenderer;
    const input = new THREE.WebGLRenderTarget(1600, 1000);

    // High: 4 dirs × 3 steps, 3 half-res passes (AO + bilateral blur H + V)
    gtao.setQuality(TIERS.high.gtao);
    expect(gtao.active).toBe(true);
    expect(gtaoDirsFor("high")).toBe(4);
    expect(gtaoStepsFor("high")).toBe(3);
    expect(gtao.aoMat.uniforms.uDirs.value).toBe(4);
    expect(gtao.aoMat.uniforms.uSteps.value).toBe(3);
    gtao.update(renderer, input);
    expect(renderer.render).toHaveBeenCalledTimes(3);

    // Medium: 2 dirs × 2 steps, still half-res + bilateral blur
    vi.mocked(renderer.render).mockClear();
    gtao.setQuality(TIERS.medium.gtao);
    expect(gtao.active).toBe(true);
    expect(gtao.aoMat.uniforms.uDirs.value).toBe(2);
    expect(gtao.aoMat.uniforms.uSteps.value).toBe(2);
    gtao.update(renderer, input);
    expect(renderer.render).toHaveBeenCalledTimes(3);

    // Low: cleanly bypassed (zero renders, zero strength)
    vi.mocked(renderer.render).mockClear();
    gtao.setQuality(TIERS.low.gtao);
    expect(gtao.active).toBe(false);
    expect(gtao.uniforms.get("uAoStrength")!.value).toBe(0);
    gtao.update(renderer, input);
    expect(renderer.render).not.toHaveBeenCalled();

    // Time-of-day chromatic tinting keeps strength 0 on low and positive on high
    const tod = new TimeOfDay();
    tod.hour = 12;
    gtao.syncTimeOfDay(cam, tod);
    expect(gtao.uniforms.get("uAoStrength")!.value).toBe(0);
    gtao.setQuality(TIERS.high.gtao);
    gtao.syncTimeOfDay(cam, tod);
    expect(gtao.uniforms.get("uAoStrength")!.value).toBeGreaterThan(0.7);
    const noonPow = (gtao.uniforms.get("uAoPower")!.value as THREE.Vector3).clone();
    expect(noonPow.x).toBeGreaterThan(noonPow.z); // cool cerulean crevice tint in daylight

    input.dispose();
    depth.dispose();
    gtao.dispose();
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
    Object.assign(chain as unknown as Record<string, unknown>, {
      renderer: {}, composer, cam, worldScene: scene, bloom, main: mainMarker, sealed: false, wb: null, wbCtx: null,
      fsrPass: null, fxaaPass: { renderToScreen: false }, unregFsrPrep: [], fsrBatch: null,
      depthPrepass: undefined, gtao: undefined, godRays: undefined,
      gradeLut: { dispose: vi.fn() }, scrub: { dispose: vi.fn() },
    });
    const ctx = { services: new Map(), tierScopes } as unknown as EngineContext;
    const pipeline = chain.enableWoodblock(mod, ctx);
    const composite = pipeline.composite as unknown as { preparationScope(lite: boolean): () => void };
    expect(tierScopes.has(composite)).toBe(true);
    expect(typeof composite.preparationScope).toBe("function");
    chain.dispose();
    expect(tierScopes.has(composite)).toBe(false);
    pipeline.mrt.dispose();
    pipeline.composite.dispose();
    pipeline.finish.dispose();
    bloom.dispose();
  });

  it("prepareGrade binds the preparation service but skips the LUT bake on woodblock harbours", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const chain = Object.create(PostChain.prototype) as PostChain;
    const request = vi.fn(async () => {});
    const preparation = { submit: vi.fn(), stageTexture: vi.fn() };
    const ctx = { services: new Map([["preparation", preparation]]), timeOfDay: new TimeOfDay() } as unknown as EngineContext;
    Object.assign(chain as unknown as Record<string, unknown>, {
      wb: { mrt: {}, composite: {}, finish: {}, main: {}, paper: {}, keyline: {}, signals: {} },
      preparation: undefined, gradeLut: { request }, lutKey: new Float32Array(15), lutAge: 9,
    });
    await chain.prepareGrade(ctx);
    expect(request).not.toHaveBeenCalled();
    expect((chain as unknown as { preparation: unknown }).preparation).toBe(preparation);
    expect((chain as unknown as { lutAge: number }).lutAge).toBe(9);
    // legacy (v1/v2) still bakes the opening 32³ LUT
    (chain as unknown as { wb: unknown }).wb = null;
    await chain.prepareGrade(ctx);
    expect(request).toHaveBeenCalledOnce();
    expect((chain as unknown as { lutAge: number }).lutAge).toBe(0);
  });

  it("passes the composer render DPR to the washi finish, not the FSR display pixel ratio", () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const finish = { setNight: vi.fn(), setDpr: vi.fn() };
    const fsrPass = { enabled: false, renderToScreen: false, setSize: vi.fn(), setResolutions: vi.fn(), resetResolutions: vi.fn() };
    const renderer = { setDrawingBufferSize: vi.fn(), getPixelRatio: vi.fn(() => 1.5) };
    const composer = { inputBuffer: { setSize: vi.fn() }, outputBuffer: { setSize: vi.fn() }, passes: [fsrPass] };
    const chain = Object.create(PostChain.prototype) as PostChain;
    Object.assign(chain as unknown as Record<string, unknown>, {
      renderer, composer, fxaaPass: { renderToScreen: true }, fsrPass, fsrReady: true, sealed: true, fsrActive: false,
      bloom: { luminanceMaterial: { threshold: 0 } },
      wb: { composite: { sync: vi.fn() }, finish, signals: { track: vi.fn() } }, wbCtx: null, wbSuperseded: [],
      keylineTargets: { selected: null, hovered: null }, renderDpr: 0,
    });
    expect(chain.applyDisplayScaling(1600, 1000, 0.8, 1.5)).toBe(true);
    const tod = new TimeOfDay();
    const rig = { hasAltitudeCurve: false, distance: 500 } as unknown as CameraRig;
    const uniforms = { uNight: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } } as unknown as WorldUniforms;
    const updateWoodblock = () => (chain as unknown as { updateWoodblock(t: TimeOfDay, r: CameraRig, u?: WorldUniforms): void })
      .updateWoodblock(tod, rig, uniforms);
    updateWoodblock();
    expect(finish.setDpr).toHaveBeenLastCalledWith(0.8);
    expect(finish.setDpr).not.toHaveBeenCalledWith(1.5);
    // without FSR the renderer's own pixel ratio is the composer render DPR again
    chain.disableFsr();
    renderer.getPixelRatio.mockReturnValue(1.25);
    updateWoodblock();
    expect(finish.setDpr).toHaveBeenLastCalledWith(1.25);
  });
});
