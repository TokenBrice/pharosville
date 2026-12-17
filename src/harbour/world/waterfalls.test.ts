import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layout from "../data/layout.json";
import type { WaterfallAnchorV3 } from "../layout/types";
import { kasumiAlpha, kasumiNightCap, KIGO_MIST, KIGO_PIGMENTS } from "../life/kigo-drift";
import { lagoonFrom } from "../life/koi";
import {
  plungesIntoLagoon, WATERFALL_NIGHT_RUNG, WATERFALL_PLUNGE_RATE, WATERFALL_RIBBON_FRAG, WATERFALL_RIBBON_VERT, Waterfalls,
  waterfallNightCap, waterfallSeed, waterfallValue,
} from "./waterfalls";
import { WB_FINISHED_BEACON, WOODBLOCK_TOKENS } from "./woodblock-palette";
import { woodblockGlobals } from "./shaders/woodblock";

const falls = (layout as unknown as { waterfalls: WaterfallAnchorV3[] }).waterfalls;
const mainOf = (frag: string) => frag.slice(frag.indexOf("void main()"));
type Island = { id: string; land: Array<{ holes: Array<Array<[number, number]>> }> };
const gardenHole = (layout as unknown as { islands: Island[] }).islands.find((i) => i.id === "stroll-garden")!.land[0].holes[0];

