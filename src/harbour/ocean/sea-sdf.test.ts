import { describe, expect, it } from "vitest";
import { OCEAN_FRAG_WOODBLOCK, OCEAN_VERT } from "./ocean-material";
import {
  buildSeaSdf, DEPTH_DROP_M, DEPTH_SHELF_M, distanceTransform, landMaskFromHeights, SDF_COAST_RANGE, SDF_DEPTH_RANGE, SDF_ISLAND_RADII, sdfMainlandFade,
  shoreEnclosure, stylisedDepth, taperDepth, DEPTH_TAPER_M, untaperedDepth, type SeaSdfInput,
} from "./sea-sdf";
import { waveHeight } from "./waves";
import { VERT_PARS as FLEET_VERT_PARS } from "../fleet/shaders/pose";

const square = (c: number, h: number): [number, number][] => [[c - h, c - h], [c + h, c - h], [c + h, c + h], [c - h, c + h]];

function input(size = 64): SeaSdfInput {
  return { bounds: [-100, -100, 100, 100], size, land: [square(0, 30)], water: [], solids: [], structures: [] };
}
const R = (d: Uint8Array, n: number, i: number, j: number) => d[(j * n + i) * 4];

describe("sea SDF fallback", () => {
  it("encodes coast distance: land < 0.5 < sea, growing away from the coast", () => {
    const n = 64, d = buildSeaSdf(input(n));
    expect(R(d, n, 32, 32)).toBeLessThan(128);           // island centre
    expect(R(d, n, 2, 32)).toBeGreaterThan(128);         // open water
    expect(R(d, n, 2, 32)).toBeGreaterThan(R(d, n, 20, 32));
    const at = (i: number) => (R(d, n, i, 32) / 255 - 0.5) * SDF_COAST_RANGE;
    expect(at(2)).toBeGreaterThan(55);                   // ~ 64 m to the coast at x = -95
    expect(at(2)).toBeLessThan(72);
  });

  it("is deterministic and keeps alpha opaque", () => {
    const a = buildSeaSdf(input()), b = buildSeaSdf(input());
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    for (let k = 3; k < a.length; k += 4) expect(a[k]).toBe(255);
  });

  it("carves bays out of land", () => {
    const n = 64, inp = input(n);
    inp.water = [square(0, 10)];
    expect(R(buildSeaSdf(inp), n, 32, 32)).toBeGreaterThan(128);
  });

  it("builds the land mask from a height field and keeps pier decks as water", () => {
    const n = 64, inp = input(n);
    inp.structures = [{ a: [40, 0], b: [80, 0], width: 3, piles: true }];
    const gs = 64, heights = new Float32Array(gs * gs).fill(-8);
    // ground: row 0 = z max; land block in the middle + a pier deck at y 1.2 along +x
    for (let j = 0; j < gs; j++) for (let i = 0; i < gs; i++) {
      const x = -100 + (i + 0.5) * (200 / gs), z = 100 - (j + 0.5) * (200 / gs);
      if (Math.abs(x) < 30 && Math.abs(z) < 30) heights[j * gs + i] = 6;
      if (x > 40 && x < 80 && Math.abs(z) < 1.5) heights[j * gs + i] = 1.2;
    }
    const land = landMaskFromHeights(inp, { heights, size: gs, bounds: [-100, -100, 100, 100] }, 1.2);
    expect(land[32 * n + 32]).toBe(1);
    expect(land[32 * n + 48]).toBe(0);                   // pier deck at x ~ 50 stays water
  });

  it("distance transform is exact on a single seed", () => {
    const n = 16, m = new Uint8Array(n * n); m[0] = 1;
    const d = distanceTransform(m, n, 1);
    expect(d[3 * n + 4]).toBeCloseTo(5, 5);
  });
});

