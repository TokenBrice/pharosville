import { BRAND_SAIL, HOVER_DYE_CHROMA } from "./livery";

/** v3 brand cloth far off: its chroma lift (livery BRAND_SAIL.farChroma) and its (lighter) value dim. */
export const FAR_BRAND_CHROMA = BRAND_SAIL.farChroma, FAR_BRAND_DIM = 0.08;
// The same dye, sheer and waterline at either detail level. Selection takes the near colours.
export const FLEET_FAR_FRAG = /* glsl */ `
#ifndef HB_DECL_UNIGHT
#define HB_DECL_UNIGHT
uniform float uNight;
#endif
float hbFarK() { return vPaintC.z; }
// far cloth and its print: value down (~20 %), so a far sail is not the brightest thing on the water; the hue is kept.
// v3 brand cloth (mode 3) keeps its pigment far off instead: chroma up FAR_BRAND_CHROMA when the CPU cleared it of
// the One Scarlet band (texel 5 bit 128, livery.chromaLiftSafe), the value only FAR_BRAND_DIM down. Law 4: by night
// (uNight) the far lift fades out, so a night sail never boosts its chroma.
float hbSailLift() { return vSailDye.w > 2.5 ? mod(floor(floor(vPaintB.w + 0.5) / 128.0), 2.0) : 1.0; }
void hbFarCloth(inout vec3 c) {
  float k = hbFarK();
  if (vSailDye.w > 2.5) {
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = max(mix(vec3(l), c, 1.0 + ${FAR_BRAND_CHROMA.toFixed(3)} * k * hbSailLift() * (1.0 - uNight)), vec3(0.0)) * (1.0 - ${FAR_BRAND_DIM.toFixed(3)} * k);
    return;
  }
  c *= 1.0 - 0.2 * k;
}
// earth pigments: the dye's chroma is capped on the CPU (sailDye); a hovered / selected hull shows it at full chroma,
// unless the lift would carry v3 brand cloth into the One Scarlet band (texel 5 bit 128 clear: red ochre stays ochre)
vec3 hbDyeChroma(vec3 dye) {
  float l = dot(dye, vec3(0.2126, 0.7152, 0.0722));
  return max(mix(vec3(l), dye, 1.0 + ${HOVER_DYE_CHROMA.toFixed(3)} * smoothstep(0.05, 0.5, vFleetMisc.x) * hbSailLift()), vec3(0.0));
}
// One sweep of light under the rail, down to a single pixel at overview.
void hbFarLodHull(inout vec3 c, float t, float aa) {
  float f = smoothstep(0.2, 0.9, hbFarK());
  float edge = mix(0.82, 0.71, f);
  float sheer = smoothstep(edge - aa, edge + aa, t);
  c = mix(c, vPaintB.rgb, sheer);
}
`;
