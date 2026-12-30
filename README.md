# PharosVille

[![CI / Deploy](https://github.com/TokenBrice/pharosville/actions/workflows/deploy-cloudflare.yml/badge.svg)](https://github.com/TokenBrice/pharosville/actions/workflows/deploy-cloudflare.yml)
[![Live Canary](https://github.com/TokenBrice/pharosville/actions/workflows/canary-smoke.yml/badge.svg)](https://github.com/TokenBrice/pharosville/actions/workflows/canary-smoke.yml)
[![CodeQL](https://github.com/TokenBrice/pharosville/actions/workflows/codeql.yml/badge.svg)](https://github.com/TokenBrice/pharosville/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

PharosVille turns live Pharos stablecoin signals into a maritime observatory. The interactive world uses a `720×600` size profile for desktops and tablets.

[Open PharosVille](https://pharosville.pharos.watch/) | [Changelog](./CHANGELOG.md) | [Roadmap](./ROADMAP.md) | [Architecture](./docs/pharosville/ARCHITECTURE.md) | [Contributing](./CONTRIBUTING.md) | [Security](./SECURITY.md)

![The Pharos and the Archipelago of the Middle Sea at golden hour](./public/og-card.png)

![PharosVille desktop shell](./docs/pharosville/media/pharosville-desktop-shell.png)

## What It Shows

In this woodblock view of the Archipelago of the Middle Sea, the Pharos of Alexandria and Ethereum's home port sit at the centre. Seven outer chain ports surround them. Follow a ship through the Red Passage or open its record to inspect the underlying Pharos readings.

- Ships sail between chain ports and dock longest where the stablecoin has the most supply.
- The lighthouse beam shows the Pharos Stability Index. Sea state, weather and fog show off-peg share, stress and stale data.
- Tokenized funds anchor separately in Reserve Anchorage.
- Wreck Cove holds 135 wrecks for dead and frozen stablecoins, shaped by cause of death.
- Detail panels and an accessibility ledger give text readings of the same signals.

Both the screen and the window need a long side of at least 720 pixels and a short side of at least 600. Tablets and unfolded foldables work in either orientation. Smaller screens or windows get the welcome page without loading the world or fetching its data.

## Trust Boundaries

PharosVille visualizes data and gives no financial advice. It has no wallet connection, trading, custody or user accounts.

The browser calls same-origin `/api/*` paths only. The Cloudflare Pages Function in `functions/api/[[path]].ts` proxies allowlisted reads to `PHAROS_API_BASE` and injects `PHAROS_API_KEY` server-side. Keep credentials out of client code, URLs, logs and fixtures.

## Architecture

- A small bootstrap checks the screen and window before importing React or the world.
- The Harbour maps Pharos data to ships and routes in a Three.js WebGL2 scene. Rendering and selection share the same simulation.
- The first-paint poster crossfades once the world is ready. Slow data can delay the fleet. If WebGL2 cannot start, the poster, guide and Pharos links stay available.
- A generated registry maps media, fonts and shell CSS to same-origin, content-hashed paths. Three Brotli packs deliver geometry.

See [Architecture](./docs/pharosville/ARCHITECTURE.md) for the data flow and rendering sequence.

## Repo Map

- `src/` - React shell and viewport gate, with the engine, systems, data and UI in `src/harbour/`
- `shared/` - runtime-neutral PharosVille API contract and data logic
- `functions/` - Cloudflare Pages Function proxy and server-side response hardening
- `public/harbour/` - checked runtime media including models, textures, atlases and posters
- `scripts/harbour/archipelago/` - the archipelago world compiler (`npm run world:build`, `npm run world:check`)
- `docs/pharosville/` - architecture, testing, operations, visual, and asset-maintenance docs
- `.github/workflows/` - deploy, canary, CodeQL, and dependency/security automation
- `agents/` - active planning and handoff artifacts
- `outputs/` - scratch screenshots, renders, and generated test artifacts

## Local Development

Use a Node.js version supported by [`package.json`](./package.json).

```bash
npm ci
npm run hooks:install
npm run onboard:agent
npm run dev
```

Open `http://localhost:5173/`. For local API credentials and proxy checks, see [Contributing](./CONTRIBUTING.md).

## Validation

Run `npm run validate:changed` for checks covering your changes. Use `npm run preview` on a real GPU for appearance and frame times. [Testing](./docs/pharosville/TESTING.md) covers focused checks and release validation.

## Operations

See [Operations](./docs/pharosville/OPERATIONS.md) for Cloudflare Pages setup, deployment, live checks, rollback and credential rotation. Follow [Releases](./docs/pharosville/RELEASES.md) to publish a version.

## Community

- Report bugs and visual/data issues with the GitHub issue forms.
- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a pull request.
- Report vulnerabilities privately through the guidance in [SECURITY.md](./SECURITY.md).
- Use [SUPPORT.md](./SUPPORT.md) for support scope and triage expectations.

## License

MIT. See [LICENSE](./LICENSE).
