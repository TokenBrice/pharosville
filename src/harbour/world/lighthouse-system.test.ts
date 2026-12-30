import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileGlsl, GLSLANG } from "../test-support/glslang";

const handoff = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./archipelago-system", () => ({ archipelagoHandoff: () => handoff.current }));

import { createWorldUniforms } from "../engine/uniforms";
import type { EngineContext } from "../engine/types";
import * as textures from "../ocean/textures";
import { COURTYARD_COAL, LighthouseSystem, PHAROS_CORE, PHAROS_DRUM, pharosCoreColor, type LighthouseService } from "./lighthouse-system";
import { getBeamUniforms } from "../beam/uniforms";
import { hexToHsl, inWarmHueGuard, isAlarmScarlet, WB_FINISHED_BEACON } from "./woodblock-palette";
import { WB_BEACON_CORE, woodblockFinishedBeaconY } from "../engine/woodblock-post";
import { SHAFT_RUNG } from "../beam/shaders/shaft";
import { FLAME_FRAG, FLAME_FRAG_WOODBLOCK, FLAME_STOPS_WOODBLOCK } from "../beam/shaders/flame";
import { WoodblockMaterials } from "./woodblock-materials";
import { KINDS } from "../lights/lights-service";
import { inScarletGuard } from "../fleet/livery";
import { lampGlow, lampRank, lampWaveUniforms } from "../lights/lamp-wave";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const HOUSING_CLAMP = "col = body * mix(1.0, min(1.0, room / max(wbLuma(body), 1e-4)), glow) + veil;";

async function bootLighthouse(opts: {
  root?: THREE.Group;
  position?: [number, number, number];
  rotationY?: number;
  landmarks?: unknown[];
  lantern?: boolean;
  extraCtx?: Record<string, unknown>;
} = {}) {
  const uniforms = createWorldUniforms();
  const mats = new WoodblockMaterials(uniforms);
  handoff.current = { materials: mats };
  const release = vi.fn();
  vi.spyOn(textures, "acquireFxTextures").mockResolvedValue({ noise: new THREE.Texture(), release });
  const root = opts.root ?? new THREE.Group();
  if (opts.lantern !== false) {
    const lantern = new THREE.Object3D();
    lantern.name = "lantern";
    lantern.position.set(0, 88, 0);
    root.add(lantern);
  }
  const scene = new THREE.Scene();
  const services = new Map<string, unknown>([
    ["layout", { version: 3, pharos: { position: opts.position ?? [0, 0, 0], rotationY: opts.rotationY ?? 0 }, landmarks: opts.landmarks ?? [] }],
    ["motion", { reduced: false }],
  ]);
  const ctx = {
    scene, uniforms, services,
    camera: new THREE.PerspectiveCamera(), renderer: { domElement: { height: 700 } },
    assets: { gltf: vi.fn(async () => ({ scene: root })) },
    ...opts.extraCtx,
  } as unknown as EngineContext;
  const system = new LighthouseSystem();
  await system.init(ctx);
  return { system, ctx, scene, root, uniforms, services, mats, release };
}

