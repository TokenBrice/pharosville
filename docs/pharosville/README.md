# PharosVille Maintenance Guide

Last updated: 2026-12-30

Current code and route contracts win over historical plans. Use this directory
for durable operational guidance; use `agents/` for plans and handoffs, not as
an alternative source of runtime truth.

## Start with the document for the change

| Need | Read |
| --- | --- |
| Find the right lane and first check | [AGENT_ONBOARDING.md](./AGENT_ONBOARDING.md) |
| What the app promises visitors | [Route contract](../pharosville-page.md) |
| App, data, renderer and audio-module boundaries | [ARCHITECTURE.md](./ARCHITECTURE.md) |
| World meaning, art direction, circuits, minimal UI | [ART_DIRECTION.md](./ART_DIRECTION.md) |
| Runtime, access, data, sound and subject-link contracts | [CONTRACTS.md](./CONTRACTS.md) |
| Select and interpret validation | [TESTING.md](./TESTING.md) |
| Generated limits and inventories | [RUNTIME_FACTS.md](./RUNTIME_FACTS.md) |
| Deploy, recover, sync data or rotate credentials | [OPERATIONS.md](./OPERATIONS.md) |
| Monitoring, client errors, KV digest and alerts | [OBSERVABILITY.md](./OBSERVABILITY.md) |
| Create a versioned release | [RELEASES.md](./RELEASES.md) |
| Response headers and CSP | [SECURITY_HEADERS.md](./SECURITY_HEADERS.md) |
| Posters, OG card and README screenshot | [GITHUB_MEDIA.md](./GITHUB_MEDIA.md) |
| Provenance of the recorded instruments | [AUDIO_PROVENANCE.md](./AUDIO_PROVENANCE.md) |

## Code map

`src/harbour/` holds one three.js WebGL2 `Engine` (`engine/`), the ordered world
systems (`systems.ts`), the same-origin data feed, model and sim (`data/`,
`model/`, `sim/`), sound (`audio/`) and the chart-paper UI (`ui/`).
`src/harbour/app/` is the production mount; its
[README](../../src/harbour/app/README.md) owns admission and reveal. If WebGL2
cannot start, the first-paint poster stays up with the guide and links.

## Maintenance rules

- Keep motion deterministic, water-safe, and shared by rendering, hit testing,
  selection, follow and debug surfaces.
- Keep runtime images same-origin and in the checked media pipeline.
- Do not infer transition or GPU performance from a CI pass.
- Plans may be deleted once their durable outcome exists in code or these docs.
