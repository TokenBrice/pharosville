import type * as THREE from "three";
import { LAMP_SWEEP_BINS, lampWaveUniforms } from "./lamp-wave";

/**
 * THE KINDLING ("Last Light Across the Sea"): couples the dusk lamp round to the Pharos's sweeping PSI beam. Each
 * bearing bin round the Pharos remembers the window glow at the moment the beam last crossed it; a lamp there sees the
 * clock as it stood then (lamp-wave.ts folds the difference into its rank), so its moment in the round comes only when
 * the sweep passes over its island and the lanterns catch in a sweeping arc. At dawn the same holds in reverse: a lamp
 * goes out behind the beam's last pass.
 *
 * Honest by construction: the sweep is coupled only while it is real, a LIVE beam (kindlingLive: a current PSI reading,
 * lit, the lantern up, the beam turning, motion on). Otherwise every bin holds today's glow and the delays are all
 * zero, which IS the plain radial (or, unlit, inward) round: no beam pass is ever faked. Allocation-free per frame.
 */

/** The longest a lamp may wait on the beam (rank units): a revolution's worth of dusk is far under it. */
export const KINDLING_MAX_DELAY = 0.08;

export interface KindlingGate {
  /** readings.psi: a current reading lit, and not stale */
  psiLit: boolean;
  psiStale: boolean;
  /** the lantern's eased lit level (0 banked … 1 lit) */
  litLevel: number;
  /** reduced motion (the beam is held still) */
  reduced: boolean;
  /** the wave's spread (0 = the global step: nothing to order) */
  spread: number;
  /** seconds a revolution (≤ 0 or not finite: no sweep) */
  period: number;
}

/** Whether the beam may kindle the lamps: a live, current, lit, sweeping PSI beam under full motion. */
export function kindlingLive(g: KindlingGate): boolean {
  return g.psiLit && !g.psiStale && g.litLevel > 0.5 && !g.reduced && g.spread > 0 && Number.isFinite(g.period) && g.period > 0;
}

const TAU = Math.PI * 2;
const binOf = (a: number): number => {
  const u = a / TAU;
  return Math.min(LAMP_SWEEP_BINS - 1, Math.floor((u - Math.floor(u)) * LAMP_SWEEP_BINS));
};

export class KindlingSweep {
  /** Per bearing bin: the window glow when the beam last crossed it. */
  readonly swept = new Float32Array(LAMP_SWEEP_BINS);
  private prev = Number.NaN;
  /** True while the beam is coupled (a live sweep); false = the honest radial round. */
  active = false;

  constructor(private readonly out: readonly THREE.Vector4[] = lampWaveUniforms.uLampSweep.value) {}

  /**
   * @param glow the window glow now (uWindowGlow)
   * @param angle the beam's heading (rad, beam convention: along (cos a, sin a) in x, z)
   * @param dt seconds since the last frame
   * @param live kindlingLive(...)
   * @param spread the wave's spread (glow units)
   * @param period seconds a revolution
   */
  update(glow: number, angle: number, dt: number, live: boolean, spread: number, period: number): void {
    const S = this.swept;
    // the bins hold float32: compare like with like, so a bin the beam is on reads a delay of exactly 0
    glow = Math.fround(glow);
    if (!live || !Number.isFinite(angle)) { this.rest(glow); return; }
    if (Number.isNaN(this.prev)) { S.fill(glow); this.prev = angle; this.active = true; this.write(glow, spread); return; }
    let d = angle - this.prev;
    d -= TAU * Math.round(d / TAU);
    this.prev = angle;
    // a beam that did not move this frame is held, not sweeping: never let the lamps wait on it
    if (Math.abs(d) < 1e-7) { this.rest(glow); this.prev = angle; return; }
    this.active = true;
    if (dt >= period * 0.999) S.fill(glow);
    else {
      // every bin the beam entered from its last heading to this one (in its own turning direction) is lit now
      const step = d > 0 ? 1 : -1, b1 = binOf(angle);
      let b = binOf(angle - d);
      for (let k = 0; k <= LAMP_SWEEP_BINS; k++) {
        S[b] = glow;
        if (b === b1) break;
        b = (b + step + LAMP_SWEEP_BINS) % LAMP_SWEEP_BINS;
      }
    }
    this.write(glow, spread);
  }

  /** Off the sweep: every bin current, every delay zero (the honest radial round). */
  private rest(glow: number): void {
    this.swept.fill(glow);
    this.prev = Number.NaN;
    if (!this.active && this.zeroed) return;
    this.active = false;
    this.write(glow, 0);
  }

  private zeroed = false;

  /** One bin's rank delay: the glow it is behind (or ahead, at dawn) ÷ the spread, held under KINDLING_MAX_DELAY. */
  private delay(glow: number, spread: number, bin: number): number {
    if (!(spread > 0)) return 0;
    const r = (glow - this.swept[bin]) / spread;
    return r > KINDLING_MAX_DELAY ? KINDLING_MAX_DELAY : r < -KINDLING_MAX_DELAY ? -KINDLING_MAX_DELAY : r;
  }

  private write(glow: number, spread: number): void {
    const O = this.out;
    let any = false;
    for (let i = 0; i < O.length; i++) {
      const b = i * 4;
      const x = this.delay(glow, spread, b), y = this.delay(glow, spread, b + 1), z = this.delay(glow, spread, b + 2), w = this.delay(glow, spread, b + 3);
      if (x !== 0 || y !== 0 || z !== 0 || w !== 0) any = true;
      O[i].set(x, y, z, w);
    }
    this.zeroed = !any;
  }
}
