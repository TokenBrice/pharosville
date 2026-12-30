import { sceneParams } from "../readings/scene-params";
import { HALO_VERT, HALO_FRAG } from "./shaders/halo";
export { HALO_VERT, HALO_FRAG } from "./shaders/halo";
import { ShimmerEffect } from "./shaders/shimmer";
export { SHIMMER_FRAG, ShimmerEffect } from "./shaders/shimmer";
import { BeamEffect } from "./shaders/shaft";
export { BEAM_FRAG, BeamEffect } from "./shaders/shaft";
import * as THREE from "three";
import { ensureMotionService, MotionClock } from "../engine/motion";
import { EffectPass } from "postprocessing";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { QualitySettings } from "../engine/quality";
import { acquireFxTextures, type FxTextures } from "../ocean/textures";
import { getBeamUniforms, type BeamUniforms } from "./uniforms";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { bakeShadowSpokes, resetShadowSpokes, shadowSpokeUniforms, spokeTexture, type SpokeRing } from "./spokes";
import { SPOKE_FAN } from "./shaders/shaft";
import type { PsiComponentsReading } from "../model/types";
import type { PrismRays } from "./prism";

/**
 * BEAM: the Pharos's mirror-thrown firelight (D16). A depth-aware post effect (scene-linear, before bloom /
 * AgX) that integrates ONE warm shaft along each view ray, stopping at the scene depth, so the beam ends on
 * the hills, the town and the water instead of painting over them. It is born at the bronze mirror (as wide
 * as the mirror), is brightest there and thins over the sea; a broad faint sheath of scattered firelight
 * wraps a golden core, drifting sea-mist breaks it up, and it breathes with the fire's flicker. Faded near
 * the camera and when the shaft points along the view, with a soft optical-depth cap so it never blows out.
 * The fire itself (beam/fire.ts) carries the lantern glow; this system's sprite is the mirror's GLINT, a
 * sharp star when the mirror swings to face the viewer (by day: the sun glint on rhythm). The shared uniforms
 * make the sea glint where the beam sweeps.
 *
 * Reads the 'lighthouse' service ({ lanternPosition, sweepAngle(), period }) when present, else the
 * layout's pharos landmark + 30 m and a 12 s sweep. Service 'beam': setReach(0..1), setColor(0|1|2 | colour).
 * Reduced motion holds the beam and intensity still; the PSI period remains available in the readings.
 */
export interface BeamService {
  setReach(v: number): void;
  /** 0 steady (warm white), 1 caution (amber), 2 alarm (red), or an explicit colour. */
  setColor(step: 0 | 1 | 2 | THREE.ColorRepresentation): void;
  /** 0..1 caution lamp by day (readings: PSI TREMOR and worse): a steady lantern + a broader rhythm flash. */
  setDayPresence?(v: number): void;
  /** DA-09: PSI computed without early-warning data → a horn shutter narrows the beam (eased). */
  setQualified?(q: boolean): void;

  /** Compatibility for the lighthouse: analytical light has no arrival attenuation. */
  readonly introScale?: number;
  /** The beam's eased reach 0..1 as shown (× lit): audio's beam breath follows it. */
  reach?(): number;
  /**
   * P3-A the Prism of the Pharos: the live PSI components while the Pharos's record is open and its reading is current
   * and lit; null hides it (0 draws). The prism's chunk loads on the first non-null call.
   */
  setPrism?(components: PsiComponentsReading | null): void;
}

interface LighthouseLike {
  lanternPosition?: THREE.Vector3 | [number, number, number];
  /** Layout heading convention: the beam points along (sin h, 0, cos h). */
  sweepAngle?: () => number;
  readonly period?: number;
  readonly lit?: boolean;
  /** Continuous lantern level 0..1: the shaft, halo and sea swath fade with it (never snap at 0.5). */
  readonly litLevel?: number;
  /** The fire's flicker (≈0.75..1.2). */
  readonly flicker?: number;
}

export const LAMP_COLORS = ["#FFE0A8", "#FFB45A", "#FF6A4A"] as const;
/** Firelight, not an electric lamp: every lamp colour is warmed toward the flame (golden / amber / red stay apart). */
const FIRE_WARM = new THREE.Color(1.0, 0.86, 0.6);
const R0 = 2.3;            // beam radius at the mirror (m) = the bronze disc
const HALF = 0.05;         // cone half-angle (rad), ~2.9 deg
const TILT = 0.028;        // down-tilt (rad)
const MIRROR_BACK = 3.3;   // the mirror face sits this far behind the fire (m)
/** The beam's light on the world (05-P1): kept below the quay-lamp pools so it never reads as a searchlight. */
const BEAM_LIGHT_GAIN = 0.8;
/** The daylight heliograph coin (05-P2): × the sun colour; a dappled patch, not a spotlight. */
const HELIO_GAIN = 0.2;

