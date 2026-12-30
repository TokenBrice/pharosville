/**
 * The score's vocabulary: voices, note tokens, authored cells, movements, and the compiler that turns one cell
 * (in one variant, over the active scale) into timed notes.
 *
 * PURE: no Web Audio, no DOM.
 *
 * A token is `[degree, beats, mark?]`: degree in the active five-note scale relative to the cell's octave
 * (5 = an octave up), or `null` for a rest. `[null, n, "ma"]` is a phrase-level ma: n × the movement's ma
 * (seconds), not beats. Ornaments: "p" (portamento / bend into the note), "s" (sukui, a scoop from below),
 * "r" (a rolled open chord, 75 ms per string), "h" (a harmonic: may sound above the lead's comfort ceiling).
 */

import type { Rng } from "../engine/rng";
import {
  degreeToMidi,
  LOW_REGISTER_MIDI,
  LOW_SAFE_REL,
  isInKeyScale,
  nearestRel,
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
  leadVoice?: "bambooFlute" | "feltTine";
  tonicMidiPc?: number;
  title: string;
  subtitle: string;
  moods: readonly MoodId[];
  bpm: number;
  maRangeSec: readonly [number, number];
  chapterSec: readonly [number, number];
  weight: number;
  rainOnly?: boolean;
  /**
   * Falls the movement never sounds between consecutive notes of a line: `[from, to]` pitch classes (semitones
   * above the tonic), e.g. `[1, 0]` E♭→D and `[8, 7]` B♭→A. Variants whose compiled line holds one are not admissible.
   */
  forbidFalls?: readonly (readonly [number, number])[];
  /** Phrase-arched rubato depth (0 = strict tempo): brisker mid-phrase, broadening into ma and the final note. */
  rubato?: number;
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
  layer?: "A" | "B1" | "B2" | "C" | "bass";
  prevMidi?: number;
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
/** A rolled chord's strings, 75 ms apart. */
export const ROLL_SPREAD_SEC = 0.075;
/** A three-string attack sits 3.5 dB back after the voices' velocity^1.6 law. */
const ROLL_VELOCITY_SCALE = 0.67 ** (1 / 1.6);
/** The bamboo flute's lowest comfortable note: D4. */
export const FLUTE_FLOOR_MIDI = 62;
/** Kyu landings ring 6–8 s. */
export const LANDING_SEC: readonly [number, number] = [6, 8];

export const VOICE_PAN: Readonly<Record<VoiceId, number>> = {
  silkPluck: -0.45,
  feltTine: 0.34,
  bambooFlute: 0.08,
  warmBass: 0,
  woodMarimba: -0.24,
  waterHarp: 0.48,
  struckBronze: 0.18,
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

const relativePc = (midi: number, tonicMidiPc: number): number => ((Math.round(midi) - tonicMidiPc) % 12 + 12) % 12;

/** Keep a note where its voice is comfortable and where the low register stays clean (one note on its own). */
export function fitRegister(midi: number, voice: VoiceId, orn?: Ornament, tonicMidiPc = 2): number {
  let m = midi;
  const ceiling = ceilingOf(orn);
  while (m > ceiling) m -= 12;
  if (voice === "bambooFlute") while (m < FLUTE_FLOOR_MIDI) m += 12;
  while (m < 43) m += 12;
  while (m < LOW_REGISTER_MIDI && !isInKeyScale(m, tonicMidiPc, LOW_SAFE_REL)) m += 12;
  return m;
}

/** The widest step a cell's melodic line may take between adjacent sounded notes (semitones). */
export const MAX_MELODIC_LEAP = 9;
/** The widest approach into a kyu landing (semitones): the line comes home by step, third, fourth or fifth. */
export const MAX_LANDING_APPROACH = 7;

const floorOf = (voice: VoiceId): number => (voice === "bambooFlute" ? FLUTE_FLOOR_MIDI : 43);
// Both the whole-cell shift and individual folds work in written pitch. The voice doubles "h".
const ceilingOf = (orn: Ornament | undefined): number => (orn === "h" ? HARMONIC_CEILING_MIDI - 12 : LEAD_CEILING_MIDI);
/** Octave-fold a note into its voice's floor and ceiling only (the low-register rule is settleLow's). */
const fitRange = (midi: number, voice: VoiceId, orn?: Ornament): number => {
  let m = midi;
  while (m > ceilingOf(orn)) m -= 12;
  while (m < floorOf(voice)) m += 12;
  return m;
};

/**
 * The octave shift (a multiple of 12, smallest first) that brings EVERY note of a cell inside its voice's range,
 * so the whole contour moves together instead of single notes jumping an octave. 0 when no shift fits.
 */
export function cellOctaveShift(line: readonly { midi: number; orn?: Ornament }[], voice: VoiceId): number {
  const lo = floorOf(voice);
  for (const s of [0, -12, 12, -24, 24, -36, 36]) {
    if (line.every((n) => n.midi + s >= lo && n.midi + s <= ceilingOf(n.orn))) return s;
  }
  return 0;
}

/**
 * Below G3 use the tonic, fourth and fifth: a low note on any other pitch class settles onto the nearest of them (ties
 * downward), a step away, rather than leaping an octave out of the line.
 */
export function settleLow(
  midi: number, voice: VoiceId, tonicMidiPc = 2, scale: readonly number[] = LOW_SAFE_REL,
): number {
  if (midi >= LOW_REGISTER_MIDI || isInKeyScale(midi, tonicMidiPc, LOW_SAFE_REL)) return midi;
  const lo = floorOf(voice);
  for (let d = 1; d <= 6; d++) {
    for (const m of [midi - d, midi + d]) {
      if (m >= lo && isInKeyScale(m, tonicMidiPc, LOW_SAFE_REL) && isInKeyScale(m, tonicMidiPc, scale)) return m;
    }
  }
  return fitRegister(midi, voice, undefined, tonicMidiPc);
}

/**
 * The kyu landing: the final's octave nearest the previously sounded pitch, coming home downward when it can
 * (within a fifth), rising only by a step, and always inside the voice's range.
 */
export function landingNear(prev: number, finalRel: number, voice: VoiceId, tonicMidiPc = 2): number {
  const downDist = relativePc(prev, tonicMidiPc + finalRel);
  const down = prev - downDist;
  const up = down + 12;
  const upDist = up - prev;
  const inRange = (m: number): boolean => m >= floorOf(voice) && m <= LEAD_CEILING_MIDI;
  const prefer = downDist <= MAX_LANDING_APPROACH && !(upDist <= 2 && upDist < downDist) ? [down, up] : [up, down];
  for (const m of prefer) if (inRange(m) && Math.abs(m - prev) <= MAX_LANDING_APPROACH) return m;
  for (const m of prefer) if (inRange(m)) return m;
  return fitRegister(prefer[0], voice, undefined, tonicMidiPc);
}

export interface CompileOptions {
  tonicMidiPc?: number;
  chordPcs?: readonly number[];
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
  /** Octave lean of the cell (the register seat's): added to its base octave, then folded into the voice's range. */
  octaveBias?: number;
  /** Phrase-arched rubato depth (MovementSpec.rubato); deterministic from the token index (no RNG drawn). */
  rubato?: number;
}

/**
 * The phrase arch's beat stretch for token `i` of `tokens` at rubato depth `r`: broad at the phrase's edges and
 * brisker through its middle (1 + r·cos 2πx), and a further +r on the note that leans into a ma or closes the cell.
 * 1 everywhere when `r` is 0.
 */
export function rubatoScale(tokens: readonly NoteToken[], i: number, r: number): number {
  if (!(r > 0)) return 1;
  const n = tokens.length;
  const x = n > 1 ? i / (n - 1) : 0;
  let f = 1 + r * Math.cos(2 * Math.PI * x);
  const next = tokens[i + 1];
  const last = tokens.slice(i + 1).every((tok) => tok[0] === null);
  if (tokens[i][0] !== null && (last || (next !== undefined && next[0] === null && next[2] === "ma"))) f += r;
  return f;
}

export interface CompiledCell {
  notes: ScheduledNote[];
  /** When the cell's last note has finished. */
  endSec: number;
  /** Onset of the resolved landing, when `resolveFinal`. */
  landingT: number | null;
  /** The melodic line as sounded: one pitch per note-on (a roll's root), passing harmonics left out. */
  line: number[];
}

interface Planned {
  /** Fitted MIDI per token index (null for rests). */
  midis: (number | null)[];
  landingIdx: number;
}

/** Keep the written final unless it rubs against the harmony. Stay in the scale and within a fifth. */
function softenLanding(
  landing: number, prev: number | null, voice: VoiceId, tonic: number, scale: readonly number[], chord: readonly number[],
): number {
  const rubs = (m: number): boolean => chord.some((pc) => {
    const interval = relativePc(m, pc);
    return interval === 1 || interval === 11;
  });
  if (!rubs(landing)) return landing;
  for (let d = 1; d <= 6; d++) {
    for (const m of [landing - d, landing + d]) {
      if (m < floorOf(voice) || m > LEAD_CEILING_MIDI || rubs(m)) continue;
      if (prev !== null && (Math.abs(prev - m) > MAX_LANDING_APPROACH || prev - m === 1)) continue;
      if (m < LOW_REGISTER_MIDI && !isInKeyScale(m, tonic, LOW_SAFE_REL)) continue;
      if (isInKeyScale(m, tonic, scale)) return m;
    }
  }
  return landing;
}

/**
 * Where every note of a cell sounds: the whole cell folded by octave into its voice's range (contour kept), low
 * notes settled onto safe degrees, and (in kyu) the landing on the final's octave nearest the note before it. A falling
 * semitone into the final (E♭→D, B♭→A: the cliché "Japanese" fall of the winter and dusk modes) is avoided by
 * lifting the approach one degree, so the line comes home by a fourth or a whole step instead.
 */
function planPitches(
  tokens: readonly NoteToken[],
  voice: VoiceId,
  base: number,
  scale: readonly number[],
  finalRel: FinalRel,
  resolveFinal: boolean,
  tonic: number,
  chordPcs?: readonly number[],
): Planned {
  let landingIdx = -1;
  if (resolveFinal) {
    for (let i = tokens.length - 1; i >= 0; i--) {
      if (tokens[i][0] !== null) {
        landingIdx = i;
        break;
      }
    }
  }
  const lift = new Map<number, number>();
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw: { idx: number; midi: number; orn?: Ornament }[] = [];
    tokens.forEach((tok, idx) => {
      const deg = tok[0];
      if (deg === null) return;
      const orn: Ornament | undefined = tok[2] === "ma" ? undefined : tok[2];
      const entry: { idx: number; midi: number; orn?: Ornament } = { idx, midi: degreeToMidi(deg + (lift.get(idx) ?? 0), scale, base) };
      if (orn !== undefined) entry.orn = orn;
      raw.push(entry);
    });
    const body = raw.filter((n) => n.idx !== landingIdx);
    const shift = cellOctaveShift(body.length > 0 ? body : raw, voice);
    const midis: (number | null)[] = tokens.map(() => null);
    let prev: number | null = null;
    let prevIdx = -1;
    let prevH: number | null = null;
    for (const n of raw) {
      if (n.idx === landingIdx) continue;
      const shifted = n.midi + shift;
      const m = n.orn === "h"
        ? fitRegister(shifted, voice, "h", tonic)
        : settleLow(fitRange(shifted, voice, n.orn), voice, tonic, scale);
      midis[n.idx] = m;
      if (n.orn === "h") prevH = m;
      else {
        prev = m;
        prevIdx = n.idx;
      }
    }
    if (landingIdx >= 0) {
      const written = raw.find((n) => n.idx === landingIdx) as { midi: number };
      const anchor = prev ?? (prevH !== null ? prevH : written.midi + shift);
      const landing = prev === null && prevH === null
        ? fitRegister(nearestRel(anchor, finalRel + tonic - 2), voice, undefined, tonic)
        : landingNear(anchor, finalRel, voice, tonic);
      if (attempt === 0 && prev !== null && prev - landing === 1) {
        lift.set(prevIdx, 1);
        continue;
      }
      midis[landingIdx] = chordPcs?.length ? softenLanding(landing, prev, voice, tonic, scale, chordPcs) : landing;
    }
    return { midis, landingIdx };
  }
  /* c8 ignore next */
  throw new Error("unreachable");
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
  const bias = Number.isFinite(options.octaveBias) ? Math.round(options.octaveBias as number) : 0;
  const tonic = options.tonicMidiPc ?? 2;
  const base = 12 * (cell.baseOctave + bias + 1) + tonic;
  const rubato = Math.max(0, Math.min(0.3, Number.isFinite(options.rubato) ? (options.rubato as number) : 0));
  const rng = options.rng;
  const jitter = (amount: number): number => (rng ? (rng() - 0.5) * amount : 0);
  const velScale = options.velScale ?? 1;
  const { midis, landingIdx } = planPitches(tokens, cell.voice, base, scale, finalRel, !!options.resolveFinal, tonic, options.chordPcs);

  const notes: ScheduledNote[] = [];
  const line: number[] = [];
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
    const beatSec = spb * rubatoScale(tokens, i, rubato);
    if (deg === null) {
      t += mark === "ma" ? beats * options.maSec : beats * beatSec;
      endSec = Math.max(endSec, t);
      continue;
    }
    const orn: Ornament | undefined = mark === "ma" ? undefined : mark;
    const midi = midis[i] as number;
    let dur = beats * beatSec;
    const landing = i === landingIdx;
    if (landing) {
      if (options.landingAt !== undefined && options.landingAt !== null && options.landingAt > t) t = options.landingAt;
      dur = options.landingSec ?? LANDING_SEC[0];
      landingT = t;
    }
    const vel = cell.vel * velScale * (orn === "h" ? 0.78 : 1) * (1 + jitter(0.08)) * (landing ? 0.92 : 1);
    if (orn !== "h" || landing) line.push(midi);
    if (orn === "r") {
      // An open quartal roll: the root, the degree two above (a fourth or fifth), and the octave.
      const rootRel = relativePc(midi, tonic);
      const fifthUp = scale.includes((rootRel + 7) % 12) ? 7 : 5;
      // two degrees above the root as it SOUNDS (a settled low root keeps its chord in the scale)
      const k = scale.indexOf(rootRel);
      const third = k >= 0 ? degreeToMidi(k + 2, scale, midi - scale[k]) - midi : degreeToMidi(deg + 2, scale, base) - degreeToMidi(deg, scale, base);
      const offsets = landing ? [0, fifthUp, 12] : [0, third, 12];
      const rollVel = offsets.length >= 3 ? vel * ROLL_VELOCITY_SCALE : vel;
      const used: number[] = [];
      offsets.forEach((off, k) => {
        // with no octave left above, the roll opens onto the octave below; a tone it already holds is left out
        const m = k === 0 ? midi : fitRegister(midi + (k === 2 && midi + off > LEAD_CEILING_MIDI ? -off : off), cell.voice, undefined, tonic);
        if (used.includes(m)) return;
        used.push(m);
        push(t + k * ROLL_SPREAD_SEC, dur, m, rollVel * (1 - k * 0.12), "r");
      });
    } else {
      push(t, dur, midi, vel, orn);
    }
    t += landing ? dur : beats * beatSec;
    endSec = Math.max(endSec, t);
  }
  return { notes, endSec, landingT, line };
}

