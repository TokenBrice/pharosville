import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { runtimeLogoPath } from "../../lib/logos";
import { isAbort } from "../engine/failure";
import type { AssetStore } from "../engine/assets";
import { DECK, liveryFor, scarletSafe, TOPSIDE, TRIM } from "../fleet/livery";
import { indexVariants, pickVariant } from "../fleet/variants";
import { hashColor, rigFor } from "../model/classify";
import type { HarbourMaterials } from "../world/materials";
import { CIVIC_BASE, cloneKit, toWorld, worldGeometry, type LoadedPlot, type ManifestKind } from "./assemble";
import type { CivicBoards } from "./boards";
import { Embers } from "./fx";
import type { WorkerSlot } from "./workers";
import { allocateYard, type HullStage, type PrelaunchCoin, type YardPlace } from "./yard";

/**
 * THE SHIPYARD (D20): the registry's pre-launch coins as hulls under construction. Keels, frames and planked
 * hulls on the building berths, painted ones beside the slips, and the launching-soon ships fully rigged on the
 * six big slipways, dressed overall in signal flags. Each hull has its name board (logo + symbol) at the head
 * of its berth, facing the harbour's camera side. Shipwrights hammer at the hulls, the treadwheel cranes
 * run slowly on their rails. A coin that appears live leaves the yard (the sim sails it out from the Slipway).
 *
 * The whole yard is ONE merged kit mesh (retained when a coin launches); the name boards are painted into the
 * quarter's shared board atlas (boards.ts). A launched coin's hull, posts AND board leave together: its berth stays
 * empty until the registry's book (re-synced) puts the next coin there.
 */

const KIT = "/harbour/kit/";
const STAGE_NODE: Record<Exclude<HullStage, "rigged">, string> = { keel: "keel_only", ribs: "ribs", planked: "planked", painted: "painted" };
/** No canvas is bent on until she is launched (no sails, no covers): bare spars, dressed in flags. */
const DROP = /^(sail_main|sail_jib|sail_2|sail_extra|sail_cover|sail_cover_2|flag)$/;
/** Hull scale on a slip (the slips take ~34 m ships) and on a berth (13 m x 3.9 m: clear of the shed piers, which stand on the bay lines 7 m either side of the berth centre). */
const SLIP_SCALE = 1.75, BERTH_SCALE = 1.0;
/** Treadwheel radius of the cranes (cv_yard.py WHEEL_R): crane_N_wheel turns by slide / radius. */
const WHEEL_R = 2.5;
/** Name-board atlas slot: 4:1, 384×96 px lets all six slips and 37 berths fit in the shared 2048² atlas. */
export const YARD_BOARD_SLOT = { w: 384, h: 96 } as const;
/** International code flags, a bright run for dressing overall (sRGB), firewalled out of the One Scarlet band. */
export const SIGNAL: readonly string[] = ["#C8282E", "#F2C230", "#1F4EA0", "#F4F1E8", "#1C1C1C", "#2F7A3B", "#E07A1F"].map(scarletSafe);
/** Hull-frame height (m) above which `_brand > 0.5` LOD triangles are furled sails rather than waterline boot-top. */
const GHOST_SAIL_MIN_Y = 2.5;
/** Hull-frame vertical furl-morph travel (m) that identifies a furled sail vertex before `bakeMorph` clears morphs. */
const FURL_DISPLACEMENT_M = 0.05;

interface KitHullManifest { id: string; file: string; lod?: string; family: string; class: string; loa_m: number; nodes: Array<{ name: string; origin: [number, number, number] }> }

export interface YardHull {
  coin: PrelaunchCoin;
  stage: HullStage;
  slot: { kind: "slip" | "berth"; index: number } | null;
  /** World point of the keel on its slip / berth blocks (null when it has no slot). */
  position: [number, number, number] | null;
  /** Half length (m), for picking. */
  radius: number;
  launched: boolean;
}

interface Placed { place: YardPlace; frame: THREE.Matrix4; scale: number; loa: number; keel: number; hull?: THREE.BufferGeometry; extra?: THREE.BufferGeometry[]; board: THREE.Vector3; boardW: number }

