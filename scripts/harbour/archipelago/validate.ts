import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { NodeIO, type Document } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { Color, LinearSRGBColorSpace, Matrix4, Vector3 } from "three";
import sharp from "sharp";
import {
  buildOcclusionBVH, deserializeOcclusionBVH, raycastOcclusionBVH, segmentOccludedByBVH, type OcclusionBVH,
} from "../../../src/harbour/engine/bvh";
import type { BridgeSpanV3, HullClass, Vec2, Vec3 } from "../../../src/harbour/layout/types";
import { bridgeClearanceAt, pathUnderBridges, requiredClearance, type HullProfile } from "../../../src/harbour/sim/bridges";
import airDrafts from "../../../src/harbour/sim/hull-air-drafts.json";
import { blockedHops, buildSimLayout, profileFor, routeNodesAvoiding, spanAdmits, type SimLayout } from "../../../src/harbour/sim/layout-graph";
import { coastDistance, type CoastGrid } from "../../../src/harbour/sim/obstacles";
import { isAlarmScarlet } from "../../../src/harbour/world/woodblock-palette";
import {
  axis, box, capacity, cells, envelope, gateId, kitFootprint, local, PHAROS_BASE, PHAROS_PLATEAU, ports, WAREHOUSE, type World,
} from "./world";
import { FAIR, fairways, readCoast, SIZE } from "./sdf-gen";
import { GLB_BUDGET, KINDS, SLIP_NOTCH } from "./mesh-gen";

const { validateBytes } = createRequire(import.meta.url)("gltf-validator") as {
  validateBytes(data: Uint8Array): Promise<{ issues: { numErrors: number; messages: unknown[] } }>;
};

// ------------------------------------------------------------------ oriented footprints

/**
 * A headed hull is an oriented rectangle (half length along the bow, half beam across); a swinging hull
 * is the whole disk its rode allows. Separation is the exact gap between the two shapes.
 */
export interface Foot { id: string; x: number; z: number; r: number; poly: Vec2[]; reach: number }
export function foot(id: string, x: number, z: number, heading: number, length: number, beam: number, r = 0): Foot {
  const poly = r ? [[x, z] as Vec2] : box([x, z], heading, beam, length);
  return { id, x, z, r, poly, reach: r + (r ? 0 : Math.hypot(length, beam) / 2) };
}

function segmentDistance([ax, az]: Vec2, [bx, bz]: Vec2, [px, pz]: Vec2) {
  const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l)) : 0;
  return Math.hypot(ax + t * dx - px, az + t * dz - pz);
}

function inside(poly: Vec2[], [x, z]: Vec2) {
  if (poly.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % poly.length];
    const c = Math.sign((bx - ax) * (z - az) - (bz - az) * (x - ax));
    if (c && sign && c !== sign) return false;
    if (c) sign = c;
  }
  return true;
}

/** Gap between two convex polygons (a point is a 1-gon); negative when they overlap. */
export function polygonGap(a: Vec2[], b: Vec2[]) {
  if (a.some(p => inside(b, p)) || b.some(p => inside(a, p))) return -1;
  let d = Infinity;
  const edges = (p: Vec2[]) => p.length === 1 ? [[p[0], p[0]]] : p.map((q, i) => [q, p[(i + 1) % p.length]]);
  for (const [p, q] of edges(a)) for (const [s, t] of edges(b)) {
    // crossing edges overlap
    const d1 = (q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]);
    const d2 = (q[0] - p[0]) * (t[1] - p[1]) - (q[1] - p[1]) * (t[0] - p[0]);
    const d3 = (t[0] - s[0]) * (p[1] - s[1]) - (t[1] - s[1]) * (p[0] - s[0]);
    const d4 = (t[0] - s[0]) * (q[1] - s[1]) - (t[1] - s[1]) * (q[0] - s[0]);
    if (d1 * d2 < 0 && d3 * d4 < 0) return -1;
    d = Math.min(d, segmentDistance(p, q, s), segmentDistance(p, q, t), segmentDistance(s, t, p), segmentDistance(s, t, q));
  }
  return d;
}

