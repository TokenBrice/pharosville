import { describe, expect, it, vi } from "vitest";
import { MOMENT_DURATION_MS } from "../model/moments";
import * as THREE from "three";
import type { EngineContext } from "../engine/types";
import type { HarbourLayout } from "../layout/types";
import layoutJson from "../data/layout.json";
import { inWarmHueGuard, isAlarmScarlet, NIGHT_LUMINANCE_LADDER, WB_FINISHED_BEACON } from "../world/woodblock-palette";
import { FLARE_HEX, flareGain, MomentsStage, flareAt, reefBeacon } from "./moments-stage";

describe("depeg moment: the reef beacon flares", () => {
  it("flares three times, then is dark, well inside the depeg moment", () => {
    const peaks = [0.55, 2.75, 4.95].map(flareAt);
    for (const p of peaks) expect(p).toBeGreaterThan(0.99);
    expect(flareAt(-1)).toBe(0);
    expect(flareAt(1.5)).toBe(0);
    expect(flareAt(6.7)).toBe(0);
    expect(6.6 * 1000).toBeLessThanOrEqual(MOMENT_DURATION_MS.depeg!);
  });
});

it("ends an active flare immediately on reduction and does not replay it on resume", () => {
  const stage = new MomentsStage(), material = new THREE.SpriteMaterial(), flare = new THREE.Sprite(material);
  const current = { event: { kind: "depeg" }, startMs: 0, endMs: 15000 };
  const motion = { reduced: false };
  const ctx = { services: new Map<string, unknown>([["motion", motion], ["events", { current }]]), uniforms: { uNight: { value: 1 } } } as unknown as EngineContext;
  Object.assign(stage, { flare, flareMat: material });
  stage.update({ delta: 0.1, elapsed: 0.55, nowMs: 550 }, ctx);
  expect(flare.visible).toBe(true); expect(material.color.r).toBeGreaterThan(0);
  motion.reduced = true; stage.update({ delta: 0.1, elapsed: 0.6, nowMs: 600 }, ctx);
  expect(flare.visible).toBe(false);
  motion.reduced = false; stage.update({ delta: 0.1, elapsed: 2.75, nowMs: 2750 }, ctx);
  expect(flare.visible).toBe(false);
  material.dispose();
});

