/**
 * The music director: plays the movements as chapters of jo → ha → kyu → valley over the harmonic clock, and
 * keeps the reed air honest.
 *
 * PURE: no Web Audio, no DOM. `poll(from, to, input)` is the whole interface: the browser engine and the Node
 * score simulation both call it with consecutive windows and get back the notes whose onsets fall in the window,
 * the reed air's target, and the harmonic frame.
 *
 * Chapter form: jo (30–55 s, the air breathes in after the first cell) → ha (90–160 s, silk and tine in
 * call-and-response, a rare flute sigh, 15–25 s air breath-rests steered so the air's hourly duty sits in
 * 50–65 %) → kyu (ritard 1.2×, the landing on the final rings 6–8 s, met with the lighthouse beam when calm) →
 * valley (24–42 s + up to 20 s more when nobody is looking). Every other valley the air falls to complete
 * silence; in the others it drops D3–A3 first and holds a single colour pipe for a while, then lets go. No
 * unbroken air run passes 5 min (the law is 6).
 *
 * The register bag picks each chapter's lead seat: its voices lean ×1.35, may answer themselves, and move by the
 * seat's octave. The flute is steered hour by hour into its 5–15 % share of the foreground; Layer C never makes
 * the music lane's eighth voice, never rubs the air, and never outlives a shelter swap's cut.
 *
 * Weather never mutes the music: rain, fog, storm, or stale/unknown data move it under the eaves
 * (Rain on the Stone Garden, −2 dB) at the next phrase boundary — the end of the cell now sounding, at most
 * SHELTER_SWAP_SEC away — and back out the same way. A change of MOOD (the hour, the season) never cuts a
 * chapter short: the clock glides at phrase boundaries, but the movement only changes at a chapter's start.
 */

import { dbToGain } from "../engine/mix";
import { streamRng, type Rng } from "../engine/rng";
import { LAYER_C_HARM_RANGE, LAYER_C_WATER_RANGE, LayerCPlanner } from "./layer-c";
import { AWAKENING_END_SEC, composeAwakening, CORE_MOVEMENTS } from "./movements-core";
import {
  MusicClock, nearestRel, relOfMidi, selectMood, snapToScale, type FinalRel, type FramePhase, type HarmonicFrame, type MoodId,
} from "./music-clock";
import { octaveBiasForSeat, RegisterBag, voiceWeightForSeat, type RegisterSeat } from "./register-bag";
import {
  compileCellDetailed,
  LANDING_SEC,
  type Cell,
  type MovementSpec,
  type ReedAirTarget,
  type ScheduledNote,
  VariantMemory,
  type VoiceId,
} from "./score-kit";
import {
  AIR_DUTY_BAND,
  AIR_RUN_CAP_SEC,
  AirTimeline,
  BREATH_REST_SEC,
  choosePipes,
  isSheltered,
  isUnavailable,
  movementFits,
  MUSIC_POLYPHONY,
  NoteQueue,
  pickCell,
  pickMovement,
  valleyPipe,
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
  scale: readonly number[];
  finalRel: FinalRel;
}

export const JO_SEC: readonly [number, number] = [30, 55];
export const HA_SEC: readonly [number, number] = [90, 160];
export const VALLEY_SEC: readonly [number, number] = [24, 42];
export const VALLEY_ATTENTION_EXTRA_SEC = 20;
export const KYU_RITARD = 1.2;
/** Ha's ma between cells runs a little longer than the movement's base ma. */
export const HA_MA_SCALE = 1.15;
/** Seconds of air breath-rest per ha at the target duty, the most it may take, and how hard duty steers it. */
export const HA_REST_BUDGET_SEC = 55;
export const HA_REST_BUDGET_MAX_SEC = 100;
export const HA_REST_GAIN = 1200;
/** The sheltered movement plays 2 dB under the others. */
export const SHELTER_DB = -2;
/** A poll arriving this far past the planned score (a long hidden tab) restarts gracefully instead. */
export const RESUME_GAP_SEC = 90;
/** The longest a foreground silence may last before a lone dew note falls into it. */
export const DEW_GAP_SEC = 38;
/** Weather or missing data moves the music within this long (at the end of the cell now sounding). */
export const SHELTER_SWAP_SEC = 12;
/** A shelter swap never follows another this soon (a threshold flickering in the feed). */
export const SHELTER_SWAP_COOLDOWN_SEC = 30;
/** How often the flute may join a phase (per jo / ha), and how many flute cells one ha may hold. */
export const FLUTE_CHANCE = 0.85;
export const HA_FLUTE_MAX = 2;
/**
 * The flute's hourly steering (each 3600 s hour from the session's start): once the hour holds FLUTE_STEER_MIN_NOTES
 * foreground notes, a flute share under FLUTE_STEER_LOW boosts its weight ×FLUTE_STEER_BOOST (and one more flute
 * cell per ha); a share over FLUTE_STEER_HIGH lets no optional flute cell in.
 */
