#!/usr/bin/env node
import { spawn } from "node:child_process";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS } from "../../shared/lib/pharosville-smoke-matrix.ts";
import { discoverPharosApiConfig } from "./local-api-env.mjs";
import { DEFAULT_REQUEST_TIMEOUT_MS, parsePositiveInt } from "./smoke-local-api.mjs";

const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const SHUTDOWN_GRACE_MS = 5_000;
const MAX_LOG_LINES = 60;

function usage() {
  return [
    "Usage: node scripts/pharosville/smoke-dev-proxy.mjs [--port <number>] [--startup-timeout-ms <number>] [--request-timeout-ms <number>]",
    "",
    "Starts local Vite, probes allowlisted /api/* endpoints through the local proxy, and exits non-zero on failures.",
  ].join("\n");
}

function parseArgs(argv) {
  let port = null;
  let startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS;
  let requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    }

    if (arg === "--port") {
      const next = argv[index + 1];
      if (!next) throw new Error("--port requires a value");
      port = parsePort(next);
      index += 1;
      continue;
    }

    if (arg === "--startup-timeout-ms") {
      const next = argv[index + 1];
      if (!next) throw new Error("--startup-timeout-ms requires a value");
      startupTimeoutMs = parsePositiveInt(next, "--startup-timeout-ms");
      index += 1;
      continue;
    }

    if (arg === "--request-timeout-ms") {
      const next = argv[index + 1];
      if (!next) throw new Error("--request-timeout-ms requires a value");
      requestTimeoutMs = parsePositiveInt(next, "--request-timeout-ms");
      index += 1;
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return { port, startupTimeoutMs, requestTimeoutMs };
}

function parsePort(value) {
  if (!/^\d+$/.test(value)) {
    throw new Error("--port must be an integer between 1 and 65535");
  }
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("--port must be an integer between 1 and 65535");
  }
  return port;
}

function stripAnsi(value) {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001B\[[0-9;]*m/g, "");
}

function appendLog(logLines, line) {
  if (!line) return;
  logLines.push(line);
  if (logLines.length > MAX_LOG_LINES) {
    logLines.splice(0, logLines.length - MAX_LOG_LINES);
  }
}

/** Resolves to a bindable loopback port: `requested`, or a free one. Rejects when `requested` is already in use. */
async function claimPort(requested) {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", (error) => {
      reject(error.code === "EADDRINUSE" ? new Error(`Port ${requested} is already in use`) : error);
    });
    server.listen(requested ?? 0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function hasExited(child) {
  // `exitCode` stays null when a signal ended the process; `pid` is undefined when it never started.
  return child.pid === undefined || child.exitCode !== null || child.signalCode !== null;
}

function waitForProcessExit(child) {
  return new Promise((resolve) => {
    if (hasExited(child)) resolve();
    else child.once("exit", () => resolve());
  });
}

function killTree(child, signal) {
  try {
    // npm may exit without stopping Vite, so signal the whole group the detached child leads.
    if (process.platform !== "win32") process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    child.kill(signal);
  }
}

export async function shutdownProcess(child, graceMs = SHUTDOWN_GRACE_MS) {
  if (!child || hasExited(child)) return;

  const exited = waitForProcessExit(child);
  killTree(child, "SIGTERM");
  let timer;
  const graceExpired = new Promise((resolve) => {
    timer = setTimeout(resolve, graceMs);
  });
  try {
    await Promise.race([exited, graceExpired]);
  } finally {
    clearTimeout(timer);
  }
  if (hasExited(child)) return;

  killTree(child, "SIGKILL");
  await exited;
}

function startViteServer({ port, env }) {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const child = spawn(npmCmd, ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd: process.cwd(),
    detached: process.platform !== "win32",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const logs = [];
  const captureLogs = (chunk) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      appendLog(logs, stripAnsi(line).trim());
    }
  };
  child.stdout.on("data", captureLogs);
  child.stderr.on("data", captureLogs);
  child.on("error", (error) => appendLog(logs, error.message));
  return { child, logs };
}

async function pollHttp(url, signal) {
  for (;;) {
    try {
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
      });
      await response.body?.cancel();
      if (response.status < 500) return;
    } catch {
      // Not listening yet.
    }
    await delay(200, undefined, { signal });
  }
}

