import type { Services } from "../engine/services";
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import { preparationMaterial } from "../engine/prepare";
import { TIERS, type QualitySettings } from "../engine/quality";
import { WakeRibbons } from "./wake-ribbons";
import { dawnRibbonShare, MAX_NIGHT_GLINTS, OceanSystem, solarRibbonPigments } from "./ocean-system";
import { moodWeights } from "../world/woodblock-materials";
import { DAWN_HORIZON_ROSE, hexToHsl, inWarmHueGuard, isAlarmScarlet, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import { SDF_COAST_RANGE, sdfMainlandFade } from "./sea-sdf";
import { shoalCoordsCpu } from "./shaders/ocean-disp";
import { OCEAN_FRAG } from "./ocean-material";
import { hullSwellCache, pointSwellCache, SEA_STATES, waveHeight } from "./waves";
import { lampWaveUniforms } from "../lights/lamp-wave";
import { FullscreenPass } from "./gpu-bake";

vi.mock("./textures", () => ({ acquireFxTextures: async () => ({ noise: new THREE.Texture(), release() {} }) }));
const sdfImageMock = vi.hoisted(() => vi.fn());
vi.mock("./sdf-image", () => ({ loadSdfImage: sdfImageMock }));
const defaultSdf = () => ({ width: 1, height: 1, data: new Uint8Array(4), coast: new Uint8Array(1) });
beforeEach(() => { sdfImageMock.mockReset(); sdfImageMock.mockImplementation(async () => defaultSdf()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Evaluate top-level #ifdef/#ifndef/#else/#endif blocks for HB_LITE and count active fragment samplers. */
function countActiveSamplers(src: string, lite: boolean): number {
  const stack: boolean[] = [true];
  let activeSrc = "";
  for (const line of src.split("\n")) {
    const t = line.trim();
    if (t.startsWith("#ifdef HB_LITE")) { stack.push(stack[stack.length - 1]! && lite); continue; }
    if (t.startsWith("#ifndef HB_LITE")) { stack.push(stack[stack.length - 1]! && !lite); continue; }
    if (t.startsWith("#ifdef ") || t.startsWith("#ifndef ")) { stack.push(stack[stack.length - 1]!); continue; }
    if (t.startsWith("#else")) {
      const parent = stack.length >= 2 ? stack[stack.length - 2]! : true;
      stack[stack.length - 1] = parent && !stack[stack.length - 1]!;
      continue;
    }
    if (t.startsWith("#endif")) { if (stack.length > 1) stack.pop(); continue; }
    if (stack[stack.length - 1]) activeSrc += `${line}\n`;
  }
  let total = 0;
  for (const m of activeSrc.matchAll(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?sampler(?:2D|2DArray|Cube|3D)\s+([^;]+);/g)) {
    total += m[1].split(",").filter((s) => s.trim().length > 0).length;
  }
  return total;
}

describe("ocean feature preparation", () => {
  it("prepares full/lite recipes without changing live defines, and compiles zero variants between High and Medium", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const listeners = new Set<(q: QualitySettings) => void>();
    const quality = { tier: "medium", onChange: (fn: (q: QualitySettings) => void) => { listeners.add(fn); return () => listeners.delete(fn); } };
    const ctx = { scene: new THREE.Scene(), uniforms: createWorldUniforms(), services: new Map<string, unknown>([
      ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-10, -10, 10, 10] } }], ["quality", quality],
    ]) as Services } as unknown as EngineContext;
    const system = new OceanSystem(); await system.init(ctx);
    const material = (ctx.scene.getObjectByName("ocean") as THREE.Mesh).material as THREE.ShaderMaterial;
    const ocean = ctx.services.get("ocean")!, defines = { ...material.defines };
    const keys = new Set<string>(), version = material.version;
    for (const season of [0, 1]) for (const tier of ["high", "medium", "low"] as const) {
      ctx.uniforms.uFoliage.value.y = season;
      const liveKey = material.customProgramCacheKey(), restore = ocean.preparationScope(tier);
      const owned = preparationMaterial(material), shader = { ...THREE.ShaderLib.basic, uniforms: {}, defines: {} } as THREE.WebGLProgramParametersWithUniforms;
      owned.onBeforeCompile(shader, {} as THREE.WebGLRenderer); keys.add(owned.customProgramCacheKey()); restore();
      expect("HB_LITE" in shader.defines!).toBe(tier === "low");
      expect(material.customProgramCacheKey()).toBe(liveKey); expect(material.defines).toEqual(defines); expect(material.version).toBe(version);
      owned.dispose();
    }
    expect(keys).toEqual(new Set(["hb_ocean_0", "hb_ocean_1"]));

    // High <-> Medium triggers ZERO material recompiles
    quality.tier = "high";
    for (const fn of listeners) fn(TIERS.high);
    expect(material.version).toBe(version);
    quality.tier = "medium";
    for (const fn of listeners) fn(TIERS.medium);
    expect(material.version).toBe(version);

    // Crossing to Low and back invalidates once per crossing
    for (const [index, tier] of ["low", "medium"].entries()) {
      quality.tier = tier;
      for (const fn of listeners) fn(TIERS[tier as "low" | "medium"]);
      for (const fn of listeners) fn(TIERS[tier as "low" | "medium"]);
      expect(material.version).toBe(version + index + 1);
    }
    system.dispose(ctx);
  });

  it.each(["low", "medium", "high"] as const)("starts %s with the right wake mode/size and rebinds textures on each tier crossing", async (tier) => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const listeners = new Set<(q: QualitySettings) => void>();
    const quality = { tier: tier as string, onChange: (fn: (q: QualitySettings) => void) => { listeners.add(fn); return () => listeners.delete(fn); } };
    const ctx = { scene: new THREE.Scene(), renderer: {} as THREE.WebGLRenderer, uniforms: createWorldUniforms(), services: new Map<string, unknown>([
      ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-1000, -1000, 1000, 1000] } }], ["quality", quality],
    ]) as Services } as unknown as EngineContext;
    const system = new OceanSystem(); await system.init(ctx);
    const material = (ctx.scene.getObjectByName("ocean") as THREE.Mesh).material as THREE.ShaderMaterial;
    const wake = ctx.services.get("wake")!, ocean = ctx.services.get("ocean")!, sizeOf = (texture: THREE.Texture) => (texture.image as { width: number }).width;
    expect(sizeOf(wake.texture)).toBe(1024);
    expect(material.uniforms.uWakeRgba.value).toBe(tier === "low" ? 0 : 1);
    const blit = vi.spyOn(FullscreenPass.prototype, "render").mockImplementation(() => {});
    for (const targetTier of ["low", "medium", "high", "low"] as const) {
      await ocean.prepareTier?.(targetTier);
      quality.tier = targetTier;
      for (const listener of listeners) listener(TIERS[targetTier]);
      expect(sizeOf(wake.texture)).toBe(1024);
      expect(material.uniforms.uWake.value).toBe(wake.texture);
      expect(material.uniforms.uWakeRgba.value).toBe(targetTier === "low" ? 0 : 1);
      expect(material.uniforms.uRibbonsOn.value).toBe(targetTier === "low" ? 0 : 1);
      blit.mockClear();
    }
    system.dispose(ctx);
  });
});

