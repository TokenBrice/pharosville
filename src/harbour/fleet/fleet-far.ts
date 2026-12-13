// The same dye, sheer and waterline at either detail level. Selection takes the near colours.
export const FLEET_FAR_FRAG = /* glsl */ `
float hbFarK() { return vPaintC.z; }
// far cloth and its print: value down (~20 %), so a far sail is not the brightest thing on the water; the hue is kept
void hbFarCloth(inout vec3 c) {
  c *= 1.0 - 0.2 * hbFarK();
}
// earth pigments: the dye's chroma is capped on the CPU (sailDye); a hovered / selected hull shows it at full chroma
vec3 hbDyeChroma(vec3 dye) {
  float l = dot(dye, vec3(0.2126, 0.7152, 0.0722));
  return max(mix(vec3(l), dye, 1.0 + 0.45 * smoothstep(0.05, 0.5, vFleetMisc.x)), vec3(0.0));
}
// One sweep of light under the rail, down to a single pixel at overview.
void hbFarLodHull(inout vec3 c, float t, float aa) {
  float f = smoothstep(0.2, 0.9, hbFarK());
  float edge = mix(0.82, 0.71, f);
  float sheer = smoothstep(edge - aa, edge + aa, t);
  c = mix(c, vPaintB.rgb, sheer);
}
`;
