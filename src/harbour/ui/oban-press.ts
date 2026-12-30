/**
 * The Collector's Ōban Press (lazy: loaded only by a print action, never at first paint): the tiled high-resolution
 * capture, the PNG `iTXt` provenance chunk, and the receipt verso / diptych. Pure JS, no dependency.
 */
import type { PostcardFrame } from "./postcard";
import { OBAN_MAX_PX, wrap, PRINT_INKS, type postcardCaption } from "./postcard";

// ------------------------------------------------------------------ PNG iTXt provenance

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
let table: Uint32Array | null = null;
/** CRC-32 (ISO 3309 / PNG), over the chunk type and data. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  }
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export const isPng = (b: Uint8Array): boolean => b.length > 33 && PNG_SIGNATURE.every((v, i) => b[i] === v);

/** An uncompressed iTXt chunk: keyword (Latin-1, 1–79 bytes), no language tag, UTF-8 text. */
export function itxtChunk(keyword: string, text: string): Uint8Array {
  if (!/^[\x20-\x7e]{1,79}$/.test(keyword) || /^ | $| {2}/.test(keyword)) throw new RangeError("invalid iTXt keyword");
  const enc = new TextEncoder(), key = enc.encode(keyword), body = enc.encode(text);
  const data = new Uint8Array(key.length + 5 + body.length);
  data.set(key, 0); // keyword, NUL, compression flag 0, method 0, empty language tag NUL, empty translated keyword NUL
  data.set(body, key.length + 5);
  const chunk = new Uint8Array(12 + data.length), view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set([105, 84, 88, 116], 4); // "iTXt"
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

/** Insert the iTXt chunk right after IHDR (null when the bytes are not a PNG with a leading IHDR). */
export function injectItxt(png: Uint8Array, keyword: string, text: string): Uint8Array | null {
  if (!isPng(png)) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (String.fromCharCode(...png.subarray(12, 16)) !== "IHDR") return null;
  const end = 8 + 12 + view.getUint32(8);
  if (end > png.length) return null;
  const chunk = itxtChunk(keyword, text), out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, end), 0); out.set(chunk, end); out.set(png.subarray(end), end + chunk.length);
  return out;
}

/** Every iTXt chunk's keyword and text, with its CRC verified (a bad CRC is reported, never trusted). */
export function readItxt(png: Uint8Array): Array<{ keyword: string; text: string; crcOk: boolean }> {
  const out: Array<{ keyword: string; text: string; crcOk: boolean }> = [];
  if (!isPng(png)) return out;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength), dec = new TextDecoder();
  for (let at = 8; at + 12 <= png.length;) {
    const len = view.getUint32(at), type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (at + 12 + len > png.length) break;
    if (type === "iTXt") {
      const data = png.subarray(at + 8, at + 8 + len), nul = data.indexOf(0);
      const lang = data.indexOf(0, nul + 3), tkey = data.indexOf(0, lang + 1);
      if (nul > 0 && nul <= 79 && nul + 2 < data.length && data[nul + 1] === 0 && data[nul + 2] === 0 && lang >= 0 && tkey >= 0)
        out.push({ keyword: dec.decode(data.subarray(0, nul)), text: dec.decode(data.subarray(tkey + 1)), crcOk: crc32(png.subarray(at + 4, at + 8 + len)) === view.getUint32(at + 8 + len) });
    }
    if (type === "IEND") break;
    at += 12 + len;
  }
  return out;
}

export const PROVENANCE_KEYWORD = "pharosville:receipt";
/** The PNG with its canonical receipt JSON embedded, or null when the blob is not a PNG (the caller keeps the original). */
export async function withProvenance(blob: Blob, receiptJson: string): Promise<Blob | null> {
  try {
    const bytes = injectItxt(new Uint8Array(await blob.arrayBuffer()), PROVENANCE_KEYWORD, receiptJson);
    return bytes ? new Blob([bytes.buffer as ArrayBuffer], { type: "image/png" }) : null;
  } catch { return null; }
}

// ------------------------------------------------------------------ the tiled Ōban capture

export type PrintTile = (ox: number, oy: number, scale: number) => void;
/** Each tile overlaps its neighbours by this share of a tile, then is cropped back, so seams never show the edge. */
export const TILE_OVERLAP = 0.04;

/** The window one tile asks the press for: top-left origin (0–1, y down) and magnification, with the overlap. */
export function tileWindow(i: number, j: number, n: number, overlap = TILE_OVERLAP): { ox: number; oy: number; scale: number; crop: number; keep: number } {
  const pad = overlap / n, span = 1 / n + 2 * pad;
  return { ox: i / n - pad, oy: j / n - pad, scale: 1 / span, crop: pad / span, keep: (1 / n) / span };
}

