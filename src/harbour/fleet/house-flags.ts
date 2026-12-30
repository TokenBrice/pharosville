import * as THREE from "three";
import type { WorldUniforms } from "../engine/uniforms";
import { AERIAL_GLSL, AERIAL_VERT_GLSL, aerialUniforms } from "../world/aerial";
import { woodblockSolid } from "../world/materials";
import { WB_INK_GLSL, WB_SCARLET_GUARD_GLSL, woodblockGlobals } from "../world/shaders/woodblock";
import type { EmblemAtlas } from "./emblems";
import { linear, mineralPigment } from "./livery";
import { PRINT_FULL_PX, PRINT_INK_SAT, PRINT_SOFT_PX } from "./shaders/print";

/**
 * House flags: the coin's colours flown by every hull at rest (docked, moored, at anchor), so a furled fleet
 * still reads coin by coin. One instanced draw. Each flag is a cloth in the coin's BRAND colour with its emblem
 * (atlas slot: the logo on its white roundel) near the hoist, on both faces, streaming downwind (the weather's
 * wind: flutter and droop follow its strength), turned a little toward the viewer so it reads, lit with the scene.
 * Styles: a swallowtail BURGEE at the masthead (every core hull) · a big rectangular HOUSE FLAG (the titans) ·
 * the red-and-white chequered DISTRESS flag (aground on the Shoals: flown above her own colours, never instead) ·
 * a rectangular bonded-linen RESERVE ensign with double ochre-brass ledger bars and hoist brand stripe (tokenized
 * funds in Reserve Anchorage). When a flag is only a few pixels across (the overview) the roundel melts away and
 * the field remains.
 * E04 (O5-I5/I1/I6; ruling V3): her colours fly in the harbour's air and pigment: the field arrives at the
 * earth-pigment chroma (the caller passes the capped colour) and takes the distance air at 0.6 × its cap; the device
 * is printed on cream canvas by the print law (contrast by its size on screen), a monogram as lettering. The hovered,
 * selected or searched hull (add's `hi`) flies her full colours, unhazed. The distress flag is a signal: exempt.
 */
export const FLAG_BURGEE = 0, FLAG_HOUSE = 1, FLAG_DISTRESS = 2, FLAG_RESERVE = 3;
/**
 * P2-A a courtesy pennant: a circuit hull under way to a chain's pier flies that chain's crest pigment (the identity
 * service's chain colour, flagPigment-capped by the caller) on a tapering pennant with a cream fly; no device.
 */
export const FLAG_COURTESY = 4;
/** 06-F7c a titan's vexillum: a long tapering masthead streamer in her colours, above the house flag (decorative). */
export const FLAG_STREAMER = 5;
/** E04: added to a flag's style when its hull is highlighted (hover / selection / search): full colours, no air. */
const FLAG_HI = 8;
/** Share of the distance air a burgee takes (ruling V3: 0.6 × the cap). */
export const FLAG_AIR = 0.6;
const f2 = (x: number) => x.toFixed(2);

