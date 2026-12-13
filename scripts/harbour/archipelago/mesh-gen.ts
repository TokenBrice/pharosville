import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Document, NodeIO } from "@gltf-transform/core";
import { Color, ShapeUtils, Vector2 } from "three";
import type { BridgeV3, IslandV3, PolygonV3, Vec2, Vec3 } from "../../../src/harbour/layout/types";
import { buildOcclusionBVH, serializeOcclusionBVH } from "../../../src/harbour/engine/bvh";
import { WOODBLOCK_TOKENS as ink } from "../../../src/harbour/world/woodblock-palette";
import { axis, cells, ellipse, strip, type World } from "./world";

const stone = ink.limestoneLit, slate = ink.slateRoofDeep, cedar = ink.cedarTimber;
const ochre = ink.bengaraOchre, gold = ink.paperRim, shade = ink.limestoneShade;
const basalt = ["#35444b", "#566465", "#485354", "#687371", "#424c55"];
const v = ([x, z]: Vec2, y: number): Vec3 => [x, y, z];
const rect = (x: number, z: number, w: number, d: number) => strip([x - w / 2, z], [x + w / 2, z], d);
const rgb = new Map<string, Color>();

// Hard seams are deliberate. No normal averaging or position welding.
// The same float32 position stream is the collision mesh and GLB triangle soup.
class Cell {
  positions: number[] = [];
  normals: number[] = [];
  colors: number[] = [];
  tags: number[] = [];
  object = 0;
  thin = false;

  tri(a: Vec3, b: Vec3, c: Vec3, color: string) {
    const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
    const u = c[0] - a[0], t = c[1] - a[1], w = c[2] - a[2];
    const nx = y * w - z * t, ny = z * u - x * w, nz = x * t - y * u;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-7) throw Error("Degenerate facet " + a);
    this.positions.push(...a, ...b, ...c);
    if (!rgb.has(color)) rgb.set(color, new Color(color));
    const { r, g, b: blue } = rgb.get(color)!;
    const rim = color === stone || color === gold || color === ink.slateRoofRidge;
    for (let i = 0; i < 3; i++) {
      this.normals.push(nx / length, ny / length, nz / length);
      this.colors.push(r, g, blue, 1);
      this.tags.push(this.object, this.thin ? 92 : color === slate ? 245 : 178, this.thin ? 255 : 0, rim ? 255 : 0);
    }
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: string) {
    this.tri(a, b, c, color);
    this.tri(c, d, a, color);
  }

  band(lo: Vec3[], hi: Vec3[], color: string | string[]) {
    for (let i = 0; i < lo.length; i++) {
      const j = (i + 1) % lo.length;
      this.quad(lo[i], hi[i], hi[j], lo[j], typeof color === "string" ? color : color[i % color.length]);
    }
  }

  cap({ outer, holes }: PolygonV3, y: number, color: string, flip = false) {
    const ring = (points: Vec2[]) => points.map(([x, z]) => new Vector2(x, z));
    const points = [outer, ...holes].flat().map(p => v(p, y));
    for (const [a, b, c] of ShapeUtils.triangulateShape(ring(outer), holes.map(ring))) {
      this.tri(points[a], points[flip ? b : c], points[flip ? c : b], color);
    }
  }

  plinth(p: PolygonV3, lo: number, hi: number, color: string) {
    this.band(p.outer.map(q => v(q, lo)), p.outer.map(q => v(q, hi)), color);
    this.cap(p, hi, color);
    this.cap(p, lo, color, true);
  }

  box(x: number, z: number, w: number, d: number, lo: number, hi: number, color: string) {
    this.plinth(rect(x, z, w, d), lo, hi, color);
  }

  // Local horizon AO, sampled in eight directions at three radii. A
  // triangle height buffer catches broad overhangs between distant vertices.
  bakeAO() {
    const p = this.positions, n = 1536, heights = new Float32Array(n * n).fill(-6);
    const origin = n / 2;
    for (let i = 0; i < p.length; i += 9) {
      const x = p[i], z = p[i + 2], ax = p[i + 3] - x, az = p[i + 5] - z;
      const bx = p[i + 6] - x, bz = p[i + 8] - z, det = ax * bz - az * bx;
      if (Math.abs(det) < 1e-6) continue;
      for (let u = Math.floor(x + Math.min(0, ax, bx)); u <= x + Math.max(0, ax, bx); u++)
        for (let t = Math.floor(z + Math.min(0, az, bz)); t <= z + Math.max(0, az, bz); t++) {
          const s = ((u + 0.5 - x) * bz - (t + 0.5 - z) * bx) / det;
          const f = ((t + 0.5 - z) * ax - (u + 0.5 - x) * az) / det;
          if (s < 0 || f < 0 || s + f > 1) continue;
          const k = (t + origin) * n + u + origin;
          heights[k] = Math.max(heights[k], (1 - s - f) * p[i + 1] + s * p[i + 4] + f * p[i + 7]);
        }
    }
    const offsets = [1, n + 1, n, n - 1, -1, -n - 1, -n, 1 - n];
    for (let i = 0; i < p.length; i += 3) {
      const k = (Math.floor(p[i + 2]) + origin) * n + Math.floor(p[i]) + origin, y = p[i + 1] + 0.2;
      let occluded = 0;
      for (const d of offsets) {
        const slope = Math.max(0, heights[k + d] - y, (heights[k + 3 * d] - y) / 3, (heights[k + 7 * d] - y) / 7);
        occluded += slope / (1 + slope);
      }
      this.colors[4 * (i / 3) + 3] = 1 - occluded * 0.085;
    }
  }

  async write(name: string, dir: string) {
    this.bakeAO();
    const doc = new Document(), buffer = doc.createBuffer();
    const prim = doc.createPrimitive();
    const attr = (key: string, type: "VEC3" | "VEC4", arr: Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>) =>
      prim.setAttribute(key, doc.createAccessor().setType(type).setArray(arr).setNormalized(arr instanceof Uint8Array).setBuffer(buffer));
    attr("POSITION", "VEC3", Float32Array.from(this.positions));
    attr("NORMAL", "VEC3", Float32Array.from(this.normals));
    attr("COLOR_0", "VEC4", Float32Array.from(this.colors));
    attr("_WOODBLOCK", "VEC4", Uint8Array.from(this.tags));
    doc.createScene(name).addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
    const glb = await new NodeIO().writeBinary(doc);
    const path = join(dir, name + ".glb");
    await Promise.all([writeFile(path, glb), writeFile(path + ".gz", gzipSync(glb, { level: 9 }))]);
  }
}

