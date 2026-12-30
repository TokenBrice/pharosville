/**
 * The harbour mix's single source of truth: every level, limit and duck preset the engine uses lives here so
 * the graph, the voice pool and the offline mix report can never disagree about a number.
 *
 * Levels are in dB unless a name says otherwise; `dbToGain`/`gainToDb` are the only conversions.
 */

/** Hard ceiling on simultaneously sounding voices, across every lane. */
export const VOICE_CAP = 32;
/**
 * Per-lane voice budgets; they sum to VOICE_CAP. The one source of truth (the ambience's HARBOUR_VOICE_LANES is this
 * object). Ceremonial cues may borrow idle music/world capacity; the world may borrow idle music seats, which the
 * music reclaims when it needs them.
 */
export const VOICE_LANES = { music: 20, world: 5, ui: 2, ceremonial: 5 } as const;
export type VoiceLane = keyof typeof VOICE_LANES;

/** Total decoded/synthesised PCM the engine may hold (Air IRs + noise pool + clips + music). */
export const PCM_BUDGET_BYTES = 12 * 1024 * 1024;
/** The music's whole share of PCM_BUDGET_BYTES (silk + struck banks + shared pink + hybrid samples), whole bytes. */
export const MUSIC_PCM_BUDGET_BYTES = 2_202_000;
/** One lazy mono UI grain per context, 40 ms at 16 kHz. */
export const UI_GRAIN_BYTES = 640 * 4;

export const VOLUME_MAX_STEP = 10;
export const VOLUME_DEFAULT_STEP = 10;
export const VOLUME_DB_PER_STEP = 3.6;

/** The engine's one unit clamp: a non-number (NaN) rests at 0. */
export const clamp01 = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0);

export const dbToGain = (db: number): number => 10 ** (db / 20);
export const gainToDb = (g: number): number => (g <= 0 ? -Infinity : 20 * Math.log10(g));

/** User volume: step 10 is unity, each step below is -3.6 dB, step 0 is silence. */
export function volumeGain(step: number): number {
  if (!(step > 0)) return 0;
  return 10 ** (((Math.min(step, VOLUME_MAX_STEP) - VOLUME_MAX_STEP) * VOLUME_DB_PER_STEP) / 20);
}

export type BalanceMode = "music" | "balanced" | "sea";
export const BALANCE: Readonly<Record<BalanceMode, { readonly musicDb: number; readonly ambienceDb: number }>> = {
  music: { musicDb: 2.5, ambienceDb: -3.5 },
  balanced: { musicDb: 0, ambienceDb: 0 },
  sea: { musicDb: -3.5, ambienceDb: 2.0 },
};

export type OutputMode = "speakers" | "headphones" | "mono";

/** Harbour Air (shared reverb) return level. */
export const AIR_RETURN_GAIN = 0.55;
/** Default post-fader sends into the Air, per bus (the UI/foley bus is always dry). */
export const AIR_SENDS = { music: 0.65, ambience: 0.14, cue: 0.4 } as const;

export type MusicLayerName = "pad" | "lead" | "accomp" | "bass";
export const MUSIC_LAYER_SENDS: Readonly<Record<MusicLayerName, { readonly dry: number; readonly wet: number }>> = {
  pad: { dry: 0.68, wet: 0.52 },
  lead: { dry: 0.74, wet: 0.62 },
  accomp: { dry: 0.84, wet: 0.36 },
  bass: { dry: 0.90, wet: 0.04 },
};

/** The ambience "pocket": a gentle dip where the music's fundamentals live, deeper while a phrase sounds. */
export const POCKET_HZ = 561;
export const POCKET_Q = 1.02;
export const POCKET_IDLE_DB = -4;
export const POCKET_PHRASE_DB = -7;
/** Listening-fatigue notch in the presence region. */
export const FATIGUE_HZ = 3350;
export const FATIGUE_Q = 1.68;
export const FATIGUE_DB = -3;

/** From this fog the haze swallows the furnace: stale data veils the harbour and the foghorn may speak. */
export const STALE_FOG = 0.35;
/** Silence between the anniversary's motif and its chime (s): the *ma*. */
export const ANNIVERSARY_MA_SEC = 9;

/** Snow hushes the ambience: high shelf of SNOW_SHELF_DB × renderedSnow. */
export const SNOW_SHELF_HZ = 2500;
export const SNOW_SHELF_DB = -11;

export interface DuckPreset {
  readonly musicDb: number;
  readonly ambienceDb: number;
  readonly attack: number;
  readonly release: number;
}
export type DuckKind = "nearThunder" | "bonsho" | "foghorn";
export const DUCK_TABLE: Readonly<Record<DuckKind, DuckPreset>> = {
  nearThunder: { musicDb: -6, ambienceDb: -4, attack: 0.06, release: 1.8 },
  bonsho: { musicDb: -4, ambienceDb: -3, attack: 0.12, release: 6 },
  foghorn: { musicDb: -3, ambienceDb: -3, attack: 0.25, release: 1.5 },
};
