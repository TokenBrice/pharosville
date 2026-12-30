import { describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { inZone, polylineUnderBridges } from "./bridges";
import { ARCH_SPAN_ID, makeArchipelagoLayout } from "./archipelago-fixture";
import { blockedHops, buildLaneGraph, buildSimLayout, profileFor, routeNodesAvoiding } from "./layout-graph";
import { loadCoast } from "./test-coast";

const segDist = (x: number, z: number, ax: number, az: number, bx: number, bz: number) => {
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
};

describe("the Shoals' extra anchorage (v3)", () => {
  it.each([["fixture", null], ["shipped", layoutJson as unknown as HarbourLayout]] as const)("keeps %s spots off the routed lanes, conflict zones and bridges", async (_, shipped) => {
    const layout = shipped ?? makeArchipelagoLayout();
    const L = buildSimLayout(layout, shipped ? await loadCoast(layout) : null), g = L.graph;
    const extra = L.slots.filter((s) => s.id.startsWith("shoals/x"));
    expect(extra.length).toBeGreaterThan(0);
    for (const s of extra) {
      let d = Infinity;
      for (const hop of g.hopMeta!.keys()) {
        const a = Math.floor(hop / g.n), b = hop % g.n;
        d = Math.min(d, segDist(s.x, s.z, g.x[a], g.z[a], g.x[b], g.z[b]));
      }
      expect(d, s.id).toBeGreaterThanOrEqual(30);
      expect(L.zones!.some((zn) => inZone(zn, s.x, s.z, L.loa.medium / 2 + s.swing)), s.id).toBe(false);
      expect(polylineUnderBridges(L.bridges!, [[s.x, s.z], [s.x, s.z]], L.loa.medium / 2 + s.swing), s.id).toBe(false);
    }
  });
});

describe("a zone gate's short cut (v3)", () => {
  // through traffic between H1 and H4 passes the Shoals' gate: the short cut joins H1 > SH-gate to SH-gate > H4
  const cut = (first: object, second: object) => {
    const layout = makeArchipelagoLayout();
    Object.assign(layout.lanesV3!.find((e) => e.id === "H1>SH-gate")!, first);
    Object.assign(layout.lanesV3!.find((e) => e.id === "SH-gate>H4")!, second);
    const g = buildLaneGraph(layout), k = g.hopMeta!.get(g.index.get("H1")! * g.n + g.index.get("H4")!);
    // every hop has its metadata, short cuts included: none can dodge a class mask or a reservation
    g.adj!.forEach((out, a) => { for (const [b] of out) expect(g.hopMeta!.has(a * g.n + b), `${g.ids[a]}>${g.ids[b]}`).toBe(true); });
    return k == null ? null : g.meta![k];
  };

  it("carries the restrictions of both lanes it joins", () => {
    expect(cut({ widthM: 14, profileMask: 0b011, conflictIds: ["narrows"] }, { widthM: 20, profileMask: 0b110, conflictIds: ["strait", "narrows"] }))
      .toMatchObject({ widthM: 14, profileMask: 0b010, conflictIds: ["narrows", "strait"], spanId: null });
  });
  it("is not laid where no hull may sail both lanes", () => {
    expect(cut({ profileMask: 0b001 }, { profileMask: 0b110 })).toBeNull();
  });
});

describe("route cache", () => {
  it("reads a caller's own blocked set afresh each time, and never serves one route for another", () => {
    const L = buildSimLayout(makeArchipelagoLayout(), null), g = L.graph;
    const from = g.index.get("AS")!, to = g.index.get("AN")!;
    const mine = new Set<number>(), direct = routeNodesAvoiding(g, from, to, mine), hop = from * g.n + direct[1];
    expect(g.meta![g.hopMeta!.get(hop)!].spanId).toBe(ARCH_SPAN_ID);
    mine.add(hop);
    const round = routeNodesAvoiding(g, from, to, mine);
    expect(round).not.toContain(direct[1]);
    expect(round.at(-1)).toBe(to);
    mine.delete(hop);
    expect(routeNodesAvoiding(g, from, to, mine)).toEqual(direct);
    // the planner's own sets (a Titan under a low arch) still route round it
    const low = buildSimLayout(makeArchipelagoLayout({ crown: 33 }), null), h = low.graph;
    const blocked = blockedHops(low, profileFor(low, 32, 7.8))!;
    const path = routeNodesAvoiding(h, h.index.get("AS")!, h.index.get("AN")!, blocked);
    expect(path.length).toBeGreaterThan(2);
    for (let i = 1; i < path.length; i++) expect(h.meta![h.hopMeta!.get(path[i - 1] * h.n + path[i])!].spanId).not.toBe(ARCH_SPAN_ID);
  });
});
