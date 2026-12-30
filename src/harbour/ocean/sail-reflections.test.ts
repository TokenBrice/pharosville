import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  MAX_SAIL_REFLECTIONS, nearestReflections, REFLECTION_MAX_ALPHA, REFLECTION_SEGMENTS, REFLECTION_SURFACE_BIAS, REFLECTION_Y, reflectionContrast,
  reflectionLength, reflectionOpacity, SAIL_REFLECTION_FRAG, SAIL_REFLECTION_SEA_UNIFORMS, SAIL_REFLECTION_VERT, SailReflectionSystem,
  sailReflectionMatrix,
} from "./sail-reflections";

const sea = () => ({
  uSea: { value: new THREE.Vector4(1, 0, 0, 0) }, uSdf: { value: new THREE.Texture() }, uSdfBounds: { value: new THREE.Vector4(0, 0, 100, 100) },
  uSceneCenter: { value: new THREE.Vector2(50, 50) }, uMainlandFade: { value: 0 }, uWakeLive: { value: new THREE.Texture() },
  uLiveBounds: { value: new THREE.Vector4(0, 0, 100, 100) }, uRibbonsOn: { value: 1 }, uWbShoals: { value: new THREE.Vector4(-235, -180, 44, 0) },
  uGust: { value: new THREE.Vector4(0.6, 0.8, 0.35, 12) },
});

