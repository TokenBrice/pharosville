/**
 * Stereo-linked lookahead peak limiter for the AudioWorkletGlobalScope.
 *
 * This module is intentionally self-contained: it has no imports and no
 * module-URL references so Vite can emit it as a same-origin worklet asset
 * that loads under a strict script-src 'self' Content-Security-Policy.
 */

export const LIMITER_PROCESSOR_NAME = "pharos-lookahead-limiter";
export const LIMITER_CEILING_DB = -1.5;
export const LIMITER_CEILING = 10 ** (LIMITER_CEILING_DB / 20);
export const LIMITER_LOOKAHEAD_SECONDS = 0.0025;
export const LIMITER_RELEASE_SECONDS = 0.12;
export const LIMITER_DEFAULT_SAMPLE_RATE = 48_000;

export interface LookaheadLimiterOptions {
  ceiling?: number;
  lookaheadSeconds?: number;
  releaseSeconds?: number;
}

/**
 * Pure DSP implementation shared by the AudioWorkletProcessor and Node tests.
 *
 * Pipeline per sample:
 *   peak -> target gain -> min-hold(L + 1) -> attack/release -> box(L)
 * with a delay line of L samples on the audio path. The box average over the
 * lookahead window guarantees the delayed sample sees a gain at or below the
 * gain it needs, while min-hold keeps the reduction active across the window
 * and the release coefficient recovers smoothly over 120 ms.
 */
export class LookaheadLimiter {
  readonly ceiling: number;
  readonly lookaheadSamples: number;
  readonly releaseCoefficient: number;
  readonly sampleRate: number;

  private readonly minValues: Float64Array;
  private readonly minIndices: Float64Array;
  private readonly minCapacity: number;
  private readonly boxRing: Float64Array;
  private minHead = 0;
  private minTail = 0;
  private minCount = 0;
  private sampleIndex = 0;
  private envelope = 1;
  private boxIndex = 0;
  private boxSum: number;
  private channelDelays: Float32Array[] = [];
  private sampleScratch = new Float32Array(0);
  private delayWriteIndex = 0;

  constructor(sampleRate = LIMITER_DEFAULT_SAMPLE_RATE, options: LookaheadLimiterOptions = {}) {
    const rate = Number.isFinite(sampleRate) && sampleRate > 0
      ? sampleRate
      : LIMITER_DEFAULT_SAMPLE_RATE;
    const ceiling = options.ceiling ?? LIMITER_CEILING;
    const lookaheadSeconds = options.lookaheadSeconds ?? LIMITER_LOOKAHEAD_SECONDS;
    const releaseSeconds = options.releaseSeconds ?? LIMITER_RELEASE_SECONDS;

    this.sampleRate = rate;
    this.ceiling = Number.isFinite(ceiling) && ceiling > 0 && ceiling <= 1
      ? ceiling
      : LIMITER_CEILING;
    this.lookaheadSamples = Math.max(1, Math.round(rate * lookaheadSeconds));
    const release = Number.isFinite(releaseSeconds) && releaseSeconds > 0
      ? releaseSeconds
      : LIMITER_RELEASE_SECONDS;
    this.releaseCoefficient = Math.exp(-1 / (release * rate));
    this.minCapacity = this.lookaheadSamples + 2;
    this.minValues = new Float64Array(this.minCapacity);
    this.minIndices = new Float64Array(this.minCapacity);
    this.boxRing = new Float64Array(this.lookaheadSamples);
    this.boxRing.fill(1);
    this.boxSum = this.lookaheadSamples;
  }

  reset(): void {
    this.minHead = 0;
    this.minTail = 0;
    this.minCount = 0;
    this.sampleIndex = 0;
    this.envelope = 1;
    this.boxRing.fill(1);
    this.boxIndex = 0;
    this.boxSum = this.lookaheadSamples;
    this.delayWriteIndex = 0;
    for (const delay of this.channelDelays) {
      delay.fill(0);
    }
  }

