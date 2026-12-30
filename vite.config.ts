import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { enforceCoreAudioIsolation } from "./scripts/vite/audio-isolation-plugin";
import { cemeteryNarrativesId, desktopChunkModulePreload } from "./scripts/vite/immutable-assets-plugin";
import { localProjectPlugins } from "./scripts/vite/local-dev-plugins";

export { enforceCoreAudioIsolation, isCoreAudioModuleId } from "./scripts/vite/audio-isolation-plugin";
export {
  assertImmutableHtml,
  desktopChunkPreloadTags,
  type HeadLinkTag,
  rewriteImmutableHtml,
} from "./scripts/vite/immutable-assets-plugin";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => {
  return {
    plugins: [
      ...localProjectPlugins(root, mode),
      desktopChunkModulePreload(root),
      enforceCoreAudioIsolation(),
      react(),
    ],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
        "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
      },
    },
    ...(mode === "production"
      ? { esbuild: { drop: ["debugger" as const], pure: ["console.warn", "console.debug"] } }
      : {}),
    build: {
      target: "es2022",
      outDir: "dist",
      minify: "terser",
      terserOptions: {
        compress: {
          passes: 2,
        },
      },
      // Route-specific budgets are enforced by scripts/check-bundle-size.mjs.
      // Keep Vite's generic warning quiet unless a chunk exceeds the guarded budget envelope.
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalizedId = id.replace(/\\/g, "/");
            // Shared audio-only helpers (engine filters/hybrid-loader/mix/one-third/rng/spatial, the synth kit with
            // its voice and bake primitives, the music clock and the layout's sound geometry), imported exclusively
            // by the lazy ambience/music/feed entries.
            // Naming the shared chunk keeps it accounted once in audioJsChunkPattern and never in
            // index/harbour-app/mount.
            if (/\/src\/harbour\/audio\/(?:engine\/(?:filters|hybrid-loader|mix|one-third|rng|spatial)|synth\/(?:bake|kit|voice)|music\/music-clock|spatial-layout)\.ts(?:\?|$)/.test(normalizedId)) {
              return "audio-shared";
            }
            if (normalizedId.includes("/node_modules/react/") || normalizedId.includes("/node_modules/react-dom/")) {
              return "vendor-react";
            }
            if (normalizedId.includes("/node_modules/three/") || normalizedId.includes("/node_modules/postprocessing/")) {
              return "vendor-rendering";
            }
            // DetailPanels owns the full narrative books; keep raw JSON/prose tables in their own
            // lazy chunks so compact virtual projections and full obituaries never bloat DetailPanels.
            if (normalizedId.includes("/src/harbour/data/prelaunch.json")) {
              return "prelaunch";
            }
            if (normalizedId === "\0virtual:pharosville-cemetery") {
              return "cemetery-summary";
            }
            if (normalizedId === cemeteryNarrativesId) {
              return "cemetery-narratives";
            }
            return undefined;
          },
        },
      },
    },
  };
});
