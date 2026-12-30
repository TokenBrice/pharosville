import * as THREE from "three";
import { hash01 } from "./variants";
import { anniversaryToday } from "../model/anniversary";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { woodblockGlobals } from "../world/shaders/woodblock";

/**
 * TŌRŌ-NAGASHI (Phase 4, P2-11 luminous memorials): on the anniversary of a dead coin's death (data: its FULL
 * `deathDate`, model/anniversary.ts, the same rule as the Wreck Cove panel's "anniversary today" and the cove's bell),
 * square cedar-and-washi paper lanterns are set adrift on the cove's calm water, TORO_PER_COIN for each coin remembered
 * today (at most TORO_MAX). No anniversary today: no lanterns, and the draws cost nothing (count 0, hidden): never a
 * nightly fake tōrō. Their washi glows warm honey (TORO_PIGMENTS.glow, the decorative lanterns' #ffbe5c) on the night
 * luminance ladder (Law 4 rank 9): TORO_GLOW × uWbLadderRef finished luminance, divided by uWbExposure in the program so
 * the press's exposure never crushes it. The paper walls print without the solid keyline (a 3-5 px lantern stays a
 * lantern, not a grey ink dot), and under each a few short gold strokes shiver on the water (TORO_REFLECT_CAP, High +
 * Medium only, frozen under reduced motion). Dev builds take `?toro=1` to preview TORO_PREVIEW lanterns on the real GPU
 * without faking a death date.
 */
export const TORO_GLOW = NIGHT_LUMINANCE_LADDER.toro;
export const TORO_PER_COIN = 3, TORO_MAX = 24, TORO_PREVIEW = 9;
/** The water-reflection strokes' rung (a ratio of B, × uWbLadderRef), under the lantern's own. */
export const TORO_REFLECT_CAP = 0.14;
/** Drawn larger than life (≈ 1.3 m square) so a lantern reads at cove zoom (1.8 crushed them to grey dots). */
export const TORO_SCALE = 2.6;
/** Drift speed (m/s) along the cove's current; a lantern is set adrift and fades out over one crossing. */
const TORO_DRIFT = 0.35;
/** Washi paper (kinari), cedar and the honey glow (H 36.2°): never the alarm scarlet, inside the One Warm-Hue rule. */
export const TORO_PIGMENTS = { washi: "#f2e8cf", cedar: "#564133", glow: "#ffbe5c" } as const;

/** True when today (the visitor's calendar) is the anniversary of a full death date from an earlier year. */
export function isWreckAnniversary(dateStr: string | null | undefined, now: Date): boolean {
  return anniversaryToday(dateStr, now);
}

/** How many lanterns drift today: TORO_PER_COIN per coin whose anniversary it is (capped); `preview` forces some. */
export function toroCount(dead: ReadonlyArray<{ deathDate: string }>, now: Date, preview = false): number {
  let n = 0;
  for (const d of dead) if (isWreckAnniversary(d.deathDate, now)) n++;
  return Math.min(TORO_MAX, Math.max(n * TORO_PER_COIN, preview ? TORO_PREVIEW : 0));
}

/** Where the lanterns drift: the cove's calm water (centre, half-extents across and along its current), the sea level. */
export interface ToroSite {
  x: number; z: number; rx: number; rz: number; y: number;
  /** open water here (no strand, no hulk): false pushes a lantern clear */
  clear?: ((x: number, z: number) => boolean) | undefined;
}

/** The drift site from the cove's zone polygon: its middle half, the current running north (−z) across it. */
export function toroSiteFrom(poly: ReadonlyArray<readonly [number, number]>, y = 0): ToroSite | null {
  if (poly.length < 3) return null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, rx: (x1 - x0) * 0.25, rz: (z1 - z0) * 0.3, y };
}

const toroPhases = Array.from({ length: TORO_MAX }, (_, i) => hash01(`toro${i}`));
const toroPhase = (i: number) => toroPhases[i] ?? hash01(`toro${i}`);

