#!/usr/bin/env node
/**
 * Real-GPU capture for the Harbour reboot.
 *
 * Uses the one persistent headless real-GPU Chrome per profile and the shared capture lock.
 * Refuses software frames; no window is opened on the operator's desktop.
 *
 * Usage:
 *   node scripts/harbour/shot.mjs --url http://localhost:5190/harbour.html --out agents/.../x.png
 *     [--width 1600 --height 1000] [--dpr 1] [--wait 4000] [--seconds 5]
 *     [--webgpu]            enable WebGPU (default operator Chrome on Linux exposes NO adapter)
 *     [--eval "js"]         run in page after load, before measuring (e.g. set time of day); a JSON-able
 *                           return value (a Promise is awaited) is reported as `evalResult`
 *     [--burst N --interval ms]   extra frames <out>-NN.png
 *     [--json out.json]     write the report as JSON
 *     [--paced]             use display pacing, including when --uncapped is also supplied
 *     [--snapshot FILE]     replay/hash a golden API snapshot and anchor Date/RNG (live API latency is unavailable)
 *     [--uncapped]          remove vsync/rAF caps; pacing still includes submission/back-pressure and is NOT GPU time
 *     [--mobile]            emulate a mobile browser (CDP Emulation mobile flag: viewport meta, overlay scrollbars)
 *     [--touch]             emulate a touch screen (CDP Emulation.setTouchEmulationEnabled: touch events,
 *                           maxTouchPoints, (pointer: coarse)/(hover: none)); --eval code may then drive raw CDP
 *                           input through `await window.__cdp(method, params)`, e.g.
 *                           __cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
 *     [--screen WxH]        the emulated physical screen (window.screen), e.g. 832x750 under an 832x680 viewport
 *     [--log-requests]      record every request from navigation on; the report gains `requests`
 *                           ({ url, type, status, bytes }), `apiRequests` (same-origin /api/* URLs) and
 *                           `transferBytes`. Use it for the desktop gate: a blocked viewport must show 0 apiRequests.
 *     [--no-world]          a page below the desktop gate (the welcome): no engine is awaited; after load + --wait
 *                           the frame (and any --burst) is captured with --eval/--frame-eval, and the report carries
 *                           the requests, console errors and the browser's GPU, read from a throwaway probe canvas
 *                           (a software rasteriser is still refused). No frame timing.
 *   Load / perf measurement (all via CDP on the capture tab; additive, off by default):
 *     [--throttle <name>]   network emulation (Network.emulateNetworkConditions) from navigation on:
 *                             3g      1.6 Mbps down / 0.75 Mbps up, 400 ms RTT
 *                             fast4g  9 Mbps down / 1.5 Mbps up, 40 ms RTT
 *                             cable   20 Mbps down / 5 Mbps up, 20 ms RTT
 *     [--cpu-throttle <r>]  CPU slowdown factor (Emulation.setCPUThrottlingRate), e.g. 4
 *     [--cold]              before navigating: Network.clearBrowserCache (the WHOLE shared profile's HTTP cache)
 *                           + Storage.clearDataForOrigin(all) for the target origin, so the visit is a first visit
 *     [--igpu]              use the 'igpu' capture profile (headless ANGLE on GL/EGL: the AMD Raphael iGPU, a
 *                           laptop-class proxy); refuses unless the GPU string is AMD/Radeon. Combine with --uncapped.
 *   With any of these (or always), the report carries `load`: `engineStartNavMs` (navigation start -> `pv:engine-start`),
 *   `firstFrameNavMs` (navigation start -> first live world frame, as seen by a rAF poll), the engine's own
 *   `firstFrameMs` (engine construction -> first frame),
 *   the Navigation Timing marks (ttfb, domContentLoaded, load), and `wireBytes` / `wireBytesAtFirstFrame`
 *   (CDP encodedDataLength summed over the page target: on-the-wire bytes incl. headers; cache hits count ~0).
 *     [--reduced-motion]  install the reduced-motion preference before navigation
 *     [--human]             do not report automation (navigator.webdriver stays false): the arrival drift-in and
 *                           intro card play as for a visitor. By default captures report it, so they skip both.
 *     [--init-script "js"] page.addInitScript before navigation (observers for --eval to read back)
 *     [--init-script-file path] read a large init script from disk (e.g. embedded immutable API snapshot)
 *     [--profile f.cpuprofile] V8 CPU profile (Profiler domain) of the main thread, navigation -> first frame + --wait;
 *                           [--profile-us N] sampling interval (default 200 us)
 *     [--steady-profile f.cpuprofile] V8 CPU profile over the --seconds frame-timing window only (steady state)
 *     [--heap-sample f.json] V8 sampling heap profile (HeapProfiler, incl. objects minor/major GC collected) over
 *                           the same window: who allocates per frame
 *     [--trace f.json]      Chrome trace (Tracing domain: devtools.timeline, gpu, v8, blink) over the same window
 *     [--waterfall]         per-request CDP timeline (`waterfall`: start/resp/end ms from the document request,
 *                           initial priority, wire bytes, cache-control, content-encoding, cached, protocol)
 *     [--ready-timeout s]   how long to wait for the first frame (default 60; use more under throttling)
 *     [--warm-seed ms]      load once (default 1800 ms settle), then reset counters and measure a repeat navigation
 *     [--eval-wait ms]      delay after --eval (default 1200); --seconds 0 skips frame timing for still captures
 *     [--frame-eval "js"]   awaited before each screenshot; window.__captureFrameIndex is 0 for the initial frame
 *     [--preset <name>]     apply a named camera preset after load via window.__harbourFittedPreset(name) (fitted to
 *                           the viewport aspect via home()/fitPresetToAspect semantics by default; e.g. heart, atlas)
 *     [--fitted]            apply the fitted preset (home unless --preset names one) after load; conflicts with --raw-preset;
 *                           page exposes window.__harbourFittedPreset(name, overrides) to --eval/--frame-eval scripts
 *     [--raw-preset]        opt out of aspect fitting (applies raw layout.camera.presets[name] instead of fitted home)
 *     [--gpu-drain-timeout ms] async query drain after timing (default 15000); pending counts remain in the report
 *     [--cdp]              expose window.__cdp(method, params) to --eval without touch emulation
 *
 * Report: GPU identity, WebGPU availability, frame-time p50/p95/max over --seconds (rAF deltas),
 * console errors, and window.__harbourStats (if the page exposes it: draws, triangles, backend).
 */
