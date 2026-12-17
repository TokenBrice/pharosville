import { describe, expect, it } from "vitest";
import { buildHarbourModel } from "../model/build";
import type { HarbourPayloads } from "../model/types";
import * as THREE from "three";
import type { CameraPreset } from "../engine/camera-rig";
import { anniversaryLine, HAKKEI_POSE, HAKKEI_TITLE, hakkeiFrame, modelWatch, rankWatch, VANTAGES, watchLandmarks, type HakkeiEnv, type WatchCoin } from "./watch";

const NOW = Date.UTC(2026, 10, 8, 12);
const TODAY = new Date(2026, 10, 8, 12); // the visitor's 8 November
const coin = (id: string, o: Partial<WatchCoin> = {}): WatchCoin => ({ id, symbol: id.toUpperCase(), supply: 1e9, activeDepeg: false, pegDeviationBps: 2, prevDay: 1e9, maiden: false, ...o });
const row = (id: string) => ({ id, name: id, symbol: id.toUpperCase(), circulating: { peggedUSD: 1e8 }, circulatingPrevDay: { peggedUSD: 1e8 }, circulatingPrevWeek: { peggedUSD: 1e8 }, circulatingPrevMonth: { peggedUSD: 1e8 }, pegType: "peggedUSD", chains: [], chainCirculating: {} });
const snap = <T,>(data: T) => ({ data, fetchedAtMs: NOW, meta: { updatedAt: NOW / 1000, ageSeconds: 0, status: "fresh" as const } });
const model = (deathDates: string[]) => {
  const m = buildHarbourModel({ stablecoins: snap({ peggedAssets: [row("a")] }), pegSummary: snap({ coins: [] }) } as HarbourPayloads, NOW, { dead: [] });
  m.readings.wrecks = deathDates.map((deathDate, i) => ({ id: `w${i}`, name: `Wreck ${i}`, symbol: `W${i}`, cause: "", family: "spiral" as const, deathDate, peakMcap: null }));
  return m;
};

describe("the Eight Views (Hakkei) of PharosVille", () => {
  it("titles every ranked stop with its own print, and only a ranked stop", () => {
    const stops = rankWatch([
      coin("b", { supply: 2e9, prevDay: 2.4e9 }),
      coin("d", { activeDepeg: true, pegDeviationBps: 310 }),
      coin("f", { supply: 9e7, prevDay: 9e7, maiden: true }),
    ], { fleet: true, peg: true }, { pharos: "PSI 61.0 · Fracture", shoals: "3 boats off peg", station: "Station: Alert; two cones.", anniversary: "W0 died on this day in 2022: anniversary today" });
    expect(stops.map((s) => [s.reason, s.hakkeiTitle])).toEqual([
      ["pharos", "Evening Glow at The Pharos"], ["mover", "Returning Sails at The Red Passage"], ["shoals", "Reefed Canvas on The Shoals"],
      ["depeg", "Distressed Keel on The Reef"], ["station", "Squall Warning at The Storm Mast"], ["launch", "Maiden Sail from The Shipyard"],
      ["anniversary", "Lanterns on Wreck Cove"],
    ]);
    expect(stops.at(-1)).toMatchObject({ kind: "landmark", id: "wreck-cove", name: "Wreck Cove" });
    expect(new Set(Object.values(HAKKEI_TITLE)).size).toBe(Object.keys(HAKKEI_TITLE).length);
    // a quiet harbour prints no view at all
    expect(rankWatch([coin("a")], { fleet: true, peg: true }, {})).toEqual([]);
  });

  it("lights Wreck Cove's lanterns only on a recorded death's anniversary, with current fleet readings", () => {
    expect(anniversaryLine(model(["2022-05-09"]), TODAY)).toBeNull();
    expect(anniversaryLine(model(["2022-11"]), TODAY)).toBeNull(); // a month-only date has no day
    expect(anniversaryLine(model(["2026-11-08"]), TODAY)).toBeNull(); // died today: not yet an anniversary
    expect(anniversaryLine(model(["2022-11-08"]), TODAY)).toBe("W0 died on this day in 2022: anniversary today");
    expect(anniversaryLine(model(["2019-11-08", "2022-11-08"]), TODAY)).toBe("W0 (2019), W1 (2022) died on this day: anniversaries today");

    const lit = model(["2022-11-08"]);
    expect(watchLandmarks(lit, NOW, TODAY).anniversary).toBe("W0 died on this day in 2022: anniversary today");
    expect(modelWatch(lit, NOW, TODAY).filter((s) => s.reason === "anniversary")).toEqual([
      { id: "wreck-cove", kind: "landmark", reason: "anniversary", line: "W0 died on this day in 2022: anniversary today", name: "Wreck Cove", hakkeiTitle: "Lanterns on Wreck Cove" },
    ]);
    expect(modelWatch(model(["2022-05-09"]), NOW, TODAY).some((s) => s.reason === "anniversary")).toBe(false);
    lit.truth.stablecoins.state = "stale";
    expect(modelWatch(lit, NOW, TODAY)).toEqual([]);
  });
});

