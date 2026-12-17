#!/usr/bin/env node
/**
 * THE OFFLINE MIX GATE (E31). Renders the REAL ambience and music graphs (src/harbour/audio) with an
 * OfflineAudioContext inside a page of a dev server, driven only through the shared headless capture
 * browser (connectShared + captureLock: no browser is launched, no window opened, nothing reaches a speaker),
 * at the seeded scenes of scripts/audio/mix-scenes.ts. The extended meters (scripts/audio/loudness.mts)
 * run IN THE PAGE via meterScene(name), so no PCM buffers cross CDP unless --wav asks for listening copies.
 *
 *   node scripts/audio/mix-report.mjs --out outputs/audio/mix-report.json
 *     [--url http://localhost:5203]      use this dev server instead of spawning an ephemeral Vite below
 *     [--stage p1-ambience|p2-music|p3-full|p4-garden]   target stage (default p3-full)
 *     [--hybrid | --procedural-only]     preload all hybrid samples or use synthesis alone (default)
 *     [--label after] [--scenes calm,storm,...] [--mute needle,formant]   (a tuning diagnostic: bus, graph node or bed voice names)
 *     [--wav outputs/audio/wav]          also write each render as 32-bit float IEEE stereo WAV
 *     [--wav16]                          write 16-bit PCM WAV instead (with --wav)
 *     [--snapshot]                       verify the v3 layout snapshot and write its receipt
 *     [--audit]                          record extended run metadata in the report
 *     [--allow-native-limiter]           diagnostic only: do not abort when limiterMode !== "worklet"
 *     [--allow-native-air]               diagnostic only: do not abort when airMode !== "worklet"
 *
 * Without --url the script spawns an ephemeral Vite dev server on an available local port and tears it down
 * on exit. The page opens at 400×700, under the desktop gate: the world never mounts and no /api request is made.
 * Exit 0 when every target passes, 1 when one fails, 2 on a setup error.
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mixTargets, STAGE_REQUIRED_SCENES } from "./mix-targets.mts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const VALID_STAGES = new Set(Object.keys(STAGE_REQUIRED_SCENES));
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith("--")) continue;
  const n = process.argv[i + 1];
  if (n === undefined || n.startsWith("--")) args[a.slice(2)] = true; else { args[a.slice(2)] = n; i++; }
}
const useHybrid = args.hybrid === true;
if (useHybrid && args["procedural-only"] === true) {
  console.error("mix-report: --hybrid and --procedural-only are mutually exclusive");
  process.exit(2);
}
const hybridMode = useHybrid ? "hybrid" : "procedural";
const modeLabel = useHybrid ? "hybrid" : "proc";
const stage = String(args.stage ?? "p3-full");
if (!VALID_STAGES.has(stage)) { console.error(`mix-report: unknown --stage ${stage} (expected p1-ambience|p2-music|p3-full|p4-garden)`); process.exit(2); }
const explicitUrl = typeof args.url === "string" ? args.url.replace(/\/$/, "") : null;
const out = resolve(String(args.out ?? "outputs/audio/mix-report.json"));
const label = String(args.label ?? "");
/** a tuning diagnostic: ambience nodes to disconnect in every scene of this run (the report says so) */
const mute = typeof args.mute === "string" ? args.mute.split(",") : [];
const wav16 = args.wav16 === true || typeof args.wav16 === "string";
const wavArg = typeof args.wav === "string" ? args.wav : typeof args.wav16 === "string" ? args.wav16 : null;
const wavDir = wavArg ? resolve(wavArg) : null;
const wantSnapshot = args.snapshot === true;
const audit = args.audit === true;
/** a diagnostic escape hatch: renders must run the AudioWorklet limiter/reverb unless the operator asks otherwise */
const allowNativeLimiter = args["allow-native-limiter"] === true;
const allowNativeAir = args["allow-native-air"] === true;
const CHUNK = 1 << 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A 32-bit IEEE float stereo WAV (format tag 3), or 16-bit PCM when `bits === 16`. */
function wav([L, R], sr, bits = 32) {
  const n = L.length, bytes = bits === 16 ? 2 : 4, data = n * 2 * bytes;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0); b.writeUInt32LE(36 + data, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(bits === 16 ? 1 : 3, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * 2 * bytes, 28); b.writeUInt16LE(2 * bytes, 32); b.writeUInt16LE(bits, 34);
  b.write("data", 36); b.writeUInt32LE(data, 40);
  if (bits === 16) {
    const q = (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    for (let i = 0; i < n; i++) { b.writeInt16LE(q(L[i]), 44 + i * 4); b.writeInt16LE(q(R[i]), 46 + i * 4); }
  } else {
    for (let i = 0; i < n; i++) { b.writeFloatLE(L[i], 44 + i * 8); b.writeFloatLE(R[i], 48 + i * 8); }
  }
  return b;
}

const r1 = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const r3 = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);

