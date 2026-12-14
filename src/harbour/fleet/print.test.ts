import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createWorldUniforms, type WorldUniforms } from "../engine/uniforms";
import { PRINT_RULE } from "../ui/facts";
import { HarbourMaterials } from "../world/materials";
import type { EmblemAtlas } from "./emblems";
import { createFleetMaterials, type FleetUniforms } from "./fleet-material";
import { BUOY_EASE, BUOY_FAR_SCALE, BUOY_HIDE_PX, buoyScale, FleetSystem } from "./fleet-system";
import { FLAG_AIR, FLAG_BURGEE, FLAG_DISTRESS, FLAG_RESERVE, FLAG_STREAMER, HouseFlags } from "./house-flags";
import { isAlarmScarlet, PEG_CLOTH_PALETTE } from "../world/woodblock-palette";
import { DYE_MAX_SAT, flagPigment, linear, PEG_HEADER, PEG_HEADER_FAMILIES, SAIL_CREAM, SAIL_MOTIF_GEOMETRY } from "./livery";
import { BRAND_CLOTH_GLSL, brandClothTrimShare, PRINT_FULL_PX, PRINT_HI, PRINT_SOFT_PX, printContrast, SAIL_BORDER, SAIL_HEADER_END } from "./shaders/print";

interface FleetHarness { uniforms: FleetUniforms }

