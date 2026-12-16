/**
 * The sovereign 360° woodblock sky dome (v3): One Scarlet firewall on every decorative sky pigment, the four seamless
 * receding ranges (one asymmetric twin peak, never a cone), the calligraphic cloud planes, the three-magnitude organic
 * starfield, the hero moon, the rayless graded sun and the Atlas dissolve.
 */
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { hexToHsl, isAlarmScarlet, WOODBLOCK_MOODS, WOODBLOCK_TOKENS } from "../world/woodblock-palette";
import {
  CLOUD_EASE, CLOUD_LAYERS, CLOUD_NIGHT_ALPHA, CLOUD_TONES, cloudCell, cloudCrown, cloudFade, cloudPresence, COASTAL_RIDGE, HORIZON_FADE_DEG,
  horizonFade, MOON_AUREOLE, MOON_RADIUS, MOON_SCALE, NIGHT_SKY, RANGE_HORIZON_ANCHOR, rangeFootDepression, rangeTop, ridgeNoise, SEABIRDS,
  SKY_DECORATIVE_HEXES, SKY_GRADE, skyGradePassage, STAR_LAYERS, SUN_DISC_RAMP, SUN_RADIUS, twinPeakProfile, TWIN_PEAK, WASHES,
  WoodblockSkyDome, WOODBLOCK_SKY_FRAG, type WoodblockSkyState,
} from "./woodblock-sky";

const TAU = 2 * Math.PI;