  /**
   * Processes one render quantum (or any block) in place into outputChannels.
   * Empty inputs, zero-length channels and mono-to-stereo layouts are safe:
   * empty input still advances the delay line with implicit zeros so a
   * lookahead tail drains cleanly instead of freezing stale samples, and never
   * throws or emits NaN.
   */
  process(
    inputChannels: readonly (Float32Array | null | undefined)[] = [],
    outputChannels: readonly (Float32Array | null | undefined)[] = [],
  ): void {
    if (!outputChannels || outputChannels.length === 0) return;

    let outputFrameCount = 0;
    for (let index = 0; index < outputChannels.length; index += 1) {
      const channel = outputChannels[index];
      if (channel && channel.length > outputFrameCount) outputFrameCount = channel.length;
    }
    if (outputFrameCount === 0) return;

    let inputFrameCount = 0;
    for (let index = 0; index < inputChannels.length; index += 1) {
      const channel = inputChannels[index];
      if (channel && channel.length > inputFrameCount) inputFrameCount = channel.length;
    }

    // With no input frames the limiter still processes implicit silence for
    // the output block, draining the lookahead delay line and releasing gain.
    const frameCount = inputFrameCount > 0 ? Math.min(outputFrameCount, inputFrameCount) : outputFrameCount;
    const inputChannelCount = inputChannels.length;
    const outputChannelCount = outputChannels.length;
    const channelCount = Math.max(inputChannelCount, outputChannelCount);
    this.ensureChannelState(channelCount);

    let primaryInput: Float32Array | null = null;
    for (let index = 0; index < inputChannelCount; index += 1) {
      const channel = inputChannels[index];
      if (channel && channel.length > 0) {
        primaryInput = channel;
        break;
      }
    }
    const lookahead = this.lookaheadSamples;
    const minCapacity = this.minCapacity;
    const sampleScratch = this.sampleScratch;
    let frameIndex = this.sampleIndex;

    for (let frame = 0; frame < frameCount; frame += 1, frameIndex += 1) {
      let peak = 0;
      for (let channelIndex = 0; channelIndex < channelCount; channelIndex += 1) {
        let sample = 0;
        if (channelIndex < inputChannelCount) {
          const channel = inputChannels[channelIndex];
          if (channel && frame < channel.length) {
            const value = channel[frame];
            if (Number.isFinite(value)) sample = value;
          }
        } else if (primaryInput && frame < primaryInput.length) {
          const value = primaryInput[frame];
          if (Number.isFinite(value)) sample = value;
        }
        sampleScratch[channelIndex] = sample;
        const magnitude = sample < 0 ? -sample : sample;
        if (magnitude > peak) peak = magnitude;
      }

      const target = peak > this.ceiling ? this.ceiling / peak : 1;
      const windowStart = frameIndex - lookahead;
      while (this.minCount > 0 && this.minIndices[this.minHead] < windowStart) {
        this.minHead = (this.minHead + 1) % minCapacity;
        this.minCount -= 1;
      }
      while (this.minCount > 0) {
        const back = (this.minTail - 1 + minCapacity) % minCapacity;
        if (this.minValues[back] > target) {
          this.minTail = back;
          this.minCount -= 1;
        } else {
          break;
        }
      }
      this.minValues[this.minTail] = target;
      this.minIndices[this.minTail] = frameIndex;
      this.minTail = (this.minTail + 1) % minCapacity;
      this.minCount += 1;
      const held = this.minValues[this.minHead];

      if (held < this.envelope) {
        this.envelope = held;
      } else {
        this.envelope = held + (this.envelope - held) * this.releaseCoefficient;
      }

      const boxIndex = this.boxIndex;
      this.boxSum += this.envelope - this.boxRing[boxIndex];
      this.boxRing[boxIndex] = this.envelope;
      this.boxIndex = boxIndex + 1 >= lookahead ? 0 : boxIndex + 1;
      let gain = this.boxSum / lookahead;
      if (!(gain > 0)) gain = 0;
      else if (gain > 1) gain = 1;

      const writeIndex = this.delayWriteIndex;
      for (let channelIndex = 0; channelIndex < channelCount; channelIndex += 1) {
        const delay = this.channelDelays[channelIndex];
        const delayed = delay[writeIndex];
        delay[writeIndex] = sampleScratch[channelIndex];
        if (channelIndex < outputChannelCount) {
          const output = outputChannels[channelIndex];
          if (output && frame < output.length) {
            let value = delayed * gain;
            if (value > this.ceiling) value = this.ceiling;
            else if (value < -this.ceiling) value = -this.ceiling;
            output[frame] = value;
          }
        }
      }
      this.delayWriteIndex = writeIndex + 1 >= lookahead ? 0 : writeIndex + 1;
    }

    this.sampleIndex = frameIndex;
    for (let index = 0; index < outputChannelCount; index += 1) {
      const channel = outputChannels[index];
      if (channel && channel.length > frameCount) channel.fill(0, frameCount);
    }
  }

