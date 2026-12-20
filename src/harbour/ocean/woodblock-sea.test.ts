/**
 * PharosVille 2.1 woodblock sea (v3 only): the four mineral bands and calligraphic swell strokes, the Atlas sea-stream
 * contours, the shared crest phase, the liquid-gold brush-ribbons, the mirrored Heptastadion, the engraved PSI arc and
 * the boosted sail mirror. The v2 sea is pinned byte for byte by engine/shader-identity.test.ts.
 */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { WB_FINISHED_BEACON } from "../world/shaders/woodblock";
import { isAlarmScarlet, NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { OCEAN_FRAG, OCEAN_FRAG_WOODBLOCK } from "./ocean-material";
import { archMirrorParams, FAIRWAYS_FLIP_Y, fairwayTexel, psiArcOn } from "./ocean-system";
import type { Bounds4 } from "./sea-sdf";
import {
  REFLECTION_LADDER_MAX, REFLECTION_LAMP, REFLECTION_LAMP_CAP, REFLECTION_NIGHT_CAP, REFLECTION_OVALS, REFLECTION_PRINT_MASTS,
  REFLECTION_SHOALS_MASK, reflectionDusk, SAIL_REFLECTION_FRAG, SAIL_REFLECTION_SEA_UNIFORMS, SAIL_REFLECTION_VERT, SailReflectionSystem, solarDusk,
} from "./sail-reflections";
import {
  ARCH_LAMP_AMBER, ARCH_LAMP_CAP, ARCH_LAMP_GLOW, ARCH_LAMP_LADDER_MAX, ARCH_LAMP_NIGHT, ARCH_LAMP_REACH_M, ARCH_LAMP_SHEAR, ARCH_LAMP_SPAN_M,
  ARCH_PIER, crestCoverage, crestDensity, crestPhase, FAIRWAY_RAKE_FADE, FAIRWAY_RANGE_M, OCEAN_SURFACE, OCEAN_SURFACE_WOODBLOCK,
  oneHorizonHaze, PSI_ARC_LAND_M, PSI_ARC_MAJOR_DEG, PSI_ARC_TICK_DEG, SEA_STREAM_CONTOURS_M, SEA_STREAM_WEIGHTS, SHOALS_NIGHT_VALUE, SUHAMA_PIER_HUSH,
  SUHAMA_RINGS_M, SUHAMA_THIN_LAND_M, SUHAMA_WEIGHTS,
  WB_COVE_GLINT, WB_CREST_CLAW_M, WB_CREST_CLAWS, WB_CREST_DAY_CAP, WB_CREST_DENSITY, WB_CREST_NIGHT, WB_CREST_NIGHT_CAP, WB_GLINT_REACH_M,
  WB_MOON_PATH, WB_NIGHT_REFLECTION_CAP, WB_ONE_HORIZON, WB_SEA_BAND_EDGES, WB_SEA_BANDS, WB_SEA_NIGHT, WB_SEA_STORM, WB_SHORE_REACH_M,
  WB_SHORE_WEIGHTS, WB_SWELL_CROSS_RAD, WB_SWELL_FAR_MA, WB_SWELL_MA, WB_SWELL_STROKES_M, swellFarHush, WB_DUSK_MA, duskMaWeight, WB_DUSK_GOLD, duskGoldPath,
  WB_KOI_HOLE_INSET, WB_WAKE_DAY_LIN, WB_WAKE_NIGHT_LIN,
} from "./shaders/surface";
import { WB_WAKE_INK } from "./wake";
import { lagoonFrom } from "../life/koi";
import { koiLagoonGeometry, KOI_LAGOON_RINGS, KOI_LAGOON_SEGMENTS } from "../world/koi-lagoon";
import { SEA_STATES, swellPhase, WAVES } from "./waves";
import { compileGlsl, GLSLANG } from "../test-support/glslang";

const slice = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
const luminance = (hex: string) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };

describe("woodblock sea: mineral bands, swell strokes, sea streams", () => {
  it("paints four mineral bands offshore → shore, darker by night, none of them scarlet; v2 never sees them", () => {
    const bands = [WB_SEA_BANDS.deep, WB_SEA_BANDS.teal, WB_SEA_BANDS.jade, WB_SEA_BANDS.shallows];
    for (let i = 1; i < bands.length; i++) expect(luminance(bands[i]!)).toBeGreaterThan(luminance(bands[i - 1]!));
    for (const hex of [...bands, WB_SEA_NIGHT.deep, WB_SEA_NIGHT.coast, WB_SEA_STORM]) expect(isAlarmScarlet(hex)).toBe(false);
    expect(luminance(WB_SEA_NIGHT.coast)).toBeLessThan(luminance(WB_SEA_BANDS.deep));
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float wbShore");
    expect(OCEAN_SURFACE).not.toContain("wbShore");
    expect(OCEAN_SURFACE).not.toContain("wbCarve");
  });

  it("carves swell strokes in two antialiased octaves that retire before they alias", () => {
    expect(WB_SWELL_STROKES_M).toHaveLength(2);
    const strokes = slice(OCEAN_SURFACE_WOODBLOCK, "vec2 wbCarve", "float wbStrokeK");
    expect(strokes.match(/fwidth\(q\)/g)).toHaveLength(2);
    expect(strokes).toContain("sin(crestPh)");
  });

  it("nests six static, undirected contour lines round the islands, opening at the harbour mouths (Law 2)", () => {
    expect(SUHAMA_RINGS_M.length + SEA_STREAM_CONTOURS_M.length).toBeGreaterThanOrEqual(5);
    expect(SUHAMA_RINGS_M.length + SEA_STREAM_CONTOURS_M.length).toBeLessThanOrEqual(7);
    expect(Math.max(...SEA_STREAM_CONTOURS_M)).toBeLessThan(64);
    expect(Math.min(...SEA_STREAM_CONTOURS_M)).toBeGreaterThan(Math.max(...SUHAMA_RINGS_M));
    expect([...SEA_STREAM_WEIGHTS]).toEqual([...SEA_STREAM_WEIGHTS].sort((a, b) => b - a));
    const streams = slice(OCEAN_SURFACE_WOODBLOCK, "vec2 wbSeaStreams", "float wbReefEdge");
    expect(streams).toContain("wbMouth");
    for (const clock of ["uTime", "crest", " t)"]) expect(streams).not.toContain(clock);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("wbSeaStreams(coastPig, pierK,");
  });
});

