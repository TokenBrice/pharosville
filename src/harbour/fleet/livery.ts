import * as THREE from "three";
import type { Family } from "./variants";
import { ALARM_SCARLET_BAND, hexToHsl, isAlarmScarlet, PEG_CLOTH_PALETTE, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "../world/woodblock-palette";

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
const DYE_L: [number, number] = [0.38, 0.62];

/**
 * E04 (O5-I5, ruling V3): her colours on a flag in the same earth pigment as her dyed cloth: the brand hue and
 * lightness kept, its chroma capped at DYE_MAX_SAT (linear rgb into `out`). The hovered / selected / searched hull's
 * flag flies the brand itself.
 */
export function flagPigment(hex: string, out = new THREE.Color()): THREE.Color {
  const hsl = { h: 0, s: 0, l: 0 };
  new THREE.Color(hex).getHSL(hsl, THREE.SRGBColorSpace);
  return out.setHSL(hsl.h, Math.min(hsl.s, DYE_MAX_SAT), hsl.l, THREE.SRGBColorSpace);
}

// ------------------------------------------------------------------------------------------------ woodblock (v3)

/**
 * Brand-Colored Sails (v3 woodblock press, Wave 1A). The sail field is the coin's OWN brand, printed as crisp
 * woodblock mineral pigment (BRAND_SAIL: chroma ≤ 0.62, lightness [0.40, 0.68], navies lifted off the indigo sea),
 * and its secondary brand colour prints one of six bold geometric motifs (SAIL_MOTIFS, ≥ 33 % of the cloth) chosen
 * by the coin's hash. Pale brands keep a crisp off-white canvas with a bold secondary motif; grey / black brands
 * promote a chromatic secondary, else print deep sumi ink with a bright cream motif. Every dyed sail carries a thin
 * cream border so dark cloth silhouettes against the dusk sea. Non-USD coins add a peg-currency header band
 * (PEG_CLOTH_PALETTE[family]) so the peg family still reads at a glance. The ten Titans wear bespoke brand-forward
 * liveries. Reserve Anchorage funds keep RESERVE_LINEN with zero brand tint. Nothing here may enter
 * isAlarmScarlet(): every primary AND secondary runs through scarletSafe().
 */
export type PegCloth = keyof typeof PEG_CLOTH_PALETTE;

export function pegClothFor(family: string, reserve = false): PegCloth {
  if (reserve) return "reserve";
  return family === "usd" || family === "eur" || family === "gold" || family === "fiat" || family === "other" ? family : "other";
}

/** Woodblock brand-cloth law (HSL on the sRGB brand). */
export const BRAND_SAIL = {
  maxSat: 0.62,
  l: [0.4, 0.68] as readonly [number, number],
  /** Navies and dark blues (hue band, degrees) keep at least `blueMinL` so they never sink into the indigo sea. */
  blueHue: [190, 260] as readonly [number, number],
  blueMinL: 0.46,
  /** Above this lightness a brand is "pale": crisp off-white canvas + a bold secondary motif. */
  paleL: 0.8,
  /** Achromatic: HSL saturation or RGB chroma under these. Dark achromatic: lightness under `darkL`. */
  greyS: 0.15, greyChroma: 0.08, darkL: 0.42,
  /** A secondary counts as chromatic (promotable) from here. */
  chromaticS: 0.25, chromaticChroma: 0.12,
  /** Trim (secondary motif) lightness range, and the least sRGB distance it keeps from the field. */
  trimL: [0.22, 0.9] as readonly [number, number],
  trimMinDist: 64,
  /** Far chroma lift (fleet-far.ts) applied to brand cloth when it keeps both colours outside the One Scarlet band. */
  farChroma: 0.15,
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
/** The dark-cloth night floor (shaders/woodblock-fleet.ts): dye lightness under `darkL` keeps `dark` of its day value. */
export const WB_NIGHT_CLOTH = { floor: 0.36, dark: 0.45, darkL: 0.45 } as const;

/**
 * The six bold geometric sail motifs (shaders/print.ts hbSailMotif), each covering ≥ 33 % of the cloth so it
 * survives the Atlas. Never a checker or quartered pattern: checks are the Shoals' distress signal.
 */
export const SAIL_MOTIFS = ["head-band", "foot-band", "two-panels", "three-panels", "diagonal", "frame"] as const;
export type SailMotif = (typeof SAIL_MOTIFS)[number];
/** Motif geometry in sail uv (u luff → leech, v head → foot). */
export const SAIL_MOTIF_GEOMETRY = { band: 0.36, panel: [0.32, 0.68] as readonly [number, number], frame: 0.11 } as const;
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
  titan_dai: { cloth: "#c99a45", accent: "#5a4630", motif: 1 },    // golden ochre & bronze foot band
  titan_usds: { cloth: "#2f6f6a", accent: "#d9b45a", motif: 3 },   // verdigris & warm-gold panel
  titan_rlusd: { cloth: "#2c4f8a", accent: "#8fd1c1", motif: 2 },  // cobalt & seafoam panels
  titan_usd1: { cloth: "#c8a65a", accent: "#f1ece0", motif: 5 },   // warm gilt & marble frame
  titan_xaut: { cloth: "#c8a24c", accent: "#6b5326", motif: 1 },   // bullion gold & umber foot band
  titan_usdg: { cloth: "#5d7344", accent: "#ece6d6", motif: 3 },   // laurel olive & bone-white panel
  titan_pyusd: { cloth: "#2d5d8c", accent: "#c3c8cc", motif: 0 },  // sapphire & silver head band
};

/** Woodblock night rim lights on cloth and hull: warm paper-gold toward the lamps, cool moon-cyan away. */
export const WOODBLOCK_FLEET_RIM = { warm: "#ffe7ab", cool: "#9ad2de" } as const;
/** Shoals figure-ground inversion: struck canvas and sumi hull against the luminous reef. */
export const WOODBLOCK_SHOALS_INVERSION = { canvas: "#2b3238", hull: "#14191d" } as const;

/**
 * The One Scarlet firewall for any decorative colour: inside the alarm band the saturation is lowered (hue and
 * lightness kept) until it sits at Bengara-ochre chroma, so a red-branded coin prints as red ochre, never as alarm.
 */
export function scarletSafe(hex: string): string {
  if (!isAlarmScarlet(hex)) return hex.toLowerCase();
  const { hDeg, l } = hexToHsl(hex);
  const c = new THREE.Color();
  for (let s = ALARM_SCARLET_BAND.minSaturation - 0.02; s >= 0; s -= 0.02) {
    c.setHSL(hDeg / 360, s, l, THREE.SRGBColorSpace);
    const out = `#${c.getHexString(THREE.SRGBColorSpace)}`;
    if (!isAlarmScarlet(out)) return out;
  }
  return WOODBLOCK_TOKENS.bengaraOchre;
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
  /** SAIL_MOTIFS index, peg header (0 none · 1 eur · 2 gold · 3 fiat · 4 other), dark-cloth night floor, far chroma lift. */
  motif: number; header: number; dark: boolean; farLift: boolean;
}
export interface SailDyeOptions { reserve?: boolean; titan?: string | null; secondary?: string | null; id?: string | null }

const HEX6 = /^#[0-9a-f]{6}$/i;
const hexOfHsl = (hDeg: number, s: number, l: number): string =>
  `#${new THREE.Color().setHSL(hDeg / 360, s, l, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace)}`;
/** sRGB distance (0..441) between two hexes. */
export function hexDistance(a: string, b: string): number {
  const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
  return Math.hypot(((x >> 16) & 255) - ((y >> 16) & 255), ((x >> 8) & 255) - ((y >> 8) & 255), (x & 255) - (y & 255));
}
const isGrey = (h: { s: number; chroma: number }) => h.s < BRAND_SAIL.greyS || h.chroma < BRAND_SAIL.greyChroma;
const isChromatic = (h: { s: number; chroma: number }) => h.s >= BRAND_SAIL.chromaticS && h.chroma >= BRAND_SAIL.chromaticChroma;

/** A brand colour as woodblock field pigment: chroma ≤ 0.62, lightness [0.40, 0.68] (navies ≥ 0.46), firewalled. */
export function brandFieldPigment(hex: string): string {
  const { hDeg, s, l } = hexToHsl(hex);
  let lo = BRAND_SAIL.l[0];
  if (hDeg >= BRAND_SAIL.blueHue[0] && hDeg <= BRAND_SAIL.blueHue[1] && s > 0.05) lo = Math.max(lo, BRAND_SAIL.blueMinL);
  const sat = Math.min(s, BRAND_SAIL.maxSat);
  let lit = Math.min(Math.max(l, lo), BRAND_SAIL.l[1]);
  let out = scarletSafe(hexOfHsl(hDeg, sat, lit));
  // stand off the indigo sea (lighter) and off the Reserve Anchorage linen (deeper), inside the lightness range
  const nearSea = (c: string) => INDIGO_SEAS.some((sea) => hexDistance(c, sea) < BRAND_SAIL.seaMinDist);
  while (nearSea(out) && lit < BRAND_SAIL.l[1]) { lit = Math.min(BRAND_SAIL.l[1], lit + 0.02); out = scarletSafe(hexOfHsl(hDeg, sat, lit)); }
  while (hexDistance(out, PEG_CLOTH_PALETTE.reserve) < BRAND_SAIL.reserveMinDist && lit > BRAND_SAIL.l[0]) {
    lit = Math.max(BRAND_SAIL.l[0], lit - 0.02); out = scarletSafe(hexOfHsl(hDeg, sat, lit));
  }
  return out;
}
/** A secondary brand colour as trim pigment: the same chroma cap over a wider value range, firewalled. */
function trimPigment(hex: string, l: readonly [number, number] = BRAND_SAIL.trimL): string {
  const h = hexToHsl(hex);
  return scarletSafe(hexOfHsl(h.hDeg, Math.min(h.s, BRAND_SAIL.maxSat), Math.min(Math.max(h.l, l[0]), l[1])));
}
/** A bold shade of the field's own hue that stands off it: darker on light cloth, lighter on dark. */
function contrastShade(field: string): string {
  const { hDeg, s, l } = hexToHsl(field);
  return scarletSafe(hexOfHsl(hDeg, Math.min(s, BRAND_SAIL.maxSat), l >= 0.55 ? Math.max(0.15, l - 0.3) : Math.min(0.92, l + 0.32)));
}
/** CPU twin of the far chroma lift (linear luma mix, fleet-far.ts): the hex it prints. */
export function farChromaLift(hex: string, k = BRAND_SAIL.farChroma): string {
  const [r, g, b] = linear(hex), y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const c = new THREE.Color(...[r, g, b].map((v) => Math.min(1, Math.max(0, y + (v - y) * (1 + k)))) as [number, number, number]);
  return `#${c.getHexString(THREE.SRGBColorSpace)}`;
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
      : !isGrey(p) ? scarletSafe(hexOfHsl(p.hDeg, Math.min(p.s, BRAND_SAIL.maxSat), 0.42))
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
  const farLift = !isAlarmScarlet(farChromaLift(cloth)) && !isAlarmScarlet(farChromaLift(accent));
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
  new THREE.Color(hex).getHSL(hsl, THREE.SRGBColorSpace);
  const out = new THREE.Color();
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
