import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

it.each([
  ["", []],
  ["?extras=none", ["crowns", "twilight", "nightsky", "storm", "precip", "score", "supersample", "spray", "godrays", "fsr"]],
  ["?extras=all", []],
  ["?extras=-spray,-godrays,-fsr", ["spray", "godrays", "fsr"]],
  ["?extras=-crowns,+spray,-score,+score", ["crowns"]],
  ["?extras=-unknown,+unknown,crowns", []],
  ["?extras=-spray,+spray,-spray", ["spray"]],
  ["?extras=%2Bspray,-precip", ["precip"]],
])("reads %s once per boot, including in production", async (search, disabled) => {
  vi.stubEnv("PROD", true);
  vi.stubGlobal("location", { search });
  vi.resetModules();
  const { EXTRA_NAMES, extraEnabled } = await import("./extras");
  expect(EXTRA_NAMES.filter((name) => !extraEnabled(name))).toEqual(disabled);
  location.search = "?extras=none";
  expect(EXTRA_NAMES.filter((name) => !extraEnabled(name))).toEqual(disabled);
});
