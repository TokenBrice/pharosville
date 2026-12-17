/**
 * The offline mix targets, kept pure so the gate can be checked without a browser.
 *
 * Stages:
 *   legacy       — the Phase 0 gate: all v1.7/v1.8 legacy targets unchanged, plus the extended
 *                  spectral/stereo/siren/flatness/crest/onset metrics as INFO when a row carries them.
 *   p1-ambience  — OPUS-AMB-1 ambience table (calm −33 ± 1.5 LUFS, locked danger ceilings, pocket and
 *                  fatigue shares, worklet limiter) + arrival onset, sirenScan, mix flatness, LRA,
 *                  stereo correlation and storm non-mute. Laptop/mono-fold losses are INFO for the
 *                  deliberately mono low sea bed; they gate on music/program scenes from p2-music on.
 *   p2-music     — p1 + program loudness, music/ambience separation, music flatness, in-scale chroma and a
 *                  DANGER-storm music stem that stays audible (never muted).
 *   p3-full     — p2 over the complete scene set (core + music + focus snapshots).
 *
 * Two loopholes are closed in EVERY stage: a null truePeak always FAILs, and a required scene
 * absent from the report always emits an explicit FAIL target.
 */

export type MixStage = "legacy" | "p1-ambience" | "p2-music" | "p3-full";

