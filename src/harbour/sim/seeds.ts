import hulls from "./hull-footprints.json";
import airDrafts from "./hull-air-drafts.json";
import type { HarbourLayout } from "../layout/types";
import type { CoastGrid } from "./obstacles";
import type { OutingSeed } from "./outings";
import type { RepLeg } from "./plan-core";

/** Bump when geometry/timing/outing semantics change, then run build-sim-seeds.mjs. 6: overflow searches always preserve hull clearance. */
export const SIM_SEED_VERSION = 6;
/**
 * v3 archipelago layouts: their own seed identity (multi-island coast, lanesV3, bridge air drafts and
 * conflict-zone reservations), never mixed with a v1/v2 seed. Bump with any v3 routing/planning change.
 */
export const SIM_SEED_VERSION_V3 = 7;

/** The seed version a layout's seeds carry. */
export function simSeedVersion(layout: Pick<HarbourLayout, "version" | "islands">): number {
  return layout.version === 3 && !!layout.islands?.length ? SIM_SEED_VERSION_V3 : SIM_SEED_VERSION;
}
export interface SimSeeds {
  version: number;
  key: string;
  algorithms: string;
  /** Transitive generator source inputs; parity tests reject a stale generated asset. */
  sources: string[];
  legs: Array<[string, RepLeg]>;
  outings: OutingSeed;
}

/** Computed once in the planning worker, never in a frame or on the main thread. */
export async function simSeedKey(layout: HarbourLayout, coast: CoastGrid | null): Promise<string> {
  const digest = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)), (b) => b.toString(16).padStart(2, "0")).join("");
  const coastKey = coast ? await digest(coast.data) : null;
  const version = simSeedVersion(layout);
  // (v1/v2: byte-identical to the original key; v3 also keys the measured air drafts its bridge checks use)
  if (version === SIM_SEED_VERSION) return digest(new TextEncoder().encode(JSON.stringify([SIM_SEED_VERSION, hulls, layout, coast && [coast.size, coast.bounds, coastKey]])));
  return digest(new TextEncoder().encode(JSON.stringify([version, hulls, airDrafts, layout, coast && [coast.size, coast.bounds, coastKey]])));
}

export async function matchingSeeds(seed: SimSeeds, layout: HarbourLayout, coast: CoastGrid | null): Promise<boolean> {
  return seed.version === simSeedVersion(layout) && seed.key === await simSeedKey(layout, coast);
}
