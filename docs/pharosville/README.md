# PharosVille Maintenance Guide

Last updated: 2026-12-17

Current code and route contracts win over historical plans. Use this directory
for durable operational guidance; use `agents/` for plans and handoffs, not as
an alternative source of runtime truth.

## Start with the document for the change

| Need | Read |
| --- | --- |
| Find the right lane and first check | `AGENT_ONBOARDING.md` |
| Understand app/data/renderer boundaries | `ARCHITECTURE.md` |
| World meaning, art direction, circuits, minimal UI | `ART_DIRECTION.md` |
| Runtime, access, security, or budgets | `CONTRACTS.md` |
| Select and interpret validation | `TESTING.md` |
| Read generated limits and inventories | `RUNTIME_FACTS.md` |
| Deploy, monitor, recover, or rotate credentials | `OPERATIONS.md` |
| Create a versioned release | `RELEASES.md` |

Use `AGENT_ONBOARDING.md` and `TESTING.md` for pre-edit and handoff checks.
`SECURITY_HEADERS.md` and `GITHUB_MEDIA.md` are focused reference material.

## Runtime summary

PharosVille is The Harbour: the v3 Archipelago of the Middle Sea, printed as a
woodblock, with the Pharos of Alexandria and Ethereum's home port at the centre
and seven outer chain ports around it. Every active core stablecoin is an
ancient ship sailing a circuit between its chains' piers, docking longest where
it holds the most supply, while tokenized funds anchor separately in Reserve
Anchorage. Wreck Cove keeps the 135-wreck register of dead and frozen coins.
The lighthouse beam is the Pharos Stability Index; sea state, weather and fog
carry off-peg share, stress signals and stale data.

`src/harbour/` holds one three.js WebGL2 `Engine` (`engine/`) with the
Woodblock MRT press, ordered world systems (`systems.ts`), the same-origin data
feed, model and sim (`data/`, `model/`, `sim/`) and the chart-paper UI (`ui/`);
`src/harbour/app/` is the production mount. A tiny same-origin bootstrap checks
the desktop gate before importing React, the world or live feeds. If WebGL2
cannot start, the first-paint poster stays up with the guide and Pharos links.
Reveal follows a composer-completed world/fleet revision and a 500 ms
registered crossfade; slow fresh data may reveal the world without boats, then
admit the fleet together.

Three indexed packs (`kit-lod`, `kit-full`, `civic`), the archipelago cells and
browser-native Brotli delivery use one generated asset registry and immutable
content-hashed paths. The current and preceding release's media, fonts and
shell CSS remain reachable; `OPERATIONS.md` owns retention and rollback. Shader
preparation keeps the current quality tier drawing while preparing the next;
no-KHR compilation and the partial-batch timeout path can still block, and
`CONTRACTS.md` owns that scenery-preserving behavior. Do not infer transition
or GPU performance from a CI pass.

## Maintenance rules

- Browser requests stay same-origin `/api/*`; `PHAROS_API_KEY` stays server-side.
- Keep motion deterministic, water-safe, and shared by rendering, hit testing,
  selection, follow, and debug surfaces.
- Keep runtime images same-origin and in the checked media pipeline.
- Judge looks and frame time only on the real GPU: `npm run preview`
  (`scripts/harbour/shot.mjs`), never a Playwright browser.
- Plans may be deleted once their durable outcome exists in code or these docs.
- Do not commit generated output, test results, scratch captures, or local env
  files.
