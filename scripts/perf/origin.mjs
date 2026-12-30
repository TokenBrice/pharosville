#!/usr/bin/env node
import { resolveLocalPharosEnv } from "../pharosville/local-api-env.mjs";
import http from "node:http";
import { readFile, stat, realpath } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { promisify, parseArgs } from "node:util";
import { gzip, brotliCompress, constants } from "node:zlib";

// The Pages handler and endpoint registry use extensionless TS imports that Node cannot resolve directly.
async function loadTypescriptEntry(entry) {
  const { build } = await import("esbuild");
  const path = fileURLToPath(new URL(`../../${entry}`, import.meta.url));
  const result = await build({ entryPoints: [path], bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent" });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
}

export async function loadEndpointPaths() {
  const { PHAROSVILLE_ENDPOINT_PATHS } = await loadTypescriptEntry("shared/lib/pharosville-endpoint-registry.ts");
  return PHAROSVILLE_ENDPOINT_PATHS;
}

export async function loadOriginEnv(root) {
  const { loadEnv } = await import("vite");
  const env = resolveLocalPharosEnv(root, loadEnv("development", root, "PHAROS_API_"));
  if (!env.PHAROS_API_KEY) throw new Error("Local API configuration missing; use npm run setup:local-api-key");
  return env;
}

const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".gz": "application/gzip", ".glb": "model/gltf-binary", ".webp": "image/webp", ".avif": "image/avif", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".m4a": "audio/mp4", ".webm": "audio/webm",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".bin": "application/octet-stream", ".bvh": "application/octet-stream", ".ktx2": "image/ktx2",
};
const compressBr = promisify(brotliCompress), compressGzip = promisify(gzip);
function accepts(header, encoding) {
  const entries = String(header ?? "").split(",").map((entry) => entry.trim().split(";"));
  const found = entries.find(([name]) => name === encoding) ?? entries.find(([name]) => name === "*");
  return !!found && !found.slice(1).some((part) => /^\s*q=0(?:\.0*)?\s*$/.test(part));
}
async function send(req, res, status, body, headers) {
  let bytes = Buffer.from(body);
  const h = { ...headers };
  const compressible = /^(text\/|application\/(?:json|javascript|manifest\+json))/.test(h["content-type"] ?? "");
  if (status === 200 && !h["content-encoding"] && compressible && bytes.length > 1000) {
    h.vary = h.vary ? `${h.vary}, Accept-Encoding` : "Accept-Encoding";
    if (accepts(req.headers["accept-encoding"], "br")) {
      bytes = await compressBr(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }); h["content-encoding"] = "br";
    } else if (accepts(req.headers["accept-encoding"], "gzip")) {
      bytes = await compressGzip(bytes); h["content-encoding"] = "gzip";
    }
  }
  if (![204, 304].includes(status)) h["content-length"] = bytes.length;
  else delete h["content-length"];
  res.writeHead(status, h);
  res.end(req.method === "HEAD" || [204, 304].includes(status) ? undefined : bytes);
}
async function serve(req, res, { port, dist, env, onRequest, rules }) {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith("/api/")) {
      // Forward validators as well as the method; browser-managed 304 body reuse stays real.
      const response = await onRequest({ request: new Request(url, { method: req.method, headers: req.headers }), env,
        params: { path: url.pathname.split("/").slice(2) }, waitUntil: (promise) => void promise.catch(() => {}) });
      await send(req, res, response.status, await response.arrayBuffer(), Object.fromEntries(response.headers));
      return;
    }
    let path;
    try { path = decodeURIComponent(url.pathname); }
    catch { res.writeHead(400); res.end("Bad Request"); return; }
    for (const rule of rules) if (rule.pattern.test(path)) {
      for (const [name, value] of Object.entries(rule.headers)) res.setHeader(name, value);
    }
    if (!["GET", "HEAD"].includes(req.method)) { res.writeHead(405, { allow: "GET, HEAD" }); res.end(); return; }
    let file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
    if (!file.startsWith(dist + sep)) { res.writeHead(403); res.end(); return; }
    let info;
    try { info = await stat(file); if (!info.isFile()) throw new Error("not a file"); }
    catch {
      if (extname(path)) { res.writeHead(404); res.end("Not found"); return; }
      file = resolve(dist, "index.html"); info = await stat(file);
    }
    const canonical = await realpath(file);
    if (!canonical.startsWith(dist + sep)) { res.writeHead(403); res.end(); return; }
    const data = await readFile(canonical);
    const etag = `"${createHash("sha1").update(data).digest("hex")}"`;
    // Live Pages JSON revalidates immediately; unlisted media uses its observed 60-second default.
    const headers = { "content-type": mime[extname(file)] ?? "application/octet-stream",
      "cache-control": `public, max-age=${/\.(?:json|html|webmanifest)$/.test(file) ? 0 : 60}, must-revalidate`,
      etag, "last-modified": info.mtime.toUTCString() };
    for (const rule of rules) if (rule.pattern.test(path)) Object.assign(headers, rule.headers);
    const validators = String(req.headers["if-none-match"] ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, ""));
    const unchanged = req.headers["if-none-match"] !== undefined
      ? validators.includes(etag) || validators.includes("*")
      : req.headers["if-modified-since"] && Math.floor(info.mtimeMs / 1000) <= Math.floor(Date.parse(req.headers["if-modified-since"]) / 1000);
    await send(req, res, unchanged ? 304 : 200, unchanged ? Buffer.alloc(0) : data, headers);
  } catch {
    // Never log a thrown upstream error: it could contain server-only configuration.
    res.writeHead(500, { "content-type": "application/json" }); res.end('{"error":"Local origin failed"}');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    help: { type: "boolean" }, dist: { type: "string", default: "dist" },
    port: { type: "string", default: "4180" },
  } });
  if (values.help) {
    console.log("Usage: node scripts/perf/origin.mjs [--dist dist] [--port 4180]\nServes a build with public/_headers, compression and the real Pages API proxy.\nLoads PHAROS_API_* exactly like Vite (development mode); never prints the key.\nLocal HTTP/1.1 only: no Cloudflare edge cache or CDN transport emulation.");
    process.exit(0);
  }
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const dist = await realpath(resolve(values.dist));
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--port must be 1–65535");
  const env = await loadOriginEnv(root);
  const [{ onRequest }, { parseCloudflareHeaders }] = await Promise.all([
    loadTypescriptEntry("functions/api/[[path]].ts"), import("../pharosville/check-security-headers.mjs"),
  ]);
  // Pages placeholders match one path segment; its single splat may span nested directories.
  const rules = [...parseCloudflareHeaders(await readFile(resolve(root, "public/_headers"), "utf8"))].map(([route, headers]) => ({
    pattern: new RegExp(`^${route.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/:[A-Za-z]\w*/g, "[^/]+").replace(/\*/g, ".*")}$`),
    headers: Object.fromEntries(headers),
  }));
  const server = http.createServer((req, res) => serve(req, res, { port, dist, env, onRequest, rules }));
  server.listen(port, "127.0.0.1", () => console.log(`Performance origin ready http://127.0.0.1:${port}/ (dist + real Pages proxy; no edge cache)`));
}