/** The widest adjacent step of a melodic line (semitones). */
export function maxLeap(line: readonly number[]): number {
  let m = 0;
  for (let i = 1; i < line.length; i++) m = Math.max(m, Math.abs(line[i] - line[i - 1]));
  return m;
}

/** How many of a line's consecutive steps fall along one of `falls` (`[from, to]` pitch classes, relative to the tonic). */
export function bannedFalls(
  line: readonly number[], falls: readonly (readonly [number, number])[] | undefined, tonicMidiPc = 2,
): number {
  if (!falls || falls.length === 0) return 0;
  let n = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    if (b >= a) continue;
    const ra = relativePc(a, tonicMidiPc), rb = relativePc(b, tonicMidiPc);
    if (falls.some(([f, g]) => ((f % 12) + 12) % 12 === ra && ((g % 12) + 12) % 12 === rb)) n++;
  }
  return n;
}

const ADMISSIBLE = new WeakMap<Cell, Map<string, boolean[]>>();

/** Optional constraints on which variants are admissible (beyond the leap law). */
export interface AdmissibleOptions {
  tonicMidiPc?: number;
  chordPcs?: readonly number[];
  /** Falls the line may never take (MovementSpec.forbidFalls). */
  forbidFalls?: readonly (readonly [number, number])[];
  /** The cell's octave lean (a register seat's): the line is judged where it will actually sound. */
  octaveBias?: number;
}

