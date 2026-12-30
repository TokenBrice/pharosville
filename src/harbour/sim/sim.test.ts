import { beforeAll, describe, expect, it } from "vitest";
import { buildHarbourModel } from "../model/build";
import { CYCLE_S, SEG_DOCK, SPEED } from "./plan-core";
import { HarbourSim, PH_ANCHORED, PH_APPROACHING, PH_CASTING_OFF, PH_DOCKED, PH_MOORED, PH_SAILING, type PoseBuffer } from "./sim";
import { makeLayout, makePayloads, PIERED, T0_MS } from "./test-fixtures";
import { memoPlanner } from "./test-planner";

const opts = { pieredChains: PIERED, dead: [] };
const layout = makeLayout();
const model = buildHarbourModel(makePayloads(), T0_MS, opts);
const fixturePlan = memoPlanner("ring");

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

interface RingSweep {
  sim: HarbourSim;
  p0Count: number;
  p0Ids: readonly string[];
  snapA: Float32Array;
  headA: Float32Array;
  worstDoubleBook: number;
  busy: { uw: number; out: number; samples: number; arrivals: number; dockings: number; expectedDockingsPerMin: number };
  outings: { outers: number; departures: number; returns: number; startMinSize: number; concurrentMax: number; notMoving: number; wrongSlot: number; wrongReturn: number; circuitFlagged: number };
}

interface MotionSweep {
  smooth: { maxJump: number; maxTurn: number; shoved: number; samples: number };
  spin: { spins: number; checked: number };
  speed: { maxV: number; maxA: number };
}

let ring!: RingSweep;
let motion!: MotionSweep;

