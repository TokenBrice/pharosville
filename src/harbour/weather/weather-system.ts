import { sceneParams } from "../readings/scene-params";
import * as THREE from "three";
import { getBeamUniforms } from "../beam/uniforms";
import { abortable } from "../engine/transport";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import { extraEnabled } from "../engine/extras";
import { acquireFxTextures, type FxTextures } from "../ocean/textures";
import { ensureMotionService, MotionClock } from "../ui/services";
import { getHarbourMaterials } from "../world/materials";
import {
  DEWS_LEVELS, moonbowLight, recoveryLine, seasonForMonth, snowShare, targetsForLevel, weightsForSeason, WeatherDirector, type DirectorInput, type Season, type SeasonWeights, type WeatherBand, type WeatherState,
} from "./director";
import type { Lightning, StrikeEvent } from "./lightning";
import type { PrecipBudget, Precipitation } from "./precip";
import type { Rainbow, RainbowApex } from "./rainbow";
import type { StormSprayTarget } from "../ocean/spray-system";
import { ensureGustService } from "./gust";
import { dewRime, dewUniforms } from "./dew";
import { moonAge, moonIllumination, parseMoonOverride } from "../season/calendar";

/**
 * WEATHER: the director that turns the supply-weighted DEWS band (readings) and the calendar season
 * ('season' service; the visitor's local date otherwise) into the harbour's weather, eased over 20–60 s:
 * the sky's cloud deck and wind, the overcast and Danger's darkened light, rain or snow (type = season,
 * intensity = DEWS), rain rings on the sea, storm spray off the surf, lightning with thunder events, and
 * the recovery rainbow (P3-03: by night a moonbow, or the new-moon clearing veil; never on stale readings, and its
 * crown is the service's `rainbowApex`). No random weather: a storm always means data.
 *
 * Writes the shared uniforms uWetness, uPrecip (rain, snow), uLightning, uWindVec (wind on xz, with gusts).
 * Service 'weather' (WeatherService). Registered right after 'readings' and before 'sky', so the sky, the
 * sea and the island read this frame's weather.
 *
 * Dev: ?dews= / ?weather=CALM|WATCH|ALERT|WARNING|DANGER (readings) apply at once; ?rainbow=1 hangs the
 * bow; ?strike=1 forces frequent lightning (any band); ?season= / ?month= when no season system runs;
 * ?front=<band>[&frontAt=0..1] sends a front 2.5 s after load; ?breaks=1 opens sunbreaks; ?squall=0..2 holds the squall.
 */
export interface WeatherService {
  readonly state: Readonly<WeatherState>;
  readonly band: WeatherBand | null;
  /** rain, snow intensity 0..1 */
  readonly precip: { readonly rain: number; readonly snow: number };
  /** current lightning flash 0..1 */
  readonly lightning: number;
  /** Rainbow strength 0..1. */
  readonly rainbow: number;
  /** Darkened light at Danger, 0..1 (the sky applies it). */
  readonly gloom: number;
  /** Where the last strike lit the deck (world azimuth rad, elevation deg above the pretend horizon). */
  readonly flash: { readonly azimuth: number; readonly elevation: number };
  /** Wind on the ground plane (x, z) incl. gusts — same as uWindVec. */
  readonly wind: THREE.Vector2;
  /** W07 / D11: "Recovered from Alert 3 min ago" while the recovery bow's window lasts, else null. */
  readonly recoveryLine: string | null;
  /** P3-03 the recovery bow's (or night clearing veil's) crown in NDC and world azimuth / elevation; null while none shows. */
  readonly rainbowApex: Readonly<RainbowApex> | null;
  /** v3: the recovery bow as the woodblock sea mirrors its feet (Rainbow.water: k 0 while no bow shows); null before init. */
  readonly bow: Readonly<{ dir: THREE.Vector3; radius: number; k: number; silver: number }> | null;
  /** A lightning strike (for thunder: play it `thunderDelaySec` later). Returns an unsubscribe. */
  onLightning(cb: (e: StrikeEvent) => void): () => void;
}


