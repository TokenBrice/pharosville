/**
 * The music's harmonic clock: a fixed 3-limit just-intonation lattice on D, four diurnal/seasonal modes over
 * it, and a slow rotation of the admissible final.
 *
 * PURE: no Web Audio, no DOM. The Node score simulation and the browser share this file.
 *
 * The lattice is D3 · 3^a · 2^b (D3 = 146.83 Hz). Pitch classes are counted in semitones ABOVE D ("rel"):
 * rel 3 (F) and rel 4 (F♯) are never part of an everyday scale; nor are rel 6 (G♯) and rel 11 (C♯). The only
 * F♯ the harbour ever sounds is ONE_THIRD_HZ, the just 5:4 recovery harmonic, which lives outside this lattice.
 *
 * Nothing is ever transposed: the modes rotate the admissible FINAL (the note phrases come home to) over the
 * fixed D set, and only to a final f whose f+3 and f+4 are absent from the scale (no third above the final).
 */

import { streamRng, type Rng } from "../engine/rng";

export const D3_HZ = 146.83;
export const D4_HZ = 293.66;
/** MIDI number of D3, the lattice's root. */
export const D_MIDI_ROOT = 50;
/** The One Third: the just major third over D4's fifth harmonic, 5 · D4 = 1468.3 Hz (F♯6). Recovery only. */
export const ONE_THIRD_HZ = 5 * D4_HZ;

/** Octave-reduced 3-limit ratio of each pitch class (semitones above D); `null` = banned from everyday music. */
export const LATTICE_RATIOS: readonly (number | null)[] = [
  1, // D
  256 / 243, // E♭ (3^-5 · 2^8)
  9 / 8, // E (3^2 · 2^-3)
  null, // F — never
  null, // F♯ — never (the One Third only)
  4 / 3, // G (3^-1 · 2^2)
  null, // G♯
  3 / 2, // A (3 · 2^-1)
  128 / 81, // B♭ (3^-4 · 2^7)
  27 / 16, // B (3^3 · 2^-4)
  16 / 9, // C (3^-2 · 2^4)
  null, // C♯
];

export type MoodId = "dawn" | "noon" | "dusk" | "winter";
export type FinalRel = 0 | 5 | 7;
export const MOODS: readonly MoodId[] = ["dawn", "noon", "dusk", "winter"];

/**
 * Each mood's five pitch classes, in semitones above D, ascending. D (0) and A (7) are in every one.
 *
 * Winter, [0, 1, 5, 7, 8] = D E♭ G A B♭, is Hirajoshi's pitch-class set as it sits on G (G A B♭ D E♭), heard
 * from D (the miyako-bushi "in" colour). Its finals are D and A, not G, so the mode stays unrooted rather than
 * reading as Hirajoshi's home key. Its cliché half-step falls E♭→D and B♭→A are avoided at every landing:
 * score-kit lifts such an approach one degree, so winter (and dusk, which shares E♭) comes home by a fourth or a
 * whole step instead.
 */
export const MODE_SCALES: Readonly<Record<MoodId, readonly number[]>> = {
  dawn: [0, 2, 5, 7, 9], // D E G A B
  noon: [0, 2, 5, 7, 10], // D E G A C
  dusk: [0, 1, 5, 7, 10], // D E♭ G A C
  winter: [0, 1, 5, 7, 8], // D E♭ G A B♭
};

/** The finals each mood may rest on (f such that f+3 and f+4 are absent from its scale). */
export const MODE_FINALS: Readonly<Record<MoodId, readonly FinalRel[]>> = {
  dawn: [0, 7],
  noon: [0, 5],
  dusk: [0, 5],
  winter: [0, 7],
};

/** Absolute MIDI pitch classes the everyday lattice can ever sound: C D E♭ E G A B♭ B (no F, F♯, G♯, C♯). */
export const ALLOWED_MIDI_PCS: readonly number[] = [0, 2, 3, 4, 7, 9, 10, 11];

/** Below G3 only D, G and A may sound, so no two low notes can ever sit a semitone apart. */
export const LOW_REGISTER_MIDI = 55;
export const LOW_SAFE_REL: readonly number[] = [0, 5, 7];

