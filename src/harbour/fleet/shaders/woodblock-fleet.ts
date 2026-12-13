/**
 * The woodblock fleet press (v3 archipelago; fleet-material.ts applies it only when enableWoodblockFleet() was called
 * for the harbour's materials, so the v2 fleet program is unchanged).
 *
 * On top of the shared fleet lighting:
 *   - a 3-step cloth ramp on the light the sail received (shade | lit | sunlit), fwidth-stabilised;
 *   - curved batten seams across the sail (sail uv), one pixel wide at any distance and gone before they alias;
 *   - a double concentric mon-crest ring around the emblem roundel;
 *   - a night silhouette rim, warm paper-gold (#ffe7ab) toward the key light and cool moon-cyan (#9ad2de) away;
 *   - the Shoals figure-ground inversion: dark struck canvas and a sumi hull against the luminous reef;
 *   - DEWS aizuri-e on the decorative cloth;
 *   - the ink attachment (RT1) for the woodblock composite: rig and pennants flagged thin so they never box.
 */
import { WB_INK_GLSL, WB_TONE_GLSL, WOODBLOCK_OBJECT_IDS } from "../../world/shaders/woodblock";

/** Batten seams per sail height and the mon-crest ring radii in emblem uv (roundel radius 0.5). */
export const WOODBLOCK_BATTENS = 5;
export const MON_RINGS: readonly [number, number] = [0.53, 0.585];

export const WOODBLOCK_FLEET_PARS = /* glsl */ `
#ifndef HB_LITE
layout(location = 1) out highp vec4 gInk;
#endif
uniform vec4 uWbShoals;
uniform float uWbExposure;
uniform vec3 uWbRimWarm, uWbRimCool, uWbShoalsCanvas, uWbShoalsHull;
${WB_INK_GLSL}
${WB_TONE_GLSL}
`;

export const WOODBLOCK_FLEET_FINISH = /* glsl */ `
  {
    vec3 wbN = normalize(inverseTransformDirection(normal, viewMatrix));
    vec3 wbV = normalize(cameraPosition - vHbWorld);
    float wbExp = max(uWbExposure, 1e-3);
    bool wbSail = vFleetMisc.z > 0.5 && vFleetMisc.z < 1.5;
    // every derivative in uniform control flow
    float lit = wbLuma(outgoingLight) / max(wbLuma(diffuseColor.rgb), 1e-3) * wbExp;
    float steps = (wbStep(lit, 0.38) + wbStep(lit, 0.78)) * 0.5;
    vec2 su = vFleetUV.xy;
    float q = su.y * ${WOODBLOCK_BATTENS.toFixed(1)} + 0.6 * (su.x - 0.5) * (su.x - 0.5);
    float qw = fwidth(q);
    float er = length(vFleetUV.zw - 0.5), ew = fwidth(er) + 1e-4;
    if (wbSail) {
      // 3-step cloth ramp on the display-relative light the cloth received
      vec3 cloth = diffuseColor.rgb * mix(0.5, 1.0, steps) * mix(1.0, 0.36, uNight);
      // curved batten seams
      float e = abs(fract(q + 0.5) - 0.5), w = min(qw * 1.2, 0.25) + 1e-3;
      float seam = (1.0 - smoothstep(0.03, 0.03 + w, e)) * (1.0 - smoothstep(0.15, 0.3, qw));
      cloth *= 1.0 - 0.22 * seam;
      // double concentric mon-crest ring around the roundel
      if (hbFleetSlot() >= 0.0) {
        float ring = max(1.0 - smoothstep(0.6 * ew, 1.6 * ew, abs(er - ${MON_RINGS[0].toFixed(3)})),
                         1.0 - smoothstep(0.6 * ew, 1.6 * ew, abs(er - ${MON_RINGS[1].toFixed(3)})));
        cloth = mix(cloth, cloth * 0.32, ring * 0.85 * (1.0 - smoothstep(0.02, 0.06, ew)));
      }
      outgoingLight = mix(outgoingLight, cloth / wbExp, 0.8);
    }
    // night silhouette rim light
    float wbRim = pow(1.0 - clamp(abs(dot(wbN, wbV)), 0.0, 1.0), 3.0) * smoothstep(0.2, 0.8, uNight);
    vec3 wbRimCol = mix(uWbRimCool, uWbRimWarm, smoothstep(-0.2, 0.4, dot(wbN, normalize(uSunDir))));
    outgoingLight += wbRimCol * wbRim * 0.22 / wbExp;
    // the Shoals: figure-ground inversion against the luminous reef
    if (uWbShoals.w > 0.5) {
      float wbIn = 1.0 - smoothstep(0.85, 1.0, length(vHbWorld.xz - uWbShoals.xy) / max(uWbShoals.z, 1.0));
      if (wbIn > 0.001) {
        vec3 inv = (wbSail ? uWbShoalsCanvas : uWbShoalsHull) * (0.75 + 0.25 * step(0.5, wbLuma(outgoingLight) * wbExp));
        outgoingLight = mix(outgoingLight, inv / wbExp, wbIn);
      }
    }
    outgoingLight = wbAizuri(outgoingLight, wbSail ? uAizuriSat : mix(1.0, uAizuriSat, 0.5));
  }
`;

export const WOODBLOCK_FLEET_INK = /* glsl */ `
#ifndef HB_LITE
  {
    float wbThin = max(step(vFleetLamp, -1e-4), step(0.5, vFleetRig.z) * step(vFleetMisc.z, 0.5));
    float wbInkW = (vFleetMisc.z > 0.5 && vFleetMisc.z < 1.5) ? 0.6 : 0.9;
    gInk = wbInkTexel(normal, ${WOODBLOCK_OBJECT_IDS.fleet.toFixed(1)}, wbInkW, wbThin, 0.0);
  }
#endif
`;

/** FLEET_LIGHTING with the woodblock finish before the opaque write and the ink attachment after it. */
export function woodblockFleetLighting(fleetLighting: string): string {
  const anchor = "#include <opaque_fragment>";
  const at = fleetLighting.lastIndexOf(anchor);
  if (at < 0) throw new Error("[harbour] woodblock fleet: FLEET_LIGHTING lost its opaque_fragment anchor");
  return `${fleetLighting.slice(0, at)}${WOODBLOCK_FLEET_FINISH}\n  ${anchor}\n${WOODBLOCK_FLEET_INK}${fleetLighting.slice(at + anchor.length)}`;
}
