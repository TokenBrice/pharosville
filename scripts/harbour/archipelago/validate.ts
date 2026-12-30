import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { NodeIO, type Document } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { Color, LinearSRGBColorSpace, Matrix4, PerspectiveCamera, Vector3 } from "three";
import sharp from "sharp";
import {
  buildOcclusionBVH, deserializeOcclusionBVH, raycastOcclusionBVH, segmentOccludedByBVH, sweepSphereOcclusionBVH, type OcclusionBVH,
} from "../../../src/harbour/engine/bvh";
import type { BridgeSpanV3, HullClass, Vec2, Vec3 } from "../../../src/harbour/layout/types";
import { bridgeClearanceAt, drawnProfiles, pathUnderBridges, requiredClearance, type HullProfile } from "../../../src/harbour/sim/bridges";
import airDrafts from "../../../src/harbour/sim/hull-air-drafts.json";
import { blockedHops, buildSimLayout, profileFor, routeNodesAvoiding, spanAdmits, type SimLayout } from "../../../src/harbour/sim/layout-graph";
import { coastDistance, type CoastGrid } from "../../../src/harbour/sim/obstacles";
import { isAlarmScarlet } from "../../../src/harbour/world/woodblock-palette";
import { pinePrototypes } from "../../../src/harbour/world/garden/trees";
import { parseVegetationInstances, VEG_PROTOTYPE_NAMES, type ParsedVegetationInstances } from "../../../src/harbour/world/hbvg-codec";
import {
  axis, BANNER_CLOTH, bannerMasts, box, capacity, cells, envelope, FAR_COVES, farRadius, gateId, kitFootprint, local, PHAROS_BASE, PHAROS_LANTERN,
  PHAROS_PLATEAU, PHAROS_TOP, plazaCourse, pointIn, ports, REEF_STACKS, reefStackOutline, strip, WAREHOUSE, type World,
} from "./world";
import { FAIR, fairways, readCoast, SIZE } from "./sdf-gen";
import { FLORA_FILE, FORECOURT, FORUM, GLB_BUDGET, GLB_HEADROOM, KINDS, PORT_PALETTE, SLIP_NOTCH } from "./mesh-gen";
import { GC_ARCHETYPES, GROUNDCOVER_FILE } from "./groundcover";
import { decodeGroundCover } from "../../../src/harbour/world/hbgc-codec";
import { FLORA_ASPECT, FLORA_PROTOTYPES } from "./botany";
import {
  BOARD_CLEAR, COVE_GAP, COVE_POSTS, COVE_RANKED, COVE_REGISTER, COVE_STACKS, CoveGround, DECREE_RANKS, familiesFor, HERO_SLOTS, LAMP_CLEAR, pieceY, postClearance,
  propFootprint, restY, SHELF_FLOOR, slotEnvelope, slotFootprint, slotPostMargin, TAIL_RANK, type CoveProp, type CoveSlotSpec,
} from "./cove";
import { causeFamily } from "../../../src/harbour/model/cemetery-classify";
import { formFor, heroForm, heroSpread, isHero, KIT_PLAN, TIER_SPREAD } from "../../../src/harbour/fleet/wreck-forms";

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

