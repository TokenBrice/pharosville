import * as THREE from "three";
import { patch } from "../engine/shader-patch";
import { WB_GC_POSE_GLSL } from "./shaders/woodblock";

const GC_ROCK_DEPTH_VERT_HEAD = /* glsl */ `
attribute vec4 aInstPos;
attribute vec4 aInstGround;
attribute vec4 aInstMeta;
`;

/**
 * v3 (hb_wb_groundcover): the static key-shadow depth twin of the woodblock ground-cover rocks. It poses each rock with
 * the same orthogonal instance frame as WB_GC (wbGcFrame: yaw, uniform scale, tilt toward the terrain normal), so the
 * key shadow sits exactly under the printed stone. Pose parity: hb_wb_groundcover keeps its rocks static too (no
 * viewer-distance shrink or sink, which this twin could not follow: it renders from the key light), and the CPU far
 * cull (HBGC_FAR_CULL_ALL_DISTANCE) hides both together. Rocks never sway; ShadowCasters caches it on held frames.
 */
export function createWoodblockRockDepthMaterial(): THREE.MeshDepthMaterial {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.FrontSide });
  mat.name = "hb_wb_groundcover_rock_depth";
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = patch(
      shader.vertexShader,
      "#include <common>",
      `#include <common>\n${GC_ROCK_DEPTH_VERT_HEAD}${WB_GC_POSE_GLSL}`,
      { id: "gc.wbdepth.1.common" },
    );
    shader.vertexShader = patch(
      shader.vertexShader,
      "#include <begin_vertex>",
      `#include <begin_vertex>
  {
    float wbA = clamp(wbGcArch(aInstMeta), 0.0, 6.0);
    mat3 wbM = wbGcFrame(aInstPos.w, 0.4 + aInstGround.w * 1.2, wbGcTerrainN(aInstMeta), WB_GC_FOLLOW[int(wbA)]);
    transformed = aInstPos.xyz + wbM * transformed;
  }`,
      { id: "gc.wbdepth.2.begin_vertex" },
    );
  };
  mat.customProgramCacheKey = () => "hb_wb_groundcover_rock_depth_v1";
  return mat;
}
