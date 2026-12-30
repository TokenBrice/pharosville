import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { assembleShader } from "../engine/shader-recipes";
import { createWorldUniforms } from "../engine/uniforms";
import { woodblockSoftclipRgb } from "../engine/woodblock-post";
import { HarbourMaterials } from "../world/materials";
import { scarletGuard, WB_INK_LUT, woodblockObjectId } from "../world/shaders/woodblock";
import type { EmblemAtlas } from "./emblems";
import { ALARM_SCARLET_BAND, hexToHsl, isAlarmScarlet } from "../world/woodblock-palette";
import {
  FLAG_BURGEE, FLAG_COURTESY, FLAG_DISTRESS, FLAG_HOUSE, FLAG_RESERVE, FLAG_STREAMER, HouseFlags, houseFlagFragment, RESERVE_BARS_GLSL, WB_FLAG_INK, WB_FLAG_OBJECT,
  WB_RESERVE_ENSIGN,
} from "./house-flags";
import { inScarletGuard, linear, mineralPigment } from "./livery";
import { compileGlslBatch, GLSLANG } from "../test-support/glslang";

const atlas = {
  texture: new THREE.Texture(),
  grid: new THREE.Vector4(32, 25, 1 / 32, 1 / 25),
} as unknown as EmblemAtlas;

describe("HouseFlags static attribute uploads", () => {
  it("keeps slot/phase buffers untouched on steady frames while matrices and brands stay dynamic", () => {
    const flags = new HouseFlags(createWorldUniforms(), atlas, 4);
    const g = flags.mesh.geometry;
    const slot = g.getAttribute("aSlot") as THREE.InstancedBufferAttribute;
    const phase = g.getAttribute("aPhase") as THREE.InstancedBufferAttribute;
    const brand = g.getAttribute("aBrand") as THREE.InstancedBufferAttribute;
    const matrix = flags.mesh.instanceMatrix;
    const light = new THREE.Color(1, 1, 1);
    const brandColor = new THREE.Color(0.2, 0.3, 0.6);

    flags.begin();
    flags.add(0, 5, 0, 2, 0, 1, 12, 0.25, brandColor, FLAG_BURGEE);
    flags.end(light, 0.5);
    const sv = slot.version, pv = phase.version, bv = brand.version, mv = matrix.version;
    expect(sv).toBeGreaterThan(0);
    expect(pv).toBeGreaterThan(0);

    // Same flags next frame: dynamic matrix/brand re-upload, constant slot/phase do not.
    flags.begin();
    flags.add(0, 5, 0, 2, 0, 1, 12, 0.25, brandColor, FLAG_BURGEE);
    flags.end(light, 0.5);
    expect(slot.version).toBe(sv);
    expect(phase.version).toBe(pv);
    expect(brand.version).toBeGreaterThan(bv);
    expect(matrix.version).toBeGreaterThan(mv);
    const bv2 = brand.version, mv2 = matrix.version;

    // A changed brand / pose alone still leaves slot/phase clean.
    flags.begin();
    flags.add(0, 6, 0, 2.5, 0.2, 1, 12, 0.25, new THREE.Color(0.7, 0.4, 0.2), FLAG_BURGEE);
    flags.end(light, 0.7);
    expect(slot.version).toBe(sv);
    expect(phase.version).toBe(pv);
    expect(brand.version).toBeGreaterThan(bv2);
    expect(matrix.version).toBeGreaterThan(mv2);

    // Changing a slot or phase dirties the constant buffers again.
    flags.begin();
    flags.add(0, 5, 0, 2, 0, 1, 13, 0.5, brandColor, FLAG_BURGEE);
    flags.end(light, 0.5);
    expect(slot.version).toBeGreaterThan(sv);
    expect(phase.version).toBeGreaterThan(pv);
    expect(slot.getX(0)).toBe(13);
    expect(phase.getX(0)).toBe(0.5);

    // Visibility off/on with the same data keeps the constant buffers clean too.
    const sv2 = slot.version, pv2 = phase.version;
    flags.begin();
    flags.end(light, 0.5);
    expect(flags.mesh.visible).toBe(false);
    flags.begin();
    flags.add(0, 5, 0, 2, 0, 1, 13, 0.5, brandColor, FLAG_BURGEE);
    flags.end(light, 0.5);
    expect(flags.mesh.visible).toBe(true);
    expect(slot.version).toBe(sv2);
    expect(phase.version).toBe(pv2);
    flags.dispose();
  });
});