import { replaySnapshot, pinCaptureClock } from "../perf/snapshot-replay.mjs";
import { createHash } from "node:crypto";
import { classifyGpu, drainGovernor } from "./capture-provenance.mjs";
import { observeLongTasks } from "./long-tasks.mjs";
import { isBrowserNotice } from "./console-notices.mjs";
import { captureLock, connectShared } from "./shared-browser.mjs";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Installs `window.__harbourFittedPreset(name, overrides)` inside the capture page so `--preset`, `--eval` and
 * `--frame-eval` scripts resolve presets through the same aspect-fitted `home()` / `fitPresetToAspect` semantics
 * that real visitors land on (opt out with `--raw-preset` or `{ raw: true }`). Self-contained for page.addInitScript.
 */
export function installFittedPresetHelper(options = {}) {
  const defaultRaw = !!options?.rawPreset;
  const DEG = Math.PI / 180;
  const ATLAS_PITCH_DEG = 64;
  const ATLAS_FILL = 0.85;

  function basis(p) {
    const yaw = p.yawDeg * DEG, pitch = p.pitchDeg * DEG;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const back = [sy * cp, sp, cy * cp];
    const right = [cy, 0, -sy];
    const up = [-sy * sp, cp, -cy * sp];
    const eye = [p.target[0] + back[0] * p.distance, p.target[1] + back[1] * p.distance, p.target[2] + back[2] * p.distance];
    return { back, right, up, eye };
  }

  function camBounds(p, aspect, pts) {
    const { back, right, up, eye } = basis(p);
    const tan = Math.tan((p.fovDeg * DEG) / 2);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of pts) {
      const dx = q[0] - eye[0], dy = q[1] - eye[1], dz = q[2] - eye[2];
      const cx = dx * right[0] + dy * right[1] + dz * right[2];
      const cy = dx * up[0] + dy * up[1] + dz * up[2];
      const cz = dx * back[0] + dy * back[1] + dz * back[2];
      const depth = -cz;
      const nx = cx / (depth * tan * aspect);
      const ny = cy / (depth * tan);
      if (nx < x0) x0 = nx;
      if (nx > x1) x1 = nx;
      if (ny < y0) y0 = ny;
      if (ny > y1) y1 = ny;
    }
    return { x0, x1, y0, y1 };
  }

  function fitV3Preset(pose, aspect, layout) {
    const pitchOffsetDeg = aspect < 1 ? 6 : 0;
    const q = {
      ...pose,
      target: [...pose.target],
      pitchDeg: pose.pitchDeg + pitchOffsetDeg,
      composition: { pitchOffsetDeg, camera: layout.camera, seaLevel: layout.seaLevel, semanticDistance: pose.distance },
    };
    if (pose.distance < 200) return q;
    if (pose.pitchDeg >= 45) {
      const sea = layout.seaLevel ?? 0;
      const outline = [];
      for (const island of layout.islands ?? []) {
        for (const poly of island.land ?? []) {
          const outer = poly.outer ?? [];
          for (let i = 0; i < outer.length; i += 2) outline.push([outer[i][0], sea, outer[i][1]]);
        }
        outline.push([island.center[0], sea + island.maxElevation, island.center[1]]);
      }
      if (outline.length < 3) {
        q.distance *= Math.max(1, 1.2 / aspect);
        return q;
      }
      const pitchDeg = Math.max(q.pitchDeg, ATLAS_PITCH_DEG);
      let ox0 = Infinity, ox1 = -Infinity, oz0 = Infinity, oz1 = -Infinity;
      for (const [x, , z] of outline) {
        if (x < ox0) ox0 = x;
        if (x > ox1) ox1 = x;
        if (z < oz0) oz0 = z;
        if (z > oz1) oz1 = z;
      }
      const cx = (ox0 + ox1) / 2, cz = (oz0 + oz1) / 2;
      const yaw = q.yawDeg * DEG, pitch = pitchDeg * DEG, tan = Math.tan((q.fovDeg * DEG) / 2);
      const rx = Math.cos(yaw), rz = -Math.sin(yaw), fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      const at = (d) => {
        const cur = { ...q, pitchDeg, distance: d, target: [cx, q.target[1], cz] };
        let b = camBounds(cur, aspect, outline);
        for (let i = 0; i < 6; i++) {
          const sx = ((b.x0 + b.x1) / 2) * d * tan * aspect;
          const sy = ((b.y0 + b.y1) / 2) * d * tan / Math.max(0.2, Math.sin(pitch));
          if (Math.abs(sx) < 1e-3 && Math.abs(sy) < 1e-3) break;
          cur.target = [cur.target[0] + rx * sx + fx * sy, cur.target[1], cur.target[2] + rz * sx + fz * sy];
          b = camBounds(cur, aspect, outline);
        }
        return { pose: cur, extent: Math.max(Math.abs(b.x0), Math.abs(b.x1), Math.abs(b.y0), Math.abs(b.y1)) };
      };
      let lo = q.distance * 0.3, hi = q.distance * 4;
      if (at(hi).extent > ATLAS_FILL) return at(hi).pose;
      for (let i = 0; i < 28; i++) {
        const mid = (lo + hi) / 2;
        if (at(mid).extent <= ATLAS_FILL) hi = mid; else lo = mid;
      }
      const out = at(hi).pose;
      out.distance = Math.round(out.distance);
      out.target = out.target.map((n) => Math.round(n * 10) / 10);
      return out;
    }
    const pharos = layout.landmarks?.find((l) => l.id === "pharos")?.position ?? [-118, 0, -72];
    const shoals = layout.landmarks?.find((l) => l.id === "shoals")?.position ?? [-235, 0, -180];
    const sea = layout.seaLevel ?? 0;
    const pts = [[pharos[0], sea, pharos[2]], [pharos[0], 110, pharos[2]], [-8, 0, -50], [-92, 9, 105], [76, 11, 42]];
    for (const dx of [-44, 44]) for (const dz of [-44, 44]) pts.push([shoals[0] + dx, sea, shoals[2] + dz]);
    const { back, right, up, eye } = basis(q);
    const tan = Math.tan((q.fovDeg * DEG) / 2);
    const top = aspect < 1 ? 0.48 : 0.76;
    let left = -Infinity, rightB = Infinity, low = -Infinity, high = Infinity;
    for (const pt of pts) {
      const dx = pt[0] - eye[0], dy = pt[1] - eye[1], dz = pt[2] - eye[2];
      const px = dx * right[0] + dy * right[1] + dz * right[2];
      const py = dx * up[0] + dy * up[1] + dz * up[2];
      const pz = dx * back[0] + dy * back[1] + dz * back[2];
      left = Math.max(left, px + pz * tan * aspect * 0.8);
      rightB = Math.min(rightB, px - pz * tan * aspect * 0.8);
      low = Math.max(low, py + pz * tan * top);
      high = Math.min(high, py - pz * tan * 0.76);
    }
    const extra = Math.max(0, (left - rightB) / (1.6 * aspect * tan), (low - high) / ((top + 0.76) * tan));
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const sdx = clamp(0, left - extra * tan * aspect * 0.8, rightB + extra * tan * aspect * 0.8);
    const sdy = clamp(0, low - extra * tan * top, high + extra * tan * 0.76);
    q.target = [
      q.target[0] + sdx * right[0] + sdy * up[0],
      q.target[1] + sdx * right[1] + sdy * up[1],
      q.target[2] + sdx * right[2] + sdy * up[2],
    ];
    q.distance += extra;
    return q;
  }

  window.__harbourFittedPreset = (name = "home", overrides = null) => {
    const engine = window.__harbour;
    if (!engine?.ctx) throw new Error("Harbour engine is not mounted");
    const ctx = engine.ctx;
    const layout = ctx.services.get("layout");
    const presets = layout?.camera?.presets ?? {};
    const homeView = ctx.services.get("home-view");
    const opts = overrides && typeof overrides === "object" ? overrides : {};
    const { raw, apply, ...poseOverrides } = opts;
    const useRaw = raw ?? defaultRaw;
    const hasPoseOverrides = Object.keys(poseOverrides).length > 0;
    const defaultKey = presets.heart ? "heart" : "overview";
    const activeView = new URLSearchParams(window.location?.search ?? "").get("view");
    const activeKey = activeView && Object.hasOwn(presets, activeView) ? activeView : defaultKey;
    const key = !name || name === "home" ? defaultKey : name;

    let result;
    if (!useRaw && !hasPoseOverrides && typeof homeView === "function" && (!name || name === "home" || key === activeKey)) {
      result = homeView();
    } else {
      const base = presets[key];
      if (!base) throw new Error(`Unknown camera preset "${name}" (known: ${Object.keys(presets).join(", ")})`);
      const pose = {
        target: [...(poseOverrides.target ?? base.target)],
        distance: poseOverrides.distance ?? base.distance,
        fovDeg: poseOverrides.fovDeg ?? base.fovDeg,
        pitchDeg: poseOverrides.pitchDeg ?? base.pitchDeg,
        yawDeg: poseOverrides.yawDeg ?? base.yawDeg,
      };
      const aspect = ctx.camera?.aspect || (window.innerWidth / Math.max(1, window.innerHeight || 1));
      result = !useRaw && layout?.version === 3 && aspect > 0 ? fitV3Preset(pose, aspect, layout) : pose;
    }
    if (apply) ctx.rig.applyPreset(result, true);
    return result;
  };
}

