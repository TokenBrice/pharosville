# PharosVille Architecture

Last updated: 2026-12-17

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
on-demand panel endpoints stay synchronous so an upstream 4xx is forwarded
honestly. Header details: [SECURITY_HEADERS.md](./SECURITY_HEADERS.md).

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
| Full-detail hulls | `kit-full.pack` (34 entries) | after reveal or on a close-view LOD miss |
| Flora | `public/harbour/archipelago-flora.bin` + `public/harbour/flora/vegetation.glb` (42 merged `InstancedMesh` pools) | decorations frontier, after the first fleet frame |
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
- **LOD-first fleet.** The fleet boots on `kit-lod.pack`; `kit-full.pack` is
  requested in the background after reveal, or earlier on a close-view LOD miss,
  and upgrades placeholders one hull at a time.
- **Workers.** `src/harbour/ocean/sdf-decode.worker.ts` decodes the NSD1 coast
  SDF and builds its mip chain off the main thread (the level-0 coast channel is
  available first); `src/harbour/sim/warm-legs.worker.ts` warms the first sim
  legs; the persistent planning worker prepares model, routes and first pose.
- **Lazy UI.** `src/harbour/ui/mount.tsx` mounts the chart-paper overlay on its
  own React root; `DetailPanels` warms at idle after reveal, and the cemetery
  narratives and pre-launch book ship as compact separate chunks.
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
  → Engine frame: ordered updates → fleet-frame → Woodblock MRT press → composite → bloom + finish → canvas
  → overlay UI (React root in src/harbour/ui/) reads services, never the scene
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
- `CivicSystem` assembles 19 civic kinds from `public/harbour/civic/manifest.json`:
  mint, burn, shipyard, customs, registry, chartroom, storm station,
  harbourmaster, keeper's log, eight chain harbour offices, the hull stages and
  the office works.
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
- `ui/`: the chart-paper overlay (corner mark, hover tag, side panel, ledger,
  search, chart labels).

### Woodblock MRT press

`src/harbour/engine/woodblock-post.ts`, installed by `PostChain.enableWoodblock`
(`src/harbour/engine/post.ts`):

1. **`WoodblockMRTPass`** replaces the scene render. Pass A draws MRT writers into
   one target: RT0 scene-linear colour and RT1 ink (view normal, object id,
   ink weight, thin/gold-rim flags) on High and Medium; Low (lite) allocates RT0
   and depth only. Colour and depth are blitted into the composer input so the
   beam shafts and other scene-linear passes keep working. Pass B then draws the
   non-MRT overlays — additive fire, glows, wakes, lettering — over that depth.
2. **`WoodblockCompositePass`** (after the NaN scrub) prints the keylines: a
   pressure-modulated depth-silhouette ring plus RT1 normal creases and
   object-id edges, gilded rims, and the stale-data sumi fog (the Pharos and
   the PSI beam stay clear).
3. **Bloom + `WoodblockFinishEffect`**: hue-preserving softclip (replacing AgX
   and the LUT), screen-locked washi tooth and the cut-washi haze bands.
4. **FXAA**, or AMD FSR 1 (EASU + RCAS) when rendering below display DPR.

Secondary solids join the press through one material path: `mats.kit()` in
`src/harbour/world/materials.ts`, `chainedKitMaterial()` in
`src/harbour/life/figure-kit.ts`, and `woodblockSolid()` wrap them so they write
RT1 and get keylines; anything that is not an MRT writer is a Pass-B overlay.

Shader preparation compiles against the real composer target and light state
in bounded, cancellable 2 ms batches. The governor keeps the current tier
drawing while one adjacent tier prepares, then publishes it atomically. After
30 seconds an active batch warns once and keeps its partial work; the driver
can still finish compilation synchronously on first use.

`?prof=gpu` enables per-pass GPU profiling with reusable query rings; it is
measurement tooling, not an alternate rendering mode.

## Sound and music

Sound is opt-in. First paint loads 0 B of core audio JavaScript or media.
Permissions-Policy denies autoplay. A Sound click, `M`, a popover mode
selection or a remembered-on gesture outside the controls can start the
`AudioContext` and load the core modules under `src/harbour/audio/`.

The current mixer is a 4-bus engine (`src/harbour/audio/engine/`):
ambience (HPF 45 Hz, 561 Hz pocket, 3.35 kHz fatigue cut, snow shelf and
stale/fog veil), music (flat 0 dB 160 Hz low shelf, veil, attention trim), world cue and
a dry ui-foley bus (HPF 120 Hz, never ducked) into one master chain with a
32-voice cap (20 music, 5 world with up to 8 idle music seats borrowed when
music is off, 2 ui, 5 ceremonial) and a `≤ 12 MiB` PCM ledger. Four per-layer
music sends (`pad`, `lead`, `accomp`, `bass` with a 180 Hz wet HPF) run through
a lockstep mirrored wet bus (subtracting the legacy dry music send once). The
primary room is a CSP-safe `?worker&url` 8-line modulated Hadamard FDN reverb
worklet (`src/harbour/audio/worklets/audio-reverb.worklet.ts`, URL from
`src/harbour/audio/worklets/reverb-url.ts`: 4.2 s Day Pavilion ↔ 5.8 s
Night/Mist with Jot frequency-dependent damping at 8 kHz) behind a 150 Hz
shared Air HPF (`src/harbour/audio/engine/harbour-air.ts`), falling back lazily
to compact mono-summed stereo velvet-noise convolution (1.4 s day ↔ 2.2 s
night; full 1.8 s ↔ 3.0 s when native is forced at `≤ 48 kHz`). The output stage
starts on a native limiter and hot-swaps to a CSP-safe `?worker&url`
AudioWorklet lookahead limiter
(`src/harbour/audio/worklets/audio-limiter.worklet.ts`, URL from
`src/harbour/audio/worklets/limiter-url.ts`): a same-origin static module asset
with zero `blob:`/`data:` URLs, zero `SharedArrayBuffer` and zero `_headers`
relaxation.

