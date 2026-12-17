import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { WB_FINISHED_BEACON } from "../world/shaders/woodblock";
import { ALARM_SCARLET_BAND, inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { createSelectionRingMaterial, FleetSystem, nightCapped, ringAlarm, SELECTION_RING_BRASS, SELECTION_RING_FRAG } from "./fleet-system";
import { portRadius, RouteLine, resample, ROUTE_FRAG, ROUTE_STEP_M, ROUTE_VERT, type Itinerary } from "./route-line";

const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

describe("route line resampling", () => {
  it("steps evenly along a bent path and keeps both ends", () => {
    const pts = Float32Array.of(0, 0, 10, 0, 10, 10);
    const out = resample(pts, 4);
    expect(out.slice(0, 2)).toEqual([0, 0]);
    expect(out.slice(-2)).toEqual([10, 10]);
    for (let i = 2; i < out.length - 2; i += 2) {
      const d = Math.hypot(out[i] - out[i - 2], out[i + 1] - out[i - 1]);
      expect(d).toBeLessThanOrEqual(4.0001);
      expect(d).toBeGreaterThan(2.5); // a corner cuts a step short, never to nothing
    }
  });
  it("keeps a 1.5 km leg within budget", () => {
    const pts = new Float32Array(3000);
    for (let i = 0; i < 1500; i++) { pts[i * 2] = i; pts[i * 2 + 1] = 0; }
    expect(resample(pts, ROUTE_STEP_M).length / 2).toBeLessThan(400);
  });
});

it("reuses unchanged itinerary geometry and rebuilds when an interior path changes", async () => {
  const scene = new THREE.Scene();
  const line = new RouteLine({ scene } as never, () => null);
  const internal = line as unknown as { rebuild(it: unknown): void; mesh: THREE.Mesh };
  const a = { legs: [{ pts: Float32Array.of(0, 0, 10, 0, 20, 0), current: true }], ports: [[20, 0]] };
  internal.rebuild(a); const first = internal.mesh.geometry;
  internal.rebuild(a); expect(internal.mesh.geometry).toBe(first);
  const b = { ...a, legs: [{ ...a.legs[0], pts: Float32Array.of(0, 0, 10, 10, 20, 0) }] };
  internal.rebuild(b); expect(internal.mesh.geometry).not.toBe(first);
  line.dispose();
});

describe("selected routes and backing lines", () => {
  function mockCtx(night = 0) {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1.6, 1, 5000);
    camera.position.set(0, 100, 100);
    return {
      scene,
      camera,
      rig: { target: new THREE.Vector3(0, 0, 0) },
      renderer: { domElement: { clientHeight: 800 } },
      uniforms: { uNight: { value: night } },
    };
  }

  it("scales the dash period with zoom while keeping leg kinds, draw distance and boat position in metres", () => {
    const ctx = mockCtx();
    const it: Itinerary = {
      legs: [
        { pts: Float32Array.of(0, 0, 80, 0), current: true },
        { pts: Float32Array.of(80, 0, 80, 40), current: false },
      ],
      ports: [[80, 0]],
    };
    const line = new RouteLine(ctx as never, () => it);
    line.show("coin");
    line.update(0.1, false, false, [40, 0]);
    const mesh = ctx.scene.getObjectByName("route-line") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const u = mesh.material.uniforms, side = mesh.geometry.getAttribute("aSide");
    expect(u.uDraw.value).toBe(0);
    // her one port of call is her next stop (◈, kind 3)
    expect(new Set(Array.from({ length: side.count }, (_, i) => side.getY(i)))).toEqual(new Set([0, 1, 3]));
    for (const [distance, height] of [[120, 1080], [1500, 600]]) {
      ctx.camera.position.set(0, 0.6 * distance, 0.8 * distance);
      ctx.renderer.domElement.clientHeight = height;
      line.update(1, true, false, [40, 0]);
      const metresPerPixel = 2 * distance * Math.tan(Math.PI / 8) / height;
      expect(u.uDash.value / metresPerPixel).toBeCloseTo(13);
      expect(u.uPixel.value.y * height).toBeCloseTo(2);
      expect(u.uBoatS.value).toBe(40);
      expect(u.uDraw.value).toBeGreaterThanOrEqual(120);
    }
    line.dispose();
  });

  it("radiates multiple disconnected arcs from s = 0 without cross-leg index bridges", () => {
    const ctx = mockCtx(0);
    const backingIt: Itinerary = {
      backing: true,
      legs: [
        { pts: Float32Array.of(0, 0, 60, 0), current: true },
        { pts: Float32Array.of(0, 0, 0, 100), current: true },
        { pts: Float32Array.of(0, 0, -40, 30), current: true },
      ],
      ports: [[60, 0], [0, 100], [-40, 30]],
    };
    const read = vi.fn(() => backingIt);
    const line = new RouteLine(ctx as never, read);
    line.show("buidl-blackrock");
    line.update(0.1, true, false, [0, 0]);

    const internal = line as unknown as {
      mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
      total: number;
      mat: THREE.ShaderMaterial;
    };
    const geo = internal.mesh.geometry;
    const aS = geo.getAttribute("aS") as THREE.BufferAttribute;
    const aSide = geo.getAttribute("aSide") as THREE.BufferAttribute;
    const idx = geo.getIndex()!;

    // Compute each leg's vertex index span: [start, end)
    const legSpans: Array<[number, number]> = [];
    let cursor = 0;
    for (const leg of backingIt.legs) {
      const n = resample(leg.pts, ROUTE_STEP_M).length >> 1;
      legSpans.push([cursor, cursor + n * 2]);
      // Every backing leg starts at s = 0 at the fund origin so all arcs radiate simultaneously
      expect(aS.getX(cursor)).toBe(0);
      expect(aS.getX(cursor + 1)).toBe(0);
      cursor += n * 2;
    }
    // total is max leg length (100 m), not the sum (210 m)
    expect(internal.total).toBeCloseTo(100, 3);

    // Every triangle's 3 vertices must stay strictly within one leg or one port tick (never bridge legs)
    for (let t = 0; t < idx.count; t += 3) {
      const i0 = idx.getX(t), i1 = idx.getX(t + 1), i2 = idx.getX(t + 2);
      const isPort = aSide.getY(i0) > 1.5;
      if (isPort) {
        expect(aSide.getY(i1)).toBe(2);
        expect(aSide.getY(i2)).toBe(2);
      } else {
        const span = legSpans.find(([lo, hi]) => i0 >= lo && i0 < hi);
        expect(span).toBeDefined();
        expect(i1).toBeGreaterThanOrEqual(span![0]);
        expect(i1).toBeLessThan(span![1]);
        expect(i2).toBeGreaterThanOrEqual(span![0]);
        expect(i2).toBeLessThan(span![1]);
      }
    }

    // No behind-boat fade: uBoatS is pinned to -1e6
    expect(internal.mat.uniforms.uBoatS.value).toBe(-1e6);
    // Warm parchment-brass tint by day; at night the same hue, dimmed and held on the nav-lamp rung (Law 4)
    const col = internal.mat.uniforms.uColor.value as THREE.Color;
    expect([col.r, col.g, col.b]).toEqual([0.8, 0.64, 0.34]);
    ctx.uniforms.uNight.value = 1;
    line.update(0.1, true, false, [0, 0]);
    expect(luma(col)).toBeCloseTo(NIGHT_LUMINANCE_LADDER.navLight * WB_FINISHED_BEACON, 6);
    expect(col.g / col.r).toBeCloseTo(0.8, 6);
    expect(col.b / col.r).toBeCloseTo(0.425, 6);

    // Faster 0.5s refresh cadence in backing mode (re-reads after 0.5s, whereas circuits wait 2s)
    expect(read).toHaveBeenCalledTimes(1);
    line.update(0.45, true, false, [0, 0]);
    expect(read).toHaveBeenCalledTimes(2);

    // Deselecting (show(null)) fades out smoothly without snapping uDraw to 0 or reverting backing color
    ctx.uniforms.uNight.value = 0;
    line.update(1.2, true, false, [0, 0]);
    expect(internal.mat.uniforms.uDraw.value).toBeGreaterThanOrEqual(100);
    line.show(null);
    line.update(0.05, true, false, [0, 0]);
    expect(internal.mat.uniforms.uDraw.value).toBeGreaterThanOrEqual(100);
    expect(internal.mat.uniforms.uBoatS.value).toBe(-1e6);
    expect([col.r, col.g, col.b]).toEqual([0.8, 0.64, 0.34]);
    expect(internal.mat.uniforms.uK.value).toBeGreaterThan(0.01);
    // Once faded out, geometry is disposed and backing flag resets cleanly
    line.update(2.0, true, false, null);
    expect(internal.mesh).toBeNull();
    line.dispose();
  });
});

