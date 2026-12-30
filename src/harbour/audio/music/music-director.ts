/**
 * Pure score planner shared by the browser scheduler and the score simulator. Each chapter carries a key
 * through jo → ha → kyu → valley. Continuous, voice-led air and bass anchor the rolled accompaniment (B1),
 * the authored solo line (B2) and the occasional water or silk reply (C).
 *
 * Weather and missing readings move the score under the eaves at a phrase boundary. Light and season
 * can change the mood mid-chapter, but the next chapter chooses the new movement and key.
 */

import { dbToGain } from "../engine/mix";
import { streamRng, type Rng } from "../engine/rng";
import { LAYER_C_HARM_RANGE, LAYER_C_WATER_RANGE, LayerCPlanner } from "./layer-c";
import { AWAKENING_END_SEC, composeAwakening, CORE_MOVEMENTS } from "./movements-core";
import {
  bassMidiFor, isChordTone, isInKeyScale, MOVEMENT_KEYS, MusicClock, selectMood, snapToChordOrScale,
  STALE_SUSPENDED_PROGRESSION, voiceLeadChord, type ActiveChord, type ChapterKey, type ChordSpec,
  type FramePhase, type HarmonicFrame, type MoodId,
} from "./music-clock";
import { octaveBiasForSeat, RegisterBag, voiceWeightForSeat, type RegisterSeat } from "./register-bag";
import {
  compileCellDetailed,
  LANDING_SEC,
  LEAD_CEILING_MIDI,
  type Cell,
  type MovementSpec,
  type ReedAirTarget,
  ROLL_SPREAD_SEC,
  type ScheduledNote,
  VariantMemory,
  type VoiceId,
} from "./score-kit";
import {
  AirTimeline,
  isSheltered,
  isUnavailable,
  movementFits,
  MUSIC_POLYPHONY,
  NoteQueue,
  pickCell,
  pickMovement,
} from "./sequencer";

export interface DirectorInput {
  hour: number;
  night: number;
  seasons: readonly [number, number, number, number];
  storm: number;
  rain: number;
  snow: number;
  fog: number;
  attention: number;
  dewsKnown: boolean;
  psiLit: boolean;
  /** TRUE staleness (fog-veiled or stale truth), not merely "not loaded yet". */
  stale: boolean;
  /** A current sea reading; omitted (pure musical tests) reads as available. */
  seaAvailable?: boolean;
  nextBeamAt?: number | null;
  calmPsi?: boolean;
  reduced?: boolean;
  /** Nearness of the Stroll Garden (0..1): more koi-lagoon ripples in Layer C. */
  garden?: number;
  /** Pan of the Stroll Garden in the scene (-1..1): where Layer C's water ripples sit. */
  gardenPan?: number;
}

export interface PollResult {
  notes: ScheduledNote[];
  air: ReedAirTarget;
  phraseActive: boolean;
  frame: HarmonicFrame;
  nowSounding: string;
}

/** One cell placement, for the score simulation and the no-repeat audit. */
export interface CellPlay {
  t: number;
  movement: string;
  cellId: string;
  variantIdx: number;
  phase: "jo" | "ha" | "kyu";
  /** The register seat leading when the cell was placed. */
  seat: string;
}

export interface DirectorOptions {
  startSec?: number;
  onCell?: (play: CellPlay) => void;
  /** Plan Layer C's grounded counter-gestures (default false: core musical tests stay deterministic). */
  layerC?: boolean;
}

type Section = "jo" | "ha" | "kyu" | "valley";

interface TimelineEntry {
  start: number;
  end: number;
  section: Section;
  movement: MovementSpec;
  key: ChapterKey;
  tonicMidiPc: number;
}

export const JO_SEC: readonly [number, number] = [30, 55];
export const HA_SEC: readonly [number, number] = [90, 160];
export const VALLEY_SEC: readonly [number, number] = [14, 24];
export const VALLEY_ATTENTION_EXTRA_SEC = 8;
export const KYU_RITARD = 1.2;
/** Ha's ma between cells runs a little longer than the movement's base ma. */
export const HA_MA_SCALE = 1.15;
/** The sheltered movement plays 2 dB under the others. */
export const SHELTER_DB = -2;
/** A poll arriving this far past the planned score (a long hidden tab) restarts gracefully instead. */
export const RESUME_GAP_SEC = 90;
/** The longest a foreground silence may last before a lone dew note falls into it. */
export const DEW_GAP_SEC = 10;
/** Weather or missing data moves the music within this long (at the end of the cell now sounding). */
export const SHELTER_SWAP_SEC = 12;
/** A shelter swap never follows another this soon (a threshold flickering in the feed). */
export const SHELTER_SWAP_COOLDOWN_SEC = 30;
/** How often the flute may join a phase (per jo / ha), and how many flute cells one ha may hold. */
export const FLUTE_CHANCE = 0.95;
export const HA_FLUTE_MAX = 6;
/** Steer by sounding seconds so a held arc counts for more than a quick pluck. */
export const FLUTE_STEER_MIN_SEC = 45;
export const FLUTE_STEER_LOW = 0.28;
export const FLUTE_STEER_HIGH = 0.48;
export const FLUTE_STEER_BOOST = 2.4;

const HOUR_SEC = 3600;
const OPENING_PAD_SEC = 0.05;
const OPENING_ACCOMP_SEC = 6;
const mod12 = (n: number): number => ((n % 12) + 12) % 12;
const rubsAny = (m: number, avoid: readonly number[]): boolean => avoid.some((a) => { const d = mod12(m - a); return d === 1 || d === 11; });
const foldInto = (m: number, [lo, hi]: readonly [number, number]): number => {
  let x = m;
  while (x > hi) x -= 12;
  while (x < lo) x += 12;
  return x;
};

const MOOD_AIR: Readonly<Record<MoodId, { gain: number; darkness: number }>> = {
  dawn: { gain: 0.62, darkness: 0.25 },
  noon: { gain: 0.58, darkness: 0.18 },
  dusk: { gain: 0.60, darkness: 0.50 },
  winter: { gain: 0.56, darkness: 0.58 },
};

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/** Motific memory: contours kept, the chance a valley recalls one, and how much slower it returns. */
interface Motif { chapter: number; t: number; recalledAt: number | null; steps: number[]; gaps: number[] }
export const MOTIF_KEEP = 6, MOTIF_RECALL_CHANCE = 0.55, MOTIF_SLOW = 1.25;
const between = (rng: Rng, [a, b]: readonly [number, number]): number => a + rng() * (b - a);