/** Heat shimmer distance fade (m): full near the cupola, gone before Heart distance (~415–438 m) so daytime Heart skips the pass (PB-09). */
export const SHIMMER_RANGE_M = { full: 120, gone: 290 } as const;

/**
 * E07 / P0-04 the heat shimmer's strength: a close-range read, full inside 120 m of the lantern and gone by 290 m (the
 * lantern must be big enough on screen to bend), only while the fire burns and the lantern is on screen; never under
 * reduced motion (the distortion IS movement). `breath` is the fire's damped flicker.
 */
export function shimmerAmount(dCam: number, lit: boolean, onScreen: boolean, breath: number, reduced: boolean): number {
  if (!lit || !onScreen || reduced) return 0;
  return (1 - THREE.MathUtils.smoothstep(dCam, SHIMMER_RANGE_M.full, SHIMMER_RANGE_M.gone)) * (0.7 + 0.3 * breath);
}

/**
 * v3 bronze-mirror heliograph (woodblock press only): by day the Pharos's bronze mirror throws one crisp warm
 * golden-bronze glint each time it swings to face the viewer, in lockstep with the live PSI sweep. Data-driven: dark
 * whenever the lantern is unlit (PSI banked or unknown) and gone by night, when the shaft carries the rhythm. The
 * system also requires the readings to report `psi.lit === true`: the lantern's boot level eases down from lit, so an
 * untried or stale PSI must never flash on it.
 */
export const BEAM_HELIO_BRONZE = "#e9b763";
/** Heliograph pulse 0..1: `facing` is cos(sweep → viewer azimuth), `day` 1 − night share, `cloud` the DEWS cover. */
export function beamHeliographPulse(facing: number, day: number, lit: boolean, cloud: number): number {
  if (!lit || facing <= 0) return 0;
  const sun = THREE.MathUtils.smoothstep(day, 0.35, 0.9);
  // a lobe broad enough that a live sweep reads across the standard views, still a crisp once-per-revolution pulse
  return Math.pow(facing, 24) * sun * (0.4 + 0.6 * THREE.MathUtils.clamp(1 - 1.1 * cloud, 0, 1));
}
export const HELIO_VERT_WOODBLOCK = /* glsl */ `
uniform float uSize;
varying vec2 vQ;
void main() {
  vQ = position.xy;
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  mv.xyz += normalize(-mv.xyz) * 6.0;
  mv.xy += position.xy * uSize;
  gl_Position = projectionMatrix * mv;
}`;
// a hand-cut heliograph star: a crisp bronze-gold disc and four tapering blades (fwidth-antialiased, no gaussian bloom)
export const HELIO_FRAG_WOODBLOCK = /* glsl */ `
uniform vec3 uColor;
uniform float uPulse;
uniform float uWbExposure;
varying vec2 vQ;
void main() {
  float ax = abs(vQ.x), ay = abs(vQ.y), r = length(vQ);
  float disc = 0.16 - r;
  float blade = max(0.05 * (1.0 - ax / 0.95) - ay, 0.05 * (1.0 - ay / 0.95) - ax);
  float diag = 0.03 * (1.0 - r / 0.55) - abs(vQ.x - vQ.y) * 0.7071;
  diag = max(diag, 0.03 * (1.0 - r / 0.55) - abs(vQ.x + vQ.y) * 0.7071);
  float d = max(max(disc, blade), diag);
  float aa = fwidth(d) + 1e-4;
  float a = smoothstep(-aa, aa, d) * uPulse;
  if (a < 0.003) discard;
  vec3 col = mix(uColor, vec3(1.0, 0.95, 0.82), smoothstep(0.02, 0.12, disc));
  gl_FragColor = vec4(col / max(uWbExposure, 1e-3), a);
}`;

/** The shared effect pass (shimmer + shaft) runs only while either has something to draw. */
export const beamPassActive = (intensity: number, shimmer: number): boolean => intensity > 0.002 || shimmer > 0.001;

