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
  /** Rayless graded apricot-gold sun disc (never red, never ray-burst; the edge at H 36.3°, inside the One Warm-Hue rule). */
  sunDiscCore: "#f7dcb0",
  sunDiscEdge: "#e1bd86",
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
  almondBlossomLit: "#eeded5",
  autumnOchreDark: "#825c34",
  autumnOchreLit: "#c59140",
  nileLotusBlue: "#5f89a6",
  /** Sea & analytical Shoals shelf. */
  seaDeepDay: "#0c4663",
  seaJadeDay: "#218591",
  seaDeepNight: "#030c25",
  seaMidNight: "#143e61",
  shoalsReefTurquoise: "#8ce8d8",
  shoalsReefIvory: "#d9f7ee",
  /** Dusk broken-gold reflection bars on the sea (their pale crest is paperRim; H 36.4°, inside the One Warm-Hue rule). */
  seaDuskGold: "#f4c275",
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

/**
 * P1-12 the finished Pharos beacon `B`: the finished linear luminance (after bloom, the linear woodblock softclip and its
 * D1=B beacon-only HDR rolloff) of the brightest beacon pixel. Every night rung is a ratio of it (NIGHT_LUMINANCE_LADDER),
 * printed through `woodblockGlobals.uWbLadderRef` (= this value).
 *
 * Analytical (woodblock-post.ts `woodblockFinishedBeaconY`, pinned by its test): the PSI lens core `#FFE0A8`
 * (linear 1, 0.745, 0.392; hue ceiling Y 0.774) at an exposed linear max of WB_BEACON_CORE_M = 2.6 (the night lamp core
 * × exposure 2^0.42 plus the bloom, now BlendFunction.ADD at threshold 0.90 rather than SCREEN, which subtracted from an
 * HDR core). The rolloff mixes it 39.3 % toward white (smoothstep(1.2, 3.0, m) × 0.45) and the shoulder holds m at 0.988:
 * B = 0.988 × Y(1, 0.846, 0.631) = 0.853 → 0.85. Across m ∈ [2.5, ∞) it stays in [0.846, 0.876] (pure linear softclip:
 * 0.765). Re-pin it from the real-GPU waterline-night measurement (`npm run preview`, never SwiftShader).
 */
/**
 * P1-12 analytical beacon model behind WB_FINISHED_BEACON: kept here (not woodblock-post.ts) so
 * lighthouse-system does not pull the lazy woodblock-post chunk into harbour-app.
 */
export const WB_BEACON_CORE = { hex: "#FFE0A8", m: 2.6 } as const;
export const WB_FINISHED_BEACON = 0.85;

/**
 * Law 4 night ladder (Master Plan §3): every rung a strictly monotonic ratio of the finished beacon B (WB_FINISHED_BEACON,
 * the shader's uWbLadderRef). A rung's finished linear Y is `ratio × B` ({@link nightRungY}); nothing else at night may
 * print absolute luminance on a lamp. Rank order (highest first):
 *   beamLamp 1.00 > beamShaft 0.92 > selectedShip 0.60 > moonLit 0.55 > selectionRing 0.50 > civicDataFire 0.42 >
 *   hoverWash 0.38 > inhabitedWindow 0.32 > wickCore 0.28 (<= 3 px) > decorativeLanternMax 0.235 (a lamp's footprint) >
 *   lanternHousing = navLight 0.21 > toro 0.205 > outerPort = waterReflection 0.18 > nightSnow 0.16 (and <= 0.135 abs) >
 *   lanternPool 0.15 > stormCrest 0.08 > firefly 0.07.
 */
