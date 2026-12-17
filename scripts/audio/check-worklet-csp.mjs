#!/usr/bin/env node
/**
 * CSP-safe AudioWorklet spike check.
 *
 * Builds a temporary entry importing both worklet URLs with a real
 * production-mode Vite build into outputs/.audio-worklet-spike-* (never touching
 * dist/), serves the result through scripts/perf/origin.mjs when PHAROS_API_KEY
 * is configured (falling back to the exact public/_headers parser only when the
 * key is absent), and processes a +6 dBFS pulse and stereo impulse through an OfflineAudioContext in
 * the shared headless Chrome (connectShared + captureLock only; no browser launch).
 * Chromium runs here; Firefox/Safari verification runs in Phase 4.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "vite";

import { captureLock, connectShared } from "../harbour/shared-browser.mjs";
import { discoverPharosApiConfig } from "../pharosville/local-api-env.mjs";
import {
  parseCloudflareHeaders,
  validateCsp,
  validatePermissionsPolicy,
  validateStaticHeadersText,
} from "../pharosville/check-security-headers.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const headersPath = resolve(repoRoot, "public/_headers");
const workletDir = resolve(repoRoot, "src/harbour/audio/worklets");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* already gone */ } resolveExit(); }, 3000);
    child.once("exit", () => { clearTimeout(timer); resolveExit(); });
    try { child.kill("SIGTERM"); } catch { clearTimeout(timer); resolveExit(); }
  });
}

