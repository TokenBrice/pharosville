// @vitest-environment jsdom
import type { Services } from "../engine/services";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { EngineContext, FrameState } from "../engine/types";
import type { ReadingsService } from "../readings/readings-system";
import type { SprayService } from "../ocean/spray-system";
import { PH_DOCKED, PH_SAILING } from "../sim/sim";
import { FleetSystem } from "./fleet-system";
import { MastSignals } from "./storm-cones-mast";
import { fleetShadowFrustum, rigRadius } from "./visibility";
import { castFadeUniforms, FADE_FROM } from "../world/shadow-casters";

const frame: FrameState = { delta: 1 / 60, elapsed: 2, nowMs: 0 };

function fixture(shadows: boolean) {
  const system = new FleetSystem();
  const mesh = { castShadow: false, setVisibleAt: vi.fn(), setGeometryIdAt: vi.fn(), setMatrixAt: vi.fn<(inst: number, matrix: THREE.Matrix4) => void>() };
  const camera = new THREE.PerspectiveCamera(45, 1.5, 1, 2000000);
  camera.position.set(0, 50, 100); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  const sun = { key: new THREE.DirectionalLight() };
  sun.key.position.set(1000000, 100, 0); sun.key.target.position.set(1000000, 0, 0);
  Object.assign(sun.key.shadow.camera, { left: -30, right: 30, bottom: -30, top: 30, near: 1, far: 500 });
  sun.key.shadow.camera.updateProjectionMatrix();
  const boat = {
    id: "coin", inst: 0, variant: {}, scale: 1, loa: 10, beam: 2, geomFull: 0, geomLod: 0, geomWreck: 0, geomCur: 0,
    wrecked: false, swing: 0, heel: 0, hi: 0, px: 1000000, pz: 0, vx: 0, vz: 0, seen: true, phi: 0.5, slot: 0,
    brand: new THREE.Color("#5588AA"), visible: false, posed: true, visualRadius: 20, dist: 0, reading: true, lit: false,
    flag: 1, struck: false, mastK: 0, titan: false, cx: 0, cy: 0, cz: 0, r: 5, top: 10, swell: new Float64Array(30),
    // Living Harbour motion state (07-M2/M6/M8)
    dead: false, flog: 0, row: 0, brail: 0, dox: 0, doz: 0, gyaw: 0,
  };
  const model = { boats: [{ id: "coin" }] };
  const ocean = { hullHeights: vi.fn((_x: number, _z: number, _bx: number, _bz: number, _px: number, _pz: number, out: Float64Array) => { out.set([0.1, 0.2, 0.3, 0.4, 0.5]); }) };
  const wake = { stamp: vi.fn() };
  const sim = { pose: { count: 1, ids: ["coin"], position: [1000000, 0, 0], heading: [0], phase: [PH_DOCKED], sailState: [0], heel: [0.1], slot: [-1], lines: [0], event: [0], drift: [0, 0], pitch: [0], outing: [0] }, wind: { fromRad: -1, strength: 0.35 }, layout: { slots: [] } };
  const context = {
    camera, renderer: { domElement: { clientHeight: 600 }, getPixelRatio: () => 1 }, rig: { distance: shadows ? 100 : 1000 },
    services: new Map<string, unknown>([["model", model], ["sim", sim], ["ocean", ocean], ["wake", wake], ["sun", sun], ["readiness", { revision: 7, boats: 1, prepared: true }]]) as Services,
    uniforms: { uWindowGlow: { value: 0 }, uWindVec: { value: new THREE.Vector2() }, uHemiSky: { value: new THREE.Color(1, 1, 1) }, uSunColor: { value: new THREE.Color(1, 1, 1) }, uNight: { value: 0 } },
  } as unknown as EngineContext;
  Object.assign(system, { mesh, model, modelRevision: 7, boats: [boat], byId: new Map([[boat.id, boat]]), logosAsked: true, coveState: "done", lines: { begin() {}, end() {} }, riding: { begin() {}, end() {} } });
  // Test-only access to the private texture allocator; no renderer / kit setup is needed.
  const data = system as unknown as { ensureData(n: number): void };
  data.ensureData(1);
  return { system, mesh, camera, sun, sim, model, boat, ocean, wake, context };
}

