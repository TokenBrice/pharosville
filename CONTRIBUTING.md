# Contributing to PharosVille

Keep each change focused so reviewers can check its effect on the live harbour.
Open an issue first for features that change how PharosVille represents data,
how readers interpret the world, or how much work it takes to maintain.

## Useful Contributions

- Report visual regressions with a screenshot, browser and viewport dimensions.
- For data issues, include the stablecoin or chain, timestamp and source link.
- Improve accessibility, performance or controls while preserving the size gate.
- Keep harbour assets local, with same-origin stablecoin and chain logos and
  checked models and textures under `public/harbour/`.
- Fix unclear instructions and add examples where a task is hard to reproduce.

## Local Setup

Read the [project rules](./AGENTS.md) and use the
[onboarding guide](./docs/pharosville/AGENT_ONBOARDING.md) to find the docs
and checks for your task. Choose a Node.js version supported by
[`package.json`](./package.json).

```bash
npm ci
npm run hooks:install
npm run onboard:agent
npm run dev
```

The dev server runs at `http://localhost:5173/`. For live data, run
`npm run setup:local-api-key` to store the server-side key across worktrees.
Process environment variables and local `.env.local` files take precedence
over the shared file. Restart the dev server after changing the key. Before
debugging missing ships or dock data, check the endpoints and local proxy.

```bash
npm run smoke:api-local
npm run smoke:dev-proxy
```

## Checks

Run focused tests as you work. Use `npm run validate:docs` for documentation
and `npm run validate:changed` for mixed changes. For UI or Three.js changes,
capture evidence with `npm run preview` on a real GPU. See
[Testing](./docs/pharosville/TESTING.md) for the full list of checks.

Maintainers follow the protected [release workflow](./docs/pharosville/RELEASES.md)
for versioned releases.

## Pull Requests

- Explain the change, link related issues and keep unrelated cleanup separate.
- Update docs when behaviour, data meaning, visual cues or operations change.
- Attach screenshots or video for UI and Three.js changes.
- List checks run and explain any omissions. Flag risks to data mapping,
  assets, viewport gating, performance or credential handling.
- Keep secrets out of issues, pull requests, captures, logs, docs and fixtures.
