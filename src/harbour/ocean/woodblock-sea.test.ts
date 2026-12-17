/**
 * PharosVille 2.1 woodblock sea (v3 only): the four mineral bands and calligraphic swell strokes, the Atlas sea-stream
 * contours, the shared crest phase, the liquid-gold brush-ribbons, the mirrored Heptastadion, the engraved PSI arc and
 * the boosted sail mirror. The v2 sea is pinned byte for byte by engine/shader-identity.test.ts.
 */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { isAlarmScarlet, NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { archMirrorParams, FAIRWAYS_FLIP_Y, fairwayTexel, psiArcOn } from "./ocean-system";
import type { Bounds4 } from "./sea-sdf";
import {
  REFLECTION_LADDER_MAX, REFLECTION_LAMP, REFLECTION_LAMP_CAP, REFLECTION_NIGHT_CAP, REFLECTION_OVALS, REFLECTION_PRINT_MASTS, reflectionDusk,
  SAIL_REFLECTION_FRAG, SAIL_REFLECTION_VERT, SailReflectionSystem, solarDusk,
} from "./sail-reflections";
import {
  ARCH_LAMP_AMBER, ARCH_LAMP_CAP, ARCH_LAMP_GLOW, ARCH_LAMP_LADDER_MAX, ARCH_LAMP_NIGHT, ARCH_LAMP_REACH_M, ARCH_LAMP_SHEAR, ARCH_LAMP_SPAN_M,
  ARCH_PIER, crestPhase, FAIRWAY_RAKE_FADE, FAIRWAY_RANGE_M, OCEAN_SURFACE, OCEAN_SURFACE_WOODBLOCK, PSI_ARC_LAND_M, PSI_ARC_MAJOR_DEG,
  PSI_ARC_TICK_DEG, SEA_STREAM_CONTOURS_M, SEA_STREAM_WEIGHTS, SUHAMA_RINGS_M, WB_SEA_BAND_EDGES, WB_SEA_BANDS, WB_SEA_NIGHT, WB_SEA_STORM,
  WB_COVE_GLINT, WB_SHORE_REACH_M, WB_SHORE_WEIGHTS, WB_SWELL_STROKES_M,
} from "./shaders/surface";
import { swellPhase } from "./waves";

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

  it("holds the arch lamps' water bars and the sail lamp accent inside Law 4, in amber", () => {
    // Law 4: decorative water reflections finish <= 0.165 linear Y (a quarter of the ~0.685 finished beacon)
    expect(ARCH_LAMP_CAP).toBeLessThanOrEqual(0.15);
    expect(ARCH_LAMP_CAP).toBeLessThan(ARCH_LAMP_LADDER_MAX);
    expect(ARCH_LAMP_LADDER_MAX).toBe(NIGHT_LUMINANCE_LADDER.decorativeLanternMax);
    expect(REFLECTION_LAMP_CAP).toBeLessThanOrEqual(0.15);
    expect(REFLECTION_NIGHT_CAP).toBeLessThanOrEqual(0.16);
    expect(REFLECTION_LADDER_MAX).toBe(NIGHT_LUMINANCE_LADDER.decorativeLanternMax);
    // finished: mix(water, amber at the cap, <= 0.7) never exceeds the cap over night water at or under it
    for (const water of [0, 0.02, 0.08, ARCH_LAMP_CAP]) expect(water + (ARCH_LAMP_CAP - water) * 0.7).toBeLessThanOrEqual(0.15 + 1e-12);
    for (const hex of [ARCH_LAMP_AMBER, REFLECTION_LAMP]) expect(isAlarmScarlet(hex)).toBe(false);
    expect(OCEAN_SURFACE_WOODBLOCK).toContain(`(${ARCH_LAMP_CAP.toFixed(3)} / wbLuma(archAmber))`);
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
    const barRank = lampRank(bead[0], bead[1], bead[2], lampJitter(bead[0], bead[2]), wp);
    expect(barRank).toBeCloseTo(beadRank, 12);
    const lit = (night: number, glow: number, rank: number, arrive: number) =>
      ss(ARCH_LAMP_NIGHT[0], ARCH_LAMP_NIGHT[1], night) * ss(ARCH_LAMP_GLOW[0], ARCH_LAMP_GLOW[1], lampGlow(glow, rank, 0.35, arrive));
    expect(lit(0, 1, barRank, 1)).toBe(0);
    expect(lit(0.2, 1, barRank, 1)).toBe(0);
    expect(lit(1, 0, barRank, 1)).toBe(0);
    expect(lit(1, 1, barRank, 0)).toBe(0); // zero arrival: dark on both Full and Lite
    expect(lit(1, 1, barRank, 0.24)).toBeCloseTo(lit(1, 1, beadRank, 0.24), 12); // exact partial-wave parity with bead
    expect(lit(1, 1, barRank, 1)).toBe(1); // full ignition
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
    expect(SAIL_REFLECTION_FRAG).toContain(`mix(16.0, ${REFLECTION_NIGHT_CAP.toFixed(2)}, smoothstep(`);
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

  it("leaves RT1 untouched under NormalBlending (gInk = vec4(0.0), no gold-bit blend corruption)", () => {
    expect(SAIL_REFLECTION_FRAG).toContain("gInk = vec4(0.0);");
    expect(SAIL_REFLECTION_FRAG).not.toContain("wbInkTexel");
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
