#!/usr/bin/env node
/**
 * Builds the sail-emblem atlas for the Harbour fleet:
 *   public/harbour/emblems.avif — 4096 px wide, rows of 128² slots (32 per row), sRGB + alpha, AVIF 4:4:4 q70 (what the
 *                                 runtime loads; premultiplied PSNR checked here)
 *   public/harbour/emblems.webp — the same atlas, lossy RGB + lossless alpha (the runtime's fallback when AVIF fails)
 *   public/harbour/emblems.json — { slot, cols, width, height, ids: { coinId: slotIndex } }
 *
 * Only coins that can sail get a slot: the register (src/harbour/model/build.ts) turns away excluded, frozen, variant
 * and review-hold ids (shared/data/stablecoins/listing-policy.json) and bare llama ids, so their logos are left out.
 *
 * Every such coin's logo (data/logos.json → public/logos/*) is set on a WHITE ROUNDEL with a thin warm rim
 * (dark logos vanish on tanbark/ochre cloth without one) and clipped to a circle so square logos read
 * as roundels too. A logo drawn only in white gets an INK roundel instead: on the white one it is a blank disc. Coins without a logo get a generated monogram at runtime (fleet/emblems.ts) in the
 * free slots after these.
 *
 * A logo that cannot be decoded, or has no visible pixel, fails the build before any output is touched: a coin never
 * loses its emblem from an atlas that reports success.
 *
 * Usage: node scripts/harbour/build-emblems.mjs
 * Needs only the `sharp` devDependency (libvips + librsvg are bundled), so the sync workflow rebuilds
 * the atlas on a stock runner and a local build matches it.
 */
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SLOT = 128, COLS = 32, WIDTH = SLOT * COLS;
const ROUNDEL_R = 61;      // white disc radius (px)
const LOGO_R = 52;         // logo clip radius (px)
const RIM = "#BDB2A0";     // warm grey rim so the roundel still reads on white cloth
const SIDE = LOGO_R * 2;
const NONE = { r: 0, g: 0, b: 0, alpha: 0 };
const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`);
// roundel: rim ring then a disc, centred on the slot
const roundel = (disc) => sharp(svg(SLOT, SLOT,
  `<circle cx="${SLOT / 2}" cy="${SLOT / 2}" r="${ROUNDEL_R + 1.6}" fill="${RIM}"/><circle cx="${SLOT / 2}" cy="${SLOT / 2}" r="${ROUNDEL_R - 1.4}" fill="${disc}"/>`)).png().toBuffer();
const ROUNDEL = await roundel("#fff"), INK_ROUNDEL = await roundel("#212b3a");
const CLIP = svg(SIDE, SIDE, `<circle cx="${LOGO_R}" cy="${LOGO_R}" r="${LOGO_R}" fill="#fff"/>`);

const logos = JSON.parse(await readFile(join(ROOT, "data/logos.json"), "utf8"));
const policy = JSON.parse(await readFile(join(ROOT, "shared/data/stablecoins/listing-policy.json"), "utf8"));
const ashore = new Set([...policy.excludedIds, ...policy.frozenIds, ...policy.variantIds, ...policy.reviewHoldIds]);
const ids = Object.keys(logos).filter((id) => !ashore.has(id) && !/^\d+$/.test(id)).sort((a, b) => (a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0));
// one tile per logo FILE (coins that share a logo share one slot)
const paths = [...new Set(ids.map((id) => logos[id]))];

/** The logo rasterised at twice the clip square (first frame of an animated file), as a PNG buffer. */
async function raster(src) {
  if (extname(src).toLowerCase() === ".svg") {
    // render the vector at the density that makes its longer side 2 × SIDE, not upscaled from 72 dpi
    const { width = SIDE, height = SIDE } = await sharp(src).metadata();
    const density = Math.min(2400, 72 * (SIDE * 2) / Math.max(width, height));
    return sharp(src, { density }).resize(SIDE * 2, SIDE * 2, { fit: "inside" }).png().toBuffer();
  }
  return sharp(src, { pages: 1 }).resize(SIDE * 2, SIDE * 2, { fit: "inside", kernel: "mitchell" }).png().toBuffer();
}

/** Whether the mark would vanish on the white roundel: its opaque pixels are white on average and to the 5th percentile. */
async function isWhiteMark(img) {
  const px = await sharp(img).ensureAlpha().toColourspace("srgb").raw().toBuffer();
  const luma = [];
  let visible = false;
  for (let i = 0; i < px.length; i += 4) {
    visible ||= px[i + 3] > 0;
    if (px[i + 3] >= 128) luma.push((0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255);
  }
  if (!visible) throw new Error("the logo has no visible pixels");
  luma.sort((a, b) => a - b);
  return luma.length > 0 && luma.reduce((sum, v) => sum + v, 0) / luma.length > 0.92 && luma[Math.floor(luma.length * 0.05)] > 0.85;
}

async function tile(path) {
  let img = await raster(join(ROOT, "public", path));
  // trim the logo's own margin (a blank image has nothing to trim and keeps its frame)
  img = await sharp(img).trim().png().toBuffer().catch(() => img);
  // logo fitted into the clip circle's square, then its alpha multiplied by a circular mask (dest-in)
  const logo = await sharp(img).ensureAlpha()
    .resize(SIDE, SIDE, { fit: "contain", background: NONE, kernel: "mitchell" })
    .composite([{ input: CLIP, blend: "dest-in" }]).png().toBuffer();
  return sharp(await isWhiteMark(logo) ? INK_ROUNDEL : ROUNDEL).composite([{ input: logo, gravity: "center" }]).png().toBuffer();
}

const tiles = new Array(paths.length);
let next = 0;
const failed = [];
await Promise.all(Array.from({ length: 8 }, async () => {
  while (next < paths.length) {
    const i = next++;
    try { tiles[i] = await tile(paths[i]); } catch (e) { failed.push(paths[i]); console.error(`[emblems] ${paths[i]}: ${String(e.message ?? e).slice(0, 160)}`); }
  }
}));

if (failed.length) {
  console.error(`[emblems] ${failed.length} logo(s) failed; the atlas is unchanged: ${failed.sort().join(", ")}`);
  process.exit(1);
}

const rows = Math.ceil(paths.length / COLS);
const { data: ref, info } = await sharp({ create: { width: WIDTH, height: rows * SLOT, channels: 4, background: NONE } })
  .composite(tiles.map((t, i) => ({ input: t, left: (i % COLS) * SLOT, top: Math.floor(i / COLS) * SLOT })))
  .ensureAlpha()
  .raw()
  .toBuffer({ resolveWithObject: true });
const rawOpts = { raw: { width: info.width, height: info.height, channels: info.channels } };
const atlas = {
  webp: await sharp(ref, rawOpts).webp({ quality: 90, alphaQuality: 100, effort: 6 }).toBuffer(),
  avif: await sharp(ref, rawOpts).avif({ quality: 70, effort: 6, chromaSubsampling: "4:4:4" }).toBuffer(),
};
// the lossy copies against the composited atlas, on premultiplied RGBA (what the sail samples: colour under alpha 0 is moot)
for (const ext of ["avif", "webp"]) {
  const d = await sharp(atlas[ext]).ensureAlpha().raw().toBuffer();
  let se = 0;
  for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) { const e = (d[i + c] * d[i + 3] - ref[i + c] * ref[i + 3]) / 255; se += e * e; }
    se += (d[i + 3] - ref[i + 3]) ** 2;
  }
  const psnr = 10 * Math.log10(255 * 255 / (se / d.length));
  console.log(`[emblems] ${ext}: PSNR ${psnr.toFixed(2)} dB (premultiplied RGBA)`);
  if (ext === "avif" && psnr < 40) { console.error("[emblems] emblems.avif PSNR below 40 dB: check the encoder; the atlas is unchanged"); process.exit(1); }
}
const slotOf = new Map(paths.map((p, i) => [p, i]));
const map = Object.fromEntries(ids.map((id) => [id, slotOf.get(logos[id])]));
// staged beside their targets, then renamed together: the images and the slot map always describe one another
const outputs = [
  ["public/harbour/emblems.webp", atlas.webp],
  ["public/harbour/emblems.avif", atlas.avif],
  ["public/harbour/emblems.json", JSON.stringify({ slot: SLOT, cols: COLS, width: WIDTH, height: rows * SLOT, ids: map }) + "\n"],
].map(([rel, data]) => ({ data, path: join(ROOT, rel), tmp: join(ROOT, `${rel}.${process.pid}.tmp`) }));
try {
  for (const { tmp, data } of outputs) await writeFile(tmp, data);
  for (const { tmp, path } of outputs) await rename(tmp, path);
} finally {
  for (const { tmp } of outputs) await rm(tmp, { force: true });
}
console.log(`[emblems] ${ids.length} coins, ${paths.length} logos → ${COLS}×${rows} slots (${WIDTH}×${rows * SLOT})`);
