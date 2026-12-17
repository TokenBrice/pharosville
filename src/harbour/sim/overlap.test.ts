import { snapshotPayloads } from "../__fixtures__/recorded-fleet";
import { expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import seedJson from "../data/sim-seeds.json";
import type { HarbourLayout } from "../layout/types";
import { buildHarbourModel } from "../model/build";
import { footprint } from "./footprint";
import { buildSimLayout } from "./layout-graph";
import { seedOutings } from "./outings";
import { buildPlan, seedLegTimes } from "./plan";
import { buildPlanLegPath, pathKey, planPathRequests, reservePlanHolds } from "./plan-paths";
import type { SimSeeds } from "./seeds";
import { HarbourSim } from "./sim";
import { loadCoast } from "./test-coast";
import { makePayloads, T0_MS } from "./test-fixtures";

const layout = layoutJson as unknown as HarbourLayout;
const seeds = seedJson as unknown as SimSeeds;
const coastPromise = loadCoast(layout);

for (const epoch of [1794165544398, 1794189387491, T0_MS]) it(`separates the fleet at ${epoch} and over the following hour`, async () => {
  const payloads = epoch === T0_MS ? makePayloads({ n: 657 }) : snapshotPayloads(epoch);
  const coast = await coastPromise;
  const model = buildHarbourModel(payloads, epoch, { pieredChains: layout.piers.map((p) => p.chain) });
  const L = buildSimLayout(layout, coast), base = L.slots.length;
  seedLegTimes(L, seeds.legs); seedOutings(L, seeds.outings);
  const planned = new Map<string, ReturnType<typeof buildPlanLegPath>>();
  const plan = buildPlan(model, L, planned);
  expect(model.boats.length + (model.excludedCount ?? 0)).toBe(payloads.stablecoins!.data!.peggedAssets.length);
  expect(model.boats.length + (model.excludedCount ?? 0)).toBe(657);
  if (epoch === T0_MS) expect(model.boats).toHaveLength(657);
  else {
    expect(model.coreCount).toBe(229);
    expect(model.reserveCount).toBe(13);
    expect(model.boats).toHaveLength(242);
  }
  const sailing = plan.boats.filter((_, i) => model.boats[i].state !== "shoals" && model.boats[i].state !== "wrecked");
  const sim = new HarbourSim(buildHarbourModel({}, epoch), layout, epoch, coast);
  sim.seedLegTimes(seeds.legs); sim.seedOutings(seeds.outings);
  const built = new Set<string>();
  const paths = (now: number) => {
    const req = planPathRequests(sailing, now, (key) => built.has(key));
    return [...req.now, ...req.soon].map((r): [string, ReturnType<typeof buildPlanLegPath>["path"], boolean] => {
      const key = pathKey(...r);
      const result = ((r[3] & 0x7f) === 0 ? planned.get(key) : undefined) ?? buildPlanLegPath(L, base, ...r);
      built.add(key); return [key, result.path, result.bad];
    });
  };
  const initial = paths(epoch), holds = reservePlanHolds(L, sailing, initial);
  sim.setModel(model, epoch, { plan, rafts: L.slots.slice(base), paths: initial, holds });
  const beams = Float64Array.from(model.boats, (b) => footprint(b, L).beam);
  const live: number[] = [];
  for (let i = 0; i < model.boats.length; i++) {
    const st = model.boats[i].state;
    if (st !== "shoals" && st !== "wrecked") live.push(i);
  }
  const failures: unknown[] = [];
  // Capture clocks advance during load: include the reported sailing collision at epoch +42 s,
  // then sample each minute through the hour (including boats whose routes fail later).
  for (const seconds of [...Array.from({ length: 61 }, (_, i) => i), ...Array.from({ length: 59 }, (_, i) => (i + 2) * 60)]) {
    const minute = seconds / 60;
    const now = epoch + seconds * 1000;
    if (minute) { const entries = paths(now); sim.seedPaths(sim.plan, entries, reservePlanHolds(L, sailing, entries)); }
    const p = sim.poseAt(now), pos = p.position;
    for (let a = 0; a < live.length; a++) {
      const i = live[a], ix = pos[i * 3], iz = pos[i * 3 + 2], bi = beams[i];
      for (let b = a + 1; b < live.length; b++) {
        const j = live[b];
        const dx = ix - pos[j * 3], dz = iz - pos[j * 3 + 2];
        const separation = (bi + beams[j]) / 2;
        if (dx * dx + dz * dz < separation * separation) {
          failures.push({ minute, ids: [p.ids[i], p.ids[j]], distance: Math.hypot(dx, dz), separation, phase: [p.phase[i], p.phase[j]], slots: [p.slot[i], p.slot[j]] });
        }
      }
    }
  }
  expect(failures).toEqual([]);
}, 240_000);
