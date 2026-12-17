export type V3 = [number, number, number];

const FACES = [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]] as const;

/** Axis-aligned solid boxes as a flat triangle soup (two triangles per face, all six faces). */
export function boxesSoup(...list: Array<[V3, V3]>): Float32Array {
  const out: number[] = [];
  for (const [[x0, y0, z0], [x1, y1, z1]] of list) {
    const c: V3[] = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    for (const [a, b, cc, d] of FACES) out.push(...c[a], ...c[b], ...c[cc], ...c[a], ...c[cc], ...c[d]);
  }
  return new Float32Array(out);
}
