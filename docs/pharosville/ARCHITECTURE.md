# PharosVille Architecture

Last updated: 2026-12-30

PharosVille is The Harbour: a desktop-gated React shell around one imperative
three.js WebGL2 world (`src/harbour/`), printed as a woodblock. The v3 world is
the **Archipelago of the Middle Sea**: the Pharos and Ethereum's home harbour at
the centre, seven outer chain islands with their own port monuments, and Wreck
Cove for the dead. Every core stablecoin is one boat sailing a circuit between
its chains' piers, docking longest where it holds the most supply; tokenized
funds tracked under Pharos Listing Policy 2.0 anchor separately in Reserve
Anchorage (excluded from core supply, sea state, weather and safety-grade
totals). The lighthouse beam is the Pharos Stability Index; sea state, weather
and fog carry off-peg share, stress signals and stale data. The world carries
the meaning; text appears only on demand (hover tag, side panel, ledger).

See [the art brief](./ART_DIRECTION.md) for the visual language. Generated
inventories and budgets live in [RUNTIME_FACTS.md](./RUNTIME_FACTS.md); the
civic and hull GLB node names the runtime relies on are checked by
`npm run check:harbour-contracts`.

## Request and loading boundary

```text
Browser → /api/<allowlisted read path> → Pages Function → PHAROS_API_BASE
```

`src/main.tsx` is the tiny same-origin, pre-React admission owner. It uses
`src/systems/viewport-gate.ts` to admit only the sorted 720×600 size profile
(desktops, laptops, unfolded foldables, tablets) on **both** the physical screen
and the current window. These are size tests, never orientation tests. Only
then does it activate the inert `data-pv-preload` HTML hints and import
`src/harbour/app/react-entry.tsx`, which mounts the gated React client and the
Harbour app. A blocked viewport keeps the static welcome, guide and links
without React, three.js, GLBs, logos or world/API data. Admission changes
cancel stale imports, unmount the old world and restore the poster for
readmission.

The Pages Function `functions/api/[[path]].ts` alone reads `PHAROS_API_KEY`;
browser code calls same-origin `/api/*` only. API projection keeps the full
world/panel contract and truth metadata; projected ETags and conditional
responses are specified in [CONTRACTS.md](./CONTRACTS.md). The seven world
endpoints use PoP stale-while-revalidate: a fresh-cache miss answers from the
edge last-good copy (marked `x-pharos-revalidating: 1`, `no-store`) while one
background refresh per key updates both cache copies; past the 300 s grace
window, or after a failed refresh, the copy carries `Warning: 110`. The three
on-demand panel endpoints fetch synchronously on cache misses. Proxy credential
and quota errors (401/403/429) follow the outage path to stale last-good or a JSON
502. Other foreground 4xx retain their status with a controlled JSON replacement
for non-JSON bodies. See [SECURITY_HEADERS.md](./SECURITY_HEADERS.md).

## Assets and delivery

One build-time asset registry (`scripts/harbour/build-asset-registry.mjs`,
emitted as `/asset-registry.json`) feeds HTML hints, rewritten media references,
manifests and runtime loaders. Production media, fonts, posters and arrival CSS
use `/harbour/_immutable/<24-character SHA-256 prefix>/...` with one-year
immutable caching; stable HTML and the registry revalidate. GLBs, packs and
`.bin` payloads ship as precompressed Brotli with real `Content-Encoding: br`:
the browser HTTP stack decodes them, never a JavaScript Brotli inflater.
Development keeps the gzip/JS-inflate GLB and WebP sea paths.

| Asset | Source | Loading |
| --- | --- | --- |
| Three meshopt world cells | `public/harbour/archipelago-west.glb`, `public/harbour/archipelago-east.glb`, `public/harbour/archipelago-outer.glb` | first frame (`ArchipelagoSystem`) |
| Occlusion BVH (picking, camera collision) | `public/harbour/occlusion.bvh` (leaf-8, quantized) | first frame; missing/bad BVH is a warning |
| Pharos | `public/harbour/lighthouse.glb` | first frame |
| Fleet LOD hulls + props | `kit-lod.pack` (38 entries) | eager preload |
| Civic kit | `civic.pack` (17 entries) | eager preload |
| Full-detail hulls | `kit-full.pack` (34 entries) | background, after the first fleet frame and Wreck Cove's kit |
| Flora | `public/harbour/archipelago-flora.bin` + `public/harbour/flora/vegetation.glb` (41 merged `InstancedMesh` pools) | decorations frontier, after the first fleet frame |
| Ground cover | `public/harbour/archipelago-groundcover.bin` | decorations frontier |
| Seven outer-port monuments | `public/harbour/ports/` (Blender, `scripts/harbour/blender/ports/build_ports.py`) | decorations frontier |
| Sea mask | `public/harbour/sea-sdf.webp` (NSD1 transport in production) | first frame, worker-decoded |

