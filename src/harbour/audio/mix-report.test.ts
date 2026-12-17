import { describe, expect, it } from "vitest";
import {
  centroid, chroma12, crest, cueOverFloor, energyAbove, flatness, inScaleShare, integrated, laptop, loudnessRange, meter, meterFull, octaveBands,
  monoFoldLoss, onsets, peaks, perceptualMetrics, phraseSpans, segments, sirenScan, stemSnr, stereo as stereoImage, windows, type StereoImage,
} from "../../../scripts/audio/loudness.mjs";
import { SCENES } from "../../../scripts/audio/mix-scenes";
import { STAGE_REQUIRED_SCENES, mixTargets, type MixRow, type MixStage } from "../../../scripts/audio/mix-targets.mjs";
import { runScoreSim } from "../../../scripts/audio/score-sim.mjs";
// @ts-expect-error -- plain Node .mjs script without a declaration file
import { AUDIO_GATE_SCENES } from "../../../scripts/pharosville/validate-deploy-gate.mjs";
import {
  LAYOUT_V3_CANONICAL_DIGEST, LAYOUT_V3_DIGEST, PINNED_LAYOUT_V3_CANONICAL_DIGEST, PINNED_LAYOUT_V3_DIGEST,
  SNAPSHOT_NAMES, V3_SNAPSHOTS, canonicalLayoutJson, polygonCentroid, sha256Hex, verifyLayoutDigest,
} from "../../../scripts/audio/v3-snapshots.mjs";
import layout from "../data/layout.json";
import { LIMITER_LOOKAHEAD_SECONDS, LookaheadLimiter, PharosLookaheadLimiterProcessor } from "./worklets/audio-limiter.worklet";
import { MUSIC_POLYPHONY } from "./music/sequencer";
// @ts-expect-error -- plain Node .mjs helper without a declaration file
import { PNG_MAGIC, SPECTRUM_SCALE, buildReportArtefacts, crc32, encodePng, normalizeReport, renderMarkdown, renderSpectrogramPng, renderSummaryPng } from "../../../scripts/audio/report-render.mjs";

/** Self-tests of the offline mix gate's meters (scripts/audio/loudness.mts) against EBU Tech 3341/3342 cases. */
const SR = 48000;

/** A sine of `dbfs` peak level (each channel), as segments [dbfs, seconds] back to back. */
function tones(parts: ReadonlyArray<readonly [number, number]>, hz = 1000, phase = 0): Float32Array {
  const n = parts.reduce((a, [, s]) => a + Math.round(s * SR), 0), x = new Float32Array(n);
  let i = 0;
  for (const [db, s] of parts) {
    const a = 10 ** (db / 20);
    for (const end = i + Math.round(s * SR); i < end; i++) x[i] = a * Math.sin((2 * Math.PI * hz * i) / SR + phase);
  }
  return x;
}
const stereo = (x: Float32Array) => [x, x];
const loud = (ch: Float32Array[]) => integrated(windows(segments(ch, SR), 4));

describe("offline mix gate: limiter worklet drain", () => {
  it("drains the 2.5 ms lookahead tail on an empty block and never leaks stale samples into the next input", () => {
    const lookahead = Math.max(1, Math.round(SR * LIMITER_LOOKAHEAD_SECONDS));
    const block = 128;
    const processor = new PharosLookaheadLimiterProcessor();
    const firstOut = [new Float32Array(block), new Float32Array(block)];
    processor.process([[new Float32Array(block).fill(0.5), new Float32Array(block).fill(0.5)]], [firstOut]);
    expect(firstOut[0][lookahead - 1]).toBe(0);
    expect(firstOut[0][lookahead]).toBeCloseTo(0.5, 6);

    const drainOut = [new Float32Array(block), new Float32Array(block)];
    processor.process([], [drainOut]);
    expect(drainOut[0][0]).toBeCloseTo(0.5, 6);
    expect(drainOut[0][lookahead - 1]).toBeCloseTo(0.5, 6);
    expect(drainOut[0][lookahead]).toBe(0);

    const nextOut = [new Float32Array(block), new Float32Array(block)];
    processor.process([[new Float32Array(block).fill(0.25), new Float32Array(block).fill(0.25)]], [nextOut]);
    for (let frame = 0; frame < lookahead; frame += 1) expect(nextOut[0][frame]).toBe(0);
    expect(nextOut[0][lookahead]).toBeCloseTo(0.25, 6);

    const limiter = new LookaheadLimiter(SR);
    const dspOut = new Float32Array(block);
    limiter.process([new Float32Array(block).fill(0.5)], [dspOut]);
    const dspTail = new Float32Array(block);
    limiter.process([], [dspTail]);
    expect(dspTail[0]).toBeCloseTo(0.5, 6);
    expect(dspTail[lookahead - 1]).toBeCloseTo(0.5, 6);
    expect(dspTail[lookahead]).toBe(0);
  });
});

describe("offline mix gate: forced near clap", () => {
  it("renders a Danger storm over rough seas with exactly one full near strike inside the window", () => {
    const scene = SCENES["storm-near"];
    expect(scene).toBeDefined();
    expect(scene.inputs(12)).toMatchObject({ storm: 1, seaAvailable: true, sea: SCENES["storm-rough"].inputs(12).sea });
    expect(scene.lightning).toBeUndefined();
    expect(scene.log).toBe(true);
    expect(scene.strikes).toHaveLength(1);
    const strike = scene.strikes![0];
    expect(strike.km).toBeGreaterThan(0);
    expect(strike.km).toBeLessThanOrEqual(2);
    expect(strike.intensity).toBe(1);
    expect(strike.t).toBeGreaterThan(1.4);
    expect(strike.t + strike.km * 1000 / 343 + 10).toBeLessThan(scene.seconds);
  });

  it("matches feed.ts truth gating in the stale scene: fire, PSI and DEWS are off", () => {
    expect(SCENES.stale.inputs(0)).toMatchObject({
      fire: 0, firePan: 0, psiLit: false, dewsKnown: false, seaAvailable: false,
    });
  });

  it("adds the DANGER-storm music scene and extends music-on to the full 240 s programme", () => {
    expect(SCENES["storm-music"]).toMatchObject({ seconds: 60, stepped: true, lightning: 4, music: true });
    expect(SCENES["storm-music"].inputs(5)).toMatchObject({
      storm: SCENES.storm.inputs(5).storm, dewsKnown: true, psiLit: true, seaAvailable: true,
    });
    expect(SCENES["storm-music"].breath).toBeDefined();
    expect(SCENES["music-on"].seconds).toBe(240);
    expect(SCENES["music-on"].music).toBe(true);
    expect(SCENES["music-alone"].seconds).toBe(240);
  });

  it("passes explicit current-data flags on every fair-weather scene and sounds the horn only on stale/unavailable", () => {
    const fairWeather = [
      "first10s", "calm", "breeze", "warning", "storm", "rough", "storm-rough", "storm-near", "night",
      "music-on", "storm-music", "music-alone", "breath-12", "breath-4", "breath-2.5", "breath-1.2",
      "stroll-garden", "wreck-cove", "pharos-crag", "waterline", "overview", "recovery-one-third", "lamp-wave",
    ] as const;
    const fogged = (name: string) => {
      const i = SCENES[name]!.inputs(1);
      return !i.dewsKnown || !i.psiLit || !i.seaAvailable || (i.fog ?? 0) >= 0.35;
    };
    for (const name of fairWeather) {
      expect(SCENES[name].inputs(1), name).toMatchObject({ dewsKnown: true, psiLit: true, seaAvailable: true });
      expect(fogged(name), name).toBe(false);
    }
    for (const name of Object.keys(SCENES)) {
      if (["stale", "stale-kento", "unavailable"].includes(name)) continue;
      expect(fogged(name), name).toBe(false);
    }
    expect(SCENES.stale.inputs(1)).toMatchObject({
      dewsKnown: false, psiLit: false, seaAvailable: false, fire: 0, firePan: 0,
    });
    for (const name of ["stale", "stale-kento", "unavailable"] as const) expect(fogged(name), name).toBe(true);
  });

  it("adds music arrival and summer diagnostics only to the garden stage", () => {
    expect(STAGE_REQUIRED_SCENES["p4-garden"]).toEqual([
      ...STAGE_REQUIRED_SCENES["p3-full"], "first10s-with-music", "garden-summer", "night-summer",
    ]);
    expect(SCENES["first10s-with-music"]).toMatchObject({ seconds: 10, music: true, log: true, breath: SCENES.first10s.breath });
    expect(SCENES["first10s-with-music"].inputs(1)).toEqual(SCENES.first10s.inputs(1));
    expect(SCENES["garden-summer"]).toMatchObject({ seconds: 40, music: false });
    expect(SCENES["garden-summer"].inputs(2)).toMatchObject({ summer: 1, autumn: 0, trees: SCENES["stroll-garden"].inputs(2).trees });
    expect(SCENES["night-summer"]).toMatchObject({ seconds: 60, music: false });
    expect(SCENES["night-summer"].inputs(49)).toMatchObject({ summer: 1, autumn: 0, hour: 19.25, night: 0.9 });
  });

  it("adds the Phase 3 truth and ritual scenes: unavailable, stale-kento, recovery-one-third and lamp-wave", () => {
    expect(SCENES.unavailable).toMatchObject({ seconds: 60, stepped: true, music: true, kento: true });
    expect(SCENES.unavailable.inputs(1)).toMatchObject({
      dewsKnown: false, psiLit: false, seaAvailable: false, stale: false, fog: 0,
    });
    expect(SCENES["stale-kento"]).toMatchObject({ seconds: 45, stepped: true, music: true, kento: true });
    expect(SCENES["stale-kento"].inputs(1)).toMatchObject({
      stale: true, fog: 0.65, dewsKnown: true, psiLit: false, seaAvailable: true,
    });

    expect(SCENES["recovery-one-third"]).toMatchObject({ seconds: 14, stepped: true, music: true });
    expect(SCENES["recovery-one-third"].inputs(3.9)).toMatchObject({ storm: 1, recovery: false, dewsKnown: true, psiLit: true, seaAvailable: true });
    expect(SCENES["recovery-one-third"].inputs(4)).toMatchObject({ storm: 0.15, recovery: true });
    expect(SCENES["recovery-one-third"].cues).toHaveLength(1);
    const recovery = SCENES["recovery-one-third"].cues![0]!;
    expect(recovery.at).toBe(4);
    const oneThird: unknown[][] = [];
    const cueNode = { cue: true };
    const handle = { admitted: true };
    const counts = { oneThirdCount: 0, lampNoteCount: 0 };
    recovery.run(
      { triggerOneThird: (...args: unknown[]) => { oneThird.push(args); return handle; } } as never,
      { cueIn: () => cueNode } as never,
      counts,
    );
    expect(oneThird).toEqual([[4.2, cueNode]]);
    expect(counts.oneThirdCount).toBe(1);
    expect(() => recovery.run(
      { triggerOneThird: (..._args: unknown[]) => null } as never,
      { cueIn: () => cueNode } as never,
      counts,
    )).toThrow(/recovery-one-third/);
    expect(counts.oneThirdCount).toBe(1);

    expect(SCENES["lamp-wave"]).toMatchObject({ seconds: 12, stepped: true, music: true });
    expect(SCENES["lamp-wave"].inputs(1)).toMatchObject({ hour: 18.8, night: 0.6 });
    expect(SCENES["lamp-wave"].cues).toHaveLength(1);
    const lampCue = SCENES["lamp-wave"].cues![0]!;
    expect(lampCue.at).toBe(2);
    const notes: Array<[number, number, number, number]> = [];
    const lampCounts = { oneThirdCount: 0, lampNoteCount: 0 };
    lampCue.run(
      { triggerLampNote: (...args: [number, number, number, number]) => { notes.push(args); return handle; } } as never,
      {} as never,
      lampCounts,
    );
    expect(notes).toHaveLength(6);
    expect(lampCounts.lampNoteCount).toBe(6);
    const hz = [293.66, (293.66 * 4) / 3, (293.66 * 3) / 2, 587.32, 293.66 * 3, 587.32];
    for (let i = 0; i < hz.length; i++) {
      const [freqHz, pan, vel, at] = notes[i]!;
      expect(freqHz).toBeCloseTo(hz[i]!, 6);
      expect(pan).toBeCloseTo(-0.6 + (1.2 * i) / 5, 6);
      expect(at).toBeCloseTo(2 + 0.25 * i, 6);
      expect(vel).toBeGreaterThan(0);
    }
    expect(notes[0]![1]).toBeCloseTo(-0.6, 6);
    expect(notes[5]![1]).toBeCloseTo(0.6, 6);
    const partialCounts = { oneThirdCount: 0, lampNoteCount: 0 };
    let calls = 0;
    expect(() => lampCue.run(
      { triggerLampNote: (..._args: [number, number, number, number]) => { calls += 1; return calls === 1 ? null : handle; } } as never,
      {} as never,
      partialCounts,
    )).toThrow(/lamp-wave/);
    expect(partialCounts.lampNoteCount).toBe(5);
  });

  it("gates the near-clap true peak at −1 dBTP and reports its integrated LU over storm", () => {
    const scenes = { storm: { integrated: -21, truePeak: -4 }, "storm-near": { integrated: -18, truePeak: -1, nearClaps: 1 } };
    expect(mixTargets(scenes)).toContainEqual({ id: "storm-near-over-storm", goal: "LU over storm (reported)", value: 3, pass: null });
    const peak = () => mixTargets(scenes).find((t) => t.id === "storm-near-true-peak");
    expect(peak()?.pass).toBe(true);
    scenes["storm-near"].truePeak = -0.9;
    expect(peak()?.pass).toBe(false);
    scenes["storm-near"].truePeak = -0.99;
    expect(peak()?.pass).toBe(false);
    expect(mixTargets(scenes).find((t) => t.id === "storm-near-clap")?.pass).toBe(true);
    scenes["storm-near"].nearClaps = 0;
    expect(mixTargets(scenes).find((t) => t.id === "storm-near-clap")?.pass).toBe(false);
    expect(mixTargets({ "storm-near": { integrated: -18, truePeak: null, nearClaps: 1 } }).find((t) => t.id === "storm-near-true-peak")?.pass).toBe(false);
  });

  it("core gates fail silent storm/music renders and no longer emit music-under-calm", () => {
    const base: MixRow = {
      integrated: -33, truePeak: -2, laptop: -34, laptopLoss: 1, monoFoldLoss: 0.3, lra: 5, flatness: 0.3,
      sirenCount: 0, firstOnsetSec: 1.5, stereo: { sm: -4, corr: 0.6 }, limiterMode: "worklet", airMode: "worklet",
      pocketShare: 0.09, fatigueShareDb: -16,
    };
    const targets = mixTargets({
      calm: base, storm: { ...base, integrated: -24, fatigueShareDb: -15 },
      "music-alone": { ...base, integrated: -32 },
      "breath-12": { ...base, integrated: -36, energyAbove250: 0.6, duty: 0.85, pocketShare: null, fatigueShareDb: null },
    }, { stage: "p1-ambience", requiredScenes: [] });
    expect(targets.filter((t) => t.pass === false)).toEqual([]);
    expect(targets.find((t) => t.id === "storm-over-calm")?.pass).toBe(true);
    expect(targets.find((t) => t.id === "breath-energy-above-250Hz")?.pass).toBe(true);
    expect(targets.find((t) => t.id === "breath-12-one-at-a-time")?.pass).toBe(true);
    expect(targets.find((t) => t.id === "music-under-calm")).toBeUndefined();
    const silent = mixTargets({
      calm: base, storm: { integrated: null, truePeak: null }, "music-alone": { integrated: null, truePeak: null },
    }, { stage: "p1-ambience", requiredScenes: [] });
    expect(silent.find((t) => t.id === "storm-over-calm")?.pass).toBe(false);
    expect(silent.find((t) => t.id === "storm-non-mute")?.pass).toBe(false);
    expect(silent.find((t) => t.id === "storm-true-peak")?.pass).toBe(false);
    expect(silent.find((t) => t.id === "music-under-calm")).toBeUndefined();
  });
});