it("keeps a compass around small selections at overview and a hull-sized mark up close, preserving scene alpha", () => {
  const { context, camera, system, boat, ocean } = fixture(false);
  Object.assign(ocean, { heightAt: () => 0 });
  Object.assign(boat.variant, { masthead: new THREE.Vector3(0, 8, 0), bowCleat: new THREE.Vector3(4, 1.4, 0) });
  Object.assign(system, { ctx: context, selected: boat.id });
  const ring = (system as unknown as { makeRing(): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> }).makeRing();
  Object.assign(system, { ring });
  for (const distance of [1200, 100]) {
    camera.position.set(1000000, distance * 0.6, distance * 0.8);
    camera.lookAt(1000000, 0, 0);
    system.update(frame, context);
    expect(ring.visible).toBe(true);
    const radius = ring.scale.x * camera.projectionMatrix.elements[5] * 300 / camera.position.distanceTo(ring.position);
    expect(radius).toBeGreaterThanOrEqual(23.99);
    if (distance === 100) expect(ring.scale.x).toBeCloseTo(boat.loa * 0.66);
  }
  expect(ring.material.blendDst).toBe(THREE.OneMinusSrcAlphaFactor);
  expect(ring.material.blendSrcAlpha).toBe(THREE.ZeroFactor);
  expect(ring.material.blendDstAlpha).toBe(THREE.OneFactor);
  ring.geometry.dispose();
  ring.material.dispose();
});