The build splits audio into six audited lazy chunks (`ambience`, `music`,
`feed`, `audio-shared`, `audio-limiter.worklet`, `audio-reverb.worklet`). `enforceCoreAudioIsolation()`
in `vite.config.ts` fails the build if a core audio module lands in any other
chunk, and `src/harbour/audio/legend.ts` stays dependency-free for the overlay.
The overlay and *By ear* share the same 18 data-coupled cue mappings.
`src/harbour/audio/SoundToggle.tsx` owns the speaker control. During playback
both the speaker and `M` mute. When paused or unavailable, the speaker retries
and `M` turns sound off. `src/harbour/audio/controller.ts` persists the four
modes and settings in `harbour.sound.v2` with lossless migration from
`harbour.sound` and `harbour.music`. The `SoundPopover.tsx` menu and its
stylesheet load on first open.

`MusicDirector` plays the seven movements of *Nagasaki-e — The Inked Air*
(`src/harbour/audio/music/`). `RegisterBag` rotates the lead and Layer C adds
lagoon and harmony gestures. The eight procedural voices in
`src/harbour/audio/synth/` are silk pluck, felt tine, bamboo flute, reed air,
warm bass, wood marimba, water harp and struck bronze.

`src/harbour/audio/feed.ts` connects the world to Lamp-Wave chimes
(`src/harbour/audio/lamp-wave.ts`) and the docking conch for all 10 live
Titans (`fog < 0.35`, 180 s cap). On stale or unavailable data the *Kentō*
reed drifts by `+5¢`, easing to `+1.5¢` after 10 minutes. Under reduced
motion it stays static. The first reading seeds the recovery latch silently.
A later rising edge triggers the one-shot
cue in `src/harbour/audio/engine/one-third.ts`. UI foley stays observer-only
(`src/harbour/audio/engine/ui-foley.ts`).

The [sound contract](./CONTRACTS.md#sound-and-reduced-motion) covers three
layers of the hybrid score.

- **Option A** plays the complete score procedurally. Voice-led chords change
  every 4–8 s within seven chapter keys, with thirds, sevenths and ninths.
  An evolving stereo shō pad and crossfaded warm bass cover 95–100% of the
  music beneath solo rests. The lead rotates through felt piano, breathy
  legato flute and silk pluck. Quieter 2–4 kHz shore and waterfall beds leave
  room for `koiRipples` droplets and the stereo Pharos breath. The default
  volume is unity (step 10). A rising
  glass-bronze bloom (`D4–A4–E5–F♯5–A5`) marks easing stress.
- **Option B** adds a brook and one diurnal bed. Ambience swaps songbirds
  for crickets when the night weight reaches 0.55 and restores birds below
  0.45. Keeping the current bed between thresholds avoids repeated swaps at
  twilight.
- **Option C** progressively loads sparse multisamples of koto, piano, flute
  and hand bell. Music pins the complete koto set and releases the procedural
  silk bank once koto can take over. All samples decode at their source rate
  (16 or 24 kHz) and share the engine's 12 MiB PCM ledger. If a sample fails
  to load or fit, the procedural voice plays immediately.

The build hashes the 22 CC0-1.0 MP3s (599,598 B), rewrites their paths in
`public/harbour/audio/manifest.json` and hashes the resulting manifest.
[Audio provenance](./AUDIO_PROVENANCE.md) records each source. Only the lazy
`audio-shared` chunk carries the manifest URL. The loader waits for Sound
opt-in, skips requests with `Save-Data` and aborts pending work on pause or
disposal. First paint includes 0 B of audio media.

The offline mix gate uses procedural audio by default (`--procedural-only`).
Run `npm run audio:gate -- --hybrid` to decode the full set once per page
before rendering. The `p4-garden` gate checks program loudness at −20 ± 1.5
LUFS and allows up to 3.5 LU of mono fold-down loss with a separate mono
audibility check. The proposed waiver for 17 LU loudness range and music
13 LU above ambience was rejected.

## Browser-local reading

The Harbourmaster's “Since your last reading” keeps one browser-local
observation at localStorage key `pharosville.reading.v1`, bounded to 64 KiB of
UTF-8 JSON: save and source times, methodology identities, PSI, covered off-peg
coin IDs and per-ID supply values and buckets. Older schema versions,
malformed, oversized or future-dated records are no baseline. One replacement
is scheduled at idle after coherent readings arrive; “Forget saved reading”
removes it for the visit. This record is never transmitted.

## Contracts and budgets

Bundle caps are enforced by `npm run check:bundle-size`
(`scripts/bundle-budgets.mjs`) and first-frame bytes by `npm run perf:bytes`;
both are listed in `RUNTIME_FACTS.md`. Frame time and looks are judged only on
the real GPU with `npm run preview` (`scripts/harbour/shot.mjs`); see
[TESTING.md](./TESTING.md).

## Validation

```bash
npx vitest run src/harbour
npm test
npm run world:check
npm run check:viewport-gate
npm run validate:docs
npm run test:visual
npm run preview -- --url http://localhost:5173/
```