describe("VIS-SYNC-01 the v3 reef beacon (the depeg flare is live on the real layout)", () => {
  const layout = layoutJson as unknown as HarbourLayout;

  it("finds the beacon on v3, which carries no zones.shoals.rocks: the tallest far-rim reef stack", async () => {
    expect(layout.version).toBe(3);
    expect(layout.zones.shoals?.rocks).toBeUndefined();
    const beacon = reefBeacon(layout)!;
    expect(beacon).not.toBeNull();
    const shoals = layout.landmarks.find((l) => l.id === "shoals")!.position;
    const { REEF_STACKS } = await import("../../../scripts/harbour/archipelago/world");
    const tallest = REEF_STACKS.reduce((a, s) => (s[3] > a[3] ? s : a));
    const b = tallest[0] * Math.PI / 180;
    expect(beacon[0]).toBeCloseTo(shoals[0] + tallest[1] * Math.cos(b), 1);
    expect(beacon[2]).toBeCloseTo(shoals[2] + tallest[1] * Math.sin(b), 1);
    // its fire bowl stands above the stack's crown
    expect(beacon[1]).toBeGreaterThan(tallest[3]);
  });

  it("keeps the legacy 4 m beacon rock, else the largest rock, and is null with no Shoals", () => {
    const rocks = (r: number[][]) => ({ ...layout, zones: { ...layout.zones, shoals: { ...layout.zones.shoals!, rocks: r } } });
    expect(reefBeacon(rocks([[1, 2, 3], [5, 6, 4], [9, 9, 9]]))).toEqual([5, 6.1, 6]);
    expect(reefBeacon(rocks([[1, 2, 3], [9, 8, 5]]))).toEqual([9, 6.1, 8]);
    expect(reefBeacon({ ...layout, landmarks: [] })).toBeNull();
    expect(reefBeacon(null)).toBeNull();
  });

  it("mounts the flare on v3 and lights it through a depeg moment (reduced motion off)", () => {
    const stage = new MomentsStage(), scene = new THREE.Scene();
    const current = { event: { kind: "depeg" }, startMs: 0, endMs: 15000 };
    const ctx = {
      scene, services: new Map<string, unknown>([["layout", layout], ["motion", { reduced: false }], ["events", { current }]]),
      uniforms: { uNight: { value: 1 } },
    } as unknown as EngineContext;
    stage.init(ctx);
    const flare = scene.getObjectByName("moments-reef-flare") as THREE.Sprite;
    expect(flare).toBeDefined();
    stage.update({ delta: 0.1, elapsed: 0.55, nowMs: 550 }, ctx);
    expect(flare.visible).toBe(true);
    const mat = flare.material, tex = mat.map as THREE.DataTexture;
    expect(mat.blendEquation).toBe(THREE.MaxEquation);
    const { data, width, height } = tex.image;
    if (!data) throw new Error("Missing glow texture data");
    for (const i of [0, width - 1, width * (height - 1), width * height - 1]) {
      expect(Array.from(data.slice(i * 4, i * 4 + 4))).toEqual([0, 0, 0, 0]);
    }
    const y = () => 0.2126 * mat.color.r + 0.7152 * mat.color.g + 0.0722 * mat.color.b;
    const peak = NIGHT_LUMINANCE_LADDER.civicDataFire * WB_FINISHED_BEACON;
    expect(y()).toBeCloseTo(peak, 6);
    for (const ms of [825, 1100]) {
      stage.update({ delta: 0.1, elapsed: ms / 1000, nowMs: ms }, ctx);
      expect(mat.opacity).toBe(1);
      expect(y()).toBeCloseTo(peak * flareAt(ms / 1000), 6);
    }
    stage.update({ delta: 0.1, elapsed: 7, nowMs: 7000 }, ctx);
    expect(flare.visible).toBe(false);
    stage.dispose(ctx);
  });

  it("is warm white, never scarlet, and at night prints on the civic data fire's rung, never past it", () => {
    expect(isAlarmScarlet(FLARE_HEX)).toBe(false);
    expect(inWarmHueGuard(FLARE_HEX)).toBe(false);
    const lin = new THREE.Color(FLARE_HEX), luma = 0.2126 * lin.r + 0.7152 * lin.g + 0.0722 * lin.b;
    for (const exposure of [0.8, 1, 1.34, 2]) {
      const core = 0.9 * luma * flareGain(1, exposure, WB_FINISHED_BEACON) * exposure;
      expect(core).toBeCloseTo(NIGHT_LUMINANCE_LADDER.civicDataFire * WB_FINISHED_BEACON, 6);
      expect(core).toBeLessThan(NIGHT_LUMINANCE_LADDER.selectedShip * WB_FINISHED_BEACON);
    }
    expect(flareGain(0, 1.34, WB_FINISHED_BEACON)).toBe(1);
  });
});

