import { describe, expect, it, vi } from "vitest";
import {
  buildNoisePoolSync, fillNoise, NOISE_POOL_BYTES, NOISE_RMS, NOISE_SEAM_SEC, NOISE_SLICE, NOISE_SPECS, synthNoiseLoop,
} from "./noise";

function buffer(channels: number, length: number, sr: number): AudioBuffer {
  const data = Array.from({ length: channels }, () => new Float32Array(length));
  return {
    length, sampleRate: sr, numberOfChannels: channels, duration: length / sr,
    getChannelData: (ch: number) => data[ch]!,
    copyToChannel: vi.fn((pcm: Float32Array, ch: number, offset = 0) => data[ch]!.set(pcm, offset)),
  } as unknown as AudioBuffer;
}

function fakeContext(): BaseAudioContext {
  return { createBuffer: (ch: number, len: number, sr: number) => buffer(ch, len, sr) } as unknown as BaseAudioContext;
}

const run = <T>(g: Generator<void, T>): { value: T; yields: number } => {
  let yields = 0;
  for (;;) { const s = g.next(); if (s.done) return { value: s.value, yields }; yields++; }
};

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

describe("the noise pool (one generator for every bed)", () => {
  it("loops are co-prime in tenths of a second, at legal rates, ≤ 2.6 MiB in all", () => {
    const tenths = NOISE_SPECS.map((s) => Math.round(s.seconds * 10));
    for (let i = 0; i < tenths.length; i++) for (let j = i + 1; j < tenths.length; j++) expect(gcd(tenths[i]!, tenths[j]!)).toBe(1);
    for (const s of NOISE_SPECS) expect(s.sampleRate).toBeGreaterThanOrEqual(8000);
    expect(NOISE_POOL_BYTES).toBeLessThanOrEqual(2.6 * 1024 * 1024);
    const pool = buildNoisePoolSync(fakeContext(), 7);
    expect(pool.bytes).toBe(NOISE_POOL_BYTES);
    pool.dispose();
    expect(pool.bytes).toBe(0);
  });

  it.each(NOISE_SPECS.map((s) => [s.kind, s] as const))("%s: normalised, and its wrap is as smooth as its interior (50 ms seam)", (_kind, spec) => {
    const { value: x, yields } = run(synthNoiseLoop(spec, 11));
    expect(yields).toBeGreaterThan(x.length / NOISE_SLICE - 1);
    let ss = 0;
    for (const v of x) ss += v * v;
    expect(Math.sqrt(ss / x.length)).toBeCloseTo(NOISE_RMS, 4);
    // the step across the wrap is a typical step of the interior (no click, no DC jump)
    const steps: number[] = [];
    for (let i = 1; i < x.length; i++) steps.push(Math.abs(x[i]! - x[i - 1]!));
    steps.sort((a, b) => a - b);
    const p999 = steps[Math.floor(steps.length * 0.999)]!;
    expect(Math.abs(x[0]! - x[x.length - 1]!)).toBeLessThan(p999);
    // and the seam's 50 ms stays near the interior's power (an equal-power crossfade; brown noise wanders, so ±6 dB)
    const seam = Math.round(NOISE_SEAM_SEC * spec.sampleRate);
    let head = 0;
    for (let i = 0; i < seam; i++) head += x[i]! ** 2;
    expect(10 * Math.log10(head / seam / NOISE_RMS ** 2)).toBeGreaterThan(-6);
    expect(10 * Math.log10(head / seam / NOISE_RMS ** 2)).toBeLessThan(6);
  });

  it("is deterministic per seed", () => {
    const spec = NOISE_SPECS[0]!;
    expect(run(synthNoiseLoop(spec, 3)).value).toEqual(run(synthNoiseLoop(spec, 3)).value);
    expect(run(synthNoiseLoop(spec, 3)).value).not.toEqual(run(synthNoiseLoop(spec, 4)).value);
  });
});

describe("fillNoise: an AudioBuffer from the same generator", () => {
  it.each(["pink", "brown"] as const)("fills %s noise per channel in bounded slices, each channel its own stream", (colour) => {
    const sr = 12000, n = Math.round(sr * 3.1), buf = buffer(2, n, sr);
    const { yields } = run(fillNoise(buf, colour, 7));
    expect(yields).toBeGreaterThan(2 * Math.floor(n / NOISE_SLICE));
    expect(vi.mocked(buf.copyToChannel).mock.calls.every(([pcm]) => pcm.length <= NOISE_SLICE)).toBe(true);
    const [l, r] = [buf.getChannelData(0), buf.getChannelData(1)];
    let ll = 0, rr = 0, lr = 0;
    for (let i = 0; i < n; i++) { ll += l[i]! ** 2; rr += r[i]! ** 2; lr += l[i]! * r[i]!; }
    expect(Math.sqrt(ll / n)).toBeCloseTo(NOISE_RMS, 4);
    expect(Math.sqrt(rr / n)).toBeCloseTo(NOISE_RMS, 4);
    expect(Math.abs(lr / Math.sqrt(ll * rr))).toBeLessThan(0.2);
    const again = buffer(2, n, sr);
    run(fillNoise(again, colour, 7));
    expect(again.getChannelData(0)).toEqual(l);
  });
});
