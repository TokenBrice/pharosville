import * as THREE from "three";
import type { Family } from "./variants";
import { aizuri } from "../world/shaders/woodblock";
import { hexToHsl, isAlarmScarlet, PEG_CLOTH_PALETTE, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "../world/woodblock-palette";

// Decorative sRGB paint shared by the fleet and shipyard. Brand dye stays on the cloth and boot-top.
export const TOPSIDE = {
  cedar: "#85543B",
  oak: "#634634",
  pitch: "#262C2B",
  lightOak: "#AC8059",
} as const;
export type Topside = keyof typeof TOPSIDE;

export const TRIM = {
  cream: "#E6D4AC",
  brass: "#B08F54",
  pitch: "#222F31",
  cedar: "#78503B",
} as const;
export type Trim = keyof typeof TRIM;
export const DECK = ["#B3946B", "#A18059", "#947458"] as const;

const TIMBERS: Record<Family, readonly Topside[]> = {
  usd: ["cedar", "cedar", "oak", "pitch"],
  eur: ["pitch", "oak"],
  gold: ["pitch"],
  fiat: ["cedar", "pitch", "oak"],
  other: ["lightOak"],
};

export interface Livery {
  topside: Topside;
  stripe: Trim;
  /** Index into DECK. */
  deck: number;
  /** Coachroof paint, or null to keep the varnished roof of the kit. */
  roof: Trim | null;
  /** Shows a name board at the bow quarter (most do). */
  nameBoard: boolean;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  // final avalanche so neighbouring ids decorrelate
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}

/** The livery of one coin's hull: stable across sessions and reloads, independent of its data. */
export function liveryFor(id: string, family: string): Livery {
  const r = (salt: string) => hash(`${id}#${salt}`) / 4294967296;
  const timbers = Object.hasOwn(TIMBERS, family) ? TIMBERS[family as Family] : TIMBERS.usd;
  const topside = timbers[Math.floor(r("top") * timbers.length)];
  const stripe = family === "gold" ? "brass" : topside === "lightOak" ? "pitch" : "cream";
  const deck = Math.floor(r("deck") * DECK.length);
  const rr = r("roof");
  const roof = rr < 0.3 ? null : rr < 0.7 ? "cedar" : "cream";
  return { topside, stripe, deck, roof, nameBoard: r("board") < 0.85 };
}

/** sRGB hex → linear [r, g, b] (the fleet shader works in linear). */
export function linear(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return [f((n >> 16) & 255), f((n >> 8) & 255), f(n & 255)];
}

/**
 * Earth pigments (01-A3, decorative): the dye's chroma is capped against the built palette (limewash, terracotta,
 * olive), so the fleet and the town read as one painting; the hue is kept, so the brand stays the brand. The
 * hovered / selected hull is shown at full chroma by the fleet shader (fleet-far.ts hbDyeChroma).
 */
export const DYE_MAX_SAT = 0.5;
const scratchColor = new THREE.Color();
const DYE_L: [number, number] = [0.38, 0.62];

/**
 * E04 (O5-I5, ruling V3): her colours on a flag in the same earth pigment as her dyed cloth: the brand hue and
 * lightness kept, its chroma capped at DYE_MAX_SAT (linear rgb into `out`). The hovered / selected / searched hull's
 * flag flies the brand itself.
 */
export function flagPigment(hex: string, out = new THREE.Color()): THREE.Color {
  // P2-07 (D3=A): on the v3 press her colours fly in the same OKLCH mineral pigment as her sail (v2 untouched)
  if (woodblockPress && HEX6.test(hex)) return out.set(mineralPigment(hex));
  const hsl = { h: 0, s: 0, l: 0 };
  scratchColor.set(hex).getHSL(hsl, THREE.SRGBColorSpace);
  return out.setHSL(hsl.h, Math.min(hsl.s, DYE_MAX_SAT), hsl.l, THREE.SRGBColorSpace);
}

// ------------------------------------------------------------------------------------------------ woodblock (v3)

/**
 * Brand-Colored Sails (v3 woodblock press, Wave 1A). The sail field is the coin's OWN brand, printed as crisp
 * woodblock mineral pigment (P2-07: the 360° OKLCH hue-banded envelope, MINERAL_PIGMENT_BANDS, stood off the indigo sea),
 * and its secondary brand colour prints one of six bold geometric motifs (SAIL_MOTIFS, ≥ 33 % of the cloth) chosen
 * by the coin's hash. Pale brands keep a crisp off-white canvas with a bold secondary motif; grey / black brands
 * promote a chromatic secondary, else print deep sumi ink with a bright cream motif. Every dyed sail carries a thin
 * cream border so dark cloth silhouettes against the dusk sea. Non-USD coins add a peg-currency header band
 * (PEG_CLOTH_PALETTE[family]) so the peg family still reads at a glance. The ten Titans wear bespoke brand-forward
 * liveries (no far or hover chroma lift: Titan serenity). Reserve Anchorage funds keep RESERVE_LINEN with zero brand
 * tint. Nothing here may enter isAlarmScarlet(): every primary AND secondary runs through scarletSafe().
 */
export type PegCloth = keyof typeof PEG_CLOTH_PALETTE;

export function pegClothFor(family: string, reserve = false): PegCloth {
  if (reserve) return "reserve";
  return family === "usd" || family === "eur" || family === "gold" || family === "fiat" || family === "other" ? family : "other";
}

/**
 * Woodblock brand-cloth law. The field prints through the OKLCH mineral envelope (MINERAL_PIGMENT_BANDS); the HSL
 * terms below classify a brand (pale, grey, chromatic) and pre-cap trims before their mineral chroma cap.
 */
export const BRAND_SAIL = {
  /** HSL saturation pre-cap of a trim / derived shade (its mineral chroma cap follows). */
  maxSat: 0.62,
  /** Above this lightness a brand is "pale": crisp off-white canvas + a bold secondary motif. */
  paleL: 0.8,
  /** Achromatic: HSL saturation or RGB chroma under these. Dark achromatic: lightness under `darkL`. */
  greyS: 0.15, greyChroma: 0.08, darkL: 0.42,
  /** A secondary counts as chromatic (promotable) from here. */
  chromaticS: 0.25, chromaticChroma: 0.12,
  /** Trim (secondary motif) lightness range, and the least sRGB distance it keeps from the field. */
  trimL: [0.22, 0.9] as readonly [number, number],
  trimMinDist: 64,
  /**
   * Far chroma lift (fleet-far.ts) applied to brand cloth when every lift keeps both colours outside the One Scarlet band
   * (chromaLiftSafe). P2-07 (D3=A): 0.15 → 0.04, so a distant cluster harmonises like Edo woodblock ink, not confetti.
   */
  farChroma: 0.04,
  /** The least sRGB distance a brand field keeps from the indigo seas (INDIGO_SEAS) and from RESERVE_LINEN. */
  seaMinDist: 56, reserveMinDist: 52,
} as const;
/** The indigo seas a sail must stand off (every live mood's deep sea, and the night's mid sea). */
export const INDIGO_SEAS: readonly string[] = [
  ...(["dawn", "noon", "dusk", "night", "storm"] as const).map((m) => WOODBLOCK_MOODS[m].seaDeep), WOODBLOCK_TOKENS.seaMidNight,
];
/** Crisp off-white canvas for pale brands (distinct from RESERVE_LINEN and the kinari USD linen). */
export const PALE_CANVAS = "#f2eee3";
/** Deep sumi-ink cloth for grey / black brands without a chromatic secondary (a warm charcoal ink, lighter and warmer than the Shoals inversion, off the indigo sea). */
export const SUMI_CLOTH = "#46423d";
/** Bright cream: the motif on sumi cloth and the thin border edge round every dyed sail. */
export const SAIL_CREAM = "#efe4c6";
/**
 * Law 4 night cloth (shaders/woodblock-fleet.ts), strictly non-emissive: at uNight = 1 the cloth keeps `floor` of its
 * day value (`dark` for dye lightness under `darkL`), its sunlit step takes the cool `moon` light instead of the
 * warm kinari sun, its chroma is pulled `indigo` of the way to moonlit Prussian indigo (wbAizuri at constant
 * luminance), and an unselected sail's display luminance is capped at `maxY` (linear Y), under the inhabited windows.
 */
export const WB_NIGHT_CLOTH = { floor: 0.2, dark: 0.26, darkL: 0.45, maxY: 0.15, indigo: 0.6, moon: "#c6d3e6" } as const;
/** The woodblock cloth book: sunlit kinari tint, Prussian-slate shade, batten rib ink, mon-crest ink (sRGB). */
export const WOODBLOCK_CLOTH = { sun: "#fff0cf", shade: "#28445c", batten: "#6b7f99", mon: "#1b2a36" } as const;
/** Ramp: value of the shade and mid steps over the cloth, and the shade's pull toward the Prussian-slate hue. */
export const WOODBLOCK_CLOTH_RAMP = { shade: 0.48, shadeHue: 0.62, mid: 0.8, sun: 1.04, sunHue: 0.7 } as const;
/** Hover / selected chroma lift on the dye (fleet-far.ts hbDyeChroma): 1 + `HOVER_DYE_CHROMA` at full highlight. */
export const HOVER_DYE_CHROMA = 0.45;

/**
 * The six bold geometric sail motifs (shaders/print.ts hbSailMotif), each covering ≥ 33 % of the cloth so it
 * survives the Atlas. Never a checker or quartered pattern: checks are the Shoals' distress signal.
 */
export const SAIL_MOTIFS = ["head-band", "foot-band", "two-panels", "three-panels", "diagonal", "frame"] as const;
export type SailMotif = (typeof SAIL_MOTIFS)[number];
/** Motif geometry in sail uv (u luff → leech, v head → foot). */
export const SAIL_MOTIF_GEOMETRY = { band: 0.36, panel: [0.32, 0.68] as readonly [number, number], frame: 0.14 } as const;
/** CPU twin of hbSailMotif: 1 where the secondary prints at sail uv (u, v). */
export function sailMotifAt(motif: number, u: number, v: number): number {
  const g = SAIL_MOTIF_GEOMETRY;
  switch (motif) {
    case 0: return v < g.band ? 1 : 0;
    case 1: return v > 1 - g.band ? 1 : 0;
    case 2: return u > 0.5 ? 1 : 0;
    case 3: return u > g.panel[0] && u < g.panel[1] ? 1 : 0;
    case 4: return u + v > 1 ? 1 : 0;
    default: return Math.min(u, 1 - u, v, 1 - v) < g.frame ? 1 : 0;
  }
}
/** Peg-currency header band (non-USD): its depth in sail v and the header index of each family (0 = none). */
export const PEG_HEADER = { depth: 0.15, keyline: 0.018 } as const;
export const PEG_HEADER_FAMILIES = ["eur", "gold", "fiat", "other"] as const;
export function pegHeaderFor(family: string): number {
  const i = (PEG_HEADER_FAMILIES as readonly string[]).indexOf(pegClothFor(family));
  return i < 0 ? 0 : i + 1;
}

/** The ten Titans' brand-forward liveries: field cloth + trim (motif) accent + motif, all outside the One Scarlet band. */
export const TITAN_MINERAL_LIVERY: Readonly<Record<string, { cloth: string; accent: string; motif: number }>> = {
  titan_usdt: { cloth: "#2f7a64", accent: "#e9e3cf", motif: 5 },   // emerald-jade & ivory frame
  titan_usdc: { cloth: "#274a81", accent: "#e8e4d8", motif: 0 },   // cobalt & marble head band
  titan_usde: { cloth: "#2d3138", accent: "#b9bec4", motif: 4 },   // obsidian & satin-silver diagonal
  titan_dai: { cloth: "#c59b52", accent: "#5a4630", motif: 1 },    // golden ochre & bronze foot band
  titan_usds: { cloth: "#2f6f6a", accent: "#d5b567", motif: 3 },   // verdigris & warm-gold panel
  titan_rlusd: { cloth: "#2c4f8a", accent: "#8fd1c1", motif: 2 },  // cobalt & seafoam panels
  titan_usd1: { cloth: "#c8a65a", accent: "#f1ece0", motif: 5 },   // warm gilt & marble frame
  titan_xaut: { cloth: "#c5a356", accent: "#6b5326", motif: 1 },   // bullion gold & umber foot band
  titan_usdg: { cloth: "#5d7344", accent: "#ece6d6", motif: 3 },   // laurel olive & bone-white panel
  titan_pyusd: { cloth: "#2d5d8c", accent: "#c3c8cc", motif: 0 },  // sapphire & silver head band
};

/** Woodblock night rim lights on cloth and hull: warm paper-gold toward the lamps, cool moon-cyan away. */
export const WOODBLOCK_FLEET_RIM = { warm: "#ffe7ab", cool: "#9ad2de" } as const;
/** Shoals figure-ground inversion: struck canvas and sumi hull against the luminous reef. */
export const WOODBLOCK_SHOALS_INVERSION = { canvas: "#2b3238", hull: "#14191d" } as const;

/**
 * The One Scarlet guard band (Gate 1): the alarm band (ALARM_SCARLET_BAND, 350°–30°, S ≥ 0.55) widened by a hue
 * buffer either side, [335°..360°) ∪ [0°..35°], and held at Bengara-ochre chroma (HSL S ≤ 0.44) at any lightness, so
 * the warm sun tint (WOODBLOCK_CLOTH.sun), the far lift (FAR_BRAND_CHROMA) and the shade / night value steps can
 * never carry a decorative colour into the alarm band. The Shoals distress flags print the reserved One Scarlet
 * itself and never pass through here.
 */
// (P0-06: the rose side opens at 335°, closing the 335°–345° crimson-rose leak: klarnausd #fa2e65, sparkusdc #bf0333,
// meusd #aa0033 and the rest of the 11 brands that printed alarm-adjacent rose cloth)
export const SCARLET_GUARD = { minHueDeg: 335, maxHueDeg: 35, maxSaturation: 0.44 } as const;
/** True when a decorative colour sits inside the guard hue band above Bengara-ochre chroma. */
export function inScarletGuard(hex: string): boolean {
  const { hDeg, s, chroma } = hexToHsl(hex);
  if (chroma < 0.02) return false;
  const inHue = hDeg >= SCARLET_GUARD.minHueDeg || hDeg <= SCARLET_GUARD.maxHueDeg;
  return inHue && s > SCARLET_GUARD.maxSaturation;
}

/**
 * The One Scarlet firewall for any decorative colour: inside the guard band (SCARLET_GUARD, a buffered alarm band)
 * the saturation is lowered (hue and lightness kept) to Bengara-ochre chroma, so a red-branded coin prints as red
 * ochre, never as alarm, near, far, hovered or sunlit.
 */
export function scarletSafe(hex: string): string {
  if (!inScarletGuard(hex) && clothScarletSafe(hex)) return hex.toLowerCase();
  const { hDeg, s: s0, l } = hexToHsl(hex);
  const c = scratchColor;
  for (let s = Math.min(s0, SCARLET_GUARD.maxSaturation); s >= 0; s -= 0.01) {
    c.setHSL(hDeg / 360, s, l, THREE.SRGBColorSpace);
    const out = `#${c.getHexString(THREE.SRGBColorSpace)}`;
    if (!inScarletGuard(out) && clothScarletSafe(out)) return out;
  }
  return WOODBLOCK_TOKENS.bengaraOchre;
}
/** The light a printed cloth can receive (composedClothHex): value scales, sunlit or not. */
const CLOTH_LIGHT_SCALES: readonly number[] = Array.from({ length: 18 }, (_, i) => 1 - 0.05 * i);
/**
 * The firewall's own test band: the alarm band (ALARM_SCARLET_BAND) with a margin all round (hue, saturation,
 * chroma and lightness), so a colour cleared on the sampled light steps stays clear between them.
 */
function nearAlarmScarlet(hex: string): boolean {
  const { hDeg, s, l, chroma } = hexToHsl(hex);
  return (hDeg >= SCARLET_GUARD.minHueDeg || hDeg <= SCARLET_GUARD.maxHueDeg) && s >= 0.5 && chroma >= 0.26 && l <= 0.72;
}
/**
 * True when a decorative colour stays outside the One Scarlet band however the woodblock cloth prints it: as is and
 * under every lift given, sunlit (the warm kinari tint) or not, over the value steps. (By night the moonlit tint and
 * the indigo pull only take chroma out of a red.)
 */
export function clothScarletSafe(hex: string, lifts: readonly number[] = [0]): boolean {
  if (isAlarmScarlet(hex)) return false;
  for (const lift of lifts) for (const sun of [false, true]) for (const scale of CLOTH_LIGHT_SCALES) {
    if (nearAlarmScarlet(composedClothHex(hex, { lift, sun, scale }))) return false;
  }
  return true;
}

/** Live press mode (set by the v3 archipelago): sailDye() then prints brand cloth when it is given a family. */
let woodblockPress = false;
export function setWoodblockLivery(on: boolean): void { woodblockPress = on; }
export function woodblockLiveryActive(): boolean { return woodblockPress; }

/** Sail paint: texel 4 (field rgb linear, mode) and, for v3 brand cloth (mode 3), texel 5 (trim rgb linear, bits). */
export interface SailPaint { rgb: [number, number, number]; mode: 1 | 2 | 3; ext?: [number, number, number, number] }
export interface WoodblockSailDye extends SailPaint {
  /** The field cloth and the trim (motif) accent, sRGB. */
  cloth: string; accent: string;
  /** SAIL_MOTIFS index, peg header (0 none · 1 eur · 2 gold · 3 fiat · 4 other), dark-cloth night floor, chroma lift (far + hover) allowed. */
  motif: number; header: number; dark: boolean; farLift: boolean;
}
export interface SailDyeOptions { reserve?: boolean; titan?: string | null; secondary?: string | null; id?: string | null }

const HEX6 = /^#[0-9a-f]{6}$/i;
const hexOfHsl = (hDeg: number, s: number, l: number): string =>
  `#${scratchColor.setHSL(hDeg / 360, s, l, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace)}`;
/** sRGB distance (0..441) between two hexes. */
export function hexDistance(a: string, b: string): number {
  const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
  return Math.hypot(((x >> 16) & 255) - ((y >> 16) & 255), ((x >> 8) & 255) - ((y >> 8) & 255), (x & 255) - (y & 255));
}
const isGrey = (h: { s: number; chroma: number }) => h.s < BRAND_SAIL.greyS || h.chroma < BRAND_SAIL.greyChroma;
const isChromatic = (h: { s: number; chroma: number }) => h.s >= BRAND_SAIL.chromaticS && h.chroma >= BRAND_SAIL.chromaticChroma;

// ------------------------------------------------------------------------------------------------ OKLCH mineral pigment

/**
 * P2-07 (D3=A): an exact, zero-dependency sRGB ↔ OKLab ↔ OKLCH (Björn Ottosson's OKLab matrices, the CSS Color 4
 * reference) and the 360° hue-banded mineral pigment envelope every v3 brand dye prints through (sails, house flags,
 * bunting; exported so the PortolanStrip badges, P3-07, print the very same pigment). Every hue keeps its coin's
 * identity, but at Edo mineral strength: no neon lime, no neon magenta, never the One Scarlet.
 */
export type Oklab = [L: number, a: number, b: number];
export interface Oklch { L: number; C: number; /** Hue, degrees [0, 360). */ h: number }

/** Linear sRGB → OKLab. */
export function linearToOklab(rgb: readonly [number, number, number]): Oklab {
  const [r, g, b] = rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
/** OKLab → linear sRGB (unclamped: out of gamut reads < 0 or > 1). */
export function oklabToLinear(lab: readonly [number, number, number]): [number, number, number] {
  const [L, a, b] = lab;
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
/** sRGB hex → OKLCH. */
export function hexToOklch(hex: string): Oklch {
  const [L, a, b] = linearToOklab(linear(hex));
  const C = Math.hypot(a, b);
  const h = C < 1e-7 ? 0 : (Math.atan2(b, a) * 180) / Math.PI;
  return { L, C, h: h < 0 ? h + 360 : h };
}
/** Linear sRGB → sRGB hex (clamped to [0, 1]). */
function linearHex(rgb: readonly number[]): string {
  const enc = (v: number) => { const c = Math.min(1, Math.max(0, v)); return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055; };
  return `#${rgb.map((v) => Math.round(enc(v) * 255).toString(16).padStart(2, "0")).join("")}`;
}
/** OKLCH → sRGB hex, mapped into the sRGB gamut by lowering chroma at constant lightness and hue (never clipped). */
export function oklchToHex(L: number, C: number, h: number): string {
  const L0 = Math.min(1, Math.max(0, L)), hr = (h * Math.PI) / 180, ca = Math.cos(hr), sa = Math.sin(hr);
  const at = (c: number) => oklabToLinear([L0, c * ca, c * sa]);
  const inGamut = (rgb: readonly number[]) => rgb.every((v) => v >= -1e-6 && v <= 1 + 1e-6);
  let rgb = at(Math.max(0, C));
  if (!inGamut(rgb)) {
    let lo = 0, hi = Math.max(0, C);
    for (let i = 0; i < 28; i++) { const mid = (lo + hi) / 2; if (inGamut(at(mid))) lo = mid; else hi = mid; }
    rgb = at(lo);
  }
  return linearHex(rgb);
}

/** One hue band of the mineral book: OKLCH hue [from, to), the chroma ceiling and the lightness range it prints at. */
export interface MineralBand { from: number; to: number; cMax: number; l: readonly [number, number]; ink: string }
/**
 * The 360° OKLCH hue-banded mineral pigment book (Wave 3 W3-06 M2 closes the 100°–135° hole). Bands are OKLCH hue, not
 * HSL: the rose / magenta / red bands (330°–360°, 0°–35°) print muted suō, plum, terracotta and earth, and still pass
 * scarletSafe() after (H ≥ 36° or S ≤ 0.44, never isAlarmScarlet).
 */
export const MINERAL_PIGMENT_BANDS: readonly MineralBand[] = [
  { from: 0, to: 35, cMax: 0.085, l: [0.46, 0.66], ink: "suō / bengara rose-earth" },
  { from: 35, to: 70, cMax: 0.095, l: [0.48, 0.72], ink: "kaki / taisha terracotta" },
  { from: 70, to: 100, cMax: 0.105, l: [0.52, 0.78], ink: "ōdo yellow ochre" },
  { from: 100, to: 135, cMax: 0.085, l: [0.48, 0.7], ink: "uguisu olive" },
  { from: 135, to: 200, cMax: 0.095, l: [0.46, 0.7], ink: "rokushō verdigris" },
  { from: 200, to: 235, cMax: 0.085, l: [0.48, 0.72], ink: "asagi pale indigo" },
  { from: 235, to: 275, cMax: 0.11, l: [0.42, 0.72], ink: "ai / gunjō indigo" },
  { from: 275, to: 330, cMax: 0.09, l: [0.44, 0.7], ink: "murasaki / kikyō plum" },
  { from: 330, to: 360, cMax: 0.085, l: [0.46, 0.66], ink: "suō / ebicha plum-rose" },
];
/** Under this OKLCH chroma a colour is achromatic: it bypasses the band (black brands stay sumi, white stays paper). */
export const MINERAL_ACHROMATIC_C = 0.02;
/** The OKLCH lightness range of an achromatic brand field (a grey brand's cloth; sumi and pale canvas aside). */
export const MINERAL_NEUTRAL_L: readonly [number, number] = [0.42, 0.72];
/** The mineral band of an OKLCH hue (degrees, any turn). */
export function mineralBandFor(h: number): MineralBand {
  const hh = ((h % 360) + 360) % 360;
  return MINERAL_PIGMENT_BANDS.find((b) => hh >= b.from && hh < b.to) ?? MINERAL_PIGMENT_BANDS[0];
}
/** Hue (degrees) either side of a band edge over which the envelope holds both neighbours' law (8-bit hue drift). */
const MINERAL_EDGE_DEG = 2;
/**
 * The envelope at an OKLCH hue: its band's chroma ceiling and lightness range, and within MINERAL_EDGE_DEG of a band
 * edge the stricter of both neighbours (lower ceiling, intersected range), so an 8-bit hex or the firewall's small hue
 * turn can never land a pigment in a band whose law it breaks.
 */
export function mineralEnvelopeAt(h: number): { cMax: number; l: readonly [number, number] } {
  const near = [mineralBandFor(h - MINERAL_EDGE_DEG), mineralBandFor(h), mineralBandFor(h + MINERAL_EDGE_DEG)];
  return {
    cMax: Math.min(...near.map((b) => b.cMax)),
    l: [Math.max(...near.map((b) => b.l[0])), Math.min(...near.map((b) => b.l[1]))],
  };
}
/** Inward nudge per round (OKLCH units) and the rounds the printed-hex fit may take (8-bit drift is ~0.002). */
const MINERAL_FIT_STEP = 0.0008, MINERAL_FIT_ROUNDS = 8;
/**
 * The printed 8-bit hex held to the envelope it was aimed at (P2-07): an OKLCH target on the chroma ceiling or a
 * lightness bound can round just past it once quantised (luausd #97a76a printed C 0.08522, L 0.70085 over its
 * 0.085 / 0.70 caps), so the hex is re-measured and the aim nudged inward in tiny steps until the printed colour sits
 * strictly under the chroma ceiling and inside the lightness range of every band at both the aimed and the printed
 * hue (mineralEnvelopeAt: ±2° neighbours included), and (when firewalled) outside the One Scarlet guard.
 * `range` null: chroma only (the colour keeps its own lightness).
 */
function fitPrinted(out: string, L: number, C: number, h: number, range: readonly [number, number] | null, firewall: boolean): string {
  const print = (l: number, c: number) => (firewall ? scarletSafe(oklchToHex(l, c, h)) : oklchToHex(l, c, h));
  let aimL = L, aimC = C;
  for (let i = 1; i <= MINERAL_FIT_ROUNDS; i++) {
    const o = hexToOklch(out);
    const env = o.C < MINERAL_ACHROMATIC_C ? null : [mineralEnvelopeAt(h), mineralEnvelopeAt(o.h)];
    const cMax = env ? Math.min(env[0].cMax, env[1].cMax) : Infinity;
    const lo = range ? Math.max(range[0], ...(env ? env.map((e) => e.l[0]) : [])) : -Infinity;
    const hi = range ? Math.min(range[1], ...(env ? env.map((e) => e.l[1]) : [])) : Infinity;
    const scarlet = firewall && (isAlarmScarlet(out) || inScarletGuard(out));
    if (o.C <= cMax && o.L >= lo && o.L <= hi && !scarlet) return out;
    const step = MINERAL_FIT_STEP * i;
    if (o.C > cMax || scarlet) aimC = Math.max(0, Math.min(aimC, cMax === Infinity ? o.C : cMax) - step);
    if (o.L > hi) aimL -= o.L - hi + step;
    else if (o.L < lo) aimL += lo - o.L + step;
    out = print(Math.min(1, Math.max(0, aimL)), aimC);
  }
  return out;
}

/** A colour's chroma capped at its band's ceiling (OKLCH lightness and hue kept, the printed hex under it), not yet firewalled. */
function mineralChroma(hex: string): string {
  const { L, C, h } = hexToOklch(hex);
  if (C < MINERAL_ACHROMATIC_C) return hex.toLowerCase();
  const cap = mineralEnvelopeAt(h).cMax;
  return C <= cap ? hex.toLowerCase() : fitPrinted(oklchToHex(L, cap, h), L, cap, h, null, false);
}
/**
 * The mineral pigment envelope (P2-07, D3=A): the brand's OKLCH hue kept, its chroma capped and its lightness held in
 * its hue band (MINERAL_PIGMENT_BANDS), then the One Scarlet firewall (scarletSafe). Achromatic colours keep their
 * lightness (sumi stays sumi). `lightness` false keeps the colour's own lightness (trims, flags of a pale brand).
 */
export function mineralPigment(hex: string, opts: { lightness?: boolean } = {}): string {
  const { L, C, h } = hexToOklch(hex);
  if (C < MINERAL_ACHROMATIC_C) return scarletSafe(hex);
  const band = mineralEnvelopeAt(h);
  return firewalledAt(opts.lightness === false ? L : Math.min(Math.max(L, band.l[0]), band.l[1]), Math.min(C, band.cMax), h,
    opts.lightness === false ? null : band.l);
}
/**
 * OKLCH (L, C, h) through the One Scarlet firewall at the OKLCH lightness asked: scarletSafe lowers HSL saturation at
 * constant HSL lightness, which darkens a warm red-brown, so the target is re-aimed until the firewalled pigment
 * prints at L (a few steps; it can only take chroma out).
 */
function firewalledAt(L: number, C: number, h: number, range: readonly [number, number] | null = null): string {
  let aim = L, out = scarletSafe(oklchToHex(aim, C, h));
  for (let i = 0; i < 6; i++) {
    const dl = L - hexToOklch(out).L;
    if (Math.abs(dl) < 0.004) break;
    aim = Math.min(1, Math.max(0, aim + dl));
    out = scarletSafe(oklchToHex(aim, C, h));
  }
  // the 8-bit hex it actually prints, held strictly inside the envelope (fitPrinted)
  return fitPrinted(out, aim, C, h, range, true);
}

/**
 * A brand colour as woodblock field pigment: the mineral envelope (mineralPigment), then stood off the indigo seas
 * (lighter) and off Reserve Anchorage's linen (deeper), inside its band's lightness range; firewalled.
 */
export function brandFieldPigment(hex: string): string {
  const { L, C, h } = hexToOklch(hex);
  // an achromatic field (a mid / light grey brand that reached the field) holds the cloth's neutral range instead
  const grey = C < MINERAL_ACHROMATIC_C;
  const band = mineralEnvelopeAt(h);
  const l = grey ? MINERAL_NEUTRAL_L : band.l, c = grey ? C : Math.min(C, band.cMax);
  let lit = Math.min(Math.max(L, l[0]), l[1]);
  const at = (x: number) => firewalledAt(x, c, h, l);
  let out = grey ? at(lit) : mineralPigment(hex);
  const nearSea = (x: string) => INDIGO_SEAS.some((sea) => hexDistance(x, sea) < BRAND_SAIL.seaMinDist);
  while (nearSea(out) && lit < l[1]) { lit = Math.min(l[1], lit + 0.015); out = at(lit); }
  while (hexDistance(out, PEG_CLOTH_PALETTE.reserve) < BRAND_SAIL.reserveMinDist && lit > l[0]) {
    lit = Math.max(l[0], lit - 0.015); out = at(lit);
  }
  return out;
}
/** A secondary brand colour as trim pigment: its HSL value held in a wide range, the mineral chroma cap, firewalled. */
function trimPigment(hex: string, l: readonly [number, number] = BRAND_SAIL.trimL): string {
  const h = hexToHsl(hex);
  return scarletSafe(mineralChroma(hexOfHsl(h.hDeg, Math.min(h.s, BRAND_SAIL.maxSat), Math.min(Math.max(h.l, l[0]), l[1]))));
}
/** A bold shade of the field's own hue that stands off it: darker on light cloth, lighter on dark (mineral chroma). */
function contrastShade(field: string): string {
  const { hDeg, s, l } = hexToHsl(field);
  return scarletSafe(mineralChroma(hexOfHsl(hDeg, Math.min(s, BRAND_SAIL.maxSat), l >= 0.55 ? Math.max(0.15, l - 0.3) : Math.min(0.92, l + 0.32))));
}
/** CPU twin of the far chroma lift (linear luma mix, fleet-far.ts): the hex it prints. */
export function farChromaLift(hex: string, k = BRAND_SAIL.farChroma): string {
  return composedClothHex(hex, { lift: k });
}

const lumaOf = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** CPU twin of wbHue: a tint normalised to unit luminance (capped at 3), mixed `k` of the way from white. */
function hueOf(hex: string, k: number): [number, number, number] {
  const t = linear(hex), y = Math.max(lumaOf(t), 1e-3);
  return t.map((v) => 1 + (Math.min(v / y, 3) - 1) * k) as [number, number, number];
}
export interface ClothComposite {
  /** Chroma lift (linear luma mix): hover (HOVER_DYE_CHROMA) and far (FAR_BRAND_CHROMA) compose as (1 + h)(1 + f) − 1. */
  lift?: number;
  /** The sunlit ramp step: × WOODBLOCK_CLOTH_RAMP.sun and the sun tint (the moon's at night). */
  sun?: boolean;
  /** uNight: the night floor, the moonlit tint and the pull toward moonlit indigo. */
  night?: number;
  /** A uniform value scale (the shade / mid steps, the light received), applied in linear. */
  scale?: number;
  /** A hovered / selected hull: exempt from the night luminance cap. */
  selected?: boolean;
}
/**
 * CPU twin of the composed woodblock cloth (print.ts hbDyeChroma → hbFarCloth → woodblock-fleet.ts ramp / night),
 * sRGB hex in and out: what a dye prints as near, far, hovered, sunlit and by night. Values clamp to [0, 1].
 */
export function composedClothHex(hex: string, o: ClothComposite = {}): string {
  let c: number[] = linear(hex);
  const k = o.lift ?? 0, night = o.night ?? 0;
  if (k) { const y = lumaOf(c); c = c.map((v) => Math.max(0, y + (v - y) * (1 + k))); }
  if (o.sun) {
    const day = hueOf(WOODBLOCK_CLOTH.sun, WOODBLOCK_CLOTH_RAMP.sunHue), moon = hueOf(WB_NIGHT_CLOTH.moon, WOODBLOCK_CLOTH_RAMP.sunHue);
    c = c.map((v, i) => v * WOODBLOCK_CLOTH_RAMP.sun * (day[i] + (moon[i] - day[i]) * night));
  }
  if (night) {
    const dark = hexToHsl(hex).l < WB_NIGHT_CLOTH.darkL ? WB_NIGHT_CLOTH.dark : WB_NIGHT_CLOTH.floor;
    c = c.map((v) => v * (1 + (dark - 1) * night));
    c = wbNightIndigo(c as [number, number, number], night);
  }
  const s = o.scale ?? 1;
  c = c.map((v) => Math.min(1, Math.max(0, v * s)));
  if (night && !o.selected) {
    // Law 4: the unselected night sail's display luminance cap (WB_NIGHT_CLOTH.maxY)
    const y = lumaOf(c), cap = 1 + (Math.min(1, WB_NIGHT_CLOTH.maxY / Math.max(y, 1e-4)) - 1) * night;
    c = c.map((v) => v * cap);
  }
  const out = scratchColor.setRGB(c[0], c[1], c[2]);
  return `#${out.getHexString(THREE.SRGBColorSpace)}`;
}
/** CPU twin of the night cloth's pull toward moonlit indigo: wbAizuri(c, 1 − WB_NIGHT_CLOTH.indigo × night). */
export function wbNightIndigo(c: readonly [number, number, number], night: number): [number, number, number] {
  return aizuri(c, 1 - WB_NIGHT_CLOTH.indigo * night);
}
/**
 * The chroma lifts a brand cloth may take (texel 5 bit 128): the far lift and the hover / selected lift, alone or
 * composed, sunlit or not, must leave the colour outside the One Scarlet band, else the cloth takes no lift at all.
 */
export function chromaLiftSafe(hex: string): boolean {
  return clothScarletSafe(hex, [BRAND_SAIL.farChroma, HOVER_DYE_CHROMA, (1 + BRAND_SAIL.farChroma) * (1 + HOVER_DYE_CHROMA) - 1]);
}

/**
 * The brand cloth of one coin (v3): its field and trim (sRGB), before the motif and header are chosen. Primary and
 * secondary both pass scarletSafe(); `secondary` may be missing (a single hex or a hashed fallback colour).
 */
export function brandSailCloth(primary: string, secondary?: string | null): { cloth: string; accent: string } {
  const p = hexToHsl(primary);
  const sec = secondary && HEX6.test(secondary) ? secondary.toLowerCase() : null;
  const s = sec ? hexToHsl(sec) : null;
  if (p.l > BRAND_SAIL.paleL) {
    // pale / white brand: crisp off-white canvas, a bold motif in the secondary (else a deep shade of the brand, else sumi)
    const ink = s && s.l <= 0.72 && !isGrey(s) ? trimPigment(sec!, [0.22, 0.6])
      : !isGrey(p) ? scarletSafe(mineralChroma(hexOfHsl(p.hDeg, Math.min(p.s, BRAND_SAIL.maxSat), 0.42)))
        : s && s.l <= 0.6 ? trimPigment(sec!, [0.22, 0.5]) : SUMI_CLOTH;
    return { cloth: PALE_CANVAS, accent: ink };
  }
  if (isGrey(p)) {
    // grey / black brand: promote a chromatic secondary; else deep sumi ink with a bright cream motif
    if (s && isChromatic(s)) {
      const cloth = brandFieldPigment(sec!);
      const ink = p.l < 0.45 ? SUMI_CLOTH : contrastShade(cloth);
      return { cloth, accent: hexDistance(ink, cloth) < BRAND_SAIL.trimMinDist ? SAIL_CREAM : ink };
    }
    if (p.l < BRAND_SAIL.darkL) return { cloth: SUMI_CLOTH, accent: s && s.l >= 0.6 ? trimPigment(sec!) : SAIL_CREAM };
  }
  const cloth = brandFieldPigment(primary);
  let accent = sec ? trimPigment(sec) : contrastShade(cloth);
  if (hexDistance(accent, cloth) < BRAND_SAIL.trimMinDist) accent = contrastShade(cloth);
  return { cloth, accent };
}

/** Packs texel 5's w: motif (0..5) + 8 × header (0..4) + 64 × dark-cloth night floor + 128 × far chroma lift. */
export function packSailBits(motif: number, header: number, dark: boolean, farLift: boolean): number {
  return motif + 8 * header + (dark ? 64 : 0) + (farLift ? 128 : 0);
}

/**
 * The woodblock sail (mode 3): Titan livery, else the coin's brand cloth (brandSailCloth), the motif by coin hash and
 * the peg header for non-USD families. Reserve Anchorage: RESERVE_LINEN, zero brand tint (mode 1, no motif).
 */
export function woodblockSailDye(brandHex: string | null, family: string, opts: SailDyeOptions = {}): WoodblockSailDye {
  if (opts.reserve) {
    const linen = PEG_CLOTH_PALETTE.reserve;
    return { rgb: linear(linen), mode: 1, cloth: linen, accent: linen, motif: -1, header: 0, dark: false, farLift: false };
  }
  const titan = opts.titan ? TITAN_MINERAL_LIVERY[opts.titan] : undefined;
  const { cloth, accent } = titan ?? (brandHex && HEX6.test(brandHex)
    ? brandSailCloth(brandHex, opts.secondary)
    : { cloth: PEG_CLOTH_PALETTE[pegClothFor(family)], accent: SAIL_CREAM });
  const motif = titan?.motif ?? hash(`${opts.id ?? brandHex ?? family}#motif`) % SAIL_MOTIFS.length;
  const header = pegHeaderFor(family);
  const dark = hexToHsl(cloth).l < WB_NIGHT_CLOTH.darkL;
  // P2-07 Titan serenity: a Titan's bespoke livery keeps its calm, stately mineral poise near and far and hovered
  // (no chroma lift: her hover reads by the keyline and the kento ring, never a neon pop)
  const farLift = !titan && chromaLiftSafe(cloth) && chromaLiftSafe(accent);
  const [r, g, b] = linear(accent);
  return { rgb: linear(cloth), mode: 3, ext: [r, g, b, packSailBits(motif, header, dark, farLift)], cloth, accent, motif, header, dark, farLift };
}

/**
 * The sails' dye from the coin's brand colour (sRGB hex) → linear rgb + mode for the fleet shader:
 *   1 = dyed canvas: the brand hue at earth-pigment chroma (DYE_MAX_SAT), never neon, and lifted when very dark so the sails still read at night and
 *       in shadow (the lift is toward a lighter shade of the same hue, so it stays the brand);
 *   2 = a near-white brand: the canvas stays, banded in a deeper shade of the brand at the foot and leech;
 *   3 = (v3 press, given a family) woodblock brand cloth + motif (woodblockSailDye; `ext` = texel 5).
 */
export function sailDye(hex: string, family?: string, opts: SailDyeOptions = {}): SailPaint {
  if (woodblockPress) {
    if (family !== undefined) { const w = woodblockSailDye(hex, family, opts); return w.ext ? { rgb: w.rgb, mode: w.mode, ext: w.ext } : { rgb: w.rgb, mode: w.mode }; }
    hex = scarletSafe(hex);
  }
  const hsl = { h: 0, s: 0, l: 0 };
  scratchColor.set(hex).getHSL(hsl, THREE.SRGBColorSpace);
  const out = scratchColor;
  if (hsl.l > 0.8) {
    out.setHSL(hsl.h, Math.min(hsl.s, DYE_MAX_SAT), 0.42, THREE.SRGBColorSpace);
    return { rgb: [out.r, out.g, out.b], mode: 2 };
  }
  out.setHSL(hsl.h, Math.min(hsl.s, DYE_MAX_SAT), THREE.MathUtils.clamp(hsl.l, DYE_L[0], DYE_L[1]), THREE.SRGBColorSpace);
  return { rgb: [out.r, out.g, out.b], mode: 1 };
}

/** Every decorative hex the livery book can emit (the firewall test walks it). */
export function decorativeLiveryHexes(): string[] {
  return [
    ...Object.values(TOPSIDE), ...Object.values(TRIM), ...DECK,
    ...Object.values(PEG_CLOTH_PALETTE),
    ...Object.values(TITAN_MINERAL_LIVERY).flatMap((t) => [t.cloth, t.accent]),
    PALE_CANVAS, SUMI_CLOTH, SAIL_CREAM,
    ...Object.values(WOODBLOCK_FLEET_RIM), ...Object.values(WOODBLOCK_SHOALS_INVERSION),
  ];
}
