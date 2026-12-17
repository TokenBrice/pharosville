import { describe, expect, it } from "vitest";
import { makeRng } from "../engine/rng";
import { composeAwakening, CORE_MOVEMENTS } from "./movements-core";
import {
  ALLOWED_MIDI_PCS,
  D3_HZ,
  degreeToMidi,
  isAdmissibleFinal,
  MODE_FINALS,
  MODE_SCALES,
  midiToLatticeHz,
  MOODS,
  MusicClock,
  ONE_THIRD_HZ,
  relOfMidi,
  selectMood,
  snapToScale,
  type HarmonicFrame,
} from "./music-clock";
import { MusicDirector, type CellPlay, type DirectorInput } from "./music-director";
import {
  compileCellDetailed,
  LEAD_CEILING_MIDI,
  resolveVariant,
  ROLL_SPREAD_SEC,
  TRANSFORMS,
  VariantMemory,
  variantCount,
  type Cell,
  type ReedAirTarget,
  type ScheduledNote,
} from "./score-kit";
import { AIR_RUN_HARD_MAX_SEC, MUSIC_POLYPHONY } from "./sequencer";

const STEP = 1.5;

function calm(overrides: Partial<DirectorInput> = {}): DirectorInput {
  return {
    hour: 9, night: 0, seasons: [0.7, 0.3, 0, 0], storm: 0, rain: 0, snow: 0, fog: 0, attention: 0.5,
    dewsKnown: true, psiLit: true, stale: false, nextBeamAt: null, calmPsi: true, reduced: false,
    ...overrides,
  };
}

interface SimResult {
  notes: ScheduledNote[];
  air: { t: number; target: ReedAirTarget }[];
  frames: HarmonicFrame[];
  plays: CellPlay[];
  nowSounding: string[];
  outOfScale: number;
  lowSeconds: number;
  maxPolyphony: number;
  frameViolations: number;
}

function simulate(seed: number, seconds: number, inputAt: (t: number) => DirectorInput): SimResult {
  const plays: CellPlay[] = [];
  const director = new MusicDirector(seed, CORE_MOVEMENTS, { onCell: (p) => plays.push(p) });
  const notes: ScheduledNote[] = [];
  const air: SimResult["air"] = [];
  const frames: HarmonicFrame[] = [];
  const nowSounding: string[] = [];
  let outOfScale = 0;
  let lowSeconds = 0;
  let maxPolyphony = 0;
  let frameViolations = 0;
  let ringing: ScheduledNote[] = [];
  for (let t = 0; t < seconds; t += STEP) {
    const r = director.poll(t, t + STEP, inputAt(t));
    for (const n of r.notes) {
      const scale = director.scaleAt(n.t);
      if (!scale.includes(relOfMidi(n.midi)) || !ALLOWED_MIDI_PCS.includes(n.midi % 12)) outOfScale++;
      notes.push(n);
    }
    air.push({ t, target: r.air });
    frames.push(r.frame);
    nowSounding.push(r.nowSounding);
    const f = r.frame;
    if (!f.scale.includes(0) || !f.scale.includes(7) || f.scale.includes(3) || f.scale.includes(4)) frameViolations++;
    if (!isAdmissibleFinal(f.finalRel, f.scale)) frameViolations++;

    // Vertical check over everything sounding now: air pipes plus ringing notes.
    ringing = ringing.filter((n) => n.t + n.dur > t).concat(r.notes);
    const now = ringing.filter((n) => n.t <= t + STEP && n.voice !== "baren");
    maxPolyphony = Math.max(maxPolyphony, now.filter((n) => n.t <= t + STEP / 2 && n.t + n.dur > t + STEP / 2).length);
    const pitches = [...r.air.midis, ...now.map((n) => n.midi)];
    for (let i = 0; i < pitches.length; i++) {
      for (let j = i + 1; j < pitches.length; j++) {
        if (Math.abs(pitches[i] - pitches[j]) === 1 && Math.min(pitches[i], pitches[j]) < 55) lowSeconds++;
      }
    }
  }
  return { notes, air, frames, plays, nowSounding, outOfScale, lowSeconds, maxPolyphony, frameViolations };
}

