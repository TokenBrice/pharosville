import { describe, expect, it } from "vitest";
import { CLIP_RATE, SYNTHS, renderNow, type ClipKind } from "./dsp";
import { CUE_GAIN, FAR_GAIN, kindGain, PASS_GAIN } from "./ambience";

const render = (kind: ClipKind, seed: number, sr = CLIP_RATE[kind]) => renderNow(SYNTHS[kind](seed, sr));

/** Mono view of a clip: its DC, loudest 50 ms RMS, its peak, and the RMS of its last tenth (the decay). */
function shape(kind: ClipKind, seed: number, sr = CLIP_RATE[kind]) {
  const c = render(kind, seed, sr), n = c.L.length, W = Math.floor(0.05 * sr);
  let sum = 0, loud = 0, tail = 0, peak = 0;
  for (let i = 0; i < n; i++) { const m = (c.L[i]! + c.R[i]!) / 2; sum += m; peak = Math.max(peak, Math.abs(m)); }
  for (let i = 0; i + W <= n; i += W >> 1) {
    let q = 0;
    for (let j = i; j < i + W; j++) q += ((c.L[j]! + c.R[j]!) / 2) ** 2;
    loud = Math.max(loud, Math.sqrt(q / W));
  }
  const t0 = Math.floor(n * 0.9);
  for (let i = t0; i < n; i++) tail += ((c.L[i]! + c.R[i]!) / 2) ** 2;
  return { dc: Math.abs(sum / n), loud, peak, tail: Math.sqrt(tail / (n - t0)), seconds: n / sr };
}

describe("harbour sound DSP: the 23 purified kinds", () => {
  /** Energy above ~1.5 kHz (first difference ≈ a highpass) vs total, over [a, b) seconds. */
  function brightness(x: Float32Array, sr: number, a: number, b: number) {
    let hi = 0, all = 0;
    for (let i = Math.max(1, Math.floor(a * sr)); i < Math.min(x.length, b * sr); i++) { const d = x[i]! - x[i - 1]!; hi += d * d; all += x[i]! ** 2; }
    return hi / (all + 1e-12);
  }

  it("keeps the pine rustle soft and dark across seeds", () => {
    expect(kindGain("rustle")).toBe(0.05);
    for (const seed of [1, 9, 150]) {
      const { L, sr } = render("rustle", seed);
      expect(brightness(L, sr, 0, L.length / sr)).toBeLessThan(0.35);
      expect(L[0]).toBe(0);
      expect(L[L.length - 1]).toBe(0);
    }
  });

  it("near thunder tears first (bright, its first 0.4 s), then rolls dark; far thunder is only the low roll", () => {
    for (const seed of [11, 3, 5]) {
      const sr = 20000, near = renderNow(SYNTHS.thunder(seed, sr)), far = renderNow(SYNTHS.rumble(seed + 1, sr));
      const crack = brightness(near.L, sr, 0, 0.4);
      // the crack is ≥ 10× brighter than its own roll from 1.5 s to the end (measured ~75×)
      expect(crack).toBeGreaterThan(10 * brightness(near.L, sr, 1.5, near.L.length / sr));
      // and ≥ 10× brighter than the whole far roll (measured ≥ 240×)
      expect(brightness(far.L, sr, 0, far.L.length / sr)).toBeLessThan(crack / 10);
    }
  });

  it("the fire's crackle stream holds its power through a join where the fade-out begins", () => {
    const sr = CLIP_RATE.crackle, fade = Math.floor(0.35 * sr), mid = Math.round(0.1 * sr);
    const clips = [11, 22, 33, 44, 55, 66].map((seed) => renderNow(SYNTHS.crackle(seed, sr)));
    const power = (c: { L: Float32Array }, i0: number, i1: number) => { let s = 0; for (let i = i0; i < i1; i++) s += c.L[i]! ** 2; return s / (i1 - i0); };
    let join = 0, inner = 0;
    for (let k = 1; k < clips.length; k++) {
      const a = clips[k - 1]!, b = clips[k]!, n = a.L.length;
      let s = 0;
      for (let i = fade / 2 - mid; i < fade / 2 + mid; i++) s += (a.L[n - fade + i]! + b.L[i]!) ** 2;
      join += s / (2 * mid);
      inner += (power(a, fade, n - fade) + power(b, fade, b.L.length - fade)) / 2;
    }
    expect(Math.abs(10 * Math.log10(join / inner))).toBeLessThan(1.5);
  });
});

describe("harbour sound: the cue levels the ambience plays them at", () => {
  it.each(["unroll", "latch", "flick"] as const)("%s: tiny, short, and under −24 dBFS on the UI bus", (kind) => {
    for (const seed of [1, 2, 3]) {
      const s = shape(kind, seed);
      expect(s.seconds).toBeLessThan(0.2);
      expect(s.peak * CUE_GAIN).toBeLessThan(10 ** (-24 / 20));
    }
  });

  it("the council's one-shot levels: the shore, the laps, the reef and the crackle sit back in the beds", () => {
    expect([kindGain("shore"), kindGain("lap"), kindGain("reef"), kindGain("crackle")]).toEqual([0.12, 0.25, 0.12, 0.22]);
  });

  it("a titan's conch (loudest call, level 0.85) sits under the bell buoy's ordinary strike", () => {
    const loudest = (k: ClipKind) => Math.max(...[1, 2, 3].map((s) => shape(k, s).loud));
    expect(loudest("conch") * FAR_GAIN * 0.85).toBeLessThan(loudest("bell") * 0.11);
  });

  it("a hull passing close (level 1) is quieter than a lap against the quay beside you", () => {
    const loud = (k: ClipKind) => Math.max(...[1, 2, 3, 4].map((s) => shape(k, s).loud));
    const lap = loud("lap") * kindGain("lap") * 0.75;   // the lap's gain × a middling lap
    expect(loud("swish") * PASS_GAIN).toBeLessThan(0.7 * lap);
    expect(loud("flap") * PASS_GAIN * 0.6).toBeLessThan(0.7 * lap);
  });

  it.each(["mallet", "press", "halyard"] as const)("%s: no DC, decays to silence", (kind) => {
    for (const seed of [1, 2, 3]) {
      const s = shape(kind, seed);
      expect(s.dc).toBeLessThan(1e-3);
      expect(s.tail).toBeLessThan(0.1 * s.loud);
    }
  });
});
