#!/usr/bin/env node
/**
 * Pages transport check for every content-hashed object in a build's asset registry.
 *   (default)  fetches through the maintained shared browser; never launches another one
 *   --http     pure Node, no browser: status, content-encoding, cache-control, type and decoded bytes, with retries
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { brotliDecompressSync } from "node:zlib";

const CONCURRENCY = 8;
/** Waits before each `--http` attempt (45 s total): a new deployment can take ~25–30 s to reach the production hostname. */
export const HTTP_RETRY_DELAYS_MS = [0, 5_000, 15_000, 25_000];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function loadExpected(dist) {
  const registry = JSON.parse(await readFile(resolve(dist, "asset-registry.json"), "utf8"));
  if (!registry.files?.length) throw new Error("asset-registry.json lists no files");
  return Promise.all(registry.files.map(async (file) => {
    const stored = await readFile(resolve(dist, `.${file.url}`));
    if (sha256(stored) !== file.sha256) throw new Error(`Local hash mismatch: ${file.url}`);
    const bytes = file.encoding === "br" ? brotliDecompressSync(stored) : stored;
    return { ...file, decodedHash: sha256(bytes), decodedBytes: bytes.length };
  }));
}

/** Whether a Cache-Control value lets shared caches keep an object for exactly one year without revalidating it. */
export function isImmutableCachePolicy(value) {
  const directives = (value ?? "").toLowerCase().split(",").map((directive) => directive.trim()).filter(Boolean);
  const names = directives.map((directive) => directive.split("=")[0].trim());
  return directives.includes("public") && directives.includes("immutable")
    && directives.includes("max-age=31536000") && names.filter((name) => name === "max-age").length === 1
    && !names.some((name) => ["private", "no-cache", "no-store"].includes(name));
}

/** What is wrong with one delivered object, or null. */
async function httpProblem(file, origin, fetchImpl) {
  try {
    const response = await fetchImpl(new URL(file.url, origin), {
      headers: { "accept-encoding": "br" }, redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return `HTTP ${response.status}`;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const encoding = response.headers.get("content-encoding"), type = response.headers.get("content-type");
    const cache = response.headers.get("cache-control");
    if (file.encoding && encoding !== file.encoding) return `content-encoding ${encoding}, expected ${file.encoding}`;
    if (file.type && type !== file.type) return `content-type ${type}, expected ${file.type}`;
    if (!isImmutableCachePolicy(cache)) return `cache-control ${cache || "missing"}, expected a public one-year immutable policy`;
    if (bytes.length !== file.decodedBytes || sha256(bytes) !== file.decodedHash) return `${bytes.length} decoded bytes do not match the build's ${file.decodedBytes}`;
    return null;
  } catch (error) {
    return `request failed: ${error.cause?.message ?? error.message}`;
  }
}

/** Checks `files` over plain HTTP, retrying only the ones that failed. Returns `{ url, problem }` for the rest. */
export async function checkHttpDelivery(files, origin, {
  fetchImpl = fetch, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), delays = HTTP_RETRY_DELAYS_MS,
} = {}) {
  let failures = files.map((file) => ({ file, problem: "not checked" }));
  for (const [attempt, delay] of delays.entries()) {
    if (delay) await sleep(delay);
    const next = [];
    for (let start = 0; start < failures.length; start += CONCURRENCY) {
      next.push(...await Promise.all(failures.slice(start, start + CONCURRENCY).map(async ({ file }) => (
        { file, problem: await httpProblem(file, origin, fetchImpl) }
      ))));
    }
    failures = next.filter(({ problem }) => problem !== null);
    if (failures.length === 0) break;
    console.log(`Attempt ${attempt + 1}/${delays.length}: ${failures.length} of ${files.length} objects are not delivered correctly.`);
  }
  return failures.map(({ file, problem }) => ({ url: file.url, problem }));
}

async function checkBrowserDelivery(expected, origin) {
  const { captureLock, connectShared } = await import("./shared-browser.mjs");
  const release = await captureLock();
  let browser, context;
  try {
    browser = await connectShared(); context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(new URL("/robots.txt", origin).href, { waitUntil: "commit" });
    const { cacheControls, ...results } = await page.evaluate(async ({ files, chunkSize }) => {
      Object.defineProperty(window, "DecompressionStream", { value: undefined, configurable: true });
      const failed = new Array(files.length).fill(null), cacheControls = new Array(files.length).fill(null);
      for (let start = 0; start < files.length; start += chunkSize) {
        await Promise.all(files.slice(start, start + chunkSize).map(async (file, offset) => {
          const response = await fetch(file.url), bytes = await response.arrayBuffer();
          const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((n) => n.toString(16).padStart(2, "0")).join("");
          cacheControls[start + offset] = response.headers.get("cache-control");
          if (response.status !== 200 || hash !== file.decodedHash || bytes.byteLength !== file.decodedBytes
            || (file.encoding && response.headers.get("content-encoding") !== file.encoding)
            || (file.type && response.headers.get("content-type") !== file.type)) {
            failed[start + offset] = file.url;
          }
        }));
      }
      return { userAgent: navigator.userAgent, objects: files.length, jsDecompressionStream: typeof DecompressionStream, failures: failed, cacheControls };
    }, { files: expected, chunkSize: CONCURRENCY });
    results.failures = expected
      .filter((_file, index) => results.failures[index] !== null || !isImmutableCachePolicy(cacheControls[index]))
      .map((file) => file.url);
    console.log(JSON.stringify(results, null, 2));
    if (results.failures.length) throw new Error("Browser HTTP asset transport mismatch");
  } finally {
    // A failed close must not leave the shared capture lock held.
    try {
      await context?.close().catch(() => {});
      await browser?.close().catch(() => {});
    } finally { await release(); }
  }
}

async function main() {
  const { values, positionals: [dist, origin, ...rest] } = parseArgs({ allowPositionals: true, options: { http: { type: "boolean" } } });
  if (!dist || !origin || rest.length) {
    throw new Error("Usage: node scripts/harbour/check-asset-delivery.mjs BUILT_DIR https://PREVIEW.pages.dev [--http]");
  }
  const expected = await loadExpected(dist);
  if (!values.http) return checkBrowserDelivery(expected, origin);
  const failures = await checkHttpDelivery(expected, origin);
  if (failures.length) {
    throw new Error(`HTTP asset transport mismatch:\n${failures.map(({ url, problem }) => `- ${url}: ${problem}`).join("\n")}`);
  }
  console.log(`HTTP asset delivery verified: ${expected.length} immutable objects from ${origin}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
