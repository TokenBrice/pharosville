/**
 * P1-03 kōzo washi, printed AFTER the anti-aliasing (shared by the FXAA-pass paper effect in woodblock-post.ts
 * and the FSR1 RCAS fragment): the screen-locked 512² washi fibre at CSS pixels, a
 * trace of pigment pooling in the washes and the ±1/255 IGN dither, all on DISPLAY-referred (sRGB) values. FXAA never
 * smears the grain and RCAS never re-sharpens it: without FSR the paper effect prints it (uPaperOn = 1) and the RCAS
 * pass is off; under FSR the paper effect passes through (uPaperOn = 0) and RCAS prints it once at display resolution
 * (PostChain.syncScreenPass flips both together; uniforms only, never a recompile).
 *
 * The tooth is calibrated as an RMS: WASHI_RMS on High at full strength (a daylit midtone), tier-scaled by uPaperTooth
 * (High 1 · Medium 0.7 · Low 0.35) and softened at night. Both channels are aperiodic: R the fibre, and (P1-A) G the
 * keyblock's mokume (warped cherry grain, knots and baren pressure arcs; bakeWashiPaper WASHI_GRAIN) read from the SAME
 * broad fetch at WASHI_GRAIN_RMS (≤ 0.8 %), so the grain costs no texel, fetch or VRAM the paper did not already pay
 * for, and the quiet-tile check holds. No periodic laid / chain line is baked or printed (zero moiré).
 *
 * P1 remediation *ma*: the fibre's short-period energy moves into broader, gentler washes. The tile is read at
 * WASHI_BROAD.scale CSS px per texel (its 2 px kōzo octave becomes a soft 4 px tooth, cutting the per-pixel Laplacian
 * that failed the 32-px quiet-tile check, σ < 6 and Laplacian variance < 60, on flat sky and calm sea), with only a
 * faint full-rate share for the hairs (the two reads' weights keep the fibre's unit variance, so WASHI_RMS holds); and
 * the tooth eases off the bright, low-detail planes (WASHI_QUIET: a noon sky, a pale washed sea) while the midtones keep
 * their printed-paper tactility.
 */
import * as THREE from "three";
import { WB_BEACON_CORE } from "../../world/woodblock-palette";

/** The tiled washi texture's edge (texels; sampled at one texel per CSS pixel). */
export const WASHI_TILE = 512;
/** High-tier tooth RMS (relative modulation) on a daylit midtone. */
export const WASHI_RMS = 0.02;
/** Measured standard deviation of the baked fibre channel (R − 0.5) of bakeWashiPaper(512) (woodblock-post.test.ts). */
export const WASHI_FIBRE_STD = 0.115;
/** The fibre gain that lands WASHI_RMS: modulation = gain × (R − 0.5). */
export const WASHI_GAIN = WASHI_RMS / WASHI_FIBRE_STD;
/** P1-A the mokume grain's print RMS (relative modulation, High, daylit midtone): a whisper under the fibre. */
export const WASHI_GRAIN_RMS = 0.008;
/** Measured standard deviation of the baked grain channel (G − 0.5) of bakeWashiPaper(512) (woodblock-post.test.ts). */
export const WASHI_GRAIN_STD = 0.125;
/** The grain gain that lands WASHI_GRAIN_RMS: modulation = gain × (G − 0.5), broad read only. */
export const WASHI_GRAIN_GAIN = WASHI_GRAIN_RMS / WASHI_GRAIN_STD;
/** The tooth at full night (share of the day tooth): the velvet night stays deep. */
export const WASHI_TOOTH_NIGHT = 0.35;
/** Pigment pooling in the washes (a darkening on the paper's low fibres) and the bound of the whole paper modulation. */
export const WASHI_POOL = 0.012;
export const WASHI_MOD_MAX = 0.05;
/**
 * The broad wash: the tile's magnification (CSS px per texel) and the two reads' weights (broad, fine; their squares sum
 * to 1, so the printed fibre keeps WASHI_FIBRE_STD and the RMS calibration).
 */
