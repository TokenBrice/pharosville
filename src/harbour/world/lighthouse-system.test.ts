import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";

const handoff = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./archipelago-system", () => ({ archipelagoHandoff: () => handoff.current }));

import { createWorldUniforms } from "../engine/uniforms";
import type { EngineContext } from "../engine/types";
import * as textures from "../ocean/textures";
import { LighthouseSystem } from "./lighthouse-system";
import { WoodblockMaterials } from "./woodblock-materials";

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

    system.dispose(ctx);
    expect(release).toHaveBeenCalledOnce();
    expect(scene.children).toHaveLength(0);
    mats.dispose();
  });
});
