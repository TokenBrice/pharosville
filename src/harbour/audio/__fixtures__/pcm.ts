/** Byte-exact comparison of two Float32Arrays (faster than Vitest deep toEqual and catches -0/+0 and NaN payloads). */
export function sameSamples(a: Float32Array, b: Float32Array): boolean {
  return a.length === b.length
    && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
}

/** True when every sample in `pcm` is finite. */
export function allFinite(pcm: ArrayLike<number>): boolean {
  for (let i = 0; i < pcm.length; i++) if (!Number.isFinite(pcm[i])) return false;
  return true;
}
