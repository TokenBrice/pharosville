import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { Color, LinearSRGBColorSpace, PerspectiveCamera, Vector3 } from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { coastDistance, type CoastGrid } from "../../../src/harbour/sim/obstacles";
import { deserializeOcclusionBVH, raycastOcclusionBVH, serializeOcclusionBVH } from "../../../src/harbour/engine/bvh";
import { distanceTransform } from "../../../src/harbour/ocean/sea-sdf";
import { requiredClearance } from "../../../src/harbour/sim/bridges";
import civicKit from "../../../public/harbour/civic/manifest.json";
import { buildWorld, capacity, cells, kitFootprint, PHAROS_BASE, PHAROS_LANTERN, PHAROS_PLATEAU, PHAROS_Y, REEF_STACKS, TERRACE, type World } from "./world";
import { fairways, readCoast, SIZE } from "./sdf-gen";
import { bakeAO, FORUM, GLB_BUDGET, HERO_BEARINGS, HERO_SCALE, KINDS, LANTERN_GOLD, NIWAKI_BELLY, NIWAKI_DOME, NIWAKI_TRUNK, type AOBucket } from "./mesh-gen";
import {
  BVH_BUDGET, CANOPY_MIN, cellTriangles, checkBVH, checkCivic, checkColor, checkForum, checkLinearColor, checkReefStacks, checkWaterline, hullProfiles,
  navigation, readCell, REEF_CLEARANCE, reefStacks, WATERLINE_ASPECT, WATERLINE_HEADROOM, witness,
} from "./validate";
import { fitPresetToAspect, heroPoints } from "../../../src/harbour/layout/framing";
import { checkStage, compile, installStage, layout, manifest, root } from "./stage";

