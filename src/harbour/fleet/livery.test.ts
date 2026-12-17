import { describe, expect, it } from "vitest";
import * as THREE from "three";
import brandColors from "../../../data/brand-colors.json";
import crests from "../../../public/harbour/crests.json";
import { ALARM_SCARLET_BAND, hexToHsl, isAlarmScarlet, PEG_CLOTH_PALETTE, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import {
  BRAND_SAIL, brandFieldPigment, composedClothHex, HOVER_DYE_CHROMA, inScarletGuard, SCARLET_GUARD, scarletSafe, brandSailCloth, DECK, DYE_MAX_SAT, farChromaLift, hexDistance, INDIGO_SEAS, linear, liveryFor,
  flagPigment, hexToOklch, linearToOklab, MINERAL_ACHROMATIC_C, MINERAL_NEUTRAL_L, MINERAL_PIGMENT_BANDS, mineralBandFor, mineralEnvelopeAt, mineralPigment, oklabToLinear, oklchToHex,
  packSailBits, PALE_CANVAS, PEG_HEADER_FAMILIES, pegHeaderFor, SAIL_CREAM, SAIL_MOTIF_GEOMETRY, SAIL_MOTIFS, sailDye, sailMotifAt,
  setWoodblockLivery, SUMI_CLOTH, TITAN_MINERAL_LIVERY, TOPSIDE, TRIM, WB_NIGHT_CLOTH, WOODBLOCK_SHOALS_INVERSION, woodblockSailDye, type WoodblockSailDye,
} from "./livery";
import { BRAND_CLOTH_GLSL } from "./shaders/print";
import { FAR_BRAND_CHROMA } from "./fleet-far";
import { TITANS } from "./titans";
import { Bunting } from "./bunting";

const ids = Array.from({ length: 400 }, (_, i) => `coin-${i}`);
/** OKLCH tolerances for an 8-bit hex and the firewall's HSL step (scarletSafe) after the envelope. */
const C_EPS = 0.004, L_EPS = 0.02;
/**
 * The envelope's (L, C) law on one output: chroma under its own hue band's ceiling, lightness in the band the envelope
 * applied (the input's), or the output's when the firewall's HSL step carried the hue across a band edge.
 */
function expectInBand(input: string, out: string, label: string, opts: { lightness?: boolean } = {}): void {
  const o = hexToOklch(out);
  if (o.C < MINERAL_ACHROMATIC_C) return;
  const bin = mineralBandFor(hexToOklch(input).h), bout = mineralBandFor(o.h);
  expect(o.C, `${label} ${out} C`).toBeLessThanOrEqual(Math.min(bin.cMax, bout.cMax) + C_EPS);
  if (opts.lightness === false) return;
  expect(o.L, `${label} ${out} L`).toBeGreaterThanOrEqual(Math.min(bin.l[0], bout.l[0]) - L_EPS);
  expect(o.L, `${label} ${out} L`).toBeLessThanOrEqual(Math.max(bin.l[1], bout.l[1]) + L_EPS);
}

describe("liveryFor", () => {
  it("is deterministic per coin and valid", () => {
    for (const id of ids.slice(0, 50)) {
      const a = liveryFor(id, "usd"), b = liveryFor(id, "usd");
      expect(a).toEqual(b);
      expect(TOPSIDE[a.topside]).toBeDefined();
      expect(TRIM[a.stripe]).toBeDefined();
      expect(DECK[a.deck]).toBeDefined();
      if (a.roof) expect(TRIM[a.roof]).toBeDefined();
    }
  });

  it("keeps the family silhouettes legible across decorative variations", () => {
    expect(new Set(ids.map((id) => liveryFor(id, "usd").topside))).toEqual(new Set(["cedar", "oak", "pitch"]));
    for (const id of ids.slice(0, 50)) {
      expect(liveryFor(id, "gold")).toMatchObject({ topside: "pitch", stripe: "brass" });
      expect(liveryFor(id, "other")).toMatchObject({ topside: "lightOak", stripe: "pitch" });
      for (const family of ["usd", "eur", "fiat"]) {
        const { topside, stripe } = liveryFor(id, family);
        expect(stripe).toBe("cream");
        expect(linear(TRIM[stripe])[1]).toBeGreaterThan(4 * linear(TOPSIDE[topside])[1]);
      }
    }
  });

  it("falls back to the usd pot for an unknown family", () => {
    expect(liveryFor("x", "martian")).toEqual(liveryFor("x", "usd"));
  });
});

describe("linear", () => {
  it("decodes sRGB hex", () => {
    expect(linear("#FFFFFF")).toEqual([1, 1, 1]);
    expect(linear("#000000")).toEqual([0, 0, 0]);
    expect(linear("#808080")[0]).toBeCloseTo(0.2159, 3);
  });
});

describe("sailDye", () => {
  const lum = (c: [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  it("dyes in the brand hue", () => {
    const d = sailDye("#274a81");
    expect(d.mode).toBe(1);
    expect(d.rgb[2]).toBeGreaterThan(d.rgb[0]);
  });
  it("lifts near-black brands so the sails still read", () => {
    const d = sailDye("#0a0a0a");
    expect(d.mode).toBe(1);
    expect(lum(d.rgb)).toBeGreaterThan(lum(linear("#505050")));
  });
  const hslOf = (rgb: [number, number, number]) => {
    const o = { h: 0, s: 0, l: 0 };
    new THREE.Color(rgb[0], rgb[1], rgb[2]).getHSL(o, THREE.SRGBColorSpace);
    return o;
  };
  it("caps chroma at earth-pigment strength but keeps the brand hue", () => {
    for (const hex of ["#ff0000", "#00c853", "#2962ff", "#ff00ff", "#ffd600", "#26a17b", "#f7931a"]) {
      const src = { h: 0, s: 0, l: 0 };
      new THREE.Color(hex).getHSL(src, THREE.SRGBColorSpace);
      const d = hslOf(sailDye(hex).rgb);
      expect(d.s).toBeLessThanOrEqual(DYE_MAX_SAT + 0.01);
      const dh = Math.abs(d.h - src.h);
      expect(Math.min(dh, 1 - dh)).toBeLessThan(0.01);
    }
  });
  it("keeps adjacent brand hues apart (hue order survives the cap)", () => {
    const hues = [0, 30, 60, 120, 180, 210, 240, 270, 300].map((h) => {
      const c = new THREE.Color().setHSL(h / 360, 0.9, 0.5, THREE.SRGBColorSpace);
      return hslOf(sailDye(`#${c.getHexString(THREE.SRGBColorSpace)}`).rgb).h * 360;
    });
    for (let i = 1; i < hues.length; i++) expect(hues[i] - hues[i - 1]).toBeGreaterThan(20);
  });
  it("keeps canvas for near-white brands, with a deeper band colour", () => {
    const d = sailDye("#f4f4f2");
    expect(d.mode).toBe(2);
    expect(lum(d.rgb)).toBeLessThan(0.3);
  });
});

// ------------------------------------------------------------------------------------------------ v3 brand sails (Wave 1A)

const BRANDS = Object.entries(brandColors as Record<string, string>).map(([id, v]) => {
  const [primary, secondary] = v.split("|");
  return { id, primary, secondary: secondary ?? null };
});
const FAMILIES = ["usd", "eur", "gold", "fiat", "other"];
type BrandEntry = (typeof BRANDS)[number];
const dyeMemo = new Map<string, WoodblockSailDye>();
const clothMemo = new Map<string, ReturnType<typeof brandSailCloth>>();
function brandDye(b: BrandEntry): WoodblockSailDye {
  const key = `${b.primary}|${b.secondary ?? ""}|${b.id}`;
  let hit = dyeMemo.get(key);
  if (!hit) { hit = woodblockSailDye(b.primary, "usd", { secondary: b.secondary, id: b.id }); dyeMemo.set(key, hit); }
  return hit;
}
function brandCloth(b: BrandEntry): ReturnType<typeof brandSailCloth> {
  const key = `${b.primary}|${b.secondary ?? ""}`;
  let hit = clothMemo.get(key);
  if (!hit) { hit = brandSailCloth(b.primary, b.secondary); clothMemo.set(key, hit); }
  return hit;
}

describe("woodblock brand sails (v3, Wave 1A)", () => {
  it("prints every brand in the book outside the One Scarlet band, primary AND secondary, near and far", () => {
    expect(BRANDS.length).toBeGreaterThan(500);
    for (const b of BRANDS) {
      const w = brandDye(b);
      expect(w.mode, b.id).toBe(3);
      expect(isAlarmScarlet(w.cloth), `${b.id} cloth ${w.cloth}`).toBe(false);
      expect(isAlarmScarlet(w.accent), `${b.id} accent ${w.accent}`).toBe(false);
      if (w.farLift) {
        expect(isAlarmScarlet(farChromaLift(w.cloth)), `${b.id} far cloth`).toBe(false);
        expect(isAlarmScarlet(farChromaLift(w.accent)), `${b.id} far accent`).toBe(false);
      }
    }
    // a full hue sweep of both colours, too
    for (let h = 0; h < 360; h += 6) for (const l of [0.25, 0.5, 0.7, 0.9]) {
      const hex = `#${new THREE.Color().setHSL(h / 360, 1, l, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace)}`;
      const w = woodblockSailDye(hex, "usd", { secondary: hex === "#ffffff" ? null : "#e0301e" });
      expect(isAlarmScarlet(w.cloth) || isAlarmScarlet(w.accent), hex).toBe(false);
    }
  });

  it("dyes the field in OKLCH mineral pigment: chroma under its hue band's ceiling, lightness in its band (P2-07)", () => {
    for (const b of BRANDS) {
      const src = hexToHsl(b.primary);
      if (src.l > BRAND_SAIL.paleL || src.s < BRAND_SAIL.greyS || src.chroma < BRAND_SAIL.greyChroma) continue;
      expectInBand(b.primary, brandFieldPigment(b.primary), b.id);
    }
    // the brand stays the brand: its OKLCH hue is kept (outside the scarlet fold), and its HSL hue stays close
    for (const hex of ["#2775ca", "#26a17b", "#8a2be2", "#f5ac37"]) {
      const pig = brandFieldPigment(hex);
      const a = hexToOklch(hex).h, b = hexToOklch(pig).h;
      expect(Math.min(Math.abs(a - b), 360 - Math.abs(a - b)), hex).toBeLessThan(3);
      const ha = hexToHsl(hex).hDeg, hb = hexToHsl(pig).hDeg;
      expect(Math.min(Math.abs(ha - hb), 360 - Math.abs(ha - hb)), hex).toBeLessThan(12);
    }
  });

  it("stands every brand field off the indigo seas and off Reserve Anchorage's linen", () => {
    for (const b of BRANDS) {
      const { cloth } = brandCloth(b);
      for (const sea of INDIGO_SEAS) expect(hexDistance(cloth, sea), `${b.id} ${cloth} vs sea ${sea}`).toBeGreaterThanOrEqual(BRAND_SAIL.seaMinDist);
      expect(hexDistance(cloth, PEG_CLOTH_PALETTE.reserve), `${b.id} ${cloth} vs linen`).toBeGreaterThanOrEqual(BRAND_SAIL.reserveMinDist);
      expect(cloth).not.toBe(PEG_CLOTH_PALETTE.reserve);
    }
    for (const hex of [PALE_CANVAS, SUMI_CLOTH, SAIL_CREAM]) expect(isAlarmScarlet(hex)).toBe(false);
    expect(hexDistance(PALE_CANVAS, PEG_CLOTH_PALETTE.reserve)).toBeGreaterThanOrEqual(BRAND_SAIL.reserveMinDist);
  });

  it("keeps a bold secondary motif that stands off the field", () => {
    for (const b of BRANDS) {
      const { cloth, accent } = brandCloth(b);
      expect(hexDistance(cloth, accent), `${b.id} ${cloth}/${accent}`).toBeGreaterThanOrEqual(BRAND_SAIL.trimMinDist);
    }
    // a missing secondary (single hex / hashed fallback) derives a contrasting shade of the brand
    const solo = brandSailCloth("#2775ca", null);
    expect(hexDistance(solo.cloth, solo.accent)).toBeGreaterThanOrEqual(BRAND_SAIL.trimMinDist);
    expect(brandSailCloth("#2775ca", "not-a-hex")).toEqual(solo);
  });

  it("pale brands: crisp off-white canvas, a bold (≥ 30 %) coloured motif, never the reserve linen", () => {
    for (const [p, s] of [["#ffffff", "#0052ff"], ["#f5f5f5", null], ["#fafafa", "#eeeeee"], ["#fff3e0", "#ff6d00"]] as const) {
      const w = woodblockSailDye(p, "usd", { secondary: s, id: p });
      expect(w.cloth).toBe(PALE_CANVAS);
      expect(w.cloth).not.toBe(PEG_CLOTH_PALETTE.reserve);
      expect(hexDistance(w.accent, PALE_CANVAS), `${p}|${s}`).toBeGreaterThan(90);
      expect(isAlarmScarlet(w.accent)).toBe(false);
      expect(motifCoverage(w.motif)).toBeGreaterThanOrEqual(0.3);
    }
  });

  it("grey / black brands promote a chromatic secondary, else print sumi ink with a bright cream motif", () => {
    const usde = brandSailCloth("#242424", "#3d3d3d");
    expect(usde).toEqual({ cloth: SUMI_CLOTH, accent: SAIL_CREAM });
    expect(brandSailCloth("#4a4a4a", "#7d7d7d").cloth).toBe(SUMI_CLOTH);   // PYUSD
    expect(brandSailCloth("#5c5c5c", "#8f8f8f").cloth).toBe(SUMI_CLOTH);   // BlackRock
    const promoted = brandSailCloth("#1a1a1a", "#00a3ff");
    expect(promoted.cloth).toBe(brandFieldPigment("#00a3ff"));
    expect(hexDistance(promoted.cloth, promoted.accent)).toBeGreaterThanOrEqual(BRAND_SAIL.trimMinDist);
    // sumi stays apart from the Shoals' struck canvas (the distress inversion)
    expect(hexDistance(SUMI_CLOTH, WOODBLOCK_SHOALS_INVERSION.canvas)).toBeGreaterThan(30);
  });

  it("flags dark cloth for the night floor (Law 4: a higher multiplier, never emissive)", () => {
    expect(WB_NIGHT_CLOTH.dark).toBeGreaterThan(WB_NIGHT_CLOTH.floor);
    expect(WB_NIGHT_CLOTH.dark).toBeLessThanOrEqual(0.5);
    const dark = woodblockSailDye("#242424", "usd", { secondary: "#3d3d3d" });
    expect(dark.dark).toBe(true);
    expect(Math.floor(dark.ext![3] / 64) % 2).toBe(1);
    const light = woodblockSailDye("#f5ac37", "usd");
    expect(hexToHsl(light.cloth).l).toBeGreaterThanOrEqual(WB_NIGHT_CLOTH.darkL);
    expect(light.dark).toBe(false);
    expect(Math.floor(light.ext![3] / 64) % 2).toBe(0);
  });

  it("packs texel 5: trim rgb, motif + 8 × header + 64 × dark + 128 × far lift", () => {
    expect(packSailBits(5, 4, true, true)).toBe(5 + 32 + 64 + 128);
    for (const b of BRANDS.slice(0, 80)) for (const fam of FAMILIES) {
      const w = woodblockSailDye(b.primary, fam, { secondary: b.secondary, id: b.id });
      const bits = w.ext![3];
      expect(bits % 8).toBe(w.motif);
      expect(Math.floor(bits / 8) % 8).toBe(w.header);
      expect(Math.floor(bits / 128) % 2).toBe(w.farLift ? 1 : 0);
      linear(w.accent).forEach((v, i) => expect(w.ext![i]).toBeCloseTo(v, 9));
    }
  });

  it("chooses the motif by coin hash: deterministic, all six in use", () => {
    const motifs = BRANDS.map((b) => brandDye(b).motif);
    expect(new Set(motifs)).toEqual(new Set([0, 1, 2, 3, 4, 5]));
    for (const b of BRANDS.slice(0, 20)) {
      expect(woodblockSailDye(b.primary, "usd", { id: b.id }).motif).toBe(woodblockSailDye(b.primary, "eur", { id: b.id }).motif);
    }
    // no motif dominates (each roughly a sixth)
    for (let m = 0; m < 6; m++) expect(motifs.filter((x) => x === m).length / motifs.length).toBeGreaterThan(0.1);
  });

  it("USD sails are pure brand; non-USD coins carry the peg-currency header band", () => {
    expect(pegHeaderFor("usd")).toBe(0);
    expect(PEG_HEADER_FAMILIES.map(pegHeaderFor)).toEqual([1, 2, 3, 4]);
    expect(pegHeaderFor("chf")).toBe(pegHeaderFor("other"));
    expect(woodblockSailDye("#2775ca", "usd").header).toBe(0);
    expect(woodblockSailDye("#2775ca", "eur").header).toBe(1);
    expect(woodblockSailDye("#2775ca", "gold").header).toBe(2);
  });

  it("Reserve Anchorage keeps RESERVE_LINEN with zero brand tint", () => {
    const r = woodblockSailDye("#2775ca", "usd", { reserve: true, secondary: "#ffcc00" });
    expect(r.cloth).toBe(PEG_CLOTH_PALETTE.reserve);
    expect(r.accent).toBe(PEG_CLOTH_PALETTE.reserve);
    expect(r.mode).toBe(1);
    expect(r.ext).toBeUndefined();
    expect(r.rgb).toEqual(linear(PEG_CLOTH_PALETTE.reserve));
  });

  it("the press off leaves the v2 dye untouched; on, a family prints brand cloth (mode 3 + texel 5)", () => {
    setWoodblockLivery(false);
    expect(sailDye("#2775ca", "usd", { secondary: "#ffcc00" })).toEqual(sailDye("#2775ca"));
    expect(sailDye("#2775ca").ext).toBeUndefined();
    setWoodblockLivery(true);
    try {
      const d = sailDye("#2775ca", "usd", { secondary: "#ffcc00", id: "x" });
      expect(d.mode).toBe(3);
      expect(d.ext).toHaveLength(4);
      expect(d.rgb).toEqual(linear(brandFieldPigment("#2775ca")));
    } finally {
      setWoodblockLivery(false);
    }
  });
});

// ------------------------------------------------------------------------------------------------ Gate 1 committee fixes

const lumaY = (hex: string) => { const c = linear(hex); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };

describe("One Scarlet firewall through sun, far lift and hover (Gate 1 blocker)", () => {
  it("guards a buffered hue band at Bengara-ochre chroma: [335°..360°) ∪ [0°..35°], S ≤ 0.44", () => {
    expect(SCARLET_GUARD.minHueDeg).toBe(335);
    expect(SCARLET_GUARD.maxHueDeg).toBe(35);
    expect(SCARLET_GUARD.minHueDeg).toBeLessThan(ALARM_SCARLET_BAND.minHueDeg);
    expect(SCARLET_GUARD.maxHueDeg).toBeGreaterThan(ALARM_SCARLET_BAND.maxHueDeg);
    expect(SCARLET_GUARD.maxSaturation).toBeLessThanOrEqual(0.44);
    // the views-01 offender and the 347°–349° hues the old firewall missed
    for (const hex of ["#bb3933", "#c93328", "#e0301e", "#c4304f", "#b8324a", "#d23a55"]) {
      const out = scarletSafe(hex);
      expect(inScarletGuard(out), `${hex} → ${out}`).toBe(false);
      expect(isAlarmScarlet(out), `${hex} → ${out}`).toBe(false);
      expect(hexToHsl(out).s, `${hex} → ${out}`).toBeLessThanOrEqual(SCARLET_GUARD.maxSaturation + 0.005);
    }
    // hue and lightness kept (a red brand prints as red ochre)
    const ochre = hexToHsl(scarletSafe("#e0301e")), src = hexToHsl("#e0301e");
    expect(Math.abs(ochre.hDeg - src.hDeg)).toBeLessThan(3);
    expect(Math.abs(ochre.l - src.l)).toBeLessThan(0.02);
    expect(isAlarmScarlet(WOODBLOCK_TOKENS.bengaraOchre)).toBe(false);
  });

  it("P0-06: closes the 335°–345° crimson-rose leak (klarnausd, sparkusdc, meusd print outside the guard)", () => {
    for (const id of ["klarnausd-klarna", "sparkusdc-spark", "meusd-mezo"]) {
      const b = BRANDS.find((x) => x.id === id);
      expect(b, id).toBeDefined();
      // the raw brand hex sits in the widened guard band (the old 345° edge let it through) ...
      const { hDeg } = hexToHsl(b!.primary);
      expect(hDeg, id).toBeGreaterThanOrEqual(335);
      expect(hDeg, id).toBeLessThan(345);
      expect(inScarletGuard(b!.primary), id).toBe(true);
      // ... and the firewall clamps it, and every printed cloth, out of it
      expect(inScarletGuard(scarletSafe(b!.primary)), id).toBe(false);
      for (const fam of FAMILIES) {
        const w = woodblockSailDye(b!.primary, fam, { secondary: b!.secondary, id });
        for (const hex of [w.cloth, w.accent]) expect(inScarletGuard(hex), `${id}/${fam} ${hex}`).toBe(false);
      }
    }
  });

  it("P0-06: every chain crest field prints outside the One Scarlet (Tron is Bengara red ochre, not crimson)", () => {
    const chains = (crests as unknown as { chains: Record<string, { color: string }> }).chains;
    expect(chains.tron.color.toLowerCase()).toBe("#944e3d");
    for (const [slug, c] of Object.entries(chains)) {
      expect(isAlarmScarlet(c.color), slug).toBe(false);
      expect(inScarletGuard(c.color), slug).toBe(false);
    }
  });

  it("sweeps all brands: 0 / N composed near, far, hovered, sunlit and night cloth enter the One Scarlet band", () => {
    expect(BRANDS.length).toBeGreaterThanOrEqual(549);
    const hover = HOVER_DYE_CHROMA, far = FAR_BRAND_CHROMA, both = (1 + hover) * (1 + far) - 1;
    const offenders = new Set<string>();
    for (const b of BRANDS) {
      const w = brandDye(b);
      // a cloth without the lift bit prints without far or hover lift (fleet-far.ts hbSailLift)
      const lifts = w.farLift ? [0, far, hover, both] : [0];
      for (const hex of [w.cloth, w.accent]) {
        for (const lift of lifts) for (const sun of [false, true]) for (const night of [0, 0.5, 1]) {
          for (let scale = 1; scale > 0.04; scale -= 0.05) {
            const out = composedClothHex(hex, { lift, sun, night, scale });
            if (isAlarmScarlet(out)) offenders.add(`${b.id} ${hex} lift ${lift} sun ${sun} night ${night} → ${out}`);
          }
        }
        // the field and trim themselves sit at Bengara-ochre chroma in the guard band
        expect(inScarletGuard(hex), `${b.id} ${hex}`).toBe(false);
      }
    }
    expect([...offenders].slice(0, 10)).toEqual([]);
    // the views-01 red sail beside USDC (usat-tether) now prints red ochre, sunlit and far
    const usat = BRANDS.find((b) => b.id === "usat-tether");
    if (usat) {
      const w = brandDye(usat);
      for (const hex of [w.cloth, w.accent]) expect(isAlarmScarlet(composedClothHex(hex, { sun: true, lift: w.farLift ? both : 0 }))).toBe(false);
    }
  });

  it("keeps the hue sweep clear for any primary and a scarlet secondary", () => {
    for (let h = 300; h < 420; h += 2) for (const S of [0.45, 0.62, 1]) for (const l of [0.25, 0.45, 0.6, 0.7]) {
      const hex = `#${new THREE.Color().setHSL((h % 360) / 360, S, l, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace)}`;
      const w = woodblockSailDye(hex, "usd", { secondary: "#e0301e" });
      for (const c of [w.cloth, w.accent]) for (const sun of [false, true]) for (const scale of [1, 0.7, 0.45, 0.3, 0.2]) {
        expect(isAlarmScarlet(composedClothHex(c, { sun, scale })), `${hex} ${c}`).toBe(false);
      }
    }
  });
});

// ------------------------------------------------------------------------------------------------ P2-07 OKLCH envelope

const oklchHex = (L: number, C: number, h: number) => oklchToHex(L, C, h);
const hslHex = (h: number, s: number, l: number) => `#${new THREE.Color().setHSL(h / 360, s, l, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace)}`;
const hueGap = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };

describe("P2-07 360° OKLCH hue-banded mineral pigment envelope (D3=A)", () => {
  it("converts sRGB ↔ OKLab ↔ OKLCH exactly (CSS Color 4 reference values, 8-bit round trip)", () => {
    const red = hexToOklch("#ff0000");
    expect(red.L).toBeCloseTo(0.62796, 4);
    expect(red.C).toBeCloseTo(0.25768, 4);
    expect(red.h).toBeCloseTo(29.2339, 2);
    const blue = hexToOklch("#0000ff");
    expect(blue.L).toBeCloseTo(0.45201, 4);
    expect(blue.h).toBeCloseTo(264.052, 2);
    expect(hexToOklch("#ffffff").L).toBeCloseTo(1, 6);
    expect(hexToOklch("#ffffff").C).toBeLessThan(1e-6);
    expect(hexToOklch("#000000").L).toBe(0);
    for (const rgb of [[0.2, 0.5, 0.8], [1, 0, 0], [0.04, 0.9, 0.31]] as const) {
      const back = oklabToLinear(linearToOklab(rgb));
      back.forEach((v, i) => expect(v).toBeCloseTo(rgb[i], 6));
    }
    for (let i = 0; i < 400; i++) {
      const hex = `#${((i * 2654435761) >>> 8 & 0xffffff).toString(16).padStart(6, "0")}`;
      const o = hexToOklch(hex);
      expect(oklchToHex(o.L, o.C, o.h), hex).toBe(hex);
    }
    // out of gamut: chroma comes down at constant lightness and hue (never a clipped channel's hue swing)
    const g = hexToOklch(oklchToHex(0.6, 0.4, 130));
    expect(g.L).toBeCloseTo(0.6, 2);
    expect(hueGap(g.h, 130)).toBeLessThan(1);
  });

  it("covers the full circle with contiguous bands at Edo mineral strength", () => {
    expect(MINERAL_PIGMENT_BANDS[0].from).toBe(0);
    expect(MINERAL_PIGMENT_BANDS.at(-1)!.to).toBe(360);
    for (let i = 1; i < MINERAL_PIGMENT_BANDS.length; i++) expect(MINERAL_PIGMENT_BANDS[i].from).toBe(MINERAL_PIGMENT_BANDS[i - 1].to);
    for (const b of MINERAL_PIGMENT_BANDS) {
      expect(b.cMax).toBeLessThanOrEqual(0.11);
      expect(b.l[0]).toBeGreaterThanOrEqual(0.42);
      expect(b.l[1]).toBeLessThanOrEqual(0.78);
    }
    // the Wave 3 hole: 100°–135° uguisu / olive (the 22 neon-lime and chartreuse brands)
    expect(mineralBandFor(100)).toMatchObject({ from: 100, to: 135, cMax: 0.085, l: [0.48, 0.7] });
    expect(mineralBandFor(134.9).from).toBe(100);
    // rose / magenta (330°–360°, 0°–35°) muted suō / plum; ai indigo, rokushō verdigris, ōdo ochre, murasaki plum
    for (const h of [330, 345, 359.9, 0, 20, 34.9]) expect(mineralBandFor(h).cMax, `${h}°`).toBeLessThanOrEqual(0.085);
    expect(mineralBandFor(264).cMax).toBeLessThanOrEqual(0.11);
    expect(mineralBandFor(160).cMax).toBeLessThanOrEqual(0.095);
    expect(mineralBandFor(85).cMax).toBeLessThanOrEqual(0.105);
    expect(mineralBandFor(300).cMax).toBeLessThanOrEqual(0.09);
    expect(mineralBandFor(-10)).toBe(mineralBandFor(350));
    expect(mineralBandFor(370)).toBe(mineralBandFor(10));
  });

  it("sweeps 360° hues (1° near band and scarlet edges, 5° elsewhere) × 3 chroma levels: every pigment and sail is mineral, outside the guard and the One Scarlet", () => {
    const edges = [
      ...MINERAL_PIGMENT_BANDS.map((b) => b.from),
      SCARLET_GUARD.minHueDeg, SCARLET_GUARD.maxHueDeg,
      ALARM_SCARLET_BAND.minHueDeg, ALARM_SCARLET_BAND.maxHueDeg,
    ];
    const hues = Array.from({ length: 360 }, (_, h) => h).filter((h) => h % 5 === 0 || edges.some((e) => hueGap(h, e) <= 3));
    let n = 0;
    for (const h of hues) for (const C of [0.06, 0.14, 0.32]) for (const L of [0.3, 0.62, 0.9]) {
      const hex = oklchHex(L, C, h);
      if (hexToOklch(hex).C < MINERAL_ACHROMATIC_C) continue;
      const out = mineralPigment(hex);
      expect(isAlarmScarlet(out), `${hex} → ${out}`).toBe(false);
      expect(inScarletGuard(out), `${hex} → ${out}`).toBe(false);
      expectInBand(hex, out, `${h}° C${C} L${L}`);
      // hue identity: the coin's OKLCH hue survives (the firewall may turn a red a few degrees toward ochre)
      if (C >= 0.06 && hexToOklch(out).C > 0.03) expect(hueGap(hexToOklch(out).h, hexToOklch(hex).h), `${hex} → ${out}`).toBeLessThan(12);
      n++;
    }
    expect(n).toBeGreaterThan(hues.length * 7);
    // the same hue × 3 saturation sweep through the sail book (field and trim, both pass the envelope)
    for (const h of hues) for (const S of [0.45, 0.75, 1]) {
      const hex = hslHex(h, S, 0.5), sec = hslHex((h + 137) % 360, S, 0.45);
      const w = woodblockSailDye(hex, "usd", { secondary: sec, id: hex });
      for (const out of [w.cloth, w.accent]) {
        expect(isAlarmScarlet(out), `${hex} → ${out}`).toBe(false);
        expect(inScarletGuard(out), `${hex} → ${out}`).toBe(false);
      }
      expectInBand(hex, w.cloth, `cloth ${h}° S${S}`);
      const a = hexToOklch(w.accent);
      if (a.C >= MINERAL_ACHROMATIC_C) expect(a.C, `accent ${h}° S${S} ${w.accent}`).toBeLessThanOrEqual(mineralBandFor(a.h).cMax + C_EPS);
    }
  });

  it("prints every brand in the book as mineral pigment: zero neon lime, zero neon magenta (field AND trim)", () => {
    for (const b of BRANDS) {
      const w = brandDye(b);
      for (const out of [w.cloth, w.accent]) {
        const o = hexToOklch(out);
        if (o.C >= MINERAL_ACHROMATIC_C) expect(o.C, `${b.id} ${out}`).toBeLessThanOrEqual(mineralBandFor(o.h).cMax + C_EPS);
      }
    }
  });

  it("regressions: klarnausd, sparkusdc (rose-crimson) print muted suō; cgusd, syzusd (neon lime) print rokushō / uguisu", () => {
    const brand = (id: string) => BRANDS.find((x) => x.id === id)!;
    expect(brand("klarnausd-klarna").primary.toLowerCase()).toBe("#fa2e65");
    expect(brand("sparkusdc-spark").primary.toLowerCase()).toBe("#bf0333");
    expect(brand("cgusd-cygnus-finance").primary.toLowerCase()).toBe("#01f764");
    expect(brand("syzusd-yuzu").primary.toLowerCase()).toBe("#81de2f");
    for (const id of ["klarnausd-klarna", "sparkusdc-spark", "cgusd-cygnus-finance", "syzusd-yuzu", "autousd-auto-finance", "deusd-elixir", "mantrausd-mantra"]) {
      const b = brand(id);
      expect(b, id).toBeDefined();
      for (const fam of FAMILIES) {
        const w = woodblockSailDye(b.primary, fam, { secondary: b.secondary, id });
        for (const out of [w.cloth, w.accent]) {
          expect(isAlarmScarlet(out), `${id}/${fam} ${out}`).toBe(false);
          expect(inScarletGuard(out), `${id}/${fam} ${out}`).toBe(false);
        }
        expectInBand(b.primary, w.cloth, `${id}/${fam}`);
      }
    }
    // klarnausd #fa2e65 (OKLCH 12.6°, C 0.234) → the Wave 2 table's muted rose #bb787f, hue kept
    const klarna = brandFieldPigment("#fa2e65"), k = hexToOklch(klarna);
    expect(klarna).toBe("#bb787f");
    expect(k.C).toBeLessThanOrEqual(0.085 + C_EPS);
    expect(hueGap(k.h, hexToOklch("#fa2e65").h)).toBeLessThan(3);
    // sparkusdc #bf0333 → a deep plum-rose earth, never crimson
    const spark = hexToOklch(brandFieldPigment("#bf0333"));
    expect(spark.C).toBeLessThanOrEqual(0.085 + C_EPS);
    expect(hexToHsl(brandFieldPigment("#bf0333")).s).toBeLessThanOrEqual(SCARLET_GUARD.maxSaturation + 0.005);
    // syzusd #81de2f sits in the 100°–135° uguisu band: C ≤ 0.085, L ∈ [0.48, 0.70]
    const yuzu = hexToOklch(brandFieldPigment("#81de2f"));
    expect(mineralBandFor(hexToOklch("#81de2f").h).from).toBe(100);
    expect(yuzu.C).toBeLessThanOrEqual(0.085 + C_EPS);
    expect(yuzu.L).toBeGreaterThanOrEqual(0.48 - L_EPS);
    expect(yuzu.L).toBeLessThanOrEqual(0.7 + L_EPS);
    // cgusd #01f764 (C 0.248) → rokushō verdigris: C ≤ 0.095, L ≤ 0.70, still green
    const cg = hexToOklch(brandFieldPigment("#01f764"));
    expect(cg.C).toBeLessThanOrEqual(0.095 + C_EPS);
    expect(cg.L).toBeLessThanOrEqual(0.7 + L_EPS);
    expect(hueGap(cg.h, 148)).toBeLessThan(4);
  });

  it("holds every real brand's PRINTED 8-bit hex strictly inside its envelope (no 8-bit rounding past a cap)", () => {
    /** strict: chroma under the ceiling and lightness inside the range of every band at the aimed and printed hue */
    const strict = (input: string, out: string, label: string, lightness: readonly [number, number] | null) => {
      expect(isAlarmScarlet(out), `${label} ${out}`).toBe(false);
      expect(inScarletGuard(out), `${label} ${out}`).toBe(false);
      const o = hexToOklch(out);
      if (o.C < MINERAL_ACHROMATIC_C) {
        if (lightness) expect(o.L, `${label} ${out} L`).toBeGreaterThanOrEqual(lightness[0]);
        if (lightness) expect(o.L, `${label} ${out} L`).toBeLessThanOrEqual(lightness[1]);
        return;
      }
      const envs = [mineralEnvelopeAt(hexToOklch(input).h), mineralEnvelopeAt(o.h)];
      for (const e of envs) {
        expect(o.C, `${label} ${out} C`).toBeLessThanOrEqual(e.cMax);
        if (!lightness) continue;
        expect(o.L, `${label} ${out} L`).toBeGreaterThanOrEqual(e.l[0]);
        expect(o.L, `${label} ${out} L`).toBeLessThanOrEqual(e.l[1]);
      }
    };
    let n = 0;
    for (const b of BRANDS) {
      const pin = hexToOklch(b.primary);
      if (pin.C < MINERAL_ACHROMATIC_C) continue;
      strict(b.primary, mineralPigment(b.primary), `${b.id} pigment`, [0, 1]);
      strict(b.primary, mineralPigment(b.primary, { lightness: false }), `${b.id} pigment (own L)`, null);
      strict(b.primary, brandFieldPigment(b.primary), `${b.id} field`, [0, 1]);
      const w = brandDye(b);
      strict(b.primary, w.cloth, `${b.id} cloth`, [0, 1]);
      n++;
    }
    expect(n).toBeGreaterThan(400);
    // the reviewer's case: luausd-lumi-finance's pigment printed #97a76a (C 0.08522, L 0.70085), just past 0.085 / 0.70
    const lumi = BRANDS.find((x) => x.id === "luausd-lumi-finance")!;
    const out = mineralPigment(lumi.primary), o = hexToOklch(out);
    expect(out).not.toBe("#97a76a");
    expect(mineralBandFor(o.h).from).toBe(100);
    expect(o.C).toBeLessThanOrEqual(0.085);
    expect(o.L).toBeLessThanOrEqual(0.7);
    expect(o.L).toBeGreaterThan(0.69);
    expect(hueGap(o.h, hexToOklch(lumi.primary).h)).toBeLessThan(3);
    // an achromatic brand field holds the neutral range
    for (const grey of ["#111111", "#808080", "#eeeeee"]) {
      const g = hexToOklch(brandFieldPigment(grey));
      expect(g.L, grey).toBeGreaterThanOrEqual(MINERAL_NEUTRAL_L[0] - 0.02);
      expect(g.L, grey).toBeLessThanOrEqual(MINERAL_NEUTRAL_L[1] + 0.02);
    }
  });

  it("lowers the far lift to 0.04 (a distant cluster harmonises like ink, not confetti)", () => {
    expect(BRAND_SAIL.farChroma).toBeCloseTo(0.04, 9);
    expect(FAR_BRAND_CHROMA).toBeCloseTo(0.04, 9);
  });

  it("Titan serenity: bespoke liveries inside the mineral book, no far or hover chroma pop", () => {
    for (const [key, l] of Object.entries(TITAN_MINERAL_LIVERY)) {
      for (const hex of [l.cloth, l.accent]) {
        const o = hexToOklch(hex);
        if (o.C >= MINERAL_ACHROMATIC_C) expect(o.C, `${key} ${hex}`).toBeLessThanOrEqual(mineralBandFor(o.h).cMax + C_EPS);
        expect(inScarletGuard(hex), `${key} ${hex}`).toBe(false);
      }
      const w = woodblockSailDye("#2775ca", "usd", { titan: key });
      expect(w.farLift, key).toBe(false);
      expect(Math.floor(w.ext![3] / 128) % 2, key).toBe(0);
    }
    // Reserve Anchorage: linen, no tint, no lift
    expect(woodblockSailDye("#fa2e65", "usd", { reserve: true }).farLift).toBe(false);
  });

  it("bunting dresses a hull in her mineral pigment on the v3 press (no raw red or neon brand), v2 untouched", () => {
    const bunting = new Bunting(new THREE.MeshBasicMaterial());
    const raw = new THREE.Color("#e0301e");
    expect(bunting.pigment(raw)).toBe(raw);
    setWoodblockLivery(true);
    try {
      for (const hex of ["#e0301e", "#c8282e", "#fa2e65", "#01f764", "#81de2f"]) {
        const out = `#${bunting.pigment(new THREE.Color(hex)).getHexString(THREE.SRGBColorSpace)}`;
        expect(out, hex).toBe(mineralPigment(hex));
        expect(isAlarmScarlet(out), `${hex} → ${out}`).toBe(false);
        expect(inScarletGuard(out), `${hex} → ${out}`).toBe(false);
      }
      // cached per brand: the same colour object frame after frame (zero per-frame allocation)
      expect(bunting.pigment(new THREE.Color("#e0301e"))).toBe(bunting.pigment(new THREE.Color("#e0301e")));
    } finally {
      setWoodblockLivery(false);
      bunting.dispose();
    }
  });

  it("flags fly the same mineral pigment on the v3 press; the v2 flag dye is untouched", () => {
    const v2 = flagPigment("#fa2e65").getHexString(THREE.SRGBColorSpace);
    setWoodblockLivery(true);
    try {
      for (const hex of ["#fa2e65", "#01f764", "#81de2f", "#2775ca", "#ffffff", "#1a1a1a"]) {
        expect(`#${flagPigment(hex).getHexString(THREE.SRGBColorSpace)}`, hex).toBe(mineralPigment(hex));
      }
    } finally {
      setWoodblockLivery(false);
    }
    expect(flagPigment("#fa2e65").getHexString(THREE.SRGBColorSpace)).toBe(v2);
  });
});

describe("Law 4 night sails (Gate 1 blocker)", () => {
  it("lowers the night floor and caps an unselected sail's luminance at 0.15 linear Y, under the inhabited windows", () => {
    expect(WB_NIGHT_CLOTH.floor).toBeCloseTo(0.2, 9);
    expect(WB_NIGHT_CLOTH.dark).toBeCloseTo(0.26, 9);
    expect(WB_NIGHT_CLOTH.maxY).toBeLessThanOrEqual(0.15);
    let maxY = 0;
    for (const b of BRANDS) {
      const w = brandDye(b);
      for (const hex of [w.cloth, w.accent, PALE_CANVAS, SAIL_CREAM, PEG_CLOTH_PALETTE.reserve]) {
        maxY = Math.max(maxY, lumaY(composedClothHex(hex, { sun: true, night: 1 })));
      }
    }
    // 8-bit quantisation of the twin's output only
    expect(maxY).toBeLessThanOrEqual(WB_NIGHT_CLOTH.maxY + 0.003);
    // a selected sail is exempt from the cap but still non-emissive (the floor only scales it down)
    const sel = lumaY(composedClothHex(PALE_CANVAS, { sun: true, night: 1, selected: true }));
    expect(sel).toBeGreaterThan(WB_NIGHT_CLOTH.maxY);
    expect(sel).toBeLessThan(lumaY(composedClothHex(PALE_CANVAS, { sun: true })));
  });

  it("pulls night chroma toward moonlit indigo: a saturated green or violet sail loses its chroma by night", () => {
    for (const brand of ["#1fbf5a", "#26a17b", "#7b3fe4", "#8a2be2", "#f5ac37"]) {
      const w = woodblockSailDye(brand, "usd", { id: brand });
      const day = hexToHsl(composedClothHex(w.cloth, { sun: true })), night = hexToHsl(composedClothHex(w.cloth, { sun: true, night: 1, selected: true }));
      // (P2-07: the mineral envelope already holds the day cloth near half its old chroma, so the ratio is looser)
      expect(night.chroma, brand).toBeLessThan(day.chroma * 0.7);
      expect(night.s, brand).toBeLessThan(0.6);
    }
    // the moonlit sun step is cool: the pale canvas reads blue of neutral by night, warm by day
    const dayC = linear(composedClothHex(PALE_CANVAS, { sun: true })), nightC = linear(composedClothHex(PALE_CANVAS, { sun: true, night: 1, selected: true }));
    expect(dayC[0]).toBeGreaterThan(dayC[2]);
    expect(nightC[2]).toBeGreaterThan(nightC[0]);
  });
});

describe("Titan brand-forward liveries", () => {
  it("dresses all ten titans in brand-forward cloth outside the One Scarlet band and off the reserve linen", () => {
    expect(Object.keys(TITAN_MINERAL_LIVERY).sort()).toEqual(Object.values(TITANS).sort());
    for (const [key, l] of Object.entries(TITAN_MINERAL_LIVERY)) {
      for (const hex of [l.cloth, l.accent]) {
        expect(isAlarmScarlet(hex), `${key} ${hex}`).toBe(false);
        expect(hexDistance(hex, PEG_CLOTH_PALETTE.reserve), `${key} ${hex}`).toBeGreaterThan(14);
      }
      expect(hexDistance(l.cloth, PEG_CLOTH_PALETTE.reserve), key).toBeGreaterThanOrEqual(BRAND_SAIL.reserveMinDist);
      expect(hexDistance(l.cloth, l.accent), key).toBeGreaterThanOrEqual(BRAND_SAIL.trimMinDist);
      expect(l.motif).toBeGreaterThanOrEqual(0);
      expect(l.motif).toBeLessThan(SAIL_MOTIFS.length);
      // the brand colour is overridden by the titan book, scarlet input or not
      const w = woodblockSailDye("#c93328", "usd", { titan: key, secondary: "#ff0000" });
      expect([w.cloth, w.accent, w.motif, w.mode]).toEqual([l.cloth, l.accent, l.motif, 3]);
    }
    expect(TITAN_MINERAL_LIVERY.titan_usdt.cloth).toBe("#2f7a64");
    expect(TITAN_MINERAL_LIVERY.titan_usdc.cloth).toBe("#274a81");
    expect(TITAN_MINERAL_LIVERY.titan_pyusd.cloth).toBe("#2d5d8c");
  });
});

describe("sail motifs", () => {
  it("six bold geometric motifs, each covering ≥ 33 % of the cloth", () => {
    expect(SAIL_MOTIFS).toHaveLength(6);
    for (let m = 0; m < SAIL_MOTIFS.length; m++) {
      const cover = motifCoverage(m);
      expect(cover, SAIL_MOTIFS[m]).toBeGreaterThanOrEqual(0.33);
      expect(cover, SAIL_MOTIFS[m]).toBeLessThanOrEqual(0.67);
    }
  });

  it("never prints a checker or quartered pattern (checks are the Shoals' distress)", () => {
    for (let m = 0; m < SAIL_MOTIFS.length; m++) {
      // quadrant coverage: a checker / quarter has its diagonal quadrants alike and the other diagonal opposite
      const q = [[0, 0], [0.5, 0], [0, 0.5], [0.5, 0.5]].map(([u0, v0]) => motifCoverage(m, u0, v0, 0.5));
      const checker = Math.abs(q[0] - q[3]) < 0.1 && Math.abs(q[1] - q[2]) < 0.1 && Math.abs(q[0] - q[1]) > 0.8;
      expect(checker, SAIL_MOTIFS[m]).toBe(false);
      // and no motif alternates more than twice along any row or column (a band, panel, half or frame)
      for (let i = 0; i < 16; i++) {
        const t = (i + 0.5) / 16;
        expect(transitions((x) => sailMotifAt(m, x, t)), `${SAIL_MOTIFS[m]} row`).toBeLessThanOrEqual(2);
        expect(transitions((x) => sailMotifAt(m, t, x)), `${SAIL_MOTIFS[m]} col`).toBeLessThanOrEqual(2);
      }
    }
    expect(BRAND_CLOTH_GLSL).not.toMatch(/checker|chequer|quarter/i);
    expect(BRAND_CLOTH_GLSL).not.toMatch(/mod\(floor\(su/);
  });

  it("the GLSL motif geometry is the CPU twin's", () => {
    const g = SAIL_MOTIF_GEOMETRY;
    for (const v of [g.band, 1 - g.band, g.panel[0], g.panel[1], g.frame]) expect(BRAND_CLOTH_GLSL).toContain(v.toFixed(3));
  });
});

function motifCoverage(m: number, u0 = 0, v0 = 0, span = 1): number {
  const n = 64;
  let on = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) on += sailMotifAt(m, u0 + ((i + 0.5) / n) * span, v0 + ((j + 0.5) / n) * span);
  return on / (n * n);
}
function transitions(f: (x: number) => number): number {
  let last = f(0.005), n = 0;
  for (let i = 1; i < 200; i++) { const v = f((i + 0.5) / 200); if (v !== last) n++; last = v; }
  return n;
}