/** How far (m) lantern i has drifted down its lane since it was last set adrift, at clock t (s). */
const toroRun = (site: ToroSite, i: number, t: number) => {
  const len = 2 * site.rz;
  return (((toroPhase(i) * len + TORO_DRIFT * t) % len) + len) % len;
};

/** Lantern i's drift (x, z, fade 0..1, yaw) at clock t (s): lanes across the site, each set adrift in its turn. */
export function toroAt(site: ToroSite, i: number, n: number, t: number, out: [number, number, number, number] = [0, 0, 0, 0]): [number, number, number, number] {
  const lane = n > 1 ? (i / (n - 1)) * 2 - 1 : 0, len = 2 * site.rz;
  const j = toroPhase(i), wob = 0.18 * Math.sin(0.05 * t + 6.28 * j);
  const s = toroRun(site, i, t), u = s / len;
  const x = site.x + site.rx * (0.92 * lane + wob * 0.3), z = site.z + site.rz - s;
  // set on the water at the current's head, gone at its tail
  const fade = Math.min(1, u / 0.08, (1 - u) / 0.12);
  out[0] = x; out[1] = z; out[2] = Math.max(0, fade); out[3] = 0.6 * Math.sin(0.03 * t + 9 * j) + j * 6.28;
  return out;
}

/**
 * The toro clock time (s) at which lantern i was last set adrift, as of clock t: deterministic (its lane's phase and
 * the drift), so the audio layer's `rin` chime can ring each release without a timer of its own. Before the first
 * crossing completes it may be negative (the lantern was already adrift when the clock started).
 */
export function toroReleasedAt(site: ToroSite, i: number, t: number): number {
  return t - toroRun(site, i, t) / TORO_DRIFT;
}

const TORO_VERTEX = /* glsl */ `
attribute float aPart;
varying float vToroPaper;
`;
const LUMA = "vec3(0.2126, 0.7152, 0.0722)";
/**
 * The washi's glow: honey at TORO_GLOW × uWbLadderRef finished luminance at full night (uToroGlow rises to TORO_GLOW from
 * dusk), divided by the press exposure (uToroExposure = woodblockGlobals.uWbExposure; the composite multiplies it back).
 */
export const TORO_EMISSIVE = /* glsl */ `totalEmissiveRadiance += uToroGold * (min(uToroGlow, ${TORO_GLOW.toFixed(3)}) * uToroLadder / (max(dot(uToroGold, ${LUMA}), 1e-3) * max(uToroExposure, 1e-3))) * step(0.5, vToroPaper);`;
/**
 * The tail of the solid-MRT ink write (world/materials WB_SOLID_MRT_INK: its ink weight, never thin, gold or in shadow)
 * the lantern rewrites so its paper faces (aPart > 0.5) print un-inked; the cedar keeps the solid weight.
 */
export const TORO_INK_ANCHOR = "uHbWbInk.y, 0.0, 0.0, 0.0);";
export const TORO_INK_PAPERLESS = "uHbWbInk.y * (1.0 - step(0.5, vToroPaper)), 0.0, 0.0, 0.0);";

/**
 * The water-reflection strokes (GLSL ES 3.00, a RawShaderMaterial): TORO_STROKES short golden bars under each lantern,
 * stacked toward the camera (its ground bearing from the lantern), shortening away from it, shivering across on the toro
 * clock (frozen under reduced motion: the clock holds). uWbDetail: 4 strokes on High, 3 on Medium, none on Low. Each
 * stroke's finished luminance is at most TORO_REFLECT_CAP × uWbLadderRef (over-blended: never above max(sea, cap)).
 * Geometry: position.x across the bar (−1..1), position.y across its thickness (−1..1), position.z the stroke index.
 * The shiver's phase is the lantern's own (gl_InstanceID), never its drifting position, so the bars sway smoothly as the
 * lantern floats. Each bar holds at least TORO_REFLECT_MIN_PX projected pixels thick (uToroViewH: the live viewport
 * height, projectionMatrix[1][1] the FOV factor, foreshortened by the view's elevation over the water), and the stack's
 * pitch at least TORO_REFLECT_PITCH thicknesses, so a far cove still reads as separate horizontal strokes.
 */