/** Gap between two simple polygons (a point is a 1-gon), convex or not; negative when they overlap. */
export function polygonGap(a: Vec2[], b: Vec2[]) {
  if (a.some(p => pointIn(b, p)) || b.some(p => pointIn(a, p))) return -1;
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
  // Wreck Cove's slots lie on its strand and shelf, kept apart by their own footprints (checkWreckCove): counted here
  totals.wreck = w.zones.wreckCove!.slots.length;
  assert(totals.shoals === 20 && totals.reserve === 20 && totals.wreck >= COVE_REGISTER.length,
    `Wreck Cove holds ${totals.wreck} slots for ${COVE_REGISTER.length} dead`);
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

/** Every measured hull profile the fleet can draw: each class's rigs, scaled fallbacks included, and every Titan at its true size. */
export function hullProfiles(w: World): Array<{ id: string; profile: HullProfile }> {
  const L = { loa: w.hull.loa, deckY: w.deckY, mast: w.hull.mastAboveDeck };
  return [
    ...w.hull.classes.flatMap(cls => drawnProfiles(L, cls).map(({ id, profile }) => ({ id: `${cls}/${id}`, profile }))),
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
 * footprint is on land, and no two plots (nor the Pharos courtyard) overlap. The Pharos crown is flat at
 * 26 m across its full 52 m chamfered seat.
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
  assert.equal(w.pharos.platformSize, PHAROS_PLATEAU);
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

// ------------------------------------------------------------------ the Shoals reef and the Acropolis forum

/** Open water the Shoals reef stacks keep beyond every Shoals hull's swing envelope, and beyond every fairway edge (m). */
export const REEF_CLEARANCE = 6;
export type ReefStack = { height: number; outline: Vec2[] };
export const reefStacks = (): ReefStack[] => REEF_STACKS.map((s, k) => ({ height: s[3], outline: reefStackOutline(k) }));

/**
 * The Shoals reef stacks frame the anchorage without touching it: 6-9 low basalt stacks (1.8-4.8 m), zero overlap with
 * any Shoals slot (each stays REEF_CLEARANCE m beyond the slot's swinging hull envelope), REEF_CLEARANCE m outside every
 * fairway's half width, and under every passage-camera sightline to a Shoals slot with 0.5 m of headroom (the BVH probe
 * in `checkBVH` proves the same on the shipped triangles). Returns the least hull clearance.
 */
export function checkReefStacks(w: World, stacks = reefStacks()) {
  assert(stacks.length >= 6 && stacks.length <= 9, "Reef stack count " + stacks.length);
  const swing = 3 + envelope("medium").radius;
  const { target: [x, y, z], distance, pitchDeg } = w.camera.presets.passage, pitch = pitchDeg * Math.PI / 180;
  const eye: Vec3 = [x, y + Math.sin(pitch) * distance, z + Math.cos(pitch) * distance];
  let least = Infinity;
  for (const [k, { height, outline }] of stacks.entries()) {
    assert(height >= 1.8 && height <= 4.8, `Reef stack ${k} height ${height}`);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [ox, oz] of outline) {
      if (ox < minX) minX = ox;
      if (ox > maxX) maxX = ox;
      if (oz < minZ) minZ = oz;
      if (oz > maxZ) maxZ = oz;
    }
    const pad = 0.5 + 1e-6, loX = minX - pad, hiX = maxX + pad, loZ = minZ - pad, hiZ = maxZ + pad;
    for (const p of w.zones.shoals!.slots) {
      const gap = polygonGap(outline, [[p[0], p[2]]]) - swing;
      assert(gap >= REEF_CLEARANCE, `Reef stack ${k} overlaps a Shoals slot (${gap.toFixed(2)} m)`);
      least = Math.min(least, gap);
      const dx = p[0] - eye[0], dz = p[2] - eye[2];
      if ((dx >= 0 ? p[0] : eye[0]) < loX || (dx >= 0 ? eye[0] : p[0]) > hiX
        || (dz >= 0 ? p[2] : eye[2]) < loZ || (dz >= 0 ? eye[2] : p[2]) > hiZ) continue;
      for (let i = 0; i <= 2048; i++) {
        const t = i / 2048, qx = eye[0] + dx * t, qz = eye[2] + dz * t;
        if (qx < loX || qx > hiX || qz < loZ || qz > hiZ) continue;
        if (polygonGap(outline, [[qx, qz]]) <= 0.5) assert(eye[1] + (p[1] - eye[1]) * t > height + 0.5, `Reef stack ${k} hides a Shoals hull`);
      }
    }
    for (const e of w.lanesV3) for (let i = 1; i < e.path.length; i++)
      assert(polygonGap(outline, [e.path[i - 1], e.path[i]]) > e.widthM / 2 + REEF_CLEARANCE, `Reef stack ${k} in fairway ${e.id}`);
  }
  return least;
}

// ------------------------------------------------------------------ Wreck Cove

/** Do segments pq and st cross (or touch)? */
function segmentsCross(p: Vec2, q: Vec2, s: Vec2, t: Vec2) {
  const o = (a: Vec2, b: Vec2, c: Vec2) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const d1 = o(p, q, s), d2 = o(p, q, t), d3 = o(s, t, p), d4 = o(s, t, q);
  return d1 * d2 < 0 && d3 * d4 < 0;
}
/**
 * Nearest approach (m) between two polylines / rings: 0 where any two edges cross (an X with every endpoint outside
 * the other's reach still meets), else vertex-to-edge both ways (which is exact for non-crossing segments).
 */
export function ringGap(a: Vec2[], b: Vec2[], closedA = true, closedB = true) {
  const edges = (p: Vec2[], closed: boolean) => p.slice(0, closed ? p.length : p.length - 1).map((q, i) => [q, p[(i + 1) % p.length]] as [Vec2, Vec2]);
  const ea = edges(a, closedA), eb = edges(b, closedB);
  for (const [p, q] of ea) for (const [s, t] of eb) if (segmentsCross(p, q, s, t)) return 0;
  let d = Infinity;
  for (const [p, q] of ea) for (const t of b) d = Math.min(d, segmentDistance(p, q, t));
  for (const [p, q] of eb) for (const t of a) d = Math.min(d, segmentDistance(p, q, t));
  return d;
}
/**
 * A water wreck lies on the shelf: its centre at least 0.5 m down and every footprint corner 0.3 m down, every sample
 * on the cove's mesh (never off it: -Infinity) and above SHELF_FLOOR (the generator's own bound).
 */
export function onShelf(ground: (x: number, z: number) => number, [x, , z]: Vec3, foot: Vec2[]) {
  const ok = (y: number, top: number) => Number.isFinite(y) && y > SHELF_FLOOR && y <= top;
  return ok(ground(x, z), -0.5) && foot.every(([px, pz]) => ok(ground(px, pz), -0.3));
}

/**
 * Wreck Cove (cove.ts): every slot ranked once and apart from every other by COVE_GAP across every form its coin may
 * take (cause family, hero rule, spread); sand wrecks rest on the strand (never sunk below -1 m), water wrecks on the
 * shelf; 20 memorial posts up on the ridge; the props on the cove (the lifeboat slip running into the sea); the
 * register within what the layout was sized for (heroes, no tail decree); and the headland, its stacks and every
 * slot clear of the fairways, the other islands and the Shoals' sightlines.
 */
export function checkWreckCove(w: World) {
  const cove = w.zones.wreckCove! as NonNullable<World["zones"]["wreckCove"]> & { memorialArc: Array<{ rank: number; position: Vec3; headingRad: number; scale?: number }>; props: CoveProp[] };
  const slots = cove.slots as CoveSlotSpec[], ground = new CoveGround();
  const g = (x: number, z: number) => { const y = ground.at(x, z); return y === -Infinity ? -8 : y; };
  // the register: ranked by peak cap as the runtime ranks it
  const ranked = COVE_RANKED;
  const heroes = ranked.filter(d => isHero(d.peakMcap)).length;
  assert(heroes <= HERO_SLOTS, `${heroes} heroes ($1B+) for ${HERO_SLOTS} hero slots`);
  for (const [i, d] of ranked.entries()) if (i + 1 > TAIL_RANK)
    assert(causeFamily(d) !== "decree" || DECREE_RANKS.has(i + 1), `Decree coin ${d.id} at non-decree tail rank ${i + 1}`);
  assert(slots.length >= COVE_REGISTER.length, `Wreck Cove holds ${slots.length} slots for ${COVE_REGISTER.length} dead`);
  assert.deepEqual(slots.map(s => s.rank).sort((a, b) => a - b), slots.map((_, i) => i + 1), "Wreck ranks 1..n once each");
  assert.equal(new Set(slots.map(s => s.id)).size, slots.length, "Wreck slot ids unique");
  const feet = slots.map(s => slotFootprint(s, 0));
  let tightest = Infinity, sandLow = Infinity;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i], [x, y, z] = s.position;
    assert(KIT_PLAN[s.kit] && s.scale > 0, "Wreck kit " + s.id);
    assert(familiesFor(s.rank).length >= 5, "Families " + s.id);
    for (let j = i + 1; j < slots.length; j++) {
      const gap = polygonGap(feet[i], feet[j]);
      assert(gap >= COVE_GAP - 0.02, `${s.id} lies on ${slots[j].id} (${gap.toFixed(2)} m)`);
      tightest = Math.min(tightest, gap);
    }
    if (s.sits === "sand") {
      // the runtime's resting height for every form the slot may take
      for (const L of slotEnvelope(s).lengths) {
        const rest = restY(g, x, z, s.headingRad, L);
        assert(rest >= -1, `${s.id} sunk to ${rest.toFixed(2)} m`);
        sandLow = Math.min(sandLow, rest);
      }
      assert(y >= -1, `${s.id} authored at ${y} m`);
    } else assert(onShelf((px, pz) => ground.at(px, pz), s.position, feet[i]), `${s.id} is not on the shelf`);
    // its own epitaph post, whatever form the slot takes
    const post = slotPostMargin(g, s);
    assert(post >= 0, `${s.id} buries its epitaph post (${post.toFixed(2)} m)`);
  }
  // the shipped register as the runtime stages it (fleet-system stageCove): every board and lantern above the ground
  let boardLow = Infinity, lampLow = Infinity, boards = 0;
  for (const p of registerPosts(slots, cove.memorialArc)) {
    const c = postClearance(g, p.item, p.scale, p.x, pieceY(g, p.item, p.x, p.z, p.h, p.scale, p.water), p.z, p.h);
    if (c.board === Infinity) continue;
    assert(c.board >= BOARD_CLEAR && c.lamp >= LAMP_CLEAR, `${p.id} (rank ${p.rank}, ${p.item}) epitaph board ${c.board.toFixed(2)} m / lamp ${c.lamp.toFixed(2)} m over the ground`);
    boardLow = Math.min(boardLow, c.board); lampLow = Math.min(lampLow, c.lamp); boards++;
  }
  assert.equal(boards, COVE_REGISTER.length, "Every dead coin has one epitaph board staged");
  const posts = cove.memorialArc;
  assert.equal(posts.length, COVE_POSTS, "Memorial posts");
  assert.deepEqual(posts.map(p => p.rank).sort((a, b) => a - b), posts.map((_, i) => i + 1), "Memorial ranks");
  for (const p of posts) {
    assert(p.position[1] >= 1.2 && g(p.position[0], p.position[2]) >= 0.8, `Memorial post ${p.rank} at ${p.position[1]} m`);
    const foot = propFootprint({ kind: "wreck_cove_epitaph", position: p.position, headingRad: p.headingRad, scale: p.scale ?? 2.2 }, 0);
    for (const [i, f] of feet.entries()) assert(polygonGap(foot, f) > 0.3, `Memorial post ${p.rank} on ${slots[i].id}`);
  }
  for (const p of cove.props) {
    assert(p.kind.startsWith("wreck_cove_") && KIT_PLAN[p.kind], "Cove prop " + p.kind);
    assert(g(p.position[0], p.position[2]) > 0, `${p.kind} off the cove's land`);
    const foot = propFootprint(p, 0);
    for (const [i, f] of feet.entries()) assert(polygonGap(foot, f) > 0.3, `${p.kind} on ${slots[i].id}`);
    if (p.kind === "wreck_cove_lifeboat_station") {
      // its slip foot (kit +z 15 m, 1.7 m down) reaches the sea
      const h = p.headingRad, fx = p.position[0] - 15 * Math.cos(h), fz = p.position[2] + 15 * Math.sin(h);
      assert(p.position[1] - 1.7 <= 0 && g(fx, fz) < 0, "Lifeboat slip ends ashore");
    }
  }
  // clear of the fairways, the other islands and the Shoals' sightlines
  const island = w.islands.find(i => i.id === "wreck-cove")!, rings = island.land.map(l => l.outer);
  let fairway = Infinity;
  for (const e of w.lanesV3) for (let i = 1; i < e.path.length; i++) {
    const seg = [e.path[i - 1], e.path[i]] as Vec2[];
    for (const r of [...rings, ...feet]) {
      const gap = ringGap(r, seg, true, false) - e.widthM / 2;
      assert(gap > 6 && !pointIn(r, seg[0]), `Wreck Cove in fairway ${e.id} (${gap.toFixed(1)} m)`);
      fairway = Math.min(fairway, gap);
    }
  }
  for (const other of w.islands) if (other !== island) for (const l of other.land)
    assert(ringGap(rings[0], l.outer) > 20 && !pointIn(l.outer, rings[0][0]) && !pointIn(rings[0], l.outer[0]), "Wreck Cove crowds " + other.id);
  for (const f of feet) assert(pointIn(cove.polygon, [(f[0][0] + f[2][0]) / 2, (f[0][1] + f[2][1]) / 2]), "Wreck outside the cove's zone");
  const { target: [tx, ty, tz], distance, pitchDeg } = w.camera.presets.passage, pitch = pitchDeg * Math.PI / 180;
  const eye: Vec3 = [tx, ty + Math.sin(pitch) * distance, tz + Math.cos(pitch) * distance];
  for (const p of w.zones.shoals!.slots) for (let i = 0; i <= 512; i++) {
    const t = i / 512, q: Vec2 = [eye[0] + (p[0] - eye[0]) * t, eye[2] + (p[2] - eye[2]) * t];
    if (rings.some(r => pointIn(r, q))) assert(eye[1] + (p[1] - eye[1]) * t > island.maxElevation + 0.5, "Wreck Cove hides a Shoals hull");
  }
  return {
    slots: slots.length, sand: slots.filter(s => s.sits === "sand").length, water: slots.filter(s => s.sits === "water").length,
    heroes, posts: posts.length, props: cove.props.length, stacks: COVE_STACKS.length, tightest: +tightest.toFixed(2),
    sandLow: +sandLow.toFixed(2), fairway: +fairway.toFixed(1), boards, boardLow: +boardLow.toFixed(2), lampLow: +lampLow.toFixed(2),
  };
}
/**
 * Every piece of the shipped register that wears an epitaph post, as the runtime stages it (wreck-cove.ts
 * authoredCove, mirrored: it needs the browser's data modules): the r-th dead coin by peak cap (ties by id) in slot
 * rank r, in her hero / cause form at the tier's log-peak-cap spread, a post of her own past the memorial ranks;
 * the memorial ranks' posts on the arc.
 */
