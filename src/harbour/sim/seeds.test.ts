import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import seedJson from "../data/sim-seeds.json";
import footprints from "./hull-footprints.json";
import type { HarbourLayout } from "../layout/types";
import { buildHarbourModel } from "../model/build";
import { makeArchipelagoLayout } from "./archipelago-fixture";
import { buildSimLayout } from "./layout-graph";
import type { CoastGrid } from "./obstacles";
import { seedOutings } from "./outings";
import { seedLegTimes } from "./plan";
import { buildPlanLegPath } from "./plan-paths";
import { matchingSeeds, SIM_SEED_VERSION, SIM_SEED_VERSION_V3, simSeedKey, simSeedVersion, type SimSeeds } from "./seeds";
import { HarbourSim } from "./sim";
import { loadCoast } from "./test-coast";
import { makePayloads, T0_MS } from "./test-fixtures";
import { memoPlanner } from "./test-planner";

const layout = layoutJson as unknown as HarbourLayout, seed = seedJson as unknown as SimSeeds;
// Keep separate tags: the parity test asserts that direct and seeded planning match bit for bit.
const directPlan = memoPlanner("direct");
const seededPlan = memoPlanner("seeded");
let coast: CoastGrid;
beforeAll(async () => { coast = await loadCoast(layout); });

describe("versioned exact layout seeds", () => {
  it("records the current transitive generator sources (regenerate after algorithm changes)", async () => {
    const hash = createHash("sha256");
    for (const path of seed.sources) hash.update(path).update(await readFile(new URL("../../../" + path, import.meta.url)));
    expect(hash.digest("hex")).toBe(seed.algorithms);
  });

  it("matches only the authored layout, coast bytes and seed version", async () => {
    expect(await matchingSeeds(seed, layout, coast)).toBe(true);
    expect(seed.outings.lanes).toBeNull();
    expect(await matchingSeeds({ ...seed, version: seed.version + 1 }, layout, coast)).toBe(false);
    expect(await matchingSeeds(seed, { ...layout, piers: [] }, coast)).toBe(false);
    const changed = { ...coast, data: coast.data.slice() }; changed.data[0] ^= 1;
    expect(await matchingSeeds(seed, layout, changed)).toBe(false);
    expect(await matchingSeeds(seed, layout, null)).toBe(false);
  });

  it("rejects seeds when a rendered footprint changes at the same layout and coast", async () => {
    const beam = footprints[0].beam_m;
    try {
      footprints[0].beam_m += 0.1;
      expect(await matchingSeeds(seed, layout, coast)).toBe(false);
    } finally { footprints[0].beam_m = beam; }
  });

  it("keys archipelago seeds apart from v1/v2 ones (and leaves v2 keys untouched)", async () => {
    const arch = makeArchipelagoLayout();
    const v2 = { ...layout, version: 2 } as HarbourLayout;
    expect(simSeedVersion(v2)).toBe(SIM_SEED_VERSION);
    expect(simSeedVersion(arch)).toBe(SIM_SEED_VERSION_V3);
    expect(SIM_SEED_VERSION_V3).not.toBe(SIM_SEED_VERSION);
    const v3Key = await simSeedKey(arch, null);
    expect(v3Key).not.toBe(await simSeedKey({ ...arch, version: 2 } as HarbourLayout, null));
    expect(await matchingSeeds({ ...seed, key: v3Key }, arch, null)).toBe(seed.version === SIM_SEED_VERSION_V3);
  });

  it.each(["fleet", "stale"])("preserves every plan, route and pose field bit for bit for %s", (scenario) => {
    const payloads = makePayloads();
    const now = scenario === "stale" ? T0_MS + 7_200_000 : T0_MS;
    const model = buildHarbourModel(payloads, now, { pieredChains: layout.piers.map((p) => p.chain), dead: [] });
    const direct = new HarbourSim(model, layout, now, coast, directPlan);
    const L = buildSimLayout(layout, coast);
    seedLegTimes(L, seed.legs); seedOutings(L, seed.outings);
    const seeded = new HarbourSim(model, L, now, null, seededPlan);
    expect(seeded.plan.boats).toStrictEqual(direct.plan.boats);
    expect(seeded.plan.stats).toStrictEqual(direct.plan.stats);
    const request = direct.pathRequests(now), base = direct.layout.slots.length - direct.rafts().length;
    for (const [from, to, cls, loop, loa, beam] of [...request.now, ...request.soon]) {
      expect(buildPlanLegPath(seeded.layout, base, from, to, cls, loop, loa, beam)).toStrictEqual(buildPlanLegPath(direct.layout, base, from, to, cls, loop, loa, beam));
    }
    for (const delta of [0, 1, 1000, 60_000, 240_000]) expect(seeded.poseAt(now + delta)).toStrictEqual(direct.poseAt(now + delta));
  }, 120_000);
});