export const TORO_STROKES = 4;
/** Each reflection bar's projected thickness floor (px) and the stack's centre-to-centre pitch (× the bar's thickness). */
export const TORO_REFLECT_MIN_PX = 1.8, TORO_REFLECT_PITCH = 2.2;
export const TORO_REFLECT_VERT = /* glsl */ `precision highp float;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
uniform vec3 cameraPosition;
uniform float uToroT, uWbDetail, uToroViewH;
in vec3 position;
in mat4 instanceMatrix;
out vec2 vBar;
out float vFade;
void main() {
  vec4 c = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float fade = length(instanceMatrix[0].xyz);
  float k = position.z;
  // High draws ${TORO_STROKES} strokes, Medium ${TORO_STROKES - 1}, Low none (the mesh is hidden there too)
  float on = step(0.25, uWbDetail) * step(k + 0.5, ${(TORO_STROKES - 1).toFixed(1)} + step(0.75, uWbDetail));
  vec2 toCam = cameraPosition.xz - c.xz;
  toCam /= max(length(toCam), 1e-3);
  vec2 across = vec2(-toCam.y, toCam.x);
  // the lantern's own seed (its instance), steady as it drifts: the bars shiver, never flicker
  float seed = fract(sin(float(gl_InstanceID) * 12.9898 + 4.1414) * 43758.5453);
  float shiver = sin(uToroT * (1.7 + 0.6 * k) + 6.2831 * seed + 1.9 * k);
  float s = ${TORO_SCALE.toFixed(2)} * fade * on;
  float halfLen = s * (0.24 - 0.04 * k);
  // the projected pixel floor: metres per pixel at the lantern, along the water toward the camera (foreshortened)
  float w = max((projectionMatrix * viewMatrix * vec4(c.xyz, 1.0)).w, 1e-3);
  float elev = max(abs(normalize(cameraPosition - c.xyz).y), 0.2);
  float mPerPx = w / max(projectionMatrix[1][1] * 0.5 * uToroViewH * elev, 1e-3);
  float halfT = max(s * 0.022, 0.5 * ${TORO_REFLECT_MIN_PX.toFixed(2)} * mPerPx) * step(1e-4, s);
  float pitch = max(s * 0.16, ${TORO_REFLECT_PITCH.toFixed(2)} * 2.0 * halfT);
  vec2 p = c.xz + toCam * (s * 0.34 + pitch * k) + across * (position.x * halfLen + s * 0.045 * shiver) + toCam * position.y * halfT;
  gl_Position = projectionMatrix * viewMatrix * vec4(p.x, c.y + 0.03, p.y, 1.0);
  vBar = vec2(position.x, k);
  vFade = fade;
}
`;
export const TORO_REFLECT_FRAG = /* glsl */ `precision highp float;
uniform vec3 uToroGold;
uniform float uToroGlow, uToroExposure, uToroLadder;
in vec2 vBar;
in float vFade;
out highp vec4 fragColor;
void main() {
  // a crisp brush stroke: full body, tapered ends; the farther strokes a little dimmer
  float body = 1.0 - smoothstep(0.6, 1.0, abs(vBar.x));
  float rung = ${TORO_REFLECT_CAP.toFixed(2)} * uToroLadder * (1.0 - 0.15 * vBar.y);
  vec3 col = uToroGold * (rung / max(dot(uToroGold, ${LUMA}), 1e-3)) / max(uToroExposure, 1e-3);
  float a = 0.85 * body * clamp(vFade, 0.0, 1.0) * clamp(uToroGlow / ${TORO_GLOW.toFixed(3)}, 0.0, 1.0);
  fragColor = vec4(col, a);
}
`;