export function registerPosts(slots: CoveSlotSpec[], arc: ReadonlyArray<{ rank: number; position: Vec3; headingRad: number; scale?: number }>) {
  const dead = COVE_RANKED;
  const bySlot = [...slots].sort((a, b) => a.rank - b.rank), n = Math.min(dead.length, bySlot.length);
  const logCap = (d: { peakMcap?: number | undefined }) => Math.log10(Math.max(1e5, d.peakMcap ?? 1e5));
  const tierOf = (i: number) => (i < 2 ? 0 : i < 4 ? 1 : i < 10 ? 2 : i < 22 ? 3 : 4);
  const span = new Map<number, [number, number]>();
  for (let i = 0; i < n; i++) { const v = logCap(dead[i]), k = tierOf(i), q = span.get(k) ?? [v, v]; span.set(k, [Math.min(q[0], v), Math.max(q[1], v)]); }
  const out: Array<{ id: string; rank: number; item: string; x: number; z: number; h: number; scale: number; water: boolean }> = [];
  for (let i = Math.min(COVE_POSTS, arc.length); i < n; i++) {
    const sl = bySlot[i], d = dead[i], [a, b] = span.get(tierOf(i))!, t = b > a ? (logCap(d) - a) / (b - a) : 0.5, water = sl.sits === "water";
    const hero = isHero(d.peakMcap);
    const [item, scale] = hero ? heroForm(sl.kit, sl.scale) : formFor(causeFamily(d), sl.kit, sl.scale, water);
    const spread = hero ? heroSpread(d.peakMcap) : TIER_SPREAD[0] + (TIER_SPREAD[1] - TIER_SPREAD[0]) * t;
    out.push({ id: d.id, rank: i + 1, item, x: sl.position[0], z: sl.position[2], h: sl.headingRad, scale: scale * spread, water });
  }
  for (const m of arc) if (m.rank <= n)
    out.push({ id: dead[m.rank - 1].id, rank: m.rank, item: "wreck_cove_epitaph", x: m.position[0], z: m.position[2], h: m.headingRad, scale: m.scale ?? 2.2, water: false });
  return out;
}
/** The Acropolis forum's stonework, planters and stoa as plan rectangles. */
export function forumRects(): Vec2[][] {
  const r = ([x0, z0, x1, z1]: number[]): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  const { x, z0, z1 } = FORUM.stoa, h = FORUM.bed / 2;
  return [...FORUM.steps, FORUM.parterre, ...FORUM.walls, [x - 0.8, z0 - 0.8, x + 0.8, z1 + 0.8],
    ...FORUM.beds.map(([bx, bz]) => [bx - h, bz - h, bx + h, bz + h])].map(r);
}

/** Every forum course, wall, planter and the stoa stays at least 1 m clear of every civic plot's two-course plinth. */
export function checkForum(w: World) {
  let least = Infinity;
  for (const plot of w.civic) {
    const [px, , pz] = plot.position, plinth = box([px, pz], plot.rotationY, plot.footprint[0] + 4, plot.footprint[1] + 4);
    for (const rect of forumRects()) {
      const gap = polygonGap(rect, plinth);
      assert(gap >= 1, `Acropolis forum clips the ${plot.id} plinth (${gap.toFixed(2)} m)`);
      least = Math.min(least, gap);
    }
  }
  return least;
}

/** Least share of the western forecourt left as open paving. */
export const FORECOURT_OPEN_MIN = 0.65;
/** The western forecourt's runner, basin and parterres stay 1 m clear of every civic plinth and leave its court open. */
export function checkForecourt(w: World) {
  const { court, runner, basin: { c, size }, parterres } = FORECOURT, basin = [c[0] - size / 2, c[1] - size / 2, c[0] + size / 2, c[1] + size / 2];
  const area = ([x0, z0, x1, z1]: number[]) => (x1 - x0) * (z1 - z0), dressing = [basin, ...parterres];
  let least = Infinity;
  for (const plot of w.civic) {
    const [px, , pz] = plot.position, plinth = box([px, pz], plot.rotationY, plot.footprint[0] + 4, plot.footprint[1] + 4);
    for (const [x0, z0, x1, z1] of [...runner, ...dressing]) {
      const gap = polygonGap([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], plinth);
      assert(gap >= 1, `Western forecourt clips the ${plot.id} plinth (${gap.toFixed(2)} m)`);
      least = Math.min(least, gap);
    }
  }
  for (const r of dressing) assert(r[0] >= court[0] && r[1] >= court[1] && r[2] <= court[2] && r[3] <= court[3], "Forecourt dressing outside its court");
  const open = 1 - dressing.reduce((sum, r) => sum + area(r), 0) / area(court);
  assert(open >= FORECOURT_OPEN_MIN, `Western forecourt only ${(100 * open).toFixed(1)}% open`);
  return least;
}

// ------------------------------------------------------------------ the Far Ports horizon

/** Share of the Far Ports' horizon arc, seen from the passage camera, left as open water between the anchored hulls. */
export const FAR_OPEN_MIN = 0.35;

/**
 * The Far Ports are three staggered offshore anchorages, not a ticker-tape: every slot belongs to its nearest cove, each
 * cove holds at least a fifth of the hulls, the coves stagger in depth (north-south: 25 m between neighbours, 80 m over
 * all three), and from the
 * passage camera's eye at least FAR_OPEN_MIN of the zone's horizon arc (bearing-wise) shows open water between the
 * hulls' swing envelopes.
 */
export function checkFarPorts(w: World) {
  const rows = w.zones.farPorts!.rows, total = rows.reduce((n, r) => n + r.slots.length, 0), counts = FAR_COVES.map(() => 0);
  for (const row of rows) for (const [x, , z] of row.slots) {
    const d = FAR_COVES.map(c => Math.hypot(c.at[0] - x, c.at[1] - z));
    counts[d.indexOf(Math.min(...d))]++;
  }
  assert(FAR_COVES.length === 3 && counts.every(n => n >= total / 5), "Far Ports coves unbalanced " + counts.join("/"));
  const depths = FAR_COVES.map(c => c.at[1]).sort((a, b) => a - b);
  assert(depths[2] - depths[0] >= 80 && depths.every((z, i) => !i || z - depths[i - 1] >= 25), "Far Ports coves not staggered in depth");
  const { target: [x, , z], distance, pitchDeg } = w.camera.presets.passage, pitch = pitchDeg * Math.PI / 180;
  const eye: Vec2 = [x, z + Math.cos(pitch) * distance], bearing = ([px, pz]: Vec2) => Math.atan2(px - eye[0], eye[1] - pz);
  const spans = rows.flatMap(row => row.slots.map(([sx, , sz]): Vec2 => {
    const b = bearing([sx, sz]), h = Math.asin(farRadius(row.cls) / Math.hypot(sx - eye[0], sz - eye[1]));
    return [b - h, b + h];
  }));
  const arc = w.zones.farPorts!.polygon.map(bearing), lo = Math.min(...arc), hi = Math.max(...arc), N = 4000;
  let open = 0;
  for (let i = 0; i < N; i++) {
    const b = lo + (hi - lo) * (i + 0.5) / N;
    if (!spans.some(([a, c]) => b >= a && b <= c)) open++;
  }
  assert(open / N >= FAR_OPEN_MIN, `Far Ports horizon only ${(100 * open / N).toFixed(1)}% open water`);
  return { open: +(open / N).toFixed(4), coves: counts };
}

