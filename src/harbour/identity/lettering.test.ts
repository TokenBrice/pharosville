import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import font from "../../../public/harbour/chart-lettering.json";
import { WB_FINISHED_BEACON } from "../world/shaders/woodblock";
import { inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { FRAG_SHIRO, SHIRO_NUKI } from "./lettering";

describe("chart lettering atlas", () => {
  it("decodes the lossless runtime WebP to the original PNG's exact pixels and dimensions", async () => {
    const [png, webp] = await Promise.all(["../../../assets/harbour/chart-lettering.png", "../../../public/harbour/chart-lettering.webp"].map((path) => sharp(resolve(__dirname, path))
      .ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
    expect([webp.info.width, webp.info.height]).toEqual(font.atlas);
    expect(webp.info).toEqual(png.info);
    expect(webp.data.equals(png.data)).toBe(true);
  });
});

/** TS twin of the print's tone by the hour (lettering.ts FRAG), pinned to the source below. */
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const silver = (night: number) => smoothstep(0.5, 0.65, night);
const density = (night: number) => mix(mix(0.80, 0.52, smoothstep(0.0, 0.15, night)), 0.13, silver(night));
const halo = (night: number) => 1 - smoothstep(0.0, 0.12, night);

describe("chart lettering tone by the hour", () => {
  it("prints dark strokes over jade water and keeps the night silver faint", () => {
    expect([density(0), silver(0), halo(0)]).toEqual([0.8, 0, 1]);           // noon: dark ink .80, the full pale halo
    expect([density(1), silver(1), halo(1)]).toEqual([0.13, 1, 0]);           // night: faint silver .13, no halo
  });

  it("holds a thinner dark print through dawn, the golden hour and sunset, and turns silver only after sunset", () => {
    for (let n = 0.12; n <= 0.5; n += 0.01) {
      expect(silver(n)).toBe(0);                                              // dark ink, never a mid-grey glow
      expect(density(n)).toBeGreaterThanOrEqual(0.52 - 1e-9);                 // still a legible print
      expect(halo(n)).toBe(0);                                                // the pale knock-out is gone by sunset
    }
    for (let n = 0.65; n <= 1; n += 0.05) expect(silver(n)).toBe(1);
    let prev = Infinity;
    for (let n = 0; n <= 1; n += 0.01) { expect(density(n)).toBeLessThanOrEqual(prev + 1e-12); prev = density(n); }
  });

  it("is the shader's law", () => {
    const src = readFileSync(resolve(__dirname, "lettering.ts"), "utf8");
    expect(src).toContain("float d = texture2D(uAtlas, vUv).r;");
    expect(src).toContain("float silver = smoothstep(0.5, 0.65, uNight);");
    expect(src).toContain("float dens = mix(mix(0.80, 0.52, smoothstep(0.0, 0.15, uNight)), 0.13, silver) * grain;");
    expect(src).toContain("vec3 ink = mix(uInkDay, uInkNight, silver);");
    expect(src).toContain("gl_FragColor = vec4(uHaloCol, halo * uHalo * (1.0 - smoothstep(0.0, 0.12, uNight)) * vA);");
    // the v2 day knock-out is a faint wash (.12 printed a pale rim round the names on the deeper v1.6.0 sea); v3 keylines
    expect(src).toContain("uHalo: { value: night ? SHIRO_NUKI.keyA : 0.04 },");
  });
});

describe("ChartLettering v2 swell parity", () => {
  it("binds the ocean's own uMainlandFade (else a zero), as the sea's displacement reads it", async () => {
    const THREE = await import("three");
    const { ChartLettering } = await import("./lettering");
    const { createWorldUniforms } = await import("../engine/uniforms");
    const fade = { value: 1 };
    const shared = { uMainlandFade: fade } as unknown;
    const lit = new ChartLettering([], font as never, new THREE.Texture(), createWorldUniforms(), { shared } as never, 0);
    const mat = (lit.mesh.children[1] as InstanceType<typeof THREE.Mesh>).material as InstanceType<typeof THREE.ShaderMaterial>;
    expect(mat.uniforms.uMainlandFade).toBe(fade);
    lit.dispose();
    const bare = new ChartLettering([], font as never, new THREE.Texture(), createWorldUniforms(), undefined, 0);
    expect(((bare.mesh.children[1] as InstanceType<typeof THREE.Mesh>).material as InstanceType<typeof THREE.ShaderMaterial>).uniforms.uMainlandFade.value).toBe(0);
    bare.dispose();
  });
});

/** sRGB hex → linear channels; WCAG relative luminance and contrast ratio (linear compositing, as the press blends). */
const lin = (hex: string) => [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
const Y = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const over = (dst: readonly number[], src: readonly number[], a: number) => dst.map((v, i) => v + (src[i] - v) * a);
const contrast = (a: readonly number[], b: readonly number[]) => (Math.max(Y(a), Y(b)) + 0.05) / (Math.min(Y(a), Y(b)) + 0.05);

describe("v3 shiro-nuki: day names cut white from the sea block (VIS-CART-02)", () => {
  const noonSea = lin("#0a4466"), shoalSea = lin("#2e8f8a");
  // the faintest noon print: the grain's trough (0.91) on the lightest-inked zone (THE FAR PORTS, ZONE_INK 0.9)
  const thinnest = SHIRO_NUKI.dayDens * 0.91 * 0.9;

  it("prints washi paper at >= 4.5:1 on the noon sea, even with no keyline under it", () => {
    expect(contrast(over(noonSea, lin(SHIRO_NUKI.paper), thinnest), noonSea)).toBeGreaterThanOrEqual(4.5);
    // the sumi keyline rings the cut: on the noon sea and on the paler turquoise shoals alike, the printed paper stands
    // >= 4.5:1 off its own keyline, and the keyline off the water
    for (const sea of [noonSea, shoalSea]) {
      const rim = over(sea, lin(SHIRO_NUKI.keyline), SHIRO_NUKI.keyA), keyed = over(rim, lin(SHIRO_NUKI.paper), thinnest);
      expect(contrast(keyed, rim)).toBeGreaterThanOrEqual(4.5);
      expect(Y(rim)).toBeLessThan(Y(sea));
    }
    expect(contrast(over(shoalSea, lin(SHIRO_NUKI.keyline), SHIRO_NUKI.keyA), shoalSea)).toBeGreaterThanOrEqual(2.5);
    // today's dark print reads at under 1.5:1 there: the defect this replaces
    expect(contrast(over(noonSea, lin("#193b40"), 0.8 * 0.91 * 0.9), noonSea)).toBeLessThan(1.5);
  });

  it("keeps the paper, the moon parchment and the keyline outside One Scarlet and the warm-hue guard", () => {
    for (const hex of [SHIRO_NUKI.paper, SHIRO_NUKI.moon, SHIRO_NUKI.keyline]) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), hex).toBe(false);
    }
  });

  it("cools to moon parchment after sunset, held under 0.21 x uWbLadderRef (Law 4)", () => {
    expect(SHIRO_NUKI.nightCap).toBeLessThanOrEqual(NIGHT_LUMINANCE_LADDER.lanternHousing);
    const moon = lin(SHIRO_NUKI.moon), capped = moon.map((v) => v * Math.min(1, SHIRO_NUKI.nightCap * WB_FINISHED_BEACON / Y(moon)));
    expect(Y(moon)).toBeGreaterThan(SHIRO_NUKI.nightCap * WB_FINISHED_BEACON);   // the cap binds: raw parchment would glow
    expect(Y(capped)).toBeLessThanOrEqual(0.21 * WB_FINISHED_BEACON + 1e-9);
    // composited at any alpha over the dark night sea, the name never passes the cap
    const nightSea = lin("#0b1a2a");
    for (const a of [0.2, SHIRO_NUKI.nightDens, 1]) expect(Y(over(nightSea, capped, a))).toBeLessThanOrEqual(0.21 * WB_FINISHED_BEACON);
    expect(FRAG_SHIRO).toContain(`vec3 moon = uInkNight * min(1.0, ${SHIRO_NUKI.nightCap.toFixed(3)} * uWbLadderRef / max(dot(uInkNight, vec3(0.2126, 0.7152, 0.0722)), 1e-3));`);
    expect(FRAG_SHIRO).toContain("mix(uInkDay, moon, smoothstep(0.0, 0.65, uNight)) / max(uWbExposure, 1e-3)");
    // night density keeps the faint moonlit read (v2 silver .13 × .55 of #B8C5D4) without brightening the print
    expect(Y(capped) * SHIRO_NUKI.nightDens * 0.55).toBeLessThanOrEqual(Y(lin("#b8c5d4")) * 0.13 * 0.55 * 1.1);
  });

  it("takes the atlas fetch and every derivative before any branch or discard, with no new #define", () => {
    const first = Math.min(FRAG_SHIRO.indexOf("discard"), FRAG_SHIRO.indexOf("if ("));
    for (const k of ["texture2D(uAtlas, vUv)", "fwidth(d)", "fwidth(vUv.y)"]) expect(FRAG_SHIRO.indexOf(k), k).toBeLessThan(first);
    expect(FRAG_SHIRO.slice(first)).not.toMatch(/fwidth|dFd[xy]|texture2D/);
    expect(FRAG_SHIRO).not.toContain("#define");
    expect(FRAG_SHIRO.match(/#if\w*\s+(\w+)/g)).toEqual(["#ifdef HALO_PASS"]);
  });
});

const GLSLANG = (() => {
  try { return execFileSync("glslangValidator", ["--version"], { stdio: "pipe" }).length > 0; } catch { return false; }
})();
describe.skipIf(!GLSLANG)("the v3 lettering compiles under glslangValidator (GLSL ES 3.00)", () => {
  it("compiles FRAG_SHIRO's keyline (halo) and paper passes", () => {
    const PRE = `precision highp float;\nprecision highp int;\nuniform mat4 viewMatrix; uniform vec3 cameraPosition;
#define varying in
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
#define texture2D texture
`;
    const dir = mkdtempSync(join(tmpdir(), "hb-lettering-glsl-"));
    try {
      for (const [name, defs] of [["halo", "#define HALO_PASS 1\n"], ["ink", ""]] as const) {
        const file = join(dir, `${name}.frag`);
        writeFileSync(file, `#version 300 es\n${defs}${PRE}${FRAG_SHIRO}`);
        let err = "";
        try { execFileSync("glslangValidator", [file], { stdio: "pipe" }); } catch (e) { err = String((e as { stdout?: Buffer }).stdout ?? e); }
        expect(err, name).toBe("");
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