export class MusicDirector {
  readonly clock: MusicClock;
  readonly memory = new VariantMemory();
  private readonly movements: MovementSpec[];
  private readonly rng: Rng;
  private readonly noteRng: Rng;
  private readonly air: AirTimeline;
  private readonly queue = new NoteQueue();
  private readonly onCell: ((play: CellPlay) => void) | undefined;
  private readonly sessionStart: number;
  private readonly registerBag: RegisterBag;
  private readonly layerC: LayerCPlanner | null;

  private input: DirectorInput | null = null;
  private started = false;
  private cursor: number;
  private next: Section = "jo";
  private movement: MovementSpec | null = null;
  private chapter = 0;
  private key = MOVEMENT_KEYS["dawn-ink"];
  private progression: readonly ChordSpec[] = [];
  private chordIndex = 0;
  private readonly harmonyRng: Rng;
  private readonly accompRng: Rng;
  private firstChordAt = Infinity;
  private awakening: { subtle: boolean } | null = { subtle: false };
  private resumeCount = 0;
  private lastVoice: VoiceId | null = null;
  private lastCell: string | null = null;
  private lastFgEnd: number;
  private timeline: TimelineEntry[] = [];
  /** Whole cells govern shelter swaps, even when a cell contains a rest. */
  private cellSpans: [number, number][] = [];
  private inValley = false;
  private lastSwap = -Infinity;
  /** A resumed jo keeps the seat that was leading (no rotation for an interrupted chapter). */
  private keepSeat = false;
  /** A shelter swap's cut not yet reached: no Layer C note may land at or after it until it passes. */
  private pendingCut: number | null = null;
  /** Pitched notes drive polyphony. Only foreground intervals count as active melody. */
  private spans: [start: number, end: number, foreground: boolean][] = [];
  /** Started bass-drone windows (including their 450 ms release tail) so shelter cuts never crossfade a semitone apart. */
  private bassSpans: [start: number, end: number, midi: number][] = [];
  /** Foreground notes placed (onset, flute?): the flute's hourly steering. */
  private fgLog: { t: number; dur: number; flute: boolean }[] = [];
  /** Motific memory: short completed ha phrase contours (semitones from their first note, onset gaps) by chapter. */
  private motifs: Motif[] = [];
  private readonly motifRng: Rng;
  /** The last poll's window: its start tells a long hidden gap, its end what has been handed out. */
  private lastPollFrom = Infinity;
  private handedTo = -Infinity;
  /** Placements planned but not yet handed out: `onCell` hears of a cell only once it plays. */
  private pendingPlays: CellPlay[] = [];

  constructor(
    private readonly daySeed: number,
    movements: readonly MovementSpec[] = CORE_MOVEMENTS,
    options: DirectorOptions = {},
  ) {
    this.movements = [...movements];
    this.sessionStart = options.startSec ?? 0;
    this.cursor = this.sessionStart;
    this.lastFgEnd = this.sessionStart;
    this.onCell = options.onCell;
    this.rng = streamRng(daySeed, "music:director");
    this.noteRng = streamRng(daySeed, "music:humanize");
    this.harmonyRng = streamRng(daySeed, "music:air");
    this.accompRng = streamRng(daySeed, "music:accomp");
    this.motifRng = streamRng(daySeed, "music:motif");
    this.air = new AirTimeline();
    this.clock = new MusicClock(daySeed, "dawn", this.sessionStart);
    this.registerBag = new RegisterBag(daySeed);
    this.layerC = options.layerC === true ? new LayerCPlanner(daySeed) : null;
  }

  /** Add movements (Phase 2B); ids must be new. */
  registerMovements(extra: readonly MovementSpec[]): void {
    for (const m of extra) {
      if (this.movements.some((x) => x.id === m.id)) throw new Error(`movement "${m.id}" is already registered`);
      this.movements.push(m);
    }
  }

  get registered(): readonly MovementSpec[] {
    return this.movements;
  }

  /** The lead's current register seat (rotation by chapter). */
  get registerSeat(): RegisterSeat {
    return this.registerBag.current;
  }

  /** The movement the score is playing at `t` (null before anything is planned). */
  movementAt(t: number): string | null {
    return this.entryAt(t)?.movement.id ?? null;
  }

  keyAt(t: number): ChapterKey {
    return this.entryAt(t)?.key ?? this.key;
  }

  tonicAt(t: number): number {
    return this.entryAt(t)?.tonicMidiPc ?? this.key.tonicMidiPc;
  }

  scaleAt(t: number): readonly number[] {
    return this.keyAt(t).scale;
  }

  chordAt(t: number): ActiveChord | undefined {
    return this.air.at(t)?.chord;
  }

