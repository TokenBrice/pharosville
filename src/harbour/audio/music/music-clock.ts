/**
 * Chapter keys and equal-tempered harmony for the score. The original D lattice, mood glide and rotating
 * finals remain available to layers without an active chapter. Pure, shared by the simulation and browser.
 */

import { streamRng, type Rng } from "../engine/rng";

export const D3_HZ = 146.83;
export const D4_HZ = 293.66;
/** MIDI number of D3, the lattice's root. */
export const D_MIDI_ROOT = 50;
/** The One Third: the just major third over D4's fifth harmonic, 5 · D4 = 1468.3 Hz (F♯6). Recovery only. */
export const ONE_THIRD_HZ = 5 * D4_HZ;

/** Octave-reduced 3-limit ratio of each pitch class (semitones above D); `null` = outside the legacy lattice. */
export const LATTICE_RATIOS: readonly (number | null)[] = [
  1, // D
  256 / 243, // E♭ (3^-5 · 2^8)
  9 / 8, // E (3^2 · 2^-3)
  null, // F
  null, // F♯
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

/** Below G3 melodic lines use only the tonic, fourth and fifth, so no two low notes can ever sit a semitone apart. */
export const LOW_REGISTER_MIDI = 55;
export const LOW_SAFE_REL: readonly number[] = [0, 5, 7];

const mod12 = (n: number): number => ((n % 12) + 12) % 12;

export type ChordQuality = "add9" | "maj7" | "maj9" | "m7" | "m9" | "m11" | "sus4" | "sus2" | "6" | "5" | "maj" | "min";

export interface ChordSpec {
  readonly symbol: string;
  readonly rootPc: number;
  readonly quality: ChordQuality;
  readonly pcs: readonly number[];
  readonly extensions?: readonly number[];
  readonly bassMidi?: number;
  readonly durationSec?: number;
}

export interface ActiveChord {
  readonly symbol: string;
  readonly rootPc: number;
  readonly quality: ChordQuality;
  readonly pcs: readonly number[];
  readonly bassMidi: number;
  readonly voicing: readonly number[];
  readonly inversion: number;
  readonly startedAt: number;
  readonly nextChordAt: number;
}

export interface ChapterKey {
  readonly id: string;
  readonly tonicMidiPc: number;
  readonly scale: readonly number[];
  readonly finalRel: FinalRel;
  readonly progressions: readonly (readonly ChordSpec[])[];
  readonly leadVoice: "bambooFlute" | "feltTine";
}

export const ALL_MIDI_PCS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const ROOT_PC = { C: 0, D: 2, Eb: 3, E: 4, F: 5, "F#": 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
const INTERVALS: Readonly<Record<ChordQuality, readonly number[]>> = {
  add9: [0, 4, 7, 14], maj7: [0, 4, 7, 11], maj9: [0, 4, 7, 11, 14],
  m7: [0, 3, 7, 10], m9: [0, 3, 7, 10, 14], m11: [0, 3, 7, 10, 14, 17],
  sus4: [0, 5, 7], sus2: [0, 2, 7], "6": [0, 4, 7, 9], "5": [0, 7],
  maj: [0, 4, 7], min: [0, 3, 7],
};

function chord(root: keyof typeof ROOT_PC, quality: ChordQuality): ChordSpec {
  const rootPc = ROOT_PC[root];
  const symbol = root + (quality === "maj" ? "" : quality === "min" ? "m" : quality);
  return { symbol, rootPc, quality, pcs: INTERVALS[quality].map((i) => mod12(rootPc + i)) };
}

/** A chord that keeps its own length (s): a long-held tonic or a brief passing colour (the director bounds it). */
const held = (c: ChordSpec, durationSec: number): ChordSpec => ({ ...c, durationSec });

const YO = [0, 2, 5, 7, 9] as const;
const MAJOR_PENT = [0, 2, 4, 7, 9] as const;

export const MOVEMENT_KEYS: Readonly<Record<string, ChapterKey>> = {
  "dawn-ink": {
    id: "dawn-ink", tonicMidiPc: 2, scale: YO, finalRel: 0, leadVoice: "bambooFlute",
    progressions: [
      [chord("D", "add9"), chord("B", "m7"), chord("G", "maj9"), chord("A", "sus4"), chord("A", "maj")],
      [chord("D", "maj9"), chord("G", "maj7"), chord("E", "m7"), chord("A", "sus4")],
      [held(chord("D", "add9"), 9.5), held(chord("G", "maj9"), 4.6), chord("B", "m7"), held(chord("A", "sus4"), 8)],
    ],
  },
  "eight-ports": {
    id: "eight-ports", tonicMidiPc: 7, scale: MAJOR_PENT, finalRel: 0, leadVoice: "feltTine",
    progressions: [
      [chord("G", "maj9"), chord("E", "m7"), chord("C", "add9"), chord("D", "sus4")],
      [chord("G", "6"), chord("B", "m7"), chord("E", "m7"), chord("C", "maj9")],
      [held(chord("G", "maj9"), 8.5), held(chord("C", "add9"), 4.6), chord("E", "m7"), held(chord("D", "sus4"), 7.5)],
    ],
  },
  "bokashi-hour": {
    id: "bokashi-hour", tonicMidiPc: 5, scale: MAJOR_PENT, finalRel: 0, leadVoice: "bambooFlute",
    progressions: [
      [chord("F", "maj7"), chord("G", "6"), chord("E", "m7"), chord("A", "m9")],
      [chord("F", "maj9"), chord("D", "m9"), chord("Bb", "maj7"), chord("C", "sus4")],
      [held(chord("F", "maj7"), 9), chord("D", "m9"), held(chord("Bb", "maj7"), 4.8), held(chord("C", "sus4"), 8)],
    ],
  },
  "night-ferry": {
    id: "night-ferry", tonicMidiPc: 0, scale: MAJOR_PENT, finalRel: 0, leadVoice: "bambooFlute",
    progressions: [
      [chord("A", "m9"), chord("F", "maj7"), chord("C", "add9"), chord("G", "6")],
      [chord("C", "maj9"), chord("A", "m7"), chord("F", "maj9"), chord("G", "sus4")],
      [held(chord("A", "m9"), 9.5), held(chord("G", "6"), 4.8), chord("F", "maj7"), held(chord("C", "add9"), 8.5)],
    ],
  },
  "rain-stone-garden": {
    id: "rain-stone-garden", tonicMidiPc: 2, scale: [0, 2, 5, 7, 10], finalRel: 0, leadVoice: "feltTine",
    progressions: [
      [chord("D", "m9"), chord("Bb", "maj7"), chord("F", "maj7"), chord("C", "add9")],
      [chord("D", "m11"), chord("C", "6"), chord("Bb", "maj7"), chord("G", "sus2")],
      [held(chord("D", "m9"), 10), held(chord("C", "add9"), 5), held(chord("Bb", "maj7"), 8), chord("F", "maj7")],
    ],
  },
  "snow-stillness": {
    id: "snow-stillness", tonicMidiPc: 3, scale: YO, finalRel: 0, leadVoice: "bambooFlute",
    progressions: [
      [chord("Eb", "maj9"), chord("C", "m9"), chord("Ab", "maj7"), chord("Bb", "sus4")],
      [chord("C", "m9"), chord("Ab", "maj9"), chord("Eb", "maj7"), chord("F", "m9")],
      [held(chord("Eb", "maj9"), 11), held(chord("Ab", "maj7"), 7), held(chord("Bb", "sus4"), 9), chord("C", "m9")],
    ],
  },
  "pine-wind-mole": {
    id: "pine-wind-mole", tonicMidiPc: 9, scale: YO, finalRel: 0, leadVoice: "feltTine",
    progressions: [
      [chord("A", "add9"), chord("F#", "m7"), chord("D", "maj9"), chord("E", "sus4")],
      [chord("D", "maj9"), chord("E", "sus4"), chord("F#", "m9"), chord("A", "add9")],
      [held(chord("A", "add9"), 9), held(chord("D", "maj9"), 4.6), chord("F#", "m7"), held(chord("E", "sus4"), 7.5)],
    ],
  },
};

export const STALE_SUSPENDED_PROGRESSION: readonly ChordSpec[] = [
  chord("D", "sus2"), chord("A", "sus4"), chord("G", "sus2"), chord("D", "5"),
];

export function midiToHz(midi: number): number {
  return D3_HZ * 2 ** ((midi - D_MIDI_ROOT) / 12);
}

export function bassMidiFor(rootPc: number): number {
  return 38 + mod12(Math.round(rootPc) - 38);
}

export function isChordTone(midi: number, chord: Pick<ActiveChord, "pcs">): boolean {
  return chord.pcs.includes(mod12(Math.round(midi)));
}

export function isInKeyScale(midi: number, tonicMidiPc: number, scaleRel: readonly number[]): boolean {
  return scaleRel.includes(mod12(Math.round(midi) - tonicMidiPc));
}

export function snapToChordOrScale(
  midi: number, tonicMidiPc: number, scaleRel: readonly number[], chordPcs?: readonly number[], avoid: readonly number[] = [],
): number {
  const m = Math.round(midi);
  let fallback: number | undefined;
  for (let d = 0; d <= 6; d++) {
    for (const n of [m - d, m + d]) {
      if (chordPcs?.length ? !chordPcs.includes(mod12(n)) : !isInKeyScale(n, tonicMidiPc, scaleRel)) continue;
      if (!rubs(n, avoid)) return n;
      fallback ??= n;
    }
  }
  return fallback ?? m;
}

/** Match sorted voices without crossings. An entering or departing voice can occur anywhere in the chord. */
function motionCost(short: readonly number[], long: readonly number[], i = 0, j = 0): number {
  if (i === short.length) return 0;
  const d = Math.abs(short[i] - long[j]);
  const move = d + Math.max(0, d - 3) + motionCost(short, long, i + 1, j + 1);
  return long.length - j > short.length - i ? Math.min(move, motionCost(short, long, i, j + 1)) : move;
}

/** Search octave placements, keeping shared pitches in place before minimising the moving voices' travel. */
export function voiceLeadChord(
  spec: ChordSpec, prevVoicing: readonly number[], range: readonly [number, number] = [48, 76],
): readonly number[] {
  const [lo, hi] = range;
  const previous = prevVoicing.filter((n) => n >= lo && n <= hi).sort((a, b) => a - b);
  const pcs = [...new Set(spec.pcs)];
  const candidates: number[] = [];
  for (let n = lo; n <= hi; n++) if (pcs.includes(mod12(n))) candidates.push(n);
  const count = Math.min(5, Math.max(3, pcs.length));
  const notes: number[] = [];
  let best: number[] = [];
  let bestCost = Infinity;

  function search(start: number, cost: number): void {
    if (notes.length === count) {
      if (!notes.some((n) => mod12(n) === spec.rootPc)) return;
      if (pcs.length === 2 && !notes.some((n) => notes.includes(n + 12))) return;
      if (pcs.length === 2 && notes.every((n) => mod12(n) === mod12(notes[0]))) return;
      // Omit the fifth of an eleventh, or its ninth if the fifth is already ringing.
      if (pcs.length > count) {
        const has = (interval: number): boolean => notes.some((n) => mod12(n - spec.rootPc) === interval);
        if (has(7)) cost += has(2) ? 150 : 100;
      }
      // Open the initial voicing to roughly a major third per pair of adjacent voices.
      if (!previous.length) cost += Math.abs(notes[count - 1] - notes[0] - 4 * (count - 1)) * 0.1;
      cost += previous.length <= count ? motionCost(previous, notes) : motionCost(notes, previous);
      if (cost < bestCost) {
        bestCost = cost;
        best = [...notes];
      }
      return;
    }
    for (let i = start; i <= candidates.length - (count - notes.length); i++) {
      const n = candidates[i];
      const second = notes.at(-1) === n - 1;
      if (second && n - 1 < LOW_REGISTER_MIDI) continue;
      if (pcs.length > 2 && notes.some((m) => mod12(m - n) === 0)) continue;
      const keep = previous.includes(n) ? -1000 : 0;
      const centre = Math.abs(n - (lo + hi) / 2) * 0.01;
      notes.push(n);
      search(i + 1, cost + keep + centre + (second ? 2500 : 0));
      notes.pop();
    }
  }
  search(0, 0);
  if (!best.length) throw new RangeError(`Cannot voice ${spec.symbol} in [${lo}, ${hi}]`);
  return best;
}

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
  tonicMidiPc: number;
  key?: ChapterKey;
  chord?: ActiveChord;
  nextChordAt?: number;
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
  private key: ChapterKey | null = null;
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

  get tonicMidiPc(): number {
    return this.key?.tonicMidiPc ?? 2;
  }

  get activeKey(): ChapterKey | null {
    return this.key;
  }

  /** A chapter overrides the mood until cleared. The underlying mood can still change while it plays. */
  setKey(key: ChapterKey | null): void {
    this.key = key;
  }

  get mood(): MoodId {
    return this.targetMood;
  }

  get scale(): readonly number[] {
    return this.key?.scale ?? this.active;
  }

  get finalRel(): FinalRel {
    return this.key?.finalRel ?? this.final;
  }

  get nextRotationAt(): number {
    return this.rotateAt;
  }

  /** True while the active scale is still gliding toward the mood's scale. */
  get gliding(): boolean {
    if (this.key) return false;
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
    if (this.key) return snapToChordOrScale(midi, this.tonicMidiPc, this.scale, undefined, avoid);
    return snapToScale(midi, this.active, avoid);
  }
}
