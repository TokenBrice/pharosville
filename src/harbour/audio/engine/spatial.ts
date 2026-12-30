/**
 * Pure placement maths: where a voice sits (pan), how loud and how muffled distance makes it, and how much of
 * it reaches the shared Air. No Web Audio here; callers apply the numbers to their own nodes.
 *
 * Low fundamentals are folded to the centre instead of mono-ing the master's low band with a crossover:
 * a crossover (e.g. LR4 M/S bass mono) rotates side phase by ~150° around 300 Hz, while a pan pull applied
 * per voice rotates nothing.
 */

export interface PlaceInput {
  /** Requested pan, -1 (left) .. +1 (right). */
  readonly pan: number;
  /** 0 = at the listener, 1 = at the edge of hearing. */
  readonly distanceNorm: number;
  /** The voice's fundamental in Hz, when known; below 250 Hz the pan folds toward centre (exact mono < 140). */
  readonly f0Hz?: number | null;
  /** The source is behind the listener (darker, a little quieter, a little wetter). */
  readonly back?: boolean;
  /** Output-stage pan scale (speakers 1, headphones < 1, mono 0). */
  readonly panScale?: number;
  /** Air send at distance 0. */
  readonly reverbBase?: number;
}

export interface Placement {
  readonly pan: number;
  readonly gain: number;
  readonly airLpfHz: number;
  readonly airSend: number;
}

export const BASS_MONO_HZ = 140;
export const BASS_FOLD_TOP_HZ = 250;
const NEAR_LPF_HZ = 16_000;
const FAR_LPF_HZ = 2_000;
const FAR_ATTEN_DB = -18;
const BACK_ATTEN_DB = -2;

const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);
const clampPan = (v: number) => (v <= -1 ? -1 : v >= 1 ? 1 : v || 0);

/** How much of a voice's pan survives at fundamental `f0Hz`: 0 below 140 Hz, 1 at/above 250 Hz, linear between. */
export function bassPanFactor(f0Hz: number | null | undefined): number {
  if (f0Hz == null || !Number.isFinite(f0Hz) || f0Hz >= BASS_FOLD_TOP_HZ) return 1;
  return clamp01((f0Hz - BASS_MONO_HZ) / (BASS_FOLD_TOP_HZ - BASS_MONO_HZ));
}

export function place(input: PlaceInput): Placement {
  const d = clamp01(Number.isFinite(input.distanceNorm) ? input.distanceNorm : 1);
  const back = input.back === true;
  const scale = input.panScale ?? 1;
  const base = clamp01(input.reverbBase ?? 0.2);
  const pan = clampPan((Number.isFinite(input.pan) ? input.pan : 0) * scale * bassPanFactor(input.f0Hz));
  const gainDb = FAR_ATTEN_DB * d * d + (back ? BACK_ATTEN_DB : 0);
  const lpf = NEAR_LPF_HZ * (FAR_LPF_HZ / NEAR_LPF_HZ) ** d * (back ? 0.7 : 1);
  const airSend = clamp01(base + (1 - base) * 0.5 * d + (back ? 0.1 : 0));
  return { pan: pan === 0 ? 0 : pan, gain: 10 ** (gainDb / 20), airLpfHz: lpf, airSend };
}
