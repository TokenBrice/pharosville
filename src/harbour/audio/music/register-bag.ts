/**
 * The lead's register rotation: six silk, tine and flute seats drawn chapter by chapter,
 * a seat never returning until two other chapters have played. A seat leans (×1.35, and may let its own voice
 * answer itself) toward its voices and moves their cells by its octave lean; it never silences a voice.
 *
 * PURE: no Web Audio, no DOM. Deterministic from the seed.
 */

import { streamRng, type Rng } from "../engine/rng";
import type { VoiceId } from "./score-kit";

export interface RegisterSeat {
  id: string;
  label: string;
  /**
   * Octave lean of the seat's voices' cells (compileCellDetailed's `octaveBias`): the whole contour moves, then folds
   * back inside the voice's range, so high tine never passes the lead's A5 ceiling and low silk never digs under it.
   */
  octaveBias: -1 | 0 | 1;
  preferredVoices: readonly VoiceId[];
}

export const REGISTER_SEATS: readonly RegisterSeat[] = [
  { id: "low-silk", label: "Low silk", octaveBias: -1, preferredVoices: ["silkPluck"] },
  { id: "mid-silk", label: "Mid silk", octaveBias: 0, preferredVoices: ["silkPluck"] },
  { id: "mid-tine", label: "Mid tine", octaveBias: 0, preferredVoices: ["feltTine"] },
  { id: "high-tine", label: "High tine", octaveBias: 1, preferredVoices: ["feltTine"] },
  { id: "mid-flute", label: "Mid flute", octaveBias: 0, preferredVoices: ["bambooFlute"] },
  { id: "high-flute", label: "High flute", octaveBias: 1, preferredVoices: ["bambooFlute"] },
];

/** A seat sits out at least this many chapters before it may lead again. */
export const REGISTER_COOLDOWN = 2;
export const SEAT_VOICE_BOOST = 1.35;

export class RegisterBag {
  private rng!: Rng;
  private recent: RegisterSeat[] = [];

  constructor(private readonly seed: number) {
    this.reset();
  }

  get current(): RegisterSeat {
    return this.recent[this.recent.length - 1];
  }

  /** Draw the next chapter's seat among those not heard in the last REGISTER_COOLDOWN chapters. */
  next(): RegisterSeat {
    const free = REGISTER_SEATS.filter((s) => !this.recent.includes(s));
    return this.draw(free);
  }

  pickMatching(leadVoice: "bambooFlute" | "feltTine"): RegisterSeat {
    const matches = REGISTER_SEATS.filter((s) => s.preferredVoices.includes("bambooFlute") === (leadVoice === "bambooFlute"));
    const free = matches.filter((s) => !this.recent.includes(s));
    return free.length ? this.draw(free) : this.next();
  }

  private draw(pool: readonly RegisterSeat[]): RegisterSeat {
    const seat = pool[Math.floor(this.rng() * pool.length)];
    this.recent.push(seat);
    if (this.recent.length > REGISTER_COOLDOWN) this.recent.shift();
    return seat;
  }

  reset(): void {
    this.rng = streamRng(this.seed, "music:register-bag");
    this.recent = [];
    this.next();
  }
}

/** The octave lean a cell of `voice` takes in `seat`: the seat's own for its voices, 0 for every other. */
export function octaveBiasForSeat(voice: VoiceId, seat: RegisterSeat): number {
  return seat.preferredVoices.includes(voice) ? seat.octaveBias : 0;
}

/** A gentle lean toward the seat's voices: 1.35 for them, 1 for every other voice (never 0). */
export function voiceWeightForSeat(voice: VoiceId, seat: RegisterSeat): number {
  return seat.preferredVoices.includes(voice) ? SEAT_VOICE_BOOST : 1;
}
