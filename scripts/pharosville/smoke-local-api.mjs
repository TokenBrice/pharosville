#!/usr/bin/env node
import { pathToFileURL } from "node:url";

import { PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS } from "../../shared/lib/pharosville-smoke-matrix.ts";
import { discoverPharosApiConfig } from "./local-api-env.mjs";

export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

function usage() {
  return [
    "Usage: node scripts/pharosville/smoke-local-api.mjs [--request-timeout-ms <number>]",
    "",
    "Probes the allowlisted upstream API endpoints with the local PHAROS_API_KEY and exits non-zero on failures.",
  ].join("\n");
}

export function parsePositiveInt(value, label) {
  const parsed = /^\d+$/.test(value ?? "") ? Number(value) : 0;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return parsed;
}

function parseArgs(argv) {
  const parsed = { help: false, requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--request-timeout-ms") {
      index += 1;
      parsed.requestTimeoutMs = parsePositiveInt(argv[index], arg);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return parsed;
}

/** The timeout covers the body as well as the headers: the signal also aborts `response.json()`. */
export async function smokeEndpoint(apiBase, apiKey, path, requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const response = await fetch(`${apiBase}${path}`, {
    headers: {
      Accept: "application/json",
      "X-API-Key": apiKey,
    },
    redirect: "manual",
    signal: AbortSignal.timeout(requestTimeoutMs),
  });

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  const okJson = response.ok && (contentType.includes("application/json") || contentType.includes("+json"));
  if (!okJson) {
    const snippet = (await response.text()).slice(0, 240).replace(/\s+/g, " ").trim();
    throw new Error(`${path} -> ${response.status} ${response.statusText} (${contentType || "no content-type"}) ${snippet}`);
  }

  try {
    await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${path} -> invalid JSON body`, { cause: error });
    throw error;
  }
  return {
    status: response.status,
    dataAge: response.headers.get("x-data-age") ?? "n/a",
    cacheControl: response.headers.get("cache-control") ?? "n/a",
  };
}

async function main() {
  const { help, requestTimeoutMs } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log(usage());
    return;
  }

  const discovered = discoverPharosApiConfig(process.cwd());
  if (!discovered.apiKey) {
    console.error("No local PHAROS_API_KEY found for API smoke.");
    if (discovered.checkedPaths.length > 0) {
      console.error("Checked:");
      for (const path of discovered.checkedPaths) {
        console.error(`- ${path}`);
      }
    }
    process.exit(1);
  }

  console.log(`Using API base: ${discovered.apiBase}`);
  console.log(`API key source: ${discovered.source}`);

  const failures = [];
  for (const endpoint of PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS) {
    try {
      const result = await smokeEndpoint(discovered.apiBase, discovered.apiKey, endpoint, requestTimeoutMs);
      console.log(`✓ ${endpoint} (${result.status}) age=${result.dataAge} cache=${result.cacheControl}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(message.startsWith(endpoint) ? message : `${endpoint} -> ${message}`);
      console.error(`✗ ${endpoint}`);
    }
  }

  if (failures.length > 0) {
    console.error("\nLocal API smoke failed:");
    for (const failure of failures) {
      console.error(`- ${failure}`);
    }
    process.exit(1);
  }

  console.log("\nLocal API smoke passed for all allowlisted endpoints.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
