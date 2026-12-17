/**
 * Layer C: grounded counter-gestures between the phrases — koi-lagoon ripples on the water harp (more of them
 * near the Stroll Garden) and sparse silk harmonics (written D4–A5, sounding D5–A6) — as a Poisson stream that thins under the melody and
 * carries the room across valleys.
 *
 * PURE: no Web Audio, no DOM. Deterministic from the seed and the poll windows.
 */

import { streamRng, type Rng } from "../engine/rng";
import { nearestRel, relOfMidi, snapToChordOrScale, snapToScale, type FramePhase, type HarmonicFrame } from "./music-clock";
import type { ScheduledNote } from "./score-kit";

export interface LayerCOptions {
  /** Events per second during ma (default 0.055, about 3 a minute). */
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

export const LAYER_C_RATE = 0.055;
/** Rate multiplier per phase: thin under the melody, fuller across the valleys. */
export const LAYER_C_PHASE_RATE: Readonly<Record<FramePhase, number>> = { ma: 1, jo: 0.25, ha: 0.25, kyu: 0.25, valley: 1.25 };
/** A poll this far past the last one starts fresh (no catch-up burst). */
export const LAYER_C_JUMP_SEC = 30;
/** The water harp's ripples (MIDI, sounding). */
export const LAYER_C_WATER_RANGE: readonly [number, number] = [74, 86];
/**
 * The silk harmonics' WRITTEN range: the silk's "h" ornament sounds an octave up, so D4–A5 written rings D5–A6
 * (74–93), never past the harmonic ceiling.
 */
export const LAYER_C_HARM_RANGE: readonly [number, number] = [62, 81];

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
    // an empty window, or one already planned (a requeued lookahead after a short pause): nothing new, and no
    // draw from the stream, so a pause never shifts what follows
    if (!(toSec > fromSec)) return [];
    if (this.cursor !== null && this.cursor >= toSec && fromSec - this.cursor <= LAYER_C_JUMP_SEC) return [];
    if (this.cursor === null || fromSec - this.cursor > LAYER_C_JUMP_SEC) this.cursor = fromSec;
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
    const { scale, avoid, chordTones, tonicMidiPc } = ctx.frame;
    let m = lo + this.rng() * (hi - lo);
    if (chord && chordTones.length > 0) m = nearestRel(m, relOfMidi(chordTones[Math.floor(this.rng() * chordTones.length)]));
    const snapped = tonicMidiPc === 2 && !ctx.frame.chord
      ? snapToScale(m, scale, avoid)
      : snapToChordOrScale(m, tonicMidiPc, scale, ctx.frame.chord?.pcs, avoid);
    return fold(snapped, lo, hi);
  }

  private event(t: number, ctx: LayerCContext, out: ScheduledNote[]): void {
    const r = this.rng;
    const gw = Math.max(0, ctx.gardenWeight ?? 1);
    const movement = ctx.frame.movement ?? "garden";
    const water = r() * (0.65 * gw + 0.35) < 0.65 * gw;
    if (water) {
      const n = ctx.reduced || r() < 0.85 ? 1 : 2;
      const pan = ctx.gardenPan ?? 0.34;
      let at = t;
      for (let i = 0; i < n; i++) {
        if (i > 0) at += 0.18 + r() * 0.44;
        out.push({
          t: at, dur: 0.9, voice: "waterHarp", midi: this.pitch(LAYER_C_WATER_RANGE[0], LAYER_C_WATER_RANGE[1], ctx, r() < 0.5), vel: (0.18 + r() * 0.1) * ctx.velScale,
          pan: Math.max(-1, Math.min(1, pan + (r() - 0.5) * 0.28)), isForeground: false, layer: "C", movement, cellId: "layer-c-water",
        });
      }
    } else {
      const n = ctx.reduced || r() < 0.90 ? 1 : 2;
      let at = t;
      for (let i = 0; i < n; i++) {
        if (i > 0) at += 0.9 + r() * 0.9;
        out.push({
          t: at, dur: 2.2, voice: "silkPluck", midi: this.pitch(LAYER_C_HARM_RANGE[0], LAYER_C_HARM_RANGE[1], ctx, false), vel: (0.14 + r() * 0.08) * ctx.velScale,
          orn: "h", pan: -0.42 + r() * 0.24, isForeground: false, layer: "C", movement, cellId: "layer-c-harm",
        });
      }
    }
  }
}
