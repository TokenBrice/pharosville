#!/usr/bin/env node
/**
 * Read-only PNG visual-guard audit (P0-16):
 *   - One Scarlet pixel audit: fraction of sRGB pixels inside ALARM_SCARLET_BAND (budget <= 0.01% = 0.0001).
 *   - Ma (negative space) tile metric (W3-01 §1): fraction of 32x32 px tiles with 8-bit luma sigma < 6 AND
 *     4-neighbor Laplacian variance < 60, plus mean Laplacian variance (meanHfEnergy) across tiles.
 *
 * Usage:
 *   node scripts/harbour/check-visual-guards.mjs [--json] [--fail-scarlet] [--max-scarlet 0.0001]
 *     [--min-quiet 0.33] [--tile-size 32] [--quiet-sigma 6] [--quiet-lap-var 60] IMAGE.png [IMAGE2.png ...]
 */
import sharp from "sharp";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ALARM_SCARLET_BAND } from "../../src/harbour/world/woodblock-palette.ts";

/** True if an 8-bit sRGB pixel falls inside the canonical ALARM_SCARLET_BAND (matches woodblock-palette.ts). */
export function isAlarmScarletRgb(r8, g8, b8) {
  const r = r8 / 255, g = g8 / 255, b = b8 / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  if (d < ALARM_SCARLET_BAND.minChroma) return false;
  const l = (max + min) * 0.5;
  if (l > ALARM_SCARLET_BAND.maxLightness) return false;
  const denom = 1 - Math.abs(2 * l - 1);
  const s = denom > 1e-6 ? d / denom : 0;
  if (s < ALARM_SCARLET_BAND.minSaturation) return false;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const hDeg = (h * 60 + 360) % 360;
  return hDeg >= ALARM_SCARLET_BAND.minHueDeg || hDeg <= ALARM_SCARLET_BAND.maxHueDeg;
}

/**
 * Audit packed 8-bit sRGB pixels (length === width * height * 3) for One Scarlet pixels and 32x32 ma quiet tiles.
 */