/**
 * Volumetric shaft ray-march steps per tier. D2=A (Master Plan §5 Medium iGPU guardrail): Medium 20 → 16 steps funds
 * the Phase 1 Medium additions; High and Low are unchanged.
 */
export const BEAM_STEPS: Readonly<Record<QualitySettings["tier"], number>> = { high: 28, medium: 16, low: 14 };
export const beamSteps = (tier: QualitySettings["tier"]): number => BEAM_STEPS[tier];

export class BeamSystem implements WorldSystem {
  readonly name = "beam";
  private effect!: BeamEffect;
  private shimmer!: ShimmerEffect;
  private readonly SH = {
    uShC: new THREE.Uniform(new THREE.Vector2(0.5, 0.5)),
    uShR: new THREE.Uniform(new THREE.Vector2(0.02, 0.03)),
    uShAmt: new THREE.Uniform(0),
    uShT: new THREE.Uniform(0),
    uShNoise: new THREE.Uniform(null as THREE.Texture | null),
  };
  private readonly ndc = new THREE.Vector3();
  private pass!: EffectPass;
  private halo!: THREE.Mesh;
  private haloMat!: THREE.ShaderMaterial;
  private fx!: FxTextures;
  private bu!: BeamUniforms;
  private reach = 0.85;
  private reachS = 0.85;
  private readonly color = new THREE.Color(LAMP_COLORS[0]);
  private readonly colorS = new THREE.Color(LAMP_COLORS[0]);
  private lantern = new THREE.Vector3();
  private readonly mirror = new THREE.Vector3();
  private lighthouse: LighthouseLike | undefined;
  private clock: MotionClock | null = null;
  private dayPresence = 0;
  private readonly tmp = new THREE.Vector3();
  private readonly fireTint = new THREE.Color();
  private readonly U = {
    uCamWorld: new THREE.Uniform(new THREE.Matrix4()),
    uInvProj: new THREE.Uniform(new THREE.Matrix4()),
    uBeamPos: new THREE.Uniform(new THREE.Vector3()),
    uColor: new THREE.Uniform(new THREE.Color()),
    uAx0: new THREE.Uniform(new THREE.Vector3(1, 0, 0)),
    uTime: new THREE.Uniform(0),
    uIntensity: new THREE.Uniform(0),
    uL: new THREE.Uniform(500),
    uWind: new THREE.Uniform(0.3),
    uNear: new THREE.Uniform(100),
    uSteps: new THREE.Uniform(28),
    uPrecip: new THREE.Uniform(0),
    uNoise: new THREE.Uniform(null as THREE.Texture | null),
    uSkyRef: new THREE.Uniform(new THREE.Color()),
    uSkyT: new THREE.Uniform(1e9),
    R0: new THREE.Uniform(R0),
    TANA: new THREE.Uniform(Math.tan(HALF)),
  };
  private offQuality: (() => void) | undefined;
  /** DA-09 horn shutter target / eased 0..1. */
  private qualified = 0;
  private shutterS = 0;
  private shown = 0;
  /** v3 bronze-mirror heliograph glint (null on v1/v2). */
  private helio: THREE.Mesh | null = null;
  private helioMat: THREE.ShaderMaterial | null = null;
  private woodblock = false;
  /** v3 Alexandrian Shadow Spokes: the fire's centre for the spill and the fan's gain (0 until the map is baked). */
  private readonly spokeU = { uLantern: new THREE.Uniform(new THREE.Vector3()), uFanK: new THREE.Uniform(0) };
  private spokeTex: THREE.DataTexture | null = null;
  private readonly spokeAt = new THREE.Vector3(Number.NaN, 0, 0);
  private spokeRings: SpokeRing[] = [];
  /** P3-A the Prism (lazy; null until first asked for) and the components it was last asked to show. */
  private prism: PrismRays | null = null;
  private prismWant: PsiComponentsReading | null = null;
  private prismLoading = false;
  private disposed = false;
  private scene: THREE.Scene | null = null;