describe("LighthouseSystem woodblock material swap", () => {
  it("keeps the mirror and its descendants shadowless while the tower keeps casting", async () => {
    const root = new THREE.Group();
    const mesh = (name: string, materialName: string) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ name: materialName }));
      m.name = name;
      return m;
    };
    const tower = mesh("tower_body", "hb_opaque");
    const mirror = new THREE.Group();
    mirror.name = "mirror";
    const frame = mesh("mirror_frame", "hb_opaque");
    const disc = mesh("mirror_disc", "hb_mirror");
    mirror.add(frame, disc);
    root.add(tower, mirror);
    const { system, ctx, scene, uniforms, services, mats, release } = await bootLighthouse({
      root, position: [10, 2, -20], rotationY: 0.4,
      landmarks: [{ id: "pharos", position: [10, 2, -20] }],
      extraCtx: { rig: { distance: 500 }, timeOfDay: { hour: 12 } },
    });

    expect(tower.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(tower.castShadow).toBe(true);
    expect(frame.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(frame.castShadow).toBe(false);
    expect((disc.material as THREE.Material).name).toBe("hb_pharos_mirror");
    expect(disc.castShadow).toBe(false);
    expect(mirror.castShadow).toBe(false);
    let mirrorCasters = 0;
    mirror.traverse((o) => { if (o.castShadow) mirrorCasters++; });
    expect(mirrorCasters).toBe(0);

    // continuous lit level for the beam's fade, and the v3 woodblock beacon glass driven by the reading binder
    const service = services.get("lighthouse") as LighthouseService;
    service.setLitLevel?.(0.35);
    expect(service.litLevel).toBe(0.35);
    expect(service.lit).toBe(false);
    service.setLit(true);
    expect(service.litLevel).toBe(1);
    expect(service.lit).toBe(true);
    service.setLitLevel?.(2);
    expect(service.litLevel).toBe(1);
    const glass = root.getObjectByName("beacon_glass") as THREE.Mesh;
    expect(glass).toBeTruthy();
    expect(glass.castShadow).toBe(false);
    const lensMat = glass.material as THREE.ShaderMaterial;
    expect(lensMat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(lensMat.name).toBe("hb_pharos_lens_wb");
    expect(lensMat.fragmentShader).toContain("uPharosLens");
    const lens = lensMat.uniforms.uPharosLens.value as THREE.Color;
    service.setLens?.("#FFB04A", 1, 0, 0);
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(lens.r).toBeGreaterThan(lens.g);
    expect(lens.r).toBeGreaterThan(0);
    const steady = lens.r + lens.g + lens.b;
    service.setLens?.("#FFB04A", 1, 1, 1);
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(lens.r + lens.g + lens.b).toBeGreaterThan(steady);
    service.setLens?.("#FFB04A", 0, 0, 0);
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(lens.r + lens.g + lens.b).toBe(0);

    // D1=B lens core: printed after the 0.60 B housing clamp, view-facing, night only and strictly on a lit PSI reading
    expect(lensMat.uniforms.uWbEmissiveCap!.value).toBe(0.6);
    const fs = lensMat.fragmentShader;
    const clamp = fs.indexOf(HOUSING_CLAMP);
    const coreAt = fs.indexOf(`col = max(col, uPharosCore * smoothstep(${PHAROS_CORE.focus[0].toFixed(2)}, ${PHAROS_CORE.focus[1].toFixed(2)}, dot(n, V)));`);
    expect(clamp).toBeGreaterThan(-1);
    expect(coreAt).toBeGreaterThan(clamp);
    expect(fs).toContain("uniform float uWbIsLantern;\nuniform vec3 uPharosLens, uPharosCore;");
    const core = lensMat.uniforms.uPharosCore!.value as THREE.Color;
    const coreMax = () => Math.max(core.r, core.g, core.b);
    uniforms.uNight.value = 1;
    service.setLens?.("#FFE0A8", 1, 0, 0);
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(coreMax()).toBe(0);                                   // no readings yet (boot / untried PSI): dark
    services.set("readings", { psi: { lit: false } });
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(coreMax()).toBe(0);                                   // unknown / stale / unlit PSI: dark
    services.set("readings", { psi: { lit: true } });
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(coreMax()).toBeCloseTo(PHAROS_CORE.m, 9);             // lit PSI at night: the exposed core max channel
    const steadyLens = new THREE.Color("#FFE0A8");
    expect(core.g / core.r).toBeCloseTo(steadyLens.g / steadyLens.r, 6); // the PSI band colour, never the beam's FIRE_WARM
    expect(core.b / core.r).toBeCloseTo(steadyLens.b / steadyLens.r, 6);
    uniforms.uNight.value = 0;
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(coreMax()).toBe(0);                                   // by day the glass and its day flash carry the PSI

    system.dispose(ctx);
    expect(release).toHaveBeenCalledOnce();
    expect(scene.children).toHaveLength(0);
    mats.dispose();
  });
});

describe("courtyard brazier coal (P0-06)", () => {
  it("glows amber outside the One Scarlet band", () => {
    expect(isAlarmScarlet(COURTYARD_COAL)).toBe(false);
    expect(hexToHsl(COURTYARD_COAL).hDeg).toBeGreaterThanOrEqual(36);
  });

  it("lights its brazier pools in the coal's own alarm-safe amber, never the One Scarlet", () => {
    const light = KINDS.brazier.color;
    expect(light.toLowerCase()).toBe(COURTYARD_COAL.toLowerCase());
    expect(isAlarmScarlet(light)).toBe(false);
    expect(inScarletGuard(light)).toBe(false);
    expect(hexToHsl(light).hDeg).toBeGreaterThanOrEqual(36);
  });
});

