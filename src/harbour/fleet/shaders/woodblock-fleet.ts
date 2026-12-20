/**
 * The woodblock fleet press (v3 archipelago; fleet-material.ts applies it only when enableWoodblockFleet() was called
 * for the harbour's materials, so the v2 fleet program is unchanged).
 *
 * On top of the shared fleet lighting:
 *   - Law 4 night cloth (livery WB_NIGHT_CLOTH): a lower night floor, a cool moonlit sun step, chroma pulled toward
 *     moonlit indigo, and an unselected sail's display luminance capped under the inhabited windows (non-emissive);
 *   - a 3-step mineral-linen cloth ramp on the light the sail received: a Prussian-slate shade (#28445c, a hue pull
 *     at the shade's own value, never a muddy grey) | the clean mid cloth | a sunlit warm kinari highlight;
 *   - bold curved batten ribs across the sail (sail uv), cool sumi-indigo strokes one pixel wide at any distance
 *     and gone before they alias; close in (Passage / Waterline) each rib is hand-inked crisper, a carved ink cut
 *     with a paper-lit lip above it, and the foot of the sail takes a warm timber accent along the boom — both fade
 *     with distance and toward the Atlas (WB_BATTEN_CRISP);
 *   - a crisp double concentric mon-crest ring around the emblem roundel (sumi ink, or pale kinari on dark cloth);
 *   - a subtle sunlit paper-gold (#ffe7ab) rim on the leech and crest, by day under a clear sky only;
 *   - backlit shōji linen (P2-07): looking toward the sun by day, the cloth glows a little toward its sunlit step;
 *   - a night silhouette rim, warm paper-gold (#ffe7ab) toward the key light and cool moon-cyan (#9ad2de) away; DEWS
 *     storms (uAizuriSat) take the gold out of both rims, so no yellow rim prints in a storm;
 *   - the fleet's own lamps (lantern glass, Titan windows, the USDS brazier) in amber and on the night ladder;
 *   - DEWS aizuri-e on the decorative cloth;
 *   - the Shoals figure-ground inversion, applied after the aizuri-e so it always prints crisp: dark struck canvas
 *     and a sumi hull against the luminous reef;
 *   - the ink attachment (RT1) for the woodblock composite: rig and pennants flagged thin so they never box, and a
 *     distant hull seen from a low elevation inked lightly (WB_INK_FAR), so the horizon never fills with boxes.
 *
 * Vertex (WOODBLOCK_FLEET_VERT_PARS, woodblock program only):
 *   - the Atlas sail broadening (atlas-glyph.ts): the cloth widens about its mast as the camera climbs to the Atlas;
 *   - Waterline horizon hygiene: a parked hull's widened rig hairlines past WB_RIG_FAR m, seen from a low elevation,
 *     recede (standing rigging struck, spars thinner and fainter) instead of combing the skyline.
 */
import { linearOf, WB_FLEET_OBJECT_ID_GLSL, WB_INK_GLSL, WB_SCARLET_GUARD_GLSL, WB_TONE_GLSL } from "../../world/shaders/woodblock";
import { NIGHT_LUMINANCE_LADDER } from "../../world/woodblock-palette";
import { ATLAS_GLYPH_RAMP, ATLAS_SAIL_BROADEN } from "../atlas-glyph";
import { WB_NIGHT_CLOTH, WOODBLOCK_CLOTH, WOODBLOCK_CLOTH_RAMP } from "../livery";
import { WOODBLOCK_NAV_LAMPS } from "../riding-lights";

/** Batten seams per sail height and the mon-crest ring radii in emblem uv (roundel radius 0.5). */
export const WOODBLOCK_BATTENS = 5;
export const MON_RINGS: readonly [number, number] = [0.53, 0.585];
/** The woodblock cloth book and its ramp live with the livery (its CPU twin, composedClothHex, reads them). */
export { WOODBLOCK_CLOTH, WOODBLOCK_CLOTH_RAMP };
/**
 * Crisper woodcut battens (2.1): the near rib's ink weight and lip, the warm timber accent along the sail foot (sRGB
 * tint, never the One Scarlet), and the rib-derivative / uAtlasMix bands over which the crispening fades out.
 */