import { eightViews, HAKKEI_COUNT } from "./watch";

describe("2.1: the Eight Views are always eight", () => {
  it("fills a calm day with the timeless vantages, each with its own print and a sourced line", () => {
    const m = model([]);
    const views = eightViews(m, NOW, TODAY);
    expect(views).toHaveLength(HAKKEI_COUNT);
    expect(new Set(views.map((v) => v.hakkeiTitle)).size).toBe(HAKKEI_COUNT);
    expect(views.every((v) => v.line && v.line.length > 0)).toBe(true);
    expect(views.some((v) => v.kind === "view" && v.id === "atlas")).toBe(true);
  });

  it("prints nothing when the fleet readings are not current", () => {
    const m = model([]);
    m.truth.stablecoins.state = "stale";
    expect(eightViews(m, NOW, TODAY)).toEqual([]);
  });

  it("adds a single DEWS pennant even under a calm aggregate sky", () => {
    const stops = rankWatch([
      coin("hchf", { dews: "WARNING", dewsScore: 75 }), coin("x", { dews: "ALERT", dewsScore: 40 }), coin("y", { dews: "CALM", dewsScore: 2 }),
    ], { fleet: true, peg: true, stress: true }, {});
    const alert = stops.find((s) => s.reason === "alert");
    expect(alert).toMatchObject({ kind: "boat", id: "hchf", hakkeiTitle: "Storm Pennant under a Clear Sky" });
    expect(alert?.line).toMatch(/DEWS Warning 75/);
    expect(rankWatch([coin("hchf", { dews: "WARNING", dewsScore: 75 })], { fleet: true, peg: true }, {}).some((s) => s.reason === "alert")).toBe(false);
  });
});