describe("D1=B Pharos lens core and the v3 steady flame", () => {
  it("prints the lit PSI core on the finished beacon (Y ≈ 0.85-0.87) at any bloom lift, above the 0.92 B shaft rung", () => {
    expect(PHAROS_CORE.m).toBe(WB_BEACON_CORE.m);
    const shaftY = SHAFT_RUNG * WB_FINISHED_BEACON;
    expect(shaftY).toBeLessThanOrEqual(0.782);
    // the scene core alone, and with the ADD bloom lifting its exposed max channel by up to +3
    for (const lift of [0, 0.2, 0.5, 1, 3]) {
      const y = woodblockFinishedBeaconY(PHAROS_CORE.m + lift);
      expect(y).toBeGreaterThanOrEqual(0.85);
      expect(y).toBeLessThanOrEqual(0.877);
      expect(y - shaftY).toBeGreaterThan(0.06);
    }
    // the core colour: PSI band hue at max channel m × gate, zero when gated off
    const out = new THREE.Color();
    for (const hex of ["#FFE0A8", "#FFB04A", "#FF5A3E"]) {
      const lens = new THREE.Color(hex);
      pharosCoreColor(out, lens, 1);
      expect(Math.max(out.r, out.g, out.b)).toBeCloseTo(PHAROS_CORE.m, 9);
      expect(out.g / out.r).toBeCloseTo(lens.g / lens.r, 9);
      pharosCoreColor(out, lens, 0.5);
      expect(Math.max(out.r, out.g, out.b)).toBeCloseTo(PHAROS_CORE.m * 0.5, 9);
      pharosCoreColor(out, lens, 0);
      expect(out.r + out.g + out.b).toBe(0);
    }
  });

  it("moves the steady flame's cool stops out of the One Scarlet on v3, luminance kept, v2 untouched", () => {
    const legacy = { soot: [0.48, 0.03, 0.005], crimson: [0.95, 0.18, 0.02], orange: [1.0, 0.44, 0.06] } as const;
    const Y = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    for (const [name, hex] of Object.entries(FLAME_STOPS_WOODBLOCK) as [keyof typeof legacy, string][]) {
      expect(hexToHsl(hex).hDeg).toBeGreaterThanOrEqual(36);
      expect(isAlarmScarlet(hex)).toBe(false);
      expect(inWarmHueGuard(hex)).toBe(false);
      const c = new THREE.Color(hex);
      expect(FLAME_FRAG_WOODBLOCK).toContain(`vec3 ${name} = vec3(${[c.r, c.g, c.b].map((v) => v.toFixed(4)).join(", ")});`);
      expect(Math.abs(Y([c.r, c.g, c.b]) - Y(legacy[name]))).toBeLessThan(0.01);
      expect(FLAME_FRAG).toContain(`vec3 ${name} = vec3(${legacy[name].map(String).join(", ").replace("1, ", "1.0, ")});`);
    }
    expect(FLAME_FRAG_WOODBLOCK).toContain("col *= uTint;");     // an alarm PSI still reddens the whole fire
  });

  it("exempts the PSI lens from the lamp wave: its own uWbIsLantern 0, so the glass holds across uLampArrive 0 → 1", async () => {
    const { system, ctx, root, services, mats } = await bootLighthouse();
    const glass = root.getObjectByName("beacon_glass") as THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
    const mat = glass.material, fs = mat.fragmentShader;
    // its own override (never a shared lantern flag) and the explicit 0.60 B cap
    expect(mat.uniforms.uWbIsLantern!.value).toBe(0);
    expect(mat.uniforms.uWbEmissiveCap!.value).toBe(0.6);
    // the sphere carries no pane attributes (vWbPane.w = 0), so the glass glow reads the night clock, never waveG
    expect(glass.geometry.getAttribute("hbWin")).toBeUndefined();
    expect(fs).toContain("float pane = vWbPane.w * (1.0 - uWbIsLantern);");
    expect(fs).toContain("float glow = smoothstep(0.02, 0.6, uWbIsLantern > 0.5 || pane > 0.5 ? waveG : uWindowGlow);");
    // CPU twin of that selection across the arrival beat: a lantern's glow climbs with uLampArrive, the lens's holds
    const before = lampWaveUniforms.uLampArrive.value;
    const glowOf = (isLantern: number, pane: number, g: number, arrive: number) =>
      isLantern > 0.5 || pane > 0.5 ? lampGlow(g, lampRank(0, 88, 0, 0, { x: 0, z: 0, footY: 0, rMin: 20, rMax: 420, hTop: 92, spread: 0.4, fromEdge: 0 }), 0.4, arrive) : g;
    const lens: number[] = [], lan: number[] = [];
    for (const arrive of [0, 0.25, 0.5, 0.75, 1]) {
      lampWaveUniforms.uLampArrive.value = arrive;
      lens.push(glowOf(mat.uniforms.uWbIsLantern!.value as number, 0, 0.9, arrive));
      lan.push(glowOf(1, 0, 0.9, arrive));
    }
    lampWaveUniforms.uLampArrive.value = before;
    expect(new Set(lens).size).toBe(1);
    expect(lens[0]).toBe(0.9);
    expect(lan[0]).toBe(0);
    expect(lan[4]).toBeGreaterThan(0);
    // and the PSI terms the binder drives stay the reading's alone (uPharosLens set through the service)
    const service = services.get("lighthouse") as LighthouseService;
    const lensCol = mat.uniforms.uPharosLens!.value as THREE.Color;
    const sums: number[] = [];
    for (const arrive of [0, 0.5, 1]) {
      lampWaveUniforms.uLampArrive.value = arrive;
      service.setLens?.("#FFB04A", 1, 0, 0);
      system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
      sums.push(lensCol.r + lensCol.g + lensCol.b);
    }
    lampWaveUniforms.uLampArrive.value = before;
    expect(sums[0]).toBeGreaterThan(0);
    expect(new Set(sums.map((v) => v.toFixed(9))).size).toBe(1);
    system.dispose(ctx);
    mats.dispose();
  });

  it("P2-10 the Fresnel drum: stepped brass ring catch from BEAM_LIGHT_GLSL, before the housing clamp, strictly on a lit PSI", async () => {
    const { system, ctx, root, uniforms, services, mats } = await bootLighthouse();
    const glass = root.getObjectByName("beacon_glass") as THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
    // D1=B kept: the smooth sphere core and its focus
    expect(glass.geometry.parameters).toMatchObject({ radius: 1.35, widthSegments: 14, heightSegments: 10 });
    expect(PHAROS_CORE.focus).toEqual([0.55, 0.85]);
    const mat = glass.material, fs = mat.fragmentShader;
    expect(fs).toContain("uniform float uPharosDrum;");
    expect(fs).toContain("vec3 hbPharosFire(vec3 p, vec3 n)");
    expect(fs).toContain(`(p.y - uBeamPos.y) / ${PHAROS_DRUM.ringM.toFixed(2)}`);
    // the ring catch joins the glass before the 0.60 B housing clamp (never lifting it past its rung); the core after it
    const drumAt = fs.indexOf("hbDrumCatch(vWbWorld, n, V) * uPharosDrum");
    expect(drumAt).toBeGreaterThan(-1);
    expect(drumAt).toBeLessThan(fs.indexOf(HOUSING_CLAMP));
    // no derivative after a discard in the drum's path (it runs in main's uniform control flow)
    expect(fs.slice(0, drumAt)).not.toMatch(/\bdiscard\b/);
    // the beam's own uniforms (shared with the shaft and the kit), never copies
    const bu = getBeamUniforms(ctx);
    for (const k of ["uBeamPos", "uBeamAngle", "uPharosFire", "uPharosAxis"] as const) expect(mat.uniforms[k]).toBe(bu[k]);
    const drum = () => mat.uniforms.uPharosDrum!.value as number;
    const service = services.get("lighthouse") as LighthouseService;
    service.setLens?.("#FFE0A8", 1, 0, 0);
    uniforms.uNight.value = 1;
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(drum()).toBe(0);                                        // boot / untried PSI: no catch
    services.set("readings", { psi: { lit: false } });
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(drum()).toBe(0);                                        // unlit / stale: no catch
    services.set("readings", { psi: { lit: true } });
    system.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx);
    expect(drum()).toBeCloseTo(PHAROS_DRUM.gain, 9);
    // no new lights: the scene keeps the fire's two point lights
    let points = 0;
    (ctx.scene as THREE.Scene).traverse((o) => { if ((o as THREE.PointLight).isPointLight) points++; });
    expect(points).toBe(2);
    // the brass of the catch is a warm pigment outside the One Scarlet
    const brass = `#${new THREE.Color().setRGB(...PHAROS_DRUM.brass, THREE.LinearSRGBColorSpace).getHexString()}`;
    expect(isAlarmScarlet(brass)).toBe(false);
    expect(inWarmHueGuard(brass)).toBe(false);
    if (GLSLANG) {
      const d = Object.entries({ USE_COLOR: "", ...(mat.defines as Record<string, string>) }).map(([k, v]) => `#define ${k} ${v}`).join("\n");
      const head = "\n#define varying in\n#define texture2D texture\nprecision highp float;\nprecision highp int;\nprecision highp sampler2DShadow;\nuniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;\n";
      expect(compileGlsl("lens.frag", `#version 300 es\n${d}${head}${fs}`)).toBe("");
    }
    system.dispose(ctx);
    mats.dispose();
  });

  it("swaps the v3 Pharos flames onto the One-Scarlet-safe program", async () => {
    const { system, ctx, scene, mats } = await bootLighthouse({ lantern: false });
    const flames = scene.getObjectByName("pharos-flames") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    expect(flames.material.fragmentShader).toBe(FLAME_FRAG_WOODBLOCK);
    system.dispose(ctx);
    mats.dispose();
  });
});

