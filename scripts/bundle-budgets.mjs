export const bundleBudgets = {
  entry: {
    label: "entry chunk",
    pattern: /^index-[A-Za-z0-9_-]+\.js$/,
    // 2026-10-14 Harbour cutover: the shell is now only the gate, the arrival
    // card and the error reporter — measured 10.4 KiB raw / 3.9 KiB gzip.
    // Tightened 2026-10-19 (need-for-speed v1.3.0): the gate now runs before React is
    // imported; current measured 9,268 B raw / 3,931 B gzip. Cap leaves room for the gate only.
    maxRawBytes: 10 * 1024,
    maxGzipBytes: 4 * 1024,
    required: true,
  },
  desktop: {
    label: "Harbour lazy chunk",
    pattern: /^harbour-app-[A-Za-z0-9_-]+\.js$/,
    // 2026-10-14 Harbour cutover (agents/2026-10-13-pharosville-reboot P5 prep):
    // Engine, the ten world systems, data feed + model + sim, the chart UI and
    // the brand-colour/logo/dead-coin tables, loaded only past the viewport
    // gate. Measured 520.5 KiB raw / 172.5 KiB gzip while the P3/P4 polish
    // passes were still landing; the cap is measured + ~23% for that work, not
    // a licence to grow past it without a measured re-baseline.
    // Re-baselined 2026-10-14 after the operator's P6-P8 rounds (civic quarter,
    // chain identity and chart lettering, procedural audio, Titan ships, Wreck
    // Cove v2, the 43-coin pre-launch book): measured 1,319.7 KiB raw /
    // 400.4 KiB gzip. Cap = measured + ~14%.
    // Tightened 2026-10-15 after the need-for-speed pass moved the registry,
    // zod and the pre-launch book out of the chunk: measured 904.3 KiB raw /
    // 312.9 KiB gzip. Cap = measured + ~12%.
    // Tightened 2026-10-19 (need-for-speed v1.3.0): detail panels, cemetery prose, life/identity
    // and the planner moved to lazy chunks/worker: measured 756.8 KiB raw / 255.2 KiB gzip.
    // Re-baselined 2026-10-25 for Living Harbour v1.4.0 (agents/claudeville-prettier) merged onto
    // Fair Wind's lazy split: beam light, lamp wave, gust field, fronts, moon and meteors, events +
    // Day book, signals, moments, camera glides, postcard. Measured 896.7 KiB raw / 305.6 KiB gzip.
    // Cap = measured + ~10%.
    // Re-baselined 2026-11-09 for Clear Air v1.6.0 (agents/pharosville-ultimate): Pilot's Chart tokens and the night
    // bridge palette, slips, dated charts with values tables, the help and controls sheet with lucide icons, the
    // five-stop guide, Watch controls, ledger panes and filters, measured framing, the gesture/zoom/picking rework,
    // typed services and checked shader patches. Measured 994.4 KiB raw / 337.5 KiB gzip. Cap = measured + ~10%.
    // Re-baselined 2026-11-09 for Golden Hour v1.8.0 (since 00f9a9bc): coin-panel readings (i-panel),
    // harbour report/digest (d-report), subject links (d-links), postcard receipt (a-postcard), sky extras
    // (e-sky), harbour mirror (e-mirror), decorative score (e-score), live welcome HTML/OG card (u-welcome).
    // After the compact active-id fix: 1,225,517 B raw / 409,031 B gzip (hash-only gzip change).
    // Cap = measured + 10%, rounded up to whole bytes.
    // Re-baselined 2026-12-13 for PharosVille 2.0 Archipelago v3 (Phases 1-4, feat/woodblock-archipelago): the
    // woodblock material set and press shaders, ArchipelagoSystem (v3 cell GLBs, occlusion-BVH picking, waterfalls),
    // the woodblock hero fleet, Atlas >=9 px vessel glyphs and liveries, proscenium and hidden keylines, Shoals reef,
    // night luminance, woodblock smoke and Milky Way, Waterline sea/headroom, storm horizon, suyari-gasumi, and the
    // print-press chart-paper UI (compact header, indigo seal, cartouches, Eight Views watch). Measured 1,411,130 B raw /
    // 463,726 B gzip (was over the v1.8.0 cap by 63,061 / 13,791 B). Cap = measured + 5%, rounded up.
    // Re-baselined 2026-12-13 for PharosVille 2.1 Wave 1 (Grand Elevation: 360° Camera Director, Van Wijk–Nuij
    // swoops, Waterline Rail, Chase mode, sticky wheel classifier, place-index, live Harbour Dispatch, Three-Point
    // Maritime Folio HUD, Atlas island cartouches, Eight Views, flying Guide): measured 1,481,283 B raw / 484,561 B
    // gzip. Cap = measured + 5%, rounded up.
    // Tightened 2026-12-16 (Phases 0–3 overhaul: lazy UI mount/recorder/KeyList, LOD-first fleet, v2 world/sky/
    // post/life retirement): measured 1,149,989 B raw / 378,808 B gzip. Cap = measured + ~5%.
    maxRawBytes: 1_210_000,
    maxGzipBytes: 400_000,
    required: true,
  },
  detailPanels: {
    label: "Detail panels lazy chunk",
    pattern: /^DetailPanels-[A-Za-z0-9_-]+\.js$/,
    // 2026-11-09 v1.8.0: client active IDs now come from a generated ID-only registry cut.
    // Removing full coin metadata reduced 607,352 B raw / 157,807 B gzip to 159,215 / 49,488 B.
    // Cap = measured + 10%, rounded up; guards against metadata returning to the panel path.
    // Re-baselined 2026-12-13 for PharosVille 2.1 Wave 1 (Illuminated Two-Register Folio Cards: promoted Follow/Voyage
    // actions, Peg Equilibrium Gauge, Chain Split & Fleet Composition strips, single consolidated verification footer,
    // and civic set-piece folio cards for Stroll Garden, Pharos Crag, Civic Acropolis & Heptastadion Arch): measured
    // 184,510 B raw / 56,995 B gzip. Cap = measured + 5%, rounded up.
    // Tightened 2026-12-16 (Phase 2: compacted 135-entry cemetery narratives split into lazy chunk beside prelaunch):
    // measured 118,724 B raw / 35,045 B gzip. Cap = measured + ~8%.
    maxRawBytes: 130_000,
    maxGzipBytes: 38_000,
    required: true,
  },
  renderer: {
    label: "Three.js renderer chunk",
    pattern: /^vendor-rendering-[A-Za-z0-9_-]+\.js$/,
    // 2026-10-14 Harbour cutover: three r186 + postprocessing (bloom, AgX
    // tone mapping, SMAA). Measured 837.3 KiB raw / 241.2 KiB gzip; the
    // Garden-era 1,600/454 cap is retired. Cap = measured + ~14%.
    maxRawBytes: 960 * 1024,
    maxGzipBytes: 276 * 1024,
    required: true,
  },
  css: {
    label: "Harbour CSS",
    pattern: /^harbour-app-[A-Za-z0-9_-]+\.css$/,
    // 2026-10-14 Harbour cutover: the chart-paper UI (D12), loaded with the
    // lazy chunk. First-paint CSS is the static public/arrival-shell.css.
    // Measured 18.3 KiB raw / 4.8 KiB gzip.
    // 2026-10-24 prettier sweep (postcard, sound menu, Day book, chart-paper
    // unroll, tide/storm panels): measured 29.1 KiB raw / 6.8 KiB gzip.
    // v1.6 reading panes and controls use 1 KiB of the approved +2 KiB CSS allowance.
    // 2026-11-08 v1.6.0 u-polish (operator ruling U5: +2 KiB raw / +0.6 KiB gzip with offsetting deletions):
    // the merged v1.6.0 lanes measured 38.0 KiB raw / 8.6 KiB gzip; one control family and the merges below bring
    // it to 32.9 KiB raw / 8.0 KiB gzip (33,662 / 8,230 B). Cap = the ruling's ceiling. Deleted or merged (each proven unused or
    // overridden by grep over src/ and tests/, or covered by a shared rule): the pre-v1.6 token aliases
    // (--brass --brass-soft --sea --green --red --shadow) and the unused --chart-up; the prefers-reduced-motion
    // block and the 1 ms unroll/sound overrides (.hb-reduced already cuts every transition); the (pointer: coarse)
    // per-component 44 px heights the any-pointer rule already sets; .hb-reading-actions button and its states
    // (now .hb-control); the second .hb-search-field/.hb-results/.hb-search-hint/.hb-mark/.hb-keys/.hb-tabs/
    // .hb-watch/.hb-ledger-body blocks appended by later lanes; the focus-less :focus:not(:focus-visible)
    // rules; the breath's three ::after hides; the duplicate trunc, ellipsis, list-reset, scroll and hover rules;
    // the panel's 68 px bottom padding for the now focus-revealed "Back to harbour controls"; spaces inside
    // token values (custom properties keep their text verbatim).
    // 2026-11-09 UI art director fixes (B1 guide placement, B2 night washes and the active row, N1-N7): 34,323 B raw /
    // 8,348 B gzip (33.5 / 8.2 KiB), inside the same cap.
    // Re-baselined 2026-12-13 for PharosVille 2.0 Archipelago v3 (Phase 4B print-press chart-paper UI: one-row
    // compact header, indigo seal, cartouches, Eight Views watch, woodblock night bridge): measured 40,151 B raw /
    // 9,648 B gzip. Cap = measured + 5%, rounded up.
    // Re-baselined 2026-12-13 for PharosVille 2.1 Wave 1 (Three-Point Nautical HUD: Colophon + Live Dispatch Slip,
    // Archipelago Portolan Strip, Brass Altitude Vernier, 360° Compass Rose, Sun–Moon Astrolabe, interactive Atlas
    // island cartouches, and illuminated folio double-neatline framing): measured 51,521 B raw / 11,559 B gzip.
    // Cap = measured + 5%, rounded up.
    maxRawBytes: 54_098,
    maxGzipBytes: 12_137,
    required: true,
  },
  mountCss: {
    label: "Harbour mount CSS",
    pattern: /^mount-[A-Za-z0-9_-]+\.css$/,
    // 2026-12-17 Phase 4 (tightened after R4-B): splitting SoundPopover.tsx and
    // sound-popover.css out of the mount stylesheet (while keeping shell
    // positioning in mount CSS) net shrank mount-[hash].css from Phase 0C's
    // 52,506 B raw / 11,833 B gzip to 51,934 B raw / 11,744 B gzip
    // (-572 B raw / -89 B gzip; default zlib gzipSync). Tightened from
    // 54,098 / 12,137 B to measured + ~3% raw / ~2.5% gzip (preserving ~300 B
    // gzip headroom, with no shared headroom for lazy stylesheets).
    maxRawBytes: 53_500,
    maxGzipBytes: 12_040,
    required: true,
  },
  audioReverbWorklet: {
    label: "Audio reverb worklet chunk",
    pattern: /^audio-reverb\.worklet-[A-Za-z0-9_-]+\.js$/,
    maxRawBytes: 12_288,
    maxGzipBytes: 5_120,
    required: true,
  },
  audioWorklet: {
    label: "Audio limiter worklet chunk",
    pattern: /^audio-limiter\.worklet-[A-Za-z0-9_-]+\.js$/,
    // 2026-12-17 Phase 2B-C: the lookahead limiter worklet is its own tiny lazy asset beside the
    // audio engine; measured 3,999 B raw / 1,420 B gzip. Cap 4 KiB raw / 2 KiB gzip.
    maxRawBytes: 4_096,
    maxGzipBytes: 2_048,
    required: true,
  },
};

