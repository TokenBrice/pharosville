import { describe, expect, it } from "vitest";
import font from "../../../public/harbour/chart-lettering.json";
import layout from "../data/layout.json";
import { fitPresetToAspect, footPoints, heroPoints } from "../layout/framing";
import type { HarbourLayout } from "../layout/types";
import { atlasFitScale, bridgeObstacles, bridgeSightBlocks, bridgedRoadsSpec, fittedLabelViews, letteringDistance, sightGridSteps, type SightBlock } from "./identity-system";
import { ARCHIPELAGO_NIGHT_INK, ARCHIPELAGO_NORTH, ARCHIPELAGO_ZONE_FADE, fitLabel, SHOALS_REEF_CLEAR, shoalsReefDisc, footprintsOverlap, isArchipelagoZones, labelFootprint, labelSpecs, layoutLabel, lineBases, lineWidth, placeLabels, rankPlacements, readableAngle, zoneCrowd, type FitObstacle, type LabelSpec, type PlaceView } from "./labels";
import type { ChartFont, SeaZone, SeaZoneKind } from "./types";
import { VERT_NIGHT_INK } from "./lettering";

const F = font as unknown as ChartFont;
const zones = (layout as unknown as { seaZones: SeaZone[] }).seaZones;

const square = (cx: number, cz: number, h: number): Array<[number, number]> => [[cx - h, cz - h], [cx + h, cz - h], [cx + h, cz + h], [cx - h, cz + h]];
const inside = ([x, z]: readonly [number, number], poly: ReadonlyArray<readonly [number, number]>): boolean => {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
};
const zone = (id: string, name: string, kind: SeaZoneKind, polygon: Array<[number, number]>, anchor: [number, number]): SeaZone =>
  ({ id, name, kind, polygon, labelAnchor: anchor, labelAngle: Math.PI / 4 });

describe("chart lettering", () => {
  it("letters the sea features only, never the harbours", () => {
    const specs = labelSpecs(zones);
    expect(specs.length).toBe(zones.filter((z) => z.kind !== "harbour").length);
    expect(specs.some((s) => s.lines.some((l) => /ETHEREUM|TRON/.test(l.text)))).toBe(false);
    const shoals = specs.find((s) => s.id === "shoals")!;
    expect(shoals.lines.map((l) => l.text)).toEqual(["THE", "SHOALS"]);
    expect(shoals.lines.every((l) => l.face === "italic")).toBe(true);
  });

  it("sets one glyph quad per letter plus flanking rules", () => {
    const spec = labelSpecs(zones).find((s) => s.id === "shoals")!;
    const q = layoutLabel(spec, F);
    expect(q.filter((x) => x.slot >= 0).length).toBe("THESHOALS".length);
    expect(q.some((x) => x.slot < 0)).toBe(true);
    expect(lineWidth("SHOALS", "italic", 10, 0.3, F)).toBeGreaterThan(40);
  });

  it("keeps names near level to canonical north (v3) and inside their water", () => {
    // v2 levels to its default camera (π/4); the v3 archipelago to canonical north (0)
    expect(readableAngle(Math.PI / 4 + 1)).toBeCloseTo(Math.PI / 4 + 0.35);
    expect(readableAngle(1, ARCHIPELAGO_NORTH)).toBeCloseTo(0.35);
    expect(readableAngle(-0.2, ARCHIPELAGO_NORTH)).toBeCloseTo(-0.2);
    // v3: the Roads are The Red Passage, the channel through the archipelago's heart
    const spec = labelSpecs(zones).find((s) => s.id === "passage")!;
    const z = zones.find((x) => x.id === "passage")!;
    expect(z.kind).toBe("roads");
    expect(spec.lines.map((l) => l.text)).toEqual(["THE", "RED PASSAGE"]);
    const fit = fitLabel(spec, z, F);
    expect(Math.abs(fit.angle - readableAngle(z.labelAngle, ARCHIPELAGO_NORTH))).toBeLessThan(1e-9);
    expect(Math.abs(fit.angle - ARCHIPELAGO_NORTH)).toBeLessThanOrEqual(0.35 + 1e-9);
    expect(Math.hypot(fit.anchor[0] - spec.anchor[0], fit.anchor[1] - spec.anchor[1])).toBeLessThan(200);
    expect(inside(fit.anchor, z.polygon)).toBe(true);
  });
});