export const WASHI_BROAD = { scale: 2, broad: 0.95, fine: 0.3122 } as const;
/** The tooth eases off bright, low-detail planes: from display luminance y[0] to y[1] it falls to `keep` of itself. */
export const WASHI_QUIET = { y: [0.5, 0.9] as const, keep: 0.4 } as const;
/** Per-tier tooth strength (uPaperTooth). */
export const WASHI_TIER_TOOTH = { high: 1, medium: 0.7, low: 0.35 } as const;

const f3 = (v: number) => v.toFixed(4);

/**
 * GLSL (any GLSL ES 3.00 program): needs `uniform sampler2D uPaper; uniform float uPaperTooth, uPaperNight, uPaperDpr;`
 * declared by the host, which also gates the call on its `uPaperOn`. `c` is display-referred sRGB, `fragCoord` the
 * fragment's device pixel. No derivatives: safe in any control flow.
 */
export const WASHI_GLSL = /* glsl */ `
float wbWashiIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
vec3 wbWashi(vec3 c, vec2 fragCoord) {
  vec2 css = fragCoord / max(uPaperDpr, 0.25);
  // broad gentle washes carry the tooth (the tile magnified ${WASHI_BROAD.scale}x), a faint full-rate share keeps the kozo hairs
  // (P1-A: the broad read also carries the mokume grain in G; the fine read stays fibre only)
  vec2 broadRG = texture(uPaper, css / ${(WASHI_TILE * WASHI_BROAD.scale).toFixed(1)}).rg - 0.5;
  float fine = texture(uPaper, css / ${WASHI_TILE.toFixed(1)} + vec2(0.37, 0.61)).r - 0.5;
  float fibre = ${f3(WASHI_BROAD.broad)} * broadRG.x + ${f3(WASHI_BROAD.fine)} * fine;
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // tooth in warm midtones (deep shadows stay clean, the bright smooth planes quiet: ma), a trace of pooling in the
  // washes, bounded
  float toothK = uPaperTooth * mix(1.0, ${f3(WASHI_TOOTH_NIGHT)}, uPaperNight);
  float paperLit = smoothstep(0.08, 0.35, y) * (1.0 - ${f3(1 - WASHI_QUIET.keep)} * smoothstep(${f3(WASHI_QUIET.y[0])}, ${f3(WASHI_QUIET.y[1])}, y));
  float wash = smoothstep(0.06, 0.25, y) * (1.0 - smoothstep(0.45, 0.7, y));
  float paperMod = toothK * (paperLit * (${f3(WASHI_GAIN)} * fibre + ${f3(WASHI_GRAIN_GAIN)} * broadRG.y)
    - wash * ${f3(WASHI_POOL)} * smoothstep(0.05, 0.35, -fibre));
  c *= 1.0 + clamp(paperMod, -${f3(WASHI_MOD_MAX)}, ${f3(WASHI_MOD_MAX)});
  float dither = wbWashiIgn(fragCoord) + wbWashiIgn(fragCoord + vec2(5.588, 7.31)) - 1.0;
  return max(c + dither / 255.0, vec3(0.0));
}
`;

// ------------------------------------------------------------------------------------------------ softclip

/** Knee of the woodblock softclip: values at or below pass through exactly. */
export const SOFTCLIP_KNEE = 0.85;

/**
 * D1=B beacon-only HDR rolloff (P1-12): above an exposed linear max channel of `from` (1.2) the softclip first mixes the
 * colour toward its own max channel (white at the same max) by up to `k` (45 %, reached at `full` = 3.0), so the
 * Pharos's warm-gold HDR core lifts into B ≈ 0.85 instead of sitting at its hue's chroma-capped ceiling. Only the beacon
 * core (and the sun disc / lightning) carries m > 1.2: every night rung sits far below the 0.85 knee, so on [0, 1.2]
 * the softclip stays strictly hue-preserving, monotone and < 1.0. The max channel itself is untouched by the mix, so
 * the output max stays < 1.0 everywhere.
 */
