/**
 * The arrival (E28/E29). Analytical light always starts at its true current or neutral target (A16): nothing here
 * reads or writes the beam, the fire or the PSI sweep's phase.
 *
 *  - The drift: the live camera starts WAKE_PULLBACK further out and settles home over WAKE_MS. The pull-back is a
 *    homothety about the Pharos's lantern (its fire), so the hero holds still on screen while the harbour settles
 *    round it, on every aspect.
 *  - The beat: after the poster the decorative lamps (windows, quay lamps, pier heads, riding lights) start dark and
 *    catch outward from the Pharos between BEAT_FROM_S and BEAT_TO_S, then rest on the clock's true state
 *    (lamp-wave.ts `uLampArrive`). By day they are dark anyway, so the beat shows only at dusk and night.
 *  - Interruption: camera input on the canvas (a press, the wheel, a pan or zoom from any device) lets go of the
 *    drift and settles the beat over BEAT_SETTLE_S. Tab, search and the other keys do not touch either.
 *  - The poster's registration (E28): the CSS transform that lays the poster's hero points over the live first frame.
 */
import * as THREE from "three";
import type { CameraPreset } from "../engine/camera-rig";
import type { Engine } from "../engine/engine";
import { fitPresetToAspect, footPoints, heroPoints } from "../layout/framing";
import { defaultPresetName, toCameraPreset } from "../layout/layout-system";
import type { Vec3 } from "../layout/types";
import { lampWaveUniforms } from "../lights/lamp-wave";
import type { PosterFade, PosterRegistration } from "./poster";
import { hasDeepLink } from "../ui/place-index";
import { parseRestrikeSearch } from "@shared/lib/selection-link";

/**
 * How much further out the drift starts (distance share), about the Pharos's lantern. 8 % rather than v1.6's 12 %: a
 * dolly's parallax is the one thing a 2D poster cannot follow, and at 8 % the registered poster's ghost over the near
 * moles stays under about 19 px (p90 at 1600×1000), as the old axis pull-back's did at 12 %, with the fire held still.
 */
export const WAKE_PULLBACK = 0.08;
export const WAKE_MS = 6500;
/** E29: the decorative lamps catch outward over this window after the poster (s from the reveal). */
export const BEAT_FROM_S = 2.9;
export const BEAT_TO_S = 6;
/** E29: after canvas camera input the beat comes to the clock's true state over this long (s). */
export const BEAT_SETTLE_S = 0.4;
/**
 * P2-C the 5-second arrival: during the drift (never under reduced motion, never for automation, never with a deep link)
 * and once the fleet is ready, the overlay tags three orientation anchors one after another (watch.ts arrivalAnchors:
 * the Pharos, the largest live flagship, the Shoals or Stroll Garden), at these times (s from the reveal), and lets go
 * at ARRIVAL_END_S. Any pointer, key or wheel input ends it at once. The overlay listens for ARRIVAL_EVENT on window
 * (detail.step: 0…2, −1 = let go): an event, not an import, so the arrival stays in this chunk and the overlay in its own.
 */
export const ARRIVAL_EVENT = "pv:arrival-anchor";
export const ARRIVAL_CUES_S: readonly number[] = [0.8, 2.2, 3.6];
export const ARRIVAL_END_S = 5;
export function arrivalStepAt(t: number): number {
  if (!(t >= 0) || t >= ARRIVAL_END_S) return -1;
  let step = -1;
  for (let i = 0; i < ARRIVAL_CUES_S.length; i++) if (t >= ARRIVAL_CUES_S[i]!) step = i;
  return step;
}
const emitArrival = (step: number) => { if (typeof dispatchEvent === "function") dispatchEvent(new CustomEvent(ARRIVAL_EVENT, { detail: { step } })); };

/** E28: the hero points' weights in the poster fit (heroPoints order: the Pharos's foot and lantern first). */
const HERO_WEIGHTS = [4, 4, 1, 1, 1, 1];

