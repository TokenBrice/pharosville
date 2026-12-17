// Test-only memoisation of synchronous noise-pool and velvet-IR synthesis for manual-mode Ambience suites.
// Leaves createNoisePoolGenerator and sliced IR baking untouched so incremental paths stay real.

import type * as HarbourAirModule from "../engine/harbour-air";
import type * as NoisePoolModule from "../engine/noise-pool";
import type { NoiseKind, NoisePool } from "../engine/noise-pool";
import type { VelvetIrOptions } from "../engine/harbour-air";

const poolCache = new Map<number, ReadonlyArray<readonly [NoiseKind, number, Float32Array<ArrayBuffer>]>>();
const irCache = new Map<string, [Float32Array, Float32Array]>();

function recordingContext(): BaseAudioContext {
  return {
    createBuffer(_ch: number, len: number, sr: number) {
      const data = new Float32Array(len);
      return {
        length: len, sampleRate: sr, numberOfChannels: 1, duration: len / sr,
        copyToChannel(src: Float32Array, _channel: number, offset = 0) { data.set(src, offset); },
        getChannelData() { return data; },
      };
    },
  } as unknown as BaseAudioContext;
}

/** Partial vi.mock factory for `../engine/noise-pool`: caches `buildNoisePoolSync` once per seed. */
export function cachedNoisePoolModule(real: typeof NoisePoolModule): typeof NoisePoolModule {
  return {
    ...real,
    buildNoisePoolSync(ac: BaseAudioContext, seed: number): NoisePool {
      let cached = poolCache.get(seed);
      if (!cached) {
        const built = real.buildNoisePoolSync(recordingContext(), seed);
        cached = real.NOISE_SPECS.map((spec) => {
          const src = built.get(spec.kind)!;
          return [spec.kind, spec.sampleRate, new Float32Array(src.getChannelData(0))] as const;
        });
        built.dispose();
        poolCache.set(seed, cached);
      }
      let live: Partial<Record<NoiseKind, AudioBuffer>> = {};
      for (const [kind, sr, data] of cached) {
        const buf = ac.createBuffer(1, data.length, sr);
        if (typeof buf.copyToChannel === "function") buf.copyToChannel(data, 0);
        else buf.getChannelData(0).set(data);
        live[kind] = buf;
      }
      return {
        get buffers() { return live; },
        get bytes() {
          let total = 0;
          for (const buf of Object.values(live)) if (buf) total += buf.length * buf.numberOfChannels * 4;
          return total;
        },
        specs: real.NOISE_SPECS,
        get: (kind) => live[kind] ?? null,
        dispose() { live = {}; },
      };
    },
  };
}

function irKey(options: VelvetIrOptions): string {
  return `${options.sampleRate}|${options.durationSec}|${options.preDelayMs}|${options.erCount}|${options.seed}|${options.lowDecayMult}|${options.balanceHz?.join(",") ?? ""}`;
}

/** Partial vi.mock factory for `../engine/harbour-air`: memoises `generateVelvetIr` per (preset, rate) and routes manual HarbourAir lanes through it. */
export function cachedHarbourAirModule(real: typeof HarbourAirModule): typeof HarbourAirModule {
  const cachedGenerateVelvetIr = (options: VelvetIrOptions): [Float32Array, Float32Array] => {
    const key = irKey(options);
    let ir = irCache.get(key);
    if (!ir) {
      ir = real.generateVelvetIr(options);
      irCache.set(key, ir);
    }
    return ir;
  };

  class CachedHarbourAir extends real.HarbourAir {}
  const proto = CachedHarbourAir.prototype as unknown as Record<string, unknown>;
  const origEnqueue = proto.enqueue as (which: "day" | "night") => void;
  proto.enqueue = function enqueue(this: Record<string, unknown>, which: "day" | "night") {
    const lanes = this.lanes as Record<"day" | "night", { bake: string; preset: HarbourAirModule.AirPreset }> | null;
    const lane = lanes?.[which];
    if (lane && lane.bake === "none" && !this.disposed && this.manual) {
      const ac = this.ac as BaseAudioContext;
      const ir = cachedGenerateVelvetIr({ sampleRate: ac.sampleRate, ...lane.preset });
      (this.assign as (w: "day" | "night", data: [Float32Array, Float32Array]) => void)(which, ir);
      return;
    }
    return origEnqueue.call(this, which);
  };

  return {
    ...real,
    generateVelvetIr: cachedGenerateVelvetIr,
    HarbourAir: CachedHarbourAir,
  };
}
