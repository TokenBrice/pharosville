#!/usr/bin/env node
/**
 * Zero-dependency audio review renderer: reads a mix-report JSON (and optionally a WAV directory) and
 * writes deterministic, fixed-scale review artefacts into an output directory:
 *
 *   summary.png       loudness / laptop / true-peak bars, fixed scales (-48…-6 LUFS, -12…0 dBTP)
 *   spectrogram.png   up to four labelled WAV heatmaps (fixed -100…-20 dBFS), or octave-band heatmap from the JSON
 *   normalized.json   volatile-free normalised report (no date/browser/ms) for diffing
 *   index.md          human-readable scene and target tables
 *
 * Only node:zlib (deflate) and its own CRC32/PNG encoder are used. All helpers are exported pure so
 * src/harbour/audio/mix-report.test.ts can verify the PNG magic/determinism and markdown without I/O.
 */
import { parseArgs } from "node:util";
import { deflateSync } from "node:zlib";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fft, hann, OCTAVE_CENTERS } from "./loudness.mts";

export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const LOUDNESS_SCALE = { min: -48, max: -6 };
export const TRUEPEAK_SCALE = { min: -12, max: 0 };
export const SPECTRUM_SCALE = { min: -100, max: -20 };
export { OCTAVE_CENTERS };

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, body])), 0);
  return Buffer.concat([len, typeBuf, body, crc]);
}

/** Encode an RGBA8 image (width × height × 4 bytes) as a deterministic PNG (filter 0, deflate level 9). */
export function encodePng(width, height, rgba) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error("encodePng: invalid dimensions");
  const pixels = Buffer.isBuffer(rgba) ? rgba : Buffer.from(rgba);
  if (pixels.length !== width * height * 4) throw new Error(`encodePng: expected ${width * height * 4} RGBA bytes, got ${pixels.length}`);
  const stride = width * 4, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([PNG_MAGIC, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

function makeCanvas(width, height, bg = [14, 18, 26, 255]) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg[0]; data[i * 4 + 1] = bg[1]; data[i * 4 + 2] = bg[2]; data[i * 4 + 3] = bg[3];
  }
  return { width, height, data };
}

