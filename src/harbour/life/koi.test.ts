import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layout from "../data/layout.json";
import type { HarbourMaterials } from "../world/materials";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { Koi, KOI_COUNT, KOI_PATH_MAX, KOI_PIGMENTS, koiAt, koiPaths, lagoonFrom, type KoiLagoon } from "./koi";

const mats = { kit: () => new THREE.MeshStandardMaterial(), track: () => undefined } as unknown as HarbourMaterials;
type Island = { id: string; land: Array<{ holes: Array<Array<[number, number]>> }> };
const hole = (layout as unknown as { islands: Island[] }).islands.find((i) => i.id === "stroll-garden")!.land[0].holes[0];

describe("the Stroll Garden's koi (v3 archipelago life)", () => {
  it("swim the Koi Lagoon the island actually carves (its hole in the coast)", () => {
    const l = lagoonFrom(hole)!;
    expect(l.x).toBeCloseTo(-160, 0);
    expect(l.z).toBeCloseTo(80, 0);
    expect(l.rx).toBeGreaterThan(12);
    expect(l.rz).toBeGreaterThan(8);
    expect(lagoonFrom([[0, 0], [1, 1]])).toBeNull();
  });

  it("stay strictly inside the lagoon water, nose and tail included, all day long", () => {
    const l: KoiLagoon = lagoonFrom(hole)!;
    // the fish's reach from its path point: 0.78 m nose / tail × the 1.3 drawn scale, plus its sway
    const reach = 0.78 * 1.3 + 0.3;
    for (const p of koiPaths()) {
      expect(p.scale).toBeLessThanOrEqual(KOI_PATH_MAX);
      for (let t = 0; t < 3600; t += 7.3) {
        const [x, z] = koiAt(l, p, t);
        const e = Math.hypot((x - l.x) / (l.rx - reach), (z - l.z) / (l.rz - reach));
        expect(e).toBeLessThan(1);
      }
    }
  });

  it("wear only woodblock pigments, never the alarm scarlet", () => {
    expect(Object.values(KOI_PIGMENTS).sort()).toEqual(["#1a2834", "#8c4a36", "#d89b44", "#f2e8cf"]);
    for (const hex of Object.values(KOI_PIGMENTS)) expect(isAlarmScarlet(hex)).toBe(false);
  });

  it("are one instanced draw of a dozen, and hold their pose under reduced motion", () => {
    const koi = new Koi(lagoonFrom(hole)!, mats);
    expect(koi.mesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(koi.mesh.count).toBe(KOI_COUNT);
    expect(KOI_COUNT).toBe(12);
    koi.update(0.5, true);
    expect(koi.uniforms.uKoiT.value).toBeCloseTo(0.5);
    koi.update(10, false);
    expect(koi.uniforms.uKoiT.value).toBeCloseTo(0.5);
    // some swim each way round, every lap lazy (over a minute)
    const speeds = koi.paths.map((p) => p.speed);
    expect(speeds.some((s) => s < 0) && speeds.some((s) => s > 0)).toBe(true);
    for (const s of speeds) expect(Math.abs(2 * Math.PI / s)).toBeGreaterThan(60);
    koi.dispose();
  });
});
