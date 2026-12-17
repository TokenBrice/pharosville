/**
 * createHarbourAudio: the engine in one object — the 4-bus graph, Air, limiter bridge, noise pool, sample bank,
 * voice pool, cue governor and transport — with one PCM ledger (`bytes`, always ≤ PCM_BUDGET_BYTES) and one
 * `dispose()`.
 */

import { createAudioGraph, type AudioGraphOptions } from "./graph";
import { CueGovernor } from "./governor";
import type { AirMode } from "./harbour-air";
import type { LimiterMode } from "./limiter";
import { PCM_BUDGET_BYTES, UI_GRAIN_BYTES, type VoiceLane } from "./mix";
import { buildNoisePoolSync, createNoisePoolGenerator, NOISE_POOL_BYTES, type NoisePool } from "./noise-pool";
import { SampleBank } from "./sample-bank";
import { Transport } from "./transport";
import { VoicePool } from "./voices";

export const DEFAULT_ENGINE_SEED = 0x9a40_5f11;
/** The sliced noise build's budget per timer slice (ms). */
export const NOISE_SLICE_MS = 4;

export interface HarbourAudioOptions extends AudioGraphOptions {
  /** "sync" builds the noise pool now; "sliced" builds it across timer slices; "none" skips it. */
  readonly noise?: "sync" | "sliced" | "none";
  readonly reducedMotion?: boolean;
  /** Offline renders drive the transport with tick(); live contexts run its timer. */
  readonly manualTransport?: boolean;
  /** Lane budgets of the ONE voice pool every caller (ambience, music) shares; they must sum to ≤ VOICE_CAP. */
  readonly voiceLanes?: Readonly<Record<VoiceLane, number>>;
  /** Per-kind cooldowns of the ONE cue governor (merged over CUE_COOLDOWN_SEC). */
  readonly governorCooldowns?: Readonly<Record<string, number>>;
  /** Start paused: no sliced work runs until resume(). */
  readonly paused?: boolean;
}

const isOffline = (ac: BaseAudioContext) => typeof OfflineAudioContext !== "undefined" && ac instanceof OfflineAudioContext;

