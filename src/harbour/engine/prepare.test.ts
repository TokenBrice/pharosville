import type { Services } from "./services";
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProgramPreparation, preparationDepth, preparationMaterial, prepareDetached, SignatureStore } from "./prepare";
import { PREPARATION_DEFINES } from "./types";
import { createWorldUniforms } from "./uniforms";
import type { EngineContext } from "./types";
import { EffectMaterial, LuminanceMaterial } from "postprocessing";
import { GraphicsValidity } from "./graphics";
import { assertShaderReady } from "./shader-failure";
import { getHarbourMaterials } from "../world/materials";
import { WoodblockMaterials } from "../world/woodblock-materials";
import { chainedKitMaterial } from "../life/figure-kit";
import { Workers } from "../civic/workers";
import { createFleetMaterials, type FleetUniforms } from "../fleet/fleet-material";
import { FleetSystem } from "../fleet/fleet-system";

function harness(parallel: boolean) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const input = new THREE.WebGLRenderTarget(), previous = new THREE.WebGLRenderTarget();
  let target: THREE.WebGLRenderTarget | null = previous;
  const ready = vi.fn(() => !parallel);
  const programs = new WeakMap<THREE.Material, Map<number, { isReady(): boolean; getUniforms(): void; getAttributes(): void }>>();
  const reflected = vi.fn();
  const compile = vi.fn((object: THREE.Object3D, _camera?: THREE.Camera, _targetScene?: THREE.Scene) => {
    const material = (object as THREE.Mesh).material as THREE.Material;
    expect(target === input || target?.depthTexture?.compareFunction === THREE.LessEqualCompare).toBe(true);
    programs.set(material, new Map([[0, { isReady: ready, getUniforms: reflected, getAttributes: reflected }]]));
  });
  const renderer = {
    debug: { checkShaderErrors: true, onShaderError: null as THREE.WebGLRenderer["debug"]["onShaderError"] },
    getRenderTarget: () => target, getActiveCubeFace: () => 2, getActiveMipmapLevel: () => 3,
    setRenderTarget: vi.fn((next: THREE.WebGLRenderTarget | null) => { target = next; }),
    extensions: { has: () => parallel }, properties: { get: vi.fn((material: THREE.Material) => ({ programs: programs.get(material) })) },
    compile, compileAsync: vi.fn(), initTexture: vi.fn(),
  };
  const ctx = { scene, camera, renderer, composer: { inputBuffer: input }, uniforms: createWorldUniforms(), services: new Map() as Services } as unknown as EngineContext;
  return { ctx, scene, camera, renderer, input, previous, ready, reflected, preparation: new ProgramPreparation(ctx), target: () => target };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("requestIdleCallback", undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("owned program preparation", () => {
  it("rejects a reflected shader failure without publishing or poisoning the current variant", async () => {
    const h = harness(false), graphics = new GraphicsValidity();
    h.ctx.services.set("graphics-validity", graphics);
    const material = new THREE.MeshBasicMaterial(), mesh = new THREE.Mesh(new THREE.BoxGeometry(), material); h.scene.add(mesh);
    h.reflected.mockImplementationOnce(() => graphics.onShaderError());
    const pending = h.preparation.prepareWorld(), rejected = expect(pending).rejects.toMatchObject({ code: "shader" });
    await vi.advanceTimersByTimeAsync(100); await rejected; // the shared queue submits in frame-paced slots
    expect(mesh.material).toBe(material); expect(h.target()).toBe(h.previous);
    expect(() => graphics.assertValid()).not.toThrow();
    h.preparation.dispose();
  });
  it("restores target, lights and object materials before asynchronous compiler completion", async () => {
    const h = harness(true);
    const material = new THREE.MeshStandardMaterial();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    const child = new THREE.Object3D(); mesh.add(child); h.scene.add(mesh);
    const light = new THREE.PointLight(); h.scene.add(light);
    let owned: THREE.Material | undefined;
    const compile = h.renderer.compile.getMockImplementation()!;
    h.renderer.compile.mockImplementation((object) => {
      compile(object);
      expect(h.target()).toBe(h.input);
      expect(light.visible).toBe(false);
      expect(object).toBe(mesh);
      owned = mesh.material;
      expect(owned).not.toBe(material);
      expect(mesh.children).toEqual([]);
    });
    const pending = h.preparation.prepareWorld(() => {
      const visible = light.visible; light.visible = false;
      return () => { light.visible = visible; };
    });
    expect(h.renderer.compile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(mesh.material).toBe(material); expect(mesh.children).toEqual([child]);
    expect(light.visible).toBe(true); expect(h.target()).toBe(h.previous);
    expect(h.renderer.setRenderTarget).toHaveBeenLastCalledWith(h.previous, 2, 3);
    expect(h.ready).toHaveBeenCalled();
    expect(h.reflected).not.toHaveBeenCalled();
    expect(owned).toBeDefined();
    h.ready.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(100);
    const batch = await pending;
    expect(batch.status).toBe("complete");
    batch.dispose(); h.preparation.dispose(); mesh.geometry.dispose(); material.dispose();
  });

  it("uses synchronous compilation without KHR and reflects before reporting readiness", async () => {
    const h = harness(false);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); h.scene.add(mesh);
    const pending = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(100);
    const batch = await pending;
    expect(h.renderer.compileAsync).not.toHaveBeenCalled();
    expect(h.renderer.compile).toHaveBeenCalledOnce();
    expect(h.reflected).toHaveBeenCalledTimes(2);
    expect(h.target()).toBe(h.previous);
    batch.dispose(); h.preparation.dispose();
  });

  it("restores synchronous failures and cancels pending work on invalidation/disposal", async () => {
    const h = harness(false);
    const material = new THREE.MeshBasicMaterial(), mesh = new THREE.Mesh(new THREE.BoxGeometry(), material); h.scene.add(mesh);
    h.renderer.compile.mockImplementation(() => { throw new Error("compile failed"); });
    const failed = h.preparation.prepareWorld();
    const failure = expect(failed).rejects.toThrow("compile failed");
    await vi.advanceTimersByTimeAsync(100); await failure;
    expect(mesh.material).toBe(material); expect(h.target()).toBe(h.previous);
    const cancelled = h.preparation.prepareWorld();
    const cancellation = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    h.preparation.invalidate(); await cancellation;
    h.preparation.dispose(); h.preparation.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports live material disposal as an abort even without an epoch change", async () => {
    const h = harness(true);
    const releaseTarget = vi.spyOn(THREE.WebGLRenderTarget.prototype, "dispose");
    const material = new THREE.MeshBasicMaterial(), mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    h.scene.add(mesh);
    const pending = h.preparation.prepareGroup(mesh);
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.renderer.compile).toHaveBeenCalledOnce();
    material.dispose(); // No compiler completion is needed to cancel an owned batch.
    await cancelled;
    expect(mesh.material).toBe(material);
    expect(h.target()).toBe(h.previous);
    expect(releaseTarget).toHaveBeenCalledOnce();
    h.preparation.dispose(); mesh.geometry.dispose();
  });

  it("cancels immediately but retains every linking variant until ready, even across repeated invalidation", async () => {
    const h = harness(true);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    h.scene.add(mesh);
    const pending = h.preparation.prepareWorld();
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.ready).toHaveBeenCalled();
    const disposed = vi.fn();
    const owned = h.renderer.properties.get.mock.calls[0][0];
    owned.addEventListener("dispose", disposed);
    // A transparent two-sided material can own two programs, finishing at different times.
    const backReady = vi.fn(() => false);
    h.renderer.properties.get(owned).programs!.set(1, { isReady: backReady, getUniforms: h.reflected, getAttributes: h.reflected });
    h.preparation.invalidate();
    await cancelled;
    h.preparation.invalidate();
    h.ready.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(backReady).toHaveBeenCalled();
    expect(disposed).not.toHaveBeenCalled();
    backReady.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(disposed).toHaveBeenCalledOnce();
    expect(h.reflected).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    h.preparation.dispose();
    expect(disposed).toHaveBeenCalledOnce();
  });

  it.each(["deadline", "teardown"])("releases a cancelled KHR link that never finishes on %s", async (end) => {
    const h = harness(true);
    h.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    const cancelled = expect(h.preparation.prepareWorld()).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100);
    const disposed = vi.fn();
    h.renderer.properties.get.mock.calls[0][0].addEventListener("dispose", disposed);
    h.preparation.invalidate();
    await cancelled;
    await vi.advanceTimersByTimeAsync(29999);
    expect(disposed).not.toHaveBeenCalled();
    if (end === "deadline") await vi.advanceTimersByTimeAsync(16);
    else h.preparation.dispose();
    expect(disposed).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    h.preparation.dispose();
    expect(disposed).toHaveBeenCalledOnce();
  });

  it("stages each final texture version in idle, excluding render-target attachments", async () => {
    const h = harness(false);
    const texture = new THREE.DataTexture(new Uint8Array(4), 1, 1); texture.needsUpdate = true;
    const material = new THREE.ShaderMaterial({ uniforms: { bitmap: { value: texture }, target: { value: h.input.texture } } });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material);
    h.preparation.stageTextures(mesh); h.preparation.stageTextures(mesh);
    expect(h.renderer.initTexture).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(h.renderer.initTexture).toHaveBeenCalledExactlyOnceWith(texture);
    texture.needsUpdate = true; h.preparation.stageTextures(mesh);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.renderer.initTexture).toHaveBeenCalledTimes(2);
    h.preparation.dispose();
  });

  it("uploads a canvas texture in row bands, one per submission, at their flipped offsets with one mip build", async () => {
    const h = harness(false);
    const draws: unknown[][] = [], bands: Array<{ y: number; h: number; mips: boolean }> = [], conversions: number[] = [];
    const band = { width: 0, height: 0, getContext: () => ({ clearRect: vi.fn(), drawImage: (...a: unknown[]) => draws.push(a) }) };
    vi.stubGlobal("document", { createElement: () => band });
    const gl = { NONE: 0, BROWSER_DEFAULT_WEBGL: 0x9244, UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243 };
    const source = { width: 3072, height: 250 }, texture = new THREE.CanvasTexture(source as unknown as HTMLCanvasElement);
    texture.colorSpace = THREE.SRGBColorSpace; texture.needsUpdate = true;
    const renderer = h.renderer as unknown as Record<string, unknown>;
    renderer.getContext = () => gl;
    renderer.state = { pixelStorei: (name: number, value: number) => { if (name === gl.UNPACK_COLORSPACE_CONVERSION_WEBGL) conversions.push(value); } };
    h.renderer.initTexture.mockImplementation((t: THREE.Texture) => { expect(t.source.dataReady).toBe(false); });
    renderer.copyTextureToTexture = vi.fn((src: THREE.Texture, dst: THREE.Texture, region: null, at: THREE.Vector2) => {
      expect(src.image).toBe(band); expect(dst).toBe(texture); expect(region).toBeNull();
      bands.push({ y: at.y, h: band.height, mips: dst.generateMipmaps });
    });
    const submit = vi.spyOn(h.preparation, "submit");
    const staged = h.preparation.stageTextureRows(texture, 96);
    await vi.advanceTimersByTimeAsync(500); await staged;
    expect(h.renderer.initTexture).toHaveBeenCalledExactlyOnceWith(texture); expect(texture.source.dataReady).toBe(true);
    expect(submit).toHaveBeenCalledTimes(4); // the allocation, then one band each
    // canvas rows [0, 96) [96, 192) [192, 250) land flipped: texture rows 154, 58 and 0
    expect(draws).toEqual([[source, 0, 0, 3072, 96, 0, 0, 3072, 96], [source, 0, 96, 3072, 96, 0, 0, 3072, 96], [source, 0, 192, 3072, 58, 0, 0, 3072, 58]]);
    expect(bands).toEqual([{ y: 154, h: 96, mips: false }, { y: 58, h: 96, mips: false }, { y: 0, h: 58, mips: true }]);
    expect(conversions).toEqual([gl.NONE, gl.NONE, gl.NONE]); expect(texture.generateMipmaps).toBe(true);
    await h.preparation.stageTexture(texture); // the banded version counts as uploaded
    expect(h.renderer.initTexture).toHaveBeenCalledOnce();
    h.preparation.dispose();
  });

  it("shares render-target uniforms without cloning textures, warning or losing shader subclasses", () => {
    const target = new THREE.WebGLRenderTarget();
    const textureClone = vi.spyOn(target.texture, "clone");
    const warn = vi.spyOn(console, "warn");
    for (const source of [new THREE.ShaderMaterial(), new THREE.RawShaderMaterial(), new EffectMaterial(), new LuminanceMaterial()]) {
      source.uniforms.renderTarget = { value: target.texture };
      const uniforms = source.uniforms;
      const owned = preparationMaterial(source);
      expect(owned.constructor).toBe(source.constructor);
      expect(owned.uniforms).toBe(uniforms);
      expect(owned.uniforms.renderTarget).toBe(uniforms.renderTarget);
      expect(owned.uniforms.renderTarget.value).toBe(target.texture);
      expect(source.uniforms).toBe(uniforms);
      expect(owned.defines).not.toBe(source.defines);
      owned.dispose(); source.dispose();
    }
    expect(textureClone).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    target.dispose();
  });

  it("submits multiple owned materials within one idle budget before waiting for KHR completion", async () => {
    const h = harness(true);
    for (const side of [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide]) {
      h.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ side })));
    }
    const pending = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(100);
    expect(h.renderer.compile).toHaveBeenCalledTimes(3);
    expect(h.renderer.compileAsync).not.toHaveBeenCalled();
    expect(h.reflected).not.toHaveBeenCalled();
    h.ready.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(100);
    const batch = await pending;
    expect(h.reflected).toHaveBeenCalledTimes(6);
    batch.dispose(); h.preparation.dispose();
  });

  it("uses presentation frames even when idle callbacks have no remaining time", async () => {
    const idle = vi.fn((callback: IdleRequestCallback, options?: IdleRequestOptions) =>
      window.setTimeout(() => callback({ didTimeout: true, timeRemaining: () => 0 }), options?.timeout));
    vi.stubGlobal("requestIdleCallback", idle);
    vi.stubGlobal("cancelIdleCallback", clearTimeout);
    const h = harness(false);
    for (let i = 0; i < 400; i++) h.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    const pending = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(500);
    const batch = await pending;
    // 400 distinct material instances with identical program inputs compile once and reflect once.
    expect(h.renderer.compile).toHaveBeenCalledTimes(1);
    expect(idle).not.toHaveBeenCalled();
    expect(h.reflected).toHaveBeenCalledTimes(2);
    batch.dispose(); h.preparation.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not spend a presentation frame per already-ready KHR program", async () => {
    const h = harness(true); h.ready.mockReturnValue(true);
    for (let i = 0; i < 400; i++) {
      const material = new THREE.MeshBasicMaterial({ side: [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide, THREE.FrontSide][i % 4] });
      material.customProgramCacheKey = () => `variant-${i % 4}`;
      h.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    }
    let complete = false;
    const pending = h.preparation.prepareWorld().then((batch) => { complete = true; return batch; });
    await vi.advanceTimersByTimeAsync(500);
    expect(complete).toBe(true);
    const batch = await pending;
    expect(h.renderer.compile).toHaveBeenCalledTimes(4);
    expect(h.reflected).toHaveBeenCalledTimes(8);
    batch.dispose(); h.preparation.dispose();
  });

  it("deduplicates 400 identical meshes while compiling and reflecting every unique variant once", async () => {
    const h = harness(false);
    const shared = new THREE.MeshBasicMaterial(), geometry = new THREE.BoxGeometry();
    for (let i = 0; i < 400; i++) h.scene.add(new THREE.Mesh(geometry, shared));
    const variant = new THREE.MeshBasicMaterial(), variantMesh = new THREE.Mesh(geometry, variant);
    variant.customProgramCacheKey = () => "dedup-variant";
    const instanced = new THREE.InstancedMesh(geometry, variant, 2);
    const caster = new THREE.Mesh(geometry, variant); caster.castShadow = true;
    const points = new THREE.Points(geometry, new THREE.PointsMaterial());
    h.scene.add(variantMesh, instanced, caster, points);
    const pending = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(500);
    const batch = await pending;
    // shared material colour, variant colour, variant instanced colour, variant caster colour + depth, points colour
    expect(h.renderer.compile).toHaveBeenCalledTimes(6);
    expect(h.reflected).toHaveBeenCalledTimes(12);
    expect(batch.sources.size).toBe(3); // shared, variant, points material
    batch.dispose(); h.preparation.dispose(); geometry.dispose();
  });

  it("compiles against a tiny lights-only stand-in scene without reparenting source lights", async () => {
    const h = harness(false);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    h.scene.add(mesh);
    const key = new THREE.PointLight(); key.layers.enable(0);
    const fill = new THREE.HemisphereLight();
    const invisible = new THREE.PointLight(); invisible.visible = false;
    const wrongLayer = new THREE.PointLight(); wrongLayer.layers.set(5);
    h.scene.add(key, fill, invisible, wrongLayer);
    const fog = new THREE.Fog(0xffffff, 1, 100);
    h.scene.fog = fog;
    for (let i = 0; i < 300; i++) h.scene.add(new THREE.Group());
    let compiledScene: THREE.Scene | undefined;
    const compile = h.renderer.compile.getMockImplementation()!;
    h.renderer.compile.mockImplementation((object, camera, targetScene) => {
      compiledScene = targetScene;
      compile(object);
      expect(camera).toBe(h.camera);
    });
    const pending = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(compiledScene).not.toBe(h.scene);
    expect(compiledScene?.children).toEqual([key, fill]);
    expect(compiledScene?.fog).toBe(fog);
    expect(key.parent).toBe(h.scene); expect(fill.parent).toBe(h.scene);
    h.preparation.dispose();
  });

  it("distinguishes spotlight shadow-map variants in the lighting dedupe signature", async () => {
    const h = harness(false);
    const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
    const mesh = new THREE.Mesh(geometry, material);
    h.scene.add(mesh);
    // Same spotlight count in both scenes; only the casting spotlight's shadow-map variant differs.
    h.scene.add(new THREE.SpotLight(), new THREE.SpotLight());
    const shadowed = new THREE.Scene();
    const casting = new THREE.SpotLight(); casting.castShadow = true;
    shadowed.add(casting, new THREE.SpotLight());
    h.preparation.register({ root: mesh, camera: h.camera, target: () => h.input, scene: shadowed });
    const pending = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(100);
    const batch = await pending;
    expect(h.renderer.compile).toHaveBeenCalledTimes(2);
    batch.dispose(); h.preparation.dispose(); geometry.dispose();
  });

  it("reflects each unique WebGLProgram once even when owned materials share it", async () => {
    const h = harness(false);
    const sharedProgram = { isReady: () => true, getUniforms: h.reflected, getAttributes: h.reflected };
    h.renderer.properties.get.mockImplementation(() => ({ programs: new Map([[0, sharedProgram]]) }));
    h.renderer.compile.mockImplementation(() => {});
    const a = new THREE.MeshBasicMaterial(), b = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    h.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), a), new THREE.Mesh(new THREE.BoxGeometry(), b));
    const pending = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(100);
    const batch = await pending;
    expect(h.renderer.compile).toHaveBeenCalledTimes(2);
    expect(h.reflected).toHaveBeenCalledTimes(2); // getUniforms + getAttributes once, not per material
    batch.dispose(); h.preparation.dispose();
  });

  it("returns submitted programs on deadline instead of withholding scenery, and warns only once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(true);
    const source = new THREE.MeshBasicMaterial(), mesh = new THREE.Mesh(new THREE.BoxGeometry(), source);
    h.scene.add(mesh);
    const ownedDispose = vi.fn();
    const compile = h.renderer.compile.getMockImplementation()!;
    h.renderer.compile.mockImplementation((object) => {
      compile(object);
      ((object as THREE.Mesh).material as THREE.Material).addEventListener("dispose", ownedDispose);
    });
    const pending = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(100);
    // KHR never signals completion. The preparation deadline must still settle.
    await vi.advanceTimersByTimeAsync(30000);
    const batch = await pending;
    expect(batch.status).toBe("timed-out");
    expect(batch.sources.has(source)).toBe(true);
    expect(mesh.material).toBe(source); expect(h.target()).toBe(h.previous);
    expect(warn).toHaveBeenCalledOnce();
    const group = h.preparation.prepareGroup(mesh);
    await vi.advanceTimersByTimeAsync(30000);
    await group;
    expect(warn).toHaveBeenCalledOnce();
    expect(ownedDispose).not.toHaveBeenCalled();
    batch.dispose(); h.preparation.dispose();
    expect(ownedDispose).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves custom hooks, frozen keys, geometry identity and PCF colour/depth inputs", () => {
    const source = new THREE.MeshStandardMaterial({ side: THREE.FrontSide, alphaTest: 0.4 });
    let key = "leaf";
    source.customProgramCacheKey = () => key;
    source.onBeforeCompile = vi.fn();
    const owned = preparationMaterial(source);
    key = "bare";
    expect(owned.customProgramCacheKey()).toBe("leaf");
    expect(owned.onBeforeCompile).toBe(source.onBeforeCompile);
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), source, 2);
    const depth = preparationDepth(mesh, source) as THREE.MeshDepthMaterial;
    expect(depth.side).toBe(THREE.BackSide); expect(depth.alphaTest).toBe(0.4);
    expect(depth.depthPacking).toBe(THREE.BasicDepthPacking);
    owned.dispose(); depth.dispose(); source.dispose(); mesh.geometry.dispose();
  });

  it("prepares kit/fleet/life/workers/predepth/shadow variants in both directions without changing live versions", async () => {
    const h = harness(false), mats = getHarbourMaterials(h.ctx);
    const kit = mats.kit(), life = chainedKitMaterial(mats, "test", { vertexHead: "", vertexPose: "", uniforms: {} });
    const fleetUniforms = (new FleetSystem() as unknown as { uniforms: FleetUniforms }).uniforms;
    const fleet = createFleetMaterials(mats, h.ctx.uniforms, fleetUniforms);
    const workers = new Workers(mats, 2, 17);
    const geometry = new THREE.BoxGeometry();
    const land = new THREE.Mesh(geometry, kit); land.castShadow = true;
    h.scene.add(land, new THREE.Mesh(geometry, life), new THREE.Mesh(geometry, fleet.material), workers.mesh);
    mats.staticDepth.add(land);
    h.preparation.register({ root: mats.staticDepth.scene, camera: h.camera, target: () => h.input });
    const versions = [kit, life, fleet.material, workers.mesh.material as THREE.Material].map((m) => m.version);
    const records: { key: string; defines: Record<string, string | number | boolean>; target: THREE.WebGLRenderTarget | null }[] = [];
    h.renderer.compile.mockImplementation((object) => {
      const material = (object as THREE.Mesh).material as THREE.Material;
      const shader = { ...THREE.ShaderLib.standard, uniforms: {}, defines: {} } as THREE.WebGLProgramParametersWithUniforms;
      material.onBeforeCompile(shader, h.ctx.renderer);
      records.push({ key: material.customProgramCacheKey(), defines: shader.defines ?? {}, target: h.target() });
    });
    for (const lite of [true, false]) {
      records.length = 0;
      const pending = h.preparation.prepareWorld(() => mats.preparationScope(lite));
      await vi.advanceTimersByTimeAsync(500);
      const batch = await pending;
      expect(batch.status).toBe("complete");
      for (const prefix of ["hb_kit_0", "hb_fleet_", "hb_life_test", "hb_life_civic_worker", "hb_kit_predepth", "hb_kit_depth"]) {
        const record = records.find((r) => r.key.startsWith(prefix));
        expect(record, prefix).toBeDefined();
        if (prefix !== "hb_kit_depth") expect("HB_LITE" in record!.defines).toBe(lite);
      }
      const shadow = records.find((r) => r.key.startsWith("hb_kit_depth"))!;
      expect(shadow.target).not.toBe(h.input); expect(shadow.target?.depthTexture?.compareFunction).toBe(THREE.LessEqualCompare);
      expect(mats.featureIdentity().lite).toBe(false);
      expect([kit, life, fleet.material, workers.mesh.material as THREE.Material].map((m) => m.version)).toEqual(versions);
      batch.dispose();
    }
    workers.dispose(); life.dispose(); fleet.material.dispose(); fleet.depth.dispose(); geometry.dispose();
    for (const uniform of [fleetUniforms.uFleetData, fleetUniforms.uFleetPaint, fleetUniforms.uEmblems, fleetUniforms.uBoards]) uniform.value.dispose();
    h.preparation.dispose(); mats.dispose();
  });

  it("prepares a woodblock Low variant clone-locally without invalidating live materials", async () => {
    const h = harness(false), mats = new WoodblockMaterials(createWorldUniforms());
    const live = mats.surface("arch"), mesh = new THREE.Mesh(new THREE.BoxGeometry(), live);
    h.scene.add(mesh);
    const version = live.version, generation = mats.generation;
    const compile = h.renderer.compile.getMockImplementation()!;
    let compiledDefines: Record<string, unknown> | undefined, compiledKey = "";
    h.renderer.compile.mockImplementation((object, camera, targetScene) => {
      compile(object, camera, targetScene);
      const material = (object as THREE.Mesh).material as THREE.ShaderMaterial;
      compiledDefines = { ...material.defines };
      compiledKey = material.customProgramCacheKey();
    });
    const pending = h.preparation.prepareWorld(() => mats.preparationScope(true));
    await vi.advanceTimersByTimeAsync(100);
    const batch = await pending;
    expect(compiledDefines).toHaveProperty("HB_LITE");
    expect(compiledKey).toContain("HB_LITE");
    expect(live.defines).not.toHaveProperty("HB_LITE");
    expect(live.version).toBe(version);
    expect(mats.generation).toBe(generation);
    expect(mesh.material).toBe(live);
    batch.dispose(); mats.dispose(); h.preparation.dispose();
  });

  it("reuses material signatures across passes, recomputing only what needsUpdate or a tier scope changed", async () => {
    const h = harness(false);
    const geometry = new THREE.BoxGeometry();
    const shared = new THREE.MeshBasicMaterial(), other = new THREE.MeshStandardMaterial();
    let lite = false;
    const tiered = new THREE.ShaderMaterial({ vertexShader: "void main(){gl_Position=vec4(0.);}", fragmentShader: "void main(){}" });
    (tiered as unknown as Record<symbol, unknown>)[PREPARATION_DEFINES] = () => (lite ? { HB_LITE: "" } : undefined);
    for (let i = 0; i < 50; i++) h.scene.add(new THREE.Mesh(geometry, shared));
    h.scene.add(new THREE.Mesh(geometry, other), new THREE.Mesh(geometry, tiered));
    const pass = async (scope?: () => () => void) => {
      const pending = h.preparation.prepareWorld(scope);
      await vi.advanceTimersByTimeAsync(200);
      const batch = await pending;
      batch.dispose();
    };
    await pass();
    expect(h.preparation.signatureStats).toMatchObject({ hits: 0, misses: 3, shaders: 2 });
    expect(h.renderer.compile).toHaveBeenCalledTimes(3);
    await pass();                           // unchanged: every material reused, the same variants compiled
    expect(h.preparation.signatureStats).toMatchObject({ hits: 3, misses: 3, shaders: 2 });
    expect(h.renderer.compile).toHaveBeenCalledTimes(6);
    shared.needsUpdate = true;              // a live program change is re-fingerprinted
    await pass();
    expect(h.preparation.signatureStats).toMatchObject({ hits: 5, misses: 4 });
    const compiled: Array<Record<string, unknown>> = [];
    const compile = h.renderer.compile.getMockImplementation()!;
    h.renderer.compile.mockImplementation((object, camera, scene) => {
      compile(object, camera, scene);
      const material = (object as THREE.Mesh).material as THREE.ShaderMaterial;
      if (material.vertexShader === tiered.vertexShader) compiled.push({ ...material.defines });
    });
    await pass(() => { lite = true; return () => { lite = false; }; }); // the Low scope never reuses the High entry
    expect(h.preparation.signatureStats).toMatchObject({ hits: 7, misses: 5 });
    expect(compiled).toEqual([{ HB_LITE: "" }]);
    await pass();
    expect(h.preparation.signatureStats).toMatchObject({ hits: 9, misses: 6 });
    h.preparation.dispose();
    expect(h.preparation.signatureStats.shaders).toBe(0);
    geometry.dispose();
  });

  it("re-fingerprints from live state after a verification mismatch instead of retrying a stale signature", async () => {
    const h = harness(false);
    const material = new THREE.MeshBasicMaterial(), mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    h.scene.add(mesh);
    const first = h.preparation.prepareWorld();
    const superseded = expect(first).rejects.toMatchObject({ name: "AbortError" });
    material.transparent = true;            // changed after collection, without needsUpdate
    await vi.advanceTimersByTimeAsync(100);
    await superseded;
    const second = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(100);
    const batch = await second;
    expect(batch.status).toBe("complete");
    expect(((h.renderer.compile.mock.calls.at(-1)![0] as THREE.Mesh).material as THREE.Material).transparent).toBe(true);
    batch.dispose(); h.preparation.dispose(); mesh.geometry.dispose();
  });

  it("bounds the interned shader table, invalidates on transparent toggle and preserves prior shaderIds map on clear", () => {
    const store = new SignatureStore(), material = new THREE.MeshBasicMaterial();
    store.remember(material, "k", "-", "signature");
    store.begin();
    expect(store.lookup(material, "k", "-")).toBe("signature");
    expect(store.lookup(material, "other", "-")).toBeUndefined();
    material.transparent = true; // toggled without bumping material.version
    expect(store.lookup(material, "k", "-")).toBeUndefined();
    material.transparent = false;
    const prevIds = store.shaderIds;
    for (let i = 0; i <= 2048; i++) store.shaderIds.set(`shader ${i}`, i + 1);
    store.begin();
    expect(store.shaderIds).not.toBe(prevIds);
    expect(prevIds.size).toBeGreaterThan(2048);
    expect(store.shaderIds.size).toBe(0);
    expect(store.lookup(material, "k", "-")).toBeUndefined();
    expect(store).toMatchObject({ hits: 1, misses: 3 });
    material.dispose();
  });

  it("keeps a rejected candidate out of the live engine's validity with the production hook installed", async () => {
    const h = harness(false), graphics = new GraphicsValidity();
    // production order: the engine owns the renderer's hook before the preparation service exists
    const uninstall = graphics.install(h.ctx.renderer);
    h.ctx.services.set("graphics-validity", graphics);
    const fail = () => h.renderer.debug.onShaderError?.({} as WebGLRenderingContext, {} as Parameters<NonNullable<THREE.WebGLRenderer["debug"]["onShaderError"]>>[1], {} as WebGLShader, {} as WebGLShader);
    h.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    h.reflected.mockImplementationOnce(fail);
    const rejected = expect(h.preparation.prepareWorld()).rejects.toMatchObject({ code: "shader" });
    await vi.advanceTimersByTimeAsync(100); await rejected;
    expect(() => graphics.assertValid()).not.toThrow();
    expect(() => assertShaderReady(h.ctx.renderer)).not.toThrow();
    // the healthy engine keeps preparing
    const next = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(100);
    (await next).dispose();
    // a live draw or bake that fails to link is still fatal
    fail();
    expect(() => assertShaderReady(h.ctx.renderer)).toThrowError("shader");
    await expect(Promise.all([h.preparation.prepareWorld(), vi.advanceTimersByTimeAsync(100)])).rejects.toMatchObject({ code: "shader" });
    uninstall(); expect(h.renderer.debug.onShaderError).toBeNull();
    h.preparation.dispose();
  });

  it("runs staggered detached groups beside a world batch without mutual aborts", async () => {
    const h = harness(true), order: string[] = [];
    const group = () => { const g = new THREE.Group(); g.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())); return g; };
    h.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })));
    const generation = h.preparation.generation;
    const world = h.preparation.prepareWorld().then((batch) => { order.push("world"); batch.dispose(); });
    const pending = [world];
    for (let i = 0; i < 4; i++) {
      pending.push(h.preparation.prepareGroup(group()).then(() => { order.push(`group ${i}`); }));
      await vi.advanceTimersByTimeAsync(20);
    }
    const compiled = h.renderer.compile.mock.calls.length;
    h.ready.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(200);
    await Promise.all(pending);
    expect(order).toHaveLength(5);
    expect(h.renderer.compile).toHaveBeenCalledTimes(compiled); // nothing was thrown away and compiled again
    expect(h.preparation.generation).toBe(generation + 4); // tier batches still learn of each published root
    h.preparation.dispose();
  });

  it("supersedes detached groups only when shared state changes", async () => {
    const h = harness(true), root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    const pending = h.preparation.prepareGroup(root);
    await vi.advanceTimersByTimeAsync(40);
    expect(h.renderer.compile).toHaveBeenCalledTimes(1);
    h.preparation.invalidateWorld(); await vi.advanceTimersByTimeAsync(40);
    expect(h.renderer.compile).toHaveBeenCalledTimes(1);
    h.preparation.invalidate(); await vi.advanceTimersByTimeAsync(40);
    expect(h.renderer.compile).toHaveBeenCalledTimes(2);
    h.ready.mockReturnValue(true); await vi.advanceTimersByTimeAsync(100);
    await pending; h.preparation.dispose();
  });

  it("pauses the preparation deadline while the tab is hidden", async () => {
    const page = Object.assign(new EventTarget(), { hidden: true });
    vi.stubGlobal("document", page);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(true);
    for (const side of [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide]) h.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ side })));
    const pending = h.preparation.prepareWorld();
    await vi.advanceTimersByTimeAsync(40_000);
    page.hidden = false; page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(20_000);
    page.hidden = true; page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(warn).not.toHaveBeenCalled();
    page.hidden = false; page.dispatchEvent(new Event("visibilitychange"));
    h.ready.mockReturnValue(true); await vi.advanceTimersByTimeAsync(100);
    const batch = await pending;
    expect(batch.status).toBe("complete"); expect(h.renderer.compile).toHaveBeenCalledTimes(3);
    batch.dispose(); h.preparation.dispose();
  });

  it("still times out after 30 s of visible time across a hidden interval", async () => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("document", page);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(true);
    h.scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    const settled = vi.fn(), pending = h.preparation.prepareWorld().then((batch) => { settled(batch.status); return batch; });
    await vi.advanceTimersByTimeAsync(20_000);
    page.hidden = true; page.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(60_000);
    page.hidden = false; page.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(9_000);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(settled).toHaveBeenCalledWith("timed-out");
    (await pending).dispose(); h.preparation.dispose();
  });

  it("retries detached roots, then shows them, and rethrows real failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {}), root = new THREE.Group();
    const abort = new DOMException("superseded", "AbortError"), prepareGroup = vi.fn(async () => { throw abort; });
    await expect(prepareDetached({ prepareGroup }, root, "flora", () => false)).resolves.toBe(true);
    expect(prepareGroup).toHaveBeenCalledTimes(3); expect(warn).toHaveBeenCalledOnce();
    await expect(prepareDetached({ prepareGroup }, root, "flora", () => true)).resolves.toBe(false);
    await expect(prepareDetached({ prepareGroup: async () => { throw new Error("no memory"); } }, root, "flora", () => false)).rejects.toThrow("no memory");
  });
});