describe("E02 the retired mainland in the CPU sea", () => {
  it("fades the SDF's coast to open water beyond the island's coasts, like the shaders, for hulls and dolphins", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const ctx = { scene: new THREE.Scene(), uniforms: createWorldUniforms(), services: new Map<string, unknown>([
      ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-1000, -1000, 1000, 1000] } }],
    ]) as Services } as unknown as EngineContext;
    const system = new OceanSystem(); await system.init(ctx);
    const ocean = ctx.services.get("ocean")!;
    expect(ocean.coastAt(0, 100)).toBe(-64);
    expect(ocean.coastAt(0, 470)).toBe(-64);
    expect(ocean.coastAt(0, 600)).toBeCloseTo(64, 9);
    expect(ocean.coastAt(-600, 0)).toBeCloseTo(64, 9);
    const mid = ocean.coastAt(515, 0);
    expect(mid).toBeGreaterThan(-64); expect(mid).toBeLessThan(64);
    const s = THREE.MathUtils.smoothstep, damp = s(mid, 0, 34) * 0.9 + 0.1 * s(mid, -2, 2);
    expect(ocean.dampAt(515, 0)).toBeCloseTo(damp, 12);
    expect(ocean.heightAt(0, 100)).toBe(0);
    expect(ocean.heightAt(0, 600)).toBeCloseTo(waveHeight(0, 600, 0, SEA_STATES[1].amp), 12);
    system.dispose(ctx);
  });
});

describe("a fixed point's kept swell (P-PERF)", () => {
  it("gives a buoy the height heightAt gives, at every sea time; a moved point or a new SDF re-takes its damping", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const ctx = { scene: new THREE.Scene(), uniforms: createWorldUniforms(), services: new Map<string, unknown>([
      ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-1000, -1000, 1000, 1000] } }],
    ]) as Services } as unknown as EngineContext;
    const system = new OceanSystem(); await system.init(ctx);
    const ocean = ctx.services.get("ocean")!;
    const internals = system as unknown as { coastR: Uint8Array; time: number };
    const point = pointSwellCache();
    const steps = [[505, 12], [505, 12], [520, -8], [100, 0], "sdf", [100, 0], [505, 12]] as const;
    let worst = 0, water = 0;
    for (const step of steps) {
      if (step === "sdf") { internals.coastR[0] = 255; continue; }
      for (const t of [0, 0.016, 1, 3600.5, 86400.25]) {
        internals.time = t;
        const want = ocean.heightAt(step[0], step[1]);
        worst = Math.max(worst, Math.abs(ocean.heightAt(step[0], step[1], point) - want));
        if (step[0] === 100 && want !== 0) water++;
      }
    }
    expect(worst).toBeLessThan(5e-12);
    expect(water).toBeGreaterThan(0);
    system.dispose(ctx);
  });
});

