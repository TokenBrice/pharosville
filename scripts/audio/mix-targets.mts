/**
 * The offline mix targets, kept pure so the gate can be checked without a browser.
 *
 * Stages:
 *   p1-ambience  — OPUS-AMB-1 ambience table (calm −33 ± 1.5 LUFS, locked danger ceilings, pocket and
 *                  fatigue shares, worklet limiter) + arrival onset, sirenScan, mix flatness, LRA,
 *                  stereo correlation and storm non-mute. Laptop/mono-fold losses are INFO for the
 *                  deliberately mono low sea bed; they gate on music/program scenes from p2-music on.
 *   p2-music     — p1 + program loudness, music/ambience separation, music flatness, in-scale chroma and a
 *                  DANGER-storm music stem that stays audible (never muted).
 *   p3-full     — p2 over the complete scene set (core + music + focus snapshots + Phase 3 truth/ritual
 *                  scenes: unavailable, stale-kento, recovery-one-third, lamp-wave), plus the honest
 *                  unavailable veil differing from music-on. p3-full is the default stage.
 *   p4-garden   — full scenes plus arrival and summer diagnostics, with garden reference targets.
 *
 * Two loopholes are closed in EVERY stage: a null truePeak always FAILs, and a required scene
 * absent from the report always emits an explicit FAIL target.
 */

import type { PerceptualMetrics } from "./loudness.mjs";

export type MixStage = "p1-ambience" | "p2-music" | "p3-full" | "p4-garden";

export interface MixRow {
  perceptual?: Partial<PerceptualMetrics> | null;
  phrases?: readonly number[];
  integrated: number | null;
  truePeak: number | null;
  laptop?: number | null;
  laptopLoss?: number | null;
  monoFoldLoss?: number | null;
  lra?: number | null;
  energyAbove250?: number | null;
  duty?: number | null;
  nearClaps?: number | null;
  /** the loudest foghorn blast over the stale floor, LU (scenes that sound the horn) */
  hornOverFloor?: number | null;
  centroid?: number | null;
  flatness?: number | null;
  crest?: number | null;
  stereo?: { sm: number | null; corr: number | null } | null;
  corr?: number | null;
  chroma12?: readonly number[] | null;
  chromaInScale?: number | null;
  chromaScaleShare?: number | null;
  sirenCount?: number | null;
  /** narrowband sirenScan peaks on the ambience stem (music-only notes are excluded) */
  ambienceSirenCount?: number | null;
  sirenScan?: { count?: number | null } | null;
  firstOnsetSec?: number | null;
  arrivalCentroidHz?: number | null;
  onset?: { firstOnsetSec?: number | null; arrivalCentroidHz?: number | null } | null;
  octaveBands?: ReadonlyArray<{ hz: number; power?: number | null; db: number | null }> | null;
  stemSnr?: { integratedDiff: number | null; activeShare: number | null; activeDiff?: number | null } | null;
  activeDiff?: number | null;
  /** "worklet" when the offline render ran the lookahead limiter; "native" or null is a FAIL in staged gates */
  limiterMode?: string | null;
  /** "worklet" when the offline render ran the FDN reverb worklet; "native" or null is a FAIL in staged gates */
  airMode?: string | null;
  /** integrated LUFS of each post-fader stem */
  stems?: { master?: number | null; music?: number | null; ambience?: number | null; cue?: number | null; air?: number | null } | null;
  /** non-null handle admissions recorded by the recovery-one-third / lamp-wave ritual cues */
  oneThirdCount?: number | null;
  lampNoteCount?: number | null;
  /** 350–900 Hz share of the ambience stem's energy (0..1) */
  pocketShare?: number | null;
  /** 2.5–4.5 kHz share of the ambience stem's energy, dB re total */
  fatigueShareDb?: number | null;
  [key: string]: unknown;
}

export interface MixTargetOptions {
  stage?: MixStage;
  requiredScenes?: readonly string[];
}

export interface MixTarget {
  id: string;
  goal: string;
  value: number | string | null | undefined;
  pass: boolean | null;
}

