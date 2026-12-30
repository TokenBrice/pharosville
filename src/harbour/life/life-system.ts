import * as THREE from "three";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { QualityService, QualityTier } from "../engine/quality";
import { ensureMotionService, type MotionService } from "../engine/motion";
import { getHarbourMaterials } from "../world/materials";
import { chainedKitMaterial } from "./figure-kit";
import { dolphinForce, Dolphins } from "./dolphins";
import { Gulls, type BirdSlot } from "./gulls";
import { freshCalmReading, KigoDrift, kigoCalm, kigoSites } from "./kigo-drift";
import { lagoonFrom, type KoiLagoon, type KoiRipple } from "./koi";
import { rng } from "./rng";
import { KoiLagoonSurface } from "../world/koi-lagoon";
import { hydrologyUniforms, waterfallFlow } from "../world/waterfalls";
import { drySeasonAt } from "../world/ground-year";
import { shoalsDisc } from "../world/archipelago-system";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { toroSiteFrom, ToroNagashi, TORO_GLOW } from "../fleet/toro-nagashi";
import { worldToday } from "../model/anniversary";
import { almanacDateKey, watchAlmanac, type WatchAlmanac } from "../model/almanac";
import { toroPlan, WashiStrips, type ToroPlan } from "./toro-nagashi";
import { lampKindledAt } from "../lights/lamp-wave";
import { stormOf } from "../weather/director";
import type { HarbourLayout } from "../layout/types";

/**
 * Phase 4 v3 ARCHIPELAGO LIFE: the archipelago has no walkways.json (v2-only), so its life is placed from the layout
 * alone. P3-02: the birds out per quality tier (high / medium / low), never more than 6 at once (W3-01 M10): the first
 * ARCHIPELAGO_GULLS[tier] slots of archipelagoCast, the whole sky's one bird budget (Gulls `maxShown`; the woodblock
 * sky dome paints no seabirds of its own).
 */
export const ARCHIPELAGO_GULLS: Record<QualityTier, number> = { high: 6, medium: 5, low: 3 };
/** P3-02 the kite's thermal over the Pharos foot (m): above the tower's top, so no wheel ever crosses it. */
export const V3_KITE_ABOVE = 100;
/** P3-02 the wild geese: at most one passage per this many seconds (autumn / winter, by day or dusk), their heading. */
export const GEESE_EVERY_S = 720;
const GEESE_HEADING = -2.36;
/**
 * Pharos wheel: its centre east (+x) and south (+z, toward the landing camera) of the tower axis, and its height (m):
 * beside the tower, under the lantern gallery. 92 m off the axis, no wheel (≤ 48 m, ±15 m jitter) reaches the tower,
 * and the gulls' transits west to the cove's hulks pass south of the crag.
 */
export const V3_PHAROS_WHEEL: readonly [number, number, number] = [60, 58, 70];
/** The Red Passage's open water the dolphins roll in (x, z bounds; kept clear of the islands and the Heptastadion). */
export const V3_DOLPHIN_WATER = { x0: -44, x1: 30, z0: -118, z1: 18 } as const;
/** How often (s) the lanterns re-read today's anniversaries. */
const TORO_RECHECK_S = 20;

/** The v3 gull wheels (x, y, z) from the layout: beside the Pharos, over the Red Passage, over the Stroll Garden. */
export function archipelagoGullCircles(layout: Pick<HarbourLayout, "pharos" | "landmarks" | "islands" | "seaZones">): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const pharos = layout.pharos?.position ?? layout.landmarks.find((l) => l.id === "pharos")?.position;
  if (pharos) out.push(new THREE.Vector3(pharos[0] + V3_PHAROS_WHEEL[0], V3_PHAROS_WHEEL[1], pharos[2] + V3_PHAROS_WHEEL[2]));
  const passage = layout.seaZones?.find((z) => z.id === "passage")?.labelAnchor;
  if (passage) out.push(new THREE.Vector3(passage[0] + 2, 26, passage[1] + 10));
  const garden = layout.islands?.find((i) => i.id === "stroll-garden");
  if (garden) out.push(new THREE.Vector3(garden.center[0] + 48, 24, garden.center[1] + 16));
  if (!out.length) out.push(new THREE.Vector3(0, 30, 0));
  return out;
}

