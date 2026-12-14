/**
 * v3 woodblock Atlas glyph floor (Phase 3A). At the Atlas altitude (~1,280 m, 58° pitch) a skiff is 2–4 px of
 * smudge. With the woodblock press on, every live hull swells about her own waterline origin (midships on the
 * waterline, the kit frame's origin) as the camera climbs to the Atlas, so the Far Ports and the outer islands print
 * as a clean graphic sail + hull glyph of at least ATLAS_GLYPH_MIN_PX CSS px instead of a speck.
 *
 * The swell rides the hull's batch matrix (fleet-system), so her flags, storm signals, lamps, picking sphere and
 * sail reflection all follow her; no v2 program changes. Decorative only: it never encodes a reading.
 *
 *   - 1.0 at Passage and Waterline (uAtlasMix 0), easing in with the Atlas mix (ATLAS_GLYPH_RAMP);
 *   - class peaks: ~1.85–2.3× for medium, small, boat and skiff hulls, 1.35× for large hulls and flagships, lifted
 *     toward the px floor for a hull still under ATLAS_GLYPH_MIN_PX on screen (never past ATLAS_GLYPH_MAX);
 *   - clamped by her neighbours (GlyphSpacing): two swollen hulls never fill more than ATLAS_GLYPH_GAP of the
 *     water between their centres, so a dense slip row prints as a crisp rank of glyphs, not overlapping mud.
 */
import type { HullClass } from "../layout/types";

/** Peak Atlas swell by hull class (x LOA, at uAtlasMix = 1). */
export const ATLAS_GLYPH_PEAK: Readonly<Record<HullClass, number>> = {
  flagship: 1.35, large: 1.35, medium: 1.85, small: 2.05, boat: 2.2, skiff: 2.3,
};
/** Hard ceiling of the swell, whatever the px floor asks. */
export const ATLAS_GLYPH_MAX = 2.4;
/** The glyph floor: a hull's length on screen (CSS px) the swell reaches for at full Atlas. */
export const ATLAS_GLYPH_MIN_PX = 9;
/** uAtlasMix over which the swell eases in (0 below, full above). */
export const ATLAS_GLYPH_RAMP: readonly [number, number] = [0.08, 0.92];
/** Share of the water between two hull centres their swollen footprints may fill. */
export const ATLAS_GLYPH_GAP = 0.9;
/** Neighbour reach (m) of the spacing clamp: past it two hulls cannot meet at ATLAS_GLYPH_MAX. */
export const ATLAS_GLYPH_REACH = 40;
/** Extra horizontal broadening of the sail cloth about its mast at full Atlas (shaders/woodblock-fleet.ts). */
export const ATLAS_SAIL_BROADEN = 0.2;
/**
 * Share of the distance haze (world/aerial.ts) an Atlas-enlarged sail is exempt from at full Atlas (woodblock program
 * only; eased in with ATLAS_GLYPH_RAMP), so the brand cloth is not washed out to the haze at altitude.
 */
export const ATLAS_SAIL_HAZE_KEEP = 0.45;
/** A hull under way whose glyph swell exceeds this keeps her brand pennant flying at the Atlas (fleet-system). */
export const ATLAS_PENNANT_GLYPH = 1.05;

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 0 at Passage / Waterline … 1 at full Atlas: how much of the glyph swell is in. */
export function atlasGlyphK(atlasMix: number): number {
  return smooth(ATLAS_GLYPH_RAMP[0], ATLAS_GLYPH_RAMP[1], atlasMix);
}

/**
 * A hull's full-Atlas swell: her class peak, raised toward the px floor when `pxPerM` (CSS px per metre at her)
 * would leave her LOA under ATLAS_GLYPH_MIN_PX, never past ATLAS_GLYPH_MAX. Unknown classes take a class by size.
 */
