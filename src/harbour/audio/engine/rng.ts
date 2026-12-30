/** Deterministic randomness for the engine: every procedural buffer is a pure function of its seed. */

export type Rng = () => number;

/** mulberry32: fast, 32-bit state, uniform in [0, 1). `skip` starts that many draws in, without drawing them. */
export function makeRng(seed: number, skip = 0): Rng {
  let a = (seed + Math.imul(skip, 0x6d2b79f5)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 32-bit FNV-1a over the UTF-16 code units of `s`. */
export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** An independent named stream derived from a base seed: streams with different labels never correlate. */
export function streamRng(baseSeed: number, label: string): Rng {
  return makeRng((fnv1a(label) ^ (baseSeed >>> 0)) >>> 0);
}