type AddTarget = (id: string, goal: string, value: MixTarget["value"], pass: boolean | null) => void;
const finite = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
const r1 = (x: number) => Math.round(x * 10) / 10;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

const P1_REQUIRED = [
  "first10s", "calm", "breeze", "warning", "storm", "rough", "storm-rough", "storm-near", "stale", "night",
  "breath-12", "breath-4", "breath-2.5", "breath-1.2",
] as const;
const P2_REQUIRED = [...P1_REQUIRED, "music-alone", "music-on", "storm-music"] as const;
const P3_REQUIRED = [
  ...P2_REQUIRED, "stroll-garden", "wreck-cove", "pharos-crag", "waterline", "overview",
  "unavailable", "stale-kento", "recovery-one-third", "lamp-wave",
] as const;

export const STAGE_REQUIRED_SCENES: Record<MixStage, readonly string[]> = {
  "p1-ambience": P1_REQUIRED,
  "p2-music": P2_REQUIRED,
  "p3-full": P3_REQUIRED,
  "p4-garden": [...P3_REQUIRED, "first10s-with-music", "garden-summer", "night-summer"],
};

/** Phase 2A's zero-F/F♯ 3-limit lattice (pitch classes, root D = 2). */
export const MUSIC_SCALE_PHASE2A = [0, 2, 3, 4, 7, 9, 10, 11] as const;

function chromaShare(row: MixRow): number | null | undefined {
  const fromChroma = (scale: readonly number[]): number | null | undefined => {
    if (!Array.isArray(row.chroma12) || row.chroma12.length < 12) return undefined;
    let total = 0, inScale = 0;
    for (let i = 0; i < 12; i++) {
      const v = row.chroma12[i] ?? 0;
      if (!(v > 0)) continue;
      total += v;
      if (scale.includes(i)) inScale += v;
    }
    return total > 0 ? inScale / total : 0;
  };
  // Phase 2A's zero-F/F♯ lattice is the scale that matters once the music stage gates chroma
  const phase2a = fromChroma(MUSIC_SCALE_PHASE2A);
  if (phase2a !== undefined) return phase2a;
  if (row.chromaInScale !== undefined) return row.chromaInScale;
  if (row.chromaScaleShare !== undefined) return row.chromaScaleShare;
  return undefined;
}

function onsetOf(row: MixRow | undefined): { firstOnsetSec?: number | null; arrivalCentroidHz?: number | null } {
  if (!row) return {};
  const fromOnset = row.onset ?? undefined;
  const firstOnsetSec = row.firstOnsetSec !== undefined ? row.firstOnsetSec : fromOnset?.firstOnsetSec;
  const arrivalCentroidHz = row.arrivalCentroidHz !== undefined ? row.arrivalCentroidHz : fromOnset?.arrivalCentroidHz;
  return { ...(firstOnsetSec !== undefined ? { firstOnsetSec } : {}), ...(arrivalCentroidHz !== undefined ? { arrivalCentroidHz } : {}) };
}

function sirenCountOf(row: MixRow): number | null | undefined {
  return row.sirenCount !== undefined ? row.sirenCount : row.sirenScan?.count;
}

function stereoCorrOf(row: MixRow): number | null | undefined {
  return row.stereo?.corr !== undefined ? row.stereo.corr : row.corr;
}

function laptopLossOf(row: MixRow): number | null | undefined {
  if (row.laptopLoss !== undefined) return row.laptopLoss;
  if (row.integrated != null && row.laptop != null && Number.isFinite(row.integrated) && Number.isFinite(row.laptop)) return row.integrated - row.laptop;
  return undefined;
}

function programRow(scenes: Record<string, MixRow>, stage: MixStage): MixRow | undefined {
  if (stage === "p1-ambience") return scenes.calm ?? scenes.first10s ?? Object.values(scenes)[0];
  return scenes["music-on"] ?? scenes.program ?? scenes.calm ?? scenes["music-alone"] ?? Object.values(scenes)[0];
}