describe("engraved route marks (VIS-UI-06): ya-jirushi chevrons and port lozenges", () => {
  it("prints a chevron on every 5th dash pointing along the course, derivatives before the draw-on discard", () => {
    expect(ROUTE_FRAG).toContain("float along = (fract(vS / (5.0 * period)) - 0.5) * 5.0 * period / mpp;");
    expect(ROUTE_FRAG).toContain("float arm = abs(along - 1.5 + 0.86 * px) * 0.76;");
    const cut = ROUTE_FRAG.indexOf("discard");
    for (const k of ["fwidth(vS)", "dFdx(vS)", "dFdy(vS)", "fwidth(lz)"]) expect(ROUTE_FRAG.indexOf(k), k).toBeLessThan(cut);
    expect(ROUTE_FRAG.indexOf("if (")).toBeGreaterThan(ROUTE_FRAG.indexOf("fwidth(lz)"));
    expect(ROUTE_FRAG.slice(cut)).not.toMatch(/fwidth|dFd[xy]/);
    // the ports are not drawn on: only a leg waits for the draw
    expect(ROUTE_FRAG).toContain("if (vKind < 1.5 && vS > uDraw) discard;");
    for (const src of [ROUTE_FRAG, ROUTE_VERT]) expect(src).not.toMatch(/#define|#if/);
  });

  it("lays each port of call as a world lozenge quad, the next stop 1.5x, sized to survive the Atlas", () => {
    expect([portRadius(100), portRadius(410), portRadius(820), portRadius(1400), portRadius(2400)]).toEqual([2.2, 2.2, 4.4, 7, 7]);
    const scene = new THREE.Scene();
    const line = new RouteLine({ scene } as never, () => null);
    const internal = line as unknown as { rebuild(it: Itinerary): void; mesh: THREE.Mesh };
    internal.rebuild({ legs: [{ pts: Float32Array.of(0, 0, 50, 0), current: true }], ports: [[0, 0], [50, 0], [90, 30]] });
    const g = internal.mesh.geometry, side = g.getAttribute("aSide"), nrm = g.getAttribute("aNormal"), aS = g.getAttribute("aS"), pos = g.getAttribute("position");
    const ports = Array.from({ length: side.count }, (_, i) => i).filter((i) => side.getY(i) > 1.5);
    expect(ports.length).toBe(12);
    // the current leg's destination (ports[1]) is the next stop; corners (aSide.x, aNormal.x) = (u, v), aS = v
    expect(ports.map((i) => side.getY(i))).toEqual([2, 2, 2, 2, 3, 3, 3, 3, 2, 2, 2, 2]);
    for (const i of ports) {
      expect(Math.abs(side.getX(i))).toBe(1);
      expect(aS.getX(i)).toBe(nrm.getX(i));
      expect(nrm.getY(i)).toBe(0);
    }
    expect([pos.getX(ports[4]), pos.getZ(ports[4])]).toEqual([50, 0]);
    // every indexed triangle faces up (+Y) once expanded, so FrontSide keeps it from above: a lozenge by its world
    // corners (aSide.x, aNormal.x), a leg across its normal (aSide.x * aNormal, the shader's screen-space expansion)
    const at = (i: number) => side.getY(i) > 1.5
      ? [pos.getX(i) + side.getX(i), pos.getZ(i) + nrm.getX(i)]
      : [pos.getX(i) + side.getX(i) * nrm.getX(i), pos.getZ(i) + side.getX(i) * nrm.getY(i)];
    const index = g.getIndex()!;
    let legTris = 0, portTris = 0;
    for (let t = 0; t < index.count; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => at(index.getX(t + k)));
      const ny = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
      expect(ny, `triangle ${t / 3}`).toBeGreaterThan(0);
      if (side.getY(index.getX(t)) > 1.5) portTris++; else legTris++;
    }
    expect([legTris > 0, portTris]).toEqual([true, 6]);
    // backing lines have no next stop: every port a plain lozenge
    internal.rebuild({ backing: true, legs: [{ pts: Float32Array.of(0, 0, 50, 0), current: true }], ports: [[50, 0]] });
    const bs = internal.mesh.geometry.getAttribute("aSide");
    expect(Array.from({ length: bs.count }, (_, i) => bs.getY(i)).filter((k) => k > 1.5)).toEqual([2, 2, 2, 2]);
    line.dispose();
  });

  it("holds the circuit line under the nav-lamp rung by night, and leaves it alone by day", () => {
    const day = new THREE.Color(0.83, 0.62, 0.29);
    expect(nightCapped(day.clone(), NIGHT_LUMINANCE_LADDER.navLight, 0).toArray()).toEqual(day.toArray());
    const night = nightCapped(day.clone().multiplyScalar(0.6), NIGHT_LUMINANCE_LADDER.navLight, 1);
    expect(luma(night)).toBeLessThanOrEqual(0.21 * WB_FINISHED_BEACON + 1e-9);
    // a mark already under its cap is never brightened
    const dim = new THREE.Color(0.1, 0.08, 0.04);
    expect(nightCapped(dim.clone(), NIGHT_LUMINANCE_LADDER.navLight, 1).toArray()).toEqual(dim.toArray());
  });
});