describe("sail reflections ride the swell (D4-02 sea state)", () => {
  it("offsets every vertex by the ocean's own displacement plus a small surface bias", () => {
    expect(REFLECTION_SURFACE_BIAS).toBeGreaterThan(0);
    expect(REFLECTION_SURFACE_BIAS).toBeLessThanOrEqual(0.1);
    // the same displacement the ocean surface uses (ocean-disp.ts), evaluated at the streak's own world point
    expect(SAIL_REFLECTION_VERT).toContain("float hbOceanDisp(vec2 xz, float camD, out float coast, out float damp)");
    expect(SAIL_REFLECTION_VERT).toContain("float camD = length(world.xz - cameraPosition.xz);");
    expect(SAIL_REFLECTION_VERT).toContain("float sea = hbOceanDisp(world.xz, camD, coast, damp);");
    // Full tiers add the Kelvin wake height exactly as surface-vertex.ts does; Low compiles it out like the sea
    const kelvin = SAIL_REFLECTION_VERT.slice(SAIL_REFLECTION_VERT.indexOf("float sea = hbOceanDisp"));
    expect(kelvin.indexOf("#ifndef HB_LITE")).toBeLessThan(kelvin.indexOf("uWakeLive"));
    expect(kelvin).toContain("clamp(textureLod(uWakeLive, clamp(ruv, 0.0, 1.0), 0.0).a, -0.45, 0.55)");
    // the instance frame's REFLECTION_Y is swapped for the displaced surface + the bias, before vXz / gl_Position
    const lift = `world.y += uSeaRide * (sea - ${REFLECTION_Y.toFixed(2)} + ${REFLECTION_SURFACE_BIAS.toFixed(2)});`;
    expect(SAIL_REFLECTION_VERT).toContain(lift);
    expect(SAIL_REFLECTION_VERT.indexOf(lift)).toBeLessThan(SAIL_REFLECTION_VERT.indexOf("gl_Position"));
    const m = new THREE.Matrix4();
    sailReflectionMatrix(m, { x: 0, z: 0, mast: 10, width: 4 }, new THREE.Vector3(0, 30, 80));
    expect(new THREE.Vector3().setFromMatrixPosition(m).y).toBe(REFLECTION_Y);
  });

  it("keeps RT1 untouched: gInk = vec4(0.0) under NormalBlending, never an ink texel", () => {
    expect(SAIL_REFLECTION_FRAG).toContain("gInk = vec4(0.0);");
    expect(SAIL_REFLECTION_FRAG).not.toContain("wbInkTexel");
    const sys = new SailReflectionSystem(2);
    expect(sys.material.userData.wbMrt).toBe(true);
    expect(sys.material.blending).toBe(THREE.NormalBlending);
    sys.dispose();
  });

  it("subdivides each streak so the swell's chord sag stays under the bias", () => {
    const sys = new SailReflectionSystem(2);
    const [across, along] = REFLECTION_SEGMENTS;
    expect(sys.mesh.geometry.getAttribute("position").count).toBe((across + 1) * (along + 1));
    // the quad still spans x ∈ [-0.5, 0.5] and z ∈ [0, 1] (hull → viewer)
    sys.mesh.geometry.computeBoundingBox();
    const box = sys.mesh.geometry.boundingBox!;
    const extent = [box.min.x, box.max.x, box.min.z, box.max.z, box.min.y, box.max.y];
    [-0.5, 0.5, 0, 1, 0, 0].forEach((v, i) => expect(extent[i]).toBeCloseTo(v, 9));
    // a sea-state-3 swell (~1 m, ~20 m crests) across a ~40 m streak: chord sag A(1 - cos(k h / 2)) under the bias
    const h = 40 / along, k = (2 * Math.PI) / 20;
    expect(1 * (1 - Math.cos((k * h) / 2))).toBeLessThan(REFLECTION_SURFACE_BIAS);
    sys.dispose();
  });

  it("declares every sea uniform at construction and shares the ocean's by reference once bound", () => {
    const clock = { value: 3 };
    const sys = new SailReflectionSystem(2, clock);
    for (const k of SAIL_REFLECTION_SEA_UNIFORMS) expect(sys.material.uniforms[k], k).toBeDefined();
    expect(sys.material.uniforms.uSea!.value.x).toBe(0);
    expect(sys.material.uniforms.uSeaRide!.value).toBe(0);   // the legacy flat plane until the ocean is bound
    expect(sys.seaBoundToOcean).toBe(false);
    const shared = sea();
    sys.bindSea(shared);
    expect(sys.seaBoundToOcean).toBe(true);
    expect(sys.material.uniforms.uSeaRide!.value).toBe(1);
    for (const k of SAIL_REFLECTION_SEA_UNIFORMS) expect(sys.material.uniforms[k]).toBe(shared[k]);
    expect(sys.material.uniforms.uTime).toBe(clock);
    sys.dispose();
  });

  it("finds the ocean by name on its first drawn frame and binds its sea uniforms", () => {
    const sys = new SailReflectionSystem(2);
    const shared = sea();
    const oceanMat = new THREE.ShaderMaterial({ uniforms: { ...shared, uNight: { value: 0 } } });
    const ocean = new THREE.Mesh(new THREE.PlaneGeometry(), oceanMat);
    ocean.name = "ocean";
    const scene = new THREE.Scene();
    scene.add(ocean, sys.mesh);
    const renderer = { getRenderTarget: () => null } as unknown as THREE.WebGLRenderer;
    const draw = () => sys.mesh.onBeforeRender(renderer, scene, new THREE.PerspectiveCamera(), sys.mesh.geometry, sys.material, new THREE.Group());
    draw();
    expect(sys.seaBoundToOcean).toBe(false);   // nothing drawn yet: the scene is not walked
    sys.update([{ x: 0, z: 0, mast: 10, width: 4, r: 0.8, g: 0.7, b: 0.5, set: 1, seed: 0.3 }], new THREE.Vector3(0, 30, 80), 0);
    expect(sys.mesh.count).toBe(1);
    draw();
    expect(sys.seaBoundToOcean).toBe(true);
    expect(sys.material.uniforms.uSea).toBe(shared.uSea);
    expect(sys.material.uniforms.uWakeLive).toBe(shared.uWakeLive);
    expect(sys.lite).toBe(true);   // the bound target still picks the program (no attachments here = lite)
    ocean.geometry.dispose(); oceanMat.dispose(); sys.dispose();
  });
});

