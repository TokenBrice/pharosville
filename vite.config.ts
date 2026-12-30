import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import MagicString from "magic-string";
import { fileURLToPath, URL } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import type { OutputBundle, OutputChunk } from "rollup";
import { onRequest as pharosVilleApiProxy } from "./functions/api/[[path]]";
// @ts-expect-error The shared bundle budgets ship without TypeScript declarations.
import { audioJsChunkPattern } from "./scripts/bundle-budgets.mjs";
import { resolveLocalPharosEnv } from "./scripts/pharosville/local-api-env.mjs";
import { glslComments } from "./scripts/vite/glsl-comments";
import { staticDataProjections } from "./scripts/vite/static-data-plugin";
import { posterVariantDev } from "./scripts/vite/poster-variant-plugin";

const root = fileURLToPath(new URL(".", import.meta.url));
const pharosVilleDesktopChunkName = "harbour-app";
const immutableAssetUrlRE = /\/harbour\/_immutable\/[a-f0-9]{24}\/[^\s"'<>,]+/g;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Rewrite registered public URLs to their immutable hashed copies on the final HTML. Vite resolves
 * public-asset placeholders in its own generateBundle after transformIndexHtml post hooks, so the
 * rewrite runs once on the emitted asset. URLs already under /harbour/_immutable/ are protected
 * before the single-pass replacement so no URL is ever prefixed twice.
 */
export function rewriteImmutableHtml(html: string, urls: Record<string, string>): string {
  const keys = Object.keys(urls);
  if (!keys.length) return html;
  const preserved: string[] = [];
  const shielded = html.replace(immutableAssetUrlRE, (url) => {
    preserved.push(url);
    return `__PV_IMMUTABLE_SHIELD_${preserved.length - 1}__`;
  });
  const pattern = new RegExp(keys.sort((a, b) => b.length - a.length).map(escapeRegExp).join("|"), "g");
  const rewritten = shielded.replace(pattern, (match) => urls[match] ?? match);
  return rewritten.replace(/__PV_IMMUTABLE_SHIELD_(\d+)__/g, (_match, index: string) => preserved[Number(index)] ?? "");
}

/**
 * The built HTML must contain neither an unhashed /harbour/ asset (poster, font, CSS, manifest, …) nor a nested
 * /harbour/_immutable/ URL.
 */
export function assertImmutableHtml(html: string): void {
  for (const url of html.match(immutableAssetUrlRE) ?? []) {
    const nested = (url.match(/_immutable\//g)?.length ?? 0) > 1;
    if (nested || !/^\/harbour\/_immutable\/[a-f0-9]{24}\//.test(url)) {
      throw new Error(`${nested ? "Double-prefixed" : "Malformed"} immutable asset URL in built HTML: ${url}`);
    }
  }
  const unhashedHtml = html.replace(immutableAssetUrlRE, "");
  const unhashedPoster = unhashedHtml.match(/\/harbour\/poster-[^\s"'<>,]+/);
  if (unhashedPoster) throw new Error(`Unhashed poster URL in built HTML: ${unhashedPoster[0]}`);
  const unhashedAsset = unhashedHtml.match(/\/harbour\/[^\s"'<>,]+/);
  if (unhashedAsset) throw new Error(`Unhashed harbour asset URL in built HTML: ${unhashedAsset[0]}`);
}

function localPharosVilleApiProxy(env: { PHAROS_API_BASE?: string; PHAROS_API_KEY?: string }): Plugin {
  return {
    name: "local-pharosville-api-proxy",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/")) {
          next();
          return;
        }

        try {
          const host = req.headers.host ?? "localhost";
          const validator = req.headers["if-none-match"];
          const request = new Request(new URL(req.url, `http://${host}`), {
            ...(validator ? { headers: { "if-none-match": validator } } : {}),
            ...(req.method !== undefined ? { method: req.method } : {}),
          });
          const response = await pharosVilleApiProxy({
            request,
            env,
            params: { path: req.url.split("?")[0].split("/").slice(2) },
          });

          res.statusCode = response.status;
          res.statusMessage = response.statusText;
          response.headers.forEach((value, key) => res.setHeader(key, value));
          // Preserve the Pages Function's 404/405 checks before giving local setup advice.
          if (response.status === 500 && !env.PHAROS_API_KEY?.trim()) {
            res.end(JSON.stringify({
              error: "Local PharosVille API proxy is not configured",
              hint: "Set PHAROS_API_KEY in .env.local, main worktree .env.local, or .git/pharosville.env.local.",
            }));
            return;
          }
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (error) {
          server.config.logger.error(error instanceof Error ? error.stack ?? error.message : String(error));
          res.statusCode = 500;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ error: "Local PharosVille API proxy failed" }));
        }
      });
    },
  };
}

/** Identity comes from the serving process, never a preview CLI label or another checkout. */
function localCheckoutIdentity(): Plugin {
  return {
    name: "local-pharosville-checkout-identity",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/__pharosville/checkout") { next(); return; }
        res.setHeader("content-type", "application/json");
        res.setHeader("cache-control", "no-store");
        if (req.method !== "GET") { res.statusCode = 405; res.end(); return; }
        try {
          const servingRoot = realpathSync(root);
          const git = (args: string[]) => execFileSync("git", args, { cwd: servingRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
          const allowed = (path: string) => !path.split("/").some((part) => part.startsWith(".env"));
          const entries = git(["status", "--porcelain", "-z"]).split("\0");
          const dirtyPaths: string[] = [];
          for (let index = 0; index < entries.length; index++) {
            const entry = entries[index];
            if (!entry) continue;
            const path = entry.slice(3);
            if (allowed(path)) dirtyPaths.push(path);
            if (/[RC]/.test(entry.slice(0, 2))) {
              const previous = entries[++index];
              if (previous && allowed(previous)) dirtyPaths.push(previous);
            }
          }
          const sources = git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split("\0")
            .filter((path) => path && allowed(path) && (/^(src|shared|public|functions|scripts\/vite)\//.test(path)
              || ["data/brand-colors.json", "data/logos.json", "index.html", "vite.config.ts", "package.json", "package-lock.json"].includes(path))).sort();
          const digest = createHash("sha256");
          for (const path of sources) {
            try {
              const bytes = readFileSync(resolve(servingRoot, path));
              digest.update(`${path}\0${bytes.byteLength}\0`); digest.update(bytes);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
              digest.update(`${path}\0missing\0`);
            }
          }
          res.end(JSON.stringify({ root: servingRoot, commit: git(["rev-parse", "HEAD"]).trim(),
            dirtyPaths: [...new Set(dirtyPaths)].sort(), sourceHash: digest.digest("hex") }));
        } catch {
          res.statusCode = 503; res.end(JSON.stringify({ error: "Serving checkout identity unavailable." }));
        }
      });
    },
  };
}

