import { describe, expect, it, vi } from "vitest";
import { compileGlslBatch, GLSLANG } from "../test-support/glslang";
import { BEAM_FRAG_WOODBLOCK, SHAFT_BOKASHI, SHAFT_RUNG, SPOKE_FAN } from "./shaders/shaft";
import { BEAM_FRAG } from "./beam-system";
import {
  bakeShadowSpokes, landDistanceAlong, resetShadowSpokes, shadowSpokeUniforms, SPOKE_ELEV_ROWS, SPOKE_LAND_RANGE_M, SPOKE_LAND_ROW, SPOKE_MAP,
  releaseSpokePlaceholder, SPOKE_OWN_CRAG_M, spokeAzimuth, spokeRowElevation, spokeTexture, SPOKES_GLSL, THOLOS_COLUMNS, tholosVisibility, type SpokeRing,
} from "./spokes";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";

const W = SPOKE_MAP.width;
const row = (data: Uint8Array, r: number) => Array.from(data.subarray(r * W, (r + 1) * W));
/** Open → shut transitions round the (wrapping) row: one per column shadow. */
const shadows = (bytes: number[]) => bytes.reduce((n, b, i) => n + (b < 128 && bytes[(i + W - 1) % W]! >= 128 ? 1 : 0), 0);
const square = (cx: number, cz: number, h: number): SpokeRing => [[cx - h, cz - h], [cx + h, cz - h], [cx + h, cz + h], [cx - h, cz + h]];

describe("Alexandrian shadow spokes: the baked tholos visibility map", () => {
  it("bakes a tiny 512 × 8 R8 map, deterministically, fast", () => {
    const lantern = { x: -108, z: -86 };
    const rings = [square(300, -86, 60), square(-108, 400, 80)];
    const t0 = performance.now();
    const a = bakeShadowSpokes(lantern, rings);
    const ms = performance.now() - t0;
    expect(a).toHaveLength(SPOKE_MAP.width * SPOKE_MAP.height);
    expect(SPOKE_MAP).toEqual({ width: 512, height: 8 });
    expect(bakeShadowSpokes(lantern, rings)).toEqual(a);
    expect(ms).toBeLessThan(250);
  });

  it("carves exactly the eight tholos columns through every open gallery row, and closes the floor and lintel", () => {
    const data = bakeShadowSpokes({ x: 0, z: 0 });
    let open = 0;
    for (let r = 0; r < SPOKE_ELEV_ROWS; r++) {
      const bytes = row(data, r);
      const lit = bytes.filter((b) => b > 128).length;
      if (lit === 0) continue;   // under the gallery floor's lip (or over the entablature): the whole row is shut
      open++;
      expect(shadows(bytes), `row ${r} (${(spokeRowElevation(r) * 180 / Math.PI).toFixed(1)}°)`).toBe(THOLOS_COLUMNS.count);
      // the columns are slender: most of the circle stays open (8 × 2 asin(column / ring) shut)
      const shut = THOLOS_COLUMNS.count * 2 * Math.asin(THOLOS_COLUMNS.radiusM / THOLOS_COLUMNS.ringM) / (2 * Math.PI);
      expect(lit / W).toBeGreaterThan(1 - shut - 0.04);
      expect(1 - shut).toBeGreaterThan(0.6);
    }
    expect(open).toBeGreaterThanOrEqual(2);
    // the steepest band looks down through the floor: shut
    expect(row(data, 0).every((b) => b === 0)).toBe(true);
    // a column's own bearing is shut, the bearing half-way between two is open
    const el = spokeRowElevation(SPOKE_ELEV_ROWS - 1);
    expect(tholosVisibility(THOLOS_COLUMNS.phaseRad, el)).toBe(0);
    expect(tholosVisibility(THOLOS_COLUMNS.phaseRad + Math.PI / THOLOS_COLUMNS.count, el)).toBe(1);
  });

  it("encodes the lee of the major islands (never the Pharos's own crag) along each bearing", () => {
    const east = square(500, 0, 50), own = square(0, 0, 30);
    const data = bakeShadowSpokes({ x: 0, z: 0 }, [east, own]);
    const land = row(data, SPOKE_LAND_ROW);
    const i = Math.round((0.75) * W - 0.5);   // world azimuth +π/2 (east, +x): u = az / 2π + 0.5
    expect(spokeAzimuth(i)).toBeCloseTo(Math.PI / 2, 1);
    expect(land[i]! / 255 * SPOKE_LAND_RANGE_M).toBeCloseTo(450, -1);
    // west: open sea (the own crag lies inside SPOKE_OWN_CRAG_M and never casts the lee)
    expect(land[Math.round(0.25 * W - 0.5)]).toBe(255);
    expect(landDistanceAlong(0, 0, Math.PI / 2, [own])).toBe(Infinity);
    expect(SPOKE_OWN_CRAG_M).toBeGreaterThan(30);
  });

  it("shares one module texture the shaft and the sea bind by reference, reset to the open stand-in on dispose", () => {
    const tex = spokeTexture(bakeShadowSpokes({ x: 0, z: 0 }));
    expect([tex.image.width, tex.image.height]).toEqual([SPOKE_MAP.width, SPOKE_MAP.height]);
    const open = shadowSpokeUniforms.uSpokes.value;
    shadowSpokeUniforms.uSpokes.value = tex; shadowSpokeUniforms.uSpokesOn.value = 1;
    resetShadowSpokes();
    expect(shadowSpokeUniforms.uSpokes.value).toBe(open);
    expect(shadowSpokeUniforms.uSpokesOn.value).toBe(0);
    tex.dispose();
  });

  it("samples the map razor-crisp in the shaft's spill fan, held under the shaft rung and stepped into three bokashi planes", () => {
    expect(SPOKES_GLSL).toContain("smoothstep(0.42, 0.58, s)");
    expect(SPOKES_GLSL).toContain("if (uSpokesOn < 0.5) return 1.0;");
    expect(BEAM_FRAG_WOODBLOCK).toContain("acc.x += spokeFan(ro, rd, tMax, jitter);");
    expect(BEAM_FRAG_WOODBLOCK).toContain("hbSpokeVis(");
    expect(BEAM_FRAG).not.toMatch(/spokeFan|hbSpoke|uSpokes/);   // v2 untouched
    expect(SHAFT_BOKASHI.steps).toBe(3);
    expect(SPOKE_FAN.radiusM).toBeGreaterThan(0);
    // the fan is part of the shaft's accumulation, so the shaft's Law 4 cap (SHAFT_RUNG) bounds it too
    expect(SHAFT_RUNG).toBe(NIGHT_LUMINANCE_LADDER.beamShaft);
    expect(BEAM_FRAG_WOODBLOCK.indexOf("acc.x += spokeFan")).toBeLessThan(BEAM_FRAG_WOODBLOCK.indexOf("float a = 1.0 - exp(-acc.x * 0.74);"));
  });
});

