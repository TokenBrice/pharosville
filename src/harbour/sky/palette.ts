import * as THREE from "three";

/** The painted sun and moon discs' weights by light (keyframe) hour (style C "Northern Light"). */
interface DiscKey { hour: number; sun: number; moon: number }

const DISC_KEYS: readonly DiscKey[] = [
  { hour: 0, sun: 0, moon: 1 },
  { hour: 5.0, sun: 0, moon: 0.9 },
  { hour: 6.2, sun: 0.8, moon: 0.3 },
  { hour: 7.5, sun: 1, moon: 0 },
  { hour: 12, sun: 1, moon: 0 },
  { hour: 16.5, sun: 1, moon: 0 },
  { hour: 18.6, sun: 1, moon: 0 },
  { hour: 19.6, sun: 0.4, moon: 0.6 },
  { hour: 20.8, sun: 0, moon: 1 },
  { hour: 24, sun: 0, moon: 1 },
];

/** The disc weights at `hour`: x sun, y moon, eased between the keys. */
export function discWeights(hour: number, out: THREE.Vector2): THREE.Vector2 {
  const k = DISC_KEYS;
  let i = 0;
  while (i < k.length - 2 && k[i + 1].hour <= hour) i++;
  const a = k[i], b = k[i + 1];
  const f = THREE.MathUtils.smoothstep(hour, a.hour, b.hour);
  return out.set(THREE.MathUtils.lerp(a.sun, b.sun, f), THREE.MathUtils.lerp(a.moon, b.moon, f));
}