  async init(ctx: EngineContext): Promise<void> {
    const fx = await acquireFxTextures(ctx);
    if (this.disposed || ctx.signal?.aborted) { fx.release(); return; }
    this.fx = fx;
    this.bu = getBeamUniforms(ctx);
    this.lighthouse = ctx.services.get("lighthouse");
    const layout = ctx.services.get("layout");
    const pharos = layout?.landmarks?.find((l) => l.id === "pharos");
    this.lantern.set(pharos?.position[0] ?? 0, (pharos?.position[1] ?? 0) + 30, pharos?.position[2] ?? 0);

    this.syncLantern();

    // Inserted at init (before the first composer.render) just ahead of the bloom/AgX pass, after the
    // stale-fog pass when present, so the shaft lights the fog it crosses.
    this.U.uNoise.value = this.fx.noise;
    const woodblock = ctx.services.get("layout")?.version === 3;
    this.woodblock = woodblock;
    // v3: the shaft's Law 4 rung, its one-horizon sky reference and the exposure read the shared woodblock globals
    const shaftUniforms = new Map(Object.entries(this.U)) as Map<string, THREE.Uniform>;
    if (woodblock) {
      for (const k of ["uWbExposure", "uWbLadderRef", "uWbHorizonHaze"] as const) shaftUniforms.set(k, woodblockGlobals[k] as THREE.Uniform);
      // the Alexandrian Shadow Spokes: the baked tholos map (module uniforms: the sea reads the same) and the fan
      shaftUniforms.set("uSpokes", shadowSpokeUniforms.uSpokes as THREE.Uniform);
      shaftUniforms.set("uSpokesOn", shadowSpokeUniforms.uSpokesOn as THREE.Uniform);
      shaftUniforms.set("uLantern", this.spokeU.uLantern);
      shaftUniforms.set("uFanK", this.spokeU.uFanK);
      // the major islands' land (the Pharos crag excluded) casts the spill's lee on the water
      this.spokeRings = (layout?.islands ?? []).filter((i) => i.id !== "pharos-crag").flatMap((i) => i.land.map((p) => p.outer as SpokeRing));
      this.bakeSpokes();
    }
    this.effect = new BeamEffect(shaftUniforms, woodblock);
    this.SH.uShNoise.value = this.fx.noise;
    this.shimmer = new ShimmerEffect(new Map(Object.entries(this.SH)) as Map<string, THREE.Uniform>);
    this.pass = new EffectPass(ctx.camera, this.shimmer, this.effect);
    this.pass.enabled = false;
    const post = ctx.services.get("post");
    if (post?.insertBeforeMain) post.insertBeforeMain(this.pass);
    else ctx.composer.addPass(this.pass, Math.max(1, ctx.composer.passes.length - 2));

    this.haloMat = new THREE.ShaderMaterial({
      vertexShader: HALO_VERT, fragmentShader: HALO_FRAG,
      uniforms: { uColor: { value: new THREE.Color() }, uSize: { value: 30 }, uCore: { value: 1 }, uGlow: { value: 1 }, uStreak: { value: 0 } },
      transparent: true, depthWrite: false, fog: false,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.halo = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.haloMat);
    this.halo.frustumCulled = false;
    this.halo.renderOrder = 21;
    this.halo.name = "beam-halo";
    ctx.scene.add(this.halo);
    if (woodblock) {
      this.helioMat = new THREE.ShaderMaterial({
        vertexShader: HELIO_VERT_WOODBLOCK, fragmentShader: HELIO_FRAG_WOODBLOCK,
        uniforms: { uColor: { value: new THREE.Color(BEAM_HELIO_BRONZE) }, uSize: { value: 10 }, uPulse: { value: 0 }, uWbExposure: woodblockGlobals.uWbExposure },
        transparent: true, depthWrite: false, fog: false,
        blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      });
      this.helioMat.name = "hb_beam_heliograph_wb";
      this.helio = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.helioMat);
      this.helio.frustumCulled = false;
      this.helio.renderOrder = 22;
      this.helio.name = "beam-heliograph";
      this.helio.visible = false;
      ctx.scene.add(this.helio);
    }

    const svc: BeamService = {
      setReach: (v) => { this.reach = THREE.MathUtils.clamp(v, 0, 1); },
      setColor: (c) => { this.color.set(typeof c === "number" && c >= 0 && c <= 2 && Number.isInteger(c) ? LAMP_COLORS[c] : (c as THREE.ColorRepresentation)).multiply(FIRE_WARM); },
      setDayPresence: (v) => { this.dayPresence = THREE.MathUtils.clamp(v, 0, 1); },
      setQualified: (q) => { this.qualified = q ? 1 : 0; },
      introScale: 1,
      reach: () => this.shown,
      setPrism: (c) => this.setPrism(c),
    };
    this.scene = ctx.scene;
    ctx.services.set("beam", svc);
    const p = sceneParams(location.search);
    if (p.has("reach")) svc.setReach(Number(p.get("reach")));
    if (p.has("lamp")) svc.setColor(Number(p.get("lamp")) as 0 | 1 | 2);
    else svc.setColor(0);
    const applyQuality = (q: QualitySettings) => {
      this.U.uSteps.value = beamSteps(q.tier);
    };
    const quality = ctx.services.get("quality");
    if (quality) {
      applyQuality(quality.settings);
      this.offQuality = quality.onChange((settings) => applyQuality(settings));
    }
    this.reachS = this.reach; this.colorS.copy(this.color);
  }

