/**
 * The score's vocabulary: voices, note tokens, authored cells, movements, and the compiler that turns one cell
 * (in one variant, over the active scale) into timed notes.
 *
 * PURE: no Web Audio, no DOM.
 *
 * A token is `[degree, beats, mark?]`: degree in the active five-note scale relative to the cell's octave
 * (5 = an octave up), or `null` for a rest. `[null, n, "ma"]` is a phrase-level ma: n × the movement's ma
 * (seconds), not beats. Ornaments: "p" (portamento / bend into the note), "s" (sukui, a scoop from below),
 * "r" (a rolled open chord, 35 ms per string), "h" (a harmonic: may sound above the lead's comfort ceiling).
 */

import type { Rng } from "../engine/rng";
import {
  degreeToMidi,
  LOW_REGISTER_MIDI,
  LOW_SAFE_REL,
  nearestRel,
  relOfMidi,
  type FinalRel,
  type MoodId,
} from "./music-clock";

export type VoiceId =
  | "silkPluck"
  | "feltTine"
  | "bambooFlute"
  | "warmBass"
  | "woodMarimba"
  | "waterHarp"
  | "struckBronze"
  | "baren";

export type Ornament = "p" | "s" | "r" | "h";
export type NoteToken = readonly [deg: number | null, beats: number, orn?: Ornament | "ma"];

export interface Cell {
  id: string;
  voice: VoiceId;
  /** Octave of degree 0 (4 → D4 = MIDI 62). */
  baseOctave: number;
  vel: number;
  tokens: readonly NoteToken[];
  variants?: readonly (readonly NoteToken[])[];
}

export interface MovementSpec {
  id: string;
  title: string;
  subtitle: string;
  moods: readonly MoodId[];
  bpm: number;
  maRangeSec: readonly [number, number];
  chapterSec: readonly [number, number];
  weight: number;
  rainOnly?: boolean;
  jo: readonly Cell[];
  ha: readonly Cell[];
  kyu: readonly Cell[];
}

export interface ScheduledNote {
  t: number;
  dur: number;
  voice: VoiceId;
  midi: number;
  vel: number;
  orn?: Ornament;
  pan?: number;
  isForeground: boolean;
  isAwakening?: boolean;
  movement: string;
  cellId: string;
}

export interface ReedAirTarget {
  active: boolean;
  silentValley: boolean;
  midis: readonly number[];
  gain: number;
  darkness: number;
  kento: boolean;
  transitionSec: number;
}

/** The lead's comfort ceiling: A5. Only harmonics ("h") may sound above it. */
export const LEAD_CEILING_MIDI = 81;
/** Harmonics never above D7. */
export const HARMONIC_CEILING_MIDI = 98;
/** A rolled chord's strings, 35 ms apart. */
export const ROLL_SPREAD_SEC = 0.035;
/** The bamboo flute's lowest comfortable note: D4. */
export const FLUTE_FLOOR_MIDI = 62;
/** Kyu landings ring 6–8 s. */
export const LANDING_SEC: readonly [number, number] = [6, 8];

export const VOICE_PAN: Readonly<Record<VoiceId, number>> = {
  silkPluck: -0.28,
  feltTine: 0.24,
  bambooFlute: 0.06,
  warmBass: 0,
  woodMarimba: -0.12,
  waterHarp: 0.3,
  struckBronze: 0.1,
  baren: 0,
};

/**
 * Development transforms layered over each authored variant: the motif moved along the mode, mirrored about its
 * first note, told backwards (the cadence kept last), or broadened. The variant index space of a cell is
 * (authored versions) × TRANSFORMS; index 0 is always the canonical authored cell, untouched.
 */
export const TRANSFORMS = [
  "plain", "lift", "settle", "mirror", "retro", "broad", "rise", "sink", "mirror-retro", "broad-lift",
] as const;
export type TransformId = (typeof TRANSFORMS)[number];

export function authoredVersions(cell: Cell): readonly (readonly NoteToken[])[] {
  return [cell.tokens, ...(cell.variants ?? [])];
}

export function variantCount(cell: Cell): number {
  return authoredVersions(cell).length * TRANSFORMS.length;
}

/** A cell never opens on a rest (a retrograde would otherwise start with its closing ma). */
function trimLeadingRests(tokens: readonly NoteToken[]): readonly NoteToken[] {
  let i = 0;
  while (i < tokens.length - 1 && tokens[i][0] === null) i++;
  return i === 0 ? tokens : tokens.slice(i);
}

