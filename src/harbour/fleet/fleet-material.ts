import { VERT_PARS, DEPTH_VERT_PARS } from "./shaders/pose";
export { FLEET_DATA_TEXELS, FLEET_PAINT_TEXELS } from "./shaders/pose";
import { FRAG_PARS } from "./shaders/print";
import { HOVER_SHEEN, FLEET_LIGHTING } from "./shaders/lighting";
import { patch } from "../engine/shader-patch";
import { castFadeGlsl, castFadeUniforms } from "../world/shadow-casters";
import { runupUniforms } from "../world/runup";
import * as THREE from "three";
import type { HarbourMaterials } from "../world/materials";
import type { WorldUniforms } from "../engine/uniforms";
import { FLEET_BEGIN_VERTEX, FLEET_POSE_CALL, WOODBLOCK_CLOTH, WOODBLOCK_LAMP_AMBER, WOODBLOCK_FLEET_BEGIN_VERTEX, WOODBLOCK_FLEET_PARS, WOODBLOCK_FLEET_POSE_CALL, WOODBLOCK_FLEET_VERT_PARS, woodblockFleetLighting } from "./shaders/woodblock-fleet";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { WOODBLOCK_FLEET_RIM, WOODBLOCK_SHOALS_INVERSION } from "./livery";
import { ATLAS_GLYPH_RAMP, ATLAS_SAIL_HAZE_KEEP } from "./atlas-glyph";

/** v3 woodblock press options for a harbour's fleet (see shaders/woodblock-fleet.ts). */
export interface WoodblockFleetOptions {
  /** The Shoals disc (x, z, radius m) for the figure-ground inversion. */
  shoals?: [number, number, number];
}

const woodblockFleets = new WeakMap<HarbourMaterials, WoodblockFleetOptions>();
const fleetUniformRegistry = new WeakMap<THREE.Material, FleetUniforms>();

/** The v3 archipelago opts this harbour's fleet into the woodblock press (before the fleet builds its material). */
export function enableWoodblockFleet(mats: HarbourMaterials, opts: WoodblockFleetOptions = {}): void { woodblockFleets.set(mats, opts); }
export function disableWoodblockFleet(mats: HarbourMaterials): void { woodblockFleets.delete(mats); }
export function woodblockFleetFor(mats: HarbourMaterials): WoodblockFleetOptions | undefined { return woodblockFleets.get(mats); }

/** The fleet uniforms behind a fleet colour material (the sail reflections read pose/paint through them). */
export function fleetUniformsOf(material: THREE.Material | THREE.Material[] | null | undefined): FleetUniforms | undefined {
  return material && !Array.isArray(material) ? fleetUniformRegistry.get(material) : undefined;
}

/**
 * The fleet material: the shared harbour kit material (patterns, world breakup, env spec, light
 * pools, height-field AO — so boats sit in the island's light) extended for one BatchedMesh draw of
 * every hull. Per-instance state lives in `uFleetData` (3 RGBA32F texels per batch instance, FLEET_DATA_TEXELS):
 *   texel 0 = (furl 0..1, signed boom swing rad (>0 = port tack, mirrored rig), highlight 0..1,
 *              pennant: sign = flies (>0) or struck (<0); |w| = 1 + far (0..1: spars recede far away), + 2 when
 *              the CPU struck the rig (see STRUCK), + 4 when she lies aground on the Shoals (P0-07, vFleetShoaled))
 *   texel 1 = (brand r, g, b linear, emblem slot or -1; -2 = a v1 hulk; ≤ -9 = a wreck kit v2 piece, -10 - n = nameboard n)
 *   (wreck kit v2 pieces: texel 0.x = their lantern lit 0..1; kinds 3 = epitaph board, 4 = lantern glass)
 *   texel 2 = motion (F-fleet3, written by fleet-system writeMotion; all 0 = a still, unbellied rig):
 *             x = sail fill 0..1 (belly depth: wind × gust, 06-F2), y = shake 0..1 (luff shiver head to wind / flog
 *             through a tack, 07-M1 / 06-F2; 0 under reduced motion), z = lantern lit 0|1 (RESERVED for the stern-
 *             lantern lane, 06-F6; unread here), w = oar stroke 0..1 (galleys rowing, 06-F3; 0 = oars frozen)
 * and the static livery in `uFleetPaint` (FLEET_PAINT_TEXELS = 6 RGBA32F texels per instance, written once at install):
 *   texel 0 = (topside rgb, name board 0|1) · 1 = (stripe / trim rgb, painted 0|1) · 2 = (deck rgb, phase) ·
 *   3 = (coachroof rgb, painted 0|1) · 4 = (sail dye rgb, mode 0 canvas | 1 dyed | 2 canvas + brand bands |
 *   3 v3 brand cloth; livery.sailDye) · 5 = (v3 brand cloth: trim rgb, motif + 8 × peg header + 64 × dark-cloth
 *   night floor + 128 × far chroma lift; livery.packSailBits; zero otherwise).
 *   The kit's aPaint region picks which one a corner wears; sails wear texel 4 by their sail-plan role (aMeta.z).
 * The vertex shader poses the rig (furl morph, mirror, boom/boom_2 about the gooseneck, jib about its
 * stay) and holds thin rig at a hairline (E27); the fragment tints _BRAND corners and covers, prints the emblem from
 * the atlas onto sail_main (manifest flip rule; sail-plan.ts sizes the roundel inside its sail by hull class, and one
 * on the second sail) by the E04 print law (shaders/print.ts), dyes the sail cloth in the brand colour, and adds
 * cloth seams, sail translucency and the hover rim.
 */