describe("conservative fleet visual culling", () => {
  it("keeps the mast and analytical signal on a distant docked boat beyond decorative flag range", () => {
    const f = fixture(false), material = new THREE.MeshBasicMaterial(), mastSignals = new MastSignals(material);
    Object.assign(f.system, { mastSignals });
    Object.assign(f.boat.variant, { masthead: new THREE.Vector3(0, 10, 0) });
    f.sim.pose.position[0] = 0;
    f.camera.position.set(0, 50, 2500); f.camera.lookAt(0, 0, 0);
    f.system.update(frame, f.context);
    expect(f.boat.visible).toBe(true);
    expect(f.boat.struck).toBe(true);
    const readings: Pick<ReadingsService, "stormFlags"> = {
      stormFlags: [{ id: "coin", symbol: "COIN", band: "WARNING", score: 80, shape: "drum" }],
    };
    f.context.services.set("readings", readings as ReadingsService);
    f.system.update(frame, f.context);
    expect(f.boat.struck).toBe(false);
    expect(mastSignals.mesh.visible).toBe(true);
    f.context.services.delete("readings");
    f.system.update({ ...frame, delta: 4 }, f.context);
    expect(f.boat.struck).toBe(true);
    expect(mastSignals.mesh.visible).toBe(false);
    mastSignals.dispose(); material.dispose();
  });

  it("keeps galley strokes and water effects in phase across the LOD switch with sails brailed", () => {
    const { system, boat, camera, context, sim } = fixture(false);
    const push = vi.fn(), pushOar = vi.fn();
    context.services.set("wakeCollars", { enabled: true, push });
    context.services.set("spray", { pushOar, pushBow: vi.fn() } as unknown as SprayService);
    Object.assign(boat, { titan: true, variant: { id: "titan_rlusd", oars: true }, geomLod: 1, loa: 22, row: 1, vz: 2 });
    const { data, paint } = system as unknown as { data: Float32Array; paint: Float32Array };
    paint[11] = 0.5;
    sim.pose.phase[0] = PH_SAILING;
    const raw = frame.elapsed * Math.PI + paint[11] * 2.1;
    const phase = raw + 0.28 * Math.sin(raw);
    for (const [distance, geom] of [[650, boat.geomLod], [100, boat.geomFull]]) {
      camera.position.set(boat.px, 50, distance);
      camera.lookAt(boat.px, 0, 0);
      system.update(frame, context);
      expect(boat.geomCur).toBe(geom);
      expect(data[0]).toBe(1); // canvas furled
      expect(data[11]).toBe(1); // oars out
      expect(push.mock.lastCall?.slice(-2)).toEqual([1, phase]);
    }
    expect(pushOar).toHaveBeenCalledTimes(1);
    expect(pushOar.mock.lastCall?.at(-1)).toBe(phase);
    sim.pose.phase[0] = PH_DOCKED;
    system.update(frame, context);
    expect(data[11]).toBeLessThan(1);
    expect(push.mock.lastCall?.slice(-2)).toEqual([0, 0]);
    expect(pushOar).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("defers logos and Wreck Cove until the engine opens the frontier, respecting cancellation=%s", (cancelled) => {
    const f = fixture(false), lifetime = new AbortController();
    const callbacks: FrameRequestCallback[] = [], loadLogos = vi.fn(() => Promise.resolve()), loadCove = vi.fn(), loadFullKit = vi.fn(() => Promise.resolve()); // B17: staged uploads return a promise
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => callbacks.push(cb));
    Object.assign(f.context, { assets: { decorationsReady: false }, signal: lifetime.signal });
    Object.assign(f.system, { logosAsked: false, coveState: "wait", fullState: "wait", atlas: { loadLogos }, loadCove, loadFullKit });
    try {
      f.system.update(frame, f.context);
      expect(callbacks).toHaveLength(0);
      f.context.assets.decorationsReady = true;
      f.system.update(frame, f.context);
      expect(callbacks).toHaveLength(2);
      expect(loadFullKit).not.toHaveBeenCalled();
      Object.assign(f.system, { coveState: "done" });
      f.system.update(frame, f.context);
      expect(callbacks).toHaveLength(3);
      if (cancelled) lifetime.abort();
      for (const callback of callbacks) callback(0);
      expect(loadLogos).toHaveBeenCalledTimes(cancelled ? 0 : 1);
      expect(loadCove).toHaveBeenCalledTimes(cancelled ? 0 : 1);
      expect(loadFullKit).toHaveBeenCalledTimes(cancelled ? 0 : 1);
    } finally { vi.unstubAllGlobals(); }
  });

  it("never starts the full-hull kit on the decorations frontier frame", () => {
    const f = fixture(false), callbacks: FrameRequestCallback[] = [];
    const loadFullKit = vi.fn(() => Promise.resolve());
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => callbacks.push(cb));
    Object.assign(f.context, { assets: { decorationsReady: false }, signal: new AbortController().signal });
    Object.assign(f.system, { logosAsked: true, coveState: "done", fullState: "wait", loadFullKit });
    try {
      f.system.update(frame, f.context);
      expect(callbacks).toHaveLength(0);
      f.context.assets.decorationsReady = true;
      f.system.update(frame, f.context); // frontier frame: no full-hull start
      expect(callbacks).toHaveLength(0);
      expect(loadFullKit).not.toHaveBeenCalled();
      f.system.update(frame, f.context); // the following frame may start it
      expect(callbacks).toHaveLength(1);
      callbacks[0](0);
      expect(loadFullKit).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });

  it("starts the deferred full-hull load on a close view before the decorations frontier opens", () => {
    const f = fixture(false), callbacks: FrameRequestCallback[] = [];
    const loadFullKit = vi.fn(() => Promise.resolve());
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => callbacks.push(cb));
    Object.assign(f.context, { assets: { decorationsReady: false }, signal: new AbortController().signal });
    Object.assign(f.system, { fullState: "wait", loadFullKit });
    Object.assign(f.boat.variant, {
      masthead: new THREE.Vector3(0, 8, 0), bowCleat: new THREE.Vector3(4, 1.4, 0),
      sternCleat: new THREE.Vector3(-4, 1.4, 0), sternLantern: new THREE.Vector3(-4, 2, 0),
    });
    try {
      f.sim.pose.position[0] = 0;
      f.camera.position.set(0, 20, 40); f.camera.lookAt(0, 0, 0); f.camera.updateMatrixWorld(true);
      f.system.update(frame, f.context);
      expect(callbacks).toHaveLength(1);
      callbacks[0](0);
      expect(loadFullKit).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });

  it("skips moorings outside the view and light frusta, and poses them again the frame they come back", () => {
    const f = fixture(false);
    const heightAt = vi.fn(() => 0.2);
    Object.assign(f.ocean, { heightAt });
    // one buoy at the view's centre, one far off it (and the boat is offscreen too)
    const buoys = [{ inst: 7, x: 0, z: 0, phi: 0, shown: true }, { inst: 8, x: 1000000, z: 0, phi: 0, shown: true }];
    Object.assign(f.system, { buoyInst: buoys, buoySize: 1, buoyReach: 1.5 });
    f.system.update(frame, f.context);
    expect(heightAt).toHaveBeenCalledTimes(1);
    expect(f.mesh.setVisibleAt).toHaveBeenCalledWith(8, false);
    expect(f.mesh.setMatrixAt).toHaveBeenCalledWith(7, expect.any(THREE.Matrix4));
    expect(f.mesh.setMatrixAt).not.toHaveBeenCalledWith(8, expect.anything());
    // the camera turns to the far buoy: this frame's camera, not last frame's matrices, decides
    f.camera.position.set(1000000, 50, 100); f.camera.lookAt(1000000, 0, 0);
    f.mesh.setVisibleAt.mockClear(); f.mesh.setMatrixAt.mockClear(); heightAt.mockClear();
    f.system.update(frame, f.context);
    expect(f.mesh.setVisibleAt).toHaveBeenCalledWith(8, true);
    expect(f.mesh.setMatrixAt).toHaveBeenCalledWith(8, expect.any(THREE.Matrix4));
    expect(f.mesh.setVisibleAt).toHaveBeenCalledWith(7, false);
  });

  it("bounds furl, mirror and arbitrary pivot rotation without assuming a boom angle", () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([3, 4, 0], 3));
    g.setAttribute("aFurl", new THREE.Float32BufferAttribute([0, 0, 2], 3));
    g.setAttribute("aPivot", new THREE.Float32BufferAttribute([0, 3, 4], 3));
    expect(rigRadius(g)).toBe(17);
    g.dispose();
  });

  it("keeps offscreen shadow contributors fully posed", () => {
    const f = fixture(true);
    f.system.update(frame, f.context);
    expect(f.boat.visible).toBe(false);
    expect(f.boat.posed).toBe(true);
    expect(f.mesh.setMatrixAt).toHaveBeenCalledTimes(1);
    expect(f.wake.stamp).toHaveBeenCalledTimes(1);
  });

  it("skips hull matrices outside both frusta even while production shadows are enabled", () => {
    const f = fixture(true);
    f.sun.key.position.x = 0; f.sun.key.target.position.x = 0;
    f.system.update(frame, f.context);
    expect(f.mesh.castShadow).toBe(true);
    expect(f.boat.posed).toBe(false);
    expect(f.mesh.setVisibleAt).toHaveBeenCalledWith(0, false);
    expect(f.mesh.setMatrixAt).not.toHaveBeenCalled();
    expect(f.ocean.hullHeights).not.toHaveBeenCalled();
    expect(f.wake.stamp).toHaveBeenCalledTimes(1);
  });

  it("uses this frame's light fit rather than the preceding rendered shadow frustum", () => {
    const f = fixture(true);
    const old = fleetShadowFrustum(f.sun.key).clone();
    const sphere = new THREE.Sphere(new THREE.Vector3(1000000, 4, 0), 25);
    expect(old.intersectsSphere(sphere)).toBe(true);
    f.sun.key.position.x = 0; f.sun.key.target.position.x = 0;
    f.system.update(frame, f.context);
    expect(f.boat.posed).toBe(false);
    // Shift back without updating any world/camera matrices: the current frame must catch the caster.
    f.sun.key.position.x = 1000000; f.sun.key.target.position.x = 1000000;
    f.system.update(frame, f.context);
    expect(f.boat.posed).toBe(true);
    expect(f.mesh.setMatrixAt).toHaveBeenCalledTimes(1);
  });

  it("keeps a rig sphere grazing the shadow box, not just centres inside it", () => {
    const f = fixture(true);
    f.sun.key.position.x += 50; f.sun.key.target.position.x += 50;
    f.system.update(frame, f.context);
    expect(f.boat.visible).toBe(false);
    expect(f.boat.posed).toBe(true);
  });

  it("does not pose a shadow-only boat beyond the existing shadow zoom distance", () => {
    const f = fixture(false);
    f.system.update(frame, f.context);
    expect(f.mesh.castShadow).toBe(false);
    expect(f.boat.posed).toBe(false);
  });

  it.each(["selected", "hover", "highlighted", "wrecked", "debug"])("keeps offscreen %s hulls exact", (reason) => {
    const f = fixture(false);
    if (reason === "highlighted") f.boat.hi = 0.5;
    else if (reason === "wrecked") { f.boat.wrecked = true; f.boat.dead = true; } // dead: the coin's state, wrecked: drawn this frame (07-M6)
    else if (reason === "debug") Object.assign(f.system, { debug: {}, updateDebug: vi.fn() });
    else Object.assign(f.system, { [reason]: f.boat.id });
    f.system.update(frame, f.context);
    expect(f.boat.posed).toBe(true);
    expect(f.mesh.setMatrixAt).toHaveBeenCalledTimes(1);
  });

  it("keeps velocity/rig/contact history offscreen and fully recomputes on fast reentry", () => {
    const f = fixture(false), reference = fixture(false);
    reference.boat.visualRadius = 2000000; // always pose the reference without changing temporal state
    f.system.update(frame, f.context); reference.system.update(frame, reference.context);
    expect(f.boat.posed).toBe(false);
    expect(f.mesh.setVisibleAt).toHaveBeenCalledWith(0, false);
    expect(f.mesh.setMatrixAt).not.toHaveBeenCalled();
    expect(f.ocean.hullHeights).not.toHaveBeenCalled();
    expect(f.wake.stamp.mock.calls).toEqual(reference.wake.stamp.mock.calls);
    expect([f.boat.cx, f.boat.cz, f.boat.swing, f.boat.heel]).toEqual([reference.boat.cx, reference.boat.cz, reference.boat.swing, reference.boat.heel]);
    for (const world of [f, reference]) {
      world.sim.pose.position[0] += 1;
      world.sim.pose.phase[0] = PH_SAILING;
      world.system.update({ ...frame, elapsed: 2.5 }, world.context);
    }
    expect(f.boat.posed).toBe(false);
    expect(f.wake.stamp.mock.calls).toEqual(reference.wake.stamp.mock.calls);
    expect([f.boat.px, f.boat.pz, f.boat.vx, f.boat.vz, f.boat.swing, f.boat.heel]).toEqual([reference.boat.px, reference.boat.pz, reference.boat.vx, reference.boat.vz, reference.boat.swing, reference.boat.heel]);
    for (const world of [f, reference]) {
      world.camera.position.set(1000000, 50, 100); world.camera.lookAt(1000000, 0, 0); world.camera.updateMatrixWorld(true);
      world.system.update({ ...frame, elapsed: 3 }, world.context);
    }
    expect(f.boat.visible).toBe(true);
    expect(f.mesh.setVisibleAt).toHaveBeenLastCalledWith(0, true);
    const actual = f.mesh.setMatrixAt.mock.lastCall![1] as THREE.Matrix4;
    const expected = reference.mesh.setMatrixAt.mock.lastCall![1] as THREE.Matrix4;
    expect(actual.elements).toEqual(expected.elements);
  });
});