function transformTokens(tokens: readonly NoteToken[], tf: TransformId): readonly NoteToken[] {
  const withDeg = (tok: NoteToken, deg: number | null): NoteToken =>
    tok[2] === undefined ? [deg, tok[1]] : [deg, tok[1], tok[2]];
  const shift = (by: number): readonly NoteToken[] =>
    tokens.map((tok) => (tok[0] === null ? tok : withDeg(tok, tok[0] + by)));
  switch (tf) {
    case "plain":
      return tokens;
    case "lift":
      return shift(1);
    case "settle":
      return shift(-1);
    case "rise":
      return shift(2);
    case "sink":
      return shift(-2);
    case "mirror": {
      const first = tokens.find((tok) => tok[0] !== null);
      const pivot = first?.[0] ?? 0;
      return tokens.map((tok) => (tok[0] === null ? tok : withDeg(tok, 2 * pivot - tok[0])));
    }
    case "retro": {
      if (tokens.length < 3) return tokens;
      const body = tokens.slice(0, -1).reverse();
      return trimLeadingRests([...body, tokens[tokens.length - 1]]);
    }
    case "mirror-retro":
      return transformTokens(transformTokens(tokens, "mirror"), "retro");
    case "broad-lift":
      return transformTokens(transformTokens(tokens, "broad"), "lift");
    case "broad":
      return tokens.map((tok): NoteToken =>
        tok[2] === undefined ? [tok[0], tok[1] * 1.25] : [tok[0], tok[1] * 1.25, tok[2]],
      );
  }
}

/** The tokens a variant index plays. */
export function resolveVariant(cell: Cell, variantIdx: number): readonly NoteToken[] {
  const versions = authoredVersions(cell);
  const n = versions.length;
  const idx = ((Math.floor(variantIdx) % variantCount(cell)) + variantCount(cell)) % variantCount(cell);
  return transformTokens(versions[idx % n], TRANSFORMS[Math.floor(idx / n)]);
}

/** Keep a note where its voice is comfortable and where the low register stays clean. */
export function fitRegister(midi: number, voice: VoiceId, orn?: Ornament): number {
  let m = midi;
  const ceiling = orn === "h" ? HARMONIC_CEILING_MIDI : LEAD_CEILING_MIDI;
  while (m > ceiling) m -= 12;
  if (voice === "bambooFlute") while (m < FLUTE_FLOOR_MIDI) m += 12;
  while (m < 43) m += 12;
  while (m < LOW_REGISTER_MIDI && !LOW_SAFE_REL.includes(relOfMidi(m))) m += 12;
  return m;
}

export interface CompileOptions {
  movement: string;
  /** Seconds one `[null, 1, "ma"]` lasts. */
  maSec: number;
  /** Beat stretch (kyu: 1.2). */
  ritard?: number;
  /** Resolve the last note onto the final and let it ring (kyu). */
  resolveFinal?: boolean;
  /** Landing ring, seconds (6–8). */
  landingSec?: number;
  /** Delay the landing onto this time if it is later than where it would fall (beam alignment). */
  landingAt?: number | null;
  velScale?: number;
  rng?: Rng;
}

export interface CompiledCell {
  notes: ScheduledNote[];
  /** When the cell's last note has finished. */
  endSec: number;
  /** Onset of the resolved landing, when `resolveFinal`. */
  landingT: number | null;
}

/** Compile one cell variant into notes, with timings, ornaments, register and (in kyu) the resolved landing. */
export function compileCellDetailed(
  cell: Cell,
  variantIdx: number,
  startSec: number,
  bpm: number,
  scale: readonly number[],
  finalRel: FinalRel,
  options: CompileOptions,
): CompiledCell {
  const tokens = resolveVariant(cell, variantIdx);
  const spb = (60 / bpm) * (options.ritard ?? 1);
  const base = 12 * (cell.baseOctave + 1) + 2;
  const rng = options.rng;
  const jitter = (amount: number): number => (rng ? (rng() - 0.5) * amount : 0);
  const velScale = options.velScale ?? 1;
  let lastIdx = -1;
  if (options.resolveFinal) {
    for (let i = tokens.length - 1; i >= 0; i--) {
      if (tokens[i][0] !== null) {
        lastIdx = i;
        break;
      }
    }
  }

  const notes: ScheduledNote[] = [];
  let t = startSec;
  let endSec = startSec;
  let landingT: number | null = null;
  const push = (at: number, dur: number, midi: number, vel: number, orn: Ornament | undefined): void => {
    const note: ScheduledNote = {
      t: at,
      dur,
      voice: cell.voice,
      midi,
      vel: Math.max(0.02, Math.min(1, vel)),
      pan: Math.max(-1, Math.min(1, VOICE_PAN[cell.voice] + jitter(0.16))),
      isForeground: true,
      movement: options.movement,
      cellId: cell.id,
    };
    if (orn !== undefined) note.orn = orn;
    notes.push(note);
    endSec = Math.max(endSec, at + dur);
  };

  for (let i = 0; i < tokens.length; i++) {
    const [deg, beats, mark] = tokens[i];
    if (deg === null) {
      t += mark === "ma" ? beats * options.maSec : beats * spb;
      endSec = Math.max(endSec, t);
      continue;
    }
    const orn: Ornament | undefined = mark === "ma" ? undefined : mark;
    let midi = degreeToMidi(deg, scale, base);
    let dur = beats * spb;
    const landing = i === lastIdx;
    if (landing) {
      if (options.landingAt !== undefined && options.landingAt !== null && options.landingAt > t) t = options.landingAt;
      midi = nearestRel(midi, finalRel);
      dur = options.landingSec ?? LANDING_SEC[0];
      landingT = t;
    }
    const vel = cell.vel * velScale * (orn === "h" ? 0.78 : 1) * (1 + jitter(0.08)) * (landing ? 0.92 : 1);
    if (orn === "r") {
      // An open quartal roll: the root, the degree two above (a fourth or fifth), and the octave.
      const rootMidi = fitRegister(midi, cell.voice);
      const fifthUp = scale.includes((finalRel + 7) % 12) ? 7 : 5;
      const offsets = landing ? [0, fifthUp, 12] : [0, degreeToMidi(deg + 2, scale, base) - degreeToMidi(deg, scale, base), 12];
      offsets.forEach((off, k) => {
        push(t + k * ROLL_SPREAD_SEC, dur, fitRegister(rootMidi + off, cell.voice), vel * (1 - k * 0.12), "r");
      });
    } else {
      push(t, dur, fitRegister(midi, cell.voice, orn), vel, orn);
    }
    t += landing ? dur : beats * spb;
    endSec = Math.max(endSec, t);
  }
  return { notes, endSec, landingT };
}