describe("offline mix gate: v1.8.0 targets (S1, S4)", () => {
  it("gates both storms at once at calm + 10 LU", () => {
    const over = (storm: number) => mixTargets({ calm: { integrated: -26, truePeak: -10 }, "storm-rough": { integrated: storm, truePeak: -3 } }, { stage: "p1-ambience", requiredScenes: [] })
      .find((t) => t.id === "storm-rough-over-calm");
    expect(over(-16)).toEqual({ id: "storm-rough-over-calm", goal: "both storms at once ≤ calm + 10 LU", value: 10, pass: true });
    expect(over(-15.9)?.pass).toBe(false);
  });

  it("gates the stale foghorn at +8 LU over the stale floor, and fails a stale render without a horn", () => {
    const horn = (hornOverFloor: number | null) => mixTargets({ stale: { integrated: -31, truePeak: -14, hornOverFloor } })
      .find((t) => t.id === "stale-horn-over-floor");
    expect(horn(8)).toEqual({ id: "stale-horn-over-floor", goal: "foghorn ≤ +8 LU over the stale floor", value: 8, pass: true });
    expect(horn(8.1)?.pass).toBe(false);
    expect(horn(null)?.pass).toBe(false);
    expect(mixTargets({ calm: { integrated: -26, truePeak: -10 } }).some((t) => t.id === "stale-horn-over-floor")).toBe(false);
  });

  it("measures a cue's loudest moment over the median floor of the 3 s windows clear of every cue", () => {
    // 10 s at 100 ms: an on-ramp (−45) until 2.5 s, a floor at −33, one cue at 6 s for 3 s. The 3 s windows that
    // touch the cue read −20 and outnumber the clear ones; with the ramp's they would hold the median
    const cue = 6, span = 3, k10 = (k: number) => k / 10;
    const shortTerm = Array.from({ length: 100 }, (_, k) => (k < 25 ? -45 : k10(k) + 3 > cue && k10(k) < cue + span ? -20 : -33));
    const momentary = Array.from({ length: 100 }, (_, k) => (k10(k) >= cue && k10(k) + 0.4 <= cue + span ? (k === 70 ? -26 : -29) : -35));
    expect(cueOverFloor(momentary, shortTerm, [cue], span, 2.5)).toEqual({ floor: -33, levels: [-26], over: 7 });
    expect(cueOverFloor(momentary, shortTerm, [], span, 2.5).over).toBeNull();
  });
});

describe("offline mix gate: BS.1770-4 meters", () => {
  it("a stereo 1 kHz sine at −23 / −33 dBFS reads −23 / −33 LUFS, momentary and short-term alike (Tech 3341 #1, #2)", () => {
    for (const db of [-23, -33]) {
      const m = meter(stereo(tones([[db, 20]])), SR);
      expect(m.integrated).toBeCloseTo(db, 1);
      expect(Math.abs(m.momentaryMax - db)).toBeLessThan(0.1);
      expect(Math.abs(m.shortTermMax - db)).toBeLessThan(0.1);
    }
  });

  it("gates quiet passages: relative (−36 around −23) and absolute (−72) (Tech 3341 #3, #4, shortened)", () => {
    expect(Math.abs(loud(stereo(tones([[-36, 2], [-23, 12], [-36, 2]]))) + 23)).toBeLessThan(0.1);
    expect(Math.abs(loud(stereo(tones([[-72, 2], [-36, 2], [-23, 12], [-36, 2], [-72, 2]]))) + 23)).toBeLessThan(0.1);
    expect(loud(stereo(new Float32Array(SR * 2)))).toBe(-Infinity);
  });

  it("a full-scale 997 Hz sine in one channel reads −3.01 LUFS (the K-weighting's calibration)", () => {
    const m = meter([tones([[0, 10]], 997), new Float32Array(10 * SR)], SR);
    expect(Math.abs(m.integrated + 3.01)).toBeLessThan(0.05);
  });

  it("the loudness range of −20 then −30 dBFS is 10 LU (Tech 3342 #1)", () => {
    const x = tones([[-20, 20], [-30, 20]]);
    expect(Math.abs(loudnessRange(windows(segments(stereo(x), SR), 30)) - 10)).toBeLessThan(1);
  });

  it("the true peak finds the over between samples: a quarter-rate sine sampled at ±45° peaks 3 dB above its samples", () => {
    // faded in and out over 20 ms, so the only overs are the sine's own (an abrupt edge rings, as on any meter)
    const fade = Math.round(0.02 * SR), x = tones([[0, 1]], SR / 4, Math.PI / 4);
    for (let i = 0; i < fade; i++) { const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / fade); x[i] *= g; x[x.length - 1 - i] *= g; }
    const p = peaks(stereo(x));
    expect(p.sample).toBeCloseTo(-3.01, 1);
    expect(Math.abs(p.truePeak)).toBeLessThan(0.1);
    const q = peaks(stereo(tones([[-6, 1]], 997)));
    expect(Math.abs(q.truePeak + 6)).toBeLessThan(0.05);
    expect(q.truePeak).toBeGreaterThanOrEqual(q.sample);
  });

  it("catches a +0.176 dBTP over in a block more than 6 dB below the sample peak", () => {
    const x = new Float32Array(3072);
    x[0] = 1;
    // Alternating lobes with a like-signed central pair reinforce the half-sample sinc.
    for (let i = 0; i < 32; i++) x[2000 + i] = (i < 16 ? -1 : 1) * (-1) ** i * 0.43118;
    expect(peaks([x]).truePeak).toBeCloseTo(0.176, 3);
  });

  it("measures laptop loss on the original blocks even when independent gating discards the bass", () => {
    const x = tones([[-20, 6]], 100);
    x.set(tones([[-20, 2]], 1000));
    const m = meter(stereo(x), SR);
    const filtered = windows(segments(stereo(x), SR, laptop(SR)), 4);
    expect(integrated(filtered)).toBeGreaterThan(m.integrated);
    // All original blocks pass, so the matched laptop value is the full filtered mean.
    const expected = -0.691 + 10 * Math.log10(filtered.reduce((sum, v) => sum + v, 0) / filtered.length);
    expect(m.laptop).toBeCloseTo(expected, 8);
    expect(m.integrated - m.laptop).toBeGreaterThan(3);
  });

  it("the laptop view drops the low end but leaves the mids", () => {
    const mid = meter(stereo(tones([[-20, 5]], 1000)), SR), low = meter(stereo(tones([[-20, 5]], 100)), SR);
    expect(Math.abs(mid.laptop - mid.integrated)).toBeLessThan(0.3);
    expect(low.laptop).toBeLessThan(mid.laptop - 20);
  });

  it("measures the share of energy above a frequency", () => {
    const a = tones([[-12, 4]], 110), b = tones([[-12, 4]], 440), mix = a.map((v, i) => v + b[i]);
    expect(Math.abs(energyAbove([mix], SR, 250) - 0.5)).toBeLessThan(0.02);
    expect(energyAbove([tones([[-12, 4]], 1000)], SR, 250)).toBeGreaterThan(0.99);
    expect(energyAbove([tones([[-12, 4]], 100)], SR, 250)).toBeLessThan(0.01);
  });
});