const VERT = /* glsl */ `
attribute float aSlot;
attribute float aPhase;
attribute vec4 aBrand;
uniform float uTime;
uniform float uWind;
varying vec2 vUv;
varying float vSlot;
varying vec4 vBrand;
varying float vShade;
varying vec3 vFlagN;
varying vec3 vWorldP;
${AERIAL_VERT_GLSL}
void main() {
  vUv = uv;
  vSlot = aSlot;
  vBrand = aBrand;
  vec3 p = position;
  float fly = uv.x;                       // 0 at the hoist … 1 at the fly
  float w = clamp(uWind, 0.0, 1.4);
  float ph = uTime * (4.0 + 4.5 * w) + aPhase;
  bool isStreamer = aBrand.w - ${f2(FLAG_HI)} * step(${f2(FLAG_HI - 0.5)}, aBrand.w) > 4.5;
  float dzdx = 0.0;
  if (isStreamer) {
    // longer silk Titan vexillum streamer: gracefully tapering ribbon with silky dual-harmonic ripples
    p.x *= 1.35;
    p.y *= 0.14 * (1.0 - 0.88 * fly);
    float sAmp = 0.012 + 0.020 * w;
    p.z += sin(ph * 0.85 + fly * 8.5) * sAmp * fly;
    dzdx += (cos(ph * 0.85 + fly * 8.5) * 8.5 * fly + sin(ph * 0.85 + fly * 8.5)) * sAmp / 1.35;
  }
  float amp = 0.03 + 0.08 * w;
  p.z += sin(ph + fly * 5.0) * amp * fly;
  dzdx += (cos(ph + fly * 5.0) * 5.0 * fly + sin(ph + fly * 5.0)) * amp;
  p.y += sin(ph * 0.7 + fly * 3.0) * 0.02 * fly;
  // light airs: the fly droops toward the staff
  p.y -= fly * fly * 0.28 * (1.0 - smoothstep(0.12, 0.55, w));
  vShade = 0.86 + 0.14 * cos(ph + fly * 5.0);
  vec3 localN = normalize(vec3(-clamp(dzdx, -1.2, 1.2), 0.0, 1.0));
  mat4 wm = modelMatrix * instanceMatrix;
  vec3 wp = (wm * vec4(p, 1.0)).xyz;
  vWorldP = wp;
  vFlagN = normalize(mat3(wm) * localN);
  hbAerialVert((modelMatrix * instanceMatrix * vec4(p, 1.0)).xyz);
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(p, 1.0);
}`;

/** The v2 distress chequer's red (linear); the v3 woodblock press prints it in the reserved One Scarlet instead. */
export const DISTRESS_RED_GLSL = "vec3(0.62, 0.07, 0.05)";
/** The v2 reserve ensign's ochre-brass ledger bars (linear). */
export const RESERVE_BARS_GLSL = "vec3(0.26, 0.16, 0.06)";
/**
 * P2-07 Reserve Anchorage serenity (v3): the reserve ensign's ledger bars print in calm Prussian ink on its parchment
 * field (#e2d7be, the v2 field already prints it) instead of the warm ochre-brass, so the anchorage reads stately and
 * cool, its one warm note the hoist's brand stripe.
 */
export const WB_RESERVE_ENSIGN = { field: "#e2d7be", bars: "#1f3b4d" } as const;

/**
 * v3 woodblock flag options: `distress` = the sRGB hex of the distress chequer's red (the reserved One Scarlet). Its
 * presence marks the v3 press: the reserve ensign takes WB_RESERVE_ENSIGN's bars and a highlighted hull's flag flies
 * her mineral pigment (P2-07, D3=A: the hover reads by the keyline and the unhazed print, never a neon pop).
 */
export interface HouseFlagOptions { distress?: string }

/**
 * P2-07 the v3 flags join Pass A (materials.ts woodblockSolid, its own GLSL): opaque cloth on the woodblock MRT, a
 * colour + ink writer on Full (HB_WB_INK_OUT), colour only on Low. Ink weight: a WB_INK_LUT entry, as light as the
 * sails' (0.6); the titan's streamer is flagged thin like the fleet's pennants, so a long ribbon never boxes.
 */
export const WB_FLAG_INK = 0.6;
/** The v3 flags' woodblock object name (woodblockSolid hashes its object id from it). */
export const WB_FLAG_OBJECT = "fleet-house-flags";

/**
 * v3 only: the ink attachment and ONE ink writer (both the streamer's early exit and the flags' end call it), and the
 * One Scarlet guard on the post-lighting cloth (P2-v2 19b: an orange house flag under golden dusk light printed in the
 * alarm band): the shared wbScarletGuard on the display RGB (× exposure, normalised so a highlight keeps its scale, as
 * the hulls do), then back ÷ exposure. Every flag and streamer but the distress chequer, whose scarlet is the signal.
 */
