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

/** The claims on a shared bake, counted from the moment a caller asks for it (never from when the bake resolves). */
const claims = new WeakMap<object, { refs: number }>();

/**
 * Ref-counted: every system that acquires calls release() in its dispose(). The claim is taken synchronously, so a
 * sibling releasing while this caller still awaits can never free the target under it; each caller's handle releases
 * its own claim once, however often it is called.
 */
export async function acquireFxTextures(ctx: EngineContext): Promise<FxTextures> {
  const { services } = ctx;
  let pending = services.get(KEY);
  if (!pending) {
    const claim = { refs: 0 };
    const bake = bakeTexture(ctx, NOISE_FRAG, { width: 256, height: 256 }).then((noiseRT): SharedFxTextures => ({
      get refs() { return claim.refs; },
      noise: noiseRT.texture,
      release() {
        if (--claim.refs > 0) return;
        noiseRT.dispose();
        if (services.get(KEY) === bake) services.delete(KEY);
      },
    }));
    claims.set(bake, claim);
    services.set(KEY, bake);
    // a failed bake takes every claim on it down with it: the next caller starts a fresh one
    void bake.catch(() => { if (services.get(KEY) === bake) services.delete(KEY); });
    pending = bake;
  }
  const claim = claims.get(pending);
  if (claim) claim.refs++;
  const fx = await pending;
  if (!claim) fx.refs++;
  let released = false;
  return {
    noise: fx.noise,
    release() { if (released) return; released = true; fx.release(); },
  };
}
