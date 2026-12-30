import { readFile } from "node:fs/promises";
import sharp, { type OutputInfo } from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSdfMipChain, decodeSdfBytes, type SdfMipLevel } from "./sdf-codec";

const WEBP_URL = new URL("../../../public/harbour/sea-sdf.webp", import.meta.url);
const PNG_URL = new URL("../../../assets/harbour/sea-sdf.png", import.meta.url);
let webpRaw: Promise<{ data: Buffer; info: OutputInfo }> | undefined;
let webpDecoded: Promise<ReturnType<typeof decodeSdfBytes>> | undefined;
function shippedWebp() {
  return (webpRaw ??= readFile(WEBP_URL).then((source) => sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
}
function shippedDecoded() {
  return (webpDecoded ??= shippedWebp().then(({ data, info }) => decodeSdfBytes(encode(data, info.width, info.height))));
}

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
    const [{ data: rgba, info }, decoded] = await Promise.all([shippedWebp(), shippedDecoded()]);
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
    const [{ info }, decoded] = await Promise.all([shippedWebp(), shippedDecoded()]);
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

describe("SDF decode worker", () => {
  beforeEach(() => { vi.resetModules(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  async function loadWorker() {
    const scope = {
      onmessage: null as ((event: { data: { id: number; buffer: ArrayBuffer } }) => void) | null,
      postMessage: vi.fn(),
    };
    vi.stubGlobal("self", scope);
    await import("./sdf-decode.worker");
    return scope;
  }

  it("posts the level-0 coast immediately, then the RGBA bytes and mip chain, transferring every distinct buffer once", async () => {
    const rgba = new Uint8Array([
      255, 0, 10, 255, 1, 200, 30, 255, 2, 40, 250, 255, 3, 5, 6, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255, 130, 140, 150, 255,
    ]);
    const buffer = encode(rgba, 4, 2);
    const scope = await loadWorker();
    scope.onmessage!({ data: { id: 7, buffer } });
    expect(scope.postMessage).toHaveBeenCalledTimes(2);
    const decoded = decodeSdfBytes(encode(rgba, 4, 2));
    const expected = buildSdfMipChain(decoded.data, 4, 2);
    const [coastReply, coastTransfer] = scope.postMessage.mock.calls[0]! as [{
      id: number; phase?: string; coast: Uint8Array; width: number; height: number;
    }, ArrayBuffer[]];
    expect(coastReply).toMatchObject({ id: 7, phase: "coast", width: 4, height: 2 });
    expect(coastReply.coast).toEqual(decoded.coast);
    expect(coastTransfer).toEqual([coastReply.coast.buffer]);

    const [mipsReply, mipsTransfer] = scope.postMessage.mock.calls[1]! as [{
      id: number; phase?: string; data: Uint8Array; width: number; height: number; mips: Array<{ data: Uint8Array; width: number; height: number }>;
    }, ArrayBuffer[]];
    expect(mipsReply).toMatchObject({ id: 7, phase: "mips", width: 4, height: 2 });
    expect(mipsReply.data).toEqual(decoded.data);
    expect(mipsReply.mips).toEqual(expected.slice(1));
    expect(mipsReply.mips.map((m) => [m.width, m.height])).toEqual([[2, 1], [1, 1]]);
    // data + mip levels 1..n; level 0's buffer is data's buffer and coast was already transferred.
    expect(mipsTransfer).toHaveLength(1 + expected.length - 1);
    expect(new Set(mipsTransfer).size).toBe(mipsTransfer.length);
    expect(mipsTransfer).toContain(mipsReply.data.buffer);
    for (const mip of mipsReply.mips) expect(mipsTransfer).toContain(mip.data.buffer);
    expect(mipsTransfer).not.toContain(coastReply.coast.buffer);
  });

  it("reports malformed NSD1 without transferring any buffer", async () => {
    const scope = await loadWorker();
    scope.onmessage!({ data: { id: 3, buffer: new ArrayBuffer(11) } });
    expect(scope.postMessage).toHaveBeenCalledWith({ id: 3, error: "Truncated sea data" });
    expect(scope.postMessage.mock.calls[0]).toHaveLength(1);
  });
});

/**
 * The runtime loads public/harbour/sea-sdf.webp; its RGBA channels are data (coast distance etc.), so the WebP must
 * be a lossless, pixel-exact copy of the baked PNG (assets/harbour/sea-sdf.png, not deployed), alpha = 1 throughout.
 */
describe("sea-sdf.webp", () => {
  it("decodes to the baked PNG's exact RGBA, alpha 1", async () => {
    const [a, b] = await Promise.all([
      readFile(PNG_URL).then((source) => sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true })),
      shippedWebp(),
    ]);
    expect([b.info.width, b.info.height, b.info.channels]).toEqual([a.info.width, a.info.height, 4]);
    expect(Buffer.compare(a.data, b.data)).toBe(0);
    let opaque = true;
    for (let i = 3; i < b.data.length; i += 4) if (b.data[i] !== 255) { opaque = false; break; }
    expect(opaque).toBe(true);
  }, 30_000);
});

/**
 * E02 (v3 archipelago): the baked SDF must carry land and a shore band for every authored island and Shoals reef stack,
 * hold no unexplained shore outside authored solids, and end in clean open sea on its [-768, 768] perimeter.
 */
describe("sea-sdf.webp and the v3 archipelago", () => {
  it("draws every authored island's shore, no unexplained shore, and open sea on the whole perimeter", async () => {
    const [{ SDF_COAST_RANGE }, { REEF_STACKS, reefStackOutline }, layoutMod, { data, info }] = await Promise.all([
      import("./sea-sdf"),
      import("../../../scripts/harbour/archipelago/world"),
      import("../data/layout.json"),
      shippedWebp(),
    ]);
    type Box = { id: string; x0: number; x1: number; z0: number; z1: number; land: number; shore: number };
    const layout = layoutMod.default as unknown as {
      version: number;
      sea: { bounds: number[] };
      islands: Array<{ id: string; bounds: { min: number[]; max: number[] } }>;
      piers: Array<{ id: string; segments: Array<{ kind: string; a: number[]; b: number[]; width: number }> }>;
      bridges: Array<{ id: string; piers: Array<{ outer: number[][] }> }>;
    };
    expect(layout.version).toBe(3);
    const [minX, minZ, maxX, maxZ] = layout.sea.bounds;
    expect([minX, minZ, maxX, maxZ]).toEqual([-768, -768, 768, 768]);
    const box = (id: string, pts: number[][], grow = 0): Box => ({
      id, land: 0, shore: 0,
      x0: Math.min(...pts.map((p) => p[0])) - grow, x1: Math.max(...pts.map((p) => p[0])) + grow,
      z0: Math.min(...pts.map((p) => p[1])) - grow, z1: Math.max(...pts.map((p) => p[1])) + grow,
    });
    const islands = layout.islands.map((isl) => box(isl.id, [[isl.bounds.min[0], isl.bounds.min[2]], [isl.bounds.max[0], isl.bounds.max[2]]]));
    const reefs = REEF_STACKS.map((_, k) => box(`reef-stack-${k}`, reefStackOutline(k)));
    const built = [
      ...layout.bridges.flatMap((b) => b.piers.map((p, k) => box(`${b.id}-pier-${k}`, p.outer))),
      ...layout.piers.flatMap((p) => p.segments.filter((s) => s.kind === "quay").map((s, k) => box(`${p.id}-quay-${k}`, [s.a, s.b], s.width / 2))),
    ];
    const solids = [...islands, ...reefs, ...built];
    expect(islands.length).toBeGreaterThanOrEqual(10);
    expect(reefs.length).toBeGreaterThan(0);
    const shore = Math.round((0.5 + 12 / SDF_COAST_RANGE) * 255);
    const pad = 12 + 2;
    // flat [x0, x1, z0, z1] per solid, pad included: the scan visits millions of texels
    const bounds = Float64Array.from(solids.flatMap((b) => [b.x0 - pad, b.x1 + pad, b.z0 - pad, b.z1 + pad]));
    const inside = (k: number, x: number, z: number) => x >= bounds[k]! && x <= bounds[k + 1]! && z >= bounds[k + 2]! && z <= bounds[k + 3]!;
    // the solids still short of a land or a shore texel; boxes overlap, so the ownership scan's first hit cannot credit them all
    let wanting = solids.map((b, i) => ({ b, k: i * 4 }));
    let unexplained = 0, first = "";
    for (let row = 0; row < info.height; row++) for (let col = 0; col < info.width; col++) {
      const r = data[(row * info.width + col) * 4];
      if (r > shore) continue;
      const x = minX + ((col + 0.5) / info.width) * (maxX - minX), z = maxZ - ((row + 0.5) / info.height) * (maxZ - minZ);
      let settled = false;
      for (const { b, k } of wanting) {
        if (!inside(k, x, z)) continue;
        if (r < 128) b.land++; else b.shore++;
        settled ||= b.land > 0 && b.shore > 0;
      }
      if (settled) wanting = wanting.filter(({ b }) => b.land === 0 || b.shore === 0);
      let owned = false;
      for (let k = 0; k < bounds.length; k += 4) if (inside(k, x, z)) { owned = true; break; }
      if (!owned) { unexplained++; first ||= `${x.toFixed(1)}, ${z.toFixed(1)}`; }
    }
    for (const b of [...islands, ...reefs]) {
      expect(b.land, `${b.id} land texels`).toBeGreaterThan(0);
      expect(b.shore, `${b.id} shore texels`).toBeGreaterThan(0);
    }
    expect(unexplained, `shore outside every authored solid (first at ${first})`).toBe(0);

    const ring = 4;
    let edgeMin = 255;
    for (let row = 0; row < info.height; row++) for (let col = 0; col < info.width; col++) {
      if (row >= ring && row < info.height - ring && col === ring) col = info.width - ring; // skip the interior
      edgeMin = Math.min(edgeMin, data[(row * info.width + col) * 4]);
    }
    expect(edgeMin / 255).toBeGreaterThan(0.5);
    expect(edgeMin).toBeGreaterThan(shore);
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