export const WB_BEACON_ROLLOFF = { from: 1.2, full: 3.0, k: 0.45 } as const;

/** Scalar shoulder: identity on [0, knee], C¹ at the knee, asymptotic to 1. */
export function woodblockSoftclip(x: number, knee = SOFTCLIP_KNEE): number {
  if (x <= knee) return x;
  const r = 1 - knee, y = x - knee;
  return knee + r * (y / (y + r));
}

const smooth01 = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Hue-preserving below the D1=B rolloff: the max channel goes through the shoulder, the other channels keep their ratios
 * to it; past m = 1.2 (beacon-only HDR) they first ease toward the max channel (WB_BEACON_ROLLOFF). CPU twin of
 * wbSoftclip3.
 */
export function woodblockSoftclipRgb(c: readonly [number, number, number], knee = SOFTCLIP_KNEE): [number, number, number] {
  const m = Math.max(c[0], c[1], c[2]);
  if (m <= knee) return [c[0], c[1], c[2]];
  const t = smooth01(WB_BEACON_ROLLOFF.from, WB_BEACON_ROLLOFF.full, m) * WB_BEACON_ROLLOFF.k;
  const k = woodblockSoftclip(m, knee) / m;
  return [(c[0] + (m - c[0]) * t) * k, (c[1] + (m - c[1]) * t) * k, (c[2] + (m - c[2]) * t) * k];
}

/**
 * P1-12 analytical beacon model behind WB_FINISHED_BEACON: the PSI lens core `#FFE0A8` (LENS_STEADY) at an exposed
 * linear max channel of `m`, through wbSoftclip3. The Pharos glass prints that core after its 0.60 B housing clamp at
 * exactly `m` (lighthouse-system PHAROS_CORE: it writes col ÷ uWbExposure and the composite multiplies it back); the ADD
 * bloom only lifts it, and the D1=B rolloff holds the finished Y in [0.853, 0.876] for every m >= 2.6.
 */
export { WB_BEACON_CORE };

/** Finished linear Y of the beacon core `hex` at exposed linear max `m` (woodblockSoftclipRgb, Rec. 709 luma). */
export function woodblockFinishedBeaconY(m: number = WB_BEACON_CORE.m, hex: string = WB_BEACON_CORE.hex): number {
  const c = new THREE.Color(hex);   // sRGB hex → linear working space
  const max = Math.max(c.r, c.g, c.b);
  const f = woodblockSoftclipRgb([c.r / max * m, c.g / max * m, c.b / max * m]);
  return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
}

export const WB_SOFTCLIP_GLSL = /* glsl */ `
float wbSoftclip(float x) {
  const float k = ${SOFTCLIP_KNEE.toFixed(2)};
  if (x <= k) return x;
  float r = 1.0 - k, y = x - k;
  return k + r * (y / (y + r));
}
vec3 wbSoftclip3(vec3 c) {
  c = max(c, vec3(0.0));
  float m = max(max(c.r, c.g), c.b);
  if (m <= ${SOFTCLIP_KNEE.toFixed(2)}) return c;
  // D1=B beacon-only HDR rolloff: past m ${WB_BEACON_ROLLOFF.from.toFixed(1)} the core eases toward white at its own max (the max channel is kept)
  c = mix(c, vec3(m), smoothstep(${WB_BEACON_ROLLOFF.from.toFixed(1)}, ${WB_BEACON_ROLLOFF.full.toFixed(1)}, m) * ${WB_BEACON_ROLLOFF.k.toFixed(2)});
  return c * (wbSoftclip(m) / m);
}
`;

// ------------------------------------------------------------------------------------------------ washi paper

export const WASHI_SIZE = WASHI_TILE;