/** Bake a morph target (absolute or relative) at `w` into the geometry, tagging moved vertices and refreshing bounds. */
function bakeMorph(mesh: THREE.Mesh, w: number): void {
  const g = mesh.geometry, mp = g.morphAttributes.position?.[0];
  if (!mp || w === 0) return;
  const pos = g.attributes.position as THREE.BufferAttribute;
  const furl = new Float32Array(pos.count);
  const v0 = new THREE.Vector3(), v1 = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const dx = g.morphTargetsRelative ? mp.getX(i) : mp.getX(i) - x;
    const dy = g.morphTargetsRelative ? mp.getY(i) : mp.getY(i) - y;
    const dz = g.morphTargetsRelative ? mp.getZ(i) : mp.getZ(i) - z;
    const nx = x + dx * w, ny = y + dy * w, nz = z + dz * w;
    v0.set(x, y, z).applyMatrix4(mesh.matrixWorld);
    v1.set(nx, ny, nz).applyMatrix4(mesh.matrixWorld);
    if (Math.abs(v1.y - v0.y) > FURL_DISPLACEMENT_M) furl[i] = 1;
    pos.setXYZ(i, nx, ny, nz);
  }
  pos.needsUpdate = true;
  g.setAttribute("_furl", new THREE.BufferAttribute(furl, 1));
  g.morphAttributes = {};
  mesh.morphTargetInfluences = undefined;
  mesh.morphTargetDictionary = undefined;
  g.computeVertexNormals();
  g.boundingBox = null;
  g.computeBoundingBox();
  g.boundingSphere = null;
  g.computeBoundingSphere();
}

const cLin = (hex: string) => new THREE.Color(hex);

const RED_LEAD = new THREE.Color(scarletSafe("#8E4430"));

/**
 * Strip dyed furled ghost-sail triangles from a single-mesh LOD hull (hull frame: y up from the waterline).
 * Boot-top vertices also carry `_brand > 0.5` at y ∈ [-0.16, +0.94 m] with zero furl displacement, so only
 * `_brand > 0.5` triangles with furl displacement (`_furl > 0.5`) or above hull-frame `y > 2.5 m` are dropped.
 */
function stripGhostSails(g: THREE.BufferGeometry): void {
  const bm = g.attributes._brand as THREE.BufferAttribute | undefined;
  const pos = g.attributes.position as THREE.BufferAttribute | undefined;
  const idx = g.index;
  if (!bm || !pos || !idx) return;
  const furl = g.attributes._furl as THREE.BufferAttribute | undefined;
  const isGhost = (i: number) => bm.getX(i) > 0.5 && ((furl ? furl.getX(i) > 0.5 : false) || pos.getY(i) > GHOST_SAIL_MIN_Y);
  const remap = new Int32Array(pos.count).fill(-1);
  const order: number[] = [];
  const nextIdx: number[] = [];
  let dropped = false;
  for (let t = 0; t + 2 < idx.count; t += 3) {
    const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
    if (isGhost(a) || isGhost(b) || isGhost(c)) { dropped = true; continue; }
    for (const v of [a, b, c]) {
      let nv = remap[v];
      if (nv < 0) { nv = order.length; remap[v] = nv; order.push(v); }
      nextIdx.push(nv);
    }
  }
  if (!dropped) return;
  for (const name of Object.keys(g.attributes)) {
    const attr = g.attributes[name] as THREE.BufferAttribute;
    const out = new Float32Array(order.length * attr.itemSize);
    for (let i = 0; i < order.length; i++) {
      const src = order[i];
      for (let c = 0; c < attr.itemSize; c++) out[i * attr.itemSize + c] = attr.getComponent(src, c);
    }
    g.setAttribute(name, new THREE.BufferAttribute(out, attr.itemSize));
  }
  g.setIndex(nextIdx);
}

/**
 * The livery role of a hull vertex's paint code (_paint.x), with fleet/shaders/pose.ts's boundaries: the deck runs
 * to 4.995 (its margin codes 4.0 … 4.98 are deck, never trim), the trim from there to 6.5.
 */
export function liveryRole(r: number): "topside" | "stripe" | "deck" | "roof" | null {
  if (r >= 1 && r < 2) return "topside";
  if (r >= 2.5 && r < 3.5) return "stripe";
  if (r >= 3.5 && r < 4.995) return "deck";
  if (r >= 4.995 && r < 6.5) return "stripe";
  if (r >= 6.5 && r < 7.5) return "roof";
  return null;
}

