/**
 * ONE persistent real-GPU capture browser per profile, shared by every capture.
 *
 * Why: launching a headed Chrome per capture pops a new window on the operator's desktop every few
 * seconds (Hyprland places each one under the mouse). Instead, the first capture starts a single
 * long-lived Chrome (the real binary from chrome-path.mjs, not the desktop wrapper, so
 * chrome-flags.conf does not apply) with a CDP port; every later capture connects to it, opens a TAB,
 * and closes only that tab. Captures are serialised by a lock so exactly one tab is in the foreground
 * (hidden tabs pause rAF) and frame timings are not polluted by concurrent captures.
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
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { CHROME_PATH } from "./chrome-path.mjs";

export { CHROME_PATH };

const ROOT = "/var/tmp/harbour-capture";
export const PROFILES = {
  standard: { port: 9333, flags: [] },
  uncapped: { port: 9334, flags: ["--disable-gpu-vsync", "--disable-frame-rate-limit"] },
  webgpu: { port: 9335, flags: ["--enable-unsafe-webgpu"] },
  igpu: { port: 9336, flags: [], angle: "gl-egl" },
  "igpu-uncapped": { port: 9337, flags: ["--disable-gpu-vsync", "--disable-frame-rate-limit"], angle: "gl-egl" },
};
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
/** EPERM means the process exists and belongs to someone else: its lock is live. */
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code === "EPERM"; } };
/** Debris of contenders killed between making a private directory and renaming or removing it. */
const LOCK_DEBRIS_MS = 5 * 60_000;
const lockTimeout = (message, cause) => Object.assign(new Error(message, { cause }), { code: "LOCK_TIMEOUT" });

async function tryConnect(port) {
  try { return await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 3000 }); } catch { return null; }
}

/** Read the owner PID (format `pid` or `pid:token`) from a lock directory; 0 when missing or malformed. */
async function readLockOwner(dir) {
  const raw = (await readFile(`${dir}/pid`, "utf8").catch(() => "")).trim();
  const pid = Number(/^([1-9]\d*)(?::[0-9a-z]+)?$/i.exec(raw)?.[1] ?? 0);
  return Number.isSafeInteger(pid) ? pid : 0;
}

async function lockAgeMs(dir) {
  const st = await stat(dir).catch(() => null);
  return st ? Math.max(0, Date.now() - st.mtimeMs) : -1;
}

async function sweepLockDebris(root, name) {
  for (const entry of await readdir(root).catch(() => [])) {
    if (!["tmp", "trash", "reaped"].some((kind) => entry.startsWith(`.${name}.lock.${kind}.`))) continue;
    if (await lockAgeMs(`${root}/${entry}`) >= LOCK_DEBRIS_MS) await rm(`${root}/${entry}`, { recursive: true, force: true }).catch(() => {});
  }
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
 * - Running out of time, whether the owner is live or its stale directory cannot be moved (EBUSY), rejects with
 *   code LOCK_TIMEOUT; any other failure (EACCES, ENOSPC, ...) is thrown as it is.
 */
export async function acquireDirLock(root, name, timeoutMs, opts = {}) {
  const isAlive = opts.isAlive ?? alive;
  const staleMalformedMs = opts.staleMalformedMs ?? 5_000;
  const backoffMs = opts.backoffMs ?? (() => 250 + Math.random() * 250);
  const dir = `${root}/${name}.lock`;
  const reapDir = `${root}/.${name}.lock.reap`;
  const deadline = Date.now() + timeoutMs;
  await mkdir(root, { recursive: true });
  await sweepLockDebris(root, name);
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
      let blocked = error;
      if (check.stale) {
        let reaping = false;
        try {
          await mkdir(reapDir);
          reaping = true;
        } catch (reapErr) {
          if (reapErr?.code !== "EEXIST") throw reapErr;
          const reapAge = await lockAgeMs(reapDir);
          if (reapAge >= 30_000) await rm(reapDir, { recursive: true, force: true });
        }
        if (reaping) {
          let cleared = true;
          try {
            const recheck = await isStale();
            if (recheck.stale) {
              const trash = `${root}/.${name}.lock.reaped.${process.pid}.${randomBytes(6).toString("hex")}`;
              // ENOENT: the owner released it first. Anything else leaves the directory there: wait, up to the deadline.
              await rename(dir, trash).catch((renameErr) => {
                if (renameErr?.code !== "ENOENT") { cleared = false; blocked = renameErr; }
              });
              await rm(trash, { recursive: true, force: true });
            }
          } finally {
            await rm(reapDir, { recursive: true, force: true });
          }
          if (cleared) continue;
        }
      }
      if (Date.now() >= deadline) throw lockTimeout(`timed out waiting for lock ${name} (held by pid ${check.owner})`, blocked);
      await sleep(typeof backoffMs === "function" ? backoffMs() : backoffMs);
    }
  }
}

/** The lock root also holds the browser profiles: private to this user, and never a path someone else planted. */
async function lock(name, timeoutMs, root = ROOT) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const st = await lstat(root);
  if (process.getuid && st.uid !== process.getuid()) throw new Error(`${root} belongs to another user`);
  if (st.mode & 0o077) await chmod(root, 0o700);
  return acquireDirLock(root, name, timeoutMs);
}

/** Close tabs orphaned by a killed capture: they keep rendering and skew GPU timings. Call it with the capture lock held. */
export async function closeStaleTabs(context) {
  for (const stale of context.pages()) {
    if (stale.url() !== "about:blank") await Promise.race([stale.close().catch(() => {}), sleep(2000)]);
  }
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
    const child = spawn(CHROME_PATH, [
      `--remote-debugging-port=${profile.port}`,
      `--user-data-dir=${ROOT}/profile-${profileName}`,
      "--no-first-run", "--no-default-browser-check", "--disable-session-crashed-bubble",
      "--class=harbour-capture", "--window-size=1720,1180",
      ...(profile.angle ? HEADLESS_GPU.filter((f) => !/^--use-angle=|^--enable-features=Vulkan$/.test(f)).concat(HEADLESS_GPU.length ? [`--use-angle=${profile.angle}`] : []) : HEADLESS_GPU),
      "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
      ...profile.flags,
      "about:blank",
    ], { detached: true, stdio: "ignore" });
    let failure = null;
    child.once("error", (error) => { failure = error; }); // a missing binary (ENOENT) is reported here, never thrown by spawn
    child.unref();
    for (let i = 0; i < 80 && !browser && !failure; i++) { await sleep(250); browser = await tryConnect(profile.port); }
    if (failure) throw Object.assign(new Error(`operator Chrome could not start (${CHROME_PATH}): ${failure.message}`, { cause: failure }), { code: failure.code });
    if (!browser) throw new Error(`shared capture browser (${profileName}) did not start on :${profile.port}`);
    return browser;
  } finally { await release(); }
}

/** Serialise captures across all agents/processes (one foreground tab, honest frame timings). */
export async function captureLock(profileName = "standard", { root = ROOT, timeoutMs = 15 * 60_000 } = {}) {
  if (!PROFILES[profileName]) throw new Error(`unknown capture profile: ${profileName}`);
  // ONE capture at a time: background tabs get throttled (1 fps, ghosted frames), measured 2026-10-14.
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let busy;
    try { return await lock("capture-global-0", 0, root); } catch (error) {
      if (error?.code !== "LOCK_TIMEOUT") throw error; // no permission, no space: waiting cannot help
      busy = error;
    }
    if (Date.now() >= deadline) throw lockTimeout(`timed out waiting for a ${profileName} capture slot`, busy);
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
