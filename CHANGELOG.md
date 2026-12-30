# Changelog

This changelog is the source of PharosVille release notes, collected from commit history. The [protected release workflow](docs/pharosville/RELEASES.md) publishes each version by creating its semantic tag and GitHub Release.

## v2.3.1 - 2026-12-30 - Trim and True

PharosVille sheds its retired v1/v2 rendering stack and redundant data weight while fixing 64 runtime, edge-proxy, simulation, audio, and accessibility bugs—cutting first-fleet fast-4G arrival by 8.5% cold and 24.0% repeat, freeing 22 MiB of post-upload fleet geometry RAM, shrinking the sail emblem atlas by 46%, and activating 30-day KV persistence for client error reports.

Collected from `release/v2.3.1` after `v2.3.0` (`74403479..48e77ee2`, 58 commits across four audited streamlining tracks): closes 64 verified defects before refactoring, eliminates all runtime module cycles (`5` static + `1` dynamic → `0`), unifies 44 duplicate registries and helpers, splits 13 overgrown runtime modules, retires the dead v1/v2 renderer, shader, framing, and changelog stack (`shader-identity.json` `468 → 221` with zero unintended v3 diffs), drops `compilerClosure()` from `151 → 51` files, trims tracked repository size by `10.1 MiB` (`−300` files), binds `CLIENT_ERROR_KV` in `wrangler.toml`, and refreshes the quiet RTX 5070 Ti load baseline and exact `+5%` static byte budgets. Verified across static checks (`12/12`), guard tests (`52/52`), `tsc --noEmit`, `eslint --max-warnings=0`, `5,054` Vitest unit/contract tests (including real `workerd`), `test:world`, `audio:sim` (`19/19`), real-GPU shader matrix (`311/311`), golden frames (`8/8`), and quiet fast-4G live-API load medians (`firstFleet` `4,725 → 4,325 ms` cold, `3,011 → 2,288 ms` repeat; `posterRemoved` `5,263 → 4,865 ms` cold, `3,547 → 2,853 ms` repeat). All analytical market mappings, the `720×600` sorted size gate, Law 4 night luminance rungs, and the Rule of One Scarlet remain intact.

- Faster arrival, lighter memory & leaner assets: isolates cemetery narratives from the startup bundle, strips leftover shader comments and arrival shell CSS, slims `runtime-slim.json` to the 43 frozen rows (`−85.4%`), filters the sail emblem atlas (`emblems.avif` `−46%`, `emblems.webp` `−45%`, `~15 MB` less VRAM) and drops duplicate cemetery logos, releases `23.2 MB` of Fleet CPU `BufferGeometry` after GPU upload, and recaptures tight `+5%` byte and bundle caps (`harbour-app` `389.3 kB` gzip).
- Hardened edge proxy, freshness honesty & client-error durability: eliminates edge cache refresh races, double-counted source ages, discarded-body leaks, and dropped `Retry-After` headers; aligns `GET`/`HEAD` variant validators and friendly aliases (`?coin=`, `?ship=`, `?chain=`, `?place=`); fixes `Panel` isolation, tiled-print memory bounds, and URL-intent restoration; and binds `CLIENT_ERROR_KV` (`pharosville-client-errors`, 30-day TTL) with independent canary readback.
- Calmer fleet motion, rollback safety & visual polish: eliminates single-frame underway separation snaps, moored yield jerks, and unbounded fleet adoption retries; fixes `HarbourSim` rollback of `probe` state; restores HDR highlight scaling on house and crest flags; and aligns woodblock storm spray, calm harbour window pools, and office-works shading with the v3 press.
- Safer hybrid audio & cleaner accessibility: enforces true silence at volume step `0`, hardens PCM ledger reclamation, worklet limiter headroom, and diurnal bed recovery without audio pops or leaks; removes the shadowed React viewport gate so the first-byte shell gate is the sole authority; and restores consistent focus, keyboard navigation, and spelling across overlay controls.
- Cleaner architecture, reliable archipelago builds & protected operations: removes retired v1/v2 renderer/shader/audio paths and stale Tier-2 `shared/` copies, breaks all runtime circular dependencies, cuts archipelago `compilerClosure()` by two-thirds with scalable Wreck Cove slot capacity and strict pre-write sync validation, and enforces the `world` CI check alongside `validate` and `visual` on `main`.

## v2.3.0 - 2026-12-20 - Prism and Tide

PharosVille's woodblock harbour deepens across press, sea, fleet, acoustics, monuments and archival truth: the Pharos gains a carved 30-day Tide-Stone and optical PSI Prism, the seven outer ports gain Alexandrian Nilometers and moving bronze instruments, standalone API contract `pv5` opens live chain, PSI, DEWS and flow explainers alongside a 30-day Emakimono Sounding Roll and One Revolution slit-scan panorama, and all eager and first-frame budgets remain strictly inside v2.2.0 ceilings.

Collected from `release/v2.3.0` after v2.2.0: a four-phase v3 elevation pass (`feat/elevation-v3`, merged into local `main` at `a296e4b4`) covering engine headroom and Vigil cadence, bounded off-peg/DEWS coverage honesty and the `By eye` registry, woodblock press and atmosphere revival, *Genius Loci* acoustics and live `By ear` auditions, fleet shipcraft, Chart Lenses, Market Liturgy, Collector's Ōban Press, Comparison Folio, standalone contract `pv5`, the Prism of the Pharos, and a Blender 5.3.1 sculptural pass on `lighthouse.glb` and all seven outer-port monument GLBs (0 glTF errors/warnings). Verified across all 11 static checks, `tsc --noEmit`, `eslint --max-warnings=0`, `4,518` passing Vitest tests (`296/297` files), `test:world` archipelago compile/tamper checks, `audio:snapshot` and `score-sim` (`19/19` invariants), bundle budgets (`harbour-app` 387.8 KiB gzip, `DetailPanels` 36.8 KiB gzip, `0 B` first-frame audio), and static first-frame byte budgets (`2,405,561 B` Brotli; `lighthouse.glb` `208,384 B`). All core analytical market mappings, the `720×600` sorted size gate, Law 4 night luminance rungs, and the Rule of One Scarlet remain intact.

- Woodblock press, sea, sky & weather revival: *kira-zuri* metal response, OKLab mood blends under the One Scarlet guard, distance-receding *enkin* ink, beam light on stone, Law-4 night glow guards, Alexandrian shadow spokes, analytical PSI beam reach termination on water, *bokashi* front walls, and moonbow/clearing veils.
- Living fleet shipcraft, liturgy & cinematography: DEWS-reefed canvas distinct from brass/ochre/scarlet kentō rings, 7-day Plimsoll waterline draft, wind-braced yards and gust cascades, courtesy pennants, bidirectional Reserve custody threads, Wreck Cove patina and `$1B+` cause-specific heroes, Silent Cortège and Homecoming Salute, four opt-in non-scarlet Chart Lenses, dusk Kindling, Eight-Port Heliograph, dormant Acropolis instruments, inhabited outer quays, complete 7-kind `MaxEquation` Market Liturgy, *Tōrō Nagashi*, *Karazuri* rings, fleet-synced 5-second arrival, phase-aware chase with BVH shoulder-shift, Reader's Loupe, Living *Hakkei*, and 30 Hz idle Vigil cadence.
- *Genius Loci* acoustics, Sounding Stone & live *By ear*: wakes dormant outer-monument, Reserve, tonic-tracked wind, and dual-waterfall spatial hooks, adds place-adaptive FDN reverb rooms, on-deck follow audio, live-status keyboard auditions in the sound popover, and lazy Sounding Stone & Unplayed Names audio rites (still `0 B` first-paint audio).
- Engraved diagnostics, Comparison Folio, Ōban Press & honest truth: bounded off-peg and DEWS coverage-gap withholding (never faking Calm or recovery on dropped coverage), `By eye` visual-cue registry, engraved liquidity/backing/depeg coin charts, Mortality Atlas, Printer's Proof high-contrast palette, side-by-side `?cmp=` Comparison Folio with spreadsheet-safe CSV export, Vessel Specimen, Transparent Atlas, `pharosville.reading.v2` longitudinal ring, and Living *Suri* + seamless tiled Collector's Ōban Press with PNG `iTXt` provenance and `?restrike=` links.
- API contract `pv5`, Prism of the Pharos, Tide-Stone & kinetic outer ports: proxy epoch `pv5` retains chain health factors/dominant coin, PSI contributors and historical bands/components, WATCH+ DEWS sub-signals/amplifiers, and mint/burn flight-to-quality gauge; opening the Pharos panel projects the lazy 4-ray PSI Prism and opens the 30-day *Emakimono* Sounding Roll and *One Revolution of the Middle Sea* archival panorama; Blender 5.3.1 adds the 20-triangle UV-mapped Tide-Stone (*Kaigan-ishi*) on the Pharos plinth, seven Alexandrian Nilometers, and `EMPTY`-pivoted moving instruments on Carthage, Canopus, Ortygia, Thera, and Samothrace.

## v2.2.0 - 2026-12-17 - Ink and Air

The harbour gains a full opt-in hybrid Japanese-garden soundscape, a four-phase shin-hanga woodblock visual upgrade, a 135-slot Wreck Cove restoring 43 frozen stablecoins, and a leaner LOD-first arrival pipeline that cuts first-frame Brotli to ~2.40 MB while keeping first-frame audio at zero bytes.

Collected from `release/v2.2.0` after v2.1.0: combines the post-v2.1.0 boot/perf and v2-retirement pass, the *Ink & Air* Web Audio engine, the four-phase woodblock visual upgrade (`d3e08bb5`), and the `audio-garden-v2` Japanese-garden hybrid audio pipeline (`77fd962a`). Both the 22-sample CC0-1.0 hybrid mode (`--hybrid`) and the pure-procedural fallback (`--procedural-only`) pass all 29 `p4-garden` offline scenes (`243 PASS, 64 INFO, 0 FAIL`, worklet limiter and FDN reverb, `0` ambience sirens), `score-sim` passes `19/19` invariants across `153,654` simulated notes, and `npm run validate` passes across `294/296` Vitest files (`4,192` passed), asset-registry checks (`87` hashed objects, `124/124` GLBs), bundle budgets (`Audio JS 245.7 KiB raw / 87.2 KiB gzip`), static first-frame byte budgets (`0 B` first-frame audio, `599,598 B` lazy audio, `2,403,851 B` first-frame Brotli), and the `AudioWorklet` CSP check. All core analytical market mappings, the `720×600` sorted size gate, and the Rule of One Scarlet remain intact.

- Opt-in hybrid Japanese-garden soundscape (*Ink & Air*): gesture-gated 4-bus Web Audio engine (`ambience`, `music`, `world cue`, `ui`) with a lookahead limiter `AudioWorklet`, 23 purified procedural clip synths, an 8-line modulated Hadamard FDN reverb `AudioWorklet` (with compact convolution fallback), 32-voice pool, mirrored per-layer sends, and an 18-cue `By ear` legend. Seven chapter keys and 14 voice-led progressions drive three continuous layers (dual-unison stereo chorus pad, warm bass drone, accompaniment, singing lead, and sparse garden accents), a rising glass-bronze recovery bloom (`D4–A4–E5–F♯5–A5`), sheltered-veranda ambience with koi ripples and lagoon shelter (`−9 dB`), and unity default volume step `10` (preserving existing stored `v: 2` preferences).
- Lazy CC0-1.0 nature and instrument layer: 22 curated, FFT-tuned, `sirenScan`-clean **CC0 1.0 Universal** MP3 recordings (`599,598 B` compressed; diurnal songbirds, nocturnal crickets, gentle brook, upright felt piano, expressive flute, *dan tranh*/koto, and Nepalese hand bells, documented in `docs/pharosville/AUDIO_PROVENANCE.md`) ship under content-addressed `/harbour/_immutable/` URLs via `public/harbour/audio/manifest.json`. Downloads stay strictly post-click (`0 B` first paint), honor `Save-Data`, abort cleanly on pause/dispose, decode at `16/24 kHz` with Xing and 529-sample MP3 decoder-delay trimming, fit inside the shared `12 MiB` PCM ledger (diurnal bed swap, `koto`-to-`silk` handoff, and unpinned-hybrid reclamation so storm clips never starve), and fall back seamlessly to pure-procedural voices.
- Four-phase shin-hanga woodblock visual upgrade: warped `sea-sdf` bathymetry, LUT16 RT1 press grading, post-FXAA washi grain, strata stale fog, ratio Law 4 night luminance ladder, unified sky dome (single horizon, craggy *shakkei*, *kumogata*, snow sky), OKLCH mineral sail envelope, calligraphic Kelvin wakes and *shibuki* spray, shared ink-ribbon smoke, opaque Koi Lagoon surface and carved jade *taki* waterfalls, proximity stonework, four-season phenology, luminous *tōrō* memorials, `kigo` drift and archipelago wildlife, honest `Moments` (flat recovery rainbow, beam crossing, lamp-wave parity, *Hakkei* prints, signed postcards), `shiro-nuki` Atlas cartouches, Mediterranean staffage, refreshed Blender passes on the Pharos, Heptastadion, outer-port hero monuments, and Wreck Cove memorial props, plus regenerated day/night arrival posters and Open Graph card.
- 135-slot Wreck Cove and unified MRT shading: Wreck Cove expands to 135 slots restoring 43 frozen stablecoins over a leaf-8 occlusion BVH alongside unified MRT shading for secondary solids, wave-riding sail reflections, the v3 Pharos PSI lens, single horizon haze and lightning strike, shadow distance cap, lamp-wave pools, and compacted lazy cemetery narratives.
- Leaner first arrival and v2 retirement: splits the hull kit into eager `kit-lod.pack.br` and deferred `kit-full.pack.br`, lazy-mounts the UI and `woodblock-post` pass, moves SDF decode/mips to a worker with concurrent boot and a 500 ms synchronized arrival crossfade, hardens pre-reveal input gating and edge SWR/5xx proxy responses, retires dead v2 runtime code/media/tooling, and prunes deploy bloat (lowering first-frame Brotli from ~3.14 MB in v2.1.0 to ~2.40 MB).

## v2.1.0 - 2026-12-14 - Sails and Shores

The archipelago opens into a full 360-degree ring of ports, Wreck Cove gains a basalt headland cradling all 92 dead stablecoins, the islands shed their boxy facets for curved terraces, instanced groves and living groundcover, and the USD fleet unfurls brand-coloured sails across six new Mediterranean hull rigs with jump-free camera motion around the Heptastadion Arch.

