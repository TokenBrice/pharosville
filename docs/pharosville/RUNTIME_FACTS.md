# PharosVille Runtime Facts

Generated from repository source. Do not edit by hand.

Regenerate with `npm run docs:runtime-facts`; verify with `npm run check:runtime-facts`.

## App And Routes

- Canonical app URL: `https://pharosville.pharos.watch/`
- World: The Harbour, one three.js WebGL2 Engine (`src/harbour/engine/`) mounted by `src/harbour/app/harbour-app.tsx`
- Renderer failure fallback: the first-paint poster stays up with the arrival guide and Pharos links; no alternate renderer
- Runtime media namespace: `/harbour/`
- Latest app version: `v2.3.0` (`prismAndTide`)
- Latest changelog entry: `v2.3.0` / 2026-12-20 / Prism and Tide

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
- First-frame preloads (`vite.config.ts`, `scripts/harbour/build-asset-registry.mjs`): `layout.json`, `/harbour/sea-sdf.webp`, the civic and kit manifests, `civic.pack` and `kit-lod.pack` at default priority; fairways, archipelago cells, occlusion BVH and the Pharos at `fetchpriority=low`.
- After the first fleet frame (`AssetStore.decorationsReady`): `/harbour/archipelago-flora.bin` with `/harbour/flora/vegetation.glb`, and `/harbour/archipelago-groundcover.bin`.
- Port monuments, also after the first fleet frame: `/harbour/ports/{arbitrum,base,bsc,hyperliquid,polygon,solana,tron}.glb`
- Static world GLB: `/harbour/lighthouse.glb`
- Boat hull kit: `/harbour/kit/manifest.json` and its GLBs; sea mask: `/harbour/sea-sdf.webp` (lossless, shipped as an exact planar-delta transport). Production builds publish first-view media under content-hashed `/harbour/_immutable/` paths (`scripts/harbour/build-asset-registry.mjs`): three indexed packs (eager `kit-lod.pack` and `civic.pack`, deferred `kit-full.pack`), Brotli-encoded over HTTP, cached immutable, with the previous release's files retained.
- First paint, day: `/harbour/poster-1600.avif`, `/harbour/poster-1600.webp`, `/harbour/poster-960.avif`, `/harbour/poster-960.webp` (an illustration, no live numbers), crossfaded into the first live frame.
- First paint, night: `/harbour/poster-night-1600.avif`, `/harbour/poster-night-1600.webp`, `/harbour/poster-night-960.avif`, `/harbour/poster-night-960.webp`, chosen at the edge by `functions/index.ts`.

## World Systems

- Registration (= update) order: `SeasonSystem` → `LayoutSystem` → `DataSystem` → `ReadingsSystem` → `WeatherSystem` → `SkySystem` → `OceanSystem` → `ArchipelagoSystem` → `IslandSystem` → `LazyVegetationSystem` → `LazyGroundCoverSystem` → `LighthouseSystem` → `CivicSystem` → `FleetSystem` → `LazyLifeSystem` → `LazyIdentitySystem` → `OfficeWorksSystem` → `MomentsStage` → `LightsSystem` → `BeamSystem`

## Bundle Budgets

- entry chunk: raw <= 10.0 KiB (10,240 B), gzip <= 4.0 KiB (4,096 B)
- Harbour lazy chunk: raw <= 1181.7 KiB (1,210,000 B), gzip <= 390.7 KiB (400,000 B)
- Detail panels lazy chunk: raw <= 127.0 KiB (130,000 B), gzip <= 37.2 KiB (38,000 B)
- Three.js renderer chunk: raw <= 960.0 KiB (983,040 B), gzip <= 276.0 KiB (282,624 B)
- Harbour CSS: raw <= 52.9 KiB (54,098 B), gzip <= 11.9 KiB (12,137 B)
- Harbour mount CSS: raw <= 52.3 KiB (53,500 B), gzip <= 11.8 KiB (12,040 B)
- Audio reverb worklet chunk: raw <= 12.0 KiB (12,288 B), gzip <= 5.0 KiB (5,120 B)
- Audio limiter worklet chunk: raw <= 4.0 KiB (4,096 B), gzip <= 2.0 KiB (2,048 B)
- Total JS: raw <= 4072.3 KiB (4,170,000 B), gzip <= 1318.4 KiB (1,350,000 B)
- Audio JS: raw <= 270.6 KiB (277,000 B), gzip <= 96.1 KiB (98,400 B)
- Lazy CSS: raw <= 2.0 KiB (2,048 B), gzip <= 0.8 KiB (800 B)

## Workflow Gates

- Workflows: `canary-smoke.yml` (Canary smoke), `codeql.yml` (CodeQL), `deploy-cloudflare.yml` (Deploy to Cloudflare Pages), `release.yml` (Publish GitHub Release), `sync-pharos-data.yml` (Sync pharos-watch data)
- Deploy workflow jobs: `build`, `validate`, `world`, `visual`, `deploy`
- Canary smoke cron: `23 7 * * *`
- GitHub Release publication follows successful `Deploy to Cloudflare Pages` runs on `main`
- GitHub Release audit cron: `17 5 * * *`
- pharos-watch data sync cron: `37 6 * * 1`
- CodeQL cron: `0 6 * * 1`, plus pushes and pull requests to `main`

