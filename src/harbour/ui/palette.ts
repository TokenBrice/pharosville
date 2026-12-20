/**
 * The night bridge (O8-I1, E03c): after dusk the overlay's chart paper turns to the S-52-style night palette
 * (harbour-ui.css `.hb-ui[data-palette="night"]`), so the Pharos's fire, not the chrome, holds the brightest pixels.
 * The UI reads the world's night factor (uNight: the clock and calendar only, never a reading) at its 1 Hz tick:
 * night above 0.55, day again below 0.45, so dusk and dawn never flicker between the two. The switch crossfades
 * every colour token together over --t-palette (a cut under reduced motion).
 *
 * P3-07 *tasogare* paper: between them, a third mood. When the caller passes a twilight weight (duskWeight below: the
 * low sun and the first of the night, clock only), the chart takes the warm evening parchment
 * (`.hb-ui[data-palette="dusk"]`, every ink still AA on it) above DUSK_ON and gives it back below DUSK_OFF. Night still
 * wins on its own thresholds; with two arguments the switch is the day/night bridge it always was.
 */
export type Palette = "day" | "dusk" | "night";

export const NIGHT_ON = 0.55;
export const NIGHT_OFF = 0.45;
export const DUSK_ON = 0.45;
export const DUSK_OFF = 0.3;

/**
 * The palette for this night factor (and twilight weight, 0 when omitted); between each pair of thresholds the current
 * palette holds (a first reading splits each band at its midpoint).
 */
export function nextPalette(current: Palette | null | undefined, night: number, dusk = 0): Palette {
  if (night > NIGHT_ON || (night >= NIGHT_OFF && (current ? current === "night" : night >= 0.5))) return "night";
  const d = Number.isFinite(dusk) ? dusk : 0;
  if (d > DUSK_ON) return "dusk";
  if (d < DUSK_OFF) return "day";
  return current === "dusk" || (current !== "day" && d >= (DUSK_ON + DUSK_OFF) / 2) ? "dusk" : "day";
}

const clamp01 = (x: number) => (x > 0 ? (x < 1 ? x : 1) : 0);
/**
 * The twilight weight for nextPalette's third argument, from the clock alone (never a reading): the first of the night
 * (uNight 0.05 → 0.35) or a low sun (uSunDir.y 0.38 → 0.08) by day. Above DUSK_ON from uNight ≈ 0.19 or a sun under
 * ≈ 0.245, so the paper warms through the golden hour and blue hour until the night bridge takes it.
 */
export function duskWeight(night: number, sunY = 1): number {
  const n = clamp01(night);
  return Math.max(clamp01((n - 0.05) / 0.3), (1 - n) * clamp01((0.38 - sunY) / 0.3));
}

/**
 * The colour tokens the night palette redefines (palette.test.ts keeps this list equal to the night block). Registered
 * as <color>, they interpolate: one transition on the root crossfades every surface, rule, halo and gradient stop at
 * once. The paper grain and the sheet shadow are not colours; they change at the flip, where they barely show.
 */
export const PALETTE_TOKENS = ("paper paper-2 paper-3 ink ink-2 ink-3 brass-ink rule neat edge dot-rule wash-1 wash-2 wash-3 face link up "
  + "down focus live stale stale-ink unavail halo sea-ink seal medal ring sheen-hi sheen-lo chart-down c1 c2 c3 c4 c5 c-other").split(" ");

/** The root's transition-property (its duration and curve live in harbour-ui.css). */
export const PALETTE_FADE = { transitionProperty: PALETTE_TOKENS.map((t) => `--${t}`).join() };

/** Once per page. Already registered (a remount, a hot reload) or no API (older browsers, jsdom): a cut instead of a fade. */
export function registerPaletteTokens(): void {
  for (const t of PALETTE_TOKENS) {
    try { CSS.registerProperty({ name: `--${t}`, syntax: "<color>", inherits: true, initialValue: "transparent" }); } catch { /* see above */ }
  }
}

/**
 * The Printer's Proof, a fourth palette by the reader's choice: under `prefers-contrast: more` the root carries
 * `data-proof` and these inks inline (App.tsx), reprinting whichever palette the clock chose in solid ink: 7:1 and up by
 * day, 10:1 and up at night on every ground, with 1 px rules (harbour-ui.css) and no sheen or grain. Night stays dark
 * paper, so the fire still owns the night; the alarm and categorical inks are the clock palette's own.
 */
export const PROOF_QUERY = "(prefers-contrast: more)";
const PROOF_DAY: Record<string, string> = {
  "--paper": "#fbf8f1", "--ink": "#000000", "--ink-2": "#1a1a1a", "--ink-3": "#2e2e2e", "--brass-ink": "#3d3320", "--rule": "#333333",
  "--neat": "var(--rule)", "--edge": "var(--rule)", "--sheen-hi": "transparent", "--sheen-lo": "transparent", "--grain": "none",
};
const PROOF_NIGHT: Record<string, string> = { ...PROOF_DAY,
  "--paper": "#0b0f17", "--ink": "#f0ebdf", "--ink-2": "#e8e2d5", "--ink-3": "#e0d9cb", "--brass-ink": "#e6d8b6", "--rule": "#d0c8b4",
};
/** The proof's inline inks over this palette. */
export const proofInks = (palette: Palette | null | undefined): Record<string, string> => (palette === "night" ? PROOF_NIGHT : PROOF_DAY);
const proofList = () => (typeof matchMedia === "function" ? matchMedia(PROOF_QUERY) : null);
export const proofWanted = (): boolean => !!proofList()?.matches;
export function subscribeProof(fn: () => void): () => void {
  const list = proofList();
  list?.addEventListener?.("change", fn);
  return () => list?.removeEventListener?.("change", fn);
}