describe("One Scarlet firewall (Law 2) across the sky's decorative pigments", () => {
  it("keeps every sun, moon, cloud, star, night and range pigment outside the alarm band", () => {
    expect(SKY_DECORATIVE_HEXES.length).toBeGreaterThanOrEqual(15);
    for (const hex of SKY_DECORATIVE_HEXES) expect(isAlarmScarlet(hex), hex).toBe(false);
    for (const hex of [WOODBLOCK_TOKENS.sunDiscCore, WOODBLOCK_TOKENS.sunDiscEdge]) expect(isAlarmScarlet(hex)).toBe(false);
  });

  it("grades the rayless apricot sun light → warm, every stop paler than the alarm band's lightness cap", () => {
    const ramp = [SUN_DISC_RAMP.highlight, SUN_DISC_RAMP.core, SUN_DISC_RAMP.edge, SUN_DISC_RAMP.rim];
    const l = ramp.map((h) => hexToHsl(h).l);
    for (let i = 1; i < l.length; i++) expect(l[i]!).toBeLessThan(l[i - 1]!);
    for (const v of l) expect(v).toBeGreaterThan(0.68);
    // the brief's #ec9a6a rim would print as alarm scarlet (hue 22°, sat 0.77, L 0.671): the rim stays #f0a878
    expect(isAlarmScarlet("#ec9a6a")).toBe(true);
    expect(SUN_DISC_RAMP.rim).toBe("#f0a878");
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
      expect(peak).toBeLessThan(WASHES[i]!.h + WASHES[i]!.amp * 1.01);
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
    expect(WOODBLOCK_SKY_FRAG).toContain("float mist = 1.0 - smoothstep(-0.012,");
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

describe("calligraphic cloud planes", () => {
  it("feathers every cloud's endpoints: no hairline of lip prints along a bare cell (waterline-day, behind the Pharos)", () => {
    // where the crown thins under a few pixels the cloud melts away, so the lip's antialiasing band never survives alone
    expect(WOODBLOCK_SKY_FRAG).toContain("float tip = smoothstep(1.5 * aaY, 5.0 * aaY, crown);");
    expect(WOODBLOCK_SKY_FRAG).toContain("float m = smoothstep(-aaY, aaY, y) * smoothstep(-aaD, aaD, d) * fade * tip;");
    // CPU check: between and beyond the scallops the crown is 0, so the tip mask is 0 there (no lip-only coverage)
    const aa = 0.0004, smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    for (const u of [0.0, 0.02, 0.98, 1.0]) expect(smooth(1.5 * aa, 5 * aa, cloudCrown(u, 0.048, 0.5, 0.5))).toBe(0);
    expect(smooth(1.5 * aa, 5 * aa, cloudCrown(0.45, 0.048, 0.5, 0.5))).toBe(1);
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
    // high scroll bands ride above the mid scalloped clouds
    expect(CLOUD_LAYERS[0].base).toBeGreaterThan(CLOUD_LAYERS[1].base + CLOUD_LAYERS[1].baseVar * 0.5);
    expect(CLOUD_LAYERS[0].h).toBeLessThan(CLOUD_LAYERS[1].h);
  });

  it("are sculpted clouds, not contrails, and the mid plane graces the Passage sky", () => {
    expect([CLOUD_LAYERS[0].h, CLOUD_LAYERS[1].h]).toEqual([0.028, 0.048]);
    expect([CLOUD_LAYERS[0].cells, CLOUD_LAYERS[1].cells]).toEqual([10, 7]);
    // a cloud's width (its cell) against its crown height: far from a 40:1 sliver
    for (const l of CLOUD_LAYERS) expect(TAU / l.cells / (l.h * 1.3)).toBeLessThan(25);
    expect(CLOUD_LAYERS[1].base).toBeGreaterThanOrEqual(0.02);
    expect(CLOUD_LAYERS[1].base).toBeLessThanOrEqual(0.024);
    // the Passage top ray (~3.5°) sees the mid plane's lip
    expect(CLOUD_LAYERS[1].base).toBeLessThan(3.5 * Math.PI / 180);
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

  it("print flat-bottomed scalloped crowns that close to nothing at their cell edges", () => {
    for (const jitter of [0, 0.3, 0.7, 1]) for (const size of [0, 0.5, 1]) {
      expect(cloudCrown(0, 0.03, jitter, size)).toBe(0);
      expect(cloudCrown(1, 0.03, jitter, size)).toBe(0);
      const prof = Array.from({ length: 401 }, (_, i) => cloudCrown(i / 400, 0.03, jitter, size));
      for (const v of prof) expect(v).toBeGreaterThanOrEqual(0);
      const bumps = prof.filter((v, i) => i > 0 && i < prof.length - 1 && v > prof[i - 1]! && v >= prof[i + 1]!);
      expect(bumps.length).toBeGreaterThanOrEqual(2);
      expect(Math.max(...prof)).toBeLessThanOrEqual(0.03 * 1.3 + 1e-9);
    }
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
    // the dark limb is additive earthshine over the sky + aureole (never an opaque eclipse sticker)
    expect(WOODBLOCK_SKY_FRAG).toContain("vec3 dark = col + uMoonCol * 0.028;");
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

  it("keeps world-locked content (no screen-space hashing) and a few seabirds only by day", () => {
    expect(WOODBLOCK_SKY_FRAG).not.toMatch(/gl_FragCoord|vNdc\s*\*\s*\d/);
    expect(SEABIRDS.count).toBeGreaterThanOrEqual(3);
    expect(SEABIRDS.count).toBeLessThanOrEqual(5);
    expect(WOODBLOCK_SKY_FRAG).toMatch(/float birdK = day \* /);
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
    dome.dispose();
  });
});

describe("D3-04 the dome's horizon haze (CPU mirror of the fragment at elevation 0)", () => {
  const state = (over: Partial<WoodblockSkyState> = {}): WoodblockSkyState => ({
    sunDir: new THREE.Vector3(0, 0.6, -1), sunVis: 1, moonDir: new THREE.Vector3(0.5, 0.4, -0.7), moonVis: 0, moonIllum: 1, waxing: true,
    night: 0, storm: 0, rain: 0, lightning: 0, flashAz: 0, stars: 0, time: 0,
    zenith: new THREE.Color(WOODBLOCK_MOODS.noon.skyZenith), horizon: new THREE.Color(WOODBLOCK_MOODS.noon.skyHorizon),
    haze: new THREE.Color(WOODBLOCK_MOODS.noon.skyHorizon).lerp(new THREE.Color(WOODBLOCK_MOODS.noon.paperHighlight), 0.35),
    paper: new THREE.Color(WOODBLOCK_MOODS.noon.paperHighlight), sea: new THREE.Color(WOODBLOCK_MOODS.noon.seaDeep),
    ...over,
  });
  const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

  it("prints the calm day's horizon: the hand-wiped foot, the paper wipe and the haze band, exactly as the fragment mixes them", () => {
    const dome = new WoodblockSkyDome();
    const s = state();
    dome.update(s);
    const hor = s.horizon, want = hor.clone()
      .lerp(hor.clone().lerp(s.paper!, 0.45), 0.32)
      .lerp(hor.clone().lerp(s.haze, 0.5), 0.55);
    const got = dome.horizonHaze(new THREE.Color(), 0.26);
    expect(got.r).toBeCloseTo(want.r, 9); expect(got.g).toBeCloseTo(want.g, 9); expect(got.b).toBeCloseTo(want.b, 9);
    expect(WOODBLOCK_SKY_FRAG).toContain("col = mix(col, mix(hor, uPaper, 0.45), foot * foot * 0.32 * day * clearK);");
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
