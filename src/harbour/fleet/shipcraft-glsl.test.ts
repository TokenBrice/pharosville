import { describe, expect, it } from "vitest";
import { compileGlslBatch, GLSLANG } from "../test-support/glslang";
import { FLEET_MOTION_GLSL, GUST_LAG_PER_M, GUST_LAG_PER_ROLE, REEF_FURL, YARD_BRACE_MAX } from "./fleet-motion-glsl";
import { compileFleetShader } from "./fleet-test-harness";
import { DEPTH_VERT_PARS, FLEET_DATA_TEXELS, STENCIL_NAV, STENCIL_PAR, VERT_PARS } from "./shaders/pose";
import { FRAG_PARS } from "./shaders/print";

/** Three's WebGL2 vertex prefix, trimmed to what the fleet's pose chunks read (BatchedMesh's indirect draw stubbed). */
const VERT_PREFIX = `#version 300 es
#define attribute in
#define varying out
#define texture2D texture
precision highp float;
precision highp int;
uniform mat4 modelMatrix; uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix; uniform mat4 viewMatrix; uniform mat3 normalMatrix;
uniform vec3 cameraPosition;
#define gl_DrawID 0
uint getIndirectIndex(const in int i) { return uint(i); }
`;
const FRAG_PREFIX = `#version 300 es
#define varying in
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
#define texture2D texture
precision highp float;
precision highp int;
uniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform float uTime;
`;

describe("P2-A shipcraft in the fleet's shaders", () => {
  it("reads a fourth uFleetData texel: brace, reef, gust and the Reserve stencil, in both passes", () => {
    expect(FLEET_DATA_TEXELS).toBe(4);
    for (const pars of [VERT_PARS, DEPTH_VERT_PARS]) {
      expect(pars).toContain("vec4 ex = hbFleetTexel(idx, 3);");
      expect(pars).toContain("hbSailFurl(node, furl, mo, ex)");
      expect(pars).toMatch(/hbSailBreath\([^;]*\bex\b/);
    }
    // the brace precedes the dock jitter in the colour pass, and the depth pass braces too (the shadow follows the yard)
    expect(VERT_PARS).toContain("hbYardBrace(p, n, node, furl, ex);");
    expect(VERT_PARS.indexOf("hbYardBrace(p, n, node, furl, ex);")).toBeLessThan(VERT_PARS.indexOf("hbDockedYardJitter(p, n, node, furl, phase);"));
    expect(DEPTH_VERT_PARS).toContain("hbYardBrace(p, n0, node, furl, ex);");
    expect(DEPTH_VERT_PARS.indexOf("hbYardBrace(p, n0, node, furl, ex);")).toBeLessThan(DEPTH_VERT_PARS.indexOf("hbDockedYardJitter(p, n0, node, furl, phase);"));
    expect(STENCIL_NAV).not.toBe(STENCIL_PAR);
    expect(VERT_PARS).toContain("ex.w > 0.5 ? vec4(0.0, 0.0, 0.0, -floor(ex.w + 0.5))");
  });

  it("reefs sails only (never a cover, spar or oar), braces only hinged square yards, sweeps the gust fore to aft", () => {
    expect(FLEET_MOTION_GLSL).toContain("if (aMeta.x > 0.5 && aMeta.x < 1.5 && node < 4.5) f = furl + (1.0 - furl) * clamp(ex.y, 0.0, 1.0) * " + REEF_FURL.toFixed(3));
    expect(FLEET_MOTION_GLSL).toContain("if (abs(node - 1.0) > 0.5 || aPivot.y < 0.25) return;");
    expect(FLEET_MOTION_GLSL).toContain(`clamp(ex.x, 0.0, ${YARD_BRACE_MAX.toFixed(4)})`);
    expect(FLEET_MOTION_GLSL).toContain(`float lag = ${GUST_LAG_PER_M.toFixed(3)} * p.x + ${GUST_LAG_PER_ROLE.toFixed(3)} * aMeta.z;`);
    // the breath and the shiver both travel aft (their phases advance with time, lag the further aft)
    expect(FLEET_MOTION_GLSL).toContain("+ seed * 1.9 + lag;");
    expect(FLEET_MOTION_GLSL).toContain("- uTime * w + seed * 1.3 - lag;");
  });

  it("ages v2 wreck pieces by their texel-1 wash, only ever darker, and stencils Reserve linen", () => {
    expect(FRAG_PARS).toBeDefined();
    const { shader, dispose } = compileFleetShader({ depth: false });
    try {
      expect(shader.fragmentShader).toContain("vec3 wash = clamp(vFleetBrand.rgb / 0.6, 0.0, 1.0);");
      expect(shader.fragmentShader).toContain("float sten = -vSailDye.w;");
    } finally { dispose(); }
  });
});

describe.skipIf(!GLSLANG)("P2-A the fleet's pose and print chunks compile under glslangValidator (GLSL ES 3.00)", () => {
  it("compiles the colour pose, the depth pose and the print", () => {
    expect(compileGlslBatch([
      { name: "fleet-pose.vert", src: `${VERT_PREFIX}uniform float uTime;\n${VERT_PARS}\nvoid main() { hbFleetPose(vec3(0.0), vec3(0.0, 1.0, 0.0)); gl_Position = vec4(0.0); }\n` },
      { name: "fleet-depth.vert", src: `${VERT_PREFIX}${DEPTH_VERT_PARS}\nvoid main() { gl_Position = vec4(hbFleetPoseP(vec3(0.0)), 1.0); }\n` },
      { name: "fleet-print.frag", src: `${FRAG_PREFIX}${FRAG_PARS}\nvoid main() { vec3 c = vec3(0.5); hbFleetColor(c); pc_fragColor = vec4(c, 1.0); }\n` },
    ])).toEqual(["", "", ""]);
  });
});
