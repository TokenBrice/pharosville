/**
 * Analytic picking: no GPU readback, no scene raycast. Boats are tested in screen space against the
 * projected hull→masthead segment (from the sim pose buffer); buildings against their projected
 * base→roof segment; piers and sea areas by a ground-plane ray hit. Cost: two projections per boat
 * per pick plus bounded terrain marches for hit candidates; picks are throttled by the caller.
 * With the archipelago's exact occlusion BVH (engine service "occlusion"), visibility is an exact
 * eye→point segment test (5 cm tolerance) on the hull body, sail centre and masthead, and the ground
 * ray meets the real solids (so it passes beneath the open Heptastadion arch); without one, the
 * legacy height-field march.
 */
import * as THREE from "three";
import { canonicalPlaceId } from "@shared/lib/selection-link";
import { raycastOcclusionBVH, type OcclusionBVH } from "../engine/bvh";
import { isPointOccluded, occlusionSources, vesselSampleHeights, vesselVisibility } from "./pick-visibility";
import type { EngineContext } from "../engine/types";
import type { HarbourLayout, Vec2 } from "../layout/types";
import { pierIdFor } from "../model/classify";
import { bridgeAt, chainIslands, CIVIC_PANEL_ID, civicPlots, civicTop, inPlot, inPoly, INSPECTABLE_PLACES, islandAt, officeChain, plotFor, seaZones, zoneFor, ZONE_PANEL, type CivicPlot } from "./places";
import { acropolisSide, boundsCenter, buildPlaceIndex, inBounds, placeFor, type PlaceBounds, type PlaceEntry } from "./place-index";
import { getCove, getGround, getLayout, getModel, getSim, getWorldPicking, type CoveMarkLike, type GroundLike, type PickHit, type PickingService, type ScreenPoint } from "./services";
import { landmarkHover } from "../world/landmark-hover";
import { letteringHover } from "../identity/lettering";
import { yardCoins, yardHullPosition } from "./yard";

/** Landmarks read as areas on the water (polygon / footprint hit), not as buildings. */
const AREA_ZONE: Record<string, string> = { shoals: "shoals", "wreck-cove": "wreckCove", "far-ports": "farPorts", "reserve-anchorage": "reserveAnchorage" };
/** Purely decorative landmarks are not offered for picking at all (they would only add noise). */
const SKIP = new Set(["breakwater", "tide-gauge"]);
/** Wrecks answer the pointer only from this close (px per m at the cove): further out, the cove zone does. */
const WRECK_MIN_PPM = 3.6;
/** A post's reach below its lantern (m): the nameboard hangs on it, between the lantern and the sand. */
const POST_REACH = 2.4;
/** Scratch list of the cove's screen hits for one pick (no per-pick allocation). */
const coveHits: Array<{ m: CoveMarkLike; score: number }> = [];
/** A yard hull's tag height above its cradle (m): small keels, no rig yet. */
const YARD_TOP = 7;
/** 07-M6: the decorative harbour tug's hover id (places.ts names it, facts.ts says it carries no data). */
export const HARBOUR_TUG = "harbour-tug";
/**
 * Atlas altitude (camera distance, m) above which places (islands, harbours, set pieces, named waters) answer
 * before ships: up there a hull is a 3 px fleck and the visitor is pointing at geography. Below it ships win, as
 * they always have.
 */
export const ATLAS_PICK_M = 400;
/** Even at Atlas, a ship hit squarely on a hull at least this many px in radius still wins over the place under it. */
export const SHIP_PRIORITY_PX = 6;

/**
 * P2-C the Chart Lens (P2-A draws it): which reading the chart foregrounds. "off" is the plain chart; the store hands the
 * choice to the world picker when one draws lenses (setChartLens), and the lens says nothing a reading does not.
 */
export type ChartLens = "off" | "safety" | "tide7d" | "flow24h" | "chain";
export const CHART_LENSES: ReadonlyArray<{ id: ChartLens; label: string }> = [
  { id: "off", label: "Off" }, { id: "safety", label: "Safety Grade" }, { id: "tide7d", label: "7d Tide" },
  { id: "flow24h", label: "24h Flow" }, { id: "chain", label: "Chain Focus" },
];
export function worldChartLens(lens: ChartLens): "grade" | "tide" | "flow" | "chain" | null {
  return lens === "safety" ? "grade" : lens === "tide7d" ? "tide" : lens === "flow24h" ? "flow" : lens === "chain" ? "chain" : null;
}

/** P2-C the water lettering's hover cue eases in and out at this rate (1/s); a cut under reduced motion. */
export const LETTER_HOVER_RATE = 8;

/** What the hover tag can say about a hovered island, harbour or district: its bounds, live vessels and reported share. */
export interface PlaceHoverInfo {
  label: string;
  bounds: PlaceBounds;
  /** Vessels inside the place's footprint right now (the sim pose); null without a sim. */
  vessels: number | null;
  /** The chain's reported share of attributed supply (model.harbours); null for a place that is no chain. */
  supplyShare: number | null;
}

const v = new THREE.Vector3();
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const hitPt = new THREE.Vector3();
const deckPt = new THREE.Vector3();
/** Scratch screen points for pick() (no per-pick allocation). */
const PA: ScreenPoint = { x: 0, y: 0, visible: false }, PB: ScreenPoint = { x: 0, y: 0, visible: false };
const PS: ScreenPoint = { x: 0, y: 0, visible: false }, SAMPLES = new Float64Array(3);
/** Above every roof and the lantern: height-field marches start here. */
const SKY_TOP = 80;

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}


interface BoatCandidate { id: string; direct: boolean; distance: number; depth: number; /** Hull radius on screen (px); 0 when unknown. */ radius?: number }
const rankCandidates = (a: BoatCandidate, b: BoatCandidate) => Number(b.direct) - Number(a.direct)
  || a.distance - b.distance || a.depth - b.depth || a.id.localeCompare(b.id);

