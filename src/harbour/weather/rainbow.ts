import * as THREE from "three";
import { woodblockGlobals } from "../world/shaders/woodblock";

/**
 * The recovery rainbow: when the DEWS weather improves from ≥ Alert to ≤ Watch during a visit, a bow
 * hangs over the harbour for a few minutes. P3-03 a flat woodblock print, not a spectrum:
 *
 *  - centred opposite the sun (the antisolar side of the view), seen through the thinning rain;
 *  - THREE flat ukiyo-e mineral bands (RAINBOW_BANDS), outside → in: a warm gold lead (#e8c27a, H 39.3°: never the
 *    One Scarlet, outside the One Warm-Hue guard), a muted celadon and a soft indigo-violet, cut with a hair of
 *    bokashi between them; the gold leads the bow in as the recovery opens;
 *  - the brighter sky inside the bow, Alexander's dark band between the bows, and a fainter secondary bow
 *    with the bands reversed;
 *  - the bow's legs fade where the rain curtain ends;
 *  - by night under a bright moon (W07) a silver moonbow at about a quarter strength; under a dim / new moon there is
 *    no bow to hang, so the recovery prints a faint moon-silver CLEARING veil in its place (`clear`: the deck parting
 *    over the stars), its finished luminance at most RAINBOW_CLEAR_RUNG × uWbLadderRef (Law 4), so a night recovery is
 *    never sound-only truth (the audio's F♯6).
 *
 * The bow keeps the sun's brightness but not its hue (a scalar: a flat pigment never warms toward red). A rainbow is
 * light from drops anywhere along the line of sight, so it overlays distant land as well as sky. It is fixed in
 * angle relative to the viewer (a pan, a translation, leaves it in place, as in life). But the drops that make it
 * hang BEYOND the harbour: the Pharos, the chimneys and the near town stand in front of the bow. With no depth
 * texture to read, the bow is laid as a few depth-tested sheets spread over a range of view depths (each carrying a
 * share of the light): geometry nearer than the range hides it, geometry inside it hides part of it (a soft depth
 * fade), the far sea and land past it keep it whole. One screen-covering instanced draw (premultiplied: adds light,
 * the dark band subtracts a little), only while shown. `apex` (rainbowApex) is the bow's crown for the audio's pan.
 */
const LAYERS = 4;

/** The three flat bands, outside → in (sRGB hex). Every one: H ≥ 36° or S ≤ 0.44, and never the One Scarlet. */
export const RAINBOW_BANDS = ["#e8c27a", "#9bc4b0", "#7e8ab8"] as const;
/** The new-moon clearing veil's finished luminance ceiling, a ratio of the beacon B (Law 4: ≤ 0.12 B). */
export const RAINBOW_CLEAR_RUNG = 0.08;
/** The veil's moon-silver (linear, luma ≈ 0.98). */
const CLEAR_SILVER = [0.88, 0.99, 1.16] as const;

const f4 = (v: number) => v.toFixed(4);
const lin3 = (hex: string) => { const c = new THREE.Color(hex); return `vec3(${f4(c.r)}, ${f4(c.g)}, ${f4(c.b)})`; };

export const RAINBOW_VERT = /* glsl */ `
attribute float aLayer;      // 0..1 across the sheets, near to far
uniform vec2 uDepth;         // view depth (m) of the nearest and the farthest sheet
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  vec4 c = projectionMatrix * vec4(0.0, 0.0, -mix(uDepth.x, uDepth.y, aLayer), 1.0);
  gl_Position = vec4(position.xy, c.z / c.w, 1.0);
}`;