describe("woodblock sea: one crest phase, liquid gold, the mirrored arch", () => {
  it("shares one world-anchored crest phase across the water, the sail mirror and the arch mirror", () => {
    expect(crestPhase(10, -20, 3) - swellPhase(10, -20, 3)).toBeCloseTo(0.8 * Math.sin(0.21 + 0.34 + 1.11), 9);
    for (const call of ["wbRibbons(goldQ, crestPh", "wbArchMirror(xz, crestPh"]) expect(OCEAN_SURFACE_WOODBLOCK).toContain(call);
    expect(SAIL_REFLECTION_FRAG).toContain("float wbCrestPhase(vec2 p, float t)");
    expect(SAIL_REFLECTION_FRAG).toContain("wbCrestPhase(vXz, uTime)");
    expect(SAIL_REFLECTION_VERT).toContain("vXz = world.xz");
  });

  it("replaces the zipper of dashes with broad brush-ribbons and ink troughs", () => {
    expect(OCEAN_SURFACE_WOODBLOCK).not.toContain("wbOvals");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("vec3 wbRibbons(vec2 q, float crest, float aa)");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("mix(0.44, 0.05, pow(clamp(farV");   // 2.4x the old 0.18 half-width
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("goldSide * 12.0");                  // 2.8x wider strokes than side * 34
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("rib.z * gw");
  });

  it("reads the Heptastadion arch proxy off the shipped layout", () => {
    const { arch, span, prof, lamp } = archMirrorParams(layoutJson as unknown as HarbourLayout);
    expect(span.w).toBe(1);
    expect(arch.x).toBe(-92);
    expect(Math.hypot(arch.z, arch.w)).toBeCloseTo(1, 9);
    expect(span.x).toBeCloseTo(49.712, 2);
    expect(span.y).toBeCloseTo(129.712, 2);
    expect(prof.x).toBeCloseTo(89.712, 2);           // soffit crown mid-span
    expect(prof.y).toBe(40);
    expect(prof.z).toBeCloseTo(14 / 1600, 6);        // 40 m crown down to the 26 m springings, 40 m either side
    expect(prof.w).toBeGreaterThan(prof.y);          // the parapet rides over the soffit
    expect(lamp.z).toBe(7);                           // seven lamp stations (both parapets fold onto one plane)
    expect(lamp.y).toBeCloseTo(12, 1);
    // the lamps keep their real ±7.6 m rail offsets (never collapsed onto the axis)
    expect(archMirrorParams(layoutJson as unknown as HarbourLayout).rail).toBeCloseTo(7.6, 1);
    expect(archMirrorParams({ bridges: [], lights: [] }).span.w).toBe(0);
    expect(archMirrorParams({ bridges: [], lights: [] }).rail).toBe(0);
  });

  it("holds the arch lamps' water bars and the sail lamp accent inside Law 4, in amber, on the one night-reflection cap", () => {
    // P1-14: one cap, 0.18 x uWbLadderRef (display-linear Y): Law 4's <= 0.165 (a quarter of the 0.685 finished beacon)
    // once P1-12 sets the ladder's reference, and under the ladder's decorative lantern meanwhile
    expect(WB_NIGHT_REFLECTION_CAP).toBeLessThanOrEqual(0.18);
    expect(WB_NIGHT_REFLECTION_CAP * WB_FINISHED_BEACON).toBeLessThanOrEqual(0.165);
    for (const cap of [ARCH_LAMP_CAP, REFLECTION_LAMP_CAP, REFLECTION_NIGHT_CAP]) expect(cap).toBe(WB_NIGHT_REFLECTION_CAP);
    expect(ARCH_LAMP_CAP).toBeLessThan(ARCH_LAMP_LADDER_MAX);
    expect(ARCH_LAMP_LADDER_MAX).toBe(NIGHT_LUMINANCE_LADDER.decorativeLanternMax);
    expect(REFLECTION_LADDER_MAX).toBe(NIGHT_LUMINANCE_LADDER.decorativeLanternMax);
    // finished: mix(water, amber at the cap, <= 0.7) never exceeds the cap over night water at or under it
    for (const water of [0, 0.02, 0.08, ARCH_LAMP_CAP]) expect(water + (ARCH_LAMP_CAP - water) * 0.7).toBeLessThanOrEqual(ARCH_LAMP_CAP + 1e-12);
    for (const hex of [ARCH_LAMP_AMBER, REFLECTION_LAMP]) expect(isAlarmScarlet(hex)).toBe(false);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`float wbReflCap = ${WB_NIGHT_REFLECTION_CAP.toFixed(3)} * uWbLadderRef;`);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("archAmber * (wbReflCap / wbLuma(archAmber)) / max(uWbExposure, 1e-3)");
    // clipped to the water and gone by the Atlas
    expect(OCEAN_SURFACE_WOODBLOCK).toMatch(/wbArchMirror\(xz, crestPh, ripple\) \* smoothstep\(0\.5, 3\.0, coast\)/);
    expect(OCEAN_SURFACE).not.toContain("wbArchMirror");
  });

  it("ignites the arch-lamp bars per station with hbLampGlow (uLampArrive) on both Full and Lite tiers: zero at arrival 0, matching exact bead (x,y,z)", async () => {
    const { lampGlow, lampJitter, lampRank } = await import("../lights/lamp-wave");
    const nightGate = `smoothstep(${ARCH_LAMP_NIGHT[0].toFixed(3)}, ${ARCH_LAMP_NIGHT[1].toFixed(3)}, uNight)`;
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`float archLit = ${nightGate};`);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("vec3 lp = vec3(lpXZ.x, lampY, lpXZ.y);");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("hbLampGlow(uWindowGlow, hbLampRank(lp, hbLampJitter(lp.xz)))");
    // Lite tier also includes LAMP_WAVE_GLSL inside WOODBLOCK_SEA_PARS and runs the identical per-station gate (never uWindowGlow alone)
    expect(OCEAN_SURFACE_WOODBLOCK).toMatch(/#ifdef HB_LITE[\s\S]*hbLampGlow[\s\S]*#endif\s+float wbArchLampBar/);
    expect(OCEAN_SURFACE_WOODBLOCK).not.toMatch(/wbArchLampBar[\s\S]*#else\s+float lit = smoothstep\([^)]+, uWindowGlow\)/);
    expect(OCEAN_SURFACE_WOODBLOCK).toMatch(/clamp\(archM\.y, 0\.0, 1\.0\) \* 0\.7 \* archLit/);
    // CPU twin of the per-station gate at a real Heptastadion bead (-33.14, 38.812, 74.81) on both rails:
    const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const wp = { x: -108, z: -86, footY: 26, rMin: 24, rMax: 420, hTop: 88, spread: 0.4, fromEdge: 0 };
    const bead = [-33.14, 38.812, 74.81] as const;
    const beadRank = lampRank(bead[0], bead[1], bead[2], lampJitter(bead[0], bead[2]), wp);
    const lit = (night: number, glow: number, rank: number, arrive: number) =>
      ss(ARCH_LAMP_NIGHT[0], ARCH_LAMP_NIGHT[1], night) * ss(ARCH_LAMP_GLOW[0], ARCH_LAMP_GLOW[1], lampGlow(glow, rank, 0.35, arrive));
    expect(lit(0, 1, beadRank, 1)).toBe(0);
    expect(lit(0.2, 1, beadRank, 1)).toBe(0);
    expect(lit(1, 0, beadRank, 1)).toBe(0);
    expect(lit(1, 1, beadRank, 0)).toBe(0); // zero arrival: dark on both Full and Lite
    expect(lit(1, 1, beadRank, 1)).toBe(1); // full ignition
  });

  it("prints the arch lamps as short foot-anchored bars per rail, not long wavy tentacles", () => {
    const mirror = slice(OCEAN_SURFACE_WOODBLOCK, "float wbArchLampBar", "`;");
    // each rail mirrors in its own plane, offset ±rail from the axis
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("uniform float uAtlasMix, uWbExposure, uFairwaysOn, uPsiOn, uHorizonDepr, uWbArchRail;");
    expect(mirror).toContain("-(dp - uWbArchRail) / rnS");
    expect(mirror).toContain("-(dp + uWbArchRail) / rnS");
    // 4..6 m of mirrored height, within 75 m of the bridge, <= 0.3 m of crest shear, broken by the shared ribbons
    expect(ARCH_LAMP_SPAN_M[0]).toBeGreaterThanOrEqual(4);
    expect(ARCH_LAMP_SPAN_M[1]).toBeLessThanOrEqual(6);
    expect(ARCH_LAMP_REACH_M).toBeLessThanOrEqual(75);
    expect(ARCH_LAMP_SHEAR).toBeLessThanOrEqual(0.3);
    expect(mirror).toContain(`smoothstep(${(ARCH_LAMP_SPAN_M[0] / 2).toFixed(1)}, ${(ARCH_LAMP_SPAN_M[1] / 2).toFixed(1)}, abs(dh))`);
    expect(mirror).toContain(`abs(dp) <= ${ARCH_LAMP_REACH_M.toFixed(1)}`);
    expect(mirror).toContain(`float shear = ${ARCH_LAMP_SHEAR.toFixed(2)} * band;`);
    expect(mirror).toContain("wbRibbons(vec2((s - sk)");
    for (const gone of ["1.4 * band", "0.15 * ly", "sin(3.0 * crest + 0.25 * h"]) expect(OCEAN_SURFACE_WOODBLOCK).not.toContain(gone);
    // derivatives taken before the first return (uniform control flow)
    expect(mirror.indexOf("fwidth(hA")).toBeLessThan(mirror.indexOf("return vec2(0.0)"));
  });
});

