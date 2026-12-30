/**
 * WoodblockMaterials: owns the four woodblock surface programs (shaders/woodblock.ts) for the v3 archipelago.
 *
 * - One shared uniform map (world light, mood palette, shadow binding, lantern pool, globals) referenced by every
 *   program, so a frame's mood/shadow update is one write regardless of how many cells are loaded.
 * - `apply(root)` swaps every mesh of a cell GLB onto a woodblock program by classification
 *   (userData.woodblock > material/node name), keeping the GLB's base colour, map and alpha cut.
 * - `setLite()` flips HB_LITE (Low tier: colour attachment only) on every program.
 * - `update()` blends WOODBLOCK_MOODS from the hour, night, storm cover and stale fog; binds the key light's real
 *   shadow map; and sets the DEWS aizuri-e saturation from the live weather band.
 */
import * as THREE from "three";
import { PREPARATION_DEFINES, type EngineContext, type TierPreparationScope } from "../engine/types";
import type { WorldUniforms } from "../engine/uniforms";
import { sceneParams } from "../readings/scene-params";
import { NO_SHADOW } from "./sun-shadow";
import { removeStaticDepth } from "./depth-prepass";
import { cloudShadowUniforms } from "../sky/cloud-shadow";
import { lampWaveUniforms } from "../lights/lamp-wave";
import { swayUniforms } from "./sway";
import { prepareWindowGeometry } from "./shaders/window-geometry";
import { getBeamUniforms, type BeamUniforms } from "../beam/uniforms";
import { beamLightUniforms } from "../beam/beam-light-glsl";
import { stormOf } from "../weather/director";
import { DEWS_AIZURI_SAT, hexToOklab, oklabToLinear, WOODBLOCK_MOODS, type WoodblockMoodPalette } from "./woodblock-palette";
import {
  WOODBLOCK_OBJECT_IDS,
  scarletGuard, WB_KIRA, WB_SCARLET_GUARD, WB_WINDOW_TINT, woodblockGlobals, woodblockMood, woodblockObjectId,
  type EmissiveRole, type WoodblockKind,
} from "./shaders/woodblock";
import { createWoodblockSurface, type WoodblockUniforms } from "./shaders/woodblock-programs";

export type MoodKey = keyof typeof WOODBLOCK_MOODS;
export type MoodWeights = Record<MoodKey, number>;

const MOOD_KEYS = Object.keys(WOODBLOCK_MOODS) as MoodKey[];
const PALETTE_KEYS = Object.keys(WOODBLOCK_MOODS.noon) as Array<keyof WoodblockMoodPalette>;