  private setPrism(c: PsiComponentsReading | null): void {
    this.prismWant = c;
    if (this.prism) { this.prism.set(c); return; }
    if (!c || this.prismLoading) return;
    this.prismLoading = true;
    void import("./prism").then(({ PrismRays }) => {
      this.prismLoading = false;
      if (this.disposed || !this.scene) return;
      this.prism = new PrismRays(woodblockGlobals.uWbExposure as THREE.IUniform<number>);
      this.prism.set(this.prismWant);
      this.scene.add(this.prism.mesh);
    }, () => { this.prismLoading = false; });
  }

  /**
   * Bake (or re-bake once the lighthouse's own lantern anchor lands, > 0.5 m away) the Alexandrian Shadow Spokes map
   * for the current lantern: deterministic, ~4 KB, no runtime shadow pass.
   */
  private bakeSpokes(): void {
    if (!this.woodblock || (this.spokeTex && this.spokeAt.distanceTo(this.lantern) <= 0.5)) return;
    this.spokeAt.copy(this.lantern);
    const tex = spokeTexture(bakeShadowSpokes(this.lantern, this.spokeRings));
    this.spokeTex?.dispose();
    this.spokeTex = tex;
    shadowSpokeUniforms.uSpokes.value = tex;
    shadowSpokeUniforms.uSpokesOn.value = 1;
    this.spokeU.uFanK.value = SPOKE_FAN.gain;
  }

  private syncLantern(): void {
    const lp = this.lighthouse?.lanternPosition;
    if (Array.isArray(lp)) this.lantern.set(lp[0], lp[1], lp[2]);
    else if (lp) this.lantern.copy(lp);
  }