/**
 * Which of a cell's variants keep their melodic line within MAX_MELODIC_LEAP over `scale` (and, for kyu, with the
 * landing on `finalRel`), never taking a forbidden fall. Cached per cell, scale, final and constraints. The
 * canonical variant 0 is authored to always pass.
 */
export function admissibleVariants(
  cell: Cell, scale: readonly number[], finalRel: FinalRel, resolveFinal: boolean, options: AdmissibleOptions = {},
): readonly boolean[] {
  let byKey = ADMISSIBLE.get(cell);
  if (!byKey) {
    byKey = new Map();
    ADMISSIBLE.set(cell, byKey);
  }
  const falls = options.forbidFalls ?? [];
  const bias = Number.isFinite(options.octaveBias) ? Math.round(options.octaveBias as number) : 0;
  const tonic = options.tonicMidiPc ?? 2;
  const chord = resolveFinal ? options.chordPcs ?? [] : [];
  const key = `${tonic}|${chord.join(",")}|${scale.join(",")}|${finalRel}|${resolveFinal ? 1 : 0}|${bias}|${falls.map((f) => f.join(">")).join(",")}`;
  let ok = byKey.get(key);
  if (!ok) {
    ok = [];
    for (let i = 0; i < variantCount(cell); i++) {
      const c = compileCellDetailed(cell, i, 0, 60, scale, finalRel, {
        movement: "", maSec: 1, resolveFinal, octaveBias: bias, tonicMidiPc: tonic, chordPcs: chord,
      });
      ok.push(maxLeap(c.line) <= MAX_MELODIC_LEAP && bannedFalls(c.line, falls, tonic) === 0);
    }
    byKey.set(key, ok);
  }
  return ok;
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
  private ring: { key: string; t: number; cell: string; first: boolean; before: number | undefined }[] = [];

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

  /** How many of a cell's `count` variants (those `ok` admits, when given) are free at `t`. */
  available(movement: string, cellId: string, count: number, t: number, ok?: (idx: number) => boolean): number {
    const seen = this.seen(movement, cellId);
    let n = 0;
    for (let i = 0; i < count; i++) if ((!ok || ok(i)) && (!seen || !this.isRecent(movement, cellId, i, t))) n++;
    return n;
  }

  /**
   * Pick a variant: 0 on the first pass (if `ok` admits it), else a free admitted one at random, else the least
   * recently heard admitted one.
   */
  choose(movement: string, cellId: string, count: number, t: number, rng: Rng, ok?: (idx: number) => boolean): number {
    if (!this.seen(movement, cellId) && (!ok || ok(0))) return 0;
    const free: number[] = [];
    let lru = -1;
    let lruAt = Infinity;
    for (let i = 0; i < count; i++) {
      if (ok && !ok(i)) continue;
      const at = this.last.get(VariantMemory.key(movement, cellId, i));
      if (at === undefined || t - at >= this.windowSec) free.push(i);
      else if (at < lruAt) {
        lruAt = at;
        lru = i;
      }
    }
    if (free.length > 0) return free[Math.floor(rng() * free.length)];
    return lru >= 0 ? lru : 0;
  }

  record(movement: string, cellId: string, idx: number, t: number): void {
    const key = VariantMemory.key(movement, cellId, idx);
    const cell = `${movement}\u0000${cellId}`;
    this.ring.push({ key, t, cell, first: !this.seenCells.has(cell), before: this.last.get(key) });
    this.seenCells.add(cell);
    this.last.set(key, t);
    if (this.ring.length > 512) {
      const cutoff = t - this.windowSec;
      this.ring = this.ring.filter((e) => e.t >= cutoff);
    }
  }

  /** Take back every placement planned at or after `t`: a cancelled phrase was never heard, so it stays unspent. */
  rollback(t: number): void {
    for (let e = this.ring.at(-1); e && e.t >= t; e = this.ring.at(-1)) {
      this.ring.pop();
      if (e.before === undefined) this.last.delete(e.key);
      else this.last.set(e.key, e.before);
      if (e.first) this.seenCells.delete(e.cell);
    }
  }

  /** Tuples heard within the window ending at `t` (oldest first). */
  recent(t: number): readonly string[] {
    const cutoff = t - this.windowSec;
    return this.ring.filter((e) => e.t >= cutoff).map((e) => e.key);
  }
}