describe("chart lettering: v3 Atlas depth and north", () => {
  /** The shader's fade: in over [x, y], out over [z, w] (smoothstep both ways). */
  const alpha = (f: readonly number[], d: number) => {
    const s = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    return s(f[0], f[1], d) * (1 - s(f[2], f[3], d));
  };

  it("keeps every engraved sea name crisp at the 1,280 m Atlas and through the fitted Atlas's distance", () => {
    expect(isArchipelagoZones(zones)).toBe(true);
    const specs = labelSpecs(zones);
    expect(specs.map((s) => s.id).sort()).toEqual(["far-ports", "passage", "reserve-anchorage", "shoals", "wreck-cove"]);
    for (const spec of specs) {
      expect(spec.fade).toEqual(ARCHIPELAGO_ZONE_FADE);
      expect(spec.north).toBe(ARCHIPELAGO_NORTH);
      expect(alpha(spec.fade, 1280)).toBe(1);
      expect(alpha(spec.fade, 1500)).toBe(1);
      expect(alpha(spec.fade, 410)).toBe(1);
    }
  });

  it("prints the sea names at the fitted Atlas's own distance in a portrait window (fit-normalised fade)", () => {
    const L = layout as unknown as HarbourLayout;
    const hero = heroPoints(L), foot = footPoints(L);
    const specs = labelSpecs(zones);
    for (const aspect of [600 / 720, 720 / 600, 4 / 3, 16 / 10]) {
      const fitted = fitPresetToAspect(L.camera.presets.overview, aspect, hero, foot).distance;
      const scale = atlasFitScale(L, aspect);
      expect(scale).toBeGreaterThanOrEqual(1);
      const d = letteringDistance(fitted, scale);
      for (const spec of specs) expect(alpha(spec.fade, d)).toBeGreaterThan(0.99);
    }
    // 600×720 stands the Atlas past the far fade's end: the raw distance would blank every name
    const portrait = fitPresetToAspect(L.camera.presets.overview, 600 / 720, hero, foot).distance;
    expect(portrait).toBeGreaterThan(ARCHIPELAGO_ZONE_FADE[3]);
    expect(alpha(ARCHIPELAGO_ZONE_FADE, portrait)).toBe(0);
    // the heart stays lettered too, and a wide window keeps its raw distance
    const heart = fitPresetToAspect(L.camera.presets.heart, 600 / 720, hero, foot).distance;
    expect(alpha(ARCHIPELAGO_ZONE_FADE, letteringDistance(heart, atlasFitScale(L, 600 / 720)))).toBeGreaterThan(0.99);
    expect(letteringDistance(900, 0.8)).toBe(900);
    expect(atlasFitScale({ ...L, version: 2 } as unknown as HarbourLayout, 600 / 720)).toBe(1);
  });

  it("keeps v2 lettering on its own fade and bearing, and honours an explicit choice", () => {
    const legacy = [zone("the-roads", "The Roads", "roads", square(0, 0, 200), [0, 0])];
    expect(isArchipelagoZones(legacy)).toBe(false);
    const [spec] = labelSpecs(legacy);
    expect(spec.fade).toEqual([240, 360, 1100, 1220]);
    expect(spec.north).toBeUndefined();
    expect(fitLabel(spec, legacy[0], F).angle).toBeCloseTo(Math.PI / 4);
    const [forced] = labelSpecs(legacy, { archipelago: true });
    expect(forced.north).toBe(ARCHIPELAGO_NORTH);
    expect(fitLabel(forced, legacy[0], F).angle).toBeCloseTo(0.35);
  });

  it("prints the v3 sea names as subtle moonlit ink by night (~45 % less), v2 unchanged", () => {
    expect(ARCHIPELAGO_NIGHT_INK).toBeCloseTo(0.55, 6);
    const specs = labelSpecs(zones);
    expect(specs.find((s) => s.id === "passage")?.nightInk).toBe(ARCHIPELAGO_NIGHT_INK);   // THE RED PASSAGE
    for (const s of specs) expect(s.nightInk).toBe(ARCHIPELAGO_NIGHT_INK);
    expect(labelSpecs([zone("the-roads", "The Roads", "roads", square(0, 0, 200), [0, 0])])[0].nightInk).toBeUndefined();
    // the lettering takes it after the silver turn, from a program derived from the v2 one (left byte-identical)
    expect(VERT_NIGHT_INK).toContain("attribute float aNightInk;");
    expect(VERT_NIGHT_INK).toContain("vA *= mix(1.0, aNightInk, smoothstep(0.5, 0.65, uNight));");
  });
});

