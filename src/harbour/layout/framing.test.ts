import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layout from "../data/layout.json";
import { CameraRig, type CameraPreset } from "../engine/camera-rig";
import type { EngineContext } from "../engine/types";
import { SkyCameraFrame } from "../sky/camera-frame";
import { archipelagoOutline, ATLAS_FILL, ATLAS_PITCH_DEG, compositionGuide, kakemonoStack, FIT_BELOW_ASPECT, fitPresetToAspect, footLevel, footPoints, heroPoints, waterlineRail } from "./framing";
import { toCameraPreset } from "./layout-system";
import type { HarbourLayout, Vec3 } from "./types";

/** The live layout.json (`version: 3`: the woodblock archipelago, framed by fitArchipelago). */
const L = layout as unknown as HarbourLayout;
const heart = toCameraPreset(L.camera.presets.heart);
const hero = heroPoints(L);
const foot = footPoints(L);

/**
 * Minimal self-contained v2 horseshoe fixture (the last `version: 2` layout.json, 05a856e5): its camera presets,
 * the hero landmarks, the Mint, every 8th coast vertex and the harbour basins. The live layout.json is
 * `version: 3`, which routes heroPoints/fitPresetToAspect into fitArchipelago; these keep the legacy
 * FIT_BELOW_ASPECT + D12 foot path under test.
 */
