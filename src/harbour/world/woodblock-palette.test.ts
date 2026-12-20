import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  ALARM_SCARLET_BAND,
  DAWN_HORIZON_ROSE,
  DEWS_AIZURI_SAT,
  HORIZON_PAPER,
  NIGHT_HORIZON_INDIGO,
  NIGHT_LUMINANCE_LADDER,
  NIGHT_SNOW_MAX_Y,
  NOON_HORIZON_PEARL,
  PEG_CLOTH_PALETTE,
  WB_FINISHED_BEACON,
  WB_KEYLINE_MOOD_INK,
  WOODBLOCK_MOODS,
  WOODBLOCK_TOKENS,
  hexToHsl,
  hexToLinearRgb,
  hexToOklab,
  inWarmHueGuard,
  isAlarmScarlet,
  isAlarmScarletRgb,
  linearRgbToHex,
  linearToOklab,
  nightRungY,
  oklabToLinear,
  rgbToHsl,
} from "./woodblock-palette";
import { BLUE_HOUR_NIGHT, blendMood, blueHourShare, moodWeights } from "./woodblock-materials";

describe("woodblock-palette semantic firewall", () => {
  it("keeps canonical alarm scarlet inside the reserved band", () => {
    expect(isAlarmScarlet(ALARM_SCARLET_BAND.canonicalHex)).toBe(true);
    expect(isAlarmScarlet(ALARM_SCARLET_BAND.distressFlagHex)).toBe(true);
    // Reject the prints' legacy vermilion as decorative
    expect(isAlarmScarlet("#cd3924")).toBe(true);
    expect(isAlarmScarlet("#be2917")).toBe(true);
    expect(isAlarmScarletRgb(0xc9, 0x33, 0x28)).toBe(true);
    expect(isAlarmScarletRgb(0xe0, 0x70, 0x5e)).toBe(true);
    expect(isAlarmScarletRgb(0xc4, 0x82, 0x72)).toBe(false);
    expect(isAlarmScarletRgb(0x8c, 0x4a, 0x36)).toBe(false);
    expect(rgbToHsl(0xc9 / 255, 0x33 / 255, 0x28 / 255)).toEqual(hexToHsl("#c93328"));
  });

  it("P1 remediation: holds every decorative token, peg cloth and plate (storm and stale too) inside the One Warm-Hue rule", () => {
    // Bengara ochre DEFINES the guard's chroma line (S 0.4433, the earth red the warm hues are measured against) and is
    // baked into the archipelago's byte-identical assets: it is the one sanctioned warm earth, never a light or a sky.
    const exempt = new Set(["bengaraOchre"]);
    const all: [string, string][] = [
      ...Object.entries(WOODBLOCK_TOKENS).filter(([k]) => !exempt.has(k)).map(([k, h]) => [`WOODBLOCK_TOKENS.${k}`, h] as [string, string]),
      ...Object.entries(PEG_CLOTH_PALETTE).map(([k, h]) => [`PEG_CLOTH_PALETTE.${k}`, h] as [string, string]),
      ...Object.entries(WOODBLOCK_MOODS).flatMap(([m, pal]) => Object.entries(pal).map(([k, h]) => [`WOODBLOCK_MOODS.${m}.${k}`, h] as [string, string])),
    ];
    expect(all.length).toBeGreaterThan(80);
    for (const [name, hex] of all) {
      const { hDeg, s } = hexToHsl(hex);
      expect(isAlarmScarlet(hex), `${name} ${hex}`).toBe(false);
      expect(inWarmHueGuard(hex), `${name} ${hex} (H ${hDeg.toFixed(1)}°, S ${s.toFixed(3)}) breaks the warm-hue rule`).toBe(false);
    }
    // the retired pigments the rule caught (sun-disc edge, blossom, autumn ochre, sea dusk gold)
    for (const hex of ["#f0b78a", "#f5dcd0", "#855b30", "#c79046", "#f4c278"]) expect(inWarmHueGuard(hex), hex).toBe(true);
    expect(isAlarmScarlet(WOODBLOCK_TOKENS.bengaraOchre)).toBe(false);
    expect(hexToHsl(WOODBLOCK_TOKENS.bengaraOchre).s).toBeLessThan(0.445);
  });

  it("P1 remediation: prints the noon One Horizon as a cool pearl under ONE paper lift", () => {
    const pearl = new THREE.Color(NOON_HORIZON_PEARL), old = new THREE.Color("#f7ebd0");
    const Y = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    expect(WOODBLOCK_MOODS.noon.skyHorizon).toBe(NOON_HORIZON_PEARL);
    expect(Y(pearl)).toBeLessThan(Y(old) - 0.08);
    expect(pearl.b / pearl.r).toBeGreaterThan(old.b / old.r + 0.15);
    expect(hexToHsl(NOON_HORIZON_PEARL).s).toBeLessThan(0.25);
    // one paper lift, split between the SkySystem haze and the dome's foot wipe (the old pair was 0.35 + 0.32)
    expect(HORIZON_PAPER.haze + HORIZON_PAPER.foot).toBeLessThan(0.35);
  });

  it("enforces monotonic aizuri-e DEWS desaturation and night luminance ladder", () => {
    expect(DEWS_AIZURI_SAT.CALM).toBeGreaterThan(DEWS_AIZURI_SAT.WATCH);
    expect(DEWS_AIZURI_SAT.WATCH).toBeGreaterThan(DEWS_AIZURI_SAT.ALERT);
    expect(DEWS_AIZURI_SAT.ALERT).toBeGreaterThan(DEWS_AIZURI_SAT.WARNING);
    expect(DEWS_AIZURI_SAT.WARNING).toBeGreaterThan(DEWS_AIZURI_SAT.DANGER);

    expect(NIGHT_LUMINANCE_LADDER.beamLamp).toBe(1.0);
    expect(NIGHT_LUMINANCE_LADDER.beamShaft).toBeGreaterThan(NIGHT_LUMINANCE_LADDER.selectedShip);
    expect(NIGHT_LUMINANCE_LADDER.selectedShip).toBeGreaterThan(NIGHT_LUMINANCE_LADDER.civicDataFire);
    expect(NIGHT_LUMINANCE_LADDER.civicDataFire).toBeGreaterThan(NIGHT_LUMINANCE_LADDER.inhabitedWindow);
    expect(NIGHT_LUMINANCE_LADDER.inhabitedWindow).toBeGreaterThan(NIGHT_LUMINANCE_LADDER.decorativeLanternMax);
  });
});