function desktopChunkModulePreload(): Plugin {
  type Registry = {
    urls: Record<string, string>;
    models: Record<string, { url: string; entry?: string }>;
    files: { url: string }[];
    preloads: { url: string; fetchpriority?: string }[];
  };
  let staging = "";
  let outDir = resolve(root, "dist");
  let registry: Registry = { urls: {}, models: {}, preloads: [], files: [] };
  function clearStaging() {
    if (staging) rmSync(staging, { recursive: true, force: true });
    staging = "";
  }
  return {
    name: "pharosville-desktop-chunk-modulepreload",
    apply: "build",
    enforce: "pre",
    config() {
      staging = mkdtempSync(resolve(tmpdir(), "pv-assets-"));
      try {
        execFileSync(process.execPath, [resolve(root, "scripts/harbour/build-asset-registry.mjs"), "--output", staging], { stdio: "inherit" });
        registry = JSON.parse(readFileSync(resolve(staging, "asset-registry.json"), "utf8")) as Registry;
        // Only the lazy loader needs the audio manifest. Keep the full registry for rewriting and pruning.
        const eagerUrls = Object.fromEntries(Object.entries(registry.urls).filter(([url]) => !url.startsWith("/harbour/audio/")));
        return { define: { __PV_ASSET_REGISTRY__: JSON.stringify({ urls: eagerUrls, models: registry.models }) } };
      } catch (error) {
        clearStaging();
        throw error;
      }
    },
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    buildStart() {
      for (const file of registry.files) this.emitFile({
        type: "asset", fileName: file.url.slice(1), source: readFileSync(resolve(staging, `.${file.url}`)),
      });
      this.emitFile({ type: "asset", fileName: "asset-registry.json", source: readFileSync(resolve(staging, "asset-registry.json")) });
    },
    transform(source, id) {
      // Direct texture/JSON/poster/font consumers use the very same generated URL table as AssetStore.
      // GLB keys are deliberately not rewritten: they identify intact entries in the scoped packs.
      if (!id.startsWith(resolve(root, "src") + "/") || !/\.(?:tsx?|css)$/.test(id)) return null;
      const code = new MagicString(source);
      for (const [from, to] of Object.entries(registry.urls)) code.replaceAll(from, to);
      return code.hasChanged() ? {
        code: code.toString(),
        map: code.generateMap({ source: id, includeContent: true, hires: true }),
      } : null;
    },
    closeBundle: clearStaging,
    writeBundle: {
      order: "post",
      handler() {
        const removed = pruneDeployBloat(outDir, registry);
        if (removed.files > 0) {
          console.log(`[assets] pruned ${removed.files} deploy-only files (${(removed.bytes / 1024 / 1024).toFixed(1)} MiB) from dist/`);
        }
      },
    },
    transformIndexHtml: { order: "post", handler(_html, context) {
      const bundle = context.bundle;
      if (!bundle) return [];

      const desktopChunk = Object.values(bundle).find((entry): entry is OutputChunk => (
        isOutputChunk(entry)
        && entry.isDynamicEntry
        && entry.name === pharosVilleDesktopChunkName
      ));
      if (!desktopChunk) {
        throw new Error(`Missing dynamic ${pharosVilleDesktopChunkName} chunk for desktop modulepreload.`);
      }

      const reactEntry = Object.values(bundle).find((entry): entry is OutputChunk => (
        isOutputChunk(entry) && entry.isDynamicEntry && entry.name === "react-entry"
      ));
      if (!reactEntry) throw new Error("Missing admitted React entry for desktop modulepreload.");
      const preloads = desktopChunkPreloadTags(bundle, desktopChunk, reactEntry);
      if (!preloads.some((tag) => tag.attrs["data-pv-preload"] === "modulepreload")) {
        throw new Error(`No modulepreload targets collected for ${pharosVilleDesktopChunkName}.`);
      }
      return { html: _html, tags: [...preloads, ...desktopFirstFramePreloads(bundle, registry)] };
    } },
    // Vite resolves public-asset placeholders after transformIndexHtml post hooks; hash the final HTML here.
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        assertCemeteryIsolation(bundle);
        for (const entry of Object.values(bundle)) {
          if (entry.type !== "asset" || !entry.fileName.endsWith(".html")) continue;
          const source = typeof entry.source === "string" ? entry.source : new TextDecoder().decode(entry.source);
          const html = rewriteImmutableHtml(source, registry.urls);
          assertImmutableHtml(html);
          entry.source = html;
        }
      },
    },
  };
}