describe("P3-06 the Eight Views as eight prints (HAKKEI_POSE)", () => {
  const ENV: HakkeiEnv = { minDistance: 95, maxDistance: 1280, bounds: { min: { x: -760, y: -760 }, max: { x: 760, y: 760 } }, aspect: 16 / 9 };
  const BASE: CameraPreset = { target: [12, 4, -30], distance: 300, pitchDeg: 13, yawDeg: 40, fovDeg: 38 };
  const ANCHOR = [0, 10, -20] as const;
  /** The subject's NDC under a rig pose (the eye at target + d·(cos p sin y, sin p, cos p cos y)). */
  const ndc = (p: CameraPreset, at: readonly number[], aspect = ENV.aspect) => {
    const r = Math.PI / 180, cam = new THREE.PerspectiveCamera(p.fovDeg, aspect, 1, 5000), t = new THREE.Vector3(...p.target);
    cam.position.set(Math.cos(p.pitchDeg * r) * Math.sin(p.yawDeg * r), Math.sin(p.pitchDeg * r), Math.cos(p.pitchDeg * r) * Math.cos(p.yawDeg * r)).multiplyScalar(p.distance).add(t);
    cam.lookAt(t); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    return new THREE.Vector3(...at).project(cam);
  };

  it("keys every pose by a live print title; the Arch and the Atlas keep their named views", () => {
    const titles = new Set([...Object.values(HAKKEI_TITLE), ...VANTAGES.map((v) => v.title)]);
    for (const title of Object.keys(HAKKEI_POSE)) expect(titles.has(title), title).toBe(true);
    for (const v of VANTAGES.filter((x) => x.stop.view)) expect(HAKKEI_POSE[v.title]).toBeUndefined();
    expect(HAKKEI_POSE["Evening Glow at The Pharos"]).toMatchObject({ distance: 210, pitchDeg: 9, fovDeg: 36, towardLight: true });
    expect(HAKKEI_POSE["Still Water in Stroll Garden"]).toEqual({ target: [-158, 6, 70], distance: 125, pitchDeg: 18, yawDeg: -12, fovDeg: 40 });
    expect(HAKKEI_POSE["Grand Harbour at Ethereum"]?.pitchDeg).toBe(7);
    expect(HAKKEI_POSE["Night Rain on The Far Ports"]?.fovDeg).toBe(30);
  });

  it("lands an authored pose as written inside the rig's limits, and clamps it to them", () => {
    expect(hakkeiFrame(BASE, ANCHOR, HAKKEI_POSE["Still Water in Stroll Garden"]!, ENV))
      .toMatchObject({ target: [-158, 6, 70], distance: 125, pitchDeg: 18, yawDeg: -12, fovDeg: 40 });
    const tight: HakkeiEnv = { ...ENV, minDistance: 150, maxDistance: 200, bounds: { min: { x: -100, y: 0 }, max: { x: 100, y: 50 } } };
    const p = hakkeiFrame(BASE, ANCHOR, { target: [-158, 6, 70], distance: 125, pitchDeg: -20, fovDeg: 120 }, tight);
    expect(p).toMatchObject({ target: [-100, 6, 50], distance: 150, pitchDeg: 0, fovDeg: 70 });
    expect(hakkeiFrame(BASE, ANCHOR, { distance: 5000 }, ENV).distance).toBe(1280);
    // the store's landingYaw narrows the heading
    expect(hakkeiFrame(BASE, ANCHOR, { yawDeg: 90 }, { ...ENV, yaw: (y) => Math.min(y, Math.PI / 4) }).yawDeg).toBeCloseTo(45, 9);
  });

  it("keeps the subject where the selection fit put it through a turn, a lift-free zoom and a long lens", () => {
    const at = ndc(BASE, ANCHOR);
    // a turn and a zoom are exact; a new lens is a near match (it compresses the subject's depth off the aim)
    for (const [pose, digits] of [[{ yawDeg: -75 }, 6], [{ distance: 180 }, 6], [{ yawDeg: 130, distance: 520 }, 6], [{ fovDeg: 30 }, 3], [{ yawDeg: 130, fovDeg: 44 }, 3]] as const) {
      const p = hakkeiFrame(BASE, ANCHOR, pose, ENV), q = ndc(p, ANCHOR);
      expect(q.x, JSON.stringify(pose)).toBeCloseTo(at.x, digits);
      expect(q.y, JSON.stringify(pose)).toBeCloseTo(at.y, digits);
    }
    // a lens alone keeps the subject's size: the long lens stands back (Night Rain on The Far Ports)
    const far = hakkeiFrame(BASE, ANCHOR, HAKKEI_POSE["Night Rain on The Far Ports"]!, ENV);
    expect(far.distance * Math.tan((far.fovDeg * Math.PI) / 360)).toBeCloseTo(BASE.distance * Math.tan((BASE.fovDeg * Math.PI) / 360), 9);
  });

  it("stands the subject on its third, and turns the lens to the light", () => {
    const centred: CameraPreset = { ...BASE, target: [...ANCHOR] };
    const mast = hakkeiFrame(centred, ANCHOR, HAKKEI_POSE["Clearing Weather at The Storm Mast"]!, ENV);
    expect(ndc(mast, ANCHOR).x).toBeCloseTo(1 / 3, 6);
    expect(ndc(mast, ANCHOR).y).toBeCloseTo(0, 6);
    const left = hakkeiFrame(centred, ANCHOR, { third: -1 }, ENV);
    expect(ndc(left, ANCHOR).x).toBeCloseTo(-1 / 3, 6);
    // the Pharos against the sun-side sky; the anchorage under the moon (uSunDir carries the moon at night)
    for (const light of [{ x: -0.8, z: 0.3 }, { x: 0.2, z: -0.9 }]) {
      const p = hakkeiFrame(centred, ANCHOR, HAKKEI_POSE["Evening Glow at The Pharos"]!, { ...ENV, light });
      const r = (p.yawDeg * Math.PI) / 180, n = Math.hypot(light.x, light.z);
      expect(-Math.sin(r)).toBeCloseTo(light.x / n, 9);
      expect(-Math.cos(r)).toBeCloseTo(light.z / n, 9);
      expect(p.target[1]).toBe(ANCHOR[1] + 9);
    }
    // a sun overhead names no heading: the selection's stays
    expect(hakkeiFrame(centred, ANCHOR, { towardLight: true }, { ...ENV, light: { x: 0.01, z: 0.02 } }).yawDeg).toBeCloseTo(BASE.yawDeg, 9);
  });
});

import { hakkeiPoseFor, LIGHT_FIELD } from "./watch";