export function createHarbourAudio(ac: BaseAudioContext, options: HarbourAudioOptions = {}) {
  const seed = options.seed ?? DEFAULT_ENGINE_SEED;
  const offline = isOffline(ac);
  const manual = options.manual ?? offline;
  const graph = createAudioGraph(ac, { ...options, manual });
  const mode = options.noise ?? (manual ? "sync" : "sliced");

  let noisePool: NoisePool | null = null;
  let disposed = false;
  let paused = options.paused === true;
  let sliceTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveNoise: ((pool: NoisePool | null) => void) | null = null;
  let gen: Generator<void, NoisePool, void> | null = null;
  /** Count of sliced-build steps run (diagnostics, tests). */
  let slices = 0;

  const step = () => {
    sliceTimer = null;
    if (disposed || !gen) { resolveNoise?.(null); resolveNoise = null; return; }
    if (paused) return; // resume() re-arms
    slices++;
    const until = performance.now() + NOISE_SLICE_MS;
    for (;;) {
      const r = gen.next();
      if (r.done) { noisePool = r.value; gen = null; resolveNoise?.(r.value); resolveNoise = null; return; }
      if (performance.now() >= until) break;
    }
    sliceTimer = setTimeout(step, 0);
  };
  const arm = () => { if (!disposed && !paused && gen && sliceTimer === null) sliceTimer = setTimeout(step, 0); };

  const noiseReady: Promise<NoisePool | null> = mode === "none"
    ? Promise.resolve(null)
    : mode === "sync"
      ? Promise.resolve((noisePool = buildNoisePoolSync(ac, seed)))
      : new Promise((resolve) => {
        resolveNoise = resolve;
        gen = createNoisePoolGenerator(ac, seed);
        // the first slice runs in a later macrotask: never inside the gesture that built the engine
        arm();
      });

  // Leave room for a late processor fault even if every bank entry is pinned.
  // Only the active reverb's buffers count towards held PCM below.
  const reserved = Math.max(graph.bytes, graph.air?.nativeBytes ?? 0) + (mode === "none" ? 0 : NOISE_POOL_BYTES) + UI_GRAIN_BYTES;
  const bank = new SampleBank({ budgetBytes: Math.max(0, PCM_BUDGET_BYTES - reserved), now: () => ac.currentTime });
  const external = new Map<string | symbol, number>();
  let externalBytes = 0;
  /** Resize one owner's reservation atomically. A refusal leaves all existing PCM intact. */
  const reserveExternal = (key: string | symbol, bytes: number): boolean => {
    if (disposed || !Number.isSafeInteger(bytes) || bytes < 0) return false;
    const next = externalBytes - (external.get(key) ?? 0) + bytes;
    const available = PCM_BUDGET_BYTES - reserved - next;
    if (bank.bytes > available) return false;
    if (bytes) external.set(key, bytes);
    else external.delete(key);
    externalBytes = next;
    bank.budgetBytes = available;
    return true;
  };
  const voices = new VoicePool(() => ac.currentTime, options.voiceLanes ? { lanes: options.voiceLanes } : {});
  const governor = new CueGovernor({
    reduced: options.reducedMotion === true,
    ...(options.governorCooldowns ? { cooldowns: options.governorCooldowns } : {}),
  });
  const transport = new Transport({ clock: () => ac.currentTime, manual: options.manualTransport ?? manual });
  if (paused) graph.setPaused(true);

  return {
    ac,
    graph,
    bank,
    reserveExternal,
    releaseExternal(key: string | symbol): void { reserveExternal(key, 0); },
    voices,
    governor,
    transport,
    noiseReady,
    manual,
    get noisePool(): NoisePool | null { return noisePool; },
    get airReady(): Promise<AirMode> { return graph.airReady; },
    get airMode(): AirMode { return graph.airMode; },
    get limiterReady(): Promise<LimiterMode> { return graph.limiterReady; },
    get limiterMode(): LimiterMode { return graph.limiterMode; },
    get paused(): boolean { return paused; },
    /** Sliced noise-build steps run so far. */
    get noiseSlices(): number { return slices; },
    /** PCM held right now: Air buffers + noise pool + bank + registered external PCM. */
    get bytes(): number { return graph.heldBytes + (noisePool?.bytes ?? 0) + bank.bytes + externalBytes; },
    budgetBytes: PCM_BUDGET_BYTES,
    /**
     * Hidden tab or sound switched off: the sliced builds (noise pool, Air IRs) stop taking slices. The beds
     * and deadlines stay on the audio clock (the owner suspends it).
     */
    pause(): void {
      if (disposed || paused) return;
      paused = true;
      if (sliceTimer !== null) { clearTimeout(sliceTimer); sliceTimer = null; }
      graph.setPaused(true);
    },
    /** Resumes whatever sliced work was interrupted. */
    resume(): void {
      if (disposed || !paused) return;
      paused = false;
      graph.setPaused(false);
      arm();
    },
    /** Idle housekeeping: drop idle clips, watchdog stray voices, let dormant Air lanes sleep. */
    trim(): void {
      bank.trim();
      voices.sweep();
      graph.tick();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      // anyone still awaiting the pool learns it will never come (never a hang)
      resolveNoise?.(null);
      resolveNoise = null;
      gen = null;
      if (sliceTimer !== null) { clearTimeout(sliceTimer); sliceTimer = null; }
      transport.dispose();
      voices.dispose();
      graph.dispose();
      noisePool?.dispose();
      noisePool = null;
      bank.clear();
      external.clear();
      externalBytes = 0;
    },
  };
}

export type HarbourAudio = ReturnType<typeof createHarbourAudio>;