export const WB_BATTEN_CRISP = { ink: 0.8, lip: 0.18, timber: "#9a6a40", timberMix: 0.45, nearQw: [0.04, 0.12], atlas: [0.3, 0.8] } as const;
/**
 * P2-07 backlit shōji linen: looking toward the sun by day (pow(max(dot(-V, sun), 0), `power`) × (1 − uNight) × clear
 * sky) the light comes through the cloth, and the cloth is lifted up to `lift` of the way toward its own warm kinari
 * sunlit step (uWbClothSun): never past it, so the step the CPU twin (composedClothHex, sun) clears of the One Scarlet
 * bounds it, and by night (uNight) it is gone before the Law 4 cloth cap.
 */
export const WB_SHOJI_BACKLIGHT = { lift: 0.42, power: 3 } as const;
/** Day leech / crest rim strength and the uAizuriSat over which it (and the night rim's gold) fades in. */
export const WOODBLOCK_SAIL_RIM = 0.22;
export const WOODBLOCK_RIM_CLEAR: readonly [number, number] = [0.7, 0.95];
/** Horizon hygiene: hull distance (m) and sin(elevation) bands over which a parked hull's far rig recedes. */
export const WB_RIG_FAR: readonly [number, number] = [350, 520];
export const WB_RIG_LOW: readonly [number, number] = [0.12, 0.24];
/**
 * Horizon hygiene, ink: past WB_INK_FAR m at a low elevation (WB_RIG_LOW) a hull's keyline weight fades by up to
 * WB_INK_FAR_FADE, so the hazed sails of a distant row print as soft bokashi silhouettes on the skyline instead of
 * dark boxed outlines (the post inks a silhouette by the occluder's own weight). The Atlas looks down: full ink.
 */
export const WB_INK_FAR: readonly [number, number] = [350, 650];
export const WB_INK_FAR_FADE = 0.75;
/**
 * The fleet's own lamps on the night ladder (Laws 3 and 4): a hull's stern-lantern glass and a wreck's lantern
 * (decorative lantern rung), a Titan's gallery windows (inhabited window rung), the selected / hovered ship's (one
 * rung up), all held at or under their cap in display luminance. They, and the USDS brazier, print in amber
 * (WOODBLOCK_LAMP_AMBER, the nav book's stern lantern): the shared lighting's candle and flame reds sit inside the
 * One Scarlet band.
 */
export const WB_FLEET_LAMP_CAPS = {
  lantern: NIGHT_LUMINANCE_LADDER.decorativeLanternMax,
  window: NIGHT_LUMINANCE_LADDER.inhabitedWindow,
  selected: NIGHT_LUMINANCE_LADDER.selectedShip,
} as const;
export const WOODBLOCK_LAMP_AMBER: string = WOODBLOCK_NAV_LAMPS.stern;
/**
 * VIS-COVE-A3 / P0-14 (Law 4): a wreck by night is a dark hull under the moon, never a warm orange-tan glow with no
 * light source. An unselected wreck piece (the cove's v2 kit, slot ≤ -9, and a v1 hulk, slot -2; never its lantern
 * glass or windows) holds its display luminance at or under `maxY` (under an unselected sail's WB_NIGHT_CLOTH.maxY),
 * takes `indigo` of the moonlit-indigo chroma pull and a cool-only night rim. Gentle: weighted by uNight.
 */
