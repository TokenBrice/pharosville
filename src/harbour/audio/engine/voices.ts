/**
 * Voice pool: every sounding voice is admitted here, so the engine never exceeds VOICE_CAP and never leaks
 * nodes. Lanes have budgets (VOICE_LANES); ceremonial cues may borrow idle music/world capacity, and the world
 * may borrow up to WORLD_BORROW_MAX idle MUSIC seats (with the music off, the ambience has up to 13 world voices), which the music
 * takes back (stealing a borrowed world voice) the moment it needs its own share. When full,
 * the lowest-priority, oldest voice (of priority ≤ the newcomer) is stolen with a 30 ms fade. A voice's
 * primary source `onended` disconnects every node it owns, and `sweep` is the watchdog for anything that
 * outlives `expectedEnd + 2 s`. A multi-source one-shot (a hum pair, a beating pair, a grain and its cavity) passes
 * `stop`, so a fade, a steal or a release silences EVERY one of its sources, not only the primary.
 */

import { VOICE_CAP, VOICE_LANES, type VoiceLane } from "./mix";

export const VOICE_STEAL_FADE_SEC = 0.03;
export const VOICE_WATCHDOG_GRACE_SEC = 2;
/** Maximum idle music seats the world lane may borrow (keeps music-off ambience bounded to 5 + 8 = 13). */
export const WORLD_BORROW_MAX = 8;

export interface VoiceSpec {
  readonly lane: VoiceLane;
  readonly priority: number;
  readonly startedAt: number;
  readonly expectedEnd: number;
  readonly gainNode: GainNode;
  readonly nodes: readonly AudioNode[];
  /** Primary source: its `onended` releases the voice. */
  readonly source?: AudioScheduledSourceNode | null;
  /** Stops every source the voice owns at `at` (default now): called on every fade, steal and release. */
  readonly stop?: (at?: number) => void;
}

export interface Voice {
  readonly id: number;
  readonly lane: VoiceLane;
  readonly priority: number;
  readonly startedAt: number;
  expectedEnd: number;
  readonly gainNode: GainNode;
  readonly nodes: readonly AudioNode[];
  readonly source: AudioScheduledSourceNode | null;
  readonly stop: ((at?: number) => void) | null;
  released: boolean;
  retract(fadeSec?: number): void;
}

export interface VoicePoolOptions {
  readonly cap?: number;
  readonly lanes?: Readonly<Record<VoiceLane, number>>;
}

export class VoicePool {
  readonly cap: number;
  readonly lanes: Readonly<Record<VoiceLane, number>>;
  /** Voices that count against the cap. */
  private readonly active = new Map<number, Voice>();
  /** Stolen/retracted voices still fading (not counted, still swept). */
  private readonly retiring = new Map<number, Voice>();
  private nextId = 1;

  constructor(private readonly now: () => number, options: VoicePoolOptions = {}) {
    this.cap = Math.min(VOICE_CAP, options.cap ?? VOICE_CAP);
    this.lanes = options.lanes ?? VOICE_LANES;
  }

  get size(): number { return this.active.size; }
  get retiringCount(): number { return this.retiring.size; }
  laneCount(lane: VoiceLane): number {
    let n = 0;
    for (const v of this.active.values()) if (v.lane === lane) n++;
    return n;
  }
  voices(): Voice[] { return [...this.active.values()]; }

  /** Music and world capacity in use, counting ceremonial voices borrowed beyond their own budget. */
  private sharedInUse(): number {
    const overflow = Math.max(0, this.laneCount("ceremonial") - this.lanes.ceremonial);
    return this.laneCount("music") + this.laneCount("world") + overflow;
  }

  private canBorrow(): boolean {
    return this.sharedInUse() < this.lanes.music + this.lanes.world;
  }

  /** The world may borrow only up to WORLD_BORROW_MAX idle music seats (never ceremonial or ui). */
  private canWorldBorrow(): boolean {
    const idleMusic = Math.max(0, this.lanes.music - this.laneCount("music"));
    return this.canBorrow() && this.laneCount("world") < this.lanes.world + Math.min(WORLD_BORROW_MAX, idleMusic);
  }

  private victim(pool: Iterable<Voice>, maxPriority: number): Voice | null {
    let best: Voice | null = null;
    for (const v of pool) {
      if (v.priority > maxPriority) continue;
      if (!best || v.priority < best.priority || (v.priority === best.priority && v.startedAt < best.startedAt)) best = v;
    }
    return best;
  }

  /** Admits a voice, stealing if needed. Null (and nothing changed) when no slot can be made. */
  admit(spec: VoiceSpec): Voice | null {
    const laneFull = this.laneCount(spec.lane) >= this.lanes[spec.lane];
    const totalFull = this.active.size >= this.cap;
    const borrow = laneFull && !totalFull
      && ((spec.lane === "ceremonial" && this.canBorrow()) || (spec.lane === "world" && this.canWorldBorrow()));
    // the music reclaims a seat the world borrowed: the oldest, quietest borrowed world voice yields
    if (spec.lane === "music" && !laneFull && this.laneCount("world") > this.lanes.world && !this.canBorrow()) {
      const v = this.victim([...this.active.values()].filter((x) => x.lane === "world"), Infinity);
      if (v) this.steal(v);
    }
    if ((laneFull && !borrow) || this.active.size >= this.cap) {
      // ceremonial steals globally (it outranks everything); other lanes steal within themselves when full
      const global = spec.lane === "ceremonial" || !laneFull;
      const pool = global ? this.active.values() : [...this.active.values()].filter((v) => v.lane === spec.lane);
      const v = this.victim(pool, spec.priority);
      if (!v) return null;
      this.steal(v);
    }
    const voice = this.makeVoice(spec);
    this.active.set(voice.id, voice);
    return voice;
  }