/**
 * Tileable 512² RG8 washi: R = cellulose fibre tooth (fine kōzo harmonics + long fibres), G = the keyblock's mokume
 * (P1-A: warped cherry-wood grain and baren pressure arcs, WASHI_GRAIN). Deterministic and seamless across every edge so
 * it can be sampled screen-locked with REPEAT wrapping. No coarse macro octave (a 32 px blotch read as camouflage in the
 * cerulean sky): the tooth is WASHI_OCTAVES of 16, 4 and 2 px cells; both channels are recentred to a mean of exactly
 * 0.5 so the paper's (paper - 0.5) modulation carries no net darkening. G replaced the old periodic laid / chain lines
 * (which never printed): it has no fixed period anywhere in the tile, prints at WASHI_GRAIN_RMS from the washi's one
 * broad fetch, and costs no texel or fetch the paper did not already pay for.
 */
export const WASHI_OCTAVES: readonly (readonly [cells: number, weight: number])[] = [[32, 0.12], [128, 0.38], [256, 0.5]];
/**
 * P1-A the G channel. Mokume: `rings` growth rings across the tile on a `slope`-cycle lean, their phase warped by two
 * octaves of the tileable value noise (`warp`: [cells, cycles]) and pulled around `knots` knots (radius `knotR` of the
 * tile, `knotPull` cycles), each ring's latewood a narrow band (cos^`late`). Baren: `arcs` circular pressure arcs
 * (radius `arcR` of the tile, `arcW` texels soft, `arcSpan` rad long, ± `arcAmp`). `mix` is the grain's share, `amp` the
 * channel's swing (kept well inside the 8-bit range: the print gain, not the bake, sets WASHI_GRAIN_RMS).
 */
export const WASHI_GRAIN = {
  rings: 19, slope: 2, warp: [[3, 2.4], [11, 0.55]] as const, late: 3, knots: 4, knotR: 0.06, knotPull: 1.4,
  arcs: 26, arcR: [0.1, 0.24] as const, arcW: 5, arcSpan: [0.7, 1.7] as const, arcAmp: 0.55, mix: 0.7,
  amp: 0.5,
} as const;