const smooth = (x: number, a: number, b: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Mood weights from the light state: night closes the day; a low sun splits into dawn (morning) or dusk (evening);
 * storm cover (DEWS ALERT+) and stale fog take their share last. Weights sum to 1. Wave 2: the dawn/dusk palettes
 * open only below LOW_SUN_TOP (~21° of sun), so the midday and afternoon sun prints crisp Mediterranean noon instead
 * of a muddy warm putty; the golden hours keep the whole low-sun arc.
 *
 * ONE light clock: the sky dome (sky/sky-system.ts) and the woodblock sea read these same weights and blendMood(), so
 * stone, sea and sky always print in the same hour.
 */
export const LOW_SUN_TOP = 0.36;
/**
 * P1 remediation: the golden-dusk plate also opens on the LIGHT clock's evening key hours (light hours, season-mapped by
 * seasonalKeyHour, so it lands on the golden key in every season), not on the sun's height alone. A long summer day
 * lifts the golden key's sun (its elevation scales with the season's noon sun) to sunY ≈ 0.21, which printed 18.5 at
 * 38.5 % noon / 56.6 % dusk / 4.9 % night, with horizontal tops under band 0 and cool-grey stone; the evening now holds
 * the dusk plate from DUSK_KEY_HOURS[1] (a 16.5 afternoon stays crisp noon).
 */
export const DUSK_KEY_HOURS = [16.9, 18.2] as const;
/** The evening light hours' share of the dusk plate (0 before noon). */
export function duskKeyShare(hour: number): number {
  return hour >= 12 ? smooth(hour, DUSK_KEY_HOURS[0], DUSK_KEY_HOURS[1]) : 0;
}
/**
 * P1-05 Blue Hour (*tasogare*): a brief cobalt plate on the hinge between dusk and night (and before first light). It
 * opens once the light clock's night share passes BLUE_HOUR_NIGHT[0], is full by [1], and closes by [3] (from [2]),
 * so full night (1) and the golden hours (night <= 0.5) keep their own plates.
 */
export const BLUE_HOUR_NIGHT = [0.5, 0.8, 0.86, 0.94] as const;
export function blueHourShare(night: number): number {
  const B = BLUE_HOUR_NIGHT;
  return smooth(night, B[0], B[1]) * (1 - smooth(night, B[2], B[3]));
}
export function moodWeights(s: { night: number; sunY: number; hour: number; storm?: number; stale?: number }): MoodWeights {
  const night = Math.min(1, Math.max(0, s.night)), day = 1 - night;
  const low = Math.max(1 - smooth(s.sunY, 0.1, LOW_SUN_TOP), duskKeyShare(s.hour)) * day;
  const morning = s.hour < 12 ? 1 : 0;
  // the blue hour takes its share from every hour plate alike (the sum stays 1)
  const bh = blueHourShare(night), keep = 1 - bh;
  const w: MoodWeights = {
    dawn: low * morning * keep, dusk: low * (1 - morning) * keep, noon: (day - low) * keep, blueHour: bh, night: night * keep, storm: 0, stale: 0,
  };
  const storm = Math.min(1, Math.max(0, s.storm ?? 0)) * 0.85, stale = Math.min(1, Math.max(0, s.stale ?? 0)) * 0.8;
  for (const k of MOOD_KEYS) w[k] *= (1 - storm) * (1 - stale);
  w.storm += storm * (1 - stale);
  w.stale += stale;
  const sum = MOOD_KEYS.reduce((a, k) => a + w[k], 0) || 1;
  for (const k of MOOD_KEYS) w[k] /= sum;
  return w;
}

/** The dusk parchment ashlar opens below DUSK_PARCHMENT_TOP (sunY) and is full at DUSK_PARCHMENT_FULL. */
export const DUSK_PARCHMENT_TOP = 0.45;
export const DUSK_PARCHMENT_FULL = 0.2;

/**
 * The evening share for the dusk parchment ashlar (uWbDusk): 0 before noon and at night, opening from a low afternoon
 * sun (sunY DUSK_PARCHMENT_TOP) to 1 at DUSK_PARCHMENT_FULL, so a midday / afternoon sun keeps crisp ivory limestone
 * and only the golden hours warm the stone toward parchment.
 */
export function duskParchment(s: { night: number; sunY: number; hour: number }): number {
  const day = 1 - Math.min(1, Math.max(0, s.night));
  return (s.hour >= 12 ? 1 : 0) * day * (1 - smooth(s.sunY, DUSK_PARCHMENT_FULL, DUSK_PARCHMENT_TOP));
}

/** Key-shadow PCF taps on the woodblock surfaces: 8 (rotated Poisson) on High, 4 on Medium / Low / Lite. */
export function woodblockShadowTaps(tier: string | undefined, lite = false): 4 | 8 {
  return tier === "high" && !lite ? 8 : 4;
}

/** Surface value at full night (Law 4 deep velvet night: unlit stone sinks under the lit windows, fires and beam). */
export const WB_NIGHT_VALUE = 0.29;
/** Surface value under a full storm deck. */
export const WB_STORM_VALUE = 0.68;

/** The surfaces' print value (uWbValue) for the night share and the storm grade. */
export function woodblockValue(night: number, storm = 0): number {
  const n = Math.min(1, Math.max(0, night)), s = Math.min(1, Math.max(0, storm));
  return (1 - (1 - WB_NIGHT_VALUE) * n) * (1 - (1 - WB_STORM_VALUE) * s);
}

export type LinearMood = Record<keyof WoodblockMoodPalette, THREE.Color>;

/**
 * P1-A the mood blend's One Scarlet margin: every blended pigment runs through scarletGuard at this HSL saturation
 * ceiling, a hair under WB_SCARLET_GUARD.maxSaturation, so the 8-bit sRGB print of a guarded blend still clears the
 * One Warm-Hue rule after rounding. No authored plate pigment comes near it (they are passed through untouched).
 */
export const MOOD_BLEND_GUARD_SAT = WB_SCARLET_GUARD.maxSaturation - 0.008;

/** Every plate pigment in OKLab, computed once (blendMood's per-frame mix never re-parses a hex). */
const MOOD_OKLAB = Object.fromEntries(MOOD_KEYS.map((m) => [m, Object.fromEntries(PALETTE_KEYS.map((k) => [k, hexToOklab(WOODBLOCK_MOODS[m][k])]))])) as
  Record<MoodKey, Record<keyof WoodblockMoodPalette, [number, number, number]>>;
const blendLab: [number, number, number] = [0, 0, 0];
const blendLin: [number, number, number] = [0, 0, 0];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * P1-A the hour plates' blend (into `out` when given): weighted in OKLab, so a dusk → blue-hour → night change walks
 * through even lightness and hue instead of linear light's darkened, muddy midpoints, then each blended pigment back to
 * linear light through the One Scarlet guard (scarletGuard at MOOD_BLEND_GUARD_SAT): no in-between hour can print a
 * pigment the plates themselves may not. A single plate (weight 1) returns its own pigments.
 */
export function blendMood(weights: Partial<MoodWeights>, out?: LinearMood): LinearMood {
  const res = out ?? (Object.fromEntries(PALETTE_KEYS.map((k) => [k, new THREE.Color()])) as LinearMood);
  let sum = 0;
  for (const m of MOOD_KEYS) { const wt = weights[m] ?? 0; if (wt > 0) sum += wt; }
  for (const k of PALETTE_KEYS) {
    if (sum <= 0) { res[k].setRGB(0, 0, 0); continue; }
    blendLab[0] = blendLab[1] = blendLab[2] = 0;
    for (const m of MOOD_KEYS) {
      const wt = weights[m] ?? 0;
      if (wt <= 0) continue;
      const lab = MOOD_OKLAB[m][k];
      blendLab[0] += lab[0] * wt; blendLab[1] += lab[1] * wt; blendLab[2] += lab[2] * wt;
    }
    blendLab[0] /= sum; blendLab[1] /= sum; blendLab[2] /= sum;
    oklabToLinear(blendLab, blendLin);
    const g = scarletGuard([clamp01(blendLin[0]), clamp01(blendLin[1]), clamp01(blendLin[2])], MOOD_BLEND_GUARD_SAT);
    res[k].setRGB(g[0], g[1], g[2]);
  }
  return res;
}

/** DEWS aizuri-e saturation for the live band (CALM when unknown). */
export function aizuriSatFor(band: string | null | undefined): number {
  return band && Object.hasOwn(DEWS_AIZURI_SAT, band) ? DEWS_AIZURI_SAT[band as keyof typeof DEWS_AIZURI_SAT] : DEWS_AIZURI_SAT.CALM;
}

/**
 * Law 3 aizuri-e for the shown weather: the band's saturation, never above what the storm deck itself implies. The
 * storm grade (0..1, eased with the cloud cover) contracts smoothly toward WARNING, so a storm sky always prints in
 * Prussian indigo even while the band is unknown or a cover override (?cloud=) runs ahead of the reading.
 */
/** Time constant (s) of the aizuri-e saturation easing: a DEWS band change washes in like the cloud cover. */
export const AIZURI_EASE_S = 1.5;

/**
 * One frame of the aizuri-e easing: exponential toward `target` over AIZURI_EASE_S. Snaps on the first frame
 * (`current` not finite), on a non-positive or non-finite `dt` and under reduced motion.
 */
export function easeAizuriSat(current: number, target: number, dt: number, reduced = false): number {
  if (reduced || !Number.isFinite(current) || !(dt > 0) || !Number.isFinite(dt)) return target;
  return target + (current - target) * Math.exp(-dt / AIZURI_EASE_S);
}

export function aizuriSatForWeather(band: string | null | undefined, storm: number): number {
  const s = Math.min(1, Math.max(0, storm));
  return Math.min(aizuriSatFor(band), 1 - (1 - DEWS_AIZURI_SAT.WARNING) * s);
}

/** Dev only: ?dews= / ?weather=CALM|WATCH|ALERT|WARNING|DANGER pins the band before (or without) the weather service. */
export function devDewsBand(search: string | null = typeof location === "undefined" ? null : location.search): string | null {
  if (!import.meta.env.DEV || search === null) return null;
  const q = sceneParams(search);
  const band = (q.get("dews") ?? q.get("weather") ?? "").trim().toUpperCase();
  return Object.hasOwn(DEWS_AIZURI_SAT, band) ? band : null;
}

const FOLIAGE = /foliage|tree|pine|cypress|olive|palm|leaf|leaves|canopy|crown|papyrus|lotus|reed|grass|hedge|blossom|almond|pomegranate|vine|shrub|bush|niwaki/i;
const TERRAIN = /terrain|ground|cliff|crag|rock|sand|beach|shore|bluff|hill|land|soil|scree|terrace_ground/i;
const EMISSIVE = /lamp|lantern|window|glow|emissive|fire|brazier|beacon_glass/i;

/** Classification order: explicit userData.woodblock, then emissive, foliage, terrain names; everything else is arch. */
export function classifyWoodblockMesh(mesh: THREE.Object3D): WoodblockKind {
  const explicit = (mesh.userData?.woodblock ?? mesh.userData?.wb) as string | undefined;
  if (explicit === "arch" || explicit === "terrain" || explicit === "foliage" || explicit === "emissive") return explicit;
  const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
  const matName = Array.isArray(mat) ? mat.map((m) => m.name).join(" ") : mat?.name ?? "";
  const label = `${mesh.name} ${matName}`;
  const emissive = !Array.isArray(mat) && mat && (mat as THREE.MeshStandardMaterial).emissiveIntensity > 0
    && ((mat as THREE.MeshStandardMaterial).emissive?.getHex?.() ?? 0) !== 0;
  if (EMISSIVE.test(label) || emissive) return "emissive";
  if (FOLIAGE.test(label)) return "foliage";
  if (TERRAIN.test(label)) return "terrain";
  return "arch";
}

export function emissiveRoleOf(label: string): EmissiveRole {
  if (/window/i.test(label)) return "window";
  // Static merged civic lamps (incl. Burn corner torch-stands) ride the decorative lantern rung (<= 25% Law 4);
  // flow-driven Burn fire_core / grate_glow and Mint furnace_glow stay unmerged on glowMaterial.
  if (/lamp|lantern|civic-merged-hb_emissive/i.test(label)) return "lantern";
  if (/civic|data|fire|brazier|mint|burn/i.test(label)) return "civic";
  return "lantern";
}

export interface WoodblockSurfaceOptions {
  base?: THREE.Color | undefined;
  map?: THREE.Texture | null | undefined;
  alphaCut?: number | undefined;
  objectId?: number | undefined;
  role?: EmissiveRole | undefined;
  emissive?: THREE.Color | undefined;
  side?: THREE.Side | undefined;
  objectAttr?: boolean | undefined;
  /** The geometry carries the recovered kit pattern ids (WB_PATTERN_ATTR, see recoverPatternIds). */
  patternAttr?: boolean | undefined;
  /** Instanced HBVG flora (WB_VEG, hb_wb_foliage only): gust sway, seasons, per-instance tint and ink id. */
  veg?: boolean | undefined;
  /** Instanced HBGC ground cover (WB_GC, hb_wb_groundcover): see {@link WoodblockMaterials.groundCover}. */
  gc?: boolean | undefined;
  key?: string | undefined;
}

/** Name of the float vertex attribute that keeps a legacy kit mesh's pattern id once COLOR_0.a is reset to AO 1. */
export const WB_PATTERN_ATTR = "_wbpattern";

/**
 * Legacy hb_opaque / hb_kit meshes (the Blender Pharos, civic kit) store patternId / 16 in COLOR_0.a, not baked AO.
 * Moves the ids into WB_PATTERN_ATTR (so hb_wb_arch carves genuine dressed ashlar, boards, tiles…) and resets the
 * alpha to a clean AO of 1. Idempotent: a geometry already recovered (shared by several meshes) is left alone.
 * Returns true when the geometry carries the pattern attribute afterwards.
 */
export function recoverPatternIds(geometry: THREE.BufferGeometry): boolean {
  if (geometry.getAttribute(WB_PATTERN_ATTR)) return true;
  const col = geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
  if (!col || col.itemSize !== 4 || (col as unknown as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) return false;
  const arr = col.array as Float32Array | Uint8Array | Uint16Array;
  const one = col.normalized && arr instanceof Uint8Array ? 255
    : col.normalized && arr instanceof Uint16Array ? 65535 : 1;
  const ids = new Float32Array(col.count);
  for (let i = 0; i < col.count; i++) {
    ids[i] = Math.floor((arr[i * 4 + 3] / one) * 16 + 0.5);
    arr[i * 4 + 3] = one;
  }
  col.needsUpdate = true;
  geometry.setAttribute(WB_PATTERN_ATTR, new THREE.BufferAttribute(ids, 1));
  return true;
}

interface PoolLike { uPoolTex: THREE.IUniform<THREE.Texture>; uPoolBounds: THREE.IUniform<THREE.Vector4>; uLampFar: THREE.IUniform<number> }

export class WoodblockMaterials implements TierPreparationScope {
  readonly shared: WoodblockUniforms;
  /** The world uniforms only the WB_VEG flora reads (wind sway and the season), same objects as the kit's. */
  readonly vegUniforms: WoodblockUniforms;
  /**
   * P2-04 the world season (uFoliage, uSeasonPhase) every hb_wb_terrain and hb_wb_foliage program reads, the base
   * foliage program included (the baked hero niwaki take the year there and stay off WB_VEG).
   */
  readonly seasonUniforms: WoodblockUniforms;
  /** The WB_GC ground cover's own uniforms: the seasonal wildflower scale (GroundCoverSystem writes it). */
  readonly gcUniforms: { uWbFlowerScale: THREE.IUniform<number> } = { uWbFlowerScale: { value: 1 } };
  private readonly mood = blendMood({ noon: 1 });
  private readonly materials = new Map<string, THREE.ShaderMaterial>();
  private lite = false;
  private preparationLite: boolean | null = null;
  private materialGeneration = 0;
  private readonly devBand = devDewsBand();
  /** The eased aizuri-e saturation (NaN until the first frame) and the world time it was last eased at. */
  private aizuriSat = NaN;
  private aizuriTime = NaN;
  /** Whether the motion gate has seen a frame (the first one snaps to the reader's preference, never fades in). */
  private motionSeen = false;
  /** The live beam uniforms every program reads (bound once, by reference, on the first update). */
  private beam: BeamUniforms | null = null;

  /** The unlit lamp pool, when no real one was passed in. */
  private readonly ownPool: THREE.DataTexture | undefined;

  constructor(world: WorldUniforms, pool?: PoolLike) {
    if (!pool) this.ownPool = Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { needsUpdate: true });
    const black = pool?.uPoolTex ?? { value: this.ownPool! };
    this.shared = {
      uSunDir: world.uSunDir,
      uNight: world.uNight,
      uWindowGlow: world.uWindowGlow,
      uTime: world.uTime,
      // D3-04 one horizon: the dome's own horizon haze pigment (SkySystem publishes it from the mood blend and the
      // storm grade), the same air the v3 sea dissolves into (world uHaze = this ÷ exposure on v3)
      uWbHaze: woodblockGlobals.uWbHorizonHaze,
      // Decision #8: the strike's sheet-lightning flash and the fill light SkySystem turns toward it
      uLightning: world.uLightning,
      uWbFlashDir: world.uFillDir,
      uWbInkShadow: { value: this.mood.inkShadow },
      uWbCoolShadow: { value: this.mood.coolShadow },
      uWbSunTint: { value: this.mood.sunPlaneTint },
      uWbPaperHi: { value: this.mood.paperHighlight },
      uWbRim: { value: new THREE.Color("#ffe7ab") },
      uWbValue: { value: 1 },
      uWbDusk: { value: 0 },
      uWbFog: { value: 0.0004 },
      uPoolTex: black,
      uPoolBounds: pool?.uPoolBounds ?? { value: new THREE.Vector4(0, 0, 0, 0) },
      uLampFar: pool?.uLampFar ?? { value: 1 },
      uWbShadow: { value: NO_SHADOW },
      uWbShadowMat: { value: new THREE.Matrix4() },
      uWbShadowP: { value: new THREE.Vector4(0, 0.0005, 0, 1) },
      uWbShadowK: { value: new THREE.Vector4(0.2, 4, 0, 0) },
      ...cloudShadowUniforms,
      ...lampWaveUniforms,
      ...woodblockGlobals,
      // P1-A the Pharos beam's light (BEAM_LIGHT_GLSL): unlit placeholders until update() binds the live BeamUniforms
      ...beamLightUniforms(unlitBeam()),
      uBeamCol: { value: new THREE.Color(0, 0, 0) },
    };
    this.vegUniforms = {
      uSwayWind: world.uWindVec, uSwayTime: world.uTime, uFoliage: world.uFoliage, uSeasonPhase: world.uSeasonPhase, ...swayUniforms,
    };
    this.seasonUniforms = { uFoliage: world.uFoliage, uSeasonPhase: world.uSeasonPhase };
  }

  get isLite(): boolean { return this.lite; }
  /** Membership/feature revision of the cached program set (tier scopes never change it). */
  get generation(): number { return this.materialGeneration; }

  /** A woodblock program for one source material on one object (cached; per-material uniforms only differ). */
  surface(kind: WoodblockKind, opts: WoodblockSurfaceOptions = {}): THREE.ShaderMaterial {
    // P1-13: a window always prints WB_WINDOW_TINT (never the GLB's own emissive or the cream fallback)
    const emissive = kind === "emissive"
      ? { color: opts.role === "window" ? new THREE.Color(WB_WINDOW_TINT) : opts.emissive ?? new THREE.Color("#ffd9a0"), role: opts.role ?? "lantern" as const }
      : undefined;
    // full linear components: a hex string clamps HDR colours and merges near ones into one cached material
    const rgb = (c: THREE.Color | undefined): string => (c ? `${c.r},${c.g},${c.b}` : "-");
    const key = `${kind}|${opts.key ?? ""}|${rgb(opts.base)}|${opts.map?.uuid ?? "-"}|${opts.alphaCut ?? "-"}|${opts.objectId ?? (opts.gc ? WOODBLOCK_OBJECT_IDS.groundcover : 0)}|${emissive ? `${emissive.role}:${rgb(emissive.color)}` : opts.role ?? "-"}|${opts.side ?? "-"}|${opts.objectAttr ? 1 : 0}|${opts.patternAttr ? 1 : 0}|${opts.veg ? 1 : 0}|${opts.gc ? 1 : 0}`;
    let m = this.materials.get(key);
    if (!m) {
      m = createWoodblockSurface({
        kind, shared: this.shared, base: opts.base, map: opts.map ?? null, alphaCut: opts.alphaCut, objectId: opts.objectId,
        emissive, lite: this.lite, side: opts.side, objectAttr: opts.objectAttr, patternAttr: opts.patternAttr,
        // hb_wb_terrain shares the world season (uFoliage) for its winter lawns
        veg: opts.veg || opts.gc || kind === "terrain" ? this.vegUniforms : undefined,
        gc: opts.gc ? this.gcUniforms : undefined,
        // P2-04: every terrain and foliage program reads the season (never `veg` for a plain crown: no WB_VEG for them)
        season: kind === "terrain" || kind === "foliage" ? this.seasonUniforms : undefined,
      });
      this.attachPreparation(m);
      this.materials.set(key, m);
      this.materialGeneration++;
    }
    return m;
  }

  /**
   * P1-A binds the live beam uniforms (BeamSystem / LighthouseSystem write them) BY REFERENCE into the shared map and every
   * program already built, so the swath's angle never lags a frame behind the shaft. Idempotent.
   */
  bindBeam(bu: BeamUniforms): void {
    if (this.beam === bu) return;
    this.beam = bu;
    const live: WoodblockUniforms = { ...beamLightUniforms(bu), uBeamCol: bu.uBeamCol };
    Object.assign(this.shared, live);
    for (const m of this.materials.values()) for (const k of Object.keys(live)) if (k in m.uniforms) m.uniforms[k] = live[k]!;
  }

  /** Clone-local target defines and a scoped cache key; live material defines/versions stay untouched. */
  private attachPreparation(material: THREE.ShaderMaterial): void {
    (material as unknown as Record<PropertyKey, unknown>)[PREPARATION_DEFINES] = () => this.variantDefines(material);
    material.customProgramCacheKey = () => `${material.name}_v1_${Object.keys(this.variantDefines(material)).sort().join(".")}`;
  }

  private targetLite(): boolean { return this.preparationLite ?? this.lite; }

  private variantDefines(material: THREE.ShaderMaterial): Record<string, string> {
    const defines = { ...(material.defines as Record<string, string>) };
    if (this.targetLite()) defines.HB_LITE = ""; else delete defines.HB_LITE;
    return defines;
  }

  /**
   * The one hb_wb_groundcover program every ground-cover archetype draws with (WB_GC over hb_wb_foliage): MRT colour +
   * thin silhouette ink, the HBGC instance frame, gust sway, shin-hanga seasons and the Law 4 night clamp. Shared: the
   * owner (GroundCoverSystem) never disposes it; HB_LITE follows setLite() like every other woodblock program.
   */
  groundCover(): THREE.ShaderMaterial {
    return this.surface("foliage", { gc: true, key: "groundcover", side: THREE.DoubleSide });
  }

  /**
   * Assigns woodblock programs across a loaded cell. Returns the number of meshes converted. Converted meshes leave
   * the legacy StaticDepthRegistry; `preserveCastShadow` keeps an explicit castShadow = false opt-out (emissive
   * meshes never cast).
   */
  apply(root: THREE.Object3D, opts?: { legacyColors?: boolean; preserveCastShadow?: boolean }): number {
    let n = 0;
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const kind = classifyWoodblockMesh(mesh);
      const src = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial | undefined;
      const label = `${mesh.name} ${src?.name ?? ""}`;
      if (opts?.legacyColors && mesh.geometry) {
        const col = mesh.geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
        if (src?.name === "hb_window" || (kind === "emissive" && /window/i.test(label))) {
          // Legacy hb_window stores (lit, warmth, paneId) in COLOR_0, not sRGB pigment.
          if (col) mesh.geometry.deleteAttribute("color");
        } else if (col && col.itemSize === 4) {
          // Legacy hb_opaque/hb_kit stores patternId/16 in COLOR_0.a, not baked AO: keep the ids, reset the AO
          recoverPatternIds(mesh.geometry);
        }
      }
      const objectId = woodblockObjectId(objectNameOf(mesh));
      const alphaCut = src?.alphaTest ? src.alphaTest : kind === "foliage" && src?.map && src.transparent ? 0.5 : undefined;
      const windowBase = opts?.legacyColors && (src?.name === "hb_window" || (kind === "emissive" && /window/i.test(label)))
        ? new THREE.Color("#2a3a4c") : src?.color;
      const role = kind === "emissive" ? emissiveRoleOf(label) : undefined;
      // P1-13: every connected piece of a window mesh is one pane (hbWin / hbWinC): its own warmth and brightness
      if (role === "window" && mesh.geometry?.getAttribute?.("position")) prepareWindowGeometry(mesh.geometry);
      const material = this.surface(kind, {
        base: windowBase, map: src?.map ?? null, alphaCut, objectId, role,
        // P1-13: role "window" overrides a non-zero GLB emissive, so WB_WINDOW_TINT (and its pane jitter) runs
        emissive: kind === "emissive" && role !== "window" && src?.emissive && src.emissive.getHex() !== 0 ? src.emissive : undefined,
        side: kind === "foliage" ? THREE.DoubleSide : src?.side,
        objectAttr: !!mesh.geometry?.getAttribute?.("_objectid"),
        patternAttr: kind === "arch" && !!mesh.geometry?.getAttribute?.(WB_PATTERN_ATTR),
      });
      // (the GLB's own materials stay with the AssetStore that owns the imported buffers)
      mesh.material = material;
      removeStaticDepth(mesh);
      mesh.castShadow = opts?.preserveCastShadow ? kind !== "emissive" && mesh.castShadow : kind !== "emissive";
      mesh.receiveShadow = false;   // the woodblock programs sample the key shadow themselves
      n++;
    });
    return n;
  }

  /** Low tier: colour attachment only (HB_LITE), single-pass shading. True when the variant changed. */
  setLite(lite: boolean): boolean {
    if (this.lite === lite) return false;
    this.lite = lite;
    for (const m of this.materials.values()) {
      const d = { ...m.defines };
      if (lite) d.HB_LITE = ""; else delete d.HB_LITE;
      m.defines = d;
      m.needsUpdate = true;
    }
    return true;
  }

  /**
   * Synchronously select a target tier variant for program preparation without touching live materials or
   * bumping this generation (defines and cache keys are derived clone-locally during the scope).
   */
  preparationScope(lite: boolean): () => void {
    const previous = this.preparationLite;
    this.preparationLite = lite;
    return () => { this.preparationLite = previous; };
  }

  /**
   * Per-frame: mood blend, key shadow binding, DEWS aizuri-e, stale/storm value. `dt` (s) defaults to the advance of the
   * world clock (uTime) since the last call.
   */
  update(ctx: EngineContext, dt?: number): void {
    const W = ctx.uniforms;
    const sky = ctx.services.get("sky");
    const cover = sky?.shared.uWeatherSea.value.x ?? 0;
    const storm = stormOf(cover);
    const stale = ctx.services.get("readings")?.fog ?? 0;
    const night = W.uNight.value;
    const weights = moodWeights({ night, sunY: W.uSunDir.value.y, hour: ctx.timeOfDay.hour, storm, stale });
    blendMood(weights, this.mood);
    // P1-A publish the hour plate to the press (keyline ink, suyari) and the contact shadows' cool tint
    Object.assign(woodblockMood.weights, weights);
    woodblockMood.stale = stale;
    woodblockMood.uWbCoolShadow.value.copy(this.mood.coolShadow);
    this.shared.uWbValue.value = woodblockValue(night, storm);
    this.shared.uWbDusk.value = duskParchment({ night, sunY: W.uSunDir.value.y, hour: ctx.timeOfDay.hour });
    this.shared.uWbFog.value = Math.max(0.00012, W.uFogDensity.value * 0.55);
    // the band's saturation eases in (a DEWS change never snaps the whole print from one hour to the next)
    const target = aizuriSatForWeather(ctx.services.get("weather")?.band ?? this.devBand, storm);
    const now = W.uTime.value;
    const step = dt ?? (Number.isFinite(this.aizuriTime) ? Math.min(0.1, now - this.aizuriTime) : 0);
    this.aizuriTime = now;
    const reduced = ctx.services.get("motion")?.reduced ?? false;
    this.aizuriSat = easeAizuriSat(this.aizuriSat, target, step, reduced);
    woodblockGlobals.uAizuriSat.value = this.aizuriSat;
    // P1-A the motion gate eases (a reduced-motion change fades the kira-zuri twinkle, never snaps it) and the kira clock
    // advances only by it, so the mica's phase freezes where it stands
    const motion = woodblockGlobals.uWbMotion;
    motion.value = this.motionSeen ? easeMotion(motion.value, reduced ? 0 : 1, step) : reduced ? 0 : 1;   // the first frame snaps
    this.motionSeen = true;
    woodblockGlobals.uWbKiraT.value = (woodblockGlobals.uWbKiraT.value + Math.max(0, step) * motion.value) % KIRA_CLOCK_WRAP;
    this.bindBeam(getBeamUniforms(ctx));
    const sun = ctx.services.get("sun");
    const map = sun?.key.shadow.map?.depthTexture ?? null;
    const p = this.shared.uWbShadowP.value as THREE.Vector4;
    if (sun && map) {
      this.shared.uWbShadow.value = map;
      // by reference: SunRig.finalize (scene.onBeforeRender) and three's shadow pass update it after this, before the draw
      this.shared.uWbShadowMat.value = sun.key.shadow.matrix;
      p.set(1, (sun.key.shadow.radius * 0.8) / Math.max(1, sun.key.shadow.mapSize.x), 0, sun.key.shadow.intensity);
      // bounded receiver bias from the fit's world texel; 8-tap rotated Poisson on High, 4-tap on Medium / Lite; and
      // the D3-03 shadow-distance fade (camera distance where the key shadow starts / ends fading out)
      (this.shared.uWbShadowK.value as THREE.Vector4).set(
        sun.shadowTexelWorld, woodblockShadowTaps(ctx.services.get("quality")?.settings.tier, this.lite), sun.shadowFade.start, sun.shadowFade.end);
    } else {
      this.shared.uWbShadow.value = NO_SHADOW;
      p.x = 0;
    }
  }

  get programs(): readonly THREE.ShaderMaterial[] { return [...this.materials.values()]; }

  /** Evict and dispose a single dedicated surface material (e.g. TideStone / Nilometer) without leaving stale cache entries. */
  release(mat: THREE.ShaderMaterial | null | undefined): void {
    if (!mat) return;
    for (const [k, v] of this.materials) {
      if (v === mat) {
        this.materials.delete(k);
        this.materialGeneration++;
        break;
      }
    }
    mat.dispose();
  }

  dispose(): void {
    if (this.materials.size) this.materialGeneration++;
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
    this.ownPool?.dispose();
    // P1-A the press is gone: its hour plate stops reaching the contact shadows and the post (a v2 harbour keeps grey)
    Object.assign(woodblockMood.weights, { dawn: 0, noon: 1, dusk: 0, blueHour: 0, night: 0, storm: 0, stale: 0 });
    woodblockMood.stale = 0;
    woodblockMood.uWbCoolShadow.value.setRGB(1, 1, 1);
  }
}