const WB_FLAG_INK_PARS = /* glsl */ `
uniform float uWbExposure;
${WB_SCARLET_GUARD_GLSL}
vec3 hbFlagGuard(vec3 c) {
  float e = max(uWbExposure, 1e-3);
  vec3 d = c * e;
  float k = max(max(d.r, max(d.g, d.b)), 1.0);
  return wbScarletGuard(d / k) * k / e;
}
#ifdef HB_WB_INK_OUT
layout(location = 1) out highp vec4 gInk;
uniform vec2 uHbWbInk;
${WB_INK_GLSL}
#endif
void hbWbFlagInk(vec3 n, float thin) {
#ifdef HB_WB_INK_OUT
  gInk = wbInkTexel(mat3(viewMatrix) * n, uHbWbInk.x, uHbWbInk.y, thin, 0.0, 0.0);
#endif
}`;
const CLOTH_DECL = "const vec3 CLOTH = vec3(0.93, 0.91, 0.86);";
const STREAMER_OUT = "    gl_FragColor = vec4(c, 1.0);\n    return;";
const FLAG_OUT = "  gl_FragColor = vec4(c, 1.0);\n}";

const glslLinear = (hex: string) => `vec3(${linear(hex).map((v) => v.toFixed(4)).join(", ")})`;

/** The flag program's fragment source: v2 verbatim, or with the distress red and reserve bars reprinted for the woodblock press. */
export function houseFlagFragment(opts: HouseFlagOptions = {}): string {
  if (!opts.distress) return FRAG;
  const c = new THREE.Color(opts.distress);
  return FRAG.replace(DISTRESS_RED_GLSL, `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`)
    .replace(RESERVE_BARS_GLSL, glslLinear(WB_RESERVE_ENSIGN.bars))
    .replace(CLOTH_DECL, `${CLOTH_DECL}\n${WB_FLAG_INK_PARS}`)
    .replace(STREAMER_OUT, "    gl_FragColor = vec4(hbFlagGuard(c), 1.0);\n    hbWbFlagInk(fN, 1.0);\n    return;")
    .replace(FLAG_OUT, "  gl_FragColor = vec4(isDistress ? c : hbFlagGuard(c), 1.0);\n  hbWbFlagInk(fN, 0.0);\n}");
}