describe("woodblock sea: a coastal shelf, not a neon halo", () => {
  it("normalises the shore weight to <= 1 and tightens its reach and band edges", () => {
    expect(WB_SHORE_WEIGHTS.depth + WB_SHORE_WEIGHTS.coast + WB_SHORE_WEIGHTS.shallow).toBeLessThanOrEqual(1 + 1e-9);
    expect(WB_SHORE_REACH_M.depth).toBeLessThanOrEqual(22);
    expect(WB_SHORE_REACH_M.coast).toBeLessThanOrEqual(34);
    expect([...WB_SEA_BAND_EDGES]).toEqual([0.28, 0.58, 0.84]);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`smoothstep(3.0, ${WB_SHORE_REACH_M.coast.toFixed(1)}, coastPig)`);
    expect(OCEAN_SURFACE_WOODBLOCK).not.toContain("58.0, coast");
  });

  it("keeps the Heptastadion piers out of the shallow-water pigment, but in the contact foam and PSI mask", () => {
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float coastPig = mix(coast, 100.0, archPierX)");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("wbSuhama(coastPig, pierK)");
    // the contact foam and PSI arc still read the solid coast
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float stone = min(coast,");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("wbPsiArc(xz, coast, psiGold)");
    // the shipped piers stand inside the mask's boxes: the inner pier rims sit within the span's springings ± the box
    const L = layoutJson as unknown as HarbourLayout;
    const { arch, span } = archMirrorParams(L);
    const bridge = L.bridges!.find((b) => b.spans.length > 0)!;
    const inner = bridge.piers.filter((p) => p.outer.every(([x, z]) => {
      const s = (x - arch.x) * arch.z + (z - arch.y) * arch.w;
      return s > span.x - 20 && s < span.y + 20;
    }));
    expect(inner).toHaveLength(2);
    for (const p of inner) for (const [x, z] of p.outer) {
      const s = (x - arch.x) * arch.z + (z - arch.y) * arch.w, lat = -(x - arch.x) * arch.w + (z - arch.y) * arch.z;
      const c = s < (span.x + span.y) / 2 ? span.x - ARCH_PIER.offset : span.y + ARCH_PIER.offset;
      // inside the capsule (the shader's dPier <= 0): the pier is fully masked out of the pigment
      expect(Math.hypot(s - c, Math.max(Math.abs(lat) - ARCH_PIER.halfSpan, 0)) - ARCH_PIER.radius).toBeLessThanOrEqual(1e-6);
    }
  });

  it("probes thin piers and jetties at every pitch (no Atlas-only gate)", () => {
    expect(OCEAN_SURFACE_WOODBLOCK).not.toMatch(/if \(uAtlasMix > 0\.01\)/);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float thinK = smoothstep(-3.0, 0.5, across) * step(0.0, c0) * local;");
  });

  it("takes the seaward normal from a clean 2-sided (central) SDF difference, in uniform control flow", () => {
    const probe = slice(OCEAN_SURFACE_WOODBLOCK, "vec2 su = 1.0", "float thinK");
    for (const off of ["vec2(3.0, 0.0)", "vec2(0.0, 3.0)"]) {
      expect(probe).toContain(`texture2D(uSdf, clamp(uv + ${off} * su, 0.0, 1.0)).r - texture2D(uSdf, clamp(uv - ${off} * su, 0.0, 1.0)).r`);
    }
    expect(probe).toContain(`* ${(128 / 6).toFixed(3)};`);
    expect(probe).not.toContain("- 64.0 - c0");   // the one-sided difference is gone
    // the probe runs at the top level of main(): no branch, return or discard before it
    const head = OCEAN_SURFACE_WOODBLOCK.slice(OCEAN_SURFACE_WOODBLOCK.indexOf("void main()"), OCEAN_SURFACE_WOODBLOCK.indexOf("vec2 su = 1.0"));
    for (const flow of ["if (", "return", "discard"]) expect(head).not.toContain(flow);
  });
});

describe("woodblock sea: fairways decode as baked", () => {
  it("reads R as distance / 48 m and B as strength (G is a phase), softening the outer rakes", () => {
    expect(FAIRWAY_RANGE_M).toBe(48);
    const fair = slice(OCEAN_SURFACE_WOODBLOCK, "float wbMouth", "float wbReefEdge") + slice(OCEAN_SURFACE_WOODBLOCK, "float wbFairway", "float wbPsiArc");
    expect(fair.match(/texture2D\(uFairways, clamp\(uv, 0\.0, 1\.0\)\)\.rb/g)).toHaveLength(2);
    expect(fair).not.toMatch(/\.rg;|fw\.g/);
    expect(fair).toContain(`smoothstep(${FAIRWAY_RAKE_FADE[0].toFixed(3)}, ${FAIRWAY_RAKE_FADE[1].toFixed(3)}, fw.y)`);
  });

  it("samples fairways.png on the lanes it was baked from (rows flipped like the sea SDF)", async () => {
    let sharp: typeof import("sharp").default | null = null;
    try { sharp = (await import("sharp")).default; } catch { /* no decoder here */ }
    if (!sharp) { console.warn("fairways.png: sharp unavailable, not compared"); return; }
    expect(FAIRWAYS_FLIP_Y).toBe(true);
    const png = new URL("../../../public/harbour/fairways.png", import.meta.url).pathname;
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const L = layoutJson as unknown as HarbourLayout & { sea: { bounds: Bounds4 } };
    const decode = (x: number, z: number, flip: boolean) => {
      const [c, r] = fairwayTexel(x, z, L.sea.bounds, info.width);
      const row = flip ? r : info.height - 1 - r;
      return (data[4 * (row * info.width + c)]! / 255) * FAIRWAY_RANGE_M;
    };
    let near = 0, mirroredFar = 0, n = 0;
    for (const lane of L.lanesV3!) for (const [x, z] of lane.path) {
      n++;
      if (decode(x, z, true) <= 3) near++;
      if (decode(x, z, false) > 6) mirroredFar++;
    }
    expect(n).toBeGreaterThan(50);
    expect(near).toBe(n);                       // every lane vertex lies on a decoded fairway axis
    expect(mirroredFar / n).toBeGreaterThan(0.5); // a Z-mirrored read would miss most of them
  }, 30_000);
});

describe("woodblock sea: the PSI arc follows the live reading", () => {
  const live = { lit: true, score: 91, reach: 320 };
  it("is off while the reading is unknown, stale or banked, on when current, and back on at recovery", () => {
    expect(psiArcOn(undefined)).toBe(0);                                         // no readings service yet
    expect(psiArcOn(null)).toBe(0);
    expect(psiArcOn({ lit: false, score: null, reach: 0 })).toBe(0);            // unknown / banked
    expect(psiArcOn({ ...live, stale: true })).toBe(0);                         // stale
    expect(psiArcOn({ ...live, score: Number.NaN })).toBe(0);
    expect(psiArcOn({ ...live, reach: 0 })).toBe(0);
    expect(psiArcOn(live)).toBe(1);                                              // current
    const seq = [live, { lit: false, score: null, reach: 0 }, live].map(psiArcOn);
    expect(seq).toEqual([1, 0, 1]);                                              // banked, then recovery
  });
});