function rect(c, x0, y0, x1, y1, color) {
  const xa = Math.max(0, Math.min(c.width, Math.round(Math.min(x0, x1))));
  const xb = Math.max(0, Math.min(c.width, Math.round(Math.max(x0, x1))));
  const ya = Math.max(0, Math.min(c.height, Math.round(Math.min(y0, y1))));
  const yb = Math.max(0, Math.min(c.height, Math.round(Math.max(y0, y1))));
  for (let y = ya; y < yb; y++) {
    for (let x = xa; x < xb; x++) {
      const i = (y * c.width + x) * 4;
      c.data[i] = color[0]; c.data[i + 1] = color[1]; c.data[i + 2] = color[2]; c.data[i + 3] = color[3] ?? 255;
    }
  }
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const scaleX = (value, min, max, x0, x1) => x0 + clamp01((value - min) / (max - min)) * (x1 - x0);

const HEAT_STOPS = [
  [0.0, [8, 10, 28]],
  [0.25, [33, 24, 92]],
  [0.5, [125, 34, 124]],
  [0.75, [222, 82, 42]],
  [1.0, [252, 232, 150]],
];
function heat(v) {
  const x = clamp01(v);
  for (let i = 1; i < HEAT_STOPS.length; i++) {
    const [p1, c1] = HEAT_STOPS[i];
    const [p0, c0] = HEAT_STOPS[i - 1];
    if (x <= p1) {
      const t = (x - p0) / (p1 - p0);
      return [Math.round(c0[0] + (c1[0] - c0[0]) * t), Math.round(c0[1] + (c1[1] - c0[1]) * t), Math.round(c0[2] + (c1[2] - c0[2]) * t), 255];
    }
  }
  const last = HEAT_STOPS[HEAT_STOPS.length - 1][1];
  return [last[0], last[1], last[2], 255];
}

const reportPassed = (report) => report?.pass === true && !report.targets?.some((target) => target.pass === false);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Fixed-scale summary: loudness and laptop bars (-48…-6 LUFS) + true-peak column (-12…0 dBTP). */
export function renderSummaryPng(report) {
  const scenes = report?.scenes && typeof report.scenes === "object" ? report.scenes : {};
  const names = Object.keys(scenes).sort();
  const width = 960, rowH = 26, top = 28, height = Math.max(180, top + Math.max(1, names.length) * rowH + 20);
  const c = makeCanvas(width, height);
  const left = 28, loudEnd = 730, tpStart = 780, tpEnd = 932;
  // backgrounds / grids
  rect(c, left, top - 10, loudEnd, top - 8, [48, 56, 74, 255]);
  rect(c, tpStart, top - 10, tpEnd, top - 8, [48, 56, 74, 255]);
  for (let db = -48; db <= -6; db += 6) {
    const x = scaleX(db, LOUDNESS_SCALE.min, LOUDNESS_SCALE.max, left, loudEnd);
    rect(c, x, top - 10, x + 1, height - 12, db === -24 || db === -36 ? [46, 54, 72, 255] : [30, 36, 50, 255]);
  }
  for (let db = -12; db <= 0; db += 3) {
    const x = scaleX(db, TRUEPEAK_SCALE.min, TRUEPEAK_SCALE.max, tpStart, tpEnd);
    rect(c, x, top - 10, x + 1, height - 12, [30, 36, 50, 255]);
  }
  // program -20 ± 1.5 LUFS guide
  rect(c, scaleX(-21.5, LOUDNESS_SCALE.min, LOUDNESS_SCALE.max, left, loudEnd), top - 8,
    scaleX(-18.5, LOUDNESS_SCALE.min, LOUDNESS_SCALE.max, left, loudEnd), height - 12, [22, 54, 44, 255]);
  // -1 dBTP limit guide
  rect(c, scaleX(-1, TRUEPEAK_SCALE.min, TRUEPEAK_SCALE.max, tpStart, tpEnd), top - 8,
    scaleX(-1, TRUEPEAK_SCALE.min, TRUEPEAK_SCALE.max, tpStart, tpEnd) + 2, height - 12, [100, 34, 38, 255]);
  names.forEach((name, i) => {
    const row = scenes[name] ?? {};
    const y = top + i * rowH;
    const target = report.targets?.find((t) => t.id === `${name}-true-peak`);
    const passing = target ? target.pass === true : num(row.truePeak) != null && row.truePeak <= -1;
    const rowLabel = passing ? [74, 196, 160, 255] : [236, 86, 92, 255];
    rect(c, 16, y + 9, 24, y + 17, rowLabel);
    const integrated = num(row.integrated);
    if (integrated != null) {
      const x0 = scaleX(LOUDNESS_SCALE.min, LOUDNESS_SCALE.min, LOUDNESS_SCALE.max, left, loudEnd);
      const x1 = scaleX(integrated, LOUDNESS_SCALE.min, LOUDNESS_SCALE.max, left, loudEnd);
      rect(c, x0, y + 4, x1, y + 14, [92, 190, 232, 255]);
      rect(c, x1 - 1, y + 3, x1 + 1, y + 15, [220, 244, 255, 255]);
    } else {
      rect(c, left, y + 4, left + 24, y + 14, [120, 40, 44, 255]);
    }
    const laptop = num(row.laptop);
    if (laptop != null) {
      const x1 = scaleX(laptop, LOUDNESS_SCALE.min, LOUDNESS_SCALE.max, left, loudEnd);
      rect(c, left, y + 16, Math.max(left + 1, x1), y + 19, [238, 170, 86, 255]);
    }
    const tp = num(row.truePeak);
    if (tp != null) {
      const x = scaleX(tp, TRUEPEAK_SCALE.min, TRUEPEAK_SCALE.max, tpStart, tpEnd);
      rect(c, x - 2, y + 5, x + 3, y + 14, passing ? [74, 196, 160, 255] : [246, 72, 76, 255]);
    } else {
      rect(c, tpStart, y + 6, tpStart + 20, y + 12, [120, 40, 44, 255]);
    }
  });
  return encodePng(width, height, c.data);
}

/** Parse a RIFF/WAVE file (8/16/24-bit PCM or 32-bit IEEE float); returns sample metadata + interleaved access. */
export function parseWav(buffer) {
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (b.length < 12 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error("parseWav: not a RIFF/WAVE file");
  let offset = 12, format, channels, sampleRate, bits, dataStart = -1, dataSize = 0;
  while (offset + 8 <= b.length) {
    const id = b.toString("ascii", offset, offset + 4);
    const size = b.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > b.length) throw new Error(`parseWav: truncated ${id} chunk`);
    if (id === "fmt ") {
      if (size < 16) throw new Error("parseWav: invalid fmt chunk");
      format = b.readUInt16LE(start); channels = b.readUInt16LE(start + 2); sampleRate = b.readUInt32LE(start + 4); bits = b.readUInt16LE(start + 14);
    } else if (id === "data") {
      dataStart = start; dataSize = size; break;
    }
    offset = start + size + (size & 1);
  }
  if (dataStart < 0) throw new Error("parseWav: missing data chunk");
  if (format === undefined) throw new Error("parseWav: missing fmt chunk");
  if (!(format === 1 && [8, 16, 24].includes(bits)) && !(format === 3 && bits === 32)) {
    throw new Error(`parseWav: unsupported format ${format} with ${bits} bits`);
  }
  if (!channels || !sampleRate) throw new Error("parseWav: invalid channel count or sample rate");
  const bytesPerSample = bits / 8;
  const frameBytes = bytesPerSample * channels;
  if (dataSize % frameBytes) throw new Error("parseWav: incomplete sample frame");
  const frames = dataSize / frameBytes;
  const read = (frame, ch) => {
    const pos = dataStart + frame * frameBytes + ch * bytesPerSample;
    if (format === 3 && bits === 32) return b.readFloatLE(pos);
    if (format === 1 && bits === 16) return b.readInt16LE(pos) / 32768;
    if (format === 1 && bits === 24) return ((b[pos] | (b[pos + 1] << 8) | (b[pos + 2] << 16)) << 8 >> 8) / 8388608;
    return (b[pos] - 128) / 128;
  };
  return { format, channels, sampleRate, bits, frames, read };
}

// Five columns per glyph, low bit at the top. Keep review labels independent of host fonts.
const glyphs = {
  A: "7e0909097e", B: "7f49494936", C: "3e41414122", D: "7f4141221c", E: "7f49494941",
  F: "7f09090901", G: "3e41495132", H: "7f0808087f", I: "00417f4100", J: "2040413f01",
  K: "7f08142241", L: "7f40404040", M: "7f020c027f", N: "7f0408107f", O: "3e4141413e",
  P: "7f09090906", Q: "3e4151215e", R: "7f09192946", S: "2649494932", T: "01017f0101",
  U: "3f4040403f", V: "1f2040201f", W: "7f2018207f", X: "6314081463", Y: "0304780403", Z: "6151494543",
  0: "3e4549513e", 1: "00427f4000", 2: "4261514946", 3: "2241494936", 4: "1814127f10",
  5: "2745454539", 6: "3e49494930", 7: "0161110907", 8: "3649494936", 9: "064949493e",
  "-": "0808080808", ".": "0060600000",
};
function label(c, x, y, text, size = 2) {
  for (const char of text.toUpperCase()) {
    const glyph = glyphs[char];
    if (glyph) for (let col = 0; col < 5; col++) {
      const bits = parseInt(glyph.slice(2 * col, 2 * col + 2), 16);
      for (let row = 0; row < 7; row++) {
        if (!(bits & (1 << row))) continue;
        const px = x + col * size, py = y + row * size;
        rect(c, px, py, px + size, py + size, [214, 226, 244]);
      }
    }
    x += size * 6;
  }
}

const PANEL_HEIGHT = 396;
/** Actual STFT heatmap of one parsed WAV, fixed frequency 0…8 kHz and fixed −100…−20 dBFS scale. */
function drawWavSpectrogram(c, name, wav, top) {
  const width = c.width, height = PANEL_HEIGHT - 36;
  label(c, 12, top + 11, name);
  label(c, 300, top + 11, `TIME 0-${(wav.frames / wav.sampleRate).toFixed(2)} S   FREQ 0-8 KHZ   -100 TO -20 DBFS`);
  const n = 1024;
  const w = hann(n);
  let U = 0;
  for (let i = 0; i < n; i++) U += w[i] * w[i];
  U /= n;
  const maxBin = Math.min(n / 2, Math.ceil((8000 / wav.sampleRate) * n));
  for (let x = 0; x < width; x++) {
    const center = Math.floor(((x + 0.5) / width) * wav.frames);
    const start = Math.max(0, Math.min(Math.max(0, wav.frames - n), center - n / 2));
    // Average channel powers so out-of-phase detail survives the stereo review.
    const powerByBin = new Float64Array(maxBin + 1);
    for (let ch = 0; ch < wav.channels; ch++) {
      const re = new Float64Array(n), im = new Float64Array(n);
      for (let i = 0; i < n && start + i < wav.frames; i++) re[i] = wav.read(start + i, ch) * w[i];
      fft(re, im);
      for (let k = 0; k <= maxBin; k++) powerByBin[k] += (re[k] * re[k] + im[k] * im[k]) / wav.channels;
    }
    for (let y = 0; y < height; y++) {
      const f = ((height - 1 - y) / (height - 1)) * 8000;
      const bin = Math.max(0, Math.min(maxBin, Math.round((f / wav.sampleRate) * n)));
      const scale = bin === 0 || bin === n / 2 ? 1 : 2;
      const power = (scale * powerByBin[bin]) / (n * n * U);
      const db = power > 0 ? 10 * Math.log10(power) : -Infinity;
      const norm = (db - SPECTRUM_SCALE.min) / (SPECTRUM_SCALE.max - SPECTRUM_SCALE.min);
      const color = heat(Number.isFinite(norm) ? norm : 0);
      const i = ((top + 36 + y) * width + x) * 4;
      c.data[i] = color[0]; c.data[i + 1] = color[1]; c.data[i + 2] = color[2]; c.data[i + 3] = 255;
    }
  }
}

/** Octave-band heatmap from the report JSON (8 fixed bands × sorted scenes), fixed −100…−20 dB scale. */
export function renderBandSpectrogramPng(report) {
  const scenes = report?.scenes && typeof report.scenes === "object" ? report.scenes : {};
  const names = Object.keys(scenes).sort();
  const width = 960, height = Math.max(160, 40 + Math.max(1, names.length) * 18 + 20);
  const c = makeCanvas(width, height);
  const left = 148, right = width - 10, top = 24, bottom = height - 16;
  const rows = Math.max(1, names.length), cols = OCTAVE_CENTERS.length;
  names.forEach((name, r) => {
    label(c, 8, top + ((bottom - top) * (r + 0.5)) / rows - 4, name, 1);
    const bands = Array.isArray(scenes[name]?.octaveBands) ? scenes[name].octaveBands : [];
    for (let col = 0; col < cols; col++) {
      const hz = OCTAVE_CENTERS[col];
      const match = bands.find((b) => Number(b?.hz) === hz) ?? bands[col];
      const db = num(match?.db);
      const norm = db == null ? 0 : (db - SPECTRUM_SCALE.min) / (SPECTRUM_SCALE.max - SPECTRUM_SCALE.min);
      const color = heat(norm);
      const x0 = left + ((right - left) * col) / cols;
      const x1 = left + ((right - left) * (col + 1)) / cols;
      const y0 = top + ((bottom - top) * r) / rows;
      const y1 = top + ((bottom - top) * (r + 1)) / rows;
      rect(c, x0 + 1, y0 + 1, x1 - 1, y1 - 1, color);
    }
  });
  for (let col = 0; col <= cols; col++) {
    const x = left + ((right - left) * col) / cols;
    if (col < cols) label(c, x + 25, 9, `${OCTAVE_CENTERS[col]} HZ`, 1);
    rect(c, x, top, x + 1, bottom, [30, 36, 50, 255]);
  }
  return encodePng(width, height, c.data);
}

/** Spectrogram helper: a WAV buffer gives the real STFT heatmap; otherwise the report's octave bands. */
export function renderSpectrogramPng(report, wavBuffer = null) {
  const panels = Array.isArray(wavBuffer) ? wavBuffer : wavBuffer ? [{ name: "WAV", buffer: wavBuffer }] : [];
  if (!panels.length) return renderBandSpectrogramPng(report);
  const c = makeCanvas(960, panels.length * PANEL_HEIGHT);
  panels.forEach(({ name, buffer }, i) => drawWavSpectrogram(c, name, parseWav(buffer), i * PANEL_HEIGHT));
  return encodePng(c.width, c.height, c.data);
}

const round = (x, digits = 3) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 10 ** digits) / 10 ** digits : null);

