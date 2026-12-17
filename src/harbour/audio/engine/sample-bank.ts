/**
 * Refcounted LRU store for every AudioBuffer the engine holds (clips, music stems), with exact byte accounting
 * (`length × channels × 4`). A buffer with a live `acquire` handle is never evicted, so a sounding voice can
 * never lose its PCM; pinned buffers are only removed by `delete`.
 */

import { PCM_BUDGET_BYTES } from "./mix";

export const SAMPLE_IDLE_TRIM_SEC = 60;

interface Entry {
  buffer: AudioBuffer;
  bytes: number;
  pinned: boolean;
  refs: number;
  lastUsed: number;
}

export const bufferBytes = (b: Pick<AudioBuffer, "length" | "numberOfChannels">) => b.length * b.numberOfChannels * 4;

export interface SampleBankOptions {
  readonly budgetBytes?: number;
  /** Seconds clock (default: performance.now() / 1000). */
  readonly now?: () => number;
}

const defaultNow = () => (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000;

export class SampleBank {
  budgetBytes: number;
  private readonly entries = new Map<string, Entry>();
  private readonly retired = new Set<Entry>();
  private readonly now: () => number;
  private total = 0;

  constructor(options: SampleBankOptions = {}) {
    this.budgetBytes = options.budgetBytes ?? PCM_BUDGET_BYTES;
    this.now = options.now ?? defaultNow;
  }

  get bytes(): number { return this.total; }
  get size(): number { return this.entries.size; }
  has(key: string): boolean { return this.entries.has(key); }

  /** Reject an insertion atomically if even evicting every spare buffer would leave it over budget. */
  put(key: string, buffer: AudioBuffer, options: { pinned?: boolean } = {}): boolean {
    const bytes = bufferBytes(buffer);
    if (bytes > this.budgetBytes) return false;
    const old = this.entries.get(key);
    if (old?.buffer === buffer) {
      old.pinned ||= options.pinned === true;
      old.lastUsed = this.now();
      return true;
    }
    const extra = bytes - (old && !old.refs ? old.bytes : 0);
    const target = this.budgetBytes - extra;
    if (this.total > target) {
      const candidates = this.evictable(key);
      if (this.total - candidates.reduce((sum, [, e]) => sum + e.bytes, 0) > target) return false;
      this.evict(candidates, target);
    }
    // A voice may still own the previous generation. Its release closes over that entry.
    if (old?.refs) this.retired.add(old);
    this.entries.set(key, { buffer, bytes, pinned: old?.pinned || options.pinned === true, refs: 0, lastUsed: this.now() });
    this.total += extra;
    return true;
  }

  /** Looks a buffer up and marks it used (does not lock it). */
  get(key: string): AudioBuffer | null {
    const e = this.entries.get(key);
    if (!e) return null;
    e.lastUsed = this.now();
    return e.buffer;
  }

  pin(key: string): boolean {
    const e = this.entries.get(key);
    if (e) e.pinned = true;
    return e != null;
  }

  unpin(key: string): void {
    const e = this.entries.get(key);
    if (e) e.pinned = false;
  }

  /** Locks a buffer against eviction until the returned release is called (idempotent). Null when absent. */
  acquire(key: string): (() => void) | null {
    const e = this.entries.get(key);
    if (!e) return null;
    e.refs++;
    e.lastUsed = this.now();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      e.refs--;
      if (!e.refs && this.retired.delete(e)) this.total -= e.bytes;
      e.lastUsed = this.now();
    };
  }

  refs(key: string): number { return this.entries.get(key)?.refs ?? 0; }

  delete(key: string): boolean {
    const e = this.entries.get(key);
    if (!e || e.refs > 0) return false;
    this.entries.delete(key);
    this.total -= e.bytes;
    return true;
  }

  /** Evicts least-recently-used unpinned, unreferenced buffers until within budget. Returns evicted keys. */
  evictToBudget(keep?: string): string[] {
    return this.total > this.budgetBytes ? this.evict(this.evictable(keep), this.budgetBytes) : [];
  }

  private evictable(keep?: string) {
    return [...this.entries.entries()]
      .filter(([k, e]) => k !== keep && !e.pinned && e.refs === 0)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  }

  private evict(candidates: [string, Entry][], target: number): string[] {
    const evicted: string[] = [];
    for (const [k, e] of candidates) {
      if (this.total <= target) break;
      this.entries.delete(k);
      this.total -= e.bytes;
      evicted.push(k);
    }
    return evicted;
  }

  /** Drops every unpinned, unreferenced buffer idle for ≥ 60 s. Returns dropped keys. */
  trim(): string[] {
    const cutoff = this.now() - SAMPLE_IDLE_TRIM_SEC;
    const dropped: string[] = [];
    for (const [k, e] of this.entries) {
      if (!e.pinned && e.refs === 0 && e.lastUsed <= cutoff) {
        this.entries.delete(k);
        this.total -= e.bytes;
        dropped.push(k);
      }
    }
    return dropped;
  }

  clear(): void {
    this.entries.clear();
    this.retired.clear();
    this.total = 0;
  }
}
