/**
 * The legacy (v1/v2 layout) grade: tilt-shift → bloom → AgX → vignette, one merged EffectPass. The v3 archipelago prints
 * through the woodblock press (PostChain.enableWoodblock) and never loads this chunk: Engine.initialize installs it, via
 * PostChain.ensureLegacy, right before seal() and only when no press was installed. Its passes and programs are exactly
 * what the constructor used to build eagerly, so a v2 chain is unchanged.
 */
import * as THREE from "three";
import {
  EffectPass, KernelSize, TiltShiftEffect, ToneMappingEffect, ToneMappingMode, VignetteEffect, type BloomEffect,
} from "postprocessing";
import type { CameraRig } from "./camera-rig";

/** E08: NDC margin kept sharp beyond the lantern and the docked rows; the soft zone's opacity cap. */
export const TILT_MARGIN = 0.05;
export const TILT_OPACITY = 0.35;
const bandDir = new THREE.Vector3(), bandP = new THREE.Vector3();

/**
 * E08 overview focus (O2-I13, O1-I10): the tilt-shift's sharp band, NDC y (−1 bottom … 1 top), spanning the Pharos
 * lantern and the docked rows' screen extent plus TILT_MARGIN. The rows lie on one level, so their screen extremes
 * are the rows nearest and farthest along the view's ground direction: two projections whatever the pan or zoom.
 * Writes out.lo/out.hi; false when a projection is not finite (the caller keeps its previous band).
 */
export function tiltBand(camera: THREE.Camera, lantern: THREE.Vector3, dock: readonly THREE.Vector3[], out: { lo: number; hi: number }): boolean {
  const f = camera.getWorldDirection(bandDir), c = camera.position;
  let near = lantern, far = lantern, sMin = Infinity, sMax = -Infinity;
  for (const p of dock) {
    const s = (p.x - c.x) * f.x + (p.z - c.z) * f.z;
    if (s < sMin) { sMin = s; near = p; }
    if (s > sMax) { sMax = s; far = p; }
  }
  const yl = bandP.copy(lantern).project(camera).y, yn = bandP.copy(near).project(camera).y, yf = bandP.copy(far).project(camera).y;
  const lo = Math.min(yl, yn, yf) - TILT_MARGIN, hi = Math.max(yl, yn, yf) + TILT_MARGIN;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
  out.lo = lo; out.hi = hi;
  return true;
}

/** The PostChain fields the legacy grade reads each frame (the layout system writes them; lights read tiltNear/Far). */
export interface LegacyFocus {
  readonly tiltNear: number;
  readonly tiltFar: number;
  readonly tiltShiftEnabled: boolean;
  readonly tiltFocus: [THREE.Vector3, THREE.Vector3] | null;
  readonly tiltDock: readonly THREE.Vector3[];
}

export class LegacyGrade {
  readonly tiltShift: TiltShiftEffect;
  readonly toneMapping: ToneMappingEffect;
  readonly vignette: VignetteEffect;
  /** tilt-shift → bloom → AgX → vignette: the v2 main pass. */
  readonly pass: EffectPass;
  private readonly focusV = new THREE.Vector3();
  private readonly band = { lo: 0, hi: 0 };

  constructor(camera: THREE.PerspectiveCamera, bloom: BloomEffect) {
    this.tiltShift = new TiltShiftEffect({ focusArea: 0.6, feather: 0.38, offset: 0.06, kernelSize: KernelSize.MEDIUM, resolutionScale: 0.5 });
    this.tiltShift.blendMode.opacity.value = 0;
    this.toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.AGX });
    this.vignette = new VignetteEffect({ offset: 0.30, darkness: 0.36 });
    // the tilt-shift blur pass runs even at opacity 0: skip it while the effect is faded out (heart/close)
    const tiltUpdate = this.tiltShift.update.bind(this.tiltShift);
    this.tiltShift.update = (r, input, dt) => { if (this.tiltShift.blendMode.opacity.value > 0.002) tiltUpdate(r, input, dt); };
    this.pass = new EffectPass(camera, this.tiltShift, bloom, this.toneMapping, this.vignette);
  }

  /** The tilt blur's own program and target (the chain compiles it with the other post programs at boot). */
  get tiltBlur(): { pass: TiltShiftEffect["blurPass"]; target: THREE.WebGLRenderTarget } {
    const pass = this.tiltShift.blurPass as TiltShiftEffect["blurPass"] & { renderTargetA: THREE.WebGLRenderTarget };
    return { pass, target: pass.renderTargetA };
  }

  /** Per frame: the opt-in overview tilt-shift (Decision A3: off by default) and the zoom-tracking vignette. */
  update(focus: LegacyFocus, rig: CameraRig, camera: THREE.Camera): void {
    const tilt = this.tiltShift;
    // Tilt-shift: opt-in miniature cue at overview zoom (off by default, Decision A3); z still drives vignette.
    const z = THREE.MathUtils.smoothstep(rig.distance, focus.tiltNear, focus.tiltFar);
    tilt.blendMode.opacity.value = focus.tiltShiftEnabled ? z * TILT_OPACITY : 0;
    if (focus.tiltShiftEnabled) {
      tilt.focusArea = THREE.MathUtils.lerp(0.75, 0.58, z);
      if (focus.tiltFocus && z > 0 && focus.tiltDock.length > 0 && tiltBand(camera, focus.tiltFocus[1], focus.tiltDock, this.band)) {
        // E08: the sharp row is the harbour itself, lantern to docked rows; the miniature softness keeps the frame edges
        tilt.offset = (this.band.lo + this.band.hi) * 0.5;
        tilt.focusArea = (this.band.hi - this.band.lo) * 0.5 + tilt.feather;
      } else if (focus.tiltFocus && z > 0) {
        // tower mid-height and lantern in NDC y (tilt-shift space is -1 bottom … 1 top); keep the lantern inside the
        // sharp row, never drop the band below its old place (the harbour below stays in the soft fall-off)
        const yb = this.focusV.copy(focus.tiltFocus[0]).project(camera).y;
        const yt = this.focusV.copy(focus.tiltFocus[1]).project(camera).y;
        const sharp = tilt.focusArea - tilt.feather;
        const want = Math.max((yb + yt) * 0.5, yt - sharp - 0.06);
        tilt.offset = THREE.MathUtils.clamp(Number.isFinite(want) ? want : 0.06, 0.06, 0.5);
      }
    }
    this.vignette.darkness = 0.32 + 0.12 * z;
  }
}