  update(frame: FrameState, ctx: EngineContext): void {
    const dt = frame.delta;
    const motion = ensureMotionService(ctx);
    this.clock ??= new MotionClock(motion);
    const time = this.clock.step(dt), reduced = motion.reduced;
    this.lighthouse ??= ctx.services.get("lighthouse");
    this.syncLantern();
    if (this.woodblock) { this.bakeSpokes(); this.spokeU.uLantern.value.copy(this.lantern); }
    // internal convention: the beam points along (cos a, 0, sin a)
    const angle = this.lighthouse?.sweepAngle ? Math.PI / 2 - this.lighthouse.sweepAngle() : (time * 2 * Math.PI) / 12;
    const litLevel = THREE.MathUtils.clamp(
      this.lighthouse?.litLevel ?? (this.lighthouse?.lit === false ? 0 : 1), 0, 1,
    );
    const lit = litLevel > 0.002;
    const flicker = reduced ? 1 : this.lighthouse?.flicker ?? 1;
    this.reachS += (this.reach - this.reachS) * (1 - Math.exp(-dt));
    this.colorS.lerp(this.color, 1 - Math.exp(-dt * 1.5));
    // the firelight breathes (damped: the mirror gathers the whole fire)
    const breath = 0.7 + 0.3 * flicker;

    const L = 240 + 420 * this.reachS;
    const night = ctx.uniforms.uNight.value;
    const nightK = THREE.MathUtils.smoothstep(night, 0.2, 0.9);
    // DA-09 horn shutter: eases in over a few seconds; narrows the cone and dims it a touch (still sweeps)
    this.shutterS += (this.qualified - this.shutterS) * (1 - Math.exp(-dt / 2.5));
    const narrow = 1 - 0.45 * this.shutterS;
    this.shown = this.reachS * litLevel;
    const vis = nightK * (0.35 + 0.65 * this.reachS) * litLevel * breath * (1 - 0.15 * this.shutterS);

    // glint: the mirror swinging to face the camera's azimuth (once per revolution: one mirror, one beam)
    const cam = ctx.camera.position;
    const toCam = this.tmp.set(cam.x - this.lantern.x, 0, cam.z - this.lantern.z).normalize();
    const c0 = Math.cos(angle) * toCam.x + Math.sin(angle) * toCam.z;
    const day = 1 - nightK;
    // caution by day (readings): the glint widens so the rhythm reads at a glance
    const dayAlert = this.dayPresence * day * litLevel;
    // the day glint is a little wider than the night flash so the once-per-revolution rhythm is caught
    const flash = Math.pow(Math.max(0, c0), 60 - 28 * day - 18 * dayAlert) * litLevel;

    // fog thickens the shaft (more to scatter from)
    const fog = ctx.services.get("readings")?.fog ?? 0;
    const U = this.U;
    const ct = Math.cos(TILT), st = Math.sin(TILT);
    U.uAx0.value.set(Math.cos(angle) * ct, -st, Math.sin(angle) * ct);
    // the shaft is born at the mirror face, behind the fire
    this.mirror.copy(this.lantern).addScaledVector(U.uAx0.value, -MIRROR_BACK);
    U.uBeamPos.value.copy(this.mirror);
    // firelight: the shaft warms toward orange as the fire gutters, whitens a touch as it leaps
    U.uColor.value.copy(this.colorS).multiply(this.fireTint.setRGB(1, 0.94 + 0.06 * flicker, 0.84 + 0.16 * flicker));
    U.uIntensity.value = vis * 1.05 * (1 + 0.8 * fog);
    U.uL.value = L;
    U.R0.value = R0 * narrow;
    U.TANA.value = Math.tan(HALF * narrow);
    U.uTime.value = time;
    U.uSkyRef.value.copy(ctx.uniforms.uHorizon.value);
    const skyH = ctx.services.get("sky")?.horizonDistance?.();
    U.uSkyT.value = skyH && skyH > 0 ? skyH * 0.9 : 1e9;
    // the shaft fades out before it reaches the camera (never a smear across the foreground)
    U.uNear.value = THREE.MathUtils.clamp(this.lantern.distanceTo(cam) * 0.55, 40, 320);
    const sky = ctx.services.get("sky");
    U.uWind.value = sky?.shared?.uWeatherSea.value.y ?? 0.3;
    U.uPrecip.value = ctx.uniforms.uPrecip.value.x + ctx.uniforms.uPrecip.value.y;
    U.uCamWorld.value.copy(ctx.camera.matrixWorld);
    U.uInvProj.value.copy(ctx.camera.projectionMatrixInverse);
    // heat shimmer: a close-range read (skipped past SHIMMER_RANGE_M.gone so daytime Heart disables the pass)
    const dCam = this.lantern.distanceTo(cam);
    this.SH.uShAmt.value = 0;
    if (dCam < SHIMMER_RANGE_M.gone && lit && !reduced && this.ndc.copy(this.lantern).applyMatrix4(ctx.camera.matrixWorldInverse).z < 0) {
      const lp2 = this.ndc.applyMatrix4(ctx.camera.projectionMatrix);
      const pxPerM = 1 / (2 * dCam * Math.tan(THREE.MathUtils.degToRad(ctx.camera.fov) / 2));
      const rx = 5.5 * pxPerM / ctx.camera.aspect;
      if (Number.isFinite(lp2.x) && Number.isFinite(lp2.y) && Number.isFinite(lp2.z) && Number.isFinite(pxPerM) && Number.isFinite(rx)) {
        this.SH.uShC.value.set(lp2.x * 0.5 + 0.5, lp2.y * 0.5 + 0.5 + 6 * pxPerM);
        this.SH.uShR.value.set(rx, 5.5 * pxPerM);
        const onScreen = lp2.z < 1 && Math.abs(lp2.x) < 1.3 && lp2.y > -1.3 && lp2.y < 1.6;
        this.SH.uShAmt.value = shimmerAmount(dCam, lit, onScreen, breath, reduced) * litLevel;
      }
    }
    this.SH.uShT.value = time;
    this.pass.enabled = beamPassActive(U.uIntensity.value, this.SH.uShAmt.value);

    // the mirror's glint: a sharp warm star when it faces the viewer (by day the sun glint, on rhythm); between
    // flashes only a faint ember of it remains, so the lantern reads as fire, not a lamp bulb
    const dist = this.lantern.distanceTo(cam);
    this.halo.position.copy(this.lantern);
    const hu = this.haloMat.uniforms;
    // v3: the woodblock heliograph takes the day glint, so the soft halo star keeps only its night flash
    const haloFlash = this.woodblock ? flash * nightK : flash;
    hu.uColor.value.copy(this.colorS);
    hu.uSize.value = dist * (0.04 + 0.05 * haloFlash);
    const near = THREE.MathUtils.smoothstep(dist, 60, 220);       // close-up: let the colonnade read
    hu.uCore.value = (0.1 * nightK * litLevel + (3.0 + 5 * day) * haloFlash + 3.0 * dayAlert) * (0.35 + 0.65 * near) * breath;
    hu.uGlow.value = (0.12 * nightK * litLevel + (1.4 + 1.5 * day) * haloFlash + 7.0 * dayAlert) * (0.3 + 0.7 * near);
    hu.uStreak.value = ((1.1 + 0.6 * day) * haloFlash) * (0.5 + 0.5 * near);
    this.halo.visible = lit;

    // shared with the sea (one beam: no back foot)
    this.bu.uBeamPos.value.copy(this.lantern);
    this.bu.uBeamAngle.value = angle;
    this.bu.uBeamCol.value.copy(this.colorS).multiplyScalar((0.1 + 0.15 * dayAlert + 0.9 * nightK) * (0.4 + 0.6 * this.reachS) * 1.3 * litLevel * breath);
    this.bu.uBeamShape.value.set(L, HALF * narrow, TILT, flash * (1.5 + 2.5 * day));
    this.bu.uBeamFall.value.set(L * 0.22, R0 * narrow, Math.tan(HALF * narrow), this.reachS);
    // 05-P1: the shaft's scattered light on what it passes over (night only; kit, fleet, sprites, plume)
    const litK = litLevel * breath * (1 - 0.15 * this.shutterS);
    this.bu.uBeamLight.value.copy(this.colorS).multiplyScalar(BEAM_LIGHT_GAIN * nightK * (0.4 + 0.6 * this.reachS) * litK);
    // 05-P2: by day the mirror throws the sun, dimmed by the DEWS cloud (no sun, no heliograph)
    const cloud = sky?.shared?.uWeatherSea.value.x ?? 0.3;
    const psiLit = ctx.services.get("readings")?.psi?.lit === true;
    const v3PsiOk = !this.helio || psiLit;
    if (this.helio && this.helioMat) {
      // the bronze mirror's day heliograph: once per PSI sweep, as it swings to face the viewer
      const pulse = beamHeliographPulse(c0, day, lit && psiLit, cloud) * breath * litLevel;
      this.helio.position.copy(this.lantern);
      this.helioMat.uniforms.uSize.value = dist * (0.03 + 0.05 * pulse);
      this.helioMat.uniforms.uPulse.value = pulse;
      this.helio.visible = pulse > 0.004;
    }
    // P3-A the Prism: only with a current, lit PSI (the readings say so); the store already gates on the open record
    this.prism?.update({ lantern: this.lantern, camera: cam, nightK, litLevel: psiLit ? litLevel : 0, reduced, time });
    const sunLitK = (v3PsiOk ? 1 : 0) * litK;
    const sunK = HELIO_GAIN * day * (0.5 + 0.5 * this.reachS) * sunLitK * THREE.MathUtils.clamp(1 - 1.1 * cloud, 0, 1);
    const sc = ctx.uniforms.uSunColor.value;
    this.bu.uBeamSun.value.set(sc.r * sunK, sc.g * 0.88 * sunK, sc.b * 0.66 * sunK, L * 0.35);
  }

  dispose(ctx: EngineContext): void {
    if (this.disposed) return;
    this.disposed = true;
    this.prism?.dispose();
    this.prism = this.prismWant = this.scene = null;
    this.offQuality?.();
    if (this.pass) { ctx.composer.removePass(this.pass); this.pass.dispose(); }
    if (this.halo) { ctx.scene.remove(this.halo); this.halo.geometry.dispose(); }
    this.haloMat?.dispose();
    if (this.helio) {
      ctx.scene.remove(this.helio);
      this.helio.geometry.dispose();
      this.helio = null;
    }
    this.helioMat?.dispose();
    this.helioMat = null;
    if (this.spokeTex) {
      resetShadowSpokes();
      this.spokeTex.dispose();
      this.spokeTex = null;
    }
    this.fx?.release();
    ctx.services.delete("beam");
  }
}