/**
 * P3-02 the archipelago's cast, in priority order (a tier draws the first ARCHIPELAGO_GULLS[tier]): the black kite's
 * thermal high beside the Pharos, the egret wading at the Koi Lagoon's east edge, a plover wheel over the lagoon (clear
 * of the garden fall), the wild geese's V-pair crossing over the Shoals, a second plover wheel over the Shoals.
 */
export function archipelagoCast(layout: HarbourLayout): BirdSlot[] {
  const sea = layout.seaLevel ?? 0, V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const wheel = archipelagoGullCircles(layout)[0]!;
  const hole = layout.islands?.find((i) => i.id === "stroll-garden")?.land[0]?.holes[0];
  const L = hole ? lagoonFrom(hole, sea) : null;
  const [sx, sz] = shoalsDisc(layout);
  const shoal = V(sx, sea + 2.8, sz);
  return [
    { role: "tobi", at: V(wheel.x, (layout.pharos?.position[1] ?? 0) + V3_KITE_ABOVE, wheel.z) },
    { role: "sagi", at: L ? V(L.x + L.rx * 0.8, sea + 0.5, L.z) : shoal.clone().setY(sea + 0.5) },
    { role: "chidori", at: L ? V(L.x + 5, sea + 2.2, L.z) : shoal },
    { role: "kari", at: V(sx, sea + 72, sz) },
    { role: "kari", at: V(sx, sea + 72, sz) },
    { role: "chidori", at: shoal },
  ];
}

/** The tōrō-nagashi the ambience layer listens to: how many are adrift, their drift clock and each one's release (s). */
export interface ToroDriftState {
  readonly count: number;
  readonly clock: number;
  readonly releasedAtSec: readonly number[];
}

/** 'life' service: the wind the life layer is showing and its decorative moments (read by the ambience layer). */
export interface LifeService {
  /** 0..1 (DEWS wind via the sky) */
  readonly wind: number;
  /** downwind unit vector (x, z) */
  readonly windTo: readonly [number, number];
  /** the Koi Lagoon's live koi-kiss rings (at most two; t0 on the lagoon's swim clock, held under reduced motion) */
  readonly koiRipples?: readonly KoiRipple[];
  /** the cove's anniversary lanterns: how many drift, a monotonic recheck clock, and whether the model was read yet */
  readonly toro?: { readonly count: number; readonly clock: number; readonly checked: boolean };
  /** Wreck Cove's tōrō-nagashi visual drift clock and per-lantern release times, kept separate from the recheck clock */
  readonly toroDrift?: ToroDriftState | undefined;
  /** P2-B today's plan for the cove: exact-date anniversaries grouped by date (lit tōrō), month-only wrecks (washi) */
  readonly toroPlan?: ToroPlan | null;
  /** P2-B THE WATCH ALMANAC: the day's deterministic, date-seeded almanac (season, moon, tides, kigo, remembrances) */
  readonly almanac?: WatchAlmanac | null;
}

const NO_RIPPLES: readonly KoiRipple[] = [];

/**
 * The woodblock sea's optional lagoon hook (OceanService.setKoiLagoon): inside the footprint the sea discards its own
 * fragment, so the flat KoiLagoonSurface is never pierced by a damped crest. Optional: called structurally.
 */
type KoiLagoonSea = { setKoiLagoon?: (lagoon: KoiLagoon | null) => void };

/** The first waterfall whose plunge lands inside the lagoon (its foam rings are the lagoon's to print). */
export function lagoonPlunge(lagoon: KoiLagoon, falls: HarbourLayout["waterfalls"]): [number, number] | null {
  for (const f of falls ?? []) {
    const [x, , z] = f.bottom;
    if (Math.hypot((x - lagoon.x) / lagoon.rx, (z - lagoon.z) / lagoon.rz) < 1) return [x, z];
  }
  return null;
}

/**
 * LIFE — the declared-decorative inhabitants of the archipelago: the kite, egret, plovers and wild geese (P3-02),
 * dolphins in the Red Passage, the printed koi of the Koi Lagoon's still-water disc, the season's kigo drift and the
 * kasumi (P3-01), and tōrō-nagashi lanterns in Wreck Cove on an anniversary. Nothing here carries or implies data (the
 * drift's petals, hotaru and leaves show only on a current CALM reading). Honours reduced motion and the tier.
 */
