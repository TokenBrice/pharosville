import { afterEach, expect, it, vi } from "vitest";
import { sceneParams } from "./scene-params";

afterEach(() => { vi.unstubAllEnvs(); });

it("keeps the requested composition without pinning market conditions on a public link", () => {
  vi.stubEnv("DEV", false);
  const q = sceneParams("?season=spring&t=6.5&view=heart&sea=3&debugWake=1&debugSea=2&cloud=1&wind=1&lamp=2&reach=1&front=DANGER&rainbow=1&squall=1");
  expect(q.toString()).toBe("season=spring&t=6.5&view=heart");
});

it("lets invalid development controls fall through to the model", () => {
  vi.stubEnv("DEV", true);
  expect(sceneParams("?sea=NaN&lamp=3&reach=Infinity&wind=bad&cloud=").toString()).toBe("");
  expect(sceneParams("?sea=0&lamp=2&reach=0.4&wind=0").toString()).toBe("sea=0&lamp=2&reach=0.4&wind=0");
});
