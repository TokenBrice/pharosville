import { readFileSync } from "node:fs";
import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { afterAll, describe, expect, it } from "vitest";
import manifest from "../../../public/harbour/kit/manifest.json";
import { bakeGltf, extractYardHinges, extractYards, type ManifestHull, type YardLine } from "./hull-kit";
import { printFill, ROLE_BODY, type EmblemFrame } from "./sail-plan";
import { DEPTH_VERT_PARS, VERT_PARS } from "./shaders/pose";

/** Gate 4 (Review Committee): furled rolls on their yards, the myoparo's stern house, lateen LOD swing and strike. */
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const HULLS = manifest.hulls as unknown as ManifestHull[];
const hullOf = (id: string) => HULLS.find((h) => h.id === id)!;
const parsedCache = new Map<string, Promise<GLTF>>();
const fullCache = new Map<string, Promise<{ h: ManifestHull; gltf: GLTF; full: THREE.BufferGeometry }>>();
const lodCache = new Map<string, Promise<THREE.BufferGeometry>>();
function parse(file: string): Promise<GLTF> {
  let hit = parsedCache.get(file);
  if (!hit) {
    const data = readFileSync(`public/harbour/kit/${file}`);
    hit = loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), "").then((gltf) => {
      gltf.scene.updateMatrixWorld(true);
      return gltf;
    });
    parsedCache.set(file, hit);
  }
  return hit;
}
function bakeFull(id: string) {
  let hit = fullCache.get(id);
  if (!hit) {
    const h = hullOf(id);
    hit = parse(h.file).then((gltf) => ({
      h, gltf, full: bakeGltf(gltf, h.nodes, { loa: h.loa_m, beam: h.beam_m, fill: printFill(h.class) }),
    }));
    fullCache.set(id, hit);
  }
  return hit;
}
function bakeLod(id: string) {
  let hit = lodCache.get(id);
  if (!hit) {
    hit = bakeFull(id).then(async ({ h, full }) => bakeGltf(await parse(h.lod!), h.nodes, {
      lod: true, loa: h.loa_m, cloth: full.userData.cloth as [number, number, number] | null, emblem: full.userData.emblem as EmblemFrame | null,
    }));
    lodCache.set(id, hit);
  }
  return hit;
}
afterAll(async () => {
  for (const p of fullCache.values()) (await p).full.dispose();
  for (const p of lodCache.values()) (await p).dispose();
  fullCache.clear(); lodCache.clear(); parsedCache.clear();
});
const at = (g: THREE.BufferGeometry, i: number) => new THREE.Vector3().fromBufferAttribute(g.attributes.position, i);
const furled = (g: THREE.BufferGeometry, i: number) => at(g, i).add(new THREE.Vector3().fromBufferAttribute(g.attributes.aFurl, i));
/** Distance of p from the yard's axis and its station along it. */
function onYard(y: YardLine, p: THREE.Vector3) {
  const d = p.clone().sub(y.c), s = d.dot(y.a);
  return { s, dist: d.addScaledVector(y.a, -s).length() };
}
function nearestYard(yards: readonly YardLine[], p: THREE.Vector3): YardLine {
  let best = yards[0], bd = Infinity;
  for (const y of yards) { const { s, dist } = onYard(y, p); if (Math.abs(s) <= y.half * 1.1 && dist < bd) { bd = dist; best = y; } }
  return best;
}

