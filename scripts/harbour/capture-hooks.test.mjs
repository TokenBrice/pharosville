import fs, { copyFile, mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import sharp from "sharp";
import { observeLongTasks } from "./long-tasks.mjs";
import { acquireDirLock, captureLock } from "./shared-browser.mjs";
import { capturePaths, requireSnapshot } from "./capture-provenance.mjs";
import { installFittedPresetHelper, parseShotArgs, presetPlan } from "./shot.mjs";
import { replaySnapshot, pinCaptureClock } from "../perf/snapshot-replay.mjs";

// The repository has no package-wide module type. Load these TypeScript dependencies
// as ESM directly so Node does not try CommonJS first and warn on every test run.
const typescript = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    return result.url.endsWith(".ts") ? { ...result, format: "module-typescript" } : result;
  },
});
const { fitPresetToAspect, heroPoints } = await import("../../src/harbour/layout/framing.ts");
const { auditVisualFile, auditVisualPixels, isAlarmScarletRgb, visualGuardVerdict } = await import("./check-visual-guards.mjs");
typescript.deregister();

const execFileAsync = promisify(execFile);

test("Long Tasks observer installs buffered before navigation and bounds retained records", () => {
  let notify, options;
  class Observer {
    static supportedEntryTypes = ["longtask"];
    constructor(callback) { notify = callback; }
    observe(value) { options = value; }
  }
  const window = {};
  runInNewContext(`(${observeLongTasks.toString()})()`, { window, PerformanceObserver: Observer });
  assert.equal(options.type, "longtask"); assert.equal(options.buffered, true);
  const entry = { startTime: 1, duration: 51, attribution: [{ name: "self", containerType: "window" }] };
  notify({ getEntries: () => Array(4100).fill(entry) });
  assert.equal(window.__harbourLongTasks.entries.length, 4096);
  assert.equal(window.__harbourLongTasks.dropped, 4);
  assert.equal(window.__harbourLongTasks.entries[0].durationMs, 51);
});
test("unsupported Long Tasks remains explicitly unavailable", () => {
  const window = {};
  runInNewContext(`(${observeLongTasks.toString()})()`, { window });
  assert.equal(window.__harbourLongTasks.available, false);
});
test("snapshot replay preserves source body/status, rejects missing API rows and leaves other fetches alone", async () => {
  const window = { fetch: async () => "network" };
  runInNewContext(`(${replaySnapshot.toString()})(${JSON.stringify({ responses: { "/api/stablecoins": { status: 200, headers: { "content-encoding": "br", "content-length": "999", "x-source-age": "3600" }, body: '{"updatedAt":123}' } } })})`, { window, location: { href: "http://localhost:5173/", origin: "http://localhost:5173" }, URL, Headers, Response });
  const response = await window.fetch("/api/stablecoins");
  assert.equal(response.status, 200); assert.equal(await response.text(), '{"updatedAt":123}');
  assert.equal(response.headers.get("content-encoding"), null);
  assert.equal(response.headers.get("x-source-age"), "3600");
  await assert.rejects(window.fetch("/api/chains"), /snapshot missing/);
  assert.equal(await window.fetch("/asset.js"), "network");
});
test("capture clock anchors Date/RNG without replacing the performance clock or rAF", () => {
  const raf = () => 1, window = { requestAnimationFrame: raf };
  let elapsed = 0;
  const context = { window, Date, Math: Object.create(Math), performance: { now: () => elapsed } };
  runInNewContext(`(${pinCaptureClock.toString()})({epoch:123456,seed:42})`, context);
  assert.equal(window.Date.now(), 123456);
  assert.equal(+new window.Date(), 123456);
  assert.equal(+new window.Date(789), 789);
  elapsed = 1000;
  assert.equal(window.Date.now(), 124456);
  assert.equal(window.requestAnimationFrame, raf);
});

