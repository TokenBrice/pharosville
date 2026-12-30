// ESLint flat config for PharosVille.
//
// Wave 4 #24 (maint F4): wires the ESLint lane with @typescript-eslint and
// react-hooks. Type-info-aware rules (recommended-type-checked) are NOT
// enabled yet — they require project parsing and are slow/strict; defer.
//
// Wave 4 #25 / Round 2 #15 (maint F10): `no-restricted-imports` guards the
// runtime-neutral `shared/**` boundary documented in `shared/AGENTS.md` and
// keeps browser and schema libraries out of the `functions/**` Worker bundle.
//
// Note: `npm run lint` runs with `--max-warnings=0`, so rules configured as
// `"warn"` below still fail the lint gate; the level only marks legacy-cleanup
// severity relative to hard `"error"` rules.

import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "test-results/**",
      "playwright-report/**",
      "output/**",
      "outputs/**",
      ".wrangler/**",
      ".cache/**",
      ".playwright-mcp/**",
      ".worktrees/**",
      // Agent state, skills and planning scratch: none of it ships.
      ".agents/**",
      ".claude/**",
      ".codex/**",
      ".superpowers/**",
      "agents/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    // Browser + Node globals cover the TS app, the Vite/Wrangler config
    // surface, and the .mjs guard scripts under scripts/.
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      // Underscore-prefixed args/vars are the existing convention for
      // intentionally-unused values; keep it tolerated.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
      // Blocking under `npm run lint` (`--max-warnings=0`); tagged "warn" only
      // to distinguish legacy hook-cleanup conventions from hard errors.
      "react-hooks/exhaustive-deps": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/set-state-in-effect": "warn",
      // Blocking under `npm run lint` (`--max-warnings=0`); kept at "warn"
      // severity as legacy-style diagnostics.
      "no-useless-escape": "warn",
      "no-control-regex": "warn",
      "no-useless-assignment": "warn",
      "preserve-caught-error": "warn",
      "@typescript-eslint/no-empty-object-type": "warn",
    },
  },
  {
    // TypeScript already enforces undeclared-identifier checks; the core
    // `no-undef` rule duplicates that and produces false positives for
    // ambient types. Disable it in TS files per typescript-eslint guidance.
    files: ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts"],
    rules: {
      "no-undef": "off",
    },
  },
  {
    // Round 2 #15 (maint F10): mechanically enforce the `shared/**` boundary
    // contract described in `shared/AGENTS.md`: no `src/**` or `functions/**`
    // imports at any depth, no React/three/Node modules, no DOM globals.
    // Frontend code reaches shared modules through `@shared/...`.
    files: ["shared/**/*.{ts,tsx,mts,mjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^@/|(?:^|/)(?:src|functions)(?:/|$)",
              message:
                "shared/** must be runtime-neutral; do not import from src/** or functions/**.",
            },
            {
              regex: "^(?:react|react-dom|three)(?:/|$)",
              message:
                "shared/** must be runtime-neutral; React and three imports belong in src/**.",
            },
            {
              regex: "^node:",
              message: "shared/** must be runtime-neutral; it also runs in the browser and the Worker.",
            },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        ...["window", "document", "localStorage", "sessionStorage", "navigator"].map((name) => ({
          name,
          message: "shared/** must be runtime-neutral; DOM access belongs in src/**.",
        })),
      ],
    },
  },
  {
    // The Worker bundle stays small and DOM-free. Dependency-free `src/**`
    // leaves (version, error diagnostics, season calendar) are allowed.
    files: ["functions/**/*.{ts,tsx,mts,mjs}"],
    ignores: ["functions/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?:three|react|react-dom|zod)(?:/|$)",
              message: "functions/** ships in the Pages Worker; keep three, React and zod out of it.",
            },
          ],
        },
      ],
    },
  },
  {
    // The world's lower layers never reach up into the DOM panels: what both need
    // lives in a neutral module (`model/events.ts` carries the shared events).
    files: ["src/harbour/{engine,layout,fleet}/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?:@/harbour/|(?:\\./)?(?:\\.\\./)+(?:(?:.*/)?harbour/)?)ui(?:/|$)",
              message:
                "engine/, layout/ and fleet/ must not import src/harbour/ui/**; move the shared part to a neutral module such as model/.",
            },
          ],
        },
      ],
    },
  },
);
