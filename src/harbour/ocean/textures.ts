import * as THREE from "three";
import type { EngineContext } from "../engine/types";
import { bakeTexture, NOISE_GLSL } from "./gpu-bake";

/**
 * Shared procedural textures for sea, sky and beam (baked once on the GPU, cached in ctx.services):
 *  - noise:  256² RGBA8 tileable fbm, channel base frequencies 4 / 8 / 16 / 32.
 */
export interface FxTextures { noise: THREE.Texture; release(): void }

const KEY = "fx:textures";

const NOISE_FRAG = /* glsl */ `
${NOISE_GLSL}
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(pfbm(vUv, 4.0, 1.0, 5), pfbm(vUv, 8.0, 21.0, 5), pfbm(vUv, 16.0, 41.0, 4), pfbm(vUv, 32.0, 61.0, 3));
}`;

export interface SharedFxTextures extends FxTextures { refs: number }

/** Ref-counted: every system that acquires calls release() in its dispose(). */
export async function acquireFxTextures(ctx: EngineContext): Promise<FxTextures> {
  let pending = ctx.services.get(KEY);
  if (!pending) {
    pending = (async () => {
      const noiseRT = await bakeTexture(ctx, NOISE_FRAG, { width: 256, height: 256 });
      const fx: SharedFxTextures = {
        refs: 0, noise: noiseRT.texture,
        release() { if (--fx.refs > 0) return; noiseRT.dispose(); ctx.services.delete(KEY); },
      };
      return fx;
    })();
    ctx.services.set(KEY, pending);
    void pending.catch(() => { if (ctx.services.get(KEY) === pending) ctx.services.delete(KEY); });
  }
  const fx = await pending;
  fx.refs++;
  return fx;
}