const cemeteryNarrativesId = "\0virtual:pharosville-cemetery-narratives";

/** Follow static imports only. DetailPanels may still load the full book on demand. */
function assertCemeteryIsolation(bundle: OutputBundle) {
  const roots = new Set(["index", "react-entry", pharosVilleDesktopChunkName]);
  const seen = new Set<string>();
  function visit(chunk: OutputChunk) {
    if (seen.has(chunk.fileName)) return;
    seen.add(chunk.fileName);
    if (chunk.name === "cemetery-narratives" || chunk.moduleIds.includes(cemeteryNarrativesId)) {
      throw new Error("Desktop startup statically imports cemetery-narratives via " + chunk.fileName);
    }
    for (const file of chunk.imports) {
      const dependency = bundle[file];
      if (dependency && isOutputChunk(dependency)) visit(dependency);
    }
  }
  for (const entry of Object.values(bundle)) {
    if (isOutputChunk(entry) && roots.has(entry.name)) visit(entry);
  }
}

const mountedAudioUiModules = new Set([
  "controller.ts",
  "legend.ts",
  "SoundToggle.tsx",
  "SoundPopover.tsx",
  "sound-toggle.css",
  "sound-popover.css",
]);

/**
 * True for every module under `src/harbour/audio/` except the mounted sound UI surface
 * (controller, legend, SoundToggle/SoundPopover and their stylesheets). Core engine, bank, synth,
 * feed and music modules may only live in lazy audio chunks, never in index/harbour-app/mount.
 */
