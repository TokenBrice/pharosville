import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layout from "../data/layout.json";
import { CameraRig, type CameraPreset } from "../engine/camera-rig";
import type { EngineContext } from "../engine/types";
import { SkyCameraFrame } from "../sky/camera-frame";
import { archipelagoOutline, ATLAS_FILL, ATLAS_PITCH_DEG, compositionGuide, kakemonoStack, fitPresetToAspect, footPoints, heroPoints, waterlineRail } from "./framing";
import { toCameraPreset } from "./layout-system";
import type { HarbourLayout, Vec3 } from "./types";

/** The live layout.json (`version: 3`: the woodblock archipelago, framed by fitArchipelago). */
const L = layout as unknown as HarbourLayout;
const heart = toCameraPreset(L.camera.presets.heart);
const hero = heroPoints(L);
const foot = footPoints(L);

/** NDC bounds of `pts` from preset `p` (the same placement as the camera rig). */
function ndc(p: CameraPreset, aspect: number, pts: readonly Vec3[]) {
  const camera = new THREE.PerspectiveCamera(p.fovDeg, aspect, 1, 20000);
  new CameraRig(camera).applyPreset(p, true);
  camera.updateMatrixWorld(true);
  let x = 0, y = 0;
  for (const q of pts) { const s = new THREE.Vector3(...q).project(camera); x = Math.max(x, Math.abs(s.x)); y = Math.max(y, Math.abs(s.y)); }
  return { x, y };
}

describe("aspect-aware framing (the Shoals stay in frame)", () => {
  it("finds the hero composition in the layout", () => {
    expect(hero.length).toBeGreaterThanOrEqual(6);
    expect("archipelago" in hero).toBe(true);
    expect(foot.length).toBeGreaterThan(40);
  });

  it("leaves a preset alone without the hero composition or a real aspect", () => {
    expect(fitPresetToAspect(heart, 1, [[0, 0, 0], [10, 0, 10]])).toBe(heart);
    for (const aspect of [0, -1, NaN]) expect(fitPresetToAspect(heart, aspect, hero)).toBe(heart);
  });

  it("holds the centre of the Shoals inside both minimum layouts and tall windows", () => {
    const shoals = L.landmarks.find(l => l.id === "shoals")!;
    for (const a of [720 / 600, 600 / 720, 780 / 1200]) {
      const fit = fitPresetToAspect(heart, a, hero, foot);
      const reef = ndc(fit, a, [shoals.position]);
      expect(reef.x).toBeLessThan(0.9);
      expect(reef.y).toBeLessThan(0.9);
    }
  });
});

