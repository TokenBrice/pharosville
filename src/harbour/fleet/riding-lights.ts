import * as THREE from "three";
import type { WorldUniforms } from "../engine/uniforms";
import { LAMP_WAVE_GLSL, lampWaveUniforms } from "../lights/lamp-wave";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { woodblockGlobals } from "../world/shaders/woodblock";

/**
 * v3 woodblock nav-light book (Laws 3 and 4). The press prints no neon: under way a hull shows one restrained
 * warm-parchment masthead bead (decorative) and, with a peg reading, her amber stern lantern (analytical, D11); at
 * anchor or on her mooring the amber riding lantern. No red or green sidelight dots at all (the sidelights are
 * navigation decoration, and red would trespass on the One Scarlet). Every bead is capped on the night ladder:
 * WOODBLOCK_NAV_CAP for the fleet's lamps, WOODBLOCK_NAV_SELECTED_CAP for the selected ship's own. P1-12: both are
 * ratios of the finished beacon B; a laddered lamp prints at most cap × uWbLadderRef (= B) finished linear Y
 * (navLight 0.21 B: the lantern-housing rung, no longer the nominal 0.25 that sat 2.3× over the shore housings).
 */
export const WOODBLOCK_NAV_LAMPS = { masthead: "#f6e0b2", stern: "#eab26a", anchor: "#e6bb7c" } as const;
export const WOODBLOCK_NAV_CAP: number = NIGHT_LUMINANCE_LADDER.navLight;
export const WOODBLOCK_NAV_SELECTED_CAP: number = NIGHT_LUMINANCE_LADDER.selectedShip;
/** A lamp sprite's peak over its colour: core + halo (1 + 0.35) × the warmest oil jitter (≤ 1.06) × flicker (≤ 1). */
export const RIDING_PEAK_GAIN = 1.35 * 1.06;

/** Display-referred peak luminance of a lamp of linear colour (r, g, b) under the woodblock exposure, at full glow. */
export function lampDisplayPeak(r: number, g: number, b: number, exposure: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) * RIDING_PEAK_GAIN * Math.max(exposure, 1e-3);
}

/** The scale that holds a lamp at or under `cap` on the night ladder (1 when it already is). */
export function ladderScale(r: number, g: number, b: number, cap: number, exposure: number): number {
  const peak = lampDisplayPeak(r, g, b, exposure);
  return peak > cap ? cap / peak : 1;
}

/**
 * The fleet's own night lights, one Points draw: a small soft lamp per lit hull plus a short,
 * wave-broken reflection streak on the water under it. Hulls under way carry masthead, side
 * (red/green) and stern lights; anchored and moored hulls a dim oil anchor light (only some of
 * them, chosen by the caller). No light pools and no long pillars: those belong to the quay lamps.
 *
 * Per point: world position, colour (linear, pre-scaled), size (m), kind (0 lamp, 1 streak), the
 * water height under it (streak anchor) and whether it is analytical (1: a peg-reading stern / anchor lamp, D11).
 */
const VERT = /* glsl */ `
attribute vec3 aColor;
attribute vec4 aInfo;   // size (m), kind (0 lamp | 1 streak), water y, analytical (0 | 1)
uniform vec2 uResolution;
uniform float uGlow;
uniform float uSea;     // 0 calm … 1 rough: streak length and break-up
uniform float uWindowGlow;
${LAMP_WAVE_GLSL}
varying vec3 vColor;
varying float vKind;
varying float vAspect;
varying float vSeed;
void main() {
  vKind = aInfo.y;
  vSeed = fract(sin(dot(position.xz, vec2(12.9898, 78.233))) * 43758.5453);
  vec3 p = position;
  float sizeM = aInfo.x;
  if (vKind > 0.5) {
    // the streak hangs below the lamp's mirror image on the water: anchor at the water under it
    p.y = aInfo.z;
  }
  vec4 c = projectionMatrix * viewMatrix * vec4(p, 1.0);
  float pxPerM = projectionMatrix[1][1] * 0.5 * uResolution.y / max(c.w, 1e-3);
  float px = sizeM * pxPerM;
  if (vKind > 0.5) {
    // length ∝ the lamp's height over the water, ~40% of a quay lamp's pillar, longer in a swell
    float h = max(0.5, position.y - aInfo.z);
    float len = clamp(h * pxPerM * (0.55 + 0.5 * uSea), 4.0, 90.0);
    px = len;
    c.y -= len * 0.5 / (0.5 * uResolution.y) * c.w; // centre the sprite half its length below the anchor
    vAspect = clamp(sizeM * pxPerM * 1.6 / len, 0.04, 0.6);
  } else {
    // a lamp never shrinks below a couple of pixels: the fleet still glimmers from the overview
    px = clamp(px, sizeM >= 0.3 ? 3.4 : 2.0, 24.0);
    vAspect = 1.0;
  }
  gl_PointSize = px;
  gl_Position = c;
  vColor = aColor * uGlow;
  // the lamplighting wave (05-P3): the decorative riding lights take their moment from where the hull lies; a
  // peg-reading stern / anchor lamp is analytical (D11) and shows on the clock alone, never held back by the round or beat
  float wg = smoothstep(0.18, 0.5, uWindowGlow);
  if (wg > 1e-3 && aInfo.w < 0.5) vColor *= smoothstep(0.18, 0.5, hbLampGlow(uWindowGlow, hbLampRank(position, vSeed))) / wg;
}`;