Collected from `release/v2.1.0` after v2.0.0: a four-theme refinement pass covering 360-degree harbour distribution, the complete 92-wreck basalt Wreck Cove, smooth spline terrain with instanced woodblock flora and MRT groundcover, brand-coloured sails with six new Blender Mediterranean USD rigs, and eye-clearance camera collision around the Heptastadion Arch. Verified on real GPU (RTX 5070 Ti Vulkan) at ~60 fps (1.12–1.29 ms GPU p50, 0 console errors), passing full static validation, 126/126 GLB asset-registry and rig air-draft checks, and all bundle and first-frame byte budgets (~3.14 MB Brotli). All core analytical market mappings, the desktop viewport gate, and the Rule of One Scarlet remain intact.

- Full 360-degree harbour ring: Hyperliquid L1 moves onto the north-west arc with its own western approach lane, BSC and Solana tuck comfortably inside the pan clamp, moored outer-port hulls stay calm in swell, and Atlas cartouches adapt cleanly so all eight chain labels stay clear of the HUD.
- Wreck Cove for all 92 dead stablecoins: a dark-basalt crescent headland, curving sand strand, submerged shelf and six solid sea stacks replace the three-wreck open-water stub. Every historical failure is staged and individually pickable, the four billion-dollar collapses (BUSD, UST, FEI, USDN) rest as monumental great hulks, twenty memorial posts line the ridge foot, and the warden hut and lifeboat station glow warmly after dusk.
- Sculpted terraces, instanced botany and woodblock groundcover: flat-shaded polygon steps give way to curved Catmull-Rom contours, battered ishigaki masonry, 29 iwakura boulder outcrops, smooth Koi Lagoon and Stroll Garden paths, 753 GPU-instanced woodblock trees over a compact 16-bit occlusion BVH, nearly ten thousand ground-tinted grass, shrub and rock tufts, and shin-hanga bokashi washes tuned across summer, winter and Law 4 night lighting.
- Brand-coloured sails and six new Mediterranean USD rigs: sails now carry each coin's harmonized brand colours across six woodblock motifs with cream hems, non-USD currency header bands, repaired Titan liveries, full LOD sail motifs, and a strict One Scarlet firewall. Six new Blender hulls and rigs (akatos, lembos, ponto, myoparo, gaulos and artemon, plus LODs) break up USD hull uniformity with flush furled yards and deterministic per-coin selection.
- Smooth eye-clearance camera around the Heptastadion Arch: interactive collision now checks the camera eye's own clearance and solid interior rather than snapping along the full target-to-eye boom, eliminating sudden view jumps when panning, zooming or orbiting around the bridge, Acropolis or Pharos while keeping the camera clear of stone and free beneath the central arch.
- Refreshed arrival artwork: day and night arrival posters and the Open Graph card are re-rendered directly from this archipelago on a real GPU while holding static first-frame and media byte budgets.

## v2.0.0 - 2026-12-13 - The Woodblock Archipelago

PharosVille is rebuilt as a living Mediterranean woodblock archipelago: every major chain claims its own storied island port across a 1,536 m sea, printed natively in a custom shin-hanga WebGL2 press with 360-degree cartographic navigation, a 7-arch Ptolemaic Heptastadion, seven bespoke Blender hero monuments, and 2x museum print exports.

Collected from `release/v2.0.0` after v1.13.0: the PharosVille 2.0 Archipelago v3 rebuild and PharosVille 2.1 Grand Elevation across navigation, Maritime Folio HUD, native shin-hanga WebGL2 press shaders, civic core & 3D niwaki botany, Eight Ports Mediterranean landforms, seven lazy-loaded Blender 5.3.0 hero monuments, 2x Pull a Print museum export, and DEWS storm drama. Verified on real GPU (RTX 5070 Ti Vulkan) across day, golden dusk, night, storm, Waterline, Passage, Floating Atlas, and all eight ports, passing full static validation, 114/114 asset-registry checks, cold Fast4G deploy gate (-5.0% first-fleet median vs baseline), and an 8-cycle GC-normalized remount soak. All core analytical market mappings and the Rule of One Scarlet remain intact.

- Eight Ports of the Middle Sea: the single concrete horseshoe gives way to an eight-chain archipelago compiled into three meshopt cells, an exact triangle occlusion BVH, and lossless raked-sand fairways. Each port carries its own silhouette, palette, 25 m chain banner mast, and lazily loaded Blender hero monument: Alexandria/Mouseion (Ethereum with twin harbour obelisks), Carthage Cothon (Tron), Rhodes Mandraki with three wind-turning windmills (Solana), Thera Caldera with its Prussian-blue domed tholos (Base), Canopus split twin-islet canal and internal foot-arch (Arbitrum), Zakros Minoan palace (BSC), Samothrace 34 m rose-granite obelisk (Polygon), and Ortygia bastion observatory (Hyperliquid L1).
- Native shin-hanga woodblock WebGL2 press: a custom MRT ink-and-paper renderer carves dressed ashlar, cedar mokume grain, basalt cleavage, vertical bokashi, and 45-degree core-shadow hatching under pressure-modulated variable keyblock ink and fine kozo washi paper, framed by a sovereign 360-degree sky dome, Hiroshige four-band mineral sea with liquid-gold dusk ribbons, organic crescent Shoals reef, and crisp yamato-e suyari-gasumi Atlas margins.
- Iconic civic core and sculpted 3D botany: a 7-arch Ptolemaic Heptastadion aqueduct arcade (preserving the certified 80 m x 40 m navigable span and Titan air-draft clearance) hung with 1.35 m brass lanterns on solid cedar corbels, a terraced Acropolis with mullioned blind arcades and overhanging cedar shoji stilt pavilions, cleaved columnar basalt Pharos Crag with airy curling woodblock smoke, honest PSI-gated daytime bronze heliograph and night embers, and sculpted 3D Mediterranean niwaki groves replacing the old DOM corner stickers.
- 360-degree cartographic camera and Maritime Folio HUD: zero-frame glued orbit drag, sub-pixel cursor-anchored zoom across Waterline, Passage, and Floating Atlas altitudes, a safe Waterline arch rail, wired Follow/Chase/Watch and Eight Views guide, a compact Three-Point Maritime Folio HUD with stacked Vernier/Compass/Astrolabe instruments, collision-free Atlas island cartouches, and ?coin=/?chain=/?place= deep links.
- Pull a Print and DEWS storm drama: press P or click the stamp instrument to export a 2x museum woodblock plate on deckle washi with kento registration ticks, solar-accurate light mood, honest live/stale provenance colophon, and an engraved Indigo Pharos Press Seal; DEWS storms drive wind-slanted Hiroshige woodcut rain needles, crag and reef spray bursts, directional Pharos lightning back-lighting, and windward vessel heel.
- Faster and lighter first arrival: first-frame Brotli drops from ~4.85 MB (v1.13.0) to ~2.96 MB with all seven port hero monuments loading lazily after the first fleet frame, whole-frame RTX 5070 Ti GPU frame times stay at 0.84–2.01 ms p50 day and night, and refreshed day/night arrival posters and the Open Graph card are drawn directly from this archipelago.

## v1.13.0 - 2026-11-25 - Limestone and Groves

The island's hills and groves are rebuilt to match its tower and fleet: warm Alexandrian limestone cliffs, a stepped quarry and olive terraces replace the grey rock, eighteen Mediterranean tree and vine forms stand in swaying instanced groves, and ten thousand grasses, wildflowers and coastal shrubs grow from the first frame.

Collected from `release/v1.13.0` after v1.12.0: a terrain and vegetation pass covering the island's topography, cliff geology, dedicated terrain shading, instanced Mediterranean trees, and Frame-1 instanced ground cover, compared view by view against v1.12.0 on a real GPU. Stripping the old baked foliage and hillside props from `island.glb` offsets the new vegetation, ground cover and terrain maps so first-frame compressed wire bytes stay within v1.12.0's ceiling (~4.85 MB Brotli). On High the richer terrain, groves and ground cover run at 60 fps (~2.9–3.5 ms median GPU with per-pass profiling on an RTX 5070 Ti vs ~1.7 ms profiled in v1.12.0; ~1.4–1.7 ms uninstrumented); Low switches groves to lighter distance meshes and thins ground cover (~2.5 ms profiled). An A/B test of alpha-cutout canopy fringe cards was reverted in favour of smoother opaque multi-lobe crowns. No analytical mapping changed.

- Sculpted Alexandrian limestone island: cold grey granite gives way to warm sunlit limestone across the headlands, coastal crags, stepped quarry behind the Mint, battered dry-stone terrace walls and cove headlands. Rural roads grade flush into the hillsides instead of floating above them, and building pads sit level into the slopes.
- Dedicated terrain shading: a layered terrain shader combines baked splat and topography maps with procedural limestone bedding, triplanar cliff seams, soil furrows, moisture-tinted hollows and subtle rock weathering across all four seasons, retiring the old faceted hillside patches and flat green tint.
- Eighteen instanced Mediterranean tree and vine forms: four umbrella stone pines, three Italian cypresses, three gnarled sage-green olives, six deciduous orchard and shade trees (plane, almond, fig and pomegranate) and two flush-tiling contour vineyard hedges replace the old faceted cones and balls. Each sways gently in the wind with per-tree variation, drops to sunlit bare branch skeletons in winter, and steps cleanly to lighter geometry in the distance and on Low.
- Frame-1 instanced ground cover: over ten thousand coastal grass tufts, dry-stone scree, garrigue and maquis shrubs, ferns and seasonal wildflowers settle into bare clearings, road verges and cliff ledges from the first frame, bending in travelling gusts without popping in after arrival.
- Mediterranean seasonal restraint: all four seasons keep calmer sage-green turf, warm ochre and terra-rossa ploughed fields, muted autumn foliage that never fights the chain flags, and restored summer shading inside shadowed hollows.
- Both arrival pictures, by day and by night, and the Open Graph card are drawn anew from this island.

## v1.12.0 - 2026-11-25 - Reserve Anchorage

The harbour adopts Pharos Listing Policy 2.0: tokenized reserve funds anchor separately in Reserve Anchorage off the Bonded Warehouse, core stablecoin totals stay pure, and every fund, variant, pre-launch and dead-coin record is brought up to date from pharos-watch.

Collected from `release/v1.12.0` after v1.11.0: aligns PharosVille with Pharos Listing Policy 2.0 (`TokenBrice/pharos-watch@b408daad2aa0`) via the Reserve Anchorage / Bonded Warehouse separation, proxy contract v4 (`pv4`), and rebuilt sail emblem atlas. Core stablecoin analytical mappings (beam, sea state, weather, Shoals, hulls and chain docking) are unchanged; tokenized funds are now clearly distinguished from core stablecoins instead of sailing among them.

- Reserve Anchorage off the Bonded Warehouse: tokenized funds tracked as reserve collateral (such as BUIDL, USTB, USYC and their peers) lie at anchor in twenty clear berths in the north-east bay rather than sailing chain circuits. They rest furled under un-dyed raw-linen sail covers, fly a rectangular parchment reserve ensign with ochre ledger bands and keep dark stern lanterns, since they carry no peg reading and are not graded.
- Backing lines across the harbour: select any tokenized fund to trace warm brass dashed arcs from its anchorage out to the core stablecoins it backs, or inspect a core stablecoin to jump straight to its reserve funds.
- Pure core stablecoin aggregates: total supply, chain harbours, sea state, weather, storm flags, Shoals placement, Registry grade counts and daily/weekly harbour reports count only core stablecoins. Tokenized funds report reserve AUM separately, tracked variants appear under their parent stablecoin rather than as extra hulls, review-hold entries are noted transparently in the Bonded Warehouse, and frozen or excluded listings stay off the water.
- Bonded Warehouse, Funds tab and search: click the Bonded Warehouse or Reserve Anchorage water to inspect every tracked fund by AUM and see the Policy 2.0 rule; the Ledger adds a dedicated Funds tab alongside core-only Coins; search indexes funds, the Bonded Warehouse, Reserve Anchorage and tracked variants (jumping to the parent core stablecoin).
- Listing Policy 2.0 sync and API contract v4 (`pv4`): refreshed vendored catalog, logos, sail emblem atlas, Shipyard launch book (recognising the new `launched` phase as rigged hulls), and Wreck Cove cemetery from `TokenBrice/pharos-watch`; the API proxy advances to projection epoch `pv4`, retaining `frozen`, `ratingStatus` and `notRatedReason` while serving the updated 343-id active allowlist.

## v1.11.0 - 2026-11-21 - Titans and Wakes

The fleet and its water are rebuilt: the ten largest stablecoins sail bespoke classical flagships, every hull is re-carved in oiled timber with its emblem framed in woven cloth, and the sea carries wakes behind every hull under way, mirrors the harbour through drizzle and takes the warm light of the fleet's lanterns at night.

Collected from `release/v1.11.0` after v1.10.0: a water and boats pass, landed as a fixes pull request and a full pass and compared with v1.10.0 view by view on a real GPU. The first visit downloads about 370 KB more (compressed), mostly the ten flagships and the rebuilt fleet, so the first fleet arrives about half a second later on a fast 4G connection. On High and Medium the water and the fleet cost a little more drawing time per frame; Low draws within measurement noise of before. Hull sizes still follow the supply ladder, and no analytical mapping changed.

- Ten Titans for the ten largest stablecoins, each with its own hull, rig and deck: USDT's grain colossus with a temple of Aphrodite, USDC's flagship with a gilded astrolabe rotunda, USDe's obsidian galley with a hanging garden, DAI's round ship with a stone fortress, USDS's palace barge with twin swan prows and a brazier tower, RLUSD's trireme and XAUT's bullion galley rowing with their oars, USD1's eagle-prowed liburna, USDG's twin-castled merchantman and PYUSD's sapphire packet. Their galleries and sanctuaries light up with the town's lamps.
- The flagships berth alongside the piers: USDT now ties up at the Ethereum and Tron piers rather than waiting off them, and the new Titans dock without crowding the boats around them.
- Every hull in the fleet is rebuilt with smoother lines, raised wales and shaded decks, painted in oiled cedar, oak, pine, pitch and earth pigments rather than white and pale blue; the mooring buoys are tarred casks and the dinghies classical skiffs.
- Sails frame their emblems in woven cloth: each coin's device sits a little smaller inside a margin of dyed linen with its brand ring whole, and furled sails gather into full brailed bundles instead of flat boards.
- Wakes follow every boat under way, from a skiff's thin V to a flagship's foaming bow wave. On High, hulls sit in the water with a dark waterline and a lap of ripples, and the galleys' oars raise splash rings.
- Clearer water: a more coherent swell, sunlight netting the shallows, and shallows that stay dark at night unless a lamp lights them.
- On High, the harbour mirror stays through drizzle and reaches further up the Pharos; showers, storms and stale-data fog still clear it away. At night the lanterns of ships under way and the Titans' lit galleries lie on the water in warm pools.
- In storms, spray bursts seaward from the breakwaters in time with the arriving swell, instead of blowing inland.
- Both arrival pictures, by day and by night, are drawn from this harbour.

