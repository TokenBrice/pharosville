import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Services } from "../engine/services";
import type { EngineContext } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import { inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { compileGlsl, GLSLANG } from "../test-support/glslang";
import { BeamSystem } from "./beam-system";
import { SHAFT_RUNG } from "./shaders/shaft";
import {
  PRISM_ALPHA, PRISM_COLORS, PRISM_FRAG, PRISM_FULL_PTS, PRISM_KEYS, PRISM_LEN, PRISM_NIGHT_Y, PRISM_VERT, PrismRays,
  prismNightGain, prismPeakNightY, prismRaySpecs,
} from "./prism";

const LANTERN = new THREE.Vector3(0, 90, 0);
const COMPONENTS = { severity: 6, breadth: 2.5, stressBreadth: 0, trend: -1.5 };
const frame = (o: Partial<Parameters<PrismRays["update"]>[0]> = {}) => ({ lantern: LANTERN, camera: new THREE.Vector3(0, 120, 200), nightK: 0, litLevel: 1, reduced: false, time: 3, ...o });

describe("P3-A the Prism of the Pharos: pure specs", () => {
  it("draws one ray per finite component, its length the magnitude on one fixed scale", () => {
    const specs = prismRaySpecs(COMPONENTS);
    expect(specs.map((s) => s.key)).toEqual(["severity", "breadth", "stressBreadth", "trend"]);
    expect(specs.map((s) => s.pts)).toEqual([-6, -2.5, -0, -1.5]);
    // a component that moves no points draws no ray (never a calm stub)
    expect(specs[2].length).toBe(0);
    expect(specs[0].length).toBeCloseTo(PRISM_LEN.min + (PRISM_LEN.max - PRISM_LEN.min) * 6 / PRISM_FULL_PTS, 6);
    expect(specs[0].length).toBeGreaterThan(specs[1].length);
    expect(specs[1].length).toBeGreaterThan(specs[3].length);
    // capped at full length past the scale
    expect(prismRaySpecs({ severity: 80, breadth: 0, stressBreadth: null, trend: 0 })[0].length).toBe(PRISM_LEN.max);
    // deductions tilt toward the sea; a trend that adds points back tilts up
    expect(specs[0].pitch).toBeLessThan(0);
    expect(prismRaySpecs({ ...COMPONENTS, trend: 3 })[3].pitch).toBeGreaterThan(0);
  });

  it("is empty when there is nothing true to decompose", () => {
    expect(prismRaySpecs(null)).toEqual([]);
    expect(prismRaySpecs(undefined)).toEqual([]);
    expect(prismRaySpecs({ severity: null, breadth: null, stressBreadth: null, trend: null })).toEqual([]);
    // an unreported stress breadth is omitted, not drawn as zero
    expect(prismRaySpecs({ severity: 1, breadth: 1, stressBreadth: null, trend: 0 }).map((s) => s.key)).toEqual(["severity", "breadth", "trend"]);
  });

  it("keeps every pigment outside the One Scarlet band and its warm-hue guard", () => {
    for (const k of PRISM_KEYS) {
      expect(isAlarmScarlet(PRISM_COLORS[k]), k).toBe(false);
      expect(inWarmHueGuard(PRISM_COLORS[k]), k).toBe(false);
    }
  });

  it("holds Law 4 at night: under the shaft's rung, under the civic fire, restrained alpha", () => {
    expect(PRISM_NIGHT_Y).toBeLessThan(SHAFT_RUNG);
    expect(PRISM_NIGHT_Y).toBeLessThanOrEqual(0.45);
    expect(PRISM_NIGHT_Y).toBeLessThanOrEqual(NIGHT_LUMINANCE_LADDER.civicDataFire);
    expect(PRISM_ALPHA.night).toBeLessThanOrEqual(0.45);
    for (const k of PRISM_KEYS) {
      expect(prismNightGain(PRISM_COLORS[k])).toBeGreaterThan(0);
      expect(prismPeakNightY(PRISM_COLORS[k])).toBeLessThanOrEqual(PRISM_NIGHT_Y + 1e-9);
    }
  });
});

describe("P3-A PrismRays", () => {
  it("is hidden (0 draws) until it has rays, and again when they are taken away", () => {
    const p = new PrismRays();
    p.update(frame());
    expect(p.mesh.visible).toBe(false);
    p.set(COMPONENTS);
    p.update(frame());
    expect(p.mesh.visible).toBe(true);
    p.set(null);
    p.update(frame());
    expect(p.mesh.visible).toBe(false);
    // a banked lantern banks the prism
    p.set(COMPONENTS);
    p.update(frame({ litLevel: 0 }));
    expect(p.mesh.visible).toBe(false);
    p.dispose();
  });

  it("MAX-blends premultiplied pigment by night, restrained alpha by day", () => {
    const p = new PrismRays();
    p.set(COMPONENTS);
    p.update(frame({ nightK: 1 }));
    expect(p.material.blendEquation).toBe(THREE.MaxEquation);
    expect(p.material.uniforms.uMaxBlend.value).toBe(1);
    expect(p.material.uniforms.uAlpha.value).toBeCloseTo(PRISM_ALPHA.night, 6);
    p.update(frame({ nightK: 0 }));
    expect(p.material.blendEquation).toBe(THREE.AddEquation);
    expect(p.material.uniforms.uAlpha.value).toBeCloseTo(PRISM_ALPHA.day, 6);
    p.dispose();
  });

  it("holds perfectly still under reduced motion: no shimmer, the same fan from frame to frame", () => {
    const p = new PrismRays();
    p.set(COMPONENTS);
    const dirs = () => (p.material.uniforms.uDir.value as THREE.Vector3[]).map((d) => d.toArray().map((x) => x.toFixed(6)).join());
    p.update(frame({ reduced: true, time: 1 }));
    const a = dirs();
    expect(p.material.uniforms.uShimmer.value).toBe(0);
    p.update(frame({ reduced: true, time: 7.3 }));
    expect(dirs()).toEqual(a);
    expect(p.material.uniforms.uShimmer.value).toBe(0);
    p.dispose();
  });

  it("disposes its geometry and material", () => {
    const p = new PrismRays();
    const g = vi.spyOn(p.mesh.geometry, "dispose"), m = vi.spyOn(p.material, "dispose");
    const scene = new THREE.Scene();
    scene.add(p.mesh);
    p.dispose();
    expect(g).toHaveBeenCalled();
    expect(m).toHaveBeenCalled();
    expect(scene.children).not.toContain(p.mesh);
  });

  describe.skipIf(!GLSLANG)("compiles under glslangValidator (GLSL ES 3.00)", () => {
    it("vertex + fragment", () => {
      const VERT = `#version 300 es\n#define attribute in\n#define varying out\nprecision highp float;\nprecision highp int;\nuniform mat4 projectionMatrix; uniform mat4 viewMatrix; uniform vec3 cameraPosition;\nattribute vec3 position;\n`;
      const FRAG = `#version 300 es\n#define varying in\nprecision highp float;\nprecision highp int;\nout highp vec4 pc_fragColor;\n#define gl_FragColor pc_fragColor\n`;
      expect(compileGlsl("prism.vert", `${VERT}${PRISM_VERT}`)).toBe("");
      expect(compileGlsl("prism.frag", `${FRAG}${PRISM_FRAG}`)).toBe("");
    });
  });
});

describe("P3-A the beam system's prism service", () => {
  beforeEach(() => vi.stubGlobal("location", { search: "" }));
  afterEach(() => vi.unstubAllGlobals());

  async function world(psiLit = true) {
    const camera = new THREE.PerspectiveCamera(25, 1.6, 1, 5000);
    camera.position.set(0, 120, 200);
    const services = new Map<string, unknown>([
      ["fx:textures", { refs: 1, noise: new THREE.Texture(), release() {} }],
      ["lighthouse", { lanternPosition: LANTERN.clone(), sweepAngle: () => 0.4, period: 12, lit: true, flicker: 1 }],
      ["motion", { reduced: true }],
      ["layout", { version: 3 }],
      ["readings", { psi: { lit: psiLit } }],
    ]) as Services;
    const ctx = { camera, scene: new THREE.Scene(), uniforms: createWorldUniforms(), services, composer: { passes: [{}, {}, {}], addPass: vi.fn(), removePass: vi.fn() } } as unknown as EngineContext;
    const beam = new BeamSystem();
    await beam.init(ctx);
    const prism = () => ctx.scene.getObjectByName("beam-prism") as THREE.Mesh | undefined;
    const tick = () => beam.update({ elapsed: 1, delta: 1 / 60, nowMs: 0 }, ctx);
    return { beam, ctx, prism, tick, svc: services.get("beam") as { setPrism: (c: unknown) => void } };
  }

  it("loads lazily on the first components, draws only over a lit PSI, hides on null and disposes whole", async () => {
    const w = await world();
    w.svc.setPrism(null);
    await new Promise((r) => setTimeout(r, 0));
    expect(w.prism()).toBeUndefined(); // nothing loaded for a closed record
    w.svc.setPrism(COMPONENTS);
    await vi.waitFor(() => expect(w.prism()).toBeDefined());
    w.tick();
    expect(w.prism()!.visible).toBe(true);
    w.svc.setPrism(null);
    w.tick();
    expect(w.prism()!.visible).toBe(false);
    w.beam.dispose(w.ctx);
    expect(w.prism()).toBeUndefined();
  });

  it("stays dark when the readings' PSI is not lit, even if asked", async () => {
    const w = await world(false);
    w.svc.setPrism(COMPONENTS);
    await vi.waitFor(() => expect(w.prism()).toBeDefined());
    w.tick();
    expect(w.prism()!.visible).toBe(false);
    w.beam.dispose(w.ctx);
  });
});
