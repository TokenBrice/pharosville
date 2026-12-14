import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { simSeedKey } from "../../../src/harbour/sim/seeds";
import { generateMeshes } from "./mesh-gen";
import { bakeMaps, readCoast } from "./sdf-gen";
import { checkAssets } from "./validate";
import { buildWorld, cells, type World } from "./world";

export const root = fileURLToPath(new URL("../../../", import.meta.url));
const data = "src/harbour/data", pub = "public/harbour", assets = "assets/harbour";
export const layout = data + "/layout.json", manifest = assets + "/archipelago-manifest.json";
const seeds = data + "/sim-seeds.json";
const png = assets + "/sea-sdf.png";
const payload = [
  ...cells.flatMap(id => [id + ".glb", id + ".glb.gz"]),
  "occlusion.bvh", "archipelago-flora.bin", "archipelago-groundcover.bin", "sea-sdf.webp", "fairways.png", "light-pools.json",
].map(p => pub + "/" + p).concat(png);
const files = [...payload, seeds, layout];
const targets = [...files, manifest];
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const encode = (data: unknown) => JSON.stringify(data) + "\n";
const json = async (file: string) => JSON.parse(await readFile(file, "utf8"));
const write = (file: string, value: unknown) => writeFile(file, encode(value));

async function read(dir: string, name: string): Promise<Buffer | null> {
  const path = join(dir, name);
  try {
    assert((await lstat(path)).isFile() && await realpath(path) === resolve(path), "Unsafe path " + path);
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

type Snapshot = Record<string, string | null>;
async function snapshot(dir: string, paths = targets) {
  const values: Snapshot = {};
  for (const name of paths) {
    const bytes = await read(dir, name);
    values[name] = bytes && hash(bytes);
  }
  return values;
}

async function sourceHash() {
  const dir = dirname(fileURLToPath(import.meta.url));
  const inputs = (await readdir(dir)).filter(p => p.endsWith(".ts") && !p.endsWith(".test.ts")).sort();
  const h = createHash("sha256");
  for (const file of [...inputs, "../blender/island/capacity.json", "../build-sim-seeds.mjs",
    "../../../public/harbour/civic/manifest.json",
    "../../../src/harbour/engine/bvh.ts", "../../../src/harbour/ocean/sea-sdf.ts",
    "../../../src/harbour/sim/bridges.ts", "../../../src/harbour/sim/footprint.ts", "../../../src/harbour/sim/layout-graph.ts",
    "../../../src/harbour/sim/obstacles.ts", "../../../src/harbour/sim/hull-air-drafts.json", "../../../src/harbour/sim/hull-footprints.json",
    "../../../src/harbour/world/woodblock-palette.ts", "../../../src/harbour/ocean/waves.ts", "../../../src/harbour/fleet/wreck-forms.ts",
    "../../../package-lock.json"])
    h.update(file).update(await readFile(join(dir, file)));
  return h.digest("hex");
}

// The sim key covers the final layout. Remove just these two self-references
// before hashing the asset set. The installed manifest covers both verbatim.
async function digest(dir: string, world: World) {
  const clean = { ...world, archipelago: { ...world.archipelago, digest: "" } };
  const seed = await json(join(dir, seeds));
  return hash(encode([clean, { ...seed, key: "" }, await snapshot(dir, payload)]));
}

function simulate(dir: string, check = false) {
  execFileSync(process.execPath, [join(root, "scripts/harbour/build-sim-seeds.mjs"), "--data-root", dir,
    ...(check ? ["--check"] : [])], { cwd: root });
}

export async function checkStage(dir: string) {
  const doc = await json(join(dir, manifest));
  const hashes = await snapshot(dir, files);
  assert(Object.values(hashes).every(Boolean));
  assert.deepEqual(doc.files, hashes, "Staged files differ from manifest");
  assert.equal(doc.compiler, await sourceHash(), "Compiler changed");
  const world: World = await json(join(dir, layout));
  assert.equal(world.archipelago.digest, await digest(dir, world), "Content digest mismatch");
  assert.equal(doc.digest, world.archipelago.digest);
  simulate(dir, true);
  return checkAssets(join(dir, pub), join(dir, png), world);
}

export async function compile(dir: string, install = root) {
  const start = performance.now();
  await mkdir(dir, { recursive: true });
  assert((await readdir(dir)).length === 0, "Build needs an empty staging directory");
  dir = await realpath(dir);
  const before = await snapshot(install);
  for (const folder of [data, pub, assets]) await mkdir(join(dir, folder), { recursive: true });
  const world = buildWorld(), output = join(dir, pub);
  const [edtMs] = await Promise.all([bakeMaps(world, output, join(dir, png)), generateMeshes(world, output)]);
  await write(join(dir, layout), world);
  simulate(dir);
  world.archipelago.digest = await digest(dir, world);
  await write(join(dir, layout), world);
  const seed = await json(join(dir, seeds));
  seed.key = await simSeedKey(world, await readCoast(join(dir, png), world));
  await write(join(dir, seeds), seed);
  await write(join(dir, manifest), {
    digest: world.archipelago.digest, compiler: await sourceHash(), files: await snapshot(dir, files),
  });
  const report = await checkStage(dir);
  await write(join(dir, "publication.json"), { before, after: await snapshot(dir) });
  return { ...report, digest: world.archipelago.digest, edtMs, buildMs: performance.now() - start };
}

async function prepare(base: string, name: string, bytes: Buffer | null, expected: string | null) {
  const path = join(base, name);
  await mkdir(dirname(path), { recursive: true });
  assert.equal(await realpath(dirname(path)), resolve(dirname(path)), "Symlink in install path");
  if (!bytes) {
    assert.equal(expected, null);
    return null;
  }
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, bytes, { flag: "wx" });
    assert.equal(hash(await readFile(temp)), expected, "Copy verification " + name);
    return temp;
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

async function replace(temp: string | null, path: string) {
  if (temp) await rename(temp, path);
  else await rm(path, { force: true });
}

// Cross-directory installs use atomic sibling renames, manifest last, and
// reverse-order restoration. As in the Blender build, readers must be stopped.
export async function installStage(stage: string, rollback: boolean, install = root) {
  stage = await realpath(stage);
  install = await realpath(install);
  assert(stage !== install);
  const lock = join(install, ".archipelago-publish.lock");
  await mkdir(lock);
  const temps: string[] = [];
  try {
    const previous = join(stage, "previous");
    const { before, after }: { before: Snapshot; after: Snapshot } = await json(join(stage, "publication.json"));
    const [from, to, source] = rollback ? [after, before, previous] : [before, after, stage];
    if (!rollback) {
      await checkStage(stage);
      await mkdir(previous);
    }
    assert.deepEqual(await snapshot(source), to, "Source changed");
    assert.deepEqual(await snapshot(install), from, "Installed files changed");
    const pending = [];
    for (const name of targets) {
      const backup = await read(install, name);
      if (!rollback && backup) {
        const tmp = await prepare(previous, name, backup, from[name]);
        if (tmp) temps.push(tmp);
        await replace(tmp, join(previous, name));
      }
      const next = await prepare(install, name, await read(source, name), to[name]);
      if (next) temps.push(next);
      pending.push({ name, backup, next });
    }
    if (!rollback) assert.deepEqual(await snapshot(previous), before);
    assert.deepEqual(await snapshot(install), from, "Concurrent edit");
    const done: typeof pending = [];
    try {
      for (const item of pending) {
        await replace(item.next, join(install, item.name));
        done.push(item);
      }
      assert.deepEqual(await snapshot(install), to, "Install verification");
    } catch (error) {
      for (const { name, backup } of done.reverse())
        await replace(await prepare(install, name, backup, from[name]), join(install, name));
      throw error;
    }
  } finally {
    await Promise.all(temps.map(t => rm(t, { force: true })));
    await rm(lock, { recursive: true });
  }
}
