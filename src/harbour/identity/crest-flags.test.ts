import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { CREST_AIR, CREST_GLOW_REACH, CREST_INK, CrestFlags, HELIO_FRAG, HELIO_TRUCK_LIFT, HELIO_VERT } from "./crest-flags";
import { heliographStore } from "../lights/heliograph";
import { createWorldUniforms } from "../engine/uniforms";
import { assembleShader } from "../engine/shader-recipes";
import { HarbourMaterials } from "../world/materials";
import { scarletGuard, woodblockGlobals, woodblockObjectId } from "../world/shaders/woodblock";
import { houseFlagFragment } from "../fleet/house-flags";
import { ALARM_SCARLET_BAND } from "../world/woodblock-palette";
import { CREST_GLOW, CREST_NIGHT_DIM, crestFarScale, FLAG_SCALE, FLAG_TOPMAST } from "./identity-system";
import { compileGlslBatch, compileGlslProgram, GLSL3_FRAG_PREFIX, GLSL3_VERT_PREFIX, GLSLANG } from "../test-support/glslang";

const site = { x: 3, y: 12, z: -7, rect: [0, 0, 1, 1] as [number, number, number, number], phase: 0.8, scale: 1.65 };

describe("crest flag placement cache", () => {
  it("keeps flutter and lighting live without uploading unchanged placements, and holds reduced-motion time", () => {
    const texture = new THREE.Texture();
    const crests = new CrestFlags(texture);
    crests.add(site);
    const flags = crests.group.getObjectByName("identity-crest-flags");
    if (!(flags instanceof THREE.InstancedMesh) || !(flags.material instanceof THREE.ShaderMaterial)) throw new Error("missing crest mesh");
    const cam = new THREE.Vector3(100, 200, 300), light = new THREE.Color(1, 1, 1);
    crests.update(0.1, true, [0.84, -0.54], 0.35, light, 0.1, cam);
    const version = flags.instanceMatrix.version;
    const matrices = flags.instanceMatrix.array.slice();
    crests.update(0.1, true, [0.84, -0.54], 0.35, light, 0.1, cam);
    expect(flags.instanceMatrix.version).toBe(version);
    expect(flags.instanceMatrix.array).toEqual(matrices);
    expect(flags.material.uniforms.uFlagT.value).toBe(0.2);
    light.setRGB(0.3, 0.4, 0.5);
    crests.update(1, false, [0.84, -0.54], 0.35, light, 0.2, cam);
    expect(flags.instanceMatrix.version).toBe(version);
    expect(flags.material.uniforms.uFlagT.value).toBe(0.2);
    expect(flags.material.uniforms.uLight.value).toEqual(light);
    expect(flags.material.uniforms.uGlow.value).toBe(0.2);
    crests.dispose(); texture.dispose();
  });

  it("invalidates placements for camera, wind, scale and newly installed sites even with motion reduced", () => {
    const texture = new THREE.Texture();
    const crests = new CrestFlags(texture);
    crests.add(site);
    const flags = crests.group.getObjectByName("identity-crest-flags");
    if (!(flags instanceof THREE.InstancedMesh)) throw new Error("missing crest mesh");
    const cam = new THREE.Vector3(100, 200, 300), light = new THREE.Color(1, 1, 1);
    crests.update(0, false, [0.84, -0.54], 0.35, light, 0, cam);
    const version = flags.instanceMatrix.version;
    cam.x += 20;
    crests.update(0, false, [0.84, -0.54], 0.35, light, 0, cam);
    expect(flags.instanceMatrix.version).toBe(version + 1);
    crests.update(0, false, [-0.54, 0.84], 0.35, light, 0, cam);
    expect(flags.instanceMatrix.version).toBe(version + 2);
    crests.update(0, false, [-0.54, 0.84], 0.65, light, 0, cam);
    expect(flags.instanceMatrix.version).toBe(version + 3);
    crests.farScale = 1.4;
    crests.update(0, false, [-0.54, 0.84], 0.65, light, 0, cam);
    expect(flags.instanceMatrix.version).toBe(version + 4);
    crests.add({ ...site, x: 20 });
    crests.update(0, false, [-0.54, 0.84], 0.65, light, 0, cam);
    expect(flags.instanceMatrix.version).toBe(version + 5);
    expect(flags.count).toBe(2);
    crests.dispose(); texture.dispose();
  });
});

