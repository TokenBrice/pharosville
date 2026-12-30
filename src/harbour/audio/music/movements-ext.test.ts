import { beforeAll, describe, expect, it } from "vitest";
import { daySeed, directorInput } from "../music";
import { LAYER_C_HARM_RANGE, LayerCPlanner, type LayerCContext } from "./layer-c";
import { CORE_MOVEMENTS } from "./movements-core";
import { EXT_MOVEMENTS } from "./movements-ext";
import { calm, countTupleRepeats, SIM_STEP, simulateDirector, spanCoverage } from "./__fixtures__/director-sim";
import {
  isChordTone,
  isInKeyScale,
  MOVEMENT_KEYS,
  LOW_REGISTER_MIDI,
  LOW_SAFE_REL,
  MODE_FINALS,
  MODE_SCALES,
  MOODS,
  relOfMidi,
  type FramePhase,
  type HarmonicFrame,
  type MoodId,
} from "./music-clock";
import { MusicDirector, type CellPlay, type DirectorInput } from "./music-director";
import { octaveBiasForSeat, REGISTER_COOLDOWN, REGISTER_SEATS, RegisterBag, voiceWeightForSeat } from "./register-bag";
import { MUSIC_POLYPHONY } from "./sequencer";
import {
  admissibleVariants,
  bannedFalls,
  compileCellDetailed,
  HARMONIC_CEILING_MIDI,
  LEAD_CEILING_MIDI,
  rubatoScale,
  MAX_LANDING_APPROACH,
  MAX_MELODIC_LEAP,
  maxLeap,
  ROLL_SPREAD_SEC,
  variantCount,
  type ScheduledNote,
} from "./score-kit";

const ALL = [...CORE_MOVEMENTS, ...EXT_MOVEMENTS];
const isFSharpOrF = (m: number): boolean => m % 12 === 5 || m % 12 === 6;

