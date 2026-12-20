/**
 * The sovereign 360° woodblock sky dome (v3): One Scarlet firewall on every decorative sky pigment, the four seamless
 * receding craggy shakkei ranges (one asymmetric twin peak, never a cone) and their valley mist into the One Horizon
 * haze (P1-07), the sculpted kumogata banks (P1-08), the snow sky and the soft rain curtains (P1-09), the
 * three-magnitude organic starfield, Subaru, Canopus and the hero moon on their Law 4 rungs with an indigo earthshine
 * (P1-11), the rayless graded sun and the Atlas dissolve. glslangValidator compiles the dome (Full / Low) where installed.
 */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { hexToHsl, HORIZON_PAPER, inWarmHueGuard, isAlarmScarlet, NIGHT_HORIZON_INDIGO, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import { WB_FINISHED_BEACON, woodblockGlobals } from "../world/shaders/woodblock";
import {
  CANOPUS, canopusDir, CLOUD_EASE, CLOUD_HIGH_DETAIL, CLOUD_LAYERS, CLOUD_LOBES, CLOUD_NIGHT_ALPHA, CLOUD_TONES, cloudCell, cloudFade, cloudPresence,
  COASTAL_RIDGE, CRAG_MEAN, cragNoise, EARTHSHINE, HORIZON_FADE_DEG, horizonFade, KUMOGATA, kumogataLobes, kumogataSdf, type KumogataLobe,
  LOW_RANGES_DETAIL, lumaOf, MID_CLOUD_TOP, moonLit, skyDir, STAR_BAND, starBandOffsetDeg, stormSkyCover, worldRayFromNdc, MILKY_SILVER, MOON_AUREOLE, MOON_LIT_RUNG, MOON_RADIUS, MOON_SCALE, MOON_SHADER_CAP, MOON_TINT,
  moonLitPeakY, NIGHT_SKY, RAIN_CURTAINS, RAIN_NEEDLES, RANGE_HORIZON_ANCHOR, rangeFootDepression, rangeRelief, rangeReliefTaper, rangeTop,
  rangeValleyMist, rayAzEl, ridgeEnvelope, ridgeNoise, SEABIRDS, SHAKKEI_SEA_EDGE_M, SKY_DECORATIVE_HEXES, SKY_GRADE, skyGradePassage, snowSkyK,
  STAR_LAYERS, STAR_PEAK, STAR_RUNG, STORM_BREAK, stormBreak, STORM_TIERS, SUBARU, subaruDirs, SUN_DISC_RAMP, SUN_RADIUS, twinPeakProfile,
  TWIN_PEAK, WASHES, WB_STORM_SKY_GLSL, WoodblockSkyDome, WOODBLOCK_SKY_FRAG, WOODBLOCK_SKY_VERT, YUKIZORA, type WoodblockSkyState,
} from "./woodblock-sky";
import { seasonSkyUniform } from "./season-sky";
import { moonStationClearOfLantern, WOODBLOCK_MOON_EAST_DEG } from "./sky-system";
import { compileGlsl, GLSLANG } from "../test-support/glslang";

const TAU = 2 * Math.PI;

describe("One Scarlet firewall (Law 2) across the sky's decorative pigments", () => {
  it("keeps every sun, moon, cloud, star, night and range pigment outside the alarm band", () => {
    expect(SKY_DECORATIVE_HEXES.length).toBeGreaterThanOrEqual(15);
    for (const hex of SKY_DECORATIVE_HEXES) expect(isAlarmScarlet(hex), hex).toBe(false);
    for (const hex of [WOODBLOCK_TOKENS.sunDiscCore, WOODBLOCK_TOKENS.sunDiscEdge]) expect(isAlarmScarlet(hex)).toBe(false);
    // P1 remediation: and every one inside the One Warm-Hue rule (H >= 36° or S <= 0.44)
    for (const hex of [...SKY_DECORATIVE_HEXES, WOODBLOCK_TOKENS.sunDiscCore, WOODBLOCK_TOKENS.sunDiscEdge]) {
      const { hDeg, s } = hexToHsl(hex);
      expect(inWarmHueGuard(hex), `${hex} (H ${hDeg.toFixed(1)}°, S ${s.toFixed(2)})`).toBe(false);
    }
    expect(WOODBLOCK_TOKENS.sunDiscEdge).toBe(SUN_DISC_RAMP.edge);
  });

  it("grades the rayless apricot sun light → warm, every stop paler than the alarm band's lightness cap", () => {
    const ramp = [SUN_DISC_RAMP.highlight, SUN_DISC_RAMP.core, SUN_DISC_RAMP.edge, SUN_DISC_RAMP.rim];
    const l = ramp.map((h) => hexToHsl(h).l);
    for (let i = 1; i < l.length; i++) expect(l[i]!).toBeLessThan(l[i - 1]!);
    for (const v of l) expect(v).toBeGreaterThan(0.68);
    // the brief's #ec9a6a rim would print as alarm scarlet (hue 22°, sat 0.77, L 0.671); the old #f0a878 / #f0b78a
    // rim and edge broke the One Warm-Hue rule (24° / 26.5°): the disc now grades into gold at H >= 36°
    expect(isAlarmScarlet("#ec9a6a")).toBe(true);
    expect(inWarmHueGuard("#f0a878") && inWarmHueGuard("#f0b78a")).toBe(true);
    expect(SUN_DISC_RAMP.rim).toBe("#dbba84");
    for (const hex of ramp) expect(hexToHsl(hex).hDeg).toBeGreaterThanOrEqual(36);
    // no rays, no Hinomaru, no cone anywhere in the program
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/fuji|hinomaru|\brays?\b|sunburst/i);
  });
});