it("frees the flags' and topmasts' instance buffers with the meshes' own dispose (BUG-28)", () => {
  const texture = new THREE.Texture(), crests = new CrestFlags(texture), freed: string[] = [];
  for (const name of ["identity-crest-flags", "identity-crest-topmasts"]) (crests.group.getObjectByName(name) as THREE.InstancedMesh).addEventListener("dispose", () => freed.push(name));
  crests.dispose(); texture.dispose();
  expect(freed.sort()).toEqual(["identity-crest-flags", "identity-crest-topmasts"]);
});

// E03b flags at the town's scale (O6-I1, O1-I8, O2-I5; ruling V6)
describe("crest flags at the town's scale, lit as cloth", () => {
  it("flies every flag on a 6 m topmast, a site's own when it flies higher (Ethereum 7 m), the scale on the cloth only", () => {
    const texture = new THREE.Texture();
    const crests = new CrestFlags(texture);
    expect(crests.topmast).toBe(6);
    crests.add({ ...site, scale: FLAG_SCALE.ethereum, topmast: FLAG_TOPMAST.ethereum });
    crests.add({ x: 40, y: site.y, z: site.z, rect: site.rect, phase: site.phase });   // no scale, no topmast of its own
    const flags = crests.group.getObjectByName("identity-crest-flags"), masts = crests.group.getObjectByName("identity-crest-topmasts");
    if (!(flags instanceof THREE.InstancedMesh) || !(masts instanceof THREE.InstancedMesh)) throw new Error("missing crest meshes");
    crests.update(0, false, [0.84, -0.54], 0.35, new THREE.Color(1, 1, 1), 0, new THREE.Vector3(100, 200, 300));
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    masts.getMatrixAt(0, m); m.decompose(p, q, s);
    expect(s.y).toBeCloseTo(7.4, 6);
    masts.getMatrixAt(1, m); m.decompose(p, q, s);
    expect(s.y).toBeCloseTo(6.4, 6);
    flags.getMatrixAt(0, m); m.decompose(p, q, s);
    expect(p.y).toBeCloseTo(site.y + 7, 6);                      // the hoist at the truck, not topmast x scale
    const eth = s.x;
    flags.getMatrixAt(1, m); m.decompose(p, q, s);
    expect(p.y).toBeCloseTo(site.y + 6, 6);
    expect(eth / s.x).toBeCloseTo(1.2, 6);
    crests.dispose(); texture.dispose();
  });

  it("keeps Ethereum's flag first but at the town's scale, growing at most 25 % from 650 m", () => {
    expect(FLAG_SCALE.ethereum).toBe(1.2);
    expect(FLAG_TOPMAST.ethereum).toBe(7);
    expect(crestFarScale(420)).toBe(1);
    expect(crestFarScale(650)).toBe(1);
    expect(crestFarScale(1000)).toBe(1.25);
    expect(crestFarScale(1150)).toBe(1.25);
    for (let d = 600; d < 1100; d += 25) expect(crestFarScale(d + 25)).toBeGreaterThanOrEqual(crestFarScale(d));
  });

  it("lights the cloth by its truck lamp at the hoist head only, takes half the air, and dims with the facades", () => {
    const texture = new THREE.Texture();
    const air = { uFogDensity: { value: 0.0008 }, uHaze: { value: new THREE.Color(0.5, 0.6, 0.7) }, uHorizon: { value: new THREE.Color(0.8, 0.85, 0.9) } };
    const crests = new CrestFlags(texture, air);
    const flags = crests.group.getObjectByName("identity-crest-flags");
    if (!(flags instanceof THREE.InstancedMesh) || !(flags.material instanceof THREE.ShaderMaterial)) throw new Error("missing crest mesh");
    const mat = flags.material;
    expect(mat.uniforms.uAerialDensity).toBe(air.uFogDensity);
    expect(mat.uniforms.uAerialHaze).toBe(air.uHaze);
    expect(mat.uniforms.uHorizon).toBe(air.uHorizon);
    expect(mat.fragmentShader).toContain(`uGlow * (1.0 - smoothstep(0.0, ${CREST_GLOW_REACH.toFixed(2)}, vHoist))`);
    expect(mat.fragmentShader).toContain(`hbAerial(c, vWorldPos, ${(1 - CREST_AIR).toFixed(2)});`);
    expect(CREST_AIR).toBe(0.5);
    // twice O6's night dimming and its 0.035 truck lamp (was a 0.7 dim and a 0.16 glow over the whole cloth)
    expect(CREST_NIGHT_DIM).toBeGreaterThan(0.82);
    expect(CREST_GLOW).toBe(0.035);
    crests.dispose(); texture.dispose();
  });

  it("wires optional sun uniforms for woven cloth shading and golden-hour backlit translucency", () => {
    const texture = new THREE.Texture();
    const air = {
      uFogDensity: { value: 0.0008 }, uHaze: { value: new THREE.Color(0.5, 0.6, 0.7) }, uHorizon: { value: new THREE.Color(0.8, 0.85, 0.9) },
      uSunDir: { value: new THREE.Vector3(0.7, 0.2, 0.5).normalize() }, uSunColor: { value: new THREE.Color(1, 0.7, 0.3) }, uNight: { value: 0 },
    };
    const crests = new CrestFlags(texture, air);
    const flags = crests.group.getObjectByName("identity-crest-flags");
    if (!(flags instanceof THREE.InstancedMesh) || !(flags.material instanceof THREE.ShaderMaterial)) throw new Error("missing crest mesh");
    expect(flags.material.uniforms.uSunDir).toBe(air.uSunDir);
    expect(flags.material.uniforms.uSunColor).toBe(air.uSunColor);
    expect(flags.material.uniforms.uNight).toBe(air.uNight);
    expect(flags.material.fragmentShader).toContain("weaveFine");
    expect(flags.material.fragmentShader).toContain("dot(-N, uSunDir)");
    crests.dispose(); texture.dispose();
  });
});

