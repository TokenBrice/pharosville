import { beforeAll, describe, expect, it } from "vitest";
import { VOICE_CAP, VOICE_LANES, type VoiceLane } from "../engine/mix";
import { makeRng } from "../engine/rng";
import { VoicePool } from "../engine/voices";
import { composeAwakening, CORE_MOVEMENTS } from "./movements-core";
import { calm, countTupleRepeats, SIM_STEP, simulateDirector, spanCoverage, type DirectorSimResult } from "./__fixtures__/director-sim";
import {
  ALLOWED_MIDI_PCS,
  D3_HZ,
  degreeToMidi,
  isAdmissibleFinal,
  midiToHz,
  MODE_FINALS,
  MODE_SCALES,
  midiToLatticeHz,
  MOODS,
  MusicClock,
  ONE_THIRD_HZ,
  relOfMidi,
  selectMood,
  snapToScale,
} from "./music-clock";
import { MusicDirector, type CellPlay, type DirectorInput } from "./music-director";
import {
  admissibleVariants,
  compileCellDetailed,
  LEAD_CEILING_MIDI,
  MAX_LANDING_APPROACH,
  MAX_MELODIC_LEAP,
  maxLeap,
  resolveVariant,
  ROLL_SPREAD_SEC,
  TRANSFORMS,
  VariantMemory,
  variantCount,
  type Cell,
  type ScheduledNote,
} from "./score-kit";
import { AIR_DUTY_BAND, AirTimeline, isUnavailable, MUSIC_POLYPHONY, pickCell, valleyPipe } from "./sequencer";

const simulate = (seed: number, seconds: number, inputAt: (t: number) => DirectorInput) =>
  simulateDirector(seed, CORE_MOVEMENTS, seconds, inputAt);

/** Union of foreground note spans; returns covered seconds and the longest uncovered gap after the first note. */
const foregroundCoverage = (notes: readonly ScheduledNote[], total: number, combined = false) =>
  spanCoverage(notes, total, (n) => n.isForeground || (combined && (n.layer === "B1" || n.layer === "C")));

/** The widest leap inside any one cell placement as sounded (a roll counts once, by its root; harmonics left out). */
function cellLeaps(notes: readonly ScheduledNote[]): { max: number; cells: number } {
  let max = 0;
  let cells = 0;
  let key = "";
  let prev: ScheduledNote | null = null;
  for (const n of [...notes].filter((x) => x.isForeground && !x.isAwakening && x.cellId !== "valley-dew").sort((a, b) => a.t - b.t)) {
    const k = `${n.movement}/${n.cellId}`;
    if (k !== key) {
      key = k;
      prev = null;
      cells++;
    }
    if (n.orn === "h") continue;
    if (n.orn === "r" && prev?.orn === "r" && n.t - prev.t <= 2 * ROLL_SPREAD_SEC + 1e-6) continue;
    if (prev) max = Math.max(max, Math.abs(n.midi - prev.midi));
    prev = n;
  }
  return { max, cells };
}

const HOURS = 4;
const SEC = HOURS * 3600;
const SCENARIOS: { name: string; seed: number; inputAt: (t: number) => DirectorInput }[] = [
  {
    // Spring morning into noon: dawn-ink, gliding dawn → noon at 10:30.
    name: "spring morning",
    seed: 0x5eed_0001,
    inputAt: (t) => calm({ hour: 8 + t / 3600, attention: 0.5 + 0.4 * Math.sin(t / 900) }),
  },
  {
    // Autumn afternoon into night, with a rain shower in the middle: dawn-ink → rain garden → night-ferry.
    name: "autumn evening with a shower",
    seed: 0x5eed_0002,
    inputAt: (t) => {
      const hour = 16 + t / 3600;
      const rain = t > 5400 && t < 8100 ? 0.3 : 0;
      return calm({ hour, night: hour > 19 ? 1 : 0, seasons: [0, 0.2, 0.8, 0], rain, attention: 0.3 + 0.3 * Math.cos(t / 700) });
    },
  },
];

