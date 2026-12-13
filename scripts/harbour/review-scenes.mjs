#!/usr/bin/env node
/** Fixed viewpoints for art review. Every frame still goes through the GPU, identity and lock checks in shot.mjs. */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  base: { type: "string", default: "http://localhost:5173/" },
  out: { type: "string", default: "outputs/harbour-review" },
  quality: { type: "string", default: "high" },
  season: { type: "string", default: "summer" },
  snapshot: { type: "string" },
  only: { type: "string" },
} });
const shot = fileURLToPath(new URL("./shot.mjs", import.meta.url));
const quay = { target: [-86, 5, -133], distance: 214 };
const pond = { target: [-140, 18.2, 96], distance: 95, pitchDeg: 35, yawDeg: 48 };
const sets = {
  garden: [
    [18.5, "heart"], [15.5, "heart", pond], [22, "heart", pond],
    [12, "heart", { target: [-146, 19, 62], distance: 279, pitchDeg: 24, yawDeg: 55 }],
    [15.5, "heart", { target: [-56, 6, -109], distance: 94, pitchDeg: 24, yawDeg: 64 }],
    [18.5, "heart", { target: [-69, 20, -167], distance: 229, pitchDeg: 19, yawDeg: 45 }],
    [18.5, "heart", { target: [-105, 33, -100], distance: 496, pitchDeg: 14, yawDeg: 45 }],
    [6.5, "heart", { target: [-200, 43, -82], distance: 335, pitchDeg: 12, yawDeg: 45 }],
  ],
  light: [[12, "heart"], [12, "overview"], [18.5, "heart", quay], [22, "heart"], [6.5, "heart"], [18.5, "heart"], [22, "heart", quay]],
  stale: [1000, 150, 650, 1000].map((distance) => [22, "heart", { distance }]),
};
if (values.only && !Object.hasOwn(sets, values.only)) throw Error("--only must be garden, light or stale");
if (!["high", "medium", "low"].includes(values.quality)) throw Error("Unknown quality tier");
if (!["spring", "summer", "autumn", "winter"].includes(values.season)) throw Error("Unknown season");

// Serialized by the capture harness. Don't close over the Node process.
async function frame(frames, stale) {
  const engine = window.__harbour.ctx;
  const presets = engine.services.get("layout").camera.presets;
  const [hour, preset, overrides] = frames[window.__captureFrameIndex];
  if (!stale) document.querySelectorAll(".hb-ui").forEach((el) => { el.style.visibility = "hidden"; });
  engine.services.get("lighthouse").hold(3.49);
  engine.timeOfDay.setHour(hour);
  engine.rig.applyPreset({ ...presets[preset], ...overrides }, true);
  await new Promise((done) => setTimeout(done, 2200));
  const effects = engine.composer.passes.filter((pass) => pass.name === "EffectPass");
  if (!effects.length) throw Error("No depth effects to verify");
  for (const pass of effects) {
    const u = pass.fullscreenMaterial.uniforms;
    if (u.cameraNear.value !== engine.camera.near || u.cameraFar.value !== engine.camera.far) {
      throw Error("Postprocessing clip range is stale at " + engine.rig.distance);
    }
  }
}

mkdirSync(values.out, { recursive: true });
for (const [key, frames] of Object.entries(sets)) {
  if (values.only && values.only !== key) continue;
  const url = new URL(values.base);
  url.search = new URLSearchParams({ t: String(frames[0][0]), season: values.season, quality: values.quality,
    skyT0: "0", motion: "reduce", ...(key === "stale" ? { stale: "1" } : {}) }).toString();
  const stem = resolve(values.out, key);
  execFileSync(process.execPath, [shot, "--url", url.href, "--out", stem + ".png", "--json", stem + ".json",
    "--width", "1600", "--height", "1000", "--seconds", "0", "--wait", "13500",
    "--frame-eval", `(${frame.toString()})(${JSON.stringify(frames)},${key === "stale"})`,
    "--burst", String(frames.length - 1), "--interval", "480",
    ...(values.snapshot ? ["--snapshot", resolve(values.snapshot)] : [])],
  { stdio: "inherit", env: { ...process.env, HARBOUR_HEADED: "0" } });
}
