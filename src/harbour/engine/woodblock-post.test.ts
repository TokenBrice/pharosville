/**
 * Phase 0 press contracts (P0-03, P0-05, P0-10): the NaN scrub folded into the composite's scene fetch, the woodblock
 * softclip on linear light with the display encode by hand, and Low's (HB_LITE) depth-curvature creases and painted
 * horizon. Phase 1A: the RT1 layout v2 (LUT16 ink + inShadow, P1-02) with its source scan, the antique-gold rim, the
 * post-FXAA washi (P1-03), the night suyari (P1-04) and the stale fog strata + kentō slip (P1-10). glslangValidator
 * compiles the composite (Full / Low), the finish, the paper effect and the FSR RCAS (GLSL ES 3.00) where it is installed.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { BlendFunction, BloomEffect, EffectPass, FXAAEffect } from "postprocessing";
import { describe, expect, it, vi } from "vitest";
import { compileGlslBatch, GLSLANG } from "../test-support/glslang";
import { SCRUB_FRAG } from "./shaders/scrub";
import { Fsr1Pass, FSR_RCAS_FRAG } from "./shaders/fsr1";
import {
  bakeWashiPaper, createWashiPaperTexture, SOFTCLIP_KNEE, WASHI_SIZE, WB_BEACON_CORE, WB_BEACON_ROLLOFF, WB_SOFTCLIP_GLSL,
  woodblockFinishedBeaconY, woodblockSoftclipRgb,
  WASHI_FIBRE_STD, WASHI_GAIN, WASHI_GLSL, WASHI_GRAIN_GAIN, WASHI_GRAIN_RMS, WASHI_GRAIN_STD, WASHI_MOD_MAX, WASHI_POOL, WASHI_RMS,
} from "./shaders/washi";
import {
  ATLAS_SEAM, DEFAULT_HORIZON_DIST, KENTO, kentoPx, KEYLINE_GLOW_GUARD, KEYLINE_RECESSION,
  KEYLINE_SHADOW_PX, keylineMoodInk, LITE_CREASE, SUYARI_EMBOSS, SUYARI_MOODS, suyariPigment, WB_FUCHI,
  LITE_HORIZON_FADE, STALE_STRATA, SUYARI_FINGERS, SUYARI_NIGHT, WB_GOLD_RIM, WoodblockCompositePass,
  WoodblockFinishEffect, WoodblockMRTPass, WoodblockPaperEffect,
  LOUPE, PROOF_LENS_CODE, SURI_STAGES, WB_PROOF, WB_PROOF_PAPER_K,
} from "./woodblock-post";
import { WB_FINISHED_BEACON, WB_KEYLINE_MOOD_INK, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import {
  inkLutIndex, OBJECT_ID_FIRST, OBJECT_ID_LAST, packInkFlags, unpackInkFlags, WB_FLEET_OBJECT_IDS, WB_GC_INK, WB_INK_LUT,
  WB_RT1_LAYOUT_VERSION, WOODBLOCK_KIND_FLAGS, WOODBLOCK_OBJECT_IDS, woodblockGlobals, woodblockMood, type WoodblockMoodKey,
} from "../world/shaders/woodblock";
import { WB_SOLID_INK } from "../world/materials";
import { CREST_INK } from "../identity/crest-flags";
import { hexToHsl, inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";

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
    for (const after of ["texture(uPaper", "wbSuyari(uv, k, 0.0", "c = mix(c, cream"]) {
      expect(frag.indexOf(after, main), after).toBeGreaterThan(encode);
    }
    // P1-03: the tooth and the dither print after the anti-aliasing (WoodblockPaperEffect), never in the finish
    expect(frag).not.toMatch(/dither \/ 255|uTooth|paperMod|wbIgn/);
    expect(new WoodblockPaperEffect(paper).getFragmentShader()).toContain("return max(c + dither / 255.0, vec3(0.0));");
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
    expect(full).toContain("float creaseFade = 1.0 - smoothstep(140.0, 480.0, dc) * (1.0 - loupe);");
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

// ------------------------------------------------------------------------------------------------ Phase 1A

/** Every non-test TypeScript source under src/harbour (the GLSL lives in template strings). */
const harbourSources = (() => {
  const root = join(__dirname, "..");
  return (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))
    .map((f) => ({ file: f, src: readFileSync(join(root, f), "utf8") }));
})();

/** The top-level argument list of every `name(` call (balanced parentheses and `${…}` interpolations). */
function callArgs(src: string, name: string): { at: number; args: string[] }[] {
  const out: { at: number; args: string[] }[] = [];
  const re = new RegExp(`\\b${name}\\(`, "g");
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 0, i = m.index + m[0].length, cur = "";
    const args: string[] = [];
    for (; i < src.length; i++) {
      const ch = src[i]!;
      if (ch === "(" || ch === "{" || ch === "[") depth++;
      else if (ch === ")" || ch === "}" || ch === "]") {
        if (depth === 0 && ch === ")") break;
        depth--;
      } else if (ch === "," && depth === 0) { args.push(cur.trim()); cur = ""; continue; }
      cur += ch;
    }
    args.push(cur.trim());
    out.push({ at: m.index, args });
  }
  return out;
}
const inLut = (v: number) => WB_INK_LUT.some((l) => Math.abs(l - v) < 1e-9);
const numericLiterals = (expr: string) => (expr.replace(/\$\{[^}]*\}/g, "").match(/(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g) ?? []).map(Number);

