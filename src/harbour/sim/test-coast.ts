/** Shared, cached coast SDF loader for sim tests. */
import sharp from "sharp";
import type { HarbourLayout } from "../layout/types";
import type { CoastGrid } from "./obstacles";

const REPO_ROOT = new URL("../../../", import.meta.url);
const coastCache = new Map<string, Promise<CoastGrid>>();

/** Load and cache a layout's baked sea SDF (R channel, rows from minZ) via sharp. */
export function loadCoast(layout: Pick<HarbourLayout, "sea">): Promise<CoastGrid> {
  const sdf = layout.sea!.sdf;
  const bounds = layout.sea!.bounds as [number, number, number, number];
  const filePath = new URL("public" + sdf, REPO_ROOT).pathname;
  const key = `${filePath}|${bounds.join(",")}`;
  let pending = coastCache.get(key);
  if (!pending) {
    pending = sharp(filePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true }).then(({ data, info }) => {
      const grid = new Uint8Array(info.width * info.height);
      for (let y = 0; y < info.height; y++) {
        const srcRow = (info.height - 1 - y) * info.width;
        const dstRow = y * info.width;
        for (let x = 0; x < info.width; x++) grid[dstRow + x] = data[(srcRow + x) * 4];
      }
      return { data: grid, size: info.width, bounds };
    });
    coastCache.set(key, pending);
  }
  return pending;
}