export interface FleetUniforms {
  uFleetData: THREE.IUniform<THREE.DataTexture>;
  uFleetPaint: THREE.IUniform<THREE.DataTexture>;
  uEmblems: THREE.IUniform<THREE.Texture>;
  uHeroEmblems?: THREE.IUniform<THREE.Texture>;
  uHeroSlots?: THREE.IUniform<THREE.Vector2>;
  /** (cols, rows, 1/cols, 1/rows) */
  uEmblemGrid: THREE.IUniform<THREE.Vector4>;
  uWind: THREE.IUniform<number>;
  /** The fleet's decorative clock (s): stands still under reduced motion (rig life, flags, lamp shimmer). */
  uFleetTime: THREE.IUniform<number>;
  /** Wreck Cove epitaph nameboards (alpha = ink) and their grid (cols, rows, 1/cols, 1/rows). */
  uBoards: THREE.IUniform<THREE.Texture>;
  uBoardGrid: THREE.IUniform<THREE.Vector4>;
  /** E04/E27: (CSS viewport height px, effective DPR): the print's size on screen and the rig's hairline floor. */
  uFleetScreen?: THREE.IUniform<THREE.Vector2>;
  /** E04 (O5-I6): the atlas's first monogram slot; from there on a mark is lettering, not a printed logo. */
  uEmblemLetters?: THREE.IUniform<number>;
  /** Coastal SDF texture + bounds + scene center shared from OceanSystem (vertex-only lookup for coastal wave damping). */
  uHullSdf?: THREE.IUniform<THREE.Texture>;
  uHullSdfBounds?: THREE.IUniform<THREE.Vector4>;
  uHullSceneCenter?: THREE.IUniform<THREE.Vector2>;
  /** 1 on the v2 sea (its 470..560 m mainland fade), 0 on v3: moored outer-port hulls stay as calm as their coves. */
  uHullMainlandFade?: THREE.IUniform<number>;
}

const FALLBACK_HULL_SDF = Object.assign(new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1), { needsUpdate: true });

/** Engine teardown: free the stand-in in the renderer going away; the next one uploads it again (as sun-shadow's placeholders). */
export function releaseFleetPlaceholder(): void { FALLBACK_HULL_SDF.dispose(); FALLBACK_HULL_SDF.needsUpdate = true; }

