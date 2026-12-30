import type { Services } from "../engine/services";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  BEAD_CORE_AA, BEAD_RINGS, DECOR_BEAM_LIFT, DECOR_HOUSING_CAP, DECOR_LANTERN_CAP, DECOR_OUTER_CAP, DECOR_REFLECTION_CAP,
  DECOR_WICK_CAP, GLINT_ATLAS_RESERVE, GLINT_REACH_M, LEGACY_GLINT_REACH, LightsSystem, OCEAN_GLINT_FOLD, OUTER_CORE_PX,
  OVERVIEW_LAMPS, POINT_BUDGET, POOL_SETTLE_S, WICK_CORE_PX, beadAttr, decorativeBeadPeak, decorativeSpriteGain,
  glintLumaCap, glintReachFor, isArchLamp, lampFar, pointBudget,
} from "./lights-system";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { EMISSIVE_CAPS, EMISSIVE_ROLES, emissiveAfterHaze, WB_DECOR_RUNG, WB_FINISHED_BEACON, woodblockGlobals } from "../world/shaders/woodblock";
import { woodblockSoftclipRgb } from "../engine/woodblock-post";
import { getLightsStore, KINDS, LANTERN_HONEY, PHAROS_WAVE } from "./lights-service";
import { hexToHsl, inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";
import { OUTER_LANTERNS, PortMonuments, outerLanternFogScale, type PortMonumentContext } from "../world/port-monuments";
import { lampWaveUniforms } from "./lamp-wave";
import { CameraRig } from "../engine/camera-rig";
import { TIERS } from "../engine/quality";
import { createWorldUniforms } from "../engine/uniforms";
import type { EngineContext, PreparationEntry, PreparationService } from "../engine/types";
import type { QualitySettings } from "../engine/quality";

function lightContext(tier: keyof typeof TIERS = "medium") {
  const camera = new THREE.PerspectiveCamera();
  const scene = new THREE.Scene();
  let changed: ((settings: QualitySettings, dpr: number) => void) | undefined;
  const unsubscribe = vi.fn();
  const quality = { settings: TIERS[tier], onChange: (fn: typeof changed) => { changed = fn; return unsubscribe; } };
  const renderer = {
    domElement: { height: 700 }, getRenderTarget: () => null,
    getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    getClearColor: (out: THREE.Color) => out.setRGB(0, 0, 0), getClearAlpha: () => 1,
    setRenderTarget: vi.fn(), setClearColor: vi.fn(), clear: vi.fn(), render: vi.fn(),
  };
  const ctx = {
    camera, scene, renderer, rig: new CameraRig(camera), uniforms: createWorldUniforms(),
    services: new Map<string, unknown>([["motion", { reduced: false }], ["quality", quality], ["materials", { pool: { uPoolTex: { value: null }, uPoolBounds: { value: new THREE.Vector4() }, uLampFar: { value: 1 } } }]]) as Services,
  } as unknown as EngineContext;
  return { ctx, unsubscribe, publish: (settings: QualitySettings) => { quality.settings = settings; changed?.(settings, 1); } };
}

function setLayout(ctx: EngineContext, version: 2 | 3, half = 500, lights: unknown[] = []) {
  (ctx.services as Map<string, unknown>).set("layout", { version, lights, bounds: { min: [-half, 0, -half], max: [half, 0, half] } });
}

function nightGlintContext(opts: { version?: 2 | 3; half?: number; ground?: boolean; tier?: keyof typeof TIERS } = {}) {
  const base = lightContext(opts.tier ?? "high");
  const bindNightGlints = vi.fn();
  base.ctx.services.set("ocean", { bindNightGlints } as never);
  if (opts.ground !== false) {
    // Ground field: z <= 0 is open water (-2 m), z > 0 is inland (+4 m)
    base.ctx.services.set("ground", {
      texture: new THREE.DataTexture(new Uint8Array(4), 1, 1),
      bounds: [-200, -200, 200, 200],
      heightAt: (_x: number, z: number) => (z <= 0 ? -2 : 4),
    } as never);
  }
  if (opts.version !== undefined) setLayout(base.ctx, opts.version, opts.half ?? 200);
  return { ...base, bindNightGlints };
}

describe("light quality and zero glow visibility", () => {
  it("keeps sixteen shader slots while promoting only the tier budget with identical light values", () => {
    const { ctx, publish, unsubscribe } = lightContext();
    const lights = new LightsSystem();
    lights.init(ctx);
    ctx.rig.distance = 650; // the landing keeps the tier's whole budget (E09)
    const points = ctx.scene.children.filter((object) => object instanceof THREE.PointLight);
    const store = getLightsStore(ctx);
    for (let i = 0; i < 20; i++) store.add("lamp", [i * 3, 4, i * 2]);
    ctx.uniforms.uWindowGlow.value = 1;
    lights.update({ elapsed: 0, delta: 0, nowMs: 0 }, ctx);
    expect(points).toHaveLength(16);
    expect(points.filter((point) => point.visible)).toHaveLength(16);
    expect(points.filter((point) => point.intensity > 0)).toHaveLength(8);
    const firstFour = points.slice(0, 4).map((point) => ({
      position: point.position.toArray(), color: point.color.toArray(), distance: point.distance, intensity: point.intensity,
    }));
    for (const tier of ["low", "high", "medium", "low"] as const) {
      publish(TIERS[tier]);
      // A direct render between publication and update must not retain out-of-budget light.
      expect(points.slice(TIERS[tier].pointLights).every((point) => point.intensity === 0)).toBe(true);
      lights.update({ elapsed: 0, delta: 0, nowMs: 0 }, ctx);
      expect(points.filter((point) => point.visible)).toHaveLength(16);
      expect(points.filter((point) => point.intensity > 0)).toHaveLength(TIERS[tier].pointLights);
      expect(points.slice(0, 4).map((point) => ({
        position: point.position.toArray(), color: point.color.toArray(), distance: point.distance, intensity: point.intensity,
      }))).toEqual(firstFour);
      expect(points.slice(TIERS[tier].pointLights).every((point) => point.userData.base === 0)).toBe(true);
    }
    lights.dispose(ctx);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("P0-14: Wreck Cove's 22 lanterns pool and bead but never take a PointLight; the 16 slots stay mounted for the lamps", () => {
    expect(KINDS.cove_lantern.point).toBe(0);
    expect(KINDS.cove_lantern.pool).toBeGreaterThan(0);
    expect(KINDS.cove_lantern.sprite).toBeGreaterThan(0);
    const { ctx } = lightContext("high");
    const lights = new LightsSystem();
    lights.init(ctx);
    ctx.rig.distance = 650;
    const points = ctx.scene.children.filter((object): object is THREE.PointLight => object instanceof THREE.PointLight);
    const store = getLightsStore(ctx);
    // the cove's 22 lanterns crowd round the camera target; the town's lamps stand further off
    for (let i = 0; i < 22; i++) store.add("cove_lantern", [i * 0.6, 1.5, 0]);
    for (let i = 0; i < 4; i++) store.add("lamp", [200 + i * 5, 4, 200]);
    ctx.uniforms.uWindowGlow.value = 1;
    lights.update({ elapsed: 0, delta: 0, nowMs: 0 }, ctx);
    expect(points).toHaveLength(16);
    expect(points.filter((point) => point.visible)).toHaveLength(16);
    const lit = points.filter((point) => point.intensity > 0);
    expect(lit).toHaveLength(4);
    for (const point of lit) expect(point.position.x).toBeGreaterThanOrEqual(200);
    lights.dispose(ctx);
  });

  it("skips only exactly zero glow, retaining every nonzero dawn/dusk contribution", () => {
    const { ctx } = lightContext();
    const lights = new LightsSystem();
    lights.init(ctx);
    const sprites = ctx.scene.getObjectByName("harbour-light-sprites") as THREE.Mesh;
    const pillars = ctx.scene.getObjectByName("harbour-light-pillars") as THREE.Mesh;
    for (const glow of [0, 1e-12, 0.01, 0.55, 1, 0]) {
      ctx.uniforms.uWindowGlow.value = glow;
      lights.update({ elapsed: 0, delta: 0, nowMs: 0 }, ctx);
      expect(sprites.visible).toBe(glow !== 0);
      expect(pillars.visible).toBe(glow !== 0);
    }
    expect((sprites.material as THREE.Material).depthWrite).toBe(false);
    expect((pillars.material as THREE.Material).depthWrite).toBe(false);
    lights.dispose(ctx);
  });

  it("borrows the ground texture for pillar masking without disposing its owner's target", () => {
    const { ctx } = lightContext();
    const target = new THREE.WebGLRenderTarget(2, 2);
    const dispose = vi.fn(() => target.dispose());
    ctx.services.set("ground", {
      texture: target.texture, bounds: [0, 0, 2, 2], size: 2,
      heights: new Float32Array(4), heightAt: () => -8, dispose,
    });
    const lights = new LightsSystem();
    lights.init(ctx);
    const pillars = ctx.scene.getObjectByName("harbour-light-pillars") as THREE.Mesh;
    expect((pillars.material as THREE.ShaderMaterial).uniforms.uGround.value).toBe(target.texture);
    lights.dispose(ctx);
    expect(dispose).not.toHaveBeenCalled();
    dispose();
  });
});

describe("B11 pool resizing", () => {
  const poolOf = (lights: LightsSystem) => (lights as unknown as { poolRT: THREE.WebGLRenderTarget }).poolRT;

  it("starts Low at 1024² and prepares the copy against the actual target", () => {
    const { ctx } = lightContext("low"), entries: PreparationEntry[] = [], off = vi.fn();
    ctx.services.set("preparation", { register: (entry: PreparationEntry) => { entries.push(entry); return off; } } as unknown as PreparationService);
    const lights = new LightsSystem(); lights.init(ctx);
    expect([poolOf(lights).width, poolOf(lights).height]).toEqual([1024, 1024]);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.target())).toEqual([poolOf(lights), poolOf(lights)]);
    const copy = (entries[1].root.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(copy.name).toBe("hb_pool_resize");
    lights.dispose(ctx); expect(off).toHaveBeenCalledTimes(2);
  });

  it("guards dispose after a partial/absent init and disposes the pool program", () => {
    const { ctx } = lightContext();
    expect(() => new LightsSystem().dispose(ctx)).not.toThrow();
    const lights = new LightsSystem(); lights.init(ctx);
    const poolMat = (lights as unknown as { poolMat: THREE.ShaderMaterial }).poolMat;
    const disposePool = vi.spyOn(poolMat, "dispose");
    lights.dispose(ctx);
    expect(disposePool).toHaveBeenCalledOnce();
  });

  it("copies full RGBA pool contents and rebinds shared consumers before disposal, with no same-size churn", () => {
    const { ctx, publish } = lightContext(), lights = new LightsSystem(); lights.init(ctx);
    const pool = ctx.services.get("materials")!.pool.uPoolTex;
    const renderer = ctx.renderer as unknown as { render: ReturnType<typeof vi.fn> };
    for (const tier of ["low", "medium", "low", "high"] as const) {
      const previous = poolOf(lights), disposed = vi.fn(() => { expect(pool.value).toBe(poolOf(lights).texture); expect(pool.value).not.toBe(previous.texture); });
      previous.addEventListener("dispose", disposed);
      renderer.render.mockImplementationOnce((scene: THREE.Scene) => {
        const mat = (scene.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
        expect(mat.uniforms.uSource.value).toBe(previous.texture);
        expect(mat.fragmentShader).toContain("gl_FragColor = texture2D(uSource, vUv);");
        expect(pool.value).toBe(previous.texture); expect(disposed).not.toHaveBeenCalled();
      });
      publish(TIERS[tier]);
      expect(disposed).toHaveBeenCalledOnce();
      const target = poolOf(lights), size = tier === "low" ? 1024 : 2048;
      expect([target.width, target.height]).toEqual([size, size]);
      expect([target.texture.type, target.texture.format]).toEqual([THREE.HalfFloatType, THREE.RGBAFormat]);
      renderer.render.mockClear(); publish(TIERS[tier]);
      expect(renderer.render).not.toHaveBeenCalled(); expect(poolOf(lights)).toBe(target);
    }
    lights.dispose(ctx);
  });

  it("retains the old pool and renderer state if a resize copy fails", () => {
    const { ctx, publish } = lightContext(), lights = new LightsSystem(); lights.init(ctx);
    const previous = poolOf(lights), disposed = vi.fn(); previous.addEventListener("dispose", disposed);
    const renderer = ctx.renderer as unknown as { render: ReturnType<typeof vi.fn>; autoClear: boolean; setRenderTarget: ReturnType<typeof vi.fn> };
    renderer.autoClear = true;
    renderer.render.mockImplementationOnce(() => { throw new Error("copy failed"); });
    expect(() => publish(TIERS.low)).toThrow("copy failed");
    expect(disposed).not.toHaveBeenCalled();
    expect(poolOf(lights)).toBe(previous);
    expect(ctx.services.get("materials")!.pool.uPoolTex.value).toBe(previous.texture);
    expect(renderer.autoClear).toBe(true);
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(null, 0, 0);
    lights.dispose(ctx);
  });
});

describe("lights dirty tracking: hover fades and yaw do not repaint the baked pool", () => {
  const frame = { elapsed: 0, delta: 0, nowMs: 0 };

  it("bounds hidden uploads for 600 daylight frames and bakes the latest state once at dusk", () => {
    const { ctx } = lightContext();
    const lights = new LightsSystem(), pool = ctx.services.get("materials")!.pool.uPoolTex;
    const original = pool.value;
    lights.init(ctx);
    const store = getLightsStore(ctx);
    const signal = store.add("signal", [0, 3, 1]), hover = store.add("lamp", [1, 5, 0]);
    for (let i = 1; i <= 600; i++) {
      store.setPosition(signal, [i, 3, 1]);
      store.setPosition(signal, { x: i, y: 3, z: 1 });
      store.setIntensity(hover, i / 600);
      if (i % 100 === 0) store.setPosition(hover, [i, 5, 0]);
      lights.update(frame, ctx);
    }
    expect(store.moveVersion).toBe(600);
    expect(ctx.renderer.render).not.toHaveBeenCalled();
    for (const attr of ["iPos", "iCol", "iPar", "iWet", "iK", "iAna", "iArch"] as const) {
      expect(lights[attr].updateRanges).toHaveLength(1);
    }
    ctx.uniforms.uWindowGlow.value = 0.001;
    lights.update(frame, ctx);
    lights.update(frame, ctx);
    expect(ctx.renderer.render).toHaveBeenCalledOnce();
    expect(lights["iPos"].getX(signal)).toBe(600);
    expect(store.lights[hover].poolK).toBe(1);
    lights.dispose(ctx);
    expect(pool.value).toBe(original);
  });

  it("rechecks water after movement and recycling, including an arch lamp in a wet slot", () => {
    const { ctx } = nightGlintContext({ version: 3 });
    const lights = new LightsSystem();
    lights.init(ctx);
    const store = getLightsStore(ctx);
    const id = store.add("signal", [0, 5, 40]);
    lights.update(frame, ctx);
    expect(lights["iPar"].getW(id)).toBeGreaterThanOrEqual(0);
    store.setPosition(id, [0, 5, -20]);
    lights.update(frame, ctx);
    expect(lights["iPar"].getW(id)).toBeLessThan(0);
    store.remove(id);
    expect(store.add("arch_lamp", [0, 5, -20])).toBe(id);
    lights.update(frame, ctx);
    expect(lights["iPar"].getW(id)).toBeGreaterThan(0);
    lights.dispose(ctx);
  });

  it("projects sprite-less windows but clips dark, switched-off and removed lamps from the pool", () => {
    const { ctx } = lightContext();
    setLayout(ctx, 3);
    ctx.uniforms.uWindowGlow.value = 1;
    const lights = new LightsSystem();
    lights.init(ctx);
    const store = getLightsStore(ctx);
    const pane = store.add("window", [0, 4, 0]), lamp = store.add("lamp", [0, 12, 0]);
    store.setIntensity(lamp, 0);
    lights.update(frame, ctx);
    const shader = lights["poolMat"].vertexShader;
    expect(shader).toContain("iPar.z > 0.0 && max(iCol.r, max(iCol.g, iCol.b)) > 1e-4");
    expect(shader).toContain("gl_Position = lit && pass ?");
    expect(shader).not.toContain("iCol.a");
    const col = lights["iCol"], par = lights["iPar"];
    const emits = (id: number) => par.getZ(id) > 0 && Math.max(col.getX(id), col.getY(id), col.getZ(id)) > 1e-4;
    expect(col.getW(pane)).toBe(0);
    expect(emits(pane)).toBe(true);
    expect(emits(lamp)).toBe(false);
    store.setIntensity(lamp, 1);
    store.setOn(pane, false);
    lights.update(frame, ctx);
    expect(emits(pane)).toBe(false);
    expect(emits(lamp)).toBe(true);
    store.remove(lamp);
    lights.update(frame, ctx);
    expect(emits(lamp)).toBe(false);
    lights.dispose(ctx);
  });

  it("blocks dark pool heights and drops promotions immediately on removal, reuse or switch-off", () => {
    const { ctx } = lightContext();
    ctx.uniforms.uWindowGlow.value = 1;
    ctx.rig.distance = 650;
    const lights = new LightsSystem();
    lights.init(ctx);
    const store = getLightsStore(ctx);
    const dark = store.add("lamp", [0, 12, 0]), lit = store.add("lamp", [1, 3, 0]);
    store.setIntensity(dark, 0);
    lights.update(frame, ctx);
    expect(lights["iCol"].getW(dark)).toBe(0);
    const [p, other] = lights["points"];
    expect(p.intensity).toBeGreaterThan(0);
    expect(other.userData.base).toBe(0);
    store.remove(lit);
    expect(store.add("lamp", [15, 5, 9])).toBe(lit);
    lights.update(frame, ctx);
    expect(p.intensity).toBe(0);
    lights.update(frame, ctx);
    expect(p.intensity).toBeGreaterThan(0);
    expect(p.position.x).toBe(15);
    store.setOn(lit, false);
    lights.update(frame, ctx);
    expect(p.intensity).toBe(0);
    lights.dispose(ctx);
  });

  it("replaces all bound quads on growth and shares the resized sprite geometry with beads", () => {
    const { ctx } = lightContext();
    setLayout(ctx, 3);
    const lights = new LightsSystem();
    lights.init(ctx);
    const store = getLightsStore(ctx), cap = lights["cap"];
    const old = [lights["poolGeo"], lights["spriteGeo"], lights["pillarGeo"]];
    const disposed = vi.fn();
    for (const g of old) {
      Object.assign(g, { _maxInstanceCount: cap });
      g.addEventListener("dispose", disposed);
    }
    for (let i = 0; i <= cap; i++) store.add("lamp", [i, 4, 1]);
    lights.update(frame, ctx);
    expect(disposed).toHaveBeenCalledTimes(3);
    for (const m of [lights["poolMesh"], lights["sprites"], lights["pillars"]]) {
      const g = m.geometry as THREE.InstancedBufferGeometry;
      expect(old).not.toContain(g);
      expect(g).not.toHaveProperty("_maxInstanceCount");
      expect(g.instanceCount).toBe(cap + 1);
      expect(g.getAttribute("iPos").count).toBeGreaterThan(cap);
    }
    expect(lights["beads"]!.geometry).toBe(lights["sprites"].geometry);
    lights.dispose(ctx);
  });

  it("bumps the pool version only for pooled-light changes and updates intensity colours without a repaint", () => {
    const { ctx } = lightContext();
    const lights = new LightsSystem();
    lights.init(ctx);
    const store = getLightsStore(ctx);
    const renderer = ctx.renderer as unknown as { render: ReturnType<typeof vi.fn> };
    ctx.uniforms.uWindowGlow.value = 1;
    lights.update(frame, ctx); // first frame bakes the empty pool once
    renderer.render.mockClear();

    // Non-pooled lights upload attributes without bumping the baked-pool version.
    const riding = store.add("riding", [1, 2, 3]);
    expect(store.version).toBe(0);
    expect(store.attrVersion).toBe(1);
    lights.update(frame, ctx);
    expect(renderer.render).not.toHaveBeenCalled();
    store.setOn(riding, false);
    expect(store.version).toBe(0);
    expect(store.attrVersion).toBe(2);
    lights.update(frame, ctx);
    expect(renderer.render).not.toHaveBeenCalled();

    // A pooled hover lantern's fade changes only the colour attribute: no 2048² pool repaint per frame.
    const hover = store.add("lamp", [2, 5, 2], "#FFC27A", 3.2);
    expect(store.version).toBe(1);
    lights.update(frame, ctx);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    renderer.render.mockClear();
    const col = (lights as unknown as { iCol: THREE.InstancedBufferAttribute }).iCol;
    const base = store.lights[hover]!.color;
    for (const k of [0.25, 0.5, 0.75, 1]) {
      store.setIntensity(hover, k);
      expect(store.version).toBe(1);
      expect(store.intensityVersion).toBeGreaterThan(0);
      lights.update(frame, ctx);
      expect(renderer.render).not.toHaveBeenCalled();
      expect(col.getX(hover)).toBeCloseTo(base.r * k, 5);
      expect(col.getY(hover)).toBeCloseTo(base.g * k, 5);
      expect(col.getZ(hover)).toBeCloseTo(base.b * k, 5);
    }
    // A pooled move still repaints the baked pool.
    store.setPosition(hover, [4, 5, 2]);
    expect(store.version).toBe(2);
    lights.update(frame, ctx);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    renderer.render.mockClear();

    // HoverLantern pattern: added and immediately dropped to k=0 before first bake; intermediate
    // fade frames skip pool repaints, and settling at k=1 repaints once so the water pool lights up.
    const rising = store.add("lamp", [6, 5, 2], "#FFC27A", 3.2);
    store.setIntensity(rising, 0);
    lights.update(frame, ctx);
    expect(renderer.render).toHaveBeenCalledTimes(1); // initial bake at k=0
    renderer.render.mockClear();
    for (const k of [0.25, 0.5, 0.75]) {
      store.setIntensity(rising, k);
      lights.update(frame, ctx);
      expect(renderer.render).not.toHaveBeenCalled();
    }
    store.setIntensity(rising, 1);
    lights.update(frame, ctx);
    expect(renderer.render).toHaveBeenCalledTimes(1); // settled full brightness bakes pool
    lights.dispose(ctx);
  });

  it("refreshes wet-pillar distances on yaw changes without repainting the pool, and skips when no wet lights are active", () => {
    const { ctx } = lightContext();
    ctx.services.set("ground", {
      texture: new THREE.DataTexture(new Uint8Array(4), 1, 1), bounds: [-200, -200, 200, 200],
      heightAt: (x: number) => (x > 1 ? 4 : -2),
    } as never);
    const lights = new LightsSystem();
    lights.init(ctx);
    const store = getLightsStore(ctx);
    const renderer = ctx.renderer as unknown as { render: ReturnType<typeof vi.fn> };
    const wet = store.add("lamp", [2, 4, 0]);
    ctx.rig.yaw = -Math.PI / 2;
    lights.update(frame, ctx);
    renderer.render.mockClear();
    const iWet = (lights as unknown as { iWet: THREE.InstancedBufferAttribute }).iWet;
    expect(iWet.getX(wet)).toBeGreaterThan(0);
    ctx.rig.yaw = Math.PI / 2;
    lights.update(frame, ctx);
    expect(iWet.getX(wet)).toBe(0);
    expect(renderer.render).not.toHaveBeenCalled(); // yaw alone never repaints the pool

    // With no near-water light active, a yaw change does no upload or repaint either.
    const dry = lightContext();
    const dryLights = new LightsSystem();
    dryLights.init(dry.ctx);
    const dryStore = getLightsStore(dry.ctx);
    dryStore.add("lamp", [0, 4, 0]);
    dryLights.update(frame, dry.ctx);
    const dryRenderer = dry.ctx.renderer as unknown as { render: ReturnType<typeof vi.fn> };
    dryRenderer.render.mockClear();
    dry.ctx.rig.yaw = -Math.PI / 2;
    dryLights.update(frame, dry.ctx);
    expect(dryRenderer.render).not.toHaveBeenCalled();
    dryLights.dispose(dry.ctx);
    lights.dispose(ctx);
  });
});

it("freezes the pillar's decorative clock after settling without sharing the live engine clock", () => {
  const { ctx } = lightContext(), lights = new LightsSystem();
  lights.init(ctx);
  const pillars = ctx.scene.getObjectByName("harbour-light-pillars") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  const clock = pillars.material.uniforms.uTime;
  expect(clock).not.toBe(ctx.uniforms.uTime);
  lights.update({ delta: 1, elapsed: 1, nowMs: 1000 }, ctx);
  expect(clock.value).toBe(1);
  (ctx.services.get("motion") as { reduced: boolean }).reduced = true;
  for (let i = 0; i < 600; i++) lights.update({ delta: 1 / 60, elapsed: 1 + i / 60, nowMs: 1000 + i * 1000 / 60 }, ctx);
  const held = clock.value;
  for (let i = 0; i < 120; i++) { ctx.uniforms.uTime.value++; lights.update({ delta: 1 / 60, elapsed: 20 + i / 60, nowMs: 20000 + i * 1000 / 60 }, ctx); }
  expect(clock.value).toBe(held);
  lights.dispose(ctx);
});

describe("E09 lamp economy", () => {
  const lit = (ctx: EngineContext) => ctx.scene.children.filter((o): o is THREE.PointLight => o instanceof THREE.PointLight && o.intensity > 0);
  function night(tier: keyof typeof TIERS) {
    const { ctx, publish } = lightContext();
    const lights = new LightsSystem();
    lights.init(ctx);
    publish(TIERS[tier]);
    const store = getLightsStore(ctx);
    for (let i = 0; i < 20; i++) store.add("lamp", [i * 3, 4, i * 2]);
    ctx.uniforms.uWindowGlow.value = 1;
    const at = (distance: number) => { ctx.rig.distance = distance; lights.update({ elapsed: 0, delta: 0, nowMs: 0 }, ctx); return lit(ctx); };
    return { ctx, lights, at };
  }

  it("lights the tier's count to 800 m (the landing included), the nearest four to 900 m and none beyond", () => {
    const { ctx, lights, at } = night("high");
    for (const [distance, count] of [[90, 16], [650, 16], [799, 16], [800, 4], [899, 4], [900, 0], [1000, 0], [1150, 0]] as const) {
      expect(at(distance)).toHaveLength(count);
      expect(ctx.scene.children.filter((o) => o instanceof THREE.PointLight && o.visible)).toHaveLength(16); // no recompile
    }
    lights.dispose(ctx);
  });

  it("keeps the nearest four last and eases every limit, so a zoom never pops a facade dark", () => {
    const { ctx, lights, at } = night("medium");
    const near = at(120).map((p) => p.intensity);
    expect(near).toHaveLength(TIERS.medium.pointLights);
    const points = ctx.scene.children.filter((o): o is THREE.PointLight => o instanceof THREE.PointLight);
    const sweep = (from: number, to: number, slot: number) => {
      const values: number[] = [];
      for (let d = from; d <= to; d += 1) { at(d); values.push(points[slot].intensity); }
      return values;
    };
    for (const [slot, from, to] of [[5, 660, 810], [0, 750, 910]] as const) {
      const v = sweep(from, to, slot);
      expect(v[0]).toBeCloseTo(near[slot], 9);
      expect(v.at(-1)).toBe(0);
      for (let i = 1; i < v.length; i++) {
        expect(v[i]).toBeLessThanOrEqual(v[i - 1] + 1e-12); // monotonic fade out
        expect(v[i - 1] - v[i]).toBeLessThan(near[slot] * 0.06); // no step larger than 6 % per metre
      }
    }
    expect(at(650).map((p) => p.intensity)).toEqual(near); // the landing: nothing dimmed
    // past the full budget only the nearest four remain, easing out together
    expect(at(850).map((p) => p.intensity)).toEqual(near.slice(0, POINT_BUDGET.few).map((v) => v * pointBudget(0, 850)));
    lights.dispose(ctx);
  });

  it("never regresses the low tier at the landing distance", () => {
    const { ctx, lights, at } = night("low");
    expect(at(650)).toHaveLength(TIERS.low.pointLights);
    expect(pointBudget(TIERS.low.pointLights - 1, 650)).toBe(1);
    lights.dispose(ctx);
  });

  it("eases the decorative lamps to OVERVIEW_LAMPS over the overview range, continuously and never at a landing", () => {
    expect(OVERVIEW_LAMPS).toBeGreaterThan(0.2);
    expect(OVERVIEW_LAMPS).toBeLessThan(1);
    for (const d of [90, 650, 715]) expect(lampFar(d, 715, 1000)).toBe(1);
    for (const d of [1000, 1150]) expect(lampFar(d, 715, 1000)).toBeCloseTo(OVERVIEW_LAMPS, 12);
    let last = 1;
    for (let d = 700; d <= 1020; d++) {
      const k = lampFar(d, 715, 1000);
      expect(k).toBeLessThanOrEqual(last);
      expect(last - k).toBeLessThan(0.01); // no visible step per metre of zoom
      last = k;
    }
  });

  it("drives the shared pool/glass share from the rig over the tilt-shift's range, landing-relative on every aspect", () => {
    const { ctx, lights, at } = night("high");
    const share = () => (ctx.services.get("materials") as unknown as { pool: { uLampFar: { value: number } } }).pool.uLampFar.value;
    at(1000);
    expect(share()).toBe(1); // no post service: untouched
    ctx.services.set("post", { tiltNear: 715, tiltFar: 1000 } as never); // the 16:10 landing (650 m)
    for (const [d, k] of [[650, 1], [702, 1], [1000, OVERVIEW_LAMPS], [1150, OVERVIEW_LAMPS]] as const) { at(d); expect(share()).toBeCloseTo(k, 12); }
    ctx.services.set("post", { tiltNear: 1198, tiltFar: 1675 } as never); // the 834×1112 landing stands at 1089 m
    at(1089);
    expect(share()).toBe(1);
    lights.dispose(ctx);
  });
});

describe("D11 analytical lights skip the lamp round and the arrival beat", () => {
  it("marks the storm signal's glows and the keeper's vigil analytical on the GPU, and only they skip hbLampGlow", () => {
    expect(KINDS.signal.analytic).toBe(true);
    expect(KINDS.vigil.analytic).toBe(true);
    for (const kind of ["window", "lamp", "pierhead", "harbourlight", "riding", "hearth", "brazier"]) expect(KINDS[kind].analytic).toBeUndefined();
    // no pool: a pool takes the round where it falls, so an analytical light never throws one
    expect([KINDS.signal.pool, KINDS.vigil.pool]).toEqual([0, 0]);
    const { ctx } = lightContext();
    const lights = new LightsSystem();
    lights.init(ctx);
    const store = getLightsStore(ctx);
    const ids = ["lamp", "signal", "riding", "vigil", "window", "brazier"].map((kind, i) => store.add(kind, [i * 9, 4, 0]));
    ctx.uniforms.uWindowGlow.value = 1;
    lights.update({ elapsed: 0, delta: 0, nowMs: 0 }, ctx);
    for (const name of ["harbour-light-sprites", "harbour-light-pillars"]) {
      const mesh = ctx.scene.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
      const flag = mesh.geometry.getAttribute("iAna");
      // 1 = analytical; a decorative light carries minus its bead rung (P1-12: the 0.28 B wick core by default)
      expect(ids.map((id) => flag.getX(id) > 0.5)).toEqual([false, true, false, true, false, false]);
      for (const i of [0, 2, 4, 5]) expect(flag.getX(ids[i]!)).toBeCloseTo(-DECOR_WICK_CAP, 6);
      const vertex = mesh.material.vertexShader;
      expect(vertex).toContain("attribute float iAna;");
      expect(vertex).toContain("float g = analytic > 0.5 ? uWindowGlow : hbLampGlow(uWindowGlow, hbLampRank(pos, hbLampJitter(pos.xz)));");
      expect(vertex).toContain("lhGlowAt(iPar.y, iPos, iAna)");
      expect(vertex).not.toContain("lhGlowAt(iPar.y, iPos)");
    }
    lights.dispose(ctx);
  });

  it("shows an analytical light's point light on the clock at once (the CPU mirror) while a decorative lamp waits", () => {
    KINDS["d11-test-lantern"] = { ...KINDS.lamp, analytic: true };
    const { ctx } = lightContext();
    const lights = new LightsSystem();
    try {
      lights.init(ctx);
      ctx.rig.distance = 650;
      const store = getLightsStore(ctx);
      // far out from the Pharos (rank ≈ 1): the last lamp of the round, the last to catch in the beat
      const at = (x: number) => ctx.scene.children.find((o): o is THREE.PointLight => o instanceof THREE.PointLight && o.position.x === x)!;
      store.add("lamp", [400, 4, 0]);
      store.add("d11-test-lantern", [404, 4, 0]);
      expect(store.rankAt({ x: 400, y: 4, z: 0 })).toBeGreaterThan(0.9);
      const night = (glow: number, arrive: number) => {
        ctx.uniforms.uWindowGlow.value = glow;
        lampWaveUniforms.uLampArrive.value = arrive;
        lights.update({ elapsed: 0, delta: 0, nowMs: 0 }, ctx);
        return [at(400).intensity, at(404).intensity];
      };
      const [lamp, lantern] = night(1, 1);
      expect(lamp).toBeGreaterThan(0);
      expect(lantern).toBeCloseTo(lamp, 9);
      // mid lamp round: the decorative lamp is not yet lit; the analytical one shows the clock's state at once
      expect(night(0.6, 1)).toEqual([0, THREE.MathUtils.smoothstep(0.6, 0.02, 0.55) * lantern]);
      // the arrival beat's first moment: every decorative lamp dark, the analytical light untouched
      expect(night(1, 0)).toEqual([0, lantern]);
      // its state still follows the clock itself: dark by day
      expect(night(0, 0)).toEqual([0, 0]);
    } finally {
      lampWaveUniforms.uLampArrive.value = 1;
      delete KINDS["d11-test-lantern"];
      lights.dispose(ctx);
    }
  });

  it("keeps courtyard braziers decorative: dark by day/golden hour and at arrival beat, lit with the lamp wave", () => {
    const { ctx } = lightContext("high");
    const lights = new LightsSystem();
    try {
      lights.init(ctx);
      ctx.rig.distance = 650;
      const store = getLightsStore(ctx);
      store.add("brazier", [24, 4, 24]);
      const pt = () => ctx.scene.children.find((o): o is THREE.PointLight => o instanceof THREE.PointLight && o.position.x === 24)!;
      const run = (glow: number, arrive: number) => {
        ctx.uniforms.uWindowGlow.value = glow;
        lampWaveUniforms.uLampArrive.value = arrive;
        lights.update({ elapsed: 0, delta: 0, nowMs: 0 }, ctx);
        return pt().intensity;
      };
      expect(run(0.2, 1)).toBe(0); // golden hour (uWindowGlow 0.2 < LAMP_WAVE_START 0.45): dark
      expect(run(1, 0)).toBe(0); // arrival beat (uLampArrive = 0): dark
      expect(run(1, 1)).toBeGreaterThan(0); // full night after wave: lit
    } finally {
      lampWaveUniforms.uLampArrive.value = 1;
      lights.dispose(ctx);
    }
  });
});

describe("Phase 0 nocturnal fidelity: close pillar retirement and painted night glints", () => {
  it("retires flat y=1.1 pillar quads inside camD < 560 m on High while preserving them on Medium and Low", () => {
    const { ctx, publish } = lightContext("high");
    const lights = new LightsSystem();
    lights.init(ctx);
    const pillars = ctx.scene.getObjectByName("harbour-light-pillars") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    expect(pillars.material.vertexShader).toContain("float closeFade = mix(1.0, smoothstep(360.0, 560.0, camD), uPillarCloseFade);");
    expect(pillars.material.vertexShader).toContain("closeFade > 0.001");
    expect(pillars.material.uniforms.uPillarCloseFade.value).toBe(1);
    publish(TIERS.medium);
    expect(pillars.material.uniforms.uPillarCloseFade.value).toBe(0);
    publish(TIERS.low);
    expect(pillars.material.uniforms.uPillarCloseFade.value).toBe(0);
    lights.dispose(ctx);
  });

  it("selects up to 16 (High) / 8 (Med) / 0 (Low) waterfront, beacon and dynamic fleet/Titan hero glints, excludes inland riding lamps, and clears by day", () => {
    const { ctx, publish, bindNightGlints } = nightGlintContext();
    const lights = new LightsSystem();
    lights.init(ctx);
    const store = getLightsStore(ctx);
    const dynPool = ctx.services.get("dynPool")!;
    for (let i = 0; i < 6; i++) store.add("window", [i * 5, 4, 0]);
    for (let i = 0; i < 4; i++) store.add("hearth", [i * 5, 3, 10]);
    for (let i = 0; i < 4; i++) store.add("harbourlight", [20 + i * 10, 6, 0]);
    for (let i = 0; i < 6; i++) store.add("pierhead", [-20 - i * 8, 5, 0]);
    for (let i = 0; i < 4; i++) store.add("brazier", [0, 8, -25 - i * 8]);
    // Inland riding light (e.g. folk lantern at z = 60, > 10 m from water) must be excluded from water glints
    store.add("riding", [0, 2.5, 60]);
    // Waterfront riding lights (z = -15) are eligible
    for (let i = 0; i < 4; i++) store.add("riding", [10 + i * 6, 3, -15]);

    // Daytime: zero hero night glints
    ctx.uniforms.uWindowGlow.value = 0.01;
    dynPool.glint?.(5, 3.2, -5, 1.2, 0.55, 0.14, 78, 2.0);
    lights.update({ elapsed: 0, delta: 0.016, nowMs: 16 }, ctx);
    expect(bindNightGlints).toHaveBeenLastCalledWith(expect.any(Array), expect.any(Array), 0);

    // Night across tiers: High=16, Medium=8, Low omits the glint loop and keeps its pillar quads
    ctx.uniforms.uWindowGlow.value = 1;
    for (const [tier, expected] of [["high", 16], ["medium", 8], ["low", 0]] as const) {
      publish(TIERS[tier]);
      bindNightGlints.mockClear();
      dynPool.glint?.(2, 3.2, -2, 1.35, 0.56, 0.11, 88, 2.5);
      lights.update({ elapsed: 0.016, delta: 0.016, nowMs: 32 }, ctx);
      expect(bindNightGlints).toHaveBeenCalledOnce();
      const [posArr, colArr, count] = bindNightGlints.mock.calls[0] as [THREE.Vector4[], THREE.Vector4[], number];
      expect(count).toBe(expected);
      let sawTitan = false;
      for (let i = 0; i < count; i++) {
        expect(posArr[i].z).not.toBe(60); // inland folk lantern excluded
        expect(posArr[i].w).toBeGreaterThanOrEqual(48);
        expect(colArr[i].x + colArr[i].y + colArr[i].z).toBeGreaterThan(0);
        if (Math.abs(posArr[i].x - 2) < 1e-4 && Math.abs(posArr[i].z + 2) < 1e-4) sawTitan = true;
      }
      expect(sawTitan).toBe(tier !== "low");
    }

    lights.dispose(ctx);
    expect(bindNightGlints).toHaveBeenLastCalledWith(expect.any(Array), expect.any(Array), 0);
  });
});

describe("Law 4 decorative lantern beads (v3 woodblock press, P1-12 ratio ladder)", () => {
  const B = WB_FINISHED_BEACON;
  const finishedY = (c: readonly [number, number, number]) => {
    const f = woodblockSoftclipRgb(c);
    return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
  };

  it("holds a decorative wick core on its 0.28 B rung at any source peak, the beam lift included", () => {
    expect(DECOR_WICK_CAP).toBe(NIGHT_LUMINANCE_LADDER.wickCore);
    for (const peak of [0.02, 0.05, 0.3, 1, 4, 40]) {
      for (const beam of [0, 0.5, 1]) expect(peak * decorativeSpriteGain(peak, beam)).toBeLessThanOrEqual(DECOR_WICK_CAP * B + 1e-9);
    }
    // a saturated wick rests ON its 0.28 B rung (no 1/1.25 split: it was 0.224 B, barely over its 0.21 B glass)
    for (const beam of [0, 0.5, 1]) expect(40 * decorativeSpriteGain(40, beam)).toBeCloseTo(DECOR_WICK_CAP * B, 9);
    // ratio-only: the absolute level follows the ladder reference (uWbLadderRef = B)
    expect(40 * decorativeSpriteGain(40, 1, DECOR_WICK_CAP, 1)).toBeCloseTo(DECOR_WICK_CAP, 9);
    // a dim lamp is never brightened without the beam; the beam lifts it by DECOR_BEAM_LIFT at most, never past the rung
    expect(decorativeSpriteGain(0.02)).toBe(1);
    expect(decorativeSpriteGain(0.02, 1)).toBeCloseTo(1 + DECOR_BEAM_LIFT, 12);
    expect(0.2 * decorativeSpriteGain(0.2, 1)).toBeCloseTo(DECOR_WICK_CAP * B, 12);
  });

  it("fades a decorative bead AFTER its rung limiter (hover fades, the outer ports' fog dim), so a saturated lamp still dims", () => {
    for (const peak of [0.5, 4, 40]) {
      const full = decorativeBeadPeak(peak, 1, 0, DECOR_OUTER_CAP);
      expect(full).toBeCloseTo(DECOR_OUTER_CAP * B, 9);
      for (const k of [0.75, 0.4, 0.1, 0]) expect(decorativeBeadPeak(peak, k, 0, DECOR_OUTER_CAP)).toBeCloseTo(full * k, 12);
    }
  });

  it("orders the decorative rungs under the windows: water/outer 0.18 < glass 0.21 < footprint 0.235 < wick 0.28 < window 0.32 < civic 0.42", () => {
    expect([DECOR_REFLECTION_CAP, DECOR_OUTER_CAP, DECOR_HOUSING_CAP, DECOR_LANTERN_CAP, DECOR_WICK_CAP]).toEqual([0.18, 0.18, 0.21, 0.235, 0.28]);
    expect(EMISSIVE_CAPS[EMISSIVE_ROLES.lantern]).toBe(DECOR_HOUSING_CAP);
    expect(EMISSIVE_CAPS[EMISSIVE_ROLES.window]).toBe(0.32);
    expect(EMISSIVE_CAPS[EMISSIVE_ROLES.civic]).toBe(0.42);
    expect(DECOR_WICK_CAP).toBeLessThan(EMISSIVE_CAPS[EMISSIVE_ROLES.window]);
    expect(WB_DECOR_RUNG.finished).toBe(DECOR_LANTERN_CAP);
    expect(DECOR_HOUSING_CAP).toBeLessThanOrEqual(NIGHT_LUMINANCE_LADDER.decorativeLanternMax);
    // the bokashi rings print only off the glass (MAX under the 0.21 B housing): no bulb, no second bloom
    expect(BEAD_RINGS[0][1] * DECOR_WICK_CAP).toBeLessThan(DECOR_HOUSING_CAP);
    expect(BEAD_RINGS[1][1]).toBeLessThan(BEAD_RINGS[0][1]);
    expect(WICK_CORE_PX).toBeLessThanOrEqual(3);
    // the iAna attribute: 1 analytical, else minus the bead rung (wick by default, the outer lantern's own 0.18 B)
    expect(beadAttr(true, 0.18)).toBe(1);
    expect(beadAttr(false, undefined)).toBe(-DECOR_WICK_CAP);
    expect(beadAttr(false, KINDS.outer_lantern!.rung)).toBe(-DECOR_OUTER_CAP);
  });

  it("prints the housing on 0.21 B after haze and softclip; MAX-blended with its wick core it stays under the window rung", () => {
    const amber: [number, number, number] = [0.89, 0.45, 0.14];
    const amberY = 0.2126 * amber[0] + 0.7152 * amber[1] + 0.0722 * amber[2];
    for (const body of [[4, 3, 2], [1, 0.8, 0.5], [0.3, 0.2, 0.1]] as [number, number, number][]) {
      for (const [haze, hazeK] of [[[0.01, 0.015, 0.03], 0.55], [[0.05, 0.04, 0.03], 0.275], [[0, 0, 0], 0]] as [[number, number, number], number][]) {
        const housing = emissiveAfterHaze(body, haze, hazeK, EMISSIVE_CAPS[EMISSIVE_ROLES.lantern] * B);
        expect(finishedY(housing)).toBeLessThanOrEqual(DECOR_HOUSING_CAP * B + 1e-9);
        // the brightest core (any source peak, the beam passing over it), MAX-blended (never added) over the housing
        const beadY = Math.max(...[0.3, 4, 40].map((peak) => peak * decorativeSpriteGain(peak, 1)));
        const stacked = housing.map((v, i) => Math.max(v, amber[i]! * beadY / amberY)) as [number, number, number];
        expect(finishedY(stacked)).toBeLessThan(EMISSIVE_CAPS[EMISSIVE_ROLES.window] * B);
      }
    }
    // a bright dusk veil alone never darkens the lamp below the veil, and haze never lifts it past its rung
    const veiled = emissiveAfterHaze([2, 1.5, 1], [0.6, 0.5, 0.4], 0.55, DECOR_HOUSING_CAP * B);
    const veilY = (0.2126 * 0.6 + 0.7152 * 0.5 + 0.0722 * 0.4) * 0.55;
    expect(finishedY(veiled)).toBeCloseTo(veilY, 9);
  });

  it("pins the wick core and the bokashi rings in the bead pass, derivatives before the branch", () => {
    const { ctx } = lightContext();
    setLayout(ctx, 3);
    const lights = new LightsSystem();
    lights.init(ctx);
    const beads = ctx.scene.getObjectByName("harbour-light-beads") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const { vertexShader: vs, fragmentShader: fs } = beads.material;
    expect(vs).toContain("vCore = min(0.36, 1.5 * 2.0 * max(d * uPx, 1e-5) / max(size, 1e-5));");
    expect(vs).toContain("if (vBead > 0.5) vC *= lhDecorGain(vC / max(iK, 1e-3), beamK, lhRung(iAna));");
    expect(vs).toContain(`float lhRung(float analytic) { return analytic < -0.001 ? -analytic : ${DECOR_WICK_CAP.toFixed(4)}; }`);
    expect(vs).toContain("return min(cap * uWbLadderRef / max(peak, 1e-4), 1.0 + 0.25 * clamp(beamK, 0.0, 1.0));");
    expect(vs).not.toContain("cap / 1.25");
    // the bead is pulled toward the eye along its view ray (an off-axis wick stays on its glass), never along view z
    expect(vs).toContain("mv.xyz += normalize(-mv.xyz) * 0.6;");
    expect(vs).not.toContain("mv.z += 0.6;");
    expect(vs.indexOf("mv.xyz += normalize(-mv.xyz) * 0.6;")).toBeLessThan(vs.indexOf("mv.xy += position.xy * size * 3.0;"));
    // P1-13 the outer-port beads keep a 2.5 px core at Atlas pitch; the crisp core edge (<= 0.5 px) leaves a plateau
    expect(vs).toContain(`if (lhDecor(iAna) > 0.5 && lhRung(iAna) < ${(DECOR_WICK_CAP - 0.005).toFixed(4)}) vCore = max(vCore, 1.250 * 2.0 * max(d * uPx, 1e-5) / max(size, 1e-5));`);
    expect(fs).toContain(`float core = 1.0 - smoothstep(vCore - aa * ${BEAD_CORE_AA.toFixed(2)}, vCore + aa * ${BEAD_CORE_AA.toFixed(2)}, r);`);
    expect(fs.indexOf("aa = fwidth(r)")).toBeGreaterThan(-1);
    expect(fs.indexOf("aa = fwidth(r)")).toBeLessThan(fs.indexOf("if (vBead > 0.5)"));
    expect(fs).toContain("gl_FragColor = vec4(vC * max(core, max(ring1, ring2)), 0.0);");
    expect(beads.material.uniforms.uWbLadderRef).toBe(woodblockGlobals.uWbLadderRef);
    lights.dispose(ctx);
  });

  it("prints v3 decorative beads in a MAX-blended pass so a bead never stacks on its lamp glass; v2 keeps one additive pass", () => {
    for (const version of [2, 3] as const) {
      const { ctx } = lightContext();
      setLayout(ctx, version);
      const lights = new LightsSystem();
      lights.init(ctx);
      const sprites = ctx.scene.getObjectByName("harbour-light-sprites") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
      const beads = ctx.scene.getObjectByName("harbour-light-beads") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | undefined;
      expect(sprites.material.uniforms.uWbDecor!.value).toBe(version === 3 ? 1 : 0);
      expect(sprites.material.blendEquation).toBe(THREE.AddEquation);
      if (version === 2) expect(beads).toBeUndefined();
      else {
        expect(beads!.geometry).toBe(sprites.geometry);
        expect(beads!.material.blendEquation).toBe(THREE.MaxEquation);
        expect(beads!.material.uniforms.uWbBeadPass!.value).toBe(1);
        expect(sprites.material.uniforms.uWbBeadPass!.value).toBe(0);
        expect(beads!.material.uniforms.uWindowGlow).toBe(sprites.material.uniforms.uWindowGlow);
      }
      lights.dispose(ctx);
      expect(ctx.scene.getObjectByName("harbour-light-beads")).toBeUndefined();
    }
  });
});

describe("v3 Heptastadion arch lamps: one water reflection (wbArchMirror), coffers keep their own pool", () => {
  it("classifies only the explicit v3 arch_lamp kind, never by height (outer-port and Acropolis lamps stay lamps)", () => {
    expect(isArchLamp(3, "arch_lamp")).toBe(true);
    expect(isArchLamp(3, "lamp")).toBe(false);          // the old y > 18 heuristic caught elevated plain lamps
    expect(isArchLamp(3, "outer_lantern")).toBe(false); // the port plazas stand 19-27 m up
    expect(isArchLamp(3, "pierhead")).toBe(false);
    expect(isArchLamp(2, "arch_lamp")).toBe(false);
    expect(isArchLamp(undefined, "arch_lamp")).toBe(false);
    expect(KINDS.arch_lamp).toEqual(KINDS.lamp);
  });

  it("drops arch lamps from the night glints, the sea pool and the pillars on v3 only, and bakes them into the arch pool", () => {
    for (const version of [2, 3] as const) {
      const { ctx, bindNightGlints } = nightGlintContext({ version });
      const lights = new LightsSystem();
      lights.init(ctx);
      const store = getLightsStore(ctx);
      // a 2 × 7 grid of hanging bridge lamps over the water, two low waterfront lamps (garden) and one elevated plain
      // lamp (an Acropolis-height 22.5 m waterfront lamp: NOT an arch lamp, whatever its height)
      for (let row = 0; row < 2; row++) for (let i = 0; i < 7; i++) store.add("arch_lamp", [-30 + i * 10, 21, -4 - row * 6]);
      store.add("lamp", [40, 4, -1]);
      store.add("lamp", [50, 4, -1]);
      store.add("lamp", [60, 22.5, -1]);
      ctx.uniforms.uWindowGlow.value = 1;
      lampWaveUniforms.uLampArrive.value = 1;
      lights.update({ elapsed: 0.016, delta: 0.016, nowMs: 16 }, ctx);
      const [posArr, , count] = bindNightGlints.mock.calls.at(-1) as [THREE.Vector4[], THREE.Vector4[], number];
      const ys = posArr.slice(0, count).map((p) => p.y);
      if (version === 3) {
        expect(ys.includes(21)).toBe(false);
        expect(ys.filter((y) => y === 4)).toHaveLength(2);   // the low waterfront lamps keep their glints
        expect(ys).toContain(22.5);                           // and so does the elevated plain lamp
      } else expect(ys).toContain(21);
      const pools = (lights as unknown as { poolGeo: THREE.InstancedBufferGeometry }).poolGeo;
      const arch = [...(pools.getAttribute("iArch").array as Float32Array).slice(0, 17)];
      expect(arch.slice(0, 14).every((v) => v === (version === 3 ? 1 : 0))).toBe(true);
      expect(arch.slice(14)).toEqual([0, 0, 0]);
      // pillars: an arch lamp is never a pillar thrower (pool w > 0); the low lamps still are
      const par = pools.getAttribute("iPar").array as Float32Array;
      expect(par[0 * 4 + 3]! < 0).toBe(version !== 3);
      expect(par[14 * 4 + 3]!).toBeLessThan(0);
      const B = woodblockGlobals.uWbArchPoolB.value;
      if (version === 3) {
        expect(B.z).toBeGreaterThan(0);
        expect(woodblockGlobals.uWbArchPool.value.name).toBe("HarbourArchPool");
        // the fit covers every arch lamp's pool
        expect(B.x).toBeLessThanOrEqual(-30 - 6.5);
        expect(B.x + 1 / B.z).toBeGreaterThanOrEqual(30 + 6.5);
      } else expect(B.z).toBe(0);
      lights.dispose(ctx);
      expect(woodblockGlobals.uWbArchPoolB.value.z).toBe(0);
      expect(woodblockGlobals.uWbArchPool.value.name).not.toBe("HarbourArchPool");
    }
  });
});

describe("P1-13 / P1-14 pools, outer lanterns and Atlas night glints", () => {
  it("keeps the pool's MAX-alpha height off the faded pool corners (no lamp height written where f is ~0)", () => {
    const { ctx } = lightContext();
    const lights = new LightsSystem();
    lights.init(ctx);
    const pool = (lights as unknown as { poolMat: THREE.ShaderMaterial }).poolMat;
    expect(pool.fragmentShader).toContain("gl_FragColor = vec4(vC * f, f > 0.001 ? vH : 0.0);");
    lights.dispose(ctx);
  });

  it("caps every glint's luminance so its folded reflection stays on the 0.18 B water rung", () => {
    const B = WB_FINISHED_BEACON;
    for (const E of [0.6, 1, 1.4, 2.2, 4]) {
      const cap = glintLumaCap(E, B);
      const fold = (L: number) => Math.min(L / (1 + L), OCEAN_GLINT_FOLD.ceiling) * OCEAN_GLINT_FOLD.gain * E;
      if (Number.isFinite(cap)) {
        expect(fold(cap)).toBeCloseTo(NIGHT_LUMINANCE_LADDER.waterReflection * B, 9);
        expect(fold(cap * 0.5)).toBeLessThan(NIGHT_LUMINANCE_LADDER.waterReflection * B);
      } else expect(fold(1e6)).toBeLessThanOrEqual(NIGHT_LUMINANCE_LADDER.waterReflection * B + 1e-12);
    }
  });

  it("reserves 4 (High) / 2 (Med) of the glint slots for the outer ports past Atlas Night, every glint reaching >= 85 m and capped on v3", () => {
    const atlas = woodblockGlobals.uAtlasMix.value, exposure = woodblockGlobals.uWbExposure.value;
    try {
      const { ctx, publish, bindNightGlints } = nightGlintContext({ version: 3, half: 800, ground: false });
      const lights = new LightsSystem();
      lights.init(ctx);
      const store = getLightsStore(ctx);
      // twenty bright pierheads around the Heart (near the focus) and six far out in the chain harbours (>= 340 m)
      for (let i = 0; i < 20; i++) store.add("pierhead", [-40 + i * 4, 5, -6]);
      for (let i = 0; i < 6; i++) store.add("pierhead", [420 + i * 20, 5, -10]);
      ctx.uniforms.uWindowGlow.value = 1;
      lampWaveUniforms.uLampArrive.value = 1;
      woodblockGlobals.uWbExposure.value = 2.2;
      const outerIn = () => {
        const [posArr, colArr, count] = bindNightGlints.mock.calls.at(-1) as [THREE.Vector4[], THREE.Vector4[], number];
        const lumCap = glintLumaCap(2.2, woodblockGlobals.uWbLadderRef.value);
        for (let i = 0; i < count; i++) {
          expect(posArr[i]!.w).toBeGreaterThanOrEqual(GLINT_REACH_M);
          const c = colArr[i]!;
          expect(0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z).toBeLessThanOrEqual(lumCap + 1e-6);
        }
        return { count, outer: posArr.slice(0, count).filter((p) => p.x >= 400).length };
      };
      for (const [tier, slots, reserve] of [["high", 16, GLINT_ATLAS_RESERVE.high], ["medium", 8, GLINT_ATLAS_RESERVE.medium]] as const) {
        publish(TIERS[tier]);
        woodblockGlobals.uAtlasMix.value = 0;
        lights.update({ elapsed: 0.016, delta: 0.016, nowMs: 16 }, ctx);
        expect(outerIn()).toEqual({ count: slots, outer: 0 });          // the Heart's lamps win the plain pick
        woodblockGlobals.uAtlasMix.value = GLINT_ATLAS_RESERVE.atlasMix + 0.2;
        lights.update({ elapsed: 0.032, delta: 0.016, nowMs: 32 }, ctx);
        expect(outerIn()).toEqual({ count: slots, outer: reserve });    // Atlas Night: the outer coves keep theirs
      }
      lights.dispose(ctx);
    } finally {
      woodblockGlobals.uAtlasMix.value = atlas;
      woodblockGlobals.uWbExposure.value = exposure;
    }
  });
});

describe("Phase 1 remediation: honey lanterns, Atlas outer constellation, fog after the limiter, v2 glint reach", () => {
  const B = WB_FINISHED_BEACON;
  const lumaOf = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const frame = (delta: number) => ({ elapsed: 0, delta, nowMs: 0 });

  it("tints the arch, garden and outer-port lanterns in rich honey (#ffbe5c, H >= 36°, never scarlet); braziers keep #f0b860", () => {
    expect(LANTERN_HONEY).toBe("#ffbe5c");
    for (const kind of ["lamp", "arch_lamp", "outer_lantern"]) expect(KINDS[kind]!.color).toBe(LANTERN_HONEY);
    expect(hexToHsl(LANTERN_HONEY).hDeg).toBeGreaterThanOrEqual(36);
    expect(isAlarmScarlet(LANTERN_HONEY)).toBe(false);
    expect(inWarmHueGuard(LANTERN_HONEY)).toBe(false);
    expect(KINDS.brazier!.color).toBe("#f0b860");
    // v3 layout lamps and arch lamps take the kind's honey over the layout's pale cream; v2 keeps the layout colour
    for (const version of [2, 3] as const) {
      const { ctx } = lightContext();
      setLayout(ctx, version, 200, [
        { kind: "lamp", position: [1, 4, 1], color: "#ffe7ab" }, { kind: "arch_lamp", position: [5, 21, 1], color: "#ffe7ab" },
        { kind: "pierhead", position: [9, 4, 1], color: "#ffe7ab" },
      ]);
      const lights = new LightsSystem();
      lights.init(ctx);
      const [lamp, arch, pier] = getLightsStore(ctx).lights;
      const want = version === 3 ? LANTERN_HONEY : "#ffe7ab";
      expect(`#${lamp!.color.getHexString()}`).toBe(want);
      expect(`#${arch!.color.getHexString()}`).toBe(want);
      expect(`#${pier!.color.getHexString()}`).toBe("#ffe7ab");
      lights.dispose(ctx);
    }
  });

  it("keeps an outer-port bead a 2-3 px core at Atlas pitch whose nearest pixel always prints the whole 0.18 B rung", () => {
    expect(OUTER_CORE_PX).toBeGreaterThanOrEqual(2);
    expect(OUTER_CORE_PX).toBeLessThanOrEqual(WICK_CORE_PX);
    // the core edge half-width is <= 0.5 px even where fwidth over-reads by √2: the plateau covers the nearest pixel centre
    expect(OUTER_CORE_PX / 2 - BEAD_CORE_AA * Math.SQRT2).toBeGreaterThanOrEqual(Math.SQRT1_2);
    // CPU raster of the bead core (px units) at sub-pixel offsets: the brightest pixel's coverage is exactly 1
    const ss = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);
    for (const [ox, oy] of [[0, 0], [0.5, 0.5], [0.3, 0.7], [0.49, 0.02]] as const) {
      let best = 0, lit = 0;
      for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
        const dx = x + 0.5 - ox, dy = y + 0.5 - oy, r = Math.hypot(dx, dy);
        const fw = r > 1e-6 ? (Math.abs(dx) + Math.abs(dy)) / r : 1;   // fwidth(r) in px of a radial field
        const h = BEAD_CORE_AA * fw;
        const cover = 1 - ss(OUTER_CORE_PX / 2 - h, OUTER_CORE_PX / 2 + h, r);
        best = Math.max(best, cover);
        if (cover > 0.5) lit++;
      }
      expect(best).toBe(1);
      expect(lit).toBeGreaterThanOrEqual(3);     // a point of a few pixels, never one sub-pixel speck
      expect(lit).toBeLessThanOrEqual(9);        // never a bulb
    }
    // its rung peak: exactly 0.18 B (0.153 Y) from any saturated source (no 1 / 1.25 split under the rung)
    expect(decorativeBeadPeak(40, 1, 0, DECOR_OUTER_CAP)).toBeCloseTo(DECOR_OUTER_CAP * B, 12);
  });

  it("retains the outer-port pools at Atlas pitch: both woodblock pool steps under OVERVIEW_LAMPS, still dimmed by the fog", () => {
    const k = KINDS.outer_lantern!;
    const p = (fogK: number) => lumaOf(new THREE.Color(k.color)) * k.poolK * fogK * OVERVIEW_LAMPS;
    expect(p(1)).toBeGreaterThan(0.36 + 0.05);                       // wbStep(p, 0.36): the second (inner) step at Atlas
    const fogged = p(outerLanternFogScale(1));
    expect(fogged).toBeGreaterThan(0.08);                            // the first step's smoothstep(0.08, 0.22) still glows
    expect(fogged).toBeLessThan(0.36);                               // ... but only that: the pool visibly dims
  });

  it("dims the outer lanterns' finished bead AND baked pool under stale fog (fade after the limiter, one settled re-bake) and recovers", () => {
    const { ctx } = lightContext();
    ctx.uniforms.uWindowGlow.value = 1;
    const readings = { fog: 0 };
    (ctx.services as Map<string, unknown>).set("readings", readings);
    setLayout(ctx, 3);
    const lights = new LightsSystem();
    lights.init(ctx);
    const store = getLightsStore(ctx);
    const pm = new PortMonuments({ firstFleetFramed: () => false });
    const pmCtx = { scene: ctx.scene, assets: { gltf: vi.fn() }, services: ctx.services } as unknown as PortMonumentContext;
    pm.init(pmCtx, [{ id: "m", slug: "tron", chain: "Tron", archetype: "a", url: "", position: [200, 20, 0], yawRad: 0, footprint: [22, 16] }], null);
    expect(pm.lanterns).toHaveLength(OUTER_LANTERNS.perPort);
    const renderer = ctx.renderer as unknown as { render: ReturnType<typeof vi.fn> };
    lights.update(frame(0.016), ctx);
    const h = lights as unknown as { iK: THREE.InstancedBufferAttribute; iCol: THREE.InstancedBufferAttribute; iPar: THREE.InstancedBufferAttribute };
    const id = pm.lanterns[0]!;
    const rec = store.lights[id]!;
    const finished = () => decorativeBeadPeak(40, h.iK.getX(id), 0, DECOR_OUTER_CAP);
    // the woodblock pool's p at the lamp (pool texture × uLampFar at Atlas), from what the pool pass last baked
    const bakedPool = () => lumaOf(rec.color) * Math.abs(h.iPar.getW(id)) * rec.poolK * OVERVIEW_LAMPS;
    const clear = { bead: finished(), pool: bakedPool() };
    expect(clear.bead).toBeCloseTo(DECOR_OUTER_CAP * B, 12);
    renderer.render.mockClear();

    // full stale fog: the bead dims at once (iK), the pool re-bakes once after the quantised fade holds still
    readings.fog = 1;
    pm.update(0.016, 0, true);
    lights.update(frame(0.016), ctx);
    expect(h.iK.getX(id)).toBeCloseTo(outerLanternFogScale(1), 6);
    expect(h.iCol.getX(id)).toBeCloseTo(rec.color.r * outerLanternFogScale(1), 6);
    expect(finished()).toBeCloseTo(clear.bead * outerLanternFogScale(1), 6);
    expect(renderer.render).not.toHaveBeenCalled();
    for (let t = 0; t < POOL_SETTLE_S + 0.5; t += 0.1) lights.update(frame(0.1), ctx);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(rec.poolK).toBeCloseTo(outerLanternFogScale(1), 9);
    expect(bakedPool()).toBeCloseTo(clear.pool * outerLanternFogScale(1), 9);
    expect(bakedPool()).toBeLessThan(clear.pool);
    // and no second re-bake while it holds
    for (let t = 0; t < 2; t += 0.1) lights.update(frame(0.1), ctx);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    renderer.render.mockClear();

    // the fog lifts: bead and pool recover in full
    readings.fog = 0;
    pm.update(0.016, 0, true);
    lights.update(frame(0.016), ctx);
    lights.update(frame(0.016), ctx);
    expect(h.iK.getX(id)).toBe(1);
    expect(finished()).toBeCloseTo(clear.bead, 12);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(rec.poolK).toBe(1);
    expect(bakedPool()).toBeCloseTo(clear.pool, 12);
    pm.dispose();
    lights.dispose(ctx);
  });

  it("gates the P1-14 85 m glint reach to v3: v2 lamps keep 65 m (default 52 m)", () => {
    expect(glintReachFor("lamp", 3)).toBe(GLINT_REACH_M);
    expect(glintReachFor("outer_lantern", 3)).toBe(GLINT_REACH_M);
    expect(glintReachFor("unknown-kind", 3)).toBe(GLINT_REACH_M);
    expect(glintReachFor("lamp", 2)).toBe(LEGACY_GLINT_REACH.lamp);
    expect(glintReachFor("arch_lamp", undefined)).toBe(LEGACY_GLINT_REACH.lamp);
    expect(glintReachFor("unknown-kind", 2)).toBe(LEGACY_GLINT_REACH.other);
    for (const kind of ["pierhead", "harbourlight", "brazier"]) expect(glintReachFor(kind, 2)).toBe(glintReachFor(kind, 3));
    for (const version of [2, 3] as const) {
      const { ctx, bindNightGlints } = nightGlintContext({ version });
      const lights = new LightsSystem();
      lights.init(ctx);
      getLightsStore(ctx).add("lamp", [40, 4, -1]);
      ctx.uniforms.uWindowGlow.value = 1;
      lampWaveUniforms.uLampArrive.value = 1;
      lights.update({ elapsed: 0.016, delta: 0.016, nowMs: 16 }, ctx);
      const [posArr, , count] = bindNightGlints.mock.calls.at(-1) as [THREE.Vector4[], THREE.Vector4[], number];
      expect(count).toBe(1);
      expect(posArr[0]!.w).toBe(version === 3 ? GLINT_REACH_M : LEGACY_GLINT_REACH.lamp);
      lights.dispose(ctx);
    }
  });
});

describe("P3-05 the lamp wave brackets the v3 Pharos", () => {
  it("rMin clears the tier-1 corner and the nearest town light; hTop clears the lantern gallery", async () => {
    const { PHAROS_LANTERN, PHAROS_Y } = await import("../../../scripts/harbour/archipelago/world");
    const layout = (await import("../data/layout.json")).default as unknown as {
      pharos: { position: [number, number, number] }; lights: Array<{ position: [number, number, number] }>;
    };
    const [px, py, pz] = layout.pharos.position;
    expect(py).toBe(PHAROS_Y);
    expect(12 * Math.SQRT2).toBeLessThan(PHAROS_WAVE.rMin);
    expect(PHAROS_LANTERN - PHAROS_Y).toBeLessThan(PHAROS_WAVE.hTop);
    const nearest = Math.min(...layout.lights.map((l) => Math.hypot(l.position[0] - px, l.position[2] - pz)));
    expect(nearest).toBeGreaterThan(PHAROS_WAVE.rMin);
  });
});