describe("P3-B the Tide-Stone on the woodblock Pharos", () => {
  const frame = { delta: 1 / 60, elapsed: 0, nowMs: 0 };
  function tideMesh(): THREE.Mesh {
    const g = new THREE.PlaneGeometry(8.4, 3.2, 10, 1);
    const n = g.getAttribute("position").count;
    // the kit's COLOR_0: limestone rgb, pattern id / 16 in alpha (legacyColors recovers it)
    g.setAttribute("color", new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 === 3 ? 2 / 16 : 0.8)), 4));
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name: "hb_opaque", vertexColors: true }));
    m.name = "tide_stone";
    return m;
  }

  it("carves the live PSI record on its own hb_wb_tidestone program, dries on a stale truth, and disposes its texture + program", async () => {
    const root = new THREE.Group();
    const tide = tideMesh();
    root.add(tide);
    const { system, ctx, services, mats } = await bootLighthouse({ root });
    const mat = tide.material as THREE.ShaderMaterial;
    expect(mat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(mat.name).toBe("hb_wb_tidestone");
    expect(mat.fragmentShader).toContain("albedo = hbTideStone(albedo, vWbUv, tideGroove);");
    expect(mat.defines).toHaveProperty("WB_PATTERN_ATTR");
    expect(tide.castShadow).toBe(false);
    const tex = mat.uniforms.uTideTex!.value as THREE.DataTexture;
    const data = tex.image.data as Uint8Array;
    const service = services.get("lighthouse") as LighthouseService;

    // boot: no model, no feed: the dry blank stone, and the twin says why
    system.update(frame, ctx);
    expect(mat.uniforms.uTideOn!.value).toBe(0);
    expect(service.tideStoneText?.()).toMatch(/stale or unavailable, so no tide is drawn/);

    const T = Date.UTC(2026, 11, 20) / 1000;
    const history = [{ date: T - 86_400, score: 70, methodologyVersion: "psi-1" }, { date: T, score: 72, methodologyVersion: "psi-1" }];
    const model = {
      truth: { stability: { state: "current" } },
      readings: { psi: { score: 74, computedAt: T + 3600, methodologyVersion: "psi-1" }, psiArchive: history },
    };
    services.set("model", model);
    // A newer/unrelated feed payload must not mix into the installed model snapshot
    services.set("feed", { payloads: { stability: { data: { history: [{ date: T, score: 10, methodologyVersion: "psi-2" }], current: { score: 10, band: "CRISIS", methodologyVersion: "psi-2" } } } } });
    system.update(frame, ctx);
    expect(data[29 * 4]).toBe(Math.round(0.74 * 255));      // the live score overrides today's record, rightmost
    expect(data[29 * 4 + 3]).toBe(255);
    expect(data[28 * 4]).toBe(Math.round(0.7 * 255));
    expect(mat.uniforms.uTideOn!.value).toBeGreaterThan(0);
    expect(service.tideStoneText?.()).toBe("Tide-Stone: PSI 70.0 to 74.0 on 2 of 30 days, 2026-11-21 to 2026-12-20 UTC. Live reading 74.0 is the rightmost column.");

    // the stability truth goes stale: nothing carved (reduced motion: at once)
    model.truth.stability.state = "stale";
    services.set("motion", { reduced: true });
    system.update(frame, ctx);
    expect(mat.uniforms.uTideOn!.value).toBe(0);
    expect(data.every((b) => b === 0)).toBe(true);
    expect(service.tideStoneText?.()).toMatch(/stale or unavailable/);

    const texDispose = vi.fn(), matDispose = vi.fn();
    tex.addEventListener("dispose", texDispose);
    mat.addEventListener("dispose", matDispose);
    system.dispose(ctx);
    expect(texDispose).toHaveBeenCalledOnce();
    expect(matDispose).toHaveBeenCalledOnce();
    mats.dispose();
  });

  it("leaves the plain dressed tablet outside the woodblock press (v1 / v2)", async () => {
    const root = new THREE.Group();
    const tide = tideMesh();
    root.add(tide);
    handoff.current = null;
    const uniforms = createWorldUniforms();
    vi.spyOn(textures, "acquireFxTextures").mockResolvedValue({ noise: new THREE.Texture(), release: vi.fn() });
    const services = new Map<string, unknown>([["layout", { version: 2, pharos: { position: [0, 0, 0], rotationY: 0 }, landmarks: [] }], ["motion", { reduced: false }]]);
    const ctx = {
      scene: new THREE.Scene(), uniforms, services, camera: new THREE.PerspectiveCamera(), renderer: { domElement: { height: 700 } },
      assets: { gltf: vi.fn(async () => ({ scene: root })) },
    } as unknown as EngineContext;
    const system = new LighthouseSystem();
    await system.init(ctx);
    expect((tide.material as THREE.Material).name).not.toBe("hb_wb_tidestone");
    expect((services.get("lighthouse") as LighthouseService).tideStoneText?.()).toMatch(/plain dressed tablet/);
    system.update(frame, ctx);
    system.dispose(ctx);
  });
});

