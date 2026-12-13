import * as THREE from "three";
import { expect, it, vi } from "vitest";
import { HiddenKeylinePass } from "./hidden-keyline";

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
