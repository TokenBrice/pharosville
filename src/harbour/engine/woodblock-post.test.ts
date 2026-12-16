/**
 * Phase 0 press contracts (P0-03, P0-05, P0-10): the NaN scrub folded into the composite's scene fetch, the woodblock
 * softclip on linear light with the display encode by hand, and Low's (HB_LITE) depth-curvature creases and painted
 * horizon. glslangValidator compiles the composite (Full / Low) and the finish (GLSL ES 3.00) where it is installed.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { BlendFunction, BloomEffect, EffectPass } from "postprocessing";
import { describe, expect, it } from "vitest";
import { SCRUB_FRAG } from "./shaders/scrub";
import {
  createWashiPaperTexture, DEFAULT_HORIZON_DIST, LITE_CREASE, LITE_HORIZON_FADE, SOFTCLIP_KNEE, WoodblockCompositePass,
  WoodblockFinishEffect, WoodblockMRTPass,
} from "./woodblock-post";

const compositeOf = (lite = false) => {
  const cam = new THREE.PerspectiveCamera(37, 1.6, 20, 4920);
  const mrt = new WoodblockMRTPass(new THREE.Scene(), cam);
  const composite = new WoodblockCompositePass(mrt, cam);
  composite.setLite(lite);
  const material = (composite as unknown as { fullscreenMaterial: THREE.ShaderMaterial }).fullscreenMaterial;
  return { cam, mrt, composite, material, dispose: () => { composite.dispose(); mrt.dispose(); } };
};

/** The HB_LITE branch of the composite, with every #ifdef HB_LITE … #endif / #else kept and #ifndef blocks dropped. */
const liteBlocks = (frag: string) => [...frag.matchAll(/#ifdef HB_LITE\n([\s\S]*?)#(?:endif|else)/g)].map((m) => m[1]).join("\n");

describe("P0-03 NaN scrub folded into the woodblock composite", () => {
  it("scrubs the scene fetch with the scrub pass's exact range test and replaces the pass", () => {
    const c = compositeOf();
    const frag = c.material.fragmentShader;
    expect(frag).toContain("vec3 col = wbScrub(texelFetch(uScene, p, 0).rgb);");
    expect(frag.match(/texelFetch\(uScene/g)).toHaveLength(1);   // the only scene read, scrubbed before any use
    const range = "bvec3 ok = bvec3(c.r >= 0.0 && c.r <= 65000.0, c.g >= 0.0 && c.g <= 65000.0, c.b >= 0.0 && c.b <= 65000.0);";
    expect(SCRUB_FRAG).toContain(range);
    expect(frag).toContain(range);
    expect(frag).toContain("return vec3(ok.r ? c.r : 0.0, ok.g ? c.g : 0.0, ok.b ? c.b : 0.0);");
    c.dispose();
  });
});

describe("P0-05 linear softclip", () => {
  it("takes linear light in, hands display values out, replaces the bloom composite whole (SRC) and keeps the 0.85 knee", () => {
    const paper = createWashiPaperTexture(16);
    const finish = new WoodblockFinishEffect(paper);
    expect(finish.inputColorSpace).toBe(THREE.LinearSRGBColorSpace);
    expect(finish.outputColorSpace).toBe(THREE.SRGBColorSpace);
    expect(finish.blendMode.blendFunction).toBe(BlendFunction.SRC);
    expect(SOFTCLIP_KNEE).toBe(0.85);
    finish.dispose(); paper.dispose();
  });

  it("softclips before the manual encode, and prints the washi, the suyari (sRGB uniforms) and the dither after it", () => {
    const paper = createWashiPaperTexture(16);
    const finish = new WoodblockFinishEffect(paper);
    const frag = finish.getFragmentShader();
    const main = frag.indexOf("void mainImage(");
    const encode = frag.indexOf("vec3 c = sRGBTransferOETF(vec4(wbSoftclip3(inputColor.rgb), 1.0)).rgb;");
    expect(encode).toBeGreaterThan(main);
    expect(frag.match(/wbSoftclip3\(/g)).toHaveLength(2);   // its definition and the one call, on the linear input
    for (const after of ["texture(uPaper", "wbSuyari(uv, k, 0.0", "c = mix(c, cream", "dither / 255.0"]) {
      expect(frag.indexOf(after, main), after).toBeGreaterThan(encode);
    }
    finish.dispose(); paper.dispose();
  });

  it("assembles as bloom (linear) → softclip → encode → print → decode, with no pre-encode inserted by postprocessing", () => {
    const paper = createWashiPaperTexture(16);
    const bloom = new BloomEffect(), finish = new WoodblockFinishEffect(paper);
    const pass = new EffectPass(new THREE.PerspectiveCamera(), bloom, finish);
    pass.recompile();
    const frag = (pass.fullscreenMaterial as THREE.ShaderMaterial).fragmentShader;
    expect(frag).not.toContain("color0 = sRGBTransferOETF(color0);");
    const calls = [...frag.matchAll(/(\w+)MainImage\(color0, UV, color1\);\s*color0 = (blend\d+)\(color0, color1, (\w+)\);/g)];
    expect(calls).toHaveLength(2);
    expect(calls[1][2]).toBe(`blend${BlendFunction.SRC}`);   // the finish replaces, never mixes across the encode
    const decode = frag.indexOf("color0 = sRGBToLinear(color0);");
    expect(decode).toBeGreaterThan(frag.indexOf(calls[1][0]));
    pass.dispose(); finish.dispose(); bloom.dispose(); paper.dispose();
  });
});

describe("P0-10 HB_LITE depth-curvature ink and painted horizon", () => {
  it("adds no define axis and no depth or scene fetch: creases reuse the five silhouette taps", () => {
    const full = compositeOf(false), low = compositeOf(true);
    expect(Object.keys(full.material.defines)).toEqual([]);
    expect(Object.keys(low.material.defines)).toEqual(["HB_LITE"]);
    const frag = low.material.fragmentShader;
    expect(frag.match(/wbDist\(/g)).toHaveLength(1 + 1 + 4 + 4 + 4);   // definition, centre, ±1, ±2, ±3 rings: unchanged
    const lite = liteBlocks(frag);
    expect(lite).not.toMatch(/texelFetch|wbDist|texture\(/);
    expect(lite).toContain("vec4 sl = vec4(dc / dn.x - 1.0, 1.0 - dc / dn.y, dc / dn.z - 1.0, 1.0 - dc / dn.w) / pxTan;");
    expect(lite).toContain("vec2 turn = abs(vec2(atan(sl.y - sl.x, 1.0 + sl.x * sl.y), atan(sl.w - sl.z, 1.0 + sl.z * sl.w)));");
    // never on a depth step (the far side of a silhouette): no boxing
    expect(lite).toContain(`vec2 same = 1.0 - smoothstep(${LITE_CREASE.step[0].toFixed(3)}, ${LITE_CREASE.step[1].toFixed(3)}, max(abs(rel.xz), abs(rel.yw)));`);
    expect(LITE_CREASE.step[0]).toBe(0.012);   // the silhouette band (sil = smoothstep(0.012, 0.05, far1))
    // fwidth at the top of main, in uniform control flow (no if/for opened before it)
    const mainBody = frag.slice(frag.indexOf("void main()"));
    const fw = mainBody.indexOf("fwidth(lumaC)");
    expect(fw).toBeGreaterThan(0);
    expect(mainBody.slice(0, fw)).not.toMatch(/\bif\s*\(|\bfor\s*\(/);
    full.dispose(); low.dispose();
  });

  it("turns the same inverse-depth slopes into the exact crease angle: 0 on any plane, the dihedral turn at a corner", () => {
    // mirror of the shader's per-axis math (view depth d along rays u = tan coordinate, pixel step px)
    const turn = (dL: number, dc: number, dR: number, px: number) => {
      const sL = (dc / dL - 1) / px, sR = (1 - dc / dR) / px;
      return Math.abs(Math.atan2(sR - sL, 1 + sL * sR));
    };
    // a plane through (0, 0, -D) with normal (sin a, 0, cos a): d(u) = D cos a / (cos a - u sin a)
    const plane = (a: number, D: number, u: number) => D * Math.cos(a) / (Math.cos(a) - u * Math.sin(a));
    const px = 2 * Math.tan(THREE.MathUtils.degToRad(37 / 2)) / 1000;
    for (const a of [0, 0.4, 1.2, 1.5]) for (const D of [30, 400, 3000]) {
      expect(turn(plane(a, D, -px), D, plane(a, D, px), px)).toBeLessThan(1e-6);   // grazing or facing: never inked
    }
    // a 90° building corner turns the full right angle (full ink); a 60° roof break inks; a 10° sculpted-terrain
    // facet, even at a grazing 75°, stays clean
    const corner = (a1: number, a2: number) => turn(plane(a1, 400, -px), 400, plane(a2, 400, px), px);
    expect(corner(-0.6, -0.6 + Math.PI / 2)).toBeCloseTo(Math.PI / 2, 6);
    expect(corner(-0.6, -0.6 + Math.PI / 2)).toBeGreaterThan(LITE_CREASE.angle[1]);
    expect(corner(0.3, 0.3 + Math.PI / 3)).toBeCloseTo(Math.PI / 3, 6);
    expect(corner(0.3, 0.3 + Math.PI / 3)).toBeGreaterThan(LITE_CREASE.angle[0]);
    expect(corner(1.15, 1.15 + THREE.MathUtils.degToRad(10))).toBeLessThan(LITE_CREASE.angle[0] / 3);
  });

  it("masks the creases to land (above the sea's waves, inside 900 m) and fades silhouettes at the painted horizon", () => {
    const low = compositeOf(true);
    const lite = liteBlocks(low.material.fragmentShader);
    expect(lite).toContain("float aboveSea = uLiteView.z + dot(vec3(ndc * uLiteView.xy, -1.0) * dc, normalize(uUpView));");
    expect(LITE_CREASE.landY[0]).toBeGreaterThanOrEqual(2);
    expect(LITE_CREASE.landFar[1]).toBe(900);
    expect(LITE_HORIZON_FADE).toEqual([0.85, 0.96]);
    expect(lite).toContain("stroke *= 1.0 - smoothstep(uHorizonDist * 0.85, uHorizonDist * 0.96, dc);");
    expect(low.material.fragmentShader).not.toMatch(/0\.98\s*\*\s*uFar|uFar\s*\*\s*0\.98/);
    // Full keeps its silhouettes to the far plane and its normal-crease taper
    const full = compositeOf(false).material.fragmentShader.replace(/#ifdef HB_LITE\n[\s\S]*?#(endif|else)/g, "");
    expect(full).not.toContain("uHorizonDist");
    expect(full).toContain("float creaseFade = 1.0 - smoothstep(140.0, 480.0, dc);");
    low.dispose();
  });

  it("binds the horizon distance (sky uHorizonDist, default 3600 m) and the land mask's view rays", () => {
    const c = compositeOf(true);
    const u = c.composite.uniforms;
    expect(u.uHorizonDist.value).toBe(DEFAULT_HORIZON_DIST);
    expect(DEFAULT_HORIZON_DIST).toBe(3600);
    c.composite.setHorizon(3840);
    expect(u.uHorizonDist.value).toBe(3840);
    for (const bad of [0, -1, Number.NaN, Infinity]) c.composite.setHorizon(bad);
    expect(u.uHorizonDist.value).toBe(3840);
    c.cam.position.set(10, 122, 400); c.cam.lookAt(0, 16, 0); c.cam.updateMatrixWorld();
    c.composite.sync(new THREE.Vector3(0, 1, 0), 0, 0, 0, 2);
    const v = u.uLiteView.value as THREE.Vector3;
    const t = Math.tan(THREE.MathUtils.degToRad(37 / 2));
    expect(v.x).toBeCloseTo(t * 1.6, 9);
    expect(v.y).toBeCloseTo(t, 9);
    expect(v.z).toBeCloseTo(120, 9);
    // the shader's land height, mirrored: the screen-centre pixel at the target lies at its world height (16 m)
    const dc = c.cam.position.distanceTo(new THREE.Vector3(0, 16, 0));
    const up = new THREE.Vector3(0, 1, 0).transformDirection(c.cam.matrixWorldInverse);
    expect(v.z + new THREE.Vector3(0, 0, -1).multiplyScalar(dc).dot(up)).toBeCloseTo(16 - 2, 6);
    c.dispose();
  });
});

const GLSLANG = (() => {
  try { return execFileSync("glslangValidator", ["--version"], { stdio: "pipe" }).length > 0; } catch { return false; }
})();
describe.skipIf(!GLSLANG)("the press programs compile under glslangValidator (GLSL ES 3.00)", () => {
  const compile = (name: string, src: string) => {
    const dir = mkdtempSync(join(tmpdir(), "wb-post-glsl-"));
    try {
      const file = join(dir, name);
      writeFileSync(file, src);
      execFileSync("glslangValidator", [file], { stdio: "pipe" });
      return "";
    } catch (err) {
      return String((err as { stdout?: Buffer }).stdout ?? err);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };

  for (const lite of [false, true]) {
    it(`composite${lite ? " (HB_LITE)" : ""}`, () => {
      const c = compositeOf(lite);
      const defs = Object.keys(c.material.defines).map((k) => `#define ${k}`).join("\n");
      expect(compile("composite.frag", `#version 300 es\n${defs}\nprecision highp float;\nprecision highp int;\n${c.material.fragmentShader}`)).toBe("");
      c.dispose();
    });
  }

  it("finish (mainImage after three's colour-space chunk)", () => {
    const paper = createWashiPaperTexture(16);
    const finish = new WoodblockFinishEffect(paper);
    const src = `#version 300 es\nprecision highp float;\nprecision highp int;\n${THREE.ShaderChunk.colorspace_pars_fragment}\n${finish.getFragmentShader()}
out vec4 fragColor;
void main() { vec4 o; mainImage(vec4(1.2, 0.8, 0.3, 1.0), gl_FragCoord.xy / 512.0, o); fragColor = o; }
`;
    expect(compile("finish.frag", src)).toBe("");
    finish.dispose(); paper.dispose();
  });
});
