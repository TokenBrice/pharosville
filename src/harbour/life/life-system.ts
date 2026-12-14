import * as THREE from "three";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { QualityService, QualityTier } from "../engine/quality";
import { ensureMotionService, type MotionService } from "../ui/services";
import { getHarbourMaterials } from "../world/materials";
import { chainedKitMaterial } from "./figure-kit";
import { LandFlags } from "./flags";
import { Townsfolk, type FolkGround } from "./folk";
import { Dolphins } from "./dolphins";
import { BEASTS_URL, beastGeometry, Herds, type CatSeat } from "./herds";
import { Gulls, type ScoreSkies } from "./gulls";
import { ChimneySmoke } from "./smoke";
import { SeasonalDrift } from "./drift";
import { roleDensity, stormShare } from "./roles";
import { smokeAmount, townDensity, type Walkways } from "./walkways";
import { extraEnabled } from "../engine/extras";
import type { CivicPlot } from "../civic/assemble";
import { cueAllowed, doveHour, parseScoreForce, Score, shelters, type ScoreGate, type ScoreSky } from "./score";
import { cranePassage, northernDay } from "../season/calendar";
import { Koi, lagoonFrom } from "./koi";
import { toroCount, toroSiteFrom, ToroNagashi, TORO_GLOW } from "../fleet/wreck-cove";
import { worldToday } from "../model/anniversary";
import type { HarbourLayout } from "../layout/types";

export const WALKWAYS_URL = "/harbour/walkways.json";

/** Share of the cast on stage per quality tier (same art, fewer actors on Low). */
const TIER_SHARE: Record<QualityTier, number> = { high: 1, medium: 0.75, low: 0.45 };
const GULLS = 14;
/**
 * O7-I10: the doves' home inside the Tower of the Winds: the Customs House plot's flag-pole axis (public/harbour/civic/
 * manifest.json customs flag_pole_top, plot-local z) and a height inside the tower top (m above the plot).
 */
const TOWER_AXIS_Z = -3.5, ROOST_Y = 18.5;
/**
 * O7-I11 the score's skies: the crane V crosses 160 m south-east of the heart at 70 m (below the Pharos on the
 * landing view, never across it), bound south-west in autumn and north-east in spring; the murmuration gathers 32 m
 * over the west lobe's near shore (its land, not the dark sea, behind it on the landing view), streams in from the
 * north-west and pours down into the lobe's trees.
 */
const CRANE_OFFSET = 113, CRANE_Y = 70, CRANE_SW = -Math.PI / 4, CRANE_NE = (3 * Math.PI) / 4;
const MURMUR_XZ: readonly [number, number] = [-195, 100], MURMUR_UP = 32;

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

/** 'life' service: the wind the life layer is showing (read by the ambience layer). */
export interface LifeService {
  /** 0..1 (DEWS wind via the sky) */
  readonly wind: number;
  /** downwind unit vector (x, z) */
  readonly windTo: readonly [number, number];
  /** share of townsfolk about, 0..1 */
  readonly bustle: number;
}


/** 09-L7: up to six cats on the quay copings near the heart, well apart (a coping top under them, the sea in front). */
function catSeats(walk: Walkways, g: FolkGround, focus: [number, number] | undefined): CatSeat[] {
  const out: CatSeat[] = [];
  const edges = walk.spots.filter((s) => s.kind === "edge" && (!focus || Math.hypot(s.p[0] - focus[0], s.p[2] - focus[1]) < 260));
  // every sixth spot from the third: where a standing group stands back from the edge (the coping sitters use the others)
  for (let k = 3; k < edges.length && out.length < 6; k += 6) {
    const e = edges[k], fx = Math.sin(e.h), fz = Math.cos(e.h);
    for (const off of [0.95, 0.8, 1.1, 0.65, 1.25]) {
      const x = e.p[0] + fx * off, z = e.p[2] + fz * off;
      const y = g.seatHeight(x, z, fx, fz);
      if (y === null || out.some((c) => Math.hypot(c.x - x, c.z - z) < 30)) continue;
      // along the coping, or looking out to sea
      out.push({ x, y: y - 0.01, z, yaw: e.h + (k % 3 === 0 ? 0 : Math.PI / 2) });
      break;
    }
  }
  return out;
}

