/**
 * ONE persistent real-GPU capture browser per profile, shared by every capture.
 *
 * Why: launching a headed Chrome per capture pops a new window on the operator's desktop every few
 * seconds (Hyprland places each one under the mouse). Instead, the first capture starts a single
 * long-lived Chrome (through the operator's wrapper, so chrome-flags.conf still applies) with a CDP
 * port; every later capture connects to it, opens a TAB, and closes only that tab. Captures are
 * serialised by a lock so exactly one tab is in the foreground (hidden tabs pause rAF) and frame
 * timings are not polluted by concurrent captures.
 *
 * Profiles (separate processes only because their launch flags differ):
 *   standard  :9333   normal vsync
 *   uncapped  :9334   --disable-gpu-vsync --disable-frame-rate-limit
 *   webgpu    :9335   --enable-unsafe-webgpu --enable-features=Vulkan
 *   igpu      :9336   headless ANGLE on GL/EGL instead of Vulkan: lands on the AMD Raphael iGPU (laptop-class
 *                     proxy; shot.mjs --igpu refuses any other GPU string), normal vsync
 *   igpu-uncapped :9337  the same, with the uncapped flags (shot.mjs --igpu --uncapped)
 *
 * The window carries WM_CLASS "harbour-capture" (XWayland) so a compositor rule can park it, e.g.
 * Hyprland: windowrulev2 = workspace special:harbour silent, class:^(harbour-capture)$
 *
 * Stop them: node scripts/harbour/shared-browser.mjs stop
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const ROOT = "/var/tmp/harbour-capture";
export const PROFILES = {
  standard: { port: 9333, flags: [] },
  uncapped: { port: 9334, flags: ["--disable-gpu-vsync", "--disable-frame-rate-limit"] },
  webgpu: { port: 9335, flags: ["--enable-unsafe-webgpu"] },
  igpu: { port: 9336, flags: [], angle: "gl-egl" },
  "igpu-uncapped": { port: 9337, flags: ["--disable-gpu-vsync", "--disable-frame-rate-limit"], angle: "gl-egl" },
};
const CHROME = process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  : "/opt/google/chrome/chrome";
/**
 * HEADLESS on the real GPU: on this Linux/NVIDIA machine new-headless Chrome with ANGLE-on-Vulkan
 * reaches the RTX (verified 2026-10-14: "ANGLE (NVIDIA, Vulkan 1.4.341 (NVIDIA GeForce RTX 5070 Ti))"),
 * so captures open NO window at all. (Headless through the GL path resolves to SwiftShader or the
 * AMD iGPU; shot.mjs still refuses software renderers.) Set HARBOUR_HEADED=1 to get a visible window.
 */
const HEADLESS_GPU = process.platform === "linux" && process.env.HARBOUR_HEADED !== "1"
  ? ["--headless=new", "--use-angle=vulkan", "--enable-features=Vulkan", "--enable-gpu", "--ignore-gpu-blocklist", "--use-cmd-decoder=passthrough", "--force-color-profile=srgb"]
  : [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function tryConnect(port) {
  try { return await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 3000 }); } catch { return null; }
}

/** Read the owner PID (format `pid` or `pid:token`) from a lock directory; 0 when missing or malformed. */
async function readLockOwner(dir) {
  const raw = (await readFile(`${dir}/pid`, "utf8").catch(() => "")).trim();
  const pid = Number.parseInt(raw.split(":")[0] ?? "", 10);
  return Number.isInteger(pid) && pid > 0 ? pid : 0;
}

async function lockAgeMs(dir) {
  const st = await stat(dir).catch(() => null);
  return st ? Math.max(0, Date.now() - st.mtimeMs) : -1;
}

/**
 * Atomic directory lock with serialised stale-owner recovery. Exported for concurrency tests.
 *
 * - Acquisition writes `pid:token` into a unique temp directory and renames it into place atomically.
 * - Release verifies its own token and moves `dir` aside via `rename(dir, trash)` before `rm(trash)`
 *   so `dir` is never left momentarily empty while live (preventing POSIX `rename`-over-empty-dir races).
 * - Stale recovery (dead PID, or malformed/missing PID older than `staleMalformedMs`) is serialised
 *   under an exclusive `${dir}.reap` `mkdir` mutex and re-checks ownership before moving `dir` aside,
 *   so two contenders observing the same dead PID can never delete a newly acquired live lock.
 */