const mod12 = (n: number): number => ((n % 12) + 12) % 12;

/** Semitones above D of a MIDI note's pitch class. */
export function relOfMidi(midi: number): number {
  return mod12(Math.round(midi) - D_MIDI_ROOT);
}

/** True when the pitch class may sound in everyday music. */
export function isLatticeMidi(midi: number): boolean {
  return LATTICE_RATIOS[relOfMidi(midi)] !== null;
}

/** A MIDI note's just frequency on the D lattice. Throws on a banned pitch class (snap it first). */
export function midiToLatticeHz(midi: number): number {
  const m = Math.round(midi);
  const ratio = LATTICE_RATIOS[relOfMidi(m)];
  if (ratio === null || ratio === undefined) {
    throw new RangeError(`MIDI ${m} is off the 3-limit D lattice (pitch class banned); snapToScale it first`);
  }
  const octave = Math.floor((m - D_MIDI_ROOT) / 12);
  return D3_HZ * ratio * 2 ** octave;
}

/** Scale degree (any integer; `scale.length` degrees per octave, so degree 5 of a pentatonic = next octave). */
export function degreeToMidi(degree: number, scale: readonly number[], baseMidi = 62): number {
  const n = scale.length;
  const o = Math.floor(degree / n);
  const k = degree - o * n;
  return baseMidi + 12 * o + scale[k];
}

/** True when `m` sits a (compound) semitone from any note of `avoid`. */
function rubs(m: number, avoid: readonly number[]): boolean {
  for (const a of avoid) {
    const iv = mod12(m - a);
    if (iv === 1 || iv === 11) return true;
  }
  return false;
}

/**
 * Snap any MIDI note to the nearest pitch in `scale` (rel D) that the lattice allows, preferring candidates
 * that do not sit a semitone from a note of `avoid`. Ties resolve downward (a settling, not a reaching).
 */
export function snapToScale(midi: number, scale: readonly number[], avoid: readonly number[] = []): number {
  const m0 = Math.round(midi);
  let best = m0;
  let bestCost = Infinity;
  for (let d = -6; d <= 6; d++) {
    const m = m0 + d;
    const rel = relOfMidi(m);
    if (!scale.includes(rel) || LATTICE_RATIOS[rel] === null) continue;
    const cost = Math.abs(d) + (d > 0 ? 0.1 : 0) + (rubs(m, avoid) ? 100 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = m;
    }
  }
  return best;
}

/** The nearest MIDI note (to `midi`) whose pitch class is `rel` semitones above D; ties resolve downward. */
export function nearestRel(midi: number, rel: number): number {
  const m0 = Math.round(midi);
  const up = mod12(rel - relOfMidi(m0));
  return up <= 6 && up !== 6 ? m0 + up : m0 + up - 12;
}

/** f may be a final over `scale` when no third (f+3, f+4) sits above it. */
export function isAdmissibleFinal(f: number, scale: readonly number[]): boolean {
  return scale.includes(f) && !scale.includes(mod12(f + 3)) && !scale.includes(mod12(f + 4));
}

/**
 * The decorative mood: winter when the season says so, the grey dusk in fog or heavy rain or at night,
 * dawn in the morning (and spring forenoons), noon through the day. Seasons are [spring, summer, autumn, winter].
 */
export function selectMood(
  hour: number,
  seasons: readonly [number, number, number, number],
  fog: number,
  rain: number,
): MoodId {
  const [spring, summer, autumn, winter] = seasons;
  if (winter >= 0.5 && winter >= Math.max(spring, summer, autumn)) return "winter";
  if (fog >= 0.35 || rain >= 0.5) return "dusk";
  const h = ((hour % 24) + 24) % 24;
  if (h >= 19 || h < 4.5) return "dusk";
  if (h < 10.5) return "dawn";
  if (h < 17.5) return h < 13 && spring > summer + 0.25 ? "dawn" : "noon";
  return "dusk";
}

export type FramePhase = "jo" | "ha" | "kyu" | "ma" | "valley";

