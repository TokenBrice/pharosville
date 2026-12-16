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
