/**
 * The sim against the real harbour (layout.json + the baked sea SDF): lanes and legs stay in water,
 * still hulls never overlap, hulls under way rarely brush, and every hull's outline stays clear of
 * the island's coast and pier decks over water. Synthetic fleet, real geometry.
 *
 * CI runs a shared 2.5 h sweep at 2 s on the synthetic fleet. A long audit on the real fleet
 * (outputs/harbour/data, when present) runs with HARBOUR_AUDIT_HOURS=8 (and HARBOUR_AUDIT_STEP=1)
 * and prints its findings.
 */
import { existsSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import type { HarbourLayout, HullClass, Vec2 } from "../layout/types";
import { buildHarbourModel } from "../model/build";
import { u01 } from "../model/classify";
import type { HarbourPayloads } from "../model/types";
import { HullStations } from "./hull-clearance";
import { buildSimLayout, routeNodes, type SimLayout } from "./layout-graph";
import { clearance, coastDistance, hullHalfWidth, type CoastGrid } from "./obstacles";
import { outingSeed } from "./outings";
import type { PathRec } from "./path";
import { buildPlan } from "./plan";
import { buildPlanLegPath, pathKey } from "./plan-paths";
import { buildLegPath } from "./routes";
import { HarbourSim, PHASES, PH_APPROACHING, PH_CASTING_OFF, PH_SAILING, type PoseBuffer } from "./sim";
import { loadCoast } from "./test-coast";
import { makePayloads, T0_MS } from "./test-fixtures";
import { memoPlanner, primePlainPaths, type PlannedPathMap } from "./test-planner";

const layout = layoutJson as unknown as HarbourLayout;
const root = new URL("../../../", import.meta.url).pathname;
const opts = { pieredChains: layout.piers.map((p) => p.chain), dead: [] };

const plannedPaths: PlannedPathMap = new Map();
const plan = memoPlanner("real", plannedPaths);

/** Decks over water (a quay is coast in the SDF): pier segments and Far Ports pontoons, capsules a-b of half-width w/2. */
const decks: Array<{ a: Vec2; b: Vec2; hw: number }> = [];
for (const p of layout.piers) for (const s of p.segments ?? []) if (s.kind !== "quay") decks.push({ a: s.a, b: s.b, hw: s.width / 2 });
for (const row of layout.zones?.farPorts?.rows ?? []) for (let i = 1; i < (row.line?.length ?? 0); i++) decks.push({ a: row.line[i - 1], b: row.line[i], hw: 1.4 });
// decks bucketed on a 10 m grid (each in every cell it reaches)
const deckCells = new Map<number, number[]>();
decks.forEach((d, k) => {
  for (let i = Math.floor((Math.min(d.a[0], d.b[0]) - d.hw) / 10); i <= Math.floor((Math.max(d.a[0], d.b[0]) + d.hw) / 10); i++)
    for (let j = Math.floor((Math.min(d.a[1], d.b[1]) - d.hw) / 10); j <= Math.floor((Math.max(d.a[1], d.b[1]) + d.hw) / 10); j++)
      (deckCells.get(i * 4096 + j) ?? deckCells.set(i * 4096 + j, []).get(i * 4096 + j)!).push(k);
});
const deckDepth = (x: number, z: number): number => {
  let worst = -Infinity;
  for (const k of deckCells.get(Math.floor(x / 10) * 4096 + Math.floor(z / 10)) ?? []) {
    const d = decks[k];
    const dx = d.b[0] - d.a[0], dz = d.b[1] - d.a[1], l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - d.a[0]) * dx + (z - d.a[1]) * dz) / l2)) : 0;
    const v = d.hw - Math.hypot(x - d.a[0] - dx * t, z - d.a[1] - dz * t);
    if (v > worst) worst = v;
  }
  return worst;
};

/** Hull outline stations: [along (× LOA), across (× beam)], stern to bow every ~0.5 m, centre line and both sides. */
const stationCache = new Map<number, Array<[number, number]>>();
const stationsFor = (loa: number): Array<[number, number]> => {
  const hit = stationCache.get(loa);
  if (hit) return hit;
  const out: Array<[number, number]> = [];
  stationCache.set(loa, out);
  const k = Math.ceil(loa / 0.5);
  for (let i = 0; i <= k; i++) {
    const t = i / k - 0.5, w = hullHalfWidth(t);
    out.push([t, 0], [t, w], [t, -w]);
  }
  return out;
};

