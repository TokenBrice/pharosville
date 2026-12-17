/**
 * PharosVille 2.0 — Canonical Woodblock Palette & Semantic Signal Firewall.
 *
 * Organizing rule: "Alexandria is the noun, the garden is the grammar, the woodblock is the press."
 * Rule of One Scarlet: sRGB hue 350°–30° at HSL saturation >= 55% is strictly reserved for
 * analytical market alarms (DEWS warnings, Shoals distress, UI --down). No decorative material,
 * lacquer, foliage, or ordinary sail field may enter this band.
 */

export const ALARM_SCARLET_BAND = {
  /** Circular hue interval in degrees [350..360) U [0..30]. */
  minHueDeg: 350,
  maxHueDeg: 30,
  /** Minimum HSL saturation [0..1] and RGB chroma [0..1] for vivid alarm scarlet (excludes pale pastel tints). */
  minSaturation: 0.55,
  minChroma: 0.30,
  maxLightness: 0.68,
  /** Canonical One Scarlet hex shared across 3D signals and UI (--down / DEWS WARNING). */
  canonicalHex: "#c93328",
  distressFlagHex: "#d93226",
} as const;

/** Shared print-press ink, paper, and decorative ochre tokens (all outside ALARM_SCARLET_BAND). */
export const WOODBLOCK_TOKENS = {
  /** Deep Prussian-sumi ink keyline (world outlines & UI text press). */
  inkKeyline: "#092032",
  inkAtlas: "#103435",
  uiInkDay: "#1d2a36",
  /** Warm washi paper & gold-parchment rim highlight. */
  paperDay: "#f4ecda",
  paperRim: "#ffe7ab",
  paperNight: "#141c2a",
  /** Bengara red ochre: historically Egyptian & Japanese; sat ~44%, safely outside One Scarlet. */
  bengaraOchre: "#8c4a36",
  bengaraOchreLit: "#a65e46",
  bengaraOchreNight: "#5e3129",
  /** Rayless graded apricot sun disc (never red, never ray-burst). */
  sunDiscCore: "#f7dcb0",
  sunDiscEdge: "#f0b78a",
  /** Architectural mineral constants. */
  limestoneLit: "#f4e6c4",
  limestoneShade: "#9c8d74",
  slateRoofRidge: "#436463",
  slateRoofDeep: "#173c47",
  cedarTimber: "#7d5139",
  plasterWarm: "#ebd0a0",
  /** Mediterranean × Niwaki flora (no sakura clichés, no alarm-red crimson maples). */
  pineDark: "#0c3035",
  pineMid: "#1c5146",
  pineLit: "#498859",
  almondBlossomShade: "#c49488",
  almondBlossomLit: "#f5dcd0",
  autumnOchreDark: "#855b30",
  autumnOchreLit: "#c79046",
  nileLotusBlue: "#5f89a6",
  /** Sea & analytical Shoals shelf. */
  seaDeepDay: "#0c4663",
  seaJadeDay: "#218591",
  seaDeepNight: "#030c25",
  seaMidNight: "#143e61",
  shoalsReefTurquoise: "#8ce8d8",
  shoalsReefIvory: "#d9f7ee",
  /** Dusk broken-gold reflection bars on the sea (their pale crest is paperRim). */
  seaDuskGold: "#f4c278",
  staleFogDay: "#8d99a0",
  staleFogNight: "#253240",
} as const;

/**
 * Peg-family 6-pigment cloth book (honest data-driven hierarchy: ~85% USD becomes serene kinari
 * parchment linen while 10 bespoke Titans supply jewel accents without pastel confetti).
 */
export const PEG_CLOTH_PALETTE = {
  usd: "#f4e8ca",       // Kinari undyed parchment linen
  eur: "#264863",       // Deep Prussian indigo
  gold: "#b59a55",      // Low-chroma bullion ochre
  fiat: "#5c8d82",      // Mineral celadon
  other: "#5a6870",     // Sumi slate grey
  reserve: "#d8cdb8",   // Folded bonded hemp linen (tokenized funds)
} as const;

/** Aizuri-e (blue-printed ukiyo-e) decorative saturation multiplier by live DEWS stress band. */
export const DEWS_AIZURI_SAT: Record<"CALM" | "WATCH" | "ALERT" | "WARNING" | "DANGER", number> = {
  CALM: 1.0,
  WATCH: 0.85,
  ALERT: 0.65,
  WARNING: 0.45,
  DANGER: 0.30,
};

/** Strict night peak luminance ladder relative to the Pharos PSI beam lamp (1.0). */
export const NIGHT_LUMINANCE_LADDER = {
  beamLamp: 1.0,
  beamShaft: 0.92,
  selectedShip: 0.60,
  civicDataFire: 0.45,
  inhabitedWindow: 0.35,
  decorativeLanternMax: 0.25,
} as const;

export interface WoodblockMoodPalette {
  inkShadow: string;
  coolShadow: string;
  sunPlaneTint: string;
  paperHighlight: string;
  skyZenith: string;
  skyHorizon: string;
  seaDeep: string;
  seaMid: string;
  contourCream: string;
}

/**
 * P1-05 Four (+ Blue Hour) unmistakable hour plates. Every warm pigment obeys the One Warm-Hue rule (H >= 36°, or
 * HSL S <= 0.44 inside the guard hue band: {@link inWarmHueGuard}), so a golden hour can never print One Scarlet.
 * - dawn *asagiri*: persimmon-mist peach paper, a rose-pearl horizon (DAWN_HORIZON_ROSE, S 0.38) and cool morning indigo.
 * - noon: radiant Hiroshige cerulean, warm ivory limestone, cool teal shade.
 * - dusk: liquid-gold amber against deep Prussian shade (a saturated gold, never dawn's pearl-rose).
 * - blueHour *tasogare*: the brief cobalt / indigo hinge between dusk and night (and again before first light).
 * - night *bero-ai*: velvet Prussian indigo; the bright `#2175a1` cyan horizon bar is retired for a deep indigo
 *   (NIGHT_HORIZON_INDIGO) that One Horizon (P1-07) can merge sea, sky and fog into.
 * The night ladder values (NIGHT_LUMINANCE_LADDER, WB_FINISHED_BEACON) belong to the P1-12 night calibration.
 */