/**
 * The camera-preset step a capture's flags ask for: `--preset`, `--fitted` or `--raw-preset` each apply one after load
 * (`home` unless --preset names another); `--fitted` with `--raw-preset` is a contradiction and throws.
 */
export function presetPlan(args) {
  if (args.fitted && args["raw-preset"]) {
    throw new Error("--fitted and --raw-preset conflict: --fitted applies the aspect-fitted home() preset, --raw-preset the authored one; pass one");
  }
  const apply = !!(args.preset || args.fitted || args["raw-preset"]);
  return { apply, preset: typeof args.preset === "string" ? args.preset : "home", raw: !!args["raw-preset"] };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

async function main() {
const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log((await readFile(new URL(import.meta.url), "utf8")).split("/**")[1].split("*/")[0].replace(/^ \* ?/gm, ""));
  process.exit(0);
}
let presetStep;
try { presetStep = presetPlan(args); } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exit(2); }
const url = args.url ?? "http://localhost:5190/";
const outPath = resolve(args.out ?? "outputs/harbour/shot.png");
const width = Number(args.width ?? 1600);
const height = Number(args.height ?? 1000);
const dpr = Number(args.dpr ?? 1);
const waitMs = Number(args.wait ?? 4000);
const seconds = Number(args.seconds ?? 4);
// One persistent capture browser per profile (scripts/harbour/shared-browser.mjs): every capture is a
// TAB in the same long-lived window, never a new window. Captures are serialised by a lock.
const profileName = args.igpu ? ((args.uncapped && !args.paced) ? "igpu-uncapped" : "igpu") : args.webgpu ? "webgpu" : (args.uncapped && !args.paced) ? "uncapped" : "standard";
const THROTTLES = {
  "3g": { downMbps: 1.6, upMbps: 0.75, rttMs: 400 },
  fast4g: { downMbps: 9, upMbps: 1.5, rttMs: 40 },
  cable: { downMbps: 20, upMbps: 5, rttMs: 20 },
};
const throttle = args.throttle ? THROTTLES[args.throttle] : null;
if (args.throttle && !throttle) { console.error(`unknown --throttle ${args.throttle} (known: ${Object.keys(THROTTLES).join(", ")})`); process.exit(2); }
const releaseCapture = await captureLock(profileName);
const browser = await connectShared(profileName);
const context = browser.contexts()[0] ?? await browser.newContext();
// Captures are serialised by the lock, so any page still open now was orphaned by a killed or timed-out
// capture and would keep rendering in the background, skewing GPU numbers. Close it (keep about:blank).
for (const stale of context.pages()) {
  if (stale.url() !== "about:blank") await Promise.race([stale.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
}
const page = await context.newPage();
await page.addInitScript(observeLongTasks);
await page.addInitScript(installFittedPresetHelper, { rawPreset: !!args["raw-preset"] });
await page.setViewportSize({ width, height });
const [screenWidth, screenHeight] = typeof args.screen === "string" ? args.screen.split("x").map(Number) : [];
const cdp = await context.newCDPSession(page);
const emulateMetrics = dpr !== 1 || args.mobile || args.touch || screenWidth;
// The device-metrics override (DPR, mobile, touch, screen); capture() below keeps every frame under it.
const applyMetrics = () => cdp.send("Emulation.setDeviceMetricsOverride", {
  width, height, deviceScaleFactor: dpr, mobile: !!args.mobile,
  ...(screenWidth && screenHeight ? { screenWidth, screenHeight } : {}),
});
if (emulateMetrics) {
  await applyMetrics();
  if (args.touch) {
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  }
}
if (args.touch || args.cdp) await page.exposeFunction("__cdp", (method, params) => cdp.send(method, params));
if (args["reduced-motion"]) await page.emulateMedia({ reducedMotion: "reduce" });
await page.bringToFront();
let finishing = false;
async function finish(code = 0) {
  if (finishing) return;
  finishing = true;
  // Close our tab before releasing: another capture must not observe or close a still-rendering tab.
  setTimeout(() => process.exit(code), 3000).unref?.();
  await Promise.race([page.close().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
  await releaseCapture().catch(() => {});
  process.exit(code);
}
// A hung capture must never hold the shared lock: hard-stop after --timeout seconds (default 240).
const HARD_TIMEOUT = setTimeout(() => { console.error("shot.mjs: hard timeout, releasing the capture lock"); void finish(124); }, Number(args.timeout ?? Math.max(240, seconds + waitMs / 1000 + 180)) * 1000);
HARD_TIMEOUT.unref?.();
for (const ev of ["unhandledRejection", "uncaughtException"]) process.on(ev, (err) => { console.error(err); void finish(1); });
const consoleErrors = [], browserNotices = [];
page.on("console", (msg) => { if (msg.type() === "error" || msg.type() === "warning") (isBrowserNotice(msg.text()) ? browserNotices : consoleErrors).push(`[${msg.type()}] ${msg.text()}`.slice(0, 400)); });
page.on("pageerror", (err) => consoleErrors.push(`[pageerror] ${String(err).slice(0, 400)}`));
const navigations = [];
page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations.push({ url: frame.url(), ms: Date.now() - navWallMs }); });
const requests = [];
let navWallMs = Date.now();
// on-the-wire bytes of the page target (CDP), always tracked: cheap and needed for load measurement
let wireBytes = 0;
await cdp.send("Network.enable");
cdp.on("Network.loadingFinished", (e) => { wireBytes += e.encodedDataLength ?? 0; });
if (args.cold) {
  await cdp.send("Network.clearBrowserCache");
  await cdp.send("Storage.clearDataForOrigin", { origin: new URL(url).origin, storageTypes: "all" });
}
if (throttle) {
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false, latency: throttle.rttMs,
    downloadThroughput: (throttle.downMbps * 1e6) / 8, uploadThroughput: (throttle.upMbps * 1e6) / 8,
  });
}
if (args["cpu-throttle"]) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(args["cpu-throttle"]) });
// --profile out.cpuprofile [--profile-us 200]: V8 sampling profile of the page's main thread from navigation until the
// measurement starts (first frame + --wait): open it in DevTools > Performance, or aggregate its nodes by self time
if (args.profile) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: Number(args["profile-us"] ?? 200) });
  await cdp.send("Profiler.start");
}
// --waterfall: per-request CDP timeline (ms from the document request): start, response, end, priority, wire bytes,
// cache-control / content-encoding / content-type; the report gains `waterfall`, sorted by start
const waterfall = new Map();
let wfT0 = null;
let requestT0 = null;
const networkStatus = new Map();
const requestRows = new Map();
cdp.on("Network.responseReceivedExtraInfo", (e) => {
  networkStatus.set(e.requestId, e.statusCode);
  const w = waterfall.get(e.requestId);
  if (w) Object.assign(w, { networkStatus: e.statusCode, status: e.statusCode });
  const r = requestRows.get(e.requestId);
  if (r) Object.assign(r, { networkStatus: e.statusCode, status: e.statusCode });
});
if (args.waterfall) {
  cdp.on("Network.requestWillBeSent", (e) => {
    if (wfT0 === null) wfT0 = e.timestamp;
    waterfall.set(e.requestId, { url: e.request.url.replace(/^https?:\/\/[^/]+/, ""), fullUrl: e.request.url, type: e.type, priority: e.request.initialPriority, start: e.timestamp });
  });
  cdp.on("Network.responseReceived", (e) => {
    const w = waterfall.get(e.requestId); if (!w) return;
    const h = Object.fromEntries(Object.entries(e.response.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    Object.assign(w, { status: networkStatus.get(e.requestId) ?? e.response.status, networkStatus: networkStatus.get(e.requestId) ?? null, responseStatus: e.response.status, resp: e.timestamp, cc: h["cache-control"] ?? null, enc: h["content-encoding"] ?? null, ct: h["content-type"] ?? null, cached: e.response.fromDiskCache || e.response.fromMemoryCache || false, proto: e.response.protocol });
  });
  cdp.on("Network.loadingFinished", (e) => { const w = waterfall.get(e.requestId); if (w) Object.assign(w, { end: e.timestamp, wire: e.encodedDataLength }); });
  cdp.on("Network.loadingFailed", (e) => { const w = waterfall.get(e.requestId); if (w) Object.assign(w, { end: e.timestamp, failed: e.errorText }); });
}
if (args["log-requests"]) {
  cdp.on("Network.requestWillBeSent", (e) => {
    requestT0 ??= e.timestamp;
    const entry = { url: e.request.url, type: e.type, status: null, bytes: null, startMs: Math.round((e.timestamp - requestT0) * 1000) };
    requestRows.set(e.requestId, entry);
    requests.push(entry);
  });
  cdp.on("Network.responseReceived", (e) => {
    const r = requestRows.get(e.requestId);
    if (r) Object.assign(r, { status: networkStatus.get(e.requestId) ?? e.response.status, responseStatus: e.response.status });
  });
  cdp.on("Network.loadingFinished", (e) => {
    const r = requestRows.get(e.requestId);
    if (r) Object.assign(r, { bytes: e.encodedDataLength, endMs: Math.round((e.timestamp - requestT0) * 1000) });
  });
  cdp.on("Network.loadingFailed", (e) => {
    const r = requestRows.get(e.requestId);
    if (r) Object.assign(r, { status: "failed", failed: e.errorText, bytes: 0 });
  });
}

// --init-script "js": runs in the page before any of its own scripts (page.addInitScript), e.g. to install a
// MutationObserver / PerformanceObserver whose results a later --eval reads back
if (args["init-script"]) await page.addInitScript(String(args["init-script"]));
// The shared browser is a normal Chrome driven over CDP, so navigator.webdriver reads false and the page would
// play its first-visit theatre (the arrival drift-in with the fire kindling, the intro card) into the capture.
// Report the automation so captures are deterministic; `--human` keeps the visitor's arrival (or force it per
// page with ?wake=1 / ?intro=1).
if (!args.human) await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, "webdriver", { get: () => true, configurable: true }); });
let fixtureHash = args["fixture-hash"] ?? null;
if (args.snapshot) {
  const text = await readFile(resolve(args.snapshot), "utf8"), snapshot = JSON.parse(text);
  if (!snapshot.responses || typeof snapshot.responses !== "object") throw new Error("Snapshot requires responses");
  fixtureHash = createHash("sha256").update(text).digest("hex");
  await page.addInitScript(replaySnapshot, snapshot);
  if (!Number.isFinite(Number(args.epoch ?? snapshot.epoch))) throw new Error("Snapshot requires epoch or --epoch");
  await page.addInitScript(pinCaptureClock, { epoch: Number(args.epoch ?? snapshot.epoch), seed: Number(args.seed ?? 20261019) });
}
if (args["init-script-file"]) await page.addInitScript({ path: resolve(args["init-script-file"]) });
if (args["warm-seed"]) {
  await page.goto(url, { waitUntil: "load", timeout: Number(args["ready-timeout"] ?? 60) * 1000 });
  await page.waitForFunction(() => window.__harbour && window.__harbourStats?.firstFrameMs != null, null, { timeout: Number(args["ready-timeout"] ?? 60) * 1000 });
  await page.waitForTimeout(Number(args["warm-seed"] === true ? 1800 : args["warm-seed"]));
  await page.goto("about:blank", { waitUntil: "load" });
  waterfall.clear(); networkStatus.clear(); requestRows.clear(); wfT0 = requestT0 = null; wireBytes = 0;
  requests.length = consoleErrors.length = browserNotices.length = navigations.length = 0;
}
// --no-world: the gate's welcome mounts no engine, so the GPU is read from a throwaway probe canvas instead.
async function captureWithoutWorld() {
  await page.waitForTimeout(waitMs);
  const gpu = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    const renderer = gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "none";
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return renderer;
  });
  if (classifyGpu(gpu) !== "hardware") {
    console.error(`REFUSED: unknown or software renderer (${gpu}). Not a real-GPU frame.`);
    await finish(78);
  }
  let evalResult;
  if (args.eval) {
    evalResult = await page.evaluate((code) => (0, eval)(code), String(args.eval));
    await page.waitForTimeout(Number(args["eval-wait"] ?? 1200));
  }
  await mkdir(dirname(outPath), { recursive: true });
  const frame = async (path, index) => {
    if (args["frame-eval"]) await page.evaluate(async ({ code, index }) => { window.__captureFrameIndex = index; return await (0, eval)(code); }, { code: String(args["frame-eval"]), index });
    await capture(path);
  };
  await frame(outPath, 0);
  for (let i = 0; i < Number(args.burst ?? 0); i++) {
    await page.waitForTimeout(Number(args.interval ?? 600));
    await frame(outPath.replace(/\.png$/, `-${String(i).padStart(2, "0")}.png`), i + 1);
  }
  const report = {
    url, out: outPath, viewport: `${width}x${height}@${dpr}${args.mobile ? " mobile" : ""}${args.touch ? " touch" : ""}`, world: false, gpu,
    navigations, consoleErrors: consoleErrors.slice(0, 20), browserNotices: browserNotices.slice(0, 20),
    ...(evalResult === undefined ? {} : { evalResult }),
    ...(args["log-requests"] ? {
      apiRequests: requests.filter((r) => new URL(r.url).pathname.startsWith("/api/")).map((r) => r.url),
      transferBytes: requests.reduce((sum, r) => sum + (r.bytes ?? 0), 0),
      requests,
    } : {}),
  };
  console.log(JSON.stringify(report, null, 1));
  if (args.json) { await mkdir(dirname(resolve(args.json)), { recursive: true }); await writeFile(resolve(args.json), JSON.stringify(report, null, 1)); }
  await finish(0);
}
navWallMs = Date.now();
await page.goto(url, { waitUntil: "load", timeout: Number(args["ready-timeout"] ?? 60) * 1000 });
if (args["no-world"]) await captureWithoutWorld();
// A missing engine/first frame is a failed capture, never a plausible report from an empty page.
const firstFrameNavMs = await page.waitForFunction(() => window.__harbour && window.__harbourStats?.firstFrameMs != null && performance.now(), null, { timeout: Number(args["ready-timeout"] ?? 60) * 1000 })
  .then((h) => h.jsonValue());