describe("P1-02 RT1 layout v2: b7 valid · b6 gold · b5 thin · b4 inShadow · b3-0 ink LUT16 (source scan)", () => {
  it("versions the layout and round-trips every LUT entry with every flag combination exactly", () => {
    expect(WB_RT1_LAYOUT_VERSION).toBe(2);
    expect(WB_INK_LUT).toHaveLength(16);
    expect([...WB_INK_LUT]).toEqual([...WB_INK_LUT].sort((a, b) => a - b));
    expect([WB_INK_LUT[0], WB_INK_LUT[15]]).toEqual([0, 1]);
    for (let idx = 0; idx < 16; idx++) for (let f = 0; f < 8; f++) {
      const [gold, thin, shd] = [!!(f & 1), !!(f & 2), !!(f & 4)];
      const a = packInkFlags(WB_INK_LUT[idx]!, thin, gold, shd);
      expect(a).toBeLessThanOrEqual(1);
      expect(unpackInkFlags(Math.round(a * 255) / 255)).toEqual({ valid: true, gold, thin, inShadow: shd, index: idx, ink: WB_INK_LUT[idx] });
    }
    // off-LUT weights land on the nearest entry
    expect(inkLutIndex(0.613)).toBe(WB_INK_LUT.indexOf(0.6));
    expect(inkLutIndex(-1)).toBe(0);
    expect(inkLutIndex(2)).toBe(15);
    const frag = (() => { const c = compositeOf(); const f = c.material.fragmentShader; c.dispose(); return f; })();
    expect(frag).toContain("const int WB_RT1_LAYOUT = 2;");
    expect(frag).toContain("const float WB_INK_LUT[16] = float[16](");
    expect(frag).toContain("vec4 fc = wbFlags(c.a, shd);");
  });

  it("every authored ink weight is a LUT entry", () => {
    for (const [kind, f] of Object.entries(WOODBLOCK_KIND_FLAGS)) expect(inLut(f.ink), kind).toBe(true);
    for (const [name, v] of [["WB_GC_INK", WB_GC_INK], ["WB_SOLID_INK", WB_SOLID_INK], ["CREST_INK", CREST_INK]] as const) {
      expect(inLut(v), name).toBe(true);
    }
  });

  it("scans src/harbour for wbInkTexel(: one 6-argument definition, 9 writers, LUT literal inks, inShadow only from the press", () => {
    const calls = harbourSources.flatMap(({ file, src }) => callArgs(src, "wbInkTexel").map((c) => ({ file, src, ...c })));
    const defs = calls.filter((c) => /vec4\s+$/.test(c.src.slice(Math.max(0, c.at - 8), c.at)));
    expect(defs.map((d) => d.file)).toEqual([join("world", "shaders", "wb-ink.ts")]);
    expect(defs[0]!.args.map((a) => a.split(/\s+/).pop())).toEqual(["viewNormal", "objectId", "ink", "thin", "gold", "inShadow"]);
    const writers = calls.filter((c) => !defs.includes(c) && !/^\s*\*/.test(c.src.slice(c.src.lastIndexOf("\n", c.at) + 1, c.at)));
    expect(writers).toHaveLength(9);   // the press itself + fleet, waterfalls, solids, sky, crests, sea, koi-lagoon, house-flags
    for (const w of writers) {
      expect(w.args, `${w.file}: ${w.args.join(", ")}`).toHaveLength(6);
      for (const v of numericLiterals(w.args[2]!)) expect(inLut(v), `${w.file} ink ${v}`).toBe(true);
      // only the press's own surfaces know the cast key shadow; every other writer prints "lit"
      if (w.file === join("world", "shaders", "woodblock-programs.ts")) expect(w.args[5]).toBe("inShadow");
      else expect(w.args[5], w.file).toBe("0.0");
    }
    // the fleet's sail / hull weights (a ternary of literals ahead of its far fade)
    const fleet = harbourSources.find((f) => f.file === join("fleet", "shaders", "woodblock-fleet.ts"))!.src;
    const sail = /float wbInkW = [^;]*\? (\d+(?:\.\d+)?) : (\d+(?:\.\d+)?);/.exec(fleet)!;
    expect(inLut(Number(sail[1])) && inLut(Number(sail[2]))).toBe(true);
  });
});

describe("P1-02 antique-gold rim and the in-shadow keyline", () => {
  it("prints an antique gold (H >= 36°) that fades at night and never inside the cast key shadow", () => {
    const { hDeg } = hexToHsl(WB_GOLD_RIM);
    expect(hDeg).toBeGreaterThanOrEqual(36);
    expect(isAlarmScarlet(WB_GOLD_RIM)).toBe(false);
    const c = compositeOf();
    const lin = new THREE.Color(WB_GOLD_RIM);
    expect((c.composite.uniforms.uGoldCol!.value as THREE.Color).equals(lin)).toBe(true);
    const frag = c.material.fragmentShader;
    expect(frag).toContain("float goldDay = clearSky * (1.0 - uNight) * (1.0 - shd);");
    expect(frag).toContain("vec3 ink = mix(inkCol, uGoldCol, breakOpen * 0.8) / max(uWbExposure, 1e-3);");
    expect(frag).toMatch(/float rim = sil2 \* .*\(1\.0 - smoothstep\(0\.15, 0\.7, uNight\)\) \* clearSky \* \(1\.0 - shd\);/);
    // the rim prints the pigment itself (÷ exposure, × exposure at the end): never a bloom-hot highlight
    expect(frag).toContain("col = mix(col, mix(uGoldCol, uRimCol, 0.3) / max(uWbExposure, 1e-3), rim * 0.85);");
    expect(frag).toContain(`+ ${KEYLINE_SHADOW_PX.toFixed(2)} * shd - 0.62 * lit`);
    expect(frag).toContain("float lit = smoothstep(0.15, 0.75, sunFace) * clearSky * (1.0 - uNight) * (1.0 - shd);");
    c.dispose();
  });
});

