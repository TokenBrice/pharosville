import { describe, expect, it } from "vitest";
import {
  crestDensity, OCEAN_SURFACE, OCEAN_SURFACE_WOODBLOCK, stormChopWeight, WB_BEAM_REACH, WB_BOW_BANDS, WB_BOW_FEET_DEG, WB_FLASH_PATH,
  WB_NIGHT_REFLECTION_CAP, WB_STORM_CHOP,
} from "./shaders/surface";
import { psiAvgReachM, PSI_REACH_M, seaReadingKnown } from "./ocean-system";
import { RAINBOW_BANDS } from "../weather/rainbow";
import { reachForScore } from "../readings/bind";
import { inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";
import { SEA_STATES } from "./waves";
import type { HarbourModel } from "../model/types";

/** Text of the woodblock sea between two markers (the first occurrence of each). */
const slice = (a: string, b: string) => {
  const i = OCEAN_SURFACE_WOODBLOCK.indexOf(a), j = OCEAN_SURFACE_WOODBLOCK.indexOf(b, i + 1);
  expect(i, a).toBeGreaterThanOrEqual(0);
  expect(j, b).toBeGreaterThan(i);
  return OCEAN_SURFACE_WOODBLOCK.slice(i, j);
};

type ModelLike = Pick<HarbourModel, "truth" | "readings">;
const model = (o: {
  fleet?: string; peg?: string; stability?: string; step?: 0 | 1 | 2 | 3 | null; seaStale?: boolean; uncertain?: boolean;
  lit?: boolean; psiStale?: boolean; avg24h?: number | null;
} = {}): ModelLike => ({
  truth: {
    stablecoins: { state: o.fleet ?? "current" }, pegSummary: { state: o.peg ?? "current" }, stability: { state: o.stability ?? "current" },
  },
  readings: {
    seaState: { offPegShare: 0.01, step: o.step === undefined ? 1 : o.step, stale: o.seaStale ?? false, uncertain: o.uncertain },
    psi: { lit: o.lit ?? true, score: 88, band: "BEDROCK", avg24h: o.avg24h === undefined ? 84 : o.avg24h, sweepSec: 8, reach: 0.7, lamp: "white", stale: o.psiStale ?? false, qualified: false },
  },
} as unknown as ModelLike);

describe("Scope 2 sea: the legacy sea is untouched", () => {
  it("adds every v3 token to the woodblock sea only", () => {
    for (const token of ["uLightning", "uWbFlashAz", "uWbSeaKnown", "uPsiAvgR", "uWbBow", "uSpokes", "wbChop", "wbDeck", "wbBreak", "bmMark"]) {
      expect(OCEAN_SURFACE_WOODBLOCK, token).toContain(token);
      expect(OCEAN_SURFACE, token).not.toContain(token);
    }
    expect(OCEAN_SURFACE).toContain("float cloud = hbCloudShadow(xz);");
  });
});

describe("Scope 2 sea: the realized-depeg swell and the storm's chop are separate prints", () => {
  it("prints the cream breakers from the sea-state reading alone, none while it is unknown or withheld", () => {
    for (let i = 1; i < SEA_STATES.length; i++) expect(crestDensity(SEA_STATES[i]!.amp)).toBeGreaterThan(crestDensity(SEA_STATES[i - 1]!.amp));
    expect(crestDensity(SEA_STATES[3].amp, 0)).toBe(0);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("* step(0.5, uWbSeaKnown);");
  });

  it("gates the sea-state reading honestly: current fleet and peg, a step, not stale, not withheld", () => {
    expect(seaReadingKnown(model())).toBe(1);
    expect(seaReadingKnown(model({ step: 0 }))).toBe(1);
    expect(seaReadingKnown(model({ step: null }))).toBe(0);
    expect(seaReadingKnown(model({ uncertain: true }))).toBe(0);
    expect(seaReadingKnown(model({ seaStale: true }))).toBe(0);
    expect(seaReadingKnown(model({ fleet: "stale" }))).toBe(0);
    expect(seaReadingKnown(model({ peg: "unavailable" }))).toBe(0);
    expect(seaReadingKnown(null)).toBe(0);
  });

  it("lays fine wind-torn indigo chop from the storm and the gust (never the reading), frozen with the sea clock", () => {
    expect(stormChopWeight(0, 0, 0)).toBe(0);
    for (const wind of [0, 0.5, 1]) {
      let prev = -1;
      for (let s = 0; s <= 1; s += 0.1) { const w = stormChopWeight(s, wind); expect(w).toBeGreaterThanOrEqual(prev); prev = w; }
    }
    expect(stormChopWeight(0, 0, 0.6)).toBeGreaterThan(0);   // the cat's-paws ruffle even a calm sea
    const chop = slice("// ---- storm chop", "float cloud =");
    expect(chop).not.toContain("uSea.x");
    expect(chop).toContain(`* ${WB_STORM_CHOP.max.toFixed(3)});`);
    expect(chop).toContain("uWbInk");
    // derivatives before the branch (uniform control flow); the drift reads the sea clock (frozen under reduced motion)
    expect(chop.indexOf("fwidth(wbCq.y)")).toBeLessThan(chop.indexOf("if (wbChopK > 0.002)"));
    expect(chop).toContain(`* t) / ${WB_STORM_CHOP.cellM.toFixed(1)}`);
    expect(chop).not.toContain("uTime");
  });
});

describe("Scope 2 sea: the front crosses the bay, sunbreaks restore the turquoise", () => {
  it("samples the cloud deck once with its side's storm and carries the slate and the aizuri-e across with the line", () => {
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float wbCloud = hbCloudShadow(xz, xz, wbDeck);");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float cloud = wbCloud;");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("storm = mix(storm, wbDeckStorm, wbFrontW);");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float wbSat = mix(uAizuriSat, 1.0 - 0.550 * wbDeckStorm, wbFrontW);");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("col = wbAizuri(col, mix(wbSat, 1.0, 0.75 * wbBreak));");
    // the front ramps in and out at the sweep's ends (no pop) and only while a front runs
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("step(0.5, uCloudShadowF.w) * smoothstep(0.0, 0.1, wbFrontP) * (1.0 - smoothstep(0.85, 1.0, wbFrontP))");
  });

  it("opens sunbreak chroma and a warm glint only inside the lit patches, by a uniform branch", () => {
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("if (uCloudShadowG.z > 0.001) wbBreak = hbSunbreak(");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("jade = mix(jade, mix(wbClearJade,");
    expect(OCEAN_SURFACE_WOODBLOCK).toMatch(/glint \+= mix\(uWbGoldPale, uWbContourCream, 0\.4\) \* \(wbBreak \* flash/);
  });
});

describe("Scope 2 sea: the DEWS lightning mirror", () => {
  const mirror = slice("if (uLightning > 0.002) {", "// ---- recovery rainbow feet");

  it("runs only during a strike (a uniform branch), reading the gold path's own rows and derivative", () => {
    expect(mirror).not.toMatch(/fwidth|dFdx|dFdy/);
    expect(mirror).toContain("goldQ.y), crestPh + 1.7, goldAa)");
    expect(mirror).toContain("vec2 flD = vec2(sin(uWbFlashAz), -cos(uWbFlashAz));");
  });

  it("caps at the one night-reflection cap by night and 0.35 B by day, in silver-indigo, never scarlet", () => {
    expect(mirror).toContain(`mix(${WB_FLASH_PATH.dayCap.toFixed(3)}, ${WB_NIGHT_REFLECTION_CAP.toFixed(3)}, smoothstep(0.35, 0.8, uNight)) * uWbLadderRef`);
    expect(WB_FLASH_PATH.dayCap).toBeLessThanOrEqual(0.35);
    expect(mirror).toContain("flC *= flCap / wbLuma(flC);");
    for (const hex of [WB_FLASH_PATH.deep, WB_FLASH_PATH.pale]) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), hex).toBe(false);
    }
  });

  it("cuts the Pharos tower's dark notch into the path", () => {
    expect(mirror).toContain("float flNotch = 1.0 -");
    expect(mirror).toContain("flRib.x * flPath * flK");
    expect(mirror).toMatch(/float flK = clamp\(uLightning, 0\.0, 1\.0\) \* flNotch/);
  });
});