export async function acquireDirLock(root, name, timeoutMs, opts = {}) {
  const isAlive = opts.isAlive ?? alive;
  const staleMalformedMs = opts.staleMalformedMs ?? 5_000;
  const backoffMs = opts.backoffMs ?? (() => 250 + Math.random() * 250);
  const dir = `${root}/${name}.lock`;
  const reapDir = `${root}/.${name}.lock.reap`;
  const deadline = Date.now() + timeoutMs;
  await mkdir(root, { recursive: true });
  const isStale = async () => {
    const owner = await readLockOwner(dir);
    if (owner > 0) return { owner, stale: !isAlive(owner) };
    const age = await lockAgeMs(dir);
    return { owner: 0, stale: age >= staleMalformedMs };
  };
  for (;;) {
    const token = randomBytes(8).toString("hex");
    const tag = `${process.pid}:${token}`;
    const tmp = `${root}/.${name}.lock.tmp.${process.pid}.${token}`;
    try {
      await mkdir(tmp);
      try {
        await writeFile(`${tmp}/pid`, tag);
        await rename(tmp, dir);
      } catch (error) {
        await rm(tmp, { recursive: true, force: true });
        throw error;
      }
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        const cur = (await readFile(`${dir}/pid`, "utf8").catch(() => "")).trim();
        if (cur !== tag) return;
        const trash = `${root}/.${name}.lock.trash.${process.pid}.${randomBytes(6).toString("hex")}`;
        await rename(dir, trash).catch(() => {});
        await rm(trash, { recursive: true, force: true });
      };
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "ENOTDIR"].includes(error?.code)) throw error;
      const check = await isStale();
      if (check.stale) {
        let reaping = false;
        try {
          await mkdir(reapDir);
          reaping = true;
        } catch (reapErr) {
          if (reapErr?.code === "EEXIST") {
            const reapAge = await lockAgeMs(reapDir);
            if (reapAge >= 30_000) await rm(reapDir, { recursive: true, force: true });
          }
        }
        if (reaping) {
          try {
            const recheck = await isStale();
            if (recheck.stale) {
              const trash = `${root}/.${name}.lock.reaped.${process.pid}.${randomBytes(6).toString("hex")}`;
              await rename(dir, trash).catch(() => {});
              await rm(trash, { recursive: true, force: true });
            }
          } finally {
            await rm(reapDir, { recursive: true, force: true });
          }
          continue;
        }
      }
      if (Date.now() >= deadline) throw new Error(`timed out waiting for lock ${name} (held by pid ${check.owner})`, { cause: error });
      await sleep(typeof backoffMs === "function" ? backoffMs() : backoffMs);
    }
  }
}

async function lock(name, timeoutMs) {
  return acquireDirLock(ROOT, name, timeoutMs);
}

/** Connect to the profile's persistent browser, starting it once if needed. */
export async function connectShared(profileName = "standard") {
  const profile = PROFILES[profileName];
  if (!profile) throw new Error(`unknown capture profile: ${profileName}`);
  let browser = await tryConnect(profile.port);
  if (browser) return browser;
  const release = await lock(`start-${profileName}`, 60_000);
  try {
    browser = await tryConnect(profile.port);
    if (browser) return browser;
    const child = spawn(CHROME, [
      `--remote-debugging-port=${profile.port}`,
      `--user-data-dir=${ROOT}/profile-${profileName}`,
      "--no-first-run", "--no-default-browser-check", "--disable-session-crashed-bubble",
      "--class=harbour-capture", "--window-size=1720,1180",
      ...(profile.angle ? HEADLESS_GPU.filter((f) => !/^--use-angle=|^--enable-features=Vulkan$/.test(f)).concat(HEADLESS_GPU.length ? [`--use-angle=${profile.angle}`] : []) : HEADLESS_GPU),
      "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
      ...profile.flags,
      "about:blank",
    ], { detached: true, stdio: "ignore" });
    child.unref();
    for (let i = 0; i < 80 && !browser; i++) { await sleep(250); browser = await tryConnect(profile.port); }
    if (!browser) throw new Error(`shared capture browser (${profileName}) did not start on :${profile.port}`);
    return browser;
  } finally { await release(); }
}

/** Serialise captures across all agents/processes (one foreground tab, honest frame timings). */
export async function captureLock(profileName = "standard") {
  if (!PROFILES[profileName]) throw new Error(`unknown capture profile: ${profileName}`);
  // ONE capture at a time: background tabs get throttled (1 fps, ghosted frames), measured 2026-10-14.
  const slots = 1;
  const deadline = Date.now() + 15 * 60_000;
  for (;;) {
    for (let i = 0; i < slots; i++) {
      try { return await lock(`capture-global-${i}`, 0); } catch { /* slot busy */ }
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for a ${profileName} capture slot`);
    await sleep(300 + Math.random() * 300);
  }
}

if (process.argv[1]?.endsWith("shared-browser.mjs") && process.argv.includes("--help")) {
  console.log("Usage: node scripts/harbour/shared-browser.mjs stop\nLibrary: captureLock(profile), connectShared(profile). One global real-GPU capture lock across all profiles.");
}
if (process.argv[1]?.endsWith("shared-browser.mjs") && process.argv[2] === "stop") {
  for (const [name, p] of Object.entries(PROFILES)) {
    const b = await tryConnect(p.port);
    if (b) { const s = await b.newBrowserCDPSession(); await s.send("Browser.close").catch(() => {}); console.log(`stopped ${name}`); }
  }
}