beforeAll(() => {
  const sim = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
  const n = model.boats.length;
  const prev = new Uint8Array(n).fill(255);
  const outers = sim.plan.boats.map((b, i) => (b.outing ? i : -1)).filter((i) => i >= 0);
  const left = new Map<number, number>(); // hull → the slot she left from
  const startMin = new Set<number>();
  let p0Count = 0;
  let p0Ids: readonly string[] = [];
  let snapA = new Float32Array(0), headA = new Float32Array(0);
  let worstDoubleBook = 0;
  let uw = 0, out = 0, busySamples = 0, arrivals = 0, busyDockings = 0, expectedDockingsPerMin = 0;
  let departures = 0, returns = 0, concurrentMax = 0, notMoving = 0, wrongSlot = 0, wrongReturn = 0, circuitFlagged = 0;

  // 0–2 h @ 2 s
  for (let k = 0; k < 3600; k++) {
    const t = T0_MS + k * 2_000;
    const p = sim.poseAt(t);
    if (k === 0) { p0Count = p.count; p0Ids = [...p.ids]; }
    worstDoubleBook = Math.max(worstDoubleBook, doubleBooked(p));
    uw += sim.stats.underWay; out += sim.stats.outings; busySamples++;
    for (let i = 0; i < p.count; i++) {
      if (prev[i] === PH_APPROACHING && (p.phase[i] === PH_DOCKED || p.phase[i] === PH_MOORED)) arrivals++;
      prev[i] = p.phase[i];
    }
    if (k === 3599) { busyDockings = sim.stats.dockings; expectedDockingsPerMin = sim.stats.expectedDockingsPerMin; }
    let now = 0;
    for (const i of outers) {
      const plan = sim.plan.boats[i];
      if (p.outing[i]) {
        now++;
        if (!moving(p.phase[i])) notMoving++;
        if (p.slot[i] !== plan.staticSlot) wrongSlot++;
        if (!left.has(i)) { left.set(i, plan.staticSlot); departures++; startMin.add(Math.floor((t - T0_MS) / 60_000)); }
      } else if (left.has(i) && still(p.phase[i])) {
        if (p.slot[i] !== left.get(i)) wrongReturn++;
        left.delete(i); returns++;
      }
    }
    if (now > concurrentMax) concurrentMax = now;
    if (t === T0_MS + 1_234_000) {
      for (let i = 0; i < n; i++) if (!sim.plan.boats[i].outing && p.outing[i] !== 0) circuitFlagged++;
    }
    if (t === T0_MS + 3_600_000) {
      snapA = Float32Array.from(p.position);
      headA = Float32Array.from(p.heading);
    }
  }
  // 2–3 h @ 5 s
  for (let k = 0; k < 720; k++) {
    worstDoubleBook = Math.max(worstDoubleBook, doubleBooked(sim.poseAt(T0_MS + 7_200_000 + k * 5_000)));
  }
  ring = {
    sim, p0Count, p0Ids, snapA, headA, worstDoubleBook,
    busy: { uw, out, samples: busySamples, arrivals, dockings: busyDockings, expectedDockingsPerMin },
    outings: { outers: outers.length, departures, returns, startMinSize: startMin.size, concurrentMax, notMoving, wrongSlot, wrongReturn, circuitFlagged },
  };

  // Single 0.5 s × 30 min motion sweep (smooth: 0–15 min @ 0.5 s; spin: 0–20 min @ 1 s; speed: 0–30 min @ 1 s)
  const msim = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
  const loa = model.boats.map((b) => msim.layout.loa[b.hullClass]);
  const caps = model.boats.map((b) => SPEED[b.hullClass] * 1.5 * 1.25); // open-water factor, short-window slack
  const px = new Float32Array(n), pz = new Float32Array(n), ph = new Float32Array(n);
  const spx = new Float32Array(n), spz = new Float32Array(n), sph = new Float32Array(n);
  const prevV = new Float32Array(n);
  const { separation: s } = msim as unknown as { separation: { pushX: Float32Array; pushZ: Float32Array } };
  let maxJump = 0, maxTurn = 0, shoved = 0, smoothSamples = 0;
  let spins = 0, spinChecked = 0, maxV = 0, maxA = 0;
  for (let k = 0; k < 3600; k++) {
    const p = msim.poseAt(T0_MS + k * 500);
    if (k < 1800) {
      for (let i = 0; i < n; i++) {
        // the path itself (the give-way shove is judged separately: it may sidestep, never snap)
        const x = p.position[i * 3] - s.pushX[i], z = p.position[i * 3 + 2] - s.pushZ[i];
        if (k > 0 && moving(p.phase[i])) {
          maxJump = Math.max(maxJump, Math.hypot(x - px[i], z - pz[i]));
          smoothSamples++;
          let d = Math.abs(p.heading[i] - ph[i]) % (2 * Math.PI);
          if (d > Math.PI) d = 2 * Math.PI - d;
          maxTurn = Math.max(maxTurn, d);
        }
        px[i] = x; pz[i] = z; ph[i] = p.heading[i];
        if (Math.hypot(s.pushX[i], s.pushZ[i]) > 0.05) shoved++;
      }
    }
    if ((k & 1) === 0) {
      const sec = k >> 1;
      for (let i = 0; i < n; i++) {
        const isMov = moving(p.phase[i]);
        if (sec < 1200) {
          const x = p.position[i * 3] - s.pushX[i], z = p.position[i * 3 + 2] - s.pushZ[i];
          if (sec > 0 && isMov) {
            const ds = Math.hypot(x - spx[i], z - spz[i]);
            let dh = Math.abs(p.heading[i] - sph[i]) % (2 * Math.PI);
            if (dh > Math.PI) dh = 2 * Math.PI - dh;
            spinChecked++;
            // the hull turns only by moving through the water (a slow yaw at a swing mooring aside)
            if (dh > 0.03 && ds / dh < loa[i] * 0.3) spins++;
          }
          spx[i] = x; spz[i] = z; sph[i] = p.heading[i];
        }
        if (isMov) { maxV = Math.max(maxV, p.speed[i] / caps[i]); if (sec > 0) maxA = Math.max(maxA, Math.abs(p.speed[i] - prevV[i])); }
        prevV[i] = p.speed[i];
      }
    }
  }
  motion = {
    smooth: { maxJump, maxTurn, shoved, samples: smoothSamples },
    spin: { spins, checked: spinChecked },
    speed: { maxV, maxA },
  };
}, 60_000);