export const NIGHT_LUMINANCE_LADDER = {
  beamLamp: 1.0,
  beamShaft: 0.92,
  selectedShip: 0.60,
  /** The moon's lit disc (fixes the 1.09 B moon). */
  moonLit: 0.55,
  /** The selection kentō ring, strictly under the selected ship. */
  selectionRing: 0.50,
  civicDataFire: 0.42,
  /** A landmark's hover wash, strictly under the civic data fire. */
  hoverWash: 0.38,
  inhabitedWindow: 0.32,
  /** A decorative lantern's wick core bead (<= 3 CSS px), under the windows (the MAX-blended bead over its housing). */
  wickCore: 0.28,
  /** Ceiling of a decorative lamp's footprint (housing, foot, nav, tōrō, outer port all sit at or under it). */
  decorativeLanternMax: 0.235,
  /** A decorative lantern's glass housing (honey amber, not khaki). */
  lanternHousing: 0.21,
  /** The fleet's riding / nav lamps. */
  navLight: 0.21,
  /** Wreck Cove's floating tōrō (÷ uWbExposure in its own program). */
  toro: 0.205,
  /** The outer-port night constellation (4 lanterns per monument plaza). */
  outerPort: 0.18,
  /** Night water reflections: moon, arch, pier and sail glints and pillars. */
  waterReflection: 0.18,
  /** Night snow mantle / pale surfaces (also held under NIGHT_SNOW_MAX_Y absolute: the Shoals 0.145 floor stays above it). */
  nightSnow: 0.16,
  /** A lantern's ground pool peak on the stone under it. */
  lanternPool: 0.15,
  stormCrest: 0.08,
  /** Hotaru fireflies / micro-life. */
  firefly: 0.07,
} as const;

export type NightRung = keyof typeof NIGHT_LUMINANCE_LADDER;

/** Absolute ceiling (finished linear Y) of the night snow rung: strictly under the Shoals' 0.145 analytical floor. */
export const NIGHT_SNOW_MAX_Y = 0.135;

/** Finished linear Y of a night rung: `ratio × B` (B = WB_FINISHED_BEACON unless a measured beacon is passed). */
export function nightRungY(rung: NightRung, beacon: number = WB_FINISHED_BEACON): number {
  const y = NIGHT_LUMINANCE_LADDER[rung] * beacon;
  return rung === "nightSnow" ? Math.min(NIGHT_SNOW_MAX_Y, y) : y;
}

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
 * The night ladder (NIGHT_LUMINANCE_LADDER, ratios of WB_FINISHED_BEACON) is the P1-12 night calibration above.
 */
export const DAWN_HORIZON_ROSE = "#d8b9a8";
/** The noon plate's horizon (and so the noon end of the One Horizon haze, uWbHorizonHaze): a cool pale pearl. */
export const NOON_HORIZON_PEARL = "#dfdfd6";
/**
 * The day's paper lift at the horizon, ONE lift split across its two writers: `haze` is SkySystem's share of the paper
 * highlight in the dome's haze band (uHaze = horizon → paper), `foot` the dome's own hand-wiped paper wipe at its foot
 * (WoodblockSkyDome.horizonHaze mirrors both). P1 remediation: 0.35 / 0.32 stacked two paper lifts on the noon
 * horizon (with the warm #f7ebd0 plate, a median One Horizon Y 0.84, peak 0.95); the pair now lifts it ~7 % of the way
 * to the paper, not ~16 %.
 */
