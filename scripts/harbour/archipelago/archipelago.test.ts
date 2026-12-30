import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import sharp, { type OutputInfo } from "sharp";
import { Color, LinearSRGBColorSpace, Matrix4, PerspectiveCamera, Vector3 } from "three";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { coastDistance, type CoastGrid } from "../../../src/harbour/sim/obstacles";
import { deserializeOcclusionBVH, raycastOcclusionBVH, serializeOcclusionBVH, type OcclusionBVH } from "../../../src/harbour/engine/bvh";
import { distanceTransform } from "../../../src/harbour/ocean/sea-sdf";
import { requiredClearance } from "../../../src/harbour/sim/bridges";
import civicKit from "../../../public/harbour/civic/manifest.json";
import {
  ARCH_RIBS, axis, BANNER_CLOTH, bannerMasts, RETIRED_MASTS, capacity, cells, GARDEN_TIERS, heptaDeck, kitFootprint, LANTERN_STATIONS, MAST_HEIGHT,
  box, buildWorld, marinas, PHAROS_BASE, PHAROS_LANTERN, PHAROS_PLATEAU, PHAROS_Y, PORT_STYLE, ports, REEF_STACKS, TERRACE, type World,
} from "./world";
import { ALARM_SCARLET_BAND, hexToHsl, inWarmHueGuard, isAlarmScarlet, WOODBLOCK_TOKENS } from "../../../src/harbour/world/woodblock-palette";
import { fairways, raster, readCoast, SIZE } from "./sdf-gen";
import { SDF_DEPTH_RANGE, SDF_STRUCT_RANGE } from "../../../src/harbour/ocean/sea-sdf";
import {
  ARCADE, bakeAO, BALUSTRADE, BELT, CLEAVE, FLORA_FILE, FORECOURT, Mesher, FORUM, GLB_BUDGET, GLB_HEADROOM, HERO_BEARINGS, HERO_SCALE, ISHIBASHI, KINDS, LANTERN_CAGE, LANTERN_GOLD, LANTERN_ROD,
  NEWEL_EVERY, NIWAKI_BELLY, NIWAKI_DOME, NIWAKI_TRUNK, OBELISK_HEIGHT, ORTYGIA_BENCH, plazaStairPath, POCKET_PINES, POLY_TERRACE, PORT_PALETTE, smoothNormals, STILT_PAVILIONS, SUMMIT_HERO,
  SUMMIT_OUTCROP, VOUSSOIR_STEP, type AOBucket,
} from "./mesh-gen";
import { classify, encodeHBGC, FLOWER_VARIANTS, flowerVariantsOf, GC_ARCHETYPES, GC_CAPS, GROUNDCOVER_FILE, type GcAnchor } from "./groundcover";
import { decodeGroundCover } from "../../../src/harbour/world/hbgc-codec";
import {
  BVH_BUDGET, BVH_HEADROOM, CANOPY_MIN, cellTriangles, checkBVH, checkCivic, checkColor, checkFarPorts, checkFlora, checkForum, visibleBVH, checkLinearColor,
  checkMonuments, checkPortPigments, checkReefStacks, checkWaterline, FAR_OPEN_MIN, floraLeaves, hullProfiles, MONUMENT_CONTRACT, readFlora,
  checkForecourt, checkRuntimeUrls, navigation, near, polygonGap, readCell, REEF_CLEARANCE, reefStacks, WATERLINE_ASPECT, WATERLINE_HEADROOM, witness,
} from "./validate";
import { fitPresetToAspect, heroPoints } from "../../../src/harbour/layout/framing";
import { checkStage, layout, root, targets } from "./stage";
import { compilerClosure, compilerPackages, fingerprintLockfile, isWorldAffected } from "./closure.mjs";
import {
  BOTANY_PIGMENTS, encodeFlora, FLORA_ASPECT, FLORA_MIN_SCALE_Y, floraScales, FLORA_PROTOTYPE_DIMS, FLORA_PROTOTYPES, FLORA_SPECIES, floraInstance, hbvg, type FloraInstance,
} from "./botany";
import { parseVegetationInstances, VEG_PROTOTYPE_NAMES } from "../../../src/harbour/world/hbvg-codec";
import kitManifest from "../../../public/harbour/kit/manifest.json";
import { getBounds, NodeIO, type Document } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { causeFamily } from "../../../src/harbour/ui/cemetery-classify";
import { isHero, KIT_PLAN } from "../../../src/harbour/fleet/wreck-forms";
import {
  BOARD_CLEAR, COVE, COVE_BOULDERS, COVE_GAP, COVE_LEAN, COVE_PINE_POCKETS, COVE_POCKET_Y, COVE_POSTS, COVE_RANKED, COVE_REGISTER, COVE_SLOTS, COVE_SLOTS_MIN, COVE_STACKS, CoveGround, coveAt, coveBoulders,
  coveFrame, coveLean, coveMesh, coveOutline, coveStackRings, dirAt,
  DECREE_RANKS, epitaphPose, familiesFor, HERO_SLOTS, TAIL_RANK, LAMP_CLEAR, pieceY, propFootprint, SHELF_FLOOR, slotFootprint, slotPostMargin, type CoveProp, type CoveSlotSpec,
} from "./cove";
import { checkWreckCove, onShelf, registerPosts, ringGap } from "./validate";

let pub: string, w: World, coast: CoastGrid, result: Awaited<ReturnType<typeof checkStage>>;
let bvhBytes: Buffer, bvh: OcclusionBVH, seen: OcclusionBVH;
const docCache = new Map<string, Promise<Document>>();
const trisCache = new Map<string, Promise<Float32Array>>();
const colourCache = new Map<string, Promise<Array<{ p: Vector3; hex: string }>>>();
let sdfRawCache: Promise<{ data: Buffer; info: OutputInfo }> | undefined;
let coveGroundCache: CoveGround | undefined;

const cellDoc = (cell: string) => {
  let p = docCache.get(cell);
  if (!p) docCache.set(cell, p = readFile(join(pub, cell + ".glb")).then(readCell));
  return p;
};
const cellTris = (cell: string, name: string) => {
  const key = `${cell}:${name}`;
  let p = trisCache.get(key);
  if (!p) trisCache.set(key, p = cellDoc(cell).then(doc => cellTriangles(doc, name)));
  return p;
};
const seaSdfRaw = () => (sdfRawCache ??= sharp(join(root, "assets/harbour/sea-sdf.png")).raw().toBuffer({ resolveWithObject: true }));
const coveGround = () => (coveGroundCache ??= new CoveGround());

/** World positions and sRGB colours of one woodblock kind of a shipped cell (e.g. `archipelago-west_ornament`). */
const cellColours = (cell: string, kind: string) => {
  const key = `${cell}:${kind}`;
  let cached = colourCache.get(key);
  if (!cached) {
    cached = (async () => {
      const doc = await cellDoc(cell), out: Array<{ p: Vector3; hex: string }> = [], c = new Color(), el: number[] = [];
      for (const node of doc.getRoot().listNodes()) {
        const mesh = node.getMesh();
        if (!mesh || node.getName() !== kind) continue;
        const mat = new Matrix4().fromArray(node.getWorldMatrix());
        for (const prim of mesh.listPrimitives()) {
          const pos = prim.getAttribute("POSITION")!, col = prim.getAttribute("COLOR_0")!;
          for (let i = 0; i < pos.getCount(); i++) {
            col.getElement(i, el);
            c.setRGB(el[0], el[1], el[2], LinearSRGBColorSpace);
            const hex = "#" + c.getHexString();
            pos.getElement(i, el);
            out.push({ p: new Vector3(el[0], el[1], el[2]).applyMatrix4(mat), hex });
          }
        }
      }
      return out;
    })();
    colourCache.set(key, cached);
  }
  return cached;
};

beforeAll(async () => {
  pub = join(root, "public/harbour");
  result = await checkStage(root);
  w = JSON.parse(await readFile(join(root, layout), "utf8"));
  coast = await readCoast(join(root, "assets/harbour/sea-sdf.png"), w);
  bvhBytes = await readFile(join(pub, "occlusion.bvh"));
  bvh = deserializeOcclusionBVH(bvhBytes);
  seen = await visibleBVH(pub);
});