export class AnalyticPicking implements PickingService {
  private rect = { left: 0, top: 0, width: 1, height: 1 };
  private index = new Map<string, number>();
  private indexIds: readonly string[] | null = null;
  /** Layout's civic panel ids, refreshed only when the cached plot list changes (no Set per pick). */
  private readonly civicIds = new Set<string>();
  private civicIdsFor: readonly CivicPlot[] | null = null;

  private readonly observer: ResizeObserver | undefined;
  private rectDirty = true;
  private inFrame = false;
  private projectionReady = false;
  private readonly invalidateRect = () => { this.rectDirty = true; };

  constructor(private readonly ctx: EngineContext) {
    const canvas = ctx.renderer.domElement;
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(this.invalidateRect);
      this.observer.observe(canvas);
      if (canvas.parentElement) this.observer.observe(canvas.parentElement);
    }
    window.addEventListener("resize", this.invalidateRect);
    window.addEventListener("scroll", this.invalidateRect, true);
  }

  beginFrame(): void { this.inFrame = true; this.projectionReady = false; }
  endFrame(): void { this.inFrame = false; }
  dispose(): void {
    this.observer?.disconnect();
    window.removeEventListener("resize", this.invalidateRect);
    window.removeEventListener("scroll", this.invalidateRect, true);
  }

  setHover(): void { /* the analytic picker draws nothing */ }
  setSelected(): void { /* idem */ }

  private get layout(): HarbourLayout | null { return getLayout(this.ctx); }

  canvasRect() { this.begin(); return this.rect; }

  private begin(): void {
    if (this.inFrame && this.projectionReady) return;
    if (this.rectDirty) {
      const r = this.ctx.renderer.domElement.getBoundingClientRect(), o = this.rect;
      o.left = r.left; o.top = r.top; o.width = r.width || innerWidth; o.height = r.height || innerHeight;
      this.rectDirty = false;
    }
    this.ctx.camera.updateMatrixWorld();
    this.projectionReady = true;
  }

  /** Project world → viewport px. Returns false when behind the camera. */
  private project(x: number, y: number, z: number, out: ScreenPoint): ScreenPoint {
    v.set(x, y, z).project(this.ctx.camera);
    out.x = this.rect.left + ((v.x + 1) / 2) * this.rect.width;
    out.y = this.rect.top + ((1 - v.y) / 2) * this.rect.height;
    out.visible = v.z < 1 && v.x > -1.05 && v.x < 1.05 && v.y > -1.05 && v.y < 1.1;
    return out;
  }

  /** Screen px per world metre at a point. */
  private ppm(x: number, y: number, z: number): number {
    const cam = this.ctx.camera;
    const d = Math.max(1, cam.position.distanceTo(v.set(x, y, z)));
    return this.rect.height / 2 / (d * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
  }

  private boatIndex(id: string): number {
    const sim = getSim(this.ctx);
    if (!sim) return -1;
    if (sim.pose.ids !== this.indexIds) {
      this.indexIds = sim.pose.ids;
      this.index = new Map(sim.pose.ids.map((b, i) => [b, i]));
    }
    return this.index.get(id) ?? -1;
  }

  private mastTop(i: number): number {
    const sim = getSim(this.ctx), L = this.layout;
    const cls = sim?.model.boats[i]?.hullClass ?? "boat";
    return (L?.deckY ?? 1.2) + (L?.hull.mastAboveDeck[cls] ?? 8);
  }

  pick(clientX: number, clientY: number, coarse = false): PickHit | null {
    return this.resolve(this.boatCandidates(clientX, clientY, coarse)[0], clientX, clientY);
  }

  /** True at Atlas altitude (places answer before 3 px ships). */
  get atlasAltitude(): boolean { return (this.ctx.rig?.distance ?? 0) > ATLAS_PICK_M; }

  /** A ship hit squarely on a hull large enough to mean it, even at Atlas. */
  static meant(c: BoatCandidate | undefined): boolean { return !!c && c.direct && (c.radius ?? 0) >= SHIP_PRIORITY_PX; }

  /**
   * The best ship candidate against the place under the pointer: ships first close in; at Atlas altitude the place
   * first, unless the ship was meant (a direct hit on a hull of some size).
   */
  resolve(best: BoatCandidate | undefined, clientX: number, clientY: number): PickHit | null {
    if (best && (!this.atlasAltitude || AnalyticPicking.meant(best))) return { kind: "boat", id: best.id };
    const place = this.pickPlaces(clientX, clientY);
    return place ?? (best ? { kind: "boat", id: best.id } : null);
  }

  pickPlaces(clientX: number, clientY: number): PickHit | null {
    const L = this.layout;
    if (!L) return null;
    this.begin();
    const a = PA, b = PB;

    const sim = getSim(this.ctx);
    if (sim) {
      // the harbour tug (07-M6): declared decorative, it answers as a place ("harbour tug"), never a coin
      for (let k = 0; k < sim.tugs.count; k++) {
        const x = sim.tugs.x[k], z = sim.tugs.z[k];
        this.project(x, 0.4, z, a);
        if (!a.visible) continue;
        this.project(x, 4.5, z, b);
        if (segDist(clientX, clientY, a.x, a.y, b.x, b.y) < Math.max(7, 2.2 * this.ppm(x, 0, z))) return { kind: "landmark", id: HARBOUR_TUG, at: [x, 0, z] };
      }
    }

    // the Shipyard's hulls (when the civic system has placed them): keel → deck-top segment
    {
      let yBest: string | null = null, yScore = 1;
      for (const c of yardCoins(this.ctx)) {
        const w = yardHullPosition(this.ctx, c.id);
        if (!w) continue;
        this.project(w[0], w[1], w[2], a);
        if (!a.visible) continue;
        this.project(w[0], w[1] + YARD_TOP, w[2], b);
        const r = Math.max(7, 4.5 * this.ppm(w[0], w[1], w[2]));
        const score = segDist(clientX, clientY, a.x, a.y, b.x, b.y) / r;
        if (score < yScore) { yScore = score; yBest = c.id; }
      }
      if (yBest) return { kind: "yard", id: yBest };
    }

    // Wreck Cove: each dead coin's wreck and memorial post (once the cove is near enough to point at one)
    const cove = getCove(this.ctx);
    if (cove) {
      const hits = coveHits;
      hits.length = 0;
      for (const m of cove.marks) {
        const ppm = this.ppm(m.x, m.y, m.z);
        if (ppm < WRECK_MIN_PPM) continue; // that far out, the cove itself answers
        let score = Infinity;
        this.project(m.x, m.y + m.top * 0.45, m.z, a);
        if (a.visible) {
          const r = Math.max(7, (m.memorial ? Math.max(1.4, m.top * 0.4) : Math.max(m.len * 0.42, m.top * 0.6)) * ppm);
          score = Math.hypot(clientX - a.x, clientY - a.y) / r;
        }
        // her post (its nameboard, often metres off the hull origin): a vertical segment from its foot to its lantern
        if (m.lamp) {
          const [lx, ly, lz] = m.lamp;
          this.project(lx, Math.min(m.y, ly - POST_REACH), lz, a);
          this.project(lx, ly + 0.4, lz, b);
          if (a.visible || b.visible) score = Math.min(score, segDist(clientX, clientY, a.x, a.y, b.x, b.y) / Math.max(7, 1.2 * ppm));
        }
        if (score < 1) hits.push({ m, score });
      }
      // nearest on screen first, but only a wreck the camera can see: one behind the cove's ridge steals no pick
      hits.sort((p, q) => p.score - q.score || p.m.id.localeCompare(q.m.id));
      for (const h of hits) if (this.coveSeen(h.m)) { hits.length = 0; return { kind: "wreck", id: h.m.id }; }
      hits.length = 0;
    }

    // buildings: projected base→roof segment
    let lmBest: PickHit | null = null, lmScore = 1;
    const plots = civicPlots(L);
    // a civic model stands where the old landmark stood: the plot answers for that id
    if (this.civicIdsFor !== plots) {
      this.civicIds.clear();
      for (const pl of plots) {
        const id = CIVIC_PANEL_ID[pl.kind];
        if (id) this.civicIds.add(id);
      }
      this.civicIdsFor = plots;
    }
    const civicIds = this.civicIds;
    for (const pl of plots) {
      const [x, y, z] = pl.position;
      this.project(x, y, z, a);
      if (!a.visible) continue;
      this.project(x, y + civicTop(pl.kind), z, b);
      const r = Math.max(10, Math.min(pl.footprint[0], pl.footprint[1]) * 0.42 * this.ppm(x, y, z));
      const score = segDist(clientX, clientY, a.x, a.y, b.x, b.y) / r;
      const hit = this.plotHit(pl);
      if (hit && score < lmScore) { lmScore = score; lmBest = hit; }
    }
    for (const lm of L.landmarks) {
      if (SKIP.has(lm.id) || AREA_ZONE[lm.id] || lm.id.startsWith("hamlet-") || civicIds.has(lm.id)) continue;
      const [x, y, z] = lm.position;
      this.project(x, y, z, a);
      if (!a.visible) continue;
      const top = this.anchorOf(lm.id)?.[1] ?? y + lm.footprint;
      this.project(x, top, z, b);
      const r = Math.max(10, lm.footprint * 0.42 * this.ppm(x, y, z));
      const score = segDist(clientX, clientY, a.x, a.y, b.x, b.y) / r;
      // one place, one id: the Red Passage's anchor ("passage") answers as the openable "the-roads"
      if (score < lmScore) { lmScore = score; lmBest = { kind: "landmark", id: canonicalPlaceId(lm.id) }; }
    }
    if (lmBest) return lmBest;

    // ground: the surface the ray really meets (island height field: terrain, quays, roofs), then the
    // pier decks. Only a pier deck or a hamlet is that harbour; open water is only ever a sea area.
    const r = this.rect;
    ndc.set(((clientX - r.left) / (r.width || 1)) * 2 - 1, -((clientY - r.top) / (r.height || 1)) * 2 + 1);
    ray.setFromCamera(ndc, this.ctx.camera);
    const ground = getGround(this.ctx), bvh = occlusionSources(this.ctx).occlusion;
    const onLand = bvh ? this.solidSurface(ray.ray, bvh, L.seaLevel, hitPt) : ground ? this.surface(ray.ray, ground, L.seaLevel, hitPt) : null;
    const tSurface = onLand ? ray.ray.origin.distanceTo(hitPt) : Infinity;
    // pier decks are flat: meet the deck plane, and accept it when nothing solid comes first
    plane.constant = -((L as { quayY?: number }).quayY ?? 2.4);
    if (ray.ray.intersectPlane(plane, deckPt) && ray.ray.origin.distanceTo(deckPt) <= tSurface + 0.5) {
      for (const pier of L.piers) {
        for (const s of pier.segments) {
          if (segDist(deckPt.x, deckPt.z, s.a[0], s.a[1], s.b[0], s.b[1]) <= s.width / 2 + 0.75) return { kind: "harbour", id: pier.chain, at: [deckPt.x, deckPt.y, deckPt.z] };
        }
      }
    }
    if (onLand) {
      const at: [number, number, number] = [hitPt.x, hitPt.y, hitPt.z];
      for (const pl of plots) if (inPlot(pl, hitPt.x, hitPt.z, 2)) { const h = this.plotHit(pl); if (h) return h.kind === "harbour" ? { ...h, at } : h; }
      const hamlets = (L.zones as { hamlets?: Record<string, { centre: Vec2; halfWidth: number }> }).hamlets ?? {};
      for (const [pierId, h] of Object.entries(hamlets)) {
        if (Math.hypot(hitPt.x - h.centre[0], hitPt.z - h.centre[1]) <= h.halfWidth) {
          const pier = L.piers.find((pp) => pp.id === pierId);
          if (pier) return { kind: "harbour", id: pier.chain, at };
        }
      }
      return this.landHit(L, at);
    }
    plane.constant = -L.seaLevel;
    if (onLand === false || ray.ray.intersectPlane(plane, hitPt)) {
      // the yard's slipways run out into the water
      const yard = plots.find((pl) => pl.kind === "shipyard");
      if (yard && inPlot(yard, hitPt.x, hitPt.z, 4)) return { kind: "landmark", id: "slipway" };
      const zones = seaZones(L);
      if (zones.length) {
        // named water (P6 sea zones): a harbour's water is that harbour; open water opens nothing
        for (const zn of zones) {
          if (zn.kind === "open" || !inPoly(hitPt.x, hitPt.z, zn.polygon)) continue;
          if (zn.kind === "harbour" && zn.chain) return { kind: "harbour", id: zn.chain, at: [hitPt.x, L.seaLevel, hitPt.z] };
          const id = ZONE_PANEL[zn.kind];
          if (id) return { kind: "landmark", id };
        }
        return null;
      }
      for (const [lmId, zoneKey] of Object.entries(AREA_ZONE)) {
        const zone = L.zones[zoneKey] as { polygon?: Vec2[] } | undefined;
        if (zone?.polygon && inPoly(hitPt.x, hitPt.z, zone.polygon)) return { kind: "landmark", id: lmId };
      }
    }
    return null;
  }

  /** A cove mark the camera sees: its hull body, its top or its lantern clear of the solids (exact BVH, else terrain). */
  private coveSeen(m: CoveMarkLike): boolean {
    const src = occlusionSources(this.ctx), eye = this.ctx.camera.position;
    if (!isPointOccluded(src, eye, m.x, m.y + m.top * 0.45, m.z)) return true;
    if (!isPointOccluded(src, eye, m.x, m.y + m.top * 0.9, m.z)) return true;
    return !!m.lamp && !isPointOccluded(src, eye, m.lamp[0], m.lamp[1], m.lamp[2]);
  }

  /**
   * Bare land (no building, pier or hamlet under the ray): the arch's deck is the Heptastadion Arch; a chain
   * island's land is its harbour; the Civic Acropolis's hill is the Acropolis (its marina, Ethereum's harbour);
   * the crag and the garden are places of their own; Wreck Cove's headland is the cove. Land is never open water: it
 * never deselects.
   */
  private landHit(L: HarbourLayout, at: [number, number, number]): PickHit | null {
    const [x, , z] = at;
    if (bridgeAt(L, x, z) && buildPlaceIndex(L).some((e) => e.id === "heptastadion-arch")) return { kind: "landmark", id: "heptastadion-arch" };
    const isl = islandAt(L, x, z);
    if (!isl) return null;
    if (isl.id === "civic-acropolis") {
      if (isl.chain && chainIslands(L).includes(isl) && acropolisSide(L, x, z) === "harbour") return { kind: "harbour", id: isl.chain, at };
      return { kind: "landmark", id: "civic-acropolis" };
    }
    if (isl.chain && chainIslands(L).includes(isl)) return { kind: "harbour", id: isl.chain, at };
    // Wreck Cove's headland is the cove: its strand, memorial ridge and crest open the cove's panel
    if (isl.id === "wreck-cove") return { kind: "landmark", id: "wreck-cove" };
    return INSPECTABLE_PLACES.has(isl.id) ? { kind: "landmark", id: isl.id } : null;
  }

  /** What a civic plot opens: a harbour office is its chain's harbour, the rest their panel id. */
  private plotHit(pl: CivicPlot): PickHit | null {
    const chain = officeChain(this.layout, pl.kind);
    if (chain) return { kind: "harbour", id: chain, at: [pl.position[0], pl.position[1] + civicTop(pl.kind) - 3, pl.position[2]] };
    const id = CIVIC_PANEL_ID[pl.kind];
    return id ? { kind: "landmark", id } : null;
  }

  /** A landmark id's anchor and ground point from the P6 layout (civic plot, Pharos, sea-zone label). */
  private placeOf(id: string): { ground: [number, number, number]; top: [number, number, number] } | null {
    const L = this.layout;
    const pl = plotFor(L, id);
    if (pl) {
      const [x, y, z] = pl.position;
      return { ground: [x, y, z], top: [x, y + civicTop(pl.kind), z] };
    }
    const zn = seaZones(L).find((zz) => zz.id === id || ZONE_PANEL[zz.kind] === id);
    if (zn && zn.kind !== "harbour") {
      const [x, z] = zn.labelAnchor, sl = L?.seaLevel ?? 0;
      return { ground: [x, sl, z], top: [x, sl + 6, z] };
    }
    return null;
  }

  /**
   * March a camera ray down through the height field. Returns true (land, `out` = the surface point),
   * false (open water, `out` = the sea-level point) or null (the ray never comes down).
   */
  private surface(r: THREE.Ray, g: GroundLike, seaLevel: number, out: THREE.Vector3): boolean | null {
    const o = r.origin, d = r.direction;
    if (d.y > -1e-4) return null;
    const dt = 0.75;
    const tSea = (seaLevel - o.y) / d.y;
    for (let t = Math.max(0, (SKY_TOP - o.y) / d.y); t < tSea; t += dt) {
      const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      const h = g.heightAt(x, z);
      if (h > seaLevel + 0.25 && y <= h) { out.set(x, h, z); return true; }
    }
    out.set(o.x + d.x * tSea, seaLevel, o.z + d.z * tSea);
    return false;
  }

  /**
   * The first solid the camera ray meets (exact BVH: terrain, crags, piers, the arch deck and its
   * piers, roofs). Returns true (land, `out` = the hit), false (open water, `out` = the sea-level point;
   * also under the open arch) or null (the ray never comes down).
   */
  private solidSurface(r: THREE.Ray, bvh: OcclusionBVH, seaLevel: number, out: THREE.Vector3): boolean | null {
    const o = r.origin, d = r.direction;
    if (d.y > -1e-4) return null;
    const tSea = (seaLevel - o.y) / d.y;
    const hit = raycastOcclusionBVH(bvh, o.x, o.y, o.z, d.x, d.y, d.z, tSea);
    if (hit) {
      out.set(o.x + d.x * hit.distance, o.y + d.y * hit.distance, o.z + d.z * hit.distance);
      if (out.y > seaLevel + 0.25) return true;
    }
    out.set(o.x + d.x * tSea, seaLevel, o.z + d.z * tSea);
    return false;
  }

  /** O(N) projections; terrain marches run only inside the pointer's small capsule shortlist. */
  boatCandidates(clientX: number, clientY: number, coarse = false): BoatCandidate[] {
    this.begin();
    const sim = getSim(this.ctx), L = this.layout;
    if (!sim || !L) return [];
    const out: BoatCandidate[] = [], p = sim.pose;
    for (let i = 0; i < p.count; i++) {
      const x = p.position[i * 3], z = p.position[i * 3 + 2];
      const cls = sim.model.boats[i]?.hullClass ?? "boat";
      const top = (L.deckY ?? 1.2) + (L.hull.mastAboveDeck[cls] ?? 8);
      const a = this.project(x, 0.6, z, PA), b = this.project(x, top, z, PB);
      if (!a.visible && !b.visible) continue;
      const radius = (L.hull.loa[cls] ?? 10) * 0.32 * this.ppm(x, 0, z);
      const distance = segDist(clientX, clientY, a.x, a.y, b.x, b.y);
      if (distance > Math.max(coarse ? 12 : 7, radius)) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const t = THREE.MathUtils.clamp(((clientX - a.x) * dx + (clientY - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      if (this.occluded(x, 0.6 + t * (top - 0.6), z) && !this.sampleSeen(x, z, top, clientX, clientY, Math.max(coarse ? 12 : 7, radius))) continue;
      out.push({ id: p.ids[i], direct: distance <= radius, distance, radius, depth: this.ctx.camera.position.distanceTo(v.set(x, 0.6 + t * (top - 0.6), z)) });
    }
    return out.sort(rankCandidates);
  }

  /**
   * One boat's analytic candidate (direct, because the fleet's exact picker already hit its rendered hull): the
   * Atlas "meant" radius stays exact without projecting every boat a second time.
   */
  fleetBoatCandidate(id: string, clientX: number, clientY: number): BoatCandidate | null {
    const sim = getSim(this.ctx), L = this.layout, i = this.boatIndex(id);
    if (!sim || !L || i < 0) return null;
    this.begin();
    const x = sim.pose.position[i * 3], z = sim.pose.position[i * 3 + 2];
    const cls = sim.model.boats[i]?.hullClass ?? "boat";
    const top = (L.deckY ?? 1.2) + (L.hull.mastAboveDeck[cls] ?? 8);
    const a = this.project(x, 0.6, z, PA), b = this.project(x, top, z, PB);
    const radius = (L.hull.loa[cls] ?? 10) * 0.32 * this.ppm(x, 0, z);
    const distance = segDist(clientX, clientY, a.x, a.y, b.x, b.y);
    return { id, direct: true, distance, radius, depth: this.ctx.camera.position.distanceTo(v.set(x, 0.6, z)) };
  }

  private occluded(x: number, y: number, z: number): boolean {
    return isPointOccluded(occlusionSources(this.ctx), this.ctx.camera.position, x, y, z);
  }

  /**
   * Exact BVH only: the point under the pointer is behind a solid, but one of the vessel's samples (hull
   * body, sail centre, masthead) within the pick radius on screen is seen (a mast tip over a ridge).
   * Without the BVH the pointer-nearest point alone decides (legacy behaviour).
   */
  private sampleSeen(x: number, z: number, top: number, clientX: number, clientY: number, reach: number): boolean {
    const src = occlusionSources(this.ctx);
    if (!src.occlusion) return false;
    const L = this.layout, deckY = L?.deckY ?? 1.2;
    const h = vesselSampleHeights(deckY, top - deckY, SAMPLES);
    for (let k = 0; k < 3; k++) {
      const p = this.project(x, h[k], z, PS);
      if (!p.visible || Math.hypot(clientX - p.x, clientY - p.y) > reach) continue;
      if (!isPointOccluded(src, this.ctx.camera.position, x, h[k], z)) return true;
    }
    return false;
  }

  waterline(id: string, out: ScreenPoint = { x: 0, y: 0, visible: false }): ScreenPoint | null {
    const i = this.boatIndex(id), sim = getSim(this.ctx);
    if (i < 0 || !sim) return null;
    this.begin();
    return this.project(sim.pose.position[i * 3], 0.4, sim.pose.position[i * 3 + 2], out);
  }

  hidden(id: string): boolean {
    const i = this.boatIndex(id), sim = getSim(this.ctx), L = this.layout;
    if (i < 0 || !sim || !L) return false;
    const cls = sim.model.boats[i]?.hullClass ?? "boat";
    const src = occlusionSources(this.ctx);
    // exact: hidden only when the hull body, the sail centre and the masthead are all behind solids
    if (src.occlusion) return vesselVisibility(src, this.ctx.camera.position, sim.pose.position[i * 3], sim.pose.position[i * 3 + 2], L.deckY ?? 1.2, L.hull.mastAboveDeck[cls] ?? 8) === 0;
    const y = (L.deckY ?? 1.2) + (L.hull.mastAboveDeck[cls] ?? 8) * 0.3;
    return this.occluded(sim.pose.position[i * 3], y, sim.pose.position[i * 3 + 2]);
  }

  /** A harbour named without a pointer (search, ledger): the point of its pier deck nearest the approach gate. */
  private deckAnchor(chain: string): [number, number, number] | null {
    const L = this.layout;
    const pier = L?.piers.find((p) => p.id === pierIdFor(chain));
    if (!L || !pier) return null;
    let best: [number, number, number] | null = null, bestD = Infinity;
    for (const s of pier.segments) {
      const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1], l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((pier.gate[0] - s.a[0]) * dx + (pier.gate[1] - s.a[1]) * dz) / l2)) : 0;
      const x = s.a[0] + t * dx, z = s.a[1] + t * dz, d = Math.hypot(x - pier.gate[0], z - pier.gate[1]);
      if (d < bestD) { bestD = d; best = [x, (L as { quayY?: number }).quayY ?? 2.4, z]; }
    }
    return best;
  }

  /**
   * The sphere (centre xyz, radius m) a hovered building answers inside (in-world hover), or null for
   * areas on the water (zones, the Shoals, the Far Ports) which have no walls to light.
   */
  hoverSphere(hit: PickHit): [number, number, number, number] | null {
    const L = this.layout;
    // an island, a harbour or a district answers as a whole (its walls catch the rim): the place index's bounds
    if (hit.kind === "harbour" || (hit.kind === "landmark" && INSPECTABLE_PLACES.has(hit.id) && hit.id !== "pharos-crag")) {
      const e = placeFor(buildPlaceIndex(L), hit);
      if (!e) return null;
      const [x, , z] = boundsCenter(e.bounds);
      return [x, e.bounds.maxY * 0.5, z, e.bounds.radius];
    }
    if (hit.kind !== "landmark") return null;
    const pl = plotFor(L, hit.id);
    if (pl) {
      const top = civicTop(pl.kind), r = Math.max(pl.footprint[0], pl.footprint[1]) * 0.6;
      return [pl.position[0], pl.position[1] + top * 0.5, pl.position[2], Math.max(r, top * 0.6) + 2];
    }
    if (AREA_ZONE[hit.id] || seaZones(L).some((z) => z.id === hit.id)) return null;
    const lm = L?.landmarks.find((l) => l.id === hit.id);
    if (!lm || lm.footprint > 70) return null;
    // the Pharos (and its crag): the whole tower, from the island to the lantern
    if (hit.id === "pharos") return [lm.position[0], lm.position[1] + 45, lm.position[2], 62];
    return [lm.position[0], lm.position[1] + lm.footprint * 0.35, lm.position[2], lm.footprint * 0.75 + 2];
  }

  /**
   * Hover metadata for an island, a harbour or a district (the place index's bounds, vessels inside its footprint
   * now, and the chain's reported supply share), or null for a ship, a building or a sea area.
   */
  hoverInfo(hit: PickHit): PlaceHoverInfo | null {
    if (hit.kind !== "harbour" && !(hit.kind === "landmark" && INSPECTABLE_PLACES.has(hit.id))) return null;
    const e = placeFor(buildPlaceIndex(this.layout), hit);
    if (!e) return null;
    const sim = getSim(this.ctx);
    let vessels: number | null = null;
    if (sim) {
      vessels = 0;
      for (let i = 0; i < sim.pose.count; i++) if (inBounds(e.bounds, sim.pose.position[i * 3], sim.pose.position[i * 3 + 2])) vessels++;
    }
    const share = e.chain ? getModel(this.ctx)?.harbours.find((h) => h.chain === e.chain)?.share : undefined;
    return { label: e.subtitle && e.kind === "harbour" ? e.subtitle : e.label, bounds: e.bounds, vessels, supplyShare: typeof share === "number" && Number.isFinite(share) ? share : null };
  }

  /** The sea-level point under the pointer (for zooming toward open water), or null toward the sky. */
  groundAt(clientX: number, clientY: number): [number, number, number] | null {
    const L = this.layout;
    this.begin();
    const r = this.rect;
    ndc.set(((clientX - r.left) / (r.width || 1)) * 2 - 1, -((clientY - r.top) / (r.height || 1)) * 2 + 1);
    ray.setFromCamera(ndc, this.ctx.camera);
    plane.constant = -(L?.seaLevel ?? 0);
    return ray.ray.intersectPlane(plane, hitPt) ? [hitPt.x, hitPt.y, hitPt.z] : null;
  }

  private anchorOf(landmarkId: string): [number, number, number] | null {
    const lab = this.layout?.labels?.find((l) => l.id === landmarkId);
    return lab ? lab.anchor : null;
  }

  /**
   * The place index's entry for a landmark id the layout's landmarks do not carry (the v3 set pieces: the
   * Heptastadion Arch, the Stroll Garden, the Civic Acropolis, the Pharos Crag), so hover tags, the watch and the focus
   * stack can find them.
   */
  private placeEntryOf(id: string): PlaceEntry | null {
    return placeFor(buildPlaceIndex(this.layout), { kind: "landmark", id });
  }

  worldPosition(hit: PickHit): [number, number, number] | null {
    const L = this.layout;
    if (!L) return null;
    if (hit.kind === "boat") {
      const i = this.boatIndex(hit.id), sim = getSim(this.ctx);
      if (i < 0 || !sim) return null;
      return [sim.pose.position[i * 3], 0, sim.pose.position[i * 3 + 2]];
    }
    if (hit.kind === "yard") {
      const w = yardHullPosition(this.ctx, hit.id);
      if (w) return [w[0], 0, w[2]];
      const yard = plotFor(L, "slipway");
      return yard ? [yard.position[0], 0, yard.position[2]] : null;
    }
    if (hit.kind === "wreck") {
      const m = getCove(this.ctx)?.mark(hit.id);
      if (m) return [m.x, 0, m.z];
      return this.worldPosition({ kind: "landmark", id: "wreck-cove" });
    }
    if (hit.kind === "landmark") {
      if (hit.id === HARBOUR_TUG) { if (hit.at) return hit.at; const T = getSim(this.ctx)?.tugs; return T?.count ? [T.x[0], 0, T.z[0]] : null; }
      const id = canonicalPlaceId(hit.id);
      const place = this.placeOf(id);
      if (place) return place.ground;
      const lm = L.landmarks.find((l) => l.id === id)
        ?? (id === "reserve-anchorage" ? L.landmarks.find((l) => l.id === "warehouse") : undefined);
      if (lm) return [...lm.position];
      const entry = this.placeEntryOf(id);
      return entry ? [entry.anchor[0], L.seaLevel ?? 0, entry.anchor[2]] : null;
    }
    if (hit.at) return [hit.at[0], 0, hit.at[2]];
    const deck = this.deckAnchor(hit.id);
    if (deck) return [deck[0], 0, deck[2]];
    // a chain without a pier lives in the Far Ports
    const far = L.landmarks.find((l) => l.id === "far-ports");
    return far ? [...far.position] : null;
  }

  screenPosition(hit: PickHit, out: ScreenPoint = { x: 0, y: 0, visible: false }): ScreenPoint | null {
    const L = this.layout;
    if (!L) return null;
    this.begin();
    if (hit.kind === "boat") {
      const i = this.boatIndex(hit.id), sim = getSim(this.ctx);
      if (i < 0 || !sim) return null;
      return this.project(sim.pose.position[i * 3], this.mastTop(i) + 1.5, sim.pose.position[i * 3 + 2], out);
    }
    if (hit.kind === "landmark") {
      if (hit.id === HARBOUR_TUG) { if (hit.at) return this.project(hit.at[0], 6, hit.at[2], out); const T = getSim(this.ctx)?.tugs; return T?.count ? this.project(T.x[0], 6, T.z[0], out) : null; }
      const id = canonicalPlaceId(hit.id);
      const lantern = id === "pharos" ? this.ctx.services.get("lighthouse")?.lanternPosition : undefined;
      if (lantern) return this.project(lantern.x, lantern.y + 7, lantern.z, out);
      const place = this.placeOf(id);
      if (place) return this.project(place.top[0], place.top[1], place.top[2], out);
      const anchor = this.anchorOf(id);
      if (anchor) return this.project(anchor[0], anchor[1], anchor[2], out);
      const lm = L.landmarks.find((l) => l.id === id)
        ?? (id === "reserve-anchorage" ? L.landmarks.find((l) => l.id === "warehouse") : undefined);
      if (lm) return this.project(lm.position[0], lm.position[1] + 10, lm.position[2], out);
      // a set piece prints its name over its crest (the place index's anchor): the tag stands just above it
      const entry = this.placeEntryOf(id);
      return entry ? this.project(entry.anchor[0], entry.anchor[1] + 6, entry.anchor[2], out) : null;
    }
    if (hit.kind === "wreck") {
      const m = getCove(this.ctx)?.mark(hit.id);
      return m ? this.project(m.x, m.y + m.top + 1, m.z, out) : this.screenPosition({ kind: "landmark", id: "wreck-cove" }, out);
    }
    if (hit.kind === "yard") {
      const w = yardHullPosition(this.ctx, hit.id);
      if (w) return this.project(w[0], w[1] + YARD_TOP + 1.5, w[2], out);
      const yard = plotFor(L, "slipway");
      return yard ? this.project(yard.position[0], yard.position[1] + civicTop("shipyard"), yard.position[2], out) : null;
    }
    const at = hit.at ?? this.deckAnchor(hit.id);
    if (at) return this.project(at[0], at[1] + 3, at[2], out);
    const w = this.worldPosition(hit);
    return w ? this.project(w[0], 8, w[2], out) : null;
  }
}

