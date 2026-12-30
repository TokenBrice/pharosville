// @vitest-environment jsdom
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { crc32, injectItxt, isPng, itxtChunk, pullTiles, readItxt, tileWindow, TILE_OVERLAP, withProvenance, PROVENANCE_KEYWORD } from "./oban-press";
import type { PostcardFrame } from "./postcard";

const ascii = (s: string) => new TextEncoder().encode(s);
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
  view.setUint32(0, data.length); out.set(ascii(type), 4); out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
/** A real 1×1 RGBA PNG. */
function tinyPng(): Uint8Array {
  const ihdr = new Uint8Array(13), v = new DataView(ihdr.buffer);
  v.setUint32(0, 1); v.setUint32(4, 1); ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(Buffer.from([0, 29, 59, 92, 255])))), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

afterEach(() => { vi.restoreAllMocks(); });

describe("PNG iTXt provenance", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(ascii("123456789"))).toBe(0xcbf43926);
    expect(crc32(ascii("IEND"))).toBe(0xae426082);
  });

  it("round-trips the receipt JSON through a CRC-checked chunk placed right after IHDR, leaving the image chunks intact", () => {
    const png = tinyPng(), receipt = JSON.stringify({ plate: "7-171009", note: "Ōban · 浮世絵", sourceUrl: "https://pharosville.pharos.watch/?sel=ship.usdc-circle" });
    const out = injectItxt(png, PROVENANCE_KEYWORD, receipt)!;
    expect(isPng(out)).toBe(true);
    expect(String.fromCharCode(...out.subarray(37, 41))).toBe("iTXt");
    expect(readItxt(out)).toEqual([{ keyword: PROVENANCE_KEYWORD, text: receipt, crcOk: true }]);
    expect(out.length).toBe(png.length + itxtChunk(PROVENANCE_KEYWORD, receipt).length);
    expect([...out.subarray(out.length - 12)]).toEqual([...png.subarray(png.length - 12)]); // IEND untouched
    const corrupt = out.slice(); corrupt[50] ^= 0xff;
    expect(readItxt(corrupt)[0].crcOk).toBe(false);
  });

  it("refuses non-PNG bytes and invalid keywords instead of writing a broken file", async () => {
    expect(injectItxt(ascii("not a png at all, really not one"), "k", "t")).toBeNull();
    expect(() => itxtChunk("", "t")).toThrow(RangeError);
    expect(() => itxtChunk("x".repeat(80), "t")).toThrow(RangeError);
    expect(await withProvenance(new Blob(["png"]), "{}")).toBeNull();
    const tagged = await withProvenance(new Blob([tinyPng().buffer as ArrayBuffer], { type: "image/png" }), "{\"a\":1}");
    expect(tagged?.type).toBe("image/png");
    expect(readItxt(new Uint8Array(await tagged!.arrayBuffer()))[0].text).toBe("{\"a\":1}");
  });
});

describe("the tiled Ōban capture", () => {
  it("asks for overlapping tile windows and crops each back to its own share", () => {
    const w = tileWindow(1, 0, 2);
    const pad = TILE_OVERLAP / 2, span = 0.5 + 2 * pad;
    expect(w.ox).toBeCloseTo(0.5 - pad); expect(w.oy).toBeCloseTo(-pad); expect(w.scale).toBeCloseTo(1 / span);
    expect(w.crop * span).toBeCloseTo(pad); expect(w.keep * span).toBeCloseTo(0.5);
    expect(w.crop * 2 + w.keep).toBeCloseTo(1);
  });

  it("pulls n×n tiles, assembles them in place, restores the press, and refuses a harbour that changed mid-print", async () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    const frame = () => Object.assign(document.createElement("canvas"), { width: 1000, height: 600 });
    const receipt = { fleetRevision: 3, modelBuiltAtMs: 5 } as PostcardFrame["receipt"];
    const capture = vi.fn(async () => ({ frame: frame(), receipt }));
    const tile = vi.fn();
    const out = await pullTiles(capture, tile, 3);
    expect(capture).toHaveBeenCalledTimes(9);
    expect(tile.mock.calls.at(-1)).toEqual([0, 0, 1]);
    expect(tile.mock.calls).toHaveLength(10);
    const keep = tileWindow(0, 0, 3).keep;
    expect(out.frame.width).toBe(Math.round(1000 * keep) * 3);
    expect(drawImage).toHaveBeenCalledTimes(9);
    expect(drawImage.mock.calls.at(-1)!.slice(5, 7)).toEqual([2 * Math.round(1000 * keep), 2 * Math.round(600 * keep)]);
    let n = 0;
    const drifting = vi.fn(async () => ({ frame: frame(), receipt: { ...receipt, fleetRevision: n++ < 2 ? 3 : 4 } }));
    await expect(pullTiles(drifting, tile, 2)).rejects.toThrow("changed between tiles");
    expect(tile.mock.calls.at(-1)).toEqual([0, 0, 1]);
  });
});

it("streams 4K tiles into a bounded canvas and caps both dimensions of a diptych", async () => {
  const { diptych } = await import("./oban-press");
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const frame = () => Object.assign(document.createElement("canvas"), { width: 3840, height: 2160 });
  const receipt = { fleetRevision: 2, modelBuiltAtMs: 5 } as PostcardFrame["receipt"];
  const result = await pullTiles(async (_, index) => {
    expect(drawImage).toHaveBeenCalledTimes(index!);
    return { frame: frame(), receipt };
  }, vi.fn(), 3);
  expect(result.frame.width).toBe(6400);
  expect(diptych(result.frame, frame()).width).toBe(8192);
});

it("ignores compressed or unterminated iTXt", () => {
  const bytes = injectItxt(tinyPng(), "k", "text")!;
  bytes[43] = 1;
  expect(readItxt(bytes)).toEqual([]);
  bytes.fill(65, 41, 51);
  expect(readItxt(bytes)).toEqual([]);
});
