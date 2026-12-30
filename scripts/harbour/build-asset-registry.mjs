#!/usr/bin/env node
/** One lossless registry for build-time URLs, manifests, preload hints and runtime transport. */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, brotliDecompressSync, constants } from "node:zlib";
import { transform } from "esbuild";
import sharp from "sharp";
import { readAssetPack } from "../../src/harbour/engine/asset-pack.ts";
import { decodeSdfBytes } from "../../src/harbour/ocean/sdf-codec.ts";
import { glbCapacity } from "./glb-json.mjs";
import { assertRigAirDrafts } from "./rig-air-draft.mts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const brotliCompressAsync = promisify(brotliCompress);
const br = (bytes) => brotliCompressAsync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });
async function walk(dir) {
  return (await Promise.all((await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => e.isDirectory() ? walk(resolve(dir, e.name)) : [resolve(dir, e.name)]))).flat();
}

export async function buildArrivalShellCss(css, urls) {
  // Match only original URL arguments, never an immutable path's suffix or a replacement.
  const keys = Object.keys(urls).sort((a, b) => b.length - a.length).map(RegExp.escape);
  if (keys.length) {
    const pattern = new RegExp(`(\\burl\\(\\s*["']?)(${keys.join("|")})(?=[?#"')\\s])`, "g");
    css = css.replace(pattern, (_, prefix, path) => prefix + urls[path]);
  }
  const { code } = await transform(css, { loader: "css", minify: true });
  return code;
}

