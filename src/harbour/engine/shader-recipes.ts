/** Test/driver fixtures only: never imported by the world runtime. */
import * as THREE from "three";
import { EffectPass, FXAAEffect } from "postprocessing";
import { HarbourMaterials, shaderFeatureKey } from "../world/materials";
import { createWorldUniforms } from "./uniforms";
import { seasonWeights } from "../season/calendar";
import { createFleetMaterials, disableWoodblockFleet, enableWoodblockFleet, type FleetUniforms } from "../fleet/fleet-material";
import { createSelectionRingMaterial } from "../fleet/selection-marks";
import { HouseFlags } from "../fleet/house-flags";
import { CrestFlags } from "../identity/crest-flags";
import { OCEAN_VERT, OCEAN_FRAG, OCEAN_FRAG_WOODBLOCK } from "../ocean/ocean-material";
import { WAKE_DECAY_RGBA_FRAG, WAKE_STATIONARY_VERT, WAKE_STATIONARY_FRAG } from "../ocean/wake";
import { WAKE_COLLAR_VERT, WAKE_COLLAR_FRAG } from "../ocean/wake-collars";
import { WAKE_RIBBON_VERT, WAKE_RIBBON_FRAG } from "../ocean/wake-ribbons";
import { SPRAY_VERT, SPRAY_FRAG } from "../ocean/spray-system";
import { SQUALL_VERT, SQUALL_FRAG } from "../weather/precip";
import { RAINBOW_VERT, RAINBOW_FRAG } from "../weather/rainbow";
import { FSR_VERT, FSR_EASU_FRAG, FSR_RCAS_FRAG } from "./shaders/fsr1";
import { FULLSCREEN_VERT } from "../ocean/gpu-bake";
import { BeamEffect, BeamSystem, ShimmerEffect, HALO_VERT, HALO_FRAG } from "../beam/beam-system";
import { FLAME_VERT, FLAME_FRAG, EMBER_VERT, EMBER_FRAG, GLOW_VERT, GLOW_FRAG, PLUME_VERT, PLUME_FRAG } from "../beam/fire";
import { FLAME_FRAG_WOODBLOCK } from "../beam/shaders/flame";
import { createInkRibbonMaterial, createInkRibbonUniforms } from "../beam/shaders/ink-ribbon";
import { CIVIC_FLAME_VERT, FLAME_FRAG_WOODBLOCK as CIVIC_FLAME_FRAG_WOODBLOCK } from "../civic/fx";
import { getBeamUniforms, type BeamUniforms } from "../beam/uniforms";
import { HarbourBloomEffect, SCRUB_FRAG, WB_BLOOM } from "./post";
import { chainedKitMaterial, posedDepthMaterial } from "../life/figure-kit";
import { createKigoDriftMaterial } from "../life/kigo-drift";
import { CONTACT_FRAG, CONTACT_VERT } from "../world/contact-shadows";
import { createGroundCoverMaterial, createWoodblockRockDepthMaterial } from "../world/groundcover-shader";
import { LighthouseSystem } from "../world/lighthouse-system";
import { WoodblockMaterials } from "../world/woodblock-materials";
import { WoodblockSkyDome } from "../sky/woodblock-sky";
import { HiddenKeylinePass, WoodblockCompositePass, WoodblockFinishEffect, WoodblockMRTPass, WoodblockPaperEffect } from "./woodblock-post";
import type { EngineContext } from "./types";
import { SailReflectionSystem } from "../ocean/sail-reflections";
import { Waterfalls } from "../world/waterfalls";
import { createKoiLagoonMaterial } from "../world/koi-lagoon";
import { TORO_REFLECT_FRAG, TORO_REFLECT_VERT } from "../fleet/toro-nagashi";
import type { WaterfallAnchorV3 } from "../layout/types";
import { ALARM_SCARLET_BAND } from "../world/woodblock-palette";

export type GeometryMode = "static" | "instanced" | "batched";
export interface ShaderRecipe {
  id: string;
  geometry: GeometryMode;
  material: THREE.Material;
}
/** The private LighthouseSystem step that builds the v3 PSI lens program, and the material it leaves. */
interface LensBuilder {
  bindLensGlass(mats: WoodblockMaterials, root: THREE.Object3D, beam: BeamUniforms): void;
  lensMat: THREE.ShaderMaterial | null;
  lensGlass: THREE.Mesh | null;
}

