import { defineConfig } from "@playwright/test";
import {
  buildBrowserProjects,
  buildSharedUse,
  shouldReuseExistingServer,
} from "./tests/helpers/playwright-config";

const BASE_URL = "http://127.0.0.1:4173";
const sharedUse = buildSharedUse(BASE_URL, "on-first-retry");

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