// ------------------------------------------------------------------ the waterline frame

/** The waterline frame is composed for 16:10. */
export const WATERLINE_ASPECT = 1.6;
/** The Pharos v3 GLB's plan bounds about its origin (x, z): the courtyard krepis and its stair foot (+Z). */
const PHAROS_PLAN = { x: [-25.6, 25.6], z: [-25.6, 34.6] };
/**
 * Open night sky (share of the frame height) the waterline frame keeps between the Pharos statue's zenith ray and the
 * first solid (the Heptastadion's soffit rib) straight above it, so the finial, its smoke and the PSI beam never graze.
 */
export const WATERLINE_HEADROOM = 0.12;

/**
 * The waterline preset at 16:10, analytically: the whole Pharos (krepis corners at the seat up to the statue's
 * zenith ray) projects inside NDC x in [-0.82, 0.82], y in [-0.85, 0.56] from a boat's eye above the water; the
 * Heptastadion's crown frames the top of the frame (NDC y 0.78-0.95, right of centre) without blocking the tower, and
 * its soffit rib keeps WATERLINE_HEADROOM of open sky over the statue's zenith ray; the lower-right quarter is open water, not a
 * clipped bridge wall; sightlines from the eye to every metre-band of the tower, its lantern and the Red Passage
 * water are clear of every solid triangle; and the rig's boom (a 3 m sphere swept from the target to the eye, as
 * CameraRig.sync does) is clear, so the rig shows exactly the frame certified here.
 */
export function checkWaterline(bvh: OcclusionBVH, w: World) {
  const p = w.camera.presets.waterline!, rad = Math.PI / 180, yaw = p.yawDeg * rad, pitch = p.pitchDeg * rad;
  const cam = new PerspectiveCamera(p.fovDeg, WATERLINE_ASPECT, 1, 20000), target = new Vector3(...p.target);
  const eye = new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(p.distance).add(target);
  assert(eye.y > 2 && eye.y < 12, "The waterline eye is not a boat's eye above the water: " + eye.y.toFixed(2));
  cam.position.copy(eye);
  cam.lookAt(target);
  cam.updateMatrixWorld(true);
  const ndc = (q: Vec3) => new Vector3(...q).project(cam);
  const [px, py, pz] = w.pharos.position;
  const frame = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const x of PHAROS_PLAN.x) for (const z of PHAROS_PLAN.z) for (const q of [[px + x, py, pz + z], [px + x / 6, PHAROS_TOP, pz + z / 6]] as Vec3[]) {
    const v = ndc(q);
    assert(v.z < 1, "Pharos behind the waterline eye");
    frame.x0 = Math.min(frame.x0, v.x); frame.x1 = Math.max(frame.x1, v.x);
    frame.y0 = Math.min(frame.y0, v.y); frame.y1 = Math.max(frame.y1, v.y);
  }
  assert(frame.x0 >= -0.82 && frame.x1 <= 0.82 && frame.y0 >= -0.85 && frame.y1 <= 0.88,
    "Pharos outside the waterline frame " + JSON.stringify(frame));
  const grand = w.bridges[0], { length, point } = axis(grand), [cx, cz] = point(length / 2), crown = ndc([cx, 42, cz]);
  assert(crown.z < 1 && crown.x > 0.2 && crown.x < 0.95 && crown.y >= 0.78 && crown.y <= 0.95, `Arch crown at ${crown.x}, ${crown.y}`);
  assert(frame.y1 <= 0.56, "Pharos finial too high in the waterline frame: " + frame.y1);
  // headroom: march up the screen column of the statue's zenith ray (and 3% either side) to the first solid triangle
  const tip = ndc([px, PHAROS_TOP, pz]), up = new Vector3();
  let soffit = 1;
  for (let y = tip.y; y <= 1 && soffit === 1; y += 0.002) for (const dx of [-0.03, 0, 0.03]) {
    up.set(tip.x + dx, y, 0.5).unproject(cam).sub(eye).normalize();
    if (raycastOcclusionBVH(bvh, eye.x, eye.y, eye.z, up.x, up.y, up.z, 2000)) { soffit = y; break; }
  }
  const headroom = (soffit - tip.y) / 2;
  assert(soffit < 1, "No arch soffit above the Pharos in the waterline frame");
  assert(headroom >= WATERLINE_HEADROOM, `Waterline finial headroom ${(100 * headroom).toFixed(1)}% under the soffit rib`);
  const horizon = ndc([px, 0, pz - 1000]);
  assert((horizon.y + 1) / 2 >= 0.20, `Waterline lost foreground sea: ${(50 * (horizon.y + 1)).toFixed(1)}% below horizon`);
  const clear = (q: Vec3) => !segmentOccludedByBVH(bvh, eye.x, eye.y, eye.z, ...q);
  for (let y = py + 8; y < PHAROS_TOP; y += 4) assert(clear([px, y, pz]), "The arch hides the Pharos at " + y.toFixed(0) + " m");
  assert(clear([px, PHAROS_LANTERN, pz]) && clear([px, PHAROS_TOP, pz]), "Pharos lantern hidden from the waterline");
  for (const z of [-50, 0, 40, cz]) assert(clear([cx, 0.3, z]), "Red Passage water hidden at z " + z);
  // the lower-right quarter: open water and sky; nothing strikes the Heptastadion's walls or piers there
  const ray = new Vector3();
  let solid = 0, rays = 0;
  for (let i = 0; i < 16; i++) for (let j = 0; j < 10; j++) {
    ray.set((i + 0.5) / 16, -(j + 0.5) / 10, 0.5).unproject(cam).sub(eye).normalize();
    const hit = raycastOcclusionBVH(bvh, eye.x, eye.y, eye.z, ray.x, ray.y, ray.z, 2000);
    rays++;
    if (!hit) continue;
    const hx = eye.x + ray.x * hit.distance, hy = eye.y + ray.y * hit.distance, hz = eye.z + ray.z * hit.distance;
    const along = (hx - grand.a[0]) * (grand.b[0] - grand.a[0]) / length + (hz - grand.a[1]) * (grand.b[1] - grand.a[1]) / length;
    const off = Math.abs((hz - grand.a[1]) * (grand.b[0] - grand.a[0]) / length - (hx - grand.a[0]) * (grand.b[1] - grand.a[1]) / length);
    assert(!(off < grand.width / 2 + 15 && along > -10 && along < length + 10), "A clipped Heptastadion wall in the lower-right quarter");
    if (hy > 0.5) solid++;
  }
  assert(solid / rays <= 0.15, "Lower-right quarter crowded: " + solid + "/" + rays);
  // the rig's boom: the 3 m sphere sweep from 12% (at most 30 m) out of the target to the eye never strikes
  const s0 = Math.min(p.distance * 0.12, 30) / p.distance, start = target.clone().lerp(eye, s0);
  assert(sweepSphereOcclusionBVH(bvh, start.x, start.y, start.z, eye.x, eye.y, eye.z, 3) >= 1, "The waterline boom strikes the BVH");
  return { pharos: frame, crown: [+crown.x.toFixed(3), +crown.y.toFixed(3)], headroom: +headroom.toFixed(4), lowerRight: solid / rays,
    eye: eye.toArray().map(v => +v.toFixed(2)) };
}

// ------------------------------------------------------------------ the eight ports: monument plazas and banner masts