export function wantsWake(engine: Engine): boolean {
  const forced = new URLSearchParams(location.search).get("wake");
  if (forced === "0") return false;
  if (engine.ctx.services.get("motion")?.reduced) return false;
  return forced === "1" || !navigator.webdriver;
}

/** The drift's fixed point: the lantern (the beam's origin), else the Pharos landmark's head, else none. */
export function wakePivot(engine: Engine): Vec3 | null {
  const lantern = engine.ctx.services.get("lighthouse")?.lanternPosition;
  if (lantern && lantern.lengthSq() > 0) return [lantern.x, lantern.y, lantern.z];
  const pharos = engine.ctx.services.get("layout")?.landmarks.find((l) => l.id === "pharos")?.position;
  return pharos ? [pharos[0], pharos[1] + 88, pharos[2]] : null;
}

/** The drift's first pose: home scaled about the pivot by 1 + WAKE_PULLBACK (about the target when there is none). */
export function wakeStart(home: CameraPreset, pivot: Vec3 | null): CameraPreset {
  const k = 1 + WAKE_PULLBACK;
  const p = pivot ?? home.target;
  return { ...home, distance: home.distance * k, target: [0, 1, 2].map((i) => p[i] + (home.target[i] - p[i]) * k) as [number, number, number] };
}

/** The beat's value at `t` s after the reveal: 0 every decorative lamp dark … 1 the clock's true state. */
export function beatAt(t: number): number {
  return Math.min(1, Math.max(0, (t - BEAT_FROM_S) / (BEAT_TO_S - BEAT_FROM_S)));
}

/**
 * Arrival arbitration: a pending subject link (`?sel=`, or the `?coin=` / `?ship=` / `?chain=` / `?place=` aliases)
 * owns the camera at the reveal. The poster then crossfades straight into the subject's swoop; the drift would only
 * fight it (whichever glide started second would win). The lamp beat is light, not camera, and still plays.
 */
export function wakeDrifts(loc: { search: string; hash: string } = location): boolean {
  return !hasDeepLink(loc) && !parseRestrikeSearch(loc.search);
}

/**
 * Start the wake now (call just before the poster crossfade). Returns a cleanup that leaves the true state.
 * `drift: false` (a deep link is pending, or the camera is already flying to a subject) keeps the beat only.
 */