const wireBytesAtFirstFrame = wireBytes;
const navTiming = await page.evaluate(() => {
  const n = performance.getEntriesByType("navigation")[0];
  return n ? { ttfb: Math.round(n.responseStart), domContentLoaded: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : null;
});
await page.waitForTimeout(waitMs);
if (args.profile) {
  const { profile } = await cdp.send("Profiler.stop");
  await mkdir(dirname(resolve(args.profile)), { recursive: true });
  await writeFile(resolve(args.profile), JSON.stringify(profile));
}

if (presetStep.apply) {
  await page.evaluate(({ preset, raw }) => {
    window.__harbourFittedPreset(preset || "home", { raw, apply: true });
  }, { preset: presetStep.preset, raw: presetStep.raw });
  if (!args.eval) await page.waitForTimeout(Math.min(Number(args["eval-wait"] ?? 400), 400));
}

let evalResult;
if (args.eval) {
  evalResult = await page.evaluate((code) => (0, eval)(code), String(args.eval));
  await page.waitForTimeout(Number(args["eval-wait"] ?? 1200));
}

const identity = await page.evaluate(async () => {
  const gl = window.__harbour?.ctx.renderer.getContext();
  if (!gl) throw new Error("Harbour engine disappeared before GPU identification");
  const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
  let webgpu = null;
  if (navigator.gpu) {
    try { const a = await navigator.gpu.requestAdapter(); webgpu = a ? `${a.info?.vendor ?? "?"}/${a.info?.architecture ?? "?"}` : null; } catch { webgpu = null; }
  }
  return { backend: gl.getParameter(gl.VERSION), extensions: gl.getSupportedExtensions(),
    limits: { maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE), maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), maxViewport: [...gl.getParameter(gl.MAX_VIEWPORT_DIMS)] },
    webgl: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "none", webgpu };
});