describe("woodblock sea: engraved PSI arc and the sail mirror", () => {
  it("engraves the PSI arc as fine hairlines and compass ticks that fade off the land, after the aizuri-e", () => {
    expect(360 % PSI_ARC_TICK_DEG).toBe(0);
    expect(PSI_ARC_MAJOR_DEG % PSI_ARC_TICK_DEG).toBe(0);
    expect(PSI_ARC_LAND_M[0]).toBeGreaterThan(0);
    const arc = slice(OCEAN_SURFACE_WOODBLOCK, "float wbPsiArc", "vec2 wbArchMirror");
    expect(arc).toContain(`smoothstep(${PSI_ARC_LAND_M[0].toFixed(1)}, ${PSI_ARC_LAND_M[1].toFixed(1)}, coast)`);
    expect(arc).not.toContain("step(0.42, fract(");   // the heavy dash is gone
    expect(OCEAN_SURFACE_WOODBLOCK.indexOf("wbPsiArc(xz, coast, psiGold)")).toBeGreaterThan(OCEAN_SURFACE_WOODBLOCK.indexOf("col = wbAizuri(col, uAizuriSat)"));
  });

  it("warms the mirrored cloth on the one solar dusk (stone + gold ribbons), before the night share moves", () => {
    // golden hour, full daylight (night 0): the old night-only twilight read 0
    const golden = solarDusk({ night: 0, sunY: 0.18, hour: 18 });
    expect(golden).toBeGreaterThan(0.9);
    expect(reflectionDusk(0, golden)).toBeGreaterThan(0.9);
    expect(reflectionDusk(0)).toBe(0);
    expect(solarDusk({ night: 0, sunY: 0.9, hour: 12 })).toBe(0);              // high noon: crisp, no warmth
    expect(solarDusk({ night: 1, sunY: -0.3, hour: 22 })).toBe(0);
    expect(SAIL_REFLECTION_FRAG).toContain("float dusk = max(uDuskK,");
    const sys = new SailReflectionSystem(4);
    sys.update([], new THREE.Vector3(0, 30, 80), 0, golden);
    expect(sys.material.uniforms.uDuskK!.value).toBeCloseTo(golden, 9);
    sys.dispose();
    // Law 4 headroom: by night the finished bar is clamped to the cap
    expect(SAIL_REFLECTION_FRAG).toContain(`mix(16.0, ${REFLECTION_NIGHT_CAP.toFixed(2)} * uWbLadderRef, nightCap)`);
    expect(SAIL_REFLECTION_FRAG).toContain("col *= min(1.0, capY / max(dot(col, LUMA), 1e-4));");
  });

  it("smears each sail ~1.7 masts down the water in 7-10 bars, holding the contact shadow still", () => {
    expect(REFLECTION_PRINT_MASTS).toBeGreaterThanOrEqual(1.65);
    expect(REFLECTION_PRINT_MASTS).toBeLessThanOrEqual(1.8);
    expect(REFLECTION_OVALS[0]).toBeGreaterThanOrEqual(7);
    expect(SAIL_REFLECTION_FRAG).toContain("step(0.5, k0)");   // row 0 never sways
    const clock = { value: 0 };
    const sys = new SailReflectionSystem(4, clock);
    expect(sys.material.uniforms.uTime).toBe(clock);
    sys.dispose();
  });
});

describe("woodblock sea: sheltered-cove glint (Wave 3B)", () => {
  it("hushes the midday wbRibbons glint over the sheltered shallows only, keeping open-water sparkle and the dusk gold", () => {
    expect(WB_COVE_GLINT.damp).toBeGreaterThan(0.4);
    expect(WB_COVE_GLINT.damp).toBeLessThan(1); // a hush, never a black hole in the shallows
    // only the coastal band (wbShore past the jade edge) and only under a high sun
    expect(WB_COVE_GLINT.shoreLo).toBeGreaterThanOrEqual(WB_SEA_BAND_EDGES[1]);
    expect(WB_COVE_GLINT.sunLo).toBeGreaterThanOrEqual(0.3);
    const glint = slice(OCEAN_SURFACE_WOODBLOCK, "vec3 glint = uGlintCol", "float atlasGlare");
    expect(glint).toContain("* (1.0 - 0.700 * smoothstep(0.600, 0.880, wbShore) * smoothstep(0.300, 0.600, uSunDir.y) * (1.0 - uNight))");
    // the low-sun gold path below is untouched, and the v2 sea never sees it (pinned byte for byte elsewhere)
    expect(slice(OCEAN_SURFACE_WOODBLOCK, "float atlasGlare", "#ifndef HB_LITE")).not.toContain("0.600, 0.880");
    expect(OCEAN_SURFACE).not.toContain("smoothstep(0.600, 0.880, wbShore)");
  });

  it("skips the legacy un-exposed horizon tint on v3 and never paints an unconditional far haze band over calm water", () => {
    const legacy = "mix(vec3(0.36, 0.54, 0.49), vec3(0.82, 0.45, 0.26), lowSun) * daylight, smoothstep(0.942, 1.0, farK)";
    expect(OCEAN_SURFACE).toContain(legacy);
    expect(OCEAN_SURFACE_WOODBLOCK).not.toContain(legacy);
    // the storm fades stay (near-field rain air, then the painted storm sky's mist); an unweighted farK haze mix would
    // print a bright pale strip across a calm sea, so the only uHaze mixes are storm-gated
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("col = mix(col, uHaze, storm * 0.93 * smoothstep(0.88, 1.0, farK));");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("col = mix(col, uHaze, storm * 0.9 * smoothstep(0.5, 1.0, farV));");
    expect(OCEAN_SURFACE_WOODBLOCK).not.toContain("col = mix(col, uHaze, smoothstep(0.94, 1.05, farK));");
    for (const m of OCEAN_SURFACE_WOODBLOCK.matchAll(/col = mix\(col, uHaze, ([^;]+)\);/g)) expect(m[1]).toMatch(/^storm \* /);
  });
});

/** CPU twin of gpu-bake's pfbm (the shared noise texture's channels: G = pfbm(uv, 8, 21, 5)). */
const fract = (x: number) => x - Math.floor(x);
const mod = (a: number, b: number) => a - b * Math.floor(a / b);
const hash13 = (x: number, y: number, z: number) => {
  const p = [fract(x * 0.1031), fract(y * 0.1031), fract(z * 0.1031)] as [number, number, number];
  const d = p[0] * (p[2] + 31.32) + p[1] * (p[1] + 31.32) + p[2] * (p[0] + 31.32);
  return fract((p[0] + d + p[1] + d) * (p[2] + d));
};
const pnoise = (x: number, y: number, period: number, seed: number) => {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const h = (a: number, b: number) => hash13(mod(a, period), mod(b, period), seed);
  const a = h(ix, iy), b = h(ix + 1, iy), c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
};
const pfbm = (u: number, v: number, base: number, seed: number, oct: number) => {
  let s = 0, amp = 0.5, f = base, n = 0;
  for (let o = 0; o < oct; o++) { s += amp * pnoise(u * f, v * f, f, seed + o * 7); n += amp; amp *= 0.5; f *= 2; }
  return s / n;
};
const sstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const SEASON = ["uSnow", "uSeason", "uWinter", "uFoliage"];

describe("woodblock sea: broken swells (P1-15)", () => {
  it("cross-angles each octave and domain-warps its rows, refracting round the shallows on High only", () => {
    const strokes = slice(OCEAN_SURFACE_WOODBLOCK, "vec2 wbCarve", "float wbStrokeK");
    expect(WB_SWELL_CROSS_RAD).toHaveLength(WB_SWELL_STROKES_M.length);
    expect(WB_SWELL_CROSS_RAD[0]).not.toBe(WB_SWELL_CROSS_RAD[1]);
    for (const a of WB_SWELL_CROSS_RAD) {
      expect(Math.abs(a)).toBeGreaterThan(0.1);
      expect(strokes).toContain(`float oAl = ${Math.cos(a).toFixed(3)} * wbAl + ${Math.sin(a).toFixed(3)} * wbAc`);
    }
    expect(strokes.match(/\(oAl \+ wbWarp \+ wbRefr\)/g)).toHaveLength(2);
    expect(strokes).toContain("wbCarve *= wbOpen;");
    // the warp and the refraction are taken before the octaves, the refraction weighted by the High-only detail
    const head = slice(OCEAN_SURFACE_WOODBLOCK, "float wbWarp", "vec2 wbCarve");
    expect(head).toContain("(coarse.r - 0.5)");
    expect(head).toContain("wbRefr = step(0.75, uWbDetail) *");
    // Medium (0.5) and Low (0) print no refraction and no extra octave
    expect(strokes.match(/fwidth\(q\)/g)).toHaveLength(2);
    expect(strokes).not.toContain("uWbDetail");
    for (const token of SEASON) expect(head + strokes).not.toContain(token);
  });

  it("leaves >= 35% of the water as quiet ma at every sea state (the shared noise's G under the threshold)", () => {
    expect(WB_SWELL_MA.rough).toBeLessThanOrEqual(WB_SWELL_MA.calm);
    const g: number[] = [];
    for (let i = 0; i < 128; i++) for (let j = 0; j < 128; j++) g.push(pfbm((i + 0.5) / 128, (j + 0.5) / 128, 8, 21, 5));
    for (const t of [WB_SWELL_MA.calm, WB_SWELL_MA.rough]) {
      const open = g.reduce((a, v) => a + sstep(t - WB_SWELL_MA.soft, t + WB_SWELL_MA.soft, v), 0) / g.length;
      expect(1 - open).toBeGreaterThanOrEqual(0.35);
      expect(1 - open).toBeLessThanOrEqual(0.5);
    }
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`float wbMaT = mix(${WB_SWELL_MA.calm.toFixed(3)}, ${WB_SWELL_MA.rough.toFixed(3)}, smoothstep(0.1, 0.85, uSea.x));`);
  });
});

