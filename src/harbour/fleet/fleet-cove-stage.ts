import * as THREE from "three";
import { isAbort } from "../engine/failure";
import type { EngineContext } from "../engine/types";
import { inPoly } from "../layout/geometry";
import type { HarbourLayout, HullClass } from "../layout/types";
import { daysSinceDeath } from "../model/obituary";
import type { HarbourModel } from "../model/types";
import { coastDistance } from "../sim/obstacles";
import type { HarbourSim } from "../sim/sim";
import type { FleetUniforms } from "./fleet-material";
import { loadWreckKit, type Kit, type WreckItem } from "./hull-kit";
import { hash01, wreckScale } from "./variants";
import { buildWreath, composeCove, CoveService, EpitaphBoards, freshDeath, PATINA_FRESH, PERCH_ITEMS, topVertex, WRECK_TINT, wreckPatina, type CoveDead, type CoveMark, type CovePiece, type CoveSlot } from "./wreck-cove";

/**
 * How far a water-staged sand wreck settles below the sea (m): 0.8 m at scale 1, but never more than a third of her own
 * hull height above her origin (`hullTop`, unscaled), so a dinghy or skiff keeps an unmistakable broken hull above
 * the water while the big hulks still sit dramatically awash.
 */
export function waterDraft(hullTop: number, scale: number): number {
  return Math.min(0.8, Math.max(0, hullTop) * 0.32) * scale;
}

/**
 * The hull's own top (m, unscaled) for the water draft: the #bare mesh when the kit bakes one, so the ~2.15 m
 * epitaph post in the full mesh cannot sink a skiff or dinghy underwater.
 */
export function wreckHullTop(it: Pick<WreckItem, "full" | "bare">): number {
  const hull = it.bare ?? it.full;
  return (hull.boundingBox ?? (hull.computeBoundingBox(), hull.boundingBox))?.max.y ?? 3;
}

/**
 * The fresh wreath's height on its post: half its size above the footing, the footing never below the sea (a water
 * slot's post stands in the shallows, its wreath above the waterline, never on the seabed), and never above the lamp.
 */
export function wreathHeight(ground: number, sea: number, k: number, lampY: number): number {
  const y = Math.max(ground + 0.5 * k, sea + 0.35);
  return Math.max(sea + 0.35, Math.min(y, lampY - 0.1 * k));
}

/** The kit's v1 hulks: a dead coin's hull in the fleet, and the cove's wrecks when kit v2 is absent. */
export const WRECK_KITS = ["wreck_a", "wreck_b", "wreck_c"];
/** The dead coins with the biggest peak cap get full-size, detailed hulks; the rest lie smaller. */
const DETAILED_WRECKS = 16;
/** Wreck kit v2 (manifest `wreck_kit`): Wreck Cove's wrecks and its memorial furniture (wreck-cove.ts). */
export const COVE_ITEMS = ["wreck_great_hulk", "wreck_merchant_sunk", "wreck_stern_section", "wreck_capsized", "wreck_burned", "wreck_rib_cage",
  "wreck_mast_stump", "wreck_skiff", "wreck_dinghy", "wreck_cove_epitaph", "wreck_cove_bell", "wreck_cove_pennants",
  // the island's authored props (layout zones.wreckCove.props)
  "wreck_cove_driftwood", "wreck_cove_lobster_pots", "wreck_cove_warden_hut", "wreck_cove_lifeboat_station", "wreck_cove_tidepool",
  "wreck_cove_anchor", "wreck_cove_flotsam", "wreck_cove_gull_perches"];
const COVE_LAMP = new THREE.Color("#FFB36B");

interface WreckPose { inst: number; x: number; z: number; h: number; scale: number; heel: number; y: number; pitch: number }
interface WreckStaging { instances: WreckPose[]; boards: EpitaphBoards | null; pieces: CovePiece[]; marks: CoveMark[]; lamps: Array<[number, number, number]> }

