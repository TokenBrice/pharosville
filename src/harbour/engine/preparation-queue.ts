import { deferred } from "./deferred";

export const PREPARATION_ALLOWANCE_MS = 2;
export type PreparationPriority = "visible" | "background";
export interface SubmissionOptions { signal?: AbortSignal | undefined; priority?: PreparationPriority | undefined; estimateMs?: number | undefined; nextFrame?: boolean }
interface Submission {
  run(deadline: number): void;
  cancel(): void;
  queuedAt: number;
  priority: PreparationPriority;
  estimateMs: number;
  frame: number;
}

/**
 * One allowance per presentation frame, shared by compilation, uploads, bakes and CPU slices.
 * Until the first render loop starts, only the static poster is visible. Yield between the same
 * bounded tasks without waiting for an otherwise unused animation frame. Explicit next-frame
 * requests (including GPU polls) always wait for a frame.
 */
export class PreparationQueue {
  private readonly pending: Submission[] = [];
  private scheduled = 0;
  /** Token of the posted drain in flight (0: none). */
  private posted = 0;
  private booting = false;
  private tokens = 0;
  private draining = false;
  private frame = 0;
  private disposed = false;
  private readonly native = typeof requestAnimationFrame === "function";
  private channel: MessageChannel | null = null;
  readonly counters = { submitted: 0, overruns: 0, maxOverrunMs: 0, maxQueueAgeMs: 0 };

  get stats() {
    return { ...this.counters, pending: this.pending.length, oldestMs: this.pending.length ? performance.now() - this.pending[0].queuedAt : 0 };
  }

  submit<T>(work: (deadline: number) => T, options: SubmissionOptions = {}): Promise<T> {
    if (this.disposed || options.signal?.aborted) return Promise.reject(new DOMException("Preparation cancelled", "AbortError"));
    const { promise, resolve, reject } = deferred<T>();
    const clean = () => options.signal?.removeEventListener("abort", job.cancel);
    const job: Submission = {
      queuedAt: performance.now(), priority: options.priority ?? "visible", estimateMs: options.estimateMs ?? 0,
      frame: this.frame + (options.nextFrame ? 1 : 0),
      run: (deadline) => { clean(); try { resolve(work(deadline)); } catch (error) { reject(error); } },
      cancel: () => {
        const index = this.pending.indexOf(job);
        if (index >= 0) this.pending.splice(index, 1);
        clean(); reject(new DOMException("Preparation cancelled", "AbortError"));
        if (!this.pending.length && (this.scheduled || this.posted)) this.cancelFrame();
      },
    };
    this.pending.push(job);
    options.signal?.addEventListener("abort", job.cancel, { once: true });
    this.schedule();
    return promise;
  }

  setBooting(booting: boolean): void {
    if (this.booting === booting) return;
    this.booting = booting;
    // A task posted behind the poster must never spend a live frame's allowance.
    this.cancelFrame();
    this.schedule();
  }

  private schedule(): void {
    if (this.scheduled || this.posted || this.draining || this.disposed || !this.pending.length) return;
    if (!this.native) { this.scheduled = window.setTimeout(() => { void this.drain(); }, 16); return; }
    const token = ++this.tokens;
    if (this.booting && !document.hidden && this.pending.some((job) => job.frame <= this.frame)) {
      const channel = this.postChannel();
      if (channel) {
        this.posted = token;
        channel.port2.postMessage({ token, frame: false });
        return;
      }
    }
    this.scheduled = requestAnimationFrame(() => {
      this.scheduled = 0;
      if (this.disposed) return;
      this.posted = token;
      const channel = this.postChannel();
      if (channel) channel.port2.postMessage({ token, frame: true });
      else window.setTimeout(() => { if (token === this.posted) void this.drain(); }, 0);
    });
  }

  /** A message task runs as soon as the frame's task ends, with no timer clamping. */
  private postChannel(): MessageChannel | null {
    if (this.channel || typeof MessageChannel !== "function") return this.channel;
    const channel = this.channel = new MessageChannel();
    channel.port1.onmessage = ({ data }: MessageEvent<{ token: number; frame: boolean }>) => {
      if (data.token === this.posted) void this.drain(data.frame);
    };
    // Node test hosts: an idle port must not hold the process open.
    (channel.port1 as MessagePort & { unref?: () => void }).unref?.();
    return channel;
  }

  private async drain(frame = true): Promise<void> {
    this.scheduled = 0; this.posted = 0; this.draining = true;
    if (frame) this.frame++;
    const deadline = performance.now() + PREPARATION_ALLOWANCE_MS;
    let ran = false;
    try {
      while (this.pending.length && !this.disposed) {
        const now = performance.now();
        if (ran && now >= deadline) break;
        // Ageing gives background warming a turn even under a stream of visible additions.
        let index = this.pending.findIndex((job) => job.frame <= this.frame && now - job.queuedAt >= 250);
        if (index < 0) index = this.pending.findIndex((job) => job.frame <= this.frame && job.priority === "visible");
        if (index < 0) index = this.pending.findIndex((job) => job.frame <= this.frame);
        if (index < 0) break;
        const job = this.pending[index];
        // Even an indivisible job larger than the allowance gets the first slot.
        if (ran && job.estimateMs > deadline - now) break;
        this.pending.splice(index, 1);
        this.counters.maxQueueAgeMs = Math.max(this.counters.maxQueueAgeMs, now - job.queuedAt);
        job.run(deadline); this.counters.submitted++; ran = true;
        const overrun = performance.now() - deadline;
        // shortcut: a driver call (or one CPU row) is indivisible; profile overruns before splitting it further.
        if (overrun > 0) { this.counters.overruns++; this.counters.maxOverrunMs = Math.max(this.counters.maxOverrunMs, overrun); }
        await Promise.resolve();
      }
    } finally { this.draining = false; this.schedule(); }
  }

  /** A post-frame drain already in flight is dropped by its stale token. */
  private cancelFrame(): void {
    if (this.scheduled) { if (this.native) cancelAnimationFrame(this.scheduled); else clearTimeout(this.scheduled); }
    this.scheduled = 0; this.posted = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelFrame();
    for (const job of [...this.pending]) job.cancel();
    if (this.channel) { this.channel.port1.onmessage = null; this.channel.port1.close(); this.channel.port2.close(); this.channel = null; }
  }
}
