/**
 * Cue governor: decides which event cues actually sound. Pure (no Web Audio): priorities, per-kind cooldowns,
 * 180 ms coalescing (a burst of n same-kind cues becomes one cue with density cap·(1 − e^(−n/3))), staleness
 * TTLs, a resume flush (no backlog burst after a hidden tab), reduced-motion filtering and the voice cap.
 */

import { VOICE_CAP } from "./mix";

export type CueTier = "ceremonial" | "world" | "scenery" | "ui";
export const CUE_PRIORITY: Readonly<Record<CueTier, number>> = { ceremonial: 3, world: 2, scenery: 1, ui: 0 };
export const CUE_COOLDOWN_SEC: Readonly<Record<string, number>> = {
  foghorn: 45, bonsho: 90, hull: 12, mint: 3, burn: 3, gull: 6, hover: 0.15,
};
export const CUE_COALESCE_SEC = 0.18;
export const CUE_TTL_SEC: Readonly<Record<CueTier, number>> = { ui: 0.15, world: 1.5, scenery: 1.5, ceremonial: 4.0 };

export const coalescedDensity = (n: number, cap = 1) => cap * (1 - Math.exp(-n / 3));

export interface CueRequest {
  readonly kind: string;
  readonly tier: CueTier;
  /** Emission time (seconds, same clock as `drain`'s now). */
  readonly at: number;
  /** Cue exists only because something moved on screen (dropped under reduced motion). */
  readonly motionDerived?: boolean;
  readonly payload?: unknown;
}

export interface GovernedCue {
  readonly kind: string;
  readonly tier: CueTier;
  readonly priority: number;
  readonly at: number;
  readonly lastAt: number;
  readonly count: number;
  readonly density: number;
  readonly payload: unknown;
}

interface Group { kind: string; tier: CueTier; at: number; lastAt: number; count: number; closesAt: number; payload: unknown; motion?: boolean }

export interface CueGovernorOptions {
  readonly reduced?: boolean;
  readonly voiceCap?: number;
  readonly densityCap?: number;
  readonly cooldowns?: Readonly<Record<string, number>>;
}

export class CueGovernor {
  reduced: boolean;
  readonly voiceCap: number;
  private readonly densityCap: number;
  private readonly cooldowns: Readonly<Record<string, number>>;
  private readonly groups = new Map<string, Group>();
  private readonly lastPlayed = new Map<string, number>();
  private floor = -Infinity;

  constructor(options: CueGovernorOptions = {}) {
    this.reduced = options.reduced === true;
    this.voiceCap = Math.min(VOICE_CAP, options.voiceCap ?? VOICE_CAP);
    this.densityCap = options.densityCap ?? 1;
    this.cooldowns = { ...CUE_COOLDOWN_SEC, ...options.cooldowns };
  }

  get pending(): number { return this.groups.size; }

  private coolingAt(kind: string, t: number): boolean {
    const last = this.lastPlayed.get(kind);
    return last !== undefined && t < last + (this.cooldowns[kind] ?? 0);
  }

  /** Queues a cue. Returns false when it is rejected at intake. */
  submit(cue: CueRequest): boolean {
    if (this.reduced && cue.motionDerived) return false;
    if (cue.at < this.floor) return false;
    if (this.coolingAt(cue.kind, cue.at)) return false;
    const g = this.groups.get(cue.kind);
    if (g) {
      g.count++;
      g.lastAt = Math.max(g.lastAt, cue.at);
      if (CUE_PRIORITY[cue.tier] > CUE_PRIORITY[g.tier]) g.tier = cue.tier;
      return true;
    }
    const window = cue.tier === "ui" ? 0 : CUE_COALESCE_SEC; // UI cues are immediate (their TTL is 150 ms)
    this.groups.set(cue.kind, { kind: cue.kind, tier: cue.tier, at: cue.at, lastAt: cue.at, count: 1, closesAt: cue.at + window, payload: cue.payload, ...(cue.motionDerived ? { motion: true } : {}) });
    return true;
  }

  /** Releases ready cues (coalescing window closed), highest priority first, at most `freeVoices`. */
  drain(now: number, freeVoices: number = this.voiceCap): GovernedCue[] {
    const ready: Group[] = [];
    for (const [k, g] of this.groups) {
      if (now - g.at > CUE_TTL_SEC[g.tier] || this.coolingAt(g.kind, now)) { this.groups.delete(k); continue; }
      if (g.closesAt <= now) ready.push(g);
    }
    ready.sort((a, b) => CUE_PRIORITY[b.tier] - CUE_PRIORITY[a.tier] || a.at - b.at);
    const out: GovernedCue[] = [];
    for (const g of ready.slice(0, Math.max(0, Math.min(freeVoices, this.voiceCap)))) {
      this.groups.delete(g.kind);
      this.lastPlayed.set(g.kind, now);
      out.push({
        kind: g.kind, tier: g.tier, priority: CUE_PRIORITY[g.tier], at: g.at, lastAt: g.lastAt, count: g.count,
        density: coalescedDensity(g.count, this.densityCap), payload: g.payload,
      });
    }
    return out;
  }

  /** Drops every cue emitted before `resumeAt` (pending or arriving late). Returns the number dropped. */
  flush(resumeAt: number): number {
    this.floor = Math.max(this.floor, resumeAt);
    let n = 0;
    for (const [k, g] of this.groups) if (g.at < resumeAt) { this.groups.delete(k); n++; }
    return n;
  }

  /** Forgets cues still coalescing (one kind, or all) without spending or clearing any cooldown. */
  discardPending(kind?: string): void {
    if (kind === undefined) this.groups.clear();
    else this.groups.delete(kind);
  }

  /** Reduced motion from now on also discards every motion-derived cue still pending (a sweep queued before the toggle). */
  setReduced(reduced: boolean): void {
    this.reduced = reduced;
    if (reduced) for (const [k, g] of this.groups) if (g.motion) this.groups.delete(k);
  }
}