describe("calligraphic sail reflections (moved from the woodblock renderer suite)", () => {
  it("streaks point from the hull toward the camera, span the sail across, and follow d·h/(H+h)", () => {
    const m = new THREE.Matrix4(), cam = new THREE.Vector3(0, 40, 100);
    const s = { x: 0, z: 0, mast: 12, width: 6 };
    const len = sailReflectionMatrix(m, s, cam);
    expect(len).toBeCloseTo(Math.min(reflectionLength(12, 100, 40 - 0.32), 12 * 3.2), 6);
    const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3();
    m.extractBasis(x, y, z);
    expect(z.clone().normalize().dot(new THREE.Vector3(0, 0, 1))).toBeCloseTo(1, 6);   // toward the camera
    expect(z.length()).toBeCloseTo(len, 6);
    expect(x.length()).toBeCloseTo(6, 6);
    expect(Math.abs(x.dot(z))).toBeLessThan(1e-9);                                     // across ⟂ along
    expect(y.y).toBeCloseTo(1, 6);
    const p = new THREE.Vector3().setFromMatrixPosition(m);
    expect(p.y).toBeCloseTo(0.32, 6);
    // a camera right over the hull: no streak longer than the distance allows
    expect(sailReflectionMatrix(m, s, new THREE.Vector3(0.5, 80, 0.5))).toBe(0);
    expect(reflectionLength(10, 0, 50)).toBe(0);
  });

  it("keeps at most 160 streaks, nearest first", () => {
    const items = Array.from({ length: 400 }, (_, i) => ({ x: i, z: 0 }));
    const near = nearestReflections(items, new THREE.Vector3(0, 30, 0));
    expect(near).toHaveLength(MAX_SAIL_REFLECTIONS);
    expect(near[0]!.x).toBe(0);
    expect(Math.max(...near.map((n) => n.x))).toBe(159);
    const sys = new SailReflectionSystem();
    expect(sys.mesh.count).toBe(0);
    expect((sys.mesh.instanceMatrix.array.length / 16)).toBe(MAX_SAIL_REFLECTIONS);
    sys.update(Array.from({ length: 200 }, (_, i) => ({ x: i * 3, z: 5, mast: 10, width: 5, r: 0.8, g: 0.7, b: 0.5, set: 1, seed: i })), new THREE.Vector3(0, 30, 80), 0);
    expect(sys.mesh.count).toBe(MAX_SAIL_REFLECTIONS);
    sys.dispose();
  });

  it("boosts the Waterline / Passage sail reflections ×1.6–1.8 and fades the boost toward the Atlas", () => {
    expect(reflectionContrast(0)).toBeGreaterThanOrEqual(1.6);
    expect(reflectionContrast(0)).toBeLessThanOrEqual(1.8);
    expect(reflectionContrast(1)).toBe(1);
    expect(reflectionOpacity(0, 0)).toBeLessThanOrEqual(REFLECTION_MAX_ALPHA);
    expect(reflectionOpacity(1, 0)).toBe(0);
  });
});

describe("the stand-in sea textures", () => {
  /** Three's WebGLTextures holds one dispose listener per renderer on every texture it has staged. */
  const stage = (sys: SailReflectionSystem) => {
    const live = new Set<THREE.Texture>();
    for (const u of Object.values(sys.material.uniforms)) {
      const tex = u.value as unknown;
      if (!(tex instanceof THREE.Texture)) continue;
      const onDispose = () => { tex.removeEventListener("dispose", onDispose); live.delete(tex); };
      tex.addEventListener("dispose", onDispose);
      live.add(tex);
    }
    return live;
  };

  it("belong to one system, so no mount leaves its renderer listening", () => {
    const seen = new Set<THREE.Texture>();
    for (let mount = 0; mount < 3; mount++) {
      const sys = new SailReflectionSystem(2), live = stage(sys);
      expect(live.size).toBe(2);
      for (const tex of live) { expect(seen.has(tex)).toBe(false); seen.add(tex); }
      sys.dispose();
      expect(live.size).toBe(0);
    }
  });

  it("are freed after the ocean's own textures take over, which stay the ocean's to dispose", () => {
    const sys = new SailReflectionSystem(2), standIns = stage(sys), shared = sea();
    sys.bindSea(shared);
    const ocean = stage(sys);
    expect(ocean.size).toBe(2);
    sys.dispose();
    expect(standIns.size).toBe(0);
    expect(ocean).toEqual(new Set([shared.uSdf.value, shared.uWakeLive.value]));
  });
});