The compiler in `scripts/harbour/archipelago/` (`npm run world:build`,
`npm run world:check`) owns the cells, fairways, flora, ground cover, occlusion
BVH and port plazas; see its [README](../../scripts/harbour/archipelago/README.md).
`public/harbour/` holds 124 runtime GLBs; packed GLBs are released once their
entries are parsed. The deploy retention step carries exactly the immediately
preceding release's hashed objects into the new artifact; the two-release window
and rollback procedure are owned by [OPERATIONS.md](./OPERATIONS.md).

## Cold start and first paint

`index.html` paints a full-window poster (an illustration with no live numbers)
outside the React root, with the arrival card and CSS resolved through the
asset registry. The shell has no inline script, so the CSP pins no script hash.

- **Concurrent preparation, ordered init.** The `Engine` launches every eager
  system's `prepareResources()` together (fetches, decodes, worker jobs), then
  runs `init()` strictly in registry order, awaiting each system's own
  preparation first.
- **LOD-first fleet.** The fleet boots on `kit-lod.pack`. Once decorations open
  and Wreck Cove's kit settles, `kit-full.pack` loads in the background and
  upgrades placeholders one hull at a time. A close view does not load it sooner.
- **Workers.** `src/harbour/ocean/sdf-decode.worker.ts` decodes the NSD1 coast
  SDF and builds its mip chain off the main thread (the level-0 coast channel is
  available first); `src/harbour/sim/warm-legs.worker.ts` warms the first sim
  legs; the persistent planning worker prepares model, routes and first pose.
- **Lazy UI.** `src/harbour/ui/mount.tsx` mounts the chart-paper overlay on its
  own React root. `DetailPanels` (panels, search, ledger) warms at idle after
  reveal; inside it, the comparison folio, panel explainers, archive rolls,
  vessel specimen and coin readings are further lazy chunks, as are the postcard
  press and the audio rites. Cemetery narratives and the pre-launch book ship as
  compact separate chunks.
- **Decorations frontier.** Flora, ground cover, port monuments, life and
  identity dressing load only after the first fleet frame
  (`AssetStore.decorationsReady`), so the first-frame byte ledger never sees them.

`HarbourApp` subscribes to this mount's `Engine.onRendered`: a successful
arrival needs the committed model's prepared `readiness` revision and boat
count to match the actual `fleet-frame` report in a completed composer frame. A
valid zero-boat model is ready too, with explicit no-boats copy. The poster is
held for **2 s from the first completed-render callback**; if the stablecoins
request is still pending, the next boatless completed frame after that deadline
can reveal the world with “Waiting for the fleet’s readings.” A failed first
request or failed initial planning worker reveals the boatless base world with
honest unavailable copy, never placeholder boats or decorative fog.

The registered poster crossfade is **500 ms** (`src/harbour/app/poster.ts`):
poster and arrival card fade together over the world frame they were registered
against. If WebGL2 cannot start, the poster stays up with the guide and links.
`src/harbour/app/README.md` owns the detailed admission, reveal and lazy-module
contracts.

## Runtime pipeline

```text
HarbourFeed (/api/*, per-endpoint cadence) → off-frame model/worker preparation
  → atomic model + sim + readiness publication
  → Engine frame: ordered updates → fleet-frame → Woodblock MRT press → composite → bloom + finish → AA + washi → canvas
  → overlay UI (React root in src/harbour/ui/) reads services, never scene meshes
```