  poll(fromSec: number, toSec: number, input: DirectorInput): PollResult {
    this.input = input;
    const mood = selectMood(input.hour, input.seasons, input.fog, input.rain);
    if (!this.started) {
      this.started = true;
      this.clock.jumpTo(mood, fromSec);
      if (fromSec > this.cursor) this.cursor = fromSec;
    } else {
      this.clock.setMood(mood);
      if (fromSec - this.lastPollFrom > RESUME_GAP_SEC) this.resetForResume(fromSec);
      else {
        // a shelter swap's cut has passed: Layer C restarts from it, in the new movement's frame
        if (this.pendingCut !== null && fromSec >= this.pendingCut) {
          this.layerC?.reset(this.pendingCut);
          this.pendingCut = null;
        }
        this.maybeShelterSwap(fromSec, input);
      }
    }
    this.lastPollFrom = fromSec;
    while (this.cursor <= toSec) this.planNext();
    if (isUnavailable(input)) this.dropRecalls();

    // Hand the first target to the scheduler in the opening lookahead, timed to the pad's actual onset.
    const airTime = fromSec < this.firstChordAt && this.firstChordAt < toSec ? this.firstChordAt : fromSec;
    const air = this.airTarget(airTime, input);
    const phraseActive = this.spans.some(([a, b, fg]) => fg && a <= fromSec && fromSec < b);
    const frame = this.frameAt(fromSec, air, input, phraseActive, this.chordAt(airTime));
    if (this.layerC) {
      const planned = this.layerC.poll(fromSec, toSec, {
        frame,
        attention: input.attention,
        reduced: !!input.reduced,
        velScale: this.velScale(input),
        ...(input.gardenPan !== undefined ? { gardenPan: input.gardenPan } : {}),
        gardenWeight: input.garden !== undefined ? 0.6 + 1.4 * clamp01(input.garden) : 1,
        unavailable: isUnavailable(input),
      });
      const cut = this.pendingCut;
      const layerNotes: ScheduledNote[] = [];
      for (const n of planned) {
        // nothing of the old movement's frame lands past a shelter cut, and Layer C leaves a voice free
        if (n.t < this.firstChordAt - OPENING_PAD_SEC + OPENING_ACCOMP_SEC || (cut !== null && n.t >= cut)) continue;
        if (this.voicesAt(n.t) >= MUSIC_POLYPHONY - 1) continue;
        this.spans.push([n.t, n.t + n.dur, false]);
        layerNotes.push(n);
      }
      this.queue.push(layerNotes);
    }
    const notes: ScheduledNote[] = [];
    for (const n of this.queue.take(fromSec, toSec)) {
      if (n.cellId.startsWith("layer-c-") && !this.settleLayerC(n, air)) continue;
      notes.push(n);
    }
    this.handedTo = Math.max(this.handedTo, toSec);
    while (this.pendingPlays.length > 0 && this.pendingPlays[0]!.t < toSec) {
      const play = this.pendingPlays.shift()!;
      this.onCell?.(play);
    }
    this.prune(fromSec);
    return { notes, air, phraseActive, frame, nowSounding: this.nowSounding(fromSec, input) };
  }

  /**
   * A Layer C note at its onset: dropped when its movement is no longer the one playing there (a burst tail across
   * a chapter boundary), otherwise re-snapped into the scale in force with no semitone against the air (the air
   * now and at its onset), folded back into its own register. False: drop it.
   */
  private settleLayerC(n: ScheduledNote, air: ReedAirTarget): boolean {
    const mv = this.movementAt(n.t);
    if (mv !== null && n.movement !== mv) return false;
    const { scale, tonicMidiPc } = this.keyAt(n.t);
    const chord = this.chordAt(n.t);
    const avoid = [...new Set([...air.midis, ...(this.air.at(n.t)?.midis ?? [])])];
    if ((isInKeyScale(n.midi, tonicMidiPc, scale) || (chord && isChordTone(n.midi, chord))) && !rubsAny(n.midi, avoid)) return true;
    const range = n.voice === "waterHarp" ? LAYER_C_WATER_RANGE : LAYER_C_HARM_RANGE;
    n.midi = foldInto(snapToChordOrScale(n.midi, tonicMidiPc, scale, chord?.pcs, avoid), range);
    return !rubsAny(n.midi, avoid);
  }

  /** Pitched music notes sounding at `t` (planned or handed out). */
  private voicesAt(t: number): number {
    let k = 0;
    for (const [a, b] of this.spans) if (a <= t && t < b) k++;
    return k;
  }

  /** Into the queue: the polyphony spans and the flute's hourly tally follow every Layer B note. */
  private enqueue(notes: readonly ScheduledNote[]): void {
    for (const n of notes) {
      if (n.voice !== "baren") this.spans.push([n.t, n.t + n.dur, n.isForeground]);
      if (n.isForeground) this.fgLog.push({ t: n.t, dur: n.dur, flute: n.voice === "bambooFlute" });
    }
    this.queue.push(notes);
  }

  /** The flute's steering for a cell placed at `t`: +1 boost, −1 suppress, 0 leave it be. */
  private fluteSteer(t: number): -1 | 0 | 1 {
    const hour = Math.floor((t - this.sessionStart) / HOUR_SEC);
    const from = this.sessionStart + hour * HOUR_SEC;
    let total = 0;
    let flute = 0;
    for (const e of this.fgLog) {
      const seconds = Math.min(t, e.t + e.dur) - Math.max(from, e.t);
      if (seconds <= 0) continue;
      total += seconds;
      if (e.flute) flute += seconds;
    }
    if (total < FLUTE_STEER_MIN_SEC) return 0;
    const share = flute / total;
    return share < FLUTE_STEER_LOW ? 1 : share > FLUTE_STEER_HIGH ? -1 : 0;
  }

  /**
   * Forget what was planned from `t` on (a shelter cut, a resume). Phrases never handed out were never heard: their
   * variants, contours and recalls are given back.
   */
  private truncatePlanned(t: number, unheardFrom: number): void {
    this.queue.dropFrom(t);
    this.spans = this.spans.filter(([a]) => a < t);
    this.bassSpans = this.bassSpans.filter(([a]) => a < t);
    this.fgLog = this.fgLog.filter((e) => e.t < t);
    this.air.truncate(t);
    this.timeline = this.timeline.filter((e) => e.start < t).map((e) => (e.end > t ? { ...e, end: t } : e));
    this.cellSpans = this.cellSpans.filter(([a]) => a < t).map(([a, b]): [number, number] => [a, Math.min(b, t)]);
    this.memory.rollback(unheardFrom);
    this.pendingPlays = this.pendingPlays.filter((p) => p.t < unheardFrom);
    this.motifs = this.motifs.filter((m) => m.t < unheardFrom);
    this.unrecall(unheardFrom);
  }

  private unrecall(from: number): void {
    for (const m of this.motifs) if (m.recalledAt !== null && m.recalledAt >= from) m.recalledAt = null;
  }

  /** A remembered phrase never sounds under missing data, even one planned while the readings were still good. */
  private dropRecalls(): void {
    const dropped = this.queue.dropCell("valley-recall");
    if (dropped.length === 0) return;
    this.spans = this.spans.filter(([a, b, fg]) => !fg || !dropped.some((n) => n.t === a && n.t + n.dur === b));
    this.fgLog = this.fgLog.filter((e) => e.flute || !dropped.some((n) => n.t === e.t && n.dur === e.dur));
    this.unrecall(dropped[0]!.t);
  }

