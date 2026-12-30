#!/usr/bin/env node
// Counts the same per-mesh positions and primitive indices as GLTFLoader + bakeGltf(wreck).
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { glbCapacity, readGlbJson } from "./glb-json.mjs";

const check = process.argv.includes("--check");
const kit = resolve(dirname(fileURLToPath(import.meta.url)), "../../public/harbour/kit");
const path = resolve(kit, "manifest.json");
/** The manifest's own format, shared with every Blender exporter that writes it: other lanes' bytes survive a rewrite. */
const serialize = (manifest) => `${JSON.stringify(manifest, null, 2)}\n`;

function itemCapacity(item) {
  const gltf = readGlbJson(readFileSync(resolve(kit, item.file)));
  const count = (bare) => glbCapacity(gltf, bare ? { skipNode: (node) => node.name === "epitaph" } : undefined);
  return { full: count(false), ...(item.kind === "wreck" && item.nodes.some((n) => n.name === "epitaph") ? { bare: count(true) } : {}) };
}

const source = readFileSync(path, "utf8");
const manifest = JSON.parse(source);
const items = manifest.wreck_kit?.items;
if (!Array.isArray(items) || !items.length) throw new Error(`${path} has no wreck_kit items`);
const stale = [];
for (const item of items) {
  const capacity = itemCapacity(item);
  if (JSON.stringify(item.capacity) !== JSON.stringify(capacity)) stale.push(item.id);
  item.capacity = capacity;
}
if (check) {
  if (stale.length) throw new Error(`Stale wreck capacity: ${stale.join(", ")}`);
} else if (serialize(manifest) !== source) {
  const staged = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(staged, serialize(manifest));
    // Blender exporters update this manifest under a lock Node cannot take: never publish over a newer one.
    if (readFileSync(path, "utf8") !== source) throw new Error(`${path} changed while the capacities were counted: run again`);
    renameSync(staged, path);
  } finally { rmSync(staged, { force: true }); }
}
console.log(`Wreck capacity ${check ? "verified" : `generated (${stale.length} changed)`}: ${items.length} items`);
