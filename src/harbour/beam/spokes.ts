import * as THREE from "three";

/**
 * ALEXANDRIAN SHADOW SPOKES (v3 signature): one tiny baked cylindrical visibility map round the Pharos lantern, so the
 * fire's 360° spill can be carved by the eight tholos columns of the lantern gallery (and fall short in the lee of the
 * major islands) with zero runtime shadow passes.
 *
 * Layout: SPOKE_MAP.width azimuth bins (world azimuth, 0 = north / -z, +π/2 = east / +x, u = az / 2π + 0.5, wrapping)
 * × SPOKE_MAP.height rows, R8 (512 × 8 = 4 KB):
 *  - rows 0 … SPOKE_ELEV_ROWS - 1: the gallery's visibility (255 open, 0 behind a column) for an elevation band of
 *    SPOKE_ELEV_DEG (row centre = lo + (row + 0.5) × step), the gallery floor and the entablature cutting every bearing
 *    below / above the open gallery;
 *  - row SPOKE_LAND_ROW: the horizontal distance (÷ SPOKE_LAND_RANGE_M, 255 = no land) to the first land the bearing
 *    crosses past the Pharos's own crag: the lee of a major island, where the fan's light never reaches the water.
 *
 * Deterministic and pure (unit-tested): the same lantern and layout always bake the same bytes. The map never carries
 * data; the columns only shade the decorative spill (the analytical PSI beam is never occluded by it).
 */
export const SPOKE_MAP = { width: 512, height: 8 } as const;
/** The eight tholos columns round the fire: count, ring radius (m), column radius (m) and the first column's bearing. */
export const THOLOS_COLUMNS = { count: 8, ringM: 3.4, radiusM: 0.42, phaseRad: Math.PI / 8 } as const;
/** The open gallery seen from the fire: the floor's lip below and the entablature above (m from the fire's height). */
export const THOLOS_GALLERY = { floorM: -1.25, lintelM: 2.4 } as const;
/** Elevation bands of the gallery rows (deg): row centres from lo to hi. */
export const SPOKE_ELEV_DEG = { lo: -45, hi: 15 } as const;
export const SPOKE_ELEV_ROWS = 7;
export const SPOKE_LAND_ROW = 7;
/** Land distance range (m) of the lee row. */
export const SPOKE_LAND_RANGE_M = 1400;
/** Land closer than this to the lantern (m, horizontal) is the Pharos's own crag: it never casts the lee. */
export const SPOKE_OWN_CRAG_M = 70;

/** One land polygon ring (world x, z). */
export type SpokeRing = ReadonlyArray<readonly [number, number]>;

const TAU = Math.PI * 2;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** World azimuth (rad) of spoke-map column `i` (its centre). */
export function spokeAzimuth(i: number): number {
  return ((i + 0.5) / SPOKE_MAP.width - 0.5) * TAU;
}

/** Centre elevation (rad) of gallery row `r`. */
export function spokeRowElevation(r: number): number {
  const { lo, hi } = SPOKE_ELEV_DEG;
  return THREE.MathUtils.degToRad(lo + ((r + 0.5) / SPOKE_ELEV_ROWS) * (hi - lo));
}

/**
 * Gallery visibility 0..1 at a world azimuth and elevation (rad) from the fire: 0 behind a column (antialiased over
 * `aa` rad of azimuth), 0 under the floor's lip or over the entablature.
 */
export function tholosVisibility(az: number, el: number, aa = TAU / SPOKE_MAP.width): number {
  const C = THOLOS_COLUMNS, G = THOLOS_GALLERY;
  const t = Math.tan(el) * C.ringM;
  const open = THREE.MathUtils.smoothstep(t, G.floorM - 0.15, G.floorM + 0.15) * (1 - THREE.MathUtils.smoothstep(t, G.lintelM - 0.15, G.lintelM + 0.15));
  const half = Math.asin(Math.min(1, C.radiusM / C.ringM));
  const pitch = TAU / C.count;
  const k = Math.round((az - C.phaseRad) / pitch);
  const d = Math.abs(wrap(az - C.phaseRad - k * pitch));
  const clear = THREE.MathUtils.smoothstep(d, half - aa * 0.5, half + aa * 0.5);
  return open * clear;
}

/** Horizontal distance (m) from (x, z) along world azimuth `az` to the first edge of `rings` past `minM`, or Infinity. */
export function landDistanceAlong(x: number, z: number, az: number, rings: readonly SpokeRing[], minM = SPOKE_OWN_CRAG_M): number {
  const dx = Math.sin(az), dz = -Math.cos(az);
  let best = Infinity;
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i]!, b = ring[(i + 1) % n]!;
      const ex = b[0] - a[0], ez = b[1] - a[1];
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-9) continue;
      const ax = a[0] - x, az0 = a[1] - z;
      const t = (ax * ez - az0 * ex) / den;
      const s = (ax * dz - az0 * dx) / den;
      if (s < 0 || s > 1 || t < minM || t >= best) continue;
      best = t;
    }
  }
  return best;
}

