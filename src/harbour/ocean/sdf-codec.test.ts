import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { buildSdfMipChain, decodeSdfBytes, type SdfMipLevel } from "./sdf-codec";

function encode(data: Uint8Array, width: number, height: number): ArrayBuffer {
  const buffer = new ArrayBuffer(12 + width * height * 3), header = new DataView(buffer);
  header.setUint32(0, 0x3144534e, true); header.setUint32(4, width, true); header.setUint32(8, height, true);
  const bytes = new Uint8Array(buffer, 12), count = width * height;
  for (let c = 0; c < 3; c++) for (let y = 0; y < height; y++) {
    let previous = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x, value = data[i * 4 + c];
      bytes[c * count + i] = (value - previous) & 255; previous = value;
    }
  }
  return buffer;
}

describe("exact planar-delta sea", () => {
  it("matches every authored WebP RGBA/coast byte, including flipped rows and opaque alpha", async () => {
    const source = await readFile(new URL("../../../public/harbour/sea-sdf.webp", import.meta.url));
    const { data: rgba, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const decoded = decodeSdfBytes(encode(rgba, info.width, info.height));
    const expected = new Uint8Array(rgba.length), coast = new Uint8Array(info.width * info.height);
    for (let y = 0; y < info.height; y++) expected.set(rgba.subarray(y * info.width * 4, (y + 1) * info.width * 4), (info.height - 1 - y) * info.width * 4);
    for (let i = 0; i < coast.length; i++) coast[i] = expected[i * 4];
    expect(Buffer.from(decoded.data).equals(Buffer.from(expected))).toBe(true);
    expect(Buffer.from(decoded.coast).equals(Buffer.from(coast))).toBe(true);
    expect(decoded.width).toBe(2048); expect(decoded.height).toBe(2048);
    // No canvas/bitmap or intermediate RGBA copy: exactly 12 MiB encoded and 20 MiB final arrays.
    expect(decoded.data.byteLength + decoded.coast.byteLength).toBe(20 * 1024 * 1024);
  });

  it("resets predictors each row and rejects malformed inputs before allocating outputs", () => {
    const rgba = new Uint8Array([255, 0, 1, 255, 1, 255, 0, 255, 2, 3, 4, 255, 7, 8, 9, 255]);
    expect([...decodeSdfBytes(encode(rgba, 2, 2)).data]).toEqual([...rgba.slice(8), ...rgba.slice(0, 8)]);
    expect(() => decodeSdfBytes(new ArrayBuffer(11))).toThrow("Truncated");
    expect(() => decodeSdfBytes(new ArrayBuffer(12))).toThrow("Unsupported");
    const excessive = encode(new Uint8Array(4), 1, 1); new DataView(excessive).setUint32(4, 0xffffffff, true);
    expect(() => decodeSdfBytes(excessive)).toThrow("dimensions");
    expect(() => decodeSdfBytes(encode(rgba, 2, 2).slice(0, -1))).toThrow("dimensions");
  });

  it("builds every mip level byte-for-byte identically to the previous CPU mip chain on the shipped SDF", async () => {
    const source = await readFile(new URL("../../../public/harbour/sea-sdf.webp", import.meta.url));
    const { data: rgba, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const decoded = decodeSdfBytes(encode(rgba, info.width, info.height));
    const actual = buildSdfMipChain(decoded.data, decoded.width, decoded.height);
    const expected = legacyMipChain(decoded.data, decoded.width, decoded.height);
    expect(actual).toHaveLength(expected.length);
    expect(actual).toHaveLength(Math.log2(info.width) + 1);
    expect(actual[0]!.data).toBe(decoded.data);
    for (let level = 0; level < expected.length; level++) {
      expect(actual[level]!.width, `level ${level} width`).toBe(expected[level]!.width);
      expect(actual[level]!.height, `level ${level} height`).toBe(expected[level]!.height);
      expect(Buffer.from(actual[level]!.data).equals(Buffer.from(expected[level]!.data)), `level ${level} bytes`).toBe(true);
    }
    // Every RGBA texel is opaque and every non-base level follows the exact (sum + 2) >> 2 rule.
    for (let level = 0; level < actual.length; level++) {
      const mip = actual[level]!, prev = level ? actual[level - 1]! : null;
      for (let y = 0; y < mip.height; y++) for (let x = 0; x < mip.width; x++) {
        const o = (y * mip.width + x) * 4;
        if (mip.data[o + 3] !== 255) throw new Error(`level ${level} alpha at ${x},${y}: ${mip.data[o + 3]}`);
        if (!prev) continue;
        const x0 = Math.min(prev.width - 1, x << 1), x1 = Math.min(prev.width - 1, x0 + 1);
        const y0 = Math.min(prev.height - 1, y << 1), y1 = Math.min(prev.height - 1, y0 + 1);
        const at = (px: number, py: number) => (py * prev.width + px) * 4;
        for (let c = 0; c < 4; c++) {
          const expectedValue = (prev.data[at(x0, y0) + c] + prev.data[at(x1, y0) + c] + prev.data[at(x0, y1) + c] + prev.data[at(x1, y1) + c] + 2) >> 2;
          if (mip.data[o + c] !== expectedValue) throw new Error(`level ${level} channel ${c} at ${x},${y}: ${mip.data[o + c]} != ${expectedValue}`);
        }
      }
    }
  }, 30_000);
});

/** The original ocean-system.ts:718-756 CPU chain, kept verbatim as the golden reference. */
function legacyMipChain(data: Uint8Array, width: number, height: number): SdfMipLevel[] {
  const n = width;
  const mipmaps: Array<{ data: Uint8Array; width: number; height: number }> = [{ data, width: n, height }];
  let prev = data;
  let pw = n;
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