/** Resolves once `url` answers; rejects as soon as `child` exits or the deadline passes. Leaves no timer behind. */
export async function waitForHttp(url, { child, timeoutMs }) {
  const polling = new AbortController();
  let timer;
  let onExit;
  let onError;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Vite did not become reachable at ${url} within ${timeoutMs}ms`)), timeoutMs);
  });
  const childFailed = new Promise((_, reject) => {
    onExit = (code, signal) => reject(new Error(`Vite exited before ready (code=${code}, signal=${signal})`));
    onError = reject;
    child.once("exit", onExit);
    child.once("error", onError);
    if (child.exitCode !== null || child.signalCode !== null) onExit(child.exitCode, child.signalCode);
  });

  try {
    await Promise.race([childFailed, deadline, pollHttp(url, polling.signal)]);
  } finally {
    clearTimeout(timer);
    polling.abort();
    child.off("exit", onExit);
    child.off("error", onError);
  }
}

function isJsonContentType(response) {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  return contentType.includes("application/json") || contentType.includes("+json");
}

async function smokeEndpoint(baseUrl, path, requestTimeoutMs) {
  const url = new URL(path, baseUrl);
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(requestTimeoutMs),
  });

  if (!response.ok) {
    const snippet = (await response.text()).slice(0, 240).replace(/\s+/g, " ").trim();
    throw new Error(`${response.status} ${response.statusText}${snippet ? ` ${snippet}` : ""}`);
  }

  const proxyHeader = response.headers.get("x-pharosville-proxy");
  if (proxyHeader !== "1") {
    throw new Error(`missing x-pharosville-proxy: 1 (got ${proxyHeader ?? "null"})`);
  }

  if (!isJsonContentType(response)) {
    const contentType = response.headers.get("content-type") ?? "missing";
    throw new Error(`non-JSON content-type: ${contentType}`);
  }

  try {
    await response.json();
  } catch {
    throw new Error("invalid JSON body");
  }

  return response.status;
}

async function runSmoke(baseUrl, requestTimeoutMs) {
  const failures = [];
  for (const path of PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS) {
    try {
      const status = await smokeEndpoint(baseUrl, path, requestTimeoutMs);
      console.log(`✓ ${path} ${status}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${path}: ${message}`);
      console.log(`✗ ${path}`);
    }
  }

  if (failures.length > 0) {
    console.error("\n[smoke-dev-proxy] failures:");
    for (const failure of failures) {
      console.error(`- ${failure}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`\n[smoke-dev-proxy] OK (${PHAROSVILLE_SMOKE_ALLOWLIST_ENDPOINTS.length} endpoints)`);
}

async function main() {
  const { port: providedPort, startupTimeoutMs, requestTimeoutMs } = parseArgs(process.argv.slice(2));
  const discovered = discoverPharosApiConfig(process.cwd());

  if (!discovered.apiKey) {
    console.error("[smoke-dev-proxy] No local PHAROS_API_KEY found.");
    if (discovered.checkedPaths.length > 0) {
      console.error("Checked:");
      for (const path of discovered.checkedPaths) {
        console.error(`- ${path}`);
      }
    }
    process.exit(1);
  }

  const selectedPort = await claimPort(providedPort);
  const env = {
    ...process.env,
    PHAROS_API_BASE: discovered.apiBase,
    PHAROS_API_KEY: discovered.apiKey,
  };

  console.log(`[smoke-dev-proxy] starting vite on port ${selectedPort}`);

  const { child, logs } = startViteServer({ port: selectedPort, env });
  const serverUrl = `http://127.0.0.1:${selectedPort}/`;

  let signalHandling = false;
  const handleSignal = (signal) => {
    if (signalHandling) return;
    signalHandling = true;
    shutdownProcess(child)
      .finally(() => {
        process.exit(signal === "SIGINT" ? 130 : 143);
      });
  };
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);

  let failed = true;
  try {
    await waitForHttp(serverUrl, { child, timeoutMs: startupTimeoutMs });
    console.log(`[smoke-dev-proxy] probing ${serverUrl}`);
    await runSmoke(serverUrl, requestTimeoutMs);
    failed = Boolean(process.exitCode);
  } finally {
    // The child leads its own process group, so a Ctrl-C during shutdown must still reach the handler.
    await shutdownProcess(child);
    process.removeListener("SIGINT", handleSignal);
    process.removeListener("SIGTERM", handleSignal);
    if (failed && logs.length > 0) {
      console.error("\n[smoke-dev-proxy] vite logs:");
      for (const line of logs) {
        console.error(line);
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("[smoke-dev-proxy] failed");
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