describe("E02: the card's painted ridges are the only far land", () => {
  const land: Array<[number, number]> = [...L.island.coast, ...L.island.breakwater, ...L.island.mole, ...(L.island.islets ?? []).flat()];
  const { min, max } = L.camera.panClamp;
  it.each([0.75, 1, 1.2, 1.4, 1.6, 2, 2.4])("stands beyond every land point in view at aspect %s: landing, max zoom and pan extremes", (aspect) => {
    const camera = new THREE.PerspectiveCamera(heart.fovDeg, aspect, 1, 20000);
    const rig = new CameraRig(camera), frame = new SkyCameraFrame();
    const ctx = { camera, rig, uniforms: { uResolution: { value: new THREE.Vector2(1000 * aspect, 1000) } }, services: new Map([["layout", L]]) } as unknown as EngineContext;
    const landing = fitPresetToAspect(heart, aspect, hero, foot);
    const far = Math.max(L.camera.maxDistance ?? 0, landing.distance * 1.15);
    const pans = [[min[0], min[1]], [min[0], max[1]], [max[0], min[1]], [max[0], max[1]]];
    const views: CameraPreset[] = [landing, { ...landing, distance: far }, ...pans.map(([x, z]) => ({ ...heart, target: [x, heart.target[1], z] as Vec3, distance: far }))];
    let seen = 0;
    for (const view of views) {
      rig.applyPreset(view, true);
      camera.updateMatrixWorld(true);
      frame.update(ctx);
      const R = frame.geometry.R, fwd = camera.getWorldDirection(new THREE.Vector3()), fl = Math.hypot(fwd.x, fwd.z);
      for (const [x, z] of land) {
        const s = new THREE.Vector3(x, 0, z).project(camera);
        if (Math.abs(s.x) > 1 || Math.abs(s.y) > 1 || s.z > 1) continue;
        seen++;
        expect(((x - camera.position.x) * fwd.x + (z - camera.position.z) * fwd.z) / fl).toBeLessThan(R);
      }
      // the ridges sit on screen, in the frame's upper part
      const horizon = new THREE.Vector3(camera.position.x + (fwd.x / fl) * R, 0, camera.position.z + (fwd.z / fl) * R).project(camera);
      // the band is in frame; on v3 the dome paints it (the legacy card is retired)
      expect(frame.geometry.bandInFrame).toBe(true);
      expect(horizon.y).toBeGreaterThan(0.5);
      expect(horizon.y).toBeLessThan(1);
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe("v3 passage safe frame", () => {
  const passage: CameraPreset = { target: [-8,16,-50], pitchDeg: 15, yawDeg: 0, distance: 410, fovDeg: 37 };
  const archipelago: HarbourLayout = {
    ...L, version: 3, landmarks: [], seaLevel: 0,
    camera: { ...L.camera, minDistance: 95, maxDistance: 1280, altitudeKnots: [
      { distance: 410, pitchDeg: 15, fovDeg: 37 }, { distance: 1280, pitchDeg: 58, fovDeg: 44 },
    ] },
  };
  it.each([[720,600,15,"byobu"], [600,720,21,"kakemono"]] as const)("fits every signal at %i x %i", (w,h,pitch,mode) => {
    const aspect = w/h;
    const points = heroPoints(archipelago);
    const p = fitPresetToAspect(passage, aspect, points);
    expect(compositionGuide(aspect).mode).toBe(mode);
    expect(p.pitchDeg).toBe(pitch);
    const b = ndc(p, aspect, points);
    expect(b.x).toBeLessThanOrEqual(0.800001);
    expect(b.y).toBeLessThanOrEqual(0.760001);
    expect(p.distance).toBeGreaterThan(410);
    const r = new CameraRig(new THREE.PerspectiveCamera(37, aspect));
    r.applyPreset(p, true);
    if (mode === "kakemono") {
      const guide = compositionGuide(aspect);
      expect(guide.horizon).toBe(0.22);
      expect(guide.waterStart).toBe(0.4);
      const stack = kakemonoStack(r.camera, points[1])!;
      expect(stack.disc.x).toBe(stack.lamp.x);
      expect(stack.twinPeak.x).toBe(stack.lamp.x);
      expect(stack.disc.y).toBeLessThan(stack.twinPeak.y);
      expect(stack.twinPeak.y).toBeLessThan(stack.horizon);
      expect(stack.lamp.y).toBeGreaterThan(guide.horizon);
    }
    r.zoom(1.001, 6, true);
    expect(THREE.MathUtils.radToDeg(r.pitch)).toBeCloseTo(pitch, 1);
    expect(r.atlasMix).toBe(0);
  });
});

describe("the Floating Atlas (v3)", () => {
  const atlas = toCameraPreset(L.camera.presets.atlas);
  const outline = archipelagoOutline(L);
  const ndcOf = (p: CameraPreset, aspect: number) => {
    const cam = new THREE.PerspectiveCamera(p.fovDeg, aspect, 1, 20000);
    const yaw = THREE.MathUtils.degToRad(p.yawDeg), pitch = THREE.MathUtils.degToRad(p.pitchDeg);
    const t = new THREE.Vector3(...p.target);
    cam.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(p.distance).add(t);
    cam.lookAt(t); cam.updateMatrixWorld(true);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of outline) { const v = new THREE.Vector3(...q).project(cam); x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
    return { x0, x1, y0, y1 };
  };

  it("bounds every island", () => {
    expect(outline.length).toBeGreaterThan(100);
    expect(L.islands!.every((i) => outline.some(([x, , z]) => x >= i.bounds.min[0] && x <= i.bounds.max[0] && z >= i.bounds.min[2] && z <= i.bounds.max[2]))).toBe(true);
  });

  it.each([[1600, 1000], [1280, 720], [720, 600], [600, 720]])("centres all islands to %i × %i, filling 85 % with no horizon", (w, h) => {
    const aspect = w / h;
    const p = fitPresetToAspect(atlas, aspect, hero, foot);
    expect(p.pitchDeg).toBeGreaterThanOrEqual(ATLAS_PITCH_DEG);
    expect(p.yawDeg).toBe(0);
    // the horizon is above the frame's top edge
    expect(p.pitchDeg - p.fovDeg / 2).toBeGreaterThan(20);
    const b = ndcOf(p, aspect);
    expect(Math.max(-b.x0, b.x1, -b.y0, b.y1)).toBeLessThanOrEqual(ATLAS_FILL + 0.01);
    expect(Math.max(-b.x0, b.x1, -b.y0, b.y1)).toBeGreaterThan(ATLAS_FILL - 0.02);
    expect(Math.abs(b.x0 + b.x1)).toBeLessThan(0.02);
    expect(Math.abs(b.y0 + b.y1)).toBeLessThan(0.02);
    // the fitted target sits near the islands' middle: the 360° ring (Wave 2: Wreck Cove's headland in the west, BSC
    // pulled in from the east) balances it to ~20-50 m east of the authored (0, 0, 15)
    expect(p.target[0]).toBeGreaterThan(10);
    expect(p.target[0]).toBeLessThan(160);
    expect(Math.abs(p.target[2])).toBeLessThan(120);
    expect(p.composition?.semanticDistance).toBe(atlas.distance);
  });

  it.each([[600, 2160], [600, 2560]])("still fits every island in a tall, narrow %i × %i window", (w, h) => {
    const b = ndcOf(fitPresetToAspect(atlas, w / h, hero, foot), w / h);
    expect(Math.max(-b.x0, b.x1, -b.y0, b.y1)).toBeLessThanOrEqual(ATLAS_FILL + 0.01);
    expect(Math.max(-b.x0, b.x1, -b.y0, b.y1)).toBeGreaterThan(ATLAS_FILL - 0.02);
  });

  it.each([[1600, 1000], [1280, 720], [720, 600], [600, 720]])("keeps Tron, Base and Arbitrum clear of the suyari scroll margins at %i × %i", (w, h) => {
    expect(ATLAS_FILL).toBeGreaterThanOrEqual(0.84);
    expect(ATLAS_FILL).toBeLessThanOrEqual(0.86);
    const aspect = w / h, p = fitPresetToAspect(atlas, aspect, hero, foot);
    const cam = new THREE.PerspectiveCamera(p.fovDeg, aspect, 1, 20000);
    const yaw = THREE.MathUtils.degToRad(p.yawDeg), pitch = THREE.MathUtils.degToRad(p.pitchDeg), t = new THREE.Vector3(...p.target);
    cam.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(p.distance).add(t);
    cam.lookAt(t); cam.updateMatrixWorld(true);
    for (const chain of ["Tron", "Base", "Arbitrum"]) {
      const isl = L.islands!.find((i) => i.chain === chain)!;
      for (const poly of isl.land) for (const [x, z] of poly.outer) {
        const v = new THREE.Vector3(x, L.seaLevel, z).project(cam);
        // the scroll margins are the outer ~10 % of the frame's height
        expect(Math.abs(v.y)).toBeLessThanOrEqual(0.87);
        expect(Math.abs(v.x)).toBeLessThanOrEqual(0.87);
      }
    }
  });

  it("lands the rig on the fitted Atlas with its pitch as a soft tilt over the curve, so zooming in eases it out", () => {
    const p = fitPresetToAspect(atlas, 1.6, hero, foot);
    const r = new CameraRig(new THREE.PerspectiveCamera(44, 1.6));
    r.applyPreset(p, true);
    expect(r.tiltDeg).toBeCloseTo(p.pitchDeg - 58);
    expect(r.pendingDistance).toBe(p.distance);
    const before = r.pendingPitch;
    r.zoom(0.8);
    expect(Math.abs(r.pendingPitch - before)).toBeLessThanOrEqual(THREE.MathUtils.degToRad(3) + 1e-9);
  });
});

describe("the Waterline rail (v3)", () => {
  it("starts at the Waterline eye with its look and lens, and runs low under the Heptastadion's central arch", () => {
    const rail = waterlineRail(L)!;
    const w = L.camera.presets.waterline;
    expect(rail).not.toBeNull();
    const r = new CameraRig(new THREE.PerspectiveCamera(58, 1.6));
    r.applyPreset(fitPresetToAspect(toCameraPreset(w), 1.6, hero, foot), true);
    expect(new THREE.Vector3(...rail.points[0]).distanceTo(r.camera.position)).toBeLessThan(1e-6);
    expect(rail.fovDeg).toBe(w.fovDeg);
    expect(rail.lookPitchDeg).toBe(w.pitchDeg);
    const bridge = L.bridges!.find((b) => b.id === "bridge-heptastadion")!;
    const soffit = Math.min(...bridge.spans[0].underside.map(([, y]) => y));
    for (const [, y] of rail.points) expect(y).toBeLessThan(soffit - 10);
    // entering the rail from the Waterline pose changes nothing on screen
    const eye = r.camera.position.clone();
    r.enterWaterlineRail(rail, { reducedMotion: true });
    expect(r.camera.position.distanceTo(eye)).toBeLessThan(1e-6);
    expect(THREE.MathUtils.radToDeg(r.pitch)).toBeCloseTo(w.pitchDeg);
    expect(THREE.MathUtils.radToDeg(r.yaw)).toBeCloseTo(w.yawDeg);
  });

  it("is absent without a waterline preset or a bridge", () => {
    expect(waterlineRail({ ...L, bridges: [] })).toBeNull();
  });
});
