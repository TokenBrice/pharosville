import { beforeAll, describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import seedJson from "../data/sim-seeds.json";
import type { HarbourLayout } from "../layout/types";
import { buildHarbourModel } from "../model/build";
import { buildSimLayout } from "./layout-graph";
import type { CoastGrid } from "./obstacles";
import { seedOutings } from "./outings";
import { buildPlan, seedLegTimes } from "./plan";
import { buildPlanLegPath } from "./plan-paths";
import type { SimSeeds } from "./seeds";
import { HarbourSim } from "./sim";
import { loadCoast } from "./test-coast";
import { makeCoins, makePayloads, T0_MS } from "./test-fixtures";

const layout = layoutJson as unknown as HarbourLayout, seed = seedJson as unknown as SimSeeds;
let coast: CoastGrid;
beforeAll(async () => { coast = await loadCoast(layout); });

describe("versioned exact layout seeds (class-crossing)", () => {
  it("preserves every plan, route and pose field bit for bit for class-crossing", () => {
    const coins = makeCoins();
    // Real allocator inputs change; no quantization or special-casing may suppress this replan.
    coins[0] = { ...coins[0], circulating: { peggedUSD: 10_000_000 } };
    const model = buildHarbourModel(makePayloads({ coins }), T0_MS, { pieredChains: layout.piers.map((p) => p.chain), dead: [] });
    const direct = new HarbourSim(model, layout, T0_MS, coast, buildPlan);
    const L = buildSimLayout(layout, coast);
    seedLegTimes(L, seed.legs); seedOutings(L, seed.outings);
    const seeded = new HarbourSim(model, L, T0_MS, null, buildPlan);
    expect(seeded.plan.boats).toStrictEqual(direct.plan.boats);
    expect(seeded.plan.stats).toStrictEqual(direct.plan.stats);
    const request = direct.pathRequests(T0_MS), base = direct.layout.slots.length - direct.rafts().length;
    for (const [from, to, cls, loop, loa, beam] of [...request.now, ...request.soon]) {
      expect(buildPlanLegPath(seeded.layout, base, from, to, cls, loop, loa, beam)).toStrictEqual(buildPlanLegPath(direct.layout, base, from, to, cls, loop, loa, beam));
    }
    for (const delta of [0, 1, 1000, 60_000, 240_000]) expect(seeded.poseAt(T0_MS + delta)).toStrictEqual(direct.poseAt(T0_MS + delta));
  }, 120_000);
});