export function separation(a: Foot, b: Foot) {
  if (Math.hypot(a.x - b.x, a.z - b.z) > a.reach + b.reach + 1) return Infinity;
  return polygonGap(a.poly, b.poly) - a.r - b.r;
}

export function witness(w: World, coast: CoastGrid) {
  const feet: Foot[] = [];
  const counts: Record<string, Record<string, number>> = {};
  const totals: Record<string, number> = {};
  function add(group: string, id: string, cls: HullClass, [x, , z]: Vec3, heading: number, r = 0) {
    const { length, beam } = envelope(cls), f = foot(id, x, z, heading, length, beam, r);
    assert(Math.abs(x) + f.reach < 768 && Math.abs(z) + f.reach < 768, "Off chart " + id);
    if (r) assert(coastDistance(coast, x, z) > r + 1, "Swing hits coast " + id);
    else {
      // Cover the oriented envelope with a <= 1 m lattice. Margin includes
      // half a sample diagonal, raster quantisation and R8 rounding.
      const d: Vec2 = [Math.sin(heading), Math.cos(heading)], p: Vec2 = [d[1], -d[0]];
      const nl = Math.ceil(length), nb = Math.ceil(beam);
      for (let i = 0; i <= nl; i++) for (let j = 0; j <= nb; j++) {
        const s = length * (i / nl - 0.5), t = beam * (j / nb - 0.5);
        assert(coastDistance(coast, x + d[0] * s + p[0] * t, z + d[1] * s + p[1] * t) > 1.65, "Hull hits coast " + id);
      }
    }
    for (const other of feet) assert(id !== other.id && separation(f, other) > 0, id + " overlaps " + other.id);
    feet.push(f);
    const classes = counts[group] ??= {};
    classes[cls] = (classes[cls] ?? 0) + 1;
    totals[group] = (totals[group] ?? 0) + 1;
  }
  for (const p of w.piers) {
    for (const b of p.berths) add(p.id, b.id, b.class, b.position, b.headingRad);
    for (const m of w.moorings.filter(m => m.chain === p.chain)) {
      const center = (m as typeof m & { boatCenter: Vec3 }).boatCenter;
      const swing = Math.hypot(m.position[0] - center[0], m.position[2] - center[2]);
      assert(m.swingRadius >= swing + envelope(m.class).radius, "Insufficient swing " + m.id);
      add(p.id, m.id, m.class, m.position, 0, m.swingRadius);
    }
  }
  for (const row of w.zones.farPorts!.rows) for (const p of row.slots)
    add("far", "far/" + feet.length, row.cls, p, 0, envelope(row.cls).radius + w.hull.loa[row.cls] * 0.15);
  const core = feet.length;
  for (const [id, req] of Object.entries(capacity)) for (const [cls, n] of Object.entries(req))
    assert((counts[id]?.[cls] ?? 0) >= n, id + " short on " + cls);
  for (const { chain, target, flags } of ports) {
    const pier = w.piers.find(p => p.chain === chain)!;
    assert(totals[pier.id] >= target && (counts[pier.id].flagship ?? 0) >= flags, "Short on " + chain);
  }
  assert(core >= 731);
  for (const p of w.zones.shoals!.slots) add("shoals", "shoal/" + feet.length, "medium", p, 0, 3 + envelope("medium").radius);
  for (const p of w.zones.reserveAnchorage!.slots) add("reserve", "reserve/" + feet.length, "large", p, 0, 2.5 + envelope("large").radius);
  for (const s of w.zones.wreckCove!.slots) add("wreck", s.id, s.class, s.position, s.headingRad);
  assert(totals.shoals === 20 && totals.reserve === 20 && totals.wreck === 88);
  return { core, all: feet.length, totals, counts, feet };
}

// ------------------------------------------------------------------ fairways, the arch and real hulls