describe("Painted sea, wake and light fields", () => {
  it("stays strictly within the WebGL2 15/16 fragment sampler budget in both Full (High/Med) and Lite (Low) variants", () => {
    expect(countActiveSamplers(OCEAN_FRAG, false)).toBe(9);
    expect(countActiveSamplers(OCEAN_FRAG, true)).toBe(7);
  });

  it("toggles wakeCollars.enabled on High, exposes dampAt, decouples uDynPoolBounds from uWakeBounds, and binds hero night glints", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    vi.spyOn(FullscreenPass.prototype, "render").mockImplementation(() => {});
    const listeners = new Set<(q: QualitySettings) => void>();
    const quality = { tier: "medium", onChange: (fn: (q: QualitySettings) => void) => { listeners.add(fn); return () => listeners.delete(fn); } };
    const ctx = { scene: new THREE.Scene(), renderer: {} as THREE.WebGLRenderer, uniforms: createWorldUniforms(), services: new Map<string, unknown>([
      ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-500, -500, 500, 500] } }], ["quality", quality],
    ]) as Services } as unknown as EngineContext;
    const system = new OceanSystem(); await system.init(ctx);
    const mat = (ctx.scene.getObjectByName("ocean") as THREE.Mesh).material as THREE.ShaderMaterial;
    const ocean = ctx.services.get("ocean")!;
    const collars = ctx.services.get("wakeCollars")!;
    const ribbons = ctx.services.get("wakeRibbons")!;

    expect(mat.uniforms.uHaze).toBe(ctx.uniforms.uHaze);
    // Reflected decorative pools must follow the same live arrival and dusk controls as their lamps.
    for (const [key, binding] of Object.entries(lampWaveUniforms)) expect(mat.uniforms[key]).toBe(binding);
    expect(OCEAN_FRAG).toContain("hbLampGlow(uWindowGlow, rank)");
    expect(collars.enabled).toBe(false);
    expect(ribbons.active).toBe(true);
    expect(mat.uniforms.uProjGridOn.value).toBe(1);
    quality.tier = "high";
    for (const fn of listeners) fn(TIERS.high);
    expect(collars.enabled).toBe(true);
    expect(ribbons.active).toBe(true);
    expect(mat.uniforms.uProjGridOn.value).toBe(1);
    quality.tier = "low";
    for (const fn of listeners) fn(TIERS.low);
    expect(collars.enabled).toBe(false);
    expect(ribbons.active).toBe(false);
    expect(mat.uniforms.uProjGridOn.value).toBe(0);
    expect(ocean.dampAt(0, 100)).toBe(0);
    expect(ocean.dampAt(0, 600)).toBe(1);

    const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    ocean.bindDynPool?.(tex, 1, [-120, -120, 120, 120]);
    expect(mat.uniforms.uDynPoolTex.value).toBe(tex);
    expect((mat.uniforms.uDynPool.value as THREE.Vector4).x).toBe(1);
    expect((mat.uniforms.uDynPoolBounds.value as THREE.Vector4).toArray()).toEqual([-120, -120, 120, 120]);
    expect((mat.uniforms.uWakeBounds.value as THREE.Vector4).toArray()).toEqual([-500, -500, 500, 500]);

    const pos = Array.from({ length: MAX_NIGHT_GLINTS }, (_, i) => new THREE.Vector4(i * 10, 4, -i * 5, 80));
    const col = Array.from({ length: MAX_NIGHT_GLINTS }, () => new THREE.Vector4(1.2, 0.8, 0.3, 2));
    ocean.bindNightGlints?.(pos, col, 6);
    expect(mat.uniforms.uNightGlintCount.value).toBe(6);
    expect((mat.uniforms.uNightGlintPos.value as THREE.Vector4[])[2].toArray()).toEqual([20, 4, -10, 80]);
    expect((mat.uniforms.uNightGlintCol.value as THREE.Vector4[])[2].toArray()).toEqual([1.2, 0.8, 0.3, 2]);
    ocean.bindNightGlints?.(pos, col, 99);
    expect(mat.uniforms.uNightGlintCount.value).toBe(MAX_NIGHT_GLINTS);

    tex.dispose();
    system.dispose(ctx);
  });

  it("handles aborted init and partial dispose safely without throwing or leaking services", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const ac = new AbortController();
    ac.abort();
    const ctx = {
      signal: ac.signal,
      scene: new THREE.Scene(),
      uniforms: createWorldUniforms(),
      services: new Map<string, unknown>([
        ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-500, -500, 500, 500] } }],
      ]) as Services,
    } as unknown as EngineContext;
    const system = new OceanSystem();
    await expect(system.init(ctx)).rejects.toThrow();
    expect(() => system.dispose(ctx)).not.toThrow();
    expect(ctx.services.get("ocean")).toBeUndefined();
    expect(ctx.services.get("wakeRibbons")).toBeUndefined();
  });
});