describe("Archipelago v3 offline compiler", () => {

  it("fits every simultaneous class quota including Titans, swing disks and all special zones", () => {
    expect(result.core).toBeGreaterThanOrEqual(780);
    expect(result.totals.far).toBeGreaterThanOrEqual(201);
    // the Shoals and the Reserve as swing disks; Wreck Cove's slots are kept apart by their own footprints (below)
    expect(result.all).toBe(result.core + 40);
    expect(w.zones.shoals!.slots).toHaveLength(20);
    expect(w.zones.reserveAnchorage!.slots).toHaveLength(20);
    expect(w.zones.wreckCove!.slots.length).toBeGreaterThanOrEqual(COVE_REGISTER.length);
    expect(result.totals.wreck).toBe(w.zones.wreckCove!.slots.length);
    for (const [id, counts] of Object.entries(capacity)) for (const [cls, n] of Object.entries(counts))
      expect(result.counts[id][cls] ?? 0).toBeGreaterThanOrEqual(n);
    const bad = structuredClone(w);
    bad.piers[0].berths[1].position = bad.piers[0].berths[0].position;
    expect(() => witness(bad, coast)).toThrow(/overlaps/);
    const grounded = structuredClone(w);
    grounded.moorings[0].position = [w.pharos.position[0], 0, w.pharos.position[2]];
    expect(() => witness(grounded, coast)).toThrow(/swing/i);
    const short = structuredClone(w);
    short.zones.farPorts!.rows[0].slots.pop();
    expect(() => witness(short, coast)).toThrow(/short on flagship/);
  });

  it("preserves the PNG south-first convention, the koi hole, the Red Passage and the crag", async () => {
    const { data, info } = await seaSdfRaw();
    expect([info.width, info.height, info.channels]).toEqual([SIZE, SIZE, 4]);
    const red = (x: number, z: number) => data[4 * (Math.floor((768 - z) / 0.75) * SIZE + Math.floor((x + 768) / 0.75))];
    expect(red(-108, -86)).toBeLessThan(128);
    expect(red(260, 310)).toBeGreaterThan(128);
    expect(coastDistance(coast, -108, -86)).toBeLessThan(-20);
    expect(coastDistance(coast, -158, 78)).toBeGreaterThan(8);
    expect(coastDistance(coast, -8, 73.5)).toBeGreaterThan(30);
    expect(coastDistance(coast, 150, -70)).toBeLessThan(0);
    const mask = new Uint8Array(64);
    mask[0] = 1;
    expect(distanceTransform(mask, 8)[8 * 3 + 4]).toBe(5);
  });

  it("P1-15: bakes warped bathymetry (0 on land), keeps stone quays out of the contact channel and ships an exact WebP", async () => {
    const { data } = await seaSdfRaw();
    const at = (x: number, z: number) => 4 * (Math.floor((768 - z) / 0.75) * SIZE + Math.floor((x + 768) / 0.75));
    // the coast stays exact: no bathymetry on land
    let wet = 0;
    for (let i = 0; i < SIZE * SIZE; i++) if (data[4 * i] < 128 && data[4 * i + 1] !== 0) wet++;
    expect(wet).toBe(0);
    // round Hyperliquid's island the depth at one coast distance is no longer one value (the retired rings)
    const hl = w.islands.find(i => i.id.includes("hyperliquid"))!;
    const [cx, cz] = [(hl.bounds.min[0] + hl.bounds.max[0]) / 2, (hl.bounds.min[2] + hl.bounds.max[2]) / 2];
    const ring: number[] = [];
    for (let z = cz - 170; z <= cz + 170; z += 0.75) for (let x = cx - 170; x <= cx + 170; x += 0.75) {
      const i = at(x, z), coastM = (data[i] / 255 - 0.5) * 128;
      if (Math.abs(coastM - 15) < 0.3) ring.push(data[i + 1] / 255 * SDF_DEPTH_RANGE);
    }
    const mean = ring.reduce((a, b) => a + b, 0) / ring.length;
    expect(Math.sqrt(ring.reduce((a, b) => a + (b - mean) ** 2, 0) / ring.length)).toBeGreaterThan(0.75);
    // B (pierK): timber fingers are in contact; a landing quay (it straddles its finger's root) is not, away from the finger
    const segDist = ([px, pz]: number[], a: number[], b: number[]) => {
      const dx = b[0] - a[0], dz = b[1] - a[1], t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / (dx * dx + dz * dz || 1)));
      return Math.hypot(px - a[0] - dx * t, pz - a[1] - dz * t);
    };
    const contact = w.piers.flatMap(p => p.segments.filter(s => s.kind !== "quay"));
    const quays = w.piers.flatMap(p => p.segments.filter(s => s.kind === "quay"));
    expect(quays.length).toBeGreaterThan(0);
    for (const f of contact.filter(s => s.kind === "finger")) expect(data[at((f.a[0] + f.b[0]) / 2, (f.a[1] + f.b[1]) / 2) + 2]).toBeLessThanOrEqual(2);
    let clear = 0;
    for (const q of quays) for (const t of [0.08, 0.92]) {
      const mid = [q.a[0] + (q.b[0] - q.a[0]) * t, q.a[1] + (q.b[1] - q.a[1]) * t];
      const near = Math.min(...contact.map(s => segDist(mid, s.a, s.b) - s.width / 2),
        ...w.bridges.flatMap(b => b.piers.flatMap(p => p.outer.map(v => Math.hypot(v[0] - mid[0], v[1] - mid[1])))));
      if (near < 4) continue;
      clear++;
      expect(data[at(mid[0], mid[1]) + 2] / 255 * SDF_STRUCT_RANGE).toBeGreaterThan(2);
    }
    expect(clear).toBeGreaterThan(0);
  });

  it("keeps fairway phase independent of lane orientation", () => {
    const reversed = structuredClone(w);
    for (const lane of reversed.lanesV3) lane.path.reverse();
    expect(fairways(reversed).equals(fairways(w))).toBe(true);
  });

  it("routes the USDT Titan under the 40 m crown and keeps bridge-free bypasses without inter-chain bridges", () => {
    const usdt = hullProfiles(w).find(h => h.id === "titan_usdt")!;
    expect(usdt.profile.airDraft).toBeCloseTo(31.137, 3);
    expect(requiredClearance(usdt.profile)).toBeLessThan(40);
    expect(result.airMargin).toBeGreaterThan(0);
    expect(result.tightest).toBe("titan_usdt");
    expect(w.bridges[0].spans[0].clearWidthM).toBeGreaterThanOrEqual(56);
    const bad = structuredClone(w);
    bad.bridges[0].islands = ["island-tron", "island-base"];
    expect(() => navigation(bad, coast, [])).toThrow(/Inter-chain bridge/);
    const low = structuredClone(w);
    low.deckY = 13;
    expect(() => navigation(low, coast, [])).toThrow(/Air draft/);
  });

  it("splits each cell into named single-primitive woodblock nodes with constant raw _OBJECTIDs and AO alpha", async () => {
    let total = 0;
    const seenKinds = new Set<string>();
    for (const cell of cells) {
      total += (await stat(join(pub, cell + ".glb"))).size;
      const doc = await cellDoc(cell), docRoot = doc.getRoot();
      expect(docRoot.listExtensionsUsed().map(e => e.extensionName)).toContain("EXT_meshopt_compression");
      const meshes = docRoot.listMeshes(), nodes = docRoot.listNodes();
      expect(meshes.length).toBeLessThanOrEqual(KINDS.length);
      expect(nodes.length).toBe(meshes.length);
      for (const node of nodes) {
        const mesh = node.getMesh()!, kind = (node.getExtras() as { woodblock: string }).woodblock;
        const spec = KINDS.find(k => k.kind === kind && cell + k.suffix === node.getName())!;
        expect(spec).toBeDefined();
        expect(node.getName()).toBe(cell + spec.suffix);
        expect(mesh.getName()).toBe(cell + spec.suffix);
        expect(mesh.getExtras()).toEqual({ woodblock: kind });
        expect(mesh.listPrimitives()).toHaveLength(1);
        seenKinds.add(kind);
        const prim = mesh.listPrimitives()[0], oid = prim.getAttribute("_OBJECTID")!, rgba = prim.getAttribute("COLOR_0")!;
        expect(oid.getType()).toBe("SCALAR");
        expect(oid.getArray()).toBeInstanceOf(Uint8Array);
        expect(oid.getNormalized()).toBe(false);
        const ids = oid.getArray()!, idx = prim.getIndices()!.getArray()!, el: number[] = [];
        expect(Math.min(...ids)).toBeGreaterThanOrEqual(8);
        expect(Math.max(...ids)).toBeLessThanOrEqual(179);
        // one constant id per authored object: no triangle ever mixes ids
        for (let i = 0; i < idx.length; i += 3)
          if (ids[idx[i]] !== ids[idx[i + 1]] || ids[idx[i]] !== ids[idx[i + 2]]) throw Error("Mixed _OBJECTID in " + mesh.getName());
        for (let i = 0; i < rgba.getCount(); i++) {
          rgba.getElement(i, el);
          if (el[3] < 0.299 || el[3] > 1) throw Error("AO alpha " + el[3]);
        }
        if (kind === "emissive") {
          const gold = new Color(LANTERN_GOLD);
          expect(prim.getMaterial()!.getEmissiveFactor().map(v => +v.toFixed(4))).toEqual([gold.r, gold.g, gold.b].map(v => +v.toFixed(4)));
        }
      }
    }
    expect([...seenKinds].sort()).toEqual(["arch", "emissive", "foliage", "terrain"]);
    // lit window bays ride their own emissive node, named so the renderer reads them as windows, never lanterns
    const east = (await cellDoc("archipelago-east")).getRoot().listNodes().map(n => n.getName());
    expect(east).toContain("archipelago-east_window_emissive");
    expect(east).toContain("archipelago-east_ornament");
    expect(KINDS.filter(k => k.solid).map(k => k.key)).toEqual(["terrain", "arch"]);
    expect(total).toBe(result.glbBytes);
    expect(total).toBeLessThan(GLB_BUDGET);
  });

  it("bakes AO on one global clamped height grid that shades across cells", () => {
    const quad = (x0: number, z0: number, x1: number, z1: number, y: number) =>
      [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z0, x1, y, z1, x0, y, z1];
    // a deck from one cell over open ground of another, and a wall straddling the far grid edge
    const solid = Float32Array.from([...quad(-10, -10, 10, 10, 30), 760, 0, 0, 800, 0, 0, 800, 50, 0]);
    const bucket = (pts: number[][]): AOBucket => ({
      p: pts.flat(), c: pts.flatMap(() => [1, 1, 1, 0]), o: pts.map(() => 8), s: pts.map(() => 1),
    });
    const under = bucket([[0, 0, 0]]), open = bucket([[-200, 0, -200]]), edge = bucket([[790, 0, 1.5], [5000, 0, 5000]]), lamp = bucket([[0, 0, 0]]);
    bakeAO(solid, [{ bucket: under, kind: "terrain" }, { bucket: open, kind: "terrain" }, { bucket: edge, kind: "arch" }, { bucket: lamp, kind: "emissive" }]);
    expect(under.c[3]).toBeLessThan(0.85);
    expect(open.c[3]).toBe(1);
    for (const a of [edge.c[3], edge.c[7]]) {
      expect(Number.isFinite(a)).toBe(true);
      expect(a).toBeGreaterThanOrEqual(0.3);
      expect(a).toBeLessThanOrEqual(1);
    }
    expect(edge.c[3]).toBeLessThan(1);
    expect(lamp.c[3]).toBe(1);
    // the short-range contact pass: a 2.5 m wall darkens the turf at its foot, not the open lawn 6 m off, and a trunk
    // disc shades the ground round it
    const ground = quad(-30, -30, 30, 30, 0), wall = [0, 0, -5, 0, 2.5, -5, 0, 2.5, 5, 0, 0, -5, 0, 2.5, 5, 0, 0, 5];
    const near = Float32Array.from([...ground, ...wall]);
    const foot = bucket([[0.6, 0, 0]]), lawn = bucket([[-6, 0, 0]]), trunk = bucket([[10.9, 0, 10]]), lantern = bucket([[0.6, 0, 1]]);
    bakeAO(Float32Array.from(ground), [{ bucket: foot, kind: "terrain" }, { bucket: lawn, kind: "terrain" }, { bucket: trunk, kind: "terrain" },
      { bucket: lantern, kind: "emissive" }], near, [[10, 10, 0.5, 3]]);
    expect(foot.c[3]).toBeLessThan(0.9);
    expect(lawn.c[3]).toBe(1);
    expect(trunk.c[3]).toBeLessThan(1);
    expect(lantern.c[3]).toBe(1);
  });

  it("round-trips a solid-only BVH and probes the pier, void, 40 m crown and Shoals rays", async () => {
    expect(bvhBytes.equals(serializeOcclusionBVH(bvh))).toBe(true);
    expect(bvhBytes.byteLength).toBeLessThan(BVH_BUDGET);
    expect(BVH_BUDGET).toBe(563_200);
    expect(checkBVH(bvhBytes, w)).toBe(result.triangles);
    expect(result.triangles).toBe(result.kinds.terrain + result.kinds.arch);
    expect(result.kinds.foliage).toBeGreaterThan(0);
    expect(result.kinds.emissive).toBeGreaterThan(0);
    const solid = (await Promise.all(cells.map(async c =>
      (await cellTris(c, c + "_terrain")).length + (await cellTris(c, c + "_arch")).length,
    ))).reduce((a, b) => a + b, 0);
    expect(solid / 9).toBe(result.triangles);
    // the quantised v2 BVH holds the 40 m crown within its sub-millimetre Y step
    expect(raycastOcclusionBVH(bvh, -8, 0, 73.5, 0, 1, 0, 45)?.distance).toBeCloseTo(40, 3);
  });

  it("reserves alarm scarlet in sRGB, encoding linear COLOR_0 first, while accepting Bengara lacquer", () => {
    expect(() => checkColor("#8c4a36")).not.toThrow();
    expect(() => checkColor("#c93328")).toThrow(/scarlet/);
    expect(() => checkColor("#d93226")).toThrow(/scarlet/);
    const lin = (hex: string) => { const c = new Color(hex); return [c.r, c.g, c.b] as const; };
    expect(() => checkLinearColor(...lin("#8c4a36"))).not.toThrow();
    expect(() => checkLinearColor(...lin("#c93328"))).toThrow(/scarlet/);
    // a dark scarlet whose raw linear triple, misread as sRGB, would slip under the chroma floor
    const dark = new Color("#8a1a14");
    expect(() => checkColor("#" + dark.getHexString(LinearSRGBColorSpace))).not.toThrow();
    expect(() => checkLinearColor(dark.r, dark.g, dark.b)).toThrow(/scarlet/);
  });

  it("seats the Pharos flush on its 52 m crown and every civic GLB 1:1 on its own terrace", async () => {
    expect(w.pharos.platformSize).toBe(52);
    expect(PHAROS_PLATEAU).toBe(52);
    expect(w.pharos.position[1]).toBe(PHAROS_Y);
    expect(PHAROS_BASE).toBeLessThanOrEqual(52);
    const kinds = civicKit.kinds as unknown as Record<string, { footprint?: number[] }>;
    const expected: Record<string, [number, number]> = {
      customs: [42, 30], mint: [64, 44], burn: [30, 30], shipyard: [150, 80], registry: [26, 20], chartroom: [18, 14],
      stormstation: [14, 14], harbourmaster: [20, 16], keeperslog: [12, 10],
      ...Object.fromEntries(w.civic.filter(p => p.kind.startsWith("harbour-office:")).map(p => [p.kind, [20, 16]])),
    };
    for (const [kind, size] of Object.entries(expected)) {
      expect(kinds[kind]?.footprint?.slice(0, 2)).toEqual(size);
      expect(kitFootprint[kind]).toEqual(size);
    }
    const tier = (id: string) => w.civic.find(p => p.id === id)!.position[1];
    expect(tier("customs")).toBe(TERRACE.crown);
    for (const id of ["mint", "registry", "harbourmaster"]) expect(tier(id)).toBe(TERRACE.upper);
    for (const id of ["burn", "stormstation", "chartroom"]) expect(tier(id)).toBe(TERRACE.lower);
    for (const id of ["shipyard", "harbour-office-ethereum", "warehouse"]) expect(tier(id)).toBe(TERRACE.quay);
    expect(w.civic.filter(p => p.kind.startsWith("harbour-office:")).length).toBe(8);
    for (const plot of w.civic) expect(plot.footprint).toEqual(kitFootprint[plot.kind] ?? [46, 18]);
    expect(result.civicSamples).toBeGreaterThan(1000);
    const clash = structuredClone(w);
    clash.civic.find(p => p.id === "registry")!.position = [...clash.civic.find(p => p.id === "mint")!.position];
    expect(() => checkCivic(bvh, clash, coast)).toThrow(/clips/);
    const wide = structuredClone(w);
    wide.civic.find(p => p.id === "burn")!.footprint = [36, 30];
    expect(() => checkCivic(bvh, wide, coast)).toThrow(/Footprint/);
  });

  it("frames the whole Pharos under the Heptastadion from the waterline with clear sightlines", () => {
    const frame = result.waterline;
    expect(frame.pharos.x0).toBeGreaterThanOrEqual(-0.82);
    expect(frame.pharos.x1).toBeLessThanOrEqual(0.82);
    expect(frame.pharos.y0).toBeGreaterThanOrEqual(-0.85);
    expect(frame.pharos.y1).toBeLessThanOrEqual(0.88);
    expect(frame.crown[0]).toBeGreaterThan(0.2);
    expect(frame.crown[1]).toBeGreaterThan(1 / 3);
    expect(frame.lowerRight).toBeLessThanOrEqual(0.15);
    // generous open sky between the statue's zenith ray and the soffit rib; the crown frames the top of the frame
    expect(WATERLINE_HEADROOM).toBe(0.12);
    expect(frame.headroom).toBeGreaterThanOrEqual(WATERLINE_HEADROOM);
    expect(frame.pharos.y1).toBeLessThanOrEqual(0.56);
    expect(frame.crown[1]).toBeGreaterThanOrEqual(0.78);
    expect(frame.crown[1]).toBeLessThanOrEqual(0.95);
    expect(frame.eye[1]).toBeGreaterThan(2);
    // the Phase 3 frame let the finial graze the soffit rib (~4% of the frame)
    const grazing = structuredClone(w);
    grazing.camera.presets.waterline = { target: [-47.2, 42.5, 0.3], distance: 136, pitchDeg: -15.3, yawDeg: 19.8, fovDeg: 46 };
    expect(() => checkWaterline(bvh, grazing)).toThrow(/headroom|finial/);
    // the lantern is centred left of the crown and below it, inside the frame
    const p = w.camera.presets.waterline!, rad = Math.PI / 180;
    const cam = new PerspectiveCamera(p.fovDeg, WATERLINE_ASPECT, 1, 20000);
    cam.position.fromArray(frame.eye);
    cam.lookAt(...p.target);
    cam.updateMatrixWorld(true);
    const lantern = new Vector3(w.pharos.position[0], PHAROS_LANTERN, w.pharos.position[2]).project(cam);
    expect(lantern.x).toBeLessThan(frame.crown[0]);
    expect(Math.abs(lantern.y)).toBeLessThan(0.88);
    expect(p.pitchDeg * rad).toBeLessThan(0);
    // the old side-on frame crops the tower out of the top left; a 25° swing loses the arch crown
    const old = structuredClone(w);
    old.camera.presets.waterline = { target: [-58, 19, 8], distance: 135, pitchDeg: 7.5, yawDeg: -28, fovDeg: 42 };
    expect(() => checkWaterline(bvh, old)).toThrow();
    const swung = structuredClone(w);
    swung.camera.presets.waterline = { ...p, yawDeg: p.yawDeg + 25 };
    expect(() => checkWaterline(bvh, swung)).toThrow();
  });

  it("frames the Shoals with basalt reef stacks clear of every slot, fairway and sightline", () => {
    expect(REEF_STACKS.length).toBeGreaterThanOrEqual(6);
    expect(REEF_STACKS.length).toBeLessThanOrEqual(9);
    expect(result.reefStacks).toBe(REEF_STACKS.length);
    expect(result.reefClearance).toBeGreaterThanOrEqual(REEF_CLEARANCE);
    expect(REEF_CLEARANCE).toBe(6);
    for (const [k, { height, outline }] of reefStacks().entries()) {
      expect(height).toBeGreaterThanOrEqual(1.8);
      expect(height).toBeLessThanOrEqual(4.8);
      // land in the coast SDF (the sea laps it with swash foam) and solid in the BVH at its crest
      const c = outline.reduce((a, p) => [a[0] + p[0] / outline.length, a[1] + p[1] / outline.length], [0, 0]);
      expect(coastDistance(coast, c[0], c[1]), "stack " + k).toBeLessThan(0);
      const hit = raycastOcclusionBVH(bvh, c[0], 20, c[1], 0, -1, 0, 30);
      expect(hit && 20 - hit.distance).toBeGreaterThan(height * 0.6);
    }
    // a stack on a Shoals slot, in a fairway, too tall, or across a sightline fails the compiler
    const slot = w.zones.shoals!.slots[12], ring = (x: number, z: number, r: number) =>
      Array.from({ length: 7 }, (_, i): [number, number] => [x + r * Math.cos(i * 0.9), z + r * Math.sin(i * 0.9)]);
    expect(() => checkReefStacks(w, [{ height: 2, outline: ring(slot[0] + 14, slot[2], 3) }, ...reefStacks().slice(1)])).toThrow(/overlaps a Shoals slot/);
    const lane = w.lanesV3.find(e => e.id === "north-gate-in:shoals")!.path[2];
    expect(() => checkReefStacks(w, [{ height: 2, outline: ring(lane[0], lane[1], 3) }, ...reefStacks().slice(1)])).toThrow(/fairway|overlaps/);
    expect(() => checkReefStacks(w, [{ ...reefStacks()[0], height: 6 }, ...reefStacks().slice(1)])).toThrow(/height/);
    expect(() => checkReefStacks(w, reefStacks().slice(0, 5))).toThrow(/count/);
  });

  it("dresses the Acropolis forum and seats hero niwaki without touching a civic plinth", () => {
    expect(FORUM.beds.length).toBeGreaterThanOrEqual(8);
    expect(FORUM.beds.length).toBeLessThanOrEqual(12);
    expect(result.forumClearance).toBeGreaterThanOrEqual(1);
    const clash = structuredClone(w);
    clash.civic.find(p => p.id === "registry")!.position = [195, TERRACE.upper, -96];
    expect(() => checkForum(clash)).toThrow(/forum clips the registry/);
    expect(HERO_SCALE[0]).toBeGreaterThanOrEqual(1.4);
    expect(HERO_SCALE[1]).toBeLessThanOrEqual(1.9);
    expect(HERO_BEARINGS["pharos-crag"].length + HERO_BEARINGS["stroll-garden"].length).toBeGreaterThanOrEqual(6);
  });

  it("keeps the Arbitrum marina and its hulls out of the 600x720 portrait landing frame's foot", () => {
    const aspect = 600 / 720, p = fitPresetToAspect(w.camera.presets.passage!, aspect, heroPoints(w)), rad = Math.PI / 180;
    const cam = new PerspectiveCamera(p.fovDeg, aspect, 1, 20000), target = new Vector3(...p.target);
    cam.position.set(Math.sin(p.yawDeg * rad) * Math.cos(p.pitchDeg * rad), Math.sin(p.pitchDeg * rad), Math.cos(p.yawDeg * rad) * Math.cos(p.pitchDeg * rad))
      .multiplyScalar(p.distance).add(target);
    cam.lookAt(target);
    cam.updateMatrixWorld(true);
    // a 2% margin past the frame's left and bottom edges
    const inside = (x: number, y: number, z: number) => {
      const q = new Vector3(x, y, z).project(cam);
      return q.z < 1 && q.x > -1.02 && q.x < 1 && q.y > -1.02 && q.y < 1;
    };
    const pier = w.piers.find(pp => pp.chain === "Arbitrum")!;
    expect(pier.berths.length + w.moorings.filter(m => m.chain === "Arbitrum").length).toBe(37);
    for (const s of pier.segments) for (let t = 0; t <= 1; t += 0.05)
      expect(inside(s.a[0] + (s.b[0] - s.a[0]) * t, 3.6, s.a[1] + (s.b[1] - s.a[1]) * t), pier.id + " " + s.kind).toBe(false);
    for (const b of pier.berths) for (const k of [-0.5, 0, 0.5]) {
      const L = w.hull.loa[b.class], [x, , z] = b.position;
      expect(inside(x + Math.sin(b.headingRad) * L * k, 6, z + Math.cos(b.headingRad) * L * k), b.id).toBe(false);
    }
  });

  it("plants an open grove over at least 36% of the raw island ground, leaving GLB headroom for sculpted botany", () => {
    expect(NIWAKI_DOME).toBe(1.6);
    expect(NIWAKI_TRUNK).toBe(1.35);
    expect(NIWAKI_BELLY).toBeGreaterThan(0);
    expect(result.glbBytes).toBeLessThanOrEqual(GLB_BUDGET);
    expect(CANOPY_MIN).toBe(0.36);
    expect(result.canopy).toBeGreaterThanOrEqual(CANOPY_MIN);
    expect(result.groundM2).toBeGreaterThan(50_000);
    // the lattice ships as instanced flora: the cells keep only the bespoke heroes, palms, lotus and papyrus
    expect(result.flora).toBeGreaterThanOrEqual(600);
    expect(result.kinds.foliage).toBeGreaterThan(0);
    expect(result.kinds.foliage).toBeLessThan(result.kinds.terrain + result.kinds.arch);
    expect(result.glbBytes + GLB_HEADROOM).toBeLessThanOrEqual(GLB_BUDGET);
  });

  it("ships HBGC v1 ground cover the runtime decodes, across the Stroll Garden, the Crag, the Acropolis, the Cove and every outer island", async () => {
    const bytes = await readFile(join(pub, GROUNDCOVER_FILE));
    const decoded = decodeGroundCover(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(result.groundcover.bytes).toBe(bytes.byteLength);
    expect(decoded.totalAnchors).toBe(result.groundcover.totalAnchors);
    expect(bytes.byteLength).toBe(32 + 56 + 12 * decoded.totalAnchors);
    expect(decoded.totalAnchors).toBeGreaterThanOrEqual(5000);
    expect(decoded.totalAnchors).toBeLessThanOrEqual(6800);
    expect(decoded.totalInstances).toBeGreaterThanOrEqual(8000);
    expect(decoded.totalInstances).toBeLessThanOrEqual(12000);
    for (const a of decoded.archetypes) expect(a.anchorCount).toBeLessThanOrEqual(GC_CAPS[a.archetype]);
    const ids = ["stroll-garden", "pharos-crag", "civic-acropolis", "wreck-cove", ...w.islands.filter(i => i.id.startsWith("island-")).map(i => i.id)];
    expect(ids.length).toBe(11);
    const islandPolys = ids.map(id => [id, w.islands.find(i => i.id === id)!.land.map(l => l.outer)] as const);
    const per: Record<string, number> = {};
    let offIsland: string | null = null, scarletFlower: string | null = null;
    for (const a of decoded.archetypes) for (let i = 0; i < a.instanceCount; i++) {
      const x = a.aInstPos[4 * i], z = a.aInstPos[4 * i + 2];
      const hit = islandPolys.find(([, polys]) => polys.some(r => pointInZone(r, [x, z])));
      if (!hit) { offIsland ??= `${a.archetype} at ${x.toFixed(1)},${z.toFixed(1)} off every island`; continue; }
      per[hit[0]] = (per[hit[0]] ?? 0) + 1;
      // the Rule of One Scarlet: no flower cup in the runtime's poppy band (instVar < 0.28)
      if (a.archetype === "flowers" && a.aInstMeta[4 * i + 2] / 255 < 0.3) scarletFlower ??= `${a.aInstMeta[4 * i + 2]}`;
    }
    expect(offIsland).toBeNull();
    expect(scarletFlower).toBeNull();
    for (const id of ids) expect(per[id] ?? 0, id).toBeGreaterThan(id.startsWith("island-") ? 80 : 300);
    // the hero garden carries the densest cover; the karikomi hug the battered wall feet
    expect(per["stroll-garden"]).toBeGreaterThan(per["civic-acropolis"]!);
    expect(result.groundcover.anchors.maquis).toBeGreaterThan(600);
    expect(result.groundcover.anchors.coastal).toBeGreaterThan(200);
  });

  it("encodes HBGC v1 strata, Morton order and props the runtime decodes back", () => {
    const anchors: GcAnchor[][] = GC_ARCHETYPES.map(() => []);
    for (let i = 0; i < 40; i++) anchors[i % 6].push({
      x: -100 + 7.3 * i, y: 2 + 0.25 * i, z: 50 - 3.1 * i, r: 0.2, g: 0.35, b: 0.12, nx: 0.1, nz: -0.2, yaw: i * 0.4, scale: 0.7 + 0.015 * i,
      variant: i % 6 === 3 ? FLOWER_VARIANTS[i % FLOWER_VARIANTS.length][0] : i % 16, cluster: 1, score: i,
    });
    const bytes = encodeHBGC(anchors), decoded = decodeGroundCover(bytes.buffer as ArrayBuffer);
    expect(decoded.totalAnchors).toBe(40);
    expect(decoded.totalInstances).toBe(40);
    for (const [ai, list] of anchors.entries()) {
      const a = decoded.archetypes[ai];
      expect(a.anchorCount).toBe(list.length);
      for (const p of list) {
        // every source anchor comes back within the 16-bit quantisation of the bounds
        let best = Infinity;
        for (let i = 0; i < a.instanceCount; i++)
          best = Math.min(best, Math.hypot(a.aInstPos[4 * i] - p.x, a.aInstPos[4 * i + 1] - p.y, a.aInstPos[4 * i + 2] - p.z));
        expect(best).toBeLessThan(0.02);
      }
    }
    // strata: the maquis rescue band holds the top 22% by score
    expect(decoded.archetypes[2].stratumPrefix[0]).toBe(Math.round(anchors[2].length * 0.22));
    for (const [v, cl] of FLOWER_VARIANTS) for (const u of flowerVariantsOf(v, cl)) expect(u / 15).toBeGreaterThanOrEqual(0.3);
    expect(classify(0.18, 0.28, 0.1)).toBe("sward");
    expect(classify(0.8, 0.76, 0.62)).toBe("stone");
  });

  it("smooths normals across gentle folds and keeps the crisp creases and unflagged facets", () => {
    // a shallow ridge (two faces 20 degrees apart) and a wall (90 degrees) on one object
    const tri = (a: number[], b: number[], c: number[]) => [...a, ...b, ...c];
    const p = [...tri([0, 0, 0], [0, 0, 1], [1, 0.36, 0.5]), ...tri([0, 0, 0], [-1, 0.36, 0.5], [0, 0, 1]),
      ...tri([0, 0, 0], [0, 1, 0], [0, 0, 1])];
    const b = { p, n: Array(27).fill(0), o: Array(9).fill(8), f: [1, 1, 1, 1, 1, 1, 1, 1, 1] };
    smoothNormals(b);
    const n = (v: number) => b.n.slice(3 * v, 3 * v + 3);
    // the ridge's shared vertex (0,0,0) on face 0 and face 1 agree; the wall keeps its own (x) normal
    expect(n(0)[0]).toBeCloseTo(n(3)[0], 5);
    expect(Math.abs(n(6)[0])).toBeGreaterThan(0.99);
    // unflagged triangles keep the facet normals they were emitted with
    const facets = Array.from({ length: 27 }, (_, i) => (i % 7) / 7), flat = { p, n: facets.slice(), o: Array(9).fill(8), f: Array(9).fill(0) };
    smoothNormals(flat);
    expect(flat.n).toEqual(facets);
  });

  it("ships the lattice as HBVG v1 instanced flora the runtime parses, seated on land clear of civic plots", async () => {
    const bytes = await readFile(join(pub, FLORA_FILE));
    expect(bytes.byteLength).toBe(16 + 20 * result.flora);
    expect([...VEG_PROTOTYPE_NAMES]).toEqual([...FLORA_PROTOTYPES]);
    const parsed = parseVegetationInstances(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(parsed.count).toBe(result.flora);
    expect(readFlora(bytes).count).toBe(result.flora);
    // pines, cypresses, almonds, olives and autumn trees all ride the instanced prototypes
    const used = new Set(parsed.buckets.flatMap((b, id) => b.length ? [VEG_PROTOTYPE_NAMES[id]] : []));
    for (const kind of ["pine_", "cypress_", "almond_", "olive_"]) expect([...used].some(n => n.startsWith(kind)), kind).toBe(true);
    let badLuma: string | null = null, badSway: string | null = null;
    for (const b of parsed.buckets) for (const t of b) {
      if (!(t.luma >= 0.86 && t.luma <= 1.14 + 1e-9)) badLuma ??= `luma ${t.luma}`;
      if (!(t.swayGain > 0.6)) badSway ??= `swayGain ${t.swayGain}`;
    }
    expect(badLuma).toBeNull();
    expect(badSway).toBeNull();
    // trees are seated on the visible ground (the relief skin over the solid core), never on the core under it
    // (positive checkFlora already ran inside checkStage -> checkAssets and returned result.flora)
    // a record sunk 0.5 m into the lawn fails
    const sunk = Uint8Array.from(bytes), sv = new DataView(sunk.buffer);
    sv.setFloat32(20, sv.getFloat32(20, true) - 0.5, true);
    expect(() => checkFlora(readFlora(sunk), seen, w, coast)).toThrow(/floats or sinks|terrace edge/);
    // a record dropped on a civic plinth, or out at sea, fails
    const tamper = (x: number, z: number) => {
      const copy = Uint8Array.from(bytes), view = new DataView(copy.buffer);
      view.setFloat32(16, x, true);
      view.setFloat32(24, z, true);
      return readFlora(copy);
    };
    const customs = w.civic.find(p => p.id === "customs")!;
    expect(() => checkFlora(tamper(customs.position[0], customs.position[2]), seen, w, coast)).toThrow();
    expect(() => checkFlora(tamper(-8, 73.5), seen, w, coast)).toThrow(/off the land|floats/);
    // a record on a terrace edge must still be seated on one face of it: hovering 3 m over both, it fails
    const edge = findTerraceEdge(seen, w, coast);
    expect(edge, "a terrace edge on open land").not.toBeNull();
    const [ex, ez, face, top] = edge!;
    const hover = (y: number) => {
      const copy = Uint8Array.from(bytes), view = new DataView(copy.buffer);
      view.setFloat32(16, ex, true);
      view.setFloat32(20, y, true);
      view.setFloat32(24, ez, true);
      return readFlora(copy);
    };
    expect(near(seen, Math.fround(ex), Math.fround(ez))).toBe(true);
    expect(() => checkFlora(hover(top + 3), seen, w, coast)).toThrow(/terrace edge seated on neither side/);
    // seated on the face its own centre sample misses, it is an accepted edge record
    expect(checkFlora(hover(face), seen, w, coast).edges).toBeGreaterThanOrEqual(1);
  });

  it("fits each archetype to a sculpted prototype with HBVG-exact fields, and measures the prototypes it trusts", async () => {
    const leaves = await floraLeaves();
    for (const [id, name] of FLORA_PROTOTYPES.entries()) {
      // every prototype carries leaves (needles, blossom) apart from its trunk
      expect(leaves[id].length, name).toBeGreaterThan(9 * 100);
      // the recorded natural top and reach match the shipped geometry (leaves reach the full canopy) within 3%
      let top = 0, reach = 0;
      for (let i = 0; i < leaves[id].length; i += 3) { top = Math.max(top, leaves[id][i + 1]); reach = Math.max(reach, Math.hypot(leaves[id][i], leaves[id][i + 2])); }
      const [t, r] = FLORA_PROTOTYPE_DIMS[name];
      expect(Math.abs(top - t) / t, name + " top").toBeLessThan(0.03);
      expect(Math.abs(reach - r) / r, name + " reach").toBeLessThan(0.05);
    }
    // the aspect clamp holds across the whole HBVG scale range, byte-exact
    let badScale: string | null = null;
    for (const kind of Object.keys(FLORA_SPECIES) as FloraInstance["kind"][]) for (let a = 0.35; a <= 1.8; a += 0.0731) for (let b = 0.35; b <= 1.8; b += 0.0687) {
      const { scaleXZ, scaleY } = floraScales(kind, a, b), ratio = scaleXZ / scaleY;
      if (!(ratio >= FLORA_ASPECT[0] && ratio <= FLORA_ASPECT[1] && scaleXZ >= Math.min(a, 1.8) - 0.003 && scaleY >= (FLORA_MIN_SCALE_Y[kind] ?? 0.35)))
        badScale ??= `${kind} ${a} ${b}: xz=${scaleXZ} y=${scaleY}`;
    }
    expect(badScale).toBeNull();
    for (const [kind, protos] of Object.entries(FLORA_SPECIES)) for (const seed of [3, 41, 977]) {
      const f = floraInstance({ kind: kind as FloraInstance["kind"], x: 12.3, y: 4.5, z: -6.7, h: kind === "cypress" ? 11 : kind === "niwaki" ? 10 : 4, seed });
      expect(protos).toContain(FLORA_PROTOTYPES[f.proto]);
      expect(hbvg.unscale(hbvg.scale(f.scaleXZ))).toBe(f.scaleXZ);
      expect(hbvg.unscale(hbvg.scale(f.scaleY))).toBe(f.scaleY);
      // the stored aspect never squashes or stretches the sculpted crown, and garden trees keep a full stature
      expect(f.scaleXZ / f.scaleY).toBeGreaterThanOrEqual(FLORA_ASPECT[0]);
      expect(f.scaleXZ / f.scaleY).toBeLessThanOrEqual(FLORA_ASPECT[1]);
      expect(f.scaleY).toBeGreaterThanOrEqual(FLORA_MIN_SCALE_Y[kind as FloraInstance["kind"]] ?? 0.35);
      expect(hbvg.unyaw(hbvg.yaw(f.yaw))).toBe(f.yaw);
      const parsed = parseVegetationInstances(encodeFlora([{ ...f, ao: 0.8 }]).buffer as ArrayBuffer);
      const t = parsed.buckets[f.proto][0];
      expect([t.x, t.y, t.z]).toEqual([Math.fround(12.3), Math.fround(4.5), Math.fround(-6.7)]);
      expect(t.scaleXZ).toBeCloseTo(f.scaleXZ, 12);
      expect(t.scaleY).toBeCloseTo(f.scaleY, 12);
      expect(t.yaw).toBeCloseTo(f.yaw, 12);
      expect(t.swayGain).toBeCloseTo(f.swayGain, 12);
      expect(t.luma).toBeCloseTo(0.86 + 0.28 * Math.round((0.8 - 0.55) / 0.45 * 255) / 255, 12);
      expect(Math.round(t.seed * 255)).toBe(seed % 256);
    }
    for (const ramp of Object.values(BOTANY_PIGMENTS)) for (const c of ramp) checkColor(c);
  });

  it("raises the Heptastadion as a seven-arch arcade on the certified span, lanterns and ribs unmoved", () => {
    expect(2 * ARCADE.bays + 1).toBe(7);
    expect(ARCH_RIBS).toHaveLength(7);
    expect(LANTERN_STATIONS).toEqual(ARCH_RIBS);
    expect(BALUSTRADE).toEqual({ height: 2.2, pitch: 2.2 });
    expect(LANTERN_CAGE).toBe(1.35);
    // the hanging lamps stay exactly where the ocean mirror and layout lights expect them: 1.6 m outboard, 3.4 m under the deck
    const grand = w.bridges[0], { length, point } = axis(grand), lamps = w.lights.filter(l => l.kind === "arch_lamp");
    expect(lamps).toHaveLength(14);
    for (const [k, s] of LANTERN_STATIONS.entries()) for (const [j, side] of [-1, 1].entries()) {
      const [x, z] = point(length / 2 + s, side * (grand.width / 2 + 1.6)), p = lamps[2 * k + j].position;
      expect(p[0]).toBeCloseTo(x, 6);
      expect(p[2]).toBeCloseTo(z, 6);
      expect(p[1]).toBeCloseTo(heptaDeck(length / 2 + s, length) - 3.4, 3);
    }
    expect(grand.spans[0].clearWidthM).toBe(80);
    expect(grand.piers).toHaveLength(4);
    // the balustrades, cages and voussoir rings render as stonework but never enter the BVH
    expect(result.kinds.ornament).toBeGreaterThan(0);
    expect(result.triangles).toBe(result.kinds.terrain + result.kinds.arch);
    expect(result.kinds.window).toBeGreaterThan(0);
    expect(STILT_PAVILIONS.length).toBeGreaterThanOrEqual(2);
    expect(STILT_PAVILIONS.length).toBeLessThanOrEqual(3);
  });

  it("hangs every Heptastadion lantern from a solid corbel and rod, and tucks the main archivolt under the cornice", async () => {
    const grand = w.bridges[0], { length } = axis(grand), half = grand.width / 2, mid = length / 2;
    const dx = (grand.b[0] - grand.a[0]) / length, dz = (grand.b[1] - grand.a[1]) / length;
    const sOff = (x: number, z: number) => [(x - grand.a[0]) * dx + (z - grand.a[1]) * dz, (z - grand.a[1]) * dx - (x - grand.a[0]) * dz];
    const tris = await cellTris("archipelago-west", "archipelago-west_ornament");
    const normalY = (i: number) => {
      const ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2];
      const vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      return ny / (Math.hypot(nx, ny, nz) || 1);
    };
    const lamps = w.lights.filter(l => l.kind === "arch_lamp");
    expect(lamps).toHaveLength(14);
    for (const { position: [x, y, z] } of lamps) {
      const corbel = y + 3.4 - 1.05, tip = y + LANTERN_CAGE / 2 + 0.36;
      let soffit = false, rodLo = Infinity, rodHi = -Infinity;
      for (let i = 0; i < tris.length; i += 9) {
        const vs = [0, 3, 6].map(k => [tris[i + k], tris[i + k + 1], tris[i + k + 2]]);
        const cx = (vs[0][0] + vs[1][0] + vs[2][0]) / 3, cz = (vs[0][2] + vs[1][2] + vs[2][2]) / 3;
        // the corbel's closed soffit faces the Waterline below, right over the lantern
        if (normalY(i) < -0.99 && vs.every(v => Math.abs(v[1] - corbel) < 0.03) && Math.hypot(cx - x, cz - z) < 1.2) soffit = true;
        // the rod: upright faces, every corner within the 0.16 m square about the cage axis
        if (Math.abs(normalY(i)) < 0.01 && vs.every(v => Math.hypot(v[0] - x, v[2] - z) < 0.13))
          for (const v of vs) { rodLo = Math.min(rodLo, v[1]); rodHi = Math.max(rodHi, v[1]); }
      }
      expect(soffit, `corbel soffit over the lamp at ${x}, ${z}`).toBe(true);
      expect(rodLo).toBeLessThanOrEqual(tip);
      expect(rodHi).toBeGreaterThanOrEqual(corbel - 0.03);
    }
    // the main archivolt's voussoir faces (one offset plane each, proud of the spandrel, short of the cornice face)
    // never rise into the white cornice course over the certified span
    const rc = half + 0.42;
    let voussoirs = 0, badVoussoir: string | null = null;
    for (let i = 0; i < tris.length; i += 9) {
      const vs = [0, 3, 6].map(k => [...sOff(tris[i + k], tris[i + k + 2]), tris[i + k + 1]]);
      const o = Math.abs(vs[0][1]);
      if (!vs.every(v => Math.abs(v[0] - mid) < 40 && Math.abs(Math.abs(v[1]) - o) < 0.02) || o < half + 0.2 || o > half + 0.6 || Math.abs(o - rc) < 0.02) continue;
      voussoirs++;
      for (const v of vs) {
        const cap = heptaDeck(v[0], length) - 1.72 + 0.03;
        if (!(v[2] <= cap)) badVoussoir ??= `voussoir y=${v[2]} > ${cap}`;
      }
    }
    expect(badVoussoir).toBeNull();
    expect(voussoirs).toBeGreaterThan(20);
  });

  it("grids the stilt pavilions' waterfront shoji with ~40% lit panels between dark cedar shutters", async () => {
    const tris = await cellTris("archipelago-east", "archipelago-east_window_emissive");
    const area = (i: number) => {
      const ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2];
      const vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
      return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    };
    for (const [zc, x0, x1, depth] of STILT_PAVILIONS) {
      const hx0 = x0 + 1.2, hx1 = x1 - 1.6, hz0 = zc - depth / 2 + 1.2, hz1 = zc + depth / 2 - 1.2;
      let lit = 0;
      for (let i = 0; i < tris.length; i += 9) {
        const vs = [0, 3, 6].map(k => [tris[i + k], tris[i + k + 2]]);
        const west = vs.every(([x, z]) => Math.abs(x - hx0) < 0.03 && z > hz0 - 0.03 && z < hz1 + 0.03);
        const south = vs.every(([x, z]) => Math.abs(z - hz1) < 0.03 && x > hx0 - 0.03 && x < hx1 + 0.03);
        if (west || south) lit += area(i);
      }
      const panels = (hz1 - hz0 + hx1 - hx0) * 2.5;
      expect(lit / panels).toBeGreaterThan(0.33);
      expect(lit / panels).toBeLessThan(0.48);
    }
  });

  it("crowns the Stroll Garden summit with a windswept hero niwaki and a stepped outcrop, clear of the Passage sightlines", async () => {
    const T3 = GARDEN_TIERS[3], near = (tris: Float32Array, [x, z]: number[], r: number, y: number) => {
      for (let i = 0; i < tris.length; i += 3) if (Math.hypot(tris[i] - x, tris[i + 2] - z) < r && tris[i + 1] > y) return true;
      return false;
    };
    expect(near(await cellTris("archipelago-west", "archipelago-west_foliage"), [SUMMIT_HERO.x, SUMMIT_HERO.z], 9, T3 + 7)).toBe(true);
    // the outcrop is carved stone (ornament: no BVH cost) since Wave 3A
    expect(near(await cellTris("archipelago-west", "archipelago-west_ornament"), SUMMIT_OUTCROP.c, 3, T3 + 3)).toBe(true);
    // both stay well clear of every passage-camera ray to the Pharos and to each Shoals slot: 15 m aside in plan, and
    // the ray passes more than twice the hero's height over the summit there
    const { target: [tx, ty, tz], distance, pitchDeg } = w.camera.presets.passage, pitch = pitchDeg * Math.PI / 180;
    const eye = [tx, ty + Math.sin(pitch) * distance, tz + Math.cos(pitch) * distance];
    for (const q of [w.pharos.position, ...w.zones.shoals!.slots]) for (const [px, pz] of [[SUMMIT_HERO.x, SUMMIT_HERO.z], SUMMIT_OUTCROP.c]) {
      const ex = q[0] - eye[0], ez = q[2] - eye[2], t = Math.max(0, Math.min(1, ((px - eye[0]) * ex + (pz - eye[2]) * ez) / (ex * ex + ez * ez)));
      expect(Math.hypot(px - eye[0] - t * ex, pz - eye[2] - t * ez)).toBeGreaterThan(15);
      expect(eye[1] + t * (q[1] - eye[1])).toBeGreaterThan(T3 + 2 * SUMMIT_HERO.h);
    }
  });

  it("ships a lossless, maximally deflated fairways map and Wave 4 GLB headroom", async () => {
    // (Wave 2's 360° ring rewires the west to Hyperliquid L1 with its own fairway pair: 60,456 -> 65,187 B; the media
    // budget, scripts/perf/budgets.json, holds it at 102,332 B)
    expect((await stat(join(pub, "fairways.png"))).size).toBeLessThanOrEqual(68_000);
    // Wave 4 spends the reserved headroom on the eight port landforms, plazas and banner masts; the BVH keeps its seat
    expect(result.glbBytes).toBeLessThanOrEqual(921_600);
    expect(result.bvhBytes).toBeLessThanOrEqual(555_866);
    expect(result.canopy).toBeGreaterThanOrEqual(0.36);
    // Wave 1B: instanced flora + the quantised v2 BVH reopen 120 KB of cell and 240 KB of BVH headroom for Waves 2-3
    expect(result.glbBytes + GLB_HEADROOM).toBeLessThanOrEqual(GLB_BUDGET);
    expect(result.bvhBytes + BVH_HEADROOM).toBeLessThanOrEqual(BVH_BUDGET);
    expect(new DataView(bvhBytes.buffer, bvhBytes.byteOffset, bvhBytes.byteLength).getUint32(4, true)).toBe(2);
  });

  // ---------------------------------------------------------------- Wave 4: eight ports of the Middle Sea

  /** An island's land in its cove frame (facing up): every polygon, local [u, n] metres about the centre. */
  const coveLand = (chain: string) => {
    const island = w.islands.find(i => i.chain === chain)!, port = ports.find(p => p.chain === chain)!;
    const u: [number, number] = [Math.cos(port.facing), -Math.sin(port.facing)], n: [number, number] = [Math.sin(port.facing), Math.cos(port.facing)];
    return island.land.map(l => l.outer.map(([x, z]): [number, number] => {
      const dx = x - island.center[0], dz = z - island.center[1];
      return [dx * u[0] + dz * u[1], dx * n[0] + dz * n[1]];
    }));
  };
  const inPoly = (poly: Array<[number, number]>, x: number, z: number) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i], [xj, zj] = poly[j];
      if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
    }
    return c;
  };
  /** 64-px grayscale Atlas silhouette (4x4 supersampled, square bbox) and shape descriptors of an island. */
  const silhouette = (chain: string) => {
    const polys = coveLand(chain), pts = polys.flat(), xs = pts.map(p => p[0]), zs = pts.map(p => p[1]);
    const x0 = Math.min(...xs), z0 = Math.min(...zs), span = Math.max(Math.max(...xs) - x0, Math.max(...zs) - z0), N = 64, SS = 4;
    const gray = new Float32Array(N * N), filled: Array<[number, number]> = [];
    for (let j = 0; j < N * SS; j++) for (let i = 0; i < N * SS; i++) {
      const x = x0 + (i + 0.5) / (N * SS) * span, z = z0 + (j + 0.5) / (N * SS) * span;
      if (!polys.some(p => inPoly(p, x, z))) continue;
      gray[Math.floor(j / SS) * N + Math.floor(i / SS)] += 1 / (SS * SS);
      filled.push([x, z]);
    }
    const cell = (span / (N * SS)) ** 2, area = filled.length * cell;
    const mx = filled.reduce((a, p) => a + p[0], 0) / filled.length, mz = filled.reduce((a, p) => a + p[1], 0) / filled.length;
    let sxx = 0, szz = 0, sxz = 0;
    for (const [x, z] of filled) { sxx += (x - mx) ** 2; szz += (z - mz) ** 2; sxz += (x - mx) * (z - mz); }
    const tr = (sxx + szz) / 2, det = Math.sqrt(((sxx - szz) / 2) ** 2 + sxz ** 2), aspect = Math.sqrt((tr - det) / (tr + det));
    // convex hull area (monotone chain) for solidity: coves, horns, canals and notches all hollow the hull
    const sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]), cross = (o: number[], a: number[], b: number[]) =>
      (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (list: Array<[number, number]>) => {
      const out: Array<[number, number]> = [];
      for (const q of list) { while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop(); out.push(q); }
      return out.slice(0, -1);
    };
    const hull = [...half(sorted), ...half([...sorted].reverse())];
    let hullArea = 0;
    for (let i = 0; i < hull.length; i++) hullArea += hull[i][0] * hull[(i + 1) % hull.length][1] - hull[(i + 1) % hull.length][0] * hull[i][1];
    const solidity = area / (Math.abs(hullArea) / 2);
    // lobes: separate land bodies plus salient radial peaks of the main outline (prominent by >= 6 m over both flanks)
    const main = polys[0], r = main.map(([x, z]) => Math.hypot(x, z));
    let peaks = 0;
    for (let i = 0; i < r.length; i++) {
      const lo = (k: number) => Math.min(...Array.from({ length: 4 }, (_, d) => r[(i + k * (d + 1) + r.length) % r.length]));
      if (r[i] >= Math.max(r[(i + 1) % r.length], r[(i - 1 + r.length) % r.length]) && r[i] - lo(1) > 6 && r[i] - lo(-1) > 6) peaks++;
    }
    const elevation = w.islands.find(i => i.chain === chain)!.maxElevation;
    // rectilinearity: share of the main outline's perimeter running within 4 degrees of the cove axes
    let straight = 0, perimeter = 0;
    for (let i = 0; i < main.length; i++) {
      const [ax, az] = main[i], [bx, bz] = main[(i + 1) % main.length], l = Math.hypot(bx - ax, bz - az), t = Math.abs(Math.atan2(bz - az, bx - ax)) % (Math.PI / 2);
      perimeter += l;
      if (Math.min(t, Math.PI / 2 - t) < 4 * Math.PI / 180) straight += l;
    }
    return { gray, area, aspect, solidity, lobes: polys.length + peaks, elevation, rectilinear: straight / perimeter };
  };

  it("sculpts eight unmistakable Mediterranean port landforms, distinct even as 64-px grayscale Atlas silhouettes", () => {
    const chains = ports.map(p => p.chain);
    expect(chains).toHaveLength(8);
    expect(new Set(ports.map(p => p.isle?.archetype ?? "alexandria-mouseion")).size).toBe(8);
    const s = Object.fromEntries(chains.map(c => [c, silhouette(c)]));
    for (let i = 0; i < chains.length; i++) for (let j = i + 1; j < chains.length; j++) {
      const a = s[chains[i]], b = s[chains[j]], pair = chains[i] + " / " + chains[j];
      // the two 64-px prints differ over at least 10% of the plate
      let diff = 0;
      for (let k = 0; k < a.gray.length; k++) diff += Math.abs(a.gray[k] - b.gray[k]);
      expect(diff / a.gray.length, pair).toBeGreaterThan(0.1);
      // and at least one descriptor (area, aspect, concavity, lobes, elevation) sets them clearly apart
      const apart = Math.abs(Math.log(a.area / b.area)) > 0.12 || Math.abs(a.aspect - b.aspect) > 0.08 || Math.abs(a.solidity - b.solidity) > 0.06
        || a.lobes !== b.lobes || Math.abs(a.elevation - b.elevation) >= 4;
      expect(apart, pair).toBe(true);
    }
    // the signatures: Carthage's cothon moles and Thera's horns hollow their hulls; Zakros stays a boxy plateau;
    // Samothrace is the highest outer peak; Canopus is split by its canal; Ortygia bristles with bastions
    expect(s.Tron.solidity).toBeLessThan(0.6);
    expect(s.Base.solidity).toBeLessThan(0.65);
    expect(s.Solana.solidity).toBeLessThan(0.8);
    expect(s.BSC.rectilinear).toBeGreaterThan(0.6);
    for (const c of chains) if (c !== "BSC" && c !== "Ethereum") expect(s.BSC.rectilinear - s[c].rectilinear, c).toBeGreaterThan(0.4);
    expect(s.Polygon.elevation).toBeGreaterThanOrEqual(26);
    expect(Math.max(...chains.filter(c => c !== "Polygon" && c !== "Ethereum").map(c => s[c].elevation))).toBeLessThan(s.Polygon.elevation);
    expect(s["Hyperliquid L1"].lobes).toBeGreaterThanOrEqual(s.Polygon.lobes);
    // Canopus: two land bodies across a seawater canal (and only ever one chain on either side)
    const arb = w.islands.find(i => i.chain === "Arbitrum")!;
    expect(arb.land.length).toBeGreaterThanOrEqual(3);
    expect(w.bridges.every(b => b.islands.every(id => !w.islands.find(i => i.id === id)?.chain || id === "civic-acropolis"))).toBe(true);
  });

  it("emits the seven port monument plazas: contract footprints, levelled on land, clear of offices, berths and fairways", async () => {
    const list = w.archipelago.portMonuments!;
    expect(list.map(m => m.slug)).toEqual(["arbitrum", "bsc", "base", "hyperliquid", "polygon", "solana", "tron"]);
    expect(list.map(m => m.chain)).toEqual(["Arbitrum", "BSC", "Base", "Hyperliquid L1", "Polygon", "Solana", "Tron"]);
    for (const m of list) {
      expect(MONUMENT_CONTRACT[m.slug]).toEqual({ chain: m.chain, archetype: m.archetype, footprint: m.footprint });
      expect(m.url).toBe(`/harbour/ports/${m.slug}.glb`);
      expect(m.id).toBe("monument-" + m.slug);
      expect(m.position[1]).toBeGreaterThanOrEqual(2);
      expect(m.yawRad).toBeCloseTo(ports.find(p => p.chain === m.chain)!.facing, 5);
      expect(PORT_STYLE[m.chain].footprint).toEqual(m.footprint);
    }
    // the Samothrace plaza crowns the peak; Zakros' sits on its upper palace plateau
    expect(list.find(m => m.slug === "polygon")!.position[1]).toBeGreaterThanOrEqual(26);
    expect(list.find(m => m.slug === "bsc")!.position[1]).toBeGreaterThanOrEqual(15);
    expect(result.monumentClearance).toBeGreaterThanOrEqual(13);
    expect(result.portMonuments).toBe(7);
    // a plaza dropped on a harbour office, slid into the sea, or mis-sized is refused
    const onOffice = structuredClone(w), office = w.civic.find(c => c.id === "harbour-office-tron")!;
    onOffice.archipelago.portMonuments!.find(m => m.slug === "tron")!.position = [office.position[0], 4.8, office.position[2]];
    expect(() => checkMonuments(bvh, onOffice, coast)).toThrow(/clips|within|flush/);
    const wet = structuredClone(w), tron = wet.archipelago.portMonuments!.find(m => m.slug === "tron")!;
    tron.position = [tron.position[0] + 160 * Math.sin(tron.yawRad), tron.position[1], tron.position[2] + 160 * Math.cos(tron.yawRad)];
    expect(() => checkMonuments(bvh, wet, coast)).toThrow();
    const wide = structuredClone(w);
    wide.archipelago.portMonuments![0].footprint = [40, 40];
    expect(() => checkMonuments(bvh, wide, coast)).toThrow(/footprint/i);
  });

  const near255 = (a: string, b: string, tol = 6) => [1, 3, 5].every(i => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= tol);

  it("P4-02/03: keeps Bengara lacquer off the Stroll Garden and the Heptastadion, and carves the causeway's belt, joints, newels and braces", async () => {
    // (master plan Ban 2) no Bengara pigment on any garden or causeway vertex: the slab bridge, pavilion and balustrade
    // are cedar and limestone, the soffit trim ochre and ashlar
    const garden = w.islands.find(i => i.id === "stroll-garden")!.land.map(l => l.outer), grand = w.bridges[0], { length } = axis(grand);
    const onCauseway = (x: number, z: number) => {
      const dx = (grand.b[0] - grand.a[0]) / length, dz = (grand.b[1] - grand.a[1]) / length, s = (x - grand.a[0]) * dx + (z - grand.a[1]) * dz;
      return s > -2 && s < length + 2 && Math.abs((z - grand.a[1]) * dx - (x - grand.a[0]) * dz) < grand.width / 2 + 3;
    };
    const lacquer = ["#8c4a36", "#a65e46", "#6e3b2d"];
    let checked = 0, badBengara: string | null = null;
    for (const kind of ["archipelago-west_arch", "archipelago-west_ornament"]) for (const { p, hex } of await cellColours("archipelago-west", kind)) {
      if (!onCauseway(p.x, p.z) && !garden.some(r => pointInZone(r, [p.x, p.z]))) continue;
      checked++;
      if (lacquer.some(l => near255(hex, l))) badBengara ??= `Bengara ${hex} at ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}`;
    }
    expect(badBengara).toBeNull();
    expect(checked).toBeGreaterThan(5000);
    expect(ISHIBASHI.rise).toBeLessThanOrEqual(0.6);
    expect(ISHIBASHI.spans).toBeGreaterThanOrEqual(3);
    // P4-03: a 0.28 m belt course under the parapet, +-0.06 m stepped voussoirs, a solid newel every third post, a
    // 0.10 m rod under every lantern
    expect(BELT.proud).toBeCloseTo(0.28, 6);
    expect(BELT.lo).toBeGreaterThan(BELT.hi);
    expect(VOUSSOIR_STEP).toBeCloseTo(0.06, 6);
    expect(NEWEL_EVERY).toBe(3);
    expect(LANTERN_ROD).toBeLessThanOrEqual(0.1);
    const tris = await cellTris("archipelago-west", "archipelago-west_ornament");
    const mid = length / 2, half = grand.width / 2, dx = (grand.b[0] - grand.a[0]) / length, dz = (grand.b[1] - grand.a[1]) / length;
    const sOff = (x: number, z: number) => [(x - grand.a[0]) * dx + (z - grand.a[1]) * dz, (z - grand.a[1]) * dx - (x - grand.a[0]) * dz];
    let belt = 0, joints = 0;
    for (let i = 0; i < tris.length; i += 9) {
      const vs = [0, 3, 6].map(k => [...sOff(tris[i + k], tris[i + k + 2]), tris[i + k + 1]]);
      const o = Math.abs(vs[0][1]);
      // the belt's outer face: one offset plane BELT.proud past the parapet, between deck - BELT.lo and deck - BELT.hi
      if (vs.every(v => Math.abs(Math.abs(v[1]) - (half + BELT.proud)) < 0.02 && v[2] <= heptaDeck(v[0], length) - BELT.hi + 0.03 && v[2] >= heptaDeck(v[0], length) - BELT.lo - 0.03)) belt++;
      // the voussoirs' radial joints: faces running across the arch ring (constant s), between the two voussoir planes
      if (vs.every(v => Math.abs(v[0] - vs[0][0]) < 0.01 && Math.abs(v[0] - mid) < 40) && o > half + 0.2 && o < half + 0.5 && vs.some(v => Math.abs(Math.abs(v[1]) - o) > 0.03)) joints++;
    }
    expect(belt).toBeGreaterThan(20);
    expect(joints).toBeGreaterThan(10);
  });

  it("P4-03: keeps every decoded stone, ochre and brass vertex outside the One Warm-Hue guard and the alarm band", async () => {
    // the shipped linear COLOR_0, decoded back to 8-bit sRGB: the soffit trim, lotus corbel and pylon band ochre
    // (H 38.6°), the soft ochre voussoirs (37.2°) and the brass must clear H 36° with a 1° margin against quantisation
    // drift, never sit in the scarlet band; only the east cell's Bengara lacquer (the guard's own S 0.44 chroma
    // reference, H 14°) is exempt
    const hslCache = new Map<string, { hDeg: number; s: number }>();
    const hslOf = (hex: string) => { let v = hslCache.get(hex); if (!v) hslCache.set(hex, v = hexToHsl(hex)); return v; };
    const warm = (hex: string) => { const { hDeg, s } = hslOf(hex); return s > 0.44 && (hDeg >= 335 || hDeg < 37); };
    let checked = 0, ochre = 0;
    let badScarlet: string | null = null, badGuard: string | null = null, badWarm: string | null = null;
    for (const cell of cells) for (const kind of ["arch", "ornament"]) for (const { hex } of await cellColours(cell, `${cell}_${kind}`)) {
      checked++;
      if (isAlarmScarlet(hex)) badScarlet ??= `${cell}_${kind} ${hex}`;
      if (hex === WOODBLOCK_TOKENS.bengaraOchre && cell !== "archipelago-west") continue;
      if (inWarmHueGuard(hex)) badGuard ??= `${cell}_${kind} ${hex}`;
      if (warm(hex)) badWarm ??= `${cell}_${kind} ${hex} within 1° of the guard`;
      const { hDeg, s } = hslOf(hex);
      if (s > 0.44 && hDeg < 40) ochre++;
    }
    expect(badScarlet).toBeNull();
    expect(badGuard).toBeNull();
    expect(badWarm).toBeNull();
    expect(checked).toBeGreaterThan(20_000);
    expect(ochre).toBeGreaterThan(800);
  });

  it("P4-03: closes every Heptastadion newel head under its pigna (no deck showing through the rim)", async () => {
    const grand = w.bridges[0], { length, point } = axis(grand), half = grand.width / 2, H = BALUSTRADE.height;
    const tris = await cellTris("archipelago-west", "archipelago-west_ornament");
    // every hit of a vertical ray dropped at (x, z): its height and its face's upward normal component
    const drop = (x: number, z: number) => {
      const hits: Array<{ y: number; ny: number }> = [];
      for (let i = 0; i < tris.length; i += 9) {
        const [ax, ay, az, bx, by, bz, cx, cy, cz] = tris.slice(i, i + 9);
        const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
        if (Math.abs(d) < 1e-9) continue;
        const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d, v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
        if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
        const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        hits.push({ y: u * ay + v * by + (1 - u - v) * cy, ny: ny / (Math.hypot(nx, ny, nz) || 1) });
      }
      return hits.sort((a, b) => b.y - a.y);
    };
    const n = Math.round(length / BALUSTRADE.pitch);
    let newels = 0;
    for (const sd of [-1, 1]) for (let k = 0; k <= n; k += NEWEL_EVERY) {
      const s = length * k / n, top = heptaDeck(s, length) + H + 0.18, oc = sd * (half - 0.03);
      newels++;
      // the pigna's axis, and four points inside the 0.34 x 0.38 m rim but clear of the 0.2 m diamond-set seat
      for (const [ds, dof] of [[0, 0], [-0.14, -0.16], [0.14, -0.16], [0.14, 0.16], [-0.14, 0.16]]) {
        const [x, z] = point(s + ds, oc + dof), hits = drop(x, z), where = `newel ${k}/${sd} (${ds}, ${dof})`;
        expect(hits.length, where).toBeGreaterThan(0);
        // the first face a downward ray meets is the head or the bronze on it, never the deck below
        expect(hits[0].y, where).toBeGreaterThan(top - 0.02);
        // and a solid upward-facing limestone cap closes the head at `top`, under the pigna too
        expect(hits.some(h => Math.abs(h.y - top) < 0.01 && h.ny > 0.99), where).toBe(true);
        if (ds) expect(Math.abs(hits[0].y - top), where).toBeLessThan(0.01);
      }
    }
    expect(newels).toBe(56);
  });

  it("P4-05: dresses the Acropolis' western forecourt with a basalt runner, a gnomon basin and two moss parterres, >= 65% open stone", async () => {
    const plinths = w.civic.map(c => box([c.position[0], c.position[2]], c.rotationY, c.footprint[0] + 4, c.footprint[1] + 4));
    const rectOf = ([x0, z0, x1, z1]: number[]): Array<[number, number]> => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    const { c, size } = FORECOURT.basin, basin = [c[0] - size / 2, c[1] - size / 2, c[0] + size / 2, c[1] + size / 2];
    const pieces = [...FORECOURT.runner, basin, ...FORECOURT.parterres];
    for (const r of pieces) for (const q of plinths) expect(polygonGap(rectOf(r), q), `forecourt ${r} vs a plinth`).toBeGreaterThanOrEqual(1);
    // the court's dressing leaves at least 65% of it open paving
    const area = ([x0, z0, x1, z1]: number[]) => (x1 - x0) * (z1 - z0), court = FORECOURT.court;
    expect(1 - [basin, ...FORECOURT.parterres].reduce((a, r) => a + area(r), 0) / area(court)).toBeGreaterThanOrEqual(0.65);
    for (const r of [basin, ...FORECOURT.parterres]) expect(r[0] >= court[0] && r[1] >= court[1] && r[2] <= court[2] && r[3] <= court[3], `${r} in the court`).toBe(true);
    // the runner climbs from the lower stair's head to the Pylon's axis and through its gate to the grand stair's foot
    const [, ns] = FORECOURT.runner, ew = FORECOURT.runner[1];
    expect(ns[1] < -78 && ns[3] >= -78).toBe(true);
    expect(ew[2]).toBeGreaterThanOrEqual(109);
    expect(Math.max(Math.abs(ew[1] + 78), Math.abs(ew[3] + 78)) + 1).toBeLessThanOrEqual(7);
    // the gnomon stands at the basin's centre on its dial island, carved ornament over the terrace's own paving
    const down = (x: number, z: number) => 300 - raycastOcclusionBVH(bvh, x, 300, z, 0, -1, 0, 320)!.distance;
    expect(down(c[0], c[1])).toBeCloseTo(20, 1);
    expect(FORECOURT.gnomon.apex).toBeGreaterThan(FORECOURT.gnomon.top);
    expect(FORECOURT.gnomon.top - FORECOURT.dial.top).toBeGreaterThan(2.5);
    const orn = await cellTris("archipelago-east", "archipelago-east_ornament");
    let apex = -Infinity;
    for (let i = 0; i < orn.length; i += 3) if (Math.hypot(orn[i] - c[0], orn[i + 2] - c[1]) < 0.05) apex = Math.max(apex, orn[i + 1]);
    expect(apex).toBeCloseTo(FORECOURT.gnomon.apex, 2);
    const east = await cellColours("archipelago-east", "archipelago-east_ornament");
    // bronze: the brass and lit brass pigments
    expect(east.some(({ p, hex }) => Math.hypot(p.x - c[0], p.z - c[1]) < 0.3 && p.y > 21 && (near255(hex, "#c9a056") || near255(hex, "#d8b36a")))).toBe(true);
  });

  it("P4-07: leans the cove's crescent, crowns its horns with boulders and plants two rocky pine pockets clear of the memorial", async () => {
    // a low-order lean: the north arm fuller, broader and higher, the bay's axis (psi 0) where it was
    expect(Math.abs(coveLean(0))).toBeLessThan(1e-9);
    expect(coveLean(1.2) - coveLean(-1.2)).toBeGreaterThan(3);
    expect(COVE_LEAN.shore[0]).toBeLessThanOrEqual(3);
    // the horn boulders crown both bluff jaws, solid
    const ground = coveGround();
    const horns = COVE_BOULDERS.filter(([psi]) => Math.abs(psi) > 1.85);
    expect(horns.filter(([psi]) => psi > 0)).toHaveLength(1);
    expect(horns.filter(([psi]) => psi < 0)).toHaveLength(1);
    // (the shipped BVH quantises its triangles: within the parity gate's poke allowance of the cove's own mesh)
    for (const { c } of coveBoulders()) {
      const hit = raycastOcclusionBVH(bvh, c[0], 60, c[1], 0, -1, 0, 80);
      expect(hit, `boulder at ${c}`).toBeTruthy();
      expect(Math.abs(60 - hit!.distance - ground.at(c[0], c[1])), `boulder at ${c}`).toBeLessThan(0.45);
    }
    // the pockets: off the memorial arc, the warden's hut, the props and every wreck, each with its knot of pines
    const flora = readFlora(await readFile(join(pub, FLORA_FILE))).buckets.flat();
    const cove = w.zones.wreckCove! as unknown as { memorialArc: Array<{ position: number[] }>; props: Array<{ kind: string; position: number[] }>; slots: Array<{ id: string; position: number[] }> };
    for (const [psi, d, r] of COVE_PINE_POCKETS) {
      const [px, pz] = coveAt(psi, d);
      for (const a of cove.memorialArc) expect(Math.hypot(a.position[0] - px, a.position[2] - pz)).toBeGreaterThan(r + 4);
      for (const q of [...cove.props, ...cove.slots]) expect(Math.hypot(q.position[0] - px, q.position[2] - pz), `pocket ${psi} vs ${"kind" in q ? q.kind : q.id}`).toBeGreaterThan(r + 4);
      const pines = flora.filter(t => Math.hypot(t.x - px, t.z - pz) < r);
      expect(pines.length, `pines in the pocket at ${psi}`).toBeGreaterThanOrEqual(2);
      expect(pines.length).toBeLessThanOrEqual(POCKET_PINES + 1);
      for (const t of pines) expect(t.y).toBeGreaterThan(COVE_POCKET_Y);
    }
  });

  it("P4-04: benches Ortygia, terraces Polygon in <= 2.4 m polygonal courses and climbs every office's stair to its monument", async () => {
    expect(ORTYGIA_BENCH.cliff).toBeCloseTo(0.925, 6);
    expect(POLY_TERRACE.riser).toBeLessThanOrEqual(2.4);
    expect(CLEAVE.lo).toBeGreaterThanOrEqual(0.04);
    expect(CLEAVE.hi).toBeLessThanOrEqual(0.55);
    const down = (t: OcclusionBVH, x: number, z: number) => { const h = raycastOcclusionBVH(t, x, 300, z, 0, -1, 0, 320); return h ? 300 - h.distance : -Infinity; };
    // Polygon: walking out from the plaza away from the office, the ground falls over flat treads in risers (runs of
    // > 3 m/m) of at most 2.4 m (plus the BVH's quantisation), at least three of them over 1.6 m
    const poly = w.archipelago.portMonuments!.find(m => m.slug === "polygon")!, office = w.civic.find(c => c.id === "harbour-office-polygon")!;
    const away = Math.atan2(poly.position[2] - office.position[2], poly.position[0] - office.position[0]);
    let tall = 0;
    for (const da of [-0.5, 0, 0.5]) {
      let last = NaN, riser = 0, steps = 0;
      for (let r = 14; r < 40; r += 0.1) {
        const y = down(bvh, poly.position[0] + r * Math.cos(away + da), poly.position[2] + r * Math.sin(away + da));
        if (!(y > 3)) break;
        if (last - y > 0.3) riser += last - y;
        else {
          expect(riser, `Polygon riser before ${r.toFixed(1)} m`).toBeLessThanOrEqual(POLY_TERRACE.riser + 0.35);
          if (riser > 1.6) steps++;
          riser = 0;
        }
        last = y;
      }
      tall = Math.max(tall, steps);
    }
    expect(tall).toBeGreaterThanOrEqual(3);
    // every outer office's processional stair: treads all the way from the office's foot to the plaza's top course,
    // never under the visible ground
    const orn = await cellTris("archipelago-outer", "archipelago-outer_ornament");
    for (const p of w.archipelago.portMonuments!) {
      const island = w.islands.find(i => i.chain === p.chain)!, off = w.civic.find(c => c.kind === "harbour-office:" + island.id.slice(7))!;
      const { L, at } = plazaStairPath(off, p);
      expect(L, p.chain).toBeGreaterThan(5);
      let hits = 0;
      for (let k = 1; k < 10; k++) {
        const [x, z] = at(L * k / 10, 0.4), skin = down(seen, x, z);
        let tread = -Infinity;
        for (let i = 0; i < orn.length; i += 9) {
          const ys = [orn[i + 1], orn[i + 4], orn[i + 7]];
          if (Math.max(...ys) - Math.min(...ys) > 0.01) continue;
          const xs = [orn[i], orn[i + 3], orn[i + 6]], zs = [orn[i + 2], orn[i + 5], orn[i + 8]];
          const d = (xs[1] - xs[0]) * (zs[2] - zs[0]) - (xs[2] - xs[0]) * (zs[1] - zs[0]);
          if (Math.abs(d) < 1e-9) continue;
          const l1 = ((xs[1] - x) * (zs[2] - z) - (xs[2] - x) * (zs[1] - z)) / d, l2 = ((xs[2] - x) * (zs[0] - z) - (xs[0] - x) * (zs[2] - z)) / d;
          if (l1 >= -1e-6 && l2 >= -1e-6 && l1 + l2 <= 1 + 1e-6) tread = Math.max(tread, ys[0]);
        }
        if (tread > -Infinity) { hits++; expect(tread, `${p.chain} stair at ${k}/10`).toBeGreaterThanOrEqual(skin - 0.12); }
      }
      expect(hits, p.chain).toBeGreaterThanOrEqual(7);
    }
  });

  it("P2-12: raises a Mediterranean herm-pillar beacon (no cloth) with one hooded amber lantern on every port seat but Hyperliquid's", async () => {
    const masts = bannerMasts(w);
    expect(masts.map(m => m.chain).sort()).toEqual(ports.map(p => p.chain).sort());
    expect(MAST_HEIGHT).toBe(14);
    expect([...RETIRED_MASTS]).toEqual(["Hyperliquid L1"]);
    const ornament: Float32Array[] = [], emissive: Float32Array[] = [];
    for (const cell of ["archipelago-east", "archipelago-outer"]) {
      ornament.push(await cellTris(cell, cell + "_ornament"));
      emissive.push(await cellTris(cell, cell + "_lantern_emissive"));
    }
    const near = (parts: Float32Array[], [x, z]: [number, number], r: number) => {
      let top = -Infinity, count = 0;
      for (const t of parts) for (let i = 0; i < t.length; i += 3) if (Math.hypot(t[i] - x, t[i + 2] - z) < r) { top = Math.max(top, t[i + 1]); count++; }
      return { top, count };
    };
    for (const m of masts) {
      expect(isAlarmScarlet(m.cloth), m.chain).toBe(false);
      expect(coastDistance(coast, ...m.position)).toBeLessThan(-3);
      const ground = raycastOcclusionBVH(bvh, m.position[0], 200, m.position[1], 0, -1, 0, 260)!;
      const y = 200 - ground.distance, mast = near(ornament, m.position, 1.2), lamp = near(emissive, m.position, 0.5);
      if (RETIRED_MASTS.has(m.chain)) {
        // the blank teal slab beside Hyperliquid's office is gone: nothing stands on the seat
        expect(near(ornament, m.position, 3.5).count, m.chain).toBe(0);
        expect(lamp.count, m.chain).toBe(0);
        continue;
      }
      expect(mast.top - y, m.chain).toBeGreaterThanOrEqual(MAST_HEIGHT);
      expect(mast.top - y, m.chain).toBeLessThan(MAST_HEIGHT + 0.5);
      // exactly one tiny lantern box (5 faces, 10 triangles) under the bronze hood, near the head
      expect(lamp.count, m.chain).toBe(30);
      expect(lamp.top - y).toBeGreaterThan(MAST_HEIGHT - 1.5);
      expect(lamp.top).toBeLessThan(mast.top);
      // no cloth or cross-yard: nothing of the beacon reaches past its ashlar footing's half-diagonal (1.84 m)
      expect(near(ornament, m.position, 3.5).count, m.chain).toBe(near(ornament, m.position, 1.9).count);
    }
    expect(result.bannerMasts).toBe(8);
    // Alexandria's twin 16 m limestone-and-gilt obelisks frame the grand marina's arm-0 mouth
    const eth = marinas()[0];
    for (const u of [-8.5, 8.5]) {
      const p = eth.frame.at(u, -5.5), ground = 200 - raycastOcclusionBVH(bvh, p[0], 200, p[1], 0, -1, 0, 260)!.distance;
      expect(near(ornament, p, 1.5).top - ground).toBeCloseTo(OBELISK_HEIGHT, 1);
    }
  });

  it("keeps every port palette, mineral stone and banner cloth outside the One Scarlet alarm band", () => {
    const pigments = [...Object.values(PORT_PALETTE).flatMap(p => Object.values(p)), ...Object.values(BANNER_CLOTH)];
    expect(Object.keys(PORT_PALETTE)).toHaveLength(8);
    for (const c of pigments) expect(isAlarmScarlet(c), c).toBe(false);
    // the named mineral signatures of the brief
    const named = { "carthage-cothon": ["#9e6b58", "#7d4d3f"], "rhodes-mandraki": ["#d9be8c", "#b89862"], "thera-caldera": ["#efeae0", "#224d73"],
      "canopus-canal": ["#cfc8be"], "zakros-minoan": ["#d4b06a", "#a68246"], "samothrace-obelisk": ["#7a7888", "#555566"],
      "ortygia-bastion": ["#2e3740", "#dfd5c0"] } as const;
    for (const [arch, hexes] of Object.entries(named))
      for (const hex of hexes) expect(Object.values(PORT_PALETTE[arch as keyof typeof PORT_PALETTE]), arch).toContain(hex);
    expect(checkPortPigments()).toBe(pigments.length);
    expect(() => checkColor(ALARM_SCARLET_BAND.canonicalHex)).toThrow(/scarlet/i);
  });

  it("stages the Far Ports as three staggered anchorages with open water between them", () => {
    const far = result.farPorts;
    expect(far.open).toBeGreaterThanOrEqual(FAR_OPEN_MIN);
    expect(far.coves).toHaveLength(3);
    expect(far.coves.reduce((a, b) => a + b, 0)).toBe(result.totals.far);
    // the old ruler-straight ticker-tape fails
    const tape = structuredClone(w), slots = tape.zones.farPorts!.rows.flatMap(r => r.slots);
    slots.forEach((p, i) => { p[0] = -180 + 380 * i / (slots.length - 1); p[2] = -500 - 12 * (i % 3); });
    expect(() => checkFarPorts(tape)).toThrow(/Far Ports/);
  });
});