export const DAWN_HORIZON_ROSE = "#d8b9a8";
export const NIGHT_HORIZON_INDIGO = "#1b3f66";

export const WOODBLOCK_MOODS: Record<"dawn" | "noon" | "dusk" | "blueHour" | "night" | "storm" | "stale", WoodblockMoodPalette> = {
  dawn: {
    inkShadow: "#152a46",
    coolShadow: "#34506e",
    sunPlaneTint: "#f8e4c4",
    paperHighlight: "#fdecd0",
    skyZenith: "#3d5a94",
    skyHorizon: DAWN_HORIZON_ROSE,
    seaDeep: "#164663",
    seaMid: "#5a8a9e",
    contourCream: "#f3e3c8",
  },
  // Wave 2 radiant Hiroshige Mediterranean noon: crisp Prussian-cerulean zenith over a luminous parchment horizon,
  // sunlit ivory limestone and cool saturated Prussian-teal shade (never the warm putty of an overcast afternoon)
  noon: {
    inkShadow: "#0c2a3a",
    coolShadow: "#1b4b63",
    sunPlaneTint: "#faf0d7",
    paperHighlight: "#fff4d6",
    skyZenith: "#1f6c94",
    skyHorizon: "#f7ebd0",
    seaDeep: "#0a4466",
    seaMid: "#148f96",
    contourCream: "#fff1c4",
  },
  dusk: {
    inkShadow: "#092032",
    coolShadow: "#1e324a",
    sunPlaneTint: "#f5c77d",
    paperHighlight: "#ffe7ab",
    skyZenith: "#2e617c",
    skyHorizon: "#f4cb88",
    seaDeep: "#0c4663",
    seaMid: "#1f6f84",
    contourCream: "#f8e7be",
  },
  blueHour: {
    inkShadow: "#060f26",
    coolShadow: "#0e2244",
    sunPlaneTint: "#4d6a85",
    paperHighlight: "#f3dca6",
    skyZenith: "#14305e",
    skyHorizon: "#3d6a8f",
    seaDeep: "#071a3a",
    seaMid: "#1d4a72",
    contourCream: "#9cc0cc",
  },
  // Law 4 deep velvet night (Phase 4): unlit stone sinks ~35 % into Prussian slate (core, shade and the moonlit plane),
  // so shoji windows (0.35), civic fires (0.45) and the PSI beam (1.0) command the frame
  night: {
    inkShadow: "#03091b",
    coolShadow: "#081526",
    sunPlaneTint: "#5c7c94",
    paperHighlight: "#f7dfa5",
    skyZenith: "#061033",
    skyHorizon: NIGHT_HORIZON_INDIGO,
    seaDeep: "#030c25",
    seaMid: "#143e61",
    contourCream: "#6bcdcc",
  },
  storm: {
    inkShadow: "#071320",
    coolShadow: "#13293a",
    sunPlaneTint: "#8aa2ad",
    paperHighlight: "#b8cdd4",
    skyZenith: "#0f1f30",
    skyHorizon: "#475f6e",
    seaDeep: "#081c2e",
    seaMid: "#1b3d4f",
    contourCream: "#9bb5bd",
  },
  stale: {
    inkShadow: "#2b3942",
    coolShadow: "#4a5b63",
    sunPlaneTint: "#c2cacb",
    paperHighlight: "#cfd8d8",
    skyZenith: "#6c7c85",
    skyHorizon: "#9ca8ae",
    seaDeep: "#48606b",
    seaMid: "#6e848c",
    contourCream: "#aebaba",
  },
};

/** Parse `#rrggbb` sRGB hex into HSL `{ hDeg: [0..360), s: [0..1], l: [0..1], chroma: [0..1] }`. */
export function hexToHsl(hex: string): { hDeg: number; s: number; l: number; chroma: number } {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  const d = max - min;
  if (d < 1e-6) return { hDeg: 0, s: 0, l, chroma: 0 };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const hDeg = (h * 60 + 360) % 360;
  return { hDeg, s, l, chroma: d };
}

/** True if the sRGB color intrudes into the reserved One Scarlet market-alarm band. */
export function isAlarmScarlet(hex: string): boolean {
  const { hDeg, s, l, chroma } = hexToHsl(hex);
  const inHue = hDeg >= ALARM_SCARLET_BAND.minHueDeg || hDeg <= ALARM_SCARLET_BAND.maxHueDeg;
  return (
    inHue &&
    s >= ALARM_SCARLET_BAND.minSaturation &&
    chroma >= ALARM_SCARLET_BAND.minChroma &&
    l <= ALARM_SCARLET_BAND.maxLightness
  );
}

/**
 * The One Warm-Hue rule for decorative pigments (mirrors livery.ts SCARLET_GUARD, kept here so the palette tests need no
 * fleet import): true when a colour sits in the guard hue band [335°..360°) ∪ [0°..36°) above Bengara-ochre chroma
 * (HSL S > 0.44). A decorative warm hex must return false (H >= 36°, or S <= 0.44).
 */
export function inWarmHueGuard(hex: string): boolean {
  const { hDeg, s, chroma } = hexToHsl(hex);
  if (chroma < 0.02) return false;
  return (hDeg >= 335 || hDeg < 36) && s > 0.44;
}