interface OverCalmLimits {
  breeze: number; warning: number; storm: number; rough: number; stormRough: number;
}
/** OPUS-AMB-1 locked table: calm −33 LUFS; breeze +4, warning +8, storm +9 (danger −24), rough +6, storm-rough +10. */
const P1_OVER_CALM: OverCalmLimits = { breeze: 4, warning: 8, storm: 9, rough: 6, stormRough: 10 };
/** Scenes that carry the music programme: laptop/mono-fold losses gate here once music ships (p2/p3). */
const MUSIC_PROGRAM_SCENES = new Set(["music-on", "calm-harbour-music", "program"]);
/** Sustained musical tones (music-only and the D–A beam breaths) are not sirens. */
const isSirenExempt = (scene: string): boolean => scene === "music-alone" || scene.startsWith("breath-");
/** Scenes that actually carry the ambience beds (the music-only and beam-breath scenes have a silent ambience). */
const hasAmbience = (scene: string): boolean => scene !== "music-alone" && !scene.startsWith("breath-");
/** Scenes carrying a music stem: their master siren scan also sees stationary musical notes. */
const hasMusicStem = (scene: string, row: MixRow): boolean =>
  scene === "first10s-with-music" || scene === "storm-music" || MUSIC_PROGRAM_SCENES.has(scene) || scene === "music-alone" ||
  scene === "unavailable" || scene === "stale-kento" || scene === "recovery-one-third" || scene === "lamp-wave" ||
  row.stemSnr != null || row.stems?.music != null;

function addCoreGates(
  scenes: Record<string, MixRow>,
  target: AddTarget,
): void {
  const calm = scenes.calm?.integrated;
  for (const s of ["breeze", "warning", "storm", "rough"] as const) {
    if (scenes[s] && calm != null) {
      const v = scenes[s].integrated;
      const over = v == null ? null : Number(v) - calm;
      target(`${s}-over-calm`, `≤ calm + ${P1_OVER_CALM[s]} LU`, over == null ? null : r1(over), over != null && Number.isFinite(over) && over <= P1_OVER_CALM[s]);
    }
  }
  if (scenes["storm-rough"] && calm != null) {
    const v = scenes["storm-rough"].integrated;
    const over = v == null ? null : Number(v) - calm;
    target("storm-rough-over-calm", `both storms at once ≤ calm + ${P1_OVER_CALM.stormRough} LU`, over == null ? null : r1(over), over != null && Number.isFinite(over) && over <= P1_OVER_CALM.stormRough);
  }
  const near = scenes["storm-near"]?.integrated, storm = scenes.storm?.integrated;
  if (near != null && storm != null) target("storm-near-over-storm", "LU over storm (reported)", r1(near - storm), null);
  if (scenes["storm-near"]) target("storm-near-clap", "one near clap scheduled", scenes["storm-near"].nearClaps, scenes["storm-near"].nearClaps === 1);
  if (scenes.stale) {
    const horn = scenes.stale.hornOverFloor;
    target("stale-horn-over-floor", "foghorn ≤ +8 LU over the stale floor", horn, horn != null && horn <= 8);
  }
  for (const [s, row] of Object.entries(scenes)) {
    // the null-peak loophole is closed in every stage: an unmeasured peak is a FAIL, never a skip
    target(`${s}-true-peak`, "≤ −1 dBTP", row.truePeak, row.truePeak != null && row.truePeak <= -1);
  }
  const energy = scenes["breath-12"]?.energyAbove250;
  if (scenes["breath-12"]) target("breath-energy-above-250Hz", "≥ 60 %", energy, energy != null && energy >= 0.6);
  for (const s of ["breath-12", "breath-4", "breath-2.5", "breath-1.2"]) {
    const duty = scenes[s]?.duty;
    if (scenes[s]) target(`${s}-one-at-a-time`, "sounding ≤ 85 % of the time", duty, duty != null && duty <= 0.85);
  }
}

