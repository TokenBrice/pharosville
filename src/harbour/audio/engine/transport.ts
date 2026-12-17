/**
 * Lookahead transport: wakes every 250 ms and schedules everything due within the next 1.5 s onto the audio
 * clock, so main-thread jank never reaches the sound. Events already overdue (< now + 5 ms) are dropped, not
 * played late, and producers resume from "now" after a stall — there is never a burst of catch-up.
 *
 * `manual` transports never start a timer; offline renders call `tick(now)` themselves.
 */

export const TRANSPORT_WAKE_MS = 250;
export const TRANSPORT_LOOKAHEAD_SEC = 1.5;
export const TRANSPORT_NOW_PAD_SEC = 0.005;
export const TRANSPORT_DROP_BEFORE_SEC = TRANSPORT_NOW_PAD_SEC;

export type Producer = (from: number, to: number) => void;

export interface TransportOptions {
  readonly clock: () => number;
  readonly wakeMs?: number;
  readonly lookaheadSec?: number;
  readonly dropBeforeSec?: number;
  readonly manual?: boolean;
}

interface Scheduled { readonly id: number; readonly at: number; readonly run: (when: number) => void }

export class Transport {
  readonly wakeMs: number;
  readonly lookaheadSec: number;
  readonly dropBeforeSec: number;
  readonly manual: boolean;
  dropped = 0;
  private readonly clock: () => number;
  private queue: Scheduled[] = [];
  private readonly producers = new Set<Producer>();
  private cursor = -Infinity;
  private nextId = 1;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: TransportOptions) {
    this.clock = options.clock;
    this.wakeMs = options.wakeMs ?? TRANSPORT_WAKE_MS;
    this.lookaheadSec = options.lookaheadSec ?? TRANSPORT_LOOKAHEAD_SEC;
    this.dropBeforeSec = options.dropBeforeSec ?? TRANSPORT_DROP_BEFORE_SEC;
    this.manual = options.manual === true;
  }

  /** Earliest safe start time for something played "now". */
  get now(): number { return this.clock() + Math.max(TRANSPORT_NOW_PAD_SEC, this.dropBeforeSec); }
  /** End of the current lookahead window. */
  get ahead(): number { return this.clock() + this.lookaheadSec; }
  get running(): boolean { return this.timer !== null; }
  get size(): number { return this.queue.length; }

  schedule(at: number, run: (when: number) => void): () => void {
    const ev: Scheduled = { id: this.nextId++, at, run };
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1]!.at > at) i--;
    this.queue.splice(i, 0, ev);
    return () => { this.queue = this.queue.filter((e) => e.id !== ev.id); };
  }

  /** A producer is asked to fill each new window [from, to) exactly once. */
  addProducer(p: Producer): () => void {
    this.producers.add(p);
    return () => { this.producers.delete(p); };
  }

  tick(now: number = this.clock()): { ran: number; dropped: number } {
    const floor = now + this.dropBeforeSec;
    const horizon = now + this.lookaheadSec;
    const from = Math.max(this.cursor, floor);
    if (horizon > from) {
      for (const p of this.producers) p(from, horizon);
      this.cursor = horizon;
    }
    let ran = 0, dropped = 0;
    while (this.queue.length) {
      const ev = this.queue[0]!;
      if (ev.at > horizon) break;
      this.queue.shift();
      if (ev.at < floor) { dropped++; continue; }
      ev.run(ev.at);
      ran++;
    }
    this.dropped += dropped;
    return { ran, dropped };
  }

  start(): void {
    if (this.manual || this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.wakeMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  dispose(): void {
    this.stop();
    this.queue = [];
    this.producers.clear();
  }
}

export const AUDIO_CLOCK_RESYNC_SEC = 1;

/**
 * Maps performance.now() (UI/animation time) onto the audio context's clock via getOutputTimestamp(),
 * resynced at most once a second; falls back to currentTime when the timestamp is unavailable or zero.
 */
export class AudioClock {
  private offset = 0;
  private lastSyncPerf = -Infinity;
  private latency = 0;

  constructor(private readonly ac: BaseAudioContext, private readonly perfNow: () => number = () => performance.now()) {
    this.resync();
  }

  get now(): number { return this.ac.currentTime; }
  /** currentTime − the context time actually leaving the speakers (≥ 0). */
  get outputLatency(): number { return this.latency; }

  resync(): void {
    const perf = this.perfNow();
    this.lastSyncPerf = perf;
    const getTs = (this.ac as { getOutputTimestamp?: () => AudioTimestamp }).getOutputTimestamp;
    const ts = typeof getTs === "function" ? getTs.call(this.ac) : null;
    if (ts && (ts.contextTime ?? 0) > 0 && (ts.performanceTime ?? 0) > 0) {
      this.offset = ts.contextTime! - ts.performanceTime! / 1000;
      this.latency = Math.max(0, this.ac.currentTime - ts.contextTime!);
    } else {
      this.offset = this.ac.currentTime - perf / 1000;
      this.latency = 0;
    }
  }

  /** Context time corresponding to a performance.now() reading (ms). */
  contextTimeAt(perfMs: number): number {
    if (this.perfNow() - this.lastSyncPerf >= AUDIO_CLOCK_RESYNC_SEC * 1000) this.resync();
    return perfMs / 1000 + this.offset;
  }
}
