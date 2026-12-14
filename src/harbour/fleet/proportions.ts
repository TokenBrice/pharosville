import { hash01 } from "./variants";

/**
 * v3 per-coin proportion variance (decorative, by id): her mast height and beam each trimmed by up to
 * HULL_PROPORTION_VARIANCE (a 5 % spread). Only ever trimmed, never grown, so she stays inside the air draft the sim
 * plans under bridges (sim/hull-air-drafts.json masthead_m) and the beam its separation and berths are built for;
 * her LOA is untouched, so the D9 size ladder (by LOA) holds, and the trimmed mast of one class still out-tops the
 * full mast of the class below. (Kept out of variants.ts: that file is a sim-seed generator source.)
 */
export const HULL_PROPORTION_VARIANCE = 0.05;
export function hullProportions(id: string): { mast: number; beam: number } {
  return { mast: 1 - HULL_PROPORTION_VARIANCE * hash01(`${id}#mast-h`), beam: 1 - HULL_PROPORTION_VARIANCE * hash01(`${id}#beam`) };
}
