import { expect, it } from "vitest";
import { buildHarbourModel } from "../model/build";
import { buildPlan } from "./plan";
import { HarbourSim } from "./sim";
import { makeCoins, makeLayout, makePayloads, PIERED, T0_MS } from "./test-fixtures";

// A wall-clock measurement. Vitest runs this file before starting the parallel suite.
it("poses 700 hulls well inside the frame budget", () => {
  const layout = makeLayout();
  const coins = [...makeCoins(), ...makeCoins().slice(0, 75).map((c) => ({ ...c, id: c.id + "-b" }))];
  const big = buildHarbourModel(makePayloads({ coins }), T0_MS, { pieredChains: PIERED, dead: [] });
  const sim = new HarbourSim(big, layout, T0_MS, null, buildPlan);
  for (let k = 0; k < 200; k++) sim.poseAt(T0_MS + k * 16); // warm paths
  const t0 = performance.now();
  const N = 600;
  for (let k = 0; k < N; k++) sim.poseAt(T0_MS + 3200 + k * 16);
  const per = (performance.now() - t0) / N;
  expect(sim.pose.count).toBe(700);
  expect(per).toBeLessThan(1.5);
});