function calendarSeason(q: URLSearchParams): Season {
  const s = q.get("season");
  if (s === "spring" || s === "summer" || s === "autumn" || s === "winter") return s;
  const m = Number(q.get("month"));
  const now = new Date();
  const y = now.getFullYear();
  // a timezone whose DST runs in January is southern (the old index.html rule)
  const southern = new Date(y, 0, 1).getTimezoneOffset() < new Date(y, 6, 1).getTimezoneOffset();
  return seasonForMonth(m >= 1 && m <= 12 ? m : now.getMonth() + 1, southern);
}

/** spray-system.ts STORM_SPRAY_KEY: the registered symbol its mesh carries its storm hook under (no static import). */
const STORM_SPRAY_KEY = Symbol.for("hb.stormSpray");

/**
 * v3 DEWS DANGER back-light: the view-relative bearing (deg) behind the Pharos for the lightning's flash, or null
 * (v2, a lesser band, no tower, or the tower outside the strike span). Pure (tests).
 */
export function backlightBearing(woodblock: boolean, band: string | null | undefined, pharosTh: number | null, halfFovDeg: number): number | null {
  if (!woodblock || band !== "DANGER" || pharosTh === null || !Number.isFinite(pharosTh)) return null;
  return Math.abs(pharosTh) <= Math.max(4, halfFovDeg * 0.85) ? pharosTh : null;
}

/** The v3 woodblock surfaces' print value under a full storm deck (woodblock-materials WB_STORM_VALUE; test-locked). */
export const RAIN_WB_STORM_VALUE = 0.68;

/**
 * S41: the grade of the rain / splash / squall ambient. It is read before SkySystem grades the world light (the weather
 * runs first), so it mirrors that grade itself: the deck's darkened light (0.3 × gloom, every press). On v3 the drops
 * also take what the sky does to the hemisphere afterwards (storm grey 1 − 0.12·storm, gloom 1 − 0.16·gloom eased at
 * night) and the woodblock stone's storm print value, so in ALERT → DANGER they print in the storm-graded light of the
 * stone they fall past instead of 1.5–2× brighter. `storm` is the sky's grade: smoothstep(cover, 0.38, 0.75). Pure.
 */
export function rainAmbientGrade(storm: number, gloom: number, night: number, woodblock: boolean): number {
  const c = (v: number) => Math.min(1, Math.max(0, v));
  const s = c(storm), g = c(gloom);
  const base = 1 - 0.3 * g;
  if (!woodblock) return base;
  const gl = g * (1 - 0.6 * c(night));
  return base * (1 - 0.12 * s) * (1 - 0.16 * gl) * (1 - (1 - RAIN_WB_STORM_VALUE) * s);
}

export class WeatherSystem implements WorldSystem {
  readonly name = "weather";
  private readonly director = new WeatherDirector();
  private readonly q = sceneParams(location.search);
  private precip: Precipitation | null = null;
  private precipBudget!: Record<"high" | "medium" | "low", PrecipBudget>;
  private maxSpray = 0;
  private lightning: Lightning | null = null;
  private rainbow: Rainbow | null = null;
  private fx: FxTextures | null = null;
  private clock: MotionClock | null = null;
  private fallbackWeights: SeasonWeights = [0, 1, 0, 0];
  private snapped = false;
  private anchorsBuilt = false;
  private oceanBound = false;
  private elapsed = 0;
  private readonly windVec = new THREE.Vector2(0.84, -0.54);
  private readonly windTo = new THREE.Vector2(0.84, -0.54);
  private readonly amb = new THREE.Color();
  private readonly tmpC = new THREE.Color();
  private readonly target = new THREE.Vector3();
  private readonly viewport = new THREE.Vector2();
  private readonly flash = { azimuth: 0, elevation: 2 };
  private moonAt = -1;
  private moonIllum = 1;
  private readonly input: DirectorInput = { level: null, band: null, snowShare: 0, sunUp: 0, time: 0 };
  /** v3 archipelago: woodblock needle rain, DANGER back-lighting and the storm stacks' spray. */
  private woodblock = false;
  private stormSpray: { mesh: THREE.Object3D; target: StormSprayTarget } | null = null;
  private stormSprayAt = -1;

