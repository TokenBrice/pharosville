#!/usr/bin/env node
/**
 * The first-paint key art (E28): the day and the night poster, rendered from this checkout's real build on the real
 * GPU and encoded into public/harbour/poster{,-night}-{960,1600}.{avif,webp} (the same sizes and formats for both).
 *
 * One command, from the checkout whose harbour the posters must show (re-run it whenever the hero assets change,
 * e.g. after Pharos v2 lands or is reverted, so the poster never crossfades into a different tower):
 *
 *   node scripts/harbour/render-posters.mjs
 *
 * It starts its own dev server for this checkout (port 5299, `--port N`; or `--base URL` to use one already running),
 * captures both masters through scripts/harbour/shot.mjs (the one shared headless real-GPU Chrome; never a browser of
 * its own), encodes them, stops the server, and prints each file against its scripts/perf/budgets.json ceiling.
 * Then look at both masters (outputs/posters/) before committing, and adjust budgets.json for any file it flags
 * (measured + 5 %, with a dated note: the bytes checks never update budgets themselves). It exits 1 when a file is over
 * the One Scarlet limit.
 *
 * `--snapshot FILE` replays a recorded API snapshot and pins the clock and RNG to its epoch (shot.mjs), so the fleet,
 * the boats' places, the moon and the readings are those of the recording and a re-render changes only what the
 * build changed (a tower, an island). `--record-snapshot FILE` records one first (scripts/perf/golden.mjs, through
 * the dev server's same-origin proxy) and renders with it. Without either, the live fleet at render time is drawn.
 * `--only day|night` renders one; `--encode-only` re-encodes the existing masters. Needs avifenc, cwebp and magick.
 *
 * Both masters are the live landing at 1600×1000 @1 with the overlay hidden: the "heart" preset (layout.json) as
 * layout-system's home() refits it for 16:10 (layout/framing.ts fitPresetToAspect, which on the v3 archipelago refits
 * at every aspect), with no wake drift (?wake=0) and nothing gliding. Keep that framing: app/wake.ts registers the
 * poster onto the live first frame by projecting the hero points through that same refit pose at the image's aspect.
 * Every capture checks the camera rests on that landing before the shot (and fails otherwise), and prints the pose.
 *   day    ?t=18.5&season=summer&dews=CALM&psi=STEADY&offpeg=0  golden hour, a calm steady harbour
 *   night  ?t=22&season=summer&dews=CALM&psi=STEADY&offpeg=0    the arrival beat's first state (E29): the decorative
 *          lamps dark (lamp-wave.ts uLampArrive = 0), so the poster crossfades into a live night with no lamp popping
 *          out and in; the fire, the moon and the ships' own lanterns lit; the beam held at 95° (sweeping right across the open night sky)
 * Both are illustrations, not readings: the readings are pinned (dev overrides), and no text is added.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({ options: {
  base: { type: "string" }, port: { type: "string", default: "5299" }, only: { type: "string" },
  masters: { type: "string", default: resolve(root, "outputs/posters") }, "encode-only": { type: "boolean", default: false },
  snapshot: { type: "string" }, "record-snapshot": { type: "string" },
} });
const snapshot = values["record-snapshot"] ?? values.snapshot;

// Use the same lighting path and cloud seed as the fixed summer review, independent of the host's startup tier.
// view=heart and wake=0 pin the landing with no arrival drift, whatever the capture reports about automation.
const QUERY = "view=heart&wake=0&season=summer&dews=CALM&psi=STEADY&offpeg=0&quality=high&skyT0=0";
/** The poster aspect wake.ts posterRegistration assumes (the image's own: 1600×1000 and 960×600). */
const ASPECT = 1.6;
/**
 * The camera must rest on the live landing: layout-system's home view (the heart preset refit at this aspect), not
 * gliding, at the poster's aspect. Anything else (a drift, a leftover glide, a different viewport) would make a key art
 * the reveal cannot register, i.e. a second tower in the crossfade; the capture fails instead.
 */
const LANDING = `const h = window.__harbour, rig = h.ctx.rig, home = h.ctx.services.get('home-view')?.(), aspect = h.ctx.camera.aspect;
  if (!home || rig.gliding || !rig.isAt(home) || Math.abs(aspect - ${ASPECT}) > 1e-3)
    throw new Error('poster camera is not resting on the live landing: ' + JSON.stringify({ home, aspect, gliding: rig.gliding }));
  const landing = { target: home.target.map((n) => +n.toFixed(3)), distance: +home.distance.toFixed(3), pitchDeg: home.pitchDeg, yawDeg: home.yawDeg, fovDeg: home.fovDeg };`;
const HIDE_UI = "for (const el of document.querySelectorAll('.hb-ui, #pv-poster, .pv-arrival')) el.style.visibility = 'hidden';";
const VARIANTS = {
  day: { name: "poster", hour: 18.85, setup: HIDE_UI },
  night: {
    name: "poster-night", hour: 22,
    setup: `const m = await import('/src/harbour/lights/lamp-wave.ts'); m.lampWaveUniforms.uLampArrive.value = 0;
      window.__harbour.ctx.services.get('lighthouse').hold(${(95 * Math.PI / 180).toFixed(4)}); ${HIDE_UI}`,
  },
};
/** Encoder settings: inside the v1.2 day poster's byte budgets (scripts/perf/budgets.json) at about 0.5 bit per pixel. */
const AVIF = ["-s", "2", "-q", "48", "-y", "444", "-d", "8", "--ignore-exif", "--ignore-xmp", "--ignore-icc"];
/** Day 960 AVIF needs tighter chroma/quantization to stop gold reflection edges from ringing into One Scarlet (<= 0.01%). */
const AVIF_DAY_960 = ["-s", "0", "-q", "58", "-y", "444", "-d", "8", "--ignore-exif", "--ignore-xmp", "--ignore-icc"];
const WEBP = ["-quiet", "-q", "62", "-m", "6", "-sharp_yuv", "-metadata", "none"];

