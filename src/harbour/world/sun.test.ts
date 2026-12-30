import type { Services } from "../engine/services";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import { TIERS } from "../engine/quality";
import { woodblockGlobals } from "./shaders/woodblock";
import { NO_SHADOW, releaseWorldPlaceholderTextures, SEA_SHADOW_MASK_MAX, SeaShadowMask, seaShadowMaskSize, sunShadowUniforms } from "./sun-shadow";
import { castFadeUniforms } from "./shadow-casters";
import { createShadowTarget, SHADOW_DISTANCE, shadowDistance, SunRig } from "./sun";
import { IslandSystem } from "./island-system";
import { WoodblockMaterials } from "./woodblock-materials";
import type { FrameState } from "../engine/types";

/** The archipelago's handoff (its woodblock materials), stubbed so IslandSystem.update can be driven alone. */
const handoff = vi.hoisted(() => ({ current: null as null | { materials: { update(ctx: unknown): void } } }));
vi.mock("./archipelago-system", () => ({ archipelagoHandoff: () => handoff.current }));

afterEach(() => { vi.restoreAllMocks(); handoff.current = null; });

function spySeaMask(rig: SunRig) {
  vi.spyOn(rig as unknown as { fitShadow(): boolean }, "fitShadow").mockReturnValue(false);
  return vi.spyOn(SeaShadowMask.prototype, "resolve").mockReturnValue(true);
}

describe("sea-shadow consumer ownership", () => {
  it("does no low-tier allocation/resolve/mips and resumes only with a completed matching map", () => {
    const rig = new SunRig(1024), quality = { settings: TIERS.low };
    const renderer = { shadowMap: { needsUpdate: false, autoUpdate: false } };
    const ctx = { uniforms: createWorldUniforms(), services: new Map<string, unknown>([["quality", quality], ["ocean", {}]]) as Services, renderer, camera: new THREE.PerspectiveCamera() } as unknown as EngineContext;
    const resolve = spySeaMask(rig);
    const lowMap = new THREE.WebGLRenderTarget(1024, 1024); lowMap.depthTexture = new THREE.DepthTexture(1024, 1024);
    rig.key.shadow.map = lowMap;
    for (let i = 0; i < 5; i++) { renderer.shadowMap.needsUpdate = false; rig.update(ctx, 1 / 60); }
    expect(resolve).not.toHaveBeenCalled(); expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(0);
    const mask = (rig as unknown as { seaMask: { rt: unknown } }).seaMask;
    expect(mask.rt).toBeNull();

    quality.settings = TIERS.medium;
    renderer.shadowMap.needsUpdate = true;
    rig.update(ctx, 0); // A pending map must not enable sampling an old mask.
    expect(resolve).not.toHaveBeenCalled(); expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(0);
    const map = new THREE.WebGLRenderTarget(2048, 2048); map.depthTexture = new THREE.DepthTexture(2048, 2048);
    rig.key.shadow.map = map;
    const matching = rig.key.shadow.matrix.clone().makeTranslation(3, 4, 5);
    rig.key.shadow.matrix.copy(matching);
    renderer.shadowMap.needsUpdate = false;
    rig.update(ctx, 0);
    expect(resolve).toHaveBeenLastCalledWith(ctx.renderer, map.depthTexture, 2048, matching);
    expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(1);

    quality.settings = TIERS.low; rig.update(ctx, 0);
    expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(0); expect(mask.rt).toBeNull();
    const count = resolve.mock.calls.length;
    quality.settings = TIERS.high; rig.update(ctx, 0); // New map size destroys the old depth attachment.
    expect(resolve).toHaveBeenCalledTimes(count); expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(0);
    const richer = new THREE.WebGLRenderTarget(4096, 4096); richer.depthTexture = new THREE.DepthTexture(4096, 4096);
    rig.key.shadow.map = richer; renderer.shadowMap.needsUpdate = false;
    rig.update(ctx, 0);
    expect(resolve).toHaveBeenLastCalledWith(ctx.renderer, richer.depthTexture, 4096, rig.key.shadow.matrix);
    expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(1);
    ctx.services.delete("ocean"); rig.update(ctx, 0);
    expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(0);
    rig.dispose();

    // Constructed target is never resolved before finalize asks three to draw it (even after ocean attaches late).
    resolve.mockClear();
    const s = stage("medium");
    spySeaMask(s.rig);
    s.rig.update(s.ctx, 0);
    (s.ctx.services as unknown as Map<string, unknown>).set("ocean", {});
    s.rig.update(s.ctx, 0);
    expect(resolve).not.toHaveBeenCalled();
    beforeRender(s.scene, s.renderer, s.camera);
    expect(s.renderer.shadowMap.needsUpdate).toBe(true);
    s.frame(1 / 60);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenLastCalledWith(s.ctx.renderer, s.rig.key.shadow.map!.depthTexture, 2048, s.rig.key.shadow.matrix);
    s.rig.dispose();
  });
});