describe("chart lettering: collision solver", () => {
  it("the footprint holds every glyph's ink", () => {
    for (const spec of labelSpecs(zones)) {
      const foot = labelFootprint(spec, F);
      for (const q of layoutLabel(spec, F)) {
        if (q.slot < 0) continue;
        // ink centre of the glyph cell
        const cx = (q.c[0][0] + q.c[1][0] + q.c[2][0] + q.c[3][0]) / 4, cz = (q.c[0][1] + q.c[1][1] + q.c[2][1] + q.c[3][1]) / 4;
        const dot: Array<[number, number]> = [[cx - 0.1, cz - 0.1], [cx + 0.1, cz - 0.1], [cx + 0.1, cz + 0.1], [cx - 0.1, cz + 0.1]];
        expect(footprintsOverlap(foot, [dot])).toBe(true);
      }
    }
  });

  it("two names wanting the same water are set apart", () => {
    const zs = [
      zone("a", "The Roads", "roads", square(0, 0, 400), [0, 0]),
      zone("b", "The Western Reach", "open", square(0, 0, 400), [0, 0]),
    ];
    const specs = labelSpecs(zs);
    expect(footprintsOverlap(labelFootprint(specs[0], F), labelFootprint(specs[1], F))).toBe(true);
    const out = placeLabels(specs, zs, F);
    expect(out.map((s) => s.id)).toEqual(["a", "b"]);
    expect(footprintsOverlap(labelFootprint(out[0], F), labelFootprint(out[1], F))).toBe(false);
    // the more important name keeps its best water; the other one moves
    expect(out[0].anchor).toEqual(fitLabel(specs[0], zs[0], F).anchor);
  });

  it("hides the lesser name when there is no room for both", () => {
    const tight = square(0, 0, 70);
    const zs = [zone("a", "Wreck Cove", "wreckCove", tight, [0, 0]), zone("b", "The Outer Passage", "open", tight, [0, 0])];
    // everything beyond the tight water is land
    const coastAt = (x: number, z: number) => 70 - Math.max(Math.abs(x), Math.abs(z)) + 24;
    const out = placeLabels(labelSpecs(zs), zs, F, { coastAt });
    expect(out.map((s) => s.id)).toEqual(["a"]);
  });

  it("keeps names off water hidden behind land in a view", () => {
    const zs = [zone("a", "The Shoals", "shoals", square(0, 0, 400), [0, -40])];
    // the eye looks toward -z; a high bank across z in [-20, 0] hides the water just behind it
    const bank = (_x: number, z: number) => (z > -20 && z < 0 ? 120 : -5);
    const view: PlaceView = { eye: [0, 400, 600], want: { zone: "whole" }, project: (x, _y, z) => [x / 500, -z / 500] };
    const hiddenInk = (s: LabelSpec) => layoutLabel(s, F).filter((q) => q.slot >= 0 && q.c.reduce((m, c) => m + c[1], 0) / 4 < -20).length;
    const [free] = placeLabels(labelSpecs(zs), zs, F, { views: [view] });
    const [seen] = placeLabels(labelSpecs(zs), zs, F, { heightAt: bank, views: [view] });
    expect(hiddenInk(free)).toBeGreaterThan(0);
    expect(hiddenInk(seen)).toBe(0);
  });

  it("prints beside a crowd of anchored hulls rather than over it", () => {
    const zs = [zone("a", "The Shoals", "shoals", square(0, 0, 400), [0, 0])];
    const crowd: FitObstacle[] = [];
    for (let x = -80; x <= 80; x += 8) for (let z = -60; z <= 60; z += 8) crowd.push({ a: [x, z], b: [x, z], halfWidth: 3 });
    const [a] = placeLabels(labelSpecs(zs), zs, F, { crowd });
    const over = layoutLabel(a, F).filter((q) => q.slot >= 0 && q.c.every(([x, z]) => Math.abs(x) < 80 && Math.abs(z) < 60)).length;
    expect(over).toBe(0);
  });

  it("the real chart: no two names overlap, and none is lost", () => {
    const piers = (layout as unknown as { piers: Array<{ segments: Array<{ a: [number, number]; b: [number, number]; width: number }> }> }).piers;
    const obstacles: FitObstacle[] = piers.flatMap((p) => p.segments.map((g) => ({ a: g.a, b: g.b, halfWidth: g.width / 2 })));
    const specs = labelSpecs(zones);
    const out = placeLabels(specs, zones, F, { obstacles });
    expect(out.length).toBe(specs.length);
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
      expect(footprintsOverlap(labelFootprint(out[i], F), labelFootprint(out[j], F)), `${out[i].id} × ${out[j].id}`).toBe(false);
    }
  });

  it("sets the article tightly above the word with clear swell separation", () => {
    const shoals = labelSpecs(zones).find((s) => s.lines[0]?.text === "THE")!;
    const [the, word] = lineBases(shoals);
    const main = shoals.lines[1];
    const gap = the - (word + main.cap);
    expect(gap).toBeGreaterThanOrEqual(shoals.lines[0].cap * 0.34);
    expect(gap).toBeLessThanOrEqual(shoals.lines[0].cap * 0.45);
    // THE SHOALS is lifted over the turquoise reef glare; THE RED PASSAGE (the Roads) keeps full zone ink (it vanished on the darker golden-hour sea)
    const roads = labelSpecs(zones).find((s) => s.id === "passage")!;
    expect(roads.ink).toBeGreaterThanOrEqual(0.95);
    expect(shoals.ink).toBeGreaterThan(1.0);
  });

  it("preserves the recorded pre-cache chart placements, scores and tie order exactly", () => {
    const obstacles = layout.piers.flatMap((p) => p.segments.map((g): FitObstacle => ({
      a: [g.a[0], g.a[1]], b: [g.b[0], g.b[1]], halfWidth: g.width / 2,
    })));
    const specs = labelSpecs(zones);
    const out = placeLabels(specs, zones, F, { obstacles });
    // v3's five sea features (the eight harbours are never lettered), each at its authored anchor and inside its water;
    // the Red Passage steps its caps down (9.5/19 -> 7.22/14.44) to fit the channel between the Pharos crag and the acropolis.
    const tilt = readableAngle(0, ARCHIPELAGO_NORTH);
    expect(out.map((s) => ({ id: s.id, anchor: s.anchor, angle: s.angle, caps: s.lines.map((l) => l.cap) }))).toEqual([
      // p3: THE SHOALS sets just off its bright reef plate's rim, on the dark water south of it (a step smaller to fit there)
      { id: "shoals", anchor: [-235, -258], angle: tilt, caps: [5.7, 11.4] },
      { id: "far-ports", anchor: [10, -500], angle: tilt, caps: [9, 18] },
      { id: "wreck-cove", anchor: [-421, -50], angle: tilt, caps: [14] },
      { id: "reserve-anchorage", anchor: [482, -334], angle: tilt, caps: [10.64] },
      { id: "passage", anchor: [-8, -50], angle: tilt, caps: [7.22, 14.44] },
    ]);
    for (const s of out.filter((x) => x.id !== "shoals")) expect(inside(s.anchor, zones.find((z) => z.id === s.id)!.polygon), s.id).toBe(true);
    // deterministic: a second solve repeats the first exactly
    expect(placeLabels(labelSpecs(zones), zones, F, { obstacles })).toEqual(out);
    const shoals = specs.find((s) => s.id === "shoals")!;
    const ranked = rankPlacements(shoals, zones.find((z) => z.id === shoals.id)!, F, { obstacles });
    const first = Array.from({ length: 4 }, () => ranked.next().value!);
    expect(first.map((c) => ({ anchor: c.spec.anchor, score: c.score, fit: c.fit }))).toEqual([
      // v3 names level to canonical north, so the solver slides them east–west along their own baseline
      { anchor: [-235, -258], score: 0.6844099800193987, fit: 0.7879099800193986 },
      { anchor: [-235, -76], score: 0.6645825902544009, fit: 0.6905825902544009 },
      { anchor: [-235, -258], score: 0.6492433919554838, fit: 0.7848174660295578 },
      { anchor: [-235, -76], score: 0.6463597614570268, fit: 0.7143597614570268 },
    ]);
    // ranked best-first: scores never rise down the list
    for (let i = 1; i < first.length; i++) expect(first[i].score).toBeLessThanOrEqual(first[i - 1].score);
  });

  it("sets Reserve Anchorage with reserveAnchorage typography and keeps it inside its polygon", () => {
    const z = zones.find((x) => x.id === "reserve-anchorage")!;
    expect(z).toBeDefined();
    expect(z.kind).toBe("reserveAnchorage");
    const spec = labelSpecs([z])[0];
    expect(spec.lines).toEqual([{ text: "RESERVE ANCHORAGE", face: "italic", cap: 14, track: 0.3 }]);
    expect(spec.ink).toBe(0.92);
    const fit = fitLabel(spec, z, F);
    const xs = z.polygon.map((p) => p[0]), zs = z.polygon.map((p) => p[1]);
    expect(fit.anchor[0]).toBeGreaterThanOrEqual(Math.min(...xs));
    expect(fit.anchor[0]).toBeLessThanOrEqual(Math.max(...xs));
    expect(fit.anchor[1]).toBeGreaterThanOrEqual(Math.min(...zs));
    expect(fit.anchor[1]).toBeLessThanOrEqual(Math.max(...zs));
  });
});

