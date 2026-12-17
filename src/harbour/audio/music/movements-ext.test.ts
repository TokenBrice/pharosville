import { describe, expect, it } from "vitest";
import { LayerCPlanner, type LayerCContext } from "./layer-c";
import { CORE_MOVEMENTS } from "./movements-core";
import { EXT_MOVEMENTS } from "./movements-ext";
import {
  ALLOWED_MIDI_PCS,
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
import { REGISTER_COOLDOWN, REGISTER_SEATS, RegisterBag, voiceWeightForSeat } from "./register-bag";
import {
  admissibleVariants,
  compileCellDetailed,
  MAX_LANDING_APPROACH,
  MAX_MELODIC_LEAP,
  maxLeap,
  variantCount,
  type ScheduledNote,
} from "./score-kit";

const ALL = [...CORE_MOVEMENTS, ...EXT_MOVEMENTS];
const isFSharpOrF = (m: number): boolean => m % 12 === 5 || m % 12 === 6;

describe("extended movements: authoring", () => {
  it("declares the four movements' metadata", () => {
    const meta = EXT_MOVEMENTS.map(({ id, title, subtitle, moods, bpm, maRangeSec, chapterSec, weight, rainOnly }) =>
      ({ id, title, subtitle, moods, bpm, maRangeSec, chapterSec, weight, rainOnly }));
    expect(meta).toEqual([
      { id: "pine-wind-mole", title: "Pine Wind on the Mole", subtitle: "Single-Mallet 5/4", moods: ["dawn", "noon"], bpm: 64, maRangeSec: [3.8, 7.5], chapterSec: [180, 300], weight: 1, rainOnly: undefined },
      { id: "eight-ports", title: "Eight Ports", subtitle: "Midday 6/8", moods: ["noon"], bpm: 70, maRangeSec: [4.2, 8.2], chapterSec: [180, 320], weight: 1, rainOnly: undefined },
      { id: "bokashi-hour", title: "Bokashi Hour", subtitle: "Golden-Hour Rubato", moods: ["dusk"], bpm: 56, maRangeSec: [4.5, 9.5], chapterSec: [180, 320], weight: 1, rainOnly: undefined },
      { id: "snow-stillness", title: "Snow Stillness", subtitle: "Open Fourths & Frost", moods: ["winter"], bpm: 40, maRangeSec: [6.5, 13], chapterSec: [180, 300], weight: 1, rainOnly: undefined },
    ]);
    const ids = ALL.flatMap((m) => [...m.jo, ...m.ha, ...m.kyu].map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of EXT_MOVEMENTS) {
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

  it("across every cell × mood × final: canonical v0 admitted, ≥ 5 admitted variants, clean register, kyu home ≤ 7 st", () => {
    let lines = 0;
    for (const m of EXT_MOVEMENTS) {
      for (const phase of ["jo", "ha", "kyu"] as const) {
        for (const c of m[phase]) {
          for (const mood of MOODS) {
            for (const f of MODE_FINALS[mood]) {
              const resolve = phase === "kyu";
              const scale = MODE_SCALES[mood];
              const ok = admissibleVariants(c, scale, f, resolve);
              expect(ok[0], `${c.id} v0 in ${mood}/${f}`).toBe(true);
              expect(ok.filter(Boolean).length, `${c.id} in ${mood}/${f}`).toBeGreaterThanOrEqual(5);
              for (let v = 0; v < variantCount(c); v++) {
                const { notes, line } = compileCellDetailed(c, v, 0, m.bpm, scale, f, { movement: m.id, maSec: 1, resolveFinal: resolve });
                lines++;
                for (const n of notes) {
                  expect(isFSharpOrF(n.midi), `${c.id}#${v} ${n.midi}`).toBe(false);
                  expect(scale, `${c.id}#${v} ${mood}`).toContain(relOfMidi(n.midi));
                  if (n.midi < LOW_REGISTER_MIDI) expect(LOW_SAFE_REL, `${c.id}#${v} low ${n.midi}`).toContain(relOfMidi(n.midi));
                }
                if (resolve && line.length >= 2) {
                  const [prev, home] = line.slice(-2);
                  expect(Math.abs(home - prev), `${c.id}#${v} ${mood}/${f}`).toBeLessThanOrEqual(MAX_LANDING_APPROACH);
                  expect(prev - home).not.toBe(1);
                  expect(relOfMidi(home)).toBe(f);
                }
                if (ok[v]) expect(maxLeap(line)).toBeLessThanOrEqual(MAX_MELODIC_LEAP);
              }
            }
          }
        }
      }
    }
    expect(lines).toBeGreaterThan(10000);
  });
});

// --- the seven movements together in the director ---------------------------------------------------------------

const STEP = 1.5;
const HOURS = 4;
const SEC = HOURS * 3600;

function calm(o: Partial<DirectorInput>): DirectorInput {
  return {
    hour: 9, night: 0, seasons: [0.7, 0.3, 0, 0], storm: 0, rain: 0, snow: 0, fog: 0, attention: 0.5,
    dewsKnown: true, psiLit: true, stale: false, nextBeamAt: null, calmPsi: true, reduced: false, ...o,
  };
}

const SEASONS: { name: string; seed: number; inputAt: (t: number) => DirectorInput }[] = [
  { name: "spring dawn", seed: 0x2b_0001, inputAt: (t) => calm({ hour: 5 + t / 3600, attention: 0.5 + 0.4 * Math.sin(t / 900) }) },
  { name: "summer noon", seed: 0x2b_0002, inputAt: (t) => calm({ hour: 11 + t / 3600, seasons: [0, 1, 0, 0], attention: 0.4 + 0.3 * Math.cos(t / 800) }) },
  {
    name: "autumn dusk", seed: 0x2b_0003,
    inputAt: (t) => calm({ hour: 18.5 + t / 3600, night: t > 1800 ? 1 : 0, seasons: [0, 0, 1, 0], attention: 0.3 + 0.3 * Math.cos(t / 700) }),
  },
  { name: "winter night", seed: 0x2b_0004, inputAt: (t) => calm({ hour: (21 + t / 3600) % 24, night: 1, seasons: [0, 0, 0.2, 0.8], attention: 0.4 }) },
];

interface Run {
  name: string;
  ms: number;
  notes: ScheduledNote[];
  plays: CellPlay[];
  airOn: boolean[];
  moods: Set<MoodId>;
  offScale: number;
  lowSeconds: number;
}

function run(seed: number, inputAt: (t: number) => DirectorInput, name: string): Run {
  const t0 = performance.now();
  const plays: CellPlay[] = [];
  const d = new MusicDirector(seed, ALL, { onCell: (p) => plays.push(p) });
  const notes: ScheduledNote[] = [];
  const airOn: boolean[] = [];
  const moods = new Set<MoodId>();
  let offScale = 0;
  let lowSeconds = 0;
  let ringing: ScheduledNote[] = [];
  for (let t = 0; t < SEC; t += STEP) {
    const r = d.poll(t, t + STEP, inputAt(t));
    for (const n of r.notes) {
      if (!d.scaleAt(n.t).includes(relOfMidi(n.midi)) || !ALLOWED_MIDI_PCS.includes(n.midi % 12)) offScale++;
      notes.push(n);
    }
    airOn.push(r.air.active);
    moods.add(r.frame.mood);
    ringing = ringing.filter((n) => n.t + n.dur > t).concat(r.notes);
    const pitches = [...r.air.midis, ...ringing.filter((n) => n.t <= t + STEP && n.voice !== "baren").map((n) => n.midi)];
    for (let i = 0; i < pitches.length; i++) {
      for (let j = i + 1; j < pitches.length; j++) {
        if (Math.abs(pitches[i] - pitches[j]) === 1 && Math.min(pitches[i], pitches[j]) < LOW_REGISTER_MIDI) lowSeconds++;
      }
    }
  }
  return { name, ms: performance.now() - t0, notes, plays, airOn, moods, offScale, lowSeconds };
}

function coverage(notes: readonly ScheduledNote[], total: number): { silence: number; maxGap: number } {
  const iv = notes.filter((n) => n.isForeground).map((n) => [n.t, Math.min(total, n.t + n.dur)] as const).sort((a, b) => a[0] - b[0]);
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
  return { silence: 1 - covered / total, maxGap };
}

describe("seven movements in the director: 4 seasons × 4 hours", () => {
  // Warm the per-cell admissibility caches so the timed runs measure the director, not first-call compiles.
  run(1, (t) => calm({ hour: 9 + t }), "warm-up");
  const runs = SEASONS.map((s) => run(s.seed, s.inputAt, s.name));
  const all = runs.flatMap((r) => r.notes);
  const fg = all.filter((n) => n.isForeground);
  const share = (...voices: string[]): number => fg.filter((n) => voices.includes(n.voice)).length / fg.length;

  it("runs fast and covers all four moods", () => {
    for (const r of runs) expect(r.ms, r.name).toBeLessThan(1000);
    expect(new Set(runs.flatMap((r) => [...r.moods]))).toEqual(new Set(MOODS));
  });

  it("plays every one of the four new movements", () => {
    const played = new Set(runs.flatMap((r) => r.plays.map((p) => p.movement)));
    for (const m of EXT_MOVEMENTS) expect(played.has(m.id), m.id).toBe(true);
  });

  it("never leaves the scale, never sounds F or F♯, never rubs below G3", () => {
    for (const r of runs) {
      expect(r.offScale, r.name).toBe(0);
      expect(r.notes.filter((n) => isFSharpOrF(n.midi)), r.name).toHaveLength(0);
      expect(r.lowSeconds, r.name).toBe(0);
    }
  });

  it("never repeats a (movement, cell, variant) tuple within 60 minutes", () => {
    for (const r of runs) {
      const last = new Map<string, number>();
      let repeats = 0;
      for (const p of r.plays) {
        const key = `${p.movement}/${p.cellId}/${p.variantIdx}`;
        const at = last.get(key);
        if (at !== undefined && p.t - at < 3600) repeats++;
        last.set(key, p.t);
      }
      expect(repeats, r.name).toBe(0);
    }
  });

  it("keeps silk + tine ≥ 70 % and the bamboo flute at 5–15 % of the foreground", () => {
    expect(share("silkPluck", "feltTine")).toBeGreaterThanOrEqual(0.7);
    expect(share("bambooFlute")).toBeGreaterThanOrEqual(0.05);
    expect(share("bambooFlute")).toBeLessThanOrEqual(0.15);
    const pine = fg.filter((n) => n.movement === "pine-wind-mole");
    expect(pine.filter((n) => n.voice === "silkPluck" || n.voice === "feltTine").length / pine.length).toBeGreaterThanOrEqual(0.75);
    for (const r of runs) {
      const f = r.notes.filter((n) => n.isForeground);
      expect(f.filter((n) => n.voice === "silkPluck" || n.voice === "feltTine").length / f.length, r.name).toBeGreaterThanOrEqual(0.7);
    }
  });

  it("leaves 45–75 % of the time to ma, with no foreground silence past 45 s", () => {
    for (const r of runs) {
      const { silence, maxGap } = coverage(r.notes, SEC);
      expect(silence, r.name).toBeGreaterThanOrEqual(0.45);
      expect(silence, r.name).toBeLessThanOrEqual(0.75);
      expect(maxGap, r.name).toBeLessThanOrEqual(45);
    }
  });

  it("keeps the reed air at 50–65 % hourly duty", () => {
    for (const r of runs) {
      const per = 3600 / STEP;
      for (let h = 0; h < HOURS; h++) {
        const hour = r.airOn.slice(h * per, (h + 1) * per);
        const duty = hour.filter(Boolean).length / hour.length;
        expect(duty, `${r.name} hour ${h}`).toBeGreaterThanOrEqual(0.5);
        expect(duty, `${r.name} hour ${h}`).toBeLessThanOrEqual(0.65);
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
    expect(a.length).toBeGreaterThan(200);
    for (const mood of MOODS) {
      const notes = layerC(11, 1800, { frame: frame("valley", mood) });
      for (const n of notes) {
        expect(n.isForeground).toBe(false);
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
          expect(n.midi).toBeGreaterThanOrEqual(74);
          expect(n.midi).toBeLessThanOrEqual(93);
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

  it("thins to ×0.3 under the melody, fills ×1.4 across valleys, and drops single notes under reduced motion", () => {
    const sec = 40000;
    const ma = events(layerC(3, sec, { frame: frame("ma"), reduced: true }));
    const ha = events(layerC(3, sec, { frame: frame("ha"), reduced: true }));
    const valley = events(layerC(3, sec, { frame: frame("valley"), reduced: true }));
    expect(ma / sec).toBeGreaterThan(0.085 * 0.85);
    expect(ma / sec).toBeLessThan(0.085 * 1.15);
    expect(ma / ha).toBeGreaterThan(2.7);
    expect(ma / ha).toBeLessThan(4);
    expect(valley).toBeGreaterThan(ma * 1.2);
    const lowAttention = events(layerC(3, sec, { frame: frame("ma"), reduced: true, attention: 0, unavailable: true }));
    expect(lowAttention / ma).toBeGreaterThan(0.55 * 0.5 * 0.85);
    expect(lowAttention / ma).toBeLessThan(0.55 * 0.5 * 1.15);
    // reduced: every gesture is one note, never a cluster of drops
    const reduced = layerC(3, sec, { frame: frame("ma"), reduced: true }).map((n) => n.t);
    let close = 0;
    for (let i = 1; i < reduced.length; i++) if (reduced[i] - reduced[i - 1] < 0.65) close++;
    expect(close / reduced.length).toBeLessThan(0.08);
    const full = layerC(3, sec, { frame: frame("ma") });
    expect(full.length).toBeGreaterThan(ma * 1.3);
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
});

// --- Register bag -------------------------------------------------------------------------------------------------

describe("register bag", () => {
  it("is deterministic, visits all four seats, and honours the cooldown across 200 draws", () => {
    expect(REGISTER_SEATS.map((s) => s.id)).toEqual(["low-silk", "mid-silk", "mid-tine", "high-tine"]);
    for (const s of REGISTER_SEATS) expect([-1, 0, 1]).toContain(s.octaveBias);
    const draw = (seed: number): string[] => {
      const bag = new RegisterBag(seed);
      return [bag.current.id, ...Array.from({ length: 200 }, () => bag.next().id)];
    };
    const a = draw(42);
    expect(draw(42)).toEqual(a);
    expect(draw(43)).not.toEqual(a);
    expect(new Set(a).size).toBe(4);
    for (let i = 1; i < a.length; i++) {
      for (let k = 1; k <= REGISTER_COOLDOWN && i - k >= 0; k++) expect(a[i], `draw ${i}`).not.toBe(a[i - k]);
    }
    const bag = new RegisterBag(42);
    bag.next();
    bag.reset();
    expect([bag.current.id, ...Array.from({ length: 200 }, () => bag.next().id)]).toEqual(a);
  });

  it("leans gently toward a seat's voices without silencing any", () => {
    const seat = REGISTER_SEATS[0];
    expect(voiceWeightForSeat("silkPluck", seat)).toBe(1.35);
    for (const v of ["feltTine", "bambooFlute", "warmBass", "woodMarimba"] as const) expect(voiceWeightForSeat(v, seat)).toBe(1);
  });
});
