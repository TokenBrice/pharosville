import * as THREE from "three";
import type { Boat } from "../model/types";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { ALARM_SCARLET_BAND, isAlarmScarlet } from "../world/woodblock-palette";
import { pegLampsLive } from "./variants";

/**
 * Law 4 for the selection marks: as night falls a mark's linear colour eases under `ratio` × uWbLadderRef display Y
 * (÷ the press exposure the composite multiplies back): the route line on the nav-lamp rung (0.21), the kentō ring on
 * its own (0.50). Mutates and returns `c`.
 */
export function nightCapped(c: THREE.Color, ratio: number, night: number): THREE.Color {
  const y = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const cap = ratio * woodblockGlobals.uWbLadderRef.value / Math.max(woodblockGlobals.uWbExposure.value, 1e-3);
  return y > cap ? c.multiplyScalar(1 + (cap / y - 1) * Math.min(1, Math.max(0, night))) : c;
}

/** The kentō ring's brass (H 40°: outside the warm-hue guard); scarlet only on an observed active depeg (canonical One Scarlet). */
export const SELECTION_RING_BRASS = "#e6b85c";
/**
 * P2-A warning vs distress: a DEWS Alert / Warning / Danger coin without an observed depeg wears a calm brass-ochre
 * ring (H 38°: outside the warm-hue guard and the One Scarlet band), with her reefed canvas and masthead storm shapes.
 */
export const SELECTION_RING_WARNING = "#C89A4B";
const RING_SCARLET_OK = isAlarmScarlet(ALARM_SCARLET_BAND.canonicalHex);
const RING_WARNING_DEWS = new Set(["ALERT", "WARNING", "DANGER"]);
type RingTruth = Partial<Record<"stablecoins" | "pegSummary" | "stress", { state: string }>> | null | undefined;
/** One Scarlet strictly for distress: an observed active depeg on current peg sources (pegLampsLive); never DEWS alone. */
export const ringAlarm = (src: Pick<Boat, "activeDepeg" | "dews"> | undefined, truth: RingTruth): boolean =>
  RING_SCARLET_OK && !!src && src.activeDepeg && pegLampsLive(truth);
/** The ochre warning ring: DEWS Alert+ on current fleet + stress readings, and no observed depeg (that is the alarm). */
export const ringWarning = (src: Pick<Boat, "activeDepeg" | "dews"> | undefined, truth: RingTruth): boolean =>
  !!src && !ringAlarm(src, truth) && RING_WARNING_DEWS.has(src.dews ?? "") && truth?.stablecoins?.state === "current" && truth?.stress?.state === "current";

/**
 * The selection's woodblock *kentō* registration ring (VIS-UI-06): four corner *kagi* L brackets and a hairline compass
 * circle cut by radial ticks every 30° (the cardinals long), in `uColor` (brass, or One Scarlet on alarm; capped by
 * night on the CPU) inside a 1 CSS px sumi keyline. Static (reduced motion: the same picture), no halo; derivatives first.
 */
export const SELECTION_RING_FRAG = /* glsl */ `
uniform vec2 uFleetScreen;
uniform float uK;
uniform vec3 uColor;
varying vec2 vQ;
void main() {
  float r = length(vQ), px = max(fwidth(r), 1e-4), css = px * max(1.0, uFleetScreen.y);
  vec2 a = abs(vQ);
  float kagi = min(length(vec2(max(max(0.72 - a.x, a.x - 0.95), 0.0), a.y - 0.95)), length(vec2(a.x - 0.95, max(max(0.72 - a.y, a.y - 0.95), 0.0)))) - 0.9 * css;
  float q = atan(a.y, a.x), n = floor(q / 0.5236 + 0.5), major = 1.0 - step(0.5, n) * step(n, 2.5);
  float tick = length(vec2(abs(q - n * 0.5236) * r, max(max(mix(0.79, 0.68, major) - r, r - mix(0.89, 0.98, major)), 0.0))) - mix(0.45, 0.65, major) * css;
  float face = min(min(kagi, tick), abs(r - 0.84) - 0.45 * css) / px;
  float f = 1.0 - smoothstep(-0.5, 0.5, face), key = 1.0 - smoothstep(-0.5, 0.5, face - css / px);
  gl_FragColor = vec4(mix(vec3(0.003, 0.014, 0.032), uColor, f), max(f, 0.75 * key) * uK);
}`;
export const SELECTION_RING_VERT = /* glsl */ `varying vec2 vQ; void main() { vQ = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** The kentō ring's program (ink over light or dark water, preserving the scene alpha later passes read). */
export function createSelectionRingMaterial(uFleetScreen: THREE.IUniform<THREE.Vector2>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uFleetScreen, uK: { value: 0 }, uColor: { value: new THREE.Color(SELECTION_RING_BRASS) } },
    vertexShader: SELECTION_RING_VERT, fragmentShader: SELECTION_RING_FRAG,
    transparent: true, depthWrite: false, blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
}
