import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { registerHooks } from "node:module";

// The test helper is ESM even though the package has no default module type.
const typescript = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    return result.url.endsWith(".ts") ? { ...result, format: "module-typescript" } : result;
  },
});
const { requestClassifier, loadRequestClassifier } = await import("../tests/helpers/request-classifier.ts");
typescript.deregister();

const hash = "/harbour/_immutable/123456789012345678901234/";
const registry = { urls: { "/harbour/poster-960.avif": hash + "poster.avif", "/harbour/emblems.avif": hash + "emblems.avif", "/harbour/sea-sdf.webp": hash + "sea-sdf.bin.br" }, models: { "/harbour/island.glb": { url: hash + "kit.pack.br" } } };
const classify = requestClassifier(registry, { "/assets/index-123.js": { imports: ["/assets/shell-456.js"] } }, ["/assets/index-123.js"]);
for (const path of ["kit.pack.br", "civic.pack.br", "sea-sdf.bin.br", "emblems.avif", "logos.json"]) assert.equal(classify(hash + path), true, path);
for (const path of ["/api/chains", "/assets/harbour-app-abcd.js", "/assets/react-entry-abcd.js", "/assets/new-world-dependency.js", "/src/harbour/engine/engine.ts", "/logos/usdc.svg"]) assert.equal(classify(path), true, path);
// S08-I6: the world's entry, its vendor chunks (built and dev) and packed media all count as world requests.
for (const path of ["/assets/vendor-react-abcd.js", "/assets/vendor-rendering-abcd.js", "/node_modules/.vite/deps/react-dom_client.js", "/node_modules/.vite/deps/three.js", "/src/harbour/app/react-entry.tsx", hash + "fleet.pack.br", "/harbour/island.glb"]) assert.equal(classify(path), true, path);
assert.equal(requestClassifier()("/src/welcome-handoff.ts"), false, "the welcome's own module");
for (const path of ["/assets/index-123.js", "/assets/shell-456.js", hash + "poster.avif", "/harbour/poster-960.avif", "/fonts/eb-garamond-400-latin.woff2", "/src/harbour/app/poster.ts"]) assert.equal(classify(path), false, path);
assert.equal(classify("/shared/lib/selection-link.ts?t=1"), false);
for (const prefix of ["poster-", "poster-night-"]) for (const size of [960, 1600]) for (const ext of ["avif", "webp"]) {
  const path = `/harbour/${prefix}${size}.${ext}`;
  const mapped = requestClassifier({ urls: { [path]: hash + path.slice(9) } });
  assert.equal(mapped(path), false, path);
  assert.equal(mapped(hash + path.slice(9)), false, path);
}
assert.equal(classify("/harbour/poster-night-800.webp"), true);
const forbidden = [
  ...["vendor-rendering", "vendor-react", "harbour-app", "react-entry", "mount", "DetailPanels", "KeyList", "PortolanStrip", "washi", "vendor-zod",
    "ambience", "music", "feed", "audio-shared", "audio-limiter.worklet", "audio-reverb.worklet", "sounding-stone",
    "unplayed-names", "cemetery-narratives", "cemetery-summary"].map((name) => `/assets/${name}-Ab1_2-x.js`),
  "/node_modules/.vite/deps/react-dom_client.js", "/node_modules/.vite/deps/react_jsx-runtime.js", "/node_modules/.vite/deps/three.js",
];
for (const path of forbidden) {
  assert.equal(requestClassifier({}, {}, [path])(path), true, path);
  assert.equal(requestClassifier({ urls: { "/harbour/poster-960.avif": path } })(path), true, path);
}

const root = mkdtempSync(join(tmpdir(), "pharosville-qa-classifier-"));
try {
  mkdirSync(resolve(root, "dist/assets"), { recursive: true });
  writeFileSync(resolve(root, "dist/index.html"), '<script type="module" src="/assets/index.js"></script><link rel="stylesheet" href="/assets/shell.css"><link href="/assets/early.css?v=1" crossorigin rel="stylesheet"><link href="/assets/other.css" rel="preload">');
  writeFileSync(resolve(root, "dist/asset-registry.json"), JSON.stringify(registry));
  writeFileSync(resolve(root, "dist/assets/index.js"), 'import{a}from"./shell.js";import("./world.js");import("./welcome-handoff-Ab1_c.js");');
  writeFileSync(resolve(root, "dist/assets/welcome-handoff-Ab1_c.js"), 'import{a}from"./shell.js";');
  writeFileSync(resolve(root, "dist/assets/shell.js"), `export const a = 1;${forbidden.map((path) => `import "${path}?v=1";`).join("")}`);
  const built = loadRequestClassifier(root);
  for (const path of forbidden) assert.equal(built(path + "?v=1"), true, path);
  assert.equal(built("/assets/early.css"), false);
  assert.equal(built("/assets/other.css"), true);
  assert.equal(built('/assets/index.js'), false);
  assert.equal(built('/assets/shell.js'), false);
  assert.equal(built('/assets/shell.css'), false);
  assert.equal(built('/assets/world.js'), true);
  assert.equal(built('/assets/welcome-handoff-Ab1_c.js'), false);
  assert.equal(built(hash + 'emblems.avif'), true);
} finally { rmSync(root, { recursive: true, force: true }); }
