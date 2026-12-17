import { readFileSync } from "node:fs";
import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import type { Vec2, Vec3 } from "../../../src/harbour/layout/types";
import { isAlarmScarlet } from "../../../src/harbour/world/woodblock-palette";
import {
  AO_MIN, BOTANY_HEIGHT, BOTANY_PIGMENTS, buildHeroNiwaki, buildTree, GROVE_KEEP, HERO_TRIANGLES, PASSAGE_FRAMING_HERO_PINES,
  sculptedCloud, selectFukinseiGrove, TREE_TRIANGLES, type BotanyCanopy, type BotanyMesher, type BotanyTree, type GroveCandidate,
} from "./botany";
import { axis, GARDEN_LAMPS, heptaDeck, PHAROS, PHAROS_LANTERN, PHAROS_TOP, type World } from "./world";

interface Tri { p: Vec3[]; c: string[]; n: Vec3[] | undefined; s: number[] | undefined }

/** Records triangles the way `Mesher.tri` keeps them (degenerate ones dropped). */
class Recorder implements BotanyMesher {
  kind = "terrain";
  tris: Tri[] = [];
  as(kind: "terrain" | "arch" | "foliage" | "emissive") { this.kind = kind; return this; }
  tri(a: Vec3, b: Vec3, c: Vec3, color: string | string[], normals?: Vec3[], shades?: number[]) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    if (Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) < 2e-5) return;
    expect(this.kind).toBe("foliage");
    this.tris.push({ p: [a, b, c], c: typeof color === "string" ? [color, color, color] : color, n: normals, s: shades });
  }
  get verts() { return this.tris.flatMap(t => t.p); }
}

const KINDS: BotanyTree["kind"][] = ["niwaki", "almond", "cypress", "autumn", "olive", "palm"];
const specimens = (kind: BotanyTree["kind"]) => {
  const [h0, h1] = BOTANY_HEIGHT[kind];
  return [0, 0.5, 1].flatMap(f => [3, 41, 977].map(seed => ({ kind, x: 10, y: 4, z: -20, h: h0 + (h1 - h0) * f, seed })));
};

function checkTris(r: Recorder) {
  let bad: string | null = null;
  for (const t of r.tris) {
    if (t.c.length !== 3) { bad = `expected 3 colours, got ${t.c.length}`; break; }
    for (const c of t.c) if (isAlarmScarlet(c)) { bad = `alarm scarlet ${c}`; break; }
    if (bad) break;
    for (const p of t.p) for (const v of p) if (!Number.isFinite(v)) { bad = `non-finite vertex ${v}`; break; }
    if (bad) break;
    if (!t.n) { bad = "missing authored normals"; break; }
    for (const n of t.n) if (!(Math.abs(Math.hypot(...n) - 1) < 1e-6)) { bad = `unnormalised normal ${n}`; break; }
    if (bad) break;
    if (!t.s) { bad = "missing authored AO"; break; }
    for (const s of t.s) if (!(s >= 0.4 && s <= 1)) { bad = `AO out of [0.4, 1]: ${s}`; break; }
    if (bad) break;
  }
  expect(bad).toBeNull();
}