  async init(ctx: EngineContext): Promise<void> {
    const [precipMod, lightningMod, rainbowMod] = await abortable(
      Promise.all([import("./precip"), import("./lightning"), import("./rainbow")]),
      ctx.signal,
    );
    ctx.signal?.throwIfAborted();
    const fx = await acquireFxTextures(ctx);
    if (ctx.signal?.aborted) { fx.release(); ctx.signal.throwIfAborted(); }
    this.fx = fx;
    this.precipBudget = precipMod.PRECIP_BUDGET;
    this.maxSpray = precipMod.MAX_SPRAY;
    const mats = getHarbourMaterials(ctx);
    this.woodblock = ctx.services.get("layout")?.version === 3;
    this.precip = new precipMod.Precipitation({
      woodblock: this.woodblock,
      uAOTex: mats.ao.uAOTex, uAOBounds: mats.ao.uAOBounds, uPoolTex: mats.pool.uPoolTex, uPoolBounds: mats.pool.uPoolBounds,
      uWindowGlow: ctx.uniforms.uWindowGlow, beam: getBeamUniforms(ctx), noise: this.fx.noise,
      ocean: ctx.services.get("ocean")?.shared,
    });
    this.lightning = new lightningMod.Lightning(this.woodblock);
    this.lightning.forced = import.meta.env.DEV && this.q.get("strike") === "1";
    this.rainbow = new rainbowMod.Rainbow();
    ctx.scene.add(this.precip.fall, this.precip.ground, this.precip.squall, this.lightning.mesh, this.rainbow.mesh);
    this.fallbackWeights = weightsForSeason(calendarSeason(this.q));

    // eslint-disable-next-line @typescript-eslint/no-this-alias -- getters below read live system state
    const sys = this;
    const svc: WeatherService = {
      get state() { return sys.director.state; },
      get band() { return sys.director.state.band; },
      get precip() { return { rain: sys.director.state.rain, snow: sys.director.state.snow }; },
      get lightning() { return sys.lightning?.flash ?? 0; },
      get rainbow() { return sys.director.state.rainbow; },
      get gloom() { return sys.director.state.gloom; },
      get flash() { return sys.flash; },
      get wind() { return sys.windVec; },
      get recoveryLine() { return recoveryLine(sys.director.state.recovery, sys.elapsed); },
      get rainbowApex() { return sys.rainbow?.apex.visible ? sys.rainbow.apex : null; },
      get bow() { return sys.rainbow?.water ?? null; },
      onLightning: (cb) => this.lightning?.onStrike(cb) ?? (() => {}),
    };
    ctx.services.set("weather", svc);
  }

  async prepareIdle(ctx: EngineContext): Promise<void> {
    if (!this.precip || !this.lightning || !this.rainbow) return;
    // Uniform-only rain/snow/squall/flash/recovery transitions share these five programs. No weather is advanced.
    const root = new THREE.Group();
    root.children = [this.precip.fall, this.precip.ground, this.precip.squall, this.lightning.mesh, this.rainbow.mesh];
    await ctx.services.get("preparation")?.prepareGroup(root);
  }

