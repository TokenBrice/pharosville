import { sceneParams } from "../readings/scene-params";
import { SkyCameraFrame } from "./camera-frame";
import { MAX_BANKS } from "./sky-glsl";
import { BACKDROP_VERT, BACKDROP_FRAG } from "./backdrop-glsl";
export { BACKDROP_VERT, BACKDROP_FRAG } from "./backdrop-glsl";
import * as THREE from "three";
import { styleCDirection } from "../engine/time-of-day";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import { extraEnabled } from "../engine/extras";
import { antiSolarTh, isDusk, sunElevationDeg, twilightSunAzimuth, twilightWindow } from "./twilight";
import { acquireFxTextures, type FxTextures } from "../ocean/textures";
import { bakeCloudAtlas, CLOUD_CELLS } from "./clouds";
import { cloudShadowUniforms } from "./cloud-shadow";
import { updateSkyIblTint } from "../world/shaders/lighting";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { updateAerialSun } from "../world/aerial";
import { applySkyPalette, createSkyPaletteUniforms } from "./palette";
import { bankReveal, seasonBankShape, seasonHighCloud } from "./season-sky";
import { ensureMotionService, MotionClock } from "../ui/services";
import {
  dayOfYear, METEOR_SHOWERS, meteorIntervalSec, meteorShowerOn, moonAge, moonIllumination, NOMINAL_LATITUDE, parseMoonOverride, SYNODIC_DAYS,
  type MeteorShower,
} from "../season/calendar";
import { meteorIntervalGain, milkyWayFootTh, milkyWayTiltDeg, spawnMeteor } from "./night-sky";
import type { WoodblockSkyDome, WoodblockSkyState } from "./woodblock-sky";
import type { LinearMood } from "../world/woodblock-materials";
import type { HarbourLayout } from "../layout/types";

/**
 * D3-04 one horizon (v3): writes the dome's horizon pigment (WoodblockSkyDome.horizonHaze, the mood blend and storm
 * grade of its last update, at this camera pitch) into woodblockGlobals.uWbHorizonHaze — every woodblock surface's
 * aerial haze — and the same colour ÷ uWbExposure into the scene-linear world haze (`worldHaze`, uHaze), which the v3
 * sea's storm mist, the kit's aerial tint and the flags read before the composite multiplies by that exposure. Stone,
 * sea and sky therefore print one horizon colour, day and night, calm and DANGER.
 */
export function publishHorizonHaze(dome: Pick<WoodblockSkyDome, "horizonHaze">, pitchRad: number, worldHaze: THREE.Color): THREE.Color {
  const haze = dome.horizonHaze(woodblockGlobals.uWbHorizonHaze.value, pitchRad);
  return worldHaze.copy(haze).multiplyScalar(1 / Math.max(woodblockGlobals.uWbExposure.value, 1e-3));
}

/**
 * SKY (v1/v2): a camera-attached painted backdrop (a flat card facing the camera, so the pretend horizon is a
 * straight line, not a fishbowl arc), placed beyond the island so the top of the overview frame shows a
 * horizon band: paper washes, sun/moon, stars, cloud strokes and three ridges in parallax.
 * Cloud banks close over the same landscape as cover rises.
 *
 * Weather: cloud cover (DEWS) also drives a storm grade: a slate cloud deck with rain veils, a greyer
 * horizon, a dimmer and duller key light, a desaturated grade, and drifting cloud shadows on land and sea.
 *
 * Service 'sky': setCloudCover(0..1), setWind(0..1) (the weather director drives both from DEWS) and the
 * shared uniforms the ocean uses (pretend-horizon distance, virtual glint light).
 * From the 'weather' service it also paints rain curtains / snow veils hanging from the deck, the lightning
 * flash inside the clouds (and a brief cold flash on the world light), and Danger's darkened light (gloom).
 *
 * v3 woodblock archipelago: the legacy card is never attached to the scene (nor its storm-veil / star-band overlays);
 * the seamless 360° WoodblockSkyDome paints sun, moon, stars, clouds, ranges, storm and the strike's cloud-sheet flash
 * natively (the one bolt is the weather's mesh), and its horizon pigment is the one haze of the surfaces and sea. The card's
 * horizon geometry still runs (horizonDistance(), the sea's pretend horizon); its cosmetic uniforms are skipped.
 */
export interface SkyShared {
  /** forward azimuth (rad, 0 = north/-z, +pi/2 = east/+x) */
  uFwdAz: THREE.IUniform<number>;
  /** horizontal distance camera -> backdrop (m) */
  uHorizonDist: THREE.IUniform<number>;
  /** depression of the pretend horizon below horizontal, seen from the camera (rad) */
  uHorizonDepr: THREE.IUniform<number>;
  /** virtual light whose sea reflection lands under the painted sun/moon disc */
  uGlintDir: THREE.IUniform<THREE.Vector3>;
  uGlintCol: THREE.IUniform<THREE.Color>;
  /** x cloud cover, y wind, z wind dir x, w wind dir z */
  uWeatherSea: THREE.IUniform<THREE.Vector4>;
  /** Painted sun disc projected onto screen UV: (uvX, uvY, discVis, sunY) for dawn/dusk God Rays. */
  uSunScreen: THREE.IUniform<THREE.Vector4>;
}

export interface SkyService {
  /** immediate: jump there (first reading, dev overrides) instead of easing. */
  setCloudCover(v: number, immediate?: boolean): void;
  setWind(v: number, immediate?: boolean): void;
  /** W01: a weather front crossing (cover it replaces → cover it brings, rain it brings, sweep 0..1), or null. */
  setFront(f: SkyFront | null): void;
  readonly shared: SkyShared;
  /** Horizontal distance (m) from the camera to the painted horizon; content beyond it is hidden. */
  horizonDistance(): number;
}

export interface SkyFront { coverFrom: number; coverTo: number; rainTo: number; progress: number }

/** Storm grade of a cloud cover (the deck, slate tint and dimming: DEWS ALERT and above). */
const stormOf = (cover: number) => THREE.MathUtils.smoothstep(cover, 0.38, 0.75);

const D2R = Math.PI / 180;
/** v3 has no backdrop card; SkyCameraFrame.update only writes `mesh.visible`, so a sink keeps its horizon geometry live. */
const NO_SKY_CARD = { visible: false } as unknown as THREE.Mesh;

/**
 * v3: the crescent floats over the starry Red Passage east of the Pharos lantern, never kissing its gallery: the
 * painted moon's station keeps at least this many degrees east of the lantern's azimuth in the frame (the Passage
 * moves it 18° east; a view whose station already clears the lantern, like the Waterline, keeps it), and the dome's
 * moon takes the same eastward offset.
 */
export const WOODBLOCK_MOON_EAST_DEG = 18;
/** v3 dome: the hero moon (2.2×, ~2.5° across) clears the lantern by the offset plus its own disc and aureole. */
export const DOME_MOON_CLEAR_DEG = WOODBLOCK_MOON_EAST_DEG + 4;
/** v3 dome: the moon's slow hourly swing (deg) about its station, so the night still turns. */
export const DOME_MOON_SWING_DEG = 3;