describe("four seamless receding ink-wash ranges", () => {
  it("recede far → near: nearer, lower, denser and inkier, with the twin peak on the far range only", () => {
    expect(WASHES).toHaveLength(4);
    for (let i = 1; i < WASHES.length; i++) {
      expect(WASHES[i]!.dist).toBeLessThan(WASHES[i - 1]!.dist);
      expect(WASHES[i]!.h).toBeLessThan(WASHES[i - 1]!.h);
      expect(WASHES[i]!.air).toBeLessThan(WASHES[i - 1]!.air);
      expect(WASHES[i]!.ink).toBeGreaterThanOrEqual(WASHES[i - 1]!.ink);
      // P1-07 the crags sharpen toward the near coast; the far ranges stand in more valley air
      expect(WASHES[i]!.crag).toBeGreaterThan(WASHES[i - 1]!.crag);
      expect(WASHES[i]!.mist).toBeLessThan(WASHES[i - 1]!.mist);
    }
    // the far range is the sunlit parchment, the near one deep Prussian indigo
    expect(hexToHsl(WASHES[0].tint).l).toBeGreaterThan(hexToHsl(WASHES[3].tint).l);
    expect(WOODBLOCK_SKY_FRAG).toContain("for (int i = 0; i < 4; i++)");
    expect(WOODBLOCK_SKY_FRAG).toContain("if (i == 0) top = max(top, twinPeak(");
    // the saddle summit belongs to the far range; nearer ranges carry no peak there
    expect(rangeTop(0, TWIN_PEAK.west.at)).toBeGreaterThan(0.042);
    for (let i = 1; i < 4; i++) {
      let peak = 0;
      for (let k = 0; k < 720; k++) peak = Math.max(peak, rangeTop(i, -Math.PI + (k * TAU) / 720));
      // ridge harmonics peak at 1, the crags at 1 − CRAG_MEAN: no spire ever outgrows the sanctuary's lower summit
      expect(peak).toBeLessThan((WASHES[i]!.h + WASHES[i]!.amp * (1 + WASHES[i]!.crag * (1 - CRAG_MEAN))) * 1.01);
      expect(peak).toBeLessThan(TWIN_PEAK.east.h);
    }
  });

  it("wrap the full 0..2π with no seam at ±π, from any camera position", () => {
    for (const [x, z] of [[0, 0], [400, -900], [-1200, 300]] as const) {
      for (let i = 0; i < 4; i++) {
        expect(Math.abs(rangeTop(i, Math.PI - 1e-9, x, z) - rangeTop(i, -Math.PI + 1e-9, x, z))).toBeLessThan(1e-6);
        let worst = 0;
        for (let k = 0; k < 3600; k++) {
          const a = -Math.PI + (k * TAU) / 3600;
          worst = Math.max(worst, Math.abs(rangeTop(i, a + TAU / 3600, x, z) - rangeTop(i, a, x, z)));
          // the far ranges hold a ridge on every bearing (no blank sea-line behind any harbour); the near coastal
          // ridges may dip into the sea between headlands
          if (i < 2) expect(rangeTop(i, a, x, z)).toBeGreaterThan(0);
        }
        expect(worst).toBeLessThan(0.003);
      }
    }
    expect(Math.abs(ridgeNoise(Math.PI, 1.3) - ridgeNoise(-Math.PI, 1.3))).toBeLessThan(1e-9);
    expect(WASHES[0].h * COASTAL_RIDGE).toBeGreaterThan(0.009);
  });

  it("keeps the sanctuary an asymmetric twin (Law 1): two unequal summits, never a symmetric cone", () => {
    const h = Array.from({ length: 801 }, (_, i) => twinPeakProfile(-0.4 + i * 0.001));
    const maxima = h.filter((v, i) => i > 0 && i < h.length - 1 && v > h[i - 1]! && v >= h[i + 1]!);
    expect(maxima).toHaveLength(2);
    expect(maxima[0]).not.toBeCloseTo(maxima[1]!, 3);
    // the west summit stays the taller, both held low enough for the Passage's thin sky to breathe above them
    expect(TWIN_PEAK.west.h).toBeGreaterThan(TWIN_PEAK.east.h);
    expect(TWIN_PEAK.west.h).toBeLessThanOrEqual(0.045);
  });

  it("stacks all four ranges above the Passage's sea line (no range sunk into a flat grey-blue bar)", () => {
    const D = Math.PI / 180;
    const camY = 16 + Math.sin(15 * D) * 410, camX = -6, camZ = -56 + Math.cos(15 * D) * 410;
    // the projected-grid sea ends at the horizon distance (≥ 3600 m) × 1.05
    const seaEdge = -camY / (3600 * 1.05);
    expect(RANGE_HORIZON_ANCHOR).toBeGreaterThan(0);
    expect(RANGE_HORIZON_ANCHOR).toBeLessThan(1);
    expect(rangeFootDepression(0, camY)).toBeCloseTo(camY / WASHES[0].dist, 12);
    for (let i = 1; i < 4; i++) {
      // nearer feet sit lower than farther ones (true parallax order), yet above the sea line
      expect(rangeFootDepression(i, camY)).toBeGreaterThan(rangeFootDepression(i - 1, camY));
      expect(rangeFootDepression(i, camY)).toBeLessThan(camY / WASHES[i]!.dist);
      let mean = 0;
      for (let k = 0; k < 360; k++) mean += rangeTop(i, -Math.PI + (k * TAU) / 360, camX, camZ) - rangeFootDepression(i, camY);
      expect(mean / 360).toBeGreaterThan(seaEdge + 0.006);
    }
    // near level (the Waterline masthead) the anchor changes nothing visible
    expect(Math.abs(rangeFootDepression(3, 6.5) - 6.5 / WASHES[3].dist)).toBeLessThan(1e-3);
    expect(WOODBLOCK_SKY_FRAG).toContain("float elI = el + mix(uCam.y / dists[i], uCam.y / dists[0], i == 0 ? 0.0 : 0.4500);");
    expect(WOODBLOCK_SKY_FRAG).toContain("float valley = 1.0 - smoothstep(0.0, max(relief * mists[i], fades[i]), elE);");
  });

  it("P1 remediation: anchors every valley mist to the common apparent sea edge (no dark stripe, no dark wedge)", () => {
    const D = Math.PI / 180;
    // the projected-grid sea ends at its horizon distance (>= 3600 m) × 1.05: the common edge every range dissolves into
    expect(SHAKKEI_SEA_EDGE_M).toBeCloseTo(3600 * 1.05, 9);
    expect(WOODBLOCK_SKY_FRAG).toContain(`float elE = el + uCam.y / ${SHAKKEI_SEA_EDGE_M.toFixed(4)};`);
    expect(WOODBLOCK_SKY_FRAG).toContain("float relief = top - (elI - elE);");
    for (const camY of [6.5, 60, 16 + Math.sin(15 * D) * 410]) {
      const seaEdge = -camY / SHAKKEI_SEA_EDGE_M;
      for (let i = 0; i < 4; i++) for (const top of [-0.002, 0.001, 0.004, WASHES[i]!.h, 0.03]) {
        // at (and under) the sea's edge every range is the One Horizon haze, whatever its crest height
        expect(rangeValleyMist(i, seaEdge, top, camY)).toBe(1);
        expect(rangeValleyMist(i, seaEdge - 0.004, top, camY)).toBe(1);
        // the mist climbs over at least the range's minimum fade (a low crest never collapses it into an ink stripe)
        expect(rangeValleyMist(i, seaEdge + WASHES[i]!.fade * 0.5, top, camY)).toBeGreaterThan(0.25);
        // and the crest's relief above the sea edge is never less than its crest over its own foot (the feet ride above it)
        expect(rangeRelief(i, top, camY)).toBeGreaterThanOrEqual(top - 1e-12);
      }
    }
    // the near Prussian ridge: the widest minimum fade, a relief taper, and less ink on a low crest
    expect(WASHES[3].fade).toBe(Math.max(...WASHES.map((w) => w.fade)));
    expect(WASHES[3].fade).toBeGreaterThanOrEqual(0.006);
    expect(rangeReliefTaper(3, -0.01, 6.5)).toBe(0);
    expect(rangeReliefTaper(3, 0.0001, 6.5)).toBeLessThan(0.1);
    expect(rangeReliefTaper(3, WASHES[3].h, 6.5)).toBeGreaterThan(0.6);
    expect(rangeReliefTaper(0, 0.0001, 6.5)).toBe(1);
    expect(WOODBLOCK_SKY_FRAG).toContain("uInkShadow, inks[i] * smoothstep(0.0, hs[i], top));");
    expect(WOODBLOCK_SKY_FRAG).toContain("float ridgeAlpha = m * taper * (1.0 - 0.52 * uWeather.x) * horizonK;");
    // the crest keeps its own parallax (the shift and the anchored foot are untouched)
    expect(WOODBLOCK_SKY_FRAG).toContain("float shift = dot(uCam.xz, lateral) / dists[i];");
  });

  it("P1-07 carves craggy shakkei spires, scaled by the tier (Low keeps smooth ridges and two crisp planes)", () => {
    // the crag noise is zero-mean round the whole circle (it notches as much as it rises) and seamless at ±π
    for (const seed of [1, 3.7, 9.1]) {
      let mean = 0;
      for (let k = 0; k < 3600; k++) mean += cragNoise(-Math.PI + (k * TAU) / 3600, seed) / 3600;
      expect(Math.abs(mean)).toBeLessThan(1e-3);
      expect(Math.abs(cragNoise(Math.PI, seed) - cragNoise(-Math.PI, seed))).toBeLessThan(1e-9);
    }
    // detail 0 is the old smooth ridge exactly; the crags cut sharp spires (the slope snaps at each summit, where the
    // smooth harmonics only ever bend) and roughen the whole silhouette, more on the near coast
    const h = TAU / 2880;
    const scan = (i: number, detail: number) => {
      let travel = 0, kink = 0;
      for (let k = 0; k < 2880; k++) {
        const a = -Math.PI + k * h, f0 = rangeTop(i, a - h, 0, 0, 0, detail), f1 = rangeTop(i, a, 0, 0, 0, detail), f2 = rangeTop(i, a + h, 0, 0, 0, detail);
        travel += Math.abs(f2 - f1);
        kink = Math.max(kink, Math.abs((f2 - f1) / h - (f1 - f0) / h));
      }
      return { travel, kink };
    };
    let lastGain = 0;
    for (let i = 1; i < 4; i++) {
      const a = 0.9, w = WASHES[i]!;
      expect(rangeTop(i, a, 0, 0, 0, 0)).toBeCloseTo((w.h + w.amp * ridgeNoise(a, i * 2.7 + 1)) * ridgeEnvelope(a), 12);
      const smooth = scan(i, 0), med = scan(i, 0.5), high = scan(i, 1);
      expect(high.kink).toBeGreaterThan(smooth.kink * 5);
      expect(med.kink).toBeGreaterThan(smooth.kink * 2);
      expect(high.travel).toBeGreaterThan(smooth.travel * 1.15);
      expect(high.travel / smooth.travel).toBeGreaterThan(lastGain);
      lastGain = high.travel / smooth.travel;
    }
    expect(WOODBLOCK_SKY_FRAG).toContain("float cragK = clamp(uWbDetail, 0.0, 1.0);");
    expect(WOODBLOCK_SKY_FRAG).toContain("crags[i] * cragK * crag(az + shift, seed)");
    // Low prints the far and the near range only: a uniform skip, never a #define
    expect(LOW_RANGES_DETAIL).toBeGreaterThan(0);
    expect(LOW_RANGES_DETAIL).toBeLessThan(0.5);
    expect(WOODBLOCK_SKY_FRAG).toContain(`if (uWbDetail < ${LOW_RANGES_DETAIL.toFixed(4)} && (i == 1 || i == 2)) continue;`);
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/^\s*#\s*define\b/m);
    // the crest anti-aliasing comes from one fwidth hoisted above every varying branch (uniform control flow)
    expect(WOODBLOCK_SKY_FRAG).toContain("float aaEl = fwidth(el) * 1.2 + 1e-5;");
    expect(WOODBLOCK_SKY_FRAG).toContain("float m = wash(elI, top, aaEl, body);");
  });

  it("P1-07 One Horizon: every range foot dissolves into the published uWbHorizonHaze, with no second mist card", () => {
    // the valley mist reaches the One Horizon haze fully at the sea's edge (CPU mirror of the weight), and is gone at
    // its share of the crest's relief (a level camera: the relief is the crest)
    WASHES.forEach((w, i) => {
      expect(rangeValleyMist(i, 0, w.h, 0)).toBe(1);
      expect(rangeValleyMist(i, -0.01, w.h, 0)).toBe(1);
      expect(rangeValleyMist(i, Math.max(w.h * w.mist, w.fade), w.h, 0)).toBe(0);
    });
    expect(WOODBLOCK_SKY_FRAG).toContain("c = mix(c, uWbHorizonHaze, valley * mix(0.55, 1.0, valley));");
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/footMist|float mist = 1\.0 - smoothstep\(-0\.012/);
    // the night horizon mist is the indigo of the night horizon, no longer the cyan-teal that re-lit the #2175a1 bar
    expect(Math.abs(hexToHsl(NIGHT_SKY.mist).hDeg - hexToHsl(NIGHT_HORIZON_INDIGO).hDeg)).toBeLessThan(10);
    expect(Math.abs(hexToHsl("#3e7a86").hDeg - hexToHsl(NIGHT_HORIZON_INDIGO).hDeg)).toBeGreaterThan(15);
    // the dome reads the very uniform objects the surfaces read (one horizon, one ladder, one tier detail)
    const dome = new WoodblockSkyDome();
    const u = dome.material.uniforms;
    expect(u.uWbHorizonHaze).toBe(woodblockGlobals.uWbHorizonHaze);
    expect(u.uWbDetail).toBe(woodblockGlobals.uWbDetail);
    expect(u.uWbLadderRef).toBe(woodblockGlobals.uWbLadderRef);
    expect(u.uWbExposure).toBe(woodblockGlobals.uWbExposure);
    dome.dispose();
  });

  it("tightens the bokashi grade with pitch: tall Waterline sweep, cerulean-reaching Passage strip", () => {
    const D = Math.PI / 180;
    expect(skyGradePassage(-17 * D)).toBe(0);
    expect(skyGradePassage(SKY_GRADE.pitch[0])).toBe(0);
    expect(skyGradePassage(15 * D)).toBe(1);
    expect(skyGradePassage(10 * D)).toBeGreaterThan(0);
    expect(skyGradePassage(10 * D)).toBeLessThan(1);
    expect(SKY_GRADE.span).toEqual([0.62, 0.12]);
    expect(SKY_GRADE.foot).toEqual([0.14, 0.032]);
    // the Passage top ray (~3.5° above level) climbs past half of the grade toward the zenith pigment
    const top = 3.5 * D, span = SKY_GRADE.span[1];
    expect((top / span) ** 0.62).toBeGreaterThan(0.6);
    expect(WOODBLOCK_SKY_FRAG).toContain("float t = clamp(el / span, 0.0, 1.0);");
    expect(WOODBLOCK_SKY_FRAG).not.toContain("el / 0.62");
  });

  it("dissolves horizon, ranges and clouds into the deep Atlas sea tone across 52°..62°", () => {
    expect([...HORIZON_FADE_DEG]).toEqual([52, 62]);
    const deg = THREE.MathUtils.degToRad;
    expect(horizonFade(deg(51))).toBe(1);
    expect(horizonFade(deg(57))).toBeGreaterThan(0);
    expect(horizonFade(deg(57))).toBeLessThan(1);
    expect(horizonFade(deg(64))).toBe(0);
    expect(WOODBLOCK_SKY_FRAG).toContain("radians(52.0), radians(62.0)");
    expect(WOODBLOCK_SKY_FRAG).toContain("col = mix(mix(uSea, hor, 0.18), col, horizonK);");
  });
});

