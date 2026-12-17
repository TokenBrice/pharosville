import { rng } from "./rng";

/**
 * KOI (v3 archipelago) — declared decorative. Eight woodblock koi glide lazily round the Stroll Garden's Koi Lagoon in
 * slow ovals and figure-eights, each on its own path, pace and direction. They carry and imply no data.
 *
 * P2-02 (D7 = A): the koi are PRINTED, flat 2D shapes cut into the lagoon's one opaque Pass-A disc
 * (world/koi-lagoon.ts), never a 3D mesh under the swell. This module is the CPU twin of their swim (paths, positions,
 * the ripple ritual) and owns their pigments: ivory, antique gold and slate-blue asagi only, never a red or orange
 * kōhaku (the Rule of One Scarlet reserves scarlet for market alarms; every pigment passes H >= 36° or S <= 0.44).
 */

/** The woodblock pigments a koi may wear (sRGB): kinari ivory, antique gold, slate-blue asagi; sumi for the ink cut. */
export const KOI_PIGMENTS = {
  kinariIvory: "#f2e8cf",
  antiqueGold: "#e0b85c",
  asagiSlate: "#5a7e96",
  sumiInk: "#1a2834",
} as const;
export type KoiPigment = keyof typeof KOI_PIGMENTS;
/**
 * [ground, patch] per coat (koi i wears coat i % 4): kinari ivory with a gold saddle, ogon gold, asagi (a slate back
 * over ivory flanks: the shader prints the patch on the flanks for this coat) and shiro ivory with a slate saddle.
 */
export const KOI_COATS: ReadonlyArray<readonly [KoiPigment, KoiPigment]> = [
  ["kinariIvory", "antiqueGold"], ["antiqueGold", "antiqueGold"], ["asagiSlate", "kinariIvory"], ["kinariIvory", "asagiSlate"],
];
/** The coat index the shader keys its flank pattern on (asagi). */
export const KOI_ASAGI_COAT = 2;

export const KOI_COUNT = 8;
/** Drawn length scale (m): nose at +0.5, tail tip at -0.78 fish units, a little larger than life so they read. */
export const KOI_SCALE = 1.3;
/** The share of the lagoon's semi-axes a path may reach (the fish's own half-length stays clear of the bank). */
export const KOI_PATH_MAX = 0.7, KOI_PATH_MIN = 0.28;

/** The lagoon's water: centre (x, z) and semi-axes (m), and its sea level. */
export interface KoiLagoon { x: number; z: number; rx: number; rz: number; y: number }

/** The lagoon from an island hole outline (its bounding ellipse). */
export function lagoonFrom(hole: ReadonlyArray<readonly [number, number]>, y = 0): KoiLagoon | null {
  if (hole.length < 3) return null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of hole) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, rx: (x1 - x0) / 2, rz: (z1 - z0) / 2, y };
}

/**
 * One fish's path: start angle, angular speed (rad/s, signed: the way round), path scale, sway phase, and its figure
 * (0 an oval, 1 a figure-eight through the middle of the lagoon).
 */
export interface KoiPath { phase: number; speed: number; scale: number; sway: number; eight: 0 | 1 }

export function koiPaths(n = KOI_COUNT, seed = 71): KoiPath[] {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => ({
    phase: r() * Math.PI * 2,
    // a lazy glide: one lap in 70-150 s, most clockwise, a few the other way
    speed: (2 * Math.PI / (70 + r() * 80)) * (i % 4 === 3 ? -1 : 1),
    scale: KOI_PATH_MIN + (KOI_PATH_MAX - KOI_PATH_MIN) * ((i + r() * 0.8) / n),
    sway: r() * Math.PI * 2,
    eight: i % 3 === 1 ? 1 : 0,
  }));
}

/** The figure-eight's lateral gain: sin a · cos a peaks at 0.5, so the eight stays inside the oval of the same scale. */
const EIGHT_K = 1.4;