/** The fleet's assembled colour shader (no GL context): the kit hook plus the fleet's patches. */
function fleetShader() {
  const materials = new HarbourMaterials(createWorldUniforms());
  const kit = materials.kit();
  const fleet = (new FleetSystem() as unknown as FleetHarness).uniforms;
  const { material, depth } = createFleetMaterials({ kit: () => kit, kitKey: () => "", track: () => undefined } as unknown as HarbourMaterials, {} as WorldUniforms, fleet);
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  const depthShader = { ...THREE.ShaderLib.depth, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
  depth.onBeforeCompile(depthShader, {} as THREE.WebGLRenderer);
  const dispose = () => {
    material.dispose(); depth.dispose(); materials.dispose();
    for (const uniform of [fleet.uFleetData, fleet.uFleetPaint, fleet.uEmblems, fleet.uBoards]) uniform.value.dispose();
  };
  return { shader, depthShader, fleet, dispose };
}

// E04 coins as print (ruling V1: a promise amendment of v1.4.1's full-contrast emblems)
describe("the print law", () => {
  it("softens a device below 12 CSS px and prints it crisp from 30, by its size in CSS px at any DPR", () => {
    expect(printContrast(8, 1)).toBe(0);
    expect(printContrast(PRINT_SOFT_PX, 1)).toBe(0);
    expect(printContrast(PRINT_FULL_PX, 1)).toBe(1);
    expect(printContrast(56, 1)).toBe(1);
    const mid = printContrast(21, 1);
    expect(mid).toBeGreaterThan(0.3);
    expect(mid).toBeLessThan(0.7);
    for (let px = 10; px < 34; px += 1) expect(printContrast(px + 1, 1)).toBeGreaterThanOrEqual(printContrast(px, 1));
    // DPR 2 draws the same device across twice the render px: the same CSS footprint, the same contrast
    for (const css of [9, 12, 18, 24, 30, 40]) expect(printContrast(css * 2, 2)).toBeCloseTo(printContrast(css, 1), 10);
    // a rescue resolution (fewer render px per CSS px) is the same CSS footprint too
    expect(printContrast(15, 0.75)).toBeCloseTo(printContrast(20, 1), 10);
  });

  it("restores the full print for a hovered, selected or searched hull at any range", () => {
    for (const px of [2, 6, 12, 20]) {
      expect(printContrast(px, 1, 1)).toBe(1);     // hover
      expect(printContrast(px, 1, 0.5)).toBe(1);   // selected / searched
      expect(printContrast(px, 2, PRINT_HI[1])).toBe(1);
      expect(printContrast(px, 1, PRINT_HI[0])).toBe(printContrast(px, 1));   // an easing highlight below the band: none yet
    }
  });

  it("prints every set sail, cover and bundle through one law, with clear space around the print", () => {
    const { shader, dispose } = fleetShader();
    const frag = shader.fragmentShader;
    expect(frag).toContain("float hbPrintK(float era) {");
    expect(frag).toContain(`smoothstep(${PRINT_SOFT_PX.toFixed(2)}, ${PRINT_FULL_PX.toFixed(2)}, 0.98 / (era * max(uFleetScreen.y, 0.25)))`);
    expect(frag).toContain(`float hbPrintHi() { return smoothstep(${PRINT_HI[0].toFixed(2)}, ${PRINT_HI[1].toFixed(2)}, vFleetMisc.x); }`);
    // the size law reads |derivatives| (fwidth): a mirrored rig (port tack) prints at the same contrast
    expect(frag).toContain("float er = length(e - 0.5), era = fwidth(er) + 1e-5;");
    expect(frag).toContain("bool flipU = !gl_FrontFacing;");
    // covers / bundles and the sail both print, with lettering from the atlas's monogram slots
    expect(frag).toContain("c = hbPrint(c, fam, t, t.a * show, hbPrintK(era), slot >= uEmblemLetters);");
    expect(frag).toContain("c = hbPrint(c, fam, t, a, k, letters);");
    // paper becomes canvas (paper again when highlighted); far, the ground melts into the cloth
    expect(frag).toContain("ground = mix(canvas, vec3(0.92), hi);");
    expect(frag).toContain("vec3 ink = t.rgb / max(t.a, 1e-4), ground = c, soft = c * 1.15;");
    // Both faces keep a clear field inside the 0.535 outer ring. Distance affects ink and canvas together.
    expect(frag).toContain("float outside = smoothstep(0.55, 0.62 + era, er);");
    expect(frag).toContain("float stitching = (seams * 0.21 + hem * 0.36) * outside * fine;");
    const print = frag.indexOf("c = hbPrint(c, fam, t, a, k, letters);");
    expect(frag.slice(0, print)).toContain("c *= 1.0 - stitching;");
    expect(frag.indexOf("hbFarCloth(c);")).toBeGreaterThan(print);
    expect(frag).not.toContain("t.rgb * 0.92");   // no paper-white pin over the cloth
    // a monogram is lettering (no ring round a disc that is not there)
    expect(frag).toContain("if (slot >= 0.0 && !letters && show > 0.0 && er < 0.56) {");
    dispose();
  });

  it("hides the print while a sail comes down, LOD sails included (they furl through their own morph)", () => {
    const { shader, dispose } = fleetShader();
    expect(shader.fragmentShader).toContain("float show = (1.0 - smoothstep(0.2, 0.6, vFleetRig.x)) * clampR;");
    expect(shader.vertexShader).toContain("vFleetRig = vec4(furl, node, aMeta.w, n.z);");
    expect(shader.vertexShader).not.toContain("lodSail");
    dispose();
  });

  it("names the amendment in the ledger's own words", () => {
    expect(PRINT_RULE).toBe("Coin marks are printed on cloth. At a distance their contrast softens; hover, select or search to inspect a coin.");
  });
});

describe("v3 brand cloth on the print (Wave 1A)", () => {
  it("frames the roundel in the trim on brand cloth and keeps the v2 dye paths as they were", () => {
    const { shader, dispose } = fleetShader();
    const fs = shader.fragmentShader;
    expect(fs).toContain("vec3 ringCol = dye.w > 2.5 ? vPaintB.rgb : dye.w > 1.5 ? dye.rgb : dye.w > 0.5 ? dye.rgb * 0.42 : vFleetBrand.rgb;");
    // brand cloth first, then the v2 near-white bands and dyed canvas, untouched
    const brand = fs.indexOf("if (dye.w > 2.5) base = hbBrandCloth("), bands = fs.indexOf("else if (dye.w > 1.5) base = role > 2.5 ? pig : mix(cloth, pig, edge);");
    expect(brand).toBeGreaterThan(0);
    expect(bands).toBeGreaterThan(brand);
    expect(fs).toContain("else if (role > 0.5) base = mix(mix(cloth, body, 0.32), pig, edge);");
    // the print still lands on top of the motif, and the far law runs last
    expect(fs.indexOf("c = hbPrint(c, fam, t, a, k, letters);")).toBeGreaterThan(brand);
    expect(fs.lastIndexOf("hbFarCloth(c);")).toBeGreaterThan(fs.indexOf("c = hbPrint(c, fam, t, a, k, letters);"));
    dispose();
  });

  it("draws a thin cream border (≥ ~1 px, capped) and a ruled peg header from the CPU's tables", () => {
    expect(SAIL_BORDER.min).toBeGreaterThan(0);
    expect(SAIL_BORDER.max).toBeLessThanOrEqual(0.1);
    expect(BRAND_CLOTH_GLSL).toContain(`clamp(${SAIL_BORDER.px.toFixed(3)} * am, ${SAIL_BORDER.min.toFixed(3)}, ${SAIL_BORDER.max.toFixed(3)})`);
    const cream = linear(SAIL_CREAM).map((v) => v.toFixed(4)).join(", ");
    expect(BRAND_CLOTH_GLSL).toContain(`const vec3 HB_SAIL_CREAM = vec3(${cream});`);
    for (const fam of PEG_HEADER_FAMILIES) expect(BRAND_CLOTH_GLSL).toContain(`vec3(${linear(PEG_CLOTH_PALETTE[fam]).map((v) => v.toFixed(4)).join(", ")})`);
    expect(BRAND_CLOTH_GLSL).toContain(`${PEG_HEADER.depth.toFixed(3)} - aa`);
    // header index 0 (USD) prints no band
    expect(BRAND_CLOTH_GLSL).toContain("if (header > 0.5) {");
    // the cream border and header never enter the alarm band
    expect(isAlarmScarlet(SAIL_CREAM)).toBe(false);
  });
});

describe("the frame motif survives the cream hem and the peg header (Gate 1)", () => {
  // uv per pixel on a sail: Passage close-up, mid range, and the ~12 px Atlas sail
  const NEAR = 1 / 250, MID = 1 / 40, ATLAS = 1 / 12;
  /** The pre-fix frame: an outer border band the cream hem and header printed over. */
  const legacyShare = (am: number, header: boolean, n = 160) => {
    const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const a = am + 1e-4, bw = Math.min(Math.max(SAIL_BORDER.px * am, SAIL_BORDER.min), SAIL_BORDER.max);
    let sum = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const u = (i + 0.5) / n, v = (j + 0.5) / n, e = Math.min(u, 1 - u, v, 1 - v);
      let m = 1 - ss(0.11 - a, 0.11 + a, e);
      if (header) m *= ss(PEG_HEADER.depth - a, PEG_HEADER.depth + a, v);
      sum += m * ss(bw, bw + a, e);
    }
    return sum / (n * n);
  };

  it("insets the frame inside the hem and below the header, keeping a readable trim area near and at the Atlas", () => {
    expect(BRAND_CLOTH_GLSL).toContain("float hbSailFrame(vec2 su, float am, float bw, float top)");
    expect(BRAND_CLOTH_GLSL).toContain(`hbSailFrame(su, am, bw, header > 0.5 ? ${SAIL_HEADER_END.toFixed(3)} : 0.0)`);
    expect(SAIL_HEADER_END).toBeCloseTo(PEG_HEADER.depth + 2 * PEG_HEADER.keyline, 9);
    for (const header of [false, true]) {
      const near = brandClothTrimShare(5, NEAR, header), mid = brandClothTrimShare(5, MID, header), atlas = brandClothTrimShare(5, ATLAS, header);
      expect(near, `near header ${header}`).toBeGreaterThanOrEqual(0.33);
      expect(mid, `mid header ${header}`).toBeGreaterThanOrEqual(0.3);
      expect(atlas, `atlas header ${header}`).toBeGreaterThanOrEqual(0.2);
      // far better than the outer band the hem erased at the Atlas
      expect(atlas, `atlas header ${header}`).toBeGreaterThan(2.5 * legacyShare(ATLAS, header));
    }
    // the frame never covers more than two thirds of the cloth close in
    expect(brandClothTrimShare(5, NEAR, false)).toBeLessThanOrEqual(0.67);
    expect(SAIL_MOTIF_GEOMETRY.frame).toBeGreaterThan(SAIL_BORDER.max);
  });
});