describe("Archipelago v3 offline compiler", () => {
  let tmp: string, stage: string, install: string, pub: string;
  let w: World, coast: CoastGrid, result: Awaited<ReturnType<typeof compile>>;
  beforeAll(async () => {
    const outputs = join(root, "outputs");
    await mkdir(outputs, { recursive: true });
    tmp = await mkdtemp(join(outputs, "world-test-"));
    stage = join(tmp, "stage");
    install = join(tmp, "installation");
    pub = join(stage, "public/harbour");
    await mkdir(join(install, "src/harbour/data"), { recursive: true });
    await writeFile(join(install, layout), "old layout");
    result = await compile(stage, install);
    w = JSON.parse(await readFile(join(stage, layout), "utf8"));
    coast = await readCoast(join(stage, "assets/harbour/sea-sdf.png"), w);
  });
  afterAll(async () => { if (tmp) await rm(tmp, { recursive: true, force: true }); });

  it("rebuilds byte-identical assets, seeds and manifests with timing outside the digest", async () => {
    const second = join(tmp, "second");
    const report = await compile(second, install);
    expect(report.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(report.digest).toBe(w.archipelago.digest);
    expect(await readFile(join(second, manifest), "utf8")).toEqual(await readFile(join(stage, manifest), "utf8"));
    for (const cell of cells)
      expect((await readFile(join(second, "public/harbour", cell + ".glb"))).equals(await readFile(join(pub, cell + ".glb")))).toBe(true);
    expect(result.buildMs).toBeGreaterThan(result.edtMs);
    expect(Math.min(result.edtMs, report.edtMs)).toBeLessThan(1000);
    expect(result.gltfErrors).toBe(0);
    console.log({ buildMs: result.buildMs, repeatMs: report.buildMs, edtMs: result.edtMs, bytes: result.bytes, bvh: result.bvhBytes, kinds: result.kinds });
    await writeFile(join(second, "public/harbour/occlusion.bvh"), "tamper");
    await expect(checkStage(second)).rejects.toThrow(/manifest/);
  });

  it("fits every simultaneous class quota including Titans, swing disks and all special zones", () => {
    expect(result.core).toBeGreaterThanOrEqual(731);
    expect(result.all).toBe(result.core + 128);
    expect(w.zones.shoals!.slots).toHaveLength(20);
    expect(w.zones.reserveAnchorage!.slots).toHaveLength(20);
    expect(w.zones.wreckCove!.slots).toHaveLength(88);
    for (const [id, counts] of Object.entries(capacity)) for (const [cls, n] of Object.entries(counts))
      expect(result.counts[id][cls] ?? 0).toBeGreaterThanOrEqual(n);
    const bad = buildWorld();
    bad.piers[0].berths[1].position = bad.piers[0].berths[0].position;
    expect(() => witness(bad, coast)).toThrow(/overlaps/);
    const grounded = buildWorld();
    grounded.moorings[0].position = [w.pharos.position[0], 0, w.pharos.position[2]];
    expect(() => witness(grounded, coast)).toThrow(/swing/i);
    const short = buildWorld();
    short.zones.farPorts!.rows[0].slots.pop();
    expect(() => witness(short, coast)).toThrow(/short on flagship/);
  });

  it("preserves the PNG south-first convention, the koi hole, the Red Passage and the crag", async () => {
    const { data, info } = await sharp(join(stage, "assets/harbour/sea-sdf.png")).raw().toBuffer({ resolveWithObject: true });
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

  it("keeps fairway phase independent of lane orientation", () => {
    const reversed = buildWorld();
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
    const bad = buildWorld();
    bad.bridges[0].islands = ["island-tron", "island-base"];
    expect(() => navigation(bad, coast, [])).toThrow(/Inter-chain bridge/);
    const low = buildWorld();
    low.deckY = 13;
    expect(() => navigation(low, coast, [])).toThrow(/Air draft/);
  });

  it("splits each cell into at most four woodblock primitives with constant raw _OBJECTIDs and AO alpha", async () => {
    let total = 0;
    const seen = new Set<string>();
    for (const cell of cells) {
      const glb = await readFile(join(pub, cell + ".glb"));
      total += glb.byteLength;
      const doc = await readCell(glb), root = doc.getRoot();
      expect(root.listExtensionsUsed().map(e => e.extensionName)).toContain("EXT_meshopt_compression");
      const meshes = root.listMeshes(), nodes = root.listNodes();
      expect(meshes.length).toBeLessThanOrEqual(4);
      expect(nodes.length).toBe(meshes.length);
      for (const node of nodes) {
        const mesh = node.getMesh()!, kind = (node.getExtras() as { woodblock: string }).woodblock;
        const spec = KINDS.find(k => k.kind === kind)!;
        expect(spec).toBeDefined();
        expect(node.getName()).toBe(cell + spec.suffix);
        expect(mesh.getName()).toBe(cell + spec.suffix);
        expect(mesh.getExtras()).toEqual({ woodblock: kind });
        expect(mesh.listPrimitives()).toHaveLength(1);
        seen.add(kind);
        const prim = mesh.listPrimitives()[0], oid = prim.getAttribute("_OBJECTID")!, rgba = prim.getAttribute("COLOR_0")!;
        expect(oid.getType()).toBe("SCALAR");
        expect(oid.getArray()).toBeInstanceOf(Uint8Array);
        expect(oid.getNormalized()).toBe(false);
        const ids = oid.getArray()!, idx = prim.getIndices()!.getArray()!, el: number[] = [];
        expect(Math.min(...ids)).toBeGreaterThanOrEqual(8);
        expect(Math.max(...ids)).toBeLessThanOrEqual(250);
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
    expect([...seen].sort()).toEqual(["arch", "emissive", "foliage", "terrain"]);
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
  });

  it("round-trips a solid-only BVH and probes the pier, void, 40 m crown and Shoals rays", async () => {
    const bytes = await readFile(join(pub, "occlusion.bvh"));
    const bvh = deserializeOcclusionBVH(bytes);
    expect(bytes.equals(serializeOcclusionBVH(bvh))).toBe(true);
    expect(bytes.byteLength).toBeLessThan(BVH_BUDGET);
    expect(BVH_BUDGET).toBe(563_200);
    expect(checkBVH(bytes, w)).toBe(result.triangles);
    expect(result.triangles).toBe(result.kinds.terrain + result.kinds.arch);
    expect(result.kinds.foliage).toBeGreaterThan(0);
    expect(result.kinds.emissive).toBeGreaterThan(0);
    const solid = (await Promise.all(cells.map(async c => {
      const doc = await readCell(await readFile(join(pub, c + ".glb")));
      return cellTriangles(doc, "terrain").length + cellTriangles(doc, "arch").length;
    }))).reduce((a, b) => a + b, 0);
    expect(solid / 9).toBe(result.triangles);
    expect(raycastOcclusionBVH(bvh, -8, 0, 73.5, 0, 1, 0, 45)?.distance).toBeCloseTo(40, 4);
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
    const bvh = deserializeOcclusionBVH(await readFile(join(pub, "occlusion.bvh")));
    const clash = structuredClone(w);
    clash.civic.find(p => p.id === "registry")!.position = [...clash.civic.find(p => p.id === "mint")!.position];
    expect(() => checkCivic(bvh, clash, coast)).toThrow(/clips/);
    const wide = structuredClone(w);
    wide.civic.find(p => p.id === "burn")!.footprint = [36, 30];
    expect(() => checkCivic(bvh, wide, coast)).toThrow(/Footprint/);
  });

  it("frames the whole Pharos under the Heptastadion from the waterline with clear sightlines", async () => {
    const bvh = deserializeOcclusionBVH(await readFile(join(pub, "occlusion.bvh")));
    const frame = checkWaterline(bvh, w);
    expect(result.waterline).toEqual(frame);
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

  it("frames the Shoals with basalt reef stacks clear of every slot, fairway and sightline", async () => {
    expect(REEF_STACKS.length).toBeGreaterThanOrEqual(6);
    expect(REEF_STACKS.length).toBeLessThanOrEqual(9);
    expect(result.reefStacks).toBe(REEF_STACKS.length);
    expect(result.reefClearance).toBeGreaterThanOrEqual(REEF_CLEARANCE);
    expect(REEF_CLEARANCE).toBe(6);
    expect(checkReefStacks(w)).toBeCloseTo(result.reefClearance, 1);
    const bvh = deserializeOcclusionBVH(await readFile(join(pub, "occlusion.bvh")));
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
    expect(() => checkReefStacks(w, [...reefStacks().slice(1), { height: 2, outline: ring(slot[0] + 14, slot[2], 3) }])).toThrow(/overlaps a Shoals slot/);
    const lane = w.lanesV3.find(e => e.id === "north-gate-in:shoals")!.path[2];
    expect(() => checkReefStacks(w, [...reefStacks().slice(1), { height: 2, outline: ring(lane[0], lane[1], 3) }])).toThrow(/fairway|overlaps/);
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

  it("plants niwaki canopy over at least half of the raw island ground", () => {
    expect(NIWAKI_DOME).toBe(1.6);
    expect(NIWAKI_TRUNK).toBe(1.35);
    expect(NIWAKI_BELLY).toBeGreaterThan(0);
    expect(result.glbBytes).toBeLessThanOrEqual(860_000);
    expect(CANOPY_MIN).toBe(0.5);
    expect(result.canopy).toBeGreaterThanOrEqual(CANOPY_MIN);
    expect(result.groundM2).toBeGreaterThan(50_000);
    expect(result.kinds.foliage).toBeGreaterThan(result.kinds.terrain + result.kinds.arch);
  });

  it("installs only verified assets and refuses rollback over edits or a corrupt backup", async () => {
    await installStage(stage, false, install);
    const path = join(install, layout), backup = join(stage, "previous", layout);
    const published = await readFile(path);
    expect(published.equals(await readFile(join(stage, layout)))).toBe(true);
    expect(await readFile(backup, "utf8")).toBe("old layout");
    await writeFile(path, "intervening edit");
    await expect(installStage(stage, true, install)).rejects.toThrow(/Installed files changed/);
    await writeFile(path, published);
    await writeFile(backup, "corrupt backup");
    await expect(installStage(stage, true, install)).rejects.toThrow(/Source changed/);
    await writeFile(backup, "old layout");
    await installStage(stage, true, install);
    expect(await readFile(path, "utf8")).toBe("old layout");
    await expect(readFile(join(install, manifest))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(install, "assets/harbour/sea-sdf.png"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