export const RAINBOW_FRAG = /* glsl */ `
uniform mat4 uInvProjView;
uniform vec3 uCamPos;
uniform vec3 uBowDir;      // world direction of the bow centre
uniform float uRadius;     // bow radius (deg)
uniform float uK;          // strength 0..1
uniform vec3 uSunCol;
uniform float uSilver;     // W07 moonbow: 1 = mostly white-silver, at a quarter strength
uniform float uClear;      // P3-03 new moon: 1 = the clearing veil in the bow's place
uniform float uWbExposure;
uniform float uWbLadderRef;
varying vec2 vNdc;
// three flat mineral bands (x 0 = outside … 1 = inside) with a hair of bokashi between; the gold leads in
vec3 rbBands(float x, vec3 lead) {
  float ab = smoothstep(0.2933, 0.3733, x), bc = smoothstep(0.6267, 0.7067, x);
  return mix(mix(${lin3(RAINBOW_BANDS[0])} * lead.x, ${lin3(RAINBOW_BANDS[1])} * lead.y, ab), ${lin3(RAINBOW_BANDS[2])} * lead.z, bc);
}
float rbEdge(float x) { return smoothstep(-0.06, 0.06, x) * (1.0 - smoothstep(0.94, 1.06, x)); }
void main() {
  vec4 w = uInvProjView * vec4(vNdc, 1.0, 1.0);
  vec3 ray = normalize(w.xyz / w.w - uCamPos);
  float ang = degrees(acos(clamp(dot(ray, uBowDir), -1.0, 1.0)));
  float r = ang / uRadius;                 // 1 = the primary's outer (gold) edge
  float bw = 0.085;                        // primary width (relative): ~1.8° of 42°
  vec3 lead = vec3(smoothstep(0.0, 0.35, uK), smoothstep(0.1, 0.6, uK), smoothstep(0.2, 0.85, uK));
  // primary: gold outside (r = 1) to indigo-violet inside (r = 1 - bw)
  float xp = (1.0 - r) / bw;
  vec3 col = rbBands(xp, lead) * rbEdge(xp);
  // the sky inside the bow is brighter
  float inside = (1.0 - smoothstep(1.0 - bw * 1.2, 1.0 - bw * 0.6, r)) * smoothstep(0.35, 0.95, r);
  col += vec3(0.85, 0.88, 0.9) * inside * 0.07;
  // secondary bow (reversed: gold inside) at ~1.21 r, wider and fainter
  float r2 = 1.21;
  float xs2 = (r - r2) / (bw * 1.8);
  col += rbBands(xs2, lead) * rbEdge(xs2) * 0.32;
  // Alexander's dark band between the bows
  float dark = smoothstep(1.0, 1.04, r) * (1.0 - smoothstep(r2 - 0.04, r2, r));
  // the legs fade toward the ground and the near foreground: strongest overhead, over the far water and sky
  float up = dot(normalize(ray - uBowDir * dot(ray, uBowDir)), vec3(0.0, 1.0, 0.0));
  float legs = smoothstep(0.05, 0.75, up) * smoothstep(-0.75, 0.2, vNdc.y);
  float k = uK * legs / ${LAYERS}.0;
  col = mix(col, vec3(dot(col, vec3(0.3, 0.4, 0.3))) * vec3(0.92, 0.97, 1.08), uSilver * 0.82);
  // the sun's brightness, never its hue (a scalar keeps every band's pigment hue)
  vec3 sun = uSunCol / max(max(uSunCol.r, max(uSunCol.g, uSunCol.b)), 1e-3);
  float bowK = k * (1.0 - 0.75 * uSilver) * (1.0 - uClear);
  vec3 light = col * mix(1.0, dot(sun, vec3(0.2126, 0.7152, 0.0722)), 0.35) * 0.46 * bowK;
  // P3-03 the new-moon clearing veil: a broad moon-silver lift where the bow would stand (finished Y <= rung x B)
  float veil = smoothstep(0.35, 0.8, r) * (1.0 - smoothstep(0.96, 1.22, r));
  light += vec3(${CLEAR_SILVER.map(f4).join(", ")}) * veil * k * uClear * ${f4(RAINBOW_CLEAR_RUNG)} * uWbLadderRef / max(uWbExposure, 1e-3);
  float alpha = dark * 0.09 * bowK;
  if (dot(light, vec3(1.0)) < 0.0015 / ${LAYERS}.0 && alpha < 0.002 / ${LAYERS}.0) discard;
  gl_FragColor = vec4(light, alpha);
}`;

/** CPU twin of one primary band's emitted light (linear), after the sun's scalar and the moonbow's silver. */
export function rainbowBandLight(band: 0 | 1 | 2, sunLuma = 1, silver = 0, k = 1): [number, number, number] {
  const c = new THREE.Color(RAINBOW_BANDS[band]);
  let rgb: [number, number, number] = [c.r, c.g, c.b];
  const y = 0.3 * rgb[0] + 0.4 * rgb[1] + 0.3 * rgb[2], m = silver * 0.82, grey = [y * 0.92, y * 0.97, y * 1.08];
  rgb = rgb.map((v, i) => v + (grey[i] - v) * m) as [number, number, number];
  const gain = (1 + (sunLuma - 1) * 0.35) * 0.46 * k * (1 - 0.75 * silver);
  return rgb.map((v) => v * gain) as [number, number, number];
}

/** CPU twin of the clearing veil's peak finished luminance (the composite multiplies the exposure back). */
export function clearVeilY(k: number, clear: number, ladderRef = woodblockGlobals.uWbLadderRef.value): number {
  const yOf = 0.2126 * CLEAR_SILVER[0] + 0.7152 * CLEAR_SILVER[1] + 0.0722 * CLEAR_SILVER[2];
  return yOf * k * clear * RAINBOW_CLEAR_RUNG * ladderRef;
}

/** The bow's crown (rainbowApex): NDC x / y and its world azimuth / elevation (rad), valid while `visible`. */
export interface RainbowApex { x: number; y: number; azimuth: number; elevation: number; visible: boolean }