/** three's call of a Scene's hook (renderer, scene, camera, target), before it renders the shadow map. */
function beforeRender(scene: THREE.Scene, renderer: unknown, camera: THREE.Camera): void {
  (scene.onBeforeRender as unknown as (r: unknown, s: THREE.Scene, c: THREE.Camera, t: null) => void)(renderer, scene, camera, null);
}

/** A rig in a scene (finalize runs from scene.onBeforeRender, as three calls it before the shadow pass). */
function stage(tier: "high" | "medium" | "low", services: Array<[string, unknown]> = []) {
  const rig = new SunRig(TIERS[tier].shadowMapSize), quality = { settings: TIERS[tier] };
  const renderer = { shadowMap: { needsUpdate: false, autoUpdate: true }, domElement: { clientHeight: 1000 } };
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(25, 1.6, 1, 20000);
  camera.position.set(410, 285, 410); camera.lookAt(-110, 20, -99); camera.updateMatrixWorld();
  const rigState = { distance: 650 };
  const ctx = { uniforms: createWorldUniforms(), services: new Map<string, unknown>([["quality", quality], ...services]) as unknown as Services,
    renderer, camera, scene, rig: rigState } as unknown as EngineContext;
  scene.add(rig.group);
  /** One engine frame: systems update (the rig first), then three renders (scene.onBeforeRender → finalize). */
  const frame = (dt: number, between?: () => void) => {
    renderer.shadowMap.needsUpdate = false;
    rig.update(ctx, dt);
    between?.();
    scene.updateMatrixWorld();
    beforeRender(scene, renderer, camera);
    return renderer.shadowMap.needsUpdate;
  };
  return { rig, quality, renderer, scene, camera, ctx, rigState, frame };
}

function caster(name: string) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4), new THREE.MeshStandardMaterial());
  mesh.name = name; mesh.castShadow = true;
  return mesh;
}

describe("B10 shadow cadence", () => {
  it.each(["high", "medium", "low"] as const)("keeps %s cadence/minimum frames while a dynamic caster is in the map, with immediate fit and tier invalidation", (tier) => {
    const s = stage(tier), hulls = caster("hulls");
    s.scene.add(hulls); s.rig.casters.dynamic(hulls);
    const fit = vi.spyOn(s.rig as unknown as { fitShadow(): boolean }, "fitShadow").mockReturnValue(false);
    expect(s.frame(0)).toBe(true);
    expect(s.frame(1)).toBe(false); // Even a one-second frame cannot bypass the two-frame interval guard.
    expect(s.frame(0)).toBe(true);
    expect(s.frame(0)).toBe(false);
    expect(s.frame(TIERS[tier].shadowInterval - 1e-6)).toBe(false);
    expect(s.frame(2e-6)).toBe(true);
    fit.mockReturnValueOnce(true);
    expect(s.frame(0)).toBe(true); // A fit change bypasses the interval and minimum-frame guards.
    expect(s.rig.stats.reason).toBe("fit");
    const other = tier === "high" ? "medium" : "high";
    s.quality.settings = TIERS[other];
    expect(s.frame(0)).toBe(true); // ...and so does a tier change
    expect(s.rig.stats.reason).toBe("tier");
    expect(s.rig.key.shadow.mapSize.toArray()).toEqual([TIERS[other].shadowMapSize, TIERS[other].shadowMapSize]);
    expect(s.frame(0)).toBe(false); // P0-02: every tier keeps the two-frame guard on the cadence alone
    expect(s.renderer.shadowMap.autoUpdate).toBe(false);
    s.rig.dispose();
  });

  it("P0-02: High refreshes a live map at 30 Hz while the camera holds, and at once on a pan; the reason histogram counts both", () => {
    const s = stage("high"), hulls = caster("hulls");
    s.scene.add(hulls); s.rig.casters.dynamic(hulls);
    const fit = vi.spyOn(s.rig as unknown as { fitShadow(): boolean }, "fitShadow").mockReturnValue(false);
    expect(s.frame(0)).toBe(true);
    const rendered = Array.from({ length: 60 }, () => s.frame(1 / 60));
    expect(rendered.filter(Boolean)).toHaveLength(30);           // one second at 60 fps: 30 live renders
    expect(rendered.every((r, i) => r === (i % 2 === 1))).toBe(true);
    // orbiting: every frame moves the fit, every frame re-renders (no stutter, no saving)
    fit.mockReturnValue(true);
    for (let i = 0; i < 10; i++) expect(s.frame(1 / 60)).toBe(true);
    expect(s.rig.stats.byReason).toEqual({ tier: 1, fit: 10, casters: 0, live: 30 });
    expect(s.rig.stats.renders).toBe(41);
    s.rig.dispose();
  });
});

