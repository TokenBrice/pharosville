# PharosVille Agent Onboarding

Last updated: 2026-12-30

Use this after `AGENTS.md` to route the current task. Keep startup small:
read only the docs needed for the change in front of you.

## Start

1. Install dependencies:

   ```bash
   npm ci
   ```

2. Check local state and required files:

   ```bash
   npm run onboard:agent
   ```

3. Before debugging missing ships/data:

   ```bash
   npm run setup:local-api-key
   npm run smoke:api-local
   npm run smoke:dev-proxy
   ```

The hard rules (repository scope, same-origin `/api/*`, server-side key, 720×600
size gate, real-GPU captures, scratch directories) are in [`AGENTS.md`](../../AGENTS.md).

## Task Routing

| Task | Read only if needed | First checks |
| --- | --- | --- |
| App shell, API proxy, metadata, viewport gate, first-paint poster | `docs/pharosville/CONTRACTS.md`, `docs/pharosville/ARCHITECTURE.md`, `docs/pharosville-page.md` | `npm run validate:changed` |
| The Harbour world: meaning, art direction, circuits, minimal UI | `docs/pharosville/ART_DIRECTION.md`, `docs/pharosville/ARCHITECTURE.md` | `npx vitest run src/harbour` |
| Engine, renderer, systems, sea/sky/beam, fleet | `docs/pharosville/ARCHITECTURE.md`, `src/harbour/systems.ts` (order = update order) | `npx vitest run src/harbour`, then `npm run preview -- --url http://localhost:5173/` |
| Data feed, model, sim (boat circuits) | `docs/pharosville/ARCHITECTURE.md`, `src/harbour/data/fetch.ts` | `npx vitest run src/harbour/data src/harbour/model src/harbour/sim` |
| Chart UI (hover tag, panel, ledger, search) | `src/harbour/ui/` | `npx vitest run src/harbour/ui` |
| Production mount and poster crossfade | `src/harbour/app/harbour-app.tsx`, `src/client.tsx` | `npm test -- src/client.test.tsx`, `npm run check:viewport-gate`, then the real-browser gate check in `docs/pharosville/TESTING.md` (`--log-requests`) |
| Visual evidence, look, frame time | `docs/pharosville/TESTING.md` | `npm run preview -- --url http://localhost:5173/` for anything you LOOK at or quote a frame time from; `npm run test:visual` only for DOM assertions |
| Audio | `docs/pharosville/CONTRACTS.md` (Sound and reduced motion), `docs/pharosville/TESTING.md` (Audio QA) | `npx vitest run src/harbour/audio`, then `npm run audio:gate -- --hybrid` |
| Archipelago compiler, pharos-watch data sync | `scripts/harbour/archipelago/README.md`, `docs/pharosville/OPERATIONS.md` (sync) | `npx vitest run --project archipelago`, `npm run world:check -- --stage .` |
| Security headers, edge Functions | `docs/pharosville/SECURITY_HEADERS.md`, `docs/pharosville/CONTRACTS.md` | `npx vitest run functions`, `npm run check:security-headers:static` |
| Operations, monitoring, client errors | `docs/pharosville/OPERATIONS.md`, `docs/pharosville/OBSERVABILITY.md` | `npm run smoke:live -- --url https://pharosville.pharos.watch` |
| Versioned release, tag, or GitHub Release | `docs/pharosville/RELEASES.md` | `npm run check:release-contract` |
| Docs/process only | `docs/pharosville/README.md` | `npm run validate:docs` |
| Unknown or mixed scope | this file, then exact source files | `npm run validate:changed` |

## Shortcuts

Create a worktree:

```bash
npm run worktree:new -- <name> --branch <branch-name> --install
```

One-shot bootstrap:

```bash
npm run agent:init -- [worktree-name] --branch <branch-name> --install
```

Plan scaffold:

```bash
npm run agent:plan:new -- <slug>
```

## Avoid

- Looking for committed screenshot baselines to regenerate. There are none: the visual lane asserts DOM state and telemetry.
- Encoding meaning only in WebGL without a hover tag, side panel or ledger reading for it (D11: text on demand only).
- Reintroducing a renderer switch or a graphical fallback.
- Editing files in the archipelago compiler's import closure casually: `compilerClosure` hashes them, so `npm run world:check` fails until the world is rebuilt. Never hand-edit `src/harbour/data/sim-seeds.json`; the compiler writes it.
- Accepting a shader identity change blindly. If a GLSL change is intended, rerun `src/harbour/engine/shader-identity.test.ts` with `UPDATE_SHADER_IDENTITY=1` and review the diff.
- Treating old `agents/*plan*.md` files as authoritative over current code and docs.
