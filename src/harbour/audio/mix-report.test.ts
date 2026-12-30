import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  centroid, chroma12, crest, cueOverFloor, energyAbove, flatness, inScaleShare, integrated, laptop, loudnessRange, meter, meterFull, octaveBands,
  monoFoldLoss, onsets, peaks, perceptualMetrics, phraseSpans, segments, sirenScan, stemSnr, stereo as stereoImage, windows, type StereoImage,
} from "../../../scripts/audio/loudness.mjs";
import { parseMixReportArgs } from "../../../scripts/audio/mix-report-args.mjs";
import { SCENES } from "../../../scripts/audio/mix-scenes";
import { STAGE_REQUIRED_SCENES, mixTargets, type MixRow, type MixStage } from "../../../scripts/audio/mix-targets.mjs";
import { runScoreSim } from "../../../scripts/audio/score-sim.mjs";
// @ts-expect-error -- plain Node .mjs script without a declaration file
import { AUDIO_GATE_SCENES } from "../../../scripts/pharosville/validate-deploy-gate.mjs";
import {
  LAYOUT_V3_CANONICAL_DIGEST, LAYOUT_V3_DIGEST, PINNED_LAYOUT_V3_CANONICAL_DIGEST, PINNED_LAYOUT_V3_DIGEST,
  SNAPSHOT_NAMES, V3_SNAPSHOTS, canonicalLayoutJson, cragYawRad, polygonCentroid, sha256Hex, snapshotReceipt, verifyLayoutDigest,
} from "../../../scripts/audio/v3-snapshots.mjs";
import layout from "../data/layout.json";
import { gust } from "../weather/gust";
import { Feeder } from "./feed";
import { MUSIC_POLYPHONY } from "./music/sequencer";
// @ts-expect-error -- plain Node .mjs helper without a declaration file
import { PNG_MAGIC, SPECTRUM_SCALE, buildReportArtefacts, crc32, encodePng, normalizeReport, parseWav, renderMarkdown, renderSpectrogramPng, renderSummaryPng } from "../../../scripts/audio/report-render.mjs";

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

  it("includes music arrival and summer diagnostics in the p4-garden required scene set", () => {
    expect(STAGE_REQUIRED_SCENES["p4-garden"]).toEqual(expect.arrayContaining([
      "first10s-with-music", "garden-summer", "night-summer",
    ]));
    expect(STAGE_REQUIRED_SCENES["p4-garden"]).toHaveLength(29);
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
      integrated: -39, truePeak: -2, laptop: -40, laptopLoss: 1, monoFoldLoss: 0.3, lra: 5, flatness: 0.3,
      sirenCount: 0, firstOnsetSec: 1.5, stereo: { sm: -4, corr: 0.6 }, limiterMode: "worklet", airMode: "worklet",
      pocketShare: 0.09, fatigueShareDb: -16,
    };
    const targets = mixTargets({
      calm: base, storm: { ...base, integrated: -30, fatigueShareDb: -15 },
      "music-alone": { ...base, integrated: -38 },
      "breath-12": { ...base, integrated: -42, energyAbove250: 0.6, duty: 0.85, pocketShare: null, fatigueShareDb: null },
    }, { requiredScenes: [] });
    const core = targets.filter((t) =>
      t.id === "storm-over-calm" || t.id === "calm-loudness" || t.id.startsWith("breath-") ||
      /-(true-peak|non-mute|limiter-mode|air-mode|siren-scan|stereo-corr|flatness-mix|pocket|fatigue)$/.test(t.id));
    expect(core.filter((t) => t.pass === false)).toEqual([]);
    expect(targets.find((t) => t.id === "storm-over-calm")?.pass).toBe(true);
    expect(targets.find((t) => t.id === "breath-energy-above-250Hz")?.pass).toBe(true);
    expect(targets.find((t) => t.id === "breath-12-one-at-a-time")?.pass).toBe(true);
    expect(targets.find((t) => t.id === "music-under-calm")).toBeUndefined();
    const silent = mixTargets({
      calm: base, storm: { integrated: null, truePeak: null }, "music-alone": { integrated: null, truePeak: null },
    }, { requiredScenes: [] });
    expect(silent.find((t) => t.id === "storm-over-calm")?.pass).toBe(false);
    expect(silent.find((t) => t.id === "storm-non-mute")?.pass).toBe(false);
    expect(silent.find((t) => t.id === "storm-true-peak")?.pass).toBe(false);
    expect(silent.find((t) => t.id === "music-under-calm")).toBeUndefined();
  });
});