describe("P0-04 shadow target: R8 colour beside three's PCF depth texture", () => {
  it("mirrors three's r186 PCF shadow-map construction, which builds its own target only while none is assigned", () => {
    const src = readFileSync(createRequire(import.meta.url).resolve("three/src/renderers/webgl/WebGLShadowMap.js"), "utf8");
    expect(src).toContain("if ( shadow.map === null || typeChanged === true ) {");
    expect(src).toContain("shadow.map.depthTexture = new DepthTexture( _shadowMapSize.x, _shadowMapSize.y, UnsignedIntType );");
    expect(src).toContain("shadow.map.depthTexture.name = light.name + '.shadowMap';");
    expect(src).toContain("shadow.map.depthTexture.format = DepthFormat;");
    expect(src).toContain("shadow.map.depthTexture.compareFunction = reversedDepthBuffer ? GreaterEqualCompare : LessEqualCompare;");
    expect(src).toContain("shadow.map.depthTexture.minFilter = LinearFilter;");
    expect(src).toContain("shadow.map.depthTexture.magFilter = LinearFilter;");
    // three samples the depth texture of a PCF map (WebGLLights): only an RGFormat (VSM) colour texture is ever read
    const lights = readFileSync(createRequire(import.meta.url).resolve("three/src/renderers/webgl/WebGLLights.js"), "utf8");
    expect(lights).toContain("light.shadow.map.texture.format === RGFormat");
    expect(lights).toContain("light.shadow.map.depthTexture || light.shadow.map.texture");

    const t = createShadowTarget(4096, "");
    expect([t.width, t.height]).toEqual([4096, 4096]);
    expect(t.texture.format).toBe(THREE.RedFormat);
    expect(t.texture.type).toBe(THREE.UnsignedByteType);
    expect(t.textures).toHaveLength(1);
    const d = t.depthTexture!;
    expect(d.type).toBe(THREE.UnsignedIntType);
    expect(d.format).toBe(THREE.DepthFormat);
    expect(d.name).toBe(".shadowMap");
    expect(d.compareFunction).toBe(THREE.LessEqualCompare);
    expect([d.minFilter, d.magFilter]).toEqual([THREE.LinearFilter, THREE.LinearFilter]);
    expect(createShadowTarget(8, "key", true).depthTexture!.compareFunction).toBe(THREE.GreaterEqualCompare);
    // colour bytes per texel: RGBA8 4 → R8 1 (4096²: 64 → 16 MiB, −48 MiB)
    expect((4096 * 4096 * (4 - 1)) / 2 ** 20).toBe(48);
    t.dispose();
  });

  it("assigns it at construction and after every tier change (never leaving three to build its RGBA8 default)", () => {
    const s = stage("high");
    const first = s.rig.key.shadow.map!;
    expect(first.texture.format).toBe(THREE.RedFormat);
    expect(first.width).toBe(4096);
    s.frame(0);
    expect(s.rig.key.shadow.map).toBe(first);   // same size: kept
    const disposed = vi.fn();
    first.addEventListener("dispose", disposed);
    for (const tier of ["medium", "low", "high"] as const) {
      s.quality.settings = TIERS[tier];
      s.frame(0);
      const map = s.rig.key.shadow.map!;
      expect(map.texture.format).toBe(THREE.RedFormat);
      expect([map.width, map.depthTexture!.image.width]).toEqual([TIERS[tier].shadowMapSize, TIERS[tier].shadowMapSize]);
      expect(map.depthTexture!.compareFunction).toBe(THREE.LessEqualCompare);
    }
    expect(disposed).toHaveBeenCalledTimes(1);
    s.rig.dispose();
  });

  it("rebuilds with the GreaterEqual compare on a reversed depth buffer, and never resolves the sea mask from an unrendered target", () => {
    const s = stage("high", [["ocean", {}]]);
    const resolve = spySeaMask(s.rig);
    (s.renderer as unknown as { state: unknown }).state = { buffers: { depth: { getReversed: () => true } } };
    s.renderer.shadowMap.needsUpdate = false;
    s.rig.update(s.ctx, 0);
    expect(s.rig.key.shadow.map!.depthTexture!.compareFunction).toBe(THREE.GreaterEqualCompare);
    expect(resolve).not.toHaveBeenCalled();
    expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(0);
    s.rig.dispose();
  });
});

