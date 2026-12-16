/**
 * The noise beds are the engine's NoisePool (engine/noise-pool.ts): five co-prime seamless mono loops. This
 * module only re-exports it, plus `fillNoise`, a small adapter that fills an AudioBuffer of any length/rate
 * from the SAME generator (one stream per channel), so no second noise synthesiser exists in production.
 */

import { NOISE_SLICE, synthNoiseLoop, type NoiseColour, type NoiseKind } from "./engine/noise-pool";

export {
  buildNoisePoolSync, createNoisePoolGenerator, FOAM_STEREO_OFFSET_SEC, NOISE_POOL_BYTES, NOISE_RMS, NOISE_SEAM_SEC,
  NOISE_SLICE, NOISE_SPECS, noiseBytes, noiseFrames, synthNoiseLoop,
  type NoiseColour, type NoiseKind, type NoisePool, type NoiseSpec,
} from "./engine/noise-pool";

/** Per-channel stream labels, so a stereo fill is two independent (decorrelated) loops. */
const CHANNEL_KIND: readonly NoiseKind[] = ["foamPink", "windPink", "rainPink", "seaBrown", "windLowBrown"];

/**
 * Fill `buf` with a seamless loop of `colour` noise (normalised to NOISE_RMS), each channel its own seeded
 * stream; yields every ≤ NOISE_SLICE samples of work and copies in ≤ NOISE_SLICE chunks.
 */
export function* fillNoise(buf: AudioBuffer, colour: NoiseColour, seed: number): Generator<void> {
  const seconds = buf.length / buf.sampleRate;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const kind = CHANNEL_KIND[ch % CHANNEL_KIND.length]!;
    const d = yield* synthNoiseLoop({ kind, colour, seconds, sampleRate: buf.sampleRate }, (seed + Math.imul(ch, 0x9e3779b9)) >>> 0);
    for (let i = 0; i < d.length; i += NOISE_SLICE) {
      buf.copyToChannel(d.subarray(i, Math.min(d.length, i + NOISE_SLICE)), ch, i);
      yield;
    }
  }
}