/** Union of foreground note spans; returns covered seconds and the longest uncovered gap after the first note. */
function foregroundCoverage(notes: readonly ScheduledNote[], total: number): { covered: number; maxGap: number } {
  const iv = notes
    .filter((n) => n.isForeground)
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
  return { covered, maxGap };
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
    tokens: [[0, 1, "r"], [null, 1, "ma"], [5, 1], [6, 2, "h"], [2, 1]],
    variants: [[[1, 1], [2, 1]]],
  };

  it("rolls chords 35 ms apart, keeps the lead at or under A5 unless harmonic, resolves kyu onto the final", () => {
    const { notes, landingT, endSec } = compileCellDetailed(cell, 0, 10, 60, MODE_SCALES.dawn, 7, {
      movement: "m", maSec: 5, resolveFinal: true, landingSec: 7,
    });
    const roll = notes.filter((n) => n.orn === "r");
    expect(roll).toHaveLength(3);
    expect(roll[1].t - roll[0].t).toBeCloseTo(ROLL_SPREAD_SEC, 6);
    expect(roll[2].t - roll[1].t).toBeCloseTo(ROLL_SPREAD_SEC, 6);
    for (const n of notes) if (n.orn !== "h") expect(n.midi).toBeLessThanOrEqual(LEAD_CEILING_MIDI);
    expect(notes.some((n) => n.orn === "h" && n.midi > LEAD_CEILING_MIDI)).toBe(true);
    const last = notes[notes.length - 1];
    expect(relOfMidi(last.midi)).toBe(7);
    expect(last.dur).toBeGreaterThanOrEqual(6);
    expect(landingT).toBe(last.t);
    expect(endSec).toBeCloseTo(last.t + 7, 6);
    // The ma rest is in seconds, not beats: 1 beat (roll) + 5 s ma before the next note.
    expect(notes.find((n) => n.orn === undefined)?.t).toBeCloseTo(16, 6);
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
  it("rubs the baren, seals with the tine by 3.4 s and echoes in harmonics", () => {
    const notes = composeAwakening(42, MODE_SCALES.dawn, 0, null, 0);
    expect(notes[0]).toMatchObject({ t: 0, dur: 0.55, vel: 0.65, midi: 62, voice: "baren", isForeground: false, isAwakening: true });
    const tine = notes.filter((n) => n.voice === "feltTine");
    expect(tine.map((n) => n.midi)).toEqual([69, 76, 74]);
    expect(tine[0].t).toBeCloseTo(2.2, 6);
    expect(tine[2].t).toBeCloseTo(3.4, 6);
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
    expect(composeAwakening(42, MODE_SCALES.noon, 0, 120, 100).filter((n) => n.voice === "feltTine")[2].t).toBeCloseTo(103.4, 6);
  });
});

