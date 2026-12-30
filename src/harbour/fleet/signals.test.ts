import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { Bunting, LAUNCH_DRESS_MS } from "./bunting";
import { MastSignals, MIN_PX, mastSignalSize, signalParts } from "./storm-cones-mast";
import type { StormFlag } from "../model/types";
import { shapeData } from "../readings/storm-cones";

const mat = new THREE.MeshBasicMaterial();
const flag = (id: string, shape: StormFlag["shape"]): StormFlag => ({ id, symbol: id, band: "ALERT", score: 80, shape });

describe("DA-04 masthead storm signals", () => {
  it("speaks the station's vocabulary: cone Alert, drum Warning, cone over drum Danger", () => {
    expect(signalParts("cone")).toEqual(["cone"]);
    expect(signalParts("drum")).toEqual(["drum"]);
    expect(signalParts("cone+drum")).toEqual(["cone", "drum"]);
  });

  it("sizes the shape to the hull, within readable bounds", () => {
    expect(mastSignalSize(5)).toBeGreaterThanOrEqual(0.9);
    expect(mastSignalSize(32)).toBeLessThanOrEqual(2.8);
  });

  it("never drops below MIN_PX on screen far away, within a share of the hull", () => {
    expect(mastSignalSize(20, 100)).toBeCloseTo(mastSignalSize(20), 5);          // near: the hull's own size
    expect(mastSignalSize(20, 2) * 2).toBeCloseTo(MIN_PX, 5);                   // far: MIN_PX px tall
    expect(mastSignalSize(6, 0.5)).toBeLessThanOrEqual(6 * 0.45 + 1e-9);         // never taller than 0.45 × LOA
  });

  it("is simply there on the first reading, hoists later ones, strikes cleared ones", () => {
    const s = new MastSignals(mat);
    s.sync([flag("a", "cone")], 0.016, false);
    expect(s.lift("a", 20)).toBeGreaterThan(0);
    s.sync([flag("a", "cone"), flag("b", "drum")], 0.016, false);
    expect(s.lift("b", 20)).toBeLessThan(s.lift("a", 20));
    for (let i = 0; i < 300; i++) s.sync([flag("b", "drum")], 0.016, false);
    expect(s.lift("a", 20)).toBe(0);
    expect(s.lift("b", 20)).toBeGreaterThan(0);
  });

  it("reduced motion: at once", () => {
    const s = new MastSignals(mat);
    s.sync([], 0.016, true);
    s.sync([flag("a", "cone+drum")], 0.016, true);
    expect(s.lift("a", 20)).toBeCloseTo(mastSignalSize(20) * 1.12 * 2, 5);
  });

  it.each([false, true])("replaces five occupied slots and keeps the latest five through rapid updates (reduced=%s)", (reduced) => {
    const s = new MastSignals(mat);
    const sync = (ids: string, dt = 0.1) => s.sync([...ids].map((id) => flag(id, "cone")), dt, reduced);
    sync("abcde");
    sync("fghij");
    for (const id of "abcde") expect(s.lift(id, 20)).toBe(0);
    for (const id of "fghij") expect(s.lift(id, 20)).toBeGreaterThan(0);
    sync("fghij", 1);
    sync("fg");
    sync("khifg");
    if (!reduced) expect(s.lift("h", 20)).toBeGreaterThan(s.lift("k", 20)); // resumes mid-lowering
    sync("akjgfz");
    for (let i = 0; i < 4; i++) sync("akjgfz", 1);
    for (const id of "akjgf") expect(s.lift(id, 20)).toBeCloseTo(mastSignalSize(20) * 1.12);
    for (const id of "bcdehiz") expect(s.lift(id, 20)).toBe(0);
    s.dispose();
  });

  it.each([false, true])("changes severity in place without ghosts or a new hoist (reduced=%s)", (reduced) => {
    const s = new MastSignals(mat), mast = new THREE.Vector3(0, 10, 0), pose = new THREE.Matrix4();
    const others = [..."bcde"].map((id) => flag(id, "cone"));
    for (const shape of ["cone", "drum", "cone+drum", "cone", "drum", "cone+drum"] as const) {
      s.sync([flag("a", shape), ...others], 0.05, reduced);
      s.hull("a", pose, mast, 1, 20);
      s.end();
      expect(s.lift("a", 20)).toBeCloseTo(mastSignalSize(20) * 1.12 * signalParts(shape).length);
      // Only this hull was posed. A stale cone beside a drum would have the same lift as a drum alone.
      const positions = s.mesh.geometry.getAttribute("position");
      let live = 0;
      for (let i = 0; i < positions.count; i++) if (positions.getY(i) > 0) live++;
      const expected = signalParts(shape).reduce((n, part) => n + shapeData(part).pos.length / 3, 0);
      expect(live).toBe(expected);
    }
    s.dispose();
  });
});

describe("DA-07 bunting", () => {
  it("dresses maidens and a launch until her first berth or the time limit", () => {
    const b = new Bunting(mat);
    b.sync(["m"], 0, 0.016, false, new THREE.Vector3());
    expect(b.isDressed("m")).toBe(true);
    b.launch("x", 1000);
    b.sync(["m"], 1000, 0.016, false, new THREE.Vector3());
    expect(b.isDressed("x")).toBe(true);
    b.berthed("x");
    b.sync(["m"], 2000, 0.016, false, new THREE.Vector3());
    expect(b.isDressed("x")).toBe(false);
    b.launch("y", 0);
    b.sync(["m"], LAUNCH_DRESS_MS + 1, 0.016, false, new THREE.Vector3());
    expect(b.isDressed("y")).toBe(false);
    expect(b.isDressed("m")).toBe(true);
  });
});

it("cancels active launch dressing under reduction while keeping the analytical maiden marks", () => {
  const b = new Bunting(mat), camera = new THREE.Vector3();
  b.launch("launch", 0); b.sync(["maiden"], 100, 0.1, false, camera);
  expect(b.isDressed("launch")).toBe(true);
  b.sync(["maiden"], 200, 0.1, true, camera);
  expect(b.isDressed("launch")).toBe(false); expect(b.isDressed("maiden")).toBe(true);
  b.sync(["maiden"], 300, 0.1, false, camera);
  expect(b.isDressed("launch")).toBe(false);
  b.dispose();
});

it("keeps signal normals unit length on a nonuniformly trimmed hull", () => {
  const signals = new MastSignals(mat);
  signals.sync([flag("a", "cone")], 0, true);
  expect(signals.hull("a", new THREE.Matrix4().makeScale(2, 1.92, 1.9), new THREE.Vector3(), 2, 18)).toBe(true);
  const normals = signals.mesh.geometry.getAttribute("normal"), n = new THREE.Vector3();
  for (let i = 0; i < shapeData("cone").pos.length / 3; i++) {
    expect(n.fromBufferAttribute(normals, i).length()).toBeCloseTo(1, 5);
  }
  signals.dispose();
});
