import * as THREE from "three";
import type { EffectComposer } from "postprocessing";
import { afterEach, expect, it, vi } from "vitest";
import { GpuPassProfiler } from "./gpu-passes";

afterEach(() => vi.unstubAllGlobals());

const timerGl = (extensions: string[] = []) => ({
  RENDERER: 1, VERSION: 2, QUERY_RESULT_AVAILABLE: 3, QUERY_RESULT: 4,
  getExtension: (name: string) => name === "EXT_disjoint_timer_query_webgl2" ? { TIME_ELAPSED_EXT: 5, GPU_DISJOINT_EXT: 6 } : null,
  getParameter: (name: number) => name === 6 ? false : "test",
  getSupportedExtensions: () => extensions,
  createQuery: () => ({}), beginQuery: vi.fn(), endQuery: vi.fn(), deleteQuery: vi.fn(),
  getQueryParameter: (_q: unknown, name: number) => name === 3 ? true : 1000000,
  drawElements: vi.fn(), drawArrays: vi.fn(), drawArraysInstanced: vi.fn(), drawElementsInstanced: vi.fn(), clear: vi.fn(), blitFramebuffer: vi.fn(), generateMipmap: vi.fn(),
});
it("leaves rendering alone without timer queries and reports no samples", () => {
  const draw = vi.fn(), render = vi.fn();
  const gl = { getExtension: () => null, getParameter: () => "", getSupportedExtensions: () => [], drawElements: draw };
  const composer = { render };
  vi.stubGlobal("window", {});
  const profile = new GpuPassProfiler({ getContext: () => gl } as unknown as THREE.WebGLRenderer, composer as unknown as EffectComposer);
  expect(gl.drawElements).toBe(draw);
  expect(composer.render).toBe(render);
  expect(profile.snapshot()).toMatchObject({ available: false, sampledFrames: 0, totalMedianMs: null });
  profile.dispose();
});

it("records material and caster submissions, target sizes and capability metadata; restores hooks", () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  mesh.name = "test-hull"; mesh.castShadow = true; scene.add(mesh);
  const before = mesh.onBeforeRender, beforeShadow = mesh.onBeforeShadow;
  const gl = timerGl(["EXT_disjoint_timer_query_webgl2"]);
  const target = new THREE.WebGLRenderTarget(400, 250);
  const renderer = {
    getContext: () => gl, getRenderTarget: () => target, getPixelRatio: () => 1,
    domElement: { width: 1600, height: 1000 }, shadowMap: { render: vi.fn() },
    render(_scene: THREE.Scene, _camera: THREE.Camera) {
      mesh.onBeforeShadow(renderer as unknown as THREE.WebGLRenderer, scene, camera, camera, mesh.geometry, mesh.material, new THREE.Group());
      gl.drawElements();
      mesh.onAfterShadow(renderer as unknown as THREE.WebGLRenderer, scene, camera, camera, mesh.geometry, mesh.material, new THREE.Group());
      mesh.onBeforeRender(renderer as unknown as THREE.WebGLRenderer, scene, camera, mesh.geometry, mesh.material, new THREE.Group());
      gl.drawElements();
      mesh.onAfterRender(renderer as unknown as THREE.WebGLRenderer, scene, camera, mesh.geometry, mesh.material, new THREE.Group());
    },
  };
  vi.stubGlobal("window", { __harbour: { ctx: { scene } }, __harbourStats: { quality: "high" } });
  const composer = { passes: [], render: () => renderer.render(scene, camera) };
  const profile = new GpuPassProfiler(renderer as unknown as THREE.WebGLRenderer, composer as unknown as EffectComposer);
  for (let i = 0; i < 12; i++) composer.render();
  const snapshot = profile.snapshot();
  expect(snapshot.sampledFrames).toBeGreaterThan(0);
  expect(snapshot.capabilities.extensions).toEqual(["EXT_disjoint_timer_query_webgl2"]);
  expect(Object.values(snapshot.targets)).toContainEqual({ width: 400, height: 250 });
  expect(snapshot.samples.some((s) => Object.keys(s.submissions).some((key) => key.includes("caster:test-hull")))).toBe(true);
  expect(snapshot.passes["scene/test-hull"].activeSamples).toBe(snapshot.sampledFrames);
  profile.reset();
  expect(profile.snapshot().samples).toEqual([]);
  profile.dispose();
  expect(mesh.onBeforeRender).toBe(before); expect(mesh.onBeforeShadow).toBe(beforeShadow);
  target.dispose(); mesh.geometry.dispose(); mesh.material.dispose();
});