export function isCoreAudioModuleId(id: string): boolean {
  const match = id.replace(/\\/g, "/").match(/(?:^|\/)src\/harbour\/audio\/(.+)$/);
  if (!match) return false;
  const relativePath = match[1]!.split("?")[0]!;
  return !mountedAudioUiModules.has(relativePath);
}

/** `assets/<name>` directly, with a name the Audio JS budget counts (scripts/bundle-budgets.mjs owns the list). */
const isAudioChunkFile = (fileName: string): boolean =>
  fileName.startsWith("assets/") && audioJsChunkPattern.test(fileName.slice("assets/".length));

/**
 * Build-only guard over Rollup's rendered module graph (immune to Terser identifier mangling):
 * any core audio module must live in one of the eight audited lazy audio chunks, so neither the
 * entry/Harbour/mount chunks nor an unlisted audio chunk can escape the Audio JS budget.
 */
export function enforceCoreAudioIsolation(): Plugin {
  return {
    name: "pharosville-enforce-core-audio-isolation",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        const coreAudioModules = output.moduleIds.filter(isCoreAudioModuleId);
        if (coreAudioModules.length > 0 && !isAudioChunkFile(output.fileName)) {
          this.error(
            `Core audio module(s) landed in unlisted JS chunk ${output.fileName}: ${coreAudioModules.join(", ")}. ` +
              "Keep audio engine/bank/synth/feed/music modules in the eight audited audio chunks " +
              "(ambience, music, feed, audio-shared, audio-limiter.worklet, audio-reverb.worklet, sounding-stone, unplayed-names) so the Audio JS cap covers them.",
          );
        }
      }
    },
  };
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

/**
 * Production deploy bloat that must stay in `public/` for dev and the sync workflow but is never fetched from
 * the built site:
 * - mapped logo originals whose exact `.lossless.webp` alternate exists (plus the build-time-only lossless map);
 * - dev-only `.glb.gz` siblings (production reads hashed Brotli packs/GLBs);
 * - raw un-hashed `/harbour/...` copies whose URL is mapped by the asset registry (URLs are rewritten, models
 *   resolve to packed or hashed transports; the Vite transformer only rewrites `urls`, never raw GLB keys).
 * Everything else (unmapped PNG/JPG fallbacks, SVGs, `.lossless.webp`, cemetery logos, `_immutable/` files) stays.
 */
function pruneDeployBloat(dist: string, registry: {
  urls: Record<string, string>;
  models: Record<string, { url: string; entry?: string }>;
}): { files: number; bytes: number } {
  const rootDir = resolve(dist);
  const removed = new Set<string>();
  let bytes = 0;
  const insideDist = (url: string): string | null => {
    if (typeof url !== "string" || !url.startsWith("/") || url.includes("\\") || url.split("/").includes("..")) return null;
    const file = resolve(rootDir, `.${url}`);
    return file.startsWith(rootDir + sep) ? file : null;
  };
  const remove = (file: string | null) => {
    if (!file || removed.has(file) || !existsSync(file)) return;
    bytes += statSync(file).size;
    rmSync(file, { force: true });
    removed.add(file);
  };

  // Mapped logo originals: delete only sources whose exact WebP alternate exists in the built dist.
  const losslessPath = insideDist("/logos/lossless.json");
  if (losslessPath && existsSync(losslessPath)) {
    const map = JSON.parse(readFileSync(losslessPath, "utf8")) as Record<string, string>;
    for (const [source, target] of Object.entries(map)) {
      if (typeof source !== "string" || typeof target !== "string") continue;
      if (!/^\/(?:logos|chains)\/[^/]+\.(?:png|jpe?g|webp)$/i.test(source)) continue;
      const targetPath = insideDist(target);
      if (!targetPath || !existsSync(targetPath)) continue;
      remove(insideDist(source));
    }
    // Statically imported into the bundle at build time; nothing fetches /logos/lossless.json at runtime.
    remove(losslessPath);
  }

  // Development fetches `.glb.gz`; production loads hashed Brotli transports.
  for (const file of listFiles(resolve(rootDir, "harbour"))) {
    if (file.endsWith(".glb.gz")) remove(file);
  }

  // Raw un-hashed copies of every registry-mapped GLB model and URL (manifests, posters, textures, binaries, …).
  for (const url of [...Object.keys(registry.models), ...Object.keys(registry.urls)]) {
    if (!url.startsWith("/harbour/") || url.startsWith("/harbour/_immutable/")) continue;
    remove(insideDist(url));
  }
  return { files: removed.size, bytes };
}