describe("P2-03 carved jade taki", () => {
  it("gives every fall its own seed (strands, warp, pace): the garden and Acropolis falls never scroll in lockstep", () => {
    expect(falls.map((f) => f.id).sort()).toEqual(["acropolis", "garden"]);
    const seeds = falls.map((f) => waterfallSeed(f.id));
    expect(new Set(seeds).size).toBe(seeds.length);
    for (const s of seeds) { expect(s).toBeGreaterThanOrEqual(0); expect(s).toBeLessThan(97); }
    expect(waterfallSeed("garden")).toBe(waterfallSeed("garden"));
    const w = new Waterfalls(falls);
    const ribbons = w.materials.filter((m) => m.name === "hb_wb_waterfall");
    expect(ribbons).toHaveLength(falls.length);
    expect(ribbons.map((m) => m.uniforms.uSeed!.value)).toEqual(seeds);
    // one program for every fall: same source, same defines, same cache key; the clocks and woodblock globals shared
    expect(new Set(ribbons.map((m) => m.fragmentShader)).size).toBe(1);
    expect(new Set(ribbons.map((m) => m.customProgramCacheKey())).size).toBe(1);
    expect(ribbons[0].uniforms.uTime).toBe(ribbons[1].uniforms.uTime);
    expect(ribbons[0].uniforms.uWbLadderRef).toBe(woodblockGlobals.uWbLadderRef);
    // each sheet draws with its own fall's material and size
    falls.forEach((f, i) => {
      const sheet = w.group.children.find((o) => o.name === `waterfall-${f.id}`) as THREE.Mesh;
      expect(sheet.material).toBe(ribbons[i]);
      expect((ribbons[i].uniforms.uSize!.value as THREE.Vector2).x).toBe(f.widthM);
    });
    // no mist cards (P3-01: the kigo drift is the one kasumi owner) and no ring meshes: the plunge rings are painted on the sheet
    expect(w.group.children.filter((o) => /mist/i.test(o.name))).toHaveLength(0);
    expect(w.materials.map((m) => m.name)).toEqual(falls.map(() => "hb_wb_waterfall"));
    expect(w.group.children.some((o) => /foam|ring|breaker/i.test(o.name))).toBe(false);
    w.setLite(true);
    expect(w.materials.every((m) => "HB_LITE" in m.defines)).toBe(true);
    w.dispose();
  });

  it("prints three or four strands parted by wet-rock gaps, a lip highlight and aeration at the plunge", () => {
    const f = WATERFALL_RIBBON_FRAG;
    expect(f).toContain("float nS = 3.0 + step(0.5, h11(5.0));");
    expect(f).toContain("float gap = 1.0 - smoothstep(gapW - aaS, gapW + aaS, min(fx, 1.0 - fx));");
    expect(f).toContain("float lip = 1.0 - smoothstep(0.012, 0.012 + aaY, abs(vUv.y - 0.035));");
    expect(f).toContain("smoothstep(0.72, 1.0, vUv.y)");
    // the dashes lengthen and quicken downward (free fall), never a uniform conveyor
    expect(f).toContain("6.0 * sqrt(vUv.y + 0.02)");
  });

  it("paints crisp concentric plunge-pool rings born at most once a second", () => {
    expect(WATERFALL_PLUNGE_RATE).toBeLessThanOrEqual(1);
    expect(WATERFALL_RIBBON_FRAG).toContain(`float f0 = fract(uTime * ${WATERFALL_PLUNGE_RATE.toFixed(2)} + h11(23.0));`);
    // two rings alive, each over two birth periods: births stay at the rate
    expect(WATERFALL_RIBBON_FRAG).toContain("for (int k = 0; k < 2; k++)");
    expect(WATERFALL_RIBBON_FRAG).toContain("float u = (f0 + float(k)) * 0.5");
  });

  it("calibrates the night sheet under WATERFALL_NIGHT_RUNG × uWbLadderRef (never a glowing white ribbon)", () => {
    expect(WATERFALL_NIGHT_RUNG).toBeLessThanOrEqual(0.16);
    expect(waterfallNightCap(1)).toBeCloseTo(0.16 * WB_FINISHED_BEACON, 9);
    expect(waterfallNightCap(0)).toBeGreaterThan(10);
    expect(waterfallNightCap(0.4)).toBeGreaterThan(0.5);
    expect(WATERFALL_RIBBON_FRAG).toContain(`float capY = ${WATERFALL_NIGHT_RUNG.toFixed(2)} * uWbLadderRef / max(uNight * uNight, 1e-3);`);
    const main = mainOf(WATERFALL_RIBBON_FRAG);
    // the cap is the last word on the colour before the exposure divide
    expect(main.indexOf("col *= min(1.0, capY / max(wbLuma(col), 1e-4));")).toBeGreaterThan(main.indexOf("col = wbAizuri(col, uAizuriSat);"));
    expect(main.indexOf("col *= min(1.0, capY")).toBeLessThan(main.indexOf("gColor ="));
  });

  it("keeps every derivative ahead of the fray discard and the ring loop; the 6-arg LUT16 ink texel unchanged", () => {
    const main = mainOf(WATERFALL_RIBBON_FRAG);
    const cut = main.indexOf("if (frayed) discard;");
    let last = -1;
    for (const d of ["fwidth(", "dFdx(", "dFdy(", "wbStep("]) last = Math.max(last, main.lastIndexOf(d));
    expect(last).toBeGreaterThan(0);
    expect(last).toBeLessThan(cut);
    for (const branch of ["for (", "if ("]) expect(main.indexOf(branch)).toBeGreaterThanOrEqual(cut);
    expect(main.slice(0, main.indexOf("float aa = fwidth(v)"))).not.toContain("discard");
    expect(WATERFALL_RIBBON_FRAG).toContain("gInk = wbInkTexel(normalize(vViewN) * (gl_FrontFacing ? 1.0 : -1.0), 4.0, 0.55, 1.0, 0.0, 0.0);");
  });

  it("hands the plunge-foot mist to the kigo kasumi: <= 0.15 B paper at alpha <= 0.10 keeps the composited foot <= 0.16 B", () => {
    const w = new Waterfalls(falls);
    expect(w.materials.some((m) => m.name === "hb_wb_mist")).toBe(false);
    w.dispose();
    expect(KIGO_MIST.nightRung).toBeLessThanOrEqual(0.15);
    expect(KIGO_MIST.nightAlpha).toBeLessThanOrEqual(0.1);
    expect(kasumiAlpha(1, 0)).toBeCloseTo(KIGO_MIST.nightAlpha, 9);
    for (const ref of [0.7, 0.85, 1, WB_FINISHED_BEACON, 1.5]) {
      expect(kasumiNightCap(1, ref)).toBeCloseTo(KIGO_MIST.nightRung * ref, 9);
      // the brightest paper the card could carry (day paper, or the dusk pearl) under its night ceiling
      for (const hex of [WOODBLOCK_TOKENS.paperDay, KIGO_PIGMENTS.mistDusk, KIGO_PIGMENTS.mistDay]) {
        const c = new THREE.Color(hex), y = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
        const mistY = Math.min(y * waterfallValue(1), kasumiNightCap(1, ref)), foot = waterfallNightCap(1, ref);
        const a = kasumiAlpha(1, 0);
        expect(mistY).toBeLessThanOrEqual(0.15 * ref + 1e-12);
        expect((1 - a) * foot + a * mistY).toBeLessThanOrEqual(0.16 * ref + 1e-12);
      }
    }
  });

  it("yields the garden fall's plunge rings to the Koi Lagoon on Full / Medium (0.8 / s, never 1.6 / s), keeps them on Low", () => {
    const lagoon = lagoonFrom(gardenHole, 0)!;
    const garden = falls.find((f) => f.id === "garden")!, acropolis = falls.find((f) => f.id === "acropolis")!;
    expect(plungesIntoLagoon(garden, lagoon)).toBe(true);
    expect(plungesIntoLagoon(acropolis, lagoon)).toBe(false);
    expect(plungesIntoLagoon(garden, null)).toBe(false);
    expect(mainOf(WATERFALL_RIBBON_FRAG)).toContain("foam *= uPlungeRings;");
    const rings = (w: Waterfalls, id: string) => {
      const sheet = w.group.children.find((o) => o.name === `waterfall-${id}`) as THREE.Mesh;
      return (sheet.material as THREE.ShaderMaterial).uniforms.uPlungeRings!.value as number;
    };
    const w = new Waterfalls(falls, { lagoon });
    expect([rings(w, "garden"), rings(w, "acropolis")]).toEqual([0, 1]);
    w.setLite(true);   // Low: the lagoon's HB_LITE program prints no rings
    expect([rings(w, "garden"), rings(w, "acropolis")]).toEqual([1, 1]);
    w.setLite(false);
    expect([rings(w, "garden"), rings(w, "acropolis")]).toEqual([0, 1]);
    w.dispose();
    // without a lagoon every sheet keeps its rings
    const bare = new Waterfalls(falls);
    expect([rings(bare, "garden"), rings(bare, "acropolis")]).toEqual([1, 1]);
    bare.dispose();
  });

  it("holds still as a carved print when the scroll clock holds (reduced motion)", () => {
    const w = new Waterfalls(falls);
    w.update(12.5, 0.2, 0);
    const ribbon = w.materials[0];
    const t = ribbon.uniforms.uTime!.value;
    for (let k = 0; k < 10; k++) w.update(12.5, 0.2, 0);
    expect(ribbon.uniforms.uTime!.value).toBe(t);
    // every moving term (strand scroll, plunge rings) reads that one clock
    expect(WATERFALL_RIBBON_FRAG.match(/uTime/g)!.length).toBe(3);   // the declaration, the scroll and the rings
    w.dispose();
  });
});

