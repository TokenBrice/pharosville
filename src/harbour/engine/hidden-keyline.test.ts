import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { HiddenKeylinePass, KeylineSignals } from "./hidden-keyline";
import { buildOcclusionBVH } from "./bvh";
import { woodblockGlobals } from "../world/shaders/woodblock";

it("tests the nearest dashed silhouette against opaque depth without writing it", () => {
  const pass = new HiddenKeylinePass(), m = pass.material;
  expect(m).toMatchObject({ depthFunc: THREE.GreaterDepth, depthTest: true, depthWrite: false, transparent: true });
  expect(m.uniforms.uInk.value.getHexString()).toBe("092032");
  expect(m.uniforms.uGold.value.getHexString()).toBe("ffe7ab");
  expect(m.fragmentShader).toContain("gl_FragDepth");
  expect(m.fragmentShader).toContain("gl_FragCoord");
  expect(m.fragmentShader).toContain("neighbours");
  expect(m.fragmentShader).toContain("mod(");
  const dispose = vi.spyOn(m,"dispose");
  pass.dispose();
  expect(dispose).toHaveBeenCalledOnce();
});

it("clears only the private mask and restores the original target on failure", () => {
  const pass = new HiddenKeylinePass(), camera = new THREE.PerspectiveCamera();
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh());
  const dst = new THREE.WebGLRenderTarget(720,600);
  let target = dst;
  const renderer = {
    autoClear: true, getRenderTarget: () => target, setRenderTarget: (t: typeof dst) => { target = t; },
    clear: vi.fn(() => expect(target).not.toBe(dst)), render: vi.fn(),
  };
  const run = () => pass.render(renderer as unknown as THREE.WebGLRenderer, camera, scene);
  run();
  expect(renderer.clear).toHaveBeenCalledOnce();
  expect(renderer.render).toHaveBeenCalledTimes(2);
  expect(target).toBe(dst);
  renderer.render.mockImplementationOnce(() => { throw new Error("draw"); });
  expect(run).toThrow("draw");
  expect(target).toBe(dst);
  expect(renderer.autoClear).toBe(true);
  pass.dispose();
  dst.dispose();
});

it("prints exact pigment into the scene-linear buffer: divided by the press exposure, never sRGB-encoded", () => {
  const pass = new HiddenKeylinePass(), m = pass.material;
  expect(m.fragmentShader).not.toContain("linearToSrgb");
  expect(m.fragmentShader).toContain("col / max(uWbExposure");
  expect(m.uniforms.uWbExposure).toBe(woodblockGlobals.uWbExposure);
  pass.dispose();
});

it("skips at zero cost when no proxy is posed", () => {
  const pass = new HiddenKeylinePass(), signals = new KeylineSignals();
  const renderer = { getRenderTarget: vi.fn(), render: vi.fn() };
  pass.render(renderer as unknown as THREE.WebGLRenderer, new THREE.PerspectiveCamera(), signals.scene);
  expect(renderer.getRenderTarget).not.toHaveBeenCalled();
  expect(renderer.render).not.toHaveBeenCalled();
  pass.dispose(); signals.dispose();
});

describe("tracked signal proxies", () => {
  // a 40 m basalt wall across x = 50 between the camera (x = 0) and the ships (x = 100)
  const wall = buildOcclusionBVH(new Float32Array([50, -5, -200, 50, 40, -200, 50, -5, 200, 50, 40, -200, 50, 40, 200, 50, -5, 200]));
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 10, 0);
  const pose = { count: 4, ids: ["sel", "hov", "sh", "open"], position: new Float32Array([100, 0, 0, 100, 0, 30, 100, 0, -30, -100, 0, 0]), heading: new Float32Array(4) };
  const hull = { loa: { trireme: 30 }, beam: { trireme: 6 }, mastAboveDeck: { trireme: 14 } };
  const boats = [{ id: "sel", hullClass: "trireme", state: "circuit" }, { id: "hov", hullClass: "trireme", state: "circuit" },
    { id: "sh", hullClass: "trireme", state: "shoals" }, { id: "open", hullClass: "trireme", state: "shoals" }];
  const lantern = new THREE.Vector3(-60, 30, 0);
  const visible = (s: KeylineSignals) => s.scene.children.filter(c => c.visible) as THREE.Mesh[];

  it("poses gold for the selection, ink for hover and hidden distress; nothing for what the camera sees", () => {
    const s = new KeylineSignals();
    expect(s.track({ camera, occlusion: wall, pose, hull, boats, lantern, deckY: 1.2 }, { selected: "sel", hovered: "hov" })).toBe(6);
    const live = visible(s);
    expect(live).toHaveLength(6);
    expect(live.filter(m => (m.material as THREE.MeshBasicMaterial).color.getHex() === 0xffffff)).toHaveLength(2);
    // generous: the hull proxy is longer than the hull
    expect(live[0].scale.z).toBeGreaterThan(30);
    expect(s.track({ camera, occlusion: wall, pose, hull, boats, lantern }, { selected: "open", hovered: null })).toBe(2);
    expect(visible(s).every(m => (m.material as THREE.MeshBasicMaterial).color.getHex() === 0x000000)).toBe(true);
    s.dispose();
  });

  it("is idle without an occlusion BVH or with nothing tracked behind it", () => {
    const s = new KeylineSignals();
    expect(s.track({ camera, pose, hull, boats }, { selected: "sel", hovered: "hov" })).toBe(0);
    expect(s.track({ camera, occlusion: wall, pose, hull, boats: [], lantern }, { selected: "open", hovered: null })).toBe(0);
    expect(visible(s)).toHaveLength(0);
    s.dispose();
  });

  it("keylines the Pharos fire in ink when a crag hides it", () => {
    const s = new KeylineSignals();
    expect(s.track({ camera, occlusion: wall, lantern: new THREE.Vector3(120, 20, 0) }, { selected: null, hovered: null })).toBe(1);
    s.dispose();
  });
});
