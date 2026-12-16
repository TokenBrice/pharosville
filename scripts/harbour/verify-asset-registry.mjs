#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import sharp from "sharp";
import { PropertyBinding } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { readAssetPack } from "../../src/harbour/engine/asset-pack.ts";
import { decodeSdfBytes } from "../../src/harbour/ocean/sdf-codec.ts";
import { retainAssets } from "./retain-assets.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url)), dist = resolve(process.argv[2] ?? "dist");
const registry = JSON.parse(await readFile(resolve(dist, "asset-registry.json"), "utf8"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const packs = new Map(), loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
function glbCapacity(bytes) {
  const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8"));
  let vertices = 0, indices = 0;
  const addMesh = (meshIndex) => {
    for (const primitive of json.meshes?.[meshIndex]?.primitives ?? []) {
      const position = primitive.attributes?.POSITION;
      if (position === undefined) continue;
      vertices += json.accessors[position].count;
      indices += json.accessors[primitive.indices ?? position].count;
    }
  };
  const walk = (nodeIndex) => {
    const node = json.nodes?.[nodeIndex];
    if (!node) return;
    if (node.mesh !== undefined) addMesh(node.mesh);
    for (const child of node.children ?? []) walk(child);
  };
  for (const nodeIndex of json.scenes?.[json.scene ?? 0]?.nodes ?? []) walk(nodeIndex);
  return { vertices, indices };
}
for (const file of registry.files) {
  const stored = await readFile(resolve(dist, `.${file.url}`));
  assert.equal(hash(stored), file.sha256, file.url); assert.equal(stored.length, file.bytes);
  if (file.url.endsWith(".pack.br")) {
    const raw = brotliDecompressSync(stored), bytes = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
    packs.set(file.url, readAssetPack(bytes));
    assert.throws(() => readAssetPack(bytes.slice(0, -1)), /bounds|GLB|Unindexed/);
    const invalid = bytes.slice(0); new DataView(invalid).setUint32(4, 0xffffffff, true);
    assert.throws(() => readAssetPack(invalid), /directory/);
  }
}
assert.deepEqual([...packs.values()].map((p) => Object.keys(p.entries).length).sort((a, b) => a - b), [17, 34, 38]);
const packFile = (name) => registry.files.find((file) => file.url.endsWith(`/${name}.br`));
const kitLodPack = packFile("kit-lod.pack"), kitFullPack = packFile("kit-full.pack"), civicPack = packFile("civic.pack");
assert.ok(kitLodPack && kitFullPack && civicPack, "three hashed packs");
const kitManifest = JSON.parse(await readFile(resolve(root, "public/harbour/kit/manifest.json"), "utf8"));
const expectedLod = [
  ...kitManifest.hulls.map((h) => `/harbour/kit/${h.lod}`),
  ...kitManifest.props.filter((p) => p.id !== "dinghy").map((p) => `/harbour/kit/${p.file}`),
].sort();
assert.deepEqual(Object.keys(packs.get(kitLodPack.url).entries).sort(), expectedLod);
assert.deepEqual(Object.keys(packs.get(kitFullPack.url).entries).sort(), kitManifest.hulls.map((h) => `/harbour/kit/${h.file}`).sort());
assert.ok(!packs.get(kitLodPack.url).entries["/harbour/kit/dinghy.glb"]);
assert.ok(!packs.get(kitFullPack.url).entries["/harbour/kit/dinghy.glb"]);
for (const h of kitManifest.hulls) {
  assert.equal(registry.models[`/harbour/kit/${h.file}`].url, kitFullPack.url, h.file);
  assert.equal(registry.models[`/harbour/kit/${h.lod}`].url, kitLodPack.url, h.lod);
}
for (const p of kitManifest.props) {
  if (p.id === "dinghy") assert.equal(registry.models[`/harbour/kit/${p.file}`].entry, undefined, p.file);
  else assert.equal(registry.models[`/harbour/kit/${p.file}`].url, kitLodPack.url, p.file);
}
const emittedKit = JSON.parse(await readFile(resolve(dist, `.${registry.urls["/harbour/kit/manifest.json"]}`), "utf8"));
for (const h of emittedKit.hulls) {
  const bytes = await readFile(resolve(root, "public/harbour/kit", h.file));
  assert.deepEqual(h.capacity, glbCapacity(bytes), `capacity ${h.id}`);
  assert.equal(h.transport.url, kitFullPack.url, `transport ${h.id}`);
  assert.equal(h.lodTransport.url, kitLodPack.url, `lodTransport ${h.id}`);
}
assert.ok(registry.preloads.some((entry) => entry.url === kitLodPack.url), "kit-lod preload");
assert.ok(registry.preloads.some((entry) => entry.url === civicPack.url), "civic preload");
assert.ok(!registry.preloads.some((entry) => entry.url === kitFullPack.url), "kit-full deferred");
// Every GLB shipped under public/harbour (kit, civic, v2 legacy and the v3 archipelago cells) has exactly one transport.
const walk = async (dir) => (await Promise.all((await readdir(dir, { withFileTypes: true }))
  .map((e) => e.isDirectory() ? walk(resolve(dir, e.name)) : [resolve(dir, e.name)]))).flat();
const shippedGlbs = (await walk(resolve(root, "public/harbour"))).filter((file) => file.endsWith(".glb"))
  .map((file) => "/" + relative(resolve(root, "public"), file).split("\\").join("/")).sort();
assert.deepEqual(Object.keys(registry.models).sort(), shippedGlbs);
// Occlusion BVH rides the `*.bin.br` header rule; its Brotli body must decode to the exact source bytes.
for (const original of Object.keys(registry.urls).filter((url) => url.endsWith(".bvh"))) {
  assert.ok(registry.urls[original].endsWith(".bvh.bin.br"), original);
  const stored = brotliDecompressSync(await readFile(resolve(dist, `.${registry.urls[original]}`)));
  assert.ok(stored.equals(await readFile(resolve(root, "public" + original))), original);
}
let parsed = 0;
for (const [original, transport] of Object.entries(registry.models)) {
  let bytes;
  if (transport.entry) {
    const pack = packs.get(transport.url), [offset, length] = pack.entries[transport.entry];
    bytes = Buffer.from(pack.bytes, offset, length);
  } else bytes = brotliDecompressSync(await readFile(resolve(dist, `.${transport.url}`)));
  assert.ok(bytes.equals(await readFile(resolve(root, "public" + original))), original);
  const gltf = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), "");
  const jsonLength = bytes.readUInt32LE(12), json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString());
  const actualNames = new Set(); gltf.scene.traverse((node) => actualNames.add(node.name));
  for (const node of json.nodes ?? []) if (node.name) assert.ok(actualNames.has(PropertyBinding.sanitizeNodeName(node.name)), `${original}: ${node.name}`);
  parsed++;
}
const seaStored = await readFile(resolve(dist, `.${registry.urls["/harbour/sea-sdf.webp"]}`));
const seaRaw = brotliDecompressSync(seaStored), sea = decodeSdfBytes(seaRaw.buffer.slice(seaRaw.byteOffset, seaRaw.byteOffset + seaRaw.length));
const { data: rgba, info } = await sharp(resolve(root, "public/harbour/sea-sdf.webp")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const flipped = Buffer.alloc(rgba.length), coast = Buffer.alloc(info.width * info.height);
for (let y = 0; y < info.height; y++) rgba.copy(flipped, (info.height - 1 - y) * info.width * 4, y * info.width * 4, (y + 1) * info.width * 4);
for (let i = 0; i < coast.length; i++) coast[i] = flipped[i * 4];
assert.ok(Buffer.from(sea.data).equals(flipped)); assert.ok(Buffer.from(sea.coast).equals(coast));
assert.equal(sea.data.byteLength + sea.coast.byteLength, 20 * 1024 * 1024);
assert.throws(() => decodeSdfBytes(seaRaw.buffer.slice(seaRaw.byteOffset, seaRaw.byteOffset + 11)), /Truncated/);

// Production prunes deploy bloat from dist/ while public/ keeps every source for dev and the sync workflow.
// Only content-hashed immutable objects may remain under dist/harbour; every registry URL/model is mapped there.
const harbourFiles = await walk(resolve(dist, "harbour"));
for (const file of harbourFiles) {
  const url = "/" + relative(dist, file).split("\\").join("/");
  assert.ok(url.startsWith("/harbour/_immutable/"), `raw harbour file left in dist: ${url}`);
}
for (const original of [...Object.keys(registry.urls), ...Object.keys(registry.models)]) {
  if (!original.startsWith("/harbour/") || original.startsWith("/harbour/_immutable/")) continue;
  assert.ok(!existsSync(resolve(dist, `.${original}`)), `unpruned raw runtime copy in dist: ${original}`);
}
const registryFileUrls = new Set(registry.files.map((file) => file.url));
for (const url of new Set([
  ...Object.values(registry.urls),
  ...Object.values(registry.models).map((transport) => transport.url),
  ...registry.preloads.map((entry) => entry.url),
])) {
  assert.ok(existsSync(resolve(dist, `.${url}`)), `missing registry transport: ${url}`);
  assert.ok(registryFileUrls.has(url), `unregistered registry transport: ${url}`);
}
// Mapped logo originals are pruned; unmapped fallbacks, SVGs, lossless WebPs and cemetery marks stay intact.
const losslessMap = JSON.parse(await readFile(resolve(root, "public/logos/lossless.json"), "utf8"));
const dataLogos = JSON.parse(await readFile(resolve(root, "data/logos.json"), "utf8"));
for (const [id, path] of Object.entries(dataLogos)) {
  const runtimePath = losslessMap[path] ?? path;
  assert.ok(existsSync(resolve(dist, `.${runtimePath}`)), `missing runtime logo ${id}: ${runtimePath}`);
}
for (const dir of ["public/logos", "public/chains"]) {
  for (const file of await walk(resolve(root, dir))) {
    const url = "/" + relative(resolve(root, "public"), file).split("\\").join("/");
    if (url === "/logos/lossless.json") {
      assert.ok(!existsSync(resolve(dist, "logos/lossless.json")), "build-time-only /logos/lossless.json is still deployed");
      continue;
    }
    if (Object.hasOwn(losslessMap, url)) {
      assert.ok(existsSync(resolve(dist, `.${losslessMap[url]}`)), `missing lossless logo alternate: ${losslessMap[url]}`);
      assert.ok(!existsSync(resolve(dist, `.${url}`)), `mapped logo original not pruned: ${url}`);
    } else {
      assert.ok(existsSync(resolve(dist, `.${url}`)), `preserved logo asset missing: ${url}`);
    }
  }
}
// Every immutable reference emitted into the shell or its chunks must resolve to a current registry object.
const immutableReferenceRE = /\/harbour\/_immutable\/[a-f0-9]{24}\/[A-Za-z0-9_./-]+/g;
const html = await readFile(resolve(dist, "index.html"), "utf8");
assert.ok(!/\/harbour\//.test(html.replace(immutableReferenceRE, "")), "built HTML contains an unhashed /harbour/ URL");
let immutableReferences = 0;
for (const file of (await walk(resolve(dist))).filter((path) => /\.(?:html|js|css)$/.test(path))) {
  for (const match of (await readFile(file, "utf8")).matchAll(immutableReferenceRE)) {
    const url = match[0];
    assert.ok(registryFileUrls.has(url), `unregistered immutable URL in ${relative(dist, file)}: ${url}`);
    assert.ok(existsSync(resolve(dist, `.${url}`)), `broken immutable URL in ${relative(dist, file)}: ${url}`);
    immutableReferences++;
  }
}

// Two-release deploy, cold old-tab lazy request, bounded third release, and rollback republish.
const fixture = await mkdtemp(resolve(tmpdir(), "pv-retention-"));
const bodies = new Map(); let live;
const makeRelease = async (letter) => {
  const stored = brotliCompressSync(Buffer.from(`never-fetched lazy model ${letter}`)), digest = hash(stored);
  const file = { url: `/harbour/_immutable/${digest.slice(0, 24)}/lazy.glb.br`, sha256: digest, bytes: stored.length, encoding: "br", type: "model/gltf-binary" };
  bodies.set(file.url, stored);
  const value = { version: 1, release: letter.repeat(24), files: [file] }, dir = resolve(fixture, letter);
  await mkdir(dirname(resolve(dir, `.${file.url}`)), { recursive: true });
  await writeFile(resolve(dir, `.${file.url}`), stored); await writeFile(resolve(dir, "asset-registry.json"), JSON.stringify(value));
  return { dir, registry: value };
};
const server = createServer((req, res) => {
  if (req.url === "/asset-registry.json") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(live)); return; }
  const file = [...live.files, ...(live.previous?.files ?? [])].find((f) => f.url === req.url);
  if (!file) { res.statusCode = 404; res.end(); return; }
  res.setHeader("content-encoding", "br"); res.end(bodies.get(file.url));
});
try {
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const a = await makeRelease("a"), b = await makeRelease("b"), c = await makeRelease("c");
  live = a.registry; await retainAssets(b.dir, origin);
  assert.ok((await readFile(resolve(b.dir, `.${a.registry.files[0].url}`))).equals(bodies.get(a.registry.files[0].url)));
  live = JSON.parse(await readFile(resolve(b.dir, "asset-registry.json"), "utf8"));
  // Fresh artifact of B redeployed over live B (A→B→B): A stays retained and A-only lazy assets stay served.
  const b2 = await makeRelease("b");
  await retainAssets(b2.dir, origin);
  const redeployed = JSON.parse(await readFile(resolve(b2.dir, "asset-registry.json"), "utf8"));
  assert.equal(redeployed.previous.release, a.registry.release); assert.equal(redeployed.previous.previous, undefined);
  assert.ok((await readFile(resolve(b2.dir, `.${a.registry.files[0].url}`))).equals(bodies.get(a.registry.files[0].url)));
  live = redeployed;
  await retainAssets(c.dir, origin);
  const third = JSON.parse(await readFile(resolve(c.dir, "asset-registry.json"), "utf8"));
  assert.equal(third.previous.release, b.registry.release); assert.equal(third.previous.previous, undefined);
  await assert.rejects(readFile(resolve(c.dir, `.${a.registry.files[0].url}`)), { code: "ENOENT" });
  // Roll A back over B by republishing A with B retained, not selecting immutable old deployment A.
  await retainAssets(a.dir, origin);
  assert.ok((await readFile(resolve(a.dir, `.${b.registry.files[0].url}`))).equals(bodies.get(b.registry.files[0].url)));
} finally { server.closeAllConnections(); await new Promise((done) => server.close(done)); await rm(fixture, { recursive: true, force: true }); }
console.log(`Verified ${registry.files.length} hashed objects, ${parsed}/${shippedGlbs.length} exact GLBs with shipped parser, 38/34/17 kit-lod/kit-full/civic pack bounds, exact RGBA/coast, 32 MiB sea decode bound, ${immutableReferences} immutable shell/chunk references, pruned dist and two-release/rollback retention`);