/**
 * LIFE — the declared-decorative inhabitants of the island: townsfolk, gulls, chimney smoke, flags and
 * bunting, dolphins at the mouth, goats, cats and a hay cart. Nothing here carries or implies data. Budget: ≤ 8 draw
 * calls (folk + its shadow, gulls, smoke, flags, seasonal drift, dolphins, herds = 8), ≤ 0.4 ms CPU per frame. Honours reduced motion (people stand, gulls perch, smoke holds still)
 * and the quality tier (fewer actors on Low).
 */
export class LifeSystem implements WorldSystem {
  readonly name = "life";
  private folk: Townsfolk | null = null;
  /** E05: the townsfolk cast near the camera and wear foot blobs beyond (world/shadow-casters.ts) */
  private unregisterFolk: (() => void) | null = null;
  private gulls: Gulls | null = null;
  private smoke: ChimneySmoke | null = null;
  private flags: LandFlags | null = null;
  private drift: SeasonalDrift | null = null;
  private dolphins: Dolphins | null = null;
  private herds: Herds | null = null;
  private motion: MotionService | null = null;
  private quality: QualityService | null = null;
  readonly group = new THREE.Group();
  /** `?life=0` hides the layer (A/B captures). */
  private readonly enabled = new URLSearchParams(location.search).get("life") !== "0";
  private readonly windTo: [number, number] = [0.84, -0.54];
  private wind = 0.35;
  private bustle = 0;
  private covePerched = false;
  /** the decorative score (V26: the doves on the hour and the rare cues), the `score` extra */
  private readonly scoreOn = extraEnabled("score");
  /** the clock hour the doves last saw (the hour bell's own clock), -1 = not yet */
  private doveHourSeen = -1;
  /** dev `?doves=now`: the doves lift 3 s in, then every 40 s (a pinned `?t=` freezes the clock) */
  private readonly dovesNow = import.meta.env.DEV && new URLSearchParams(location.search).get("doves") === "now";
  private dovesNext = 3;
  /** O7-I11 the rare cues' scheduler (life/score.ts); its sky and gate are reused (no per-frame garbage) */
  private score: Score | null = null;
  private readonly sky: ScoreSky = { nDay: 180, clock: 12, sunrise: 6.5, sunset: 18.5, dolphins: false };
  private readonly gate: ScoreGate = { t: 0, moving: true, staged: false, shelter: false, allowed: (c) => cueAllowed(c, this.sky) };
  /** Phase 4: the v3 archipelago's life (gulls, Red Passage dolphins, the lagoon's koi, the cove's lanterns) */
  private archipelago = false;
  private koi: Koi | null = null;
  private toro: ToroNagashi | null = null;
  private toroWait = 0;
  /** dev `?toro=1`: preview the anniversary lanterns without faking a death date */
  private readonly toroPreview = import.meta.env.DEV && new URLSearchParams(location.search).get("toro") === "1";