if (classifyGpu(identity.webgl) !== "hardware") {
  console.error(`REFUSED: unknown or software renderer (${identity.webgl}). Not a real-GPU frame.`);
  await finish(78);
}
if (args.igpu && !/amd|radeon/i.test(identity.webgl)) {
  console.error(`REFUSED: --igpu landed on ${identity.webgl}, not the AMD iGPU.`);
  await finish(78);
}

if (args["steady-profile"]) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: Number(args["profile-us"] ?? 200) });
  await cdp.send("Profiler.start");
}
if (args["heap-sample"]) {
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.startSampling", { samplingInterval: 16384, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
}
let traceDone = null;
if (args.trace) {
  traceDone = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
  await cdp.send("Tracing.start", { transferMode: "ReturnAsStream", traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "toplevel", "gpu", "v8", "blink", "cc", "viz", "disabled-by-default-v8.gc"] } });
}
const timing = await page.evaluate((secs) => new Promise((done, fail) => {
  const engine = window.__harbour;
  if (!engine) throw new Error("Harbour engine disappeared before measurement");
  window.__gpuPasses?.reset();
  window.__harbourProf?.reset();
  const deltas = [], rafDeltas = [], states = new Set();
  let start, last, lastRaf, governorFrameStart, disjointStart;
  const governor = engine.governor;
  function tick(now) {
    if (window.__harbour !== engine) { fail(new Error("Navigation/remount replaced the engine during measurement")); return; }
    const actual = performance.now();
    states.add(`${window.__harbourStats?.quality}|${window.__harbourStats?.dpr}`);
    if (start === undefined) {
      start = last = actual; lastRaf = now; governorFrameStart = governor.frameId;
      disjointStart = governor.gpuDisjointSamples;
      if (secs <= 0) { window.__gpuPasses?.pause(); done({ deltas, rafDeltas, states: [...states], startMs: actual, endMs: actual, elapsedMs: 0, governorFrameStart, governorFrameEnd: governorFrameStart }); return; }
    } else { deltas.push(actual - last); rafDeltas.push(now - lastRaf); last = actual; lastRaf = now; }
    if (actual - start < secs * 1000) requestAnimationFrame(tick);
    else {
      window.__gpuPasses?.pause();
      const { gpuCompletedSamples, gpuDisjointSamples, gpuPendingQueries } = governor;
      done({
        deltas, rafDeltas, states: [...states], startMs: start, endMs: actual, elapsedMs: actual - start,
        governorFrameStart, governorFrameEnd: governor.frameId,
        governorTail: { gpuCompletedSamples, gpuDisjointSamples, gpuPendingQueries, disjointStart },
      });
    }
  }
  requestAnimationFrame(tick);
}), seconds);
// End trace before profiler/heap teardown, so sampler-induced GC is outside the steady window.
if (args.trace) {
  await cdp.send("Tracing.end");
  const { stream } = await traceDone;
  await mkdir(dirname(resolve(args.trace)), { recursive: true });
  const file = await open(resolve(args.trace), "w");
  try {
    for (;;) {
      const chunk = await cdp.send("IO.read", { handle: stream, size: 1024 * 1024 });
      await file.writeFile(chunk.base64Encoded ? Buffer.from(chunk.data, "base64") : chunk.data);
      if (chunk.eof) break;
    }
  } finally { await file.close(); await cdp.send("IO.close", { handle: stream }); }
}
if (args["steady-profile"]) {
  const { profile } = await cdp.send("Profiler.stop");
  await mkdir(dirname(resolve(args["steady-profile"])), { recursive: true });
  await writeFile(resolve(args["steady-profile"]), JSON.stringify(profile));
}
if (args["heap-sample"]) {
  const { profile } = await cdp.send("HeapProfiler.stopSampling");
  await mkdir(dirname(resolve(args["heap-sample"])), { recursive: true });
  await writeFile(resolve(args["heap-sample"]), JSON.stringify(profile));
}
const drainTimeout = Number(args["gpu-drain-timeout"] ?? 15000);
const gpuPasses = await page.evaluate(async (timeout) => {
  const p = window.__gpuPasses;
  if (!p) return null;
  p.pause();
  const end = performance.now() + timeout;
  let snapshot = p.snapshot();
  while (snapshot.currentPendingQueries > 0 && performance.now() < end) {
    await new Promise((r) => requestAnimationFrame(r));
    snapshot = p.snapshot();
  }
  return snapshot;
}, drainTimeout);
const governorDrain = !gpuPasses && timing.governorTail
  ? await page.evaluate(drainGovernor, { ...timing.governorTail, frame: timing.governorFrameEnd, timeout: drainTimeout })
  : null;