export const FLUTE_STEER_MIN_NOTES = 40;
export const FLUTE_STEER_LOW = 0.065;
export const FLUTE_STEER_HIGH = 0.13;
export const FLUTE_STEER_BOOST = 1.8;

const HOUR_SEC = 3600;
const mod12 = (n: number): number => ((n % 12) + 12) % 12;
const rubsAny = (m: number, avoid: readonly number[]): boolean => avoid.some((a) => { const d = mod12(m - a); return d === 1 || d === 11; });
const foldInto = (m: number, [lo, hi]: readonly [number, number]): number => {
  let x = m;
  while (x > hi) x -= 12;
  while (x < lo) x += 12;
  return x;
};

const MOOD_AIR: Readonly<Record<MoodId, { gain: number; darkness: number }>> = {
  dawn: { gain: 0.5, darkness: 0.25 },
  noon: { gain: 0.48, darkness: 0.15 },
  dusk: { gain: 0.46, darkness: 0.55 },
  winter: { gain: 0.44, darkness: 0.62 },
};

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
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
  private valleyIndex = 0;
  private nextValleySilent = false;
  private awakening: { subtle: boolean } | null = { subtle: false };
  private resumeCount = 0;
  private lastVoice: VoiceId | null = null;
  private lastCell: string | null = null;
  private lastFgEnd: number;
  private timeline: TimelineEntry[] = [];
  /** Whole cells govern shelter swaps, even when a cell contains a rest. */
  private cellSpans: [number, number][] = [];
  private lastAir: ReedAirTarget | null = null;
  private lastSwap = -Infinity;
  /** A resumed jo keeps the seat that was leading (no rotation for an interrupted chapter). */
  private keepSeat = false;
  /** A shelter swap's cut not yet reached: no Layer C note may land at or after it until it passes. */
  private pendingCut: number | null = null;
  /** Pitched notes drive polyphony. Only foreground intervals count as active melody. */
  private spans: [start: number, end: number, foreground: boolean][] = [];
  /** Foreground notes placed (onset, flute?): the flute's hourly steering. */
  private fgLog: { t: number; flute: boolean }[] = [];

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
    this.air = new AirTimeline(streamRng(daySeed, "music:air"));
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

  /** The scale (rel D) the notes sounding at `t` were written in. */
  scaleAt(t: number): readonly number[] {
    return this.entryAt(t)?.scale ?? this.clock.scale;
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
      if (fromSec - this.cursor > RESUME_GAP_SEC) this.resetForResume(fromSec);
      else {
        // a shelter swap's cut has passed: Layer C restarts from it, in the new movement's frame
        if (this.pendingCut !== null && fromSec >= this.pendingCut) {
          this.layerC?.reset(this.pendingCut);
          this.pendingCut = null;
        }
        this.maybeShelterSwap(fromSec, input);
      }
    }
    while (this.cursor <= toSec) this.planNext();

    const air = this.airTarget(fromSec, input);
    const phraseActive = this.spans.some(([a, b, fg]) => fg && a <= fromSec && fromSec < b);
    const frame = this.frameAt(fromSec, air, input, phraseActive);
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
        // nothing of the old movement's frame lands past a shelter cut, and Layer C never makes the eighth voice
        if (cut !== null && n.t >= cut) continue;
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
    const scale = this.scaleAt(n.t);
    const avoid = [...new Set([...air.midis, ...(this.air.at(n.t)?.midis ?? [])])];
    if (scale.includes(relOfMidi(n.midi)) && !rubsAny(n.midi, avoid)) return true;
    const range = n.voice === "waterHarp" ? LAYER_C_WATER_RANGE : LAYER_C_HARM_RANGE;
    n.midi = foldInto(snapToScale(n.midi, scale, avoid), range);
    return true;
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
      if (n.isForeground) this.fgLog.push({ t: n.t, flute: n.voice === "bambooFlute" });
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
      if (e.t < from || e.t >= from + HOUR_SEC) continue;
      total++;
      if (e.flute) flute++;
    }
    if (total < FLUTE_STEER_MIN_NOTES) return 0;
    const share = flute / total;
    return share < FLUTE_STEER_LOW ? 1 : share > FLUTE_STEER_HIGH ? -1 : 0;
  }

  /** Forget what was planned from `t` on (a shelter cut, a resume). */
  private dropPlannedFrom(t: number): void {
    this.queue.dropFrom(t);
    this.spans = this.spans.filter(([a]) => a < t);
    this.fgLog = this.fgLog.filter((e) => e.t < t);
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
    this.queue.clear();
    this.spans = this.spans.filter(([a]) => a < atSec);
    this.fgLog = this.fgLog.filter((e) => e.t < atSec);
    this.pendingCut = null;
    // the interrupted chapter's seat keeps leading the fresh Awakening (the bag only advances at a chapter's end)
    this.keepSeat = true;
    this.air.truncate(atSec);
    this.timeline = this.timeline.filter((e) => e.start < atSec).map((e) => (e.end > atSec ? { ...e, end: atSec } : e));
    this.cellSpans = this.cellSpans.filter(([a]) => a < atSec).map(([a, b]): [number, number] => [a, Math.min(b, atSec)]);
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
    this.lastSwap = fromSec;
    this.pendingCut = cut;
    this.dropPlannedFrom(cut);
    this.air.truncate(cut);
    this.timeline = this.timeline.filter((e) => e.start < cut).map((e) => (e.end > cut ? { ...e, end: cut } : e));
    this.cellSpans = this.cellSpans.filter(([a]) => a < cut).map(([a, b]): [number, number] => [a, Math.min(b, cut)]);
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
    const scale = this.clock.scale;
    const finalRel = this.clock.finalRel;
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
        end = this.planValley(start, input);
        this.next = "jo";
        this.chapter++;
        break;
    }
    this.timeline.push({ start, end, section, movement, scale, finalRel });
    if (this.timeline.length > 48) this.timeline.splice(0, this.timeline.length - 48);
    this.cursor = Math.max(end, start + 0.5);
  }

  /**
   * Keep (or change) the movement. Shelter changes (weather, stale or unknown data) swap at once; a movement that
   * merely no longer suits the MOOD plays its chapter out and changes at the next chapter's start.
   */
  private ensureMovement(input: DirectorInput, chapterStart: boolean): void {
    if (chapterStart && this.chapter > 0) {
      if (this.keepSeat) this.keepSeat = false;
      else this.registerBag.next();
    }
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
  ): { end: number; cellEnds: number[] } {
    let t = t0;
    let fluteLeft = fluteMax + (phase === "ha" && this.fluteSteer(t0) > 0 ? 1 : 0);
    const cellEnds: number[] = [];
    const scale = this.clock.scale;
    const finalRel = this.clock.finalRel;
    const seat = this.registerBag.current;
    while (t < until) {
      const steer = this.fluteSteer(t);
      const pick = pickCell(cells, movement.id, this.memory, t, this.rng, {
        avoidVoice: this.lastVoice,
        allowFlute: fluteLeft > 0 && steer >= 0,
        avoidCell: this.lastCell,
        scale,
        finalRel,
        voiceWeight: (v) => voiceWeightForSeat(v, seat) * (v === "bambooFlute" && steer > 0 ? FLUTE_STEER_BOOST : 1),
        ...(movement.forbidFalls ? { forbidFalls: movement.forbidFalls } : {}),
        octaveBiasFor: (c) => octaveBiasForSeat(c.voice, seat),
      });
      const compiled = compileCellDetailed(pick.cell, pick.variantIdx, t, movement.bpm, scale, finalRel, {
        movement: movement.id,
        maSec: between(this.rng, movement.maRangeSec),
        velScale,
        rng: this.noteRng,
        octaveBias: octaveBiasForSeat(pick.cell.voice, seat),
        ...(movement.rubato ? { rubato: movement.rubato } : {}),
      });
      if (cellEnds.length > 0 && compiled.endSec > until + 8) break;
      this.place(phase, movement, pick.cell, pick.variantIdx, t, compiled.notes, compiled.endSec);
      if (pick.cell.voice === "bambooFlute") fluteLeft--;
      cellEnds.push(compiled.endSec);
      t = compiled.endSec + between(this.rng, movement.maRangeSec) * maScale;
    }
    return { end: t, cellEnds };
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
    this.onCell?.({ t, movement: movement.id, cellId: cell.id, variantIdx, phase, seat: this.registerBag.current.id });
    this.enqueue(notes);
    this.cellSpans.push([t, endSec]);
    for (const n of notes) if (n.isForeground) this.lastFgEnd = Math.max(this.lastFgEnd, n.t + n.dur);
    this.lastVoice = cell.voice;
    this.lastCell = cell.id;
  }

  private fullPipes(): number[] {
    return choosePipes(this.clock.scale, this.rng);
  }

  private planJo(start: number, movement: MovementSpec, input: DirectorInput): number {
    const until = start + between(this.rng, JO_SEC);
    const vel = this.velScale(input);
    let t = start;
    let airFrom: number | null = null;
    if (this.awakening) {
      const subtle = this.awakening.subtle;
      this.awakening = null;
      const beam = input.calmPsi === false || input.reduced ? null : (input.nextBeamAt ?? null);
      const notes = composeAwakening(
        (this.daySeed ^ Math.imul(this.resumeCount, 0x85ebca6b)) >>> 0,
        this.clock.scale,
        this.clock.finalRel,
        beam,
        start,
      ).map((n) => (subtle ? { ...n, vel: n.vel * (n.voice === "baren" ? 0.55 : 0.8) } : n));
      this.enqueue(notes);
      const end = Math.max(...notes.map((n) => n.t + n.dur));
      this.cellSpans.push([start + 2.2, end]);
      this.lastFgEnd = Math.max(this.lastFgEnd, end);
      this.lastVoice = "silkPluck";
      airFrom = start + 0.25;
      t = start + AWAKENING_END_SEC + between(this.rng, movement.maRangeSec) * 0.6;
    }
    const filled = this.fillCells("jo", movement.jo, movement, t, until, 1.3, this.rng() < FLUTE_CHANCE ? 1 : 0, vel);
    if (airFrom === null) airFrom = filled.cellEnds[0] ?? start;
    this.air.add(airFrom, filled.end, this.fullPipes(), "full");
    return filled.end;
  }

  private planHa(start: number, movement: MovementSpec): number {
    const input = this.input as DirectorInput;
    const until = start + between(this.rng, HA_SEC);
    const fluteMax = this.rng() < FLUTE_CHANCE ? HA_FLUTE_MAX : 0;
    const filled = this.fillCells("ha", movement.ha, movement, start, until, HA_MA_SCALE, fluteMax, this.velScale(input));
    const end = filled.end;

    // Breath-rests (15–25 s, at the ma after a cell), their total steered by the air's duty over the last hour
    // so the hourly duty settles in the middle of its 50–65 % band.
    const since = Math.max(this.sessionStart, start - 3600);
    const target = (AIR_DUTY_BAND[0] + AIR_DUTY_BAND[1]) / 2;
    const duty = start - since >= 240 ? this.air.duty(since, start) : target;
    let budget = Math.max(0, Math.min(HA_REST_BUDGET_MAX_SEC, HA_REST_BUDGET_SEC + (duty - target) * HA_REST_GAIN));
    const rests: [number, number][] = [];
    for (const a of filled.cellEnds.slice(0, -1)) {
      if (budget < BREATH_REST_SEC[0]) break;
      const prev = rests[rests.length - 1];
      if ((prev && a < prev[1] + 12) || a > end - BREATH_REST_SEC[0] - 4) continue;
      const len = Math.min(BREATH_REST_SEC[1], Math.max(BREATH_REST_SEC[0], budget * (0.8 + this.rng() * 0.2)));
      const b = Math.min(a + len, end - 4);
      rests.push([a, b]);
      budget -= b - a;
    }
    const pipes = this.fullPipes();
    let s = start;
    for (const [a, b] of rests) {
      this.air.add(s, a, pipes, "full");
      s = b;
    }
    this.air.add(s, end, pipes, "full");
    return end;
  }

  private planKyu(start: number, movement: MovementSpec, input: DirectorInput): number {
    const vel = this.velScale(input);
    const scale = this.clock.scale;
    const finalRel = this.clock.finalRel;
    let t = start;
    if (this.rng() < 0.35) {
      const lead = this.fillCells("kyu", movement.kyu, movement, t, t + 0.01, 1, 0, vel);
      t = lead.end;
    }
    const seat = this.registerBag.current;
    const pick = pickCell(movement.kyu, movement.id, this.memory, t, this.rng, {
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
      movement: movement.id,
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
    if (input.calmPsi && !input.reduced && beam !== null && natural !== null && beam > natural && beam <= natural + 12) {
      const again = streamRng((this.daySeed ^ Math.floor(humanize * 0xffffffff)) >>> 0, "music:kyu");
      compiled = compileCellDetailed(pick.cell, pick.variantIdx, t, movement.bpm, scale, finalRel, {
        ...opts,
        landingAt: beam,
        rng: again,
      });
    }
    this.place("kyu", movement, pick.cell, pick.variantIdx, t, compiled.notes, compiled.endSec);
    const landing = compiled.landingT ?? compiled.endSec;
    const end = compiled.endSec;

    const full = this.fullPipes();
    this.air.add(start, landing, full, "full");
    // The valley's fate is decided at the landing: every other valley (and any valley after a long run) the air
    // falls to complete silence; otherwise D3–A3 drop out first and one colour pipe of the full air stays held.
    this.nextValleySilent = this.valleyIndex % 2 === 1 || this.air.runLengthAt(landing) >= AIR_RUN_CAP_SEC - 60;
    if (!this.nextValleySilent) this.air.add(landing, end, [valleyPipe(scale, this.rng, full)], "colour");
    return end;
  }

  private planValley(start: number, input: DirectorInput): number {
    const len = between(this.rng, VALLEY_SEC) + this.rng() * VALLEY_ATTENTION_EXTRA_SEC * (1 - clamp01(input.attention));
    const end = start + len;
    if (!this.nextValleySilent) {
      const last = this.air.segments[this.air.segments.length - 1];
      const inScale = (m: number) => this.clock.scale.includes(((m - 50) % 12 + 12) % 12);
      const keep = last && last.kind === "colour" && last.midis.length > 0 && last.midis.every(inScale);
      const pipe = keep ? last.midis : [valleyPipe(this.clock.scale, this.rng, (last?.midis ?? []).filter(inScale))];
      this.air.add(start, start + len * (0.35 + this.rng() * 0.3), pipe, "colour");
    }
    // A lone dew note keeps the longest foreground silence under ~45 s.
    if (end - this.lastFgEnd > DEW_GAP_SEC) {
      const at = this.lastFgEnd + (end - this.lastFgEnd) / 2;
      const pcs = [0, 7, this.clock.finalRel];
      const midi = nearestRel(76 + Math.floor(this.rng() * 5), pcs[Math.floor(this.rng() * pcs.length)]);
      const dew: ScheduledNote = {
        t: at, dur: 2.5, voice: "silkPluck", midi, vel: 0.22 * this.velScale(input), orn: "h", pan: -0.35,
        isForeground: true, movement: this.movement?.id ?? "valley", cellId: "valley-dew",
      };
      this.enqueue([dew]);
      this.lastFgEnd = at + dew.dur;
    }
    this.valleyIndex++;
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
    const entry = this.entryAt(t);
    const look = MOOD_AIR[this.clock.mood];
    const darkness = clamp01(look.darkness + input.night * 0.15 + input.rain * 0.15 + (unavailable ? 0.25 : 0));
    let gain = 0;
    if (seg) {
      gain = look.gain * (seg.kind === "colour" ? 0.35 : 1) * (isSheltered(input) ? 0.85 : 1) * (unavailable ? 0.6 : 1);
    }
    const active = seg !== null;
    const prev = this.lastAir;
    const transitionSec = !prev ? 6 : prev.active && !active ? 3.5 : !prev.active && active ? 6 : 4;
    const target: ReedAirTarget = {
      active,
      silentValley: !active && entry?.section === "valley",
      midis: seg ? seg.midis : [],
      gain,
      darkness,
      kento: unavailable,
      transitionSec,
    };
    this.lastAir = target;
    return target;
  }

  private frameAt(t: number, air: ReedAirTarget, input: DirectorInput, phraseActive: boolean): HarmonicFrame {
    const entry = this.entryAt(t);
    const section: Section = entry?.section ?? "jo";
    const phase: FramePhase = section === "valley" ? "valley" : phraseActive ? section : "ma";
    let maUntil = t;
    if (phase === "valley") maUntil = entry?.end ?? t;
    else if (phase === "ma") {
      const nextNote = this.spans.find(([a, , fg]) => fg && a > t);
      maUntil = nextNote?.[0] ?? entry?.end ?? t;
    }
    const finalRel = entry?.finalRel ?? this.clock.finalRel;
    const scale = entry?.scale ?? this.clock.scale;
    const chordTones = [...new Set([62, 69, 62 + finalRel, ...air.midis.filter((m) => m >= 60)])].sort((a, b) => a - b);
    const unavailable = isUnavailable(input);
    const phaseEnergy: Record<FramePhase, number> = { jo: 0.35, ha: 0.6, kyu: 0.45, ma: 0.25, valley: 0.1 };
    return {
      t0: t,
      tonicMidiPc: 2,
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
    const hourStart = this.sessionStart + Math.floor((t - this.sessionStart) / HOUR_SEC) * HOUR_SEC;
    if (this.fgLog.length > 0 && this.fgLog[0].t < hourStart - HOUR_SEC) this.fgLog = this.fgLog.filter((e) => e.t >= hourStart - HOUR_SEC);
    this.air.prune(t - 3700);
  }
}
