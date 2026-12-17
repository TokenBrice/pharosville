import * as THREE from "three";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { QualityService, QualityTier } from "../engine/quality";
import { ensureMotionService, type MotionService } from "../ui/services";
import { getHarbourMaterials } from "../world/materials";
import { chainedKitMaterial } from "./figure-kit";
import { Dolphins } from "./dolphins";
import { Gulls } from "./gulls";
import { lagoonFrom, type KoiLagoon, type KoiRipple } from "./koi";
import { KoiLagoonSurface } from "../world/koi-lagoon";
import { toroCount, toroSiteFrom, ToroNagashi, TORO_GLOW } from "../fleet/wreck-cove";
import { worldToday } from "../model/anniversary";
import type { HarbourLayout } from "../layout/types";

/**
 * Phase 4 v3 ARCHIPELAGO LIFE: the archipelago has no walkways.json (v2-only), so its life is placed from the layout
 * alone. Gulls per quality tier (high / medium / low), their wheels relative to the landmarks they ride: one beside the
 * Pharos (offset seaward so no circle ever crosses the tower), one over the Red Passage, one over the Stroll Garden.
 */
export const ARCHIPELAGO_GULLS: Record<QualityTier, number> = { high: 14, medium: 10, low: 6 };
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

/** The tōrō-nagashi the ambience layer listens to: how many are adrift, their drift clock and each one's release (s). */
export interface ToroState {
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
  /** Wreck Cove's tōrō-nagashi, when the cove has a site */
  readonly toro?: ToroState | undefined;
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
 * LIFE — the declared-decorative inhabitants of the archipelago: gulls beside the Pharos and over the Red Passage and
 * Stroll Garden, dolphins in the Red Passage, the printed koi of the Koi Lagoon's still-water disc and tōrō-nagashi
 * lanterns in Wreck Cove on an anniversary. Nothing here carries or implies data. Honours reduced motion and the tier.
 */
export class LifeSystem implements WorldSystem {
  readonly name = "life";
  private gulls: Gulls | null = null;
  private dolphins: Dolphins | null = null;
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
  /** dev `?toro=1`: preview the anniversary lanterns without faking a death date */
  private readonly toroPreview = import.meta.env.DEV && new URLSearchParams(location.search).get("toro") === "1";

  async init(ctx: EngineContext): Promise<void> {
    this.group.name = "life";
    const svc: LifeService = {
      get wind() { return sys.wind; },
      get windTo() { return sys.windTo; },
      get koiRipples() { return sys.lagoon?.ripples ?? NO_RIPPLES; },
      get toro() { return sys.toroState(); },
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

    // gulls: wheeling beside the Pharos, over the Red Passage and the Stroll Garden; they settle on the pierheads
    const perches = (layout.lights ?? []).filter((l) => l.kind === "pierhead").map((l) => new THREE.Vector3(l.position[0], l.position[1] + 0.42, l.position[2]));
    this.gulls = new Gulls({ circles: archipelagoGullCircles(layout), perches }, mats, ARCHIPELAGO_GULLS.high);
    this.gulls.busy = new URLSearchParams(location.search).get("gulls") === "busy";
    this.group.add(this.gulls.mesh);

    // dolphins: now and then a pod rolls through the Red Passage's open water, clear of every coast and the bridge piers
    const W = V3_DOLPHIN_WATER;
    this.dolphins = new Dolphins({
      x: (W.x0 + W.x1) / 2, z: (W.z0 + W.z1) / 2, r: Math.min(W.x1 - W.x0, W.z1 - W.z0) / 2,
      clear: (x, z) => x > W.x0 && x < W.x1 && z > W.z0 && z < W.z1 && (!ocean || ocean.coastAt(x, z) > 14),
    }, mats, new URLSearchParams(location.search).get("dolphins"));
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
    }
    ctx.scene.add(this.group);
  }

  /**
   * The tōrō-nagashi as the ambience layer reads them. The drift clock and the release times are read structurally so
   * this compiles before and after the lanterns expose them (fallbacks: the private drift clock, no releases).
   */
  private toroState(): ToroState | undefined {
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
    const sim = ctx.services.get("sim");
    this.gulls?.setShips(sim?.pose ?? null, ctx.services.get("mastheads") ?? null);
    this.gulls?.update(dt, moving, ARCHIPELAGO_GULLS[tier] / ARCHIPELAGO_GULLS.high, night, 0);
    // dolphins only in the calm bands of a fresh reading (the honest sea has none in a storm or without a reading)
    const level = ctx.services.get("weather")?.state.level ?? null;
    const calm = level !== null && level < 1.5 && (ctx.services.get("readings")?.fog ?? 0) < 0.05;
    this.dolphins?.update(dt, calm, moving, ctx.services.get("layout")?.seaLevel ?? 0, ctx.services.get("wake"));
    this.lagoon?.update(dt, moving);
    if (this.toro) {
      // today's anniversaries (data: the wrecks' full death dates), re-read now and then (the model refreshes)
      this.toroWait -= dt;
      if (this.toroWait <= 0) {
        this.toroWait = TORO_RECHECK_S;
        const model = ctx.services.get("model");
        const live = new Set(model?.boats.map((b) => b.id) ?? []);
        const dead = (model?.readings?.wrecks ?? []).filter((w) => !live.has(w.id));
        this.toro.setCount(toroCount(dead, worldToday(), this.toroPreview));
      }
      if (this.toro.count) {
        const ocean = ctx.services.get("ocean");
        const keep = (ctx.services.get("cove")?.marks ?? []).map((m) => [m.x, m.z, Math.max(1.5, m.len * 0.5)] as const);
        this.toro.update(dt, moving, Math.min(1, night), ocean ? (x, z) => ocean.heightAt(x, z) : undefined, keep);
        if (this.toro.uniforms.uToroGlow.value > TORO_GLOW) this.toro.uniforms.uToroGlow.value = TORO_GLOW;
      }
    }
  }

  dispose(ctx: EngineContext): void {
    ctx.scene.remove(this.group);
    ctx.services.delete("life");
    this.removeLagoonScope?.(); this.removeLagoonScope = null;
    this.lagoonSea?.setKoiLagoon?.(null); this.lagoonSea = null;
    this.toroReflect?.removeFromParent(); this.toroReflect = null;
    this.gulls?.dispose(); this.dolphins?.dispose();
    this.lagoon?.dispose(); this.toro?.dispose();
    this.gulls = null; this.dolphins = null; this.lagoon = null; this.toro = null;
    this.initialized = false;
  }
}