const FRAG = /* glsl */ `
uniform float uTime;
uniform float uSea;
varying vec3 vColor;
varying float vKind;
varying float vAspect;
varying float vSeed;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float a;
  if (vKind < 0.5) {
    float r = length(q);
    a = exp(-r * r * 5.0) + 0.35 * exp(-r * r * 1.4);
  } else {
    // narrow, fading downward, broken into wavering dashes by the ripples
    float x = q.x / vAspect;
    float y = q.y * 0.5 + 0.5;                 // 0 top (at the hull) … 1 bottom
    float w = exp(-x * x * 2.2);
    float fall = (1.0 - y) * (1.0 - y);
    float dash = 0.55 + 0.45 * sin(y * (18.0 + 10.0 * uSea) - uTime * (2.2 + vSeed) + vSeed * 6.28);
    dash *= 0.7 + 0.3 * sin(y * 7.0 + uTime * 1.3 + vSeed * 3.0);
    float wob = sin(y * 23.0 + uTime * 3.1 + vSeed * 9.0) * 0.18 * y;
    w = exp(-(x - wob / vAspect * 0.2) * (x - wob / vAspect * 0.2) * 2.2);
    a = w * fall * max(0.0, dash) * 0.75;
  }
  if (a < 0.003) discard;
  // per-lamp oil warmth jitter & 2-harmonic lantern flicker (stills under reduced motion via uFleetTime)
  float flick = 0.90 + 0.06 * sin(uTime * (4.6 + 2.4 * vSeed) + vSeed * 6.283)
                     + 0.04 * sin(uTime * (11.3 + 3.7 * vSeed) + vSeed * 19.0);
  vec3 warmJit = mix(vec3(1.05, 0.95, 0.85), vec3(0.97, 1.02, 1.06), vSeed);
  gl_FragColor = vec4(vColor * warmJit * flick * a, 1.0);
}`;

export class RidingLights {
  readonly object: THREE.Points;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly info: Float32Array;
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private n = 0;
  readonly max: number;
  /** v3 woodblock: the press exposure the night ladder caps every lamp against (null: v2, uncapped). */
  private ladderExposure: THREE.IUniform<number> | null = null;

  constructor(u: WorldUniforms, max = 1600) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.info = new Float32Array(max * 4);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aColor", new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aInfo", new THREE.BufferAttribute(this.info, 4).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.geo = g;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uResolution: u.uResolution, uTime: u.uTime, uGlow: { value: 0 }, uSea: { value: 0.3 }, uWindowGlow: u.uWindowGlow, ...lampWaveUniforms },
      vertexShader: VERT, fragmentShader: FRAG,
      // additive colour, alpha untouched (later passes read the frame's alpha)
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.object = new THREE.Points(g, this.mat);
    this.object.name = "harbour-riding-lights";
    this.object.frustumCulled = false;
    this.object.renderOrder = 4;
  }

  begin(): void { this.n = 0; }

  /** v3 woodblock: cap every lamp on the night ladder against this exposure (WOODBLOCK_NAV_*); null restores v2. */
  setLadder(exposure: THREE.IUniform<number> | null): void { this.ladderExposure = exposure; }
  get laddered(): boolean { return this.ladderExposure !== null; }

  /**
   * A lamp (and its streak when `streak`) at (x,y,z) over water at height wy. `analytic`: a peg-reading stern / anchor
   * lamp (D11), lit on the clock alone; the default is decorative (the lamp round and the arrival beat). Laddered
   * (woodblock), the lamp is held at `cap` × uWbLadderRef display luminance at its peak (`cap` a ratio of the finished
   * beacon: WOODBLOCK_NAV_CAP by default).
   */
  add(x: number, y: number, z: number, r: number, g: number, b: number, size: number, wy: number, streak: number, analytic = false, cap: number = WOODBLOCK_NAV_CAP): void {
    if (this.n + 2 > this.max) return;
    if (this.ladderExposure) {
      const k = ladderScale(r, g, b, cap * woodblockGlobals.uWbLadderRef.value, this.ladderExposure.value);
      r *= k; g *= k; b *= k;
    }
    const a = analytic ? 1 : 0;
    let k = this.n * 3, q = this.n * 4;
    this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
    this.col[k] = r; this.col[k + 1] = g; this.col[k + 2] = b;
    this.info[q] = size; this.info[q + 1] = 0; this.info[q + 2] = wy; this.info[q + 3] = a;
    this.n++;
    if (streak <= 0) return;
    k = this.n * 3; q = this.n * 4;
    this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
    this.col[k] = r * streak; this.col[k + 1] = g * streak; this.col[k + 2] = b * streak;
    this.info[q] = size; this.info[q + 1] = 1; this.info[q + 2] = wy; this.info[q + 3] = a;
    this.n++;
  }

  /**
   * D11: put out the analytical lamps already submitted, at once (a held fleet frame keeps drawing them): their colour
   * goes to zero; the next full frame (begin / add / end) rebuilds the points from the evidence.
   */
  douseAnalytic(): void {
    let any = false;
    for (let i = 0; i < this.n; i++) if (this.info[i * 4 + 3] >= 0.5) { this.col.fill(0, i * 3, i * 3 + 3); any = true; }
    if (!any) return;
    const at = this.geo.getAttribute("aColor") as THREE.BufferAttribute;
    at.clearUpdateRanges(); at.addUpdateRange(0, this.n * 3); at.needsUpdate = true;
  }

  end(glow: number, sea: number): void {
    this.mat.uniforms.uGlow.value = glow;
    this.mat.uniforms.uSea.value = sea;
    this.object.visible = glow > 0.002 && this.n > 0;
    this.geo.setDrawRange(0, this.n);
    if (!this.n) return;
    for (const name of ["position", "aColor", "aInfo"]) {
      const at = this.geo.getAttribute(name) as THREE.BufferAttribute;
      at.clearUpdateRanges(); at.addUpdateRange(0, this.n * at.itemSize); at.needsUpdate = true;
    }
  }

  get count(): number { return this.n; }

  dispose(): void { this.geo.dispose(); this.mat.dispose(); }
}