// ----------------------------------------------------------------------------------------------------
// v3 pure meters, layout snapshots, staged targets and the review renderer

function noise(seconds: number, amp = 0.2, seed = 42): Float32Array {
  let s = seed >>> 0;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const x = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < x.length; i++) x[i] = amp * (rnd() * 2 - 1);
  return x;
}

function sine(freq: number, seconds: number, db = 0): Float32Array {
  return tones([[db, seconds]], freq);
}

function delayed(source: Float32Array, delaySec: number, totalSec: number): Float32Array {
  const out = new Float32Array(Math.round(totalSec * SR));
  out.set(source, Math.round(delaySec * SR));
  return out;
}

describe("offline mix gate: v3 extended meters", () => {
  it("octaveBands reports calibrated dB at the fixed 63…8k centres", () => {
    const bands = octaveBands(stereo(tones([[0, 4]])), SR);
    expect(bands.map((b) => b.hz)).toEqual([63, 125, 250, 500, 1000, 2000, 4000, 8000]);
    expect(bands.find((b) => b.hz === 1000)!.db).toBeCloseTo(-3.01, 1);
    expect(bands.find((b) => b.hz === 63)!.db).toBeLessThan(-60);
    expect(octaveBands(stereo(new Float32Array(SR)), SR).every((b) => b.db === -Infinity)).toBe(true);
  });

  it("centroid, flatness and crest track the synthetic signal shape", () => {
    expect(centroid(stereo(tones([[0, 4]], 1000)), SR)).toBeGreaterThan(980);
    expect(centroid(stereo(tones([[0, 4]], 1000)), SR)).toBeLessThan(1020);
    expect(centroid(stereo(tones([[0, 4]], 250)), SR)).toBeGreaterThan(240);
    expect(centroid(stereo(new Float32Array(SR)), SR)).toBe(0);
    expect(flatness(stereo(tones([[0, 4]], 1000)), SR, 100, 4000)).toBeLessThan(0.05);
    expect(flatness([noise(4, 0.2)], SR, 100, 4000)).toBeGreaterThan(0.5);
    expect(flatness(stereo(new Float32Array(SR)), SR)).toBeNull();
    expect(flatness([new Float32Array(SR)], SR)).toBeNull();
    expect(crest(stereo(tones([[0, 2]])))).toBeCloseTo(3.01, 1);
    expect(crest([new Float32Array(SR)])).toBeNull();
  });

  it("chroma12 puts A4 in bin A and inScaleShare sums the allowed pitch classes", () => {
    const chroma = chroma12([sine(440, 4)], SR);
    expect(chroma).toHaveLength(12);
    expect(chroma.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    expect(chroma[9]).toBeGreaterThan(0.8);
    expect(inScaleShare(chroma, [9])).toBeGreaterThan(0.99);
    expect(inScaleShare(chroma, [0])).toBeLessThan(0.01);
    const c4 = chroma12([sine(261.63, 4)], SR);
    expect(c4[0]).toBeGreaterThan(0.8);
    expect(chroma12([new Float32Array(SR)], SR).every((v) => v === 0)).toBe(true);
  });

  it("stereo reports side/mid dB and Pearson correlation for mono, anti-phase and single-sided renders", () => {
    const mono: StereoImage = stereoImage([sine(1000, 1), sine(1000, 1)]);
    expect(mono.sm).toBe(-Infinity);
    expect(mono.corr).toBeCloseTo(1, 5);
    const anti: StereoImage = stereoImage([sine(1000, 1), Float32Array.from(sine(1000, 1), (v) => -v)]);
    expect(anti.corr).toBeCloseTo(-1, 5);
    expect(anti.sm).toBeGreaterThan(0);
    const left: StereoImage = stereoImage([sine(1000, 1), new Float32Array(SR)]);
    expect(Math.abs(left.sm)).toBeLessThan(1e-6);
    expect(Math.abs(left.corr)).toBeLessThan(1e-6);
    const silent: StereoImage = stereoImage([new Float32Array(SR), new Float32Array(SR)]);
    expect(silent.corr).toBe(0);
    expect(silent.sm).toBe(-Infinity);
  });

  it("stemSnr measures the integrated music − ambience difference and active-window share", () => {
    const music = stereo(tones([[-23, 8]])), ambience = stereo(tones([[-30, 8]]));
    const snr = stemSnr(music, ambience, SR);
    expect(snr.integratedDiff).toBeCloseTo(7, 1);
    expect(snr.activeShare).toBe(1);
    const opposite = stemSnr(ambience, music, SR);
    expect(opposite.integratedDiff).toBeCloseTo(-7, 1);
    expect(opposite.activeShare).toBe(0);
    expect(snr.activeDiff).toBeCloseTo(7, 1);
  });

  it("phraseSpans merges foreground notes (≥ 0.8 s each) across ≤ 1 s gaps into Layer B phrases", () => {
    expect(phraseSpans([])).toEqual([]);
    expect(phraseSpans([{ t: 5, dur: 0.2 }, { t: 1, dur: 2 }, { t: 3.5, dur: 1 }, { t: 9, dur: 1 }]))
      .toEqual([[1, 5.8], [9, 10]]);
  });

  it("stemSnr with Layer B spans judges the melody while it sings, never the quiet air of ma", () => {
    // 6 s of melody (−23) then 14 s of ma holding a −46 dBFS-peak pad, over a steady −36 ambience
    const ambience = stereo(tones([[-36, 20]], 300));
    const pad = stereo(tones([[-23, 6], [-46, 14]]));
    const spans = [[0, 6]] as const;
    // unmasked, the quiet ma windows count as "active music" and sink the share: the Goodhart trap
    const loose = stemSnr(pad, ambience, SR);
    expect(loose.activeShare).toBeLessThan(0.7);
    const masked = stemSnr(pad, ambience, SR, spans);
    expect(masked.activeShare).toBeGreaterThanOrEqual(0.7);
    expect(masked.activeDiff).toBeGreaterThanOrEqual(4);
    // the 3-arg call keeps its old meaning (integratedDiff is unchanged by spans)
    expect(masked.integratedDiff).toBeCloseTo(loose.integratedDiff, 9);
    // a melody buried under the ambience still fails, masked or not
    const buried = stereo(tones([[-40, 6], [-46, 14]]));
    const b = stemSnr(buried, ambience, SR, spans);
    expect(b.activeShare).toBeLessThan(0.7);
    expect(b.activeDiff).toBeLessThan(4);
    // no Layer B phrase at all: nothing active, nothing passes
    expect(stemSnr(pad, ambience, SR, []).activeShare).toBe(0);
    expect(stemSnr(pad, ambience, SR, []).activeDiff).toBeNull();
  });

  it("monoFoldLoss folds to dual mono [m, m], never single-channel [m], so dual mono loses ~0 LU", () => {
    const x = sine(1000, 4, -12);
    expect(Math.abs(monoFoldLoss(stereo(x), SR))).toBeLessThan(0.05);
    expect(Math.abs(monoFoldLoss([x], SR))).toBeLessThan(0.05);
    const left = sine(440, 4, -12), right = sine(880, 4, -12);
    expect(Number.isFinite(monoFoldLoss([left, right], SR))).toBe(true);
  });

  it("onsets finds the first 100 ms crossing and the arrival centroid", () => {
    const sig = delayed(sine(1000, 2, -12), 0.5, 3);
    const o = onsets([sig], SR);
    expect(o.firstOnsetSec).toBeCloseTo(0.5, 2);
    expect(o.arrivalCentroidHz).toBeCloseTo(1000, -1);
    expect(onsets([delayed(sine(1000, 1, -60), 0.5, 2)], SR)).toEqual({ firstOnsetSec: null, arrivalCentroidHz: null });
    expect(onsets([new Float32Array(SR)], SR)).toEqual({ firstOnsetSec: null, arrivalCentroidHz: null });
  });

  it("sirenScan detects a persistent 500–4000 Hz narrowband peak and rejects bursts and noise", () => {
    const hit = sirenScan([sine(1000, 3, -12)], SR);
    expect(hit.count).toBe(1);
    expect(Math.abs(hit.hits[0].hz - 1000)).toBeLessThan(50);
    expect(hit.hits[0].durSec).toBeGreaterThanOrEqual(2);
    expect(hit.hits[0].prominenceDb).toBeGreaterThanOrEqual(12);
    expect(sirenScan([delayed(sine(1000, 0.8, -12), 0.5, 3)], SR).count).toBe(0);
    expect(sirenScan([noise(3, 0.2)], SR).count).toBe(0);
    expect(sirenScan([sine(100, 3, -12)], SR).count).toBe(0);
  });

  it("applies the −60 dBFS bin power floor to sirens and decay tails", () => {
    // At a bin centre, a Hann-windowed sine puts one third of peak amplitude squared in that bin.
    expect(sirenScan(stereo(sine(937.5, 3, -55)), SR).count).toBe(1);
    expect(sirenScan(stereo(sine(937.5, 3, -56)), SR).count).toBe(0);
    expect(sirenScan([tones([[-20, 1], [-80, 3]], 937.5)], SR).count).toBe(0);
  });

  it("measures normalized power, stereo phase, ungated dynamics and active flatness", () => {
    const bass = tones([[-40, 2], [-16, 2]], 80);
    const mid = tones([[-40, 2], [-16, 2]], 400);
    const left = bass.map((v, i) => v + mid[i]), right = bass.map((v, i) => v - mid[i]);
    const m = perceptualMetrics(left, right, SR);
    expect(Object.keys(m.bandsDb)).toHaveLength(10);
    expect(m.bandsDb["60-120"]).toBeCloseTo(-3.01, 1);
    expect(m.bandsDb["250-500"]).toBeCloseTo(-3.01, 1);
    expect(m.stereoBands["20-120"].corr).toBeCloseTo(1, 2);
    expect(m.stereoBands["250-500"].corr).toBeCloseTo(-1, 2);
    expect(m.p10).toBeCloseTo(-40, 2);
    expect(m.p90).toBeCloseTo(-16, 2);
    expect(m.p90MinusP10).toBeCloseTo(24, 2);
    expect(m.fracBelowP90_20).toBeCloseTo(17 / 37, 5);
    expect(m.attackRiseP99Db).toBeGreaterThan(15);
    expect(m.activeFlatness).toBeLessThan(0.001);
    const silence = new Float32Array(SR);
    expect(perceptualMetrics(silence, silence, SR).activeFlatness).toBeNull();
  });

  it("sirenScan tracks gliding tones and wailing frequency modulation across frames", () => {
    const partialSamples = Math.round(SR * 3);
    const glide = new Float32Array(partialSamples);
    let phase = 0;
    for (let i = 0; i < glide.length; i += 1) {
      const t = i / SR;
      phase += (2 * Math.PI * (700 + 250 * t)) / SR;
      glide[i] = 0.25 * Math.sin(phase);
    }
    const glideHit = sirenScan([glide], SR);
    expect(glideHit.count).toBe(1);
    expect(glideHit.hits[0].durSec).toBeGreaterThanOrEqual(2);
    expect(Math.abs(glideHit.hits[0].hz - 1050)).toBeLessThan(120);

    const wail = new Float32Array(Math.round(SR * 4));
    phase = 0;
    for (let i = 0; i < wail.length; i += 1) {
      const t = i / SR;
      phase += (2 * Math.PI * (1050 - 250 * Math.cos(2 * Math.PI * t))) / SR;
      wail[i] = 0.25 * Math.sin(phase);
    }
    const wailHit = sirenScan([wail], SR);
    expect(wailHit.count).toBe(1);
    expect(wailHit.hits[0].durSec).toBeGreaterThanOrEqual(3);
    expect(wailHit.hits[0].hz).toBeGreaterThan(900);
    expect(wailHit.hits[0].hz).toBeLessThan(1200);
  });

  it("meterFull carries the base meter plus every extended metric", () => {
    const mf = meterFull(stereo(tones([[-23, 4]])), SR);
    expect(mf.integrated).toBeCloseTo(-23, 1);
    expect(mf.octaveBands).toHaveLength(8);
    expect(mf.centroid).toBeGreaterThan(980);
    expect(mf.flatness).toBeLessThan(0.05);
    expect(mf.crest).toBeCloseTo(3.01, 1);
    expect(mf.stereo.corr).toBeCloseTo(1, 3);
    expect(mf.chroma12).toHaveLength(12);
    expect(Math.max(...mf.chroma12)).toBeGreaterThan(0.8);
    expect(mf.sirenCount).toBe(1);
    expect(mf.perceptual.p50).toBeCloseTo(-26.01, 2);
  });
});

describe("offline mix gate: v3 snapshots", () => {
  it("exports a deterministic digest and verifyLayoutDigest throws on mismatch", () => {
    const layoutDigest = (layout as { archipelago?: { digest?: string } }).archipelago?.digest;
    expect(LAYOUT_V3_DIGEST).toMatch(/^[0-9a-f]{64}$/);
    expect(LAYOUT_V3_DIGEST).toBe(layoutDigest);
    expect(LAYOUT_V3_CANONICAL_DIGEST).toMatch(/^[0-9a-f]{64}$/);
    expect(PINNED_LAYOUT_V3_DIGEST).toBe(LAYOUT_V3_DIGEST);
    expect(PINNED_LAYOUT_V3_CANONICAL_DIGEST).toBe(LAYOUT_V3_CANONICAL_DIGEST);
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(canonicalLayoutJson({ b: 1, a: [2, 3] })).toBe('{"a":[2,3],"b":1}');
    expect(() => verifyLayoutDigest()).not.toThrow();
    expect(() => verifyLayoutDigest(LAYOUT_V3_DIGEST)).not.toThrow();
    expect(() => verifyLayoutDigest("0".repeat(64))).toThrow(/digest mismatch/i);
  });

  it("derives the preset snapshots from layout v3 camera coordinates", () => {
    expect(SNAPSHOT_NAMES).toEqual(["heart", "overview", "waterline", "stroll-garden", "wreck-cove", "pharos-crag"]);
    const presets = layout.camera.presets as Record<string, { target: number[]; distance: number; pitchDeg: number; yawDeg: number }>;
    const check = (name: "heart" | "overview" | "waterline", presetName: string) => {
      const s = V3_SNAPSHOTS[name];
      expect(s.preset).toBe(presetName);
      expect(s.target).toEqual(presets[presetName].target);
      const yaw = (presets[presetName].yawDeg * Math.PI) / 180, pitch = (presets[presetName].pitchDeg * Math.PI) / 180;
      const eye = [
        s.target[0] + Math.sin(yaw) * Math.cos(pitch) * presets[presetName].distance,
        s.target[1] + Math.sin(pitch) * presets[presetName].distance,
        s.target[2] + Math.cos(yaw) * Math.cos(pitch) * presets[presetName].distance,
      ];
      expect(s.eye[0]).toBeCloseTo(eye[0], 5); expect(s.eye[1]).toBeCloseTo(eye[1], 5); expect(s.eye[2]).toBeCloseTo(eye[2], 5);
      for (let i = 0; i < 3; i++) expect(s.ear[i]).toBeCloseTo(s.target[i] + (s.eye[i] - s.target[i]) * 0.45, 6);
      expect(Math.hypot(s.downwind[0], s.downwind[1])).toBeCloseTo(1, 6);
      expect(s.beam.period).toBe(12);
      expect(s.beam.reach).toBeGreaterThan(0); expect(s.beam.reach).toBeLessThanOrEqual(1);
      expect(s.beam.firstBreathSec).toBeGreaterThanOrEqual(s.beam.firstCrossingSec);
      const pharosPos = (layout as { pharos: { position: number[] } }).pharos.position;
      expect(s.beam.bearingRad).toBeCloseTo(Math.atan2(s.eye[0] - pharosPos[0], s.eye[2] - pharosPos[2]), 4);
      expect(s.inputs.zoom).toBeCloseTo(s.zoom, 6);
    };
    check("heart", "heart");
    check("overview", "atlas");
    check("waterline", "waterline");
    expect(V3_SNAPSHOTS.heart.ear[1]).toBeGreaterThan(40);
    expect(V3_SNAPSHOTS.heart.target).toEqual(presets.heart.target);
  });

  it("grounds the focus snapshots near the garden waterfall, wreckCove centroid and pharos", () => {
    const garden = V3_SNAPSHOTS["stroll-garden"];
    const gardenIsland = (layout.islands as Array<{ id: string; center: number[] }>).find((i) => i.id === "stroll-garden")!;
    expect(garden.kind).toBe("focus");
    expect(garden.focus?.id).toBe("stroll-garden");
    expect(garden.focus?.position).toEqual(gardenIsland.center);
    const waterfall = (layout.waterfalls as Array<{ id: string; top: number[]; bottom: number[] }>).find((w) => w.id === "garden")!;
    const wfMid = [(waterfall.top[0] + waterfall.bottom[0]) / 2, (waterfall.top[2] + waterfall.bottom[2]) / 2];
    expect(Math.hypot(garden.ear[0] - wfMid[0], garden.ear[2] - wfMid[1])).toBeLessThan(50);
    expect(garden.inputs.trees).toBeGreaterThan(0.9);
    expect(garden.inputs.land).toBeGreaterThan(0.9);

    const cove = V3_SNAPSHOTS["wreck-cove"];
    const coveZone = (layout.zones as unknown as {
      wreckCove: { polygon: Array<[number, number]>; memorialArc: Array<{ position: number[] }> };
    }).wreckCove;
    const arc = coveZone.memorialArc;
    const arcMean = [arc.reduce((sum, p) => sum + p.position[0], 0) / arc.length, arc.reduce((sum, p) => sum + p.position[2], 0) / arc.length];
    expect(cove.focus?.position[0]).toBeCloseTo(arcMean[0], 2);
    expect(cove.focus?.position[1]).toBeCloseTo(arcMean[1], 2);
    const polygonCentroidPt = polygonCentroid(coveZone.polygon);
    expect(Math.hypot(arcMean[0] - polygonCentroidPt[0], arcMean[1] - polygonCentroidPt[1])).toBeGreaterThan(90);
    expect(cove.inputs.cove).toBeGreaterThan(0.9);

    const crag = V3_SNAPSHOTS["pharos-crag"];
    const pharos = (layout as { pharos: { position: number[] } }).pharos.position;
    expect(crag.focus?.position).toEqual([pharos[0], pharos[2]]);
    expect(crag.inputs.fire).toBeGreaterThan(0.9);
    for (const name of SNAPSHOT_NAMES) {
      const s = V3_SNAPSHOTS[name];
      expect(s.layoutDigest).toBe(LAYOUT_V3_DIGEST);
      expect(s.inputs.autumn + s.inputs.spring + s.inputs.summer + s.inputs.winter).toBeCloseTo(1, 6);
      expect(Number.isFinite(s.inputs.paw)).toBe(true);
      expect(s.inputs).toMatchObject({ dewsKnown: true, psiLit: true, seaAvailable: true });
    }
  });
});

describe("offline mix gate: staged mix targets", () => {
  const goodRow = (over: Partial<MixRow> = {}): MixRow => ({
    integrated: -26, truePeak: -2, laptop: -27, laptopLoss: 1, monoFoldLoss: 0.3, lra: 5,
    flatness: 0.3, chromaInScale: 0.7, sirenCount: 0, firstOnsetSec: 1.5, stereo: { sm: -4, corr: 0.6 },
    limiterMode: "worklet", airMode: "worklet", pocketShare: 0.09, fatigueShareDb: -16,
    octaveBands: [{ hz: 1000, db: -20 }], ...over,
  });
  const p1Scenes = (): Record<string, MixRow> => ({
    first10s: goodRow({ integrated: -33 }), calm: goodRow({ integrated: -33 }), storm: goodRow({ integrated: -28, fatigueShareDb: -15 }),
  });
  const p2Scenes = (): Record<string, MixRow> => ({
    ...p1Scenes(),
    "music-alone": goodRow({ integrated: -24, truePeak: -3, laptop: -25, flatness: 0.15, chromaInScale: 0.8, stereo: { sm: -3, corr: 0.5 } }),
    "music-on": goodRow({ integrated: -23, laptop: -24, flatness: 0.28, chromaInScale: 0.75, sirenCount: 4, ambienceSirenCount: 0, stemSnr: { integratedDiff: 5, activeDiff: 5, activeShare: 0.8 }, stems: { music: -25 } }),
    "storm-music": goodRow({
      integrated: -23, truePeak: -3, laptop: -24, flatness: 0.28, chromaInScale: 0.75,
      sirenCount: 4, ambienceSirenCount: 0, stems: { music: -28, ambience: -26 },
    }),
    unavailable: goodRow({ integrated: -33, sirenCount: 3, ambienceSirenCount: 0, stems: { music: -40 } }),
  });
  const reqP1 = ["first10s", "calm", "storm"] as const;
  const reqP2 = ["first10s", "calm", "storm", "music-alone", "music-on", "storm-music"] as const;

  it("core gates fail null peaks, omit legacy INFO rows and still let requiredScenes narrow a subset", () => {
    expect(mixTargets({ calm: { integrated: -26, truePeak: null } }).find((t) => t.id === "calm-true-peak")?.pass).toBe(false);
    expect(mixTargets({ calm: goodRow() }, { requiredScenes: ["calm", "breeze"] }).find((t) => t.id === "breeze-missing")?.pass).toBe(false);
    const core = mixTargets({ calm: goodRow({ integrated: -33 }), storm: goodRow({ integrated: -25 }) }, { stage: "p1-ambience", requiredScenes: [] });
    expect(core.find((t) => t.id === "storm-over-calm")?.pass).toBe(true);
    for (const id of ["calm-centroid", "calm-flatness", "calm-crest", "calm-stereo-sm", "calm-octave-bands", "calm-chroma-in-scale"]) {
      expect(core.find((t) => t.id === id), id).toBeUndefined();
    }
  });

  it("defaults to p3-full, requires the full scene set including the Phase 3 scenes, and rejects legacy", () => {
    expect(Object.keys(STAGE_REQUIRED_SCENES)).toEqual(["p1-ambience", "p2-music", "p3-full", "p4-garden"]);
    expect(STAGE_REQUIRED_SCENES["p3-full"]).toEqual([
      "first10s", "calm", "breeze", "warning", "storm", "rough", "storm-rough", "storm-near", "stale", "night",
      "breath-12", "breath-4", "breath-2.5", "breath-1.2", "music-alone", "music-on", "storm-music",
      "stroll-garden", "wreck-cove", "pharos-crag", "waterline", "overview",
      "unavailable", "stale-kento", "recovery-one-third", "lamp-wave",
    ]);
    const full = mixTargets({ calm: goodRow() });
    expect(full.find((t) => t.id === "first10s-missing")?.pass).toBe(false);
    expect(full.find((t) => t.id === "music-alone-missing")?.pass).toBe(false);
    expect(full.find((t) => t.id === "breath-1.2-missing")?.pass).toBe(false);
    expect(full.find((t) => t.id === "stroll-garden-missing")?.pass).toBe(false);
    for (const name of ["unavailable", "stale-kento", "recovery-one-third", "lamp-wave"]) {
      expect(full.find((t) => t.id === `${name}-missing`)?.pass, name).toBe(false);
    }
    const subset = mixTargets({ calm: goodRow() }, { requiredScenes: ["calm"] });
    expect(subset.some((t) => t.id.endsWith("-missing"))).toBe(false);
    for (const empty of [mixTargets({}), mixTargets({}, { requiredScenes: [] }), mixTargets({}, { stage: "p3-full", requiredScenes: [] })]) {
      expect(empty.find((t) => t.id === "scenes-empty")?.pass).toBe(false);
      expect(empty.some((t) => t.pass === false)).toBe(true);
    }
    expect(() => mixTargets({}, { stage: "legacy" as MixStage })).toThrow(/unknown mix stage/);
  });

  it("p1-ambience enforces the ambience rule table and missing-scene FAILs", () => {
    const T = mixTargets(p1Scenes(), { stage: "p1-ambience", requiredScenes: reqP1 });
    expect(T.filter((t) => t.pass === false)).toEqual([]);
    expect(T.find((t) => t.id === "arrival-onset")?.pass).toBe(true);
    const calmTarget = T.find((t) => t.id === "calm-loudness");
    expect(calmTarget).toMatchObject({ goal: "calm −33 ± 1.5 LUFS", value: -33, pass: true });
    const missing = mixTargets({ calm: goodRow() }, { stage: "p1-ambience", requiredScenes: ["calm", "storm"] });
    expect(missing.find((t) => t.id === "storm-missing")?.pass).toBe(false);
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, sirenCount: 1 } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-siren-scan")?.pass).toBe(false);
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, flatness: 0.5 } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-flatness-mix")?.pass).toBe(false);
    const nullFlatness = mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, flatness: null } }, { stage: "p1-ambience", requiredScenes: reqP1 });
    const flatnessTarget = nullFlatness.find((t) => t.id === "calm-flatness-mix");
    expect(flatnessTarget?.value).toBeNull();
    expect(flatnessTarget?.pass).toBe(false);
    // every rendered scene must have run the AudioWorklet limiter and FDN reverb
    expect(T.find((t) => t.id === "calm-limiter-mode")?.pass).toBe(true);
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, limiterMode: "native" } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-limiter-mode")?.pass).toBe(false);
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, limiterMode: null } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-limiter-mode")?.pass).toBe(false);
    expect(T.find((t) => t.id === "calm-air-mode")?.pass).toBe(true);
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, airMode: "native" } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-air-mode")?.pass).toBe(false);
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, airMode: null } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-air-mode")?.pass).toBe(false);
    // OPUS-AMB-1 pocket and fatigue-share gates
    expect(T.find((t) => t.id === "calm-pocket-share")?.pass).toBe(true);
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, pocketShare: 0.15 } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-pocket-share")?.pass).toBe(true);
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, pocketShare: 0.1504 } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-pocket-share")).toMatchObject({ value: 0.15, pass: false });
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, pocketShare: 0.16 } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-pocket-share")?.pass).toBe(false);
    expect(mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, pocketShare: null } }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-pocket-share")?.pass).toBe(false);
    const { pocketShare: _omittedPocket, ...calmWithoutPocket } = p1Scenes().calm;
    expect(mixTargets({ ...p1Scenes(), calm: calmWithoutPocket }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "calm-pocket-share")?.pass).toBe(false);
    expect(T.find((t) => t.id === "fatigue-storm-delta")).toMatchObject({ value: 1, pass: true });
    // raw delta 3.08 would look like 3.0 if inputs were pre-rounded to 0.1 dB: it must fail
    const rawFatigue = mixTargets({
      ...p1Scenes(),
      calm: goodRow({ integrated: -33, fatigueShareDb: -16.04 }),
      storm: goodRow({ integrated: -28, fatigueShareDb: -12.96 }),
    }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "fatigue-storm-delta");
    expect(rawFatigue).toMatchObject({ value: 3.1, pass: false });
    expect(mixTargets({ ...p1Scenes(), storm: goodRow({ integrated: -28, fatigueShareDb: -13 }) }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "fatigue-storm-delta")?.pass).toBe(true);
    expect(mixTargets({ ...p1Scenes(), storm: goodRow({ integrated: -28, fatigueShareDb: -12 }) }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "fatigue-storm-delta")?.pass).toBe(false);
    // OPUS-AMB-1 locked danger ceilings: breeze +4, warning +8, storm +9, rough +6, storm-rough +10
    const overTarget = (scene: string, delta: number) => {
      const scenes = p1Scenes();
      scenes[scene] = goodRow({ integrated: -33 + delta });
      return mixTargets(scenes, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === `${scene}-over-calm`);
    };
    expect(overTarget("breeze", 4)?.pass).toBe(true);
    expect(overTarget("breeze", 4.1)?.pass).toBe(false);
    expect(overTarget("warning", 8)?.pass).toBe(true);
    expect(overTarget("warning", 8.1)?.pass).toBe(false);
    expect(overTarget("storm", 9)?.pass).toBe(true);
    expect(overTarget("storm", 9.1)?.pass).toBe(false);
    expect(overTarget("rough", 6)?.pass).toBe(true);
    expect(overTarget("rough", 6.1)?.pass).toBe(false);
    expect(overTarget("storm-rough", 10)?.pass).toBe(true);
    expect(overTarget("storm-rough", 10.1)?.pass).toBe(false);
    // music-on gates on the ambience stem's sirenScan; master stationary musical notes are only INFO
    const p1Music = (over: Partial<MixRow>) => mixTargets({
      ...p1Scenes(),
      "music-on": goodRow({
        integrated: -23, sirenCount: 4, ambienceSirenCount: 0,
        stemSnr: { integratedDiff: 5, activeDiff: 5, activeShare: 0.8 }, ...over,
      }),
    }, { stage: "p1-ambience", requiredScenes: [...reqP1, "music-on"] });
    const legacyMusic = p1Music({});
    expect(legacyMusic.find((t) => t.id === "music-on-siren-scan")).toMatchObject({ value: 0, pass: true });
    expect(legacyMusic.find((t) => t.id === "music-on-siren-master")).toMatchObject({ value: 4, pass: null });
    expect(legacyMusic.filter((t) => t.pass === false)).toEqual([]);
    expect(p1Music({ ambienceSirenCount: 1 }).find((t) => t.id === "music-on-siren-scan")).toMatchObject({ value: 1, pass: false });
    expect(p1Music({ ambienceSirenCount: null }).find((t) => t.id === "music-on-siren-scan")?.pass).toBe(false);
    const missingAmbience = mixTargets({
      ...p1Scenes(),
      "music-on": goodRow({ integrated: -23, sirenCount: 4, stemSnr: { integratedDiff: 5, activeDiff: 5, activeShare: 0.8 } }),
    }, { stage: "p1-ambience", requiredScenes: [...reqP1, "music-on"] });
    expect(missingAmbience.find((t) => t.id === "music-on-siren-scan")).toMatchObject({ value: null, pass: false });
    // breath scenes carry sustained D–A fifth tones: sirenScan is not gated on them
    const breathScenes = mixTargets(
      { ...p1Scenes(), "breath-12": goodRow({ sirenCount: 2, energyAbove250: 0.7, duty: 0.5 }) },
      { stage: "p1-ambience", requiredScenes: reqP1 },
    );
    expect(breathScenes.find((t) => t.id === "breath-12-siren-scan")).toBeUndefined();
    expect(breathScenes.filter((t) => t.pass === false)).toEqual([]);
    const silentAmbience = mixTargets(
      { ...p1Scenes(), "breath-12": goodRow({ pocketShare: null, fatigueShareDb: null, energyAbove250: 0.7, duty: 0.5 }) },
      { stage: "p1-ambience", requiredScenes: reqP1 },
    );
    expect(silentAmbience.find((t) => t.id === "breath-12-pocket-share")).toBeUndefined();
    expect(silentAmbience.filter((t) => t.pass === false)).toEqual([]);
    // ambience-only laptop/mono-fold losses are INFO in p1 (mono sea bed under 180 Hz naturally loses > 1.5 LU)
    const losses = mixTargets({ ...p1Scenes(), calm: { ...p1Scenes().calm, laptopLoss: 3, monoFoldLoss: 2 } }, { stage: "p1-ambience", requiredScenes: reqP1 });
    expect(losses.find((t) => t.id === "calm-laptop-loss")?.pass).toBeNull();
    expect(losses.find((t) => t.id === "calm-mono-fold-loss")?.pass).toBeNull();
    expect(losses.filter((t) => t.pass === false)).toEqual([]);
  });

  it("p2-music and p3-full enforce the music programme, spectral, loss, correlation and siren rules", () => {
    for (const stage of ["p2-music", "p3-full"] as const) {
      const T = mixTargets(p2Scenes(), { stage, requiredScenes: reqP2 });
      expect(T.filter((t) => t.pass === false), stage).toEqual([]);
      expect(T.find((t) => t.id === "calm-loudness"), stage).toMatchObject({ goal: "calm −33 ± 1.5 LUFS", value: -33, pass: true });
      expect(T.find((t) => t.id === "calm-harbour-music")?.pass, stage).toBe(true);
      expect(T.find((t) => t.id === "music-under-calm"), stage).toBeUndefined();
    }
    const check = (name: string, over: Partial<MixRow>, id: string) => {
      const scenes = p2Scenes();
      scenes[name] = { ...scenes[name], ...over };
      return mixTargets(scenes, { stage: "p2-music", requiredScenes: reqP2 }).find((t) => t.id === id)?.pass;
    };
    expect(check("music-on", { integrated: -20 }, "program-loudness")).toBe(false);
    expect(check("music-on", { integrated: -20 }, "calm-harbour-music")).toBe(false);
    expect(check("calm", { integrated: -26 }, "calm-loudness")).toBe(false);
    expect(check("music-alone", { flatness: 0.3 }, "music-flatness")).toBe(false);
    expect(check("music-alone", { flatness: null }, "music-flatness")).toBe(false);
    expect(check("calm", { flatness: null }, "calm-flatness-mix")).toBe(false);
    expect(check("music-alone", { chromaInScale: 0.5 }, "chroma-in-scale")).toBe(false);
    expect(check("music-on", { stemSnr: { integratedDiff: 1, activeShare: 0.8 } }, "music-ambience-integrated")).toBe(false);
    expect(check("music-on", { stemSnr: { integratedDiff: 9, activeShare: 0.8 } }, "music-ambience-integrated")).toBe(true);
    expect(check("music-on", { stemSnr: { integratedDiff: 13, activeShare: 0.8 } }, "music-ambience-integrated")).toBe(false);
    expect(check("music-on", { stemSnr: null }, "music-ambience-integrated")).toBe(false);
    expect(check("music-on", { stemSnr: { integratedDiff: 5, activeDiff: 2, activeShare: 0.8 } }, "music-ambience-active-lu")).toBe(false);
    expect(check("music-on", { stemSnr: { integratedDiff: 5, activeDiff: 5, activeShare: 0.2 } }, "music-ambience-active-share")).toBe(false);
    expect(check("calm", { sirenCount: 1 }, "calm-siren-scan")).toBe(false);
    const musical = p2Scenes();
    musical["music-alone"] = { ...musical["music-alone"], sirenCount: 3 };
    const withMusicalSiren = mixTargets(musical, { stage: "p2-music", requiredScenes: reqP2 });
    expect(withMusicalSiren.find((t) => t.id === "music-alone-siren-scan")).toBeUndefined();
    expect(withMusicalSiren.filter((t) => t.pass === false)).toEqual([]);
    // laptop/mono-fold losses gate on music/program scenes; ambience-only scenes report them as INFO
    expect(check("calm", { laptopLoss: 2 }, "calm-laptop-loss")).toBeNull();
    expect(check("calm", { monoFoldLoss: 1.5 }, "calm-mono-fold-loss")).toBeNull();
    expect(check("music-on", { laptopLoss: 2 }, "music-on-laptop-loss")).toBe(false);
    expect(check("music-on", { monoFoldLoss: 1.5 }, "music-on-mono-fold-loss")).toBe(false);
    expect(check("music-alone", { laptopLoss: 2 }, "music-alone-laptop-loss")).toBeNull();
    expect(check("music-on", { limiterMode: "native" }, "music-on-limiter-mode")).toBe(false);
    expect(check("music-on", { airMode: "native" }, "music-on-air-mode")).toBe(false);
    expect(check("calm", { stereo: { sm: -4, corr: 0.1 } }, "calm-stereo-corr")).toBe(false);
    expect(check("music-on", { lra: 12 }, "program-lra")).toBe(true);
    expect(check("music-on", { lra: 14 }, "program-lra")).toBe(true);
    expect(check("music-on", { lra: 17 }, "program-lra")).toBe(false);
    expect(mixTargets({ ...p1Scenes(), calm: goodRow({ integrated: -33, lra: 10 }) }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "program-lra")?.pass).toBe(true);
    expect(mixTargets({ ...p1Scenes(), calm: goodRow({ integrated: -33, lra: 11 }) }, { stage: "p1-ambience", requiredScenes: reqP1 }).find((t) => t.id === "program-lra")?.pass).toBe(false);
    expect(check("first10s", { firstOnsetSec: 5 }, "arrival-onset")).toBe(false);
    expect(check("music-on", { truePeak: null }, "music-on-true-peak")).toBe(false);
    expect(check("storm", { integrated: null }, "storm-non-mute")).toBe(false);
    expect(check("calm", { pocketShare: 0.1504 }, "calm-pocket-share")).toBe(false);
    expect(check("calm", { pocketShare: null }, "calm-pocket-share")).toBe(false);
    // Phase 2A zero-F/F♯ lattice: F-only chroma scores 0% in scale, D-only scores 100%
    const chromaRow = (pitchClass: number) => Array.from({ length: 12 }, (_, i) => (i === pitchClass ? 1 : 0));
    for (const stage of ["p2-music", "p3-full"] as const) {
      const f = p2Scenes();
      f["music-alone"] = { ...f["music-alone"], chromaInScale: 0.9, chroma12: chromaRow(5) };
      expect(mixTargets(f, { stage, requiredScenes: reqP2 }).find((t) => t.id === "chroma-in-scale"), stage).toMatchObject({ value: 0, pass: false });
      const d = p2Scenes();
      d["music-alone"] = { ...d["music-alone"], chromaInScale: 0.1, chroma12: chromaRow(2) };
      expect(mixTargets(d, { stage, requiredScenes: reqP2 }).find((t) => t.id === "chroma-in-scale"), stage).toMatchObject({ value: 1, pass: true });
    }
    const missing = mixTargets({ calm: goodRow() }, { stage: "p2-music", requiredScenes: reqP2 });
    expect(missing.find((t) => t.id === "storm-missing")?.pass).toBe(false);
    expect(missing.find((t) => t.id === "music-on-missing")?.pass).toBe(false);
    const fullMissing = mixTargets({ calm: goodRow() }, { stage: "p3-full" });
    expect(fullMissing.find((t) => t.id === "stroll-garden-missing")?.pass).toBe(false);
    expect(fullMissing.find((t) => t.id === "overview-missing")?.pass).toBe(false);
  });

  it("rejects the p3 waiver and checks both mono level and fold loss in p3 and p4", () => {
    const scenes = p2Scenes();
    scenes["music-on"] = { ...scenes["music-on"], lra: 17, stemSnr: { integratedDiff: 13, activeShare: 1 } };
    const targets = mixTargets(scenes);
    for (const id of ["program-lra", "music-ambience-integrated"]) expect(targets.find((t) => t.id === id)?.pass).toBe(false);
    for (const [stage, maxFold] of [["p3-full", 1], ["p4-garden", 3.5]] as const) {
      const check = (loss: number, level: number, id: string) =>
        mixTargets({ "music-on": goodRow({ integrated: level, monoFoldLoss: loss }) }, { stage }).find((t) => t.id === id)?.pass;
      expect(check(maxFold, -23, "music-on-mono-fold-loss")).toBe(true);
      expect(check(maxFold + 0.001, -23, "music-on-mono-fold-loss")).toBe(false);
      expect(check(maxFold, -40 + maxFold, "music-on-mono-audible")).toBe(false);
      expect(check(maxFold, -39.99 + maxFold, "music-on-mono-audible")).toBe(true);
    }
  });

  it("p4-garden rejects mono octaves, missing air, silent music and cloned garden/night ambience", () => {
    const scenes = p2Scenes();
    const stereoBands = (corr: number) => Object.fromEntries(["20-120", "250-500", "500-1k", "1k-2k", "2k-4k"]
      .map((band) => [band, { corr: band === "20-120" ? 1 : corr, sm: null }]));
    scenes.calm = goodRow({ integrated: -39, perceptual: { bandsDb: { "60-120": -12, "2k-4k": -23 } } });
    scenes.storm = goodRow({ integrated: -31 });
    scenes["music-on"] = {
      ...scenes["music-on"], integrated: -20, stems: { music: -21, air: -30 },
      perceptual: { stereoBands: stereoBands(0.4), p90MinusP10: 6 },
    };
    scenes["music-alone"] = goodRow({
      integrated: -21, flatness: 0.1, perceptual: { bandsDb: { "60-120": -12, "120-250": -10 }, activeFlatness: 0.01, fracBelowP90_20: 0.05, attackRiseP99Db: 3.2 },
    });
    scenes["first10s-with-music"] = goodRow({ phrases: [3.5], stems: { music: -27 }, ambienceSirenCount: 0 });
    scenes["stroll-garden"] = goodRow({ integrated: -39, perceptual: { bandsDb: { "60-120": -15, "2k-4k": -20 } } });
    scenes["night-summer"] = goodRow({ integrated: -41.5 });
    const failures = () => mixTargets(scenes, { stage: "p4-garden", requiredScenes: Object.keys(scenes) })
      .filter((t) => t.pass === false).map((t) => t.id);
    expect(failures()).toEqual([]);
    scenes["music-on"] = {
      ...scenes["music-on"], stems: { music: -21, air: null },
      perceptual: { stereoBands: stereoBands(1), p90MinusP10: 6 },
    };
    scenes["music-alone"] = { ...scenes["music-alone"], integrated: null, truePeak: null };
    scenes["stroll-garden"] = scenes.calm;
    scenes["night-summer"] = scenes.calm;
    scenes["first10s-with-music"] = { ...scenes["first10s-with-music"], phrases: [3.501], stems: { music: -50 } };
    expect(failures()).toEqual(expect.arrayContaining([
      "music-on-corr-250-500", "music-on-corr-500-1k", "music-on-corr-1k-2k", "music-on-corr-2k-4k",
      "music-on-air-minus-music", "music-alone-audible", "stroll-garden-differs-from-calm", "night-summer-differs-from-calm",
      "arrival-music-audible", "arrival-first-phrase",
    ]));
  });

  it("requires storm-music in p2-music and p3-full and gates its music stem > −50 LUFS", () => {
    expect(STAGE_REQUIRED_SCENES["p2-music"]).toContain("storm-music");
    expect(STAGE_REQUIRED_SCENES["p3-full"]).toContain("storm-music");
    const target = (stems: NonNullable<MixRow["stems"]> | null) => {
      const scenes = p2Scenes();
      scenes["storm-music"] = { ...scenes["storm-music"], stems };
      return mixTargets(scenes, { stage: "p2-music", requiredScenes: reqP2 }).find((t) => t.id === "storm-music-stem-audible");
    };
    expect(target({ music: -28 })).toMatchObject({ value: -28, pass: true });
    expect(target({ music: -49.96 })?.pass).toBe(true);
    expect(target({ music: -50 })?.pass).toBe(false);
    expect(target({ music: -60 })).toMatchObject({ value: -60, pass: false });
    expect(target({ music: null })).toMatchObject({ value: null, pass: false });
    expect(target({})).toMatchObject({ value: null, pass: false });
    expect(target(null)).toMatchObject({ value: null, pass: false });
    const absent = { ...p2Scenes() };
    delete absent["storm-music"];
    const missing = mixTargets(absent, { stage: "p2-music", requiredScenes: reqP2 });
    expect(missing.find((t) => t.id === "storm-music-missing")?.pass).toBe(false);
    expect(missing.find((t) => t.id === "storm-music-stem-audible")?.pass).toBe(false);
    expect(mixTargets(absent, { stage: "p2-music" }).find((t) => t.id === "storm-music-missing")?.pass).toBe(false);
    expect(mixTargets(p2Scenes(), { stage: "p2-music" }).find((t) => t.id === "storm-music-missing")).toBeUndefined();
  });

  it("gates stem boundaries on raw unrounded values, rounding only the display value", () => {
    const withStem = (stemSnr: NonNullable<MixRow["stemSnr"]> | null) => {
      const scenes = p2Scenes();
      scenes["music-on"] = { ...scenes["music-on"], stemSnr };
      return mixTargets(scenes, { stage: "p2-music", requiredScenes: reqP2 });
    };
    expect(withStem({ integratedDiff: 5, activeDiff: 3.96, activeShare: 0.8 }).find((t) => t.id === "music-ambience-active-lu"))
      .toMatchObject({ value: 4, pass: false });
    expect(withStem({ integratedDiff: 5, activeDiff: 5, activeShare: 0.6996 }).find((t) => t.id === "music-ambience-active-share"))
      .toMatchObject({ value: 0.7, pass: false });
    expect(withStem({ integratedDiff: 2.96, activeDiff: 5, activeShare: 0.8 }).find((t) => t.id === "music-ambience-integrated"))
      .toMatchObject({ value: 3, pass: false });
    expect(withStem({ integratedDiff: 9.04, activeDiff: 5, activeShare: 0.8 }).find((t) => t.id === "music-ambience-integrated"))
      .toMatchObject({ value: 9, pass: false });
    const exact = withStem({ integratedDiff: 5, activeDiff: 4, activeShare: 0.7 });
    expect(exact.find((t) => t.id === "music-ambience-active-lu")?.pass).toBe(true);
    expect(exact.find((t) => t.id === "music-ambience-active-share")?.pass).toBe(true);
  });

  it("gates storm-music sirenScan on ambienceSirenCount like music-on", () => {
    const withStorm = (over: Partial<MixRow>) => {
      const scenes = p2Scenes();
      scenes["storm-music"] = { ...scenes["storm-music"], ...over };
      return mixTargets(scenes, { stage: "p2-music", requiredScenes: reqP2 });
    };
    const clean = withStorm({ sirenCount: 4, ambienceSirenCount: 0 });
    expect(clean.find((t) => t.id === "storm-music-siren-scan")).toMatchObject({ value: 0, pass: true });
    expect(clean.find((t) => t.id === "storm-music-siren-master")).toMatchObject({ value: 4, pass: null });
    expect(withStorm({ ambienceSirenCount: 1 }).find((t) => t.id === "storm-music-siren-scan")).toMatchObject({ value: 1, pass: false });
    expect(withStorm({ ambienceSirenCount: null }).find((t) => t.id === "storm-music-siren-scan")).toMatchObject({ value: null, pass: false });
    const noStems = withStorm({ stems: null, sirenCount: 3, ambienceSirenCount: 0 });
    expect(noStems.find((t) => t.id === "storm-music-siren-scan")).toMatchObject({ value: 0, pass: true });
    expect(noStems.find((t) => t.id === "storm-music-siren-master")).toMatchObject({ value: 3, pass: null });
  });

  it("gates the Phase 3 ritual scenes' siren scans on ambienceSirenCount", () => {
    for (const name of ["unavailable", "stale-kento", "recovery-one-third", "lamp-wave"]) {
      const scenes = p2Scenes();
      scenes[name] = goodRow({ integrated: -33, sirenCount: 4, ambienceSirenCount: 0, stems: { music: -40 } });
      const clean = mixTargets(scenes, { stage: "p3-full", requiredScenes: [] });
      expect(clean.find((t) => t.id === `${name}-siren-scan`), name).toMatchObject({ value: 0, pass: true });
      expect(clean.find((t) => t.id === `${name}-siren-master`), name).toMatchObject({ value: 4, pass: null });
      scenes[name] = { ...scenes[name], ambienceSirenCount: 1 };
      const dirty = mixTargets(scenes, { stage: "p3-full", requiredScenes: [] });
      expect(dirty.find((t) => t.id === `${name}-siren-scan`)?.pass, name).toBe(false);
      scenes[name] = { ...scenes[name], ambienceSirenCount: null };
      const missing = mixTargets(scenes, { stage: "p3-full", requiredScenes: [] });
      expect(missing.find((t) => t.id === `${name}-siren-scan`)?.pass, name).toBe(false);
    }
  });

  it("p3-full gates the honest unavailable veil against music-on", () => {
    const targetOf = (scenes: Record<string, MixRow>) =>
      mixTargets(scenes, { stage: "p3-full", requiredScenes: [] }).find((t) => t.id === "unavailable-differs-from-calm");
    const scenes = p2Scenes();
    expect(targetOf(scenes)).toMatchObject({ value: 10, pass: true });

    const withSameLevel = p2Scenes();
    withSameLevel.unavailable = goodRow({ integrated: -23, sirenCount: 3, ambienceSirenCount: 0, stems: { music: -35 } });
    withSameLevel["music-on"] = { ...withSameLevel["music-on"], stems: { music: -25 } };
    expect(targetOf(withSameLevel)?.pass).toBe(true);

    const withCentroid = p2Scenes();
    withCentroid.unavailable = goodRow({ integrated: -23, centroid: 800, sirenCount: 3, ambienceSirenCount: 0, stems: { music: -25 } });
    withCentroid["music-on"] = { ...withCentroid["music-on"], centroid: 840 };
    expect(targetOf(withCentroid)?.pass).toBe(true);

    const identical = p2Scenes();
    identical.unavailable = goodRow({ integrated: -23, centroid: 800, sirenCount: 3, ambienceSirenCount: 0, stems: { music: -25 } });
    identical["music-on"] = { ...identical["music-on"], integrated: -23, centroid: 800, stems: { music: -25 } };
    expect(targetOf(identical)).toMatchObject({ value: 0, pass: false });

    const missingUnavailable = p2Scenes();
    delete missingUnavailable.unavailable;
    expect(targetOf(missingUnavailable)).toMatchObject({ value: null, pass: false });
    const missingMusic = p2Scenes();
    delete missingMusic["music-on"];
    expect(targetOf(missingMusic)).toMatchObject({ value: null, pass: false });

    const nullLevel = p2Scenes();
    nullLevel.unavailable = { ...nullLevel.unavailable!, integrated: null };
    expect(targetOf(nullLevel)).toMatchObject({ value: null, pass: false });
    const nanLevel = p2Scenes();
    nanLevel.unavailable = { ...nanLevel.unavailable!, integrated: Number.NaN };
    expect(targetOf(nanLevel)).toMatchObject({ value: null, pass: false });

    const p2 = mixTargets(scenes, { stage: "p2-music", requiredScenes: [] });
    expect(p2.find((t) => t.id === "unavailable-differs-from-calm")).toBeUndefined();
    const p2Stems = p2.find((t) => t.id === "unavailable-stem-audible" || t.id === "stale-kento-stem-audible");
    expect(p2Stems).toBeUndefined();
  });

  it("p3-full rejects ambience-only substitutions for unavailable, stale-kento and the ritual cues", () => {
    const target = (scenes: Record<string, MixRow>, id: string) =>
      mixTargets(scenes, { stage: "p3-full", requiredScenes: [] }).find((t) => t.id === id);
    const p2 = p2Scenes();
    expect(target(p2, "unavailable-stem-audible")).toMatchObject({ value: -40, pass: true });
    expect(target(p2, "stale-kento-stem-audible")).toBeUndefined();

    // an ambience-only calm row substituted for unavailable has no audible music stem, so it FAILS even with a loud level gap
    const calmSub = p2Scenes();
    calmSub.unavailable = { ...calmSub.calm };
    expect(target(calmSub, "unavailable-stem-audible")?.pass).toBe(false);
    expect(target(calmSub, "unavailable-differs-from-calm")).toMatchObject({ value: null, pass: false });
    const calmNullStem = p2Scenes();
    calmNullStem.unavailable = goodRow({ integrated: -33, sirenCount: 3, ambienceSirenCount: 0, stems: { music: null } });
    expect(target(calmNullStem, "unavailable-stem-audible")?.pass).toBe(false);
    expect(target(calmNullStem, "unavailable-differs-from-calm")).toMatchObject({ value: null, pass: false });

    const withStale = (stems: NonNullable<MixRow["stems"]> | null) => {
      const scenes = p2Scenes();
      scenes["stale-kento"] = goodRow({ stems });
      return target(scenes, "stale-kento-stem-audible");
    };
    expect(withStale({ music: -40 })).toMatchObject({ value: -40, pass: true });
    expect(withStale({ music: -50 })?.pass).toBe(false);
    expect(withStale({ music: -60 })?.pass).toBe(false);
    expect(withStale({ music: null })?.pass).toBe(false);
    expect(withStale(null)?.pass).toBe(false);
    const missingStem = p2Scenes();
    missingStem["stale-kento"] = goodRow();
    expect(target(missingStem, "stale-kento-stem-audible")?.pass).toBe(false);

    const recoveryRow = (over: Partial<MixRow>) => {
      const scenes = p2Scenes();
      scenes["recovery-one-third"] = goodRow(over);
      return scenes;
    };
    expect(target(recoveryRow({ oneThirdCount: 1 }), "recovery-one-third-cue")).toMatchObject({ value: 1, pass: true });
    expect(target(recoveryRow({ oneThirdCount: 0 }), "recovery-one-third-cue")).toMatchObject({ value: 0, pass: false });
    expect(target(recoveryRow({ oneThirdCount: null }), "recovery-one-third-cue")).toMatchObject({ value: null, pass: false });
    const recoverySub = p2Scenes();
    recoverySub["recovery-one-third"] = { ...recoverySub["music-on"] };
    expect(target(recoverySub, "recovery-one-third-cue")).toMatchObject({ value: null, pass: false });
    expect(target(p2Scenes(), "recovery-one-third-cue")).toBeUndefined();

    const lampRow = (over: Partial<MixRow>) => {
      const scenes = p2Scenes();
      scenes["lamp-wave"] = goodRow(over);
      return scenes;
    };
    expect(target(lampRow({ lampNoteCount: 6 }), "lamp-wave-cues")).toMatchObject({ value: 6, pass: true });
    expect(target(lampRow({ lampNoteCount: 5 }), "lamp-wave-cues")).toMatchObject({ value: 5, pass: false });
    expect(target(lampRow({ lampNoteCount: null }), "lamp-wave-cues")).toMatchObject({ value: null, pass: false });
    const lampSub = p2Scenes();
    lampSub["lamp-wave"] = { ...lampSub["music-on"] };
    expect(target(lampSub, "lamp-wave-cues")).toMatchObject({ value: null, pass: false });
    expect(target(p2Scenes(), "lamp-wave-cues")).toBeUndefined();
  });

  it("passes the 12-scene p4-garden deploy-gate set with storm and no missing-scene FAILs", () => {
    expect(AUDIO_GATE_SCENES).toEqual([
      "calm", "music-on", "music-alone", "unavailable", "stale-kento", "recovery-one-third", "lamp-wave",
      "storm", "storm-music", "first10s-with-music", "stroll-garden", "night-summer",
    ]);
    const stereoBands = Object.fromEntries(["20-120", "250-500", "500-1k", "1k-2k", "2k-4k"]
      .map((band) => [band, { corr: band === "20-120" ? 1 : 0.45, sm: null }]));
    const gateScenes: Record<string, MixRow> = {
      calm: goodRow({ integrated: -39, fatigueShareDb: -24, perceptual: { bandsDb: { "60-120": -12, "2k-4k": -23 } } }),
      storm: goodRow({ integrated: -31, fatigueShareDb: -25 }),
      "music-on": goodRow({
        integrated: -21, flatness: 0.01, sirenCount: 0, ambienceSirenCount: 0,
        stemSnr: { integratedDiff: 17, activeDiff: 17, activeShare: 1 }, stems: { music: -22, air: -27 },
        perceptual: { stereoBands, p90MinusP10: 6 },
      }),
      "music-alone": goodRow({
        integrated: -21, flatness: 0.01, sirenCount: 0, ambienceSirenCount: 0,
        perceptual: { bandsDb: { "60-120": -7, "120-250": -10 }, activeFlatness: 0.003, fracBelowP90_20: 0.01, attackRiseP99Db: 2.0 },
      }),
      "storm-music": goodRow({
        integrated: -25, flatness: 0.03, sirenCount: 0, ambienceSirenCount: 0,
        stems: { music: -27, ambience: -33 },
      }),
      unavailable: goodRow({ integrated: -27, sirenCount: 0, ambienceSirenCount: 0, stems: { music: -28 } }),
      "stale-kento": goodRow({ integrated: -27, sirenCount: 0, ambienceSirenCount: 0, stems: { music: -28 } }),
      "recovery-one-third": goodRow({ integrated: -22, sirenCount: 0, ambienceSirenCount: 0, oneThirdCount: 1 }),
      "lamp-wave": goodRow({ integrated: -22, sirenCount: 0, ambienceSirenCount: 0, lampNoteCount: 6 }),
      "first10s-with-music": goodRow({ phrases: [2.25], stems: { music: -22 }, ambienceSirenCount: 0 }),
      "stroll-garden": goodRow({ integrated: -39, perceptual: { bandsDb: { "60-120": -16, "2k-4k": -19 } } }),
      "night-summer": goodRow({ integrated: -42 }),
    };
    const targets = mixTargets(gateScenes, { stage: "p4-garden", requiredScenes: AUDIO_GATE_SCENES });
    expect(targets.filter((t) => t.pass === false)).toEqual([]);
    expect(targets.filter((t) => t.id.endsWith("-missing"))).toEqual([]);
    expect(targets.find((t) => t.id === "storm-non-mute")?.pass).toBe(true);
  });
});