function addStagedCommon(scenes: Record<string, MixRow>, target: AddTarget, stage: MixStage): void {
  const calm = scenes.calm?.integrated ?? null;
  if (stage === "p4-garden") {
    target("calm-loudness", "calm −39 ± 2.5 LUFS", calm == null ? null : r1(calm), calm != null && calm >= -41.5 && calm <= -36.5);
  } else target("calm-loudness", "calm −33 ± 1.5 LUFS", calm == null ? null : r1(calm), calm != null && Number.isFinite(calm) && calm >= -34.5 && calm <= -31.5);
  const onsetRow = [scenes.first10s, scenes.calm, ...Object.values(scenes)].find((r) => r && onsetOf(r).firstOnsetSec !== undefined);
  const onset = onsetOf(onsetRow).firstOnsetSec;
  target("arrival-onset", "arrival onset ≤ 4.0 s", onset == null ? null : r3(onset), onset != null && onset <= 4.0);
  for (const [s, row] of Object.entries(scenes)) {
    // stationary musical notes are expected in the music-only render, not sirens
    if (!isSirenExempt(s)) {
      if (hasMusicStem(s, row)) {
        // gate on the ambience stem so musical notes never fail while a real ambience whistle/howl always does
        const ambienceSirenCount = row.ambienceSirenCount !== undefined ? row.ambienceSirenCount : null;
        target(`${s}-siren-scan`, "ambience sirenScan = 0 narrowband peaks", ambienceSirenCount ?? null, ambienceSirenCount === 0);
        target(`${s}-siren-master`, "master sirenScan (reported; music notes exempt)", sirenCountOf(row) ?? null, null);
      } else {
        const sirenCount = sirenCountOf(row);
        target(`${s}-siren-scan`, "sirenScan = 0 narrowband peaks", sirenCount ?? null, sirenCount === 0);
      }
    }
    const limiterMode = row.limiterMode;
    target(`${s}-limiter-mode`, 'limiterMode === "worklet"', limiterMode ?? null, limiterMode === "worklet");
    const airMode = row.airMode;
    target(`${s}-air-mode`, 'airMode === "worklet"', airMode ?? null, airMode === "worklet");
    const flat = row.flatness;
    target(`${s}-flatness-mix`, "100–4k flatness ≤ 0.40 (mix)", flat == null ? null : r3(flat), flat != null && Number.isFinite(flat) && flat <= 0.40);
    const laptopLoss = laptopLossOf(row);
    const monoLoss = row.monoFoldLoss;
    if (stage === "p1-ambience" || !MUSIC_PROGRAM_SCENES.has(s)) {
      // ambience-only beds are deliberately mono below 180 Hz and naturally lose > 1.5 LU on a 200 Hz laptop HPF
      target(`${s}-laptop-loss`, "laptop loss (LU, reported)", laptopLoss == null ? null : r1(laptopLoss), null);
      target(`${s}-mono-fold-loss`, "mono-fold loss (LU, reported)", monoLoss == null ? null : r1(monoLoss), null);
    } else {
      target(`${s}-laptop-loss`, "laptop loss ≤ 1.5 LU", laptopLoss == null ? null : r1(laptopLoss), laptopLoss != null && Number.isFinite(laptopLoss) && laptopLoss <= 1.5);
      const maxFold = stage === "p4-garden" ? 3.5 : 1;
      target(`${s}-mono-fold-loss`, `mono-fold loss ≤ ${maxFold.toFixed(1)} LU`, monoLoss == null ? null : r1(monoLoss), monoLoss != null && Number.isFinite(monoLoss) && monoLoss <= maxFold);
      if (stage === "p3-full" || stage === "p4-garden") {
        // monoFoldLoss is the raw difference between stereo and dual-mono integrated LUFS.
        const mono = row.integrated != null && monoLoss != null ? row.integrated - monoLoss : null;
        target(`${s}-mono-audible`, "dual mono > −40 LUFS", mono == null ? null : r1(mono), mono != null && Number.isFinite(mono) && mono > -40);
      }
    }
    const corr = stereoCorrOf(row) ?? null;
    target(`${s}-stereo-corr`, "stereo correlation ≥ +0.2", corr == null ? null : r3(corr), corr != null && corr >= 0.2);
    if (hasAmbience(s)) {
      const pocket = row.pocketShare;
      const ok = pocket != null && Number.isFinite(pocket) && pocket <= 0.15;
      const value = pocket == null || !Number.isFinite(pocket) ? null : r3(pocket);
      target(`${s}-pocket-share`, "350–900 Hz ambience energy share ≤ 0.15", value, ok);
    }
  }
  if (scenes.calm && scenes.storm) {
    const calmFatigue = scenes.calm.fatigueShareDb, stormFatigue = scenes.storm.fatigueShareDb;
    // compare the raw unrounded delta; only the displayed value is rounded
    const delta = calmFatigue != null && stormFatigue != null && Number.isFinite(calmFatigue) && Number.isFinite(stormFatigue)
      ? stormFatigue - calmFatigue
      : null;
    target("fatigue-storm-delta", "storm 2.5–4.5 kHz share ≤ calm + 3 dB", delta == null ? null : r1(delta), delta != null && Number.isFinite(delta) && delta <= 3);
  }
  const program = programRow(scenes, stage);
  const lra = stage === "p4-garden" ? scenes["music-on"]?.lra
    : program?.lra ?? scenes.calm?.lra ?? scenes["music-alone"]?.lra ?? Object.values(scenes).find((r) => r.lra != null)?.lra;
  // The proposed 17 LU LRA and +13 LU stem separation waiver was rejected.
  const lraMax = stage === "p2-music" || stage === "p3-full" ? 14 : 10;
  target("program-lra", `LRA 3 … ${lraMax} LU`, lra == null ? null : r1(lra), lra != null && lra >= 3 && lra <= lraMax);
  const storm = scenes.storm?.integrated;
  target("storm-non-mute", "storm audibly present (non-muted)", storm == null ? null : r1(storm), storm != null && Number.isFinite(storm) && storm > -60);
  if (scenes["storm-rough"]) {
    const sr = scenes["storm-rough"].integrated;
    target("storm-rough-non-mute", "storm-rough audibly present (non-muted)", sr == null ? null : r1(sr), sr != null && Number.isFinite(sr) && sr > -60);
  }
}

