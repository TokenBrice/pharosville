import { hullProportions } from "./proportions";
import * as THREE from "three";
import { vi } from "vitest";
import type { Services } from "../engine/services";
import type { EngineContext } from "../engine/types";
import { createWorldUniforms, type WorldUniforms } from "../engine/uniforms";
import { PH_SAILING } from "../sim/sim";
import { HarbourMaterials } from "../world/materials";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { createFleetMaterials, enableWoodblockFleet, type FleetUniforms, type WoodblockFleetOptions } from "./fleet-material";
import { FleetSystem } from "./fleet-system";
import { RidingLights } from "./riding-lights";

export interface CompileFleetShaderOptions {
  woodblock?: boolean | WoodblockFleetOptions;
  depth?: boolean;
  kitKey?: () => string;
  world?: WorldUniforms;
}

export interface CompiledFleetShader {
  material: THREE.MeshStandardMaterial;
  depth: THREE.MeshDepthMaterial;
  shader: THREE.WebGLProgramParametersWithUniforms;
  depthShader: THREE.WebGLProgramParametersWithUniforms;
  fleet: FleetUniforms;
  dispose: () => void;
}

/** Assemble the fleet colour (and optional depth) shaders without a GL context, disposing materials and textures together. */
export function compileFleetShader(opts: CompileFleetShaderOptions & { depth: false }): Omit<CompiledFleetShader, "depthShader"> & { depthShader: undefined };
export function compileFleetShader(opts?: CompileFleetShaderOptions): CompiledFleetShader;
export function compileFleetShader(opts: CompileFleetShaderOptions = {}) {
  const world = opts.world ?? createWorldUniforms();
  const materials = new HarbourMaterials(createWorldUniforms());
  const kit = materials.kit();
  if (opts.kitKey) kit.customProgramCacheKey = opts.kitKey;
  const mats = { kit: () => kit, kitKey: () => "", track: () => undefined } as unknown as HarbourMaterials;
  if (opts.woodblock) enableWoodblockFleet(mats, opts.woodblock === true ? { shoals: [0, 0, 60] } : opts.woodblock);
  const fleet = (new FleetSystem() as unknown as { uniforms: FleetUniforms }).uniforms;
  const { material, depth } = createFleetMaterials(mats, world, fleet);
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  let depthShader: THREE.WebGLProgramParametersWithUniforms | undefined;
  if (opts.depth !== false) {
    depthShader = { ...THREE.ShaderLib.depth, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
    depth.onBeforeCompile(depthShader, {} as THREE.WebGLRenderer);
  }
  const dispose = () => {
    material.dispose(); depth.dispose(); materials.dispose();
    for (const uniform of [fleet.uFleetData, fleet.uFleetPaint, fleet.uEmblems, fleet.uBoards]) uniform.value.dispose();
  };
  return { material, depth, shader, depthShader, fleet, dispose };
}

export interface FleetTruth {
  stablecoins: { state: string };
  pegSummary: { state: string };
}

export interface FleetFrameFixtureOptions {
  phase: number;
  hi?: number;
  rig?: Record<string, unknown>;
  woodblock?: boolean;
  truth?: FleetTruth | null;
  shadows?: boolean;
  riding?: boolean;
}

const DEFAULT_TRUTH = (): FleetTruth => ({ stablecoins: { state: "current" }, pegSummary: { state: "current" } });

/** One small hull in a minimal headless FleetSystem frame fixture (shared by peg-lamps, woodblock-fleet and visibility tests). */
export function fleetFrameFixture(opts: FleetFrameFixtureOptions) {
  const system = new FleetSystem();
  const mesh = { castShadow: false, setVisibleAt: vi.fn(), setGeometryIdAt: vi.fn(), setMatrixAt: vi.fn<(inst: number, matrix: THREE.Matrix4) => void>() };
  const hasSun = opts.shadows !== undefined;
  const camera = new THREE.PerspectiveCamera(45, 1.5, 1, hasSun ? 2_000_000 : 20_000);
  camera.position.set(0, 50, 100); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  const sun = { key: new THREE.DirectionalLight() };
  sun.key.position.set(1_000_000, 100, 0); sun.key.target.position.set(1_000_000, 0, 0);
  Object.assign(sun.key.shadow.camera, { left: -30, right: 30, bottom: -30, top: 30, near: 1, far: 500 });
  sun.key.shadow.camera.updateProjectionMatrix();
  const variant: Record<string, unknown> = {
    masthead: new THREE.Vector3(0, 6, 0), bowCleat: new THREE.Vector3(4, 1, 0),
    sternCleat: new THREE.Vector3(-4, 1, 0), sternLantern: new THREE.Vector3(-4.5, 2.5, 0), beam: 2,
  };
  const prop = hullProportions("coin");
  const boat = {
    propBeam: prop.beam, propMast: prop.mast, basePaint: new Float32Array(24),
    id: "coin", source: { id: "coin", hullClass: "small" }, inst: 0, variant, scale: 1, loa: 10, beam: 2,
    geomFull: 0, geomLod: 0, geomWreck: 0, geomCur: 0,
    wrecked: false, swing: 0, heel: 0, hi: opts.hi ?? 0, px: 0, pz: 0, vx: 0, vz: 0, seen: true, phi: 0.5, slot: -1,
    brand: new THREE.Color("#5588AA"), flagBrand: new THREE.Color("#5588AA"), visible: false, posed: false, visualRadius: 6,
    dist: 0, reading: true, lit: false, flag: 1, struck: false, mastK: 0, titan: false, cx: 0, cy: 0, cz: 0, r: 5, top: 10,
    swell: new Float64Array(30), dead: false, flog: 0, row: 0, brail: 0, dox: 0, doz: 0, gyaw: 0,
  };
  const model: { boats: Array<{ id: string }>; truth?: FleetTruth } = opts.truth === null
    ? { boats: [{ id: "coin" }] }
    : { boats: [{ id: "coin" }], truth: opts.truth ?? DEFAULT_TRUTH() };
  const ocean = { hullHeights: vi.fn((_x: number, _z: number, _bx: number, _bz: number, _px: number, _pz: number, out: Float64Array) => { out.fill(0); }) };
  const wake = { stamp: vi.fn() };
  const sim = {
    resumeHolding: false, slotOf: () => null, wind: { fromRad: -1, strength: 0.35 }, layout: { slots: [] },
    pose: { count: 1, ids: ["coin"], position: [0, 0, 0], heading: [0], phase: [opts.phase], sailState: [opts.phase === PH_SAILING ? 1 : 0], heel: [0], slot: [-1], lines: [0], event: [0], drift: [0, 0], pitch: [0], outing: [0] },
  };
  const worldUniforms = createWorldUniforms();
  worldUniforms.uWindowGlow.value = 1; // night by default
  const services = new Map<string, unknown>([
    ["model", model], ["sim", sim], ["ocean", ocean], ["wake", wake],
    ["readiness", { revision: 7, boats: 1, prepared: true }],
  ]);
  if (hasSun) services.set("sun", sun);
  const rig = opts.rig ?? { distance: opts.shadows === true ? 100 : opts.shadows === false ? 1000 : 300 };
  const context = {
    camera, renderer: { domElement: { clientHeight: 600 }, getPixelRatio: () => 1 }, rig,
    uniforms: worldUniforms, services: services as Services,
  } as unknown as EngineContext;
  const realRiding = opts.riding !== false ? new RidingLights(createWorldUniforms(), 16) : null;
  if (realRiding && opts.woodblock) realRiding.setLadder(woodblockGlobals.uWbExposure);
  const patch: Record<string, unknown> = {
    ctx: context, mesh, model, modelRevision: 7, boats: [boat], byId: new Map([[boat.id, boat]]),
    logosAsked: true, coveState: "done", lines: { begin() {}, end() {} },
    riding: realRiding ?? { begin() {}, end() {} },
  };
  if (opts.woodblock !== undefined) patch.woodblock = opts.woodblock;
  Object.assign(system, patch);
  const internal = system as unknown as { ensureData(n: number): void; data: Float32Array; uniforms: FleetUniforms };
  internal.ensureData(1);
  const dispose = () => {
    realRiding?.dispose();
    for (const uniform of [internal.uniforms.uFleetData, internal.uniforms.uFleetPaint, internal.uniforms.uEmblems, internal.uniforms.uBoards]) {
      uniform.value.dispose();
    }
  };
  return {
    system, mesh, camera, sun, sim, model, boat, ocean, wake,
    riding: realRiding!,
    context, data: internal.data, uniforms: internal.uniforms, dispose,
  };
}