export function auditVisualPixels(data, width, height, options = {}) {
  if (!(width > 0 && height > 0) || data.length !== width * height * 3) {
    throw new Error("Expected packed 8-bit RGB pixels (width * height * 3)");
  }
  const tileSize = options.tileSize ?? 32;
  const quietSigmaMax = options.quietSigmaMax ?? 6;
  const quietLapVarMax = options.quietLapVarMax ?? 60;
  if (!Number.isInteger(tileSize) || tileSize < 2) throw new Error("Invalid tileSize");

  const totalPixels = width * height;
  const luma = new Float64Array(totalPixels);
  let scarletPixels = 0;

  for (let i = 0; i < totalPixels; i++) {
    const o = i * 3;
    const r = data[o], g = data[o + 1], b = data[o + 2];
    if (isAlarmScarletRgb(r, g, b)) scarletPixels++;
    luma[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const fullTilesX = Math.floor(width / tileSize);
  const fullTilesY = Math.floor(height / tileSize);
  const tilesX = fullTilesX > 0 ? fullTilesX : 1;
  const tilesY = fullTilesY > 0 ? fullTilesY : 1;
  const stepX = fullTilesX > 0 ? tileSize : width;
  const stepY = fullTilesY > 0 ? tileSize : height;

  let quietTiles = 0;
  let hfEnergySum = 0;
  const totalTiles = tilesX * tilesY;

  for (let ty = 0; ty < tilesY; ty++) {
    const y0 = ty * stepY, y1 = y0 + stepY;
    for (let tx = 0; tx < tilesX; tx++) {
      const x0 = tx * stepX, x1 = x0 + stepX;
      let ySum = 0, ySq = 0, yCount = 0;
      let lapSum = 0, lapSq = 0, lapCount = 0;
      for (let y = y0; y < y1; y++) {
        const row = y * width;
        const interiorY = y > y0 && y < y1 - 1;
        for (let x = x0; x < x1; x++) {
          const v = luma[row + x];
          ySum += v;
          ySq += v * v;
          yCount++;
          if (interiorY && x > x0 && x < x1 - 1) {
            const lap = luma[row - width + x] + luma[row + width + x] + luma[row + x - 1] + luma[row + x + 1] - 4 * v;
            lapSum += lap;
            lapSq += lap * lap;
            lapCount++;
          }
        }
      }
      const meanY = ySum / yCount;
      const sigma = Math.sqrt(Math.max(0, ySq / yCount - meanY * meanY));
      let lapVar = 0;
      if (lapCount > 0) {
        const meanLap = lapSum / lapCount;
        lapVar = Math.max(0, lapSq / lapCount - meanLap * meanLap);
      }
      hfEnergySum += lapVar;
      if (sigma < quietSigmaMax && lapVar < quietLapVarMax) quietTiles++;
    }
  }

  return {
    width,
    height,
    totalPixels,
    scarletPixels,
    scarletPct: scarletPixels / totalPixels,
    quietTiles,
    totalTiles,
    quietTilePct: totalTiles > 0 ? quietTiles / totalTiles : 0,
    meanHfEnergy: totalTiles > 0 ? hfEnergySum / totalTiles : 0,
    tileSize,
  };
}

/** Decode an image file (or PNG Buffer) via sharp and run auditVisualPixels. */
export async function auditVisualFile(input, options = {}) {
  const { data, info } = await sharp(input).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const metrics = auditVisualPixels(data, info.width, info.height, options);
  return typeof input === "string" ? { path: input, ...metrics } : metrics;
}

const USAGE = [
  "Usage: node scripts/harbour/check-visual-guards.mjs [options] IMAGE.png [IMAGE2.png ...]",
  "  --json                 output JSON (default)",
  "  --fail-scarlet         exit non-zero if any image exceeds --max-scarlet",
  "  --max-scarlet <frac>   maximum allowed One Scarlet pixel fraction (default 0.0001 = 0.01%)",
  "  --min-quiet <frac>     optional minimum allowed quietTilePct (0..1); exits non-zero if below",
  "  --tile-size <px>       tile size in pixels (default 32)",
  "  --quiet-sigma <n>      8-bit luma std-dev ceiling for quiet tiles (default 6)",
  "  --quiet-lap-var <n>    Laplacian variance ceiling for quiet tiles (default 60)",
  "  --help                 show this help",
].join("\n");

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values: a, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean" },
      json: { type: "boolean" },
      "fail-scarlet": { type: "boolean" },
      "max-scarlet": { type: "string" },
      "min-quiet": { type: "string" },
      "tile-size": { type: "string" },
      "quiet-sigma": { type: "string" },
      "quiet-lap-var": { type: "string" },
    },
  });
  if (a.help) {
    console.log(USAGE);
  } else {
    try {
      if (!positionals.length) throw new Error("Supply at least one PNG path");
      const maxScarlet = Number(a["max-scarlet"] ?? 0.0001);
      const minQuiet = a["min-quiet"] !== undefined ? Number(a["min-quiet"]) : null;
      const tileSize = Number(a["tile-size"] ?? 32);
      const quietSigmaMax = Number(a["quiet-sigma"] ?? 6);
      const quietLapVarMax = Number(a["quiet-lap-var"] ?? 60);
      if (!Number.isFinite(maxScarlet) || maxScarlet < 0) throw new Error("Invalid --max-scarlet");
      if (minQuiet !== null && (!Number.isFinite(minQuiet) || minQuiet < 0 || minQuiet > 1)) throw new Error("Invalid --min-quiet");
      if (!Number.isInteger(tileSize) || tileSize < 2) throw new Error("Invalid --tile-size");
      if (!Number.isFinite(quietSigmaMax) || quietSigmaMax <= 0) throw new Error("Invalid --quiet-sigma");
      if (!Number.isFinite(quietLapVarMax) || quietLapVarMax <= 0) throw new Error("Invalid --quiet-lap-var");

      const results = [];
      for (const file of positionals) {
        results.push(await auditVisualFile(file, { tileSize, quietSigmaMax, quietLapVarMax }));
      }
      const scarletFailed = !!a["fail-scarlet"] && results.some((r) => r.scarletPct > maxScarlet);
      const quietFailed = minQuiet !== null && results.some((r) => r.quietTilePct < minQuiet);
      const passed = !scarletFailed && !quietFailed;
      const payload = results.length === 1
        ? { ...results[0], maxScarlet, passed, results }
        : { maxScarlet, passed, results };
      console.log(JSON.stringify(payload, null, 2));
      if (!passed) process.exitCode = 1;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