describe("fleet-frame submission evidence", () => {
  it("publishes an entire first revision pose, then the actual culled count, keeping the drawable count (A17)", () => {
    const f = fixture(false);
    Object.assign(f.system, { needsFullPose: true });
    expect(f.context.services.has("fleet-frame")).toBe(false);
    f.system.update(frame, f.context);
    const submitted = f.context.services.get("fleet-frame")!;
    expect(submitted).toEqual({ revision: 7, boats: 1, drawn: 1 });
    expect(f.mesh.setMatrixAt).toHaveBeenCalledTimes(1);
    f.system.update(frame, f.context);
    expect(f.context.services.get("fleet-frame")).toBe(submitted);
    expect(submitted).toEqual({ revision: 7, boats: 0, drawn: 1 }); // culled, not incomplete
    expect(f.mesh.setMatrixAt).toHaveBeenCalledTimes(1);
  });

  it("does not copy readiness counts/revisions when no matching sim pose was submitted", () => {
    const f = fixture(true);
    f.context.services.set("readiness", { revision: 8, boats: 123, prepared: true });
    f.sim.pose.ids[0] = "not-installed";
    f.system.update(frame, f.context);
    expect(f.context.services.get("fleet-frame")).toEqual({ revision: 7, boats: 0, drawn: 0 });
    expect(f.mesh.setMatrixAt).not.toHaveBeenCalled();
  });

  it("reports no submitted boats for a pose-count mismatch or a missing kit hull", () => {
    for (const missing of ["pose", "kit"]) {
      const f = fixture(true);
      if (missing === "pose") f.sim.pose.count = 2;
      else Object.assign(f.system, { boats: [] });
      f.system.update(frame, f.context);
      expect(f.context.services.get("fleet-frame")).toEqual({ revision: 7, boats: 0, drawn: 0 });
      expect(f.mesh.setMatrixAt).not.toHaveBeenCalled();
    }
  });

  it("does not publish a frame until its data upload finishes", () => {
    const f = fixture(true);
    Object.assign(f.system, { uploadData: () => { throw new Error("upload failed"); } });
    expect(() => f.system.update(frame, f.context)).toThrow("upload failed");
    expect(f.context.services.has("fleet-frame")).toBe(false);
  });
});