describe("NSD1 depth taper (v3 bake only)", () => {
  it("matches the untapered profile wherever it is <= 24 m, and stays continuous and monotonic across the taper", () => {
    expect(DEPTH_TAPER_M.from).toBe(24);
    let bad: string | null = null;
    for (const [x, z, e] of [[0, 0, 0], [-504.7, -316.4, 0.6], [123.4, -77.7, -0.8], [-235, -180, 0.2]] as const) {
      let prev = stylisedDepth(0.02, x, z, e);
      for (let d = 0.04; d <= 400; d += 0.02) {
        const raw = untaperedDepth(d, x, z, e), v = stylisedDepth(d, x, z, e);
        if (!bad && raw <= DEPTH_TAPER_M.from && !Object.is(v, raw)) bad = `${x},${z} d=${d} v=${v} raw=${raw}`;
        else if (!bad && !(v >= prev)) bad = `${x},${z} d=${d} v=${v} prev=${prev}`;
        else if (!bad && !(v - prev < 0.1)) bad = `${x},${z} d=${d} jump=${v - prev} prev=${prev} v=${v}`;   // continuous: no jump at the taper's knee or floor
        prev = v;
      }
    }
    expect(bad).toBeNull();
    // the taper itself: identity, C0 / C1 at both ends, the open-water floor by from + span
    const floor = DEPTH_SHELF_M + DEPTH_DROP_M, a = DEPTH_TAPER_M.from, b = a + DEPTH_TAPER_M.span;
    expect(taperDepth(a)).toBe(a);
    expect(taperDepth(a + 1e-6) - a).toBeLessThan(1e-6);
    expect(taperDepth(b)).toBeCloseTo(floor, 9);
    expect(floor - taperDepth(b - 1e-4)).toBeLessThan(1e-4);
    let badTaper: string | null = null;
    for (let r = a; r < floor; r += 0.01) {
      const cur = taperDepth(r), next = taperDepth(r + 0.01);
      if (!badTaper && !(next >= cur)) badTaper = `r=${r} next=${next} cur=${cur}`;
    }
    expect(badTaper).toBeNull();
  });

  it("leaves the v2 runtime fallback (buildSeaSdf) on the original untapered depth", () => {
    // a 200 m chart round a 60 m island, ~1.3 m texels: open water well past the taper's 24 m
    const n = 160, inp: SeaSdfInput = { ...input(n), size: n };
    const [minX, minZ, maxX, maxZ] = inp.bounds, sx = (maxX - minX) / n, sz = (maxZ - minZ) / n, cell = Math.sqrt(sx * sz);
    const land = new Uint8Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = minX + (i + 0.5) * sx, z = minZ + (j + 0.5) * sz;
      land[j * n + i] = Math.abs(x) < 30 && Math.abs(z) < 30 ? 1 : 0;
    }
    const d = buildSeaSdf(inp, land);
    const toLand = distanceTransform(land, n, 1), toSea = distanceTransform(land, n, 0), signed = new Float32Array(n * n);
    for (let k = 0; k < n * n; k++) signed[k] = land[k] ? -(toSea[k]! - 0.5) * cell : (toLand[k]! - 0.5) * cell;
    const enc = shoreEnclosure(land, n, signed, cell);
    const c01 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
    let differs = 0, mismatches = 0, firstBad: string | undefined;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i, x = minX + (i + 0.5) * sx, z = minZ + (j + 0.5) * sz;
      const want = c01(untaperedDepth(signed[k]!, x, z, enc[k]) / SDF_DEPTH_RANGE);
      if (d[k * 4 + 1] !== want) {
        mismatches++;
        firstBad ??= `k=${k} got=${d[k * 4 + 1]} want=${want}`;
      }
      if (c01(stylisedDepth(signed[k]!, x, z, enc[k]) / SDF_DEPTH_RANGE) !== d[k * 4 + 1]) differs++;
    }
    expect(mismatches, firstBad).toBe(0);
    // the taper would have changed the deep water: the fallback really is the untapered profile
    expect(differs).toBeGreaterThan(0);
  });
});