describe("crowd-aware Atlas names: the Far Ports' anchored rows (VIS-CART-03)", () => {
  const L = layout as unknown as HarbourLayout;
  const rows = L.zones.farPorts!.rows;
  const noRows = () => zoneCrowd(Object.fromEntries(Object.entries(L.zones).map(([k, v]) => [k, { ...(v as object), rows: undefined }])));

  it("parses all 16 anchored rows into the crowd, each hull by its class, beside the slots, buoys and rocks", () => {
    expect(rows.length).toBe(16);
    const crowd = zoneCrowd(L.zones);
    const hulls = rows.reduce((n, r) => n + r.slots.length, 0);
    expect(crowd.length).toBe(noRows().length + hulls);
    for (const r of rows) for (const [x, , z] of r.slots) expect(crowd.some((o) => o.a[0] === x && o.a[1] === z && o.b[0] === x), `${r.cls} ${x},${z}`).toBe(true);
    // a flagship keeps more water round her than a skiff; a row with a line is a segment along it
    const half = (cls: string) => crowd.find((o) => o.a[0] === rows.find((r) => r.cls === cls)!.slots[0][0])!.halfWidth;
    expect(half("flagship")).toBeGreaterThan(half("skiff"));
    const lined = zoneCrowd({ farPorts: { rows: [{ cls: "medium", line: [[0, 0], [30, 0], [30, 20]], slots: [] }] } });
    expect(lined).toEqual([{ a: [0, 0], b: [30, 0], halfWidth: 7 }, { a: [30, 0], b: [30, 20], halfWidth: 7 }]);
    // wreck cove's headed slots ({ id, position }) are not [x, y, z] tuples: still not in the crowd
    expect(zoneCrowd({ wreckCove: L.zones.wreckCove })).toEqual([]);
  });

  it("prints THE FAR PORTS on clear water beside its rows in the fitted views, every name still placed", () => {
    const obstacles: FitObstacle[] = [
      ...L.piers.flatMap((p) => p.segments.map((g) => ({ a: g.a, b: g.b, halfWidth: g.width / 2 }))),
      ...bridgeObstacles(L.bridges),
    ];
    const hulls = zoneCrowd({ farPorts: L.zones.farPorts });
    // glyph ink samples that land on an anchored far-port hull's water
    const SAMPLES = [[0.3, 0.3], [0.45, 0.45], [0.6, 0.62], [0.3, 0.62], [0.6, 0.3]] as const;
    const onHulls = (s: LabelSpec) => layoutLabel(s, F).filter((q) => q.slot >= 0).reduce((n, q) => n + SAMPLES.filter(([u, v]) => {
      const bx = q.c[0][0] + (q.c[1][0] - q.c[0][0]) * u, bz = q.c[0][1] + (q.c[1][1] - q.c[0][1]) * u;
      const x = bx + (q.c[3][0] + (q.c[2][0] - q.c[3][0]) * u - bx) * v, z = bz + (q.c[3][1] + (q.c[2][1] - q.c[3][1]) * u - bz) * v;
      return hulls.some((o) => Math.hypot(x - o.a[0], z - o.a[1]) < o.halfWidth);
    }).length, 0);
    for (const aspect of [16 / 10, 720 / 600, 600 / 720]) {
      const views = fittedLabelViews(L, aspect);
      const out = placeLabels(labelSpecs(zones), zones, F, { obstacles, crowd: zoneCrowd(L.zones), views });
      expect(out.map((s) => s.id).sort(), `aspect ${aspect}`).toEqual(["far-ports", "passage", "reserve-anchorage", "shoals", "wreck-cove"]);
      const fp = out.find((s) => s.id === "far-ports")!;
      const before = placeLabels(labelSpecs(zones), zones, F, { obstacles, crowd: noRows(), views }).find((s) => s.id === "far-ports")!;
      expect(onHulls(fp), `aspect ${aspect}`).toBeLessThanOrEqual(1);
      expect(onHulls(fp), `aspect ${aspect}`).toBeLessThan(onHulls(before));
      for (const s of out.filter((x) => x.id !== "far-ports")) expect(onHulls(s), s.id).toBe(0);
    }
  });
});