export const WB_WRECK_NIGHT = { maxY: 0.12, indigo: 0.45 } as const;
/** Share of a lamp's colour pulled to the amber hue (at its own luminance). */
export const WB_LAMP_AMBER_PULL = 0.85;
/**
 * Law 5 (P1-15 Moonlit Shoals): both Shoals inversion tones (canvas and hull) print at or under this display-linear Y,
 * so every one of the 20 slots keeps >= 3:1 against the moonlit plate's 0.145 floor ((0.145 + 0.05) / (0.015 + 0.05)).
 */
export const WB_SHOALS_INK_MAX_Y = 0.015;

const f3 = (v: number) => v.toFixed(3);
const glslColor = (hex: string) => `vec3(${linearOf(hex).map(f3).join(", ")})`;

export const WOODBLOCK_FLEET_VERT_PARS = /* glsl */ `
uniform float uAtlasMix;
// Atlas glyph (atlas-glyph.ts): the set cloth broadens about its mast (boom gooseneck, jib tack, yard hinge)
void hbWbAtlasSail(inout vec3 p) {
  if (aMeta.x < 0.5 || aMeta.x > 1.5 || dot(p, p) == 0.0) return;
  float k = smoothstep(${f3(ATLAS_GLYPH_RAMP[0])}, ${f3(ATLAS_GLYPH_RAMP[1])}, uAtlasMix);
  if (k <= 0.0) return;
  p.xz = aPivot.xz + (p.xz - aPivot.xz) * (1.0 + ${f3(ATLAS_SAIL_BROADEN)} * k);
}
#ifdef USE_BATCHING
// Waterline horizon hygiene: far off at a low elevation, a parked hull's widened rig (E27) recedes: her standing
// rigging is struck and her spars pull their hairline in and give way to the air, so a moored row along the
// horizon reads as hulls and a few faint masts, never a dark wireframe comb. p0 = the rig before the floor widened it.
void hbWbRigSoften(inout vec3 p, vec3 p0, inout float cover, mat4 bm) {
  if (hbRigR <= 0.0) return;
  vec3 rel = cameraPosition - (modelMatrix * vec4(bm[3].xyz, 1.0)).xyz;
  float d = length(rel);
  float furl = hbFleetTexel(int(getIndirectIndex(gl_DrawID)), 0).x;
  float k = smoothstep(${f3(WB_RIG_FAR[0])}, ${f3(WB_RIG_FAR[1])}, d)
          * (1.0 - smoothstep(${f3(WB_RIG_LOW[0])}, ${f3(WB_RIG_LOW[1])}, rel.y / max(d, 1e-3)))
          * smoothstep(0.55, 0.9, furl);
  if (k <= 0.0) return;
  if (aPaint.x > 9.5 && aPaint.x < 10.5 && k > 0.35) { p = vec3(0.0); cover = 1.0; return; }
  p = mix(p, p0, 0.5 * k);
  cover = max(cover * (1.0 - 0.6 * k), 0.04);
}
#endif
`;

export const WOODBLOCK_FLEET_PARS = /* glsl */ `
#ifndef HB_LITE
layout(location = 1) out highp vec4 gInk;
#endif
uniform vec4 uWbShoals;
flat varying float vFleetShoaled;   // P0-07: aground on the Shoals (texel 0.w +4, pose.ts hbFleetShoaled)
uniform float uWbExposure, uWbLadderRef;
uniform vec3 uWbRimWarm, uWbRimCool, uWbShoalsCanvas, uWbShoalsHull;
uniform vec3 uWbClothSun, uWbClothShade, uWbBattenInk, uWbMonInk, uWbLampAmber;
uniform float uAtlasMix;
${WB_INK_GLSL}
${WB_FLEET_OBJECT_ID_GLSL}
${WB_TONE_GLSL}
${WB_SCARLET_GUARD_GLSL}
`;