function realPayloads(nowMs: number): HarbourPayloads | null {
  const dir = `${root}outputs/harbour/data/`;
  const files = { stablecoins: "stablecoins", chains: "chains", stability: "stability-index", pegSummary: "peg-summary", stress: "stress-signals", safetyGrades: "safety-grades", mintBurn: "mint-burn-flows" } as const;
  if (!existsSync(dir + "stablecoins.json")) return null;
  const meta = { updatedAt: Math.floor(nowMs / 1000) - 120, ageSeconds: 120, status: "fresh" as const };
  const out: Record<string, unknown> = {};
  for (const [k, f] of Object.entries(files)) {
    const data = JSON.parse(readFileSync(`${dir}${f}.json`, "utf8")) as Record<string, unknown>;
    delete data._meta;
    out[k] = { data, meta, fetchedAtMs: nowMs };
  }
  return out as unknown as HarbourPayloads;
}

/**
 * Fender contact: a bow resting against the quay or pontoon it is made fast to may read a few
 * centimetres "in" (the coast SDF holds 0.5 m per 8-bit level). Anything deeper is a hull on land or
 * over a deck.
 */
const TOL = 0.1;
/** A hull lying at her berth, bow to the quay: up to half an SDF level (0.25 m) of "in" is fender contact. */
const TOL_BERTHED = 0.25;

interface Hit { t: number; id: string; cls: string; phase: string; slot: string; x: number; z: number; depth: number }
interface AuditResult { samples: number; underWay: number; land: Hit[]; deck: Hit[] }

let coast!: CoastGrid;
let L!: SimLayout;

function auditPose(sim: HarbourSim, p: PoseBuffer, t: number, loa: readonly number[], beam: readonly number[], acc: AuditResult): void {
  const SL = sim.layout, model = sim.model, n = model.boats.length;
  for (let i = 0; i < n; i++) {
    const ph = p.phase[i];
    const slot = p.slot[i] >= 0 ? SL.slots[p.slot[i]] : null;
    if (slot?.kind === "wreck" && ph !== PH_SAILING && ph !== PH_APPROACHING && ph !== PH_CASTING_OFF) continue; // beached on purpose
    const x = p.position[i * 3], z = p.position[i * 3 + 2], h = p.heading[i];
    acc.samples++;
    const isMoving = ph === PH_CASTING_OFF || ph === PH_SAILING || ph === PH_APPROACHING;
    if (isMoving) acc.underWay++;
    // nothing to touch within reach (the field also holds every deck over water)
    if (SL.field && clearance(SL.field, x, z) > loa[i] / 2 + 4) continue;
    const fx = Math.sin(h), fz = Math.cos(h);
    let lw = 0, dw = 0, lx = 0, lz = 0, dx = 0, dz = 0;
    for (const [a, c] of stationsFor(loa[i])) {
      const qx = x + fx * loa[i] * a - fz * beam[i] * c, qz = z + fz * loa[i] * a + fx * beam[i] * c;
      const cd = -coastDistance(coast, qx, qz);
      if (cd > lw) { lw = cd; lx = qx; lz = qz; }
      const dd = deckDepth(qx, qz);
      if (dd > dw) { dw = dd; dx = qx; dz = qz; }
    }
    const landHit = lw > (isMoving ? TOL : TOL_BERTHED), deckHit = dw > TOL;
    if (landHit || deckHit) {
      const base = { t, id: model.boats[i].id, cls: model.boats[i].hullClass, phase: PHASES[ph], slot: slot?.id ?? "-" };
      if (landHit) acc.land.push({ ...base, x: lx, z: lz, depth: lw });
      if (deckHit) acc.deck.push({ ...base, x: dx, z: dz, depth: dw });
    }
  }
}

