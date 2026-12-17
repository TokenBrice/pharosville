/**
 * The sequencer's building blocks: the reed-air timeline (with its anti-fatigue run cap), the note queue, the
 * air's pipe choice, and cell/movement selection.
 *
 * PURE: no Web Audio, no DOM.
 */

import { VOICE_CAP, VOICE_LANES } from "../engine/mix";
import type { Rng } from "../engine/rng";
import { LOW_REGISTER_MIDI, type FinalRel, type MoodId } from "./music-clock";
import {
  admissibleVariants,
  variantCount,
  type Cell,
  type MovementSpec,
  type ScheduledNote,
  type VariantMemory,
  type VoiceId,
} from "./score-kit";

/** At most this many music notes ring at once: the music lane's share of the engine's one voice pool. */
export const MUSIC_POLYPHONY = Math.min(VOICE_LANES.music, VOICE_CAP);

/** The air never runs unbroken past 5 min (the hard law is 6 min); every run past this gets a breath-rest. */
export const AIR_RUN_CAP_SEC = 300;
export const AIR_RUN_HARD_MAX_SEC = 360;
export const BREATH_REST_SEC: readonly [number, number] = [15, 25];
/** The air's hourly duty band the sequencer steers into. */
export const AIR_DUTY_BAND: readonly [number, number] = [0.5, 0.65];

export type AirKind = "full" | "colour";
export interface AirSegment {
  start: number;
  end: number;
  midis: readonly number[];
  kind: AirKind;
}

/** The reed air's on-spans, in time order, never overlapping. Off is the absence of a span. */
export class AirTimeline {
  private segs: AirSegment[] = [];
  private runStart = -Infinity;
  private cursor = 0;

  constructor(private readonly rng: Rng) {}

  get segments(): readonly AirSegment[] {
    return this.segs;
  }

  private push(seg: AirSegment): void {
    const last = this.segs[this.segs.length - 1];
    if (!last || seg.start > last.end + 1e-6) this.runStart = seg.start;
    this.segs.push(seg);
  }

  /** Length of the unbroken run that is sounding at `t` (0 when the air is off). */
  runLengthAt(t: number): number {
    const last = this.segs[this.segs.length - 1];
    if (!last || last.end < t - 1e-6) return 0;
    return t - this.runStart;
  }

  /**
   * Add an on-span. Whenever the unbroken run would pass AIR_RUN_CAP_SEC the air takes a 15–25 s breath-rest
   * and comes back for whatever is left of the span.
   */
  add(start: number, end: number, midis: readonly number[], kind: AirKind): void {
    const last = this.segs[this.segs.length - 1];
    let s = last ? Math.max(start, last.end) : start;
    while (end - s >= 0.5) {
      const prev = this.segs[this.segs.length - 1];
      const runStart = prev && prev.end >= s - 1e-6 ? this.runStart : s;
      const capAt = runStart + AIR_RUN_CAP_SEC;
      if (end <= capAt) {
        this.push({ start: s, end, midis, kind });
        return;
      }
      if (capAt - s >= 0.5) this.push({ start: s, end: capAt, midis, kind });
      s = capAt + BREATH_REST_SEC[0] + this.rng() * (BREATH_REST_SEC[1] - BREATH_REST_SEC[0]);
    }
  }

  /** The span sounding at `t`, if any. */
  at(t: number): AirSegment | null {
    if (this.cursor >= this.segs.length || (this.segs[this.cursor] && this.segs[this.cursor].start > t)) this.cursor = 0;
    while (this.cursor < this.segs.length && this.segs[this.cursor].end <= t) this.cursor++;
    const seg = this.segs[this.cursor];
    return seg && seg.start <= t && t < seg.end ? seg : null;
  }

  /** Fraction of [from, to) the air is on. */
  duty(from: number, to: number): number {
    if (to <= from) return 0;
    let on = 0;
    for (const s of this.segs) {
      if (s.end <= from) continue;
      if (s.start >= to) break;
      on += Math.min(s.end, to) - Math.max(s.start, from);
    }
    return on / (to - from);
  }

  /** Drop everything from `t` on (resume). */
  truncate(t: number): void {
    this.segs = this.segs.filter((s) => s.start < t).map((s) => (s.end > t ? { ...s, end: t } : s));
    this.cursor = 0;
  }

