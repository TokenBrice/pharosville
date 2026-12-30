import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { HarbourMaterials } from "../world/materials";
import { BIRD_ROLES, type BirdSlot, Gulls } from "./gulls";

const mats = { kit: () => new THREE.MeshStandardMaterial(), track: () => undefined } as unknown as HarbourMaterials;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe("P3-02 the archipelago's cast (chidori, sagi, tobi, kari) in the one gull draw", () => {
  const home = { tobi: V(60, 140, 70), sagi: V(-20, 0.5, 30), chidori: V(-15, 2.2, 30), kari: V(80, 72, -40), shoal: V(80, 2.8, -40) };
  const cast: BirdSlot[] = [
    { role: "tobi", at: home.tobi }, { role: "sagi", at: home.sagi }, { role: "chidori", at: home.chidori },
    { role: "kari", at: home.kari }, { role: "kari", at: home.kari }, { role: "chidori", at: home.shoal },
  ];
  const make = () => new Gulls(cast, mats);
  const scaleOf = (g: Gulls, i: number) => { const e = g.mesh.instanceMatrix.array as Float32Array; return Math.hypot(e[i * 16], e[i * 16 + 1], e[i * 16 + 2]); };
  const posOf = (g: Gulls, i: number) => { const e = g.mesh.instanceMatrix.array as Float32Array; return V(e[i * 16 + 12], e[i * 16 + 13], e[i * 16 + 14]); };
  const shown = (g: Gulls) => { let n = 0; for (let i = 0; i < g.mesh.count; i++) if (scaleOf(g, i) > 1e-6) n++; return n; };
  const run = (g: Gulls, seconds: number, o: { moving?: boolean; share?: number; night?: number; each?: () => void } = {}) => {
    for (let k = 0; k < seconds * 30; k++) { g.update(1 / 30, o.moving ?? true, o.share ?? 1, o.night ?? 0); o.each?.(); }
  };

  it("casts its roles through the existing bird kit (no new kind, no GLB): kinds, scales and never more than 6 out", () => {
    const g = make();
    expect(g.mesh.count).toBe(6);
    expect(g.mesh.instanceMatrix.count).toBe(6);
    expect(Array.from(g.mesh.geometry.getAttribute("aKind").array)).toEqual(cast.map((c) => BIRD_ROLES[c.role].kind));
    for (const r of Object.values(BIRD_ROLES)) expect([0, 2, 3, 4]).toContain(r.kind);
    run(g, 6);
    // by day: the kite, the egret and both plover wheels; the geese only on their passage
    expect(scaleOf(g, 0)).toBeCloseTo(BIRD_ROLES.tobi.scale, 2);
    expect(scaleOf(g, 1)).toBeCloseTo(BIRD_ROLES.sagi.scale, 2);
    expect(scaleOf(g, 2)).toBeCloseTo(BIRD_ROLES.chidori.scale, 2);
    expect(scaleOf(g, 3)).toBe(0);
    expect(g.geeseOut).toBe(false);
    let most = 0;
    g.passGeese(-2.36);
    expect(g.geeseOut).toBe(true);
    run(g, 90, { each: () => { most = Math.max(most, shown(g)); } });
    expect(most).toBe(6);
    expect(g.geeseOut).toBe(false);
    expect(scaleOf(g, 3)).toBe(0);
    // a tier share draws only the first slots (5 / 6, 3 / 6): never past it
    for (const [share, cap] of [[5 / 6, 5], [3 / 6, 3]] as const) {
      const t = make();
      t.passGeese(-2.36);
      let maxShown = 0;
      run(t, 80, { share, each: () => { maxShown = Math.max(maxShown, shown(t)); } });
      expect(maxShown, `share ${share}`).toBeLessThanOrEqual(cap);
    }
  });

  it("keeps the plovers low over their water, the kite high on its thermal and the egret at its stand", () => {
    const g = make();
    let kiteLow = Infinity, ploverFar = 0, ploverHigh = -Infinity, ploverLow = Infinity;
    run(g, 240, {
      each: () => {
        const k = posOf(g, 0), p = posOf(g, 2);
        kiteLow = Math.min(kiteLow, k.y);
        ploverFar = Math.max(ploverFar, Math.hypot(p.x - home.chidori.x, p.z - home.chidori.z));
        ploverHigh = Math.max(ploverHigh, p.y); ploverLow = Math.min(ploverLow, p.y);
      },
    });
    expect(kiteLow).toBeGreaterThan(home.tobi.y - 3);
    expect(ploverFar).toBeLessThan(10);
    expect(ploverLow).toBeGreaterThan(home.chidori.y - 0.5);
    expect(ploverHigh).toBeLessThan(home.chidori.y + 3);
    // the plovers beat fast and small, the kite hardly at all
    expect(BIRD_ROLES.chidori.rate).toBeGreaterThan(BIRD_ROLES.tobi.rate * 4);
    expect(BIRD_ROLES.tobi.flap).toBeLessThan(0.05);
  });

  it("under reduced motion the egret stands, the kite holds still and the plovers and geese are hidden", () => {
    const g = make();
    run(g, 40);
    g.passGeese(-2.36);
    run(g, 30);
    run(g, 1 / 30, { moving: false });
    const before = Float32Array.from(g.mesh.instanceMatrix.array as Float32Array);
    run(g, 5, { moving: false });
    expect(Array.from(g.mesh.instanceMatrix.array as Float32Array)).toEqual(Array.from(before));
    expect(g.geeseOut).toBe(false);
    for (const i of [2, 3, 4, 5]) expect(scaleOf(g, i), `slot ${i}`).toBe(0);
    expect(posOf(g, 1).distanceTo(home.sagi)).toBeLessThan(1e-6);
    expect(scaleOf(g, 1)).toBeGreaterThan(1);
    expect(scaleOf(g, 0)).toBeGreaterThan(1);
    // no flap at all while held
    const w = g.mesh.geometry.getAttribute("aWing").array as Float32Array;
    for (let i = 0; i < 6; i++) expect(w[i * 4]).toBe(0);
    // geese asked for under reduced motion never set out
    g.passGeese(-2.36);
    run(g, 1, { moving: false });
    expect(g.geeseOut).toBe(false);
  });

  it("restores the stationary kite at daybreak under reduced motion", () => {
    const g = make();
    run(g, 1, { moving: false, night: 1 });
    expect(scaleOf(g, 0)).toBe(0);
    run(g, 1 / 30, { moving: false, night: 0 });
    expect(scaleOf(g, 0)).toBeCloseTo(BIRD_ROLES.tobi.scale, 2);
    g.dispose();
  });

  it("roosts by night: the kite and the plovers gone, the egret on its stand", () => {
    const g = make();
    run(g, 180, { night: 1 });
    expect([0, 2, 5].map((i) => scaleOf(g, i))).toEqual([0, 0, 0]);
    expect(scaleOf(g, 1)).toBeCloseTo(BIRD_ROLES.sagi.scale, 2);
    expect(posOf(g, 1).distanceTo(home.sagi)).toBeLessThan(1e-6);
  });
});