describe("music score simulator: strict laws (fast 2 × 4 h)", () => {
  it("runScoreSim({ fast: true }) gates every score law within the timing budget", () => {
    const t0 = performance.now();
    const report = runScoreSim({ fast: true });
    const ms = performance.now() - t0;
    // Plan budget: < 2 s isolated locally and < 8 s in CI; 4 s keeps the local guard
    // meaningful while allowing headroom for parallel Vitest workers.
    const limitMs = process.env.CI ? 8000 : 4000;
    expect(ms).toBeLessThan(limitMs);
    expect(report.mode).toBe("fast");
    expect(report.seeds).toBe(2);
    expect(report.hours).toBe(4);
    expect(report.simulatedHours).toBe(8);
    expect(report.notes).toBeGreaterThan(5000);
    expect(report.layerCNotes).toBeGreaterThan(0);
    expect(report.seedReports[0]?.startHour).toBe(14);
    expect(report.seedReports[1]?.startHour).toBe(7);
    expect(report.seedReports[1]?.moods.dawn).toBeGreaterThan(0);
    const ids = [
      "on-key-or-chord", "harmonic-variety", "no-low-m2", "fg-silence-ma", "air-duty", "lead-balance", "flute-share",
      "no-repeat-60m", "voice-cap", "deterministic", "awakening-first", "weather-never-mutes",
      "register-and-velocity", "time-sane", "layer-c-grounded",
    ];
    expect(report.invariants.map((inv) => inv.id)).toEqual(ids);
    for (const inv of report.invariants) expect(inv.pass, `${inv.id}: ${inv.detail}`).toBe(true);
    expect(report.pass).toBe(true);
    for (const seed of report.seedReports) {
      expect(seed.layerBSilenceShare).toBeGreaterThanOrEqual(0.15);
      expect(seed.layerBSilenceShare).toBeLessThanOrEqual(0.7);
      expect(seed.longestForegroundSilenceSec).toBeLessThanOrEqual(12);
      expect(seed.minHourlyAirDuty).toBeGreaterThanOrEqual(0.95);
      expect(seed.maxHourlyAirDuty).toBeLessThanOrEqual(1);
      expect(seed.repeats).toBe(0);
      expect(seed.outOfScale).toBe(0);
      expect(seed.lowM2).toBe(0);
      expect(seed.peakVoices).toBeLessThanOrEqual(MUSIC_POLYPHONY);
      expect(seed.layerCPerMin).toBeGreaterThanOrEqual(0.4);
      expect(seed.layerCPerMin).toBeLessThanOrEqual(12);
      expect(seed.layerCGestureStarts).toBeGreaterThan(0);
      expect(seed.layerCGesturePerMin).toBeGreaterThan(0);
      expect(seed.layerCGesturePerMin).toBeLessThanOrEqual(seed.layerCPerMin);
      expect(seed.layerCWaterNotes).toBeGreaterThan(0);
      expect(seed.layerCHarmNotes).toBeGreaterThan(0);
      expect(seed.hourlyForegroundNotes).toHaveLength(4);
    }
  });

  it("keeps seed 2026-02-06 (winter) within MUSIC_POLYPHONY (20) simultaneous pitched voices", () => {
    const report = runScoreSim({
      fast: true,
      hours: 8,
      seeds: [new Date(2026, 1, 6, 12, 0, 0)],
      seasons: [[0, 0, 0, 1]],
      startHours: [14],
    });
    const seed = report.seedReports[0];
    expect(seed?.date).toBe("2026-02-06");
    expect(seed?.peakVoices).toBeLessThanOrEqual(20);
    expect(seed?.peakVoices).toBeLessThanOrEqual(MUSIC_POLYPHONY);
    expect(report.invariants.find((inv) => inv.id === "voice-cap")).toMatchObject({ pass: true });
    expect(report.pass).toBe(true);
  });
});

