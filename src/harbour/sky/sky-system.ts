import { sceneParams } from "../readings/scene-params";
import { SkyCameraFrame } from "./camera-frame";
import * as THREE from "three";
import { DAWN_DUSK_SUN_SPLIT, dawnDuskSunOffsetDeg, styleCDirection } from "../engine/time-of-day";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import { extraEnabled } from "../engine/extras";
import { acquireFxTextures, type FxTextures } from "../ocean/textures";
import { cloudShadowUniforms } from "./cloud-shadow";
import { updateSkyIblTint } from "../world/shaders/lighting";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { HORIZON_PAPER } from "../world/woodblock-palette";
import { updateAerialSun } from "../world/aerial";
import { applySkyPalette, createSkyPaletteUniforms } from "./palette";
import { ensureMotionService, MotionClock } from "../ui/services";
import {
  moonAge, moonIllumination, NOMINAL_LATITUDE, parseMoonOverride, SYNODIC_DAYS,
} from "../season/calendar";
import { sunElevationDeg, twilightWindow, type TwilightWindow } from "./twilight";
import { getBeamUniforms } from "../beam/uniforms";
import type { WoodblockSkyDome, WoodblockSkyState } from "./woodblock-sky";
import { seasonSkyUniform } from "./season-sky";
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
 * SKY (v3): the seamless 360° WoodblockSkyDome paints sun, moon, stars, clouds, ranges, storm and the strike's
 * cloud-sheet flash natively, and its horizon pigment is the one haze of the surfaces and sea. This system owns the
 * shared sky uniforms (pretend-horizon distance, virtual glint light, weather sea/wind), the camera/horizon geometry
 * (horizonDistance(), the sea's pretend horizon), cloud shadows and the world light/weather grade. The legacy painted
 * backdrop card and its cloud-atlas bake are retired.
 *
 * Service 'sky': setCloudCover(0..1), setWind(0..1) (the weather director drives both from DEWS) and the
 * shared uniforms the ocean uses.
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
  /** Painted sun disc projected onto screen UV: (uvX, uvY, discVis, sunY). */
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
/** Season weights when no season service runs (spring, summer, autumn, winter). */
const SUMMER = [0, 1, 0, 0] as const;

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
 * painted sun disc, its sky glow, its sea glint / liquid-gold ribbons and the god-ray anchor all share this one
 * art-directed world direction instead, so the low sun rises and sets where the eye looks. P1-05 dawn / dusk split
 * (DAWN_DUSK_SUN_SPLIT, Wave 2 D6-A): it rises 30° east of the Pharos and sets 20° west of it as the fitted Heart
 * home() frames the tower (`pharosAzDeg`: world azimuth east of north, fitPresetToAspect at 16:10, D5-A), sliding
 * across the day with dawnDuskSunOffsetDeg(hour), so the morning and evening plates glow on opposite sides of the
 * Pharos instead of mirroring into one picture; both stay inside the 16:10 Heart field (±28.2°). It descends through
 * `lowEl`..`highEl` rad: strictly above the horizon and every range (crags included), and below the Passage's ~3.5°
 * sky ceiling at golden dusk. Like domeMoonStationAz it is a world-fixed station (it turns truthfully under the
 * 360° orbit).
 */
export const DOME_SUN_PATH = { pharosAzDeg: -5.75, lowEl: 0.027, highEl: 0.28 } as const;
/** The painted sun's world azimuth (deg east of north) at a light (keyframe) hour. */
export function domeSunAzDeg(hour: number): number {
  return DOME_SUN_PATH.pharosAzDeg + dawnDuskSunOffsetDeg(hour);
}

/** The painted sun's world direction at a light (keyframe) hour, given the physical sun's height (sunDir.y). */
export function domeSunPaintedDir(hour: number, sunY: number, out = new THREE.Vector3()): THREE.Vector3 {
  const P = DOME_SUN_PATH;
  const az = domeSunAzDeg(hour) * D2R;
  const el = THREE.MathUtils.lerp(P.lowEl, P.highEl, THREE.MathUtils.smoothstep(sunY, 0.16, 0.38));
  return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
}
/** The painted sun's day: it rises and sets with the dawn / dusk split's own hours. */
export const DOME_SUN_DAY = { rise: DAWN_DUSK_SUN_SPLIT.rise, set: DAWN_DUSK_SUN_SPLIT.set } as const;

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

export class SkySystem implements WorldSystem {
  readonly name = "sky";
  private fx: FxTextures | undefined;
  private cover = 0.38;
  private coverS = 0.38;
  private wind = 0.3;
  private windS = 0.3;
  /** Cloud drift eases to a stop under reduced motion. */
  private clock: MotionClock | null = null;
  private readonly decorativeTime = new THREE.Uniform(0);
  private readonly camera = new SkyCameraFrame();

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
    uMoonPhase: { value: new THREE.Vector4(Math.PI, 1, 1, 0) },
  };
  private front: SkyFront | null = null;
  /** +1: the front travels toward +th (it comes from the left of the view); fixed when it starts */
  private frontSide = 1;
  private readonly moonDir = new THREE.Vector3();
  /** v3: the painted sun's world direction (domeSunPaintedDir), shared by the dome disc, the glint and the god-ray anchor */
  private readonly paintedSun = new THREE.Vector3();
  private readonly strikeDir = new THREE.Vector3();
  private readonly sunProj = new THREE.Vector3();
  private readonly lanternDir = new THREE.Vector3();
  private readonly tmpC = new THREE.Color();
  private shadowDrift = (Date.now() / 1000) % 5000;
  /** W04: tonight's moon (age days, illuminated fraction); recomputed once a minute */
  private moonOverride: number | null = null;
  private moonAt = -1e9;
  private moonIllum = 1;
  /** v3 archipelago: the world-azimuth woodblock dome is the island's only sky. */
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
    try {
      // v3: the dome is the only sky; the noise texture stays live for cloud shadows.
      await this.initWoodblockDome(ctx);
    } catch (error) {
      fx.release();
      this.fx = undefined;
      throw error;
    }

    const svc: SkyService = {
      setCloudCover: (v, now) => { this.cover = THREE.MathUtils.clamp(v, 0, 1); if (now) this.coverS = this.cover; },
      setWind: (v, now) => { this.wind = THREE.MathUtils.clamp(v, 0, 1); if (now) this.windS = this.wind; },
      setFront: (f) => { if (f && !this.front) this.frontSide = 0; this.front = f; },
      shared: this.shared,
      horizonDistance: () => Math.max(this.camera.geometry.R, 3600),
    };
    ctx.services.set("sky", svc);
    const q = sceneParams(location.search);
    if (q.has("cloud")) svc.setCloudCover(Number(q.get("cloud")));
    if (q.has("wind")) svc.setWind(Number(q.get("wind")));
    this.coverS = this.cover; this.windS = this.wind;
    this.moonOverride = parseMoonOverride((k) => q.get(k));
    const seed = Number(q.get("skyT0"));
    if (q.has("skyT0") && Number.isFinite(seed)) {
      this.shadowDrift = ((seed % 5000) + 5000) % 5000;
      this.domeCloudDrift = 0;
    }
  }

  /**
   * v3: the world-azimuth woodblock dome is the whole sky. The legacy card is never constructed or attached.
   */
  private async initWoodblockDome(ctx: EngineContext): Promise<void> {
    const [{ WoodblockSkyDome }, mood] = await Promise.all([import("./woodblock-sky"), import("../world/woodblock-materials")]);
    this.moodOf = mood;
    this.dome = new WoodblockSkyDome(0);
    this.dome.setLite(ctx.services.get("quality")?.tier === "low");
    // the PSI beam lights the storm deck's underside on Alert+ nights: the dome reads the beam's own uniforms
    this.dome.bindBeam(getBeamUniforms(ctx));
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

  /** v3: world-azimuth dome uniforms from the same sun / moon / weather state. */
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
    // P1-09: the weather's rain and snow; the dome lets snow take the rain's share (never rain over a snowfall)
    st.rain = W.uPrecip.value.x;
    st.snow = W.uPrecip.value.y;
    st.lightning = W.uLightning.value;
    st.flashAz = ctx.services.get("weather")?.flash.azimuth ?? 0;
    const clear = 1 - THREE.MathUtils.smoothstep(this.coverS, 0.2, 0.3);
    st.stars = THREE.MathUtils.smoothstep(night, 0.55, 0.9) * clear * THREE.MathUtils.lerp(1, 0.45, this.moonIllum);
    st.band = this.bandK;
    st.cover = this.coverS;
    st.cloudDrift = this.domeCloudDrift;
    // P1-08 the live season reshapes the banks (area kept), the autumn mackerel and the winter pearl / snow caps; how
    // much cloud there is stays DEWS (the calm share comes from the cover, never the season)
    const calm = 1 - THREE.MathUtils.smoothstep(this.coverS, 0.2, 0.55);
    st.season = seasonSkyUniform(ctx.services.get("season")?.weights ?? SUMMER, calm);
    st.time = this.decorativeTime.value;
    st.zenith.copy(mood.skyZenith);
    st.horizon.copy(mood.skyHorizon);
    // P1-07 one horizon: the paper lift is a day haze; by night the air stays the velvet indigo horizon (#1b3f66), never
    // a warm-beige band between the sea and the ranges. Its share is HORIZON_PAPER.haze: one lift split with the dome's
    // own foot wipe (HORIZON_PAPER.foot), never two stacked paper lifts on the noon horizon
    st.haze.copy(mood.skyHorizon).lerp(mood.paperHighlight, HORIZON_PAPER.haze * (1 - night));
    st.ink = mood.inkShadow;
    st.cool = mood.coolShadow;
    st.paper = mood.paperHighlight;
    st.sunTint = mood.sunPlaneTint;
    st.sea = mood.seaDeep;
    // W01 the front crosses the dome along the wind (the cloud shadows' own travel), its weight easing in and out at
    // the sweep's ends; W09 the squall cell where its shadow walks; E22 the anti-solar twilight arch (M+ only)
    const wind = this.shared.uWeatherSea.value, fr = this.front;
    const frK = fr ? THREE.MathUtils.smoothstep(fr.progress, 0, 0.06) * (1 - THREE.MathUtils.smoothstep(fr.progress, 0.94, 1)) : 0;
    st.front = fr && frK > 0
      ? { dirX: wind.z, dirZ: wind.w, progress: fr.progress, stormFrom: stormOf(fr.coverFrom), stormTo: stormOf(fr.coverTo), k: frK }
      : null;
    const sq = ctx.services.get("weather")?.state.squall;
    st.squall = sq && sq.k > 1e-3 ? { x: wind.z * (sq.pos - 1) * 1100, z: wind.w * (sq.pos - 1) * 1100, k: sq.k * (1 - 0.5 * night) } : null;
    const tw = this.twilight;
    st.twilight = tw && tw.k > 1e-3
      ? { k: tw.k, shadowTopDeg: tw.shadowTop, antiAz: Math.atan2(this.paintedSun.x, -this.paintedSun.z) + Math.PI }
      : null;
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
  }

  /**
   * W05 Milky Way: decorative real sky, only on clear (CALM) dark nights. The dome prints the bokashi star band; the
   * card's own milky river and meteors are retired.
   */
  private updateNightSky(ctx: EngineContext): void {
    const night = ctx.uniforms.uNight.value;
    const clear = 1 - THREE.MathUtils.smoothstep(this.coverS, 0.2, 0.3);
    const dark = THREE.MathUtils.smoothstep(night, 0.6, 0.95) * clear;
    const w = ctx.services.get("season")?.weights ?? SUMMER;
    const seasonK = 0.7 * w[0] + 1 * w[1] + 0.7 * w[2] + 0.45 * w[3];
    // clear moonlit nights keep a calm celestial whisper (0.24 floor); dark new-moon nights blaze at full richness
    const moonDim = THREE.MathUtils.lerp(1, 0.24, THREE.MathUtils.smoothstep(this.moonIllum, 0.15, 0.55));
    this.bandK = dark * moonDim * seasonK;
  }

  /**
   * E22 twilight structure (M+; Low keeps none): the real sun's height at the clock (calendar only) opens the wedge
   * opposite the scene's sunset/sunrise; the kit's IBL warmth reads its strength.
   */
  private twilightK(ctx: EngineContext): number {
    this.twilight = null;
    if (ctx.services.get("quality")?.tier === "low" || !extraEnabled("twilight")) return 0;
    const season = ctx.services.get("season");
    const rise = season?.sunrise ?? 6, set = season?.sunset ?? 19.85, clock = ctx.timeOfDay.clockHour;
    this.twilight = twilightWindow(sunElevationDeg(clock, rise, set, season?.southern ? -NOMINAL_LATITUDE : NOMINAL_LATITUDE));
    return this.twilight.k;
  }
  /** E22: this frame's twilight window (null on Low / with the twilight extra off): the dome paints its arch from it. */
  private twilight: TwilightWindow | null = null;

  update(frame: FrameState, ctx: EngineContext): void {
    const { uniforms: W } = ctx;
    const dt = frame.delta;
    this.coverS += (this.cover - this.coverS) * (1 - Math.exp(-dt * 0.5));
    this.windS += (this.wind - this.windS) * (1 - Math.exp(-dt * 0.5));
    applySkyPalette(ctx.timeOfDay.hour, this.u);
    this.updateMoon(ctx, frame.nowMs);
    // W04: a thin moon lights the world less — with a floor, so the harbour stays legible and the lamps carry the night
    const illum = this.moonIllum, nightK = W.uNight.value;
    W.uNightLift.value.multiplyScalar(0.7 + 0.3 * illum);
    W.uSunColor.value.multiplyScalar(1 - nightK * 0.25 * (1 - illum));

    // Only the horizon geometry is cached; all hour/weather/glint/cloud work below stays live.
    this.camera.update(ctx);
    const { fwdAz, halfH, pitch, R, depr, rightX, rightZ } = this.camera.geometry;

    // ---- clouds: wind drifts the dome's clouds eastward round the whole circle in world azimuth (rad)
    this.clock ??= new MotionClock(ensureMotionService(ctx));
    const driftT = this.clock.step(dt), live = this.clock.live;
    this.decorativeTime.value = driftT;
    // W08 one wind: the wind direction (uWindVec, the way the hulls lie) with a slow wobble
    const wv0 = W.uWindVec.value;
    const wdA = (wv0.lengthSq() > 1e-6 ? Math.atan2(wv0.y, wv0.x) : -0.6) + 0.15 * Math.sin(driftT * 0.01);
    const across = Math.cos(wdA) * rightX + Math.sin(wdA) * rightZ;
    this.domeCloudDrift = (this.domeCloudDrift + (0.0006 + 0.0028 * this.windS) * dt * live) % (2 * Math.PI);
    // ---- W01 the front: it comes from the upwind side of the view and sweeps across the band
    const fr = this.front;
    if (fr && this.frontSide === 0) this.frontSide = across >= 0 ? 1 : -1;
    const fL = halfH / D2R + 14;
    const lineTh = fr ? this.frontSide * (-fL + 2 * fL * fr.progress) : 0;
    const coverAt = (th: number) => !fr ? this.coverS
      : THREE.MathUtils.lerp(fr.coverFrom, fr.coverTo, 1 - THREE.MathUtils.smoothstep(this.frontSide * (th - lineTh), -3, 3));

    // ---- sun & moon. The key light (uSunDir) is the sun by day and the moon by night (TimeOfDay);
    //      the painted discs are art-directed: the moon keeps style C's station (az 50, el 26), drifting slowly.
    const hour = ctx.timeOfDay.hour;
    const night = W.uNight.value;
    const sunDir = W.uSunDir.value;
    styleCDirection(50 + (((hour + 12) % 24) - 10) * 4, 26 + Math.sin(((hour + 12) % 24) * 0.26) * 4, this.moonDir);
    const relAz = (d: THREE.Vector3) => {
      let a = Math.atan2(d.x, -d.z) - fwdAz;
      a = Math.atan2(Math.sin(a), Math.cos(a));
      return a / D2R;
    };
    const elev = (d: THREE.Vector3) => Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
    const sunEl = elev(sunDir);
    domeSunPaintedDir(hour, sunDir.y, this.paintedSun);
    // Keep the painted discs clear of the lantern and in the open saddle; the local seasonal clock still steers the real light.
    const sunTh = Math.min(4.4 + 3.45 * Math.cos((hour - 12) * 0.31), Math.max(0, halfH / D2R - 2.1));
    const moonTh0 = -2.8 + 1.1 * Math.sin(hour * Math.PI / 12);
    const moonTh = this.lantern
      ? moonStationClearOfLantern(moonTh0, relAz(this.lanternDir.set(this.lantern.x - ctx.camera.position.x, 0, this.lantern.y - ctx.camera.position.z)), halfH / D2R)
      : moonTh0;
    const sunVis = THREE.MathUtils.smoothstep(sunEl, -0.06, 0.04) * (1 - THREE.MathUtils.smoothstep(night, 0.35, 0.7));
    // the night overcast (skyNightDeck in the band shader): broken at WATCH, shut from ALERT up — the moon goes behind it
    const moonCover = coverAt(moonTh);
    const nightClosed = THREE.MathUtils.smoothstep(moonCover, 0.2, 0.36) * THREE.MathUtils.smoothstep(night, 0.25, 0.75);
    const nightGaps = 1 - THREE.MathUtils.smoothstep(moonCover, 0.42, 0.58);
    const moonVis = THREE.MathUtils.smoothstep(night, 0.45, 0.9) * (1 - nightClosed * (1 - nightGaps));
    const moonShown = moonVis * (1 - sunVis);

    // ---- glint: a virtual light whose mirror image sits under the painted disc
    const sunW = sunVis * this.u.uDiscK.value.x;
    const moonW = moonShown * this.u.uDiscK.value.y;
    const keyLum = Math.max(0.05, W.uSunColor.value.r * 0.3 + W.uSunColor.value.g * 0.59 + W.uSunColor.value.b * 0.11);
    // the storm deck hides the moon and the sun: their glitter on the sea goes with them
    const deck = 1 - THREE.MathUtils.smoothstep(coverAt(sunTh), 0.38, 0.72);
    // v3: the glint lies under the dome's own painted sun / moon (world directions), never under a retired card station:
    // the liquid-gold ribbons run straight down the Passage beneath the low painted sun
    if (moonW > sunW) this.domeMoonDir(this.shared.uGlintDir.value, hour).normalize();
    else this.shared.uGlintDir.value.copy(this.paintedSun).normalize();
    if (moonW > sunW) {
      // through a broken night deck the moon's path on the sea comes and goes: keep a little of it
      this.shared.uGlintCol.value.setRGB(0.78, 0.85, 1.0).multiplyScalar(0.85 * moonW * (1 - nightClosed * (1 - 0.35 * nightGaps)) * (0.1 + 0.9 * Math.pow(this.moonIllum, 0.8)));
    } else {
      this.shared.uGlintCol.value.copy(W.uSunColor.value).multiplyScalar((1.2 / keyLum) * sunW * deck);
    }
    this.shared.uFwdAz.value = fwdAz;
    this.shared.uHorizonDist.value = Math.max(R, ctx.rig.distance * 3.0, 3600);
    this.shared.uHorizonDepr.value = depr;
    // Project the dome's world-direction sun onto screen UV for ¼-res dawn/dusk effects and the beam anchor.
    const camPos = ctx.camera.position;
    ctx.camera.updateMatrixWorld();
    this.sunProj.copy(this.paintedSun).normalize().multiplyScalar(R).add(camPos).project(ctx.camera);
    const sunScreenVis = this.sunProj.z < 1 && Number.isFinite(this.sunProj.x) && Number.isFinite(this.sunProj.y) ? sunW * deck : 0;
    this.shared.uSunScreen.value.set(this.sunProj.x * 0.5 + 0.5, this.sunProj.y * 0.5 + 0.5, sunScreenVis, sunDir.y);

    const twilightK = this.twilightK(ctx);
    this.updateNightSky(ctx);
    // one wind field: the weather director's direction with a slow wobble
    this.shared.uWeatherSea.value.set(this.coverS, this.windS, Math.cos(wdA), Math.sin(wdA));

    // ---- storm grade (ALERT and above): slate sky, dimmer duller key light, greyer world, flatter grade.
    //      Runs after TimeOfDay and the readings binder wrote the uniforms, before the island copies them.
    const storm = stormOf(this.coverS);
    this.updateWoodblockDome(ctx, sunVis, moonShown, storm);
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

    // ---- weather (director): the lightning flash on the world light, Danger's gloom
    const wx = ctx.services.get("weather");
    if (wx) {
      const flash = W.uLightning.value;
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
    }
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
      cs.uCloudShadowG.value.set(0.66 - 0.3 * fr.coverTo, shadowW(fr.coverTo), cs.uCloudShadowG.value.z);
      cs.uCloudShadowF.value.set(wind.z, wind.w, -1100 + 2200 * fr.progress, 1);
    } else cs.uCloudShadowF.value.w = 0;
    // W03 sunbreaks (by day) and the W09 squall's shadow, walking along the wind
    const wxs = ctx.services.get("weather")?.state;
    const brk = (wxs?.breaks ?? 0) * sunUp * (1 - night);
    const sq = wxs?.squall;
    const sqK = sq ? sq.k * (1 - 0.5 * night) : 0;
    cs.uCloudShadowG.value.z = brk;
    cs.uCloudShadowS.value.set(wind.z * ((sq?.pos ?? 0) - 1) * 1100, wind.w * ((sq?.pos ?? 0) - 1) * 1100, 1 / 260, 0.32 * sqK * sunUp * (1 - 0.7 * night));

    // ---- sky-coherent world IBL / aerial sun lobe
    const lowSunWarmth = (1 - THREE.MathUtils.smoothstep(sunDir.y, 0.04, 0.34))
      * THREE.MathUtils.smoothstep(sunDir.y, -0.06, 0.02) * (1 - night);
    updateSkyIblTint(this.coverS, storm, Math.max(twilightK * 0.75, lowSunWarmth), night);
    updateAerialSun(W.uSunDir.value, night);
  }

  dispose(ctx: EngineContext): void {
    if (this.dome) { ctx.scene.remove(this.dome.mesh); this.dome.dispose(); this.dome = null; }
    this.fx?.release();
    this.fx = undefined;
    ctx.services.delete("sky");
  }
}