async function checkout(base) {
  try { const r = await fetch(`${base}/__pharosville/checkout`); return r.ok ? await r.json() : null; } catch { return null; }
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

let viteChild = null;
async function stopVite() {
  const child = viteChild;
  viteChild = null;
  if (!child || child.exitCode !== null) return;
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* already gone */ } resolveExit(); }, 3000);
    child.once("exit", () => { clearTimeout(timer); resolveExit(); });
    try { child.kill("SIGTERM"); } catch { clearTimeout(timer); resolveExit(); }
  });
}

let closing = false;
async function startVite() {
  if (explicitUrl) {
    const identity = await checkout(explicitUrl);
    if (!identity) throw new Error(`mix-report: no dev server of this checkout at ${explicitUrl} (start one: npx vite --port 5203 --strictPort, or omit --url)`);
    const currentRoot = realpathSync(process.cwd());
    if (identity.root !== currentRoot) {
      throw new Error(`mix-report: checkout mismatch: ${explicitUrl} serves ${identity.root}, current checkout is ${currentRoot}`);
    }
    return { base: explicitUrl, identity, spawned: false };
  }
  const viteBin = resolve(ROOT, "node_modules/vite/bin/vite.js");
  let lastReason = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (closing) throw new Error("mix-report: aborted while starting Vite");
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [viteBin, "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: ROOT, stdio: "ignore", env: { ...process.env } });
    viteChild = child;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (closing) {
        await stopVite();
        throw new Error("mix-report: aborted while starting Vite");
      }
      if (child.exitCode !== null) { lastReason = `vite exited with ${child.exitCode} on port ${port}`; break; }
      const identity = await checkout(base);
      if (identity) return { base, identity, spawned: true };
      await sleep(150);
    }
    if (child.exitCode === null) lastReason = `timed out waiting for ephemeral vite on port ${port}`;
    await stopVite();
  }
  throw new Error(`mix-report: could not start an ephemeral Vite dev server (${lastReason})`);
}

let release = null;
let page = null;
let hard = null;
let finishPromise = null;
async function finish(exit) {
  if (closing && finishPromise) return finishPromise;
  closing = true;
  finishPromise = (async () => {
    if (hard) clearTimeout(hard);
    if (page) {
      const currentPage = page;
      page = null;
      await currentPage.close().catch(() => {});
    }
    if (release) {
      const currentRelease = release;
      release = null;
      await currentRelease().catch(() => {});
    }
    await stopVite().catch(() => {});
    process.exit(exit);
  })();
  return finishPromise;
}
const installSignal = (signal, exit) => {
  process.once(signal, () => {
    console.error(`mix-report: ${signal}, cleaning up`);
    void finish(exit);
  });
};
installSignal("SIGINT", 130);
installSignal("SIGTERM", 143);

