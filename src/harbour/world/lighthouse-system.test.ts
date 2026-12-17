import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

const handoff = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./archipelago-system", () => ({ archipelagoHandoff: () => handoff.current }));

import { createWorldUniforms } from "../engine/uniforms";
import type { EngineContext } from "../engine/types";
import * as textures from "../ocean/textures";
import { COURTYARD_COAL, LighthouseSystem, type LighthouseService } from "./lighthouse-system";
import { hexToHsl, isAlarmScarlet } from "./woodblock-palette";
import { WoodblockMaterials } from "./woodblock-materials";
import { KINDS } from "../lights/lights-service";
import { inScarletGuard } from "../fleet/livery";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("LighthouseSystem woodblock material swap", () => {
  it("keeps the mirror and its descendants shadowless while the tower keeps casting", async () => {
    const uniforms = createWorldUniforms();
    const mats = new WoodblockMaterials(uniforms);
    handoff.current = { materials: mats };
    const release = vi.fn();
    vi.spyOn(textures, "acquireFxTextures").mockResolvedValue({ noise: new THREE.Texture(), release });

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
    const lantern = new THREE.Object3D();
    lantern.name = "lantern";
    lantern.position.set(0, 88, 0);
    root.add(tower, mirror, lantern);

    const scene = new THREE.Scene();
    const services = new Map<string, unknown>([
      ["layout", {
        version: 3,
        pharos: { position: [10, 2, -20], rotationY: 0.4 },
        landmarks: [{ id: "pharos", position: [10, 2, -20] }],
      }],
      ["motion", { reduced: false }],
    ]);
    const ctx = {
      scene, uniforms, services,
      camera: new THREE.PerspectiveCamera(),
      renderer: { domElement: { height: 700 } },
      rig: { distance: 500 },
      timeOfDay: { hour: 12 },
      assets: { gltf: vi.fn(async () => ({ scene: root })) },
    } as unknown as EngineContext;

    const system = new LighthouseSystem();
    await system.init(ctx);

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
