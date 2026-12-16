import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import { HarbourMaterials, WB_SOLID_INK } from "../world/materials";
import { woodblockObjectId } from "../world/shaders/woodblock";
import { assembleShader } from "../engine/shader-recipes";
import { Workers } from "../civic/workers";
import { chainedKitMaterial } from "./figure-kit";

describe("kit derivatives", () => {
  it("invalidates life and civic workers once in both tier directions and unregisters disposed derivatives", () => {
    const mats = new HarbourMaterials(createWorldUniforms());
    const life = chainedKitMaterial(mats, "test", { vertexHead: "", vertexPose: "", uniforms: {} });
    const workers = new Workers(mats, 2, 17);
    const worker = workers.mesh.material as THREE.Material;
    const original = [life, worker].map((m) => m.customProgramCacheKey());
    for (const lite of [true, false]) {
      const versions = [life.version, worker.version];
      mats.setLite(lite); mats.setLite(lite);
      expect([life.version, worker.version]).toEqual(versions.map((v) => v + 1));
      if (!lite) expect([life, worker].map((m) => m.customProgramCacheKey())).toEqual(original);
    }
    life.dispose(); workers.dispose();
    const versions = [life.version, worker.version];
    mats.setLite(true);
    expect([life.version, worker.version]).toEqual(versions);
    mats.dispose();
  });
});

describe("kit derivatives on the woodblock press (Decision #5)", () => {
  it("joins chained figures and civic workers to the MRT pass under their own stable ink id", () => {
    const mats = new HarbourMaterials(createWorldUniforms());
    const life = chainedKitMaterial(mats, "gull", { vertexHead: "", vertexPose: "", uniforms: {} });
    const workers = new Workers(mats, 2, 17);
    const worker = workers.mesh.material as THREE.Material;
    expect([life.userData.wbMrt, worker.userData.wbMrt]).toEqual([undefined, undefined]);
    const keys = [life, worker].map((m) => m.customProgramCacheKey());
    const versions = [life.version, worker.version];
    mats.setWoodblockMrt(true);
    expect([life.version, worker.version]).toEqual(versions.map((v) => v + 1));
    expect([life.userData.wbMrt, worker.userData.wbMrt]).toEqual([true, true]);
    expect([life, worker].map((m) => m.customProgramCacheKey())).toEqual(keys.map((k) => `${k}_wbmrt`));
    const shader = assembleShader(life);
    expect(shader.fragmentShader.match(/layout\(location = 1\) out highp vec4 gInk;/g)).toHaveLength(1);
    expect(shader.defines).toMatchObject({ HB_WB_MRT: "", HB_WB_INK_OUT: "" });
    expect((shader.uniforms.uHbWbInk!.value as THREE.Vector2).toArray()).toEqual([woodblockObjectId("hb_life_gull"), WB_SOLID_INK]);
    expect(assembleShader(worker).uniforms.uHbWbInk!.value.x).toBe(woodblockObjectId("hb_life_civic_worker"));
    // Low: colour only
    mats.setLite(true);
    expect(assembleShader(life).defines).not.toHaveProperty("HB_WB_INK_OUT");
    life.dispose(); workers.dispose();
    mats.setWoodblockMrt(false);
    expect(worker.userData.wbMrt).toBe(true);   // disposed: no longer tracked
    mats.dispose();
  });
});
