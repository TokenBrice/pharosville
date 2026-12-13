import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import seedJson from "../data/sim-seeds.json";
import type { HarbourLayout, Vec2 } from "../layout/types";
import { buildHarbourModel } from "../model/build";
import { buildHardEdgeIndex, hardEdgeDistance, hardSolids, harbourChains, inPolygonV3, isArchipelagoV3 } from "./archipelago";
import { ARCH_SPAN_ID, ARCHIPELAGO_CHAINS, HEPTASTADION, makeArchipelagoLayout, makeArchipelagoPayloads, T0_MS } from "./archipelago-fixture";
import { bridgeClearanceAt, hullProfile, inZone, pathUnderBridges, requiredClearance, undersideAt, undersideMin } from "./bridges";
import airDrafts from "./hull-air-drafts.json";
import { footprint } from "./footprint";
import { blockedHops, buildSimLayout, profileFor, routeNodesAvoiding, type SimLayout } from "./layout-graph";
import { clearance, hullClearance } from "./obstacles";
import { buildPlan, CYCLE_S, type Plan } from "./plan";
import { buildPlanLegPath, pathClear, pathKey, planPathRequests, reservePlanHolds } from "./plan-paths";
import { buildLegPath } from "./routes";
import { matchingSeeds, SIM_SEED_VERSION, SIM_SEED_VERSION_V3, simSeedKey, simSeedVersion, type SimSeeds } from "./seeds";
import { HarbourSim, PH_APPROACHING, PH_CASTING_OFF, PH_SAILING } from "./sim";

const layout = makeArchipelagoLayout();
const L = buildSimLayout(layout, null);
const slot = (sl: SimLayout, id: string) => { const k = sl.slots.findIndex((s) => s.id === id); if (k < 0) throw new Error(`no slot ${id}`); return k; };
const bridge = layout.bridges![0], span = bridge.spans[0];
const A = HEPTASTADION.a, B = HEPTASTADION.b, BL = Math.hypot(B[0] - A[0], B[1] - A[1]);
const UX = (B[0] - A[0]) / BL, UZ = (B[1] - A[1]) / BL;
const along = (m: number, lat = 0): Vec2 => [A[0] + UX * m - UZ * lat, A[1] + UZ * m + UX * lat];
const titan = () => hullProfile({ loa: layout.hull.loa, deckY: layout.deckY, mast: layout.hull.mastAboveDeck }, 32, 7.8, "flagship");

describe("v3 archipelago fixture", () => {
  it("charts the contract's islands, arch and capacity", () => {
    expect(isArchipelagoV3(layout)).toBe(true);
    expect(layout.islands!.filter((i) => i.chain)).toHaveLength(8);
    expect([...harbourChains(layout)].sort()).toEqual([...ARCHIPELAGO_CHAINS].sort());
    expect(layout.islands!.some((i) => i.id === "pharos-crag")).toBe(true);
    expect(L.slots.length).toBeGreaterThanOrEqual(731);
    // the arch: ≥56 m clear span, 40 m crown soffit, ≥31 m across its central 48 m
    expect(span.endM - span.startM).toBeGreaterThanOrEqual(56);
    expect(undersideAt(span, HEPTASTADION.crownM)).toBeCloseTo(40, 3);
    expect(undersideMin(span, HEPTASTADION.crownM - 24, HEPTASTADION.crownM + 24)).toBeGreaterThanOrEqual(31 - 1e-9);
  });
});