describe("P2-B the dusk roost wave (birds settle as the lamps kindle)", () => {
  const near = V(-15, 2.2, 30), far = V(300, 2.8, -40);
  const cast: BirdSlot[] = [{ role: "chidori", at: near }, { role: "chidori", at: far }, { role: "tobi", at: V(60, 140, 70) }];
  const scaleOf = (g: Gulls, i: number) => { const e = g.mesh.instanceMatrix.array as Float32Array; return Math.hypot(e[i * 16], e[i * 16 + 1], e[i * 16 + 2]); };
  const run = (g: Gulls, seconds: number, moving = true) => { for (let k = 0; k < seconds * 30; k++) g.update(1 / 30, moving, 1, 0.3); };

  it("the plovers whose shore has kindled go to roost while the ones ahead of the round still wheel", () => {
    const g = new Gulls(cast, mats);
    // the round has reached the near shore (and the kite's home), not yet the far one
    g.settleAt = (x) => (x < 100 ? 1 : 0);
    run(g, 8);
    expect(scaleOf(g, 0)).toBe(0);
    expect(scaleOf(g, 1)).toBeCloseTo(BIRD_ROLES.chidori.scale, 2);
    expect(scaleOf(g, 2)).toBe(0);
    // and the round moves on: the far plovers follow
    g.settleAt = () => 1;
    run(g, 8);
    expect(scaleOf(g, 1)).toBe(0);
  });

  it("without a cue the night clock alone decides (nothing is invented ahead of the lamps)", () => {
    const g = new Gulls(cast, mats);
    g.settleAt = null;
    run(g, 8);
    expect(scaleOf(g, 0)).toBeCloseTo(BIRD_ROLES.chidori.scale, 2);
    g.settleAt = () => 0;
    run(g, 2);
    expect(scaleOf(g, 1)).toBeCloseTo(BIRD_ROLES.chidori.scale, 2);
  });

  it("is static under reduced motion: the flocks are already hidden, every wing still", () => {
    const g = new Gulls(cast, mats);
    g.settleAt = () => 0.2;
    run(g, 1, false);
    const a = Float32Array.from(g.mesh.instanceMatrix.array as Float32Array);
    g.settleAt = () => 1;
    run(g, 1, false);
    expect(Array.from(g.mesh.instanceMatrix.array as Float32Array)).toEqual(Array.from(a));
    expect(scaleOf(g, 0)).toBe(0);
  });
});