const FRAG = /* glsl */ `
uniform sampler2D uEmblems;
uniform sampler2D uHeroEmblems;
uniform vec2 uHeroSlots;
uniform vec4 uEmblemGrid;
uniform vec3 uLight;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uNight;
uniform vec3 uHorizon;
uniform vec2 uFleetScreen;
uniform float uEmblemLetters;
varying vec2 vUv;
varying float vSlot;
varying vec4 vBrand;
varying float vShade;
varying vec3 vFlagN;
varying vec3 vWorldP;
const vec3 CLOTH = vec3(0.93, 0.91, 0.86);
${AERIAL_GLSL}
vec3 hbFlagLit(vec3 albedo, vec3 N, vec3 V, float silk) {
  float sunWrap = max(dot(N, uSunDir) * 0.55 + 0.45, 0.0);
  vec3 lit = albedo * uLight * mix(vShade, vShade * (0.76 + 0.34 * sunWrap), 1.0 - uNight * 0.7);
  float lumS = dot(uSunColor, vec3(0.2126, 0.7152, 0.0722));
  if (lumS > 1e-4) {
    float low = (1.0 - smoothstep(0.07, 0.42, uSunDir.y)) * smoothstep(-0.02, 0.04, uSunDir.y);
    float back = clamp(dot(-N, uSunDir) * 0.7 + 0.3, 0.0, 1.0);
    float toward = pow(clamp(dot(-V, uSunDir) * 0.5 + 0.5, 0.0, 1.0), 3.0);
    vec3 glow = albedo * (uSunColor / lumS) * vec3(1.16, 0.90, 0.52) * min(lumS, 2.4) * back * (0.14 + 0.48 * toward * (0.3 + 0.7 * low)) * silk * (1.0 - uNight * 0.85);
    lit += glow * min(1.0, 0.45 / max(dot(glow, vec3(0.2126, 0.7152, 0.0722)), 1e-4));
    if (silk > 1.05) {
      // subtle sunlit silk sheen on Titan vexillum fold crests
      vec3 H = normalize(uSunDir + V);
      float sheen = pow(max(dot(N, H), 0.0), 12.0) * (1.0 - uNight);
      lit += uSunColor * mix(albedo, vec3(1.0, 0.92, 0.75), 0.4) * sheen * 0.14;
    }
  }
  return lit;
}
void main() {
  float hi = step(${f2(FLAG_HI - 0.5)}, vBrand.w);
  float style = vBrand.w - ${f2(FLAG_HI)} * hi;
  float x = vUv.x, ym = (vUv.y - 0.5) * 0.72;     // flag metres (a unit fly, 0.72 hoist)
  float ax = fwidth(x) + 1e-4;
  float edge = min(min(x, 1.0 - x), 0.36 - abs(ym));
  float cx = 0.5, R = 0.3;
  vec3 fN = normalize(vFlagN) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 fV = normalize(cameraPosition - vWorldP);
  if (style < 0.5) {
    // swallowtail burgee: tapering to the fly, a notch cut into it
    float hh = 0.36 * (1.0 - 0.32 * x);
    float notch = 1.0 - 0.3 * (1.0 - abs(ym) / hh);
    if (abs(ym) > hh || x > notch) discard;
    edge = min(min(x, hh - abs(ym)), (notch - x) * 0.7);
    cx = 0.34; R = 0.25;
  }
  bool isCourtesy = style > 3.5 && style < 4.5;
  if (isCourtesy) {
    // courtesy pennant: a long triangle tapering to the fly
    float hh = 0.36 * (1.0 - 0.86 * x);
    if (abs(ym) > hh) discard;
    edge = min(x, (hh - abs(ym)) * 1.5);
  }
  vec3 c;
  vec3 brand = vBrand.rgb;
  if (style > 4.5) {
    // streamer: the brand silk ribbon with a cream heading (too thin for a hem or a roundel)
    float lumS = dot(brand, vec3(0.2126, 0.7152, 0.0722));
    c = mix(mix(vec3(lumS), brand, 0.9) * 0.92, CLOTH * 0.9, 1.0 - smoothstep(0.03 - ax, 0.03 + ax, x));
    c = hbFlagLit(c, fN, fV, 1.28);
    hbAerial(c, vWorldP, max(${f2(1 - FLAG_AIR)}, hi));
    gl_FragColor = vec4(c, 1.0);
    return;
  }
  bool isDistress = style > 1.5 && style < 2.5;
  bool isReserve = style > 2.5 && style < 3.5;
  float lum = dot(brand, vec3(0.2126, 0.7152, 0.0722));
  if (isDistress) {
    // distress: a red-and-white chequered signal flag
    vec2 k = floor(vec2(x * 4.0, vUv.y * 3.0));
    c = mod(k.x + k.y, 2.0) < 0.5 ? ${DISTRESS_RED_GLSL} : CLOTH;
  } else {
    if (isReserve) {
      // reserve ensign: rectangular bonded-linen parchment field, double ochre-brass ledger bars, hoist brand stripe
      c = vec3(0.76, 0.67, 0.50);
      float ay = abs(ym);
      float bars = smoothstep(0.25 - ax, 0.25 + ax, ay) * (1.0 - smoothstep(0.34 - ax, 0.34 + ax, ay));
      c = mix(c, ${RESERVE_BARS_GLSL}, bars);
      float hoist = 1.0 - smoothstep(0.16 - ax, 0.16 + ax, x);
      c = mix(c, mix(vec3(lum), brand, 0.9) * 0.92, hoist);
      cx = 0.56; R = 0.22;
    } else {
      // the brand field, a touch muted (dyed bunting, not plastic); a pale heading at the hoist
      c = mix(vec3(lum), brand, 0.9) * 0.92;
      if (isCourtesy) {
        // the destination chain's crest, a cream fly
        c = mix(c, CLOTH * 0.92, smoothstep(0.7 - ax, 0.7 + ax, x) * 0.9);
      } else if (style > 0.5) {
        // house flag: a cream border band round the field
        float band = 1.0 - smoothstep(0.05 - ax, 0.05 + ax, edge);
        c = mix(c, CLOTH, band * 0.85);
      }
    }
    c = mix(c, CLOTH * 0.9, 1.0 - smoothstep(0.035 - ax, 0.035 + ax, x));
    // the emblem roundel, while it is big enough on screen to be one (a few px: the brand dot remains)
    float show = 1.0 - smoothstep(1.0 / 26.0, 1.0 / 12.0, ax);
    // E04 (O5-F1): the interpolated slot lands at 320 ± ε; round it before mod / floor (-1 = no emblem stays -1)
    float slot = floor(vSlot + 0.5);
    if (slot >= 0.0 && show > 0.0) {
      vec2 d = vec2(x - cx, ym);
      vec2 e = vec2(gl_FrontFacing ? d.x : -d.x, -d.y) * (0.465 / R) + 0.5;  // the slot's disc (r 0.465) on R
      if (e.x >= 0.0 && e.x <= 1.0 && e.y >= 0.0 && e.y <= 1.0) {
        vec2 cell = vec2(mod(slot, uEmblemGrid.x), floor(slot / uEmblemGrid.x));
        vec2 uv = vec2((cell.x + e.x) * uEmblemGrid.z, 1.0 - (cell.y + e.y) * uEmblemGrid.w);
        vec4 t;
        if (slot == uHeroSlots.x || slot == uHeroSlots.y) {
          float tile = slot == uHeroSlots.x ? 0.0 : 1.0;
          t = texture2D(uHeroEmblems, vec2((tile + e.x) * 0.5, 1.0 - e.y));
        } else t = texture2D(uEmblems, uv);     // premultiplied
        // E04 print law (the roundel's diameter, 2R flag units, in CSS px)
        float k = max(smoothstep(${f2(PRINT_SOFT_PX)}, ${f2(PRINT_FULL_PX)}, 2.0 * R / (ax * max(uFleetScreen.y, 0.25))), hi);
        vec3 ink = t.rgb / max(t.a, 1e-4), ground = CLOTH * 0.78;
        float paper = 0.0;
        if (slot >= uEmblemLetters) {
          // a monogram: lettering inked from the field
          ink = mix(c * 0.12, CLOTH * 0.9, 1.0 - smoothstep(0.22, 0.26, dot(c, vec3(0.2126, 0.7152, 0.0722))));
        } else {
          // a logo: on cream canvas (paper when highlighted), earth-pigment ink
          float lo = min(ink.r, min(ink.g, ink.b)), mx = max(ink.r, max(ink.g, ink.b));
          paper = smoothstep(0.72, 0.88, lo) * (1.0 - smoothstep(0.06, 0.16, mx - lo));
          float sat = (mx - lo) / max(mx + lo, 1e-3);
          ink = max(mix(vec3(dot(ink, vec3(0.2126, 0.7152, 0.0722))), ink, mix(min(1.0, ${f2(PRINT_INK_SAT)} / max(sat, 1e-3)), 1.0, hi)), vec3(0.0));
          ground = mix(ground, vec3(0.94), hi);
        }
        vec3 soft = c * 1.15;
        vec3 inkSoft = max(ink + 0.26 * (dot(soft, vec3(0.2126, 0.7152, 0.0722)) - dot(ink, vec3(0.2126, 0.7152, 0.0722))), vec3(0.0));
        c = mix(c, mix(mix(inkSoft, ink, k), mix(mix(soft, ground, 0.35), ground, k), paper), t.a * show);
      }
    }
  }
  // a thin darker hem so the cloth reads against sky and water
  c *= mix(0.6, 1.0, smoothstep(0.0, 0.03 + ax, edge));
  c = hbFlagLit(c, fN, fV, style > 0.5 ? 0.95 : 0.82);
  // E04: the harbour's air (distress and highlight exempt; reserve ensigns take normal FLAG_AIR haze)
  hbAerial(c, vWorldP, isDistress ? 1.0 : max(${f2(1 - FLAG_AIR)}, hi));
  gl_FragColor = vec4(c, 1.0);
}`;

