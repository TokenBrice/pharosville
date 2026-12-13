/** The public clock, calendar and camera may change the illustration, never the readings.
 * Both ends of a development pin must agree or the feed can be silently masked. */
export function sceneParams(search: string): URLSearchParams {
  const q = new URLSearchParams(search);
  if (!import.meta.env.DEV) {
    for (const key of ["sea", "debugSea", "debugWake", "lamp", "reach", "cloud", "wind", "front", "frontAt", "rainbow", "breaks", "squall"]) q.delete(key);
    return q;
  }
  for (const key of ["cloud", "wind", "reach"]) {
    const value = q.get(key);
    if (!value?.trim() || !Number.isFinite(Number(value))) q.delete(key);
  }
  if (!/^[0-3]$/.test(q.get("sea") ?? "")) q.delete("sea");
  if (!/^[0-2]$/.test(q.get("lamp") ?? "")) q.delete("lamp");
  return q;
}