describe("multi-island obstacles", () => {
  it("rasterises every island and the bridge piers, never the open arch, inside the navigation domain", () => {
    expect(L.v3).toBe(true);
    expect(L.field?.edges).toBeTruthy();
    for (const isl of layout.islands!) {
      expect(L.hard(isl.center[0], isl.center[1]), isl.id).toBeLessThan(0);
      expect(clearance(L.field!, isl.center[0], isl.center[1]), isl.id).toBeLessThanOrEqual(0);
    }
    // solid causeways either side of the arch, open water beneath it
    for (const m of [30, 150]) expect(L.hard(...along(m))).toBeLessThan(0);
    const under = along(HEPTASTADION.crownM);
    expect(L.hard(under[0], under[1])).toBeGreaterThan(25);
    expect(clearance(L.field!, under[0], under[1])).toBeGreaterThan(20);
    // out of the 1536 m domain is no water
    expect(L.hard(775, 0)).toBeLessThan(0);
    expect(L.hard(0, -775)).toBeLessThan(0);
    expect(L.hard(700, 700)).toBeGreaterThan(60);
  });

  it("measures exact coastal clearance from the edge index", () => {
    const solids = hardSolids(layout), index = buildHardEdgeIndex(solids)!;
    const segD = (x: number, z: number, a: Vec2, b: Vec2) => {
      const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / l2)) : 0;
      return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
    };
    let checked = 0;
    for (const isl of layout.islands!) for (let k = 0; k < 60; k++) {
      // points straddling each coast
      const a = k * 2.399963, r = 10 + (k % 12) * 4;
      const x = isl.center[0] + Math.cos(a) * (r + (isl.bounds.max[0] - isl.bounds.min[0]) / 2 - 8), z = isl.center[1] + Math.sin(a) * (r + (isl.bounds.max[2] - isl.bounds.min[2]) / 2 - 8);
      // outside: the distance to the nearest solid; inside: the depth into the solids holding it (capped at the range)
      const own = solids.map((p) => { let d = Infinity; for (const ring of [p.outer, ...p.holes]) for (let i = 0; i < ring.length; i++) d = Math.min(d, segD(x, z, ring[i], ring[(i + 1) % ring.length])); return d; });
      const holding = solids.map((p, s) => (inPolygonV3(p, x, z) ? own[s] : -1)).filter((d) => d >= 0);
      const expected = holding.length ? -Math.min(16, Math.max(...holding)) : Math.min(...own);
      if (expected > 15) continue;
      checked++;
      expect(hardEdgeDistance(index, x, z), `${isl.id} ${x.toFixed(1)},${z.toFixed(1)}`).toBeCloseTo(expected, 6);
    }
    expect(checked).toBeGreaterThan(150);
    // deep inside an island whose spur's edges run into it
    expect(hardEdgeDistance(index, -158, 78)).toBe(-16);
    expect(hardEdgeDistance(index, 0, -600)).toBe(Infinity);
  });
});

