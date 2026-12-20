import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { compileGlsl, GLSLANG } from "../test-support/glslang";
import {
  KARAZURI_ALPHA, KARAZURI_FRAG, KARAZURI_MAX, KARAZURI_PAPER, KARAZURI_SHADE, KARAZURI_VERT, KarazuriMemory, karazuriPlace,
  karazuriRings, karazuriWindow,
} from "./karazuri";

const places = { shoals: { x: 100, z: 0 }, slipway: { x: -50, z: 40 }, cove: { x: 0, z: -200 }, pharos: { x: -108, z: -86 } };

describe("Karazuri twilight memory", () => {
  it("places only the events with a place on the water, newest first, capped, never a dev event", () => {
    expect(karazuriPlace("depeg")).toBe("shoals");
    expect(karazuriPlace("recovery")).toBe("shoals");
    expect(karazuriPlace("launch")).toBe("slipway");
    expect(karazuriPlace("death")).toBe("cove");
    expect(karazuriPlace("psi-band")).toBe("pharos");
    expect(karazuriPlace("flow-hour")).toBeNull();
    expect(karazuriPlace("grade")).toBeNull();
    const out = new Float32Array(KARAZURI_MAX * 4);
    const book = [
      { id: "1", kind: "depeg" as const }, { id: "2", kind: "flow-hour" as const }, { id: "3", kind: "death" as const, dev: true },
      { id: "4", kind: "launch" as const },
    ];
    expect(karazuriRings(book, places, out)).toBe(2);
    expect(Math.hypot(out[0] - 100, out[1])).toBeLessThanOrEqual(16);
    expect(out[2]).toBeGreaterThanOrEqual(4.5);
    expect(Math.hypot(out[4] + 50, out[5] - 40)).toBeLessThanOrEqual(16);
    // stable: the same id lands in the same place
    const again = new Float32Array(KARAZURI_MAX * 4);
    karazuriRings(book, places, again);
    expect(Array.from(again)).toEqual(Array.from(out));
    const lots = Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, kind: "depeg" as const }));
    expect(karazuriRings(lots, places, out)).toBe(KARAZURI_MAX);
    expect(karazuriRings(book, { ...places, shoals: null, slipway: null }, out)).toBe(0);
  });

  it("prints only in the raking light of dusk and dawn, never by full day or full night", () => {
    expect(karazuriWindow(0.6, 0)).toBe(0);
    expect(karazuriWindow(-0.4, 1)).toBe(0);
    expect(karazuriWindow(0.03, 0.3)).toBeGreaterThan(0.9);
    expect(karazuriWindow(0.03, 0.9)).toBe(0);
  });

  it("is colourless (paper and a neutral shade), barely there, and NOTHING under reduced motion", () => {
    // colourless: chroma (max - min channel) under 4 % for both, whatever HSL makes of a near-white
    for (const hex of [KARAZURI_PAPER, KARAZURI_SHADE]) {
      const c = new THREE.Color(hex), ch = [c.r, c.g, c.b];
      expect(Math.max(...ch) - Math.min(...ch), hex).toBeLessThan(0.04);
    }
    expect(KARAZURI_ALPHA).toBeLessThanOrEqual(0.2);
    const k = new KarazuriMemory(0), sun = new THREE.Vector3(0.9, 0.03, 0.2);
    const book = [{ id: "a", kind: "depeg" as const }];
    k.update(book, 1, places, sun, 0.3, true);
    expect(k.mesh.visible).toBe(true);
    expect(k.mesh.geometry.instanceCount).toBe(1);
    k.update(book, 1, places, sun, 0.3, false);
    expect(k.mesh.visible).toBe(false);
    k.update(book, 1, places, new THREE.Vector3(0, 1, 0), 0, true);
    expect(k.mesh.visible).toBe(false);
    k.update([], 2, places, sun, 0.3, true);
    expect(k.mesh.visible).toBe(false);
    // the overlay keeps the scene's alpha
    expect(k.mesh.material.blendSrcAlpha).toBe(THREE.ZeroFactor);
    expect(k.mesh.material.blendDstAlpha).toBe(THREE.OneFactor);
    k.dispose();
  });

  it.skipIf(!GLSLANG)("compiles under glslangValidator (GLSL ES 3.00)", () => {
    const VERT = `precision highp float;\nprecision highp int;
uniform mat4 modelMatrix; uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix; uniform mat4 viewMatrix;
uniform mat3 normalMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
in vec3 position; in vec3 normal; in vec2 uv;
`;
    const FRAG = `precision highp float;\nprecision highp int;\nuniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;\n`;
    expect(compileGlsl("karazuri.vert", `#version 300 es\n${VERT}${KARAZURI_VERT}`)).toBe("");
    expect(compileGlsl("karazuri.frag", `#version 300 es\n${FRAG}${KARAZURI_FRAG}`)).toBe("");
  });
});