describe("furled square rolls sit on their yards (Gate 4 #1)", () => {
  const SQUARE = ["usd_gaulos_medium", "usd_ponto_small", "usd_artemon_large", "usd_corbita_medium", "usd_merchant_large",
    "usd_grain_flagship", "usd_coaster_small", "usd_fisher_skiff", "eur_greek_medium", "gold_trireme_large", "fiat_hippos_medium"];
  it.each(SQUARE)("%s: rolls on the bundle's yard are gathered inside it and its span, every other roll lies flush on its spar", async (id) => {
    const { gltf, full } = await bakeFull(id);
    const yards = extractYards(gltf);
    const { aMeta } = full.attributes;
    // the brailed bundle (cover, node 1): collapsed inside its yard when set, so its set centre names the covered yard
    const set = new THREE.Vector3(), zs: number[] = [];
    let nc = 0;
    for (let i = 0; i < aMeta.count; i++) if (aMeta.getX(i) === 2 && aMeta.getY(i) === 1) { set.add(at(full, i)); zs.push(furled(full, i).z); nc++; }
    expect(nc, id).toBeGreaterThan(0);
    const covered = nearestYard(yards, set.divideScalar(nc));
    const z0 = Math.min(...zs) - 0.02, z1 = Math.max(...zs) + 0.02;
    const stations = new Map<string, { y: YardLine; low: number; s: number }>();
    let course = 0;
    for (let i = 0; i < aMeta.count; i++) {
      if (aMeta.getX(i) !== 1 || aMeta.getY(i) !== 1) continue;
      const p = furled(full, i), y = nearestYard(yards, p), { s, dist } = onYard(y, p);
      if (y === covered) {
        // no bare furled rod past the bundle's ends
        expect(p.z, `${id} roll z`).toBeGreaterThanOrEqual(z0);
        expect(p.z, `${id} roll z`).toBeLessThanOrEqual(z1);
      }
      if (y === covered) {
        // the course (and a siparum rolled down onto its yard): inside the spar, no second bar floating over the yard
        expect(dist, `${id} roll off its yard`).toBeLessThanOrEqual(y.r + 1e-3);
        if (aMeta.getZ(i) === ROLE_BODY) course++;
        continue;
      }
      // any other roll (an artemon's) on top of its spar: never more than its girth off it, its underside in it
      expect(dist, `${id} roll off its yard`).toBeLessThan(y.r + 0.7);
      const k = `${yards.indexOf(y)}:${Math.round(s / 0.5)}`, st = stations.get(k);
      const low = p.y - (y.c.y + y.a.y * s);
      if (!st || low < st.low) stations.set(k, { y, low, s });
    }
    expect(course, id).toBeGreaterThan(0);
    for (const { y, low, s } of stations.values()) {
      const rLoc = y.r * (1 - 0.45 * Math.min(1, Math.abs(s) / y.half));
      expect(low, `${id} air under a roll at ${s.toFixed(2)} m`).toBeLessThanOrEqual(rLoc + 1e-3);
    }
  });
});

describe("usd_myoparo_medium's two-storey stern house (Gate 4 #2)", () => {
  it("stands its tiled upper room on the lower cabin, clear of the main clew", async () => {
    const h = hullOf("usd_myoparo_medium"), gltf = await parse(h.file);
    const deck = gltf.scene.getObjectByName("deck") as THREE.Mesh, sail = gltf.scene.getObjectByName("sail_main") as THREE.Mesh;
    const { position, _paint } = deck.geometry.attributes;
    const roof: number[] = [];
    for (let i = 0; i < position.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(deck.matrixWorld);
      if (Math.abs(_paint.getX(i) - 7) < 0.25 && p.x < -h.loa_m * 0.2) roof.push(p.y);
    }
    expect(roof.length).toBeGreaterThan(0);
    // the lower whitewashed box tops out at 2.34 m: the blue gable is above it, not buried in it
    expect(Math.min(...roof)).toBeGreaterThan(2.35);
    // the clew: the sail's aftmost corner (its loose foot rises aft to it, the peak is forward of it)
    const sp = sail.geometry.attributes.position, clew = new THREE.Vector3(Infinity);
    for (let i = 0; i < sp.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(sp, i).applyMatrix4(sail.matrixWorld);
      if (p.x < clew.x) clew.copy(p);
    }
    expect(clew.y - Math.max(...roof)).toBeGreaterThan(1.3);
  });
});