/**
 * Bake the spoke map for a lantern at (x, y, z) and the major islands' land rings (the Pharos crag excluded by
 * SPOKE_OWN_CRAG_M). Returns SPOKE_MAP.width × SPOKE_MAP.height bytes, row-major, row 0 first.
 */
export function bakeShadowSpokes(lantern: { x: number; z: number }, rings: readonly SpokeRing[] = []): Uint8Array {
  const W = SPOKE_MAP.width, out = new Uint8Array(W * SPOKE_MAP.height);
  for (let i = 0; i < W; i++) {
    const az = spokeAzimuth(i);
    for (let r = 0; r < SPOKE_ELEV_ROWS; r++) out[r * W + i] = Math.round(255 * tholosVisibility(az, spokeRowElevation(r)));
    const land = landDistanceAlong(lantern.x, lantern.z, az, rings);
    out[SPOKE_LAND_ROW * W + i] = Number.isFinite(land) ? Math.min(254, Math.round(255 * Math.min(1, land / SPOKE_LAND_RANGE_M))) : 255;
  }
  return out;
}

/**
 * Module-level uniforms (like the cloud shadows: one engine per page) the shaft and the woodblock sea bind without a
 * context. uSpokes: the baked map (a 1×1 open texel until the beam bakes it); uSpokesOn: 1 once baked (0 off).
 */
const OPEN = Object.assign(new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType), { needsUpdate: true });
export const shadowSpokeUniforms = {
  uSpokes: { value: OPEN as THREE.Texture } as THREE.IUniform<THREE.Texture>,
  uSpokesOn: { value: 0 } as THREE.IUniform<number>,
};

/** Back to the open stand-in (the beam's dispose): the shaders ignore the map again. */
export function resetShadowSpokes(): void {
  shadowSpokeUniforms.uSpokes.value = OPEN;
  shadowSpokeUniforms.uSpokesOn.value = 0;
}

/** Engine teardown: free the stand-in in the renderer going away; the next one uploads it again (as sun-shadow's placeholders). */
export function releaseSpokePlaceholder(): void { OPEN.dispose(); OPEN.needsUpdate = true; }

/** Wrap the baked bytes in the R8 texture the shaders sample (azimuth repeats, rows clamp, linear). */
export function spokeTexture(data: Uint8Array): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, SPOKE_MAP.width, SPOKE_MAP.height, THREE.RedFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Shared GLSL (needs `uniform sampler2D uSpokes; uniform float uSpokesOn;` in scope): the gallery visibility at a
 * world offset `rel` from the lantern (razor-crisp: the bilinear texel is re-cut by a narrow smoothstep), and the lee
 * test for a horizontal distance `dH` along that bearing. Both 1 while the map is unbaked.
 */
export const SPOKES_GLSL = /* glsl */ `
float hbSpokeU(vec2 relXZ) { return atan(relXZ.x, -relXZ.y) * ${(1 / TAU).toFixed(6)} + 0.5; }
float hbSpokeVis(vec3 rel) {
  if (uSpokesOn < 0.5) return 1.0;
  float el = degrees(atan(rel.y, max(length(rel.xz), 1e-3)));
  float v = (el - (${SPOKE_ELEV_DEG.lo.toFixed(1)})) / ${(SPOKE_ELEV_DEG.hi - SPOKE_ELEV_DEG.lo).toFixed(1)} * ${(SPOKE_ELEV_ROWS / SPOKE_MAP.height).toFixed(4)};
  v = clamp(v, ${(0.5 / SPOKE_MAP.height).toFixed(4)}, ${((SPOKE_ELEV_ROWS - 0.5) / SPOKE_MAP.height).toFixed(4)});
  float s = textureLod(uSpokes, vec2(hbSpokeU(rel.xz), v), 0.0).r;
  return smoothstep(0.42, 0.58, s);
}
float hbSpokeLee(vec2 relXZ, float dH) {
  if (uSpokesOn < 0.5) return 1.0;
  float land = textureLod(uSpokes, vec2(hbSpokeU(relXZ), ${((SPOKE_LAND_ROW + 0.5) / SPOKE_MAP.height).toFixed(4)}), 0.0).r;
  return land > 0.995 ? 1.0 : 1.0 - smoothstep(land * ${SPOKE_LAND_RANGE_M.toFixed(1)}, land * ${SPOKE_LAND_RANGE_M.toFixed(1)} + 40.0, dH);
}
`;
