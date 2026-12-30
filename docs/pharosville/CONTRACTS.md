# PharosVille Runtime and Analytical Contracts

Last updated: 2026-12-30

This file owns runtime, truth, access and resource limits for The Harbour.
[The art brief](./ART_DIRECTION.md) records the visual language, fixed views
and criteria for reviewing each change. Change a contract only with explicit intent and matching code, tests and route docs.

## Runtime, security and access

- One production three.js WebGL2 world (`src/harbour/`). If it cannot start,
  the first-paint poster stays up with the guide and the analytics links;
  never boot another graphical renderer.
- Both the device screen and the current viewport must satisfy the
  sorted-dimension `720×600` size profile before React, the Harbour chunk,
  world data, three.js, GLBs or logos load. `src/main.tsx` owns this
  admission and activates inert HTML preloads only after both checks. These
  are size tests, never orientation tests. Blocked devices and small windows
  get the welcome page with the guide, a static illustration ("Illustration,
  not live readings") and Pharos analytics links. A stale import cannot mount
  after admission is withdrawn, and readmission restores the poster.
  Coverage: `src/client.test.tsx`, `src/harbour/app/admission.test.ts`,
  `npm run check:viewport-gate`.
- First-byte HTML supplies identity, the three-line guide, an honest stage and
  working links over a poster with no live numbers, and no inline script, so
  the CSP pins no hash. Reveal requires the committed model's prepared revision
  and complete boat count to match a composer-completed `fleet-frame` report,
  not merely a first canvas frame. A valid zero-boat revision is ready and says
  so. While stablecoins remains pending, a completed boatless world may reveal
  2 s after this mount's first completed render; data still preparing cannot
  use that deadline. First-request or initial-worker failure reveals honest
  unavailable copy. If a prepared revision renders fewer boats than it holds
  for more than 3 s, the world reveals with "some boats could not be
  displayed". No fake boats, waiting fog or synchronous main-thread planning
  fallback. The fade is 500 ms (`POSTER_FADE_MS` in `src/harbour/app/poster.ts`).
  Coverage: `src/harbour/app/reveal.test.ts`, `src/harbour/sim/plan-paths.test.ts`,
  `src/harbour/fleet/reconcile.test.ts`.
- Browser world code calls same-origin `/api/*` only. `PHAROS_API_KEY` remains
  server-side; never expose it through client code, fixtures, docs or logs.
- The endpoint registry (`shared/lib/pharosville-endpoint-registry.ts`) owns
  the seven sources and their cadences. The feed keeps the last good payload
  per endpoint; a failed refresh never blanks the harbour, it lets that payload
  age into stale. Freshness comes from the payload `_meta`, `X-Data-Age`, `Age`
  and `Warning` evidence and the shared freshness ratios; unknown age is never
  assumed current. Coverage: `src/harbour/data/fetch.test.ts`,
  `src/harbour/model/build.test.ts`.
- Truth states are part of the picture: stale data reads as fog, awaiting data
  is an empty harbour (never a fixture fleet), and missing evidence never reads
  as calm.
- Every reading the world encodes is also readable on demand (hover tag, side
  panel, ledger), with its freshness. Colour is never the only carrier of
  meaning; keyboard search, selection and Escape stay useful without
  inspecting WebGL pixels.

## Runtime preparation and rendering

- Model/route preparation is task-owned, with monotonic result precedence.
  Installed model, plan, pose and readiness publish together; FleetSystem
  reports the revision/count actually posed and submitted. Refresh reconciles
  boats by ID, preserving their motion and identity state.
- Shader preparation owns its temporary variants, bounds and cancels work, and
  restores live target/light/material state before awaiting completion. The
  current quality tier keeps drawing, then the next tier publishes atomically.
  DPR-only changes trigger no preparation. Resize, supersession, season changes
  and disposal invalidate obsolete work.
- A 30 s preparation deadline warns once and keeps a partial *scenery* batch,
  whose first draw may finish compilation synchronously; a *tier* batch that
  misses it is disposed and the current tier stays. Timed-out idle callbacks
  get a bounded 4 ms submission slice. Without `KHR_parallel_shader_compile`,
  driver compilation can also block. Neither path is guaranteed hitch-free.
- On v3 Archipelago, `WoodblockMRTPass` clears and renders depth directly in
  Pass A (dual-target RT0+RT1 on High/Medium, RT0-only on Low) before drawing
  Pass-B overlays; converted woodblock meshes drop any static depth prepass tag
  so Low-tier depth never blocks Pass A. Depth variants for shadow casters must
  match colour-pass transforms, sidedness, alpha/procedural discard and live
  leaf↔bare state.
- Fleet visual skips preserve authoritative simulation, picking, wakes/contact,
  camera and shadow contributors, and the exact pose on reentry. A hull that
  can cast into the live shadow camera is not skipped merely for being offscreen.
- People, gulls and sea labels load after the first frame and may arrive late.
  Matching settled pixels does not prove their arrival timing; review it on a
  normal-motion filmstrip. See `src/harbour/app/README.md`.

## Sound and reduced motion

Sound is opt-in and same-origin only. First paint loads **0 B** of core audio
JavaScript or media. Only a user gesture can start the `AudioContext` and
autoplay stays disabled.

Option A plays the full score procedurally and immediately. Option B adds garden
recordings: a brook and one diurnal bed (songbirds by day, crickets by night,
swapping at 0.55 and back at 0.45 night weight). Option C adds progressive
multisamples of piano, flute, koto and hand bell under the same score. All 22
MP3s in `public/harbour/audio/manifest.json` are CC0-1.0 and documented in
[Audio provenance](./AUDIO_PROVENANCE.md); the build content-addresses them and
the manifest. Fetch them only after explicit Sound opt-in, skip them with
`Save-Data` and abort pending requests on mute, pause or disposal. The
procedural voice covers a sample immediately if loading, decoding or memory
allocation fails. Decoded samples and procedural audio share one 12 MiB PCM
budget.

Coverage includes the `controller`, `music`, `mix-report` and `legend-contract`
tests in `src/harbour/audio/`.

- **Modes and emergency mute.** `SoundController` has four modes — Off,
  Harbour & Music, Music only and Ambience only — stored in `harbour.sound.v2`
  with lossless migration from the legacy `harbour.sound` keys. A fresh
  visitor's first speaker click or `M` starts Harbour & Music. Returning
  visitors keep their chosen mode. While playing, the speaker and `M` both
  mute even if `musicFailed`. While `paused` or `unavailable`, the speaker
  retries the previous mode and `M` turns sound off. The popover also offers
  retry.
- **One dimension per signal.** In clear weather, scale/mode and tempo are
  decorative diurnal/seasonal only — never encoding a numeric metric or PSI
  tempo. Outside winter, `fog ≥ 0.35` or `rain ≥ 0.5` shifts the mode to
  Dusk/Fog (`D E♭ G A C`), and `rain ≥ 0.12`, `fog ≥ 0.35`, `storm ≥ 0.45` or
  unavailable readings shift to the solemn 40 BPM shelter movement (*Rain on
  the Stone Garden*, never a hard mute). PSI drives the truth-gated Pharos
  breath, lantern fire and calm BEDROCK/STEADY phrasal alignment (never tempo
  lock).
  Off-peg sea state drives sculpted surf and shoals wash only. DEWS stress
  drives weather beds and solemn musical weight/density (never a hard mute).
  Stale or unavailable readings drive the sumi veil, `D2+A2` foghorn and
  *Kentō*. Missing data is never calm. Mint/Burn ripples follow
  displayed plot-gated `workLevels` and stop when banked. Selecting a vessel
  adds the soft *sawari* overtone only when `activeDepeg` is true and the peg
  reading is current. Hover brushes stay unpitched. The legend contract test
  checks that `DATA_CUE_CLAUSES` in `src/harbour/audio/legend.ts` maps each
  of the 18 data-coupled cue IDs to its *By ear* clause.
- **Harmony.** The seven movements change keys by chapter while keeping
  `D3 = 146.83 Hz` as the tuning anchor. Voice-led chords usually change every
  4–8 s; marked chords are held up to 10 s (12 s in slow movements). They can
  include thirds, sevenths and ninths. The stereo harmonic bed covers 95–100%
  of the music, leaving *ma* between foreground phrases. Avoid Hirajoshi and
  Iwato clichés and their characteristic half-step falls.
- **Recovery.** The One Third is a rising glass-bronze bloom
  (`D4–A4–E5–F♯5–A5`). It sounds once on the rising edge of a recovery: the
  weather service's `recoveryLine` is present and the DEWS level is unknown or
  at most 1.5 (`src/harbour/audio/feed.ts`). The first reading seeds the latch
  silently. *By ear* reads it as easing stress, never as a resolved depeg.
- **Maritime garden.** Gentle harbour water, two independent jade waterfalls,
  koi-lagoon water harp, pine wind, restrained gulls and plovers, rain and
  thunder form the procedural garden. The life system's `koiRipples` trigger
  droplets. Literal props such as *shishi-odoshi* and *fūrin* require a visible
  source.
- **Titans.** All 10 live Titans (`Object.keys(TITANS)`) sound
  the docking conch (`A3→D4` scoop, ≤ 1.2 s, ≥ 70% wet) under one 180 s
  governor cap, silenced when `fog ≥ 0.35` so the stale foghorn stays
  unambiguous.
- **Reduced motion.** Pharos beam breaths and cadence alignment are silent/off;
  passing hulls, front thunder, staged moments and the camera-glide breath are
  silent; *Kentō* stays static at `0¢` with no lock-back *baren*; Lamp-Wave
  collapses its D–G–A punctuation and arrival cascade to a single `D–A` dyad;
  Layer C drops emit single notes instead of bursts.

## Standalone API representation

The Pages Function projects successful JSON to the world **and** on-demand panel
contracts below; the upstream analytical schemas are not the standalone contract.
`shared/types/pharosville.ts` owns the standalone schemas (contract version 5).
Every `_meta` object is retained intact, nulls and missing readings are not
filled, and no live stablecoin or chain is filtered out at the proxy. Safety grades and on-demand panel allowlists filter
against synced `shared/data/stablecoins/runtime-active-ids.json` (Listing
Policy 2.0 active IDs: core stablecoins, tokenized funds, tracked variants and
review-hold entries). In the world model (`src/harbour/model/`), core aggregates
(supply total, chain harbours, sea state, weather, storm flags, Shoals, Registry
grade tally, harbour reports) include `core-stablecoin` boats only; tokenized
funds anchor separately in Reserve Anchorage off the Bonded Warehouse with
separate reserve AUM, tracked variants attach to their parent core stablecoins,
review-hold items are disclosed without sailing, and frozen/excluded entries are
omitted from live water.

| Endpoint | Retained fields |
|---|---|
| `/api/stablecoins` | Every `peggedAssets` row: `id`, `name`, `symbol`, `pegType`, `chains`, `circulating`, `circulatingPrevDay/Week/Month`, each `chainCirculating.*.current`, optional `frozen` |
| `/api/chains` | Every row's `id`, `name`, `totalUsd`, `healthScore`, `change24hPct`, `change7dPct`, `change30dPct`; pv5: optional `healthBand`, `healthFactors.concentration/quality/pegStability/backingDiversity/chainEnvironment`, `dominantStablecoin.id/symbol/share`; top-level `globalChange24hPct`, `globalChange7dPct`, `globalChange30dPct` |
| `/api/stability-index?detail=true` | `current.score`, `band`, `avg24h`, `computedAt`, `methodologyVersion`, `inputDegradation.dewsUnavailable/depegEventsUnavailable`, root `methodology.version`; components `severity`, `breadth`, `stressBreadth`, `trend`; pv5: `current.contributors` capped to the 8 largest by \|`factor`\| (stable, upstream order breaks ties), each `id`, `symbol`, `bps`, `mcapUsd`, `ageDays`, `factor`; `history` retains the panel's last 30 finite-score rows sorted by ascending date, each `date`, `score`, `methodologyVersion` and (pv5) optional `band` and `components.severity/breadth/stressBreadth/trend` |
| `/api/peg-summary` | Every coin's `id`, `currentDeviationBps`, `activeDepeg`, `pegScore`, and `pegReference.valueUsd/source/contributorCount`; coin `methodologyVersion`; root `methodology.asOf/version` |
| `/api/stress-signals` | Every signal ID and its `score`, `band`; pv5: rows banded `WATCH`/`ALERT`/`WARNING`/`DANGER` also keep compact sub-signals `signals.<key>.value/available` and `amplifiers.psi/contagion` (`CALM`/`UNKNOWN` rows stay score + band, keeping the wire lean); top-level `updatedAt`, `methodology.version` |
| `/api/safety-grades` | Synced runtime-active rows plus any upstream `not-rated` rows carrying a `tokenized-fund*` reason (so newly listed funds route to Reserve Anchorage before the next catalog sync), each `id`, `grade`, optional `ratingStatus`, optional `notRatedReason`; top-level `updatedAt`, `methodologyVersion` |
| `/api/mint-burn-flows` | Every hourly row's `hourTs`, `netFlowUsd`, `mintVolumeUsd`, `burnVolumeUsd`, `valuation`; `scope.chainIds`; pv5: `gauge.score/band/flightToQuality/flightIntensity/trackedCoins/trackedMcapUsd`; every coin's `stablecoinId`, `mintVolume24hUsd`, `burnVolume24hUsd`, `netFlow24hUsd`, `netFlow7dUsd`, `coverage.status/has24hWindow/historyStartAt/isPartial`, `valuation.window24h.completeness/mintCompleteness/burnCompleteness`, `valuation.netFlow7d`, and (pv5) `pressureShiftState`, `netFlowDirection24h`, `flowIntensity` |

Publication timestamps (`_meta`, `computedAt`, `methodology.asOf`, `updatedAt`) are kept so
`npm run smoke:live` can age-check every projected body. Deliberately dropped upstream extras
include stablecoin `price`; chains' `globalTotalUsd`, `unattributedTotalUsd`, row
`dominanceShare` and `topStablecoins`; stress signal `computedAt` and every calm row's detail; the
rest of peg `methodology`; and the gauge's `intensitySemantics`/`classificationSource`. These are
not available to world/UI consumers; new uses must explicitly extend the projector and standalone
contract first.

**pv5 explainers (contract version 5).** Every field pv5 added is optional, so pv4-shaped bodies and
fixtures still parse; the projector copies a field only when upstream sent it and never fills a
default. The client's consumed-field guard does not check them, so `buildHarbourModel` sanitises each
one (finite numbers, known bands/states) and leaves an unsent or malformed explainer `null` / `[]`,
never calm or zero. The panels print live explainers only while their source is current (DEWS detail
only at `WATCH` and worse; the flight-to-quality pennant only on `flightToQuality === true`, in
Prussian/amber, never One Scarlet). The Prism of the Pharos (`src/harbour/beam/prism.ts`, lazy) draws
the four PSI components only while the Pharos record is open over a current, lit PSI. The 30-Day
Emakimono Sounding Roll and One Revolution of the Middle Sea (lazy) print `history[]` as stamped
ARCHIVE, never as live state, with band `null` meaning not recorded.

The archive is bounded by the 30 history rows the stability projection carries. A longer archive is
not built and is not part of this contract.

Freshness, caching and validators:

- Source age requires valid `_meta` or `X-Data-Age`; `Age` only adds CDN residence. Warning 110
  always marks a stale fallback, independently of source age.
- Browser/edge cache lifetime is bounded by producer cadence (`cacheTtlSec`), separately from source
  tolerance and 24-hour last-good retention; stricter upstream policies survive.
- The ETag is a SHA-256 digest of the serialized **projected** representation, not the upstream ETag.
  GET `If-None-Match` supports weak/strong comparisons, lists and `*`; a match returns a bodyless 304
  with current freshness, cache and security headers, while the edge stores the full 200.
- The feed uses browser revalidation (`cache: "no-cache"`); it sends no manual validators and never
  treats an exposed 304 as JSON.
- Projection epoch `pv5` namespaces cache keys and ETags. Old-epoch representations are ignored, so a
  first post-cutover outage may have no compatible last-good copy and reports unavailable.
- Last-good answers send the full 200 body with `no-store` and their age even when a browser validator
  matches. They carry `Warning: 110` except during a world refresh within the grace window with no
  stale marker ([SECURITY_HEADERS.md](./SECURITY_HEADERS.md)).

## On-demand panel readings

`shared/lib/pharosville-panel-endpoints.ts` is separate from the seven world endpoints;
`HarbourFeed`, `WORLD_ENDPOINT_KEYS` and `PHAROSVILLE_API_ENDPOINT_KEYS` do not change.
Only the admitted coin-panel slot (`ui/coin-readings`) may import `src/harbour/data/panel-fetch.ts`.
It makes an explicit same-origin GET when opened, with no prefetch or polling, and
the caller cancels on close, selection change or unmount. Blocked viewports never mount this slot.
`shared/types/pharosville-panels.ts` owns these narrow standalone schemas. Each projector
keeps `_meta`, nulls and absence without manufacturing readings.

| Reading / canonical path | Retained fields | Cache lifetime |
|---|---|---|
| Depeg events — `/api/depeg-events?stablecoin=<id>&limit=30` | `events[].{startedAt,endedAt,direction,peakDeviationBps,source}`, `total`, `methodology.version` | 900 s per id |
| Reserves — `/api/stablecoin-reserves/<id>` | `stablecoinId`, `mode`, `estimated`, `liveAt`, `reserves[].{name,pct,risk}`, `provenance.{evidenceClass,sourceModel,freshnessMode}`, `sync.{status,stale,lastSuccessAt}`, `displayUrl`, `evidenceUrls`, `metadata.sourceTimestamp` | 14,400 s per id (`sync-live-reserves`) |
| DEX liquidity — `/api/dex-liquidity` | Runtime-active id map; each row's `totalTvlUsd`, `effectiveTvlUsd`, `liquidityScore`, `coverageClass`, `coverageConfidence`, `liquidityEvidenceClass`, `hasMeasuredLiquidityEvidence`, `updatedAt`, `methodologyVersion` | 1,800 s, one map shared across coin selections |

Ids must be in `RUNTIME_ACTIVE_IDS`. Paths are compared exactly, including query order and `limit=30`,
with a 128-character ceiling; anything else returns 404 before any upstream request. Live-only ids
outside the register return unavailable in the client without a request, and DEX rows outside it are
omitted. The fixture test caps the projected DEX map at 16 KB gzip and live smoke caps the real
response at 30 KB. No per-coin DEX endpoint is invented.

The panel proxy shares the world proxy's 8-second upstream deadline, security headers, projected-byte
ETags, `pv5` cache namespace and 24-hour last-good retention. Panel cache misses are synchronous.
Upstream 401/403/429 (proxy credentials or quota), 5xx, transport failures and unusable responses
yield last-good with `Warning: 110` and `no-store`, or a JSON 502. Both preserve current `Retry-After`.
Other 4xx keep their status without fallback. Invalid or non-JSON 4xx bodies become controlled JSON
errors. In-memory visit caches never exceed producer cadence and never store Warning-110 bodies.

`fetchPanelReading(key, id, signal)` returns `{state, reason, sourceUpdatedAtMs, data}` with state
`current`, `stale` or `unavailable`. A payload with unknown age is `unavailable` with reason
`unverified-source` and its data retained, so the UI can disclose “Freshness unverified”; no payload,
HTTP failure or invalid schema returns null data. Source evidence uses the world fetcher's
`sourceFreshness` rules. Depeg and liquidity keep the shared 12× stale threshold; liquidity also uses
the selected row's `updatedAt` conservatively. Cache hits re-evaluate age rather than freezing state.

Reserves use their own evidence: verified, non-estimated `live` composition with `liveAt`
(and an older `sync.lastSuccessAt`, when supplied) within eight hours is current;
`live-stale`, `sync.stale`, or older verified live data is stale. Curated/template and
unverified live evidence stay unverified, regardless of HTTP metadata. An unavailable mode
or empty composition stays unavailable. Labels for estimates remain the UI's responsibility.
Evidence URLs survive only if HTTPS without embedded credentials. Consumers label by hostname,
use the existing new-tab wording and `rel="noopener noreferrer"`, and fetch no previews/favicons.

## Subject links

`shared/lib/selection-link.ts` is the runtime-neutral codec for the client, the edge
and pharos.watch. `canonicalSubjectUrl({ kind: "ship", id })` produces
`https://pharosville.pharos.watch/?sel=ship.<id>`; the reciprocal link label on
pharos.watch is **“See this coin in PharosVille”**.

| Parameter | Meaning |
|---|---|
| `sel=<kind>.<id>` | Canonical subject: `ship`, `chain`, `yard`, `wreck` or `place`. A present `sel` wins over every alias |
| `coin=`, `ship=`, `chain=`, `place=` | Friendly aliases, read in that order only without `sel`; the client rewrites a valid one once to `sel` |
| `chart=1` | Show chart names |
| `cmp=a,b,c` | Comparison folio of at most three coins or chains, e.g. `ship.usdc-circle,chain.ethereum`; independent of `sel` |
| `restrike=x,y,z,distance,pitch,yaw,fov` | The exact camera pose of a print; an invalid pose is ignored |
| `lens=` | Proof lens with `restrike`: `nishiki-e` (default), `aizuri-e` or `sumi-zuri` |

- Ids are exact Pharos registry ids (`usdc-circle`) or `CHAIN_META` keys (`ethereum`),
  lowercase and structurally checked, with a selection of at most 128 characters;
  never guess slugs or symbols. For a friendly alias the edge also resolves an
  unambiguous ticker, a chain name or a place name, and the client adopts its answer.
  During history navigation, `coin` and `ship` also accept an exact, case-insensitive
  ticker match unique in the current fleet. Membership resolves after the fleet,
  layout and detail module are ready.
- **Copy link** emits the canonical origin with subject and chart only: no camera,
  time, quality or development state. Only **Copy restrike link** on a postcard
  carries a camera pose and lens. Links always open the latest readings.
- The homepage stays the HTML canonical and every subject keeps the same OG image.
- Old `#sel=` fragments are read when the query has no `sel` or alias; they never
  reach the edge, so they unfurl generically. Writing chart state consumes legacy
  `#chart=1` and preserves unrelated fragment parameters. `lighthouse` normalizes to
  `place.pharos`. The removed `pigeonnier` opens no panel and says so.
- Deliberate selections and close push history; ship stepping replaces the entry.
  Back/Forward restore subjects without adding entries. Unknown subjects open no
  panel and show a brief polite notice. A blocked viewport keeps its subject URL and
  loads no world runtime or readings.
- Outbound boat and chain panel links lead to the Stablecoins and Chains directories
  on pharos.watch, with explicit new-tab wording. Per-entity host routes need separate
  confirmation; do not derive routes from ids here.

## Approval and delivery

Agents never push, open PRs, tag or release. Releases go through
[RELEASES.md](./RELEASES.md) and the protected workflow; validation routing lives
in [TESTING.md](./TESTING.md).

After a successful main-push Pages deployment, the workflow checks the production
origin's asset bytes, content encoding and immutable caching (over HTTP via
`scripts/harbour/check-asset-delivery.mjs` with `--http`, without launching a browser);
an asset-delivery mismatch fails the deploy job.