/**
 * Paint one hull geometry (hull frame: y up from the waterline, vec4 colour) in its coin's livery. Out of the
 * water the brand mask would paint the whole bottom: the brand colour keeps to the boot-top line at the
 * waterline, the underbody below it is red lead (a hull on the stocks).
 */
function paintLivery(g: THREE.BufferGeometry, coinId: string, family: string, brand: THREE.Color): void {
  const paint = g.attributes._paint as THREE.BufferAttribute | undefined, bm = g.attributes._brand as THREE.BufferAttribute | undefined;
  const col = g.attributes.color as THREE.BufferAttribute, pos = g.attributes.position as THREE.BufferAttribute;
  if (!paint && !bm) return;
  const lv = liveryFor(coinId, family);
  const top = cLin(TOPSIDE[lv.topside]), stripe = cLin(TRIM[lv.stripe]), deck = cLin(DECK[lv.deck]), roof = lv.roof ? cLin(TRIM[lv.roof]) : null;
  for (let i = 0; i < col.count; i++) {
    let c: THREE.Color | null = null;
    const r = paint ? paint.getX(i) : 0;
    const role = liveryRole(r);
    if (role === "topside") c = top; else if (role === "stripe") c = stripe; else if (role === "deck") c = deck; else if (role === "roof") c = roof;
    if (bm && bm.getX(i) > 0.5) { const y = pos.getY(i); c = y > -0.28 ? brand : RED_LEAD; }
    else if (r >= 1 && r < 2 && pos.getY(i) < -0.28) c = RED_LEAD;
    if (c) col.setXYZ(i, c.r, c.g, c.b);
  }
}

/** Keep only position / normal / colour(vec4), indexed (the merge needs one layout). */
function slim(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  for (const n of ["position", "normal", "color"]) if (g.attributes[n]) out.setAttribute(n, g.attributes[n]);
  out.setIndex(g.index);
  return out;
}

/** A box (vec4 colour, pattern id in alpha) for posts and boards' frames. */
function boxGeo(w: number, h: number, d: number, hex: string, pattern = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const c = cLin(hex), n = g.attributes.position.count, a = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b, pattern / 16], i * 4);
  g.setAttribute("color", new THREE.BufferAttribute(a, 4));
  g.deleteAttribute("uv");
  g.setIndex(Array.from({ length: n }, (_, i) => i));
  return g;
}

/** Triangle pennants strung along a polyline (dressing overall), vec4 colour. */
function dressingGeo(pts: THREE.Vector3[], size: number, seed: number): THREE.BufferGeometry {
  const P: number[] = [], C: number[] = [];
  const c = new THREE.Color();
  let k = seed;
  for (let s = 0; s + 1 < pts.length; s++) {
    const a = pts[s], b = pts[s + 1], len = a.distanceTo(b);
    const n = Math.max(2, Math.floor(len / (size * 1.25)));
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 0.7) / n;
      const p0 = a.clone().lerp(b, t0), p1 = a.clone().lerp(b, t1);
      // the line sags a little between its ends
      const sag = (t: number) => -Math.sin(Math.PI * t) * len * 0.04;
      p0.y += sag(t0); p1.y += sag(t1);
      const tip = p0.clone().lerp(p1, 0.5); tip.y -= size;
      c.set(SIGNAL[k++ % SIGNAL.length]);
      for (const v of [p0, tip, p1, p1, tip, p0]) { P.push(v.x, v.y, v.z); C.push(c.r, c.g, c.b, 0); }
    }
    // the dressing line itself
    const up = new THREE.Vector3(0, 0.05, 0);
    for (const v of [a, b, b.clone().add(up), a, b.clone().add(up), a.clone().add(up)]) { P.push(v.x, v.y, v.z); C.push(0.1, 0.09, 0.08, 0); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(C, 4));
  g.computeVertexNormals();
  g.setIndex(Array.from({ length: P.length / 3 }, (_, i) => i));
  return g;
}

