import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { NodeIO } from "@gltf-transform/core";
import { Color } from "three";
import sharp from "sharp";
import { buildOcclusionBVH, deserializeOcclusionBVH, raycastOcclusionBVH, segmentOccludedByBVH, serializeOcclusionBVH } from "../../../src/harbour/engine/bvh";
import type { BridgeSpanV3, HullClass, Vec3 } from "../../../src/harbour/layout/types";
import { WAVES } from "../../../src/harbour/ocean/waves";
import { buildSimLayout } from "../../../src/harbour/sim/layout-graph";
import { coastDistance, type CoastGrid } from "../../../src/harbour/sim/obstacles";
import { isAlarmScarlet } from "../../../src/harbour/world/woodblock-palette";
import { axis, capacity, cells, envelope, gateId, ports, type World } from "./world";
import { FAIR, fairways, readCoast, SIZE } from "./sdf-gen";

const { validateBytes } = createRequire(import.meta.url)("gltf-validator") as {
  validateBytes(data: Uint8Array): Promise<{ issues: { numErrors: number; messages: unknown[] } }>;
};

// Zero-radius rectangles conservatively enclose headed hulls. A swinging
// hull uses an entire disk, including the rode and the furthest corner.
interface Foot { id: string; x: number; z: number; hx: number; hz: number; r: number }
function separation(a: Foot, b: Foot) {
  return Math.hypot(Math.max(0, Math.abs(a.x - b.x) - a.hx - b.hx),
    Math.max(0, Math.abs(a.z - b.z) - a.hz - b.hz)) - a.r - b.r;
}

export function witness(w: World, coast: CoastGrid) {
  const feet: Foot[] = [];
  const counts: Record<string, Record<string, number>> = {};
  const totals: Record<string, number> = {};
  function add(group: string, id: string, cls: HullClass, [x, , z]: Vec3, heading: number, r = 0) {
    const { length, beam } = envelope(cls), c = Math.abs(Math.cos(heading)), s = Math.abs(Math.sin(heading));
    const hx = r ? 0 : (length * s + beam * c) / 2, hz = r ? 0 : (length * c + beam * s) / 2;
    const foot = { id, x, z, hx, hz, r };
    assert(Math.abs(x) + hx + r < 768 && Math.abs(z) + hz + r < 768, "Off chart " + id);
    if (r) assert(coastDistance(coast, x, z) > r + 1, "Swing hits coast " + id);
    else {
      // Cover the entire envelope with a <= 1 m lattice. Margin includes
      // half a sample diagonal, raster quantisation and R8 rounding.
      const nx = Math.ceil(2 * hx), nz = Math.ceil(2 * hz);
      for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++)
        assert(coastDistance(coast, x + hx * (2 * i / nx - 1), z + hz * (2 * j / nz - 1)) > 1.65,
          "Hull hits coast " + id);
    }
    for (const other of feet) assert(id !== other.id && separation(foot, other) > 0, id + " overlaps " + other.id);
    feet.push(foot);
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
  for (const [chain, , , , n, flags] of ports) {
    const pier = w.piers.find(p => p.chain === chain)!;
    assert(totals[pier.id] >= n && (counts[pier.id].flagship ?? 0) >= flags, "Short on " + chain);
  }
  assert(core >= 731);
  for (const p of w.zones.shoals!.slots) add("shoals", "shoal/" + feet.length, "medium", p, 0, 3 + envelope("medium").radius);
  for (const p of w.zones.reserveAnchorage!.slots) add("reserve", "reserve/" + feet.length, "large", p, 0, 2.5 + envelope("large").radius);
  for (const s of w.zones.wreckCove!.slots) add("wreck", s.id, s.class, s.position, s.headingRad);
  assert(totals.shoals === 20 && totals.reserve === 20 && totals.wreck === 88);
  return { core, all: feet.length, totals, counts, feet };
}

function underside(span: BridgeSpanV3, s: number) {
  const p = span.underside;
  for (let i = 1; i < p.length; i++) if (s >= p[i - 1][0] && s <= p[i][0]) {
    const [a, y] = p[i - 1], [b, t] = p[i];
    return y + (s - a) * (t - y) / (b - a);
  }
  throw Error("Outside certified arch");
}

