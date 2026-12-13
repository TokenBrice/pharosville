import type { BufferGeometry } from "three";

// Each corner stores a dot for invisible or a letter A–G for occlusion.
export const MAX_SHADE = 6;

export function applyShade(g: BufferGeometry, baked: string) {
  const colors = g.getAttribute("color");
  if (colors.count !== baked.length || !g.index) throw Error("Quay geometry and shading disagree");
  const indices = g.index.array, keep: number[] = [];
  for (let j = 0; j < indices.length; j += 3) {
    const a = indices[j], b = indices[j + 1], c = indices[j + 2];
    if (baked[a] !== "." || baked[b] !== "." || baked[c] !== ".") keep.push(a, b, c);
  }
  for (let i = 0; i < colors.count; i++) {
    if (baked[i] === ".") continue;
    const o = (baked.charCodeAt(i) - 65) / MAX_SHADE;
    colors.setXYZ(i, colors.getX(i) * (1 - .57 * o), colors.getY(i) * (1 - .61 * o), colors.getZ(i) * (1 - .50 * o));
  }
  g.setIndex(keep);
}
