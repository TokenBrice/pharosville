/**
 * Native Woodblock Renderer v1 (v3 archipelago) contracts: GLSL3 program assembly and MRT outputs, the One Scarlet
 * firewall across the livery book, the MRT / tier-fallback layout, softclip and washi, the sail-reflection matrix
 * math, the world-azimuth sky projection and the twin sanctuary peak, the woodblock sea, moods and waterfalls.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import {
  atlasMixFor, aizuri, createWoodblockSurface, OBJECT_ID_FIRST, OBJECT_ID_LAST, octDecode, octEncode, packInkFlags, unpackInkFlags,
  WB_DUSK_TOP_BOUNCE, WB_LANTERN_HONEY, WB_LANTERN_HONEY_PULL, WB_RAMP, WB_TONE_GLSL, WOODBLOCK_BANDS, WOODBLOCK_FRAG, WOODBLOCK_KINDS, WOODBLOCK_OBJECT_IDS, WOODBLOCK_PROGRAMS, woodblockAtlasMix,
  woodblockBand, woodblockGlobals, woodblockObjectId,
} from "./shaders/woodblock";
import {
  aizuriSatFor, aizuriSatForWeather, blendMood, classifyWoodblockMesh, devDewsBand, DUSK_KEY_HOURS, duskKeyShare, emissiveRoleOf, moodWeights,
  WoodblockMaterials,
} from "./woodblock-materials";
import { HarbourMaterials } from "./materials";
import { DEWS_AIZURI_SAT, hexToHsl, inWarmHueGuard, isAlarmScarlet, PEG_CLOTH_PALETTE, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "./woodblock-palette";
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
import { waterfallFrame, waterfallRibbonGeometry, Waterfalls, WATERFALL_SEGMENTS } from "./waterfalls";
import { archipelagoHandoff, ArchipelagoSystem, isArchipelagoLayout, SHOALS_DEFAULT, shoalsDisc } from "./archipelago-system";
import { archMistFrame, archMistPresence, kasumiAlpha, KIGO_MIST, KIGO_PIGMENTS, kigoSites } from "../life/kigo-drift";
import type { HarbourLayout, WaterfallAnchorV3 } from "../layout/types";
import type { EngineContext } from "../engine/types";
import { duskParchment, WB_NIGHT_VALUE, woodblockValue } from "./woodblock-materials";
import { WB_DUSK_PARCHMENT } from "./shaders/woodblock";
import { waterfallValue, WATERFALL_NIGHT_VALUE, WATERFALL_RIBBON_FRAG } from "./waterfalls";
import { STAR_BAND, skyDir, starBandOffsetDeg } from "../sky/woodblock-sky";
import {
  KEYLINE_PX, SUYARI_CORNER, SUYARI_FEATHER_PX, SUYARI_TIER_STEPS, SUYARI_TIERS, WASHI_RMS, WASHI_TIER_TOOTH, WASHI_TOOTH_NIGHT,
  WoodblockPaperEffect,
} from "../engine/woodblock-post";
import {
  KIT_PATTERNS, WB_CARVE, WB_CARVE_GLSL, WB_CAUSTIC, WB_CREST_IVORY, WB_SOFFIT_GOLD, WB_SOFFIT_LANTERN, WB_SOFFIT_TURQUOISE, WB_TIDE_INDIGO,
  woodblockDefines,
} from "./shaders/woodblock";
import { DUSK_PARCHMENT_TOP, LOW_SUN_TOP, recoverPatternIds, WB_PATTERN_ATTR, woodblockShadowTaps } from "./woodblock-materials";
import { AIZURI_EASE_S, easeAizuriSat } from "./woodblock-materials";
import {
  EMISSIVE_CAPS, EMISSIVE_ROLES, emissiveAfterHaze, pastelCap, WB_DECOR_RUNG, WB_DUSK_BLOSSOM_SAT, WB_FINISHED_BEACON, WB_LIVED_RUNG, WB_POOL_AMBER,
  WB_WINDOW_PANE, WB_WINDOW_TINT, WB_WINDOW_TINT_FLOOR, windowPane, windowPaneHash, WOODBLOCK_VERT,
} from "./shaders/woodblock";
import { KEYLINE_CREASE, WASHI_CHAIN_GAIN, WASHI_MOD_MAX, WASHI_OCTAVES, WASHI_POOL } from "../engine/woodblock-post";
import {
  detailForQuality, paleNightCeiling, scarletGuard, terrainLambert, WB_FOLIAGE_LIGHT_CAP, WB_LIGHTNING, WB_NIGHT_PALE,
  WB_SCARLET_GUARD, WB_TERRAIN_CRAFT, WB_VEG_SEASON, WOODBLOCK_KIND_FLAGS,
} from "./shaders/woodblock";
import { reflectionContrast, reflectionOpacity, REFLECTION_MAX_ALPHA } from "../ocean/sail-reflections";
import { smokeCap, WB_SMOKE_CAP } from "../beam/fire";
import { PREPARATION_DEFINES, TIER_PREPARATION_OWNER } from "../engine/types";
import {
  groundCoverPigment, snowCapWeight, snowNightCap, snowShaderCap, WB_CLIFF, WB_EVERGREEN_SEASON, WB_GC_SEASON, WB_LAWN_YEAR, WB_MIZU_AKARI, WB_PASTEL_HUE, WB_PAVING,
  WB_GC_PIGMENTS, WB_PINE_TIERS, WB_PROXIMITY, WB_SNOW, WB_VEG_PROTO,
} from "./shaders/woodblock";
import { runupUniforms, WB_SWASH_GLSL } from "./runup";
import { lampGlow, lampRank, type LampWaveParams } from "../lights/lamp-wave";
import { STRAW } from "./ground-year";
import { WOODBLOCK_FLORA_CANOPY, WOODBLOCK_FLORA_PIGMENTS } from "./vegetation-system";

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
    const generation = mats.generation;
    expect(a.customProgramCacheKey()).not.toContain("HB_LITE");
    expect(mats.setLite(true)).toBe(true);
    expect("HB_LITE" in a.defines && "HB_LITE" in f.defines).toBe(true);
    expect(f.side).toBe(THREE.DoubleSide);
    expect(a.customProgramCacheKey()).toContain("HB_LITE");
    const version = a.version;
    const restore = mats.preparationScope(false);
    // Clone-local preparation scope: live defines/version/generation stay untouched, while the cache key targets full.
    expect("HB_LITE" in a.defines).toBe(true);
    expect(a.version).toBe(version);
    expect(mats.generation).toBe(generation);
    expect(a.customProgramCacheKey()).not.toContain("HB_LITE");
    restore();
    expect("HB_LITE" in a.defines).toBe(true);
    expect(a.customProgramCacheKey()).toContain("HB_LITE");
    expect(mats.surface("arch")).toBe(a);
    expect(mats.generation).toBe(generation);
    mats.surface("terrain");
    expect(mats.generation).toBe(generation + 1);
    mats.dispose();
  });

  it("emissive programs are capped on the night luminance ladder", () => {
    const sh = shared();
    const win = createWoodblockSurface({ kind: "emissive", shared: sh, emissive: { color: new THREE.Color(1, 0.8, 0.5), role: "window" } });
    const lan = createWoodblockSurface({ kind: "emissive", shared: sh, emissive: { color: new THREE.Color(1, 0.8, 0.5), role: "lantern" } });
    expect(win.uniforms.uWbEmissiveCap!.value).toBeLessThanOrEqual(0.35);
    expect(lan.uniforms.uWbEmissiveCap!.value).toBeLessThanOrEqual(0.25);
  });

  it("calibrates inhabited windows and civic glass against the finished beacon, on an explicit lantern flag", () => {
    // P1-12 ratio-only Law 4: the caps are ratios of the finished beacon B, printed × uWbLadderRef (= B): windows 0.32 B,
    // civic fire 0.42 B
    const B = WB_FINISHED_BEACON;
    expect(woodblockGlobals.uWbLadderRef.value).toBe(B);
    expect(EMISSIVE_CAPS[EMISSIVE_ROLES.window]).toBe(WB_LIVED_RUNG.window);
    expect(WB_LIVED_RUNG.window).toBe(0.32);
    expect(WB_LIVED_RUNG.window).toBeGreaterThan(EMISSIVE_CAPS[EMISSIVE_ROLES.lantern]);
    expect(EMISSIVE_CAPS[EMISSIVE_ROLES.civic]).toBe(WB_LIVED_RUNG.civic);
    expect(WB_LIVED_RUNG.civic).toBe(0.42);
    expect(WB_LIVED_RUNG.civic).toBeGreaterThan(WB_LIVED_RUNG.window);
    expect(WOODBLOCK_FRAG).toContain("e *= min(1.0, uWbEmissiveCap * uWbLadderRef / max(el, 1e-4));");
    // after haze and softclip the window body never prints past its rung
    for (const hazeK of [0, 0.275, 0.55]) {
      const lit = emissiveAfterHaze([6, 4, 2], [0.03, 0.035, 0.06], hazeK, WB_LIVED_RUNG.window * B);
      expect(0.2126 * lit[0] + 0.7152 * lit[1] + 0.0722 * lit[2]).toBeLessThanOrEqual(WB_LIVED_RUNG.window * B + 1e-9);
    }
    // the lamp-wave role is an explicit flag: a window cap under the old 0.251 threshold never joins the lantern wave
    const sh = shared();
    const win = createWoodblockSurface({ kind: "emissive", shared: sh, emissive: { color: new THREE.Color(1, 0.8, 0.5), role: "window" } });
    const lan = createWoodblockSurface({ kind: "emissive", shared: sh, emissive: { color: new THREE.Color(1, 0.8, 0.5), role: "lantern" } });
    const civ = createWoodblockSurface({ kind: "emissive", shared: sh, emissive: { color: new THREE.Color(1, 0.8, 0.5), role: "civic" } });
    expect([win, lan, civ].map((m) => m.uniforms.uWbIsLantern!.value)).toEqual([0, 1, 0]);
    // P3-05: a prepared pane joins the lamp wave on its own pane jitter; a plain non-pane window stays on raw uWindowGlow
    expect(WOODBLOCK_FRAG).toContain("uniform float uWbIsLantern;");
    expect(WOODBLOCK_FRAG).toContain("float pane = vWbPane.w * (1.0 - uWbIsLantern);");
    expect(WOODBLOCK_FRAG).toContain("hbLampGlow(uWindowGlow, hbLampRank(vWbWorld, pane > 0.5 ? vWbPane.z * towerPane : hbLampJitter(vWbWorld.xz)))");
    expect(WOODBLOCK_FRAG).toContain("uWbIsLantern > 0.5 || pane > 0.5 ? waveG : uWindowGlow");
    expect(WOODBLOCK_FRAG).not.toContain("uWbEmissiveCap <= 0.251");
    // a warm lamplit amber window, not the cold paper-rim cream
    const plain = createWoodblockSurface({ kind: "emissive", shared: sh });
    expect((plain.uniforms.uWbEmissive!.value as THREE.Color).getHexString()).toBe(WB_WINDOW_TINT.slice(1));
    expect(isAlarmScarlet(WB_WINDOW_TINT)).toBe(false);
    for (const m of [win, lan, civ, plain]) m.dispose();
  });

  it("packs ink flags (valid bit, gold, thin, inShadow, LUT16 weight) and octahedral normals losslessly enough", () => {
    for (const [ink, thin, gold, shd] of [
      [0, false, false, false], [1, true, true, true], [0.55, true, false, true], [0.35, false, true, false],
    ] as const) {
      const u = unpackInkFlags(packInkFlags(ink, thin, gold, shd));
      expect(u.valid).toBe(true);
      expect(u.thin).toBe(thin);
      expect(u.gold).toBe(gold);
      expect(u.inShadow).toBe(shd);
      expect(u.ink).toBe(ink);   // every authored weight is a LUT entry: exact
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
    for (const [titan, l] of Object.entries(TITAN_MINERAL_LIVERY)) {
      const w = woodblockSailDye("#c93328", "usd", { titan });
      expect([w.cloth, w.accent, w.motif]).toEqual([l.cloth, l.accent, l.motif]);
      expect(hexToHsl(l.cloth).l, titan).toBeLessThanOrEqual(0.8);   // brand-forward cloth, not an ivory field
    }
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
            // the secondary brand colour is firewalled too (the trim texel 5 rgb)
            const w2 = woodblockSailDye("#2775ca", fam, { secondary: hex });
            expect(isAlarmScarlet(w2.accent) || isAlarmScarlet(hexOf(w2.ext!.slice(0, 3) as [number, number, number])), `secondary ${fam} ${hex}`).toBe(false);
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

  it("Low clears its own target without a legacy prepass and Pass B keeps shadows enabled without autoUpdate", () => {
    const cam = new THREE.PerspectiveCamera(37, 1.5, 1, 9000);
    const scene = new THREE.Scene();
    const mrt = new WoodblockMRTPass(scene, cam);
    const input = new THREE.WebGLRenderTarget(64, 32);
    const shadowStates: boolean[] = [];
    const autoUpdateStates: boolean[] = [];
    const renderer = {
      autoClear: true, shadowMap: { enabled: true, autoUpdate: true },
      getClearColor: vi.fn((out: THREE.Color) => out.setRGB(0.1, 0.2, 0.3)), getClearAlpha: vi.fn(() => 1),
      setClearColor: vi.fn(), setRenderTarget: vi.fn(), clear: vi.fn(), render: vi.fn(),
    };
    renderer.render.mockImplementation(() => { shadowStates.push(renderer.shadowMap.enabled); autoUpdateStates.push(renderer.shadowMap.autoUpdate); });
    const mrtMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mrtMesh.material.userData.wbMrt = true;
    const overlay = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mrtMesh, overlay);

    mrt.setLite(true);
    const lowTarget = mrt.target;
    mrt.render(renderer as unknown as THREE.WebGLRenderer, input);
    expect(lowTarget.textures).toHaveLength(1);
    expect(renderer.clear).toHaveBeenCalledExactlyOnceWith(true, true, false);
    expect(renderer.render).toHaveBeenCalledTimes(2); // Low world pass + blit; no prepass draw
    expect(renderer.setRenderTarget.mock.calls[0]![0]).toBe(lowTarget);
    expect(renderer.setRenderTarget.mock.calls.at(-1)![0]).toBe(input);
    expect(shadowStates).toEqual([true, true]);
    expect(autoUpdateStates).toEqual([true, true]);
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(renderer.shadowMap.autoUpdate).toBe(true);
    expect(renderer.setClearColor).toHaveBeenLastCalledWith(expect.any(THREE.Color), 1);

    renderer.clear.mockClear(); renderer.render.mockClear(); renderer.setRenderTarget.mockClear(); renderer.setClearColor.mockClear();
    shadowStates.length = 0; autoUpdateStates.length = 0;
    mrt.setLite(false);
    mrt.render(renderer as unknown as THREE.WebGLRenderer, input);
    expect(renderer.render).toHaveBeenCalledTimes(3); // Pass A + blit + Pass B overlay
    expect(shadowStates).toEqual([true, true, true]);
    expect(autoUpdateStates).toEqual([true, true, false]); // Pass B can never start a shadow-map render
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(renderer.shadowMap.autoUpdate).toBe(true);
    expect(mrtMesh.visible).toBe(true); expect(overlay.visible).toBe(true);

    // the saved setting is restored both ways: a SunRig-owned false stays false
    autoUpdateStates.length = 0; renderer.shadowMap.autoUpdate = false;
    mrt.render(renderer as unknown as THREE.WebGLRenderer, input);
    expect(autoUpdateStates).toEqual([false, false, false]);
    expect(renderer.shadowMap.autoUpdate).toBe(false);
    mrt.dispose(); input.dispose();
  });

  it("caches the MRT/overlay partition and re-partitions on scene mutation or SunRig overlay visibility flips", () => {
    const cam = new THREE.PerspectiveCamera(37, 1.5, 1, 9000);
    const scene = new THREE.Scene();
    const pass = new WoodblockMRTPass(scene, cam);
    const input = new THREE.WebGLRenderTarget(64, 32);
    const mrtMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mrtMesh.material.userData.wbMrt = true;
    const overlay = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mrtMesh, overlay);
    const frames: Array<{ mrtVisible: boolean; overlayVisible: boolean }> = [];
    const renderer = {
      autoClear: true, shadowMap: { enabled: true, autoUpdate: true },
      getClearColor: vi.fn((out: THREE.Color) => out.setRGB(0, 0, 0)), getClearAlpha: vi.fn(() => 1),
      setClearColor: vi.fn(), setRenderTarget: vi.fn(), clear: vi.fn(),
      render: vi.fn((s: THREE.Scene) => {
        if (s !== scene) return;
        s.onBeforeRender(renderer as unknown as THREE.WebGLRenderer, s, {} as THREE.Camera, {} as never, {} as never, {} as never);
        frames.push({ mrtVisible: mrtMesh.visible, overlayVisible: overlay.visible });
      }),
    };
    const stats = pass as unknown as { structureRebuilds: number };
    pass.render(renderer as unknown as THREE.WebGLRenderer, input);
    expect(stats.structureRebuilds).toBe(1);
    expect(frames).toEqual([
      { mrtVisible: true, overlayVisible: false },
      { mrtVisible: false, overlayVisible: true },
    ]);
    expect(mrtMesh.visible).toBe(true);
    expect(overlay.visible).toBe(true);

    // Steady frame: no structure rebuild, same Pass A/B visibility split.
    frames.length = 0;
    pass.render(renderer as unknown as THREE.WebGLRenderer, input);
    expect(stats.structureRebuilds).toBe(1);
    expect(frames).toEqual([
      { mrtVisible: true, overlayVisible: false },
      { mrtVisible: false, overlayVisible: true },
    ]);

    // Visibility-only toggle needs no structure rebuild and keeps invisible overlays hidden.
    overlay.visible = false;
    frames.length = 0;
    pass.render(renderer as unknown as THREE.WebGLRenderer, input);
    expect(stats.structureRebuilds).toBe(1);
    expect(frames).toEqual([{ mrtVisible: true, overlayVisible: false }]);
    expect(overlay.visible).toBe(false);

    // SunRig.finalize flipping an overlay visible inside scene.onBeforeRender is caught and deferred to Pass B.
    let flips = 0;
    const before = scene.onBeforeRender;
    scene.onBeforeRender = (...args: Parameters<THREE.Object3D["onBeforeRender"]>) => {
      before.apply(scene, args);
      if (flips === 0) overlay.visible = true;
      flips++;
    };
    frames.length = 0;
    pass.render(renderer as unknown as THREE.WebGLRenderer, input);
    scene.onBeforeRender = before;
    expect(flips).toBe(2); // Pass A handler + Pass B's restored original callback
    expect(stats.structureRebuilds).toBe(1);
    expect(frames).toEqual([
      { mrtVisible: true, overlayVisible: false },
      { mrtVisible: false, overlayVisible: true },
    ]);

    // Structural mutations invalidate the cached candidate list.
    const extra = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(extra);
    frames.length = 0;
    pass.render(renderer as unknown as THREE.WebGLRenderer, input);
    expect(stats.structureRebuilds).toBe(2);
    expect(frames).toEqual([
      { mrtVisible: true, overlayVisible: false },
      { mrtVisible: false, overlayVisible: true },
    ]);
    scene.remove(extra);
    pass.render(renderer as unknown as THREE.WebGLRenderer, input);
    expect(stats.structureRebuilds).toBe(3);

    // Material flag changes reclassify immediately without rebuilding the structure cache.
    overlay.visible = true;
    overlay.material.userData.wbMrt = true;
    frames.length = 0;
    pass.render(renderer as unknown as THREE.WebGLRenderer, input);
    expect(stats.structureRebuilds).toBe(3);
    expect(frames).toEqual([{ mrtVisible: true, overlayVisible: true }]);
    pass.dispose(); input.dispose();
  });

  it("apply unregisters legacy StaticDepth contributors and preserves explicit castShadow opt-outs", () => {
    const uniforms = createWorldUniforms();
    const harbour = new HarbourMaterials(uniforms), mats = new WoodblockMaterials(uniforms);
    const kit = harbour.kit(), root = new THREE.Group();
    const mesh = (name: string) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), kit);
      m.name = name; return m;
    };
    const tower = mesh("tower"), frame = mesh("mirror_frame"), lamp = mesh("lantern_lamp");
    tower.castShadow = true; frame.castShadow = false; lamp.castShadow = true;
    root.add(tower, frame, lamp);
    for (const m of [tower, frame, lamp]) harbour.staticDepth.add(m);
    expect(harbour.staticDepth.scene.children).toHaveLength(3);
    expect(mats.apply(root, { preserveCastShadow: true })).toBe(3);
    expect(harbour.staticDepth.scene.children).toHaveLength(0);
    expect(tower.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(tower.castShadow).toBe(true);
    expect(frame.castShadow).toBe(false);
    expect(lamp.castShadow).toBe(false); // emissive never casts, even when it was explicitly true
    // without preserveCastShadow the legacy default still assigns arch casters unconditionally
    const plain = mesh("plain"); plain.castShadow = false;
    mats.apply(plain);
    expect(plain.castShadow).toBe(true);
    mats.dispose(); harbour.dispose();
  });

  it("finish and paper uniforms: screen-locked 512² RG8 washi, Atlas mix shared, tooth per tier on the paper", () => {
    const paper = createWashiPaperTexture();
    const finish = new WoodblockFinishEffect(paper);
    expect(paper.image.width).toBe(WASHI_SIZE);
    expect(paper.format).toBe(THREE.RGFormat);
    expect(finish.uniforms.get("uAtlasMix")).toBe(woodblockGlobals.uAtlasMix);
    finish.setDpr(2);
    expect(finish.uniforms.get("uDpr")!.value).toBe(2);
    expect(finish.uniforms.has("uTooth")).toBe(false);   // P1-03: the tooth prints after FXAA
    expect(finish.inputColorSpace).toBe(THREE.LinearSRGBColorSpace);   // P0-05: the softclip acts on linear light
    const paperFx = new WoodblockPaperEffect(paper);
    paperFx.setTooth(WASHI_TIER_TOOTH.low); paperFx.setDpr(2); paperFx.setNight(0.5); paperFx.setOn(false);
    expect(paperFx.uniforms.get("uPaperTooth")!.value).toBe(0.35);
    expect(paperFx.uniforms.get("uPaperDpr")!.value).toBe(2);
    expect(paperFx.uniforms.get("uPaperNight")!.value).toBe(0.5);
    expect(paperFx.on).toBe(false);
    expect(paperFx.paper).toBe(paper);
    expect(paperFx.inputColorSpace).toBe(THREE.SRGBColorSpace);   // display-referred grain
    finish.dispose(); paperFx.dispose(); paper.dispose();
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
    // strictly hue-preserving up to the D1=B beacon rolloff (m <= 1.2)
    const [r, g, b] = woodblockSoftclipRgb([1.2, 0.6, 0.3]);
    expect(r / g).toBeCloseTo(2, 6);
    expect(g / b).toBeCloseTo(2, 6);
    expect(woodblockSoftclipRgb([0.5, 0.3, 0.1])).toEqual([0.5, 0.3, 0.1]);
    // above it only the beacon's HDR core rolls toward its own white-hot max channel (never past 45 %), still below 1
    const [r2, g2, b2] = woodblockSoftclipRgb([2.4, 1.2, 0.6]);
    expect(r2 / g2).toBeLessThan(2);
    expect(r2 / g2).toBeGreaterThan(1);
    expect(g2).toBeGreaterThan(b2);
    expect(Math.max(r2, g2, b2)).toBeLessThan(1);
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
    expect(WOODBLOCK_SKY_FRAG).toMatch(/ridgeAlpha = m \* taper \* \(1\.0 - 0\.52 \* uWeather\.x\) \* horizonK/);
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

  it("ends in inland kasumi (the kigo drift's card at its foot), never sea-level foam rings", () => {
    const falls = new Waterfalls([anchor]);
    // P3-01: the fall draws no mist of its own; the kigo drift hangs one kasumi card over its foot
    expect(falls.group.children.some((o) => /mist/i.test(o.name))).toBe(false);
    expect(falls.group.children.some((o) => /foam|ring|breaker/i.test(o.name))).toBe(false);
    const card = kigoSites({ islands: [], bridges: [], waterfalls: [anchor], seaLevel: 0 }).mist[0]!;
    expect([card.x, card.z]).toEqual([anchor.mistOrigin[0], anchor.mistOrigin[2]]);
    expect(card.y).toBeGreaterThan(anchor.mistOrigin[1]);
    const sheet = falls.group.children.find((o) => o.name === "waterfall-wf1") as THREE.Mesh;
    expect((sheet.material as THREE.ShaderMaterial).fragmentShader).toContain(WOODBLOCK_OBJECT_IDS.waterfall.toFixed(1));
    falls.setLite(true);
    expect(falls.materials.every((m) => "HB_LITE" in m.defines)).toBe(true);
    falls.dispose();
  });

  it("exposes clone-local tier preparation scopes and owner markers for the v3 program owners", () => {
    const mats = new WoodblockMaterials(createWorldUniforms());
    const arch = mats.surface("arch");
    const falls = new Waterfalls([anchor]);
    const dome = new WoodblockSkyDome();
    const sail = new SailReflectionSystem();
    const cam = new THREE.PerspectiveCamera(37, 1.5, 1, 9000);
    const mrt = new WoodblockMRTPass(new THREE.Scene(), cam);
    const composite = new WoodblockCompositePass(mrt, cam);
    const compositeMaterial = (composite as unknown as { fullscreenMaterial: THREE.ShaderMaterial }).fullscreenMaterial;
    const owners: Array<{ owner: { preparationScope(lite: boolean): () => void }; material: THREE.ShaderMaterial }> = [
      { owner: mats, material: arch },
      { owner: falls, material: falls.materials[0] },
      { owner: dome, material: dome.material },
      { owner: sail, material: sail.material },
      { owner: composite, material: compositeMaterial },
    ];
    for (const { owner, material } of owners) {
      const version = material.version;
      const live = "HB_LITE" in material.defines;
      for (const lite of [true, false]) {
        const restore = owner.preparationScope(lite);
        expect("HB_LITE" in material.defines).toBe(live); // live material is never mutated by a scope
        expect(material.version).toBe(version);
        const hook = (material as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES] as () => Record<string, string>;
        expect("HB_LITE" in hook()).toBe(lite);
        restore();
        expect("HB_LITE" in material.defines).toBe(live);
        expect(material.version).toBe(version);
      }
    }
    expect((dome.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER]).toBe(dome);
    expect((sail.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER]).toBe(sail);
    dome.dispose();
    sail.dispose(); falls.dispose(); mats.dispose(); mrt.dispose(); composite.dispose();
    expect((dome.mesh.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER]).toBeUndefined();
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

  it("prepareResources starts cell parsing and imports early, and init reuses the prepared scenes", async () => {
    const cellScene = new THREE.Group();
    cellScene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    const gltf = vi.fn(async (_url: string) => ({ scene: cellScene }));
    const services = new Map<string, unknown>();
    const tierScopes = new Set<{ preparationScope(lite: boolean): () => void }>();
    const scene = new THREE.Scene();
    const markerOwner = { preparationScope: vi.fn(() => () => {}) };
    const scoped = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    (scoped.userData as Record<PropertyKey, unknown>)[TIER_PREPARATION_OWNER] = markerOwner;
    scene.add(scoped);
    const ctx = {
      services, assets: { gltf }, signal: new AbortController().signal,
      uniforms: createWorldUniforms(), scene, rig: { setOcclusionBVH: vi.fn() }, tierScopes,
    } as unknown as EngineContext;
    const layout = { version: 3, archipelago: { cells: ["/cell-a.glb", "/cell-b.glb"] } } as unknown as HarbourLayout;
    services.set("layout", layout);
    const sys = new ArchipelagoSystem();
    const pending = sys.prepareResources(ctx);
    expect(gltf.mock.calls.map(([url]) => url)).toEqual(["/cell-a.glb", "/cell-b.glb"]);
    await pending;
    expect(gltf).toHaveBeenCalledTimes(2);
    await sys.init(ctx);
    expect(gltf).toHaveBeenCalledTimes(2); // init did not refetch prepared cells
    expect(archipelagoHandoff(ctx)?.root.children.length).toBeGreaterThan(0);
    expect((cellScene.children[0] as THREE.Mesh).material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(tierScopes.has(archipelagoHandoff(ctx)!.materials)).toBe(true);
    expect(tierScopes.has(markerOwner)).toBe(true);
    sys.dispose(ctx);
    expect(archipelagoHandoff(ctx)).toBeNull();
    expect(tierScopes.size).toBe(0);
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
    expect(WOODBLOCK_MOODS.dusk.sunPlaneTint).toBe("#f5c77d");
    expect(WOODBLOCK_MOODS.dusk.paperHighlight).toBe("#ffe7ab");
    expect(WOODBLOCK_MOODS.noon.sunPlaneTint).toBe("#faf0d7");
    expect(WB_RAMP.rim).toBe(0.48);
    expect(WOODBLOCK_FRAG).toContain(`uWbRim * rim * ${WB_RAMP.rim.toFixed(2)}`);
    const warm = new THREE.Color(WOODBLOCK_MOODS.dusk.sunPlaneTint), noon = new THREE.Color(WOODBLOCK_MOODS.noon.sunPlaneTint);
    expect(warm.r / warm.b).toBeGreaterThan(noon.r / noon.b);   // dusk sun planes are warmer than noon's
    for (const hex of [WOODBLOCK_TOKENS.seaDuskGold, WOODBLOCK_TOKENS.paperRim, SUYARI_CREAM.lit, SUYARI_CREAM.edge]) expect(isAlarmScarlet(hex), hex).toBe(false);
    // a low golden-hour sun prints with the dusk palette; the midday / afternoon sun (sunY > 0.45) stays crisp noon
    expect(moodWeights({ night: 0, sunY: 0.25, hour: 16.5 }).dusk).toBeGreaterThan(0.1);
    expect(moodWeights({ night: 0, sunY: 0.45, hour: 16.5 }).noon).toBeCloseTo(1, 6);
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
    // dusk broken-gold bars aligned to LOW_SUN_TOP (0.36) and masked out in Atlas; v2 untouched
    expect(OCEAN_FRAG_WOODBLOCK).toContain("uWbGoldDeep");
    expect(OCEAN_FRAG_WOODBLOCK).toMatch(/smoothstep\(0\.08, 0\.35, duskLowSun\)/);
    expect(OCEAN_FRAG_WOODBLOCK).toContain("atlasGlare");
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
    expect(OCEAN_FRAG_WOODBLOCK).toContain("wbSuhama(coastPig, pierK)");
    // the thin-land probe runs at all pitches (crosses a finger pier but not an island); v2 never probes
    expect(SUHAMA_PIER_HUSH).toBeGreaterThanOrEqual(0.75);
    expect(OCEAN_FRAG_WOODBLOCK).toContain(`(max(c0, 0.0) + ${SUHAMA_THIN_LAND_M.toFixed(1)})`);
    expect(OCEAN_FRAG_WOODBLOCK).not.toMatch(/if \(uAtlasMix > 0\.01\)/);
    expect(OCEAN_FRAG).not.toContain("thinK");
    // the storm sea dissolves into the painted horizon's mist
    expect(OCEAN_FRAG_WOODBLOCK).toContain("uHorizonDepr");
  });

  it("suyari-gasumi: crisp near-opaque cut washi (0.92) with a gold-leaf lip and an open sky notch over the sun", () => {
    expect(SUYARI_OPACITY).toBe(0.92);
    expect(SUYARI_NOTCH[0]).toBeLessThanOrEqual(0.35);
    expect(SUYARI_NOTCH[1]).toBeGreaterThanOrEqual(0.68);
    const paper = createWashiPaperTexture(16);
    const finish = new WoodblockFinishEffect(paper);
    const lit = new THREE.Color(SUYARI_CREAM.lit).convertLinearToSRGB();
    expect((finish.uniforms.get("uBandLit")!.value as THREE.Vector3).x).toBeCloseTo(lit.r, 6);
    const gold = new THREE.Color(SUYARI_CREAM.gold).convertLinearToSRGB();
    expect((finish.uniforms.get("uBandGold")!.value as THREE.Vector3).x).toBeCloseTo(gold.r, 6);
    expect(finish.getFragmentShader()).toContain("band * 0.92");
    for (const hex of Object.values(SUYARI_CREAM)) expect(isAlarmScarlet(hex), hex).toBe(false);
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
    expect(WOODBLOCK_FRAG).toContain("float room = max(uWbEmissiveCap * uWbLadderRef - wbLuma(veil), 0.0);");
    expect(WOODBLOCK_FRAG).toContain("min(1.0, room / max(wbLuma(body), 1e-4))");
    expect(WB_DUSK_PARCHMENT).toBe("#e8d8b8");
    expect(duskParchment({ night: 0, sunY: 0.3, hour: 9 })).toBe(0);
    expect(duskParchment({ night: 1, sunY: 0.3, hour: 19 })).toBe(0);
    expect(duskParchment({ night: 0, sunY: 0.95, hour: 13 })).toBe(0);
    expect(duskParchment({ night: 0, sunY: DUSK_PARCHMENT_TOP, hour: 15.5 })).toBe(0);
    expect(duskParchment({ night: 0, sunY: 0.2, hour: 17.5 })).toBe(1);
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

  it("cuts the suyari-gasumi into three crisp stepped tiers whose second tone sums to the full step", () => {
    expect(SUYARI_FEATHER_PX).toBeGreaterThanOrEqual(1.5);
    expect(SUYARI_FEATHER_PX).toBeLessThanOrEqual(2);
    expect(SUYARI_CORNER.width).toBeLessThanOrEqual(0.12);
    expect(SUYARI_CORNER.reach).toBeLessThanOrEqual(0.05);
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

describe("Wave 2 shin-hanga press surfaces", () => {
  it("prints a radiant Hiroshige noon on ONE light clock, every pigment outside One Scarlet", () => {
    expect(LOW_SUN_TOP).toBe(0.36);
    const n = WOODBLOCK_MOODS.noon;
    expect([n.skyZenith, n.skyHorizon, n.sunPlaneTint, n.coolShadow, n.inkShadow, n.seaDeep, n.seaMid])
      .toEqual(["#1f6c94", "#dfdfd6", "#faf0d7", "#1b4b63", "#0c2a3a", "#0a4466", "#148f96"]);
    for (const mood of Object.values(WOODBLOCK_MOODS)) for (const hex of Object.values(mood)) expect(isAlarmScarlet(hex), hex).toBe(false);
    for (const hex of [WB_TIDE_INDIGO, WB_CREST_IVORY, WB_SOFFIT_TURQUOISE, WB_SOFFIT_GOLD]) expect(isAlarmScarlet(hex), hex).toBe(false);
    // the shared clock stays continuous across the new low-sun top
    const a = moodWeights({ night: 0, sunY: LOW_SUN_TOP - 1e-4, hour: 17 }), b = moodWeights({ night: 0, sunY: LOW_SUN_TOP + 1e-4, hour: 17 });
    expect(Math.abs(a.noon - b.noon)).toBeLessThan(1e-3);
  });

  it("recovers the Blender kit pattern ids into _wbpattern and resets COLOR_0.a to clean AO (idempotent)", () => {
    const g = new THREE.BufferGeometry();
    const col = new Float32Array([0.9, 0.8, 0.7, KIT_PATTERNS.ashlar / 16, 0.4, 0.2, 0.1, KIT_PATTERNS.boards / 16, 0.1, 0.1, 0.1, KIT_PATTERNS.slate / 16]);
    g.setAttribute("color", new THREE.BufferAttribute(col, 4));
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));
    expect(recoverPatternIds(g)).toBe(true);
    expect([...(g.getAttribute(WB_PATTERN_ATTR).array as Float32Array)]).toEqual([KIT_PATTERNS.ashlar, KIT_PATTERNS.boards, KIT_PATTERNS.slate]);
    expect([col[3], col[7], col[11]]).toEqual([1, 1, 1]);
    expect(recoverPatternIds(g)).toBe(true);   // a shared geometry is never re-read as all-16
    expect((g.getAttribute(WB_PATTERN_ATTR).array as Float32Array)[0]).toBe(KIT_PATTERNS.ashlar);
    // the legacy apply path routes the mesh onto a pattern-carving arch program
    const mats = new WoodblockMaterials(createWorldUniforms());
    const g2 = new THREE.BufferGeometry();
    g2.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));
    g2.setAttribute("color", new THREE.BufferAttribute(new Uint8Array([200, 190, 170, 32, 200, 190, 170, 32, 200, 190, 170, 0]), 4, true));
    const mesh = Object.assign(new THREE.Mesh(g2, new THREE.MeshStandardMaterial()), { name: "pharos_tower" });
    expect(mats.apply(mesh, { legacyColors: true })).toBe(1);
    const m = mesh.material as unknown as THREE.ShaderMaterial;
    expect(m.defines.WB_PATTERN_ATTR).toBe("");
    expect([...(g2.getAttribute(WB_PATTERN_ATTR).array as Float32Array)]).toEqual([2, 2, 0]);
    expect((g2.getAttribute("color").array as Uint8Array)[3]).toBe(255);
    expect(woodblockDefines("terrain", { patternAttr: true }).WB_PATTERN_ATTR).toBeUndefined();
    mats.dispose();
  });

  it("carves fwidth-antialiased strata, ashlar, tile ribs, mokume, hatching and lights the soffits", () => {
    expect(WOODBLOCK_FRAG).not.toContain("abs(fract(h) - 0.5) * 2.0 - 0.94");   // the self-erasing strata are gone
    expect(WB_CARVE_GLSL).toContain("fwidth");
    expect(WB_CARVE.strataM).toBeGreaterThanOrEqual(3.5);
    expect(WB_CARVE.strataM).toBeLessThanOrEqual(5);
    expect(WB_CARVE.courseM).toBe(1.2);
    expect(WB_CARVE.blockVar).toBeLessThanOrEqual(0.05);
    expect(WB_CARVE.tideTop).toBe(5);
    for (const token of ["isStone", "isRoof", "isTimber", "hatch", "toe", "crestK", "soffit", "fan"]) expect(WOODBLOCK_FRAG).toContain(token);
    // hatching leaves the Atlas; soffit lantern glow is a softly capped share of the (≤ 0.25) decorative pool
    expect(WOODBLOCK_FRAG).toContain("(1.0 - uAtlasMix)");
    expect(WB_SOFFIT_LANTERN).toBeLessThanOrEqual(1);
    expect(WOODBLOCK_FRAG).toMatch(/max\(smoothstep\(0\.1, 0\.6, n\.y \+ 0\.4\), 0\.7 \* smoothstep\(0\.15, 0\.6, -n\.y\)\)/);
    // the Law 4 rung still bounds the whole emissive print, after the pools
    expect(WOODBLOCK_FRAG.indexOf("wbLanternPool(vWbWorld) * poolFace")).toBeLessThan(WOODBLOCK_FRAG.indexOf("uWbEmissiveCap * uWbLadderRef - wbLuma(veil)"));
  });

  it("filters the key shadow with a bounded receiver bias: 8 rotated Poisson taps on High, 4 elsewhere", () => {
    expect(woodblockShadowTaps("high")).toBe(8);
    expect(woodblockShadowTaps("high", true)).toBe(4);
    expect(woodblockShadowTaps("medium")).toBe(4);
    expect(woodblockShadowTaps(undefined)).toBe(4);
    expect(WOODBLOCK_FRAG).toContain("uWbShadowK");
    expect(WOODBLOCK_FRAG).toMatch(/clamp\(max\(uWbShadowK\.x, 0\.02\) \* \(1\.2 \+ 1\.8 \* slope\), 0\.1, 0\.6\)/);
    expect(WOODBLOCK_FRAG.match(/texture\(uWbShadow, vec3\(c\.xy \+ R \*/g)).toHaveLength(8);
    expect(shared().uWbShadowK).toBeDefined();
  });

  it("presses a variable-weight keyblock (0.6–2.2 px) and a silky 2 % RMS washi tooth (P1-03)", () => {
    expect(KEYLINE_PX.min).toBeGreaterThanOrEqual(0.6);
    expect(KEYLINE_PX.max).toBe(2.2);
    expect(WASHI_RMS).toBe(0.02);
    expect([WASHI_TIER_TOOTH.high, WASHI_TIER_TOOTH.medium, WASHI_TIER_TOOTH.low]).toEqual([1, 0.7, 0.35]);
    expect(WASHI_TOOTH_NIGHT).toBeCloseTo(0.35, 6);
    const cam = new THREE.PerspectiveCamera();
    const mrt = new WoodblockMRTPass(new THREE.Scene(), cam);
    const composite = new WoodblockCompositePass(mrt, cam);
    const frag = (composite as unknown as { fullscreenMaterial: THREE.ShaderMaterial }).fullscreenMaterial.fragmentShader;
    expect(frag).toContain("uUpView");
    expect(frag).toContain("(1.0 - thin2) * (1.0 - thin)");   // thin rigging never swells
    cam.lookAt(0, 0, -1); cam.updateMatrixWorld();
    composite.sync(new THREE.Vector3(0, 1, 0), 0, 0, 0);
    expect((composite.uniforms.uUpView!.value as THREE.Vector3).y).toBeCloseTo(1, 5);
    mrt.dispose(); composite.dispose();
  });
});

