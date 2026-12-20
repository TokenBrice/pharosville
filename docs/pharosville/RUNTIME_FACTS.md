# PharosVille Runtime Facts

Generated from repository source. Do not edit by hand.

Regenerate with `npm run docs:runtime-facts`; verify with `npm run check:runtime-facts`.

## App And Routes

- Canonical app URL: `https://pharosville.pharos.watch/`
- World: The Harbour, one three.js WebGL2 Engine (`src/harbour/engine/`) mounted by `src/harbour/app/harbour-app.tsx`
- Renderer failure fallback: the first-paint poster stays up with the arrival guide and Pharos links; no alternate renderer
- Runtime media namespace: `/harbour/`
- Latest app version: `v2.3.0` (`prismAndTide`)
- Latest changelog entry: `2026-12-20-prism-and-tide` / `v2.3.0` / 2026-12-20 / Prism and Tide

## Viewport Gate

- Size profile: `720×600px` (long side × short side)
- Device capability and current-viewport readiness independently sort their own dimensions and must satisfy that profile. It admits desktop and laptop windows, unfolded foldables and tablets either way up; phones and folded foldables get the welcome page.
- Orientation and aspect ratio are not gates: an 832×680 unfolded foldable, a 744×1133 portrait tablet, a 1200×640 laptop viewport, and a 2560×720 ultrawide viewport all pass.
- `src/main.tsx` evaluates the gate before importing React; only an admitted viewport imports `src/harbour/app/react-entry.tsx` and, through `src/client.tsx`, lazy-loads the Harbour chunk (`src/harbour/app/harbour-app.tsx`: Engine, systems, data feed); `npm run check:viewport-gate` guards the boundary.

## API Allowlist

- `/api/stablecoins`
- `/api/chains`
- `/api/stability-index?detail=true`
- `/api/peg-summary`
- `/api/stress-signals`
- `/api/safety-grades`
- `/api/mint-burn-flows`

### On-demand panel readings

Coin panel only, above the size gate; never requested by the world feed. Canary paths below use one runtime-active id; other ids must be in `RUNTIME_ACTIVE_IDS`, with the exact same path/query shape.
- `/api/depeg-events?stablecoin=usdc-circle&limit=30`
- `/api/stablecoin-reserves/usdc-circle`
- `/api/dex-liquidity`

## Runtime Media

- Stablecoin emblems: one atlas, `/harbour/emblems.avif` (`/harbour/emblems.webp` when AVIF fails) + `/harbour/emblems.json`; panel and search medallions load same-origin `/logos/` and `/chains/` marks.
- Chain crests: one atlas, `/harbour/crests.webp` (lossless) + `/harbour/crests.json`, decoded once for the office crests and the movers' flags.
- Harbour layout: v3 (`src/harbour/data/layout.json`)
- Archipelago cell GLB (`ArchipelagoSystem`): `/harbour/archipelago-west.glb`
- Archipelago cell GLB (`ArchipelagoSystem`): `/harbour/archipelago-east.glb`
- Archipelago cell GLB (`ArchipelagoSystem`): `/harbour/archipelago-outer.glb`
- Occlusion BVH (picking/camera occlusion): `/harbour/occlusion.bvh` (production: Brotli `.bvh.bin.br` under `/harbour/_immutable/`)
- Sea fairways map: `/harbour/fairways.png`
- v3 first-frame preloads: sea SDF and the civic/kit manifests first; fairways, archipelago cells, occlusion BVH and the Pharos at `fetchpriority=low`. The retired v2 island, terrain maps, vegetation instances and groundcover are not shipped.
- Static world GLB: `/harbour/lighthouse.glb`
- Boat hull kit: `/harbour/kit/manifest.json` and its GLBs; sea mask: `/harbour/sea-sdf.webp` (lossless, shipped as an exact planar-delta transport). Production builds publish first-view media under content-hashed `/harbour/_immutable/` paths (`scripts/harbour/build-asset-registry.mjs`): three indexed packs (eager `kit-lod.pack` and `civic.pack`, deferred `kit-full.pack`), Brotli-encoded over HTTP, cached immutable, with the previous release's files retained.
- First paint: `/harbour/poster-{960,1600}.{avif,webp}` (an illustration, no live numbers), crossfaded into the first live frame.

## World Systems

- Registration (= update) order: `SeasonSystem` → `LayoutSystem` → `DataSystem` → `ReadingsSystem` → `WeatherSystem` → `SkySystem` → `OceanSystem` → `ArchipelagoSystem` → `IslandSystem` → `LazyVegetationSystem` → `LazyGroundCoverSystem` → `LighthouseSystem` → `CivicSystem` → `FleetSystem` → `LazyLifeSystem` → `LazyIdentitySystem` → `OfficeWorksSystem` → `MomentsStage` → `LightsSystem` → `BeamSystem`

## Bundle Budgets

- entry chunk: raw <= 10 KiB, gzip <= 4 KiB
- Harbour lazy chunk: raw <= 1,182 KiB, gzip <= 391 KiB
- Detail panels lazy chunk: raw <= 127 KiB, gzip <= 37 KiB
- Three.js renderer chunk: raw <= 960 KiB, gzip <= 276 KiB
- Harbour CSS: raw <= 53 KiB, gzip <= 12 KiB
- Harbour mount CSS: raw <= 52 KiB, gzip <= 12 KiB
- Audio reverb worklet chunk: raw <= 12 KiB, gzip <= 5 KiB
- Audio limiter worklet chunk: raw <= 4 KiB, gzip <= 2 KiB
- Total JS: raw <= 4,072 KiB, gzip <= 1,318 KiB
- Audio JS: raw <= 270.6 KiB (277,000 B), gzip <= 96.1 KiB (98,400 B)
- Lazy CSS: raw <= 2.0 KiB (2,048 B), gzip <= 0.8 KiB (800 B)

## Workflow Gates

- Deploy workflow jobs: `build`, `validate`, `world`, `visual`, `deploy`
- Canary smoke cron: `23 7 * * *`
- GitHub Release publication follows successful `Deploy to Cloudflare Pages` runs on `main`
- GitHub Release audit cron: `17 5 * * *`