const LATEENS = ["usd_akatos_boat", "usd_lembos_small", "usd_myoparo_medium"];
/** CPU twin of pose.ts: mirror on port tack (swing > 0), then the boom groups swing about their pivot. */
function pose(g: THREE.BufferGeometry, i: number, swing: number): THREE.Vector3 {
  const { aMeta, aPivot, aAxis } = g.attributes, p = at(g, i), node = aMeta.getY(i);
  if (node > 0.5 && node < 4.5 && swing > 0) p.z = -p.z;
  if (node > 1.5 && node < 4.5) {
    const pv = new THREE.Vector3().fromBufferAttribute(aPivot, i), ax = new THREE.Vector3().fromBufferAttribute(aAxis, i);
    p.sub(pv).applyAxisAngle(ax, node < 3.5 ? swing : 0.6 * swing).add(pv);
  }
  return p;
}
/** A LOD lateen's clew: its quad's aftmost lower corner (tack forward, peak and throat on the yard above). */
function lodClew(g: THREE.BufferGeometry, node: number): number {
  const { aMeta } = g.attributes;
  const cloth = [...Array(aMeta.count).keys()].filter((i) => aMeta.getX(i) === 1 && aMeta.getY(i) === node);
  const ys = cloth.map((i) => at(g, i).y).sort((a, b) => a - b), mid = (ys[0] + ys[ys.length - 1]) / 2;
  let best = -1;
  for (const i of cloth) if (at(g, i).y < mid && (best < 0 || at(g, i).x < at(g, best).x)) best = i;
  return best;
}
/** The full sail's corner at a point (its clew, where the LOD quad has its own). */
function nearest(g: THREE.BufferGeometry, node: number, p: THREE.Vector3): number {
  const { aMeta } = g.attributes;
  let best = -1;
  for (let i = 0; i < aMeta.count; i++) {
    if (aMeta.getX(i) !== 1 || aMeta.getY(i) !== node) continue;
    if (best < 0 || at(g, i).distanceTo(p) < at(g, best).distanceTo(p)) best = i;
  }
  return best;
}

describe("lateen LODs swing and strike like the full rig (Gate 4 #5, #6)", () => {
  it.each(LATEENS)("%s: LOD yard, sail and cover ride the full rig's boom node and pivot; the clew matches on both tacks", async (id) => {
    const [{ full }, lod] = await Promise.all([bakeFull(id), bakeLod(id)]);
    const groups = id === "usd_myoparo_medium" ? [2, 3] : [2];
    for (const node of groups) {
      const lc = lodClew(lod, node);
      expect(lc, `${id} LOD clew ${node}`).toBeGreaterThanOrEqual(0);
      const fc = nearest(full, node, at(lod, lc));
      expect(at(full, fc).distanceTo(at(lod, lc)), `${id} set clew ${node}`).toBeLessThan(0.05);
      expect(new THREE.Vector3().fromBufferAttribute(lod.attributes.aPivot, lc).distanceTo(new THREE.Vector3().fromBufferAttribute(full.attributes.aPivot, fc))).toBeLessThan(1e-4);
      for (const swing of [-0.9, -0.25, 0.25, 0.9]) {
        expect(pose(lod, lc, swing).distanceTo(pose(full, fc, swing)), `${id} clew ${node} at ${swing}`).toBeLessThan(0.3);
      }
    }
    // the LOD yard (rig paint 9), sail and brand cover of each group: nodes 2 / 3, never the rigid node 1
    const { aMeta, aPaint } = lod.attributes;
    const grouped = new Set<number>();
    for (let i = 0; i < aMeta.count; i++) if (aMeta.getY(i) > 1.5) {
      grouped.add(aMeta.getY(i));
      expect(aMeta.getY(i)).toBeLessThan(3.5);
      expect(aPaint.getX(i), `${id} decoded LOD paint`).toBeLessThan(10);
    }
    expect([...grouped].sort()).toEqual(groups);
  });

  it.each(LATEENS)("%s: a struck rig takes the aloft furled cloth and cover with it, full and LOD, and keeps the flag's own rule", async (id) => {
    const [{ full }, lod] = await Promise.all([bakeFull(id), bakeLod(id)]);
    for (const g of [full, lod]) {
      const { aMeta, aPaint } = g.attributes;
      // CPU twin of hbFleetStruck for a struck hull (far / struck bit set)
      const struck = (i: number) => {
        const code = aPaint.getX(i);
        if (code > 7.5 && code < 10.5) return true;
        if (aMeta.getW(i) < -0.5 || aMeta.getW(i) > 0.5) return true;
        const k = aMeta.getX(i), node = aMeta.getY(i);
        return k > 0.5 && k < 1.5 && (node < 1.5 || node > 3.5);
      };
      let cloth = 0, top = -Infinity;
      for (let i = 0; i < aMeta.count; i++) {
        const node = aMeta.getY(i), kind = aMeta.getX(i);
        // every corner of a lateen group (yard, its cloth, its cover / LOD brand strip) is aloft rig
        if (node > 1.5 && node < 3.5) { expect(struck(i), `${id} group corner kept`).toBe(true); if (kind > 0.5) cloth++; }
        if (!struck(i)) top = Math.max(top, furled(g, i).y);
      }
      expect(cloth).toBeGreaterThan(0);
      // nothing left hanging over the hull: what remains stands on deck (posts, house, bulwarks)
      expect(top, `${id} ${g === full ? "full" : "LOD"} struck top`).toBeLessThan(hullOf(id).freeboard_m + 2.6);
    }
    // the flag mesh (masthead burgee, stern pennant) keeps its own pennant marker and rule, never the aloft one
    let flag = 0;
    for (let i = 0; i < full.attributes.aMeta.count; i++) {
      if (full.attributes.aMeta.getW(i) !== 1) continue;
      flag++;
      expect(full.attributes.aMeta.getY(i), `${id} flag node`).toBeLessThan(1.5);
    }
    expect(flag, `${id} flag corners`).toBeGreaterThan(0);
  });

  it("strikes aloft rig in both the colour and the depth pass", () => {
    for (const shader of [VERT_PARS, DEPTH_VERT_PARS]) expect(shader).toContain("if (aMeta.w < -0.5) return true;");
  });
});