  /** Forget spans that ended before `t`. */
  prune(t: number): void {
    const keep = this.segs.findIndex((s) => s.end >= t);
    if (keep > 0) {
      this.segs = this.segs.slice(keep);
      this.cursor = 0;
    } else if (keep === -1 && this.segs.length > 1) {
      this.segs = this.segs.slice(-1);
      this.cursor = 0;
    }
  }
}

/** Notes planned ahead, handed out window by window. */
export class NoteQueue {
  private q: ScheduledNote[] = [];

  get size(): number {
    return this.q.length;
  }

  push(notes: readonly ScheduledNote[]): void {
    if (notes.length === 0) return;
    for (const n of notes) this.q.push(n);
    this.q.sort((a, b) => a.t - b.t);
  }

  /** Notes with onsets in [from, to); anything before `from` was missed and is dropped. */
  take(from: number, to: number): ScheduledNote[] {
    let i = 0;
    const out: ScheduledNote[] = [];
    while (i < this.q.length && this.q[i].t < to) {
      if (this.q[i].t >= from) out.push(this.q[i]);
      i++;
    }
    if (i > 0) this.q.splice(0, i);
    return out;
  }

  /** Forget every note planned at or after `t` (a shelter swap). */
  dropFrom(t: number): void {
    this.q = this.q.filter((n) => n.t < t);
  }

  clear(): void {
    this.q = [];
  }
}

const mod12 = (n: number): number => ((n % 12) + 12) % 12;

/** Colour pitch classes for the air: in the scale, not D or A, and never a semitone from D or A. */
export function colourCandidates(scale: readonly number[]): number[] {
  return scale.filter((p) => p !== 0 && p !== 7 && ![1, 11, 6, 8].includes(p));
}

/** A colour pipe's MIDI note, between E4 and C5. */
export function colourMidi(rel: number): number {
  return 62 + mod12(rel);
}

/**
 * The air's pipes: D3 and A3 under one or two colour pipes from the scale. Only D3 sits below G3 and no two
 * pipes are a semitone apart, so the air can never put a minor second in the low register.
 */
export function choosePipes(scale: readonly number[], rng: Rng): number[] {
  const colours = colourCandidates(scale);
  const pipes = [50, 57];
  const want = colours.length >= 2 && rng() < 0.6 ? 2 : 1;
  const pool = [...colours];
  for (let k = 0; k < want && pool.length > 0; k++) {
    const i = Math.floor(rng() * pool.length);
    const m = colourMidi(pool[i]);
    pool.splice(i, 1);
    if (pipes.some((p) => Math.abs(p - m) === 1 || (p < LOW_REGISTER_MIDI && m < LOW_REGISTER_MIDI))) continue;
    pipes.push(m);
  }
  return pipes.sort((a, b) => a - b);
}

/**
 * The one colour pipe a retained valley holds (never D or A). It prefers a colour pipe already sounding in
 * `held` (the full air before the valley), so D3–A3 simply drop out and one held pipe stays, with no new attack.
 */
export function valleyPipe(scale: readonly number[], rng: Rng, held: readonly number[] = []): number {
  const kept = held.filter((m) => m !== 50 && m !== 57 && colourCandidates(scale).includes(mod12(m - 50)));
  if (kept.length > 0) return kept[Math.floor(rng() * kept.length)];
  const colours = colourCandidates(scale);
  const rel = colours.length > 0 ? colours[Math.floor(rng() * colours.length)] : 5;
  return colourMidi(rel);
}

export interface CellPick {
  cell: Cell;
  variantIdx: number;
}

/** The flute's weight among a phase's cells (it sighs about one note-on in ten). */
export const FLUTE_WEIGHT = 1;
/**
 * How often the register seat's own voice may answer itself (instead of the strict silk ↔ tine call-and-response),
 * so a seat's lean genuinely moves the voice share. Never the same cell twice in a row.
 */
export const PREFERRED_REPEAT_CHANCE = 0.35;

export interface PickOptions {
  avoidVoice: VoiceId | null;
  allowFlute: boolean;
  avoidCell: string | null;
  /** The active scale and final: variants whose melodic line would leap past MAX_MELODIC_LEAP are skipped. */
  scale?: readonly number[];
  finalRel?: FinalRel;
  /** Kyu: the landing resolves onto the final. */
  resolveFinal?: boolean;
  /** Register-bag lean: multiplies a candidate voice's weight (default 1 for every voice). */
  voiceWeight?: (voice: VoiceId) => number;
  /** The movement's forbidden falls (MovementSpec.forbidFalls): variants taking one are skipped. */
  forbidFalls?: readonly (readonly [number, number])[];
  /** The octave lean each cell will be compiled with (the register seat's), so admissibility judges that line. */
  octaveBiasFor?: (cell: Cell) => number;
}