function crag(m: Cell, island: IslandV3) {
  const [x, z] = island.center, { outer, holes } = island.land[0];
  const civic = island.chain === "Ethereum", garden = island.id === "stroll-garden";
  const h = civic ? 2.4 : garden ? 3 : island.maxElevation;
  const inset = (scale: number, noise = 0) => outer.map(([u, t], i): Vec2 => {
    const f = scale + noise * Math.cos(3.6 * i + m.object);
    return [x + (u - x) * f, z + (t - z) * f];
  });
  const ring = (p: Vec2[], y: number) => p.map(a => v(a, y));
  const coast = ring(outer, 0), beach = ring(inset(0.96), 0.65);
  m.band(ring(outer, -6), coast, basalt);
  m.band(coast, beach, "#d8bd8b");
  const cliff = inset(0.84, 0.07).map((p, i) => v(p, 0.75 + h * (0.31 + 0.11 * Math.sin(i * 1.8))));
  const crest = inset(0.72, 0.04);
  m.band(beach, cliff, basalt);
  m.band(cliff, ring(crest, h * 0.82), [...basalt].reverse());
  m.band(ring(crest, h * 0.82), ring(inset(0.65), h * 0.86), ink.pineMid);
  m.band(ring(inset(0.65), h * 0.86), ring(inset(0.64), h - 0.12), shade);
  const crown = inset(0.61);
  m.band(ring(inset(0.64), h - 0.12), ring(crown, h), stone);
  m.cap({ outer: crown, holes }, h, "#829261");
  for (const hole of holes) {
    const bank = hole.slice().reverse();
    m.band(ring(bank, -5), ring(bank, h), shade);
  }
  if (civic) {
    const tiers: Array<[Vec2[], number]> = [
      [[[87, -111], [144, -123], [168, -97], [175, 6], [119, 25], [90, 8], [84, -54]], 12],
      [[[94, -73], [119, -99], [154, -99], [164, -34], [150, -8], [104, -15], [92, -29]], 23],
      [[[117, -70], [153, -73], [159, -48], [147, -38], [118, -40]], 36],
    ];
    let base = 1;
    for (const [outer, level] of tiers) {
      const p = { outer, holes: [] };
      m.plinth(p, base, level - 1.3, shade);
      m.plinth(p, level - 1.3, level, stone);
      base = level;
    }
    // Split stair flights descend on either side of the Mint.
    for (const x of [108, 154]) for (let i = 0; i < 12; i++)
      m.box(x, -16 + i * 1.6, 5, 1.64, 11.9, 23 - i * 0.9, stone);
    for (let i = 0; i < 9; i++)
      m.box(124, -39 + i * 1.2, 5, 1.23, 22.9, 36 - i * 1.44, stone);
    m.box(136, 35, 33, 25, 0.5, 5, stone);
    m.box(248, -148, 24, 17, 0.2, 2.4, stone);
    m.box(76, 42, 12, 12, 0.3, 11, shade);
    m.plinth({ outer: ellipse([97, -11], 6, 4, 12), holes: [] }, 12, 12.08, ink.seaJadeDay);
    m.box(174, -25, 1.5, 1.5, 0, 9, gold);
    m.box(92, -86, 0.7, 0.7, 12, 39, cedar);
  }
  if (garden) {
    m.box(-158, 56, 15, 10, 1, 9, shade);
    m.box(-96, 104, 12, 10, 0.2, 9, shade);
  }
}

