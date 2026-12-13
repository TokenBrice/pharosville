import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { coastDistance, type CoastGrid } from "../../../src/harbour/sim/obstacles";
import { deserializeOcclusionBVH, raycastOcclusionBVH, serializeOcclusionBVH } from "../../../src/harbour/engine/bvh";
import { distanceTransform } from "../../../src/harbour/ocean/sea-sdf";
import { buildWorld, capacity, type World } from "./world";
import { fairways, readCoast, SIZE } from "./sdf-gen";
import { checkBVH, checkColor, navigation, witness } from "./validate";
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
    expect(result.buildMs).toBeGreaterThan(result.edtMs);
    expect(Math.min(result.edtMs, report.edtMs)).toBeLessThan(1000);
    expect(result.gltfErrors).toBe(0);
    expect(result.triangles).toBeGreaterThan(10_000);
    console.log({ buildMs: result.buildMs, repeatMs: report.buildMs, edtMs: result.edtMs, digest: report.digest });
    await writeFile(join(second, "public/harbour/occlusion.bvh"), "tamper");
    await expect(checkStage(second)).rejects.toThrow(/manifest/);
  });

  it("fits every simultaneous class quota including Titans, swing disks and all special zones", () => {
    expect(result.core).toBeGreaterThanOrEqual(731);
    expect(result.all).toBe(result.core + 128);
    expect(w.piers[0].berths.length).toBeGreaterThanOrEqual(335);
    for (const [id, counts] of Object.entries(capacity)) for (const [cls, n] of Object.entries(counts))
      expect(result.counts[id][cls] ?? 0).toBeGreaterThanOrEqual(n);
    const bad = buildWorld();
    bad.piers[0].berths[1].position = bad.piers[0].berths[0].position;
    expect(() => witness(bad, coast)).toThrow(/overlaps/);
    const grounded = buildWorld();
    grounded.moorings[0].position = [-118, 0, -72];
    expect(() => witness(grounded, coast)).toThrow(/swing/i);
    const short = buildWorld();
    short.zones.farPorts!.rows[0].slots.pop();
    expect(() => witness(short, coast)).toThrow(/short on flagship/);
  });

  it("preserves the PNG south-first convention, the koi hole, piers and open span", async () => {
    const { data, info } = await sharp(join(stage, "assets/harbour/sea-sdf.png")).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([SIZE, SIZE, 4]);
    const red = (x: number, z: number) => data[4 * (Math.floor((768 - z) / 0.75) * SIZE + Math.floor((x + 768) / 0.75))];
    expect(red(260, -310)).toBeLessThan(128);
    expect(red(260, 310)).toBeGreaterThan(128);
    expect(coastDistance(coast, 260, -310)).toBeLessThan(-20);
    expect(coastDistance(coast, -158, 78)).toBeGreaterThan(8);
    expect(coastDistance(coast, -8, 73.5)).toBeGreaterThan(30);
    expect(coastDistance(coast, 183, 0)).toBeLessThan(0);
    const mask = new Uint8Array(64);
    mask[0] = 1;
    expect(distanceTransform(mask, 8)[8 * 3 + 4]).toBe(5);
  });

  it("keeps fairway phase independent of lane orientation", () => {
    const reversed = buildWorld();
    for (const lane of reversed.lanesV3) lane.path.reverse();
    expect(fairways(reversed).equals(fairways(w))).toBe(true);
  });

  it("keeps paired fairways navigable without a bridge and rejects false clearance", () => {
    expect(result.airMargin).toBeGreaterThan(0);
    const bad = buildWorld();
    bad.bridges[0].islands = ["island-tron", "island-base"];
    expect(() => navigation(bad, coast, [])).toThrow(/Inter-chain bridge/);
    const low = buildWorld();
    low.deckY = 13;
    expect(() => navigation(low, coast, [])).toThrow(/Air draft/);
  });

  it("round-trips every BVH byte and probes the pier, void, 40 m crown and Shoals rays", async () => {
    const bytes = await readFile(join(pub, "occlusion.bvh"));
    const bvh = deserializeOcclusionBVH(bytes);
    expect(bytes.equals(serializeOcclusionBVH(bvh))).toBe(true);
    expect(checkBVH(bytes, w)).toBe(result.triangles);
    expect(raycastOcclusionBVH(bvh, -8, 0, 73.5, 0, 1, 0, 45)?.distance).toBeCloseTo(40, 4);
  });

  it("reserves alarm scarlet while accepting Bengara lacquer", () => {
    expect(() => checkColor("#8c4a36")).not.toThrow();
    expect(() => checkColor("#c93328")).toThrow(/scarlet/);
    expect(() => checkColor("#d93226")).toThrow(/scarlet/);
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