/**
 * Pull n×n tiles through the press's print window and assemble them; every tile must come from the same fleet
 * revision and model (otherwise the harbour changed mid-print and the caller falls back to a single frame).
 */
export async function pullTiles(capture: (signal?: AbortSignal, tileIndex?: number) => Promise<PostcardFrame>, setTile: PrintTile, n: 2 | 3, signal?: AbortSignal): Promise<PostcardFrame> {
  let receipt: PostcardFrame["receipt"] | undefined;
  let fw = 0, fh = 0;
  const out = document.createElement("canvas");
  const c = out.getContext("2d");
  if (!c) throw new Error("Tile canvas unavailable");
  try {
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      signal?.throwIfAborted();
      const win = tileWindow(i, j, n);
      setTile(win.ox, win.oy, win.scale);
      const shot = await capture(signal, j * n + i);
      const { frame } = shot;
      try {
        signal?.throwIfAborted();
        const cw = Math.round(frame.width * win.keep), ch = Math.round(frame.height * win.keep);
        if (!receipt) {
          receipt = shot.receipt;
          fw = frame.width; fh = frame.height;
          const scale = Math.min(1, OBAN_MAX_PX / (n * Math.max(cw, ch)));
          out.width = Math.round(cw * n * scale);
          out.height = Math.round(ch * n * scale);
        } else if (shot.receipt.fleetRevision !== receipt.fleetRevision || shot.receipt.modelBuiltAtMs !== receipt.modelBuiltAtMs || frame.width !== fw || frame.height !== fh) {
          throw new Error("The harbour changed between tiles");
        }
        // Round shared boundaries once, including the final partial pixel.
        const x = Math.round(i * out.width / n), y = Math.round(j * out.height / n);
        c.drawImage(frame, Math.round(fw * win.crop), Math.round(fh * win.crop), cw, ch, x, y,
          Math.round((i + 1) * out.width / n) - x, Math.round((j + 1) * out.height / n) - y);
      } finally { frame.width = 0; }
    }
    return { frame: out, receipt: receipt! };
  } finally { setTile(0, 0, 1); }
}

// ------------------------------------------------------------------ the receipt verso and the diptych

/** The verso: the immutable reading receipt typeset on the same paper, the height of the recto. */
export function verso(cap: ReturnType<typeof postcardCaption>, height: number, width = Math.round(height * 0.62)): HTMLCanvasElement {
  const out = document.createElement("canvas"), c = out.getContext("2d"), ink = PRINT_INKS[cap.palette];
  if (!c) throw new Error("Verso canvas unavailable");
  out.width = width; out.height = height;
  c.fillStyle = ink.paper; c.fillRect(0, 0, width, height);
  const m = Math.round(width * 0.08), px = Math.max(12, Math.round(width / 46));
  c.strokeStyle = ink.ink; c.lineWidth = Math.max(1, px / 12); c.strokeRect(m / 2, m / 2, width - m, height - m);
  c.fillStyle = ink.ink; c.font = `${Math.round(px * 1.5)}px Georgia, serif`; c.textBaseline = "top";
  c.fillText(cap.title, m, m);
  c.font = `italic ${px}px Georgia, serif`;
  let y = m + px * 3;
  cap.lines.forEach((line, i) => {
    c.fillStyle = cap.gaps[i] ? ink.stale : ink.note;
    for (const row of wrap(c, line, width - 2 * m)) {
      if (y + px > height - m) return;
      c.fillText(row, m, y);
      y += px * 1.45;
    }
    y += px * 0.45;
  });
  return out;
}

/** Recto and verso side by side on one sheet, with a fold gutter. */
export function diptych(recto: HTMLCanvasElement, back: HTMLCanvasElement): HTMLCanvasElement {
  const gutter = Math.round(recto.height * 0.02), out = document.createElement("canvas");
  const width = recto.width + gutter + back.width, height = Math.max(recto.height, back.height);
  const scale = Math.min(1, 8192 / Math.max(width, height));
  out.width = Math.round(width * scale); out.height = Math.round(height * scale);
  const c = out.getContext("2d");
  if (!c) throw new Error("Diptych canvas unavailable");
  c.drawImage(recto, 0, 0, recto.width * scale, recto.height * scale);
  c.drawImage(back, (recto.width + gutter) * scale, 0, back.width * scale, back.height * scale);
  return out;
}

export const toPng = (canvas: HTMLCanvasElement): Promise<Blob | null> => new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