  /** Notes handed out but never begun (a short pause): back into the score, to be handed out again. */
  requeue(notes: readonly ScheduledNote[]): void {
    this.queue.push(notes);
  }

  /**
   * Restart after a long hidden gap: drop whatever was planned past `atSec` and open with a fresh, softer
   * Awakening, so nothing resumes mid-phrase.
   */
  resetForResume(atSec: number): void {
    this.truncatePlanned(atSec, this.handedTo);
    this.queue.clear();
    this.pendingCut = null;
    this.inValley = false;
    // the interrupted chapter's seat keeps leading the fresh Awakening (the bag only advances at a chapter's end)
    this.keepSeat = true;
    this.cursor = atSec;
    this.next = "jo";
    this.lastFgEnd = atSec;
    this.lastVoice = null;
    this.layerC?.reset(atSec);
    this.resumeCount++;
    this.awakening = { subtle: true };
    if (this.input) this.clock.jumpTo(selectMood(this.input.hour, this.input.seasons, this.input.fog, this.input.rain), atSec);
  }

  /**
   * The weather (or the data) moved the music under the eaves, or back out: drop whatever was planned past the
   * end of the cell now sounding (at most SHELTER_SWAP_SEC away) and open a new chapter of a fitting movement
   * there. Notes already ringing finish naturally.
   */
  private maybeShelterSwap(fromSec: number, input: DirectorInput): void {
    const m = this.movement;
    if (!m || fromSec - this.lastSwap < SHELTER_SWAP_COOLDOWN_SEC) return;
    if ((m.rainOnly === true) === isSheltered(input)) return;
    let cut = fromSec;
    for (const [a, b] of this.cellSpans) if (a <= fromSec && fromSec < b) cut = Math.max(cut, b);
    cut = Math.min(cut, fromSec + SHELTER_SWAP_SEC);
    this.lastSwap = cut;
    this.pendingCut = cut;
    this.truncatePlanned(cut, Math.max(cut, this.handedTo));
    this.lastFgEnd = Math.min(this.lastFgEnd, cut);
    this.cursor = cut;
    this.next = "jo";
    this.chapter++;
    this.movement = pickMovement(this.movements, this.clock.mood, isSheltered(input), m.id, this.rng);
    this.lastCell = null;
  }

  // --- planning -------------------------------------------------------------------------------------------------

  private planNext(): void {
    const input = this.input;
    if (!input) return;
    const start = this.cursor;
    const section = this.next;
    this.clock.phraseBoundary(start);
    this.ensureMovement(input, section === "jo");
    const movement = this.movement as MovementSpec;
    let end: number;
    switch (section) {
      case "jo":
        end = this.planJo(start, movement, input);
        this.next = "ha";
        break;
      case "ha":
        end = this.planHa(start, movement);
        this.next = "kyu";
        break;
      case "kyu":
        end = this.planKyu(start, movement, input);
        this.next = "valley";
        break;
      case "valley":
        end = this.planValley(start, movement, input);
        this.next = "jo";
        this.chapter++;
        break;
    }
    this.timeline.push({ start, end, section, movement, key: this.key, tonicMidiPc: this.key.tonicMidiPc });
    if (this.timeline.length > 48) this.timeline.splice(0, this.timeline.length - 48);
    this.cursor = Math.max(end, start + 0.5);
  }

  /**
   * Keep (or change) the movement. Shelter changes (weather, stale or unknown data) swap at once; a movement that
   * merely no longer suits the MOOD plays its chapter out and changes at the next chapter's start.
   */
  private ensureMovement(input: DirectorInput, chapterStart: boolean): void {
    const sheltered = isSheltered(input);
    const mood = this.clock.mood;
    const m = this.movement;
    const shelterMismatch = !!m && (m.rainOnly === true) !== sheltered;
    if (!m || shelterMismatch || (chapterStart && !movementFits(m, mood, sheltered))) {
      this.movement = pickMovement(this.movements, mood, sheltered, m?.id ?? null, this.rng);
      this.lastCell = null;
    } else if (chapterStart && this.chapter > 0 && this.rng() < 0.5) {
      this.movement = pickMovement(this.movements, mood, sheltered, m.id, this.rng);
    }
    if (chapterStart || shelterMismatch) {
      const movement = this.movement as MovementSpec;
      this.key = MOVEMENT_KEYS[movement.id] ?? MOVEMENT_KEYS["dawn-ink"];
      const choices = this.key.progressions;
      this.progression = isUnavailable(input) ? STALE_SUSPENDED_PROGRESSION
        : choices[Math.floor(this.harmonyRng() * choices.length)];
      this.chordIndex = 0;
      this.clock.setKey(this.key);
      if (!this.keepSeat) this.registerBag.pickMatching(this.key.leadVoice);
      this.keepSeat = false;
    }
  }

  private velScale(input: DirectorInput): number {
    return isSheltered(input) ? dbToGain(SHELTER_DB) : 1;
  }

  /** Lay cells end to end from `t` until `until`, each followed by a ma; returns where the section ends. */
  private fillCells(
    phase: "jo" | "ha" | "kyu",
    cells: readonly Cell[],
    movement: MovementSpec,
    t0: number,
    until: number,
    maScale: number,
    fluteMax: number,
    velScale: number,
    openingFlute: readonly Cell[] = [],
  ): number {
    let t = t0;
    let fluteLeft = fluteMax;
    const { scale, tonicMidiPc, finalRel } = this.key;
    const seat = this.registerBag.current;
    while (t < until) {
      const steer = this.fluteSteer(t);
      const chordPcs = this.chordAt(t)?.pcs ?? [];
      const force = t === t0 && openingFlute.length > 0;
      const pick = pickCell(force ? openingFlute : cells, movement.id, this.memory, t, this.rng, {
        tonicMidiPc, chordPcs,
        avoidVoice: this.lastVoice,
        allowFlute: force || (fluteLeft > 0 && steer >= 0),
        avoidCell: this.lastCell,
        scale,
        finalRel,
        voiceWeight: (v) => voiceWeightForSeat(v, seat) * (v === "bambooFlute" && steer > 0 ? FLUTE_STEER_BOOST : 1),
        ...(movement.forbidFalls ? { forbidFalls: movement.forbidFalls } : {}),
        octaveBiasFor: (c) => octaveBiasForSeat(c.voice, seat),
      });
      const compiled = compileCellDetailed(pick.cell, pick.variantIdx, t, movement.bpm, scale, finalRel, {
        movement: movement.id, tonicMidiPc, chordPcs,
        maSec: between(this.rng, movement.maRangeSec),
        velScale,
        rng: this.noteRng,
        octaveBias: octaveBiasForSeat(pick.cell.voice, seat),
        ...(movement.rubato ? { rubato: movement.rubato } : {}),
      });
      if (t > t0 && compiled.endSec > until + 8) break;
      this.place(phase, movement, pick.cell, pick.variantIdx, t, compiled.notes, compiled.endSec);
      if (pick.cell.voice === "bambooFlute") fluteLeft--;
      t = compiled.endSec + between(this.rng, movement.maRangeSec) * maScale;
    }
    return t;
  }