export const WOODBLOCK_FLEET_FINISH = /* glsl */ `
  {
    vec3 wbN = normalize(inverseTransformDirection(normal, viewMatrix));
    vec3 wbV = normalize(cameraPosition - vHbWorld);
    float wbExp = max(uWbExposure, 1e-3);
    bool wbSail = vFleetMisc.z > 0.5 && vFleetMisc.z < 1.5;
    // the paper-gold rims are a clear-sky print: WATCH thins them, ALERT and worse leave none
    float wbClear = smoothstep(${f3(WOODBLOCK_RIM_CLEAR[0])}, ${f3(WOODBLOCK_RIM_CLEAR[1])}, uAizuriSat);
    // every derivative in uniform control flow
    float lit = wbLuma(outgoingLight) / max(wbLuma(diffuseColor.rgb), 1e-3) * wbExp;
    float wbMid = wbStep(lit, 0.38), wbSun = wbStep(lit, 0.78);
    vec2 su = vFleetUV.xy;
    vec2 suw = fwidth(su);
    float q = su.y * ${WOODBLOCK_BATTENS.toFixed(1)} + 0.8 * (su.x - 0.5) * (su.x - 0.5);
    float qw = fwidth(q);
    float er = length(vFleetUV.zw - 0.5), ew = fwidth(er) + 1e-4;
    if (wbSail) {
      // 3-step mineral linen on the display-relative light the cloth received; by night the sunlit step takes the
      // cool moonlight instead of the warm kinari sun
      vec3 c0 = diffuseColor.rgb;
      vec3 wbClothSun = mix(uWbClothSun, ${glslColor(WB_NIGHT_CLOTH.moon)}, uNight);
      vec3 shade = c0 * ${f3(WOODBLOCK_CLOTH_RAMP.shade)} * wbHue(uWbClothShade, ${f3(WOODBLOCK_CLOTH_RAMP.shadeHue)});
      vec3 mid = c0 * ${f3(WOODBLOCK_CLOTH_RAMP.mid)};
      vec3 sun = c0 * ${f3(WOODBLOCK_CLOTH_RAMP.sun)} * wbHue(wbClothSun, ${f3(WOODBLOCK_CLOTH_RAMP.sunHue)});
      // Law 4 (non-emissive): dark v3 brand cloth (texel 5 bit 64) keeps a higher night floor so it still reads
      float wbDark = vSailDye.w > 2.5 ? mod(floor(floor(vPaintB.w + 0.5) / 64.0), 2.0) : 0.0;
      vec3 cloth = mix(mix(shade, mid, wbMid), sun, wbSun) * mix(1.0, mix(${f3(WB_NIGHT_CLOTH.floor)}, ${f3(WB_NIGHT_CLOTH.dark)}, wbDark), uNight);
      // Law 4: the night pulls the cloth's chroma toward moonlit indigo (constant luminance)
      cloth = wbAizuri(cloth, 1.0 - ${f3(WB_NIGHT_CLOTH.indigo)} * uNight);
      // P2-07 backlit shōji linen: toward the sun by day the light shines through the cloth, a warm translucent lift
      // toward its own kinari sunlit step (never past it), clear sky only; gone by night
      float wbShoji = pow(max(dot(-wbV, normalize(uSunDir)), 0.0), ${WB_SHOJI_BACKLIGHT.power.toFixed(1)}) * (1.0 - uNight) * wbClear;
      cloth = mix(cloth, c0 * ${f3(WOODBLOCK_CLOTH_RAMP.sun)} * wbHue(uWbClothSun, ${f3(WOODBLOCK_CLOTH_RAMP.sunHue)}), ${f3(WB_SHOJI_BACKLIGHT.lift)} * wbShoji);
      // bold curved batten ribs: cool sumi-indigo strokes
      float e = abs(fract(q + 0.5) - 0.5), w = min(qw * 1.2, 0.25) + 1e-3;
      float seam = (1.0 - smoothstep(0.045, 0.045 + w, e)) * (1.0 - smoothstep(0.15, 0.3, qw));
      // close in, the rib is hand-inked crisper: a carved ink cut with a paper-lit lip just above it (Passage / Waterline)
      float wbNear = (1.0 - smoothstep(${f3(WB_BATTEN_CRISP.nearQw[0])}, ${f3(WB_BATTEN_CRISP.nearQw[1])}, qw))
        * (1.0 - smoothstep(${f3(WB_BATTEN_CRISP.atlas[0])}, ${f3(WB_BATTEN_CRISP.atlas[1])}, uAtlasMix));
      float cut = 1.0 - smoothstep(0.03, 0.03 + w, e);
      float ribLip = (1.0 - smoothstep(0.02, 0.02 + w, abs(fract(q + 0.5) - 0.5 + 0.075))) * (1.0 - cut);
      cloth = mix(cloth, cloth * uWbBattenInk, mix(0.62 * seam, ${f3(WB_BATTEN_CRISP.ink)} * cut, wbNear));
      cloth += cloth * ${f3(WB_BATTEN_CRISP.lip)} * ribLip * wbNear * (1.0 - 0.6 * uNight);
      // a warm timber accent along the foot of the sail (the boom), close in only
      float foot = (1.0 - smoothstep(0.0, max(0.03, 2.0 * suw.y), 1.0 - su.y)) * step(1e-5, suw.x + suw.y);
      cloth = mix(cloth, cloth * wbHue(${glslColor(WB_BATTEN_CRISP.timber)}, 0.8), ${f3(WB_BATTEN_CRISP.timberMix)} * foot * wbNear);
      // crisp double concentric mon-crest ring around the roundel: sumi ink, pale kinari on dark cloth
      if (hbFleetSlot() >= 0.0) {
        float hw = max(0.009, 0.6 * ew);
        float ring = max(1.0 - smoothstep(hw - 0.5 * ew, hw + 0.5 * ew, abs(er - ${MON_RINGS[0].toFixed(3)})),
                         1.0 - smoothstep(hw - 0.5 * ew, hw + 0.5 * ew, abs(er - ${MON_RINGS[1].toFixed(3)})));
        float pale = 1.0 - smoothstep(0.08, 0.16, wbLuma(cloth));
        vec3 monInk = mix(uWbMonInk, wbClothSun * 0.5 * mix(1.0, 0.36, uNight), pale);
        cloth = mix(cloth, monInk, ring * 0.9 * (1.0 - smoothstep(0.025, 0.07, ew)));
      }
      // sunlit paper-gold leech / crest rim (clear sky, by day, sails with a real cloth uv, a few px wide at most)
      float hasUv = step(1e-5, suw.x + suw.y);
      float leech = 1.0 - smoothstep(0.0, max(0.05, 2.0 * suw.x), 1.0 - su.x);
      float crest = 1.0 - smoothstep(0.0, max(0.04, 2.0 * suw.y), su.y);
      float edge = max(leech, crest) * hasUv * (1.0 - smoothstep(0.15, 0.4, max(suw.x, suw.y)));
      cloth += uWbRimWarm * ${f3(WOODBLOCK_SAIL_RIM)} * edge * wbSun * (1.0 - uNight) * wbClear;
      outgoingLight = mix(outgoingLight, cloth / wbExp, 0.8);
    }
    // the fleet's lamps: amber, never the One Scarlet's red-orange, and held on the night ladder
    bool wbFire = vFleetMisc.z < 0.5 && vPaintA.w < 0.5 && vFleetRig.z < 0.5 && vFleetMisc.w < 0.01 && vHbLocal.y > 3.5
      && ((hbVc.r > 0.78 && hbVc.g > 0.14 && hbVc.g < 0.42 && hbVc.b < 0.06) || (hbVc.r > 0.94 && hbVc.g > 0.52 && hbVc.g < 0.78 && hbVc.b < 0.16));
    bool wbLamp = vFleetMisc.z > 3.5 || wbFire;
    if (wbLamp) {
      float wbY = wbLuma(outgoingLight);
      outgoingLight = mix(outgoingLight, uWbLampAmber * (wbY / max(wbLuma(uWbLampAmber), 1e-4)), ${f3(WB_LAMP_AMBER_PULL)});
    }
    // VIS-COVE-A3: an unselected wreck piece or hulk, not its lantern glass or windows (WB_WRECK_NIGHT)
    float wbWreck = (!wbSail && vFleetMisc.z < 3.5 && (vFleetBrand.a < -8.5 || abs(vFleetBrand.a + 2.0) < 0.5))
      ? 1.0 - smoothstep(0.05, 0.25, vFleetMisc.x) : 0.0;
    float wbWreckK = wbWreck * uNight;
    if (wbWreck > 0.0) outgoingLight = wbAizuri(outgoingLight, 1.0 - ${f3(WB_WRECK_NIGHT.indigo)} * wbWreckK);
    // night silhouette rim light (no gold in a storm; a wreck's is cool only, no warm source lights her)
    // (never on the lamps' glass, windows or fire: they hold their own rung, WB_FLEET_LAMP_CAPS)
    float wbRim = pow(1.0 - clamp(abs(dot(wbN, wbV)), 0.0, 1.0), 3.0) * smoothstep(0.2, 0.8, uNight) * (wbLamp ? 0.0 : 1.0);
    vec3 wbRimCol = mix(uWbRimCool, uWbRimWarm, smoothstep(-0.2, 0.4, dot(wbN, normalize(uSunDir))) * wbClear * (1.0 - wbWreck));
    outgoingLight += wbRimCol * wbRim * 0.22 / wbExp;
    // the lamps' night-ladder cap is the last word on their luminance: after the rim, on the recomputed display Y
    if (wbLamp) {
      float wbCap = vFleetMisc.x > 0.05 ? ${f3(WB_FLEET_LAMP_CAPS.selected)} : vFleetMisc.z > 4.5 ? ${f3(WB_FLEET_LAMP_CAPS.window)} : ${f3(WB_FLEET_LAMP_CAPS.lantern)};
      outgoingLight *= min(1.0, wbCap * uWbLadderRef / max(wbLuma(outgoingLight) * wbExp, 1e-4));
    }
    // the wreck's cap holds after the rim (a grazing cool rim alone adds ~0.13 display Y)
    if (wbWreck > 0.0) {
      float wbWreckY = wbLuma(outgoingLight) * wbExp;
      outgoingLight *= mix(1.0, min(1.0, ${f3(WB_WRECK_NIGHT.maxY)} / max(wbWreckY, 1e-4)), wbWreckK);
    }
    // Law 4: an unselected sail by night is lit cloth, never a lamp: its display luminance stays under WB_NIGHT_CLOTH.maxY
    if (wbSail) {
      float wbSailY = wbLuma(outgoingLight) * wbExp;
      float wbCapK = uNight * (1.0 - smoothstep(0.05, 0.25, vFleetMisc.x));
      outgoingLight *= mix(1.0, min(1.0, ${f3(WB_NIGHT_CLOTH.maxY)} / max(wbSailY, 1e-4)), wbCapK);
    }
    outgoingLight = wbAizuri(outgoingLight, wbSail ? uAizuriSat : mix(1.0, uAizuriSat, 0.5));
    // One Scarlet guard on the lit decorative hull and fittings (V4: a close gilt prow under warm dusk light printed
    // scarlet): the shared wbScarletGuard on the display RGB (x exposure, normalised so a hot highlight keeps its
    // scale), then back ÷ exposure. Never the lamps' amber glass (their own ladder) or the brand cloth (the livery's
    // firewall); the Shoals inversion and the distress chequer (house-flags.ts) print after / apart from it.
    if (!wbSail && !wbLamp) {
      vec3 wbDisp = outgoingLight * wbExp;
      float wbDispK = max(max(wbDisp.r, max(wbDisp.g, wbDisp.b)), 1.0);
      outgoingLight = wbScarletGuard(wbDisp / wbDispK) * wbDispK / wbExp;
    }
    // the Shoals: figure-ground inversion against the luminous reef, after the aizuri-e so it prints crisp. A hull
    // aground there (P0-07: the analytical bit, all 20 slots, outer ring included) inverts whole; the disc only eases
    // a hull drifting in across its rim
    if (uWbShoals.w > 0.5) {
      float wbIn = max(vFleetShoaled, 1.0 - smoothstep(0.92, 1.0, length(vHbWorld.xz - uWbShoals.xy) / max(uWbShoals.z, 1.0)));
      if (wbIn > 0.001) {
        // Law 5: both inverted tones print at <= ${f3(WB_SHOALS_INK_MAX_Y)} display Y (>= 3:1 on the moonlit plate's floor)
        vec3 wbInvB = wbSail ? uWbShoalsCanvas : uWbShoalsHull;
        wbInvB *= min(1.0, ${f3(WB_SHOALS_INK_MAX_Y)} / max(wbLuma(wbInvB), 1e-4));
        vec3 inv = wbInvB * (0.75 + 0.25 * step(0.5, wbLuma(outgoingLight) * wbExp));
        outgoingLight = mix(outgoingLight, inv / wbExp, wbIn);
      }
    }
  }
`;