describe("Wave 2 remediation: Law 4 finished calibration, silky washi, fractional keyblock ring, carving, dusk blossom, aizuri easing", () => {
  const lum = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

  it("prints the lantern housing at <= 0.25 × the finished beacon after haze and softclip; coffers stay gently lit", () => {
    const lantern = EMISSIVE_CAPS[EMISSIVE_ROLES.lantern];
    expect(lantern).toBe(WB_DECOR_RUNG.housing);
    // P1-12 MaxEquation split: the glass prints on 0.21 B, the MAX-blended wick core (<= 3 px) rises to 0.28 B over it,
    // the lamp's footprint stays under 0.235 B (the two never add)
    expect(WB_DECOR_RUNG.housing).toBeLessThan(WB_DECOR_RUNG.finished);
    expect(WB_DECOR_RUNG.finished).toBeLessThan(WB_DECOR_RUNG.wick);
    expect(WB_DECOR_RUNG.wick).toBeLessThan(WB_LIVED_RUNG.window);
    expect(WB_DECOR_RUNG.finished).toBeLessThanOrEqual(0.25);
    for (const hazeK of [0, 0.1375, 0.275, 0.55]) {
      const lit = emissiveAfterHaze([6, 4, 2], [0.03, 0.035, 0.06], hazeK, lantern * WB_FINISHED_BEACON);
      expect(lum(woodblockSoftclipRgb(lit))).toBeLessThanOrEqual(0.25 * WB_FINISHED_BEACON);
      expect(lum(woodblockSoftclipRgb(lit))).toBeLessThanOrEqual(WB_DECOR_RUNG.housing * WB_FINISHED_BEACON + 1e-9);
    }
    // the clamp runs after the haze (and after the lantern pool), on the lamp's own body only
    const frag = WOODBLOCK_FRAG;
    expect(frag.indexOf("col = mix(col, hazeCol, hazeK);")).toBeGreaterThan(0);
    expect(frag.indexOf("vec3 hazeCol")).toBeLessThan(frag.indexOf("uWbEmissiveCap * uWbLadderRef - wbLuma(veil)"));
    expect(frag).not.toContain("min(1.0, uWbEmissiveCap * uWbLadderRef / max(wbLuma(col), 1e-4))");
    // arch-lamp coffers: their own pool, the shared lantern-pool ceiling (0.25 × 0.55 × 0.7 steps) × the soffit share
    expect(frag).toContain("texture(uWbArchPool, clamp(qa, 0.0, 1.0))");
    const poolMax = 0.7 * 0.55 * 0.25;
    expect(poolMax * WB_SOFFIT_LANTERN).toBeGreaterThan(0.06);
    expect(poolMax * WB_SOFFIT_LANTERN + 0.06).toBeLessThanOrEqual(0.13);
  });

  it("bakes silky kōzo washi: no coarse octave, faint chains, both channels centred on 0.5, paper bounded to ±5 %", () => {
    expect(Math.min(...WASHI_OCTAVES.map(([cells]) => cells))).toBeGreaterThanOrEqual(32);
    expect(WASHI_OCTAVES.reduce((a, [, w]) => a + w, 0)).toBeCloseTo(1, 9);
    expect(WASHI_CHAIN_GAIN).toBeLessThanOrEqual(0.12);
    const n = 512, px = bakeWashiPaper(n);
    for (const ch of [0, 1]) {
      let sum = 0;
      for (let i = 0; i < n * n; i++) sum += px[i * 2 + ch]!;
      expect(Math.abs(sum / (n * n) - 127.5)).toBeLessThan(1);
    }
    // 32 px blocks: no camouflage blotches (the old 16-cell octave swung their means ~68/255 peak to peak)
    const B = 32, means: number[] = [];
    for (let by = 0; by < n / B; by++) for (let bx = 0; bx < n / B; bx++) {
      let t = 0;
      for (let y = 0; y < B; y++) for (let x = 0; x < B; x++) t += px[((by * B + y) * n + bx * B + x) * 2]!;
      means.push(t / (B * B));
    }
    expect(Math.max(...means) - Math.min(...means)).toBeLessThan(36);
    expect(WASHI_POOL).toBeLessThanOrEqual(0.012);
    expect(WASHI_MOD_MAX).toBeGreaterThanOrEqual(0.04);
    expect(WASHI_MOD_MAX).toBeLessThanOrEqual(0.06);
    const paperFx = new WoodblockPaperEffect(createWashiPaperTexture(16));
    expect(paperFx.getFragmentShader()).toContain(`clamp(paperMod, -${WASHI_MOD_MAX.toFixed(4)}, ${WASHI_MOD_MAX.toFixed(4)})`);
    paperFx.paper.dispose(); paperFx.dispose();
  });

  it("gives a swollen keyblock its fractional third pixel without ever boxing rigging", () => {
    const cam = new THREE.PerspectiveCamera();
    const mrt = new WoodblockMRTPass(new THREE.Scene(), cam);
    const composite = new WoodblockCompositePass(mrt, cam);
    const frag = (composite as unknown as { fullscreenMaterial: THREE.ShaderMaterial }).fullscreenMaterial.fragmentShader;
    expect(frag).toContain("pk + ivec2(3, 0)");   // P1-10: the keyblock's own (kentō-slipped) fetch position
    expect(frag).toContain("clamp(weight - 2.0, 0.0, 1.0) * (1.0 - thin3) * (1.0 - thin2) * (1.0 - thin)");
    expect(frag).toContain("if (weight > 2.0 && thin < 0.5)");
    mrt.dispose(); composite.dispose();
  });

  it("antialiases staggered courses on their continuous coordinate and fades mokume to its mean", () => {
    expect(WB_CARVE_GLSL).toContain("float wbSeamW(float x, float fw, float w)");
    expect(WOODBLOCK_FRAG).toContain("wbSeamW(colm, colFw, 0.016)");
    expect(WOODBLOCK_FRAG).toContain(`float colFw = mix(fuFw, tuFw, planar) / ${WB_CARVE.blockM.toFixed(4).replace(/0+$/, "")}`);
    expect(WOODBLOCK_FRAG).not.toContain("fwidth(colm)");
    expect(WOODBLOCK_FRAG).toContain("wbSeamW(ju + wbHash12(vec2(floor(sh), 3.7)), fwidth(ju), 0.035)");
    expect(WOODBLOCK_FRAG).toContain("float gvFw = mix(fwidth(gvF), fwidth(gvT), planar);");
    expect(WOODBLOCK_FRAG).toContain("float grain = 0.5 * sin(6.2831853 * gv) * wbCarveFade(gvFw);");
    // first-order only: planar is itself fwidth-derived (fwidth(n) / fwidth(wp)), so nothing blended by it is ever
    // differentiated again: the raw face and tangent coordinates take their own fwidth and the WIDTHS blend
    expect(WOODBLOCK_FRAG).toContain("float fuFw = fwidth(fuv.x), tuFw = fwidth(tU);");
    for (const nested of ["fwidth(colu)", "fwidth(gv)", "fwidth(auv", "fwidth(planar", "fwidth(row"]) expect(WOODBLOCK_FRAG, nested).not.toContain(nested);
    for (const raw of ["gvF", "gvT"]) expect(WOODBLOCK_FRAG.match(new RegExp(`float ${raw} = [^;]*;`))![0]).not.toContain("auv.x");
    expect(WOODBLOCK_FRAG).not.toContain("(grain - 0.5)");
  });

  it("keeps golden-dusk almond blossom pastel peach (HSL S < 0.5, never alarm scarlet)", () => {
    expect(WB_DUSK_BLOSSOM_SAT).toBeLessThan(0.5);
    expect(WOODBLOCK_FRAG).toContain("col = wbPastelCap(col, smoothstep(0.02, 0.2, max(duskBounce, uWbDusk * clearSky)));");
    const hex = (c: readonly number[]) => `#${new THREE.Color(c[0], c[1], c[2]).getHexString()}`;
    // blossom pink pushed by a warm dusk sun plane, from pale petals to the hottest bounce
    for (const c of [[0.9, 0.35, 0.3], [0.8, 0.2, 0.12], [0.6, 0.12, 0.08], [0.35, 0.06, 0.05], [0.95, 0.55, 0.45], [0.25, 0.08, 0.1]] as [number, number, number][]) {
      const out = pastelCap(c);
      const hsl = hexToHsl(hex(out));
      expect(hsl.s).toBeLessThan(0.5);
      expect(isAlarmScarlet(hex(out))).toBe(false);
    }
    // greens and already-pastel petals pass untouched
    for (const c of [[0.1, 0.3, 0.1], [0.8, 0.6, 0.55]] as [number, number, number][]) pastelCap(c).forEach((v, i) => expect(v).toBeCloseTo(c[i]!, 9));
  });

  it("eases the DEWS aizuri-e saturation (~1.5 s) instead of snapping, and snaps on the first frame and reduced motion", () => {
    expect(AIZURI_EASE_S).toBeCloseTo(1.5, 9);
    expect(easeAizuriSat(NaN, 0.3, 0.016)).toBe(0.3);
    expect(easeAizuriSat(0.45, 0.3, 0)).toBe(0.3);
    expect(easeAizuriSat(0.45, 0.3, 0.016, true)).toBe(0.3);
    const saved = woodblockGlobals.uAizuriSat.value;
    const weather = { band: "CALM" as string };
    const ctx = {
      uniforms: createWorldUniforms(), timeOfDay: { hour: 12 },
      services: new Map<string, unknown>([["weather", weather], ["motion", { reduced: false }]]),
    } as unknown as EngineContext;
    const mats = new WoodblockMaterials(ctx.uniforms);
    try {
      mats.update(ctx);
      const calm = woodblockGlobals.uAizuriSat.value;
      expect(calm).toBe(aizuriSatFor("CALM"));
      weather.band = "DANGER";
      const danger = aizuriSatFor("DANGER");
      expect(danger).toBeLessThan(calm);
      const trace: number[] = [];
      for (let i = 0; i < 90; i++) { ctx.uniforms.uTime.value += 1 / 60; mats.update(ctx); trace.push(woodblockGlobals.uAizuriSat.value); }
      // no frame jumps more than a sliver of the step, the path is monotone, and 1.5 s covers ~63 %
      expect(Math.abs(trace[0]! - calm)).toBeLessThan(0.02 * (calm - danger) + 1e-9);
      for (let i = 1; i < trace.length; i++) expect(trace[i]!).toBeLessThanOrEqual(trace[i - 1]!);
      expect((calm - trace[89]!) / (calm - danger)).toBeCloseTo(1 - Math.exp(-1.5 / AIZURI_EASE_S), 2);
      for (let i = 0; i < 900; i++) { ctx.uniforms.uTime.value += 1 / 60; mats.update(ctx); }
      expect(woodblockGlobals.uAizuriSat.value).toBeCloseTo(danger, 4);
      // recovery eases back the same way; an explicit dt is honoured
      weather.band = "CALM";
      mats.update(ctx, 0.75);
      const mid = woodblockGlobals.uAizuriSat.value;
      expect(mid).toBeGreaterThan(danger);
      expect(mid).toBeLessThan(calm);
      // reduced motion snaps
      (ctx.services as Map<string, unknown>).set("motion", { reduced: true });
      mats.update(ctx, 0.016);
      expect(woodblockGlobals.uAizuriSat.value).toBe(calm);
    } finally {
      mats.dispose();
      woodblockGlobals.uAizuriSat.value = saved;
    }
  });
});