  private place(
    phase: "jo" | "ha" | "kyu",
    movement: MovementSpec,
    cell: Cell,
    variantIdx: number,
    t: number,
    notes: readonly ScheduledNote[],
    endSec: number,
  ): void {
    this.memory.record(movement.id, cell.id, variantIdx, t);
    if (phase === "ha") this.remember(notes, t);
    this.pendingPlays.push({ t, movement: movement.id, cellId: cell.id, variantIdx, phase, seat: this.registerBag.current.id });
    // Keep an entire low phrase together above the drone's 38–49 range, including its crossfade.
    const lift = notes.some((n) => n.midi <= 50);
    let prev: ScheduledNote | undefined;
    for (const n of notes) {
      if (lift && n.midi + 12 <= LEAD_CEILING_MIDI) n.midi += 12;
      // the lift may bring one tone of a roll onto another: the later one takes the octave below
      if (lift && n.orn === "r" && notes.some((o) => o.orn === "r" && o.midi === n.midi && n.t > o.t && n.t - o.t < 3 * ROLL_SPREAD_SEC)) n.midi -= 12;
      n.layer = "B2";
      n.isForeground = true;
      if (n.voice === "bambooFlute" && prev?.voice === "bambooFlute" && n.t - prev.t - prev.dur <= 0.15
        && (n.orn === "p" || Math.abs(n.midi - prev.midi) <= 5)) n.prevMidi = prev.midi;
      prev = n;
    }
    this.enqueue(notes);
    this.cellSpans.push([t, endSec]);
    for (const n of notes) if (n.isForeground) this.lastFgEnd = Math.max(this.lastFgEnd, n.t + n.dur);
    this.lastVoice = cell.voice;
    this.lastCell = cell.id;
  }

  /** Extend the section to a chord boundary, retaining the last audible voicing even across a shelter cut. */
  private planChords(start: number, until: number, movement: MovementSpec, valley = false): ActiveChord[] {
    const slow = valley || movement.id === "snow-stillness";
    const chords: ActiveChord[] = [];
    const velScale = this.velScale(this.input as DirectorInput);
    const soft = movement.id === "rain-stone-garden" || isUnavailable(this.input as DirectorInput);
    // Fit whole chords inside a valley's chosen length, including its attention allowance.
    const count = Math.ceil((until - start) / 9);
    let t = start;
    while (t < until) {
      const spec = this.progression[this.chordIndex++ % this.progression.length];
      const previous = this.air.segments.at(-1)?.chord;
      // Voice-lead above G3 (55) so the voice leader's own minor-second penalty keeps the low register open
      // without needing an unguarded post-voicing octave lift that can create E4–F4 clusters.
      const voiced = voiceLeadChord(spec, previous?.voicing ?? [], [55, 76]);
      const voicing = valley ? [voiced[0], voiced[Math.floor(voiced.length / 2)], voiced[voiced.length - 1]] : [...voiced];
      // The old drone rings through the change (and across shelter cuts). Use a chord inversion if roots would beat a semitone apart.
      const clashesBass = (m: number) =>
        (previous !== undefined && Math.abs(previous.bassMidi - m) === 1)
        || this.bassSpans.some(([, endAt, prev]) => endAt > t && Math.abs(prev - m) === 1);
      let bassMidi = spec.bassMidi ?? bassMidiFor(spec.rootPc);
      if (clashesBass(bassMidi)) {
        bassMidi = spec.pcs.map(bassMidiFor).find((m) => !clashesBass(m)) ?? bassMidi;
      }
      voicing.sort((a, b) => a - b);
      // Keep the first chord through the opening accompaniment roll at six seconds.
      const minDuration = t === this.firstChordAt ? OPENING_ACCOMP_SEC + 0.45 : slow ? 6 : 4.5;
      // a chord with its own length (a held tonic, a brief passing colour) keeps it, within the section's bounds
      const drawn = between(this.harmonyRng, [minDuration, slow ? 9 : 7.5]);
      const nextChordAt = valley
        ? chords.length + 1 === count ? until : start + (until - start) * (chords.length + 1) / count
        : t + (spec.durationSec ? Math.max(minDuration, Math.min(slow ? 12 : 10, spec.durationSec)) : drawn);
      const chord: ActiveChord = {
        symbol: spec.symbol, rootPc: spec.rootPc, pcs: spec.pcs, quality: spec.quality, voicing, bassMidi,
        inversion: Math.max(0, spec.pcs.indexOf(mod12(voicing[0]))), startedAt: t, nextChordAt,
      };
      this.air.add(t, nextChordAt, voicing, valley ? "colour" : "full", chord);
      chords.push(chord);
      t = nextChordAt;
    }
    // triggerWarmBass appends its own 450 ms equal-power release tail after `dur`, so pass hold only.
    this.enqueue(chords.map((chord) => {
      const startAt = Math.max(chord.startedAt, 0.08);
      const dur = Math.max(0.5, chord.nextChordAt - startAt);
      this.bassSpans.push([startAt, startAt + dur + 0.45, chord.bassMidi]);
      return {
        t: startAt, dur,
        voice: "warmBass", midi: chord.bassMidi, vel: (valley ? 0.36 : 0.52) * velScale * (soft ? 0.8 : 1),
        pan: 0, isForeground: false, layer: "bass", movement: movement.id, cellId: "bass-drone",
      };
    }));
    return chords;
  }

