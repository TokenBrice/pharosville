import { describe, expect, it } from "vitest";
import { composeAwakening, CORE_MOVEMENTS } from "./movements-core";
import { EXT_MOVEMENTS } from "./movements-ext";
import {
  ALL_MIDI_PCS, bassMidiFor, type ChordQuality, D3_HZ, D_MIDI_ROOT, isChordTone, isInKeyScale, LOW_REGISTER_MIDI,
  LOW_SAFE_REL, midiToHz, midiToLatticeHz, MODE_SCALES, MOVEMENT_KEYS, MusicClock, snapToChordOrScale,
  STALE_SUSPENDED_PROGRESSION, voiceLeadChord,
} from "./music-clock";
import {
  admissibleVariants, bannedFalls, type Cell, compileCellDetailed, HARMONIC_CEILING_MIDI, MAX_MELODIC_LEAP, maxLeap, ROLL_SPREAD_SEC,
} from "./score-kit";

const movements = [...CORE_MOVEMENTS, ...EXT_MOVEMENTS];
const progressions = [...Object.values(MOVEMENT_KEYS).flatMap((key) => key.progressions), STALE_SUSPENDED_PROGRESSION];
const falls = [[1, 0], [8, 7]] as const;

describe("chapter harmony", () => {
  it("gives each movement a pentatonic key, matching lead and distinct progressions", () => {
    expect(movements).toHaveLength(7);
    expect(Object.keys(MOVEMENT_KEYS).sort()).toEqual(movements.map((m) => m.id).sort());
    const rests: Record<string, readonly [number, number]> = {
      "dawn-ink": [1.8, 3.8], "night-ferry": [2.2, 4.4], "rain-stone-garden": [2.8, 5.2],
      "pine-wind-mole": [1.6, 3.4], "eight-ports": [1.5, 3.2], "bokashi-hour": [2, 4.2],
      "snow-stillness": [3.8, 6.8],
    };
    for (const m of movements) {
      const key = MOVEMENT_KEYS[m.id];
      expect(m.maRangeSec).toEqual(rests[m.id]);
      expect(key.id).toBe(m.id);
      expect(key.tonicMidiPc).toBe(m.tonicMidiPc);
      expect(key.leadVoice).toBe(m.leadVoice);
      expect(key.scale).toHaveLength(5);
      expect(key.scale).toContain(key.finalRel);
      for (const pc of key.scale) expect(key.scale.includes((pc + 1) % 12)).toBe(false);
      const names = key.progressions.map((p) => p.map((c) => c.symbol).join(" "));
      expect(new Set(names).size).toBe(names.length);
      expect([2, 3]).toContain(names.length);
      for (const progression of key.progressions) expect([4, 5]).toContain(progression.length);
    }
  });

  it("spells every symbol with its root and exact chord tones", () => {
    const roots = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
    const intervals: Record<ChordQuality, number[]> = {
      maj: [0, 4, 7], min: [0, 3, 7], "5": [0, 7], "6": [0, 4, 7, 9],
      sus2: [0, 2, 7], sus4: [0, 5, 7], add9: [0, 2, 4, 7],
      maj7: [0, 4, 7, 11], maj9: [0, 2, 4, 7, 11],
      m7: [0, 3, 7, 10], m9: [0, 2, 3, 7, 10], m11: [0, 2, 3, 5, 7, 10],
    };
    for (const { symbol, rootPc, quality, pcs } of progressions.flat()) {
      const suffix = quality === "maj" ? "" : quality === "min" ? "m" : quality;
      expect(symbol).toBe(roots[rootPc] + suffix);
      expect(pcs).toContain(rootPc);
      expect(pcs.every((pc) => ALL_MIDI_PCS.includes(pc))).toBe(true);
      expect(pcs.map((pc) => (pc + 12 - rootPc) % 12).sort((a, b) => a - b), symbol).toEqual(intervals[quality]);
    }
    expect(STALE_SUSPENDED_PROGRESSION.map((c) => c.symbol)).toEqual(["Dsus2", "Asus4", "Gsus2", "D5"]);
    for (const c of STALE_SUSPENDED_PROGRESSION) expect(c.pcs.every((pc) => [2, 4, 7, 9].includes(pc))).toBe(true);
  });

  it("retains common pitches, leaves space around seconds and averages at most three semitones per voice", () => {
    // Check all one-to-one assignments independently of the clock's ordered, leap-weighted scoring.
    function distance(a: readonly number[], b: readonly number[]): number {
      if (a.length > b.length) return distance(b, a);
      if (!a.length) return 0;
      return Math.min(...b.map((n, i) => Math.abs(a[0] - n) + distance(a.slice(1), b.filter((_, j) => j !== i))));
    }
    for (const progression of progressions) {
      let prev: readonly number[] = [];
      for (const spec of [...progression, progression[0]]) {
        const notes = voiceLeadChord(spec, prev);
        expect(voiceLeadChord(spec, prev)).toEqual(notes);
        expect([3, 4, 5]).toContain(notes.length);
        expect(notes.every((m) => Number.isInteger(m) && m >= 48 && m <= 76 && isChordTone(m, spec))).toBe(true);
        expect(notes.every((n, i) => i === 0 || n - notes[i - 1] >= 2), spec.symbol).toBe(true);
        const pcs = new Set(notes.map((m) => m % 12));
        expect(pcs.size).toBe(Math.min(spec.pcs.length, 5));
        expect(pcs.has(spec.rootPc)).toBe(true);
        if (spec.quality === "5") expect(notes.some((n) => notes.includes(n + 12))).toBe(true);
        for (const pc of spec.pcs) {
          const common = prev.filter((n) => n % 12 === pc);
          if (common.length) expect(common.some((n) => notes.includes(n)), spec.symbol).toBe(true);
        }
        if (prev.length) expect(distance(prev, notes) / Math.min(prev.length, notes.length)).toBeLessThanOrEqual(3);
        prev = notes;
      }
    }
  });

  it("separates a low major seventh and root even if the previous pitches touch", () => {
    const spec = MOVEMENT_KEYS["dawn-ink"].progressions[1][0];
    const notes = voiceLeadChord(spec, [49, 50, 54, 57], [45, 68]);
    expect(notes.every((n) => n >= 45 && n <= 68)).toBe(true);
    for (const n of notes) if (n < LOW_REGISTER_MIDI) expect(notes.includes(n + 1)).toBe(false);
  });

  it("maps all roots into D2–C#3 and tunes every semitone equally while preserving the legacy lattice", () => {
    expect(ALL_MIDI_PCS).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(midiToHz(D_MIDI_ROOT)).toBe(D3_HZ);
    for (const pc of ALL_MIDI_PCS) {
      const bass = bassMidiFor(pc);
      expect(bass >= 38 && bass <= 49).toBe(true);
      expect(bass % 12).toBe(pc);
      expect(bassMidiFor(pc - 23.8)).toBe(bass);
      expect(midiToHz(61 + pc) / midiToHz(60 + pc)).toBeCloseTo(2 ** (1 / 12), 10);
    }
    for (const midi of [65, 66]) {
      expect(Number.isFinite(midiToHz(midi))).toBe(true);
      expect(() => midiToLatticeHz(midi)).toThrow(RangeError);
    }
  });

  it("snaps downward on ties and avoids compound seconds unless every candidate rubs", () => {
    const key = MOVEMENT_KEYS["bokashi-hour"];
    expect(snapToChordOrScale(66, 5, key.scale)).toBe(65);
    expect(snapToChordOrScale(66, 5, key.scale, [], [52])).toBe(67);
    expect(snapToChordOrScale(65, 5, key.scale, [4, 7])).toBe(64);
    expect(snapToChordOrScale(65, 5, key.scale, [4, 7], [3])).toBe(67);
    expect(snapToChordOrScale(65, 5, key.scale, [4, 7], [3, 8])).toBe(64);
  });

  it("keeps the chapter in force through mood changes and restores the legacy clock on clear", () => {
    const clock = new MusicClock(42);
    const key = MOVEMENT_KEYS["night-ferry"];
    clock.setKey(key);
    clock.jumpTo("winter", 100);
    clock.phraseBoundary(2000);
    expect(clock.activeKey).toBe(key);
    expect(clock.tonicMidiPc).toBe(0);
    expect(clock.scale).toEqual(key.scale);
    expect(clock.finalRel).toBe(key.finalRel);
    expect(clock.snap(64)).toBe(64);
    clock.setKey(null);
    expect(clock.activeKey).toBe(null);
    expect(clock.tonicMidiPc).toBe(2);
    expect(clock.scale).toEqual(MODE_SCALES.winter);
  });
});