export class HouseFlags {
  readonly mesh: THREE.InstancedMesh;
  private readonly slotAttr: THREE.InstancedBufferAttribute;
  private readonly phaseAttr: THREE.InstancedBufferAttribute;
  private readonly brandAttr: THREE.InstancedBufferAttribute;
  private readonly mat: THREE.ShaderMaterial;
  /** v3 press (opts.distress): a highlighted flag flies her mineral pigment (cached per brand, linear). */
  private readonly woodblock: boolean;
  private readonly pigments = new Map<number, THREE.Color>();
  private n = 0;
  /** Static per-plume attributes (emblem slot and phase): re-uploaded only when a value changes. */
  private slotPhaseDirty = true;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();

  /** `screen`: the fleet's (CSS viewport height px, effective DPR), for the print law. */
  constructor(u: WorldUniforms, atlas: EmblemAtlas, max = 1024, screen: THREE.IUniform<THREE.Vector2> = { value: new THREE.Vector2(1000, 1) }, opts: HouseFlagOptions = {}) {
    // a unit flag in its own xy plane, hoist on the local origin, flying along +x
    this.woodblock = !!opts.distress;
    const g = new THREE.PlaneGeometry(1, 0.72, 10, 3);
    g.translate(0.5, -0.36, 0);
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: u.uTime, uWind: { value: 0.35 }, uEmblems: atlas.uniform ?? { value: atlas.texture }, uHeroEmblems: atlas.heroUniform ?? { value: atlas.texture }, uHeroSlots: atlas.heroSlots ?? { value: new THREE.Vector2(-1, -1) }, uEmblemGrid: { value: atlas.grid },
        uLight: { value: new THREE.Color(1, 1, 1) },
        uSunDir: u.uSunDir ?? { value: new THREE.Vector3(0.4, 0.5, 0.3).normalize() },
        uSunColor: u.uSunColor ?? { value: new THREE.Color(1, 0.95, 0.85) },
        uNight: u.uNight ?? { value: 0 },
        // E04: the print law, lettering and the harbour's air (the shared aerial uniforms; off until the ocean binds them)
        uFleetScreen: screen, uEmblemLetters: { value: atlas.letterSlot ?? 1e9 },
        ...aerialUniforms, uAerialDensity: u.uFogDensity ?? { value: 0 }, uAerialHaze: u.uHaze ?? { value: new THREE.Color() },
        uHorizon: u.uHorizon ?? { value: new THREE.Color() },
        ...(this.woodblock ? { uWbExposure: woodblockGlobals.uWbExposure } : {}),
      },
      vertexShader: VERT, fragmentShader: houseFlagFragment(opts), side: THREE.DoubleSide,
    });
    // P2-07: the v3 flags are opaque Pass-A cloth (colour + ink on Full, colour on Low); v2 keeps its program untouched
    if (this.woodblock) woodblockSolid(this.mat, WB_FLAG_OBJECT, { ink: WB_FLAG_INK, patchStandard: false });
    this.mesh = new THREE.InstancedMesh(g, this.mat, max);
    this.mesh.name = "harbour-house-flags";
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.slotAttr = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
    this.phaseAttr = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
    this.brandAttr = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("aSlot", this.slotAttr);
    g.setAttribute("aPhase", this.phaseAttr);
    g.setAttribute("aBrand", this.brandAttr);
  }

  begin(): void { this.n = 0; }

  /**
   * A flag hoisted at (x,y,z), `size` m on the fly, streaming toward `downwind` (heading convention:
   * along (sin, cos)), turned up to `face` radians toward `toCam` (heading of the camera from the flag).
   * `brand` is linear; `style` FLAG_BURGEE | FLAG_HOUSE | FLAG_DISTRESS | FLAG_RESERVE | FLAG_COURTESY | FLAG_STREAMER; `hi`: her hull is hovered, selected or searched.
   */
  add(x: number, y: number, z: number, size: number, downwind: number, toCam: number, slot: number, phase: number, brand: THREE.Color, style: number, hi = false): void {
    if (this.n >= this.mesh.instanceMatrix.count) return;
    // the flag's +x is its fly: yaw it so the fly points downwind, then ease the face toward the viewer
    let yaw = downwind - Math.PI / 2;
    const side = Math.sin(toCam - downwind); // viewer off the flag's side (>0: one face, <0: the other)
    yaw += 0.35 * Math.sign(side) * (1 - Math.abs(side));
    this.e.set(0, yaw, 0, "YXZ");
    this.q.setFromEuler(this.e);
    this.m.compose(this.p.set(x, y, z), this.q, this.s.set(size, size, size));
    this.mesh.setMatrixAt(this.n, this.m);
    if (this.slotAttr.getX(this.n) !== slot) { this.slotAttr.setX(this.n, slot); this.slotPhaseDirty = true; }
    const fp = Math.fround(phase);
    if (this.phaseAttr.getX(this.n) !== fp) { this.phaseAttr.setX(this.n, fp); this.slotPhaseDirty = true; }
    const dye = hi && this.woodblock && style !== FLAG_DISTRESS ? this.pigment(brand) : brand;
    this.brandAttr.setXYZW(this.n, dye.r, dye.g, dye.b, style + (hi ? FLAG_HI : 0));
    this.n++;
  }

  /** The brand (linear) as the v3 mineral pigment (livery mineralPigment, firewalled), cached per brand. */
  private pigment(brand: THREE.Color): THREE.Color {
    const key = brand.getHex();
    let c = this.pigments.get(key);
    if (!c) { c = new THREE.Color(mineralPigment(`#${brand.getHexString()}`)); this.pigments.set(key, c); }
    return c;
  }

  end(light: THREE.Color, wind: number): void {
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    if (!this.n) return;
    this.mesh.instanceMatrix.clearUpdateRanges(); this.mesh.instanceMatrix.addUpdateRange(0, this.n * 16); this.mesh.instanceMatrix.needsUpdate = true;
    if (this.slotPhaseDirty) {
      for (const a of [this.slotAttr, this.phaseAttr]) { a.clearUpdateRanges(); a.addUpdateRange(0, this.n); a.needsUpdate = true; }
      this.slotPhaseDirty = false;
    }
    this.brandAttr.clearUpdateRanges(); this.brandAttr.addUpdateRange(0, this.n * 4); this.brandAttr.needsUpdate = true;
    (this.mat.uniforms.uLight.value as THREE.Color).copy(light);
    this.mat.uniforms.uWind.value = wind;
  }

  /** Clear any submitted distress ensigns immediately (e.g. when peg readings lapse during a resume hold). */
  douseDistress(): void {
    let dirty = false;
    for (let i = 0; i < this.mesh.count; i++) {
      const raw = this.brandAttr.getW(i);
      const style = raw >= FLAG_HI - 0.5 ? raw - FLAG_HI : raw;
      if (style > 1.5 && style < 2.5) {
        this.m.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.m);
        dirty = true;
      }
    }
    if (dirty) {
      this.mesh.instanceMatrix.clearUpdateRanges();
      this.mesh.instanceMatrix.addUpdateRange(0, this.mesh.count * 16);
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void { this.mesh.dispose(); this.mesh.geometry.dispose(); this.mat.dispose(); }
}
