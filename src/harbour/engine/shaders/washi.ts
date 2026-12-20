/**
 * P1-03 kōzo washi, printed AFTER the anti-aliasing (dependency-free so the FXAA-pass paper effect in woodblock-post.ts
 * and the FSR1 RCAS fragment share it from the engine chunk): the screen-locked 512² washi fibre at CSS pixels, a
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