describe("woodblock sea: quiet ma far out on a calm sea", () => {
  it("fades the distant calm gouges smoothly past ~320 m, never the near sea, a rough sea or a storm, never by season", () => {
    expect(WB_SWELL_FAR_MA.near).toBeGreaterThanOrEqual(320);
    expect(WB_SWELL_FAR_MA.far).toBeLessThanOrEqual(650);
    const calm = SEA_STATES[0].amp, rough = SEA_STATES[2].amp;
    for (const d of [0, 100, 250, WB_SWELL_FAR_MA.near]) expect(swellFarHush(d, calm)).toBe(1);   // near / mid strokes intact
    expect(swellFarHush(WB_SWELL_FAR_MA.far, calm)).toBeCloseTo(1 - WB_SWELL_FAR_MA.hush, 9);     // broad, serene bokashi
    expect(swellFarHush(2000, SEA_STATES[1].amp)).toBeCloseTo(1 - WB_SWELL_FAR_MA.hush, 9);
    let prev = 1;
    for (let d = 0; d <= 1000; d += 5) {
      const v = swellFarHush(d, calm);
      expect(v).toBeLessThanOrEqual(prev);
      expect(prev - v).toBeLessThan(0.02);   // smooth: no visible step
      prev = v;
    }
    // data honesty: a rough sea (state 2, 3) and a storm keep every distant stroke
    for (const d of [400, 650, 2000]) {
      expect(swellFarHush(d, rough)).toBe(1);
      expect(swellFarHush(d, SEA_STATES[3].amp)).toBe(1);
      expect(swellFarHush(d, calm, 1)).toBe(1);
    }
    const head = slice(OCEAN_SURFACE_WOODBLOCK, "float wbFarMa", "col *= 1.0 - 0.3 * min(wbCarve.x, 1.0) * wbStrokeK;");
    expect(head).toContain(`smoothstep(${WB_SWELL_FAR_MA.near.toFixed(1)}, ${WB_SWELL_FAR_MA.far.toFixed(1)}, d)`);
    expect(head).toContain("* (1.0 - storm)");
    expect(head).toContain("float wbStrokeK = wbFarMa * ");
    for (const token of SEASON) expect(head).not.toContain(token);
    // the quiet-ma patches themselves are untouched (density follows the sea alone)
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("wbCarve *= wbOpen;");
  });
});

describe("woodblock sea: dusk ma (P2-v2 real-GPU, quiet tiles 28.3 % → the 35 % aim)", () => {
  const calm = SEA_STATES[0].amp, lowSun = 0.05, noonSun = 0.8;
  it("broadens the mid/far dusk gouges and calm glint on a calm sea only, never near, at noon, at night, rough or stormy", () => {
    expect(WB_DUSK_MA.near).toBeGreaterThanOrEqual(180);
    expect(WB_DUSK_MA.hush).toBeLessThanOrEqual(0.5);   // a softening, not a blank: the strokes still print
    expect(WB_DUSK_MA.glint).toBeLessThanOrEqual(0.5);
    for (const d of [0, 100, WB_DUSK_MA.near]) expect(duskMaWeight(d, calm, lowSun, 0)).toBe(0);          // near sea intact
    expect(duskMaWeight(WB_DUSK_MA.far, calm, lowSun, 0)).toBe(1);
    expect(duskMaWeight(600, calm, noonSun, 0)).toBe(0);                                                // noon untouched
    expect(duskMaWeight(600, calm, lowSun, 1)).toBe(0);                                                 // night untouched
    for (const st of [2, 3]) expect(duskMaWeight(600, SEA_STATES[st].amp, lowSun, 0)).toBe(0);          // rough seas keep all
    expect(duskMaWeight(600, calm, lowSun, 0, 1)).toBe(0);                                              // storms keep all
    let prev = 0;
    for (let d = 0; d <= 800; d += 5) {
      const w = duskMaWeight(d, calm, lowSun, 0);
      expect(w).toBeGreaterThanOrEqual(prev);
      expect(w - prev).toBeLessThan(0.03);   // smooth: no visible ring on the water
      prev = w;
    }
    // with the far calm hush, the distant dusk gouges still print (no blank band), the near ones untouched
    expect(swellFarHush(800, calm) * (1 - WB_DUSK_MA.hush * duskMaWeight(800, calm, lowSun, 0))).toBeGreaterThan(0.05);
  });

  it("is the shader's law: the gouge contrast and the glint column only, the gold path and season untouched", () => {
    const head = slice(OCEAN_SURFACE_WOODBLOCK, "float wbDuskMa", "col *= 1.0 - 0.3 * min(wbCarve.x, 1.0) * wbStrokeK;");
    expect(head).toContain("(1.0 - smoothstep(0.10, 0.36, uSunDir.y)) * (1.0 - uNight)");
    expect(head).toContain(`smoothstep(${WB_DUSK_MA.near.toFixed(1)}, ${WB_DUSK_MA.far.toFixed(1)}, d)`);
    expect(head).toContain("* (1.0 - storm)");
    expect(head).toContain(`float wbStrokeK = wbFarMa * (1.0 - ${WB_DUSK_MA.hush.toFixed(3)} * wbDuskMa)`);
    for (const token of SEASON) expect(head).not.toContain(token);
    expect(slice(OCEAN_SURFACE_WOODBLOCK, "vec3 glint = uGlintCol", "float atlasGlare")).toContain(`* (1.0 - ${WB_DUSK_MA.glint.toFixed(3)} * wbDuskMa)`);
    expect(slice(OCEAN_SURFACE_WOODBLOCK, "float atlasGlare", "#ifndef HB_LITE")).not.toContain("wbDuskMa");
    expect(OCEAN_SURFACE).not.toContain("wbDuskMa");
  });
});

