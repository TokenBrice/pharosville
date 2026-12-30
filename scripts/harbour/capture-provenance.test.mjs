import { registerHooks } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, symlink, mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { compareCaptures } from "../perf/compare.mjs";
import sharp from "sharp";
import { classifyGpu, compareProvenance, drainGovernor } from "./capture-provenance.mjs";

// contact-sheet imports a TypeScript ESM helper in a package with no default module type.
const typescript = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    return result.url.endsWith(".ts") ? { ...result, format: "module-typescript" } : result;
  },
});
const { captureMatrix, captureUrl, assertEffective, composeSheet } = await import("./contact-sheet.mjs");
typescript.deregister();

const receipt = () => ({ gpu: "ANGLE (NVIDIA GeForce RTX 5090, Vulkan)", browser: "Chrome/140", backend: "Vulkan", driver: null,
  buildHash: "build-a", fixtureHash: "fixture-a", viewport: { width: 1600, height: 1000 }, dpr: 1, effectiveState: { hour: 11, quality: "high" } });
test("software and unknown identities cannot be hardware evidence", () => {
  for (const id of [null, "", "none", "unknown", "WebGL 2.0", "ANGLE", "mystery GPU"]) assert.equal(classifyGpu(id), "unknown");
  for (const id of ["Google SwiftShader", "Mesa llvmpipe", "AMD software rasterizer", "Microsoft Basic Render Driver"]) assert.equal(classifyGpu(id), "software");
  for (const id of ["ANGLE (NVIDIA GeForce RTX 5090, Vulkan)", "AMD Radeon", "Apple M3", "Intel Iris Xe"]) assert.equal(classifyGpu(id), "hardware");
});
test("comparison requires provenance and matches hardware/browser/fixture/effective state, allowing identified builds to differ", () => {
  assert.equal(compareProvenance(null, receipt()).status, "UNVERIFIED");
  assert.equal(compareProvenance({ ...receipt(), gpu: "SwiftShader" }, receipt()).exitCode, 78);
  assert.equal(compareProvenance(receipt(), { ...receipt(), fixtureHash: null }).status, "UNVERIFIED");
  assert.equal(compareProvenance(receipt(), { ...receipt(), buildHash: "build-b" }).status, "VERIFIED");
  for (const key of ["browser", "backend", "driver", "fixtureHash", "viewport", "dpr", "effectiveState"]) {
    assert.equal(compareProvenance(receipt(), { ...receipt(), [key]: "different" }).status, "INCOMPATIBLE", key);
  }
});
test("provenance ignores receipt field order but compares nested viewport and effective state", () => {
  const before = { ...receipt(), device: { reducedMotion: false, input: "pointer" } };
  const after = Object.fromEntries(Object.entries(before).reverse());
  assert.equal(compareProvenance(before, after).status, "VERIFIED");
  const changed = {
    ...after,
    viewport: { ...before.viewport, width: 1599 },
    effectiveState: { ...before.effectiveState, hour: 12 },
  };
  assert.deepEqual(compareProvenance(before, changed).incompatible.sort(), ["effectiveState", "viewport"]);
  // nested fields in another order are the same reading; another motion preference or input kind is not
  const flipped = { ...before, viewport: { height: 1000, width: 1600 }, device: { input: "pointer", reducedMotion: false, platform: "other" } };
  assert.equal(compareProvenance(before, flipped).status, "VERIFIED");
  for (const device of [{ reducedMotion: true, input: "pointer" }, { reducedMotion: false, input: "touch" }, undefined]) {
    assert.deepEqual(compareProvenance(before, { ...before, device }).incompatible, ["device"]);
  }
});

