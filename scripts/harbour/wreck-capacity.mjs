#!/usr/bin/env node
// Counts the same per-mesh positions and primitive indices as GLTFLoader + bakeGltf(wreck).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { glbCapacity, readGlbJson } from "./glb-json.mjs";

const kit = resolve(dirname(fileURLToPath(import.meta.url)), "../../public/harbour/kit");
const path = resolve(kit, "manifest.json");
let source = readFileSync(path, "utf8");
const manifest = JSON.parse(source);
for (const item of manifest.wreck_kit.items) {
  const gltf = readGlbJson(readFileSync(resolve(kit, item.file)));
  const count = (bare) => glbCapacity(gltf, bare ? { skipNode: (node) => node.name === "epitaph" } : undefined);
  const capacity = { full: count(false), ...(item.kind === "wreck" && item.nodes.some((n) => n.name === "epitaph") ? { bare: count(true) } : {}) };
  if (process.argv.includes("--check")) {
    if (JSON.stringify(item.capacity) !== JSON.stringify(capacity)) throw new Error(`Stale wreck capacity: ${item.id}`);
  } else {
    // Keep unrelated authored manifest bytes intact (other asset lanes own them).
    const id = source.indexOf(`"id": ${JSON.stringify(item.id)}`, source.indexOf('"wreck_kit"'));
    const start = source.lastIndexOf("{", id);
    let end = start, depth = 0, quoted = false, escaped = false;
    for (; end < source.length; end++) {
      const c = source[end];
      if (quoted) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') quoted = false; }
      else if (c === '"') quoted = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) { end++; break; }
    }
    const original = source.slice(start, end), object = JSON.parse(original);
    const indent = source.slice(source.lastIndexOf("\n", id) + 1, id);
    const value = JSON.stringify(capacity, null, 1).replaceAll("\n", `\n${indent}`);
    let updated;
    if (object.capacity) {
      const offset = original.indexOf('"capacity": '), tail = original.slice(offset + 12);
      const old = JSON.stringify(object.capacity, null, 1).replaceAll("\n", `\n${indent}`);
      updated = original.slice(0, offset + 12) + tail.replace(old, value);
    } else {
      const line = original.lastIndexOf("\n");
      updated = original.slice(0, line) + `,\n${indent}"capacity": ${value}` + original.slice(line);
    }
    source = source.slice(0, start) + updated + source.slice(end);
  }
}
if (!process.argv.includes("--check")) writeFileSync(path, source);
console.log(`Wreck capacity ${process.argv.includes("--check") ? "verified" : "generated"}: ${manifest.wreck_kit.items.length} items`);