export interface CalendarRecipe { day: number; key: string }

/** SeasonSystem resolves whole calendar days; southern days are a permutation of these same 365 days. */
export function calendarRecipes(): CalendarRecipe[] {
  const u = createWorldUniforms(), mats = new HarbourMaterials(u), seen = new Set<string>(), out: CalendarRecipe[] = [];
  for (let day = 1; day <= 365; day++) {
    u.uSeasonPhase.value = (day - 1) / 365; u.uFoliage.value.set(...seasonWeights(day));
    const key = shaderFeatureKey(mats.featureIdentity());
    if (!seen.has(key)) { seen.add(key); out.push({ day, key }); }
  }
  mats.dispose();
  return out;
}

export function assembleShader(material: THREE.Material): THREE.WebGLProgramParametersWithUniforms {
  const raw = material as THREE.ShaderMaterial;
  const lib = material instanceof THREE.MeshDepthMaterial ? THREE.ShaderLib.depth : THREE.ShaderLib.standard;
  const shader = {
    vertexShader: raw.isShaderMaterial ? raw.vertexShader : lib.vertexShader,
    fragmentShader: raw.isShaderMaterial ? raw.fragmentShader : lib.fragmentShader,
    uniforms: raw.isShaderMaterial ? { ...raw.uniforms } : THREE.UniformsUtils.clone(lib.uniforms),
    defines: { ...raw.defines },
  } as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  return shader;
}

