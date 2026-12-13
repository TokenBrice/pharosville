import { defineConfig } from "vitest/config";

// The application test projects intentionally enumerate only runtime paths.
export default defineConfig({
  test: { include: ["scripts/harbour/archipelago/*.test.ts"], hookTimeout: 60_000, testTimeout: 60_000 },
});