test("acquireDirLock serialises concurrent stale-lock recovery and recovers malformed stale locks", async () => {
  const root = await mkdtemp(join(tmpdir(), "pv-lock-test-"));
  try {
    // Seed a dead-PID lock directory and race 8 contenders against it concurrently.
    const lockDir = join(root, "race.lock");
    await mkdir(lockDir);
    await writeFile(join(lockDir, "pid"), "99999999:deadtoken");
    let active = 0, maxActive = 0, entered = 0;
    const isAlive = (pid) => pid === process.pid;
    await Promise.all(Array.from({ length: 8 }, async () => {
      const release = await acquireDirLock(root, "race", 5000, { isAlive, backoffMs: () => 5 + Math.random() * 10 });
      active++;
      maxActive = Math.max(maxActive, active);
      entered++;
      await new Promise((r) => setTimeout(r, 12));
      active--;
      await release();
    }));
    assert.equal(entered, 8);
    assert.equal(maxActive, 1);

    // Malformed PID in a non-empty lock dir older than staleMalformedMs is recovered cleanly.
    const badDir = join(root, "malformed.lock");
    await mkdir(badDir);
    await writeFile(join(badDir, "pid"), "not-a-pid");
    const past = new Date(Date.now() - 10_000);
    await utimes(badDir, past, past);
    const release = await acquireDirLock(root, "malformed", 2000, { isAlive, staleMalformedMs: 1000, backoffMs: 10 });
    await release();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a busy stale lock retries a failed rename and respects a contended reaper deadline", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pv-reaper-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "busy.lock");
  await mkdir(dir);
  await writeFile(join(dir, "pid"), "99999999:dead");
  const rename = fs.rename;
  let busy = true;
  const mock = t.mock.method(fs, "rename", async (from, to) => {
    if (from === dir && busy) {
      busy = false;
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  const options = { backoffMs: 1, isAlive: () => false };
  try {
    const release = await acquireDirLock(root, "busy", 1000, options);
    assert.equal(busy, false);
    await release();
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  await mkdir(dir);
  await writeFile(join(dir, "pid"), "99999999:dead");
  await mkdir(join(root, ".busy.lock.reap"));
  await assert.rejects(acquireDirLock(root, "busy", 10, options), /timed out/);
});

test("lock ownership protects live PID tokens and rejects nonpositive or empty PIDs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pv-owner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "owner.lock");
  await mkdir(dir);
  for (const token of ["123", "123:abcdef"]) {
    await writeFile(join(dir, "pid"), token);
    await assert.rejects(acquireDirLock(root, "owner", 0, { isAlive: (pid) => pid === 123 }), /timed out/);
  }
  for (const token of ["0", "-123", ":abcdef"]) {
    await writeFile(join(dir, "pid"), token);
    const release = await acquireDirLock(root, "owner", 1000, { staleMalformedMs: 0, isAlive: () => true, backoffMs: 1 });
    await release();
    await mkdir(dir);
  }
});

test("a stale lock that cannot be moved times out instead of spinning", { timeout: 5000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pv-ebusy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "stuck.lock");
  await mkdir(dir);
  await writeFile(join(dir, "pid"), "99999999:dead");
  const rename = fs.rename;
  let attempts = 0;
  const mock = t.mock.method(fs, "rename", async (from, to) => {
    if (from !== dir) return rename(from, to);
    attempts++;
    throw Object.assign(new Error("busy"), { code: "EBUSY" });
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(acquireDirLock(root, "stuck", 60, { backoffMs: 20, isAlive: () => false }), (error) => {
      assert.equal(error.code, "LOCK_TIMEOUT");
      assert.equal(error.cause.code, "EBUSY");
      return true;
    });
    assert.ok(attempts >= 1 && attempts <= 5, `${attempts} attempts`);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(await readdir(root), ["stuck.lock"]);
});

test("a lock PID is a whole number, and debris of killed contenders is swept", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pv-debris-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "x.lock"));
  await writeFile(join(root, "x.lock/pid"), "1234foo"); // not PID 1234
  const past = new Date(Date.now() - 10 * 60_000);
  for (const name of [".x.lock.tmp.1.a", ".x.lock.trash.1.a", ".x.lock.tmp.2.fresh", ".y.lock.tmp.1.a"]) {
    await mkdir(join(root, name));
    if (!name.endsWith("fresh")) await utimes(join(root, name), past, past);
  }
  const release = await acquireDirLock(root, "x", 1000, { staleMalformedMs: 0, isAlive: () => true, backoffMs: 1 });
  await release();
  assert.deepEqual((await readdir(root)).sort(), [".x.lock.tmp.2.fresh", ".y.lock.tmp.1.a"]);
});

test("captureLock waits only for a busy slot, in a private directory", { timeout: 5000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "pv-capture-lock-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "root");
  await mkdir(root, { mode: 0o755 });
  const release = await captureLock("standard", { root });
  assert.equal((await stat(root)).mode & 0o777, 0o700);
  await assert.rejects(captureLock("standard", { root, timeoutMs: 0 }), { code: "LOCK_TIMEOUT" });
  await release();
  // a root that can never hold a lock fails at once, not after fifteen minutes
  await writeFile(join(base, "file"), "");
  await assert.rejects(captureLock("standard", { root: join(base, "file/root") }), { code: "ENOTDIR" });
});

test("a missing Chrome is a clean skip that releases its locks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pv-no-chrome-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "harbour"));
  await mkdir(join(root, "node_modules/playwright"), { recursive: true });
  await writeFile(join(root, "node_modules/playwright/package.json"), '{"type":"module","exports":"./index.js"}');
  await writeFile(join(root, "node_modules/playwright/index.js"), 'export const chromium = { connectOverCDP: async () => { throw new Error("none"); } };');
  await symlink(fileURLToPath(new URL("../perf", import.meta.url)), join(root, "perf"));
  const locks = join(root, "locks");
  const source = await readFile(new URL("./shared-browser.mjs", import.meta.url), "utf8");
  const patched = source.replace('"/var/tmp/harbour-capture"', JSON.stringify(locks));
  assert.notEqual(patched, source);
  await writeFile(join(root, "harbour/shared-browser.mjs"), patched);
  await writeFile(join(root, "harbour/chrome-path.mjs"), `export const CHROME_PATH = ${JSON.stringify(join(root, "absent/chrome"))};`);
  for (const file of ["shader-matrix.mjs", "shader-matrix-core.mts", "capture-provenance.mjs", "shot.mjs", "long-tasks.mjs", "console-notices.mjs"]) {
    const url = new URL(`./${file}`, import.meta.url);
    if (["shader-matrix.mjs", "shot.mjs"].includes(file)) await copyFile(url, join(root, "harbour", file));
    else await symlink(fileURLToPath(url), join(root, "harbour", file));
  }
  for (const args of [["shader-matrix.mjs"], ["shot.mjs", "--out", "x.png"]]) {
    const failure = await execFileAsync(process.execPath, [join(root, "harbour", args[0]), ...args.slice(1)], { cwd: root, timeout: 10_000 }).catch((e) => e);
    assert.equal(failure.code, 78, `${args[0]}: ${failure.stderr}`);
    assert.match(failure.stderr, /SKIP: .*operator Chrome could not start.*ENOENT/);
    assert.deepEqual(await readdir(locks), [], args[0]);
  }
});

test("snapshot replay serves null-body statuses and scenario steps, which the capture tools accept", async () => {
  const responses = Object.fromEntries([204, 304].map((status) => [`/api/${status}`, { status, body: "" }]));
  for (const snapshot of [{ epoch: 1, responses }, { epoch: 1, steps: [{ atMs: 0, responses }] }]) {
    assert.equal(requireSnapshot(snapshot), snapshot);
    const window = { fetch: async () => "network" };
    runInNewContext(`(${replaySnapshot.toString()})(${JSON.stringify(snapshot)})`, { window, location: { href: "http://localhost/", origin: "http://localhost" }, URL, Headers, Response, performance });
    for (const status of [204, 304]) assert.equal((await window.fetch(`/api/${status}`)).status, status);
  }
  for (const bad of [null, {}, { epoch: 1 }, { epoch: 1, responses: [] }, { epoch: 1, steps: [] }, { epoch: 1, steps: [{ atMs: 0 }] }]) {
    assert.throws(() => requireSnapshot(bad), /requires responses/);
  }
  assert.throws(() => requireSnapshot({ responses }), /requires epoch/);
  assert.throws(() => requireSnapshot({ responses, epoch: null }), /requires epoch/);
  requireSnapshot({ responses }, "5");
});

test("shot flags are strict and capture names never collide", () => {
  const parse = (...args) => ({ ...parseShotArgs(args) });
  assert.deepEqual(parse("--url=http://x/", "--burst", "2", "--cold"), { url: "http://x/", burst: "2", cold: true });
  assert.deepEqual(parse("--warm-seed", "--cold"), { "warm-seed": "1800", cold: true });
  assert.deepEqual(parse("--warm-seed", "50"), { "warm-seed": "50" });
  for (const args of [["--reducd-motion"], ["stray"], ["--width"], ["--width", "wide"], ["--width", "0"], ["--burst", "1.5"], ["--wait="],
    ["--seconds=-1"], ["--screen", "390"], ["--no-world", "--warm-seed", "5"]]) assert.throws(() => parse(...args), Error, args.join(" "));
  for (const out of ["/o/frame.png", "/o/frame.PNG", "/o/a.png.png"]) {
    const paths = capturePaths(out);
    const names = [0, 1, 2].flatMap((i) => [paths.image(i), paths.sidecar(i)]);
    assert.equal(new Set(names).size, 6);
    assert.equal(names[0], out);
    assert.ok(names.every((name, i) => (i % 2 ? /\.provenance\.json$/ : /\.png$/i).test(name)));
  }
  assert.throws(() => capturePaths("/o/frame"), /must end in \.png/);
});

test("installFittedPresetHelper matches fitted home() semantics by default and honours --raw-preset / overrides", async () => {
  const layout = JSON.parse(await readFile(new URL("../../src/harbour/data/layout.json", import.meta.url), "utf8"));
  const applied = [];
  const homePose = { target: [-64.07, 16, -56], distance: 420.42, fovDeg: 37, pitchDeg: 15, yawDeg: 0 };
  const makeWindow = (aspect, search = "") => {
    const services = new Map([
      ["layout", layout],
      ["home-view", () => homePose],
    ]);
    const window = {
      location: { search },
      innerWidth: Math.round(1000 * aspect),
      innerHeight: 1000,
      __harbour: {
        ctx: {
          camera: { aspect },
          services,
          rig: { applyPreset: (p, snap) => applied.push({ p, snap }) },
        },
      },
    };
    return window;
  };

  // Default fitted mode delegates plain home/heart on landing to home-view()
  const win16 = makeWindow(1.6, "?view=heart");
  runInNewContext(`(${installFittedPresetHelper.toString()})({ rawPreset: false })`, { window: win16, URLSearchParams, Object, Math, Error });
  assert.deepEqual(win16.__harbourFittedPreset("home"), homePose);
  assert.deepEqual(win16.__harbourFittedPreset("heart"), homePose);

  // Remove the landing service to exercise the standalone fitting code for every pose.
  const hero = heroPoints(layout);
  const presets = Object.entries(layout.camera.presets);
  assert.equal(presets.length, 5);
  for (const aspect of [0.6, 600 / 720, 0.999, 1, 1.4, 1.6, 16 / 9, 21 / 9]) {
    const win = makeWindow(aspect);
    win.__harbour.ctx.services.delete("home-view");
    runInNewContext(`(${installFittedPresetHelper.toString()})()`, { window: win, URLSearchParams });
    for (const [name, pose] of presets) {
      const expected = fitPresetToAspect(pose, aspect, hero);
      const actual = win.__harbourFittedPreset(name, { apply: true });
      for (const key of ["distance", "fovDeg", "pitchDeg", "yawDeg"]) {
        assert.ok(Math.abs(actual[key] - expected[key]) < 1e-6, `${name} ${aspect} ${key}`);
      }
      for (const [i, value] of expected.target.entries()) {
        assert.ok(Math.abs(actual.target[i] - value) < 1e-6, `${name} ${aspect} target[${i}]`);
      }
      assert.equal(applied.at(-1).p, actual);
      assert.equal(applied.at(-1).snap, true);
    }
  }
  assert.equal(applied.length, 40);

  // --raw-preset opts out of fitting and returns the authored preset verbatim
  const winRaw = makeWindow(1.6, "?view=heart");
  runInNewContext(`(${installFittedPresetHelper.toString()})({ rawPreset: true })`, { window: winRaw, URLSearchParams, Object, Math, Error });
  const rawHeart = winRaw.__harbourFittedPreset("heart");
  assert.deepEqual(Array.from(rawHeart.target), layout.camera.presets.heart.target);
  assert.equal(rawHeart.distance, layout.camera.presets.heart.distance);

  // Per-call { raw: true } also opts out even when default is fitted
  const rawOverride = win16.__harbourFittedPreset("heart", { raw: true, yawDeg: -5 });
  assert.deepEqual(Array.from(rawOverride.target), layout.camera.presets.heart.target);
  assert.equal(rawOverride.yawDeg, -5);
});

test("check-visual-guards audits One Scarlet pixels, 32px ma quiet tiles, HF energy and --fail-scarlet CLI exit", async () => {
  // Exact parity with ALARM_SCARLET_BAND
  assert.equal(isAlarmScarletRgb(0xc9, 0x33, 0x28), true);  // canonical One Scarlet
  assert.equal(isAlarmScarletRgb(0xe0, 0x70, 0x5e), true);  // night --down
  assert.equal(isAlarmScarletRgb(0xc4, 0x82, 0x72), false); // old desaturated night --down (S=41%)
  assert.equal(isAlarmScarletRgb(0x8c, 0x4a, 0x36), false); // bengara ochre
  assert.equal(isAlarmScarletRgb(0x0c, 0x46, 0x63), false); // Prussian sea

  // 64x32 image = 2 tiles of 32x32: left tile flat sea (quiet), right tile high-contrast checkerboard (busy)
  const w = 64, h = 32;
  const buf = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      if (x < 32) {
        buf[o] = 0x0c; buf[o + 1] = 0x46; buf[o + 2] = 0x63;
      } else {
        const v = (x + y) % 2 === 0 ? 220 : 40;
        buf[o] = v; buf[o + 1] = v; buf[o + 2] = v;
      }
    }
  }
  const clean = auditVisualPixels(buf, w, h);
  assert.equal(clean.scarletPixels, 0);
  assert.equal(clean.scarletPct, 0);
  assert.equal(clean.totalTiles, 2);
  assert.equal(clean.quietTiles, 1);
  assert.equal(clean.quietTilePct, 0.5);
  assert.ok(clean.meanHfEnergy > 1000);

  // Inject 2 One Scarlet pixels (2 / 2048 = 0.000976 > 0.0001) and verify file + CLI --fail-scarlet
  buf[0] = 0xc9; buf[1] = 0x33; buf[2] = 0x28;
  buf[3] = 0xe0; buf[4] = 0x70; buf[5] = 0x5e;
  const root = await mkdtemp(join(tmpdir(), "pv-visual-guard-"));
  try {
    const pngPath = join(root, "frame.png");
    await sharp(buf, { raw: { width: w, height: h, channels: 3 } }).png().toFile(pngPath);
    const audited = await auditVisualFile(pngPath);
    assert.equal(audited.scarletPixels, 2);
    assert.ok(Math.abs(audited.scarletPct - 2 / (w * h)) < 1e-12);
    assert.equal(audited.quietTilePct, 0.5);

    const scriptPath = fileURLToPath(new URL("./check-visual-guards.mjs", import.meta.url));
    const { stdout: helpOut } = await execFileAsync(process.execPath, [scriptPath, "--help"]);
    assert.match(helpOut, /--fail-scarlet/);

    // Without --fail-scarlet, exits 0 and emits JSON, but still reports the overrun as passed: false
    const { stdout: okOut } = await execFileAsync(process.execPath, [scriptPath, "--json", pngPath]);
    const parsed = JSON.parse(okOut);
    assert.equal(parsed.scarletPixels, 2);
    assert.equal(parsed.passed, false);
    assert.equal(parsed.scarletPassed, false);
    assert.equal(parsed.failScarlet, false);
    assert.match(parsed.scarletScope, /unmasked.*upper bound/);

    // --mask: black over the two sanctioned scarlet pixels audits the rest of the frame only
    const mask = Buffer.alloc(w * h, 255);
    mask[0] = 0; mask[1] = 0;
    const maskPath = join(root, "mask.png");
    await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).png().toFile(maskPath);
    const masked = await auditVisualFile(pngPath, { maskPath });
    assert.equal(masked.scarletPixels, 0);
    assert.equal(masked.auditedPixels, w * h - 2);
    assert.equal(masked.scarletScope, "masked");
    const { stdout: maskOut } = await execFileAsync(process.execPath, [scriptPath, "--json", "--fail-scarlet", "--mask", maskPath, pngPath]);
    assert.equal(JSON.parse(maskOut).passed, true);
    const tiny = join(root, "tiny.png");
    await sharp(Buffer.alloc(4, 255), { raw: { width: 2, height: 2, channels: 1 } }).png().toFile(tiny);
    await assert.rejects(auditVisualFile(pngPath, { maskPath: tiny }), /Mask is 2x2, image is 64x32/);
    assert.deepEqual(visualGuardVerdict([{ scarletPct: 0.5, quietTilePct: 1 }], { maxScarlet: 0.0001 }), { passed: false, scarletPassed: false, quietPassed: true, exitCode: 0 });
    assert.equal(visualGuardVerdict([{ scarletPct: 0.5, quietTilePct: 1 }], { maxScarlet: 0.0001, failScarlet: true }).exitCode, 1);
    assert.equal(visualGuardVerdict([{ scarletPct: 0, quietTilePct: 0.1 }], { maxScarlet: 0.0001, minQuiet: 0.33 }).exitCode, 1);

    // A mask that selects nothing audits nothing, and must not pass
    const none = join(root, "none.png");
    await sharp(Buffer.alloc(w * h), { raw: { width: w, height: h, channels: 1 } }).png().toFile(none);
    await assert.rejects(execFileAsync(process.execPath, [scriptPath, "--mask", none, pngPath]), (error) => error.code === 1 && /selects no pixels/.test(error.stderr));
    // --min-quiet: half the tiles are quiet
    const { stdout: quietOut } = await execFileAsync(process.execPath, [scriptPath, "--min-quiet", "0.5", pngPath]);
    assert.equal(JSON.parse(quietOut).quietPassed, true);
    await assert.rejects(execFileAsync(process.execPath, [scriptPath, "--min-quiet", "0.6", pngPath]), (error) => error.code === 1 && JSON.parse(error.stdout).quietPassed === false);
    await assert.rejects(execFileAsync(process.execPath, [scriptPath, "--min-quiet", "much", pngPath]), /Invalid --min-quiet/);

    // With --fail-scarlet --max-scarlet 0.0001, exits non-zero with passed: false
    let failedCode = 0;
    let failStdout = "";
    try {
      await execFileAsync(process.execPath, [scriptPath, "--json", "--fail-scarlet", "--max-scarlet", "0.0001", pngPath]);
    } catch (err) {
      failedCode = err.code ?? 1;
      failStdout = err.stdout ?? "";
    }
    assert.notEqual(failedCode, 0);
    assert.equal(JSON.parse(failStdout).passed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("shot presetPlan applies a preset for --preset, --fitted or --raw-preset and rejects --fitted with --raw-preset", () => {
  assert.deepEqual(presetPlan({}), { apply: false, preset: "home", raw: false });
  assert.deepEqual(presetPlan({ fitted: true }), { apply: true, preset: "home", raw: false });
  assert.deepEqual(presetPlan({ fitted: true, preset: "atlas" }), { apply: true, preset: "atlas", raw: false });
  assert.deepEqual(presetPlan({ preset: "heart" }), { apply: true, preset: "heart", raw: false });
  assert.deepEqual(presetPlan({ "raw-preset": true }), { apply: true, preset: "home", raw: true });
  assert.throws(() => presetPlan({ fitted: true, "raw-preset": true }), /--fitted and --raw-preset conflict/);
});