/**
 * Pick a cell (and its variant) for a phase: answer the previous voice (silk ↔ tine), let the flute sigh between
 * them, favour cells with the most unheard variants so the 60-minute memory never runs dry, and (given the scale)
 * only ever choose a variant whose line stays singable.
 */
export function pickCell(
  cells: readonly Cell[],
  movement: string,
  memory: VariantMemory,
  t: number,
  rng: Rng,
  opts: PickOptions,
): CellPick {
  const scale = opts.scale;
  const okOf = (c: Cell): ((i: number) => boolean) | undefined => {
    if (!scale) return undefined;
    const ok = admissibleVariants(c, scale, opts.finalRel ?? 0, !!opts.resolveFinal, {
      ...(opts.forbidFalls ? { forbidFalls: opts.forbidFalls } : {}),
      octaveBias: opts.octaveBiasFor ? opts.octaveBiasFor(c) : 0,
    });
    return (i) => ok[i] === true;
  };
  let pool = cells.filter((c) => c.voice !== "bambooFlute" || opts.allowFlute);
  if (pool.length === 0) pool = [...cells];
  // the seat's own voice may answer itself now and then (a draw only when it is the voice to avoid)
  const avoid = opts.avoidVoice;
  const keepPreferred = avoid !== null && opts.voiceWeight !== undefined && opts.voiceWeight(avoid) > 1
    && rng() < PREFERRED_REPEAT_CHANCE;
  const answer = pool.filter((c) => (keepPreferred || c.voice !== avoid) && c.id !== opts.avoidCell);
  if (answer.length > 0) pool = answer;
  const fresh = pool.filter((c) => memory.available(movement, c.id, variantCount(c), t, okOf(c)) > 0);
  if (fresh.length > 0) pool = fresh;
  const weights = pool.map((c) => {
    const free = memory.available(movement, c.id, variantCount(c), t, okOf(c));
    const unseen = memory.seen(movement, c.id) ? 1 : 3;
    return (0.5 + free) * unseen * (c.voice === "bambooFlute" ? FLUTE_WEIGHT : 1)
      * (opts.voiceWeight ? opts.voiceWeight(c.voice) : 1);
  });
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  let cell = pool[pool.length - 1];
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) {
      cell = pool[i];
      break;
    }
  }
  return { cell, variantIdx: memory.choose(movement, cell.id, variantCount(cell), t, rng, okOf(cell)) };
}

export interface ShelterInput {
  rain: number;
  fog: number;
  storm: number;
  stale: boolean;
  dewsKnown: boolean;
  psiLit: boolean;
  /** A current sea reading. Omitted (pure musical tests) reads as available. */
  seaAvailable?: boolean;
}

/**
 * The data is stale or not (yet) known: ANY missing reading — stale truth, no DEWS reading, an unlit PSI lamp or
 * no current sea — and the music shelters and the air veils itself.
 */
export function isUnavailable(input: ShelterInput): boolean {
  return input.stale || !input.dewsKnown || !input.psiLit || input.seaAvailable === false;
}

/** Weather (or missing data) that sends the music under the eaves: never a mute, a different movement. */
export function isSheltered(input: ShelterInput): boolean {
  return input.rain >= 0.12 || input.fog >= 0.35 || input.storm >= 0.45 || isUnavailable(input);
}

export function movementFits(m: MovementSpec, mood: MoodId, sheltered: boolean): boolean {
  return sheltered ? m.rainOnly === true : m.rainOnly !== true && m.moods.includes(mood);
}

/** Choose a movement for the mood and weather, preferring a change of piece when there is a choice. */
export function pickMovement(
  movements: readonly MovementSpec[],
  mood: MoodId,
  sheltered: boolean,
  current: string | null,
  rng: Rng,
): MovementSpec {
  let pool = movements.filter((m) => movementFits(m, mood, sheltered));
  if (pool.length === 0) pool = movements.filter((m) => m.rainOnly !== true);
  if (pool.length === 0) pool = [...movements];
  const weights = pool.map((m) => m.weight * (pool.length > 1 && m.id === current ? 0.35 : 1));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}