/** Seat 4A/4B shared contract: each outer island's monument plaza (slug -> chain, archetype, [W, D] seat in m). */
export const MONUMENT_CONTRACT: Record<string, { chain: string; archetype: string; footprint: [number, number] }> = {
  tron: { chain: "Tron", archetype: "carthage-cothon", footprint: [22, 16] },
  solana: { chain: "Solana", archetype: "rhodes-mandraki", footprint: [26, 12] },
  base: { chain: "Base", archetype: "thera-caldera", footprint: [24, 18] },
  arbitrum: { chain: "Arbitrum", archetype: "canopus-canal", footprint: [18, 16] },
  bsc: { chain: "BSC", archetype: "zakros-minoan", footprint: [32, 16] },
  polygon: { chain: "Polygon", archetype: "samothrace-obelisk", footprint: [16, 16] },
  hyperliquid: { chain: "Hyperliquid L1", archetype: "ortygia-bastion", footprint: [20, 18] },
};
/** Open water / ground a plaza's outermost course keeps from berthed hulls, moorings, piers and fairway edges (m). */
/** Minimum gap (m) from a monument plaza's outermost stepped course to every civic plot (office), pier, berth, mooring and fairway. */
export const MONUMENT_CLEARANCE = 13;

/**
 * The seven `layout.archipelago.portMonuments`: exactly the contract's slugs, sorted by chain, each above sea level
 * (y >= 2), its [W, D] seat wholly on land and seated flush (the first solid hit is the paved top, within 12 cm under
 * the GLB origin), its stepped course clear of every civic plot, the other plazas, every pier segment, berthed hull,
 * swinging mooring and fairway. Returns the least clearance (m) to a hull, pier or fairway edge.
 */
export function checkMonuments(bvh: OcclusionBVH, w: World, coast: CoastGrid) {
  const list = w.archipelago.portMonuments ?? [];
  assert.deepEqual(list.map(m => m.slug).sort(), Object.keys(MONUMENT_CONTRACT).sort(), "Port monument slugs");
  assert.deepEqual(list.map(m => m.chain), [...list.map(m => m.chain)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0), "Port monuments unsorted");
  let least = Infinity;
  const courses: Vec2[][] = [];
  for (const m of list) {
    const spec = MONUMENT_CONTRACT[m.slug];
    assert.equal(m.id, "monument-" + m.slug);
    assert.equal(m.url, "/harbour/ports/" + m.slug + ".glb");
    assert(m.chain === spec.chain && m.archetype === spec.archetype, "Monument contract " + m.slug);
    assert.deepEqual(m.footprint, spec.footprint, "Monument footprint " + m.slug);
    assert(w.islands.some(i => i.chain === m.chain && i.cellIds[0] === "archipelago-outer"), "Monument off its island " + m.slug);
    const [x, y, z] = m.position;
    assert(Number.isFinite(m.yawRad) && [x, y, z].every(Number.isFinite) && y >= 2, "Monument below the sea " + m.slug);
    const course = plazaCourse(m), [W, D] = m.footprint;
    const near = (gap: number, what: string, need = MONUMENT_CLEARANCE) => {
      assert(gap >= need, `${m.slug} plaza within ${gap.toFixed(2)} m of ${what} (need >= ${need} m)`);
      least = Math.min(least, gap);
    };
    for (const c of w.civic) near(polygonGap(course, box([c.position[0], c.position[2]], c.rotationY, c.footprint[0], c.footprint[1])), c.id);
    for (const other of courses) assert(polygonGap(course, other) > 0.5, m.slug + " plaza clips another plaza");
    courses.push(course);
    for (const p of w.piers) {
      for (const s of p.segments) near(polygonGap(course, strip(s.a, s.b, s.width).outer), p.id + " " + s.kind);
      for (const b of p.berths) {
        const e = envelope(b.class);
        near(polygonGap(course, box([b.position[0], b.position[2]], b.headingRad, e.beam, e.length)), b.id);
      }
    }
    for (const mo of w.moorings) near(polygonGap(course, [[mo.position[0], mo.position[2]]]) - mo.swingRadius, mo.id);
    for (const e of w.lanesV3) for (let i = 1; i < e.path.length; i++) near(polygonGap(course, [e.path[i - 1], e.path[i]]) - e.widthM / 2, e.id);
    for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
      const [sx, sz] = local([x, z], m.yawRad, [(W - 0.5) * (i / 8 - 0.5), (D - 0.5) * (j / 8 - 0.5)]), top = down(bvh, sx, sz);
      assert(top <= y && top >= y - 0.12, `${m.slug} plaza not flush at ${sx.toFixed(1)},${sz.toFixed(1)}: ${top} vs ${y}`);
      assert(coastDistance(coast, sx, sz) < -0.5, `${m.slug} plaza over water at ${sx.toFixed(1)},${sz.toFixed(1)}`);
    }
  }
  return least;
}

/** One Chain Banner Mast per chain port (eight), each footing at least 3 m inland, its banner cloth outside One Scarlet. */
export function checkBannerMasts(w: World, coast: CoastGrid) {
  const masts = bannerMasts(w);
  assert.deepEqual(masts.map(b => b.chain).sort(), ports.map(p => p.chain).sort(), "Banner mast per chain");
  for (const b of masts) {
    checkColor(b.cloth);
    assert(coastDistance(coast, ...b.position) < -3, "Banner mast at the water's edge on " + b.chain);
  }
  return masts.length;
}

/** Every port archetype pigment (stone, slopes, risers, trim) and banner cloth passes `!isAlarmScarlet()`. */
export function checkPortPigments() {
  const all = [...Object.values(PORT_PALETTE).flatMap(p => Object.values(p)), ...Object.values(BANNER_CLOTH)];
  for (const c of all) checkColor(c);
  return all.length;
}

// ------------------------------------------------------------------ the canopy

/** The solid-only occlusion BVH ships under 550 KiB. */
export const BVH_BUDGET = 550 * 1024;
/**
 * The quantised (v2) BVH keeps at least this much of BVH_BUDGET free. Gate 3 restored the coarse solid shore under
 * every outer island's toe, the Stroll Garden beach and lagoon rim and the cove's adaptive core, which took the soup past
 * 12,288 triangles and so onto the 8,191-node tree (+81,920 B of fixed node table): ~16k triangles leave ~115 KB, of
 * which this keeps 100 KB (about 5,500 more solid triangles) for later waves.
 */
export const BVH_HEADROOM = 100_000;
/**
 * The groves must shade at least 36% of the raw island ground: asymmetric (fukinsei) planting keeps architectural ma
 * clearings round the civic core, the crag benches and the garden paths, so 36-52% is the intended range. Wreck Cove
 * is not grove ground: its strand, wrack and memorial ridge are bare by design (a few pines hold its crest).
 */
export const CANOPY_MIN = 0.36;

/**
 * Canopy share of the raw island ground: 2 m samples at least 2 m inland whose first solid surface is bare terrain above
 * the beach line (plinths, paved terraces, quays, decks and stairs excluded), covered when the plan projection of any
 * foliage triangle (1 m raster) falls on them: the baked hero / palm / aquatic `_foliage` plus every instanced
 * archipelago-flora.bin tree's prototype leaves (`floraCanopy`).
 */
export function canopyCoverage(coast: CoastGrid, terrain: OcclusionBVH, solid: OcclusionBVH, foliage: Float32Array, skip: Vec2[][] = []) {
  const n = 1536, o = 768, mask = new Uint8Array(n * n);
  for (let i = 0; i < foliage.length; i += 9) {
    const ax = foliage[i], az = foliage[i + 2], bx = foliage[i + 3], bz = foliage[i + 5], cx = foliage[i + 6], cz = foliage[i + 8];
    const det = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(det) < 1e-6) continue;
    const u0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) + o)), u1 = Math.min(n - 1, Math.floor(Math.max(ax, bx, cx) + o));
    const t0 = Math.max(0, Math.floor(Math.min(az, bz, cz) + o)), t1 = Math.min(n - 1, Math.floor(Math.max(az, bz, cz) + o));
    for (let u = u0; u <= u1; u++) for (let t = t0; t <= t1; t++) {
      const px = u + 0.5 - o, pz = t + 0.5 - o;
      const s = ((px - ax) * (cz - az) - (cx - ax) * (pz - az)) / det, r = ((bx - ax) * (pz - az) - (px - ax) * (bz - az)) / det;
      if (s >= 0 && r >= 0 && s + r <= 1) mask[t * n + u] = 1;
    }
  }
  let ground = 0, covered = 0;
  for (let x = -759; x < 760; x += 2) for (let z = -759; z < 760; z += 2) {
    if (coastDistance(coast, x, z) > -2 || skip.some(r => pointIn(r, [x, z]))) continue;
    const t = down(terrain, x, z), s = down(solid, x, z);
    if (t < 1 || s > t + 0.05) continue;
    ground++;
    if (mask[Math.floor(z + o) * n + Math.floor(x + o)]) covered++;
  }
  return { ground: ground * 4, canopy: covered / ground };
}

