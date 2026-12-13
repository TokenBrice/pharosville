import * as THREE from "three";
import type { Family } from "./variants";
import { ALARM_SCARLET_BAND, hexToHsl, isAlarmScarlet, PEG_CLOTH_PALETTE, WOODBLOCK_TOKENS } from "../world/woodblock-palette";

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

/**
 * The sails' dye from the coin's brand colour (sRGB hex) → linear rgb + mode for the fleet shader:
 *   1 = dyed canvas: the brand hue at earth-pigment chroma (DYE_MAX_SAT), never neon, and lifted when very dark so the sails still read at night and
 *       in shadow (the lift is toward a lighter shade of the same hue, so it stays the brand);
 *   2 = a near-white brand: the canvas stays, banded in a deeper shade of the brand at the foot and leech.
 */
export function sailDye(hex: string, family?: string): { rgb: [number, number, number]; mode: 1 | 2 } {
  if (woodblockPress) {
    if (family !== undefined) { const w = woodblockSailDye(hex, family); return { rgb: w.rgb, mode: w.mode }; }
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

// ------------------------------------------------------------------------------------------------ woodblock (v3)

/**
 * Peg-Family 6-Pigment Cloth Book (v3 woodblock press). The sail field is the coin's PEG FAMILY, not its brand:
 * ~85 % USD supply becomes one serene kinari linen and the eye finds EUR indigo, gold ochre, fiat celadon, sumi
 * "other" and bonded reserve linen by family alone. The brand survives as the mon-crest emblem accent
 * (scarletSafe). The ten Titans keep bespoke mineral liveries. Nothing here may enter isAlarmScarlet().
 */
export type PegCloth = keyof typeof PEG_CLOTH_PALETTE;

export function pegClothFor(family: string, reserve = false): PegCloth {
  if (reserve) return "reserve";
  return family === "usd" || family === "eur" || family === "gold" || family === "fiat" || family === "other" ? family : "other";
}

/** The ten Titans' mineral liveries: cloth + emblem accent, all outside the One Scarlet band. */
export const TITAN_MINERAL_LIVERY: Readonly<Record<string, { cloth: string; accent: string }>> = {
  titan_usdt: { cloth: "#e9e3cf", accent: "#2f7a64" },   // ivory & emerald-jade
  titan_usdc: { cloth: "#e8e4d8", accent: "#243f63" },   // marble & navy
  titan_usde: { cloth: "#3b3e43", accent: "#b9bec4" },   // obsidian & satin silver
  titan_dai: { cloth: "#c99a45", accent: "#5a4630" },    // golden ochre & bronze
  titan_usds: { cloth: "#e6d3a6", accent: "#2f6f6a" },   // palace linen & verdigris
  titan_rlusd: { cloth: "#2c4f8a", accent: "#8fd1c1" },  // cobalt & seafoam
  titan_usd1: { cloth: "#d9c08a", accent: "#f1ece0" },   // gilt & marble
  titan_xaut: { cloth: "#c8a24c", accent: "#6b5326" },   // bullion gold & umber
  titan_usdg: { cloth: "#ece6d6", accent: "#6f7d4a" },   // bone white & laurel olive
  titan_pyusd: { cloth: "#2d5d8c", accent: "#c3c8cc" },  // sapphire & silver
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

/** Live press mode (set by the v3 archipelago): sailDye() then prints peg cloth when it is given a family. */
let woodblockPress = false;
export function setWoodblockLivery(on: boolean): void { woodblockPress = on; }
export function woodblockLiveryActive(): boolean { return woodblockPress; }

export interface WoodblockSailDye { rgb: [number, number, number]; mode: 1 | 2; cloth: string; accent: string }

/** The woodblock sail: Titan mineral cloth, else the peg cloth; the brand only as a firewalled emblem accent. */
export function woodblockSailDye(brandHex: string | null, family: string, opts: { reserve?: boolean; titan?: string | null } = {}): WoodblockSailDye {
  const titan = opts.titan ? TITAN_MINERAL_LIVERY[opts.titan] : undefined;
  const cloth = titan?.cloth ?? PEG_CLOTH_PALETTE[pegClothFor(family, opts.reserve)];
  const accent = titan?.accent ?? (brandHex ? scarletSafe(`#${flagPigment(brandHex).getHexString(THREE.SRGBColorSpace)}`) : WOODBLOCK_TOKENS.inkKeyline);
  // pale cloth (kinari, reserve linen, ivory Titans) keeps the canvas with the brand-banded leech (mode 2)
  const { l } = hexToHsl(cloth);
  const rgb = linear(l > 0.8 ? accent : cloth);
  return { rgb, mode: l > 0.8 ? 2 : 1, cloth, accent };
}

/** Every decorative hex the livery book can emit (the firewall test walks it). */
export function decorativeLiveryHexes(): string[] {
  return [
    ...Object.values(TOPSIDE), ...Object.values(TRIM), ...DECK,
    ...Object.values(PEG_CLOTH_PALETTE),
    ...Object.values(TITAN_MINERAL_LIVERY).flatMap((t) => [t.cloth, t.accent]),
    ...Object.values(WOODBLOCK_FLEET_RIM), ...Object.values(WOODBLOCK_SHOALS_INVERSION),
  ];
}
