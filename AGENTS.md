# PharosVille Agent Guide

Use `agents/` for plans and `outputs/` for captures, renders and scratch files.
The maintained dev server is http://localhost:5173/.
Use `rg --no-ignore` or an explicit file path to search bulk assets and data excluded by `.ignore`.

## Hard Rules

- Stay in this checkout or its `.worktrees/<name>` unless the operator authorizes a specific outside read.
- PharosVille is independent of `TokenBrice/pharos-watch`. Never edit, clean up, merge or deploy the host repo from here.
- Canonical remote is `https://github.com/TokenBrice/pharosville.git`. The app is at `https://pharosville.pharos.watch/`.
- `src/` owns the React/Three.js/WebGL app. `shared/` holds copied runtime-neutral contracts and data logic.
- Browser code calls same-origin `/api/*` only. The Pages Function `functions/api/[[path]].ts` proxies allowlisted reads to `PHAROS_API_BASE`.
- Keep the Cloudflare Pages secret `PHAROS_API_KEY` server-side. Never expose it in `VITE_*`, static JS, HTML, query strings, logs, docs or fixtures.
- Both screen and window must meet `720×600` (sorted long × short side) before mounting the world or fetching world data.
  Never gate on `(orientation: portrait)`. See `docs/pharosville/CONTRACTS.md`.
- Judge looks and frame times only with `npm run preview` on a real GPU, never a Playwright browser. See `docs/pharosville/TESTING.md`.
- Capture only via `scripts/harbour/shot.mjs` or `connectShared` in `scripts/harbour/shared-browser.mjs`. Serialise captures on one persistent headless Chrome per profile (`CHROME_PATH`). Never open desktop windows, use `chromium.launch`, run headed Playwright or start `google-chrome` yourself.
- Only `.github/workflows/release.yml` publishes versions after a green `main` deploy. Never create semantic tags or GitHub Releases manually. Follow `docs/pharosville/RELEASES.md`.
- Never commit `dist/`, `test-results/`, local env files or scratch artifacts.

## Startup

1. Run `git status --short`.
2. Run `npm run onboard:agent`.
3. Follow `docs/pharosville/AGENT_ONBOARDING.md` and read only the docs it names for your task.

## Validation

Use the smallest relevant check while iterating. For mixed or uncertain scope,
run `npm run validate:changed`. Run `npm run validate:release` before claiming
release confidence. After deployment, run
`npm run smoke:live -- --url https://pharosville.pharos.watch`.