describe("offline mix gate: review renderer", () => {
  const miniReport = {
    label: "unit", stage: "p3-full", date: "2026-01-01T00:00:00.000Z", pass: true, seed: 150, sampleRate: 48000,
    scenes: {
      calm: {
        seconds: 40, integrated: -26, laptop: -27, truePeak: -2, lra: 5, flatness: 0.3, centroid: 900, crest: 12,
        stereo: { sm: -5, corr: 0.6 }, sirenCount: 0, energyAbove250: 0.2, firstOnsetSec: 1.2, arrivalCentroidHz: 800,
        laptopLoss: 1, monoFoldLoss: 0.2, duty: 0.5, hornOverFloor: 3.2, nearClaps: 0, horns: [12.5],
        octaveBands: [63, 125, 250, 500, 1000, 2000, 4000, 8000].map((hz) => ({ hz, db: -30 })),
      },
      storm: {
        seconds: 40, integrated: -21, laptop: -22, truePeak: -1.5, lra: 6, flatness: 0.35, centroid: 1100, crest: 14,
        stereo: { sm: -4, corr: 0.5 }, sirenCount: 0, energyAbove250: 0.4, firstOnsetSec: 0.8, arrivalCentroidHz: 900,
        laptopLoss: 1, monoFoldLoss: 0.3, duty: 0, hornOverFloor: 0, nearClaps: 1, horns: [],
        octaveBands: [63, 125, 250, 500, 1000, 2000, 4000, 8000].map((hz) => ({ hz, db: -20 })),
      },
    },
    targets: [{ id: "calm-loudness", goal: "calm −26 ± 2 LUFS", value: -26, pass: true }],
  };

  it("encodes deterministic PNGs with the standard magic and CRC32", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
    const png = encodePng(2, 2, Buffer.alloc(16, 255));
    expect(png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    const summary = renderSummaryPng(miniReport);
    expect(summary.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    expect(renderSummaryPng(miniReport).equals(summary)).toBe(true);
    const spec = renderSpectrogramPng(miniReport);
    expect(spec.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    expect(renderSpectrogramPng(miniReport).equals(spec)).toBe(true);
  });

  it("builds normalized JSON and markdown, and renders a WAV spectrogram", () => {
    const artefacts = buildReportArtefacts(miniReport);
    const norm = normalizeReport(miniReport) as {
      date?: string; pass: boolean;
      scenes: Record<string, { integrated: number; duty: number | null; hornOverFloor: number | null; nearClaps: number | null; horns: number[] }>;
    };
    expect(norm.date).toBeUndefined();
    expect(norm.pass).toBe(true);
    expect(norm.scenes.calm.integrated).toBe(-26);
    expect(norm.scenes.calm.duty).toBe(0.5);
    expect(norm.scenes.calm.hornOverFloor).toBe(3.2);
    expect(norm.scenes.calm.nearClaps).toBe(0);
    expect(norm.scenes.calm.horns).toEqual([12.5]);
    expect(norm.scenes.storm.nearClaps).toBe(1);
    expect(SPECTRUM_SCALE).toEqual({ min: -100, max: -20 });
    expect(artefacts.normalizedJson).toContain('"schema": "pharosville.audio.mix-normalized/1"');
    expect(renderMarkdown(miniReport)).toContain("calm");
    expect(renderMarkdown(miniReport)).toContain("PASS");
    expect(renderMarkdown(miniReport)).toContain("summary.png");
    // tiny 32-bit float stereo WAV: 0.05 s of silence + an in-band tone
    const frames = Math.round(0.05 * SR), wav = Buffer.alloc(44 + frames * 8);
    wav.write("RIFF", 0); wav.writeUInt32LE(36 + frames * 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(3, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(SR, 24); wav.writeUInt32LE(SR * 8, 28);
    wav.writeUInt16LE(8, 32); wav.writeUInt16LE(32, 34); wav.write("data", 36); wav.writeUInt32LE(frames * 8, 40);
    for (let i = 0; i < frames; i++) {
      const v = 0.2 * Math.sin((2 * Math.PI * 1000 * i) / SR);
      wav.writeFloatLE(v, 44 + i * 8); wav.writeFloatLE(v, 48 + i * 8);
    }
    const spec = renderSpectrogramPng(miniReport, wav);
    expect(spec.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    const panels = ["music-on", "calm", "stroll-garden", "night-summer"].map((name) => ({ name, buffer: wav }));
    const multi = renderSpectrogramPng(miniReport, panels);
    expect(multi.readUInt32BE(20)).toBe(4 * spec.readUInt32BE(20));
    expect(renderSpectrogramPng(miniReport, panels.reverse()).equals(multi)).toBe(false);
  });
});
