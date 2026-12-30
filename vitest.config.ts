import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { staticDataProjections } from "./scripts/vite/static-data-plugin";

const poseBudget = "src/harbour/sim/pose-budget.test.ts";
const archipelagoTests = [
  "scripts/harbour/archipelago/archipelago.test.ts",
  "scripts/harbour/archipelago/botany.test.ts",
];

export default defineConfig({
  plugins: [staticDataProjections(), react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    exclude: ["node_modules/**", "dist/**"],
    // Wall-clock performance must not include time waiting behind other Vitest workers.
    projects: [
      { extends: true, test: { name: "pose-budget", include: [poseBudget], sequence: { groupOrder: 0 } } },
      { extends: true, test: {
        name: "suite",
        sequence: { groupOrder: 1 },
        exclude: [poseBudget],
        include: [
          "src/**/*.test.ts",
          "src/**/*.test.tsx",
          "functions/**/*.test.ts",
          "shared/**/*.test.ts",
          "tests/qa/**/*.test.mjs",
        ],
      } },
      // The archipelago and botany tests validate the committed world in parallel with
      // `suite` (`groupOrder: 1`); keep their 300 s budget for slower GitHub Actions runners.
      { extends: true, test: {
        name: "archipelago",
        sequence: { groupOrder: 1 },
        include: archipelagoTests,
        testTimeout: 300_000,
        hookTimeout: 300_000,
      } },
      // Opt-in fresh-compile lane (`npm run test:world`); excluded from default `npm test`
      // via explicit `--project` selection and executed in the CI `world` job when inputs change.
      { extends: true, test: {
        name: "world-compile",
        include: ["scripts/harbour/archipelago/compile.test.ts"],
        testTimeout: 300_000,
        hookTimeout: 300_000,
      } },
    ],
    setupFiles: ["./src/test-setup.ts"],
    // Vitest's 5 s default is wrong for this suite. Many cases build a whole
    // PharosVille world, its terrain and its renderer from scratch, which
    // costs over a second on a fast workstation and three to four times that
    // on a GitHub Actions runner. Four separate cases were failing in CI at
    // 5.0-5.6 s while passing locally, and chasing them one at a time just
    // surfaced the next one. 20 s keeps a genuine hang failing fast without
    // making correct, inherently heavy tests flaky on slower hardware; it
    // weakens no assertion. world-renderer.test.ts keeps its own 120 s
    // override for the cold-render cases.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
