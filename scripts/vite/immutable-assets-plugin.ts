import type { Plugin } from "vite";
import MagicString from "magic-string";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import type { OutputBundle, OutputChunk } from "rollup";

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

export function desktopChunkModulePreload(root: string): Plugin {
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

export const cemeteryNarrativesId = "\0virtual:pharosville-cemetery-narratives";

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