/** Each callback owns a recipe only until it returns; the driver compiles/draws synchronously. */
export function visitShaderRecipes(visit: (recipe: ShaderRecipe) => void): void {
  const u = createWorldUniforms(), mats = new HarbourMaterials(u);
  const texture = new THREE.DataTexture(new Float32Array([0, 0, 0, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  const fleet: FleetUniforms = {
    uFleetData: { value: texture }, uFleetPaint: { value: texture }, uEmblems: { value: texture }, uBoards: { value: texture },
    uEmblemGrid: { value: new THREE.Vector4(1, 1, 1, 1) }, uBoardGrid: { value: new THREE.Vector4(1, 1, 1, 1) },
    uWind: { value: 0.3 }, uFleetTime: { value: 0 },
  };
  const ship = createFleetMaterials(mats, u, fleet);
  const emit = (id: string, material: THREE.Material, geometry: GeometryMode = "static") => visit({ id, material, geometry });
  try {
    for (const calendar of calendarRecipes()) for (const lite of [false, true]) {
      u.uSeasonPhase.value = (calendar.day - 1) / 365; u.uFoliage.value.set(...seasonWeights(calendar.day)); mats.setLite(lite);
      const signature = shaderFeatureKey(mats.featureIdentity());
      // All production kit callers use the default fallback pattern 0; COLOR_0 selects authored patterns at runtime.
      for (const geometry of ["static", "instanced"] as const) {
        emit(`kit/${signature}/${geometry}/colour`, mats.kit(), geometry);
        emit(`kit/${signature}/${geometry}/depth`, mats.kitDepth(), geometry);
      }
      for (const geometry of ["static", "instanced"] as const) emit(`kit/${signature}/${geometry}/predepth`, mats.kitDepth(true), geometry);
      emit(`veg/${signature}/instanced/colour`, mats.vegSolid(), "instanced");
      emit(`veg/${signature}/instanced/depth`, mats.vegDepth(), "instanced");
      emit(`veg/${signature}/instanced/predepth`, mats.vegDepth(true), "instanced");
      emit(`fleet/${signature}/batched/colour`, ship.material, "batched");
    }
    emit("fleet/batched/depth", ship.depth, "batched");
    for (const [name, material] of Object.entries({ window: mats.window(), emissive: mats.emissive(), lens: mats.lens({ value: 1 }), glass: mats.glass() })) {
      emit(`world/${name}`, material);
    }
    const hooks = { vertexHead: "", vertexPose: "", fragmentHead: "// fixture head", emissive: "// fixture emission", uniforms: {} };
    const life = chainedKitMaterial(mats, "identity", hooks), lifeDepth = posedDepthMaterial("identity", hooks);
    emit("life/colour", life, "instanced"); emit("life/depth", lifeDepth, "instanced"); life.dispose(); lifeDepth.dispose();
    const gc = createGroundCoverMaterial(mats);
    try {
      for (const lite of [false, true]) {
        mats.setLite(lite);
        emit(`groundcover/${lite ? "low" : "full"}/colour`, gc.colorMat);
      }
      emit("groundcover/rock-depth", gc.rockDepthMat);
    } finally {
      gc.colorMat.dispose();
      gc.rockDepthMat.dispose();
    }
    const flags = new HouseFlags(u, { texture, grid: fleet.uEmblemGrid.value } as unknown as ConstructorParameters<typeof HouseFlags>[1], 1);
    emit("fleet/flags", flags.mesh.material as THREE.Material, "instanced"); flags.dispose();
    const raw = (id: string, vertexShader: string, fragmentShader: string) => {
      const material = new THREE.ShaderMaterial({ vertexShader, fragmentShader });
      emit(id, material); material.dispose();
    };
    for (const lite of [false, true]) {
      const material = new THREE.ShaderMaterial({ vertexShader: OCEAN_VERT, fragmentShader: OCEAN_FRAG, defines: lite ? { HB_LITE: "" } : {} });
      material.customProgramCacheKey = () => `hb_ocean_${Number(lite)}`;
      emit(`ocean/${lite ? "low" : "full"}`, material); material.dispose();
    }
    raw("ocean/wake-decay-rgba", FULLSCREEN_VERT, WAKE_DECAY_RGBA_FRAG);
    raw("ocean/wake-stationary", WAKE_STATIONARY_VERT, WAKE_STATIONARY_FRAG);
    raw("ocean/wake-collar", WAKE_COLLAR_VERT, WAKE_COLLAR_FRAG);
    raw("ocean/wake-ribbon", WAKE_RIBBON_VERT, WAKE_RIBBON_FRAG);
    raw("ocean/spray", SPRAY_VERT, SPRAY_FRAG);
    raw("weather/squall", SQUALL_VERT, SQUALL_FRAG);
    raw("post/fsr-easu", FSR_VERT, FSR_EASU_FRAG);
    raw("post/fsr-rcas", FSR_VERT, FSR_RCAS_FRAG);
    raw("beam/halo", HALO_VERT, HALO_FRAG);
    for (const [name, vertex, fragment] of [
      ["flame", FLAME_VERT, FLAME_FRAG], ["ember", EMBER_VERT, EMBER_FRAG], ["glow", GLOW_VERT, GLOW_FRAG], ["plume", PLUME_VERT, PLUME_FRAG],
    ]) raw(`beam/${name}`, vertex, fragment);
    // P2-10 v3 sculpted hono flames: the Pharos fire (its v2 vertex stage) and the Burn / Mint fire
    raw("woodblock/flame-pharos", FLAME_VERT, FLAME_FRAG_WOODBLOCK);
    raw("woodblock/flame-civic", CIVIC_FLAME_VERT, CIVIC_FLAME_FRAG_WOODBLOCK);
    // P2-09 v3 ink ribbon: ONE program for the Pharos plume and the Burn / Mint smoke (the material both sites build)
    const ribbon = createInkRibbonMaterial(createInkRibbonUniforms(texture), "hb_wb_ink_ribbon");
    emit("woodblock/ink-ribbon", ribbon); ribbon.dispose();
    raw("world/contact-shadows", CONTACT_VERT, CONTACT_FRAG);
    raw("post/scrub", "varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }", SCRUB_FRAG);
    const camera = new THREE.PerspectiveCamera();
    const beam = new BeamSystem() as unknown as { U: Record<string, THREE.Uniform>; SH: Record<string, THREE.Uniform> };
    const beamPass = new EffectPass(camera, new ShimmerEffect(new Map(Object.entries(beam.SH))), new BeamEffect(new Map(Object.entries(beam.U))));
    beamPass.recompile(); emit("beam/shimmer-shaft", beamPass.fullscreenMaterial); beamPass.dispose();
    const fxaa = new EffectPass(camera, new FXAAEffect());
    fxaa.recompile(); emit("post/fxaa", fxaa.fullscreenMaterial); fxaa.dispose();

    // v2.1 woodblock press: surface, sea, sky, MRT/keyline post and ink-writing overlays, Full and Low (HB_LITE).
    const wbMats = new WoodblockMaterials(u, {
      uPoolTex: { value: texture }, uPoolBounds: { value: new THREE.Vector4() }, uLampFar: { value: 1 },
    });
    try {
      const surfaces = [
        ["arch", wbMats.surface("arch", { objectId: 8 }), "static"],
        ["arch-pattern", wbMats.surface("arch", { objectId: 8, patternAttr: true }), "static"],
        ["arch-instanced", wbMats.surface("arch", { objectAttr: true }), "instanced"],
        ["terrain", wbMats.surface("terrain"), "static"],
        ["foliage", wbMats.surface("foliage", { map: texture, alphaCut: 0.5 }), "static"],
        ["emissive", wbMats.surface("emissive", { role: "lantern" }), "static"],
        ["veg", wbMats.surface("foliage", { veg: true }), "instanced"],
        ["groundcover", wbMats.groundCover(), "instanced"],
      ] as const;
      for (const lite of [false, true]) {
        wbMats.setLite(lite);
        for (const [name, material, geometry] of surfaces) emit(`woodblock/${name}/${lite ? "low" : "full"}`, material, geometry);
      }
      // the Pharos PSI lens patches a surface of its own (hb_pharos_lens_wb), so it follows the surfaces above
      const pharos = new LighthouseSystem() as unknown as LensBuilder;
      pharos.bindLensGlass(wbMats, new THREE.Group(), getBeamUniforms({ services: new Map() } as unknown as EngineContext));
      try {
        for (const lite of [false, true]) {
          wbMats.setLite(lite);
          emit(`woodblock/pharos-lens/${lite ? "low" : "full"}`, pharos.lensMat!);
        }
      } finally { pharos.lensGlass!.geometry.dispose(); }
    } finally { wbMats.dispose(); }
    for (const lite of [false, true]) {
      // Mirrors OceanSystem's woodblock material: HB_LITE arrives through onBeforeCompile at draw time.
      const material = new THREE.ShaderMaterial({ vertexShader: OCEAN_VERT, fragmentShader: OCEAN_FRAG_WOODBLOCK });
      material.customProgramCacheKey = () => `hb_ocean_wb_${Number(lite)}`;
      material.onBeforeCompile = (shader) => { if (lite) shader.defines = { ...shader.defines, HB_LITE: "" }; };
      emit(`woodblock/sea/${lite ? "low" : "full"}`, material);
      material.dispose();
    }
    const sky = new WoodblockSkyDome();
    try {
      for (const lite of [false, true]) {
        sky.setLite(lite);
        emit(`woodblock/sky/${lite ? "low" : "full"}`, sky.material);
      }
    } finally { sky.dispose(); }
    const wbCamera = new THREE.PerspectiveCamera();
    const mrt = new WoodblockMRTPass(new THREE.Scene(), wbCamera);
    try {
      emit("woodblock-post/blit", mrt.fullscreenMaterial as THREE.Material);
      const composite = new WoodblockCompositePass(mrt, wbCamera);
      try {
        for (const lite of [false, true]) {
          composite.setLite(lite);
          emit(`woodblock-post/composite/${lite ? "low" : "full"}`, composite.fullscreenMaterial as THREE.Material);
        }
      } finally { composite.dispose(); }
    } finally { mrt.dispose(); }
    const keyline = new HiddenKeylinePass();
    try { emit("woodblock-post/keyline", keyline.material); } finally { keyline.dispose(); }
    // the two merged passes PostChain.enableWoodblock installs: beacon bloom + finish, and FXAA + washi
    const wbBloom = new HarbourBloomEffect({ luminanceThreshold: WB_BLOOM.threshold, mipmapBlur: true });
    wbBloom.blendMode.blendFunction = WB_BLOOM.blend;
    for (const [name, pass] of [
      ["bloom-finish", new EffectPass(wbCamera, wbBloom, new WoodblockFinishEffect(texture))],
      ["fxaa-paper", new EffectPass(wbCamera, new FXAAEffect(), new WoodblockPaperEffect(texture))],
    ] as const) {
      try { pass.recompile(); emit(`woodblock-post/${name}`, pass.fullscreenMaterial); } finally { pass.dispose(); }
    }
    const wbRockDepth = createWoodblockRockDepthMaterial();
    emit("woodblock/groundcover/rock-depth", wbRockDepth); wbRockDepth.dispose();
    const sail = new SailReflectionSystem();
    try {
      for (const lite of [false, true]) {
        sail.setLite(lite);
        emit(`sail-reflections/${lite ? "low" : "full"}`, sail.material, "instanced");
      }
    } finally { sail.dispose(); }
    const anchor: WaterfallAnchorV3 = {
      id: "garden", top: [-160, 10.6, 67.5], bottom: [-160, 0, 70.6], widthM: 3.5, mistOrigin: [-160, 0.4, 72.6],
    };
    const falls = new Waterfalls([anchor]);
    try {
      for (const lite of [false, true]) {
        falls.setLite(lite);
        for (const material of falls.materials) emit(`waterfalls/ribbon/${lite ? "low" : "full"}`, material);
      }
    } finally { falls.dispose(); }
    for (const lite of [false, true]) {
      const mat = createKoiLagoonMaterial({ x: -160, z: 78, rx: 18, rz: 12, y: 0 }, { lite });
      emit(`woodblock/koi-lagoon/${lite ? "low" : "full"}`, mat);
      mat.dispose();
    }
    const toroRef = new THREE.RawShaderMaterial({ vertexShader: TORO_REFLECT_VERT, fragmentShader: TORO_REFLECT_FRAG, glslVersion: THREE.GLSL3 });
    emit("woodblock/toro-reflect", toroRef, "instanced");
    toroRef.dispose();
    const kigo = createKigoDriftMaterial();
    emit("woodblock/kigo-drift", kigo, "instanced");
    kigo.dispose();
    raw("weather/rainbow", RAINBOW_VERT, RAINBOW_FRAG);
    const ring = createSelectionRingMaterial({ value: new THREE.Vector2(1000, 1) });
    emit("fleet/selection-ring", ring);
    ring.dispose();
    // P2-07 v3 house flags: an opaque Pass-A woodblock solid (its own GLSL), colour + ink on Full, colour only on Low.
    // Last, so the press's MRT state it needs never leaks into an earlier recipe.
    const wbFlags = new HouseFlags(u, { texture, grid: fleet.uEmblemGrid.value } as unknown as ConstructorParameters<typeof HouseFlags>[1], 1,
      undefined, { distress: ALARM_SCARLET_BAND.distressFlagHex });
    const crests = new CrestFlags(texture, u);
    mats.setWoodblockMrt(true);
    try {
      for (const lite of [false, true]) {
        mats.setLite(lite);
        emit(`woodblock/house-flags/${lite ? "low" : "full"}`, wbFlags.mesh.material as THREE.Material, "instanced");
        emit(`woodblock/crest-flags/${lite ? "low" : "full"}`, (crests.group.getObjectByName("identity-crest-flags") as THREE.InstancedMesh).material as THREE.Material, "instanced");
      }
      // Decision #5: the programs v3 ships for every lit solid. The kit, the fleet and the figures write Pass A
      enableWoodblockFleet(mats, { shoals: [0, 0, 60] });
      const wbShip = createFleetMaterials(mats, u, fleet), wbLife = chainedKitMaterial(mats, "identity", hooks);
      try {
        for (const lite of [false, true]) {
          mats.setLite(lite);
          emit(`woodblock/life/${lite ? "low" : "full"}`, wbLife, "instanced");
        }
        for (const calendar of calendarRecipes()) for (const lite of [false, true]) {
          u.uSeasonPhase.value = (calendar.day - 1) / 365; u.uFoliage.value.set(...seasonWeights(calendar.day)); mats.setLite(lite);
          const signature = shaderFeatureKey(mats.featureIdentity());
          for (const geometry of ["static", "instanced"] as const) emit(`woodblock/kit/${signature}/${geometry}`, mats.kit(), geometry);
          emit(`woodblock/fleet/${signature}`, wbShip.material, "batched");
        }
      } finally { wbShip.material.dispose(); wbShip.depth.dispose(); wbLife.dispose(); }
    } finally { disableWoodblockFleet(mats); mats.setWoodblockMrt(false); wbFlags.dispose(); crests.dispose(); }
  } finally { ship.material.dispose(); ship.depth.dispose(); mats.dispose(); texture.dispose(); }
}