describe("the selection's kento ring (VIS-UI-06)", () => {
  const CURRENT = { stablecoins: { state: "current" }, pegSummary: { state: "current" }, stress: { state: "current" } };
  const ringFor = (source: Record<string, unknown> | undefined, night = 0, wrecked = false, truth: unknown = CURRENT) => {
    const sys = new FleetSystem() as unknown as { ring: THREE.Mesh; selected: string; model: unknown; byId: Map<string, unknown>; updateRing(f: unknown, c: unknown, px: number): void };
    sys.model = { truth };
    const mat = createSelectionRingMaterial({ value: new THREE.Vector2(800, 2) });
    sys.ring = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    sys.selected = "coin";
    sys.byId = new Map([["coin", { cx: 0, cz: 0, loa: 12, wrecked, source }]]);
    sys.updateRing({ delta: 1, elapsed: 0, nowMs: 0 }, { services: new Map(), camera: { position: new THREE.Vector3(0, 80, 60) }, uniforms: { uNight: { value: night } } }, 8);
    const c = (mat.uniforms.uColor.value as THREE.Color).clone();
    mat.dispose();
    return c;
  };
  const hexOf = (c: THREE.Color) => `#${c.getHexString()}`;

  it("prints antique brass (H >= 36°) unless the selected coin carries an active alarm, then the canonical One Scarlet", () => {
    expect(isAlarmScarlet(SELECTION_RING_BRASS)).toBe(false);
    expect(inWarmHueGuard(SELECTION_RING_BRASS)).toBe(false);
    expect(isAlarmScarlet(ALARM_SCARLET_BAND.canonicalHex)).toBe(true);
    for (const calm of [{ activeDepeg: false, dews: null }, { activeDepeg: false, dews: "WATCH" }, { activeDepeg: false, dews: "CALM" }, undefined]) {
      expect(hexOf(ringFor(calm)), JSON.stringify(calm)).toBe(SELECTION_RING_BRASS);
    }
    for (const alarm of [{ activeDepeg: true, dews: null }, { activeDepeg: false, dews: "ALERT" }, { activeDepeg: false, dews: "WARNING" }, { activeDepeg: false, dews: "DANGER" }]) {
      expect(hexOf(ringFor(alarm)), JSON.stringify(alarm)).toBe(ALARM_SCARLET_BAND.canonicalHex);
    }
    // a dead coin's wreck is never an active alarm
    expect(hexOf(ringFor({ activeDepeg: true, dews: "DANGER" }, 0, true))).toBe(SELECTION_RING_BRASS);
  });

  it("keeps brass when the alarm's evidence is missing or stale: a retained alarm is not a live one", () => {
    const stale = (k: string) => ({ ...CURRENT, [k]: { state: "stale" } });
    expect(hexOf(ringFor({ activeDepeg: true, dews: null }, 0, false, null))).toBe(SELECTION_RING_BRASS);
    for (const k of ["stablecoins", "pegSummary"]) expect(ringAlarm({ activeDepeg: true, dews: null }, stale(k)), k).toBe(false);
    for (const k of ["stablecoins", "stress"]) expect(ringAlarm({ activeDepeg: false, dews: "DANGER" }, stale(k)), k).toBe(false);
    // each alarm answers to its own sources: a stale stress feed does not silence a current depeg
    expect(ringAlarm({ activeDepeg: true, dews: null }, stale("stress"))).toBe(true);
    expect(ringAlarm({ activeDepeg: false, dews: "ALERT" }, stale("pegSummary"))).toBe(true);
    expect(ringAlarm({ activeDepeg: false, dews: "ALERT" }, { stablecoins: { state: "current" } })).toBe(false);
    expect(ringAlarm(undefined, CURRENT)).toBe(false);
  });

  it("stays at or under 0.50 x uWbLadderRef by night, strictly below the selected ship's rung", () => {
    expect(NIGHT_LUMINANCE_LADDER.selectionRing).toBeLessThan(NIGHT_LUMINANCE_LADDER.selectedShip);
    for (const source of [{ activeDepeg: false, dews: null }, { activeDepeg: true, dews: "DANGER" }]) {
      expect(luma(ringFor(source, 1))).toBeLessThanOrEqual(0.5 * WB_FINISHED_BEACON + 1e-9);
    }
    // the brass binds the cap (its day luminance is above it); scarlet already sits under it
    expect(luma(new THREE.Color(SELECTION_RING_BRASS))).toBeGreaterThan(0.5 * WB_FINISHED_BEACON);
  });

  it("is a crisp registration mark: kagi brackets, hairline circle and 30° ticks, derivatives first, no halo or branch", () => {
    expect(SELECTION_RING_FRAG.indexOf("fwidth(r)")).toBeLessThan(SELECTION_RING_FRAG.indexOf("float kagi"));
    expect(SELECTION_RING_FRAG).not.toMatch(/\bif\s*\(|discard|#define|#if|exp\(/);
    expect(SELECTION_RING_FRAG).toContain("uniform vec3 uColor;");
    expect(SELECTION_RING_FRAG).toContain("n * 0.5236");
    const m = createSelectionRingMaterial({ value: new THREE.Vector2(800, 1) });
    expect(m.blendSrcAlpha).toBe(THREE.ZeroFactor);
    expect(m.blendDstAlpha).toBe(THREE.OneFactor);
    expect(Object.keys(m.uniforms).sort()).toEqual(["uColor", "uFleetScreen", "uK"]);
    m.dispose();
  });
});

const GLSLANG = (() => {
  try { return execFileSync("glslangValidator", ["--version"], { stdio: "pipe" }).length > 0; } catch { return false; }
})();
describe.skipIf(!GLSLANG)("selection marks compile under glslangValidator (GLSL ES 3.00)", () => {
  it("compiles the route line's and the kento ring's fragment programs", () => {
    const PRE = `precision highp float;\nprecision highp int;\nuniform mat4 viewMatrix; uniform vec3 cameraPosition;
#define varying in
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
`;
    const dir = mkdtempSync(join(tmpdir(), "hb-route-glsl-"));
    try {
      for (const [name, frag] of [["route", ROUTE_FRAG], ["ring", SELECTION_RING_FRAG]] as const) {
        const file = join(dir, `${name}.frag`);
        writeFileSync(file, `#version 300 es\n${PRE}${frag}`);
        let err = "";
        try { execFileSync("glslangValidator", [file], { stdio: "pipe" }); } catch (e) { err = String((e as { stdout?: Buffer }).stdout ?? e); }
        expect(err, name).toBe("");
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