describe("P1-08 sculpted kumogata banks", () => {
  const cellRadOf = (layer: number) => TAU / CLOUD_LAYERS[layer]!.cells;
  const hashes = Array.from({ length: 60 }, (_, k) => ({ x: (k * 0.6180339) % 1, y: (k * 0.4142135 + 0.3) % 1, z: (k * 0.7320508 + 0.1) % 1 }));
  /** The bank's silhouette on a grid: covered width, height, area (rad²) under a season stretch. */
  const measure = (lobes: readonly KumogataLobe[], st = 1) => {
    const x1 = Math.max(...lobes.map((l) => (Math.abs(l.x) + l.r * l.fx) * st)), top = (1.2 * Math.max(...lobes.map((l) => l.y + l.r))) / st;
    const N = 160, M = 80, dx = (2 * x1) / N, dy = top / M;
    let area = 0, lo = Infinity, hi = -Infinity, height = 0;
    for (let a = 0; a <= N; a++) for (let b = 0; b <= M; b++) {
      const x = -x1 + dx * a, y = dy * b + 1e-9;
      if (kumogataSdf(x, y, lobes, st) > 0) { area += dx * dy; lo = Math.min(lo, x); hi = Math.max(hi, x); height = Math.max(height, y); }
    }
    return { width: hi - lo, height, area };
  };
  const bankMemo = new Map<string, ReturnType<typeof measure>>();
  const measureBank = (layer: number, k: number, st = 1) => {
    const key = `${layer}:${k}:${st}`;
    let hit = bankMemo.get(key);
    if (!hit) { hit = measure(kumogataLobes(layer, hashes[k]!), st); bankMemo.set(key, hit); }
    return hit;
  };
  /** The crown's top edge at x (the smooth union): bisected on the bank's signed distance. */
  const crown = (lobes: readonly KumogataLobe[], x: number, st = 1) => {
    if (!(kumogataSdf(x, 1e-9, lobes, st) > 0)) return 0;
    let lo = 0, hi = (2 * Math.max(...lobes.map((l) => l.y + l.r))) / st;
    for (let it = 0; it < 26; it++) { const mid = (lo + hi) / 2; if (kumogataSdf(x, mid, lobes, st) > 0) lo = mid; else hi = mid; }
    return lo;
  };
  /** Rounded summits along a crown profile standing at least `prom` above the saddles either side. */
  const summits = (prof: readonly number[], prom: number) => {
    let c = 0;
    for (let i = 1; i < prof.length - 1; i++) {
      if (!(prof[i]! > prof[i - 1]! && prof[i]! >= prof[i + 1]!)) continue;
      let l = prof[i]!, r = prof[i]!;
      for (let a = i - 1; a >= 0 && prof[a]! <= prof[i]!; a--) l = Math.min(l, prof[a]!);
      for (let a = i + 1; a < prof.length && prof[a]! <= prof[i]!; a++) r = Math.min(r, prof[a]!);
      if (prof[i]! - Math.max(l, r) > prom) c++;
    }
    return c;
  };

  it("are ~6.5:1 / ~7:1 Edo cloud scrolls, never the old 17.5:1 surfboard, with 3..5 scalloped crowns", () => {
    expect(CLOUD_LAYERS.map((l) => l.aspect)).toEqual([7, 6.5]);
    for (const layer of [0, 1]) for (let k = 0; k < 20; k++) {
      const lobes = kumogataLobes(layer, hashes[k]!);
      expect(lobes.length).toBeGreaterThanOrEqual(3);
      expect(lobes.length).toBeLessThanOrEqual(CLOUD_LOBES);
      const m = measureBank(layer, k);
      expect(m.width / m.height).toBeGreaterThan(CLOUD_LAYERS[layer]!.aspect * 0.85);
      expect(m.width / m.height).toBeLessThan(CLOUD_LAYERS[layer]!.aspect * 1.2);
      expect(m.width / m.height).toBeLessThan(9);
      // a scalloped crown: at least two rounded summits (2 % of the height proud), never a single smooth hump
      const x1 = Math.max(...lobes.map((l) => Math.abs(l.x) + l.r * l.fx)), prof = Array.from({ length: 801 }, (_, i) => crown(lobes, -x1 + (i * 2 * x1) / 800));
      expect(summits(prof, 0.02 * m.height)).toBeGreaterThanOrEqual(2);
    }
  });

  it("P1 remediation: sculpt graceful flat-bottomed scrolls (low long shoulders, a varied crown, smooth lobe joins)", () => {
    for (const layer of [0, 1]) for (const j of hashes.slice(0, 30)) {
      const lobes = kumogataLobes(layer, j);
      const tops = lobes.map((l) => l.y + l.r), peak = Math.max(...tops);
      // never a row of equal half-discs: the end shoulders sit well under the crown, and lower than their neighbours
      expect(tops[0]! / peak).toBeLessThan(0.9);
      expect(tops[tops.length - 1]! / peak).toBeLessThan(0.9);
      expect(peak - Math.min(...tops)).toBeGreaterThan(0.12 * peak);
      // the shoulders are the long flat lobes (the visible cap's half-width at the shelf ÷ its height), the crown the roundest
      const flat = lobes.map((l) => (l.r * l.fx * (l.y >= 0 ? 1 : Math.sqrt(1 - (l.y / l.r) ** 2))) / (l.y + l.r));
      const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;
      expect(Math.min(flat[0]!, flat[flat.length - 1]!)).toBeGreaterThan(1.3 * flat[tops.indexOf(peak)]!);
      expect(Math.min(flat[0]!, flat[flat.length - 1]!)).toBeGreaterThan(flat[tops.indexOf(peak)]!);
      expect(mean([flat[0]!, flat[flat.length - 1]!])).toBeGreaterThan(mean(flat.slice(1, -1)));
      // a smooth union: the joins fill softly (the soft distance never under the hard one, never more than its width)
      for (let k = 0; k <= 40; k++) {
        const x = (k / 40 - 0.5) * 2 * (Math.abs(lobes[0]!.x) + lobes[0]!.r * lobes[0]!.fx), y = 0.6 * peak;
        const hard = Math.min(Math.max(...lobes.map((l) => kumogataSdf(x, y, [{ ...l }]))), y);
        const soft = kumogataSdf(x, y, lobes);
        expect(soft).toBeGreaterThanOrEqual(hard - 1e-12);
        expect(soft - hard).toBeLessThanOrEqual(lobes[0]!.k * Math.log(CLOUD_LOBES) + 1e-12);
      }
    }
    // the shader blends the union and its normal with the same softmax weights (no crease, no snap at a join)
    expect(WOODBLOCK_SKY_FRAG).toContain("float best = eMax + kS * log(max(sw, 1e-30));");
    expect(WOODBLOCK_SKY_FRAG).toContain("nAcc = nAcc * sc + w * (g / gl);");
    expect(WOODBLOCK_SKY_FRAG).toContain("vec2 nrm = normalize(nAcc + vec2(0.0, 1e-6));");
    expect(WOODBLOCK_SKY_FRAG).not.toContain("if (e > best) { best = e; nrm = g / gl; }");
    expect(WOODBLOCK_SKY_FRAG).toContain(`float kS = ${KUMOGATA.blend.toFixed(4)} * H;`);
  });

  it("P1 remediation: hold every mid bank's whole silhouette, summer cumulus included, inside the Heart sky slice", () => {
    // the summer's mid stretch (taller, narrower cumulus) is the season's tallest bank
    const summer = seasonSkyUniform([0, 1, 0, 0])[0];
    expect(summer).toBeLessThan(1);
    const l = CLOUD_LAYERS[1];
    expect(MID_CLOUD_TOP).toBeLessThan(0.061);
    for (const j of hashes) for (const st of [summer, 1, 1.22]) {
      const lobes = kumogataLobes(1, j);
      const x1 = Math.max(...lobes.map((b) => Math.abs(b.x) + b.r * b.fx)) * st;
      let crest = 0;
      for (let k = 0; k <= 200; k++) {
        crest = Math.max(crest, crown(lobes, -x1 + (k * 2 * x1) / 200, st));
      }
      // the highest shelf (base + baseVar) plus the crown stays under the slice's top
      expect(l.base + l.baseVar + crest).toBeLessThan(MID_CLOUD_TOP);
    }
  });

  it("sit on one flat shelf (nothing below it, the underside covered straight across)", () => {
    for (const layer of [0, 1]) for (let hi = 0; hi < 12; hi++) for (const st of [0.85, 1, 1.22]) {
      const lobes = kumogataLobes(layer, hashes[hi]!), w = measureBank(layer, hi, st).width;
      for (let k = -20; k <= 20; k++) {
        const x = (k / 20) * 0.4 * w;
        expect(kumogataSdf(x, -1e-5, lobes, st)).toBeLessThan(0);
        expect(kumogataSdf(x, 1e-6, lobes, st)).toBeGreaterThan(0);
      }
    }
    expect(WOODBLOCK_SKY_FRAG).toContain("float sdf = min(best, p.y);");
  });

  it("stay inside their own cell in every season (the ±0.06 cell slide included): no bank cut by a cell wall", () => {
    for (const layer of [0, 1]) for (const j of hashes) for (const st of [0.8, 1, 1.25]) {
      const reach = Math.max(...kumogataLobes(layer, j).map((l) => (Math.abs(l.x) + l.r * l.fx) * st)) / cellRadOf(layer);
      expect(reach + 0.06).toBeLessThan(0.5);
    }
    expect(WOODBLOCK_SKY_FRAG).toContain("vec2 p = vec2((x - fl - 0.5 - (j.z - 0.5) * 0.12) * cellRad, el - (base + baseVar * r.y));");
  });

  it("let the season shape a bank, never its painted area (the cover stays DEWS)", () => {
    for (const layer of [0, 1]) for (let k = 0; k < 6; k++) {
      const one = measureBank(layer, k);
      for (const st of [0.85, 1.22]) {
        const m = measureBank(layer, k, st);
        expect(m.area / one.area).toBeGreaterThan(0.97);
        expect(m.area / one.area).toBeLessThan(1.03);
        expect(m.width / one.width).toBeCloseTo(st, 1);
      }
    }
    // the stretch is a domain scale with its gradient divided out (a true one-pixel edge in every season)
    expect(WOODBLOCK_SKY_FRAG).toContain("vec2 q = vec2(p.x / stretch, p.y * stretch);");
    expect(WOODBLOCK_SKY_FRAG).toContain("float e = (ry - dl) / gl;");
    // a bank swells from a small wisp as it eases in, and prints nothing before
    const wisp = measure(kumogataLobes(1, hashes[3]!, 0)), full = measure(kumogataLobes(1, hashes[3]!, 1));
    expect(wisp.width / full.width).toBeCloseTo(0.55, 1);
    expect(WOODBLOCK_SKY_FRAG).toContain("float m = smoothstep(-aa, aa, sdf) * fade;");
  });

  it("drift in world azimuth on whole cells, so the wrap at ±π never cuts a cloud", () => {
    for (const l of CLOUD_LAYERS) {
      expect(Number.isInteger(l.cells)).toBe(true);
      for (const drift of [0.013, 0.37, 5.9]) for (const az of [Math.PI - 0.002, -Math.PI + 0.002, 1.1]) {
        // the same bearing one turn round: the same cloud at the same place across it
        const a = cloudCell(az, drift, l.cells), b = cloudCell(az - TAU, drift, l.cells);
        expect(a.cell).toBe(b.cell);
        expect(a.u).toBeCloseTo(b.u, 6);
      }
      // and the cloud that straddles ±π is one cloud, continuous across the cut
      const drift = ((0.5 - ((l.cells / 2) % 1)) * TAU) / l.cells;   // puts a cell centre on the cut
      const e = cloudCell(Math.PI - 1e-6, drift, l.cells), w = cloudCell(-Math.PI + 1e-6, drift, l.cells);
      expect(e.cell).toBe(w.cell);
      expect(Math.abs(e.u - w.u)).toBeLessThan(1e-4);
    }
    // the high scrolls ride above the mid banks, longer and thinner
    expect(CLOUD_LAYERS[0].base).toBeGreaterThan(CLOUD_LAYERS[1].base + CLOUD_LAYERS[1].baseVar * 0.5);
    expect(CLOUD_LAYERS[0].aspect).toBeGreaterThan(CLOUD_LAYERS[1].aspect);
    expect(WOODBLOCK_SKY_FRAG).toContain("float cell = mod(fl, cells);");
  });

  it("let the mid plane grace the Passage sky; the high scrolls, scales and keylines print on High only", () => {
    expect(CLOUD_LAYERS[1].base).toBeGreaterThanOrEqual(0.02);
    expect(CLOUD_LAYERS[1].base).toBeLessThanOrEqual(0.024);
    // the Passage top ray (~3.5°) sees the mid plane's shelf
    expect(CLOUD_LAYERS[1].base).toBeLessThan(3.5 * Math.PI / 180);
    // exactly the two planes, no derivative inside the bank (it runs past varying branches)
    expect((WOODBLOCK_SKY_FRAG.match(/wbKumogata\(az, el,/g) ?? []).length).toBe(2);
    const body = WOODBLOCK_SKY_FRAG.slice(WOODBLOCK_SKY_FRAG.indexOf("vec4 wbKumogata("), WOODBLOCK_SKY_FRAG.indexOf("void main()"));
    expect(body).not.toMatch(/fwidth|dFdx|dFdy/);
    expect(WOODBLOCK_SKY_FRAG).not.toContain("wbCloudLayer");
    // High (uWbDetail 1) only: no new #define, Low's HB_LITE compiles the high plane out entirely
    expect(CLOUD_HIGH_DETAIL).toBeGreaterThan(0.5);
    expect(CLOUD_HIGH_DETAIL).toBeLessThan(1);
    const high = WOODBLOCK_SKY_FRAG.indexOf(`cl = wbKumogata(az, el, ${CLOUD_LAYERS[0].cells.toFixed(4)},`);
    const gate = WOODBLOCK_SKY_FRAG.lastIndexOf(`if (uWbDetail > ${CLOUD_HIGH_DETAIL.toFixed(4)}) {`, high);
    const lite = WOODBLOCK_SKY_FRAG.lastIndexOf("#ifndef HB_LITE", gate);
    expect(high).toBeGreaterThan(0);
    expect(gate).toBeGreaterThan(lite);
    expect(lite).toBeGreaterThan(0);
    expect(WOODBLOCK_SKY_FRAG.slice(lite, high)).not.toContain("#endif");
    expect(WOODBLOCK_SKY_FRAG).toContain("cTone = mix(mix(under, crown, cl.y), keyCol, max(cl.z * 0.45, cl.w * 0.3 * hiK));");
    expect(WOODBLOCK_SKY_FRAG).toContain(`float hiK = step(${CLOUD_HIGH_DETAIL.toFixed(4)}, uWbDetail);`);
  });

  it("light warm crowns and cool bellies, every warm crown outside the One Scarlet band", () => {
    expect(WOODBLOCK_SKY_FRAG).toContain("crownDay = mix(crownDay, mix(uSunTint, uPaper, 0.35), 0.45 * lowSun);");
    expect(WOODBLOCK_SKY_FRAG).toContain("vec3 bellyDay = mix(crownDay, mix(zen, uCoolShadow, 0.35), 0.4);");
    expect(WOODBLOCK_SKY_FRAG).toContain("vec2 sunL = normalize(vec2(0.6 * lowSun * sin(atan(uSunDir.x, -uSunDir.z) - az), 1.0));");
    const ivory = new THREE.Color(CLOUD_TONES.ivory);
    for (const [name, mood] of Object.entries(WOODBLOCK_MOODS)) {
      const paper = new THREE.Color(mood.paperHighlight), hor = new THREE.Color(mood.skyHorizon), tint = new THREE.Color(mood.sunPlaneTint);
      const zen = new THREE.Color(mood.skyZenith), cool = new THREE.Color(mood.coolShadow);
      for (const lowSun of [0, 0.5, 1]) {
        const crownC = paper.clone().lerp(ivory, 0.4).lerp(hor, 0.18).lerp(tint.clone().lerp(paper, 0.35), 0.45 * lowSun);
        const belly = crownC.clone().lerp(zen.clone().lerp(cool, 0.35), 0.4);
        expect(isAlarmScarlet(`#${crownC.getHexString()}`), `${name} crown`).toBe(false);
        expect(isAlarmScarlet(`#${belly.getHexString()}`)).toBe(false);
        // the belly is the cooler of the two (its blue share is never below the crown's)
        expect(belly.b / Math.max(belly.r, 1e-6)).toBeGreaterThanOrEqual(crownC.b / Math.max(crownC.r, 1e-6) - 1e-9);
      }
    }
  });

  it("ease in with cover and soften to indigo-silver mist veils by night (never dark scratches)", () => {
    for (const hash of [0.1, 0.45, 0.8]) {
      expect(cloudFade(hash, hash - CLOUD_EASE - 0.01)).toBe(0);
      expect(cloudFade(hash, hash)).toBe(1);
      let last = 0;
      for (let p = hash - CLOUD_EASE; p <= hash; p += CLOUD_EASE / 40) {
        const v = cloudFade(hash, p);
        expect(v).toBeGreaterThanOrEqual(last);
        expect(v - last).toBeLessThan(0.1);
        last = v;
      }
    }
    expect(WOODBLOCK_SKY_FRAG).not.toContain("step(r.x, present)");
    expect(WOODBLOCK_SKY_FRAG).toContain("smoothstep(r.x - 0.1400, r.x, present)");
    expect(CLOUD_NIGHT_ALPHA).toBeGreaterThanOrEqual(0.32);
    expect(CLOUD_NIGHT_ALPHA).toBeLessThanOrEqual(0.38);
    expect(WOODBLOCK_SKY_FRAG).toContain("float cloudA = mix(0.94, 0.3500, night);");
    // night veils add silver over the zenith and never print darker than the sky behind them
    expect(WOODBLOCK_SKY_FRAG).toContain("vec3 crownNight = zen + WB_CLOUD_SILVER");
    expect(WOODBLOCK_SKY_FRAG).toContain("vec3 underNight = zen + WB_CLOUD_SILVER");
    expect(WOODBLOCK_SKY_FRAG).toContain("cTone = mix(cTone, max(cTone, col), night * clearK);");
    expect(WOODBLOCK_SKY_FRAG).not.toContain("mix(zen, uInkShadow, 0.4), night)");
  });

  it("thicken with cover: serene wisps on a calm day, a brooding deck under DEWS storm", () => {
    for (const layer of [0, 1]) {
      let last = -1;
      for (let c = 0; c <= 1; c += 0.05) {
        const p = cloudPresence(layer, c);
        expect(p).toBeGreaterThanOrEqual(last);
        last = p;
      }
      expect(cloudPresence(layer, 0)).toBeLessThanOrEqual(0.55);
      expect(cloudPresence(layer, 1)).toBeGreaterThan(0.85);
    }
    expect(isAlarmScarlet(CLOUD_TONES.ivory) || isAlarmScarlet(CLOUD_TONES.nightSilver)).toBe(false);
  });
});

describe("night sky: hero moon and the organic starfield", () => {
  it("scales the moon 2.2× with a celadon-ivory aureole, hushing stars round it", () => {
    expect(MOON_SCALE).toBe(2.2);
    expect(MOON_RADIUS).toBeCloseTo(0.044, 6);
    const dome = new WoodblockSkyDome();
    expect((dome.material.uniforms.uMoon!.value as THREE.Vector4).y).toBeCloseTo(MOON_RADIUS, 6);
    expect((dome.material.uniforms.uSun!.value as THREE.Vector4).y).toBe(SUN_RADIUS);
    dome.dispose();
    expect(WOODBLOCK_SKY_FRAG).toContain("WB_MOON_AUREOLE");
    // the dark limb is the sky + aureole behind it with a faint indigo earthshine (never an opaque eclipse sticker)
    expect(WOODBLOCK_SKY_FRAG).toContain("vec3 dark = (col - starCol) * 0.9700 + WB_EARTHSHINE * (0.0060 + 0.0120 * (1.0 - uMoon.z));");
    expect(WOODBLOCK_SKY_FRAG).not.toContain("uMoonCol * 0.028");
    expect(WOODBLOCK_SKY_FRAG).not.toContain("mix(zen, uInkShadow, 0.35)");
    // the aureole leans toward the lit limb
    expect(WOODBLOCK_SKY_FRAG).toContain("vec3 aurDir = normalize(md + right * (uMoon.w * r * 0.45 * (1.0 - uMoon.z)));");
    expect(WOODBLOCK_SKY_FRAG).toContain("smoothstep(uMoon.y * 2.0, uMoon.y * 8.0, moonD)");
    expect(hexToHsl(MOON_AUREOLE).hDeg).toBeGreaterThan(90);
  });

  it("replaces the uniform grid static with three domain-warped magnitudes", () => {
    expect(STAR_LAYERS).toHaveLength(3);
    for (let i = 1; i < 3; i++) {
      expect(STAR_LAYERS[i]!.scale).toBeGreaterThan(STAR_LAYERS[i - 1]!.scale);
      expect(STAR_LAYERS[i]!.gain).toBeLessThan(STAR_LAYERS[i - 1]!.gain);
      expect(STAR_LAYERS[i]!.sizePx).toBeLessThan(STAR_LAYERS[i - 1]!.sizePx);
    }
    // first magnitudes warm cream-gold, dust blue-silver
    expect(hexToHsl(STAR_LAYERS[0].tint).hDeg).toBeLessThan(60);
    expect(hexToHsl(STAR_LAYERS[2].tint).hDeg).toBeGreaterThan(180);
    expect(WOODBLOCK_SKY_FRAG).not.toContain("dir * 260.0");
    expect(WOODBLOCK_SKY_FRAG).toContain("floor(q)");
    expect(WOODBLOCK_SKY_FRAG).toContain("sin(dir.yzx * (scale * 0.17) + seed)");
    expect((WOODBLOCK_SKY_FRAG.match(/wbStarLayer\(dir,/g) ?? []).length).toBe(3);
    // night is velvet indigo, never a black void
    expect(hexToHsl(NIGHT_SKY.velvet).l).toBeGreaterThan(0.1);
  });

  it("P1-11 holds the lit moon on its Law 4 rung (≤ 0.55 B, finished value) under any exposure", () => {
    const B = WB_FINISHED_BEACON;
    // the cap bites: the moon's ivory pigment alone would print brighter than the rung (it was 1.09 B)
    expect(lumaOf(MOON_TINT)).toBeGreaterThan(MOON_LIT_RUNG * B);
    expect(moonLitPeakY(B)).toBeLessThanOrEqual(MOON_LIT_RUNG * B + 1e-9);
    expect(moonLitPeakY(B)).toBeCloseTo(MOON_SHADER_CAP * B, 9);
    // P1 remediation: ~0.03 Y of headroom under the rung for the post-FXAA washi tooth and the ±1/255 dither, which
    // lifted the old 0.55 B cap (0.4675) to a finished 0.4703: even at several times that lift the moon holds its rung
    expect(MOON_SHADER_CAP).toBeLessThanOrEqual(0.51);
    expect(MOON_SHADER_CAP).toBeGreaterThanOrEqual(0.48);
    expect((MOON_LIT_RUNG - MOON_SHADER_CAP) * B).toBeGreaterThanOrEqual(0.03);
    const postLift = 0.4703 / (MOON_LIT_RUNG * B);
    expect(moonLitPeakY(B) * postLift ** 6).toBeLessThan(MOON_LIT_RUNG * B);
    // before the ladder is published (uWbLadderRef default 1) the face still never passes its own pigment
    expect(moonLitPeakY(1)).toBeLessThanOrEqual(Math.min(lumaOf(MOON_TINT), MOON_LIT_RUNG) + 1e-9);
    expect(MOON_LIT_RUNG).toBeLessThan(1);
    // the rung scales the lit face; maria and limb peak at 1, so no pixel passes it
    expect(WOODBLOCK_SKY_FRAG).toContain("vec3 litCol = uMoonCol * (maria * limb * min(1.0, 0.5100 * uWbLadderRef / max(wbLuma(uMoonCol), 1e-4)));");
    expect(WOODBLOCK_SKY_FRAG).toContain("float maria = 0.9 + 0.1 * sin(");
    expect(WOODBLOCK_SKY_FRAG).toContain("float limb = 0.82 + 0.18 * pow(max(1.0 - rr * rr, 0.0), 0.22);");
    // exposure-proof: the dome writes pigment ÷ uWbExposure and the composite multiplies the same exposure back
    expect(WOODBLOCK_SKY_FRAG).toContain("gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);");
    const dome = new WoodblockSkyDome();
    expect((dome.material.uniforms.uMoonCol!.value as THREE.Color).getHexString()).toBe(new THREE.Color(MOON_TINT).getHexString());
    dome.dispose();
    expect(isAlarmScarlet(MOON_TINT)).toBe(false);
  });

  it("P1-11 gives the dark limb a subtle indigo earthshine, never the old opaque grey disc", () => {
    const es = new THREE.Color(EARTHSHINE.tint), lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    expect(hexToHsl(EARTHSHINE.tint).hDeg).toBeGreaterThan(200);
    expect(hexToHsl(EARTHSHINE.tint).hDeg).toBeLessThan(250);
    expect(isAlarmScarlet(EARTHSHINE.tint)).toBe(false);
    for (const hex of [NIGHT_SKY.velvet, WOODBLOCK_MOODS.night.skyZenith, WOODBLOCK_MOODS.blueHour.skyZenith]) {
      const sky = new THREE.Color(hex);
      for (const illum of [0, 0.3, 1]) {
        const dark = sky.clone().multiplyScalar(EARTHSHINE.keep).add(es.clone().multiplyScalar(EARTHSHINE.base + EARTHSHINE.crescent * (1 - illum)));
        // a hint over the sky behind it, strongest on the thin crescent
        expect(lum(dark) / lum(sky)).toBeGreaterThan(0.97);
        expect(lum(dark) / lum(sky)).toBeLessThan(1.15);
      }
      // the retired dark limb (sky + 0.028 × moon) printed a grey disc over twice the sky's value
      expect((lum(sky) + 0.028 * lumaOf(MOON_TINT)) / lum(sky)).toBeGreaterThan(1.5);
    }
    // the dark limb occludes the stars behind it
    expect(WOODBLOCK_SKY_FRAG).toContain("(col - starCol)");
  });

  it("P1-11 prints every star below the star rung (dimmer than the moon), and only whole stars", () => {
    expect(STAR_RUNG).toBeLessThan(MOON_LIT_RUNG);
    expect(WOODBLOCK_SKY_FRAG).toContain(`starCol = stars * (starK * ${(STAR_RUNG / STAR_PEAK).toFixed(4)} * uWbLadderRef);`);
    expect(WOODBLOCK_SKY_FRAG).toContain("starCol *= min(1.0, max(0.2000 * uWbLadderRef - wbLuma(col), 0.0) / max(wbLuma(starCol), 1e-5));");
    // every star pigment × gain sits at or under the first-magnitude peak (the rung's reference)
    for (const l of STAR_LAYERS) expect(lumaOf(l.tint) * l.gain).toBeLessThanOrEqual(STAR_PEAK + 1e-9);
    expect(lumaOf(SUBARU.tint) * Math.max(...SUBARU.stars.map((m) => m[2]))).toBeLessThan(STAR_PEAK);
    expect(lumaOf(CANOPUS.tint) * CANOPUS.gain).toBeLessThan(STAR_PEAK);
    // the star point sits on the sky shell (a lit cell always shows its star), and a disc that would cross its cell
    // wall is not printed at all (never a half-clipped star)
    expect(WOODBLOCK_SKY_FRAG).toContain("vec3 sp = normalize(cell + 0.15 + 0.7 * hash33(cell + seed * 1.37)) * length(q);");
    expect(WOODBLOCK_SKY_FRAG).toContain("float inside = step(rad, min(min(min(fp.x, fp.y), fp.z), min(min(gp.x, gp.y), gp.z)));");
    expect(WOODBLOCK_SKY_FRAG).toContain("* step(1.0 - share, h) * inside;");
  });

  it("P1-11 adds Subaru, Canopus and a Milky Way silver lane on High only (never noise on Medium / Low)", () => {
    // Subaru: the seven sisters 2.2× as the hero moon, NW and well clear of the moon station and the ranges
    const dirs = subaruDirs();
    expect(dirs).toHaveLength(7);
    for (const d of dirs) {
      expect(d.length()).toBeCloseTo(1, 9);
      const { az, el } = rayAzEl(d);
      expect(THREE.MathUtils.radToDeg(az)).toBeLessThan(-30);
      expect(THREE.MathUtils.radToDeg(el)).toBeGreaterThan(12);
    }
    // Canopus: low in the south (as Alexandria saw it), above every southern range and past the horizon star fade
    const cd = rayAzEl(canopusDir());
    expect(Math.abs(Math.abs(cd.az) - Math.PI)).toBeLessThan(1e-6);
    for (let i = 0; i < 4; i++) expect(cd.el).toBeGreaterThan(rangeTop(i, cd.az) + 0.04);
    expect(cd.el).toBeGreaterThan(0.1);
    expect(isAlarmScarlet(SUBARU.tint) || isAlarmScarlet(CANOPUS.tint) || isAlarmScarlet(MILKY_SILVER.tint)).toBe(false);
    // High only: inside #ifndef HB_LITE and the uWbDetail gate (Medium keeps two magnitudes and no extras)
    const gated = (needle: string) => {
      const at = WOODBLOCK_SKY_FRAG.indexOf(needle);
      const lite = WOODBLOCK_SKY_FRAG.lastIndexOf("#ifndef HB_LITE", at);
      expect(at, needle).toBeGreaterThan(0);
      expect(lite).toBeGreaterThan(0);
      expect(WOODBLOCK_SKY_FRAG.slice(lite, at)).not.toContain("#endif");
      return WOODBLOCK_SKY_FRAG.slice(lite, at);
    };
    expect(gated("WB_SUBARU_TINT * WB_SUBARU_K[i]")).toContain(`if (uWbDetail > ${CLOUD_HIGH_DETAIL.toFixed(4)}) {`);
    expect(gated("stars += WB_CANOPUS_TINT")).toContain(`if (uWbDetail > ${CLOUD_HIGH_DETAIL.toFixed(4)}) {`);
    expect(gated(`stars += WB_STAR_TINT2`)).toContain(`if (uWbDetail > ${CLOUD_HIGH_DETAIL.toFixed(4)}) {`);
    expect(WOODBLOCK_SKY_FRAG).toContain(`col += WB_MILKY_SILVER * band.x * band.y * ${MILKY_SILVER.gain.toFixed(4)} * hiK;`);
    gated("col += WB_MILKY_SILVER");
    // the lane stays a faint silver over the indigo band, under the first-magnitude rung
    expect(lumaOf(MILKY_SILVER.tint) * MILKY_SILVER.gain).toBeLessThan(STAR_RUNG * 0.1);
  });

  it("keeps world-locked content (no screen-space hashing) and paints no seabirds (the gull draw's <= 6 is the sky's budget)", () => {
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/gl_FragCoord|vNdc\s*\*\s*\d/);
    expect(SEABIRDS.count).toBe(0);
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/birdK|gull's shallow M|SEABIRDS/);
  });
});

describe("P1-09 rain curtains, never comb teeth; snow never rains", () => {
  it("retires the periodic comb-teeth needles for soft hashed murasame curtains (rain only, no line at the horizon)", () => {
    expect(WB_STORM_SKY_GLSL).not.toMatch(/260\.0|needle/);
    expect(WB_STORM_SKY_GLSL).toContain(`float rainK = smoothstep(${RAIN_NEEDLES.rain.toFixed(2)}, 0.5, rain);`);
    expect(WB_STORM_SKY_GLSL).toContain(`mod(ci, ${RAIN_CURTAINS.cells.toFixed(1)})`);
    expect(Number.isInteger(RAIN_CURTAINS.cells)).toBe(true);
    // the curtains fade in above the horizon (0 at el 0) and dissolve below their top
    expect(WB_STORM_SKY_GLSL).toContain("smoothstep(0.0, 0.05, el)");
    expect(RAIN_CURTAINS.top).toBeGreaterThan(0.1);
    expect(RAIN_CURTAINS.gain).toBeLessThan(0.5);
    // the lip's luminous break is a soft band, no hairline silver wire
    expect(WB_STORM_SKY_GLSL).toContain("(1.0 - smoothstep(aa, aa + 0.018, under))");
  });

  it("P1 remediation: feathers the storm decks' luminous breaks (no binary fract() seam, no step at the lip)", () => {
    expect(WB_STORM_SKY_GLSL).not.toMatch(/step\(0\.38, fract\(/);
    expect(WB_STORM_SKY_GLSL).not.toContain("step(0.0, under)");
    expect(WB_STORM_SKY_GLSL).toContain("float gap = smoothstep(-aa, aa, under) * (1.0 - smoothstep(aa, aa + 0.018, under)) * brk;");
    expect(WB_STORM_SKY_GLSL).toContain("cos(a * 3.0 * (1.0 + fi) + fi * 2.3248)");
    for (let i = 0; i < STORM_TIERS.length; i++) {
      // whole harmonics: seamless round the circle, and smooth everywhere (no one-pixel toggle anywhere on it)
      expect(Math.abs(stormBreak(i, Math.PI) - stormBreak(i, -Math.PI))).toBeLessThan(1e-9);
      let open = 0, worst = 0;
      const N = 20000, h = TAU / N;
      for (let k = 0; k < N; k++) {
        const a = -Math.PI + k * h, v = stormBreak(i, a);
        if (v > 0.5) open++;
        worst = Math.max(worst, Math.abs(stormBreak(i, a + h) - v) / h);
      }
      // the retired gate was open over 62 % of the azimuth; each edge now eases over >= 0.035 rad (a slope <= ~1/0.035·1.5)
      expect(open / N).toBeGreaterThan(0.55);
      expect(open / N).toBeLessThan(0.68);
      expect(worst).toBeLessThan(1.5 / 0.035);
    }
    expect(STORM_BREAK.open[0]).toBeLessThan(STORM_BREAK.open[1]);
  });

  it("lets falling snow take the rain's share and grey the sky into a quiet cool pearl yukizora", () => {
    expect(snowSkyK(0)).toBe(0);
    expect(snowSkyK(YUKIZORA.snow[0])).toBe(0);
    expect(snowSkyK(YUKIZORA.snow[1])).toBe(1);
    expect(snowSkyK(1)).toBe(1);
    expect(WOODBLOCK_SKY_FRAG).toContain("float rain = uWeather.y * (1.0 - snowK);");
    expect(WOODBLOCK_SKY_FRAG).toContain("vec4 st = wbStormSky(az, el, storm, rain, uTime, sInk, sSlate, sMist);");
    // the storm sky's branch is uniform (it takes derivatives): this frame's storm bound, never the per-bearing front share
    expect(WOODBLOCK_SKY_FRAG).toContain("if (stormMax > 0.001 || rain > 0.001) {");
    expect(WOODBLOCK_SKY_FRAG).not.toContain("uWeather.y, uTime");
    expect(WOODBLOCK_SKY_FRAG).toContain(`col = mix(col, mix(vec3(wbLuma(col)), col, ${YUKIZORA.keep.toFixed(4)}) * WB_YUKI_TINT, snowK * ${YUKIZORA.mix.toFixed(4)});`);
    // cool, not tinted warm: the pearl's blue gain is the strongest
    expect(YUKIZORA.tint[2]).toBeGreaterThan(YUKIZORA.tint[0]);
  });

  it("mirrors the snow sky in the published horizon haze: no rain shading under snow, a softer greyer air", () => {
    const st = (over: Partial<WoodblockSkyState>): WoodblockSkyState => ({
      sunDir: new THREE.Vector3(0, 0.3, -1), sunVis: 1, moonDir: new THREE.Vector3(0.5, 0.4, -0.7), moonVis: 0, moonIllum: 1, waxing: true,
      night: 0, storm: 0, rain: 0, lightning: 0, flashAz: 0, stars: 0, time: 0,
      zenith: new THREE.Color(WOODBLOCK_MOODS.noon.skyZenith), horizon: new THREE.Color(WOODBLOCK_MOODS.noon.skyHorizon),
      haze: new THREE.Color(WOODBLOCK_MOODS.noon.skyHorizon), paper: new THREE.Color(WOODBLOCK_MOODS.noon.paperHighlight),
      sea: new THREE.Color(WOODBLOCK_MOODS.noon.seaDeep), ...over,
    });
    const dome = new WoodblockSkyDome();
    const hazeOf = (s: WoodblockSkyState) => { dome.update(s); return dome.horizonHaze(new THREE.Color(), 0.26); };
    const snowy = hazeOf(st({ rain: 0.8, snow: 1 }));
    expect(dome.material.uniforms.uSnow!.value as number).toBe(1);
    const dry = hazeOf(st({ rain: 0, snow: 1 })), clear = hazeOf(st({})), wet = hazeOf(st({ rain: 0.8 }));
    // rain + full snow prints exactly the snow sky (no wet-rain shading)
    expect(snowy.r).toBeCloseTo(dry.r, 9); expect(snowy.g).toBeCloseTo(dry.g, 9); expect(snowy.b).toBeCloseTo(dry.b, 9);
    expect(Math.abs(wet.r - snowy.r) + Math.abs(wet.g - snowy.g) + Math.abs(wet.b - snowy.b)).toBeGreaterThan(0.01);
    // the pearl is greyer (less chroma) than the clear air
    const chroma = (c: THREE.Color) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
    expect(chroma(dry)).toBeLessThan(chroma(clear));
    dome.dispose();
  });
});

describe("WoodblockSkyDome uniforms", () => {
  it("feeds mood paper, sun tint, sea and the cloud cover / drift into the program", () => {
    const dome = new WoodblockSkyDome();
    const u = dome.material.uniforms;
    expect((u.uSunHi!.value as THREE.Color).getHexString()).toBe(new THREE.Color(SUN_DISC_RAMP.highlight).getHexString());
    expect((u.uSunRim!.value as THREE.Color).getHexString()).toBe(new THREE.Color(SUN_DISC_RAMP.rim).getHexString());
    const paper = new THREE.Color(WOODBLOCK_MOODS.dusk.paperHighlight), tint = new THREE.Color(WOODBLOCK_MOODS.dusk.sunPlaneTint);
    const sea = new THREE.Color(WOODBLOCK_MOODS.night.seaDeep);
    const st: WoodblockSkyState = {
      sunDir: new THREE.Vector3(0, 0.1, -1), sunVis: 1, moonDir: new THREE.Vector3(0.5, 0.4, -0.7), moonVis: 0, moonIllum: 0.4, waxing: false,
      night: 0, storm: 0.2, rain: 0, lightning: 0, flashAz: 0, stars: 0, time: 3, cover: 0.8, cloudDrift: 1.25,
      zenith: new THREE.Color(), horizon: new THREE.Color(), haze: new THREE.Color(), paper, sunTint: tint, sea,
    };
    dome.update(st);
    const cloud = u.uCloud!.value as THREE.Vector4;
    expect(cloud.x).toBe(0.8);
    expect(cloud.y).toBe(1.25);
    expect(cloud.z).toBeCloseTo(cloudPresence(0, 0.8), 9);
    expect(cloud.w).toBeCloseTo(cloudPresence(1, 0.8), 9);
    expect((u.uPaper!.value as THREE.Color).equals(paper)).toBe(true);
    expect((u.uSunTint!.value as THREE.Color).equals(tint)).toBe(true);
    expect((u.uSea!.value as THREE.Color).equals(sea)).toBe(true);
    expect((u.uMoon!.value as THREE.Vector4).w).toBe(-1);
    // the light clock reads the physical sun's height; the disc rides the painted direction
    expect(u.uSunY!.value).toBeCloseTo(0.1, 9);
    dome.update({ ...st, sunY: 0.62 });
    expect(u.uSunY!.value).toBe(0.62);
    expect(WOODBLOCK_SKY_FRAG).toContain("smoothstep(0.06, 0.4, uSunY)");
    // P1-08 / P1-09: the season's shape and the snow, neutral when omitted
    expect((u.uSeasonSky!.value as THREE.Vector4).toArray()).toEqual([1, 1, 0, 0]);
    expect(u.uSnow!.value).toBe(0);
    dome.update({ ...st, season: [1.2, 0.9, 0.4, 0.6], snow: 0.7 });
    expect((u.uSeasonSky!.value as THREE.Vector4).toArray()).toEqual([1.2, 0.9, 0.4, 0.6]);
    expect(u.uSnow!.value).toBe(0.7);
    dome.update(st);
    expect((u.uSeasonSky!.value as THREE.Vector4).toArray()).toEqual([1, 1, 0, 0]);
    expect(u.uSnow!.value).toBe(0);
    dome.dispose();
  });
});

describe("D3-04 the dome's horizon haze (CPU mirror of the fragment at elevation 0)", () => {
  const state = (over: Partial<WoodblockSkyState> = {}): WoodblockSkyState => ({
    sunDir: new THREE.Vector3(0, 0.6, -1), sunVis: 1, moonDir: new THREE.Vector3(0.5, 0.4, -0.7), moonVis: 0, moonIllum: 1, waxing: true,
    night: 0, storm: 0, rain: 0, lightning: 0, flashAz: 0, stars: 0, time: 0,
    zenith: new THREE.Color(WOODBLOCK_MOODS.noon.skyZenith), horizon: new THREE.Color(WOODBLOCK_MOODS.noon.skyHorizon),
    haze: new THREE.Color(WOODBLOCK_MOODS.noon.skyHorizon).lerp(new THREE.Color(WOODBLOCK_MOODS.noon.paperHighlight), HORIZON_PAPER.haze),
    paper: new THREE.Color(WOODBLOCK_MOODS.noon.paperHighlight), sea: new THREE.Color(WOODBLOCK_MOODS.noon.seaDeep),
    ...over,
  });
  const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

  it("prints the calm day's horizon: the hand-wiped foot, the paper wipe and the haze band, exactly as the fragment mixes them", () => {
    const dome = new WoodblockSkyDome();
    const s = state();
    dome.update(s);
    const hor = s.horizon, want = hor.clone()
      .lerp(hor.clone().lerp(s.paper!, 0.45), HORIZON_PAPER.foot)
      .lerp(hor.clone().lerp(s.haze, 0.5), 0.55);
    const got = dome.horizonHaze(new THREE.Color(), 0.26);
    expect(got.r).toBeCloseTo(want.r, 9); expect(got.g).toBeCloseTo(want.g, 9); expect(got.b).toBeCloseTo(want.b, 9);
    expect(WOODBLOCK_SKY_FRAG).toContain(`col = mix(col, mix(hor, uPaper, 0.45), foot * foot * ${HORIZON_PAPER.foot.toFixed(4)} * day * clearK);`);
    dome.dispose();
  });

  it("P1 remediation: prints the noon One Horizon cooler and darker, with ONE paper lift (not two stacked)", () => {
    const dome = new WoodblockSkyDome();
    const s = state();
    dome.update(s);
    const got = dome.horizonHaze(new THREE.Color(), 0.26);
    // the noon plate's pearl horizon and the halved lift hold the median horizon well under the old Y 0.837
    expect(lum(got)).toBeLessThan(0.78);
    expect(lum(got)).toBeGreaterThan(0.6);
    expect(got.b / got.r).toBeGreaterThan(0.85);   // a pearl (linear B/R); the old parchment horizon printed ~0.7
    // the two writers of the paper lift sum to ~one lift (the old 0.35 haze + 0.32 foot stacked ~16 % of the paper)
    const paperShare = 0.45 * HORIZON_PAPER.foot * 0.45 + 0.55 * 0.5 * HORIZON_PAPER.haze;
    expect(paperShare).toBeLessThan(0.08);
    expect(HORIZON_PAPER.haze).toBeLessThan(0.35);
    expect(HORIZON_PAPER.foot).toBeLessThan(0.32);
    expect(WOODBLOCK_SKY_FRAG).toContain("col = mix(col, mix(hor, uHaze, 0.5), (1.0 - smoothstep(0.0, mix(");
    dome.dispose();
  });

  it("deepens into the storm sky's slate mist under DANGER and dissolves into the deep sea tone toward the Atlas", () => {
    const dome = new WoodblockSkyDome();
    const calm = dome.horizonHaze((dome.update(state()), new THREE.Color()), 0.26);
    const storm = state({ storm: 1, rain: 1, night: 1 });
    dome.update(storm);
    const danger = dome.horizonHaze(new THREE.Color(), 0.26);
    expect(lum(danger)).toBeLessThan(lum(calm) * 0.5);
    // DANGER's mist is the storm sky's own (wbStormSky covers the horizon fully above storm 0.5): moving the calm
    // horizon / paper no longer moves it, only the haze it is mixed from
    dome.update({ ...storm, horizon: new THREE.Color(1, 1, 1), paper: new THREE.Color(1, 1, 1) });
    const sealed = dome.horizonHaze(new THREE.Color(), 0.26);
    expect(Math.abs(lum(sealed) - lum(danger))).toBeLessThan(0.02);
    // Atlas pitch: the fragment's mix(mix(uSea, hor, 0.18), col, horizonK) with horizonK = 0
    dome.update(state());
    const atlas = dome.horizonHaze(new THREE.Color(), THREE.MathUtils.degToRad(80));
    const sea = state().sea!.clone().lerp(state().horizon, 0.18);
    expect(atlas.r).toBeCloseTo(sea.r, 9); expect(atlas.g).toBeCloseTo(sea.g, 9); expect(atlas.b).toBeCloseTo(sea.b, 9);
    expect(horizonFade(THREE.MathUtils.degToRad(80))).toBe(0);
    dome.dispose();
  });
});

describe.skipIf(!GLSLANG)("the sky dome compiles under glslangValidator (GLSL ES 3.00, three's GLSL3 prefix)", () => {
  for (const lite of [false, true]) {
    const d = lite ? "#define HB_LITE\n" : "";
    it(`dome fragment${lite ? " (HB_LITE)" : ""}`, () => {
      expect(compileGlsl("sky.frag", `#version 300 es\n${d}#define varying in\nprecision highp float;\nprecision highp int;\nuniform mat4 viewMatrix;\nuniform vec3 cameraPosition;\nuniform bool isOrthographic;\n${WOODBLOCK_SKY_FRAG}`)).toBe("");
    });
    it(`dome vertex${lite ? " (HB_LITE)" : ""}`, () => {
      expect(compileGlsl("sky.vert", `#version 300 es\n${d}#define attribute in\n#define varying out\nprecision highp float;\nprecision highp int;\nuniform mat4 modelMatrix;\nuniform mat4 modelViewMatrix;\nuniform mat4 projectionMatrix;\nuniform mat4 viewMatrix;\nin vec3 position;\n${WOODBLOCK_SKY_VERT}`)).toBe("");
    });
  }
});

const D2R = Math.PI / 180;

function rigCamera(target: [number, number, number], distance: number, pitchDeg: number, yawDeg: number, fov: number, aspect = 16 / 9): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(fov, aspect, 1, 20000);
  const p = pitchDeg * D2R, y = yawDeg * D2R;
  cam.position.set(target[0] + Math.sin(y) * Math.cos(p) * distance, target[1] + Math.sin(p) * distance, target[2] + Math.cos(y) * Math.cos(p) * distance);
  cam.lookAt(...target);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  return cam;
}

const rayOf = (cam: THREE.PerspectiveCamera, x: number, y: number) => rayAzEl(worldRayFromNdc(x, y, cam.projectionMatrixInverse, cam.matrixWorld));

describe("world-azimuth woodblock sky dome", () => {
  it("rotates truthfully with the ±40° yaw orbit (world azimuth, not screen)", () => {
    for (const yaw of [-40, -28, 0, 25, 40]) {
      const cam = rigCamera([-8, 16, -50], 410, 15, yaw, 37);
      expect(rayOf(cam, 0, 0).az).toBeCloseTo(-yaw * D2R, 4);
    }
    // the same world direction keeps its azimuth whichever way the camera turns
    const a = rigCamera([0, 0, 0], 300, 10, 0, 40), b = rigCamera([0, 0, 0], 300, 10, 20, 40);
    const dir = new THREE.Vector3(0.3, 0.05, -1).normalize();
    const ndc = (cam: THREE.PerspectiveCamera) => dir.clone().add(cam.position).project(cam);
    const na = ndc(a), nb = ndc(b);
    expect(rayOf(a, na.x, na.y).az).toBeCloseTo(rayOf(b, nb.x, nb.y).az, 3);
  });

  it("shows the horizon at Passage and Waterline, and lets it exit at Atlas pitch", () => {
    const passage = rigCamera([-8, 16, -50], 410, 15, 0, 37);
    const waterline = rigCamera([0, 0, 0], 135, 7.5, -28, 42);
    const atlas = rigCamera([0, 0, 15], 1280, 58, 0, 44);
    expect(rayOf(passage, 0, 1).el).toBeGreaterThan(0);
    expect(rayOf(waterline, 0, 1).el).toBeGreaterThan(0);
    expect(rayOf(atlas, 0, 1).el).toBeLessThan(-0.3);
    expect(rayOf(atlas, 1, 1).el).toBeLessThan(0);
  });

  it("phases the moon and renders sun / storm without rays or swimming stars", () => {
    expect(moonLit(0.5, 0, 1, true) && moonLit(-0.5, 0, 1, true)).toBe(true);
    expect(moonLit(0.5, 0, 0, true) || moonLit(-0.5, 0, 0, true)).toBe(false);
    expect(moonLit(0.5, 0, 0.5, true)).toBe(true);
    expect(moonLit(-0.5, 0, 0.5, true)).toBe(false);
    expect(moonLit(-0.5, 0, 0.5, false)).toBe(true);
    // stars hash world-direction cells (they turn with the world, never with the screen)
    expect(WOODBLOCK_SKY_FRAG).toContain("floor(q)");
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/vNdc\s*\*\s*\d|gl_FragCoord/);
    const dome = new WoodblockSkyDome();
    expect(dome.mesh.renderOrder).toBe(50);
    expect(dome.material.depthFunc).toBe(THREE.LessEqualDepth);
    expect(dome.material.depthWrite).toBe(false);
    expect(dome.material.glslVersion).toBe(THREE.GLSL3);
    expect(dome.material.uniforms.uSunCore!.value.getHexString()).toBe(new THREE.Color(WOODBLOCK_TOKENS.sunDiscCore).getHexString());
    dome.setLite(true);
    expect("HB_LITE" in dome.material.defines).toBe(true);
    dome.dispose();
  });
});

describe("aizuri-e storm sky, the painted moon station and the Milky Way (moved from the woodblock renderer suite)", () => {
  it("the aizuri-e storm sky: tiered decks, mist horizon, needles", () => {
    expect([...STORM_TIERS]).toEqual([...STORM_TIERS].sort((a, b) => a - b));
    expect(WOODBLOCK_SKY_FRAG).toContain("wbStormSky(");
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/gl_FragCoord/);
    expect(WB_STORM_SKY_GLSL).not.toMatch(/gl_FragCoord|vNdc/);
    expect(WB_STORM_SKY_GLSL).toContain(RAIN_NEEDLES.rain.toFixed(2));
    expect(stormSkyCover(0)).toBe(0);
    expect(stormSkyCover(1)).toBe(1);
    expect(WOODBLOCK_MOON_EAST_DEG).toBe(18);
  });

  it("keeps the painted moon 18° east of the Pharos lantern, inside the card", () => {
    // Passage: lantern just west of centre, the moon's station kisses it → 18° east of the lantern
    expect(moonStationClearOfLantern(-2.8, -5.5, 30)).toBeCloseTo(12.5, 6);
    // a station already clear of the lantern (Waterline over the channel) is kept
    expect(moonStationClearOfLantern(-2.8, -24, 30)).toBe(-2.8);
    expect(moonStationClearOfLantern(-2.8, 21, 30)).toBe(-2.8);
    // lantern outside the frame → untouched
    expect(moonStationClearOfLantern(-2.8, -40, 30)).toBe(-2.8);
    // narrow kakemono: as far east as the card allows if it still clears half the offset…
    const narrow = moonStationClearOfLantern(-2.8, 0, 14);
    expect(narrow).toBeCloseTo(14 - 2.6, 6);
    expect(narrow).toBeGreaterThanOrEqual(WOODBLOCK_MOON_EAST_DEG / 2);
    // …else west of the lantern, still inside the card
    const west = moonStationClearOfLantern(-2.8, 6, 14);
    expect(west).toBeLessThanOrEqual(6 - WOODBLOCK_MOON_EAST_DEG / 2);
    expect(west).toBeGreaterThanOrEqual(-(14 - 2.6));
  });

  it("lowers the first storm-sky tier and lifts the Milky Way off the Waterline masthead", () => {
    expect(STORM_TIERS[0]).toBeLessThan(0.026);
    // Waterline (az -19.8°, pitched up 15.3°, 46° fov, 16:10): the core crosses the upper-right corner; the hero
    // masthead top (frame px ~1480,600 → az 10.5°, el 9°) stays two core widths off it, the frame centre a halo off
    const deg = Math.PI / 180;
    expect(Math.abs(starBandOffsetDeg(skyDir(9.8 * deg, 26.3 * deg)))).toBeLessThan(STAR_BAND.coreDeg);
    expect(Math.abs(starBandOffsetDeg(skyDir(10.5 * deg, 9 * deg)))).toBeGreaterThanOrEqual(2 * STAR_BAND.coreDeg);
    expect(Math.abs(starBandOffsetDeg(skyDir(-19.8 * deg, 15.3 * deg)))).toBeGreaterThanOrEqual(2 * STAR_BAND.haloDeg);
  });
});