export class LifeSystem implements WorldSystem {
  readonly name = "life";
  private gulls: Gulls | null = null;
  /** The window glow this frame, for the roost wave's cue (one bound closure, no per-frame allocation). */
  private windowGlow = 0;
  private readonly settleAt = (x: number, z: number): number => lampKindledAt(x, z, this.windowGlow);
  private dolphins: Dolphins | null = null;
  /** P3-01 the season's drift and the one kasumi owner (one Pass-B draw) */
  private kigo: KigoDrift | null = null;
  private readonly unregPrep: Array<() => void> = [];
  /** P3-02 seconds to the next look for the wild geese's passage */
  private geeseWait = 60 + rng(7)() * 120;
  private motion: MotionService | null = null;
  private quality: QualityService | null = null;
  readonly group = new THREE.Group();
  /** `?life=0` hides the layer (A/B captures). */
  private readonly enabled = new URLSearchParams(location.search).get("life") !== "0";
  private readonly windTo: [number, number] = [0.84, -0.54];
  private wind = 0.35;
  private covePerched = false;
  /** Phase 4: the archipelago's life (gulls, Red Passage dolphins, the lagoon's koi, the cove's lanterns) */
  private initialized = false;
  private lagoon: KoiLagoonSurface | null = null;
  private removeLagoonScope: (() => void) | null = null;
  private toro: ToroNagashi | null = null;
  /** the tōrō's Pass-B reflection, mounted as this group's own child (never under the MRT-hidden lantern mesh) */
  private toroReflect: THREE.Object3D | null = null;
  /** the ocean told to step aside inside the lagoon's footprint (cleared on dispose) */
  private lagoonSea: KoiLagoonSea | null = null;
  private toroWait = 0;
  /** The height fields the drift and the lanterns ride, read through one bound function each. */
  private ground: { heightAt(x: number, z: number): number } | null = null;
  private ocean: { heightAt(x: number, z: number): number } | null = null;
  private readonly groundAt = (x: number, z: number): number => this.ground!.heightAt(x, z);
  private readonly seaAt = (x: number, z: number): number => this.ocean!.heightAt(x, z);
  /** The cove's hulks the lanterns keep clear of, re-read when the cove lays a new list. */
  private keepFrom: readonly unknown[] | null = null;
  private keep: Array<readonly [number, number, number]> = [];
  /** P2-B the cove's unprinted washi strips (month-only wrecks) and today's plan */
  private washi: WashiStrips | null = null;
  private plan: ToroPlan | null = null;
  /** P2-B the almanac, re-struck when the day or the wrecks change */
  private almanac: WatchAlmanac | null = null;
  private almanacKey = "";
  private almanacWrecks: unknown = null;
  private model: { readings?: { wrecks?: ReadonlyArray<{ id: string; symbol: string; name: string; deathDate: string }> } } | null = null;
  private readonly toroState = { count: 0, clock: 0, checked: false };
  /** dev `?toro=1`: preview the anniversary lanterns without faking a death date */
  private readonly toroPreview = import.meta.env.DEV && new URLSearchParams(location.search).get("toro") === "1";

  async init(ctx: EngineContext): Promise<void> {
    this.group.name = "life";
    const svc: LifeService = {
      get wind() { return sys.wind; },
      get windTo() { return sys.windTo; },
      get koiRipples() { return sys.lagoon?.ripples ?? NO_RIPPLES; },
      get toro() { return sys.toroState; },
      get toroDrift() { return sys.toroDriftState(); },
      get toroPlan() { return sys.plan; },
      get almanac() { return sys.almanacNow(); },
    };
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the service getters read live state
    const sys = this;
    ctx.services.set("life", svc);
    if (!this.enabled) return;
    const layout = ctx.services.get("layout");
    if (!layout) return;
    this.initArchipelago(ctx, layout);
  }