describe("woodblock key-shadow binding follows the live shadow target", () => {
  it("cold start and High -> Medium -> Low bind the rig's live depth texture and matrix, never a stale or disposed one", () => {
    const island = new IslandSystem(), rig = island.sun, uniforms = createWorldUniforms();
    const mats = new WoodblockMaterials(uniforms);
    handoff.current = { materials: mats };
    const quality = { settings: TIERS.medium };
    const renderer = { shadowMap: { needsUpdate: false, autoUpdate: true }, domElement: { clientHeight: 1000 } };
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(25, 1.6, 1, 20000);
    camera.position.set(410, 285, 410); camera.lookAt(-110, 20, -99); camera.updateMatrixWorld();
    const ctx = { uniforms, services: new Map<string, unknown>([["quality", quality], ["sun", rig]]) as unknown as Services,
      renderer, camera, scene, rig: { distance: 650 }, timeOfDay: { hour: 12 } } as unknown as EngineContext;
    scene.add(rig.group);
    // a disposed target takes its depth texture with it (three's deallocateRenderTarget)
    const disposed = new Set<THREE.Texture>(), watched = new Set<THREE.RenderTarget>();
    const watch = () => {
      const target = rig.key.shadow.map!;
      if (watched.has(target)) return;
      watched.add(target);
      target.addEventListener("dispose", () => disposed.add(target.depthTexture!));
    };
    watch();
    const initial = rig.key.shadow.map!.depthTexture!;   // the constructor's 4096² target (version 0, never drawn)
    expect(initial.image.width).toBe(4096);
    const frame = () => {
      island.update({ delta: 1 / 60 } as FrameState, ctx);   // the engine's v3 order: archipelago (no binding), then island
      watch();
      const live = rig.key.shadow.map!.depthTexture!;
      expect(mats.shared.uWbShadow.value).toBe(live);
      expect(disposed.has(mats.shared.uWbShadow.value as THREE.Texture)).toBe(false);
      expect(mats.shared.uWbShadowMat.value).toBe(rig.key.shadow.matrix);   // by reference: finalize updates it in place
      expect((mats.shared.uWbShadowP.value as THREE.Vector4).x).toBe(1);
      beforeRender(scene, renderer, camera);
      return live;
    };
    // cold start on Medium: the rig swaps the 4096² target for 2048² before the surfaces read it
    const cold = frame();
    expect(cold).not.toBe(initial);
    expect(disposed.has(initial)).toBe(true);
    expect(cold.image.width).toBe(TIERS.medium.shadowMapSize);
    for (const tier of ["high", "medium", "low"] as const) {
      const before = rig.key.shadow.map!.depthTexture!;
      quality.settings = TIERS[tier];
      const live = frame();
      expect(live.image.width).toBe(TIERS[tier].shadowMapSize);
      if (TIERS[tier].shadowMapSize !== before.image.width) {
        expect(live).not.toBe(before);
        expect(disposed.has(before)).toBe(true);
      }
      frame();   // a held frame keeps the same live binding
    }
    rig.dispose();
    mats.dispose();
  });
});