function roof(m: Cell, x: number, z: number, w: number, d: number, y: number, height: number) {
  // Raised corner tails, dipped eave centres, hipped ridge.
  const outline = [[-1,-1], [0,-1], [1,-1], [1,0], [1,1], [0,1], [-1,1], [-1,0]];
  const ring = (width: number, depth: number, level: number, kick: number) =>
    outline.map(([u, t]): Vec3 => [x + u * width / 2, level + kick * Math.abs(u * t), z + t * depth / 2]);
  const edge = ring(w, d, y, 0.84);
  m.band(ring(w, d, y - 0.42, 0.84), edge, ink.slateRoofRidge);
  m.band(edge, ring(w * 0.72, d * 0.72, y + 0.86, 0.29), slate);
  m.band(ring(w * 0.72, d * 0.72, y + 0.86, 0.29), ring(w * 0.51, 0.68, y + height, 0), slate);
  m.box(x, z, w * 0.6, 0.8, y + height - 0.15, y + height + 0.38, ink.slateRoofRidge);
  m.cap(rect(x, z, w, d), y - 0.43, cedar, true);
}

function hall(m: Cell, position: Vec3, w: number, d: number, bays: number, open = false) {
  const [x, y, z] = position, eave = y + (open ? 5 : 5 + bays * 0.69);
  m.box(x, z, w, d, y - 0.65, y + 0.85, stone);
  if (!open) m.box(x, z, w * 0.79, d * 0.71, y + 0.85, eave, ink.plasterWarm);
  for (const side of [-1, 1]) for (let i = 0; i <= bays; i++) {
    const u = x + (w - 2) * (i / bays - 0.5), t = z + side * (d / 2 - 0.8);
    m.box(u, t, 0.76, 0.76, open ? -2 : y + 0.85, eave, open ? cedar : stone);
    m.box(u, t, 1.1, 1.1, eave - 1, eave - 0.6, ochre);
    if (i < bays && !open) m.box(u + (w - 2) / bays / 2, z + side * d * 0.36, 1.25, 0.32, y + 2, eave - 2, slate);
  }
  roof(m, x, z, w + 2.4, d + 2.4, eave, 1.6 + bays * 0.45);
}

function lighthouse(m: Cell) {
  const x = -118, z = -72;
  m.box(-140, -59, 11, 9, 10, 26, shade);
  m.box(x, z, 30, 30, 25.6, 29, stone);
  m.band(rect(x, z, 22, 22).outer.map(p => v(p, 29)), rect(x, z, 16, 16).outer.map(p => v(p, 66)), stone);
  for (let i = 0; i < 5; i++) for (const s of [-1, 1]) {
    m.box(x + s * 3, z + 10.7 - 0.52 * i, 1.3, 0.64, 33 + 6.5 * i, 36 + 6.5 * i, slate);
  }
  m.box(x, z, 20, 20, 65, 67, slate);
  const stage = (r: number, a: number, b: number, color: string) =>
    m.plinth({ outer: ellipse([x, z], r, r, 8, Math.PI / 8), holes: [] }, a, b, color);
  stage(8, 67, 89, stone);
  stage(9, 88, 90, slate);
  stage(5, 90, 93, stone);
  stage(4.5, 93, 101, gold);
  for (const [u, t] of ellipse([x, z], 4.65, 4.65, 8)) m.box(u, t, 0.55, 0.55, 93, 101, cedar);
  stage(6, 101, 102, slate);
  m.band(ellipse([x, z], 6, 6, 8).map(p => v(p, 102)), ellipse([x, z], 1, 1, 8).map(p => v(p, 106)), ink.slateRoofRidge);
  stage(0.7, 106, 110, gold);
}