describe("sculpted botany kit", () => {
  it("keeps every pigment outside the One Scarlet alarm band", () => {
    for (const ramp of Object.values(BOTANY_PIGMENTS)) for (const c of ramp) expect(isAlarmScarlet(c), c).toBe(false);
    expect(AO_MIN).toBeGreaterThanOrEqual(0.4);
  });

  it.each(KINDS)("builds a finite, normalised, AO-shaded %s within the triangle budget", kind => {
    for (const t of specimens(kind)) {
      const r = new Recorder(), canopy: BotanyCanopy = [];
      buildTree(r, t, canopy);
      checkTris(r);
      expect(r.tris.length, `${kind} h ${t.h} seed ${t.seed}`).toBeGreaterThanOrEqual(TREE_TRIANGLES[0]);
      expect(r.tris.length, `${kind} h ${t.h} seed ${t.seed}`).toBeLessThanOrEqual(TREE_TRIANGLES[1]);
      expect(canopy.length).toBeGreaterThan(0);
      for (const [x, z, rad] of canopy) expect(Number.isFinite(x) && Number.isFinite(z) && rad > 0).toBe(true);
      // the tree stands on its seat: nothing far below the ground, the crown near its authored height
      const ys = r.verts.map(p => p[1]);
      expect(Math.min(...ys)).toBeGreaterThan(t.y - 0.5);
      expect(Math.max(...ys)).toBeGreaterThan(t.y + t.h * 0.8);
      expect(Math.max(...ys)).toBeLessThan(t.y + t.h * 1.35 + 1.5);
    }
  });

  it("sculpts multi-lobe, non-planar cloud clusters (> 0.8 m deep on pine boughs)", () => {
    for (const seed of [1, 2, 3, 99]) {
      const r = new Recorder();
      const out = sculptedCloud(r, [0, 10, 0], 3, 2.4, 1.5, 0.3, BOTANY_PIGMENTS.niwaki, seed, { lobes: [4, 4] });
      expect(out.tris).toBe(16);
      expect(out.yMax - out.yMin).toBeGreaterThan(0.8);
      checkTris(r);
      // lobes overlap but are offset: the cluster's plan footprint is larger than its main lobe's alone
      const solo = new Recorder();
      sculptedCloud(solo, [0, 10, 0], 3, 2.4, 1.5, 0.3, BOTANY_PIGMENTS.niwaki, seed, { lobes: [4] });
      const area = (vs: Vec3[]) => {
        const xs = vs.map(p => p[0]), zs = vs.map(p => p[2]);
        return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs));
      };
      expect(area(r.verts)).toBeGreaterThan(1.2 * area(solo.verts));
    }
    // every pine bough cluster is a volume, not a plate
    for (const t of specimens("niwaki")) {
      const r = new Recorder();
      buildTree(r, t, []);
      const foliage = r.tris.filter(tr => tr.c.some(c => (BOTANY_PIGMENTS.niwaki as readonly string[]).includes(c)));
      const ys = foliage.flatMap(tr => tr.p.map(p => p[1]));
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.8);
    }
  });

  it("opens sky holes between a pine's crown and its boughs", () => {
    for (const t of specimens("niwaki")) {
      const r = new Recorder();
      buildTree(r, t, []);
      // elevation raster (looking along Z) over the canopy's bounding box: the silhouette is broken, never a solid saucer
      const fol = r.tris.filter(tr => tr.c.some(c => (BOTANY_PIGMENTS.niwaki as readonly string[]).includes(c)));
      const xs = fol.flatMap(tr => tr.p.map(p => p[0])), ys = fol.flatMap(tr => tr.p.map(p => p[1]));
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      let hit = 0, all = 0;
      for (let x = x0 + 0.25; x < x1; x += 0.5) for (let y = y0 + 0.25; y < y1; y += 0.5) {
        all++;
        if (fol.some(({ p: [a, b, c] }) => {
          const d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
          if (Math.abs(d) < 1e-9) return false;
          const s = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / d, q = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / d;
          return s >= 0 && q >= 0 && s + q <= 1;
        })) hit++;
      }
      expect(hit / all, `niwaki h ${t.h} seed ${t.seed}`).toBeLessThan(0.85);
    }
  });

  it("builds hero niwaki within the hero budget, leaning out along their bearing", () => {
    for (const hero of [...PASSAGE_FRAMING_HERO_PINES, { x: 0, y: 8, z: 0, h: 7.5, dir: 2, scale: 1.4, seed: 5 },
      { x: 0, y: 8, z: 0, h: 11.5, dir: -1, scale: 1.85, seed: 6 }]) {
      const r = new Recorder(), canopy: BotanyCanopy = [];
      buildHeroNiwaki(r, hero, canopy);
      checkTris(r);
      expect(r.tris.length).toBeGreaterThanOrEqual(HERO_TRIANGLES[0]);
      expect(r.tris.length).toBeLessThanOrEqual(HERO_TRIANGLES[1]);
      expect(canopy.length).toBeGreaterThanOrEqual(5);
      const vs = r.verts, cx = vs.reduce((s, p) => s + p[0], 0) / vs.length, cz = vs.reduce((s, p) => s + p[2], 0) / vs.length;
      expect((cx - hero.x) * Math.cos(hero.dir) + (cz - hero.z) * Math.sin(hero.dir)).toBeGreaterThan(1);
    }
  });

  it("clusters the lattice into asymmetric fukinsei groves with ma clearings", () => {
    const S = 11.5, cand: Array<GroveCandidate & { i: number; j: number }> = [];
    for (let j = 0; j < 14; j++) for (let i = 0; i < 20; i++) {
      const x = i * S + (j % 2) * S / 2, z = j * S * 0.866;
      cand.push({ x, z, i, j, rim: Math.max(0, 1 - Math.min(x, 225 - x, z, 130 - z) / 30) });
    }
    const kept = selectFukinseiGrove(cand, { seed: 11 });
    expect(selectFukinseiGrove(cand, { seed: 11 })).toEqual(kept);
    const share = kept.length / cand.length;
    expect(share).toBeGreaterThanOrEqual(GROVE_KEEP[0]);
    expect(share).toBeLessThanOrEqual(GROVE_KEEP[1]);
    expect(selectFukinseiGrove(cand, { keep: 0.95 }).length / cand.length).toBeLessThanOrEqual(GROVE_KEEP[1] + 0.005);
    const on = new Set(kept);
    const neighbours = (p: GroveCandidate) => cand.filter(q => q !== p && Math.hypot(q.x - p.x, q.z - p.z) < S * 1.2);
    // sunlit clearings (a dropped site whose whole ring is dropped) and grove interiors (a kept site wholly ringed by kept)
    const clearings = cand.filter(p => !on.has(p) && neighbours(p).length === 6 && neighbours(p).every(q => !on.has(q)));
    const groves = cand.filter(p => on.has(p) && neighbours(p).length === 6 && neighbours(p).every(q => on.has(q)));
    expect(clearings.length).toBeGreaterThanOrEqual(3);
    expect(groves.length).toBeGreaterThanOrEqual(10);
    // groves hug the rims
    const mean = (ps: GroveCandidate[]) => ps.reduce((s, p) => s + (p.rim ?? 0), 0) / ps.length;
    expect(mean(kept)).toBeGreaterThan(mean(cand.filter(p => !on.has(p))));
    // asymmetric: the four quadrants are planted unequally
    const quads = [0, 1, 2, 3].map(k => kept.filter(p => (p.x > 112 ? 1 : 0) + (p.z > 56 ? 2 : 0) === k).length);
    expect(Math.max(...quads) / Math.max(1, Math.min(...quads))).toBeGreaterThan(1.2);
    expect(selectFukinseiGrove([], {})).toEqual([]);
  });
});

