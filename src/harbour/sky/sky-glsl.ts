import { CLOUD_COLS, CLOUD_ROWS } from "./clouds";
import { SUNBREAK_GLSL } from "./cloud-shadow";

export const MAX_BANKS = 8;

/** Keep a quicker value falloff under the cloud deck than on the paper wash. */
export const SKY_GRADIENT_DEG = 3.5;
export const SKY_LIFT_DEG = 1.0;
export const SKY_LIFT = 0.2;

/** E23: the Milky Way's pixels stay under this sky luminance (linear, pre-grade): a fixed cap far below the lit beam. */
export const MILKY_WAY_CAP = 0.13;

/**
 * The painted sky band, evaluated in band space: th = azimuth (deg) relative to the view's forward
 * azimuth, e = elevation (deg) above the backdrop's base line (the pretend horizon).
 * Back to front: gradient + glow, stars, sun/moon discs, cirrus, cloud banks, shakkei hills, haze.
 */
export const SKY_BAND_GLSL = /* glsl */ `
${SUNBREAK_GLSL}
uniform float uTime, uNight;
uniform float uFwdAz, uHorizonDepr;
uniform vec3 uZenith, uHorizon, uHaze, uSunColor;
uniform vec3 uGlowCol, uCloudLight, uCloudMid, uCloudShade, uCloudRim, uMount, uMountLit;
uniform vec4 uSkyK;          // glowK, rimK, snow, stars
uniform vec2 uDiscK;         // sun, moon
uniform vec4 uSunDisc;       // th, e, radius (deg), visibility
uniform vec4 uMoonDisc;      // th, e, radius (deg), visibility
uniform vec4 uMoonPhase;     // W04: phase angle (rad, 0 new, pi full), lit-limb sign (+1 right), illuminated fraction, -
uniform vec4 uLight;         // key th (deg), elevation (rad), W03 camera xz in shadow UV
uniform vec4 uBanks[${MAX_BANKS}];   // th centre, e base, width, height (deg)
uniform vec4 uBankB[${MAX_BANKS}];   // atlas cell, alpha, haze, mirror
uniform sampler2D uCloudAtlas;
uniform sampler2D uSkyNoise;
uniform vec4 uParallax;      // per-layer azimuth shift (deg): far hills, mid hills, near hills, clouds
uniform vec3 uWeather;       // cloud cover, wind, cirrus drift (deg)
uniform float uStorm;        // 0 fair … 1 storm deck (DEWS ALERT and above)
uniform vec4 uDeckK;         // E24: deck structure after the grey grading 0/1, its gain (the result stays within ±25 %), -, -
uniform vec4 uPrecipSky;     // rain, snow, lightning flash, flash azimuth (deg) — the weather director
uniform vec4 uPrecipSkyB;    // flash elevation (deg), curtain wind slant, snow share, -
uniform vec4 uFrontA;        // W01 front: cover from, cover to, storm from, storm to
uniform vec4 uSquall;        // W09 th (deg), strength, W03 sunbreaks 0..1, camera height in shadow UV (M+)
uniform vec3 uClearZen, uClearHor;
uniform vec4 uSeasonSky;     // W10: cirrus amount multiplier, autumn mackerel band 0..1, winter, -
uniform vec4 uTwilight;      // E22: wedge 0..1, anti-solar th (deg), Earth's-shadow top (deg), dawn rays 0..1
uniform vec4 uNightSky;      // W05: Milky Way 0..1, -, band azimuth offset (deg), summer core 0..1
uniform vec4 uMeteor;        // W06: streak start th, e (deg), direction (unit, deg space)
uniform vec4 uMilkyWay;      // E23: tilted 0/1, sin(lean), foot th (deg, view-relative), cos(lean)
uniform vec4 uMeteorB;       // W06: life 0..1, length (deg), brightness, -   // W01: the hour's zenith and horizon before the storm grade (the clearing's sky)
uniform vec4 uFrontB;        // W01 front: line azimuth (deg, band space), travel sign (+1 = toward +th), rain it brings, active 0/1

// this pixel's cover and storm grade: the shown weather, or under a front the weather on its side of the line
float gCov, gStorm, gBehind, gOpening;
// E24: the deck's cell/roll structure here and how much of the deck covers this pixel
float gDeckS, gDeckA;
// W01: 1 behind the front line (the new weather has arrived), 0 ahead of it. Ragged, and leaning: the deck aloft
// runs ahead of its base, so the line sits further on higher up.
float sbFrontSide(float th, float e) {
  float sd = uFrontB.y * (th - uFrontB.x);
  float rag = texture2D(uSkyNoise, vec2(e * 0.11 + 0.53, th * 0.004 + 0.21)).r - 0.5
    + (texture2D(uSkyNoise, vec2(e * 0.37 + 0.19, th * 0.02 + 0.61)).g - 0.5) * 0.6;
  return 1.0 - smoothstep(-4.5, 4.5, sd - e * 0.6 + rag * 7.0);
}

float sbHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float sbNoise1(float x, float seed) { float i = floor(x), f = fract(x); float u = f * f * (3.0 - 2.0 * f); return mix(sbHash(vec2(i, seed)), sbHash(vec2(i + 1.0, seed)), u); }
// Distant peak west of the lantern. The second range descends towards the pass, the third curls
// back up towards the eastern shore. Only the small broken edges use noise, so the gap stays open.
float sbRidge(float x, int layer) {
  float j = float(layer);
  float shoulder = smoothstep(2.0, 12.0, abs(x - 1.0));
  float h = (0.44 + 1.09 * shoulder) * (0.57 + 0.43 * sbNoise1(x * 0.29 + j * 8.2, 23.0));
  h += 0.27 * sbNoise1(x * 0.91, 32.0 + j * 5.0) + 0.10 * sbNoise1(x * 3.7, 7.0 + j);
  if (layer == 0) return h + 2.12 * exp(-abs(x + 12.1) * 0.38) + 1.38 * exp(-abs(x - 15.7) * 0.31);
  if (layer == 1) return 0.75 * h + 1.54 * exp(-abs(x + 10.4) * 0.49) + 0.72 * exp(-abs(x - 13.3) * 0.24);
  return 0.42 * h + 0.48 * exp(-abs(x + 8.6) * 0.36) + 0.38 * exp(-abs(x - 10.7) * 0.29);
}

// A tapered cloud stroke with a broken second edge. Coordinates in degrees on the sky card.
float sbStroke(float x, float y, float width, float aa) {
  if (abs(x) >= 1.0) return 0.0;
  float taper = 1.0 - x * x;
  float d = abs(y + 0.065 * x + 0.045 * sbNoise1(x * 9.0, 8.0));
  float body = 1.0 - smoothstep(-aa, aa + width * 0.55, d - width * taper);
  float edge = 1.0 - smoothstep(0.0, aa + 0.036, abs(d - width * taper - 0.08));
  return taper * (body + 0.33 * edge);
}

// Henyey-Greenstein Mie forward-scattering phase (silver/gold sunlit cloud linings)
float sbHG(float cosT, float g) {
  float g2 = g * g;
  return (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * cosT, 0.06), 1.5);
}

vec3 sbCloudBank(int i, float th, float e, float pxDeg, vec3 c, vec3 Lc, vec3 hazeC) {
  vec4 b = uBanks[i], bi = uBankB[i];
  if (bi.y < 0.002) return c;
  vec2 lc = vec2((th - b.x) / b.z + 0.5, (e - b.y) / b.w);   // parallax is applied per bank on the CPU
  if (lc.x < 0.0 || lc.x > 1.0 || lc.y < 0.0 || lc.y > 1.0) return c;
  if (bi.w > 0.5) lc.x = 1.0 - lc.x;
  float cell = bi.x;
  vec2 uv = (vec2(mod(cell, ${CLOUD_COLS}.0), floor(cell / ${CLOUD_COLS}.0)) + clamp(lc, vec2(0.002), vec2(0.998))) / vec2(${CLOUD_COLS}.0, ${CLOUD_ROWS}.0);
  float lod = max(0.0, log2(max(pxDeg * 256.0 / b.w, 1e-4)));
  vec4 s = textureLod(uCloudAtlas, uv, lod);
  if (s.a < 0.003) return c;
  float nightBank = smoothstep(0.30, 0.85, uNight);
  // softened volumetric normal + sky-dome ambient fill
  vec2 sn = textureLod(uCloudAtlas, uv, lod + 1.8).rg;
  vec3 N = vec3(mix(s.rg, sn, 0.68) * 2.0 - 1.0, 0.0);
  if (bi.w > 0.5) N.x = -N.x;
  N.z = sqrt(max(0.0, 1.0 - dot(N.xy, N.xy)));
  vec3 Ldir = normalize(Lc + vec3(0.0, 0.48, 0.0));
  float ndl = dot(N, Ldir);
  float back0 = clamp(-Ldir.z, 0.0, 1.0);
  // optical translucency baked in s.b (1 = thin wispy edge, 0 = dense interior)
  float trans = s.b;
  float opticalDepth = 1.0 - trans;
  // Beer-Lambert powder effect by day; smooth quiet velvet contrast at night (no chalky daytime cumulus)
  float powder = 1.0 - exp(-max(opticalDepth, 0.08) * 2.8);
  float wrap = mix(mix(0.14, 0.42, back0), 1.0, ndl * 0.5 + 0.5);
  wrap = clamp(wrap * mix(0.86 + 0.22 * powder, 0.72, nightBank) + trans * 0.14 * (1.0 - nightBank), 0.0, 1.0);
  // moon proximity gate (~25° around the moon disc): only nearby clouds catch silver-blue moonlight at night
  vec2 discPos = uNight > 0.55 ? uMoonDisc.xy : uSunDisc.xy;
  float discVis = uNight > 0.55 ? uMoonDisc.w : uSunDisc.w;
  float ang = radians(length(vec2(th - discPos.x, e - discPos.y)));
  float moonSpan = ang / radians(25.0);
  float moonProx = exp(-moonSpan * moonSpan) * uMoonDisc.w;
  float litWeight = mix(1.0, 0.20 + 0.80 * moonProx, nightBank);
  // warm apricot-cream crowns by day; deep velvet midnight indigo-slate at night
  vec3 col = mix(uCloudShade, uCloudMid, smoothstep(0.16, 0.54, wrap) * mix(1.0, 0.75 + 0.25 * moonProx, nightBank));
  col = mix(col, uCloudLight, smoothstep(0.50, 0.84, wrap) * litWeight);
  // vertical atmospheric illumination: sunlit tops, softly shaded bases
  float crownLift = smoothstep(0.08, 0.86, lc.y);
  col *= mix(0.88, 1.07, crownLift * mix(1.0, 0.45 + 0.55 * moonProx, nightBank));
  float baseDark = 1.0 - smoothstep(0.0, 0.44, lc.y);
  col = mix(col, uCloudShade * (1.0 + 0.08 * (1.0 - uNight)), baseDark * 0.48 * (1.0 - smoothstep(0.58, 0.92, wrap)));
  // delicate painterly brushstroke turbulence inside the vapor body
  float pn = texture2D(uSkyNoise, vec2(lc.x * b.z, lc.y * b.w) * 0.042 + float(i) * 0.173).b;
  col *= 0.94 + 0.12 * pn;
  // Henyey-Greenstein Mie forward-scattering silver/gold linings (restricted within ~25° of the moon at night)
  float cosT = cos(min(ang, 3.14159));
  float mie = clamp((sbHG(cosT, 0.64) * 0.13 + sbHG(cosT, 0.26) * 0.26) * (0.25 + 0.75 * discVis), 0.0, 1.55);
  vec2 l2 = Ldir.xy / max(length(Ldir.xy), 1e-3), n2 = N.xy / max(length(N.xy), 1e-3);
  float facing = smoothstep(-0.3, 0.62, dot(n2, l2));
  float rimE = trans * trans;
  float nightRimGate = mix(1.0, moonProx * facing * 0.55, nightBank);
  float silverLining = rimE * (0.22 + 0.58 * back0 + 0.55 * mie * (1.0 - gStorm * 0.65)) * (0.35 + 0.65 * facing) * nightRimGate * uSkyK.y;
  col = mix(col, uCloudRim * mix(1.18, 0.85, nightBank), clamp(silverLining * 0.75, 0.0, 0.84));
  // radiant Mie forward-scattered edge bloom on sunlit golden/dawn wisps; quiet silver moon-rim only near moon
  col += uCloudRim * rimE * (0.12 + 0.32 * mie) * uSkyK.y * (1.0 - gStorm * 0.7) * mix(0.28 + 0.72 * facing, moonProx * facing * facing * 0.28, nightBank);
  // overcast: flatten and cool the light; storm: brooding cold slate thunderheads with subtle silver breaks
  float cov = gCov;
  col = mix(col, mix(uCloudShade, uCloudMid, 0.52), smoothstep(0.55, 1.0, cov) * 0.46);
  float lc0 = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(lc0) * vec3(0.86, 0.94, 1.06) * 0.76, gStorm * 0.62);
  col = mix(col, uCloudRim, gOpening * trans * 0.55);
  // night banks stay deep velvet indigo-slate beside the Pharos (never chalky cutouts)
  col *= mix(1.0, 0.55 + 0.20 * moonProx, nightBank);
  // aerial perspective melts far banks & cloud bottoms seamlessly into the luminous horizon haze
  col = mix(col, mix(uHorizon, hazeC, 0.62), clamp(bi.z + baseDark * 0.28, 0.0, 0.92));
  // feathery underside dissolution prevents sharp flat dark bottom edges against the night sky
  float baseFeather = smoothstep(0.0, 0.18 + 0.24 * nightBank, lc.y + (pn - 0.5) * 0.14);
  return mix(c, col, s.a * bi.y * baseFeather * mix(1.0, 0.82, nightBank) * (1.0 - 0.55 * gOpening));
}

// the night overcast (0 clear … 1 shut): closes with the cover at night (WATCH ≈ broken, ALERT+ shut); the breaks
// drift with the clouds and fill in as the cover thickens
float skyNightDeck(float th, float e) {
  float cov = gCov;
  float closed = smoothstep(0.2, 0.36, cov) * smoothstep(0.25, 0.75, uNight);
  if (closed < 0.002) return 0.0;
  float thd = th - uWeather.z * 2.0;
  float bn = texture2D(uSkyNoise, vec2(thd * 0.016 + 0.47, e * 0.07 + 0.29)).g * 0.75 + texture2D(uSkyNoise, vec2(thd * 0.05 + 0.13, e * 0.19 + 0.71)).r * 0.35;
  float gap = smoothstep(0.7, 0.82, bn) * (1.0 - smoothstep(0.42, 0.58, cov));
  return closed * (1.0 - gap);
}

vec3 skyBand(float th, float e, float pxDeg) {
  gBehind = uFrontB.w > 0.5 ? sbFrontSide(th, e) : 0.0;
  gCov = uFrontB.w > 0.5 ? mix(uFrontA.x, uFrontA.y, gBehind) : uWeather.x;
  gStorm = uFrontB.w > 0.5 ? mix(uFrontA.z, uFrontA.w, gBehind) : uStorm;
  gDeckS = 1.0; gDeckA = 0.0;
  // Warm paper at the waterline, cooler mineral colour above. A front replaces it locally.
  float weather = smoothstep(0.21, 0.61, gCov);
  float warm = 1.0 - smoothstep(0.08, 0.74, uLight.y);
  vec3 paper = mix(vec3(1.21, 1.19, 0.91), vec3(1.49, 0.884, 0.512), warm);
  vec3 high = mix(vec3(0.136, 0.48, 0.56), vec3(0.504, 0.272, 0.28), warm);
  float h = smoothstep(-0.14, 7.2, e);
  vec3 wash = mix(paper, high, 0.76 * h + 0.09 * smoothstep(3.4, 4.0, e));
  wash = mix(wash, mix(vec3(0.085, 0.179, 0.202), vec3(0.002, 0.013, 0.045), h), uNight);
  float t = clamp(e / ${SKY_GRADIENT_DEG.toFixed(2)}, 0.0, 1.0);
  float lift = (1.0 - smoothstep(0.0, ${SKY_LIFT_DEG.toFixed(2)}, e)) * ${SKY_LIFT.toFixed(2)};
  float tg = pow(t, 0.62);
  vec3 c = mix(uHorizon, uZenith, tg);
  c = mix(c, uHorizon * 1.08, lift);
  if (gStorm < uStorm - 0.002) {
    // W01 clearing: behind the line the sky is the hour's own again
    vec3 cc = mix(uClearHor, uClearZen, tg);
    cc = mix(cc, uClearHor * 1.08, lift);
    c = mix(cc, c, gStorm / max(uStorm, 1e-3));
  }
  c = mix(wash, c, weather);
  // ---- E22 twilight (calendar): the Earth's shadow, blue-grey on the horizon opposite the sun, under the pink belt
  //      of Venus; it rises as the sun sinks and fades through the blue hour. Hue, not value: the belt keeps the
  //      sky's own luminance (sub-bloom, below the Pharos), the shadow sits a step darker.
  if (uTwilight.x > 0.002) {
    float tk = uTwilight.x * smoothstep(-0.2, 1.0, cos(radians(th - uTwilight.y))) * (1.0 - smoothstep(0.35, 0.7, gCov));
    float tl = dot(c, vec3(0.299, 0.587, 0.114));
    float bd = (e - uTwilight.z - 0.5) / 0.42;
    c = mix(c, vec3(0.80, 0.90, 1.16) * tl * 0.78, (1.0 - smoothstep(uTwilight.z - 0.3, uTwilight.z + 0.15, e)) * tk * 0.65);
    c = mix(c, vec3(1.30, 0.80, 0.86) * tl * 1.05, exp(-bd * bd) * tk * 0.35);
  }
  // ---- atmospheric Mie horizon bloom toward sun / moon (broad warm aureole + tight luminous solar scatter)
  float sunThrough = uSunDisc.w * (1.0 - smoothstep(0.38, 0.72, gCov));
  float dg = abs(th - uSunDisc.x);
  float glowSun = (exp(-dg / 34.0) * exp(-max(e, 0.0) / 4.2) * 0.68 + exp(-dg / 12.0) * exp(-max(e, 0.0) / 2.5) * 0.52) * sunThrough;
  float dm = abs(th - uMoonDisc.x);
  // focused nocturnal moon aureole (keeps night sea horizon deep velvet indigo instead of a broad milky sheet)
  float glowMoon = exp(-dm / 14.0) * exp(-max(e, 0.0) / 3.4) * uMoonDisc.w * 0.48;
  // Below the strict horizon boundary the final result is always exactly hazeC; no hidden layer contributes.
  vec3 hazeC = uHaze + uGlowCol * (glowSun + glowMoon) * uSkyK.x * 0.40;
  hazeC = mix(hazeC, mix(uHorizon, uSunColor, 0.25) * 1.15, (1.0 - smoothstep(0.84, 0.97, gCov)) * smoothstep(0.2, 0.6, gStorm) * 0.3 * (1.0 - 0.6 * uNight));
  if (e < 0.0) return hazeC;
  // W03: invert thR/eR at mean sea level, sharing the water's footprint with the painted sky.
  float gap = 0.0;
  gOpening = 0.0;
  if (uSquall.w > 0.0) {
    float az = uFwdAz + radians(th);
    float d = uSquall.w / max(tan(uHorizonDepr + radians(e)), 0.001);
    gap = hbSunbreak(uSkyNoise, uLight.zw + vec2(sin(az), -cos(az)) * d);
    gOpening = gap * uSquall.z * (1.0 - smoothstep(9.0, 14.0, e));
    c += uCloudRim * (0.10 * gOpening);
  }
  c += uGlowCol * (glowSun + glowMoon) * uSkyK.x * 0.62 * weather;
  // overcast greys the sky
  float lum = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(c, vec3(lum) * vec3(0.96, 0.98, 1.02), smoothstep(0.4, 1.0, gCov) * 0.5);

  // Sparse fixed pinpricks. Fade before the mountains and soften the smallest on compact screens.
  if (uSkyK.w > 0.01 && e > 0.22) {
    float clear = 1.0 - smoothstep(0.18, 0.56, gCov);
    float fadeE = smoothstep(0.22, 1.35, e);
    vec2 sp = vec2(th * 1.2, e * 1.4);
    vec2 cell = floor(sp);
    float star = sbHash(cell);
    vec2 offset = fract(sp) - 0.2 - 0.6 * vec2(sbHash(cell + 3.1), sbHash(cell + 8.4));
    float size = 0.018 + 0.018 * sbHash(cell + 5.5);
    float footprint = max(size, pxDeg);
    float point = 1.0 - smoothstep(0.0, footprint + size, length(offset));
    c += vec3(0.88, 0.82, 0.66) * step(0.78, star) * point * (size / footprint) * uSkyK.w * clear * fadeE;
    // W05 the Milky Way on clear nights: serene painterly celestial arch with dark obscuring dust rifts
    if (uNightSky.x > 0.01) {
      float mth = th + uNightSky.z;
      float axis = e - (4.2 + 2.1 * sin(radians(mth) * 1.25));
      float n1 = texture2D(uSkyNoise, vec2(mth * 0.019 + 0.17, e * 0.085 + 0.43)).r;
      float n2 = texture2D(uSkyNoise, vec2(mth * 0.064 + 0.61, e * 0.22 + 0.09)).g;
      float n3 = texture2D(uSkyNoise, vec2(mth * 0.14 + 0.29, e * 0.42 + 0.73)).b;
      float width = 1.05 + 0.55 * n1;
      // E23: the band leans through the visible band instead, from its foot on the horizon out of the frame top:
      //      narrower, ragged-edged and clumped into star clouds (a smooth shaft would read as a second beam)
      if (uMilkyWay.x > 0.5) {
        axis = (th - uMilkyWay.z) * uMilkyWay.y - e * uMilkyWay.w + (n2 - 0.5) * 0.7;
        width = 0.45 + 0.4 * n1;
      }
      float body = exp(-axis * axis / (width * width)) * (0.42 + 0.68 * n1 + 0.22 * n3);
      if (uMilkyWay.x > 0.5) body *= 0.2 + 1.3 * smoothstep(0.25, 0.85, texture2D(uSkyNoise, vec2((th - uMilkyWay.z) * 0.21 + 0.29, e * 0.33 + 0.71)).b);
      float dust = smoothstep(0.52, 0.80, n2) * exp(-axis * axis / 0.42) * 0.52;
      float coreK = uNightSky.w * smoothstep(0.25, 1.0, cos(radians(mth)));
      vec3 mwCol = mix(vec3(0.72, 0.79, 0.98), vec3(0.96, 0.89, 0.84), coreK * 0.45);
      vec3 mw = mwCol * body * (1.0 - dust) * (1.0 + 0.85 * coreK);
      vec3 mwAdd = mw * uNightSky.x * 0.115 * fadeE * (1.0 - gCov * 0.72);
      if (uMilkyWay.x > 0.5) {
        // E23: 2.5x the river's own light under a fixed palette cap, so the river never outranks the fire
        mwAdd = mw * uNightSky.x * 0.06 * fadeE * (1.0 - gCov * 0.7);
        mwAdd *= 2.5;
        mwAdd *= clamp((${MILKY_WAY_CAP.toFixed(3)} - dot(c, vec3(0.299, 0.587, 0.114))) / max(dot(mwAdd, vec3(0.299, 0.587, 0.114)), 1e-5), 0.0, 1.0);
      }
      c += mwAdd;
    }
    // W06 a meteor: a thin warm streak with a fading tail, under a second (never a flash, never like lightning)
    if (uMeteorB.x > 0.0 && uMeteorB.x < 1.0) {
      vec2 p = vec2(th, e) - uMeteor.xy;
      float along = dot(p, uMeteor.zw);
      float across = abs(p.x * uMeteor.w - p.y * uMeteor.z);
      float head = uMeteorB.x * uMeteorB.y;
      float tail = clamp(1.0 - (head - along) / (uMeteorB.y * 0.45), 0.0, 1.0) * step(along, head) * step(0.0, along);
      float line = 1.0 - smoothstep(pxDeg * 0.5, pxDeg * 1.4, across);
      float life = sin(uMeteorB.x * 3.14159);
      c += vec3(1.0, 0.93, 0.8) * line * tail * tail * life * uMeteorB.z * clear;
    }
  }
  // Keep the sea glint separate. The storm deck takes both discs out before the rain arrives.
  if (sunThrough > 0.001) {
    float d = length(vec2((th - uSunDisc.x) * 0.953, e - uSunDisc.y));
    float disc = 1.0 - smoothstep(uSunDisc.z - pxDeg, uSunDisc.z + pxDeg, d);
    vec3 vermilion = mix(vec3(1.62, 0.92, 0.45), vec3(1.51, 0.106, 0.042), warm);
    float visible = sunThrough * uDiscK.x;
    c += vec3(0.265, 0.107, 0.041) * exp(-d * 0.42) * visible;
    c = mix(c, vermilion, disc * visible);
  }
  if (uMoonDisc.w > 0.001) {
    vec2 md = vec2((th - uMoonDisc.x) * 0.956, e - uMoonDisc.y);
    float d = length(md);
    float r = uMoonDisc.z;
    float disc = 1.0 - smoothstep(r - pxDeg, r + pxDeg, d);
    vec2 mu = md / r;
    // W04 tonight's phase: a soft terminator (the lit limb mirrors south of the equator) and faint earthshine
    vec3 mN = vec3(mu, sqrt(max(0.0, 1.0 - dot(mu, mu))));
    float lit = smoothstep(-0.06, 0.12, dot(mN, vec3(sin(uMoonPhase.x) * uMoonPhase.y, 0.0, -cos(uMoonPhase.x))));
    float illum = uMoonPhase.z;
    float visible = uMoonDisc.w * uDiscK.y * (1.0 - gStorm);
    c += vec3(0.11, 0.17, 0.19) * exp(-0.91 * d) * visible * (0.12 + 0.88 * illum);
    c = mix(c, mix(vec3(0.024, 0.053, 0.094), vec3(1.38, 1.25, 0.87), lit), disc * visible);
  }
  // Open sky between the strokes over the lantern and the passage. Drift follows the shared wind.
  if (weather < 1.0 && e > 1.15) {
    float x = mod(th + uParallax.w - uWeather.z + 30.0, 60.0) - 30.0;
    float stroke = sbStroke((x + 12.4) / 8.8, e - 4.5, 0.14, pxDeg)
      + sbStroke((x - 3.6) / 10.5, e - 5.04, 0.085, pxDeg)
      + sbStroke((x - 14.8) / 7.5, e - 3.76, 0.21, pxDeg)
      + sbStroke((x - 7.4) / 6.2, e - 1.86, 0.11, pxDeg);
    stroke *= mix(1.0, 0.5 + sbNoise1(x * 1.4 + e, 14.0), uSeasonSky.y);
    float light = stroke * (0.49 - 0.41 * uNight) * uSeasonSky.x * (1.0 - weather);
    c = mix(c, mix(paper, vec3(0.18, 0.24, 0.29), uNight), light);
  }
  // The bank atlas is for rising cover. Calm skies do no per-bank sampling.
  if (weather > 0.001) {
    float cosL = cos(uLight.y);
    for (int i = 0; i < ${MAX_BANKS}; i++) {
      float dl = radians(uLight.x - uBanks[i].x);
      vec3 Lc = vec3(sin(dl) * cosL, sin(uLight.y), -cos(dl) * cosL);
      c = mix(c, sbCloudBank(i, th, e, pxDeg, c, Lc, hazeC), weather);
    }
  }
  // ---- storm deck: a low brooding slate overcast rolling over the band, with rain veils hanging to the horizon.
  float nightDeck = skyNightDeck(th, e);
  float strip = 0.0;
  float deckSeam = 0.5, deckDn = 0.5;
  if (gStorm > 0.002 || nightDeck > 0.002) {
    float thd = th - uWeather.z * 2.0;
    float dn = texture2D(uSkyNoise, vec2(thd * 0.011, e * 0.05 + 0.13)).r * 0.7 + texture2D(uSkyNoise, vec2(thd * 0.034, e * 0.13) + 0.31).g * 0.4;
    // W02 structure: brooding thunderhead cells with darker bellies, luminous seams, and low wind-aligned rolls
    float cn = texture2D(uSkyNoise, vec2(thd * 0.055 + 0.37, e * 0.42 + 0.11)).g;
    float seam = 1.0 - abs(cn * 2.0 - 1.0);
    deckSeam = seam; deckDn = dn;
    float roll = 0.5 + 0.5 * sin(e * 2.3 + (texture2D(uSkyNoise, vec2(thd * 0.008, 0.83)).r - 0.5) * 5.0);
    // W02: a pale strip of clear sky under the deck at the far horizon, closing at DANGER
    strip = smoothstep(0.15, 0.4, e) * (1.0 - smoothstep(0.75, 1.5, e)) * (1.0 - smoothstep(0.84, 0.97, gCov)) * smoothstep(0.2, 0.6, gStorm);
    float deckA = smoothstep(0.30, 0.70, dn + e * 0.05) * smoothstep(0.1, 1.4, e) * gStorm;
    deckA = max(deckA, smoothstep(0.9, 1.9, e) * smoothstep(0.55, 0.9, gStorm) * 0.92) * (1.0 - strip * 0.9);
    deckA *= 1.0 - 0.50 * gOpening;
    vec3 deckC = mix(uCloudShade, uCloudMid, 0.18 + 0.46 * smoothstep(0.42, 0.92, dn));
    float ld = dot(deckC, vec3(0.299, 0.587, 0.114));
    // deep Prussian-slate storm cells (cold blue-grey, never warm stale-data fog #A3A09B)
    deckC = mix(deckC, vec3(ld) * vec3(0.82, 0.92, 1.08), 0.72) * 0.78;
    // suppress ridged seam/roll contour loops completely on clear/WATCH nights (uNight > 0.3 && gStorm < 0.35)
    float nightCalm = smoothstep(0.30, 0.60, uNight) * (1.0 - smoothstep(0.25, 0.55, gStorm));
    float stormMod = smoothstep(0.15, 0.50, gStorm) * (1.0 - nightCalm);
    gDeckS = mix(1.0, mix(0.76, 1.15, smoothstep(0.32, 0.94, seam)) * mix(0.92, 1.06, roll), stormMod);
    deckC *= mix(gDeckS, 1.0, uDeckK.x);
    gDeckA = max(deckA, nightDeck * smoothstep(0.3, 0.6, gStorm));
    // silver-lined atmospheric breaks between storm cells in ALERT/WARNING (sealing shut at DANGER)
    float cellBreak = smoothstep(0.76, 0.96, seam * (0.65 + 0.45 * dn)) * (1.0 - smoothstep(0.80, 0.96, gCov)) * (1.0 - uNight * 0.75);
    deckC += mix(uCloudRim, vec3(0.86, 0.93, 1.04), 0.55) * cellBreak * 0.22;
    // the closed night deck: smooth, quiet velvet indigo-slate veil at WATCH (zero oil-slick contour rings), brooding cover from ALERT+
    float nightVeil = nightDeck * mix(0.26, 0.94, smoothstep(0.34, 0.58, gCov)) * smoothstep(0.20, 1.45, e + (dn - 0.5) * 0.75);
    vec3 nightC = mix(uZenith, uCloudShade, 0.65) * (0.78 + 0.24 * smoothstep(0.25, 0.85, dn)) * mix(1.0, 0.70, smoothstep(1.0, 7.0, e));
    c = mix(c, mix(deckC, nightC, nightDeck), max(deckA * 0.93, nightVeil));
    float vx = texture2D(uSkyNoise, vec2(thd * 0.021, 0.37)).g;
    float streak = texture2D(uSkyNoise, vec2(thd * 0.5 + e * 0.35, e * 0.03)).b;
    float veil = smoothstep(0.55, 0.78, vx) * (1.0 - smoothstep(0.2, 3.0, e)) * smoothstep(0.35, 0.9, gStorm);
    c = mix(c, deckC * 0.90, veil * (0.4 + 0.35 * streak) * (1.0 - strip * 0.7));
    // the strip: the far sea-sky still in sun beyond the storm (marine-painting light)
    vec3 stripC = mix(uHorizon, uSunColor, 0.25) * 1.25 + uGlowCol * uSkyK.x * 0.15;
    c = mix(c, stripC, strip * 0.55 * (1.0 - 0.6 * uNight));
  }
  // ---- W01 shelf cloud: a dark rolled lip on the front's leading edge (rising only), its crown lit from above
  if (uFrontB.w > 0.5 && uFrontA.w > uFrontA.z + 0.05) {
    float sd = uFrontB.y * (th - uFrontB.x) - e * 0.6;
    float wob = texture2D(uSkyNoise, vec2(th * 0.03 + 0.7, 0.37)).g - 0.5;
    float lipTop = 2.3 + wob * 0.8 - 0.12 * sd, lipBot = 0.75 + wob * 0.4;
    float lip = (1.0 - smoothstep(-0.5, 2.5, sd)) * smoothstep(-14.0, -4.0, sd)
      * smoothstep(lipBot - 0.15, lipBot + 0.2, e) * (1.0 - smoothstep(lipTop - 0.25, lipTop + 0.1, e));
    float k = clamp((uFrontA.w - uFrontA.z) * 1.6, 0.0, 1.0);
    vec3 lipC = mix(uCloudShade, uCloudMid, 0.15) * vec3(0.84, 0.92, 1.06) * 0.62;
    lipC = mix(lipC, uCloudRim * 0.8 + uSunColor * 0.1, smoothstep(lipTop - 0.55, lipTop - 0.1, e) * 0.45 * (1.0 - uNight * 0.7));
    c = mix(c, lipC, lip * k * 0.9);
  }
  // ---- lightning: volumetric cloud-interior sheet illumination bursting through thunderhead seams
  if (uPrecipSky.z > 0.002) {
    vec2 fOff = vec2((th - uPrecipSky.w) / 10.5, (e - uPrecipSkyB.x) / 3.2);
    float fd = length(fOff);
    float body = smoothstep(0.08, 1.15, e) * (0.4 + 0.6 * uStorm);
    // cloud fissures blaze brightly while dense foreground thunderhead bellies stay dramatically silhouetted
    float fissure = smoothstep(0.24, 0.88, deckSeam * 0.72 + (1.0 - deckDn) * 0.42);
    float coreGlow = exp(-fd * fd * 1.35) * (0.85 + 1.55 * fissure);
    float sheetGlow = exp(-fd * 0.52) * (0.28 + 0.62 * fissure);
    float seaBounce = exp(-abs(th - uPrecipSky.w) / 18.0) * (1.0 - smoothstep(0.0, 1.6, e)) * 0.24;
    vec3 coreCol = vec3(0.92, 0.95, 1.0);
    vec3 scatterCol = vec3(0.58, 0.70, 1.0);
    c += (coreCol * coreGlow * 1.65 * body + scatterCol * (sheetGlow * 0.85 * body + seaBounce + 0.10)) * uPrecipSky.z;
  }
  // ---- W03 sunbreaks: faint crepuscular shafts fanning down from the sun through the gaps in the cloud
  //      (E22: on a clear dawn the low sun throws them up through the bank beside it instead)
  float rayK = max(uSquall.z, uTwilight.w);
  if (rayK > 0.002 && uSunDisc.w > 0.01) {
    vec2 v = vec2(th - uSunDisc.x, e - uSunDisc.y);
    float dawnRays = step(uSquall.z, uTwilight.w - 0.002);
    v.y *= 1.0 - 2.0 * dawnRays;
    if (v.y < 0.0) {
      float r = length(v);
      float rays = smoothstep(0.5, 0.9, sbNoise1(atan(v.x, -v.y) * 9.0 + 3.0, 7.0));
      if (uSquall.w <= 0.0) gap = smoothstep(0.4, 0.7, texture2D(uSkyNoise, vec2((th - uWeather.z * 2.0) * 0.02 + 0.4, e * 0.08 + 0.2)).g);
      c += uSunColor * rays * max(gap, dawnRays) * exp(-r / mix(9.0, 4.5, dawnRays)) * smoothstep(0.3, 1.5, r) * rayK * uSunDisc.w * 0.16;
    }
  }
  // ---- W09 the passing squall: one darker bank with its own rain curtain, walking along the wind
  if (uSquall.y > 0.002) {
    float sqd = (th - uSquall.x) / 5.5;
    float sqm = uSquall.y * exp(-sqd * sqd);
    if (sqm > 0.003) {
      vec3 sqC = mix(uCloudShade, uCloudMid, 0.3) * vec3(0.88, 0.95, 1.06) * 0.85;
      float bank = smoothstep(0.7, 1.6, e) * (1.0 - smoothstep(3.5, 5.5, e + (texture2D(uSkyNoise, vec2(th * 0.06, 0.15)).r - 0.5) * 2.0));
      c = mix(c, sqC, sqm * bank * 0.75);
      float streak = texture2D(uSkyNoise, vec2(th * 0.9 + e * uPrecipSkyB.y * 1.6, e * 0.05 - uTime * 0.02)).b;
      float hang = (1.0 - smoothstep(0.5, 1.9, e)) * smoothstep(-0.2, 0.2, e);
      c = mix(c, sqC * 0.95, sqm * hang * (0.4 + 0.3 * streak));
    }
  }
  // Three overlapping washes. Rain veils and stale-data fog remain in front of every ridge.
  if (e < 4.7) {
    float feet = smoothstep(0.0, 0.72, e);
    vec3 ink = mix(vec3(0.042, 0.166, 0.18), vec3(0.136, 0.147, 0.166), warm);
    ink = mix(ink, vec3(0.004, 0.015, 0.044), uNight);
    ink = mix(ink, mix(uMount, uMountLit, 0.25), 0.55 * weather);
    for (int i = 0; i < 3; i++) {
      float x = th + uParallax[i];
      float ridge = sbRidge(x, i);
      float softness = pxDeg + 0.13 * (1.0 - feet);
      float cover = 1.0 - smoothstep(-softness, softness, e - ridge);
      float density = 0.18 + 0.20 * float(i) + 0.22 * feet;
      float frost = smoothstep(2.75, 3.5, e + 0.28 * sbNoise1(x * 1.1, 17.0)) * uSkyK.z * uSeasonSky.z;
      c = mix(c, mix(ink, uCloudLight, 0.72 * frost), cover * density * (1.0 - 0.84 * gStorm));
    }
  }
  // ---- precipitation hanging from the deck: grey rain shafts slanting with the wind, soft white snow veils
  {
    float pr = uPrecipSky.x, ps = uPrecipSky.y;
    // W01: behind the front its own rain is already falling out over the sea (before it reaches the harbour), or
    // has already stopped behind a clearing line
    if (uFrontB.w > 0.5) {
      float snowF = uPrecipSkyB.z;
      float fb = gBehind * smoothstep(0.0, 10.0, -uFrontB.y * (th - uFrontB.x) + 4.0);
      pr = mix(pr, uFrontB.z * (1.0 - snowF), fb); ps = mix(ps, uFrontB.z * snowF, fb);
    }
    if (pr + ps > 0.01) {
      float thd = th - uWeather.z * 2.0;
      float slant = uPrecipSkyB.y;
      float shaftX = thd * 0.045 + e * slant * 0.08;
      float cells = texture2D(uSkyNoise, vec2(shaftX, 0.71)).r * 0.75 + texture2D(uSkyNoise, vec2(shaftX * 2.7, 0.29)).g * 0.4;
      float shaft = smoothstep(0.62 - 0.35 * max(pr, ps), 0.9 - 0.25 * max(pr, ps), cells);
      float fine = texture2D(uSkyNoise, vec2(thd * 0.9 + e * slant * 1.6, e * 0.05 - uTime * 0.02)).b;
      float hang = (1.0 - smoothstep(0.4, 4.5, e)) * smoothstep(-0.2, 0.2, e);
      vec3 rainC = mix(c, mix(uCloudShade, uCloudMid, 0.35) * 0.85, 0.85);
      c = mix(c, rainC, shaft * hang * pr * (0.55 + 0.25 * fine) * (0.45 + 0.55 * gStorm));
      vec3 snowC = mix(uCloudLight, uHaze, 0.5) * mix(1.0, 0.45, uNight);
      c = mix(c, snowC, shaft * hang * ps * (0.45 + 0.2 * fine));
      // the heavier it falls, the more the distance greys out (visibility, not fog): cold slate, heavier on the
      // upwind side the weather comes from (W02)
      float upw = 1.0 + 0.6 * clamp(-th * sign(slant) / 30.0, -1.0, 1.0) * smoothstep(0.02, 0.2, abs(slant));
      vec3 slate = mix(uCloudShade, uCloudMid, 0.4) * vec3(0.88, 0.96, 1.08);
      c = mix(c, slate, clamp((1.0 - smoothstep(0.0, 6.0, e)) * max(pr, ps) * 0.24 * upw, 0.0, 0.5));
    }
  }
  // ---- W01: the sky's light is graded for the weather overhead (uStorm); across the front line, grade toward the
  //      other side's weather: slate and darker under the coming storm, brighter and bluer in the clearing
  float dS = gStorm - uStorm;
  if (dS > 0.002) {
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(c, vec3(l) * vec3(0.88, 0.95, 1.06), 0.65 * dS) * (1.0 - 0.34 * dS);
  } else if (dS < -0.002) {
    // (the frame's grade is still the storm's: lift the clearing a little so the opening reads)
    c = mix(c, c * vec3(0.9, 1.0, 1.12), -0.5 * dS) * (1.0 - 0.22 * dS);
  }
  // ---- E24: the deck's cells and rolls land after the grey grading (W02 was crushed into a slab), ±25 % at most
  if (uDeckK.x > 0.5) c *= 1.0 + clamp((gDeckS - 1.0) * uDeckK.y, -0.25, 0.25) * gDeckA;
  // Soften the waterline without a horizontal cloud bank (reserved for stale data).
  c = mix(c, hazeC, (1.0 - smoothstep(-0.04, 0.42, e)) * 0.68);
  return c;
}
`;
