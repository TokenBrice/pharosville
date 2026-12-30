// Per-chunk and aggregate bundle caps checked by `npm run check:bundle-size` (default zlib gzip level;
// `scripts/perf/first-frame-bytes.mjs` separately uses gzip-9 / Brotli-11 for the network frontier).
// For prior re-baseline history, run `git log -p scripts/bundle-budgets.mjs`.

export const bundleBudgets = {
  entry: {
    label: "entry chunk",
    pattern: /^index-[A-Za-z0-9_-]+\.js$/,
    // Measured 9,327 B raw / 4,022 B gzip; cap keeps the pre-React viewport-gate shell tiny.
    maxRawBytes: 10 * 1024,
    maxGzipBytes: 4 * 1024,
    required: true,
  },
  desktop: {
    label: "Harbour lazy chunk",
    pattern: /^harbour-app-[A-Za-z0-9_-]+\.js$/,
    // Measured 1,167,072 B raw / 389,509 B gzip after the Track 4 dead-code retirement (+~2%).
    maxRawBytes: 1_190_000,
    maxGzipBytes: 397_000,
    required: true,
  },
  detailPanels: {
    label: "Detail panels lazy chunk",
    pattern: /^DetailPanels-[A-Za-z0-9_-]+\.js$/,
    // Measured 127,151 B raw / 39,000 B gzip after the campaign (+~2%): the Track 2 fixes keep gzip above the old 38,000 cap.
    maxRawBytes: 130_000,
    maxGzipBytes: 39_800,
    required: true,
  },
  renderer: {
    label: "Three.js renderer chunk",
    pattern: /^vendor-rendering-[A-Za-z0-9_-]+\.js$/,
    // Measured 755,422 B raw / 186,619 B gzip (+~5%); three r186 + postprocessing.
    maxRawBytes: 794_000,
    maxGzipBytes: 196_000,
    required: true,
  },
  css: {
    label: "Harbour CSS",
    pattern: /^harbour-app-[A-Za-z0-9_-]+\.css$/,
    // Measured 1,217 B raw / 598 B gzip: the app shell only. The interface's stylesheet is mountCss below.
    maxRawBytes: 2_048,
    maxGzipBytes: 800,
    required: true,
  },
  mountCss: {
    label: "Harbour mount CSS",
    pattern: /^mount-[A-Za-z0-9_-]+\.css$/,
    // Measured 52,511 B raw / 11,926 B gzip (+~2% raw / ~1% gzip); excludes lazy stylesheets.
    maxRawBytes: 53_500,
    maxGzipBytes: 12_040,
    required: true,
  },
  audioReverbWorklet: {
    label: "Audio reverb worklet chunk",
    pattern: /^audio-reverb\.worklet-[A-Za-z0-9_-]+\.js$/,
    // Measured 4,901 B raw / 2,180 B gzip; cap 12 KiB raw / 5 KiB gzip for lazy FDN reverb worklet.
    maxRawBytes: 12_288,
    maxGzipBytes: 5_120,
    required: true,
  },
  audioWorklet: {
    label: "Audio limiter worklet chunk",
    pattern: /^audio-limiter\.worklet-[A-Za-z0-9_-]+\.js$/,
    // Measured 3,891 B raw / 1,426 B gzip; cap 4 KiB raw / 2 KiB gzip for lazy lookahead limiter worklet.
    maxRawBytes: 4_096,
    maxGzipBytes: 2_048,
    required: true,
  },
};

export const aggregateBudgets = {
  // Measured 3,903,089 B raw / 1,268,895 B gzip (+5%, rounded up); all emitted JS chunks combined.
  maxJsRawBytes: 4_100_000,
  maxJsGzipBytes: 1_333_000,
  // Dedicated cap for lazy stylesheets outside harbour-app/mount CSS (e.g. sound-popover).
  maxLazyCssRawBytes: 2_048,
  maxLazyCssGzipBytes: 800,
  // Measured 270,647 B raw / 97,828 B gzip (+~2% raw / ~0.6% gzip) across the eight lazy audio chunks.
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