  private planAccomp(
    start: number, end: number, movement: MovementSpec, chords: readonly ActiveChord[], velScale: number, isValley: boolean,
    contour: "jo" | "ha" | "kyu" | null = null,
  ): void {
    const rng = this.accompRng;
    const sparse = movement.id === "snow-stillness" || movement.id === "rain-stone-garden";
    const interval: readonly [number, number] = isValley ? [4.5, 7.5] : sparse ? [3.2, 5.2] : [2, 3.4];
    let index = 0;
    for (let t = start; t < end; t += between(rng, interval)) {
      while (index + 1 < chords.length && chords[index].nextChordAt <= t) index++;
      // Leave room for the second attack. A roll near a change can lean into the next chord.
      if (chords[index].nextChordAt - t < 0.15 && t > start) {
        if (index + 1 === chords.length) break;
        t = chords[++index].startedAt;
      }
      if (this.voicesAt(t) >= MUSIC_POLYPHONY - 5) continue;
      const chord = chords[index];
      const voice = rng() < 0.65 ? "feltTine" : "silkPluck";
      const flute = this.fgLog.some((e) => e.flute && e.t <= t && e.t + e.dur > t);
      const candidates = [...new Set(chord.voicing.map((m) => foldInto(m, [55, 76])))].filter((m) => !rubsAny(m, chord.voicing));
      // A sparse valley voicing can leave just one safe colour. Borrow the other tones from its chord.
      if (candidates.length < 2) {
        for (const pc of chord.pcs) {
          const m = foldInto(60 + pc, [55, 76]);
          if (!candidates.includes(m) && !rubsAny(m, chord.voicing)) candidates.push(m);
        }
      }
      const count = 2 + Math.floor(rng() * 3);
      const notes: ScheduledNote[] = [];
      let at = t;
      while (candidates.length && notes.length < count && at < chord.nextChordAt) {
        const [midi] = candidates.splice(Math.floor(rng() * candidates.length), 1);
        if (notes.some((n) => rubsAny(midi, [n.midi]))) continue;
        notes.push({
          t: at, dur: between(rng, [3.2, 5.4]), voice, midi,
          vel: (0.24 + rng() * 0.12) * velScale * (flute ? 0.78 : 1),
          pan: between(rng, voice === "feltTine" ? [-0.10, 0.48] : [-0.56, -0.14]),
          isForeground: false, layer: "B1", movement: movement.id, cellId: "b1-accomp",
        });
        at += between(rng, [0.06, 0.15]);
      }
      if (notes.length < 2) continue;
      // the roll's contour follows the frame: jo opens upward and unhurried, kyu folds downward and closer, ha as drawn
      if (contour === "jo" || contour === "kyu") {
        const up = contour === "jo", rawSpan = notes[notes.length - 1]!.t - t;
        const maxSpan = Math.max(0, chord.nextChordAt - 0.02 - t);
        const spread = rawSpan > 1e-6 ? Math.min(up ? 1.25 : 0.7, maxSpan / rawSpan) : 0;
        const midis = notes.map((n) => n.midi).sort((a, b) => (up ? a - b : b - a));
        for (const [k, n] of notes.entries()) {
          n.midi = midis[k]!;
          n.t = t + (n.t - t) * spread;
        }
      }
      this.enqueue(notes);
    }
  }

  private planJo(start: number, movement: MovementSpec, input: DirectorInput): number {
    const until = start + between(this.rng, JO_SEC);
    const vel = this.velScale(input);
    const initial = this.awakening?.subtle === false;
    // every Awakening, the first or a resumed one, opens on its pad alone: the accompaniment joins it later
    const opening = this.awakening !== null;
    if (opening) this.firstChordAt = start + OPENING_PAD_SEC;
    const chords = this.planChords(opening ? this.firstChordAt : start, until, movement);
    let t = start;
    let openingFlute: Cell[] = [];
    if (this.awakening) {
      const subtle = this.awakening.subtle;
      this.awakening = null;
      const beam = input.calmPsi === false || input.reduced ? null : (input.nextBeamAt ?? null);
      const notes = composeAwakening(
        (this.daySeed ^ Math.imul(this.resumeCount, 0x85ebca6b)) >>> 0,
        this.key.scale, this.key.finalRel, beam, start, this.key.tonicMidiPc,
      );
      for (const n of notes) {
        if (n.isForeground && !n.layer) n.layer = "B2";
        if (n.midi > LEAD_CEILING_MIDI && n.orn !== "h") n.midi -= 12;
        if (subtle) n.vel *= n.voice === "baren" ? 0.55 : 0.8;
      }
      this.enqueue(notes);
      const end = Math.max(...notes.map((n) => n.t + n.dur));
      this.cellSpans.push([start, end]); // from the opening stroke: the first reading to arrive never cuts the phrase off
      this.lastFgEnd = Math.max(this.lastFgEnd, end);
      this.lastVoice = "silkPluck";
      if (initial) openingFlute = [...movement.jo, ...movement.ha].filter((c) => c.voice === "bambooFlute");
      t = openingFlute.length ? start + between(this.rng, [12, 18])
        : start + AWAKENING_END_SEC + between(this.rng, movement.maRangeSec) * 0.6;
    }
    const filled = this.fillCells("jo", movement.jo, movement, t, until, 1.3, this.rng() < FLUTE_CHANCE ? 2 : 0, vel, openingFlute);
    chords.push(...this.planChords(chords.at(-1)!.nextChordAt, filled, movement));
    const end = chords.at(-1)!.nextChordAt;
    this.planAccomp(opening ? start + OPENING_ACCOMP_SEC : start, end, movement, chords, vel, false, "jo");
    return end;
  }