describe("bridge air draft", () => {
  it("measures the USDT Titan and clears her only beneath the 40 m crown", () => {
    const t = titan();
    expect(t.titan).toBe(true);
    expect(t.airDraft).toBeCloseTo(31.137, 3);
    // deck + measured masthead + 2 m swell + heel margin + 2 m safety
    expect(requiredClearance(t)).toBeCloseTo(31.137 + 2 + 3.9 * Math.sin(0.15) + 2, 3);
    expect(bridgeClearanceAt(bridge, span, t, { crossM: 90 }).ok).toBe(true);
    // off the crown the soffit falls below her: refused
    expect(bridgeClearanceAt(bridge, span, t, { crossM: 72 }).ok).toBe(false);
    // a low arch refuses her even at the crown, but still clears an ordinary flagship there
    const low = makeArchipelagoLayout({ crown: 33 }).bridges![0];
    expect(bridgeClearanceAt(low, low.spans[0], t, { crossM: 90 }).ok).toBe(false);
    const flagship = profileFor(L, L.loa.flagship, L.beam.flagship, "flagship");
    expect(flagship.titan).toBe(false);
    expect(bridgeClearanceAt(low, low.spans[0], flagship, { crossM: 90 }).ok).toBe(true);
  });

  it("routes a Titan round a low arch and refuses a leg only that arch could carry", () => {
    const from = "pier-ethereum/flagship/001", to = "pier-arbitrum/flagship/001";
    // high arch: her route through it is sailed, the whole corridor beneath the span
    const high = buildLegPath(L, slot(L, from), slot(L, to), "flagship", 32, 7.8);
    const highCheck = pathUnderBridges(L.bridges!, high.pts, high.n, profileFor(L, 32, 7.8), 0, high.hdg);
    expect(highCheck.ok).toBe(true);
    expect(highCheck.passages.map((p) => p.span)).toEqual([ARCH_SPAN_ID]);
    expect(pathClear(L, high, 32, 7.8)).toBe(true);
    // low arch: the arch hops are blocked for her, and she goes round the west
    const Llow = buildSimLayout(makeArchipelagoLayout({ crown: 33 }), null);
    const hp = profileFor(Llow, 32, 7.8);
    const blocked = blockedHops(Llow, hp)!;
    const g = Llow.graph, name = (h: number) => `${g.ids?.[Math.floor(h / g.n)]}>${g.ids?.[h % g.n]}`;
    expect([...blocked].map(name).some((h) => h.startsWith("AS>AN") || h.startsWith("AS"))).toBe(true);
    const route = routeNodesAvoiding(g, g.index.get("H6")!, g.index.get("gate-arbitrum")!, blocked).map((k) => g.ids?.[k]);
    expect(route).not.toContain("AS");
    const round = buildLegPath(Llow, slot(Llow, from), slot(Llow, to), "flagship", 32, 7.8);
    expect(round.unreachable).toBeFalsy();
    expect(pathUnderBridges(Llow.bridges!, round.pts, round.n, hp, 0, round.hdg).passages).toEqual([]);
    expect(pathClear(Llow, round, 32, 7.8)).toBe(true);
    // the arch the only way north, and too low for her: refused outright, never a straight line across the islands
    const Lonly = buildSimLayout(makeArchipelagoLayout({ crown: 33, archOnly: true }), null);
    const refused = buildLegPath(Lonly, slot(Lonly, from), slot(Lonly, to), "flagship", 32, 7.8);
    expect(refused.unreachable).toBe(true);
    expect(pathClear(Lonly, refused, 32, 7.8)).toBe(false);
    // ... while an ordinary hull of hers sails the same leg through it
    const ok = buildLegPath(Lonly, slot(Lonly, from), slot(Lonly, to), "flagship");
    expect(ok.unreachable).toBeFalsy();
    expect(pathClear(Lonly, ok, Lonly.loa.flagship, Lonly.beam.flagship)).toBe(true);
  });

  it("keeps the span's control points through smoothing, detours and avoidance", () => {
    const g = L.graph;
    const pins = [...(g.pinned ?? [])].map((v, k) => (v ? k : -1)).filter((k) => k >= 0 && g.ids?.[k]?.startsWith("AS>AN"));
    expect(pins).toHaveLength(2);
    for (const cls of ["flagship", "medium", "skiff"] as const) {
      const path = buildLegPath(L, slot(L, "pier-ethereum/medium/011"), slot(L, "pier-arbitrum/medium/006"), cls);
      for (const k of pins) {
        let d = Infinity;
        for (let i = 0; i < path.n; i++) d = Math.min(d, Math.hypot(path.pts[i * 2] - g.x[k], path.pts[i * 2 + 1] - g.z[k]));
        expect(d, `${cls} keeps pin ${g.ids?.[k]}`).toBeLessThan(0.75);
      }
      const check = pathUnderBridges(L.bridges!, path.pts, path.n, profileFor(L, L.loa[cls], L.beam[cls], cls), 0, path.hdg);
      expect(check.ok).toBe(true);
      expect(check.passages).toHaveLength(1);
      expect(Math.abs(check.passages[0].m - HEPTASTADION.crownM)).toBeLessThan(1.5);
    }
  });
});

/** The cyclic gap check: no two reservations of one zone overlap anywhere on the 6 h circle. */
function zoneOverlaps(plan: Plan): string[] {
  const byZone = new Map<string, Array<{ a: number; b: number; boat: string }>>();
  for (const r of plan.zones ?? []) {
    const list = byZone.get(r.zone) ?? byZone.set(r.zone, []).get(r.zone)!;
    // unwrap to [0, CYCLE_S)
    if (r.b > CYCLE_S) { list.push({ a: r.a, b: CYCLE_S, boat: r.boat }, { a: 0, b: r.b - CYCLE_S, boat: r.boat }); } else list.push({ a: r.a, b: r.b, boat: r.boat });
  }
  const bad: string[] = [];
  for (const [zone, list] of byZone) {
    list.sort((p, q) => p.a - q.a);
    for (let i = 1; i < list.length; i++) if (list[i].a < list[i - 1].b - 1e-6) bad.push(`${zone}: ${list[i - 1].boat} ${list[i].boat}`);
  }
  return bad;
}