describe("Ocean render order and wave sampling", () => {
  it("configures ocean as first transparent draw (renderOrder -10, depthWrite true, NoBlending)", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const ctx = {
      scene: new THREE.Scene(),
      uniforms: createWorldUniforms(),
      services: new Map<string, unknown>([
        ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-500, -500, 500, 500] } }],
      ]) as Services,
    } as unknown as EngineContext;
    const system = new OceanSystem();
    await system.init(ctx);
    const mesh = ctx.scene.getObjectByName("ocean") as THREE.Mesh;
    const mat = mesh.material as THREE.ShaderMaterial;

    expect(mesh.renderOrder).toBe(-10);
    expect(mat.transparent).toBe(true);
    expect(mat.depthWrite).toBe(true);
    expect(mat.depthTest).toBe(true);
    expect(mat.blending).toBe(THREE.NoBlending);
    expect(ctx.scene.getObjectByName("ocean-seabed")).toBeUndefined();
    expect(Object.keys(mat.uniforms).join(" ")).not.toMatch(/u(Cap|Caustic|Fft|Mirror|Planar|Reflect)/);
    system.dispose(ctx);
    expect(ctx.scene.children).toHaveLength(0);
  });

  it("renders live ribbons only for the main colour draw, and releases preparation registrations", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const render = vi.spyOn(WakeRibbons.prototype, "render").mockImplementation(() => {});
    const quality = { tier: "high", onChange: () => () => {} };
    const mainCamera = new THREE.PerspectiveCamera();
    const otherCamera = new THREE.PerspectiveCamera();
    const inputBuffer = new THREE.WebGLRenderTarget(800, 600, { depthBuffer: true });
    const otherTarget = new THREE.WebGLRenderTarget(400, 300, { depthBuffer: true });
    let activeTarget: THREE.WebGLRenderTarget | null = inputBuffer;
    const renderer = { getRenderTarget: () => activeTarget } as THREE.WebGLRenderer;
    const registeredPrep: unknown[] = [];
    const preparation = { register: (entry: unknown) => { registeredPrep.push(entry); return () => { registeredPrep.pop(); }; } };

    const ctx = {
      scene: new THREE.Scene(),
      camera: mainCamera,
      rig: { target: new THREE.Vector3(), distance: 400 },
      composer: { inputBuffer },
      renderer,
      uniforms: createWorldUniforms(),
      services: new Map<string, unknown>([
        ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-500, -500, 500, 500] } }],
        ["quality", quality],
        ["preparation", preparation],
      ]) as Services,
    } as unknown as EngineContext;

    const system = new OceanSystem();
    await system.init(ctx);
    expect(registeredPrep.length).toBeGreaterThan(0);

    const mesh = ctx.scene.getObjectByName("ocean") as THREE.Mesh;
    const mat = mesh.material as THREE.ShaderMaterial;
    const ocean = ctx.services.get("ocean")!;
    const trigger = (cam: THREE.Camera) => mesh.onBeforeRender(renderer, ctx.scene, cam, mesh.geometry, mat, null as unknown as THREE.Group);

    trigger(mainCamera);
    trigger(otherCamera);
    activeTarget = otherTarget;
    trigger(mainCamera);
    activeTarget = inputBuffer;
    const restore = ocean.preparationScope("high");
    trigger(mainCamera);
    restore();
    expect(render).toHaveBeenCalledTimes(1);
    trigger(mainCamera);
    expect(render).toHaveBeenCalledTimes(2);
    system.dispose(ctx);
    expect(registeredPrep).toHaveLength(0);
    inputBuffer.dispose();
    otherTarget.dispose();
  });

  it("defers the projected grid, ribbons and spray on Low startup", async () => {
    vi.resetModules();
    vi.stubGlobal("location", { search: "", hash: "" });
    vi.doMock("../engine/extras", () => ({ extraEnabled: () => true }));
    vi.doMock("./projected-grid", () => { throw new Error("projected-grid loaded on low"); });
    vi.doMock("./wake-ribbons", () => { throw new Error("wake-ribbons loaded on low"); });
    vi.doMock("./spray-system", () => { throw new Error("spray-system loaded on low"); });
    try {
      const { OceanSystem: FreshOceanSystem } = await import("./ocean-system");
      const quality = { tier: "low" as const, dpr: 1, onChange: () => () => {} };
      const ctx = {
        scene: new THREE.Scene(),
        uniforms: createWorldUniforms(),
        services: new Map<string, unknown>([
          ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-500, -500, 500, 500] } }],
          ["quality", quality],
        ]) as Services,
      } as unknown as EngineContext;
      const system = new FreshOceanSystem();
      await system.init(ctx);
      const mat = (ctx.scene.getObjectByName("ocean") as THREE.Mesh).material as THREE.ShaderMaterial;
      expect(mat.uniforms.uProjGridOn.value).toBe(0);
      expect(mat.uniforms.uRibbonsOn.value).toBe(0);
      system.dispose(ctx);
    } finally {
      vi.doUnmock("../engine/extras");
      vi.doUnmock("./projected-grid");
      vi.doUnmock("./wake-ribbons");
      vi.doUnmock("./spray-system");
      vi.resetModules();
    }
  });

  it("keeps CPU buoyancy shoaling continuous across shipped shoreline texel boundaries (bilinear + mip2 parity)", async () => {
    const { default: sharp } = await import("sharp");

    vi.stubGlobal("location", { search: "", hash: "" });
    const layout = (await import("../data/layout.json")).default as unknown as {
      version?: number;
      bounds: { min: [number, number, number]; max: [number, number, number] };
      sea: { bounds: [number, number, number, number] };
    };
    const webpPath = new URL("../../../public/harbour/sea-sdf.webp", import.meta.url).pathname;
    const { data: raw, info } = await sharp(webpPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const w = info.width, h = info.height, row = w * 4;
    const sdfData = new Uint8Array(w * h * 4);
    const coastR = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) sdfData.set(raw.subarray((h - 1 - j) * row, (h - j) * row), j * row);
    for (let i = 0; i < coastR.length; i++) coastR[i] = sdfData[i * 4];

    const ctx = {
      scene: new THREE.Scene(),
      uniforms: createWorldUniforms(),
      services: new Map<string, unknown>([
        ["layout", layout],
        ["quality", { tier: "high", dpr: 1.5, onChange: () => () => {} }],
      ]) as Services,
    } as unknown as EngineContext;
    const system = new OceanSystem();
    await system.init(ctx);
    const ocean = ctx.services.get("ocean")!;
    const priv = system as unknown as {
      sdfTex: THREE.DataTexture;
      sdfData: Uint8Array;
      coastR: Uint8Array;
      sdfSize: number;
      buildSdfMipmaps: () => void;
      evalShoalAt: (x: number, z: number, out: [number, number, number]) => number;
      time: number;
      seaU: { value: THREE.Vector4 };
    };
    priv.sdfData = sdfData;
    priv.coastR = coastR;
    priv.sdfSize = w;
    priv.buildSdfMipmaps();
    priv.time = 12.0;
    priv.seaU.value.set(0.85, 0.9, 1, 1);

    // GPU uSdf uses the exact CPU-built RGBA8 mipmap chain (generateMipmaps = false) so mip-2 bytes match 1:1
    const mips = priv.sdfTex.mipmaps as unknown as Array<{ data: Uint8Array; width: number; height: number }>;
    expect(priv.sdfTex.generateMipmaps).toBe(false);
    expect(mips.length).toBe(Math.log2(w) + 1);
    expect(mips[0]!.width).toBe(w);
    expect(mips[2]!.width).toBe(w >> 2);
    expect(mips[mips.length - 1]!.width).toBe(1);

    // Independent GLSL float32 reference reading the exact GPU-uploaded mip-0 and mip-2 RGBA8 buffers
    const f32 = Math.fround;
    const sampleGpuRgba8 = (mip: { data: Uint8Array; width: number; height: number }, u: number, v: number, ch: number) => {
      const m = mip.width;
      const sx = f32(Math.max(0, Math.min(m - 1, f32(Math.max(0, Math.min(1, u)) * m - 0.5))));
      const sz = f32(Math.max(0, Math.min(m - 1, f32(Math.max(0, Math.min(1, v)) * m - 0.5))));
      const x0 = Math.floor(sx), z0 = Math.floor(sz);
      const x1 = Math.min(m - 1, x0 + 1), z1 = Math.min(m - 1, z0 + 1);
      const tx = f32(sx - x0), tz = f32(sz - z0);
      const d = mip.data;
      const v00 = f32(d[((z0 * m + x0) << 2) + ch] / 255);
      const v10 = f32(d[((z0 * m + x1) << 2) + ch] / 255);
      const v01 = f32(d[((z1 * m + x0) << 2) + ch] / 255);
      const v11 = f32(d[((z1 * m + x1) << 2) + ch] / 255);
      const top = f32(v00 + (v10 - v00) * tx);
      const bot = f32(v01 + (v11 - v01) * tx);
      return f32(top + (bot - top) * tz);
    };
    const [bx0, bz0, bx1, bz1] = layout.sea.bounds;
    const bw = bx1 - bx0, bh = bz1 - bz0;
    const scx = (layout.bounds.min[0] + layout.bounds.max[0]) / 2;
    const scz = (layout.bounds.min[2] + layout.bounds.max[2]) / 2;
    const gpuShoalRef = (x: number, z: number): [number, number, number] => {
      const u = (x - bx0) / bw, v = (z - bz0) / bh;
      // v3 has no retired mainland: the woodblock sea shader drops the 470..560 m radial fade (surface.ts `local`)
      const mf = layout.version === 3 ? 0 : sdfMainlandFade(x, z, scx, scz);
      const r0 = sampleGpuRgba8(mips[0]!, u, v, 0);
      const g0 = sampleGpuRgba8(mips[0]!, u, v, 1);
      const coast = ((r0 + (1 - r0) * mf) - 0.5) * SDF_COAST_RANGE;
      const depth = (g0 + (1 - g0) * mf) * 40;
      const eS = 0.004;
      const gx = f32(sampleGpuRgba8(mips[2]!, u + eS, v, 0) - sampleGpuRgba8(mips[2]!, u - eS, v, 0));
      const gz = f32(sampleGpuRgba8(mips[2]!, u, v + eS, 0) - sampleGpuRgba8(mips[2]!, u, v - eS, 0));
      const gl = f32(Math.hypot(gx, gz));
      const gFade = THREE.MathUtils.smoothstep(gl, 0.002, 0.008);
      const snx = gl > 1e-4 ? f32((gx / gl) * gFade) : 0;
      const snz = gl > 1e-4 ? f32((gz / gl) * gFade) : 0;
      const out: [number, number, number] = [0, 0, 0];
      return shoalCoordsCpu(x, z, depth, coast, snx, snz, out);
    };

    // Shipped v3 shorelines across the archipelago (the Shoals shelf first: the strongest shoaling on the chart).
    // Each must genuinely shoal (inside the 0..28 m coastal band with a live shoalK) so the parity is not vacuous,
    // and the CPU buoyancy must match the GPU-uploaded RGBA8 mip-0 / mip-2 reference.
    expect(layout.version).toBe(3);
    const shorePts: Array<[number, number]> = [[-282, -200], [-260, -134], [296, -178], [326, 364], [-518, 152], [-252, 356], [262, -398], [-44, -94], [572, 24]];
    for (const [px, pz] of shorePts) {
      const cpuPt: [number, number, number] = [0, 0, 0];
      const coast = priv.evalShoalAt(px, pz, cpuPt);
      expect(coast, `coast at ${px},${pz}`).toBeGreaterThan(0);
      expect(coast, `coast at ${px},${pz}`).toBeLessThan(28);
      expect(cpuPt[2], `shoalK at ${px},${pz}`).toBeGreaterThan(0.02);
      const gpuPt = gpuShoalRef(px, pz);
      expect(Math.hypot(cpuPt[0] - gpuPt[0], cpuPt[1] - gpuPt[1]), `parity at ${px},${pz}`).toBeLessThan(1e-3);
      expect(cpuPt[2]).toBeCloseTo(gpuPt[2], 4);
    }

    // Shoals shoreline crossing of a mip-2 texel centre / mip-0 texel edge at x = -280.5 m (0.75 m texels from -768)
    const zCross = -201.13;
    const xEdge = -280.5;
    const a: [number, number, number] = [0, 0, 0];
    const b: [number, number, number] = [0, 0, 0];
    const crossCoast = priv.evalShoalAt(xEdge - 0.005, zCross, a);
    expect(crossCoast).toBeGreaterThan(0);
    expect(crossCoast).toBeLessThan(28);
    expect(a[2]).toBeGreaterThan(0.2);
    priv.evalShoalAt(xEdge + 0.005, zCross, b);
    expect(b[0]).toBeGreaterThan(a[0]);
    expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeLessThan(0.05);

    const cache = hullSwellCache(), heights = new Float64Array(5);
    for (const sea of SEA_STATES) {
      priv.seaU.value.x = sea.amp;
      for (const x of [xEdge, -282, 50, 750]) {
        ocean.hullHeights(x, zCross, 8, 3, -1, 2, heights, cache);
        const samples = [[x, zCross], [x + 8, zCross + 3], [x - 8, zCross - 3], [x - 1, zCross + 2], [x + 1, zCross - 2]];
        samples.forEach(([sx, sz], i) => {
          const [wx, wz, shoalK] = gpuShoalRef(sx, sz);
          const expected = waveHeight(wx, wz, priv.time, sea.amp) * ocean.dampAt(sx, sz) * (1 + 0.24 * shoalK);
          expect(heights[i]).toBeCloseTo(expected, 4);
          expect(heights[i]).toBeCloseTo(ocean.heightAt(sx, sz), 8);
        });
      }
    }

    // Fine 0.01 m sweep across [-281.5, -279.5] (two mip-0 edges, one mip-2 centre) verifying monotonic shoal X and smooth buoyancy height
    let prevH = ocean.heightAt(xEdge - 1, zCross);
    priv.evalShoalAt(xEdge - 1, zCross, a);
    for (let x = xEdge - 0.99; x <= xEdge + 0.9999; x += 0.01) {
      priv.evalShoalAt(x, zCross, b);
      expect(b[0] - a[0], `x=${x.toFixed(2)}`).toBeGreaterThan(0.002);
      const hNow = ocean.heightAt(x, zCross);
      expect(Math.abs(hNow - prevH), `h at x=${x.toFixed(2)}`).toBeLessThan(0.025);
      a[0] = b[0]; a[1] = b[1]; a[2] = b[2];
      prevH = hNow;
    }

    system.dispose(ctx);
  }, 30_000);
});