describe("extended movements: authoring", () => {
  it("declares the four movements' metadata", () => {
    const meta = EXT_MOVEMENTS.map(({ id, title, subtitle, moods, bpm, maRangeSec, chapterSec, weight, rainOnly, forbidFalls, rubato }) =>
      ({ id, title, subtitle, moods, bpm, maRangeSec, chapterSec, weight, rainOnly, forbidFalls, rubato }));
    const none = { rainOnly: undefined, forbidFalls: undefined, rubato: undefined };
    expect(meta).toEqual([
      { id: "pine-wind-mole", title: "Pine Wind on the Mole", subtitle: "Single-Mallet 5/4", moods: ["dawn", "noon"], bpm: 64, maRangeSec: [1.6, 3.4], chapterSec: [180, 300], weight: 1, ...none },
      { id: "eight-ports", title: "Eight Ports", subtitle: "Midday 6/8", moods: ["noon"], bpm: 70, maRangeSec: [1.5, 3.2], chapterSec: [180, 320], weight: 1, ...none },
      { id: "bokashi-hour", title: "Bokashi Hour", subtitle: "Golden-Hour Rubato", moods: ["dusk"], bpm: 56, maRangeSec: [2, 4.2], chapterSec: [180, 320], weight: 1, ...none, rubato: 0.06 },
      { id: "snow-stillness", title: "Snow Stillness", subtitle: "Open Fourths & Frost", moods: ["winter"], bpm: 40, maRangeSec: [3.8, 6.8], chapterSec: [180, 300], weight: 1, ...none, forbidFalls: [[1, 0], [8, 7]] },
    ]);
    const ids = ALL.flatMap((m) => [...m.jo, ...m.ha, ...m.kyu].map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of EXT_MOVEMENTS) {
      expect(m.tonicMidiPc).toBe(MOVEMENT_KEYS[m.id].tonicMidiPc);
      expect(m.leadVoice).toBe(MOVEMENT_KEYS[m.id].leadVoice);
      expect(m.jo.length, m.id).toBeGreaterThanOrEqual(3);
      expect(m.ha.length, m.id).toBeGreaterThanOrEqual(5);
      expect(m.ha.length, m.id).toBeLessThanOrEqual(6);
      expect(m.kyu.length, m.id).toBeGreaterThanOrEqual(2);
      for (const c of [...m.jo, ...m.ha, ...m.kyu]) expect(variantCount(c), c.id).toBe(30);
      expect(m.ha.some((c) => c.voice === "bambooFlute"), m.id).toBe(true);
      expect(m.kyu.every((c) => c.voice === "silkPluck" || c.voice === "feltTine"), m.id).toBe(true);
    }
  });

  it("offers at least two non-rain movements for every mood", () => {
    for (const mood of MOODS) expect(ALL.filter((m) => !m.rainOnly && m.moods.includes(mood)).length, mood).toBeGreaterThanOrEqual(2);
  });

  it("anchors the warm bass on D, G and A only, and keeps Snow Stillness free of E♭→D and B♭→A falls", () => {
    const mod5 = (d: number): number => ((d % 5) + 5) % 5;
    for (const m of EXT_MOVEMENTS) {
      for (const c of [...m.jo, ...m.ha, ...m.kyu]) {
        const versions = [c.tokens, ...(c.variants ?? [])];
        if (c.voice === "warmBass") {
          for (const v of versions) for (const [d] of v) if (d !== null) expect([0, 2, 3], c.id).toContain(mod5(d));
          for (const mood of MOODS) {
            for (const n of compileCellDetailed(c, 0, 0, m.bpm, MODE_SCALES[mood], 0, { movement: m.id, maSec: 1 }).notes) {
              expect(LOW_SAFE_REL, `${c.id} ${mood}`).toContain(relOfMidi(n.midi));
              expect(n.midi, `${c.id} ${mood}`).toBeLessThanOrEqual(57);
            }
          }
        }
        if (m.id !== "snow-stillness") continue;
        for (const v of versions) {
          const degs = v.map(([d]) => d).filter((d): d is number => d !== null);
          for (let i = 1; i < degs.length; i++) {
            const fall = degs[i - 1] - degs[i] === 1 && (mod5(degs[i - 1]) === 1 || mod5(degs[i - 1]) === 4);
            expect(fall, `${c.id}: ${degs[i - 1]}→${degs[i]}`).toBe(false);
          }
        }
      }
    }
  });

  it("keeps the sounding octave of pennant variant 20 at or below D7", () => {
    const pennant = EXT_MOVEMENTS.flatMap((m) => m.ha).find((c) => c.id === "ep-h-pennant")!;
    const { notes } = compileCellDetailed(pennant, 20, 0, 60, MODE_SCALES.dawn, 0, { movement: "eight-ports", maSec: 1 });
    const sounding = notes.filter((n) => n.orn === "h").map((n) => n.midi + 12);
    expect(HARMONIC_CEILING_MIDI).toBe(98);
    expect(sounding[0]).toBe(91); // G6, folded down from G7
    expect(Math.max(...sounding)).toBeLessThanOrEqual(HARMONIC_CEILING_MIDI);
  });

  it("across every cell × mood × final: canonical v0 admitted, ≥ 5 admitted variants, clean register, kyu home ≤ 7 st", () => {
    let lines = 0;
    const bad: string[] = [];
    for (const m of EXT_MOVEMENTS) {
      for (const phase of ["jo", "ha", "kyu"] as const) {
        for (const c of m[phase]) {
          for (const mood of MOODS) {
            for (const f of MODE_FINALS[mood]) {
              const resolve = phase === "kyu";
              const scale = MODE_SCALES[mood];
              const ok = admissibleVariants(c, scale, f, resolve, m.forbidFalls ? { forbidFalls: m.forbidFalls } : {});
              if (!ok[0]) bad.push(`${c.id} v0 in ${mood}/${f}`);
              let okCount = 0;
              for (let i = 0; i < ok.length; i++) if (ok[i]) okCount++;
              if (okCount < 5) bad.push(`${c.id} in ${mood}/${f}: admitted ${okCount} < 5`);
              for (let v = 0; v < variantCount(c); v++) {
                const { notes, line } = compileCellDetailed(c, v, 0, m.bpm, scale, f, { movement: m.id, maSec: 1, resolveFinal: resolve });
                lines++;
                for (const n of notes) {
                  if (isFSharpOrF(n.midi)) bad.push(`${c.id}#${v} F/F# ${n.midi}`);
                  const rel = relOfMidi(n.midi);
                  if (!scale.includes(rel)) bad.push(`${c.id}#${v} ${mood} rel ${rel}`);
                  if (!(n.midi >= LOW_REGISTER_MIDI) && !LOW_SAFE_REL.includes(rel)) bad.push(`${c.id}#${v} low ${n.midi}`);
                }
                if (resolve && line.length >= 2) {
                  const prev = line[line.length - 2], home = line[line.length - 1];
                  if (!(Math.abs(home - prev) <= MAX_LANDING_APPROACH)) bad.push(`${c.id}#${v} ${mood}/${f}: approach ${Math.abs(home - prev)}`);
                  if (prev - home === 1) bad.push(`${c.id}#${v} ${mood}/${f}: falling semitone ${prev}→${home}`);
                  if (relOfMidi(home) !== f) bad.push(`${c.id}#${v} ${mood}/${f}: home ${relOfMidi(home)}`);
                }
                if (ok[v]) {
                  const leap = maxLeap(line);
                  if (!(leap <= MAX_MELODIC_LEAP)) bad.push(`${c.id}#${v} ${mood}/${f}: leap ${leap}`);
                  const bf = bannedFalls(line, m.forbidFalls);
                  if (bf !== 0) bad.push(`${c.id}#${v} ${mood}/${f}: bannedFalls ${bf}`);
                }
              }
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(lines).toBeGreaterThan(10000);
  });

  it("Snow Stillness never sounds E♭→D or B♭→A: every admissible compiled line, at every seat's octave lean, ≥ 5 variants and v0", () => {
    const snow = EXT_MOVEMENTS.find((m) => m.id === "snow-stillness")!;
    expect(bannedFalls([63, 62, 70, 69], snow.forbidFalls)).toBe(2);                 // E♭4→D4, B♭4→A4
    expect(bannedFalls([62, 63, 69, 70, 74, 62, 70, 74], snow.forbidFalls)).toBe(0);  // rises and other falls pass
    let lines = 0;
    const bad: string[] = [];
    for (const phase of ["jo", "ha", "kyu"] as const) {
      for (const c of snow[phase]) {
        for (const mood of MOODS) {
          for (const f of MODE_FINALS[mood]) {
            for (const bias of [-1, 0, 1]) {
              const resolve = phase === "kyu";
              const ok = admissibleVariants(c, MODE_SCALES[mood], f, resolve, { forbidFalls: snow.forbidFalls!, octaveBias: bias });
              if (!ok[0]) bad.push(`${c.id} v0 ${mood}/${f} bias ${bias}`);
              let okCount = 0;
              for (let i = 0; i < ok.length; i++) if (ok[i]) okCount++;
              if (okCount < 5) bad.push(`${c.id} ${mood}/${f} bias ${bias}: admitted ${okCount} < 5`);
              for (let v = 0; v < ok.length; v++) {
                if (!ok[v]) continue;
                const { line } = compileCellDetailed(c, v, 0, snow.bpm, MODE_SCALES[mood], f, {
                  movement: snow.id, maSec: 1, resolveFinal: resolve, octaveBias: bias,
                });
                const bf = bannedFalls(line, snow.forbidFalls);
                if (bf !== 0) bad.push(`${c.id}#${v} ${mood}/${f} bias ${bias}: bannedFalls ${bf}`);
                lines++;
              }
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(lines).toBeGreaterThan(3000);
  });

  it("every cell keeps v0 and ≥ 5 admissible variants at its register seat's octave lean, never past A5", () => {
    const bad: string[] = [];
    for (const m of ALL) {
      for (const phase of ["jo", "ha", "kyu"] as const) {
        for (const c of m[phase]) {
          for (const seat of REGISTER_SEATS) {
            const bias = octaveBiasForSeat(c.voice, seat);
            for (const mood of MOODS) {
              for (const f of MODE_FINALS[mood]) {
                const ok = admissibleVariants(c, MODE_SCALES[mood], f, phase === "kyu", { ...(m.forbidFalls ? { forbidFalls: m.forbidFalls } : {}), octaveBias: bias });
                if (!ok[0]) bad.push(`${c.id} ${seat.id} ${mood}/${f} v0`);
                let okCount = 0;
                for (let i = 0; i < ok.length; i++) if (ok[i]) okCount++;
                if (okCount < 5) bad.push(`${c.id} ${seat.id} ${mood}/${f}: admitted ${okCount} < 5`);
                const floor = c.voice === "bambooFlute" ? 62 : 43;
                for (const n of compileCellDetailed(c, 0, 0, m.bpm, MODE_SCALES[mood], f, { movement: m.id, maSec: 1, resolveFinal: phase === "kyu", octaveBias: bias }).notes) {
                  // positive ranges, negated: a NaN pitch fails both
                  if (!(n.orn === "h" || n.midi <= LEAD_CEILING_MIDI)) bad.push(`${c.id} ${seat.id}: ${n.midi} > ${LEAD_CEILING_MIDI}`);
                  if (!(n.midi >= floor)) bad.push(`${c.id} ${seat.id}: ${n.midi} < ${floor}`);
                }
              }
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("Bokashi Hour breathes a deterministic phrase-arched rubato: brisker mid-phrase, broader into ma and the final note", () => {
    const bh = EXT_MOVEMENTS.find((m) => m.id === "bokashi-hour")!;
    expect(bh.rubato).toBe(0.06);
    // each note's beat length against the strict tempo's (the same notes, in the same order)
    const ratios = (rubato: number): number[] => {
      const out: number[] = [];
      for (const c of [...bh.jo, ...bh.ha]) {
        for (let v = 0; v < 1 + (c.variants?.length ?? 0); v++) {
          const strict = compileCellDetailed(c, v, 0, bh.bpm, MODE_SCALES.dusk, 0, { movement: bh.id, maSec: 2 }).notes;
          const free = compileCellDetailed(c, v, 0, bh.bpm, MODE_SCALES.dusk, 0, { movement: bh.id, maSec: 2, rubato }).notes;
          expect(free.map((n) => n.midi)).toEqual(strict.map((n) => n.midi));
          free.forEach((n, i) => out.push(n.dur / strict[i]!.dur));
        }
      }
      return out;
    };
    const strict = ratios(0), rubato = ratios(bh.rubato!);
    for (const r of strict) expect(r).toBeCloseTo(1, 9);
    const mean = rubato.reduce((a, b) => a + b, 0) / rubato.length;
    const sd = Math.sqrt(rubato.reduce((a, b) => a + (b - mean) ** 2, 0) / rubato.length);
    expect(sd).toBeGreaterThan(0.03);                       // a strict tempo's IOI spread is 0
    expect(Math.min(...rubato)).toBeGreaterThanOrEqual(1 - 0.06 - 1e-9);
    expect(Math.max(...rubato)).toBeLessThanOrEqual(1 + 0.12 + 1e-9);
    expect(Math.abs(mean - 1)).toBeLessThan(0.06);
    // the arch itself: the middle of a phrase is brisker than its edges; the note into a ma and the last broaden
    const tok = bh.jo.find((c) => c.id === "bh-j-glow")!.tokens;
    const mid = Math.floor((tok.length - 1) / 2);
    expect(rubatoScale(tok, mid, 0.06)).toBeLessThan(1);
    expect(rubatoScale(tok, 0, 0.06)).toBeGreaterThan(1);
    expect(rubatoScale(tok, tok.length - 1, 0.06)).toBeCloseTo(1 + 0.06 + 0.06, 9);
    const intoMa = tok.findIndex((t, i) => t[0] !== null && tok[i + 1]?.[2] === "ma");
    const arch = 1 + 0.06 * Math.cos((2 * Math.PI * intoMa) / (tok.length - 1));
    expect(intoMa).toBeGreaterThan(0);
    expect(rubatoScale(tok, intoMa, 0.06) - arch).toBeCloseTo(0.06, 9);
    expect(rubatoScale(tok, 3, 0)).toBe(1);
    // deterministic (no RNG drawn), so a cell compiles the same twice
    const a = compileCellDetailed(bh.ha[0]!, 3, 10, bh.bpm, MODE_SCALES.dusk, 5, { movement: bh.id, maSec: 3, rubato: 0.06 });
    expect(compileCellDetailed(bh.ha[0]!, 3, 10, bh.bpm, MODE_SCALES.dusk, 5, { movement: bh.id, maSec: 3, rubato: 0.06 })).toEqual(a);
  });
});

// --- the seven movements together in the director ---------------------------------------------------------------

const STEP = SIM_STEP;
const HOURS = 4;
const SEC = HOURS * 3600;

const SEASONS: { name: string; seed: number; inputAt: (t: number) => DirectorInput }[] = [
  { name: "spring dawn", seed: 0x2b_0001, inputAt: (t) => calm({ hour: 5 + t / 3600, attention: 0.5 + 0.4 * Math.sin(t / 900) }) },
  { name: "summer noon", seed: 0x2b_0002, inputAt: (t) => calm({ hour: 11 + t / 3600, seasons: [0, 1, 0, 0], attention: 0.4 + 0.3 * Math.cos(t / 800) }) },
  {
    name: "autumn dusk", seed: 0x2b_0003,
    inputAt: (t) => calm({ hour: 18.5 + t / 3600, night: t > 1800 ? 1 : 0, seasons: [0, 0, 1, 0], attention: 0.3 + 0.3 * Math.cos(t / 700) }),
  },
  { name: "winter night", seed: 0x2b_0004, inputAt: (t) => calm({ hour: (21 + t / 3600) % 24, night: 1, seasons: [0, 0, 0.2, 0.8], attention: 0.4 }) },
];

const run = (seed: number, inputAt: (t: number) => DirectorInput, name: string) => ({
  name, ...simulateDirector(seed, ALL, SEC, inputAt, STEP),
});

const coverage = (notes: readonly ScheduledNote[], total: number, combined = false) =>
  spanCoverage(notes, total, (n) => n.layer === "B2" || (combined && (n.layer === "B1" || n.layer === "C")));

describe("seven movements in the director: 4 seasons × 4 hours", () => {
  // simulated in a hook, not at collection: a filtered run that skips this suite never pays for it
  let runs: ReturnType<typeof run>[] = [];
  let fg: ScheduledNote[] = [];
  beforeAll(() => {
    runs = SEASONS.map((s) => run(s.seed, s.inputAt, s.name));
    fg = runs.flatMap((r) => r.notes).filter((n) => n.isForeground);
  }, 60_000);
  const share = (...voices: string[]): number => fg.filter((n) => voices.includes(n.voice)).length / fg.length;

  it("covers all four moods", () => {
    expect(new Set(runs.flatMap((r) => [...r.moods]))).toEqual(new Set(MOODS));
  });

  it("plays every one of the four new movements", () => {
    const played = new Set(runs.flatMap((r) => r.plays.map((p) => p.movement)));
    for (const m of EXT_MOVEMENTS) expect(played.has(m.id), m.id).toBe(true);
  });

  it("stays in the chapter key or chord without minor seconds below G3", () => {
    for (const r of runs) {
      expect(r.outOfScale, r.name).toBe(0);
      expect(r.lowSeconds, r.name).toBe(0);
    }
  });

  it("never repeats a (movement, cell, variant) tuple within 60 minutes", () => {
    for (const r of runs) expect(countTupleRepeats(r.plays), r.name).toBe(0);
  });

  it("gives silk, tine and flute at least three quarters of all B2 attacks", () => {
    expect(share("silkPluck", "feltTine", "bambooFlute")).toBeGreaterThanOrEqual(0.75);
    expect(share("bambooFlute")).toBeGreaterThan(0);
  });

  it("leaves breathing space for the soloist and no combined gap past twelve seconds", () => {
    for (const r of runs) {
      const { silence } = coverage(r.notes, SEC);
      expect(silence, r.name).toBeGreaterThanOrEqual(0.15);
      expect(silence, r.name).toBeLessThanOrEqual(0.70);
      expect(coverage(r.notes, SEC, true).maxGap, r.name).toBeLessThanOrEqual(12);
    }
  });

  it("keeps the reed air at 95–100 % hourly duty", () => {
    for (const r of runs) {
      const per = 3600 / STEP;
      for (let h = 0; h < HOURS; h++) {
        const hour = r.airOn.slice(h * per, (h + 1) * per);
        const duty = hour.filter(Boolean).length / hour.length;
        expect(duty, `${r.name} hour ${h}`).toBeGreaterThanOrEqual(0.95);
        expect(duty, `${r.name} hour ${h}`).toBeLessThanOrEqual(1);
      }
    }
  });
});

// --- Layer C ------------------------------------------------------------------------------------------------------

function frame(phase: FramePhase, mood: MoodId = "dawn"): HarmonicFrame {
  return {
    t0: 0, tonicMidiPc: 2, mood, scale: MODE_SCALES[mood], finalRel: 0, airMidis: [50, 57, 64], chordTones: [62, 64, 69],
    avoid: [50, 57, 64], pulseSec: null, maUntil: 0, phase, energy: 0.3, darkness: 0.2, tension: 0, stale: false, movement: "dawn-ink",
  };
}

function layerC(seed: number, seconds: number, ctx: Partial<LayerCContext> & { frame: HarmonicFrame }, step = 1.5): ScheduledNote[] {
  const p = new LayerCPlanner(seed);
  const out: ScheduledNote[] = [];
  const full: LayerCContext = { attention: 1, reduced: false, velScale: 1, ...ctx };
  for (let t = 0; t < seconds; t += step) out.push(...p.poll(t, t + step, full));
  return out;
}

const events = (notes: readonly ScheduledNote[]): number => notes.length;

describe("Layer C: grounded counter-gestures", () => {
  it("is deterministic and only ever ripples the water harp or rings sparse silk harmonics, in tune, behind the melody", () => {
    const a = layerC(7, 3600, { frame: frame("ma") });
    expect(layerC(7, 3600, { frame: frame("ma") })).toEqual(a);
    expect(a.length).toBeGreaterThan(150);
    for (const mood of MOODS) {
      const notes = layerC(11, 1800, { frame: frame("valley", mood) });
      for (const n of notes) {
        expect(n.isForeground).toBe(false);
        expect(n.layer).toBe("C");
        expect(isFSharpOrF(n.midi)).toBe(false);
        expect(MODE_SCALES[mood]).toContain(relOfMidi(n.midi));
        expect(n.movement).toBe("dawn-ink");
        if (n.voice === "waterHarp") {
          expect(n.cellId).toBe("layer-c-water");
          expect(n.midi).toBeGreaterThanOrEqual(74);
          expect(n.midi).toBeLessThanOrEqual(86);
          expect(n.dur).toBe(0.9);
        } else {
          expect(n.voice).toBe("silkPluck");
          expect(n.orn).toBe("h");
          expect(n.cellId).toBe("layer-c-harm");
          // written D4–A5: the harmonic ("h") sounds an octave up, D5–A6
          expect(n.midi).toBeGreaterThanOrEqual(LAYER_C_HARM_RANGE[0]);
          expect(n.midi).toBeLessThanOrEqual(LAYER_C_HARM_RANGE[1]);
          expect(n.midi + 12).toBeGreaterThanOrEqual(74);
          expect(n.midi + 12).toBeLessThanOrEqual(93);
        }
        for (const av of [50, 57, 64]) expect([1, 11], `${n.midi} rubs ${av}`).not.toContain((((n.midi - av) % 12) + 12) % 12);
      }
    }
    const water = a.filter((n) => n.voice === "waterHarp").length;
    expect(water / a.length).toBeGreaterThan(0.6);
    const near = layerC(7, 3600, { frame: frame("ma"), gardenWeight: 3, gardenPan: 0.6 });
    const nearWater = near.filter((n) => n.voice === "waterHarp");
    expect(nearWater.length / near.length).toBeGreaterThan(water / a.length);
    expect(Math.max(...nearWater.map((n) => n.pan ?? 0))).toBeLessThanOrEqual(0.74 + 1e-9);
    expect(Math.min(...nearWater.map((n) => n.pan ?? 0))).toBeGreaterThanOrEqual(0.46 - 1e-9);
  });

  it("thins to ×0.25 under the melody, fills ×1.25 across valleys, and drops single notes under reduced motion", () => {
    const sec = 40000;
    const ma = events(layerC(3, sec, { frame: frame("ma"), reduced: true }));
    const ha = events(layerC(3, sec, { frame: frame("ha"), reduced: true }));
    const valley = events(layerC(3, sec, { frame: frame("valley"), reduced: true }));
    expect(ma / sec).toBeGreaterThan(0.055 * 0.85);
    expect(ma / sec).toBeLessThan(0.055 * 1.15);
    expect(ma / ha).toBeGreaterThan(3.4);
    expect(ma / ha).toBeLessThan(4.6);
    expect(valley).toBeGreaterThan(ma * 1.1);
    const lowAttention = events(layerC(3, sec, { frame: frame("ma"), reduced: true, attention: 0, unavailable: true }));
    expect(lowAttention / ma).toBeGreaterThan(0.55 * 0.5 * 0.85);
    expect(lowAttention / ma).toBeLessThan(0.55 * 0.5 * 1.15);
    // reduced: every gesture is one note, never a cluster of drops
    const reduced = layerC(3, sec, { frame: frame("ma"), reduced: true }).map((n) => n.t);
    let close = 0;
    for (let i = 1; i < reduced.length; i++) if (reduced[i] - reduced[i - 1] < 0.65) close++;
    expect(close / reduced.length).toBeLessThan(0.08);
    const full = layerC(3, sec, { frame: frame("ma") });
    expect(full.length).toBeGreaterThan(ma);
    expect(full.length).toBeLessThan(ma * 1.25);
  });

  it("drops what it missed instead of catching up after a long jump", () => {
    const p = new LayerCPlanner(5);
    const ctx: LayerCContext = { frame: frame("valley"), attention: 1, reduced: false, velScale: 1 };
    p.poll(0, 1.5, ctx);
    const after = p.poll(5000, 5001.5, ctx);
    expect(after.length).toBeLessThanOrEqual(3);
    for (const n of after) expect(n.t).toBeGreaterThanOrEqual(5000);
    p.reset(6000);
    const r = p.poll(6000, 6001.5, ctx);
    for (const n of r) expect(n.t).toBeGreaterThanOrEqual(6000);
  });

  it("an empty or already-planned window draws nothing from its stream (a pause never shifts what follows)", () => {
    const ctx: LayerCContext = { frame: frame("valley"), attention: 1, reduced: false, velScale: 1 };
    const a = new LayerCPlanner(9), b = new LayerCPlanner(9);
    const outA: ScheduledNote[] = [], outB: ScheduledNote[] = [];
    for (let t = 0; t < 600; t += 1.5) {
      outA.push(...a.poll(t, t + 1.5, ctx));
      outB.push(...b.poll(t, t + 1.5, ctx));
      // b re-polls the window it already planned (a requeued lookahead), and an empty one
      expect(b.poll(t, t + 1.5, ctx)).toEqual([]);
      expect(b.poll(t + 1.5, t + 1.5, ctx)).toEqual([]);
      expect(b.poll(t + 0.5, t + 1, ctx)).toEqual([]);
    }
    expect(outB).toEqual(outA);
  });
});

// --- Register bag -------------------------------------------------------------------------------------------------

describe("register bag", () => {
  it("is deterministic, visits all six seats, and honours the cooldown across 200 draws", () => {
    expect(REGISTER_SEATS.map((s) => s.id)).toEqual(["low-silk", "mid-silk", "mid-tine", "high-tine", "mid-flute", "high-flute"]);
    for (const s of REGISTER_SEATS) expect([-1, 0, 1]).toContain(s.octaveBias);
    const draw = (seed: number): string[] => {
      const bag = new RegisterBag(seed);
      return [bag.current.id, ...Array.from({ length: 200 }, () => bag.next().id)];
    };
    const a = draw(42);
    expect(draw(42)).toEqual(a);
    expect(draw(43)).not.toEqual(a);
    expect(new Set(a).size).toBe(6);
    for (let i = 1; i < a.length; i++) {
      for (let k = 1; k <= REGISTER_COOLDOWN && i - k >= 0; k++) expect(a[i], `draw ${i}`).not.toBe(a[i - k]);
    }
    const bag = new RegisterBag(42);
    bag.next();
    bag.reset();
    expect([bag.current.id, ...Array.from({ length: 200 }, () => bag.next().id)]).toEqual(a);
  });

  it("matches the chapter voice and uses a free seat when both flutes are cooling down", () => {
    const bag = new RegisterBag(42);
    for (let i = 0; i < 2; i++) expect(bag.pickMatching("feltTine").preferredVoices).not.toContain("bambooFlute");
    const first = bag.pickMatching("bambooFlute"), second = bag.pickMatching("bambooFlute");
    expect(first.preferredVoices).toContain("bambooFlute");
    expect(second.preferredVoices).toContain("bambooFlute");
    expect(first.id).not.toBe(second.id);
    expect(bag.pickMatching("bambooFlute").preferredVoices).not.toContain("bambooFlute");
  });

  it("leans gently toward a seat's voices without silencing any", () => {
    const seat = REGISTER_SEATS[0];
    expect(voiceWeightForSeat("silkPluck", seat)).toBe(1.35);
    for (const v of ["feltTine", "bambooFlute", "warmBass", "woodMarimba"] as const) expect(voiceWeightForSeat(v, seat)).toBe(1);
  });
});

// --- the whole score with Layer C: 4 seeds × 8 h, every season ----------------------------------------------------

/** The score simulation's world: the hour moves, rain every 50 min, stale data from 2.5 to 2.67 h. */
function worldAt(t: number, startHour: number, seasons: readonly [number, number, number, number]): DirectorInput {
  const hour = (startHour + t / 3600) % 24;
  const rainy = t % 3000 >= 2400;
  const stale = t >= 9000 && t < 9600;
  return directorInput({
    hour, night: hour >= 20 || hour < 5 ? 1 : 0, seasons, storm: rainy ? 0.5 : 0.05, rain: rainy ? 0.4 : 0, snow: 0,
    fog: stale ? 0.5 : 0, attention: (Math.floor(t / 900) % 3) === 2 ? 0.2 : 1, dewsKnown: true, psiLit: true, stale,
  });
}

interface FullRun {
  name: string;
  notes: ScheduledNote[];
  plays: CellPlay[];
  /** Total simulated seconds. */
  seconds: number;
  /** The movement playing at each `FULL_STEP` poll. */
  movementAt: (string | null)[];
  offScale: number;
  rubs: number;
  stale: number;
}

const FULL_HOURS = 8;
const FULL_STEP = 1.5;
const FULL: { name: string; date: Date; seasons: readonly [number, number, number, number]; start: number }[] = [
  { name: "2026-01-04 summer 07:00", date: new Date(2026, 0, 4, 12), seasons: [0, 1, 0, 0], start: 7 },
  { name: "2026-01-02 spring 14:00", date: new Date(2026, 0, 2, 12), seasons: [1, 0, 0, 0], start: 14 },
  { name: "2026-01-03 autumn 07:00", date: new Date(2026, 0, 3, 12), seasons: [0, 0, 1, 0], start: 7 },
  { name: "2026-02-06 winter 14:00", date: new Date(2026, 1, 6, 12), seasons: [0, 0, 0, 1], start: 14 },
];

function fullRun(seed: number, inputAt: (t: number) => DirectorInput, seconds: number, name: string): FullRun {
  const plays: CellPlay[] = [];
  const d = new MusicDirector(seed, ALL, { onCell: (p) => plays.push(p), layerC: true });
  const notes: ScheduledNote[] = [];
  const movementAt: (string | null)[] = [];
  let offScale = 0, rubs = 0, stale = 0;
  for (let t = 0; t < seconds; t += FULL_STEP) {
    const r = d.poll(t, t + FULL_STEP, inputAt(t));
    movementAt.push(d.movementAt(t));
    for (const n of r.notes) {
      notes.push(n);
      const chord = d.chordAt(n.t);
      if (n.voice !== "baren" && !isInKeyScale(n.midi, d.tonicAt(n.t), d.scaleAt(n.t)) && !(chord && isChordTone(n.midi, chord))) offScale++;
      if (!n.cellId.startsWith("layer-c-")) continue;
      for (const a of r.air.midis) if ([1, 11].includes((((n.midi - a) % 12) + 12) % 12)) rubs++;
      if (n.movement !== d.movementAt(n.t)) stale++;
    }
  }
  return { name, seconds, notes, plays, movementAt, offScale, rubs, stale };
}

function peakVoices(notes: readonly ScheduledNote[]): number {
  const ev: [number, number][] = [];
  for (const n of notes) if (n.voice !== "baren") ev.push([n.t, 1], [n.t + n.dur, -1]);
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let k = 0, peak = 0;
  for (const [, d] of ev) { k += d; peak = Math.max(peak, k); }
  return peak;
}

/** Per movement: the share of its seconds (quarter-second resolution) free of Layer B (and, with `c`, of Layer C). */
function maByMovement(runs: readonly FullRun[], withC: boolean): Map<string, number> {
  const acc = new Map<string, [number, number]>();
  for (const r of runs) {
    const H = r.seconds, cov = new Uint8Array(H * 4), qPerStep = 4 * FULL_STEP;
    for (const n of r.notes) {
      if (!n.isForeground && !(withC && n.cellId.startsWith("layer-c-"))) continue;
      for (let i = Math.max(0, Math.floor(n.t * 4)); i < Math.min(H * 4, Math.ceil((n.t + n.dur) * 4)); i++) cov[i] = 1;
    }
    for (let i = 0; i < H * 4; i++) {
      const mv = r.movementAt[Math.min(r.movementAt.length - 1, Math.floor(i / qPerStep))];
      if (!mv) continue;
      const a = acc.get(mv) ?? [0, 0];
      a[0] += cov[i] ? 0 : 1;
      a[1]++;
      acc.set(mv, a);
    }
  }
  return new Map([...acc].map(([k, [free, all]]) => [k, free / all]));
}

describe("the seven movements with Layer C: 4 seeds × 8 h, every season, rain, stale data", () => {
  let runs: FullRun[] = [];
  beforeAll(() => {
    runs = FULL.map((s) => fullRun(daySeed(s.date), (t) => worldAt(t, s.start, s.seasons), FULL_HOURS * 3600, s.name));
  }, 60_000);

  it("keeps Layer C in the current key or chord, clear of air rubs and stale movements", () => {
    for (const r of runs) {
      expect(r.offScale, r.name).toBe(0);
      expect(r.rubs, r.name).toBe(0);
      expect(r.stale, r.name).toBe(0);
      const harm = r.notes.filter((n) => n.cellId === "layer-c-harm");
      expect(harm.length, r.name).toBeGreaterThan(0);
      for (const n of harm) { expect(n.midi + 12).toBeGreaterThanOrEqual(74); expect(n.midi + 12).toBeLessThanOrEqual(93); }
    }
  });

  it(`never rings more than MUSIC_POLYPHONY (${MUSIC_POLYPHONY}) pitched voices at once, 2026-02-06 included`, () => {
    for (const r of runs) expect(peakVoices(r.notes), r.name).toBeLessThanOrEqual(MUSIC_POLYPHONY);
  });

  it("gives the flute 20–58 % of B2 sounding duration across the full run", () => {
    const lead = runs.flatMap((r) => r.notes.filter((n) => n.layer === "B2"));
    const seconds = (notes: ScheduledNote[]) => notes.reduce((sum, n) => sum + n.dur, 0);
    const share = seconds(lead.filter((n) => n.voice === "bambooFlute")) / seconds(lead);
    expect(share).toBeGreaterThanOrEqual(0.20);
    expect(share).toBeLessThanOrEqual(0.58);
  });

  it("leaves Snow Stillness and Eight Ports room to breathe", () => {
    const b = maByMovement(runs, false), bc = maByMovement(runs, true);
    expect(b.get("snow-stillness")).toBeGreaterThanOrEqual(0.40);
    expect(b.get("eight-ports")).toBeGreaterThanOrEqual(0.20);
    for (const [mv, ma] of bc) expect(ma, mv).toBeLessThanOrEqual(b.get(mv)!);
  });

  it("each register seat genuinely moves the lead: its register (mean MIDI) and its voice's share", () => {
    const stats = new Map<string, { n: number; midi: number; preferred: number; silk: number }>();
    for (const r of runs) {
      const byCell = new Map<string, CellPlay[]>();
      for (const p of r.plays) byCell.set(p.cellId, [...(byCell.get(p.cellId) ?? []), p]);
      for (const n of r.notes) {
        if (!n.isForeground || (n.voice !== "silkPluck" && n.voice !== "feltTine")) continue;
        const play = (byCell.get(n.cellId) ?? []).filter((p) => p.t <= n.t + 1e-9).at(-1);
        if (!play) continue;
        const s = stats.get(play.seat) ?? { n: 0, midi: 0, preferred: 0, silk: 0 };
        s.n++;
        if (REGISTER_SEATS.find((seat) => seat.id === play.seat)?.preferredVoices.includes(n.voice)) {
          s.midi += n.midi;
          s.preferred++;
        }
        if (n.voice === "silkPluck") s.silk++;
        stats.set(play.seat, s);
      }
    }
    expect(new Set(stats.keys())).toEqual(new Set(REGISTER_SEATS.map((s) => s.id)));
    const mean = (id: string) => stats.get(id)!.midi / stats.get(id)!.preferred;
    const silk = (id: string) => stats.get(id)!.silk / stats.get(id)!.n;
    expect(mean("high-tine")).toBeGreaterThan(mean("mid-tine") + 1);
    expect(mean("low-silk")).toBeLessThan(mean("mid-silk") - 3);
    for (const s of ["mid-silk", "low-silk"]) for (const t of ["mid-tine", "high-tine"]) expect(silk(s), `${s} vs ${t}`).toBeGreaterThan(silk(t) + 0.05);
  });

  it("a short pause's requeued lookahead never shifts the score (Layer C draws nothing twice)", () => {
    const seed = daySeed(new Date(2026, 1, 6, 12)), input = (t: number) => worldAt(t, 14, [0, 0, 0, 1]);
    const plain = new MusicDirector(seed, ALL, { layerC: true }), paused = new MusicDirector(seed, ALL, { layerC: true });
    const a: ScheduledNote[] = [], b: ScheduledNote[] = [];
    for (let t = 0; t < 1800; t += 1.5) {
      a.push(...plain.poll(t, t + 1.5, input(t)).notes);
      const r = paused.poll(t, t + 1.5, input(t));
      if (Math.round(t / 1.5) % 37 === 5) {
        // the clock froze with this window handed out ahead of it: it goes back, and the window is polled again
        paused.requeue(r.notes);
        b.push(...paused.poll(t, t + 1.5, input(t)).notes);
      } else b.push(...r.notes);
    }
    expect(b.length).toBeGreaterThan(100);
    expect(b.map((n) => `${n.t}|${n.midi}|${n.cellId}`)).toEqual(a.map((n) => `${n.t}|${n.midi}|${n.cellId}`));
  });

  it("a shelter swap's cut: no Layer C note of the old movement lands at or after it (seed 366)", () => {
    for (const seed of [366, daySeed(new Date(2026, 1, 6, 12))]) {
      const d = new MusicDirector(seed, ALL, { layerC: true });
      const cuts: number[] = [];
      let prev: string | null = null;
      for (let t = 0; t < 7200; t += 1) {
        // the weather flips often, so many swaps cut a phrase short
        const rain = Math.floor(t / 97) % 2 === 1 ? 0.4 : 0;
        const r = d.poll(t, t + 1, calm({ hour: 9 + t / 3600, rain }));
        for (const n of r.notes) if (n.cellId.startsWith("layer-c-")) expect(n.movement, `${seed} @${n.t}`).toBe(d.movementAt(n.t));
        const mv = d.movementAt(t);
        if (prev !== null && mv !== prev) cuts.push(t);
        prev = mv;
      }
      expect(cuts.length, `${seed}`).toBeGreaterThan(10);
    }
  });
});

describe("the lead's register on real winter days", () => {
  // 2026-01-02 and eleven more winter days: each day's own seed, from 07:00 through the short day
  const DAYS = [2, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((day) => new Date(2026, 0, day));
  let results: ReturnType<typeof simulateDirector>[] = [];
  beforeAll(() => {
    results = DAYS.map((date) => simulateDirector(daySeed(date), ALL, 3 * 3600, (t) => calm({
      hour: (7 + t / 3600) % 24, seasons: [0, 0, 0, 1], attention: 0.2,
    })));
  }, 60_000);

  it("never writes a lead note above the ceiling, a valley's recall and dew included", () => {
    let recalls = 0;
    for (const [i, r] of results.entries()) {
      for (const n of r.notes.filter((x) => x.isForeground && x.orn !== "h")) {
        expect(n.midi, `${DAYS[i]!.toDateString()} ${n.cellId} at ${n.t}`).toBeLessThanOrEqual(LEAD_CEILING_MIDI);
      }
      const recall = r.notes.filter((n) => n.cellId === "valley-recall");
      recalls += recall.length;
      expect(recall.every((n) => n.midi >= 62)).toBe(true);
      expect(r.outOfScale).toBe(0);
    }
    expect(recalls).toBeGreaterThan(30);
  });

  it("rolls three different pitches (or two), never the same one twice", () => {
    let rolls = 0, three = 0;
    for (const r of results) {
      const notes = r.notes.filter((n) => n.orn === "r").sort((a, b) => a.t - b.t);
      for (let i = 0; i < notes.length;) {
        const roll = [notes[i]!];
        while (++i < notes.length && notes[i]!.cellId === roll[0]!.cellId && notes[i]!.t - roll.at(-1)!.t < ROLL_SPREAD_SEC * 1.5 && roll.length < 3) roll.push(notes[i]!);
        const midis = roll.map((n) => n.midi);
        expect(new Set(midis).size, `${roll[0]!.cellId} ${midis.join(" ")}`).toBe(midis.length);
        rolls++;
        if (midis.length === 3) three++;
      }
    }
    expect(rolls).toBeGreaterThan(100);
    expect(three / rolls).toBeGreaterThan(0.9);
  });
});