  /** Spray anchors along the surf: the outer coast, the breakwater and mole, the islets, the Shoals reef. */
  private buildAnchors(ctx: EngineContext): void {
    const layout = ctx.services.get("layout");
    const ocean = ctx.services.get("ocean");
    if (!layout || !ocean) return;
    this.anchorsBuilt = true;
    const lines: Array<{ pts: Array<[number, number]>; closed: boolean }> = [];
    const isl = layout.island;
    if (isl?.coast) lines.push({ pts: isl.coast as Array<[number, number]>, closed: true });
    for (const l of [isl?.breakwater, isl?.mole]) if (l?.length) lines.push({ pts: l as Array<[number, number]>, closed: false });
    for (const p of isl?.islets ?? []) lines.push({ pts: p as Array<[number, number]>, closed: true });
    const shoals = layout.zones?.shoals?.polygon as Array<[number, number]> | undefined;
    if (shoals?.length) lines.push({ pts: shoals, closed: true });
    // the sheltered bay (the harbours' water) gets no surf
    const bay = (isl?.bay ?? []) as Array<[number, number]>;
    const inBay = (x: number, z: number) => {
      let inside = false;
      for (let i = 0, j = bay.length - 1; i < bay.length; j = i++) {
        const [xi, zi] = bay[i], [xj, zj] = bay[j];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
      }
      return inside;
    };
    const out: Array<[number, number, number, number]> = [];
    const STEP = 9;
    for (const { pts, closed } of lines) {
      for (let i = 1; i < pts.length + (closed ? 1 : 0); i++) {
        const [ax, az] = pts[i - 1], [bx, bz] = pts[i % pts.length];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 1e-3) continue;
        const nx = -(bz - az) / len, nz = (bx - ax) / len;
        for (let s = 0; s < len; s += STEP) {
          const x = ax + (bx - ax) * (s / len), z = az + (bz - az) * (s / len);
          // face the open water: the side whose coast distance is larger (and actually sea)
          const cp = ocean.coastAt(x + nx * 6, z + nz * 6), cm = ocean.coastAt(x - nx * 6, z - nz * 6);
          const sgn = cp >= cm ? 1 : -1;
          if (Math.max(cp, cm) < 2) continue;
          // only exposed surf: open water within reach outward (not the sheltered bay)
          const ox = x + nx * sgn * 30, oz = z + nz * sgn * 30;
          if (ocean.coastAt(ox, oz) < 12 || inBay(ox, oz) || inBay(x + nx * sgn * 8, z + nz * sgn * 8)) continue;
          out.push([x + nx * sgn * 2, z + nz * sgn * 2, nx * sgn, nz * sgn]);
        }
      }
    }
    // evenly thinned to the budget, deterministic
    const keep: Array<[number, number, number, number]> = [];
    const stride = Math.max(1, out.length / this.maxSpray);
    for (let i = 0; i < out.length && keep.length < this.maxSpray; i += stride) keep.push(out[Math.floor(i)]);
    this.precip?.setSprayAnchors(keep);
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (!this.precip || !this.lightning || !this.rainbow) return;
    if (!this.oceanBound) {
      const oc = ctx.services.get("ocean")?.shared;
      if (oc) { this.precip.bindOcean(oc); this.oceanBound = true; }
    }
    const dt = frame.delta;
    this.elapsed += dt;
    const U = ctx.uniforms;
    const readings = ctx.services.get("readings");
    const w = readings?.weather ?? null;
    const season = ctx.services.get("season");
    const share = season?.snowShare ?? snowShare(season?.weights ?? this.fallbackWeights);
    const sunUp = THREE.MathUtils.smoothstep(U.uSunDir.value.y, 0.03, 0.25) * (1 - U.uNight.value);
    // W07: tonight's moon (decorative calendar, ?moon= in dev) can hang the recovery as a moonbow
    if (this.elapsed - this.moonAt > 60 || this.moonAt < 0) {
      this.moonAt = this.elapsed;
      this.moonIllum = moonIllumination(parseMoonOverride((k) => this.q.get(k)) ?? moonAge(frame.nowMs));
    }
    const moonUp = moonbowLight(this.moonIllum, U.uNight.value);
    // dev ?front=<band>[&frontAt=0..1]: load on the current weather, then 2.5 s later a reading at <band> arrives
    //  (frontAt holds the front at that point of its sweep, for captures)
    const fq = (this.q.get("front") ?? "").toUpperCase();
    const fLevel = fq in DEWS_LEVELS && this.elapsed > 2.5 ? DEWS_LEVELS[fq as WeatherBand] : null;
    const fAt = this.q.get("frontAt");
    this.clock ??= new MotionClock(ensureMotionService(ctx));
    const input = this.input;
    input.level = fLevel ?? (w ? w.level : null); input.band = fLevel != null ? (fq as WeatherBand) : w?.band ?? null;
    input.snowShare = share; input.sunUp = sunUp; input.moonUp = moonUp; input.time = this.elapsed;
    // P3-03 a recovery is never celebrated on stale readings (the sea fog rolls in from 0.5)
    input.night = U.uNight.value; input.stale = (readings?.fog ?? 0) >= 0.5;
    input.coverageKey = fLevel != null ? null : (w?.coverageKey ?? null);
    input.forceRainbow = this.q.get("rainbow") === "1";
    input.still = this.clock.live < 0.5;
    input.frontPin = fLevel != null && fAt != null && Number.isFinite(Number(fAt)) ? Number(fAt) : undefined;
    input.forceBreaks = this.q.get("breaks") === "1";
    input.squallPin = this.q.has("squall") && Number.isFinite(Number(this.q.get("squall"))) ? Number(this.q.get("squall")) : undefined;
    // dev overrides (and the first reading) take effect at once, not over a minute
    const overridden = !!readings?.overridden && w != null;
    let snapNow = overridden;
    if (w && !this.snapped) { this.director.snap(input); this.snapped = true; snapNow = true; }
    const s = this.director.step(dt, input);