/** Sweep [t0, t0 + hours) every `step` s; returns hull-samples, under-way samples, land and deck hits. */
function audit(sim: HarbourSim, t0: number, hours: number, step: number): AuditResult {
  const SL = sim.layout, model = sim.model;
  const loa = model.boats.map((b) => SL.loa[b.hullClass]), beam = model.boats.map((b) => SL.beam[b.hullClass]);
  const acc: AuditResult = { samples: 0, underWay: 0, land: [], deck: [] };
  for (let s = 0; s < hours * 3600; s += step) {
    const t = t0 + s * 1000;
    auditPose(sim, sim.poseAt(t), t, loa, beam, acc);
  }
  return acc;
}

function summarise(hits: Hit[]): string {
  const by = new Map<string, { n: number; worst: Hit }>();
  for (const h of hits) {
    const k = `${h.id} ${h.phase}`;
    const e = by.get(k);
    if (!e) by.set(k, { n: 1, worst: h }); else { e.n++; if (h.depth > e.worst.depth) e.worst = h; }
  }
  return [...by.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 25)
    .map(([k, e]) => `  ${k}: ${e.n} samples, worst ${e.worst.depth.toFixed(2)} m at (${e.worst.x.toFixed(1)}, ${e.worst.z.toFixed(1)}) t=${e.worst.t} bound for ${e.worst.slot}`).join("\n");
}

interface SharedSweep {
  n: number;
  d22: { uw: number; out: number; samples: number; dockings: number; expectedUnderWay: number; expectedDockingsPerMin: number; pathMisses: number };
  sail: { sailing: number; bare: number; clear: number; bareClear: number };
  brush: { still: number; underWay: number; uwSamples: number };
  audit: AuditResult;
}

let sweep!: SharedSweep;
const sharedModel = buildHarbourModel(makePayloads(), T0_MS, opts);

beforeAll(async () => {
  coast = await loadCoast(layout);
  L = buildSimLayout(layout, coast);
  const sim = new HarbourSim(sharedModel, layout, T0_MS, coast, plan);
  primePlainPaths(sim, plannedPaths, T0_MS - 2_000, 2.5 * 3600 + 2);
  const n = sharedModel.boats.length;
  const loa = sharedModel.boats.map((b) => sim.layout.loa[b.hullClass]);
  const beam = sharedModel.boats.map((b) => sim.layout.beam[b.hullClass]);
  const moving = (ph: number) => ph === PH_CASTING_OFF || ph === PH_SAILING || ph === PH_APPROACHING;
  const away = (si: number, x: number, z: number) => { const s = si >= 0 ? sim.layout.slots[si] : null; return s ? Math.hypot(s.x - x, s.z - z) : Infinity; };

  let uw = 0, out = 0, d22Samples = 0;
  let d22Dockings = 0, expectedUnderWay = 0, expectedDockingsPerMin = 0, pathMisses = 0;
  const from = new Int32Array(n).fill(-1); // the berth she last lay at (-1: under way since the sweep began)
  let sailing = 0, bare = 0, clear = 0, bareClear = 0;
  const K = [-0.32, 0, 0.32];
  const sinH = new Float64Array(n), cosH = new Float64Array(n);
  let still = 0, underWay = 0, uwSamples = 0;
  const auditAcc: AuditResult = { samples: 0, underWay: 0, land: [], deck: [] };

  sim.poseAt(T0_MS - 2_000);
  const d0 = sim.stats.dockings;
  for (let k = 0; k < 4500; k++) {
    const t = T0_MS + k * 2_000;
    const p = sim.poseAt(t);
    // D22: 90 min @ 2 s
    if (k < 2700) {
      uw += sim.stats.underWay; out += sim.stats.outings; d22Samples++;
      if (k === 2699) {
        d22Dockings = sim.stats.dockings - d0;
        expectedUnderWay = sim.stats.expectedUnderWay;
        expectedDockingsPerMin = sim.stats.expectedDockingsPerMin;
        pathMisses = sim.stats.pathMisses;
      }
    }
    // Sail: 2 h @ every 2 s sample
    if (t < T0_MS + 2 * 3600 * 1000) {
      for (let i = 0; i < n; i++) {
        const ph = p.phase[i];
        if (!moving(ph)) { from[i] = p.slot[i]; continue; }
        if (from[i] < 0) continue;
        const x = p.position[i * 3], z = p.position[i * 3 + 2];
        const d = Math.min(away(from[i], x, z), away(p.slot[i], x, z)) / loa[i];
        // "sailing to <chain>" past the departure / approach zone: sails set
        if (ph === PH_SAILING && d > 2.5) { sailing++; if (p.sailState[i] < 0.95) bare++; }
        // whatever the phase, well out in the harbour: sails set
        if (d > 4) { clear++; if (p.sailState[i] < 0.95) bareClear++; }
      }
    }
    // Still/brush: 30 min @ 6 s (hoist sin/cos per hull out of the pair loop)
    if (k < 900 && k % 3 === 0) {
      for (let i = 0; i < n; i++) { sinH[i] = Math.sin(p.heading[i]); cosH[i] = Math.cos(p.heading[i]); }
      for (let i = 0; i < n; i++) {
        if (moving(p.phase[i])) uwSamples++;
        const si = sinH[i], ci = cosH[i];
        for (let j = i + 1; j < n; j++) {
          const dx = p.position[i * 3] - p.position[j * 3], dz = p.position[i * 3 + 2] - p.position[j * 3 + 2];
          if (Math.abs(dx) > 20 || Math.abs(dz) > 20) continue;
          const sj = sinH[j], cj = cosH[j];
          let pen = -1e9;
          for (const a of K) for (const b of K) {
            const ex = dx + si * loa[i] * a - sj * loa[j] * b;
            const ez = dz + ci * loa[i] * a - cj * loa[j] * b;
            pen = Math.max(pen, (beam[i] + beam[j]) / 2 - Math.hypot(ex, ez));
          }
          if (pen <= 0.3) continue;
          if (moving(p.phase[i]) || moving(p.phase[j])) underWay++; else still++;
        }
      }
    }
    // Full hull footprint audit: 2.5 h @ 2 s
    auditPose(sim, p, t, loa, beam, auditAcc);
  }
  sweep = {
    n,
    d22: { uw, out, samples: d22Samples, dockings: d22Dockings, expectedUnderWay, expectedDockingsPerMin, pathMisses },
    sail: { sailing, bare, clear, bareClear },
    brush: { still, underWay, uwSamples },
    audit: auditAcc,
  };
}, 120_000);