describe("P0-02 SeaShadowMask", () => {
  it("caps the mask at 1024² (half the map below that) and names its pass and target for attribution", () => {
    expect(SEA_SHADOW_MASK_MAX).toBe(1024);
    expect([4096, 2048, 1024, 256].map(seaShadowMaskSize)).toEqual([1024, 1024, 512, 256]);
    const mask = new SeaShadowMask();
    const internal = mask as unknown as { rt: THREE.WebGLRenderTarget | null; pass: { material: THREE.ShaderMaterial; render(): void } };
    const render = vi.spyOn(internal.pass, "render").mockImplementation(() => {});
    expect(internal.pass.material.name).toBe("SeaShadowMask");
    // world (x, 0, z) → uv: u = 0.001 x + 0.5, v = 0.001 z + 0.5
    const m = new THREE.Matrix4().set(0.001, 0, 0, 0.5, 0, 0, 0.001, 0.5, 0, 1, 0, 0.5, 0, 0, 0, 1);
    expect(mask.resolve({} as THREE.WebGLRenderer, new THREE.Texture(), 4096, m)).toBe(true);
    expect(render).toHaveBeenCalledTimes(1);
    expect([internal.rt!.width, internal.rt!.height]).toEqual([1024, 1024]);
    expect(internal.rt!.texture.name).toBe("SeaShadowMask");
    expect(sunShadowUniforms.uSeaShadowT.value).toBeCloseTo(Math.log2(0.001 * 1024), 9);
    mask.dispose();
    expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(0);
  });
});