const sorted = [...timing.deltas].sort((a, b) => a - b);
const pct = (p) => sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))].toFixed(2) : null;
const { stats, marks, gpuSamples, cpuProfile, longTasks } = await page.evaluate((range) => {
  const engine = window.__harbour;
  if (!engine) throw new Error("Harbour engine disappeared after measurement");
  const stats = JSON.parse(JSON.stringify(window.__harbourStats));
  const info = engine.ctx.renderer.info;
  Object.assign(stats, { textures: info.memory.textures, geometries: info.memory.geometries, programs: info.programs?.length ?? 0 });
  return { cpuProfile: window.__harbourProf?.snapshot() ?? null, longTasks: window.__harbourLongTasks ?? null, stats, marks: Object.fromEntries(["pv:engine-start", "pv:first-frame", "pv:first-fleet-frame", "pv:first-complete-fleet", "pv:decorations-enabled"].map((name) => [name, performance.getEntriesByName(name).at(-1)?.startTime ?? null])), gpuSamples: (engine.governor.completedGpuSamples?.() ?? []).filter((sample) => sample.frame > range.governorFrameStart && sample.frame <= range.governorFrameEnd) };
}, timing);
const gpuValues = gpuSamples.map((sample) => sample.ms).sort((a, b) => a - b);
const gpuSampleDistribution = { samples: gpuValues.length, population: "bounded retained completed governor samples within the measured frame range", p10Ms: gpuValues.length ? gpuValues[Math.floor(gpuValues.length * 0.1)] : null, p50Ms: gpuValues.length ? gpuValues[Math.floor(gpuValues.length * 0.5)] : null, p95Ms: gpuValues.length ? gpuValues[Math.floor(gpuValues.length * 0.95)] : null };

