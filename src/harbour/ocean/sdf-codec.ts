/** NSD1: 12-byte header, then row-reset horizontal deltas of the three exact RGB planes. */
export function decodeSdfBytes(buffer: ArrayBuffer) {
  if (buffer.byteLength < 12) throw new Error("Truncated sea data");
  const header = new DataView(buffer);
  if (header.getUint32(0, true) !== 0x3144534e) throw new Error("Unsupported sea data");
  const width = header.getUint32(4, true), height = header.getUint32(8, true);
  // The authored field is 2048². Cap allocations before trusting any network dimensions.
  if (!width || !height || width > 2048 || height > 2048 || buffer.byteLength !== 12 + width * height * 3) {
    throw new Error("Invalid sea dimensions");
  }
  const count = width * height, encoded = new Uint8Array(buffer, 12);
  const data = new Uint8Array(count * 4), coast = new Uint8Array(count);
  for (let channel = 0; channel < 3; channel++) {
    for (let y = 0; y < height; y++) {
      let value = 0;
      const sourceRow = channel * count + y * width, targetRow = (height - 1 - y) * width;
      for (let x = 0; x < width; x++) {
        value = (value + encoded[sourceRow + x]) & 255;
        const i = targetRow + x;
        data[i * 4 + channel] = value;
        if (channel === 0) { coast[i] = value; data[i * 4 + 3] = 255; }
      }
    }
  }
  return { data, coast, width, height };
}

/** One RGBA8 level of the deterministic sea SDF mip chain (level 0 is the decoded data itself). */
export interface SdfMipLevel {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** One reply of the decode worker: the coast plane first, then the RGBA bytes with every later mip; or an error. */
export interface SdfDecodeReply {
  id: number;
  phase?: "coast" | "mips";
  error?: string;
  data?: Uint8Array;
  coast?: Uint8Array;
  width?: number;
  height?: number;
  mips?: SdfMipLevel[];
}

/**
 * The exact RGBA8 mipmap chain shared by the decoder worker, its synchronous fallback and the
 * ocean's ground-rebuild path: level 0 is the decoded data, every later level rounds each 2×2
 * box with `(sum + 2) >> 2` per channel (preserving alpha 255). The GPU DataTexture and CPU
 * buoyancy both read this exact chain so mip-2 bytes match bit for bit across every driver.
 */
export function buildSdfMipChain(data: Uint8Array, width: number, height: number): SdfMipLevel[] {
  const mipmaps: SdfMipLevel[] = [{ data, width, height }];
  let prev = data;
  let pw = width;
  let ph = height;
  while (pw > 1 || ph > 1) {
    const w = Math.max(1, pw >> 1);
    const h = Math.max(1, ph >> 1);
    const dst = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      const y0 = Math.min(ph - 1, y << 1);
      const y1 = Math.min(ph - 1, y0 + 1);
      const r0 = y0 * pw;
      const r1 = y1 * pw;
      for (let x = 0; x < w; x++) {
        const x0 = Math.min(pw - 1, x << 1);
        const x1 = Math.min(pw - 1, x0 + 1);
        const i00 = (r0 + x0) << 2;
        const i10 = (r0 + x1) << 2;
        const i01 = (r1 + x0) << 2;
        const i11 = (r1 + x1) << 2;
        const o = (y * w + x) << 2;
        dst[o] = (prev[i00] + prev[i10] + prev[i01] + prev[i11] + 2) >> 2;
        dst[o + 1] = (prev[i00 + 1] + prev[i10 + 1] + prev[i01 + 1] + prev[i11 + 1] + 2) >> 2;
        dst[o + 2] = (prev[i00 + 2] + prev[i10 + 2] + prev[i01 + 2] + prev[i11 + 2] + 2) >> 2;
        dst[o + 3] = (prev[i00 + 3] + prev[i10 + 3] + prev[i01 + 3] + prev[i11 + 3] + 2) >> 2;
      }
    }
    mipmaps.push({ data: dst, width: w, height: h });
    prev = dst;
    pw = w;
    ph = h;
  }
  return mipmaps;
}
