import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSdfMipChain, decodeSdfBytes } from "./sdf-codec";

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

async function loadWorker() {
  const scope = {
    onmessage: null as ((event: { data: { id: number; buffer: ArrayBuffer } }) => void) | null,
    postMessage: vi.fn(),
  };
  vi.stubGlobal("self", scope);
  await import("./sdf-decode.worker");
  return scope;
}

beforeEach(() => { vi.resetModules(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("SDF decode worker", () => {
  it("decodes NSD1 and its full mip chain, transferring every distinct buffer once with level 0 shared", async () => {
    const rgba = new Uint8Array([
      255, 0, 10, 255, 1, 200, 30, 255, 2, 40, 250, 255, 3, 5, 6, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255, 130, 140, 150, 255,
    ]);
    const buffer = encode(rgba, 4, 2);
    const scope = await loadWorker();
    scope.onmessage!({ data: { id: 7, buffer } });
    expect(scope.postMessage).toHaveBeenCalledOnce();
    const [reply, transfer] = scope.postMessage.mock.calls[0]! as [{
      id: number; data: Uint8Array; coast: Uint8Array; width: number; height: number; mipmaps: Array<{ data: Uint8Array; width: number; height: number }>;
    }, ArrayBuffer[]];
    const decoded = decodeSdfBytes(encode(rgba, 4, 2));
    const expected = buildSdfMipChain(decoded.data, 4, 2);
    expect(reply.id).toBe(7);
    expect(reply.width).toBe(4); expect(reply.height).toBe(2);
    expect(reply.data).toEqual(decoded.data);
    expect(reply.coast).toEqual(decoded.coast);
    expect(reply.mipmaps).toEqual(expected);
    expect(reply.mipmaps[0]!.data).toBe(reply.data);
    expect(reply.mipmaps.map((m) => [m.width, m.height])).toEqual([[4, 2], [2, 1], [1, 1]]);
    // data + coast + mip levels 1..n; level 0's buffer is data's buffer, never listed twice.
    expect(transfer).toHaveLength(2 + expected.length - 1);
    expect(new Set(transfer).size).toBe(transfer.length);
    expect(transfer).toContain(reply.data.buffer);
    expect(transfer).toContain(reply.coast.buffer);
    for (const mip of reply.mipmaps.slice(1)) expect(transfer).toContain(mip.data.buffer);
  });

  it("reports malformed NSD1 without transferring any buffer", async () => {
    const scope = await loadWorker();
    scope.onmessage!({ data: { id: 3, buffer: new ArrayBuffer(11) } });
    expect(scope.postMessage).toHaveBeenCalledWith({ id: 3, error: "Truncated sea data" });
    expect(scope.postMessage.mock.calls[0]).toHaveLength(1);
  });
});
