import { describe, expect, it } from "vitest";
import { OCEAN_FRAG, OCEAN_VERT } from "../ocean-material";
import { OCEAN_DISP_GLSL } from "./ocean-disp";
import { WAVES } from "../waves";

describe("Painted water quality", () => {
  it("shares all five coastal waves on every tier", () => {
    expect(OCEAN_VERT).toContain(OCEAN_DISP_GLSL);
    expect(OCEAN_DISP_GLSL.match(/h \+= [0-9.]+ \* sin\(/g)).toHaveLength(WAVES.length);
    expect(OCEAN_DISP_GLSL).toContain("gerstnerHeight(p, uTime) * uSea.x * damp * (1.0 + 0.24 * shoalK)");
    expect(OCEAN_DISP_GLSL).not.toContain("HB_LITE");
  });

  it("retains the reef, contacts, sea steps and beacon when secondary reflections are omitted", () => {
    const lite = OCEAN_FRAG.replace(/#ifndef HB_LITE[\s\S]*?#endif/g, "");
    expect(lite).not.toMatch(/uPoolTex|uDynPoolTex|uNightGlintPos/);
    expect(lite).toContain("float reef = zones.r");
    expect(lite).toContain("max(live.b, history.a * uWakeRgba)");
    expect(lite).toContain("float caps = uSea.z");
    expect(lite).toContain("0.36 * uSea.w");
    expect(lite).toContain("vec3 beam = uBeamCol *");
    expect(lite).toContain("uBeamShape.x * 0.55");
    expect(lite).toContain("gl_FragColor = vec4(col, 1.0);");
  });
});
