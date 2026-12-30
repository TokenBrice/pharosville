import type { EngineContext } from "./types";

/**
 * 'motion' service: prefers-reduced-motion as an engine-wide flag. Systems that animate for
 * decoration (camera flights, fleet bobbing, gulls) may honour `reduced`; the UI always does.
 */
export interface MotionService {
  readonly reduced: boolean;
  readonly still: boolean;
  setStill(still: boolean): void;
  subscribe(fn: (reduced: boolean) => void): () => void;
  dispose(): void;
}

export function ensureMotionService(ctx: EngineContext): MotionService {
  if (ctx.signal?.aborted) throw new DOMException("Engine disposed", "AbortError");
  const existing = ctx.services.get("motion");
  if (existing) return existing;
  const mq = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const forced = import.meta.env.DEV && new URLSearchParams(location.search).get("motion") === "reduce";
  let osReduced = mq?.matches ?? false, still = false;
  let reduced = osReduced || forced || still;
  const listeners = new Set<(r: boolean) => void>();
  const update = () => {
    reduced = osReduced || forced || still;
    for (const fn of listeners) fn(reduced);
  };
  const onChange = (e: MediaQueryListEvent) => { osReduced = e.matches; update(); };
  mq?.addEventListener("change", onChange);
  const svc: MotionService = {
    get reduced() { return reduced; },
    get still() { return still; },
    setStill(value) { if (still !== value) { still = value; update(); } },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    dispose() {
      mq?.removeEventListener("change", onChange);
      ctx.signal?.removeEventListener("abort", svc.dispose);
      listeners.clear();
    },
  };
  ctx.signal?.addEventListener("abort", svc.dispose, { once: true });
  ctx.services.set("motion", svc);
  return svc;
}

/**
 * A system's decorative clock under the 'motion' service: `live` eases 1 (full motion) … 0 (reduced) over
 * about a second, and `time` advances by dt × live, so reduced motion stops every sway where it stands
 * and turning it off resumes from there (no jump).
 */
export class MotionClock {
  live: number;
  time = 0;
  constructor(private readonly motion: MotionService) { this.live = motion.reduced ? 0 : 1; }
  step(dt: number): number {
    this.live += ((this.motion.reduced ? 0 : 1) - this.live) * (1 - Math.exp(-dt * 3));
    if (this.live < 1e-3) this.live = 0;
    this.time += dt * this.live;
    return this.time;
  }
}
