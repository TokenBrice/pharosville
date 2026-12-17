import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import sharp from "sharp";
import { observeLongTasks } from "./long-tasks.mjs";
import { acquireDirLock } from "./shared-browser.mjs";
import { installFittedPresetHelper, presetPlan } from "./shot.mjs";
import { auditVisualFile, auditVisualPixels, isAlarmScarletRgb, visualGuardVerdict } from "./check-visual-guards.mjs";
import { replaySnapshot, pinCaptureClock } from "../perf/snapshot-replay.mjs";
import { fitPresetToAspect, heroPoints } from "../../src/harbour/layout/framing.ts";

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

  // Explicit override or different view matches fitPresetToAspect(heart, aspect, heroPoints(layout))
  const hero = heroPoints(layout);
  const expectedHeart = fitPresetToAspect(layout.camera.presets.heart, 1.6, hero);
  const winAtlasUrl = makeWindow(1.6, "?view=atlas");
  runInNewContext(`(${installFittedPresetHelper.toString()})({ rawPreset: false })`, { window: winAtlasUrl, URLSearchParams, Object, Math, Error });
  const fittedHeart = winAtlasUrl.__harbourFittedPreset("heart");
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(fittedHeart.target[i] - expectedHeart.target[i]) < 1e-6, `target[${i}] mismatch: ${fittedHeart.target[i]} vs ${expectedHeart.target[i]}`);
  assert.ok(Math.abs(fittedHeart.distance - expectedHeart.distance) < 1e-6, `distance mismatch: ${fittedHeart.distance} vs ${expectedHeart.distance}`);

  // Portrait 600x720 matches fitPresetToAspect (including kakemono +6 deg pitch)
  const expectedPortrait = fitPresetToAspect(layout.camera.presets.heart, 600 / 720, hero);
  const winPortrait = makeWindow(600 / 720, "?view=atlas");
  runInNewContext(`(${installFittedPresetHelper.toString()})({ rawPreset: false })`, { window: winPortrait, URLSearchParams, Object, Math, Error });
  const portraitHeart = winPortrait.__harbourFittedPreset("heart", { apply: true });
  assert.equal(portraitHeart.pitchDeg, expectedPortrait.pitchDeg);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(portraitHeart.target[i] - expectedPortrait.target[i]) < 1e-6, `portrait target[${i}] mismatch`);
  assert.ok(Math.abs(portraitHeart.distance - expectedPortrait.distance) < 1e-6, `portrait distance mismatch`);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].snap, true);

  // Atlas preset fits all islands with pitch >= 64 deg
  const fittedAtlas = win16.__harbourFittedPreset("atlas");
  assert.ok(fittedAtlas.pitchDeg >= 64);
  assert.ok(fittedAtlas.distance > 1200);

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

    const scriptPath = new URL("./check-visual-guards.mjs", import.meta.url).pathname;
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