const V2 = {
  version: 2,
  seaLevel: 0,
  camera: { presets: {
    heart: { target: [-110.31, 20, -98.99], distance: 650, fovDeg: 25, pitchDeg: 26, yawDeg: 45 },
    overview: { target: [-39.6, 0, -33.94], distance: 1000, fovDeg: 25, pitchDeg: 30, yawDeg: 45 },
  } },
  landmarks: [
    { id: "pharos", position: [-257.39, 6, -107.48] }, { id: "breakwater", position: [-137.89, 3, -153.44] },
    { id: "customs-house", position: [-57.63, 8, -199.05] }, { id: "shoals", position: [-356.38, 0, -65.05] },
  ],
  civic: [{ kind: "mint", position: [0.9, 2.4, -219.61] }],
  island: { coast: [
    [-152.3,-87.5],[-166.9,-95.1],[-195.3,-76.5],[-220.9,-51],[-249.9,-29.5],[-263.3,-26.8],[-264.5,-14.4],[-273.2,62.2],[-260.2,141.5],[-226.5,144.9],[-191.2,163.1],[-175.3,202.8],
    [-177.8,249.9],[-189.8,281.4],[-177.1,299.7],[-148.4,276.4],[-141.1,281.5],[-135.3,279.5],[-131,270.8],[-124.2,258],[-116.4,247.8],[-98.4,247.2],[-80.4,248.6],[-73.1,259.1],
    [-67.8,272.7],[-63.4,281.8],[-57.2,286.4],[-50.1,280.4],[-18.4,269.8],[-13.9,278.2],[-7.9,269.9],[-7.9,269.9],[-11,255.5],[-14.1,241.1],[-13.2,233.4],[17.1,210.5],
    [24.6,210.1],[37.4,219.4],[51.4,226],[56.2,227.2],[61.2,221.8],[64.6,212],[78.3,222.4],[86.2,220],[83.9,213.6],[78.8,199.8],[73.8,185.9],[73.5,178.2],
    [104.7,147.1],[112.4,147.3],[126.2,152.4],[140.1,157.4],[140.1,157.4],[149.3,151.9],[149.8,141.8],[158.1,147.4],[163,137.1],[163,137.1],[157.4,123.4],[151.8,109.8],
    [151.2,102.1],[189.2,61],[196.9,60.9],[211,65.4],[225,69.9],[225,69.9],[233.5,63.8],[222,57.7],[223,59.5],[229.8,54.8],[226.1,47.1],[219,34.2],
    [212,21.2],[210.1,12],[246.2,-32.1],[255.6,-32.1],[269.7,-27.7],[283.8,-23.4],[290.9,-23.8],[296,-28.4],[266.1,-28.8],[260.2,-58.3],[264.3,-65.5],[261,-70],
    [253.7,-73.6],[243.9,-80.5],[234.9,-87.9],[233.4,-97.8],[233.9,-107.8],[242.4,-115.8],[251.7,-123.2],[258.9,-127.4],[262,-133.3],[256.1,-141.2],[220.6,-166.8],[191.1,-202.9],
    [117.1,-230.9],[39.3,-253.8],[-8.4,-248.7],[-82.8,-221.7],[-126.6,-174.4],[-133.4,-142.9],[-121.6,-124.5],[-90.5,-107.5],[-53.9,-95.2],[-26.4,-86.6],[-31.1,-90.5],[-34.8,-96],
    [-38.4,-101.5],[-42.1,-107],[-45.8,-112.5],[-46.8,-115.4],[-46.7,-124.6],[-46.5,-133.8],[-46.4,-143],[-46.2,-152.2],[-43.2,-157.7],[-39.4,-163.1],[-35.5,-168.5],[-31.6,-173.9],
    [-26.3,-179.4],[-20.2,-182],[-14.1,-184.7],[-8.1,-187.3],[-2,-190],[1,-190.4],[10,-188.7],[19.1,-186.9],[28.1,-185.1],[37.1,-183.4],[39.7,-181.8],[44.3,-177.1],
    [49,-172.3],[53.6,-167.6],[58.2,-162.8],[62.6,-153.7],[82.7,-153.4],[127.3,-135.8],[159.8,-106.1],[182.4,-69.3],[184.8,-27.3],[176.4,-10],[167.3,6.6],[157.4,22.5],
    [146.9,37.8],[135.7,52.3],[123.9,66.2],[111.4,79.5],[98.3,92.2],[84.6,104.2],[70.2,115.5],[55.1,126.2],[39.4,136.3],[23.1,145.7],[5.9,154.3],[-8.4,159.2],
    [-29.7,142.8],[-59.4,116],[-88.4,91.2],[-137.9,33.2],[-167.6,-24.8],[-161.1,-48.2],[-148.1,-57.8],
  ] },
  seaZones: [
    { kind: "harbour", polygon: [[-166.9,-93.3],[-166.9,-84.8],[-170.4,-38.9],[-167.6,-24.8],[-156.3,3.5],[-137.9,33.2],[-114.5,63.6],[-88.4,91.2],[-64.3,112.4],[-165.5,21.2],[-141.4,84.8],[-84.8,121.6],[-62.2,118.8],[-12.8,162.6],[14.6,150.1],[39.4,136.3],[62.8,121],[84.6,104.2],[104.9,85.9],[123.9,66.2],[141.4,45.1],[157.4,22.5],[171.9,-1.6],[184.8,-27.3],[187,-45],[181,-82],[161.2,-110.3],[107.5,-149.9],[62.6,-153.7],[53.6,-167.6],[44.3,-177.1],[37.1,-183.4],[19.1,-186.9],[1,-190.4],[-8.1,-187.3],[-20.2,-182],[-31.6,-173.9],[-39.4,-163.1],[-46.2,-152.2],[-46.5,-133.8],[-46.8,-115.4],[-42.1,-107],[-34.8,-96],[-26.4,-86.6],[-38.2,-91.9],[-90.5,-107.5],[-121.6,-124.5],[-135.8,-135.8]] },
    { kind: "harbour", polygon: [[38.6,-257.8],[193.7,-204.6],[219.6,-261.2],[54.4,-322.2]] },
    { kind: "harbour", polygon: [[-143.1,282.2],[-152.3,339.7],[-48.4,341.9],[-55.1,284.1],[-78.4,247.6],[-118.3,246.8]] },
    { kind: "harbour", polygon: [[-11.9,280],[23.3,340],[109.5,274.9],[61.5,224.6],[19.5,208.7],[-15.6,235.2]] },
    { kind: "harbour", polygon: [[81.3,224.2],[129.8,283.9],[210.4,203.3],[150.6,154.9],[106.8,145],[71.4,180.3]] },
    { kind: "harbour", polygon: [[160.8,147.7],[215.7,209.2],[301.1,116.6],[235.5,66.9],[191.3,58.8],[149.2,104.3]] },
    { kind: "harbour", polygon: [[225.5,59.5],[278.5,113.2],[358.9,14.9],[295.8,-26.4],[248.1,-34.5],[208.2,14.3]] },
    { kind: "harbour", polygon: [[265.2,-63.3],[333.7,-58.7],[329.3,-146.6],[261.6,-135.2],[232.8,-109.8],[234,-85.8]] },
  ],
} as unknown as HarbourLayout;

const heart2 = toCameraPreset(V2.camera.presets.heart);
const overview2 = toCameraPreset(V2.camera.presets.overview);
const hero2 = heroPoints(V2);
const foot2 = footPoints(V2);

/** NDC bounds of `pts` from preset `p` (the same placement as the camera rig). */
function ndc(p: CameraPreset, aspect: number, pts: readonly Vec3[]) {
  const camera = new THREE.PerspectiveCamera(p.fovDeg, aspect, 1, 20000);
  new CameraRig(camera).applyPreset(p, true);
  camera.updateMatrixWorld(true);
  let x = 0, y = 0;
  for (const q of pts) { const s = new THREE.Vector3(...q).project(camera); x = Math.max(x, Math.abs(s.x)); y = Math.max(y, Math.abs(s.y)); }
  return { x, y };
}