export class Shipyard {
  readonly group = new THREE.Group();
  readonly hulls: YardHull[] = [];
  private mesh: THREE.Mesh | null = null;
  private indices = new Uint32Array(0);
  private readonly spans: Array<{ id: string; start: number; count: number }> = [];
  private readonly cranes: Array<{ node: THREE.Object3D; z: number; ph: number; wheel: { node: THREE.Object3D; z: number } | null }> = [];
  private placed: Placed[] = [];
  private readonly boardKeys: string[] = [];
  private readonly logos = new Set<HTMLImageElement>();
  private disposed = false;
  private offAbort?: () => void;
  /** Sawdust where the frames are being faired (two hulls, decorative). */
  private readonly dust: Embers[] = [];
  private launched = new Set<string>();
  private t = 0;

  private constructor(p: LoadedPlot, private readonly mats: HarbourMaterials, private readonly boards: CivicBoards) {
    this.group.name = "shipyard";
    p.nodes.forEach((n, name) => {
      if (!/^crane_\d+$/.test(name)) return;
      const w = p.nodes.get(`${name}_wheel`);
      this.cranes.push({ node: n, z: n.position.z, ph: this.cranes.length * 2.1, wheel: w ? { node: w, z: w.position.z } : null });
    });
  }

  static async build(p: LoadedPlot, mats: HarbourMaterials, boards: CivicBoards, coins: readonly PrelaunchCoin[], stageSpec: ManifestKind,
    assets: AssetStore, launchAt: [number, number] | null, lifetime?: AbortSignal): Promise<Shipyard> {
    const y = new Shipyard(p, mats, boards);
    const signal = lifetime && assets.signal ? AbortSignal.any([lifetime, assets.signal]) : lifetime ?? assets.signal;
    const cancel = () => y.dispose();
    const temporary = new Set<THREE.BufferGeometry | THREE.Material>();
    try {
      signal?.throwIfAborted();
      signal?.addEventListener("abort", cancel, { once: true });
      y.offAbort = () => signal?.removeEventListener("abort", cancel);
      try { await y.populate(p, coins, stageSpec, assets, launchAt, temporary, signal); }
      finally { for (const resource of temporary) resource.dispose(); }
      signal?.throwIfAborted();
      y.buildBoards();
      await boards.stage();
      signal?.throwIfAborted();
      for (const key of y.boardKeys) boards.show(key, true);
      return y;
    } catch (error) {
      y.dispose();
      throw error;
    }
  }

