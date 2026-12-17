import { defineConfig } from "@playwright/test";
import {
  PHAROSVILLE_BASE_VIEWPORT,
  buildBrowserProjects,
  shouldReuseExistingServer,
} from "./tests/helpers/playwright-config";

const BASE_URL = "http://127.0.0.1:4173";
const sharedUse = {
  baseURL: BASE_URL,
  viewport: PHAROSVILLE_BASE_VIEWPORT,
  contextOptions: {
    reducedMotion: "reduce" as const,
  },
  trace: "on-first-retry" as const,
};

export default defineConfig({
  testDir: "./tests/visual",
  retries: 1,
  timeout: 60_000,
  workers: 1,
  expect: {
    timeout: 15_000,
  },
  use: sharedUse,
  projects: buildBrowserProjects(sharedUse),
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 4173",
    url: BASE_URL,
    reuseExistingServer: shouldReuseExistingServer(),
    timeout: 120_000,
  },
});