let code = 2;
hard = setTimeout(() => { console.error("mix-report: hard timeout"); void finish(124); }, 15 * 60_000);
hard.unref?.();
try {
  const { captureLock, connectShared } = await import("../harbour/shared-browser.mjs");
  const serverInfo = await startVite();
  const { base, identity, spawned } = serverInfo;
  const startedAt = new Date();
  release = await captureLock("standard");
  const browser = await connectShared("standard");
  const context = browser.contexts()[0] ?? await browser.newContext();
  page = await context.newPage();

  const api = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/api/")) api.push(u.pathname); });
  await page.setViewportSize({ width: 400, height: 700 });
  await page.goto(`${base}/`, { waitUntil: "load", timeout: 60_000 });
  const names = await page.evaluate(async () => {
    window.__mix = await import("/scripts/audio/mix-scenes.ts");
    return Object.keys(window.__mix.SCENES);
  });
  await page.evaluate((m) => window.__mix.validateMuteTargets(m), mute);
  const explicitScenes = typeof args.scenes === "string" && args.scenes.trim().length > 0;
  // Preserve the original 26-scene run for earlier stages.
  const defaults = stage === "p4-garden" ? names : names.filter((name) => STAGE_REQUIRED_SCENES["p3-full"].includes(name));
  const want = explicitScenes ? args.scenes.split(",").map((s) => s.trim()).filter(Boolean) : defaults;

  let snapshotReceipt = null;
  if (wantSnapshot) {
    snapshotReceipt = await page.evaluate(async () => {
      const v3 = await import("/scripts/audio/v3-snapshots.mts");
      v3.verifyLayoutDigest();
      return v3.snapshotReceipt();
    });
    const diskLayout = JSON.parse(await readFile(resolve(ROOT, "src/harbour/data/layout.json"), "utf8"));
    const diskDigest = diskLayout?.archipelago?.digest ?? null;
    if (diskDigest && snapshotReceipt.digest !== diskDigest) {
      throw new Error(`v3 snapshot receipt digest ${snapshotReceipt.digest} does not match layout.json archipelago.digest ${diskDigest}`);
    }
    const receiptPath = resolve(dirname(out), "v3-snapshot-receipt.json");
    await mkdir(dirname(receiptPath), { recursive: true });
    await writeFile(receiptPath, `${JSON.stringify(snapshotReceipt, null, 2)}\n`);
    console.log(`snapshot ${snapshotReceipt.digest} → ${receiptPath}`);
  }

  console.log(`mix-report: ${stage} / ${modeLabel} / ${want.length} scenes`);
  const scenes = {};
  const rawScenes = {};
  let sampleRate = null;
  for (const name of want) {
    const t0 = Date.now();
    const info = await page.evaluate(([n, m, opts]) => window.__mix.render(n, m, opts), [name, mute, { hybrid: useHybrid }]);
    if (info.hybridMode !== hybridMode) {
      throw new Error(`mix-report: scene ${name} rendered with hybridMode=${info.hybridMode ?? "null"} (expected "${hybridMode}")`);
    }
    if (useHybrid && !name.startsWith("breath-")) {
      if (!(info.hybridBytes > 0) || !(info.hybridSamplesLoaded > 0)) {
        throw new Error(`mix-report: scene ${name} ran --hybrid with no loaded samples (bytes=${info.hybridBytes}, loaded=${info.hybridSamplesLoaded})`);
      }
      if ((name === "music-on" || name === "music-alone") && !info.hybridKotoSwapped) {
        throw new Error(`mix-report: scene ${name} ran --hybrid without swapping koto/silk`);
      }
    }
    if (info.limiterMode !== "worklet" && !allowNativeLimiter) {
      throw new Error(`mix-report: scene ${name} rendered with limiterMode=${info.limiterMode ?? "null"} (expected "worklet"; pass --allow-native-limiter only for diagnostics)`);
    }
    if (info.airMode !== "worklet" && !allowNativeAir) {
      throw new Error(`mix-report: scene ${name} rendered with airMode=${info.airMode ?? "null"} (expected "worklet"; pass --allow-native-air only for diagnostics)`);
    }
    const metrics = await page.evaluate((n) => window.__mix.meterScene(n), name);
    let pcm = null;
    if (wavDir) {
      pcm = [new Float32Array(metrics.length), new Float32Array(metrics.length)];
      for (let c = 0; c < 2; c++) {
        for (let s = 0; s < metrics.length; s += CHUNK) {
          const b64 = await page.evaluate(([n, k, a, m]) => window.__mix.chunk(n, k, a, m), [name, c, s, CHUNK]);
          const buf = Buffer.from(b64, "base64");
          pcm[c].set(new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)), s);
        }
      }
    }
    await page.evaluate((n) => window.__mix.free(n), name);
    if (wavDir && pcm) {
      await mkdir(wavDir, { recursive: true });
      await writeFile(resolve(wavDir, `${name}.wav`), wav(pcm, metrics.sr, wav16 ? 16 : 32));
    }
    const m = metrics.meter;
    sampleRate = metrics.sr;
    // Gating inputs stay fully raw/unrounded (mixTargets compares these); the report row below is the rounded
    // compact display copy. Never pre-round a boundary value before a gate sees it.
    const rawRow = {
      seconds: metrics.length / metrics.sr, integrated: m.integrated, laptop: m.laptop, momentaryMax: m.momentaryMax,
      shortTermMax: m.shortTermMax, shortTermMin: m.shortTermMin, lra: m.lra, samplePeak: m.samplePeak, truePeak: m.truePeak,
      breaths: info.breaths.length, strikes: info.strikes.length, phrases: info.phrases, notesCount: info.notesCount, ms: Date.now() - t0,
      octaveBands: m.octaveBands.map((b) => ({ hz: b.hz, power: b.power, db: b.db })),
      perceptual: m.perceptual,
      centroid: m.centroid, flatness: m.flatness, crest: m.crest,
      stereo: { sm: m.stereo.sm, corr: m.stereo.corr },
      chroma12: m.chroma12, chromaInScale: metrics.chromaInScale, sirenCount: m.sirenCount,
      ambienceSirenCount: metrics.ambienceSirenCount,
      energyAbove250: metrics.energyAbove250,
      firstOnsetSec: metrics.onsets.firstOnsetSec, arrivalCentroidHz: metrics.onsets.arrivalCentroidHz,
      onsets: { firstOnsetSec: metrics.onsets.firstOnsetSec, arrivalCentroidHz: metrics.onsets.arrivalCentroidHz },
      laptopLoss: metrics.laptopLoss, monoFoldLoss: metrics.monoFoldLoss,
      limiterMode: metrics.limiterMode ?? info.limiterMode ?? null,
      airMode: info.airMode ?? null,
      hybridMode: info.hybridMode,
      hybridBytes: info.hybridBytes ?? 0,
      hybridSamplesLoaded: info.hybridSamplesLoaded ?? 0,
      hybridKotoSwapped: Boolean(info.hybridKotoSwapped),
      hybridBedsStarted: info.hybridBedsStarted ?? 0,
      stems: Object.fromEntries(Object.entries(metrics.stems ?? {})),
      stemSnr: metrics.stemSnr
        ? { integratedDiff: metrics.stemSnr.integratedDiff, activeDiff: metrics.stemSnr.activeDiff, activeShare: metrics.stemSnr.activeShare }
        : null,
      pocketShare: metrics.pocketShare,
      fatigueShareDb: metrics.fatigueShareDb,
      oneThirdCount: info.oneThirdCount,
      lampNoteCount: info.lampNoteCount,
    };
    if (name === "storm-near") {
      rawRow.nearClaps = info.log.filter((e) => e.kind === "thunder" && e.ok).length;
    }
    if (info.horns.length && metrics.cue) {
      // the stale cue over the harbour it sounds over (S1): the floor from the end of the on-ramp, clear of every blast
      rawRow.horns = info.horns; rawRow.hornFloor = metrics.cue.floor; rawRow.hornLevels = metrics.cue.levels; rawRow.hornOverFloor = metrics.cue.over;
    }
    if (name.startsWith("breath-") && metrics.duty != null) rawRow.duty = metrics.duty;
    if (info.log.length) {
      const first = (k) => info.log.filter((e) => e.kind === k && e.ok).map((e) => e.at).sort((a, b) => a - b)[0] ?? NaN;
      const washes = info.log.filter((e) => e.kind === "shore" && e.ok).map((e) => e.at).sort((a, b) => a - b);
      rawRow.onramp = {
        firstLap: first("lap"), firstWash: first("shore"), firstGull: first("gull"),
        washes, bells: info.log.filter((e) => e.kind === "bell" && e.ok).map((e) => e.at),
        failedPlays: info.log.filter((e) => !e.ok).length,
        // momentary loudness (400 ms ending at t) through the first seconds
        momentary: Object.fromEntries([0.5, 1, 1.5, 2, 3, 5, 8].map((t) => [t, m.momentary[Math.round(t * 10) - 4]])),
      };
    }
    rawScenes[name] = rawRow;
    // Compact report copy: rounded numbers only for display/JSON readability, never fed back into mixTargets.
    const row = {
      ...rawRow,
      integrated: r1(rawRow.integrated), laptop: r1(rawRow.laptop), momentaryMax: r1(rawRow.momentaryMax),
      shortTermMax: r1(rawRow.shortTermMax), shortTermMin: r1(rawRow.shortTermMin), lra: r1(rawRow.lra),
      samplePeak: r1(rawRow.samplePeak), truePeak: r3(rawRow.truePeak),
      phrases: rawRow.phrases.map(r1),
      centroid: r1(rawRow.centroid), flatness: r3(rawRow.flatness), crest: r1(rawRow.crest),
      stereo: { sm: r1(rawRow.stereo.sm), corr: r3(rawRow.stereo.corr) },
      chroma12: rawRow.chroma12.map(r3), chromaInScale: r3(rawRow.chromaInScale),
      energyAbove250: r3(rawRow.energyAbove250),
      firstOnsetSec: r3(rawRow.firstOnsetSec), arrivalCentroidHz: r1(rawRow.arrivalCentroidHz),
      onsets: { firstOnsetSec: r3(rawRow.onsets.firstOnsetSec), arrivalCentroidHz: r1(rawRow.onsets.arrivalCentroidHz) },
      laptopLoss: r1(rawRow.laptopLoss), monoFoldLoss: r1(rawRow.monoFoldLoss),
      stems: Object.fromEntries(Object.entries(rawRow.stems).map(([stem, lufs]) => [stem, r1(lufs)])),
      stemSnr: rawRow.stemSnr
        ? { integratedDiff: r1(rawRow.stemSnr.integratedDiff), activeDiff: r1(rawRow.stemSnr.activeDiff), activeShare: r3(rawRow.stemSnr.activeShare) }
        : null,
    };
    if (rawRow.horns) {
      row.horns = rawRow.horns.map(r1);
      row.hornFloor = r1(rawRow.hornFloor);
      row.hornLevels = rawRow.hornLevels.map(r1);
      row.hornOverFloor = r1(rawRow.hornOverFloor);
    }
    if (rawRow.duty !== undefined) row.duty = r3(rawRow.duty);
    if (rawRow.onramp) {
      row.onramp = {
        ...rawRow.onramp,
        firstLap: r1(rawRow.onramp.firstLap), firstWash: r1(rawRow.onramp.firstWash), firstGull: r1(rawRow.onramp.firstGull),
        washes: rawRow.onramp.washes.map(r1), bells: rawRow.onramp.bells.map(r1),
        momentary: Object.fromEntries(Object.entries(rawRow.onramp.momentary).map(([t, v]) => [t, r1(v)])),
      };
    }
    scenes[name] = row;
    const stemText = Object.entries(row.stems).filter(([, v]) => v != null).map(([stem, v]) => `${stem.slice(0, 4)} ${v}`).join(" ");
    const sirenText = row.ambienceSirenCount !== row.sirenCount
      ? `siren ${row.sirenCount} ambiSiren ${row.ambienceSirenCount}`
      : `siren ${row.sirenCount}`;
    console.log(`${name.padEnd(12)} ${modeLabel} I ${String(row.integrated).padStart(6)}  laptop ${String(row.laptop).padStart(6)}  Mmax ${String(row.momentaryMax).padStart(6)}  LRA ${String(row.lra).padStart(4)}  TP ${String(r1(row.truePeak)).padStart(6)}  flat ${String(row.flatness).padStart(5)}  ${sirenText}  lim=${row.limiterMode ?? "none"} air=${row.airMode ?? "none"}  pocket ${r3(row.pocketShare)}  fat ${r1(row.fatigueShareDb)}  stems[${stemText}]  (${row.ms} ms)`);
    if (row.horns) console.log(`${"".padEnd(12)} foghorn at ${row.horns.join(", ")} s: ${row.hornLevels.join(" / ")} LUFS over a floor of ${row.hornFloor} → +${row.hornOverFloor} LU`);
  }
  const bank = await page.evaluate(() => window.__mix.bankTiming());

  const T = mixTargets(rawScenes, explicitScenes ? { stage, requiredScenes: want } : { stage });
  const report = {
    label, stage, hybridMode, mute, url: base, date: new Date().toISOString(), browser: browser.version(), checkout: identity, apiRequests: api,
    ephemeralServer: spawned, seed: await page.evaluate(() => window.__mix.SEED), sampleRate, scenes, bank, targets: T,
    pass: T.every((t) => t.pass !== false) && api.length === 0,
    ...(allowNativeLimiter ? { allowNativeLimiter: true } : {}),
    ...(wavDir ? { wavDir, wavBits: wav16 ? 16 : 32 } : {}),
    ...(snapshotReceipt ? { snapshot: { digest: snapshotReceipt.digest, canonicalDigest: snapshotReceipt.canonicalDigest, receipt: "v3-snapshot-receipt.json" } } : {}),
    ...(audit ? {
      audit: {
        startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), node: process.version,
        platform: process.platform, arch: process.arch, cwd: process.cwd(), argv: process.argv.slice(2),
        stage, stageTargetCount: T.length, sceneCount: want.length, wav: wavDir, wavBits: wavDir ? (wav16 ? 16 : 32) : null,
        snapshot: wantSnapshot, ephemeralServer: spawned, layoutDigest: snapshotReceipt?.digest ?? null,
      },
    } : {}),
  };
  console.log("");
  for (const t of T) console.log(`${t.pass === null ? "INFO" : t.pass ? "PASS" : "FAIL"}  ${t.id.padEnd(30)} ${String(t.value).padStart(7)}   (${t.goal})`);
  console.log(`\nbank (synthesis ms to first clip): ${JSON.stringify(bank)}`);
  if (api.length) console.log(`WARNING: the page made API requests: ${api.join(", ")}`);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 1));
  console.log(`\n${report.pass ? "ALL PASS" : "FAIL"} → ${out}`);
  code = report.pass ? 0 : 1;
} catch (e) {
  console.error(e);
  code = 2;
} finally {
  await finish(code);
}
