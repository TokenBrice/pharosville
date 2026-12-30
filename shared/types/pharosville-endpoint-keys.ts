export const PHAROSVILLE_API_ENDPOINT_KEYS = [
  "stablecoins",
  "chains",
  "stability",
  "pegSummary",
  "stress",
  "safetyGrades",
  "mintBurn",
] as const;

/** At most this many PSI contributors cross the wire (largest |factor| first). */
export const PSI_CONTRIBUTORS_MAX = 8;
/** Stress rows below this band carry only score + band; WATCH and worse also carry sub-signals and amplifiers. */
export const STRESS_DETAIL_BANDS = ["WATCH", "ALERT", "WARNING", "DANGER"] as const;

export type PharosVilleApiEndpointKey = (typeof PHAROSVILLE_API_ENDPOINT_KEYS)[number];