describe("P1-15 warped bathymetry (stylisedDepth)", () => {
  it("is deterministic and exactly 0 on land and at the shoreline (d <= 0)", () => {
    for (const [x, z] of [[0, 0], [-504.7, -316.4], [123.4, -77.7]]) {
      expect(stylisedDepth(0, x, z)).toBe(0);
      expect(stylisedDepth(-3, x, z, 1)).toBe(0);
      expect(stylisedDepth(Number.NaN, x, z)).toBe(0);
      for (const d of [0.75, 8, 40, 200]) expect(stylisedDepth(d, x, z, 0.3)).toBe(stylisedDepth(d, x, z, 0.3));
      expect(stylisedDepth(0.01, x, z)).toBeCloseTo(DEPTH_SHELF_M, 1);
      expect(stylisedDepth(1e4, x, z)).toBeCloseTo(DEPTH_SHELF_M + DEPTH_DROP_M, 3);
    }
  });

  // an isolated round islet: the retired radial profile printed every depth contour as a ring (one depth per coast
  // distance); the warp must vary the depth round the ring while it still rises seaward through the shelf
  const ISLET: [number, number] = [-504.7, -316.4], RADIUS = 40;
  const ring = (d: number) => Array.from({ length: 96 }, (_, k) => {
    const t = (k / 96) * 2 * Math.PI, r = RADIUS + d;
    return stylisedDepth(d, ISLET[0] + r * Math.cos(t), ISLET[1] + r * Math.sin(t));
  });

  it("breaks pure radial symmetry round an isolated island", () => {
    for (const d of [8, 20, 40]) {
      const depths = ring(d);
      expect(Math.max(...depths) - Math.min(...depths)).toBeGreaterThan(0.25 * d / 8);
    }
    // the contour a band edge follows (the 6, 12 and 20 m isobaths) wanders round the islet instead of sitting at one
    // coast distance all the way round: here (Hyperliquid's water) and, on average, anywhere in the archipelago
    const spread = (cx: number, cz: number, iso: number) => {
      const offsets = Array.from({ length: 64 }, (_, k) => {
        const t = (k / 64) * 2 * Math.PI;
        let d = 0.1;
        while (stylisedDepth(d, cx + (RADIUS + d) * Math.cos(t), cz + (RADIUS + d) * Math.sin(t)) < iso) d += 0.1;
        return d;
      });
      return (Math.max(...offsets) - Math.min(...offsets)) / (offsets.reduce((a, b) => a + b, 0) / offsets.length);
    };
    for (const iso of [6, 12, 20]) expect(spread(ISLET[0], ISLET[1], iso)).toBeGreaterThan(0.15);
    const field: number[] = [];
    for (let cx = -630; cx <= 630; cx += 210) for (let cz = -630; cz <= 630; cz += 210) field.push(spread(cx, cz, 6));
    expect(field.reduce((a, b) => a + b, 0) / field.length).toBeGreaterThan(0.3);
  });

  it("keeps depth rising seaward through the navigable shelf", () => {
    for (let k = 0; k < 96; k++) {
      const t = (k / 96) * 2 * Math.PI;
      let prev = 0;
      for (let d = 0.25; d <= 24; d += 0.25) {
        const r = RADIUS + d, depth = stylisedDepth(d, ISLET[0] + r * Math.cos(t), ISLET[1] + r * Math.sin(t));
        expect(depth).toBeGreaterThan(prev);
        prev = depth;
      }
    }
  });

  it("widens the shelf in a cove and pinches it off a headland", () => {
    expect(stylisedDepth(12, 50, 50, 1)).toBeLessThan(stylisedDepth(12, 50, 50, 0));
    expect(stylisedDepth(12, 50, 50, -1)).toBeGreaterThan(stylisedDepth(12, 50, 50, 0));
    // a U-shaped bay opening south: its head is enclosed, the tip of a thin spit is exposed
    const n = 160, cell = 1, land = new Uint8Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const bay = i >= 40 && i < 120 && j >= 60 && j < 140 && !(i >= 60 && i < 100 && j < 120);
      const spit = i >= 78 && i < 82 && j >= 0 && j < 30;
      if (bay || spit) land[j * n + i] = 1;
    }
    const outside = distanceTransform(land, n, 1), inside = distanceTransform(land, n, 0);
    const coast = new Float32Array(n * n);
    for (let k = 0; k < n * n; k++) coast[k] = (outside[k] - inside[k]) * cell;
    const e = shoreEnclosure(land, n, coast, cell);
    expect(e[115 * n + 80]).toBeGreaterThan(0.3);        // the head of the bay, 5 m off its shore
    expect(e[32 * n + 80]).toBeLessThan(-0.3);           // 2 m off the spit's tip
    let min = Infinity, max = -Infinity, nonFinite = 0;
    for (const v of e) {
      if (!Number.isFinite(v)) nonFinite++;
      else { if (v < min) min = v; if (v > max) max = v; }
    }
    expect(nonFinite).toBe(0);
    expect(min).toBeGreaterThanOrEqual(-1);
    expect(max).toBeLessThanOrEqual(1);
  });

  it("feeds the fallback's G channel: 0 on land, the shelf off the coast", () => {
    const n = 64, d = buildSeaSdf(input(n));
    expect(d[(32 * n + 32) * 4 + 1]).toBe(0);
    expect(d[(32 * n + 2) * 4 + 1] / 255 * SDF_DEPTH_RANGE).toBeGreaterThan(DEPTH_SHELF_M);
  });
});

