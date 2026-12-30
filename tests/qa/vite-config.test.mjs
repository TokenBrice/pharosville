import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { rollup } from "rollup";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildArrivalShellCss } from "../../scripts/harbour/build-asset-registry.mjs";
import { resolveLocalPharosEnv } from "../../scripts/pharosville/local-api-env.mjs";
import { PHAROSVILLE_PROJECTION_EPOCH } from "../../shared/lib/pharosville-endpoint-registry";
import viteConfig, {
  assertImmutableHtml,
  desktopChunkPreloadTags,
  enforceCoreAudioIsolation,
  isCoreAudioModuleId,
  rewriteImmutableHtml,
} from "../../vite.config";

vi.mock("../../scripts/pharosville/local-api-env.mjs", () => ({ resolveLocalPharosEnv: vi.fn(() => ({})) }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function plugin(name) {
  return viteConfig({ mode: "test" }).plugins.find((entry) => entry.name === name);
}

const desktopPlugin = () => plugin("pharosville-desktop-chunk-modulepreload");

it("resolves projections and the local API environment from the config root in a nested working directory", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  vi.spyOn(process, "cwd").mockReturnValue(join(root, "tests"));
  const projections = plugin("pharosville-static-data-projections");
  expect(projections.resolveId(join(root, "shared/data/dead-stablecoins.json")))
    .toBe("\0virtual:pharosville-cemetery-narratives");
  expect(resolveLocalPharosEnv).toHaveBeenLastCalledWith(root, expect.any(Object));
});

const hash = "0123456789abcdef01234567";
const dayAvif = `/harbour/_immutable/${hash}/harbour/poster-960.avif`;
const dayAvifLarge = `/harbour/_immutable/${hash}/harbour/poster-1600.avif`;
const dayWebp = `/harbour/_immutable/${hash}/harbour/poster-960.webp`;
const dayWebpLarge = `/harbour/_immutable/${hash}/harbour/poster-1600.webp`;
const nightAvif = `/harbour/_immutable/${hash}/harbour/poster-night-960.avif`;
const nightAvifLarge = `/harbour/_immutable/${hash}/harbour/poster-night-1600.avif`;
const nightWebp = `/harbour/_immutable/${hash}/harbour/poster-night-960.webp`;
const nightWebpLarge = `/harbour/_immutable/${hash}/harbour/poster-night-1600.webp`;
const manifestUrl = `/harbour/_immutable/${hash}/harbour/civic/manifest.json`;

const urls = {
  "/harbour/poster-960.avif": dayAvif,
  "/harbour/poster-1600.avif": dayAvifLarge,
  "/harbour/poster-960.webp": dayWebp,
  "/harbour/poster-1600.webp": dayWebpLarge,
  "/harbour/poster-night-960.avif": nightAvif,
  "/harbour/poster-night-1600.avif": nightAvifLarge,
  "/harbour/poster-night-960.webp": nightWebp,
  "/harbour/poster-night-1600.webp": nightWebpLarge,
  "/harbour/civic/manifest.json": manifestUrl,
};

describe("immutable HTML asset rewrite", () => {
  it("maps daytime and nighttime poster candidates once across preload, source, img and data-pv-night", () => {
    const html = [
      `<link rel="preload" as="image" type="image/avif" imagesrcset="/harbour/poster-960.avif 960w, /harbour/poster-1600.avif 1600w" data-pv-night="/harbour/poster-night-960.avif 960w, /harbour/poster-night-1600.avif 1600w" imagesizes="100vw">`,
      `<source type="image/avif" srcset="/harbour/poster-960.avif 960w, /harbour/poster-1600.avif 1600w" data-pv-night="/harbour/poster-night-960.avif 960w, /harbour/poster-night-1600.avif 1600w">`,
      `<source type="image/webp" srcset="/harbour/poster-960.webp 960w, /harbour/poster-1600.webp 1600w" data-pv-night="/harbour/poster-night-960.webp 960w, /harbour/poster-night-1600.webp 1600w">`,
      `<img src="/harbour/poster-1600.webp" data-pv-night="/harbour/poster-night-1600.webp">`,
    ].join("\n");
    const out = rewriteImmutableHtml(html, urls);
    expect(out).toContain(`imagesrcset="${dayAvif} 960w, ${dayAvifLarge} 1600w"`);
    expect(out).toContain(`data-pv-night="${nightAvif} 960w, ${nightAvifLarge} 1600w"`);
    expect(out).toContain(`srcset="${dayWebp} 960w, ${dayWebpLarge} 1600w"`);
    expect(out).toContain(`data-pv-night="${nightWebp} 960w, ${nightWebpLarge} 1600w"`);
    expect(out).toContain(`src="${dayWebpLarge}"`);
    expect(out).toContain(`data-pv-night="${nightWebpLarge}"`);
    expect(() => assertImmutableHtml(out)).not.toThrow();
  });

  it("does not re-prefix an immutable URL whose tail matches a registry key", () => {
    const html = `<link data-pv-preload="preload" href="${manifestUrl}"><img src="/harbour/poster-1600.webp">`;
    const out = rewriteImmutableHtml(html, urls);
    expect(out).toContain(`href="${manifestUrl}"`);
    expect(out).toContain(`src="${dayWebpLarge}"`);
    expect(out.split("_immutable/").length - 1).toBe(2);
    expect(() => assertImmutableHtml(out)).not.toThrow();
  });

  it("rejects unhashed poster candidates and double-prefixed immutable paths", () => {
    expect(() => assertImmutableHtml(`<img src="/harbour/poster-960.avif">`)).toThrow(/Unhashed poster/);
    expect(() => assertImmutableHtml(`<link href="/harbour/_immutable/${hash}/harbour/_immutable/${hash}/harbour/poster-960.avif">`)).toThrow(/Double-prefixed immutable/);
  });

  it("treats comma-separated srcset candidates as separate immutable URLs", () => {
    const html = `<source srcset="${dayAvif},${dayAvifLarge}">`;
    const out = rewriteImmutableHtml(html, urls);
    expect(out).toBe(html);
    expect(() => assertImmutableHtml(out)).not.toThrow();
  });

  it("rejects unhashed /harbour/ font, CSS and manifest links", () => {
    for (const html of [
      `<link rel="stylesheet" href="/harbour/arrival-shell.css">`,
      `<link rel="preload" href="/harbour/fonts/eb-garamond-400-latin.woff2" as="font">`,
      `<link rel="preload" href="/harbour/kit/manifest.json" as="fetch">`,
      `<link rel="manifest" href="/harbour/manifest.webmanifest">`,
    ]) expect(() => assertImmutableHtml(html)).toThrow(/Unhashed harbour asset/);
  });
});

describe("desktop world preload hints", () => {
  const chunk = (fileName, { isEntry = false, isDynamicEntry = false, imports = [], css = [], metadata = true } = {}) => ({
    type: "chunk",
    moduleIds: [],
    fileName,
    name: fileName.replace(/-[^-]+\.js$/, ""),
    isEntry,
    isDynamicEntry,
    imports,
    ...(metadata ? { viteMetadata: { importedCss: new Set(css), importedAssets: new Set() } } : {}),
  });
  const hints = (tags, kind) => tags.filter((tag) => tag.attrs["data-pv-preload"] === kind).map((tag) => tag.attrs.href);

  it("separates the cemetery books and normalizes Windows module paths", () => {
    const { manualChunks } = viteConfig({ mode: "production" }).build.rollupOptions.output;
    expect(manualChunks("\0virtual:pharosville-cemetery")).toBe("cemetery-summary");
    expect(manualChunks("\0virtual:pharosville-cemetery-narratives")).toBe("cemetery-narratives");
    expect(manualChunks("C:\\src\\harbour\\data\\prelaunch.json")).toBe("prelaunch");
    expect(manualChunks("C:\\node_modules\\three\\index.js")).toBe("vendor-rendering");
    expect(manualChunks("C:\\node_modules\\react\\index.js")).toBe("vendor-react");
  });

  it("names the shared audio helpers' chunk and leaves the lazy audio entries to Rollup", () => {
    const { manualChunks } = viteConfig({ mode: "production" }).build.rollupOptions.output;
    for (const helper of ["engine/mix", "engine/one-third", "synth/kit", "synth/voice", "synth/bake", "music/music-clock", "spatial-layout"]) {
      expect(manualChunks(`/repo/src/harbour/audio/${helper}.ts`), helper).toBe("audio-shared");
    }
    for (const entry of ["ambience", "music", "feed", "legend", "synth/silk-pluck", "engine/worklet-module"]) {
      expect(manualChunks(`/repo/src/harbour/audio/${entry}.ts`), entry).toBeUndefined();
    }
  });

  it("accepts core audio only in the chunks the Audio JS budget counts", () => {
    expect(isCoreAudioModuleId("C:\\src\\harbour\\audio\\legend.ts?raw")).toBe(false);
    expect(isCoreAudioModuleId("C:\\src\\harbour\\audio\\synth\\bake.ts?raw")).toBe(true);
    const error = vi.fn();
    const isolation = plugin("pharosville-enforce-core-audio-isolation");
    expect(isolation.name).toBe(enforceCoreAudioIsolation().name);
    const emit = (fileName, module) => isolation.generateBundle.call({ error }, {}, {
      [fileName]: { ...chunk(fileName), moduleIds: [`/repo/src/harbour/audio/${module}`] },
    });
    for (const name of ["music", "audio-shared", "audio-limiter.worklet"]) emit(`assets/${name}-Ab_1.js`, "music.ts");
    emit("assets/harbour-app-Ab_1.js", "legend.ts");
    expect(error).not.toHaveBeenCalled();
    for (const fileName of ["assets/harbour-app-Ab_1.js", "assets/bake-Ab_1.js", "music-Ab_1.js", "assets/nested/music-Ab_1.js"]) emit(fileName, "synth/bake.ts");
    expect(error).toHaveBeenCalledTimes(4);
  });

  it.each(["index", "react-entry", "harbour-app"])("keeps narratives out of %s even through cyclic imports", (name) => {
    const entry = chunk(name + "-hash.js", { imports: ["shared.js"] });
    const shared = chunk("shared.js", { imports: [entry.fileName] });
    const book = chunk("cemetery-narratives-hash.js");
    const bundle = { [entry.fileName]: entry, [shared.fileName]: shared, [book.fileName]: book };
    const assets = desktopPlugin();
    const check = () => assets.generateBundle.handler({}, bundle);
    shared.dynamicImports = [book.fileName];
    expect(check).not.toThrow();
    shared.imports.push(book.fileName);
    expect(check).toThrow(/cemetery-narratives/);
    shared.imports.pop();
    shared.moduleIds.push("\0virtual:pharosville-cemetery-narratives");
    expect(check).toThrow(/cemetery-narratives/);
  });

  it("recursively collects deduplicated CSS while skipping the HTML entry chunk", () => {
    const bundle = {
      "index-hash.js": chunk("index-hash.js", { isEntry: true, imports: ["vendor-react.js"] }),
      "react-entry-hash.js": chunk("react-entry-hash.js", { isDynamicEntry: true, imports: ["index-hash.js", "vendor-react.js"] }),
      "harbour-app-hash.js": chunk("harbour-app-hash.js", {
        isDynamicEntry: true,
        imports: ["vendor-react.js", "react-entry-hash.js", "shared-hash.js", "index-hash.js"],
        css: ["harbour-app-hash.css"],
      }),
      "shared-hash.js": chunk("shared-hash.js", { imports: ["vendor-react.js"], css: ["harbour-app-hash.css", "ui-hash.css"] }),
      "vendor-react.js": chunk("vendor-react.js", { css: ["harbour-app-hash.css"], metadata: false }),
    };
    const tags = desktopChunkPreloadTags(bundle, bundle["harbour-app-hash.js"], bundle["react-entry-hash.js"]);
    expect(hints(tags, "modulepreload")).toEqual([
      "/harbour-app-hash.js", "/vendor-react.js", "/react-entry-hash.js", "/shared-hash.js",
    ]);
    expect(hints(tags, "modulepreload")).not.toContain("/index-hash.js");
    expect(tags.filter((tag) => tag.attrs.as === "style")).toEqual([
      {
        tag: "link",
        attrs: { "data-pv-preload": "preload", as: "style", crossorigin: "anonymous", href: "/harbour-app-hash.css" },
        injectTo: "head",
      },
      {
        tag: "link",
        attrs: { "data-pv-preload": "preload", as: "style", crossorigin: "anonymous", href: "/ui-hash.css" },
        injectTo: "head",
      },
    ]);
    expect(new Set(tags.map((tag) => tag.attrs.href)).size).toBe(tags.length);
  });

  it("emits no style hints when the gathered world chunks have no imported CSS", () => {
    const bundle = { "harbour-app-hash.js": chunk("harbour-app-hash.js", { isDynamicEntry: true }) };
    const tags = desktopChunkPreloadTags(bundle, bundle["harbour-app-hash.js"]);
    expect(hints(tags, "preload")).toEqual([]);
    expect(hints(tags, "modulepreload")).toEqual(["/harbour-app-hash.js"]);
  });
});

it("minifies arrival CSS while preserving media rules, custom properties and exact immutable URLs", async () => {
  const short = "/fonts/a.woff";
  const long = short + "2";
  const font = `/harbour/_immutable/${hash}${long}`;
  const css = `
    /* internal notes */
    @property --pv-feather { syntax: "<length>"; inherits: false; initial-value: 0px; }
    @media (min-width: 720px) {
      :is(.a, .b) {
        --pv-feather: 2px;
        width: calc(100% - var(--pv-feather));
        background: url("${long}"), url(${short}), url('${font}'), url(/fonts/aXwoff2);
      }
    }`;
  const out = await buildArrivalShellCss(css, {
    [short]: `/harbour/_immutable/${hash}${short}`,
    [long]: font,
    "/a.woff2": "/double-prefixed",
  });
  expect(out.length).toBeLessThan(css.length + 2 * (font.length - long.length));
  expect(out).not.toContain("internal notes");
  expect(out).not.toContain("double-prefixed");
  expect(out).toContain("@property --pv-feather");
  expect(out).toMatch(/@media\s*\(min-width:\s*720px\)/);
  expect(out).toContain("calc(100% - var(--pv-feather))");
  expect(out.split(font)).toHaveLength(3);
  expect(out).toContain(`url(/harbour/_immutable/${hash}${short})`);
  expect(out).toContain("url(/fonts/aXwoff2)");
});

describe("asset staging and output cleanup", () => {
  it("removes staging immediately if the registry command fails before Rollup starts", () => {
    const assets = desktopPlugin();
    let staging;
    execFileSync.mockImplementationOnce((_, args) => {
      staging = args.at(-1);
      throw new Error("registry failed");
    });
    expect(() => assets.config()).toThrow("registry failed");
    expect(staging).toMatch(/pv-assets-/);
    expect(existsSync(staging)).toBe(false);
  });

  it("preserves the previous dist on a failed Rollup build and prunes only after a write", async () => {
    const assets = desktopPlugin();
    mkdirSync("outputs", { recursive: true });
    const root = mkdtempSync("outputs/vite-");
    const prior = join(root, "dist/harbour/previous.glb.gz");
    let staging;
    try {
      mkdirSync(join(root, "dist/harbour"), { recursive: true });
      writeFileSync(prior, "previous");
      execFileSync.mockImplementationOnce((_, args) => {
        staging = args.at(-1);
        writeFileSync(join(staging, "asset-registry.json"), JSON.stringify({ urls: {}, models: {}, files: [] }));
      });
      assets.config();
      assets.configResolved({ root, build: { outDir: "dist" } });
      await expect(rollup({ input: join(root, "missing.js"), plugins: [assets] })).rejects.toThrow(/Could not resolve entry/);
      expect(existsSync(staging)).toBe(false);
      expect(existsSync(prior)).toBe(true);
      vi.spyOn(console, "log").mockImplementation(() => {});
      assets.writeBundle.handler();
      expect(existsSync(prior)).toBe(false);
    } finally {
      assets.closeBundle();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

async function serve(plugin, url, { method = "GET", headers = {} } = {}) {
  const use = vi.fn();
  plugin.configureServer({ middlewares: { use } });
  const response = {
    headers: new Headers(),
    setHeader(name, value) { this.headers.set(name, value); },
    end(body) { this.body = body.toString(); },
  };
  await use.mock.calls[0][0]({ url, method, headers }, response);
  return response;
}

it("hashes the imported data tables and Vite plugins in the checkout identity", async () => {
  const identity = plugin("local-pharosville-checkout-identity");
  async function sourceHash(path) {
    execFileSync.mockReturnValueOnce("").mockReturnValueOnce(path).mockReturnValueOnce("head");
    const response = await serve(identity, "/__pharosville/checkout");
    return JSON.parse(response.body).sourceHash;
  }
  const empty = await sourceHash("");
  for (const path of ["data/brand-colors.json", "data/logos.json", "scripts/vite/poster-variant-plugin.ts"]) {
    expect(await sourceHash(path)).not.toBe(empty);
  }
  expect(await sourceHash("scripts/vite/.env.local")).toBe(empty);
});

describe("local dev API proxy", () => {
  it("forwards If-None-Match to the projected cache and returns a bodyless 304", async () => {
    const etag = `"${PHAROSVILLE_PROJECTION_EPOCH}-cached"`;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal("caches", { default: { match: async () => Response.json({}, { headers: { etag } }) } });
    resolveLocalPharosEnv.mockReturnValueOnce({ PHAROS_API_BASE: "https://api.pharos.watch", PHAROS_API_KEY: "unused" });
    const proxy = plugin("local-pharosville-api-proxy");
    const response = await serve(proxy, "/api/stablecoins", { headers: { "if-none-match": `"other", W/${etag}` } });
    expect(response.statusCode).toBe(304);
    expect(response.headers.get("etag")).toBe(etag);
    expect(response.body).toBe("");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("checks method and allowlist before the local configuration hint", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const proxy = plugin("local-pharosville-api-proxy");
    expect((await serve(proxy, "/api/unlisted")).statusCode).toBe(404);
    expect((await serve(proxy, "/api/stablecoins", { method: "POST" })).statusCode).toBe(405);
    const response = await serve(proxy, "/api/stablecoins");
    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body).hint).toContain(".env.local");
  });
});