/**
 * The UI picker. Boats come from the fleet's picker when it is registered (exact rendered hulls, and
 * its setHover/setSelected drive the in-world highlight); a miss falls back to the forgiving
 * screen-space test so a 3-px skiff at overview zoom can still be hovered. Landmarks, piers and sea
 * areas always come from the analytic picker (the fleet does not know about piers or areas).
 */
export class UIPicking implements PickingService {
  private readonly own: AnalyticPicking;
  constructor(private readonly ctx: EngineContext) { this.own = new AnalyticPicking(ctx); }
  beginFrame(): void { this.own.beginFrame(); }
  endFrame(): void { this.own.endFrame(); }
  canvasRect() { return this.own.canvasRect(); }
  dispose(): void {
    const world = getWorldPicking(this.ctx);
    world?.setHover?.(null);
    world?.setSelected?.(null);
    if (this.ctx.uniforms) landmarkHover(this.ctx.uniforms).set(null);
    getCove(this.ctx)?.focus?.(null, null);
    this.setChartLens("off");
    letteringHover.uHoverK.value = 0;
    this.own.dispose();
  }

  choices(clientX: number, clientY: number): PickHit[] {
    // The fleet's exact rendered-hull pick is already a direct hit: no chooser and no analytic all-boat scan.
    if (getWorldPicking(this.ctx)?.pick(clientX, clientY)?.kind === "boat") return [];
    const candidates = this.own.boatCandidates(clientX, clientY, true);
    if (candidates[0]?.direct) return [];
    // at Atlas a place under the finger answers before a crowd of flecks (no chooser)
    if (this.own.atlasAltitude && candidates.length && !AnalyticPicking.meant(candidates[0]) && this.own.pickPlaces(clientX, clientY)) return [];
    return candidates.slice(0, 5).map(({ id }) => ({ kind: "boat", id }));
  }