describe("music director: 2 seeds × 4 hours", () => {
  const runs = SCENARIOS.map((s) => {
    const t0 = performance.now();
    const result = simulate(s.seed, SEC, s.inputAt);
    return { ...s, result, ms: performance.now() - t0 };
  });

  for (const { name, result, ms } of runs) {
    describe(name, () => {
      it("runs fast", () => {
        expect(ms).toBeLessThan(5000);
      });

      it("never leaves the scale, never sounds F or F♯, never rubs below G3", () => {
        expect(result.notes.length).toBeGreaterThan(1000);
        expect(result.outOfScale).toBe(0);
        expect(result.notes.filter((n) => n.midi % 12 === 5 || n.midi % 12 === 6)).toHaveLength(0);
        expect(result.lowSeconds).toBe(0);
        expect(result.frameViolations).toBe(0);
        expect(result.maxPolyphony).toBeLessThanOrEqual(MUSIC_POLYPHONY);
      });

      it("keeps the reed air at 48–66 % hourly duty and never unbroken past 6 min", () => {
        let run = 0;
        let maxRun = 0;
        for (const { target } of result.air) {
          run = target.active ? run + STEP : 0;
          maxRun = Math.max(maxRun, run);
        }
        expect(maxRun).toBeLessThanOrEqual(AIR_RUN_HARD_MAX_SEC);
        for (let h = 0; h < HOURS; h++) {
          const hour = result.air.filter((a) => a.t >= h * 3600 && a.t < (h + 1) * 3600);
          const duty = hour.filter((a) => a.target.active).length / hour.length;
          expect(duty, `hour ${h}`).toBeGreaterThanOrEqual(0.48);
          expect(duty, `hour ${h}`).toBeLessThanOrEqual(0.66);
        }
        // Silent valleys really are silent; retained valleys hold a single colour pipe, never D3 or A3.
        const valleys = result.air.filter((a) => result.frames[Math.round(a.t / STEP)]?.phase === "valley");
        expect(valleys.some((a) => a.target.silentValley && !a.target.active && a.target.gain === 0)).toBe(true);
        for (const a of valleys.filter((v) => v.target.active)) {
          expect(a.target.midis).toHaveLength(1);
          expect(a.target.midis[0]).toBeGreaterThan(57);
        }
        for (const a of result.air.filter((v) => v.target.active && v.target.midis.length > 1)) {
          expect(a.target.midis.length).toBeGreaterThanOrEqual(3);
          expect(a.target.midis.length).toBeLessThanOrEqual(4);
        }
      });

      it("gives silk and tine ≥ 70 % of the melodic note-ons", () => {
        const fg = result.notes.filter((n) => n.isForeground);
        const share = fg.filter((n) => n.voice === "silkPluck" || n.voice === "feltTine").length / fg.length;
        expect(share).toBeGreaterThanOrEqual(0.7);
        expect(fg.some((n) => n.voice === "bambooFlute")).toBe(true);
      });

      it("leaves 45–75 % of the time to ma, with no foreground silence past 48 s", () => {
        const { covered, maxGap } = foregroundCoverage(result.notes, SEC);
        const silence = 1 - covered / SEC;
        expect(silence).toBeGreaterThanOrEqual(0.45);
        expect(silence).toBeLessThanOrEqual(0.75);
        expect(maxGap).toBeLessThanOrEqual(48);
      });

      it("opens with the Awakening: first melodic note by 3.5 s", () => {
        const first = result.notes.find((n) => n.isForeground);
        expect(first?.isAwakening).toBe(true);
        expect(first?.t).toBeLessThanOrEqual(3.5);
        expect(result.air.find((a) => a.target.active)?.t).toBeLessThanOrEqual(1.5);
      });

      it("never repeats a (movement, cell, variant) tuple within 60 minutes", () => {
        const last = new Map<string, number>();
        let repeats = 0;
        for (const p of result.plays) {
          const key = `${p.movement}/${p.cellId}/${p.variantIdx}`;
          const at = last.get(key);
          if (at !== undefined && p.t - at < 3600) repeats++;
          last.set(key, p.t);
        }
        expect(result.plays.length).toBeGreaterThan(300);
        expect(repeats).toBe(0);
        // The first pass of every cell is its canonical variant.
        const firsts = new Map<string, number>();
        for (const p of result.plays) if (!firsts.has(`${p.movement}/${p.cellId}`)) firsts.set(`${p.movement}/${p.cellId}`, p.variantIdx);
        for (const v of firsts.values()) expect(v).toBe(0);
      });
    });
  }

  it("glides through moods and movements as the day turns", () => {
    const evening = runs[1].result;
    const moods = new Set(evening.frames.map((f) => f.mood));
    expect(moods.has("noon") && moods.has("dusk")).toBe(true);
    const movements = new Set(evening.frames.map((f) => f.movement));
    expect(movements).toEqual(new Set(["dawn-ink", "rain-stone-garden", "night-ferry"]));
    expect(evening.nowSounding.some((s) => s === "Rain on the Stone Garden · Sheltered Eaves · sheltered in rain")).toBe(true);
    expect(runs[0].result.nowSounding[0]).toBe("Dawn Ink · Silk & Morning Mist");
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
    // Switched at the next phrase boundary, not before 300 s and well within one section.
    const switched = after.find((f) => f.movement === "rain-stone-garden");
    expect(switched).toBeDefined();
    expect((switched?.t0 ?? Infinity) - 300).toBeLessThan(200);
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

  it("resumes after a long hidden gap with a fresh Awakening instead of mid-phrase notes", () => {
    const d = new MusicDirector(99);
    for (let t = 0; t < 600; t += STEP) d.poll(t, t + STEP, calm());
    const notes: ScheduledNote[] = [];
    for (let t = 4000; t < 4012; t += STEP) notes.push(...d.poll(t, t + STEP, calm()).notes);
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
