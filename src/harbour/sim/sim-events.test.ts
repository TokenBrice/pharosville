import { describe, expect, it } from "vitest";
import { buildHarbourModel } from "../model/build";
import { buildPlan } from "./plan";
import { EV_LAUNCH, EV_TO_SHOALS, HarbourSim, PH_ANCHORED, PH_APPROACHING, PH_CASTING_OFF, PH_DOCKED, PH_MOORED, PH_SAILING, type PoseBuffer } from "./sim";
import { makeCoins, makeLayout, makePayloads, PIERED, T0_MS } from "./test-fixtures";
import { memoPlanner } from "./test-planner";

const opts = { pieredChains: PIERED, dead: [] };
const layout = makeLayout();
const model = buildHarbourModel(makePayloads(), T0_MS, opts);
const fixturePlan = memoPlanner("ring-events");

const still = (ph: number) => ph === PH_DOCKED || ph === PH_MOORED || ph === PH_ANCHORED;
const moving = (ph: number) => ph === PH_CASTING_OFF || ph === PH_SAILING || ph === PH_APPROACHING;

/** Slots holding more than one stationary hull. */
function doubleBooked(p: PoseBuffer): number {
  const seen = new Set<number>();
  let dup = 0;
  for (let i = 0; i < p.count; i++) {
    if (!still(p.phase[i]) || p.slot[i] < 0) continue;
    if (seen.has(p.slot[i])) dup++;
    seen.add(p.slot[i]);
  }
  return dup;
}

