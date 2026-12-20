import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layout from "../data/layout.json";
import { PREPARATION_DEFINES } from "../engine/types";
import { compileGlsl, GLSLANG } from "../test-support/glslang";
import { KOI_COUNT, KOI_RIPPLE_SLOTS, lagoonFrom, type KoiLagoon } from "../life/koi";
import {
  createKoiLagoonMaterial, KOI_LAGOON_FRAG, KOI_LAGOON_INK, KOI_LAGOON_LIFT, KOI_LAGOON_NIGHT_RUNG,
  KOI_LAGOON_OBJECT_ID, KOI_LAGOON_RINGS, KOI_LAGOON_SEGMENTS, KOI_LAGOON_TOKENS, KOI_LAGOON_VERT, KOI_PLUNGE_RING_RATE,
  koiLagoonGeometry, koiLagoonNightCap, KoiLagoonSurface,
} from "./koi-lagoon";
import { OBJECT_ID_FIRST, WB_INK_LUT, WOODBLOCK_OBJECT_IDS } from "./shaders/woodblock";
import { hexToHsl, isAlarmScarlet, WB_FINISHED_BEACON } from "./woodblock-palette";

type Island = { id: string; land: Array<{ holes: Array<Array<[number, number]>> }> };
const hole = (layout as unknown as { islands: Island[] }).islands.find((i) => i.id === "stroll-garden")!.land[0].holes[0];
const lagoon = (): KoiLagoon => lagoonFrom(hole, 0)!;
const mainOf = (frag: string) => frag.slice(frag.indexOf("void main()"));