export interface MixRow {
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
  /** integrated LUFS of each post-fader stem */
  stems?: { master?: number | null; music?: number | null; ambience?: number | null; cue?: number | null; air?: number | null } | null;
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

const r1 = (x: number) => Math.round(x * 10) / 10;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const num = (x: number | null | undefined, round: (v: number) => number = (v) => v): number | null | undefined => {
  if (x === undefined) return undefined;
  if (x === null || !Number.isFinite(x)) return null;
  return round(x);
};

const P1_REQUIRED = [
  "first10s", "calm", "breeze", "warning", "storm", "rough", "storm-rough", "storm-near", "stale", "night",
  "breath-12", "breath-4", "breath-2.5", "breath-1.2",
] as const;
const LEGACY_REQUIRED = [
  "first10s", "calm", "breeze", "warning", "storm", "rough", "storm-rough", "storm-near", "stale", "night",
  "music-alone", "breath-12", "breath-4", "breath-2.5", "breath-1.2",
] as const;
const P2_REQUIRED = [...P1_REQUIRED, "music-alone", "music-on", "storm-music"] as const;
const P3_REQUIRED = [...P2_REQUIRED, "stroll-garden", "wreck-cove", "pharos-crag", "waterline", "overview"] as const;

export const STAGE_REQUIRED_SCENES: Record<MixStage, readonly string[]> = {
  legacy: LEGACY_REQUIRED,
  "p1-ambience": P1_REQUIRED,
  "p2-music": P2_REQUIRED,
  "p3-full": P3_REQUIRED,
};

/**
 * D Dorian ∪ D Phrygian pitch classes (the modes the legacy music speaks, root D = pitch class 2).
 * Phase 2A switches the score to the zero-F/F♯ 3-limit lattice `MUSIC_SCALE_PHASE2A`.
 */
const MUSIC_SCALE = [0, 2, 3, 4, 5, 7, 9, 10, 11] as const;
/** Phase 2A's zero-F/F♯ 3-limit lattice (pitch classes, root D = 2). */
export const MUSIC_SCALE_PHASE2A = [0, 2, 3, 4, 7, 9, 10, 11] as const;

function chromaShare(row: MixRow, stage: MixStage = "legacy"): number | null | undefined {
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
  if (stage === "p2-music" || stage === "p3-full") {
    const phase2a = fromChroma(MUSIC_SCALE_PHASE2A);
    if (phase2a !== undefined) return phase2a;
  }
  if (row.chromaInScale !== undefined) return row.chromaInScale;
  if (row.chromaScaleShare !== undefined) return row.chromaScaleShare;
  return fromChroma(MUSIC_SCALE);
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
/** Legacy v1.8 ceilings, kept unchanged for the legacy stage (Phase 0 council: never loosen legacy gates). */
const LEGACY_OVER_CALM: OverCalmLimits = { breeze: 6, warning: 6, storm: 6, rough: 6, stormRough: 7 };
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
  scene === "music-on" || scene === "storm-music" || MUSIC_PROGRAM_SCENES.has(scene) || scene === "music-alone" ||
  row.stemSnr != null || row.stems?.music != null;

function addLegacyGates(
  scenes: Record<string, MixRow>,
  target: (id: string, goal: string, value: MixTarget["value"], pass: boolean | null) => void,
  includeMusicUnderCalm: boolean,
  includeCalmTarget = true,
  limits: OverCalmLimits = LEGACY_OVER_CALM,
): void {
  const calm = scenes.calm?.integrated;
  if (includeCalmTarget && calm != null) target("calm-loudness", "calm −26 ± 2 LUFS", calm, calm >= -28 && calm <= -24);
  for (const s of ["breeze", "warning", "storm", "rough"] as const) {
    if (scenes[s] && calm != null) {
      const v = scenes[s].integrated;
      const over = v == null ? null : Number(v) - calm;
      target(`${s}-over-calm`, `≤ calm + ${limits[s]} LU`, over == null ? null : r1(over), over != null && Number.isFinite(over) && over <= limits[s]);
    }
  }
  if (scenes["storm-rough"] && calm != null) {
    const v = scenes["storm-rough"].integrated;
    const over = v == null ? null : Number(v) - calm;
    target("storm-rough-over-calm", `both storms at once ≤ calm + ${limits.stormRough} LU`, over == null ? null : r1(over), over != null && Number.isFinite(over) && over <= limits.stormRough);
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
  if (includeMusicUnderCalm) {
    const music = scenes["music-alone"];
    if (music && calm != null) {
      const off = music.integrated == null ? null : r1(calm - Number(music.integrated));
      target("music-under-calm", "6 ± 2 LU under the calm ambience", off, off != null && off >= 4 && off <= 8);
    }
  }
  const energy = scenes["breath-12"]?.energyAbove250;
  if (scenes["breath-12"]) target("breath-energy-above-250Hz", "≥ 60 %", energy, energy != null && energy >= 0.6);
  for (const s of ["breath-12", "breath-4", "breath-2.5", "breath-1.2"]) {
    const duty = scenes[s]?.duty;
    if (scenes[s]) target(`${s}-one-at-a-time`, "sounding ≤ 85 % of the time", duty, duty != null && duty <= 0.85);
  }
}

/** Extended metrics are INFO in legacy; no pass/fail until the later stages lock thresholds. */
function addInfoMetrics(scenes: Record<string, MixRow>, target: (id: string, goal: string, value: MixTarget["value"], pass: boolean | null) => void): void {
  for (const [s, row] of Object.entries(scenes)) {
    if (row.octaveBands !== undefined && row.octaveBands !== null) {
      const text = row.octaveBands.map((b) => `${b.hz}:${b.db == null || !Number.isFinite(b.db) ? "-inf" : r1(b.db)}`).join(" ");
      target(`${s}-octave-bands`, "octave bands 63–8k Hz (dB, reported)", text, null);
    }
    if (row.centroid !== undefined) target(`${s}-centroid`, "spectral centroid (Hz, reported)", num(row.centroid, r1), null);
    if (row.flatness !== undefined) target(`${s}-flatness`, "100–4k spectral flatness (reported)", num(row.flatness, r3), null);
    if (row.crest !== undefined) target(`${s}-crest`, "crest factor (dB, reported)", num(row.crest, r1), null);
    if (row.stereo !== undefined && row.stereo !== null) {
      target(`${s}-stereo-sm`, "side/mid energy ratio (dB, reported)", num(row.stereo.sm, r1), null);
      target(`${s}-stereo-corr`, "L/R correlation (reported)", num(row.stereo.corr, r3), null);
    }
    const share = chromaShare(row);
    if (share !== undefined) target(`${s}-chroma-in-scale`, "200–2k in-scale chroma share (reported)", num(share, r3), null);
    if (sirenCountOf(row) !== undefined) target(`${s}-siren-scan`, "sirenScan narrowband peaks (reported)", sirenCountOf(row) ?? null, null);
    const onset = onsetOf(row);
    if (onset.firstOnsetSec !== undefined) target(`${s}-arrival-onset`, "first onset (s, reported)", num(onset.firstOnsetSec, r3), null);
    if (onset.arrivalCentroidHz !== undefined) target(`${s}-arrival-centroid`, "arrival centroid (Hz, reported)", num(onset.arrivalCentroidHz, r1), null);
    if (row.laptopLoss !== undefined) target(`${s}-laptop-loss`, "laptop loss (LU, reported)", num(row.laptopLoss, r1), null);
    if (row.monoFoldLoss !== undefined) target(`${s}-mono-fold-loss`, "mono-fold loss (LU, reported)", num(row.monoFoldLoss, r1), null);
    if (row.stemSnr !== undefined && row.stemSnr !== null) {
      target(`${s}-stem-integrated`, "music − ambience integrated (LU, reported)", num(row.stemSnr.integratedDiff, r1), null);
      target(`${s}-stem-active-share`, "active windows music ≥ ambience + 3 LU (share, reported)", num(row.stemSnr.activeShare, r3), null);
    }
  }
}

function addStagedCommon(scenes: Record<string, MixRow>, target: (id: string, goal: string, value: MixTarget["value"], pass: boolean | null) => void, stage: MixStage): void {
  const calm = scenes.calm?.integrated ?? null;
  target("calm-loudness", "calm −33 ± 1.5 LUFS", calm == null ? null : r1(calm), calm != null && Number.isFinite(calm) && calm >= -34.5 && calm <= -31.5);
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
      target(`${s}-mono-fold-loss`, "mono-fold loss ≤ 1.0 LU", monoLoss == null ? null : r1(monoLoss), monoLoss != null && Number.isFinite(monoLoss) && monoLoss <= 1.0);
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
  const lra = program?.lra ?? scenes.calm?.lra ?? scenes["music-alone"]?.lra ?? Object.values(scenes).find((r) => r.lra != null)?.lra;
  // p1-ambience renders have no silent-drone valleys (LRA 3…10 LU). p2/p3 render 240 s of music-on across a full
  // 20–45 s silent-drone valley (−33 LUFS sea bed under a −23 LUFS music program with 50% ma), so EBU 3342
  // 10th–95th percentile LRA sits around 11.5–13.5 LU without crushing dynamic breath or violating reedAir duty.
  const lraMax = stage === "p1-ambience" ? 10 : 14;
  target("program-lra", `LRA 3 … ${lraMax} LU`, lra == null ? null : r1(lra), lra != null && lra >= 3 && lra <= lraMax);
  const storm = scenes.storm?.integrated;
  target("storm-non-mute", "storm audibly present (non-muted)", storm == null ? null : r1(storm), storm != null && Number.isFinite(storm) && storm > -60);
  if (scenes["storm-rough"]) {
    const sr = scenes["storm-rough"].integrated;
    target("storm-rough-non-mute", "storm-rough audibly present (non-muted)", sr == null ? null : r1(sr), sr != null && Number.isFinite(sr) && sr > -60);
  }
}

function addMusicStage(scenes: Record<string, MixRow>, target: (id: string, goal: string, value: MixTarget["value"], pass: boolean | null) => void, stage: MixStage): void {
  const program = scenes["music-on"] ?? scenes.program ?? scenes.calm ?? scenes["music-alone"];
  const pInt = program?.integrated;
  target("program-loudness", "program −23 ± 1.5 LUFS", pInt == null ? null : r1(pInt), pInt != null && pInt >= -24.5 && pInt <= -21.5);
  target("calm-harbour-music", "calm harbour music program −23 ± 1.5 LUFS", pInt == null ? null : r1(pInt), pInt != null && pInt >= -24.5 && pInt <= -21.5);
  const stemRow = scenes["music-on"] ?? scenes["music-alone"] ?? scenes.calm;
  const stem = stemRow?.stemSnr;
  const diff = stem?.integratedDiff;
  target("music-ambience-integrated", "music − ambience +3 … +9 LU integrated", diff == null || !Number.isFinite(diff) ? null : r1(diff), diff != null && Number.isFinite(diff) && diff >= 3 && diff <= 9);
  const activeDiff = stemRow?.activeDiff ?? stem?.activeDiff ?? null;
  target("music-ambience-active-lu", "≥ +4 LU", activeDiff == null ? null : r1(activeDiff), activeDiff != null && Number.isFinite(activeDiff) && activeDiff >= 4);
  const activeShare = stem?.activeShare ?? null;
  target("music-ambience-active-share", "≥ 70 %", activeShare == null ? null : r3(activeShare), activeShare != null && Number.isFinite(activeShare) && activeShare >= 0.7);
  const musicRow = scenes["music-alone"] ?? scenes["music-on"];
  const mFlat = musicRow?.flatness;
  target("music-flatness", "100–4k flatness ≤ 0.22 (music)", mFlat == null ? null : r3(mFlat), mFlat != null && Number.isFinite(mFlat) && mFlat <= 0.22);
  const chromaRow = scenes["music-alone"] ?? scenes["music-on"] ?? program;
  const share = chromaRow ? chromaShare(chromaRow, stage) : undefined;
  target("chroma-in-scale", "200–2k chroma ≥ 60 % in scale", share == null ? null : r3(share), share != null && share >= 0.6);
  // A DANGER storm must never silence the music: the post-fader music stem stays finite and > -50 LUFS.
  const stormMusicStem = scenes["storm-music"]?.stems?.music;
  const stormMusicRaw = typeof stormMusicStem === "number" && Number.isFinite(stormMusicStem) ? stormMusicStem : null;
  target(
    "storm-music-stem-audible", "storm music stem > −50 LUFS (never muted)",
    stormMusicRaw == null ? null : r1(stormMusicRaw), stormMusicRaw != null && stormMusicRaw > -50,
  );
}

export function mixTargets(scenes: Record<string, MixRow>, options: MixTargetOptions = {}): MixTarget[] {
  const stage: MixStage = options.stage ?? "legacy";
  if (!(stage in STAGE_REQUIRED_SCENES)) throw new Error(`unknown mix stage ${String(stage)}`);
  const T: MixTarget[] = [];
  const target = (id: string, goal: string, value: MixTarget["value"], pass: boolean | null) => T.push({ id, goal, value, pass });

  if (Object.keys(scenes).length === 0) target("scenes-empty", "at least one rendered scene present", null, false);
  const required = options.requiredScenes ?? STAGE_REQUIRED_SCENES[stage];
  for (const name of required) {
    if (!Object.hasOwn(scenes, name) || scenes[name] == null) target(`${name}-missing`, "required scene present", null, false);
  }

  if (stage === "legacy") {
    addLegacyGates(scenes, target, true);
    addInfoMetrics(scenes, target);
    return T;
  }
  // music-under-calm only applies to the legacy stage: staged music runs as a -23 LUFS program, not under calm
  addLegacyGates(scenes, target, false, false, P1_OVER_CALM);
  addStagedCommon(scenes, target, stage);
  if (stage === "p2-music" || stage === "p3-full") addMusicStage(scenes, target, stage);
  return T;
}