function pointInZone(poly: Array<[number, number]>, [x, z]: [number, number]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/**
 * First open-land terrace edge (outside civic footprints and plazas) on a coarse scan: [x, z, a face height its centre
 * ground sample misses by >= FLORA_SEAT, the upper face height].
 */
function findTerraceEdge(bvh: OcclusionBVH, w: World, coast: CoastGrid): [number, number, number, number] | null {
  const ground = (x: number, z: number) => { const h = raycastOcclusionBVH(bvh, x, 300, z, 0, -1, 0, 320); return h ? 300 - h.distance : -Infinity; };
  const civic = w.civic.map(p => [p.position[0], p.position[2], Math.hypot(p.footprint[0], p.footprint[1]) + 4] as const);
  for (let x = -400.37; x < 400; x += 1.13) for (let z = -400.61; z < 400; z += 1.13) {
    const fx = Math.fround(x), fz = Math.fround(z);
    if (coastDistance(coast, fx, fz) > -3) continue;
    if (civic.some(([cx, cz, r]) => Math.hypot(fx - cx, fz - cz) < r)) continue;
    if ((w.archipelago.portMonuments ?? []).some(m => Math.hypot(fx - m.position[0], fz - m.position[2]) < 40)) continue;
    if (!near(bvh, fx, fz)) continue;
    const ys = [-0.06, 0.06].flatMap(d => [ground(fx + d, fz), ground(fx, fz + d)]);
    if (ys.some(y => !Number.isFinite(y) || y < 1.5)) continue;
    const top = Math.max(...ys), centre = ground(fx, fz);
    const face = ys.find(y => Math.abs(centre - y) >= 0.8 && Math.abs(Math.fround(y) - y) < 1e-3);
    if (face === undefined) continue;
    return [fx, fz, Math.fround(face), top];
  }
  return null;
}

function expectDecreeEnvelopes(ranked: typeof COVE_RANKED, ranks: typeof DECREE_RANKS, families: typeof familiesFor) {
  const expected = new Set<number>();
  ranked.forEach((coin, i) => {
    const rank = i + 1, decree = causeFamily(coin) === "decree";
    if (decree) expected.add(rank);
    expect(families(rank).includes("decree"), coin.id).toBe(rank <= TAIL_RANK || decree);
  });
  expect(expected.size).toBeGreaterThan(0);
  expect(ranks).toEqual(expected);
  expect(ranked.filter(d => isHero(d.peakMcap)).length).toBeLessThanOrEqual(HERO_SLOTS);
}

describe("Wreck Cove as the register grows", () => {
  afterEach(() => {
    vi.doUnmock("../../../shared/data/dead-stablecoins.json");
    vi.resetModules();
  });

  it.each([9, 15, 25])("packs and validates the register with %i extra non-decree rows", async (growth) => {
    const size = COVE_REGISTER.length + growth;
    const rows = (await import("../../../shared/data/dead-stablecoins.json")).default as unknown as Array<{ id: string; symbol: string; peakMcap: number }>;
    const template = rows.reduce((a, b) => (b.peakMcap > 0 && b.peakMcap < (a.peakMcap || Infinity) ? b : a));
    // the newly dead arrive at every size a $1B hero is not, so they rank among the old ones too
    const extra = Array.from({ length: growth }, (_, i) => ({ ...structuredClone(template), id: `synthetic-${i}`, symbol: `SYN${i}`, causeOfDeath: "abandoned", peakMcap: 10 ** (4 + (i % 5)) }));
    vi.resetModules();
    vi.doMock("../../../shared/data/dead-stablecoins.json", () => ({ default: [...rows, ...extra] }));
    const grown = await import("./cove"), { buildWorld: build } = await import("./world"), { checkWreckCove: check } = await import("./validate");
    expect(grown.COVE_REGISTER).toHaveLength(size);
    expect(grown.COVE_SLOTS).toBe(size);
    expectDecreeEnvelopes(grown.COVE_RANKED, grown.DECREE_RANKS, grown.familiesFor);
    expect(grown.DECREE_RANKS.size).toBe(DECREE_RANKS.size);
    expect(grown.DECREE_RANKS).not.toEqual(DECREE_RANKS);
    const world = build(), report = check(world as World);
    expect(report.slots).toBe(size);
    expect(report.boards).toBe(size);
    expect(report.sand + report.water).toBe(size);
    expect(report.sandLow).toBeGreaterThanOrEqual(-1);
    expect(report.boardLow).toBeGreaterThanOrEqual(BOARD_CLEAR);
    expect(report.lampLow).toBeGreaterThanOrEqual(LAMP_CLEAR);
    expect(report.tightest).toBeGreaterThanOrEqual(COVE_GAP - 0.02);
  }, 60_000);
});

describe("compiler contracts", () => {
  it("publishes exactly the outputs the closure excludes from its own hash", async () => {
    const source = await readFile(join(root, "scripts/harbour/archipelago/closure.mjs"), "utf8");
    const listed = source.match(/COMPILER_OUTPUTS = new Set\(\[([^\]]+)\]\)/)![1].match(/"[^"]+"/g)!.map(s => s.slice(1, -1));
    expect([...targets].sort()).toEqual(listed.sort());
  });

  it("refuses a layout whose runtime URLs are not the installed files", () => {
    expect(() => checkRuntimeUrls(w)).not.toThrow();
    const none = structuredClone(w); none.archipelago.cells = [];
    expect(() => checkRuntimeUrls(none)).toThrow(/cell list/);
    const short = structuredClone(w); short.archipelago.cells.pop();
    expect(() => checkRuntimeUrls(short)).toThrow(/cell list/);
    const sdf = structuredClone(w); sdf.sea.sdf = "/harbour/other.webp";
    expect(() => checkRuntimeUrls(sdf)).toThrow(/sea SDF/);
  });

  it("clips land west and east of the raster instead of wrapping it round the row", () => {
    const at = (x0: number, x1: number) => raster([{ outer: [[x0, -200], [x1, -200], [x1, 200], [x0, 200]], holes: [] }], 64).reduce((a, v) => a + v, 0);
    expect(at(-5000, -4000)).toBe(0);
    expect(at(4000, 5000)).toBe(0);
    expect(at(-5000, 5000)).toBeGreaterThan(0);
    expect(at(-5000, 0)).toBe(at(0, 5000));
  });

  it("builds every world from scratch: an edited one never leaks into the next", () => {
    const a = buildWorld(), before = structuredClone(a);
    for (const pier of a.piers) pier.berths.length = 0;
    for (const island of a.islands) for (const l of island.land) for (const p of l.outer) p[0] += 99;
    a.camera.presets.passage.target[0] += 99;
    a.archipelago.cells.length = 0;
    expect(buildWorld()).toEqual(before);
  });

  it("measures concave rings, and keeps the forecourt off the plinths", () => {
    const ell: Array<[number, number]> = [[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10]];
    expect(polygonGap(ell, [[1, 8]])).toBe(-1); // in the arm
    expect(polygonGap(ell, [[8, 8]])).toBeCloseTo(6, 9); // in the notch
    expect(checkForecourt(w)).toBeGreaterThanOrEqual(1);
    const crowded = structuredClone(w), [x0, z0, x1, z1] = FORECOURT.parterres[0];
    crowded.civic[0].position = [(x0 + x1) / 2, crowded.civic[0].position[1], (z0 + z1) / 2];
    expect(() => checkForecourt(crowded)).toThrow(/clips/);
  });
});