// ------------------------------------------------------------------ the instanced flora

export const VEGETATION_GLB = fileURLToPath(new URL("../../../public/harbour/flora/vegetation.glb", import.meta.url));
/**
 * A flora seat sits on the first VISIBLE surface straight down (terrain + relief skin + arch: the rolling lawn, the
 * slope skin, a forum bed) within this (m). Trees are seated on the skin, never on the coarse core under it, so a
 * trunk sunk into the lawn or hovering over it fails here.
 */
export const FLORA_SEAT = 0.3;

/** `archipelago-flora.bin` through the runtime's own HBVG v1 parser (every record kept: nothing silently dropped). */
export function readFlora(bytes: Uint8Array): ParsedVegetationInstances {
  const parsed = parseVegetationInstances(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.protoCount, VEG_PROTOTYPE_NAMES.length);
  assert.equal(parsed.count, view.getUint32(8, true), "Flora records rejected by the runtime parser");
  assert.deepEqual([...VEG_PROTOTYPE_NAMES], [...FLORA_PROTOTYPES], "Flora prototype table drifted from the runtime");
  return parsed;
}

/**
 * Every instanced tree stands on land (the coast SDF, ground above the beach line), seated within FLORA_SEAT of the first
 * visible surface straight down (`bvh` is the visible ground: terrain + relief + arch, see `visibleBVH`), outside every
 * civic footprint and monument plaza, with HBVG scales in range. Returns the record count and the worst seat error.
 */
export function checkFlora(parsed: ParsedVegetationInstances, bvh: OcclusionBVH, w: World, coast: CoastGrid) {
  assert(parsed.count > 0, "No instanced flora");
  const civic = w.civic.map(p => ({ id: p.id, poly: box([p.position[0], p.position[2]], p.rotationY, p.footprint[0], p.footprint[1]) }));
  const plazas = (w.archipelago.portMonuments ?? []).map(m => ({ id: m.slug, poly: plazaCourse(m) }));
  let seat = 0, edges = 0;
  for (const bucket of parsed.buckets) for (const t of bucket) {
    const at = `${VEG_PROTOTYPE_NAMES[t.protoId]} at ${t.x.toFixed(1)},${t.z.toFixed(1)}`;
    assert(Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.z), "Non-finite flora " + at);
    assert(t.scaleXZ >= 0.35 && t.scaleXZ <= 1.8 && t.scaleY >= 0.35 && t.scaleY <= 1.8, "Flora scale " + at);
    const aspect = t.scaleXZ / t.scaleY;
    assert(aspect >= FLORA_ASPECT[0] - 1e-6 && aspect <= FLORA_ASPECT[1] + 1e-6, `Flora aspect ${aspect.toFixed(2)} squashes the crown: ${at}`);
    // on land in the coast SDF (inside its ~0.75 m texel at the shore) and on ground above the beach line
    const shore = coastDistance(coast, t.x, t.z);
    assert(shore < 0.75 && t.y > 0.8, `Flora off the land (${shore.toFixed(2)} m, y ${t.y.toFixed(2)}) ${at}`);
    // footprints first: no terrace-edge allowance ever excuses a tree on a civic plinth or a monument plaza
    for (const { id, poly } of [...civic, ...plazas]) assert(!pointIn(poly, [t.x, t.z]), `Flora on ${id}: ${at}`);
    const ground = down(bvh, t.x, t.z);
    // a trunk within 6 cm of a terrace edge can land on either side of the quantised wall (as in the BVH / render
    // check), but it must still be seated on one of them: some ground sample beside it within FLORA_SEAT
    if (Math.abs(ground - t.y) >= FLORA_SEAT && near(bvh, t.x, t.z)) {
      const side = edgeSamples(bvh, t.x, t.z).reduce((best, y) => Math.min(best, Math.abs(y - t.y)), Infinity);
      assert(side < FLORA_SEAT, `Flora on a terrace edge seated on neither side (${side.toFixed(2)} m off): ${at}`);
      seat = Math.max(seat, side);
      edges++;
      continue;
    }
    seat = Math.max(seat, Math.abs(ground - t.y));
    assert(Math.abs(ground - t.y) < FLORA_SEAT, `Flora floats or sinks ${(t.y - ground).toFixed(2)} m: ${at}`);
  }
  assert(edges <= parsed.count * 0.01, `${edges} flora seats on terrace edges`);
  return { count: parsed.count, seat: +seat.toFixed(3), edges };
}

/**
 * Leaf triangles (pattern id > 0: needles, leaves, blossom; never trunks) of each prototype in its own frame at scale 1:
 * the trained pines from `pinePrototypes`, the others from vegetation.glb's LOD0 nodes.
 */
export async function floraLeaves(glbPath = VEGETATION_GLB): Promise<Float32Array[]> {
  const doc = await readCell(await readFile(glbPath));
  const nodes = new Map(doc.getRoot().listNodes().map(n => [n.getName(), n]));
  const v = new Vector3(), m = new Matrix4();
  return VEG_PROTOTYPE_NAMES.map((name, id) => {
    const out: number[] = [];
    if (name.startsWith("pine_")) {
      const g = pinePrototypes(id)[0], pos = g.getAttribute("position"), col = g.getAttribute("color"), idx = g.getIndex()!;
      for (let i = 0; i + 2 < idx.count; i += 3) {
        const k = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)];
        if (Math.floor(col.getW(k[0]) * 16 + 0.5) === 0) continue;
        for (const j of k) out.push(pos.getX(j), pos.getY(j), pos.getZ(j));
      }
      return Float32Array.from(out);
    }
    const node = nodes.get(name)!;
    m.fromArray(node.getWorldMatrix());
    for (const prim of node.getMesh()!.listPrimitives()) {
      const pos = prim.getAttribute("POSITION")!, col = prim.getAttribute("COLOR_0")!, idx = prim.getIndices()!, el: number[] = [], c: number[] = [];
      for (let i = 0; i + 2 < idx.getCount(); i += 3) {
        const k = [idx.getScalar(i), idx.getScalar(i + 1), idx.getScalar(i + 2)];
        col.getElement(k[0], c);
        if (Math.floor(c[3] * 16 + 0.5) === 0) continue;
        for (const j of k) {
          pos.getElement(j, el);
          v.set(el[0], el[1], el[2]).applyMatrix4(m);
          out.push(v.x, v.y, v.z);
        }
      }
    }
    return Float32Array.from(out);
  });
}