describe("bridge-aware Red Passage lettering (P0-13 / VIS-CART-01)", () => {
  const L = layout as unknown as HarbourLayout;

  it("includes bridge deck obstacles and stamps bridge deck and piers into sightGridSteps", () => {
    const obs = bridgeObstacles(L.bridges);
    expect(obs.length).toBe(L.bridges!.length);
    const hepta = L.bridges!.find((b) => b.id === "bridge-heptastadion")!;
    const heptaObs = obs[0]!;
    expect(heptaObs.a).toEqual(hepta.a);
    expect(heptaObs.b).toEqual(hepta.b);
    expect(heptaObs.halfWidth).toBe(hepta.width / 2 + 4);

    const blocks = bridgeSightBlocks(L.bridges);
    expect(blocks.length).toBeGreaterThanOrEqual(L.bridges!.length + hepta.piers.length);
    const g = { bounds: [-768, -768, 768, 768] as [number, number, number, number], size: 64, heights: new Float32Array(64 * 64).fill(-4) };
    const gen = sightGridSteps(g, blocks, undefined);
    let step = gen.next();
    while (!step.done) step = gen.next();
    const heightAt = step.value;
    // Mid-span deck & cutwater piers stamp >= 44 m into the sight grid; open water north of the arch stays at -4 m
    const midX = (hepta.a[0] + hepta.b[0]) / 2, midZ = (hepta.a[1] + hepta.b[1]) / 2;
    expect(heightAt(midX, midZ)).toBeGreaterThanOrEqual(44);
    expect(heightAt(-50, 90)).toBeGreaterThanOrEqual(44); // west cutwater pier
    expect(heightAt(34, 58)).toBeGreaterThanOrEqual(44);  // east cutwater pier
    expect(heightAt(0, -130)).toBeLessThan(0);            // clear northern channel
  });

  it("evaluates Heart views through fitPresetToAspect (matching LayoutSystem.home())", () => {
    const hero = heroPoints(L), foot = footPoints(L);
    for (const aspect of [16 / 10, 4 / 3, 600 / 720]) {
      const views = fittedLabelViews(L, aspect);
      expect(views.length).toBe(2);
      const heart = views[1]!;
      const expected = fitPresetToAspect(L.camera.presets.heart, aspect, hero, foot);
      const yaw = (expected.yawDeg * Math.PI) / 180, pitch = (expected.pitchDeg * Math.PI) / 180;
      const ex = expected.target[0] + Math.sin(yaw) * Math.cos(pitch) * expected.distance;
      const ey = expected.target[1] + Math.sin(pitch) * expected.distance;
      const ez = expected.target[2] + Math.cos(yaw) * Math.cos(pitch) * expected.distance;
      expect(heart.eye[0]).toBeCloseTo(ex, 2);
      expect(heart.eye[1]).toBeCloseTo(ey, 2);
      expect(heart.eye[2]).toBeCloseTo(ez, 2);
    }
  });

  it("keeps every glyph of THE RED PASSAGE unoccluded by the Heptastadion bridge at 16:10, 4:3, 720x600 and 600x720", () => {
    const hepta = L.bridges!.find((b) => b.id === "bridge-heptastadion")!;
    const obstacles: FitObstacle[] = [
      ...L.piers.flatMap((p) => p.segments.map((g) => ({ a: g.a, b: g.b, halfWidth: g.width / 2 }))),
      ...bridgeObstacles(L.bridges),
    ];
    const CIVIC_HEIGHT: Record<string, number> = { customs: 26, mint: 30, burn: 26, shipyard: 14, registry: 20, stormstation: 22 };
    const tall: SightBlock[] = [
      ...(L.civic ?? []).map((c) => ({ x: c.position[0], z: c.position[2], hx: c.footprint[0] / 2, hz: c.footprint[1] / 2, r: c.rotationY, h: c.position[1] + (CIVIC_HEIGHT[c.kind] ?? 18) })),
      ...bridgeSightBlocks(L.bridges),
    ];
    const g = { bounds: [-768, -768, 768, 768] as [number, number, number, number], size: 64, heights: new Float32Array(64 * 64).fill(-4) };
    const pharos = (L as unknown as { pharos?: { position: [number, number, number] } }).pharos?.position;
    const gen = sightGridSteps(g, tall, pharos);
    let step = gen.next();
    while (!step.done) step = gen.next();
    const heightAt = step.value;
    const zoneById = new Map(zones.map((z) => [z.id, z]));
    const specs = labelSpecs(zones).map((s) => {
      const z = zoneById.get(s.id);
      return z ? bridgedRoadsSpec(s, z, L.bridges, F) : s;
    });
    const FINE = [0.3, 0.45, 0.6].flatMap((s) => [0.3, 0.45, 0.62].map((t) => [s, t] as const));
    const bridgeMid: [number, number] = [(hepta.a[0] + hepta.b[0]) / 2, (hepta.a[1] + hepta.b[1]) / 2];

    for (const aspect of [16 / 10, 4 / 3, 720 / 600, 600 / 720]) {
      const views = fittedLabelViews(L, aspect);
      const heart = views[1]!;
      const out = placeLabels(specs, zones, F, { obstacles, heightAt, seaLevel: L.seaLevel, views });
      const passage = out.find((s) => s.id === "passage");
      expect(passage, `aspect ${aspect}`).toBeDefined();
      const [ex, ey, ez] = heart.eye;
      const crownNdc = [...heart.project(bridgeMid[0], 44.2, bridgeMid[1])!];
      for (const q of layoutLabel(passage!, F)) {
        if (q.slot < 0) continue;
        for (const [s, t] of FINE) {
          const bx = q.c[0][0] + (q.c[1][0] - q.c[0][0]) * s, bz = q.c[0][1] + (q.c[1][1] - q.c[0][1]) * s;
          const x = bx + (q.c[3][0] + (q.c[2][0] - q.c[3][0]) * s - bx) * t;
          const z = bz + (q.c[3][1] + (q.c[2][1] - q.c[3][1]) * s - bz) * t;
          // Line of sight from every ink sample to the fitted Heart eye clears the bridge & piers
          const hd = Math.hypot(ex - x, ez - z), rise = (ey - 0.5) / hd;
          const reach = Math.min(hd, (140 - 0.5) / Math.max(rise, 1e-3));
          for (let d = 3; d < reach; d += 3) {
            const f = d / hd;
            expect(heightAt(x + (ex - x) * f, z + (ez - z) * f), `aspect=${aspect} (${x.toFixed(1)},${z.toFixed(1)})`).toBeLessThanOrEqual(0.5 + rise * d);
          }
          const ndc = heart.project(x, 0, z);
          expect(ndc).not.toBeNull();
          expect(ndc![1], `glyph above bridge crown at aspect ${aspect}`).toBeGreaterThan(crownNdc[1]);
        }
      }
    }
  });
});