describe("the sim in the real harbour", () => {
  it("routes every lane through water, clear of the island", () => {
    const g = L.graph;
    const gates = [...L.gates.values()].flatMap((q) => [q.inNode, q.outNode]).filter((k) => k >= 0);
    let checked = 0, bad = 0;
    for (const a of gates) for (const b of gates) {
      const r = routeNodes(g, a, b);
      for (let k = 1; k < r.length; k++) {
        const x0 = g.x[r[k - 1]], z0 = g.z[r[k - 1]], x1 = g.x[r[k]], z1 = g.z[r[k]];
        const len = Math.hypot(x1 - x0, z1 - z0);
        for (let s = 0; s <= len; s += 2) {
          // authored nodes themselves may sit near a quay: judge the lane between them
          if (s < 10 || len - s < 10) continue;
          const x = x0 + ((x1 - x0) * s) / len, z = z0 + ((z1 - z0) * s) / len;
          checked++;
          if (coastDistance(coast, x, z) < 4 || (L.field && clearance(L.field, x, z) < 2)) bad++;
        }
      }
    }
    expect(checked).toBeGreaterThan(500);
    expect(bad).toBe(0);
  });

  it("sails every leg with the hull in water (sampled legs between real slots)", () => {
    const docks = L.slots.filter((s) => s.kind === "berth" || s.kind === "mooring" || s.kind === "far");
    let samples = 0, centreOnLand = 0, endsOnLand = 0;
    for (let k = 0; k < 60; k++) {
      const a = docks[Math.floor(u01("leg-a" + k) * docks.length)], b = docks[Math.floor(u01("leg-b" + k) * docks.length)];
      if (a === b) continue;
      const cls: HullClass = a.cls === b.cls ? a.cls : (["small", "boat", "medium"] as HullClass[])[k % 3];
      const p = buildLegPath(L, a.index, b.index, cls);
      const loa = L.loa[cls];
      for (let i = 0; i < p.n; i++) {
        const x = p.pts[i * 2], z = p.pts[i * 2 + 1], h = p.hdg[i];
        samples++;
        if (coastDistance(coast, x, z) < 0.3) centreOnLand++;
        const ex = Math.sin(h) * loa * 0.42, ez = Math.cos(h) * loa * 0.42;
        if (coastDistance(coast, x + ex, z + ez) < -0.5 || coastDistance(coast, x - ex, z - ez) < -0.5) endsOnLand++;
      }
    }
    expect(samples).toBeGreaterThan(5000);
    expect(centreOnLand).toBe(0);
    expect(endsOnLand / samples).toBeLessThan(0.002);
  });

  // D22, busier (operator, 2026-10-14): the real fleet runs ~30% under way at ~13 dockings a minute.
  // v3 (archipelago) recalibration, diagnosed rather than guessed: this synthetic fleet ran 19.5% under way on the
  // v2 island and runs 11.3% here, and the sim realises its plan exactly (plan 11.7%, no path misses). The plan
  // is what changed, for two reasons in the world rather than in the sim:
  //  - one lane gate per harbour: the Grand Harbour's 338 berths cast off through a single node that nearly every
  //    circuit also uses, where v2 spread Ethereum's hulls over ~19 nodes (five basin gates and ~14 open-water
  //    mooring fields, whose outings ran twice as often). A gate takes one event per 20 s bucket, so most of the
  //    hub's single-chain hulls stay in;
  //  - this fixture homes ~10% of 625 hulls (~62 each) at Tron, Solana and Base, whose v3 harbours are sized for
  //    the real fleet (8, 39 and 48 berths, scripts/harbour/blender/island/capacity.json): ~95 overflow rafts lie
  //    in the roadstead water every gate's offshore loops sail, and outings keep RAFT_CLEAR off them (25 outing
  //    hulls; 147 and 16.2% under way were the veto lifted).
  // So the band's floor sits with the one-lane-node-per-pier ring harbour's (sim.test.ts, 8-18%), and the test
  // pins that the sim sails the plan it was given: a throttle in the sim would break the parity, not the band.
  it("D22: a busy harbour, ~10-38% of hulls under way, 7-16 dockings a minute, harbour outings among them", () => {
    const minutes = 90;
    const { uw, out, samples, dockings, expectedUnderWay, expectedDockingsPerMin, pathMisses } = sweep.d22;
    const perMin = dockings / minutes;
    expect(uw / samples / sweep.n).toBeGreaterThanOrEqual(0.10);
    expect(uw / samples / sweep.n).toBeLessThanOrEqual(0.38);
    expect(perMin).toBeGreaterThanOrEqual(7);
    expect(perMin).toBeLessThanOrEqual(16);
    expect(out / samples).toBeGreaterThan(uw / samples * 0.1);
    // the sim sails the plan: under way within 8% of the plan's expectation, dockings within one a minute, no path lost
    expect(Math.abs(uw / samples - expectedUnderWay) / expectedUnderWay).toBeLessThan(0.08);
    expect(Math.abs(perMin - expectedDockingsPerMin)).toBeLessThan(1);
    expect(pathMisses).toBe(0);
  });

  it("sails with her canvas set whenever she is under way clear of the berths (2 h sweep)", () => {
    const { sailing, bare, clear, bareClear } = sweep.sail;
    expect(sailing).toBeGreaterThan(20_000);
    expect(bare).toBe(0);
    expect(clear).toBeGreaterThan(sailing / 2);
    expect(bareClear).toBe(0);
  });

  it("keeps still hulls apart, and hulls under way rarely brush another", () => {
    const { still, underWay, uwSamples } = sweep.brush;
    expect(uwSamples).toBeGreaterThan(5000);
    expect(still).toBe(0);
    // brushes: a small share of hull-samples under way (regression guard: 4.8% with this synthetic
    // fleet, which sends far more traffic to the Far Ports than today's; the critic's run had ~4x)
    expect(underWay / uwSamples).toBeLessThan(0.06);
  });

  it("plans and poses the same harbour with the boot work done by workers (outing answers, leg paths), bit for bit", () => {
    const model = sharedModel;
    const a = new HarbourSim(model, layout, T0_MS, coast, plan);
    // as at boot: an empty sim, the workers' answers adopted, then the first payloads (structuredClone stands in for postMessage)
    // Arm b MUST keep real buildPlan: its own planning from runtime outingSeed(W) is what is under test.
    const b = new HarbourSim(buildHarbourModel({}, T0_MS, opts), layout, T0_MS, coast, buildPlan);
    const W = buildSimLayout(layout, coast), base = W.slots.length;
    b.seedOutings(structuredClone(outingSeed(W)));
    b.setModel(model, T0_MS);
    expect(b.plan.boats.map((p) => [p.offset, ...p.segSlot, ...p.segLoop])).toEqual(a.plan.boats.map((p) => [p.offset, ...p.segSlot, ...p.segLoop]));
    W.slots.push(...structuredClone(b.rafts()));
    const { now } = b.pathRequests(T0_MS);
    expect(now.some(([f, t, , l]) => l > 0 && f !== t)).toBe(true); // scenic legs among them
    expect(now.some(([f, t, , l]) => l > 0 && f === t)).toBe(true); // and outings
    b.seedPaths(b.plan, structuredClone(now.map(([f, t, c, l, loa, beam]): [string, PathRec, boolean] => { const r = buildPlanLegPath(W, base, f, t, c, l, loa, beam); return [pathKey(f, t, c, l, loa, beam), r.path, r.bad]; })));
    for (let k = 0; k < 40; k++) {
      const t = T0_MS + k * 3_000, pa = a.poseAt(t), pb = b.poseAt(t);
      expect(pb.position).toStrictEqual(pa.position);
      expect(pb.heading).toStrictEqual(pa.heading);
    }
  }, 60_000);
});