describe("crest flags on the woodblock press (Decision #5)", () => {
  it("writes the opaque cloth's gInk (Full only) and flags cloth and topmasts wbMrt while the press runs", () => {
    const texture = new THREE.Texture();
    const crests = new CrestFlags(texture);
    const flags = crests.group.getObjectByName("identity-crest-flags") as THREE.InstancedMesh;
    const masts = crests.group.getObjectByName("identity-crest-topmasts") as THREE.InstancedMesh;
    const cloth = flags.material as THREE.ShaderMaterial, spar = masts.material as THREE.MeshStandardMaterial;
    expect([cloth.userData.wbMrt, spar.userData.wbMrt]).toEqual([undefined, undefined]);
    expect(cloth.transparent).toBe(false);
    // the ink write sits after the colour, behind the MRT define
    const frag = cloth.fragmentShader;
    const decl = frag.indexOf("layout(location = 1) out highp vec4 gInk;");
    expect(decl).toBeGreaterThan(frag.indexOf("#ifdef HB_WB_INK_OUT"));
    expect(frag.indexOf("#ifdef HB_WB_INK_OUT")).toBeGreaterThan(0);
    expect(frag.indexOf("gInk = wbInkTexel(mat3(viewMatrix) * N, uHbWbInk.x, uHbWbInk.y, 0.0, 0.0, 0.0);")).toBeGreaterThan(frag.indexOf("gl_FragColor = vec4(c, 1.0);"));
    const mats = new HarbourMaterials(createWorldUniforms());
    mats.setWoodblockMrt(true);
    expect([cloth.userData.wbMrt, spar.userData.wbMrt]).toEqual([true, true]);
    const full = assembleShader(cloth);
    expect(full.defines).toMatchObject({ HB_WB_MRT: "", HB_WB_INK_OUT: "" });
    expect((full.uniforms.uHbWbInk!.value as THREE.Vector2).toArray()).toEqual([woodblockObjectId("identity-crest-flags"), CREST_INK]);
    expect(assembleShader(spar).fragmentShader).toContain("gInk = wbInkTexel(normal, uHbWbInk.x, uHbWbInk.y, 0.0, 0.0, 0.0);");
    mats.setLite(true);
    expect(assembleShader(cloth).defines).not.toHaveProperty("HB_WB_INK_OUT");
    mats.dispose();
    crests.dispose(); texture.dispose();
  });
});