function underside(span: BridgeSpanV3, s: number) {
  const p = span.underside;
  for (let i = 1; i < p.length; i++) if (s >= p[i - 1][0] && s <= p[i][0]) {
    const [a, y] = p[i - 1], [b, t] = p[i];
    return y + (s - a) * (t - y) / (b - a);
  }
  throw Error("Outside certified arch");
}

/** Every measured hull profile the fleet can draw: each class's tallest kit rig and every Titan at its true size. */
export function hullProfiles(w: World): Array<{ id: string; profile: HullProfile }> {
  const L = { loa: w.hull.loa, deckY: w.deckY, mast: w.hull.mastAboveDeck };
  return [
    ...w.hull.classes.map(cls => ({ id: cls, profile: profileFor(L, w.hull.loa[cls], envelope(cls).beam, cls) })),
    ...airDrafts.filter(h => h.id.startsWith("titan_"))
      .map(h => ({ id: h.id, profile: profileFor(L, h.loa_m, h.beam_m, h.class as HullClass) })),
  ];
}

export function navigation(w: World, coast: CoastGrid, feet: Foot[], sim: SimLayout = buildSimLayout(w, coast)) {
  const [grand, koi] = w.bridges;
  assert(w.bridges.length === 2 && grand.id === "bridge-heptastadion" && koi.id === "bridge-koi-garden");
  for (const b of w.bridges) {
    const joins = b.islands.map(id => w.islands.find(i => i.id === id));
    assert(joins.every(Boolean) && !joins.every(i => i?.chain), "Inter-chain bridge " + b.id);
  }
  assert.deepEqual(grand.islands, ["stroll-garden", "civic-acropolis"]);
  assert.deepEqual(koi.islands, ["stroll-garden", "stroll-garden"]);
  assert(!koi.spans.length && grand.spans.length === 1);
  const span = grand.spans[0], mid = axis(grand).length / 2;
  assert(span.clearWidthM >= 56 && span.endM - span.startM >= span.clearWidthM && underside(span, mid) === 40);
  for (const s of [mid - 24, mid + 24, ...span.underside.map(p => p[0]).filter(s => Math.abs(s - mid) < 24)])
    assert(underside(span, s) >= 31);
  const crossings = new Set<string>();
  for (const edge of w.lanesV3) {
    assert(edge.profileMask && edge.widthM >= envelope("flagship").beam);
    assert(w.lanesV3.some(e => e.from === edge.to && e.to === edge.from), "Unpaired " + edge.id);
    const r = edge.widthM / 2;
    for (let i = 1; i < edge.path.length; i++) {
      const { point, length } = axis({ a: edge.path[i - 1], b: edge.path[i] });
      for (let k = 0; k <= Math.ceil(length * 2); k++) {
        const [x, z] = point(Math.min(length, k / 2));
        assert(coastDistance(coast, x, z) > r + 1.25, "Lane hits land " + edge.id + " at " + x.toFixed(1) + "," + z.toFixed(1));
        const disk = foot(edge.id, x, z, 0, 0, 0, r);
        for (const f of feet) {
          if (Math.abs(f.x - x) > 40 || Math.abs(f.z - z) > 40) continue;
          assert(separation(disk, f) > 0.25, edge.id + " crosses " + f.id);
        }
        for (const b of w.bridges) {
          const { length } = axis(b);
          const dx = (b.b[0] - b.a[0]) / length, dz = (b.b[1] - b.a[1]) / length;
          const s = (x - b.a[0]) * dx + (z - b.a[1]) * dz, t = (z - b.a[1]) * dx - (x - b.a[0]) * dz;
          const margin = r + 0.25;
          if (s < -margin || s > length + margin || Math.abs(t) > b.width / 2 + margin) continue;
          assert(b === grand && edge.spanId === span.id && span.laneIds.includes(edge.id), "Uncertified crossing " + edge.id);
          crossings.add(edge.id);
        }
      }
    }
  }
  assert.deepEqual(crossings, new Set(span.laneIds));
  assert(crossings.size === 2);
  // Real hulls (hull-air-drafts.json via bridges.ts): every profile, Titans included, clears the arch where
  // each certified lane crosses it, with the simulator's own corridor; record the least margin (USDT).
  const geoms = sim.bridges!, metas = sim.graph.meta!.filter(m => m.spanId);
  assert.equal(metas.length, 2, "Span lanes in the simulator graph");
  let airMargin = Infinity, tightest = "";
  for (const { id, profile } of hullProfiles(w)) {
    for (const m of metas) {
      assert(spanAdmits(sim, m, profile), "Air draft " + id + " under " + m.id);
      const along = m.crossAlong, across = Math.sqrt(1 - along * along);
      const half = (profile.loa / 2) * along + (profile.beam / 2) * across + profile.airDraft * Math.sin(0.15) + 1.5;
      assert(bridgeClearanceAt(grand, span, profile, { crossM: m.crossM, halfWidthM: half }).ok);
      const edge = w.lanesV3.find(e => e.id === m.id)!, pts: number[] = [], hdg: number[] = [];
      for (let i = 1; i < edge.path.length; i++) {
        const { point, length } = axis({ a: edge.path[i - 1], b: edge.path[i] });
        const h = Math.atan2(edge.path[i][0] - edge.path[i - 1][0], edge.path[i][1] - edge.path[i - 1][1]);
        for (let k = 0; k < Math.ceil(length); k++) { pts.push(...point(k)); hdg.push(h); }
      }
      const check = pathUnderBridges(geoms, pts, hdg.length, profile, 0, hdg);
      assert(check.ok && check.passages.length, "Lane " + m.id + " strikes the arch for " + id);
      for (const { margin } of check.passages) if (margin < airMargin) { airMargin = margin; tightest = id; }
    }
    assert(requiredClearance(profile) < 40, "Crown below " + id);
  }
  // Routing per real hull profile, and bridge-free offshore bypasses for every harbour (both ways).
  const g = sim.graph, north = g.index.get("north")!, spans = new Set<number>();
  for (const [hop, k] of g.hopMeta!) if (g.meta![k].spanId) spans.add(hop);
  for (const pier of w.piers) {
    const gate = g.index.get(gateId(pier))!;
    assert(routeNodesAvoiding(g, north, gate, spans).length && routeNodesAvoiding(g, gate, north, spans).length, "No bypass " + pier.id);
    for (const { id, profile } of hullProfiles(w)) {
      const blocked = blockedHops(sim, profile);
      assert(routeNodesAvoiding(g, north, gate, blocked).length && routeNodesAvoiding(g, gate, north, blocked).length,
        "No route for " + id + " to " + pier.id);
    }
  }
  return { airMargin, tightest };
}

