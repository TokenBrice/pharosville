import {
  CLIP_FIRST, CLIP_LAZY, CLIP_MONO, CLIP_PLAN, CLIP_RATE, CLIP_REFRESH, SYNTHS, makeRng, type Clip, type ClipKind,
} from "./dsp";

/**
 * The clip bank: a few seeded variants of each of the 23 purified one-shots, synthesised in small slices off
 * the critical path and slowly REPLACED while the sound plays, so no wave is ever heard twice in the same form
 * (no loop to spot).
 *
 * Rates, variant counts, mono storage, the lazy set and the first-queue all come from synth/clips.ts, so the
 * bank's PCM ceiling is the kit's: every kind warmed at once stays ≤ CLIP_BANK_BUDGET_BYTES (5.5 MiB), which
 * with the Harbour Air's IRs (~1.84 MiB), the noise pool (~2.54 MiB) and the music keeps the engine inside its
 * 12 MiB PCM budget. Lazy kinds (weather, season, events) are synthesised only once the scene asks (want()),
 * retired two minutes after it stops asking, and all dropped by trim() once the sound has been off a while.
 */

/** Ceiling on the bank's PCM with every kind warmed at once. */
export const CLIP_BANK_BUDGET_BYTES = 5.5 * 1024 * 1024;

/** The replacement rotation: the kit's plus the fire's crackle and the chart table's foley. */
export const BANK_REFRESH: readonly ClipKind[] = [
  ...CLIP_REFRESH, ...(["crackle", "unroll", "latch", "flick"] as const).filter((k) => !CLIP_REFRESH.includes(k)),
];

const KINDS = Object.keys(CLIP_PLAN) as ClipKind[];
const ACTIVE_SECONDS = 30;
const RETAIN_SECONDS = 120;
const COPY_SAMPLES = 6144;

/** Conversion and native copies share the same pump budget as synthesis. */
function* render(ac: BaseAudioContext, kind: ClipKind, seed: number): Generator<void, AudioBuffer> {
  const c: Clip = yield* SYNTHS[kind](seed, CLIP_RATE[kind]);
  const mono = CLIP_MONO.has(kind), buf = ac.createBuffer(mono ? 1 : 2, c.L.length, c.sr);
  yield;
  for (let i = 0; i < c.L.length; i += COPY_SAMPLES) {
    const end = Math.min(c.L.length, i + COPY_SAMPLES);
    if (mono) {
      // the kit's mono kinds return one array as L and R: (L + R) / 2 is L exactly
      if (c.L === c.R) buf.copyToChannel(c.L.subarray(i, end) as Float32Array<ArrayBuffer>, 0, i);
      else {
        const m = new Float32Array(end - i);
        for (let j = i; j < end; j++) m[j - i] = (c.L[j]! + c.R[j]!) * 0.5;
        buf.copyToChannel(m, 0, i);
      }
    } else {
      buf.copyToChannel(c.L.subarray(i, end) as Float32Array<ArrayBuffer>, 0, i);
      buf.copyToChannel(c.R.subarray(i, end) as Float32Array<ArrayBuffer>, 1, i);
    }
    yield;
  }
  return buf;
}

interface Job { kind: ClipKind; slot: number; gen: Generator<void, AudioBuffer> }

const byKind = <T>(make: () => T) => Object.fromEntries(KINDS.map((k) => [k, make()])) as Record<ClipKind, T>;

export class ClipBank {
  private readonly clips = byKind<AudioBuffer[]>(() => []);
  private readonly last = byKind(() => -1);
  private readonly queue: Array<{ kind: ClipKind; slot: number }> = [];
  private job: Job | null = null;
  private seed: number;
  private refreshN = 0;
  private readonly wanted = new Map<ClipKind, number>();

  constructor(private readonly ac: BaseAudioContext, seed: number) {
    this.seed = seed >>> 0;
    this.queueEager();
  }