describe("P1-05 four (+ Blue Hour) hour plates", () => {
  const hueGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

  it("pins the rose-pearl dawn horizon and One Warm-Hue guard examples", () => {
    // the verified rose-pearl dawn horizon: a warm hue held at Bengara chroma
    expect(WOODBLOCK_MOODS.dawn.skyHorizon).toBe(DAWN_HORIZON_ROSE);
    expect(DAWN_HORIZON_ROSE).toBe("#d8b9a8");
    expect(hexToHsl(DAWN_HORIZON_ROSE).s).toBeLessThanOrEqual(0.44);
    // the guard itself: the old dusk tint (34°) and a dawn rose above Bengara chroma are caught
    expect(inWarmHueGuard("#f5c17d")).toBe(true);
    expect(inWarmHueGuard("#e8a88e")).toBe(true);
  });

  it("keeps dawn and dusk distinct plates: pearl-rose vs saturated liquid gold", () => {
    const dawn = WOODBLOCK_MOODS.dawn, dusk = WOODBLOCK_MOODS.dusk;
    for (const k of ["inkShadow", "sunPlaneTint", "paperHighlight", "skyZenith", "skyHorizon", "seaMid", "contourCream"] as const) {
      expect(dawn[k], k).not.toBe(dusk[k]);
    }
    // dusk's gold is the stronger chroma on the lit plane and the horizon; dawn's horizon is the rosier, quieter hue
    expect(hexToHsl(dusk.sunPlaneTint).chroma).toBeGreaterThan(hexToHsl(dawn.sunPlaneTint).chroma * 1.5);
    expect(hexToHsl(dusk.skyHorizon).chroma).toBeGreaterThan(hexToHsl(dawn.skyHorizon).chroma);
    expect(hexToHsl(dawn.skyHorizon).hDeg).toBeLessThan(hexToHsl(dusk.skyHorizon).hDeg - 10);
    // the cool morning indigo zenith is not dusk's teal-Prussian one
    expect(hueGap(hexToHsl(dawn.skyZenith).hDeg, hexToHsl(dusk.skyZenith).hDeg)).toBeGreaterThan(15);
  });

  it("gives the blue hour its own cobalt plate between dusk and night", () => {
    const bh = WOODBLOCK_MOODS.blueHour, night = WOODBLOCK_MOODS.night, dusk = WOODBLOCK_MOODS.dusk;
    for (const k of ["skyZenith", "skyHorizon", "sunPlaneTint", "coolShadow"] as const) {
      const { hDeg } = hexToHsl(bh[k]);
      expect(hDeg, `blueHour.${k}`).toBeGreaterThan(200);
      expect(hDeg, `blueHour.${k}`).toBeLessThan(235);
    }
    const Y = (hex: string) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
    // its sky sits between dusk's and night's
    expect(Y(bh.skyHorizon)).toBeLessThan(Y(dusk.skyHorizon));
    expect(Y(bh.skyHorizon)).toBeGreaterThan(Y(night.skyHorizon));
    expect(Y(bh.skyZenith)).toBeGreaterThan(Y(night.skyZenith));
  });

  it("retires the bright #2175a1 cyan night horizon for a deep velvet indigo", () => {
    const n = WOODBLOCK_MOODS.night;
    expect(n.skyHorizon.toLowerCase()).not.toBe("#2175a1");
    expect(n.skyHorizon).toBe(NIGHT_HORIZON_INDIGO);
    const { hDeg, l } = hexToHsl(n.skyHorizon);
    expect(hDeg).toBeGreaterThan(205);   // indigo, not cyan (#2175a1 is 200.6°)
    expect(l).toBeLessThan(hexToHsl("#2175a1").l);
  });
});

