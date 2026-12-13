import type { Mesh } from "three";
import type { LightsService } from "../../lights/lights-service";
import { applyShade } from "./apply";
import { quayShapes } from "./quay-shapes";
import shade from "./quay-shade.json";

export function buildQuay(lamps?: LightsService): Mesh[] {
  const { k, glass, lights } = quayShapes(shade.plan);
  const street = k.mesh("island_quay_opaque");
  applyShade(street.geometry, shade.baked);
  // These three occupied panes follow the lamp wave without the town's random occupancy mask.
  const panes = glass.mesh("island_quay_glass", "lamp");
  for (const { kind, position } of lights) lamps?.add(kind, position);
  return [street, panes];
}
