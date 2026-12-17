/**
 * P1-03 kōzo washi, printed AFTER the anti-aliasing (dependency-free so the FXAA-pass paper effect in woodblock-post.ts
 * and the FSR1 RCAS fragment share it from the engine chunk): the screen-locked 512² washi fibre at CSS pixels, a
 * trace of pigment pooling in the washes and the ±1/255 IGN dither, all on DISPLAY-referred (sRGB) values. FXAA never
 * smears the grain and RCAS never re-sharpens it: without FSR the paper effect prints it (uPaperOn = 1) and the RCAS
 * pass is off; under FSR the paper effect passes through (uPaperOn = 0) and RCAS prints it once at display resolution
 * (PostChain.syncScreenPass flips both together; uniforms only, never a recompile).
 *
 * The tooth is calibrated as an RMS: WASHI_RMS on High at full strength (a daylit midtone), tier-scaled by uPaperTooth
 * (High 1 · Medium 0.7 · Low 0.35) and softened at night. Only the aperiodic fibre (R) channel is printed: the baked
 * laid / chain lines (G) are periodic, so they stay off (zero moiré).
 */

/** The tiled washi texture's edge (texels; sampled at one texel per CSS pixel). */
export const WASHI_TILE = 512;
/** High-tier tooth RMS (relative modulation) on a daylit midtone. */
export const WASHI_RMS = 0.02;
/** Measured standard deviation of the baked fibre channel (R − 0.5) of bakeWashiPaper(512) (woodblock-post.test.ts). */
export const WASHI_FIBRE_STD = 0.115;
/** The fibre gain that lands WASHI_RMS: modulation = gain × (R − 0.5). */
export const WASHI_GAIN = WASHI_RMS / WASHI_FIBRE_STD;
/** The tooth at full night (share of the day tooth): the velvet night stays deep. */
export const WASHI_TOOTH_NIGHT = 0.35;
/** Pigment pooling in the washes (a darkening on the paper's low fibres) and the bound of the whole paper modulation. */
export const WASHI_POOL = 0.012;
export const WASHI_MOD_MAX = 0.05;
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
  float fibre = texture(uPaper, css / ${WASHI_TILE.toFixed(1)}).r - 0.5;
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // tooth in warm highlights and midtones (deep shadows stay clean), a trace of pooling in the washes, bounded
  float toothK = uPaperTooth * mix(1.0, ${f3(WASHI_TOOTH_NIGHT)}, uPaperNight);
  float paperLit = smoothstep(0.08, 0.35, y) * (1.0 - 0.35 * smoothstep(0.85, 1.0, y));
  float wash = smoothstep(0.06, 0.25, y) * (1.0 - smoothstep(0.45, 0.7, y));
  float paperMod = toothK * (paperLit * ${f3(WASHI_GAIN)} * fibre - wash * ${f3(WASHI_POOL)} * smoothstep(0.05, 0.35, -fibre));
  c *= 1.0 + clamp(paperMod, -${f3(WASHI_MOD_MAX)}, ${f3(WASHI_MOD_MAX)});
  float dither = wbWashiIgn(fragCoord) + wbWashiIgn(fragCoord + vec2(5.588, 7.31)) - 1.0;
  return max(c + dither / 255.0, vec3(0.0));
}
`;