describe("chapter score", () => {
  it("keeps canonical cells singable in their chapter and through every kyu chord", () => {
    for (const m of movements) {
      const { tonicMidiPc, scale, finalRel, progressions } = MOVEMENT_KEYS[m.id];
      for (const phase of ["jo", "ha", "kyu"] as const) {
        const resolveFinal = phase === "kyu";
        const chords = resolveFinal ? [[], ...progressions.flat().map((c) => c.pcs)] : [[]];
        for (const cell of m[phase]) {
          for (const chordPcs of chords) {
            const opts = { movement: m.id, maSec: m.maRangeSec[0], resolveFinal, tonicMidiPc, chordPcs, forbidFalls: falls };
            const { line, notes } = compileCellDetailed(cell, 0, 0, m.bpm, scale, finalRel, opts);
            expect(admissibleVariants(cell, scale, finalRel, resolveFinal, opts)[0], cell.id).toBe(true);
            expect(maxLeap(line), cell.id).toBeLessThanOrEqual(MAX_MELODIC_LEAP);
            expect(bannedFalls(line, falls, tonicMidiPc), cell.id).toBe(0);
            for (const n of notes) {
              expect(isInKeyScale(n.midi, tonicMidiPc, scale), cell.id).toBe(true);
              if (n.midi < LOW_REGISTER_MIDI) expect(isInKeyScale(n.midi, tonicMidiPc, LOW_SAFE_REL)).toBe(true);
              if (n.orn === "h") expect(n.midi + 12).toBeLessThanOrEqual(HARMONIC_CEILING_MIDI);
            }
            if (resolveFinal) {
              const home = (tonicMidiPc + finalRel) % 12;
              const rubs = (m: number) => chordPcs.some((pc) => [1, 11].includes((m + 12 - pc) % 12));
              const landing = line[line.length - 1];
              expect(rubs(landing), cell.id).toBe(false);
              if (!rubs(home)) expect(landing % 12).toBe(home);
            }
          }
        }
      }
    }
    expect(bannedFalls([64, 63, 71, 70], falls, 3)).toBe(2);
  });

  it("caches admissibility separately for each tonic and landing chord", () => {
    const cell: Cell = { id: "cadence", voice: "feltTine", baseOctave: 4, vel: 0.5, tokens: [[2, 1], [0, 3]] };
    const forbidFalls = [[5, 0]] as const;
    const chordPcs = [9, 1, 4];
    // A major nudges D up to E, but leaves G untouched.
    expect(admissibleVariants(cell, MODE_SCALES.dawn, 0, true, { forbidFalls })[0]).toBe(false);
    expect(admissibleVariants(cell, MODE_SCALES.dawn, 0, true, { forbidFalls, chordPcs })[0]).toBe(true);
    expect(admissibleVariants(cell, MODE_SCALES.dawn, 0, true, { forbidFalls, chordPcs, tonicMidiPc: 7 })[0]).toBe(false);
  });

  it("transposes the seal, rolls the pad at the beam and keeps the echo within the harmonic ceiling", () => {
    for (const { tonicMidiPc, scale } of Object.values(MOVEMENT_KEYS)) {
      const notes = composeAwakening(42, scale, 7, 106, 100, tonicMidiPc);
      expect(notes[0]).toMatchObject({ t: 100, voice: "baren", vel: 0.45, isForeground: false });
      const seal = notes.filter((n) => n.cellId === "hanko");
      const upperOffset = scale.includes(2) ? 14 : 17;
      const root = 60 + tonicMidiPc + upperOffset > 81 ? 48 + tonicMidiPc : 60 + tonicMidiPc;
      expect(seal.map((n) => n.midi)).toEqual([root + 7, root + upperOffset, root + 12]);
      expect(seal[0].t).toBeCloseTo(101.8);
      expect(seal.every((n) => n.isForeground && n.isAwakening && n.layer === "B2")).toBe(true);
      const pad = notes.filter((n) => n.cellId === "hanko-pad");
      expect(pad.map((n) => n.midi)).toEqual([root - 12, root - 5, root]);
      pad.forEach((n, i) => {
        expect(n.t).toBeCloseTo(106 + i * ROLL_SPREAD_SEC);
        expect(n).toMatchObject({ voice: "feltTine", orn: "r", vel: 0.34, isForeground: false, isAwakening: true, layer: "A" });
      });
      const echo = notes[notes.length - 1];
      expect(echo.layer).toBe("C");
      expect(echo.midi + 12).toBeLessThanOrEqual(HARMONIC_CEILING_MIDI);
    }
    const dawn = composeAwakening(42, MODE_SCALES.dawn, 0, null);
    expect(dawn.slice(1, 4).map((n) => n.midi)).toEqual([69, 76, 74]);
    expect(dawn[3].t).toBeCloseTo(3.2);
    expect(composeAwakening(42, MODE_SCALES.dusk, 5, null)[2].midi).toBe(79);
  });

  it("avoids minor-second clusters across every movement progression in [55, 76]", () => {
    for (const [id, key] of Object.entries(MOVEMENT_KEYS)) {
      let prev: readonly number[] = [];
      for (const chord of key.progressions.flat()) {
        const v = voiceLeadChord(chord, prev, [55, 76]);
        for (let i = 1; i < v.length; i++) expect(v[i] - v[i - 1], `${id} ${chord.symbol} ${v}`).toBeGreaterThan(1);
        prev = v;
      }
    }
  });
});