const GLSLANG = (() => {
  try { return execFileSync("glslangValidator", ["--version"], { stdio: "pipe" }).length > 0; } catch { return false; }
})();
describe.skipIf(!GLSLANG)("the taki ribbon compiles under glslangValidator (GLSL ES 3.00)", () => {
  const VERT_PREFIX = `
precision highp float;
precision highp int;
uniform mat4 modelMatrix; uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix; uniform mat4 viewMatrix;
uniform mat3 normalMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
in vec3 position; in vec3 normal; in vec2 uv;
`;
  const FRAG_PREFIX = `
precision highp float;
precision highp int;
uniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
`;
  const compile = (dir: string, name: string, src: string) => {
    const file = join(dir, name);
    writeFileSync(file, src);
    try { execFileSync("glslangValidator", [file], { stdio: "pipe" }); return ""; } catch (err) { return String((err as { stdout?: Buffer }).stdout ?? err); }
  };
  for (const lite of [false, true]) {
    it(lite ? "Low (HB_LITE)" : "Full", () => {
      const w = new Waterfalls(falls);
      w.setLite(lite);
      const d = lite ? "#define HB_LITE \n" : "";
      const dir = mkdtempSync(join(tmpdir(), "taki-glsl-"));
      try {
        expect(compile(dir, "ribbon.vert", `#version 300 es\n${d}${VERT_PREFIX}${WATERFALL_RIBBON_VERT}`)).toBe("");
        expect(compile(dir, "ribbon.frag", `#version 300 es\n${d}${FRAG_PREFIX}${WATERFALL_RIBBON_FRAG}`)).toBe("");
      } finally {
        rmSync(dir, { recursive: true, force: true });
        w.dispose();
      }
    });
  }
});