describe("flags in the harbour's pigment and air (E04, ruling V3)", () => {
  it("caps the field's chroma at the dye's earth pigment, keeping hue and lightness", () => {
    for (const hex of ["#1E5EFF", "#26A17B", "#E84142", "#F5AC37", "#8A2BE2"]) {
      const hsl = { h: 0, s: 0, l: 0 }, src = { h: 0, s: 0, l: 0 };
      flagPigment(hex).getHSL(hsl, THREE.SRGBColorSpace);
      new THREE.Color(hex).getHSL(src, THREE.SRGBColorSpace);
      expect(hsl.s).toBeLessThanOrEqual(DYE_MAX_SAT + 1e-4);
      expect(hsl.h).toBeCloseTo(src.h, 3);
      expect(hsl.l).toBeCloseTo(src.l, 3);
    }
    // an already earthy colour is unchanged
    expect(flagPigment("#7A6A55").getHexString(THREE.SRGBColorSpace)).toBe("7a6a55");
  });

  it("packs the highlight into the style, takes 0.6 of the air, exempts the distress signal and the highlighted hull", () => {
    const atlas = { texture: new THREE.Texture(), grid: new THREE.Vector4(32, 25, 1 / 32, 1 / 25), letterSlot: 640 } as unknown as EmblemAtlas;
    const flags = new HouseFlags(createWorldUniforms(), atlas, 8);
    const brand = new THREE.Color(0.2, 0.3, 0.6);
    flags.add(0, 5, 0, 2, 0, 1, 12, 0, brand, FLAG_BURGEE);
    flags.add(0, 5, 0, 2, 0, 1, 12, 0, brand, FLAG_BURGEE, true);
    flags.add(0, 5, 0, 2, 0, 1, -1, 0, brand, FLAG_DISTRESS);
    flags.add(0, 5, 0, 2, 0, 1, 20, 0, brand, FLAG_RESERVE);
    flags.add(0, 5, 0, 2, 0, 1, 20, 0, brand, FLAG_RESERVE, true);
    const styles = flags.mesh.geometry.getAttribute("aBrand") as THREE.InstancedBufferAttribute;
    expect(FLAG_RESERVE).toBe(3);
    expect([styles.getW(0), styles.getW(1), styles.getW(2), styles.getW(3), styles.getW(4)]).toEqual([
      FLAG_BURGEE, FLAG_BURGEE + 8, FLAG_DISTRESS, FLAG_RESERVE, FLAG_RESERVE + 8,
    ]);
    const material = flags.mesh.material as THREE.ShaderMaterial;
    expect(material.uniforms.uEmblemLetters.value).toBe(640);
    expect(material.fragmentShader).toContain("float hi = step(7.50, vBrand.w);");
    expect(material.fragmentShader).toContain("bool isDistress = style > 1.5 && style < 2.5;");
    expect(material.fragmentShader).toContain("bool isReserve = style > 2.5 && style < 3.5;");
    expect(material.fragmentShader).toContain(`hbAerial(c, vWorldP, isDistress ? 1.0 : max(${(1 - FLAG_AIR).toFixed(2)}, hi));`);
    expect(material.fragmentShader).toContain("c = vec3(0.76, 0.67, 0.50);");
    expect(material.fragmentShader).toContain("c = mix(c, vec3(0.26, 0.16, 0.06), bars);");
    expect(material.fragmentShader).toContain("cx = 0.56; R = 0.22;");
    // single shared emblem sampling block (not duplicated for reserve ensigns)
    expect(material.fragmentShader.match(/texture2D\(uEmblems, uv\)/g)).toHaveLength(1);
    expect(material.fragmentShader).toContain("if (slot >= uEmblemLetters) {");
    // the device on the flag follows the same size law (its roundel's diameter in CSS px)
    expect(material.fragmentShader).toContain(`smoothstep(${PRINT_SOFT_PX.toFixed(2)}, ${PRINT_FULL_PX.toFixed(2)}, 2.0 * R / (ax * max(uFleetScreen.y, 0.25)))`);
    // streamer ribbon deformation triggers only for FLAG_STREAMER (> 4.5), never FLAG_RESERVE (3)
    expect(FLAG_STREAMER).toBe(5);
    expect(material.vertexShader).toContain("bool isStreamer = aBrand.w - 8.00 * step(7.50, aBrand.w) > 4.5;");
    expect(material.vertexShader).toContain("hbAerialVert((modelMatrix * instanceMatrix * vec4(p, 1.0)).xyz);");
    flags.dispose();
  });
});