/** The strokes' quads (TORO_STROKES of them, in stroke-index space; the vertex program lays them on the water). */
function toroReflectGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [];
  for (let k = 0; k < TORO_STROKES; k++) {
    const b = pos.length / 3;
    pos.push(-1, -1, k, 1, -1, k, 1, 1, k, -1, 1, k);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/** The lanterns: one instanced draw, plus their reflection strokes (one more), hidden (count 0) with no anniversary today. */
export class ToroNagashi {
  readonly mesh: THREE.InstancedMesh;
  /**
   * The water-reflection strokes: a SIBLING of `mesh`, never its child (the woodblock press hides every MRT solid, the
   * lanterns included, during its Pass B overlay draw, and a child would vanish with them). The owner adds it beside
   * `mesh` and removes it on dispose; it follows the lanterns' count, visibility and drift here.
   */
  readonly reflectMesh: THREE.InstancedMesh;
  readonly uniforms = { uToroGlow: { value: 0 }, uToroGold: { value: new THREE.Color(TORO_PIGMENTS.glow) } };
  private n = 0;
  private t = 0;
  private readonly drift: [number, number, number, number] = [0, 0, 0, 0];
  private readonly released: number[] = [];
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly q0 = new THREE.Quaternion();
  private readonly uT = { value: 0 };
  private readonly uViewH = { value: 1080 };
  private readonly viewport = new THREE.Vector4();

  constructor(readonly site: ToroSite, material?: (hooks: { vertexHead: string; vertexPose: string; fragmentHead: string; emissive: string; uniforms: Record<string, THREE.IUniform> }) => THREE.Material) {
    const geo = toroGeometry();
    const press = { uToroExposure: woodblockGlobals.uWbExposure, uToroLadder: woodblockGlobals.uWbLadderRef };
    const hooks = {
      vertexHead: TORO_VERTEX, vertexPose: "vToroPaper = aPart;",
      fragmentHead: "varying float vToroPaper;\nuniform float uToroGlow;\nuniform vec3 uToroGold;\nuniform float uToroExposure;\nuniform float uToroLadder;",
      // the washi walls glow honey at night on the tōrō rung (Law 4), ÷ the press exposure
      emissive: TORO_EMISSIVE,
      uniforms: { ...this.uniforms, ...press } as Record<string, THREE.IUniform>,
    };
    const mat = material?.(hooks) ?? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
    // the paper walls print un-inked: the solid keyline would eat a 3-5 px lantern into a grey dot (cedar keeps its ink)
    const hook = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      hook.call(mat, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace(TORO_INK_ANCHOR, TORO_INK_PAPERLESS);
    };
    this.mesh = new THREE.InstancedMesh(geo, mat, TORO_MAX);
    this.mesh.name = "cove-toro-nagashi";
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.count = 0;
    this.mesh.visible = false;

    const reflect = new THREE.RawShaderMaterial({
      name: "hb_toro_reflect",
      glslVersion: THREE.GLSL3,
      vertexShader: TORO_REFLECT_VERT,
      fragmentShader: TORO_REFLECT_FRAG,
      uniforms: { ...this.uniforms, ...press, uToroT: this.uT, uWbDetail: woodblockGlobals.uWbDetail, uToroViewH: this.uViewH },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.reflectMesh = new THREE.InstancedMesh(toroReflectGeometry(), reflect, TORO_MAX);
    this.reflectMesh.name = "cove-toro-reflection";
    this.reflectMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.reflectMesh.frustumCulled = false;
    this.reflectMesh.castShadow = false;
    this.reflectMesh.receiveShadow = false;
    this.reflectMesh.matrixAutoUpdate = false;
    this.reflectMesh.count = 0;
    this.reflectMesh.visible = false;
    // the bars' pixel floor reads the live viewport (the canvas or the pass's render target) as they draw
    this.reflectMesh.onBeforeRender = (renderer) => {
      const h = renderer.getCurrentViewport(this.viewport).w;
      if (h > 0) this.uViewH.value = h;
    };
  }

  /** How many drift (0 hides the draws). */
  setCount(n: number): void {
    this.n = Math.max(0, Math.min(TORO_MAX, Math.floor(n)));
    this.mesh.count = this.n;
    this.reflectMesh.count = this.n;
    this.mesh.visible = this.n > 0;
    if (!this.n) this.reflectMesh.visible = false;
    this.released.length = this.n;
    for (let i = 0; i < this.n; i++) this.released[i] = toroReleasedAt(this.site, i, this.t);
  }
  get count(): number { return this.n; }
  /** The lanterns' own clock (s): it holds under reduced motion. */
  get clock(): number { return this.t; }
  /** When (toro clock, s) each lantern adrift was last set on the water: the audio `rin` hook. */
  get releasedAtSec(): readonly number[] { return this.released; }

  /**
   * @param moving false under reduced motion: the lanterns (and their reflections) hold where they float
   * @param night 0 day … 1 night: the washi glows (≤ TORO_GLOW) from dusk
   * @param sea the water's height (x, z), when the ocean is known
   * @param keepOff hulks and posts to keep clear of (x, z, radius)
   */
  update(dt: number, moving: boolean, night: number, sea?: (x: number, z: number) => number, keepOff: ReadonlyArray<readonly [number, number, number]> = []): void {
    this.uniforms.uToroGlow.value = TORO_GLOW * THREE.MathUtils.smoothstep(night, 0.15, 0.7);
    this.reflectMesh.visible = this.n > 0 && this.uniforms.uToroGlow.value > 0 && woodblockGlobals.uWbDetail.value > 0.25;
    if (!this.n) return;
    if (moving) this.t += dt;
    this.uT.value = this.t;
    for (let i = 0; i < this.n; i++) {
      const at = toroAt(this.site, i, this.n, this.t, this.drift);
      const yaw = at[3];
      let [x, z, fade] = at;
      for (const [kx, kz, kr] of keepOff) {
        const dx = x - kx, dz = z - kz, d = Math.hypot(dx, dz), r = kr + 1.2;
        if (d < r && d > 1e-3) { x = kx + dx / d * r; z = kz + dz / d * r; }
      }
      if (this.site.clear && !this.site.clear(x, z)) fade = 0;
      this.released[i] = toroReleasedAt(this.site, i, this.t);
      const water = sea?.(x, z) ?? this.site.y;
      const bob = moving ? 0.03 * Math.sin(this.t * 1.3 + i * 1.7) : 0;
      this.p.set(x, water + bob, z);
      this.q.setFromAxisAngle(this.up, yaw);
      this.s.setScalar(TORO_SCALE * fade + 1e-4);
      this.mesh.setMatrixAt(i, this.m4.compose(this.p, this.q, this.s));
      // the reflection: unturned, on the water, its scale the lantern's fade (the program sizes the strokes)
      this.p.y = water;
      this.s.setScalar(fade + 1e-4);
      this.reflectMesh.setMatrixAt(i, this.m4.compose(this.p, this.q0, this.s));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.reflectMesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent(); this.mesh.dispose();
    this.reflectMesh.removeFromParent(); this.reflectMesh.dispose();
    this.reflectMesh.geometry.dispose();
    (this.reflectMesh.material as THREE.Material).dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/** A square floating lantern: a cedar float, four washi walls on cedar corner posts, a cedar top rim (0.5 m). */
function toroGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], part: number[] = [];
  const cedar = new THREE.Color(TORO_PIGMENTS.cedar), washi = new THREE.Color(TORO_PIGMENTS.washi);
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: THREE.Color, k: number) => {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).toNonIndexed();
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); col.push(c.r, c.g, c.b); part.push(k);
    }
    g.dispose();
  };
  const h = 0.25, w = 0.22;
  box(-h, 0, -h, h, 0.06, h, cedar, 0);                        // the float
  box(-w, 0.06, -w, w, 0.44, w, washi, 1);                     // the washi walls (glowing)
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) box(sx * w - 0.025, 0.06, sz * w - 0.025, sx * w + 0.025, 0.47, sz * w + 0.025, cedar, 0);
  box(-w - 0.03, 0.44, -w - 0.03, w + 0.03, 0.48, w + 0.03, cedar, 0); // the top rim
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("aPart", new THREE.Float32BufferAttribute(part, 1));
  return g;
}