describe("E05 still shadows", () => {
  it("holds the map while only still casters are in it, at every tier and frame time", () => {
    for (const tier of ["high", "medium", "low"] as const) {
      const s = stage(tier);
      s.scene.add(caster("island"));
      vi.spyOn(s.rig as unknown as { fitShadow(): boolean }, "fitShadow").mockReturnValue(false);
      expect(s.frame(0)).toBe(true);
      for (let i = 0; i < 200; i++) expect(s.frame(i % 3 ? 1 / 60 : 0.5)).toBe(false);
      expect(s.rig.stats).toMatchObject({ renders: 1, holds: 200, live: false });
      s.rig.dispose();
    }
  });

  it("re-renders at once when a dynamic caster enters or leaves the map, and keeps High live while it is in", () => {
    const s = stage("high"), hulls = caster("hulls");
    s.scene.add(caster("island"), hulls); s.rig.casters.dynamic(hulls);
    hulls.castShadow = false;
    vi.spyOn(s.rig as unknown as { fitShadow(): boolean }, "fitShadow").mockReturnValue(false);
    s.frame(0);
    expect(s.frame(1 / 60)).toBe(false);
    expect(s.frame(1 / 60, () => { hulls.castShadow = true; })).toBe(true);   // entry (the fleet's zoom gate, after the rig)
    for (let i = 0; i < 6; i++) expect(s.frame(1 / 60)).toBe(i % 2 === 1);  // High: 30 Hz while live (P0-02)
    expect(s.rig.stats.reason).toBe("live");
    expect(s.frame(1 / 60, () => { hulls.castShadow = false; })).toBe(true);  // exit: once more, without the hulls
    expect(s.frame(1 / 60)).toBe(false);
    s.rig.dispose();
  });

  it("re-renders for a sun drift beyond 0.002 rad but never for a running clock below it", () => {
    const s = stage("high");
    s.scene.add(caster("island"));
    s.frame(0);
    const sun = s.ctx.uniforms.uSunDir.value, axis = new THREE.Vector3(0, 0, 1);
    sun.applyAxisAngle(axis, 0.0015);
    expect(s.frame(1 / 60)).toBe(false);
    sun.applyAxisAngle(axis, 0.001);
    expect(s.frame(1 / 60)).toBe(true);
    expect(s.rig.stats.reason).toBe("fit");
    expect(s.frame(1 / 60)).toBe(false);
    s.rig.dispose();
  });

  it("does no sea-mask work on held frames and resolves only a completed matching map", () => {
    const s = stage("high", [["ocean", {}]]);
    s.scene.add(caster("island"));
    const resolve = spySeaMask(s.rig);
    const map = new THREE.WebGLRenderTarget(4096, 4096); map.depthTexture = new THREE.DepthTexture(4096, 4096);
    s.rig.key.shadow.map = map;
    expect(s.frame(0)).toBe(true);                 // asked: three renders it this frame (the stage clears needsUpdate)
    expect(resolve).not.toHaveBeenCalled();
    expect(s.frame(1 / 60)).toBe(false);           // the completed map is resolved before anything else is asked
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenLastCalledWith(s.ctx.renderer, map.depthTexture, 4096, s.rig.key.shadow.matrix);
    for (let i = 0; i < 30; i++) s.frame(1 / 60);  // held: neither a shadow render nor a mask resolve
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(sunShadowUniforms.uKeyShadowP.value.x).toBe(1);
    s.rig.dispose();
  });

  it("finalizes once per frame, after the casters, however often the scene renders", () => {
    const s = stage("high"), hulls = caster("hulls");
    s.scene.add(hulls); s.rig.casters.dynamic(hulls);
    s.frame(0);
    const check = vi.spyOn(s.rig.casters, "check");
    s.frame(1 / 60);
    beforeRender(s.scene, s.renderer, s.camera);
    expect(check).toHaveBeenCalledTimes(1);
    s.rig.dispose();
    expect(s.scene.onBeforeRender).toBe(THREE.Object3D.prototype.onBeforeRender);   // detached on dispose
  });

  it("gates the figures at their limit and publishes the figure fade and a world-anchored texel phase", () => {
    const s = stage("high");
    const folk = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 2);
    folk.castShadow = true; s.scene.add(folk);
    s.rig.casters.figures(folk, 1.75);
    s.rigState.distance = 650; s.frame(0);
    expect(folk.castShadow).toBe(false);
    expect(castFadeUniforms.uHbFigureFade.value).toBe(1);
    s.rigState.distance = 290; s.frame(1 / 60);
    expect(folk.castShadow).toBe(true);
    expect(castFadeUniforms.uHbFigureFade.value).toBeGreaterThan(0); expect(castFadeUniforms.uHbFigureFade.value).toBeLessThan(1);
    s.rigState.distance = 200; s.frame(1 / 60);
    expect(castFadeUniforms.uHbFigureFade.value).toBe(0);
    const phase = castFadeUniforms.uHbCastPhase.value.toArray();
    for (const p of phase) { expect(Number.isInteger(p)).toBe(true); expect(p).toBeGreaterThanOrEqual(0); expect(p).toBeLessThan(4); }
    s.rig.dispose();
  });
});

