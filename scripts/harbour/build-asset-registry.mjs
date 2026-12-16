#!/usr/bin/env node
/** One lossless registry for build-time URLs, manifests, preload hints and runtime transport. */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import sharp from "sharp";
import { readAssetPack } from "../../src/harbour/engine/asset-pack.ts";
import { decodeSdfBytes } from "../../src/harbour/ocean/sdf-codec.ts";
import { assertRigAirDrafts } from "./rig-air-draft.mts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const br = (bytes) => brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });
/** Exact baked-geometry vertex/index footprint of one GLB (the same per-primitive accessor counts GLTFLoader reads). */
function glbCapacity(bytes) {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67) throw new Error("Not a GLB");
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
async function walk(dir) {
  return (await Promise.all((await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => e.isDirectory() ? walk(resolve(dir, e.name)) : [resolve(dir, e.name)]))).flat();
}

export async function buildAssetRegistry(output) {
  // Gate 4: a hull's air draft is her class's (hull-air-drafts.json masthead_m), never her own rig: a lateen's yard
  // peak stands 1.2-2.3 m above its recorded masthead and is covered only by a taller class peer. Measure every kit
  // hull's real peak (set + furled, full + LOD) and refuse to ship a kit where any rig tops its class's bridge clearance.
  await assertRigAirDrafts(root);
  const registry = { version: 1, release: "", urls: {}, models: {}, preloads: [], files: [] };
  const emit = async (name, bytes, encoding = null, type = null) => {
    const digest = sha(bytes), url = `/harbour/_immutable/${digest.slice(0, 24)}/${name}`;
    const path = resolve(output, `.${url}`);
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes);
    if (!registry.files.some((f) => f.url === url)) registry.files.push({ url, sha256: digest, bytes: bytes.length, encoding, type });
    return url;
  };
  const emitBr = async (name, bytes, type) => {
    const encoded = br(bytes);
    if (!brotliDecompressSync(encoded).equals(bytes)) throw new Error(`Brotli roundtrip failed: ${name}`);
    return emit(name + ".br", encoded, "br", type);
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
  const packUrls = {};
  for (const [name, files] of [["kit-lod.pack", kitLodFiles], ["kit-full.pack", kitFullFiles], ["civic.pack", civicFiles]]) {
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
    const url = await emitBr(name, bytes, "application/octet-stream");
    packUrls[name] = url;
    for (const file of files) registry.models[file] = { url, entry: file };
  }
  const publicFiles = [...await walk(resolve(root, "public/harbour")), ...await walk(resolve(root, "public/fonts"))];
  // Do not deploy authoring GLBs, gzip siblings or the superseded image in the immutable set.
  for (const file of publicFiles) {
    const original = "/" + relative(resolve(root, "public"), file).split("\\").join("/");
    if (original.endsWith(".gz") || original.endsWith(".json") || original.endsWith("/sea-sdf.webp")) continue;
    if (original.endsWith(".glb")) {
      if (!registry.models[original]) registry.models[original] = { url: await emitBr(original.slice(1), await readFile(file), "model/gltf-binary") };
    } else if (original.endsWith(".bin")) {
      registry.urls[original] = await emitBr(original.slice(1), await readFile(file), "application/octet-stream");
    } else if (original.endsWith(".bvh")) {
      // Ride the existing `/harbour/_immutable/:hash/*.bin.br` header rule (octet-stream + Content-Encoding: br).
      registry.urls[original] = await emitBr(original.slice(1) + ".bin", await readFile(file), "application/octet-stream");
    } else registry.urls[original] = await emit(original.slice(1), await readFile(file));
  }
  const { data: rgba, info } = await sharp(resolve(root, "assets/harbour/sea-sdf.png")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const webp = await sharp(resolve(root, "public/harbour/sea-sdf.webp")).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== webp.info.width || info.height !== webp.info.height || !rgba.equals(webp.data)) throw new Error("Sea source/WebP differ");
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
  registry.urls["/harbour/sea-sdf.webp"] = await emitBr("sea-sdf.bin", sea, "application/octet-stream");
  for (const name of ["terrain-splat", "terrain-topo"]) {
    const [src, dst] = await Promise.all([
      sharp(resolve(root, `assets/harbour/${name}.png`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
      sharp(resolve(root, `public/harbour/${name}.webp`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    ]);
    if (src.info.width !== dst.info.width || src.info.height !== dst.info.height || !src.data.equals(dst.data)) {
      throw new Error(`Terrain source/WebP differ: ${name}`);
    }
  }
  // Rewrite references before hashing JSON. Original file/node fields remain the authoring/parser contract;
  // transport names the same hashed objects selected by AssetStore, including packed LODs.
  for (const [manifest, base] of [[kit, "/harbour/kit/"], [civic, "/harbour/civic/"]]) {
    for (const spec of [...(manifest.hulls ?? []), ...(manifest.lods ?? []), ...(manifest.props ?? []), ...Object.values(manifest.kinds ?? {}), ...Object.values(manifest.wreck_kit?.items ?? {})]) {
      if (spec.file && registry.models[base + spec.file]) spec.transport = registry.models[base + spec.file];
      if (spec.lod) spec.lodTransport = registry.models[base + spec.lod];
    }
    registry.urls[base + "manifest.json"] = await emit((base + "manifest.json").slice(1), Buffer.from(JSON.stringify(manifest)));
  }
  for (const file of publicFiles.filter((file) => file.endsWith(".json") && !file.endsWith("/manifest.json"))) {
    const original = "/" + relative(resolve(root, "public"), file).split("\\").join("/");
    let text = await readFile(file, "utf8");
    for (const [from, to] of Object.entries(registry.urls)) text = text.replaceAll(JSON.stringify(from), JSON.stringify(to));
    registry.urls[original] = await emit(original.slice(1), Buffer.from(text));
  }
  let css = await readFile(resolve(root, "public/arrival-shell.css"), "utf8");
  for (const [from, to] of Object.entries(registry.urls)) css = css.replaceAll(from, to);
  registry.urls["/arrival-shell.css"] = await emit("arrival-shell.css", Buffer.from(css));
  const v3 = layout.version === 3;
  // v3 (Archipelago): sea + manifests first; cells, lighthouse, occlusion BVH and fairways trail at low priority.
  // The legacy v2 island/terrain/vegetation/groundcover set is not on the v3 first frame.
  const LOW_PRIORITY_PRELOADS = new Set(v3 ? [
    ...(layout.archipelago?.cells ?? []),
    "/harbour/lighthouse.glb",
    ...(layout.archipelago?.occlusionBvh ? [layout.archipelago.occlusionBvh] : []),
    ...(layout.sea.fairways ? [layout.sea.fairways] : []),
  ] : [
    "/harbour/island.glb",
    "/harbour/lighthouse.glb",
    "/harbour/terrain-splat.webp",
    "/harbour/terrain-topo.webp",
    "/harbour/flora/vegetation.glb",
    "/harbour/flora/vegetation-instances.bin",
    "/harbour/groundcover.bin",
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
    "/harbour/island.glb",
    "/harbour/lighthouse.glb",
    "/harbour/terrain-splat.webp",
    "/harbour/terrain-topo.webp",
    "/harbour/flora/vegetation.glb",
    ...(registry.urls["/harbour/flora/vegetation-instances.bin"] ? ["/harbour/flora/vegetation-instances.bin"] : []),
    ...(registry.urls["/harbour/groundcover.bin"] ? ["/harbour/groundcover.bin"] : []),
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