describe("HarbourSim", () => {
  it("is deterministic from (model, layout, UTC) and independent of history", () => {
    const t = T0_MS + 3_600_000;
    const { snapA, headA } = ring; // shared sweep has 1,800 samples of history; b has none
    const b = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    const pb = b.poseAt(t);
    expect(Array.from(pb.position)).toEqual(Array.from(snapA));
    expect(Array.from(pb.heading)).toEqual(Array.from(headA));
    // and the 6 h cycle repeats exactly
    const c = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    const pc = c.poseAt(t + CYCLE_S * 1000);
    for (let i = 0; i < pc.count * 3; i++) expect(pc.position[i]).toBeCloseTo(snapA[i], 2);
  });

  it("reconciles counts: one pose per payload coin", () => {
    expect(model.payloadCount).toBe(625);
    expect(model.boats.length).toBe(model.payloadCount);
    expect(ring.p0Count).toBe(model.boats.length);
    expect(new Set(ring.p0Ids).size).toBe(ring.p0Count);
  });

  it("never double-books a berth over a 3-hour sweep", () => {
    expect(ring.worstDoubleBook).toBe(0);
  });

  // (the D22 bands, ~30% under way and 7-16 dockings a minute, are held in the real harbour:
  // harbour-layout.test.ts; this ring harbour funnels every pier through one lane node)
  it("keeps the harbour busy but calm: ~8-18% under way, 6-15 dockings a minute, outings included", () => {
    const minutes = 120, n = model.boats.length;
    const { uw, out, samples, arrivals, dockings, expectedDockingsPerMin } = ring.busy;
    const meanUnderWay = uw / samples, perMin = arrivals / minutes;
    expect(meanUnderWay / n).toBeGreaterThanOrEqual(0.08);
    expect(meanUnderWay / n).toBeLessThanOrEqual(0.18);
    expect(perMin).toBeGreaterThanOrEqual(6);
    expect(perMin).toBeLessThanOrEqual(15);
    // the outings are a share of the life on the water, not all of it
    expect(out / samples).toBeGreaterThan(meanUnderWay * 0.1);
    expect(out / samples).toBeLessThan(meanUnderWay * 0.7);
    expect(dockings).toBe(arrivals);
    expect(expectedDockingsPerMin).toBeGreaterThan(perMin * 0.8);
    expect(expectedDockingsPerMin).toBeLessThan(perMin * 1.25);
  });

  it("harbour outings (decorative) are flagged, staggered, and come back to the same berth", () => {
    const o = ring.outings;
    expect(o.outers).toBeGreaterThan(50);
    // an outing is only ever flagged under way, on the plan, bound back to her own slot
    expect(o.notMoving).toBe(0);
    expect(o.wrongSlot).toBe(0);
    expect(o.wrongReturn).toBe(0);
    expect(o.departures).toBeGreaterThan(80);
    expect(o.returns).toBeGreaterThan(o.departures * 0.85);
    // staggered: departures in most minutes, never a mass exodus
    expect(o.startMinSize).toBeGreaterThan(50);
    expect(o.concurrentMax).toBeLessThan(o.outers * 0.25);
    // circuit hulls never carry the flag
    expect(o.circuitFlagged).toBe(0);
  });

  it("docks each hull at each stop for time ∝ its supply share there", () => {
    const { sim } = ring;
    let checked = 0;
    model.boats.forEach((b, i) => {
      const plan = sim.plan.boats[i];
      if (plan.kind !== "circuit") return;
      let total = 0;
      const byWhere = new Map<string, number>();
      for (let k = 0; k < plan.segKind.length; k++) {
        if (plan.segKind[k] !== SEG_DOCK) continue;
        const d = plan.segEnd[k] - plan.segStart[k];
        const where = sim.layout.slots[plan.segSlot[k]].where;
        byWhere.set(where, (byWhere.get(where) ?? 0) + d);
        total += d;
      }
      for (const s of b.circuit) {
        const got = (byWhere.get(sim.layout.whereOf(s.chain)) ?? 0) / total;
        expect(Math.abs(got - s.share)).toBeLessThan(0.01);
        expect(Math.abs(got - s.rawShare)).toBeLessThan(0.05); // within one quantization step
      }
      checked++;
    });
    expect(checked).toBeGreaterThan(50);
  });

  // S16-I3 is deferred: keep its strict target opt-in; dwell.test.ts reports the measured drift.
  it.runIf(process.env.HARBOUR_D10_STRICT === "1")("empirically: over a cycle, docked time per harbour follows the shares", () => {
    const sim = new HarbourSim(model, layout, T0_MS, null, fixturePlan);
    const circuit = model.boats.map((_, i) => (sim.plan.boats[i].kind === "circuit" ? i : -1)).filter((i) => i >= 0).slice(0, 25);
    const acc = circuit.map(() => new Map<string, number>());
    const step = 20;
    for (let t = 0; t < CYCLE_S; t += step) {
      const p = sim.poseAt(T0_MS + t * 1000);
      circuit.forEach((i, j) => {
        if (!still(p.phase[i])) return;
        const w = sim.layout.slots[p.slot[i]].where;
        acc[j].set(w, (acc[j].get(w) ?? 0) + step);
      });
    }
    circuit.forEach((i, j) => {
      const tot = [...acc[j].values()].reduce((a, b) => a + b, 0);
      for (const s of model.boats[i].circuit) {
        const got = (acc[j].get(sim.layout.whereOf(s.chain)) ?? 0) / tot;
        expect(Math.abs(got - s.share)).toBeLessThan(0.01);
      }
    });
  });

  it("legs are smooth: no position jumps or heading snaps while under way", () => {
    expect(motion.smooth.maxJump).toBeLessThan(3); // < 6 m/s over 0.5 s
    expect(motion.smooth.maxTurn).toBeLessThan(0.35); // < 40°/s
    expect(motion.smooth.samples).toBeGreaterThan(1000);
    expect(motion.smooth.shoved).toBeGreaterThan(0); // the give-way pass is live
  });

  it("casts off without spinning: no hull turns tighter than ~0.6 LOA while making way", () => {
    expect(motion.spin.checked).toBeGreaterThan(1000);
    expect(motion.spin.spins / motion.spin.checked).toBeLessThan(0.01);
  });

  it("keeps sailing speeds sane: harbour pace, no surges", () => {
    expect(motion.speed.maxV).toBeLessThanOrEqual(1);
    expect(motion.speed.maxA).toBeLessThan(0.6); // m/s per second
  });
});