describe("P3-06 a print is the place's: hakkeiPoseFor and the painted light", () => {
  it("frames a live condition at a place with that place's print (the Shoals, the Storm Mast); a ship has none", () => {
    const stops = rankWatch([coin("d", { activeDepeg: true, pegDeviationBps: 310 })], { fleet: true, peg: true }, { shoals: "3 boats off peg", station: "Station: Alert; two cones." });
    const by = (reason: string) => stops.find((s) => s.reason === reason)!;
    expect(hakkeiPoseFor(by("shoals"))).toBe(HAKKEI_POSE["Wild Geese over The Shoals"]);
    expect(hakkeiPoseFor(by("station"))).toBe(HAKKEI_POSE["Clearing Weather at The Storm Mast"]);
    expect(hakkeiPoseFor(by("depeg"))).toBeUndefined();
    // its own title first; a named-view vantage keeps its view (no pose)
    expect(hakkeiPoseFor({ id: "pharos", kind: "landmark", hakkeiTitle: HAKKEI_TITLE.pharos })).toBe(HAKKEI_POSE["Evening Glow at The Pharos"]);
    expect(hakkeiPoseFor({ id: "heptastadion-arch", kind: "landmark", hakkeiTitle: "Arch of the Heptastadion" })).toBeUndefined();
    // every place-stop the Eight Views can print, condition or vantage, has its place's pose wherever the place has one
    for (const v of VANTAGES) {
      const pose = HAKKEI_POSE[v.title];
      if (pose && !v.stop.view) expect(hakkeiPoseFor({ id: v.stop.id, kind: v.stop.kind }), v.title).toBe(pose);
    }
  });

  it("turned to the light, keeps the painted disc inside the upper field (pitch against its elevation)", () => {
    const ENV: HakkeiEnv = { minDistance: 95, maxDistance: 1280, bounds: { min: { x: -760, y: -760 }, max: { x: 760, y: 760 } }, aspect: 16 / 10 };
    const BASE: CameraPreset = { target: [0, 0, 0], distance: 300, pitchDeg: 22, yawDeg: 40, fovDeg: 38 };
    const r = Math.PI / 180, dir = (az: number, el: number) => ({ x: Math.sin(az * r) * Math.cos(el * r), y: Math.sin(el * r), z: -Math.cos(az * r) * Math.cos(el * r) });
    // the painted moon at −6.1°, 11° up: the lens looks along its bearing and pitches no lower than it can stay in frame
    const p = hakkeiFrame(BASE, [0, 0, 0], HAKKEI_POSE["Autumn Moon over Reserve Anchorage"]!, { ...ENV, light: dir(-6.1, 11) });
    expect(Math.atan2(-Math.sin(p.yawDeg * r), Math.cos(p.yawDeg * r)) / r).toBeCloseTo(-6.1, 6);
    expect(p.pitchDeg).toBeCloseTo(LIGHT_FIELD * 19 - 11, 9);
    // the disc's NDC height in that frame stays under the top edge
    const cam = new THREE.PerspectiveCamera(p.fovDeg, ENV.aspect, 1, 1e6), t = new THREE.Vector3(...p.target);
    cam.position.set(Math.cos(p.pitchDeg * r) * Math.sin(p.yawDeg * r), Math.sin(p.pitchDeg * r), Math.cos(p.pitchDeg * r) * Math.cos(p.yawDeg * r)).multiplyScalar(p.distance).add(t);
    cam.lookAt(t); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    const m = dir(-6.1, 11), disc = new THREE.Vector3(m.x, m.y, m.z).multiplyScalar(1e5).add(cam.position).project(cam);
    expect(Math.abs(disc.x)).toBeLessThan(0.02);
    expect(disc.y).toBeGreaterThan(0.5);
    expect(disc.y).toBeLessThan(0.85);
    // a low disc keeps the authored pitch; one too high to frame, or below the horizon, leaves it alone
    expect(hakkeiFrame(BASE, [0, 0, 0], { towardLight: true, pitchDeg: 9 }, { ...ENV, light: dir(30, 3) }).pitchDeg).toBe(9);
    expect(hakkeiFrame(BASE, [0, 0, 0], { towardLight: true }, { ...ENV, light: dir(30, 60) }).pitchDeg).toBe(22);
    expect(hakkeiFrame(BASE, [0, 0, 0], { towardLight: true }, { ...ENV, light: dir(30, -8) }).pitchDeg).toBe(22);
    // no towardLight: the light never touches the pitch
    expect(hakkeiFrame(BASE, [0, 0, 0], {}, { ...ENV, light: dir(-6.1, 11) }).pitchDeg).toBe(22);
  });
});
