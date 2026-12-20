import * as THREE from "three";
import { BlendFunction, Effect, EffectAttribute, EffectPass, type EffectComposer } from "postprocessing";

/**
 * STALE FOG: sea fog that rolls in ONLY when the fleet's data (/api/stablecoins) is stale or
 * unavailable (research/04 §3 "Freshness", §8.2). Never decoration.
 *
 * A depth-aware post effect (scene-linear, before bloom / AgX) integrating an exponential height fog
 * along each view ray: thick on the water, thinning up the hill so the town and the Pharos stand
 * out of the bank, drifting in banks with clear lanes between them, starting beyond the near foreground
 * (which stays crisp) and thickening with distance. Bright lamps keep and spread their HDR excess, so
 * the harbour lights bloom through the murk as halos. The pass is disabled at zero.
 *
 * v1/v2 layouts only, and its own lazy chunk: ReadingsSystem imports this module only off the v3 woodblock press, whose
 * composite prints the same stale amount (readings.fog) as stratified sumi fog. Keep it free of static importers.
 */
const FRAG = /* glsl */ `
uniform float uAmount;
uniform vec3 uFogCol;
uniform mat4 uCamWorld;
uniform mat4 uInvProj;
uniform float uTime;
uniform sampler2D uNoise;
uniform float uFocus;          // camera distance to the framed water (m): fog starts beyond the near foreground
uniform float uCameraDensity;  // exp(-max(camera world y, 0) / H), constant over the entire pass
const float H = 16.0;          // scale height of the bank (m)
const float A = 0.03;          // density at the sea surface (1/m)
void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  float viewZ = perspectiveDepthToViewZ(depth, cameraNear, cameraFar);
  vec4 ray = uInvProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 vp = ray.xyz / ray.w;
  vp *= viewZ / vp.z;
  vec3 cp = uCamWorld[3].xyz;
  vec3 wp = (uCamWorld * vec4(vp, 1.0)).xyz;
  float L = length(wp - cp);
  float dy = wp.y - cp.y;
  float e1 = exp(-max(wp.y, 0.0) / H);
  float od = abs(dy) > 0.5 ? A * L * H * (e1 - uCameraDensity) / -dy : A * L * uCameraDensity;
  // drifting banks: two octaves of the shared fbm, sampled along the ray near the water, moving with
  // the onshore breeze; clear lanes open between them
  vec3 qp = mix(cp, wp, clamp((cp.y - 6.0) / max(cp.y - wp.y, 1.0), 0.0, 1.0));
  vec2 q = qp.xz + vec2(uTime * 2.2, uTime * 0.9);
  float n = texture2D(uNoise, q * 0.0021).r * 0.7 + texture2D(uNoise, q * 0.0068 + 0.37).g * 0.45;
  // Above the bank the ray ends before it reaches the water. Fade the
  // projected lanes there, or the sky card extrudes them into vertical bars.
  float bank = 0.1 + 1.9 * smoothstep(0.32, 0.8, n);
  od *= mix(bank, 1.0, smoothstep(0.0, H * 1.5, wp.y));
  // the near foreground stays crisp; the bank thickens with distance (aerial depth)
  od *= smoothstep(uFocus * 0.25, uFocus * 1.15, L) * (0.75 + 0.5 * smoothstep(uFocus, uFocus * 2.2, L));
  // a veil, never a wall: the harbour stays legible through the thickest bank
  float f = min(1.0 - exp(-od), 0.88) * uAmount;
  vec3 col = mix(inputColor.rgb, uFogCol, f);
  // lamps, windows and the beam keep (and spread) their HDR excess: halos bloom through the fog
  col += max(inputColor.rgb - 0.8, 0.0) * f * 1.1;
  outputColor = vec4(col, inputColor.a);
}`;

export class StaleFogEffect extends Effect {
  constructor(noise: THREE.Texture, time: THREE.IUniform<number>) {
    super("StaleFogEffect", FRAG, {
      blendFunction: BlendFunction.SET,
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ["uAmount", new THREE.Uniform(0)],
        ["uFogCol", new THREE.Uniform(new THREE.Color())],
        ["uCamWorld", new THREE.Uniform(new THREE.Matrix4())],
        ["uInvProj", new THREE.Uniform(new THREE.Matrix4())],
        ["uTime", time as THREE.Uniform],
        ["uNoise", new THREE.Uniform(noise)],
        ["uFocus", new THREE.Uniform(300)],
        ["uCameraDensity", new THREE.Uniform(1)],
      ]),
    });
  }
}