  private planHa(start: number, movement: MovementSpec): number {
    const vel = this.velScale(this.input as DirectorInput);
    const until = start + between(this.rng, HA_SEC);
    const chords = this.planChords(start, until, movement);
    const fluteMax = this.rng() < FLUTE_CHANCE ? HA_FLUTE_MAX : 0;
    const filled = this.fillCells("ha", movement.ha, movement, start, until, HA_MA_SCALE, fluteMax, vel);
    chords.push(...this.planChords(chords.at(-1)!.nextChordAt, filled, movement));
    const end = chords.at(-1)!.nextChordAt;
    this.planAccomp(start, end, movement, chords, vel, false, "ha");
    return end;
  }

  private planKyu(start: number, movement: MovementSpec, input: DirectorInput): number {
    const vel = this.velScale(input);
    const { scale, tonicMidiPc, finalRel } = this.key;
    const chords = this.planChords(start, start + 0.01, movement);
    let t = start;
    if (this.rng() < 0.35) {
      t = this.fillCells("kyu", movement.kyu, movement, t, t + 0.01, 1, 0, vel);
      chords.push(...this.planChords(chords.at(-1)!.nextChordAt, t + 0.01, movement));
    }
    const seat = this.registerBag.current;
    const chordPcs = this.chordAt(t)?.pcs ?? [];
    const pick = pickCell(movement.kyu, movement.id, this.memory, t, this.rng, {
      tonicMidiPc, chordPcs,
      avoidVoice: this.lastVoice,
      allowFlute: false,
      avoidCell: this.lastCell,
      scale,
      finalRel,
      resolveFinal: true,
      voiceWeight: (v) => voiceWeightForSeat(v, seat),
      ...(movement.forbidFalls ? { forbidFalls: movement.forbidFalls } : {}),
      octaveBiasFor: (c) => octaveBiasForSeat(c.voice, seat),
    });
    const opts = {
      movement: movement.id, tonicMidiPc, chordPcs,
      maSec: between(this.rng, movement.maRangeSec),
      ritard: KYU_RITARD,
      resolveFinal: true,
      landingSec: between(this.rng, LANDING_SEC),
      velScale: vel,
      octaveBias: octaveBiasForSeat(pick.cell.voice, seat),
      ...(movement.rubato ? { rubato: movement.rubato } : {}),
    };
    const humanize = this.noteRng();
    const humanRng = streamRng((this.daySeed ^ Math.floor(humanize * 0xffffffff)) >>> 0, "music:kyu");
    let compiled = compileCellDetailed(pick.cell, pick.variantIdx, t, movement.bpm, scale, finalRel, { ...opts, rng: humanRng });
    const natural = compiled.landingT;
    const beam = input.nextBeamAt ?? null;
    let landingAt: number | undefined;
    if (input.calmPsi && !input.reduced && beam !== null && natural !== null && beam > natural && beam <= natural + 12) {
      landingAt = beam;
      const again = streamRng((this.daySeed ^ Math.floor(humanize * 0xffffffff)) >>> 0, "music:kyu");
      compiled = compileCellDetailed(pick.cell, pick.variantIdx, t, movement.bpm, scale, finalRel, {
        ...opts,
        landingAt,
        rng: again,
      });
    }
    chords.push(...this.planChords(chords.at(-1)!.nextChordAt, compiled.endSec, movement));
    const landingChord = compiled.landingT !== null ? this.chordAt(compiled.landingT) : undefined;
    if (landingChord && landingChord.pcs.join(",") !== chordPcs.join(",")) {
      const again = streamRng((this.daySeed ^ Math.floor(humanize * 0xffffffff)) >>> 0, "music:kyu");
      compiled = compileCellDetailed(pick.cell, pick.variantIdx, t, movement.bpm, scale, finalRel, {
        ...opts,
        chordPcs: landingChord.pcs,
        ...(landingAt !== undefined ? { landingAt } : {}),
        rng: again,
      });
      chords.push(...this.planChords(chords.at(-1)!.nextChordAt, compiled.endSec, movement));
    }
    this.place("kyu", movement, pick.cell, pick.variantIdx, t, compiled.notes, compiled.endSec);
    const end = chords.at(-1)!.nextChordAt;
    this.planAccomp(start, end, movement, chords, vel, false, "kyu");
    return end;
  }

  /** Keep each chapter's first ha phrase contour (3–6 pitched notes), for the last MOTIF_KEEP chapters. */
  private remember(notes: readonly ScheduledNote[], t: number): void {
    const line = notes.filter((n) => n.midi > 0).slice(0, 6);
    if (line.length < 3 || this.motifs.at(-1)?.chapter === this.chapter) return;
    this.motifs.push({
      chapter: this.chapter, t, recalledAt: null,
      steps: line.map((n, k) => (k ? n.midi - line[k - 1]!.midi : 0)), gaps: line.map((n, k) => (k ? n.t - line[k - 1]!.t : 0)),
    });
    if (this.motifs.length > MOTIF_KEEP) this.motifs.shift();
  }

  /**
   * Motific memory in a valley: a phrase heard in an EARLIER chapter returns once, inverted, slower and soft, in this chapter's key and chords, a kodama of the music's own past. Never a
   * repeat (each contour recalls at most once, always transformed), never under unavailable data. Own RNG stream.
   */
  private recallMotif(start: number, end: number, movement: MovementSpec, vel: number): void {
    const m = this.motifs.find((x) => x.recalledAt === null && x.chapter < this.chapter);
    if (!m || this.motifRng() >= MOTIF_RECALL_CHANCE) return;
    const { steps, gaps } = m;
    let t = Math.max(start + 1.5, this.lastFgEnd + 1);
    const span = gaps.reduce((a, g) => a + g * MOTIF_SLOW, 0) + 2.5;
    if (t + span > end - 1) return;
    const notes: ScheduledNote[] = [];
    // walk the inverted contour step by step (each step ≤ 5 st, turned back at the range's edges): singable
    let prev = 69 + Math.floor(this.motifRng() * 5);
    for (const [k, s] of steps.entries()) {
      t += gaps[k]! * MOTIF_SLOW;
      const step = Math.max(-5, Math.min(5, -s));
      const aim = prev + step < 62 || prev + step > 81 ? prev - step : prev + step;
      if (this.voicesAt(t) >= MUSIC_POLYPHONY - 3) continue;
      const chord = this.chordAt(t);
      const midi = foldInto(snapToChordOrScale(aim, this.key.tonicMidiPc, this.key.scale, chord?.pcs, chord?.voicing), [62, LEAD_CEILING_MIDI]);
      prev = midi;
      notes.push({
        t, dur: 2.2, voice: "feltTine", midi, vel: 0.2 * vel * (k ? 0.9 : 1), pan: 0.3,
        isForeground: true, layer: "B2", movement: movement.id, cellId: "valley-recall",
      });
    }
    if (notes.length < 3) return;
    m.recalledAt = notes[0]!.t;
    this.enqueue(notes);
    this.lastFgEnd = Math.max(this.lastFgEnd, notes.at(-1)!.t + 2.2);
  }

