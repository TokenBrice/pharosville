import type { PickHit } from "./services";

/** The guide stop that explains a selection (the panel's "How to read this"), or null. */
export function guideStopFor(hit: PickHit): number | null {
  if (hit.kind === "boat" || hit.kind === "harbour") return 1;
  if (hit.kind !== "landmark") return null;
  return hit.id === "pharos" || hit.id === "chartroom" ? 0
    : hit.id === "far-ports" || hit.id === "the-roads" || hit.id === "registry" || hit.id === "warehouse" || hit.id === "reserve-anchorage" ? 1
      : hit.id === "shoals" ? 2 : hit.id === "storm-mast" ? 3 : hit.id === "keeperslog" ? 4 : null;
}