describe("THE SHOALS off the bright reef plate (p3 07/08/38)", () => {
  const L = layout as unknown as HarbourLayout;
  const SAMPLES = [[0.3, 0.3], [0.45, 0.45], [0.6, 0.62], [0.3, 0.62], [0.6, 0.3]] as const;
  const inkOn = (s: LabelSpec, disc: readonly [number, number, number]) => layoutLabel(s, F).filter((q) => q.slot >= 0).reduce((n, q) => n + SAMPLES.filter(([u, v]) => {
    const x = q.c[0][0] + (q.c[1][0] - q.c[0][0]) * u + (q.c[3][0] - q.c[0][0]) * v, z = q.c[0][1] + (q.c[1][1] - q.c[0][1]) * u + (q.c[3][1] - q.c[0][1]) * v;
    return Math.hypot(x - disc[0], z - disc[1]) < disc[2];
  }).length, 0);

  it("reads the reef plate as a disc past the jade lip (v3 only)", () => {
    const shoals = zones.find((z) => z.id === "shoals")!, spec = labelSpecs(zones).find((s) => s.id === "shoals")!;
    const disc = shoalsReefDisc(spec, shoals)!;
    expect(disc[0]).toBeCloseTo(-235, 0); expect(disc[1]).toBeCloseTo(-180, 0);
    expect(disc[2]).toBeCloseTo(44 * SHOALS_REEF_CLEAR, 0);
    expect(SHOALS_REEF_CLEAR).toBeGreaterThan(1.29 + 0.09);   // past the lip (1.29 r) and its drop-off band
    expect(shoalsReefDisc({}, shoals)).toBeNull();             // v2 names keep their own water
    expect(shoalsReefDisc(spec, zones.find((z) => z.id === "passage")!)).toBeNull();
  });

  it("sets THE SHOALS on the dark water off the reef rim in every fitted view, every name still placed", () => {
    const obstacles: FitObstacle[] = [
      ...L.piers.flatMap((p) => p.segments.map((g) => ({ a: g.a, b: g.b, halfWidth: g.width / 2 }))),
      ...bridgeObstacles(L.bridges),
    ];
    const shoals = zones.find((z) => z.id === "shoals")!;
    for (const aspect of [16 / 10, 4 / 3, 720 / 600, 600 / 720]) {
      const out = placeLabels(labelSpecs(zones), zones, F, { obstacles, crowd: zoneCrowd(L.zones), views: fittedLabelViews(L, aspect) });
      expect(out.map((s) => s.id).sort(), `aspect ${aspect}`).toEqual(["far-ports", "passage", "reserve-anchorage", "shoals", "wreck-cove"]);
      const s = out.find((x) => x.id === "shoals")!, disc = shoalsReefDisc(s, shoals)!;
      expect(inkOn(s, disc), `aspect ${aspect}`).toBe(0);
      // just off the rim, not adrift: the name stays by its reef
      expect(Math.hypot(s.anchor[0] - disc[0], s.anchor[1] - disc[1])).toBeLessThan(disc[2] + 40);
      // its authored anchor (where the unweighted solver set it) sits on the plate: the defect this replaces
      expect(Math.hypot(shoals.labelAnchor[0] - disc[0], shoals.labelAnchor[1] - disc[1])).toBeLessThan(disc[2] - 40);
    }
  });
});