- `engine/`: `Engine` (renderer, scene, perspective camera on the bounded
  `CameraRig`, `TimeOfDay`, `AssetStore`, the `PostChain`, `QualityGovernor` for
  resolution and tier), shared `WorldUniforms` and the preparation service
  (`src/harbour/engine/prepare.ts`). Systems implement `WorldSystem` and expose
  services through `ctx.services`.
- `systems.ts`: the ordered registry — season, layout, data, readings, weather,
  sky, ocean, archipelago, island, vegetation, ground cover, lighthouse, civic,
  fleet, deferred life, deferred identity, office works, moments stage, lights,
  beam.
- `ArchipelagoSystem` installs the woodblock post chain, loads the three cells
  onto woodblock surface programs, registers the `occlusion` service from the
  BVH, builds the waterfalls and hands its static root to `IslandSystem`, which
  runs the height field, AO and sun rig over it.
- `public/harbour/civic/manifest.json` defines 19 civic kinds. `CivicSystem`
  loads 18: nine set-pieces (mint, burn, shipyard, customs, registry, chartroom,
  storm station, harbourmaster, keeper's log), eight chain harbour offices and
  the hull stages. `OfficeWorksSystem` lazily loads the nineteenth, the office
  works. The Bonded Warehouse is not a kit: the archipelago compiler builds it
  into the cells.
- Wreck Cove (`src/harbour/fleet/wreck-cove.ts`) stages a 135-slot register: the
  92 dead coins and the 43 frozen runtime coins, each a wreck whose form follows
  its cause family (`src/harbour/fleet/wreck-forms.ts`).
- Shared services include `gust` (`src/harbour/weather/gust.ts`, one spatial gust
  field on CPU and GPU for water, heel, tree sway and sound), `events`
  (`src/harbour/model/event-hub.ts`: two-poll hysteresis, the rarity scheduler
  for staged moments and the Day book), the lamp wave and the beam light the kit
  and fleet materials share.
- `data/`, `model/`, `sim/`: the same-origin feed (last good payload per
  endpoint, freshness from `_meta` and headers), the pure model, versioned
  compact layout seeds and the planning worker. Monotonic request/revision
  ownership rejects late results; `fleet-frame` reports the revision actually
  posed and submitted.
- `readings/`: binds PSI, off-peg share, DEWS and staleness to the beam, sea
  state, storm cones and fog.
- `ui/`: the chart-paper overlay (corner mark, portolan strip, nautical
  instruments, hover tag, side panel, ledger, search, chart labels). It reads
  services; `store.ts` also owns two world cues, the selected boat's `RouteLine`
  and the landmark-hover uniforms.

### Woodblock MRT press

`src/harbour/engine/woodblock-post.ts`, installed by `PostChain.enableWoodblock`
(`src/harbour/engine/post.ts`):

1. **`WoodblockMRTPass`** replaces the scene render. Pass A draws MRT writers into
   one target: RT0 scene-linear colour and RT1 ink (view normal, object id,
   ink weight, thin/gold-rim flags) on High and Medium; Low (lite) allocates RT0
   and depth only. Colour and depth are blitted into the composer input so the
   beam shafts and other scene-linear passes keep working. Pass B then draws the
   non-MRT overlays — additive fire, glows, wakes, lettering — over that depth.
2. **`WoodblockCompositePass`** prints the keylines: a pressure-modulated
   depth-silhouette ring plus RT1 normal creases and object-id edges, gilded
   rims, and the stale-data sumi fog (the Pharos and the PSI beam stay clear).
   The NaN scrub is folded into its scene fetch; there is no separate scrub pass.
3. **Bloom + `WoodblockFinishEffect`**: hue-preserving softclip (replacing AgX
   and the LUT), display encode and the cut-washi haze bands.
4. **FXAA + `WoodblockPaperEffect`**: the screen-locked washi tooth and dither
   print after the anti-aliasing. Below display DPR, AMD FSR 1 (EASU + RCAS)
   upscales the FXAA result and RCAS prints the same washi at display resolution.

Secondary solids join the press through one material path: `mats.kit()` in
`src/harbour/world/materials.ts`, `chainedKitMaterial()` in
`src/harbour/life/figure-kit.ts`, and `woodblockSolid()` wrap them so they write
RT1 and get keylines; anything that is not an MRT writer is a Pass-B overlay.

Shader preparation compiles against the real composer target and light state in
bounded, cancellable 2 ms batches. The governor keeps the current tier drawing
while the next tier prepares, then publishes it atomically; severe overload may
bypass intermediate rungs and drop straight to Low. After 30 seconds a scenery
batch warns once and keeps its partial work, while a tier batch is disposed and
its switch fails, leaving the current tier in place.

`?prof=gpu` enables per-pass GPU profiling with reusable query rings; it is
measurement tooling, not an alternate rendering mode.

## Sound and music

Sound is opt-in and loads nothing at first paint. Behaviour (modes, cue rules,
harmony, recovery, reduced motion, the three-option hybrid score and its sample
policy) is specified in
[CONTRACTS.md](./CONTRACTS.md#sound-and-reduced-motion); this table owns where it
lives under `src/harbour/audio/`.

| Module | Owns |
| --- | --- |
| `controller.ts`, `SoundToggle.tsx`, `SoundPopover.tsx` | Four modes and settings (`harbour.sound.v2`), the speaker, the lazy popover |
| `engine/` | 4-bus mixer (ambience, music, world cue, dry ui-foley) into one master chain; 32-voice cap (20 music, 5 world, 2 ui, 5 ceremonial); 12 MiB PCM ledger; cue governor |
| `worklets/audio-reverb.worklet.ts` | 8-line FDN room, falling back to velvet-noise convolution |
| `worklets/audio-limiter.worklet.ts` | Lookahead limiter, hot-swapped over a native limiter |
| `ambience.ts`, `beds/` | Procedural garden beds and weather |
| `music.ts`, `music/` | `MusicDirector`: seven movements, voice-led chords, `RegisterBag`, Layer C |
| `synth/` | Eight procedural voices and the sample player |
| `feed.ts`, `lamp-wave.ts`, `engine/one-third.ts` | World-to-sound inputs, Lamp-Wave chimes, the recovery cue |
| `sounding-stone.ts`, `unplayed-names.ts` | On-demand audio rites |
| `legend.ts` | Dependency-free *By ear* wording for the overlay (18 data-coupled cues) |

The build splits audio into eight audited lazy chunks: `ambience`, `music`,
`feed`, `audio-shared`, `audio-limiter.worklet`, `audio-reverb.worklet`,
`sounding-stone` and `unplayed-names`. `enforceCoreAudioIsolation()` in
`vite.config.ts` fails the build if a core audio module lands in any other chunk.
Both worklets are same-origin `?worker&url` assets, with no `blob:`/`data:` URL,
`SharedArrayBuffer` or header relaxation
([SECURITY_HEADERS.md](./SECURITY_HEADERS.md)). Only `audio-shared` carries the
hashed manifest URL of the 22 recordings
([Audio provenance](./AUDIO_PROVENANCE.md)). The offline mix gate is described in
[TESTING.md](./TESTING.md#audio-qa).

## Browser-local reading

The Harbourmaster's “Since your last reading” uses the localStorage key
`pharosville.reading.v2`, bounded to 64 KiB of UTF-8 JSON
(`src/harbour/ui/harbour-report/digest.ts`). It holds the latest full observation
(save and source times, methodology identities, PSI, covered off-peg coin IDs,
per-ID supply values and buckets) plus up to 32 compact visit marks, which the
Tide Stone and One Revolution also read. A `pharosville.reading.v1` record
migrates losslessly on the next save. Malformed, oversized or future-dated
records are no baseline. One save is scheduled at idle after coherent readings
arrive; “Forget saved reading” removes it for the visit. Nothing is transmitted.

## Contracts and budgets

Bundle caps (`scripts/bundle-budgets.mjs`, listed in
[RUNTIME_FACTS.md](./RUNTIME_FACTS.md)) are enforced by
`npm run check:bundle-size`; first-frame and media byte ceilings
(`scripts/perf/budgets.json`) by `npm run perf:bytes`. Frame time and looks are
judged only on the real GPU with `npm run preview`; see [TESTING.md](./TESTING.md).

## Validation

```bash
npx vitest run src/harbour
npm test
npm run world:check -- --stage .
npm run check:viewport-gate
npm run validate:docs
npm run test:visual
npm run preview -- --url http://localhost:5173/
```
