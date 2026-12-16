/**
 * createHarbourAudio: the engine in one object — the 4-bus graph, Air, limiter bridge, noise pool, sample bank,
 * voice pool, cue governor and transport — with one PCM ledger (`bytes`, always ≤ PCM_BUDGET_BYTES) and one
 * `dispose()`.
 */

import { createAudioGraph, type AudioGraphOptions } from "./graph";
import { CueGovernor } from "./governor";
import type { LimiterMode } from "./limiter";
import { PCM_BUDGET_BYTES } from "./mix";
import { buildNoisePoolSync, createNoisePoolGenerator, NOISE_POOL_BYTES, type NoisePool } from "./noise-pool";
import { SampleBank } from "./sample-bank";
import { Transport } from "./transport";
import { VoicePool } from "./voices";

export const DEFAULT_ENGINE_SEED = 0x9a40_5f11;

export interface HarbourAudioOptions extends AudioGraphOptions {
  /** "sync" builds the noise pool now; "sliced" builds it across timer slices; "none" skips it. */
  readonly noise?: "sync" | "sliced" | "none";
  readonly reducedMotion?: boolean;
  /** Offline renders drive the transport with tick(); live contexts run its timer. */
  readonly manualTransport?: boolean;
}

const isOffline = (ac: BaseAudioContext) => typeof OfflineAudioContext !== "undefined" && ac instanceof OfflineAudioContext;

export function createHarbourAudio(ac: BaseAudioContext, options: HarbourAudioOptions = {}) {
  const seed = options.seed ?? DEFAULT_ENGINE_SEED;
  const graph = createAudioGraph(ac, options);
  const offline = isOffline(ac);
  const mode = options.noise ?? (offline ? "sync" : "sliced");

  let noisePool: NoisePool | null = null;
  let disposed = false;
  let sliceTimer: ReturnType<typeof setTimeout> | null = null;
  const noiseReady: Promise<NoisePool | null> = mode === "none"
    ? Promise.resolve(null)
    : mode === "sync"
      ? Promise.resolve((noisePool = buildNoisePoolSync(ac, seed)))
      : new Promise((resolve) => {
        const gen = createNoisePoolGenerator(ac, seed);
        const step = () => {
          sliceTimer = null;
          if (disposed) { resolve(null); return; }
          const until = performance.now() + 4;
          for (;;) {
            const r = gen.next();
            if (r.done) { noisePool = r.value; resolve(r.value); return; }
            if (performance.now() >= until) break;
          }
          sliceTimer = setTimeout(step, 0);
        };
        step();
      });

  // the bank gets what the Air and the (full) noise pool leave of the budget
  const reserved = graph.bytes + (mode === "none" ? 0 : NOISE_POOL_BYTES);
  const bank = new SampleBank({ budgetBytes: Math.max(0, PCM_BUDGET_BYTES - reserved), now: () => ac.currentTime });
  const voices = new VoicePool(() => ac.currentTime);
  const governor = new CueGovernor({ reduced: options.reducedMotion === true });
  const transport = new Transport({ clock: () => ac.currentTime, manual: options.manualTransport ?? offline });

  return {
    ac,
    graph,
    bank,
    voices,
    governor,
    transport,
    noiseReady,
    get noisePool(): NoisePool | null { return noisePool; },
    get limiterReady(): Promise<LimiterMode> { return graph.limiterReady; },
    get limiterMode(): LimiterMode { return graph.limiterMode; },
    /** PCM held right now: Air IRs + noise pool + bank. */
    get bytes(): number { return graph.bytes + (noisePool?.bytes ?? 0) + bank.bytes; },
    budgetBytes: PCM_BUDGET_BYTES,
    /** Idle housekeeping: drop idle clips, watchdog stray voices, let dormant Air lanes sleep. */
    trim(): void {
      bank.trim();
      voices.sweep();
      graph.tick();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (sliceTimer) clearTimeout(sliceTimer);
      transport.dispose();
      voices.dispose();
      graph.dispose();
      noisePool?.dispose();
      noisePool = null;
      bank.clear();
    },
  };
}

export type HarbourAudio = ReturnType<typeof createHarbourAudio>;
