/**
 * Off-main-thread NSD1 sea decode and deterministic RGBA8 mip chain construction.
 * The decoded coast plane is posted and transferred as soon as level 0 exists so route planning can
 * start immediately; the RGBA bytes and every mip level follow in a second transferable reply.
 * Level 0 shares the decoded RGBA buffer (never transferred twice).
 */
import { buildSdfMipChain, decodeSdfBytes, type SdfMipLevel } from "./sdf-codec";

export interface SdfDecodeRequest { id: number; buffer: ArrayBuffer }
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

export function decodeSdfJob(buffer: ArrayBuffer) {
  const decoded = decodeSdfBytes(buffer);
  return { ...decoded, mipmaps: buildSdfMipChain(decoded.data, decoded.width, decoded.height) };
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SdfDecodeRequest>) => void) | null;
  postMessage(message: SdfDecodeReply, transfer?: Transferable[]): void;
};

scope.onmessage = ({ data: m }) => {
  let decoded: ReturnType<typeof decodeSdfBytes>;
  try {
    decoded = decodeSdfBytes(m.buffer);
  } catch (error) {
    scope.postMessage({ id: m.id, error: error instanceof Error ? error.message : String(error) });
    return;
  }
  const { data, coast, width, height } = decoded;
  // Level 0 is ready: hand the coast plane over first so DataSystem never waits for the GPU mips.
  scope.postMessage({ id: m.id, phase: "coast", coast, width, height }, [coast.buffer as ArrayBuffer]);
  try {
    const mips = buildSdfMipChain(data, width, height).slice(1);
    const transfer: Transferable[] = [data.buffer as ArrayBuffer, ...mips.map((mip) => mip.data.buffer as ArrayBuffer)];
    scope.postMessage({ id: m.id, phase: "mips", data, width, height, mips }, transfer);
  } catch (error) {
    scope.postMessage({ id: m.id, error: error instanceof Error ? error.message : String(error) });
  }
};