describe("offline mix gate: v1.8.0 targets (S1, S4)", () => {
  it("gates both storms at once at calm + 10 LU", () => {
    const over = (storm: number) => mixTargets({ calm: { integrated: -26, truePeak: -10 }, "storm-rough": { integrated: storm, truePeak: -3 } }, { requiredScenes: [] })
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

  it("keeps the Pharos rotation in radians and converts only the camera fallback from degrees", () => {
    // The pinned layout has zero rotation, which would hide a second degrees-to-radians conversion.
    expect(cragYawRad(-Math.PI / 3, 90)).toBe(-Math.PI / 3);
    expect(cragYawRad(0, 90)).toBe(0);
    expect(cragYawRad(undefined, 90)).toBeCloseTo(Math.PI / 2, 12);
    const crag = V3_SNAPSHOTS["pharos-crag"];
    expect(crag.right[0]).toBeCloseTo(Math.cos(layout.pharos.rotationY), 12);
    expect(crag.right[1]).toBeCloseTo(-Math.sin(layout.pharos.rotationY), 12);
  });

  it("hears the arch at Heart and Waterline, the canal monument at Waterline and both falls from Stroll Garden", () => {
    expect(V3_SNAPSHOTS.heart.inputs.arch).toBe(1);
    expect(V3_SNAPSHOTS.waterline.inputs).toMatchObject({ arch: 1, monumentTint: 0.8 });
    expect(V3_SNAPSHOTS["stroll-garden"].inputs.waterfallBalance).toBeCloseTo(0.8504, 4);
  });

  it("matches Feeder spatial inputs and records the crag yaw on every v3 snapshot", () => {
    const noop = () => {};
    const keys = [
      "zoom", "shore", "shorePan", "shoreBack", "harbour", "reef", "reefPan", "reefBack", "fire", "firePan",
      "mint", "mintPan", "mintBack", "burn", "burnPan", "burnBack", "cove", "covePan", "ship", "shipPan", "shipBack",
      "town", "townPan", "townBack", "trees", "treesPan", "land", "waterfall", "waterfallPan",
      "waterfallPan2", "waterfallBalance", "garden", "gardenPan", "reserve", "reservePan",
      "monument", "monumentPan", "monumentTint", "arch", "paw",
    ] as const;
    const receipt = snapshotReceipt();
    for (const name of SNAPSHOT_NAMES) {
      const s = V3_SNAPSHOTS[name];
      expect(Number.isFinite(s.cragYaw), `${name}.cragYaw`).toBe(true);
      expect(s.cragYaw).toBe(layout.pharos.rotationY);
      const [rx, rz] = s.right, [fx, fz] = s.forward;
      const ctx = {
        services: new Map<string, unknown>([
          ["layout", layout],
          ["readings", { fog: 0, psi: { lit: true, band: "BEDROCK" } }],
          ["lighthouse", { lit: true, litLevel: 1 }],
          ["gust", { at: (x: number, z: number) => gust(x, z, s.gustT0, s.downwind[0], s.downwind[1]) }],
        ]),
        rig: {
          distance: Math.hypot(s.eye[0] - s.target[0], s.eye[1] - s.target[1], s.eye[2] - s.target[2]),
          target: { x: s.target[0], y: s.target[1], z: s.target[2] },
          camera: {
            position: { x: s.eye[0], y: s.eye[1], z: s.eye[2] },
            matrixWorld: { elements: [rx, 0, rz, 0, 0, 1, 0, 0, -fx, 0, -fz, 0, 0, 0, 0, 1] },
          },
        },
        uniforms: { uNight: { value: 0 } },
        timeOfDay: { hour: 11.5, clockHour: 11 },
      };
      const feeder = new Feeder(ctx as never, {
        set: noop, cancelBeam: noop, anniversary: noop, passing: noop, prepare: noop, thunder: noop,
        coveBell: noop, launchBell: noop, conch: noop, beamPass: noop, cameraGlide: noop, lampChime: noop,
        oneThird: noop, ac: { currentTime: 0 },
      } as never);
      const fed = feeder.feed(0);
      feeder.dispose();
      for (const k of keys) {
        expect(Number.isFinite(s.inputs[k]), `${name}.${k}`).toBe(true);
        expect(s.inputs[k], `${name}.${k}`).toBeCloseTo(fed[k] as number, 6);
      }
      const { waterfallPan2, waterfallBalance, monumentTint, arch } = s.inputs;
      expect(receipt.snapshots).toMatchObject({
        [name]: { cragYaw: s.cragYaw, inputs: { waterfallPan2, waterfallBalance, monumentTint, arch } },
      });
    }
  });
});

describe("offline mix gate: staged mix targets", () => {
  const stereoBands = (corr: number) => Object.fromEntries(["20-120", "250-500", "500-1k", "1k-2k", "2k-4k"]
    .map((band) => [band, { corr: band === "20-120" ? 1 : corr, sm: null }]));
  const goodRow = (over: Partial<MixRow> = {}): MixRow => ({
    integrated: -26, truePeak: -2, laptop: -27, laptopLoss: 1, monoFoldLoss: 0.3, lra: 5,
    flatness: 0.3, chromaInScale: 0.7, sirenCount: 0, firstOnsetSec: 1.5, stereo: { sm: -4, corr: 0.6 },
    limiterMode: "worklet", airMode: "worklet", pocketShare: 0.09, fatigueShareDb: -16,
    octaveBands: [{ hz: 1000, db: -20 }], ...over,
  });
  const baseScenes = (): Record<string, MixRow> => ({
    first10s: goodRow({ integrated: -39 }),
    calm: goodRow({ integrated: -39, perceptual: { bandsDb: { "60-120": -12, "2k-4k": -23 } } }),
    storm: goodRow({ integrated: -31, fatigueShareDb: -15 }),
    "music-alone": goodRow({
      integrated: -21, truePeak: -3, laptop: -22, flatness: 0.1, chromaInScale: 0.8, stereo: { sm: -3, corr: 0.5 },
      perceptual: { bandsDb: { "60-120": -12, "120-250": -10 }, activeFlatness: 0.01, fracBelowP90_20: 0.05, attackRiseP99Db: 3.2 },
    }),
    "music-on": goodRow({
      integrated: -20, laptop: -21, flatness: 0.28, chromaInScale: 0.75, sirenCount: 4, ambienceSirenCount: 0,
      stemSnr: { integratedDiff: 5, activeDiff: 5, activeShare: 0.8 }, stems: { music: -21, air: -30 },
      perceptual: { stereoBands: stereoBands(0.4), p90MinusP10: 6 },
    }),
    "storm-music": goodRow({
      integrated: -23, truePeak: -3, laptop: -24, flatness: 0.28, chromaInScale: 0.75,
      sirenCount: 4, ambienceSirenCount: 0, stems: { music: -28, ambience: -33 },
    }),
    unavailable: goodRow({ integrated: -33, sirenCount: 3, ambienceSirenCount: 0, stems: { music: -40 } }),
    "first10s-with-music": goodRow({ phrases: [3.5], stems: { music: -27 }, ambienceSirenCount: 0 }),
    "stroll-garden": goodRow({ integrated: -39, perceptual: { bandsDb: { "60-120": -15, "2k-4k": -20 } } }),
    "night-summer": goodRow({ integrated: -41.5 }),
  });

  it("grades --scenes calm,storm without substituting calm for arrival", () => {
    const { calm, storm } = baseScenes();
    const targets = mixTargets({ calm, storm }, { requiredScenes: ["calm", "storm"] });
    expect(targets.filter((t) => t.pass === false)).toEqual([]);
    expect(targets.find((t) => t.id === "arrival-onset")).toMatchObject({ value: null, pass: null, subset: true });
    expect(targets.find((t) => t.id === "storm-over-calm")).toMatchObject({ value: 8, pass: true });
    expect(targets.find((t) => t.id === "fatigue-storm-delta")).toMatchObject({ value: 1, pass: true });
    const missing = mixTargets({ calm }, { requiredScenes: ["calm", "first10s-with-music"] });
    expect(missing.find((t) => t.id === "arrival-onset")).toMatchObject({ value: null, pass: false });
  });

  it("grades --scenes storm and distinguishes skipped gates from reported values", () => {
    const { storm } = baseScenes();
    const targets = mixTargets({ storm }, { requiredScenes: ["storm"] });
    expect(targets.filter((t) => t.pass === false)).toEqual([]);
    for (const id of ["calm-loudness", "arrival-onset", "music-flatness", "unavailable-differs-from-calm", "arrival-first-phrase",
      "storm-over-calm", "fatigue-storm-delta", "storm-near-over-storm"]) {
      expect(targets.find((t) => t.id === id), id).toMatchObject({ pass: null, subset: true });
    }
    expect(targets.find((t) => t.id === "storm-laptop-loss")?.subset).toBeUndefined();
    expect(targets.find((t) => t.id === "storm-non-mute")?.pass).toBe(true);
    const failed = mixTargets({ storm: { ...storm, truePeak: null } }, { requiredScenes: ["storm", "calm"] });
    expect(failed.filter((t) => t.pass === false).map((t) => t.id)).toEqual(expect.arrayContaining(["storm-true-peak", "calm-missing"]));
  });

  it("measures all comparisons and prefers plain arrival in a full report", () => {
    const scenes = Object.fromEntries(STAGE_REQUIRED_SCENES["p4-garden"].map((name) => [name, goodRow({
      integrated: -38, duty: 0.5, energyAbove250: 0.7, nearClaps: 1, hornOverFloor: 5,
      ambienceSirenCount: 0, oneThirdCount: 1, lampNoteCount: 6,
    })]));
    Object.assign(scenes, baseScenes(), {
      "stale-kento": goodRow({ stems: { music: -28 }, ambienceSirenCount: 0 }),
      first10s: goodRow({ firstOnsetSec: 2.5 }),
    });
    const targets = mixTargets(scenes);
    expect(targets.filter((t) => t.subset || t.pass === false)).toEqual([]);
    expect(targets.find((t) => t.id === "arrival-onset")).toMatchObject({ value: 2.5, pass: true });
    expect(targets.find((t) => t.id === "storm-over-calm")).toMatchObject({ value: 8, pass: true });
    expect(targets.find((t) => t.id === "fatigue-storm-delta")).toMatchObject({ value: 1, pass: true });
    expect(targets.find((t) => t.id === "storm-near-over-storm")).toMatchObject({ value: -7, pass: null });
  });

  it("core gates fail null peaks, omit legacy INFO rows and still let requiredScenes narrow a subset", () => {
    expect(mixTargets({ calm: { integrated: -39, truePeak: null } }).find((t) => t.id === "calm-true-peak")?.pass).toBe(false);
    expect(mixTargets({ calm: goodRow() }, { requiredScenes: ["calm", "breeze"] }).find((t) => t.id === "breeze-missing")?.pass).toBe(false);
    const core = mixTargets({ calm: goodRow({ integrated: -39 }), storm: goodRow({ integrated: -31 }) }, { requiredScenes: [] });
    expect(core.find((t) => t.id === "storm-over-calm")?.pass).toBe(true);
    for (const id of ["calm-centroid", "calm-flatness", "calm-crest", "calm-stereo-sm", "calm-octave-bands", "calm-chroma-in-scale"]) {
      expect(core.find((t) => t.id === id), id).toBeUndefined();
    }
  });

  it("defaults to p4-garden, requires the full scene set, and rejects retired/unknown stages", () => {
    expect(Object.keys(STAGE_REQUIRED_SCENES)).toEqual(["p4-garden"]);
    expect(STAGE_REQUIRED_SCENES["p4-garden"]).toEqual([
      "first10s", "calm", "breeze", "warning", "storm", "rough", "storm-rough", "storm-near", "stale", "night",
      "breath-12", "breath-4", "breath-2.5", "breath-1.2", "music-alone", "music-on", "storm-music",
      "stroll-garden", "wreck-cove", "pharos-crag", "waterline", "overview",
      "unavailable", "stale-kento", "recovery-one-third", "lamp-wave",
      "first10s-with-music", "garden-summer", "night-summer",
    ]);
    const full = mixTargets({ calm: goodRow() });
    expect(full.find((t) => t.id === "first10s-missing")?.pass).toBe(false);
    expect(full.find((t) => t.id === "music-alone-missing")?.pass).toBe(false);
    expect(full.find((t) => t.id === "breath-1.2-missing")?.pass).toBe(false);
    expect(full.find((t) => t.id === "stroll-garden-missing")?.pass).toBe(false);
    expect(full.find((t) => t.id === "overview-missing")?.pass).toBe(false);
    for (const name of ["unavailable", "stale-kento", "recovery-one-third", "lamp-wave", "first10s-with-music", "garden-summer", "night-summer"]) {
      expect(full.find((t) => t.id === `${name}-missing`)?.pass, name).toBe(false);
    }
    const subset = mixTargets({ calm: goodRow() }, { requiredScenes: ["calm"] });
    expect(subset.some((t) => t.id.endsWith("-missing"))).toBe(false);
    for (const empty of [mixTargets({}), mixTargets({}, { requiredScenes: [] }), mixTargets({}, { stage: "p4-garden", requiredScenes: [] })]) {
      expect(empty.find((t) => t.id === "scenes-empty")?.pass).toBe(false);
      expect(empty.some((t) => t.pass === false)).toBe(true);
    }
    for (const retired of ["legacy", "p1-ambience", "p2-music", "p3-full"]) {
      expect(() => mixTargets({}, { stage: retired as MixStage }), retired).toThrow(/unknown mix stage/);
    }
  });

  it("enforces ambience, worklet, raw-unrounded, danger-ceiling, siren and loss boundaries in p4-garden", () => {
    const check = (scenes: Record<string, MixRow>, id: string) =>
      mixTargets(scenes, { requiredScenes: Object.keys(scenes) }).find((t) => t.id === id);
    const base = baseScenes();
    const T = mixTargets(base, { requiredScenes: Object.keys(base) });
    expect(T.filter((t) => t.pass === false)).toEqual([]);
    expect(T.find((t) => t.id === "arrival-onset")?.pass).toBe(true);
    expect(T.find((t) => t.id === "calm-loudness")).toMatchObject({ goal: "calm −39 ± 2.5 LUFS", value: -39, pass: true });
    expect(T.find((t) => t.id === "calm-harbour-music")).toBeUndefined();
    expect(check({ ...base, calm: { ...base.calm, integrated: -36 } }, "calm-loudness")?.pass).toBe(false);
    expect(check({ ...base, calm: { ...base.calm, integrated: -42 } }, "calm-loudness")?.pass).toBe(false);
    expect(check({ ...base, calm: { ...base.calm, sirenCount: 1 } }, "calm-siren-scan")?.pass).toBe(false);
    expect(check({ ...base, calm: { ...base.calm, flatness: 0.5 } }, "calm-flatness-mix")?.pass).toBe(false);
    expect(check({ ...base, calm: { ...base.calm, flatness: null } }, "calm-flatness-mix")).toMatchObject({ value: null, pass: false });
    expect(check({ ...base, calm: { ...base.calm, limiterMode: "native" } }, "calm-limiter-mode")?.pass).toBe(false);
    expect(check({ ...base, calm: { ...base.calm, limiterMode: null } }, "calm-limiter-mode")?.pass).toBe(false);
    expect(check({ ...base, calm: { ...base.calm, airMode: "native" } }, "calm-air-mode")?.pass).toBe(false);
    expect(check({ ...base, calm: { ...base.calm, airMode: null } }, "calm-air-mode")?.pass).toBe(false);
    expect(check({ ...base, "music-on": { ...base["music-on"], limiterMode: "native" } }, "music-on-limiter-mode")?.pass).toBe(false);
    expect(check({ ...base, "music-on": { ...base["music-on"], airMode: "native" } }, "music-on-air-mode")?.pass).toBe(false);
    expect(check({ ...base, "music-on": { ...base["music-on"], truePeak: null } }, "music-on-true-peak")?.pass).toBe(false);
    expect(check({ ...base, first10s: { ...base.first10s, firstOnsetSec: 5 } }, "arrival-onset")?.pass).toBe(false);
    expect(check({ ...base, storm: { ...base.storm, integrated: null } }, "storm-non-mute")?.pass).toBe(false);
    expect(check({ ...base, calm: { ...base.calm, stereo: { sm: -4, corr: 0.1 } } }, "calm-stereo-corr")?.pass).toBe(false);
    expect(check({ ...base, "music-alone": { ...base["music-alone"], flatness: 0.3 } }, "music-flatness")?.pass).toBe(false);
    expect(check({ ...base, "music-alone": { ...base["music-alone"], flatness: null } }, "music-flatness")?.pass).toBe(false);
    expect(check({ ...base, "music-on": { ...base["music-on"], lra: 10 } }, "program-lra")?.pass).toBe(true);
    expect(check({ ...base, "music-on": { ...base["music-on"], lra: 11 } }, "program-lra")?.pass).toBe(false);
    expect(check({ ...base, "music-on": { ...base["music-on"], integrated: -23 } }, "program-loudness")?.pass).toBe(false);
    // raw-unrounded pocket and fatigue-share gates
    expect(check({ ...base, calm: { ...base.calm, pocketShare: 0.15 } }, "calm-pocket-share")?.pass).toBe(true);
    expect(check({ ...base, calm: { ...base.calm, pocketShare: 0.1504 } }, "calm-pocket-share")).toMatchObject({ value: 0.15, pass: false });
    expect(check({ ...base, calm: { ...base.calm, pocketShare: null } }, "calm-pocket-share")?.pass).toBe(false);
    const { pocketShare: _omittedPocket, ...calmWithoutPocket } = base.calm;
    expect(check({ ...base, calm: calmWithoutPocket }, "calm-pocket-share")?.pass).toBe(false);
    expect(T.find((t) => t.id === "fatigue-storm-delta")).toMatchObject({ value: 1, pass: true });
    expect(check({
      ...base,
      calm: { ...base.calm, fatigueShareDb: -16.04 },
      storm: { ...base.storm, fatigueShareDb: -12.96 },
    }, "fatigue-storm-delta")).toMatchObject({ value: 3.1, pass: false });
    expect(check({ ...base, storm: { ...base.storm, fatigueShareDb: -13 } }, "fatigue-storm-delta")?.pass).toBe(true);
    expect(check({ ...base, storm: { ...base.storm, fatigueShareDb: -12 } }, "fatigue-storm-delta")?.pass).toBe(false);
    // locked danger ceilings over calm
    for (const [scene, limit] of [["breeze", 4], ["warning", 8], ["storm", 9], ["rough", 6], ["storm-rough", 10]] as const) {
      expect(check({ ...base, [scene]: goodRow({ integrated: -39 + limit }) }, `${scene}-over-calm`)?.pass, `${scene} <= ${limit}`).toBe(true);
      expect(check({ ...base, [scene]: goodRow({ integrated: -39 + limit + 0.1 }) }, `${scene}-over-calm`)?.pass, `${scene} > ${limit}`).toBe(false);
    }
    // music-on gates sirenScan on the ambience stem; master stationary musical notes are INFO
    expect(T.find((t) => t.id === "music-on-siren-scan")).toMatchObject({ value: 0, pass: true });
    expect(T.find((t) => t.id === "music-on-siren-master")).toMatchObject({ value: 4, pass: null });
    expect(check({ ...base, "music-on": { ...base["music-on"], ambienceSirenCount: 1 } }, "music-on-siren-scan")).toMatchObject({ value: 1, pass: false });
    expect(check({ ...base, "music-on": { ...base["music-on"], ambienceSirenCount: null } }, "music-on-siren-scan")?.pass).toBe(false);
    const { ambienceSirenCount: _omittedSiren, ...musicWithoutAmbiSiren } = base["music-on"];
    expect(check({ ...base, "music-on": musicWithoutAmbiSiren }, "music-on-siren-scan")).toMatchObject({ value: null, pass: false });
    expect(T.find((t) => t.id === "music-alone-siren-scan")).toBeUndefined();
    const withBreath = mixTargets({ ...base, "breath-12": goodRow({ sirenCount: 2, pocketShare: null, fatigueShareDb: null, energyAbove250: 0.7, duty: 0.5 }) }, { requiredScenes: Object.keys(base) });
    expect(withBreath.find((t) => t.id === "breath-12-siren-scan")).toBeUndefined();
    expect(withBreath.find((t) => t.id === "breath-12-pocket-share")).toBeUndefined();
    expect(withBreath.filter((t) => t.pass === false)).toEqual([]);
    // laptop/mono-fold losses gate on music/program scenes; ambience-only and music-alone report INFO
    expect(check({ ...base, calm: { ...base.calm, laptopLoss: 3, monoFoldLoss: 2 } }, "calm-laptop-loss")?.pass).toBeNull();
    expect(check({ ...base, calm: { ...base.calm, laptopLoss: 3, monoFoldLoss: 2 } }, "calm-mono-fold-loss")?.pass).toBeNull();
    expect(check({ ...base, "music-alone": { ...base["music-alone"], laptopLoss: 2 } }, "music-alone-laptop-loss")?.pass).toBeNull();
    expect(check({ ...base, "music-on": { ...base["music-on"], laptopLoss: 2 } }, "music-on-laptop-loss")?.pass).toBe(false);
    const fold = (loss: number, level: number, id: string) =>
      mixTargets({ "music-on": goodRow({ integrated: level, monoFoldLoss: loss }) }, { requiredScenes: [] }).find((t) => t.id === id)?.pass;
    expect(fold(3.5, -20, "music-on-mono-fold-loss")).toBe(true);
    expect(fold(3.501, -20, "music-on-mono-fold-loss")).toBe(false);
    expect(fold(3.5, -40 + 3.5, "music-on-mono-audible")).toBe(false);
    expect(fold(3.5, -39.99 + 3.5, "music-on-mono-audible")).toBe(true);
  });

  it("p4-garden rejects mono octaves, missing air, silent music and cloned garden/night ambience", () => {
    const scenes = baseScenes();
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

  it("requires storm-music and gates its music stem > −50 LUFS", () => {
    expect(STAGE_REQUIRED_SCENES["p4-garden"]).toContain("storm-music");
    const target = (stems: NonNullable<MixRow["stems"]> | null) => {
      const scenes = baseScenes();
      scenes["storm-music"] = { ...scenes["storm-music"], stems };
      return mixTargets(scenes, { requiredScenes: [] }).find((t) => t.id === "storm-music-stem-audible");
    };
    expect(target({ music: -28 })).toMatchObject({ value: -28, pass: true });
    expect(target({ music: -49.96 })?.pass).toBe(true);
    expect(target({ music: -50 })?.pass).toBe(false);
    expect(target({ music: -60 })).toMatchObject({ value: -60, pass: false });
    expect(target({ music: null })).toMatchObject({ value: null, pass: false });
    expect(target({})).toMatchObject({ value: null, pass: false });
    expect(target(null)).toMatchObject({ value: null, pass: false });
    const absent = baseScenes();
    delete absent["storm-music"];
    const missing = mixTargets(absent, { requiredScenes: ["storm-music"] });
    expect(missing.find((t) => t.id === "storm-music-missing")?.pass).toBe(false);
    expect(missing.find((t) => t.id === "storm-music-stem-audible")?.pass).toBe(false);
    expect(mixTargets(absent).find((t) => t.id === "storm-music-missing")?.pass).toBe(false);
    expect(mixTargets(baseScenes()).find((t) => t.id === "storm-music-missing")).toBeUndefined();
  });

  it("gates stem boundaries on raw unrounded values, rounding only the display value", () => {
    const withStem = (stemSnr: NonNullable<MixRow["stemSnr"]> | null) => {
      const scenes = baseScenes();
      scenes["music-on"] = { ...scenes["music-on"], stemSnr };
      return mixTargets(scenes, { requiredScenes: [] });
    };
    expect(withStem({ integratedDiff: 5, activeDiff: 3.96, activeShare: 0.8 }).find((t) => t.id === "music-ambience-active-lu"))
      .toMatchObject({ value: 4, pass: false });
    expect(withStem({ integratedDiff: 5, activeDiff: 5, activeShare: 0.6996 }).find((t) => t.id === "music-ambience-active-share"))
      .toMatchObject({ value: 0.7, pass: false });
    const exact = withStem({ integratedDiff: 5, activeDiff: 4, activeShare: 0.7 });
    expect(exact.find((t) => t.id === "music-ambience-active-lu")?.pass).toBe(true);
    expect(exact.find((t) => t.id === "music-ambience-active-share")?.pass).toBe(true);
  });

  it("gates storm-music sirenScan on ambienceSirenCount like music-on", () => {
    const withStorm = (over: Partial<MixRow>) => {
      const scenes = baseScenes();
      scenes["storm-music"] = { ...scenes["storm-music"], ...over };
      return mixTargets(scenes, { requiredScenes: [] });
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
      const scenes = baseScenes();
      scenes[name] = goodRow({ integrated: -33, sirenCount: 4, ambienceSirenCount: 0, stems: { music: -40 } });
      const clean = mixTargets(scenes, { requiredScenes: [] });
      expect(clean.find((t) => t.id === `${name}-siren-scan`), name).toMatchObject({ value: 0, pass: true });
      expect(clean.find((t) => t.id === `${name}-siren-master`), name).toMatchObject({ value: 4, pass: null });
      scenes[name] = { ...scenes[name], ambienceSirenCount: 1 };
      expect(mixTargets(scenes, { requiredScenes: [] }).find((t) => t.id === `${name}-siren-scan`)?.pass, name).toBe(false);
      scenes[name] = { ...scenes[name], ambienceSirenCount: null };
      expect(mixTargets(scenes, { requiredScenes: [] }).find((t) => t.id === `${name}-siren-scan`)?.pass, name).toBe(false);
    }
  });

  it("gates the honest unavailable veil against music-on", () => {
    const targetOf = (scenes: Record<string, MixRow>) =>
      mixTargets(scenes, { requiredScenes: [] }).find((t) => t.id === "unavailable-differs-from-calm");
    expect(targetOf(baseScenes())).toMatchObject({ value: 13, pass: true });

    const withSameLevel = baseScenes();
    withSameLevel.unavailable = goodRow({ integrated: -20, sirenCount: 3, ambienceSirenCount: 0, stems: { music: -35 } });
    withSameLevel["music-on"] = { ...withSameLevel["music-on"], stems: { music: -25 } };
    expect(targetOf(withSameLevel)?.pass).toBe(true);

    const withCentroid = baseScenes();
    withCentroid.unavailable = goodRow({ integrated: -20, centroid: 800, sirenCount: 3, ambienceSirenCount: 0, stems: { music: -25 } });
    withCentroid["music-on"] = { ...withCentroid["music-on"], centroid: 840, stems: { music: -25 } };
    expect(targetOf(withCentroid)?.pass).toBe(true);

    const identical = baseScenes();
    identical.unavailable = goodRow({ integrated: -20, centroid: 800, sirenCount: 3, ambienceSirenCount: 0, stems: { music: -25 } });
    identical["music-on"] = { ...identical["music-on"], integrated: -20, centroid: 800, stems: { music: -25 } };
    expect(targetOf(identical)).toMatchObject({ value: 0, pass: false });

    const missingUnavailable = baseScenes();
    delete missingUnavailable.unavailable;
    expect(targetOf(missingUnavailable)).toMatchObject({ value: null, pass: false });
    const missingMusic = baseScenes();
    delete missingMusic["music-on"];
    expect(targetOf(missingMusic)).toMatchObject({ value: null, pass: false });

    const nullLevel = baseScenes();
    nullLevel.unavailable = { ...nullLevel.unavailable!, integrated: null };
    expect(targetOf(nullLevel)).toMatchObject({ value: null, pass: false });
    const nanLevel = baseScenes();
    nanLevel.unavailable = { ...nanLevel.unavailable!, integrated: Number.NaN };
    expect(targetOf(nanLevel)).toMatchObject({ value: null, pass: false });
  });

  it("rejects ambience-only substitutions for unavailable, stale-kento and the ritual cues", () => {
    const target = (scenes: Record<string, MixRow>, id: string) =>
      mixTargets(scenes, { requiredScenes: [] }).find((t) => t.id === id);
    const base = baseScenes();
    expect(target(base, "unavailable-stem-audible")).toMatchObject({ value: -40, pass: true });
    expect(target(base, "stale-kento-stem-audible")).toBeUndefined();

    const calmSub = baseScenes();
    calmSub.unavailable = { ...calmSub.calm };
    expect(target(calmSub, "unavailable-stem-audible")?.pass).toBe(false);
    expect(target(calmSub, "unavailable-differs-from-calm")).toMatchObject({ value: null, pass: false });
    const calmNullStem = baseScenes();
    calmNullStem.unavailable = goodRow({ integrated: -33, sirenCount: 3, ambienceSirenCount: 0, stems: { music: null } });
    expect(target(calmNullStem, "unavailable-stem-audible")?.pass).toBe(false);
    expect(target(calmNullStem, "unavailable-differs-from-calm")).toMatchObject({ value: null, pass: false });

    const withStale = (stems: NonNullable<MixRow["stems"]> | null) => {
      const scenes = baseScenes();
      scenes["stale-kento"] = goodRow({ stems });
      return target(scenes, "stale-kento-stem-audible");
    };
    expect(withStale({ music: -40 })).toMatchObject({ value: -40, pass: true });
    expect(withStale({ music: -50 })?.pass).toBe(false);
    expect(withStale({ music: -60 })?.pass).toBe(false);
    expect(withStale({ music: null })?.pass).toBe(false);
    expect(withStale(null)?.pass).toBe(false);
    expect(target({ ...baseScenes(), "stale-kento": goodRow() }, "stale-kento-stem-audible")?.pass).toBe(false);

    const recoveryRow = (over: Partial<MixRow>) => ({ ...baseScenes(), "recovery-one-third": goodRow(over) });
    expect(target(recoveryRow({ oneThirdCount: 1 }), "recovery-one-third-cue")).toMatchObject({ value: 1, pass: true });
    expect(target(recoveryRow({ oneThirdCount: 0 }), "recovery-one-third-cue")).toMatchObject({ value: 0, pass: false });
    expect(target(recoveryRow({ oneThirdCount: null }), "recovery-one-third-cue")).toMatchObject({ value: null, pass: false });
    expect(target({ ...baseScenes(), "recovery-one-third": { ...base["music-on"] } }, "recovery-one-third-cue")).toMatchObject({ value: null, pass: false });
    expect(target(baseScenes(), "recovery-one-third-cue")).toBeUndefined();

    const lampRow = (over: Partial<MixRow>) => ({ ...baseScenes(), "lamp-wave": goodRow(over) });
    expect(target(lampRow({ lampNoteCount: 6 }), "lamp-wave-cues")).toMatchObject({ value: 6, pass: true });
    expect(target(lampRow({ lampNoteCount: 5 }), "lamp-wave-cues")).toMatchObject({ value: 5, pass: false });
    expect(target(lampRow({ lampNoteCount: null }), "lamp-wave-cues")).toMatchObject({ value: null, pass: false });
    expect(target({ ...baseScenes(), "lamp-wave": { ...base["music-on"] } }, "lamp-wave-cues")).toMatchObject({ value: null, pass: false });
    expect(target(baseScenes(), "lamp-wave-cues")).toBeUndefined();
  });

  it("passes the 12-scene p4-garden deploy-gate set with storm and no missing-scene FAILs", () => {
    expect(AUDIO_GATE_SCENES).toEqual([
      "calm", "music-on", "music-alone", "unavailable", "stale-kento", "recovery-one-third", "lamp-wave",
      "storm", "storm-music", "first10s-with-music", "stroll-garden", "night-summer",
    ]);
    const gateScenes: Record<string, MixRow> = {
      calm: goodRow({ integrated: -39, fatigueShareDb: -24, perceptual: { bandsDb: { "60-120": -12, "2k-4k": -23 } } }),
      storm: goodRow({ integrated: -31, fatigueShareDb: -25 }),
      "music-on": goodRow({
        integrated: -21, flatness: 0.01, sirenCount: 0, ambienceSirenCount: 0,
        stemSnr: { integratedDiff: 17, activeDiff: 17, activeShare: 1 }, stems: { music: -22, air: -27 },
        perceptual: { stereoBands: stereoBands(0.45), p90MinusP10: 6 },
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
    expect(targets.filter((t) => t.subset).map((t) => t.id)).toEqual([
      "breeze-over-calm", "warning-over-calm", "rough-over-calm", "storm-rough-over-calm", "storm-near-over-storm",
    ]);
    const late = mixTargets({
      ...gateScenes, calm: { ...gateScenes.calm, firstOnsetSec: 0.5 },
      "first10s-with-music": { ...gateScenes["first10s-with-music"], firstOnsetSec: 6.5 },
    }, { requiredScenes: AUDIO_GATE_SCENES });
    expect(late.find((t) => t.id === "arrival-onset")).toMatchObject({ value: 6.5, pass: false });
    expect(targets.find((t) => t.id === "storm-non-mute")?.pass).toBe(true);
  });
});

describe("music score simulator: strict laws (fast 2 × 4 h)", () => {
  it("runScoreSim({ fast: true }) gates every score law", () => {
    const report = runScoreSim({ fast: true });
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
    // fast mode replays the first seed only, and says how many replays the law rests on
    expect(report.invariants.find((inv) => inv.id === "deterministic")?.detail).toMatch(/^0\/1 seed replays differed/);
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
      replay: false,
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
    // no replays, no determinism claim (never a vacuous "0 seed replays differed" pass)
    expect(report.invariants.some((inv) => inv.id === "deterministic")).toBe(false);
    expect(report.pass).toBe(true);
  });
});

describe("offline mix gate: review renderer", () => {
  const miniReport = {
    label: "unit", stage: "p4-garden", date: "2026-01-01T00:00:00.000Z", pass: true, seed: 150, sampleRate: 48000,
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

  function stereoWav() {
    const frames = Math.round(0.05 * SR), wav = Buffer.alloc(44 + frames * 8);
    wav.write("RIFF", 0); wav.writeUInt32LE(36 + frames * 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(3, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(SR, 24); wav.writeUInt32LE(SR * 8, 28);
    wav.writeUInt16LE(8, 32); wav.writeUInt16LE(32, 34); wav.write("data", 36); wav.writeUInt32LE(frames * 8, 40);
    for (let i = 0; i < frames; i++) {
      const v = 0.2 * Math.sin((2 * Math.PI * 1000 * i) / SR);
      wav.writeFloatLE(v, 44 + i * 8); wav.writeFloatLE(v, 48 + i * 8);
    }
    return wav;
  }

  it("keeps a failed raw peak red even when its display rounds to −1 dBTP", () => {
    const targets = mixTargets({ calm: { integrated: -39, truePeak: -0.9996 } }, { requiredScenes: ["calm"] });
    const report = { pass: true, scenes: { calm: { truePeak: -1 } }, targets };
    expect(normalizeReport(report).pass).toBe(false);
    expect(renderMarkdown(report)).toContain("**Result:** FAIL");
    const png: Buffer = renderSummaryPng(report);
    const idat = png.indexOf("IDAT");
    const raw = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
    const pixel = (x: number, y: number) => {
      const i = y * (1 + 4 * png.readUInt32BE(16)) + 1 + 4 * x;
      return [...raw.subarray(i, i + 3)];
    };
    expect(pixel(18, 40)).toEqual([236, 86, 92]);
    expect(pixel(919, 37)).toEqual([246, 72, 76]);
  });

  it("rejects missing, malformed, unsupported and truncated WAV chunks", () => {
    const wav = stereoWav();
    expect(() => parseWav(wav.subarray(0, -1))).toThrow(/truncated/);
    wav.writeUInt16LE(16, 34);
    expect(() => parseWav(wav)).toThrow(/unsupported/);
    wav.writeUInt32LE(12, 16);
    expect(() => parseWav(wav)).toThrow(/fmt/);
    wav.writeUInt32LE(16, 16);
    wav.write("JUNK", 12);
    expect(() => parseWav(wav)).toThrow(/missing fmt/);
  });

  it("retains garden metrics and run options, displaying the gated ambience siren count", () => {
    const modes = { hybridMode: "hybrid", mute: ["needle"], allowNativeAir: true, allowNativeLimiter: true };
    const row = {
      sirenCount: 5, ambienceSirenCount: 0, limiterMode: "native", airMode: "native", hybridMode: "hybrid",
      stems: { music: -22 }, stemSnr: { activeDiff: 4 }, pocketShare: 0.1, fatigueShareDb: -25,
      oneThirdCount: 1, lampNoteCount: 6, phrases: [2.25],
    };
    const report = { ...modes, scenes: { example: row } };
    expect(normalizeReport(report)).toMatchObject(report);
    expect(renderMarkdown(report)).toMatch(/\| example .*\| 0 \|/);
  });

  it("renders four non-priority WAV panels and returns 1 after writing failed evidence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pv-report-"));
    try {
      const scenes = Object.fromEntries(["storm", "night", "breeze", "warning", "rough"].map((name) => [name, {}]));
      const input = join(dir, "report.json");
      await writeFile(input, JSON.stringify({ pass: false, scenes, wavDir: dir }));
      for (const name of Object.keys(scenes)) await writeFile(join(dir, `${name}.wav`), stereoWav());
      const result = spawnSync(process.execPath, ["scripts/audio/report-render.mjs", `--in=${input}`, "--out", dir], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toContain("4 WAV panels");
      expect((await readFile(join(dir, "spectrogram.png"))).readUInt32BE(20)).toBe(396 * 4);
      expect(await readFile(join(dir, "index.md"), "utf8")).toContain("FAIL");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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
    const wav = stereoWav();
    const spec = renderSpectrogramPng(miniReport, wav);
    expect(spec.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    const panels = ["music-on", "calm", "stroll-garden", "night-summer"].map((name) => ({ name, buffer: wav }));
    const multi = renderSpectrogramPng(miniReport, panels);
    expect(multi.readUInt32BE(20)).toBe(4 * spec.readUInt32BE(20));
    expect(renderSpectrogramPng(miniReport, panels.reverse()).equals(multi)).toBe(false);
  });
});

describe("mix-report command line", () => {
  it("parses value flags and bare switches", () => {
    expect(parseMixReportArgs(["--stage", "p4-garden", "--hybrid", "--wav", "out/wav", "--audit"])).toEqual({
      args: { stage: "p4-garden", hybrid: true, wav: "out/wav", audit: true }, error: null,
    });
  });

  it("accepts inline values but rejects typos, valued switches and missing arguments", () => {
    expect(parseMixReportArgs(["--scenes=storm", "--wav16=out/wav"]).args).toEqual({ scenes: "storm", wav16: "out/wav" });
    for (const argv of [["--hybird"], ["--hybrid", "true"], ["--hybrid=false"], ["--out"], ["--out", "--audit"],
      ["--stage="], ["--scenes", " , "], ["--scenes="], ["--scenes", "calm,"], ["unexpected"]]) {
      expect(parseMixReportArgs(argv).error, argv.join(" ")).toContain("Usage:");
    }
    for (const command of [["scripts/audio/report-render.mjs"], ["--import", "tsx", "scripts/audio/score-sim.mts"]]) {
      const result = spawnSync(process.execPath, [...command, "--typo"], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain("--typo");
    }
  });

  it("refuses the retired --procedural-only (alone or with --hybrid) instead of silently rendering hybrid", () => {
    for (const argv of [["--procedural-only=true"], ["--procedural-only"], ["--hybrid", "--procedural-only"], ["--stage", "p4-garden", "--hybrid", "--audit", "--procedural-only"]]) {
      expect(parseMixReportArgs(argv).error, argv.join(" ")).toMatch(/--procedural-only is retired/);
    }
  });
});