/** World-space leaf triangles of every instance (T * R_y(yaw) * S(scaleXZ, scaleY, scaleXZ), as the runtime composes it). */
export function floraCanopy(parsed: ParsedVegetationInstances, leaves: Float32Array[]): Float32Array {
  const total = parsed.buckets.reduce((n, b, id) => n + b.length * leaves[id].length, 0), out = new Float32Array(total);
  let o = 0;
  for (const [id, bucket] of parsed.buckets.entries()) for (const t of bucket) {
    const c = Math.cos(t.yaw), s = Math.sin(t.yaw), src = leaves[id];
    for (let i = 0; i < src.length; i += 3) {
      const x = src[i] * t.scaleXZ, z = src[i + 2] * t.scaleXZ;
      out[o++] = t.x + x * c + z * s;
      out[o++] = t.y + src[i + 1] * t.scaleY;
      out[o++] = t.z - x * s + z * c;
    }
  }
  return out;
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

/**
 * World-space triangles of a decoded cell (node transforms applied): every mesh of one woodblock kind, or the one node
 * named exactly `name` (e.g. `archipelago-west_arch`: the solid stonework without its `_ornament` sibling).
 */
export function cellTriangles(doc: Document, name: string) {
  const out: number[] = [], v = new Vector3(), m = new Matrix4();
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || ((mesh.getExtras() as { woodblock?: string }).woodblock !== name && node.getName() !== name)) continue;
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

/** The URLs the runtime loads are exactly the installed files: a layout that lists no cells mounts no islands. */
export function checkRuntimeUrls(w: World) {
  assert.deepEqual(w.archipelago.cells, cells.map(id => `/harbour/${id}.glb`), "Runtime cell list");
  assert.equal(w.archipelago.occlusionBvh, "/harbour/occlusion.bvh", "Runtime occlusion BVH");
  assert.equal(w.sea.sdf, "/harbour/sea-sdf.webp", "Runtime sea SDF");
  assert.equal(w.sea.fairways, "/harbour/fairways.png", "Runtime fairways");
}

export async function checkAssets(dir: string, png: string, w: World) {
  checkRuntimeUrls(w);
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
  assert(binary.byteLength < BVH_BUDGET, `Occlusion BVH ${binary.byteLength} B over the ${BVH_BUDGET} B budget`);
  assert(binary.byteLength + BVH_HEADROOM <= BVH_BUDGET, `Occlusion BVH ${binary.byteLength} B leaves under ${BVH_HEADROOM} B of headroom`);
  const bvh = deserializeOcclusionBVH(binary);
  const flora = readFlora(await readFile(file(FLORA_FILE)));
  const waterline = checkWaterline(bvh, w);
  const civicSamples = checkCivic(bvh, w, coast);
  const reefClearance = checkReefStacks(w), forumClearance = checkForum(w), forecourtClearance = checkForecourt(w), farPorts = checkFarPorts(w), wreckCove = checkWreckCove(w);
  const monumentClearance = checkMonuments(bvh, w, coast), bannerMastCount = checkBannerMasts(w, coast), portPigments = checkPortPigments();
  for (const light of w.lights) if (light.color) checkColor(light.color);
  const solid: Float32Array[] = [], terrain: Float32Array[] = [], foliage: Float32Array[] = [], skin: Float32Array[] = [], visible: Float32Array[] = [];
  const bytes: Record<string, number> = {}, kinds: Record<string, number> = {};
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
      const spec = KINDS.find(k => k.kind === kind && mesh.getName() === cell + k.suffix);
      assert(spec && names.includes(cell + spec.suffix), "Mesh name " + mesh.getName());
      for (const prim of mesh.listPrimitives()) {
        const oid = prim.getAttribute("_OBJECTID")!, rgba = prim.getAttribute("COLOR_0")!, normal = prim.getAttribute("NORMAL")!;
        assert(oid.getType() === "SCALAR" && oid.getArray() instanceof Uint8Array && !oid.getNormalized(), "_OBJECTID layout");
        assert(rgba.getType() === "VEC4" && normal.getType() === "VEC3");
        const values: number[] = [];
        let minAO = 1, maxAO = 0;
        for (let i = 0; i < oid.getCount(); i++) {
          const id = oid.getScalar(i);
          assert(Number.isInteger(id) && id >= 8 && id <= 179, "_OBJECTID out of range " + id);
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
    for (const { key, suffix, solid: isSolid } of KINDS) {
      const tris = cellTriangles(doc, cell + suffix);
      kinds[key] = (kinds[key] ?? 0) + tris.length / 9;
      if (isSolid) solid.push(tris);
      if (key === "terrain") terrain.push(tris);
      if (key === "terrain" || key === "relief") skin.push(tris);
      if (isSolid || key === "relief") visible.push(tris);
      if (key === "foliage") foliage.push(tris);
    }
  }
  const total = Object.values(bytes).reduce((a, b) => a + b, 0);
  assert(total < GLB_BUDGET, `Cell GLBs ${total} B over the ${GLB_BUDGET} B budget`);
  // the README's promise: the botany seat moved to archipelago-flora.bin, so the cells keep GLB_HEADROOM free
  assert(total + GLB_HEADROOM <= GLB_BUDGET, `Cell GLBs ${total} B leave under ${GLB_HEADROOM} B of headroom`);
  // The BVH holds exactly the solid (terrain + arch) triangles: ornament, foliage, lanterns and windows never steal picks.
  assert.equal(triangles, kinds.terrain + kinds.arch, "BVH triangle count differs from the solid cells");
  const rendered = buildOcclusionBVH(join9(solid)), seen = buildOcclusionBVH(join9(visible));
  const floraSeats = checkFlora(flora, seen, w, coast);
  const parity = checkSkinParity(bvh, seen, w);
  foliage.push(floraCanopy(flora, await floraLeaves()));
  const { canopy, ground } = canopyCoverage(coast, buildOcclusionBVH(join9(terrain)), rendered, join9(foliage),
    w.islands.filter(i => i.id === "wreck-cove").map(i => i.land[0].outer));
  assert(canopy >= CANOPY_MIN, `Canopy covers ${(100 * canopy).toFixed(1)}% of the raw island ground`);
  const coverBytes = await readFile(file(GROUNDCOVER_FILE));
  const groundcover = checkGroundCover(coverBytes, buildOcclusionBVH(join9(skin)), w, coast);
  let rays = 0;
  for (let x = -700; x <= 700; x += 7) for (let z = -700; z <= 700; z += 7) {
    const a = down(bvh, x + 0.31, z + 0.17), b = down(rendered, x + 0.31, z + 0.17);
    if (a === -Infinity && b === -Infinity) continue;
    // quantised render positions sit within ~1 cm of the exact BVH soup; only a wall or outer edge within 6 cm may flip the hit
    assert(Math.abs(a - b) < 0.12 || near(bvh, x + 0.31, z + 0.17), `BVH / rendered mismatch at ${x},${z}: ${a} vs ${b}`);
    rays++;
  }
  return { ...capacity, triangles, airMargin, tightest, gltfErrors: 0, bytes, glbBytes: total, bvhBytes: binary.byteLength, kinds, civicSamples, rays,
    canopy: +canopy.toFixed(4), groundM2: ground, waterline, reefStacks: REEF_STACKS.length, reefClearance: +reefClearance.toFixed(2),
    forumClearance: +forumClearance.toFixed(2), forecourtClearance: +forecourtClearance.toFixed(2), farPorts, portMonuments: w.archipelago.portMonuments!.length,
    flora: floraSeats.count, floraSeat: floraSeats.seat, floraBytes: (await readFile(file(FLORA_FILE))).byteLength,
    groundcover: { ...groundcover, bytes: coverBytes.byteLength },
    monumentClearance: +monumentClearance.toFixed(2), bannerMasts: bannerMastCount, portPigments, wreckCove, parity };
}

function join9(parts: Float32Array[]) {
  const out = new Float32Array(parts.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of parts) { out.set(a, o); o += a.length; }
  return out;
}

/** The visible ground of a staged world (terrain + relief skin + arch triangles of every cell), as one BVH. */
export async function visibleBVH(dir: string) {
  const parts: Float32Array[] = [];
  for (const cell of cells) {
    const doc = await readCell(await readFile(join(dir, cell + ".glb")));
    for (const { key, suffix, solid } of KINDS) if (solid || key === "relief") parts.push(cellTriangles(doc, cell + suffix));
  }
  return buildOcclusionBVH(join9(parts));
}

/** Skin / core parity: visible ground above this (m) must have solid (BVH) ground under it. */
export const PARITY_WATER = 0.8;
/** The solid core may sit at most this far (m) under the visible skin straight down (the skin's drop + bump). */
export const PARITY_SINK = 0.9;
/** ...and may poke at most this far (m) through it (a cove boulder or a seawall is visible AND solid: zero). */
export const PARITY_POKE = 0.25;
/** An oblique ray that meets visible land must meet solid land within this (m) further along it. */
export const PARITY_OBLIQUE = 1.6;

/**
 * The relief skin and the solid core agree, separately from the quantisation check above: on a 1.9 m grid every
 * vertical ray that sees land above the beach line finds the BVH under it (no above-water misses: the Hyperliquid
 * cliffs, the Stroll Garden beach, the lagoon rim, the cove horns), the core never lies more than PARITY_SINK under the
 * skin nor pokes more than PARITY_POKE through it; and oblique rays aimed down at every island's coast from the sea
 * (35 degrees down, from 8 bearings) hit solid ground within PARITY_OBLIQUE of the visible hit. Rays within 6 cm of a
 * wall or a mesh edge are exempt (either face is right), as in the quantisation check.
 */
export function checkSkinParity(bvh: OcclusionBVH, seen: OcclusionBVH, w: World) {
  let rays = 0, sink = 0, poke = 0, oblique = 0, obliqueRays = 0;
  for (let x = -700; x <= 700; x += 1.9) for (let z = -700; z <= 700; z += 1.9) {
    const px = x + 0.23, pz = z + 0.41, v = down(seen, px, pz);
    if (!(v > PARITY_WATER)) continue;
    rays++;
    const b = down(bvh, px, pz);
    if (near(seen, px, pz) || near(bvh, px, pz)) continue;
    assert(b > -Infinity, `Visible land at ${px.toFixed(2)},${pz.toFixed(2)} (y ${v.toFixed(2)}) has no solid ground under it`);
    sink = Math.max(sink, v - b);
    poke = Math.max(poke, b - v);
    assert(v - b <= PARITY_SINK, `Solid core ${(v - b).toFixed(2)} m under the skin at ${px.toFixed(2)},${pz.toFixed(2)}`);
    assert(b - v <= PARITY_POKE, `Solid core pokes ${(b - v).toFixed(2)} m through the skin at ${px.toFixed(2)},${pz.toFixed(2)}`);
  }
  const ray = (tree: OcclusionBVH, o: Vec3, d: Vec3) => raycastOcclusionBVH(tree, o[0], o[1], o[2], d[0], d[1], d[2], 200)?.distance ?? Infinity;
  for (const island of w.islands) for (const outline of island.land.map(l => l.outer)) {
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i], b = outline[(i + 1) % outline.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let s = 1.7; s < l; s += 6) for (let k = 0; k < 8; k++) {
        const t = s / l, p: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const th = k * Math.PI / 4 + 0.13, c = Math.cos(0.61), d: Vec3 = [-Math.cos(th) * c, -Math.sin(0.61), -Math.sin(th) * c];
        const o: Vec3 = [p[0] - d[0] * 60, 4 - d[1] * 60, p[1] - d[2] * 60];
        const tv = ray(seen, o, d);
        if (!Number.isFinite(tv) || o[1] + d[1] * tv <= PARITY_WATER) continue;
        obliqueRays++;
        const tb = ray(bvh, o, d), hx = o[0] + d[0] * tv, hy = o[1] + d[1] * tv, hz = o[2] + d[2] * tv;
        if (tb - tv > PARITY_OBLIQUE) {
          // exempt: a wall or mesh edge within 6 cm; a ray that threads a crease or a crack (one 10 cm aside meets the
          // core); a sight line grazing a slope as steep as itself (the hit is on top of the ground and the solid core
          // lies within PARITY_SINK straight under it, which the vertical grid holds everywhere)
          if (near(seen, hx, hz) || near(bvh, hx, hz)) continue;
          if (([[0.1, 0, 0], [-0.1, 0, 0], [0, 0, 0.1], [0, 0, -0.1], [0, 0.1, 0]] as Vec3[])
            .some(([a, b, e]) => ray(bvh, [o[0] + a, o[1] + b, o[2] + e], d) - tv <= PARITY_OBLIQUE)) continue;
          const under = down(bvh, hx, hz);
          if (down(seen, hx, hz) - hy < 0.05 && hy - under <= PARITY_SINK && under - hy <= PARITY_POKE) continue;
        }
        oblique = Math.max(oblique, Math.min(tb - tv, 99));
        assert(tb - tv <= PARITY_OBLIQUE, `Oblique ray at ${island.id} ${hx.toFixed(2)},${hy.toFixed(2)},${hz.toFixed(2)} sees land the BVH misses (${(tb - tv).toFixed(2)} m on)`);
      }
    }
  }
  return { rays, sink: +sink.toFixed(3), poke: +poke.toFixed(3), obliqueRays, oblique: +oblique.toFixed(3) };
}