/**
 * v3 dome: the hero moon's world azimuth station (rad: 0 = north/-z, +π/2 = east/+x), DOME_MOON_CLEAR_DEG east of
 * the Pharos lantern as the Waterline masthead sees it (the one frame that looks up into the moon's sky), so the
 * moon floats clear of the lantern and its beam instead of crossing behind it. null without a Waterline preset.
 */
export function domeMoonStationAz(layout: HarbourLayout | undefined): number | null {
  const wl = layout?.camera?.presets?.waterline;
  const pharos = layout?.landmarks?.find((l) => l.id === "pharos")?.position;
  if (!wl || !pharos) return null;
  const p = wl.pitchDeg * D2R, y = wl.yawDeg * D2R;
  const cx = wl.target[0] + Math.sin(y) * Math.cos(p) * wl.distance;
  const cz = wl.target[2] + Math.cos(y) * Math.cos(p) * wl.distance;
  return Math.atan2(pharos[0] - cx, -(pharos[2] - cz)) + DOME_MOON_CLEAR_DEG * D2R;
}

/**
 * v3 dome: the painted solar path. The physical key light (W.uSunDir) stays true for shadows and the light clock; the
 * painted sun disc, its sea glint / liquid-gold ribbons and the god-ray anchor all share this one art-directed world
 * direction instead, so the low sun sets where the eye looks: in the open saddle beyond the twin peak's east flank
 * (north-north-east of the Pharos as the Passage frames it, well inside its ±28° field), sliding east → west across the
 * day (dawn at `dawnAzDeg`, dusk at `duskAzDeg`, world azimuth east of north) and descending through `lowEl`..`highEl`
 * rad: strictly above the horizon and the far ranges, and below the Passage's ~3.5° sky ceiling at golden dusk.
 * Like domeMoonStationAz it is a world-fixed station (it turns truthfully under the 360° orbit).
 */
export const DOME_SUN_PATH = { dawnAzDeg: 16, duskAzDeg: 12, lowEl: 0.027, highEl: 0.28, rise: 6, set: 19.85 } as const;

/** The painted sun's world direction at a light (keyframe) hour, given the physical sun's height (sunDir.y). */
export function domeSunPaintedDir(hour: number, sunY: number, out = new THREE.Vector3()): THREE.Vector3 {
  const P = DOME_SUN_PATH;
  const f = THREE.MathUtils.smoothstep(hour, P.rise, P.set);
  const az = THREE.MathUtils.lerp(P.dawnAzDeg, P.duskAzDeg, f) * D2R;
  const el = THREE.MathUtils.lerp(P.lowEl, P.highEl, THREE.MathUtils.smoothstep(sunY, 0.16, 0.38));
  return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
}

/** Narrow (kakemono) frames: the moon stays this far (deg) inside the card's edge, yet never nearer the lantern than half the offset. */
const MOON_EDGE_DEG = 2.6;

/**
 * The painted moon's station (deg from the forward azimuth, + = east/right) clear of the Pharos lantern's (v3).
 * A station already WOODBLOCK_MOON_EAST_DEG clear (or a lantern outside the frame) is kept; otherwise the moon moves
 * that far east of the lantern, or — on a frame too narrow for it — to the card's east edge if that still clears
 * half the offset, else as far west of the lantern.
 */
export function moonStationClearOfLantern(moonDeg: number, lanternDeg: number, halfWidthDeg: number): number {
  const clear = WOODBLOCK_MOON_EAST_DEG;
  if (Math.abs(moonDeg - lanternDeg) >= clear || Math.abs(lanternDeg) > halfWidthDeg) return moonDeg;
  const edge = halfWidthDeg - MOON_EDGE_DEG;
  if (lanternDeg + clear <= edge) return lanternDeg + clear;
  if (lanternDeg + clear / 2 <= edge) return edge;
  return Math.max(-edge, Math.min(moonDeg, lanternDeg - clear / 2));
}

interface Bank { th: number; e: number; h: number; w: number; h0: number; w0: number; cell: number; mirror: number; slot: number; drift: number; dist: number; haze: number }

/** Space occupied by the chart strip, as a fraction of the sky camera's vertical field. */
export function chartClearance(width: number, height: number): number {
  const bar = THREE.MathUtils.lerp(80, 56, THREE.MathUtils.smoothstep(width, 625, 720));
  return bar / Math.max(1, height) * (1 - THREE.MathUtils.smoothstep(width, 900, 1200));
}

export class SkySystem implements WorldSystem {
  readonly name = "sky";
  private mesh: THREE.Mesh | undefined;
  private material: THREE.ShaderMaterial | undefined;
  private atlas: THREE.WebGLRenderTarget | undefined;
  private fx: FxTextures | undefined;
  private cover = 0.38;
  private coverS = 0.38;
  private wind = 0.3;
  private windS = 0.3;
  private cirrusDrift = 0;
  /** Cloud drift eases to a stop under reduced motion. */
  private clock: MotionClock | null = null;
  private readonly decorativeTime = new THREE.Uniform(0);
  private banks: Bank[] = [];
  private readonly camera = new SkyCameraFrame();
  private chartInset = 0;

  resize(width: number, height: number): void {
    this.chartInset = chartClearance(width, height);
  }

