import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allFinite } from "../__fixtures__/pcm";
import {
  LIMITER_CEILING,
  LIMITER_CEILING_DB,
  LIMITER_LOOKAHEAD_SECONDS,
  LIMITER_PROCESSOR_NAME,
  LIMITER_RELEASE_SECONDS,
  LookaheadLimiter,
  PharosLookaheadLimiterProcessor,
} from "./audio-limiter.worklet";

const SAMPLE_RATE = 48_000;

function runBlocks(
  limiter: LookaheadLimiter,
  input: Float32Array[],
  blockSize = 128,
): Float32Array[] {
  const frameCount = input[0]?.length ?? 0;
  const output = input.map(() => new Float32Array(frameCount));
  for (let offset = 0; offset < frameCount; offset += blockSize) {
    const frames = Math.min(blockSize, frameCount - offset);
    limiter.process(
      input.map((channel) => channel.subarray(offset, offset + frames)),
      output.map((channel) => channel.subarray(offset, offset + frames)),
    );
  }
  return output;
}

function peakOf(channels: Float32Array[]): number {
  let peak = 0;
  for (const channel of channels) {
    for (const value of channel) {
      const magnitude = Math.abs(value);
      if (magnitude > peak) peak = magnitude;
    }
  }
  return peak;
}

describe("pharos lookahead limiter DSP", () => {
  it("uses the specified ceiling, lookahead and release constants", () => {
    expect(LIMITER_PROCESSOR_NAME).toBe("pharos-lookahead-limiter");
    expect(LIMITER_CEILING_DB).toBe(-1.5);
    expect(LIMITER_CEILING).toBeCloseTo(10 ** (-1.5 / 20), 12);
    expect(LIMITER_LOOKAHEAD_SECONDS).toBe(0.0025);
    expect(LIMITER_RELEASE_SECONDS).toBe(0.12);
    for (const sampleRate of [44_100, 48_000, 96_000]) {
      const limiter = new LookaheadLimiter(sampleRate);
      expect(limiter.lookaheadSamples).toBe(Math.max(1, Math.round(sampleRate * 0.0025)));
    }
  });

  it("keeps hot +6 dBFS transients at or below -1.5 dBFS with stereo-linked gain", () => {
    const frameCount = 4_800;
    const left = new Float32Array(frameCount);
    const right = new Float32Array(frameCount);
    for (let frame = 0; frame < frameCount; frame += 1) {
      left[frame] = 0.25 * Math.sin((2 * Math.PI * 440 * frame) / SAMPLE_RATE);
      right[frame] = 0.25 * Math.sin((2 * Math.PI * 330 * frame) / SAMPLE_RATE);
    }
    // +6.02 dBFS pulses appear on alternating channels.
    for (let frame = 600; frame < 660; frame += 1) left[frame] = 2;
    for (let frame = 2_100; frame < 2_160; frame += 1) right[frame] = -2;

    const limiter = new LookaheadLimiter(SAMPLE_RATE);
    const output = runBlocks(limiter, [left, right]);
    const peak = peakOf(output);
    const peakDb = 20 * Math.log10(peak);

    expect(Number.isFinite(peak)).toBe(true);
    expect(peak).toBeGreaterThan(0.5);
    expect(peak).toBeLessThanOrEqual(LIMITER_CEILING + 1e-6);
    expect(peakDb).toBeLessThanOrEqual(-1.5 + 1e-4);
    for (let c = 0; c < output.length; c += 1) {
      expect(allFinite(output[c]), `ch ${c}`).toBe(true);
    }

    // The quiet right channel is pulled down with the hot left transient:
    // one linked gain across both channels, not independent per-channel limiting.
    const linkedStart = 600 + limiter.lookaheadSamples + 16;
    let rightPeakDuringLeftPulse = 0;
    for (let frame = linkedStart; frame < linkedStart + 40; frame += 1) {
      rightPeakDuringLeftPulse = Math.max(rightPeakDuringLeftPulse, Math.abs(output[1][frame]));
    }
    expect(rightPeakDuringLeftPulse).toBeLessThan(0.15);
  });

  it("is unity gain on quiet signals at or below -6 dBFS", () => {
    const frameCount = 4_800;
    const left = new Float32Array(frameCount);
    const right = new Float32Array(frameCount);
    for (let frame = 0; frame < frameCount; frame += 1) {
      left[frame] = 0.5 * Math.sin((2 * Math.PI * 440 * frame) / SAMPLE_RATE);
      right[frame] = 0.45 * Math.sin((2 * Math.PI * 660 * frame) / SAMPLE_RATE);
    }
    const limiter = new LookaheadLimiter(SAMPLE_RATE);
    const output = runBlocks(limiter, [left, right]);
    const delay = limiter.lookaheadSamples;

    let preDelayNonZeroL = 0, preDelayNonZeroR = 0;
    for (let frame = 0; frame < delay; frame += 1) {
      if (output[0][frame] !== 0) preDelayNonZeroL += 1;
      if (output[1][frame] !== 0) preDelayNonZeroR += 1;
    }
    expect(preDelayNonZeroL).toBe(0);
    expect(preDelayNonZeroR).toBe(0);
    let maxErrL = 0, maxErrR = 0;
    for (let frame = delay; frame < frameCount; frame += 1) {
      const errL = Math.abs(output[0][frame] - left[frame - delay]);
      const errR = Math.abs(output[1][frame] - right[frame - delay]);
      if (errL > maxErrL || !Number.isFinite(errL)) maxErrL = errL;
      if (errR > maxErrR || !Number.isFinite(errR)) maxErrR = errR;
    }
    expect(maxErrL).toBeLessThan(1e-6);
    expect(maxErrR).toBeLessThan(1e-6);
  });

  it("produces smooth gain transitions without NaN or clicks", () => {
    const frameCount = SAMPLE_RATE / 4;
    const left = new Float32Array(frameCount);
    const right = new Float32Array(frameCount);
    for (let frame = 0; frame < frameCount; frame += 1) {
      const wave = 2 * Math.sin((2 * Math.PI * 440 * frame) / SAMPLE_RATE);
      left[frame] = wave;
      right[frame] = wave;
    }
    const limiter = new LookaheadLimiter(SAMPLE_RATE);
    const output = runBlocks(limiter, [left, right]);
    const peak = peakOf(output);

    expect(Number.isFinite(peak)).toBe(true);
    expect(peak).toBeLessThanOrEqual(LIMITER_CEILING + 1e-6);
    for (let channelIndex = 0; channelIndex < output.length; channelIndex += 1) {
      const channel = output[channelIndex];
      let nonFinite = Number.isFinite(channel[0]) ? 0 : 1;
      let maxStep = 0;
      for (let frame = 1; frame < channel.length; frame += 1) {
        if (!Number.isFinite(channel[frame])) nonFinite += 1;
        const step = Math.abs(channel[frame] - channel[frame - 1]);
        if (step > maxStep) maxStep = step;
      }
      expect(nonFinite, `ch ${channelIndex}`).toBe(0);
      expect(maxStep, `ch ${channelIndex}`).toBeLessThan(0.15);
    }
  });

  it("handles empty, zero-length and mono inputs safely", () => {
    const limiter = new LookaheadLimiter(SAMPLE_RATE);
    expect(() => limiter.process([], [])).not.toThrow();
    expect(() => limiter.process([new Float32Array(0)], [new Float32Array(0)])).not.toThrow();

    const emptyOut = [new Float32Array(128), new Float32Array(128)];
    expect(() => limiter.process([], emptyOut)).not.toThrow();
    expect(peakOf(emptyOut)).toBe(0);
    expect(emptyOut.every((channel) => channel.every((value) => value === 0))).toBe(true);

    const zeroLengthInput = [new Float32Array(0)];
    expect(() => limiter.process(zeroLengthInput, emptyOut)).not.toThrow();
    expect(emptyOut.every((channel) => channel.every((value) => value === 0))).toBe(true);

    const mono = new Float32Array(256);
    mono.fill(2);
    const stereoOut = [new Float32Array(256), new Float32Array(256)];
    expect(() => limiter.process([mono], stereoOut)).not.toThrow();
    const monoPeak = peakOf(stereoOut);
    expect(Number.isFinite(monoPeak)).toBe(true);
    expect(monoPeak).toBeLessThanOrEqual(LIMITER_CEILING + 1e-6);
    for (let c = 0; c < stereoOut.length; c += 1) {
      expect(allFinite(stereoOut[c]), `mono ch ${c}`).toBe(true);
    }

    const processor = new PharosLookaheadLimiterProcessor();
    expect(processor.process([], [])).toBe(true);
    const processorOut = [new Float32Array(128).fill(1), new Float32Array(128).fill(1)];
    expect(processor.process([], [processorOut])).toBe(true);
    expect(processorOut.every((channel) => channel.every((value) => value === 0))).toBe(true);
    expect(processor.process([[new Float32Array(0)]], [processorOut])).toBe(true);
    expect(processorOut.every((channel) => channel.every((value) => value === 0))).toBe(true);
    expect(processor.process([[new Float32Array(128).fill(2)]], [processorOut])).toBe(true);
    expect(peakOf(processorOut)).toBeLessThanOrEqual(LIMITER_CEILING + 1e-6);
  });

  it("releases gain during a one-second input disconnect after a hot block", () => {
    const processor = new PharosLookaheadLimiterProcessor();
    const block = new Float32Array(128);
    const out = [[block]];
    processor.process([[new Float32Array(128).fill(2)]], out);
    for (let i = 0; i < SAMPLE_RATE; i += block.length) processor.process([[]], out);
    processor.process([[new Float32Array(128).fill(0.25)]], out);
    const first = block[Math.round(SAMPLE_RATE * LIMITER_LOOKAHEAD_SECONDS)]!;
    expect(Math.abs(20 * Math.log10(first / 0.25))).toBeLessThan(0.05);
  });

  it("drains the 2.5 ms lookahead tail on an empty block and emits no stale samples on the next block", () => {
    const lookahead = Math.max(1, Math.round(SAMPLE_RATE * LIMITER_LOOKAHEAD_SECONDS));
    const block = 128;
    const processor = new PharosLookaheadLimiterProcessor();
    const hot = [new Float32Array(block).fill(0.5), new Float32Array(block).fill(0.5)];
    const firstOut = [new Float32Array(block), new Float32Array(block)];
    expect(processor.process([hot], [firstOut])).toBe(true);
    expect(firstOut[0][0]).toBe(0);
    expect(firstOut[0][lookahead - 1]).toBe(0);
    expect(firstOut[0][lookahead]).toBeCloseTo(0.5, 6);
    expect(firstOut[0][block - 1]).toBeCloseTo(0.5, 6);

    // input -> empty: the delayed lookahead tail leaves the delay line now
    const drainOut = [new Float32Array(block), new Float32Array(block)];
    expect(processor.process([], [drainOut])).toBe(true);
    expect(drainOut[0][0]).toBeCloseTo(0.5, 6);
    expect(drainOut[0][lookahead - 1]).toBeCloseTo(0.5, 6);
    expect(drainOut[0][lookahead]).toBe(0);
    expect(drainOut[0][block - 1]).toBe(0);
    expect(drainOut[1][0]).toBeCloseTo(0.5, 6);
    expect(drainOut[1][lookahead]).toBe(0);

    // empty -> input: the next non-empty block starts with zeros, never stale samples
    const fresh = [new Float32Array(block).fill(0.25), new Float32Array(block).fill(0.25)];
    const nextOut = [new Float32Array(block), new Float32Array(block)];
    expect(processor.process([fresh], [nextOut])).toBe(true);
    for (let frame = 0; frame < lookahead; frame += 1) {
      expect(nextOut[0][frame]).toBe(0);
      expect(nextOut[1][frame]).toBe(0);
    }
    expect(nextOut[0][lookahead]).toBeCloseTo(0.25, 6);
    expect(nextOut[0][block - 1]).toBeCloseTo(0.25, 6);

    // the pure DSP process() also treats empty input as implicit zero frames
    const limiter = new LookaheadLimiter(SAMPLE_RATE);
    const input = new Float32Array(block).fill(0.5);
    const out = new Float32Array(block);
    limiter.process([input], [out]);
    const tail = new Float32Array(block);
    limiter.process([], [tail]);
    expect(tail[0]).toBeCloseTo(0.5, 6);
    expect(tail[lookahead - 1]).toBeCloseTo(0.5, 6);
    expect(tail[lookahead]).toBe(0);
  });
});

describe("audio limiter worklet CSP source contract", () => {
  it("has no external imports, import.meta, blob: or data: references", () => {
    const source = readFileSync(new URL("./audio-limiter.worklet.ts", import.meta.url), "utf8");
    expect(source).not.toContain("import.meta");
    expect(source).not.toContain("blob:");
    expect(source).not.toContain("data:");
    expect(source).not.toMatch(/^\s*import\b/m);
  });
});

describe("pharos lookahead limiter boundaries", () => {
  it.each([NaN, Infinity, -1, 0])("falls back to the specified lookahead for %s seconds and stays finite", (sec) => {
    const limiter = new LookaheadLimiter(SAMPLE_RATE, { lookaheadSeconds: sec } as never);
    expect(limiter.lookaheadSamples).toBeGreaterThan(0);
    expect(limiter.lookaheadSamples).toBeLessThanOrEqual(Math.round(SAMPLE_RATE * LIMITER_LOOKAHEAD_SECONDS));
    const out = runBlocks(limiter, [new Float32Array(1024).fill(2), new Float32Array(1024).fill(2)]);
    expect(allFinite(out[0]!)).toBe(true);
    expect(peakOf(out)).toBeLessThanOrEqual(LIMITER_CEILING + 1e-6);
  });
});
