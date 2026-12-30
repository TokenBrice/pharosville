import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import layout from "../data/layout.json";
import type { EngineContext, FrameState } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import type { HarbourMaterials } from "../world/materials";
import {
  ARCHIPELAGO_GULLS, archipelagoCast, archipelagoGullCircles, lagoonPlunge, LifeSystem, type LifeService, V3_DOLPHIN_WATER, V3_KITE_ABOVE,
  V3_PHAROS_WHEEL,
} from "./life-system";
import { DOLPHIN_GLINT, DOLPHIN_MIN_INTERVAL_S, dolphinForce, dolphinGlint, Dolphins } from "./dolphins";
import type { KigoDrift } from "./kigo-drift";
import { LazyLifeSystem } from "./lazy-system";
import type { Gulls } from "./gulls";
import { inWarmHueGuard, isAlarmScarlet, WB_FINISHED_BEACON } from "../world/woodblock-palette";
import { lagoonFrom } from "./koi";
import { KOI_LAGOON_LIFT, KoiLagoonSurface } from "../world/koi-lagoon";
import type { TierPreparationScope } from "../engine/types";
import { ToroNagashi } from "../fleet/toro-nagashi";

const world = layout as unknown as HarbourLayout;
const mats = { kit: () => new THREE.MeshStandardMaterial(), track: () => undefined } as unknown as HarbourMaterials;

function context(over: Partial<HarbourLayout> = {}, tier: "high" | "medium" | "low" = "high", reduced = false, wrecks: Array<{ id: string; deathDate: string }> = []) {
  const services = new Map<string, unknown>([
    ["layout", { ...world, ...over }],
    ["materials", mats],
    ["motion", { reduced, onChange: () => () => undefined }],
    ["quality", { tier, onChange: () => () => undefined }],
    ["model", { boats: [], readings: { wrecks } }],
    ["ocean", { coastAt: () => 40, heightAt: () => 0, setKoiLagoon: vi.fn() }],
  ]);
  const json = vi.fn(async () => { throw Error("walkways.json must never be fetched on v3"); });
  const scene = new THREE.Scene();
  const ctx = {
    services, scene, assets: { json, gltf: vi.fn() }, tierScopes: new Set<TierPreparationScope>(),
    uniforms: { uNight: { value: 1 }, uLamp: { value: 0 }, uWindowGlow: { value: 0 } },
    timeOfDay: { hour: 22, clockHour: 22 },
  } as unknown as EngineContext;
  return { ctx, json, scene };
}
const frame = (delta: number, elapsed = 0) => ({ delta, elapsed }) as unknown as FrameState;
const named = (sys: LifeSystem, name: string) => sys.group.children.find((c) => c.name === name) as THREE.InstancedMesh | undefined;