  readonly shared: SkyShared = {
    uFwdAz: { value: 0 },
    uHorizonDist: { value: 1500 },
    uHorizonDepr: { value: 0.47 },
    uGlintDir: { value: new THREE.Vector3(0, 0.5, -1).normalize() },
    uGlintCol: { value: new THREE.Color(0, 0, 0) },
    uWeatherSea: { value: new THREE.Vector4(0.38, 0.3, 0.8, -0.6) },
    uSunScreen: { value: new THREE.Vector4(0.5, 0.8, 0, 0.5) },
  };
  private readonly u = {
    ...createSkyPaletteUniforms(),
    uSunDisc: { value: new THREE.Vector4() },
    uMoonDisc: { value: new THREE.Vector4() },
    uMoonPhase: { value: new THREE.Vector4(Math.PI, 1, 1, 0) },
    uNightSky: { value: new THREE.Vector4() },
    uMeteor: { value: new THREE.Vector4() },
    uMeteorB: { value: new THREE.Vector4() },
    /** E23 (M+): tilted 0/1, sin(lean), foot th (deg), cos(lean) */
    uMilkyWay: { value: new THREE.Vector4() },
    uLight: { value: new THREE.Vector4() },
    uBanks: { value: Array.from({ length: MAX_BANKS }, () => new THREE.Vector4()) },
    uBankB: { value: Array.from({ length: MAX_BANKS }, () => new THREE.Vector4()) },
    uCloudAtlas: { value: null as THREE.Texture | null },
    uSkyNoise: { value: null as THREE.Texture | null },
    uParallax: { value: new THREE.Vector4() },
    uWeather: { value: new THREE.Vector3() },
    uStorm: { value: 0 },
    /** E24 (all tiers): the deck structure after the grey grading (0/1), its gain (clamped to ±25 % in the shader) */
    uDeckK: { value: new THREE.Vector4(extraEnabled("storm") ? 1 : 0, 1.6, 0, 0) },
    /** rain, snow (0..1), lightning flash (0..1), flash azimuth (deg, band space) */
    uPrecipSky: { value: new THREE.Vector4() },
    /** flash elevation (deg), wind slant of the curtains, -, - */
    uPrecipSkyB: { value: new THREE.Vector4() },
    uFrontA: { value: new THREE.Vector4() },
    uClearZen: { value: new THREE.Color() },
    uSquall: { value: new THREE.Vector4() },
    uSeasonSky: { value: new THREE.Vector4(1, 0, 0, 0) },
    /** E22 (M+): wedge 0..1, anti-solar th (deg), Earth's-shadow top (deg), dawn rays 0..1 */
    uTwilight: { value: new THREE.Vector4() },
    uClearHor: { value: new THREE.Color() },
    uFrontB: { value: new THREE.Vector4() },
  };
  private front: SkyFront | null = null;
  /** +1: the front travels toward +th (it comes from the left of the view); fixed when it starts */
  private frontSide = 1;
  private readonly bd = {
    uCam: { value: new THREE.Vector3() }, uFwdAzV: { value: 0 }, uR: { value: 1500 }, uSpan: { value: 0.5 },
    uYBot: { value: -3 }, uYTop: { value: 100 }, uPxDeg: { value: 0.025 },
  };
  private readonly moonDir = new THREE.Vector3();
  /** v3: the painted sun's world direction (domeSunPaintedDir), shared by the dome disc, the glint and the god rays */
  private readonly paintedSun = new THREE.Vector3();
  private readonly strikeDir = new THREE.Vector3();
  private readonly twilightDir = new THREE.Vector3();
  private readonly sunProj = new THREE.Vector3();
  private readonly lanternDir = new THREE.Vector3();
  private readonly tmpC = new THREE.Color();
  private shadowDrift = (Date.now() / 1000) % 5000;
  /** W04: tonight's moon (age days, illuminated fraction); recomputed once a minute */
  private moonOverride: number | null = null;
  private moonAt = -1e9;
  private moonIllum = 1;
  /** W06: tonight's shower (real date, ?meteors=<name> in dev), the next streak's countdown and the live one */
  private shower: { shower: MeteorShower; strength: number } | null = null;
  private meteorForced = false;
  private meteorIn = 20;
  private meteorAge = -1;
  private meteorDur = 0.55;
  /** W10: the season weights the bank shapes were last made for */
  private seasonKey = "";
  /** v3 archipelago: the world-azimuth woodblock dome replaces the camera-attached card (null on v1/v2). */
  private dome: WoodblockSkyDome | null = null;
  private domeMood: LinearMood | null = null;
  private moodOf: typeof import("../world/woodblock-materials") | null = null;
  private domeState: WoodblockSkyState | null = null;
  /** v3: tonight's bokashi star band strength (0..1) and the dome clouds' accumulated world-azimuth drift (rad). */
  private bandK = 0;
  private domeCloudDrift = 0;
  /** v3: the dome moon's world azimuth station (rad), east of the lantern (domeMoonStationAz) */
  private moonStationAz: number | null = null;
  /** v3: the Pharos lantern's ground point (x, z), which the painted moon keeps clear of. */
  private lantern: THREE.Vector2 | null = null;

  async init(ctx: EngineContext): Promise<void> {
    this.camera.syncLayout(ctx.services.get("layout"));
    const fx = await acquireFxTextures(ctx);
    this.fx = fx;
    const woodblock = ctx.services.get("layout")?.version === 3;
    if (!woodblock) {
      try {
        const atlas = await bakeCloudAtlas(ctx);
        this.atlas = atlas;
        this.u.uCloudAtlas.value = atlas.texture;
      } catch (error) {
        fx.release();
        this.fx = undefined;
        throw error;
      }
    }
    this.u.uSkyNoise.value = fx.noise;
    const W = ctx.uniforms;
    if (woodblock) {
      // v3: the legacy card and cloud-atlas bake are dead (the dome is the only sky); the noise texture stays live.
      await this.initWoodblockDome(ctx);
    } else {
      const world = { uTime: this.decorativeTime, uNight: W.uNight, uZenith: W.uZenith, uHorizon: W.uHorizon, uHaze: W.uHaze, uSunColor: W.uSunColor,
        uFwdAz: this.shared.uFwdAz, uHorizonDepr: this.shared.uHorizonDepr };
      // backdrop card: unit grid, vertex shader wraps it round the camera
      const g = new THREE.PlaneGeometry(1, 1, 96, 1);
      g.translate(0.5, 0.5, 0);
      this.material = new THREE.ShaderMaterial({
        vertexShader: BACKDROP_VERT, fragmentShader: BACKDROP_FRAG,
        uniforms: { ...world, ...this.u, ...this.bd }, side: THREE.DoubleSide, depthWrite: true, fog: false,
      });
      this.mesh = new THREE.Mesh(g, this.material);
      this.mesh.frustumCulled = false;
      this.mesh.renderOrder = 50;             // after ordinary opaque geometry: early-z rejects hidden sky
      this.mesh.name = "sky-backdrop";
      ctx.scene.add(this.mesh);
    }

    this.seedBanks();
    const svc: SkyService = {
      setCloudCover: (v, now) => { this.cover = THREE.MathUtils.clamp(v, 0, 1); if (now) this.coverS = this.cover; },
      setWind: (v, now) => { this.wind = THREE.MathUtils.clamp(v, 0, 1); if (now) this.windS = this.wind; },
      setFront: (f) => { if (f && !this.front) this.frontSide = 0; this.front = f; },
      shared: this.shared,
      horizonDistance: () => this.dome ? Math.max(this.camera.geometry.R, 3600) : this.camera.geometry.R,
    };
    ctx.services.set("sky", svc);
    const q = sceneParams(location.search);
    if (q.has("cloud")) svc.setCloudCover(Number(q.get("cloud")));
    if (q.has("wind")) svc.setWind(Number(q.get("wind")));
    this.coverS = this.cover; this.windS = this.wind;
    this.moonOverride = parseMoonOverride((k) => q.get(k));
    // dev: ?skyT0=<s> pins both the banks and their shadow field for A/B captures.
    const seed = Number(q.get("skyT0"));
    if (q.has("skyT0") && Number.isFinite(seed)) { this.seedBanks(seed); this.shadowDrift = seed % 5000; }
    const forced = METEOR_SHOWERS.find((m) => m.name === q.get("meteors"));
    if (forced) { this.shower = { shower: forced, strength: 1 }; this.meteorForced = true; this.meteorIn = 2; }
  }

