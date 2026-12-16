import type { EngineContext } from "../engine/types";
import { assetUrl } from "../engine/assets";
import { abortable, transport } from "../engine/transport";
import { isAbort } from "../engine/failure";
import { buildSdfMipChain, decodeSdfBytes, type SdfMipLevel } from "./sdf-codec";

/** The baked sea SDF image, rows from minZ: RGBA bytes, and its R (coast distance) channel alone. */
export interface SdfImage {
  readonly data: Uint8Array;
  readonly coast: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** Full deterministic mip chain, level 0 = `data` (present for every real decode; optional for fixtures). */
  readonly mipmaps?: readonly SdfMipLevel[];
}

interface SdfDecodeReply {
  id: number;
  error?: string;
  data?: Uint8Array;
  coast?: Uint8Array;
  width?: number;
  height?: number;
  mipmaps?: SdfMipLevel[];
}

function decodeSdfSync(buffer: ArrayBuffer): SdfImage {
  const decoded = decodeSdfBytes(buffer);
  return { ...decoded, mipmaps: buildSdfMipChain(decoded.data, decoded.width, decoded.height) };
}

/** NSD1 decode + mip chain in the shared decode worker; one-shot so no idle worker outlives boot. */
function decodeSdfInWorker(buffer: ArrayBuffer, signal: AbortSignal): Promise<SdfImage> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./sdf-decode.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return Promise.resolve().then(() => decodeSdfSync(buffer));
  }
  return new Promise<SdfImage>((resolve, reject) => {
    const id = 1;
    let settled = false;
    const finish = (error: Error | null, image?: SdfImage) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      worker.terminate();
      if (error) reject(error); else resolve(image!);
    };
    const onAbort = () => finish(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
    worker.onmessage = (event: MessageEvent<SdfDecodeReply>) => {
      const reply = event.data;
      if (!reply || reply.id !== id) return;
      if (reply.error) { finish(new Error(reply.error)); return; }
      const { data, coast, width, height, mipmaps } = reply;
      if (!data || !coast || !mipmaps || width == null || height == null) {
        finish(new Error("Invalid sea data reply"));
        return;
      }
      finish(null, { data, coast, width, height, mipmaps });
    };
    worker.onerror = (event) => { event.preventDefault(); finish(new Error(event.message || "Sea data decoder failed")); };
    worker.onmessageerror = () => finish(new Error("Sea data decoder reply could not be decoded"));
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener("abort", onAbort, { once: true });
    try { worker.postMessage({ id, buffer }, [buffer]); }
    catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
  });
}

function decodeNsd1(buffer: ArrayBuffer, signal: AbortSignal): Promise<SdfImage> {
  if (typeof Worker === "undefined") return Promise.resolve().then(() => decodeSdfSync(buffer));
  return decodeSdfInWorker(buffer, signal);
}

/**
 * The exact baked sea field decoded ONCE per engine: the sim reads coast, the ocean uploads RGBA.
 * Production NSD1 reconstructs into the final arrays (12 MiB encoded + 20 MiB output maximum).
 * Development retains the authored lossless WebP. Callers only read the shared result.
 */
export function loadSdfImage(ctx: EngineContext, url: string): Promise<SdfImage | null> {
  const cache = ctx.assets.sdfImages;
  let p = cache.get(url);
  if (!p) cache.set(url, (p = decode(url, ctx.signal)));
  return p;
}

async function decode(url: string, lifetime?: AbortSignal): Promise<SdfImage | null> {
  try {
    return await transport(lifetime, async (signal) => {
      url = assetUrl(url);
      const res = await fetch(url, { signal });
      if (!res.ok) return null;
      if (url.endsWith(".bin.br")) return decodeNsd1(await res.arrayBuffer(), signal);
      if (!(res.headers.get("content-type") ?? "").includes("image")) return null;
      const blob = await res.blob();
      signal.throwIfAborted();
      const bmp = await abortable(createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" }), signal, (image) => image.close());
      try {
        signal.throwIfAborted();
        const w = bmp.width, h = bmp.height;
        const c2 = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
        if (!c2) return null;
        c2.drawImage(bmp, 0, 0);
        const px = c2.getImageData(0, 0, w, h).data;
        // the image's top row is z = maxZ (three's flipY convention); runtime rows run from minZ
        const row = w * 4, data = new Uint8Array(w * h * 4), coast = new Uint8Array(w * h);
        for (let j = 0; j < h; j++) data.set(px.subarray((h - 1 - j) * row, (h - j) * row), j * row);
        for (let i = 0; i < coast.length; i++) coast[i] = data[i * 4];
        return { data, coast, width: w, height: h, mipmaps: buildSdfMipChain(data, w, h) };
      } finally { bmp.close(); }
    });
  } catch (error) {
    if (isAbort(error) || lifetime?.aborted) throw error;
    return null;
  }
}