describe("woodblock sea: the calm dusk gold path's narrower shoulders (p3 dusk Heart ma)", () => {
  const calm = SEA_STATES[0].amp;
  const area = (amp: number, storm = 0, moon = 0) => { let a = 0; for (let x = 0; x <= 1; x += 0.001) a += duskGoldPath(x, 1, amp, storm, moon) * 0.001; return a; };

  it("draws the calm gold's outer shoulders in, its luminous core at full strength; moon, rough and storm keep the full path", () => {
    expect(WB_DUSK_GOLD.shoulder).toBeGreaterThan(0);
    expect(WB_DUSK_GOLD.shoulder).toBeLessThanOrEqual(0.25);           // slightly: the sunset shimmer still runs wide
    expect(1 - WB_DUSK_GOLD.shoulder).toBeGreaterThan(WB_DUSK_GOLD.core + 0.3);
    for (const x of [0, 0.2, WB_DUSK_GOLD.core]) expect(duskGoldPath(x, 1, calm)).toBe(1);             // the core untouched
    expect(duskGoldPath(0.7, 1, calm)).toBeLessThan(duskGoldPath(0.7, 1, calm, 0, 1));
    expect(duskGoldPath(1 - WB_DUSK_GOLD.shoulder, 1, calm)).toBe(0);
    // ~a tenth of the gold's lateral reach handed back to quiet water, no more than a sixth
    const cut = 1 - area(calm) / area(calm, 0, 1);
    expect(cut).toBeGreaterThan(0.08);
    expect(cut).toBeLessThan(1 / 6);
    // the moon path, sea states 2 and 3, and storms keep the full path (the pre-p3 profile)
    const full = (x: number) => 1 - (x <= WB_DUSK_GOLD.core ? 0 : x >= 1 ? 1 : ((t) => t * t * (3 - 2 * t))((x - WB_DUSK_GOLD.core) / (1 - WB_DUSK_GOLD.core)));
    for (const x of [0.5, 0.7, 0.9]) {
      expect(duskGoldPath(x, 1, calm, 0, 1)).toBeCloseTo(full(x), 12);
      expect(duskGoldPath(x, 1, calm, 1)).toBeCloseTo(full(x), 12);
      for (const st of [2, 3]) expect(duskGoldPath(x, 1, SEA_STATES[st].amp)).toBeCloseTo(full(x), 12);
    }
  });

  it("is the shader's law: the path's outer edge only, never the swell's density or the season", () => {
    const gold = slice(OCEAN_SURFACE_WOODBLOCK, "float atlasGlare", "#ifndef HB_LITE");
    expect(gold).toContain(`float goldCalm = (1.0 - smoothstep(${WB_SWELL_FAR_MA.calmAmp[0].toFixed(3)}, ${WB_SWELL_FAR_MA.calmAmp[1].toFixed(3)}, uSea.x)) * (1.0 - storm) * (1.0 - moonMix);`);
    expect(gold).toContain(`float path = 1.0 - smoothstep(halfW * ${WB_DUSK_GOLD.core.toFixed(3)}, halfW * (1.0 - ${WB_DUSK_GOLD.shoulder.toFixed(3)} * goldCalm), abs(goldSide`);
    expect(gold.indexOf("float goldCalm")).toBeGreaterThan(gold.indexOf("if (pathK > 0.001"));
    for (const token of [...SEASON, "fwidth", "dFdx", "dFdy", "#define"]) expect(gold.slice(gold.indexOf("float goldCalm"), gold.indexOf("float path")), token).not.toContain(token);
    expect(OCEAN_SURFACE).not.toContain("goldCalm");
  });
});

describe("woodblock sea: calligraphic storm crests (P1-15)", () => {
  const crests = slice(OCEAN_SURFACE_WOODBLOCK, "float crRow", "// ---- woodblock sea: suhama rings");

  it("replaces the un-exposed legacy caps on v3 only", () => {
    expect(OCEAN_SURFACE).toContain("float caps = uSea.z * smoothstep(0.39, 0.82, crest + 0.56 * (fleck.r - 0.54)) * smoothstep(9.0, 50.0, coast);");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float caps = 0.0;");
    expect(OCEAN_SURFACE).not.toContain("crRow");
    expect(crests).toContain("crC / max(uWbExposure, 1e-3)");
    expect(crests).toContain("uWbInk / max(uWbExposure, 1e-3)");   // the dark Prussian lee trough
  });

  it("rises strictly with every sea-state step (the realized-depeg reading alone), never with the storm or the season, and keeps >= 75% dark sea", () => {
    const d = SEA_STATES.map((s) => crestDensity(s.amp));
    for (let i = 1; i < d.length; i++) expect(d[i]!).toBeGreaterThan(d[i - 1]!);
    expect(crestDensity(SEA_STATES[1].amp)).toBeGreaterThan(0);
    expect(crestDensity(0.85)).toBeLessThanOrEqual(WB_CREST_DENSITY.max);
    // sea state 3: the marks cover at most a quarter of the water
    expect(crestCoverage(crestDensity(SEA_STATES[3].amp), WAVES[0]!.length)).toBeLessThanOrEqual(0.25);
    expect(crests).toContain(`max(uSea.x - ${WB_CREST_DENSITY.flat.toFixed(3)}, 0.0) * ${WB_CREST_DENSITY.perAmp.toFixed(3)}) * step(0.5, uWbSeaKnown)`);
    // the storm prints its own chop: the cream breakers never read it
    expect(crests.slice(0, crests.indexOf("if (crDen > 0.001)"))).not.toMatch(/crDen[^;]*storm/);
    // unknown / withheld sea state: no analytical swell accent at all
    for (const s of SEA_STATES) expect(crestDensity(s.amp, 0)).toBe(0);
    for (const token of SEASON) expect(crests).not.toContain(token);
    // world-anchored on the one crest clock: reduced motion freezes uTime, so the field holds still (no own clock)
    expect(crests).toContain("float crRow = crestPh *");
    expect(crests).not.toContain("uTime");
  });

  it("caps the spines by day and by night (<= 0.08 x the ladder) and takes its derivatives in uniform control flow", () => {
    expect(WB_CREST_NIGHT_CAP).toBeLessThanOrEqual(0.08);
    expect(WB_CREST_DAY_CAP).toBeLessThanOrEqual(0.75);
    expect(isAlarmScarlet(WB_CREST_NIGHT)).toBe(false);
    expect(crests).toContain(`mix(${WB_CREST_DAY_CAP.toFixed(3)}, ${WB_CREST_NIGHT_CAP.toFixed(3)} * uWbLadderRef, uNight) / max(wbLuma(crC), 1e-4)`);
    const before = crests.slice(0, crests.indexOf("if (crDen > 0.001)"));
    const after = crests.slice(crests.indexOf("if (crDen > 0.001)"));
    expect(before).toContain("fwidth(crRow)");
    expect(before).toContain("fwidth(crCell)");
    expect(after).not.toMatch(/fwidth|dFdx|dFdy|wbStep/);
  });

  it("curls at most two subtle claws per crest, on High only and only zoomed in past the Heart", () => {
    expect(WB_CREST_CLAWS).toBeLessThanOrEqual(2);
    expect(crests).toContain(`for (int k = 0; k < ${WB_CREST_CLAWS}; k++)`);
    expect(crests).toContain("if (uWbDetail > 0.75 && crNear > 0.0)");
    expect(crests).toContain(`smoothstep(${(WB_CREST_CLAW_M * 0.8).toFixed(1)}, ${WB_CREST_CLAW_M.toFixed(1)}, uWbRigDist)`);
    // the shipped Heart frames from 410 m: zero claws there
    const heart = (layoutJson as unknown as { camera: { presets: { heart: { distance: number } } } }).camera.presets.heart;
    expect(heart.distance).toBeGreaterThanOrEqual(WB_CREST_CLAW_M);
    expect(WB_CREST_CLAW_M).toBe(260);
  });
});

describe("woodblock sea: One Horizon (P1-07)", () => {
  it("fades calm and storm sea alike into the dome's horizon pigment on a wide fade landing on 1 at uHorizonDist", () => {
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float farK = d / uHorizonDist;");
    expect(oneHorizonHaze(1)).toBe(1);
    expect(oneHorizonHaze(1.6)).toBe(1);                                  // Low's 7 km static grid ends in the air
    expect(oneHorizonHaze(WB_ONE_HORIZON.start)).toBe(0);
    expect(oneHorizonHaze(1) - oneHorizonHaze(0.997)).toBeLessThan(1e-3);  // zero slope at the horizon: no seam
    // the daytime sea's upper frame keeps its pigment: the fade opens in the outer third (0.65 … 0.75), so at 0.6 no
    // paper and at 0.8 under 15% (the old 0.15 start washed in ~30% by 0.6 and ~74% by 0.8)
    expect(WB_ONE_HORIZON.start).toBeGreaterThanOrEqual(0.65);
    expect(WB_ONE_HORIZON.start).toBeLessThanOrEqual(0.75);
    expect(oneHorizonHaze(0.5)).toBe(0);
    expect(oneHorizonHaze(0.6)).toBe(0);
    expect(oneHorizonHaze(0.8)).toBeLessThan(0.15);
    // never a narrow strip (the reverted Phase 0 band ran 0.94 … 1.05): 10% … 90% spans well over that band
    const at = (w: number) => { let k = 0; while (oneHorizonHaze(k) < w) k += 0.001; return k; };
    expect(at(0.9) - at(0.1)).toBeGreaterThan(0.13);
    for (let k = 0; k < 1; k += 0.01) expect(oneHorizonHaze(k + 0.01)).toBeGreaterThanOrEqual(oneHorizonHaze(k));
    expect(oneHorizonHaze(1, WB_ONE_HORIZON.atlas[1])).toBe(0);           // never across the top-down Atlas chart
    const line = "col = mix(col, uWbHorizonHaze / max(uWbExposure, 1e-3), hzK * hzK);";
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(line);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`float hzK = smoothstep(${WB_ONE_HORIZON.start.toFixed(3)}, 1.0, farK) * (1.0 - smoothstep(${WB_ONE_HORIZON.atlas[0].toFixed(3)}, ${WB_ONE_HORIZON.atlas[1].toFixed(3)}, uAtlasMix));`);
    // after the storm mist, before the sea's aizuri-e (the dome grades its horizon haze the same way)
    const i = OCEAN_SURFACE_WOODBLOCK.indexOf(line);
    expect(i).toBeGreaterThan(OCEAN_SURFACE_WOODBLOCK.indexOf("col = mix(col, uHaze, storm * 0.9 * smoothstep(0.5, 1.0, farV));"));
    expect(i).toBeLessThan(OCEAN_SURFACE_WOODBLOCK.indexOf("col = wbAizuri(col, mix(wbSat, 1.0, 0.75 * wbBreak));"));
    expect(OCEAN_SURFACE).not.toContain("uWbHorizonHaze");
  });
});