describe("Passage framing hero pines", () => {
  const w: World = JSON.parse(readFileSync(new URL("../../../src/harbour/data/layout.json", import.meta.url), "utf8"));
  const built = PASSAGE_FRAMING_HERO_PINES.map(hero => {
    const r = new Recorder();
    buildHeroNiwaki(r, hero, []);
    return { hero, r };
  });
  const presetEye = (p: { target: Vec3; distance: number; pitchDeg: number; yawDeg: number }): Vec3 => {
    const yaw = p.yawDeg * Math.PI / 180, pitch = p.pitchDeg * Math.PI / 180;
    return [p.target[0] + Math.sin(yaw) * Math.cos(pitch) * p.distance, p.target[1] + Math.sin(pitch) * p.distance,
      p.target[2] + Math.cos(yaw) * Math.cos(pitch) * p.distance];
  };
  /** Segment a->b against a triangle (Moller-Trumbore). */
  const crosses = (a: Vec3, b: Vec3, [p, q, s]: Vec3[]) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e1 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], e2 = [s[0] - p[0], s[1] - p[1], s[2] - p[2]];
    const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-12) return false;
    const o = [a[0] - p[0], a[1] - p[1], a[2] - p[2]], u = (o[0] * h[0] + o[1] * h[1] + o[2] * h[2]) / det;
    if (u < 0 || u > 1) return false;
    const qv = [o[1] * e1[2] - o[2] * e1[1], o[2] * e1[0] - o[0] * e1[2], o[0] * e1[1] - o[1] * e1[0]];
    const v = (d[0] * qv[0] + d[1] * qv[1] + d[2] * qv[2]) / det;
    if (v < 0 || u + v > 1) return false;
    const t = (e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]) / det;
    return t >= 0 && t <= 1;
  };
  /** Distance from point c to segment a-b. */
  const segDist = (a: Vec3, b: Vec3, c: Vec3) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
    const t = Math.max(0, Math.min(1, ((c[0] - a[0]) * d[0] + (c[1] - a[1]) * d[1] + (c[2] - a[2]) * d[2]) / l2));
    return Math.hypot(a[0] + d[0] * t - c[0], a[1] + d[1] * t - c[1], a[2] + d[2] * t - c[2]);
  };
  const inside = (poly: Vec2[], [x, z]: Vec2) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i], [xj, zj] = poly[j];
      if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
    }
    return c;
  };
  const coastGap = (poly: Vec2[], [x, z]: Vec2) => {
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      best = Math.min(best, segDist([a[0], 0, a[1]], [b[0], 0, b[1]], [x, 0, z]));
    }
    return best;
  };

  it("authors 2-3 framing pines on the Stroll Garden and Acropolis spur, seated on solid land", () => {
    expect(PASSAGE_FRAMING_HERO_PINES.length).toBeGreaterThanOrEqual(2);
    expect(PASSAGE_FRAMING_HERO_PINES.length).toBeLessThanOrEqual(3);
    const homes = new Set<string>();
    for (const hero of PASSAGE_FRAMING_HERO_PINES) {
      expect(hero.framing).toBe(true);
      expect(hero.scale).toBeGreaterThanOrEqual(1.4);
      expect(hero.scale).toBeLessThanOrEqual(1.85);
      const island = w.islands.find(i => i.land.some(l => inside(l.outer, [hero.x, hero.z]) && !l.holes.some(h => inside(h, [hero.x, hero.z]))));
      expect(island, `${hero.x},${hero.z}`).toBeDefined();
      homes.add(island!.id);
      expect(coastGap(island!.land[0].outer, [hero.x, hero.z])).toBeGreaterThan(4);
      for (const [x, , z] of GARDEN_LAMPS) expect(Math.hypot(hero.x - x, hero.z - z)).toBeGreaterThan(5);
      // clear of the Koi Lagoon (mesh-gen's lagoon keep-out ellipse) and of every civic plot
      expect(Math.hypot(hero.x + 160, (hero.z - 80) * 1.5)).toBeGreaterThan(23.5);
      for (const p of w.civic) {
        const [px, , pz] = p.position, c = Math.cos(p.rotationY), s = Math.sin(p.rotationY), dx = hero.x - px, dz = hero.z - pz;
        const u = Math.abs(dx * c - dz * s) - p.footprint[0] / 2 - 3, t = Math.abs(dx * s + dz * c) - p.footprint[1] / 2 - 3;
        expect(Math.max(u, t), p.id).toBeGreaterThan(0);
      }
    }
    expect([...homes].sort()).toEqual(["civic-acropolis", "stroll-garden"]);
  });

  it("keeps the Pharos lantern and the Shoals sightlines clear", () => {
    const passage = presetEye(w.camera.presets.passage), waterline = presetEye(w.camera.presets.waterline!);
    const targets: Array<[Vec3, Vec3]> = [];
    for (const eye of [passage, waterline]) for (let y = PHAROS[1] + 8; y <= PHAROS_TOP; y += 4) targets.push([eye, [PHAROS[0], y, PHAROS[2]]]);
    for (const eye of [passage, waterline]) targets.push([eye, [PHAROS[0], PHAROS_LANTERN, PHAROS[2]]], [eye, [PHAROS[0], PHAROS_TOP, PHAROS[2]]]);
    // the Shoals cone: every slot (and 6 m above it, for masts) from the Passage eye
    for (const s of w.zones.shoals!.slots) targets.push([passage, s as Vec3], [passage, [s[0], s[1] + 6, s[2]]]);
    for (const { hero, r } of built) for (const [a, b] of targets) {
      expect(r.tris.some(t => crosses(a, b, t.p)), `pine ${hero.seed} blocks ${b.map(v => v.toFixed(0))}`).toBe(false);
      // and a generous margin: no foliage vertex within 6 m of any sightline
      expect(Math.min(...r.verts.map(p => segDist(a, b, p)))).toBeGreaterThan(6);
    }
  });

  it("keeps the Heptastadion deck, piers and arch clearance and the Red Passage channel open", () => {
    const grand = w.bridges[0], { length, point } = axis(grand), [ax, az] = grand.a, [bx, bz] = grand.b;
    const ux = (bx - ax) / length, uz = (bz - az) / length;
    for (const { hero, r } of built) for (const [x, y, z] of r.verts) {
      const s = (x - ax) * ux + (z - az) * uz, n = Math.abs(-(x - ax) * uz + (z - az) * ux);
      // the deck, its parapets and hanging lanterns (and both abutment piers) keep 4 m of open air round them
      if (s > -10 && s < length + 10) expect(n, `pine ${hero.seed} at s ${s.toFixed(1)}`).toBeGreaterThan(grand.width / 2 + 4 + 2);
      // under the navigable arch: never inside the channel
      if (s > length / 2 - 45 && s < length / 2 + 45) expect(n).toBeGreaterThan(30);
      expect(y).toBeLessThan(heptaDeck(Math.max(0, Math.min(length, s)), length) + 40);
      // the Red Passage channel (sea zone x -50..60) stays clear of every bough
      if (z > -138 && z < 135) expect(x < -50 - 4 || x > 60 + 4, `pine ${hero.seed} over the Passage at ${x.toFixed(1)}`).toBe(true);
    }
    for (const pier of grand.piers) for (const { r } of built) for (const [x, , z] of r.verts) expect(inside(pier.outer, [x, z])).toBe(false);
    expect(point(0)).toEqual(grand.a);
  });

  it("frames the Passage: the garden pine at the bottom-left, the Acropolis pine right of centre", () => {
    const p = w.camera.presets.passage, cam = new PerspectiveCamera(p.fovDeg, 16 / 10, 1, 20000);
    cam.position.set(...presetEye(p));
    cam.lookAt(new Vector3(...p.target));
    cam.updateMatrixWorld(true);
    const ndc = built.map(({ hero, r }) => {
      const vs = r.verts.map(q => new Vector3(...q).project(cam));
      return { hero, x0: Math.min(...vs.map(v => v.x)), x1: Math.max(...vs.map(v => v.x)), y0: Math.min(...vs.map(v => v.y)), y1: Math.max(...vs.map(v => v.y)) };
    });
    for (const { hero, x0, x1, y0, y1 } of ndc) {
      // every framing pine shows (at least in part) in the lower half of the frame
      expect(x1, `${hero.seed}`).toBeGreaterThan(-1);
      expect(x0, `${hero.seed}`).toBeLessThan(1);
      expect(y0, `${hero.seed}`).toBeGreaterThan(-1);
      expect(y1, `${hero.seed}`).toBeLessThan(0);
      if (hero.x < 0) expect(x1, `garden pine ${hero.seed}`).toBeLessThan(-0.6);
      else expect(x0, `acropolis pine ${hero.seed}`).toBeGreaterThan(0.3);
    }
    // one garden pine is cut by the frame's left edge, the woodcut's foreground pine
    expect(ndc.some(({ hero, x0, x1 }) => hero.x < 0 && x0 < -1 && x1 > -1)).toBe(true);
  });
});