describe("conflict reservations and the 6-hour replay", () => {
  for (const [label, multi] of [["the 121-vessel fleet", 0.2], ["a busy circuit fleet", 0.7]] as const) {
    it(`replays ${label} over the whole cycle: no grounding, overlap, arch collision or deadlock`, () => {
      const model = buildHarbourModel(makeArchipelagoPayloads(121, T0_MS, multi), T0_MS, { pieredChains: harbourChains(layout) });
      expect(model.boats).toHaveLength(121);
      const SLp = buildSimLayout(layout, null), base = SLp.slots.length;
      const plan = buildPlan(model, SLp);
      // atomic, disjoint reservations: no zone is ever double-booked, and nothing was left clashing
      expect(plan.stats.zoneConflicts).toBe(0);
      expect(plan.zones!.length).toBeGreaterThan(0);
      expect(new Set(plan.zones!.map((r) => r.zone))).toEqual(new Set([ARCH_SPAN_ID, "acropolis-strait"]));
      expect(zoneOverlaps(plan)).toEqual([]);

      const sailing = plan.boats.filter((_, i) => model.boats[i].state !== "shoals" && model.boats[i].state !== "wrecked");
      const sim = new HarbourSim(buildHarbourModel({}, T0_MS), layout, T0_MS, null);
      const built = new Set<string>();
      const paths = (now: number) => {
        const req = planPathRequests(sailing, now, (key) => built.has(key));
        return [...req.now, ...req.soon].map((r): [string, ReturnType<typeof buildPlanLegPath>["path"], boolean] => {
          const result = buildPlanLegPath(SLp, base, ...r); built.add(pathKey(...r)); return [pathKey(...r), result.path, result.bad];
        });
      };
      const initial = paths(T0_MS);
      sim.setModel(model, T0_MS, { plan, rafts: SLp.slots.slice(base), paths: initial, holds: reservePlanHolds(SLp, sailing, initial) });
      const SL = (sim as unknown as { layout: SimLayout }).layout;
      const feet = model.boats.map((b) => footprint(b, SL));
      const profiles = model.boats.map((b, i) => profileFor(SL, feet[i].loa, feet[i].beam, b.hullClass));
      const groundings: unknown[] = [], overlaps: unknown[] = [], arch: unknown[] = [], deadlocks: unknown[] = [];
      const still = new Map<string, number>(), transits = new Set<string>();
      for (let s = 0; s <= CYCLE_S; s += 15) {
        const now = T0_MS + s * 1000;
        if (s && s % 60 === 0) { const e = paths(now); sim.seedPaths(sim.plan, e, reservePlanHolds(SLp, sailing, e)); }
        const p = sim.poseAt(now);
        for (const id of sim.routeUnavailable) deadlocks.push({ s, id, why: "route unavailable" });
        const inZone_ = new Map<string, string[]>();
        for (let i = 0; i < p.count; i++) {
          const st = model.boats[i].state;
          if (st === "shoals" || st === "wrecked") continue;
          const x = p.position[i * 3], z = p.position[i * 3 + 2], id = p.ids[i];
          const moving = p.phase[i] === PH_CASTING_OFF || p.phase[i] === PH_SAILING || p.phase[i] === PH_APPROACHING;
          if (moving && hullClearance(SL.hard, x, z, p.heading[i], feet[i].loa * 0.98, feet[i].beam) < -0.15) groundings.push({ s, id, x, z });
          for (const zn of SL.zones ?? []) if (inZone(zn, x, z)) {
            (inZone_.get(zn.id) ?? inZone_.set(zn.id, []).get(zn.id)!).push(id);
            // never waiting inside a zone (she holds at her berth, outside every zone)
            const k = `${id}@${zn.id}`, n = Math.abs(p.speed[i]) < 0.15 ? (still.get(k) ?? 0) + 1 : 0;
            still.set(k, n);
            if (n >= 3) deadlocks.push({ s, id, zone: zn.id, why: "held inside a zone" });
          }
          // beneath the Heptastadion deck: only within the arch's span, and clear of its soffit
          const m = (x - A[0]) * UX + (z - A[1]) * UZ, lat = -(x - A[0]) * UZ + (z - A[1]) * UX;
          if (m > -2 && m < BL + 2 && Math.abs(lat) < bridge.width / 2 + feet[i].loa / 2) {
            transits.add(id);
            if (m < span.startM || m > span.endM || !bridgeClearanceAt(bridge, span, profiles[i], { crossM: m }).ok) arch.push({ s, id, m, lat });
          }
        }
        for (const [zone, ids] of inZone_) if (ids.length > 1) arch.push({ s, zone, ids, why: "zone shared" });
        for (let i = 0; i < p.count; i++) for (let j = i + 1; j < p.count; j++) {
          if ([i, j].some((k) => model.boats[k].state === "shoals" || model.boats[k].state === "wrecked")) continue;
          const d = Math.hypot(p.position[i * 3] - p.position[j * 3], p.position[i * 3 + 2] - p.position[j * 3 + 2]);
          if (d < (feet[i].beam + feet[j].beam) / 2) overlaps.push({ s, ids: [p.ids[i], p.ids[j]], d });
        }
      }
      expect(groundings).toEqual([]);
      expect(overlaps).toEqual([]);
      expect(arch).toEqual([]);
      expect(deadlocks).toEqual([]);
      // and the arch is really sailed
      expect(transits.size).toBeGreaterThan(0);
    }, 240_000);
  }
});