describe("woodblock sea: unified night reflections (P1-14)", () => {
  it("lays the moon path as crisp silver brush-ribbons under the one cap, taking the soft column over", () => {
    for (const hex of Object.values(WB_MOON_PATH)) expect(isAlarmScarlet(hex)).toBe(false);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float pathK = max(goldK, moonK);");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("if (pathK > 0.001 && dot(view, ray) > 0.0)");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("goldC = mix(goldC, moonC * (wbReflCap / wbLuma(moonC)), moonMix);");
    // the solar ribbon takes its own deep pigment (dawn rose-pearl … dusk gold); the PSI arc's gold twin keeps uWbGoldDeep
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("vec3 goldC = mix(uWbRibbonDeep, uWbGoldPale, paleK);");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("col = mix(col, uWbGoldDeep * mix(1.0, 0.45, uNight) / uWbExposure, psiGold * 0.7);");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("wbRibbons(goldQ, crestPh, goldAa)");   // the derivative is taken outside the branch
    expect(OCEAN_SURFACE_WOODBLOCK.indexOf("float goldAa = fwidth(goldQ.y);")).toBeLessThan(OCEAN_SURFACE_WOODBLOCK.indexOf("if (pathK > 0.001"));
    expect(slice(OCEAN_SURFACE_WOODBLOCK, "vec3 glint = uGlintCol", "float atlasGlare")).toContain("* (1.0 - smoothstep(0.35, 0.8, uNight))");
  });

  it("caps the lantern glints by their headroom under the one cap and lets a column reach up to 85 m", () => {
    expect(WB_GLINT_REACH_M).toBe(85);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`float reach = min(min(pos.w, ${WB_GLINT_REACH_M.toFixed(1)}), 3.0 + min(pos.y, 10.0) * length(stepV) * 0.6);`);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("wbGl *= min(1.0, max(wbReflCap / max(uWbExposure, 1e-3) - wbLuma(col), 0.0) / max(wbLuma(wbGl), 1e-5));");
    // the Medium tier caps the count cleanly through the uniform (never a define)
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("if (float(i) >= uNightGlintCount) break;");
  });

  it("caps the sail mirror on the same ladder and fades it off the moonlit Shoals plate", () => {
    expect(SAIL_REFLECTION_FRAG).toContain(`uLamp * (${REFLECTION_LAMP_CAP.toFixed(2)} * uWbLadderRef / max(dot(uLamp, LUMA), 1e-4))`);
    expect(SAIL_REFLECTION_SEA_UNIFORMS).toContain("uWbShoals");
    expect(REFLECTION_SHOALS_MASK[0]).toBeGreaterThan(1.187);   // past every bow and the lip's nearest reach
    expect(SAIL_REFLECTION_FRAG).toContain(`(1.0 - smoothstep(${REFLECTION_SHOALS_MASK[0].toFixed(2)}, ${REFLECTION_SHOALS_MASK[1].toFixed(2)}, shoalsR))`);
    const sys = new SailReflectionSystem(2);
    expect(sys.material.uniforms.uWbLadderRef).toBeDefined();
    expect((sys.material.uniforms.uWbShoals!.value as THREE.Vector4).z).toBe(0);   // off until the v3 sea is bound
    sys.dispose();
  });
});

describe("woodblock sea: the Koi Lagoon hole (the printed disc owns its water)", () => {
  const main = OCEAN_SURFACE_WOODBLOCK.slice(OCEAN_SURFACE_WOODBLOCK.indexOf("void main()"));
  it("discards inside the lagoon ellipse on v3 only, last: after every derivative and implicit tap, before the outputs", () => {
    expect(OCEAN_SURFACE_WOODBLOCK).toMatch(/uniform vec4 [^;]*\buWbKoiHole\b/);
    expect(OCEAN_SURFACE).not.toContain("uWbKoiHole");
    expect(OCEAN_SURFACE).not.toContain("discard");
    const hole = main.indexOf("if (uWbKoiHole.z > 0.0 && length((vWorld.xz - uWbKoiHole.xy) * uWbKoiHole.zw) < 0.995) discard;");
    expect(hole).toBeGreaterThan(0);
    expect(main.match(/discard;/g)).toHaveLength(1);
    const taps = [...main.matchAll(/\b(texture2D|texture|textureLod|fwidth|dFdx|dFdy|wbStep|wbRibbons|wbCarve)\s*\(/g)].map((m) => m.index!);
    expect(taps.length).toBeGreaterThan(10);
    for (const i of taps) expect(i).toBeLessThan(hole);
    expect(hole).toBeLessThan(main.indexOf("gl_FragColor = "));
    expect(hole).toBeLessThan(main.indexOf("gInk = wbInkTexel("));
  });

  it("insets the hole inside the disc's 56-station rim, so no sea gap opens along the stone bank", () => {
    type Island = { id: string; land: Array<{ holes: Array<Array<[number, number]>> }> };
    const hole = (layoutJson as unknown as { islands: Island[] }).islands.find((i) => i.id === "stroll-garden")!.land[0]!.holes[0]!;
    const l = lagoonFrom(hole, 0)!;
    const pos = koiLagoonGeometry(l).getAttribute("position");
    const rim = 1 + (KOI_LAGOON_RINGS - 1) * KOI_LAGOON_SEGMENTS;
    let minR = Infinity;
    for (let i = 0; i < KOI_LAGOON_SEGMENTS; i++) {
      const a = rim + i, b = rim + ((i + 1) % KOI_LAGOON_SEGMENTS);
      for (let k = 0; k <= 32; k++) {
        const s = k / 32;
        const x = pos.getX(a) * (1 - s) + pos.getX(b) * s, z = pos.getZ(a) * (1 - s) + pos.getZ(b) * s;
        minR = Math.min(minR, Math.hypot((x - l.x) / l.rx, (z - l.z) / l.rz));
      }
    }
    expect(WB_KOI_HOLE_INSET).toBe(0.995);
    expect(minR).toBeGreaterThan(WB_KOI_HOLE_INSET);           // the disc still covers every discarded fragment
    expect(minR - WB_KOI_HOLE_INSET).toBeLessThan(0.01);       // and the sea hole reaches out nearly to the bank
  });
});

describe("woodblock sea: the V-wake prints apart, in the shared night-capped wake ink (P2-08)", () => {
  it("keeps the V-wake out of the legacy surf/reef foam on v3 (v2 unchanged) and prints it with wbWakeInk", () => {
    expect(OCEAN_SURFACE).toContain("float foam = max(max(surf, caps), max(reef, wake))");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float foam = max(max(surf, caps), reef)");
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("float wbWakeK = wake * (1.0 - smoothstep(0.83, 0.99, farK));");
    expect(OCEAN_SURFACE_WOODBLOCK).toMatch(/col = mix\(col, wbWakeInk\(mix\(vec3\([^)]*\), vec3\([^)]*\), clamp\(uNight, 0\.0, 1\.0\)\)\), clamp\(wbWakeK, 0\.0, 1\.0\)\);/);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain("vec3 wbWakeInk(vec3 ink)");
  });

  it("holds a saturated moving wake at full night under 0.12 x B on High and Medium (one program; any exposure)", () => {
    const Y = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    // CPU twin of wbWakeInk(ink) then the display (× exposure), the wake mask saturated (wbWakeK = 1)
    const printed = (night: number, exposure: number, ref: number) => {
      const ink = WB_WAKE_DAY_LIN.map((d, i) => d + (WB_WAKE_NIGHT_LIN[i]! - d) * night);
      const c = ink.map((v) => v / Math.max(exposure, 1e-3));
      const y = Y(c) * exposure;
      const k = 1 + (Math.min(1, (WB_WAKE_INK.nightCap * ref) / Math.max(y, 1e-4)) - 1) * night;
      return Y(c.map((v) => v * k)) * exposure;
    };
    const B = WB_FINISHED_BEACON;
    // High and Medium share the woodblock sea program (uWbDetail is a uniform weight, not a define); the legacy foam
    // printed Y 0.1378 here at 2^0.42 exposure, over the 0.12 B = 0.102 cap
    for (const tier of ["high", "medium"] as const) {
      for (const exposure of [1, 2 ** 0.42, 2, 0.6]) {
        expect(printed(1, exposure, B), `${tier} @ ${exposure}`).toBeLessThanOrEqual(WB_WAKE_INK.nightCap * B + 1e-9);
      }
    }
    expect(printed(0, 2 ** 0.42, B)).toBeGreaterThan(0.5);          // still bright washi paper by day
    expect(WB_WAKE_INK.nightCap * B).toBeLessThan(0.1378);
  });
});