const LUM = new THREE.Vector3(0.2126, 0.7152, 0.0722);
const lum = (c: THREE.Color): number => c.r * LUM.x + c.g * LUM.y + c.b * LUM.z;

/**
 * E10 readable stale night (O4-I7, O1-I7): the bank wears ONE sea-smoke hue at every hour, a pale near-neutral grey
 * with a whisper of the stale dot's amber (display sRGB: HSL saturation .04, b − r = −.03), never the hour's tint, so
 * pale and milky means stale by night as by day. Only its luminance follows the hour: the hour's air (its haze with a
 * touch of horizon light), moonlit and lamp-lit at night so the bank stands above the dark scene it veils, NIGHT_LIFT
 * over the earlier night bank. The amount (the data) is the caller's and unchanged; lamps keep their HDR excess.
 */
export const SEA_SMOKE = "#A3A09B";
export const NIGHT_LIFT = 1.4;
const SMOKE = new THREE.Color(SEA_SMOKE);
const SMOKE_LUM = lum(SMOKE);

/** out = the stale bank's scene-linear colour for the hour's haze/horizon (linear) and night factor. */
export function seaSmoke(out: THREE.Color, haze: THREE.Color, horizon: THREE.Color, night: number): THREE.Color {
  const air = THREE.MathUtils.lerp(lum(haze), lum(horizon), 0.25 + 0.45 * night);
  const l = air * (1.05 + 1.3 * night) * (1 + (NIGHT_LIFT - 1) * night);
  return out.copy(SMOKE).multiplyScalar(l / SMOKE_LUM);
}

export class StaleFog {
  private readonly effect: StaleFogEffect;
  private pass: EffectPass | null;
  private readonly dir = new THREE.Vector3();
  amount = 0;

  constructor(private readonly composer: EffectComposer, private readonly camera: THREE.PerspectiveCamera,
    noise: THREE.Texture, time: THREE.IUniform<number>) {
    // Inserted at init, before the first composer.render: adding a depth pass to a running pmndrs
    // composer (it re-creates its buffers with a depth attachment) blacked the frame. Disabled until
    // the fleet data goes stale, so a healthy harbour only pays the composer's depth blit.
    this.effect = new StaleFogEffect(noise, time);
    this.pass = new EffectPass(camera, this.effect);
    this.pass.enabled = false;
    composer.addPass(this.pass, 1); // right after the RenderPass: scene-linear, before bloom/AgX
  }

  /** amount 0..1 (already faded by the caller); haze = the time-of-day haze colour (linear). */
  update(amount: number, haze: THREE.Color, horizon: THREE.Color, night: number): void {
    this.amount = amount;
    if (!this.pass) return;
    this.pass.enabled = amount > 0.001;
    if (!this.pass.enabled) return;
    const u = this.effect.uniforms;
    u.get("uAmount")!.value = amount;
    (u.get("uCamWorld")!.value as THREE.Matrix4).copy(this.camera.matrixWorld);
    u.get("uCameraDensity")!.value = Math.exp(-Math.max(this.camera.matrixWorld.elements[13], 0) / 16);
    (u.get("uInvProj")!.value as THREE.Matrix4).copy(this.camera.projectionMatrixInverse);
    // distance from the camera to the water along the view axis (the framed subject)
    const d = this.camera.getWorldDirection(this.dir);
    u.get("uFocus")!.value = d.y < -0.05 ? THREE.MathUtils.clamp(this.camera.position.y / -d.y, 80, 2000) : 600;
    // sea smoke: one hue at every hour, the hour's luminance (paler than the dark scene it veils at night)
    seaSmoke(u.get("uFogCol")!.value as THREE.Color, haze, horizon, night);
  }

  dispose(): void {
    if (this.pass) { this.composer.removePass(this.pass); this.pass.dispose(); }
    this.pass = null;
  }
}