describe("P1-10 stale sumi strata and the kentō slip", () => {
  it("slips the keyblock whole device pixels from fog >= 0.5, never on Low", () => {
    expect(KENTO).toEqual({ fog: 0.5, keyline: 0.85 });
    expect(kentoPx(0.49, 2, false)).toBe(0);
    expect(kentoPx(0.5, 1, false)).toBe(1);
    expect(kentoPx(0.8, 0.8, false)).toBe(1);
    expect(kentoPx(0.8, 2.6, false)).toBe(3);
    expect(kentoPx(1, 2, true)).toBe(0);
    expect(kentoPx(Number.NaN, 2, false)).toBe(0);
    const full = compositeOf(false), low = compositeOf(true);
    full.composite.sync(new THREE.Vector3(0, 1, 0), 0, 0.7, 0, 0, 2);
    expect(full.composite.uniforms.uKento!.value).toBe(2);
    full.composite.sync(new THREE.Vector3(0, 1, 0), 0, 0.3, 0, 0, 2);
    expect(full.composite.uniforms.uKento!.value).toBe(0);
    low.composite.sync(new THREE.Vector3(0, 1, 0), 0, 1, 0, 0, 2);
    expect(low.composite.uniforms.uKento!.value).toBe(0);
    full.dispose(); low.dispose();
  });

  it("fetches every ink, depth and normal at the slipped texel, the scene at its own; Low keeps pk = p", () => {
    const c = compositeOf();
    const frag = c.material.fragmentShader;
    const main = frag.slice(frag.indexOf("void main()"));
    expect(main).toContain("ivec2 pk = clamp(p + ivec2(-1, 1) * int(uKento + 0.5), ivec2(0), hi);");
    expect(liteBlocks(frag)).toContain("ivec2 pk = p;");
    expect(main).toContain("vec3 col = wbScrub(texelFetch(uScene, p, 0).rgb);");
    for (const fetch of main.match(/(?:wbDist|texelFetch)\((?:clamp\()?\w+/g) ?? []) {
      if (fetch.includes("uScene")) continue;
      expect(fetch, fetch).toMatch(/\(pk$|\(clamp\(pk$|uInk$|uScene$/);
    }
    expect(main).not.toMatch(/wbDist\(clamp\(p \+|wbDist\(p\)|texelFetch\(uInk, (?:clamp\()?p\b/);
    expect(main).toContain(`edge *= mix(1.0, ${KENTO.keyline.toFixed(2)}, step(0.5, uKento));`);
    c.dispose();
  });

  it("stratifies the stale fog by height (sea bank, scalloped ribbon, far log wash, clear heights) and desaturates the sky", () => {
    const c = compositeOf();
    const frag = c.material.fragmentShader;
    // the strata need the view rays on every tier now
    const full = frag.replace(/#ifdef HB_LITE\n[\s\S]*?#(endif|else)/g, "");
    expect(full).toContain("uniform vec3 uLiteView;");
    expect(frag).toContain("float wy = uLiteView.z + dot(vec3(ndcF * uLiteView.xy, -1.0) * dc, normalize(uUpView));");
    expect(frag).toContain(`log2(max(dc / ${STALE_STRATA.logRef.toFixed(1)}, 1.0)) / ${STALE_STRATA.logSpan.toFixed(2)}`);
    expect(frag).toContain(`float bank = 1.0 - smoothstep(${STALE_STRATA.bank[0].toFixed(1)}, ${STALE_STRATA.bank[1].toFixed(1)}, wy);`);
    expect(frag).toContain(`smoothstep(${STALE_STRATA.clear[0].toFixed(1)}, ${STALE_STRATA.clear[1].toFixed(1)}, wy)`);
    expect(frag).toContain(`float k = uStale * ${STALE_STRATA.sky.toFixed(2)};`);
    expect(STALE_STRATA.sky).toBeCloseTo(0.28, 6);
    expect(STALE_STRATA.clear[1]).toBeLessThanOrEqual(64);
    // Pharos and the PSI beam stay legible
    expect(frag).toContain("k *= 1.0 - 0.85 * step(");
    expect(frag).toContain("k *= 1.0 - smoothstep(1.0, 2.5, yl * uWbExposure);");
    // the sea bank sits under the ribbon, the ribbon under the clear heights
    expect(STALE_STRATA.bank[1]).toBeLessThanOrEqual(STALE_STRATA.ribbon[0]);
    expect(STALE_STRATA.ribbon[1]).toBeLessThan(STALE_STRATA.clear[0]);
    c.dispose();
  });
});

describe("P1-03 kōzo washi after FXAA (FSR: in RCAS), one print, no recompile", () => {
  it("calibrates the fibre: the measured bake std, a 2 % RMS gain, the periodic laid lines off", () => {
    const n = 512, px = bakeWashiPaper(n);
    let sum = 0, sq = 0;
    for (let i = 0; i < n * n; i++) { const v = px[i * 2]! / 255 - 0.5; sum += v; sq += v * v; }
    const std = Math.sqrt(sq / (n * n) - (sum / (n * n)) ** 2);
    expect(Math.abs(std - WASHI_FIBRE_STD)).toBeLessThan(0.01);
    expect(WASHI_GAIN * std).toBeCloseTo(WASHI_RMS, 2);
    expect(WASHI_RMS).toBe(0.02);
    expect(WASHI_GLSL).toContain(`${WASHI_GAIN.toFixed(4)} * fibre`);
    expect(WASHI_GLSL).toMatch(/texture\(uPaper, [^;]*\)\.r - 0\.5;/);
    // P1-A the broad read carries G (the aperiodic mokume): still exactly two fetches, the fine one fibre only
    expect(WASHI_GLSL.match(/texture\(uPaper,/g)).toHaveLength(2);
    expect(WASHI_GLSL).toMatch(/vec2 broadRG = texture\(uPaper, [^;]*\)\.rg - 0\.5;/);
    expect(WASHI_GLSL).not.toMatch(/fwidth|dFd[xy]/);
  });

  it("assembles display-referred after FXAA in the shared pass, gated by uPaperOn", () => {
    const paper = createWashiPaperTexture(16);
    const paperFx = new WoodblockPaperEffect(paper), fxaa = new FXAAEffect();
    expect(paperFx.inputColorSpace).toBe(THREE.SRGBColorSpace);
    expect(paperFx.blendMode.blendFunction).toBe(BlendFunction.SRC);
    expect(paperFx.getFragmentShader()).toContain("outputColor = vec4(uPaperOn > 0.5 ? wbWashi(inputColor.rgb, gl_FragCoord.xy * uPrintTile.z + uPrintTile.xy) : inputColor.rgb, inputColor.a);");
    const pass = new EffectPass(new THREE.PerspectiveCamera(), fxaa, paperFx);
    pass.recompile();
    const frag = (pass.fullscreenMaterial as THREE.ShaderMaterial).fragmentShader;
    const fx = frag.indexOf("e0MainImage(color0, UV, color1)"), pp = frag.indexOf("e1MainImage(color0, UV, color1)");
    expect(fx).toBeGreaterThan(0);
    expect(pp).toBeGreaterThan(fx);
    expect(frag.indexOf("color0 = sRGBTransferOETF(color0);", fx)).toBeLessThan(pp);
    expect(frag.indexOf("color0 = sRGBToLinear(color0);", pp)).toBeGreaterThan(pp);
    const version = pass.fullscreenMaterial.version;
    paperFx.setOn(false); paperFx.setOn(true); paperFx.setTooth(0.7);
    expect(pass.fullscreenMaterial.version).toBe(version);   // uniforms only
    pass.dispose(); paper.dispose();
  });

  it("prints the same washi in RCAS after the sharpening and before the linear decode, only while FSR owns the screen", () => {
    const main = FSR_RCAS_FRAG.slice(FSR_RCAS_FRAG.indexOf("void main()"));
    const paperAt = main.indexOf("if (uPaperOn > 0.5) color = wbWashi(color, gl_FragCoord.xy * uPrintTile.z + uPrintTile.xy);");
    expect(paperAt).toBeGreaterThan(main.indexOf("color = clamp((e + w * (b + d + f + h)) * rcpL, 0.0, 1.0);"));
    expect(paperAt).toBeLessThan(main.indexOf("if (uOutputLinear > 0.5) color = fsrSrgbToLinear(color);"));
    expect(main).not.toContain("return;");
    const fsr = new Fsr1Pass();
    const u = fsr.rcasMat.uniforms;
    expect(u.uPaperOn!.value).toBe(0);
    const tex = createWashiPaperTexture(16);
    fsr.setPaper({ texture: tex, tooth: 0.7, night: 0.4, dpr: 2 });
    expect([u.uPaperOn!.value, u.uPaper!.value, u.uPaperTooth!.value, u.uPaperNight!.value, u.uPaperDpr!.value]).toEqual([1, tex, 0.7, 0.4, 2]);
    fsr.setPaper(null);
    expect(u.uPaperOn!.value).toBe(0);
    fsr.dispose(); tex.dispose();
  });
});

describe("P1-04 night suyari-gasumi: Prussian-indigo cut washi, fingered lobes", () => {
  it("mixes the day cream to a deep indigo night palette (no brown cardboard) with a dim kindei lip", () => {
    expect(SUYARI_NIGHT.lit).toBe("#24354c");
    for (const hex of Object.values(SUYARI_NIGHT)) expect(isAlarmScarlet(hex), hex).toBe(false);
    expect(hexToHsl(SUYARI_NIGHT.gold).hDeg).toBeGreaterThanOrEqual(36);
    const lip = new THREE.Color(SUYARI_NIGHT.gold);
    expect(0.2126 * lip.r + 0.7152 * lip.g + 0.0722 * lip.b).toBeLessThanOrEqual(0.1);
    const paper = createWashiPaperTexture(16);
    const finish = new WoodblockFinishEffect(paper);
    // P1-A the night plate (woodblockMood weights, published by WoodblockMaterials) prints the indigo suyari
    const saved = { ...woodblockMood.weights };
    try {
      for (const k of Object.keys(woodblockMood.weights) as (keyof typeof woodblockMood.weights)[]) woodblockMood.weights[k] = k === "night" ? 1 : 0;
      finish.setNight(1);
      const night = new THREE.Color(SUYARI_NIGHT.lit).convertLinearToSRGB();
      expect((finish.uniforms.get("uBandLit")!.value as THREE.Vector3).z).toBeCloseTo(night.b, 4);
    } finally {
      Object.assign(woodblockMood.weights, saved);
    }
    const frag = finish.getFragmentShader();
    expect(frag).toContain("vec3 lit = uBandLit, edgeCol = uBandEdge;");
    expect(frag).not.toContain("uBandNight");
    expect(frag).not.toContain("mix(1.0, 0.42, uNight)");
    // the bands print after the manual encode (sRGB pigments on display values)
    expect(frag.indexOf("wbSuyari(uv, k, 0.0")).toBeGreaterThan(frag.indexOf("vec3 c = sRGBTransferOETF("));
    finish.dispose(); paper.dispose();
  });

  it("cuts the inner tiers as flat-shelved pill fingers, not sine swells", () => {
    const frag = new WoodblockFinishEffect(createWashiPaperTexture(16)).getFragmentShader();
    expect(frag).not.toMatch(/sin\(uv\.x \* (9|13)\.0/);
    expect(frag.match(/wbPill\(uv\.x, /g)).toHaveLength(2);
    // CPU mirror: level on the shelf, round-cut ends, open between the fingers
    const pill = (x: number, period: number) => {
      const q = (((x / period) % 1 + 1) % 1 - 0.5) * period;
      const d = Math.max(Math.abs(q) - SUYARI_FINGERS.flat, 0) / SUYARI_FINGERS.round;
      return Math.sqrt(Math.max(1 - d * d, 0));
    };
    const P = SUYARI_FINGERS.period[0];
    expect(pill(0.5 * P, P)).toBe(1);
    expect(pill(0.5 * P + SUYARI_FINGERS.flat * 0.9, P)).toBe(1);
    expect(pill(0.5 * P + SUYARI_FINGERS.flat + SUYARI_FINGERS.round * 0.5, P)).toBeGreaterThan(0.5);
    expect(pill(0.001, P)).toBe(0);
    expect(SUYARI_FINGERS.flat + SUYARI_FINGERS.round).toBeLessThan(0.5 * Math.min(...SUYARI_FINGERS.period));
  });
});

/** Every press program through one compiler process; `finish` and `paper` get the mainImage caller postprocessing writes. */
it.skipIf(!GLSLANG)("the press programs compile under glslangValidator (GLSL ES 3.00): composite, finish, paper, FSR RCAS", () => {
  const HEAD = "#version 300 es\nprecision highp float;\nprecision highp int;\n";
  const effectMain = (color: string) => `
out vec4 fragColor;
void main() { vec4 o; mainImage(${color}, gl_FragCoord.xy / 512.0, o); fragColor = o; }
`;
  const composite = (lite: boolean) => {
    const c = compositeOf(lite);
    const defs = Object.keys(c.material.defines).map((k) => `#define ${k}`).join("\n");
    const src = `#version 300 es\n${defs}\nprecision highp float;\nprecision highp int;\n${c.material.fragmentShader}`;
    c.dispose();
    return src;
  };
  const paper = createWashiPaperTexture(16);
  const finish = new WoodblockFinishEffect(paper), paperFx = new WoodblockPaperEffect(paper);
  try {
    expect(compileGlslBatch([
      { name: "composite.frag", src: composite(false) },
      { name: "composite-lite.frag", src: composite(true) },
      // after three's colour-space chunk
      { name: "finish.frag", src: `${HEAD}${THREE.ShaderChunk.colorspace_pars_fragment}\n${finish.getFragmentShader()}${effectMain("vec4(1.2, 0.8, 0.3, 1.0)")}` },
      { name: "paper.frag", src: `${HEAD}${paperFx.getFragmentShader()}${effectMain("vec4(0.6, 0.5, 0.3, 1.0)")}` },
      // with the washi, under three's GLSL1 → ES 3.00 shims
      { name: "rcas.frag", src: `${HEAD}#define varying in\n#define texture2D texture\nout highp vec4 pc_fragColor;\n#define gl_FragColor pc_fragColor\n${FSR_RCAS_FRAG}\n` },
    ])).toEqual(["", "", "", "", ""]);
  } finally {
    finish.dispose(); paperFx.dispose(); paper.dispose();
  }
});

describe("P1-12 D1=B beacon-only HDR rolloff and the analytic finished beacon", () => {
  const Y = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

  it("ships the rolloff in wbSoftclip3 after the knee (mix toward the max channel, smoothstep(1.2, 3.0, m) × 0.45)", () => {
    expect(WB_BEACON_ROLLOFF).toEqual({ from: 1.2, full: 3, k: 0.45 });
    expect(WB_SOFTCLIP_GLSL).toContain("c = mix(c, vec3(m), smoothstep(1.2, 3.0, m) * 0.45);");
    expect(WB_SOFTCLIP_GLSL.indexOf("if (m <= 0.85) return c;")).toBeLessThan(WB_SOFTCLIP_GLSL.indexOf("smoothstep(1.2, 3.0, m)"));
  });

  it("is strictly hue-preserving to m = 1.2, monotone in m and < 1 everywhere", () => {
    const base = [1, 0.55, 0.2];
    let prevY = 0, prevMax = 0;
    for (let m = 0.05; m < 40; m *= 1.07) {
      const f = woodblockSoftclipRgb(base.map((v) => v * m) as [number, number, number]);
      if (m <= WB_BEACON_ROLLOFF.from) {
        expect(f[1]! / f[0]!).toBeCloseTo(0.55, 9);
        expect(f[2]! / f[0]!).toBeCloseTo(0.2, 9);
      }
      expect(Math.max(...f)).toBeLessThan(1);
      expect(Math.max(...f)).toBeGreaterThanOrEqual(prevMax - 1e-12);
      expect(Y(f)).toBeGreaterThan(prevY);
      prevY = Y(f); prevMax = Math.max(...f);
      // channel order is kept: the rolloff only ever pulls toward the max channel
      expect(f[0]!).toBeGreaterThanOrEqual(f[1]!);
      expect(f[1]!).toBeGreaterThanOrEqual(f[2]!);
    }
  });

  it("derives WB_FINISHED_BEACON = 0.85 from the beacon core (#FFE0A8 at exposed max 2.6) through the shipped curve", () => {
    const model = woodblockFinishedBeaconY();
    expect(WB_BEACON_CORE.m).toBe(2.6);
    expect(model).toBeGreaterThan(0.84);
    expect(model).toBeLessThan(0.88);
    expect(Math.abs(model - WB_FINISHED_BEACON)).toBeLessThan(0.005);
    // the rolloff is what lifts the beacon over every pure-shoulder print of the same core
    const c = new THREE.Color(WB_BEACON_CORE.hex), mx = Math.max(c.r, c.g, c.b);
    const pure = [c.r, c.g, c.b].map((v) => (v / mx) * (0.85 + 0.15 * ((2.6 - 0.85) / (2.6 - 0.85 + 0.15))));
    expect(model).toBeGreaterThan(Y(pure));
    // robust to the measured core level: anywhere in 2.5..8 the finished beacon stays within 0.85 ± 0.03
    for (const m of [2.5, 3, 4, 8]) expect(Math.abs(woodblockFinishedBeaconY(m) - WB_FINISHED_BEACON)).toBeLessThan(0.03);
  });
});

describe("P1-A the press revival: enkin ink, Atlas seams, zero-fetch curvature, glow guard, mokume washi, 7-mood suyari", () => {
  const MOODS = Object.keys(WB_KEYLINE_MOOD_INK) as WoodblockMoodKey[];
  const only = (k: WoodblockMoodKey) => Object.fromEntries(MOODS.map((m) => [m, m === k ? 1 : 0])) as Record<WoodblockMoodKey, number>;
  const withMood = (w: Record<WoodblockMoodKey, number>, stale: number, fn: () => void) => {
    const saved = { ...woodblockMood.weights }, savedStale = woodblockMood.stale;
    Object.assign(woodblockMood.weights, w); woodblockMood.stale = stale;
    try { fn(); } finally { Object.assign(woodblockMood.weights, saved); woodblockMood.stale = savedStale; }
  };
  const near = (a: THREE.Color, hex: string, eps = 2e-3) => {
    const b = new THREE.Color(hex);
    return Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < eps;
  };

  it("prints the hour plate's keyline ink (OKLab-blended), synced per frame into uInkCol", () => {
    for (const m of MOODS) expect(near(keylineMoodInk(only(m), new THREE.Color()), WB_KEYLINE_MOOD_INK[m]), m).toBe(true);
    expect(near(keylineMoodInk(only("noon"), new THREE.Color()), WOODBLOCK_TOKENS.inkKeyline)).toBe(true);
    // every pair, every 5 %: never scarlet, never inside the warm-hue guard
    for (let i = 0; i < MOODS.length; i++) for (let j = i + 1; j < MOODS.length; j++) for (let s = 0; s <= 20; s++) {
      const w = { ...only(MOODS[i]!), [MOODS[j]!]: s / 20 };
      w[MOODS[i]!] = 1 - s / 20;
      const hex = `#${keylineMoodInk(w, new THREE.Color()).getHexString()}`;
      expect(isAlarmScarlet(hex) || inWarmHueGuard(hex), `${MOODS[i]}→${MOODS[j]} ${s / 20} ${hex}`).toBe(false);
    }
    const c = compositeOf();
    try {
      withMood(only("night"), 0, () => {
        c.composite.sync(new THREE.Vector3(0, -1, 0), 1, 0, 0);
        expect(near(c.material.uniforms.uInkCol!.value as THREE.Color, WB_KEYLINE_MOOD_INK.night)).toBe(true);
      });
      withMood(only("dawn"), 0, () => {
        c.composite.sync(new THREE.Vector3(0.3, 0.2, 0), 0, 0, 0);
        expect(near(c.material.uniforms.uInkCol!.value as THREE.Color, WB_KEYLINE_MOOD_INK.dawn)).toBe(true);
      });
    } finally { c.dispose(); }
  });

  it("recedes distant keylines toward the horizon haze with a >= 0.40 contrast floor; the Pharos never recedes", () => {
    expect(1 - KEYLINE_RECESSION.max).toBeGreaterThanOrEqual(0.4);
    expect(KEYLINE_RECESSION.dist).toEqual([240, 1100]);
    const c = compositeOf();
    try {
      const frag = c.material.fragmentShader;
      expect(frag).toContain(`float recede = ${KEYLINE_RECESSION.max.toFixed(2)} * smoothstep(240.0, 1100.0, dc) * (1.0 - step(${(WOODBLOCK_OBJECT_IDS.pharos - 0.5).toFixed(1)}, oid)) * (1.0 - loupe);`);
      expect(frag).toContain("vec3 inkCol = mix(uInkCol, uWbHorizonHaze, recede);");
      expect(c.material.uniforms.uWbHorizonHaze).toBe(woodblockGlobals.uWbHorizonHaze);
      expect(c.material.uniforms.uAtlasMix).toBe(woodblockGlobals.uAtlasMix);
    } finally { c.dispose(); }
  });

  it("merges agreeing architectural seams at Atlas only: silhouettes, creases, the fleet, the Pharos and thin pixels keep their ink", () => {
    expect(ATLAS_SEAM.k).toBeLessThan(1);
    const c = compositeOf();
    try {
      const frag = c.material.fragmentShader;
      // the seam weight needs Atlas (uAtlasMix), a non-thin architectural pixel and an architectural, non-thin neighbour
      expect(frag).toContain(`float seamK = ${ATLAS_SEAM.k.toFixed(2)} * uAtlasMix * (1.0 - thin) * step(${(OBJECT_ID_FIRST - 0.5).toFixed(1)}, oid) * step(oid, ${(OBJECT_ID_LAST + 0.5).toFixed(1)});`);
      expect(frag).toContain("float seam1 = seamK * (1.0 - f1.z)");
      expect(frag).toContain("idEdge = max(idEdge, near2 * step(0.5, abs(o2 - oid)) * (1.0 - seam2));");
      // only idEdge attenuates: the depth silhouette and crease terms are untouched
      expect(frag).toContain("float edge = max(stroke * boxing, max(crease * 0.55 * creaseFade, idEdge * 0.85)) * inkW * uInkStrength;");
      expect(frag).not.toMatch(/stroke \*= [^;]*seam|crease \*= [^;]*seam/);
    } finally { c.dispose(); }
    // the architectural range excludes every hull id and the Pharos
    expect(OBJECT_ID_LAST).toBeLessThan(WB_FLEET_OBJECT_IDS.first);
    expect(WOODBLOCK_OBJECT_IDS.pharos).toBeGreaterThan(OBJECT_ID_LAST);
  });

  it("reads signed curvature from the RT1 taps it already fetched: concave pools damp ink, sunlit ridges lift a 1-px karazuri", () => {
    const full = compositeOf(), lite = compositeOf(true);
    try {
      const frag = full.material.fragmentShader;
      // zero new fetches: the centre and its two neighbours, as before
      expect(frag.match(/texelFetch\(uInk,/g)).toHaveLength(3);
      expect(frag).toContain("curv += near1 * step(abs(o1 - oid), 0.5) * (n1.x - nc.x);");
      expect(frag).toContain("curv += near2 * step(abs(o2 - oid), 0.5) * (n2.y - nc.y);");
      expect(frag).toContain(`crease *= 1.0 - ${WB_FUCHI.soften.toFixed(2)} * ridge;`);
      expect(frag).toContain(`col = mix(col, inkCol / max(uWbExposure, 1e-3), ${WB_FUCHI.pool.toFixed(2)} * hollow * wet);`);
      // the karazuri lift: day only (ridge carries 1 − uNight) and clamped out by night
      expect(frag).toContain(`col = mix(col, uRimCol / max(uWbExposure, 1e-3), ${WB_FUCHI.rim.toFixed(2)} * ridge * wet * (1.0 - smoothstep(0.15, 0.5, uNight)));`);
      expect(frag).toMatch(/float ridge = [^;]*\(1\.0 - uNight\) \* \(1\.0 - shd\);/);
      // Low has no normals: none of it compiles there
      expect(liteBlocks(lite.material.fragmentShader)).not.toMatch(/ridge|hollow|curv \+=/);
      expect(WB_FUCHI.rim).toBeLessThanOrEqual(0.2);
    } finally { full.dispose(); lite.dispose(); }
  });

  it("never slices a bright Pass-B glow with the keyblock (night-gated; any hour past an HDR emissive)", () => {
    expect(KEYLINE_GLOW_GUARD.y[0]).toBe(0.16);
    expect(KEYLINE_GLOW_GUARD.highY[0]).toBe(0.75);
    const c = compositeOf();
    try {
      const frag = c.material.fragmentShader;
      expect(frag).toContain("float glowY = dot(col, vec3(0.2126, 0.7152, 0.0722)) * uWbExposure;");
      expect(frag).toContain("edge *= 1.0 - glowK;");
      // measured on the scene colour before any ink lands
      expect(frag.indexOf("float glowY")).toBeLessThan(frag.indexOf("col = mix(col, ink, clamp(edge, 0.0, 1.0));"));
    } finally { c.dispose(); }
    // CPU mirror: warm windows/lanterns/fires and the beacon at night are spared; night snow/cool sails and day stone keep their keylines
    const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const guard = (y: number, night: number, warm = 1) => {
      const gn = ss(KEYLINE_GLOW_GUARD.night[0], KEYLINE_GLOW_GUARD.night[1], night);
      return Math.max(
        ss(KEYLINE_GLOW_GUARD.y[0], KEYLINE_GLOW_GUARD.y[1], y) * warm * gn,
        ss(KEYLINE_GLOW_GUARD.highY[0], KEYLINE_GLOW_GUARD.highY[1], y) * Math.max(gn, ss(KEYLINE_GLOW_GUARD.day[0], KEYLINE_GLOW_GUARD.day[1], y)),
      );
    };
    expect(guard(0.27, 1, 1)).toBe(1);   // inhabited window at night
    expect(guard(0.135, 1, 1)).toBe(0);  // night snow / pool stays inked
    expect(guard(0.50, 1, 0)).toBe(0);   // cool moonlit sail stays inked
    expect(guard(0.95, 1, 0)).toBe(1);   // beacon core spared regardless of tint
    expect(guard(0.88, 0, 1)).toBe(0);   // sunlit stone by day keeps its keyline
    expect(guard(1.4, 0, 1)).toBe(1);    // day HDR emissive spared
  });

  it("bakes G as aperiodic mokume + baren arcs at <= 0.8 % RMS from the one broad fetch, quiet tiles intact", () => {
    // the grain's measured std and its print RMS
    const n = 512, px = bakeWashiPaper(n);
    let sum = 0, sq = 0;
    for (let i = 0; i < n * n; i++) { const v = px[i * 2 + 1]! / 255 - 0.5; sum += v; sq += v * v; }
    const std = Math.sqrt(sq / (n * n) - (sum / (n * n)) ** 2);
    expect(Math.abs(sum / (n * n))).toBeLessThan(2e-3);
    expect(Math.abs(std - WASHI_GRAIN_STD)).toBeLessThan(0.01);
    expect(WASHI_GRAIN_GAIN * std).toBeCloseTo(WASHI_GRAIN_RMS, 3);
    expect(WASHI_GRAIN_RMS).toBeLessThanOrEqual(0.008);
    expect(WASHI_GLSL).toContain(`${WASHI_GRAIN_GAIN.toFixed(4)} * broadRG.y`);
    // aperiodic: no lag carries the pattern back onto itself (the retired laid lines correlated ~1 at their period)
    const m = 256, small = bakeWashiPaper(m);
    const g = (x: number, y: number) => small[((((y % m) + m) % m) * m + (((x % m) + m) % m)) * 2 + 1]! / 255 - 0.5;
    let v0 = 0;
    for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) v0 += g(x, y) ** 2;
    const ac = (dx: number, dy: number) => { let s = 0; for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) s += g(x, y) * g(x + dx, y + dy); return s / v0; };
    for (let lag = 4; lag <= 64; lag += 2) expect(ac(0, lag), `y lag ${lag}`).toBeLessThan(0.5);
    for (let lag = 16; lag <= 128; lag += 8) expect(ac(lag, 0), `x lag ${lag}`).toBeLessThan(0.5);

    // the 32-px ma quiet-tile check (check-visual-guards: σ < 6, 4-neighbour Laplacian variance < 60 on 8-bit luma) on
    // flat sky, calm sea and a midtone wash, printed by a CPU twin of wbWashi (High tooth, day, DPR 1, REPEAT bilinear)
    const tex = (u: number, v: number, ch: number) => {
      const x = u * n - 0.5, y = v * n - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
      const at = (i: number, j: number) => px[((((j % n) + n) % n) * n + (((i % n) + n) % n)) * 2 + ch]! / 255;
      return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
    };
    const ign = (x: number, y: number) => { const f = (v: number) => v - Math.floor(v); return f(52.9829189 * f(x * 0.06711056 + y * 0.00583715)); };
    const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const print = (c: readonly [number, number, number], fx: number, fy: number, grain: number) => {
      const bu = fx / (WASHI_SIZE * 2), bv = fy / (WASHI_SIZE * 2);
      const broadR = tex(bu, bv, 0) - 0.5, broadG = tex(bu, bv, 1) - 0.5;
      const fine = tex(fx / WASHI_SIZE + 0.37, fy / WASHI_SIZE + 0.61, 0) - 0.5;
      const fibre = 0.95 * broadR + 0.3122 * fine;
      const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      const paperLit = ss(0.08, 0.35, y) * (1 - 0.6 * ss(0.5, 0.9, y)), wash = ss(0.06, 0.25, y) * (1 - ss(0.45, 0.7, y));
      const mod = paperLit * (WASHI_GAIN * fibre + grain * broadG) - wash * WASHI_POOL * ss(0.05, 0.35, -fibre);
      const k = 1 + Math.min(WASHI_MOD_MAX, Math.max(-WASHI_MOD_MAX, mod));
      const d = ign(fx, fy) + ign(fx + 5.588, fy + 7.31) - 1;
      return c.map((v) => Math.round(Math.min(1, Math.max(0, v * k + d / 255)) * 255));
    };
    const tile = (c: readonly [number, number, number], x0: number, y0: number, grain: number) => {
      const L = new Float64Array(32 * 32);
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
        const o = print(c, x0 + x + 0.5, y0 + y + 0.5, grain);
        L[y * 32 + x] = 0.2126 * o[0]! + 0.7152 * o[1]! + 0.0722 * o[2]!;
      }
      let s = 0, q = 0, ls = 0, lq = 0, lc = 0;
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
        const v = L[y * 32 + x]!; s += v; q += v * v;
        if (x > 0 && y > 0 && x < 31 && y < 31) {
          const lap = L[(y - 1) * 32 + x]! + L[(y + 1) * 32 + x]! + L[y * 32 + x - 1]! + L[y * 32 + x + 1]! - 4 * v;
          ls += lap; lq += lap * lap; lc++;
        }
      }
      return { sigma: Math.sqrt(Math.max(0, q / 1024 - (s / 1024) ** 2)), lapVar: Math.max(0, lq / lc - (ls / lc) ** 2) };
    };
    const flats: readonly (readonly [number, number, number])[] = [[0.62, 0.78, 0.92], [0.35, 0.52, 0.6], [0.52, 0.46, 0.38]];
    for (const c of flats) for (let i = 0; i < 10; i++) {
      const x0 = (i * 211) % 992, y0 = (i * 367 + 64) % 992;
      const on = tile(c, x0, y0, WASHI_GRAIN_GAIN), off = tile(c, x0, y0, 0);
      expect(on.sigma, `${c} @${x0},${y0}`).toBeLessThan(6);
      expect(on.lapVar, `${c} @${x0},${y0}`).toBeLessThan(60);
      // the grain is a whisper: it barely moves either statistic
      expect(on.sigma - off.sigma).toBeLessThan(1.5);
      expect(on.lapVar - off.lapVar).toBeLessThan(3);
    }
  });

  it("blends the Atlas suyari across all seven hour plates (+ storm aizuri-e, stale sumi), never scarlet, with an achromatic karazuri emboss", () => {
    for (const m of MOODS) for (const hex of Object.values(SUYARI_MOODS[m])) {
      expect(isAlarmScarlet(hex), `${m} ${hex}`).toBe(false);
      expect(inWarmHueGuard(hex), `${m} ${hex}`).toBe(false);
    }
    for (const m of MOODS) expect(hexToHsl(SUYARI_MOODS[m].gold).hDeg, m).toBeGreaterThanOrEqual(36);
    const hexOf = (c: readonly number[]) => `#${new THREE.Color(c[0], c[1], c[2]).getHexString()}`;
    // a lone plate prints its own pigments; every pair, every 5 %, at full and storm saturation and stale, stays legal
    for (const m of MOODS) expect(hexOf(suyariPigment("lit", only(m), 1, 0))).toBe(SUYARI_MOODS[m].lit);
    for (let i = 0; i < MOODS.length; i++) for (let j = i + 1; j < MOODS.length; j++) for (let s = 0; s <= 20; s++) {
      const w = only(MOODS[i]!);
      w[MOODS[i]!] = 1 - s / 20; w[MOODS[j]!] = s / 20;
      for (const part of ["lit", "edge", "gold"] as const) for (const [sat, stale] of [[1, 0], [0.3, 0], [1, 1]] as const) {
        const hex = hexOf(suyariPigment(part, w, sat, stale));
        expect(isAlarmScarlet(hex) || inWarmHueGuard(hex), `${MOODS[i]}→${MOODS[j]} ${s / 20} ${part} ${sat}/${stale} ${hex}`).toBe(false);
      }
    }
    // stale greys the bands (never a calm cream)
    const chroma = (c: readonly number[]) => Math.max(...c) - Math.min(...c);
    expect(chroma(suyariPigment("lit", only("noon"), 1, 1))).toBeLessThan(chroma(suyariPigment("lit", only("noon"), 1, 0)) * 0.8);
    const paper = createWashiPaperTexture(16), finish = new WoodblockFinishEffect(paper);
    try {
      withMood(only("dusk"), 0, () => {
        finish.setNight(0);
        const want = new THREE.Color(SUYARI_MOODS.dusk.edge).convertLinearToSRGB();
        expect((finish.uniforms.get("uBandEdge")!.value as THREE.Vector3).x).toBeCloseTo(want.r, 3);
      });
      const frag = finish.getFragmentShader();
      expect(frag).toContain("relief = (side > 0.5 ? -1.0 : 1.0) * bevel;");
      expect(frag).toContain(`cream *= 1.0 + ${SUYARI_EMBOSS.k.toFixed(3)} * relief * mix(1.0, ${SUYARI_EMBOSS.night.toFixed(2)}, uNight);`);
      expect(SUYARI_EMBOSS.k).toBeLessThanOrEqual(0.08);
    } finally { finish.dispose(); paper.dispose(); }
  });
});

describe("P2-C press hooks: the Reader's Loupe, the living suri and press-proof lenses, the tiled print", () => {
  it("defaults are neutral, and every effect sits behind a uniform guard (the default frame is the unhooked frame)", () => {
    for (const lite of [false, true]) {
      const c = compositeOf(lite), u = c.composite.uniforms;
      expect((u.uLoupe!.value as THREE.Vector4).toArray()).toEqual([0, 0, 0, 0]);
      expect((u.uSuri!.value as THREE.Vector2).toArray()).toEqual([1, 0]);
      expect((u.uPrintTile!.value as THREE.Vector3).toArray()).toEqual([0, 0, 1]);
      const f = c.material.fragmentShader;
      // the loupe share is exactly 0 while it is off; the ring and the suri only run when asked for
      expect(f).toContain("float loupe = uLoupe.w > 0.0 ?");
      expect(f).toContain("if (uLoupe.w > 0.0) {");
      expect(f).toContain("if (uSuri.x < 1.0 || uSuri.y > 0.5) outc = wbSuri(");
      expect(f).toContain("vec2 pg = vec2(p) * uPrintTile.z + uPrintTile.xy;");
      expect(f).not.toMatch(/float\(p\.[xy]\)/);
      c.dispose();
    }
  });

  it("the loupe deepens the keyblock 25 %, clears the aerial taper and recession, and never clears the stale fog", () => {
    const c = compositeOf(), f = c.material.fragmentShader;
    expect(LOUPE.ink).toBe(0.25);
    expect(LOUPE.ringPx).toBe(1.5);
    expect(f).toContain("edge *= 1.0 + 0.25 * loupe;");
    expect(f).toContain("smoothstep(120.0, 520.0, dc) * (1.0 - loupe)");
    expect(f).toMatch(/oid\)\) \* \(1\.0 - loupe\);/);
    const fog = f.slice(f.indexOf("if (uStale > 0.001)"), f.indexOf("P2-C the loupe's"));
    expect(fog).not.toContain("loupe");
    c.dispose();
  });

  it("setLoupe takes CSS px and scales by the render DPR; bad input turns it off", () => {
    const c = compositeOf(), u = c.composite.uniforms;
    c.composite.setLoupe(100, 50, 80, 1);
    expect((u.uLoupe!.value as THREE.Vector4).toArray()).toEqual([100, 50, 80, 1]);
    c.composite.sync(new THREE.Vector3(0, 1, 0), 0, 0, 0, 0, 2);
    expect((u.uLoupe!.value as THREE.Vector4).toArray()).toEqual([200, 100, 160, 1]);
    c.composite.setLoupe(10, 10, 40, 3);
    expect((u.uLoupe!.value as THREE.Vector4).w).toBe(1);
    for (const [x, y, r, k] of [[NaN, 0, 40, 1], [0, 0, 0, 1], [0, 0, 40, 0], [0, 0, -4, 1], [0, Infinity, 40, 1]] as const) {
      c.composite.setLoupe(x, y, r, k);
      expect((u.uLoupe!.value as THREE.Vector4).toArray()).toEqual([0, 0, 0, 0]);
    }
    c.dispose();
  });

  it("the suri progress clamps and the proof lens codes round-trip", () => {
    const c = compositeOf(), v = c.composite.uniforms.uSuri!.value as THREE.Vector2;
    c.composite.setSuriProgress(0.4); expect(v.x).toBe(0.4);
    c.composite.setSuriProgress(-2); expect(v.x).toBe(0);
    c.composite.setSuriProgress(7); expect(v.x).toBe(1);
    c.composite.setSuriProgress(NaN); expect(v.x).toBe(1);
    for (const lens of ["sumi", "aizuri", "full"] as const) {
      c.composite.setProofLens(lens);
      expect(v.y).toBe(PROOF_LENS_CODE[lens]);
      expect(c.composite.proofLens).toBe(lens);
    }
    expect(SURI_STAGES).toEqual([0.25, 0.55, 0.85]);
    c.dispose();
  });

  it("the tiled print maps the composite's brush / tooth and the washi together; bad input restores the screen", () => {
    const c = compositeOf(), paper = createWashiPaperTexture(16), fx = new WoodblockPaperEffect(paper);
    c.composite.setPrintTile(1920, 1080, 0.5);
    fx.setPrintTile(1920, 1080, 0.5);
    expect((c.composite.uniforms.uPrintTile!.value as THREE.Vector3).toArray()).toEqual([1920, 1080, 0.5]);
    expect((fx.uniforms.get("uPrintTile")!.value as THREE.Vector3).toArray()).toEqual([1920, 1080, 0.5]);
    expect(fx.getFragmentShader()).toContain("wbWashi(inputColor.rgb, gl_FragCoord.xy * uPrintTile.z + uPrintTile.xy)");
    c.composite.setPrintTile(0, 0, 0);
    fx.setPrintTile(NaN, 0, 1);
    expect((c.composite.uniforms.uPrintTile!.value as THREE.Vector3).toArray()).toEqual([0, 0, 1]);
    expect((fx.uniforms.get("uPrintTile")!.value as THREE.Vector3).toArray()).toEqual([0, 0, 1]);
    c.dispose(); fx.dispose(); paper.dispose();
  });

  it("proof pigments and the loupe's brass stay outside One Scarlet; the proof paper never crosses the bloom threshold", () => {
    for (const hex of Object.values(WB_PROOF)) expect(isAlarmScarlet(hex), hex).toBe(false);
    expect(hexToHsl(WB_PROOF.brass).hDeg).toBeGreaterThan(30);
    const p = new THREE.Color(WB_PROOF.paper);
    expect((0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b) * WB_PROOF_PAPER_K).toBeLessThan(0.9);
  });
});

describe("WoodblockMRTPass scene partition", () => {
  type Caches = { cachedNodes: unknown[]; cachedParents: unknown[]; renderables: unknown[]; cacheScene: unknown; ensureStructure(): void };
  const pass = (scene: THREE.Scene) => {
    const mrt = new WoodblockMRTPass(scene, new THREE.PerspectiveCamera());
    return { mrt, caches: mrt as unknown as Caches };
  };

  it("lets go of every cached node when Low stops partitioning", () => {
    const scene = new THREE.Scene(); scene.add(new THREE.Mesh());
    const { mrt, caches } = pass(scene);
    caches.ensureStructure();
    expect(caches.cachedNodes.length).toBeGreaterThan(0);
    mrt.setLite(true);
    expect([caches.cachedNodes.length, caches.cachedParents.length, caches.renderables.length, caches.cacheScene]).toEqual([0, 0, 0, null]);
    mrt.dispose();
  });

  it("warns once in development about overlays that would lose a shadow or hide a press mesh", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const press = new THREE.MeshBasicMaterial(); press.userData.wbMrt = true;
    const scene = new THREE.Scene(), overlay = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    overlay.name = "overlay"; overlay.castShadow = true;
    const child = new THREE.Mesh(new THREE.BufferGeometry(), press); child.name = "stone"; overlay.add(child);
    scene.add(overlay);
    const { mrt, caches } = pass(scene);
    caches.ensureStructure();
    scene.add(new THREE.Group()); caches.ensureStructure();
    expect(warn.mock.calls.map(([m]) => m)).toEqual([expect.stringMatching(/overlay casts a shadow; overlay hides stone/)]);
    warn.mockRestore(); mrt.dispose();
  });
});