describe("Wreck Cove (Wave 2)", () => {
  type WreckCoveZone = NonNullable<World["zones"]["wreckCove"]> & { memorialArc: Array<{ rank: number; position: [number, number, number]; headingRad: number }>; props: CoveProp[]; bay: Array<[number, number]> };
  let cove: WreckCoveZone;
  let slots: CoveSlotSpec[];
  beforeAll(() => {
    cove = w.zones.wreckCove! as WreckCoveZone;
    slots = cove.slots as CoveSlotSpec[];
  });

  it("raises a basalt horseshoe headland in archipelago-west, its bay opening east", () => {
    const island = w.islands.find((i) => i.id === "wreck-cove")!;
    expect(island.cellIds).toEqual(["archipelago-west"]);
    expect(island.chain).toBeNull();
    expect(island.land[0].outer).toEqual(coveOutline());
    // the mouth (due east of the centre) is open water; the back of the bay (west) is land
    expect(island.land[0].outer.length).toBeGreaterThan(60);
    expect(island.land.length).toBeGreaterThanOrEqual(5); // its sea stacks
    const g = coveGround();
    expect(g.at(COVE.center[0] + COVE.rIn + 30, COVE.center[1])).toBeLessThan(-3); // the mouth
    expect(g.at(COVE.center[0] - COVE.rIn - 5, COVE.center[1])).toBeGreaterThan(0.3); // the strand
    expect(g.at(COVE.center[0] - COVE.rIn + 20, COVE.center[1])).toBeCloseTo(-1.5, 1); // the shelf
    expect(w.labels.find((l) => l.id === "wreck-cove")!.anchor[0]).toBeGreaterThan(COVE.center[0] + COVE.rIn * 0.5);
  });

  it("authors a ranked slot for every one of the merged dead + frozen register, the 20-post memorial and the cove's props, every one apart", () => {
    expect(COVE_SLOTS).toBe(Math.max(COVE_SLOTS_MIN, COVE_REGISTER.length));
    expect(COVE_RANKED.filter((d) => isHero(d.peakMcap)).map((d) => d.symbol)).toEqual(["BUSD", "UST", "MIM", "FEI", "USDN"]);
    expectDecreeEnvelopes(COVE_RANKED, DECREE_RANKS, familiesFor);
    expect(slots.length).toBe(COVE_SLOTS);
    expect(slots.length).toBeGreaterThanOrEqual(COVE_REGISTER.length);
    expect(slots.filter((s) => s.kit === "wreck_great_hulk").map((s) => s.rank)).toEqual([1, 2, 3, 4]);
    expect(slots.find((s) => s.rank === 5)?.kit).toBe("wreck_merchant_sunk"); // fifth hero (USDN) slot
    expect(COVE_RANKED[2].symbol).toBe("MIM"); // the frozen hero takes rank 3
    for (const rank of [116, 122, 128, 134]) {
      const slot = slots.find((s) => s.rank === rank);
      expect(slot?.kit, `rank ${rank}`).toBe("wreck_dinghy");
      expect(slot?.scale, `rank ${rank}`).toBe(0.58);
    }
    expect(COVE_REGISTER.filter((d) => isHero(d.peakMcap))).toHaveLength(5);
    expect(cove.memorialArc).toHaveLength(COVE_POSTS);
    expect(cove.props.map((p) => p.kind).sort()).toEqual([
      "wreck_cove_anchor", "wreck_cove_bell", "wreck_cove_driftwood", "wreck_cove_driftwood", "wreck_cove_driftwood", "wreck_cove_flotsam", "wreck_cove_flotsam", "wreck_cove_gull_perches",
      "wreck_cove_lifeboat_station", "wreck_cove_lobster_pots", "wreck_cove_pennants", "wreck_cove_pennants", "wreck_cove_tidepool", "wreck_cove_warden_hut",
    ]);
    const report = result.wreckCove;
    expect(report.slots).toBe(slots.length);
    expect(report.sand + report.water).toBe(slots.length);
    expect(report.sand).toBe(slots.filter((s) => s.sits === "sand").length);
    expect(report.sand).toBeGreaterThanOrEqual(30);
    expect(report.heroes).toBe(5);
    expect(report.boards).toBe(COVE_REGISTER.length);
    expect(report.tightest).toBeGreaterThanOrEqual(COVE_GAP - 0.02);
    expect(report.sandLow).toBeGreaterThanOrEqual(-1);
    expect(report.fairway).toBeGreaterThan(6);
  });

  it("rejects a sunk sand wreck, a low memorial post and two wrecks on each other", () => {
    const sunk = structuredClone(w), s = sunk.zones.wreckCove!.slots.find((q) => (q as CoveSlotSpec).sits === "sand")!;
    s.position = [COVE.center[0], 0, COVE.center[1]]; // the deep middle of the bay
    expect(() => checkWreckCove(sunk)).toThrow();
    const low = structuredClone(w);
    (low.zones.wreckCove as typeof cove).memorialArc[0].position[1] = 0.4;
    expect(() => checkWreckCove(low)).toThrow(/Memorial post/);
    const piled = structuredClone(w), [a, b] = piled.zones.wreckCove!.slots;
    b.position = [...a.position];
    expect(() => checkWreckCove(piled)).toThrow(/lies on/);
    expect(slotFootprint(slots[0]).length).toBe(4);
    expect(propFootprint(cove.props[0]).length).toBe(4);
  });

  it("stands every wreck's own epitaph board and lantern above the ground (Gate 2: the buried BEAN board)", () => {
    const ground = coveGround(), g = (x: number, z: number) => { const y = ground.at(x, z); return y === -Infinity ? -8 : y; };
    // Wave 2 shipped rank 41 (BEAN) here: her keel rested, but her post stood into the strand's rise, its board
    // centre ~0.5 m and its lantern under the ground (her Wave 2 point carried out with the P4-07 lean of the shore, so
    // she keeps her place on the strand)
    const [psi] = coveFrame([-473.65, -155.66]), [ux, uz] = dirAt(psi), bx = -473.65 + ux * coveLean(psi), bz = -155.66 + uz * coveLean(psi);
    const bean: CoveSlotSpec = { id: "wreck-41", class: "boat", position: [bx, -0.71, bz], headingRad: -3.1, rank: 41, kit: "wreck_skiff", scale: 0.58, sits: "sand" };
    expect(slotPostMargin(g, bean)).toBeLessThan(-1);
    const sc = 0.58 * 1.15, y = pieceY(g, "wreck_skiff", bx, bz, -3.1, sc, false), pose = epitaphPose("wreck_skiff", sc, bx, y, bz, -3.1)!;
    expect(pose.lamp[1]).toBeLessThan(g(pose.lamp[0], pose.lamp[2]));
    expect(pose.board.filter(([x, by, z]) => by < g(x, z)).length).toBeGreaterThanOrEqual(3);
    // the post is the kit's: its lantern where the manifest puts it (glTF +x along the heading, +z to its front)
    const skiff = kitManifest.wreck_kit.items.find((i) => i.id === "wreck_skiff")!, light = skiff.nodes!.find((n) => n.name === "epitaph_light")!.origin;
    const post = skiff.nodes!.find((n) => n.name === "epitaph")!.origin, at = epitaphPose("wreck_skiff", 1, 0, 0, 0, Math.PI / 2)!; // kit +x -> world +x, +z -> +z
    expect(at.lamp[0]).toBeCloseTo(post[0] + light[0], 5);
    expect(at.lamp[1]).toBeCloseTo(light[1], 5);
    expect(at.lamp[2]).toBeCloseTo(post[2] + light[2], 5);
    // the composer kept every slot's posts clear, and the validator holds the whole shipped register to it
    for (const s of slots) expect(slotPostMargin(g, s), s.id).toBeGreaterThanOrEqual(0);
    const posts = registerPosts(slots, cove.memorialArc);
    expect(posts).toHaveLength(COVE_REGISTER.length);
    expect(posts.find((p) => p.id === "bean-bean-2024-05")).toBeDefined();
    const report = result.wreckCove;
    expect(report.boards).toBe(COVE_REGISTER.length);
    expect(report.boardLow).toBeGreaterThanOrEqual(BOARD_CLEAR);
    expect(report.lampLow).toBeGreaterThanOrEqual(LAMP_CLEAR);
    // the lean carried the strand out under wreck-38, so turn the dinghy that now lies at BEAN's Wave 2 berth to her
    // Wave 2 heading instead: the validator refuses it
    const buried = structuredClone(w), list = buried.zones.wreckCove!.slots as CoveSlotSpec[];
    const berth = list.findIndex((s) => s.kit === "wreck_dinghy" && Math.hypot(s.position[0] - bx, s.position[2] - bz) < 7);
    expect(berth).toBeGreaterThanOrEqual(0);
    list[berth] = { ...list[berth], headingRad: -3.1 };
    expect(() => checkWreckCove(buried)).toThrow(new RegExp(`${list[berth].id} buries its epitaph post`));
  });

  it("makes the sea stacks solid (BVH, CoveGround) and keeps them inside the cove's zone", async () => {
    const ground = coveGround();
    const solid: number[] = [], relief: number[] = [];
    coveMesh((b, a, q, c) => (b === "solid" ? solid : relief).push(...a, ...q, ...c));
    // the western pair off the outer cliffs, where Wave 2's camera and picks went through 8 m of rock
    for (const [x, z] of [[-612, -149], [-629, 4]] as Array<[number, number]>) {
      const k = COVE_STACKS.findIndex(([psi, d]) => Math.hypot(coveAt(psi, d)[0] - x, coveAt(psi, d)[1] - z) < 3);
      expect(k, `stack at ${x},${z}`).toBeGreaterThanOrEqual(0);
      const hit = raycastOcclusionBVH(bvh, x, 60, z, 0, -1, 0, 80);
      expect(hit, `BVH at ${x},${z}`).toBeTruthy();
      expect(60 - hit!.distance).toBeGreaterThan(0.75 * COVE_STACKS[k][3]);
      expect(ground.at(x, z)).toBeCloseTo(60 - hit!.distance, 1);
      // a sideways camera sweep at half height meets the rock
      const side = raycastOcclusionBVH(bvh, x - 40, COVE_STACKS[k][3] / 2, z, 1, 0, 0, 80);
      expect(side && side.distance < 40).toBe(true);
      expect(pointInZone(cove.polygon, [x, z]), `zone at ${x},${z}`).toBe(true);
    }
    for (let k = 0; k < COVE_STACKS.length; k++) {
      const { toe, crest, apex } = coveStackRings(k);
      for (const p of [...toe, ...crest, apex]) expect(pointInZone(cove.polygon, [p[0], p[2]]), `stack ${k}`).toBe(true);
      expect(Math.min(...toe.map((p) => p[1]))).toBeGreaterThanOrEqual(-0.05); // the toe at the waterline
    }
    // the drowned skirts stay relief: nothing solid under the sea
    let badSolidY: number | null = null;
    for (let i = 1; i < solid.length; i += 3) if (!(solid[i] > -0.1)) { badSolidY = solid[i]; break; }
    expect(badSolidY).toBeNull();
    expect(relief.some((_, i) => i % 3 === 1 && relief[i] === -3.5)).toBe(true);
  });

  it("refuses an X-crossing fairway and an off-shelf water slot (ringGap, onShelf)", () => {
    // two segments crossing in an X, every endpoint 7 m from the other segment
    expect(ringGap([[-10, 0], [10, 0]], [[0, -10], [0, 10]], false, false)).toBe(0);
    expect(ringGap([[-10, 0], [10, 0]], [[0, 3], [0, 10]], false, false)).toBeCloseTo(3, 6);
    const ring: Array<[number, number]> = [[0, 0], [20, 0], [20, 20], [0, 20]];
    expect(ringGap(ring, [[-30, 10], [50, 10]], true, false)).toBe(0);
    const foot: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];
    expect(onShelf(() => -1.5, [0.5, 0, 0.5], foot)).toBe(true);
    expect(onShelf(() => -Infinity, [0.5, 0, 0.5], foot)).toBe(false); // off the cove's mesh
    expect(onShelf(() => SHELF_FLOOR - 2, [0.5, 0, 0.5], foot)).toBe(false); // the old -8 stand-in
    expect(onShelf((x) => (x > 0.9 ? -Infinity : -1.5), [0.5, 0, 0.5], foot)).toBe(false); // a corner off it
    // in the world: a water slot moved off the cove's mesh, out into the open sea west of the cliffs
    const off = structuredClone(w), s = (off.zones.wreckCove!.slots as CoveSlotSpec[]).find((q) => q.sits === "water")!;
    s.position = [-900, 0, -55];
    expect(() => checkWreckCove(off)).toThrow();
  });

  it("measures every wreck kit's plan bounds as the shipped GLBs have them (KIT_PLAN is current)", async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
    for (const it of kitManifest.wreck_kit.items) {
      const doc = await io.read(join(root, "public/harbour/kit", it.file));
      const { min, max } = getBounds(doc.getRoot().listScenes()[0]);
      const plan = KIT_PLAN[it.id];
      expect(plan, it.id).toBeDefined();
      for (const [k, v] of [min[0], max[0], min[2], max[2]].entries()) expect(Math.abs(v - plan[k]), `${it.id}[${k}]`).toBeLessThan(0.02);
    }
  });
});

