/**
 * Native Woodblock Renderer v1 (v3 archipelago) contracts: GLSL3 program assembly and MRT outputs, the One Scarlet
 * firewall across the livery book, the MRT / tier-fallback layout, softclip and washi, the sail-reflection matrix
 * math, the world-azimuth sky projection and the twin sanctuary peak, the woodblock sea, moods and waterfalls.
 */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import {
  atlasMixFor, aizuri, createWoodblockSurface, OBJECT_ID_FIRST, OBJECT_ID_LAST, octDecode, octEncode, packInkFlags, unpackInkFlags,
  WB_RAMP, WB_TONE_GLSL, WOODBLOCK_BANDS, WOODBLOCK_FRAG, WOODBLOCK_KINDS, WOODBLOCK_OBJECT_IDS, WOODBLOCK_PROGRAMS, woodblockAtlasMix,
  woodblockBand, woodblockGlobals, woodblockObjectId,
} from "./shaders/woodblock";
import {
  aizuriSatFor, aizuriSatForWeather, blendMood, classifyWoodblockMesh, devDewsBand, moodWeights, WoodblockMaterials,
} from "./woodblock-materials";
import { DEWS_AIZURI_SAT, isAlarmScarlet, PEG_CLOTH_PALETTE, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "./woodblock-palette";
import {
  bakeWashiPaper, createWoodblockTarget, SOFTCLIP_KNEE, SUYARI_CREAM, SUYARI_NOTCH, SUYARI_OPACITY, WASHI_SIZE, WoodblockCompositePass,
  WoodblockFinishEffect, WoodblockMRTPass, woodblockSoftclip, woodblockSoftclipRgb, woodblockTargetSpec, createWashiPaperTexture,
} from "../engine/woodblock-post";
import { CameraRig } from "../engine/camera-rig";
import { fitPresetToAspect, footPoints, heroPoints } from "../layout/framing";
import { toCameraPreset } from "../layout/layout-system";
import layoutJson from "../data/layout.json";
import { SHOALS_NIGHT_VALUE, SUHAMA_PIER_HUSH, SUHAMA_RINGS_M, SUHAMA_THIN_LAND_M, SUHAMA_WEIGHTS } from "../ocean/shaders/surface";
import { WOODBLOCK_MOON_EAST_DEG, moonStationClearOfLantern } from "../sky/sky-system";
import {
  decorativeLiveryHexes, pegClothFor, sailDye, scarletSafe, setWoodblockLivery, TITAN_MINERAL_LIVERY, woodblockSailDye,
} from "../fleet/livery";
import { MAX_SAIL_REFLECTIONS, nearestReflections, reflectionLength, sailReflectionMatrix, SailReflectionSystem } from "../ocean/sail-reflections";
import { OCEAN_FRAG, OCEAN_FRAG_WOODBLOCK } from "../ocean/ocean-material";
import { MON_RINGS, woodblockFleetLighting } from "../fleet/shaders/woodblock-fleet";
import { FLEET_LIGHTING } from "../fleet/shaders/lighting";
import {
  COASTAL_RIDGE, horizonFade, moonLit, rayAzEl, RAIN_NEEDLES, ridgeEnvelope, stormSkyCover, STORM_TIERS, twinPeakProfile, TWIN_PEAK, WASHES,
  WB_STORM_SKY_GLSL, WoodblockSkyDome, WoodblockStormVeil, WOODBLOCK_SKY_FRAG, WOODBLOCK_STORM_VEIL_FRAG, worldRayFromNdc,
} from "../sky/woodblock-sky";
import { MIST_RISE, waterfallFrame, waterfallRibbonGeometry, Waterfalls, WATERFALL_SEGMENTS } from "./waterfalls";
import { archipelagoHandoff, ArchipelagoSystem, isArchipelagoLayout, SHOALS_DEFAULT, shoalsDisc } from "./archipelago-system";
import type { HarbourLayout, WaterfallAnchorV3 } from "../layout/types";
import type { EngineContext } from "../engine/types";
import { duskParchment, WB_NIGHT_VALUE, woodblockValue } from "./woodblock-materials";
import { WB_DUSK_PARCHMENT } from "./shaders/woodblock";
import { waterfallValue, WATERFALL_NIGHT_VALUE } from "./waterfalls";
import { STAR_BAND, skyDir, starBandOffsetDeg } from "../sky/woodblock-sky";
import { SUYARI_FEATHER, SUYARI_TIER_STEPS, SUYARI_TIERS } from "../engine/woodblock-post";
import { reflectionContrast, reflectionOpacity, REFLECTION_MAX_ALPHA } from "../ocean/sail-reflections";
import { smokeCap, WB_SMOKE_CAP } from "../beam/fire";

const D2R = Math.PI / 180;
const hexOf = (rgbLinear: readonly number[]) => `#${new THREE.Color().setRGB(rgbLinear[0]!, rgbLinear[1]!, rgbLinear[2]!).getHexString(THREE.SRGBColorSpace)}`;

function shared(): Record<string, THREE.IUniform> {
  return new WoodblockMaterials(createWorldUniforms()).shared;
}

// ------------------------------------------------------------------------------------------------ surfaces

describe("woodblock surface programs (GLSL3)", () => {
  it("builds the four kinds as GLSL3 ShaderMaterials with explicit MRT outputs and no PBR", () => {
    const sh = shared();
    const names = new Set<string>();
    for (const kind of WOODBLOCK_KINDS) {
      const m = createWoodblockSurface({ kind, shared: sh });
      expect(m).toBeInstanceOf(THREE.ShaderMaterial);
      expect(m.glslVersion).toBe(THREE.GLSL3);
      expect(m.name).toBe(WOODBLOCK_PROGRAMS[kind]);
      expect(m.defines[`WB_${kind.toUpperCase()}`]).toBe("");
      expect(m.vertexColors).toBe(true);
      names.add(m.name);
    }
    expect([...names].sort()).toEqual(["hb_wb_arch", "hb_wb_emissive", "hb_wb_foliage", "hb_wb_terrain"]);
    expect(WOODBLOCK_FRAG).toMatch(/layout\(location\s*=\s*0\)\s*out\s+(highp\s+)?vec4\s+gColor/);
    expect(WOODBLOCK_FRAG).toMatch(/layout\(location\s*=\s*1\)\s*out\s+(highp\s+)?vec4\s+gInk/);
    // HB_LITE writes colour only: the ink output and its write sit behind the guard
    expect(WOODBLOCK_FRAG).toMatch(/#ifndef HB_LITE[\s\S]*out\s+(highp\s+)?vec4\s+gInk/);
    expect(WOODBLOCK_FRAG).toMatch(/#ifndef HB_LITE\n[^#]*gInk\s*=[^#]*#endif\s*\}\s*$/);
    for (const banned of [/GGX/i, /D_GGX|BRDF_GGX/, /MeshStandard/, /#include <lights_physical/, /splat/i]) expect(WOODBLOCK_FRAG).not.toMatch(banned);
  });

  it("prints a 4-band ramp at 0.24 / 0.52 / 0.86 with fwidth-antialiased steps", () => {
    expect(WOODBLOCK_BANDS).toEqual([0.24, 0.52, 0.86]);
    expect(WB_TONE_GLSL).toContain("fwidth");
    for (const t of WOODBLOCK_BANDS) expect(WB_TONE_GLSL + WOODBLOCK_FRAG).toContain(t.toFixed(2));
    expect([0.1, 0.3, 0.6, 0.95].map(woodblockBand)).toEqual([0, 1, 2, 3]);
  });

  it("lite programs carry HB_LITE and the materials toggle it on every cached program", () => {
    const mats = new WoodblockMaterials(createWorldUniforms());
    const a = mats.surface("arch"), f = mats.surface("foliage");
    expect("HB_LITE" in a.defines).toBe(false);
    expect(mats.setLite(true)).toBe(true);
    expect("HB_LITE" in a.defines && "HB_LITE" in f.defines).toBe(true);
    expect(f.side).toBe(THREE.DoubleSide);
    const restore = mats.preparationScope(false);
    expect("HB_LITE" in a.defines).toBe(false);
    restore();
    expect("HB_LITE" in a.defines).toBe(true);
    mats.dispose();
  });

  it("emissive programs are capped on the night luminance ladder", () => {
    const sh = shared();
    const win = createWoodblockSurface({ kind: "emissive", shared: sh, emissive: { color: new THREE.Color(1, 0.8, 0.5), role: "window" } });
    const lan = createWoodblockSurface({ kind: "emissive", shared: sh, emissive: { color: new THREE.Color(1, 0.8, 0.5), role: "lantern" } });
    expect(win.uniforms.uWbEmissiveCap!.value).toBeLessThanOrEqual(0.35);
    expect(lan.uniforms.uWbEmissiveCap!.value).toBeLessThanOrEqual(0.25);
  });

  it("packs ink flags (valid bit, gold, thin, 5-bit weight) and octahedral normals losslessly enough", () => {
    for (const [ink, thin, gold] of [[0, false, false], [1, true, true], [0.55, true, false], [0.35, false, true]] as const) {
      const u = unpackInkFlags(packInkFlags(ink, thin, gold));
      expect(u.valid).toBe(true);
      expect(u.thin).toBe(thin);
      expect(u.gold).toBe(gold);
      expect(Math.abs(u.ink - ink)).toBeLessThanOrEqual(1 / 31 + 1e-6);
    }
    expect(unpackInkFlags(0).valid).toBe(false);   // a cleared RT1 texel: no woodblock writer
    for (const n of [[0, 0, 1], [0, 1, 0], [0.6, -0.48, 0.64], [-0.3, -0.2, -0.93]] as const) {
      const v = new THREE.Vector3(...n).normalize();
      const d = octDecode(octEncode([v.x, v.y, v.z]));
      expect(new THREE.Vector3(...d).angleTo(v)).toBeLessThan(0.02);
    }
  });

  it("hashes object ids into the authored range and keeps the Pharos sacred", () => {
    for (const name of ["civic_mint", "crag_north", "bridge_a", "x"]) {
      const id = woodblockObjectId(name);
      expect(id).toBeGreaterThanOrEqual(OBJECT_ID_FIRST);
      expect(id).toBeLessThanOrEqual(OBJECT_ID_LAST);
    }
    expect(woodblockObjectId("pharos_tower")).toBe(WOODBLOCK_OBJECT_IDS.pharos);
  });

  it("classifies cell meshes and maps DEWS bands to aizuri-e saturation", () => {
    const mesh = (name: string) => Object.assign(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial()), { name });
    expect(classifyWoodblockMesh(mesh("pine_grove_03"))).toBe("foliage");
    expect(classifyWoodblockMesh(mesh("cliff_terrace"))).toBe("terrain");
    expect(classifyWoodblockMesh(mesh("lantern_post"))).toBe("emissive");
    expect(classifyWoodblockMesh(mesh("customs_house"))).toBe("arch");
    expect(aizuriSatFor("DANGER")).toBe(DEWS_AIZURI_SAT.DANGER);
    expect(aizuriSatFor(null)).toBe(DEWS_AIZURI_SAT.CALM);
    // full aizuri drains chroma toward Prussian blue; CALM leaves the pigment exactly
    aizuri([0.5, 0.2, 0.1], 1).forEach((v, i) => expect(v).toBeCloseTo([0.5, 0.2, 0.1][i]!, 9));
    const d = aizuri([0.5, 0.2, 0.1], 0.3);
    expect(Math.max(...d) - Math.min(...d)).toBeLessThan(0.4);
  });

  it("blends moods with weights summing to one", () => {
    for (const s of [{ night: 0, sunY: 0.9, hour: 12 }, { night: 1, sunY: -0.3, hour: 2 }, { night: 0.2, sunY: 0.1, hour: 7, storm: 0.6, stale: 0.4 }]) {
      const w = moodWeights(s);
      expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    }
    const noon = blendMood({ noon: 1 });
    expect(noon.skyZenith.getHexString(THREE.SRGBColorSpace)).toBeTruthy();
    expect(atlasMixFor(410)).toBe(0);
    expect(atlasMixFor(1280)).toBe(1);
    expect(atlasMixFor(135)).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------ firewall

describe("One Scarlet firewall across the livery book", () => {
  it("no decorative livery hex enters the alarm band", () => {
    const hexes = decorativeLiveryHexes();
    expect(hexes.length).toBeGreaterThan(20);
    for (const hex of hexes) expect(isAlarmScarlet(hex), hex).toBe(false);
  });

  it("peg cloth covers the six families and the ten Titans keep mineral liveries", () => {
    expect(Object.keys(PEG_CLOTH_PALETTE).sort()).toEqual(["eur", "fiat", "gold", "other", "reserve", "usd"]);
    expect(pegClothFor("usd")).toBe("usd");
    expect(pegClothFor("chf")).toBe("other");
    expect(pegClothFor("usd", true)).toBe("reserve");
    expect(Object.keys(TITAN_MINERAL_LIVERY)).toHaveLength(10);
    for (const [titan, l] of Object.entries(TITAN_MINERAL_LIVERY)) expect(woodblockSailDye("#c93328", "usd", { titan }).cloth).toBe(l.cloth);
  });

  it("a full hue sweep of brand colours never prints a scarlet sail field (woodblock press on and off)", () => {
    const families = ["usd", "eur", "gold", "fiat", "other"];
    try {
      for (const press of [false, true]) {
        setWoodblockLivery(press);
        for (let h = 0; h < 360; h += 5) for (const s of [0.6, 0.85, 1]) for (const l of [0.3, 0.45, 0.55, 0.65]) {
          const hex = `#${new THREE.Color().setHSL(h / 360, s, l, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace)}`;
          expect(isAlarmScarlet(scarletSafe(hex)), `scarletSafe ${hex}`).toBe(false);
          expect(isAlarmScarlet(hexOf(sailDye(hex).rgb)), `sailDye ${hex}`).toBe(false);
          for (const fam of families) {
            const w = woodblockSailDye(hex, fam);
            expect(isAlarmScarlet(w.cloth) || isAlarmScarlet(w.accent) || isAlarmScarlet(hexOf(w.rgb)), `${fam} ${hex}`).toBe(false);
            expect(isAlarmScarlet(hexOf(sailDye(hex, fam).rgb)), `sailDye ${fam} ${hex}`).toBe(false);
          }
        }
      }
    } finally {
      setWoodblockLivery(false);
    }
    // the canonical alarm scarlet itself is folded down to red ochre, hue kept
    expect(isAlarmScarlet(WOODBLOCK_TOKENS.inkKeyline)).toBe(false);
    expect(scarletSafe("#c93328")).not.toBe("#c93328");
  });

  it("the press off leaves the v2 sail dye exactly as it was", () => {
    setWoodblockLivery(false);
    expect(sailDye("#2775ca")).toEqual(sailDye("#2775ca", "usd"));
  });
});

// ------------------------------------------------------------------------------------------------ MRT / post

describe("woodblock MRT press and tier fallback", () => {
  it("full tiers: RT0 RGBA16F + RT1 RGBA8 + a shared float DepthTexture; Low: RT0 + depth only", () => {
    expect(woodblockTargetSpec(false)).toEqual({ count: 2, types: [THREE.HalfFloatType, THREE.UnsignedByteType], depthType: THREE.FloatType });
    expect(woodblockTargetSpec(true)).toEqual({ count: 1, types: [THREE.HalfFloatType], depthType: THREE.FloatType });
    const rt = createWoodblockTarget(64, 32, false);
    expect(rt.textures).toHaveLength(2);
    expect(rt.textures[0]!.type).toBe(THREE.HalfFloatType);
    expect(rt.textures[1]!.type).toBe(THREE.UnsignedByteType);
    expect(rt.depthTexture).toBeInstanceOf(THREE.DepthTexture);
    expect(rt.depthTexture!.type).toBe(THREE.FloatType);
    rt.dispose();
    const lite = createWoodblockTarget(64, 32, true);
    expect(lite.textures).toHaveLength(1);
    lite.dispose();
  });

  it("the MRT pass recreates its attachments for Low and on resize; the composite follows with HB_LITE", () => {
    const cam = new THREE.PerspectiveCamera(37, 1.5, 1, 9000);
    const mrt = new WoodblockMRTPass(new THREE.Scene(), cam);
    const composite = new WoodblockCompositePass(mrt, cam);
    expect(mrt.needsSwap).toBe(false);
    expect(mrt.inkTexture).not.toBeNull();
    const before = mrt.target;
    mrt.setSize(320, 200);
    expect(mrt.target.width).toBe(320);
    expect(mrt.setLite(true)).toBe(true);
    expect(mrt.target).not.toBe(before);
    expect(mrt.inkTexture).toBeNull();
    composite.setLite(true);
    const mat = (composite as unknown as { fullscreenMaterial: THREE.ShaderMaterial }).fullscreenMaterial;
    expect("HB_LITE" in mat.defines).toBe(true);
    expect(mat.glslVersion).toBe(THREE.GLSL3);
    mrt.dispose(); composite.dispose();
  });

  it("finish uniforms: screen-locked 512² RG8 washi, Atlas mix shared, tooth per tier", () => {
    const paper = createWashiPaperTexture();
    const finish = new WoodblockFinishEffect(paper);
    expect(paper.image.width).toBe(WASHI_SIZE);
    expect(paper.format).toBe(THREE.RGFormat);
    expect(finish.uniforms.get("uAtlasMix")).toBe(woodblockGlobals.uAtlasMix);
    finish.setTooth(0.35); finish.setDpr(2);
    expect(finish.uniforms.get("uTooth")!.value).toBe(0.35);
    expect(finish.uniforms.get("uDpr")!.value).toBe(2);
    expect(finish.inputColorSpace).toBe(THREE.SRGBColorSpace);
    finish.dispose(); paper.dispose();
  });

  it("softclip is 1:1 to the knee, monotone above it, below 1 and hue-preserving", () => {
    for (let x = 0; x <= SOFTCLIP_KNEE; x += 0.05) expect(woodblockSoftclip(x)).toBeCloseTo(x, 9);
    let prev = woodblockSoftclip(SOFTCLIP_KNEE);
    for (let x = SOFTCLIP_KNEE + 0.05; x < 20; x += 0.25) {
      const y = woodblockSoftclip(x);
      expect(y).toBeGreaterThan(prev);
      expect(y).toBeLessThan(1);
      prev = y;
    }
    const [r, g, b] = woodblockSoftclipRgb([2.4, 1.2, 0.6]);
    expect(r / g).toBeCloseTo(2, 6);
    expect(g / b).toBeCloseTo(2, 6);
    expect(woodblockSoftclipRgb([0.5, 0.3, 0.1])).toEqual([0.5, 0.3, 0.1]);
  });

  it("washi paper is a tileable 512² two-channel field", () => {
    const n = 64, px = bakeWashiPaper(n, 7);
    expect(px).toHaveLength(n * n * 2);
    // wrap seams differ no more than neighbouring texels inside the tile
    let seam = 0, inner = 0;
    for (let y = 0; y < n; y++) {
      seam += Math.abs(px[(y * n + n - 1) * 2]! - px[(y * n) * 2]!);
      inner += Math.abs(px[(y * n + n / 2) * 2]! - px[(y * n + n / 2 - 1) * 2]!);
    }
    expect(seam).toBeLessThan(inner * 2.5 + n * 4);
    expect(new Set(px).size).toBeGreaterThan(16);
  });
});

// ------------------------------------------------------------------------------------------------ sea

describe("calligraphic sea and sail reflections", () => {
  it("the woodblock sea deletes the 470–560 m mainland fade; v2 keeps it", () => {
    expect(OCEAN_FRAG).toContain("smoothstep(470.0, 560.0");
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("470.0");
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("560.0");
    expect(OCEAN_FRAG).not.toContain("gInk");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("gInk");
  });

  it("fairways are static and undirected; the PSI arc waits for the Atlas", () => {
    const fair = OCEAN_FRAG_WOODBLOCK.slice(OCEAN_FRAG_WOODBLOCK.indexOf("float wbFairway"), OCEAN_FRAG_WOODBLOCK.indexOf("float wbPsiArc"));
    expect(fair.length).toBeGreaterThan(40);
    expect(fair).not.toContain("uTime");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("uAtlasMix");
    expect(OCEAN_FRAG_WOODBLOCK).toMatch(/smoothstep\(0\.35/);
  });

  it("streaks point from the hull toward the camera, span the sail across, and follow d·h/(H+h)", () => {
    const m = new THREE.Matrix4(), cam = new THREE.Vector3(0, 40, 100);
    const s = { x: 0, z: 0, mast: 12, width: 6 };
    const len = sailReflectionMatrix(m, s, cam);
    expect(len).toBeCloseTo(Math.min(reflectionLength(12, 100, 40 - 0.32), 12 * 3.2), 6);
    const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3();
    m.extractBasis(x, y, z);
    expect(z.clone().normalize().dot(new THREE.Vector3(0, 0, 1))).toBeCloseTo(1, 6);   // toward the camera
    expect(z.length()).toBeCloseTo(len, 6);
    expect(x.length()).toBeCloseTo(6, 6);
    expect(Math.abs(x.dot(z))).toBeLessThan(1e-9);                                     // across ⟂ along
    expect(y.y).toBeCloseTo(1, 6);
    const p = new THREE.Vector3().setFromMatrixPosition(m);
    expect(p.y).toBeCloseTo(0.32, 6);
    // a camera right over the hull: no streak longer than the distance allows
    expect(sailReflectionMatrix(m, s, new THREE.Vector3(0.5, 80, 0.5))).toBe(0);
    expect(reflectionLength(10, 0, 50)).toBe(0);
  });

  it("keeps at most 160 streaks, nearest first", () => {
    const items = Array.from({ length: 400 }, (_, i) => ({ x: i, z: 0 }));
    const near = nearestReflections(items, new THREE.Vector3(0, 30, 0));
    expect(near).toHaveLength(MAX_SAIL_REFLECTIONS);
    expect(near[0]!.x).toBe(0);
    expect(Math.max(...near.map((n) => n.x))).toBe(159);
    const sys = new SailReflectionSystem();
    expect(sys.mesh.count).toBe(0);
    expect((sys.mesh.instanceMatrix.array.length / 16)).toBe(MAX_SAIL_REFLECTIONS);
    sys.update(Array.from({ length: 200 }, (_, i) => ({ x: i * 3, z: 5, mast: 10, width: 5, r: 0.8, g: 0.7, b: 0.5, set: 1, seed: i })), new THREE.Vector3(0, 30, 80), 0);
    expect(sys.mesh.count).toBe(MAX_SAIL_REFLECTIONS);
    sys.dispose();
  });
});

// ------------------------------------------------------------------------------------------------ fleet

describe("woodblock fleet press", () => {
  it("inserts the cloth finish before and the ink write after the opaque fragment", () => {
    const src = woodblockFleetLighting(FLEET_LIGHTING);
    const at = src.lastIndexOf("#include <opaque_fragment>");
    expect(at).toBeGreaterThan(0);
    expect(src.indexOf("gInk")).toBeGreaterThan(at);
    expect(src.slice(0, at)).toContain(MON_RINGS[0].toFixed(3));
    expect(FLEET_LIGHTING).not.toContain("gInk");
  });
});

// ------------------------------------------------------------------------------------------------ sky

function rigCamera(target: [number, number, number], distance: number, pitchDeg: number, yawDeg: number, fov: number, aspect = 16 / 9): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(fov, aspect, 1, 20000);
  const p = pitchDeg * D2R, y = yawDeg * D2R;
  cam.position.set(target[0] + Math.sin(y) * Math.cos(p) * distance, target[1] + Math.sin(p) * distance, target[2] + Math.cos(y) * Math.cos(p) * distance);
  cam.lookAt(...target);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  return cam;
}

const rayOf = (cam: THREE.PerspectiveCamera, x: number, y: number) => rayAzEl(worldRayFromNdc(x, y, cam.projectionMatrixInverse, cam.matrixWorld));

describe("world-azimuth woodblock sky dome", () => {
  it("rotates truthfully with the ±40° yaw orbit (world azimuth, not screen)", () => {
    for (const yaw of [-40, -28, 0, 25, 40]) {
      const cam = rigCamera([-8, 16, -50], 410, 15, yaw, 37);
      expect(rayOf(cam, 0, 0).az).toBeCloseTo(-yaw * D2R, 4);
    }
    // the same world direction keeps its azimuth whichever way the camera turns
    const a = rigCamera([0, 0, 0], 300, 10, 0, 40), b = rigCamera([0, 0, 0], 300, 10, 20, 40);
    const dir = new THREE.Vector3(0.3, 0.05, -1).normalize();
    const ndc = (cam: THREE.PerspectiveCamera) => dir.clone().add(cam.position).project(cam);
    const na = ndc(a), nb = ndc(b);
    expect(rayOf(a, na.x, na.y).az).toBeCloseTo(rayOf(b, nb.x, nb.y).az, 3);
  });

  it("shows the horizon at Passage and Waterline, and lets it exit at Atlas pitch", () => {
    const passage = rigCamera([-8, 16, -50], 410, 15, 0, 37);
    const waterline = rigCamera([0, 0, 0], 135, 7.5, -28, 42);
    const atlas = rigCamera([0, 0, 15], 1280, 58, 0, 44);
    expect(rayOf(passage, 0, 1).el).toBeGreaterThan(0);
    expect(rayOf(waterline, 0, 1).el).toBeGreaterThan(0);
    expect(rayOf(atlas, 0, 1).el).toBeLessThan(-0.3);
    expect(rayOf(atlas, 1, 1).el).toBeLessThan(0);
  });

  it("wraps the mountain washes round the whole horizon: tall in the north, soft coastal ridges elsewhere, no seam", () => {
    expect(ridgeEnvelope(0)).toBe(1);
    expect(ridgeEnvelope(Math.PI)).toBeCloseTo(COASTAL_RIDGE);
    expect(ridgeEnvelope(-Math.PI + 1e-9)).toBeCloseTo(ridgeEnvelope(Math.PI - 1e-9), 6);
    let worst = 0;
    for (let i = 0; i < 3600; i++) {
      const a = -Math.PI + (i * 2 * Math.PI) / 3600, b = a + (2 * Math.PI) / 3600;
      worst = Math.max(worst, Math.abs(ridgeEnvelope(b) - ridgeEnvelope(a)));
      // every bearing keeps a visible ridge (no blank sea-line behind any harbour)
      expect(WASHES[0].h * ridgeEnvelope(a)).toBeGreaterThan(0.009);
    }
    expect(worst).toBeLessThan(0.001);
    expect(WOODBLOCK_SKY_FRAG).toContain("ridgeEnvelope(az + shift)");
    // the twin peak stays one asymmetric pair in the saddle: no cone anywhere else round the circle
    expect(twinPeakProfile(Math.PI / 2)).toBeLessThan(1e-6);
    expect(twinPeakProfile(-Math.PI / 2)).toBeLessThan(1e-6);
  });

  it("fades the horizon band and washes out as the camera pitches toward the Atlas", () => {
    const deg = THREE.MathUtils.degToRad;
    expect(horizonFade(deg(15))).toBe(1);
    expect(horizonFade(deg(-17))).toBe(1);
    expect(horizonFade(deg(56))).toBeGreaterThan(0);
    expect(horizonFade(deg(56))).toBeLessThan(1);
    expect(horizonFade(deg(64))).toBe(0);
    expect(WOODBLOCK_SKY_FRAG).toMatch(/ridgeAlpha = m \* \(1\.0 - 0\.52 \* uWeather\.x\) \* horizonK/);
    expect(WOODBLOCK_SKY_FRAG).toContain("0.55 * horizonK");
  });

  it("the sanctuary peak is an asymmetric twin, never a cone", () => {
    const samples = Array.from({ length: 801 }, (_, i) => -0.4 + i * 0.001);
    const h = samples.map(twinPeakProfile);
    const maxima = h.filter((v, i) => i > 0 && i < h.length - 1 && v > h[i - 1]! && v >= h[i + 1]!);
    expect(maxima).toHaveLength(2);
    expect(TWIN_PEAK.west.h).not.toBe(TWIN_PEAK.east.h);
    expect(twinPeakProfile(0)).toBeLessThan(Math.min(TWIN_PEAK.west.h, TWIN_PEAK.east.h));
    // not mirror-symmetric about the saddle or about either summit
    let asym = 0;
    for (const a of [0.05, 0.1, 0.15, 0.2]) asym += Math.abs(twinPeakProfile(a) - twinPeakProfile(-a));
    expect(asym).toBeGreaterThan(0.01);
    const w = TWIN_PEAK.west;
    expect(Math.abs(twinPeakProfile(w.at - 0.06) - twinPeakProfile(w.at + 0.06))).toBeGreaterThan(0.002);
  });

  it("phases the moon and renders sun / storm without rays or swimming stars", () => {
    expect(moonLit(0.5, 0, 1, true) && moonLit(-0.5, 0, 1, true)).toBe(true);
    expect(moonLit(0.5, 0, 0, true) || moonLit(-0.5, 0, 0, true)).toBe(false);
    expect(moonLit(0.5, 0, 0.5, true)).toBe(true);
    expect(moonLit(-0.5, 0, 0.5, true)).toBe(false);
    expect(moonLit(-0.5, 0, 0.5, false)).toBe(true);
    // stars hash world-direction cells (they turn with the world, never with the screen)
    expect(WOODBLOCK_SKY_FRAG).toContain("floor(q)");
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/vNdc\s*\*\s*\d|gl_FragCoord/);
    const dome = new WoodblockSkyDome();
    expect(dome.mesh.renderOrder).toBe(50);
    expect(dome.material.depthFunc).toBe(THREE.LessEqualDepth);
    expect(dome.material.depthWrite).toBe(false);
    expect(dome.material.glslVersion).toBe(THREE.GLSL3);
    expect(dome.material.uniforms.uSunCore!.value.getHexString()).toBe(new THREE.Color(WOODBLOCK_TOKENS.sunDiscCore).getHexString());
    dome.setLite(true);
    expect("HB_LITE" in dome.material.defines).toBe(true);
    dome.dispose();
  });
});

// ------------------------------------------------------------------------------------------------ archipelago

const anchor: WaterfallAnchorV3 = { id: "wf1", top: [10, 42, 5], bottom: [14, 18, 9], widthM: 6, mistOrigin: [16, 17, 12] };

describe("archipelago waterfalls and system", () => {
  it("builds a ribbon from the notch lip to the pool, widening as it falls", () => {
    const g = waterfallRibbonGeometry(anchor);
    const pos = g.getAttribute("position");
    expect(pos.count).toBe((WATERFALL_SEGMENTS + 1) * 2);
    const top = new THREE.Vector3().fromBufferAttribute(pos, 0).add(new THREE.Vector3().fromBufferAttribute(pos, 1)).multiplyScalar(0.5);
    const n = pos.count;
    const bot = new THREE.Vector3().fromBufferAttribute(pos, n - 2).add(new THREE.Vector3().fromBufferAttribute(pos, n - 1)).multiplyScalar(0.5);
    expect(top.toArray().map((v) => +v.toFixed(5))).toEqual(anchor.top);
    expect(bot.toArray().map((v) => +v.toFixed(5))).toEqual(anchor.bottom);
    const w0 = new THREE.Vector3().fromBufferAttribute(pos, 0).distanceTo(new THREE.Vector3().fromBufferAttribute(pos, 1));
    const w1 = new THREE.Vector3().fromBufferAttribute(pos, n - 2).distanceTo(new THREE.Vector3().fromBufferAttribute(pos, n - 1));
    expect(w0).toBeCloseTo(6, 5);
    expect(w1).toBeGreaterThan(w0);
    const f = waterfallFrame(anchor);
    expect(Math.abs(f.across.dot(f.fall))).toBeLessThan(1e-9);
    g.dispose();
  });

  it("ends in inland mist, never sea-level foam rings", () => {
    const falls = new Waterfalls([anchor]);
    const mist = falls.group.children.find((o) => o.name.startsWith("waterfall-mist"))! as THREE.Mesh;
    const centre = (mist.material as THREE.ShaderMaterial).uniforms.uCentre!.value as THREE.Vector3;
    expect(centre.y).toBeCloseTo(anchor.mistOrigin[1] + anchor.widthM * MIST_RISE, 6);
    expect(falls.group.children.some((o) => /foam|ring|breaker/i.test(o.name))).toBe(false);
    expect((mist.material as THREE.ShaderMaterial).depthWrite).toBe(false);
    const sheet = falls.group.children.find((o) => o.name === "waterfall-wf1") as THREE.Mesh;
    expect((sheet.material as THREE.ShaderMaterial).fragmentShader).toContain(WOODBLOCK_OBJECT_IDS.waterfall.toFixed(1));
    falls.setLite(true);
    expect(falls.materials.every((m) => "HB_LITE" in m.defines)).toBe(true);
    falls.dispose();
  });

  it("is a no-op on v2 layouts and derives the Shoals disc", async () => {
    const v2 = { version: 2 } as HarbourLayout;
    expect(isArchipelagoLayout(v2)).toBe(false);
    expect(isArchipelagoLayout({ version: 3 } as HarbourLayout)).toBe(true);
    const services = new Map<string, unknown>([["layout", v2]]);
    const ctx = { services } as unknown as EngineContext;
    const sys = new ArchipelagoSystem();
    await sys.init(ctx);
    expect(archipelagoHandoff(ctx)).toBeNull();
    expect(services.has("occlusion")).toBe(false);
    sys.dispose(ctx);
    expect(shoalsDisc(v2)).toEqual(SHOALS_DEFAULT);
    const sq = { zones: { shoals: { polygon: [[-245, -190], [-225, -190], [-225, -170], [-245, -170]], slots: [] } } } as unknown as HarbourLayout;
    const [cx, cz, r] = shoalsDisc(sq);
    expect(cx).toBeCloseTo(-235, 6);
    expect(cz).toBeCloseTo(-180, 6);
    expect(r).toBeCloseTo(Math.hypot(10, 10), 6);
  });
});

// ------------------------------------------------------------------------------------------------ phase 2B press

describe("Phase 2B woodblock press: altitude, ramp, dusk sea, contours, gasumi and the aizuri-e storm sky", () => {
  const v3 = layoutJson as unknown as HarbourLayout;

  it("a portrait 600×720 kakemono backed out in the Passage keeps uAtlasMix at 0 (no Atlas leakage)", () => {
    expect(v3.version).toBe(3);
    const passage = toCameraPreset(v3.camera.presets.passage!);
    const atlas = toCameraPreset(v3.camera.presets.atlas!);
    for (const [w, h] of [[600, 720], [720, 600], [1600, 1000]] as const) {
      const aspect = w / h;
      const rig = new CameraRig(new THREE.PerspectiveCamera(passage.fovDeg, aspect), v3.camera);
      const p = fitPresetToAspect(passage, aspect, heroPoints(v3), footPoints(v3));
      rig.applyPreset(p, true);
      rig.zoom(1.0005, 6, true);   // a user nudge re-derives pitch from the semantic distance
      expect(woodblockAtlasMix(rig)).toBe(0);
      if (aspect < 1) {
        // the raw distance is backed out past the Passage: the old ramp would have leaked suhama / PSI arc / gasumi
        expect(rig.distance).toBeGreaterThan(410);
        expect(atlasMixFor(rig.distance)).toBeGreaterThan(0);
      }
      rig.applyPreset(fitPresetToAspect(atlas, aspect, heroPoints(v3), footPoints(v3)), true);
      expect(woodblockAtlasMix(rig)).toBe(1);
    }
    // knot-less rigs keep the distance ramp
    expect(woodblockAtlasMix({ hasAltitudeCurve: false, atlasMix: 0, distance: 1280 })).toBe(1);
  });

  it("opens the 4-band ramp: Prussian core, warm apricot dusk sun plane, stronger gold rim — all outside One Scarlet", () => {
    expect(WOODBLOCK_MOODS.dusk.inkShadow).toBe("#092032");
    expect(WOODBLOCK_MOODS.dusk.coolShadow).toBe("#1e324a");
    expect(WOODBLOCK_MOODS.dusk.sunPlaneTint).toBe("#f5c17d");
    expect(WOODBLOCK_MOODS.dusk.paperHighlight).toBe("#ffe7ab");
    expect(WOODBLOCK_MOODS.noon.sunPlaneTint).toBe("#fff3da");
    expect(WB_RAMP.rim).toBe(0.48);
    expect(WOODBLOCK_FRAG).toContain(`uWbRim * rim * ${WB_RAMP.rim.toFixed(2)}`);
    const warm = new THREE.Color(WOODBLOCK_MOODS.dusk.sunPlaneTint), noon = new THREE.Color(WOODBLOCK_MOODS.noon.sunPlaneTint);
    expect(warm.r / warm.b).toBeGreaterThan(noon.r / noon.b);   // dusk sun planes are warmer than noon's
    for (const hex of [WOODBLOCK_TOKENS.seaDuskGold, WOODBLOCK_TOKENS.paperRim, SUYARI_CREAM.lit, SUYARI_CREAM.edge]) expect(isAlarmScarlet(hex), hex).toBe(false);
    // a late-afternoon sun already prints with the dusk palette; noon stays noon
    expect(moodWeights({ night: 0, sunY: 0.45, hour: 16.5 }).dusk).toBeGreaterThan(0.1);
    expect(moodWeights({ night: 0, sunY: 0.85, hour: 12 }).noon).toBeCloseTo(1, 6);
  });

  it("ties the aizuri-e contraction to the storm deck and reads the dev ?dews= band", () => {
    expect(aizuriSatForWeather(null, 0)).toBe(DEWS_AIZURI_SAT.CALM);
    expect(aizuriSatForWeather("DANGER", 0)).toBe(DEWS_AIZURI_SAT.DANGER);
    expect(aizuriSatForWeather(null, 1)).toBeCloseTo(DEWS_AIZURI_SAT.WARNING, 9);
    let prev = 2;
    for (let s = 0; s <= 1.0001; s += 0.1) {
      const v = aizuriSatForWeather("CALM", s);
      expect(v).toBeLessThanOrEqual(prev);
      prev = v;
    }
    expect(aizuriSatForWeather("DANGER", 1)).toBe(DEWS_AIZURI_SAT.DANGER);
    expect(devDewsBand("?dews=warning")).toBe("WARNING");
    expect(devDewsBand("?weather=ALERT")).toBe("ALERT");
    expect(devDewsBand("?dews=STORMY")).toBeNull();
    expect(devDewsBand(null)).toBeNull();
  });

  it("the woodblock sea: dusk gold bars, lamp reflections hugging the lamp, a moonlit night Shoals; v2 untouched", () => {
    // dusk broken-gold bars under the low painted sun, gated by the sun's own glint
    expect(OCEAN_FRAG_WOODBLOCK).toContain("uWbGoldDeep");
    expect(OCEAN_FRAG_WOODBLOCK).toMatch(/smoothstep\(0\.1, 0\.4, lowSun\)/);
    expect(OCEAN_FRAG).not.toContain("uWbGoldDeep");
    // no detached floating ovals: v3 lamp glints are columns from the lamp's foot; the pool taps sit 0.4..1.4 stepV out
    expect(OCEAN_FRAG).toContain("stepV * pos.y - pos.xz");
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("stepV * pos.y - pos.xz");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("stepV * (0.4 + float(j) * 0.5)");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("min(light / (1.0 + light), vec3(0.55))");
    expect(OCEAN_FRAG).toContain("stepV * (0.76 + float(j) * 2.3)");
    // the night Shoals: moonlit celadon-ivory, never a neon pool
    expect(SHOALS_NIGHT_VALUE).toBeLessThanOrEqual(0.3);
    expect(OCEAN_FRAG_WOODBLOCK).toContain(`mix(1.0, ${SHOALS_NIGHT_VALUE.toFixed(2)}, uNight)`);
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("mix(1.0, 0.55, uNight)");
    // three razor-fine feathered suhama rings, fainter outward, quiet round the timber finger piers
    expect(SUHAMA_RINGS_M).toHaveLength(3);
    expect([...SUHAMA_WEIGHTS]).toEqual([...SUHAMA_WEIGHTS].sort((a, b) => b - a));
    const suhama = OCEAN_FRAG_WOODBLOCK.slice(OCEAN_FRAG_WOODBLOCK.indexOf("vec2 wbSuhama"), OCEAN_FRAG_WOODBLOCK.indexOf("float wbFairway"));
    expect(suhama).toContain("smoothstep(0.35 * px, 1.1 * px");
    expect(suhama).toContain("pier");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("wbSuhama(coast, pierK)");
    // the thin-land probe (Atlas only) crosses a finger pier but not an island; v2 never probes
    expect(SUHAMA_PIER_HUSH).toBeGreaterThanOrEqual(0.75);
    expect(OCEAN_FRAG_WOODBLOCK).toContain(`(max(c0, 0.0) + ${SUHAMA_THIN_LAND_M.toFixed(1)})`);
    expect(OCEAN_FRAG_WOODBLOCK).toMatch(/if \(uAtlasMix > 0\.01\) \{\s+vec2 su/);
    expect(OCEAN_FRAG).not.toContain("thinK");
    // the storm sea dissolves into the painted horizon's mist
    expect(OCEAN_FRAG_WOODBLOCK).toContain("uHorizonDepr");
  });

  it("suyari-gasumi: translucent cream washi (≤ 0.82) with an open sky notch over the sun", () => {
    expect(SUYARI_OPACITY).toBe(0.82);
    expect(SUYARI_NOTCH[0]).toBeLessThanOrEqual(0.35);
    expect(SUYARI_NOTCH[1]).toBeGreaterThanOrEqual(0.68);
    const paper = createWashiPaperTexture(16);
    const finish = new WoodblockFinishEffect(paper);
    const lit = new THREE.Color(SUYARI_CREAM.lit).convertLinearToSRGB();
    expect((finish.uniforms.get("uBandLit")!.value as THREE.Vector3).x).toBeCloseTo(lit.r, 6);
    expect(finish.uniforms.has("uBandGold")).toBe(false);
    expect(finish.getFragmentShader()).toContain("band * 0.82");
    expect(finish.getFragmentShader()).not.toContain("0.92");
    finish.dispose(); paper.dispose();
  });

  it("the aizuri-e storm sky: tiered decks, mist horizon, needles; the veil rides the card only under a storm", () => {
    expect([...STORM_TIERS]).toEqual([...STORM_TIERS].sort((a, b) => a - b));
    expect(WOODBLOCK_SKY_FRAG).toContain("wbStormSky(");
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/gl_FragCoord/);
    expect(WB_STORM_SKY_GLSL).not.toMatch(/gl_FragCoord|vNdc/);
    expect(WB_STORM_SKY_GLSL).toContain(RAIN_NEEDLES.rain.toFixed(2));
    expect(WOODBLOCK_STORM_VEIL_FRAG).toContain("wbAizuri(");
    expect(stormSkyCover(0)).toBe(0);
    expect(stormSkyCover(1)).toBe(1);
    const card = { uCam: { value: new THREE.Vector3() }, uFwdAzV: { value: 0 }, uR: { value: 1500 }, uSpan: { value: 0.5 }, uYBot: { value: -3 }, uYTop: { value: 100 } };
    const geo = new THREE.PlaneGeometry(1, 1, 4, 1);
    const veil = new WoodblockStormVeil(geo, card, { value: new THREE.Color(0.5, 0.55, 0.6) });
    expect(veil.mesh.renderOrder).toBeGreaterThan(50);
    expect(veil.material.depthWrite).toBe(false);
    expect(veil.material.userData.wbMrt).toBeUndefined();   // a single-output overlay, drawn after the card
    expect(veil.material.uniforms.uR).toBe(card.uR);
    veil.update({ storm: 0, rain: 0, lightning: 0, flashAz: 0, time: 0 }, true);
    expect(veil.mesh.visible).toBe(false);
    veil.update({ storm: 0.9, rain: 0.6, lightning: 0, flashAz: 0, time: 1 }, true);
    expect(veil.mesh.visible).toBe(true);
    veil.update({ storm: 0.9, rain: 0.6, lightning: 0, flashAz: 0, time: 1 }, false);
    expect(veil.mesh.visible).toBe(false);
    veil.dispose(); geo.dispose();
    expect(WOODBLOCK_MOON_EAST_DEG).toBe(18);
  });

  it("keeps the painted moon 18° east of the Pharos lantern, inside the card", () => {
    // Passage: lantern just west of centre, the moon's station kisses it → 18° east of the lantern
    expect(moonStationClearOfLantern(-2.8, -5.5, 30)).toBeCloseTo(12.5, 6);
    // a station already clear of the lantern (Waterline over the channel) is kept
    expect(moonStationClearOfLantern(-2.8, -24, 30)).toBe(-2.8);
    expect(moonStationClearOfLantern(-2.8, 21, 30)).toBe(-2.8);
    // lantern outside the frame → untouched
    expect(moonStationClearOfLantern(-2.8, -40, 30)).toBe(-2.8);
    // narrow kakemono: as far east as the card allows if it still clears half the offset…
    const narrow = moonStationClearOfLantern(-2.8, 0, 14);
    expect(narrow).toBeCloseTo(14 - 2.6, 6);
    expect(narrow).toBeGreaterThanOrEqual(WOODBLOCK_MOON_EAST_DEG / 2);
    // …else west of the lantern, still inside the card
    const west = moonStationClearOfLantern(-2.8, 6, 14);
    expect(west).toBeLessThanOrEqual(6 - WOODBLOCK_MOON_EAST_DEG / 2);
    expect(west).toBeGreaterThanOrEqual(-(14 - 2.6));
  });
});

describe("Phase 4 night mastery (Law 4) and the retired airbrush", () => {
  it("sinks night stone to the deep velvet value and keeps the storm grade", () => {
    expect(WB_NIGHT_VALUE).toBeCloseTo(0.29, 5);
    expect(woodblockValue(0)).toBe(1);
    expect(woodblockValue(1)).toBeCloseTo(0.29, 5);
    expect(woodblockValue(0, 1)).toBeCloseTo(0.68, 5);
    expect(WOODBLOCK_MOODS.night.sunPlaneTint).toBe("#5c7c94");
  });

  it("caps an emissive pixel's whole print (housing + glass) on its rung, and warms evening ashlar only after noon", () => {
    expect(WOODBLOCK_FRAG).toContain("min(1.0, uWbEmissiveCap * uWbLadderRef / max(wbLuma(col), 1e-4))");
    expect(WB_DUSK_PARCHMENT).toBe("#e8d8b8");
    expect(duskParchment({ night: 0, sunY: 0.3, hour: 9 })).toBe(0);
    expect(duskParchment({ night: 1, sunY: 0.3, hour: 19 })).toBe(0);
    expect(duskParchment({ night: 0, sunY: 0.95, hour: 13 })).toBe(0);
    expect(duskParchment({ night: 0, sunY: 0.4, hour: 17.5 })).toBe(1);
  });

  it("dims the waterfalls at night and under storm", () => {
    expect(waterfallValue(0, 0)).toBe(1);
    expect(waterfallValue(1, 0)).toBeCloseTo(WATERFALL_NIGHT_VALUE, 5);
    expect(WATERFALL_NIGHT_VALUE).toBeCloseTo(0.34, 5);
    expect(waterfallValue(0, 1)).toBeLessThan(0.7);
  });

  it("keeps the Pharos smoke at or under the 0.20 rung by night", () => {
    expect(WB_SMOKE_CAP.night).toBeLessThanOrEqual(0.2);
    expect(smokeCap(1)).toBeLessThanOrEqual(0.2);
    expect(smokeCap(0)).toBe(WB_SMOKE_CAP.day);
  });

  it("lowers the first storm-sky tier and lifts the Milky Way off the Waterline masthead", () => {
    expect(STORM_TIERS[0]).toBeLessThan(0.026);
    // Waterline (az -19.8°, pitched up 15.3°, 46° fov, 16:10): the core crosses the upper-right corner; the hero
    // masthead top (frame px ~1480,600 → az 10.5°, el 9°) stays two core widths off it, the frame centre a halo off
    const deg = Math.PI / 180;
    expect(Math.abs(starBandOffsetDeg(skyDir(9.8 * deg, 26.3 * deg)))).toBeLessThan(STAR_BAND.coreDeg);
    expect(Math.abs(starBandOffsetDeg(skyDir(10.5 * deg, 9 * deg)))).toBeGreaterThanOrEqual(2 * STAR_BAND.coreDeg);
    expect(Math.abs(starBandOffsetDeg(skyDir(-19.8 * deg, 15.3 * deg)))).toBeGreaterThanOrEqual(2 * STAR_BAND.haloDeg);
  });

  it("feathers the suyari-gasumi into three stepped tiers whose coverage sums to the full band", () => {
    expect(SUYARI_FEATHER).toBeLessThanOrEqual(0.006);
    expect(SUYARI_TIERS).toHaveLength(3);
    expect([...SUYARI_TIERS]).toEqual([...SUYARI_TIERS].sort((a, b) => b - a));
    expect(SUYARI_TIER_STEPS.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
  });

  it("boosts the Waterline / Passage sail reflections ×1.6–1.8 and fades the boost toward the Atlas", () => {
    expect(reflectionContrast(0)).toBeGreaterThanOrEqual(1.6);
    expect(reflectionContrast(0)).toBeLessThanOrEqual(1.8);
    expect(reflectionContrast(1)).toBe(1);
    expect(reflectionOpacity(0, 0)).toBeLessThanOrEqual(REFLECTION_MAX_ALPHA);
    expect(reflectionOpacity(1, 0)).toBe(0);
  });
});