function crossing(m: Cell, b: BridgeV3) {
  const { length, point } = axis(b), span = b.spans[0], half = b.width / 2;
  const stations: Vec2[] = span ? [[0, 6], [22, 12], ...span.underside, [length - 22, 14], [length, 8]]
    : Array.from({ length: 13 }, (_, i) => [length * i / 12, 2.4 + 2 * (1 - ((i - 6) / 6) ** 2)]);
  const deck = ([s, y]: Vec2) => span ? (s === 0 ? 9 : s === length ? 11 : y + 4) : y + 0.6;
  for (const [i, pier] of b.piers.entries()) {
    const top = span ? [8, 21, 21, 10][i] : 3;
    let course = -5;
    for (let k = 2; k < top; k += 5) {
      m.plinth(pier, course, k, shade);
      m.plinth(pier, k, k + 0.65, stone);
      course = k + 0.65;
    }
    m.plinth(pier, course, top, shade);
  }
  // Closed, sloping cross sections. Even the outer ribs stay above the
  // certified underside polyline. The void underneath has no triangles.
  function beam(a: Vec2, c: Vec2, offset: number, width: number, bottom: Vec2, top: Vec2, color: string) {
    const cut = (s: number, lo: number, hi: number) => {
      const left = point(s, offset - width / 2), right = point(s, offset + width / 2);
      return [v(left, lo), v(right, lo), v(right, hi), v(left, hi)];
    };
    const p = cut(a[0], bottom[0], top[0]), q = cut(c[0], bottom[1], top[1]);
    m.band(p, q, color);
    if (a[0] === 0) m.quad(p[0], p[1], p[2], p[3], color);
    if (c[0] === length) m.quad(q[3], q[2], q[1], q[0], color);
  }
  for (let i = 1; i < stations.length; i++) {
    const a = stations[i - 1], c = stations[i], y0 = deck(a), y1 = deck(c);
    beam(a, c, 0, b.width, [a[1], c[1]], [y0, y1], span ? stone : cedar);
    for (const side of [-1, 1]) {
      const edge = half * side;
      if (span) beam(a, c, edge, 0.9, [a[1], c[1]], [a[1] + 1.4, c[1] + 1.4], i % 2 ? shade : ink.plasterWarm);
      beam(a, c, edge, 0.48, [y0, y1], [y0 + 0.6, y1 + 0.6], span ? shade : cedar);
      beam(a, c, edge, 0.37, [y0 + 1.24, y1 + 1.24], [y0 + 1.56, y1 + 1.56], ochre);
      const [x, z] = point(a[0], edge);
      m.box(x, z, 0.54, 0.54, y0, y0 + 1.82, ochre);
      if (span && i % 4 === 1) {
        const [u, t] = point(a[0], edge + side * 0.72);
        m.box(u, t, 0.95, 0.95, y0 - 0.38, y0, cedar);
        m.box(u, t, 0.62, 0.62, y0 - 1.25, y0 - 0.38, gold);
      }
    }
  }
}

function grove(m: Cell, x: number, z: number, y: number, count: number) {
  m.thin = true;
  for (let i = 0; i < count; i++) {
    const u = x + 3.1 * i, t = z + 2 * Math.cos(3.2 * i), h = 4.1 + 1.8 * Math.sin(i * 1.4);
    const blossom = i % 4 === 2;
    m.band(rect(u, t, 0.74, 0.74).outer.map(p => v(p, y - 1)),
      rect(u + 1, t, 0.34, 0.34).outer.map(p => v(p, y + h)), cedar);
    for (const side of [-1, 0, 1]) {
      const center: Vec2 = [u + 1 + side * 1.74, t + side * 0.61], level = y + h - Math.abs(side) * 1.3 + side * 0.41;
      const crown = (r: number, offset: number) => ellipse(center, r, r * 0.74, 7, i).map(p => v(p, level + offset));
      m.band(crown(0.32, -0.47), crown(2.25, 0), blossom ? ink.almondBlossomShade : ink.pineDark);
      m.band(crown(2.25, 0), crown(0.65, 1.07), blossom ? ink.almondBlossomLit : [ink.pineMid, ink.pineLit, ink.pineMid]);
      m.cap({ outer: ellipse(center, 0.65, 0.65 * 0.74, 7, i), holes: [] }, level + 1.07, blossom ? ink.almondBlossomLit : ink.pineLit);
    }
  }
  m.thin = false;
}