  async init(ctx: EngineContext): Promise<void> {
    this.group.name = "life";
    const svc: LifeService = {
      get wind() { return sys.wind; },
      get windTo() { return sys.windTo; },
      get bustle() { return sys.bustle; },
    };
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the service getters read live state
    const sys = this;
    ctx.services.set("life", svc);
    if (!this.enabled) return;
    const layout = ctx.services.get("layout");
    if (!layout) return;
    // v3: the archipelago's own life, placed from the layout alone (walkways.json is v2-only: never fetched here)
    if (layout.version === 3) { this.initArchipelago(ctx, layout); return; }
    let walk: Walkways;
    try {
      walk = await ctx.assets.json<Walkways>(WALKWAYS_URL);
    } catch { return; }
    ctx.signal?.throwIfAborted();
    const mats = getHarbourMaterials(ctx);
    this.motion = ensureMotionService(ctx);
    this.quality = ctx.services.get("quality") ?? null;

    const ground = ctx.services.get("ground");
    const ring = [[0, 0], [0.9, 0], [-0.9, 0], [0, 0.9], [0, -0.9]] as const;
    const folkGround: FolkGround | undefined = ground && {
      // a node is inside something when most of a 1.8 m cross stands well above it (thin lamp posts don't count)
      // …or when there is nothing under it at all (a pier the island no longer builds, open water)
      blocked: (x, y, z) => ring.filter(([dx, dz]) => { const h = ground.heightAt(x + dx, z + dz); return h > y + 0.9 || h < y - 0.8; }).length >= 3,
      open: (x, y, z, r) => ring.every(([dx, dz]) => Math.abs(ground.heightAt(x + dx * r, z + dz * r) - y) < 0.6),
      seat: (x, y, z) => { const h = ground.heightAt(x, z) - y; return h > 0.25 && h < 1.3; },
      seatHeight: (x, z, fx, fz) => {
        // the coping stands ≈ 0.3 m proud of the 2.46 m quay paving, with the paving behind and the sea in front
        const h = ground.heightAt(x, z), back = ground.heightAt(x - fx * 0.7, z - fz * 0.7), front = ground.heightAt(x + fx * 1.2, z + fz * 1.2);
        return h > 2.6 && h < 3.0 && back > 2.3 && back < 3.0 && front < 1.5 ? h : null;
      },
    };
    const ht = layout.camera.presets.heart?.target;
    const lights = ctx.services.get("lights");
    this.folk = new Townsfolk(walk, mats, { walkers: 150, standers: 34 }, folkGround, ht ? [ht[0], ht[2]] : undefined, lights);
    this.group.add(this.folk.mesh);
    this.unregisterFolk = ctx.services.get("sun")?.casters.figures(this.folk.mesh, 1.75) ?? null;
    // dev captures: the cast by role (window.__harbourLife)
    if (import.meta.env.DEV) (window as unknown as { __harbourLife?: unknown }).__harbourLife = { roles: this.folk.roleCounts(), life: this, rig: ctx.rig };

    const V = (p: readonly number[], dy = 0) => new THREE.Vector3(p[0], p[1] + dy, p[2]);
    const lm = (id: string) => layout.landmarks.find((l) => l.id === id)?.position;
    const circles: THREE.Vector3[] = [];
    const pharos = lm("pharos"), bw = lm("breakwater"), heart = layout.camera.presets.heart?.target, customs = lm("customs-house");
    // wheeling low over the water reads best (white on teal): the Pharos, the mouth (twice: it is the gulls'
    // favourite), the bay; the Customs House circle sends some over the town
    if (pharos) circles.push(V(pharos, 16));
    if (pharos && bw) { const m = new THREE.Vector3((pharos[0] + bw[0]) / 2, 16, (pharos[2] + bw[2]) / 2); circles.push(m, m.clone().setY(22)); }
    if (heart) circles.push(V(heart, 14));
    if (customs) circles.push(V(customs, 24));
    if (!circles.length) circles.push(new THREE.Vector3(0, 30, 0));
    // chimneys that really stand on a roof (the exporter's list may hold a stray): something solid just below
    const chimneys = ground ? walk.chimneys.filter((c) => ground.heightAt(c[0], c[2]) > c[1] - 2.5) : walk.chimneys;
    const perches: THREE.Vector3[] = [];
    chimneys.forEach((c, i) => { if (i % 2 === 0) perches.push(V(c, 0.08)); });
    for (const l of layout.lights ?? []) {
      if (l.kind === "pierhead" || l.kind === "harbourlight") perches.push(V(l.position, 0.42));
    }
    const squares = walk.spots.filter((sp) => sp.kind === "square").map((sp) => V(sp.p));
    const tower = this.scoreOn ? (layout as { civic?: CivicPlot[] }).civic?.find((c) => c.kind === "customs") : undefined;
    const roost = tower ? new THREE.Vector3(
      tower.position[0] + Math.sin(tower.rotationY ?? 0) * TOWER_AXIS_Z, tower.position[1] + ROOST_Y, tower.position[2] + Math.cos(tower.rotationY ?? 0) * TOWER_AXIS_Z,
    ) : null;
    let skies: ScoreSkies | null = null;
    if (this.scoreOn && heart) {
      const [mx, mz] = MURMUR_XZ, gy = (x: number, z: number) => Math.max(0, ground?.heightAt(x, z) ?? 0), g0 = gy(mx, mz);
      skies = {
        cranes: new THREE.Vector3(heart[0] + CRANE_OFFSET, CRANE_Y, heart[2] + CRANE_OFFSET),
        murmur: new THREE.Vector3(mx, g0 + MURMUR_UP, mz), murmurFrom: new THREE.Vector3(mx - 170, g0 + 140, mz - 260), murmurTo: new THREE.Vector3(mx, g0 - 6, mz),
      };
      // seeded by the visit (the same seed and the same sky give the same score)
      this.score = new Score(Date.now() % 2_147_483_647, import.meta.env.DEV ? parseScoreForce(new URLSearchParams(location.search).get("score")) : null);
    }
    this.gulls = new Gulls({ circles, perches, squares, roost, skies }, mats, GULLS);
    this.gulls.busy = new URLSearchParams(location.search).get("gulls") === "busy";
    this.group.add(this.gulls.mesh);

    this.smoke = new ChimneySmoke(chimneys);
    this.group.add(this.smoke.mesh);

    this.drift = new SeasonalDrift(mats.ao);
    this.group.add(this.drift.mesh);

    // 09-L4 dolphins at the harbour mouth, between the Pharos and the breakwater head, in open water
    const bwl = layout.island?.breakwater;
    if (pharos && bwl && bwl.length) {
      const end = bwl[bwl.length - 1];                    // the breakwater head (its harbour light)
      const ocean = ctx.services.get("ocean");
      this.dolphins = new Dolphins({
        x: (pharos[0] + end[0]) / 2, z: (pharos[2] + end[1]) / 2, r: 22,
        clear: ocean ? (x, z) => ocean.coastAt(x, z) > 14 : undefined,
      }, mats, new URLSearchParams(location.search).get("dolphins"));
      this.group.add(this.dolphins.mesh);
    }

    // 09-L3 goats (and, in the same draw, the cats and the hay cart): the beasts kit
    if (ground && walk.pastures?.length) {
      try {
        const geo = beastGeometry(await ctx.assets.gltf(BEASTS_URL));
        this.herds = new Herds(geo, mats, ground, walk.pastures, folkGround ? catSeats(walk, folkGround, ht ? [ht[0], ht[2]] : undefined) : [], walk.cartway ?? []);
        this.group.add(this.herds.mesh);
      } catch { this.herds = null; }
    }

    ctx.signal?.throwIfAborted();
    if (walk.flagpoles.length || walk.bunting.length) {
      this.flags = new LandFlags(walk, mats);
      this.group.add(this.flags.mesh);
    }
    ctx.scene.add(this.group);
  }

