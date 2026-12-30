/**
 * The "By ear" sentences: one source for the sound menu, the Ledger and the panel details.
 * Dependency-free so the overlay can import it without loading the audio runtime.
 */
export const SOUND_SURF = "Surf follows sea state: the share of supply off peg, easing to stillness when unavailable.";
export const SOUND_WEATHER = "Wind, rain, thunder and musical weight follow early-warning stress; storms soften and deepen the score instead of silencing it. A rising glass-bronze bloom marks stress easing, not depeg resolution.";
export const SOUND_FOG = "The sea veil, foghorn and a gentle single-pipe beating drift mean stale or unavailable data.";
export const SOUND_PHAROS = "The Pharos breath and lantern fire follow the beam’s reach and fall silent when its reading is unavailable or stale; calm bands only let phrase endings align with a passing sweep, never its tempo.";
export const SOUND_FLOW = "Mint and Burn ripples follow their displayed activity and stop when banked.";
export const SOUND_SELECT = "Selecting a vessel adds a soft buzz overtone only when an active depeg is shown with a current peg reading; hover brushes are unpitched and decorative.";
export const SOUND_COVE = "A distant temple bell marks a coin newly towed to Wreck Cove (at most once an hour, never for storm warnings); a soft high bell marks a wreck’s anniversary.";
export const SOUND_DECORATIVE = "Garden water, songbirds, crickets, passing ships, lamp waves, harbour ceremonies and the diurnal, seasonal score are decorative.";
export const BY_EAR = [SOUND_SURF, SOUND_WEATHER, SOUND_FOG, SOUND_PHAROS, SOUND_FLOW, SOUND_SELECT, SOUND_COVE, SOUND_DECORATIVE].join(" ");

/** Every data-coupled cue: the one id set the live statuses, the mode gate, the auditions and the sound menu share. */
export type CueId =
  | "surf" | "shoals" | "wind" | "rain" | "thunder" | "storm-weight" | "recovery-one-third" | "stale-veil" | "foghorn"
  | "kento" | "pharos-breath" | "pharos-fire" | "pharos-cadence" | "mint" | "burn" | "ship-depeg-sawari" | "cove-death"
  | "cove-anniversary";
/** A cue in the live By ear field guide: sounding, resting (calm data), silent (stale or missing) or muted (mode, volume). */
export type CueStatus = "sounding" | "quiet-calm" | "silent-stale" | "silent-unavailable" | "muted";
export interface ActiveCue { readonly status: CueStatus; readonly ageSec: number | null }
export type ActiveCues = Readonly<Partial<Record<CueId, ActiveCue>>>;

/** Every data-coupled cue id mapped to the By ear clause that explains it. */
export const DATA_CUE_CLAUSES: Readonly<Record<CueId, string>> = {
  surf: SOUND_SURF,
  shoals: SOUND_SURF,
  wind: SOUND_WEATHER,
  rain: SOUND_WEATHER,
  thunder: SOUND_WEATHER,
  "storm-weight": SOUND_WEATHER,
  "recovery-one-third": SOUND_WEATHER,
  "stale-veil": SOUND_FOG,
  foghorn: SOUND_FOG,
  kento: SOUND_FOG,
  "pharos-breath": SOUND_PHAROS,
  "pharos-fire": SOUND_PHAROS,
  "pharos-cadence": SOUND_PHAROS,
  mint: SOUND_FLOW,
  burn: SOUND_FLOW,
  "ship-depeg-sawari": SOUND_SELECT,
  "cove-death": SOUND_COVE,
  "cove-anniversary": SOUND_COVE,
};