describe("P2-07 v3 house flags: mineral hover, Prussian reserve ensign, One Scarlet kept for distress", () => {
  const v3opts = { distress: ALARM_SCARLET_BAND.distressFlagHex };
  const brandOf = (flags: HouseFlags, i: number) => {
    const a = flags.mesh.geometry.getAttribute("aBrand") as THREE.InstancedBufferAttribute;
    return [a.getX(i), a.getY(i), a.getZ(i)];
  };

  it("a highlighted hull flies her mineral pigment on v3 (no neon hover pop); v2 flies the raw brand; distress is untouched", () => {
    const neon = new THREE.Color("#fa2e65");
    const v3 = new HouseFlags(createWorldUniforms(), atlas, 8, undefined, v3opts);
    v3.begin();
    v3.add(0, 5, 0, 2, 0, 1, 1, 0, neon, FLAG_HOUSE, true);
    v3.add(0, 5, 0, 2, 0, 1, 1, 0, neon, FLAG_BURGEE, false);
    v3.add(0, 5, 0, 2, 0, 1, -1, 0, neon, FLAG_DISTRESS, true);
    v3.end(new THREE.Color(1, 1, 1), 0.5);
    const pig = new THREE.Color(mineralPigment("#fa2e65"));
    brandOf(v3, 0).forEach((v, i) => expect(v).toBeCloseTo([pig.r, pig.g, pig.b][i], 5));
    expect(isAlarmScarlet(`#${new THREE.Color(...(brandOf(v3, 0) as [number, number, number])).getHexString()}`)).toBe(false);
    // un-highlighted: the caller's own (already mineral) flag pigment passes through; distress keeps its input
    brandOf(v3, 1).forEach((v, i) => expect(v).toBeCloseTo([neon.r, neon.g, neon.b][i], 5));
    brandOf(v3, 2).forEach((v, i) => expect(v).toBeCloseTo([neon.r, neon.g, neon.b][i], 5));
    const v2 = new HouseFlags(createWorldUniforms(), atlas, 8);
    v2.begin();
    v2.add(0, 5, 0, 2, 0, 1, 1, 0, neon, FLAG_HOUSE, true);
    v2.end(new THREE.Color(1, 1, 1), 0.5);
    brandOf(v2, 0).forEach((v, i) => expect(v).toBeCloseTo([neon.r, neon.g, neon.b][i], 5));
    v3.dispose(); v2.dispose();
  });

  it("the v3 reserve ensign prints Prussian ledger bars on parchment; v2 keeps its ochre-brass bars", () => {
    for (const hex of Object.values(WB_RESERVE_ENSIGN)) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inScarletGuard(hex), hex).toBe(false);
    }
    const bars = `vec3(${linear(WB_RESERVE_ENSIGN.bars).map((v) => v.toFixed(4)).join(", ")})`;
    const v3 = houseFlagFragment(v3opts), v2 = houseFlagFragment();
    expect(v3).toContain(`c = mix(c, ${bars}, bars);`);
    expect(v3).not.toContain(RESERVE_BARS_GLSL);
    expect(v2).toContain(`c = mix(c, ${RESERVE_BARS_GLSL}, bars);`);
    // the parchment field the v2 shader already prints is the ensign's (within 8-bit rounding)
    const field = new THREE.Color(0.76, 0.67, 0.5);
    expect(new THREE.Color(WB_RESERVE_ENSIGN.field).r).toBeCloseTo(field.r, 1);
    expect(v2).toContain("c = vec3(0.76, 0.67, 0.50);");
  });
});