/** Unlit beam uniforms (the getBeamUniforms defaults: the lantern parked below the world, no light). */
function unlitBeam(): BeamUniforms {
  return {
    uBeamPos: { value: new THREE.Vector3(0, -1000, 0) }, uBeamAngle: { value: 0 }, uBeamCol: { value: new THREE.Color(0, 0, 0) },
    uBeamShape: { value: new THREE.Vector4(520, 0.07, 0.03, 0) }, uBeamFall: { value: new THREE.Vector4(100, 2.3, 0.05, 0) },
    uBeamLight: { value: new THREE.Color(0, 0, 0) }, uBeamSun: { value: new THREE.Vector4(0, 0, 0, 120) },
    uPharosFire: { value: new THREE.Vector4(0, 0, 0, 0) }, uPharosAxis: { value: new THREE.Vector4(0, -1000, 0, 0) },
  };
}

/**
 * P1-A time constant (s) of the motion gate (uWbMotion) and the kira clock's wrap (s): a whole number of twinkle periods
 * (2π / WB_KIRA.rate), so the float stays precise and the wrap never jumps the sparkle's phase.
 */
export const MOTION_EASE_S = 0.6;
export const KIRA_CLOCK_WRAP = ((2 * Math.PI) / WB_KIRA.rate) * 840;
/** One frame of the motion gate: exponential toward `target` over MOTION_EASE_S (snaps on a non-finite or idle step). */
export function easeMotion(current: number, target: number, dt: number): number {
  if (!Number.isFinite(current) || !(dt > 0) || !Number.isFinite(dt)) return Number.isFinite(current) ? current : target;
  return target + (current - target) * Math.exp(-dt / MOTION_EASE_S);
}

/** The nearest named ancestor below the cell root: one ink object per authored building/crag/grove. */
function objectNameOf(mesh: THREE.Object3D): string {
  let o: THREE.Object3D | null = mesh;
  while (o && o.parent && o.parent.parent && !o.userData?.objectRoot) o = o.parent;
  return o?.name || mesh.name || mesh.uuid;
}