/** Compile one cell variant into notes (see compileCellDetailed). */
export function compileCell(
  cell: Cell,
  variantIdx: number,
  startSec: number,
  bpm: number,
  scale: readonly number[],
  finalRel: FinalRel,
  options: CompileOptions,
): ScheduledNote[] {
  return compileCellDetailed(cell, variantIdx, startSec, bpm, scale, finalRel, options).notes;
}

/** No-repeat window for (movement, cell, variant) tuples: 60 minutes. */
export const VARIANT_MEMORY_SEC = 3600;

/**
 * A 60-minute no-repeat memory of (movement, cellId, variantIdx) tuples. A cell's first pass in a session is
 * always its canonical variant 0; afterwards it draws among the variants not heard within the window.
 */
export class VariantMemory {
  private readonly last = new Map<string, number>();
  private readonly seenCells = new Set<string>();
  private ring: { key: string; t: number }[] = [];

  constructor(readonly windowSec = VARIANT_MEMORY_SEC) {}

  private static key(movement: string, cellId: string, idx: number): string {
    return `${movement}\u0000${cellId}\u0000${idx}`;
  }

  /** True once a cell has played in this session. */
  seen(movement: string, cellId: string): boolean {
    return this.seenCells.has(`${movement}\u0000${cellId}`);
  }

  isRecent(movement: string, cellId: string, idx: number, t: number): boolean {
    const at = this.last.get(VariantMemory.key(movement, cellId, idx));
    return at !== undefined && t - at < this.windowSec;
  }

  /** How many of a cell's `count` variants are free at `t`. */
  available(movement: string, cellId: string, count: number, t: number): number {
    if (!this.seen(movement, cellId)) return count;
    let n = 0;
    for (let i = 0; i < count; i++) if (!this.isRecent(movement, cellId, i, t)) n++;
    return n;
  }

  /** Pick a variant: 0 on the first pass, else a free one at random, else the least recently heard. */
  choose(movement: string, cellId: string, count: number, t: number, rng: Rng): number {
    if (!this.seen(movement, cellId)) return 0;
    const free: number[] = [];
    let lru = 0;
    let lruAt = Infinity;
    for (let i = 0; i < count; i++) {
      const at = this.last.get(VariantMemory.key(movement, cellId, i));
      if (at === undefined || t - at >= this.windowSec) free.push(i);
      else if (at < lruAt) {
        lruAt = at;
        lru = i;
      }
    }
    return free.length > 0 ? free[Math.floor(rng() * free.length)] : lru;
  }

  record(movement: string, cellId: string, idx: number, t: number): void {
    const key = VariantMemory.key(movement, cellId, idx);
    this.seenCells.add(`${movement}\u0000${cellId}`);
    this.last.set(key, t);
    this.ring.push({ key, t });
    if (this.ring.length > 512) {
      const cutoff = t - this.windowSec;
      this.ring = this.ring.filter((e) => e.t >= cutoff);
    }
  }

  /** Tuples heard within the window ending at `t` (oldest first). */
  recent(t: number): readonly string[] {
    const cutoff = t - this.windowSec;
    return this.ring.filter((e) => e.t >= cutoff).map((e) => e.key);
  }
}
