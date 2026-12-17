/**
 * P3-03 the beam crossing: when the rotating Pharos beam next sweeps past the viewer (pure, read-only; nothing here
 * writes the beam). The audio's Pharos breath (D3–A3–D4–A4) and the Awakening hanko landing time their cadence to it.
 *
 * The same math as beam-system.ts: the lighthouse service's heading h (layout convention: the beam points along
 * (sin h, 0, cos h)) advances by 2π / period each second, and the beam faces the camera (`c0 = 1`, the mirror glint and
 * the sea's sweep) when h equals the bearing from the lantern to the camera, atan2(dx, dz).
 */
import type { LighthouseService } from "../world/lighthouse-system";

/** A world point read on the ground plane (a camera position, a lantern). */
export interface GroundPoint { readonly x: number; readonly z: number }

/** The beam's sweep as sampled at `atSec` (seconds on the caller's clock). */
export interface BeamSweep {
  /** The lantern (fire / mirror centre), world x, z. */
  readonly lantern: GroundPoint;
  /** Beam heading (rad, layout convention) at `atSec`. */
  readonly heading: number;
  readonly atSec: number;
  /** Seconds per revolution (the PSI rhythm). */
  readonly period: number;
  /** Lantern level 0..1: banked (≤ 0.5) means no sweep to cross. */
  readonly litLevel: number;
  /** Reduced motion holds the beam still (lighthouse `hold`): no crossing. */
  readonly held?: boolean;
}

const TAU = Math.PI * 2;

/** The beam heading (rad, layout convention) that faces `cam` from the lantern. */
export function beamCrossingAzimuth(cam: GroundPoint, lantern: GroundPoint): number {
  return Math.atan2(cam.x - lantern.x, cam.z - lantern.z);
}

/**
 * Seconds (≥ 0, < one period) from `nowSec` until the beam next sweeps past the camera's bearing; null while it does
 * not sweep: no beam, banked / unlit, held or under reduced motion, or a camera on the lantern's own axis.
 */
export function nextCrossingSec(cam: GroundPoint, nowSec: number, beam: BeamSweep | null, reduced = false): number | null {
  if (!beam || reduced || beam.held || !(beam.litLevel > 0.5) || !(beam.period > 0) || !Number.isFinite(nowSec)) return null;
  if (Math.hypot(cam.x - beam.lantern.x, cam.z - beam.lantern.z) < 1e-6) return null;
  const rate = TAU / beam.period;
  const h = beam.heading + (nowSec - beam.atSec) * rate;
  const gap = (((beamCrossingAzimuth(cam, beam.lantern) - h) % TAU) + TAU) % TAU;
  return gap / rate;
}

/** The sweep as the lighthouse service shows it now (`nowSec` stamps it); null without a service. */
export function beamSweepOf(lighthouse: LighthouseService | null | undefined, nowSec: number, held = false): BeamSweep | null {
  if (!lighthouse) return null;
  const p = lighthouse.lanternPosition;
  return { lantern: { x: p.x, z: p.z }, heading: lighthouse.sweepAngle(), atSec: nowSec, period: lighthouse.period, litLevel: lighthouse.litLevel, held };
}