  private ensureChannelState(channelCount: number): void {
    while (this.channelDelays.length < channelCount) {
      this.channelDelays.push(new Float32Array(this.lookaheadSamples));
    }
    if (this.sampleScratch.length < channelCount) {
      this.sampleScratch = new Float32Array(channelCount);
    }
  }
}

type ProcessorBaseConstructor = new () => {
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
};

interface WorkletGlobalScope {
  AudioWorkletProcessor?: unknown;
  registerProcessor?: (name: string, processorConstructor: ProcessorBaseConstructor) => void;
  sampleRate?: number;
}

const workletScope = globalThis as unknown as WorkletGlobalScope;
const ProcessorBase: ProcessorBaseConstructor =
  typeof workletScope.AudioWorkletProcessor === "function"
    ? (workletScope.AudioWorkletProcessor as ProcessorBaseConstructor)
    : class {
        process(_inputs: Float32Array[][], _outputs: Float32Array[][]): boolean {
          return true;
        }
      };

export class PharosLookaheadLimiterProcessor extends ProcessorBase {
  private readonly limiter: LookaheadLimiter;
  /** Samples left to drain from the lookahead delay line after upstream input stops. */
  private drainRemaining = 0;

  constructor() {
    super();
    const rate = typeof workletScope.sampleRate === "number" && workletScope.sampleRate > 0
      ? workletScope.sampleRate
      : LIMITER_DEFAULT_SAMPLE_RATE;
    this.limiter = new LookaheadLimiter(rate);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs?.[0];
    const output = outputs?.[0];
    if (!output || output.length === 0) return true;

    let hasOutput = false;
    let outputFrameCount = 0;
    for (let index = 0; index < output.length; index += 1) {
      const channel = output[index];
      if (channel && channel.length > 0) {
        hasOutput = true;
        if (channel.length > outputFrameCount) outputFrameCount = channel.length;
      }
    }
    if (!hasOutput) return true;

    let hasInput = false;
    if (input && input.length > 0) {
      for (let index = 0; index < input.length; index += 1) {
        const channel = input[index];
        if (channel && channel.length > 0) {
          hasInput = true;
          break;
        }
      }
    }

    if (!hasInput) {
      if (this.drainRemaining > 0) {
        // Feed implicit zeros through the limiter so the 2.5 ms lookahead tail
        // leaves the delay line while the envelope releases smoothly.
        this.limiter.process([], output);
        this.drainRemaining -= outputFrameCount;
        if (this.drainRemaining < 0) this.drainRemaining = 0;
      } else {
        for (let index = 0; index < output.length; index += 1) {
          const channel = output[index];
          if (channel && channel.length > 0) channel.fill(0);
        }
      }
      return true;
    }

    this.limiter.process(input, output);
    this.drainRemaining = this.limiter.lookaheadSamples;
    return true;
  }
}

if (
  typeof workletScope.AudioWorkletProcessor === "function"
  && typeof workletScope.registerProcessor === "function"
) {
  workletScope.registerProcessor(LIMITER_PROCESSOR_NAME, PharosLookaheadLimiterProcessor);
}
