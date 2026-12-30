import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { simSeedKey } from "../../../src/harbour/sim/seeds";
import { compilerClosure, compilerToolchainFingerprint } from "./closure.mjs";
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
  "occlusion.bvh", "archipelago-flora.bin", "archipelago-groundcover.bin", "sea-sdf.webp", "fairways.png",
].map(p => pub + "/" + p).concat(png);
/**
 * Encodings whose bytes depend on the runtime's zlib or libwebp (Node 26's zlib 1.4 deflates the same GLB differently):
 * installed and backed up like the rest, but never hashed into the world digest or the manifest. checkAssets() proves
 * them instead by content: each .glb.gz inflates to its .glb, and sea-sdf.webp decodes to the pixels of sea-sdf.png.
 */
const derived = new Set(payload.filter(p => p.endsWith(".glb.gz") || p.endsWith(".webp")));
const canonical = payload.filter(p => !derived.has(p));
const files = [...canonical, seeds, layout];
/** Everything a publish installs (closure.mjs COMPILER_OUTPUTS); the manifest is last. */
export const targets = [...payload, seeds, layout, manifest];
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
  const h = createHash("sha256");
  h.update("toolchain\0").update(await compilerToolchainFingerprint(root)).update("\0");
  for (const file of await compilerClosure(root, targets))
    h.update(file).update("\0").update(await readFile(join(root, file))).update("\0");
  return h.digest("hex");
}

// The sim key covers the final layout. Remove just these two self-references
// before hashing the asset set. The installed manifest covers both verbatim.
async function digest(dir: string, world: World) {
  const clean = { ...world, archipelago: { ...world.archipelago, digest: "" } };
  const seed = await json(join(dir, seeds));
  return hash(encode([clean, { ...seed, key: "" }, await snapshot(dir, canonical)]));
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

interface LockOwner { pid: number; token: string; startedAt: string; stage: string; mode: "publish" | "rollback" }

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Take the lock with its owner already inside: a rename onto a held (non-empty) lock fails, so no lock is ever anonymous. */
async function acquire(lock: string, owner: LockOwner) {
  const claim = lock + "." + randomUUID();
  await mkdir(claim);
  try {
    await write(join(claim, "owner.json"), owner);
    await rename(claim, lock);
  } catch (error) {
    await rm(claim, { recursive: true, force: true });
    if (!["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    const held: LockOwner = await json(join(lock, "owner.json"));
    if (alive(held.pid)) throw Error(`Another ${held.mode} is running (pid ${held.pid}, since ${held.startedAt})`, { cause: error });
    return held;
  }
  return null;
}

/** Swap just the owner, never leaving a gap in which an ordinary publisher could acquire the lock.
 * The exclusive claim becomes owner.json in the same rename that releases the claim. */
async function takeOver(lock: string, dead: LockOwner, owner: LockOwner) {
  const claim = lock + ".recovery.lock", path = join(lock, "owner.json");
  const handle = await open(claim, "wx");
  try {
    try {
      const held: LockOwner = await json(path);
      // Compare the entire record so interrupted pre-token publications can still be recovered.
      assert.deepEqual(held, dead, "Publish lock owner changed during recovery");
      assert(!alive(held.pid), "Publish lock owner is alive");
      await handle.writeFile(encode(owner));
    } finally {
      await handle.close();
    }
    await rename(claim, path);
  } catch (error) {
    await rm(claim, { force: true });
    throw error;
  }
}

/**
 * Undo a publish or rollback whose process died part-way: every installed target must be exactly the file from before
 * or after that publish (a third content is someone's edit, and is refused), and each goes back to the one before.
 */
async function recover(stage: string, install: string, before: Snapshot, after: Snapshot) {
  const now = await snapshot(install), previous = join(stage, "previous");
  const edited = targets.filter(name => now[name] !== before[name] && now[name] !== after[name]);
  assert(!edited.length, "Installed files changed since the interrupted publish: " + edited.join(", "));
  const moved = targets.filter(name => now[name] !== before[name]);
  const kept = await snapshot(previous, moved);
  for (const name of moved) assert.equal(kept[name], before[name], "Backup changed " + name);
  for (const name of moved.reverse()) await replace(await prepare(install, name, await read(previous, name), before[name]), join(install, name));
  assert.deepEqual(await snapshot(install), before, "Recovery verification");
  // the dead run's own copies beside the targets (prepare()'s names; nothing else is touched)
  for (const folder of new Set(targets.map(name => dirname(join(install, name))))) {
    const names = targets.map(name => basename(name));
    for (const entry of await readdir(folder).catch(() => [] as string[])) {
      const at = entry.search(/\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/);
      if (at > 0 && names.includes(entry.slice(0, at))) await rm(join(folder, entry), { force: true });
    }
  }
}

/**
 * Cross-directory installs use atomic sibling renames, manifest last, and reverse-order restoration. As in the Blender
 * build, readers must be stopped. A publisher killed part-way leaves its lock and a mix of old and new targets: rolling
 * back the same stage restores them (recover) and frees the lock; anything else refuses until then.
 */
export async function installStage(stage: string, rollback: boolean, install = root) {
  stage = await realpath(stage);
  install = await realpath(install);
  assert(stage !== install);
  const lock = join(install, ".archipelago-publish.lock");
  const owner: LockOwner = { pid: process.pid, token: randomUUID(), startedAt: new Date().toISOString(), stage, mode: rollback ? "rollback" : "publish" };
  const dead = await acquire(lock, owner);
  if (dead) {
    if (!rollback || dead.stage !== stage)
      throw Error(`An interrupted ${dead.mode} (pid ${dead.pid}) left the installed world half switched. Restore it first: npm run world:rollback -- --stage ${dead.stage}`);
    await takeOver(lock, dead, owner);
  }
  const temps: string[] = [];
  let stuck = false;
  try {
    const previous = join(stage, "previous");
    const { before, after }: { before: Snapshot; after: Snapshot } = await json(join(stage, "publication.json"));
    if (dead) {
      stuck = true;
      await recover(stage, install, before, after);
      stuck = false;
      return;
    }
    const [from, to, source] = rollback ? [after, before, previous] : [before, after, stage];
    if (!rollback) await checkStage(stage);
    assert.deepEqual(await snapshot(source), to, "Source changed");
    assert.deepEqual(await snapshot(install), from, "Installed files changed");
    // `install` is proven to be `before`, so a backup left by an earlier refused or undone publish is simply rewritten
    if (!rollback) await mkdir(previous, { recursive: true });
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
      stuck = true;
      for (const { name, backup } of done.reverse()) {
        const restored = await prepare(install, name, backup, from[name]);
        if (restored) temps.push(restored);
        await replace(restored, join(install, name));
      }
      stuck = false;
      throw error;
    }
  } catch (error) {
    if (stuck) throw Error(`${(error as Error).message}. The installed world is half switched and the lock is kept. Once this is fixed, run: npm run world:rollback -- --stage ${stage}`, { cause: error });
    throw error;
  } finally {
    await Promise.all(temps.map(t => rm(t, { force: true })));
    if (!stuck) {
      const held: LockOwner = await json(join(lock, "owner.json"));
      assert(held.pid === owner.pid && held.token === owner.token, "Publish lock owner changed before release");
      await rm(lock, { recursive: true });
    }
  }
}