  /** v3 ARCHIPELAGO LIFE (no walkways): gulls, Red Passage dolphins, the Koi Lagoon's koi and the cove's tōrō-nagashi. */
  private initArchipelago(ctx: EngineContext, layout: HarbourLayout): void {
    this.archipelago = true;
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

    // koi: a dozen gliding in the Stroll Garden's Koi Lagoon (the garden island's hole in the coast)
    const hole = layout.islands?.find((i) => i.id === "stroll-garden")?.land[0]?.holes[0];
    const lagoon = hole ? lagoonFrom(hole, sea) : null;
    if (lagoon) { this.koi = new Koi(lagoon, mats); this.group.add(this.koi.mesh); }

    // tōrō-nagashi: lanterns adrift on Wreck Cove's water (its bay inside the horns) on a dead coin's anniversary
    // (hidden, count 0, otherwise)
    const cove = layout.zones?.wreckCove;
    const site = toroSiteFrom(cove?.bay ?? cove?.polygon ?? [], sea);
    if (site) {
      if (ocean) site.clear = (x, z) => ocean.coastAt(x, z) > 2;
      this.toro = new ToroNagashi(site, (hooks) => chainedKitMaterial(mats, "toro", hooks));
      this.group.add(this.toro.mesh);
    }
    ctx.scene.add(this.group);
  }