## v1.10.0 - 2026-11-21 - Courtyard and Roofs

The Pharos and the civic quarter gain their craft: a paved courtyard with a portico, bronze braziers and sculpted figures at the foot of the tower, and tiled roofs with ridges, eaves and carved ornament across the town.

Collected from `release/v1.10.0` after v1.9.0: a buildings pass on the Pharos and the 18 civic buildings, built on v1.9.0's Pharos v2 and compared with it view by view on a real GPU. The tower's proportions, the beam, the fire and every anchor the arrival and the beam read are unchanged. Drawing cost per frame is within measurement noise on every tier. No analytical mapping changed.

- The Pharos courtyard: tone-on-tone limestone paving, an entrance portico with its steps built into the tower's front bay, an exedra, amphorae, corner urns and parapet piers, dentil courses and a fluted tholos with gilded dome ribs; the tritons, colossi and Helios are sculpted afresh.
- Four bronze braziers stand in the courtyard. They are decorative: dark by day and through the golden hour, they catch amber with the town's lamps after dusk and play no part in the Pharos fire, which still shows the Stability Index.
- Roofs across the civic quarter: rounded cover tiles in stepped courses, ridge caps, eave rafters and carved acroteria, with pilasters and window hoods on the walls; a doubled column on one harbour office is gone.
- Both arrival pictures, by day and by night, are drawn from this harbour.

## v1.9.0 - 2026-11-21 - Sea and Sky

The harbour's sea and sky are painted again: shaped clouds and far islands, water that shows its depth and lies calm by day and silver under the moon, softer light gathering in the town, and weather that grows with its strength, from a whisper of drizzle to a driving storm.

Collected from `release/v1.9.0` after v1.8.0: a visual pass over the sky, the sea, the light, the materials and the weather, carried onto v1.8.0 and compared with it view by view on a real GPU; its re-modelled Pharos courtyard, civic roofs and island were not carried over, so the buildings and the land are v1.8.0's. On High and Medium the richer light costs a little more drawing time per frame; Low draws as before. No analytical mapping changed.

- A painted sky: shaped cumulus with silver and gold linings replace the repeated cloud banks, thin cirrus catch the low sun, and a chain of distant islands stands on the horizon, melting into the sea haze, or into the murk when a storm closes in.
- Water that shows its depth: the golden-hour sea no longer bands into stripes, sheltered quays show clear jade water over their stone footings instead of a white outline, the Shoals reef shows its ledges and sandbars, and sunlight nets the shallows.
- Night on the water: the lit town lies on the basin in long, unbroken streaks of gold, and under a bright moon a rippled silver path runs down the sea toward it.
- Light that settles: on Medium and High, soft shadow gathers where walls meet the ground and roofs meet walls; the Pharos beam, its fire and the town's smoke gain depth, and the quay lamps differ a little in warmth instead of shining as one string.
- Surfaces you can feel: stone, roof tiles, cobbles, planks, sand and bronze catch the light with fine relief, hillsides no longer show their facets, sunlit leaves glow through, winter frosts the evergreens, sails glow honey-gold against a low sun and crest flags flutter.
- Weather by its strength: drizzle falls in faint, fine curtains with small rings on the water; a downpour still drives heavy sheets of rain, wide rings, surf against the moles and whitecaps across the bay.
- The Shoals and the Roads stay legible in the golden hour, when the sea is darkest, and both arrival pictures, by day and by night, are drawn from this harbour.

## v1.8.0 - 2026-11-09 - Golden Hour

The harbour holds the golden hour: richer skies and sunlit trees frame a quieter town, readings open into evidence you can inspect and carry away, shared links keep their subject, and even the smallest screen gets a finished welcome.