export class Rainbow {
  readonly mesh: THREE.Mesh;
  /** The bow's crown this frame (the audio's F♯6 pans to it); `visible` false while no bow or veil is shown. */
  readonly apex: RainbowApex = { x: 0, y: 0, azimuth: 0, elevation: 0, visible: false };
  /**
   * v3: the bow as the woodblock sea mirrors its feet: the centre's world direction, its radius (deg), the bow's
   * strength after the moonbow's quarter and the clearing veil's share (0 while no bow shows) and the moonbow's silver.
   */
  readonly water = { dir: new THREE.Vector3(0, 0, -1), radius: 18, k: 0, silver: 0 };
  private readonly mat: THREE.ShaderMaterial;
  private readonly fwd = new THREE.Vector3();
  private readonly tip = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();

  constructor() {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    g.setAttribute("aLayer", new THREE.InstancedBufferAttribute(Float32Array.from({ length: LAYERS }, (_, i) => i / (LAYERS - 1)), 1));
    g.instanceCount = LAYERS;
    this.mat = new THREE.ShaderMaterial({
      name: "hb_weather_rainbow", vertexShader: RAINBOW_VERT, fragmentShader: RAINBOW_FRAG,
      uniforms: {
        uInvProjView: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
        uBowDir: { value: new THREE.Vector3(0, 0, -1) }, uRadius: { value: 18 }, uK: { value: 0 },
        uSunCol: { value: new THREE.Color(1, 1, 1) }, uDepth: { value: new THREE.Vector2(800, 1100) }, uSilver: { value: 0 },
        uClear: { value: 0 }, uWbExposure: woodblockGlobals.uWbExposure, uWbLadderRef: woodblockGlobals.uWbLadderRef,
      },
      transparent: true, depthTest: true, depthWrite: false, fog: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 90;
    this.mesh.name = "weather-rainbow";
    this.mesh.visible = false;
  }

  /**
   * strength 0..1; sunDir = direction TO the sun. The bow centre sits on the antisolar side of the view,
   * sized to the frame (a 42° bow would not fit a 25° lens), its crown near the top of the frame.
   * `distance` = the rig's distance to its target; `horizon` = the painted sky card's distance (the sheets stay in front of it).
   * `moonbow` 1 = by night (a silver bow at a quarter strength); `clear` 0..1 = the share of a night recovery printed as
   * the new-moon clearing veil instead (no bright moon to hang a bow from).
   */
  update(strength: number, camera: THREE.PerspectiveCamera, sunDir: THREE.Vector3, sunCol: THREE.Color, distance: number, horizon: number, moonbow = 0, clear = 0): void {
    this.mesh.visible = this.apex.visible = strength > 0.003;
    this.water.k = 0;
    if (!this.mesh.visible) return;
    const u = this.mat.uniforms;
    // W07: by night the bow hangs opposite the moon (the key light), silver and at about a quarter strength (the shader)
    u.uSilver.value = moonbow;
    u.uClear.value = THREE.MathUtils.clamp(clear, 0, 1);
    // the rain curtain: just past the harbour's heart (the Pharos stands ~1.1 × the rig distance away) out to the far shore
    const far = Math.min(distance * 1.45, horizon * 0.85);
    u.uDepth.value.set(Math.min(distance * 1.16, far * 0.8), far);
    u.uK.value = strength;
    u.uSunCol.value.copy(sunCol);
    camera.updateMatrixWorld();
    u.uCamPos.value.copy(camera.position);
    u.uInvProjView.value.copy(this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert());
    const fwd = camera.getWorldDirection(this.fwd);
    const fwdAz = Math.atan2(fwd.x, -fwd.z);
    const pitch = Math.asin(THREE.MathUtils.clamp(fwd.y, -1, 1));          // negative looking down
    const vfov = camera.fov;
    const radius = vfov * 0.78;
    // antisolar side: the bow leans away from the sun's side of the view
    let rel = Math.atan2(sunDir.x, -sunDir.z) - fwdAz;
    rel = Math.atan2(Math.sin(rel), Math.cos(rel));
    const side = -Math.sign(Math.sin(rel) || 1) * Math.min(1, Math.abs(Math.sin(rel)));
    const az = fwdAz + THREE.MathUtils.degToRad(side * vfov * 0.25);
    // crown at ~12% below the frame top
    const crown = THREE.MathUtils.radToDeg(pitch) + vfov / 2 - vfov * 0.12;
    const el = THREE.MathUtils.degToRad(crown - radius);
    u.uBowDir.value.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    u.uRadius.value = radius;
    const w = this.water;
    w.dir.copy(u.uBowDir.value);
    w.radius = radius;
    w.silver = moonbow;
    w.k = strength * (1 - 0.75 * moonbow) * (1 - u.uClear.value);
    // the crown: straight up the bow from its centre, on the same azimuth
    const a = this.apex, ce = THREE.MathUtils.degToRad(crown);
    a.azimuth = az; a.elevation = ce;
    const p = this.tip.set(Math.sin(az) * Math.cos(ce), Math.sin(ce), -Math.cos(az) * Math.cos(ce)).add(camera.position).project(camera);
    a.x = p.x; a.y = p.y;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}