export async function generateMeshes(w: World, dir: string) {
  const meshes = cells.map(() => new Cell());
  let object = 0;
  const select = (i: number) => {
    const m = meshes[i];
    m.object = ++object;
    return m;
  };
  for (const island of w.islands) {
    const index = cells.indexOf(island.cellIds[0]);
    crag(select(index), island);
    const [x, z] = island.center;
    if (index === 2) {
      grove(select(index), x - 11, z - 12, island.maxElevation, 6);
      grove(select(index), x - 7, z + 12, island.maxElevation, 3);
    }
  }
  lighthouse(select(0));
  grove(select(0), -182, 98, 3, 9);
  grove(select(0), -144, 59, 3, 5);
  grove(select(1), 119, -79, 23, 5);
  grove(select(1), 114, 1, 12, 9);
  hall(select(0), [-187, 3, 70], 11, 9, 3, true);
  for (const [i, plot] of w.civic.entries()) {
    const office = w.piers.findIndex(p => plot.id === "harbour-office-" + p.id.slice(5));
    const cell = plot.id === "keeperslog" ? 0 : office > 0 ? 2 : 1;
    hall(select(cell), plot.position, ...plot.footprint, plot.id === "customs" ? 7 : 3 + (i % 4));
    // Vary each island skyline with a paired belvedere, drum or watch mast.
    if (office > 0) {
      const m = select(cell);
      const [x, y, z] = plot.position, u = x + (office % 2 ? 13 : -13);
      const h = y + 10 + office * 0.8;
      if (office % 3 === 0) {
        for (const side of [-1, 1]) {
          m.box(x + 13 * side, z, 4, 5, y - 1, h, stone);
          roof(m, x + 13 * side, z, 6, 6, h, 2.1);
        }
      } else if (office % 3 === 1) {
        const drum = { outer: ellipse([u, z], 3.4, 3.4, 8), holes: [] };
        m.plinth(drum, y - 1, h, stone);
        m.plinth(drum, h, h + 1, slate);
        m.box(u, z, 0.6, 0.6, h + 1, h + 4, gold);
      } else {
        m.box(u, z, 0.65, 0.65, y - 1, h + 6, cedar);
        m.box(u, z, 7, 0.41, h + 2, h + 2.5, ochre);
      }
    }
  }
  for (const [i, p] of w.piers.entries()) {
    const idx = i ? 2 : 1;
    for (const s of p.segments) {
      const m = select(idx), quay = s.kind === "quay";
      const polygon = strip(s.a, s.b, s.width);
      m.plinth(polygon, -3, quay ? 2.2 : 1, quay ? shade : cedar);
      m.plinth(polygon, quay ? 2.2 : 1, quay ? 2.4 : 1.2, quay ? stone : ink.autumnOchreDark);
      if (quay) hall(select(idx), [(s.a[0] + s.b[0]) / 2, 2.9, s.a[1] - 2], 10, 6, 3, true);
      else m.box(s.b[0], s.b[1], 0.44, 0.44, 1.2, 3.6, cedar);
    }
  }
  for (const b of w.bridges) crossing(select(0), b);
  for (const l of w.lights.filter(l => l.kind === "lamp")) {
    const m = select(0), [x, y, z] = l.position;
    m.box(x, z, 0.6, 0.6, 2.65, y, shade);
    m.box(x, z, 0.86, 0.86, y, y + 0.69, gold);
    m.box(x, z, 1.4, 1.4, y + 0.69, y + 0.95, slate);
  }
  const triangles = Float32Array.from(meshes.flatMap(m => m.positions));
  const bvh = buildOcclusionBVH(triangles);
  await writeFile(join(dir, "occlusion.bvh"), serializeOcclusionBVH(bvh));
  for (const [i, m] of meshes.entries()) await m.write(cells[i], dir);
  return bvh.triangleCount;
}