Collected from `release/v1.8.0` after v1.7.0: the fourth and final release of the ultimate enhancement pass (see [the archived plan](https://github.com/TokenBrice/pharosville/blob/aac118546936639606532e8edc154e09b830259b/agents/pharosville-ultimate/PLAN.md)). Promise amendments: the return digest keeps one local, forgettable reading, described as "this browser's reading" and never transmitted; the Open Graph card carries a small PharosVille wordmark; and the welcome is first-byte HTML, complete without JavaScript. The Weather legend now explains that the town and its animals take shelter in rough weather. No analytical mapping changed.

- The golden hour reaches further: at sunset and through the blue hour a soft pink belt rests above the Earth's blue-grey shadow opposite the sun, and the sea takes its colours; clear mornings gain rays beside the rising sun. On Medium and High, low sunlight glows through the edges of pines and trees.
- A sky with depth: the Milky Way turns through clear, dark nights and shooting stars fall within view, no more often than before. Storms gain darker cells and paler seams, lightning stays clear of the Pharos, and rain and snow recede into the distance.
- On High, the harbour mirrors what stands on it: hulls, sails, quay walls and the lit town lie in the calm basin as soft, wavering strokes, broken by foam and chop; rain and stale-data fog clear them away.
- The town keeps the hour with silent flights from the Tower of the Winds, and occasional seasonal visitors and small movements on the water reward a longer stay. These quiet cues carry no readings, move no camera and make no sound; reduced motion and Still world stop them, and no new cue starts during a staged moment or rough weather.
- A coin's evidence, when you ask for it: open recent depeg events, reserve composition and DEX liquidity from its panel. Estimates, source evidence and stale or unverified readings keep their qualifications beside the values, and liquidity explains why the value held in a pool is not the amount you can necessarily sell into it.
- A reading to return to: compare current readings with this browser's previous reading, kept only here, with a control to forget it. Daily and weekly harbour reports let you expand each sentence into its dated evidence, and stepping through the Stability Index shows the selected score, date and change from a compatible previous observation.
- Links keep their subject: copy a coin, chain or harbour place and open its latest readings, with Back and Forward retracing your inspections. A shared subject is named in the phone welcome and supported link previews; a missing place explains itself, and coin and chain panels link to the matching Pharos analytics directories.
- Postcards carry their reading: the saved picture records separate scene and capture times, all seven sources, Stability Index qualifications and any incomplete fleet warning. Copy its caption or select the text directly, follow its source link to the subject's current readings, and save a footer that wraps on tablets with a filename dated in UTC.
- A finished welcome from the first byte: phones, folded foldables and small windows get a chart-paper field guide, a reason the live harbour needs more room, Open Pharos analytics and Copy harbour link. Small desktop windows show a live size gauge; pages are complete without JavaScript, and link previews show the current harbour with a small PharosVille wordmark.
- A quieter harbour by ear: the stale-data foghorn sounds at about the calm harbour's own loudness, a storm and rough sea together no longer overwhelm either alone, and rain, crickets, cicadas and the fire no longer pulse quietly every few seconds.
- Less work between frames: the fleet's ride on the swell and the buoys cost less to draw, and coin logos arrive without a pause. The harbour keeps the same appearance, with the work behind its movement and arrivals spread more gently.
- Checks follow the visit: copied subject links and Back and Forward are exercised before release, optional effects require measured performance evidence, and missing evidence stays explicit. Upstream delays can be told apart from successful delivery of saved readings; the daily check can also test diagnostic storage when its production connection is configured.

## v1.7.0 - 2026-11-09 - Lamplighter

The harbour arrives without a seam and lights its own lamps: the picture settles onto the live world at your own hour, the lamplighter's round walks out from a rebuilt Pharos over a warmer island, shadows hold still, the harbour sounds calm and balanced, and lighter shading and steadier frames keep it smooth on more machines.

Collected from `release/v1.7.0` after v1.6.0: the third release of the ultimate enhancement pass (see [the archived plan](https://github.com/TokenBrice/pharosville/blob/aac118546936639606532e8edc154e09b830259b/agents/pharosville-ultimate/PLAN.md)). Promise amendments: slips may also carry a staged moment's Day book sentence for its run (never an alarm, never a camera move of their own), and very large or high-density screens draw the world at up to 4 megapixels, trading the finest native-2× sail lettering for steady frames. No analytical mapping changed; reading lights now show their state at once and go dark when their reading is stale.

- A visit opens at your own hour: at night on the night harbour, chosen before the page paints. The picture settles softly onto the live harbour around a Pharos that holds still and dissolves with soft edges, on tablets too; with reduced motion it simply crossfades. Then the town's lamps catch one by one, outward from the fire, while the Pharos and every reading's light show at once.
- At dusk the lamplighter's round is visible from about sunset into the blue hour, lamp by lamp outward from the Pharos. When the harbour stages a moment, a quiet slip shows the Day book's own sentence with a Look button, and the harbourmaster's watch also visits the Pharos, the Shoals and the storm station when their current readings call for it; on touch screens it starts from Help and controls.
- The Pharos is rebuilt as a monument: a battered square base in three storeys with dressed corner stones, an Egyptian cornice, four bronze tritons blowing their conches out to sea, a taller octagon and drum, deep-set windows that glow warmly at night, a larger gilt mirror behind the fire and Helios with a radiate crown. It now stands clear against its sky at every daytime hour.
- A warmer island: in summer it turns straw-gold with dark umbrella pines and green hollows, and greens again after the autumn rains; the grey retaining walls are warm limestone, the buildings carry soft baked shading, and the island downloads about a fifth lighter. At night the moles' lamps light their landings instead of a string of pearls, and from afar they read as warm points.
- Shadows hold still when nothing in them moves, and zooming out past the fleet's shadow distance no longer switches every boat's shadow off at once: hull and figure shadows fade into soft contact shadows on the water and at their feet.
- Calm, balanced sound: a storm sits a few steps above calm instead of drowning the harbour, rain sounds like rain on water and roofs, a near thunderclap can still arrive while distant rolls travel, and turning sound on rises gently, a lap against the quay first, then the first wave. The Pharos has a voice you can hear on laptop speakers, a soft open fifth as its beam passes over you, silent whenever the beam is held or its reading is lost. The optional music is now audible and the sea makes room for it.
- Sound you can trust: the speaker says when playback is paused or unavailable and resumes in one click, the harbour keeps sounding if the music cannot load, and on touch tablets a remembered choice starts on the first tap.
- Lighter on more machines: the low quality setting spends less on stone, water, shadows and glow (on a 2560×1600 high-density display its graphics time is about a third lower), very large or high-density screens draw the world at up to 4 megapixels while controls and picking stay sharp, and wakes and lamplight carry through quality changes.
- Steadier frames: the first fleet has priority at arrival while chart names, coin marks and Wreck Cove are prepared in small background steps; ship routes are prepared off the main thread; and fleet updates, scenery and board changes arrive in smaller steps instead of one long pause.
- Ships keep their distance: they use their visible size when finding room at piers and overflow moorings, a ship whose route is blocked waits in clear water, reduced-motion updates settle new states at once, and a returning tab ages its readings first, then reconciles ships and wakes under a short fade.
- The chart instrument, refined: arrows and signs print in the harbour's own Garamond, panels show each source note once, the Shoals is named once on the water, the chain colours stay below the fire at night, timestamps no longer break across lines, the sound menu hangs clear of the lantern, and tablets arrive with a single wordmark.

## v1.6.0 - 2026-11-09 - Clear Air

The harbour comes into focus: the Pharos leads the day and owns the night, the water follows the hour, coins are printed on cloth, and the chart chrome becomes one calm instrument you can read, steer and learn at your own pace.

Collected from `release/v1.6.0` after v1.5.0: the second release of the ultimate enhancement pass (see [the archived plan](https://github.com/TokenBrice/pharosville/blob/aac118546936639606532e8edc154e09b830259b/agents/pharosville-ultimate/PLAN.md)). Promise amendments: coin marks are printed on cloth (v1.4.1 kept full-contrast marks at every range), the overlay turns to a dark night bridge after dusk, and the Ledger's Pre-launch tab is now Admission. No analytical mapping changed.

- The Pharos leads the day: a bluer sky, a cleaner sea haze and a whiter limewash keep the tower the brightest thing against its sky, and the overview keeps the Pharos and the docked rows in focus.
- The night belongs to the fire. After dusk the charts turn to a dark night bridge (a slow fade, or a cut when motion is reduced) and back to paper at dawn, so the Pharos's fire, not the chrome, is the brightest thing on a night screen.
- Water that follows the hour: the basin deepens and cools at dawn, in the golden hour and at dusk; wakes are feathered crests instead of dotted routes; glints no longer crawl; and the shore's swell, swash, reef surf and wet stone ride the same swell as the boats.
- Coins are printed on cloth: each mark is painted on the sails in the harbour's pigments, and far ones soften into the coin's colours so the Roads read as a fleet at anchor rather than a field of pins. Hover, select or search a boat to see her mark in full. Flags fly at the town's scale, rigging and mooring lines are fine steady threads, and buoys weather and drop out of sight far away.
- The far shore lives only in the painted sky: zooming out, panning north or holding a tablet upright no longer puts a wall across the horizon, and portrait and squarer screens frame the whole island. Stale-data fog reads at night too, as one neutral sea smoke, and still appears only for stale data.
- One chart instrument: one Garamond in eight sizes, a spacing scale, every colour a token and explanations set upright. The corner shows its state word whenever a reading isn't live, with a mark whose shape (a dot, a ring with a bar, an empty ring) carries the state, never colour alone.
- Help and controls: every action (search, ledger, home, watch, postcard, view controls, Still world and optional character shortcuts) lives in one sheet with touch access, and "How to read the harbour" is a five-stop guide that never starts by itself.
- Readings with dates: the Stability Index and flow charts plot real dated observations with honest gaps, a values table and Previous/Next, and comparisons across methodology versions are withheld. The Shipyard explains admission to tracking, and the Day book and the Watch describe only what was observed.
- The ledger as a research desk: read a record without moving the view, locate its ship when you choose and return to the same filtered row; panels put current facts and caveats first; and the harbourmaster's watch is visitor-paced with Previous, Next, Inspect and Stop watch.
- Steadier steering: zoom stays anchored under the pointer, cancelled gestures stop cleanly, the visible ship wins a tap (with a short list when targets overlap), Still world stops decoration while readings keep updating, search can always be cancelled, and every overlay state is checked with axe and the keyboard.
- Under the hood: checked shader patches, owned shader modules, a real-GPU compile check of every harbour program and a typed service map, the groundwork for the releases that follow.

## v1.5.1 - 2026-11-08 - Sails by Night

Selected ships keep their sails at night.

Collected from `release/v1.5.1` after v1.5.0: a fix-forward patch for a defect reported in production. No data mapping changed.

- A ship you hover or select after dark no longer turns her sails solid black. The warm daytime sheen that marks her now fades out as the lamps come up instead of turning into negative light; by day she looks exactly as before.

## v1.5.0 - 2026-11-08 - True Bearing

The harbour says exactly what it knows: every reading names its source and how current it is, a rising storm no longer looks like stale fog, and the world explains and recovers from interruptions instead of stalling.

Collected from `release/v1.5.0` after v1.4.1: the first release of the ultimate enhancement pass (see [the archived plan](https://github.com/TokenBrice/pharosville/blob/aac118546936639606532e8edc154e09b830259b/agents/pharosville-ultimate/PLAN.md)). No analytical mapping changed; where a reading's wording or sound source changed, it is listed below.

- Every reading says how current it is. Panels, hover tags and the ledger state each source on its own line (current with its update time, stale with when it was last observed, or unavailable), the corner keeps a short status word, and a missing reading is never described as clear water or a calm sky. Fog over the harbour now appears only when the fleet's own data is stale and dated.
- Details that had gone missing are back: the Pharos panel says when the Stability Index was computed without stress or depeg inputs (and the horn shutter narrows the beam), the tide gauge shows its 24-hour and 30-day changes again, and a change of methodology is no longer reported as a market event.
- Flows stay honest: a withheld net amount stays unknown instead of reading $0, partial valuations are labelled as lower bounds, incomplete histories say so, and the Customs chart labels net minted and net burned.
- The storm station is explained as it is drawn: its cones, drums and pennant follow the supply-weighted stress band, with the number of Alert-or-worse coins shown separately. Chain percentages name what they are a share of, unallocated supply is disclosed, and Not rated coins are counted in the Registry.
- A rising storm front no longer turns the harbour cream-white: fronts darken the water as weather should, by day and under the moon, and stale-data fog stays unmistakable. Coin marks that printed as noise (USDe's flag among them) are clean again, and the heat shimmer over the beacon now shows up close instead of across the far view.
- Sound follows the picture: the surf you hear follows the same sea state as the water, wind and rain still follow early-warning stress, and the Mint falls silent when its activity reading is banked. "How to read the sounds" in the sound menu and a "By ear" section in the ledger explain each cue.
- Ships keep their story through updates: tows, drifting boats and launches survive new readings, rerouted ships keep their way on, canvas and flags share one breeze, and the fleet planner recovers on its own if it stalls, with a retry if it cannot.
- Steadier on every machine: graphics quality steps down sooner when drawing struggles and returns gradually, quality changes prepare the whole harbour before switching, the dawn and dusk colour grade is prepared in small slices instead of one long pause, and low detail stops drawing unused sea shadows.
- Failures explain themselves: a failed scenery download, a graphics interruption, an unsupported device or a shader that cannot be prepared now shows a clear message with a retry instead of an endless poster, and a details panel that fails to open no longer takes the controls with it.
- Housekeeping: the dormant usage-analytics code is gone, error reports are smaller and carry no free text, the security policy is stricter, and the welcome links use the index's name, the Pharos Stability Index.

## v1.4.1 - 2026-10-25 - Flying Colours

Every boat shows her coin again, at every distance.

Collected from `release/v1.4.1` after v1.4.0 (the fleet legibility fix). No data mapping changed.

- Ships on the Shoals keep their own colours: the emblem burgee (a flagship's house flag) still flies at the masthead, with the red-and-white chequered distress flag hoisted above it instead of in its place.
- Far ships are recognisable again. The coin's roundel stays printed on the sail at every range instead of melting into the dye, far sails keep their brand hue, and the smallest, most distant hulls now carry the roundel on their sails too.

## v1.4.0 - 2026-10-25 - Living Harbour

The harbour comes alive: the fleet rides at anchor instead of scattering like confetti, one wind moves sea, sails, trees and sky, the Pharos's light falls on the world it watches, weather rolls in from the horizon, the hinterland is farmed and inhabited, and the data's real moments are staged, sparingly, and written down.

Collected from `feat/prettier` after v1.3.0 (the 2026-10-24 sweep; see [the archived plan](https://github.com/TokenBrice/pharosville/blob/aac118546936639606532e8edc154e09b830259b/agents/claudeville-prettier/PLAN.md)). No existing data mapping changed; every new cue below names its source and has the same words in a panel or tag.

- The fleet rides at anchor. Far hulls fly smaller burgees, their emblems melt into the sail's dye and their hulls gain a pale sheer and a bright waterline; sails are dyed in earth pigments (every coin keeps its hue); ships sit in the water with a dark waterline, a wet band and a glassy slick downwind. The ship you hover, select or search keeps full colour.
- Water with depth and light. A dredged channel, sandy shallows and sea-grass on the bed; clouds drift across the harbour's mirror; swell lines arrive and break, quays carry a wet run-up line; the sea receives the sun's shadow, so at dawn and in the golden hour the Pharos lays a long blue finger across the bay. Far ships and shores settle into the day's haze (decorative distance, never the stale-data fog). Summer nights: wakes glow faintly.
- The golden hour follows your real sunset and lasts longer; sails glow like paper lanterns against a low sun, gilt and bronze catch the light, and dusk splits into warm walls and cool shade.
- The Pharos's light falls on the world. The beam's sweep lights the ships, walls and hills it reaches (as far as the score allows); by day the bronze mirror throws a soft coin of sunlight across the water; at night the fire lights its own tower and the bronze tritons flare as the beam passes. With no stability reading the fire is banked, with a keeper's vigil lamp. When the index was computed without early-warning data, a horn shutter narrows the beam and the Pharos panel says so. At dusk the lamps light in a slow wave outward from the Pharos.
- One wind. Cat's-paws run across the water and lean the ships they pass; ships work the wind (slowest close to it, heeling most on a beam reach), sails belly and shiver through a tack, galleys row out of the harbour, hulls steer round each other, the anchorage wheels as the wind veers, clouds drift with the wind, and trees, vines and laundry stir in it. Only the wind's strength is data (the weather).
- Weather you can see coming. A rising stress reading rolls in from the upwind horizon as a storm front with a shelf cloud and rain over the sea first; easing opens a clearing line; storms are sculpted slate, never the warm white of stale fog; sunbreaks and passing squalls; lightning lights the side of the town that faces it. The Storm-signal panel says "Rising toward …" / "Easing toward …", and records every recovery in words, by day (rainbow) or by night (moonbow).
- A real night sky. The moon shows tonight's phase; stars have magnitudes and colours; a faint Milky Way on clear dark nights; meteor showers on their real dates; seasonal cloud shapes; dew and rime on cold dawns.
- Data moments, staged and recorded. A Day book in the Harbourmaster panel lists what changed since you arrived. Real changes are staged at most once every three minutes: a dead coin's canvas is struck and a harbour tug tows her to Wreck Cove; a depegging ship drifts to the Shoals with her sail flogging and the reef beacon flares; a recovering one sheets home; a new coin slides stern-first down the ways dressed overall; a flagship coming home breaks out her house flag.
- New signals (exact source in each panel): the five worst early-warning coins (DEWS Alert or worse) fly the storm station's shape at their own masthead — early warning, not a depeg; a chain whose supply grew 8 % or more over 30 days has building works at its harbour office, one that shrank 8 % or more has its awnings rolled up; a coin new to the register this week sails dressed overall. Every ship's bronze stern lantern is lit exactly when she has a peg reading.
- The tide gauge speaks: hover it for the week's change in all stablecoin supply, click it for the 24 h, 7 d and 30 d figures.
- A farmed, inhabited hinterland. Olive terraces, a vineyard and a threshing floor on the west lobe; scrub where the land would grow it; a small hill sanctuary; moles with paving bands, amphorae and an exedra; laundry on the roofs; fields that turn with the farm year; hearth lights at night. Anglers at dawn, vendors at the market, couples on the moles at dusk, a watchman and the keeper's lantern on the causeway at night; goats, cats, swallows, fireflies, a hay cart, and dolphins in calm weather. Storms thin life out; none of it carries data.
- Moves and moments. Camera moves glide; the first view drifts in as the Pharos is kindled to its live reading; the wheel zooms where you point; new keys: arrows, + / −, [ ] to step through ships, F to follow, W for the harbourmaster's watch, P for a dated postcard of the harbour with the stability index; a selected ship's day's rounds are pencilled on the water; ships' lanterns and buildings answer the pointer; panels unroll like chart paper.
- Sound (still opt-in): one click turns it on; a caret offers optional music (lyre and aulos in the old modes, mostly silence). The Shipyard and the Burn's furnace are heard, the beam breathes as it passes, a dawn chorus and an hour bell keep time, thunder rolls before a front, gusts follow the wind on the water, a bell marks a launch or a death, a far conch a flagship coming home. The sound bank uses less than half the memory.

## v1.3.0 - 2026-10-19 - Fair Wind

The same harbour arrives with less to download, keeps its work off the sailing frame, and welcomes smaller screens without loading the world.

Collected from `perf/need-for-speed` after v1.2.1 (`main..HEAD` and the integrated phase-3 work; see [the archived implementation record](https://github.com/TokenBrice/pharosville/blob/aac118546936639606532e8edc154e09b830259b/agents/2026-10-19-need-for-speed/impl/STATUS.md)).

- Faster arrival: lossless asset packs use Brotli compression, unchanged files stay cached at immutable content-hashed addresses, and the live feeds send only the fields the harbour and its records need. The scenery and the readings keep their detail.
- Steadier frames: quality and weather changes prepare shaders ahead of taking over instead of doing all that work in one sailing frame. A depth prepass makes the island and civic quarter cheaper to shade, and the sky and ocean skip redundant work. Browsers without parallel shader compilation, or a preparation that stalls, can still pause on shader work; scenery is never discarded to hide the delay.
- A lighter welcome on small screens: the guide and links work without downloading React, the world or its live feeds. Resizing back into the harbour restores the arrival poster.
- Smoother refreshes: route planning stays in its worker, existing ships keep their identity when fresh data arrives, and a fleet is shown only after its complete pose has reached the screen. A planning failure says the fleet is unavailable rather than inventing one.
- An approved arrival trial lets the world appear without boats when fresh data is slow; once ready, the boats arrive together; only if some hulls cannot be shown for more than three seconds does the harbour open with an honest note saying so. Fog still means stale data, not waiting.
- A second approved trial loads people, gulls and sea labels slightly later. Panels, search and the ledger are warmed after the harbour appears so they need not weigh down arrival.
- Measured on the development machine against v1.2.1 (shared machine, 3–5 runs each): on a fast 4G connection the first frame with boats arrives in 4.9 s instead of 6.0 s, and in 6.5 s instead of 9.4 s on a four-times-slower CPU; on a weak integrated GPU each frame costs 15–20% less GPU time (53 → 45 ms at noon, 66 → 53 ms at night) with 69 resident shader programs instead of 98, and a quality change compiles no new shaders (longest pause 2.9 s → 1.5 s).

## v1.2.1 - 2026-10-19 - Canvas Up

Two fixes: the detail panel's close button works again, and ships keep their sails set everywhere except at a berth.

Collected from `main` after v1.2.0.

- The X on the detail panel closes it again; the panel's header had been sitting over the button and catching the click.
- Sails are furled only when a ship is docked at a berth or pontoon. Ships at a mooring buoy, rafted up in open water or holding at sea now lie with their canvas set, and keep it set on the way to and from those spots; the Shoals' flogging sails are unchanged.

## v1.2.0 - 2026-10-15 - Terracotta and Bronze

The town around the Pharos now belongs to the Pharos's own age: a painted Mediterranean harbour of stoas, temple fronts, clay-tiled houses, umbrella pines and an ancient fleet, with every building and ship meaning exactly what it did before.

Collected from `restyle/classical` after v1.1.0 (P0-P8; see [the archived project](https://github.com/TokenBrice/pharosville/tree/aac118546936639606532e8edc154e09b830259b/agents/2026-10-15-classical-town)).

- The civic quarter is Ptolemaic Alexandria: an Ionic Customs House with its Tower of the Winds, the Registry behind a temple front, the Ethereum office as a painted stoa, and the Mint of Moneta with a gilt acroterion and bronze-capped flues instead of factory stacks. The Burn is a fire altar, the Chart Room an exedra, the storm-signal station flies wicker cones, the Harbourmaster keeps a loggia and the Keeper's Log a tholos; the seven chain offices are classical, still flagged in their chain's colours and crests.
- The town is a Mediterranean harbour town: courtyard and terrace houses in limewash and ochre with painted bands, shutters, outside stairs, pergolas and roof terraces under clay tiles, lit windows as plain warm openings at night, horrea on the quays, fire-bowl beacons on the pier heads, a Cycladic windmill, and terraced gardens where a stone wall stood behind the Storm Station.
- Umbrella pines, cypresses, olives, figs, pomegranates, planes and almonds replace the spruce and birch, with lavender, rosemary and oleander on the slopes. The evergreens keep their colour through the year while the rest still blossom, turn and go bare, and winter snow still settles on roofs and crowns.
- The Shipyard builds under tiled ship sheds with timber treadwheel cranes, and every pre-launch coin's hull stage stands on the new ancient hull.
- The fleet is ancient: square-rigged coasters, corbitae and merchantmen for the dollar coins, Greek traders for the euro, biremes and triremes for gold, hippos boats for other currencies and sprit boats for the rest, with Syracusia-class grain ships for the titans and amphora wrecks in Wreck Cove. Logos stay legible on the larger square sails, a docked ship's brailed sail carries its roundel, and the panel names each ship's type.
- The opt-in ambience adds cicadas on summer afternoons, thinning the birdsong while they sing; sound stays off by default.
- The first-paint poster, the social card and the README screenshot show the new harbour. No data mapping changed: hull family still follows the peg currency, size the supply class, and every landmark reads the same signal.

## v1.1.0 - 2026-10-15 - Seasons and Storms

The harbour now lives through the year and through the market's weather: seasons follow your calendar, storms follow the stress signals, twice as many boats are out sailing, Wreck Cove tells each dead coin's story, and the world loads faster and runs on unfolded foldables and tablets.

Collected from `reboot/harbour` after v1.0.0 (P9-P10, the need-for-speed pass and device support; see [the archived project](https://github.com/TokenBrice/pharosville/tree/aac118546936639606532e8edc154e09b830259b/agents/2026-10-13-pharosville-reboot)).

- Seasons follow the visitor's calendar and hemisphere and are decorative: spring blossom and fresh greens, deep summer, amber and red autumn with falling leaves, and winter snow on roofs and land with bare trees and icicles, under a seasonal sun path.
- Storminess is data: the early-warning stress band sets the cloud deck, wind, rain or snow, lightning, wet ground and sea spray, from fair skies when calm to a full storm at Danger, and a rainbow marks a recovery from an alert. Fog still means stale data only. The opt-in ambience gains rain, thunder, gusts, the hush of snow and seasonal birdsong.
- About twice as many boats are under way, around 31% of the fleet: single-chain boats take declared-decorative outings past the Pharos and along the outer coast, and multi-chain boats sail scenic legs, while time at each chain stays proportional to supply.
- Docked boats stay recognisable: every boat at rest flies a brand-coloured burgee with its logo, titans fly great house flags, furled covers carry the logo, and sails are dyed in each coin's colour with a larger logo.
- Wreck Cove tells stories: each wreck's form follows its cause of death, hovering an epitaph shows the coin, clicking opens its obituary with a link to pharos.watch, and the cove panel lists every dead coin.
- Unfolded foldables and tablets now get the live harbour: the size gate is a single rule (shortest side at least 600 CSS px, longest at least 720), with touch pan, pinch zoom, tap and long-press, framing fitted to squarer screens and a bottom-sheet panel. Phones still get the welcome page and request no world data.
- Faster: the cold first frame on a fast 4G connection dropped by about a quarter, the main script is 30% smaller, frames are cheaper on integrated GPUs, and the pre-launch book, logos, brand colours and dead coins now sync from pharos-watch through one command and a weekly pull request.

## v1.0.0 - 2026-10-14 - The Harbour

PharosVille is reborn as a lantern-lit harbour island where every stablecoin is a boat: the Pharos of Alexandria keeps the market's watch, the sea and sky carry the readings, and the whole world is legible at a glance.

Collected from the `reboot/harbour` branch (P1-P9, see [the archived plan](https://github.com/TokenBrice/pharosville/blob/aac118546936639606532e8edc154e09b830259b/agents/2026-10-13-pharosville-reboot/PLAN.md)) after v0.20.1, including the per-chain null-holdings fix from #71. Replaces the Garden Observatory world, which never shipped.

- A new world on one three.js WebGL2 engine: a bounded harbour island in a crafted-miniature style, authored as reproducible Blender kits, seen from a 3/4 view with pan and zoom, with a poster first paint that crossfades to the live harbour. Windows too small to chart keep the welcome page and request no world data or runtime.
- Every stablecoin is a boat. Each sails a circuit between its chains' harbours and docks longest where it holds the most supply; 15-17% of the fleet is under way at any moment, with real dockings, mooring lines and wakes. Boats show their coin's real logo on brand-coloured sails, and USDT, USDC, USDe and USDS sail their own Titan-class ships.
- The Pharos of Alexandria crowns the harbour mouth: its beacon fire and bronze mirror throw the beam whose rhythm, reach and colour are the Stability Index, and an unlit lantern means no reading. Off-peg coins anchor on the Shoals, the sea state and weather follow peg and stress signals, and fog with an amber dot marks stale data.
- Places tell the data's story: chain harbours flagged with their crests (Tron in its own outer harbour), the Mint and the Burn whose fires follow mint and burn volume, a Shipyard building all 43 pre-launch coins at their launch stage, the storm-signal station, and Wreck Cove's named memorial for the dead coins. Sea zones are lettered on the water like a chart.
- Text appears only on demand: hover tags, a slim chart-paper side panel, `/` search over every coin, chain and landmark, and an `L` ledger with sortable Coins, Chains, Wrecks and Pre-launch tables for keyboard and screen-reader visitors.
- Day and night follow the visitor's clock, with lit windows, riding lights and the beacon after dusk; reduced motion stills the world, and the sea, wind, gulls and rigging ambience stays opt-in and off by default.
- Fixed the fleet disappearing behind "Stablecoins unavailable" when `/api/stablecoins` reports a per-chain holding with `chainCirculating.<chain>.current: null`; an unknown holding is accepted and the chain stays off the ship's route exactly as a zero holding does.

## v0.20.1 - 2026-10-03 - Steady Lamp

The harbour light now settles when a feed keeps failing, so the lamp agrees with the record instead of staying steady through an outage.

Collected from commit `78f5255` after v0.20.0.

- The lamp follows the feeds again. The harbour light waits for a second observation before it dims, so one failed poll cannot make it flicker. That second observation was counted only when the world changed, and a feed that failed the same way twice left the world unchanged, so the light could stay steady through an outage while the record already said held. Every poll result and every tick of the page's observation clock now counts, so a repeated failure settles the light within one more observation.
- Nothing else changes. A single failure that recovers on the next poll still leaves the light alone, the record and ledger still report each source the moment it changes, and a regression test confirms that two identical failed polls settle the light without rebuilding the scene.

## v0.20.0 - 2026-10-03 - Clear Record

The harbour says exactly what it knows: every source carries its own state, the record and ledger state each coin's own readings, issuance is drawn only where it is real, and the seat you look from is better made.

Collected from commits `d9b80b5` through `950e885` after v0.19.2.

- The seat is better made. The near pines now read as flat, irregular cloud pads rather than domes, and the moss bank settles into a few broad olive-and-earth planes, darkest at the front edge, instead of a bright lawn. At night the bank and the deck edge stay just readable against the water, while the land stays darker than the sky and the beacon stays brightest.
- Every source speaks for itself. Each of the seven feeds now has its own state (current, held, missing or qualified, with coverage and as-of time) in the lamp, the caption and the ledger, so one stale feed can no longer hide behind a "current" summary. A ship's record uses its own row's observation time; a DEWS reading that is missing or unknown is shown as unavailable rather than calm, and an old reading is held and labelled rather than re-certified.
- The record states the coin, not the berth. The selected record gives the coin's own DEWS score exactly and drops the old berth-edge claim. Facts that used to vanish between the world and the card — evidence status, the squad override with the coin's own distress, route source, peg deviation, harbour concentration and health, the lighthouse's market stability and sky — now reach the record in bounded rows, with the same words in the ledger.
- Issuance is drawn only where it is real. Each ship's mint and redeem reading is now categorical (minting, redeeming, balanced, inactive, partial or unavailable) with gross and net, counts, window and coverage. Balanced activity loads one lighter and unloads another; the day's largest event is a single static lift with its exact amount and time in the record. Pace follows the 24h flow intensity only when the window is current and complete, and otherwise stays neutral and says "Unmeasured". Hull height now carries the peg alone. Moving cargo work is reserved for material activity under a declared policy (at least $1M gross and 1% of the coin's own supply or 0.1% of the covered fleet's gross), with only the top three working at overview; smaller activity keeps a still pose and its exact record.
- Quays and the log stay honest. Each harbour's share of the day's issuance is allocated over the whole reported scope, so hiding one harbour no longer inflates the others, and flow that lands on unrendered harbours, outside the reported scope or on coins with no chain presence is disclosed with its reason. The harbour log narrates only accepted market readings: a change in data quality or methodology is silent, and a coin that moves Calm → Watch → Calm → Watch gets three distinct entries.
- Faster and steadier. Live fleets plan in under two seconds instead of about thirteen, with byte-identical routes. The tower's static reflection now refreshes when the view, the size, the scene or the light actually changes. Ritual companions leave with the event that brought them, overview badges stay finite while a ship arrives, and a stricter minifier keeps the bundle inside its budget.

## v0.19.2 - 2026-10-03 - Harbors Return

The harbours and the day's issuance are back: the world accepts the live feeds' newly empty history windows instead of discarding both feeds.

Collected from commit `eb82a17` after v0.19.1.

- Every harbour renders again. The live chains feed now reports no 7- or 30-day history for its newest chains, and the mint/burn feed no longer sends a per-coin flow intensity and leaves the long windows empty for young coins. The world's safety check read those empty values as broken data and discarded both feeds, so no harbour was drawn, no ship had a dock to visit and the fleet's 24h issuance disappeared. Empty history windows and a missing intensity are now accepted as "not reported"; any value that is present must still be a real number.
- Nothing is invented. A harbour without a weekly figure shows none, and a coin without an intensity keeps the neutral pace, labelled as unavailable. A regression test covers the live shapes and confirms that infinite or non-numeric values are still refused.

## v0.19.1 - 2026-10-03 - Harbor Holds

The harbour opens again on today's data: one ship that could not plan an optional patrol leg no longer takes the whole world down with it.

Collected from commit `f484902` after v0.19.0.

- The world renders again. Today's live data put TrueUSD's risk berth exactly on one of its own open-water patrol marks, so the motion planner tried to sail a patrol leg of zero length, refused it as too short for the harbour's pace, and that refusal stopped the whole fleet from being planned — every visitor saw "The harbor did not render." An open-water patrol leg is optional: a mark that sits on the ship's own berth, or that no leg at the harbour's pace can reach, is now skipped, and a ship with no reachable mark rests at its berth.
- Nothing else moves. Dock voyages keep their strict pace contract, and every route that already planned is unchanged. A regression test builds a fleet whose patrol mark coincides with its berth and checks that planning completes without any leg breaking the pace contract.

## v0.19.0 - 2026-09-27 - Hour Print

PharosVille becomes an hour-print: one fixed view of the harbour, printed in the true light of every hour, with a small score of rare events and chrome that reads as paper and ink.

Collected from commits `5309629` through `8370409` after v0.18.0 (merged with v0.17.1 and v0.18.0).

- You sit in one place. The resting view is an authored seat on the south shore — a shaded moss bank, the edge of an engawa, a pine seen from below and a stone lantern — looking across an empty mirror inlet at the Pharos, right of centre on a new crag headland. Left alone, the harbour holds this view; nothing tours on its own.
- The sky keeps real time. One air carries distance from the near water back through five painted ridges. The sun and the moon follow a solar and lunar clock for your date and hemisphere, so December darkens before five and the full moon rises when it really does. Clouds are painted onto the sky from market stability — a clear sky at BEDROCK, a high veil, a broken deck, overcast in a meltdown — and the caption and ledger say the same word.
- Light prints rather than glows. Side light from the seat's right models the tower; shade takes a cool ink; a fine keyline finds edges against the sky at every hour; nothing glows by day. The lantern is the one fire and its beam breathes. Night is deep indigo, with the tower and ridges drawn in ink.
- The sea carries the sky and the risk. The water holds the hour's sky and breaks the tower's reflection into vertical strokes. Risk reads as the state of the surface — engraved lines on rough water, glass on calm and ledger water. Hulls leave real wakes and slicks, and a moon road runs toward you at night. A tidal flat bares or floods with the week's stablecoin supply, and a wrack line marks where the water stood at your last visit.
- The fleet is crafted. Square sails hang on braced yards with belly and a curved foot, dyed from one colour book and lit from behind like shoji. Bezaisen hulls run long and low under paper stern lanterns. Anchored boats ride bow to the wind, nod to the swell and heel in the gusts; sailing boats trim to the wind they feel. The far fleet recedes into ink. Station towers gave way to one low harbour vernacular with chain nobori, and both torii are gone.
- The garden is a garden. Cloud-pruned pines stand in odd groups beside clipped karikomi waves and a raked court with set stones, and a calendar of the seventy-two kō turns each maple on its own schedule for your hemisphere. The 88 stablecoins that died rest as unmarked stones in a raked garden on the Wreck Shoal shore, grouped by how they fell, and a lantern is lit there on their anniversaries.
- The day has a score. At most six events an hour, each followed by a long quiet. A grey heron arrives and leaves; gulls fly and settle on the crag; at blue hour the keeper walks the island path and lights the lamps — embers up the stair, the lantern, then the stations outward, the engawa lantern last. One significant arrival crosses the mirror inlet with the only nameplate. Rarer still: geese at first light in their season, rings where a fish rose, the maple letting go of its leaves in one afternoon gust, a meteor on a dark-moon night.
- The chrome is paper and ink. The page opens on the hour's own sky before any code loads. The caption is one sentence in three voices; the record card is washi by day and indigo at night and readable at every hour. Ship names are ink labels on a hairline, and the controls are one italic word, *explore*, with drawers on the same paper. Stay holds the view full-screen and keeps the screen awake; Wander (W) visits six postcards from inside the world; the lighthouse card unrolls the long record of the stability index; risk changes arrive one line at a time instead of in a panel.
- Sound, if you want it. An opt-in procedural sea bound to the harbour's clocks, with far bell buoys and a separate music switch. Nothing plays until you switch it on.

## v0.18.0 - 2026-09-22 - Safety Grades

The harbour reads the upstream Safety Score directly: every hull's grade comes from the free `/api/safety-grades` feed, and the cues that depended on the retired report-card inputs are gone rather than faked.

Collected from commit `2e1e028` after v0.17.1.

- Safety grades come from the live feed again. Upstream retired `/api/report-cards` on 2026-09-05, so the canary had failed every half hour since and the world had been opening without any safety reading. The proxy, client contract, smoke matrix and world model now read `/api/safety-grades` — one overall grade and score per asset — so the Safety grade fact, its accessibility-ledger clause, the D/F watch overlay and the grade-driven beam stiffness are live once more.
- Cues without a source are removed, not imitated. The Bluechip audit shield, the per-dimension rationale rows, the seaworthiness fittings (swung lifeboats, sealed chests, the customs brand) and dependency-formation placement all read fields the new feed does not carry. Each is deleted from the world model, the renderer, the detail panel, the ledger and the visual-cue registry, so no cue claims evidence the data no longer provides.

## v0.17.1 - 2026-09-10 - Dyed Cloth

The fleet flies its own colours and the far water has a surface: sails are dyed in the issuer's hue instead of a grey wash of it, and every risk body reads as water rather than a colour plate.

Collected from commit `2861d17` after v0.17.0.

- Sails wear the coin's colour. The cloth dye was mixed in linear light, which drained the colour out of every dark brand — half the fleet flew grey-blue and thirty more issuers were forced under black canvas. The dye is now judged perceptually: the brand's hue is kept exactly, its lightness is settled into a cloth range, its chroma is kept under the palette's ceiling, and a genuinely grey brand reads as undyed canvas. Circle is blue, Tether green, PayPal cobalt, Sky and Dai amber; only the five named pale issuers still fly dark cloth. The far third of the fleet keeps half again as much colour under the haze.
- The water has a surface everywhere. Calm and ledger bodies had their ripple flattened to a mirror of one sky tone, and the far bands lost their normal past a few hundred units, so whole risk waters rendered as flat fills with hard seams between them. Glassy water keeps a fine ripple, the far field keeps half its detail, the reflected sky grades from horizon to zenith with the viewing angle, and each named body carries a slow, mean-preserving value and depth variation so its risk colour reads as a volume of water. The harbour basin under the Pharos stays a still mirror.

## v0.17.0 - 2026-09-08 - Reborn

A stablecoin harbour you watch like a garden: the viewer stands on the near shore, the day has five lights, the fleet reads as boats, and the harbour keeps its own slow time.

Collected from commits `6c18ff4` through `62cc640` after v0.16.0.

- The viewer stands on the garden shore. The locked overhead view is replaced by a low perspective camera on the near shore: the Pharos rises on its headland across an empty inlet, its reflection broken in the water, pines lean over the frame's edge, borrowed headlands sit in the haze, and the fleet recedes into silhouette at believable scale. Every hull is still on screen; distance, not deletion, orders them.
- The day has five lights. Dawn, day, golden hour, blue hour and night are five authored lighting rigs that crossfade on the wall clock: neutral whites and blue-green water at noon, an amber horizon under a violet zenith at golden hour, indigo at blue hour, and a real night — dark as negative space, the beacon the one light, lit windows and lanterns as embers on the water, a moon road, stars.
- The beacon sweeps. A narrow bright core inside the soft cone flashes when it turns toward you; its road travels across the water; only the beacon, lantern cores and lit windows bloom.
- The water is a body, not a plate. Depth, darkening, seabed, lap foam and the wet band all follow the true shoreline; calm and ledger water read as glass; ember reflections are wind-bent broken strokes.
- The fleet reads as boats. Each coin's mark is printed into dyed cloth as a mon rather than a plate; hull families are spaced by value, not hue; hulls wear a wet collar and a varnished rail; sails glow from behind at dawn and golden hour; the cargo lighter is properly rigged; far hulls simplify so the near ones can carry rigging.
- The garden is a garden. Black pine, maple, cherry, bamboo and clipped karikomi replace the shrub domes; every station has a quay apron, piles, barrels and a lantern post; reed banks gather on the calm shores; vegetation goes to silhouette after dark.
- The harbour keeps its own time. A director admits at most one foreground beat at a time with six to twelve minutes of quiet between them: an arrival ceremony for the most significant arrival, the evening keeper walking the rim path lighting the fixtures while fireflies rise, a heron at dusk, gull pairs on slow loops, koi crossing the pond. One wind moves sails, flags, foliage, smoke and water; an eight-to-twelve-minute tide swings every moored hull; ships at open rest head into the wind.
- Data arrives instead of blinking. Market stability sets the sky's clarity with slow hysteresis and freezes when its feed is stale; a stale feed arrives as a bounded fog bank over its own water with a caption naming the feed and its last good time; the sea-sign boards hide at rest and rise when a water body is inspected.
- The chrome steps back. The default frame is the world, one sentence — "12:25 — a quiet noon · readings current" — and one quiet affordance; controls reveal on approach, focus or `/`; the detail panel is a woodblock record card; the attract mode holds six named postcards for minutes at a time; the gate and loading screens show a real still of the garden.

## v0.16.0 - 2026-09-07 - Air and Lantern

The harbour gains air, light and planting: distance reads as distance, every window wakes after sunset, the fleet rides the swell, and the garden is finally planted.

Collected from commits `52c7e12` through `d9c4782` after v0.15.0.

- Ships stopped wearing signs. A coin's mark is now printed into its sail cloth instead of pasted on as its own logo badge, so the same mark at the same size reads as canvas taking the light rather than a sticker; and the cloth is pulled toward its own brightness so a fleet of a hundred and eighty-five brands settles into one palette without any ship losing its colour or going darker.
- The whole fleet is mirrored in the water. Every hull lays a reflection, not just the twenty-nine largest.
- Distance reads as distance. Haze now builds across the harbour so the far shore and the far fleet sit back behind the near water, and the sea recedes harder than the Pharos does, which keeps the monument crisp against a softening background.
- The harbour lights up after sunset. Station windows, the lit quay edges, the tower's window rows, the keeper's gatehouse and the island's stone path lanterns all wake with the sky and bank down again at noon, each on its own curve so nothing competes with the beacon.
- The fleet rides the water instead of sitting on it. Hulls roll and pitch with the swell, not just rise and fall; the calm anchorage drifts instead of standing still; moored boats work against their lines at a pace you can see; and the wind gust that crosses the harbour every half minute is now visible on the boats it passes.
- A new kind of boat. The light two-masted courier — a needle hull under opposed triangular sails, the only bowsprit in the harbour — now carries the chartered issuers, so the most common hull drops from two ships in five to one in four and the anchorages read as a mixed fleet.
- The garden is planted. Shrub understory across the land rim, a second broadleaf species among the pines, clipped azalea along the island path, and a leaning pine on each islet — and the broadleaves turn with the season: blossom in spring, green in summer, mixed reds in autumn, bare in winter.
- Calm water reads as a mirror and Danger Strait as lead, both from the same reading the sea already carries; the sky sits in the water properly at every angle; and every coastline gets a soft wet edge where the water meets the rock, not just the island's.
- The frame has depth again. The corners and foreground carry real shadow, the near pines are cut by the edge of the picture so they frame it instead of standing inside it, and a fine paper tooth sits over the whole image.
- Midday stopped being the flattest hour. Light shafts now reach across the day rather than only at dusk, distant mist returns at noon, and the sun sits in the frame instead of behind the sea.

## v0.15.0 - 2026-09-07 - Honest Waters

Watch water pulled off the strait, the north-east ladder made honest, the graveyard off the Mole, two berths traded, and the whole garden re-lit in gold over violet shadow.

Collected from commits `76c7a14` through `a989bfe` and the 2026-09-07 composition consensus work after v0.14.1.

- Re-cut the east shelf so the Watch water sits inboard of the Alert channel and never meets Danger Strait or the Warning shoals: sailing east from the island now reads open water, Alert, then the strait, and the storm gorge keeps a short Alert shore below it before the Watch bay.
- Straightened the north-east corner so the diagonal from the island's lee to the strait mouth reads open, Alert, Warning, Danger once, with no band returning after it is left.
- Pulled the graveyard's wreck water off the Ethereum Mole's stern; the shoals now run as an east-west bar along the south rim, and no wreck water lies within six tiles of the Mole.
- Traded berths: Solana moors at the Watch east bay's market hall and Hyperliquid at the Danger gorge's fishing pier, so a trading venue reads as the strait's weather rather than the flagship peg reading as a false depeg.
- No harbor count, cemetery, lighthouse, rim contour, or opening moved; all eight water shares hold within a point of their targets.
- Re-lit the garden as the Golden Garden: a warm honey key over violet complement shadows, sunlit moss land, a turquoise-to-emerald-to-indigo sea, a cerulean day sky over a gold-cream horizon, violet dusk fill with a clean ember key, and a violet-indigo night with a quieter moon; the grade LUTs, water and sky ramps, island plate and month-record foliage all derive from the one palette.
- Turned the Pharos a quarter turn so its doorway and ramp face the east gatehouse and quay stair; the beam, beacon, fire and summit birds keep their bearings.
- Improved the harbor flags and separated Polygon's berth from TON's pigeonnier.

## v0.14.1 - 2026-09-06 - Room to Sail

The harbor opens back out around the new Pharos, station names step back into captions, and boats stop wearing signs.

Collected from commit `b74f42f` after v0.14.0.

- Opened the resting frame back out from the sailed-in close view to about twice the water, so the fleet is in view without zooming; the fleet stays complete through the first zoom-out steps and sail marks are fully legible at rest. The wide framing that reads as a harbor rather than a carpet still arrives on the approach to whole-map.
- Quieted the harbor station chips into captions: smaller, half transparent, no shadow, coming forward only under the pointer.
- Removed the persistent chips on ships failing the DEX cross-check or lying in Danger water; a ship carries a chip only while selected or during an arrival or departure beat. The cross-bearing buoy, water colour, detail rows and ledger still carry those readings.

## v0.14.0 - 2026-09-05 - Epic Pharos

The Great Lighthouse of Alexandria stands on a fortified platform in a closer, warmer harbor — and the deployed site finally shows its real models.

Collected from commits `f55afbc` through `fddc5ef` after v0.13.0 — the warm village waves and the Epic Pharos rebuild.

- Rebuilt the Pharos as the Wonder: a broad battered marble keep with three rows of lit arched windows, a frontal stair to bronze doors, a corbelled gallery with four Triton finials, a pilastered octagonal drum, and a columned lantern whose fire glows gold through open arches beneath a conical cap and the bronze Zeus — 38 units to the sceptre tip on a stylobate half again as wide.
- Set the tower on a fortified precinct: crenellated curtain walls, four corner bastions rising from the sea rock, a paved court and an east gatehouse the quay stair now climbs to. The keeper's cottage, three pines and the reflection pond moved to make room; the island's shipping footprint did not grow.
- Fixed the deployed site rendering the plain fallback lighthouse, fallback hulls and blank sails: the content-security policy blocked the WebAssembly model decoder and object-URL logo images. The static header check now requires both sources.
- Moved the resting camera in from a distant plate view to a sailed-in composition (zoom 1.0, never below 0.8), re-authored the idle postcards as close framings, and let the arrival move ease into the new rest. Whole-map remains one zoom-out away, and the hull count thins toward each water's main anchorage as you pull back so the wide view reads as a harbor rather than a carpet. The taller crown is seated with slightly less sky above it; compact laptop windows keep the crown, lantern and precinct in frame.
- Warmed the world at the source: the palette's chroma ceiling rose so land reads ochre and green against a more saturated teal-to-indigo sea, dusk is an ember hour with a raking key light and a navy zenith instead of a brown-grey wash, the horizon steps through three ridge planes, and Neutral tone mapping keeps those colors.
- Named the harbor: every chain station and the TON pigeonnier carries an always-on chip with its logo, name, and concentration state at every zoom, hiding rather than covering the lighthouse, controls, or an open record. Ships get a chip while selected, during an arrival or departure, or while failing the DEX cross-check or lying in Danger water.
- Made each of the six hull families its own color on a value-and-hue ladder while sails keep issuer identity, enlarged sail emblems, raised the smallest hulls off a 0.55 floor to 0.8, grew ordinary station halls, and framed the near corner with a pine group and a dark torii and fence.
- Gave the fleet readable beats: on arrival and departure a ship dips and resets its sails, throws a bow or stern wave into the wake field, and shows a brief nameplate, capped at six at once. Birds fly wider and more often, and three hearth stations smoke while their cargo tide runs — unlit, so the beacon stays the night's one light.
- Fixed a live-data crash when a small coin's berth coincided with its anchorage, and kept every batched sail within the GPU's vertex-attribute limit.

## v0.13.0 - 2026-09-05 - Clearer Waters

More recognizable harbors, cedar sea signs, and roomier boat traffic sharpen the garden around the lighthouse.

Collected from commit `3443462` after v0.12.0.

- Raised and enlarged chain flags, moved obscured staffs clear of roofs, and preserved complete logos and visible cloth at whole-map zoom. Flags now select their harbor directly.
- Replaced stone sea labels with cedar boards on wooden pilings and readable serif lettering. More distinct Watch, Alert, and Warning water colors retain soft transitions, while subdued night lettering keeps the beacon dominant.
- Restored the lighthouse island's mature pines at distant zoom and gave long cargo barges arched reed covers with dark supporting hoops.
- Spread busy anchorages across a wider berth fan, kept hulls clear of the Ethereum Mole's stone arms, and made crowded fallback berths minimize overlap. Soft underway avoidance now follows the positions actually drawn and yields to moored boats; saturated anchorages can still overlap.
- Removed the display-only voyage cap that caused jumps at arrival, kept sailing and docking clearance consistent, and recalibrated paired arrivals and departures for the longer routes.
- Fixed the opening camera move drifting back toward its starting pose after arrival, so the intended landing frame holds, including on compact laptop windows.

## v0.12.0 - 2026-09-05 - A Calmer Harbor

A more connected sea, a more composed still harbor, and direct controls for finding a ship or choosing the light.

Collected from commits `ab5a72b` through `619ca55` after v0.11.1.

- Softened the transitions between the seven waters, shaped the shore into smoother earth and local rock ledges, and gave the foreground pines bent trunks, unequal branches and a gradual appearance as you move closer. Smaller carved sea signs leave more attention for the garden.
- Restored the intended colors, normals and material differences in the large ship models, aligned the lighthouse reflection with the view, and fixed a constrained-quality shadow fault that could make opaque scenery disappear.
- Recomposed stillness around stable risk-water positions instead of crowding ordinary ships around their home docks. Moorings prefer clear hull space while keeping a safe fallback in busy coves, and ships turn through route hairpins without a sudden sideways flip.
- Added a visible Find action, a time-of-day control with a Local time reset, and a Still choice that respects system reduced motion. Shared ship and harbor links now bring their subject into view before revealing its record.
- Made reference panels native modal dialogs, added a keyboard shortcut past the map to its controls, and gave the harbor ledger section jumps, disclosures and actions to select a ship or station. Reading panels and search hold off the idle camera tour.
- Kept retained readings aging honestly during outages and bounded stalled or interrupted responses while preserving usable last-good data. Cached fixed sea-sign placement and shared repeated shield geometry reduce unnecessary work without reducing fleet visibility or raising resource limits.

## v0.11.1 - 2026-09-04 - Mole Errata

Corrects two overstated numbers in the v0.11.0 notes below, and restores the
size headroom that release consumed.

Errata for v0.11.0; the v0.11.0 entry below is left as published.

- The ring is eight harbor mouths, not nine: the TON cote stands on its own detached islet rather than on the rim, and appears only when TON carries supply. The world itself is unchanged — only the description was wrong.
- Station geometry roughly doubled per ordinary harbor and the Ethereum Mole is about six times the largest of the old stations; v0.11.0 claimed a fourfold rise across the board, and its phrasing could be read as more stations, when the rendered count has stayed at nine throughout.
- Raised the JavaScript size budget that v0.11.0 had left with twelve bytes of room, so the guard measures real growth again instead of failing on the next sentence anyone adds.

## v0.11.0 - 2026-09-04 - The Ethereum Mole

Ethereum leaves the west-shore cluster to stand alone as a monumental stone
mole — the harbor's counterpart to the lighthouse — while the other chains
spread into a ring of nine distinct harbors around the whole rim.

Collected from commits `3c1890d` through `2b3ba3a` after v0.10.0 — the epic harbor redistribution, monument, and authoring-fidelity waves.

- Rebuilt Ethereum as a monument instead of a bigger shed: a low civic hall under a deep hipped roof, an offset open belfry rising past every other roofline, and two unequal breakwater arms enclosing a still basin of water you enter through an angled gap. It is deliberately the lighthouse's opposite — measured masonry and a carved-out void where the Pharos is a natural promontory with a pale crown and fire.
- Spread the chain harbors from a four-station west-shore cluster into eight mouths around the rim, so the largest stretch of station-free shore falls from 111° to 49°, no three harbors crowd one neighborhood, and nothing else stands within thirty tiles of Ethereum. The precinct, its annex pavilions, the bridges that joined them and the station torii are gone; Base, Arbitrum and Polygon now keep self-standing harbors of their own.
- Gave every harbor a form you can name at a glance — a lantern-rowed travellers' inn, a market hall under a great hanging steelyard, a stepped stone inlet, a tea house's moon window, a thatched reed dome, a storm-mole lantern tower, a pigeon cote on its islet — each with its own chain accent, and a roof palette now governed by the same colour contract as the rest of the world.
- Rebuilt the buildings themselves: recessed bays, real shadow-casting reveals, chamfered hero edges, waterline foundations that join the shore, and windows that vary in number rather than brightness. Station density rises roughly fourfold while the night stays exactly as quiet — the lighthouse remains the one dominant light, and the Mole's belfry carries no glow at all.
- Fixed things the old cluster had been hiding: ships could report moored while rendering up to fifty-five tiles short of the berth, sail straight through a breakwater, or moor nowhere at all when the data feed spelled a chain's name differently; quieter shipping routes never took their turn in the lane rotation; and scenery could grow through a building because clearance was measured against the cove mouth rather than the harbor standing on it.

## v0.10.0 - 2026-09-03 - The Inhabited Rim

The harbor ring finishes its circuit: stations spread around the whole rim
including the near shore, every station roof becomes articulated craft instead
of a single plane, and the map's near edges end in land rather than stray open
water.

Collected from the 2026-09-03 operator follow-up polish after the Seven-Water Garden release.

- Spread the harbor stations around the whole rim — the far north keeps at most two, the camera-near southern shore carries stations of its own, both east and west extremes are inhabited, and outside the Ethereum precinct no three stations crowd one neighborhood — so the ring no longer reads as a distant row across empty foreground water.
- Gave every station an articulated roof — ridge beam and cap, eave fascia, gable or gablet end, bracketed eaves, and a pent skirt or stepped course breaking the plane — with one named signature element per station, taller second-level silhouettes led by the Ethereum campanile, and the chain flag held at 1.6 times its former scale.
- Carried the authored shoreline out past the map's south and east edges, where a band of open water used to float free of the garden, and dressed that near ground with thinning pines, occasional boulders, and gentle relief; the far horizons still dissolve into haze, the Danger Strait stays open, and no tile, route, berth, or reading changes.
- Re-laid Wreck Shoal as a quiet graveyard: eighteen dark, waterlogged, half-sunk hulls in four uneven groups with open water between them, bone-pale frames and ribs showing through, a few leaning masts and tattered pennants, and one lantern still burning on the largest wreck — cause colour stays a small desaturated mark on the grave stone, and every grave keeps its ledger and detail-panel record.

## v0.9.0 - 2026-09-02 - Seven-Water Garden

PharosVille becomes a spacious water-led garden: a soft-edged shore frames the
lighthouse, stations move to coves, and the fleet travels between places you
can read.

Collected from the 2026-09-02 Seven-Water Garden redesign waves 0–8 and the operator follow-ups after v0.8.0.

- Recomposed the world as a finite garden plate with an irregular rim, two openings, a graded sky beyond the shore, borrowed mountains in the fog seam, and an engawa foreground that gives the lighthouse room to breathe.
- Moved every chain to a shore station in its named water, each with a silhouette you can name from the default view — the Ethereum campanile precinct bridged to its annexes, a torii landing, a thatched reed dome, a storm-mole lantern tower, a signal mast — with lit stone quays and warm windows after dusk.
- Made the seven waters into places — Calm Anchorage, Watch Breakwater, Alert Channel, Warning Shoals, Danger Strait, Ledger Mooring, and Wreck Shoal — with distinct water character and boundary seams, larger edge geography, steles carved legibly at default zoom, and a quiet wreckyard of half-sunk hulls, spars, and grave markers that keeps its accessible ledger parity.
- Gave the fleet six East-Asian hull families and voyages with paired arrivals, departures, and long restless rests, so movement reads as a calm journey rather than a uniform field; every hull now stays on the water plate, and moored hulls sit at their station berths.
- Lifted the night so hulls, island, and rim still read against moonlit water, and lengthened the lighthouse beam to the rim with a soft volumetric tail and a light pool where it lands.
- Recomposed the tsukiyama with a continuous path, unequal niwaki, a single reflection basin, one hero waterfall, koi in the engawa shallows, and a regrade that lets day, dusk, and night fall across forms instead of filtering the frame.
- Funded the richer garden with world-wide wake and harbor batches, conservative water-safety lookup, draw census reconciliation, and whole-map N8AO release; the default frame is about 245 calls and 43 textures.

## v0.8.0 - 2026-08-13 - Garden of Light

PharosVille becomes a quieter, seasonal garden observatory where atmosphere,
motion, and ship craft reveal the same live evidence as the panels and ledger.

Collected from commits `9dd34ff` through `edf9385` after v0.7.2.

- Recast the harbor as a hand-built garden of light with authored day-to-night color grades, bokashi sky, shared height fog, harbor-wide shadows, low-sun rays, reflective pond water, sculpted headlands, a torii grove, koi, and restrained seasonal dressing.
- Gave the whole world one measured pulse: wind, sails, pennants, mist, wakes, lanterns, birds, water, and ship bob now breathe together, while the arrival, hover, selection, and idle-observe choreography remains interruptible and resolves to exact static states under reduced motion.
- Turned live evidence into physical craft. Issuance moves cargo and tenders, operating age weathers hulls, backing and redemption shape fittings, notable movers gather pigeons, dock health marks the quay, and stale instruments haze only the readings they can no longer support.
- Kept every new visual claim auditable through matching detail-panel facts, legend language, accessible ledger entries, truthful missing-data fallbacks, shareable moments, and calendar-driven harbor memories and rare daily sightings.
- Made the richer scene cheaper to hold and safer to ship by rebuilding only changed data, batching repeated detail, tightening whole-map work, and expanding real-GPU, reduced-motion, worst-window, artifact, bundle, and long-session release gates.

## v0.7.2 - 2026-08-13 - Quiet Anchorage

The harbor becomes a composed picture rather than a full one: the fleet gathers
into anchorages with open water between them, distance finally reads as
distance, and the light moves through the day.

Collected from the 2026-08-13 visual poetry pass after v0.7.1.

- Moored the fleet in anchorages instead of spreading it evenly across every stretch of water, so each sea keeps one harbor that matters, a few quieter roadsteads, and genuine open water between them; the lighthouse holds the frame again.
- Restored aerial perspective at the standard framing, where a mis-set reference height had silently disabled it: the far sea now drains toward haze and dissolves at the world's edge instead of ending on a hard boundary.
- Put the sun on a real arc, so shadow direction and length, the sky's glow, and the sun's road across the water all change with the hour rather than only shifting colour; the Pharos tower now casts a long shadow over the sea that stretches toward dawn and dusk.
- Let the sails read as cloth. Each issuer's mark now sits in the canvas instead of on a hard-edged plate, and brand colour eases back when you pull out over the whole sea and returns in full as you sail in, so identity stays exact where you are actually reading it.
- Deepened the drifting mist into layered banks and settled the daylight frame, keeping every reading, hover, selection, and ledger entry unchanged.

## v0.7.1 - 2026-08-12 - Roomier Harbor

PharosVille now charts on 14-inch laptop displays and zoomed desktop windows
without weakening the mobile no-fetch boundary.

Patch release for the 2026-08-12 laptop viewport regression after v0.7.0.

- Added a 1200×640 wide-laptop size profile alongside the existing 900×720 desktop profile, admitting MacBook-class windows whose usable height is reduced by browser chrome or zoom.
- Kept compact-height framing safe by using the fitted camera instead of the tighter desktop crop, preserving the lighthouse crown, controls, footer, and selected detail panel inside the visible window.
- Extended viewport guards, browser coverage, fallback guidance, and generated runtime facts so the wider support contract remains synchronized while undersized screens still load no world data or Three.js runtime.

## v0.7.0 - 2026-07-30 - Living Sea

The harbor becomes a more responsive analytical place: weather, water, sails,
light, and guided inspection now share one deterministic world state, while
the fleet keeps its actual issuer heraldry at every zoom.

Collected from the 2026-07-30 breathtaking rendering release after v0.6.2.

- Added a weather-driven sea and sky: deterministic wind moves the Gerstner water, sails, rain, ambient life, lighthouse, and post-processing together across day, dusk, night, and reduced motion.
- Made ship movement leave persistent, correctly directed wakes and strengthened the harbor's depth with managed ambient occlusion, graded atmosphere, storm response, and calmer tier transitions.
- Reworked Observe into an interruptible guided harbor tour that begins from the displayed camera, returns safely after resize, and names the landmarks it reaches.
- Restored logo-only sail identity. Sails stay clean while a mark is loading, then show the issuer's real logo in its native colors on brand-dyed cloth; ticker letters can no longer appear on sails.
- Hardened the renderer for long sessions with explicit texture-upload ownership, resource disposal, real-GPU preview telemetry, whole-map texture census coverage, and no shipped WebGPU fallback chunk.

## v0.6.2 - 2026-07-27 - Rightful Colors

Every batched ship now flies its own stablecoin identity instead of a logo borrowed from the opposite row of the sail atlas, restoring the heraldry promised by True Colors across the full fleet.

Collected from the v0.6.2 atlas-addressing fix after v0.6.1.

- Corrected the CanvasTexture-to-WebGL row transform so each batched identity sail samples the atlas cell painted for that ship; Frankencoin no longer receives BlackRock's dark wordmark, and the same fix applies fleet-wide.
- Restored the transparent atlas cell used by ordinary sails, removing the unrelated logo plates that had leaked onto secondary canvas without adding draw calls, textures, or issuer-specific exceptions.
- Added a shader-addressing regression test and verified the corrected fleet through the complete release lane, real-GPU day and night captures, reduced motion, a 60 fps performance gate, and the eight-frame artifact probe.

## v0.6.1 - 2026-07-27 - True Colors

Stablecoin sails recover the familiar logos that disappeared into brand-dyed canvas during the Three.js migration, restoring fleet-scale recognition without bringing back the old stripe, panel, and border clutter.

Collected from the v0.6.1 sail-identity fix after v0.6.0.

- Restored each stablecoin's complete logo as the primary sail mark, preserving its original disc, colour block, and silhouette instead of preferring a disc-free extraction that became indistinct at fleet scale.
- Added one restrained logo-safe contrast plate and thin livery rim while retaining the quieter dyed cloth and weave introduced by the rendering-cleanliness pass.
- Kept deterministic emblem and ticker fallbacks for decode failures, with focused texture tests and real-GPU day, night, performance, and eight-frame artifact checks confirming the treatment remains stable.

## v0.6.0 - 2026-07-27 - Clear Bearings

The harbor keeps all 186 analytical ships while shedding the false mountains, radial glare, hard water facets, and flicker that made the sea look broken; the result is calmer at every reviewed desktop shape, faster to refresh, and easier to inspect.

Collected from the v0.6.0 implementation change after v0.5.0.

- Cleared the largest rendering artifacts. The three horizon cards that appeared as mountains in open water are gone, the lighthouse now carries one coherent beam instead of a radial fan of overlapping cones, and hero reflections, light lanes, lantern pools, seams, foam, wakes, and zone tinting have been reduced where they competed with ships.
- Made the sea read continuously through day, dusk, and night. Bathymetry now uses a softened limited-palette ramp instead of hard posterized bands, distant water no longer reads as a finite slab, danger no longer emits a full-region flash, and the beacon and water-lane shaders use calm continuous motion with anti-aliased transitions.
- Replaced world-like UI clutter with quieter inspection cues. Boundary buoys are sparse landmarks unless their region is being inspected, selection uses a compact depth-tested waterline ring rather than a translucent shaft, unrelated wakes and reflections recede in analyze view, and the full 186-ship fleet remains present.
- Removed the common refresh hitch without changing the world contract. A renderer-facing content signature retains meshes for equivalent payloads, cutting the measured refresh to a 56 ms median busy interval with 6 ms blocking, while settled reduced-motion frames now remain well below the 500,000-triangle ceiling.
- Made every allowed desktop window genuinely chartable. The lazy, orientation-free gate now requires a 900 px long side and 720 px short side, the camera preserves the lighthouse crown at edge sizes, controls meet WCAG target sizes with 44 px hoverless targets, dynamic scene scrims improve legibility, and the first-visit action arrives before the long-form ledger.
- Added regression evidence for the faults that escaped ordinary screenshot tests: first-pass, tall, standard, whole-map, and ultrawide layout coverage; source guards against horizon and obsolete beam geometry; an eight-frame real-GPU flash/bright-coverage probe; settled reduced-motion resource assertions; and a 320-ship-plus-outsider capacity fixture with selection, DOM parity, and disposal checks.

## v0.5.0 - 2026-07-26 - The Cargo Tide

The world stops showing only what exists and starts showing what is moving: crates load and land as supply is minted and burned, a tide reads the week's global drift, and a signal mast flies the fleet's peg condition — while the map-wide frame the product is judged on drops from 917 draw calls to 402, and an outage now degrades the harbour instead of emptying it.

Collected from commits `871408a` through `361a03c` after the v0.4.0 changelog entry.

- Made production failure visible and survivable. Client errors now report from every real failure site to a `/_log` that persists them behind an optional KV binding, with the canary POSTing a synthetic report every run to prove the pipe. The edge keeps a long-TTL last-good copy of each endpoint and serves it with honest age headers when upstream fails, the browser persists the last complete world so a returning visitor renders immediately from data labelled with its true age, and the 30-minute canary now asserts per-endpoint freshness so a stuck producer trips it instead of passing.
- Opened the sharing and first-visit loop. The meta description no longer calls the product "A beta desktop RPG island-city", a shared ship link unfurls as that ship through edge-rewritten OG text, the detail panel has a copy-link button, the first-visit legend closes into a "Watch the harbor" button rather than silence, and pressing `/` finds any ship or harbour by name.
- Spent the signals the world had been fetching and ignoring. A signal mast on the observatory terrace flies one pennant per depeg under a storm cone, a cross-bearing buoy rides beside any ship whose DEX price disagrees with the consensus feed, a salt high-water mark bands the lighthouse at the worst PSI band of the trailing 30 days, the beacon's sweep slows across the largest PSI contributor, a tide line reads global 7-day supply as a wet/dry band against a fixed datum, hulls ride high above par and settle below, and each harbour's gulls wheel faster, wider and higher as its chain's supply fills.
- Showed supply being made and unmade. Every signal until now was a stock; the cargo tide adds flow, with crates loaded on the pier deck when a harbour is minting and stacked on the quay's outer edge when it is burning, allocated per coin by chain-presence share and reporting `tracked: false` with a reason rather than a silent zero outside the measured scope. Flight to quality shows as skiffs converging on the titan hulls.
- Raised the frame the product is judged on. Whole-map framing went from 917 draw calls at tier `recovery` and 37.7fps to 402 at tier `full` by culling detail that cannot resolve at that distance, and the headroom paid for mirror reflections under the 29 hero hulls whose strength reads risk region. Hulls, bronze and gilt are now lit by the actual sky dome, island planting is laid in drifts instead of an isotropic spiral, five pale sails became legible without touching DAI's amber, and the warm stripe across the night sky is gone.
- Cut the cost of being left open. Ships hold their tiles across refreshes unless their risk placement actually changed, which stops refresh teleporting and takes the world rebuild from 303ms to 34ms; runtime models are meshopt-compressed from 2,282,072 to 1,133,132 bytes with a maximum geometry shift of 2.44e-4 units; the frame duty halves after three minutes without input; and logo requests stop revalidating on every visit. A real-GPU measurement of the refresh — 0ms, 239ms and 795ms of main-thread work for an identical, a typical and a fully churned payload — ruled out the Web Worker rather than estimating it.
- Made the gates tell the truth and widened what they cover. `npm run preview --assert` is now a deploy gate that fails rather than reports a software frame, the dist visual and perf lanes reach their assertions after years of stale assertions and a fixture ship that never existed, a refresh-soak gate cycles 12 payloads and requires renderer memory to return to baseline, the world-data hook and the enrichment grace path have their first tests, and `check:runtime-media` now validates that referenced media can actually render — which found a logo truncated and rendering blank since the bootstrap commit.
- Made the world's own records readable. The accessibility ledger, previously screen-reader-only, opens as a visible Harbor ledger panel from the footer with byte-identical content, the seven carved sea-name boards became keyboard targets that track their own on-screen scale, and `[` and `]` shift the time of day instead of the cheatsheet telling visitors to hand-edit the address bar.

## v0.4.0 - 2026-07-26 - The Lantern Sea

PharosVille is rebuilt on Three.js and grows into a real place: a four-times sea whose waters have names and coastlines, a fleet that flies its issuers' colours, and a harbour that starts in under two seconds and holds sixty frames a second for as long as you leave it open.

Collected from commits `deed1b3` through `82097d3` after the v0.3.0 changelog entry.

- Rebuilt the world on a Three.js renderer: a volcanic-stone island under an epic Pharos with a volumetric beam and real shadows, a lantern-lit sea with normals, a moon road, light lanes and wakes, a day/dusk/night cycle with AgX tone mapping, bloom and a graded vignette, and ambient life — gulls, fireflies, summit birds and danger weather.
- Grew the sailable sea four times over and gave every body of water a name, a coastline and a carved board standing in it. The bands are no longer ruled lines: Calm Anchorage, Watch Breakwater, Alert Channel, Warning Shoals, Danger Strait, Ledger Mooring and the wreck shoals are places, sized to the traffic they carry, and the sea's place-names left the DOM chips for the world itself.
- Gave the fleet an identity you can read at a glance: seven hull silhouettes with per-ship proportions, ten bespoke hero hulls for the titans, the issuer's colour on the sheer strake, canvas dyed in the issuer's brand with its mark cut from the coin's own logo, pennants at the masthead, and a chain's own flag over each of the eleven harbours.
- Drew the whole fleet from instanced batches, holding roughly nine draw calls for the ships however many there are, and raised the render cap to 320.
- Cut the startup freeze from about seven seconds to well under one. Ship placement was recomputing every already-placed ship for every candidate tile, the entire fleet was being built twice per world build, and the terrain classifier — six noise octaves and fifteen segment SDFs per tile — was never cached. The world now also opens on the two feeds that build it rather than all six, so one slow endpoint no longer holds an empty sea for twenty seconds, and `/api/report-cards` is projected at the edge from 2.98 MB to 1.44 MB.
- Stopped the recurring hitches and the false failures: the ten-minute route rebuild no longer re-runs the whole A* set to reproduce identical paths, a load spike no longer poisons the frame-pacing window and freezes the lighthouse beam, a transient WebGL context loss recovers instead of retiring the world to the DOM overview, and a single thrown frame no longer costs the session.

## v0.3.0 - 2026-07-10 - True Waters

PharosVille learns to tell the whole truth: inverted stability semantics, dead permalinks, and silent story beats are fixed, the harbor finally leads the first visit, and ships sail with honest wakes and cadence.

Collected from commits `c02952a` through `654ea7f` after the v0.2.2 changelog entry.

- Fixed inverted PSI semantics across the world: a healthy BEDROCK market now becalms the ambient sea and a collapse would storm it (previously reversed), the lighthouse 24h drift wording matches reality, the decorative session-hour slider no longer roughens the analytic water, and NAV ledger ships stay moored through CALM stress rows.
- Revived two silently broken features: since-last-visit deltas no longer baseline against the empty loading world, and shared ?sel= permalinks now open the linked ship instead of falling back to the lighthouse.
- Made the world the hero on first visit — one narrow legend (with hull-class thumbnails) over a visible harbor, the lighthouse panel deferred until it closes, Watch Breakwater water retuned to a distinct steel teal, and a quieter footer with the fps counter behind ?debug=1.
- Sharpened inspection: ship panels open with a zone status line and the live signed peg deviation ("-12 bps vs USD") with full ledger parity, the detail panel became a non-modal landmark so screen readers keep the accessibility ledger, keyboard Tab now exits the map-target cycle into the page controls, and nav/yield mast signals gained legend, detail, and ledger explanations.
- Let events read as story: a session harbor log turns risk-band transitions into clickable beats ("USDX left Calm Anchorage for Danger Strait"), legend movers jump to their ships, and placement and area copy speak the observatory voice.
- Tuned interaction-time performance and motion honesty: adaptive DPR now reacts to raster-bound frame pacing instead of upshifting against it, post-pan effect shedding is gone, sail-logo sprites stopped thrashing during zoom, risk tack-outs run at their documented 3-second tempo, routes no longer teleport at 10-minute rebuilds, dock calls follow real chain supply share, and wakes die away as ships settle.

## v0.2.2 - 2026-06-14 - Signal Clarity

PharosVille sharpens ship and harbor identity, expands the weathered maritime world, and trims noisy overlays back to a cleaner inspection surface.

Collected from commits `bd5c201` through `cfab83f` after the v0.2.1 changelog entry.

- Made stablecoin and chain identity easier to read with ship nameplates, logo-safe sail marks, chain-logo harbor flags, titan and heritage hull treatments, and stronger visual chrome for audit, confidence, consensus, backing, and safety signals.
- Expanded the harbor atmosphere with night mode, horizon and world-edge staging, coherent swell fronts, persistent wakes, dock caustics, lighthouse-synchronized ship rim light, threat-aware sky states, DANGER rain squalls, and richer ambient quay detail.
- Improved inspection flows with permalink state, copy-link support, richer PSI/fleet/dock/grave detail facts, since-last-visit context, safety grades, dock-member links back to in-world ships, and a compact footer that keeps the Pharos link last.
- Stabilized dense rendering with per-pass telemetry, ship-body and nameplate caches, deferred asset cache invalidation, far-zoom water and fleet LOD reductions, sustained-motion budgets, and updated runtime facts for the larger visual surface.
- Restored chain and stablecoin logos on harbors and ships after the logo decode path changed, then switched render cache invalidation to logo-load batches so the water no longer blinks while logos stream in.
- Removed the noisy visible movers, DEWS band key, fleet focus controls, and footer status line after overlap and clarity regressions, leaving those signals in details, ledger, and map semantics instead of extra chrome.

## v0.2.1 - 2026-05-18 - Curtain Up

PharosVille opens with a cinematic reveal, fleets that move with intent, and a village that finally feels lived-in.

Collected from commits `adf3993` through `a585208`, with earlier v0.2.0 smoothness work summarized in v0.2.0.

- Added a 1.8-second first-load reveal beat: sky and outer water fade in, the headland slides up, then the lighthouse turns on with a slowed first sweep. Reduced-motion users still get the deterministic final frame instantly.
- Re-skinned the loading state to the canvas palette, with horizon-ship silhouettes and a warm pulsing halo, so the wait between routes matches the world that follows.
- Brought the civic core to life with procedural chimney-smoke wisps, reshuffled vegetation to clear the future agora footprint, and retired the redundant selection-strip caption now that the detail panel carries the same load.
- Reworked fleet movement so ships in calm waters cycle deterministic patrol itineraries, squads fan out at sea and pull tight in port, and risk-band changes show as a tack-out before the next dock cycle.
- Stopped harbor pile-ups with a swell-aware sea-room separation pass and added a cue-priority arbiter so active-risk and recent-supply ships win overlay and wake slots first when render budgets bind.
- Tightened renderer hot paths through cached lighthouse god rays, shared titan foam/spray/mooring templates, Map-backed static cache lookup, and cooperative idle warmup.

## v0.2.0 - 2026-05-17 - Need For Speed

PharosVille became a smoother, faster maritime observatory with richer motion, steadier camera control, stronger rendering budgets, and a real release-history surface.

Collected from commits `009ef1a` through `a538b9f`, plus the 2026-05-17 workspace motion and renderer performance batch.

- Added continuous follow-camera behavior, keyboard target cycling, time controls, and stricter canvas interaction coverage for zoom, bounds, and selected-ship tracking.
- Reworked ship motion sampling with route-path continuity, speed-aware wakes, display velocity, smoother state transitions, map-visibility fades, and reduced heading snap during docking, sailing, and ledger patrols.
- Improved live frame pacing with visual-motion smoothing, a single active motion loop guard, browser perf telemetry, longtask checks, and sustained-motion budget documentation.
- Raised renderer throughput with pan-tolerant static and dynamic layer caches, backing-store budget metrics, cache eviction accounting, deferred asset loading during idle time, and incremental hit-target updates.
- Expanded harbor atmosphere with deterministic sea state, cinematic weather passes, richer lighthouse and ambient drama, water-zone plaques, tighter palette controls, ship identity chrome, and refreshed visual baselines.
- Added the in-app changelog panel and footer fleet counter, then aligned local push, visual, CI, and deploy gates so release checks match the Cloudflare Pages workflow.

## v0.1.3 - 2026-05-17 - Harbor Motion And Atmosphere

The beta map gained a stronger sense of weather, water, and fleet motion while keeping the same stablecoin semantics.

Collected from commits `4940b86` through `800e184`.

- Added deterministic sea-state signals for water, ship, and atmosphere rendering.
- Refined ship heading, docking choreography, lighthouse drama, and harbor life.
- Polished named water-zone borders, plaques, palette separation, and cinematic weather passes.
- Added keyboard target cycling, session time controls, and the footer fleet counter.

## v0.1.2 - 2026-05-04 - Runtime Hardening And Inspection Polish

The standalone route became easier to operate, test, and inspect before publishing.

Collected from commits `88d6a27` through `2205882`.

- Improved detail-panel accessibility, touch targets, contrast checks, and pinch-zoom coverage.
- Added error-reporting categories, asset-miss telemetry, and stricter lint/doc validation.
- Optimized hit testing, terrain rendering, React data churn, and static asset delivery.
- Added visual regeneration and swarm-operation runbooks for safer multi-agent work.

## v0.1.1 - 2026-05-03 - Launch World Buildout

The v0.1 beta surface became a full maritime observatory rather than a prototype canvas.

Collected from commits `c13d6b2` through `d1f8afd`.

- Added launch metadata, canary smoke checks, GA/Cloudflare analytics gates, favicon, and OG cards.
- Introduced the PharosWatch pigeonnier, Telegram harbor landmark, extra birds, and auto day-night controls.
- Expanded the fleet with Ethena squad ships, titan hulls, heritage hulls, route tempo, and supply-change detail facts.
- Reworked harbors, water geography, atmospheric labels, and motion performance for dense inspection.

## v0.1.0 - 2026-05-02 - Foundation, Geometry, And Performance

The first release-ready PharosVille shell was tightened around desktop gating, asset discipline, and the island layout.

Collected from commits `57fdc78` through `3704cc8`.

- Added release-readiness gates, response headers, cross-browser accessibility smoke tests, and visual CI controls.
- Reshaped the island and seawall routing while preserving DEWS water-zone semantics.
- Added Ethereum harbor Yggdrasil, iconographic sail marks, civic vegetation, and logo-colored harbor flags.
- Optimized terrain scans, hit testing, static cache behavior, and manifest-driven sprite loading.