export function createFleetMaterials(mats: HarbourMaterials, u: WorldUniforms, fleet: FleetUniforms): { material: THREE.MeshStandardMaterial; depth: THREE.MeshDepthMaterial } {
  const kit = mats.kit();
  const baseHook = kit.onBeforeCompile.bind(kit);
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0, vertexColors: true, side: THREE.DoubleSide });
  m.name = "hb_fleet";
  fleetUniformRegistry.set(m, fleet);
  const wb = woodblockFleets.get(mats);
  const wbUniforms = wb ? {
    uWbShoals: { value: new THREE.Vector4(...(wb.shoals ?? [0, 0, 1]), wb.shoals ? 1 : 0) },
    uWbExposure: woodblockGlobals.uWbExposure, uWbLadderRef: woodblockGlobals.uWbLadderRef, uAizuriSat: woodblockGlobals.uAizuriSat,
    uWbRimWarm: { value: new THREE.Color(WOODBLOCK_FLEET_RIM.warm) }, uWbRimCool: { value: new THREE.Color(WOODBLOCK_FLEET_RIM.cool) },
    uWbShoalsCanvas: { value: new THREE.Color(WOODBLOCK_SHOALS_INVERSION.canvas) }, uWbShoalsHull: { value: new THREE.Color(WOODBLOCK_SHOALS_INVERSION.hull) },
    uWbClothSun: { value: new THREE.Color(WOODBLOCK_CLOTH.sun) }, uWbClothShade: { value: new THREE.Color(WOODBLOCK_CLOTH.shade) },
    uWbBattenInk: { value: new THREE.Color(WOODBLOCK_CLOTH.batten) }, uWbMonInk: { value: new THREE.Color(WOODBLOCK_CLOTH.mon) },
    uWbLampAmber: { value: new THREE.Color(WOODBLOCK_LAMP_AMBER) },
    // the Atlas sail broadening reads the press's altitude (atlas-glyph.ts; the hull swell itself rides the batch matrix)
    uAtlasMix: woodblockGlobals.uAtlasMix,
  } : null;
  m.onBeforeCompile = (shader, renderer) => {
    baseHook(shader, renderer);
    shader.defines = { ...shader.defines, HB_FLEET: "" };   // world/metal.ts: only unpainted hull trim turns metal
    // (the print and rig uniforms default to a 1000 px DPR-1 screen and no lettering until the fleet binds its own)
    Object.assign(shader.uniforms, {
      uFleetScreen: { value: new THREE.Vector2(1000, 1) }, uEmblemLetters: { value: 1e9 }, uHeroEmblems: fleet.uEmblems, uHeroSlots: { value: new THREE.Vector2(-1, -1) },
      uHullSdf: { value: FALLBACK_HULL_SDF }, uHullSdfBounds: { value: new THREE.Vector4(0, 0, 0, 0) }, uHullSceneCenter: { value: new THREE.Vector2(0, 0) }, uHullMainlandFade: { value: 0 },
    }, fleet,
      { uSunDir: u.uSunDir, uSunColor: u.uSunColor, uTime: fleet.uFleetTime, uLamp: u.uLamp, uRunup: runupUniforms.uRunup });
    if (wbUniforms) Object.assign(shader.uniforms, wbUniforms);
    shader.vertexShader = patch(shader.vertexShader, "#include <batching_pars_vertex>", `#include <batching_pars_vertex>\nuniform float uTime;\n${VERT_PARS}${wb ? WOODBLOCK_FLEET_VERT_PARS : ""}`, { id: "fleet.1.batching_pars_vertex" });
    shader.vertexShader = patch(shader.vertexShader, "#include <beginnormal_vertex>", wb ? WOODBLOCK_FLEET_POSE_CALL : FLEET_POSE_CALL, { id: "fleet.2.beginnormal_vertex" });
    // E27: the rig's hairline floor needs the batch matrix (main's batchingMatrix) for its depth and scale
    shader.vertexShader = patch(shader.vertexShader, "#include <begin_vertex>", wb ? WOODBLOCK_FLEET_BEGIN_VERTEX : FLEET_BEGIN_VERTEX, { id: "fleet.3.begin_vertex" });
    // the kit port derives vHbWorld from instanceMatrix only: add the batch matrix and sample coastal wave damping at world XZ
    shader.vertexShader = patch(shader.vertexShader, "hbW = instanceMatrix * hbW;\n    #endif", "hbW = instanceMatrix * hbW;\n    #endif\n    #ifdef USE_BATCHING\n      hbW = batchingMatrix * hbW;\n    #endif\n    vHullSea.y = hbHullDamp(hbW.xz);", { id: "fleet.4.hbW-instanceMatrix-hbW-endif" });
    shader.fragmentShader = patch(shader.fragmentShader, "#include <common>", `#include <common>\n${FRAG_PARS}\n${HOVER_SHEEN}${wb ? `\n${WOODBLOCK_FLEET_PARS}` : ""}`, { id: "fleet.5.common" });
    shader.fragmentShader = patch(shader.fragmentShader, "float hbRough;", "hbFleetColor(diffuseColor.rgb);\n  hbHullWaterline(diffuseColor.rgb, vHbWorld);\n  float hbRough;", { id: "fleet.6.float-hbRough-" });
    shader.fragmentShader = patch(shader.fragmentShader, "diffuseColor.rgb *= hbPattern(hbPid, hbRough, hbBumpH);", "diffuseColor.rgb *= hbPattern(hbPid, hbRough, hbBumpH);\n  hbFleetSurface(hbRough, hbBumpH);", { id: "fleet.6b.hbFleetSurface" });
    // distance tint: the hovered / selected hull and the pennant keep their colour (world/aerial.ts)
    // (v3: an Atlas-enlarged sail is partly exempt too, so its brand cloth is not washed out to the haze at altitude)
    const keep = "max(smoothstep(0.05, 0.5, vFleetMisc.x), step(0.5, vFleetRig.z) * step(vFleetMisc.z, 0.5))";
    const wbKeep = `max(${keep}, ${ATLAS_SAIL_HAZE_KEEP.toFixed(3)} * smoothstep(${ATLAS_GLYPH_RAMP[0].toFixed(3)}, ${ATLAS_GLYPH_RAMP[1].toFixed(3)}, uAtlasMix) * step(0.5, vFleetMisc.z) * step(vFleetMisc.z, 1.5))`;
    shader.fragmentShader = patch(shader.fragmentShader, "hbAerial(outgoingLight, vHbWorld, 0.0);", `hbAerial(outgoingLight, vHbWorld, ${wb ? wbKeep : keep});`, { id: "fleet.7.hbAerial-outgoingLight-vHbWorld-0-0" });
    shader.fragmentShader = patch(shader.fragmentShader, "#include <normal_fragment_begin>", patch(THREE.ShaderChunk.normal_fragment_begin, "gl_FrontFacing ? 1.0 : - 1.0", "(gl_FrontFacing != (vFleetMisc.y > 0.5)) ? 1.0 : - 1.0", { id: "fleet.9.gl_FrontFacing-1-0-1-0" }), { id: "fleet.8.normal_fragment_begin" });
    shader.fragmentShader = patch(shader.fragmentShader, "#include <opaque_fragment>", wb ? woodblockFleetLighting(FLEET_LIGHTING) : FLEET_LIGHTING, { id: "fleet.10.opaque_fragment" });
  };
  // the kit's own key carries its season and Low-tier (kitKey) switches
  m.customProgramCacheKey = wb ? () => `hb_fleet_wb2_v17_${kit.customProgramCacheKey()}` : () => `hb_fleet_v17_${kit.customProgramCacheKey()}`;
  if (wb) m.userData.wbMrt = true;
  mats.track(m);   // recompiles with the kit's Low-tier switch

  const depth = new THREE.MeshDepthMaterial();
  depth.name = "hb_fleet_depth";
  // E05: inside the handover band (world/shadow-casters.ts) the hulls' depth thins by a world-anchored texel dither
  const fade = castFadeGlsl("uHbFleetFade");
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uFleetData: fleet.uFleetData, uFleetPaint: fleet.uFleetPaint, uTime: fleet.uFleetTime,
      uHbFleetFade: castFadeUniforms.uHbFleetFade, uHbCastPhase: castFadeUniforms.uHbCastPhase });
    shader.vertexShader = patch(shader.vertexShader, "#include <batching_pars_vertex>", `#include <batching_pars_vertex>\n${DEPTH_VERT_PARS}`, { id: "fleet.11.batching_pars_vertex" });
    shader.vertexShader = patch(shader.vertexShader, "#include <begin_vertex>", "vec3 transformed = hbFleetPoseP(position);", { id: "fleet.12.begin_vertex" });
    shader.fragmentShader = patch(shader.fragmentShader, "#include <common>", `#include <common>\n${fade.pars}`, { id: "fleet.13.common" });
    shader.fragmentShader = patch(shader.fragmentShader, "#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>\n  ${fade.discard}`, { id: "fleet.14.clipping_planes_fragment" });
  };
  depth.customProgramCacheKey = () => "hb_fleet_depth_v8";
  return { material: m, depth };
}