/** CPU mirror of the shader's path (x, z) at clock t: an oval (or figure-eight) breathing slowly in and out. */
export function koiAt(l: KoiLagoon, p: KoiPath, t: number): [number, number] {
  const a = p.phase + p.speed * t, s = p.scale * (1 + 0.08 * Math.sin(0.23 * t + p.sway));
  const zs = p.eight ? EIGHT_K * Math.sin(a) * Math.cos(a) : Math.sin(a);
  return [l.x + l.rx * s * Math.cos(a), l.z + l.rz * s * zs];
}

/** The GLSL twin of koiAt (uKoiPath[i] = phase, speed, scale, sway; the figure from the path's index). */
export const KOI_PATH_GLSL = /* glsl */ `
vec2 koiAt(vec4 L, vec4 path, float eight, float t) {
  float a = path.x + path.y * t, s = path.z * (1.0 + 0.08 * sin(0.23 * t + path.w));
  float zs = mix(sin(a), ${EIGHT_K.toFixed(2)} * sin(a) * cos(a), eight);
  return L.xy + L.zw * s * vec2(cos(a), zs);
}
`;

/**
 * A koi's kiss: the ring it leaves on the still surface (life.koiRipples, the suikinkutsu trigger). `t0` is on the
 * lagoon's swim clock, which holds under reduced motion (no new kiss; a ring already printed stays as a still ring).
 */
export interface KoiRipple {
  /** ring centre (world x, z; m) */
  readonly x: number;
  readonly z: number;
  /** birth on the lagoon's swim clock (s) */
  readonly t0: number;
  /** the ground pigment of the koi that rose */
  readonly pigment: KoiPigment;
}

/** The ripple ritual: at most one kiss every KOI_RIPPLE_GAP s (+ up to KOI_RIPPLE_JITTER), each ring living KOI_RIPPLE_LIFE s. */
export const KOI_RIPPLE_GAP = 7, KOI_RIPPLE_JITTER = 9, KOI_RIPPLE_LIFE = 3.2;
/** Concurrent ring slots (the shader's uKoiRipple[]): sparse and serene, never more than two. */
export const KOI_RIPPLE_SLOTS = 2;
/** Ring radius (m) at the end of its life (two concentric ink rings, ease-out cubic). */
export const KOI_RIPPLE_RADIUS = 1.6;

/** Deterministic hash in [0, 1) for kiss n. */
const kissHash = (n: number, k: number) => {
  const s = Math.sin(n * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/**
 * The ripple ritual, ticked on the swim clock. Deterministic: kiss n falls at a fixed time and on a fixed fish, so a
 * held clock (reduced motion) never schedules another.
 */
export class KoiRippleRitual {
  private n = 0;
  private nextAt: number;
  private readonly live: KoiRipple[] = [];

  constructor(private readonly lagoon: KoiLagoon, private readonly paths: readonly KoiPath[], start = 0) {
    this.nextAt = start + 2 + kissHash(0, 1) * KOI_RIPPLE_JITTER;
  }

  /** The rings still spreading at clock t (oldest first, at most KOI_RIPPLE_SLOTS). */
  get ripples(): readonly KoiRipple[] { return this.live; }

  /** Advance to clock t; returns true when the live set changed. */
  step(t: number): boolean {
    let changed = false;
    while (t >= this.nextAt && this.paths.length) {
      const i = Math.min(this.paths.length - 1, Math.floor(kissHash(this.n, 2) * this.paths.length));
      const [x, z] = koiAt(this.lagoon, this.paths[i], this.nextAt);
      this.live.push({ x, z, t0: this.nextAt, pigment: KOI_COATS[i % KOI_COATS.length][0] });
      this.n++;
      this.nextAt += KOI_RIPPLE_GAP + kissHash(this.n, 1) * KOI_RIPPLE_JITTER;
      changed = true;
    }
    while (this.live.length && (t - this.live[0].t0 >= KOI_RIPPLE_LIFE || this.live.length > KOI_RIPPLE_SLOTS)) {
      this.live.shift();
      changed = true;
    }
    return changed;
  }
}