async function waitForServer(url, child, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`origin.mjs exited before serving the built spike (code ${child.exitCode ?? child.signalCode})`);
    }
    try {
      const response = await fetch(url);
      await response.body?.cancel();
      if (response.ok) return;
    } catch { /* not listening yet */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  throw new Error(`origin.mjs did not start serving ${url} within ${timeoutMs} ms`);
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

  const outputsRoot = join(repoRoot, "outputs");
  mkdirSync(outputsRoot, { recursive: true });
  const tempRoot = mkdtempSync(join(outputsRoot, ".audio-worklet-spike-"));
  const buildOutDir = join(tempRoot, "dist");
  const spikeEntry = join(tempRoot, "spike.js");

  let server = null;
  let originChild = null;
  let release = null;
  let context = null;
  let page = null;

  try {
    const importDir = relative(tempRoot, workletDir).split(sep).join("/");
    writeFileSync(
      spikeEntry,
      [
        `import { AUDIO_LIMITER_WORKLET_URL } from ${JSON.stringify(importDir + "/limiter-url")};`,
        `import { AUDIO_REVERB_WORKLET_URL } from ${JSON.stringify(importDir + "/reverb-url")};`,
        "globalThis.__AUDIO_REVERB_WORKLET_URL__ = AUDIO_REVERB_WORKLET_URL;",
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
    const checkAsset = (pattern, processor) => {
      const matches = assetNames.filter((name) => pattern.test(name));
      assert(matches.length === 1, `Expected one emitted worklet for ${processor}, found ${matches.join(", ") || "(none)"}`);
      const name = matches[0];
      const source = readFileSync(join(assetsDir, name), "utf8");
      for (const token of ["import.meta", "data:", "blob:"]) {
        assert(!source.includes(token), `${name} must not contain ${token}`);
      }
      assert(source.includes(processor) && source.includes("registerProcessor"), `${name} does not register ${processor}`);
      return `/assets/${name}`;
    };
    const expectedUrls = [
      checkAsset(/^audio-limiter\.worklet-[A-Za-z0-9_-]+\.js$/, "pharos-lookahead-limiter"),
      checkAsset(/^audio-reverb\.worklet-[A-Za-z0-9_-]+\.js$/, "pharos-fdn-reverb"),
    ];
    const mainAssetName = assetNames.find((name) => {
      if (!name.endsWith(".js")) return false;
      const source = readFileSync(join(assetsDir, name), "utf8");
      return expectedUrls.every((url) => ['"', "'", "`"].some((q) => source.includes(q + url + q)));
    });
    assert(mainAssetName, "Could not find an entry chunk embedding both same-origin worklet URL literals");
    const mainSource = readFileSync(join(assetsDir, mainAssetName), "utf8");
    assert(
      !/(?:data:|blob:)[^"'`\s]*audio-(?:limiter|reverb)\.worklet/.test(mainSource),
      "Emitted entry chunk contains a data:/blob: audio worklet URL",
    );
    const spikeEntryAsset = "spike-entry.js";
    assert(mainAssetName !== spikeEntryAsset, `Unexpected entry chunk name collision: ${mainAssetName}`);
    writeFileSync(join(assetsDir, spikeEntryAsset), mainSource);

    const html = [
      "<!doctype html>",
      '<html lang="en">',
      "<head><meta charset=\"utf-8\"><title>AudioWorklet CSP spike</title></head>",
      "<body>",
      '<script src="/probe.js"></script>',
      '<script type="module" src="/assets/spike-entry.js"></script>',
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
    writeFileSync(join(buildOutDir, "index.html"), html);
    writeFileSync(join(buildOutDir, "probe.js"), probeScript);
    writeFileSync(join(buildOutDir, "favicon.ico"), Buffer.alloc(0));

    const apiConfig = discoverPharosApiConfig(repoRoot);
    const useOriginServer = Boolean(apiConfig.apiKey && apiConfig.apiKey.trim());
    let origin;
    if (useOriginServer) {
      const port = await freePort();
      const originScript = resolve(repoRoot, "scripts/perf/origin.mjs");
      originChild = spawn(
        process.execPath,
        [originScript, "--dist", buildOutDir, "--port", String(port)],
        { cwd: repoRoot, stdio: "ignore", env: { ...process.env } },
      );
      origin = `http://127.0.0.1:${port}`;
      await waitForServer(`${origin}/`, originChild);
      console.log(`worklet CSP spike: server mode = scripts/perf/origin.mjs (PHAROS_API_KEY configured); serving ${buildOutDir}`);
    } else {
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
            if (assetName !== spikeEntryAsset && !assetNames.includes(assetName)) {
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
          console.error("worklet CSP spike server error:", error instanceof Error ? error.message : String(error));
          response.statusCode = 500;
          response.setHeader("Content-Type", "text/plain; charset=utf-8");
          response.end("internal server error");
        }
      });
      await new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(0, "127.0.0.1", resolveListen);
      });
      const address = server.address();
      assert(address && typeof address === "object", "Could not resolve local spike server port");
      origin = `http://127.0.0.1:${address.port}`;
      console.log(`worklet CSP spike: server mode = built-in public/_headers parser (PHAROS_API_KEY absent); serving ${buildOutDir}`);
    }

    for (const expectedWorkletUrl of expectedUrls) {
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
    }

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
      () => typeof globalThis.__AUDIO_LIMITER_WORKLET_URL__ === "string" && typeof globalThis.__AUDIO_REVERB_WORKLET_URL__ === "string",
      undefined,
      { timeout: 15_000 },
    );
    const servedUrls = await page.evaluate(() => [globalThis.__AUDIO_LIMITER_WORKLET_URL__, globalThis.__AUDIO_REVERB_WORKLET_URL__]);
    for (const [i, url] of servedUrls.entries()) {
      assert(/^\/assets\/[A-Za-z0-9._-]+\.js$/.test(url), `Unexpected worklet URL: ${url}`);
      assert(url === expectedUrls[i], `Served worklet URL ${url} does not match emitted asset ${expectedUrls[i]}`);
    }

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

    const hall = await page.evaluate(async () => {
      const sr = 48_000;
      const offline = new OfflineAudioContext(2, sr, sr);
      await offline.audioWorklet.addModule(globalThis.__AUDIO_REVERB_WORKLET_URL__);
      const reverb = new AudioWorkletNode(offline, "pharos-fdn-reverb", {
        outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit",
      });
      const source = offline.createBufferSource();
      const impulse = offline.createBuffer(2, 128, sr);
      impulse.getChannelData(0)[0] = impulse.getChannelData(1)[0] = 1;
      source.buffer = impulse;
      source.connect(reverb);
      reverb.connect(offline.destination);
      source.start(0);
      const rendered = await offline.startRendering();
      const l = rendered.getChannelData(0), r = rendered.getChannelData(1);
      let peak = 0, ll = 0, rr = 0, lr = 0;
      for (let i = 0; i < rendered.length; i++) {
        if (!Number.isFinite(l[i]) || !Number.isFinite(r[i])) throw new Error(`Non-finite reverb output at ${i}`);
        if (i <= sr * 0.05) continue;
        peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
        ll += l[i] * l[i];
        rr += r[i] * r[i];
        lr += l[i] * r[i];
      }
      return { peak, correlation: lr / Math.sqrt(ll * rr) };
    });
    assert(hall.peak > 0.001 && Math.abs(hall.correlation) < 0.85, `Unexpected stereo reverb tail: ${JSON.stringify(hall)}`);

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
      `AudioWorklet CSP spike passed: ${servedUrls[1]} tail peak ${hall.peak.toFixed(4)}, r=${hall.correlation.toFixed(4)} · ${servedUrls[0]} peak ${render.peakDb.toFixed(3)} dBFS (${render.peak.toFixed(6)}) from +6.02 dBFS pulse at ${render.sampleRate} Hz · Chromium shared capture browser (Firefox/Safari verification runs in Phase 4)`,
    );
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
    if (release) await release().catch(() => {});
    if (originChild) await stopChild(originChild);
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