export const aggregateBudgets = {
  // 2026-10-14 Harbour cutover: the Garden Observatory world (974 KiB gzip at
  // its last measurement, cap 1,024) is deleted. The Harbour measured
  // 1,582.4 KiB raw / 484.4 KiB gzip of JS in total (entry + vendor-react +
  // harbour-app + vendor-rendering). Cap = measured + ~20%, earmarked for the
  // remaining P3/P4 polish; the per-chunk caps above are enforced independently.
  // Re-baselined 2026-10-14 after P6-P8: measured 2,444.1 KiB raw / 736.9 KiB
  // gzip in total. Cap = measured + ~11%.
  // Tightened 2026-10-15 (need-for-speed): measured 2,055.2 KiB raw / 658.8 KiB
  // gzip in total. Cap = measured + ~10%.
  // 2026-10-19 (need-for-speed v1.3.0): measured 2,198.0 KiB raw / 698.6 KiB gzip in total; the
  // growth is lazy (detail panels, prelaunch book, planner worker), not first-frame JS.
  // Re-baselined 2026-10-25 (Living Harbour v1.4.0 on Fair Wind v1.3.0): measured 2,408.3 KiB raw /
  // 774.1 KiB gzip in total (incl. the lazy sound and music chunks). Cap = measured + ~10%.
  // Re-baselined 2026-11-09 for Golden Hour v1.8.0: the feature lanes recorded above also grow
  // on-demand panels and the welcome/subject-link chunks. Measured 3,281,891 B raw / 1,017,204 B gzip.
  // Compact client active IDs remove full coin metadata from DetailPanels: re-measured
  // 2,833,754 B raw / 908,869 B gzip; the feature growth above remains included.
  // Re-baselined 2026-11-25 for Limestone and Groves v1.13.0 (Terrain & Vegetation Overhaul):
  // three new lazy world chunks (terrain shader + procedural detail atlas 22.3 kB / 8.8 kB gz,
  // groundcover system + archetypes + shader 33.6 kB / 12.5 kB gz, vegetation system 7.6 kB / 3.4 kB gz)
  // kept harbour-app inside its v1.8.0 cap while moving aggregate Total JS to 3,113,440 B raw /
  // 999,856 B gzip (+100 B over the v1.8.0 gzip cap). Re-baselined to measured + 5%, rounded up.
  // Re-baselined 2026-11-26 for SOTA WebGL2 Water & Harbour Visuals (Phases 0–3):
  // ten lazy WebGL2 engine chunks (seabed 10.4 kB, caustics-pass 9.7 kB, projected-grid 4.9 kB,
  // wake-ribbons 14.3 kB, fft-system 18.6 kB + spectrum 7.9 kB, planar-mirror 5.7 kB, hiz-ssr 20.6 kB,
  // spray-system 15.6 kB, fsr1 10.4 kB, plus ocean-material split) kept entry, harbour-app, DetailPanels,
  // vendor-rendering, CSS, and every first-frame byte cap in scripts/perf/budgets.json inside existing
  // ceilings while moving aggregate Total JS to 3,307,376 B raw / 1,063,272 B gzip. Re-baselined to
  // measured + 5%, rounded up.
  // Re-baselined 2026-12-14 for PharosVille v2.1 Wave 1 (Brand-colored woodblock sails, 6 sail motifs, Titan livery
  // fix, Law 4 night cloth cap, instanced woodblock dome-welded flora on v3, quantized OcclusionBVH v2 with validation):
  // entry, harbour-app, DetailPanels, vendor-rendering, CSS, Total JS gzip (1,093,608 B vs 1,116,436 B cap), and all
  // first-frame byte caps pass inside existing ceilings while aggregate Total JS raw reached 3,473,998 B (+1,253 B over
  // the 2026-11-26 ceiling). Re-baselined maxJsRawBytes to measured + 5%, rounded up; maxJsGzipBytes unchanged.
  // Phase 3 (2026-12-16): retiring dead v2 world/sky/post/life code lowered Total JS to 3,352.8 KiB raw /
  // 1,030.3 KiB gzip (1,055,027 B) even with 43 new frozen obituaries. Tightened downward to measured + ~5%.
  // Re-baselined 2026-12-17 after combining main's audio-enhancement merge (b13117c9, 3,482,213 / 1,100,025 B
  // with operator-approved Audio JS waiver) and the visual-upgrade branch (Phases 0–4): entry (9,268 / 3,930 B),
  // harbour-app (1,200,434 / 396,795 B), DetailPanels, vendor-rendering, mountCss (52,196 / 11,826 B),
  // lazy CSS, audioWorklet, Audio JS (201.2 / 71.3 KiB), woodblock-post (33.32 kB lazy), and all four
  // first-frame/media total ceilings in scripts/perf/budgets.json remain inside their existing caps, while
  // combined aggregate Total JS reached 3,623,482 B raw / 1,151,530 B gzip. Re-baselined to measured + 5%,
  // rounded up.
  maxJsRawBytes: 3_804_657,
  maxJsGzipBytes: 1_209_107,
  // 2026-12-16 Phase 0C: CSS chunks outside the guarded harbour-app-*.css and
  // mount-*.css envelopes are lazy stylesheets (for example a future
  // sound-popover-*.css). They get their own ceiling so lazy CSS cannot spend
  // the mount-*.css headroom.
  maxLazyCssRawBytes: 2_048,
  maxLazyCssGzipBytes: 800,
  // 2026-12-17 Phase 3C audio bundle guard (shared audio chunk + pre-minification isolation).
  // engine/one-third and music/music-clock fold into audio-shared, so the lazy audio graph emits only
  // the five audited chunks below (no separate one-third or music-clock chunk).
  // Measured audio JS chunks (all matching audioJsChunkPattern, no duplicated modules):
  //   ambience 93,251 B raw / 32,756 B gzip
  //   music 77,685 B raw / 26,055 B gzip
  //   audio-shared 9,363 B raw / 4,089 B gzip
  //   feed 20,498 B raw / 8,272 B gzip
  //   audio-limiter.worklet 3,999 B raw / 1,420 B gzip
  // Total measured audio JS = 204,796 B raw / 72,592 B gzip (206,024 / 73,002 B post-Phase 4 R4-A).
  // The Wave 2 150 KB / 50 KB estimate is exceeded by 23 purified clip synths, the 16-file 4-bus
  // engine, 7 movements, 8 voices and the v3/Phase 3 feed, with zero duplicated modules; operator
  // approved this waiver on 2026-12-17. Cap = measured + 5%, rounded up: 215,036 / 76,222 B.
  // The entry (9,268 / 3,931 B) and harbour-app (1,149,989 / 378,808 B) chunks carry zero audio
  // engine modules, and aggregate Total JS (3,482,213 / 1,100,025 B) stays inside 3,525,000 / 1,110,000 B.
  // Re-baselined 2026-12-17 for audio-garden-v2 Phase 1 (7-key chapter harmony & 14 voice-led
  // progressions, stereo unison/chorus pad, 3-layer director, 8-line modulated FDN reverb worklet,
  // lockstep per-layer music sends, rising glass-bronze recovery bloom): measured across all six
  // audited lazy audio chunks (ambience 100,773 / 35,133, music 87,275 / 29,347, feed 20,810 / 8,373,
  // audio-shared 13,308 / 5,523, audio-reverb.worklet 4,234 / 1,947, audio-limiter.worklet 3,857 / 1,410)
  // = 230,257 B raw / 81,733 B gzip (0 B added to entry or harbour-app). Cap = measured + 5%, rounded up.
  // Re-baselined 2026-12-17 for audio-garden-v2 Phase 3 (Option B/C lazy CC0-1.0 hybrid loader,
  // multi-sampled one-shot & crossfaded sustained voice engine, diurnal nature bed crossfading,
  // unified 12 MiB PCM ledger handoff): measured across all six audited lazy audio chunks
  // (ambience 105,653 / 36,902, music 96,598 / 32,479, feed 21,272 / 8,544, audio-shared 18,399 / 7,569,
  // audio-reverb.worklet 4,360 / 1,998, audio-limiter.worklet 3,857 / 1,410) = 250,139 B raw / 88,902 B gzip
  // (0 B added to entry or harbour-app). Cap = measured + 5%, rounded up.
  maxAudioJsRawBytes: 262_646,
  maxAudioJsGzipBytes: 93_348,
};

export const forbiddenBundleChunks = [
  {
    label: "WebGPU renderer chunk",
    pattern: /^(?:three[.-]webgpu|world-renderer-webgpu|garden-beacon-fire-tsl)-[A-Za-z0-9_-]+\.js$/,
  },
];

/** The lazy JS chunks that carry the audio engine (and its worklet/shared-helper chunks). */
export const audioJsChunkPattern = /^(?:ambience|music|feed|audio-shared|audio-limiter\.worklet|audio-reverb\.worklet)-[A-Za-z0-9_-]+\.js$/;

/**
 * Core audio-engine markers that must stay out of the entry, Harbour app, mount and KeyList chunks.
 * Every marker is a string literal that survives Terser identifier mangling in the built audio chunks.
 */
export const forbiddenCoreAudioMarkers = [
  "registerProcessor",
  "pharos-lookahead-limiter",
  "audio-limiter.worklet",
  "pharos-fdn-reverb",
  "audio-reverb.worklet",
  "rain-stone-garden",
  "pine-wind-mole",
  "snow-stillness",
  "layer-c-water",
];