// ------------------------------------------------------------------ the BVH, civic seats and the Pharos bastion

const down = (bvh: OcclusionBVH, x: number, z: number) => {
  const hit = raycastOcclusionBVH(bvh, x, 300, z, 0, -1, 0, 320);
  return hit ? 300 - hit.distance : -Infinity;
};

export function checkBVH(bytes: Uint8Array, w: World) {
  const bvh = deserializeOcclusionBVH(bytes);
  const bridge = w.bridges[0], { length, point } = axis(bridge);
  const across = (s: number, y: number) => {
    const [x, z] = point(s, -20), [u, t] = point(s, 20);
    return segmentOccludedByBVH(bvh, x, y, z, u, y, t);
  };
  const mid = length / 2;
  for (const s of [-24, -12, 0, 12, 24]) {
    assert(!across(mid + s, 30), "Blocked arch air");
    const [x, z] = point(mid + s);
    const hit = raycastOcclusionBVH(bvh, x, 0, z, 0, 1, 0, 50);
    assert(hit && Math.abs(hit.distance - underside(bridge.spans[0], mid + s)) < 0.002, "Incorrect arch soffit");
  }
  assert(across(mid, 42) && across(mid - 45, 5) && across(mid + 45, 5), "Missing deck or pier");
  const { target: [x, y, z], distance, pitchDeg } = w.camera.presets.passage;
  const pitch = pitchDeg * Math.PI / 180;
  for (const p of w.zones.shoals!.slots)
    assert(!segmentOccludedByBVH(bvh, x, y + Math.sin(pitch) * distance, z + Math.cos(pitch) * distance, ...p), "Hidden Shoals");
  return bvh.triangleCount;
}

