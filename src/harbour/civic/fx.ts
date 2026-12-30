import * as THREE from "three";
import type { WorldUniforms } from "../engine/uniforms";
import { WB_FINISHED_BEACON, WB_LIVED_RUNG, woodblockGlobals } from "../world/shaders/woodblock";
import { HONO_GLSL } from "../beam/shaders/flame";
import {
  createInkRibbonGeometry, createInkRibbonMaterial, createInkRibbonUniforms, INK_RIBBON_DAY_CAP, InkRibbonClock, inkRibbonTones, ribbonNightK,
  type InkRibbonUniforms,
} from "../beam/shaders/ink-ribbon";

/**
 * Civic effects, all motion in the shaders (the CPU sets a handful of uniforms per frame):
 *  - Smoke:  camera-facing puffs from N emitters sharing one look (rate, rise, size, density, darkness)
 *  - Flames: crossed tongue cards, cylindrically billboarded, HDR so they bloom
 *  - Embers: points spat up from a fire, curling downwind
 *  - Glints: additive sprites that flash and decay (the coin struck by a press)
 *  - glowMaterial: furnace mouths / fire beds, emissive × an own level (not the lamp clock: a furnace burns by day)
 *
 * v3 woodblock press (`woodblock` option; the v2 programs below are untouched): the flames, embers and glints print on
 * the Law 4 civic-fire rung. Every layer is a bounded (premultiplied-over / alpha) blend of a colour whose finished
 * linear Y is capped, so however the coal bed, the flame cards and the sparks stack, the composited fire never rises
 * above the cap (a convex mix of the cap and what lies behind it); each program also holds its cap under
 * 0.42 × uWbLadderRef. P2-09: the v3 smoke is the shared ink ribbon (one program with the Pharos plume); P2-10: the v3
 * flames are sculpted hono tongues (HONO_GLSL).
 */

// ------------------------------------------------------------------ v3 Law 4 civic fire

/** Live press mode (set by the v3 archipelago before CivicSystem builds the Burn and the Mint). */
let woodblockCivicFire = false;
export function setWoodblockCivicFire(on: boolean): void { woodblockCivicFire = on; }
export function woodblockCivicFireActive(): boolean { return woodblockCivicFire; }

/** Law 4 (P1-12 ratio ladder): the composited civic fire's finished linear Y ceiling on v3, 0.42 × the finished beacon. */
export const CIVIC_FIRE_CAP = WB_LIVED_RUNG.civic * WB_FINISHED_BEACON;
/** The inhabited-window rung's finished linear Y (0.32 B): a working civic fire always burns above it. */
const WINDOW_Y = WB_LIVED_RUNG.window * WB_FINISHED_BEACON;
/** v3 civic fire pigments: amber-gold firelight, every one outside the One Scarlet band (Law 3). */
export const CIVIC_FIRE_WB = {
  soot: "#4a3020", tip: "#c9933f", body: "#f0b860", gold: "#f6cc72", white: "#fff0c8",
  emberHot: "#f4c26a", emberCool: "#b98a3e", glint: "#f2c66a",
} as const;
const LUMA_W = [0.2126, 0.7152, 0.0722] as const;
const glowScratch = new THREE.Color();
const lumaOf = (c: THREE.Color) => c.r * LUMA_W[0] + c.g * LUMA_W[1] + c.b * LUMA_W[2];

/**
 * The v3 working fire's peak finished linear Y: lively with the live flow (`flow01` 0..1) and the flicker (−1..1),
 * always above the inhabited-window rung while it works, never above CIVIC_FIRE_CAP. Banked: a dull bed under the
 * decorative lanterns.
 */
export function civicFireLuma(flow01: number, flickerN: number, banked: boolean): number {
  const f = THREE.MathUtils.clamp(flickerN, -1, 1);
  if (banked) return 0.05 + 0.008 * f;
  // between the window rung and the civic cap: the live flow sets the level, the flicker breathes in it
  const t = 0.3 + 0.45 * THREE.MathUtils.clamp(flow01, 0, 1) + 0.2 * f;
  return Math.min(CIVIC_FIRE_CAP, WINDOW_Y + (CIVIC_FIRE_CAP - WINDOW_Y) * t);
}

/** v3: the coal bed / furnace glow level whose emissive prints at `finishedY` (MeshStandard emissive × level × exposure). */
export function woodblockGlowLevel(emissiveHex: THREE.ColorRepresentation, finishedY: number, exposure = woodblockGlobals.uWbExposure.value): number {
  return finishedY / Math.max(lumaOf(glowScratch.set(emissiveHex)) * Math.max(exposure, 1e-3), 1e-4);
}

/** v3: scale a smoke under-light so its finished Y stays within `maxY` (Law 4: the smoke never outshines the fire). */
export function capUnderLight(under: THREE.Color, maxY: number, exposure = woodblockGlobals.uWbExposure.value): THREE.Color {
  const y = lumaOf(under) * Math.max(exposure, 1e-3);
  return y > maxY ? under.multiplyScalar(maxY / y) : under;
}