if (values.only && !Object.hasOwn(VARIANTS, values.only)) {
  throw new Error(`Unknown --only variant "${values.only}" (expected one of: ${Object.keys(VARIANTS).join(", ")})`);
}
const variants = Object.entries(VARIANTS).filter(([key]) => !values.only || values.only === key);
let server = null;
let base = values.base;
/** Start this checkout's dev server and wait until that server, not whatever else holds the port, answers. */
async function serveCheckout() {
  const origin = `http://localhost:${values.port}`;
  let failure = null;
  server = spawn(process.execPath, [resolve(root, "node_modules/vite/bin/vite.js"), "--port", values.port, "--strictPort"], { cwd: root, stdio: "ignore" });
  server.once("error", (error) => { failure = error; });
  const until = Date.now() + 60_000;
  for (;;) {
    if (failure || server.exitCode !== null || server.signalCode !== null || Date.now() > until) {
      throw new Error(`the dev server on ${origin} did not start (port taken? use --port or --base)`, { cause: failure });
    }
    const serving = await fetch(`${origin}/__pharosville/checkout`, { signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null); // not up yet
    if (serving && server.exitCode === null) {
      if (serving.root !== realpathSync(root)) throw new Error(`${origin} serves another checkout (${serving.root}): use --port`);
      return origin;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

const budgets = JSON.parse(readFileSync(resolve(root, "scripts/perf/budgets.json"), "utf8")).media ?? {};
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) process.once(signal, () => { server?.kill(); process.exit(code); });
try {
  if (!values["encode-only"]) base ??= await serveCheckout();
  if (values["record-snapshot"] && !values["encode-only"]) {
    execFileSync(process.execPath, [resolve(root, "scripts/perf/golden.mjs"), "--record-snapshot", resolve(snapshot), "--origin", `${base.replace(/\/$/, "")}/`],
      { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
  }
  const encoded = [];
  mkdirSync(values.masters, { recursive: true });
  for (const [, v] of variants) {
    const master = resolve(values.masters, `${v.name}-master.png`);
    const report = resolve(values.masters, `${v.name}-master.report.json`);
    if (!values["encode-only"]) {
      const url = `${base.replace(/\/$/, "")}/?t=${v.hour}&${QUERY}`;
      execFileSync(process.execPath, [resolve(root, "scripts/harbour/shot.mjs"), "--url", url, "--out", master, "--width", "1600", "--height", "1000",
        "--ready-timeout", "120", "--wait", "13500", "--seconds", "0", "--eval-wait", "400", "--json", report,
        "--eval", `(async () => { ${LANDING} ${v.setup} return { clockHour: window.__harbour.ctx.timeOfDay.clockHour, landing }; })()`,
        ...(snapshot ? ["--snapshot", resolve(snapshot)] : [])],
      { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
      const { evalResult } = JSON.parse(readFileSync(report, "utf8"));
      console.log(`${v.name}: landing ${JSON.stringify(evalResult?.landing)} at ${ASPECT}:1, clock ${evalResult?.clockHour}`);
    }
    const small = resolve(values.masters, `${v.name}-960.png`);
    execFileSync("magick", [master, "-filter", "Lanczos", "-resize", "960x600!", "-strip", small]);
    for (const [size, png] of [[1600, master], [960, small]]) {
      const out = resolve(root, `public/harbour/${v.name}-${size}`);
      const avifFlags = v.name === "poster" && size === 960 ? AVIF_DAY_960 : AVIF;
      execFileSync("avifenc", [...avifFlags, png, `${out}.avif`], { stdio: "ignore" });
      execFileSync("cwebp", [...WEBP, png, "-o", `${out}.webp`]);
      for (const ext of ["avif", "webp"]) {
        const key = `/harbour/${v.name}-${size}.${ext}`, file = `${out}.${ext}`, bytes = statSync(file).size, ceiling = budgets[key];
        const verdict = ceiling == null ? "NO BUDGET: add measured + 5 %" : bytes <= ceiling ? "fits its ceiling" : "OVER: re-budget at measured + 5 %";
        console.log(`${key}: ${bytes} B (measured + 5 % = ${Math.ceil(bytes * 1.05)}; ceiling ${ceiling ?? "none"}) ${verdict}`);
        encoded.push(file);
      }
    }
  }
  const guards = resolve(root, "scripts/harbour/check-visual-guards.mjs");
  if (encoded.length) {
    const raw = execFileSync(process.execPath, [guards, "--json", ...encoded], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const parsed = JSON.parse(raw);
    for (const r of parsed.results ?? [parsed]) {
      const lim = Math.floor(r.totalPixels * (parsed.maxScarlet ?? 0.0001));
      const ok = r.scarletPixels <= lim;
      console.log(`scarlet ${r.path.slice(root.length + 1)}: ${r.scarletPixels}/${lim} (${ok ? "ok" : "OVER"})`);
      if (!ok) process.exitCode = 1; // One Scarlet is a gate: a poster over it is not to be committed
    }
  }
} finally {
  server?.kill();
}