function addMusicStage(scenes: Record<string, MixRow>, target: AddTarget): void {
  const program = scenes["music-on"] ?? scenes.program ?? scenes.calm ?? scenes["music-alone"];
  const pInt = program?.integrated;
  target("program-loudness", "program −23 ± 1.5 LUFS", pInt == null ? null : r1(pInt), pInt != null && pInt >= -24.5 && pInt <= -21.5);
  target("calm-harbour-music", "calm harbour music program −23 ± 1.5 LUFS", pInt == null ? null : r1(pInt), pInt != null && pInt >= -24.5 && pInt <= -21.5);
  const stemRow = scenes["music-on"] ?? scenes["music-alone"] ?? scenes.calm;
  const diff = stemRow?.stemSnr?.integratedDiff;
  target("music-ambience-integrated", "music − ambience +3 … +9 LU integrated", diff == null || !Number.isFinite(diff) ? null : r1(diff), diff != null && Number.isFinite(diff) && diff >= 3 && diff <= 9);
  const chromaRow = scenes["music-alone"] ?? scenes["music-on"] ?? program;
  const share = chromaRow ? chromaShare(chromaRow) : undefined;
  target("chroma-in-scale", "200–2k chroma ≥ 60 % in scale", share == null ? null : r3(share), share != null && share >= 0.6);
}

function addMusicCommon(scenes: Record<string, MixRow>, target: AddTarget): void {
  const stemRow = scenes["music-on"] ?? scenes["music-alone"] ?? scenes.calm;
  const stem = stemRow?.stemSnr;
  const activeDiff = stemRow?.activeDiff ?? stem?.activeDiff ?? null;
  target("music-ambience-active-lu", "active Layer B ≥ +4 LU", activeDiff == null ? null : r1(activeDiff), activeDiff != null && Number.isFinite(activeDiff) && activeDiff >= 4);
  const activeShare = stem?.activeShare ?? null;
  target("music-ambience-active-share", "≥ 70 % of active Layer B windows ≥ ambience + 3 LU", activeShare == null ? null : r3(activeShare), activeShare != null && Number.isFinite(activeShare) && activeShare >= 0.7);
  const musicRow = scenes["music-alone"] ?? scenes["music-on"];
  const mFlat = musicRow?.flatness;
  target("music-flatness", "100–4k flatness ≤ 0.22 (music)", mFlat == null ? null : r3(mFlat), mFlat != null && Number.isFinite(mFlat) && mFlat <= 0.22);
  // A DANGER storm must never silence the music: the post-fader music stem stays finite and > -50 LUFS.
  const stormMusicStem = scenes["storm-music"]?.stems?.music;
  const stormMusicRaw = typeof stormMusicStem === "number" && Number.isFinite(stormMusicStem) ? stormMusicStem : null;
  target(
    "storm-music-stem-audible", "storm music stem > −50 LUFS (never muted)",
    stormMusicRaw == null ? null : r1(stormMusicRaw), stormMusicRaw != null && stormMusicRaw > -50,
  );
}

