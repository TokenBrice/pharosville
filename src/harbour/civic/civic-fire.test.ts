import * as THREE from "three";
import { afterEach, describe, expect, it } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import { isAlarmScarlet } from "../world/woodblock-palette";
import { EMISSIVE_CAPS, EMISSIVE_ROLES, WB_FINISHED_BEACON, WB_LIVED_RUNG, woodblockGlobals } from "../world/shaders/woodblock";
import type { LoadedPlot } from "./assemble";
import { BURN_GLOW_WB, BurnFurnace } from "./burn";
import { HarbourMaterials } from "../world/materials";
import {
  CIVIC_FIRE_CAP, CIVIC_FIRE_WB, civicFireLuma, EMBER_FRAG_WOODBLOCK, FLAME_FRAG_WOODBLOCK, GLINT_FRAG_WOODBLOCK, setWoodblockCivicFire,
} from "./fx";
import { MINT_GLOW_WB, MintWorks } from "./mint";

/**
 * Law 4 on the v3 civic fires (P1-12 ratio ladder): against the finished beacon B (WB_FINISHED_BEACON), the composited
 * Burn and Mint fire (coal bed / furnace glow + flame cards + sparks / glints, stacked) never print above 0.428 B (the
 * old 0.28 linear Y against the 0.654 beacon, kept as a ratio).
 */
const LUMA = [0.2126, 0.7152, 0.0722] as const;
const lumaOf = (c: THREE.Color) => c.r * LUMA[0] + c.g * LUMA[1] + c.b * LUMA[2];
const LIMIT = (0.28 / 0.654) * WB_FINISHED_BEACON;
const EXPOSURES = [0.55, 1, 1.9];

function plot(kind: string, nodes: Array<{ name: string; origin: [number, number, number] }>): LoadedPlot {
  const root = new THREE.Group();
  root.updateMatrixWorld(true);
  const map = new Map<string, THREE.Object3D>();
  for (const n of nodes) {
    const o = n.name === "fire_core" ? new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)) : new THREE.Object3D();
    o.name = n.name;
    o.position.set(...n.origin);
    root.add(o);
    map.set(n.name, o);
  }
  return {
    plot: { id: kind, kind, position: [0, 0, 0], rotationY: 0, footprint: [30, 30] },
    spec: { file: `${kind}.glb`, footprint: null, nodes },
    root, nodes: map,
  };
}
const burnPlot = () => plot("burn", [
  { name: "fire_core", origin: [0, 5, 0] }, { name: "fire_emitter", origin: [0, 6, 0] }, { name: "smoke_emitter", origin: [0, 18, 0] },
  { name: "coin_chute", origin: [6, 8, 0] }, { name: "coin_chute_end", origin: [2, 7, 0] },
]);
const mintPlot = () => plot("mint", [
  { name: "chimney_0", origin: [4, 12, 0] }, { name: "chimney_1", origin: [-4, 12, 0] }, { name: "press_0", origin: [0, 3, 10] }, { name: "press_1", origin: [3, 3, 10] },
]);

/** Worst-case stack of bounded layers: each one an "over" blend (premultiplied c·a + dst·(1 − a)) of a capped colour. */
function composite(base: number, layers: readonly number[], alphas: readonly number[]): number {
  let dst = base;
  layers.forEach((y, i) => { const a = alphas[i % alphas.length]!; dst = y * a + dst * (1 - a); });
  return dst;
}

afterEach(() => { woodblockGlobals.uWbExposure.value = 1; setWoodblockCivicFire(false); });