    // ---- wind: the prevailing direction (the hulls lie to it) × DEWS strength incl. gusts
    const sim = ctx.services.get("sim");
    // (+ the sim's slow decorative veer, 07-M5: flags, gusts and the anchorage turn together)
    if (sim?.wind) { const to = sim.wind.displayFromRad + Math.PI; this.windTo.set(Math.sin(to), Math.cos(to)); }
    this.windVec.copy(this.windTo).multiplyScalar(s.windNow);
    U.uWindVec.value.copy(this.windVec);
    U.uWetness.value = s.wetness;
    // W12 dew (spring/autumn dawns) and rime (cold winter dawns): decorative calendar + hour, never mist. v3 (Decision
    // #8): the woodblock press prints clean flat shin-hanga pigments and no program reads uHbDew, so it stays dry
    if (this.woodblock) dewUniforms.uHbDew.value.set(0, 0);
    else {
      const [dew, rime] = dewRime(season?.weights ?? this.fallbackWeights, U.uSunDir.value.y, ctx.timeOfDay.hour, season?.sunrise ?? 6.5,
        season?.temperatureC ?? 12, s.precip);
      dewUniforms.uHbDew.value.set(dew * (1 - U.uNight.value), rime);
    }
    U.uPrecip.value.set(s.rain, s.snow);

    // ---- the sky: deck + wind (unless the engine's own ?cloud= / ?wind= pin them)
    const sky = ctx.services.get("sky");
    if (sky && this.snapped) {
      if (!this.q.has("cloud")) sky.setCloudCover(s.cloud, snapNow);
      if (!this.q.has("wind")) sky.setWind(s.windNow, snapNow);
      // W01: the front's deck and rain, ahead of the local weather (rain over the sea first)
      const f = s.front;
      if (f && !this.q.has("cloud")) {
        const a = targetsForLevel(f.from), b = targetsForLevel(f.to);
        sky.setFront({ coverFrom: a.cloud, coverTo: b.cloud, rainTo: Math.min(1, b.steady + b.shower * 0.6), progress: f.progress });
      } else sky.setFront(null);
    }
    // overcast mutes and greys the key light; under the deck the day grades darker and cooler (a clear
    // sky stays warm). Runs after TimeOfDay, before the sky's storm grade and the island's lights.
    const cover = this.q.has("cloud") ? Number(this.q.get("cloud")) || 0 : this.snapped ? s.cloud : 0;
    const oc = THREE.MathUtils.smoothstep(cover, 0.35, 1.0);
    if (oc > 1e-3) {
      const sun = U.uSunColor.value;
      const l = 0.2126 * sun.r + 0.7152 * sun.g + 0.0722 * sun.b;
      sun.lerp(this.tmpC.setRGB(l, l, l), 0.4 * oc).multiplyScalar(1 - 0.5 * oc);
      U.uHemiSky.value.multiplyScalar(1 + 0.15 * oc);
    }
    const cool = THREE.MathUtils.smoothstep(cover, 0.3, 0.8) * (1 - U.uNight.value);
    if (cool > 1e-3) {
      const g = ctx.timeOfDay.grade;
      g.gain[0] *= 1 - 0.13 * cool; g.gain[1] *= 1 - 0.07 * cool; g.gain[2] *= 1 + 0.02 * cool;
      g.lift[0] *= 1 - 0.012 * cool; g.lift[2] *= 1 + 0.02 * cool;
      g.warmSat *= 1 - 0.12 * cool;
    }