/** Ground-cover anchors (HBGC v1, archipelago-groundcover.bin) and the instances they expand to. */
export const GROUNDCOVER_ANCHORS: [number, number] = [4000, 7200];
/** How far (m) an expanded ground-cover instance may sit off the visible ground (terrain + relief). */
export const GROUNDCOVER_SEAT = 0.6;

/**
 * The ground cover, parsed by the runtime's own decoder: anchors in budget, every instance on land and on the visible
 * ground (cluster sub-instances ride the anchor's tangent plane, so a terrace edge or a mound may lift one a little),
 * off every civic plinth and monument plaza, and no flower cup in the runtime's poppy band (Rule of One Scarlet:
 * `instVar < 0.28` paints the poppy, so every flower variant stays at 5/15 or above) and no scarlet ground tint.
 */
export function checkGroundCover(bytes: Uint8Array, skin: OcclusionBVH, w: World, coast: CoastGrid) {
  const decoded = decodeGroundCover(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  assert.equal(decoded.version, 1, "HBGC version");
  const [lo, hi] = GROUNDCOVER_ANCHORS;
  assert(decoded.totalAnchors >= lo && decoded.totalAnchors <= hi, `Ground cover holds ${decoded.totalAnchors} anchors (want ${lo}-${hi})`);
  assert.equal(bytes.byteLength, 32 + 8 * GC_ARCHETYPES.length + 12 * decoded.totalAnchors, "HBGC byte length");
  const civic = w.civic.map(p => ({ id: p.id, poly: box([p.position[0], p.position[2]], p.rotationY, p.footprint[0], p.footprint[1]) }));
  const plazas = (w.archipelago.portMonuments ?? []).map(m => ({ id: m.slug, poly: plazaCourse(m) }));
  const anchors: Record<string, number> = {}, instances: Record<string, number> = {};
  let seat = 0, edges = 0;
  for (const a of decoded.archetypes) {
    anchors[a.archetype] = a.anchorCount;
    instances[a.archetype] = a.instanceCount;
    for (let i = 0; i < a.instanceCount; i++) {
      const x = a.aInstPos[4 * i], y = a.aInstPos[4 * i + 1], z = a.aInstPos[4 * i + 2], at = `${a.archetype} at ${x.toFixed(1)},${z.toFixed(1)}`;
      assert(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), "Non-finite ground cover " + at);
      const shore = coastDistance(coast, x, z);
      assert(shore < 0.75 && y > 0.5, `Ground cover off the land (${shore.toFixed(2)} m, y ${y.toFixed(2)}) ${at}`);
      for (const { id, poly } of [...civic, ...plazas]) assert(!pointIn(poly, [x, z]), `Ground cover on ${id}: ${at}`);
      const ground = down(skin, x, z), off = Math.abs(ground - y);
      if (off >= GROUNDCOVER_SEAT) {
        const side = edgeSamples(skin, x, z).reduce((best, v) => Math.min(best, Math.abs(v - y)), Infinity);
        assert(near(skin, x, z) && side < GROUNDCOVER_SEAT, `Ground cover ${off.toFixed(2)} m off the ground: ${at}`);
        edges++;
      } else seat = Math.max(seat, off);
      checkLinearColor(a.aInstGround[4 * i] / 255, a.aInstGround[4 * i + 1] / 255, a.aInstGround[4 * i + 2] / 255);
      if (a.archetype === "flowers") assert(a.aInstMeta[4 * i + 2] / 255 >= 0.3, "Poppy-band flower " + at);
    }
  }
  for (const arch of ["grass", "understory", "maquis", "flowers", "rocks", "coastal"]) assert(anchors[arch]! > 0, "No " + arch + " ground cover");
  return { anchors, instances, totalAnchors: decoded.totalAnchors, totalInstances: decoded.totalInstances, seat: +seat.toFixed(3), edges };
}

/** A vertical ray within 6 cm of a wall or a mesh edge can legitimately land on either side of the quantised face. */
/** Ground heights 6 cm either side of (x, z) along both axes (the two faces of a terrace edge). */
function edgeSamples(bvh: OcclusionBVH, x: number, z: number) {
  return [-0.06, 0.06].flatMap(d => [down(bvh, x + d, z), down(bvh, x, z + d)]);
}
/** True on a terrace edge: the ground 6 cm around (x, z) spans more than half a metre. */
export function near(bvh: OcclusionBVH, x: number, z: number) {
  const ys = edgeSamples(bvh, x, z);
  return Math.max(...ys) - Math.min(...ys) > 0.5;
}