/** Volatile-free, deterministically ordered normalisation of a mix report. */
export function normalizeReport(report) {
  const scenesIn = report?.scenes && typeof report.scenes === "object" ? report.scenes : {};
  const scenes = {};
  for (const name of Object.keys(scenesIn).sort()) {
    const row = scenesIn[name] ?? {};
    scenes[name] = {
      seconds: round(row.seconds),
      perceptual: row.perceptual ?? null,
      ambienceSirenCount: num(row.ambienceSirenCount),
      limiterMode: row.limiterMode ?? null, airMode: row.airMode ?? null, hybridMode: row.hybridMode ?? null,
      stems: row.stems ?? null, stemSnr: row.stemSnr ?? null,
      pocketShare: num(row.pocketShare), fatigueShareDb: num(row.fatigueShareDb),
      oneThirdCount: num(row.oneThirdCount), lampNoteCount: num(row.lampNoteCount), phrases: row.phrases ?? [],
      integrated: round(row.integrated, 2), laptop: round(row.laptop, 2),
      momentaryMax: round(row.momentaryMax, 2), shortTermMax: round(row.shortTermMax, 2), shortTermMin: round(row.shortTermMin, 2),
      lra: round(row.lra, 2), samplePeak: round(row.samplePeak, 2), truePeak: round(row.truePeak, 3),
      flatness: round(row.flatness), centroid: round(row.centroid, 1), crest: round(row.crest, 2),
      stereo: row.stereo ? { sm: round(row.stereo.sm, 2), corr: round(row.stereo.corr) } : null,
      chromaInScale: round(row.chromaInScale), sirenCount: Number.isFinite(row.sirenCount) ? row.sirenCount : null,
      energyAbove250: round(row.energyAbove250), firstOnsetSec: round(row.firstOnsetSec),
      arrivalCentroidHz: round(row.arrivalCentroidHz, 1), laptopLoss: round(row.laptopLoss, 2), monoFoldLoss: round(row.monoFoldLoss, 2),
      duty: round(row.duty), hornOverFloor: round(row.hornOverFloor, 2),
      nearClaps: Number.isFinite(row.nearClaps) ? row.nearClaps : null,
      horns: Array.isArray(row.horns) ? row.horns.map((v) => round(v, 3)) : [],
      octaveBands: Array.isArray(row.octaveBands) ? row.octaveBands.map((b) => ({ hz: b.hz, db: round(b.db, 2) })) : [],
    };
  }
  const targets = Array.isArray(report?.targets) ? report.targets.map((t) => ({
    ...(t.subset ? { subset: true } : {}),
    id: String(t.id), goal: String(t.goal ?? ""),
    value: typeof t.value === "number" ? round(t.value, 3) : (typeof t.value === "string" ? t.value : null),
    pass: t.pass === true ? true : t.pass === false ? false : null,
  })) : [];
  return {
    schema: "pharosville.audio.mix-normalized/1",
    stage: report?.stage ?? "p4-garden",
    label: report?.label ?? "",
    subset: report?.subset === true, hybridMode: report?.hybridMode ?? null, mute: report?.mute ?? [],
    allowNativeLimiter: report?.allowNativeLimiter === true, allowNativeAir: report?.allowNativeAir === true,
    pass: reportPassed(report),
    seed: Number.isFinite(report?.seed) ? report.seed : null,
    sampleRate: Number.isFinite(report?.sampleRate) ? report.sampleRate : null,
    snapshotDigest: report?.snapshot?.digest ?? null,
    scenes, targets,
  };
}