describe("music clock: the 3-limit D lattice", () => {
  it("tunes A3, A4 and the One Third exactly", () => {
    expect(midiToLatticeHz(50)).toBeCloseTo(D3_HZ, 6);
    expect(midiToLatticeHz(57)).toBeCloseTo(220.245, 6);
    expect(midiToLatticeHz(69)).toBeCloseTo(440.49, 6);
    expect(ONE_THIRD_HZ).toBeCloseTo(1468.3, 6);
    expect(midiToLatticeHz(64)).toBeCloseTo(293.66 * (9 / 8), 6);
    expect(midiToLatticeHz(48)).toBeCloseTo((D3_HZ * (16 / 9)) / 2, 6);
  });

  it("tunes all twelve garden pitch classes in equal temperament", () => {
    expect(midiToHz(50)).toBe(D3_HZ);
    for (let m = 38; m <= 86; m++) expect(midiToHz(m + 1) / midiToHz(m)).toBeCloseTo(2 ** (1 / 12), 10);
  });

  it("refuses F, F♯, G♯ and C♯", () => {
    for (const m of [65, 66, 68, 61]) expect(() => midiToLatticeHz(m)).toThrow(RangeError);
  });

  it("keeps every mode × admissible final free of F, F♯ and any third over the final", () => {
    for (const mood of MOODS) {
      const scale = MODE_SCALES[mood];
      expect(scale).toContain(0);
      expect(scale).toContain(7);
      expect(MODE_FINALS[mood]).toHaveLength(2);
      for (const rel of scale) {
        const pc = (rel + 2) % 12;
        expect(pc).not.toBe(5);
        expect(pc).not.toBe(6);
        expect(ALLOWED_MIDI_PCS).toContain(pc);
      }
      for (const f of MODE_FINALS[mood]) {
        expect(scale).toContain(f);
        expect(scale).not.toContain((f + 3) % 12);
        expect(scale).not.toContain((f + 4) % 12);
        expect(isAdmissibleFinal(f, scale)).toBe(true);
      }
    }
  });

  it("maps degrees five to the octave and snaps into the scale, away from rubs", () => {
    expect(degreeToMidi(0, MODE_SCALES.dawn)).toBe(62);
    expect(degreeToMidi(3, MODE_SCALES.dawn)).toBe(69);
    expect(degreeToMidi(5, MODE_SCALES.dawn)).toBe(74);
    expect(degreeToMidi(-1, MODE_SCALES.dawn)).toBe(59);
    expect(snapToScale(66, MODE_SCALES.dawn)).toBe(67);
    // F4 in dusk: E♭4 and G4 are equally near; the tie settles downward.
    expect(snapToScale(65, MODE_SCALES.dusk)).toBe(63);
    // E4 would rub against an E♭ in the air: G4 instead.
    expect(snapToScale(64, MODE_SCALES.noon, [63])).not.toBe(64);
    for (let m = 40; m < 90; m++) {
      for (const mood of MOODS) expect(MODE_SCALES[mood]).toContain(relOfMidi(snapToScale(m, MODE_SCALES[mood])));
    }
  });

  it("selects moods by light, season and weather", () => {
    expect(selectMood(7, [1, 0, 0, 0], 0, 0)).toBe("dawn");
    expect(selectMood(14, [0, 1, 0, 0], 0, 0)).toBe("noon");
    expect(selectMood(21, [0, 1, 0, 0], 0, 0)).toBe("dusk");
    expect(selectMood(14, [0, 1, 0, 0], 0.5, 0)).toBe("dusk");
    expect(selectMood(14, [0, 0, 0.2, 0.8], 0, 0)).toBe("winter");
  });

  it("glides one pitch class per phrase boundary, keeping D and A, and rotates the final in 15–25 min", () => {
    const clock = new MusicClock(7, "dawn", 0);
    clock.setMood("winter");
    let prev = [...clock.scale];
    let steps = 0;
    while (clock.gliding && steps < 6) {
      clock.phraseBoundary(steps * 30);
      const changed = clock.scale.filter((p) => !prev.includes(p)).length;
      expect(changed).toBe(1);
      expect(clock.scale).toContain(0);
      expect(clock.scale).toContain(7);
      expect(clock.scale).not.toContain(3);
      expect(clock.scale).not.toContain(4);
      expect(isAdmissibleFinal(clock.finalRel, clock.scale)).toBe(true);
      prev = [...clock.scale];
      steps++;
    }
    expect(steps).toBeGreaterThanOrEqual(1);
    expect(steps).toBeLessThanOrEqual(3);
    expect([...clock.scale]).toEqual([...MODE_SCALES.winter]);

    const rot = new MusicClock(11, "noon", 0);
    expect(rot.nextRotationAt).toBeGreaterThanOrEqual(900);
    expect(rot.nextRotationAt).toBeLessThanOrEqual(1500);
    const finals: number[] = [];
    for (let t = 0; t < 7200; t += 60) {
      rot.phraseBoundary(t);
      finals.push(rot.finalRel);
      expect(MODE_FINALS.noon).toContain(rot.finalRel);
    }
    expect(new Set(finals).size).toBe(2);
  });
});

