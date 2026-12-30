#!/usr/bin/env node
/** Retain exactly one generation besides the deployed one: the live release, or — when redeploying the same
 *  release — the live release's own retained previous generation. Never an older inherited generation.
 *
 *    node scripts/harbour/retain-assets.mjs [dist] [origin] [--allow-initial]
 *
 *  Fails closed: a live origin without a readable registry stops the deploy, because skipping retention breaks every
 *  open tab. Only the first deployment to a new origin has none; pass --allow-initial for it. */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { get as httpsGet } from "node:https";
import { get as httpGet } from "node:http";

/** Immutable objects on disk in `dist`, as registry URLs. */
async function immutableUrls(dist) {
  const entries = await readdir(resolve(dist, "harbour/_immutable"), { recursive: true, withFileTypes: true })
    .catch((error) => { if (error.code === "ENOENT") return []; throw error; });
  return entries.filter((e) => e.isFile()).map((e) => `/${relative(dist, resolve(e.parentPath, e.name)).split("\\").join("/")}`);
}

export async function retainAssets(dist, origin, fetcher = fetch, { allowInitial = false } = {}) {
  dist = resolve(dist);
  const localPath = resolve(dist, "asset-registry.json"), current = JSON.parse(await readFile(localPath, "utf8"));
  const url = new URL("/asset-registry.json", origin);
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error("Retention origin must use HTTPS");
  const res = await fetcher(url, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
  // An origin that never had a registry answers 404, or Pages' HTML SPA fallback with status 200. So does a passing
  // edge or WAF fault on one that has: only the operator can tell them apart.
  if (res.status === 404 || (res.ok && (res.headers.get("content-type") ?? "").includes("text/html"))) {
    if (!allowInitial) {
      throw new Error(`Live asset registry missing at ${url.href} (HTTP ${res.status}${res.ok ? ", HTML" : ""}): refusing to deploy without retention. Pass --allow-initial only for an origin's first deployment`);
    }
    console.log("No live asset registry yet; initial immutable deployment"); return;
  }
  if (!res.ok) throw new Error(`Live asset registry: HTTP ${res.status}`);
  const live = await res.json().catch((cause) => { throw new Error("Invalid live asset registry: not JSON", { cause }); });
  const validGeneration = (g) => g !== null && typeof g === "object" && /^[a-f0-9]{24}$/.test(g.release)
    && Array.isArray(g.files) && g.files.length <= 2048;
  if (live?.version !== 1 || !validGeneration(live)) throw new Error("Invalid live asset registry");
  // A fresh artifact of the live release (A→B, then B again) must keep carrying B's retained A, or A-only
  // lazy assets vanish for A tabs still open. A different live release is itself the generation to retain.
  let previous;
  const own = new Set(current.files.map((file) => file.url));
  // A dist/ retained for an earlier deployment still holds that generation; a rerun after a failed copy is fine.
  const refuseForeign = async (retained) => {
    const expected = new Set([...own, ...retained.map((file) => file?.url)]);
    const foreign = (await immutableUrls(dist)).filter((file) => !expected.has(file));
    if (foreign.length) throw new Error(`${dist} already carries ${foreign.length} object(s) of an older asset registry generation (${foreign[0]}): rebuild it`);
  };
  if (live.release !== current.release) previous = { release: live.release, files: live.files };
  else if (live.previous === undefined) { await refuseForeign([]); console.log("Live asset generation unchanged; no previous generation to carry"); return; }
  else if (!validGeneration(live.previous) || live.previous.release === current.release) throw new Error("Invalid live previous generation");
  else previous = { release: live.previous.release, files: live.previous.files };
  await refuseForeign(previous.files);
  let copied = 0;
  for (const file of previous.files) {
    if (!/^\/harbour\/_immutable\/[a-f0-9]{24}\/[a-zA-Z0-9_./-]+$/.test(file.url) || file.url.split("/").includes("..")
      || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > 24 * 1024 * 1024
      || !file.url.startsWith(`/harbour/_immutable/${file.sha256.slice(0, 24)}/`) || (file.encoding !== null && file.encoding !== "br")) {
      throw new Error("Unsafe live asset registry entry");
    }
    if (own.has(file.url)) continue;
    // Raw HTTP, not fetch: preserve the stored Brotli body byte-for-byte across encoder upgrades.
    const assetUrl = new URL(file.url, origin);
    const asset = await new Promise((resolveResponse, reject) => {
      const req = (assetUrl.protocol === "https:" ? httpsGet : httpGet)(assetUrl, {
        headers: { "accept-encoding": file.encoding ?? "identity" }, timeout: 30_000,
      }, resolveResponse);
      req.on("error", reject); req.on("timeout", () => req.destroy(new Error("Asset retention timeout")));
    });
    if (asset.statusCode !== 200 || (file.encoding === "br" && asset.headers["content-encoding"] !== "br")) {
      asset.destroy(); throw new Error(`Retained asset ${file.url}: HTTP ${asset.statusCode} or encoding mismatch`);
    }
    const chunks = []; let size = 0;
    for await (const chunk of asset) {
      size += chunk.length;
      if (size > file.bytes) { asset.destroy(); throw new Error(`Retained asset exceeds declared size: ${file.url}`); }
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, size);
    if (bytes.length !== file.bytes || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
      throw new Error(`Retained asset hash mismatch: ${file.url}`);
    }
    const target = resolve(dist, `.${file.url}`);
    await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes); copied++;
  }
  // Snapshot only the retained generation's own files. Never recursively import previous.previous.
  current.previous = previous;
  const staged = `${localPath}.${process.pid}.tmp`;
  try { await writeFile(staged, JSON.stringify(current)); await rename(staged, localPath); } finally { await rm(staged, { force: true }); }
  console.log(`Retained ${copied} objects from ${previous.release}; current + previous only`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals: [dist = "dist", origin = "https://pharosville.pharos.watch", ...rest] } = parseArgs({
    allowPositionals: true, options: { "allow-initial": { type: "boolean", default: false } },
  });
  if (rest.length) throw new Error("Usage: node scripts/harbour/retain-assets.mjs [dist] [origin] [--allow-initial]");
  await retainAssets(dist, origin, fetch, { allowInitial: values["allow-initial"] });
}