/** Everything another layer (ambience, cues, the air) needs to sound in tune with the music right now. */
export interface HarmonicFrame {
  t0: number;
  tonicMidiPc: 2;
  mood: MoodId;
  scale: readonly number[];
  finalRel: FinalRel;
  airMidis: readonly number[];
  chordTones: readonly number[];
  avoid: readonly number[];
  pulseSec: number | null;
  maUntil: number;
  phase: FramePhase;
  energy: number;
  darkness: number;
  tension: number;
  stale: boolean;
  movement: string | null;
}

/** Final rotation period: 15–25 min. */
export const FINAL_ROTATE_SEC: readonly [number, number] = [900, 1500];

/**
 * The slow harmonic state: the active scale (gliding one pitch class per phrase boundary toward the mood's
 * scale) and the admissible final (rotating every 15–25 min within the mood's finals).
 */
export class MusicClock {
  private readonly rng: Rng;
  private targetMood: MoodId;
  private active: number[];
  private final: FinalRel = 0;
  private rotateAt: number;

  constructor(seed: number, mood: MoodId = "dawn", startSec = 0) {
    this.rng = streamRng(seed, "music:clock");
    this.targetMood = mood;
    this.active = [...MODE_SCALES[mood]];
    this.rotateAt = startSec + this.rotatePeriod();
  }

  get mood(): MoodId {
    return this.targetMood;
  }

  get scale(): readonly number[] {
    return this.active;
  }

  get finalRel(): FinalRel {
    return this.final;
  }

  get nextRotationAt(): number {
    return this.rotateAt;
  }

  /** True while the active scale is still gliding toward the mood's scale. */
  get gliding(): boolean {
    const target = MODE_SCALES[this.targetMood];
    return this.active.length !== target.length || this.active.some((p) => !target.includes(p));
  }

  private rotatePeriod(): number {
    return FINAL_ROTATE_SEC[0] + this.rng() * (FINAL_ROTATE_SEC[1] - FINAL_ROTATE_SEC[0]);
  }

  /** Set the mood the scale glides toward (takes effect at phrase boundaries). */
  setMood(mood: MoodId): void {
    this.targetMood = mood;
  }

  /** Snap straight to a mood (session start / resume): no glide. */
  jumpTo(mood: MoodId, t: number): void {
    this.targetMood = mood;
    this.active = [...MODE_SCALES[mood]];
    if (!MODE_FINALS[mood].includes(this.final)) this.final = 0;
    this.rotateAt = t + this.rotatePeriod();
  }

  /**
   * A phrase boundary: move ONE pitch class toward the mood's scale (a swap to the nearest missing class, D and
   * A untouched), keep the final admissible, and rotate it when due.
   */
  phraseBoundary(t: number): void {
    const target = MODE_SCALES[this.targetMood];
    const extra = this.active.filter((p) => !target.includes(p) && p !== 0 && p !== 7);
    const missing = target.filter((p) => !this.active.includes(p));
    if (extra.length > 0 || missing.length > 0) {
      let out = extra.length > 0 ? extra[0] : null;
      let into = missing.length > 0 ? missing[0] : null;
      if (out !== null && into !== null) {
        let bestD = Infinity;
        for (const e of extra) {
          for (const m of missing) {
            const d = Math.abs(e - m);
            if (d < bestD) {
              bestD = d;
              out = e;
              into = m;
            }
          }
        }
      }
      const next = this.active.filter((p) => p !== out);
      if (into !== null) next.push(into);
      this.active = next.sort((a, b) => a - b);
    }

    const finals = MODE_FINALS[this.targetMood];
    if (!finals.includes(this.final) || !isAdmissibleFinal(this.final, this.active)) this.final = 0;
    if (t >= this.rotateAt) {
      const options = finals.filter((f) => f !== this.final && isAdmissibleFinal(f, this.active));
      if (options.length > 0) {
        this.final = options[Math.floor(this.rng() * options.length)];
        this.rotateAt = t + this.rotatePeriod();
      }
    }
  }

  /** Snap a MIDI note into the active scale (ambience-only cues use this too). */
  snap(midi: number, avoid: readonly number[] = []): number {
    return snapToScale(midi, this.active, avoid);
  }
}