describe("LighthouseSystem ownership", () => {
  const merging = () => {
    const root = new THREE.Group(), stone = new THREE.MeshStandardMaterial({ name: "hb_opaque" });
    for (const name of ["tower", "statue"]) { const m = new THREE.Mesh(new THREE.BoxGeometry(), stone); m.name = name; root.add(m); }
    return root;
  };

  it("disposes the merged tower and releases its textures exactly once", async () => {
    const { system, ctx, release, mats } = await bootLighthouse({ root: merging() });
    const merged = (system as unknown as { merged: THREE.Mesh[] }).merged;
    expect(merged).toHaveLength(1);
    const freed = vi.fn(); merged[0].geometry.addEventListener("dispose", freed);
    system.dispose(ctx); system.dispose(ctx);
    expect(freed).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce();
    mats.dispose();
  });

  it("evicts its patched lens from the shared cache, so the next lighthouse patches a clean program", async () => {
    const first = await bootLighthouse({ root: new THREE.Group() });
    const glass = first.root.getObjectByName("beacon_glass") as THREE.Mesh, lens = glass.material as THREE.ShaderMaterial;
    const freed = vi.fn(); lens.addEventListener("dispose", freed);
    first.system.dispose(first.ctx);
    expect(freed).toHaveBeenCalledOnce();
    expect(glass.parent).toBeNull();
    const next = new LighthouseSystem();
    await next.init(first.ctx);
    const again = (first.root.getObjectByName("beacon_glass") as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(again).not.toBe(lens);
    expect(again.fragmentShader).toBe(lens.fragmentShader);
    next.dispose(first.ctx); first.mats.dispose();
  });

  it.each(["tower", "textures"])("publishes nothing when disposed while its %s load", async (stage) => {
    let land!: () => void;
    const gate = new Promise<void>((done) => { land = done; }), release = vi.fn(), scene = new THREE.Scene();
    const mats = new WoodblockMaterials(createWorldUniforms()); handoff.current = { materials: mats };
    vi.spyOn(textures, "acquireFxTextures").mockImplementation(async () => {
      if (stage === "textures") await gate;
      return { noise: new THREE.Texture(), release } as unknown as Awaited<ReturnType<typeof textures.acquireFxTextures>>;
    });
    const services = new Map<string, unknown>([["layout", { version: 3, pharos: { position: [0, 0, 0], rotationY: 0 }, landmarks: [] }], ["motion", { reduced: false }]]);
    const ctx = {
      scene, services, uniforms: createWorldUniforms(), camera: new THREE.PerspectiveCamera(), renderer: { domElement: { height: 700 } },
      assets: { gltf: async () => { if (stage === "tower") await gate; return { scene: merging() }; } },
    } as unknown as EngineContext;
    const system = new LighthouseSystem(), pending = system.init(ctx);
    await new Promise((done) => setTimeout(done, 0));
    system.dispose(ctx);
    const left = scene.children.length;
    land(); await pending;
    expect(scene.children).toHaveLength(left);
    expect(services.has("lighthouse")).toBe(false);
    expect(release).toHaveBeenCalledTimes(stage === "textures" ? 1 : 0);
    mats.dispose();
  });
});