describe("woodblock sea: the engraved PSI arc tracks the live reading", () => {
  it("starts off and follows unknown → current → banked/stale → recovery every frame", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    type Readings = { psi: { lit: boolean; score: number | null; reach: number; stale?: boolean } } | undefined;
    const services = new Map<string, unknown>([
      ["layout", { version: 3, bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-10, -10, 10, 10] } }],
    ]);
    const ctx = { scene: new THREE.Scene(), uniforms: createWorldUniforms(), services: services as Services } as unknown as EngineContext;
    const system = new OceanSystem(); await system.init(ctx);
    const material = (ctx.scene.getObjectByName("ocean") as THREE.Mesh).material as THREE.ShaderMaterial;
    const psiOn = () => material.uniforms.uPsiOn!.value as number;
    const step = (r: Readings) => {
      if (r) services.set("readings", r); else services.delete("readings");
      (system as unknown as { updateWoodblock(c: EngineContext): void }).updateWoodblock(ctx);
      return psiOn();
    };
    expect(psiOn()).toBe(0);                                                                       // default: no fictitious reach
    expect(step(undefined)).toBe(0);                                                               // unknown: no readings yet
    expect(step({ psi: { lit: false, score: null, reach: 0 } })).toBe(0);                          // unknown reading
    expect(step({ psi: { lit: true, score: 91, reach: 320 } })).toBe(1);                           // current
    expect(step({ psi: { lit: false, score: null, reach: 0 } })).toBe(0);                          // stale → banked lantern
    expect(step({ psi: { lit: true, score: 91, reach: 320, stale: true } })).toBe(0);              // flagged stale
    expect(step({ psi: { lit: true, score: 88, reach: 300 } })).toBe(1);                           // recovery
    system.dispose(ctx);
  });
});