it("P0-01: keeps every draw inside the shadow pass attributed to \"shadow\" when a BatchedMesh-style caster calls onBeforeRender", () => {
  /** three r186 BatchedMesh.onBeforeShadow runs this.onBeforeRender (its multi-draw prep) with the depth material. */
  class BatchedCaster extends THREE.Mesh {
    override onBeforeShadow(renderer: THREE.WebGLRenderer, _object: THREE.Object3D, _camera: THREE.Camera, shadowCamera: THREE.Camera,
      geometry: THREE.BufferGeometry, depthMaterial: THREE.Material): void {
      this.onBeforeRender(renderer, null as unknown as THREE.Scene, shadowCamera, geometry, depthMaterial, null as unknown as THREE.Group);
    }
  }
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const fleet = new BatchedCaster(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  const hull = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  const group = new THREE.Group();
  group.name = "harbour-fleet"; fleet.name = "fleet"; hull.name = "hull";
  fleet.castShadow = hull.castShadow = true;
  group.add(fleet); scene.add(group, hull);
  const prep = vi.fn();
  fleet.onBeforeRender = prep;   // the batched multi-draw preparation must still run inside the shadow pass
  const gl = timerGl();
  const depthMaterial = new THREE.MeshDepthMaterial();
  const casters = [fleet, hull, fleet];   // the batched fleet first: every later caster draw must stay "shadow"
  const r = renderer();
  function renderer() {
    const self = {
      getContext: () => gl, getRenderTarget: () => null, getPixelRatio: () => 1,
      domElement: { width: 1600, height: 1000 },
      shadowMap: {
        render() {
          for (const c of casters) {
            c.onBeforeShadow(self as unknown as THREE.WebGLRenderer, scene, camera, camera, c.geometry, depthMaterial, new THREE.Group());
            gl.drawElements();
            c.onAfterShadow(self as unknown as THREE.WebGLRenderer, scene, camera, camera, c.geometry, depthMaterial, new THREE.Group());
          }
        },
      },
      render(_scene: THREE.Scene, _camera: THREE.Camera) {
        self.shadowMap.render();
        for (const c of [fleet, hull]) {
          c.onBeforeRender(self as unknown as THREE.WebGLRenderer, scene, camera, c.geometry, c.material as THREE.Material, new THREE.Group());
          gl.drawElements();
          c.onAfterRender(self as unknown as THREE.WebGLRenderer, scene, camera, c.geometry, c.material as THREE.Material, new THREE.Group());
        }
      },
    };
    return self;
  }
  vi.stubGlobal("window", { __harbour: { ctx: { scene } }, __harbourStats: { quality: "high" } });
  const composer = { passes: [], render: () => r.render(scene, camera) };
  const profile = new GpuPassProfiler(r as unknown as THREE.WebGLRenderer, composer as unknown as EffectComposer);
  for (let i = 0; i < 24; i++) composer.render();
  const snapshot = profile.snapshot();
  expect(snapshot.sampledFrames).toBeGreaterThan(0);
  for (const sample of snapshot.samples) {
    const draws = (prefix: string) => Object.entries(sample.submissions).filter(([k]) => k.startsWith(prefix)).reduce((a, [, n]) => a + n, 0);
    expect(draws("shadow/")).toBe(3);
    expect(draws("scene/harbour-fleet/")).toBe(1);   // its own colour draw only
    expect(draws("scene/hull/")).toBe(1);
    expect(Object.keys(sample.submissions).some((k) => k.startsWith("shadow/") && k.includes("caster:fleet"))).toBe(true);
  }
  expect(snapshot.passes.shadow.activeSamples).toBe(snapshot.sampledFrames);
  expect(prep).toHaveBeenCalledTimes(24 * 3);   // 2 shadow casts + 1 colour draw a frame
  profile.dispose();
  fleet.geometry.dispose(); hull.geometry.dispose(); depthMaterial.dispose();
  (fleet.material as THREE.Material).dispose(); (hull.material as THREE.Material).dispose();
});

it("restores and forgets meshes that left the scene", () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), mesh = new THREE.Mesh();
  scene.add(mesh);
  const before = mesh.onBeforeRender;
  const renderer = {
    getContext: () => timerGl(), getRenderTarget: () => null, getPixelRatio: () => 1,
    domElement: { width: 16, height: 10 }, shadowMap: { render: vi.fn() }, render: vi.fn(),
  };
  vi.stubGlobal("window", { __harbour: { ctx: { scene } }, __harbourStats: { quality: "high" } });
  const composer = { passes: [], render: () => renderer.render(scene, camera) };
  const profile = new GpuPassProfiler(renderer as unknown as THREE.WebGLRenderer, composer as unknown as EffectComposer);
  const hooked = (profile as unknown as { hooked: Map<THREE.Object3D, unknown> }).hooked;
  composer.render();
  expect(hooked.has(mesh)).toBe(true); expect(mesh.onBeforeRender).not.toBe(before);
  profile.reset(); expect(hooked.has(mesh)).toBe(true);
  mesh.removeFromParent(); profile.reset();
  expect(hooked.size).toBe(0); expect(mesh.onBeforeRender).toBe(before);
  profile.dispose();
});