describe("Waterline soffit caustics and the arch sea-mist (Wave 3)", () => {
  it("dances crisp, texture-free caustics on soffits and the lower piers by clear day only", () => {
    expect(WB_CARVE_GLSL).toContain("vec2 wbCaustic(vec2 p, float t)");
    expect(WB_CARVE_GLSL).toMatch(/wbCaustic[\s\S]*fwidth\(s\)/);
    expect(WOODBLOCK_FRAG).toContain("wbCaustic(");
    // gated on the day share (0 at full night: Law 4), the clear sky and the Atlas, in a uniform branch
    expect(WOODBLOCK_FRAG).toContain("float causticK = max(softC, wallC) * dayK * clearSky * (1.0 - uAtlasMix);");
    expect(WOODBLOCK_FRAG).toContain("if (dayK * clearSky * (1.0 - uAtlasMix) > 0.002)");
    expect(WOODBLOCK_FRAG).toContain("float dayK = (1.0 - uNight) *");
    const caustic = WB_CARVE_GLSL.slice(WB_CARVE_GLSL.indexOf("vec2 wbCaustic"));
    expect(caustic.slice(0, caustic.indexOf("\n}\n"))).not.toMatch(/texture/);
    // delicate splash-zone filaments: a fine pitch and a hairline width, hugging the wet piers below 14 m (soffit ribs
    // overhead still catch them), never thick stripes up the whole pier
    expect(WB_CAUSTIC.pitchM).toBeLessThanOrEqual(1.6);
    expect(WB_CAUSTIC.wallTopM).toBe(14);
    expect(WB_CAUSTIC.wallFoldM).toBeLessThanOrEqual(4.5);
    expect(WB_CAUSTIC.softHeightM).toBe(44);
    expect(WB_CAUSTIC.gain).toBeLessThanOrEqual(0.34);
    expect(WB_CAUSTIC.lineW).toBeLessThanOrEqual(0.14);
    expect(WB_CARVE_GLSL).toContain("smoothstep(0.14 - fw, 0.14 + fw, abs(s))");
    expect(WOODBLOCK_FRAG).toContain("(1.0 - smoothstep(6.0, 14.0, wp.y))");
  });

  const L = layoutJson as unknown as HarbourLayout;
  it("hangs the mist strictly inside the Heptastadion central arch span, under the Waterline's 6.5 m eye", () => {
    const bridge = L.bridges![0], span = bridge.spans[0];
    const frame = archMistFrame(bridge, L.seaLevel)!;
    expect(frame.top - L.seaLevel).toBe(5.5);
    expect(frame.top - L.seaLevel).toBeLessThan(6.5);
    expect(frame.halfWidth).toBeLessThanOrEqual(bridge.width / 2);
    const len = Math.hypot(bridge.b[0] - bridge.a[0], bridge.b[1] - bridge.a[1]);
    const along = ((frame.center[0] - bridge.a[0]) * (bridge.b[0] - bridge.a[0]) + (frame.center[1] - bridge.a[1]) * (bridge.b[1] - bridge.a[1])) / len;
    expect(along - frame.halfLength).toBeGreaterThan(span.startM);
    expect(along + frame.halfLength).toBeLessThan(span.endM);
    // the arch underside stays far above the mist everywhere along it (no mist through the cedar)
    for (const [d, y] of span.underside) if (Math.abs(d - along) <= frame.halfLength) expect(y).toBeGreaterThan(frame.top + 10);
    expect(archMistFrame(L.bridges![1])).toBeNull();     // the koi-garden footbridge has no arch
    expect(archMistFrame(undefined)).toBeNull();
  });

  it("fades the kasumi out by the Atlas, holds Law 4 at night and stays out of the scarlet band", () => {
    expect(archMistPresence(0)).toBe(1);
    expect(archMistPresence(KIGO_MIST.atlasOff)).toBe(0);
    expect(archMistPresence(0.6)).toBe(0);
    expect(kasumiAlpha(0.2, KIGO_MIST.atlasOff)).toBe(0);
    // a subtle translucent breath, never an opaque milky smudge: <= 0.24 at dawn / dusk, <= 0.10 at night
    for (let n = 0; n <= 1; n += 0.05) expect(kasumiAlpha(n, 0)).toBeLessThanOrEqual(KIGO_MIST.dayAlpha + 1e-9);
    expect(kasumiAlpha(1, 0)).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(KIGO_PIGMENTS.mistDay).toBe("#b8d4d6");
    for (const hex of [KIGO_PIGMENTS.mistDay, KIGO_PIGMENTS.mistDusk, KIGO_PIGMENTS.mistNight]) expect(isAlarmScarlet(hex), hex).toBe(false);
    // the arch card sits in the frame: inside the span, under the Waterline rail's eye
    const sites = kigoSites(L);
    const frame = archMistFrame(L.bridges![0], L.seaLevel)!;
    const arch = sites.mist[0]!;
    expect([arch.x, arch.z]).toEqual(frame.center);
    expect(arch.hw).toBe(frame.halfLength);
    expect(arch.y + arch.hh).toBeLessThanOrEqual(frame.top);
    expect(sites.mist.length).toBeLessThanOrEqual(KIGO_MIST.cards);
  });

  it("classifies static merged civic decorative lamps onto the <=25% lantern rung (Law 4)", () => {
    expect(emissiveRoleOf("civic-merged-hb_emissive hb_emissive")).toBe("lantern");
    expect(emissiveRoleOf("burn_lamps hb_emissive")).toBe("lantern");
    expect(emissiveRoleOf("mint_lamps hb_emissive")).toBe("lantern");
    expect(emissiveRoleOf("acropolis_window_emissive hb_window")).toBe("window");
    expect(emissiveRoleOf("fire_core hb_civic_glow")).toBe("civic");
    expect(emissiveRoleOf("furnace_glow hb_civic_glow")).toBe("civic");
  });
});