describe("yard hinges and the boom-cover roundel (Gate 4 #7, #8)", () => {
  it("finds only true mast hinges on the yards, never a lift's or brace's end", async () => {
    for (const [id, n] of [["usd_gaulos_medium", 1], ["usd_ponto_small", 2], ["usd_artemon_large", 2], ["usd_corbita_medium", 2]] as const) {
      const hinges = extractYardHinges(await parse(hullOf(id).file));
      expect(hinges, id).toHaveLength(n);
      for (const h of hinges) expect(Math.abs(h.z), `${id} hinge off the centre line`).toBeLessThan(0.3);
    }
  });

  it.each(["usd_lembos_small", "usd_akatos_boat", "other_sprit_small"])("%s: the cover's roundel is printed undistorted along a raked yard", async (id) => {
    const { full } = await bakeFull(id);
    const { aMeta, aEmbUV } = full.attributes;
    // least squares: emb = A (x, y) + b over the furled cover (the side plane)
    const N = new THREE.Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0), ru = new THREE.Vector3(), rv = new THREE.Vector3();
    const e = N.elements;
    let n = 0;
    for (let i = 0; i < aMeta.count; i++) {
      if (aMeta.getX(i) !== 2) continue;
      const p = furled(full, i), r = [p.x, p.y, 1];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) e[a * 3 + b] += r[a] * r[b];
      ru.addScaledVector(new THREE.Vector3(...r), aEmbUV.getX(i)); rv.addScaledVector(new THREE.Vector3(...r), aEmbUV.getY(i));
      n++;
    }
    expect(n).toBeGreaterThan(0);
    const inv = N.clone().invert(), cu = ru.applyMatrix3(inv), cv = rv.applyMatrix3(inv);
    // singular values of [[cu.x, cu.y], [cv.x, cv.y]]: equal for a conformal (unsheared) print
    const a = cu.x, b = cu.y, c = cv.x, d = cv.y, s1 = a * a + b * b + c * c + d * d, det = Math.abs(a * d - b * c);
    const ratio = Math.sqrt((s1 + Math.sqrt(s1 * s1 - 4 * det * det)) / (s1 - Math.sqrt(Math.max(0, s1 * s1 - 4 * det * det))));
    expect(ratio, id).toBeLessThan(1.1);
  });
});