describe("woodblock sea: the Koi Lagoon hole", () => {
  it("seeds uWbKoiHole from the Stroll Garden's hole and follows setKoiLagoon (null disables: 1/rx = 0)", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const hole: Array<[number, number]> = [[-178, 80], [-160, 68], [-142, 80], [-160, 92]];
    const services = new Map<string, unknown>([
      ["layout", { version: 3, bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-10, -10, 10, 10] },
        islands: [{ id: "stroll-garden", land: [{ holes: [hole] }] }] }],
    ]);
    const ctx = { scene: new THREE.Scene(), uniforms: createWorldUniforms(), services: services as Services } as unknown as EngineContext;
    const system = new OceanSystem(); await system.init(ctx);
    const material = (ctx.scene.getObjectByName("ocean") as THREE.Mesh).material as THREE.ShaderMaterial;
    const u = () => (material.uniforms.uWbKoiHole!.value as THREE.Vector4).toArray();
    expect(u()).toEqual([-160, 80, 1 / 18, 1 / 12]);
    const svc = ctx.services.get("ocean")!;
    svc.setKoiLagoon!(null);
    expect(u()).toEqual([0, 0, 0, 0]);
    svc.setKoiLagoon!({ x: 5, z: -4, rx: 10, rz: 4 });
    expect(u()).toEqual([5, -4, 0.1, 0.25]);
    svc.setKoiLagoon!({ x: 5, z: -4, rx: 0, rz: 4 });                 // degenerate: off, never an infinite hole
    expect(u()[2]).toBe(0);
    system.dispose(ctx);
  });
});

