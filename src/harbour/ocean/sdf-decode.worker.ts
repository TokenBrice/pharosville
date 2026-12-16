/**
 * Off-main-thread NSD1 sea decode and deterministic RGBA8 mip chain construction.
 * Both the decoded planes and every mip level are produced once here and transferred to the
 * main thread exactly once; level 0 shares the decoded RGBA buffer (never transferred twice).
 */
import { buildSdfMipChain, decodeSdfBytes, type SdfMipLevel } from "./sdf-codec";

export interface SdfDecodeRequest { id: number; buffer: ArrayBuffer }
export interface SdfDecodeReply {
  id: number;
  error?: string;
  data?: Uint8Array;
  coast?: Uint8Array;
  width?: number;
  height?: number;
  mipmaps?: SdfMipLevel[];
}

export function decodeSdfJob(buffer: ArrayBuffer) {
  const decoded = decodeSdfBytes(buffer);
  return { ...decoded, mipmaps: buildSdfMipChain(decoded.data, decoded.width, decoded.height) };
}

/** Each distinct output buffer once, in reply order (mip level 0 is the decoded RGBA buffer itself). */
export function sdfTransferables(result: { data: Uint8Array; coast: Uint8Array; mipmaps: readonly SdfMipLevel[] }): ArrayBuffer[] {
  const seen = new Set<ArrayBufferLike>();
  const buffers: ArrayBuffer[] = [];
  for (const bytes of [result.data, result.coast, ...result.mipmaps.map((m) => m.data)]) {
    const buffer = bytes.buffer as ArrayBuffer;
    if (seen.has(buffer)) continue;
    seen.add(buffer);
    buffers.push(buffer);
  }
  return buffers;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SdfDecodeRequest>) => void) | null;
  postMessage(message: SdfDecodeReply, transfer?: Transferable[]): void;
};

scope.onmessage = ({ data: m }) => {
  try {
    const result = decodeSdfJob(m.buffer);
    scope.postMessage({ id: m.id, ...result }, sdfTransferables(result));
  } catch (error) {
    scope.postMessage({ id: m.id, error: error instanceof Error ? error.message : String(error) });
  }
};