/**
 * Every civic plot is seated flush on its own stone terrace: the first solid surface straight down at every
 * sample of its footprint is the terrace top (nothing pokes through, nothing is missing, no water), the
 * footprint is on land, and no two plots (nor the Pharos courtyard) overlap. The Pharos bastion is flat at
 * 26 m across the full 72 m plateau.
 */
export function checkCivic(bvh: OcclusionBVH, w: World, coast: CoastGrid) {
  const seats: Array<{ id: string; poly: Vec2[] }> = [];
  const [px, py, pz] = w.pharos.position;
  seats.push({ id: "pharos", poly: box([px, pz], w.pharos.rotationY, PHAROS_BASE, PHAROS_BASE) });
  for (let i = 0; i <= 24; i++) for (let j = 0; j <= 24; j++) {
    const [x, z] = local([px, pz], w.pharos.rotationY, [PHAROS_PLATEAU * (i / 24 - 0.5), PHAROS_PLATEAU * (j / 24 - 0.5)]);
    const y = down(bvh, x, z);
    assert(y <= py && y >= py - 0.12, `Pharos plateau not flush at ${x.toFixed(1)},${z.toFixed(1)}: ${y}`);
  }
  assert.equal(w.pharos.platformSize, 68);
  let samples = 0;
  for (const plot of w.civic) {
    const size = kitFootprint[plot.kind] ?? (plot.kind === "warehouse" ? WAREHOUSE : undefined);
    assert(size, "Unknown civic kind " + plot.kind);
    assert.deepEqual(plot.footprint, size, "Footprint of " + plot.id);
    const [x, top, z] = plot.position, [fw, fd] = plot.footprint, yard = plot.kind === "shipyard", built = !kitFootprint[plot.kind];
    const poly = box([x, z], plot.rotationY, fw, fd);
    for (const seat of seats) assert(polygonGap(poly, seat.poly) > 0.5, plot.id + " clips " + seat.id);
    seats.push({ id: plot.id, poly });
    const nu = Math.ceil(fw / 2), nt = Math.ceil(fd / 2);
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nt; j++) {
      const u = (fw - 1) * (i / nu - 0.5), t = (fd - 1) * (j / nt - 0.5);
      const [sx, sz] = local([x, z], plot.rotationY, [u, t]), y = down(bvh, sx, sz);
      const notch = yard && u >= SLIP_NOTCH[0] && u <= SLIP_NOTCH[1] && t >= SLIP_NOTCH[2];
      if (notch) assert(y < top - 2, "Slip notch filled at " + plot.id);
      else {
        // kit GLBs are not in the BVH, so their seat is the first solid hit; the compiler-built warehouse hall stands on its own seat
        assert((built || y <= top) && y >= top - 0.12, `${plot.id} not seated at ${sx.toFixed(1)},${sz.toFixed(1)}: ${y} vs ${top}`);
        assert(coastDistance(coast, sx, sz) < (yard && t > fd / 2 - 3 ? 1 : -0.5), `${plot.id} over water at ${sx.toFixed(1)},${sz.toFixed(1)}`);
      }
      samples++;
    }
  }
  return samples;
}

// ------------------------------------------------------------------ colour

/** sRGB hex pigment test (Rule of One Scarlet). */
export function checkColor(color: string) {
  assert(!isAlarmScarlet(color), "Decorative scarlet " + color);
}