export const WOODBLOCK_FLEET_INK = /* glsl */ `
#ifndef HB_LITE
  {
    float wbThin = max(step(vFleetLamp, -1e-4), step(0.5, vFleetRig.z) * step(vFleetMisc.z, 0.5));
    float wbInkW = (vFleetMisc.z > 0.5 && vFleetMisc.z < 1.5) ? 0.6 : 0.9;
    vec3 wbRelI = cameraPosition - vHbWorld;
    float wbDI = length(wbRelI);
    wbInkW *= 1.0 - ${f3(WB_INK_FAR_FADE)} * smoothstep(${f3(WB_INK_FAR[0])}, ${f3(WB_INK_FAR[1])}, wbDI)
      * (1.0 - smoothstep(${f3(WB_RIG_LOW[0])}, ${f3(WB_RIG_LOW[1])}, wbRelI.y / max(wbDI, 1e-3)));
    // P1-A each hull its own ink id (WB_FLEET_OBJECT_IDS): overlapping ships keyline against each other
    gInk = wbInkTexel(normal, wbFleetObjectId(hbFleetSlot()), wbInkW, wbThin, 0.0, 0.0);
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

/** The v2 fleet's pose call (fleet-material.ts fleet.2); the woodblock program adds the Atlas sail broadening. */
export const FLEET_POSE_CALL = "hbFleetPose(position, normal);\nvec3 objectNormal = hbFleetN;\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3(tangent.xyz);\n#endif";
export const WOODBLOCK_FLEET_POSE_CALL = FLEET_POSE_CALL.replace("hbFleetPose(position, normal);", "hbFleetPose(position, normal);\nhbWbAtlasSail(hbFleetP);");

/** The v2 fleet's begin_vertex (fleet-material.ts fleet.3); the woodblock program softens the far rig after the floor. */
export const FLEET_BEGIN_VERTEX = "vec3 transformed = hbFleetP;\n#ifdef USE_BATCHING\n  vHullSea.x = batchingMatrix[3].y;\n  float hbRigCover = hbRigFloor(transformed, hbFleetN, batchingMatrix);\n  if (hbRigCover < 1.0) vFleetLamp = -hbRigCover;\n#endif";
export const WOODBLOCK_FLEET_BEGIN_VERTEX = FLEET_BEGIN_VERTEX.replace(
  "  float hbRigCover = hbRigFloor(transformed, hbFleetN, batchingMatrix);\n",
  "  vec3 hbWbP0 = transformed;\n  float hbRigCover = hbRigFloor(transformed, hbFleetN, batchingMatrix);\n  hbWbRigSoften(transformed, hbWbP0, hbRigCover, batchingMatrix);\n",
);
