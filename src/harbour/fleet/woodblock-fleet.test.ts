// @vitest-environment jsdom
/**
 * Phase 3A woodblock fleet: the Atlas glyph floor (v3 only, 1.0 at Passage and in v2), the v3 nav-light hygiene
 * (no red / green dots, every bead on the night ladder) and the One Scarlet firewall across the fleet's palette.
 */
import type { Services } from "../engine/services";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { EngineContext, FrameState } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import { PH_ANCHORED, PH_SAILING } from "../sim/sim";
import { HarbourMaterials } from "../world/materials";
import { scarletGuard, WB_SCARLET_GUARD, woodblockGlobals } from "../world/shaders/woodblock";
import { ALARM_SCARLET_BAND, hexToHsl, inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import {
  ATLAS_GLYPH_MAX, ATLAS_GLYPH_MIN_PX, ATLAS_GLYPH_PEAK, ATLAS_GLYPH_GAP, ATLAS_SAIL_BROADEN, ATLAS_SAIL_HAZE_KEEP, atlasGlyphK, atlasGlyphPeak, atlasGlyphScale,
  footprintHalf, GlyphSpacing,
} from "./atlas-glyph";
import { createFleetMaterials, enableWoodblockFleet, type FleetUniforms } from "./fleet-material";
import { FleetSystem } from "./fleet-system";
import { DISTRESS_RED_GLSL, houseFlagFragment } from "./house-flags";
import { decorativeLiveryHexes, scarletSafe } from "./livery";
import {
  ladderScale, lampDisplayPeak, RidingLights, WOODBLOCK_NAV_CAP, WOODBLOCK_NAV_LAMPS, WOODBLOCK_NAV_SELECTED_CAP,
} from "./riding-lights";
import { WB_FLEET_LAMP_CAPS, WB_SHOALS_INK_MAX_Y, WB_SHOJI_BACKLIGHT, WB_WRECK_NIGHT, WOODBLOCK_CLOTH, WOODBLOCK_CLOTH_RAMP, WOODBLOCK_FLEET_FINISH, WOODBLOCK_FLEET_PARS } from "./shaders/woodblock-fleet";
import { WB_FINISHED_BEACON } from "../world/woodblock-palette";
import { FAR_BRAND_CHROMA, FAR_BRAND_DIM, FLEET_FAR_FRAG } from "./fleet-far";
import { flagPigment, HOVER_DYE_CHROMA, WB_NIGHT_CLOTH, WOODBLOCK_FLEET_RIM, WOODBLOCK_SHOALS_INVERSION } from "./livery";
import { BRAND_CLOTH_GLSL } from "./shaders/print";
import { DEPTH_VERT_PARS, FLEET_DATA_TEXELS, FLEET_PAINT_TEXELS, VERT_PARS } from "./shaders/pose";
import { FLEET_LIGHTING } from "./shaders/lighting";
import { hullProportions } from "./proportions";

const frame: FrameState = { delta: 1 / 60, elapsed: 2, nowMs: 0 };
const CLASSES = Object.keys(ATLAS_GLYPH_PEAK);

// ------------------------------------------------------------------------------------------------ Atlas glyph

describe("Atlas glyph floor (atlas-glyph.ts)", () => {
  it("is a 1.0 noop at Passage / Waterline and with the press off (v2)", () => {
    for (const cls of CLASSES) {
      const peak = atlasGlyphPeak(cls, 10, 0.8);
      expect(atlasGlyphScale(0, peak)).toBe(1);
      expect(atlasGlyphScale(0.05, peak)).toBe(1);
      for (const mix of [0, 0.4, 1]) expect(atlasGlyphScale(mix, peak, Infinity, false)).toBe(1);
    }
    expect(atlasGlyphK(0)).toBe(0);
    expect(atlasGlyphK(1)).toBe(1);
  });

  it("swells monotonically with the Atlas mix to the class peaks (~1.85–2.3× small hulls, 1.35× large)", () => {
    for (const cls of CLASSES) {
      const peak = atlasGlyphPeak(cls, 10);
      let last = 1;
      for (let i = 0; i <= 50; i++) {
        const s = atlasGlyphScale(i / 50, peak);
        expect(s).toBeGreaterThanOrEqual(last);
        last = s;
      }
      expect(last).toBeCloseTo(peak, 9);
    }
    for (const cls of ["medium", "small", "boat", "skiff"]) {
      expect(atlasGlyphPeak(cls, 8)).toBeGreaterThanOrEqual(1.85);
      expect(atlasGlyphPeak(cls, 8)).toBeLessThanOrEqual(2.3);
    }
    for (const cls of ["large", "flagship"]) expect(atlasGlyphPeak(cls, 20)).toBe(1.35);
  });

  it("lifts a hull still under the px floor toward ATLAS_GLYPH_MIN_PX, never past the ceiling", () => {
    // Atlas: ~0.87 CSS px per metre at 1,280 m, ~0.74 at the Far Ports
    for (const pxPerM of [0.87, 0.74]) {
      for (const [cls, loa] of [["skiff", 5], ["boat", 7.5], ["small", 10], ["medium", 13], ["large", 18], ["flagship", 26]] as const) {
        const s = atlasGlyphScale(1, atlasGlyphPeak(cls, loa, pxPerM));
        expect(s).toBeLessThanOrEqual(ATLAS_GLYPH_MAX);
        if (s < ATLAS_GLYPH_MAX) expect(loa * s * pxPerM).toBeGreaterThanOrEqual(ATLAS_GLYPH_MIN_PX - 1e-9);
      }
    }
    expect(atlasGlyphPeak("skiff", 5, 0.1)).toBe(ATLAS_GLYPH_MAX);
  });

  it("clamps a dense slip row so swollen neighbours never overlap, and leaves a lone hull its full swell", () => {
    const spacing = new GlyphSpacing();
    // a Far Ports row: skiffs side by side (bows north), pitch = beam + 3 m, plus one hull alone out at sea
    const n = 8, beam = 2.2, loa = 5, pitch = beam + 3;
    const x = new Float32Array(n + 1), z = new Float32Array(n + 1), h = new Float32Array(n + 1);
    const L = new Float32Array(n + 1).fill(loa), B = new Float32Array(n + 1).fill(beam);
    for (let i = 0; i < n; i++) x[i] = i * pitch;
    x[n] = 500; z[n] = 500;
    const caps = spacing.caps(n + 1, x, z, h, L, B, new Float32Array(n + 1));
    for (let i = 0; i < n; i++) {
      const s = atlasGlyphScale(1, atlasGlyphPeak("skiff", loa), caps[i]);
      expect(s).toBeLessThan(ATLAS_GLYPH_PEAK.skiff);
      expect(s * beam).toBeLessThanOrEqual(ATLAS_GLYPH_GAP * pitch + 1e-6); // two half-beams fill ≤ 90 % of the pitch
      expect(s).toBeGreaterThan(1.5);
    }
    expect(caps[n]).toBe(Infinity);
    expect(atlasGlyphScale(1, atlasGlyphPeak("skiff", loa), caps[n])).toBe(ATLAS_GLYPH_PEAK.skiff);
    // nose to tail the clamp reads the hull's length, not her beam
    expect(footprintHalf(0, 1, 0, loa, beam)).toBeCloseTo(loa / 2, 9);
    expect(footprintHalf(1, 0, 0, loa, beam)).toBeCloseTo(beam / 2, 9);
    // crowded closer than her own footprint: she keeps her true size, never shrinks
    const tight = spacing.caps(2, [0, 1], [0, 0], [0, 0], [loa, loa], [beam, beam], new Float32Array(2));
    expect([tight[0], tight[1]]).toEqual([1, 1]);
    // a skipped hull (a wreck) neither caps nor is capped
    const skip = spacing.caps(2, [0, 1], [0, 0], [0, 0], [loa, loa], [beam, beam], new Float32Array(2), [0, 1]);
    expect([skip[0], skip[1]]).toEqual([Infinity, Infinity]);
  });

  it("rides the hull's batch matrix in the fleet: full swell at the Atlas on v3, true size at Passage and on v2", () => {
    const scaleAt = (woodblock: boolean, atlasMix: number) => {
      const f = fleetHarness({ woodblock, phase: PH_ANCHORED, rig: { distance: 1280, hasAltitudeCurve: true, atlasMix } });
      for (let i = 0; i < 240; i++) f.system.update(frame, f.context);
      const m = f.mesh.setMatrixAt.mock.calls.at(-1)![1] as THREE.Matrix4;
      f.riding.dispose();
      return new THREE.Vector3().setFromMatrixScale(m).x;
    };
    expect(scaleAt(false, 1)).toBeCloseTo(1, 9);
    expect(scaleAt(true, 0)).toBeCloseTo(1, 9);
    const mid = scaleAt(true, 0.5), full = scaleAt(true, 1);
    expect(mid).toBeGreaterThan(1);
    expect(full).toBeGreaterThan(mid);
    expect(full).toBeCloseTo(ATLAS_GLYPH_PEAK.small, 2);
  });

  it("injects the sail broadening and the far-rig softening into the woodblock program only (v2 untouched)", () => {
    const compile = (woodblock: boolean) => {
      const materials = new HarbourMaterials(createWorldUniforms());
      const mats = { kit: () => materials.kit(), kitKey: () => "", track: () => undefined } as unknown as HarbourMaterials;
      if (woodblock) enableWoodblockFleet(mats, { shoals: [0, 0, 60] });
      const fleet = (new FleetSystem() as unknown as { uniforms: FleetUniforms }).uniforms;
      const { material, depth } = createFleetMaterials(mats, createWorldUniforms(), fleet);
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      const key = material.customProgramCacheKey();
      material.dispose(); depth.dispose(); materials.dispose();
      return { shader, key };
    };
    const v2 = compile(false), v3 = compile(true);
    for (const hook of ["hbWbAtlasSail(hbFleetP);", "hbWbRigSoften(transformed, hbWbP0, hbRigCover, batchingMatrix);", "uniform float uAtlasMix;"]) {
      expect(v3.shader.vertexShader).toContain(hook);
      expect(v2.shader.vertexShader).not.toContain(hook);
    }
    expect(v3.shader.uniforms.uAtlasMix).toBe(woodblockGlobals.uAtlasMix);
    expect(v2.shader.uniforms.uAtlasMix).toBeUndefined();
    expect(v3.key).not.toBe(v2.key);
    // the far-rig softening runs between the hairline floor and the coverage write
    const vs = v3.shader.vertexShader;
    expect(vs.indexOf("hbRigFloor(transformed")).toBeLessThan(vs.indexOf("hbWbRigSoften(transformed"));
    expect(vs.indexOf("hbWbRigSoften(transformed")).toBeLessThan(vs.indexOf("vFleetLamp = -hbRigCover"));
  });
});

// ------------------------------------------------------------------------------------------------ brand sails (Wave 1A)

describe("v3 brand sails in the fleet program (Wave 1A)", () => {
  const compile = (woodblock: boolean) => {
    const materials = new HarbourMaterials(createWorldUniforms());
    const mats = { kit: () => materials.kit(), kitKey: () => "", track: () => undefined } as unknown as HarbourMaterials;
    if (woodblock) enableWoodblockFleet(mats, { shoals: [0, 0, 60] });
    const fleet = (new FleetSystem() as unknown as { uniforms: FleetUniforms }).uniforms;
    const { material, depth } = createFleetMaterials(mats, createWorldUniforms(), fleet);
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    const depthShader = { ...THREE.ShaderLib.depth, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
    depth.onBeforeCompile(depthShader, {} as THREE.WebGLRenderer);
    material.dispose(); depth.dispose(); materials.dispose();
    return { shader, depthShader };
  };

  it("reads six paint texels per instance and hands the sails their trim texel (no new varying)", () => {
    expect(FLEET_PAINT_TEXELS).toBe(6);
    for (const wb of [false, true]) {
      const { shader, depthShader } = compile(wb);
      expect(shader.vertexShader).toContain("int j = idx * 6 + k;");
      expect(shader.vertexShader).not.toContain("idx * 5");
      expect(depthShader.vertexShader).toContain("int j = idx * 6 + 2;");
      expect(shader.vertexShader).toContain("if (hbSail) vPaintB = hbPaintTexel(idx, 5);");
      expect(shader.fragmentShader).toContain("if (dye.w > 2.5) base = hbBrandCloth(pig, vPaintB, su, sw, role);");
      expect(shader.fragmentShader).toContain("float hbSailMotif(float id, vec2 su, vec2 sw)");
      expect(shader.fragmentShader).toContain(BRAND_CLOTH_GLSL.trim().split("\n")[0]);
    }
  });

  it("lifts far brand cloth chroma instead of only dimming it, firewalled by the CPU's lift bit", () => {
    expect(FAR_BRAND_CHROMA).toBeCloseTo(0.04, 9);   // P2-07 (D3=A): 0.15 → 0.04
    expect(FAR_BRAND_DIM).toBeLessThan(0.2);
    expect(FLEET_FAR_FRAG).toContain("if (vSailDye.w > 2.5)");
    // Law 4: the far lift is gated by (1 − uNight), so a night sail never boosts its chroma
    expect(FLEET_FAR_FRAG).toContain(`1.0 + ${FAR_BRAND_CHROMA.toFixed(3)} * k * hbSailLift() * (1.0 - uNight)`);
    expect(FLEET_FAR_FRAG).toContain("mod(floor(floor(vPaintB.w + 0.5) / 128.0), 2.0)");
    // the hover / selected lift takes the same firewall bit on brand cloth (One Scarlet through hover)
    expect(FLEET_FAR_FRAG).toContain(`1.0 + ${HOVER_DYE_CHROMA.toFixed(3)} * smoothstep(0.05, 0.5, vFleetMisc.x) * hbSailLift()`);
    // uNight is declared once, guarded, ahead of its first use in the fleet program
    const fs = compile(true).shader.fragmentShader;
    expect(fs.indexOf("uniform float uNight;")).toBeGreaterThan(-1);
    expect(fs.indexOf("uniform float uNight;")).toBeLessThan(fs.indexOf("void hbFarCloth("));
    // the v2 law is kept for every other sail
    expect(FLEET_FAR_FRAG).toContain("c *= 1.0 - 0.2 * k;");
  });

  it("Law 4 night cloth in the woodblock program only: a lower floor, moonlit tint, indigo pull and a luminance cap (non-emissive)", () => {
    expect(WB_NIGHT_CLOTH).toMatchObject({ floor: 0.2, dark: 0.26, darkL: 0.45, maxY: 0.15 });
    const v3 = compile(true).shader.fragmentShader, v2 = compile(false).shader.fragmentShader;
    const floor = `mix(1.0, mix(${WB_NIGHT_CLOTH.floor.toFixed(3)}, ${WB_NIGHT_CLOTH.dark.toFixed(3)}, wbDark), uNight)`;
    expect(v3).toContain(floor);
    expect(v3).toContain("float wbDark = vSailDye.w > 2.5 ? mod(floor(floor(vPaintB.w + 0.5) / 64.0), 2.0) : 0.0;");
    // the sunlit step takes the cool moon by night; the cloth's chroma is pulled toward moonlit indigo
    expect(v3).toContain("vec3 wbClothSun = mix(uWbClothSun, ");
    expect(v3).toContain(`cloth = wbAizuri(cloth, 1.0 - ${WB_NIGHT_CLOTH.indigo.toFixed(3)} * uNight);`);
    // an unselected sail's display luminance is capped by night, after the rim, before the aizuri-e / Shoals
    const cap = v3.indexOf(`min(1.0, ${WB_NIGHT_CLOTH.maxY.toFixed(3)} / max(wbSailY, 1e-4))`);
    expect(cap).toBeGreaterThan(v3.indexOf("outgoingLight += wbRimCol * wbRim * 0.22 / wbExp;"));
    expect(cap).toBeLessThan(v3.indexOf("if (uWbShoals.w > 0.5) {"));
    expect(v3).toContain("float wbCapK = uNight * (1.0 - smoothstep(0.05, 0.25, vFleetMisc.x));");
    expect(v2).not.toContain("wbDark");
    expect(v2).not.toContain("wbSailY");
  });

  it("P2-07 backlit shōji sails: toward the sun by day, lifted at most to the sunlit step, before the battens and every cap", () => {
    const v3 = compile(true).shader.fragmentShader, v2 = compile(false).shader.fragmentShader;
    expect(v3).toContain("float wbShoji = pow(max(dot(-wbV, normalize(uSunDir)), 0.0), 3.0) * (1.0 - uNight) * wbClear;");
    const lift = `cloth = mix(cloth, c0 * ${WOODBLOCK_CLOTH_RAMP.sun.toFixed(3)} * wbHue(uWbClothSun, ${WOODBLOCK_CLOTH_RAMP.sunHue.toFixed(3)}), ${WB_SHOJI_BACKLIGHT.lift.toFixed(3)} * wbShoji);`;
    expect(v3).toContain(lift);
    expect(WB_SHOJI_BACKLIGHT.lift).toBeLessThanOrEqual(0.5);
    // inside the sail block, after the night indigo pull, before the battens, the night cloth cap, the lamps and the Shoals
    const at = v3.indexOf(lift);
    expect(at).toBeGreaterThan(v3.indexOf("if (wbSail) {"));
    expect(at).toBeGreaterThan(v3.indexOf("cloth = wbAizuri(cloth, 1.0 - "));
    expect(at).toBeLessThan(v3.indexOf("// bold curved batten ribs"));
    expect(at).toBeLessThan(v3.indexOf("float wbSailY = wbLuma(outgoingLight) * wbExp;"));
    expect(at).toBeLessThan(v3.indexOf("if (uWbShoals.w > 0.5) {"));
    // every derivative stays ahead of the varying sail branch; the ink texel is untouched (6 args, LUT16)
    expect(WOODBLOCK_FLEET_FINISH.indexOf("fwidth(")).toBeLessThan(WOODBLOCK_FLEET_FINISH.indexOf("if (wbSail) {"));
    expect(WOODBLOCK_FLEET_FINISH.slice(WOODBLOCK_FLEET_FINISH.indexOf("if (wbSail) {"))).not.toMatch(/fwidth|dFd[xy]|wbStep/);
    expect(v3).toContain("gInk = wbInkTexel(normal, ");
    expect(v2).not.toContain("wbShoji");
  });

  it("P0-07: packs the analytical Shoals bit as +4 on |texel 0.w| and strips it before the far / struck decode", () => {
    // CPU twin of pose.ts hbFleetShoaled / hbFleetFar, over the stored Float32 the GPU samples
    const decode = (w: number) => {
      let m = Math.abs(w);
      const shoaled = m >= 4.5 ? 1 : 0;
      m -= 4 * shoaled;
      const struck = m > 2.5 ? 1 : 0;
      return { flies: w >= 0.5, shoaled, struck, far: Math.min(1, Math.max(0, m - 1 - 2 * struck)) };
    };
    const fleet = new FleetSystem() as unknown as {
      data: Float32Array; ensureData(max: number): void;
      writeData(inst: number, furl: number, swing: number, hi: number, r: number, g: number, b: number, slot: number, flag?: number, far?: number, struck?: boolean, shoaled?: boolean): void;
    };
    fleet.ensureData(4);
    for (const flag of [0, 1]) for (const far of [0, 0.37, 1]) for (const struck of [false, true]) for (const shoaled of [false, true]) {
      fleet.writeData(1, 0.5, 0, 0, 0.3, 0.4, 0.5, 2, flag, far, struck, shoaled);
      const d = decode(fleet.data[FLEET_DATA_TEXELS * 4 + 3]);
      const tag = `flag ${flag} far ${far} struck ${struck} shoaled ${shoaled}`;
      expect(d.flies, tag).toBe(flag > 0.5);
      expect(d.shoaled, tag).toBe(shoaled ? 1 : 0);
      expect(d.struck, tag).toBe(struck ? 1 : 0);
      expect(d.far, tag).toBeCloseTo(far, 5);
    }
    // the GPU decode: colour AND depth passes strip the 4 before reading struck / far; the colour pass hands it on
    for (const pars of [VERT_PARS, DEPTH_VERT_PARS]) {
      expect(pars).toContain("float hbFleetShoaled(float w) { return step(4.5, abs(w)); }");
      const strip = pars.indexOf("m -= 4.0 * hbFleetShoaled(w);");
      expect(strip).toBeGreaterThan(0);
      expect(strip).toBeLessThan(pars.indexOf("float struck = m > 2.5 ? 1.0 : 0.0;"));
    }
    expect(VERT_PARS).toContain("flat varying float vFleetShoaled;");
    expect(VERT_PARS).toContain("vFleetShoaled = hbFleetShoaled(a.w);");
    expect(DEPTH_VERT_PARS).not.toContain("vFleetShoaled");
  });

  it("P0-07: a hull aground on the Shoals inverts whole on v3, whatever her ring (the disc only eases its rim)", () => {
    const v3 = compile(true).shader, v2 = compile(false).shader;
    expect(v3.vertexShader).toContain("flat varying float vFleetShoaled;");
    expect(v3.fragmentShader).toContain("flat varying float vFleetShoaled;");
    expect(v3.fragmentShader).toContain("float wbIn = max(vFleetShoaled, 1.0 - smoothstep(0.92, 1.0, length(vHbWorld.xz - uWbShoals.xy) / max(uWbShoals.z, 1.0)));");
    // the inversion still prints last, after the aizuri-e
    expect(v3.fragmentShader.indexOf("float wbIn = max(vFleetShoaled,")).toBeGreaterThan(v3.fragmentShader.lastIndexOf("outgoingLight = wbAizuri(outgoingLight, wbSail ?"));
    expect(v2.fragmentShader).not.toContain("vFleetShoaled");
  });

  it("P1-15 Moonlit Shoals: both inversion tones print at <= 0.015 Y, so all 20 slots keep >= 3:1 on the 0.145 plate", () => {
    const y = (hex: string) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
    expect(WB_SHOALS_INK_MAX_Y).toBeLessThanOrEqual(0.015);
    // CPU twin of the finish: the tone is pulled under the cap at its own hue, then the 0.75 / 1.0 ramp
    for (const hex of [WOODBLOCK_SHOALS_INVERSION.canvas, WOODBLOCK_SHOALS_INVERSION.hull]) {
      const printed = y(hex) * Math.min(1, WB_SHOALS_INK_MAX_Y / Math.max(y(hex), 1e-4));
      expect(printed).toBeLessThanOrEqual(0.015 + 1e-12);
      expect((0.145 + 0.05) / (printed + 0.05)).toBeGreaterThanOrEqual(3 - 1e-9);
      expect(isAlarmScarlet(hex)).toBe(false);
    }
    const v3 = compile(true).shader.fragmentShader;
    expect(v3).toContain(`wbInvB *= min(1.0, ${WB_SHOALS_INK_MAX_Y.toFixed(3)} / max(wbLuma(wbInvB), 1e-4));`);
    expect(v3).toContain("vec3 inv = wbInvB * (0.75 + 0.25 * step(0.5, wbLuma(outgoingLight) * wbExp));");
    // the cap rides inside the inversion, after the locked wbIn disc
    expect(v3.indexOf("wbInvB *= min(1.0,")).toBeGreaterThan(v3.indexOf("float wbIn = max(vFleetShoaled,"));
  });

  it("P0-14 / VIS-COVE-A3: holds an unselected wreck under the night cap in the woodblock finish, never in FLEET_LIGHTING", () => {
    expect(WB_WRECK_NIGHT.maxY).toBeLessThan(WB_NIGHT_CLOTH.maxY);
    expect(WB_WRECK_NIGHT.maxY).toBeLessThan(NIGHT_LUMINANCE_LADDER.decorativeLanternMax);
    const cap = `min(1.0, ${WB_WRECK_NIGHT.maxY.toFixed(3)} / max(wbWreckY, 1e-4))`;
    expect(WOODBLOCK_FLEET_FINISH).toContain(cap);
    expect(WOODBLOCK_FLEET_FINISH).toContain(`wbAizuri(outgoingLight, 1.0 - ${WB_WRECK_NIGHT.indigo.toFixed(3)} * wbWreckK)`);
    // the wreck kit (slot ≤ -9) and hulks (slot -2), never their lantern glass / windows (kind > 3.5) or a sail
    expect(WOODBLOCK_FLEET_FINISH).toContain("(!wbSail && vFleetMisc.z < 3.5 && (vFleetBrand.a < -8.5 || abs(vFleetBrand.a + 2.0) < 0.5))");
    // a wreck's night rim is cool only
    expect(WOODBLOCK_FLEET_FINISH).toContain("* wbClear * (1.0 - wbWreck));");
    expect(FLEET_LIGHTING).not.toContain("wbWreck");
    const v3 = compile(true).shader.fragmentShader, v2 = compile(false).shader.fragmentShader;
    expect(v3).toContain(cap);
    // the indigo pull prints before the rim; the luminance cap holds after it (the rim is additive)
    const rim = v3.indexOf("outgoingLight += wbRimCol * wbRim * 0.22 / wbExp;");
    expect(v3.indexOf(`wbAizuri(outgoingLight, 1.0 - ${WB_WRECK_NIGHT.indigo.toFixed(3)} * wbWreckK)`)).toBeLessThan(rim);
    expect(v3.indexOf(cap)).toBeGreaterThan(rim);
    expect(v3.indexOf(cap)).toBeLessThan(v3.indexOf("if (wbSail) {\n      float wbSailY"));
    expect(v2).not.toContain("wbWreck");
  });

  it("VIS-COVE-A3: a grazing night rim cannot lift an unselected wreck over its cap", () => {
    // display-space model of the finish at full night: hull at the cap, then the cool rim at grazing incidence (rim = 1)
    const luma = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const cool = new THREE.Color(WOODBLOCK_FLEET_RIM.cool);
    const rimY = luma([cool.r, cool.g, cool.b]) * 1 * 0.22;
    expect(rimY).toBeGreaterThan(WB_WRECK_NIGHT.maxY);          // the rim alone would breach the cap
    const capAt = (y: number, k: number) => y * (1 + (Math.min(1, WB_WRECK_NIGHT.maxY / Math.max(y, 1e-4)) - 1) * k);
    for (const hullY of [0, 0.05, WB_WRECK_NIGHT.maxY, 0.4]) {
      const unselected = capAt(hullY + rimY, 1);               // wbWreck = 1, uNight = 1
      expect(unselected).toBeLessThanOrEqual(WB_WRECK_NIGHT.maxY + 1e-9);
      // the old order (cap, then the rim) let it through
      expect(capAt(hullY, 1) + rimY).toBeGreaterThan(WB_WRECK_NIGHT.maxY);
    }
    // a selected wreck (vFleetMisc.x ≥ 0.25) is exempt: wbWreck = 0
    expect(capAt(0.3, 0)).toBe(0.3);
  });

  it("Law 4: a grazing night rim cannot lift a lamp (plain lantern, window, selected) over its rung", () => {
    const luma = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const warm = new THREE.Color(WOODBLOCK_FLEET_RIM.warm), cool = new THREE.Color(WOODBLOCK_FLEET_RIM.cool);
    // the grazing rim (rim = 1) alone adds ~0.13 … 0.2 display Y: enough to breach a rung
    const rimY = Math.max(luma([warm.r, warm.g, warm.b]), luma([cool.r, cool.g, cool.b])) * 0.22;
    expect(rimY).toBeGreaterThan(0.1);
    const B = WB_FINISHED_BEACON;
    const pixels = { plain: WB_FLEET_LAMP_CAPS.lantern, window: WB_FLEET_LAMP_CAPS.window, selected: WB_FLEET_LAMP_CAPS.selected };
    // CPU twin of the finish at full night: the lamp's rim is struck (wbLamp), then the rung's cap on the recomputed Y
    const finish = (y: number, cap: number, lamp: boolean) => {
      const lit = y + (lamp ? 0 : rimY);
      return lamp ? lit * Math.min(1, (cap * B) / Math.max(lit, 1e-4)) : lit;
    };
    for (const [name, cap] of Object.entries(pixels)) for (const y of [0.02, cap * B, 0.5, 2]) {
      expect(finish(y, cap, true), name).toBeLessThanOrEqual(cap * B + 1e-9);
      // the old order (cap, then the rim) let a grazing pixel through by the rim's whole weight
      if (y >= cap * B) expect(Math.min(y, cap * B) + rimY, name).toBeGreaterThan(cap * B);
    }
    expect(WB_FLEET_LAMP_CAPS.window).toBeLessThan(WB_FLEET_LAMP_CAPS.selected);
    expect(WB_FLEET_LAMP_CAPS.lantern).toBeLessThan(WB_FLEET_LAMP_CAPS.window);
    // the shader: the lamps take no rim, and their cap follows the rim on the recomputed display Y
    const f = WOODBLOCK_FLEET_FINISH;
    expect(f).toContain("bool wbLamp = vFleetMisc.z > 3.5 || wbFire;");
    expect(f).toContain("smoothstep(0.2, 0.8, uNight) * (wbLamp ? 0.0 : 1.0);");
    const rim = f.indexOf("outgoingLight += wbRimCol * wbRim * 0.22 / wbExp;");
    const cap = f.indexOf("outgoingLight *= min(1.0, wbCap * uWbLadderRef / max(wbLuma(outgoingLight) * wbExp, 1e-4));");
    expect(cap).toBeGreaterThan(rim);
    expect(cap).toBeLessThan(f.indexOf("outgoingLight = wbAizuri(outgoingLight, wbSail ?"));
    expect(f.match(/wbCap \* uWbLadderRef/g)).toHaveLength(1);
  });

  it("partly exempts Atlas-enlarged sails from the haze on v3; v2 keeps its own exemption", () => {
    expect(ATLAS_SAIL_HAZE_KEEP).toBeGreaterThan(0);
    expect(ATLAS_SAIL_HAZE_KEEP).toBeLessThan(1);
    expect(ATLAS_SAIL_BROADEN).toBeCloseTo(0.2, 9);
    const v3 = compile(true).shader, v2 = compile(false).shader;
    expect(v3.fragmentShader).toContain(`${ATLAS_SAIL_HAZE_KEEP.toFixed(3)} * smoothstep(`);
    expect(v2.fragmentShader).toContain("hbAerial(outgoingLight, vHbWorld, max(smoothstep(0.05, 0.5, vFleetMisc.x), step(0.5, vFleetRig.z) * step(vFleetMisc.z, 0.5)));");
    expect(v3.vertexShader).toContain(`(1.0 + ${ATLAS_SAIL_BROADEN.toFixed(3)} * k)`);
  });

  it("flies the brand pennant under way at the Atlas on v3 (the kit pennant: no extra draw); v2 strikes it", () => {
    const pennant = (woodblock: boolean) => {
      const f = fleetHarness({ woodblock, phase: PH_SAILING, rig: { distance: 1280, hasAltitudeCurve: true, atlasMix: 1 } });
      f.context.camera.position.set(0, 1100, 700); f.context.camera.lookAt(0, 0, 0); f.context.camera.updateMatrixWorld(true);
      for (let i = 0; i < 120; i++) f.system.update(frame, f.context);
      const w = (f.system as unknown as { data: Float32Array }).data[3];
      f.riding.dispose();
      return w;
    };
    expect(pennant(true)).toBeGreaterThan(0);
    expect(pennant(false)).toBeLessThan(0);
  });

  it("v3 trims mast and beam per coin (never grows them) and tints covers in the firewalled earth pigment", () => {
    const run = (woodblock: boolean) => {
      const f = fleetHarness({ woodblock, phase: PH_ANCHORED });
      const b = (f.system as unknown as { boats: Array<{ brand: THREE.Color; flagBrand: THREE.Color }> }).boats[0];
      b.brand.set("#e0301e"); flagPigment("#e0301e", b.flagBrand);
      for (let i = 0; i < 30; i++) f.system.update(frame, f.context);
      const m = f.mesh.setMatrixAt.mock.calls.at(-1)![1] as THREE.Matrix4;
      const s = new THREE.Vector3().setFromMatrixScale(m);
      const data = (f.system as unknown as { data: Float32Array }).data;
      f.riding.dispose();
      return { s, cover: new THREE.Color(data[4], data[5], data[6]), b };
    };
    const v3 = run(true), v2 = run(false), pr = hullProportions("coin");
    expect(v3.s.y / v3.s.x).toBeCloseTo(pr.mast, 5);
    expect(v3.s.z / v3.s.x).toBeCloseTo(pr.beam, 5);
    expect(v2.s.y / v2.s.x).toBeCloseTo(1, 9);
    expect(v2.s.z / v2.s.x).toBeCloseTo(1, 9);
    const near = (a: THREE.Color, b: THREE.Color) => [a.r - b.r, a.g - b.g, a.b - b.b].every((d) => Math.abs(d) < 1e-6);
    expect(near(v3.cover, v3.b.flagBrand)).toBe(true);
    expect(isAlarmScarlet(`#${v3.cover.getHexString(THREE.SRGBColorSpace)}`)).toBe(false);
    expect(near(v2.cover, v2.b.brand)).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ nav lights

describe("v3 nav-light hygiene (Laws 3 and 4)", () => {
  it("the woodblock nav book is warm parchment and amber: no red, no green, no scarlet", () => {
    for (const hex of Object.values(WOODBLOCK_NAV_LAMPS)) {
      const { hDeg } = hexToHsl(hex);
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(hDeg, hex).toBeGreaterThanOrEqual(28);
      expect(hDeg, hex).toBeLessThanOrEqual(55);
    }
    // P1-12 ratio ladder: the nav lamp sits on the 0.21 B housing rung (<= the 0.235 B decorative max), × uWbLadderRef
    expect(WOODBLOCK_NAV_CAP).toBe(NIGHT_LUMINANCE_LADDER.navLight);
    expect(WOODBLOCK_NAV_CAP).toBe(0.21);
    expect(WOODBLOCK_NAV_CAP).toBeLessThanOrEqual(NIGHT_LUMINANCE_LADDER.decorativeLanternMax);
    expect(WOODBLOCK_NAV_SELECTED_CAP).toBe(NIGHT_LUMINANCE_LADDER.selectedShip);
  });

  it("a laddered riding light holds every lamp at its cap; v2 leaves the lamps as they were", () => {
    const exposure = { value: 2.5 };
    const ladder = new RidingLights(createWorldUniforms(), 8);
    ladder.setLadder(exposure);
    ladder.begin();
    ladder.add(0, 3, 0, 5, 3.2, 1.4, 0.42, 0, 0.6);                                       // decorative
    ladder.add(1, 3, 0, 5, 3.2, 1.4, 0.42, 0, 0, false, WOODBLOCK_NAV_SELECTED_CAP);       // the selected ship
    ladder.add(2, 3, 0, 0.01, 0.01, 0.01, 0.2, 0, 0);                                     // already dim: untouched
    ladder.end(1, 0.3);
    const col = ladder.object.geometry.getAttribute("aColor") as THREE.BufferAttribute;
    const peak = (k: number) => lampDisplayPeak(col.getX(k), col.getY(k), col.getZ(k), exposure.value);
    const B = woodblockGlobals.uWbLadderRef.value;
    expect(peak(0)).toBeCloseTo(WOODBLOCK_NAV_CAP * B, 6);
    expect(peak(2)).toBeCloseTo(WOODBLOCK_NAV_SELECTED_CAP * B, 6);
    expect([col.getX(3), col.getY(3), col.getZ(3)]).toEqual([0.01, 0.01, 0.01].map(Math.fround));
    expect(ladderScale(0.01, 0.01, 0.01, WOODBLOCK_NAV_CAP, 1)).toBe(1);
    ladder.dispose();
    const v2 = new RidingLights(createWorldUniforms(), 4);
    v2.begin();
    v2.add(0, 3, 0, 5, 3.2, 1.4, 0.42, 0, 0);
    v2.end(1, 0.3);
    const c2 = v2.object.geometry.getAttribute("aColor") as THREE.BufferAttribute;
    expect([c2.getX(0), c2.getY(0), c2.getZ(0)]).toEqual([5, 3.2, 1.4].map(Math.fround));
    v2.dispose();
  });

  it("a v3 hull under way at night shows a capped parchment masthead bead and no red / green sidelights; v2 keeps them", () => {
    const hues = (woodblock: boolean, hi = 0) => {
      const f = fleetHarness({ woodblock, phase: PH_SAILING, hi });
      f.system.update(frame, f.context);
      const out: Array<{ hue: number; peak: number; kind: number }> = [];
      const col = f.riding.object.geometry.getAttribute("aColor") as THREE.BufferAttribute;
      const info = f.riding.object.geometry.getAttribute("aInfo") as THREE.BufferAttribute;
      for (let k = 0; k < f.riding.count; k++) {
        const c = new THREE.Color(col.getX(k), col.getY(k), col.getZ(k));
        out.push({ hue: hexToHsl(`#${c.getHexString()}`).hDeg, peak: lampDisplayPeak(c.r, c.g, c.b, woodblockGlobals.uWbExposure.value), kind: info.getY(k) });
      }
      f.riding.dispose();
      return out;
    };
    const v2 = hues(false);
    expect(v2.some((l) => l.hue < 15 || l.hue > 345)).toBe(true);      // her red port light
    expect(v2.some((l) => l.hue > 90 && l.hue < 170)).toBe(true);      // her green starboard light
    const v3 = hues(true);
    expect(v3.length).toBeGreaterThan(0);
    for (const l of v3) {
      expect(l.hue).toBeGreaterThanOrEqual(25);
      expect(l.hue).toBeLessThanOrEqual(60);
      if (l.kind === 0) expect(l.peak).toBeLessThanOrEqual(WOODBLOCK_NAV_CAP * woodblockGlobals.uWbLadderRef.value + 1e-6);
    }
    for (const l of hues(true, 1)) {
      if (l.kind === 0) expect(l.peak).toBeLessThanOrEqual(WOODBLOCK_NAV_SELECTED_CAP * woodblockGlobals.uWbLadderRef.value + 1e-6);
    }
  });
});

// ------------------------------------------------------------------------------------------------ One Scarlet firewall

describe("the fleet's One Scarlet firewall (Law 3)", () => {
  it("no decorative livery, cloth or nav hex enters isAlarmScarlet()", () => {
    const hexes = [...decorativeLiveryHexes(), ...Object.values(WOODBLOCK_CLOTH), ...Object.values(WOODBLOCK_NAV_LAMPS)];
    expect(hexes.length).toBeGreaterThan(20);
    for (const hex of hexes) expect(isAlarmScarlet(hex), hex).toBe(false);
    for (const hex of ["#ff0000", "#e0301e", "#c93328", ALARM_SCARLET_BAND.distressFlagHex]) expect(isAlarmScarlet(scarletSafe(hex)), hex).toBe(false);
  });

  it("the v3 Shoals distress chequer prints in the reserved One Scarlet; v2 keeps its own red", () => {
    expect(isAlarmScarlet(ALARM_SCARLET_BAND.distressFlagHex)).toBe(true);
    const c = new THREE.Color(ALARM_SCARLET_BAND.distressFlagHex);
    const v3 = houseFlagFragment({ distress: ALARM_SCARLET_BAND.distressFlagHex });
    expect(v3).toContain(`vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`);
    expect(v3).not.toContain(DISTRESS_RED_GLSL);
    expect(houseFlagFragment()).toContain(DISTRESS_RED_GLSL);
  });
});

describe("the fleet's dusk-lit fittings guard (V4, One Scarlet)", () => {
  it("guards the lit decorative hull and fittings (display RGB, back ÷ exposure), never the lamps, cloth or Shoals ink", () => {
    expect(WOODBLOCK_FLEET_PARS).toContain("vec3 wbScarletGuard(vec3 c)");
    const at = WOODBLOCK_FLEET_FINISH.indexOf("if (!wbSail && !wbLamp) {");
    expect(at).toBeGreaterThan(0);
    const block = WOODBLOCK_FLEET_FINISH.slice(at, WOODBLOCK_FLEET_FINISH.indexOf("}", at));
    expect(block).toContain("vec3 wbDisp = outgoingLight * wbExp;");
    expect(block).toContain("outgoingLight = wbScarletGuard(wbDisp / wbDispK) * wbDispK / wbExp;");
    // after all the lighting (rims, the lamp / wreck / sail caps, the aizuri-e), before the Shoals inversion
    for (const before of ["outgoingLight += wbRimCol * wbRim", "if (wbWreck > 0.0) {", "outgoingLight = wbAizuri(outgoingLight, wbSail ? uAizuriSat"]) {
      expect(WOODBLOCK_FLEET_FINISH.indexOf(before), before).toBeLessThan(at);
    }
    expect(at).toBeLessThan(WOODBLOCK_FLEET_FINISH.indexOf("if (uWbShoals.w > 0.5) {"));
  });

  it("prints a close dusk-lit gilt fitting pixel out of the scarlet band (the shader's exact CPU twin)", () => {
    const gilt = new THREE.Color("#c9a24b");                  // gilt prow / fittings albedo (linear)
    const dusk = [1.0, 0.42, 0.16] as const;                  // a warm, low dusk sun (linear)
    const wbExp = 2 ** 0.42;
    // lit, exposed RGB as the finish sees it (scene-linear), then the guard on the display RGB
    const lit = [gilt.r * dusk[0] * 2.2, gilt.g * dusk[1] * 2.2, gilt.b * dusk[2] * 2.2].map((v) => v / wbExp);
    const disp = lit.map((v) => v * wbExp) as [number, number, number];
    const hexOf = (c: readonly number[]) => `#${new THREE.Color(c[0], c[1], c[2]).getHexString()}`;
    const k = Math.max(...disp, 1);
    const before = hexOf(disp.map((v) => Math.min(1, v / k)));
    expect(inWarmHueGuard(before), before).toBe(true);         // unguarded: the V4 scarlet gilt
    const g = scarletGuard(disp.map((v) => v / k) as [number, number, number]).map((v) => v * k);
    const out = g.map((v) => v / wbExp);                        // back ÷ exposure into outgoingLight
    const after = hexOf(out.map((v) => Math.min(1, (v * wbExp) / k)));
    const { s } = hexToHsl(after);
    expect(s, after).toBeLessThanOrEqual(WB_SCARLET_GUARD.maxSaturation + 0.01);
    expect(isAlarmScarlet(after), after).toBe(false);
    // the gilt keeps its value: the guard only pulls saturation, not luminance (within a few %)
    const Y = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    expect(Y(g) / Y(disp)).toBeGreaterThan(0.8);
  });
});

// ------------------------------------------------------------------------------------------------ harness

/** One small hull in view at night (peg-lamps.test.ts harness), sailing or at anchor, on the v2 or the v3 press. */
function fleetHarness(opts: { woodblock: boolean; phase: number; hi?: number; rig?: Record<string, unknown> }) {
  const system = new FleetSystem();
  const mesh = { castShadow: false, setVisibleAt: vi.fn(), setGeometryIdAt: vi.fn(), setMatrixAt: vi.fn() };
  const camera = new THREE.PerspectiveCamera(45, 1.5, 1, 20000);
  camera.position.set(0, 50, 100); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  const variant = { masthead: new THREE.Vector3(0, 6, 0), bowCleat: new THREE.Vector3(4, 1, 0), sternCleat: new THREE.Vector3(-4, 1, 0), sternLantern: new THREE.Vector3(-4.5, 2.5, 0), beam: 2 };
  const boat = {
    id: "coin", source: { id: "coin", hullClass: "small" }, inst: 0, variant, scale: 1, loa: 10, beam: 2, geomFull: 0, geomLod: 0, geomWreck: 0, geomCur: 0,
    wrecked: false, swing: 0, heel: 0, hi: opts.hi ?? 0, px: 0, pz: 0, vx: 0, vz: 0, seen: true, phi: 0.5, slot: -1,
    brand: new THREE.Color("#5588AA"), flagBrand: new THREE.Color("#5588AA"), visible: false, posed: false, visualRadius: 6, dist: 0, reading: true, lit: false,
    flag: 1, struck: false, mastK: 0, titan: false, cx: 0, cy: 0, cz: 0, r: 5, top: 10, swell: new Float64Array(30),
    dead: false, flog: 0, row: 0, brail: 0, dox: 0, doz: 0, gyaw: 0,
  };
  const model = { boats: [{ id: "coin" }], truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } } };
  const ocean = { hullHeights: vi.fn((_x: number, _z: number, _bx: number, _bz: number, _px: number, _pz: number, out: Float64Array) => { out.fill(0); }) };
  const sim = {
    resumeHolding: false, slotOf: () => null, wind: { fromRad: -1, strength: 0.35 }, layout: { slots: [] },
    pose: { count: 1, ids: ["coin"], position: [0, 0, 0], heading: [0], phase: [opts.phase], sailState: [opts.phase === PH_SAILING ? 1 : 0], heel: [0], slot: [-1], lines: [0], event: [0], drift: [0, 0], pitch: [0], outing: [0] },
  };
  const uniforms = createWorldUniforms();
  uniforms.uWindowGlow.value = 1; // night
  const context = {
    camera, renderer: { domElement: { clientHeight: 600 }, getPixelRatio: () => 1 }, rig: opts.rig ?? { distance: 300 }, uniforms,
    services: new Map<string, unknown>([["model", model], ["sim", sim], ["ocean", ocean], ["wake", { stamp: vi.fn() }], ["readiness", { revision: 7, boats: 1, prepared: true }]]) as Services,
  } as unknown as EngineContext;
  const riding = new RidingLights(createWorldUniforms(), 16);
  if (opts.woodblock) riding.setLadder(woodblockGlobals.uWbExposure);
  Object.assign(system, { mesh, model, modelRevision: 7, boats: [boat], byId: new Map([[boat.id, boat]]), logosAsked: true, coveState: "done", lines: { begin() {}, end() {} }, riding, woodblock: opts.woodblock });
  (system as unknown as { ensureData(n: number): void }).ensureData(1);
  return { system, mesh, riding, context };
}