/** Phase 3C: the honest unavailable veil must be audibly different from the current-data music programme. */
function addP3FullGates(
  scenes: Record<string, MixRow>,
  target: AddTarget,
): void {
  const u = scenes.unavailable, m = scenes["music-on"], sk = scenes["stale-kento"];
  const audible = (v: number | null | undefined): v is number => finite(v) && v > -50;
  const stemValue = (v: number | null | undefined) => (finite(v) ? r1(v) : null);
  if (u) {
    target(
      "unavailable-stem-audible", "unavailable music stem > −50 LUFS (honest veil never mutes music)",
      stemValue(u.stems?.music), audible(u.stems?.music),
    );
  }
  if (sk) {
    target(
      "stale-kento-stem-audible", "stale-kento music stem > −50 LUFS (kento never mutes music)",
      stemValue(sk.stems?.music), audible(sk.stems?.music),
    );
  }
  const uInt = u && finite(u.integrated) ? u.integrated : null;
  const mInt = m && finite(m.integrated) ? m.integrated : null;
  const uMusic = u?.stems?.music, mMusic = m?.stems?.music;
  if (uInt == null || mInt == null || !audible(uMusic) || !audible(mMusic)) {
    target("unavailable-differs-from-calm", "unavailable veil differs from music-on (≥1.5 LU or ≥25 Hz centroid)", null, false);
  } else {
    const integratedDiff = Math.abs(uInt - mInt);
    const stemDiff = Math.abs(uMusic - mMusic);
    const uCentroid = u?.centroid, mCentroid = m?.centroid;
    const centroidDiff = finite(uCentroid) && finite(mCentroid) ? Math.abs(uCentroid - mCentroid) : null;
    const pass = integratedDiff >= 1.5 || stemDiff >= 1.5 || (centroidDiff != null && centroidDiff >= 25);
    target("unavailable-differs-from-calm", "unavailable veil differs from music-on (≥1.5 LU or ≥25 Hz centroid)", r1(integratedDiff), pass);
  }
  const recovery = scenes["recovery-one-third"];
  if (recovery) {
    const count = recovery.oneThirdCount;
    target("recovery-one-third-cue", "One Third cue admitted (oneThirdCount === 1)", finite(count) ? count : null, count === 1);
  }
  const lamp = scenes["lamp-wave"];
  if (lamp) {
    const count = lamp.lampNoteCount;
    target("lamp-wave-cues", "six lamp arrival notes admitted (lampNoteCount === 6)", finite(count) ? count : null, count === 6);
  }
}

