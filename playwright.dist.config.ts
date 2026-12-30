import { defineConfig } from "@playwright/test";
import {
  PHAROSVILLE_BASE_VIEWPORT,
  buildBrowserProjects,
} from "./tests/helpers/playwright-config";

const BASE_URL = "http://127.0.0.1:4174";
const sharedUse = {
  baseURL: BASE_URL,
  viewport: PHAROSVILLE_BASE_VIEWPORT,
  contextOptions: {
    reducedMotion: "reduce" as const,
  },
  trace: "retain-on-failure" as const,
};

export default defineConfig({
  testDir: "./tests/visual",
  // Failure-path DOM tests have historically spent 20-26 s reaching eventual
  // denial/error states on 2-vCPU CI runners, so keep a 90 s ceiling until the
  // current CI image is re-measured.
  timeout: 90_000,
  workers: 1,
  expect: {
    // Eventual failure-path DOM assertions resolve as soon as the expected
    // state arrives; keep the 45 s ceiling from the 2-vCPU CI measurements
    // (19.9 s, 25.5 s, 26.3 s) until re-measured on the current CI image.
    timeout: 45_000,
  },
  use: sharedUse,
  projects: buildBrowserProjects(sharedUse),
  webServer: {
    command: "npm run serve:dist -- --host 127.0.0.1 --port 4174",
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