export function navigation(w: World, coast: CoastGrid, feet: Foot[]) {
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
  const draft = w.deckY + 26 + WAVES.reduce((sum, wave) => sum + wave.amp, 0) + 2;
  let minMargin = Infinity;
  const crossings = new Set<string>();
  for (const edge of w.lanesV3) {
    assert(edge.profileMask && edge.widthM >= envelope("flagship").beam);
    assert(w.lanesV3.some(e => e.from === edge.to && e.to === edge.from), "Unpaired " + edge.id);
    const r = edge.widthM / 2;
    for (let i = 1; i < edge.path.length; i++) {
      const { point, length } = axis({ a: edge.path[i - 1], b: edge.path[i] });
      for (let k = 0; k <= Math.ceil(length * 2); k++) {
        const [x, z] = point(Math.min(length, k / 2));
        assert(coastDistance(coast, x, z) > r + 1.25, "Lane hits land " + edge.id);
        const disk = { id: edge.id, x, z, hx: 0, hz: 0, r };
        for (const f of feet) {
          if (Math.abs(f.x - x) > 32 || Math.abs(f.z - z) > 32) continue;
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
          minMargin = Math.min(minMargin, underside(span, s - margin) - draft, underside(span, s + margin) - draft);
          assert(minMargin >= 0, "Air draft " + edge.id);
        }
      }
    }
  }
  assert.deepEqual(crossings, new Set(span.laneIds));
  assert(crossings.size === 2);
  // Forward and reverse reachability with every overhead edge removed.
  for (const reverse of [true, false]) {
    const seen = new Set(["north"]);
    for (const node of seen) for (const e of w.lanesV3)
      if (!e.spanId && (reverse ? e.to : e.from) === node) seen.add(reverse ? e.from : e.to);
    for (const pier of w.piers) assert(seen.has(gateId(pier)), "No bypass " + pier.id);
  }
  return minMargin;
}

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

export function checkColor(color: string) {
  assert(!isAlarmScarlet(color), "Decorative scarlet " + color);
}

export async function checkAssets(dir: string, png: string, w: World) {
  const file = (name: string) => join(dir, name);
  const coast = await readCoast(png, w);
  const raw = (path: string) => sharp(path).ensureAlpha().raw().toBuffer();
  assert((await raw(png)).equals(await raw(file("sea-sdf.webp"))), "Lossy coast");
  const fair = file("fairways.png");
  const meta = await sharp(fair).metadata();
  assert(meta.width === FAIR && meta.height === FAIR && meta.channels === 4 && (await raw(fair)).equals(fairways(w)));
  assert(coast.data.length === SIZE * SIZE && coastDistance(coast, -118, -72) < -20 &&
    coastDistance(coast, -158, 78) > 8 && coastDistance(coast, -8, 73.5) > 30, "Coast polarity / orientation");
  const { feet, ...capacity } = witness(w, coast);
  const sim = buildSimLayout(w, coast);
  const core = sim.slots.filter(s => ["berth", "mooring", "far"].includes(s.kind));
  assert.equal(core.length, capacity.core);
  for (const slot of core) assert(!slot.conflicts.length, "Simulator conflict " + slot.id);
  const airMargin = navigation(w, coast, feet);
  const binary = await readFile(file("occlusion.bvh"));
  const triangles = checkBVH(binary, w);
  const geometry = new Float32Array(9 * triangles);
  let vertices = 0;
  const color = new Color();
  for (const light of w.lights) if (light.color) checkColor(light.color);
  for (const cell of cells) {
    const path = file(cell + ".glb"), bytes = await readFile(path);
    assert(gunzipSync(await readFile(path + ".gz")).equals(bytes), "Gzip drift " + cell);
    const { issues } = await validateBytes(bytes);
    assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages));
    const doc = await new NodeIO().readBinary(bytes);
    for (const mesh of doc.getRoot().listMeshes()) for (const primitive of mesh.listPrimitives()) {
      const pos = primitive.getAttribute("POSITION")!, tags = primitive.getAttribute("_WOODBLOCK")!;
      const normal = primitive.getAttribute("NORMAL")!, rgba = primitive.getAttribute("COLOR_0")!;
      assert(tags.getType() === "VEC4" && rgba.getType() === "VEC4" && normal.getType() === "VEC3");
      const values: number[] = [];
      let minAO = 1, maxAO = 0;
      for (let i = 0; i < pos.getCount(); i++) {
        rgba.getElement(i, values);
        checkColor("#" + color.setRGB(values[0], values[1], values[2]).getHexString());
        minAO = Math.min(minAO, values[3]);
        maxAO = Math.max(maxAO, values[3]);
        tags.getElement(i, values);
        assert(values[0] > 0 && values.every(n => n >= 0 && n <= 1));
      }
      assert(minAO >= 0 && maxAO <= 1 && minAO < maxAO);
      geometry.set(pos.getArray()!, 3 * vertices);
      vertices += pos.getCount();
    }
  }
  assert(vertices === triangles * 3);
  assert(binary.equals(serializeOcclusionBVH(buildOcclusionBVH(geometry))), "BVH does not match cell triangles");
  return { ...capacity, triangles, airMargin, gltfErrors: 0 };
}