const scratch = new Color();
/** glTF COLOR_0 is linear: encode to sRGB first, then apply the pigment test. */
export function checkLinearColor(r: number, g: number, b: number) {
  scratch.setRGB(r, g, b, LinearSRGBColorSpace).convertLinearToSRGB();
  checkColor("#" + scratch.getHexString(LinearSRGBColorSpace));
}

// ------------------------------------------------------------------ assets

export async function readCell(bytes: Uint8Array): Promise<Document> {
  await MeshoptDecoder.ready;
  return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder }).readBinary(bytes);
}

/** World-space triangles of one woodblock kind in a decoded cell (node transforms applied). */
export function cellTriangles(doc: Document, kind: string) {
  const out: number[] = [], v = new Vector3(), m = new Matrix4();
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || (mesh.getExtras() as { woodblock?: string }).woodblock !== kind) continue;
    m.fromArray(node.getWorldMatrix());
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute("POSITION")!, idx = prim.getIndices(), el: number[] = [];
      const count = idx ? idx.getCount() : pos.getCount();
      for (let i = 0; i < count; i++) {
        pos.getElement(idx ? idx.getScalar(i) : i, el);
        v.set(el[0], el[1], el[2]).applyMatrix4(m);
        out.push(v.x, v.y, v.z);
      }
    }
  }
  return Float32Array.from(out);
}