describe("worker-decoded SDF mip binding", () => {
  it("binds the exact returned mip chain and mip-2 bytes to GPU and CPU with generation disabled", async () => {
    vi.stubGlobal("location", { search: "", hash: "" });
    const data = new Uint8Array(4 * 4 * 4).fill(255);
    const mips = [
      { data, width: 4, height: 4 },
      { data: new Uint8Array(2 * 2 * 4).fill(200), width: 2, height: 2 },
      { data: new Uint8Array(1 * 1 * 4).fill(120), width: 1, height: 1 },
    ];
    sdfImageMock.mockResolvedValueOnce({ width: 4, height: 4, data, coast: new Uint8Array(16).fill(255), mipmaps: mips });
    const ctx = { scene: new THREE.Scene(), uniforms: createWorldUniforms(), services: new Map<string, unknown>([
      ["layout", { bounds: { min: [-10, 0, -10], max: [10, 10, 10] }, sea: { bounds: [-10, -10, 10, 10] } }],
    ]) as Services } as unknown as EngineContext;
    const system = new OceanSystem(); await system.init(ctx);
    const priv = system as unknown as { sdfTex: THREE.DataTexture; coastMip2Data: Uint8Array; coastMip2Size: number };
    expect(priv.sdfTex.generateMipmaps).toBe(false);
    expect(priv.sdfTex.mipmaps as unknown).toBe(mips);
    expect((priv.sdfTex.mipmaps as unknown as typeof mips)[0]!.data).toBe(data);
    expect(priv.coastMip2Data).toBe(mips[2]!.data);
    expect(priv.coastMip2Size).toBe(1);
    system.dispose(ctx);
  });
});