export function startWake(engine: Engine, wake: { drift?: boolean; anchors?: boolean } = {}): () => void {
  const { rig, services, renderer } = engine.ctx;
  // a subject flight already under way (the link resolved before the reveal) keeps the camera as well
  const drift = (wake.drift ?? wakeDrifts()) && !rig.gliding;
  if (drift) {
    const home: CameraPreset = {
      target: [rig.target.x, rig.target.y, rig.target.z], distance: rig.distance,
      fovDeg: rig.camera.fov, pitchDeg: (rig.pitch * 180) / Math.PI, yawDeg: (rig.yaw * 180) / Math.PI,
    };
    rig.applyPreset(wakeStart(home, wakePivot(engine)), true);
    rig.glideTo(home, { ms: WAKE_MS, lift: 0 });
  }
  const arrive = lampWaveUniforms.uLampArrive;
  arrive.value = 0;

  const epoch = rig.inputEpoch, stops = rig.stopEpoch;
  const t0 = performance.now();
  let raf = 0;
  let drifting = drift;
  let done = false;
  let settle: { at: number; from: number } | null = null;
  const canvas = renderer.domElement;
  // P2-C the arrival's anchors: only with the drift and a ready fleet; any input lets go of them at once
  let cue = wake.anchors && drift ? -1 : null;
  const endCues = () => {
    if (cue === null) return;
    const shown = cue >= 0;
    cue = null;
    removeEventListener("pointerdown", endCues, cueOpts); removeEventListener("keydown", endCues, cueOpts); removeEventListener("wheel", endCues, cueOpts);
    if (shown) emitArrival(-1);
  };
  const cueOpts = { capture: true, passive: true } as const;
  if (cue !== null) { addEventListener("pointerdown", endCues, cueOpts); addEventListener("keydown", endCues, cueOpts); addEventListener("wheel", endCues, cueOpts); }
  /** Camera input: the visitor takes the camera (the drift lets go) and the beat settles, never cuts. */
  const interrupt = (letGo: boolean) => {
    if (drifting) { drifting = false; if (letGo) rig.cancelGlide(); }
    if (!settle && arrive.value < 1) settle = { at: performance.now(), from: arrive.value };
  };
  const onInput = () => interrupt(true);
  const opts = { capture: true, passive: true } as const;
  canvas.addEventListener("pointerdown", onInput, opts);
  canvas.addEventListener("wheel", onInput, opts);
  const finish = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    arrive.value = 1;
    endCues();
    canvas.removeEventListener("pointerdown", onInput, opts);
    canvas.removeEventListener("wheel", onInput, opts);
    offMotion();
  };
  // reduced motion (the OS or Still world) mid-arrival: the drift stops where it stands and the lamps cut to the clock
  const offMotion = services.get("motion")?.subscribe((reduced) => { if (reduced) { if (drifting) rig.cancelGlide(); drifting = false; finish(); } }) ?? (() => undefined);
  const step = () => {
    const now = performance.now();
    // camera input, or any other owner stopping the camera (Back / Forward, Stop), lets go of the drift
    if (drifting && (rig.inputEpoch !== epoch || rig.stopEpoch !== stops)) interrupt(false);
    if (drifting && now - t0 >= WAKE_MS) drifting = false;
    if (cue !== null) {
      // the drift let go (camera input, Back, Stop, its end): so do the anchors
      const t = (now - t0) / 1000;
      if (!drifting || t >= ARRIVAL_END_S) endCues();
      else { const step = arrivalStepAt(t); if (step > cue) { cue = step; emitArrival(step); } }
    }
    arrive.value = settle ? Math.min(1, settle.from + ((1 - settle.from) * (now - settle.at)) / (BEAT_SETTLE_S * 1000)) : beatAt((now - t0) / 1000);
    if (!drifting && arrive.value >= 1) { finish(); return; }
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return finish;
}

const posterCam = new THREE.PerspectiveCamera();
const v = new THREE.Vector3();

/** A preset's camera, as the rig would place it (camera-rig.ts sync), at `aspect`. */
function placeCamera(p: CameraPreset, aspect: number, cam: THREE.PerspectiveCamera): THREE.PerspectiveCamera {
  const yaw = THREE.MathUtils.degToRad(p.yawDeg), pitch = THREE.MathUtils.degToRad(p.pitchDeg), cp = Math.cos(pitch);
  cam.fov = p.fovDeg; cam.aspect = aspect; cam.near = Math.max(1, p.distance * 0.05); cam.far = p.distance * 12;
  cam.updateProjectionMatrix();
  cam.position.set(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp).multiplyScalar(p.distance).add(v.set(...p.target));
  cam.lookAt(v.set(...p.target));
  cam.updateMatrixWorld(true);
  return cam;
}

/**
 * The weighted least-squares similarity (one scale, a translation) taking points `from` onto points `to`;
 * null when it is degenerate.
 */
export function fitSimilarity(from: ReadonlyArray<[number, number]>, to: ReadonlyArray<[number, number]>, weights: readonly number[]): { s: number; x: number; y: number } | null {
  let w = 0, fx = 0, fy = 0, tx = 0, ty = 0;
  for (let i = 0; i < from.length; i++) { const k = weights[i] ?? 1; w += k; fx += k * from[i][0]; fy += k * from[i][1]; tx += k * to[i][0]; ty += k * to[i][1]; }
  if (from.length < 2 || w <= 0) return null;
  fx /= w; fy /= w; tx /= w; ty /= w;
  let num = 0, den = 0;
  for (let i = 0; i < from.length; i++) {
    const k = weights[i] ?? 1, ax = from[i][0] - fx, ay = from[i][1] - fy;
    num += k * (ax * (to[i][0] - tx) + ay * (to[i][1] - ty));
    den += k * (ax * ax + ay * ay);
  }
  const s = num / den;
  return Number.isFinite(s) && s > 0 ? { s, x: tx - s * fx, y: ty - s * fy } : null;
}