describe("aspect-aware framing (live v3: the Shoals stay in frame)", () => {
  it("finds the hero composition in the layout", () => {
    expect(hero.length).toBeGreaterThanOrEqual(6);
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

describe("legacy v2 aspect-aware framing (FIT_BELOW_ASPECT)", () => {
  it("finds the v2 hero composition and foot in the fixture", () => {
    expect(hero2.length).toBeGreaterThanOrEqual(6);
    expect(foot2.length).toBeGreaterThan(40);
  });

  it("routes the v2 fixture through the legacy fit, the live v3 layout through the archipelago fit", () => {
    expect(V2.version).toBe(2);
    expect(L.version).toBe(3);
    expect("archipelago" in hero2).toBe(false);
    expect("archipelago" in hero).toBe(true);
  });

  it("leaves the 16:10 framing (and anything at or above the threshold) untouched", () => {
    expect(fitPresetToAspect(heart2, 1.6, hero2)).toBe(heart2);
    expect(fitPresetToAspect(heart2, FIT_BELOW_ASPECT, hero2)).toBe(heart2);
  });

  it("is continuous at the threshold and backs off further the narrower the screen", () => {
    const edge = fitPresetToAspect(heart2, FIT_BELOW_ASPECT - 1e-4, hero2);
    expect(edge.distance).toBeCloseTo(heart2.distance, -1);
    const fold = fitPresetToAspect(heart2, 832 / 680, hero2);
    const portrait = fitPresetToAspect(heart2, 744 / 1133, hero2);
    expect(fold.distance).toBeGreaterThanOrEqual(heart2.distance);
    expect(fold.target).not.toEqual(heart2.target); // the hero is drawn toward the centre
    expect(portrait.distance).toBeGreaterThan(fold.distance * 1.3);
    expect(portrait.distance).toBeLessThan(heart2.distance * 3);
    // pitch, yaw and lens are the preset's own
    expect([portrait.pitchDeg, portrait.yawDeg, portrait.fovDeg]).toEqual([heart2.pitchDeg, heart2.yawDeg, heart2.fovDeg]);
  });
});

describe("legacy v2 D12 portrait composition: the island holds the frame's foot", () => {
  const squarer = [0.6, 744 / 1133, 834 / 1112, 0.83, 0.9, 1, 1.1, 1.2, 1.3, FIT_BELOW_ASPECT - 1e-4];

  it("keeps the landing (heart) fit: its harbours already reach the bottom edge, or the hero's margin binds", () => {
    for (const a of squarer) {
      const fit = fitPresetToAspect(heart2, a, hero2, foot2);
      expect(fit).toEqual(fitPresetToAspect(heart2, a, hero2));
      if (a >= 744 / 1133) expect(footLevel(fit, a, foot2)).toBeLessThanOrEqual(-1);
      else expect(ndc(fit, a, hero2).x).toBeGreaterThan(0.69);
    }
  });

  it("brings a squarer overview in until the foot is held, never past the hero's margin or the preset's lens", () => {
    for (const a of squarer) {
      const heroOnly = fitPresetToAspect(overview2, a, hero2), fit = fitPresetToAspect(overview2, a, hero2, foot2);
      expect(fit.distance).toBeLessThanOrEqual(heroOnly.distance);
      const b = ndc(fit, a, hero2);
      expect(b.x).toBeLessThanOrEqual(0.7 + 2e-3);
      expect(b.y).toBeLessThanOrEqual(0.9 + 2e-3);
      // either the foot is held, or the hero already stands at its margin and nothing nearer is allowed
      if (footLevel(fit, a, foot2) > -1 + 2e-3) expect(b.x).toBeGreaterThan(0.69);
      expect([fit.pitchDeg, fit.yawDeg, fit.fovDeg]).toEqual([overview2.pitchDeg, overview2.yawDeg, overview2.fovDeg]);
    }
    // tablet portrait: no longer an island floating over a third of empty sea
    const tablet = 834 / 1112;
    expect(footLevel(fitPresetToAspect(overview2, tablet, hero2), tablet, foot2)).toBeGreaterThan(-0.7);
    expect(fitPresetToAspect(overview2, tablet, hero2, foot2).distance).toBeLessThan(fitPresetToAspect(overview2, tablet, hero2).distance * 0.8);
  });

  it("is continuous across aspect, at the 1.4 threshold and untouched at or above it", () => {
    for (const base of [heart2, overview2]) {
      expect(fitPresetToAspect(base, FIT_BELOW_ASPECT, hero2, foot2)).toBe(base);
      expect(fitPresetToAspect(base, 2.4, hero2, foot2)).toBe(base);
      expect(fitPresetToAspect(base, FIT_BELOW_ASPECT - 1e-4, hero2, foot2).distance).toBeCloseTo(base.distance, -1);
      let prev = fitPresetToAspect(base, 0.6, hero2, foot2);
      for (let a = 0.6025; a < FIT_BELOW_ASPECT; a += 0.0025) {
        const next = fitPresetToAspect(base, a, hero2, foot2);
        expect(Math.abs(next.distance - prev.distance)).toBeLessThan(12);
        expect(Math.hypot(next.target[0] - prev.target[0], next.target[2] - prev.target[2])).toBeLessThan(12);
        prev = next;
      }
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