describe("woodblock solar reflection ribbon: dawn rose-pearl vs dusk gold", () => {
  it("weighs dawn's pigment by the light clock's dawn plate (moodWeights().dawn, no storm)", () => {
    for (const night of [0, 0.2, 0.55, 0.7, 0.9, 1]) for (const sunY of [-0.05, 0.05, 0.12, 0.2, 0.3, 0.36, 0.6]) for (const hour of [6, 11.9, 12, 18]) {
      expect(dawnRibbonShare({ night, sunY, hour })).toBeCloseTo(moodWeights({ night, sunY, hour }).dawn, 9);
    }
  });

  it("prints a distinct ribbon at equal sun elevations, dawn vs dusk, every in-between pigment One Warm-Hue safe", () => {
    const deep = new THREE.Color(), pale = new THREE.Color();
    for (const sunY of [0.05, 0.15, 0.25]) {
      solarRibbonPigments(dawnRibbonShare({ night: 0, sunY, hour: 18 }), deep, pale);
      const dusk = [deep.getHexString(), pale.getHexString()];
      solarRibbonPigments(dawnRibbonShare({ night: 0, sunY, hour: 6.5 }), deep, pale);
      const dawn = [deep.getHexString(), pale.getHexString()];
      // dusk keeps its liquid gold over paperRim exactly; dawn turns toward the rose-pearl
      expect(`#${dusk[0]}`).toBe(WOODBLOCK_TOKENS.seaDuskGold);
      expect(`#${dusk[1]}`).toBe(WOODBLOCK_TOKENS.paperRim);
      expect(dawn[0]).not.toBe(dusk[0]);
      expect(dawn[1]).not.toBe(dusk[1]);
      expect(hexToHsl(`#${dawn[0]}`).s).toBeLessThan(hexToHsl(WOODBLOCK_TOKENS.seaDuskGold).s);   // settling toward the pearl
    }
    // a full dawn plate prints dawn's own #d8b9a8 (S 0.38), and a paler pearl crest at its hue
    solarRibbonPigments(1, deep, pale);
    expect(`#${deep.getHexString()}`).toBe(DAWN_HORIZON_ROSE);
    expect(Math.abs(hexToHsl(`#${pale.getHexString()}`).hDeg - hexToHsl(DAWN_HORIZON_ROSE).hDeg)).toBeLessThan(1.5);
    expect(hexToHsl(`#${pale.getHexString()}`).s).toBeLessThanOrEqual(0.44);
    // the whole blend (0 < w <= 1) stays outside the warm-hue guard and the One Scarlet band
    for (let w = 0.01; w <= 1.0001; w += 0.01) {
      solarRibbonPigments(w, deep, pale);
      for (const c of [deep, pale]) {
        const hex = `#${c.getHexString()}`;
        expect(inWarmHueGuard(hex), `${w.toFixed(2)} ${hex}`).toBe(false);
        expect(isAlarmScarlet(hex)).toBe(false);
      }
    }
  });
});