function addGardenGates(scenes: Record<string, MixRow>, target: AddTarget): void {
  const on = scenes["music-on"], alone = scenes["music-alone"], arrival = scenes["first10s-with-music"];
  const mix = on?.perceptual, music = alone?.perceptual, calm = scenes.calm;
  const check = (id: string, goal: string, value: number | null | undefined, pass: (v: number) => boolean) =>
    target(id, goal, finite(value) ? value : null, finite(value) && pass(value));
  const between = (lo: number, hi: number) => (v: number) => v >= lo && v <= hi;
  check("program-loudness", "program −20 ± 1.5 LUFS", on?.integrated, between(-21.5, -18.5));
  check("music-alone-audible", "music-alone > −50 LUFS", alone?.integrated, (v) => v > -50);
  check("music-alone-lra", "music-alone LRA 3 … 12 LU", alone?.lra, between(3, 12));
  check("music-on-rms-range", "400 ms RMS p90 − p10 3 … 12 dB", mix?.p90MinusP10, between(3, 12));
  check("music-alone-quiet-share", "≤ 5 % of frames below p90 − 20 dB", music?.fracBelowP90_20, between(0, 0.05));
  check("music-alone-attack", "p99 attack rise ≤ 3.2 dB", music?.attackRiseP99Db, between(0, 3.2));
  check("music-on-corr-20-120", "20–120 Hz correlation ≥ 0.55", mix?.stereoBands?.["20-120"]?.corr, between(0.55, 1));
  for (const band of ["250-500", "500-1k", "1k-2k", "2k-4k"]) {
    check(`music-on-corr-${band}`, `${band} Hz correlation −0.15 … 0.65`, mix?.stereoBands?.[band]?.corr, between(-0.15, 0.65));
  }
  const air = on?.stems?.air, dry = on?.stems?.music;
  check("music-on-air-minus-music", "air − music −14 … −4 LU", finite(air) && finite(dry) ? air - dry : null, between(-14, -4));
  check("music-alone-60-120", "60–120 Hz −18 … −6 dB", music?.bandsDb?.["60-120"], between(-18, -6));
  check("music-alone-120-250", "120–250 Hz −15 … −5 dB", music?.bandsDb?.["120-250"], between(-15, -5));
  check("music-alone-active-flatness", "active flatness 0.0005 … 0.03", music?.activeFlatness, between(0.0005, 0.03));
  check("calm-2k-4k", "2–4 kHz ≤ −22 dB", calm?.perceptual?.bandsDb?.["2k-4k"], (v) => v <= -22);
  check("arrival-music-audible", "arrival music stem > −50 LUFS", arrival?.stems?.music, (v) => v > -50);
  check("arrival-first-phrase", "first music phrase by 3.5 s", arrival?.phrases?.[0], between(0, 3.5));

  for (const name of ["stroll-garden", "night-summer"]) {
    const other = scenes[name];
    const delta = finite(calm?.integrated) && finite(other?.integrated) ? Math.abs(calm.integrated - other.integrated) : null;
    const bands: Record<string, number | null> = calm?.perceptual?.bandsDb ?? {};
    const changed = Object.entries(bands).filter(([band, db]) => {
      if (band === "16k-20k") return false;
      const value = other?.perceptual?.bandsDb?.[band];
      return finite(db) && finite(value) && Math.max(db, value) > -45 && Math.abs(db - value) >= 3;
    }).length;
    target(`${name}-differs-from-calm`, "≥ 2 bands differ by ≥ 3 dB or loudness differs by ≥ 2.5 LU",
      delta == null ? null : `${changed} bands, ${r1(delta)} LU`, delta != null && (changed >= 2 || delta >= 2.5));
  }
}

export function mixTargets(scenes: Record<string, MixRow>, options: MixTargetOptions = {}): MixTarget[] {
  const stage: MixStage = options.stage ?? "p3-full";
  if (!Object.hasOwn(STAGE_REQUIRED_SCENES, stage)) throw new Error(`unknown mix stage ${String(stage)}`);
  const T: MixTarget[] = [];
  const target = (id: string, goal: string, value: MixTarget["value"], pass: boolean | null) => T.push({ id, goal, value, pass });

  if (Object.keys(scenes).length === 0) target("scenes-empty", "at least one rendered scene present", null, false);
  const required = options.requiredScenes ?? STAGE_REQUIRED_SCENES[stage];
  for (const name of required) {
    if (!Object.hasOwn(scenes, name) || scenes[name] == null) target(`${name}-missing`, "required scene present", null, false);
  }

  addCoreGates(scenes, target);
  addStagedCommon(scenes, target, stage);
  // The garden references replace the old programme level, integrated separation and fixed-scale chroma.
  if (stage === "p2-music" || stage === "p3-full") addMusicStage(scenes, target);
  if (stage !== "p1-ambience") addMusicCommon(scenes, target);
  if (stage === "p3-full" || stage === "p4-garden") addP3FullGates(scenes, target);
  if (stage === "p4-garden") addGardenGates(scenes, target);
  return T;
}
