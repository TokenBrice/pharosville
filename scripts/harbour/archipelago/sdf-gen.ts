import { join } from "node:path";
import sharp from "sharp";
import type { PolygonV3, Vec2 } from "../../../src/harbour/layout/types";
import { distanceTransform, SDF_DEPTH_RANGE, shoreEnclosure, stylisedDepth } from "../../../src/harbour/ocean/sea-sdf";
import type { CoastGrid } from "../../../src/harbour/sim/obstacles";
import { REEF_STACKS, reefStackOutline, strip, type World } from "./world";

export const SIZE = 2048, FAIR = 512;
const span = 1536;
const byte = (n: number) => Math.max(0, Math.min(255, Math.round(255 * n)));

// Even-odd scan conversion at texel centres. Pair crossings per polygon so
// a hole cannot erase another solid. Image row zero is +Z (bake_sdf.py).
export function raster(polygons: PolygonV3[], n: number, mask = new Uint8Array(n * n)) {
  for (const { outer, holes } of polygons) {
    const rows = new Map<number, number[]>();
    for (const ring of [outer, ...holes]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        const y0 = (0.5 - a[1] / span) * n - 0.5, y1 = (0.5 - b[1] / span) * n - 0.5;
        for (let y = Math.max(0, Math.ceil(Math.min(y0, y1))); y < Math.min(n, Math.max(y0, y1)); y++) {
          const x = a[0] + (b[0] - a[0]) * (y - y0) / (y1 - y0);
          if (!rows.has(y)) rows.set(y, []);
          rows.get(y)!.push(Math.ceil((0.5 + x / span) * n - 0.5));
        }
      }
    }
    for (const [y, xs] of rows) {
      xs.sort((a, b) => a - b);
      // both ends clamp to the row: a span wholly off the grid is empty, never a negative index that fill() wraps
      for (let i = 0; i < xs.length; i += 2) {
        const from = Math.max(0, Math.min(n, xs[i])), to = Math.max(0, Math.min(n, xs[i + 1]));
        if (to > from) mask.fill(1, y * n + from, y * n + to);
      }
    }
  }
  return mask;
}

/**
 * Built structures in the water. Stone (landing quays, bridge piers) is land in the coast SDF; cedar fingers stand on
 * piles, so they stay sea with pile foam (the runtime's own convention) and appear only in the contact channel: the
 * chart draws no coast contour around a jetty. `"solid"` is the stone that joins the land mask; `"contact"` is the B
 * channel, which feeds the sea shader's pierK: pile-borne timber and the bridge piers only. A stone landing quay
 * already meets the sea as masonry through the coast (R), so it stays out of B and pierK cuts no dark keyhole round it.
 */
export function structures(w: World, use: "solid" | "contact") {
  const keep = (kind: string) => (kind === "quay") === (use === "solid");
  return [...w.piers.flatMap(p => p.segments.filter(s => keep(s.kind)).map(s => strip(s.a, s.b, s.width))),
    ...w.bridges.flatMap(b => b.piers)];
}

/** The Shoals' basalt reef stacks: land in the coast SDF, so the painted sea laps them with swash foam. */
export const reefStacks = (): PolygonV3[] => REEF_STACKS.map((_, k) => ({ outer: reefStackOutline(k), holes: [] }));