  /** v3 ARCHIPELAGO LIFE: gulls, Red Passage dolphins, the Koi Lagoon's koi and the cove's tōrō-nagashi. */
  private initArchipelago(ctx: EngineContext, layout: HarbourLayout): void {
    this.initialized = true;
    const mats = getHarbourMaterials(ctx);
    this.motion = ensureMotionService(ctx);
    this.quality = ctx.services.get("quality") ?? null;
    const sea = layout.seaLevel ?? 0;
    const ocean = ctx.services.get("ocean");

    // P3-02 the birds: the kite, the egret, the plovers and the geese (<= 6 out at once, in the one gull draw)
    const perches = (layout.lights ?? []).filter((l) => l.kind === "pierhead").map((l) => new THREE.Vector3(l.position[0], l.position[1] + 0.42, l.position[2]));
    this.gulls = new Gulls({ circles: archipelagoGullCircles(layout), perches, cast: archipelagoCast(layout), maxShown: ARCHIPELAGO_GULLS.high }, mats, ARCHIPELAGO_GULLS.high);
    this.gulls.busy = import.meta.env.DEV && new URLSearchParams(location.search).get("gulls") === "busy";
    this.group.add(this.gulls.mesh);

    // dolphins: now and then a pod rolls through the Red Passage's open water, clear of every coast and the bridge piers
    const W = V3_DOLPHIN_WATER;
    this.dolphins = new Dolphins({
      x: (W.x0 + W.x1) / 2, z: (W.z0 + W.z1) / 2, r: Math.min(W.x1 - W.x0, W.z1 - W.z0) / 2,
      clear: (x, z) => x > W.x0 && x < W.x1 && z > W.z0 && z < W.z1 && (!ocean || ocean.coastAt(x, z) > 14),
    }, mats, dolphinForce(new URLSearchParams(location.search).get("dolphins"), import.meta.env.DEV));
    this.group.add(this.dolphins.mesh);

    // the Koi Lagoon (the garden island's hole in the coast): one opaque printed still-water disc with its eight koi,
    // their floor shadows and rings, flat at sea level + its lift (P2-02); the sea discards inside its footprint (the
    // ocean's optional setKoiLagoon), and its HB_LITE program follows the tier
    const hole = layout.islands?.find((i) => i.id === "stroll-garden")?.land[0]?.holes[0];
    const lagoon = hole ? lagoonFrom(hole, sea) : null;
    if (lagoon) {
      const u = ctx.uniforms;
      this.lagoon = new KoiLagoonSurface(lagoon, {
        world: { uNight: u.uNight, uSunDir: u.uSunDir },
        plunge: lagoonPlunge(lagoon, layout.waterfalls), lite: this.quality?.tier === "low",
      });
      this.group.add(this.lagoon.mesh);
      this.lagoonSea = (ocean as KoiLagoonSea | undefined) ?? null;
      this.lagoonSea?.setKoiLagoon?.(lagoon);
      const scopes = ctx.tierScopes, surface = this.lagoon;
      if (scopes) { scopes.add(surface); this.removeLagoonScope = () => { scopes.delete(surface); }; }
    }

    // tōrō-nagashi: lanterns adrift on Wreck Cove's water (its bay inside the horns) on a dead coin's anniversary
    // (hidden, count 0, otherwise)
    const cove = layout.zones?.wreckCove;
    const site = toroSiteFrom(cove?.bay ?? cove?.polygon ?? [], sea);
    if (site) {
      if (ocean) site.clear = (x, z) => ocean.coastAt(x, z) > 2;
      this.toro = new ToroNagashi(site, (hooks) => chainedKitMaterial(mats, "toro", hooks));
      this.group.add(this.toro.mesh);
      // its Pass-B reflection is a direct sibling under this group: Pass B hides the MRT lantern mesh, and a child of
      // it would be skipped with it (split-pass safe)
      const toroReflect = (this.toro as { reflectMesh?: THREE.Object3D }).reflectMesh;
      if (toroReflect) { this.group.add(toroReflect); this.toroReflect = toroReflect; }
      // P2-B the unprinted washi strips for wrecks whose record holds only a month (never a lit lantern)
      this.washi = new WashiStrips(site);
      this.group.add(this.washi.mesh);
    }

    // P3-01 kigo drift: petals, hotaru, leaves and the kasumi cards in one Pass-B draw, its program prepared in idle turns
    this.kigo = new KigoDrift(kigoSites(layout));
    this.group.add(this.kigo.mesh);
    const prep = ctx.services.get("preparation");
    if (prep) for (const entry of this.kigo.preparationEntries()) this.unregPrep.push(prep.register(entry));
    ctx.scene.add(this.group);
  }