export function atlasGlyphPeak(hullClass: string, loa: number, pxPerM = Infinity): number {
  const base = Object.hasOwn(ATLAS_GLYPH_PEAK, hullClass) ? ATLAS_GLYPH_PEAK[hullClass as HullClass] : loa >= 16 ? 1.35 : 2.05;
  const floor = Number.isFinite(pxPerM) && pxPerM > 0 && loa > 0 ? ATLAS_GLYPH_MIN_PX / (loa * pxPerM) : 0;
  return Math.min(ATLAS_GLYPH_MAX, Math.max(base, Math.min(floor, ATLAS_GLYPH_MAX)));
}

/**
 * The live swell: 1 with the press off (v2) or at Passage / Waterline, rising monotonically with the Atlas mix to
 * `peak`, never past `cap` (the spacing clamp) and never below 1 (a crowded hull keeps her true size).
 */
export function atlasGlyphScale(atlasMix: number, peak: number, cap = Infinity, woodblock = true): number {
  if (!woodblock) return 1;
  const k = atlasGlyphK(atlasMix);
  if (k <= 0) return 1;
  return Math.max(1, Math.min(1 + (Math.max(1, peak) - 1) * k, cap));
}

/** Half a hull's footprint along unit (dx, dz): the support of her LOA × beam rectangle at heading h (bow = (sin h, cos h)). */
export function footprintHalf(dx: number, dz: number, heading: number, loa: number, beam: number): number {
  const fx = Math.sin(heading), fz = Math.cos(heading);
  return 0.5 * (Math.abs(dx * fx + dz * fz) * loa + Math.abs(dx * fz - dz * fx) * beam);
}

/**
 * The spacing clamp: for each hull the largest swell at which she and any neighbour (both at that swell) still
 * leave (1 - ATLAS_GLYPH_GAP) of the water between them clear along the line of their centres (a separating axis
 * of their footprints). Hulls already closer than that keep 1. One uniform grid (cell = reach), reused per frame.
 */
export class GlyphSpacing {
  private readonly head = new Map<number, number>();
  private next = new Int32Array(0);
  private cell = new Int32Array(0);

  constructor(readonly reach = ATLAS_GLYPH_REACH, readonly gap = ATLAS_GLYPH_GAP) {}

  /** Fills `out[0 .. n)` with each hull's cap (≥ 1, Infinity when alone). Hulls with `skip[i]` neither cap nor are capped. */
  caps(n: number, x: ArrayLike<number>, z: ArrayLike<number>, heading: ArrayLike<number>, loa: ArrayLike<number>, beam: ArrayLike<number>,
    out: Float32Array, skip?: ArrayLike<number>): Float32Array {
    if (this.next.length < n) { this.next = new Int32Array(Math.ceil(n * 1.5)); this.cell = new Int32Array(Math.ceil(n * 1.5) * 2); }
    const head = this.head, next = this.next, cell = this.cell, r = this.reach;
    head.clear();
    const key = (cx: number, cz: number) => cx * 100003 + cz;
    for (let i = 0; i < n; i++) {
      out[i] = Infinity;
      if (skip?.[i]) continue;
      const cx = Math.floor(x[i] / r), cz = Math.floor(z[i] / r), k = key(cx, cz);
      cell[i * 2] = cx; cell[i * 2 + 1] = cz;
      next[i] = head.get(k) ?? -1;
      head.set(k, i);
    }
    for (let i = 0; i < n; i++) {
      if (skip?.[i]) continue;
      let cap = Infinity;
      const cx = cell[i * 2], cz = cell[i * 2 + 1];
      for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) {
        for (let j = head.get(key(cx + ox, cz + oz)) ?? -1; j >= 0; j = next[j]) {
          if (j === i) continue;
          const dx = x[j] - x[i], dz = z[j] - z[i], d = Math.hypot(dx, dz);
          if (d >= r) continue;
          if (d < 1e-3) { cap = 1; continue; }
          const ux = dx / d, uz = dz / d;
          const half = footprintHalf(ux, uz, heading[i], loa[i], beam[i]) + footprintHalf(ux, uz, heading[j], loa[j], beam[j]);
          if (half > 1e-6) cap = Math.min(cap, (this.gap * d) / half);
        }
      }
      out[i] = Math.max(1, cap);
    }
    return out;
  }
}