  private queueEager(): void {
    const filled = byKind(() => 0);
    for (const k of KINDS) filled[k] = this.clips[k].length;
    for (const k of CLIP_FIRST) if (filled[k] < CLIP_PLAN[k]) this.queue.push({ kind: k, slot: filled[k]++ });
    for (const k of KINDS) if (!CLIP_LAZY.has(k)) while (filled[k] < CLIP_PLAN[k]) this.queue.push({ kind: k, slot: filled[k]++ });
  }

  /** Ask for a lazy kind: queues its variants the first time (true), refreshes its lease after. */
  want(kind: ClipKind): boolean {
    if (!CLIP_LAZY.has(kind)) return false;
    const wanted = this.wanted.has(kind);
    this.wanted.set(kind, this.ac.currentTime);
    if (wanted) return false;
    for (let i = 0; i < CLIP_PLAN[kind]; i++) this.queue.push({ kind, slot: i });
    return true;
  }

  get pending(): boolean { return !!this.job || this.queue.length > 0; }

  /** Whether at least one variant of `kind` is ready to play. */
  ready(kind: ClipKind): boolean { return (this.clips[kind]?.length ?? 0) > 0; }

  /** A variant of this kind (never the one just played), or null while none is ready. */
  pick(kind: ClipKind, rnd: () => number): AudioBuffer | null {
    const list = this.clips[kind];
    if (!list?.length) return null;
    let i = Math.floor(rnd() * list.length);
    if (list.length > 1 && i === this.last[kind]) i = (i + 1) % list.length;
    this.last[kind] = i;
    return list[i]!;
  }

  private drop(kind: ClipKind): void {
    this.wanted.delete(kind);
    this.clips[kind].length = 0;
    this.last[kind] = -1;
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i]!.kind === kind) this.queue.splice(i, 1);
    if (this.job?.kind === kind) this.job = null;
  }

  /** Retire lazy kinds unasked for RETAIN_SECONDS, then queue one replacement variant (call every ~20 s). */
  refresh(): void {
    const now = this.ac.currentTime;
    for (const [kind, at] of this.wanted) if (now - at >= RETAIN_SECONDS) this.drop(kind);
    if (this.pending) return;
    const active = [...this.wanted].filter(([, at]) => now - at < ACTIVE_SECONDS).map(([kind]) => kind);
    const pool = [...BANK_REFRESH, ...active];
    const kind = pool[this.refreshN++ % pool.length]!;
    this.queue.push({ kind, slot: Math.floor(makeRng(this.seed + this.refreshN)() * CLIP_PLAN[kind]) });
  }

  /**
   * Idle housekeeping (the sound has been off a while): drops every lazy kind's PCM and queued work. The eager
   * kinds stay pinned, so turning the sound back on is instant. Returns the bytes released.
   */
  trim(): number {
    const before = this.bytes;
    for (const kind of KINDS) if (CLIP_LAZY.has(kind)) this.drop(kind);
    return before - this.bytes;
  }

  /** Synthesise for up to `budgetMs`; returns true while work remains. */
  work(budgetMs: number): boolean {
    const t0 = performance.now();
    while (performance.now() - t0 < budgetMs) {
      if (!this.job) {
        const next = this.queue.shift();
        if (!next) return false;
        this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
        this.job = { ...next, gen: render(this.ac, next.kind, this.seed) };
      }
      const s = this.job.gen.next();
      if (s.done) {
        const list = this.clips[this.job.kind];
        list[Math.min(this.job.slot, list.length)] = s.value;
        this.job = null;
      }
    }
    return this.pending;
  }

  /** Bytes of PCM held now (tests, diagnostics). */
  get bytes(): number {
    let b = 0;
    for (const list of Object.values(this.clips)) for (const c of list) b += c.length * c.numberOfChannels * 4;
    return b;
  }

  /** Everything at once (offline rendering, tests). */
  buildAll(): void { while (this.work(1e9)) { /* drain */ } }

  /** Drop cached PCM and any partially synthesised clip after playback is torn down. */
  dispose(): void {
    this.job = null;
    this.queue.length = 0;
    this.wanted.clear();
    for (const kind of KINDS) this.clips[kind].length = 0;
  }
}