  /**
   * P3-01: the drift's frame: the strict calm gate (the shown AND the raw current CALM reading, current stress, no fog,
   * motion), the season service's dominant winter and the world it reads.
   */
  private updateKigo(dt: number, ctx: EngineContext, moving: boolean, night: number): void {
    const weather = ctx.services.get("weather"), readings = ctx.services.get("readings"), ground = this.ground = ctx.services.get("ground") ?? null;
    const model = ctx.services.get("model"), season = ctx.services.get("season");
    const cover = ctx.services.get("sky")?.shared.uWeatherSea.value.x ?? 0;
    this.kigo!.update(dt, {
      tier: this.quality?.tier ?? "high", moving, night, wind: this.wind, windTo: this.windTo,
      calm: kigoCalm({
        level: weather?.state.level, band: weather?.state.band, reading: model?.readings?.weather,
        stress: model?.truth?.stress?.state, fog: readings?.fog, reduced: !moving,
      }),
      season: season?.weights ?? null, winter: season ? season.season === "winter" : undefined, fog: readings?.fog ?? 0,
      storm: stormOf(cover), atlasMix: woodblockGlobals.uAtlasMix.value,
      viewH: ctx.renderer?.domElement?.height, heightAt: ground ? this.groundAt : undefined,
      flow: hydrologyUniforms.uFlow.value,
    });
  }

  /** P3-02: now and then (>= GEESE_EVERY_S apart) the wild geese cross on autumn / winter passage, by day or dusk. */
  private updateGeese(dt: number, ctx: EngineContext, night: number): void {
    if ((this.geeseWait -= dt) > 0 || !this.gulls) return;
    const w = ctx.services.get("season")?.weights;
    if (w && w[2] + w[3] > 0.35 && night < 0.75) {
      this.gulls.passGeese(GEESE_HEADING);
      this.geeseWait = this.gulls.busy ? 120 : GEESE_EVERY_S;
    } else this.geeseWait = 60;
  }

  /**
   * The tōrō-nagashi as the ambience layer reads them. The drift clock and the release times are read structurally so
   * this compiles before and after the lanterns expose them (fallbacks: the private drift clock, no releases).
   */
  /** The day's Watch Almanac (deterministic from the date and the recorded wrecks), struck once a day. */
  private almanacNow(): WatchAlmanac | null {
    const today = worldToday(), key = almanacDateKey(today);
    const wrecks = this.model?.readings?.wrecks ?? null;
    if (key !== this.almanacKey || wrecks !== this.almanacWrecks || !this.almanac) {
      this.almanacKey = key;
      this.almanacWrecks = wrecks;
      this.almanac = watchAlmanac(today, wrecks ?? []);
    }
    return this.almanac;
  }

  private toroDriftState(): ToroDriftState | undefined {
    const toro = this.toro;
    if (!toro) return undefined;
    const live = toro as unknown as { clock?: number; t?: number; releasedAtSec?: readonly number[] };
    return { count: toro.count, clock: live.clock ?? live.t ?? 0, releasedAtSec: live.releasedAtSec ?? [] };
  }

