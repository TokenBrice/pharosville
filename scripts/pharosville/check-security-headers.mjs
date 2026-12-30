#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_URL = "https://pharosville.pharos.watch";
// `/?sel=` keeps the functions/index.ts HTMLRewriter (recognised selection) path covered.
export const DEFAULT_PATHS = ["/", "/?sel=ship.usdc-circle", "/api/stablecoins", "/api/chains"];

export const REQUIRED_PERMISSIONS_POLICY_FEATURES = [
  "accelerometer",
  "ambient-light-sensor",
  "autoplay",
  "battery",
  "camera",
  "clipboard-read",
  "display-capture",
  "document-domain",
  "encrypted-media",
  "fullscreen",
  "geolocation",
  "gyroscope",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "picture-in-picture",
  "publickey-credentials-get",
  "screen-wake-lock",
  "serial",
  "sync-xhr",
  "usb",
  "web-share",
  "xr-spatial-tracking",
];

/**
 * Features the page itself may use, and no other origin: the Garden-era Stay
 * mode took the window fullscreen and kept the screen awake (not yet ported to
 * the Harbour). Every other required feature stays denied with `()`.
 */
export const SELF_ONLY_PERMISSIONS_POLICY_FEATURES = ["fullscreen", "screen-wake-lock"];

const REQUIRED_CSP_DIRECTIVES = {
  "base-uri": ["'self'"],
  "connect-src": ["'self'"],
  "default-src": ["'self'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
  "img-src": ["'self'"],
  "object-src": ["'none'"],
  "script-src": ["'self'"],
  "style-src": ["'self'"],
};

// Required on the DOCUMENT policy only (the `/*` block that serves the app
// shell). They are load-bearing for the world, not hardening slack: SVG fleet
// logos decode through object URLs and every runtime GLB is meshopt-compressed,
// so a policy without them silently ships the procedural fallback lighthouse,
// fallback hulls and blank sails. The JSON proxy under /api/* runs no script
// and carries its own tighter policy, so these are not demanded there.
const REQUIRED_DOCUMENT_CSP_SOURCES = {
  "img-src": ["blob:"],
  "script-src": ["'wasm-unsafe-eval'"],
};

const APPROVED_CSP_SOURCES = {
  ...REQUIRED_CSP_DIRECTIVES,
  "img-src": ["'self'", "data:", "blob:"],
  "script-src": ["'self'", "'wasm-unsafe-eval'"],
};

// The JSON proxy decodes no image from an object URL and compiles no WebAssembly.
const APPROVED_API_CSP_SOURCES = {
  ...REQUIRED_CSP_DIRECTIVES,
  "img-src": ["'self'", "data:"],
};

function parsePolicyDirectives(value) {
  const directives = new Map();
  for (const part of value.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const [name, ...sources] = tokens;
    if (directives.has(name.toLowerCase())) throw new Error(`duplicate ${name}`);
    directives.set(name.toLowerCase(), sources);
  }
  return directives;
}

export function validateCsp(value, { document = true } = {}) {
  const findings = [];
  let directives;
  try { directives = parsePolicyDirectives(value); }
  catch (error) { return [error.message]; }

  for (const [name, requiredSources] of Object.entries(REQUIRED_CSP_DIRECTIVES)) {
    const sources = directives.get(name);
    if (!sources) {
      findings.push(`missing ${name}`);
      continue;
    }
    const required = document
      ? [...requiredSources, ...(REQUIRED_DOCUMENT_CSP_SOURCES[name] ?? [])]
      : requiredSources;
    for (const source of required) {
      if (!sources.includes(source)) findings.push(`${name} missing ${source}`);
    }
  }

  const approved = document ? APPROVED_CSP_SOURCES : APPROVED_API_CSP_SOURCES;
  for (const [name, sources] of directives) {
    if (!Object.hasOwn(approved, name)) findings.push(`unapproved directive ${name}`);
    for (const source of sources) {
      if (!(approved[name] ?? []).includes(source)) findings.push(`${name} uses unapproved source ${source}`);
      if (source === "*" || /^https:\/\/\*\./i.test(source)) {
        findings.push(`${name} uses wildcard source ${source}`);
      }
    }
  }

  return findings;
}

export function validatePermissionsPolicy(value) {
  const findings = [];
  const directives = new Map();
  for (const part of value.split(",")) {
    // A structured-field dictionary: one member a browser cannot parse discards the whole header.
    const [, feature, allowlist] = /^([a-z][a-z0-9_.*-]*)=(\S.*)$/.exec(part.trim()) ?? [];
    if (!feature) findings.push(`malformed entry ${JSON.stringify(part.trim())}`);
    else if (directives.has(feature)) findings.push(`duplicate ${feature}`);
    else directives.set(feature, allowlist);
  }

  for (const feature of REQUIRED_PERMISSIONS_POLICY_FEATURES) {
    const allowlist = directives.get(feature);
    if (!allowlist) {
      findings.push(`missing ${feature}=()`);
      continue;
    }
    const expected = SELF_ONLY_PERMISSIONS_POLICY_FEATURES.includes(feature) ? "(self)" : "()";
    if (allowlist !== expected) {
      findings.push(expected === "()" ? `${feature} must be denied with ()` : `${feature} must be self-only with (self)`);
    }
  }
  for (const [feature, allowlist] of directives) {
    if (!REQUIRED_PERMISSIONS_POLICY_FEATURES.includes(feature) && allowlist !== "()" && allowlist !== "(self)") {
      findings.push(`${feature} must be denied with () or self-only with (self)`);
    }
  }

  return findings;
}

const HSTS_MIN_MAX_AGE_SEC = 31_536_000;

function validateHsts(value) {
  const directives = value.split(";").map((part) => part.trim().toLowerCase()).filter(Boolean);
  const maxAges = directives.filter((directive) => directive.startsWith("max-age"));
  const maxAge = Number(/^max-age\s*=\s*"?(\d+)"?$/.exec(maxAges[0] ?? "")?.[1] ?? NaN);
  return [
    ...(maxAges.length === 1 && Number.isFinite(maxAge) ? [] : ["missing or malformed max-age"]),
    ...(maxAge < HSTS_MIN_MAX_AGE_SEC ? [`max-age must be at least ${HSTS_MIN_MAX_AGE_SEC}`] : []),
    ...["includeSubDomains", "preload"].filter((name) => !directives.includes(name.toLowerCase())).map((name) => `missing ${name}`),
  ];
}

const exactly = (expected) => (value) => (value.trim().toLowerCase() === expected.toLowerCase() ? [] : [`must be ${expected}`]);

/** `findings(value, { document })`: only the CSP differs between documents and the JSON under `/api/*`. */
export const SECURITY_HEADER_DEFINITIONS = {
  "strict-transport-security": { label: "HSTS", findings: validateHsts },
  "content-security-policy": { label: "CSP", findings: validateCsp },
  "cross-origin-opener-policy": { label: "COOP", findings: exactly("same-origin") },
  "cross-origin-resource-policy": { label: "CORP", findings: exactly("same-origin") },
  "x-content-type-options": { label: "X-Content-Type-Options", findings: exactly("nosniff") },
  "x-frame-options": { label: "X-Frame-Options", findings: exactly("DENY") },
  "referrer-policy": { label: "Referrer-Policy", findings: exactly("strict-origin-when-cross-origin") },
  "permissions-policy": { label: "Permissions-Policy", findings: validatePermissionsPolicy },
};

function usage() {
  return [
    "Usage: node scripts/pharosville/check-security-headers.mjs [--url <https://pharosville.pharos.watch>]",
    "       node scripts/pharosville/check-security-headers.mjs --static [public/_headers]",
    "",
    "Verifies required response security headers for key public and API endpoints,",
    "or statically checks public/_headers and the Pages Functions' own headers before deploy.",
  ].join("\n");
}

function parseArgs(argv) {
  let baseUrl = process.env.SMOKE_UI_URL || DEFAULT_URL;
  let staticHeadersPath = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    }
    if (arg === "--url") {
      const value = argv[index + 1];
      if (!value) throw new Error("--url requires a value");
      baseUrl = value;
      index += 1;
      continue;
    }
    if (arg === "--static") {
      const next = argv[index + 1];
      if (next && !next.startsWith("--")) {
        staticHeadersPath = next;
        index += 1;
      } else {
        staticHeadersPath = "public/_headers";
      }
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return { baseUrl, staticHeadersPath };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function getPathChecks(path) {
  const document = !path.startsWith("/api/");
  const checks = Object.entries(SECURITY_HEADER_DEFINITIONS)
    .map(([name, { label, findings }]) => ({ name, label, findings: (value) => findings(value, { document }) }));
  return document ? checks : [...checks, {
    name: "x-pharosville-proxy",
    label: "x-pharosville-proxy",
    findings: (value) => (value === "1" ? [] : ["missing from API responses"]),
  }];
}

async function fetchWithTimeout(url, timeoutMs = 12_000) {
  return fetch(url, {
    headers: {
      Accept: "application/json,text/html;q=0.9,*/*;q=0.8",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function checkPath(base, path) {
  const url = new URL(path, base).toString();
  const response = await fetchWithTimeout(url);
  assert(response.ok, `${path} must return success (${response.status})`);

  for (const check of getPathChecks(path)) {
    const value = response.headers.get(check.name);
    if (!value) {
      throw new Error(`${path} missing ${check.label} (${check.name})`);
    }
    const findings = check.findings(value);
    if (findings.length > 0) {
      throw new Error(`${path} failed ${check.label} validation: ${findings.join(", ")}; received '${value}'`);
    }
  }

  return response;
}

/**
 * Reads `_headers` the way Pages does: indentation means nothing, `! Name` detaches a header a wider route set, and a
 * line Pages would ignore is a finding, because the header it was meant to carry never ships.
 */
export function parseCloudflareHeaderEntries(text) {
  const routes = new Map();
  const findings = [];
  let entries = null;

  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^(?:\/|[^\s/]+:\/\/)/.test(line)) {
      entries = routes.get(line) ?? [];
      routes.set(line, entries);
      continue;
    }
    const detach = line.startsWith("!") && !line.includes(":");
    const colonIndex = line.indexOf(":");
    const name = (detach ? line.slice(1) : line.slice(0, Math.max(0, colonIndex))).trim().toLowerCase();
    const value = detach ? "" : line.slice(colonIndex + 1).trim();
    if (!entries || !name || /\s/.test(name) || (!detach && !value)) {
      findings.push(`line ${index + 1} is not a route, comment, "Name: value" or "! Name": ${line}`);
      continue;
    }
    entries.push({ name, value, detach });
  }

  return { routes, findings };
}

/** Route → header → value, for callers that serve the file. A repeated header keeps its last value. */
export function parseCloudflareHeaders(text) {
  return new Map([...parseCloudflareHeaderEntries(text).routes].map(([route, entries]) => (
    [route, new Map(entries.filter(({ detach }) => !detach).map(({ name, value }) => [name, value]))]
  )));
}

const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "public, max-age=0, must-revalidate";
const REQUIRED_ROUTE_HEADERS = {
  "/assets/*": { "cache-control": IMMUTABLE },
  "/harbour/_immutable/*": { "cache-control": IMMUTABLE },
  "/harbour/_immutable/:hash/*.glb.br": { "content-type": "model/gltf-binary", "content-encoding": "br" },
  "/harbour/_immutable/:hash/*.pack.br": { "content-type": "application/octet-stream", "content-encoding": "br" },
  "/harbour/_immutable/:hash/*.bin.br": { "content-type": "application/octet-stream", "content-encoding": "br" },
  "/asset-registry.json": { "cache-control": REVALIDATE },
  "/arrival-shell.css": { "cache-control": REVALIDATE },
  "/fonts/*": { "cache-control": REVALIDATE },
};

export function validateStaticHeadersText(text) {
  const { routes, findings } = parseCloudflareHeaderEntries(text);
  const rootEntries = routes.get("/*");
  if (!rootEntries) {
    return [...findings, "public/_headers missing /* route policy block"];
  }

  for (const [name, { label }] of Object.entries(SECURITY_HEADER_DEFINITIONS)) {
    if (!rootEntries.some((entry) => entry.name === name && !entry.detach)) findings.push(`/* missing ${label} (${name})`);
  }

  for (const [route, entries] of routes) {
    const required = REQUIRED_ROUTE_HEADERS[route] ?? {};
    const seen = new Set();
    for (const { name, value, detach } of entries) {
      const config = SECURITY_HEADER_DEFINITIONS[name];
      if (config && detach) findings.push(`${route} detaches ${config.label} (${name})`);
      if (detach) continue;
      // Pages joins repeats with a comma, so the last one does not win.
      if (seen.has(name) && (config || Object.hasOwn(required, name))) findings.push(`${route} repeats ${name}`);
      seen.add(name);
      for (const finding of config?.findings(value) ?? []) findings.push(`${route} ${config.label}: ${finding}`);
      if (name === "cache-control" && /\bimmutable\b/i.test(value) && required[name] !== IMMUTABLE) {
        findings.push(`${route} is a stable name and must not be immutable`);
      }
    }
  }

  for (const [route, headers] of Object.entries(REQUIRED_ROUTE_HEADERS)) {
    for (const [name, expected] of Object.entries(headers)) {
      const actual = routes.get(route)?.findLast((entry) => entry.name === name && !entry.detach)?.value;
      if (actual !== expected) findings.push(`${route} ${name} must be "${expected}", found ${actual === undefined ? "none" : `"${actual}"`}`);
    }
  }

  return findings;
}

const LOG_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";
const quotedHeaders = (source) => Object.fromEntries([...source.matchAll(/^\s*"([a-z-]+)": "([^"]*)",?$/gm)].map(([, name, value]) => [name, value]));

const functionBody = (source, name) => new RegExp(`^(?:export )?function ${name}\\([\\s\\S]*?\\n\\}$`, "m").exec(source)?.[0] ?? "";

/** `/_log` sends the shared policy only while both of its response builders go through the shared helpers. */
function logSendsBaseHeaders(shared, log) {
  return /for \(const \[name, value\] of Object\.entries\(BASE_SECURITY_RESPONSE_HEADERS\)\)/.test(functionBody(shared, "withSecurityHeaders"))
    && /^\s*return withSecurityHeaders\(/m.test(functionBody(shared, "jsonErrorResponse"))
    && /^\s*return withSecurityHeaders\(/m.test(functionBody(log, "noContent"))
    && /^\s*return jsonErrorResponse\(/m.test(functionBody(log, "rejected"))
    && ["withSecurityHeaders", "jsonErrorResponse"].every((name) => (
      new RegExp(`^import \\{[^}]*\\b${name}\\b[^}]*\\} from "\\./_shared";$`, "m").test(log)
    ));
}

/** `_headers` never reaches a Function response, so the Functions repeat the policy; hold the copies to the static one. */
export function validateFunctionHeaders({ shared, api, log }, staticText) {
  const findings = [];
  const root = parseCloudflareHeaders(staticText).get("/*") ?? new Map();
  const base = quotedHeaders(/BASE_SECURITY_RESPONSE_HEADERS = \{([\s\S]*?)\n\}/.exec(shared)?.[1] ?? "");
  for (const name of Object.keys(SECURITY_HEADER_DEFINITIONS)) {
    if (name === "content-security-policy") continue;
    if (!base[name] || base[name] !== root.get(name)) findings.push(`functions/_shared.ts ${name} differs from public/_headers /*`);
  }
  const apiCsp = quotedHeaders(api)["content-security-policy"];
  for (const finding of apiCsp ? validateCsp(apiCsp, { document: false }) : ["missing"]) findings.push(`functions/api/[[path]].ts CSP: ${finding}`);
  const logHeaders = quotedHeaders(log);
  if (logHeaders["content-security-policy"] !== LOG_CSP) findings.push(`functions/_log.ts CSP must be "${LOG_CSP}"`);
  if (logHeaders["cache-control"] !== "no-store") findings.push("functions/_log.ts cache-control must be no-store");
  const coop = "cross-origin-opener-policy";
  // A value of its own must be the right one; without one, the shared policy has to supply it.
  if (Object.hasOwn(logHeaders, coop) ? logHeaders[coop] !== "same-origin" : base[coop] !== "same-origin" || !logSendsBaseHeaders(shared, log)) {
    findings.push(`functions/_log.ts must send ${coop}: same-origin`);
  }
  if (!/request\.method !== "POST"\) \{\s*return rejected\([^;]*\b405,\s*\{\s*"?allow"?:\s*"POST"\s*\}\s*\);/i.test(log)
    || !/^\s*return jsonErrorResponse\([^;]*,\s*headers\);/m.test(functionBody(log, "rejected"))) {
    findings.push("functions/_log.ts 405 must send Allow: POST");
  }
  return findings;
}

function checkStaticHeadersFile(headersPath) {
  const resolvedPath = resolve(headersPath);
  const staticText = readFileSync(resolvedPath, "utf8");
  const functionSource = (path) => readFileSync(fileURLToPath(new URL(`../../functions/${path}`, import.meta.url)), "utf8");
  const findings = [
    ...validateStaticHeadersText(staticText),
    ...validateFunctionHeaders({
      shared: functionSource("_shared.ts"), api: functionSource("api/[[path]].ts"), log: functionSource("_log.ts"),
    }, staticText),
  ];
  if (findings.length > 0) {
    throw new Error(`Static security header policy failed:\n- ${findings.join("\n- ")}`);
  }
  console.log(`Static security header policy checks passed for ${headersPath}.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.staticHeadersPath) {
    checkStaticHeadersFile(args.staticHeadersPath);
    return;
  }

  const base = new URL(args.baseUrl);

  if (base.protocol !== "https:") {
    throw new Error(`Security header verification requires HTTPS. Received ${base.protocol}`);
  }

  console.log(`Checking security headers for ${base.toString().replace(/\/$/, "")}`);
  // Probe concurrently; allSettled keeps output and the reported error in DEFAULT_PATHS order.
  const results = await Promise.allSettled(DEFAULT_PATHS.map((path) => checkPath(base, path)));
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") throw result.reason;
    const contentType = result.value.headers.get("content-type") ?? "";
    console.log(`- ${DEFAULT_PATHS[index]}: ${result.value.status} (${contentType})`);
  }

  console.log("\nSecurity header policy checks passed.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