describe("Mesher.bandStrided", () => {
  /** n stations (a multiple of 4) round a 12 m square, corners first, at height y, shifted dx along x. */
  const square = (n: number, y: number, dx = 0) => Array.from({ length: n }, (_, i): [number, number, number] => {
    const side = Math.floor(i / (n / 4)), f = (i % (n / 4)) / (n / 4);
    const c = [[-6, -6], [6, -6], [6, 6], [-6, 6]], [ax, az] = c[side], [bx, bz] = c[(side + 1) % 4];
    return [ax + (bx - ax) * f + dx, y, az + (bz - az) * f];
  });
  // lo at 0 m, hi 3 m up and 4 m along x: every (loI, loJ, hiI, hiJ) quad has a 3 m rise over a 4 m run
  for (const [nLo, nHi] of [[4, 4], [8, 8], [12, 4], [4, 12]]) it(`passes (loI, loJ, hiI, hiJ) for ${nLo}:${nHi} stations`, () => {
    const m = new Mesher().begin(0, "terrain"), lo = square(nLo, 0), hi = square(nHi, 3, 4), seen: number[] = [];
    m.bandStrided(lo, hi, (loI, loJ, hiI, hiJ, i) => {
      const rise = (hiI[1] + hiJ[1] - loI[1] - loJ[1]) / 2, run = Math.hypot(hiI[0] - loI[0], hiI[2] - loI[2]);
      expect([loI[1], loJ[1], hiI[1], hiJ[1]]).toEqual([0, 0, 3, 3]);
      expect(rise).toBeCloseTo(3, 9);
      expect(run).toBeCloseTo(4, 9);
      // the J stations follow the I stations round the ring (one dense station on)
      expect(Math.hypot(loJ[0] - loI[0], loJ[2] - loI[2])).toBeCloseTo(48 / Math.max(nLo, nHi), 9);
      expect(Math.hypot(hiJ[0] - hiI[0], hiJ[2] - hiI[2])).toBeCloseTo(48 / Math.max(nLo, nHi), 9);
      seen.push(i);
      return "#808080";
    });
    expect(new Set(seen).size).toBe(Math.max(nLo, nHi));
  });
});

