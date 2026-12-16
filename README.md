# PharosVille

[![CI / Deploy](https://github.com/TokenBrice/pharosville/actions/workflows/deploy-cloudflare.yml/badge.svg)](https://github.com/TokenBrice/pharosville/actions/workflows/deploy-cloudflare.yml)
[![Live Canary](https://github.com/TokenBrice/pharosville/actions/workflows/canary-smoke.yml/badge.svg)](https://github.com/TokenBrice/pharosville/actions/workflows/canary-smoke.yml)
[![CodeQL](https://github.com/TokenBrice/pharosville/actions/workflows/codeql.yml/badge.svg)](https://github.com/TokenBrice/pharosville/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

PharosVille turns live Pharos stablecoin signals into a desktop-only maritime observatory built with React, Three.js, TypeScript, Vite, and Cloudflare Pages.

[Open PharosVille](https://pharosville.pharos.watch/) | [Changelog](./CHANGELOG.md) | [Roadmap](./ROADMAP.md) | [Architecture](./docs/pharosville/ARCHITECTURE.md) | [Contributing](./CONTRIBUTING.md) | [Security](./SECURITY.md)

![The Pharos and the Archipelago of the Middle Sea at golden hour](./public/og-card.png)

![PharosVille desktop shell](./docs/pharosville/media/pharosville-desktop-shell.png)

## What It Shows

The Archipelago of the Middle Sea is printed as a woodblock: the Pharos of Alexandria and Ethereum's home port at the centre, seven outer chain ports with their own monuments, and the Red Passage between them. Follow a ship through the passage or open its record to inspect the underlying Pharos readings.

- stablecoin supply, presence, and identity as ships sailing between chain ports
- the Pharos Stability Index as the lighthouse beam; off-peg share, stress and staleness as sea state, weather and fog
- tokenized funds anchored apart in Reserve Anchorage
- Wreck Cove: 135 wrecks for the dead and frozen stablecoins, shaped by cause of death
- detail panels and an accessibility ledger that mirror world semantics

The world needs room to chart: both the screen and the window must meet the `720×600` size profile (long side × short side), which admits desktops, laptops, unfolded foldables and tablets either way up. Smaller screens and windows get the welcome page and never mount the world runtime or fetch world data. The test is a size test, not an orientation test — a tall desktop window is not a phone.

## Trust Boundaries

PharosVille is an interpretive data visualization, not financial advice.

It does not provide:

- wallet connection
- trading
- custody
- user accounts
- browser-exposed API credentials

The browser calls same-origin `/api/*` paths only. `functions/api/[[path]].ts` proxies the allowlisted PharosVille read endpoints to `PHAROS_API_BASE` and injects `PHAROS_API_KEY` server-side. Never expose `PHAROS_API_KEY` as `VITE_*`, static JavaScript, HTML, query strings, logs, docs, or fixtures.

## Architecture

At a high level:

1. A tiny same-origin bootstrap checks the screen and window before importing React or the world; unsupported viewports keep the welcome page and request no live feeds.
2. The browser requests same-origin `/api/*` endpoints.
3. Cloudflare Pages Functions proxy only the allowed PharosVille read paths.
4. `src/harbour/` turns that data into The Harbour: a three.js WebGL2 world, rendered through a Woodblock MRT press, where every active core stablecoin is a boat sailing between chain harbours in proportion to its supply (with tokenized reserve funds anchored separately in Reserve Anchorage), the lighthouse beam is the Stability Index, and sea, weather and fog carry peg, stress and staleness.
5. `src/harbour/app/` mounts the Engine, its world systems and the chart-paper UI from a lazily loaded chunk; a poster paints first and crossfades over 500 ms only after the reveal policy has a rendered world or complete fleet revision. Flora, ground cover and port monuments load after the first fleet frame.
6. A generated asset registry maps runtime media, fonts and shell CSS to content-hashed immutable paths; three lossless Brotli packs (`kit-lod`, deferred `kit-full`, `civic`) reduce geometry requests. Production retains the current and preceding release's assets for old tabs and supported rollback.
7. Runtime media stays same-origin; if WebGL2 cannot start, the poster stays up with the guide and Pharos links. Slow fresh data may reveal an empty harbour before the complete fleet arrives; an unavailable fleet is never replaced with invented boats.

For the full implementation map, see [Architecture](./docs/pharosville/ARCHITECTURE.md).

## Repo Map

- `src/` - PharosVille React shell and viewport gate; `src/harbour/` is the Harbour world (engine, systems, data, UI)
- `shared/` - runtime-neutral PharosVille API contract and data logic
- `functions/` - Cloudflare Pages Function proxy and server-side response hardening
- `public/harbour/` - checked runtime media: archipelago cells, the Pharos, port monuments, civic and boat kits, flora, the occlusion BVH, the sea mask, emblem/crest atlases and the first-paint posters
- `scripts/harbour/archipelago/` - the archipelago world compiler (`npm run world:build`, `npm run world:check`)
- `docs/pharosville/` - architecture, testing, operations, visual, and asset-maintenance docs
- `.github/workflows/` - deploy, canary, CodeQL, and dependency/security automation
- `agents/` - active planning and handoff artifacts
- `outputs/` - scratch screenshots, renders, and generated test artifacts

## Local Development

Use Node 24:

```bash
npm ci
npm run hooks:install
npm run onboard:agent
npm run dev
```

The maintained local dev server is `http://localhost:5173/`. `npm run hooks:install` points Git at `.githooks/`, whose pre-push hook runs the changed-files gate (or the deploy gate for `main`).

`npm run dev` proxies same-origin `/api/*` through `functions/api/[[path]].ts`, which requires `PHAROS_API_KEY` server-side. The dev proxy resolves `PHAROS_API_KEY` in this order:

1. `process.env.PHAROS_API_KEY`
2. `.env.local` in the current worktree
3. `.env.local` in the main worktree, auto-discovered for linked worktrees
4. `.git/pharosville.env.local`, shared across worktrees

Initialize or update the shared key file:

```bash
npm run setup:local-api-key
```

Smoke the allowlisted Pharos endpoints before debugging missing local data:

```bash
npm run smoke:api-local
npm run smoke:dev-proxy
```

## Validation

Use the smallest relevant check while iterating:

```bash
npm run validate:changed
```

Common focused checks:

```bash
npm run validate:docs
npm run typecheck
npm test
npm run check:runtime-media
npm run build
npm run test:visual
npm run preview -- --url http://localhost:5173/
```

`npm run preview` is the only way to judge looks or frame time: it captures on the real GPU through one persistent headless Chrome and refuses software frames. See [Testing](./docs/pharosville/TESTING.md).

Before release-level confidence:

```bash
npm run validate:release
```

For deployed changes:

```bash
npm run smoke:live -- --url https://pharosville.pharos.watch
```

## Operations

Cloudflare Pages project: `pharosville`

Required Pages setup:

```bash
npx wrangler pages project create pharosville --production-branch main
npx wrangler pages secret put PHAROS_API_KEY --project-name pharosville
```

`PHAROS_API_BASE` is set in `wrangler.toml` as `https://api.pharos.watch`.

For deployment, smoke, rollback, and credential rotation, see [Operations](./docs/pharosville/OPERATIONS.md).

## Community

- Report bugs and visual/data issues with the GitHub issue forms.
- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a pull request.
- Report vulnerabilities privately through the guidance in [SECURITY.md](./SECURITY.md).
- Use [SUPPORT.md](./SUPPORT.md) for support scope and triage expectations.

## License

MIT. See [LICENSE](./LICENSE).
