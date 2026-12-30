import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { HarbourMaterials } from "../world/materials";
import { BIRD_ROLES, type BirdSlot, CRANES, DOVES, Gulls, STARLINGS, type GullSites } from "./gulls";

const mats = { kit: () => new THREE.MeshStandardMaterial(), track: () => undefined } as unknown as HarbourMaterials;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
function sites(score = true): GullSites {
  return {
    circles: [V(0, 20, 0)], perches: [V(5, 3, 5), V(-5, 3, -5)], squares: [V(10, 2, 10)],
    roost: score ? V(-60, 26.5, -201.5) : null,
    skies: score ? { cranes: V(3, 70, 14), murmur: V(-195, 40, 100), murmurFrom: V(-365, 148, -160), murmurTo: V(-195, 2, 100) } : null,
  };
}
const fly = (g: Gulls, seconds: number, moving = true) => { for (let k = 0; k < seconds * 60; k++) g.update(1 / 60, moving, 1); };

describe("the score's birds in the gull draw", () => {
  it("adds no instance to draw while nothing flies (and none at all with the score off)", () => {
    const on = new Gulls(sites(), mats, 14), off = new Gulls(sites(false), mats, 14);
    fly(on, 1); fly(off, 1);
    expect(on.mesh.count).toBe(off.mesh.count);
    expect(off.mesh.instanceMatrix.count).toBe(off.mesh.count);
    expect(on.mesh.instanceMatrix.count).toBe(off.mesh.count + DOVES + CRANES + STARLINGS);
    on.liftDoves(); on.fly(-Math.PI / 4); on.murmur(); off.liftDoves(); off.fly(0); off.murmur();
    fly(off, 1);
    expect(off.dovesOut || off.skyOut).toBe(false);
    expect(off.mesh.count).toBe(on.mesh.count);
  });

  it("the doves fly about half a minute from the tower and come home", () => {
    const g = new Gulls(sites(), mats, 14), base = g.mesh.count;
    g.liftDoves(); fly(g, 10);
    expect(g.dovesOut).toBe(true);
    expect(g.mesh.count).toBe(base + DOVES);
    // circling the tower within ~30 m, above it
    const e = g.mesh.instanceMatrix.array as Float32Array;
    for (let k = 0; k < DOVES; k++) {
      const o = (base + k) * 16;
      expect(Math.hypot(e[o + 12] + 60, e[o + 14] + 201.5)).toBeLessThan(30);
      expect(e[o + 13]).toBeGreaterThan(26.5);
    }
    fly(g, 25);
    expect(g.dovesOut).toBe(false);
    expect(g.mesh.count).toBe(base);
  });

  it("nothing flies under reduced motion / Still world: the doves are home and the skies clear at once", () => {
    const g = new Gulls(sites(), mats, 14), base = g.mesh.count;
    g.liftDoves(); g.fly(-Math.PI / 4); g.murmur(); fly(g, 5);
    expect(g.mesh.count).toBe(base + DOVES + CRANES + STARLINGS);
    fly(g, 0.1, false);
    expect(g.dovesOut || g.skyOut).toBe(false);
    expect(g.mesh.count).toBe(base);
  });

  it("the crane V and the murmuration each run their course and end", () => {
    const g = new Gulls(sites(), mats, 14), base = g.mesh.count;
    g.fly(-Math.PI / 4); fly(g, 30);
    expect(g.skyOut).toBe(true);
    expect(g.mesh.count).toBe(base + DOVES + CRANES);      // the resting doves below are collapsed
    const e = g.mesh.instanceMatrix.array as Float32Array;
    for (let k = 0; k < DOVES * 16; k++) expect(e[base * 16 + k]).toBe(0);
    fly(g, 70);
    expect(g.skyOut).toBe(false);
    g.murmur(); fly(g, 101);
    expect(g.skyOut).toBe(false);
    expect(g.mesh.count).toBe(base);
  });
});

describe("P3-02 the archipelago's cast (chidori, sagi, tobi, kari) in the one gull draw", () => {
  const home = { tobi: V(60, 140, 70), sagi: V(-20, 0.5, 30), chidori: V(-15, 2.2, 30), kari: V(80, 72, -40), shoal: V(80, 2.8, -40) };
  const cast: BirdSlot[] = [
    { role: "tobi", at: home.tobi }, { role: "sagi", at: home.sagi }, { role: "chidori", at: home.chidori },
    { role: "kari", at: home.kari }, { role: "kari", at: home.kari }, { role: "chidori", at: home.shoal },
  ];
  const make = () => new Gulls({ circles: [V(0, 20, 0)], perches: [V(5, 3, 5)], cast }, mats, 6);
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
    for (const r of Object.values(BIRD_ROLES)) expect([0, 1, 2, 3, 4]).toContain(r.kind);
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

  it("enforces the sky's one bird budget (maxShown 6): the cast, the geese and any other flock together never pass it", () => {
    // a cast of 6 beside swallows, doves and the rare skies: on every tier share, by day and at dusk, with the geese and
    // every score flock out, at most 6 birds are drawn in any frame
    for (const share of [1, 5 / 6, 3 / 6]) {
      const g = new Gulls({ ...sites(), cast, maxShown: 6 }, mats, 6);
      g.passGeese(-2.36); g.liftDoves(); g.fly(-Math.PI / 4); g.murmur();
      let maxShown = 0;
      for (let k = 0; k < 90 * 30; k++) {
        g.update(1 / 30, true, share, 0, 1);
        maxShown = Math.max(maxShown, shown(g));
      }
      expect(maxShown, `share ${share}`).toBe(6);
    }
    // the cap keeps the first in instance order: the cast before the swallows and the score's flocks
    const g = new Gulls({ ...sites(), cast, maxShown: 6 }, mats, 6);
    g.liftDoves();
    run(g, 6);
    for (const i of [0, 1, 2]) expect(scaleOf(g, i), `slot ${i}`).toBeGreaterThan(0);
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
    const g = new Gulls({ circles: [V(0, 20, 0)], perches: [V(5, 3, 5)], cast }, mats, 3);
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
    const g = new Gulls({ circles: [V(0, 20, 0)], perches: [V(5, 3, 5)], cast }, mats, 3);
    g.settleAt = null;
    run(g, 8);
    expect(scaleOf(g, 0)).toBeCloseTo(BIRD_ROLES.chidori.scale, 2);
    g.settleAt = () => 0;
    run(g, 2);
    expect(scaleOf(g, 1)).toBeCloseTo(BIRD_ROLES.chidori.scale, 2);
  });

  it("is static under reduced motion: the flocks are already hidden, every wing still", () => {
    const g = new Gulls({ circles: [V(0, 20, 0)], perches: [V(5, 3, 5)], cast }, mats, 3);
    g.settleAt = () => 0.2;
    run(g, 1, false);
    const a = Float32Array.from(g.mesh.instanceMatrix.array as Float32Array);
    g.settleAt = () => 1;
    run(g, 1, false);
    expect(Array.from(g.mesh.instanceMatrix.array as Float32Array)).toEqual(Array.from(a));
    expect(scaleOf(g, 0)).toBe(0);
  });
});
