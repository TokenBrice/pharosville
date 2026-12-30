# Shared Agent Guide

Applies to `shared/**`.

## Scope

- `shared/**` is copied runtime-neutral contract/data logic used by standalone PharosVille.
- Treat copied shared data and helper modules as an import boundary for this app, not as the full host repository source of truth.
- Do not import from `src/**`, `functions/**`, or local sibling repositories.
- Do not assume host-repo-only scripts, docs, Worker code, or deployment settings exist here.

## Rules

- `shared/lib/**` must stay runtime-neutral and avoid frontend-only or Worker-only globals unless explicitly abstracted.
- Import shared runtime logic as `@shared/lib/...` from frontend code; import shared type/schema modules as `@shared/types...`. Avoid relative cross-boundary imports.
- `shared/types/pharosville.ts` holds the API payload schemas. Keep constants the edge needs in the Zod-free `shared/types/pharosville-endpoint-keys.ts`; `functions/**` must not load `zod`.
- Active stablecoin ids come only from `shared/lib/stablecoins/runtime-active-ids.ts`. The full upstream registry is not copied here: `shared/data/stablecoins/runtime-slim.json` holds the frozen cemetery rows only, and pre-launch coins live in `src/harbour/data/prelaunch.json`.

## Common Checks

- `npm run typecheck`.
- `npm run build` when exported types or shared imports change.
- `npm test` runs the default suite. `vitest.config.ts` includes `shared/**/*.test.ts` in it, so every shared test must be standalone-safe.
- Run one shared test by path while iterating, for example `npx vitest run shared/lib/selection-link.test.ts`.