  private planValley(start: number, movement: MovementSpec, input: DirectorInput): number {
    const len = between(this.rng, VALLEY_SEC) + this.rng() * VALLEY_ATTENTION_EXTRA_SEC * (1 - clamp01(input.attention));
    const end = start + len;
    const vel = this.velScale(input);
    const chords = this.planChords(start, end, movement, true);
    if (!isUnavailable(input)) this.recallMotif(start, end, movement, vel);
    while (end - this.lastFgEnd > DEW_GAP_SEC) {
      const at = Math.max(start, this.lastFgEnd + DEW_GAP_SEC);
      const chord = this.chordAt(at);
      const midi = foldInto(snapToChordOrScale(76 + this.rng() * 4, this.key.tonicMidiPc, this.key.scale, chord?.pcs, chord?.voicing), [62, LEAD_CEILING_MIDI]);
      const dew: ScheduledNote = {
        t: at, dur: 2.5, voice: "silkPluck", midi, vel: 0.22 * vel, orn: "h", pan: -0.35,
        isForeground: true, layer: "B2", movement: movement.id, cellId: "valley-dew",
      };
      this.enqueue([dew]);
      this.lastFgEnd = at + dew.dur;
    }
    this.planAccomp(start, end, movement, chords, vel, true);
    return end;
  }

  // --- reading the state ----------------------------------------------------------------------------------------

  private entryAt(t: number): TimelineEntry | null {
    for (let i = this.timeline.length - 1; i >= 0; i--) if (this.timeline[i].start <= t) return this.timeline[i];
    return this.timeline[0] ?? null;
  }

  private airTarget(t: number, input: DirectorInput): ReedAirTarget {
    const seg = this.air.at(t);
    const unavailable = isUnavailable(input);
    const look = MOOD_AIR[this.clock.mood];
    const darkness = clamp01(look.darkness + input.night * 0.15 + input.rain * 0.15 + (unavailable ? 0.25 : 0));
    let gain = 0;
    if (seg) {
      gain = look.gain * (seg.kind === "colour" ? 0.68 : 1) * (isSheltered(input) ? 0.85 : 1) * (unavailable ? 0.6 : 1);
    }
    const active = seg !== null;
    const valley = seg?.kind === "colour";
    const transitionSec = seg?.start === this.firstChordAt ? 1.4 : valley && !this.inValley ? 3.6 : 2.8;
    this.inValley = valley;
    const target: ReedAirTarget = {
      active,
      silentValley: false,
      midis: seg ? seg.midis : [],
      gain,
      darkness,
      kento: unavailable,
      transitionSec,
    };
    return target;
  }

  private frameAt(t: number, air: ReedAirTarget, input: DirectorInput, phraseActive: boolean, chord?: ActiveChord): HarmonicFrame {
    const entry = this.entryAt(t);
    const section: Section = entry?.section ?? "jo";
    const phase: FramePhase = section === "valley" ? "valley" : phraseActive ? section : "ma";
    let maUntil = t;
    if (phase === "valley") maUntil = entry?.end ?? t;
    else if (phase === "ma") {
      const nextNote = this.spans.find(([a, , fg]) => fg && a > t);
      maUntil = nextNote?.[0] ?? entry?.end ?? t;
    }
    const key = this.keyAt(t);
    const { finalRel, scale, tonicMidiPc } = key;
    const chordTones = chord?.voicing ?? air.midis;
    const unavailable = isUnavailable(input);
    const phaseEnergy: Record<FramePhase, number> = { jo: 0.35, ha: 0.6, kyu: 0.45, ma: 0.25, valley: 0.1 };
    return {
      t0: t,
      tonicMidiPc, key,
      ...(chord ? { chord, nextChordAt: chord.nextChordAt } : {}),
      mood: this.clock.mood,
      scale,
      finalRel,
      airMidis: air.midis,
      chordTones,
      avoid: air.midis,
      pulseSec: phase === "valley" || !entry ? null : 60 / entry.movement.bpm,
      maUntil,
      phase,
      energy: clamp01(phaseEnergy[phase] * (0.6 + 0.4 * clamp01(input.attention))),
      darkness: air.darkness,
      tension: unavailable ? 0 : clamp01(input.storm * 0.7 + input.rain * 0.2 + input.fog * 0.1),
      stale: input.stale,
      movement: entry?.movement.id ?? this.movement?.id ?? null,
    };
  }

  private nowSounding(t: number, input: DirectorInput): string {
    const m = this.entryAt(t)?.movement ?? this.movement;
    if (!m) return "";
    let s = `${m.title} · ${m.subtitle}`;
    if (input.rain >= 0.12) s += " · sheltered in rain";
    if (input.stale) s += " · stale veil";
    else if (isUnavailable(input)) s += " · awaiting readings";
    return s;
  }

  private prune(t: number): void {
    if (this.cellSpans.length > 64) this.cellSpans = this.cellSpans.filter(([, b]) => b >= t - 30);
    if (this.spans.length > 32) this.spans = this.spans.filter(([, b]) => b > t);
    if (this.bassSpans.length > 32) this.bassSpans = this.bassSpans.filter(([, b]) => b > t);
    const hourStart = this.sessionStart + Math.floor((t - this.sessionStart) / HOUR_SEC) * HOUR_SEC;
    if (this.fgLog.length > 0 && this.fgLog[0].t < hourStart - HOUR_SEC) this.fgLog = this.fgLog.filter((e) => e.t >= hourStart - HOUR_SEC);
    this.air.prune(t - 3700);
  }
}
