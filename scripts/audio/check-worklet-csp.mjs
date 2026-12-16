#!/usr/bin/env node
/**
 * CSP-safe AudioWorklet spike check.
 *
 * Builds a temporary entry importing AUDIO_LIMITER_WORKLET_URL with a real
 * production-mode Vite build into a temporary outDir (never touching dist/),
 * serves the result with the exact headers parsed from public/_headers, and
 * processes a +6 dBFS pulse through an OfflineAudioContext in the shared
 * headless Chrome (connectShared + captureLock only; no browser launch).
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "vite";

import { captureLock, connectShared } from "../harbour/shared-browser.mjs";
import {
  parseCloudflareHeaders,
  validateCsp,
  validatePermissionsPolicy,
  validateStaticHeadersText,
} from "../pharosville/check-security-headers.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const headersPath = resolve(repoRoot, "public/_headers");
const workletUrlModulePath = resolve(repoRoot, "src/harbour/audio/worklets/limiter-url.ts");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const headersText = readFileSync(headersPath, "utf8");
  const staticFindings = validateStaticHeadersText(headersText);
  assert(staticFindings.length === 0, `public/_headers failed validation: ${staticFindings.join("; ")}`);
  const headerBlocks = parseCloudflareHeaders(headersText);
  const rootHeaders = headerBlocks.get("/*");
  assert(rootHeaders, "public/_headers is missing the /* block");
  const assetHeaders = headerBlocks.get("/assets/*") ?? new Map();

  const cspPolicy = rootHeaders.get("content-security-policy") ?? "";
  const permissionsPolicy = rootHeaders.get("permissions-policy") ?? "";
  const contentTypeOptions = rootHeaders.get("x-content-type-options") ?? "";
  assert(validateCsp(cspPolicy).length === 0, "public/_headers CSP failed policy validation");
  assert(validatePermissionsPolicy(permissionsPolicy).length === 0, "public/_headers Permissions-Policy failed validation");
  assert(
    cspPolicy.includes("script-src 'self' 'wasm-unsafe-eval'"),
    `public/_headers CSP must allow script-src 'self' 'wasm-unsafe-eval': ${cspPolicy}`,
  );
  assert(contentTypeOptions === "nosniff", `public/_headers X-Content-Type-Options must be nosniff: ${contentTypeOptions}`);
  assert(/(?:^|,\s*)autoplay=\(\)/.test(permissionsPolicy), "public/_headers Permissions-Policy must deny autoplay=()");

  const cacheRoot = join(repoRoot, ".cache");
  mkdirSync(cacheRoot, { recursive: true });
  const tempRoot = mkdtempSync(join(cacheRoot, "worklet-csp-"));
  const buildOutDir = join(tempRoot, "dist");
  const spikeEntry = join(tempRoot, "spike.js");
  const importSpecifier = relative(tempRoot, workletUrlModulePath.replace(/\.ts$/, "")).split(sep).join("/");
  writeFileSync(
    spikeEntry,
    [
      `import { AUDIO_LIMITER_WORKLET_URL } from ${JSON.stringify(importSpecifier)};`,
      "globalThis.__AUDIO_LIMITER_WORKLET_URL__ = AUDIO_LIMITER_WORKLET_URL;",
      "",
    ].join("\n"),
  );

  // Mirror the production build settings from vite.config.ts without the
  // app-shell plugins that require the full index.html/harbour-app bundle.
  await build({
    configFile: false,
    root: repoRoot,
    mode: "production",
    publicDir: false,
    logLevel: "error",
    esbuild: { drop: ["debugger"], pure: ["console.warn", "console.debug"] },
    resolve: {
      alias: {
        "@": resolve(repoRoot, "src"),
        "@shared": resolve(repoRoot, "shared"),
      },
    },
    build: {
      target: "es2022",
      outDir: buildOutDir,
      emptyOutDir: true,
      minify: "terser",
      terserOptions: { compress: { passes: 2 } },
      chunkSizeWarningLimit: 1000,
      rollupOptions: { input: spikeEntry },
    },
  });

  const assetsDir = join(buildOutDir, "assets");
  assert(existsSync(assetsDir), "Vite build did not emit an assets directory");
  const assetNames = readdirSync(assetsDir);
  const workletAssetNames = assetNames.filter((name) => /^audio-limiter\.worklet-[A-Za-z0-9_-]+\.js$/.test(name));
  assert(
    workletAssetNames.length === 1,
    `Expected one emitted audio-limiter worklet asset, found: ${workletAssetNames.join(", ") || "(none)"} in ${assetNames.join(", ")}`,
  );
  const workletAssetName = workletAssetNames[0];
  const workletAssetPath = join(assetsDir, workletAssetName);
  const workletAssetSource = readFileSync(workletAssetPath, "utf8");
  assert(!workletAssetSource.includes("import.meta"), `${workletAssetName} must not contain import.meta`);
  assert(
    workletAssetSource.includes("pharos-lookahead-limiter"),
    `${workletAssetName} does not register the pharos-lookahead-limiter processor`,
  );
  assert(
    workletAssetSource.includes("registerProcessor"),
    `${workletAssetName} does not call registerProcessor`,
  );

  const builtJsNames = assetNames.filter((name) => name.endsWith(".js"));
  const mainAssetName = builtJsNames.find(
    (name) => name !== workletAssetName
      && readFileSync(join(assetsDir, name), "utf8").includes(workletAssetName),
  );
  assert(mainAssetName, "Could not find the entry chunk embedding the worklet URL");
  const mainSource = readFileSync(join(assetsDir, mainAssetName), "utf8");
  const expectedWorkletUrl = `/assets/${workletAssetName}`;
  assert(
    /^\/assets\/[A-Za-z0-9._-]+\.js$/.test(expectedWorkletUrl),
    `Worklet URL is not a same-origin /assets/*.js path: ${expectedWorkletUrl}`,
  );
  assert(
    [`"${expectedWorkletUrl}"`, `'${expectedWorkletUrl}'`, `\`${expectedWorkletUrl}\``]
      .some((literal) => mainSource.includes(literal)),
    `Emitted entry chunk does not embed the same-origin worklet URL literal ${expectedWorkletUrl}`,
  );
  assert(
    !/(?:data:|blob:)[^"'`\s]*audio-limiter\.worklet/.test(mainSource),
    "Emitted entry chunk contains a data:/blob: audio worklet URL",
  );

  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "<head><meta charset=\"utf-8\"><title>AudioWorklet CSP spike</title></head>",
    "<body>",
    '<script src="/probe.js"></script>',
    `<script type="module" src="/assets/${mainAssetName}"></script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
  const probeScript = [
    "globalThis.__WORKLET_CSP_VIOLATIONS__ = [];",
    'document.addEventListener("securitypolicyviolation", (event) => {',
    "  globalThis.__WORKLET_CSP_VIOLATIONS__.push({",
    "    blockedURI: event.blockedURI,",
    "    effectiveDirective: event.effectiveDirective,",
    "    violatedDirective: event.violatedDirective,",
    "  });",
    "});",
    "",
  ].join("\n");

  let server;
  let release;
  let context;
  let page;
  try {
    server = createServer((request, response) => {
      try {
        const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
        const pathname = decodeURIComponent(requestUrl.pathname);
        for (const [name, value] of rootHeaders) response.setHeader(name, value);
        if (pathname.startsWith("/assets/")) {
          for (const [name, value] of assetHeaders) response.setHeader(name, value);
        }
        if (pathname === "/" || pathname === "/index.html") {
          response.statusCode = 200;
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.end(html);
          return;
        }
        if (pathname === "/probe.js") {
          response.statusCode = 200;
          response.setHeader("Content-Type", "text/javascript; charset=utf-8");
          response.end(probeScript);
          return;
        }
        if (pathname === "/favicon.ico") {
          response.statusCode = 204;
          response.end();
          return;
        }
        if (pathname.startsWith("/assets/")) {
          const assetName = pathname.slice("/assets/".length);
          if (!assetNames.includes(assetName)) {
            response.statusCode = 404;
            response.end("not found");
            return;
          }
          response.statusCode = 200;
          response.setHeader(
            "Content-Type",
            assetName.endsWith(".js") ? "text/javascript; charset=utf-8" : "application/octet-stream",
          );
          response.end(readFileSync(join(assetsDir, assetName)));
          return;
        }
        response.statusCode = 404;
        response.end("not found");
      } catch (error) {
        response.statusCode = 500;
        response.end(error instanceof Error ? error.message : String(error));
      }
    });
    await new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(0, "127.0.0.1", resolveListen);
    });
    const address = server.address();
    assert(address && typeof address === "object", "Could not resolve local spike server port");
    const origin = `http://127.0.0.1:${address.port}`;

    const assetProbe = await fetch(`${origin}${expectedWorkletUrl}`);
    assert(assetProbe.ok, `Worklet asset probe failed with ${assetProbe.status}`);
    assert(
      assetProbe.headers.get("content-type") === "text/javascript; charset=utf-8",
      `Worklet asset Content-Type mismatch: ${assetProbe.headers.get("content-type")}`,
    );
    assert(
      assetProbe.headers.get("x-content-type-options") === "nosniff",
      `Worklet asset X-Content-Type-Options mismatch: ${assetProbe.headers.get("x-content-type-options")}`,
    );
    assert(
      assetProbe.headers.get("content-security-policy") === cspPolicy,
      "Worklet asset CSP header does not match public/_headers",
    );
    assert(
      assetProbe.headers.get("permissions-policy") === permissionsPolicy,
      "Worklet asset Permissions-Policy header does not match public/_headers",
    );
    assert(
      assetProbe.headers.get("cache-control") === (assetHeaders.get("cache-control") ?? ""),
      "Worklet asset Cache-Control header does not match public/_headers",
    );
    await assetProbe.body?.cancel();

    release = await captureLock("standard");
    const browser = await connectShared("standard");
    context = await browser.newContext();
    page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => {
      pageErrors.push(error instanceof Error ? error.message : String(error));
    });

    const pageResponse = await page.goto(origin, { waitUntil: "load", timeout: 30_000 });
    assert(pageResponse?.ok(), `Spike page failed to load (${pageResponse?.status() ?? "no response"})`);
    await page.waitForFunction(
      () => typeof globalThis.__AUDIO_LIMITER_WORKLET_URL__ === "string",
      undefined,
      { timeout: 15_000 },
    );
    const servedWorkletUrl = await page.evaluate(() => globalThis.__AUDIO_LIMITER_WORKLET_URL__);
    assert(
      typeof servedWorkletUrl === "string"
        && /^\/assets\/[A-Za-z0-9._-]+\.js$/.test(servedWorkletUrl)
        && !servedWorkletUrl.includes("data:")
        && !servedWorkletUrl.includes("blob:"),
      `AUDIO_LIMITER_WORKLET_URL is not a same-origin /assets/*.js path: ${String(servedWorkletUrl)}`,
    );
    assert(
      servedWorkletUrl === expectedWorkletUrl,
      `Served worklet URL ${servedWorkletUrl} does not match emitted asset ${expectedWorkletUrl}`,
    );

    const render = await page.evaluate(async () => {
      const workletUrl = globalThis.__AUDIO_LIMITER_WORKLET_URL__;
      const sampleRate = 48_000;
      const offline = new OfflineAudioContext(2, 12_000, sampleRate);
      await offline.audioWorklet.addModule(workletUrl);
      const limiter = new AudioWorkletNode(offline, "pharos-lookahead-limiter", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: "explicit",
        channelInterpretation: "speakers",
      });
      const source = offline.createBufferSource();
      const buffer = offline.createBuffer(2, 4_800, sampleRate);
      for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
        const data = buffer.getChannelData(channel);
        // +6.02 dBFS pulse: amplitude 2.0 from 20 ms to 70 ms.
        for (let frame = 960; frame < 3_360; frame += 1) data[frame] = 2;
      }
      source.buffer = buffer;
      source.connect(limiter);
      limiter.connect(offline.destination);
      source.start(0);
      const rendered = await offline.startRendering();
      let peak = 0;
      for (let channel = 0; channel < rendered.numberOfChannels; channel += 1) {
        const data = rendered.getChannelData(channel);
        for (let frame = 0; frame < data.length; frame += 1) {
          const magnitude = Math.abs(data[frame]);
          if (magnitude > peak) peak = magnitude;
        }
      }
      return {
        frames: rendered.length,
        peak,
        peakDb: peak > 0 ? 20 * Math.log10(peak) : Number.NEGATIVE_INFINITY,
        sampleRate: rendered.sampleRate,
      };
    });

    const violations = await page.evaluate(() => globalThis.__WORKLET_CSP_VIOLATIONS__ ?? []);
    assert(
      violations.length === 0,
      `CSP securitypolicyviolation events: ${JSON.stringify(violations)}`,
    );
    assert(
      consoleErrors.length === 0 && pageErrors.length === 0,
      `Console/CSP errors: ${JSON.stringify({ consoleErrors, pageErrors })}`,
    );
    assert(
      Number.isFinite(render.peak) && render.peak > 0.5,
      `Worklet rendered an unexpected peak: ${JSON.stringify(render)}`,
    );
    const maxAllowedPeak = 10 ** (-1.4 / 20);
    assert(
      render.peak <= maxAllowedPeak,
      `Worklet output peak ${render.peakDb.toFixed(3)} dBFS exceeds -1.4 dBFS (${render.peak.toFixed(6)} > ${maxAllowedPeak.toFixed(6)})`,
    );
    console.log(
      `AudioWorklet CSP spike passed: ${servedWorkletUrl} peak ${render.peakDb.toFixed(3)} dBFS (${render.peak.toFixed(6)}) from +6.02 dBFS pulse at ${render.sampleRate} Hz`,
    );
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
    await release?.();
    if (server?.listening) {
      server.closeAllConnections?.();
      await new Promise((resolveClose) => server.close(() => resolveClose()));
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);