test("curated matrix covers the named hours, analytical states and viewports", () => {
  const cases = captureMatrix();
  assert.equal(cases.length, 18);
  assert.equal(new Set(cases.map((c) => c.id)).size, 18);
  assert.deepEqual(cases.slice(0, 8).map((c) => c.query.t), [6.9, 9, 11, 16.4, 17.1, 17.6, 22, 3]);
  assert.ok(cases.some((c) => c.query.dews === "DANGER"));
  assert.deepEqual(cases.filter((c) => c.query.stale).map((c) => c.query.t), [11, 22]);
  assert.ok(cases.some((c) => c.query.psi === "none"));
  assert.ok(cases.some((c) => c.query.offpeg === "0.08"));
  assert.ok(cases.some((c) => c.risingFront));
  assert.ok(cases.some((c) => c.touch && c.width === 834 && c.height === 1112));
  assert.ok(cases.some((c) => c.width === 2560 && c.height === 1080));
  assert.equal(new URL(captureUrl("http://localhost:5173/?stale=1", cases[0])).searchParams.get("stale"), null);
  assert.throws(() => captureMatrix("unknown"));
  assert.throws(() => assertEffective(cases[0], { gpu: "none" }), { exitCode: 78 });
  assert.throws(() => assertEffective(cases[0], { gpu: receipt().gpu }), /effective DEV/);
});
test("missing provenance cannot PASS even identical pixels; verified receipts allow comparison and sheet composition", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "pv-provenance-test-"));
  try {
    for (const arm of ["before", "after"]) {
      await mkdir(resolve(dir, arm));
      await sharp({ create: { width: 20, height: 20, channels: 3, background: "black" } }).png().toFile(resolve(dir, arm, "still.png"));
    }
    const compare = (out) => compareCaptures({ before: resolve(dir, "before"), after: resolve(dir, "after"), out: resolve(dir, out), threshold: "3", ssim: "0.995", mae: "0.5", changed: "1" });
    const unverified = await compare("unverified");
    assert.equal(unverified.exitCode, 1);
    assert.equal(unverified.verification, "UNVERIFIED");
    assert.equal(unverified.screenPass, false);
    for (const arm of ["before", "after"]) await writeFile(resolve(dir, arm, "still.provenance.json"), JSON.stringify(receipt()));
    const verified = await compare("verified");
    assert.equal(verified.exitCode, 0);
    assert.equal(verified.screenPass, true);
    await composeSheet([{ id: "test<&>", label: "1600×1000", path: resolve(dir, "before/still.png") }], resolve(dir, "sheet.jpg"));
    assert.equal((await sharp(await readFile(resolve(dir, "sheet.jpg"))).metadata()).format, "jpeg");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a mismatched pair fails even alongside a GPU skip", async (t) => {
  const root = await mkdtemp(resolve(tmpdir(), "pv-mixed-comparison-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const before = resolve(root, "before"), after = resolve(root, "after"), out = resolve(root, "out");
  for (const dir of [before, after]) {
    await mkdir(dir);
    for (const name of ["mismatch", "skip"]) {
      const width = name === "mismatch" && dir === after ? 10 : 20;
      await sharp({ create: { width, height: 20, channels: 3, background: "black" } }).png().toFile(resolve(dir, name + ".png"));
      const provenance = name === "skip" ? { ...receipt(), gpu: "SwiftShader" } : receipt();
      await writeFile(resolve(dir, name + ".provenance.json"), JSON.stringify(provenance));
    }
  }
  const options = { before, after, out, threshold: 3, ssim: 1, mae: 0, changed: 0 };
  const summary = await compareCaptures(options);
  assert.equal(summary.pairs[0].error, "dimensions/channels differ");
  assert.equal(summary.pairs[1].provenance.exitCode, 78);
  assert.equal(summary.exitCode, 1);

  await sharp({ create: { width: 20, height: 20, channels: 3, background: "white" } }).png().toFile(resolve(after, "mismatch.png"));
  assert.equal((await compareCaptures({ ...options, assert: true })).exitCode, 1);
  await copyFile(resolve(before, "mismatch.png"), resolve(after, "mismatch.png"));
  assert.equal((await compareCaptures({ ...options, assert: true })).exitCode, 78);
});

test("drains the measured governor queries without counting newer submissions", async (t) => {
  const initial = { gpuPendingQueries: 2, gpuCompletedSamples: 20, gpuDisjointSamples: 3, disjointStart: 3, frame: 28 };
  const governor = { ...initial, frameId: 28 };
  const old = { window: globalThis.window, requestAnimationFrame: globalThis.requestAnimationFrame };
  t.after(() => {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  });
  globalThis.window = { __harbour: { governor } };
  globalThis.requestAnimationFrame = (cb) => {
    governor.frameId++;
    if (governor.frameId === 29) governor.gpuCompletedSamples++;
    else governor.gpuDisjointSamples++;
    cb();
  };
  assert.deepEqual(await drainGovernor({ ...initial, timeout: 0 }), { pendingQueries: 2, disjointSamples: 0 });
  assert.deepEqual(await drainGovernor({ ...initial, timeout: 500 }), { pendingQueries: 0, disjointSamples: 1 });
  assert.equal(governor.frameId, 30);
  assert.equal(governor.gpuPendingQueries, 2);
  governor.frameId = 1;
  await assert.rejects(drainGovernor(initial), /Governor replaced/);
});

test("no-world burst sidecars retain motion and input, excluding provenance requests from the capture", async (t) => {
  const root = await mkdtemp(resolve(tmpdir(), "pv-burst-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(resolve(root, "harbour"));
  await mkdir(resolve(root, "perf"));
  await copyFile(new URL("./shot.mjs", import.meta.url), resolve(root, "harbour/shot.mjs"));
  for (const file of ["capture-provenance.mjs", "long-tasks.mjs", "console-notices.mjs", "../perf/snapshot-replay.mjs"]) {
    await symlink(new URL(file, import.meta.url), resolve(root, "harbour", file));
  }
  // Run a copy of the CLI with no browser dependency. A second CDP request arrives
  // when the CLI looks up the checkout, after all three frames have been taken.
  await writeFile(resolve(root, "harbour/shared-browser.mjs"), `
    import { EventEmitter } from "node:events";
    import { writeFile } from "node:fs/promises";
    const cdp = Object.assign(new EventEmitter(), { send: async () => {} });
    function request(url) {
      cdp.emit("Network.requestWillBeSent", { requestId: url, request: { url }, timestamp: 1 });
      cdp.emit("Network.loadingFinished", { requestId: url, timestamp: 2, encodedDataLength: 42 });
    }
    const page = Object.assign(new EventEmitter(), {
      addInitScript() {}, setViewportSize() {}, bringToFront() {}, waitForTimeout() {}, emulateMedia() {},
      goto: request, close: async () => {}, screenshot: ({ path }) => writeFile(path, "frame"),
      evaluate(fn) {
        const code = String(fn);
        if (code.includes("getContext")) return { renderer: "NVIDIA", backend: "Vulkan" };
        if (code.includes("checkout")) {
          page.emit("console", { type: () => "error", text: () => "Failed to load resource: 404" });
          request("https://example.invalid/__pharosville/checkout");
          return { sourceHash: "build" };
        }
        if (code.includes("reducedMotion")) return { input: "pointer", reducedMotion: true };
        return {};
      },
    });
    export const captureLock = async () => async () => {};
    export const connectShared = () => ({
      version: () => "stub",
      contexts: () => [{ pages: () => [], newPage: () => page, newCDPSession: () => cdp }],
    });
  `);
  const shoot = (out) => promisify(execFile)(process.execPath, [
    "harbour/shot.mjs", "--no-world", "--url", "https://example.invalid/", "--log-requests", "--reduced-motion",
    "--burst", "2", "--out", out, "--json", "report.json",
  ], { cwd: root, timeout: 5000 });
  // an upper-case extension keeps every image apart from its sidecar; any other is refused before a capture
  await shoot("upper.PNG");
  for (const file of ["upper.PNG", "upper-00.png", "upper-01.png"]) assert.equal(await readFile(resolve(root, file), "utf8"), "frame");
  for (const stem of ["upper", "upper-00", "upper-01"]) JSON.parse(await readFile(resolve(root, stem + ".provenance.json"), "utf8"));
  await assert.rejects(shoot("frame"), (error) => error.code === 2 && /must end in \.png/.test(error.stderr));
  await shoot("view.v1.png");
  const read = async (file) => JSON.parse(await readFile(resolve(root, file), "utf8"));
  const report = await read("report.json");
  assert.deepEqual(report.requests.map((r) => r.url), ["https://example.invalid/"]);
  assert.equal(report.transferBytes, 42);
  assert.deepEqual(report.consoleErrors, []);
  for (const [i, stem] of ["view.v1", "view.v1-00", "view.v1-01"].entries()) {
    assert.equal(await readFile(resolve(root, stem + ".png"), "utf8"), "frame");
    const sidecar = await read(stem + ".provenance.json");
    assert.deepEqual(sidecar.device, { input: "pointer", reducedMotion: true });
    assert.equal(sidecar.frameIndex ?? 0, i);
    assert.equal(sidecar.buildHash, "build");
  }
});