const glslRgb = (hex: string) => { const c = new THREE.Color(hex); return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`; };
const f4 = (v: number) => v.toFixed(4);
const LUMA_GLSL = "vec3(0.2126, 0.7152, 0.0722)";

const QUAD = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
}

// ------------------------------------------------------------------ smoke

const SMOKE_VERT = /* glsl */ `
attribute vec3 aOrigin;
attribute vec4 aSeed;          // x slot 0..1, y rand, z rand, w emitter rand
uniform float uT;
uniform float uRate;           // puff cycles per second
uniform float uRise;           // metres risen over a life
uniform float uSize0;
uniform float uSize1;
uniform float uDrift;          // downwind travel (m) at full wind
uniform vec4 uWind;            // xy downwind (x, z), z strength 0..1
uniform float uBend;           // extra early lean (0 = a column that bends only late)
varying vec2 vUv;
varying float vAlpha;
varying float vLife;
varying vec2 vSeed;
void main() {
  vSeed = aSeed.yz;
  float life = fract(uT * uRate * (0.85 + 0.3 * aSeed.w) + aSeed.x);
  float w = uWind.z;
  float rise = uRise * (1.0 - 0.35 * w) * (1.0 - exp(-life * 2.4)) * 1.1;
  float drift = (0.25 + w) * uDrift * life * life + (0.08 + uBend) * uDrift * life;
  vec3 c = aOrigin + vec3(uWind.x * drift, rise, uWind.y * drift);
  float ph = uT * 0.24 + aSeed.y * 6.2831 + life * 3.6;
  // organic horizontal curl & downwind dispersion (turns stiff flue rods into graceful drifting wisps)
  c.xz += vec2(sin(ph), cos(ph * 0.79)) * (0.65 + 0.28 * uSize1 * life) + (aSeed.zw - 0.5) * (1.1 + uSize1 * 0.72) * life;
  float size = mix(uSize0, uSize1, life) * (0.78 + 0.44 * aSeed.z);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = c + (right * position.x + up * position.y) * size;
  vUv = position.xy;
  vLife = life;
  vAlpha = smoothstep(0.0, 0.08, life) * pow(max(1.0 - smoothstep(0.32, 0.98, life), 0.0), 1.05);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

const SMOKE_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform vec3 uLit;
uniform vec3 uShade;
uniform vec3 uRim;
uniform vec3 uUnder;
uniform float uOpacity;
varying vec2 vUv;
varying float vAlpha;
varying float vLife;
varying vec2 vSeed;
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float ang = vSeed.x * 6.2831 + vLife * 0.65;
  float ca = cos(ang), sa = sin(ang);
  vec2 rUv = mat2(ca, -sa, sa, ca) * vUv;
  float n1 = texture2D(uNoise, rUv * 0.30 + vSeed + vLife * 0.22).r;
  float n2 = texture2D(uNoise, rUv * 0.70 - vSeed * 1.3 + vec2(0.25, vLife * 0.36)).g;
  float billow = n1 * 0.64 + n2 * 0.36;
  // airy gossamer erosion: billows gracefully from the emitter and drifts out as translucent silver-incense mist
  float a = pow(max(1.0 - r * r, 0.0), 1.45) * smoothstep(0.18, 0.72, billow * 1.26 - r * 0.36 + 0.18);
  if (a < 0.005) discard;
  float topShade = clamp(0.55 + 0.45 * vUv.y + (billow - 0.5) * 0.38, 0.0, 1.0);
  vec3 col = mix(uShade, uLit, topShade);
  // delicate silver-warm sunlit windward edge by day (never opaque peach cotton)
  float rimEdge = smoothstep(0.28, 0.78, r) * (1.0 - smoothstep(0.78, 1.0, r)) * smoothstep(-0.1, 0.75, vUv.y);
  col += uRim * (rimEdge * 0.46 + smoothstep(0.54, 0.90, billow) * smoothstep(0.05, 0.8, vUv.y) * 0.20);
  // fire under the stack glows warmly up through the young smoke column at dusk/night
  col += uUnder * (1.0 - smoothstep(0.0, 0.46, vLife)) * clamp(0.76 - 0.65 * vUv.y + (0.5 - billow) * 0.22, 0.0, 1.0);
  gl_FragColor = vec4(col, a * vAlpha * uOpacity * (1.0 - 0.36 * vLife));
}`;

/** The v3 smoke stroke (ink ribbon) options: strokes per flue, metres per carved lobe, the dry-brush edge (<= 0.35). */
export interface SmokeOptions extends CivicFxOptions { strands?: number; grain?: number; edgeInk?: number }

export interface SmokeLook {
  rate: number; rise: number; size0: number; size1: number; drift: number;
  /** Lean from the start (0 default: the column rises, then bends downwind). */
  bend?: number;
  opacity: number;
  /** 0 white wood smoke … 1 black coal / burn smoke. */
  darkness: number;
  /** Fire light from below (linear rgb, × night by the caller). */
  under?: THREE.Color;
}

export class Smoke {
  readonly mesh: THREE.Mesh;
  readonly u = {
    uT: { value: 0 }, uRate: { value: 0.06 }, uRise: { value: 20 }, uSize0: { value: 1.5 }, uSize1: { value: 8 },
    uDrift: { value: 30 }, uWind: { value: new THREE.Vector4(0.8, -0.55, 0.3, 0) }, uBend: { value: 0 },
    uLit: { value: new THREE.Color() }, uShade: { value: new THREE.Color() }, uRim: { value: new THREE.Color() }, uUnder: { value: new THREE.Color(0, 0, 0) },
    uOpacity: { value: 0.3 }, uNoise: { value: null as THREE.Texture | null },
  };
  /** v3: the shared ink ribbon's uniforms (its wind, noise, opacity and under-light are the ones in `u`); null on v2. */
  readonly ribbon: InkRibbonUniforms | null = null;
  readonly woodblock: boolean;
  private t = 0;
  private readonly tmp = new THREE.Color();
  private readonly clock = new InkRibbonClock();
  private readonly tone = { lit: new THREE.Color(), shade: new THREE.Color(), ink: new THREE.Color() };

  constructor(origins: readonly THREE.Vector3[], puffs: number, noise: THREE.Texture, seed = 11, opts: SmokeOptions = {}) {
    this.woodblock = opts.woodblock === true;
    this.u.uNoise.value = noise;
    if (this.woodblock) {
      // P2-09: one calligraphic ink stroke per flue (and its companions), the same program as the Pharos plume; the
      // Burn and the Mint never carve the karakusa scroll (uKarakusa stays 0: the Pharos alone)
      this.ribbon = createInkRibbonUniforms(noise, { uWind: this.u.uWind, uNoise: this.u.uNoise, uOpacity: this.u.uOpacity, uRibbonUnder: this.u.uUnder });
      this.ribbon.uRibbonGrain.value = opts.grain ?? 2;
      this.ribbon.uEdgeInk.value = Math.min(opts.edgeInk ?? 0.28, 0.35);
      this.ribbon.uKarakusa.value = 0;
      this.mesh = new THREE.Mesh(createInkRibbonGeometry(origins, opts.strands ?? 1, seed), createInkRibbonMaterial(this.ribbon, "hb_civic_smoke_wb"));
      this.mesh.frustumCulled = false;
      this.mesh.renderOrder = 3;
      return;
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(QUAD, 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const n = origins.length * puffs;
    const o = new Float32Array(n * 3), s = new Float32Array(n * 4);
    const r = rng(seed);
    origins.forEach((p, e) => {
      const er = r();
      for (let k = 0; k < puffs; k++) {
        const i = e * puffs + k;
        o.set([p.x, p.y, p.z], i * 3);
        s.set([k / puffs + er * 0.13, r(), r(), er], i * 4);
      }
    });
    g.setAttribute("aOrigin", new THREE.InstancedBufferAttribute(o, 3));
    g.setAttribute("aSeed", new THREE.InstancedBufferAttribute(s, 4));
    g.instanceCount = n;
    const m = new THREE.ShaderMaterial({
      vertexShader: SMOKE_VERT, fragmentShader: SMOKE_FRAG, uniforms: this.u, transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    m.name = "hb_civic_smoke";
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
  }

  /** `moving` false (reduced motion): the v2 puffs hold still at once, the v3 stroke eases to a halt. */
  update(dt: number, look: SmokeLook, windTo: readonly [number, number], wind: number, u: WorldUniforms, moving = true): void {
    if (this.ribbon) { this.updateRibbon(this.ribbon, dt, look, windTo, wind, u, moving); return; }
    this.t += moving ? dt : 0;
    const U = this.u;
    U.uT.value = this.t;
    U.uRate.value = look.rate; U.uRise.value = look.rise; U.uSize0.value = look.size0; U.uSize1.value = look.size1;
    U.uDrift.value = look.drift; U.uOpacity.value = look.opacity * 0.96; U.uBend.value = look.bend ?? 0;
    U.uWind.value.set(windTo[0], windTo[1], wind, 0);
    const lit = U.uLit.value, shade = U.uShade.value, rim = U.uRim.value, t = this.tmp;
    // Desaturate sunlit smoke scatter toward neutral silver-pearl so golden/dawn plumes stay airy incense, never pink cotton
    const sun = u.uSunColor.value;
    const sunL = 0.2126 * sun.r + 0.7152 * sun.g + 0.0722 * sun.b;
    const sr = sun.r * 0.36 + sunL * 0.64, sg = sun.g * 0.36 + sunL * 0.64, sb = sun.b * 0.36 + sunL * 0.64;
    lit.copy(u.uHemiSky.value).add(t.setRGB(sr, sg, sb).multiplyScalar(0.16)).multiply(t.setRGB(0.92, 0.92, 0.93));
    shade.copy(u.uHemiSky.value).multiplyScalar(0.54).add(t.copy(u.uHemiGround.value).multiplyScalar(0.26)).multiply(t.setRGB(0.76, 0.78, 0.84));
    rim.setRGB(sr, sg, sb).multiplyScalar(0.14 * (1 - u.uNight.value));
    // coal / burn smoke: soft cool-ash charcoal in the shade, gently warmed rather than salmon-orange
    const d = THREE.MathUtils.clamp(look.darkness, 0, 1);
    lit.multiplyScalar(1 - 0.56 * d).multiply(t.setRGB(1, 1 - 0.03 * d, 1 - 0.05 * d));
    shade.multiplyScalar(1 - 0.74 * d);
    rim.multiplyScalar(1 - 0.55 * d);
    U.uUnder.value.copy(look.under ?? t.setRGB(0, 0, 0));
    this.mesh.visible = look.opacity > 0.005;
  }

  /**
   * v3: the look as one sculpted stroke. The puff sizes become the stroke's root and crown half-widths, the puff rate a
   * calm flow (integrated: a level that swells never jumps the stroke), the darkness a soot tint over the shared tones;
   * the ceiling is the ribbon's (0.16 × uWbLadderRef by night) and the opacity one printed layer (no puff stacking).
   * The shared program gives the civic smoke (uKarakusa 0) a steady lit edge, a gentle terminator, a rise that keeps
   * climbing late and a per-flue lean; the strip tapers wherever it turns end-on to the eye.
   */
  private updateRibbon(R: InkRibbonUniforms, dt: number, look: SmokeLook, windTo: readonly [number, number], wind: number, u: WorldUniforms, moving: boolean): void {
    const night = u.uNight.value;
    this.u.uWind.value.set(windTo[0], windTo[1], wind, 0);
    R.uRibbonShape.value.set(look.rise, look.drift, look.bend ?? 0, 0.35 * look.size1);
    // a slim crown and a close companion: the civic smoke stays one tapered rising wisp, never a wide flat fan
    R.uRibbonWidth.value.set(0.45 * look.size0, 0.5 * look.size1, 0.32 * look.size1, 0);
    R.uRibbonFlow.value.copy(this.clock.advance(dt, moving, 0.6 * look.rate, look.rise + 0.5 * look.drift));
    const t = inkRibbonTones(this.tone, night, look.darkness);
    R.uRibbonLit.value.copy(t.lit);
    R.uRibbonShade.value.copy(t.shade);
    R.uRibbonInk.value.copy(t.ink);
    R.uRibbonCap.value.set(INK_RIBBON_DAY_CAP, ribbonNightK(night));
    this.u.uOpacity.value = look.opacity > 0.005 ? Math.min(0.8, 1.35 * look.opacity) : 0;
    this.u.uUnder.value.copy(look.under ?? this.tmp.setRGB(0, 0, 0));
    this.mesh.visible = look.opacity > 0.005;
  }

  dispose(): void { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); }
}

// ------------------------------------------------------------------ flames

export const CIVIC_FLAME_VERT = /* glsl */ `
attribute vec4 aCard;        // x, z offset (m, unscaled), width, height
attribute vec3 aSeed;        // x phase, y rand, z yaw offset (crossed sheets)
uniform vec3 uOrigin;
uniform float uFireT;
uniform float uLevel;
uniform float uScale;
varying vec2 vUv;
varying vec3 vSeed;
void main() {
  vec3 c = uOrigin + vec3(aCard.x, 0.0, aCard.y) * uScale;
  vec3 toCam = cameraPosition - c; toCam.y = 0.0;
  vec3 fwd = normalize(toCam + vec3(1e-4, 0.0, 0.0));
  float cy = cos(aSeed.z), sy = sin(aSeed.z);
  vec3 f2 = vec3(fwd.x * cy - fwd.z * sy, 0.0, fwd.x * sy + fwd.z * cy);
  vec3 right = vec3(f2.z, 0.0, -f2.x);
  float lv = clamp(uLevel, 0.0, 1.6);
  float ph = aSeed.x * 6.2831;
  float sway = (sin(uFireT * (1.8 + aSeed.y) + ph) * 0.2 + sin(uFireT * 4.6 + ph * 2.1) * 0.07);
  float leap = 0.72 + 0.18 * sin(uFireT * (2.4 + aSeed.y * 1.5) + ph * 1.7) + 0.1 * sin(uFireT * 5.7 + ph * 3.1);
  float h = aCard.w * uScale * leap * mix(0.2, 1.0, lv);
  float wdt = aCard.z * uScale * mix(0.6, 1.0, min(lv, 1.0));
  vec2 q = position.xy;
  vec3 p = c + right * (q.x * wdt + sway * q.y * q.y * wdt) + vec3(0.0, q.y * h, 0.0);
  p += fwd * 0.3 * uScale;
  vUv = vec2(q.x + 0.5, q.y);
  vSeed = aSeed;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

// premultiplied over-additive blending preserves sculpted molten-gold/orange/crimson tongues instead of whiteout
const FLAME_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform float uFireT;
uniform float uLevel;
uniform float uGain;
varying vec2 vUv;
varying vec3 vSeed;
void main() {
  float u = vUv.x - 0.5, v = vUv.y;
  float sp = 0.56 + 0.34 * vSeed.y;
  float wob = texture2D(uNoise, vec2(v * 0.38 + vSeed.x, uFireT * 0.25 * sp + vSeed.y)).r - 0.5;
  float hw = mix(0.47, 0.05, pow(max(v, 0.0), 0.74));
  float uShift = u - wob * 0.32 * v;
  float env = 1.0 - smoothstep(hw * 0.45, hw, abs(uShift));
  vec2 nuv = vec2(uShift * 1.05 + vSeed.x, v * 0.38 - uFireT * (0.58 * sp + 0.18));
  float n = texture2D(uNoise, nuv).g * 0.58 + texture2D(uNoise, nuv * 2.2 + vec2(0.37, -uFireT * 0.18)).b * 0.44;
  float a = env * smoothstep(v * 1.06 - 0.07, v * 1.06 + 0.16, n * 1.28 + 0.14) * smoothstep(0.0, 0.06, v);
  if (a < 0.01) discard;
  float core = (1.0 - smoothstep(0.0, 0.42, abs(uShift) / max(hw, 0.05))) * (1.0 - smoothstep(0.05, 0.56, v));
  float heat = clamp(a * pow(clamp(1.0 - v, 0.0, 1.0), 0.78) * 0.8 + core * 0.58 - 0.05, 0.0, 1.0);
  vec3 soot = vec3(0.55, 0.04, 0.008), tip = vec3(0.95, 0.2, 0.02), body2 = vec3(1.0, 0.45, 0.06), gold = vec3(1.0, 0.78, 0.28), white = vec3(1.0, 0.94, 0.72);
  vec3 col = heat < 0.25 ? mix(soot, tip, heat / 0.25)
    : heat < 0.55 ? mix(tip, body2, (heat - 0.25) / 0.3)
    : heat < 0.8 ? mix(body2, gold, (heat - 0.55) / 0.25)
    : mix(gold, white, (heat - 0.8) / 0.2);
  float k = a * min(uLevel, 1.0);
  gl_FragColor = vec4(col * k * uGain * (0.65 + 0.95 * heat), k * 0.76);
}`;

// v3 (P2-10): sculpted hono tongues (HONO_GLSL) in flat stepped amber-gold bands inside a thin sumi border, the soft
// dry-brush tip; the white-gold heart prints at the cap and the pigments step down from it (no muddying ramp), each
// fragment's finished Y capped at uCap (never above 0.42 × uWbLadderRef), premultiplied-over so stacked cards stay a
// convex mix of the cap and what is behind them. All derivatives come before the one discard.
export const FLAME_FRAG_WOODBLOCK = /* glsl */ `
uniform sampler2D uNoise;
uniform float uFireT;
uniform float uLevel;
uniform float uCap;
uniform float uWbExposure;
uniform float uWbLadderRef;
varying vec2 vUv;
varying vec3 vSeed;
${HONO_GLSL}
void main() {
  float u = vUv.x - 0.5, v = vUv.y;
  float sp = 0.56 + 0.34 * vSeed.y;
  float wob = texture2D(uNoise, vec2(v * 0.38 + vSeed.x, uFireT * 0.25 * sp + vSeed.y)).r - 0.5;
  float hair = texture2D(uNoise, vec2(u * 2.4 + vSeed.x, v * 0.4 - uFireT * (0.5 * sp + 0.14))).g;
  vec4 b = honoBands(honoTongues(vec2(u, v), vSeed, uFireT, wob * 0.3), hair);
  float a = b.w * smoothstep(0.0, 0.06, v);
  if (a < 0.01) discard;
  vec3 soot = ${glslRgb(CIVIC_FIRE_WB.soot)}, tip = ${glslRgb(CIVIC_FIRE_WB.tip)}, body2 = ${glslRgb(CIVIC_FIRE_WB.body)};
  vec3 gold = ${glslRgb(CIVIC_FIRE_WB.gold)}, white = ${glslRgb(CIVIC_FIRE_WB.white)};
  vec3 col = mix(soot, tip, b.x);
  col = mix(col, body2, b.y);
  col = mix(col, mix(gold, white, 1.0 - smoothstep(0.1, 0.34, v)), b.z);
  // the hierarchy inside the fire rides on the pigments: the white-hot heart on the cap, the honey body and amber tongues under it
  float cap = min(uCap, ${f4(WB_LIVED_RUNG.civic)} * uWbLadderRef);
  col *= cap / max(dot(white, ${LUMA_GLSL}), 1e-4);
  // Law 4: no fragment's finished Y above the civic-fire rung
  col *= min(1.0, cap / max(dot(col, ${LUMA_GLSL}), 1e-4));
  float k = a * min(uLevel, 1.0) * 0.9;
  gl_FragColor = vec4(col / max(uWbExposure, 1e-3) * k, k);
}`;

export interface CivicFxOptions {
  /** v3 woodblock press: the Law 4 civic-fire programs (bounded blending, capped colour). */
  woodblock?: boolean;
}

export class Flames {
  readonly mesh: THREE.Mesh;
  readonly u = {
    uOrigin: { value: new THREE.Vector3() }, uFireT: { value: 0 }, uLevel: { value: 1 }, uGain: { value: 3 },
    uScale: { value: 1 }, uNoise: { value: null as THREE.Texture | null },
    // v3 only (the v2 program never reads them): the finished-Y cap, the press exposure and the ladder reference
    uCap: { value: CIVIC_FIRE_CAP as number }, uWbExposure: woodblockGlobals.uWbExposure, uWbLadderRef: woodblockGlobals.uWbLadderRef,
  };
  readonly woodblock: boolean;
  private t = 0;

  /** Cards sized for a ~1 m-radius fire at scale 1. */
  constructor(origin: THREE.Vector3, noise: THREE.Texture, cards = 7, seed = 41, opts: CivicFxOptions = {}) {
    this.woodblock = opts.woodblock === true;
    this.u.uNoise.value = noise;
    this.u.uOrigin.value.copy(origin);
    const r = rng(seed);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const ca = new Float32Array(cards * 4), sa = new Float32Array(cards * 3);
    for (let i = 0; i < cards; i++) {
      const core = i < Math.max(3, Math.floor(cards * 0.35));
      const rr = i === 0 ? 0 : core ? 0.12 + r() * 0.35 : 0.35 + r() * 0.55;
      const th = r() * Math.PI * 2;
      ca.set([Math.cos(th) * rr, Math.sin(th) * rr, core ? 1.35 + r() * 0.45 : 0.75 + r() * 0.5, core ? 2.65 + r() * 0.65 : 1.45 + r() * 0.9], i * 4);
      sa.set([r(), r(), (r() - 0.5) * (core ? 0.95 : 1.45)], i * 3);
    }
    g.setAttribute("aCard", new THREE.InstancedBufferAttribute(ca, 4));
    g.setAttribute("aSeed", new THREE.InstancedBufferAttribute(sa, 3));
    g.instanceCount = cards;
    const m = new THREE.ShaderMaterial({
      vertexShader: CIVIC_FLAME_VERT, fragmentShader: this.woodblock ? FLAME_FRAG_WOODBLOCK : FLAME_FRAG, uniforms: this.u,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    m.name = this.woodblock ? "hb_civic_flames_wb" : "hb_civic_flames";
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 11;
  }

  update(dt: number, level: number, scale: number, night: number, moving: boolean): void {
    if (moving) this.t += dt;
    this.u.uFireT.value = this.t;
    this.u.uLevel.value = level;
    this.u.uScale.value = scale;
    this.u.uGain.value = 1.15 + 1.45 * night;
    this.mesh.visible = level > 0.02;
  }

  dispose(): void { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); }
}

// ------------------------------------------------------------------ embers

const EMBER_VERT = /* glsl */ `
attribute vec4 aSeed;
uniform vec3 uOrigin;
uniform float uT;
uniform float uLevel;
uniform float uRadius;
uniform float uHeight;
uniform vec4 uWind;
uniform float uPx;
varying float vA;
varying float vLife;
void main() {
  float life = fract(uT * (0.15 + 0.12 * aSeed.y) + aSeed.x);
  float ang = aSeed.z * 6.2831;
  float r = uRadius * (0.28 + 1.75 * life * (0.38 + aSeed.w));
  float swirl = ang + life * (2.6 + 1.2 * aSeed.y);
  vec3 p = uOrigin + vec3(cos(swirl) * r, 0.5 + life * uHeight * (0.58 + 0.85 * aSeed.y), sin(swirl) * r);
  p.xz += uWind.xy * (1.2 + 11.0 * uWind.z) * life * life;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float on = step(aSeed.w, clamp(uLevel, 0.0, 1.0) * 0.85 + 0.15);
  float flick = 0.54 + 0.46 * sin(uT * (11.0 + 7.0 * aSeed.y) + aSeed.w * 40.0);
  vA = on * min(uLevel, 1.2) * (1.0 - smoothstep(0.48, 1.0, life)) * smoothstep(0.0, 0.05, life) * flick;
  vLife = life;
  float sz = (0.20 + 0.14 * aSeed.y) * (1.0 - 0.35 * life);
  gl_PointSize = clamp(sz * uPx / max(-mv.z, 1.0), 1.2, 4.5);
}`;

const EMBER_FRAG = /* glsl */ `
uniform float uGain;
uniform vec3 uColor;
varying float vA;
varying float vLife;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float d = dot(q, q);
  if (d > 1.0) discard;
  float glow = exp(-d * 3.6) * (1.0 - d);
  vec3 hot = mix(uColor, vec3(1.0, 0.88, 0.52), 0.65);
  vec3 cool = vec3(0.85, 0.14, 0.02);
  vec3 c = mix(hot, cool, smoothstep(0.0, 0.72, vLife));
  gl_FragColor = vec4(c * glow * vA * uGain * 1.35, 1.0);
}`;

// v3: crisp round seeds (no additive gaussian), amber-gold cooling to ochre, alpha-blended under the civic-fire cap
export const EMBER_FRAG_WOODBLOCK = /* glsl */ `
uniform float uCap;
uniform float uWbExposure;
uniform float uWbLadderRef;
varying float vA;
varying float vLife;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float d = dot(q, q);
  float aa = fwidth(d) + 1e-3;
  float al = (1.0 - smoothstep(0.62 - aa, 0.62 + aa, d)) * clamp(vA, 0.0, 1.0);
  if (al < 0.004) discard;
  float cap = min(uCap, ${f4(WB_LIVED_RUNG.civic)} * uWbLadderRef);
  vec3 c = mix(${glslRgb(CIVIC_FIRE_WB.emberHot)}, ${glslRgb(CIVIC_FIRE_WB.emberCool)}, smoothstep(0.0, 0.72, vLife));
  c *= cap / max(dot(${glslRgb(CIVIC_FIRE_WB.emberHot)}, ${LUMA_GLSL}), 1e-4);
  c *= min(1.0, cap / max(dot(c, ${LUMA_GLSL}), 1e-4));
  gl_FragColor = vec4(c / max(uWbExposure, 1e-3), al);
}`;

export class Embers {
  readonly points: THREE.Points;
  readonly u = {
    uOrigin: { value: new THREE.Vector3() }, uT: { value: 0 }, uLevel: { value: 1 }, uRadius: { value: 1 }, uHeight: { value: 10 },
    uWind: { value: new THREE.Vector4(0.8, -0.5, 0.3, 0) }, uPx: { value: 800 }, uGain: { value: 4 },
    uColor: { value: new THREE.Color(1.0, 0.42, 0.09) },
    uCap: { value: CIVIC_FIRE_CAP as number }, uWbExposure: woodblockGlobals.uWbExposure, uWbLadderRef: woodblockGlobals.uWbLadderRef,
  };
  readonly woodblock: boolean;
  private t = 0;

  constructor(origin: THREE.Vector3, count: number, seed = 73, opts: CivicFxOptions = {}) {
    this.woodblock = opts.woodblock === true;
    this.u.uOrigin.value.copy(origin);
    const r = rng(seed);
    const g = new THREE.BufferGeometry();
    const s = new Float32Array(count * 4);
    for (let i = 0; i < s.length; i++) s[i] = r();
    g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(count * 3), 3));
    g.setAttribute("aSeed", new THREE.Float32BufferAttribute(s, 4));
    const m = new THREE.ShaderMaterial({
      vertexShader: EMBER_VERT, fragmentShader: this.woodblock ? EMBER_FRAG_WOODBLOCK : EMBER_FRAG, uniforms: this.u, transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: this.woodblock ? THREE.OneMinusSrcAlphaFactor : THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    m.name = this.woodblock ? "hb_civic_embers_wb" : "hb_civic_embers";
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = 11;
  }

  update(dt: number, level: number, radius: number, height: number, windTo: readonly [number, number], wind: number, camera: THREE.PerspectiveCamera, viewportH: number, night: number, moving: boolean): void {
    if (moving) this.t += dt;
    const U = this.u;
    U.uT.value = this.t; U.uLevel.value = level; U.uRadius.value = radius; U.uHeight.value = height;
    U.uWind.value.set(windTo[0], windTo[1], wind, 0);
    U.uPx.value = viewportH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    U.uGain.value = 1.6 + 3.5 * night;
    this.points.visible = level > 0.02 && moving;
  }

  dispose(): void { this.points.geometry.dispose(); (this.points.material as THREE.Material).dispose(); }
}

// ------------------------------------------------------------------ glints

const GLINT_VERT = /* glsl */ `
attribute vec3 aAt;
attribute float aK;
uniform float uSize;
varying vec2 vQ;
varying float vK;
void main() {
  vQ = position.xy;
  vK = aK;
  vec4 mv = viewMatrix * vec4(aAt, 1.0);
  mv.xyz += normalize(-mv.xyz) * 0.8;
  mv.xy += position.xy * uSize * (0.4 + 0.6 * aK);
  gl_Position = projectionMatrix * mv;
}`;

const GLINT_FRAG = /* glsl */ `
uniform vec3 uCol;
varying vec2 vQ;
varying float vK;
void main() {
  float r2 = dot(vQ, vQ);
  // a soft core + a four-point star: struck gold catching the light
  float star = exp(-abs(vQ.x) * 22.0) * exp(-abs(vQ.y) * 2.5) + exp(-abs(vQ.y) * 22.0) * exp(-abs(vQ.x) * 2.5);
  float g = exp(-r2 * 16.0) + 0.55 * star;
  gl_FragColor = vec4(uCol * g * vK * (1.0 - smoothstep(0.6, 1.0, r2)), 1.0);
}`;

// v3: a hand-cut struck-gold star (disc + four tapering blades, fwidth-antialiased), alpha-blended under the cap
export const GLINT_FRAG_WOODBLOCK = /* glsl */ `
uniform float uCap;
uniform float uWbExposure;
uniform float uWbLadderRef;
varying vec2 vQ;
varying float vK;
void main() {
  float ax = abs(vQ.x), ay = abs(vQ.y), r = length(vQ);
  float d = max(0.2 - r, max(0.06 * (1.0 - ax / 0.9) - ay, 0.06 * (1.0 - ay / 0.9) - ax));
  float aa = fwidth(d) + 1e-4;
  float al = smoothstep(-aa, aa, d) * clamp(vK, 0.0, 1.0);
  if (al < 0.004) discard;
  vec3 c = ${glslRgb(CIVIC_FIRE_WB.glint)};
  c *= min(uCap, ${f4(WB_LIVED_RUNG.civic)} * uWbLadderRef) / max(dot(c, ${LUMA_GLSL}), 1e-4);
  gl_FragColor = vec4(c / max(uWbExposure, 1e-3), al);
}`;

export class Glints {
  readonly mesh: THREE.Mesh;
  private readonly k: THREE.InstancedBufferAttribute;
  readonly u = {
    uSize: { value: 1.6 }, uCol: { value: new THREE.Color(1.0, 0.72, 0.28) },
    uCap: { value: CIVIC_FIRE_CAP as number }, uWbExposure: woodblockGlobals.uWbExposure, uWbLadderRef: woodblockGlobals.uWbLadderRef,
  };
  readonly woodblock: boolean;

  constructor(at: readonly THREE.Vector3[], opts: CivicFxOptions = {}) {
    this.woodblock = opts.woodblock === true;
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(QUAD, 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const a = new Float32Array(at.length * 3);
    at.forEach((p, i) => a.set([p.x, p.y, p.z], i * 3));
    g.setAttribute("aAt", new THREE.InstancedBufferAttribute(a, 3));
    this.k = new THREE.InstancedBufferAttribute(new Float32Array(at.length), 1);
    this.k.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("aK", this.k);
    g.instanceCount = at.length;
    const m = new THREE.ShaderMaterial({
      vertexShader: GLINT_VERT, fragmentShader: this.woodblock ? GLINT_FRAG_WOODBLOCK : GLINT_FRAG, uniforms: this.u, transparent: true, depthWrite: false, depthTest: true,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: this.woodblock ? THREE.OneMinusSrcAlphaFactor : THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    m.name = this.woodblock ? "hb_civic_glints_wb" : "hb_civic_glints";
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 12;
  }

  set(i: number, k: number): void { this.k.array[i] = k; }
  commit(sizeM: number, gain: number): void { this.k.needsUpdate = true; this.u.uSize.value = sizeM; this.u.uCol.value.setRGB(1.0, 0.72, 0.28).multiplyScalar(gain); }

  dispose(): void { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); }
}

// ------------------------------------------------------------------ glow material

/**
 * Furnace mouths, coal beds, the fire bowl: emissive × level (own uniform; a furnace burns by day too).
 * On v3 (`woodblock: true`), uses an unlit MeshBasicMaterial so a nearby real PointLight (1/d² decay) never throws
 * an unclamped specular spike onto a kiln mouth or coal bed; v2 keeps MeshStandardMaterial unchanged.
 */
export function glowMaterial(level: THREE.IUniform<number>, glowHex = "#FF8A3A", baseHex = "#2A1A12", woodblock = false): THREE.MeshStandardMaterial | THREE.MeshBasicMaterial {
  if (woodblock) {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(glowHex), fog: false });
    m.name = "hb_civic_glow_wb";
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uGlowLevel = level;
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uGlowLevel;")
        .replace("vec4 diffuseColor = vec4( diffuse, opacity );", "vec4 diffuseColor = vec4( diffuse * uGlowLevel, opacity );");
    };
    m.customProgramCacheKey = () => "hb_civic_glow_wb";
    return m;
  }
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(baseHex), roughness: 0.6, metalness: 0, emissive: new THREE.Color(glowHex) });
  m.name = "hb_civic_glow";
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uGlowLevel = level;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uGlowLevel;")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= uGlowLevel;");
  };
  m.customProgramCacheKey = () => "hb_civic_glow";
  return m;
}
