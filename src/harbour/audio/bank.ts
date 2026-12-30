import {
  CLIP_FIRST, CLIP_LAZY, CLIP_MONO, CLIP_PLAN, CLIP_RATE, CLIP_REFRESH, SYNTHS, makeRng, type Clip, type ClipKind,
} from "./dsp";
import type { HarbourAudio } from "./engine/audio-core";
import { UI_GRAIN_BYTES } from "./engine/mix";

/**
 * The clip bank: a few seeded variants of each of the 23 purified one-shots, synthesised in small slices off
 * the critical path and slowly REPLACED while the sound plays, so no wave is ever heard twice in the same form
 * (no loop to spot).
 *
 * Rates, variant counts, mono storage and the first queue all come from synth/clips.ts, so the
 * bank's PCM ceiling is the kit's: every kind warmed at once stays ≤ CLIP_BANK_BUDGET_BYTES (5.5 MiB). The
 * bank's live budget is what the engine leaves (clipBankBudgetFor: 12 MiB − the Air's IRs − the noise pool − the
 * droplet loop − the UI grain − the music's reserve), so at 96 kHz (larger IRs) it shrinks, and the bank holds to it by
 * evicting its oldest spare variants (lazy kinds first) before it adds one. Lazy kinds (weather, season, events) are synthesised only once the scene asks (want()),
 * retired two minutes after it stops asking, and all dropped by trim() once the sound has been off a while.
 */

/** Ceiling on the bank's PCM with every kind warmed at once. */
export const CLIP_BANK_BUDGET_BYTES = 5.5 * 1024 * 1024;
/** The bank never gets less than this, however large the IRs (at 96 kHz they are compact: see harbour-air). */
export const CLIP_BANK_FLOOR_BYTES = 2 * 1024 * 1024;
/** What the music (Phase 2A) may hold, reserved out of the engine's PCM budget. */
export const MUSIC_PCM_RESERVE_BYTES = 2.1 * 1024 * 1024;

/**
 * The bank's budget given everything else the engine holds: min(5.5 MiB, max(2 MiB, total − air − noise −
 * droplets − UI grain − music reserve)). With the IRs compact above 48 kHz the sum stays ≤ the total at 48 and 96 kHz.
 */
export function clipBankBudgetFor(o: { totalBytes: number; airBytes: number; noiseBytes: number; dropletBytes: number; musicBytes?: number }): number {
  const left = o.totalBytes - o.airBytes - o.noiseBytes - o.dropletBytes - UI_GRAIN_BYTES - (o.musicBytes ?? MUSIC_PCM_RESERVE_BYTES);
  return Math.floor(Math.min(CLIP_BANK_BUDGET_BYTES, Math.max(CLIP_BANK_FLOOR_BYTES, left)));
}

export interface ClipBankOptions {
  /** The most PCM the bank may hold (default CLIP_BANK_BUDGET_BYTES). */
  readonly budgetBytes?: number;
  /** Register actual clip PCM with the owning engine as the bank grows and shrinks. */
  readonly ledger?: Pick<HarbourAudio, "reserveExternal" | "releaseExternal">;
  /** Optional callback to evict one lower-priority external buffer (e.g. hybrid sample) when the ledger refuses. */
  readonly reclaim?: () => boolean;
}

const bytesOf = (b: AudioBuffer) => b.length * b.numberOfChannels * 4;

/** The chart table now uses live UI foley. Its older clips remain available on demand. */
export const BANK_LAZY: ReadonlySet<ClipKind> = new Set<ClipKind>([...CLIP_LAZY, "unroll", "latch", "flick"]);
export const BANK_REFRESH: readonly ClipKind[] = CLIP_REFRESH;

