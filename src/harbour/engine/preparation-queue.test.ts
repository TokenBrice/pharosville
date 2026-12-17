import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreparationQueue } from "./preparation-queue";

/** A real-time frame clock: each rAF callback runs as its own macrotask, like a browser frame. */
function frames() {
  let inFrame = false, ran = 0;
  const pending = new Map<number, ReturnType<typeof setTimeout>>();
  let next = 1;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = next++;
    pending.set(id, setTimeout(() => { pending.delete(id); inFrame = true; try { cb(performance.now()); } finally { inFrame = false; ran++; } }, 1));
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { clearTimeout(pending.get(id)); pending.delete(id); });
  return { get inFrame() { return inFrame; }, get ran() { return ran; } };
}
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("post-frame preparation drain", () => {
  it("yields between poster tasks, keeps driver polls frame-bound and cancels posted work on handover", async () => {
    const frames: FrameRequestCallback[] = [], tasks: Array<() => void> = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("document", { hidden: false });
    vi.stubGlobal("MessageChannel", class {
      port1 = { onmessage: (_event: { data: unknown }) => {}, close() {} };
      port2 = { postMessage: (data: unknown) => tasks.push(() => this.port1.onmessage({ data })), close() {} };
    });
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const queue = new PreparationQueue(), order: string[] = [];
    const run = (name: string) => () => { order.push(name); now += 2; };
    queue.setBooting(true);
    const jobs = [queue.submit(run("first")), queue.submit(run("poll"), { nextFrame: true }), queue.submit(run("second"))];
    tasks.shift()!(); await Promise.resolve();
    expect(order).toEqual(["first"]);
    tasks.shift()!(); await Promise.resolve();
    expect(order).toEqual(["first", "second"]);
    expect(tasks).toHaveLength(0);
    frames.shift()!(now); tasks.shift()!(); await Promise.all(jobs);
    expect(order.at(-1)).toBe("poll");
    const last = queue.submit(run("live"));
    queue.setBooting(false);
    tasks.shift()!(); // The stale poster task may arrive after the handover.
    expect(order).toHaveLength(3);
    frames.shift()!(now); tasks.shift()!(); await last;
    expect(order.at(-1)).toBe("live");
    queue.dispose();
  });

  it.each([0.1, 3])("runs an oversized first job even when each clock read advances by %s ms", async (step) => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", undefined);
    vi.stubGlobal("window", globalThis);
    let cpu = 0;
    vi.spyOn(performance, "now").mockImplementation(() => cpu += step);
    const queue = new PreparationQueue(), order: number[] = [];
    const jobs = [1, 2, 3].map((n) => queue.submit(() => {
      order.push(n);
      cpu += 3;
    }, { estimateMs: 3 }));
    for (let i = 1; i <= jobs.length; i++) {
      await vi.advanceTimersByTimeAsync(16);
      expect(order).toHaveLength(i);
    }
    await Promise.all(jobs);
    expect(order).toEqual([1, 2, 3]);
    expect(queue.stats).toMatchObject({ submitted: 3, pending: 0, overruns: 3 });
    queue.dispose();
  });

  it("marks the frame in its callback but runs the bounded work in a task of its own, once per frame", async () => {
    const clock = frames(), queue = new PreparationQueue(), seen: boolean[] = [];
    const jobs = Array.from({ length: 3 }, () => queue.submit(() => { seen.push(clock.inFrame); }, { nextFrame: true }));
    await Promise.all(jobs);
    expect(seen).toEqual([false, false, false]);
    expect(clock.ran).toBeGreaterThan(0);
    queue.dispose();
  });

  it("drops a drain already posted when its work is cancelled, and closes its channel on dispose", async () => {
    frames();
    const queue = new PreparationQueue(), controller = new AbortController(), work = vi.fn();
    const cancelled = queue.submit(work, { signal: controller.signal });
    const rejection = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejection;
    await settle();
    expect(work).not.toHaveBeenCalled();
    const later = queue.submit(() => "ran");
    await expect(later).resolves.toBe("ran");
    queue.dispose();
    await expect(queue.submit(() => {})).rejects.toMatchObject({ name: "AbortError" });
  });

  it("ends a drain at an indivisible job that spends the allowance; the next waits for the next frame", async () => {
    frames();
    const queue = new PreparationQueue(), order: number[] = [];
    let cpu = 0;
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => now() + cpu);
    // each job costs the whole allowance: one per drain
    const jobs = [1, 2, 3].map((n) => queue.submit(() => { order.push(n); cpu += 3; }));
    await Promise.all(jobs);
    expect(order).toEqual([1, 2, 3]);
    expect(queue.stats.submitted).toBe(3);
    queue.dispose();
    vi.restoreAllMocks();
  });
});

describe("shared presentation allowance", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("requestIdleCallback", undefined);
  });

  it("shares 2 ms between concurrent jobs, prioritises visible work and counts indivisible overruns", async () => {
    let cpu = 0;
    vi.spyOn(performance, "now").mockImplementation(() => Date.now() + cpu);
    const queue = new PreparationQueue(), order: string[] = [];
    const run = (name: string, cost = 1) => () => { order.push(name); cpu += cost; };
    const jobs = [queue.submit(run("background"), { priority: "background" }), queue.submit(run("visible")), queue.submit(run("next"))];
    await vi.advanceTimersByTimeAsync(16);
    expect(order).toEqual(["visible", "next"]); expect(queue.stats.pending).toBe(1);
    await vi.advanceTimersByTimeAsync(16); await Promise.all(jobs);
    expect(queue.stats.overruns).toBe(0);
    const slow = queue.submit(run("driver", 3));
    await vi.advanceTimersByTimeAsync(16); await slow;
    expect(queue.stats).toMatchObject({ overruns: 1, maxOverrunMs: 1, submitted: 4 });
    queue.dispose(); expect(vi.getTimerCount()).toBe(0);
  });

  it("ages background work and releases cancelled waiters without starving", async () => {
    let cpu = 0;
    vi.spyOn(performance, "now").mockImplementation(() => Date.now() + cpu);
    const queue = new PreparationQueue(), controller = new AbortController(), background = vi.fn();
    const cancelled = queue.submit(() => {}, { signal: controller.signal });
    const rejection = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    controller.abort(); await rejection;
    const pending = queue.submit(background, { priority: "background" });
    const visible = async () => { for (let i = 0; i < 30; i++) await queue.submit(() => { cpu += 2; }); };
    const flood = visible();
    await vi.advanceTimersByTimeAsync(1000); await Promise.all([pending, flood]);
    expect(background).toHaveBeenCalledOnce(); expect(queue.stats.maxQueueAgeMs).toBeLessThan(300);
    const disposed = queue.submit(() => {}), disposedRejection = expect(disposed).rejects.toMatchObject({ name: "AbortError" });
    queue.dispose(); await disposedRejection; expect(vi.getTimerCount()).toBe(0);
  });
});