const harbourLayoutSource = "src/harbour/data/layout.json";

/**
 * The bytes the world's first frame waits on. The React-free bootstrap activates these hints only
 * after physical-screen AND viewport admission; CSS media alone can leak world requests under zoom.
 * as=fetch + crossorigin (anonymous) matches the engine's default fetch().
 */
function desktopFirstFramePreloads(bundle: OutputBundle, registry: { preloads: { url: string; fetchpriority?: string }[] }) {
  const layout = Object.values(bundle).find((entry) => (
    entry.type === "asset" && entry.originalFileNames.some((name) => name.endsWith(harbourLayoutSource))
  ));
  if (!layout) throw new Error(`Missing ${harbourLayoutSource} asset for the first-frame preloads.`);
  return [{ url: `/${layout.fileName}` }, ...registry.preloads].map((entry) => ({
    tag: "link",
    attrs: {
      "data-pv-preload": "preload", as: "fetch", crossorigin: "anonymous",
      href: entry.url,
      ...("fetchpriority" in entry ? { fetchpriority: entry.fetchpriority } : {}),
    },
    injectTo: "head" as const,
  }));
}

function isOutputChunk(entry: OutputBundle[string]): entry is OutputChunk {
  return entry.type === "chunk";
}

export interface HeadLinkTag {
  tag: "link";
  attrs: Record<string, string>;
  injectTo: "head";
}

/**
 * Collect every world chunk the admitted app needs — both static JS imports and their imported CSS —
 * starting from the two dynamic entries. The HTML entry chunk itself is already loaded by the bootstrap
 * script, so it is never repeated as a preload hint.
 */
export function desktopChunkPreloadTags(bundle: OutputBundle, ...chunks: OutputChunk[]): HeadLinkTag[] {
  const scripts: string[] = [];
  const styles: string[] = [];
  const seenChunks = new Set<string>();
  const seenStyles = new Set<string>();
  const visit = (fileName: string) => {
    if (seenChunks.has(fileName)) return;
    seenChunks.add(fileName);
    const entry = bundle[fileName];
    if (!entry || !isOutputChunk(entry) || entry.isEntry) return;
    scripts.push(fileName);
    for (const cssFileName of entry.viteMetadata?.importedCss ?? []) {
      if (seenStyles.has(cssFileName)) continue;
      seenStyles.add(cssFileName);
      styles.push(cssFileName);
    }
    for (const importedFileName of entry.imports) visit(importedFileName);
  };
  for (const chunk of chunks) visit(chunk.fileName);
  return [
    ...scripts.map((fileName) => ({
      tag: "link" as const,
      attrs: { "data-pv-preload": "modulepreload", href: `/${fileName}` },
      injectTo: "head" as const,
    })),
    ...styles.map((fileName) => ({
      tag: "link" as const,
      attrs: { "data-pv-preload": "preload", as: "style", crossorigin: "anonymous", href: `/${fileName}` },
      injectTo: "head" as const,
    })),
  ];
}

export default defineConfig(({ mode }) => {
  const env = resolveLocalPharosEnv(root, loadEnv(mode, root, "PHAROS_API_"));

  return {
    plugins: [
      staticDataProjections(),
      glslComments(),
      posterVariantDev(),
      localCheckoutIdentity(),
      localPharosVilleApiProxy(env),
      desktopChunkModulePreload(),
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