  /**
   * v3: the world-azimuth woodblock dome is the whole sky. The legacy card is never constructed or attached (the camera
   * frame never shows it on v3), and no card overlay (storm veil, star band) is created: one seamless 360° sky.
   */
  private async initWoodblockDome(ctx: EngineContext): Promise<void> {
    const [{ WoodblockSkyDome }, mood] = await Promise.all([import("./woodblock-sky"), import("../world/woodblock-materials")]);
    this.moodOf = mood;
    this.dome = new WoodblockSkyDome(0);
    this.dome.setLite(ctx.services.get("quality")?.tier === "low");
    ctx.scene.add(this.dome.mesh);
    const pharos = ctx.services.get("layout")?.landmarks?.find((l) => l.id === "pharos")?.position;
    this.lantern = pharos ? new THREE.Vector2(pharos[0], pharos[2]) : null;
    this.moonStationAz = domeMoonStationAz(ctx.services.get("layout"));
    this.domeMood = mood.blendMood({ noon: 1 });
    this.domeState = {
      sunDir: new THREE.Vector3(), sunVis: 0, moonDir: new THREE.Vector3(), moonVis: 0, moonIllum: 1, waxing: true,
      night: 0, storm: 0, rain: 0, lightning: 0, flashAz: 0, stars: 0, time: 0,
      zenith: new THREE.Color(), horizon: new THREE.Color(), haze: new THREE.Color(),
    };
  }

  /**
   * v3: the dome's moon. With a Waterline preset: its world station east of the lantern (swinging slowly with the
   * hour) at the painted moon's elevation; otherwise the painted station turned WOODBLOCK_MOON_EAST_DEG east.
   */
  private domeMoonDir(out: THREE.Vector3, hour: number): THREE.Vector3 {
    if (this.moonStationAz !== null) {
      const az = this.moonStationAz + DOME_MOON_SWING_DEG * D2R * Math.sin((hour * Math.PI) / 12);
      const el = Math.asin(THREE.MathUtils.clamp(this.moonDir.y, -1, 1));
      return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    }
    const east = WOODBLOCK_MOON_EAST_DEG * D2R, c = Math.cos(east), s = Math.sin(east);
    return out.set(this.moonDir.x * c - this.moonDir.z * s, this.moonDir.y, this.moonDir.z * c + this.moonDir.x * s);
  }

  /** v3: world-azimuth dome uniforms from the same sun / moon / weather state the card reads. */
  private updateWoodblockDome(ctx: EngineContext, sunVis: number, moonShown: number, storm: number): void {
    const dome = this.dome, st = this.domeState, mood = this.domeMood, lib = this.moodOf;
    if (!dome || !st || !mood || !lib) return;
    const W = ctx.uniforms, night = W.uNight.value;
    lib.blendMood(lib.moodWeights({ night, sunY: W.uSunDir.value.y, hour: ctx.timeOfDay.hour, storm, stale: ctx.services.get("readings")?.fog ?? 0 }), mood);
    // the disc rides the painted solar path; the light clock (low-sun warmth) keeps the physical sun's height
    st.sunDir.copy(this.paintedSun);
    st.sunY = W.uSunDir.value.y;
    st.sunVis = sunVis;
    // the dome's moon keeps the painted station's eastward offset (world azimuth: +x is east of north, -z)
    this.domeMoonDir(st.moonDir, ctx.timeOfDay.hour);
    st.moonVis = moonShown;
    st.moonIllum = this.moonIllum;
    // waxing below half a synodic month; the lit limb mirrors in the southern hemisphere
    const ph = this.u.uMoonPhase.value;
    st.waxing = (ph.x < Math.PI) === (ph.y > 0);
    st.night = night;
    st.storm = storm;
    st.rain = W.uPrecip.value.x;
    st.lightning = W.uLightning.value;
    st.flashAz = ctx.services.get("weather")?.flash.azimuth ?? 0;
    const clear = 1 - THREE.MathUtils.smoothstep(this.coverS, 0.2, 0.3);
    st.stars = THREE.MathUtils.smoothstep(night, 0.55, 0.9) * clear * THREE.MathUtils.lerp(1, 0.45, this.moonIllum);
    st.band = this.bandK;
    st.cover = this.coverS;
    st.cloudDrift = this.domeCloudDrift;
    st.time = this.decorativeTime.value;
    st.zenith.copy(mood.skyZenith);
    st.horizon.copy(mood.skyHorizon);
    st.haze.copy(mood.skyHorizon).lerp(mood.paperHighlight, 0.35);
    st.ink = mood.inkShadow;
    st.cool = mood.coolShadow;
    st.paper = mood.paperHighlight;
    st.sunTint = mood.sunPlaneTint;
    st.sea = mood.seaDeep;
    dome.setLite(ctx.services.get("quality")?.tier === "low");
    dome.update(st);
  }

  /** W04: the real moon phase (decorative, like the clock); the lit limb mirrors in the southern hemisphere. */
  private updateMoon(ctx: EngineContext, nowMs: number): void {
    if (nowMs - this.moonAt < 60_000) return;
    this.moonAt = nowMs;
    const age = this.moonOverride ?? moonAge(nowMs);
    this.moonIllum = moonIllumination(age);
    const southern = ctx.services.get("season")?.southern ?? false;
    this.u.uMoonPhase.value.set((2 * Math.PI * age) / SYNODIC_DAYS, southern ? -1 : 1, this.moonIllum, 0);
    if (!this.meteorForced) {
      const d = new Date(nowMs);
      this.shower = meteorShowerOn(dayOfYear(d.getFullYear(), d.getMonth() + 1, d.getDate()), southern);
    }
  }