describe("D3-03 shadow distance cap + fade (Decision #6)", () => {
  const BOUNDS = new THREE.Vector4(-768, -768, 768, 768);   // layout.json bounds
  const SPAN = Math.hypot(1536, 1536);

  it("caps at k × rig distance, never under the minimum nor past the bounds' diagonal or 0.9 × far", () => {
    // P1-01 close-up fit (VIS-LIGHT-02): k 1.9, min 75 m
    expect(SHADOW_DISTANCE.k).toBe(1.9);
    expect(SHADOW_DISTANCE.min).toBe(75);
    expect(shadowDistance(136, BOUNDS, 20000)).toBeCloseTo(136 * SHADOW_DISTANCE.k, 9);   // Waterline
    expect(shadowDistance(410, BOUNDS, 20000)).toBeCloseTo(410 * SHADOW_DISTANCE.k, 9);   // Heart / Passage
    expect(shadowDistance(1280, BOUNDS, 20000)).toBeCloseTo(SPAN, 9);                     // Atlas keeps the whole archipelago
    expect(shadowDistance(20, BOUNDS, 20000)).toBe(SHADOW_DISTANCE.min);
    expect(shadowDistance(undefined, BOUNDS, 20000)).toBeCloseTo(SPAN, 9);
    expect(shadowDistance(Number.NaN, BOUNDS, 20000)).toBeCloseTo(SPAN, 9);
    expect(shadowDistance(1280, BOUNDS, 1000)).toBeCloseTo(900, 9);
    expect(SHADOW_DISTANCE.fade[0]).toBeLessThan(SHADOW_DISTANCE.fade[1]);
    expect(SHADOW_DISTANCE.fade[1]).toBeLessThan(1);
  });

  it("fits a far tighter map at the Waterline (upward rays stop at the shadow distance) and publishes the fade, keeping 4096² on High", () => {
    const s = stage("high");
    s.rig.bounds.copy(BOUNDS); s.rig.topY = 60;
    // Waterline: target (-49.2, 46.26, -10.4), 136 m, pitch -17° (looking up), fov 58
    const cam = s.camera, target = new THREE.Vector3(-49.2, 46.26, -10.4);
    cam.fov = 58; cam.updateProjectionMatrix();
    const p = THREE.MathUtils.degToRad(-17), y = THREE.MathUtils.degToRad(21);
    cam.position.set(target.x + Math.sin(y) * Math.cos(p) * 136, target.y + Math.sin(p) * 136, target.z + Math.cos(y) * Math.cos(p) * 136);
    cam.lookAt(target); cam.updateMatrixWorld();
    s.ctx.uniforms.uSunDir.value.set(0.4, 0.75, -0.5).normalize();
    const extent = () => { const c = s.rig.key.shadow.camera; return Math.max(c.right - c.left, c.top - c.bottom); };
    // the old fit: every ray to 0.9 × far, clamped to the bounds
    s.rigState.distance = Number.NaN; s.frame(0);
    const wide = extent(), wideTexel = s.rig.shadowTexelWorld;
    expect(s.rig.shadowFade.end).toBeCloseTo(SPAN * SHADOW_DISTANCE.fade[1], 6);
    s.rigState.distance = 136; s.frame(1 / 60);
    const tight = extent();
    expect(tight).toBeLessThan(wide * 0.7);
    expect(s.rig.shadowTexelWorld).toBeLessThan(wideTexel * 0.7);
    expect(s.rig.key.shadow.mapSize.x).toBe(4096);
    // the fade sits inside the capped fit: fully cast near, gone before the map's edge
    const maxDist = 136 * SHADOW_DISTANCE.k;
    expect(s.rig.shadowFade.start).toBeCloseTo(maxDist * SHADOW_DISTANCE.fade[0], 6);
    expect(s.rig.shadowFade.end).toBeCloseTo(maxDist * SHADOW_DISTANCE.fade[1], 6);
    expect(s.rig.shadowFade.end).toBeLessThan(maxDist);
    expect(s.rig.stats.reason).toBe("fit");
    s.rig.dispose();
  });
});

describe("world placeholders outlive an engine without holding its renderer", () => {
  it("fires dispose on each placeholder and leaves it ready for the next renderer", () => {
    const noShadow = NO_SHADOW;
    const placeholders = [noShadow, sunShadowUniforms.uSeaShadow.value, woodblockGlobals.uWbArchPool.value as THREE.Texture];
    const compare = noShadow.compareFunction, freed = vi.fn(), versions = placeholders.map((t) => t.version);
    for (const t of placeholders) t.addEventListener("dispose", freed);
    releaseWorldPlaceholderTextures();
    expect(freed).toHaveBeenCalledTimes(3);
    expect(noShadow.compareFunction).toBe(compare); expect(compare).not.toBeNull();
    placeholders.forEach((t, i) => { expect(t.version).toBeGreaterThan(versions[i]); t.removeEventListener("dispose", freed); });
  });

  it("reads a view height without a window", () => {
    vi.stubGlobal("innerHeight", undefined);
    const rig = new SunRig(1024);
    const ctx = { camera: new THREE.PerspectiveCamera(), renderer: { domElement: {} } } as unknown as EngineContext;
    expect((rig as unknown as { view(ctx: EngineContext): { viewHeight: number } }).view(ctx).viewHeight).toBe(1);
    rig.dispose(); vi.unstubAllGlobals();
  });
});