export async function buildAssetRegistry(output) {
  // Gate 4: a hull's air draft is her class's (hull-air-drafts.json masthead_m), never her own rig: a lateen's yard
  // peak stands 1.2-2.3 m above its recorded masthead and is covered only by a taller class peer. Measure every kit
  // hull's real peak (set + furled, full + LOD) and refuse to ship a kit where any rig tops its class's bridge clearance.
  await assertRigAirDrafts(root);
  const registry = { version: 1, release: "", urls: {}, models: {}, preloads: [], files: [] };
  const writeObject = async (name, bytes, encoding = null, type = null) => {
    const digest = sha(bytes), url = `/harbour/_immutable/${digest.slice(0, 24)}/${name}`;
    const path = resolve(output, `.${url}`);
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes);
    return { url, sha256: digest, bytes: bytes.length, encoding, type };
  };
  const record = (entry) => {
    if (!registry.files.some((f) => f.url === entry.url)) registry.files.push(entry);
    return entry.url;
  };
  const emit = async (name, bytes, encoding = null, type = null) => record(await writeObject(name, bytes, encoding, type));
  const writeBrObject = async (name, bytes, type) => {
    const encoded = await br(bytes);
    if (!brotliDecompressSync(encoded).equals(bytes)) throw new Error(`Brotli roundtrip failed: ${name}`);
    return writeObject(name + ".br", encoded, "br", type);
  };
  const kit = JSON.parse(await readFile(resolve(root, "public/harbour/kit/manifest.json"), "utf8"));
  const civic = JSON.parse(await readFile(resolve(root, "public/harbour/civic/manifest.json"), "utf8"));
  const layout = JSON.parse(await readFile(resolve(root, "src/harbour/data/layout.json"), "utf8"));
  // The eager pack carries only LOD hulls and shared props (the unused dinghy.glb stays out of the first frame).
  // Full hulls ride the deferred kit-full.pack and upgrade the BatchedMesh placeholders after reveal / on zoom.
  const kitFullFiles = kit.hulls.map((h) => `/harbour/kit/${h.file}`);
  const kitLodFiles = [
    ...kit.hulls.map((h) => {
      if (!h.lod) throw new Error(`Missing LOD hull: ${h.id}`);
      return `/harbour/kit/${h.lod}`;
    }),
    ...kit.props.filter((p) => p.id !== "dinghy").map((p) => `/harbour/kit/${p.file}`),
  ];
  for (const h of kit.hulls) h.capacity = glbCapacity(await readFile(resolve(root, "public/harbour/kit", h.file)));
  // v3 civic includes compiler-built kinds (the Alexandrian warehouse hall lives inside archipelago-*.glb),
  // so only kinds the civic kit manifest ships enter the eager civic pack.
  const civicFiles = [...new Set(layout.civic.filter((p) => civic.kinds[p.kind]).map((p) => `/harbour/civic/${civic.kinds[p.kind].file}`))];
  if (kitLodFiles.length !== 38 || new Set(kitLodFiles).size !== 38
    || kitFullFiles.length !== 34 || new Set(kitFullFiles).size !== 34
    || civicFiles.length !== 17 || new Set(civicFiles).size !== 17) throw new Error("Unexpected pack membership");
  const packSpecs = [["kit-lod.pack", kitLodFiles], ["kit-full.pack", kitFullFiles], ["civic.pack", civicFiles]];
  const packedModels = new Set(packSpecs.flatMap(([, files]) => files));
  const publicFiles = [...await walk(resolve(root, "public/harbour")), ...await walk(resolve(root, "public/fonts"))];
  // Compress/write packs, standalone files, and the sea NSD1 blob concurrently on the libuv pool,
  // then record into `registry` in deterministic order so `registry.release` stays byte-identical.
  const packsPromise = Promise.all(packSpecs.map(async ([name, files]) => {
    const parts = [], rows = []; let offset = 0;
    for (const url of files) {
      const bytes = await readFile(resolve(root, "public" + url));
      rows.push([url, offset, bytes.length]); parts.push(bytes); offset += bytes.length;
    }
    const directory = Buffer.from(JSON.stringify(rows)), header = Buffer.alloc(8);
    header.write("NFP1"); header.writeUInt32LE(directory.length, 4);
    const bytes = Buffer.concat([header, directory, ...parts]);
    const parsed = readAssetPack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    for (let i = 0; i < files.length; i++) {
      const [start, length] = parsed.entries[files[i]];
      if (!Buffer.from(parsed.bytes, start, length).equals(parts[i])) throw new Error(`Pack roundtrip failed: ${files[i]}`);
    }
    return { name, files, entry: await writeBrObject(name, bytes, "application/octet-stream") };
  }));
  // Do not deploy authoring GLBs, gzip siblings or the superseded image in the immutable set.
  const publicTasks = [];
  for (const file of publicFiles) {
    const original = "/" + relative(resolve(root, "public"), file).split("\\").join("/");
    if (original.endsWith(".gz") || original.endsWith(".json") || original.endsWith("/sea-sdf.webp")) continue;
    if (original.endsWith(".glb")) {
      if (!packedModels.has(original)) {
        publicTasks.push(readFile(file).then((bytes) => writeBrObject(original.slice(1), bytes, "model/gltf-binary"))
          .then((entry) => ({ kind: "model", original, entry })));
      }
    } else if (original.endsWith(".bin")) {
      publicTasks.push(readFile(file).then((bytes) => writeBrObject(original.slice(1), bytes, "application/octet-stream"))
        .then((entry) => ({ kind: "url", original, entry })));
    } else if (original.endsWith(".bvh")) {
      // Ride the existing `/harbour/_immutable/:hash/*.bin.br` header rule (octet-stream + Content-Encoding: br).
      publicTasks.push(readFile(file).then((bytes) => writeBrObject(original.slice(1) + ".bin", bytes, "application/octet-stream"))
        .then((entry) => ({ kind: "url", original, entry })));
    } else {
      publicTasks.push(readFile(file).then((bytes) => writeObject(original.slice(1), bytes))
        .then((entry) => ({ kind: "url", original, entry })));
    }
  }
  // Pixel-exact parity between sea-sdf.png and sea-sdf.webp is verified by compress-assets.mjs.
  const seaPromise = (async () => {
    const { data: rgba, info } = await sharp(resolve(root, "assets/harbour/sea-sdf.png")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const count = info.width * info.height, sea = Buffer.alloc(12 + count * 3);
    sea.write("NSD1"); sea.writeUInt32LE(info.width, 4); sea.writeUInt32LE(info.height, 8);
    for (let channel = 0; channel < 3; channel++) for (let y = 0; y < info.height; y++) {
      let previous = 0;
      for (let x = 0; x < info.width; x++) {
        const i = y * info.width + x, value = rgba[i * 4 + channel];
        if (rgba[i * 4 + 3] !== 255) throw new Error("Sea alpha must be opaque");
        sea[12 + channel * count + i] = (value - previous) & 255; previous = value;
      }
    }
    const decoded = decodeSdfBytes(sea.buffer.slice(sea.byteOffset, sea.byteOffset + sea.byteLength));
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      const a = (y * info.width + x) * 4, b = ((info.height - 1 - y) * info.width + x) * 4;
      for (let c = 0; c < 4; c++) if (decoded.data[b + c] !== rgba[a + c]) throw new Error("Sea RGBA roundtrip failed");
      if (decoded.coast[b / 4] !== rgba[a]) throw new Error("Sea coast roundtrip failed");
    }
    return writeBrObject("sea-sdf.bin", sea, "application/octet-stream");
  })();
  const [packResults, publicResults, seaEntry] = await Promise.all([packsPromise, Promise.all(publicTasks), seaPromise]);
  const packUrls = {};
  for (const { name, files, entry } of packResults) {
    const url = record(entry);
    packUrls[name] = url;
    for (const file of files) registry.models[file] = { url, entry: file };
  }
  for (const { kind, original, entry } of publicResults) {
    const url = record(entry);
    if (kind === "model") registry.models[original] = { url };
    else registry.urls[original] = url;
  }
  registry.urls["/harbour/sea-sdf.webp"] = record(seaEntry);
  // Rewrite references before hashing JSON. Original file/node fields remain the authoring/parser contract;
  // transport names the same hashed objects selected by AssetStore, including packed LODs.
  for (const [manifest, base] of [[kit, "/harbour/kit/"], [civic, "/harbour/civic/"]]) {
    for (const spec of [...(manifest.hulls ?? []), ...(manifest.lods ?? []), ...(manifest.props ?? []), ...Object.values(manifest.kinds ?? {}), ...Object.values(manifest.wreck_kit?.items ?? {})]) {
      if (spec.file && registry.models[base + spec.file]) spec.transport = registry.models[base + spec.file];
      if (spec.lod) spec.lodTransport = registry.models[base + spec.lod];
    }
    registry.urls[base + "manifest.json"] = await emit((base + "manifest.json").slice(1), Buffer.from(JSON.stringify(manifest)));
  }
  for (const file of publicFiles.filter((file) => file.endsWith(".json"))) {
    const original = "/" + relative(resolve(root, "public"), file).split("\\").join("/");
    if (original === "/harbour/kit/manifest.json" || original === "/harbour/civic/manifest.json") continue;
    let text = await readFile(file, "utf8");
    for (const [from, to] of Object.entries(registry.urls)) text = text.replaceAll(JSON.stringify(from), JSON.stringify(to));
    registry.urls[original] = await emit(original.slice(1), Buffer.from(text));
  }
  const css = await buildArrivalShellCss(await readFile(resolve(root, "public/arrival-shell.css"), "utf8"), registry.urls);
  registry.urls["/arrival-shell.css"] = await emit("arrival-shell.css", Buffer.from(css));
  const v3 = layout.version === 3;
  // v3 (Archipelago): sea + manifests first; cells, lighthouse, occlusion BVH and fairways trail at low priority.
  // The legacy v2 island, terrain, vegetation-instance and groundcover media is retired.
  const LOW_PRIORITY_PRELOADS = new Set(v3 ? [
    ...(layout.archipelago?.cells ?? []),
    "/harbour/lighthouse.glb",
    ...(layout.archipelago?.occlusionBvh ? [layout.archipelago.occlusionBvh] : []),
    ...(layout.sea.fairways ? [layout.sea.fairways] : []),
  ] : [
    "/harbour/lighthouse.glb",
    "/harbour/flora/vegetation.glb",
  ]);
  const preloadEntry = (original) => ({
    url: registry.models[original]?.url ?? registry.urls[original],
    ...(LOW_PRIORITY_PRELOADS.has(original) ? { fetchpriority: "low" } : {}),
  });
  registry.preloads = v3 ? [
    preloadEntry(layout.sea.sdf),
    ...(layout.sea.fairways ? [preloadEntry(layout.sea.fairways)] : []),
    preloadEntry("/harbour/civic/manifest.json"),
    preloadEntry("/harbour/kit/manifest.json"),
    // The two eager packs are requested once as inert same-origin fetch preloads; kit-full stays deferred.
    { url: packUrls["civic.pack"] },
    { url: packUrls["kit-lod.pack"] },
    ...(layout.archipelago?.cells ?? []).map(preloadEntry),
    ...(layout.archipelago?.occlusionBvh ? [preloadEntry(layout.archipelago.occlusionBvh)] : []),
    preloadEntry("/harbour/lighthouse.glb"),
  ] : [
    layout.sea.sdf,
    "/harbour/civic/manifest.json",
    "/harbour/kit/manifest.json",
    "/harbour/lighthouse.glb",
    "/harbour/flora/vegetation.glb",
  ].map(preloadEntry);
  if (registry.preloads.some((entry) => !entry.url)) throw new Error("Missing first-frame registry transport");
  registry.release = sha(Buffer.from(JSON.stringify({ urls: registry.urls, models: registry.models }))).slice(0, 24);
  await writeFile(resolve(output, "asset-registry.json"), JSON.stringify(registry));
  return registry;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = process.argv[process.argv.indexOf("--output") + 1];
  if (!process.argv.includes("--output") || !output) throw new Error("Usage: node scripts/harbour/build-asset-registry.mjs --output DIR");
  await mkdir(resolve(output), { recursive: true });
  const registry = await buildAssetRegistry(resolve(output));
  console.log(`asset registry ${registry.release}: ${registry.files.length} objects; exact 34/38/17 kit-full/kit-lod/civic packs, sea RGBA/coast and rig air drafts verified`);
}