  /**
   * W05 Milky Way + W06 meteors: decorative real sky, only on clear (CALM) dark nights. Meteors radiate from the
   * shower's radiant, thin and warm, under a second each, at most one at a time; none under reduced motion.
   */
  private updateNightSky(dt: number, live: number, fwdAz: number, halfDeg: number, ctx: EngineContext, visTop: number): void {
    const night = ctx.uniforms.uNight.value;
    const clear = 1 - THREE.MathUtils.smoothstep(this.coverS, 0.2, 0.3);
    const dark = THREE.MathUtils.smoothstep(night, 0.6, 0.95) * clear;
    const w = ctx.services.get("season")?.weights ?? [0, 1, 0, 0];
    const seasonK = 0.7 * w[0] + 1 * w[1] + 0.7 * w[2] + 0.45 * w[3];
    // clear moonlit nights keep a calm celestial whisper (0.24 floor); dark new-moon nights blaze at full richness
    const moonDim = THREE.MathUtils.lerp(1, 0.24, THREE.MathUtils.smoothstep(this.moonIllum, 0.15, 0.55));
    const mw = dark * moonDim * seasonK;
    // the band keeps its place in the world (az 200), the view moves across it
    let off = 200 - fwdAz / D2R;
    off = ((off + 180) % 360 + 360) % 360 - 180;
    // v3 woodblock press: the card's narrow diagonal river retires (uniforms only: the card program is unchanged);
    // the wide Prussian-indigo bokashi star band (woodblock-sky.ts) carries the Milky Way instead
    this.bandK = this.dome ? mw : 0;
    this.u.uNightSky.value.set(this.dome ? 0 : mw, 0, off, w[1]);
    // E23 (M+; Low keeps the W05 band and W06 spawns): the river leans through the band, turning with the clock
    const legible = ctx.services.get("quality")?.tier !== "low" && extraEnabled("nightsky");
    const clock = ctx.timeOfDay.clockHour, lean = milkyWayTiltDeg(clock) * D2R;
    if (legible && !this.dome) this.u.uMilkyWay.value.set(1, Math.sin(lean), milkyWayFootTh(clock), Math.cos(lean));
    else this.u.uMilkyWay.value.set(0, 0, 0, 0);
    const mb = this.u.uMeteorB.value;
    // v3: meteors streak only on the legacy card, which never shows there
    if (this.dome) { mb.x = 0; this.meteorAge = -1; return; }
    if (this.meteorAge >= 0) {
      this.meteorAge += dt;
      mb.x = this.meteorAge / this.meteorDur;
      if (mb.x >= 1) { this.meteorAge = -1; mb.x = 0; }
      return;
    }
    mb.x = 0;
    if (dark < 0.5 || live < 0.99) return;
    this.meteorIn -= dt;
    if (this.meteorIn > 0) return;
    const mean = this.meteorForced ? 2 : meteorIntervalSec(this.shower) * (legible ? meteorIntervalGain(visTop) : 1);
    this.meteorIn = -Math.log(1 - Math.random() * 0.98) * mean;
    if (legible) {
      // E23: born inside the camera band with ≥ 60 % of the streak in view (Q5: the interval above keeps the rarity)
      let rth = (this.shower?.shower.radiantAz ?? Math.random() * 360) - fwdAz / D2R;
      rth = ((rth + 180) % 360 + 360) % 360 - 180;
      const m = spawnMeteor(Math.random, halfDeg, visTop, rth);
      if (!m) return;
      this.meteorDur = 0.35 + Math.random() * 0.3;
      this.meteorAge = 0;
      this.u.uMeteor.value.set(m.th0, m.e0, m.dx, m.dy);
      mb.set(0, m.len, 0.5 + Math.random() * 0.5, 0);
      return;
    }
    // start somewhere in the visible band; travel away from the radiant (high in the sky at its azimuth)
    const th0 = (Math.random() * 2 - 1) * halfDeg * 0.8, e0 = 3.5 + Math.random() * 5;
    let rth = (this.shower?.shower.radiantAz ?? Math.random() * 360) - fwdAz / D2R;
    rth = ((rth + 180) % 360 + 360) % 360 - 180;
    let dx = th0 - THREE.MathUtils.clamp(rth, -halfDeg * 1.5, halfDeg * 1.5), dy = e0 - 14;
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    this.meteorDur = 0.35 + Math.random() * 0.3;
    this.meteorAge = 0;
    this.u.uMeteor.value.set(th0, e0, dx, dy);
    mb.set(0, 2.5 + Math.random() * 3, 0.5 + Math.random() * 0.5, 0);
  }

  /**
   * E22 twilight structure (M+; Low keeps none): the real sun's height at the clock (calendar only) opens the wedge
   * opposite the scene's sunset/sunrise; at a clear dawn the rays rise only through a bank beside the painted sun.
   */
  private updateTwilight(ctx: EngineContext, relAz: (d: THREE.Vector3) => number, sunTh: number): void {
    const tw = this.u.uTwilight.value;
    if (ctx.services.get("quality")?.tier === "low" || !extraEnabled("twilight")) { tw.set(0, 0, 0, 0); return; }
    const season = ctx.services.get("season");
    const rise = season?.sunrise ?? 6, set = season?.sunset ?? 19.85, clock = ctx.timeOfDay.clockHour;
    const win = twilightWindow(sunElevationDeg(clock, rise, set, season?.southern ? -NOMINAL_LATITUDE : NOMINAL_LATITUDE));
    if (win.k < 1e-3) { tw.set(0, 0, 0, 0); return; }
    const dusk = isDusk(clock, rise, set);
    const anti = antiSolarTh(relAz(styleCDirection(twilightSunAzimuth(dusk, rise, set), 0, this.twilightDir)));
    let bank = 0;
    if (!dusk) for (let i = 0; i < MAX_BANKS; i++) {
      const b = this.u.uBanks.value[i], a = this.u.uBankB.value[i].y;
      bank = Math.max(bank, a * (1 - THREE.MathUtils.smoothstep(Math.abs(b.x - sunTh), b.z * 0.5, b.z * 0.5 + 6)));
    }
    tw.set(win.k, anti, win.shadowTop, win.k * bank * 0.45 * (1 - THREE.MathUtils.smoothstep(this.coverS, 0.3, 0.5)));
  }

  private seedBanks(t0Override?: number): void {
    // asymmetrical Mediterranean composition in three depth layers (far to near): th, e base, height (deg), cell, slot,
    // distance (m, drives parallax) and aerial haze. Sweeping off-center cumulus formations & wispy horizon ribbons
    // frame the Pharos without centered stage-prop symmetry. DEWS cover reveals them in slot order 0..7.
    const spec: Array<[number, number, number, number, number, number, number]> = [
      // th,   e,    h,    cell, slot, dist,  haze
      [ 22,  0.22, 1.65, 1, 0, 16000, 0.46],
      [-28,  0.28, 1.85, 7, 3, 14500, 0.44],
      [ -5,  0.38, 1.45, 6, 5, 15500, 0.48],
      [ 12,  0.88, 3.35, 0, 1, 9200,  0.20],
      [-21,  0.98, 3.05, 4, 4, 8200,  0.19],
      [ 27,  1.45, 4.15, 2, 2, 5400,  0.10],
      [-33,  1.60, 4.70, 5, 6, 4900,  0.08],
      [  4,  2.15, 5.20, 3, 7, 4300,  0.06],
    ];
    // the composition drifts with the wall clock, so each visit (and each hour) frames it differently
    const t0 = t0Override ?? (Date.now() / 1000) % 1e6;
    this.banks = spec.map(([th, e, h, cell, slot, dist, haze], i) => {
      const w = h * 4.55 * (0.92 + 0.18 * ((i * 37) % 7) / 7);
      return { th, e, h, w, h0: h, w0: w, cell: cell % CLOUD_CELLS, mirror: i % 2, slot, drift: t0 * 0.012 * (3000 / dist), dist, haze };
    });
  }