describe("Scope 2 sea: the beam's calligraphic reach and yesterday's hairline", () => {
  const reach = slice("// ---- the beam's calligraphic reach", "// ---- Alexandrian shadow spokes");

  it("ends the beam's brush-ribbons in a crisp tapered brushmark exactly at L, nothing past it", () => {
    expect(reach).toContain("float bmL = uBeamShape.x");
    expect(reach).toContain("wbRibbons(bmQ, crestPh, bmAa)");
    expect(reach).toContain(`abs(along - bmL + ${(WB_BEAM_REACH.markM / 2).toFixed(3)})`);
    // the body stops a brushmark short of L; the mark's far edge sits on L
    expect(reach).toContain(`smoothstep(bmL - ${(WB_BEAM_REACH.markM * 2).toFixed(3)} - bmPx, bmL - ${(WB_BEAM_REACH.markM * 2).toFixed(3)} + bmPx, along)`);
    // derivatives in uniform control flow, before the (uniform) lit-beam branch
    expect(reach.indexOf("fwidth(bmQ.y)")).toBeLessThan(reach.indexOf("if ("));
    expect(reach.indexOf("fwidth(along)")).toBeLessThan(reach.indexOf("if ("));
    expect(reach).toContain("if (wbLuma(uBeamCol) > 1e-5) {");
  });

  it("holds the beam's water light under the one night-reflection cap by night", () => {
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("beam *= mix(1.0, min(1.0, max(wbReflCap / max(uWbExposure, 1e-3) - wbLuma(col), 0.0) / max(wbLuma(beam), 1e-5)), smoothstep(0.35, 0.8, uNight));");
  });

  it("draws the 24 h hairline on the live beam's own scale, hidden while the average or the reading is missing", () => {
    expect(psiAvgReachM(model({ avg24h: 84 }))).toBeCloseTo(PSI_REACH_M.base + PSI_REACH_M.span * reachForScore(84), 6);
    // a steady score lies exactly on its own hairline: the same map as the live reach
    expect(psiAvgReachM(model({ avg24h: 100 }))).toBe(PSI_REACH_M.base + PSI_REACH_M.span);
    expect(psiAvgReachM(model({ avg24h: null }))).toBeNull();
    expect(psiAvgReachM(model({ lit: false }))).toBeNull();
    expect(psiAvgReachM(model({ psiStale: true }))).toBeNull();
    expect(psiAvgReachM(model({ stability: "stale" }))).toBeNull();
    const hair = slice("// yesterday's reach", "// the Shoals reef");
    expect(hair).toContain("uPsiAvgR.y * uPsiOn");
    expect(hair).toContain(`smoothstep(${WB_BEAM_REACH.retirePx[0].toFixed(1)}, ${WB_BEAM_REACH.retirePx[1].toFixed(1)}, avPx)`);
    expect(hair.indexOf("fwidth(avR)")).toBeLessThan(hair.indexOf("avLine"));
    expect(hair).not.toMatch(/uTime|\bt\b \*/);   // static: no clock
    // after the aizuri-e (an analytical layer it never touches)
    expect(OCEAN_SURFACE_WOODBLOCK.indexOf("// yesterday's reach")).toBeGreaterThan(OCEAN_SURFACE_WOODBLOCK.indexOf("col = wbAizuri(col, mix(wbSat"));
  });

  it("carves the Alexandrian shadow spokes into the spill on the night water, never the analytical beam", () => {
    const fan = slice("// ---- Alexandrian shadow spokes", "col = max(col + beam + glint");
    expect(fan).toContain("if (uSpokesOn > 0.5 && uNight > 0.35 && uAtlasMix < 0.8 && uBeamPos.y > -100.0) {");
    expect(fan).not.toMatch(/fwidth|dFdx|dFdy/);
    expect(fan).toContain("hbSpokeVis(bmRel) * hbSpokeLee(rel, bmR)");
    expect(fan).toContain("beam += uBeamCol * 0.022 * bmFan");
    expect(reach).not.toContain("hbSpoke");
  });
});

describe("Scope 2 sea: the recovery rainbow's feet", () => {
  const feet = slice("if (uWbBowK.x > 0.003) {", "#ifndef HB_LITE");

  it("plants the bow's three mineral bands in the water just under the horizon, broken into ribbons", () => {
    expect([...WB_BOW_BANDS]).toEqual([...RAINBOW_BANDS]);
    for (const hex of WB_BOW_BANDS) expect(isAlarmScarlet(hex), hex).toBe(false);
    expect(feet).not.toMatch(/fwidth|dFdx|dFdy/);
    expect(feet).toContain("goldQ.y), crestPh + 0.9, goldAa)");
    expect(feet).toContain(Math.sin((WB_BOW_FEET_DEG * Math.PI) / 180).toFixed(3));
    expect(feet).toContain(`${WB_NIGHT_REFLECTION_CAP.toFixed(3)} * uWbLadderRef`);
  });
});
