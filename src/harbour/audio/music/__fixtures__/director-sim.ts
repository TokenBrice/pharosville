import { isChordTone, isInKeyScale, LOW_REGISTER_MIDI, MOVEMENT_KEYS, type HarmonicFrame, type MoodId } from "../music-clock";
import { MusicDirector, type CellPlay, type DirectorInput } from "../music-director";
import type { MovementSpec, ReedAirTarget, ScheduledNote } from "../score-kit";

export const SIM_STEP = 1.5;

export function calm(overrides: Partial<DirectorInput> = {}): DirectorInput {
  return {
    hour: 9, night: 0, seasons: [0.7, 0.3, 0, 0], storm: 0, rain: 0, snow: 0, fog: 0, attention: 0.5,
    dewsKnown: true, psiLit: true, stale: false, nextBeamAt: null, calmPsi: true, reduced: false,
    ...overrides,
  };
}

export interface DirectorSimResult {
  notes: ScheduledNote[];
  air: { t: number; target: ReedAirTarget }[];
  airOn: boolean[];
  frames: HarmonicFrame[];
  plays: CellPlay[];
  nowSounding: string[];
  moods: Set<MoodId>;
  outOfScale: number;
  lowSeconds: number;
  maxPolyphony: number;
  frameViolations: number;
}

export function simulateDirector(
  seed: number,
  movements: readonly MovementSpec[],
  seconds: number,
  inputAt: (t: number) => DirectorInput,
  step = SIM_STEP,
): DirectorSimResult {
  const plays: CellPlay[] = [];
  const director = new MusicDirector(seed, movements, { onCell: (p) => plays.push(p) });
  const notes: ScheduledNote[] = [];
  const air: DirectorSimResult["air"] = [];
  const airOn: boolean[] = [];
  const frames: HarmonicFrame[] = [];
  const nowSounding: string[] = [];
  const moods = new Set<MoodId>();
  let outOfScale = 0;
  let lowSeconds = 0;
  let maxPolyphony = 0;
  let frameViolations = 0;
  let ringing: ScheduledNote[] = [];
  for (let t = 0; t < seconds; t += step) {
    const r = director.poll(t, t + step, inputAt(t));
    for (const n of r.notes) {
      const chord = director.chordAt(n.t);
      if (n.voice !== "baren" && !isInKeyScale(n.midi, director.tonicAt(n.t), director.scaleAt(n.t))
        && !(chord && isChordTone(n.midi, chord))) outOfScale++;
      notes.push(n);
    }
    air.push({ t, target: r.air });
    airOn.push(r.air.active);
    frames.push(r.frame);
    nowSounding.push(r.nowSounding);
    moods.add(r.frame.mood);
    const f = r.frame;
    if (!f.key || f.key !== MOVEMENT_KEYS[f.movement!] || f.tonicMidiPc !== f.key.tonicMidiPc || f.scale !== f.key.scale) frameViolations++;
    if (!f.chord || f.nextChordAt !== f.chord.nextChordAt || f.chordTones !== f.chord.voicing
      || r.air.midis.some((m) => !isChordTone(m, f.chord!))) frameViolations++;

    ringing = ringing.filter((n) => n.t + n.dur > t).concat(r.notes);
    const now = ringing.filter((n) => n.t <= t + step && n.voice !== "baren");
    maxPolyphony = Math.max(maxPolyphony, now.filter((n) => n.t <= t + step / 2 && n.t + n.dur > t + step / 2).length);
    const pitches = [...r.air.midis, ...now.map((n) => n.midi)];
    for (let i = 0; i < pitches.length; i++) {
      for (let j = i + 1; j < pitches.length; j++) {
        if (Math.abs(pitches[i] - pitches[j]) === 1 && Math.min(pitches[i], pitches[j]) < LOW_REGISTER_MIDI) lowSeconds++;
      }
    }
  }
  return { notes, air, airOn, frames, plays, nowSounding, moods, outOfScale, lowSeconds, maxPolyphony, frameViolations };
}

/** Union of selected note spans over [0, total]; returns covered seconds, silence share and longest uncovered gap. */
export function spanCoverage(
  notes: readonly ScheduledNote[],
  total: number,
  include: (n: ScheduledNote) => boolean,
): { covered: number; silence: number; maxGap: number } {
  const iv = notes
    .filter(include)
    .map((n) => [n.t, Math.min(total, n.t + n.dur)] as const)
    .sort((a, b) => a[0] - b[0]);
  let covered = 0;
  let maxGap = 0;
  let a = -Infinity;
  let b = -Infinity;
  for (const [s, e] of iv) {
    if (s > b) {
      if (b > a) {
        covered += b - a;
        maxGap = Math.max(maxGap, s - b);
      }
      a = s;
      b = e;
    } else b = Math.max(b, e);
  }
  if (b > a) {
    covered += b - a;
    maxGap = Math.max(maxGap, total - b);
  }
  return { covered, silence: 1 - covered / total, maxGap };
}

/** Count `(movement, cellId, variantIdx)` tuple repeats occurring within `windowSec`. */
export function countTupleRepeats(plays: readonly CellPlay[], windowSec = 3600): number {
  const last = new Map<string, number>();
  let repeats = 0;
  for (const p of plays) {
    const key = `${p.movement}/${p.cellId}/${p.variantIdx}`;
    const at = last.get(key);
    if (at !== undefined && p.t - at < windowSec) repeats++;
    last.set(key, p.t);
  }
  return repeats;
}