describe("compiler closure and toolchain fingerprint", () => {
  it("routes toolchain pins to the world lane and hashes tsconfig/.node-version but not the whole lockfile", async () => {
    for (const file of [".node-version", ".github/actions/setup-workspace/action.yml", "package-lock.json"])
      expect(await isWorldAffected([file]), file).toBe(true);
    const closure = await compilerClosure();
    expect(closure).toContain("tsconfig.json");
    expect(closure).toContain(".node-version");
    expect(closure).not.toContain("package-lock.json");
  });

  it("keeps the renderer out of the compiler closure: only the pure codecs cross from the runtime", async () => {
    const closure = await compilerClosure(), pkgs = await compilerPackages();
    expect(closure).toEqual(expect.arrayContaining(["src/harbour/world/hbvg-codec.ts", "src/harbour/world/hbgc-codec.ts"]));
    expect(closure.length).toBeLessThanOrEqual(55);
    expect(closure.filter(p => /^src\/harbour\/(sky|ocean\/shaders|weather|beam)\/|-system\.ts$|^data\/logos\.json$/.test(p))).toEqual([]);
    // the fleet's pure tables (wreck forms and the hull variants they read) are real compiler inputs; its renderer is not
    expect(closure.filter(p => p.startsWith("src/harbour/fleet/")))
      .toEqual(["titans.ts", "variants.ts", "wreck-forms.ts"].map(f => "src/harbour/fleet/" + f));
    expect(pkgs.filter(p => p === "postprocessing" || p.startsWith("virtual:"))).toEqual([]);
    // loaded through createRequire, so no import trace finds it
    expect(pkgs).toContain("gltf-validator");
  });

  it("fingerprints only the compiler's locked dependency graph", async () => {
    const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
    const pkgs = await compilerPackages();
    expect(pkgs).toEqual(expect.arrayContaining(["esbuild", "sharp", "three", "tsx"]));
    expect(pkgs.some(p => p.startsWith("node:") || p.includes("/examples"))).toBe(false);
    const base = fingerprintLockfile(lock, pkgs);
    const bump = (key: string) => {
      const doc = structuredClone(lock);
      expect(doc.packages[key], key).toBeDefined();
      doc.packages[key].version += "-bumped";
      doc.packages[key].integrity = "sha512-bumped";
      return fingerprintLockfile(doc, pkgs);
    };
    expect(bump("node_modules/eslint")).toBe(base);
    for (const key of ["node_modules/three", "node_modules/sharp", "node_modules/esbuild", "node_modules/gltf-validator"]) expect(bump(key), key).not.toBe(base);
    // a transitive dependency of a compiler package counts too
    const sharpDep = Object.keys(lock.packages["node_modules/sharp"].dependencies)[0];
    expect(bump("node_modules/" + sharpDep)).not.toBe(base);
    // a root package absent from the lockfile is recorded, never silently skipped
    expect(fingerprintLockfile(lock, [...pkgs, "not-a-locked-package"])).not.toBe(base);
  });
});