const KINDS = Object.keys(CLIP_PLAN) as ClipKind[];
const ACTIVE_SECONDS = 30;
const RETAIN_SECONDS = 120;
/** A lazy kind left without a clip (evicted, refused or failed) is synthesised again at most this often (s). */
const REQUEUE_SECONDS = 2;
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
  private readonly retryAt = new Map<ClipKind, number>();
  /** When each held buffer was made (eviction order: oldest first). */
  private readonly born = new Map<AudioBuffer, number>();
  private made = 0;
  private readonly ledger: ClipBankOptions["ledger"];
  private readonly reclaim: ClipBankOptions["reclaim"];
  private readonly ledgerKey = Symbol("clips");
  readonly budgetBytes: number;
  /** Buffers evicted to stay inside the budget (diagnostics, tests). */
  evictions = 0;

  constructor(private readonly ac: BaseAudioContext, seed: number, options: ClipBankOptions = {}) {
    this.seed = seed >>> 0;
    this.ledger = options.ledger;
    this.reclaim = options.reclaim;
    this.budgetBytes = Math.max(0, options.budgetBytes ?? CLIP_BANK_BUDGET_BYTES);
    this.queueEager();
  }

  private queueEager(): void {
    const filled = byKind(() => 0);
    for (const k of KINDS) filled[k] = this.clips[k].length;
    for (const k of CLIP_FIRST) if (filled[k] < CLIP_PLAN[k]) this.queue.push({ kind: k, slot: filled[k]++ });
    for (const k of KINDS) if (!BANK_LAZY.has(k)) while (filled[k] < CLIP_PLAN[k]) this.queue.push({ kind: k, slot: filled[k]++ });
  }

  /** Ask for a lazy kind: queues its variants the first time (true), or one again once it has lost them all. */
  want(kind: ClipKind): boolean {
    if (!BANK_LAZY.has(kind)) return false;
    const wanted = this.wanted.has(kind), now = this.ac.currentTime;
    this.wanted.set(kind, now);
    if (wanted) {
      if (this.ready(kind) || this.job?.kind === kind || this.queue.some((q) => q.kind === kind) || now < (this.retryAt.get(kind) ?? 0)) return false;
      this.queue.push({ kind, slot: 0 });
      return true;
    }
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
    this.retryAt.delete(kind);
    for (const b of this.clips[kind]) this.born.delete(b);
    this.clips[kind].length = 0;
    this.ledger?.reserveExternal(this.ledgerKey, this.bytes);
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
   * kinds stay pinned, so turning the sound back on is instant. Returns the bytes released. Call it only while
   * the sound is off (paused/suspended): a lazy kind asked for this minute would be dropped under the scene.
   */
  trim(): number {
    const before = this.bytes;
    for (const kind of KINDS) if (BANK_LAZY.has(kind)) this.drop(kind);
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
      const { kind, slot, gen } = this.job;
      let kept = false;
      try {
        const s = gen.next();
        if (!s.done) continue;
        kept = this.store(kind, slot, s.value);
      } catch { /* no memory for this clip: the next one may still fit */ }
      this.job = null;
      if (!kept) this.retryAt.set(kind, this.ac.currentTime + REQUEUE_SECONDS);
    }
    return this.pending;
  }

  /** Puts a finished variant in its slot, planning evictions and reserving ledger room before dropping victims. */
  private store(kind: ClipKind, slot: number, buf: AudioBuffer): boolean {
    const list = this.clips[kind];
    const bytes = bytesOf(buf);
    if (bytes > this.budgetBytes) return false;
    const replaced = list[slot];
    const delta = bytes - (replaced ? bytesOf(replaced) : 0);
    const planned: Array<{ kind: ClipKind; buf: AudioBuffer }> = [];
    const excluded = new Set<AudioBuffer>();
    const removedByKind = new Map<ClipKind, number>();
    let projected = this.bytes + delta;
    while (projected > this.budgetBytes) {
      const v = this.victim(kind, replaced, excluded, removedByKind);
      if (!v) return false;
      planned.push(v);
      excluded.add(v.buf);
      removedByKind.set(v.kind, (removedByKind.get(v.kind) ?? 0) + 1);
      projected -= bytesOf(v.buf);
    }
    while (this.ledger && !this.ledger.reserveExternal(this.ledgerKey, projected)) {
      if (this.reclaim?.()) continue;
      const v = this.victim(kind, replaced, excluded, removedByKind);
      if (!v) return false;
      planned.push(v);
      excluded.add(v.buf);
      removedByKind.set(v.kind, (removedByKind.get(v.kind) ?? 0) + 1);
      projected -= bytesOf(v.buf);
    }
    for (const v of planned) this.evict(v.kind, v.buf, false);
    // A same-kind eviction may have shifted the replacement to an earlier slot.
    const i = replaced ? list.indexOf(replaced) : list.length;
    if (replaced) this.born.delete(replaced);
    list[i] = buf;
    this.born.set(buf, this.made++);
    return true;
  }

  /**
   * The oldest buffer to give up: a spare variant (its kind keeps at least one) of a lazy kind, then of an eager
   * kind; then a lazy kind's last variant (not the one being added). Never `keep` (the slot being replaced).
   */
  private victim(
    adding: ClipKind,
    keep: AudioBuffer | undefined,
    excluded?: ReadonlySet<AudioBuffer>,
    removedByKind?: ReadonlyMap<ClipKind, number>,
  ): { kind: ClipKind; buf: AudioBuffer } | null {
    const tiers: Array<(k: ClipKind, n: number) => boolean> = [
      (k, n) => BANK_LAZY.has(k) && n > 1,
      (k, n) => !BANK_LAZY.has(k) && n > 1,
      (k) => BANK_LAZY.has(k) && k !== adding,
    ];
    for (const ok of tiers) {
      let best: { kind: ClipKind; buf: AudioBuffer; age: number } | null = null;
      for (const k of KINDS) {
        const list = this.clips[k];
        const remaining = list.length - (removedByKind?.get(k) ?? 0);
        if (remaining <= 0 || !ok(k, remaining)) continue;
        for (const b of list) {
          if (b === keep || excluded?.has(b)) continue;
          const age = this.born.get(b) ?? -1;
          if (!best || age < best.age) best = { kind: k, buf: b, age };
        }
      }
      if (best) return best;
    }
    return null;
  }

  private evict(kind: ClipKind, buf: AudioBuffer, syncLedger = true): void {
    const list = this.clips[kind];
    const i = list.indexOf(buf);
    if (i < 0) return;
    list.splice(i, 1);
    this.born.delete(buf);
    this.last[kind] = -1;
    // two kinds squeezed for the same room must not re-synthesise each other out on every tick
    if (!list.length) this.retryAt.set(kind, this.ac.currentTime + REQUEUE_SECONDS);
    if (syncLedger) this.ledger?.reserveExternal(this.ledgerKey, this.bytes);
    this.evictions++;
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
    this.born.clear();
    this.ledger?.releaseExternal(this.ledgerKey);
    for (const kind of KINDS) this.clips[kind].length = 0;
  }
}