const LONG_HOURS = Number(process.env.HARBOUR_AUDIT_HOURS ?? 0);

describe("hull footprints in the real harbour", () => {
  it("no hull ever lies on land or over a pier deck (synthetic fleet, 2.5 h every 2 s)", () => {
    const r = sweep.audit;
    expect(r.underWay).toBeGreaterThan(50_000);
    expect(r.land.length, summarise(r.land)).toBe(0);
    expect(r.deck.length, summarise(r.deck)).toBe(0);
  });

  it.runIf(LONG_HOURS > 0)("long audit (HARBOUR_AUDIT_HOURS): the real fleet when present", () => {
    const nowMs = Date.UTC(2026, 9, 13, 21, 15);
    const real = realPayloads(nowMs);
    const model = buildHarbourModel(real ?? makePayloads({ nowMs }), nowMs, { pieredChains: layout.piers.map((p) => p.chain), ...(real ? {} : { dead: [] }) });
    const sim = new HarbourSim(model, layout, nowMs, coast, buildPlan);
    const step = Number(process.env.HARBOUR_AUDIT_STEP ?? 1);
    const r = audit(sim, nowMs, LONG_HOURS, step);
    console.info(`[audit] ${real ? "real" : "synthetic"} fleet, ${model.boats.length} hulls, ${LONG_HOURS} h every ${step} s: ${r.samples} hull-samples (${r.underWay} under way)`);
    console.info(`[audit] land: ${r.land.length} samples\n${summarise(r.land)}`);
    console.info(`[audit] decks: ${r.deck.length} samples\n${summarise(r.deck)}`);
    expect(r.land.length).toBe(0);
    expect(r.deck.length).toBe(0);
  }, 3_600_000);
});

describe("reusable separation stations", () => {
  it("reproduces the original heading/station math exactly across heading changes and capacity growth", () => {
    const cache = new HullStations(), offsets = [-0.42, -0.21, 0, 0.21, 0.42];
    for (const count of [1, 32, 3]) {
      for (let i = 0; i < count; i++) {
        const heading = i * 0.71 - count * 0.13, loa = 5 + i * 0.7;
        cache.update(i, heading, loa, count);
        const o = i * HullStations.stride;
        expect(cache.data[o + 10]).toBe(Math.sin(heading)); expect(cache.data[o + 11]).toBe(Math.cos(heading));
        for (let k = 0; k < 5; k++) {
          expect(cache.data[o + k]).toBe(Math.sin(heading) * loa * offsets[k]);
          expect(cache.data[o + 5 + k]).toBe(Math.cos(heading) * loa * offsets[k]);
        }
      }
    }
  });
});