/** postprocessing's Effect wrapper, emulated: three's GLSL3 prefix, the camera planes, <packing>'s depth helper and a main. */
describe.skipIf(!GLSLANG)("the beam shaft compiles under glslangValidator (GLSL ES 3.00, postprocessing's Effect wrapper)", () => {
  const PREFIX = "#version 300 es\nprecision highp float;\nprecision highp int;\nlayout(location = 0) out highp vec4 pc_fragColor;\n#define texture2D texture\n"
    + "uniform float cameraNear, cameraFar;\nfloat perspectiveDepthToViewZ(const in float d, const in float n, const in float f) { return (n * f) / ((f - n) * d - f); }\n";
  const MAIN = "\nin vec2 vUv;\nvoid main() { vec4 o; mainImage(vec4(0.0), vUv, 0.5, o); pc_fragColor = o; }\n";
  it("BEAM_FRAG (v2) and BEAM_FRAG_WOODBLOCK (spokes, bokashi steps)", () => {
    expect(compileGlslBatch([
      { name: "shaft.frag", src: PREFIX + BEAM_FRAG + MAIN },
      { name: "shaft-wb.frag", src: PREFIX + BEAM_FRAG_WOODBLOCK + MAIN },
    ])).toEqual(["", ""]);
  });
});

it("lets go of each renderer at teardown, and is uploaded again by the next (F-06)", () => {
  resetShadowSpokes();
  const open = shadowSpokeUniforms.uSpokes.value, freed = vi.fn();
  open.addEventListener("dispose", freed);
  for (let mount = 1; mount <= 2; mount++) {
    const version = open.version;
    releaseSpokePlaceholder();
    expect(freed).toHaveBeenCalledTimes(mount);
    expect(open.version).toBeGreaterThan(version);
    expect(shadowSpokeUniforms.uSpokes.value).toBe(open);
  }
  open.removeEventListener("dispose", freed);
});