describe("Wave 3B: shin-hanga terrain craft and the clean keyline crease", () => {
  const terrainBlock = (src: string) => src.slice(src.indexOf("#ifdef WB_TERRAIN\n  // limestone / basalt strata"), src.indexOf("#ifdef WB_ARCH\n  // procedural architectural carving"));

  it("washes the up-facing lawns in a low-frequency bokashi (±7 % value, warm/cool drift) with a fwidth-faded dry-brush stipple", () => {
    expect(WB_TERRAIN_CRAFT.washValue).toBeCloseTo(0.07, 6);
    expect(WB_TERRAIN_CRAFT.washHue).toBeGreaterThan(0);
    expect(WB_TERRAIN_CRAFT.washHue).toBeLessThanOrEqual(0.07);
    expect(WB_TERRAIN_CRAFT.washM).toBeGreaterThanOrEqual(25); // low frequency: tens of metres per swell of the wash
    const t = terrainBlock(WOODBLOCK_FRAG);
    expect(t).toContain("float lawn = smoothstep(0.7, 0.85, n.y);");
    expect(t).toContain("albedo *= 1.0 + 0.07 * wash * lawn;");
    expect(t).toMatch(/vec3\(1\.0 \+ 0\.045 \* wash, 1\.0, 1\.0 - 0\.045 \* wash\)/);
    // the stipple is mean-preserving and fades to its mean pigment once its period spans too few pixels
    expect(t).toContain("lawn * wbCarveFade(fwidth(sq.x) + fwidth(sq.y))");
    expect(t).not.toMatch(/floor\(sq/); // no blocky hash cells on the lawn
  });

  it("darkens damp moss at terrace / boulder feet and grounds them on a firmer cool-Prussian AO ramp", () => {
    expect(WB_TERRAIN_CRAFT.mossAo).toBe(0.75);
    expect(isAlarmScarlet(WB_TERRAIN_CRAFT.moss)).toBe(false);
    const t = terrainBlock(WOODBLOCK_FRAG);
    expect(t).toContain("float damp = 1.0 - smoothstep(0.4, 0.75, clamp(vWbColor.a, 0.0, 1.0));");
    expect(WB_TERRAIN_CRAFT.aoRamp).toEqual([0.25, 0.92]);
    expect(WOODBLOCK_FRAG).toContain("smoothstep(0.25, 0.92, ao)");
    // the other kinds keep their ramp
    expect(WOODBLOCK_FRAG).toContain("col *= mix(0.62 * wbHue(uWbCoolShadow, 0.5), vec3(1.0), smoothstep(0.15, 0.85, ao));");
  });

  it("courses steep light stone into staggered hand-dressed blocks and softens the terrain wrap", () => {
    const t = terrainBlock(WOODBLOCK_FRAG);
    expect(t).toContain("float masonry = smoothstep(0.55, 0.85, 1.0 - abs(n.y)) * (1.0 - basalt)");
    expect(t).toContain(`float crow = fuv.y / ${WB_TERRAIN_CRAFT.courseM.toFixed(1)};`);
    expect(t).toContain("+ 0.5 * mod(floor(crow), 2.0)"); // staggered
    expect(t).toContain("wbSeamW(ccol, cFw, 0.02)");     // fwidth of the continuous coordinate (no tick at each joint)
    expect(WB_TERRAIN_CRAFT.wrap).toBeGreaterThan(0);
    expect(WB_TERRAIN_CRAFT.wrap).toBeLessThanOrEqual(0.2);
    expect(WOODBLOCK_FRAG).toContain("float tWrap = 0.12 * smoothstep(0.25, 0.6, 1.0 - abs(n.y));");
  });

  it("raises the normal-crease keyline to ~68° and softens interior terrain / thin creases; silhouettes and ids untouched", () => {
    expect(KEYLINE_CREASE.lo).toBeGreaterThanOrEqual(0.6);
    const deg = (Math.acos(1 - KEYLINE_CREASE.lo) * 180) / Math.PI;
    expect(deg).toBeGreaterThan(64);
    expect(deg).toBeLessThan(72);
    expect(KEYLINE_CREASE.hi).toBeGreaterThan(KEYLINE_CREASE.lo);
    // the terrain ink band holds hb_wb_terrain's packed weight and nothing else the press writes
    const packed = (ink: number) => Math.floor(ink * 31 + 0.5) / 31;
    const inBand = (ink: number) => packed(ink) >= KEYLINE_CREASE.terrainInk[0] && packed(ink) < KEYLINE_CREASE.terrainInk[1];
    expect(inBand(WOODBLOCK_KIND_FLAGS.terrain.ink)).toBe(true);
    for (const k of ["arch", "foliage", "emissive"] as const) expect(inBand(WOODBLOCK_KIND_FLAGS[k].ink)).toBe(false);
    const cam = new THREE.PerspectiveCamera();
    const composite = new WoodblockCompositePass(new WoodblockMRTPass(new THREE.Scene(), cam), cam);
    const frag = (composite as unknown as { fullscreenMaterial: THREE.ShaderMaterial }).fullscreenMaterial.fragmentShader;
    expect(frag).not.toContain("smoothstep(0.42, 0.76");
    expect(frag.match(/smoothstep\(0\.62, 0\.86, 1\.0 - dot\(nc, wbOctDecode\(r[12]\.rg\)\)\)/g)).toHaveLength(2);
    expect(frag).toContain("crease *= mix(1.0, 0.60, max(terrainInk, thin));");
    // silhouettes, object-id edges and the coping-lip depth steps keep their full ink
    expect(frag).toContain("idEdge = max(idEdge, near1 * step(0.5, abs(floor(r1.b * 255.0 + 0.5) - oid)));");
    expect(frag).toContain("max(stroke * boxing, max(crease * 0.55 * creaseFade, idEdge * 0.85))");
    composite.dispose();
  });
});

describe("Gate 3 fixes (B): noon lawns, winter, night pale ceiling, curved walls, crease band", () => {
  const terrainBlock = (src: string) => src.slice(src.indexOf("#ifdef WB_TERRAIN\n  // limestone / basalt strata"), src.indexOf("#ifdef WB_ARCH\n  // procedural architectural carving"));

  it("keeps the 12:00 flat lawns under band 3 (no chalky wrap) while the steep faces keep their soft wrap", () => {
    expect(WB_TERRAIN_CRAFT.lawnCap).toBeLessThanOrEqual(0.85);
    expect(WB_TERRAIN_CRAFT.lawnCap).toBeLessThan(WOODBLOCK_BANDS[2]);
    // a flat lawn under a noon sun (ndl → 1) never reaches the paper-highlight band
    for (const ndl of [0.8, 0.9, 0.95, 1]) {
      expect(terrainLambert(ndl, 1)).toBeLessThan(WOODBLOCK_BANDS[2]);
      expect(woodblockBand(terrainLambert(ndl, 1))).toBe(2);
    }
    // the flat lawn takes no wrap: a plain Lambert below the cap
    expect(terrainLambert(0.5, 1)).toBeCloseTo(0.5, 6);
    expect(terrainLambert(-0.05, 1)).toBe(0);
    // steep faces keep the full wrap (smooth slopes glide across the bands)
    const w = WB_TERRAIN_CRAFT.wrap;
    expect(terrainLambert(0.3, 0)).toBeCloseTo((0.3 + w) / (1 + w), 6);
    expect(terrainLambert(-0.05, 0)).toBeGreaterThan(0);
    // the GLSL twin
    expect(WOODBLOCK_FRAG).toContain("min(clamp((ndl + tWrap) / (1.0 + tWrap), 0.0, 1.0), mix(1.0, 0.84, smoothstep(0.7, 0.85, n.y)));");
  });

  it("cools winter lawns toward a muted frost-olive (green lawns only), wired to the world's uFoliage", () => {
    expect(isAlarmScarlet(WB_TERRAIN_CRAFT.winterLawn)).toBe(false);
    const hsl = hexToHsl(WB_TERRAIN_CRAFT.winterLawn);
    expect(hsl.s).toBeLessThan(0.2);   // muted
    expect(hsl.hDeg).toBeGreaterThan(60); // olive / sage, never the warm band
    expect(hsl.hDeg).toBeLessThan(140);
    expect(WB_TERRAIN_CRAFT.winterLawnMix).toBeGreaterThan(0.1);
    expect(WB_TERRAIN_CRAFT.winterLawnMix).toBeLessThanOrEqual(0.35); // subtle
    const t = terrainBlock(WOODBLOCK_FRAG);
    expect(t).toContain("float green = smoothstep(0.005, 0.04, albedo.g - max(albedo.r, albedo.b));");
    expect(t).toContain("lawn * green * uFoliage.w * 0.28");
    // P2-04: terrain and every foliage program (the base one included) declare the season once
    expect(WOODBLOCK_FRAG).toMatch(/#if defined\(WB_FOLIAGE\) \|\| defined\(WB_TERRAIN\)\n(\/\/.*\n)*uniform vec4 uFoliage;\nuniform float uSeasonPhase;/);
    expect(WOODBLOCK_FRAG.match(/uniform vec4 uFoliage;/g)).toHaveLength(1);
    // terrain programs share the world's season; a bare terrain program defaults to summer
    const u = createWorldUniforms();
    const mats = new WoodblockMaterials(u);
    const terrain = mats.surface("terrain");
    expect(terrain.uniforms.uFoliage).toBe(u.uFoliage);
    expect(mats.surface("arch").uniforms.uFoliage).toBeUndefined();
    const bare = createWoodblockSurface({ kind: "terrain", shared: {} });
    expect((bare.uniforms.uFoliage!.value as THREE.Vector4).toArray()).toEqual([0, 1, 0, 0]);
    bare.dispose();
    mats.dispose();
  });

  it("gates the strata seams off dressed ashlar and blends wbFaceUv smoothly across 45° curved walls", () => {
    const t = terrainBlock(WOODBLOCK_FRAG);
    expect(t).toContain("albedo *= 1.0 - steep * (0.2 * strata * (1.0 - masonry) + 0.14 * joint * basalt);");
    // masonry is computed before the strata use it, once
    expect(t.indexOf("float masonry =")).toBeLessThan(t.indexOf("strata * (1.0 - masonry)"));
    expect(t.match(/float masonry =/g)).toHaveLength(1);
    expect(WOODBLOCK_FRAG).toContain("float s = smoothstep(-0.12, 0.12, abs(n.x) - abs(n.z));");
    // CPU model of the blend: continuous across the 45° switch, exact single-axis picks on boxes
    const ss = (a: number, b: number, x: number) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
    const faceU = (wp: THREE.Vector3, n: THREE.Vector3) => {
      const s = ss(-0.12, 0.12, Math.abs(n.x) - Math.abs(n.z));
      return ((n.z < 0 ? 1 : -1) * wp.x) * (1 - s) + ((n.x < 0 ? -1 : 1) * wp.z) * s;
    };
    // a round tower of radius 12: sample around the 45° normal, u never jumps between neighbouring samples
    let prev = NaN;
    for (let a = 40; a <= 50; a += 0.05) {
      const r = (a * Math.PI) / 180, n = new THREE.Vector3(Math.cos(r), 0, Math.sin(r));
      const u = faceU(n.clone().multiplyScalar(12), n);
      if (Number.isFinite(prev)) expect(Math.abs(u - prev)).toBeLessThan(0.15);
      prev = u;
    }
    expect(faceU(new THREE.Vector3(3, 0, 7), new THREE.Vector3(1, 0, 0))).toBe(7);
    expect(faceU(new THREE.Vector3(3, 0, 7), new THREE.Vector3(0, 0, -1))).toBe(3);
  });

  it("holds a Law 4 pale ceiling on unlit pale albedos (ornament curbs, pale terrain, blossom crowns) at night", () => {
    expect(WB_NIGHT_PALE.y).toBeGreaterThanOrEqual(0.15);
    expect(WB_NIGHT_PALE.y).toBeLessThanOrEqual(0.16);
    const limestone = new THREE.Color("#d8ccb0");
    const curb: [number, number, number] = [limestone.r * 1.2, limestone.g * 1.2, limestone.b * 1.2];
    const y = (c: readonly number[]) => c[0]! * 0.2126 + c[1]! * 0.7152 + c[2]! * 0.0722;
    expect(y(paleNightCeiling(curb, y([limestone.r, limestone.g, limestone.b]), 1))).toBeLessThanOrEqual(WB_NIGHT_PALE.y + 1e-6);
    // daylight untouched; dark albedos (basalt, pine) untouched at night; blossom crowns always capped
    expect(paleNightCeiling(curb, 0.6, 0)).toEqual(curb);
    expect(paleNightCeiling([0.4, 0.4, 0.4], 0.05, 1)).toEqual([0.4, 0.4, 0.4]);
    expect(y(paleNightCeiling([0.4, 0.35, 0.36], 0.05, 1, 1))).toBeLessThanOrEqual(WB_NIGHT_PALE.y + 1e-6);
    // the ceiling sits under the decorative lantern rung, so the amber garden lanterns lead
    expect(WB_NIGHT_PALE.y).toBeLessThan(0.25);
    // GLSL: every non-emissive, non-ground-cover program (arch, terrain, foliage / WB_VEG), with the blossom override
    expect(WOODBLOCK_FRAG).toContain("#elif !defined(WB_EMISSIVE)\n  // Law 4 pale ceiling");
    expect(WOODBLOCK_FRAG).toContain("float paleK = smoothstep(0.16, 0.34, wbLuma(albedo));");
    expect(WOODBLOCK_FRAG).toContain("paleK = max(paleK, blossom);");
    expect(WOODBLOCK_FRAG).toContain("col *= mix(1.0, min(1.0, 0.15 / max(wbLuma(col), 1e-4)), smoothstep(0.3, 0.9, uNight) * paleK);");
    // the lantern pools add AFTER the ceiling (pool-lit stone still glows)
    expect(WOODBLOCK_FRAG.indexOf("smoothstep(0.3, 0.9, uNight) * paleK)")).toBeLessThan(WOODBLOCK_FRAG.indexOf("vec3 poolAdd = wbLanternPool"));
  });

  it("P3 holds unlit pale surfaces under the snow's last-word night ceiling too (finished <= 0.135, under the Shoals 0.145)", () => {
    const F = WOODBLOCK_FRAG;
    // one weight every program declares (0 on the ground cover and the glass), the pale share set only beside the
    // WB_NIGHT_PALE ceiling (non-emissive, non-ground-cover), read by the post-lighting / pools / haze / guard cap
    const decl = F.indexOf("float paleCapK = 0.0;"), set = F.indexOf("paleCapK = paleK;");
    expect(decl).toBeGreaterThan(0);
    expect(decl).toBeLessThan(F.indexOf("#ifdef WB_GC\n  // Law 4: the unlit ground cover"));
    expect(set).toBeGreaterThan(F.indexOf("#elif !defined(WB_EMISSIVE)\n  // Law 4 pale ceiling"));
    expect(set).toBeLessThan(F.indexOf("float flashY = 0.0;"));
    const cap = F.indexOf("float snowCeil = min(0.126, 0.15 * uWbLadderRef) + flashY * (1.0 - hazeK);");
    expect(F).toContain("smoothstep(0.3, 0.9, uNight) * max(clamp(snowK * 10.0, 0.0, 1.0), paleCapK));");
    for (const before of ["vec3 poolAdd = wbLanternPool", "col = mix(col, hazeCol, hazeK);", "col = wbScarletGuard(col);"]) expect(cap, before).toBeGreaterThan(F.indexOf(before));
    expect(F.lastIndexOf("#ifndef WB_EMISSIVE", cap)).toBeGreaterThan(F.indexOf("col = mix(col, hazeCol, hazeK);"));
    // CPU walk of the review's pixels: pale limestone held at 0.15 by WB_NIGHT_PALE, then a lantern pool and a pale veil
    // lift it (22-winter-night 0.1395, 24-wreck-cove-toro > 0.135); the last word brings it under min(0.126, 0.15 B), and
    // with the washi grain's headroom the finished pixel stays <= 0.135 < the Shoals' 0.145
    const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    for (const ref of [WB_FINISHED_BEACON, 0.9, 1, 1.5]) for (const night of [0.9, 1]) for (const paleK of [1, 0.6]) {
      for (const [pool, haze, hazeK] of [[0, 0, 0], [0.05, 0.14, 0.2], [0.12, 0.2, 0.4]] as const) {
        const veiled = (WB_NIGHT_PALE.y + pool) * (1 - hazeK) + haze * hazeK;
        const k = smooth(0.3, 0.9, night) * Math.max(0, paleK);
        const finished = veiled * (1 + (Math.min(1, snowShaderCap(ref) / veiled) - 1) * k);
        if (paleK === 1) {
          expect(finished).toBeLessThanOrEqual(snowShaderCap(ref) + 1e-12);
          expect(finished + WB_SNOW.washi).toBeLessThanOrEqual(0.135 + 1e-12);
          expect(finished + WB_SNOW.washi).toBeLessThan(0.145);
        }
      }
    }
    // the GLSL compile of every variant (glslangValidator) declares paleCapK before its read: see the compile suite
  });

  it("P3 ranks the Pharos tower's panes top-down on their world height alone (no pane jitter inside uLampWaveR.x)", () => {
    const F = WOODBLOCK_FRAG;
    expect(F).toContain("float towerPane = step(uLampWaveR.x, length(vWbWorld.xz - uLampWave.xy));");
    expect(F).toContain("hbLampRank(vWbWorld, pane > 0.5 ? vWbPane.z * towerPane : hbLampJitter(vWbWorld.xz))");
    // the pane's own pigment and dimming still vary on vWbPane.z
    expect(F).toContain("float paneWarm = fract(vWbPane.z * 7.31)");
    expect(F).toContain("* vWbPane.z) * (1.0 - ");
    // the shared lamp-rank formula is untouched (its jitter term is still there for every other light)
    expect(F).toContain("rank = clamp(rank * 0.9600 + jitter * 0.0400, 0.0, 1.0);");
    const p: LampWaveParams = { x: 0, z: 0, footY: 0, rMin: 20, rMax: 420, hTop: 92, spread: 0.4, fromEdge: 0 };
    // CPU twin of the pane's jitter: 0 on the tower, its own hash outside
    const paneJ = (x: number, z: number, j: number) => (Math.hypot(x - p.x, z - p.z) >= p.rMin ? j : 0);
    // lighthouse.glb's floors (+40 m, +81.35 m): the old per-pane jitter could let the lower floor catch first
    let swapped = false;
    for (let a = 0; a < 1; a += 0.05) for (let b = 0; b < 1; b += 0.05) if (lampRank(3, 81.35, 2, a, p) > lampRank(3, 40, 2, b, p)) swapped = true;
    expect(swapped).toBe(true);
    // now any pane on a higher floor ranks (and so ignites) strictly before any lower one, whatever its pane hash
    for (let h = 0; h < 91; h += 0.5) for (const [ja, jb] of [[0.99, 0], [0, 0.99], [0.5, 0.5]] as const) {
      expect(lampRank(3, h + 1, 2, paneJ(3, 2, ja), p), `h ${h}`).toBeLessThan(lampRank(3, h, 2, paneJ(3, 2, jb), p));
    }
    const hi = lampRank(3, 81.35, 2, paneJ(3, 2, 0.99), p), lo = lampRank(3, 40, 2, paneJ(3, 2, 0), p);
    for (const g of [0.452, 0.455, 0.46]) expect(lampGlow(g, hi, p.spread, 1)).toBeGreaterThanOrEqual(lampGlow(g, lo, p.spread, 1));
    for (const arrive of [0.03, 0.08, 0.12]) expect(lampGlow(1, hi, p.spread, arrive)).toBeGreaterThan(lampGlow(1, lo, p.spread, arrive));
    // beyond the tower radius the pane's hash still staggers the town's windows
    expect(paneJ(30, 2, 0.7)).toBe(0.7);
  });

  it("narrows the terrain crease band to [0.68, 0.78): terrain inside, fleet sails (0.613) and ground cover outside", () => {
    expect(KEYLINE_CREASE.terrainInk).toEqual([0.68, 0.78]);
    const packed = (ink: number) => Math.floor(ink * 31 + 0.5) / 31;
    const inBand = (ink: number) => packed(ink) >= KEYLINE_CREASE.terrainInk[0] && packed(ink) < KEYLINE_CREASE.terrainInk[1];
    expect(inBand(WOODBLOCK_KIND_FLAGS.terrain.ink)).toBe(true);
    expect(inBand(0.613)).toBe(false);
    expect(0.613 >= KEYLINE_CREASE.terrainInk[0]).toBe(false);
    const cam = new THREE.PerspectiveCamera();
    const composite = new WoodblockCompositePass(new WoodblockMRTPass(new THREE.Scene(), cam), cam);
    const frag = (composite as unknown as { fullscreenMaterial: THREE.ShaderMaterial }).fullscreenMaterial.fragmentShader;
    expect(frag).toContain("step(0.68, inkW) * (1.0 - step(0.78, inkW))");
    composite.dispose();
  });
});

describe("Phase 2 P2-B: one horizon, one strike, lamp-wave pools, shadow-distance fade", () => {
  it("fades every woodblock surface toward the dome's published horizon pigment, contracted like the dome (D3-04)", () => {
    const u = shared();
    expect(u.uWbHaze).toBe(woodblockGlobals.uWbHorizonHaze);
    expect(u.uWbHaze).not.toBe(createWorldUniforms().uHaze);
    expect(WOODBLOCK_FRAG).toContain("vec3 hazeCol = wbAizuri(mix(uWbHaze, uWbSunTint * 0.92, duskBounce * 0.55), uAizuriSat);");
    expect(WOODBLOCK_FRAG.indexOf("vec3 hazeCol")).toBeGreaterThan(WOODBLOCK_FRAG.indexOf("col = wbAizuri(col, uAizuriSat);"));
  });

  it("gates the lantern ground pools by the dusk lamp wave at the ground point's rank, like the lantern bodies", () => {
    expect(WOODBLOCK_FRAG).toContain("float glow = hbLampGlow(uWindowGlow, hbLampRank(wp, 0.5)) * smoothstep(0.2, 0.85, uNight);");
    expect(WOODBLOCK_FRAG).not.toContain("float glow = uWindowGlow * smoothstep(0.2, 0.85, uNight);");
    // GLSL declares before use: the lamp-wave functions precede the pool
    expect(WOODBLOCK_FRAG.indexOf("float hbLampGlow(")).toBeGreaterThan(0);
    expect(WOODBLOCK_FRAG.indexOf("float hbLampGlow(")).toBeLessThan(WOODBLOCK_FRAG.indexOf("vec3 wbLanternPool("));
    const u = shared();
    expect(u.uLampWave).toBeDefined(); expect(u.uLampArrive).toBeDefined();
  });

  it("lifts masonry and roofs by the strike's sheet-lightning flash (Decision #8), subtly and only during a flash", () => {
    const world = createWorldUniforms();
    const u = new WoodblockMaterials(world).shared;
    expect(u.uLightning).toBe(world.uLightning);
    expect(u.uWbFlashDir).toBe(world.uFillDir);
    expect(WOODBLOCK_FRAG).toMatch(/if \(uLightning > 0\.002\) \{/);
    expect(WB_LIGHTNING.gain).toBeLessThanOrEqual(0.25);
    expect(WB_LIGHTNING.floor).toBeGreaterThan(0);
    expect(isAlarmScarlet(WB_LIGHTNING.tint)).toBe(false);
    // after the value / pale ceiling, before the haze; emissive lamps keep their own Law 4 rung
    const flash = WOODBLOCK_FRAG.indexOf("if (uLightning > 0.002)");
    expect(flash).toBeGreaterThan(WOODBLOCK_FRAG.indexOf("col *= uWbValue;"));
    expect(flash).toBeLessThan(WOODBLOCK_FRAG.indexOf("vec3 hazeCol"));
    expect(WOODBLOCK_FRAG.lastIndexOf("#ifndef WB_EMISSIVE", flash)).toBeGreaterThan(WOODBLOCK_FRAG.indexOf("col *= uWbValue;"));
    // v3 never reads the dead wet / dew uniforms (clean flat shin-hanga pigments); P2-05 binds uSnowCover (the
    // yukigesho contract is asserted in "Phase 2 seat 1" below)
    for (const dead of ["uWetness", "uHbDew"]) expect(WOODBLOCK_FRAG).not.toContain(dead);
    expect(WOODBLOCK_FRAG).toContain("uniform float uSnowCover;");
    const m = createWoodblockSurface({ kind: "arch", shared: {} });
    expect(m.uniforms.uLightning!.value).toBe(0);
    m.dispose();
  });

  it("fades the key shadow out by camera distance before the capped fit's edge (D3-03) and binds the rig's fade", () => {
    expect(WOODBLOCK_FRAG).toContain("if (uWbShadowK.w > 0.0) fade *= 1.0 - smoothstep(uWbShadowK.z, uWbShadowK.w, length(wp - cameraPosition));");
    expect(WOODBLOCK_FRAG.indexOf("fade *= 1.0 - smoothstep(uWbShadowK.z")).toBeLessThan(WOODBLOCK_FRAG.indexOf("if (fade <= 0.0 || c.z >= 1.0) return 1.0;"));
    const map = new THREE.WebGLRenderTarget(16, 16); map.depthTexture = new THREE.DepthTexture(16, 16);
    const sun = { key: new THREE.DirectionalLight(), shadowTexelWorld: 0.17, shadowFade: { start: 285.6, end: 357.9 } };
    sun.key.shadow.map = map;
    const ctx = {
      uniforms: createWorldUniforms(), timeOfDay: { hour: 12 },
      services: new Map<string, unknown>([["sun", sun], ["quality", { settings: { tier: "high" } }], ["motion", { reduced: true }]]),
    } as unknown as EngineContext;
    const mats = new WoodblockMaterials(ctx.uniforms);
    mats.update(ctx);
    expect((mats.shared.uWbShadowK!.value as THREE.Vector4).toArray()).toEqual([0.17, 8, 285.6, 357.9]);
    map.dispose();
  });

  it("caps foliage under band 3, fixes autumn lum0 bleaching & WB_RAMP.litGain, enforces wbScarletGuard ([335°, 36°), S <= 0.44), and exposes uWbDetail (P0-12 / P0-16)", () => {
    // P0-12a: foliage cap matching terrain's lawnCap, keeping sunlit crowns & needle-fan nudges out of Band 3
    expect(WB_FOLIAGE_LIGHT_CAP).toBe(0.83);
    expect(WB_FOLIAGE_LIGHT_CAP).toBeLessThan(WOODBLOCK_BANDS[2]);
    expect(woodblockBand(WB_FOLIAGE_LIGHT_CAP)).toBe(2);
    expect(WOODBLOCK_FRAG).toContain("float lambert = min(clamp(ndl * 0.5 + 0.5, 0.0, 1.0) * 0.92, 0.83);");
    expect(WOODBLOCK_FRAG).toContain("float fanMask = smoothstep(0.22, 0.5, light) * (1.0 - smoothstep(0.60, 0.78, light));");
    expect(WOODBLOCK_FRAG).toContain("light = clamp(light + 0.09 * fan * tuftFade * fanMask, 0.0, fCap);");
    // P0-12b: WB_RAMP.litGain matches the emitted GLSL literal; autumn uses explicit stops without lum0 scaling
    expect(WB_RAMP.litGain).toBe(1.04);
    expect(WB_TONE_GLSL).toContain("vec3 lit = albedo * 1.04 * wbHue(sunTint, 0.72);");
    expect(WB_VEG_SEASON.autumnDark).toBe("#85652f");
    expect(hexToHsl(WB_VEG_SEASON.autumnDark).hDeg).toBeGreaterThanOrEqual(WB_SCARLET_GUARD.maxHueDeg);
    expect(inWarmHueGuard(WB_VEG_SEASON.autumnDark)).toBe(false);
    expect(isAlarmScarlet(WB_VEG_SEASON.autumnDark)).toBe(false);
    expect(isAlarmScarlet(WB_VEG_SEASON.autumn)).toBe(false);
    const vegBlock = WOODBLOCK_FRAG.slice(WOODBLOCK_FRAG.indexOf("// autumn:"), WOODBLOCK_FRAG.indexOf("// late autumn / winter:")).replace(/\/\/.*/g, "");
    expect(vegBlock).not.toContain("lum0");
    expect(vegBlock).toContain("mix(WB_VEG_AUTUMN_DARK, WB_VEG_AUTUMN");
    // P0-12c: wbScarletGuard is the One Warm-Hue rule ([335°, 360°) ∪ [0°, 36°), S <= 0.44: inWarmHueGuard's band)
    expect(WB_SCARLET_GUARD).toEqual({ minHueDeg: 335, maxHueDeg: 36, maxSaturation: 0.44, minChroma: 0.02 });
    expect(WOODBLOCK_FRAG).toContain("if (hDeg < 335.0 && hDeg >= 36.0) return c;");
    const hexOf = (c: readonly [number, number, number]) => `#${new THREE.Color(c[0], c[1], c[2]).getHexString(THREE.SRGBColorSpace)}`;
    for (const hex of ["#fa2e65", "#bf0333", "#c93328", "#e0301e", "#e06018", "#d97826"]) {
      const c = new THREE.Color(hex);
      const outHex = hexOf(scarletGuard([c.r, c.g, c.b]));
      expect(hexToHsl(outHex).s, `${hex} → ${outHex}`).toBeLessThanOrEqual(0.445);
      expect(isAlarmScarlet(outHex), `${hex} → ${outHex}`).toBe(false);
    }
    // 35° < H < 36° is inside the guard now (the old autumnDark #85622f at 35.6°, S 0.48): capped like the rest
    for (const hex of ["#85622f", "#d98a26"]) {
      const c = new THREE.Color(hex);
      expect(inWarmHueGuard(hex), hex).toBe(true);
      const outHex = hexOf(scarletGuard([c.r, c.g, c.b]));
      expect(hexToHsl(outHex).s, `${hex} → ${outHex}`).toBeLessThanOrEqual(0.445);
    }
    // Hues outside [335°, 36°) (incl. autumnDark 37.7°, autumn 38.1°, pine, and magenta 330°) pass untouched
    for (const hex of ["#85652f", "#b8862f", "#498859", "#e62080", "#808080"]) {
      const c = new THREE.Color(hex);
      const out = scarletGuard([c.r, c.g, c.b]);
      expect(out[0], hex).toBeCloseTo(c.r, 6);
      expect(out[1], hex).toBeCloseTo(c.g, 6);
      expect(out[2], hex).toBeCloseTo(c.b, 6);
    }
    expect(WOODBLOCK_FRAG).toContain("vec3 wbScarletGuard(vec3 c)");
    expect(WOODBLOCK_FRAG).toContain("#if defined(WB_FOLIAGE) || defined(WB_TERRAIN)\n  // One Scarlet firewall");
    expect(WOODBLOCK_FRAG).toContain("col = wbScarletGuard(col);");
    expect(WOODBLOCK_FRAG).toContain("uniform float uWbIsLantern;");
    // P0-16: uWbDetail global (0 Low, 0.5 Medium, 1 High)
    expect(woodblockGlobals.uWbDetail.value).toBe(1);
    expect(detailForQuality("low")).toBe(0);
    expect(detailForQuality("medium")).toBe(0.5);
    expect(detailForQuality("high")).toBe(1);
    expect(detailForQuality({ tier: "medium" })).toBe(0.5);
    const bare = createWoodblockSurface({ kind: "arch", shared: {} });
    expect(bare.uniforms.uWbDetail).toBe(woodblockGlobals.uWbDetail);
    bare.dispose();
    const mats = new WoodblockMaterials(createWorldUniforms());
    expect(mats.shared.uWbDetail).toBe(woodblockGlobals.uWbDetail);
    mats.dispose();
  });

  it("puts the v3 sea's horizon on radial distance and skips the Atlas contours outside the Atlas", () => {
    expect(OCEAN_FRAG_WOODBLOCK).toContain("float farK = d / uHorizonDist;");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("float farV = clamp(d * tan(uHorizonDepr) / max(uCameraPos.y, 1.0), 0.0, 1.2);");
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("dot(front, view) / uHorizonDist");
    // the legacy sea keeps its forward depth byte for byte
    expect(OCEAN_FRAG).toContain("float farK = dot(front, view) / uHorizonDist;");
    const gate = OCEAN_FRAG_WOODBLOCK.indexOf("if (uAtlasMix > 0.05) {");
    expect(gate).toBeGreaterThan(0);
    for (const call of ["wbSuhama(coastPig", "wbSeaStreams(coastPig", "wbFairway(uv)"]) {
      expect(OCEAN_FRAG_WOODBLOCK.indexOf(call)).toBeGreaterThan(gate);
    }
    expect(OCEAN_FRAG_WOODBLOCK.indexOf("}", OCEAN_FRAG_WOODBLOCK.indexOf("rake * 0.55);"))).toBeLessThan(OCEAN_FRAG_WOODBLOCK.indexOf("// Broken glint"));
    // the storm mist on both lines is the world haze (on v3: the dome's horizon ÷ exposure)
    expect(OCEAN_FRAG_WOODBLOCK.match(/col = mix\(col, uHaze, storm \* 0\.9/g)).toHaveLength(2);
  });
});

/**
 * glslangValidator compile check of every woodblock program variant (GLSL ES 3.00, three's GLSL3 prefix emulated).
 * Skipped where the validator is not installed (CI images without it).
 */
const GLSLANG = (() => {
  try { return execFileSync("glslangValidator", ["--version"], { stdio: "pipe" }).length > 0; } catch { return false; }
})();
if (Boolean(process.env.CI) && process.env.CI !== "false" && !GLSLANG) {
  throw new Error(
    "glslangValidator is required in CI: install glslang-tools (apt-get install -y --no-install-recommends glslang-tools) so the woodblock GLSL ES 3.00 compile checks run.",
  );
}
describe.skipIf(!GLSLANG)("woodblock programs compile under glslangValidator (GLSL ES 3.00)", () => {
  const defs = (d: Record<string, string>) => Object.entries(d).map(([k, v]) => `#define ${k} ${v}`).join("\n");
  const VERT_PREFIX = `
#define attribute in
#define varying out
#define texture2D texture
precision highp float;
precision highp int;
precision highp sampler2DShadow;
uniform mat4 modelMatrix; uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix; uniform mat4 viewMatrix;
uniform mat3 normalMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
#ifdef USE_INSTANCING
attribute mat4 instanceMatrix;
#endif
#if defined(USE_COLOR_ALPHA)
attribute vec4 color;
#elif defined(USE_COLOR)
attribute vec3 color;
#endif
attribute vec3 position; attribute vec3 normal; attribute vec2 uv;
`;
  const FRAG_PREFIX = `
#define varying in
#define texture2D texture
precision highp float;
precision highp int;
precision highp sampler2DShadow;
uniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
`;
  const compile = (dir: string, name: string, src: string) => {
    const file = join(dir, name);
    writeFileSync(file, src);
    try {
      execFileSync("glslangValidator", [file], { stdio: "pipe" });
      return "";
    } catch (err) {
      return String((err as { stdout?: Buffer }).stdout ?? err);
    }
  };
  const variants: Array<[string, Parameters<typeof createWoodblockSurface>[0], Record<string, string>]> = [
    ["arch", { kind: "arch", shared: {}, patternAttr: true }, { USE_COLOR_ALPHA: "" }],
    ["arch-inst", { kind: "arch", shared: {}, objectAttr: true }, { USE_INSTANCING: "", USE_COLOR: "" }],
    ["terrain", { kind: "terrain", shared: {} }, { USE_COLOR_ALPHA: "" }],
    ["foliage", { kind: "foliage", shared: {}, alphaCut: 0.5, map: new THREE.Texture() }, { USE_COLOR: "" }],
    ["veg", { kind: "foliage", shared: {}, veg: {} }, { USE_INSTANCING: "", USE_COLOR_ALPHA: "" }],
    ["groundcover", { kind: "foliage", shared: {}, veg: {}, gc: {} }, {}],
    ["emissive", { kind: "emissive", shared: {}, emissive: { color: new THREE.Color("#ffd9a0"), role: "lantern" } }, { USE_COLOR: "" }],
  ];
  for (const [id, params, three] of variants) for (const lite of [false, true]) {
    it(`${id}${lite ? " (HB_LITE)" : ""}`, () => {
      const m = createWoodblockSurface({ ...params, lite });
      const d = defs({ ...three, ...(m.defines as Record<string, string>) });
      const dir = mkdtempSync(join(tmpdir(), "wb-glsl-"));
      try {
        expect(compile(dir, `${id}.vert`, `#version 300 es\n${d}${VERT_PREFIX}${m.vertexShader}`)).toBe("");
        expect(compile(dir, `${id}.frag`, `#version 300 es\n${d}${FRAG_PREFIX}${m.fragmentShader}`)).toBe("");
      } finally {
        rmSync(dir, { recursive: true, force: true });
        m.dispose();
      }
    });
  }
});

describe("P1-13 lived-in windows: the revived amber tint, varied panes", () => {
  const hue = (hex: string) => hexToHsl(hex).hDeg;
  it("keeps every new warm window/pool pigment out of the One Scarlet band (H >= 36°)", () => {
    for (const hex of [WB_WINDOW_TINT, WB_WINDOW_TINT_FLOOR, WB_POOL_AMBER]) {
      expect(hue(hex)).toBeGreaterThanOrEqual(36);
      expect(isAlarmScarlet(hex)).toBe(false);
    }
  });

  it("overrides a GLB's own window emissive with WB_WINDOW_TINT and prepares per-pane attributes", () => {
    const mats = new WoodblockMaterials(createWorldUniforms());
    const geo = new THREE.BoxGeometry(1, 1, 0.1);
    const glass = new THREE.MeshStandardMaterial({ name: "window_glass", emissive: new THREE.Color("#ff2000") });
    const root = new THREE.Group().add(new THREE.Mesh(geo, glass));
    const name = "window_glass";
    root.children[0]!.name = name;
    mats.apply(root);
    const m = (root.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(emissiveRoleOf(name)).toBe("window");
    expect((m.uniforms.uWbEmissive!.value as THREE.Color).getHexString()).toBe(WB_WINDOW_TINT.slice(1));
    expect(m.uniforms.uWbEmissiveCap!.value).toBe(EMISSIVE_CAPS[EMISSIVE_ROLES.window]);
    expect(geo.getAttribute("hbWin")).toBeDefined();
    expect(geo.getAttribute("hbWinC")).toBeDefined();
    mats.dispose();
  });

  it("varies each pane between the tint and its jitter floor, dimmer or warmer, never past the window rung; lanterns untouched", () => {
    expect(WOODBLOCK_FRAG).toContain("uniform float uWbIsLantern;");
    expect(WOODBLOCK_FRAG).toContain("float pane = vWbPane.w * (1.0 - uWbIsLantern);");
    expect(WOODBLOCK_VERT).toContain("in vec4 hbWin;");
    expect(WOODBLOCK_VERT).toContain("vWbPane = vec4(hbWin.xy");
    // the pane variation runs after the rung clamp only ever as a dimming (<= 1)
    for (let j = 0; j < 1; j += 0.0625) {
      const { tint, k } = windowPane(j);
      expect(k).toBeGreaterThanOrEqual(WB_WINDOW_PANE.dim);
      expect(k).toBeLessThanOrEqual(1);
      expect(tint[0]).toBeGreaterThan(tint[1]);
      expect(tint[1]).toBeGreaterThan(tint[2]);
    }
    const hs = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => windowPaneHash(i * 3.1, 2.4, -i * 1.7));
    for (const h of hs) { expect(h).toBeGreaterThanOrEqual(0); expect(h).toBeLessThan(1); }
    expect(new Set(hs.map((h) => Math.round(h * 8))).size).toBeGreaterThan(3);
    // a mesh without the pane attributes reads them as zero: no pane variation, no extra define
    const em = createWoodblockSurface({ kind: "emissive", shared: {}, emissive: { color: new THREE.Color(WB_WINDOW_TINT), role: "window" } });
    expect((em.defaultAttributeValues as Record<string, number[]>).hbWin).toEqual([0, 0, 0, 0]);
    expect((em.defaultAttributeValues as Record<string, number[]>).hbWinC).toEqual([0, 0, 0]);
    em.dispose();
  });
});

describe("P1 remediation: dusk warmth, honey lantern glass, uniform control flow", () => {
  it("prints the summer 18.5 golden key as dusk (the light clock's evening hours), a 16.5 afternoon still noon", () => {
    // a long summer day lifts the golden key's sun to sunY ≈ 0.21: the sun's height alone printed 38.5 % noon
    const summer = moodWeights({ night: 0.05, sunY: 0.213, hour: 18.5 });
    expect(summer.dusk).toBeGreaterThan(0.85);
    expect(summer.noon).toBeLessThan(0.05);
    expect(Object.values(summer).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(moodWeights({ night: 0, sunY: 0.45, hour: 16.5 }).noon).toBe(1);
    expect(duskKeyShare(DUSK_KEY_HOURS[0])).toBe(0);
    expect(duskKeyShare(DUSK_KEY_HOURS[1])).toBe(1);
    expect(duskKeyShare(7)).toBe(0);   // the morning keeps its dawn plate whatever the hour
    // continuous over the evening hours (no plate snaps on)
    for (let h = 16; h < 19; h += 0.01) {
      const a = moodWeights({ night: 0, sunY: 0.3, hour: h }), b = moodWeights({ night: 0, sunY: 0.3, hour: h + 0.01 });
      expect(Math.abs(a.dusk - b.dusk)).toBeLessThan(0.02);
    }
    // the dusk plate's lit tint is the hue-safe warm gold
    expect(WOODBLOCK_MOODS.dusk.sunPlaneTint).toBe("#f5c77d");
    expect(inWarmHueGuard("#f5c77d")).toBe(false);
  });

  it("lifts sunlit horizontal tops at a low sun with a small warm bounce, the Prussian shadow and storm wash untouched", () => {
    expect(WB_DUSK_TOP_BOUNCE).toBeGreaterThan(0);
    expect(WB_DUSK_TOP_BOUNCE).toBeLessThanOrEqual(0.2);
    expect(WOODBLOCK_FRAG).toContain("float topBounce = smoothstep(0.55, 0.9, n.y) * max(duskBounce, uWbDusk * clearSky) * shadowWash");
    expect(WOODBLOCK_FRAG).toContain(`col += albedo * wbHue(uWbSunTint, 0.85) * (topBounce * ${WB_DUSK_TOP_BOUNCE});`);
    expect(WOODBLOCK_FRAG).toContain("* smoothstep(-0.1, 0.45, ndl) * shadowWash, 0.75 * topBounce);");
    // the bounce reads before the storm contraction and never re-lights the cool shadow core's hue (it scales albedo)
    expect(WOODBLOCK_FRAG.indexOf("float topBounce")).toBeGreaterThan(WOODBLOCK_FRAG.indexOf("float shadowWash"));
  });

  it("pulls decorative lantern glass toward honey amber at its own luminance, never the Pharos lens", () => {
    const { hDeg, s } = hexToHsl(WB_LANTERN_HONEY);
    expect(WB_LANTERN_HONEY).toBe("#ffbe5c");
    expect(hDeg).toBeGreaterThanOrEqual(36);
    expect(s).toBeGreaterThan(0.44);
    expect(isAlarmScarlet(WB_LANTERN_HONEY)).toBe(false);
    expect(inWarmHueGuard(WB_LANTERN_HONEY)).toBe(false);
    expect(WB_LANTERN_HONEY_PULL).toBeGreaterThan(0.5);
    expect(WB_LANTERN_HONEY_PULL).toBeLessThanOrEqual(1);
    expect(WOODBLOCK_FRAG).toContain("uniform float uWbIsLantern;");
    expect(WOODBLOCK_FRAG).toContain(
      `vec3 lampTint = mix(uWbEmissive, WB_LANTERN_HONEY * (wbLuma(uWbEmissive) / wbLuma(WB_LANTERN_HONEY)), ${WB_LANTERN_HONEY_PULL} * uWbIsLantern);`,
    );
    // the lighthouse lens patch anchors still match (its black emissive keeps the honey term at zero luminance)
    expect(WOODBLOCK_FRAG).toContain("col = mix(col, col * 0.35, glow) + e * uWbExposure;");
  });

  it("keeps every waterfall derivative in uniform control flow (the fray discard after fwidth)", () => {
    const aa = WATERFALL_RIBBON_FRAG.indexOf("float aa = fwidth(v)"), cut = WATERFALL_RIBBON_FRAG.indexOf("if (frayed) discard;");
    expect(aa).toBeGreaterThan(0);
    expect(cut).toBeGreaterThan(aa);
    expect(WATERFALL_RIBBON_FRAG.slice(0, aa)).not.toContain("discard");
  });
});

describe("Phase 2 seat 1: proximity stonework, four seasons, yukigesho, swash and mizu-akari", () => {
  const main = WOODBLOCK_FRAG.slice(WOODBLOCK_FRAG.indexOf("void main() {"));
  /** Lines of `src` with the preprocessor conditions active on each (a minimal #if / #ifdef / #elif / #else stack). */
  const activeConditions = (src: string) => {
    const stack: string[][] = [];
    return src.split("\n").map((line) => {
      const t = line.trim();
      if (/^#if(n?def)?\b/.test(t)) stack.push([t]);
      else if (/^#(elif|else)\b/.test(t)) stack[stack.length - 1]!.push(t);
      else if (t.startsWith("#endif")) stack.pop();
      return { line, conds: stack.map((s) => s[s.length - 1]!) };
    });
  };
  const hexOfLinear = hexOf;
  const safeWarm = (hex: string) => { expect(isAlarmScarlet(hex), hex).toBe(false); expect(inWarmHueGuard(hex), hex).toBe(false); };

  it("P2-01 reveals the fine stone pattern only near (220–300 m), High only, with every derivative taken first", () => {
    expect(WB_PROXIMITY).toEqual({ near: 220, far: 300 });
    expect(WOODBLOCK_FRAG).toContain("float prox = (1.0 - smoothstep(220.0, 300.0, length(wp - cameraPosition))) * (1.0 - uAtlasMix);");
    expect(WOODBLOCK_FRAG).toContain("float nearK = prox * step(0.75, uWbDetail);");
    // the cliff cleavage multiplies by the reveal after its seam took fwidth (strata may show at the Heart, cleavage not)
    expect(WOODBLOCK_FRAG).toContain("wbSeamW(ju + wbHash12(vec2(floor(sh), 3.7)), fwidth(ju), 0.035) * nearK;");
    // flagstones: the derivatives come before the reveal, never inside a branch
    const fw = main.indexOf("vec2 pFw = fwidth(pq);"), reveal = main.indexOf("float flagK = paveK * nearK;");
    expect(fw).toBeGreaterThan(0);
    expect(fw).toBeLessThan(reveal);
    expect(main.lastIndexOf("if (", fw)).toBeLessThan(main.lastIndexOf("}", fw));
    // the Heart's one calm plane: only the 0.12 kerb course on every tier; slab joints / mineral bias near and High only
    expect(WB_PAVING.kerb).toBe(0.12);
    expect(WB_PAVING.kerbEvery).toBe(7);
    expect(WOODBLOCK_FRAG).toContain("max(paveK * 0.12 * kerbJ, flagK * 0.3 * flagJ)");
    expect(WOODBLOCK_FRAG).toContain("float paveK = paveBase * smoothstep(0.85, 0.95, n.y)");
    // tangent-aligned ashlar on planar facets: exactly wbFaceUv's axis on a box face, its curvature gate from fwidth
    expect(WOODBLOCK_FRAG).toContain("vec2 tH = normalize(vec2(-n.z, n.x) + vec2(1e-5, 0.0));");
    expect(WOODBLOCK_FRAG).toContain("float row = auv.y / 1.2;");
    const faceU = (wp: THREE.Vector3, n: THREE.Vector3) => ((n.z < 0 ? 1 : -1) * wp.x) * (Math.abs(n.x) > Math.abs(n.z) ? 0 : 1) + ((n.x < 0 ? -1 : 1) * wp.z) * (Math.abs(n.x) > Math.abs(n.z) ? 1 : 0);
    for (const n of [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)]) {
      const wp = new THREE.Vector3(3.5, 2, -7.25);
      expect(-n.z * wp.x + n.x * wp.z, n.toArray().join()).toBeCloseTo(faceU(wp, n), 9);
    }
    // KIT_PATTERNS.rock (polygon.glb) routes into the polygonal stone path
    expect(KIT_PATTERNS.rock).toBe(5);
    expect(WOODBLOCK_FRAG).toContain("float isRock = step(abs(pid - 5.0), 0.25);");
    expect(WOODBLOCK_FRAG).toContain("+ isRock * (wbHash12(vec2(floor(row), 5.3)) - 0.5) * 0.9 * (fract(row) - 0.5);");
    // the outer cliffs: grey / obsidian rock keeps its strata (only warm limestone dresses into courses), crisp layer bands
    expect(WOODBLOCK_FRAG).toContain("smoothstep(1.04, 1.16, albedo.r / max(albedo.b, 1e-3));");
    expect(WOODBLOCK_FRAG).toContain("float layer = (wbHash12(vec2(floor(sh), 9.1)) - 0.5) * steep * (1.0 - masonry);");
    expect(WB_CLIFF.layerVar).toBeLessThanOrEqual(0.2);
    // the wet waterline toe: a fwidth-sharp immersion band, outside any branch
    expect(WOODBLOCK_FRAG).toContain("float wetToe = (1.0 - wbStep(wp.y, 1.35)) * smoothstep(-0.8, -0.2, wp.y);");
  });

  it("P2-04 turns the year on every crown at 0 bytes: uFoliage.y read, species from the prototype id, hero niwaki off WB_VEG", () => {
    expect(WOODBLOCK_FRAG).toContain("uFoliage.y * 0.38");                          // summer deep jade
    expect(WOODBLOCK_FRAG).toContain("blossom * uFoliage.y * 0.9");                  // summer almond leaf
    expect(WOODBLOCK_VERT).toContain("vWbVeg = vec4(_wbleaf, aVegMeta.y, fract(aVegMeta.x), floor(aVegMeta.x));");
    // the species ranges match the flora prototype table
    for (let id = WB_VEG_PROTO.pine[0]; id <= WB_VEG_PROTO.pine[1]; id++) expect(WOODBLOCK_FLORA_CANOPY[id]).toBe("niwaki");
    for (let id = WB_VEG_PROTO.cypress[0]; id <= WB_VEG_PROTO.cypress[1]; id++) expect(WOODBLOCK_FLORA_CANOPY[id]).toBe("cypress");
    for (let id = WB_VEG_PROTO.olive[0]; id <= WB_VEG_PROTO.olive[1]; id++) expect(WOODBLOCK_FLORA_CANOPY[id]).toBe("olive");
    expect(WOODBLOCK_FLORA_CANOPY[WB_VEG_PROTO.pine[1] + 1]).not.toBe("niwaki");
    // aVegMeta / vWbVeg only ever inside WB_VEG: the base program never multiplies by an unbound attribute
    for (const { line, conds } of activeConditions(WOODBLOCK_FRAG)) if (/vWbVeg/.test(line)) expect(conds, line).toContain("#ifdef WB_VEG");
    for (const { line, conds } of activeConditions(WOODBLOCK_VERT)) if (/aVegMeta|vWbVeg/.test(line)) expect(conds.some((c) => c.includes("WB_VEG")), line).toBe(true);
    // the evergreen plate runs on the base foliage program: the baked hero niwaki take the year with veg: false
    const plate = main.slice(main.indexOf("// P2-04 the evergreen four-season plate"), main.indexOf("// carved needle-fan"));
    expect(plate).toContain("float evg = smoothstep(0.005, 0.04, albedo.g - max(albedo.r, albedo.b));");
    expect(plate).toContain("uFoliage.w * 0.42");
    const world = createWorldUniforms(), mats = new WoodblockMaterials(world);
    const niwaki = mats.surface("foliage");
    expect(niwaki.defines.WB_VEG).toBeUndefined();
    expect(niwaki.uniforms.uFoliage).toBe(world.uFoliage);
    expect(niwaki.uniforms.uSeasonPhase).toBe(world.uSeasonPhase);
    const mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material> = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ name: "niwaki_hero" }));
    mesh.name = "hero_niwaki";
    expect(mats.apply(mesh)).toBe(1);
    const applied = mesh.material as THREE.ShaderMaterial;
    expect(applied.name).toBe(WOODBLOCK_PROGRAMS.foliage);
    expect(applied.defines.WB_VEG).toBeUndefined();
    expect(applied.uniforms.uFoliage).toBe(world.uFoliage);
    expect(mats.surface("terrain").uniforms.uSeasonPhase).toBe(world.uSeasonPhase);
    expect(mats.surface("arch").uniforms.uSeasonPhase).toBeUndefined();
    mats.dispose();
    const bare = createWoodblockSurface({ kind: "foliage", shared: {} });
    expect((bare.uniforms.uFoliage!.value as THREE.Vector4).toArray()).toEqual([0, 1, 0, 0]);
    bare.dispose();
    // uniform-CDF autumn: the seed walks the three stops linearly (no smoothstep bell)
    expect(WOODBLOCK_FRAG).toContain("mix(mix(WB_VEG_AUTUMN_DARK, WB_VEG_AUTUMN, clamp(seed * 2.0, 0.0, 1.0)), WB_VEG_GINKGO, clamp(seed * 2.0 - 1.0, 0.0, 1.0))");
    expect(WOODBLOCK_FRAG).not.toContain("smoothstep(0.1, 0.9, seed)");
    expect(WB_EVERGREEN_SEASON.accentShare).toBeGreaterThan(0);
    expect(WB_EVERGREEN_SEASON.accentShare).toBeLessThan(0.5);
    // the lawns' year reads ground-year.ts (one source) on hb_wb_terrain
    expect(WOODBLOCK_FRAG).toContain("float hbDrySeason()");
    expect(WOODBLOCK_FRAG).toContain("float dryK = hbDrySeason() * smoothstep(-0.1, 0.5, wash) * smoothstep(0.55, 0.85, vWbColor.a);");
  });

  it("P2-04 keeps every new seasonal pigment and its sweeps outside One Scarlet and the One Warm-Hue guard", () => {
    const pigments = [
      WB_EVERGREEN_SEASON.shoot, WB_EVERGREEN_SEASON.jade, WB_EVERGREEN_SEASON.matsu, WB_EVERGREEN_SEASON.bronze,
      WB_VEG_SEASON.ginkgo, WB_VEG_SEASON.almondLeaf, WB_LAWN_YEAR.autumn, WB_SNOW.mantle, WB_SNOW.lawn, hexOfLinear(STRAW),
    ];
    for (const hex of pigments) safeWarm(hex);
    // EVERY seasonal / plant stop (WB_VEG_SEASON, WB_EVERGREEN_SEASON, WB_LAWN_YEAR, WB_GC_SEASON, WB_GC_PIGMENTS,
    // WB_TERRAIN_CRAFT): H >= 36° or S <= 0.44, never the alarm scarlet (the old #85622f, #f4e1d8 and #f0d2dc did not)
    const plateStops: string[] = [];
    const walk = (o: unknown): void => {
      if (typeof o === "string" && /^#[0-9a-f]{6}$/i.test(o)) plateStops.push(o);
      else if (o && typeof o === "object") for (const v of Object.values(o)) walk(v);
    };
    for (const plate of [WB_VEG_SEASON, WB_EVERGREEN_SEASON, WB_LAWN_YEAR, WB_GC_SEASON, WB_GC_PIGMENTS, WB_TERRAIN_CRAFT]) walk(plate);
    expect(plateStops.length).toBeGreaterThan(30);
    for (const hex of plateStops) safeWarm(hex);
    for (const old of ["#85622f", "#f4e1d8", "#f0d2dc"]) expect(inWarmHueGuard(old), old).toBe(true);
    // every in-season walk between two stops (the shader's own mixes, at the pigments' values) stays outside both bands
    const linMix = (a: string, b: string, k: number, atOwn: boolean) => {
      const ca = new THREE.Color(a), cb = new THREE.Color(b);
      const lu = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      if (atOwn) cb.multiplyScalar(lu(ca) / lu(cb));
      const m = ca.lerp(cb, k);
      return hexOf([Math.min(m.r, 1), Math.min(m.g, 1), Math.min(m.b, 1)]);
    };
    const V = WB_VEG_SEASON, G = WB_GC_PIGMENTS, GS = WB_GC_SEASON;
    const walks: Array<[string, string, boolean]> = [
      [V.autumnDark, V.autumn, false], [V.autumn, V.ginkgo, false],                                 // the autumn walk
      [V.autumnDark, V.winter, false], [V.autumn, V.winter, false], [V.ginkgo, V.winter, false],    // → dormant umber
      [V.autumnDark, V.winter, true], [V.autumn, V.winter, true], [V.ginkgo, V.winter, true],
      [V.blossom, V.frost, false], [V.blossom, V.frost, true], [V.blossom, V.almondLeaf, false],    // the almonds' year
      [G.flowers.cherry, G.flowers.plum, false],                                                    // the flower cups
      [GS.autumn, GS.umber, true], [GS.umber, GS.frost, true], [GS.autumn, GS.frost, true],         // the sward's year
    ];
    for (const [a, b, atOwn] of walks) for (let k = 0; k <= 1.0001; k += 0.02) safeWarm(linMix(a, b, k, atOwn));
    // across seasons a pale pastel cup turning toward an ochre stop at its own (pale) value can still sit in the band:
    // there the GLSL firewall (wbScarletGuard, whose CPU twin is scarletGuard) caps it, never a scarlet print
    for (const [a, b] of [[G.flowers.cherry, GS.autumn], [G.flowers.cherry, GS.umber], [G.flowers.plum, GS.autumn], [V.blossom, V.autumn]] as const) {
      for (let k = 0; k <= 1.0001; k += 0.02) {
        const c = new THREE.Color(linMix(a, b, k, true));
        const g = scarletGuard([c.r, c.g, c.b]);
        expect(isAlarmScarlet(hexOf(g)), `${a}→${b}@${k}`).toBe(false);
        // read in float sRGB HSL (an 8-bit hex of a pale cap rounds S by up to ~0.016)
        const hsl = new THREE.Color().setRGB(g[0], g[1], g[2]).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
        const hDeg = hsl.h * 360;
        expect(hDeg >= 36 && hDeg < 335 || hsl.s <= 0.4401, `${a}→${b}@${k} ${hexOf(g)}`).toBe(true);
      }
    }
    expect(hexToHsl(WB_VEG_SEASON.ginkgo).hDeg).toBeGreaterThanOrEqual(36);
    expect(hexToHsl(WB_EVERGREEN_SEASON.bronze).hDeg).toBeGreaterThanOrEqual(36);
    expect(hexToHsl(WB_EVERGREEN_SEASON.bronze).s).toBeLessThanOrEqual(0.44);
    // the autumn walk (ochre → amber → ginkgo) and the crowns' turns toward every new stop never enter the scarlet band
    const lin = (h: string) => new THREE.Color(h);
    const stops = [WB_VEG_SEASON.autumnDark, WB_VEG_SEASON.autumn, WB_VEG_SEASON.ginkgo];
    for (let i = 0; i < 2; i++) for (let k = 0; k <= 1.0001; k += 0.05) {
      const c = lin(stops[i]!).lerp(lin(stops[i + 1]!), k);
      expect(isAlarmScarlet(hexOf([c.r, c.g, c.b])), `${stops[i]}→${stops[i + 1]}@${k}`).toBe(false);
    }
    const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const crowns = [...WOODBLOCK_FLORA_PIGMENTS.niwaki, ...WOODBLOCK_FLORA_PIGMENTS.cypress, ...WOODBLOCK_FLORA_PIGMENTS.almond, ...WOODBLOCK_FLORA_PIGMENTS.plane];
    for (const hex of crowns) for (const target of [WB_EVERGREEN_SEASON.bronze, WB_VEG_SEASON.almondLeaf, WB_VEG_SEASON.ginkgo, WB_EVERGREEN_SEASON.shoot]) {
      const c = lin(hex), t = lin(target).multiplyScalar(luma(c) / luma(lin(target)));
      for (let k = 0; k <= 1.0001; k += 0.1) {
        const m = c.clone().lerp(t, k);
        m.r = Math.min(m.r, 1); m.g = Math.min(m.g, 1); m.b = Math.min(m.b, 1);
        expect(isAlarmScarlet(hexOf([m.r, m.g, m.b])), `${hex}→${target}@${k}`).toBe(false);
      }
    }
  });

  it("P2-04 dusk keeps the blossom a luminous pastel peach-pink and stops greying ginkgo / ochre (hue-gated pastel cap)", () => {
    expect(WB_PASTEL_HUE.hueDeg[1]).toBeLessThanOrEqual(36);
    expect(WOODBLOCK_FRAG).toContain("warm *= hDeg > 180.0 ? step(330.0, hDeg) : 1.0 - smoothstep(30.0, 36.0, hDeg);");
    // golden ochre / ginkgo pushed by a warm dusk sun plane: H >= 36° passes untouched (legal at any saturation)
    for (const hex of [WB_VEG_SEASON.ginkgo, WB_VEG_SEASON.autumn, "#d9a640"]) {
      const c = new THREE.Color(hex), rgb: [number, number, number] = [c.r * 1.1, c.g, c.b * 0.8];
      const out = pastelCap(rgb);
      out.forEach((v, i) => expect(v, hex).toBeCloseTo(rgb[i]!, 9));
    }
    // a peach-pink blossom at dusk is still capped to pastel (S < 0.5), never alarm scarlet, and keeps its luminance
    const luma = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    for (const rgb of [[0.9, 0.35, 0.3], [0.95, 0.55, 0.45], [0.85, 0.4, 0.45]] as [number, number, number][]) {
      const out = pastelCap(rgb);
      expect(hexToHsl(hexOfLinear(out)).s).toBeLessThan(0.5);
      expect(isAlarmScarlet(hexOfLinear(out))).toBe(false);
      expect(luma(out)).toBeGreaterThanOrEqual(luma(rgb) * 0.95);
    }
  });

  it("P2-04 cures the summer sward's tips toward the meadow straw (ground cover reads uFoliage.y), hue-safe", () => {
    expect(WB_GC_SEASON.summerStraw).toBeGreaterThan(0);
    expect(WB_GC_SEASON.summerStraw).toBeLessThanOrEqual(0.35);
    expect(WOODBLOCK_VERT).toContain("uFoliage.y * 0.28 * t");
    const spring = groundCoverPigment(0, 1, 1, 0.5, [1, 0, 0, 0]), summer = groundCoverPigment(0, 1, 1, 0.5, [0, 1, 0, 0]);
    expect(summer).not.toEqual(spring);
    expect(summer[0] / summer[1]).toBeGreaterThan(spring[0] / spring[1]);   // warmer, straw-cured
    safeWarm(hexOfLinear(summer));
    // other archetypes ignore it
    expect(groundCoverPigment(2, 1, 1, 0.5, [0, 1, 0, 0])).toEqual(groundCoverPigment(2, 1, 1, 0.5, [0, 0, 0, 0]));
  });

  it("P2-05 binds uSnowCover live (woodblockGlobals) as yukigesho mantles, uniform-gated, night-capped under the Shoals floor", () => {
    expect(woodblockGlobals.uSnowCover.value).toBe(0);
    const world = createWorldUniforms(), mats = new WoodblockMaterials(world);
    expect(mats.shared.uSnowCover).toBe(woodblockGlobals.uSnowCover);
    for (const kind of ["arch", "terrain", "foliage"] as const) expect(mats.surface(kind).uniforms.uSnowCover).toBe(woodblockGlobals.uSnowCover);
    expect(mats.groundCover().uniforms.uSnowCover).toBe(woodblockGlobals.uSnowCover);
    mats.dispose();
    const bare = createWoodblockSurface({ kind: "arch", shared: {} });
    expect(bare.uniforms.uSnowCover).toBe(woodblockGlobals.uSnowCover);
    bare.dispose();
    // bound, read only behind uniform branches (foliage crowns, the land, the roofs), mixed into the albedo before the ramp
    expect(WOODBLOCK_FRAG).toContain("uniform float uSnowCover;");
    const gates = [...main.matchAll(/if \(uSnowCover > 0\.002\) \{/g)].map((m) => m.index!);
    expect(gates).toHaveLength(3);
    for (const g of gates) expect(g).toBeLessThan(main.indexOf("vec3 col = wbRamp("));
    // pine caps: the fan only RAISES the threshold, and the edge's lower knee is clamped to 0.52 on the UNPERTURBED
    // normal, so n.y < 0.52 never takes snow (the old n.y + 0.08 fan let it reach n.y = 0.44)
    expect(main).toContain("float snowT = 0.52 + 0.2 * (1.0 - uSnowCover) + 0.08 * max(-fan, 0.0) * tuftFade;");
    expect(main).toContain("snowK = smoothstep(max(snowT - snowW, 0.52), snowT + snowW, n.y)");
    expect(main).not.toContain("n.y + 0.08 * fan");
    expect(main).toContain("float snowW = max(fwidth(n.y) * 0.75, 1e-3);");   // first order: never fwidth of tuftFade
    expect(WB_SNOW.foliageNy).toBe(0.52);
    const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
    const pineSnow = (ny: number, fan: number, tuft: number, cover: number, fw: number) => {
      const T = WB_SNOW.foliageNy + WB_SNOW.give * (1 - cover) + 0.08 * Math.max(-fan, 0) * tuft, w = Math.max(fw * 0.75, 1e-3);
      return smooth(Math.max(T - w, WB_SNOW.foliageNy), T + w, ny) * smooth(0, 0.3, cover);
    };
    for (const ny of [0.3, 0.44, 0.48, 0.5, 0.519, 0.52]) for (const fan of [-1, 0, 1]) for (const fw of [0, 0.05, 0.3]) {
      expect(pineSnow(ny, fan, 1, 1, fw), `n.y ${ny} fan ${fan} fw ${fw}`).toBe(0);
    }
    expect(pineSnow(0.9, 1, 1, 1, 0.01)).toBe(1);
    expect(pineSnow(0.6, -1, 1, 1, 0.01)).toBeLessThan(pineSnow(0.6, 1, 1, 1, 0.01));   // the fan carves the cap
    for (const hex of [WB_SNOW.mantle, WB_SNOW.lawn]) {   // near-achromatic: sRGB chroma under 0.04
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!), hex).toBeLessThan(0.04);
    }
    expect(new THREE.Color(WB_SNOW.lawn).getHSL({ h: 0, s: 0, l: 0 }).l).toBeLessThan(new THREE.Color(WB_SNOW.mantle).getHSL({ h: 0, s: 0, l: 0 }).l);
    // Law 4 rank 12: the finished snow pixel stays <= min(0.135, 0.16 B) display-linear Y at night, strictly under the
    // Shoals 0.145 floor. The shader's ceiling, min(0.126, 0.15 B), is the LAST word on the colour: after the ordinary
    // lighting, the lantern pools AND the haze (the old cap ran before them: snowy crowns and the bridge printed
    // 0.1358-0.1417 in 24-wreck-cove-toro / 22-winter-night), leaving 0.009 for the post-FXAA washi grain
    expect(main).toContain("min(0.126, 0.15 * uWbLadderRef)");
    expect(main).not.toContain("min(0.135, 0.16 * uWbLadderRef)");
    expect(snowNightCap()).toBeLessThanOrEqual(0.135);
    expect(snowNightCap(WB_FINISHED_BEACON)).toBeCloseTo(Math.min(0.135, 0.16 * WB_FINISHED_BEACON), 12);
    for (const ref of [0.5, 0.7, 0.85, 0.9, 1, WB_FINISHED_BEACON, 1.5]) {
      expect(snowNightCap(ref)).toBeLessThan(0.145);
      expect(snowShaderCap(ref)).toBeCloseTo(Math.min(0.126, 0.15 * ref), 12);
      expect(snowShaderCap(ref)).toBeLessThan(snowNightCap(ref));
    }
    // the washi grain's headroom keeps the finished pixel at or under the finished rung on the press's ladder (B = 0.85,
    // post.ts) and above it
    for (const ref of [WB_FINISHED_BEACON, 0.9, 1, 1.5]) expect(snowShaderCap(ref) + WB_SNOW.washi).toBeLessThanOrEqual(snowNightCap(ref) + 1e-12);
    expect(snowShaderCap() + WB_SNOW.washi).toBeCloseTo(0.135, 12);
    const cap = main.indexOf("min(0.126, 0.15 * uWbLadderRef)");
    for (const before of ["paleK = max(paleK, blossom);", "vec3 poolAdd = wbLanternPool", "col += mix(poolAdd,", "col = mix(col, hazeCol, hazeK);", "col = wbScarletGuard(col);"]) {
      expect(main.indexOf(before), before).toBeGreaterThan(0);
      expect(cap, before).toBeGreaterThan(main.indexOf(before));
    }
    expect(cap).toBeLessThan(main.indexOf("gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);"));
    // never on the emissive glass; the deliberate lightning flash (its veiled share) alone rides above the ceiling
    expect(main.lastIndexOf("#ifndef WB_EMISSIVE", cap)).toBeGreaterThan(main.indexOf("col = mix(col, hazeCol, hazeK);"));
    expect(main).toContain("float snowCeil = min(0.126, 0.15 * uWbLadderRef) + flashY * (1.0 - hazeK);");
    expect(main).toContain("flashY = wbLuma(flash);");
    // a partial mantle edge is held as firmly as a full one (full weight by snowK = 0.1)
    expect(main).toContain("clamp(snowK * 10.0, 0.0, 1.0)");
    expect(snowCapWeight(0.1)).toBe(1);
    expect(snowCapWeight(0.4)).toBe(1);
    expect(snowCapWeight(0)).toBe(0);
    // first-order lighting width is captured before derivative-based carving and passed to every post-carve light step
    expect(main.indexOf("float lightW = max(fwidth(light) * 0.75, 1e-3);")).toBeGreaterThan(0);
    expect(main.indexOf("float lightW = max(fwidth(light) * 0.75, 1e-3);")).toBeLessThan(main.indexOf("float tuftFade ="));
    expect(main.slice(main.indexOf("vec3 col = wbRamp("))).not.toContain("wbStep(light,");
    expect(main).toContain("float snowK = 0.0;");
    // CPU walk of the finished pixel: a moonlit snow cap under a lantern pool, then veiled: the cap is the last word
    const ref = WB_FINISHED_BEACON, lit = 0.2, pool = 0.05, haze = 0.3, hazeK = 0.3;
    const veiled = (lit + pool) * (1 - hazeK) + haze * hazeK;
    const finished = veiled * Math.min(1, snowShaderCap(ref) / veiled);
    expect(finished).toBeLessThanOrEqual(snowShaderCap(ref) + 1e-12);
    expect(finished + WB_SNOW.washi).toBeLessThanOrEqual(0.135);
  });

  it("hatches a deep shadow only where no other micro-pattern prints (<= 1 per surface), and crossfades courses to paving", () => {
    // the active carving mask: declared once, set by the terrain and the arch block after their derivatives
    expect(main.match(/float carveK = 0\.0;/g)).toHaveLength(1);
    const terrainK = main.indexOf("carveK = max(max(cFade, nearK * basalt * steep * wbCarveFade(fwidth(ju))), lawn * wbCarveFade(fwidth(sq.x) + fwidth(sq.y)));");
    const archK = main.indexOf("carveK = max(max(min(isStone, 1.0) * wbCarveFade(colFw), paveK), max(min(isRoof, 1.0) * wbCarveFade(fwidth(rib)), min(isTimber, 1.0) * wbCarveFade(gvFw)));");
    expect(terrainK).toBeGreaterThan(main.indexOf("float cFade = wbCarveFade(cFw) * masonry;"));
    expect(archK).toBeGreaterThan(main.indexOf("float gvFw = mix(fwidth(gvF), fwidth(gvT), planar);"));
    // the hatch takes its own fwidth first (uniform flow), then steps aside under the mask
    const hatch = main.indexOf("float hatch = wbSeam(hx, 0.13) * wbCarveFade(fwidth(hx) * 1.3) * (1.0 - clamp(carveK, 0.0, 1.0));");
    expect(hatch).toBeGreaterThan(Math.max(terrainK, archK));
    for (const k of [terrainK, archK]) expect(main.lastIndexOf("if (", k)).toBeLessThan(main.lastIndexOf("}", k));
    // CPU: a coursed wall, a paved top, a fluted roof or a timber face never also takes the hatch
    const hatchK = (carve: number) => 1 - Math.min(1, Math.max(0, carve));
    for (const carve of [1, 1.4]) expect(hatchK(carve)).toBe(0);
    expect(hatchK(0)).toBe(1);
    // the wall courses fade out on exactly the paving's own knees: the two weights sum to the stone mask (never both whole)
    expect(WB_PAVING.ny).toEqual([0.85, 0.95]);
    expect(main).toContain("isStone *= 1.0 - smoothstep(0.85, 0.95, abs(n.y));");
    expect(main).not.toContain("smoothstep(0.7, 0.95, abs(n.y))");
    const sm = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
    for (let ny = 0.8; ny <= 1.0001; ny += 0.01) {
      const course = 1 - sm(0.85, 0.95, ny), pave = sm(0.85, 0.95, ny);
      expect(course + pave).toBeCloseTo(1, 12);
      if (ny >= 0.95) expect(course).toBe(0);
      if (ny <= 0.85) expect(pave).toBe(0);
    }
  });

  it("P2-06 darkens the wet toe with the live swash (uRunup, High only) and sculpts pine tiers + a backlit rim under band 3", () => {
    const m = createWoodblockSurface({ kind: "terrain", shared: {} });
    expect(m.uniforms.uRunup).toBe(runupUniforms.uRunup);
    m.dispose();
    expect(WOODBLOCK_FRAG).toContain(WB_SWASH_GLSL);
    expect(WB_SWASH_GLSL).toContain("uniform vec2 uRunup;");
    expect(WB_SWASH_GLSL).not.toMatch(/#define/);
    expect(main).toContain("if (uWbDetail > 0.75) swWet = hbStoneWet(hbSwash(wp.xz), wp.y);");
    expect(WB_CLIFF.swash).toBeLessThanOrEqual(0.2);   // subtle
    // High-only tiers + rim: a uniform branch, the light re-clamped to the foliage cap (never band 3)
    const hi = main.slice(main.indexOf("// P2-06 High only"), main.indexOf("// P2-05 yukigesho: crisp snow caps"));
    expect(hi).toContain("if (uWbDetail > 0.75) {");
    expect(hi).toContain(`light = clamp(light - ${WB_PINE_TIERS.shade} * under + ${WB_PINE_TIERS.rim} * rimK, 0.0, fCap);`);
    expect(WB_FOLIAGE_LIGHT_CAP).toBeLessThan(WOODBLOCK_BANDS[2]);
    expect(hi).toContain("(1.0 - uNight)");
  });

  it("P2-13 prints ONE mizu-akari sea-bounce on the soffits: one caustic call, clear day only, hue-safe dusk gold", () => {
    expect(main.match(/wbCaustic\(/g)).toHaveLength(1);
    expect(main).not.toContain("float glint");
    expect(main).not.toContain("vec3 bounce");
    expect(WB_MIZU_AKARI.soffitNy).toBe(0.25);
    expect(main).toContain("float soffit = smoothstep(0.25, 0.6, -n.y);");
    expect(main).toContain("col = mix(col, mizu * 0.6, plateK) + mizu * (cq.x * causticK * 0.24);");
    // gated on the clear day (0 at night: Law 4, and under a storm deck)
    expect(main).toContain("float plateK = softC * dayK * clearSky * (1.0 - uAtlasMix)");
    expect(WB_MIZU_AKARI.low).toBeGreaterThan(WB_MIZU_AKARI.high);
    safeWarm(WB_SOFFIT_GOLD);
    expect(hexToHsl(WB_SOFFIT_GOLD).hDeg).toBeGreaterThanOrEqual(36);
  });

  it("reserves ink object id 6 for the koi-lagoon disc (Seat 2), below the hashed cell range", () => {
    expect(WOODBLOCK_OBJECT_IDS.koiLagoon).toBe(6);
    expect(WOODBLOCK_OBJECT_IDS.koiLagoon).toBeLessThan(OBJECT_ID_FIRST);
    const ids = Object.values(WOODBLOCK_OBJECT_IDS);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