describe("waves", () => {
  it("heightAt scales with amplitude and is bounded", () => {
    expect(Math.abs(waveHeight(10, 20, 3, 0))).toBe(0);
    for (let k = 0; k < 50; k++) expect(Math.abs(waveHeight(k * 13.1, k * 7.7, k * 0.3, 1))).toBeLessThan(3);
  });
});

describe("E02 the retired mainland leaves the sea", () => {
  it("fades the SDF's coast and depth to open water beyond the island's coasts, smoothly, about the layout centre", () => {
    const [r0, r1] = SDF_ISLAND_RADII;
    expect([r0, r1]).toEqual([470, 560]);
    for (const a of [0, 1, 2.5, 4]) {
      const at = (d: number) => sdfMainlandFade(11.2 + Math.cos(a) * d, 21.45 + Math.sin(a) * d, 11.2, 21.45);
      expect(at(0)).toBe(0); expect(at(436)).toBe(0); expect(at(r0)).toBe(0);
      expect(at(r1)).toBeCloseTo(1, 12); expect(at(604.7)).toBe(1); expect(at(2000)).toBe(1);
      let prev = 0;
      for (let d = r0; d <= r1; d += 1) { const k = at(d); expect(k).toBeGreaterThanOrEqual(prev); prev = k; }
      const t = (515 - r0) / (r1 - r0);
      expect(at(515)).toBeCloseTo(t * t * (3 - 2 * t), 12);              // GLSL smoothstep
    }
  });

  it("pins the fade on R and G only, in the ocean's vertex stage; structures, buoys and zones keep their channels", () => {
    expect(OCEAN_FRAG_WOODBLOCK).toContain("float coast = mix(100.0, (sdf.r - 0.5) * 128.0, local);");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("float depth = mix(40.0, sdf.g * 40.0, local);");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("sdf.b * 16.0 + smoothstep(10.0, 22.0, coast)");
    expect(OCEAN_FRAG_WOODBLOCK).toContain("vec4 zones = texture2D(uZones, clamp(uv, 0.0, 1.0)) * inside(uv);");
    expect(OCEAN_VERT).toContain("uniform vec2 uSceneCenter;");
    expect(OCEAN_VERT).toContain("mix(sd.r, 1.0, mf)");
    expect(OCEAN_VERT).toContain("mix(sd.g, 1.0, mf)");
    // the vertex stage's literal radii are the CPU's
    const m = /smoothstep\(([\d.]+), ([\d.]+), length\((?:xz|p\.xz) - uSceneCenter\)\)/.exec(OCEAN_VERT)!;
    expect([Number(m[1]), Number(m[2])]).toEqual([...SDF_ISLAND_RADII]);
  });

  it("gates the vertex swell's mainland fade (ocean and moored hulls alike) on uMainlandFade, 0 on the archipelago", () => {
    // v3's archipelago SDF spans the chart: the outer ports' coves damp the swell (and their moored hulls) like any other
    expect(OCEAN_VERT).toContain("uniform float uMainlandFade;");
    expect(OCEAN_VERT).toContain("float mf = uMainlandFade * smoothstep(470.0, 560.0, length(xz - uSceneCenter));");
    expect(FLEET_VERT_PARS).toContain("uniform float uHullMainlandFade;");
    expect(FLEET_VERT_PARS).toContain("uHullMainlandFade * smoothstep(470.0, 560.0, length(xz - uHullSceneCenter))");
  });
});