describe("crest flags keep the One Scarlet on the v3 press (p3 19b: Tron's backlit banner)", () => {
  const frag = () => {
    const texture = new THREE.Texture(), crests = new CrestFlags(texture);
    const cloth = (crests.group.getObjectByName("identity-crest-flags") as THREE.InstancedMesh).material as THREE.ShaderMaterial;
    const out = { src: cloth.fragmentShader, exposure: cloth.uniforms.uWbExposure };
    crests.dispose(); texture.dispose();
    return out;
  };

  it("guards the lit cloth after the air on Full and Lite (HB_WB_MRT), on the display RGB, leaving v2 untouched", () => {
    const { src, exposure } = frag();
    expect(exposure).toBe(woodblockGlobals.uWbExposure);
    const mrt = src.indexOf("#ifdef HB_WB_MRT"), ink = src.indexOf("#ifdef HB_WB_INK_OUT");
    // the guard's declarations sit behind the MRT define, outside the Full-only ink block
    expect(mrt).toBeGreaterThan(0);
    expect(src.indexOf("vec3 wbScarletGuard(vec3 c)")).toBeGreaterThan(mrt);
    expect(src.indexOf("vec3 wbScarletGuard(vec3 c)")).toBeLessThan(ink);
    const apply = src.indexOf("c = wbScarletGuard(d / k) * k / e;");
    expect(apply).toBeGreaterThan(src.indexOf("hbAerial(c, vWorldPos"));
    expect(apply).toBeLessThan(src.indexOf("gl_FragColor = vec4(c, 1.0);"));
    expect(src.lastIndexOf("#ifdef HB_WB_MRT", apply)).toBeGreaterThan(src.indexOf("hbAerial(c, vWorldPos"));
    expect(src.indexOf("#endif", apply)).toBeLessThan(src.indexOf("gl_FragColor = vec4(c, 1.0);"));
    expect(src).toContain("float k = max(1.0, max(d.r, max(d.g, d.b)));");
    // v2 (no press defines): every guard line strips out
    const v2 = src.replace(/#ifdef HB_WB_(MRT|INK_OUT)[\s\S]*?#endif\n/g, "");
    expect(v2).not.toMatch(/wbScarletGuard|uWbExposure/);
  });

  it("keeps a highlight's scale past display white, as the house flags do (HDR parity)", () => {
    const { src } = frag();
    const tail = (code: string) => /wbScarletGuard\(d \/ k\)([^;]*);/.exec(code)![1]!.trim();
    expect(tail(houseFlagFragment({ distress: ALARM_SCARLET_BAND.distressFlagHex }))).toBe(tail(src));
    // the shader's own arithmetic about the guard, on the guard's CPU twin
    const back = new Function("v", "k", "e", `return v ${tail(src)};`) as (v: number, k: number, e: number) => number;
    const shade = (d: [number, number, number], e: number) => {
      const k = Math.max(1, ...d);
      return scarletGuard([d[0] / k, d[1] / k, d[2] / k]).map((v) => back(v, k, e) * e);
    };
    for (const e of [1, 0.6]) {
      shade([2, 2, 2], e).forEach((v) => expect(v).toBeCloseTo(2, 6)); // neutral linen passes through
      const red = shade([3, 0.4, 0.2], e), unit = scarletGuard([1, 0.4 / 3, 0.2 / 3]);
      red.forEach((v, i) => expect(v).toBeCloseTo(unit[i]! * 3, 6)); // guarded, and still three times as bright
      expect(Math.max(...red)).toBeGreaterThan(1);
    }
  });

  it.skipIf(!GLSLANG)("compiles v3 Full, v3 Lite and v2 under glslangValidator (GLSL ES 3.00)", () => {
    const PRE = `precision highp float;\nprecision highp int;\nuniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
#define varying in
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
#define texture2D texture
`;
    const { src } = frag();
    expect(compileGlslBatch([["v3-full", "#define HB_WB_MRT\n#define HB_WB_INK_OUT\n"], ["v3-lite", "#define HB_WB_MRT\n"], ["v2", ""]].map(([name, defs]) => (
      { name: `${name}.frag`, src: `#version 300 es\n${defs}${PRE}${src}` }
    )))).toEqual(["", "", ""]);
  });
});

describe("the Heliograph finials (P2-B)", () => {
  const helioOf = (c: CrestFlags) => {
    const m = c.group.getObjectByName("identity-heliograph");
    if (!(m instanceof THREE.Mesh) || !(m.geometry instanceof THREE.InstancedBufferGeometry)) throw new Error("missing heliograph");
    return { mesh: m, geo: m.geometry, k: m.geometry.getAttribute("aHelio").array as Float32Array, site: m.geometry.getAttribute("aSite").array as Float32Array };
  };
  const air = (sunY: number, night: number) => ({
    uFogDensity: { value: 0 }, uHaze: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0.3, sunY, 0.3) }, uNight: { value: night },
  });
  const withStore = (flashes: Array<[string, number]>, run: () => void) => {
    const saved = { plots: heliographStore.plots, flashes: new Map(heliographStore.flashes), version: heliographStore.version };
    heliographStore.plots = [{ chain: "ethereum", x: 3, z: -7 }, { chain: "tron", x: 200, z: 50 }];
    heliographStore.flashes.clear();
    for (const [c, n] of flashes) heliographStore.flashes.set(c, n);
    heliographStore.version++;
    try { run(); } finally {
      heliographStore.plots = saved.plots; heliographStore.flashes.clear();
      for (const [c, n] of saved.flashes) heliographStore.flashes.set(c, n);
      heliographStore.version = saved.version + 1;
    }
  };
  const cam = new THREE.Vector3(100, 200, 300), light = new THREE.Color(1, 1, 1);

  it("sits a bead on every topmast's truck, one draw for all", () => {
    const crests = new CrestFlags(new THREE.Texture(), air(0.6, 0));
    crests.add(site);
    crests.add({ ...site, x: 200, z: 50, topmast: 7 });
    const h = helioOf(crests);
    expect(h.geo.instanceCount).toBe(2);
    expect(h.site[1]).toBeCloseTo(site.y + 6 + HELIO_TRUCK_LIFT, 6);
    expect(h.site[4]).toBeCloseTo(site.y + 7 + HELIO_TRUCK_LIFT, 6);
    crests.dispose();
  });

  it("glints bronze by day and beads on the rung by night in the chain's cadence; calm when unread or reduced", () => {
    withStore([["ethereum", 2]], () => {
      const dayAir = air(0.6, 0), crests = new CrestFlags(new THREE.Texture(), dayAir);
      crests.add(site);
      crests.add({ ...site, x: 200, z: 50 });   // tron: no reading
      const h = helioOf(crests);
      // t ≈ 0.25 s into the cycle: the first flash's crest
      crests.update(0.25, true, [0.84, -0.54], 0.35, light, 0, cam);
      expect(h.mesh.visible).toBe(true);
      expect(h.k[0]).toBeGreaterThan(0.5);     // day glint
      expect(h.k[1]).toBe(0);                  // no night bead by day
      expect(h.k[2]).toBe(0); expect(h.k[3]).toBe(0);   // the unread port: calm
      // night: the bead, the glint gone
      dayAir.uSunDir.value.set(0.3, -0.4, 0.3); dayAir.uNight.value = 1;
      crests.update(0, true, [0.84, -0.54], 0.35, light, 1, cam);
      expect(h.k[0]).toBe(0);
      expect(h.k[1]).toBeGreaterThan(0);
      // reduced motion: no flash at all
      crests.update(0, false, [0.84, -0.54], 0.35, light, 1, cam);
      expect(h.k[0] + h.k[1]).toBe(0);
      expect(h.mesh.visible).toBe(false);
      crests.dispose();
    });
  });

  it("goes dark the moment the store drops the chain (stale chains / stablecoins)", () => {
    withStore([["ethereum", 1]], () => {
      const crests = new CrestFlags(new THREE.Texture(), air(0.6, 0));
      crests.add({ ...site, phase: 0 });
      crests.update(0.25, true, [0.84, -0.54], 0.35, light, 0, cam);
      expect(helioOf(crests).mesh.visible).toBe(true);
      heliographStore.flashes.clear(); heliographStore.version++;
      crests.update(0.0, true, [0.84, -0.54], 0.35, light, 0, cam);
      expect(helioOf(crests).mesh.visible).toBe(false);
      crests.dispose();
    });
  });

  it("is MAX-blended, overlay-only (never a wbMrt writer) and never tone-mapped past its rung", () => {
    const crests = new CrestFlags(new THREE.Texture());
    const mat = helioOf(crests).mesh.material as THREE.ShaderMaterial;
    expect(mat.blendEquation).toBe(THREE.MaxEquation);
    expect(mat.depthWrite).toBe(false);
    expect(mat.userData.wbMrt).toBeUndefined();
    expect(mat.toneMapped).toBe(false);
    crests.dispose();
  });

  it.skipIf(!GLSLANG)("compiles under glslangValidator (GLSL ES 3.00)", () => {
    expect(compileGlslProgram(`#version 300 es${GLSL3_VERT_PREFIX}${HELIO_VERT}`, `#version 300 es${GLSL3_FRAG_PREFIX}${HELIO_FRAG}`, { link: true })).toBe("");
  });
});
