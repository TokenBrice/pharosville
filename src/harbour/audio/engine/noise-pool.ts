/**
 * The noise pool: five mono looped noise beds every continuous texture (sea body, wind, foam, rain) is cut
 * from. Lengths are co-prime in tenths of a second (113, 109, 107, 137, 127) so layered loops never realign
 * into an audible cycle, and each loop's seam is a 50 ms equal-power crossfade of independent noise, so the
 * wrap is statistically indistinguishable from the interior.
 *
 * Rates stay at or above 8 kHz: Web Audio only guarantees AudioBuffer rates in 8–96 kHz, and the darker beds
 * (brown sea body and low wind) need no more. Total PCM ≈ 2.54 MiB (pinned under 2.6 MiB by the tests).
 *
 * `foamPink` is the stereo source for the near shore: callers read it at two offsets ≥ 5 s apart.
 */

import { streamRng, type Rng } from "./rng";

export type NoiseKind = "seaBrown" | "windLowBrown" | "foamPink" | "windPink" | "rainPink";
export type NoiseColour = "brown" | "pink";

export interface NoiseSpec {
  readonly kind: NoiseKind;
  readonly colour: NoiseColour;
  readonly seconds: number;
  readonly sampleRate: number;
}

export const NOISE_SPECS: readonly NoiseSpec[] = [
  { kind: "seaBrown", colour: "brown", seconds: 11.3, sampleRate: 8000 },
  { kind: "windLowBrown", colour: "brown", seconds: 10.9, sampleRate: 8000 },
  { kind: "foamPink", colour: "pink", seconds: 10.7, sampleRate: 16000 },
  { kind: "windPink", colour: "pink", seconds: 13.7, sampleRate: 12000 },
  { kind: "rainPink", colour: "pink", seconds: 12.7, sampleRate: 12000 },
];

export const NOISE_SEAM_SEC = 0.05;
export const NOISE_SLICE = 6144;
/** Every bed is normalised to this RMS (-14 dBFS) so callers own the level. */
export const NOISE_RMS = 0.2;
/** Minimum separation between the two read offsets of a stereo foam pair. */
export const FOAM_STEREO_OFFSET_SEC = 5.35;

export const noiseFrames = (s: NoiseSpec) => Math.round(s.seconds * s.sampleRate);
export const noiseBytes = (s: NoiseSpec) => noiseFrames(s) * 4;
export const NOISE_POOL_BYTES = NOISE_SPECS.reduce((sum, s) => sum + noiseBytes(s), 0);

/** Gaussian-ish unit-variance white source (sum of 4 uniforms). */
const whiteOf = (r: Rng) => () => (r() + r() + r() + r() - 2) * 1.7320508075688772;

/**
 * Synthesises one seamless loop. Yields every ≤ NOISE_SLICE samples of work; returns the loop.
 * Exposed for tests and offline tools.
 */
export function* synthNoiseLoop(spec: NoiseSpec, seed: number): Generator<void, Float32Array<ArrayBuffer>, void> {
  const n = noiseFrames(spec);
  const fade = Math.round(NOISE_SEAM_SEC * spec.sampleRate);
  const total = n + fade;
  const raw = new Float64Array(total);
  const white = whiteOf(streamRng(seed, `noise:${spec.kind}`));
  // brown: leaky integrator (−6 dB/oct above ~5 Hz) with a DC-blocking leak; pink: Paul Kellet's refined filter
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, br = 0;
  const leak = 1 - (2 * Math.PI * 5) / spec.sampleRate;
  // warm the filters up so the loop has no start transient
  const warm = Math.round(spec.sampleRate * 0.5);
  for (let i = -warm; i < total; i++) {
    const w = white();
    let v: number;
    if (spec.colour === "brown") {
      br = br * leak + w;
      v = br;
    } else {
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      v = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    }
    if (i >= 0) raw[i] = v;
    if (i >= 0 && i % NOISE_SLICE === NOISE_SLICE - 1) yield;
  }
  let mean = 0;
  for (let i = 0; i < total; i++) mean += raw[i]!;
  mean /= total;
  const out = new Float32Array(n);
  // equal-power seam: the head is a crossfade from the overrun tail (independent noise) into the head, so
  // out[n-1] -> out[0] continues raw[n-1] -> raw[n] exactly.
  for (let i = 0; i < n; i++) {
    let v = raw[i]! - mean;
    if (i < fade) {
      const th = (Math.PI / 2) * (i / fade);
      v = v * Math.sin(th) + (raw[n + i]! - mean) * Math.cos(th);
    }
    out[i] = v;
  }
  let ss = 0;
  for (let i = 0; i < n; i++) ss += out[i]! * out[i]!;
  const k = NOISE_RMS / Math.sqrt(ss / n || 1);
  for (let i = 0; i < n; i++) out[i]! *= k;
  yield;
  return out;
}

export interface NoisePool {
  readonly buffers: Readonly<Partial<Record<NoiseKind, AudioBuffer>>>;
  readonly bytes: number;
  readonly specs: readonly NoiseSpec[];
  get(kind: NoiseKind): AudioBuffer | null;
  dispose(): void;
}

function makePool(buffers: Partial<Record<NoiseKind, AudioBuffer>>): NoisePool {
  let live: Partial<Record<NoiseKind, AudioBuffer>> = buffers;
  return {
    get buffers() { return live; },
    get bytes() {
      let b = 0;
      for (const buf of Object.values(live)) if (buf) b += buf.length * buf.numberOfChannels * 4;
      return b;
    },
    specs: NOISE_SPECS,
    get: (kind) => live[kind] ?? null,
    dispose() { live = {}; },
  };
}

function toBuffer(ac: BaseAudioContext, spec: NoiseSpec, data: Float32Array<ArrayBuffer>): AudioBuffer {
  const buf = ac.createBuffer(1, data.length, spec.sampleRate);
  if (typeof buf.copyToChannel === "function") buf.copyToChannel(data, 0);
  else buf.getChannelData(0).set(data);
  return buf;
}

/** Builds the pool in ≤ NOISE_SLICE-sample steps (drive it from idle callbacks); returns the finished pool. */
export function* createNoisePoolGenerator(ac: BaseAudioContext, seed: number): Generator<void, NoisePool, void> {
  const buffers: Partial<Record<NoiseKind, AudioBuffer>> = {};
  for (const spec of NOISE_SPECS) {
    const data = yield* synthNoiseLoop(spec, seed);
    buffers[spec.kind] = toBuffer(ac, spec, data);
    yield;
  }
  return makePool(buffers);
}

/** Builds the whole pool synchronously (offline renders, tests). */
export function buildNoisePoolSync(ac: BaseAudioContext, seed: number): NoisePool {
  const gen = createNoisePoolGenerator(ac, seed);
  for (;;) {
    const step = gen.next();
    if (step.done) return step.value;
  }
}