  /** The live wind: strength from the sky (DEWS, smoothed), direction from the sim (+ the way the hulls lie). */
  private syncWind(ctx: EngineContext): void {
    const sky = ctx.services.get("sky");
    const sim = ctx.services.get("sim");
    this.wind = sky?.shared.uWeatherSea.value.y ?? sim?.wind?.strength ?? 0.35;
    // (+ the sim's decorative veer, 07-M5: smoke and flags turn with the render wind and the anchorage)
    if (sim?.wind) { const to = sim.wind.fromRad + (sim.wind.veer ?? 0) + Math.PI; this.windTo[0] = Math.sin(to); this.windTo[1] = Math.cos(to); }
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (!this.initialized) return;
    const dt = frame.delta;
    const moving = !(this.motion?.reduced ?? false);
    const tier = this.quality?.tier ?? "high";
    const u = ctx.uniforms;
    const night = u.uNight.value;
    this.syncWind(ctx);
    // gulls stand on the big hulks of Wreck Cove too, once the fleet's cove kit has landed
    if (!this.covePerched && this.gulls) {
      const marks = ctx.services.get("cove")?.marks ?? [];
      const pts = marks.filter((m) => m.perch).sort((a, b) => b.len - a.len).slice(0, 7).map((m) => new THREE.Vector3(...m.perch!));
      if (pts.length) { this.gulls.addPerches(pts, 3); this.covePerched = true; }
    }
    this.model = ctx.services.get("model") ?? this.model;
    const sim = ctx.services.get("sim");
    this.gulls?.setShips(sim?.pose ?? null, ctx.services.get("mastheads") ?? null);
    if (moving) this.updateGeese(dt, ctx, night);
    // the roost wave: the birds settle as the lamps round them kindle (motion only; reduced motion perches all at once)
    if (this.gulls) { this.windowGlow = u.uWindowGlow?.value ?? 0; this.gulls.settleAt = moving ? this.settleAt : null; }
    this.gulls?.update(dt, moving, ARCHIPELAGO_GULLS[tier] / ARCHIPELAGO_GULLS.high, night, 0);
    if (this.kigo) this.updateKigo(dt, ctx, moving, night);
    // dolphins only in the calm bands of a fresh reading (the honest sea has none in a storm or without a reading)
    const weather = ctx.services.get("weather")?.state;
    const level = weather?.level ?? null;
    const calm = level !== null && level < 1.5 && (ctx.services.get("readings")?.fog ?? 0) < 0.05;
    // P3-02: the roll crests glint only in the CALM band (WATCH keeps its pods, dull), shown AND freshly read: a live
    // front or a stale / missing reading dulls them the frame it lands, never after the eased band catches up
    const glint = weather?.band === "CALM" && freshCalmReading(ctx.services.get("model")?.readings?.weather);
    this.dolphins?.update(dt, calm, moving, ctx.services.get("layout")?.seaLevel ?? 0, ctx.services.get("wake"), glint, night);
    this.lagoon?.update(dt, moving);
    // P2-B seasonal hydrology: the falls' volume and the lagoon's clarity follow the year; the lagoon dimples only while
    // a live (read, not stale) weather rains
    const dry = drySeasonAt(u.uSeasonPhase?.value ?? 0.5);
    hydrologyUniforms.uFlow.value = waterfallFlow(dry);
    const reading = ctx.services.get("model")?.readings?.weather;
    const rain = weather && reading && reading.level != null && !reading.stale ? weather.rain : 0;
    this.lagoon?.setHydrology(dry, rain, dt, moving);
    if (this.toro) {
      this.ocean = ctx.services.get("ocean") ?? null;
      const seaAt = this.ocean ? this.seaAt : undefined;
      // today's anniversaries (data: the wrecks' full death dates), re-read now and then (the model refreshes)
      this.toroWait -= dt;
      if (this.toroWait <= 0) {
        this.toroWait = TORO_RECHECK_S;
        const model = ctx.services.get("model");
        if (model) {
          const live = new Set(model.boats.map((b) => b.id) ?? []);
          const dead = (model.readings?.wrecks ?? []).filter((w) => !live.has(w.id));
          // exact-date anniversaries grouped by their date (each coin once), month-only wrecks as washi strips
          const plan = toroPlan(dead, worldToday(), this.toroPreview);
          this.plan = plan;
          this.washi?.setCount(plan.washi.length);
          const next = plan.lanterns;
          const changed = this.toro.count !== next;
          if (changed) this.toro.setCount(next);
          this.toroState.count = next;
          if (!this.toroState.checked || changed) this.toroState.clock++;
          this.toroState.checked = true;
        }
      }
      if (this.toro.count) {
        const marks = ctx.services.get("cove")?.marks ?? null;
        if (marks !== this.keepFrom) {
          this.keepFrom = marks;
          this.keep = (marks ?? []).map((m) => [m.x, m.z, Math.max(1.5, m.len * 0.5)] as const);
        }
        this.toro.update(dt, moving, Math.min(1, night), seaAt, this.keep);
        if (this.toro.uniforms.uToroGlow.value > TORO_GLOW) this.toro.uniforms.uToroGlow.value = TORO_GLOW;
      }
      if (this.washi?.count) {
        this.washi.update(dt, moving, seaAt);
      }
    }
  }

  dispose(ctx: EngineContext): void {
    ctx.scene.remove(this.group);
    ctx.services.delete("life");
    this.removeLagoonScope?.(); this.removeLagoonScope = null;
    this.lagoonSea?.setKoiLagoon?.(null); this.lagoonSea = null;
    this.toroReflect?.removeFromParent(); this.toroReflect = null;
    for (const off of this.unregPrep.splice(0)) off();
    this.gulls?.dispose(); this.dolphins?.dispose(); this.kigo?.dispose();
    this.lagoon?.dispose(); this.toro?.dispose(); this.washi?.dispose();
    this.gulls = null; this.dolphins = null; this.kigo = null; this.lagoon = null; this.toro = null; this.washi = null;
    this.plan = null; this.almanac = null; this.almanacKey = ""; this.model = null;
    this.ground = null; this.ocean = null; this.keepFrom = null; this.keep = [];
    this.initialized = false;
  }
}