describe("v3 Archipelago Life (no walkways.json)", () => {
  beforeEach(() => { vi.stubGlobal("location", { search: "" }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("never mounts a late life chunk after direct disposal", async () => {
    const { ctx } = context(), lazy = new LazyLifeSystem();
    const init = lazy.init(ctx);
    lazy.dispose(ctx);
    await init;
    expect(ctx.services.has("life")).toBe(false);
    expect(ctx.scene.children).toHaveLength(0);
  });

  it("never fetches walkways.json on v3 and stages gulls, Red Passage dolphins, the koi lagoon and the cove's lanterns", async () => {
    const { ctx, json, scene } = context();
    const sys = new LifeSystem();
    await sys.init(ctx);
    expect(json).not.toHaveBeenCalled();
    expect(scene.children).toContain(sys.group);
    for (const name of ["life-gulls", "life-dolphins", "life-koi-lagoon", "cove-toro-nagashi", "life-kigo-drift"]) expect(named(sys, name), name).toBeDefined();
    // the submerged 3D koi are retired: the koi are printed on the lagoon's one opaque disc (P2-02)
    expect(named(sys, "life-koi")).toBeUndefined();
    // no townsfolk, smoke, flags or herds: the v2 walkway life is retired (the tōrō's Pass-B reflection is its own
    // sibling; the P3-01 kigo drift is one Pass-B draw; P2-B the cove's unprinted washi strips are one instanced draw)
    expect(sys.group.children.length).toBe(7);
    expect(named(sys, "cove-washi-strips")).toBeDefined();
    // P2-B the day's Watch Almanac on the life service: deterministic for the day, struck once
    const life = ctx.services.get("life")!;
    const almanac = life.almanac!;
    expect(almanac.dateKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(life.almanac).toBe(almanac);
    sys.update(frame(1 / 60), ctx);
    const released = ["life-gulls", "life-dolphins", "cove-washi-strips"].map((name) => {
      const dispose = vi.fn();
      named(sys, name)!.addEventListener("dispose", dispose);
      return dispose;
    });
    sys.dispose(ctx);
    for (const dispose of released) expect(dispose).toHaveBeenCalledOnce();
    expect(scene.children).not.toContain(sys.group);
  });

  it("mounts the Koi Lagoon as one opaque Pass-A disc, a tier scope, printing the garden fall's plunge", async () => {
    const { ctx } = context({}, "low");
    const sys = new LifeSystem();
    await sys.init(ctx);
    const disc = named(sys, "life-koi-lagoon") as unknown as THREE.Mesh;
    const mat = disc.material as THREE.ShaderMaterial;
    expect(mat.name).toBe("hb_wb_koi_lagoon");
    expect(mat.userData.wbMrt).toBe(true);
    expect(mat.transparent).toBe(false);
    expect(mat.depthWrite).toBe(true);
    // Low starts on the colour-only program
    expect("HB_LITE" in mat.defines).toBe(true);
    const scopes = [...ctx.tierScopes!];
    expect(scopes.some((s) => s instanceof KoiLagoonSurface)).toBe(true);
    // the disc sits at sea level + the lift, under the lotus pads (+0.07)
    const y = (disc.geometry.getAttribute("position") as THREE.BufferAttribute).getY(0);
    expect(y).toBeCloseTo((world.seaLevel ?? 0) + KOI_LAGOON_LIFT, 6);
    expect(y).toBeLessThan(0.07);
    // the garden fall plunges into the lagoon: its foam rings are the lagoon's to print
    expect((mat.uniforms.uKoiPlunge!.value as THREE.Vector4).z).toBe(1);
    sys.dispose(ctx);
    expect(ctx.tierScopes!.size).toBe(0);
    expect(disc.parent).toBeNull();
  });

  it("tells the ocean the lagoon's footprint while the flat disc is mounted, and clears it on dispose", async () => {
    const { ctx } = context();
    const ocean = (ctx.services as unknown as Map<string, unknown>).get("ocean") as { setKoiLagoon: ReturnType<typeof vi.fn> };
    const sys = new LifeSystem();
    await sys.init(ctx);
    type Island = { id: string; land: Array<{ holes: Array<Array<[number, number]>> }> };
    const hole = (world as unknown as { islands: Island[] }).islands.find((i) => i.id === "stroll-garden")!.land[0].holes[0];
    expect(ocean.setKoiLagoon).toHaveBeenCalledTimes(1);
    expect(ocean.setKoiLagoon).toHaveBeenLastCalledWith(lagoonFrom(hole, world.seaLevel ?? 0));
    sys.dispose(ctx);
    expect(ocean.setKoiLagoon).toHaveBeenCalledTimes(2);
    expect(ocean.setKoiLagoon).toHaveBeenLastCalledWith(null);
    // an ocean without the hook (before the sea learns it) is fine: the call is optional
    const bare = context();
    (bare.ctx.services as unknown as Map<string, unknown>).set("ocean", { coastAt: () => 40, heightAt: () => 0 });
    const other = new LifeSystem();
    await other.init(bare.ctx);
    other.dispose(bare.ctx);
  });

  it("mounts the tōrō's Pass-B reflection as a direct sibling under the life group, never under the MRT lantern mesh", async () => {
    const { ctx } = context();
    const sys = new LifeSystem();
    await sys.init(ctx);
    const toro = (sys as unknown as { toro: ToroNagashi }).toro;
    expect(toro).toBeInstanceOf(ToroNagashi);
    const reflect = (toro as unknown as { reflectMesh?: THREE.Object3D }).reflectMesh;
    expect(reflect).toBeDefined();
    // split-pass safe: Pass B hides the MRT parent, and a child of it would be skipped with it
    expect(reflect!.parent).not.toBe(toro.mesh);
    expect(reflect!.parent).toBe(sys.group);
    expect(toro.mesh.parent).toBe(sys.group);
    sys.dispose(ctx);
    expect(reflect!.parent).toBeNull();
  });

  it("finds the plunge only for a fall that lands inside the lagoon", () => {
    type Island = { id: string; land: Array<{ holes: Array<Array<[number, number]>> }> };
    const hole = (world as unknown as { islands: Island[] }).islands.find((i) => i.id === "stroll-garden")!.land[0].holes[0];
    const l = lagoonFrom(hole)!;
    const garden = world.waterfalls!.find((w) => w.id === "garden")!;
    expect(lagoonPlunge(l, world.waterfalls)).toEqual([garden.bottom[0], garden.bottom[2]]);
    expect(lagoonPlunge(l, world.waterfalls!.filter((w) => w.id !== "garden"))).toBeNull();
    expect(lagoonPlunge(l, undefined)).toBeNull();
  });

  it("exposes the koi-kiss rings and the tōrō state on the life service (frozen under reduced motion)", async () => {
    for (const reduced of [false, true]) {
      const { ctx } = context({}, "high", reduced);
      const sys = new LifeSystem();
      await sys.init(ctx);
      const life = (ctx.services as unknown as Map<string, unknown>).get("life") as LifeService;
      let seen = 0;
      for (let k = 0; k < 40 * 30; k++) {
        sys.update(frame(1 / 30), ctx);
        seen = Math.max(seen, (life.koiRipples ?? []).length);
      }
      expect(seen, `reduced=${reduced}`).toBeLessThanOrEqual(2);
      // 40 s of a moving clock brings a kiss; a held clock never does
      expect(seen > 0).toBe(!reduced);
      expect(life.toro).toEqual({ count: 0, clock: 1, checked: true });
      expect(life.toroDrift).toEqual({ count: 0, clock: 0, releasedAtSec: [] });
      sys.dispose(ctx);
    }
  });

  it("syncs the life wind service from the live DEWS weather on v3", async () => {
    const { ctx } = context();
    const services = ctx.services as unknown as Map<string, unknown>;
    const weatherSea = { value: new THREE.Vector4(0.38, 0.35, 0.8, -0.6) };
    services.set("sky", { shared: { uWeatherSea: weatherSea } });
    services.set("sim", { wind: { strength: 0.8, fromRad: 1.2, veer: 0.25 } });
    const sys = new LifeSystem();
    await sys.init(ctx);
    const life = services.get("life") as { readonly wind: number; readonly windTo: readonly [number, number] };
    expect(life.wind).toBeCloseTo(0.35, 9);
    weatherSea.value.y = 0.9;
    sys.update(frame(1 / 60), ctx);
    expect(life.wind).toBeCloseTo(0.9, 9);
    const to = 1.2 + 0.25 + Math.PI;
    expect(life.windTo[0]).toBeCloseTo(Math.sin(to), 9);
    expect(life.windTo[1]).toBeCloseTo(Math.cos(to), 9);
    // without the sky the sim's wind strength is the fallback
    services.delete("sky");
    sys.update(frame(1 / 60), ctx);
    expect(life.wind).toBeCloseTo(0.8, 9);
    sys.dispose(ctx);
  });

  it("wheels the gulls beside the Pharos, over the Red Passage and the Stroll Garden, never through the tower", () => {
    const circles = archipelagoGullCircles(world);
    expect(circles.length).toBe(3);
    const [px, , pz] = world.pharos!.position;
    // a wheel is ≤ 48 m about a centre jittered ±15 m (gulls.ts startCircle): it must clear a ~12 m tower
    expect(Math.hypot(circles[0].x - px, circles[0].z - pz) - 48 - 15 * Math.SQRT2).toBeGreaterThan(12);
    expect(circles[0].y).toBe(V3_PHAROS_WHEEL[1]);
    expect(circles[0].y).toBeLessThan(world.pharos!.position[1] + 88);
    expect([circles[1].x, circles[1].y, circles[1].z]).toEqual([-6, 26, -40]);
    expect([circles[2].x, circles[2].y, circles[2].z]).toEqual([-112, 24, 96]);
  });

  it("casts the kite above the Pharos tower, the egret and a plover wheel at the Koi Lagoon, the geese and plovers at the Shoals", () => {
    const cast = archipelagoCast(world);
    expect(cast.map((c) => c.role)).toEqual(["tobi", "sagi", "chidori", "kari", "kari", "chidori"]);
    expect(cast.length).toBe(ARCHIPELAGO_GULLS.high);
    const [px, py, pz] = world.pharos!.position;
    // the kite's thermal (r <= 46 m about a centre jittered ±8 m, breathing 12 %) never reaches the tower, and rides above it
    expect(Math.hypot(cast[0]!.at.x - px, cast[0]!.at.z - pz) - 46 * 1.12 - 8 * Math.SQRT2).toBeGreaterThan(12);
    expect(cast[0]!.at.y).toBe(py + V3_KITE_ABOVE);
    expect(cast[0]!.at.y - 2.5).toBeGreaterThan(py + 88);
    type Island = { id: string; land: Array<{ holes: Array<Array<[number, number]>> }> };
    const hole = (world as unknown as { islands: Island[] }).islands.find((i) => i.id === "stroll-garden")!.land[0].holes[0];
    const L = lagoonFrom(hole, world.seaLevel ?? 0)!;
    for (const k of [1, 2]) expect(Math.hypot((cast[k]!.at.x - L.x) / L.rx, (cast[k]!.at.z - L.z) / L.rz), cast[k]!.role).toBeLessThan(1);
    // the egret wades (just over the water), the plovers skim 2-3 m above it
    expect(cast[1]!.at.y - (world.seaLevel ?? 0)).toBeLessThan(1);
    for (const k of [2, 5]) expect(cast[k]!.at.y - (world.seaLevel ?? 0)).toBeLessThanOrEqual(3);
  });

  it("draws at most 6 / 5 / 3 birds by tier (W3-01 M10), the geese included, and holds them still under reduced motion", async () => {
    expect(ARCHIPELAGO_GULLS).toEqual({ high: 6, medium: 5, low: 3 });
    const shownOf = (g: THREE.InstancedMesh) => {
      const e = g.instanceMatrix.array as Float32Array;
      let n = 0;
      for (let i = 0; i < g.count; i++) if (Math.hypot(e[i * 16], e[i * 16 + 1], e[i * 16 + 2]) > 1e-6) n++;
      return n;
    };
    for (const tier of ["high", "medium", "low"] as const) {
      const { ctx } = context({}, tier);
      (ctx.uniforms as unknown as { uNight: { value: number } }).uNight.value = 0;
      const sys = new LifeSystem();
      await sys.init(ctx);
      const g = named(sys, "life-gulls")!;
      expect(g.count).toBe(ARCHIPELAGO_GULLS.high);
      (sys as unknown as { gulls: Gulls }).gulls.passGeese(-2.36);
      let most = 0;
      for (let k = 0; k < 45 * 30; k++) {
        sys.update(frame(1 / 30), ctx);
        most = Math.max(most, shownOf(g));
      }
      expect(most).toBe(ARCHIPELAGO_GULLS[tier]);
      sys.dispose(ctx);
    }
    // reduced motion: the birds settle and hold still, the dolphins stay under, the koi hold their pose
    const { ctx } = context({}, "high", true);
    const sys = new LifeSystem();
    await sys.init(ctx);
    sys.update(frame(1 / 30), ctx);
    const g = named(sys, "life-gulls")!, before = Float32Array.from(g.instanceMatrix.array as Float32Array);
    for (let k = 0; k < 60; k++) sys.update(frame(1 / 30), ctx);
    expect(Array.from(g.instanceMatrix.array as Float32Array)).toEqual(Array.from(before));
    expect(shownOf(g)).toBeLessThanOrEqual(ARCHIPELAGO_GULLS.high);
    expect(named(sys, "life-dolphins")!.visible).toBe(false);
    const lagoon = named(sys, "life-koi-lagoon")!.material as THREE.ShaderMaterial;
    expect(lagoon.uniforms.uKoiT!.value).toBe(0);
    sys.dispose(ctx);
  });

  it("never rolls two dolphin pods within DOLPHIN_MIN_INTERVAL_S (the score's splash waits its turn too)", () => {
    expect(DOLPHIN_MIN_INTERVAL_S).toBeGreaterThanOrEqual(120);
    const site = { x: 0, z: 0, r: 30 };
    for (const seed of [53, 7, 101]) {
      const d = new Dolphins(site, mats, null, seed);
      const starts: number[] = [];
      let was = -1;
      for (let k = 0; k < 1500 * 4; k++) {
        if (k % 40 === 0) d.armSplash();          // the score asking often
        d.update(0.25, true, true, 0);
        const t = d.uniforms.uDolT.value;
        if (was < 0 && t >= 0) starts.push(k * 0.25);
        was = t;
      }
      expect(starts.length, `seed ${seed}`).toBeGreaterThanOrEqual(5);
      for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!, `seed ${seed}`).toBeGreaterThanOrEqual(DOLPHIN_MIN_INTERVAL_S - 0.25);
      d.dispose();
    }
    // no pod at all without the calm gate (a missing or stormy reading), however long
    const off = new Dolphins(site, mats, null, 53);
    let badK = -1, badVal = -1;
    for (let k = 0; k < 600 * 4; k++) {
      off.update(0.25, false, true, 0);
      const v = off.uniforms.uDolT.value;
      if (badK < 0 && v !== -1) { badK = k; badVal = v; }
    }
    expect(badK, `k=${badK} uDolT=${badVal}`).toBe(-1);
    off.dispose();
    // the dev force (?dolphins=now) ignores the cooldown (captures)
    expect(new Dolphins(site, mats, "now").cooldown).toBe(0);
  });

  it("forwards ?dolphins= only in a dev build and only as a supported preview value; otherwise the cooldown holds", async () => {
    expect(dolphinForce("now", true)).toBe("now");
    expect(dolphinForce("3.5", true)).toBe("3.5");
    expect(dolphinForce("0", true)).toBe("0");
    for (const bad of ["", " ", "banana", "NOW", "-2", "1e3", "Infinity", "NaN", "0x10", "3.5s"]) expect(dolphinForce(bad, true), bad).toBeNull();
    for (const v of ["now", "3.5", "banana"]) expect(dolphinForce(v, false), `production ${v}`).toBeNull();
    expect(dolphinForce(null, true)).toBeNull();
    // the constructor ignores an unsupported force too: a pod after a pod still waits the cooldown out
    const site = { x: 0, z: 0, r: 30 };
    for (const force of ["banana", "", "-1"]) {
      const d = new Dolphins(site, mats, force, 53);
      let started = 0, was = -1;
      for (let k = 0; k < 600 * 4 && started < 1; k++) { d.update(0.25, true, true, 0); const t = d.uniforms.uDolT.value; if (was < 0 && t >= 0) started++; was = t; }
      expect(started, force).toBe(1);
      expect(d.cooldown, force).toBeGreaterThan(DOLPHIN_MIN_INTERVAL_S - 30);
      d.dispose();
    }
    // through the life system (the vitest build is a dev build): "now" forwards, an unknown string is dropped
    for (const [search, forced] of [["?dolphins=now", "now"], ["?dolphins=banana", null], ["", null]] as const) {
      vi.stubGlobal("location", { search });
      const { ctx } = context();
      const sys = new LifeSystem();
      await sys.init(ctx);
      const dol = (sys as unknown as { dolphins: { force: string | null } }).dolphins;
      expect(dol.force, search).toBe(forced);
      sys.dispose(ctx);
    }
  });

  it("gates the kigo drift and the dolphins' glint on the RAW current reading too: a live front or a stale reading shuts them at once", async () => {
    const { ctx } = context();
    const services = ctx.services as unknown as Map<string, unknown>;
    (ctx.uniforms as unknown as { uNight: { value: number } }).uNight.value = 0;
    const raw = { level: 0.3 as number | null, band: "CALM" as string | null, stale: false };
    const model = { boats: [], readings: { wrecks: [], weather: raw }, truth: { stress: { state: "current" } } };
    services.set("model", model);
    // the eased weather being shown stays CALM throughout (it lags a live front by tens of seconds)
    services.set("weather", { state: { level: 0.3, band: "CALM" } });
    services.set("readings", { fog: 0 });
    services.set("season", { weights: [1, 0, 0, 0], season: "spring" });
    const sys = new LifeSystem();
    await sys.init(ctx);
    const kigo = (sys as unknown as { kigo: KigoDrift }).kigo;
    const G = (sys as unknown as { dolphins: Dolphins }).dolphins.uniforms.uDolG.value;
    const specks = () => kigo.live.petal + kigo.live.firefly + kigo.live.leaf;
    const settle = () => { for (let k = 0; k < 10 * 30; k++) sys.update(frame(1 / 30), ctx); };
    settle();
    expect(specks()).toBeGreaterThan(0);
    expect(G.w).toBe(1);
    // CALM → DANGER: the raw reading turns, the shown band is still CALM: both off the very next frame
    Object.assign(raw, { level: 3.9, band: "DANGER" });
    sys.update(frame(1 / 30), ctx);
    expect(specks()).toBe(0);
    expect(G.w).toBe(0);
    // back to a fresh CALM: they return
    Object.assign(raw, { level: 0.3, band: "CALM" });
    settle();
    expect(specks()).toBeGreaterThan(0);
    expect(G.w).toBe(1);
    // a stale reading, then a missing one: off at once
    for (const over of [{ stale: true }, { level: null, stale: false }, { band: null, level: 0.3 }] as const) {
      Object.assign(raw, { level: 0.3, band: "CALM", stale: false }, over);
      sys.update(frame(1 / 30), ctx);
      expect(specks(), JSON.stringify(over)).toBe(0);
      expect(G.w, JSON.stringify(over)).toBe(0);
      Object.assign(raw, { level: 0.3, band: "CALM", stale: false });
      settle();
      expect(specks()).toBeGreaterThan(0);
    }
    // no reading at all on the model: closed
    model.readings = { wrecks: [] } as unknown as typeof model.readings;
    sys.update(frame(1 / 30), ctx);
    expect(specks()).toBe(0);
    expect(G.w).toBe(0);
    sys.dispose(ctx);
  });

  it("glints the dolphins' roll crests only in CALM: sun gold by day, moon silver under 0.18 B by night", () => {
    const d = new Dolphins({ x: 0, z: 0, r: 30 }, mats, null, 53);
    const G = d.uniforms.uDolG.value;
    d.update(0.1, true, true, 0, undefined, true, 0);
    expect(G.w).toBe(1);
    d.update(0.1, true, true, 0, undefined, false, 0);     // WATCH: the pod may roll, dull
    expect(G.w).toBe(0);
    d.update(0.1, false, true, 0, undefined, true, 0);     // no pod allowed: no glint either
    expect(G.w).toBe(0);
    d.dispose();
    const luma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    for (const exposure of [0.6, 1, 1.4]) for (const ref of [0.7, WB_FINISHED_BEACON, 1]) {
      const night = dolphinGlint(1, exposure, ref);
      expect(luma(night) * exposure).toBeCloseTo(DOLPHIN_GLINT.nightRung * ref, 9);
      // the glint and the dark back's own (moonlit) value together stay under 0.18 B
      const back = new THREE.Color("#3A4650");
      expect(luma(night) * exposure + luma(back) * 0.5).toBeLessThanOrEqual(0.18 * ref);
      expect(luma(dolphinGlint(0, exposure, ref)) * exposure).toBeCloseTo(DOLPHIN_GLINT.dayLuma, 9);
    }
    for (const hex of [DOLPHIN_GLINT.sun, DOLPHIN_GLINT.moon]) { expect(inWarmHueGuard(hex), hex).toBe(false); expect(isAlarmScarlet(hex), hex).toBe(false); }
  });

  it("rolls the dolphins only in the Red Passage's open water, clear of the islands and the Heptastadion piers", () => {
    const W = V3_DOLPHIN_WATER;
    // the Red Passage zone (x -50..60) and short of the Heptastadion's piers (~z 60-85)
    expect(W.x0).toBeGreaterThanOrEqual(-50);
    expect(W.x1).toBeLessThanOrEqual(60);
    expect(W.z1).toBeLessThan(40);
    for (const island of world.islands ?? []) for (const [x, z] of island.land[0].outer)
      expect(x > W.x0 && x < W.x1 && z > W.z0 && z < W.z1, island.id).toBe(false);
    for (const b of world.bridges ?? []) for (const p of b.piers) for (const [x, z] of p.outer)
      expect(x > W.x0 - 5 && x < W.x1 + 5 && z > W.z0 - 5 && z < W.z1 + 5, b.id).toBe(false);
  });

  it("sets tōrō-nagashi adrift only on a wrecked coin's anniversary", async () => {
    const today = new Date();
    const mm = String(today.getMonth() + 1).padStart(2, "0"), dd = String(today.getDate()).padStart(2, "0");
    const quiet = context({}, "high", false, [{ id: "gone", deathDate: "2020-01" }]);
    const a = new LifeSystem();
    await a.init(quiet.ctx);
    a.update(frame(1 / 60), quiet.ctx);
    const none = named(a, "cove-toro-nagashi")!;
    expect(none.count).toBe(0);
    expect(none.visible).toBe(false);
    const remembered = context({}, "high", false, [{ id: "gone", deathDate: `${today.getFullYear() - 2}-${mm}-${dd}` }]);
    const b = new LifeSystem();
    await b.init(remembered.ctx);
    b.update(frame(1 / 60), remembered.ctx);
    const lit = named(b, "cove-toro-nagashi")!;
    expect(lit.count).toBe(3);
    expect(lit.visible).toBe(true);
  });
});