  update(frame: FrameState, ctx: EngineContext): void {
    const { uniforms: W } = ctx;
    const dt = frame.delta;
    this.coverS += (this.cover - this.coverS) * (1 - Math.exp(-dt * 0.5));
    this.windS += (this.wind - this.windS) * (1 - Math.exp(-dt * 0.5));
    applySkyPalette(ctx.timeOfDay.hour, this.u);
    this.updateMoon(ctx, frame.nowMs);
    // W04: a dark (new-moon) night shows more stars; a thin moon lights the world less — with a floor, so the
    // harbour stays legible and the lamps carry the night
    const illum = this.moonIllum, nightK = W.uNight.value;
    this.u.uSkyK.value.w *= 1 + 0.45 * (1 - illum);
    W.uNightLift.value.multiplyScalar(0.7 + 0.3 * illum);
    W.uSunColor.value.multiplyScalar(1 - nightK * 0.25 * (1 - illum));

    // Only the card/horizon geometry is cached; all hour/weather/glint/cloud work below stays live.
    this.camera.update(ctx, this.mesh ?? NO_SKY_CARD, this.bd, this.u.uParallax);
    if (this.dome && this.mesh) this.mesh.visible = false;
    const { fwdAz, vfov, halfH, pitch, R, depr, rightX, rightZ, lateralDeg } = this.camera.geometry;

    // ---- clouds: cover reveals banks, wind drifts them (near layers faster); wrap at the band edge with a fade
    this.clock ??= new MotionClock(ensureMotionService(ctx));
    const driftT = this.clock.step(dt), live = this.clock.live;
    this.decorativeTime.value = driftT;
    // W08 one wind: the banks and cirrus drift the way the wind blows across the view (the same direction as
    // the cloud shadows, smoke and flags); a wind straight along the view still creeps, with its own sign
    const wv0 = W.uWindVec.value;
    const wdA = (wv0.lengthSq() > 1e-6 ? Math.atan2(wv0.y, wv0.x) : -0.6) + 0.15 * Math.sin(driftT * 0.01);
    const across = Math.cos(wdA) * rightX + Math.sin(wdA) * rightZ;
    const lat = 0.75 * across + 0.25 * Math.tanh(across * 6);
    const driftDeg = (0.004 + 0.05 * this.windS) * dt * live * lat;
    // v3 dome clouds drift eastward round the whole circle in world azimuth (rad), the wind hurrying them
    if (this.dome) this.domeCloudDrift = (this.domeCloudDrift + (0.0006 + 0.0028 * this.windS) * dt * live) % (2 * Math.PI);
    this.cirrusDrift += driftDeg * 0.6;
    // gusts briefly hurry the near banks (and the cirrus a little): the gust share of the wind now
    const wxs = ctx.services.get("weather")?.state;
    const gust = wxs ? THREE.MathUtils.clamp((wxs.windNow - wxs.wind) / 0.25, 0, 1) : 0;
    this.cirrusDrift += driftDeg * 0.3 * gust;
    // ---- W01 the front: it comes from the upwind side of the view and sweeps across the band
    const fr = this.front;
    if (fr && this.frontSide === 0) this.frontSide = across >= 0 ? 1 : -1;
    const fL = halfH / D2R + 14;
    const lineTh = fr ? this.frontSide * (-fL + 2 * fL * fr.progress) : 0;
    const coverAt = (th: number) => !fr ? this.coverS
      : THREE.MathUtils.lerp(fr.coverFrom, fr.coverTo, 1 - THREE.MathUtils.smoothstep(this.frontSide * (th - lineTh), -3, 3));
    if (fr) {
      this.u.uFrontA.value.set(fr.coverFrom, fr.coverTo, stormOf(fr.coverFrom), stormOf(fr.coverTo));
      this.u.uFrontB.value.set(lineTh, this.frontSide, fr.rainTo, 1);
    } else this.u.uFrontB.value.w = 0;

    // ---- sun & moon. The key light (uSunDir) is the sun by day and the moon by night (TimeOfDay);
    //      the painted discs are art-directed: the moon keeps style C's station (az 50, el 26), drifting slowly.
    const hour = ctx.timeOfDay.hour;
    const night = W.uNight.value;
    const sunDir = W.uSunDir.value;
    const moonDir = styleCDirection(50 + (((hour + 12) % 24) - 10) * 4, 26 + Math.sin(((hour + 12) % 24) * 0.26) * 4, this.moonDir);
    const relAz = (d: THREE.Vector3) => {
      let a = Math.atan2(d.x, -d.z) - fwdAz;
      a = Math.atan2(Math.sin(a), Math.cos(a));
      return a / D2R;
    };
    const elev = (d: THREE.Vector3) => Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
    const sunEl = elev(sunDir), moonEl = elev(moonDir);
    if (this.dome) domeSunPaintedDir(hour, sunDir.y, this.paintedSun);
    // Keep the discs in the open saddle. The local seasonal clock still steers the actual shadow light.
    const sunTh = Math.min(4.4 + 3.45 * Math.cos((hour - 12) * 0.31), Math.max(0, halfH / D2R - 2.1));
    const moonTh0 = -2.8 + 1.1 * Math.sin(hour * Math.PI / 12);
    const lantern = this.dome ? this.lantern : null;
    const moonTh = lantern
      ? moonStationClearOfLantern(moonTh0, relAz(this.lanternDir.set(lantern.x - ctx.camera.position.x, 0, lantern.y - ctx.camera.position.z)), halfH / D2R)
      : moonTh0;
    const visTop = Math.max(0.3, (depr - (pitch - vfov / 2)) / D2R);   // visible band height above the horizon (deg)
    // Keep the stamped disc clear of the compact toolbar without displacing the horizon.
    const openSky = Math.max(1.5, visTop - this.chartInset * vfov / D2R);
    const sunRadius = Math.min(1.86, openSky * 0.45);
    const sunE = Math.min(1.81 + 0.96 * sunDir.y, openSky - sunRadius - 0.09);
    const moonE = Math.min(2.16 + 0.96 * moonDir.y, Math.max(0.5, openSky - 1.1));
    const sunVis = THREE.MathUtils.smoothstep(sunEl, -0.06, 0.04) * (1 - THREE.MathUtils.smoothstep(night, 0.35, 0.7));
    // the night overcast (skyNightDeck in the band shader): broken at WATCH, shut from ALERT up — the moon goes behind it
    const moonCover = coverAt(moonTh);
    const nightClosed = THREE.MathUtils.smoothstep(moonCover, 0.2, 0.36) * THREE.MathUtils.smoothstep(night, 0.25, 0.75);
    const nightGaps = 1 - THREE.MathUtils.smoothstep(moonCover, 0.42, 0.58);
    const moonVis = THREE.MathUtils.smoothstep(night, 0.45, 0.9) * (1 - nightClosed * (1 - nightGaps));
    const moonShown = moonVis * (1 - sunVis);
    this.u.uSunDisc.value.set(sunTh, sunE, sunRadius, sunVis);
    this.u.uMoonDisc.value.set(moonTh, moonE, 0.94, moonShown);
    // clouds/hills are lit by the key light (true azimuth)
    // at night they take their light from the painted moon, so the moonlit rims face the disc you see
    const moonKey = THREE.MathUtils.smoothstep(night, 0.3, 0.8) * moonVis;
    this.u.uLight.value.set(THREE.MathUtils.lerp(relAz(sunDir), moonTh, moonKey), Math.max(0.05, THREE.MathUtils.lerp(sunEl, moonEl, moonKey)), 0, 0);

    // ---- glint: a virtual light whose mirror image sits under the painted disc
    // when the band is out of frame (close zooms) the glint follows the true elevation instead
    const bandK = THREE.MathUtils.smoothstep(visTop, 0.4, 2.0);
    const sunW = sunVis * this.u.uDiscK.value.x;
    const moonW = moonShown * this.u.uDiscK.value.y;
    const keyLum = Math.max(0.05, W.uSunColor.value.r * 0.3 + W.uSunColor.value.g * 0.59 + W.uSunColor.value.b * 0.11);
    // the storm deck hides the moon and the sun: their glitter on the sea goes with them
    const deck = 1 - THREE.MathUtils.smoothstep(coverAt(sunTh), 0.38, 0.72);
    if (this.dome) {
      // v3: the glint lies under the dome's own painted sun / moon (world directions), never under a retired card
      // station: the liquid-gold ribbons run straight down the Passage beneath the low painted sun
      if (moonW > sunW) this.domeMoonDir(this.shared.uGlintDir.value, hour).normalize();
      else this.shared.uGlintDir.value.copy(this.paintedSun).normalize();
    } else {
      const disc = moonW > sunW ? this.u.uMoonDisc.value : this.u.uSunDisc.value;
      const az = fwdAz + disc.x * D2R;
      const el = THREE.MathUtils.lerp(moonW > sunW ? moonEl : sunEl, depr + disc.y * D2R, bandK);
      this.shared.uGlintDir.value.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    }
    if (moonW > sunW) {
      // through a broken night deck the moon's path on the sea comes and goes: keep a little of it
      this.shared.uGlintCol.value.setRGB(0.78, 0.85, 1.0).multiplyScalar(0.85 * moonW * (1 - nightClosed * (1 - 0.35 * nightGaps)) * (0.1 + 0.9 * Math.pow(this.moonIllum, 0.8)));
    } else {
      this.shared.uGlintCol.value.copy(W.uSunColor.value).multiplyScalar((1.2 / keyLum) * sunW * deck * (this.dome ? 1 : sunRadius / 1.86));
    }
    this.shared.uFwdAz.value = fwdAz;
    this.shared.uHorizonDist.value = this.dome ? Math.max(R, ctx.rig.distance * 3.0, 3600) : R;
    this.shared.uHorizonDepr.value = depr;
    // Project painted uSunDisc (backdrop-glsl.ts geometry) onto screen UV for ¼-res dawn/dusk God Rays (§6.3);
    // v3 projects the dome's world-direction sun instead
    const camPos = ctx.camera.position;
    ctx.camera.updateMatrixWorld();
    if (this.dome) this.sunProj.copy(this.paintedSun).normalize().multiplyScalar(R).add(camPos).project(ctx.camera);
    else {
      const sunU = Math.tan(sunTh * D2R);
      const sunFwdX = Math.sin(fwdAz), sunFwdZ = -Math.cos(fwdAz);
      const sunWx = camPos.x + (sunFwdX + rightX * sunU) * R;
      const sunWz = camPos.z + (sunFwdZ + rightZ * sunU) * R;
      const sunWy = camPos.y + R * Math.tan(Math.atan2(-camPos.y, R) + sunE * D2R);
      this.sunProj.set(sunWx, sunWy, sunWz).project(ctx.camera);
    }
    const sunScreenVis = this.sunProj.z < 1 && Number.isFinite(this.sunProj.x) && Number.isFinite(this.sunProj.y) ? sunW * deck : 0;
    this.shared.uSunScreen.value.set(this.sunProj.x * 0.5 + 0.5, this.sunProj.y * 0.5 + 0.5, sunScreenVis, sunDir.y);

    // W10: the season picks the cloud shapes (area kept, so never the amount)
    const sw = ctx.services.get("season")?.weights;
    // calm (from the DEWS cover only) settles the autumn's long low banks
    const calm = Math.round((1 - THREE.MathUtils.smoothstep(this.coverS, 0.2, 0.5)) * 20) / 20;
    const sKey = sw ? sw.map((x) => x.toFixed(2)).join() + calm : "";
    if (sw && sKey !== this.seasonKey && !this.dome) {
      this.seasonKey = sKey;
      for (const b of this.banks) { const sh = seasonBankShape({ w: b.w0, h: b.h0 }, sw, THREE.MathUtils.smoothstep(9000 - b.dist, 0, 4000), calm); b.w = sh.w; b.h = sh.h; }
      const [cirrus, mackerel] = seasonHighCloud(sw);
      this.u.uSeasonSky.value.set(cirrus, mackerel, sw[3], 0);
    }
    // Keep the banks moving under clear skies so rising cover reveals them in the right place (legacy card only).
    if (!this.dome) this.banks.forEach((b, i) => {
      b.drift += driftDeg * (3000 / b.dist) * 1.6 * (1 + 1.2 * gust * THREE.MathUtils.smoothstep(9000 - b.dist, 0, 4000));
      const grow = 0.85 + 0.3 * this.coverS;
      // each bank cycles just beyond the frame edge, fading only while (mostly) out of view
      const lim = halfH / D2R + b.w * grow * 0.5 + 3;
      let th = b.th + b.drift + lateralDeg / b.dist;
      th = ((th + lim) % (2 * lim) + 2 * lim) % (2 * lim) - lim;
      const edge = THREE.MathUtils.smoothstep(lim - Math.abs(th), 0, 6);
      const a = bankReveal(coverAt(th), b.slot, MAX_BANKS) * edge;
      this.u.uBanks.value[i].set(th, b.e, b.w * grow, b.h * grow);
      this.u.uBankB.value[i].set(b.cell, a, b.haze, b.mirror);
    });
    this.updateTwilight(ctx, relAz, sunTh);
    this.u.uWeather.value.set(this.coverS, this.windS, this.cirrusDrift);
    this.updateNightSky(dt, live, fwdAz, halfH / D2R, ctx, visTop);
    // one wind field: the weather director's direction (uWindVec, the way the hulls lie) with a slow wobble
    this.shared.uWeatherSea.value.set(this.coverS, this.windS, Math.cos(wdA), Math.sin(wdA));

    // ---- storm grade (ALERT and above): slate sky, dimmer duller key light, greyer world, flatter grade.
    //      Runs after TimeOfDay and the readings binder wrote the uniforms, before the island copies them.
    const storm = stormOf(this.coverS);
    this.u.uStorm.value = storm;
    if (this.dome) this.updateWoodblockDome(ctx, sunVis, moonShown, storm);
    this.u.uClearZen.value.copy(W.uZenith.value);
    this.u.uClearHor.value.copy(W.uHorizon.value);
    if (storm > 1e-3) {
      const greyOf = (c: THREE.Color, k: number, mul: number) => {
        const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
        c.lerp(this.tmpC.setRGB(l * 0.96, l, l * 1.02), k).multiplyScalar(mul);
      };
      greyOf(W.uZenith.value, 0.75 * storm, 1 - 0.38 * storm);
      greyOf(W.uHorizon.value, 0.6 * storm, 1 - 0.22 * storm);
      greyOf(W.uHaze.value, 0.55 * storm, 1 - 0.18 * storm);
      greyOf(W.uSunColor.value, 0.55 * storm, 1 - 0.62 * storm);
      greyOf(W.uHemiSky.value, 0.5 * storm, 1 - 0.12 * storm);
      greyOf(W.uAmbient.value, 0.5 * storm, 1 - 0.12 * storm);
      greyOf(W.uFillColor.value, 0.5 * storm, 1);
      const g = ctx.timeOfDay.grade;
      g.saturation *= 1 - 0.42 * storm;
      g.gain[0] *= 1 - 0.04 * storm; g.gain[1] *= 1 - 0.01 * storm; g.gain[2] *= 1 - 0.03 * storm;
      g.contrast = 1 + (g.contrast - 1) * (1 - 0.35 * storm);
    }

    // ---- weather (director): curtains, the lightning flash in the deck and on the world, Danger's gloom
    const wx = ctx.services.get("weather");
    if (wx) {
      const flash = W.uLightning.value;
      let fth = wx.flash.azimuth - fwdAz;
      fth = Math.atan2(Math.sin(fth), Math.cos(fth)) / D2R;
      this.u.uPrecipSky.value.set(W.uPrecip.value.x, W.uPrecip.value.y, flash, fth);
      const wv = W.uWindVec.value;
      // curtains lean downwind: + when the wind blows to the view's right
      const pp = W.uPrecip.value;
      this.u.uPrecipSkyB.value.set(wx.flash.elevation, (wv.x * rightX + wv.y * rightZ) * 0.6, pp.x + pp.y > 0.02 ? pp.y / (pp.x + pp.y) : this.u.uPrecipSkyB.value.z, 0);
      const gloom = wx.gloom * (1 - 0.6 * night);
      if (gloom > 1e-3) {
        W.uSunColor.value.multiplyScalar(1 - 0.38 * gloom);
        W.uHemiSky.value.multiplyScalar(1 - 0.16 * gloom);
        W.uAmbient.value.multiplyScalar(1 - 0.16 * gloom);
        W.uZenith.value.multiplyScalar(1 - 0.22 * gloom);
        W.uHorizon.value.multiplyScalar(1 - 0.12 * gloom);
        const g = ctx.timeOfDay.grade;
        g.gain[0] *= 1 - 0.06 * gloom; g.gain[1] *= 1 - 0.05 * gloom; g.gain[2] *= 1 - 0.02 * gloom;
      }
      if (flash > 1e-3) {
        // a cold blue-white flash on everything the sky lights (the hemisphere and fill lights copy these next).
        // L7: most of it comes FROM the strike — the shadowless fill light turns toward its azimuth at ~25°, so the
        // faces toward the storm flare and the lee sides stay dark; the hemisphere keeps a little (peak below v1.2).
        const fk = flash * (0.55 + 0.9 * night);
        W.uHemiSky.value.r += 0.25 * fk; W.uHemiSky.value.g += 0.27 * fk; W.uHemiSky.value.b += 0.35 * fk;
        W.uFillColor.value.r += 0.9 * fk; W.uFillColor.value.g += 1.0 * fk; W.uFillColor.value.b += 1.25 * fk;
        const el = 25 * D2R, k = THREE.MathUtils.smoothstep(flash, 0, 0.35);
        const sd = this.strikeDir.set(Math.sin(wx.flash.azimuth) * Math.cos(el), Math.sin(el), -Math.cos(wx.flash.azimuth) * Math.cos(el));
        W.uFillDir.value.lerp(sd, k).normalize();
        W.uAmbient.value.r += 0.25 * fk; W.uAmbient.value.g += 0.28 * fk; W.uAmbient.value.b += 0.36 * fk;
      }
    } else this.u.uPrecipSky.value.set(0, 0, 0, 0);
    // D3-04 one horizon (v3): after every storm / gloom grade above, the dome's own horizon pigment becomes the air the
    // woodblock surfaces fade into, and (÷ exposure: world uHaze is scene-linear) the sea's storm mist
    if (this.dome) publishHorizonHaze(this.dome, pitch, W.uHaze.value);

    // ---- drifting cloud shadows on land and sea (projected along the key light from ~600 m)
    const cs = cloudShadowUniforms;
    cs.uCloudShadowTex.value = this.fx?.noise ?? null;
    const sunUp = THREE.MathUtils.smoothstep(sunDir.y, 0.04, 0.3);
    const proj = 600 / Math.max(0.25, sunDir.y);
    const wind = this.shared.uWeatherSea.value;
    this.shadowDrift += dt * live * (1.5 + 7 * this.windS);
    cs.uCloudShadow.value.set(
      -wind.z * this.shadowDrift + sunDir.x * proj * 0.15,
      -wind.w * this.shadowDrift + sunDir.z * proj * 0.15,
      1 / (1100 - 300 * storm),
      (0.42 + 0.2 * storm) * sunUp * THREE.MathUtils.smoothstep(this.coverS, 0.12, 0.45) * (1 - 0.7 * night),
    );
    cs.uCloudShadowK.value.set(0.66 - 0.3 * this.coverS, 0.16);
    // W01: the shadow line crosses the sea toward the island, travelling with the wind (ahead: the old sky)
    if (fr) {
      const shadowW = (cov: number) => (0.42 + 0.2 * stormOf(cov)) * sunUp * THREE.MathUtils.smoothstep(cov, 0.12, 0.45) * (1 - 0.7 * night);
      cs.uCloudShadow.value.w = shadowW(fr.coverFrom);
      cs.uCloudShadowK.value.x = 0.66 - 0.3 * fr.coverFrom;
      cs.uCloudShadowG.value.set(0.66 - 0.3 * fr.coverTo, shadowW(fr.coverTo), 0);
      cs.uCloudShadowF.value.set(wind.z, wind.w, -1100 + 2200 * fr.progress, 1);
    } else cs.uCloudShadowF.value.w = 0;
    // W03 sunbreaks (by day) and the W09 squall's shadow, walking along the wind
    const brk = (wxs?.breaks ?? 0) * sunUp * (1 - night);
    const sq = wxs?.squall;
    const sqK = sq ? sq.k * (1 - 0.5 * night) : 0;
    const sqSide = across >= 0 ? 1 : -1;
    this.u.uSquall.value.set(sq ? sqSide * fL * (sq.pos - 1) : 0, sqK, brk, 0);
    cs.uCloudShadowG.value.z = brk;
    // Pack the camera in shadow UVs so cloud openings follow the sunbreaks on the water.
    if (brk > 0.001 && ctx.services.get("quality")?.tier !== "low") {
      const s = cs.uCloudShadow.value;
      this.u.uLight.value.z = (camPos.x + s.x) * s.z;
      this.u.uLight.value.w = (camPos.z + s.y) * s.z;
      this.u.uSquall.value.w = camPos.y * s.z;
    }
    cs.uCloudShadowS.value.set(wind.z * ((sq?.pos ?? 0) - 1) * 1100, wind.w * ((sq?.pos ?? 0) - 1) * 1100, 1 / 260, 0.32 * sqK * sunUp * (1 - 0.7 * night));

    // ---- sky-coherent world IBL / aerial sun lobe
    const lowSunWarmth = (1 - THREE.MathUtils.smoothstep(sunDir.y, 0.04, 0.34))
      * THREE.MathUtils.smoothstep(sunDir.y, -0.06, 0.02) * (1 - night);
    updateSkyIblTint(this.coverS, storm, Math.max(this.u.uTwilight.value.x * 0.75, lowSunWarmth), night);
    updateAerialSun(W.uSunDir.value, night);
  }

  dispose(ctx: EngineContext): void {
    if (this.dome) { ctx.scene.remove(this.dome.mesh); this.dome.dispose(); this.dome = null; }
    if (this.mesh) {
      ctx.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = undefined;
    }
    this.material?.dispose();
    this.material = undefined;
    this.atlas?.dispose();
    this.atlas = undefined;
    this.fx?.release();
    this.fx = undefined;
    ctx.services.delete("sky");
  }
}