  private updateArchipelago(frame: FrameState, ctx: EngineContext): void {
    const dt = frame.delta;
    const moving = !(this.motion?.reduced ?? false);
    const tier = this.quality?.tier ?? "high";
    const u = ctx.uniforms;
    const night = u.uNight.value;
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
    this.koi?.update(dt, moving);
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

  update(frame: FrameState, ctx: EngineContext): void {
    if (this.archipelago) { this.updateArchipelago(frame, ctx); return; }
    if (!this.folk) return;
    const dt = frame.delta;
    const moving = !(this.motion?.reduced ?? false);
    const share = TIER_SHARE[this.quality?.tier ?? "high"];
    const hour = ctx.timeOfDay.hour;
    const u = ctx.uniforms;

    // wind: strength from the sky (DEWS, smoothed), direction from the sim (the way the hulls lie)
    const sky = ctx.services.get("sky");
    const sim = ctx.services.get("sim");
    this.wind = sky?.shared.uWeatherSea.value.y ?? sim?.wind?.strength ?? 0.35;
    // (+ the sim's decorative veer, 07-M5: smoke and flags turn with the render wind and the anchorage)
    if (sim?.wind) { const to = sim.wind.fromRad + (sim.wind.veer ?? 0) + Math.PI; this.windTo[0] = Math.sin(to); this.windTo[1] = Math.cos(to); }

    // the calendar (declared decorative): fewer folk out in the cold, every hearth lit in winter
    const season = ctx.services.get("season");
    const [spring, summer, autumn, winter] = season?.weights ?? [0, 1, 0, 0];
    // …and fewer in a storm (the DEWS wind): life withdraws from the weather, never the other way round
    const folkShare = share * (1 - 0.35 * winter) * stormShare(this.wind);
    this.bustle = townDensity(hour) * folkShare;
    this.folk.update(dt, hour, folkShare, u.uNight.value, u.uLamp.value * 0.22, moving);
    // gulls stand on the big hulks of Wreck Cove (the fleet's 'cove' service, once its kit has landed)
    if (!this.covePerched && this.gulls) {
      const marks = ctx.services.get("cove")?.marks ?? [];
      const pts = marks.filter((m) => m.perch).sort((a, b) => b.len - a.len).slice(0, 7).map((m) => new THREE.Vector3(...m.perch!));
      if (pts.length) { this.gulls.addPerches(pts, 4); this.covePerched = true; }
    }
    // 09-L6: the fleet for the gulls (hulls casting off to trail, mastheads to stand on)
    this.gulls?.setShips(sim?.pose ?? null, ctx.services.get("mastheads") ?? null);
    // the weather as life reads it: dolphins only in the calm bands of a fresh reading; life shelters in Warning / Danger
    const level = ctx.services.get("weather")?.state.level ?? null;
    const calm = level !== null && level < 1.5 && (ctx.services.get("readings")?.fog ?? 0) < 0.05;
    // O7-I10 the hour told by doves: on the hour bell's hours, 06–22 (the bell's own clock), unless life shelters,
    // a staged moment holds the stage, or nothing may move
    if (this.scoreOn && this.gulls) {
      const hf = Math.floor(((ctx.timeOfDay.clockHour % 24) + 24) % 24);
      const strike = this.doveHourSeen >= 0 && hf !== this.doveHourSeen && doveHour(hf);
      this.doveHourSeen = hf;
      const dev = this.dovesNow && frame.elapsed >= this.dovesNext;
      if (dev) this.dovesNext = frame.elapsed + 40;
      const staged = (ctx.services.get("events")?.current ?? null) !== null;
      if ((strike || dev) && moving && !staged && !shelters(level)) this.gulls.liftDoves();
      // O7-I11 the rare cues (≤ 1 per 20 min, life/score.ts): the gate is built only when a chance is due
      if (this.score?.due(frame.elapsed)) {
        const g = this.gate, k = this.sky;
        g.t = frame.elapsed; g.moving = moving; g.staged = staged; g.shelter = shelters(level);
        k.nDay = season ? northernDay(season.dayOfYear, season.southern) : 180; k.clock = ctx.timeOfDay.clockHour;
        k.sunrise = season?.sunrise ?? 6.5; k.sunset = season?.sunset ?? 18.5; k.dolphins = calm && this.dolphins !== null;
        const cue = this.score.step(g);
        if (cue === "cranes") this.gulls.fly(cranePassage(k.nDay) === "spring" ? CRANE_NE : CRANE_SW);
        else if (cue === "murmuration") this.gulls.murmur();
        else if (cue === "splash") this.dolphins?.armSplash();
      }
    }
    // 09-L7: swallows over the squares at dusk in spring and summer (fewer in a blow)
    const dusk = THREE.MathUtils.smoothstep(hour, 17.8, 18.5) * (1 - THREE.MathUtils.smoothstep(hour, 20.1, 20.8));
    this.gulls?.update(dt, moving, share > 0.5 ? 1 : 0.5, u.uNight.value, (spring + summer) * dusk * share * stormShare(this.wind));
    const hearth = 1 + 1.1 * winter + 0.3 * autumn;
    if (this.smoke) this.smoke.uniforms.uSmokeOpacity.value = 0.26 * (1 + 0.35 * winter);
    this.smoke?.update(dt, moving, smokeAmount(hour) * hearth * (0.6 + 0.4 * share), this.windTo, this.wind, u);
    // 09-L7: summer fireflies, 21–24 h, on calm nights only
    const fireHours = THREE.MathUtils.smoothstep(hour, 20.8, 21.4) * (1 - THREE.MathUtils.smoothstep(hour, 23.4, 23.95));
    const fire = THREE.MathUtils.smoothstep(summer, 0.3, 0.8) * fireHours * u.uNight.value * (this.wind < 0.5 ? 1 : 0);
    const shed = this.quality?.tier !== "low" && !shelters(level);
    this.drift?.update(dt, moving, shed ? autumn : 0, shed ? spring : 0, share, ctx.camera, ctx.rig.target, ctx.rig.distance, u, fire);
    this.flags?.update(dt, moving, this.windTo, this.wind);
    // 08-T5 / 09-L9: the hay cart is out by day (the carter's hours), off the road at night
    this.herds?.update(dt, u.uNight.value, share * stormShare(this.wind), moving, roleDensity("carter", hour) > 0);
    this.folk.setCarter(this.herds?.carter() ?? null);
    if (this.dolphins) {
      // only in the calm bands (DEWS CALM / WATCH) of a fresh reading: no reading, stale fog or rough weather = none
      this.dolphins.update(dt, calm, moving, 0, ctx.services.get("wake"));
    }
  }

  dispose(ctx: EngineContext): void {
    ctx.scene.remove(this.group);
    ctx.services.delete("life");
    this.unregisterFolk?.(); this.unregisterFolk = null;
    this.folk?.dispose(); this.gulls?.dispose(); this.smoke?.dispose(); this.flags?.dispose(); this.drift?.dispose(); this.dolphins?.dispose(); this.herds?.dispose();
    this.koi?.dispose(); this.toro?.dispose();
    this.folk = this.gulls = this.smoke = this.flags = null;
    this.drift = null; this.dolphins = null; this.herds = null; this.koi = null; this.toro = null;
    this.archipelago = false;
  }
}