describe("HarbourSim events and transitions", () => {
  it("stale data: hulls under way finish their leg, then everything holds", { timeout: 40_000 }, () => {
    const staleModel = buildHarbourModel(makePayloads({ stale: true }), T0_MS, opts);
    expect(staleModel.truth.stablecoins.state).toBe("stale");
    const sim = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    sim.poseAt(T0_MS + 600_000);
    const before = sim.stats.underWay;
    expect(before).toBeGreaterThan(0);
    sim.setModel(staleModel, T0_MS + 600_000);
    expect(sim.frozen).toBe(true);
    // nobody casts off: under way only decreases
    let last = Infinity;
    for (let k = 0; k <= 60; k++) {
      sim.poseAt(T0_MS + 600_000 + k * 20_000);
      expect(sim.stats.underWay).toBeLessThanOrEqual(Math.min(last, before));
      last = sim.stats.underWay;
    }
    const p = sim.poseAt(T0_MS + 600_000 + 3600_000);
    for (let i = 0; i < p.count; i++) { expect(still(p.phase[i])).toBe(true); expect(p.speed[i]).toBe(0); }
    expect(doubleBooked(p)).toBe(0);
    // fresh again: the harbour resumes, still without double-booking
    sim.setModel(buildHarbourModel(makePayloads({ nowMs: T0_MS + 3700_000 }), T0_MS + 3700_000, opts), T0_MS + 3700_000);
    expect(sim.frozen).toBe(false);
    let worst = 0;
    for (let k = 0; k < 360; k++) worst = Math.max(worst, doubleBooked(sim.poseAt(T0_MS + 3700_000 + k * 10_000)));
    expect(worst).toBe(0);
    expect(sim.stats.underWay).toBeGreaterThan(5);
  });

  it("depegs: on first load they are simply on the Shoals; a later depeg sails there once", () => {
    const victim = model.boats.find((b) => b.state === "circuit")!.id;
    const first = buildHarbourModel(makePayloads({ depegIds: ["coin-small-3"] }), T0_MS, opts);
    const sim = new HarbourSim(first, layout, T0_MS, null, fixturePlan);
    let p = sim.poseAt(T0_MS);
    const s3 = sim.indexOf("coin-small-3");
    expect(p.phase[s3]).toBe(PH_ANCHORED);
    expect(sim.slotOf(s3)?.kind).toBe("shoals");
    expect(p.event[s3]).toBe(0);
    expect(Math.abs(p.heel[s3])).toBeGreaterThan(0.05);

    const t1 = T0_MS + 120_000;
    sim.poseAt(t1);
    sim.setModel(buildHarbourModel(makePayloads({ depegIds: ["coin-small-3", victim], nowMs: t1 }), t1, opts), t1);
    const vi = sim.indexOf(victim);
    p = sim.poseAt(t1 + 30_000);
    expect(p.event[vi]).toBe(EV_TO_SHOALS);
    p = sim.poseAt(t1 + 40 * 60_000);
    expect(p.phase[vi]).toBe(PH_ANCHORED);
    expect(sim.slotOf(vi)?.kind).toBe("shoals");
    // same snapshot again: no replay
    sim.setModel(buildHarbourModel(makePayloads({ depegIds: ["coin-small-3", victim], nowMs: t1 + 41 * 60_000 }), t1 + 41 * 60_000, opts), t1 + 41 * 60_000);
    p = sim.poseAt(t1 + 41 * 60_000 + 1000);
    expect(p.event[vi]).toBe(0);
    // recovery: it rejoins its circuit (sails, then follows the plan)
    const t2 = t1 + 50 * 60_000;
    sim.setModel(buildHarbourModel(makePayloads({ depegIds: ["coin-small-3"], nowMs: t2 }), t2, opts), t2);
    p = sim.poseAt(t2 + 20_000);
    expect(moving(p.phase[vi])).toBe(true);
    let worst = 0;
    for (let k = 0; k < 240; k++) worst = Math.max(worst, doubleBooked(sim.poseAt(t2 + k * 15_000)));
    expect(worst).toBe(0);
    expect(sim.slotOf(vi)?.kind).not.toBe("shoals");
  });

  it("a new coin launches from the slipway; the first load never does", () => {
    const coins = makeCoins();
    const fresh = coins.pop()!;
    const sim = new HarbourSim(buildHarbourModel(makePayloads({ coins }), T0_MS, opts), layout, T0_MS, null, fixturePlan);
    let p = sim.poseAt(T0_MS);
    for (let i = 0; i < p.count; i++) expect(p.event[i]).toBe(0);
    const t1 = T0_MS + 60_000;
    sim.setModel(buildHarbourModel(makePayloads({ coins: [...coins, fresh], nowMs: t1 }), t1, opts), t1);
    p = sim.poseAt(t1 + 1000);
    const k = sim.indexOf(fresh.id);
    expect(p.event[k]).toBe(EV_LAUNCH);
    expect(Math.hypot(p.position[k * 3] - 0, p.position[k * 3 + 2] - 40)).toBeLessThan(15);
  });

  it("a re-plan (portfolio change) never teleports a hull and never double-books", () => {
    const coins = makeCoins();
    const sim = new HarbourSim(buildHarbourModel(makePayloads({ coins }), T0_MS, opts), layout, T0_MS, null, fixturePlan);
    const t1 = T0_MS + 900_000;
    const before = Float32Array.from(sim.poseAt(t1).position);
    const moved = coins.map((c, i) => (i % 40 === 7 ? { ...c, chainCirculating: { Solana: { current: 3e7 }, Base: { current: 2e7 } }, chains: ["Solana", "Base"] } : c));
    const m2 = buildHarbourModel(makePayloads({ coins: moved, nowMs: t1 }), t1, opts);
    expect(m2.planKey).not.toBe(sim.plan.key);
    sim.setModel(m2, t1);
    const after = sim.poseAt(t1);
    let jump = 0;
    for (let i = 0; i < after.count; i++) jump = Math.max(jump, Math.hypot(after.position[i * 3] - before[i * 3], after.position[i * 3 + 2] - before[i * 3 + 2]));
    // hulls whose neighbours start re-plan voyages may be shoved a little differently; nobody teleports
    expect(jump).toBeLessThan(5);
    let worst = 0;
    for (let k = 1; k < 360; k++) worst = Math.max(worst, doubleBooked(sim.poseAt(t1 + k * 10_000)));
    expect(worst).toBe(0);
  });

  it("swinging moorings lie to the wind and keep their slot", { timeout: 40_000 }, () => {
    const swinging = makeLayout({ moorings: true });
    const sim = new HarbourSim(model, swinging, T0_MS, null, buildPlan);
    const p = sim.poseAt(T0_MS);
    const moored = [...Array(p.count).keys()].filter((i) => sim.slotOf(i)?.kind === "mooring" && p.phase[i] === PH_MOORED && sim.plan.boats[i].kind === "static");
    // (outings take a good share of the mooring field out at any moment: enough still lie on their rode)
    expect(moored.length).toBeGreaterThan(5);
    const i = moored.find((index) => !sim.plan.boats[index].outing) ?? -1;
    expect(i).toBeGreaterThanOrEqual(0);
    const h0 = p.heading[i];
    const s = sim.slotOf(i)!;
    const r0 = Math.hypot(p.position[i * 3] - s.x, p.position[i * 3 + 2] - s.z);
    const p2 = sim.poseAt(T0_MS + 300_000);
    expect(p2.slot[i]).toBe(s.index);
    expect(Math.abs(p2.heading[i] - h0)).toBeGreaterThan(0.005);
    expect(Math.abs(p2.heading[i] - h0)).toBeLessThan(0.9);
    // on her rode: the bow surges a little on the buoy, she never drags
    expect(Math.abs(Math.hypot(p2.position[i * 3] - s.x, p2.position[i * 3 + 2] - s.z) - s.swing)).toBeLessThanOrEqual(0.31);
    expect(Math.abs(r0 - s.swing)).toBeLessThanOrEqual(0.31);
    // and the field does not swing in lockstep: neighbours' headings differ
    const hs = moored.slice(0, 12).map((k) => p2.heading[k]);
    expect(Math.max(...hs) - Math.min(...hs)).toBeGreaterThan(0.12);
    let worst = 0;
    for (let k = 0; k < 600; k++) worst = Math.max(worst, doubleBooked(sim.poseAt(T0_MS + k * 18_000)));
    expect(worst).toBe(0);
  });
});

