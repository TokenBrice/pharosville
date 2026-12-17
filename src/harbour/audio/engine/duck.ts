/**
 * Click-free ducking. Each duck is a trapezoid in linear gain (ramp down over `attack`, hold to `until`, ramp
 * back over `release`); overlapping ducks combine deepest-wins, i.e. the envelope is the pointwise minimum.
 * The minimum of piecewise-linear functions is piecewise-linear with kinks only at the trapezoids' corners and
 * at the exact crossings of their ramps, so emitting those points as `linearRampToValueAtTime` breakpoints
 * reproduces the envelope exactly on the AudioParam.
 *
 * Re-scheduling never jumps: `apply` cancels from `t0` and, when `t0` is in the future, splices with a linear
 * ramp to v(t0) — collinear with the segment it replaced — so it needs no `cancelAndHoldAtTime` (Firefox).
 */

import { dbToGain } from "./mix";

export const DUCK_MIN_DB = -9;
export const DUCK_MIN_ATTACK = 0.06;
export const DUCK_MIN_RELEASE = 0.6;

export interface DuckRequest {
  readonly from: number;
  readonly until: number;
  readonly depthDb: number;
  readonly attack: number;
  readonly release: number;
}

interface Trap {
  readonly from: number;
  readonly down: number;
  readonly until: number;
  readonly end: number;
  readonly depth: number;
}

export interface EnvelopePoint { readonly t: number; readonly v: number }

/** The subset of AudioParam the scheduler drives (fakes in tests implement just this). */
export interface DuckParam {
  cancelScheduledValues(t: number): unknown;
  setValueAtTime(v: number, t: number): unknown;
  linearRampToValueAtTime(v: number, t: number): unknown;
}

const trapAt = (p: Trap, t: number): number => {
  if (t <= p.from || t >= p.end) return 1;
  if (t < p.down) return 1 + ((p.depth - 1) * (t - p.from)) / (p.down - p.from);
  if (t <= p.until) return p.depth;
  return p.depth + ((1 - p.depth) * (t - p.until)) / (p.end - p.until);
};

export class DuckScheduler {
  private traps: Trap[] = [];
  /** Duty accounting needs only time spans, never historical ramps in the intersection loop. */
  private history: [number, number][] = [];
  private lastNow = 0;

  get count(): number { return this.traps.length; }

  schedule(req: DuckRequest): void {
    const depthDb = Math.min(0, Math.max(DUCK_MIN_DB, Number.isFinite(req.depthDb) ? req.depthDb : 0));
    if (depthDb >= 0) return;
    const attack = Math.max(DUCK_MIN_ATTACK, req.attack);
    const release = Math.max(DUCK_MIN_RELEASE, req.release);
    const down = req.from + attack;
    const until = Math.max(down, req.until);
    this.traps.push({ from: req.from, down, until, end: until + release, depth: dbToGain(depthDb) });
    this.lastNow = Math.max(this.lastNow, req.from);
  }

  /** Envelope gain at t (1 = no duck). */
  valueAt(t: number): number {
    let v = 1;
    for (const p of this.traps) { const g = trapAt(p, t); if (g < v) v = g; }
    return v;
  }

  /** Exact breakpoints of the envelope on [t0, t0 + horizon]. */
  envelopePoints(t0: number, horizon: number): EnvelopePoint[] {
    const t1 = t0 + Math.max(0, horizon);
    const cuts = new Set<number>([t0, t1]);
    const active = this.traps.filter((p) => p.end > t0 && p.from < t1);
    for (const p of active) for (const c of [p.from, p.down, p.until, p.end]) if (c > t0 && c < t1) cuts.add(c);
    const sorted = [...cuts].sort((a, b) => a - b);
    const times: number[] = [];
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i]!;
      times.push(a);
      const b = sorted[i + 1];
      if (b === undefined || b - a <= 1e-12) continue;
      // every trapezoid (and the unity line) is straight on [a, b]: add their pairwise crossings
      const lines: [number, number][] = [[1, 1]];
      for (const p of active) if (p.end > a && p.from < b) lines.push([trapAt(p, a), trapAt(p, b)]);
      for (let x = 0; x < lines.length; x++) {
        for (let y = x + 1; y < lines.length; y++) {
          const da = lines[x]![0] - lines[y]![0];
          const db = lines[x]![1] - lines[y]![1];
          if (da * db < 0) times.push(a + (b - a) * (da / (da - db)));
        }
      }
    }
    times.sort((a, b) => a - b);
    const pts: EnvelopePoint[] = [];
    for (const t of times) {
      if (pts.length && t - pts[pts.length - 1]!.t <= 1e-9) continue;
      pts.push({ t, v: this.valueAt(t) });
    }
    // drop interior points collinear with their neighbours
    const out: EnvelopePoint[] = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      const prev = out[out.length - 1];
      const next = pts[i + 1];
      if (prev && next) {
        const lerp = prev.v + ((next.v - prev.v) * (p.t - prev.t)) / (next.t - prev.t);
        if (Math.abs(lerp - p.v) < 1e-9) continue;
      }
      out.push(p);
    }
    return out;
  }

  /** Writes the envelope from t0 onto `param` (see the module note on the click-free splice). */
  apply(param: DuckParam, now: number, t0: number, horizon: number): EnvelopePoint[] {
    this.lastNow = Math.max(this.lastNow, now);
    const pts = this.envelopePoints(t0, horizon);
    param.cancelScheduledValues(t0);
    const first = pts[0]!;
    if (t0 > now) param.linearRampToValueAtTime(first.v, first.t);
    else param.setValueAtTime(first.v, first.t);
    for (let i = 1; i < pts.length; i++) param.linearRampToValueAtTime(pts[i]!.v, pts[i]!.t);
    return pts;
  }

  /** The time the last scheduled duck has fully released. */
  get settlesAt(): number {
    let e = 0;
    for (const p of this.traps) e = Math.max(e, p.end);
    return e;
  }

  /** Forgets ducks fully released before `beforeSec` (keep an hour for duty accounting). */
  prune(beforeSec: number): void {
    this.lastNow = Math.max(this.lastNow, beforeSec);
    const cutoff = beforeSec - 3600;
    // Pruned batches arrive in release order. Avoid copying the hour on every new cue.
    if (this.history.length && this.history[0]![1] <= cutoff) {
      this.history = this.history.filter(([, end]) => end > cutoff);
    }
    this.traps = this.traps.filter((p) => {
      if (p.end >= beforeSec) return true;
      if (p.end > cutoff) this.history.push([p.from, p.end]);
      return false;
    });
  }

  /** Fraction of the trailing window (default one hour, ending at the latest known time) spent ducked. */
  hourlyDutyFraction(windowSec = 3600, now: number = this.lastNow): number {
    if (!(windowSec > 0)) return 0;
    const lo = now - windowSec;
    const spans = this.history.concat(this.traps.map((p): [number, number] => [p.from, p.end]))
      .map(([a, b]): [number, number] => [Math.max(lo, a), Math.min(now, b)])
      .filter(([a, b]) => b > a)
      .sort((x, y) => x[0] - y[0]);
    let covered = 0, curA = -Infinity, curB = -Infinity;
    for (const [a, b] of spans) {
      if (a > curB) { if (curB > curA) covered += curB - curA; curA = a; curB = b; } else curB = Math.max(curB, b);
    }
    if (curB > curA) covered += curB - curA;
    return covered / windowSec;
  }
}
