/**
 * Layer C: grounded counter-gestures between the phrases — koi-lagoon ripples on the water harp (more of them
 * near the Stroll Garden) and sparse silk harmonics — as a Poisson stream that thins under the melody and
 * carries the room across silent valleys.
 *
 * PURE: no Web Audio, no DOM. Deterministic from the seed and the poll windows.
 */

import { streamRng, type Rng } from "../engine/rng";
import { nearestRel, relOfMidi, snapToScale, type FramePhase, type HarmonicFrame } from "./music-clock";
import type { ScheduledNote } from "./score-kit";

export interface LayerCOptions {
  /** Events per second during ma (default 0.085, about 5 a minute). */
  baseRate?: number;
}

export interface LayerCContext {
  frame: HarmonicFrame;
  attention: number;
  reduced: boolean;
  velScale: number;
  /** Pan of the Stroll Garden's koi lagoon (default 0.34). */
  gardenPan?: number;
  /** Ripple weight near the Stroll Garden (default 1). */
  gardenWeight?: number;
  unavailable?: boolean;
}

export const LAYER_C_RATE = 0.085;
/** Rate multiplier per phase: thin under the melody, fuller across the silent valleys. */
export const LAYER_C_PHASE_RATE: Readonly<Record<FramePhase, number>> = { ma: 1, jo: 0.3, ha: 0.3, kyu: 0.3, valley: 1.4 };
/** A poll this far past the last one starts fresh (no catch-up burst). */
export const LAYER_C_JUMP_SEC = 30;

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const fold = (m: number, lo: number, hi: number): number => {
  while (m > hi) m -= 12;
  while (m < lo) m += 12;
  return m;
};

export class LayerCPlanner {
  private readonly rng: Rng;
  private readonly baseRate: number;
  private cursor: number | null = null;

  constructor(seed: number, options: LayerCOptions = {}) {
    this.rng = streamRng(seed, "music:layer-c");
    this.baseRate = options.baseRate ?? LAYER_C_RATE;
  }

  reset(atSec: number): void {
    this.cursor = atSec;
  }

  /** Events per second for this context. */
  rate(ctx: LayerCContext): number {
    return this.baseRate * LAYER_C_PHASE_RATE[ctx.frame.phase] * (0.55 + 0.45 * clamp01(ctx.attention)) * (ctx.unavailable ? 0.5 : 1);
  }

  poll(fromSec: number, toSec: number, ctx: LayerCContext): ScheduledNote[] {
    if (this.cursor === null || fromSec - this.cursor > LAYER_C_JUMP_SEC || this.cursor > toSec) this.cursor = fromSec;
    const out: ScheduledNote[] = [];
    const rate = this.rate(ctx);
    if (rate > 0) {
      let t = this.cursor;
      for (;;) {
        t += -Math.log(1 - this.rng()) / rate;
        if (t >= toSec) break;
        if (t >= fromSec) this.event(t, ctx, out);
      }
    }
    this.cursor = toSec;
    return out;
  }

  private pitch(lo: number, hi: number, ctx: LayerCContext, chord: boolean): number {
    const { scale, avoid, chordTones } = ctx.frame;
    let m = lo + this.rng() * (hi - lo);
    if (chord && chordTones.length > 0) m = nearestRel(m, relOfMidi(chordTones[Math.floor(this.rng() * chordTones.length)]));
    return fold(snapToScale(fold(m, lo, hi), scale, avoid), lo, hi);
  }

  private event(t: number, ctx: LayerCContext, out: ScheduledNote[]): void {
    const r = this.rng;
    const gw = Math.max(0, ctx.gardenWeight ?? 1);
    const movement = ctx.frame.movement ?? "garden";
    const water = r() * (0.65 * gw + 0.35) < 0.65 * gw;
    if (water) {
      const n = ctx.reduced ? 1 : 1 + Math.floor(r() * 3);
      const pan = ctx.gardenPan ?? 0.34;
      let at = t;
      for (let i = 0; i < n; i++) {
        if (i > 0) at += 0.18 + r() * 0.44;
        out.push({
          t: at, dur: 0.9, voice: "waterHarp", midi: this.pitch(74, 86, ctx, r() < 0.5), vel: (0.18 + r() * 0.1) * ctx.velScale,
          pan: Math.max(-1, Math.min(1, pan + (r() - 0.5) * 0.28)), isForeground: false, movement, cellId: "layer-c-water",
        });
      }
    } else {
      const n = ctx.reduced || r() < 0.6 ? 1 : 2;
      let at = t;
      for (let i = 0; i < n; i++) {
        if (i > 0) at += 0.9 + r() * 0.9;
        out.push({
          t: at, dur: 2.2, voice: "silkPluck", midi: this.pitch(74, 93, ctx, false), vel: (0.14 + r() * 0.08) * ctx.velScale,
          orn: "h", pan: -0.42 + r() * 0.24, isForeground: false, movement, cellId: "layer-c-harm",
        });
      }
    }
  }
}