export const HORIZON_PAPER = { haze: 0.15, foot: 0.16 } as const;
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
  // Wave 2 radiant Hiroshige Mediterranean noon: crisp Prussian-cerulean zenith over a luminous pale-pearl horizon,
  // sunlit ivory limestone and cool saturated Prussian-teal shade (never the warm putty of an overcast afternoon).
  // P1 remediation: the horizon is a cooler, darker pearl (NOON_HORIZON_PEARL, Y 0.73) than the old #f7ebd0
  // parchment (Y 0.84), which with a doubled paper lift printed the One Horizon at a median Y 0.84 (peak 0.95)
  noon: {
    inkShadow: "#0c2a3a",
    coolShadow: "#1b4b63",
    sunPlaneTint: "#faf0d7",
    paperHighlight: "#fff4d6",
    skyZenith: "#1f6c94",
    skyHorizon: NOON_HORIZON_PEARL,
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
  // so shoji windows (0.32 B), civic fires (0.42 B) and the PSI beam (1.0 B) command the frame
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

/** Convert normalised sRGB `[0..1]` channels into HSL `{ hDeg: [0..360), s: [0..1], l: [0..1], chroma: [0..1] }`. */
export function rgbToHsl(r: number, g: number, b: number): { hDeg: number; s: number; l: number; chroma: number } {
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

/** Parse `#rrggbb` sRGB hex into HSL `{ hDeg: [0..360), s: [0..1], l: [0..1], chroma: [0..1] }`. */
export function hexToHsl(hex: string): { hDeg: number; s: number; l: number; chroma: number } {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  return rgbToHsl(
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  );
}

/** True if an 8-bit sRGB pixel `[0..255]` falls inside the reserved One Scarlet market-alarm band. */
export function isAlarmScarletRgb(r8: number, g8: number, b8: number): boolean {
  const r = r8 / 255, g = g8 / 255, b = b8 / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  if (d < ALARM_SCARLET_BAND.minChroma) return false;
  const l = (max + min) * 0.5;
  if (l > ALARM_SCARLET_BAND.maxLightness) return false;
  const denom = 1 - Math.abs(2 * l - 1);
  const s = denom > 1e-6 ? d / denom : 0;
  if (s < ALARM_SCARLET_BAND.minSaturation) return false;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const hDeg = (h * 60 + 360) % 360;
  return hDeg >= ALARM_SCARLET_BAND.minHueDeg || hDeg <= ALARM_SCARLET_BAND.maxHueDeg;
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

// ------------------------------------------------------------------------------------------------ OKLab

/** sRGB transfer (one channel, [0..1]) → linear light, and back. */
export function srgbToLinearChannel(v: number): number { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
export function linearToSrgbChannel(v: number): number { return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; }

/** `#rrggbb` sRGB hex → linear-light RGB triple. */
export function hexToLinearRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  return [0, 2, 4].map((i) => srgbToLinearChannel(parseInt(clean.slice(i, i + 2), 16) / 255)) as [number, number, number];
}

/** Linear-light RGB → `#rrggbb` sRGB hex (clamped to [0, 1], rounded to 8 bits). */
export function linearRgbToHex(rgb: readonly [number, number, number]): string {
  return `#${rgb.map((v) => Math.round(linearToSrgbChannel(Math.min(1, Math.max(0, v))) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Linear sRGB → OKLab (Björn Ottosson's matrices): the perceptual space the hour plates blend in, so a mood change
 * walks through even lightness and hue instead of linear light's muddy, darkened midpoints.
 */
export function linearToOklab(rgb: readonly [number, number, number], out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const [r, g, b] = rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  out[0] = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  out[1] = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  out[2] = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return out;
}

/** OKLab → linear sRGB (the inverse of {@link linearToOklab}; out-of-gamut channels are left unclamped). */
export function oklabToLinear(lab: readonly [number, number, number], out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const [L, A, B] = lab;
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
  out[0] = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  out[1] = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  out[2] = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return out;
}

/** `#rrggbb` sRGB hex → OKLab. */
export function hexToOklab(hex: string): [number, number, number] { return linearToOklab(hexToLinearRgb(hex)); }

/**
 * P1-A *enkin* keyline ink per hour plate (the press's uInkCol, blended in OKLab by the live mood weights): each is its
 * plate's ink shadow (WOODBLOCK_MOODS.inkShadow) leaned toward the sumi a printer would grind for that hour, so the
 * keyblock prints in the same air as the stone it outlines. Noon keeps the canonical Prussian keyline
 * (WOODBLOCK_TOKENS.inkKeyline); dusk a warm sumi-umber (H 18°, S 0.31: under the One Warm-Hue chroma line), dawn an
 * indigo-violet, the blue hour a deep cobalt, night a velvet Prussian, the storm a cold sea-slate and stale data a cool
 * slate (stale ink never reads as the calm noon line). Every entry is dark (linear Y < 0.04): a keyline, never a wash.
 */
export const WB_KEYLINE_MOOD_INK: Record<keyof typeof WOODBLOCK_MOODS, string> = {
  dawn: "#1c1a3a",
  noon: WOODBLOCK_TOKENS.inkKeyline,
  dusk: "#2a1c16",
  blueHour: "#0a1230",
  night: "#06142a",
  storm: "#081622",
  stale: "#2b3942",
};