describe("plan adoption", () => {
  const live = buildHarbourModel(makePayloads({ n: 33 }), T0_MS, opts);
  const stale = buildHarbourModel(makePayloads({ n: 33, stale: true }), T0_MS, opts);
  for (const before of [live, stale]) for (const next of [live, stale]) for (const replan of [false, true]) {
    it(`reconciles ${before === live ? "current" : "stale"} to ${next === live ? "current" : "stale"} with replan=${replan}`, () => {
      const sim = new HarbourSim(before, layout, T0_MS, null, buildPlan);
      sim.poseAt(T0_MS);
      sim.setModel(replan ? { ...next, planKey: next.planKey + "-revised" } : next, T0_MS);
      sim.poseAt(T0_MS);
      expect(sim.frozen).toBe(next === stale);
      if (before === live && next === live) expect(sim.stats.voyages).toBe(0);
    });
  }

  it("rolls back an adoption without leaking events, then releases events after publication", () => {
    const sim = new HarbourSim(live, layout, T0_MS, null, buildPlan);
    const saved = structuredClone(sim.poseAt(T0_MS)), events: string[] = [];
    const next = { ...live, boats: live.boats.map((b, i) => i ? b : { ...b, state: "shoals" as const }) };
    sim.onEvent((e) => events.push(e.kind));
    const apply = () => { sim.setModel(next, T0_MS); sim.poseAt(T0_MS); };
    expect(() => sim.transaction(() => { apply(); throw new Error("commit failed"); })).toThrow("commit failed");
    expect(sim.model).toBe(live);
    expect(sim.poseAt(T0_MS)).toEqual(saved);
    const publish = sim.transaction(apply);
    expect(events).toEqual([]);
    publish();
    expect(events).toContain("to-shoals");
    const past = structuredClone(sim.poseAt(T0_MS - 600_000));
    expect(Math.max(...past.heel.map(Math.abs))).toBeLessThan(0.5);
    expect(sim.poseAt(NaN)).toEqual(past);
    expect(sim.poseAt(Infinity)).toEqual(past);
  });

  it.each([["fewer", 27], ["more", 39]] as const)("recovers from a failed adoption with %s boats, and adopts it on the retry", (_, n) => {
    const next = buildHarbourModel(makePayloads({ n }), T0_MS, opts);
    expect(next.boats.length).not.toBe(live.boats.length);
    const sim = new HarbourSim(live, layout, T0_MS, null, buildPlan), control = new HarbourSim(live, layout, T0_MS, null, buildPlan);
    const scratch = () => (sim as unknown as { probe: PoseBuffer }).probe;
    sim.poseAt(T0_MS); control.poseAt(T0_MS);
    const adopt = (target: HarbourSim, at: number) => { target.setModel(next, at); target.poseAt(at); };
    expect(() => sim.transaction(() => { adopt(sim, T0_MS); throw new Error("commit failed"); })).toThrow("commit failed");
    expect(sim.model).toBe(live);
    expect(scratch().count).toBe(live.boats.length);
    expect(scratch().ids).toEqual(sim.pose.ids);
    expect(scratch().position).toHaveLength(live.boats.length * 3);
    // the give-way solver writes whole seconds to the scratch pose: every later frame matches a sim that never tried
    for (let k = 1; k <= 60; k++) expect(sim.poseAt(T0_MS + k * 500), `frame ${k}`).toEqual(control.poseAt(T0_MS + k * 500));
    const t1 = T0_MS + 30_000;
    sim.transaction(() => adopt(sim, t1))(); adopt(control, t1);
    expect(sim.model).toBe(next);
    for (let k = 1; k <= 60; k++) expect(sim.poseAt(t1 + k * 500), `retried frame ${k}`).toEqual(control.poseAt(t1 + k * 500));
    expect(sim.pose.count).toBe(next.boats.length);
  });

  it("preserves approaching hull identities on a rank reorder", () => {
    const sim = new HarbourSim(live, layout, T0_MS, null, buildPlan);
    const p = sim.poseAt(T0_MS);
    const i = p.phase.findIndex(moving), j = p.phase.findIndex(still);
    expect(Math.min(i, j)).toBeGreaterThanOrEqual(0);
    (sim as unknown as { prevPhase: Uint8Array }).prevPhase[i] = PH_APPROACHING;
    const swap = <T>(a: T[]) => { const copy = [...a]; [copy[i], copy[j]] = [copy[j], copy[i]]; return copy; };
    const plan = { ...sim.plan, key: "reordered", boats: swap(sim.plan.boats) };
    const arrivals: string[] = [];
    sim.onEvent((e) => { if (e.kind === "docking") arrivals.push(e.id); });
    sim.setModel({ ...live, boats: swap(live.boats), planKey: plan.key }, T0_MS, { plan, paths: [], rafts: sim.rafts() });
    sim.poseAt(T0_MS);
    expect(arrivals).toEqual([]);
    expect(sim.stats.voyages).toBe(0);
  });
});