describe("E05 fleet shadow handover", () => {
  /** A visible docked hull, the fleet's own zoom gate, and the sun rig's contact quads. */
  function handover(distance: number, wrecked = false) {
    const f = fixture(true);
    const hull = vi.fn();
    Object.assign(f.sun, { contacts: { hull } });
    Object.assign(f.boat, { variant: { bowCleat: new THREE.Vector3(4, 1.4, 0) }, wrecked, dead: wrecked });
    f.camera.position.set(1000000, 50, 100); f.camera.lookAt(1000000, 0, 0); f.camera.updateMatrixWorld(true);
    (f.context.rig as { distance: number }).distance = distance;
    f.system.update(frame, f.context);
    return { ...f, hull };
  }

  it("leaves no step at the 640 m limit: 639 m casts a fully thinned depth and its contact quads are already whole", () => {
    const near = handover(639), far = handover(641);
    expect(near.mesh.castShadow).toBe(true);
    const nearFade = castFadeUniforms.uHbFleetFade.value;
    expect(far.mesh.castShadow).toBe(false);
    expect(castFadeUniforms.uHbFleetFade.value).toBe(1);
    expect(nearFade).toBeGreaterThan(0.999);
    expect(near.hull).toHaveBeenCalledTimes(1);
    expect(far.hull).toHaveBeenCalledTimes(1);
    const [x, , z, heading, halfLength, halfBeam, height, share] = near.hull.mock.calls[0];
    expect([x, z, heading]).toEqual([1000000, 0, 0]);
    expect([halfLength, halfBeam, height]).toEqual([10 * 0.42, 2 * 0.42, 1.4]);
    expect(share).toBeGreaterThan(0.999);
    expect(far.hull.mock.calls[0][7]).toBe(1);
  });

  it("casts whole depth shadows nearer than the band and no contact quads there", () => {
    const f = handover(FADE_FROM * 640 - 1);
    expect(f.mesh.castShadow).toBe(true);
    expect(castFadeUniforms.uHbFleetFade.value).toBe(0);
    expect(f.hull).not.toHaveBeenCalled();
  });

  it("hands a hull over gradually inside the band, and never a wreck on the strand", () => {
    const mid = handover(600);
    expect(mid.mesh.castShadow).toBe(true);
    const fade = castFadeUniforms.uHbFleetFade.value;
    expect(fade).toBeGreaterThan(0.2); expect(fade).toBeLessThan(0.9);
    expect(mid.hull.mock.calls[0][7]).toBeCloseTo(fade, 9);
    expect(handover(700, true).hull).not.toHaveBeenCalled();
  });
});