describe("validated overflow", () => {
  it("never puts an overflow hull aground, under a deck or in a conflict zone", () => {
    const sim = new HarbourSim(buildHarbourModel({}, T0_MS), layout, T0_MS, null);
    const SL = (sim as unknown as { layout: SimLayout }).layout;
    const ring = (sim as unknown as { ringSlot(zone: string, k: number, hull?: { loa: number; beam: number }): number }).ringSlot.bind(sim);
    for (const zone of ["shoals", "wreck", "reserve"]) for (let k = 0; k < 24; k++) {
      const loa = [26, 18, 13, 5][k % 4], beam = [6.6, 5.2, 4.8, 2.2][k % 4];
      const s = SL.slots[ring(zone, k, { loa, beam })];
      expect(s.id).toBe(`${zone}/extra/${k + 1}`);
      const swing = s.swing;
      for (let d = 0; d < 8; d++) {
        const h = SL.windFrom + d * (Math.PI / 4);
        expect(hullClearance(SL.hard, s.x + Math.sin(h) * swing, s.z + Math.cos(h) * swing, h, loa, beam), `${s.id} ${d}`).toBeGreaterThan(1.5);
      }
      expect(SL.zones!.some((zn) => inZone(zn, s.x, s.z, loa / 2))).toBe(false);
      const m = (s.x - A[0]) * UX + (s.z - A[1]) * UZ, lat = -(s.x - A[0]) * UZ + (s.z - A[1]) * UX;
      expect(m > -loa && m < BL + loa && Math.abs(lat) < bridge.width / 2 + loa).toBe(false);
    }
  });
});

describe("v3 seed identity", () => {
  it("keys archipelago seeds apart from v1/v2 ones (and leaves v2 keys untouched)", async () => {
    const v2 = { ...(layoutJson as unknown as HarbourLayout), version: 2 } as HarbourLayout;
    expect(simSeedVersion(v2)).toBe(SIM_SEED_VERSION);
    expect(simSeedVersion(layout)).toBe(SIM_SEED_VERSION_V3);
    expect(SIM_SEED_VERSION_V3).not.toBe(SIM_SEED_VERSION);
    const v3Key = await simSeedKey(layout, null);
    expect(v3Key).not.toBe(await simSeedKey({ ...layout, version: 2 } as HarbourLayout, null));
    const seeds = seedJson as unknown as SimSeeds;
    expect(await matchingSeeds({ ...seeds, key: v3Key }, layout, null)).toBe(seeds.version === SIM_SEED_VERSION_V3);
  });

  it("pins the measured air drafts to the kit manifest's masthead lights", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../../public/harbour/kit/manifest.json", import.meta.url), "utf8"));
    const measured = manifest.hulls.map((h: { id: string; class?: string; family?: string; loa_m: number; beam_m: number; freeboard_m: number; nodes: Array<{ name: string; origin: number[] }> }) => ({
        id: h.id, loa_m: h.loa_m, beam_m: h.beam_m, freeboard_m: h.freeboard_m,
        masthead_m: Math.round(h.nodes.find((nd) => nd.name === "masthead_light")!.origin[1] * 1000) / 1000,
      }));
    expect(airDrafts.map(({ id, loa_m, beam_m, freeboard_m, masthead_m }) => ({ id, loa_m, beam_m, freeboard_m, masthead_m }))).toEqual(measured);
  });
});