describe("score kit", () => {
  const cell: Cell = {
    id: "t", voice: "silkPluck", baseOctave: 5, vel: 0.5,
    tokens: [[0, 1, "r"], [null, 1, "ma"], [3, 1], [6, 2, "h"], [2, 1]],
    variants: [[[1, 1], [2, 1]]],
  };

  it("rolls softened chords 75 ms apart, keeps the lead at or under A5 unless harmonic, resolves kyu onto the final", () => {
    const { notes, landingT, endSec } = compileCellDetailed(cell, 0, 10, 60, MODE_SCALES.dawn, 7, {
      movement: "m", maSec: 5, resolveFinal: true, landingSec: 7,
    });
    const roll = notes.filter((n) => n.orn === "r");
    expect(roll).toHaveLength(3);
    expect(ROLL_SPREAD_SEC).toBe(0.075);
    expect((roll[0].vel / cell.vel) ** 1.6).toBeCloseTo(0.67, 6);
    expect(roll[1].t - roll[0].t).toBeCloseTo(ROLL_SPREAD_SEC, 6);
    expect(roll[2].t - roll[1].t).toBeCloseTo(ROLL_SPREAD_SEC, 6);
    for (const n of notes) if (n.orn !== "h") expect(n.midi).toBeLessThanOrEqual(LEAD_CEILING_MIDI);
    expect(notes.some((n) => n.orn === "h" && n.midi + 12 > LEAD_CEILING_MIDI)).toBe(true);
    const last = notes[notes.length - 1];
    expect(relOfMidi(last.midi)).toBe(7);
    expect(last.dur).toBeGreaterThanOrEqual(6);
    expect(landingT).toBe(last.t);
    expect(endSec).toBeCloseTo(last.t + 7, 6);
    // The ma rest is in seconds, not beats: 1 beat (roll) + 5 s ma before the next note.
    expect(notes.find((n) => n.orn === undefined)?.t).toBeCloseTo(16, 6);
  });

  it("folds a cell by whole octaves (contour kept) and settles low strays onto D/G/A by step", () => {
    // D4 … D6 would leave the lead's range: the whole line drops an octave together, intervals untouched
    const high: Cell = { id: "hi", voice: "feltTine", baseOctave: 5, vel: 0.5, tokens: [[0, 1], [3, 1], [5, 1], [3, 1]] };
    const { line } = compileCellDetailed(high, 0, 0, 60, MODE_SCALES.dawn, 0, { movement: "m", maSec: 1 });
    expect(line).toEqual([62, 69, 74, 69]);
    // E3 below G3 settles to D3 (a step), never leaping an octave out of the line
    const low: Cell = { id: "lo", voice: "silkPluck", baseOctave: 3, vel: 0.5, tokens: [[3, 1], [1, 1], [0, 1]] };
    expect(compileCellDetailed(low, 0, 0, 60, MODE_SCALES.dawn, 0, { movement: "m", maSec: 1 }).line).toEqual([57, 50, 50]);
  });

  it("lands kyu on the final's octave nearest the note before it, never by a falling semitone", () => {
    const winter = MODE_SCALES.winter;
    // …G A B♭ → final A: B♭→A is the cliché fall; the approach lifts a degree (to D) and falls a fourth instead
    const fall: Cell = { id: "f", voice: "feltTine", baseOctave: 4, vel: 0.5, tokens: [[2, 1], [3, 1], [4, 1], [3, 4]] };
    const c = compileCellDetailed(fall, 0, 0, 60, winter, 7, { movement: "m", maSec: 1, resolveFinal: true });
    const [prev, landing] = c.line.slice(-2);
    expect(relOfMidi(landing)).toBe(7);
    expect(prev - landing).not.toBe(1);
    expect(Math.abs(prev - landing)).toBeLessThanOrEqual(MAX_LANDING_APPROACH);
    // high written landing, low approach: home by a step or a fifth from the note before, not an octave away
    const far: Cell = { id: "far", voice: "silkPluck", baseOctave: 4, vel: 0.5, tokens: [[1, 1], [0, 1], [8, 4]] };
    const d = compileCellDetailed(far, 0, 0, 60, MODE_SCALES.dawn, 7, { movement: "m", maSec: 1, resolveFinal: true });
    expect(d.line.at(-1)).toBe(57);
  });

  it("across every cell × variant × mood × final: kyu approaches ≤ 7 st, and every admitted line leaps ≤ 9 st", () => {
    let kyuLines = 0;
    let admitted = 0;
    const bad: string[] = [];
    for (const m of CORE_MOVEMENTS) {
      for (const phase of ["jo", "ha", "kyu"] as const) {
        for (const c of m[phase]) {
          for (const mood of MOODS) {
            for (const f of MODE_FINALS[mood]) {
              const resolve = phase === "kyu";
              const ok = admissibleVariants(c, MODE_SCALES[mood], f, resolve);
              if (!ok[0]) bad.push(`${c.id} canonical in ${mood}/${f}`);
              let okCount = 0;
              for (let i = 0; i < ok.length; i++) if (ok[i]) okCount++;
              if (okCount < 12) bad.push(`${c.id} ${mood}/${f}: admitted ${okCount} < 12`);
              for (let v = 0; v < variantCount(c); v++) {
                const line = compileCellDetailed(c, v, 0, m.bpm, MODE_SCALES[mood], f, { movement: m.id, maSec: 1, resolveFinal: resolve }).line;
                if (resolve && line.length >= 2) {
                  kyuLines++;
                  const prev = line[line.length - 2], last = line[line.length - 1];
                  if (!(Math.abs(last - prev) <= MAX_LANDING_APPROACH)) bad.push(`${c.id}#${v} ${mood}/${f}: approach ${Math.abs(last - prev)}`);
                  if (prev - last === 1) bad.push(`${c.id}#${v} ${mood}/${f}: falling semitone ${prev}→${last}`);
                }
                if (ok[v]) {
                  admitted++;
                  const leap = maxLeap(line);
                  if (!(leap <= MAX_MELODIC_LEAP)) bad.push(`${c.id}#${v} ${mood}/${f}: leap ${leap}`);
                }
              }
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(kyuLines).toBeGreaterThan(500);
    expect(admitted).toBeGreaterThan(8000);
  });

  it("indexes authored variants × transforms with 0 as the canonical cell", () => {
    expect(variantCount(cell)).toBe(2 * TRANSFORMS.length);
    expect(TRANSFORMS.length).toBeGreaterThanOrEqual(6);
    expect(resolveVariant(cell, 0)).toBe(cell.tokens);
    expect(resolveVariant(cell, 1)).toBe(cell.variants?.[0]);
  });

  it("remembers tuples for 60 minutes and opens every cell on its canonical variant", () => {
    const mem = new VariantMemory();
    const rng = makeRng(3);
    expect(mem.choose("m", "c", 12, 0, rng)).toBe(0);
    mem.record("m", "c", 0, 0);
    const seen = new Set([0]);
    for (let k = 1; k < 12; k++) {
      const v = mem.choose("m", "c", 12, k * 60, rng);
      expect(seen.has(v)).toBe(false);
      seen.add(v);
      mem.record("m", "c", v, k * 60);
    }
    expect(mem.isRecent("m", "c", 0, 3599)).toBe(true);
    expect(mem.isRecent("m", "c", 0, 3600)).toBe(false);
  });

  it("authors three movements with enough cells and variants, all in comfortable registers", () => {
    expect(CORE_MOVEMENTS.map((m) => m.id)).toEqual(["dawn-ink", "night-ferry", "rain-stone-garden"]);
    for (const m of CORE_MOVEMENTS) {
      expect(m.jo.length).toBeGreaterThanOrEqual(3);
      expect(m.ha.length).toBeGreaterThanOrEqual(5);
      expect(m.kyu.length).toBeGreaterThanOrEqual(3);
      const ids = [...m.jo, ...m.ha, ...m.kyu].map((c) => c.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const c of [...m.jo, ...m.ha, ...m.kyu]) {
        expect(c.variants?.length ?? 0).toBeGreaterThanOrEqual(2);
        expect(c.variants?.length ?? 0).toBeLessThanOrEqual(3);
      }
    }
    expect(CORE_MOVEMENTS.find((m) => m.id === "rain-stone-garden")?.rainOnly).toBe(true);
  });
});

describe("the Awakening", () => {
  it("rubs the baren, seals with the tine by 3.2 s and echoes in harmonics", () => {
    const notes = composeAwakening(42, MODE_SCALES.dawn, 0, null, 0);
    expect(notes[0]).toMatchObject({ t: 0, dur: 0.55, vel: 0.45, midi: 62, voice: "baren", isForeground: false, isAwakening: true });
    const tine = notes.filter((n) => n.cellId === "hanko");
    expect(notes.filter((n) => n.cellId === "hanko-pad")).toHaveLength(3);
    expect(tine.map((n) => n.midi)).toEqual([69, 76, 74]);
    expect(tine[0].t).toBeCloseTo(1.8, 6);
    expect(tine[2].t).toBeCloseTo(3.2, 6);
    const echo = notes.find((n) => n.voice === "silkPluck");
    expect(echo?.orn).toBe("h");
    expect(echo?.t).toBeCloseTo(4.8, 6);
    expect([74, 81]).toContain(echo?.midi);
    // Dusk has no E: the tine reaches for G5.
    expect(composeAwakening(42, MODE_SCALES.dusk, 5, null, 0).filter((n) => n.voice === "feltTine")[1].midi).toBe(79);
  });

  it("stretches the landing to meet a beam between 2.5 and 8 s", () => {
    const notes = composeAwakening(42, MODE_SCALES.noon, 0, 106, 100);
    const landing = notes.filter((n) => n.voice === "feltTine")[2];
    expect(landing.t).toBeCloseTo(106, 6);
    expect(notes.find((n) => n.voice === "silkPluck")?.t).toBeGreaterThan(106);
    expect(composeAwakening(42, MODE_SCALES.noon, 0, 120, 100).filter((n) => n.voice === "feltTine")[2].t).toBeCloseTo(103.2, 6);
  });
});

describe("music director: rests and cuts", () => {
  it("opens Layer C and releases the melody mask during a ma inside a cell", () => {
    const cell: Cell = { id: "pause", voice: "silkPluck", baseOctave: 4, vel: 0.5, tokens: [[0, 1], [null, 1, "ma"], [2, 1]] };
    const plays: CellPlay[] = [];
    const make = (onCell?: (p: CellPlay) => void) => new MusicDirector(7, [{
      ...CORE_MOVEMENTS[0], jo: [cell], ha: [cell], bpm: 60, rubato: 0, maRangeSec: [4, 4],
    }], { layerC: true, ...(onCell ? { onCell } : {}) });
    make((p) => plays.push(p)).poll(0, 60, calm()); // (a twin that hears the whole opening tells where the first cell lies)
    const director = make();
    director.poll(0, 1, calm());
    const t = plays[0].t;
    expect(director.poll(t, t + 1, calm()).phraseActive).toBe(true);
    const rest = director.poll(t + 1, t + 5, calm());
    expect(rest.phraseActive).toBe(false);
    expect(rest.frame.phase).toBe("ma");
    expect(rest.frame.maUntil).toBeCloseTo(t + 5, 8);
    expect(director.poll(t + 5, t + 6, calm()).phraseActive).toBe(true);
  });

  it("preserves the start of a continuous air run across a cut and extends it without a forced rest", () => {
    const air = new AirTimeline(makeRng(7));
    air.add(0, 100, [50, 57], "full");
    air.add(100, 200, [64], "colour");
    air.add(230, 260, [50, 57], "full");
    air.truncate(180);
    air.add(180, 480, [50, 57], "full");
    expect(air.segments.map((s) => [s.start, s.end])).toEqual([[0, 100], [100, 180], [180, 480]]);
    expect(air.at(301)).not.toBeNull();
    air.truncate(0);
    expect(air.at(0)).toBeNull();
  });
});

describe("music director: state transitions", () => {
  interface Inner {
    cellSpans: [number, number][]; motifs: { t: number; recalledAt: number | null }[]; queue: { q: ScheduledNote[] };
    spans: [number, number, boolean][]; lastSwap: number; pendingCut: number | null; timeline: { start: number; end: number; section: string }[];
    inValley: boolean;
  }
  const inside = (d: MusicDirector) => d as unknown as Inner;
  const step = 0.25;
  const play = (d: MusicDirector, from: number, to: number, at: (t: number) => DirectorInput, notes: ScheduledNote[] = []) => {
    for (let t = from; t < to; t += step) notes.push(...d.poll(t, t + step, at(t)).notes);
    return notes;
  };

  it("keeps the opening Awakening whole when the first readings arrive at 1.5 s", () => {
    const melody = (known: (t: number) => boolean) => {
      const d = new MusicDirector(11, CORE_MOVEMENTS);
      return play(d, 0, 12, (t) => calm({ dewsKnown: known(t) })).filter((n) => n.isAwakening && n.isForeground);
    };
    const alone = melody(() => false);
    expect(alone.length).toBeGreaterThan(2);
    expect(melody((t) => t >= 1.5).map((n) => [n.t, n.midi])).toEqual(alone.map((n) => [n.t, n.midi]));
  });

  it("withdraws a recall already queued when the readings go stale in the rain (no movement swap to clear it)", () => {
    const rain = (stale: boolean) => calm({ rain: 0.4, stale });
    let withdrawn = 0;
    for (let seed = 1; seed < 40 && withdrawn < 2; seed++) {
      const d = new MusicDirector(seed, CORE_MOVEMENTS), state = inside(d);
      let t = 0;
      const queued = () => state.queue.q.filter((n) => n.cellId === "valley-recall");
      for (; t < 1500 && queued().length === 0; t += step) d.poll(t, t + step, rain(false));
      const recall = queued();
      if (recall.length < 3) continue;
      withdrawn++;
      expect(state.motifs.some((m) => m.recalledAt !== null)).toBe(true);
      const late = play(d, t, recall.at(-1)!.t + 1, () => rain(true));
      expect(late.some((n) => n.cellId === "valley-recall")).toBe(false);
      expect(state.motifs.every((m) => m.recalledAt === null)).toBe(true); // unheard: it may return on a better day
      expect(state.spans.some(([a, b]) => recall.some((n) => n.t === a && n.t + n.dur === b))).toBe(false);
    }
    expect(withdrawn).toBe(2);
  });

  it("reports and remembers a phrase only once it plays: a cancelled plan leaves its variants and contours unspent", () => {
    const plays: CellPlay[] = [];
    const d = new MusicDirector(21, CORE_MOVEMENTS, { onCell: (p) => plays.push(p) });
    const heard = play(d, 0, 60, () => calm());
    let now = 60;
    const planned = () => d.memory.recent(0).length;
    while (now < 400 && planned() < plays.length + 3) { play(d, now, now + step, () => calm(), heard); now += step; }
    expect(now).toBeLessThan(400); // (the plan runs ahead of the ear)
    expect(plays.length).toBeGreaterThan(0);
    expect(plays.every((p) => p.t < now)).toBe(true);
    play(d, now, now + step, () => calm({ rain: 0.5 }), heard); // under the eaves
    const cut = inside(d).pendingCut!;
    expect(cut).toBeLessThanOrEqual(now + 12);
    play(d, now + step, now + 300, () => calm({ rain: 0.5 }), heard);
    for (const p of plays) expect(heard.some((n) => n.cellId === p.cellId && Math.abs(n.t - p.t) < 20), `${p.cellId} at ${p.t}`).toBe(true);
    expect(plays.filter((p) => p.t >= cut).every((p) => p.movement === "rain-stone-garden")).toBe(true);
    expect(inside(d).motifs.every((m) => plays.some((p) => p.t === m.t) || m.t >= now + 300)).toBe(true);
  });

  it("VariantMemory.rollback restores exactly what was heard before the cut", () => {
    const mem = new VariantMemory();
    mem.record("m", "a", 0, 10);
    mem.record("m", "a", 0, 100);
    mem.record("m", "b", 2, 110);
    mem.rollback(100);
    expect(mem.recent(120)).toHaveLength(1);
    expect(mem.seen("m", "a")).toBe(true);
    expect(mem.seen("m", "b")).toBe(false);
    expect(mem.isRecent("m", "b", 2, 120)).toBe(false);
    expect(mem.isRecent("m", "a", 0, 3609)).toBe(true);
    expect(mem.isRecent("m", "a", 0, 3610)).toBe(false); // the 10 s hearing counts again, not the cancelled one
  });

  it("restarts after a 90 s hidden gap even mid-ha, where the plan reaches further ahead, with the pad alone for 6 s", () => {
    let tried = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const d = new MusicDirector(seed, CORE_MOVEMENTS, { layerC: true });
      let t = 0;
      const ahead = () => inside(d).timeline.at(-1)!.end - t;
      for (; t < 900 && (t < 60 || ahead() < 110); t += step) d.poll(t, t + step, calm());
      if (ahead() < 110) continue;
      tried++;
      const back = t + 95, notes = play(d, back, back + 12, () => calm());
      const first = notes.find((n) => n.isForeground)!;
      expect(first.isAwakening, `seed ${seed}`).toBe(true);
      expect(first.t - back).toBeLessThanOrEqual(3.5);
      expect(notes.filter((n) => !n.isAwakening && (n.layer === "B1" || n.layer === "C") && n.t < back + 6)).toEqual([]);
      expect(d.chordAt(back + 1)?.startedAt).toBeCloseTo(back + 0.05, 6);
    }
    expect(tried).toBeGreaterThan(2);
  });

  it("counts the shelter's cooldown from the cut, so two changes never land under 30 s apart", () => {
    const d = new MusicDirector(3, CORE_MOVEMENTS);
    play(d, 0, 100, () => calm());
    const cuts: number[] = [];
    for (let t = 100; t < 700; t += step) {
      d.poll(t, t + step, calm({ rain: Math.floor(t / 5) % 2 ? 0.5 : 0 }));
      const cut = inside(d).pendingCut; // where the change lands, up to 12 s after the poll that decided it
      if (cut !== null && cut !== cuts.at(-1)) cuts.push(cut);
    }
    expect(cuts.length).toBeGreaterThan(3);
    for (let i = 1; i < cuts.length; i++) expect(cuts[i] - cuts[i - 1]).toBeGreaterThanOrEqual(30);
  });

  it("prefers an unheard phrase of the same voice to repeating the answering voice within the hour", () => {
    const silk: Cell = { id: "silk", voice: "silkPluck", baseOctave: 4, vel: 0.5, tokens: [[0, 1], [1, 1], [2, 1]] };
    const tine: Cell = { ...silk, id: "tine", voice: "feltTine" };
    const mem = new VariantMemory();
    for (let i = 0; i < variantCount(tine); i++) mem.record("m", "tine", i, i);
    for (let k = 0; k < 20; k++) {
      const pick = pickCell([silk, tine], "m", mem, 100, makeRng(k), { avoidVoice: "silkPluck", allowFlute: false, avoidCell: null });
      expect(pick.cell.id).toBe("silk");
      // …but never the very same cell twice in a row
      expect(pickCell([silk, tine], "m", mem, 100, makeRng(k), { avoidVoice: "silkPluck", allowFlute: false, avoidCell: "silk" }).cell.id).toBe("tine");
    }
  });
});

describe("music director: 2 seeds × 4 hours", () => {
  // simulated in a hook, not at collection: a filtered run that skips this suite never pays for it
  let results: DirectorSimResult[] = [];
  beforeAll(() => { results = SCENARIOS.map((s) => simulate(s.seed, SEC, s.inputAt)); }, 60_000);

  for (const [index, { name }] of SCENARIOS.entries()) {
    describe(name, () => {
      let result: DirectorSimResult;
      beforeAll(() => { result = results[index]!; });

      it("stays in the chapter key or chord without low seconds or voice overflow", () => {
        expect(result.notes.length).toBeGreaterThan(1000);
        expect(result.outOfScale).toBe(0);
        expect(result.lowSeconds).toBe(0);
        expect(result.frameViolations).toBe(0);
        expect(result.maxPolyphony).toBeLessThanOrEqual(MUSIC_POLYPHONY);
      });

      it("keeps the pad continuous with quieter three-note valleys", () => {
        for (let h = 0; h < HOURS; h++) {
          const hour = result.air.filter((a) => a.t >= h * 3600 && a.t < (h + 1) * 3600);
          const duty = hour.filter((a) => a.target.active).length / hour.length;
          expect(duty, `hour ${h}`).toBeGreaterThanOrEqual(AIR_DUTY_BAND[0]);
          expect(duty, `hour ${h}`).toBeLessThanOrEqual(AIR_DUTY_BAND[1]);
        }
        const valleys = result.air.filter((_, i) => result.frames[i].phase === "valley");
        expect(valleys.length).toBeGreaterThan(0);
        expect(valleys.every(({ target: a }) => a.active && !a.silentValley && a.gain > 0 && a.midis.length === 3)).toBe(true);
        expect(result.air.every(({ target: a }) => a.midis.length >= 3 && a.midis.length <= 5)).toBe(true);
      });

      it("reserves the solo line for B2 and rolls accompaniment around a sustained drone", () => {
        expect(result.notes.every((n) => n.isForeground === (n.layer === "B2"))).toBe(true);
        const bass = result.notes.filter((n) => n.layer === "bass");
        const accomp = result.notes.filter((n) => n.layer === "B1");
        expect(bass.length).toBeGreaterThan(100);
        expect(bass.every((n) => n.voice === "warmBass" && n.cellId === "bass-drone" && n.pan === 0)).toBe(true);
        expect(accomp[0].t).toBeCloseTo(6);
        expect(accomp.every((n) => n.midi >= 55 && n.midi <= 76 && n.dur >= 3.2 && n.dur <= 5.4)).toBe(true);
        const flute = result.notes.filter((n) => n.voice === "bambooFlute");
        expect(flute[0].t).toBeGreaterThanOrEqual(12);
        expect(flute[0].t).toBeLessThanOrEqual(18);
        expect(flute.some((n) => n.prevMidi !== undefined)).toBe(true);
      });

      it("keeps every cell's sounded line within a ninth-free 9 st leap", () => {
        expect(cellLeaps(result.notes).max).toBeLessThanOrEqual(9);
      });

      it("leaves space for the lead while keeping the combined gap under twelve seconds", () => {
        const silence = 1 - foregroundCoverage(result.notes, SEC).covered / SEC;
        expect(silence).toBeGreaterThanOrEqual(0.15);
        expect(silence).toBeLessThanOrEqual(0.70);
        expect(foregroundCoverage(result.notes, SEC, true).maxGap).toBeLessThanOrEqual(12);
      });

      it("opens with the Awakening: first melodic note by 3.5 s", () => {
        const first = result.notes.find((n) => n.isForeground);
        expect(first?.isAwakening).toBe(true);
        expect(first?.t).toBeLessThanOrEqual(3.5);
        expect(result.air.find((a) => a.target.active)?.t).toBeLessThanOrEqual(1.5);
      });

      it("never repeats a (movement, cell, variant) tuple within 60 minutes", () => {
        expect(result.plays.length).toBeGreaterThan(300);
        expect(countTupleRepeats(result.plays)).toBe(0);
        // The first pass of every cell is its canonical variant.
        const firsts = new Map<string, number>();
        for (const p of result.plays) if (!firsts.has(`${p.movement}/${p.cellId}`)) firsts.set(`${p.movement}/${p.cellId}`, p.variantIdx);
        for (const v of firsts.values()) expect(v).toBe(0);
      });
    });
  }

  it("glides through moods and movements as the day turns", () => {
    const evening = results[1]!;
    const moods = new Set(evening.frames.map((f) => f.mood));
    expect(moods.has("noon") && moods.has("dusk")).toBe(true);
    const movements = new Set(evening.frames.map((f) => f.movement));
    expect(movements).toEqual(new Set(["dawn-ink", "rain-stone-garden", "night-ferry"]));
    expect(evening.nowSounding.some((s) => s === "Rain on the Stone Garden · Sheltered Eaves · sheltered in rain")).toBe(true);
    expect(results[0]!.nowSounding[0]).toBe("Dawn Ink · Silk & Morning Mist");
  });
});

describe("music director: weather and missing data", () => {
  it("keeps playing the stone garden through rain and a DANGER storm (no hard mute)", () => {
    const r = simulate(0x5eed_0003, 1800, () => calm({ rain: 0.9, storm: 0.95, fog: 0.5 }));
    const garden = r.notes.filter((n) => n.movement === "rain-stone-garden" && n.isForeground);
    expect(garden.length).toBeGreaterThan(60);
    expect(r.frames.slice(10).every((f) => f.movement === "rain-stone-garden")).toBe(true);
    expect(foregroundCoverage(r.notes, 1800).maxGap).toBeLessThanOrEqual(48);
  });

  it("routes stale or unknown data to the stone garden with zero tension and the kento veil", () => {
    const stale = simulate(0x5eed_0004, 1200, (t) => calm({ stale: t >= 300 }));
    const after = stale.frames.filter((f) => f.t0 >= 300);
    expect(after.every((f) => f.tension === 0 && f.stale)).toBe(true);
    expect(stale.air.filter((a) => a.t >= 300).every((a) => a.target.kento)).toBe(true);
    expect(stale.air.filter((a) => a.t < 300).every((a) => !a.target.kento)).toBe(true);
    // Switched at the next phrase boundary (the end of the cell sounding, ≤ 12 s), never before 300 s.
    const switched = after.find((f) => f.movement === "rain-stone-garden");
    expect(switched).toBeDefined();
    expect((switched?.t0 ?? Infinity) - 300).toBeLessThanOrEqual(12 + SIM_STEP);
    expect(stale.frames.filter((f) => f.t0 < 300).every((f) => f.movement === "dawn-ink")).toBe(true);
    expect(stale.nowSounding[stale.nowSounding.length - 1]).toContain(" · stale veil");
    const lastHalf = stale.frames.filter((f) => f.t0 >= 600);
    expect(lastHalf.every((f) => f.movement === "rain-stone-garden")).toBe(true);
    // The veiled air is quieter and darker than the calm one.
    const calmAir = stale.air.filter((a) => a.t < 300 && a.target.active && a.target.midis.length > 1);
    const veiled = stale.air.filter((a) => a.t >= 600 && a.target.active && a.target.midis.length > 1);
    expect(Math.max(...veiled.map((a) => a.target.gain))).toBeLessThan(Math.min(...calmAir.map((a) => a.target.gain)));
    expect(Math.min(...veiled.map((a) => a.target.darkness))).toBeGreaterThan(Math.max(...calmAir.map((a) => a.target.darkness)));

    const unknown = simulate(0x5eed_0005, 600, () => calm({ dewsKnown: false, psiLit: false }));
    expect(unknown.frames.every((f) => f.tension === 0 && f.movement === "rain-stone-garden")).toBe(true);
  });

  it.each([
    ["no DEWS reading", { dewsKnown: false, psiLit: true }],
    ["an unlit PSI lamp", { dewsKnown: true, psiLit: false }],
    ["no current sea", { seaAvailable: false }],
  ] as const)("ANY missing reading (%s) shelters: stone garden, zero tension, the kento veil, awaiting readings", (_n, missing) => {
    expect(isUnavailable({ ...calm(), ...missing })).toBe(true);
    const r = simulate(0x5eed_0006, 600, () => calm({ storm: 0.3, ...missing }));
    expect(r.frames.every((f) => f.tension === 0 && f.movement === "rain-stone-garden" && !f.stale)).toBe(true);
    expect(r.air.every((a) => a.target.kento)).toBe(true);
    expect(r.nowSounding.every((l) => l.endsWith(" · awaiting readings"))).toBe(true);
    expect(r.nowSounding.some((l) => l.includes("stale veil"))).toBe(false);
  });

  it("calls true staleness a stale veil, and a fair, known harbour nothing at all", () => {
    expect(isUnavailable(calm())).toBe(false);
    expect(isUnavailable({ ...calm(), seaAvailable: true })).toBe(false);
    const stale = simulate(0x5eed_0008, 120, () => calm({ stale: true, dewsKnown: false }));
    expect(stale.nowSounding.every((l) => l.endsWith(" · stale veil"))).toBe(true);
    const fair = simulate(0x5eed_0008, 120, () => calm());
    expect(fair.nowSounding.every((l) => !l.includes("·  ") && !l.includes("veil") && !l.includes("awaiting"))).toBe(true);
  });

  it("swaps a mood-unsuited movement only at a chapter's start; weather swaps within 12 s", () => {
    // 15:30 → 18:00 in autumn: noon light turns to dusk at 17:30 (dawn-ink → night-ferry), no weather at all
    const plays: CellPlay[] = [];
    const d = new MusicDirector(0x5eed_0009, CORE_MOVEMENTS, { onCell: (p) => plays.push(p) });
    for (let t = 0; t < 9000; t += SIM_STEP) d.poll(t, t + SIM_STEP, calm({ hour: 15.5 + t / 3600, seasons: [0, 0.2, 0.8, 0] }));
    const chapters: CellPlay[][] = [];
    for (const p of plays) {
      const cur = chapters[chapters.length - 1];
      const prev = cur?.[cur.length - 1];
      if (!cur || (p.phase === "jo" && prev?.phase === "kyu")) chapters.push([p]);
      else cur.push(p);
    }
    expect(new Set(plays.map((p) => p.movement))).toEqual(new Set(["dawn-ink", "night-ferry"]));
    for (const ch of chapters) expect(new Set(ch.map((p) => p.movement)).size, `chapter at ${ch[0].t}`).toBe(1);

    // rain from 400 s: under the eaves within one cell (≤ 12 s), and out again as fast when it clears
    const r = simulate(0x5eed_000a, 1400, (t) => calm({ rain: t >= 400 && t < 900 ? 0.4 : 0 }));
    const into = r.frames.find((f) => f.t0 >= 400 && f.movement === "rain-stone-garden");
    expect((into?.t0 ?? Infinity) - 400).toBeLessThanOrEqual(12 + SIM_STEP);
    const out = r.frames.find((f) => f.t0 >= 900 + 30 && f.movement !== "rain-stone-garden");
    expect(out).toBeDefined();
    expect((out?.t0 ?? Infinity) - 900).toBeLessThanOrEqual(30 + 12 + SIM_STEP);
  });

  it("opens the pad within 50 ms, voice-leads across chord boundaries and gently dips on valley entry", () => {
    expect(valleyPipe([0, 2, 5, 7, 9], makeRng(1), [50, 57, 64])).toBe(64);
    const d = new MusicDirector(7);
    const first = d.poll(0, 1, calm());
    expect(first.frame.chord?.startedAt).toBeCloseTo(0.05);
    expect(first.air.transitionSec).toBe(1.4);
    expect(first.notes.find((n) => n.layer === "bass")?.midi).toBe(first.frame.chord?.bassMidi);
    let prev = first;
    for (let t = 1; t < 400; t++) {
      const r = d.poll(t, t + 1, calm());
      if (r.frame.chord !== prev.frame.chord) {
        expect(r.frame.chord?.startedAt).toBe(prev.frame.nextChordAt);
        if (r.frame.phase === "valley") {
          expect(r.air.transitionSec).toBe(3.6);
          expect(r.air.gain).toBeCloseTo(prev.air.gain * 0.68);
          return;
        }
        expect(r.air.transitionSec).toBe(2.8);
      }
      prev = r;
    }
    throw new Error("No valley heard");
  });

  it("plays the shelter's −2 dB once, in the notes (no second trim anywhere in the director)", () => {
    const dry = simulate(0x5eed_000b, 900, () => calm({ hour: 12 }));
    const wet = simulate(0x5eed_000b, 900, () => calm({ hour: 12, rain: 0.5 }));
    const mean = (r: DirectorSimResult) => r.notes.filter((n) => n.isForeground && !n.isAwakening).reduce((s, n, _i, a) => s + n.vel / a.length, 0);
    // the garden's cells are authored a touch softer too; the shelter trim alone is −2 dB (0.794)
    expect(mean(wet) / mean(dry)).toBeGreaterThan(10 ** (-4 / 20));
    expect(mean(wet) / mean(dry)).toBeLessThan(1);
  });

  it("resumes after a long hidden gap with a fresh Awakening instead of mid-phrase notes", () => {
    const d = new MusicDirector(99);
    for (let t = 0; t < 600; t += SIM_STEP) d.poll(t, t + SIM_STEP, calm());
    const notes: ScheduledNote[] = [];
    for (let t = 4000; t < 4012; t += SIM_STEP) notes.push(...d.poll(t, t + SIM_STEP, calm()).notes);
    const melodic = notes.filter((n) => n.isForeground);
    expect(melodic.length).toBeGreaterThan(0);
    expect(melodic[0].isAwakening).toBe(true);
    expect(melodic[0].t - 4000).toBeLessThanOrEqual(3.5);
    expect(notes.every((n) => n.t >= 4000)).toBe(true);
  });

  it("accepts extra movements and exposes its clock", () => {
    const d = new MusicDirector(5);
    expect(() => d.registerMovements([CORE_MOVEMENTS[0]])).toThrow();
    d.registerMovements([{ ...CORE_MOVEMENTS[0], id: "extra" }]);
    expect(d.registered.map((m) => m.id)).toContain("extra");
    expect(d.clock).toBeInstanceOf(MusicClock);
    expect(d.clock.snap(66)).toBe(67);
  });
});

describe("music director: 8 hours", () => {
  it("keeps a singable solo line in key through a winter night", () => {
    const r = simulate(0x5eed_0007, 8 * 3600, (t) => calm({ hour: (20 + t / 3600) % 24, night: 1, seasons: [0, 0, 0.3, 0.7] }));
    const fg = r.notes.filter((n) => n.layer === "B2");
    expect(fg.some((n) => n.voice === "bambooFlute")).toBe(true);
    expect(cellLeaps(r.notes).max).toBeLessThanOrEqual(9);
    expect(r.outOfScale).toBe(0);
    expect(r.lowSeconds).toBe(0);
  });
});

describe("music + ambience on the engine's one VoicePool", () => {
  it("peaks ≤ 32 voices across every lane with timed releases, and leaks nothing after teardown", () => {
    let now = 0;
    const pool = new VoicePool(() => now);
    const nodes: { disconnected: boolean }[] = [];
    interface Src { onended: (() => void) | null; stopAt: number; stop(t?: number): void }
    const sources: { src: Src; end: number }[] = [];
    const node = () => { const n = { disconnected: false, disconnect() { n.disconnected = true; } }; nodes.push(n); return n; };
    const param = { value: 1, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} };
    const admit = (lane: VoiceLane, priority: number, at: number, dur: number) => {
      const src: Src = { onended: null, stopAt: Infinity, stop(t = now) { src.stopAt = Math.min(src.stopAt, t); } };
      const gain = Object.assign(node(), { gain: { ...param } });
      const v = pool.admit({
        lane, priority, startedAt: at, expectedEnd: at + dur, gainNode: gain as unknown as GainNode,
        nodes: [node(), node()] as unknown as AudioNode[], source: src as unknown as AudioScheduledSourceNode,
      });
      if (v) sources.push({ src, end: at + dur });
      else for (const n of nodes.slice(-3)) n.disconnected = true;               // refused: the caller frees it
    };
    const d = new MusicDirector(0x5eed_000c, CORE_MOVEMENTS);
    const rng = makeRng(77);
    let peak = 0;
    const lanePeak: Record<VoiceLane, number> = { music: 0, world: 0, ui: 0, ceremonial: 0 };
    for (let t = 0; t < 1800; t += 0.25) {
      now = t;
      // sources end on their own (onended), early when stolen or retracted
      for (const s of sources) if (s.src.onended && (s.end <= now || s.src.stopAt <= now)) s.src.onended();
      if (t % 1.5 === 0) for (const n of d.poll(t, t + 1.5, calm()).notes) admit("music", n.isForeground ? 1.5 : 1, n.t, n.dur + 2.5);
      if (rng() < 0.35) admit("world", 1 + rng(), t, 1 + rng() * 6);
      if (rng() < 0.01) admit("ceremonial", 3, t, 4 + rng() * 8);
      if (rng() < 0.02) admit("ui", 0, t, 0.3);
      pool.sweep(t);
      peak = Math.max(peak, pool.size);
      for (const l of Object.keys(lanePeak) as VoiceLane[]) lanePeak[l] = Math.max(lanePeak[l], pool.laneCount(l));
      expect(pool.size).toBeLessThanOrEqual(VOICE_CAP);
    }
    expect(VOICE_CAP).toBe(32);
    expect(MUSIC_POLYPHONY).toBe(20);
    expect(peak).toBeGreaterThan(10);
    expect(peak).toBeLessThanOrEqual(VOICE_CAP);
    expect(lanePeak.music).toBeLessThanOrEqual(VOICE_LANES.music);
    expect(lanePeak.ui).toBeLessThanOrEqual(VOICE_LANES.ui);
    pool.releaseLanes();
    expect(pool.size).toBe(0);
    expect(pool.retiringCount).toBe(0);
    expect(nodes.every((n) => n.disconnected)).toBe(true);
  });
});

describe("music director: musical freshness (P1-C)", () => {
  it("recalls an earlier chapter's phrase once in a valley, transformed, soft and in key; never on unavailable data", () => {
    const recalled = [0x5eed_0001, 0x5eed_0002, 0x5eed_0003].map((seed) => {
      const r = simulate(seed, 3 * 3600, (t) => calm({ hour: (8 + t / 3600) % 24 }));
      expect(r.outOfScale).toBe(0);
      return r.notes.filter((n) => n.cellId === "valley-recall");
    });
    expect(recalled.some((notes) => notes.length >= 3)).toBe(true);
    for (const notes of recalled) {
      for (const n of notes) {
        expect(n.voice).toBe("feltTine");
        expect(n.vel).toBeLessThanOrEqual(0.2 + 1e-9);
        expect(n.midi).toBeGreaterThanOrEqual(57);
        expect(n.midi).toBeLessThanOrEqual(86);
      }
    }
    const blind = simulate(0x5eed_0001, 2 * 3600, () => calm({ dewsKnown: false, psiLit: false, stale: true }));
    expect(blind.notes.some((n) => n.cellId === "valley-recall")).toBe(false);
  });

  it("is deterministic per seed with the motif memory in its own stream", () => {
    const a = simulate(0x5eed_0004, 3600, () => calm());
    const b = simulate(0x5eed_0004, 3600, () => calm());
    expect(a.notes.map((n) => `${n.t.toFixed(3)}:${n.midi}`)).toEqual(b.notes.map((n) => `${n.t.toFixed(3)}:${n.midi}`));
  });

  it("shapes the accompaniment's rolls by the frame: rising (jo) and falling (kyu) contours both occur", () => {
    const r = simulate(0x5eed_0005, 2 * 3600, () => calm());
    const rolls = new Map<number, number[]>();
    let key = -1, last = -Infinity;
    for (const n of r.notes.filter((x) => x.cellId === "b1-accomp").sort((x, y) => x.t - y.t)) {
      if (n.t - last > 0.3) key = n.t;
      last = n.t;
      rolls.set(key, [...(rolls.get(key) ?? []), n.midi]);
    }
    const shaped = [...rolls.values()].filter((m) => m.length >= 3);
    const up = shaped.filter((m) => m.every((x, k) => !k || x > m[k - 1]!)).length;
    const down = shaped.filter((m) => m.every((x, k) => !k || x < m[k - 1]!)).length;
    expect(up).toBeGreaterThan(0);
    expect(down).toBeGreaterThan(0);
  });
});
