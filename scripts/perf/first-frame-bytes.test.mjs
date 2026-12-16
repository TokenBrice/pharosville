import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { collectBytes, emittedReferences } from "./first-frame-bytes.mjs";

test("emitted graph follows relative worker, preload arrays, seed, CSS and italic URLs without filename guesses", () => {
  const graph = new Set(["/assets/a.js", "/assets/b.json", "/assets/c.css", "/fonts/i.woff2"]);
  assert.deepEqual(emittedReferences('new Worker(new URL("a.js",import.meta.url));const deps=["assets/c.css"];fetch("./b.json")', "/assets/main.js", graph), ["/assets/a.js", "/assets/c.css", "/assets/b.json"]);
  assert.deepEqual(emittedReferences('@font-face{src:url(/fonts/i.woff2)}', "/assets/c.css", graph), ["/fonts/i.woff2"]);
});

test("dependency growth changes totals while preserving the old ledger and budgets", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "pv-byte-test-"));
  try {
    const dist = resolve(dir, "dist"), publicDir = resolve(dir, "public");
    await mkdir(resolve(dist, "assets"), { recursive: true });
    await mkdir(resolve(publicDir, "harbour"), { recursive: true });
    const put = (name, text) => writeFile(resolve(dist, name), text);
    await put("index.html", '<script type="module" src="/assets/main.js"></script><link rel="preload" href="/harbour/manifest.json"><link rel="preload" href="/layout.json">');
    await writeFile(resolve(publicDir, "harbour/manifest.json"), JSON.stringify({ hulls: [{ file: "hull.pack" }] }));
    await writeFile(resolve(publicDir, "harbour/hull.pack"), "geometry");
    await writeFile(resolve(publicDir, "harbour/emblems.json"), "{}");
    await put("layout.json", "{}");
    const entry = 'new Worker(new URL("./a.js",import.meta.url));const deps=["assets/c.css"]';
    await put("assets/main.js", entry);
    await put("assets/a.js", 'fetch(new URL("./b.json",import.meta.url))');
    await put("assets/b.json", "{\"seed\":1}");
    await put("assets/c.css", '@font-face{font-style:italic;src:url(./i.woff2)}');
    await put("assets/i.woff2", "font");
    const first = await collectBytes({ dist, publicDir });
    assert.equal(first.files.find((f) => f.url === "/assets/b.json").ledger, "fleet");
    assert.ok(first.files.some((f) => f.url === "/assets/i.woff2"));
    assert.ok(first.totals.firstFrameStoredBytes > first.legacyTotals.firstFrameStoredBytes);
    await put("assets/b.json", JSON.stringify({ seed: Array.from({ length: 100 }, (_, i) => i) }));
    const grown = await collectBytes({ dist, publicDir });
    assert.ok(grown.totals.firstFrameGzipBodyBytes > first.totals.firstFrameGzipBodyBytes);
    assert.deepEqual(grown.legacyTotals, first.legacyTotals);
    assert.deepEqual(grown.legacyCategories, first.legacyCategories);
    assert.equal(grown.ledgers.base.storedBytes + grown.ledgers.fleet.storedBytes, grown.totals.firstFrameStoredBytes);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("classifies kit-lod as eager geometry and kit-full only in the complete fleet ledger", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "pv-byte-split-"));
  try {
    const dist = resolve(dir, "dist"), publicDir = resolve(dir, "public");
    await mkdir(resolve(dist, "assets"), { recursive: true });
    await mkdir(resolve(dist, "harbour/_immutable/m1"), { recursive: true });
    await mkdir(resolve(dist, "harbour/_immutable/l1"), { recursive: true });
    await mkdir(resolve(dist, "harbour/_immutable/f1"), { recursive: true });
    await mkdir(resolve(publicDir, "harbour"), { recursive: true });
    const manifestPath = "/harbour/_immutable/m1/manifest.json";
    const lodPack = "/harbour/_immutable/l1/kit-lod.pack.br";
    const fullPack = "/harbour/_immutable/f1/kit-full.pack.br";
    const manifest = {
      hulls: [{
        id: "hull", file: "hull.glb", lod: "hull-lod.glb",
        transport: { url: fullPack, entry: "/harbour/kit/hull.glb" },
        lodTransport: { url: lodPack, entry: "/harbour/kit/hull-lod.glb" },
      }],
      props: [{ id: "prop", file: "prop.glb", transport: { url: lodPack, entry: "/harbour/kit/prop.glb" } }],
    };
    await writeFile(resolve(dist, manifestPath.slice(1)), JSON.stringify(manifest));
    await writeFile(resolve(dist, lodPack.slice(1)), "LOD-PACK-BYTES".repeat(10));
    await writeFile(resolve(dist, fullPack.slice(1)), "FULL-PACK-BYTES".repeat(200));
    const registry = {
      urls: { "/harbour/kit/manifest.json": manifestPath },
      models: {
        "/harbour/kit/hull.glb": { url: fullPack, entry: "/harbour/kit/hull.glb" },
        "/harbour/kit/hull-lod.glb": { url: lodPack, entry: "/harbour/kit/hull-lod.glb" },
        "/harbour/kit/prop.glb": { url: lodPack, entry: "/harbour/kit/prop.glb" },
      },
    };
    await writeFile(resolve(dist, "asset-registry.json"), JSON.stringify(registry));
    await writeFile(resolve(dist, "layout.json"), "{}");
    await writeFile(resolve(dist, "assets/main.js"), "export const x = 1;");
    await writeFile(resolve(dist, "index.html"), [
      '<script type="module" src="/assets/main.js"></script>',
      '<link rel="preload" href="/layout.json">',
      `<link data-pv-preload="preload" as="fetch" crossorigin="anonymous" href="${manifestPath}">`,
      `<link data-pv-preload="preload" as="fetch" crossorigin="anonymous" href="${lodPack}">`,
    ].join(""));
    await writeFile(resolve(publicDir, "harbour/emblems.json"), "{}");
    const ledger = await collectBytes({ dist, publicDir });
    const fullFile = ledger.files.find((file) => file.url === fullPack);
    const lodFile = ledger.files.find((file) => file.url === lodPack);
    assert.ok(fullFile && lodFile);
    assert.equal(lodFile.category, "geometry");
    assert.equal(lodFile.ledger, "fleet");
    assert.equal(fullFile.category, "geometry");
    assert.equal(fullFile.ledger, "fleet");
    assert.ok(fullFile.reasons.some((reason) => reason.includes("deferred full-hull")));
    assert.ok(ledger.ledgers.fleet.files.includes(fullPack));
    assert.ok(ledger.ledgers.fleet.files.includes(lodPack));
    assert.equal(ledger.legacyCategories.geometry, lodFile.storedBytes);
    assert.equal(ledger.categories.geometry, lodFile.storedBytes + fullFile.storedBytes);
    assert.equal(ledger.totals.firstFrameStoredBytes - ledger.legacyTotals.firstFrameStoredBytes, fullFile.storedBytes);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("counts an explicitly preloaded kit-full pack in the eager first-frame ledger", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "pv-byte-preload-"));
  try {
    const dist = resolve(dir, "dist"), publicDir = resolve(dir, "public");
    await mkdir(resolve(dist, "assets"), { recursive: true });
    await mkdir(resolve(dist, "harbour/_immutable/m1"), { recursive: true });
    await mkdir(resolve(dist, "harbour/_immutable/l1"), { recursive: true });
    await mkdir(resolve(dist, "harbour/_immutable/f1"), { recursive: true });
    await mkdir(resolve(publicDir, "harbour"), { recursive: true });
    const manifestPath = "/harbour/_immutable/m1/manifest.json";
    const lodPack = "/harbour/_immutable/l1/kit-lod.pack.br";
    const fullPack = "/harbour/_immutable/f1/kit-full.pack.br";
    const manifest = {
      hulls: [{
        id: "hull", file: "hull.glb", lod: "hull-lod.glb",
        transport: { url: fullPack, entry: "/harbour/kit/hull.glb" },
        lodTransport: { url: lodPack, entry: "/harbour/kit/hull-lod.glb" },
      }],
      props: [],
    };
    await writeFile(resolve(dist, manifestPath.slice(1)), JSON.stringify(manifest));
    await writeFile(resolve(dist, lodPack.slice(1)), "LOD-PACK-BYTES".repeat(10));
    await writeFile(resolve(dist, fullPack.slice(1)), "FULL-PACK-BYTES".repeat(200));
    const registry = {
      urls: { "/harbour/kit/manifest.json": manifestPath },
      models: {
        "/harbour/kit/hull.glb": { url: fullPack, entry: "/harbour/kit/hull.glb" },
        "/harbour/kit/hull-lod.glb": { url: lodPack, entry: "/harbour/kit/hull-lod.glb" },
      },
    };
    await writeFile(resolve(dist, "asset-registry.json"), JSON.stringify(registry));
    await writeFile(resolve(dist, "layout.json"), "{}");
    await writeFile(resolve(dist, "assets/main.js"), "export const x = 1;");
    await writeFile(resolve(dist, "index.html"), [
      '<script type="module" src="/assets/main.js"></script>',
      '<link rel="preload" href="/layout.json">',
      `<link rel="preload" as="fetch" href="${manifestPath}">`,
      `<link rel="preload" as="fetch" href="${lodPack}">`,
      `<link rel="preload" as="fetch" href="${fullPack}">`,
    ].join(""));
    await writeFile(resolve(publicDir, "harbour/emblems.json"), "{}");
    const ledger = await collectBytes({ dist, publicDir });
    const fullFile = ledger.files.find((file) => file.url === fullPack);
    const lodFile = ledger.files.find((file) => file.url === lodPack);
    assert.ok(fullFile && lodFile);
    assert.ok(fullFile.reasons.some((reason) => reason.includes("fetch preload")));
    assert.equal(ledger.legacyCategories.geometry, lodFile.storedBytes + fullFile.storedBytes);
    assert.equal(ledger.totals.firstFrameStoredBytes, ledger.legacyTotals.firstFrameStoredBytes);
    assert.ok(ledger.ledgers.fleet.files.includes(fullPack));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