await mkdir(dirname(outPath), { recursive: true });
const captureStates = [];
async function beforeCapture(index) {
  if (args["frame-eval"]) await page.evaluate(async ({ code, index }) => { window.__captureFrameIndex = index; return await (0, eval)(code); }, { code: String(args["frame-eval"]), index });
  captureStates.push(await page.evaluate(() => {
    const e = window.__harbour, gl = e.ctx.renderer.getContext();
    return { viewport: { width: innerWidth, height: innerHeight, backingWidth: gl.drawingBufferWidth, backingHeight: gl.drawingBufferHeight, touch: navigator.maxTouchPoints > 0 },
      dpr: window.__harbourStats?.dpr ?? e.ctx.renderer.getPixelRatio(), displayDpr: e.ctx.renderer.getPixelRatio(), effectiveState: { hour: e.ctx.timeOfDay.clockHour, simulationElapsed: e.clock.elapsed, quality: window.__harbourStats?.quality,
        weather: e.ctx.services.get("weather")?.state ?? null, season: e.ctx.services.get("season") ?? null,
        revision: window.__harbourStats?.renderedRevision, boats: window.__harbourStats?.renderedBoats, readings: e.ctx.services.get("readings") ?? null } };
  }));
}
// With emulated metrics (--dpr, --mobile, --touch, --screen), capture through our own CDP session: it honours the
// override and returns device pixels (a --dpr 2 frame is 2× the viewport). Playwright's page.screenshot re-applies the
// context's own DPR-1 metrics, which silently dropped every --dpr 2 capture back to DPR 1.
async function capture(path) {
  if (!emulateMetrics) return page.screenshot({ path });
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  await writeFile(path, Buffer.from(data, "base64"));
}
await beforeCapture(0);
await capture(outPath);
const burst = Number(args.burst ?? 0);
for (let i = 0; i < burst; i++) {
  await page.waitForTimeout(Number(args.interval ?? 600));
  await beforeCapture(i + 1);
  await capture(outPath.replace(/\.png$/, `-${String(i).padStart(2, "0")}.png`));
}
// Build identification is outside the timed window and uses the serving checkout or fetched build bytes.
const build = await page.evaluate(async () => {
  try {
    const r = await fetch("/__pharosville/checkout");
    if (r.ok && r.headers.get("content-type")?.includes("json")) {
      const checkout = await r.json();
      if (checkout.sourceHash) return { sourceHash: checkout.sourceHash };
    }
  } catch { /* production has no dev checkout endpoint */ }
  const resources = [...new Set([...performance.getEntriesByType("resource").map((r) => r.name), location.href])]
    .filter((url) => new URL(url).origin === location.origin && (/\.(?:js|css)(?:[?#]|$)/.test(url) || url === location.href)).sort();
  const content = [];
  for (const url of resources) { const r = await fetch(url); if (!r.ok) throw new Error(`Cannot identify build: ${url}`); content.push([new URL(url).pathname, await r.text()]); }
  return { content };
});
let driver = null;
try {
  const system = await browser.newBrowserCDPSession();
  try {
    const info = await system.send("SystemInfo.getInfo");
    driver = info.gpu.devices.map((device) => ({ vendor: device.driverVendor ?? null, version: device.driverVersion ?? null }));
  } finally { await system.detach(); }
} catch { /* driver details are not exposed on every CDP backend */ }
const deliveryIdentity = await page.evaluate(async () => {
  const hash = async (path) => {
    const response = await fetch(path);
    if (!response.ok || (path.endsWith("json") && !response.headers.get("content-type")?.includes("json"))) return null;
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", await response.arrayBuffer()))].map((n) => n.toString(16).padStart(2, "0")).join("");
  };
  return { documentHash: await hash("/"), assetRegistryHash: await hash("/asset-registry.json") };
});
const device = await page.evaluate(() => ({ platform: navigator.platform, userAgent: navigator.userAgent,
  input: navigator.maxTouchPoints > 0 ? "touch" : "pointer", reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches }));
const baseProvenance = { schemaVersion: 1, gpu: identity.webgl, backend: identity.webgl.match(/Vulkan|Metal|Direct3D\d*|D3D\d*|OpenGL(?: ES)?/i)?.[0] ?? identity.backend,
  buildHashKind: build.sourceHash ? "serving-source" : deliveryIdentity.documentHash && deliveryIdentity.assetRegistryHash ? "document-registry" : "loaded-content",
  device, deliveryIdentity, browser: await browser.version(), driver, driverAvailability: driver?.some((device) => device.version) ? "CDP SystemInfo" : "unavailable",
  buildHash: build.sourceHash ?? createHash("sha256").update(JSON.stringify(deliveryIdentity.documentHash && deliveryIdentity.assetRegistryHash ? deliveryIdentity : build.content)).digest("hex"), fixtureHash };
const provenance = { ...baseProvenance, ...captureStates[0] };
const report = {
  url, out: outPath, viewport: `${width}x${height}@${dpr}${args.mobile ? " mobile" : ""}${args.touch ? " touch" : ""}`, gpu: identity.webgl, webgpuAdapter: identity.webgpu,
  frames: timing.deltas.length, fps: timing.elapsedMs > 0 ? +(timing.deltas.length * 1000 / timing.elapsedMs).toFixed(2) : null,
  p50: pct(0.5), p95: pct(0.95), max: sorted.at(-1) ?? null,
  gpuSampleDistribution,
  timing, gpuPasses, governorDrain, gpuSamples, cpuProfile, longTasks, provenance, capabilities: identity, paced: !!args.paced, navigations, stats, consoleErrors: consoleErrors.slice(0, 20), browserNotices: browserNotices.slice(0, 20),
  load: { apiLatency: args.snapshot ? "replayed (no live API latency)" : "live", engineStartNavMs: marks["pv:engine-start"] == null ? null : Math.round(marks["pv:engine-start"]), firstFrameNavMs: Math.round(firstFrameNavMs), firstFrameMs: stats?.firstFrameMs ?? null, firstFleetFrameMs: stats?.firstFleetFrameMs ?? null, marks, ...navTiming, wireBytesAtFirstFrame, wireBytes,
    ...(throttle ? { throttle: args.throttle } : {}), ...(args["cpu-throttle"] ? { cpuThrottle: Number(args["cpu-throttle"]) } : {}), ...(args.cold ? { cold: true } : {}) },
  ...(evalResult === undefined ? {} : { evalResult }),
  ...(args.waterfall ? {
    waterfall: [...waterfall.values()].sort((a, b) => a.start - b.start).map((w) => ({
      ...w, start: Math.round((w.start - wfT0) * 1000), resp: w.resp ? Math.round((w.resp - wfT0) * 1000) : null, end: w.end ? Math.round((w.end - wfT0) * 1000) : null,
    })),
  } : {}),
  ...(args["log-requests"] ? {
    apiRequests: requests.filter((r) => new URL(r.url).pathname.startsWith("/api/")).map((r) => r.url),
    transferBytes: requests.reduce((sum, r) => sum + (r.bytes ?? 0), 0),
    requests,
  } : {}),
};
console.log(JSON.stringify(report, null, 1));
await writeFile(outPath.replace(/\.png$/, "") + ".provenance.json", JSON.stringify(provenance, null, 2));
for (let i = 0; i < burst; i++) await writeFile(outPath.replace(/\.png$/, `-${String(i).padStart(2, "0")}.provenance.json`), JSON.stringify({ ...baseProvenance, ...captureStates[i + 1], frameIndex: i + 1 }, null, 2));
if (args.json) { await mkdir(dirname(resolve(args.json)), { recursive: true }); await writeFile(resolve(args.json), JSON.stringify(report, null, 1)); }
await finish(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
