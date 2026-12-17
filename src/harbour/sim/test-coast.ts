/** Shared, cached coast SDF loaders for sim tests (PNG and sharp WebP match pixel-for-pixel). */
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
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

/** Minimal synchronous PNG reader (8-bit RGB/RGBA, non-interlaced): the R channel, rows from minZ. */
export function readCoastPng(path: string, bounds: [number, number, number, number]): CoastGrid {
  const buf = readFileSync(path);
  let off = 8, w = 0, h = 0, ct = 0;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString("ascii", off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") { w = body.readUInt32BE(0); h = body.readUInt32BE(4); ct = body[9]; }
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    off += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3, stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const img = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? img[y * stride + x - bpp] : 0, b = y > 0 ? img[(y - 1) * stride + x] : 0, c = x >= bpp && y > 0 ? img[(y - 1) * stride + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      img[y * stride + x] = v & 255;
    }
  }
  const data = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) data[j * w + i] = img[(h - 1 - j) * stride + i * bpp];
  return { data, size: w, bounds };
}
