// Per-chunk and aggregate bundle caps checked by `npm run check:bundle-size` (default zlib gzip level;
// `scripts/perf/first-frame-bytes.mjs` separately uses gzip-9 / Brotli-11 for the network frontier).
// For prior re-baseline history, run `git log -p scripts/bundle-budgets.mjs`.

export const bundleBudgets = {
  entry: {
    label: "entry chunk",
    pattern: /^index-[A-Za-z0-9_-]+\.js$/,
    // Measured 9,268 B raw / 3,931 B gzip; cap keeps the pre-React viewport-gate shell tiny.
    maxRawBytes: 10 * 1024,
    maxGzipBytes: 4 * 1024,
    required: true,
  },
  desktop: {
    label: "Harbour lazy chunk",
    pattern: /^harbour-app-[A-Za-z0-9_-]+\.js$/,
    // Temporary Track 2 bug-fix headroom; tightened below pre-campaign caps after Track 3/4 dead-code retirement.
    maxRawBytes: 1_225_000,
    maxGzipBytes: 408_000,
    required: true,
  },
  detailPanels: {
    label: "Detail panels lazy chunk",
    pattern: /^DetailPanels-[A-Za-z0-9_-]+\.js$/,
    // Temporary Track 2 bug-fix headroom; tightened below pre-campaign caps after Track 3/4 dead-code retirement.
    maxRawBytes: 135_000,
    maxGzipBytes: 40_000,
    required: true,
  },
  renderer: {
    label: "Three.js renderer chunk",
    pattern: /^vendor-rendering-[A-Za-z0-9_-]+\.js$/,
    // Measured 769,782 B raw / 189,601 B gzip (+~16%); three r186 + postprocessing.
    maxRawBytes: 870 * 1024,
    maxGzipBytes: 215 * 1024,
    required: true,
  },
  css: {
    label: "Harbour CSS",
    pattern: /^harbour-app-[A-Za-z0-9_-]+\.css$/,
    // Measured 274 B raw / 203 B gzip: the app shell only. The interface's stylesheet is mountCss below.
    maxRawBytes: 2_048,
    maxGzipBytes: 800,
    required: true,
  },
  mountCss: {
    label: "Harbour mount CSS",
    pattern: /^mount-[A-Za-z0-9_-]+\.css$/,
    // Measured 51,934 B raw / 11,744 B gzip (+~3% raw / ~2.5% gzip); excludes lazy stylesheets.
    maxRawBytes: 53_500,
    maxGzipBytes: 12_040,
    required: true,
  },
  audioReverbWorklet: {
    label: "Audio reverb worklet chunk",
    pattern: /^audio-reverb\.worklet-[A-Za-z0-9_-]+\.js$/,
    // Measured 4,360 B raw / 1,998 B gzip; cap 12 KiB raw / 5 KiB gzip for lazy FDN reverb worklet.
    maxRawBytes: 12_288,
    maxGzipBytes: 5_120,
    required: true,
  },
  audioWorklet: {
    label: "Audio limiter worklet chunk",
    pattern: /^audio-limiter\.worklet-[A-Za-z0-9_-]+\.js$/,
    // Measured 3,857 B raw / 1,410 B gzip; cap 4 KiB raw / 2 KiB gzip for lazy lookahead limiter worklet.
    maxRawBytes: 4_096,
    maxGzipBytes: 2_048,
    required: true,
  },
};

export const aggregateBudgets = {
  // Measured ~3,970,000 B raw / ~1,286,000 B gzip (+5%, rounded up; v3 Phase 1-3 lazy shaders/audio/UI/Prism/Tide-Stone/Rolls); all emitted JS chunks combined.
  maxJsRawBytes: 4_170_000,
  maxJsGzipBytes: 1_350_000,
  // Dedicated cap for lazy stylesheets outside harbour-app/mount CSS (e.g. sound-popover).
  maxLazyCssRawBytes: 2_048,
  maxLazyCssGzipBytes: 800,
  // Measured 263,782 B raw / 93,696 B gzip (+5%, rounded up; v3 Phase 1 Genius Loci, on-deck follow, By Ear auditions) across the eight lazy audio chunks.
  maxAudioJsRawBytes: 277_000,
  maxAudioJsGzipBytes: 98_400,
};

export const forbiddenBundleChunks = [
  {
    label: "WebGPU renderer chunk",
    pattern: /^(?:three[.-]webgpu|world-renderer-webgpu|garden-beacon-fire-tsl)-[A-Za-z0-9_-]+\.js$/,
  },
];

/** The lazy JS chunks that carry the audio engine (and its worklet/shared-helper/ritual chunks). */
export const audioJsChunkPattern = /^(?:ambience|music|feed|audio-shared|audio-limiter\.worklet|audio-reverb\.worklet|sounding-stone|unplayed-names)-[A-Za-z0-9_-]+\.js$/;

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