/** Deterministic markdown summary of a mix report. */
export function renderMarkdown(report) {
  const scenes = report?.scenes && typeof report.scenes === "object" ? report.scenes : {};
  const names = Object.keys(scenes).sort();
  const targets = Array.isArray(report?.targets) ? report.targets : [];
  const fmt = (x, digits = 1) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(digits) : "—");
  const lines = [];
  lines.push("# PharosVille audio review");
  lines.push("");
  lines.push(`**Result:** ${reportPassed(report) ? "PASS" : "FAIL"}  `);
  lines.push(`**Stage:** ${report?.stage ?? "p4-garden"}  `);
  if (report?.subset) lines.push("**Scope:** Selected scenes only  ");
  if (report?.label) lines.push(`**Label:** ${report.label}  `);
  if (report?.date) lines.push(`**Captured:** ${report.date}  `);
  if (report?.snapshot?.digest) lines.push(`**Layout v3 digest:** \`${report.snapshot.digest}\`  `);
  lines.push("");
  lines.push("## Scenes");
  lines.push("");
  lines.push("| Scene | Integrated (LUFS) | Laptop (LUFS) | True peak (dBTP) | LRA (LU) | Flatness | Corr | Siren |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const name of names) {
    const r = scenes[name] ?? {};
    lines.push(`| ${name} | ${fmt(r.integrated)} | ${fmt(r.laptop)} | ${fmt(r.truePeak, 2)} | ${fmt(r.lra)} | ${fmt(r.flatness, 3)} | ${fmt(r.stereo?.corr, 3)} | ${num(r.ambienceSirenCount ?? r.sirenCount) ?? "—"} |`);
  }
  lines.push("");
  lines.push("![Summary](summary.png)");
  lines.push("");
  lines.push("![Spectrogram](spectrogram.png)");
  lines.push("");
  lines.push("## Targets");
  lines.push("");
  lines.push("| Status | Target | Value | Goal |");
  lines.push("| --- | --- | ---: | --- |");
  for (const t of targets) {
    const status = t.subset ? "SKIP" : t.pass === null ? "INFO" : t.pass ? "PASS" : "FAIL";
    lines.push(`| ${status} | \`${t.id}\` | ${t.value ?? "—"} | ${String(t.goal ?? "").replaceAll("|", "\\|")} |`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

/** Build all four review artefacts in memory (pure; easy to test). */
export function buildReportArtefacts(report, wavBuffer = null) {
  const normalized = normalizeReport(report);
  return {
    summaryPng: renderSummaryPng(report),
    spectrogramPng: renderSpectrogramPng(report, wavBuffer),
    normalizedJson: `${JSON.stringify(normalized, null, 2)}\n`,
    markdown: renderMarkdown(report),
  };
}

async function main(argv) {
  const pathOption = { type: "string" };
  const { values: args, positionals: positional } = parseArgs({
    args: argv, allowPositionals: true,
    options: { in: pathOption, report: pathOption, out: pathOption, "out-dir": pathOption, wav: pathOption },
  });
  if (positional.length > 2 || [...positional, ...Object.values(args)].some((value) => !value.trim())) {
    throw new Error("expected [report.json] [review-dir] [--wav dir]");
  }
  const input = resolve(String(args.in ?? args.report ?? positional[0] ?? "outputs/audio/mix-report.json"));
  const outDir = resolve(String(args.out ?? args["out-dir"] ?? positional[1] ?? "outputs/audio/review"));
  let report;
  try {
    report = JSON.parse(await readFile(input, "utf8"));
  } catch (error) {
    console.error(`report-render: cannot read mix report ${input}: ${error instanceof Error ? error.message : error}`);
    return 2;
  }
  const wavDir = typeof args.wav === "string" ? resolve(args.wav) : typeof report.wavDir === "string" ? resolve(report.wavDir) : null;
  const panels = [];
  if (wavDir) {
    const priority = ["music-on", "calm", "stroll-garden", "night-summer"];
    const names = Object.keys(report.scenes ?? {});
    for (const name of [...priority.filter((n) => names.includes(n)), ...names.filter((n) => !priority.includes(n))]) {
      if (panels.length === 4) break;
      if (!/^[a-z0-9.-]+$/i.test(name)) continue;
      try {
        panels.push({ name, buffer: await readFile(resolve(wavDir, `${name}.wav`)) });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  const artefacts = buildReportArtefacts(report, panels);
  await mkdir(outDir, { recursive: true });
  await writeFile(resolve(outDir, "summary.png"), artefacts.summaryPng);
  await writeFile(resolve(outDir, "spectrogram.png"), artefacts.spectrogramPng);
  await writeFile(resolve(outDir, "normalized.json"), artefacts.normalizedJson);
  await writeFile(resolve(outDir, "index.md"), artefacts.markdown);
  console.log(`report-render: ${reportPassed(report) ? "PASS" : "FAIL"} · ${Object.keys(report.scenes ?? {}).length} scenes → ${outDir} (summary.png, spectrogram.png, normalized.json, index.md${panels.length ? `, ${panels.length} WAV panels` : ", band spectrogram"})`);
  return reportPassed(report) ? 0 : 1;
}

const isMain = typeof process !== "undefined" && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`report-render: ${error.message}\nUsage: report-render.mjs [--in report.json] [--out review-dir] [--wav dir]`);
    process.exitCode = 2;
  }
}