export async function checkAssets(dir: string, png: string, w: World) {
  const file = (name: string) => join(dir, name);
  const coast = await readCoast(png, w);
  const raw = (path: string) => sharp(path).ensureAlpha().raw().toBuffer();
  assert((await raw(png)).equals(await raw(file("sea-sdf.webp"))), "Lossy coast");
  const fair = file("fairways.png");
  const meta = await sharp(fair).metadata();
  assert(meta.width === FAIR && meta.height === FAIR && meta.channels === 4 && (await raw(fair)).equals(fairways(w)));
  const [px, , pz] = w.pharos.position;
  assert(coast.data.length === SIZE * SIZE && coastDistance(coast, px, pz) < -20 &&
    coastDistance(coast, -160, 80) > 8 && coastDistance(coast, -8, 73.5) > 30, "Coast polarity / orientation");
  // The Red Passage (x in [-50, 60]) is open water: no island intrudes; only the Heptastadion's certified piers stand in it.
  const piers = w.bridges[0].piers.map(p => p.outer);
  for (let x = -50; x <= 60; x += 5) for (let z = -138; z <= 135; z += 5) {
    if (piers.some(p => polygonGap(p, [[x, z]]) < 3)) continue;
    assert(coastDistance(coast, x, z) > 0, "Red Passage blocked at " + x + "," + z);
  }
  for (const island of w.islands) for (const [x, z] of island.land[0].outer)
    assert(x < -50 || x > 60 || z < -138 || z > 135, "Island " + island.id + " intrudes on the Red Passage");
  const { feet, ...capacity } = witness(w, coast);
  const sim = buildSimLayout(w, coast);
  const core = sim.slots.filter(s => ["berth", "mooring", "far"].includes(s.kind));
  assert.equal(core.length, capacity.core);
  for (const slot of core) assert(!slot.conflicts.length, "Simulator conflict " + slot.id);
  const { airMargin, tightest } = navigation(w, coast, feet, sim);
  const binary = await readFile(file("occlusion.bvh"));
  const triangles = checkBVH(binary, w);
  const bvh = deserializeOcclusionBVH(binary);
  const civicSamples = checkCivic(bvh, w, coast);
  for (const light of w.lights) if (light.color) checkColor(light.color);
  const solid: Float32Array[] = [], bytes: Record<string, number> = {}, kinds: Record<string, number> = {};
  for (const cell of cells) {
    const path = file(cell + ".glb"), glb = await readFile(path);
    bytes[cell] = glb.byteLength;
    assert(gunzipSync(await readFile(path + ".gz")).equals(glb), "Gzip drift " + cell);
    const { issues } = await validateBytes(glb);
    assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages));
    const doc = await readCell(glb);
    const names = doc.getRoot().listNodes().map(n => n.getName());
    for (const mesh of doc.getRoot().listMeshes()) {
      const kind = (mesh.getExtras() as { woodblock?: string }).woodblock!;
      assert(KINDS.some(k => k.kind === kind), "Unclassified mesh " + mesh.getName());
      const suffix = KINDS.find(k => k.kind === kind)!.suffix;
      assert(mesh.getName() === cell + suffix && names.includes(cell + suffix), "Mesh name " + mesh.getName());
      for (const prim of mesh.listPrimitives()) {
        const oid = prim.getAttribute("_OBJECTID")!, rgba = prim.getAttribute("COLOR_0")!, normal = prim.getAttribute("NORMAL")!;
        assert(oid.getType() === "SCALAR" && oid.getArray() instanceof Uint8Array && !oid.getNormalized(), "_OBJECTID layout");
        assert(rgba.getType() === "VEC4" && normal.getType() === "VEC3");
        const values: number[] = [];
        let minAO = 1, maxAO = 0;
        for (let i = 0; i < oid.getCount(); i++) {
          const id = oid.getScalar(i);
          assert(Number.isInteger(id) && id >= 8 && id <= 250, "_OBJECTID out of range " + id);
          rgba.getElement(i, values);
          checkLinearColor(values[0], values[1], values[2]);
          minAO = Math.min(minAO, values[3]);
          maxAO = Math.max(maxAO, values[3]);
        }
        assert(minAO >= 0.299 && maxAO <= 1 && (kind === "emissive" || minAO < maxAO), "AO range " + mesh.getName());
        if (kind === "emissive") {
          const e = prim.getMaterial()!.getEmissiveFactor(), gold = new Color("#ffe7ab");
          assert(Math.abs(e[0] - gold.r) < 1e-3 && Math.abs(e[1] - gold.g) < 1e-3 && Math.abs(e[2] - gold.b) < 1e-3, "Lantern emissive");
        }
      }
    }
    for (const { kind } of KINDS) {
      const tris = cellTriangles(doc, kind);
      kinds[kind] = (kinds[kind] ?? 0) + tris.length / 9;
      if (kind === "terrain" || kind === "arch") solid.push(tris);
    }
  }
  const total = Object.values(bytes).reduce((a, b) => a + b, 0);
  assert(total < GLB_BUDGET, `Cell GLBs ${total} B over the ${GLB_BUDGET} B budget`);
  // The BVH holds exactly the solid (terrain + arch) triangles: foliage and lanterns never steal picks.
  assert.equal(triangles, kinds.terrain + kinds.arch, "BVH triangle count differs from the solid cells");
  const decoded = new Float32Array(solid.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of solid) { decoded.set(a, o); o += a.length; }
  const rendered = buildOcclusionBVH(decoded);
  let rays = 0;
  for (let x = -700; x <= 700; x += 7) for (let z = -700; z <= 700; z += 7) {
    const a = down(bvh, x + 0.31, z + 0.17), b = down(rendered, x + 0.31, z + 0.17);
    if (a === -Infinity && b === -Infinity) continue;
    // quantised render positions sit within ~1 cm of the exact BVH soup; only a wall or outer edge within 6 cm may flip the hit
    assert(Math.abs(a - b) < 0.12 || near(bvh, x + 0.31, z + 0.17), `BVH / rendered mismatch at ${x},${z}: ${a} vs ${b}`);
    rays++;
  }
  return { ...capacity, triangles, airMargin, tightest, gltfErrors: 0, bytes, glbBytes: total, bvhBytes: binary.byteLength, kinds, civicSamples, rays };
}

/** A vertical ray within 6 cm of a wall or a mesh edge can legitimately land on either side of the quantised face. */
function near(bvh: OcclusionBVH, x: number, z: number) {
  const ys = [-0.06, 0.06].flatMap(d => [down(bvh, x + d, z), down(bvh, x, z + d)]);
  return Math.max(...ys) - Math.min(...ys) > 0.5;
}