describe("P1-05 the light clock's blue hour", () => {
  it("opens a brief blue hour between dusk and night (and before first light), the weights still summing to 1", () => {
    expect(moodWeights({ night: 0, sunY: 0.9, hour: 12 }).blueHour).toBe(0);
    expect(moodWeights({ night: 0.45, sunY: 0.02, hour: 19.7 }).blueHour).toBe(0);  // the dusk key keeps its plate
    expect(moodWeights({ night: 1, sunY: -0.3, hour: 23 }).blueHour).toBe(0);      // full night keeps its plate
    expect(moodWeights({ night: 0.85, sunY: -0.05, hour: 20.7 }).blueHour).toBeCloseTo(1, 6);
    expect(moodWeights({ night: 0.85, sunY: -0.05, hour: 4.9 }).blueHour).toBeCloseTo(1, 6);
    for (let i = 0; i <= 40; i++) {
      const night = i / 40;
      for (const hour of [5, 20]) {
        const w = moodWeights({ night, sunY: 0.05, hour, storm: 0.3, stale: 0.2 });
        expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
        expect(w.blueHour).toBeCloseTo(blueHourShare(night) * (1 - 0.3 * 0.85) * (1 - 0.2 * 0.8), 9);
      }
    }
    for (const n of BLUE_HOUR_NIGHT) expect(n).toBeGreaterThan(0.45);
  });
});

describe("P1-12 ratio-only Law 4 night ladder (Master §3)", () => {
  it("lists every rung as a ratio of the finished beacon B, in strict order", () => {
    const L = NIGHT_LUMINANCE_LADDER;
    expect(WB_FINISHED_BEACON).toBe(0.85);
    expect(L).toMatchObject({
      beamLamp: 1.0, selectedShip: 0.6, moonLit: 0.55, selectionRing: 0.5, civicDataFire: 0.42, hoverWash: 0.38,
      inhabitedWindow: 0.32, wickCore: 0.28, lanternHousing: 0.21, navLight: 0.21, toro: 0.205, outerPort: 0.18,
      waterReflection: 0.18, nightSnow: 0.16, stormCrest: 0.08, firefly: 0.07,
    });
    const order = [L.beamLamp, L.selectedShip, L.moonLit, L.selectionRing, L.civicDataFire, L.hoverWash, L.inhabitedWindow,
      L.wickCore, L.decorativeLanternMax, L.lanternHousing, L.toro, L.outerPort, L.nightSnow, L.stormCrest, L.firefly];
    for (let i = 1; i < order.length; i++) expect(order[i]!).toBeLessThan(order[i - 1]!);
    expect(L.lanternHousing).toBeLessThanOrEqual(0.235);
    expect(L.navLight).toBeLessThanOrEqual(0.235);
  });

  it("prints a rung at ratio × B, night snow capped at min(0.135, 0.16 B)", () => {
    expect(nightRungY("inhabitedWindow")).toBeCloseTo(0.32 * 0.85, 12);
    expect(nightRungY("beamLamp")).toBe(WB_FINISHED_BEACON);
    expect(nightRungY("nightSnow")).toBeCloseTo(Math.min(NIGHT_SNOW_MAX_Y, 0.16 * 0.85), 12);
    expect(nightRungY("nightSnow", 1)).toBe(NIGHT_SNOW_MAX_Y);
    expect(nightRungY("outerPort", 2)).toBeCloseTo(0.36, 12);
  });

  it("keeps every new warm lamp pigment out of One Scarlet (H >= 36°)", () => {
    for (const hex of ["#e6b25a", "#db9d3e", "#f2bb68", "#ffd38a"]) {
      expect(hexToHsl(hex).hDeg).toBeGreaterThanOrEqual(36);
      expect(isAlarmScarlet(hex)).toBe(false);
      expect(inWarmHueGuard(hex)).toBe(false);
    }
  });
});