  pick(clientX: number, clientY: number, coarse = false): PickHit | null {
    const fleet = getWorldPicking(this.ctx)?.pick(clientX, clientY);
    if (fleet?.kind === "boat") {
      const candidate = this.own.fleetBoatCandidate(fleet.id, clientX, clientY)
        ?? { id: fleet.id, direct: true, distance: 0, depth: 0 };
      return this.own.resolve(candidate, clientX, clientY);
    }
    return this.own.resolve(this.own.boatCandidates(clientX, clientY, coarse)[0], clientX, clientY);
  }

  hoverInfo(hit: PickHit): PlaceHoverInfo | null { return this.own.hoverInfo(hit); }
  groundAt(clientX: number, clientY: number): [number, number, number] | null { return this.own.groundAt(clientX, clientY); }

  screenPosition(hit: PickHit, out: ScreenPoint = { x: 0, y: 0, visible: false }): ScreenPoint | null {
    const world = getWorldPicking(this.ctx);
    if (hit.kind === "boat" && world) {
      const p = world.screenPosition("boat", hit.id);
      if (p.visible || p.x !== 0 || p.y !== 0) { out.x = p.x; out.y = p.y; out.visible = p.visible; return out; }
    }
    return this.own.screenPosition(hit, out);
  }

  worldPosition(hit: PickHit): [number, number, number] | null { return this.own.worldPosition(hit); }
  waterline(id: string, out?: ScreenPoint): ScreenPoint | null { return this.own.waterline(id, out); }
  hidden(id: string): boolean { return this.own.hidden(id); }

