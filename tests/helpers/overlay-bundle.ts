import { createHash, randomUUID } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { build, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { staticDataProjections } from "../../scripts/vite/static-data-plugin";

/** Include the projection inputs read outside Vite's module graph and the build recipe itself. */
export function overlayHashInputs() {
  const inputs = globSync(["src/**/*", "shared/**/*", "tests/harness/**/*", "scripts/vite/**/*",
    "data/**/*.json", "public/logos/lossless.json", "tests/helpers/overlay-bundle.ts",
    "tsconfig.json", "package.json", "package-lock.json"], { withFileTypes: true });
  return inputs.filter((entry) => entry.isFile()).map((entry) => resolve(entry.parentPath, entry.name)).sort();
}

async function sweepOldBundles() {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const entry of globSync("pv-overlay-bundle-*.json", { cwd: tmpdir(), withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = resolve(entry.parentPath, entry.name);
    try {
      if ((await stat(path)).mtimeMs < cutoff) await rm(path);
    } catch (error) {
      // Concurrent builders may have removed this entry already.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

/** Share the IIFE across Playwright workers, including concurrent first reads. */
export async function overlayBundle() {
  const hash = createHash("sha256").update(process.cwd()).update(process.version);
  for (const file of overlayHashInputs()) {
    hash.update(file).update("\0").update(readFileSync(file)).update("\0");
  }
  const key = `pv-overlay-bundle-${hash.digest("hex")}`;
  const path = resolve(tmpdir(), key + ".json"), temp = path + "." + randomUUID();
  // Reuse the capture tools' atomic, stale-owner-aware lock. No browser connection is made.
  // @ts-expect-error The Node lock helper ships without TypeScript declarations.
  const { acquireDirLock } = await import("../../scripts/harbour/shared-browser.mjs");
  const release = await acquireDirLock(tmpdir(), key, 60_000, { backoffMs: 50 });
  try {
    try {
      const cached: Awaited<ReturnType<typeof buildBundle>> = JSON.parse(await readFile(path, "utf8"));
      if (cached?.script && cached.css && cached.html) return cached;
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const bundle = await buildBundle();
    await writeFile(temp, JSON.stringify(bundle), { mode: 0o600, flag: "wx" });
    await rename(temp, path);
    await sweepOldBundles();
    return bundle;
  } finally {
    await release();
    await rm(temp, { force: true });
  }
}

export async function buildBundle(plugins: Plugin[] = []) {
  const result = await build({
    configFile: false, logLevel: "error", plugins: [staticDataProjections(), react(), ...plugins],
    // library mode leaves process.env in the IIFE; the browser has no process (React reads NODE_ENV)
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    resolve: { alias: { "@": resolve("src"), "@shared": resolve("shared") } },
    build: { write: false, minify: false, lib: { entry: resolve("tests/harness/entry.tsx"), name: "OverlayHarness", formats: ["iife"] } },
  });
  const output = (Array.isArray(result) ? result[0]! : result) as { output: Array<{ type: string; code?: string; source?: string | Uint8Array; fileName: string }> };
  return {
    script: output.output.find((file) => file.type === "chunk")!.code!,
    css: String(output.output.find((file) => file.fileName.endsWith(".css"))!.source),
    html: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Overlay contract</title><link rel="stylesheet" href="/arrival-shell.css"><link rel="stylesheet" href="/__qa__/overlay.css"></head><body><main><h1 class="sr-only">Overlay contract</h1><div id="overlay"></div></main><script src="/__qa__/overlay.js"></script></body></html>',
  };
}