export function seaPixels(w: World) {
  const structure = raster(structures(w, "contact"), SIZE);
  const land = raster([...w.islands.flatMap(i => i.land), ...reefStacks()], SIZE, raster(structures(w, "solid"), SIZE));
  // The ocean's separable Felzenszwalb–Huttenlocher transform is exact O(N).
  const start = performance.now();
  const outside = distanceTransform(land, SIZE), inside = distanceTransform(land, SIZE, 0);
  const contact = distanceTransform(structure, SIZE);
  const edtMs = performance.now() - start;
  const coast = new Float32Array(land.length);
  for (let i = 0; i < land.length; i++) coast[i] = (outside[i] - inside[i]) * span / SIZE;
  const enclosure = shoreEnclosure(land, SIZE, coast, span / SIZE);
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  for (let i = 0; i < land.length; i++) {
    const d = coast[i];
    const x = (i % SIZE + 0.5) * span / SIZE - 768, z = 768 - (Math.floor(i / SIZE) + 0.5) * span / SIZE;
    const reef = Math.max(0, Math.sqrt((x + 235) ** 2 + (z + 180) ** 2) - 44);
    // the coast (R) is untouched; only the bathymetry (G) is warped (exactly 0 on land, d <= 0)
    const depth = d <= 0 ? 0 : Math.min(0.8 + reef * 0.22, stylisedDepth(d, x, z, enclosure[i]));
    rgba[i * 4] = byte(0.5 + d / 128);
    rgba[i * 4 + 1] = byte(depth / SDF_DEPTH_RANGE);
    rgba[i * 4 + 2] = byte(contact[i] * span / SIZE / 16);
    rgba[i * 4 + 3] = 255;
  }
  return { rgba, edtMs };
}

export async function readCoast(path: string, w: World): Promise<CoastGrid> {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== SIZE || info.height !== SIZE || info.channels !== 4) throw Error("Invalid coast dimensions");
  const red = new Uint8Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++)
    red[y * SIZE + x] = data[4 * ((SIZE - 1 - y) * SIZE + x)];
  return { data: red, size: SIZE, bounds: w.sea.bounds };
}

// No tangent or travel time enters these channels. Reversing any
// centreline leaves the raked contours unchanged.
export function fairways(w: World) {
  const mask = raster(w.seaZones.filter(s => s.kind === "harbour").map(s => ({ outer: s.polygon, holes: [] })), FAIR);
  const distances = new Float64Array(FAIR * FAIR).fill(48 ** 2);
  const pixel = ([x, z]: Vec2) => [(x + 768) / 3 - 0.5, (768 - z) / 3 - 0.5];
  for (const { path } of w.lanesV3) for (let k = 1; k < path.length; k++) {
    const [x0, y0] = pixel(path[k - 1]), [x1, y1] = pixel(path[k]);
    const dx = x1 - x0, dy = y1 - y0;
    for (let y = Math.max(0, Math.floor(Math.min(y0, y1)) - 16); y <= Math.min(FAIR - 1, Math.max(y0, y1) + 16); y++)
      for (let x = Math.max(0, Math.floor(Math.min(x0, x1)) - 16); x <= Math.min(FAIR - 1, Math.max(x0, x1) + 16); x++) {
        const t = Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)));
        const d2 = 9 * ((x - x0 - t * dx) ** 2 + (y - y0 - t * dy) ** 2);
        const i = y * FAIR + x;
        distances[i] = Math.min(distances[i], d2);
      }
  }
  const rgba = Buffer.alloc(FAIR * FAIR * 4);
  for (let i = 0; i < distances.length; i++) {
    const d = Math.sqrt(distances[i]);
    rgba[4 * i] = byte(d / 48);
    rgba[4 * i + 1] = byte((d % 12) / 12);
    rgba[4 * i + 2] = byte((1 - d / 48) ** 2);
    rgba[4 * i + 3] = 255 * mask[i];
  }
  return rgba;
}

export async function bakeMaps(w: World, dir: string, pngPath: string) {
  const { rgba, edtMs } = seaPixels(w);
  const image = (pixels: Buffer, width: number) => sharp(pixels, { raw: { width, height: width, channels: 4 } });
  await Promise.all([
    image(rgba, SIZE).png().toFile(pngPath),
    image(rgba, SIZE).webp({ lossless: true, effort: 2 }).toFile(join(dir, "sea-sdf.webp")),
    image(fairways(w), FAIR).png({ compressionLevel: 9, adaptiveFiltering: true }).toFile(join(dir, "fairways.png")),
  ]);
  return edtMs;
}