describe("P2-02 KoiLagoonSurface: one opaque Pass-A printed disc", () => {
  it("is one opaque, depth-writing woodblock MRT draw with its own reserved object id and a LUT ink weight", () => {
    const s = new KoiLagoonSurface(lagoon());
    const m = s.material;
    expect(s.mesh).toBeInstanceOf(THREE.Mesh);
    expect(s.mesh.name).toBe("life-koi-lagoon");
    expect(m.userData.wbMrt).toBe(true);
    expect(m.transparent).toBe(false);
    expect(m.depthWrite).toBe(true);
    expect(m.depthTest).toBe(true);
    expect(m.blending).toBe(THREE.NormalBlending);
    // a tie-breaker only: a slope term would pull the disc over the lotus pads 3 cm above it at grazing views
    expect(m.polygonOffset).toBe(true);
    expect(m.polygonOffsetFactor).toBe(0);
    expect(m.polygonOffsetUnits).toBeLessThan(0);
    expect(s.mesh.castShadow || s.mesh.receiveShadow).toBe(false);
    // slot 6: free between ground cover (5) and the hashed cell range
    expect(KOI_LAGOON_OBJECT_ID).toBe(6);
    expect(KOI_LAGOON_OBJECT_ID).toBeGreaterThan(WOODBLOCK_OBJECT_IDS.groundcover);
    expect(KOI_LAGOON_OBJECT_ID).toBeLessThan(OBJECT_ID_FIRST);
    expect(WOODBLOCK_OBJECT_IDS.koiLagoon).toBe(KOI_LAGOON_OBJECT_ID);
    expect(Object.entries(WOODBLOCK_OBJECT_IDS).filter(([k]) => k !== "koiLagoon").map(([, v]) => v)).not.toContain(KOI_LAGOON_OBJECT_ID);
    expect(WB_INK_LUT).toContain(KOI_LAGOON_INK);
    expect(KOI_LAGOON_FRAG).toContain(
      `gInk = wbInkTexel(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0), ${KOI_LAGOON_OBJECT_ID.toFixed(1)}, ${KOI_LAGOON_INK}, 0.0, 0.0, 0.0);`,
    );
    expect(KOI_LAGOON_FRAG.match(/wbInkTexel\(/g)).toHaveLength(2);   // the shared definition + the one writer
    expect(KOI_LAGOON_FRAG).toContain("gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);");
    s.dispose();
  });

  it("sits at sea level + the lift (under the lotus pads at +0.07 m), its rim on the garden bank's own 56 stations, facing up", () => {
    const l = lagoon();
    const g = koiLagoonGeometry(l);
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    expect(pos.count).toBe(1 + KOI_LAGOON_RINGS * KOI_LAGOON_SEGMENTS);
    expect(KOI_LAGOON_SEGMENTS).toBe(56);
    expect(KOI_LAGOON_LIFT).toBeCloseTo(0.04, 9);
    for (let i = 0; i < pos.count; i++) expect(pos.getY(i)).toBeCloseTo(l.y + KOI_LAGOON_LIFT, 6);
    expect(l.y + KOI_LAGOON_LIFT).toBeLessThan(0.07);
    // the outer ring lies on the lagoon ellipse (the bank's waterline ring)
    for (let i = pos.count - KOI_LAGOON_SEGMENTS; i < pos.count; i++) {
      expect(Math.hypot((pos.getX(i) - l.x) / l.rx, (pos.getZ(i) - l.z) / l.rz)).toBeCloseTo(1, 6);
    }
    // every triangle faces up (+y): visible from above, front-side only
    const idx = g.getIndex()!;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
    for (let t = 0; t < idx.count; t += 3) {
      a.fromBufferAttribute(pos, idx.getX(t)); b.fromBufferAttribute(pos, idx.getX(t + 1)); c.fromBufferAttribute(pos, idx.getX(t + 2));
      n.subVectors(b, a).cross(c.clone().sub(a));
      expect(n.y).toBeGreaterThan(0);
    }
    g.dispose();
  });

  it("stays flat at sea level + the lift on every vertex: never lifted by the swell over the lotus pads (+0.07-0.09 m)", () => {
    // the vertex program writes the still plane alone: no swell read, no crest lift (the sea discards in the footprint)
    expect(KOI_LAGOON_VERT).toContain("p.y = uKoiSurf.x + uKoiSurf.y;");
    expect(KOI_LAGOON_VERT).not.toMatch(/hbOceanDisp|swell|max\(uKoiSurf/);
    const m = createKoiLagoonMaterial(lagoon());
    for (const k of ["uSea", "uSdf", "uSdfBounds", "uSceneCenter", "uMainlandFade", "uTime"]) expect(m.uniforms[k], k).toBeUndefined();
    expect((m.uniforms.uKoiSurf!.value as THREE.Vector2).toArray()).toEqual([lagoon().y, KOI_LAGOON_LIFT]);
    // the printed surface sits at +0.04 m, clear of the lowest lotus pad (+0.07)
    expect(lagoon().y + KOI_LAGOON_LIFT).toBeCloseTo(0.04, 9);
    expect(lagoon().y + KOI_LAGOON_LIFT).toBeLessThan(0.07);
    m.dispose();
  });

  it("paints every pigment through the One Warm-Hue firewall (H >= 36° or S <= 0.44), never the alarm scarlet", () => {
    for (const [name, hex] of Object.entries(KOI_LAGOON_TOKENS)) {
      const { hDeg, s } = hexToHsl(hex);
      expect(hDeg >= 36 || s <= 0.44, `${name} ${hex}`).toBe(true);
      expect(isAlarmScarlet(hex), name).toBe(false);
    }
    // no karesansui: the rim is moss, never raked gravel
    expect(KOI_LAGOON_FRAG).not.toMatch(/gravel|karesansui|rake/i);
  });

  it("caps the night water at KOI_LAGOON_NIGHT_RUNG × uWbLadderRef (ratio-only Law 4)", () => {
    expect(KOI_LAGOON_NIGHT_RUNG).toBeLessThanOrEqual(0.12);
    expect(koiLagoonNightCap(1)).toBeCloseTo(0.12 * WB_FINISHED_BEACON, 9);
    expect(koiLagoonNightCap(0)).toBeGreaterThan(10);
    expect(koiLagoonNightCap(0.5)).toBeGreaterThan(koiLagoonNightCap(0.9));
    expect(KOI_LAGOON_FRAG).toContain(`float capY = ${KOI_LAGOON_NIGHT_RUNG.toFixed(4)} * uWbLadderRef / max(uNight * uNight, 1e-3);`);
    const m = createKoiLagoonMaterial(lagoon());
    expect(m.uniforms.uWbLadderRef!.value).toBe(WB_FINISHED_BEACON);
    m.dispose();
  });

  it("keeps every derivative in uniform control flow, ahead of the koi, ring and plunge branches; no discard", () => {
    const main = mainOf(KOI_LAGOON_FRAG);
    const firstBranch = Math.min(...["for (", "if (", "continue", "? "].map((t) => main.indexOf(t)).filter((i) => i >= 0));
    let last = -1;
    for (const d of ["fwidth(", "dFdx(", "dFdy(", "wbStep("]) last = Math.max(last, main.lastIndexOf(d));
    expect(main.indexOf("fwidth(")).toBeGreaterThan(0);
    expect(last).toBeLessThan(firstBranch);
    expect(KOI_LAGOON_FRAG).not.toContain("discard");
  });

  it("prints rings only on Full: Low keeps the bowl and the printed koi (HB_LITE, zero new define axes)", () => {
    const main = mainOf(KOI_LAGOON_FRAG);
    const lite = main.slice(main.indexOf("#ifndef HB_LITE\n  vec3 ringC"));
    expect(lite.indexOf("uKoiRipple[k]")).toBeGreaterThan(0);
    expect(lite.indexOf("uKoiPlunge")).toBeGreaterThan(0);
    expect(lite.indexOf("#endif")).toBeGreaterThan(lite.indexOf("uKoiPlunge"));
    // the koi loop is outside every HB_LITE guard
    expect(main.indexOf(`for (int i = 0; i < ${KOI_COUNT}; i++)`)).toBeLessThan(main.indexOf("#ifndef HB_LITE\n  vec3 ringC"));
    const defines = [...(KOI_LAGOON_FRAG + KOI_LAGOON_VERT).matchAll(/#if(?:n?def)?\s+!?\s*(?:defined\()?(\w+)/g)].map((m) => m[1]);
    expect(new Set(defines)).toEqual(new Set(["HB_LITE"]));
    expect(KOI_RIPPLE_SLOTS).toBeLessThanOrEqual(2);
    expect(KOI_PLUNGE_RING_RATE).toBeLessThanOrEqual(1);
  });

  it("holds the swim clock under reduced motion: the koi hold their pose and the rings freeze", () => {
    const s = new KoiLagoonSurface(lagoon());
    for (let k = 0; k < 30 * 25; k++) s.update(1 / 30, true);
    const t = s.clock;
    expect(t).toBeCloseTo(25, 6);
    const rings = s.ripples.map((r) => ({ ...r }));
    const slots = s.uniforms.uKoiRipple.value.map((v) => v.toArray());
    for (let k = 0; k < 300; k++) s.update(1 / 30, false);
    expect(s.clock).toBe(t);
    expect(s.ripples.map((r) => ({ ...r }))).toEqual(rings);
    expect(s.uniforms.uKoiRipple.value.map((v) => v.toArray())).toEqual(slots);
    // a live ripple slot carries the ring's centre and birth on the swim clock
    for (let k = 0; k < 30 * 60; k++) s.update(1 / 30, true);
    const live = s.ripples;
    s.uniforms.uKoiRipple.value.forEach((v, k) => {
      if (live[k]) expect(v.toArray()).toEqual([live[k].x, live[k].z, live[k].t0, 1]);
      else expect(v.w).toBe(0);
    });
    s.dispose();
  });

  it("selects HB_LITE from the bound target and exposes a clone-local tier preparation scope", () => {
    const s = new KoiLagoonSurface(lagoon());
    const m = s.material;
    expect("HB_LITE" in m.defines).toBe(false);
    const one = new THREE.WebGLRenderTarget(4, 4), two = new THREE.WebGLRenderTarget(4, 4, { count: 2 });
    expect(s.matchTarget(one)).toBe(true);
    expect("HB_LITE" in m.defines).toBe(true);
    expect(s.matchTarget(two)).toBe(false);
    expect("HB_LITE" in m.defines).toBe(false);
    const version = m.version;
    const hook = (m as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES] as () => Record<string, string>;
    for (const lite of [true, false]) {
      const restore = s.preparationScope(lite);
      expect("HB_LITE" in m.defines).toBe(false);
      expect("HB_LITE" in hook()).toBe(lite);
      expect(m.customProgramCacheKey()).toBe(`hb_wb_koi_lagoon_${lite ? 1 : 0}`);
      restore();
    }
    expect(m.version).toBe(version);
    one.dispose(); two.dispose(); s.dispose();
  });
});

/** glslangValidator compile check (GLSL ES 3.00, three's GLSL3 prefix emulated). */
describe.skipIf(!GLSLANG)("KoiLagoonSurface compiles under glslangValidator (GLSL ES 3.00)", () => {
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
  for (const lite of [false, true]) {
    it(lite ? "Low (HB_LITE)" : "Full", () => {
      const d = lite ? "#define HB_LITE \n" : "";
      expect(compileGlsl("lagoon.vert", `#version 300 es\n${d}${VERT_PREFIX}${KOI_LAGOON_VERT}`)).toBe("");
      expect(compileGlsl("lagoon.frag", `#version 300 es\n${d}${FRAG_PREFIX}${KOI_LAGOON_FRAG}`)).toBe("");
    });
  }
});

describe("P2-B seasonal hydrology on the Koi Lagoon", () => {
  it("dimples only while a live weather rains, its density with the rain", async () => {
    const { koiRainDensity } = await import("./koi-lagoon");
    expect(koiRainDensity(0)).toBe(0);
    expect(koiRainDensity(-1)).toBe(0);
    expect(koiRainDensity(Number.NaN)).toBe(0);
    expect(koiRainDensity(0.01)).toBeGreaterThan(0.15);
    expect(koiRainDensity(1)).toBeCloseTo(0.75, 9);
    expect(koiRainDensity(4)).toBeCloseTo(0.75, 9);
  });

  it("carries the dry season and the rain in one vec4; the rain clock holds under reduced motion and without rain", () => {
    const s = new KoiLagoonSurface(lagoon());
    const h = s.uniforms.uKoiHydro.value;
    expect(h.toArray()).toEqual([0, 0, 0, 0]);
    s.setHydrology(0.8, 0.5, 0.25, true);
    expect(h.x).toBeCloseTo(0.8, 9); expect(h.w).toBe(1); expect(h.z).toBeCloseTo(0.25, 9);
    s.setHydrology(0.8, 0.5, 0.25, false);
    expect(h.z).toBeCloseTo(0.25, 9);   // still: the dimples hold where they are
    s.setHydrology(0.8, 0, 0.25, true);
    expect(h.w).toBe(0); expect(h.y).toBe(0); expect(h.z).toBeCloseTo(0.25, 9);
    s.setHydrology(Number.NaN, 0, 0.1, true);
    expect(h.x).toBe(0);
    s.dispose();
  });

  it("prints the dimples as colourless rings on Full / Medium only, before the night cap; the dry season only clears", () => {
    const main = mainOf(KOI_LAGOON_FRAG);
    const rain = main.indexOf("if (uKoiHydro.w > 0.5");
    expect(rain).toBeGreaterThan(0);
    expect(main.lastIndexOf("#ifndef HB_LITE", rain)).toBeGreaterThan(main.lastIndexOf("#endif", rain));
    expect(rain).toBeLessThan(main.indexOf("float capY"));
    expect(main.slice(rain, main.indexOf("}", rain + 40) + 200)).toContain("col = mix(col, ringC, 0.4 * on * (1.0 - age) * ring);");
    expect(main).toContain("float shelf = smoothstep(0.32 - 0.12 * dry, 0.9, e);");
    expect(main).toContain("* (1.0 - 0.4 * dry));");
  });
});