describe("P1-A OKLab hour-plate transitions", () => {
  const moods = Object.keys(WOODBLOCK_MOODS) as (keyof typeof WOODBLOCK_MOODS)[];
  const hexOf = (c: THREE.Color) => `#${c.getHexString()}`;

  it("round-trips sRGB ↔ OKLab (white L = 1, grey achromatic)", () => {
    const w = hexToOklab("#ffffff");
    expect(w[0]).toBeCloseTo(1, 4);
    expect(Math.abs(w[1]) + Math.abs(w[2])).toBeLessThan(1e-3);
    const g = hexToOklab("#777777");
    expect(Math.abs(g[1]) + Math.abs(g[2])).toBeLessThan(1e-3);
    for (const hex of ["#092032", "#e6c27e", "#34506e", "#f4e6c4"]) {
      expect(linearRgbToHex(oklabToLinear(linearToOklab(hexToLinearRgb(hex))))).toBe(hex);
    }
  });

  it("returns a plate's own pigments at full weight", () => {
    for (const m of moods) {
      const res = blendMood({ [m]: 1 });
      for (const k of Object.keys(res) as (keyof typeof res)[]) {
        const want = new THREE.Color(WOODBLOCK_MOODS[m][k]);
        expect(Math.abs(res[k].r - want.r) + Math.abs(res[k].g - want.g) + Math.abs(res[k].b - want.b), `${m}.${k}`).toBeLessThan(2e-3);
      }
    }
  });

  it("keeps every blend of every mood pair, in 5 % steps, clear of the One Scarlet and the warm-hue guard", () => {
    let checked = 0;
    for (let i = 0; i < moods.length; i++) for (let j = i + 1; j < moods.length; j++) {
      for (let s = 0; s <= 20; s++) {
        const t = s / 20, res = blendMood({ [moods[i]!]: 1 - t, [moods[j]!]: t });
        for (const k of Object.keys(res) as (keyof typeof res)[]) {
          const hex = hexOf(res[k]);
          expect(isAlarmScarlet(hex), `${moods[i]}→${moods[j]} ${t} ${k} ${hex}`).toBe(false);
          expect(inWarmHueGuard(hex), `${moods[i]}→${moods[j]} ${t} ${k} ${hex}`).toBe(false);
          checked++;
        }
      }
    }
    expect(checked).toBe(((moods.length * (moods.length - 1)) / 2) * 21 * Object.keys(WOODBLOCK_MOODS.noon).length);
  });

  it("walks a dusk → night change through even OKLab lightness (no muddy linear-light dip)", () => {
    const L = (t: number) => linearToOklab([...blendMood({ dusk: 1 - t, night: t }).skyHorizon.toArray()] as [number, number, number])[0];
    const a = L(0), b = L(1);
    for (let s = 1; s < 20; s++) {
      const t = s / 20;
      expect(Math.abs(L(t) - (a + (b - a) * t))).toBeLessThan(0.02);
    }
  });

  it("gives every hour plate a legal enkin keyline ink: dark, cool or neutral, never scarlet", () => {
    for (const m of moods) {
      const hex = WB_KEYLINE_MOOD_INK[m];
      expect(isAlarmScarlet(hex), m).toBe(false);
      expect(inWarmHueGuard(hex), m).toBe(false);
      expect(hexToHsl(hex).l, m).toBeLessThan(0.25);
    }
    expect(WB_KEYLINE_MOOD_INK.noon).toBe(WOODBLOCK_TOKENS.inkKeyline);
  });
});