export function bakeWashiPaper(size = WASHI_SIZE, seed = 1847): Uint8Array {
  const out = new Uint8Array(size * size * 2);
  const hash = (x: number, y: number, s: number) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s + seed, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const periodic = (x: number, y: number, cells: number, s: number) => {
    const fx = (x / size) * cells, fy = (y / size) * cells;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const w = (a: number) => ((a % cells) + cells) % cells;
    const a = hash(w(x0), w(y0), s), b = hash(w(x0 + 1), w(y0), s), c = hash(w(x0), w(y0 + 1), s), d = hash(w(x0 + 1), w(y0 + 1), s);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  // long fibres: a few hundred short periodic strokes accumulated in a float field
  const fibre = new Float32Array(size * size);
  for (let i = 0; i < 420; i++) {
    const x0 = hash(i, 1, 7) * size, y0 = hash(i, 2, 7) * size, ang = hash(i, 3, 7) * Math.PI, len = 10 + hash(i, 4, 7) * 46;
    const dx = Math.cos(ang), dy = Math.sin(ang), amp = 0.25 + 0.75 * hash(i, 5, 7);
    for (let t = 0; t < len; t += 0.5) {
      const px = Math.floor(x0 + dx * t), py = Math.floor(y0 + dy * t);
      const k = (((py % size) + size) % size) * size + (((px % size) + size) % size);
      fibre[k] = Math.min(1, fibre[k] + amp * (1 - Math.abs(t / len - 0.5) * 1.6) * 0.5);
    }
  }
  // P1-A mokume knots and baren arcs, stamped locally (toroidal) so the bake stays one cheap pass over the tile; the
  // grain's low-frequency warps read a pre-hashed lattice (the same value noise as periodic(), without its per-texel hashes)
  const G = WASHI_GRAIN, knot = new Float32Array(size * size), baren = new Float32Array(size * size);
  const lattice = (cells: number, s: number) => {
    const t = new Float32Array((cells + 1) * (cells + 1));
    for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) t[j * (cells + 1) + i] = hash(i % cells, j % cells, s);
    return (x: number, y: number) => {
      const fx = (x / size) * cells, fy = (y / size) * cells, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty), o = y0 * (cells + 1) + x0;
      const a = t[o]!, b = t[o + 1]!, c = t[o + cells + 1]!, d = t[o + cells + 2]!;
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
  };
  const warpA = lattice(G.warp[0][0], 11), warpB = lattice(G.warp[1][0], 12);
  const wrap = (v: number) => ((v % size) + size) % size;
  for (let i = 0; i < G.knots; i++) {
    const kx = hash(i, 1, 23) * size, ky = hash(i, 2, 23) * size, kr = G.knotR * size * (0.7 + 0.6 * hash(i, 3, 23));
    const reach = Math.ceil(kr * 3);
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const d2 = (dx * dx + dy * dy) / (kr * kr);
      knot[wrap(Math.floor(ky) + dy) * size + wrap(Math.floor(kx) + dx)] += G.knotPull * Math.exp(-d2);
    }
  }
  for (let i = 0; i < G.arcs; i++) {
    const ax = hash(i, 1, 31) * size, ay = hash(i, 2, 31) * size;
    const ar = size * (G.arcR[0] + (G.arcR[1] - G.arcR[0]) * hash(i, 3, 31));
    const a0 = hash(i, 4, 31) * Math.PI * 2, span = G.arcSpan[0] + (G.arcSpan[1] - G.arcSpan[0]) * hash(i, 5, 31);
    const amp = (hash(i, 6, 31) < 0.5 ? -1 : 1) * (0.5 + 0.5 * hash(i, 7, 31));
    const reach = Math.ceil(ar + G.arcW * 3), lo2 = Math.max(0, ar - G.arcW * 3) ** 2, hi2 = (ar + G.arcW * 3) ** 2;
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const r2 = dx * dx + dy * dy;
      if (r2 < lo2 || r2 > hi2) continue;
      const off = (Math.sqrt(r2) - ar) / G.arcW;
      // the baren's stroke: full mid-arc, easing to nothing at both ends
      const t = (((Math.atan2(dy, dx) - a0) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / span;
      if (t >= 1) continue;
      baren[wrap(Math.floor(ay) + dy) * size + wrap(Math.floor(ax) + dx)] += amp * Math.sin(Math.PI * t) * Math.exp(-off * off);
    }
  }
  const R = new Float32Array(size * size), Gc = new Float32Array(size * size);
  let sumR = 0, sumG = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let tooth = 0;
    for (let o = 0; o < WASHI_OCTAVES.length; o++) tooth += WASHI_OCTAVES[o][1] * periodic(x, y, WASHI_OCTAVES[o][0], o + 1);
    const r = tooth * 0.8 + fibre[y * size + x] * 0.35;
    // whole cycles across the tile (rings, slope) and tileable warps: seamless, yet no two rings run the same spacing
    const phase = (G.rings * y + G.slope * x) / size + G.warp[0][1] * (warpA(x, y) - 0.5) + G.warp[1][1] * (warpB(x, y) - 0.5)
      + knot[y * size + x]!;
    const late = (0.5 + 0.5 * Math.cos(phase * Math.PI * 2)) ** G.late;
    const g = G.amp * (G.mix * late + (1 - G.mix) * G.arcAmp * baren[y * size + x]!);
    R[y * size + x] = r; Gc[y * size + x] = g;
    sumR += r; sumG += g;
  }
  // recentre both channels on exactly 0.5 (the finish reads paper - 0.5): zero net bias, then quantise
  const n = size * size, offR = 0.5 - sumR / n, offG = 0.5 - sumG / n;
  for (let i = 0; i < n; i++) {
    out[i * 2] = Math.round(Math.min(1, Math.max(0, R[i] + offR)) * 255);
    out[i * 2 + 1] = Math.round(Math.min(1, Math.max(0, Gc[i] + offG)) * 255);
  }
  return out;
}

export function createWashiPaperTexture(size = WASHI_SIZE): THREE.DataTexture {
  const tex = new THREE.DataTexture(bakeWashiPaper(size), size, size, THREE.RGFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.name = "WoodblockWashi";
  tex.needsUpdate = true;
  return tex;
}