/** glslangValidator compile check of the v3 sea (Full + Low) and the sail mirror (GLSL ES 3.00, three's prefix emulated). */
describe.skipIf(!GLSLANG)("woodblock sea programs compile under glslangValidator (GLSL ES 3.00)", () => {
  const PREFIX = `
precision highp float;
precision highp int;
precision highp sampler2DShadow;
uniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
`;
  // three's GLSL1 → GLSL3 shims for a ShaderMaterial without glslVersion (the ocean)
  const LEGACY = `
#define varying in
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
#define texture2D texture
`;
  it("compiles OCEAN_SURFACE_WOODBLOCK on Full and Low, and SAIL_REFLECTION_FRAG on both", () => {
    for (const lite of [false, true]) {
      const d = lite ? "#define HB_LITE\n" : "";
      expect(compileGlsl(`sea-${lite ? "low" : "full"}.frag`, `#version 300 es\n${d}${LEGACY}${PREFIX}${OCEAN_SURFACE_WOODBLOCK}`)).toBe("");
      expect(compileGlsl(`sail-${lite ? "low" : "full"}.frag`, `#version 300 es\n${d}${PREFIX}${SAIL_REFLECTION_FRAG}`)).toBe("");
    }
  });
});

describe("calligraphic sea vs the v2 ocean (moved from the woodblock renderer suite)", () => {
  it("the woodblock sea deletes the 470–560 m mainland fade; v2 keeps it", () => {
    expect(OCEAN_FRAG).toContain("smoothstep(470.0, 560.0");
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("470.0");
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("560.0");
    expect(OCEAN_FRAG).not.toContain("gInk");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("gInk");
  });

  it("fairways are static and undirected; the PSI arc waits for the Atlas", () => {
    const fair = OCEAN_FRAG_WOODBLOCK.slice(OCEAN_FRAG_WOODBLOCK.indexOf("float wbFairway"), OCEAN_FRAG_WOODBLOCK.indexOf("float wbPsiArc"));
    expect(fair.length).toBeGreaterThan(40);
    expect(fair).not.toContain("uTime");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("uAtlasMix");
    expect(OCEAN_FRAG_WOODBLOCK).toMatch(/smoothstep\(0\.35/);
  });

  it("the woodblock sea: dusk gold bars, lamp reflections hugging the lamp, a moonlit night Shoals; v2 untouched", () => {
    // dusk broken-gold bars aligned to LOW_SUN_TOP (0.36) and masked out in Atlas; v2 untouched
    expect(OCEAN_FRAG_WOODBLOCK).toContain("uWbGoldDeep");
    expect(OCEAN_FRAG_WOODBLOCK).toMatch(/smoothstep\(0\.08, 0\.35, duskLowSun\)/);
    expect(OCEAN_FRAG_WOODBLOCK).toContain("atlasGlare");
    expect(OCEAN_FRAG).not.toContain("uWbGoldDeep");
    // no detached floating ovals: v3 lamp glints are columns from the lamp's foot; the pool taps sit 0.4..1.4 stepV out
    expect(OCEAN_FRAG).toContain("stepV * pos.y - pos.xz");
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("stepV * pos.y - pos.xz");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("stepV * (0.4 + float(j) * 0.5)");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("min(light / (1.0 + light), vec3(0.55))");
    expect(OCEAN_FRAG).toContain("stepV * (0.76 + float(j) * 2.3)");
    // the night Shoals: moonlit celadon-ivory, never a neon pool
    expect(SHOALS_NIGHT_VALUE).toBeLessThanOrEqual(0.3);
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("mix(1.0, 0.55, uNight)");
    // three razor-fine feathered suhama rings, fainter outward, quiet round the timber finger piers
    expect(SUHAMA_RINGS_M).toHaveLength(3);
    expect([...SUHAMA_WEIGHTS]).toEqual([...SUHAMA_WEIGHTS].sort((a, b) => b - a));
    const suhama = OCEAN_FRAG_WOODBLOCK.slice(OCEAN_FRAG_WOODBLOCK.indexOf("vec2 wbSuhama"), OCEAN_FRAG_WOODBLOCK.indexOf("float wbFairway"));
    expect(suhama).toContain("smoothstep(0.35 * px, 1.1 * px");
    expect(suhama).toContain("pier");
    // the thin-land probe runs at all pitches (crosses a finger pier but not an island); v2 never probes
    expect(SUHAMA_PIER_HUSH).toBeGreaterThanOrEqual(0.75);
    expect(OCEAN_FRAG_WOODBLOCK).toContain(`(max(c0, 0.0) + ${SUHAMA_THIN_LAND_M.toFixed(1)})`);
    expect(OCEAN_FRAG).not.toContain("thinK");
    // the storm sea dissolves into the painted horizon's mist
    expect(OCEAN_FRAG_WOODBLOCK).toContain("uHorizonDepr");
  });

  it("puts the v3 sea's horizon on radial distance and skips the Atlas contours outside the Atlas", () => {
    expect(OCEAN_FRAG_WOODBLOCK).toContain("float farV = clamp(d * tan(uHorizonDepr) / max(uCameraPos.y, 1.0), 0.0, 1.2);");
    expect(OCEAN_FRAG_WOODBLOCK).not.toContain("dot(front, view) / uHorizonDist");
    // the legacy sea keeps its forward depth byte for byte
    expect(OCEAN_FRAG).toContain("float farK = dot(front, view) / uHorizonDist;");
    const gate = OCEAN_FRAG_WOODBLOCK.indexOf("if (uAtlasMix > 0.05) {");
    expect(gate).toBeGreaterThan(0);
    for (const call of ["wbSuhama(coastPig", "wbSeaStreams(coastPig", "wbFairway(uv)"]) {
      expect(OCEAN_FRAG_WOODBLOCK.indexOf(call)).toBeGreaterThan(gate);
    }
    expect(OCEAN_FRAG_WOODBLOCK.indexOf("}", OCEAN_FRAG_WOODBLOCK.indexOf("rake * 0.55);"))).toBeLessThan(OCEAN_FRAG_WOODBLOCK.indexOf("// Broken glint"));
    // the storm mist on both lines is the world haze (on v3: the dome's horizon ÷ exposure)
    expect(OCEAN_FRAG_WOODBLOCK.match(/col = mix\(col, uHaze, storm \* 0\.9/g)).toHaveLength(2);
  });
});