  private makeVoice(spec: VoiceSpec): Voice {
    const fade = (v: Voice, sec: number) => this.fade(v, sec);
    const voice: Voice = {
      id: this.nextId++,
      lane: spec.lane,
      priority: spec.priority,
      startedAt: spec.startedAt,
      expectedEnd: spec.expectedEnd,
      gainNode: spec.gainNode,
      nodes: spec.nodes,
      source: spec.source ?? null,
      stop: spec.stop ?? null,
      released: false,
      retract(fadeSec = 0.5) { fade(voice, fadeSec); },
    };
    if (voice.source) voice.source.onended = () => this.release(voice);
    return voice;
  }

  private fade(voice: Voice, fadeSec: number): void {
    if (voice.released) return;
    const t = this.now();
    const fade = Math.max(0.005, fadeSec);
    const g = voice.gainNode.gain;
    // every source of the voice stops when the fade ends; called first, so the pool's ramp below (which cancels
    // anything scheduled from `t` on) is the gain trajectory that sounds
    try { voice.stop?.(t + fade); } catch { /* ignore */ }
    try {
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(0, t + fade);
    } catch { /* ignore */ }
    try { voice.source?.stop(t + fade + 0.005); } catch { /* not started / already stopped */ }
    voice.expectedEnd = Math.min(voice.expectedEnd, t + fade);
    if (this.active.delete(voice.id)) this.retiring.set(voice.id, voice);
  }

  private steal(v: Voice): void { this.fade(v, VOICE_STEAL_FADE_SEC); }

  /** Stops every source of a voice now (its own `stop` and the primary source). */
  private stopNow(v: Voice): void {
    try { v.stop?.(); } catch { /* ignore */ }
    try { v.source?.stop(); } catch { /* never started / already stopped */ }
  }

  /** Disconnects every node the voice owns and forgets it. Idempotent. */
  release(voice: Voice): void {
    if (voice.released) return;
    voice.released = true;
    if (voice.source) voice.source.onended = null;
    for (const n of [...voice.nodes, voice.gainNode]) { try { n.disconnect(); } catch { /* ignore */ } }
    this.active.delete(voice.id);
    this.retiring.delete(voice.id);
  }

  /** Watchdog: releases anything past expectedEnd + 2 s. Returns how many were released. */
  sweep(now: number = this.now()): number {
    let n = 0;
    for (const v of [...this.active.values(), ...this.retiring.values()]) {
      if (now > v.expectedEnd + VOICE_WATCHDOG_GRACE_SEC) { this.release(v); n++; }
    }
    return n;
  }

  /** Fades out every voice in a lane (mode/weather transitions). */
  retractLane(lane: VoiceLane, fadeSec = 0.5): number {
    let n = 0;
    for (const v of [...this.active.values()]) if (v.lane === lane) { this.fade(v, fadeSec); n++; }
    return n;
  }

  /** Fades out every voice in these lanes (the ambience pausing leaves the music's own voices alone). */
  retractLanes(lanes: readonly VoiceLane[], fadeSec = 0.5): number {
    let n = 0;
    for (const v of [...this.active.values()]) if (lanes.includes(v.lane)) { this.fade(v, fadeSec); n++; }
    return n;
  }

  /** Stops and releases every voice of these lanes at once, active or still fading (see releaseAll). */
  releaseLanes(lanes: readonly VoiceLane[]): number {
    let n = 0;
    for (const v of [...this.active.values(), ...this.retiring.values()]) {
      if (!lanes.includes(v.lane)) continue;
      this.stopNow(v);
      this.release(v);
      n++;
    }
    return n;
  }

  retractAll(fadeSec = 0.5): void {
    for (const v of [...this.active.values()]) this.fade(v, fadeSec);
  }

  /**
   * Stops and releases every voice at once, active or still fading (toggle-off, hidden tab, teardown): its
   * source is stopped now (a started source is otherwise kept alive, with its buffer, until it finishes) and
   * every node it owns is disconnected, so nothing resumes later on a frozen clock or pins a clip's PCM.
   * Returns how many were released. Call it after a short retract fade, or when the output is already silent.
   */
  releaseAll(): number {
    let n = 0;
    for (const v of [...this.active.values(), ...this.retiring.values()]) {
      this.stopNow(v);
      this.release(v);
      n++;
    }
    return n;
  }

  dispose(): void {
    for (const v of [...this.active.values(), ...this.retiring.values()]) {
      this.stopNow(v);
      this.release(v);
    }
  }
}