    // ---- motion + quality
    const ptime = this.clock.step(dt);
    const reduced = this.clock.live < 0.5;
    const tier = ctx.services.get("quality")?.settings.tier ?? "high";

    // ---- lightning (Warning / Danger), flash → uLightning (the sky lights the deck and the world with it)
    const horizon = sky?.horizonDistance() ?? 1500;
    const cam = ctx.camera;
    const fwd = cam.getWorldDirection(this.target);
    const fwdAz = Math.atan2(fwd.x, -fwd.z);
    const vfov = cam.fov;
    const halfH = THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(vfov / 2)) * cam.aspect));
    const pitch = Math.asin(THREE.MathUtils.clamp(-fwd.y, -1, 1));
    const depr = Math.atan(cam.position.y / horizon);
    const bandTop = Math.max(0.5, THREE.MathUtils.radToDeg(depr - (pitch - THREE.MathUtils.degToRad(vfov / 2))));
    // E24: strikes keep clear of the projected Pharos (±4°)
    //      (v3 always: its DANGER strikes back-light the tower from behind the crag)
    const pharos = extraEnabled("storm") || this.woodblock ? ctx.services.get("layout")?.landmarks.find((l) => l.id === "pharos")?.position : undefined;
    const pharosAz = pharos ? Math.atan2(pharos[0] - cam.position.x, -(pharos[2] - cam.position.z)) - fwdAz : 0;
    const pharosTh = pharos ? THREE.MathUtils.radToDeg(Math.atan2(Math.sin(pharosAz), Math.cos(pharosAz))) : null;
    this.lightning.update({
      dt, rate: s.strikesPerMin, strikeKm: s.strikeKm, suppressed: reduced, camera: cam, horizon,
      halfFovDeg: halfH, bandTopDeg: bandTop, fwdAz, night: U.uNight.value,
      avoidTh: pharosTh, woodblock: this.woodblock,
      ...(this.woodblock ? { backlightTh: backlightBearing(true, s.band, pharosTh, halfH) } : {}),
    });
    U.uLightning.value = this.lightning.flash;
    this.flash.azimuth = this.lightning.flashAz;
    this.flash.elevation = this.lightning.flashE;

    // ---- precipitation + splashes + storm spray
    if (!this.anchorsBuilt) this.buildAnchors(ctx);
    const rig = ctx.rig;
    this.target.copy(rig.target).setY(0);
    const hemi = U.uHemiSky.value;
    const hl = 0.2126 * hemi.r + 0.7152 * hemi.g + 0.0722 * hemi.b;
    const sl = 0.2126 * U.uSunColor.value.r + 0.7152 * U.uSunColor.value.g + 0.0722 * U.uSunColor.value.b;
    // the sky's own eased storm grade (its smoothed cover, as the woodblock moods read it; this frame's target until then)
    const skyStorm = THREE.MathUtils.smoothstep(sky?.shared.uWeatherSea.value.x ?? cover, 0.38, 0.75);
    this.amb.setRGB(0.92, 0.97, 1.05).multiplyScalar((hl * 2.2 + sl * 0.05) * rainAmbientGrade(skyStorm, s.gloom, U.uNight.value, this.woodblock));
    const res = U.uResolution?.value;
    this.viewport.set(
      res && res.x > 1 ? res.x : ctx.renderer.domElement.width,
      res && res.y > 1 ? res.y : ctx.renderer.domElement.height,
    );
    const spray = THREE.MathUtils.smoothstep(s.windNow, 0.62, 0.98) * (s.level == null ? 0 : THREE.MathUtils.smoothstep(s.level, 2.5, 3.6));
    const seaAmp = ctx.services.get("ocean")?.shared.uSea.value.x ?? 0;
    const precipGate = THREE.MathUtils.smoothstep(s.rain + s.snow * 0.6, 0.05, 0.25);
    const stormSea = Math.max(
      THREE.MathUtils.smoothstep(seaAmp, 0.3, 0.85),
      THREE.MathUtils.smoothstep(s.windNow, 0.6, 1.0),
    ) * precipGate;
    if (this.woodblock) this.driveStormSpray(ctx, Math.max(spray, stormSea));
    this.precip.update({
      camera: cam, distance: rig.distance, target: this.target, rain: s.rain, snow: s.snow, wind: this.windVec,
      spray, stormSea, flash: this.lightning.flash, ambient: this.amb, time: ptime, viewport: this.viewport, budget: this.precipBudget[tier],
      // reduced motion: a static density print (the DEWS count and alpha stay, the phase holds)
      reduced,
      ...this.sheets(ctx, frame, tier),
    });

    // ---- the recovery rainbow (by night under a dim / new moon: the clearing veil in the bow's place)
    const moonbow = sunUp > 0.15 ? 0 : 1;
    this.rainbow.update(s.rainbow, cam, U.uSunDir.value, U.uSunColor.value, rig.distance, horizon, moonbow,
      moonbow * (1 - THREE.MathUtils.smoothstep(this.moonIllum, 0.35, 0.5)));
  }

  /**
   * v3: hand the storm sea to the spray pool's crag and reef stacks (spray-system.ts). The hook is found on the spray
   * mesh (re-found, at most every 2 s, after the ocean rebuilds it) and its stacks are laid once per mesh.
   */
  private driveStormSpray(ctx: EngineContext, storm: number): void {
    let hook = this.stormSpray;
    if (!hook?.mesh.parent && this.elapsed - this.stormSprayAt >= 2) {
      this.stormSprayAt = this.elapsed;
      const mesh = ctx.scene.getObjectByName("ocean-spray") as (THREE.Object3D & { [STORM_SPRAY_KEY]?: StormSprayTarget }) | undefined;
      const target = mesh?.[STORM_SPRAY_KEY];
      hook = this.stormSpray = mesh && target ? { mesh, target } : null;
      if (hook && hook.target.stormStackCount === 0) {
        const layout = ctx.services.get("layout");
        const crag = layout?.islands?.find((i) => i.id === "pharos-crag")?.land[0]?.outer;
        hook.target.setStormOutlines(crag, layout?.zones?.shoals?.polygon);
      }
    }
    hook?.target.setStorm(storm);
  }

  /** E25 (M+; Low draws no sheets): rain in sheets along the shared gust field, scaled by the DEWS wind it already reads. */
  private sheets(ctx: EngineContext, frame: FrameState, tier: string): { gust?: THREE.Vector4; sheets?: number } {
    if (tier === "low") return {};
    const gust = ensureGustService(ctx);
    gust.tick(ctx, frame);
    return { gust: gust.uniform.value, sheets: 0.35 + 0.65 * gust.amp };
  }

  dispose(ctx: EngineContext): void {
    this.precip?.dispose();
    this.precip = null;
    this.lightning?.dispose();
    this.lightning = null;
    this.rainbow?.dispose();
    this.rainbow = null;
    this.fx?.release();
    this.fx = null;
    dewUniforms.uHbDew.value.set(0, 0);
    ctx.services.delete("weather");
  }
}