describe("buoys recede (E04, ruling V10)", () => {
  const pxPerM = (d: number) => (1000 / (2 * Math.tan((12.5 * Math.PI) / 180))) / d;   // CSS px per metre, 1000 px high, 25° fov
  it("ease to 0.7 between 300 and 450 m and shrink away below 2.5 CSS px, by distance alone", () => {
    expect(buoyScale(150, pxPerM(150), 1)).toBe(1);
    expect(buoyScale(BUOY_EASE[0], 50, 1)).toBe(1);
    expect(buoyScale(BUOY_EASE[1], 50, 1)).toBeCloseTo(BUOY_FAR_SCALE, 6);
    expect(buoyScale(600, 50, 1)).toBeCloseTo(BUOY_FAR_SCALE, 6);
    // the default heart view's Roads (~900 m): a metre-high buoy is ~1.8 px at 0.7: gone
    expect(buoyScale(900, pxPerM(900), 1)).toBe(0);
    // exactly at the floor it is gone; a px above the ramp it is whole
    expect(buoyScale(600, BUOY_HIDE_PX[0] / BUOY_FAR_SCALE, 1)).toBe(0);
    expect(buoyScale(600, BUOY_HIDE_PX[1] / BUOY_FAR_SCALE, 1)).toBeCloseTo(BUOY_FAR_SCALE, 6);
    let last = 2;
    for (let d = 100; d <= 1200; d += 25) { const k = buoyScale(d, pxPerM(d), 1); expect(k).toBeLessThanOrEqual(last + 1e-9); last = k; }
    // (no occupancy input: the law has no notion of whether a mooring is taken)
    expect(buoyScale.length).toBe(3);
  });

  it("paints the buoy a weathered ochre through its slot sentinel", () => {
    const { shader, dispose } = fleetShader();
    expect(shader.fragmentShader).toContain("if (abs(hbFleetSlot() + 3.0) < 0.5) {");
    dispose();
  });
});