describe("P2-B the complete Market Liturgy", async () => {
  const M = await import("./moments-stage");
  const { KARAZURI_PAPER, KARAZURI_SHADE } = await import("./karazuri");
  const layout = layoutJson as unknown as HarbourLayout;
  const setup = (current: unknown, o: { reduced?: boolean; night?: number; life?: unknown } = {}) => {
    const stage = new MomentsStage(), scene = new THREE.Scene();
    const events = { current, book: [], version: 0 };
    const motion = { reduced: o.reduced ?? false };
    const services = new Map<string, unknown>([["layout", layout], ["motion", motion], ["events", events]]);
    if (o.life) services.set("life", o.life);
    const ctx = { scene, services, uniforms: { uNight: { value: o.night ?? 0 }, uSunDir: { value: new THREE.Vector3(0.5, 0.6, 0.3) } } } as unknown as EngineContext;
    stage.init(ctx);
    const at = (ms: number) => stage.update({ delta: 0.05, elapsed: ms / 1000, nowMs: ms }, ctx);
    const shown = (name: string) => (scene.getObjectByName(name)?.visible ?? false);
    return { stage, scene, ctx, events, motion, at, shown };
  };
  const moment = (kind: string, extra: Record<string, unknown> = {}) => ({ event: { kind, ...extra }, startMs: 0, endMs: 20000 });

  it("keeps every rite pigment out of the One Scarlet and the warm-hue guard", () => {
    for (const hex of [M.MINT_FIRE_HEX, M.BURN_FIRE_HEX, M.COLLAR_HEX, M.COVE_LANTERN_HEX, M.PLOVER_HEX, M.COVE_MIST_HEX, KARAZURI_PAPER, KARAZURI_SHADE]) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), hex).toBe(false);
    }
  });

  it("puts each rite light exactly on its Law 4 rung at night, the collar under the beam and the fire", () => {
    const L = NIGHT_LUMINANCE_LADDER;
    for (const [rung, hex, peak] of [[L.civicDataFire, M.MINT_FIRE_HEX, 0.85], [L.lanternHousing, M.COLLAR_HEX, 0.7], [L.toro, M.COVE_LANTERN_HEX, 0.9]] as const) {
      const c = new THREE.Color(hex), luma = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      for (const exp of [0.8, 1.34]) expect(peak * luma * M.rungGain(1, rung, luma, peak, exp, WB_FINISHED_BEACON) * exp).toBeCloseTo(rung * WB_FINISHED_BEACON, 6);
      expect(M.rungGain(0, rung, luma, peak, 1.34, WB_FINISHED_BEACON)).toBe(1);
    }
    expect(L.lanternHousing).toBeLessThan(L.beamShaft);
    expect(L.toro).toBeLessThan(L.civicDataFire);
  });

  it("lifts the plovers off the reef, climbing and widening, gone by the rite's end", () => {
    const a = Array.from(M.ploverAt(0, 1)), b = Array.from(M.ploverAt(0, 8));
    expect(b[1]).toBeGreaterThan(a[1]);
    expect(Math.hypot(b[0], b[2])).toBeGreaterThan(Math.hypot(a[0], a[2]));
    expect(M.ploverAt(0, M.PLOVER_LIFT_S)[4]).toBe(0);
    expect(M.ploverAt(3, 0)[4]).toBe(0);
    expect(M.PLOVER_LIFT_S * 1000).toBeLessThanOrEqual(MOMENT_DURATION_MS.recovery ?? 20000);
    // the fires answer each other and rest inside their rite; the collar breathes twice; the cove comes and goes
    expect(M.firesAt(0.3, true)).toBe(0);
    expect(M.firesAt(0.3)).toBeGreaterThan(0);
    expect(M.firesAt(M.FIRES_S)).toBe(0);
    expect(M.collarAt(M.COLLAR_S / 4)).toBeCloseTo(1, 6);
    expect(M.coveAt(0)).toBe(0);
    expect(M.coveAt(M.COVE_S)).toBe(0);
  });

  it("scales both opposing fires to the data-fire rung in RGB", () => {
    const s = setup(moment("flow-hour", { sides: "both" }), { night: 1 });
    for (const [name, ms] of [["mint", 3200], ["burn", 3800]] as const) {
      s.at(ms);
      const mat = (s.scene.getObjectByName(`moments-${name}-fire`) as THREE.Sprite).material;
      const { r, g, b } = mat.color;
      expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeCloseTo(NIGHT_LUMINANCE_LADDER.civicDataFire * WB_FINISHED_BEACON, 6);
      expect(mat.opacity).toBe(1);
    }
    s.stage.dispose(s.ctx);
  });

  it("stages each kind's rite on the real layout, and only the side(s) of the flows that surged", () => {
    const burn = setup(moment("flow-hour", { sides: "burn" }));
    burn.at(2000);
    expect(burn.shown("moments-burn-fire")).toBe(true);
    expect(burn.shown("moments-mint-fire")).toBe(false);
    burn.stage.dispose(burn.ctx);
    const both = setup(moment("flow-hour", { sides: "both" }));
    both.at(2000);
    expect(both.shown("moments-burn-fire") && both.shown("moments-mint-fire")).toBe(true);
    both.stage.dispose(both.ctx);
    // an event without its sides (never invented): no fire
    const none = setup(moment("flow-hour"));
    none.at(2000);
    expect(none.shown("moments-burn-fire") || none.shown("moments-mint-fire")).toBe(false);
    none.stage.dispose(none.ctx);
    const rec = setup(moment("recovery"));
    rec.at(3000);
    expect(rec.shown("moments-chidori-lift")).toBe(true);
    const disposed = vi.fn();
    rec.stage["plovers"]!.addEventListener("dispose", disposed);
    rec.stage.dispose(rec.ctx);
    expect(disposed).toHaveBeenCalledOnce();
    const psi = setup(moment("psi-band"));
    psi.at(2000);
    expect(psi.shown("moments-pharos-collar")).toBe(true);
    psi.stage.dispose(psi.ctx);
    const death = setup(moment("death"));
    death.at(4000);
    expect(death.shown("moments-cove-lantern") && death.shown("moments-cove-mist")).toBe(true);
    death.stage.dispose(death.ctx);
  });

  it("ends a rite the frame its moment is no longer current (ended or voided by re-validation)", () => {
    const s = setup(moment("recovery"));
    s.at(2000);
    expect(s.shown("moments-chidori-lift")).toBe(true);
    s.events.current = null;
    s.at(2100);
    expect(s.shown("moments-chidori-lift")).toBe(false);
    s.at(3000);
    expect(s.shown("moments-chidori-lift")).toBe(false);
    s.stage.dispose(s.ctx);
  });

  it("stages nothing under reduced motion and replays nothing on resume", () => {
    const s = setup(moment("death"), { reduced: true });
    s.at(4000);
    for (const n of ["moments-cove-lantern", "moments-cove-mist", "life-karazuri"]) expect(s.shown(n), n).toBe(false);
    s.motion.reduced = false;
    s.at(5000);
    expect(s.shown("moments-cove-lantern")).toBe(false);
    s.stage.dispose(s.ctx);
  });

  it("holds the cove ceremony once a visit on an exact-date anniversary, after arrival and between moments", () => {
    const life = { toroPlan: { groups: [{ date: "2020-12-20", years: 6, coins: [{ id: "x", symbol: "X" }] }], lanterns: 3, washi: [] } };
    const s = setup(null, { life });
    s.at(0);
    s.at(10_000);
    expect(s.shown("moments-cove-lantern")).toBe(false);
    s.at(M.ANNIVERSARY_DELAY_MS + 3000);
    s.at(M.ANNIVERSARY_DELAY_MS + 6000);
    expect(s.shown("moments-cove-lantern")).toBe(true);
    s.at(M.ANNIVERSARY_DELAY_MS + 60_000);
    s.at(M.ANNIVERSARY_DELAY_MS + 64_000);
    expect(s.shown("moments-cove-lantern")).toBe(false);
    s.at(M.ANNIVERSARY_DELAY_MS + 200_000);
    s.at(M.ANNIVERSARY_DELAY_MS + 205_000);
    expect(s.shown("moments-cove-lantern")).toBe(false);
    s.stage.dispose(s.ctx);
    // no anniversary in the record: no ceremony
    const quiet = setup(null, { life: { toroPlan: { groups: [], lanterns: 0, washi: [] } } });
    quiet.at(0); quiet.at(M.ANNIVERSARY_DELAY_MS + 5000);
    expect(quiet.shown("moments-cove-lantern")).toBe(false);
    quiet.stage.dispose(quiet.ctx);
  });
});
