import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { collectBytes, emittedReferences, evaluateBudgets } from "./first-frame-bytes.mjs";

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

const MANIFEST_PATH = "/harbour/_immutable/m1/manifest.json";
const LOD_PACK = "/harbour/_immutable/l1/kit-lod.pack.br";
const FULL_PACK = "/harbour/_immutable/f1/kit-full.pack.br";

async function writeKitFixture(dir, { preloaded = false, ogCardBytes = null } = {}) {
  const dist = resolve(dir, "dist"), publicDir = resolve(dir, "public");
  await mkdir(resolve(dist, "assets"), { recursive: true });
  for (const sub of ["m1", "l1", "f1"]) await mkdir(resolve(dist, `harbour/_immutable/${sub}`), { recursive: true });
  await mkdir(resolve(publicDir, "harbour"), { recursive: true });
  const manifest = {
    hulls: [{
      id: "hull", file: "hull.glb", lod: "hull-lod.glb",
      transport: { url: FULL_PACK, entry: "/harbour/kit/hull.glb" },
      lodTransport: { url: LOD_PACK, entry: "/harbour/kit/hull-lod.glb" },
    }],
    props: preloaded ? [] : [{ id: "prop", file: "prop.glb", transport: { url: LOD_PACK, entry: "/harbour/kit/prop.glb" } }],
  };
  const models = {
    "/harbour/kit/hull.glb": { url: FULL_PACK, entry: "/harbour/kit/hull.glb" },
    "/harbour/kit/hull-lod.glb": { url: LOD_PACK, entry: "/harbour/kit/hull-lod.glb" },
    ...(preloaded ? {} : { "/harbour/kit/prop.glb": { url: LOD_PACK, entry: "/harbour/kit/prop.glb" } }),
  };
  await writeFile(resolve(dist, MANIFEST_PATH.slice(1)), JSON.stringify(manifest));
  await writeFile(resolve(dist, LOD_PACK.slice(1)), "LOD-PACK-BYTES".repeat(10));
  await writeFile(resolve(dist, FULL_PACK.slice(1)), "FULL-PACK-BYTES".repeat(200));
  await writeFile(resolve(dist, "asset-registry.json"), JSON.stringify({ urls: { "/harbour/kit/manifest.json": MANIFEST_PATH }, models }));
  await writeFile(resolve(dist, "layout.json"), "{}");
  await writeFile(resolve(dist, "assets/main.js"), "export const x = 1;");
  const links = preloaded
    ? [`<link rel="preload" as="fetch" href="${MANIFEST_PATH}">`, `<link rel="preload" as="fetch" href="${LOD_PACK}">`, `<link rel="preload" as="fetch" href="${FULL_PACK}">`]
    : [`<link data-pv-preload="preload" as="fetch" crossorigin="anonymous" href="${MANIFEST_PATH}">`, `<link data-pv-preload="preload" as="fetch" crossorigin="anonymous" href="${LOD_PACK}">`];
  await writeFile(resolve(dist, "index.html"), ['<script type="module" src="/assets/main.js"></script>', '<link rel="preload" href="/layout.json">', ...links].join(""));
  await writeFile(resolve(publicDir, "harbour/emblems.json"), "{}");
  if (ogCardBytes !== null) await writeFile(resolve(publicDir, "og-card.png"), ogCardBytes);
  return { dist, publicDir };
}

test("classifies kit-lod as eager geometry and kit-full only in the complete fleet ledger", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "pv-byte-split-"));
  try {
    const ledger = await collectBytes(await writeKitFixture(dir, { preloaded: false }));
    const fullFile = ledger.files.find((file) => file.url === FULL_PACK);
    const lodFile = ledger.files.find((file) => file.url === LOD_PACK);
    assert.ok(fullFile && lodFile);
    assert.equal(lodFile.category, "geometry");
    assert.equal(lodFile.ledger, "fleet");
    assert.equal(fullFile.category, "geometry");
    assert.equal(fullFile.ledger, "fleet");
    assert.ok(fullFile.reasons.some((reason) => reason.includes("deferred full-hull")));
    assert.ok(ledger.ledgers.fleet.files.includes(FULL_PACK));
    assert.ok(ledger.ledgers.fleet.files.includes(LOD_PACK));
    assert.equal(ledger.legacyCategories.geometry, lodFile.storedBytes);
    assert.equal(ledger.categories.geometry, lodFile.storedBytes + fullFile.storedBytes);
    assert.equal(ledger.totals.firstFrameStoredBytes - ledger.legacyTotals.firstFrameStoredBytes, fullFile.storedBytes);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("counts an explicitly preloaded kit-full pack in the eager first-frame ledger", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "pv-byte-preload-"));
  try {
    const ledger = await collectBytes(await writeKitFixture(dir, { preloaded: true }));
    const fullFile = ledger.files.find((file) => file.url === FULL_PACK);
    const lodFile = ledger.files.find((file) => file.url === LOD_PACK);
    assert.ok(fullFile && lodFile);
    assert.ok(fullFile.reasons.some((reason) => reason.includes("fetch preload")));
    assert.equal(ledger.legacyCategories.geometry, lodFile.storedBytes + fullFile.storedBytes);
    assert.equal(ledger.totals.firstFrameStoredBytes, ledger.legacyTotals.firstFrameStoredBytes);
    assert.ok(ledger.ledgers.fleet.files.includes(FULL_PACK));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("scans public/og-card.png into media without adding it to harbourMediaStoredBytes", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "pv-byte-og-"));
  try {
    const withoutOg = await collectBytes(await writeKitFixture(dir, { preloaded: true }));
    assert.equal(withoutOg.media.some((item) => item.url === "/og-card.png"), false);
    const withOg = await collectBytes(await writeKitFixture(dir, { preloaded: true, ogCardBytes: Buffer.alloc(1234, 7) }));
    const og = withOg.media.find((item) => item.url === "/og-card.png");
    assert.equal(og?.storedBytes, 1234);
    assert.equal(withOg.totals.harbourMediaStoredBytes, withoutOg.totals.harbourMediaStoredBytes);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

const measured = { legacyTotals: { stored: 12, gzip: 9 }, legacyCategories: { shell: 2, geometry: 7 }, media: [{ url: "/a", storedBytes: 3 }] };
const caps = { totals: measured.legacyTotals, categories: measured.legacyCategories, media: { "/a": 3 } };
for (const [name, patch, failures] of [
  ["missing total", { totals: { gzip: 9 } }, ["stored"]],
  ["missing category", { categories: { shell: 2 } }, ["category:geometry"]],
  ["empty sections", { totals: {}, categories: {} }, ["stored", "gzip", "category:shell", "category:geometry"]],
  ["missing section", { totals: undefined }, ["stored", "gzip"]],
  ["retired keys", { totals: { ...caps.totals, stale: 1 }, categories: { ...caps.categories, gone: 1 } }, ["stale", "category:gone"]],
  ["new and retired media", { media: { "/b": 3 } }, ["/a", "/b"]],
]) {
  test(`budgets fail closed on ${name}`, () => {
    assert.equal(evaluateBudgets(measured, caps).status, "PASS");
    const result = evaluateBudgets(measured, { ...caps, ...patch });
    assert.equal(result.status, "FAIL");
    assert.deepEqual(result.failed.map((row) => row.name), failures);
  });
}