/**
 * E28: the CSS transform (px; origin at the poster box's top-left) that lays the poster's hero points (the poster is
 * the landing (home) frame at the image's own aspect, scripts/harbour/render-posters.mjs) over where the live camera
 * draws them now. `box` is the poster element's box (it may run past the window, arrival-shell.css); the image covers it.
 */
export function posterRegistration(engine: Engine, box: { left: number; top: number; width: number; height: number }, image = { width: 1600, height: 1000 }): PosterRegistration | null {
  const { ctx } = engine, layout = ctx.services.get("layout");
  if (!layout || !(box.width > 0 && box.height > 0 && image.width > 0 && image.height > 0)) return null;
  const preset = layout.camera.presets[defaultPresetName(layout)];
  if (!preset) return null;
  // The poster is the live landing at the image's own aspect, i.e. the preset as layout-system's home() refits it
  // (on the v3 archipelago fitPresetToAspect refits at every aspect: at 16:10 it stands ~58 m further west and ~10 m
  // further out than the raw preset). Projecting through the raw preset put the poster's hero ~200 px (at 1600 wide)
  // left of where the key art draws it, and the settle dragged the poster's tower that far off the live one.
  const hero = heroPoints(layout), aspect = image.width / image.height;
  const poster = placeCamera(fitPresetToAspect(toCameraPreset(preset), aspect, hero, footPoints(layout)), aspect, posterCam);
  const live = ctx.camera, canvas = ctx.renderer.domElement.getBoundingClientRect();
  live.updateMatrixWorld(true);
  const c = Math.max(box.width / image.width, box.height / image.height);
  const ox = (box.width - image.width * c) / 2, oy = (box.height - image.height * c) / 2;
  const from: Array<[number, number]> = [], to: Array<[number, number]> = [], weights: number[] = [];
  hero.forEach((p, i) => {
    v.set(...p).project(poster);
    if (Math.abs(v.z) > 1) return;
    const e: [number, number] = [ox + ((v.x + 1) / 2) * image.width * c, oy + ((1 - v.y) / 2) * image.height * c];
    v.set(...p).project(live);
    if (Math.abs(v.z) > 1) return;
    from.push(e);
    to.push([canvas.left - box.left + ((v.x + 1) / 2) * canvas.width, canvas.top - box.top + ((1 - v.y) / 2) * canvas.height]);
    weights.push(HERO_WEIGHTS[i] ?? 1);
  });
  const fit = fitSimilarity(from, to, weights);
  // a degenerate or wild fit (a hidden canvas, a camera somewhere else entirely) keeps the plain fade
  return fit && fit.s > 0.25 && fit.s < 4 ? fit : null;
}

/**
 * E28: how the poster leaves. Reduced motion: opacity only. Otherwise it settles onto the live harbour (registration)
 * and, when it is the day key art over a dusk or night harbour, dims toward night (brightness 0.4, saturation 0.6 at
 * full night) in step with its fade; the night key art needs no dip.
 */
export function arrivalFade(engine: Engine): PosterFade {
  const reduced = engine.ctx.services.get("motion")?.reduced ?? false;
  const poster = document.getElementById("pv-poster");
  if (reduced || !poster) return { reduced };
  const img = poster.querySelector("img");
  const night = document.documentElement.getAttribute("data-pv-hour") === "night";
  return {
    register: posterRegistration(engine, poster.getBoundingClientRect(), { width: img?.naturalWidth || 1600, height: img?.naturalHeight || 1000 }),
    dip: night ? 0 : engine.ctx.uniforms.uNight.value,
  };
}