describe("P2-07 the v3 house flags join Pass A (woodblock MRT)", () => {
  const v3opts = { distress: ALARM_SCARLET_BAND.distressFlagHex };
  it("writes ONE guarded ink texel (6-arg LUT16, LUT ink, inShadow 0) on both the streamer's exit and the flags' end; v2 untouched", () => {
    const v3 = houseFlagFragment(v3opts), v2 = houseFlagFragment();
    expect(v3.match(/gInk = wbInkTexel\(/g)).toHaveLength(1);
    expect(v3).toContain("gInk = wbInkTexel(mat3(viewMatrix) * n, uHbWbInk.x, uHbWbInk.y, thin, 0.0, 0.0);");
    expect(v3.indexOf("layout(location = 1) out highp vec4 gInk;")).toBeGreaterThan(v3.indexOf("#ifdef HB_WB_INK_OUT"));
    const main = v3.slice(v3.indexOf("void main()"));
    // every exit writes the ink after the colour: the streamer's early return and the flags' end
    expect(main).toContain("gl_FragColor = vec4(hbFlagGuard(c), 1.0);\n    hbWbFlagInk(fN, 1.0);\n    return;");
    expect(main).toMatch(/gl_FragColor = vec4\(isDistress \? c : hbFlagGuard\(c\), 1\.0\);\n {2}hbWbFlagInk\(fN, 0\.0\);\n\}$/);
    expect(main.match(/gl_FragColor = /g)).toHaveLength(main.match(/hbWbFlagInk\(/g)!.length);
    expect(WB_INK_LUT).toContain(WB_FLAG_INK);
    for (const k of ["gInk", "hbWbFlagInk", "wbInkTexel", "uHbWbInk", "hbFlagGuard", "wbScarletGuard", "uWbExposure"]) expect(v2, k).not.toContain(k);
  });

  it("guards the post-lighting cloth against the alarm band (P2-v2 19b dusk orange), never the distress chequer", () => {
    const v3 = houseFlagFragment(v3opts), main = v3.slice(v3.indexOf("void main()"));
    // the guard runs on the final lit, hazed colour (after hbFlagLit and hbAerial), on the display RGB (× exposure)
    expect(main.lastIndexOf("hbFlagGuard(c)")).toBeGreaterThan(main.lastIndexOf("hbAerial(c, vWorldP"));
    expect(main.indexOf("hbFlagGuard(c)")).toBeGreaterThan(main.indexOf("hbAerial(c, vWorldP"));
    expect(v3).toContain("vec3 d = c * e;");
    expect(v3).toContain("return wbScarletGuard(d / k) * k / e;");
    expect(main).toContain("isDistress ? c : hbFlagGuard(c)");
    // CPU twin: an orange house flag (H ~28°, legal pigment) under the golden dusk sun's warm wash lands in the alarm
    // band unguarded; guarded (at the press's exposures) it keeps its hue at HSL S <= 0.44, outside One Scarlet
    const hex = (rgb: readonly number[]) => `#${new THREE.Color(...(rgb.map((v) => Math.min(1, Math.max(0, v))) as [number, number, number])).getHexString()}`;
    const flag = new THREE.Color(mineralPigment("#f7931a")), dusk = [1.16 * 1.05, 0.9 * 0.82, 0.52 * 0.6];
    const lit = [flag.r * dusk[0], flag.g * dusk[1], flag.b * dusk[2]];
    expect(isAlarmScarlet(hex(lit))).toBe(true);
    for (const e of [1, 1.4, 0.8]) {
      const d = lit.map((v) => v * e), k = Math.max(...d, 1);
      const out = scarletGuard(d.map((v) => v / k) as [number, number, number]).map((v) => (v * k) / e);
      const shown = hex(out.map((v) => v * e));
      expect(isAlarmScarlet(shown), `${e}`).toBe(false);
      expect(hexToHsl(shown).s).toBeLessThanOrEqual(0.45);
    }
    // HDR case (P3-v2 19c (1019,282)): the highlight keeps its scale (k comes back) for the press's hue-preserving
    // softclip, as on the hulls. The clamp holds on the normalised colour; restored, this pixel prints a pale tan
    // (#e4a874) whose HSL saturation climbs with its lightness, so bound its chroma: half the unguarded orange's
    {
      const d = [1.4414, 0.3658, 0.026] as const, k = Math.max(...d, 1);
      const unit = scarletGuard(d.map((v) => v / k) as [number, number, number]), out = unit.map((v) => v * k);
      expect(k).toBeGreaterThan(1);
      expect(hexToHsl(hex(unit)).s).toBeLessThanOrEqual(0.45);
      expect(isAlarmScarlet(hex(unit))).toBe(false);
      const printed = woodblockSoftclipRgb(out as [number, number, number]);
      expect(hex(printed)).toBe("#e4a874");
      expect(hexToHsl(hex(printed)).chroma).toBeLessThan(0.6 * hexToHsl(hex(woodblockSoftclipRgb([...d]))).chroma);
      out.forEach((v, i) => expect(v / unit[i]!).toBeCloseTo(k, 6));
    }
    // a distress flag of the reserved scarlet is untouched by construction, and still reads as One Scarlet
    expect(isAlarmScarlet(ALARM_SCARLET_BAND.distressFlagHex)).toBe(true);
    const flags = new HouseFlags(createWorldUniforms(), atlas, 2, undefined, v3opts), plain = new HouseFlags(createWorldUniforms(), atlas, 2);
    expect((flags.mesh.material as THREE.ShaderMaterial).uniforms.uWbExposure).toBeDefined();
    expect((plain.mesh.material as THREE.ShaderMaterial).uniforms.uWbExposure).toBeUndefined();
    flags.dispose(); plain.dispose();
  });

  it("is an opaque woodblock solid on v3 (colour + ink on Full, colour only on Low); the v2 flags never opt in", () => {
    const v3 = new HouseFlags(createWorldUniforms(), atlas, 4, undefined, v3opts);
    const v2 = new HouseFlags(createWorldUniforms(), atlas, 4);
    const m3 = v3.mesh.material as THREE.ShaderMaterial, m2 = v2.mesh.material as THREE.ShaderMaterial;
    const key2 = m2.customProgramCacheKey();
    const mats = new HarbourMaterials(createWorldUniforms());
    try {
      mats.setWoodblockMrt(true);
      expect(m3.userData.wbMrt).toBe(true);
      expect(m3.transparent).toBe(false);
      expect(m2.userData.wbMrt).toBeUndefined();
      expect(m2.customProgramCacheKey()).toBe(key2);
      const full = assembleShader(m3);
      expect(full.defines).toMatchObject({ HB_WB_MRT: "", HB_WB_INK_OUT: "" });
      expect((full.uniforms.uHbWbInk!.value as THREE.Vector2).toArray()).toEqual([woodblockObjectId(WB_FLAG_OBJECT), WB_FLAG_INK]);
      mats.setLite(true);
      const low = assembleShader(m3);
      expect(low.defines).toHaveProperty("HB_WB_MRT");
      expect(low.defines).not.toHaveProperty("HB_WB_INK_OUT");
      expect(m3.customProgramCacheKey()).not.toBe(m2.customProgramCacheKey());
    } finally { mats.dispose(); v3.dispose(); v2.dispose(); }
  });
});

/** glslangValidator compile check of the flag programs (GLSL ES 3.00, three's GLSL1 → 3 shims emulated). */
describe.skipIf(!GLSLANG)("the house-flag programs compile under glslangValidator (GLSL ES 3.00)", () => {
  it("compiles v3 Full (colour + ink), v3 Low (colour only) and v2", () => {
    const PRE = `precision highp float;\nprecision highp int;\nuniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
#define varying in
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
#define texture2D texture
`;
    const cases = [
      ["v3-full", "#define HB_WB_MRT\n#define HB_WB_INK_OUT\n", houseFlagFragment({ distress: ALARM_SCARLET_BAND.distressFlagHex })],
      ["v3-low", "#define HB_WB_MRT\n", houseFlagFragment({ distress: ALARM_SCARLET_BAND.distressFlagHex })],
      ["v2", "", houseFlagFragment()],
    ] as const;
    expect(compileGlslBatch(cases.map(([name, defs, frag]) => ({ name: `${name}.frag`, src: `#version 300 es\n${defs}${PRE}${frag}` })))).toEqual(["", "", ""]);
  });
});

describe("P2-A the courtesy pennant (FLAG_COURTESY)", () => {
  it("is its own style: a tapering crest pennant with a cream fly, no border band, no device", () => {
    expect(new Set([FLAG_BURGEE, FLAG_HOUSE, FLAG_DISTRESS, FLAG_RESERVE, FLAG_COURTESY, FLAG_STREAMER]).size).toBe(6);
    expect(FLAG_COURTESY).toBe(4);
    const frag = houseFlagFragment({ distress: ALARM_SCARLET_BAND.distressFlagHex });
    expect(frag).toContain("bool isCourtesy = style > 3.5 && style < 4.5;");
    expect(frag).toContain("float hh = 0.36 * (1.0 - 0.86 * x);");
    expect(frag).toContain("smoothstep(0.7 - ax, 0.7 + ax, x)");
    // the house flag's border band is not the courtesy pennant's
    expect(frag).toContain("} else if (style > 0.5) {");
    // v3: guarded against the alarm band like every flag but the distress chequer
    expect(frag).toContain("isDistress ? c : hbFlagGuard(c)");
  });

  it("flies with the crest pigment it is given and no emblem slot", () => {
    const flags = new HouseFlags(createWorldUniforms(), atlas, 4);
    const crest = new THREE.Color(0.1, 0.3, 0.5);
    flags.begin();
    flags.add(0, 5, 0, 1.2, 0, 1, -1, 0.4, crest, FLAG_COURTESY);
    flags.end(new THREE.Color(1, 1, 1), 0.5);
    const brand = flags.mesh.geometry.getAttribute("aBrand") as THREE.InstancedBufferAttribute;
    const slot = flags.mesh.geometry.getAttribute("aSlot") as THREE.InstancedBufferAttribute;
    expect([brand.getX(0), brand.getY(0), brand.getZ(0), brand.getW(0)].map((v) => Math.round(v * 1000) / 1000)).toEqual([0.1, 0.3, 0.5, FLAG_COURTESY]);
    expect(slot.getX(0)).toBe(-1);
    flags.dispose();
  });
});