it("finds Titan bow and stern contacts across the former 36 m grid boundary", () => {
  const pair = buildHarbourModel(makePayloads({ n: 2 }), T0_MS, opts);
  pair.boats[0].id = "usdt-tether"; pair.boats[1].id = "usdc-circle";
  const sim = new HarbourSim(pair, layout, T0_MS, null, memoPlanner("grid-titans"));
  interface Second { x: Float32Array; z: Float32Array; sheer: Float32Array; detour: Float32Array }
  const p = sim.pose, { separation: internal } = sim as unknown as { separation: {
    secondAt(k: number, mid: number): Second; shoveSecond(at: Second): void; laneW: Float32Array; sepW: Float32Array; sepZ: Float32Array;
  } };
  // one solved second of the give-way pass, the pair put where the old grid lost them and neither on a detour
  const at = internal.secondAt(T0_MS / 1000, T0_MS / 1000);
  for (const field of [at.x, at.z, at.sheer, at.detour, internal.laneW]) field.fill(0);
  p.phase.fill(PH_SAILING);
  p.heading.fill(Math.PI / 2);
  p.position.set([7.95, 0, 0, 44.05, 0, 0]);
  internal.sepW.fill(1);
  internal.shoveSecond(at);
  expect(Math.abs(internal.sepZ[0]) + Math.abs(internal.sepZ[1])).toBeGreaterThan(0);
});