describe("v3 civic fire (Law 4)", () => {
  it("breathes with the live flow and the flicker, above the window rung, never above the civic cap", () => {
    expect(CIVIC_FIRE_CAP).toBeCloseTo(WB_LIVED_RUNG.civic * WB_FINISHED_BEACON, 12);
    expect(CIVIC_FIRE_CAP / WB_FINISHED_BEACON).toBeLessThanOrEqual(0.42 + 1e-12);
    let prev = 0;
    for (let flow = 0; flow <= 1.0001; flow += 0.1) {
      for (let f = -1; f <= 1.0001; f += 0.25) {
        const y = civicFireLuma(flow, f, false);
        expect(y).toBeLessThanOrEqual(CIVIC_FIRE_CAP);
        expect(y).toBeGreaterThan(EMISSIVE_CAPS[EMISSIVE_ROLES.window] * WB_FINISHED_BEACON);   // the fire leads the windows
      }
      const mid = civicFireLuma(flow, 0, false);
      expect(mid).toBeGreaterThan(prev);                                      // the live flow still reads in it
      prev = mid;
    }
    expect(civicFireLuma(1, 1, true)).toBeLessThan(EMISSIVE_CAPS[EMISSIVE_ROLES.lantern] * WB_FINISHED_BEACON);   // banked: a dull bed
    for (const hex of [...Object.values(CIVIC_FIRE_WB), BURN_GLOW_WB, MINT_GLOW_WB]) expect(isAlarmScarlet(hex), hex).toBe(false);
  });

  it("caps every v3 fire fragment in the shader and blends it bounded (CPU twin of the flame ramp)", () => {
    for (const src of [FLAME_FRAG_WOODBLOCK, EMBER_FRAG_WOODBLOCK, GLINT_FRAG_WOODBLOCK]) {
      expect(src).toContain("uCap");
      expect(src).toContain("/ max(uWbExposure, 1e-3)");
    }
    expect(FLAME_FRAG_WOODBLOCK).toContain("col *= min(1.0, uCap / max(dot(col, vec3(0.2126, 0.7152, 0.0722)), 1e-4));");
    // the flame ramp at its cap: the white-hot core prints at uCap, the body and tips under it
    const c = (hex: string) => new THREE.Color(hex);
    const ramp = [CIVIC_FIRE_WB.soot, CIVIC_FIRE_WB.tip, CIVIC_FIRE_WB.body, CIVIC_FIRE_WB.gold, CIVIC_FIRE_WB.white].map(c);
    const white = lumaOf(ramp[4]!);
    const cap = CIVIC_FIRE_CAP;
    for (let i = 0; i <= 100; i++) {
      const heat = i / 100;
      const seg = heat < 0.25 ? [0, heat / 0.25] : heat < 0.55 ? [1, (heat - 0.25) / 0.3] : heat < 0.8 ? [2, (heat - 0.55) / 0.25] : [3, (heat - 0.8) / 0.2];
      const col = ramp[seg[0]!]!.clone().lerp(ramp[seg[0]! + 1]!, seg[1]!).multiplyScalar((cap * (0.5 + 0.5 * heat)) / white);
      const y = Math.min(lumaOf(col), cap);
      expect(y).toBeLessThanOrEqual(cap + 1e-9);
      if (heat === 1) expect(y).toBeCloseTo(cap, 6);
    }
  });

  it("keeps the composited v3 Burn (coal bed + flame cards + sparks + smoke belly) <= 0.428 B linear Y", () => {
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture(), { woodblock: true });
    const u = createWorldUniforms(), cam = new THREE.PerspectiveCamera(30, 1.6, 1, 4000);
    const coalHex = new THREE.Color(BURN_GLOW_WB);
    const burnMat = (burn as unknown as { glowMat: THREE.MeshBasicMaterial }).glowMat;
    expect(burnMat.name).toBe("hb_civic_glow_wb");
    expect(isAlarmScarlet(`#${burnMat.color.getHexString()}`)).toBe(false);
    const flames = burn.flames.mesh.material as THREE.ShaderMaterial, embers = burn.embers.points.material as THREE.ShaderMaterial;
    expect(flames.fragmentShader).toBe(FLAME_FRAG_WOODBLOCK);
    expect([flames.blendSrc, flames.blendDst]).toEqual([THREE.OneFactor, THREE.OneMinusSrcAlphaFactor]);
    expect(embers.fragmentShader).toBe(EMBER_FRAG_WOODBLOCK);
    expect(embers.blendDst).toBe(THREE.OneMinusSrcAlphaFactor);   // bounded, never additive on v3
    let peakNight = 0;
    for (const exposure of EXPOSURES) {
      woodblockGlobals.uWbExposure.value = exposure;
      for (const night of [0, 0.5, 1]) {
        u.uNight.value = night;
        for (const [level, banked] of [[0, true], [0.2, false], [0.8, false], [1.4, false], [3, false]] as const) {
          for (let i = 0; i < 90; i++) {
            burn.update(1 / 30, level, -1, banked, true, [1, 0], 0.4, u, cam, 900);
            const coal = lumaOf(coalHex) * burn.glow.value * exposure;
            const flame = burn.flames.u.uCap.value, spark = burn.embers.u.uCap.value;
            const belly = lumaOf(burn.smoke.u.uUnder.value) * exposure;
            for (const v of [coal, flame, spark, belly]) expect(v).toBeLessThanOrEqual(CIVIC_FIRE_CAP + 1e-9);
            for (const alphas of [[1], [0.9, 0.4], [0.3]]) {
              const y = composite(coal, [flame, flame, spark, flame], alphas);
              expect(y).toBeLessThanOrEqual(LIMIT);
              if (night === 1 && !banked) peakNight = Math.max(peakNight, y);
            }
          }
        }
      }
    }
    // a working fire still out-burns the inhabited windows at night
    expect(peakNight).toBeGreaterThan(WB_LIVED_RUNG.window * WB_FINISHED_BEACON);
    burn.dispose();
  });

  it("keeps the composited v3 Mint (furnace glow + struck glints + smoke belly) <= 0.428 B linear Y", () => {
    setWoodblockCivicFire(true);                     // the archipelago's live press mode picks the v3 programs
    const mint = new MintWorks(mintPlot(), new THREE.Texture());
    expect(mint.woodblock).toBe(true);
    const glints = mint.glints.mesh.material as THREE.ShaderMaterial;
    expect(glints.fragmentShader).toBe(GLINT_FRAG_WOODBLOCK);
    expect(glints.blendDst).toBe(THREE.OneMinusSrcAlphaFactor);
    const u = createWorldUniforms(), furnace = new THREE.Color(MINT_GLOW_WB);
    const mintMat = (mint as unknown as { glowMat: THREE.MeshBasicMaterial }).glowMat;
    expect(mintMat.name).toBe("hb_civic_glow_wb");
    expect(isAlarmScarlet(`#${mintMat.color.getHexString()}`)).toBe(false);
    for (const exposure of EXPOSURES) {
      woodblockGlobals.uWbExposure.value = exposure;
      for (const night of [0, 1]) {
        u.uNight.value = night;
        for (const [level, banked] of [[0, true], [0.3, false], [1.4, false], [4, false]] as const) {
          for (let i = 0; i < 60; i++) {
            mint.update(1 / 30, level, banked, true, [1, 0], 0.4, u);
            const glow = lumaOf(furnace) * mint.glow.value * exposure, glint = mint.glints.u.uCap.value;
            const belly = lumaOf(mint.smoke.u.uUnder.value) * exposure;
            for (const v of [glow, glint, belly]) expect(v).toBeLessThanOrEqual(CIVIC_FIRE_CAP + 1e-9);
            // Unlit v3 glow + <=0.055 overlapping furnace light sprite stays cleanly <= 0.428 B (Law 4)
            expect(glow + 0.055).toBeLessThanOrEqual(LIMIT);
            for (const alphas of [[1], [0.6]]) expect(composite(glow, [glint, glint], alphas)).toBeLessThanOrEqual(LIMIT);
          }
        }
      }
    }
    mint.dispose();
  });

  it("leaves the v2 civic fire exactly as it was", () => {
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture());
    expect(burn.woodblock).toBe(false);
    const flames = burn.flames.mesh.material as THREE.ShaderMaterial, embers = burn.embers.points.material as THREE.ShaderMaterial;
    expect(flames.name).toBe("hb_civic_flames");
    expect(flames.fragmentShader).not.toContain("uCap");
    expect(embers.name).toBe("hb_civic_embers");
    expect(embers.blendDst).toBe(THREE.OneFactor);
    const u = createWorldUniforms();
    u.uNight.value = 1;
    burn.update(1 / 30, 1, 0, false, false, [1, 0], 0.4, u, new THREE.PerspectiveCamera(), 900);
    burn.update(1 / 30, 1, 0, false, false, [1, 0], 0.4, u, new THREE.PerspectiveCamera(), 900);
    expect(burn.glow.value).toBeCloseTo((0.8 + 2.2 * 1) * (0.7 + 1.1), 6);   // the v2 formula, unclamped
    const mint = new MintWorks(mintPlot(), new THREE.Texture());
    expect((mint.glints.mesh.material as THREE.ShaderMaterial).name).toBe("hb_civic_glints");
    burn.dispose(); mint.dispose();
  });
});

describe("burn coins on the woodblock press (Decision #5)", () => {
  it("prints the coins as MRT solids and keeps the fire, embers, smoke and glow as Pass-B overlays", () => {
    const burn = new BurnFurnace(burnPlot(), new THREE.Texture(), { woodblock: true });
    const mats = new HarbourMaterials(createWorldUniforms());
    mats.setWoodblockMrt(true);
    const coin = burn.group.getObjectByName("burn-coins") as THREE.InstancedMesh;
    expect((coin.material as THREE.Material).userData.wbMrt).toBe(true);
    const glow = (burn as unknown as { glowMat: THREE.Material }).glowMat;
    for (const fx of [burn.flames.mesh.material, burn.embers.points.material, burn.smoke.mesh.material, glow] as THREE.Material[]) {
      expect(fx.userData.wbMrt).toBeUndefined();
    }
    mats.dispose();
    expect((coin.material as THREE.Material).userData.wbMrt).toBeUndefined();
    burn.dispose();
  });
});