  private wreckHover: string | null = null;
  private wreckSelected: string | null = null;
  private letterGoal = 0;
  private lens: ChartLens = "off";
  private lensOwner: unknown = null;

  /** Sync any stored chart lens onto the world picker (handles picker registering after UI choice). */
  private syncWorldLens(): void {
    const wp = getWorldPicking(this.ctx) as { setChartLens?: (l: "grade" | "tide" | "flow" | "chain" | null) => void } | null | undefined;
    if (!wp || wp === this.lensOwner) return;
    this.lensOwner = wp;
    if (this.lens !== "off") wp.setChartLens?.(worldChartLens(this.lens));
  }

  /** P2-C the Chart Lens in force, handed to the world picker when it draws one (P2-A); always remembered here. */
  setChartLens(lens: ChartLens): void {
    this.lens = lens;
    const wp = getWorldPicking(this.ctx) as { setChartLens?: (l: "grade" | "tide" | "flow" | "chain" | null) => void } | null | undefined;
    this.lensOwner = wp ?? null;
    wp?.setChartLens?.(worldChartLens(lens));
  }
  get chartLens(): ChartLens { return this.lens; }

  /**
   * P2-C the ground box (min x, min z, max x, max z) of a hovered place whose name the sea prints: a harbour or a
   * district (hoverInfo's bounds), or a named water (its zone's polygon); null for a ship, a building or nothing.
   */
  letterBox(hit: PickHit | null): [number, number, number, number] | null {
    if (!hit || (hit.kind !== "harbour" && hit.kind !== "landmark")) return null;
    const info = this.own.hoverInfo(hit);
    if (info) return [info.bounds.minX, info.bounds.minZ, info.bounds.maxX, info.bounds.maxZ];
    if (hit.kind !== "landmark") return null;
    const zone = zoneFor(getLayout(this.ctx), hit.id);
    if (!zone?.polygon.length) return null;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const [x, z] of zone.polygon) { a = Math.min(a, x); b = Math.min(b, z); c = Math.max(c, x); d = Math.max(d, z); }
    return [a, b, c, d];
  }

  /** P2-C one frame of the water lettering's hover cue (the store's frame): eased, cut under reduced motion. */
  stepHover(delta: number, reduced: boolean): void {
    this.syncWorldLens();
    const k = letteringHover.uHoverK;
    if (k.value === this.letterGoal) return;
    k.value = reduced ? this.letterGoal : k.value + (this.letterGoal - k.value) * (1 - Math.exp(-Math.max(0, delta) * LETTER_HOVER_RATE));
    if (Math.abs(k.value - this.letterGoal) < 1e-3) k.value = this.letterGoal;
  }

  setHover(hit: PickHit | null): void {
    getWorldPicking(this.ctx)?.setHover(hit?.kind === "boat" ? hit.id : null);
    landmarkHover(this.ctx.uniforms).set(hit ? this.own.hoverSphere(hit) : null);
    const box = this.letterBox(hit);
    if (box) letteringHover.uHoverBox.value.set(box[0], box[1], box[2], box[3]);
    this.letterGoal = box ? 1 : 0;
    this.wreckHover = hit?.kind === "wreck" ? hit.id : null;
    getCove(this.ctx)?.focus(this.wreckHover, this.wreckSelected);
  }
  setSelected(hit: PickHit | null): void {
    getWorldPicking(this.ctx)?.setSelected(hit?.kind === "boat" ? hit.id : null);
    this.wreckSelected = hit?.kind === "wreck" ? hit.id : null;
    getCove(this.ctx)?.focus(this.wreckHover, this.wreckSelected);
  }
}