  private async populate(p: LoadedPlot, coins: readonly PrelaunchCoin[], stageSpec: ManifestKind, assets: AssetStore,
    launchAt: [number, number] | null, temporary: Set<THREE.BufferGeometry | THREE.Material>, signal?: AbortSignal): Promise<void> {
    const spec = p.spec;
    const slips = spec.slips ?? [], berths = spec.berths ?? [];
    // the launch slip first (where the sim's Slipway voyage starts), then the nearest; berths: front row, nearest the slips
    const slipW = slips.map((s, i) => ({ i, w: toWorld(p.root, s.origin) }));
    const slipOrder = slipW.sort((a, b) => (launchAt ? Math.hypot(a.w.x - launchAt[0], a.w.z - launchAt[1]) - Math.hypot(b.w.x - launchAt[0], b.w.z - launchAt[1]) : a.i - b.i)).map((s) => s.i);
    const berthOrder = berths.map((b, i) => ({ i, b })).sort((a, b) => b.b.origin[2] - a.b.origin[2] || a.b.origin[0] - b.b.origin[0]).map((x) => x.i);
    const plan = allocateYard(coins, slipOrder, berthOrder);

    // the stage hulls (keel / ribs / planked / painted) and the kit hulls the rigged ones need
    const stages = await cloneKit(assets, CIVIC_BASE + stageSpec.file, temporary, signal);
    signal?.throwIfAborted();
    this.mats.apply(stages);
    stages.updateMatrixWorld(true);
    const stageGeo = new Map<string, THREE.Mesh>();
    stages.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) stageGeo.set(m.name, m); });
    const keelBottom = stageSpec.keel_bottom_y ?? -1.2;

    let kit: { hulls: KitHullManifest[] } = { hulls: [] };
    try { kit = await assets.json<{ hulls: KitHullManifest[] }>(KIT + "manifest.json"); } catch (error) {
      if (isAbort(error)) throw error; // only missing kit data falls back to painted
    }
    signal?.throwIfAborted();
    const index = indexVariants(kit.hulls);
    const kitCache = new Map<string, Promise<{ root: THREE.Object3D; man: KitHullManifest; keel: number } | null>>();
    const kitHull = (family: string) => {
      const id = pickVariant(index, family, "medium");
      const man = kit.hulls.find((h) => h.id === id);
      if (!id || !man) return Promise.resolve(null);
      // Full hulls live in the deferred kit-full pack: the yard always bakes the eager kit-lod mesh.
      if (!man.lod) return Promise.resolve(null);
      const url = KIT + man.lod;
      let pr = kitCache.get(id);
      if (!pr) {
        pr = cloneKit(assets, url, temporary, signal).then((root) => {
          signal?.throwIfAborted();
          root.traverse((o) => { if (DROP.test(o.name)) o.visible = false; });
          this.mats.apply(root);
          root.updateMatrixWorld(true);
          root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.morphTargetInfluences) bakeMorph(m, 1); });
          root.updateMatrixWorld(true);
          const bb = new THREE.Box3();
          root.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh && (m.name === "hull" || m.name === "lod")) bb.expandByObject(m);
          });
          return { root, man, keel: bb.isEmpty() ? -1.4 : bb.min.y };
        }, (error: unknown) => {
          signal?.throwIfAborted();
          if (isAbort(error)) throw error;
          return null;
        });
        kitCache.set(id, pr);
      }
      return pr;
    };

    const rot = new THREE.Matrix4().makeRotationY(Math.PI / 2); // hull +x (bow) → slot −z (away from the water)
    for (const place of plan) {
      const slot = place.slot;
      if (!slot) { this.hulls.push({ coin: place.coin, stage: place.stage, slot: null, position: null, radius: 0, launched: false }); continue; }
      const nodeName = slot.kind === "slip" ? slips[slot.index].name : berths[slot.index].name;
      const node = p.nodes.get(nodeName);
      if (!node) continue;
      node.updateWorldMatrix(true, false);
      const scale = slot.kind === "slip" ? SLIP_SCALE : BERTH_SCALE;
      const family = rigFor(place.coin.pegType);
      const brand = new THREE.Color(scarletSafe(place.coin.brandColor ?? hashColor(place.coin.id)));
      let hull: THREE.BufferGeometry | null = null;
      const extra: THREE.BufferGeometry[] = [];
      let keel = keelBottom, loa = stageSpec.loa_m ?? 13;
      const frameOf = (k: number) => new THREE.Matrix4().copy(node.matrixWorld)
        .multiply(new THREE.Matrix4().makeTranslation(0, -k * scale, 0)).multiply(rot).multiply(new THREE.Matrix4().makeScale(scale, scale, scale));

      if (place.stage === "rigged") {
        const kh = await kitHull(family);
        signal?.throwIfAborted();
        if (kh) {
          keel = kh.keel; loa = kh.man.loa_m;
          const frame = frameOf(keel);
          const parts: THREE.BufferGeometry[] = [];
          kh.root.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh || !o.visible || (m.material as THREE.Material).name !== "hb_kit") return;
            let vis = true;
            for (let q: THREE.Object3D | null = o; q; q = q.parent) if (!q.visible) vis = false;
            if (!vis) return;
            const g = worldGeometry(m, ["_paint", "_brand", "_furl"]);
            if (m.name === "lod") stripGhostSails(g);
            if (m.name === "hull" || m.name === "deck" || m.name === "lod") paintLivery(g, place.coin.id, family, brand);
            parts.push(slim(g.applyMatrix4(frame)));
            g.dispose();
          });
          hull = parts.length ? mergeGeometries(parts, false) : null;
          for (const part of parts) part.dispose();
          // dressed overall: bow → masthead → stern
          const at = (n: string) => { const o = kh.man.nodes.find((x) => x.name === n)?.origin; return o ? new THREE.Vector3(...o).applyMatrix4(frame) : null; };
          const head = at("masthead_light"), bow = at("bow_cleat"), stern = at("stern_cleat");
          if (head && bow && stern) {
            const bowTip = bow.clone().add(new THREE.Vector3().subVectors(bow, stern).normalize().multiplyScalar(2.4 * scale));
            extra.push(dressingGeo([bowTip, head, stern], 0.85 * scale, place.coin.id.length));
          }
        }
      }
      if (!hull) {
        const stage = place.stage === "rigged" ? "painted" : place.stage;
        const src = stageGeo.get(STAGE_NODE[stage]);
        if (!src) continue;
        const frame = frameOf(keel);
        const g = worldGeometry(src, ["_paint", "_brand"]);
        if (stage === "painted") paintLivery(g, place.coin.id, family, brand);
        hull = slim(g.applyMatrix4(frame));
        g.dispose();
      }
      // the name board at the head of the berth (land end), on two posts
      const back = (loa * scale) / 2 + (slot.kind === "slip" ? 3.5 : 2.2);
      const boardAt = new THREE.Vector3(0, 0, 0).applyMatrix4(node.matrixWorld);
      const dir = new THREE.Vector3(0, 0, -1).transformDirection(node.matrixWorld).setY(0).normalize();
      boardAt.addScaledVector(dir, back);
      boardAt.y = toWorld(p.root, [0, 0.4, 0]).y;
      const boardW = slot.kind === "slip" ? 6.2 : 4.2;
      this.placed.push({ place, frame: frameOf(keel), scale, loa, keel, hull, extra, board: boardAt, boardW });
      // the keel on the blocks (the UI's pick segment runs up from here)
      const centre = new THREE.Vector3(0, 0, 0).applyMatrix4(node.matrixWorld);
      this.hulls.push({ coin: place.coin, stage: place.stage, slot, position: [centre.x, centre.y, centre.z], radius: (loa * scale) / 2, launched: false });
    }
    this.rebuild();
    // sawdust: a pale drift of specks over the two front-row hulls in frame / being planked
    for (const pl of this.placed.filter((x) => x.place.stage === "ribs" || x.place.stage === "planked").slice(0, 2)) {
      const at = new THREE.Vector3(0, 1.6, 0).applyMatrix4(pl.frame);
      const e = new Embers(at, 28, 97 + this.dust.length);
      e.u.uColor.value.setRGB(0.95, 0.8, 0.55);
      e.points.name = "shipyard-sawdust";
      this.dust.push(e);
      this.group.add(e.points);
    }
  }

  /** Merge once; a launch changes only the retained index prefix, including its board posts. */
  private rebuild(): void {
    if (!this.mesh) {
      const parts: THREE.BufferGeometry[] = [], posts: THREE.BufferGeometry[] = [];
      const face = new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2);
      let start = 0;
      for (const pl of this.placed) {
        const first = parts.length;
        if (!pl.hull) continue;
        parts.push(pl.hull, ...(pl.extra ?? []));
        const side = new THREE.Vector3(face.z, 0, -face.x);
        for (const s of [-1, 1]) {
          const post = boxGeo(0.18, 2.6, 0.18, "#5B4632", 1);
          post.translate(pl.board.x + side.x * s * (pl.boardW / 2 - 0.3), pl.board.y + 1.3, pl.board.z + side.z * s * (pl.boardW / 2 - 0.3));
          parts.push(post); posts.push(post);
        }
        const count = parts.slice(first).reduce((n, g) => n + g.index!.count, 0);
        this.spans.push({ id: pl.place.coin.id, start, count }); start += count;
      }
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      for (const post of posts) post.dispose();
      if (!geo) throw new Error("Could not merge shipyard hulls");
      this.releaseParts();
      this.indices = Uint32Array.from(geo.index!.array);
      geo.index!.setUsage(THREE.DynamicDrawUsage);
      geo.computeBoundingSphere();
      this.mesh = new THREE.Mesh(geo, this.mats.kit());
      this.mesh.name = "shipyard-hulls";
      this.mesh.castShadow = true;
      this.mesh.receiveShadow = true;
      this.mesh.matrixAutoUpdate = false;
      this.mesh.updateMatrix();
      this.group.add(this.mesh);
    }
    const g = this.mesh.geometry, index = g.index!;
    let count = 0;
    for (const span of this.spans) {
      if (this.launched.has(span.id)) continue;
      index.array.set(this.indices.subarray(span.start, span.start + span.count), count);
      count += span.count;
    }
    if (count) { index.clearUpdateRanges(); index.addUpdateRange(0, count); index.needsUpdate = true; }
    g.setDrawRange(0, count);
    this.mesh.visible = count > 0;
  }

  private releaseParts(): void {
    for (const pl of this.placed) {
      pl.hull?.dispose();
      pl.extra?.forEach((g) => g.dispose());
      delete pl.hull;
      delete pl.extra;
    }
  }

  private buildBoards(): void {
    const face = new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2), side = new THREE.Vector3(face.z, 0, -face.x), up = new THREE.Vector3(0, 1, 0);
    const ctx = this.boards.ctx;
    for (const pl of this.placed) {
      const slot = this.boards.alloc(YARD_BOARD_SLOT.w, YARD_BOARD_SLOT.h);
      if (!slot || !ctx) continue;
      this.boards.paint(slot, () => this.drawBoard(ctx, pl.place, slot.x, slot.y, slot.w, slot.h, () => this.boards.touch(slot)));
      const w = pl.boardW, h = w * (slot.h / slot.w);
      const centre = pl.board.clone().setY(pl.board.y + 2.6 + h / 2 - 0.25).addScaledVector(face, 0.12);
      const key = `yard:${pl.place.coin.id}`;
      this.boardKeys.push(key);
      this.boards.place(key, slot, { centre, right: side.clone(), up, w, h }, false);
    }
  }

  private drawBoard(ctx: CanvasRenderingContext2D, place: YardPlace, x: number, y: number, w: number, h: number, done: () => void): void {
    const c = place.coin;
    const k = Math.min(w / 512, h / 128); // proportional to the atlas slot so 384×96 boards keep every inset and glyph crisp
    const pad = 6 * k;
    ctx.save();
    ctx.fillStyle = "#1E2833";
    ctx.fillRect(x + pad, y + pad, w - 2 * pad, h - 2 * pad);
    ctx.strokeStyle = "#C99A3E"; ctx.lineWidth = 5 * k;
    ctx.strokeRect(x + pad + 5 * k, y + pad + 5 * k, w - 2 * pad - 10 * k, h - 2 * pad - 10 * k);
    const r = (h - 2 * pad) * 0.36, cxr = x + pad + 14 * k + r, cyr = y + h / 2, inset = 4 * k;
    ctx.fillStyle = "#F3EFE6";
    ctx.beginPath(); ctx.arc(cxr, cyr, r, 0, Math.PI * 2); ctx.fill();
    // symbol in gilt caps, fitted to the board
    const tx = cxr + r + 16 * k, tw = x + w - pad - 18 * k - tx;
    const minSize = Math.max(10, Math.round(22 * k));
    let size = Math.max(minSize, Math.round(54 * k));
    ctx.font = `600 ${size}px Georgia, 'Times New Roman', serif`;
    const label = c.symbol.toUpperCase();
    while (size > minSize && ctx.measureText(label).width > tw) {
      size = Math.max(minSize, size - Math.max(1, Math.round(2 * k)));
      ctx.font = `600 ${size}px Georgia, 'Times New Roman', serif`;
    }
    ctx.fillStyle = "#E8C46A";
    ctx.textBaseline = "middle";
    ctx.fillText(label, tx, cyr - 10 * k);
    ctx.font = `italic ${Math.max(8, Math.round(22 * k))}px Georgia, 'Times New Roman', serif`;
    ctx.fillStyle = "#B9C2C8";
    const stageWord: Record<HullStage, string> = { keel: "keel laid", ribs: "in frame", planked: "planked", painted: "painted", rigged: "awaiting launch" };
    ctx.fillText(stageWord[place.stage], tx, cyr + 30 * k);
    ctx.restore();
    const monogram = () => {
      ctx.save();
      ctx.fillStyle = c.brandColor ?? hashColor(c.id);
      ctx.beginPath(); ctx.arc(cxr, cyr, r - inset, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#FFFFFF"; ctx.font = `700 ${Math.round(r * 0.9)}px Georgia, serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(c.symbol.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase(), cxr, cyr + 2 * k);
      ctx.restore();
      done();
    };
    if (!c.logo) { monogram(); return; }
    const img = new Image();
    this.logos.add(img);
    const finish = () => {
      img.onload = img.onerror = null;
      return this.logos.delete(img) && !this.disposed;
    };
    img.onload = () => {
      if (!finish()) return;
      ctx.save();
      ctx.beginPath(); ctx.arc(cxr, cyr, r - inset, 0, Math.PI * 2); ctx.clip();
      const s = (r - inset) * 2 * 0.86;
      ctx.drawImage(img, cxr - s / 2, cyr - s / 2, s, s);
      ctx.restore();
      done();
    };
    img.onerror = () => { if (finish()) monogram(); };
    img.src = runtimeLogoPath(c.logo);
  }

  /** Coins live in the payload leave the yard. */
  setLaunched(ids: ReadonlySet<string>): void {
    let changed = false;
    for (const h of this.hulls) {
      const l = ids.has(h.coin.id);
      if (l !== h.launched) { h.launched = l; changed = true; }
    }
    if (!changed) return;
    this.launched = new Set(this.hulls.filter((h) => h.launched).map((h) => h.coin.id));
    this.gangDirty = true;
    for (const pl of this.placed) this.boards.show(`yard:${pl.place.coin.id}`, !this.launched.has(pl.place.coin.id));
    this.rebuild();
  }

  /** Cranes run slowly on their rails; shipwrights at the hulls. */
  update(dt: number, moving: boolean, night: number, wind: { to: readonly [number, number]; k: number }, camera: THREE.PerspectiveCamera, viewportH: number): void {
    if (moving) this.t += dt;
    // by day only (the gang works in daylight); a faint drift, never a fountain
    for (const d of this.dust) {
      d.update(dt, 0.6 * (1 - night), 1.1, 1.8, wind.to, wind.k, camera, viewportH, 0, moving);
      d.u.uGain.value = 0.45 * (1 - night);
    }
    for (const c of this.cranes) {
      // long, eased travels with pauses: a working crane, not a pendulum
      const s = Math.sin(this.t * (2 * Math.PI / 95) + c.ph);
      const off = 12 * Math.sign(s) * Math.pow(Math.abs(s), 0.6);
      c.node.position.z = c.z + off;
      // the treadwheel rides along on the sledge and turns as if it drove it
      if (c.wheel) { c.wheel.node.position.z = c.wheel.z + off; c.wheel.node.rotation.x = off / WHEEL_R; }
    }
  }

  /** The gang's stations (static; recomputed when a hull leaves the yard). */
  private gang: WorkerSlot[] = [];
  private gangDirty = true;

  private stations(): WorkerSlot[] {
    const building = this.placed.filter((pl) => !this.launched.has(pl.place.coin.id));
    const rank = (pl: Placed) => ["rigged", "painted", "planked", "ribs", "keel"].indexOf(pl.place.stage);
    const order = [...building].sort((a, b) => rank(a) - rank(b));
    const out: WorkerSlot[] = [];
    const p = new THREE.Vector3(), hp = new THREE.Vector3();
    // one at every hull, a second at every other one, the most advanced first
    for (let pass = 0; pass < 2; pass++) {
      order.forEach((pl, i) => {
        if (pass === 1 && i % 2 === 1) return;
        const side = (pass === 0 ? 1 : -1) * (pl.scale * 2.3 + 0.7) / pl.scale;
        const along = (((i * 37 + pass * 11) % 7) / 7 - 0.5) * pl.loa * 0.7;
        // hull frame (+x bow, +z starboard, y up from the waterline): beside the hull, feet on the floor the keel rests on
        p.set(along, pl.keel, side).applyMatrix4(pl.frame);
        hp.set(along, pl.keel, 0).applyMatrix4(pl.frame);
        out.push({ x: p.x, y: p.y - 0.35, z: p.z, h: Math.atan2(hp.x - p.x, hp.z - p.z), gait: 0, hammer: 1, tempo: 0.7 + ((i * 13) % 5) * 0.12, visible: true });
      });
    }
    return out;
  }

  /** Fill worker slots: shipwrights hammering beside the hulls still building. */
  workers(out: WorkerSlot[]): void {
    if (this.gangDirty) { this.gang = this.stations(); this.gangDirty = false; }
    for (let k = 0; k < out.length; k++) {
      const g = this.gang[k], w = out[k];
      if (!g) { w.visible = false; continue; }
      Object.assign(w, g);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offAbort?.();
    for (const img of this.logos) {
      img.onload = img.onerror = null;
      img.removeAttribute("src");
    }
    this.logos.clear();
    for (const key of this.boardKeys) this.boards.remove(key);
    this.mesh?.geometry.dispose();
    this.releaseParts();
    for (const d of this.dust) d.dispose();
  }
}