/** The fleet's batch as the cove uses it: scenery instances and geometry in, no hull state out. */
export interface CoveBatchPort {
  /** The epitaph boards' atlas and its grid. */
  readonly uniforms: Pick<FleetUniforms, "uBoards" | "uBoardGrid">;
  /** The context, or null once the fleet has failed or been disposed. */
  ctx(): EngineContext | null;
  /** The batch, or null before it is built and once the fleet has failed or been disposed. */
  mesh(): THREE.BatchedMesh | null;
  kit(): Kit | null;
  layout(): HarbourLayout | null;
  geometryId(id: string): number | undefined;
  addGeometry(id: string, geometry: THREE.BufferGeometry): void;
  /** A scenery instance in the kit's own paint. */
  addInstance(geometry: number): number;
  /** Its data texels: lantern lit, highlight, tint and slot sentinel. */
  write(inst: number, lit: number, hi: number, r: number, g: number, b: number, slot: number): void;
  /** The coin has a boat in the installed model (no wreath is laid for her). */
  sailing(id: string): boolean;
}

/** Wreck Cove in the fleet's batch: its wrecks, memorial, nameboards, lanterns and fresh wreath (composition: wreck-cove.ts). */
export class FleetCoveStage {
  /** 'cove' service: where each dead coin lies, and the UI's focus on one (wreck-cove.ts). */
  readonly service = new CoveService(
    // P2-A: texel 1's rgb is WRECK_TINT × the piece's age wash (print.ts), kept through every focus rewrite
    (m, hi) => {
      const w = m.wash ?? PATINA_FRESH;
      this.port.write(m.inst, m.lit ? 1 : 0, hi, WRECK_TINT * w[0], WRECK_TINT * w[1], WRECK_TINT * w[2], m.board >= 0 ? -10 - m.board : -9);
    },
    // the selected coin's lantern also throws a brighter pool of light on the sand (dusk and night)
    (lamp) => {
      const lights = this.port.ctx()?.services.get("lights");
      if (this.glow >= 0) lights?.remove(this.glow);
      this.glow = lamp && lights ? lights.add("harbourlight", lamp, COVE_LAMP, 8) : -1;
    },
  );
  /** The cove as laid out (dev inspection: __harbour fleet.coveStage.pieces). */
  pieces: CovePiece[] = [];
  /** The last placement failed: the next model install places the wrecks again. */
  retry = false;
  private wrecks: WreckPose[] = [];
  private abort: AbortController | null = null;
  /** Wreck kit v2, once loaded. */
  private items: Map<string, WreckItem> | null = null;
  private boards: EpitaphBoards | null = null;
  private lights: number[] = [];
  private glow = -1;
  private wreath: THREE.Mesh | null = null;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, "YZX");
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor(private readonly port: CoveBatchPort) {}

  get wreckCount(): number { return this.wrecks.length; }

  /**
   * Dead coins (readings.wrecks) that are not payload boats: hulks beached up the Wreck Cove strand (the
   * sim's wreck slots: the island's beach slots / authored hulks first, then the boneyard), keel buried
   * in dry sand, heeled over 20-35°. The DETAILED_WRECKS biggest by peak cap are full-size hulks on the
   * best slots; the rest lie smaller and further gone along the same beach.
   * `kitPending`: wreck kit v2 is still to come, so a kit that has one places nothing yet.
   */
  place(model: HarbourModel, sim: HarbourSim | undefined, kitPending: boolean): void {
    this.abort?.abort();
    const port = this.port, ctx = port.ctx(), mesh = port.mesh();
    if (!ctx || !mesh) return;
    const controller = this.abort = new AbortController();
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
    const staging: WreckStaging = { instances: [], boards: null, pieces: [], marks: [], lamps: [] };
    const stages = this.stageWrecks(model, sim, staging, kitPending), preparation = ctx.services.get("preparation");
    const run = async () => {
      let done = false, published = false;
      try {
        while (!done) {
          const slice = (deadline: number) => {
            signal.throwIfAborted();
            do { done = !!stages.next().done; } while (!done && performance.now() < deadline);
          };
          if (preparation) await preparation.submit(slice, { signal }); else slice(Infinity);
        }
        if (preparation && staging.boards) await preparation.stageTexture(staging.boards.texture, { signal });
        signal.throwIfAborted();
        for (const w of this.wrecks) mesh.deleteInstance(w.inst);
        for (const w of staging.instances) mesh.setVisibleAt(w.inst, true);
        this.wrecks = staging.instances;
        if (staging.boards) {
          if (this.boards) this.boards.dispose(); else port.uniforms.uBoards.value.dispose();
          this.boards = staging.boards;
          port.uniforms.uBoards.value = staging.boards.texture; port.uniforms.uBoardGrid.value.copy(staging.boards.grid);
          this.pieces = staging.pieces; this.service.set(staging.marks);
          const lights = ctx.services.get("lights");
          for (const id of this.lights) lights?.remove(id);
          // P0-14: pool-and-bead lanterns only (point 0): the 16 real PointLights stay with the town's lamps
          this.lights = lights ? staging.lamps.map((lamp) => lights.add("cove_lantern", lamp, COVE_LAMP)) : [];
          this.layWreath(model.readings.wrecks);
        }
        published = true;
      } finally {
        stages.return(undefined);
        if (!published) {
          if (port.mesh() === mesh) for (const w of staging.instances) mesh.deleteInstance(w.inst);
          staging.boards?.dispose();
        }
      }
    };
    void run().catch((error: unknown) => {
      if (isAbort(error) || signal.aborted || port.mesh() !== mesh) return;
      this.retry = true;
      console.warn("[harbour] wreck placement unavailable", error);
    });
  }

  private stage(w: WreckPose, staging: WreckStaging): void {
    const mesh = this.port.mesh()!;
    mesh.setVisibleAt(w.inst, false);
    this.e.set(w.heel, w.h - Math.PI / 2, w.pitch, "YZX");
    this.m4.compose(this.v.set(w.x, w.y, w.z), this.q.setFromEuler(this.e), this.s.setScalar(w.scale));
    mesh.setMatrixAt(w.inst, this.m4);
    staging.instances.push(w);
  }

  private *stageWrecks(model: HarbourModel, sim: HarbourSim | undefined, staging: WreckStaging, kitPending: boolean): Generator<void> {
    if (this.items) { yield* this.stageCove(model, sim, staging); return; }
    if (kitPending && this.port.kit()?.manifest.wreck_kit) return; // the v2 cove lands shortly
    const L = sim?.layout;
    const kit = this.port.kit()!;
    const ground = this.port.ctx()?.services.get("ground");
    const taken = new Set<number>();
    if (sim) for (let i = 0; i < sim.pose.count; i++) if (model.boats[i]?.state === "wrecked" && sim.pose.slot[i] >= 0) taken.add(sim.pose.slot[i]);
    const gy = (x: number, z: number) => (ground ? ground.heightAt(x, z) : 0.5);
    // dry, open strand: sand above the waterline, no cliff or bank right over it
    const dry = (x: number, z: number) => {
      const h = gy(x, z);
      if (h < 0.12 || h > 3.2) return false;
      for (let a = -6; a <= 6; a += 3) for (let b = -6; b <= 6; b += 3) if (a * a + b * b <= 36 && gy(x + a, z + b) > h + 2.4) return false;
      return true;
    };
    type Spot = { x: number; z: number; h: number; big: boolean; loa: number };
    const spots: Spot[] = [];
    const near = (x: number, z: number, r: number) => spots.some((q) => Math.hypot(q.x - x, q.z - z) < r + q.loa * 0.3);
    let cx = 0, cz = 0, nc = 0;
    if (L) for (const w of L.wrecks) { cx += L.slots[w].x; cz += L.slots[w].z; nc++; }
    if (nc) { cx /= nc; cz /= nc; }
    if (L) for (const w of L.wrecks) {
      const s = L.slots[w];
      const big = !s.id.startsWith("wreck/bone");
      if (taken.has(w) || !dry(s.x, s.z) || near(s.x, s.z, (big ? L.loa[s.cls] : 6) * 0.3)) continue;
      spots.push({ x: s.x, z: s.z, h: s.heading, big, loa: big ? L.loa[s.cls] : 6 });
    }
    const live = new Set(model.boats.map((b) => b.id));
    const dead = model.readings.wrecks.filter((w) => !live.has(w.id)).sort((a, b) => (b.peakMcap ?? 0) - (a.peakMcap ?? 0));
    // more dry strand round the cove when its own slots run out
    const coast = L?.field?.coast ?? null;
    if (coast && nc && spots.length < dead.length) {
      const cand: Array<{ x: number; z: number; d: number }> = [];
      for (let z = cz - 140; z <= cz + 140; z += 3) {
        yield;
        for (let x = cx - 140; x <= cx + 140; x += 3) {
        const c = coastDistance(coast, x, z);
        if (c < -5 || c > -0.5) continue;
        cand.push({ x, z, d: Math.hypot(x - cx, z - cz) });
        }
      }
      cand.sort((p, q) => p.d - q.d);
      for (const p of cand) {
        yield;
        if (spots.length >= dead.length) break;
        if (near(p.x, p.z, 2.6) || !dry(p.x, p.z)) continue;
        const gx = coastDistance(coast, p.x + 1.5, p.z) - coastDistance(coast, p.x - 1.5, p.z), gz = coastDistance(coast, p.x, p.z + 1.5) - coastDistance(coast, p.x, p.z - 1.5);
        spots.push({ x: p.x, z: p.z, h: Math.atan2(-gx, -gz) + (hash01(`w${p.x},${p.z}`) - 0.5) * 1.4, big: false, loa: 6 });
      }
    }
    // the biggest dead take the best (authored, nearest the cove's heart) spots
    spots.sort((a, b) => b.loa - a.loa || Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
    for (let i = 0; i < Math.min(spots.length, dead.length); i++) {
      const s = spots[i], w = dead[i];
      const detailed = i < DETAILED_WRECKS;
      const kid = WRECK_KITS[(i * 7 + Math.floor(hash01(w.id) * 3)) % 3];
      const geom = this.port.geometryId(kid);
      const prop = kit.props.get(kid);
      if (geom == null || !prop) continue;
      const len = detailed ? Math.max(10, Math.min(16, s.loa * 0.85)) * (0.9 + 0.2 * hash01(w.id + "#s")) : Math.min(6.8, Math.max(4.4, s.loa * 0.6)) * (0.85 + 0.3 * hash01(w.id + "#s"));
      const scale = (len / prop.loa) * (detailed ? wreckScale(w.peakMcap) : 1);
      const inst = this.port.addInstance(geom);
      const side = hash01(w.id + "#side") < 0.5 ? -1 : 1;
      // the keel half-buried in the sand where she lies: the sand's own height, less the burial
      const sand = Math.min(gy(s.x, s.z), gy(s.x + Math.sin(s.h) * len * 0.3, s.z + Math.cos(s.h) * len * 0.3), gy(s.x - Math.sin(s.h) * len * 0.3, s.z - Math.cos(s.h) * len * 0.3));
      this.stage({
        inst, x: s.x, z: s.z, h: s.h, scale,
        heel: side * (0.3 + 0.24 * hash01(w.id + "#heel")),
        y: sand - (0.18 + 0.22 * hash01(w.id + "#y")) * len * 0.11,
        pitch: 0.03 + 0.07 * hash01(w.id + "#p"),
      }, staging);
      // smaller hulks: further gone, bleached
      const k = detailed ? 0.5 : 0.62;
      this.port.write(inst, 0, 0, k, k, k, -2);
      yield;
    }
  }

  /**
   * The wreck kit v2 into its reserved batch capacity (a kit that fails to load leaves the v1 hulks). False: the fleet
   * was disposed meanwhile and nothing is to be placed.
   */
  async load(ctx: EngineContext, mesh: THREE.BatchedMesh, manifest: Kit["manifest"]): Promise<boolean> {
    const port = this.port;
    let items: Map<string, WreckItem> | undefined;
    try {
      items = await loadWreckKit(ctx.assets, manifest, new Set(COVE_ITEMS), ctx.services.get("preparation"));
      if (port.mesh() !== mesh || ctx.signal?.aborted) {
        for (const it of items.values()) { it.full.dispose(); it.bare?.dispose(); }
        return false;
      }
      const geometries: Array<[string, THREE.BufferGeometry]> = [];
      for (const it of items.values()) {
        geometries.push([it.id, it.full]);
        if (it.bare) geometries.push([`${it.id}#bare`, it.bare]);
      }
      let cursor = 0;
      const preparation = ctx.services.get("preparation");
      while (cursor < geometries.length) {
        const slice = (deadline: number) => {
          if (port.mesh() !== mesh || ctx.signal?.aborted) throw new DOMException("Cove disposed", "AbortError");
          do {
            const [id, geometry] = geometries[cursor++];
            port.addGeometry(id, geometry);
          } while (cursor < geometries.length && performance.now() < deadline);
        };
        if (preparation) await preparation.submit(slice, { signal: ctx.signal }); else slice(Infinity);
      }
      if (port.mesh() !== mesh || ctx.signal?.aborted) throw new DOMException("Cove disposed", "AbortError");
      this.items = items;
    } catch (e) {
      if (items && this.items !== items) for (const item of items.values()) { item.full.dispose(); item.bare?.dispose(); }
      if (!port.mesh() || ctx.signal?.aborted || isAbort(e)) return false;
      console.warn("[harbour] fleet: wreck kit v2 failed, v1 hulks instead", e);
    }
    return true;
  }

  /**
   * WRECK COVE v2 (wreck-cove.ts): every dead coin a wreck from the v2 kit on the cove's slots, by peak cap; the
   * top 20 on the memorial arc above the wrack line (their own posts, lanterns lit at dusk), the rest with a post
   * beside the wreck. Nameboards from one canvas atlas; lanterns glow × uLamp and light the sand ('lights').
   */
  private *stageCove(model: HarbourModel, sim: HarbourSim | undefined, staging: WreckStaging): Generator<void> {
    const port = this.port, items = this.items!, ctx = port.ctx(), layout = port.layout();
    const L = sim?.layout;
    const ground = ctx?.services.get("ground");
    const coast = L?.field?.coast ?? null;
    const taken = new Set<number>();
    if (sim) for (let i = 0; i < sim.pose.count; i++) if (model.boats[i]?.state === "wrecked" && sim.pose.slot[i] >= 0) taken.add(sim.pose.slot[i]);
    // the island's authored cove (P7: every slot carries its rank and wreck kit, plus the memorial arc) when it has
    // one; else the sim's wreck slots, composed here
    type AuthoredSlot = { id: string; class: HullClass; position: [number, number, number]; headingRad: number; rank?: number; kit?: string; scale?: number; sits?: "sand" | "water" };
    const zone = layout?.zones.wreckCove as { slots?: AuthoredSlot[]; memorialArc?: Array<{ rank: number; position: [number, number, number]; headingRad: number; scale?: number }>;
      props?: Array<{ kind: string; position: [number, number, number]; headingRad: number; scale?: number; lit?: boolean }> } | undefined;
    const takenIds = new Set([...taken].map((w) => L?.slots[w]?.id));
    const authored = (zone?.slots ?? []).filter((s) => s.rank != null && s.kit && !takenIds.has(s.id));
    const slots: CoveSlot[] = authored.length
      ? authored.map((s) => ({ id: s.id, cls: s.class, x: s.position[0], z: s.position[2], h: s.headingRad, rank: s.rank!, kit: s.kit!, scale: s.scale ?? 1, sits: s.sits === "water" ? "water" : "sand" }))
      : L
        ? L.wrecks.filter((w) => !taken.has(w) && !L.slots[w].id.startsWith("wreck/bone")).map((w) => { const s = L.slots[w]; return { id: s.id, cls: s.cls, x: s.x, z: s.z, h: s.heading }; })
        : (zone?.slots ?? []).map((s) => ({ id: s.id, cls: s.class, x: s.position[0], z: s.position[2], h: s.headingRad }));
    const arc = authored.length ? (zone?.memorialArc ?? []).map((m) => ({ rank: m.rank, x: m.position[0], z: m.position[2], h: m.headingRad, scale: m.scale ?? 2.2 })) : [];
    const live = new Set(model.boats.map((b) => b.id));
    const dead: CoveDead[] = model.readings.wrecks.filter((w) => !live.has(w.id));
    const poly = layout?.zones.wreckCove?.polygon ?? [];
    const yaw = THREE.MathUtils.degToRad(layout?.camera.presets.overview?.yawDeg ?? 45);
    const env = coast && ground ? {
      coast: (x: number, z: number) => coastDistance(coast, x, z), ground: (x: number, z: number) => ground.heightAt(x, z),
      inside: (x: number, z: number) => poly.length < 3 || inPoly(x, z, poly), toViewer: [Math.sin(yaw), Math.cos(yaw)] as const,
    } : null;
    const pieces = staging.pieces = composeCove(dead, slots, env, arc);
    // the island's own props (bell, pennants, the warden's hut and lifeboat station, wrack clutter): furniture, no coin
    if (authored.length) for (const p of zone?.props ?? []) {
      if (!items.has(p.kind)) continue;
      pieces.push({ item: p.kind, x: p.position[0], z: p.position[2], h: p.headingRad, scale: p.scale ?? 1, water: false, coin: null, board: false, lit: p.lit === true, rank: -1 });
    }
    staging.boards = yield* EpitaphBoards.stages(dead);
    const boards = staging.boards;
    const gy = (x: number, z: number) => (ground ? ground.heightAt(x, z) : 0.5);
    const sea = layout?.seaLevel ?? 0;
    const marks: CoveMark[] = [];
    const now = Date.now();
    for (const p of pieces) {
      const it = items.get(p.item);
      if (!it) continue;
      const wreck = p.coin && p.item !== "wreck_cove_epitaph";
      const geom = port.geometryId(wreck && !p.board && it.bare ? `${it.id}#bare` : it.id);
      if (geom == null) continue;
      // baked pose (heel, burial): set on the sand under her (the lowest of her ends and middle), or on the sea
      const half = it.loa * p.scale * 0.32, fx = Math.sin(p.h) * half, fz = Math.cos(p.h) * half;
      // (a sand wreck in the shallows lies awash: her drifted sand and burial under the water)
      const hullTop = wreckHullTop(it);
      const y = it.sits === "water" ? sea : p.water ? sea - waterDraft(hullTop, p.scale) : Math.min(gy(p.x, p.z), (gy(p.x + fx, p.z + fz) + gy(p.x - fx, p.z - fz)) / 2) - 0.05;
      const inst = port.addInstance(geom);
      const board = p.coin && p.board ? boards.slotOf(p.coin.id) : -1;
      // P2-A age patina: the wreck's timber by how long she has lain here (register deathDate); posts and furniture fresh
      const wash = wreck ? wreckPatina(daysSinceDeath(p.coin!.deathDate, now)) : PATINA_FRESH;
      port.write(inst, p.lit ? 1 : 0, 0, WRECK_TINT * wash[0], WRECK_TINT * wash[1], WRECK_TINT * wash[2], board >= 0 ? -10 - board : -9);
      this.stage({ inst, x: p.x, z: p.z, h: p.h, scale: p.scale, heel: 0, y, pitch: 0 }, staging);
      // the lantern centre, through the piece's yaw (glTF +x → heading)
      let lamp: [number, number, number] | null = null;
      if (it.light && (!wreck || p.board)) {
        const th = p.h - Math.PI / 2, c = Math.cos(th), sn = Math.sin(th);
        const lx = it.light.x * p.scale, ly = it.light.y * p.scale, lz = it.light.z * p.scale;
        lamp = [p.x + lx * c + lz * sn, y + ly, p.z - lx * sn + lz * c];
      }
      let perch: [number, number, number] | null = null;
      if (wreck && PERCH_ITEMS.has(p.item) && it.loa * p.scale > 6) {
        const tv = topVertex(it.bare ?? it.full), th = p.h - Math.PI / 2, c = Math.cos(th), sn = Math.sin(th);
        perch = [p.x + (tv.x * c + tv.z * sn) * p.scale, y + tv.y * p.scale, p.z + (-tv.x * sn + tv.z * c) * p.scale];
      }
      if (p.coin) {
        const bb = it.full.boundingBox ?? (it.full.computeBoundingBox(), it.full.boundingBox);
        marks.push({ id: p.coin.id, inst, item: p.item, x: p.x, y, z: p.z, h: p.h, scale: p.scale, top: Math.max(1.5, (bb?.max.y ?? 3) * p.scale),
          len: it.loa * p.scale, memorial: !wreck, perch, lamp, lit: p.lit, board, wash });
      }
      if (p.lit && lamp) staging.lamps.push(lamp);
      yield;
    }
    staging.marks = marks;
  }

  /** A refresh still expires a wreath when its death ages out; unchanged wrecks/boards stay installed. */
  refreshWreath(dead: readonly CoveDead[]): void {
    if (this.items) this.layWreath(dead);
  }

  private layWreath(dead: readonly CoveDead[]): void {
    const ground = this.port.ctx()?.services.get("ground");
    this.placeWreath(dead.filter((w) => !this.port.sailing(w.id)), (x, z) => ground ? ground.heightAt(x, z) : 0.5);
  }

  /** A fresh wreath at the newest death's post while it is under WREATH_DAYS old (dev: ?wreath=1 forces one). */
  private placeWreath(dead: readonly CoveDead[], gy: (x: number, z: number) => number): void {
    const force = import.meta.env.DEV && new URLSearchParams(location.search).get("wreath") === "1";
    const fresh = force ? freshDeath(dead, Date.now(), Infinity) : freshDeath(dead, Date.now());
    const marks = fresh ? this.service.marksOf(fresh.id) : [];
    const m = marks.find((mark) => mark.memorial && mark.lamp) ?? marks.find((mark) => mark.lamp);
    const port = this.port, ctx = port.ctx();
    if (!m?.lamp || !ctx) { this.removeWreath(); return; }
    // Same death and placement retains the prepared wreath, including during an in-flight refresh.
    const f = m.h - Math.PI / 2, fx = Math.sin(f), fz = Math.cos(f), k = m.scale * 0.7;
    const x = m.lamp[0] + fx * 0.3 * k, z = m.lamp[2] + fz * 0.3 * k;
    const y = wreathHeight(gy(x, z), port.layout()?.seaLevel ?? 0, k, m.lamp[1]);
    const key = `${fresh!.id}:${x}:${y}:${z}:${f}:${k}`;
    if (this.wreath?.userData.preparationKey === key) return;
    this.removeWreath();
    const w = this.wreath = buildWreath();
    w.userData.preparationKey = key;
    w.scale.setScalar(k); w.position.set(x, y, z); w.rotation.set(-0.3, f, 0, "YXZ");
    w.updateMatrixWorld(); w.matrixAutoUpdate = false;
    const preparation = ctx.services.get("preparation");
    const publish = () => { if (port.ctx() === ctx && this.wreath === w) ctx.scene.add(w); };
    if (!preparation) { publish(); return; }
    void preparation.prepareGroup(w).then(publish).catch((error: unknown) => {
      if (port.ctx() !== ctx || this.wreath !== w) return;
      console.error("[harbour] wreath preparation failed", error);
      publish();
    });
  }

  private removeWreath(): void {
    if (!this.wreath) return;
    this.wreath.removeFromParent(); this.wreath.geometry.dispose();
    (this.wreath.material as THREE.Material).dispose(); this.wreath = null;
  }

  dispose(ctx: EngineContext): void {
    this.abort?.abort();
    this.removeWreath();
    const lights = ctx.services.get("lights");
    for (const id of this.lights) lights?.remove(id);
    this.lights.length = 0;
    if (this.glow >= 0) lights?.remove(this.glow);
    this.glow = -1;
    for (const item of this.items?.values() ?? []) { item.full.dispose(); item.bare?.dispose(); }
    if (this.boards) this.boards.dispose(); else this.port.uniforms.uBoards.value.dispose();
  }
}
